//! Sending a request (DOC-30 §3.8, §3.9): built under the environment's base URL, the credential
//! added by the server (mine, else the API's), Read and Write by method, protected environments,
//! redirects followed only when asked and under the base path, large bodies in parts, gzip undone, and every send audited with
//! identifiers only; the cookie jar and history are the sender's own (§3.16, TSK-266).

use std::io::Write as _;
use std::sync::Arc;
use std::time::Duration;

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use crate::support::*;

const BIG: usize = 3 * 1024 * 1024 / 2;

fn spec() -> Value {
    json!({ "openapi": "3.0.3", "info": { "title": "Echo", "version": "1" },
        "security": [{ "bearerAuth": [] }],
        "components": { "securitySchemes": {
            "bearerAuth": { "type": "http", "scheme": "bearer" },
            "digestAuth": { "type": "http", "scheme": "digest" } } },
        "paths": {
            "/echo/{id}": { "get": { "operationId": "echo", "parameters": [
                { "name": "id", "in": "path", "required": true, "schema": { "type": "string" } },
                { "name": "q", "in": "query", "schema": { "type": "string" } }], "responses": {
                    "200": { "content": { "application/json": { "schema": {
                        "type": "object", "required": ["method", "target"],
                        "properties": { "body": { "type": "integer" } } } } } } } } },
            "/items": { "post": { "operationId": "addItem", "responses": {} } },
        } })
}

/// Answers `/openapi.json` with the spec, `/v1/redirect` with a 302, `/v1/big` with a body over
/// the inline size, `/v1/gzip` gzipped, `/v1/login` with a session cookie, and anything else with
/// what it received as JSON.
pub async fn echo_site() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let Ok((mut tcp, _)) = listener.accept().await else {
                return;
            };
            tokio::spawn(async move {
                let mut data = Vec::new();
                let mut buf = [0u8; 8192];
                let head_end = loop {
                    if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                        break at + 4;
                    }
                    match tcp.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => data.extend_from_slice(&buf[..n]),
                    }
                };
                let head = String::from_utf8_lossy(&data[..head_end]).into_owned();
                let mut lines = head.split("\r\n");
                let first: Vec<&str> = lines.next().unwrap_or_default().split(' ').collect();
                let headers: Vec<(String, String)> = lines
                    .filter_map(|l| l.split_once(": "))
                    .map(|(k, v)| (k.to_ascii_lowercase(), v.to_owned()))
                    .collect();
                let length: usize = headers
                    .iter()
                    .find(|(k, _)| k == "content-length")
                    .and_then(|(_, v)| v.parse().ok())
                    .unwrap_or(0);
                while data.len() < head_end + length {
                    match tcp.read(&mut buf).await {
                        Ok(0) | Err(_) => break,
                        Ok(n) => data.extend_from_slice(&buf[..n]),
                    }
                }
                let body = String::from_utf8_lossy(&data[head_end..]).into_owned();
                let (method, target) = (first[0], first.get(1).copied().unwrap_or_default());
                let authorization = headers
                    .iter()
                    .find(|(k, _)| k == "authorization")
                    .map(|(_, v)| v.as_str());
                let (status, extra, payload): (&str, String, Vec<u8>) = match target {
                    // An OAuth 2 token endpoint (RFC 6749): each grant is kept in GRANTS.
                    "/token" => token_answer(&body, authorization),
                    "/v1/needs-token" if authorization == Some("Bearer tok-1") => {
                        ("401 Unauthorized", String::new(), b"{}".to_vec())
                    }
                    "/v1/always401" => ("401 Unauthorized", String::new(), b"{}".to_vec()),
                    // HTTP Digest (RFC 7616): a challenge until a Digest answer comes.
                    "/v1/digest" if !authorization.is_some_and(|a| a.starts_with("Digest ")) => (
                        "401 Unauthorized",
                        format!("www-authenticate: Basic realm=\"r\"\r\nwww-authenticate: Digest realm=\"{DIGEST_REALM}\", qop=\"auth\", algorithm=SHA-256, nonce=\"n0nce\", opaque=\"op\"\r\n"),
                        b"{}".to_vec(),
                    ),
                    "/openapi.json" => ("200 OK", String::new(), spec().to_string().into_bytes()),
                    "/v1/redirect" => (
                        "302 Found",
                        "location: /v1/echo/2\r\n".into(),
                        Vec::new(),
                    ),
                    "/v1/keep" => (
                        "307 Temporary Redirect",
                        "location: /v1/echo/3\r\nset-cookie: hop=h0p; Path=/v1\r\n".into(),
                        Vec::new(),
                    ),
                    // Followed to a path that closes the connection with no answer.
                    "/v1/broken" => ("302 Found", "location: /v1/gone\r\n".into(), Vec::new()),
                    "/v1/gone" => return,
                    // A redirect that repeats the query, as one that adds a slash does.
                    t if t.starts_with("/v1/slash?") => (
                        "301 Moved Permanently",
                        format!("location: {}\r\n", t.replacen('?', "/?", 1)),
                        Vec::new(),
                    ),
                    // A redirect to a login page that keeps the way back, in its own spelling.
                    t if t.starts_with("/v1/back?") => {
                        let back: String =
                            url::form_urlencoded::byte_serialize(t.as_bytes()).collect();
                        (
                            "302 Found",
                            format!("location: login?return={}\r\n", back.replace("%2F", "%2f").replace("%3D", "%3d").replace("%3F", "%3f")),
                            Vec::new(),
                        )
                    }
                    "/v1/loop" => ("302 Found", "location: loop\r\n".into(), Vec::new()),
                    "/v1/up" => ("302 Found", "location: /admin\r\n".into(), Vec::new()),
                    "/v1/away" => (
                        "302 Found",
                        "location: http://localhost:1/v1/echo/1\r\n".into(),
                        Vec::new(),
                    ),
                    "/v1/big" => ("200 OK", String::new(), vec![b'x'; BIG]),
                    "/v1/login" => (
                        "200 OK",
                        "set-cookie: sid=s3cr3t-sid; Path=/v1; HttpOnly\r\n".into(),
                        b"{}".to_vec(),
                    ),
                    "/v1/gzip" => {
                        let mut gz = flate2::write::GzEncoder::new(
                            Vec::new(),
                            flate2::Compression::default(),
                        );
                        gz.write_all(b"{\"zipped\":true}").unwrap();
                        (
                            "200 OK",
                            "content-encoding: gzip\r\n".into(),
                            gz.finish().unwrap(),
                        )
                    }
                    _ => (
                        "200 OK",
                        String::new(),
                        json!({ "method": method, "target": target,
                            "headers": headers.iter().map(|(k, v)| json!([k, v])).collect::<Vec<_>>(),
                            "body": body })
                        .to_string()
                        .into_bytes(),
                    ),
                };
                let head = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: application/json\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = tcp.write_all(head.as_bytes()).await;
                let _ = tcp.write_all(&payload).await;
            });
        }
    });
    port
}

const DIGEST_REALM: &str = "echo@test";

/// The grants the token endpoint of [`echo_site`] was asked for: `grant_type`, and `basic` when
/// the client came in the header.
static GRANTS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

fn token_answer(body: &str, authorization: Option<&str>) -> (&'static str, String, Vec<u8>) {
    let form: std::collections::HashMap<String, String> =
        url::form_urlencoded::parse(body.as_bytes())
            .into_owned()
            .collect();
    let grant = form.get("grant_type").cloned().unwrap_or_default();
    let basic = authorization.is_some_and(|a| a.starts_with("Basic "));
    let n = {
        let mut grants = GRANTS.lock().unwrap();
        grants.push(format!("{grant}{}", if basic { " basic" } else { "" }));
        grants.len()
    };
    if grant == "password" && form.get("password").map(String::as_str) != Some("right") {
        let user = form.get("username").cloned().unwrap_or_default();
        let answer = json!({ "error": "invalid_grant", "error_description": format!("bad password for {user}") });
        return (
            "400 Bad Request",
            String::new(),
            answer.to_string().into_bytes(),
        );
    }
    let answer = json!({ "access_token": format!("tok-{n}"), "token_type": "Bearer",
                         "expires_in": 3600, "refresh_token": format!("ref-{n}") });
    ("200 OK", String::new(), answer.to_string().into_bytes())
}

pub async fn person(t: &TestServer, admin: &mut Tab, n: u32, user: &str, role: &str) -> Tab {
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

fn get_echo(id: &str) -> Value {
    json!({ "kind": "request", "name": "echo", "endpoint": "GET /echo/{}", "method": "GET",
            "path": "/echo/{id}",
            "params": [{ "in": "path", "name": "id", "value": id, "sendAnyway": false },
                       { "in": "query", "name": "q", "value": "a b", "sendAnyway": false }],
            "headers": [{ "name": "X-Note", "value": "{{note}}" }],
            "auth": { "kind": "inherit" }, "variables": {} })
}

pub fn outside(method: &str, path: &str) -> Value {
    json!({ "kind": "request", "name": "x", "method": method, "path": path, "params": [],
            "headers": [], "auth": { "kind": "none" }, "variables": {},
            "body": { "mediaType": "application/json", "text": "{\"n\":1}", "form": [] } })
}

pub fn echoed(out: &Value) -> Value {
    let body = BASE64
        .decode(out["body"]["base64"].as_str().unwrap())
        .unwrap();
    serde_json::from_slice(&body).unwrap()
}

pub fn header<'a>(echo: &'a Value, name: &str) -> Option<&'a str> {
    echo["headers"]
        .as_array()?
        .iter()
        .find(|h| h[0] == name)
        .and_then(|h| h[1].as_str())
}

