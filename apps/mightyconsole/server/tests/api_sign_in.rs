//! Signing in at an identity provider for the API client (DOC-40 §3.2, §11): a browser window with
//! PKCE, a code typed on another device, the API's own login request, and what a tab may see of a
//! token. The provider is a stand-in on loopback that keeps every form it gets.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use crate::api_send::person;
use crate::support::*;

/// What came to the provider or the API: the path and the body.
type Seen = Arc<Mutex<Vec<(String, String)>>>;

fn form(body: &str) -> HashMap<String, String> {
    url::form_urlencoded::parse(body.as_bytes())
        .into_owned()
        .collect()
}

/// A provider (`/token`, `/device`) and an API (`/v1/…`, which says the `Authorization` it got).
async fn site() -> (u16, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Seen::default();
    let all = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = listener.accept().await {
            let all = Arc::clone(&all);
            tokio::spawn(async move {
                let mut data = Vec::new();
                let mut buf = [0u8; 4096];
                let (head, body) = loop {
                    let text = String::from_utf8_lossy(&data).into_owned();
                    if let Some((head, body)) = text.split_once("\r\n\r\n") {
                        let length = head
                            .lines()
                            .find_map(|l| {
                                l.to_lowercase()
                                    .strip_prefix("content-length: ")?
                                    .parse()
                                    .ok()
                            })
                            .unwrap_or(0);
                        if body.len() >= length {
                            break (head.to_owned(), body.to_owned());
                        }
                    }
                    match tcp.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => data.extend_from_slice(&buf[..n]),
                    }
                };
                let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
                let n = {
                    let mut all = all.lock().unwrap();
                    all.push((path.clone(), body.clone()));
                    all.iter().filter(|(p, b)| *p == path && *b == body).count()
                };
                if body.contains("code=hang") {
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
                let (status, answer) = answer(&path, &head, &body, n);
                let answer = answer.to_string();
                let head = format!(
                    "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                    answer.len()
                );
                let _ = tcp.write_all(head.as_bytes()).await;
                let _ = tcp.write_all(answer.as_bytes()).await;
            });
        }
    });
    (port, seen)
}

