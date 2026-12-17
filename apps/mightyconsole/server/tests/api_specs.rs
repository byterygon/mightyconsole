//! The API's spec copy (DOC-30 §3.4): synced when the API is opened, a new version only when the
//! document changed, a 304 kept as unchanged, read back by endpoint and schema, forgotten with
//! the profile.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ambidex::Code;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use crate::support::*;

fn spec(version: usize) -> Value {
    let mut paths = json!({ "/items/{id}": { "get": { "operationId": "getItem",
        "responses": { "200": { "content": { "application/json": {
            "schema": { "$ref": "#/components/schemas/Item" } } } } } } } });
    if version > 1 {
        paths["/items"] = json!({ "post": { "operationId": "addItem" } });
    }
    // Version 3 drops an endpoint: a breaking change.
    if version > 2 {
        paths.as_object_mut().unwrap().remove("/items/{id}");
    }
    json!({ "openapi": "3.1.0", "info": { "title": "Shop", "version": version.to_string() },
            "paths": paths,
            "components": { "schemas": {
                "Item": { "type": "object", "properties": { "tag": { "$ref": "#/components/schemas/Tag" } } },
                "Tag": { "type": "string" } } } })
}

/// Serves `spec(n)` at any path with the ETag `"vn"`, a 304 when it is asked again, a 500 while n
/// is 0; records the path and the `If-None-Match` of each request.
type Seen = Arc<Mutex<Vec<(String, Option<String>)>>>;

async fn spec_site() -> (u16, Arc<AtomicUsize>, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let version = Arc::new(AtomicUsize::new(1));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (v, log) = (Arc::clone(&version), Arc::clone(&seen));
    tokio::spawn(async move {
        loop {
            let Ok((mut tcp, _)) = listener.accept().await else {
                return;
            };
            let (v, log) = (Arc::clone(&v), Arc::clone(&log));
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut buf = [0u8; 4096];
                while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                    match tcp.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => head.extend_from_slice(&buf[..n]),
                    }
                }
                let head = String::from_utf8_lossy(&head).to_ascii_lowercase();
                let asked = head
                    .lines()
                    .find_map(|l| l.strip_prefix("if-none-match: "))
                    .map(|e| e.trim().to_owned());
                let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
                log.lock().unwrap().push((path, asked.clone()));
                let n = v.load(Ordering::SeqCst);
                let etag = format!("\"v{n}\"");
                let answer = if n == 0 {
                    "HTTP/1.1 500 Internal Server Error\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_owned()
                } else if asked.as_deref() == Some(etag.as_str()) {
                    format!(
                        "HTTP/1.1 304 Not Modified\r\netag: {etag}\r\nconnection: close\r\n\r\n"
                    )
                } else {
                    let body = spec(n).to_string();
                    format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\netag: {etag}\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    )
                };
                let _ = tcp.write_all(answer.as_bytes()).await;
            });
        }
    });
    (port, version, seen)
}