#[tokio::test]
async fn a_send_goes_under_the_base_url_with_the_right_credential_and_is_audited() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        mightyconsole_server::StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..mightyconsole_server::StartOptions::default()
        },
    )
    .await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let base = format!("http://127.0.0.1:{port}/v1");
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Echo", "owner": { "kind": "shared" }, "fields": {
                "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
                "environments": [
                    { "id": "dev", "name": "dev", "baseUrl": base, "variables": { "note": "shared" } },
                    { "id": "prod", "name": "production", "baseUrl": base, "protected": true, "variables": { "note": "shared" } }],
                "onServerHost": true },
                "secrets": { "environments.dev.schemes.bearerAuth": "api-token-1" } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut viewer = person(&t, &mut admin, 2, "human:oidc:bob", "viewer").await;
    let mut operator = person(&t, &mut admin, 3, "human:oidc:carol", "operator").await;

    viewer
        .call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = viewer.result(10).await["connId"].clone();
    // Wait for the spec copy the connect started.
    let mut n = 11;
    loop {
        viewer
            .call(n, "api.spec.versions", json!({ "connId": conn }))
            .await;
        if viewer.result(n).await["current"] == 1 || n > 200 {
            break;
        }
        n += 1;
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    // A viewer sends a GET of the spec: the API's token, variables resolved, the path value
    // one segment.
    let send = |request: Value| json!({ "connId": conn, "environment": "dev", "request": request });
    viewer
        .call(300, "api.send.read", send(get_echo("4 2")))
        .await;
    let out = viewer.result(300).await;
    assert_eq!(out["status"], 200, "{out}");
    let echo = echoed(&out);
    assert_eq!(echo["method"], "GET");
    assert_eq!(echo["target"], "/v1/echo/4%202?q=a+b");
    assert_eq!(header(&echo, "authorization"), Some("Bearer api-token-1"));
    assert_eq!(header(&echo, "x-note"), Some("shared"));
    assert_eq!(
        out["credential"],
        json!({ "whose": "api", "scheme": "bearerAuth" })
    );
    assert_eq!(out["unencrypted"], true);
    let timeline = out["timeline"].to_string();
    // The whole header value is the secret the credential added, so all of it is masked.
    assert!(
        timeline.contains(r#"{"name":"Authorization","value":"•••"}"#),
        "{timeline}"
    );
    assert!(!timeline.contains("api-token-1"));

    // Redirects are followed when the request says so: only under the base path of the same
    // origin, with the credential again, and at most as often as it says.
    let to = |method: &str, path: &str, settings: Value| {
        let mut request = outside(method, path);
        request["auth"] = json!({ "kind": "scheme", "scheme": "bearerAuth" });
        request["settings"] = settings;
        request
    };
    let follow = json!({ "followRedirects": true });
    operator
        .call(100, "api.connect", json!({ "profileId": id }))
        .await;
    let operators = operator.result(100).await["connId"].clone();
    let write =
        |request: Value| json!({ "connId": operators, "environment": "dev", "request": request });
    operator
        .call(
            101,
            "api.send.write",
            write(to("POST", "/redirect", follow.clone())),
        )
        .await;
    let out = operator.result(101).await;
    let echo = echoed(&out);
    assert_eq!(
        (&echo["method"], &echo["target"]),
        (&json!("GET"), &json!("/v1/echo/2"))
    );
    assert_eq!(echo["body"], "", "a 302 to a POST leaves the body out");
    assert_eq!(header(&echo, "content-type"), None);
    assert_eq!(header(&echo, "authorization"), Some("Bearer api-token-1"));
    let hop = &out["timeline"]["redirects"][0];
    assert_eq!(out["timeline"]["redirects"].as_array().unwrap().len(), 1);
    assert_eq!(
        (&hop["status"], &hop["method"], &hop["location"]),
        (&json!(302), &json!("POST"), &json!("/v1/echo/2"))
    );
    assert!(
        out.get("check").is_none(),
        "another endpoint answered: {out}"
    );
    // 307 keeps the method and the body, and the cookie the hop set goes along.
    operator
        .call(
            102,
            "api.send.write",
            write(to("PURGE", "/keep", follow.clone())),
        )
        .await;
    let out = operator.result(102).await;
    let echo = echoed(&out);
    assert_eq!(
        (&echo["method"], &echo["body"]),
        (&json!("PURGE"), &json!("{\"n\":1}"))
    );
    assert_eq!(header(&echo, "cookie"), Some("hop=h0p"));
    assert_eq!(out["cookiesSet"][0]["name"], "hop");
    // Cookies off: neither sent nor kept.
    let off = json!({ "followRedirects": true, "cookies": false });
    operator
        .call(103, "api.send.write", write(to("PURGE", "/keep", off)))
        .await;
    let out = operator.result(103).await;
    assert_eq!(header(&echoed(&out), "cookie"), None);
    assert_eq!(out["cookiesSet"], json!([]));
    // A protected environment was confirmed for one path: a Write is not repeated on another.
    let mut protected = write(to("POST", "/keep", follow.clone()));
    protected["environment"] = json!("prod");
    protected["protectedConfirmed"] = json!(true);
    protected["request"]["auth"] = json!({ "kind": "none" });
    operator.call(104, "api.send.write", protected).await;
    let out = operator.result(104).await;
    assert_eq!(
        (&out["status"], &out["timeline"]["redirects"]),
        (&json!(307), &json!([]))
    );
    // Out of the base path or the origin, or once too often: the 3xx is shown.
    for (n, path, settings, hops) in [
        (105, "/up", follow.clone(), 0),
        (106, "/away", follow.clone(), 0),
        (107, "/loop", follow.clone(), 5),
        (
            108,
            "/loop",
            json!({ "followRedirects": true, "maxRedirects": 2 }),
            2,
        ),
        (109, "/loop", json!({ "maxRedirects": 2 }), 0),
    ] {
        operator
            .call(n, "api.send.read", write(to("GET", path, settings)))
            .await;
        let out = operator.result(n).await;
        assert_eq!(out["status"], 302, "{path}");
        assert_eq!(
            out["timeline"]["redirects"].as_array().unwrap().len(),
            hops,
            "{path}"
        );
        assert_eq!(
            out["redirect"].get("follow").is_some(),
            path == "/loop",
            "{path}"
        );
    }
    operator
        .call(
            113,
            "api.send.read",
            write(to("GET", "/broken", follow.clone())),
        )
        .await;
    operator.error(113, Code::Unavailable).await;
    // A custom method is a Write.
    viewer
        .call(110, "api.send.read", send(outside("PURGE", "/echo/1")))
        .await;
    viewer.error(110, Code::InvalidArgument).await;
    viewer
        .call(111, "api.send.write", send(outside("PURGE", "/echo/1")))
        .await;
    viewer.error(111, Code::PermissionDenied).await;
    // The headers a send would add, without sending: the token is never told.
    viewer
        .call(112, "api.send.preview", send(get_echo("1")))
        .await;
    let told = viewer.result(112).await;
    let rows = told["added"].as_array().unwrap();
    assert!(
        rows.contains(&json!({ "name": "Authorization", "value": "•••", "from": "credential" })),
        "{told}"
    );
    assert!(!told.to_string().contains("api-token-1"));

    // A dot value cannot climb out of the base path.
    viewer
        .call(301, "api.send.read", send(get_echo("..")))
        .await;
    assert_eq!(
        echoed(&viewer.result(301).await)["target"],
        "/v1/echo/%2E%2E?q=a+b"
    );

    // My own token wins over the API's.
    viewer
        .call(
            302,
            "api.mine.secrets.set",
            json!({ "connId": conn, "field": "environments.dev.schemes.bearerAuth", "value": "bob-token" }),
        )
        .await;
    viewer.result(302).await;
    viewer.call(303, "api.send.read", send(get_echo("1"))).await;
    let out = viewer.result(303).await;
    assert_eq!(
        header(&echoed(&out), "authorization"),
        Some("Bearer bob-token")
    );
    assert_eq!(out["credential"]["whose"], "mine");

    // A kept response never holds the credential, though the echo reflects it.
    viewer
        .call(
            310,
            "api.prefs.set",
            json!({ "connId": conn, "historyBodies": true }),
        )
        .await;
    viewer.result(310).await;
    viewer.call(311, "api.send.read", send(get_echo("1"))).await;
    assert_eq!(
        header(&echoed(&viewer.result(311).await), "authorization"),
        Some("Bearer bob-token")
    );
    viewer
        .call(312, "api.history.list", json!({ "connId": conn }))
        .await;
    let newest = viewer.result(312).await["entries"][0]["id"].clone();
    viewer
        .call(
            313,
            "api.history.get",
            json!({ "connId": conn, "id": newest }),
        )
        .await;
    let kept = viewer.result(313).await;
    let body =
        String::from_utf8(BASE64.decode(kept["bodyBase64"].as_str().unwrap()).unwrap()).unwrap();
    for text in [kept.to_string(), body] {
        assert!(!text.contains("bob-token"), "{text}");
        assert!(!text.contains("api-token-1"), "{text}");
    }

    // The answer is checked against the spec, and the difference counted for the drift report
    // with no value of the answer (§3.8.5, §3.17.9).
    viewer.call(320, "api.send.read", send(get_echo("2"))).await;
    let out = viewer.result(320).await;
    assert_eq!(out["check"]["mismatches"][0]["kind"], "type", "{out}");
    assert_eq!(out["check"]["mismatches"][0]["path"], "/body", "{out}");
    viewer
        .call(321, "api.drift.list", json!({ "connId": conn }))
        .await;
    let report = viewer.result(321).await;
    let row = &report["rows"][0];
    assert_eq!(
        (&row["endpoint"], &row["path"], &row["kind"], &row["found"]),
        (
            &json!("GET /echo/{}"),
            &json!("$.body"),
            &json!("type"),
            &json!("string")
        ),
        "{report}"
    );
    assert!(row["count"].as_u64().unwrap() >= 2, "{report}");
    assert!(!report.to_string().contains("token"), "{report}");
    // Only the API's editors clear it: a viewer has no api.write, an operator does not edit it.
    viewer
        .call(322, "api.drift.clear", json!({ "connId": conn }))
        .await;
    viewer.error(322, Code::PermissionDenied).await;
    operator
        .call(323, "api.connect", json!({ "profileId": id }))
        .await;
    let theirs = operator.result(323).await["connId"].clone();
    operator
        .call(324, "api.drift.clear", json!({ "connId": theirs }))
        .await;
    operator.error(324, Code::PermissionDenied).await;
    admin
        .call(325, "api.connect", json!({ "profileId": id }))
        .await;
    let mine = admin.result(325).await["connId"].clone();
    admin
        .call(326, "api.drift.clear", json!({ "connId": mine }))
        .await;
    assert_eq!(admin.result(326).await["cleared"], 1);

    // A viewer cannot send what writes, nor a write method through the read procedure.
    viewer
        .call(304, "api.send.write", send(outside("POST", "/items")))
        .await;
    viewer.error(304, Code::PermissionDenied).await;
    viewer
        .call(305, "api.send.read", send(outside("POST", "/items")))
        .await;
    viewer.error(305, Code::InvalidArgument).await;
    viewer
        .call(306, "api.send.read", send(outside("TRACE", "/items")))
        .await;
    viewer.error(306, Code::InvalidArgument).await;
    viewer
        .call(307, "api.send.read", send(outside("GET", "/../admin")))
        .await;
    viewer.error(307, Code::InvalidArgument).await;
    let mut unknown = get_echo("1");
    unknown["headers"][0]["value"] = json!("{{nope}}");
    viewer.call(308, "api.send.read", send(unknown)).await;
    let refused = viewer.error(308, Code::InvalidArgument).await;
    assert!(refused.message.contains("nope"), "{}", refused.message);

    // Redirects are shown, not followed; a large body comes in parts; gzip is undone.
    viewer
        .call(309, "api.send.read", send(outside("GET", "/redirect")))
        .await;
    let out = viewer.result(309).await;
    assert_eq!(out["status"], 302);
    assert_eq!(
        out["redirect"],
        json!({ "location": "/v1/echo/2", "follow": "/echo/2" })
    );
    viewer
        .call(310, "api.send.read", send(outside("GET", "/big")))
        .await;
    let out = viewer.result(310).await;
    assert_eq!(out["body"]["bytes"], BIG);
    let response = out["body"]["responseId"].clone();
    let first = BASE64
        .decode(out["body"]["base64"].as_str().unwrap())
        .unwrap();
    viewer
        .call(
            311,
            "api.response.read",
            json!({ "connId": conn, "responseId": response, "offset": first.len() }),
        )
        .await;
    let part = viewer.result(311).await;
    assert_eq!(part["end"], true);
    let rest = BASE64.decode(part["base64"].as_str().unwrap()).unwrap();
    assert_eq!(first.len() + rest.len(), BIG);
    viewer
        .call(312, "api.send.read", send(outside("GET", "/gzip")))
        .await;
    let out = viewer.result(312).await;
    assert_eq!(out["body"]["decoded"], "gzip");
    assert_eq!(echoed(&out), json!({ "zipped": true }));

    // An operator writes; a protected environment needs the click.
    operator
        .call(400, "api.connect", json!({ "profileId": id }))
        .await;
    let oconn = operator.result(400).await["connId"].clone();
    let post = |env: &str, confirmed: bool| {
        json!({ "connId": oconn, "environment": env, "request": outside("POST", "/items"),
                "protectedConfirmed": confirmed })
    };
    operator
        .call(401, "api.send.write", post("dev", false))
        .await;
    let out = operator.result(401).await;
    let echo = echoed(&out);
    assert_eq!(
        (echo["method"].as_str(), echo["body"].as_str()),
        (Some("POST"), Some("{\"n\":1}"))
    );
    assert_eq!(header(&echo, "content-type"), Some("application/json"));
    operator
        .call(402, "api.send.write", post("prod", false))
        .await;
    let refused = operator.error(402, Code::InvalidArgument).await;
    assert!(refused.message.contains("protected"), "{}", refused.message);
    operator
        .call(403, "api.send.write", post("prod", true))
        .await;
    assert_eq!(operator.result(403).await["status"], 200);

    // Audited with identifiers only; the digest covers the redacted input.
    let sends: Vec<Value> = log
        .entries()
        .iter()
        .filter(|e| e.action.name.starts_with("api.send.") && e.is_completion())
        .map(|e| serde_json::to_value(e).unwrap())
        .collect();
    let first = sends
        .iter()
        .find(|e| e["detail"]["endpoint"] == "GET /echo/{}")
        .expect("the first send is audited");
    assert_eq!(first["detail"]["method"], "GET");
    assert_eq!(first["detail"]["environment"], "dev");
    assert_eq!(first["detail"]["status"], "200");
    assert_eq!(first["detail"]["credential"], "api");
    // A followed redirect is named by its status and path.
    let noted = format!("{:?}", log.entries());
    assert!(noted.contains("302 /v1/echo/2"), "{noted}");
    assert!(noted.contains("302 /v1/gone"), "the hop after it failed");
    let all = log
        .entries()
        .iter()
        .map(|e| serde_json::to_string(e).unwrap())
        .collect::<String>();
    for secret in ["api-token-1", "bob-token", "{\\\"n\\\":1}"] {
        assert!(!all.contains(secret), "{secret} is in the audit log");
    }
}

#[tokio::test]
async fn the_cookie_jar_and_history_are_the_senders_own() {
    let t = start().await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let base = format!("http://127.0.0.1:{port}/v1");
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Echo", "owner": { "kind": "shared" }, "fields": {
                "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
                "environments": [
                    { "id": "dev", "name": "dev", "baseUrl": base },
                    { "id": "test", "name": "test", "baseUrl": base }],
                "onServerHost": true } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut bob = person(&t, &mut admin, 2, "human:oidc:bob", "viewer").await;
    let mut carol = person(&t, &mut admin, 3, "human:oidc:carol", "viewer").await;
    bob.call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = bob.result(10).await["connId"].clone();
    let get = |path: &str| {
        json!({ "connId": conn, "environment": "dev", "request": {
            "id": "01SAVED", "kind": "request", "name": "r", "method": "GET", "path": path, "params": [],
            "headers": [], "auth": { "kind": "none" }, "variables": {} } })
    };

    // The login's cookie goes into the jar and back on the next send under its path.
    bob.call(11, "api.send.read", get("/login")).await;
    let login = bob.result(11).await;
    assert_eq!(login["cookiesSet"][0]["name"], "sid", "{login}");
    assert_eq!(login["inHistory"], true);
    bob.call(12, "api.send.read", get("/echo/1")).await;
    let out = bob.result(12).await;
    assert_eq!(header(&echoed(&out), "cookie"), Some("sid=s3cr3t-sid"));
    bob.call(
        13,
        "api.cookies.list",
        json!({ "connId": conn, "environment": "dev" }),
    )
    .await;
    let jar = bob.result(13).await;
    assert_eq!(jar["cookies"][0]["value"], "s3cr3t-sid", "{jar}");
    assert_eq!(jar["cookies"][0]["httpOnly"], true);
    bob.call(
        14,
        "api.cookies.list",
        json!({ "connId": conn, "environment": "test" }),
    )
    .await;
    assert_eq!(bob.result(14).await["cookies"], json!([]));

    // History: the newest first, cookie values masked, no body unless I keep them.
    bob.call(15, "api.history.list", json!({ "connId": conn }))
        .await;
    let list = bob.result(15).await["entries"].clone();
    assert_eq!(list.as_array().unwrap().len(), 2, "{list}");
    assert!(
        list[0]["url"].as_str().unwrap().ends_with("/v1/echo/1"),
        "{list}"
    );
    assert_eq!(list[0]["status"], 200);
    assert_eq!(list[0]["hasResponse"], false);
    bob.call(
        16,
        "api.history.get",
        json!({ "connId": conn, "id": list[0]["id"] }),
    )
    .await;
    let sent = bob.result(16).await;
    // The saved request a send came from.
    assert_eq!(list[0]["request"], "01SAVED", "{list}");
    assert_eq!(sent["request"]["path"], "/echo/1");
    let cookie = sent["requestHeaders"]
        .as_array()
        .unwrap()
        .iter()
        .find(|h| h["name"] == "Cookie")
        .unwrap();
    assert_eq!(cookie["value"], "sid=•••");
    assert!(sent.get("bodyBase64").is_none());
    bob.call(
        17,
        "api.history.get",
        json!({ "connId": conn, "id": list[1]["id"] }),
    )
    .await;
    let first = bob.result(17).await;
    assert!(!first.to_string().contains("s3cr3t-sid"), "{first}");
    assert_eq!(first["responseHeaders"], json!([]), "{first}");

    // With responses kept, the next sends' headers and bodies are in history, the jar's values
    // masked.
    bob.call(
        18,
        "api.prefs.set",
        json!({ "connId": conn, "historyBodies": true }),
    )
    .await;
    assert_eq!(bob.result(18).await["historyBodies"], true);
    bob.call(19, "api.send.read", get("/login")).await;
    bob.result(19).await;
    bob.call(22, "api.send.read", get("/echo/2")).await;
    bob.result(22).await;
    bob.call(20, "api.history.list", json!({ "connId": conn }))
        .await;
    let entries = bob.result(20).await["entries"].clone();
    let newest = entries[0].clone();
    assert_eq!(newest["hasResponse"], true);
    bob.call(
        23,
        "api.history.get",
        json!({ "connId": conn, "id": entries[1]["id"] }),
    )
    .await;
    let login = bob.result(23).await;
    assert!(!login.to_string().contains("s3cr3t-sid"), "{login}");
    assert!(
        login["responseHeaders"]
            .as_array()
            .unwrap()
            .iter()
            .any(|h| h["value"] == "sid=•••; Path=/v1; HttpOnly"),
        "{login}"
    );
    bob.call(
        21,
        "api.history.get",
        json!({ "connId": conn, "id": newest["id"] }),
    )
    .await;
    let detail = bob.result(21).await;
    assert!(!detail.to_string().contains("s3cr3t-sid"), "{detail}");
    let body = BASE64
        .decode(detail["bodyBase64"].as_str().unwrap())
        .unwrap();
    let echo: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(echo["target"], "/v1/echo/2");
    assert!(!echo.to_string().contains("s3cr3t-sid"), "{echo}");
    assert!(echo.to_string().contains("sid=•••"), "{echo}");

    // Another person has neither my cookies nor my history.
    carol
        .call(30, "api.connect", json!({ "profileId": id }))
        .await;
    let theirs = carol.result(30).await["connId"].clone();
    carol
        .call(31, "api.history.list", json!({ "connId": theirs }))
        .await;
    assert_eq!(carol.result(31).await["entries"], json!([]));
    carol
        .call(
            32,
            "api.history.get",
            json!({ "connId": theirs, "id": newest["id"] }),
        )
        .await;
    carol.error(32, Code::NotFound).await;
    carol
        .call(
            33,
            "api.cookies.list",
            json!({ "connId": theirs, "environment": "dev" }),
        )
        .await;
    assert_eq!(carol.result(33).await["cookies"], json!([]));

    // Cleared, the jar sends nothing and history is empty.
    bob.call(
        40,
        "api.cookies.delete",
        json!({ "connId": conn, "environment": "dev" }),
    )
    .await;
    assert_eq!(bob.result(40).await["deleted"], 1);
    bob.call(41, "api.send.read", get("/echo/3")).await;
    assert_eq!(header(&echoed(&bob.result(41).await), "cookie"), None);
    bob.call(42, "api.history.delete", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(42).await["deleted"], 5);
    bob.call(43, "api.history.list", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(43).await["entries"], json!([]));
}