/// The `n`th answer to the same request.
fn answer(path: &str, head: &str, body: &str, n: usize) -> (u16, Value) {
    let error = |code: &str| (400, json!({ "error": code, "error_description": body }));
    let form = form(body);
    let claims = URL_SAFE_NO_PAD.encode(br#"{"sub":"ann-at-idp"}"#);
    let jwt = |kind: &str| format!("{kind}.{claims}.sig");
    match path {
        "/token" => match form["grant_type"].as_str() {
            "authorization_code" if form["code"] == "short" => (
                200,
                json!({ "access_token": jwt("first"), "expires_in": 1, "refresh_token": "ref-secret" }),
            ),
            "authorization_code" if form["code"] == "good" => (
                200,
                json!({ "access_token": jwt("first"), "expires_in": 3600, "scope": "read extra" }),
            ),
            "refresh_token" if form["refresh_token"] == "ref-secret" => (
                200,
                json!({ "access_token": jwt("second"), "expires_in": 3600 }),
            ),
            "urn:ietf:params:oauth:grant-type:device_code" => {
                match (form["device_code"].as_str(), n) {
                    ("dev-ok", 1) => error("authorization_pending"),
                    ("dev-slow", 1) => error("slow_down"),
                    ("dev-ok" | "dev-slow", _) => (
                        200,
                        json!({ "access_token": "device-token", "expires_in": 3600 }),
                    ),
                    ("dev-no", _) => error("access_denied"),
                    _ => error("expired_token"),
                }
            }
            _ => error("invalid_grant"),
        },
        path if path.starts_with("/device/") => (
            200,
            json!({ "device_code": path.replace("/device/", "dev-"), "user_code": "AB-12",
                    "verification_uri": "https://idp.example/device", "interval": 5, "expires_in": 60 }),
        ),
        "/v1/login" => (200, json!({ "data": { "jwt": "login-token" } })),
        _ => {
            let auth = head.lines().find_map(|l| {
                let (name, value) = l.split_once(": ")?;
                name.eq_ignore_ascii_case("authorization").then_some(value)
            });
            let status = if path == "/v1/no" { 401 } else { 200 };
            (status, json!({ "authorization": auth }))
        }
    }
}

struct Lab {
    t: TestServer,
    log: Arc<security_types::MemoryAuditLog>,
    seen: Seen,
    profile: String,
    port: u16,
    admin: Tab,
}

async fn lab(base_path: &str) -> Lab {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let options = mightyconsole_server::StartOptions {
        audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
        ..mightyconsole_server::StartOptions::default()
    };
    let t = start_configured(None, options, |config| config.base_path = base_path.into()).await;
    let (port, seen) = site().await;
    let account = t.server.store().account_by_username("admin").unwrap();
    let admin_id = account.unwrap().principal_id();
    let mut admin = t.tab(&t.browser_as(&admin_id, &[]).await).await;
    let at = |path: &str| format!("http://127.0.0.1:{port}{path}");
    let closed = closed_port();
    let device = |kind: &str| {
        json!({ "type": "oauth2DeviceCode", "name": kind, "tokenUrl": at("/token"),
                "deviceUrl": at(&format!("/device/{kind}")), "clientId": "app" })
    };
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "OAuth", "owner": { "kind": "shared" }, "fields": {
                "environments": [{ "id": "off", "name": "off",
                    "baseUrl": format!("http://{}", closed.addr),
                    "logins": { "down": { "path": "/token/{{key}}" } } },
                  { "id": "dev", "name": "dev", "baseUrl": at("/v1"),
                    "logins": { "own": { "path": "/login", "extract": ".data.jwt",
                        "body": "{\"user\":\"{{user}}\",\"password\":\"{{password}}\"}" } } }],
                "extraSchemes": [
                    { "type": "oauth2AuthorizationCode", "name": "web", "tokenUrl": at("/token"),
                      "authorizationUrl": "https://idp.example/authorize", "clientId": "app",
                      "clientAuth": "body", "scopes": ["read"] },
                    device("ok"), device("slow"), device("no"), device("late"),
                    { "type": "bearer", "name": "down" },
                    { "type": "bearer", "name": "own" }],
                "onServerHost": true },
                "secrets": { "environments.dev.schemes.web.clientSecret": "client-secret-1",
                             "environments.off.schemes.down.key": "path/secret-1",
                             "environments.dev.schemes.own.user": "svc-user-1",
                             "environments.dev.schemes.own.password": "p\"w-secret" } }),
        )
        .await;
    let profile = admin.result(1).await["id"].as_str().unwrap().to_owned();
    Lab {
        t,
        log,
        seen,
        profile,
        port,
        admin,
    }
}

/// A person with a browser, a tab in it and a connection.
struct Someone {
    browser: Browser,
    tab: Tab,
    conn: Value,
    next: u32,
}

impl Someone {
    async fn new(lab: &mut Lab, n: u32, user: &str) -> Someone {
        drop(person(&lab.t, &mut lab.admin, n, user, "viewer").await);
        let browser = lab.t.browser_as(user, &[]).await;
        let tab = lab.t.tab(&browser).await;
        let mut someone = Someone {
            browser,
            tab,
            conn: Value::Null,
            next: 10,
        };
        let out = someone
            .ok("api.connect", json!({ "profileId": lab.profile }))
            .await;
        someone.conn = out["connId"].clone();
        someone
    }

    async fn call(&mut self, procedure: &str, mut input: Value) -> u32 {
        if !self.conn.is_null() {
            input["connId"] = self.conn.clone();
        }
        self.next += 1;
        self.tab.call(self.next, procedure, input).await;
        self.next
    }

    async fn ok(&mut self, procedure: &str, input: Value) -> Value {
        let n = self.call(procedure, input).await;
        self.tab.result(n).await
    }

    async fn on(&mut self, procedure: &str, scheme: &str) -> Value {
        self.ok(procedure, json!({ "environment": "dev", "scheme": scheme }))
            .await
    }

    async fn watch(&mut self, id: &Value) -> u32 {
        self.next += 1;
        let input = json!({ "connId": self.conn, "id": id });
        self.tab
            .subscribe(self.next, "api.signIn.watch", input)
            .await;
        let first = self.tab.event(self.next, |_| true).await;
        assert_eq!(first["state"], "waiting");
        self.next
    }

    async fn ended(&mut self, watch: u32) -> Value {
        self.tab.event(watch, |e| e["state"] != "waiting").await
    }

