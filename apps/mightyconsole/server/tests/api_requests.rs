//! My requests, folders, settings and credentials of an API, and its samples (DOC-30 §3.1, §3.6,
//! §3.10): a viewer keeps their own, nobody else reaches them by id, and they go with the API.

use ambidex::Code;
use serde_json::{Value, json};

use crate::support::*;
use mightyconsole_server::secrets::{Owner, OwnerKind};

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id()
}

async fn viewer(t: &TestServer, admin: &mut Tab, n: u32, user: &str) -> Tab {
    person(t, admin, n, user, "viewer").await
}

async fn person(t: &TestServer, admin: &mut Tab, n: u32, user: &str, role: &str) -> Tab {
    t.server
        .store()
        .record_oidc_user(user, user, user, None, &[], 1)
        .unwrap();
    admin
        .call(
            n,
            "admin.users.setRoles",
            json!({ "userId": user, "assignments": [{ "role": role }] }),
        )
        .await;
    admin.result(n).await;
    t.tab(&t.browser_as(user, &[]).await).await
}

fn request(name: &str, parent: Option<&str>) -> Value {
    json!({ "kind": "request", "name": name, "parent": parent, "endpoint": "GET /users/{}",
            "method": "GET", "path": "/users/{id}",
            "params": [{ "in": "path", "name": "id", "value": "{{user}}", "sendAnyway": false }],
            "headers": [], "auth": { "kind": "inherit" }, "variables": {} })
}

fn folder(name: &str) -> Value {
    json!({ "kind": "folder", "name": name, "params": [], "headers": [{ "name": "X-Team", "value": "a" }],
            "auth": { "kind": "scheme", "scheme": "bearerAuth" }, "variables": { "user": "42" } })
}