#[tokio::test]
async fn a_file_goes_up_in_parts_and_is_sent_from_disk_by_its_uploader_only() {
    use sha2::{Digest as _, Sha256};
    let t = start().await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let base = format!("http://127.0.0.1:{port}/v1");
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Echo", "owner": { "kind": "shared" }, "fields": {
                "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": base }],
                "onServerHost": true } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut bob = person(&t, &mut admin, 2, "human:oidc:bob", "operator").await;
    let mut carol = person(&t, &mut admin, 3, "human:oidc:carol", "operator").await;
    let mut dave = person(&t, &mut admin, 4, "human:oidc:dave", "viewer").await;
    bob.call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = bob.result(10).await["connId"].clone();

    // A viewer uploads nothing: a file only feeds a body that writes (DOC-30 OQ 68).
    dave.call(11, "api.connect", json!({ "profileId": id }))
        .await;
    let theirs = dave.result(11).await["connId"].clone();
    dave.call(
        12,
        "api.uploads.start",
        json!({ "connId": theirs, "fileName": "a.txt", "size": 1 }),
    )
    .await;
    dave.error(12, Code::PermissionDenied).await;

    // In parts, in order; the SHA-256 is checked.
    let start = |size: u64| json!({ "connId": conn, "fileName": "notes.txt", "size": size, "mediaType": "text/plain" });
    bob.call(20, "api.uploads.start", start(11)).await;
    let upload = bob.result(20).await["uploadId"].clone();
    let part = |index: u32, data: &[u8]| json!({ "connId": conn, "uploadId": upload, "index": index, "data": BASE64.encode(data) });
    bob.call(21, "api.uploads.part", part(1, b"world")).await;
    bob.error(21, Code::InvalidArgument).await;
    bob.call(22, "api.uploads.part", part(0, b"hello ")).await;
    assert_eq!(bob.result(22).await["received"], 6);
    bob.call(23, "api.uploads.part", part(1, b"world")).await;
    bob.result(23).await;
    let sha: String = Sha256::digest(b"hello world")
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    bob.call(
        24,
        "api.uploads.finish",
        json!({ "connId": conn, "uploadId": upload, "sha256": sha }),
    )
    .await;
    let done = bob.result(24).await;
    assert_eq!(done["fileName"], "notes.txt");
    assert_eq!(done["size"], 11);

    // Sent as a multipart part and as a binary body, with its exact length.
    let file = json!({ "uploadId": upload, "fileName": "notes.txt", "size": 11 });
    let post = |body: Value| {
        json!({ "connId": conn, "environment": "dev", "request": {
            "kind": "request", "name": "up", "method": "POST", "path": "/echo/up", "params": [],
            "headers": [], "auth": { "kind": "none" }, "variables": {}, "body": body } })
    };
    let multipart = json!({ "mediaType": "multipart/form-data", "text": "", "form": [
        { "name": "note", "value": "hi" },
        { "name": "doc", "value": "", "file": file }] });
    bob.call(30, "api.send.write", post(multipart.clone()))
        .await;
    let out = bob.result(30).await;
    let echo = echoed(&out);
    let sent = echo["body"].as_str().unwrap();
    assert!(
        sent.contains("filename=\"notes.txt\"\r\nContent-Type: text/plain\r\n\r\nhello world\r\n"),
        "{sent}"
    );
    assert_eq!(
        header(&echo, "content-length"),
        Some(sent.len().to_string().as_str())
    );
    assert_eq!(out["timeline"]["bytesOut"], sent.len());
    let binary = json!({ "mediaType": "", "text": "", "form": [], "file": file });
    bob.call(31, "api.send.write", post(binary.clone())).await;
    let echo = echoed(&bob.result(31).await);
    assert_eq!(echo["body"], "hello world");
    assert_eq!(header(&echo, "content-type"), Some("text/plain"));

    // History keeps the file's name and size, never its upload id.
    bob.call(32, "api.history.list", json!({ "connId": conn }))
        .await;
    let newest = bob.result(32).await["entries"][0]["id"].clone();
    bob.call(
        33,
        "api.history.get",
        json!({ "connId": conn, "id": newest }),
    )
    .await;
    let kept = bob.result(33).await["request"]["body"]["file"].clone();
    assert_eq!(kept, json!({ "fileName": "notes.txt", "size": 11 }));

    // Another person, or the same person on another connection, cannot use or end it.
    carol
        .call(40, "api.connect", json!({ "profileId": id }))
        .await;
    let hers = carol.result(40).await["connId"].clone();
    carol
        .call(
            41,
            "api.send.write",
            json!({ "connId": hers, "environment": "dev", "request": post(binary.clone())["request"] }),
        )
        .await;
    let refused = carol.error(41, Code::InvalidArgument).await;
    assert!(
        refused.message.contains("choose it again"),
        "{}",
        refused.message
    );
    carol
        .call(
            42,
            "api.uploads.abort",
            json!({ "connId": hers, "uploadId": upload }),
        )
        .await;
    carol.result(42).await;
    bob.call(43, "api.send.write", post(binary.clone())).await;
    bob.result(43).await;

    // Limits: 100 MiB a file; 256 MiB a person, counted from the start.
    bob.call(50, "api.uploads.start", start(100 * 1024 * 1024 + 1))
        .await;
    bob.error(50, Code::InvalidArgument).await;
    bob.call(51, "api.uploads.start", start(100 * 1024 * 1024))
        .await;
    bob.result(51).await;
    bob.call(52, "api.uploads.start", start(100 * 1024 * 1024))
        .await;
    bob.result(52).await;
    bob.call(53, "api.uploads.start", start(56 * 1024 * 1024))
        .await;
    bob.error(53, Code::FailedPrecondition).await;

    // Removed, the file is no longer sent.
    bob.call(
        60,
        "api.uploads.abort",
        json!({ "connId": conn, "uploadId": upload }),
    )
    .await;
    bob.result(60).await;
    bob.call(61, "api.send.write", post(binary)).await;
    bob.error(61, Code::InvalidArgument).await;
}