    async fn status(&mut self, scheme: &str) -> Value {
        let out = self
            .ok("api.tokens.status", json!({ "environment": "dev" }))
            .await;
        let mut all = out["tokens"].as_array().unwrap().iter();
        all.find(|t| t["scheme"] == scheme).unwrap().clone()
    }

    async fn cookie(&self, lab: &Lab) -> String {
        format!("{}={}", lab.t.cookie_name, self.browser.cookie)
    }

    /// Goes to the provider as the window would: its page and the sign-in's cookie.
    async fn open(&self, lab: &Lab, started: &Value) -> (url::Url, String) {
        let cookie = self.cookie(lab).await;
        let path = started["open"].as_str().unwrap();
        let sent = lab
            .t
            .request("GET", path, HOST, &[("Cookie", &cookie)])
            .await;
        assert_eq!(sent.status, 302, "{}", sent.body);
        assert_eq!(sent.header("cache-control"), Some("no-store"));
        let set = sent
            .header("set-cookie")
            .unwrap()
            .split(';')
            .next()
            .unwrap();
        (
            url::Url::parse(sent.header("location").unwrap()).unwrap(),
            set.to_owned(),
        )
    }

    /// Signs in with `web`, the provider giving `code`.
    async fn sign_in(&mut self, lab: &Lab, code: &str) -> Value {
        let started = self.on("api.signIn.start", "web").await;
        let watch = self.watch(&started["id"]).await;
        let (page, cookie) = self.open(lab, &started).await;
        let done = come_back(lab, &started, &page, &cookie, &format!("code={code}")).await;
        assert_eq!(done.status, 200, "{}", done.body);
        self.ended(watch).await
    }

    fn send(path: &str, scheme: &str) -> Value {
        json!({ "environment": "dev", "request": {
            "kind": "request", "name": "r", "method": "GET", "path": path, "params": [],
            "headers": [], "auth": { "kind": "scheme", "scheme": scheme }, "variables": {} } })
    }

    /// The `Authorization` the API got.
    async fn sent(&mut self, scheme: &str) -> Value {
        let out = self
            .ok("api.send.read", Someone::send("/yes", scheme))
            .await;
        assert_eq!(out["status"], 200, "{out}");
        let body = BASE64.decode(out["body"]["base64"].as_str().unwrap());
        serde_json::from_slice::<Value>(&body.unwrap()).unwrap()["authorization"].clone()
    }

    async fn refused(&mut self, procedure: &str, input: Value, code: Code) -> String {
        let n = self.call(procedure, input).await;
        let e = self.tab.error(n, code).await;
        format!("{} {}", e.message, e.details.unwrap_or_default())
    }
}

fn param(page: &url::Url, name: &str) -> String {
    let mut all = page.query_pairs();
    all.find(|(n, _)| n == name).unwrap().1.into_owned()
}

/// The provider's redirect back, with no session cookie: another site's redirect carries none.
async fn come_back(
    lab: &Lab,
    started: &Value,
    page: &url::Url,
    cookie: &str,
    more: &str,
) -> HttpResponse {
    let back = url::Url::parse(started["redirectUri"].as_str().unwrap()).unwrap();
    let path = format!("{}?state={}&{more}", back.path(), param(page, "state"));
    lab.t
        .request("GET", &path, HOST, &[("Cookie", cookie)])
        .await
}