#[tokio::test]
async fn my_requests_and_settings_are_mine_and_go_with_the_api() {
    let t = start().await;
    let mut admin = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
                "environments": [
                    { "id": "prod", "name": "production", "baseUrl": "https://shop.example", "protected": true },
                    { "id": "staging", "name": "staging", "baseUrl": "https://staging.shop.example" }] } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut alice = viewer(&t, &mut admin, 2, "human:oidc:alice").await;
    let mut bob = viewer(&t, &mut admin, 3, "human:oidc:bob").await;
    let mut conns = Vec::new();
    for tab in [&mut alice, &mut bob] {
        tab.call(1, "api.connect", json!({ "profileId": id })).await;
        conns.push(tab.result(1).await["connId"].clone());
    }
    let (a, b) = (conns[0].clone(), conns[1].clone());

    // A viewer keeps their own requests and folders (Write calls with api.read).
    alice
        .call(
            2,
            "api.requests.save",
            json!({ "connId": a, "request": folder("Users") }),
        )
        .await;
    let users = alice.result(2).await;
    let users_id = users["id"].as_str().unwrap().to_owned();
    alice
        .call(
            3,
            "api.requests.save",
            json!({ "connId": a, "request": request("Get one", Some(&users_id)) }),
        )
        .await;
    let saved = alice.result(3).await;
    let rid = saved["id"].as_str().unwrap().to_owned();
    alice
        .call(4, "api.requests.get", json!({ "connId": a, "id": rid }))
        .await;
    let got = alice.result(4).await;
    assert_eq!(got["request"]["params"][0]["value"], "{{user}}");
    assert_eq!(
        got["inherited"]["auth"],
        json!({ "kind": "scheme", "scheme": "bearerAuth" })
    );
    assert_eq!(got["inherited"]["variables"], json!({ "user": "42" }));
    assert_eq!(
        got["inherited"]["variablesFrom"],
        json!({ "user": users_id })
    );
    alice
        .call(5, "api.requests.list", json!({ "connId": a }))
        .await;
    let list = alice.result(5).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert!(
        list["items"][0].get("params").is_none(),
        "a list holds no values"
    );

    // Bob sees none of them and reaches none by id.
    bob.call(4, "api.requests.list", json!({ "connId": b }))
        .await;
    assert_eq!(bob.result(4).await["items"], json!([]));
    bob.call(5, "api.requests.get", json!({ "connId": b, "id": rid }))
        .await;
    bob.error(5, Code::NotFound).await;
    let mut steal = request("mine now", None);
    steal["id"] = json!(rid);
    bob.call(
        6,
        "api.requests.save",
        json!({ "connId": b, "request": steal }),
    )
    .await;
    bob.error(6, Code::NotFound).await;
    bob.call(
        7,
        "api.requests.delete",
        json!({ "connId": b, "ids": [rid] }),
    )
    .await;
    bob.error(7, Code::NotFound).await;

    // An old etag is refused; a folder with something in it is not deleted.
    let mut edit = request("Get one again", Some(&users_id));
    edit["id"] = json!(rid);
    alice
        .call(
            6,
            "api.requests.save",
            json!({ "connId": a, "request": edit.clone(), "etag": saved["etag"] }),
        )
        .await;
    alice.result(6).await;
    alice
        .call(
            7,
            "api.requests.save",
            json!({ "connId": a, "request": edit, "etag": saved["etag"] }),
        )
        .await;
    alice.error(7, Code::FailedPrecondition).await;
    // Find and replace: listed first, made only where nothing was saved since, and only in mine.
    let ask = json!({ "connId": a, "find": "one", "with": "1", "matchCase": true });
    alice
        .call(30, "api.requests.replacePreview", ask.clone())
        .await;
    let listed = alice.result(30).await;
    assert_eq!(
        listed["items"][0]["changes"],
        json!([{ "place": "name", "secret": false, "moreLines": 0,
                 "lines": [{ "before": "Get one again", "after": "Get 1 again" }] }])
    );
    let mut theirs = ask.clone();
    theirs["connId"] = json!(b);
    bob.call(30, "api.requests.replacePreview", theirs.clone())
        .await;
    assert_eq!(bob.result(30).await["items"], json!([]));
    let etag = &listed["items"][0]["etag"];
    let mut run = ask;
    run["picks"] = json!([{ "id": rid, "etag": etag, "places": ["name"] }]);
    theirs["picks"] = run["picks"].clone();
    bob.call(31, "api.requests.replace", theirs).await;
    assert_eq!(
        bob.result(31).await,
        json!({ "before": [], "changed": 0, "left": [{ "id": rid, "why": "changed" }] })
    );
    alice.call(31, "api.requests.replace", run.clone()).await;
    let made = alice.result(31).await;
    assert_eq!(made["changed"], 1);
    alice.call(32, "api.requests.replace", run).await;
    assert_eq!(alice.result(32).await["left"][0]["why"], "changed");
    // Undo: the request as it was, saved on the etag it has now.
    let mut back = made["before"][0].clone();
    let etag = back["etag"].take();
    alice
        .call(
            33,
            "api.requests.save",
            json!({ "connId": a, "request": back, "etag": etag }),
        )
        .await;
    assert_eq!(alice.result(33).await["name"], "Get one again");
    // The folder goes to the trash with what it holds: out of the list and of a search, and only
    // I can bring it back.
    let word = json!({ "connId": a, "query": "get ONE" });
    alice.call(20, "api.requests.search", word.clone()).await;
    assert_eq!(
        alice.result(20).await["hits"],
        json!([{ "id": rid, "places": [{ "place": "name", "excerpt": "Get one again" }] }])
    );
    alice
        .call(
            8,
            "api.requests.delete",
            json!({ "connId": a, "ids": [users_id] }),
        )
        .await;
    alice.result(8).await;
    alice
        .call(21, "api.requests.list", json!({ "connId": a }))
        .await;
    assert_eq!(alice.result(21).await["items"], json!([]));
    alice.call(22, "api.requests.search", word).await;
    assert_eq!(alice.result(22).await["hits"], json!([]));
    alice
        .call(23, "api.trash.list", json!({ "connId": a }))
        .await;
    let trash = alice.result(23).await;
    assert_eq!(trash["entries"].as_array().unwrap().len(), 1);
    assert_eq!(trash["entries"][0]["id"], json!(users_id));
    assert_eq!(trash["entries"][0]["requests"], 1);
    bob.call(20, "api.trash.list", json!({ "connId": b })).await;
    assert_eq!(bob.result(20).await["entries"], json!([]));
    bob.call(
        21,
        "api.trash.restore",
        json!({ "connId": b, "ids": [users_id] }),
    )
    .await;
    bob.error(21, Code::NotFound).await;
    alice
        .call(
            24,
            "api.trash.restore",
            json!({ "connId": a, "ids": [users_id] }),
        )
        .await;
    alice.result(24).await;
    alice
        .call(
            25,
            "api.requests.move",
            json!({ "connId": a, "ids": [rid], "order": [rid, users_id] }),
        )
        .await;
    alice.result(25).await;
    alice
        .call(
            26,
            "api.requests.duplicate",
            json!({ "connId": a, "id": rid, "name": "Again" }),
        )
        .await;
    let copy = alice.result(26).await["id"].clone();
    alice
        .call(27, "api.requests.list", json!({ "connId": a }))
        .await;
    let ids: Vec<Value> = alice.result(27).await["items"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["id"].clone())
        .collect();
    assert_eq!(ids, [json!(rid), copy.clone(), json!(users_id)]);
    // One stays in the trash: it goes with the API below.
    alice
        .call(
            28,
            "api.requests.delete",
            json!({ "connId": a, "ids": [copy] }),
        )
        .await;
    alice.result(28).await;

    // Settings: the protected environment is never picked for me.
    alice.call(9, "api.prefs.get", json!({ "connId": a })).await;
    let prefs = alice.result(9).await;
    assert_eq!(prefs["activeEnvironment"], "staging");
    assert_eq!(prefs["environmentChosen"], false);
    alice
        .call(
            10,
            "api.prefs.set",
            json!({ "connId": a, "activeEnvironment": "prod",
                    "variables": { "*": { "user": "7" }, "prod": { "region": "eu" } } }),
        )
        .await;
    assert_eq!(alice.result(10).await["activeEnvironment"], "prod");
    alice
        .call(
            11,
            "api.prefs.set",
            json!({ "connId": a, "activeEnvironment": "dev" }),
        )
        .await;
    alice.error(11, Code::InvalidArgument).await;
    bob.call(8, "api.prefs.get", json!({ "connId": b })).await;
    let theirs = bob.result(8).await;
    assert_eq!(theirs["activeEnvironment"], "staging");
    assert_eq!(theirs["variables"], json!({}));

    let store = t.server.store();
    assert!(store.api_usage("human:oidc:alice").unwrap() > 0);
    admin
        .confirmed(4, "profiles.delete", json!({ "id": id, "name": "Shop" }))
        .await;
    admin.result(4).await;
    assert!(store.api_items(&id, "human:oidc:alice").unwrap().is_empty());
    assert!(
        store
            .api_trash(&id, "human:oidc:alice", 0)
            .unwrap()
            .is_empty()
    );
    assert_eq!(store.api_prefs(&id, "human:oidc:alice").unwrap(), None);
    assert_eq!(
        store.api_usage("human:oidc:alice").unwrap(),
        0,
        "the usage comes back"
    );
}