#[tokio::test]
async fn after_rules_set_my_variables_and_assert_and_the_next_send_uses_them() {
    let t = start().await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let base = format!("http://127.0.0.1:{port}/v1");
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Echo", "owner": { "kind": "shared" }, "fields": {
                "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": base }],
                "onServerHost": true,
                "after": [{ "kind": "assert", "expression": ".headers[\"content-type\"]", "op": "contains", "value": "json" }] } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut bob = person(&t, &mut admin, 2, "human:oidc:bob", "viewer").await;
    bob.call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = bob.result(10).await["connId"].clone();

    // A folder whose rule keeps a secret variable for what it holds.
    bob.call(
        11,
        "api.requests.save",
        json!({ "connId": conn, "request": { "kind": "folder", "name": "f", "params": [],
            "headers": [], "auth": { "kind": "inherit" }, "variables": {},
            "after": [{ "kind": "setVariable", "name": "seen", "expression": ".body.target", "secret": true }] } }),
    )
    .await;
    let folder = bob.result(11).await["id"].clone();
    let send = |path: &str, headers: Value, after: Value| {
        json!({ "connId": conn, "environment": "dev", "request": {
            "kind": "request", "name": "r", "parent": folder, "method": "GET", "path": path,
            "params": [], "headers": headers, "auth": { "kind": "none" }, "variables": {},
            "after": after } })
    };
    let request = send(
        "/echo/1",
        json!([]),
        json!([
            { "kind": "assert", "expression": ".status", "op": "equals", "value": "200" },
            { "kind": "assert", "expression": ".body.method", "op": "equals", "value": "GET" },
            { "kind": "setVariable", "name": "m", "expression": ".body.method", "secret": false },
            { "kind": "assert", "expression": ".body.nope", "op": "exists", "value": "" },
            { "kind": "assert", "expression": ".body | error(\"boom\")", "op": "exists", "value": "" }]),
    );
    // On a loaded machine a run can reach the jq worker's 2 s limit (DOC-30 §3.16) or find its
    // slots busy: only then is it sent again, as a person would.
    let mut out = Value::Null;
    for attempt in 0..3 {
        let id = 12 + 100 * attempt;
        bob.call(id, "api.send.read", request.clone()).await;
        out = bob.result(id).await;
        let slow = out["rules"].as_array().is_some_and(|rules| {
            rules.iter().any(|r| {
                r["error"].as_str().is_some_and(|e| {
                    ["time limit", "more than 2 s", "busy"]
                        .iter()
                        .any(|m| e.contains(m))
                })
            })
        });
        if !slow {
            break;
        }
    }
    let rules = out["rules"].as_array().unwrap();
    assert_eq!(rules.len(), 7, "{out}");
    let on: Vec<&Value> = rules.iter().map(|r| &r["on"]).collect();
    assert_eq!(
        on[..3],
        [&json!("api"), &json!("folder"), &json!("request")]
    );
    assert_eq!(rules[1]["folder"], folder);
    assert_eq!(rules[1]["actual"], "•••", "{out}");
    let passed: Vec<&Value> = rules.iter().map(|r| &r["passed"]).collect();
    let (t, f, n) = (&json!(true), &json!(false), &Value::Null);
    assert_eq!(passed, [t, n, t, t, n, f, f], "{out}");
    assert!(
        rules[6]["error"].as_str().unwrap().contains("boom"),
        "{out}"
    );

    // Mine: the plain one in my settings, the secret one in my secret store.
    bob.call(13, "api.prefs.get", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(13).await["variables"]["dev"]["m"], "GET");
    bob.call(14, "api.mine.secrets.status", json!({ "connId": conn }))
        .await;
    let secrets = bob.result(14).await.to_string();
    assert!(
        secrets.contains("environments.dev.variables.seen"),
        "{secrets}"
    );
    assert!(!secrets.contains("/v1/echo/1"), "{secrets}");

    // The next send uses them.
    bob.call(
        15,
        "api.send.read",
        send(
            "/echo/2",
            json!([{ "name": "X-M", "value": "{{m}}" }, { "name": "X-Seen", "value": "{{seen}}" }]),
            json!([]),
        ),
    )
    .await;
    let echo = echoed(&bob.result(15).await);
    assert_eq!(header(&echo, "x-m"), Some("GET"));
    assert_eq!(header(&echo, "x-seen"), Some("/v1/echo/1"));

    // A rule that does not compile says so alone; the others still run.
    bob.call(
        16,
        "api.send.read",
        send(
            "/echo/3",
            json!([]),
            json!([
                { "kind": "assert", "expression": ".status ) (", "op": "exists", "value": "" },
                { "kind": "assert", "expression": ".status", "op": "lessThan", "value": "300" }]),
        ),
    )
    .await;
    let out = bob.result(16).await;
    assert!(out["rules"][2]["error"].is_string(), "{out}");
    assert_eq!(out["rules"][3]["passed"], true, "{out}");

    // A rule that never ends is stopped, the ones after it are not run, and nothing is kept.
    bob.call(
        17,
        "api.send.read",
        send(
            "/echo/4",
            json!([]),
            json!([
                { "kind": "setVariable", "name": "m", "expression": "last(range(1e12))", "secret": false },
                { "kind": "assert", "expression": ".status", "op": "equals", "value": "200" }]),
        ),
    )
    .await;
    let out = bob.result(17).await;
    assert!(
        out["rules"][2]["error"].as_str().unwrap().contains("2 s"),
        "{out}"
    );
    assert_eq!(out["rules"][3]["passed"], false, "{out}");
    bob.call(18, "api.prefs.get", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(18).await["variables"]["dev"]["m"], "GET");
}

