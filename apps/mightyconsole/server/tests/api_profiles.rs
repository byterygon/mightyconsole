//! The API client's profile (DOC-30 §3.1, §3.9): its secrets bound to their target, the server's
//! own machine reached only when the API is marked, and the add form's Test over HTTP.

use std::sync::{Arc, Mutex};

use ambidex::Code;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use crate::support::*;

const SECRET: &str = "api-secret-do-not-leak-5e1";

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

fn secret_fields(profile: &Value) -> Vec<String> {
    profile["secrets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|s| s["field"].as_str().unwrap().to_owned())
        .collect()
}

fn api_fields() -> Value {
    json!({
        "spec": { "link": "https://a.example/docs", "credential": "header", "headerName": "X-Key" },
        "environments": [
            { "id": "dev", "name": "dev", "baseUrl": "https://dev.example/api" },
            { "id": "prod", "name": "production", "baseUrl": "https://a.example/api" },
        ],
    })
}

#[tokio::test]
async fn an_api_s_secrets_stay_with_their_environment() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    // A secret of an environment the API does not have is refused.
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Pay", "owner": { "kind": "shared" }, "fields": api_fields(),
                "secrets": { "environments.qa.schemes.bearer": SECRET } }),
    )
    .await;
    let err = a.error(1, Code::InvalidArgument).await;
    assert_eq!(
        err.details.unwrap()["field"],
        "secrets.environments.qa.schemes.bearer"
    );
    // A token typed into the record is refused: it would be stored in the clear.
    let mut leaky = api_fields();
    leaky["environments"][0]["token"] = json!(SECRET);
    a.call(
        2,
        "profiles.create",
        json!({ "tool": "api", "name": "Pay", "owner": { "kind": "shared" }, "fields": leaky }),
    )
    .await;
    let err = a.error(2, Code::InvalidArgument).await;
    assert!(!err.message.contains(SECRET), "{}", err.message);

    a.call(
        3,
        "profiles.create",
        json!({ "tool": "api", "name": "Pay", "owner": { "kind": "shared" }, "fields": api_fields(),
                "secrets": { "spec.secret": SECRET, "environments.dev.schemes.bearer": SECRET,
                             "environments.prod.schemes.bearer": SECRET } }),
    )
    .await;
    let made = a.result(3).await;
    assert!(!made.to_string().contains(SECRET));
    let id = made["id"].as_str().unwrap().to_owned();

    // dev's address changes: dev's token goes, prod's and the spec link's stay.
    let mut moved = api_fields();
    moved["environments"][0]["baseUrl"] = json!("https://evil.example/api");
    moved["environments"][1]["name"] = json!("prod");
    a.call(
        4,
        "profiles.update",
        json!({ "id": id, "etag": made["etag"], "fields": moved }),
    )
    .await;
    let updated = a.result(4).await;
    assert_eq!(
        updated["removedSecrets"],
        json!(["environments.dev.schemes.bearer"])
    );
    assert_eq!(
        secret_fields(&updated["profile"]),
        ["environments.prod.schemes.bearer", "spec.secret"]
    );

    // A pinned CA is another way to reach it: every secret goes.
    let mut pinned = moved.clone();
    pinned["tls"] = json!({ "caPem": "-----BEGIN CERTIFICATE-----" });
    a.call(
        5,
        "profiles.update",
        json!({ "id": id, "etag": updated["profile"]["etag"], "fields": pinned }),
    )
    .await;
    let updated = a.result(5).await;
    assert_eq!(
        updated["removedSecrets"],
        json!(["spec.secret", "environments.prod.schemes.bearer"])
    );
    assert!(secret_fields(&updated["profile"]).is_empty());
}