#[tokio::test]
async fn the_spec_copy_is_synced_kept_by_version_and_forgotten_with_the_api() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        mightyconsole_server::StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..mightyconsole_server::StartOptions::default()
        },
    )
    .await;
    let (port, version, seen) = spec_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut a = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
            "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
            "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}") }],
            "onServerHost": true } }),
    )
    .await;
    let made = a.result(1).await;
    let id = made["id"].as_str().unwrap().to_owned();
    a.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = a.result(2).await["connId"].clone();

    // Opened with no copy: synced in the background.
    let mut n = 10;
    let versions = loop {
        a.call(n, "api.spec.versions", json!({ "connId": conn }))
            .await;
        let v = a.result(n).await;
        let audited = log
            .entries()
            .iter()
            .any(|e| e.action.name == "api.spec.sync");
        if (v["current"] == 1 && audited) || n > 100 {
            break v;
        }
        n += 1;
        tokio::time::sleep(Duration::from_millis(50)).await;
    };
    assert_eq!(versions["current"], 1, "{versions}");
    assert_eq!(versions["versions"][0]["endpoints"], 1);
    // Recorded once it ended, under the connect that started it.
    let entries: Vec<Value> = log
        .entries()
        .iter()
        .map(|e| serde_json::to_value(e).unwrap())
        .collect();
    let of = |action: &str| {
        entries
            .iter()
            .find(|e| e["action"]["name"] == action)
            .cloned()
    };
    let (connect, synced) = (of("api.connect").unwrap(), of("api.spec.sync").unwrap());
    assert_eq!(
        synced["parent_correlation_id"], connect["correlation_id"],
        "{synced}"
    );
    assert_eq!(synced["detail"]["version"], "1", "{synced}");

    a.call(200, "api.spec.index", json!({ "connId": conn }))
        .await;
    let index = a.result(200).await;
    assert_eq!(index["endpoints"][0]["key"], "GET /items/{}");
    a.call(
        201,
        "api.spec.endpoint",
        json!({ "connId": conn, "key": "GET /items/{}" }),
    )
    .await;
    let detail = a.result(201).await;
    assert_eq!(detail["operation"]["operationId"], "getItem");
    let refs = detail["refs"].as_object().unwrap();
    assert!(
        refs.contains_key("#/components/schemas/Item")
            && refs.contains_key("#/components/schemas/Tag")
    );
    a.call(
        202,
        "api.spec.schema",
        json!({ "connId": conn, "ref": "#/components/schemas/Tag" }),
    )
    .await;
    assert_eq!(a.result(202).await["value"]["type"], "string");

    // Within 30 s of the last attempt: not fetched again.
    a.call(203, "api.spec.sync", json!({ "connId": conn }))
        .await;
    assert_eq!(a.result(203).await["outcome"], "recent");

    // Later, the same document: a conditional GET and a 304.
    let store = t.server.store();
    let mut row = store.api_spec(&id).unwrap().unwrap();
    row.last_attempt.as_mut().unwrap().at = 0;
    store.put_api_spec(&id, &row).unwrap();
    a.call(204, "api.spec.sync", json!({ "connId": conn }))
        .await;
    assert_eq!(a.result(204).await["outcome"], "unchanged");
    assert_eq!(
        seen.lock().unwrap().last().unwrap().1.as_deref(),
        Some("\"v1\"")
    );
    // Confirmed just now: opening the API again fetches nothing.
    let fetches = seen.lock().unwrap().len();
    a.call(209, "api.connect", json!({ "profileId": id })).await;
    a.result(209).await;
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert_eq!(seen.lock().unwrap().len(), fetches);

    // The document changed: version 2, with what changed against version 1.
    version.store(2, Ordering::SeqCst);
    a.call(
        205,
        "api.spec.sync",
        json!({ "connId": conn, "force": true }),
    )
    .await;
    let synced = a.result(205).await;
    assert_eq!(synced["outcome"], "new", "{synced}");
    assert_eq!(synced["version"], 2);
    assert_eq!(synced["counts"]["added"], 1);
    a.call(
        206,
        "api.spec.changes",
        json!({ "connId": conn, "from": 1, "to": 2 }),
    )
    .await;
    let changed = a.result(206).await;
    assert_eq!(changed["added"][0]["key"], "POST /items");
    // The older version is still read.
    a.call(
        207,
        "api.spec.index",
        json!({ "connId": conn, "version": 1 }),
    )
    .await;
    assert_eq!(a.result(207).await["total"], 1);

    // A failed sync keeps the current copy and says so.
    version.store(0, Ordering::SeqCst);
    a.call(
        210,
        "api.spec.sync",
        json!({ "connId": conn, "force": true }),
    )
    .await;
    a.error(210, Code::NotFound).await;
    a.call(211, "api.spec.versions", json!({ "connId": conn }))
        .await;
    let after = a.result(211).await;
    assert_eq!(after["current"], 2, "{after}");
    assert_eq!(after["lastAttempt"]["outcome"], "failed", "{after}");

    // Another link: found again from it, not from the URL found last time.
    version.store(2, Ordering::SeqCst);
    a.call(
        212,
        "profiles.update",
        json!({ "id": id, "etag": made["etag"], "fields": {
            "spec": { "link": format!("http://127.0.0.1:{port}/v2/openapi.json") },
            "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}") }],
            "onServerHost": true } }),
    )
    .await;
    a.result(212).await;
    a.call(213, "api.spec.sync", json!({ "connId": conn }))
        .await;
    assert_eq!(a.result(213).await["outcome"], "unchanged");
    assert_eq!(
        seen.lock().unwrap().last().unwrap(),
        &("/v2/openapi.json".to_owned(), None)
    );

    a.confirmed(208, "profiles.delete", json!({ "id": id, "name": "Shop" }))
        .await;
    a.result(208).await;
    assert!(store.api_spec(&id).unwrap().is_none());
}