#[tokio::test]
async fn extra_schemes_are_signed_on_the_server_and_masked_in_the_timeline() {
    let t = start().await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    // Built at run time: no credential-shaped text in the history (gitleaks).
    let (key, key_id, secret) = (
        "k".repeat(40),
        format!("AKID{}", "Q".repeat(12)),
        "s".repeat(40),
    );
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Signed", "owner": { "kind": "shared" }, "fields": {
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}/v1") }],
                "extraSchemes": [
                    { "type": "jwtBearer", "name": "jwt", "algorithm": "HS256", "issuer": "mc", "audience": "echo" },
                    { "type": "awsSigV4", "name": "aws", "region": "eu-west-1", "service": "execute-api" }],
                "onServerHost": true },
                "secrets": { "environments.dev.schemes.jwt.privateKey": key,
                             "environments.dev.schemes.aws.accessKeyId": key_id,
                             "environments.dev.schemes.aws.secretAccessKey": secret } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut bob = person(&t, &mut admin, 2, "human:oidc:bob", "operator").await;
    bob.call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = bob.result(10).await["connId"].clone();
    let send = |scheme: &str, method: &str| {
        json!({ "connId": conn, "environment": "dev", "request": {
            "kind": "request", "name": "r", "method": method, "path": "/signed",
            "params": [{ "in": "query", "name": "b", "value": "2", "sendAnyway": false },
                       { "in": "query", "name": "a", "value": "1 2", "sendAnyway": false }],
            "headers": [{ "name": "Authorization", "value": "Bearer pasted" }],
            "body": { "mediaType": "application/json", "text": "{\"n\":1}", "form": [] },
            "auth": { "kind": "scheme", "scheme": scheme }, "variables": {} } })
    };
    let timeline_auth = |out: &Value| {
        out["timeline"]["requestHeaders"]
            .as_array()
            .unwrap()
            .iter()
            .find(|h| h["name"] == "Authorization")
            .map(|h| h["value"].clone())
    };

    // A JWT signed for this send with the API's key, in place of the typed header.
    bob.call(11, "api.send.read", send("jwt", "GET")).await;
    let out = bob.result(11).await;
    let echo = echoed(&out);
    let token = header(&echo, "authorization")
        .and_then(|a| a.strip_prefix("Bearer "))
        .expect("a bearer token")
        .to_owned();
    let mut check = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::HS256);
    check.set_audience(&["echo"]);
    check.set_issuer(&["mc"]);
    jsonwebtoken::decode::<Value>(
        &token,
        &jsonwebtoken::DecodingKey::from_secret(key.as_bytes()).unwrap(),
        &check,
    )
    .unwrap();
    assert_eq!(timeline_auth(&out), Some(json!("•••")));
    assert!(!out["timeline"].to_string().contains(&token));

    // AWS: the body's hash and the signature, with the API's whole credential.
    bob.call(12, "api.send.write", send("aws", "POST")).await;
    let out = bob.result(12).await;
    let echo = echoed(&out);
    let auth = header(&echo, "authorization").unwrap();
    assert!(
        auth.starts_with(&format!("AWS4-HMAC-SHA256 Credential={key_id}/")),
        "{auth}"
    );
    assert!(auth.contains("/eu-west-1/execute-api/aws4_request, SignedHeaders="));
    use sha2::Digest as _;
    let body_hash: String = sha2::Sha256::digest(b"{\"n\":1}")
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    assert_eq!(
        header(&echo, "x-amz-content-sha256"),
        Some(body_hash.as_str())
    );
    assert!(header(&echo, "x-amz-date").is_some());
    // The query is sent as it was signed: sorted, a space as %20.
    assert_eq!(echo["target"], "/v1/signed?a=1%202&b=2");
    assert_eq!(timeline_auth(&out), Some(json!("•••")));
    let timeline = out["timeline"].to_string();
    assert!(
        !timeline.contains(&key_id) && !timeline.contains(&secret),
        "{timeline}"
    );

    // History is kept on disk: it holds neither the minted token nor the signature.
    let auth = auth.to_owned();
    bob.call(13, "api.history.list", json!({ "connId": conn }))
        .await;
    let list = bob.result(13).await["entries"].clone();
    assert_eq!(list.as_array().unwrap().len(), 2, "{list}");
    for (n, entry) in list.as_array().unwrap().iter().enumerate() {
        let n = 14 + n as u32;
        bob.call(
            n,
            "api.history.get",
            json!({ "connId": conn, "id": entry["id"] }),
        )
        .await;
        let kept = bob.result(n).await.to_string();
        for leak in [&token, &auth, &key_id, &secret, &key] {
            assert!(!kept.contains(leak.as_str()), "{kept}");
        }
    }
}

#[tokio::test]
async fn an_oauth_token_is_asked_for_by_the_server_kept_and_asked_again_after_a_401() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        mightyconsole_server::StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..mightyconsole_server::StartOptions::default()
        },
    )
    .await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let token_url = format!("http://127.0.0.1:{port}/token");
    let client_secret = "c".repeat(24);
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "OAuth", "owner": { "kind": "shared" }, "fields": {
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}/v1") }],
                "extraSchemes": [
                    { "type": "oauth2ClientCredentials", "name": "cc", "tokenUrl": token_url,
                      "clientId": "app", "scopes": ["read"] },
                    { "type": "oauth2Password", "name": "pw", "tokenUrl": token_url,
                      "clientId": "app", "clientAuth": "body" }],
                "onServerHost": true },
                "secrets": { "environments.dev.schemes.cc.clientSecret": client_secret,
                             "environments.dev.schemes.pw.clientSecret": client_secret } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut bob = person(&t, &mut admin, 2, "human:oidc:bob", "viewer").await;
    bob.call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = bob.result(10).await["connId"].clone();
    let send = |scheme: &str, path: &str| {
        json!({ "connId": conn, "environment": "dev", "request": {
            "kind": "request", "name": "r", "method": "GET", "path": path, "params": [],
            "headers": [], "auth": { "kind": "scheme", "scheme": scheme }, "variables": {} } })
    };
    let grants = || GRANTS.lock().unwrap().clone();

    // The first token is refused: one login more and one send more.
    bob.call(11, "api.send.read", send("cc", "/needs-token"))
        .await;
    let out = bob.result(11).await;
    assert_eq!(out["status"], 200, "{out}");
    assert_eq!(header(&echoed(&out), "authorization"), Some("Bearer tok-2"));
    assert_eq!(out["credential"]["whose"], "api");
    assert_eq!(out["credential"]["login"]["resent"], true);
    assert_eq!(out["credential"]["login"]["unencrypted"], true);
    assert_eq!(
        grants(),
        ["client_credentials basic", "client_credentials basic"]
    );
    // Kept: the next send asks for nothing.
    bob.call(12, "api.send.read", send("cc", "/needs-token"))
        .await;
    let out = bob.result(12).await;
    assert_eq!(out["credential"]["login"]["resent"], false);
    assert_eq!(grants().len(), 2);
    let timeline = out["timeline"].to_string();
    assert!(!timeline.contains("tok-2"), "{timeline}");
    // A second 401 is shown as it is, after one login more.
    bob.call(13, "api.send.read", send("cc", "/always401"))
        .await;
    assert_eq!(bob.result(13).await["status"], 401);
    assert_eq!(grants().len(), 3);

    // The password grant with my own login: a wrong password is said with my name masked.
    let username = format!("bob-{}", "u".repeat(8));
    for (n, (part, value)) in [("username", username.as_str()), ("password", "wrong")]
        .into_iter()
        .enumerate()
    {
        let field = format!("environments.dev.schemes.pw.{part}");
        bob.call(
            20 + n as u32,
            "api.mine.secrets.set",
            json!({ "connId": conn, "field": field, "value": value }),
        )
        .await;
        bob.result(20 + n as u32).await;
    }
    bob.call(22, "api.send.read", send("pw", "/needs-token"))
        .await;
    let err = bob.error(22, Code::Unavailable).await;
    assert!(err.message.contains("invalid_grant"), "{}", err.message);
    assert!(!err.message.contains(&username), "{}", err.message);
    // The client's secret is the API's, in the form (`clientAuth: body`).
    assert_eq!(grants()[3], "password");

    // Every request to the token endpoint is in the audit log, identifiers only.
    let logins: Vec<_> = log
        .entries()
        .into_iter()
        .filter(|e| e.action.name == "api.send.login")
        .collect();
    assert_eq!(logins.len(), 4);
    let all = format!("{:?}", log.entries());
    for leak in [
        client_secret.as_str(),
        "tok-1",
        "tok-2",
        "ref-1",
        &username,
        "wrong",
    ] {
        assert!(!all.contains(leak), "{leak} in the audit log");
    }
    assert!(all.contains("credential") && all.contains("login"));

    // History holds no token.
    bob.call(30, "api.history.list", json!({ "connId": conn }))
        .await;
    let list = bob.result(30).await["entries"].clone();
    for (n, entry) in list.as_array().unwrap().iter().enumerate() {
        let n = 31 + n as u32;
        bob.call(
            n,
            "api.history.get",
            json!({ "connId": conn, "id": entry["id"] }),
        )
        .await;
        let kept = bob.result(n).await.to_string();
        assert!(!kept.contains("tok-"), "{kept}");
    }
}