#[tokio::test]
async fn a_person_signs_in_in_a_window_and_the_token_is_theirs_alone() {
    let mut lab = lab("/tools/mc").await;
    let mut ann = Someone::new(&mut lab, 2, "human:oidc:ann").await;
    let mut bob = Someone::new(&mut lab, 3, "human:oidc:bob").await;

    // Nothing is asked in the person's place: a send says to sign in first.
    let why = ann
        .refused(
            "api.send.read",
            Someone::send("/yes", "web"),
            Code::InvalidArgument,
        )
        .await;
    assert!(why.contains("request.auth.signIn"), "{why}");
    assert_eq!(ann.status("web").await["state"], "none");
    assert_eq!(lab.seen.lock().unwrap().len(), 0);

    let started = ann.on("api.signIn.start", "web").await;
    assert_eq!(started["provider"], "https://idp.example");
    let redirect = format!("{ORIGIN}/tools/mc/auth/api/callback");
    assert_eq!(started["redirectUri"], json!(redirect));
    let watch = ann.watch(&started["id"]).await;

    // Another person's browser, and one with no session, do not open it.
    let open = started["open"].as_str().unwrap();
    assert!(open.starts_with("/tools/mc/auth/api/start?id="), "{open}");
    let bobs = bob.cookie(&lab).await;
    let other = lab.t.request("GET", open, HOST, &[("Cookie", &bobs)]).await;
    assert_eq!(other.status, 400);
    assert_eq!(lab.t.request("GET", open, HOST, &[]).await.status, 401);

    let (page, cookie) = ann.open(&lab, &started).await;
    assert_eq!(page.origin().ascii_serialization(), "https://idp.example");
    assert_eq!(param(&page, "redirect_uri"), redirect);
    assert_eq!(param(&page, "code_challenge_method"), "S256");
    // Once.
    let anns = ann.cookie(&lab).await;
    let again = lab.t.request("GET", open, HOST, &[("Cookie", &anns)]).await;
    assert_eq!(again.status, 400);

    let done = come_back(&lab, &started, &page, &cookie, "code=good").await;
    assert_eq!(done.status, 200);
    assert!(!done.body.contains("good"), "{}", done.body);
    assert_eq!(done.header("referrer-policy"), Some("no-referrer"));
    assert_eq!(ann.ended(watch).await["state"], "done");
    // The state is used up.
    let twice = come_back(&lab, &started, &page, &cookie, "code=good").await;
    assert_eq!(twice.status, 400);

    // The code went with its verifier, whose hash the page had, and the client's secret.
    let asked = form(&lab.seen.lock().unwrap()[0].1);
    let hash = URL_SAFE_NO_PAD.encode(Sha256::digest(asked["code_verifier"].as_bytes()));
    assert_eq!(hash, param(&page, "code_challenge"));
    assert_eq!(asked["redirect_uri"], redirect);
    assert_eq!(asked["client_secret"], "client-secret-1");
    assert_eq!(lab.seen.lock().unwrap().len(), 1);

    let auth = ann.sent("web").await;
    assert!(
        auth.as_str().unwrap().starts_with("Bearer first."),
        "{auth}"
    );
    let status = ann.status("web").await;
    assert_eq!(
        (&status["state"], &status["whose"], &status["grant"]),
        (&json!("held"), &json!("mine"), &json!("authorizationCode"))
    );
    assert_eq!(status["scopes"], json!(["read", "extra"]));
    assert_eq!(status["claims"]["sub"], "ann-at-idp");
    assert!(!status.to_string().contains("first."), "{status}");
    // Bob has none of it, and cannot see or stop Ann's.
    assert_eq!(bob.status("web").await["state"], "none");
    let mine = ann.on("api.signIn.start", "web").await;
    bob.refused(
        "api.signIn.cancel",
        json!({ "id": mine["id"] }),
        Code::InvalidArgument,
    )
    .await;
    let watch = ann.watch(&mine["id"]).await;
    ann.ok("api.signIn.cancel", json!({ "id": mine["id"] }))
        .await;
    assert_eq!(ann.ended(watch).await["state"], "cancelled");

    // A 401 is the API's answer: the token stays and nobody is asked again.
    let out = ann.ok("api.send.read", Someone::send("/no", "web")).await;
    assert_eq!(out["status"], 401, "{out}");
    assert_eq!(ann.status("web").await["state"], "held");

    // Another client secret: the token given to the old one is not used.
    let input = json!({ "id": lab.profile });
    lab.admin.call(50, "profiles.get", input).await;
    let kept = lab.admin.result(50).await;
    lab.admin
        .call(
            51,
            "profiles.update",
            json!({ "id": lab.profile, "etag": kept["etag"], "secrets": { "environments.dev.schemes.web.clientSecret": "client-secret-2" } }),
        )
        .await;
    lab.admin.result(51).await;
    assert_eq!(ann.status("web").await["state"], "none");

    nothing_leaks(&lab, &mut ann).await;
}