/// Serves the spec of version `n` (set through the returned counter) at any path.
async fn changing_spec() -> (u16, std::sync::Arc<std::sync::atomic::AtomicUsize>) {
    use std::sync::atomic::Ordering;
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let version = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(1));
    let v = std::sync::Arc::clone(&version);
    tokio::spawn(async move {
        loop {
            let Ok((mut tcp, _)) = listener.accept().await else {
                return;
            };
            let v = std::sync::Arc::clone(&v);
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut buf = [0u8; 4096];
                while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                    match tcp.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => head.extend_from_slice(&buf[..n]),
                    }
                }
                let n = v.load(Ordering::SeqCst);
                let (path, limit, tenant) = match n {
                    1 => ("/items/{id}", "string", false),
                    2 => ("/items/{id}", "integer", true),
                    _ => ("/v2/items/{id}", "integer", true),
                };
                let mut params = vec![
                    json!({ "in": "path", "name": "id", "required": true, "schema": { "type": "string" } }),
                    json!({ "in": "query", "name": "limit", "schema": { "type": limit } }),
                ];
                if tenant {
                    params.push(
                        json!({ "in": "header", "name": "X-Tenant", "required": true,
                                        "schema": { "type": "string" } }),
                    );
                }
                let body = json!({ "openapi": "3.1.0", "info": { "title": "Items", "version": n.to_string() },
                    "paths": { path: { "get": { "operationId": "getItem", "parameters": params } } } })
                .to_string();
                let answer = format!(
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = tcp.write_all(answer.as_bytes()).await;
            });
        }
    });
    (port, version)
}