#[tokio::test]
async fn a_digest_challenge_is_answered_on_the_server_and_masked() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        mightyconsole_server::StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..mightyconsole_server::StartOptions::default()
        },
    )
    .await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let (user, password) = ("mufasa-digest", format!("circle-{}", "o".repeat(12)));
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Digest", "owner": { "kind": "shared" }, "fields": {
                "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}/v1") }],
                "extraSchemes": [{ "type": "digest", "name": "dx" }],
                "onServerHost": true },
                "secrets": { "environments.dev.schemes.digestAuth": format!("{user}:{password}"),
                             "environments.dev.schemes.dx.username": user,
                             "environments.dev.schemes.dx.password": password } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut bob = person(&t, &mut admin, 2, "human:oidc:bob", "viewer").await;
    bob.call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = bob.result(10).await["connId"].clone();
    let mut n = 11;
    loop {
        bob.call(n, "api.spec.versions", json!({ "connId": conn }))
            .await;
        if bob.result(n).await["current"] == 1 || n > 200 {
            break;
        }
        n += 1;
        tokio::time::sleep(Duration::from_millis(25)).await;
    }

    let send_with = |scheme: &str| {
        json!({ "connId": conn, "environment": "dev", "request": {
            "kind": "request", "name": "d", "method": "GET", "path": "/digest", "params": [],
            "headers": [{ "name": "Authorization", "value": "typed" }],
            "auth": { "kind": "scheme", "scheme": scheme }, "variables": {} } })
    };
    let send_digest = || send_with("digestAuth");
    bob.call(300, "api.send.read", send_digest()).await;
    let out = bob.result(300).await;
    assert_eq!(out["status"], 200, "{out}");
    assert_eq!(out["replaced"], json!(["Authorization"]));
    let auth = header(&echoed(&out), "authorization").unwrap().to_owned();
    let param = |name: &str| {
        let at = auth.find(&format!("{name}=")).unwrap() + name.len() + 1;
        auth[at..]
            .split(',')
            .next()
            .unwrap()
            .trim_matches('"')
            .to_owned()
    };
    // The SHA-256 answer (RFC 7616 §3.4.1) to the second challenge; the Basic one is skipped.
    use sha2::Digest as _;
    let hex = |text: String| -> String {
        sha2::Sha256::digest(text.as_bytes())
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    };
    let ha1 = hex(format!("{user}:{DIGEST_REALM}:{password}"));
    let ha2 = hex("GET:/v1/digest".to_owned());
    let want = hex(format!(
        "{ha1}:n0nce:{}:{}:auth:{ha2}",
        param("nc"),
        param("cnonce")
    ));
    assert_eq!(param("response"), want, "{auth}");
    assert_eq!(param("uri"), "/v1/digest");
    assert_eq!(param("opaque"), "op");

    let timeline = out["timeline"].to_string();
    assert!(
        timeline.contains(r#"{"name":"Authorization","value":"•••"}"#),
        "{timeline}"
    );
    for leak in [user, password.as_str(), want.as_str()] {
        assert!(!timeline.contains(leak), "{leak} in {timeline}");
    }
    let all = format!("{:?}", log.entries());
    assert!(all.contains("with a Digest answer"), "{all}");
    for leak in [user, password.as_str(), want.as_str()] {
        assert!(!all.contains(leak), "{leak} in the audit log");
    }
    // The extra scheme's parts give the same answer.
    bob.call(305, "api.send.read", send_with("dx")).await;
    let out = bob.result(305).await;
    assert_eq!(out["status"], 200, "{out}");
    assert_eq!(out["credential"]["scheme"], "dx");
    assert!(
        header(&echoed(&out), "authorization")
            .unwrap()
            .starts_with(&format!("Digest username=\"{user}\""))
    );

    // A kept body never holds the answer, though the echo reflects it (its quotes escaped).
    bob.call(
        303,
        "api.prefs.set",
        json!({ "connId": conn, "historyBodies": true }),
    )
    .await;
    bob.result(303).await;
    bob.call(304, "api.send.read", send_digest()).await;
    let out = bob.result(304).await;
    assert_eq!(out["status"], 200, "{out}");
    let sent = header(&echoed(&out), "authorization").unwrap().to_owned();
    let response = sent.split("response=\"").nth(1).unwrap()[..64].to_owned();
    bob.call(301, "api.history.list", json!({ "connId": conn }))
        .await;
    let list = bob.result(301).await["entries"].clone();
    bob.call(
        302,
        "api.history.get",
        json!({ "connId": conn, "id": list[0]["id"] }),
    )
    .await;
    let kept = bob.result(302).await;
    let body =
        String::from_utf8(BASE64.decode(kept["bodyBase64"].as_str().unwrap()).unwrap()).unwrap();
    assert!(body.contains("authorization"), "{body}");
    for text in [kept.to_string(), body] {
        for leak in [user, password.as_str(), response.as_str()] {
            assert!(!text.contains(leak), "{leak} in {text}");
        }
    }
}