/// No secret, code or token is in the audit log or the history.
async fn nothing_leaks(lab: &Lab, someone: &mut Someone) {
    let mut all = format!("{:?}", lab.log.entries());
    let list = someone.ok("api.history.list", json!({})).await;
    for entry in list["entries"].as_array().unwrap() {
        let kept = someone
            .ok("api.history.get", json!({ "id": entry["id"] }))
            .await;
        all.push_str(&kept.to_string());
    }
    let seen = lab.seen.lock().unwrap().clone();
    for (_, body) in &seen {
        for name in ["code_verifier", "device_code", "refresh_token"] {
            if let Some(value) = form(body).get(name) {
                assert!(!all.contains(value.as_str()), "{name} in {all}");
            }
        }
    }
    for leak in [
        "client-secret-1",
        "first.",
        "second.",
        "device-token",
        "login-token",
        "p\\\"w-secret",
        "svc-user-1",
        "AB-12",
    ] {
        assert!(!all.contains(leak), "{leak} in {all}");
    }
}

#[tokio::test]
async fn a_refused_or_mixed_up_answer_gives_no_token_and_a_short_one_is_refreshed() {
    let mut lab = lab("").await;
    let mut ann = Someone::new(&mut lab, 2, "human:oidc:ann").await;
    for (more, jar, why) in [
        ("error=access_denied", true, "access_denied"),
        (
            "code=good&iss=https%3A%2F%2Fevil.example",
            true,
            "another provider",
        ),
        ("code=good", false, "another browser"),
    ] {
        let started = ann.on("api.signIn.start", "web").await;
        let watch = ann.watch(&started["id"]).await;
        let (page, cookie) = ann.open(&lab, &started).await;
        let cookie = if jar { cookie.as_str() } else { "a=b" };
        let done = come_back(&lab, &started, &page, cookie, more).await;
        assert_eq!(done.status, 400, "{more}");
        let ended = ann.ended(watch).await;
        assert_eq!(ended["state"], "failed");
        let message = ended["message"].as_str().unwrap();
        assert!(message.contains(why), "{message}");
    }
    assert_eq!(lab.seen.lock().unwrap().len(), 0, "no code was exchanged");
    // The provider refuses the code: what it echoes of ours is masked.
    let ended = ann.sign_in(&lab, "wrong-code-1").await;
    assert_eq!(ended["state"], "failed");
    let message = ended["message"].as_str().unwrap();
    assert!(message.contains("invalid_grant"), "{message}");
    assert!(!message.contains("wrong-code-1") && !message.contains("client-secret-1"));

    // One that ends within a second is refreshed for the send, once.
    assert_eq!(
        ann.sign_in(&lab, "short&iss=https%3A%2F%2Fidp.example%2Frealm")
            .await["state"],
        "done"
    );
    assert_eq!(ann.status("web").await["refreshes"], true);
    for _ in 0..2 {
        let auth = ann.sent("web").await;
        assert!(
            auth.as_str().unwrap().starts_with("Bearer second."),
            "{auth}"
        );
    }
    let refreshes = lab.seen.lock().unwrap().clone();
    let refreshes = refreshes
        .iter()
        .filter(|(_, b)| b.contains("grant_type=refresh_token"));
    assert_eq!(refreshes.count(), 1);
    // Dropped: the person signs in again.
    ann.on("api.tokens.clear", "web").await;
    assert_eq!(ann.status("web").await["state"], "none");
    nothing_leaks(&lab, &mut ann).await;
    let log = lab.log.entries();
    let ends = log.iter().filter(|e| e.action.name == "api.signIn.done");
    assert_eq!(ends.count(), 5);
    // Each request for a token: the refused code, the good one and the refresh.
    let asked = log.iter().filter(|e| e.action.name == "api.send.login");
    assert_eq!(asked.count(), 3);
}

#[tokio::test]
async fn a_tab_that_drops_while_the_token_is_asked_for_hears_so_when_it_is_back() {
    let mut lab = lab("").await;
    let mut ann = Someone::new(&mut lab, 2, "human:oidc:ann").await;
    let started = ann.on("api.signIn.start", "web").await;
    let watch = ann.watch(&started["id"]).await;
    let (page, cookie) = ann.open(&lab, &started).await;
    come_back(&lab, &started, &page, &cookie, "code=hang").await;
    eventually("the code is exchanged", || {
        !lab.seen.lock().unwrap().is_empty()
    })
    .await;
    ann.tab.cancel(watch).await;
    // The request that went out is in the audit log, though nobody waited for its answer.
    eventually("the audit has it", || {
        let log = format!("{:?}", lab.log.entries());
        log.contains("api.send.login") && log.contains("cancelled")
    })
    .await;
    let watch = ann.watch(&started["id"]).await;
    let ended = ann.ended(watch).await;
    assert_eq!(ended["state"], "failed");
    let message = ended["message"].as_str().unwrap();
    assert!(message.contains("start the sign-in again"), "{message}");
}