#[tokio::test]
async fn my_requests_are_matched_again_after_each_sync_and_attached_by_hand() {
    use std::sync::atomic::Ordering;
    let t = start().await;
    let (port, version) = changing_spec().await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Items", "owner": { "kind": "personal" }, "fields": {
            "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
            "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}") }],
            "onServerHost": true } }),
    )
    .await;
    let id = a.result(1).await["id"].as_str().unwrap().to_owned();
    a.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = a.result(2).await["connId"].clone();
    let sync = |n: u32| (n, json!({ "connId": conn, "force": true }));
    let (n, input) = sync(3);
    a.call(n, "api.spec.sync", input).await;
    assert_eq!(a.result(3).await["version"], 1);

    let typed = json!({ "kind": "request", "name": "One item", "endpoint": "GET /items/{}",
        "method": "GET", "path": "/items/{id}",
        "params": [{ "in": "path", "name": "id", "value": "7", "sendAnyway": false },
                   { "in": "query", "name": "limit", "value": "ten", "sendAnyway": false }],
        "headers": [], "auth": { "kind": "inherit" }, "variables": {} });
    a.call(
        4,
        "api.requests.save",
        json!({ "connId": conn, "request": typed }),
    )
    .await;
    let saved = a.result(4).await;
    let rid = saved["id"].as_str().unwrap().to_owned();
    assert_eq!(
        saved["basis"]["fields"]["query:limit"], "string",
        "set by the server"
    );

    // Version 2: limit is an integer now and a header is required.
    version.store(2, Ordering::SeqCst);
    let (n, input) = sync(5);
    a.call(n, "api.spec.sync", input).await;
    assert_eq!(a.result(5).await["version"], 2);
    a.call(6, "api.requests.list", json!({ "connId": conn }))
        .await;
    let fit = a.result(6).await["items"][0]["fit"].clone();
    assert_eq!(
        fit["match"],
        json!({ "state": "attached", "key": "GET /items/{}" })
    );
    assert_eq!(
        fit["marks"],
        json!([
            { "field": "header:X-Tenant", "kind": "new", "required": true },
            { "field": "query:limit", "kind": "retyped", "required": false, "expected": "integer" },
        ])
    );

    // Version 3: the endpoint moved; found again by its operationId, then attached by hand.
    version.store(3, Ordering::SeqCst);
    let (n, input) = sync(7);
    a.call(n, "api.spec.sync", input).await;
    a.result(7).await;
    a.call(8, "api.requests.get", json!({ "connId": conn, "id": rid }))
        .await;
    let got = a.result(8).await;
    assert_eq!(
        got["fit"]["match"],
        json!({ "state": "moved", "key": "GET /v2/items/{}", "was": "GET /items/{}" })
    );
    assert_eq!(
        got["request"]["params"][1]["value"], "ten",
        "nothing typed is lost"
    );
    a.call(
        9,
        "api.requests.attach",
        json!({ "connId": conn, "id": rid, "key": "GET /v2/items/{}" }),
    )
    .await;
    let attached = a.result(9).await;
    assert_eq!(attached["request"]["path"], "/v2/items/{id}");
    assert_eq!(attached["fit"]["match"]["state"], "attached");
    assert_eq!(
        attached["fit"]["marks"],
        json!([]),
        "the basis is the new endpoint's: limit is no longer retyped, and X-Tenant, which the endpoint has now, is not new to it (the required check before sending still lists it)"
    );
    a.call(
        10,
        "api.requests.attach",
        json!({ "connId": conn, "id": rid, "key": "GET /nowhere" }),
    )
    .await;
    a.error(10, Code::InvalidArgument).await;
}

/// The fields of `user`'s own secrets for the API `profile`, as stored.
fn person_fields(t: &TestServer, profile: &str, user: &str) -> Vec<String> {
    let owner = Owner::new(OwnerKind::ApiPerson, format!("{profile}/{user}"));
    let entries = t.server.store().secret_entries(Some(&owner)).unwrap();
    entries.into_iter().map(|e| e.field).collect()
}