/// An API with the scripts `api`, environments `dev` (open) and `prod` (protected), and its
/// connection for `role`.
pub async fn scripted(t: &TestServer, port: u16, api: Value, role: &str) -> (Tab, Value) {
    let store = t.server.store();
    let admin_id = store.account_by_username("admin").unwrap().unwrap();
    let browser = t.browser_as(&admin_id.principal_id(), &[]).await;
    let mut admin = t.tab(&browser).await;
    let base = format!("http://127.0.0.1:{port}/v1");
    let fields = json!({
        "environments": [
            { "id": "dev", "name": "dev", "baseUrl": base, "variables": { "note": "shared" } },
            { "id": "prod", "name": "production", "baseUrl": base, "protected": true, "variables": { "note": "shared" } }],
        "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
        "onServerHost": true, "scripts": api });
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Echo", "owner": { "kind": "shared" }, "fields": fields,
                    "secrets": { "environments.dev.schemes.bearerAuth": "api-token-1" } }),
        )
        .await;
    let id = admin.result(1).await["id"].clone();
    let mut tab = person(t, &mut admin, 2, "human:oidc:bob", role).await;
    tab.call(10, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = tab.result(10).await["connId"].clone();
    let mut n = 11;
    loop {
        tab.call(n, "api.spec.versions", json!({ "connId": conn }))
            .await;
        if tab.result(n).await["current"] == 1 || n > 200 {
            break;
        }
        n += 1;
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    tab.call(
        300,
        "api.mine.secrets.set",
        json!({ "connId": conn, "field": "environments.dev.variables.pin", "value": "s3cret-pin" }),
    )
    .await;
    tab.result(300).await;
    (tab, conn)
}

pub fn scripts(before: &str, after: &str) -> Value {
    json!({ "before": before, "after": after, "on": true })
}

fn send_with(conn: &Value, request: &Value, scripts: Value) -> Value {
    let mut request = request.clone();
    request["scripts"] = scripts;
    json!({ "connId": conn, "environment": "dev", "request": request })
}

fn console(out: &Value) -> Vec<&str> {
    let lines = out["scripts"]["console"].as_array().unwrap();
    lines
        .iter()
        .map(|l| l["text"].as_str().or(l["error"].as_str()).unwrap_or("sent"))
        .collect()
}

#[tokio::test]
async fn scripts_run_in_order_change_the_request_and_never_show_a_secret() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let options = mightyconsole_server::StartOptions {
        audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
        ..mightyconsole_server::StartOptions::default()
    };
    let t = start_with(None, options).await;
    let port = echo_site().await;
    let api = scripts(
        r#"pm.request.headers.add({ key: "X-Order", value: "api" });
console.log(pm.environment.get("pin"), pm.variables.get("note"), pm.request.url.toString());"#,
        r#"console.log("api", pm.response.text().includes("•••"), pm.request.headers.get("X-Pin"), pm.environment.get("pin"))"#,
    );
    let (mut bob, conn) = scripted(&t, port, api, "viewer").await;
    let order = |name: &str| {
        format!(
            r#"pm.request.headers.upsert("X-Order", pm.request.headers.get("X-Order") + ",{name}");"#
        )
    };
    bob.call(
        301,
        "api.requests.save",
        json!({ "connId": conn, "request": { "kind": "folder", "name": "f", "params": [],
            "headers": [{ "name": "X-Folder", "value": "{{note}}" }], "auth": { "kind": "inherit" },
            "variables": { "from": "folder" }, "scripts": scripts(&order("folder"), "") } }),
    )
    .await;
    let mut request = get_echo("{{id}}");
    request["parent"] = bob.result(301).await["id"].clone();
    let before = order("request")
        + r#"
const pin = pm.environment.get("pin");
pm.request.headers.add({ key: "X-Pin", value: pin });
pm.variables.set("id", "7");
pm.environment.set("plain", "1");
pm.environment.set("holds", "x-" + pin);
pm.request.url.query.add({ key: "from", value: pm.variables.get("from") });
console.log(pin);"#;
    let root = format!("http://127.0.0.1:{port}");
    let after = r#"pm.test("status", () => pm.response.to.have.status(200));
pm.test(pm.environment.get("pin"), () => pm.expect(pm.response.json().target).to.equal(pm.environment.get("pin")));
const got = await pm.sendRequest({ url: "ROOT/v1/echo/{{plain}}?a=b c", header: { "X-Own": "{{pin}}" } });
console.log(got.json().target, got.json().headers.some(([name]) => name === "authorization"));
for (const request of ["ROOT/admin", "http://localhost:1/v1/echo/1", "ROOT/v1/../admin", { url: "ROOT/v1/items", method: "POST" }]) {
  try { await pm.sendRequest(request); } catch (error) { console.warn(error.message); }
}"#
    .replace("ROOT", &root);
    bob.call(
        302,
        "api.send.read",
        send_with(&conn, &request, scripts(&before, &after)),
    )
    .await;
    let out = bob.result(302).await;
    assert_eq!(out["status"], 200, "{out}");
    let echo = echoed(&out);
    assert_eq!(echo["target"], "/v1/echo/7?q=a+b&from=folder");
    assert_eq!(header(&echo, "x-order"), Some("api,folder,request"));
    assert_eq!(header(&echo, "x-folder"), Some("shared"));
    assert_eq!(header(&echo, "x-pin"), Some("s3cret-pin"));
    // The server added it after the scripts.
    assert_eq!(header(&echo, "authorization"), Some("Bearer api-token-1"));
    assert!(
        out["check"].is_object(),
        "the endpoint is the one opened: {out}"
    );

    let lines = console(&out);
    assert_eq!(
        lines[0],
        format!("undefined shared {root}/v1/echo/{{{{id}}}}?q=a b")
    );
    assert_eq!(lines[1], "•••");
    // The API's script saw what the person's scripts wrote as •••.
    assert_eq!(lines[2], "api true ••• undefined");
    assert_eq!(lines[3..5], ["sent", "/v1/echo/1?a=b+c false"]);
    assert!(
        lines[5].contains("outside") && lines[6] == lines[5],
        "{lines:?}"
    );
    assert!(lines[7].contains("outside"), "{lines:?}");
    assert!(lines[9].contains(". or .. segments"), "{lines:?}");
    assert!(lines[11].contains("api.write"), "{lines:?}");
    let tests = &out["scripts"]["tests"];
    assert_eq!(tests[0]["outcome"], "passed");
    assert_eq!(
        (&tests[1]["name"], &tests[1]["outcome"]),
        (&json!("•••"), &json!("failed"))
    );
    assert_eq!(
        tests[1]["script"],
        json!({ "on": "request", "event": "after" })
    );
    for shown in [&out["scripts"], &out["timeline"]] {
        assert!(!shown.to_string().contains("s3cret-pin"), "{shown}");
        assert!(!shown.to_string().contains("api-token-1"), "{shown}");
    }

    // Kept as mine: one that holds a secret as a secret.
    bob.call(303, "api.prefs.get", json!({ "connId": conn }))
        .await;
    assert_eq!(
        bob.result(303).await["variables"],
        json!({ "dev": { "plain": "1" } })
    );
    bob.call(304, "api.mine.secrets.status", json!({ "connId": conn }))
        .await;
    let secrets = bob.result(304).await.to_string();
    assert!(
        secrets.contains("environments.dev.variables.holds"),
        "{secrets}"
    );
    bob.call(305, "api.history.list", json!({ "connId": conn }))
        .await;
    let kept = bob.result(305).await["entries"][0]["id"].clone();
    bob.call(
        306,
        "api.history.get",
        json!({ "connId": conn, "id": kept }),
    )
    .await;
    let kept = bob.result(306).await;
    assert_eq!(kept["tests"], *tests, "history shows the tests");
    let kept = kept.to_string();
    assert!(!kept.contains("s3cret-pin"), "{kept}");

    let entries = log.entries();
    let send = entries
        .iter()
        .find(|e| e.action.name == "api.send.read" && e.is_completion())
        .unwrap();
    let detail = serde_json::to_value(send).unwrap()["detail"].clone();
    assert_eq!(detail["scripts"], "5", "{detail}");
    assert_eq!(detail["tests_failed"], "1");
    assert_eq!(detail["variables_set"], "holds, plain");
    // Only what went out is a send, each of the call it belongs to.
    let made: Vec<_> = entries
        .iter()
        .filter(|e| e.action.name == "api.send.script")
        .collect();
    assert_eq!(made.len(), 1);
    assert_eq!(
        made[0].parent_correlation_id.as_ref(),
        Some(&send.correlation_id)
    );
    let detail = serde_json::to_value(made[0]).unwrap()["detail"].clone();
    assert_eq!(
        (&detail["method"], &detail["endpoint"]),
        (&json!("GET"), &json!("/v1/echo/1"))
    );
    let all = format!("{entries:?}");
    for leak in ["s3cret-pin", "X-Order", "pm.test", "api-token-1"] {
        assert!(!all.contains(leak), "{leak} is in the audit log");
    }
}

#[tokio::test]
async fn a_script_stops_a_send_and_keeps_what_it_set() {
    let t = start().await;
    let port = echo_site().await;
    let api = scripts(
        r#"const wish = pm.request.headers.get("X-Note");
if (wish === "add") pm.request.url.query.add({ key: "x", value: "%7B%7Bpin%7D%7D" });
if (wish === "change") pm.environment.set("pin", "mine now");"#,
        "",
    );
    let (mut bob, conn) = scripted(&t, port, api, "viewer").await;
    let mut request = get_echo("1");
    let cases = [
        (
            "a",
            "pm.environment.set('kept', 'yes');\npm.nope()",
            "TypeError",
            Some(2),
        ),
        ("a", "pm.request.method = 'POST'", "api.write", None),
        (
            "a",
            "pm.request.url = 'http://localhost:1/v1/echo/1'",
            "outside",
            None,
        ),
        (
            "a",
            "pm.environment.set('a b', '1')",
            "not a variable's name",
            Some(1),
        ),
        ("add", "", "{{pin}}", None),
        ("change", "", "pin is one of your secret variables", Some(3)),
    ];
    for (n, (wish, before, message, line)) in cases.into_iter().enumerate() {
        request["headers"] = json!([{ "name": "X-Note", "value": wish }]);
        let id = 400 + n as u32;
        bob.call(
            id,
            "api.send.read",
            send_with(
                &conn,
                &request,
                scripts(before, "pm.test('never', () => {})"),
            ),
        )
        .await;
        let out = bob.result(id).await;
        assert_eq!(
            out["scripts"]["notSent"], "scriptFailed",
            "{message}: {out}"
        );
        let error = &out["scripts"]["errors"][0];
        assert!(
            error["message"].as_str().unwrap().contains(message),
            "{error}"
        );
        assert_eq!(error["line"].as_u64(), line, "{error}");
        assert_eq!(out["scripts"]["tests"], json!([]));
        assert_eq!(out["status"], 0);
    }
    bob.call(500, "api.prefs.get", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(500).await["variables"]["dev"]["kept"], "yes");
    bob.call(501, "api.history.list", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(501).await["entries"], json!([]));

    let mut call = async |id: u32, scripts: Value| {
        request["headers"] = json!([]);
        bob.call(id, "api.send.read", send_with(&conn, &request, scripts))
            .await;
        bob.result(id).await
    };
    let out = call(502, scripts("pm.execution.skipRequest()", "")).await;
    assert_eq!(out["scripts"]["notSent"], "skipped", "{out}");
    // Switched off: kept, not run. The API's own still do.
    let mut off = scripts("pm.nope()", "pm.nope()");
    off["on"] = json!(false);
    let out = call(503, off).await;
    assert_eq!(
        (&out["status"], &out["scripts"]["errors"]),
        (&json!(200), &json!([])),
        "{out}"
    );
    // One that fails after the send leaves the answer.
    let out = call(
        504,
        scripts(
            "pm.request.url = pm.request.url.toString().replace('/echo/1', '/echo/2')",
            "pm.nope()",
        ),
    )
    .await;
    assert_eq!(out["status"], 200, "{out}");
    assert_eq!(out["scripts"]["errors"][0]["script"]["event"], "after");
    assert_eq!(echoed(&out)["target"], "/v1/echo/2?q=a+b");
    // The credential of the endpoint that was opened, and no check of another one.
    assert_eq!(
        header(&echoed(&out), "authorization"),
        Some("Bearer api-token-1")
    );
    assert!(out.get("check").is_none(), "{out}");
}

#[tokio::test]
async fn a_read_with_scripts_goes_through_write_and_code_from_outside_is_off() {
    let t = start().await;
    let port = echo_site().await;
    let (mut ann, conn) = scripted(&t, port, Value::Null, "operator").await;
    let request = get_echo("1");
    let post = r#"const made = await pm.sendRequest({ url: "ROOT/v1/items", method: "POST", body: { mode: "raw", raw: "{{note}}" } });
console.log(made.json().method, made.json().body);"#
        .replace("ROOT", &format!("http://127.0.0.1:{port}"));
    let input = send_with(&conn, &request, scripts("", &post));
    ann.call(400, "api.send.write", input.clone()).await;
    assert_eq!(console(&ann.result(400).await), ["sent", "POST shared"]);
    ann.call(401, "api.send.read", input.clone()).await;
    let out = ann.result(401).await;
    assert!(
        out["scripts"]["errors"][0]["message"]
            .as_str()
            .unwrap()
            .contains("api.write")
    );
    ann.call(
        402,
        "api.send.write",
        send_with(&conn, &request, Value::Null),
    )
    .await;
    ann.error(402, Code::InvalidArgument).await;
    // A protected environment asks before any script runs.
    let mut protected = input.clone();
    protected["environment"] = json!("prod");
    ann.call(403, "api.send.write", protected.clone()).await;
    let error = ann.error(403, Code::InvalidArgument).await;
    assert!(error.message.contains("protected"), "{error:?}");
    protected["protectedConfirmed"] = json!(true);
    ann.call(404, "api.send.write", protected).await;
    ann.result(404).await;

    // Whatever a file says, its scripts wait to be turned on; so do a sample's.
    let mut theirs = outside("GET", "/echo/1");
    theirs["scripts"] = scripts("pm.nope()", "");
    let file =
        json!({ "format": "mightyconsole.api-requests", "version": 1, "requests": [theirs] });
    ann.call(
        405,
        "api.requests.import",
        json!({ "connId": conn, "file": file.to_string() }),
    )
    .await;
    ann.result(405).await;
    ann.call(406, "api.requests.list", json!({ "connId": conn }))
        .await;
    let listed = ann.result(406).await["items"][0].clone();
    assert!(
        listed.get("scripts").is_none(),
        "off, so not told: {listed}"
    );
    let id = listed["id"].clone();
    ann.call(407, "api.requests.get", json!({ "connId": conn, "id": id }))
        .await;
    let mut mine = ann.result(407).await["request"].clone();
    assert_eq!(
        mine["scripts"],
        json!({ "before": "pm.nope()", "after": "", "on": false })
    );
    mine["scripts"]["on"] = json!(true);
    ann.call(
        408,
        "api.requests.save",
        json!({ "connId": conn, "request": mine }),
    )
    .await;
    ann.result(408).await;
    ann.call(4060, "api.requests.list", json!({ "connId": conn }))
        .await;
    assert_eq!(ann.result(4060).await["items"][0]["scripts"], true);
    ann.call(
        409,
        "api.samples.publish",
        json!({ "connId": conn, "requestId": id, "name": "s", "description": "" }),
    )
    .await;
    let sample = ann.result(409).await["sample"].clone();
    ann.call(
        410,
        "api.samples.copy",
        json!({ "connId": conn, "id": sample["id"] }),
    )
    .await;
    let copy = ann.result(410).await;
    for scripts in [&sample["request"]["scripts"], &copy["scripts"]] {
        assert_eq!(
            (&scripts["before"], &scripts["on"]),
            (&json!("pm.nope()"), &json!(false))
        );
    }
}