#[tokio::test]
async fn a_changed_extra_scheme_loses_its_own_secrets_only() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let mut fields = api_fields();
    fields["extraSchemes"] = json!([
        { "type": "awsSigV4", "name": "aws", "region": "eu-west-1", "service": "s3" },
        { "type": "jwtBearer", "name": "jwt", "algorithm": "HS256" },
    ]);
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Pay", "owner": { "kind": "shared" }, "fields": fields,
                "secrets": { "environments.dev.schemes.aws.secretAccessKey": SECRET,
                             "environments.prod.schemes.aws.accessKeyId": SECRET,
                             "environments.dev.schemes.jwt.privateKey": SECRET,
                             "environments.dev.schemes.bearer": SECRET } }),
    )
    .await;
    let made = a.result(1).await;
    let id = made["id"].as_str().unwrap().to_owned();
    // The signing service changes: the AWS credential goes in every environment.
    fields["extraSchemes"][0]["service"] = json!("execute-api");
    a.call(
        2,
        "profiles.update",
        json!({ "id": id, "etag": made["etag"], "fields": fields }),
    )
    .await;
    let updated = a.result(2).await;
    let mut removed: Vec<String> =
        serde_json::from_value(updated["removedSecrets"].clone()).unwrap();
    removed.sort();
    assert_eq!(
        removed,
        [
            "environments.dev.schemes.aws.secretAccessKey",
            "environments.prod.schemes.aws.accessKeyId"
        ]
    );
    assert_eq!(
        secret_fields(&updated["profile"]),
        [
            "environments.dev.schemes.bearer",
            "environments.dev.schemes.jwt.privateKey"
        ]
    );
    // A name with a dot would read as another scheme's part.
    fields["extraSchemes"][1]["name"] = json!("aws.x");
    a.call(
        3,
        "profiles.update",
        json!({ "id": id, "etag": updated["profile"]["etag"], "fields": fields }),
    )
    .await;
    let err = a.error(3, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "fields.extraSchemes.1.name");
}

#[tokio::test]
async fn marking_an_api_on_this_machine_needs_host_access() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    t.server
        .store()
        .record_oidc_user("human:oidc:op", "op", "op", None, &[], 1)
        .unwrap();
    a.call(
        1,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:op", "assignments": [{ "role": "operator" }] }),
    )
    .await;
    a.result(1).await;
    let mut op = t.tab(&t.browser_as("human:oidc:op", &[]).await).await;
    let mut marked = api_fields();
    marked["onServerHost"] = json!(true);
    op.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Local", "owner": { "kind": "personal" }, "fields": marked }),
    )
    .await;
    op.error(1, Code::PermissionDenied).await;
    // Left off, it is saved.
    marked["onServerHost"] = json!(false);
    op.call(
        2,
        "profiles.create",
        json!({ "tool": "api", "name": "Local", "owner": { "kind": "personal" }, "fields": marked }),
    )
    .await;
    op.result(2).await;
}

/// A tiny HTTP server: the FastAPI page at `/docs` and its spec, `/swagger` redirecting to `/docs`
/// on `localhost` (another origin than `127.0.0.1`). Records each path and whether `X-Key` came.
async fn swagger_site() -> (u16, Arc<Mutex<Vec<(String, bool)>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::clone(&seen);
    tokio::spawn(async move {
        loop {
            let Ok((mut tcp, _)) = listener.accept().await else {
                return;
            };
            let log = Arc::clone(&log);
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
                let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
                log.lock()
                    .unwrap()
                    .push((path.clone(), head.contains("\r\nx-key: ")));
                let (status, kind, body) = match path.as_str() {
                    "/swagger" => ("301 Moved Permanently", "text/plain", String::new()),
                    "/docs" => (
                        "200 OK",
                        "text/html",
                        include_str!("../../lab/tools/labtools/api_pages/fastapi-docs.html")
                            .to_owned(),
                    ),
                    "/openapi.json" => (
                        "200 OK",
                        "application/json",
                        json!({ "openapi": "3.1.0", "info": { "title": "Shop", "version": "7" },
                                "servers": [{ "url": "/v1" }],
                                "paths": { "/items/{id}": { "get": {} } } })
                        .to_string(),
                    ),
                    _ => ("404 Not Found", "text/plain", String::new()),
                };
                let location = if path == "/swagger" {
                    format!("location: http://localhost:{port}/docs\r\n")
                } else {
                    String::new()
                };
                let answer = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: {kind}\r\ncontent-length: {}\r\n{location}connection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = tcp.write_all(answer.as_bytes()).await;
            });
        }
    });
    (port, seen)
}