#[tokio::test]
async fn my_credentials_are_write_only_and_follow_the_api() {
    let t = start().await;
    let admin = admin_id(&t);
    let mut a = t.tab(&t.browser_as(&admin, &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
            "environments": [
                { "id": "prod", "name": "production", "baseUrl": "https://shop.example" },
                { "id": "staging", "name": "staging", "baseUrl": "https://staging.shop.example" }] } }),
    )
    .await;
    let made = a.result(1).await;
    let id = made["id"].as_str().unwrap().to_owned();
    let mut alice = viewer(&t, &mut a, 2, "human:oidc:alice").await;
    let mut bob = viewer(&t, &mut a, 3, "human:oidc:bob").await;
    let mut conns = Vec::new();
    for tab in [&mut alice, &mut bob] {
        tab.call(1, "api.connect", json!({ "profileId": id })).await;
        conns.push(tab.result(1).await["connId"].clone());
    }
    let (ca, cb) = (conns[0].clone(), conns[1].clone());
    let set = |conn: &Value, field: &str, value: &str| json!({ "connId": conn, "field": field, "value": value });

    // A viewer sets their own; the answer and the status never hold the value.
    alice
        .call(
            2,
            "api.mine.secrets.set",
            set(
                &ca,
                "environments.staging.schemes.bearerAuth",
                "tok-alice-1",
            ),
        )
        .await;
    let one = alice.result(2).await;
    assert_eq!(one["field"], "environments.staging.schemes.bearerAuth");
    assert!(!one.to_string().contains("tok-alice-1"));
    alice
        .call(
            3,
            "api.mine.secrets.set",
            set(&ca, "environments.prod.variables.token", "tok-alice-2"),
        )
        .await;
    alice.result(3).await;
    for (n, field) in [
        (4, "environments.dev.variables.token"),
        (5, "spec.secret"),
        (6, "environments.prod.token"),
    ] {
        alice
            .call(n, "api.mine.secrets.set", set(&ca, field, "x"))
            .await;
        alice.error(n, Code::InvalidArgument).await;
    }
    bob.call(
        2,
        "api.mine.secrets.set",
        set(&cb, "environments.prod.schemes.bearerAuth", "tok-bob"),
    )
    .await;
    bob.result(2).await;
    bob.call(3, "api.mine.secrets.status", json!({ "connId": cb }))
        .await;
    let theirs = bob.result(3).await;
    assert_eq!(
        theirs["secrets"].as_array().unwrap().len(),
        1,
        "bob sees only his own"
    );
    assert!(!theirs.to_string().contains("tok-"));
    alice
        .call(
            7,
            "api.mine.secrets.remove",
            json!({ "connId": ca, "field": "environments.prod.variables.token" }),
        )
        .await;
    assert_eq!(alice.result(7).await["removed"], true);
    alice
        .call(
            8,
            "api.mine.secrets.set",
            set(&ca, "environments.prod.variables.token", "tok-alice-3"),
        )
        .await;
    alice.result(8).await;

    // Staging's base URL changes: alice's staging credential goes, and the answer counts her.
    a.call(4, "profiles.get", json!({ "id": id })).await;
    let current = a.result(4).await;
    a.call(
        5,
        "profiles.update",
        json!({ "id": id, "etag": current["etag"], "fields": {
            "environments": [
                { "id": "prod", "name": "production", "baseUrl": "https://shop.example" },
                { "id": "staging", "name": "staging", "baseUrl": "https://staging2.shop.example" }] } }),
    )
    .await;
    assert_eq!(a.result(5).await["peopleAffected"], 1);
    assert_eq!(
        person_fields(&t, &id, "human:oidc:alice"),
        ["environments.prod.variables.token"]
    );
    assert_eq!(
        person_fields(&t, &id, "human:oidc:bob"),
        ["environments.prod.schemes.bearerAuth"]
    );

    // Deleted with the API.
    a.confirmed(6, "profiles.delete", json!({ "id": id, "name": "Shop" }))
        .await;
    a.result(6).await;
    for user in ["human:oidc:alice", "human:oidc:bob"] {
        assert!(person_fields(&t, &id, user).is_empty(), "{user}");
    }

    // An API moved another way: every person's credentials go.
    a.call(
        7,
        "profiles.create",
        json!({ "tool": "api", "name": "Moved", "owner": { "kind": "personal" }, "fields": {
            "environments": [{ "id": "dev", "name": "dev", "baseUrl": "https://dev.example" }] } }),
    )
    .await;
    let moved = a.result(7).await["id"].as_str().unwrap().to_owned();
    a.call(8, "api.connect", json!({ "profileId": moved }))
        .await;
    let conn = a.result(8).await["connId"].clone();
    a.call(
        9,
        "api.mine.secrets.set",
        set(&conn, "environments.dev.schemes.b", "tok-admin"),
    )
    .await;
    a.result(9).await;
    assert_eq!(person_fields(&t, &moved, &admin).len(), 1);
    a.call(
        10,
        "admin.workspaces.create",
        json!({ "name": "Payments", "admins": [admin] }),
    )
    .await;
    let ws = json!({ "kind": "workspace", "id": a.result(10).await["id"] });
    let direct = json!({ "from": { "kind": "server" }, "method": "tcp" });
    a.call(
        11,
        "proxies.create",
        json!({ "name": "P", "owner": ws,
                "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": 1, "tls": false },
                "line": direct }),
    )
    .await;
    let proxy = a.result(11).await["id"].clone();
    a.call(
        12,
        "profiles.move",
        json!({ "id": moved, "owner": ws,
                "line": { "from": { "kind": "proxy", "id": proxy }, "method": "connect" } }),
    )
    .await;
    a.result(12).await;
    assert!(person_fields(&t, &moved, &admin).is_empty());
}