#[tokio::test]
async fn a_method_of_my_own_signs_my_sends_only_and_never_with_the_apis_secret() {
    let t = start().await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let (theirs, mine) = ("a".repeat(24), "m".repeat(24));
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Own", "owner": { "kind": "shared" }, "fields": {
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}/v1") }],
                "extraSchemes": [{ "type": "jwtBearer", "name": "shared", "algorithm": "HS256",
                                   "claims": { "sub": "{{token}}" } }],
                "onServerHost": true },
                "secrets": { "environments.dev.schemes.shared.privateKey": theirs,
                             "environments.dev.schemes.own.key": theirs } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut bob = person(&t, &mut admin, 2, "human:oidc:bob", "viewer").await;
    let mut eve = person(&t, &mut admin, 3, "human:oidc:eve", "viewer").await;
    let mut conns = Vec::new();
    for tab in [&mut bob, &mut eve] {
        tab.call(10, "api.connect", json!({ "profileId": id }))
            .await;
        conns.push(tab.result(10).await["connId"].clone());
    }
    let (conn, eves) = (conns[0].clone(), conns[1].clone());
    let save = |conn: &Value, scheme: Value| json!({ "connId": conn, "scheme": scheme });
    let hawk = json!({ "type": "hawk", "name": "own", "id": "{{who}}", "bodyHash": true });
    let send = |conn: &Value, scheme: &str| {
        json!({ "connId": conn, "environment": "dev", "request": {
            "kind": "request", "name": "r", "method": "GET", "path": "/own", "params": [],
            "headers": [], "auth": { "kind": "scheme", "scheme": scheme }, "variables": {} } })
    };

    // A viewer keeps their own; one with the API's name, or that calls another address, is not.
    bob.call(11, "api.schemes.mine.save", save(&conn, hawk.clone()))
        .await;
    assert_eq!(bob.result(11).await["schemes"][0]["name"], "own");
    let taken = json!({ "type": "wsse", "name": "shared" });
    bob.call(12, "api.schemes.mine.save", save(&conn, taken))
        .await;
    let e = bob.error(12, Code::InvalidArgument).await;
    assert_eq!(e.details.unwrap()["field"], "scheme.name");
    let oauth = json!({ "type": "oauth2ClientCredentials", "name": "o", "clientId": "c",
        "tokenUrl": format!("http://127.0.0.1:{port}/token") });
    bob.call(13, "api.schemes.mine.save", save(&conn, oauth))
        .await;
    let e = bob.error(13, Code::InvalidArgument).await;
    assert_eq!(e.details.unwrap()["field"], "scheme.type");

    // Without my secret nothing is added, though the API keeps one under the same name.
    let vars = json!({ "connId": conn, "variables": { "dev": { "who": "bob-1" } } });
    bob.call(14, "api.prefs.set", vars).await;
    assert_eq!(bob.result(14).await["schemes"][0]["type"], "hawk");
    bob.call(15, "api.send.read", send(&conn, "own")).await;
    let out = bob.result(15).await;
    assert_eq!(out["credential"]["whose"], "none", "{out}");
    let set = |field: &str, value: &str| json!({ "connId": conn, "field": field, "value": value });
    let key = "environments.dev.mySchemes.own.key";
    bob.call(16, "api.mine.secrets.set", set(key, &mine)).await;
    bob.result(16).await;
    bob.call(17, "api.send.read", send(&conn, "own")).await;
    let out = bob.result(17).await;
    assert_eq!(out["credential"]["whose"], "mine");
    let auth = header(&echoed(&out), "authorization").unwrap().to_owned();
    assert!(
        auth.starts_with("Hawk ts=\"") && auth.contains("id=\"bob-1\""),
        "{auth}"
    );
    let mac = auth.rsplit("mac=\"").next().unwrap().trim_end_matches('"');
    assert!(!out["timeline"].to_string().contains(mac), "{out}");
    // The preview names the header without a value.
    bob.call(18, "api.send.preview", send(&conn, "own")).await;
    let added = bob.result(18).await["added"].clone();
    assert_eq!(added[0]["name"], "Authorization");
    assert_eq!(added[0]["value"], "•••");

    // Eve has no such method, and Bob's settings are not hers.
    eve.call(11, "api.send.read", send(&eves, "own")).await;
    eve.error(11, Code::InvalidArgument).await;
    eve.call(12, "api.prefs.get", json!({ "connId": eves }))
        .await;
    assert_eq!(eve.result(12).await["schemes"], json!([]));

    // The API's method names a variable that is a secret of mine: not sent, and both are named.
    bob.call(
        19,
        "api.mine.secrets.set",
        set("environments.dev.variables.token", "v-secret"),
    )
    .await;
    bob.result(19).await;
    bob.call(20, "api.send.read", send(&conn, "shared")).await;
    let e = bob.error(20, Code::InvalidArgument).await;
    assert!(
        e.message.contains("shared") && e.message.contains("{{token}}"),
        "{}",
        e.message
    );
    assert!(!e.message.contains("v-secret"));

    // A signature in the query stays masked when the API repeats it in a redirect.
    let oauth1 = json!({ "type": "oauth1", "name": "q", "consumerKey": "ck",
        "method": "HMAC-SHA256", "in": "query" });
    let key = json!({ "type": "apiKey", "name": "k", "key": "api_key", "in": "query" });
    for (n, (scheme, part)) in [(30, (oauth1, "consumerSecret")), (40, (key, "value"))] {
        let name = scheme["name"].as_str().unwrap().to_owned();
        bob.call(n, "api.schemes.mine.save", save(&conn, scheme))
            .await;
        bob.result(n).await;
        let field = format!("environments.dev.mySchemes.{name}.{part}");
        bob.call(n + 1, "api.mine.secrets.set", set(&field, &mine))
            .await;
        bob.result(n + 1).await;
        let mut request = send(&conn, &name);
        request["request"]["path"] = json!("/slash");
        request["request"]["params"] =
            json!([{ "in": "query", "name": "a", "value": "1 2", "sendAnyway": false }]);
        bob.call(n + 2, "api.send.read", request).await;
        let out = bob.result(n + 2).await;
        assert_eq!(out["redirect"]["follow"], "/slash/?a=1+2", "{out}");
        let location = out["redirect"]["location"].as_str().unwrap();
        assert!(location.contains("•••"), "{location}");
        assert!(!out.to_string().contains(&mine), "{out}");
        let headers = out["headers"].as_array().unwrap();
        let sent = headers.iter().find(|h| h["name"] == "location").unwrap();
        assert_eq!(sent["value"], location);
        // Nested in another parameter: no part of the query is shown, and nothing to follow.
        let mut request = send(&conn, &name);
        request["request"]["path"] = json!("/back");
        bob.call(n + 4, "api.send.read", request).await;
        let out = bob.result(n + 4).await;
        let shown = match name.as_str() {
            "k" => "login?return=%2fv1%2fback%3fapi_key%3d•••",
            _ => "login?•••",
        };
        assert_eq!(out["redirect"]["location"], shown, "{out}");
        assert!(out["redirect"]["follow"].is_null(), "{out}");
        assert!(!out.to_string().contains(&mine), "{out}");
        let own = json!({ "connId": conn, "name": name });
        bob.call(n + 3, "api.schemes.mine.delete", own).await;
        bob.result(n + 3).await;
    }

    // Another type under the same name starts without secrets; deleting takes them too.
    let wsse = json!({ "type": "wsse", "name": "own" });
    let status = json!({ "connId": conn });
    bob.call(21, "api.schemes.mine.save", save(&conn, wsse))
        .await;
    bob.result(21).await;
    bob.call(22, "api.mine.secrets.status", status.clone())
        .await;
    let left = bob.result(22).await;
    assert_eq!(left["secrets"].as_array().unwrap().len(), 1, "{left}");
    bob.call(
        23,
        "api.mine.secrets.set",
        set("environments.dev.mySchemes.own.password", "p"),
    )
    .await;
    bob.result(23).await;
    let own = json!({ "connId": conn, "name": "own" });
    bob.call(24, "api.schemes.mine.delete", own.clone()).await;
    assert_eq!(bob.result(24).await["schemes"], json!([]));
    bob.call(25, "api.mine.secrets.status", status).await;
    let left = bob.result(25).await;
    assert_eq!(left["secrets"].as_array().unwrap().len(), 1, "{left}");
    bob.call(26, "api.schemes.mine.delete", own).await;
    bob.error(26, Code::InvalidArgument).await;
}