/// `true` when no `ApiSpecChanged` reaches `tab`'s events (call 1) within 300 ms.
async fn not_told(tab: &mut Tab) -> bool {
    let deadline = tokio::time::Instant::now() + Duration::from_millis(300);
    loop {
        match tokio::time::timeout_at(deadline, tab.frame(1)).await {
            Err(_) => return true,
            Ok(frame) => {
                let event: Value = serde_json::from_slice(&frame.payload).unwrap_or_default();
                if event["kind"] == "ApiSpecChanged" {
                    return false;
                }
            }
        }
    }
}

async fn viewer(t: &TestServer, admin: &mut Tab, n: u32, user: &str) -> Tab {
    t.server
        .store()
        .record_oidc_user(user, user, user, None, &[], 1)
        .unwrap();
    admin
        .call(
            n,
            "admin.users.setRoles",
            json!({ "userId": user, "assignments": [{ "role": "viewer" }] }),
        )
        .await;
    admin.result(n).await;
    t.tab(&t.browser_as(user, &[]).await).await
}

#[tokio::test]
async fn a_breaking_version_is_told_to_who_opened_the_api_lately() {
    let t = start().await;
    let (port, version, _) = spec_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut a = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
            "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
            "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}") }],
            "onServerHost": true } }),
    )
    .await;
    let id = a.result(1).await["id"].as_str().unwrap().to_owned();
    let mut vic = viewer(&t, &mut a, 2, "human:oidc:vic").await;
    let mut wes = viewer(&t, &mut a, 3, "human:oidc:wes").await;
    vic.subscribe_events(1).await;
    wes.subscribe_events(1).await;
    // Vic opened it; Wes may read it but never opened it.
    vic.call(2, "api.connect", json!({ "profileId": id })).await;
    vic.result(2).await;
    // Opening it syncs in the background: version 1 is in before the site moves to 2.
    while t
        .server
        .store()
        .api_spec(&id)
        .unwrap()
        .is_none_or(|r| r.current.is_none())
    {
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    a.call(4, "api.connect", json!({ "profileId": id })).await;
    let conn = a.result(4).await["connId"].clone();
    let sync = |n: u32| (n, json!({ "connId": conn, "force": true }));

    // Additions break nothing: nobody is told.
    version.store(2, Ordering::SeqCst);
    let (n, input) = sync(5);
    a.call(n, "api.spec.sync", input).await;
    let out = a.result(n).await;
    assert_eq!(out["outcome"], "new", "{out}");
    assert_eq!(out["counts"]["breaking"], 0, "{out}");
    assert!(not_told(&mut vic).await);

    version.store(3, Ordering::SeqCst);
    let (n, input) = sync(6);
    a.call(n, "api.spec.sync", input).await;
    let out = a.result(n).await;
    assert_eq!(out["counts"]["breaking"], 1, "{out}");
    let event = vic.event(1, |e| e["kind"] == "ApiSpecChanged").await;
    assert_eq!(
        event,
        json!({ "kind": "ApiSpecChanged", "profile": id, "version": out["version"], "breaking": 1 })
    );
    assert!(
        wes.quiet(1, Duration::from_millis(300)).await,
        "Wes never opened it"
    );
    a.call(
        7,
        "api.spec.changes",
        json!({ "connId": conn, "from": 2, "to": 3 }),
    )
    .await;
    let changed = a.result(7).await;
    assert_eq!(changed["removed"][0]["key"], "GET /items/{}", "{changed}");
}