#[tokio::test]
async fn samples_hold_no_token_and_only_their_author_or_an_editor_deletes_them() {
    let t = start().await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
            "environments": [{ "id": "staging", "name": "staging", "baseUrl": "https://staging.shop.example" }] } }),
    )
    .await;
    let id = a.result(1).await["id"].as_str().unwrap().to_owned();
    let mut alice = viewer(&t, &mut a, 2, "human:oidc:alice").await;
    let mut bob = person(&t, &mut a, 3, "human:oidc:bob", "operator").await;
    let mut carol = person(&t, &mut a, 4, "human:oidc:carol", "operator").await;
    let mut conns = Vec::new();
    for tab in [&mut a, &mut alice, &mut bob, &mut carol] {
        tab.call(90, "api.connect", json!({ "profileId": id }))
            .await;
        conns.push(tab.result(90).await["connId"].clone());
    }
    let [ca, cl, cb, cc] = <[Value; 4]>::try_from(conns).unwrap();

    let mut mine = request("Get one", None);
    mine["headers"] = json!([{ "name": "authorization", "value": "Bearer tok-bob" },
                             { "name": "X-Team", "value": "a" }]);
    mine["params"].as_array_mut().unwrap().push(
        json!({ "in": "header", "name": "X-API-Key", "value": "k-bob", "sendAnyway": false }),
    );
    bob.call(
        1,
        "api.requests.save",
        json!({ "connId": cb, "request": mine.clone() }),
    )
    .await;
    let rid = bob.result(1).await["id"].clone();
    let publish = |conn: &Value, rid: &Value, sample: Option<&Value>| {
        json!({ "connId": conn, "requestId": rid, "sampleId": sample,
                "name": "One user", "description": "Reads one user" })
    };

    // A viewer may not publish (api.write); an operator publishes without the token headers.
    alice
        .call(
            1,
            "api.requests.save",
            json!({ "connId": cl, "request": mine }),
        )
        .await;
    let alice_rid = alice.result(1).await["id"].clone();
    alice
        .call(2, "api.samples.publish", publish(&cl, &alice_rid, None))
        .await;
    alice.error(2, Code::PermissionDenied).await;
    bob.call(2, "api.samples.publish", publish(&cb, &rid, None))
        .await;
    let published = bob.result(2).await;
    assert_eq!(published["leftOut"], json!(["authorization", "X-API-Key"]));
    assert_eq!(published["sample"]["authorName"], "human:oidc:bob");
    let text = published.to_string();
    assert!(!text.contains("tok-bob") && !text.contains("k-bob"));
    let sid = published["sample"]["id"].clone();

    // A value that looks like a secret, where the sample keeps it: the save warns, the publish
    // refuses until it is kept on purpose (audited where, never what).
    let mut leaky = request("Leaky", None);
    leaky["headers"] = json!([{ "name": "X-Trace", "value": "Bearer abc123" }]);
    bob.call(
        10,
        "api.requests.save",
        json!({ "connId": cb, "request": leaky }),
    )
    .await;
    let saved = bob.result(10).await;
    assert_eq!(
        saved["findings"],
        json!([{ "place": "headers.0", "why": "credential" }])
    );
    let leaky_id = saved["id"].clone();
    bob.call(11, "api.samples.publish", publish(&cb, &leaky_id, None))
        .await;
    let refused = bob.error(11, Code::FailedPrecondition).await;
    assert!(refused.message.contains("headers.0"), "{refused:?}");
    let mut kept = publish(&cb, &leaky_id, None);
    kept["kept"] = json!(["headers.0"]);
    bob.call(12, "api.samples.publish", kept).await;
    let leaky_sample = bob.result(12).await["sample"]["id"].clone();
    bob.call(
        13,
        "api.samples.delete",
        json!({ "connId": cb, "id": leaky_sample }),
    )
    .await;
    bob.result(13).await;

    // Everyone who sees the API lists it and copies it into their own requests.
    alice
        .call(3, "api.samples.list", json!({ "connId": cl }))
        .await;
    let list = alice.result(3).await;
    assert_eq!(list["samples"].as_array().unwrap().len(), 1);
    assert_eq!(list["samples"][0]["fit"]["match"]["state"], "notInSpec");
    alice
        .call(4, "api.samples.copy", json!({ "connId": cl, "id": sid }))
        .await;
    let copy = alice.result(4).await;
    assert_eq!(copy["name"], "One user (copy)");
    assert_eq!(copy["headers"], json!([{ "name": "X-Team", "value": "a" }]));

    // Only the author publishes it again; another operator neither replaces nor deletes it.
    carol
        .call(
            1,
            "api.requests.save",
            json!({ "connId": cc, "request": request("x", None) }),
        )
        .await;
    let carol_rid = carol.result(1).await["id"].clone();
    carol
        .call(
            2,
            "api.samples.publish",
            publish(&cc, &carol_rid, Some(&sid)),
        )
        .await;
    carol.error(2, Code::PermissionDenied).await;
    carol
        .call(3, "api.samples.delete", json!({ "connId": cc, "id": sid }))
        .await;
    carol.error(3, Code::PermissionDenied).await;
    bob.call(3, "api.samples.publish", publish(&cb, &rid, Some(&sid)))
        .await;
    assert_eq!(bob.result(3).await["sample"]["id"], sid);

    // An editor of the API deletes it; the copy made stays.
    a.call(91, "api.samples.delete", json!({ "connId": ca, "id": sid }))
        .await;
    a.result(91).await;
    alice
        .call(5, "api.samples.list", json!({ "connId": cl }))
        .await;
    assert_eq!(alice.result(5).await["samples"], json!([]));
    alice
        .call(6, "api.requests.list", json!({ "connId": cl }))
        .await;
    assert_eq!(alice.result(6).await["items"].as_array().unwrap().len(), 2);
}