#[tokio::test]
async fn a_code_typed_on_another_device_and_the_four_answers_of_the_provider() {
    let mut lab = lab("").await;
    let mut ann = Someone::new(&mut lab, 2, "human:oidc:ann").await;
    let begun = std::time::Instant::now();
    let mut watches = Vec::new();
    for (scheme, end) in [
        ("no", "failed"),
        ("late", "expired"),
        ("ok", "done"),
        ("slow", "done"),
    ] {
        let started = ann.on("api.signIn.start", scheme).await;
        assert_eq!(
            started["device"],
            json!({ "userCode": "AB-12", "verificationUri": "https://idp.example/device" })
        );
        assert!(started.get("open").is_none());
        assert!(!started.to_string().contains("dev-"), "{started}");
        watches.push((scheme, ann.watch(&started["id"]).await, end));
    }
    for (scheme, watch, end) in watches {
        assert_eq!(ann.ended(watch).await["state"], end, "{scheme}");
    }
    // 5 s, then 10 s after `slow_down`.
    assert!(begun.elapsed() >= Duration::from_secs(15));
    assert_eq!(ann.sent("ok").await, "Bearer device-token");
    assert_eq!(ann.status("ok").await["grant"], "deviceCode");
    nothing_leaks(&lab, &mut ann).await;
}

#[tokio::test]
async fn the_apis_login_request_gives_a_token_and_a_run_waits_for_no_sign_in() {
    let mut lab = lab("").await;
    let mut ann = Someone::new(&mut lab, 2, "human:oidc:ann").await;
    for _ in 0..2 {
        assert_eq!(ann.sent("own").await, "Bearer login-token");
    }
    let logins = |lab: &Lab| {
        let seen = lab.seen.lock().unwrap().clone();
        let bodies = seen.into_iter().filter(|(p, _)| p == "/v1/login");
        bodies.map(|(_, b)| b).collect::<Vec<_>>()
    };
    let sent = logins(&lab);
    assert_eq!(sent.len(), 1, "one login for both");
    assert_eq!(
        serde_json::from_str::<Value>(&sent[0]).unwrap(),
        json!({ "user": "svc-user-1", "password": "p\"w-secret" })
    );
    let status = ann.status("own").await;
    assert_eq!(
        (&status["grant"], &status["whose"], &status["state"]),
        (&json!("loginRequest"), &json!("api"), &json!("held"))
    );
    assert_eq!(status["provider"], format!("http://127.0.0.1:{}", lab.port));
    ann.on("api.tokens.fetch", "own").await;
    assert_eq!(logins(&lab).len(), 2, "asked again on purpose");
    let why = ann
        .refused(
            "api.signIn.start",
            json!({ "environment": "dev", "scheme": "own" }),
            Code::InvalidArgument,
        )
        .await;
    assert!(why.contains("on its own"), "{why}");

    // Its host is down: the address in the error does not show the secret in its path.
    let mut down = Someone::send("/yes", "down");
    down["environment"] = json!("off");
    let why = ann.refused("api.send.read", down, Code::Unavailable).await;
    assert!(why.contains("/token/•••"), "{why}");
    assert!(!why.contains("secret-1"), "{why}");

    // A run with a request that needs a sign-in does not begin.
    let mut request = Someone::send("/run", "web")["request"].clone();
    request["name"] = json!("needs a sign-in");
    let saved = ann
        .ok("api.requests.save", json!({ "request": request }))
        .await;
    let run = json!({ "environment": "dev", "name": "Flow", "requests": [saved["id"]],
        "stopOnFailure": false, "keepBodies": false, "keepVariables": false });
    let why = ann
        .refused("api.runs.startRead", run.clone(), Code::InvalidArgument)
        .await;
    assert!(why.contains("sign in before the run"), "{why}");
    assert!(!lab.seen.lock().unwrap().iter().any(|(p, _)| p == "/v1/run"));
    assert_eq!(ann.sign_in(&lab, "good").await["state"], "done");
    ann.ok("api.runs.startRead", run).await;
    eventually("the run sends", || {
        lab.seen.lock().unwrap().iter().any(|(p, _)| p == "/v1/run")
    })
    .await;
    nothing_leaks(&lab, &mut ann).await;
}