#[tokio::test]
async fn the_background_check_syncs_what_was_opened_lately_reached_directly_only() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        mightyconsole_server::StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..mightyconsole_server::StartOptions::default()
        },
    )
    .await;
    let (port, version, _) = spec_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut a = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let fields = json!({
        "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
        "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}") }],
        "onServerHost": true });
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Direct", "owner": { "kind": "shared" }, "fields": fields,
                "secrets": { "environments.dev.schemes.bearer": "env-tok" } }),
    )
    .await;
    let direct = a.result(1).await["id"].as_str().unwrap().to_owned();
    a.call(
        2,
        "profiles.create",
        json!({ "tool": "api", "name": "Routed", "owner": { "kind": "shared" }, "fields": fields,
                "line": { "from": { "kind": "server" }, "method": "command",
                          "program": "/bin/true", "args": [] } }),
    )
    .await;
    let routed = a.result(2).await["id"].as_str().unwrap().to_owned();
    let mut vic = viewer(&t, &mut a, 3, "human:oidc:vic").await;
    vic.subscribe_events(1).await;
    vic.call(2, "api.connect", json!({ "profileId": direct }))
        .await;
    vic.result(2).await;
    let store = t.server.store();
    let now = security_types::unix_now_ms();
    store
        .note_api_opened(&routed, "human:oidc:vic", now)
        .unwrap();
    eventually("the sync on open", || {
        store
            .api_spec(&direct)
            .unwrap()
            .is_some_and(|r| r.current == Some(1))
    })
    .await;

    // What the check opens: never an environment's credential.
    let (seen, _) = t
        .server
        .hub()
        .api_for_sync::<Value>("api", direct.clone())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(seen["environments"][0]["schemes"], json!({}), "{seen}");
    assert!(!seen.to_string().contains("env-tok"));
    assert!(
        t.server
            .hub()
            .api_for_sync::<Value>("api", routed.clone())
            .await
            .unwrap()
            .is_none()
    );

    // Synced just now: the check leaves it alone.
    let check = mightyconsole_server::tools::api::background::check_due;
    assert_eq!(check(t.server.hub(), now).await, 0);

    // Later, a version that breaks callers: synced by the check, audited, announced.
    let mut row = store.api_spec(&direct).unwrap().unwrap();
    row.last_attempt.as_mut().unwrap().at = 0;
    store.put_api_spec(&direct, &row).unwrap();
    version.store(3, Ordering::SeqCst);
    assert_eq!(check(t.server.hub(), now).await, 1);
    let event = vic.event(1, |e| e["kind"] == "ApiSpecChanged").await;
    assert_eq!(event["profile"], direct.as_str());
    let entries = log.entries();
    let synced = entries
        .iter()
        .filter(|e| {
            e.action.name == "api.spec.sync" && e.principal_chain[0].id == "system:api-sync"
        })
        .collect::<Vec<_>>();
    assert_eq!(synced.len(), 1, "{synced:?}");
    let entry = serde_json::to_value(synced[0]).unwrap();
    assert_eq!(entry["detail"]["trigger"], "background", "{entry}");
    assert_eq!(entry["detail"]["version"], "2", "{entry}");
    // The API with a Reached from is never fetched by the check (OQ 70).
    assert!(store.api_spec(&routed).unwrap().is_none());

    // Nobody opened it within 14 days: not checked.
    let mut row = store.api_spec(&direct).unwrap().unwrap();
    row.last_attempt.as_mut().unwrap().at = 0;
    store.put_api_spec(&direct, &row).unwrap();
    let later = now + 15 * 24 * 60 * 60 * 1000;
    assert_eq!(check(t.server.hub(), later).await, 0);
}