#[tokio::test]
async fn a_viewer_imports_into_their_own_requests_and_exports_without_secrets() {
    use audit_jsonl::read_records;
    use base64::Engine as _;
    use mightyconsole_server::StartOptions;
    use mightyconsole_server::audit::log_path;

    let t = start_with_durable_audit(StartOptions::default()).await;
    let mut admin = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
                "environments": [
                    { "id": "staging", "name": "Staging", "baseUrl": "https://staging.shop.example" }] } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut alice = viewer(&t, &mut admin, 2, "human:oidc:alice").await;
    alice
        .call(1, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = alice.result(1).await["connId"].clone();

    let collection = json!({ "info": { "name": "c" }, "item": [
        { "name": "One", "request": { "method": "GET", "url": "{{baseUrl}}/users/7",
            "header": [{ "key": "X-Api-Key", "value": "hdr-s3cr3t" },
                       { "key": "X-Trace", "value": "Bearer trace-s3cr3t" }] } }] })
    .to_string();
    let environment = json!({ "values": [
        { "key": "tenant", "value": "acme" },
        { "key": "card", "value": "env-s3cr3t", "type": "secret" }] })
    .to_string();
    alice
        .call(
            2,
            "api.requests.importPostman",
            json!({ "connId": conn, "collection": collection, "environment": environment }),
        )
        .await;
    let done = alice.result(2).await;
    assert_eq!(
        (
            &done["requests"],
            &done["variables"],
            &done["secretVariables"]
        ),
        (&json!(1), &json!(1), &json!(3)),
        "{done}"
    );
    assert_eq!(done["environment"], "staging");
    assert!(!done.to_string().contains("s3cr3t"));
    alice
        .call(3, "api.mine.secrets.status", json!({ "connId": conn }))
        .await;
    let status = alice.result(3).await;
    let mut fields: Vec<&str> = status["secrets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["field"].as_str().unwrap())
        .collect();
    fields.sort_unstable();
    assert_eq!(
        fields,
        [
            "environments.staging.variables.X-Api-Key",
            "environments.staging.variables.X-Trace",
            "environments.staging.variables.card",
        ]
    );
    alice
        .call(4, "api.prefs.get", json!({ "connId": conn }))
        .await;
    assert_eq!(
        alice.result(4).await["variables"],
        json!({ "staging": { "tenant": "acme" } })
    );

    // A pasted command is answered, not saved.
    alice
        .call(
            5,
            "api.requests.parseCurl",
            json!({ "connId": conn,
                    "command": "curl https://staging.shop.example/a -H 'X-K: curl-s3cr3t'" }),
        )
        .await;
    assert_eq!(alice.result(5).await["path"], "/a");

    // A request that still holds a typed value: refused until it is kept on purpose.
    let mut leaky = request("Leaky", None);
    leaky["headers"] = json!([{ "name": "X-Debug", "value": "Bearer kept-value" }]);
    alice
        .call(
            6,
            "api.requests.save",
            json!({ "connId": conn, "request": leaky }),
        )
        .await;
    alice.result(6).await;
    alice
        .call(7, "api.requests.export", json!({ "connId": conn }))
        .await;
    let refused = alice.result(7).await;
    assert_eq!(refused["files"], json!([]));
    let keys: Vec<&Value> = refused["findings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| &f["key"])
        .collect();
    assert_eq!(keys.len(), 1, "{refused}");
    alice
        .call(
            8,
            "api.requests.export",
            json!({ "connId": conn, "format": "postman", "kept": keys }),
        )
        .await;
    let files = alice.result(8).await["files"].clone();
    assert_eq!(files.as_array().unwrap().len(), 2);
    let written: String = files
        .as_array()
        .unwrap()
        .iter()
        .map(|f| {
            let bytes = base64::engine::general_purpose::STANDARD
                .decode(f["base64"].as_str().unwrap())
                .unwrap();
            String::from_utf8(bytes).unwrap()
        })
        .collect();
    assert!(written.contains("kept-value") && written.contains("{{X-Api-Key}}"));
    assert!(!written.contains("s3cr3t"), "{written}");

    alice.disconnect().await;
    admin.disconnect().await;
    let path = log_path(t._dir.path());
    crate::support::log_settled(&path).await;
    t.server.shutdown().await.unwrap();
    let records = read_records(&path).unwrap();
    let log = records
        .iter()
        .map(|r| serde_json::to_string(&r.entry).unwrap())
        .collect::<Vec<_>>()
        .join("\n");
    for action in ["api.requests.importPostman", "api.requests.export"] {
        assert!(log.contains(action), "{action} is audited");
    }
    assert!(log.contains("variables.card"), "the secret's name is noted");
    assert!(
        !log.contains("s3cr3t") && !log.contains("kept-value"),
        "{log}"
    );
}

#[tokio::test]
async fn only_editors_count_the_people_with_their_own_data_on_an_api() {
    let t = start().await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
            "environments": [{ "id": "staging", "name": "staging", "baseUrl": "https://staging.shop.example" }] } }),
    )
    .await;
    let id = a.result(1).await["id"].as_str().unwrap().to_owned();
    let mut alice = viewer(&t, &mut a, 2, "human:oidc:alice").await;
    let mut bob = viewer(&t, &mut a, 3, "human:oidc:bob").await;
    let mut carol = viewer(&t, &mut a, 4, "human:oidc:carol").await;
    let mut dave = person(&t, &mut a, 5, "human:oidc:dave", "operator").await;
    let mut conns = Vec::new();
    for tab in [&mut alice, &mut bob, &mut carol, &mut dave] {
        tab.call(90, "api.connect", json!({ "profileId": id }))
            .await;
        conns.push(tab.result(90).await["connId"].clone());
    }
    let [cl, cb, cc, cd] = <[Value; 4]>::try_from(conns).unwrap();
    let count = |n: u32| (n, json!({ "profileId": id }));
    let (n, input) = count(10);
    a.call(n, "api.people", input).await;
    assert_eq!(
        a.result(n).await["people"],
        0,
        "opening an API keeps nothing of one's own"
    );

    // Each source on its own: a request (Alice), settings (Bob), an own credential (Carol).
    alice
        .call(
            1,
            "api.requests.save",
            json!({ "connId": cl, "request": request("Mine", None) }),
        )
        .await;
    alice.result(1).await;
    bob.call(
        1,
        "api.prefs.set",
        json!({ "connId": cb, "activeEnvironment": "staging" }),
    )
    .await;
    bob.result(1).await;
    carol
        .call(
            1,
            "api.mine.secrets.set",
            json!({ "connId": cc, "field": "environments.staging.schemes.bearerAuth", "value": "tok" }),
        )
        .await;
    carol.result(1).await;
    // Alice with all three is one person.
    alice
        .call(
            2,
            "api.prefs.set",
            json!({ "connId": cl, "activeEnvironment": "staging" }),
        )
        .await;
    alice.result(2).await;
    alice
        .call(
            3,
            "api.mine.secrets.set",
            json!({ "connId": cl, "field": "environments.staging.schemes.bearerAuth", "value": "tok" }),
        )
        .await;
    alice.result(3).await;
    // Dave keeps only a sample: the API's, not his own data.
    dave.call(
        1,
        "api.requests.save",
        json!({ "connId": cd, "request": request("Shared", None) }),
    )
    .await;
    let rid = dave.result(1).await["id"].clone();
    dave.call(
        2,
        "api.samples.publish",
        json!({ "connId": cd, "requestId": rid, "name": "One user", "description": "" }),
    )
    .await;
    dave.result(2).await;
    dave.call(
        3,
        "api.requests.delete",
        json!({ "connId": cd, "ids": [rid] }),
    )
    .await;
    dave.result(3).await;

    // What is in his trash he may still bring back: it is his until it is deleted for good.
    let (n, input) = count(12);
    a.call(n, "api.people", input).await;
    assert_eq!(a.result(n).await["people"], 4);
    dave.call(4, "api.trash.delete", json!({ "connId": cd }))
        .await;
    dave.result(4).await;

    let (n, input) = count(11);
    a.call(n, "api.people", input).await;
    assert_eq!(a.result(n).await["people"], 3);

    // Only an editor asks: a viewer and an operator of a shared API are refused.
    for (tab, n) in [(&mut alice, 20), (&mut dave, 21)] {
        tab.call(n, "api.people", json!({ "profileId": id })).await;
        tab.error(n, Code::PermissionDenied).await;
    }
}
