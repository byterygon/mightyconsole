//! The `rabbitmq` tool against a stand-in HTTP API on loopback (DOC-36, TSK-347): what connect and
//! Test connection ask and answer, refusals, and that the password goes nowhere but the server it
//! was stored for. The real servers are `tests/rabbitmq_lab.rs` (feature `lab-tests`).

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use crate::support::*;
use ambidex::Code;
use axum::extract::Request;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use mightyconsole_server::StartOptions;
use mightyconsole_server::audit::LineWriter;
use mightyconsole_server::core::ToolErrorKind;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::rabbitmq::client::{HttpApi, MAX_BODY};
use serde_json::{Value, json};

const PASSWORD: &str = "s3cret-Of-The-Test";

fn login(password: &str) -> String {
    STANDARD.encode(format!("app:{password}"))
}

/// The stand-in server: the paths it was asked, and whether each request carried a login.
#[derive(Clone, Default)]
struct Broker {
    seen: Arc<Mutex<Vec<(String, bool)>>>,
}

impl Broker {
    fn paths(&self) -> Vec<String> {
        let mut paths: Vec<String> = self
            .seen
            .lock()
            .unwrap()
            .iter()
            .map(|s| s.0.clone())
            .collect();
        paths.sort();
        paths
    }
}

fn answer(status: u16, body: Value) -> Response {
    (StatusCode::from_u16(status).unwrap(), body.to_string()).into_response()
}

/// RabbitMQ 4.4's answers under `/broker`, and other servers under other prefixes.
fn respond(path: &str, authorization: &str) -> Response {
    let (prefix, api) = path.split_once("/api/").unwrap_or((path, ""));
    let right = authorization == format!("Basic {}", login(PASSWORD));
    match prefix {
        // Repeats what it was sent, as a debugging proxy might.
        "/echo" => {
            return answer(
                400,
                json!({ "error": authorization, "reason": format!("{authorization} {PASSWORD}") }),
            );
        }
        "/page" => return "<html>sign in</html>".into_response(),
        "/huge" => return "x".repeat(MAX_BODY + 1).into_response(),
        "/untagged" => {
            return answer(
                401,
                json!({ "error": "not_authorised", "reason": "Not management user" }),
            );
        }
        _ if !right => {
            return answer(
                401,
                json!({ "error": "not_authorized", "reason": "Not_Authorized" }),
            );
        }
        _ => {}
    }
    let old = prefix == "/old";
    match api {
        "whoami" => answer(200, json!({ "name": "app", "tags": ["monitoring"] })),
        "overview" if old => answer(
            200,
            json!({ "rabbitmq_version": "3.13.7", "cluster_name": "old", "disable_stats": true,
                    "enable_queue_totals": true }),
        ),
        "overview" => answer(
            200,
            json!({ "rabbitmq_version": "4.4.2", "cluster_name": "rabbit@lab", "disable_stats": false }),
        ),
        "extensions" if old => answer(500, json!({ "error": "internal" })),
        "extensions" => answer(
            200,
            json!([{ "javascript": "dispatcher.js" }, { "javascript": ["x.js", "shovel.js"] }]),
        ),
        _ => answer(
            404,
            json!({ "error": "not_found", "reason": "Object Not Found" }),
        ),
    }
}