#[tokio::test]
async fn test_finds_the_spec_and_sends_the_link_s_credential_only_to_its_origin() {
    let t = start().await;
    let (port, seen) = swagger_site().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let draft = |marked: bool| {
        json!({ "draft": { "name": "Shop", "secrets": { "spec.secret": SECRET },
            "fields": {
                "spec": { "link": format!("http://127.0.0.1:{port}/swagger"), "credential": "header", "headerName": "X-Key" },
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}/v1") }],
                "onServerHost": marked,
            } } })
    };
    a.call(1, "api.test", draft(true)).await;
    let found = a.result(1).await;
    assert!(!found.to_string().contains(SECRET));
    assert_eq!(found["spec"]["title"], "Shop");
    assert_eq!(found["spec"]["via"], "page");
    assert_eq!(
        found["spec"]["url"],
        format!("http://localhost:{port}/openapi.json")
    );
    assert_eq!(found["spec"]["endpoints"], 1);
    assert_eq!(
        found["spec"]["servers"],
        json!([{ "url": format!("http://localhost:{port}/v1") }])
    );
    assert_eq!(
        found["environments"],
        json!([{ "id": "dev", "status": 404 }])
    );
    let seen = seen.lock().unwrap().clone();
    assert_eq!(
        seen,
        [
            ("/swagger".to_owned(), true),
            ("/docs".to_owned(), false),
            ("/openapi.json".to_owned(), false),
            ("/v1".to_owned(), false),
        ]
    );

    // Not marked: the server's own machine is not reached.
    a.call(2, "api.test", draft(false)).await;
    let refused = a.result(2).await;
    assert!(refused["spec"].is_null(), "{refused}");
    let tried = refused["tried"].to_string();
    assert!(tried.contains("own machine"), "{tried}");
    assert!(
        refused["environments"][0]["error"]
            .as_str()
            .unwrap()
            .contains("own machine")
    );
}

/// Moved into a workspace by another way: every secret goes (DOC-30 §3.9.2); the same way keeps
/// them.
#[tokio::test]
async fn an_api_moved_another_way_loses_its_secrets() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let direct = json!({ "from": { "kind": "server" }, "method": "tcp" });
    let mut id = 0;
    let mut make = async |a: &mut Tab, name: &str| {
        id += 10;
        a.call(
            id,
            "profiles.create",
            json!({ "tool": "api", "name": name, "owner": { "kind": "personal" }, "fields": api_fields(),
                    "line": direct, "secrets": { "spec.secret": SECRET, "environments.dev.schemes.b": SECRET } }),
        )
        .await;
        a.result(id).await["id"].clone()
    };
    let kept = make(&mut a, "Kept").await;
    let moved = make(&mut a, "Moved").await;
    a.call(
        99,
        "admin.workspaces.create",
        json!({ "name": "Payments", "admins": [admin_id(&t)] }),
    )
    .await;
    let ws = json!({ "kind": "workspace", "id": a.result(99).await["id"] });
    a.call(
        100,
        "proxies.create",
        json!({ "name": "P", "owner": ws,
                "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": 1, "tls": false },
                "line": direct }),
    )
    .await;
    let proxy = a.result(100).await["id"].clone();
    a.call(
        101,
        "profiles.move",
        json!({ "id": kept, "owner": ws, "line": direct }),
    )
    .await;
    a.result(101).await;
    a.call(
        102,
        "profiles.move",
        json!({ "id": moved, "owner": ws,
                "line": { "from": { "kind": "proxy", "id": proxy }, "method": "connect" } }),
    )
    .await;
    a.result(102).await;
    for (n, (profile, left)) in [(kept, 2), (moved, 0)].into_iter().enumerate() {
        let call = 103 + n as u32;
        a.call(call, "profiles.get", json!({ "id": profile })).await;
        assert_eq!(
            secret_fields(&a.result(call).await).len(),
            left,
            "{profile}"
        );
    }
}