/// The stand-in on loopback; `redirect` answers every request with a 302 to that address.
async fn start_broker(redirect: Option<SocketAddr>) -> (Broker, SocketAddr) {
    let broker = Broker::default();
    let recorder = broker.clone();
    let app = axum::Router::new().fallback(move |request: Request| {
        let recorder = recorder.clone();
        async move {
            let path = request.uri().path().to_owned();
            let authorization = request
                .headers()
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default()
                .to_owned();
            recorder
                .seen
                .lock()
                .unwrap()
                .push((path.clone(), !authorization.is_empty()));
            match redirect {
                Some(to) => (
                    StatusCode::FOUND,
                    [("location", format!("http://{to}{path}"))],
                )
                    .into_response(),
                None => respond(&path, &authorization),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (broker, addr)
}

fn profile(url: &str, password: &str) -> Value {
    json!({ "name": "mq", "managementUrl": url, "username": "app", "password": password,
            "vhost": "shop", "amqp": { "addresses": ["127.0.0.1:1"], "tls": false } })
}

fn draft(url: &str, password: &str) -> Value {
    json!({ "draft": { "name": "mq", "secrets": { "password": password },
        "fields": { "managementUrl": url, "username": "app", "amqp": null } } })
}

#[tokio::test]
async fn connect_says_what_the_server_is_and_amqp_is_not_checked() {
    let (broker, addr) = start_broker(None).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    // A path prefix, with a slash at its end as a person may type it.
    let url = format!("http://{addr}/broker/");
    tab.call(
        1,
        "rabbitmq.connect",
        json!({ "profile": profile(&url, PASSWORD) }),
    )
    .await;
    let connected = tab.result(1).await;
    assert_eq!(
        connected["server"],
        json!({ "version": "4.4.2", "versionTested": true, "clusterName": "rabbit@lab",
                "user": "app", "tags": ["monitoring"], "vhost": "shop", "plugins": ["shovel"],
                "statistics": true, "queueTotals": false })
    );
    assert_eq!(connected["amqp"], json!({ "state": "notChecked" }));
    assert_eq!(
        broker.paths(),
        [
            "/broker/api/extensions",
            "/broker/api/overview",
            "/broker/api/whoami"
        ]
    );
    let conn = json!({ "connId": connected["connId"] });
    for id in [2, 3] {
        tab.call(id, "rabbitmq.disconnect", conn.clone()).await;
        tab.result(id).await;
    }

    // An older server: not tested, statistics off, and it does not say its plugins.
    let mut old = profile(&format!("http://{addr}/old"), PASSWORD);
    old["amqp"] = Value::Null;
    tab.call(4, "rabbitmq.connect", json!({ "profile": old }))
        .await;
    let connected = tab.result(4).await;
    assert_eq!(connected["amqp"], json!({ "state": "missing" }));
    let server = &connected["server"];
    assert_eq!(server["versionTested"], false);
    assert_eq!(server["statistics"], false);
    assert_eq!(server["queueTotals"], true);
    assert!(server.get("plugins").is_none(), "{server}");
}

#[tokio::test]
async fn a_refused_connect_says_why() {
    let (_, addr) = start_broker(None).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let cases = [
        ("/broker", "wrong", Code::Unauthenticated, "password"),
        ("/untagged", PASSWORD, Code::PermissionDenied, "tag"),
        ("/page", PASSWORD, Code::Unavailable, "management URL"),
        ("/huge", PASSWORD, Code::Unavailable, "16 MiB"),
    ];
    for (id, (path, password, code, says)) in (1u32..).zip(cases) {
        let input = json!({ "profile": profile(&format!("http://{addr}{path}"), password) });
        tab.call(id, "rabbitmq.connect", input).await;
        let error = tab.error(id, code).await;
        assert!(error.message.contains(says), "{path}: {}", error.message);
    }
}

#[tokio::test]
async fn test_connection_answers_a_line_for_each_protocol() {
    let (_, addr) = start_broker(None).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let url = format!("http://{addr}/broker");
    tab.call(1, "rabbitmq.test", draft(&url, PASSWORD)).await;
    let tested = tab.result(1).await;
    assert_eq!(tested["httpApi"], json!({ "state": "ok" }));
    assert_eq!(tested["amqp"], json!({ "state": "missing" }));
    assert_eq!(tested["server"]["version"], "4.4.2");
    // The HTTP API's failure is its own line: AMQP's still shows.
    tab.call(2, "rabbitmq.test", draft(&url, "wrong")).await;
    let tested = tab.result(2).await;
    assert_eq!(tested["httpApi"]["state"], "error");
    assert_eq!(tested["httpApi"]["error"]["kind"], "Auth");
    assert_eq!(tested["amqp"], json!({ "state": "missing" }));
    assert!(tested.get("server").is_none(), "{tested}");
    // A draft that cannot be tried names its field.
    tab.call(3, "rabbitmq.test", draft(&url, "")).await;
    let error = tab.error(3, Code::InvalidArgument).await;
    assert_eq!(error.details.unwrap()["field"], "password");
}

#[tokio::test]
async fn a_redirect_is_not_followed() {
    let (elsewhere, to) = start_broker(None).await;
    let (_, addr) = start_broker(Some(to)).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let input = json!({ "profile": profile(&format!("http://{addr}/broker"), PASSWORD) });
    tab.call(1, "rabbitmq.connect", input).await;
    let error = tab.error(1, Code::Unavailable).await;
    assert!(error.message.contains("redirect"), "{}", error.message);
    assert_eq!(elsewhere.paths(), Vec::<String>::new());
}

#[tokio::test]
async fn names_reach_the_server_percent_encoded() {
    let (broker, addr) = start_broker(None).await;
    let connect = serde_json::from_value(json!({ "name": "mq", "username": "app",
        "managementUrl": format!("http://{addr}/broker"), "password": PASSWORD, "vhost": "/" }))
    .unwrap();
    let api = HttpApi::new(&connect, Via::Direct).unwrap();
    let e = api
        .get(&["queues", "/", "a b/../c?d"], "queue")
        .await
        .unwrap_err();
    assert_eq!(e.kind, ToolErrorKind::NotFound);
    assert_eq!(e.resource.as_deref(), Some("queue"));
    assert_eq!(
        broker.paths(),
        ["/broker/api/queues/%2F/a%20b%2F..%2Fc%3Fd"]
    );
}

#[derive(Default)]
struct Lines(Mutex<Vec<String>>);

impl LineWriter for Lines {
    fn line(&self, line: &str) {
        self.0.lock().unwrap().push(line.to_owned());
    }
}

/// The password, and the header that carries it, against servers that take it, refuse it and
/// repeat it: in no answer, log line, audit entry or stored byte.
#[tokio::test]
async fn the_password_shows_nowhere() {
    let (broker, addr) = start_broker(None).await;
    let lines = Arc::new(Lines::default());
    let server = start_with_durable_audit(StartOptions {
        log: Some(Arc::clone(&lines) as Arc<dyn LineWriter>),
        ..StartOptions::default()
    })
    .await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut places = Vec::new();
    let mut id = 0;
    for path in ["/broker", "/echo", "/untagged", "/page"] {
        let url = format!("http://{addr}{path}");
        for (procedure, input) in [
            ("rabbitmq.test", draft(&url, PASSWORD)),
            (
                "rabbitmq.connect",
                json!({ "profile": profile(&url, PASSWORD) }),
            ),
        ] {
            id += 1;
            tab.call(id, procedure, input).await;
            let frame = tab.frame(id).await;
            places.push(String::from_utf8_lossy(&frame.payload).into_owned());
        }
    }
    // A password typed into the URL is refused before it is stored, and not repeated.
    id += 1;
    tab.call(
        id,
        "profiles.create",
        json!({ "tool": "rabbitmq", "name": "url", "owner": { "kind": "personal" }, "secrets": {},
                "fields": { "managementUrl": format!("http://app:{PASSWORD}@{addr}"), "username": "app" } }),
    )
    .await;
    let error = tab.error(id, Code::InvalidArgument).await;
    places.push(format!("{error:?}"));
    id += 1;
    tab.call(id, "profiles.list", json!({ "tool": "rabbitmq" }))
        .await;
    places.push(tab.result(id).await.to_string());
    tab.disconnect().await;
    let data = server._dir.path().to_path_buf();
    server.server.shutdown().await.unwrap();
    places.push(lines.0.lock().unwrap().join("\n"));
    let audit: Vec<String> = std::fs::read_dir(data.join("audit"))
        .unwrap()
        .map(|f| String::from_utf8_lossy(&std::fs::read(f.unwrap().path()).unwrap()).into_owned())
        .collect();
    assert!(audit.iter().any(|a| a.contains("rabbitmq.connect")));
    places.extend(audit);
    let store = std::fs::read(data.join("store.redb")).unwrap();
    places.push(String::from_utf8_lossy(&store).into_owned());

    // The login did reach the server.
    assert!(broker.seen.lock().unwrap().iter().all(|(_, login)| *login));
    for place in &places {
        for secret in [PASSWORD, &login(PASSWORD)] {
            assert!(!place.contains(secret), "{place}");
        }
    }
}
