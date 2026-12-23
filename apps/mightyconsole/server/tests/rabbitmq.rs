//! The `rabbitmq` tool against a stand-in HTTP API on loopback (DOC-36, TSK-347, TSK-348): what
//! connect and Test connection ask and answer, refusals, the lists, looking at messages and
//! publishing where AMQP cannot be reached, and that the password goes nowhere but the server it
//! was stored for. The real servers are `tests/rabbitmq_lab.rs` (feature `lab-tests`).

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use crate::support::*;
use ambidex::Code;
use ambidex::frame::Kind;
use arrow_array::{Array as _, RecordBatch, StringArray};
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

pub(crate) const PASSWORD: &str = "s3cret-Of-The-Test";

fn login(password: &str) -> String {
    STANDARD.encode(format!("app:{password}"))
}

/// The stand-in server: the paths it was asked, whether each request carried a login, and what
/// each POST held.
#[derive(Clone, Default)]
pub(crate) struct Broker {
    seen: Arc<Mutex<Vec<(String, bool)>>>,
    posted: Arc<Mutex<Vec<(String, Value)>>>,
    /// Each PUT and DELETE, with its query.
    changed: Arc<Mutex<Vec<(String, Value)>>>,
}

impl Broker {
    pub(crate) fn paths(&self) -> Vec<String> {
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

    /// The bodies posted to paths that end in `end`.
    pub(crate) fn posted(&self, end: &str) -> Vec<Value> {
        let posted = self.posted.lock().unwrap();
        let bodies = posted.iter().filter(|(path, _)| path.ends_with(end));
        bodies.map(|(_, body)| body.clone()).collect()
    }

    /// The PUTs and DELETEs since the last time it was asked.
    pub(crate) fn changed(&self) -> Vec<(String, Value)> {
        std::mem::take(&mut *self.changed.lock().unwrap())
    }
}

fn answer(status: u16, body: Value) -> Response {
    (StatusCode::from_u16(status).unwrap(), body.to_string()).into_response()
}

/// RabbitMQ 4.4's answers under `/broker`, and other servers under other prefixes.
fn respond(method: &str, path: &str, query: &str, authorization: &str, body: &Value) -> Response {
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
    // Lets the profile connect, then repeats the login in every other answer.
    if prefix == "/leaky" && !matches!(api, "whoami" | "overview" | "extensions") {
        return answer(
            400,
            json!({ "error": authorization, "reason": format!("{authorization} {PASSWORD}") }),
        );
    }
    match (method, api) {
        ("PUT", "queues/shop/other") => {
            return answer(
                400,
                json!({ "error": "bad_request", "reason": "inequivalent arg 'x-queue-type'" }),
            );
        }
        ("PUT", "queues/shop/same") | ("DELETE", _) => {
            return StatusCode::NO_CONTENT.into_response();
        }
        ("PUT", _) => return StatusCode::CREATED.into_response(),
        ("POST", "bindings/shop/e/dead/q/failed") => {
            return StatusCode::CREATED.into_response();
        }
        _ => {}
    }
    if let Some(reply) = objects(api, query, body) {
        return reply;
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

/// Its queues, exchanges and messages, in the virtual host `shop`.
fn objects(api: &str, query: &str, body: &Value) -> Option<Response> {
    let jobs = json!({ "name": "jobs", "vhost": "shop", "type": "quorum", "messages_ready": 3,
        "message_bytes_ready": 12, "consumers": 0, "members": ["a", "b"], "online": ["a"],
        "arguments": { "x-dead-letter-exchange": "dead" } });
    let failed = json!({ "name": "failed", "vhost": "shop", "type": "classic" });
    let past_the_end = query.contains("page=9");
    Some(match api {
        "queues" | "queues/shop" if query.contains("page=") => {
            if past_the_end {
                return Some(answer(
                    400,
                    json!({ "error": "page_out_of_range", "reason": "Page out of range" }),
                ));
            }
            answer(
                200,
                json!({ "items": [jobs, failed], "page": 1, "page_count": 1, "page_size": 100,
                        "filtered_count": 2, "total_count": 5 }),
            )
        }
        "queues" => answer(200, json!([jobs, failed])),
        "queues/shop/jobs" => answer(200, jobs),
        "queues/shop/failed" => answer(200, failed),
        "queues/shop/slow" | "queues/shop/died" | "queues/shop/locked" => {
            let name = api.rsplit('/').next();
            answer(200, json!({ "name": name, "type": "classic" }))
        }
        "queues/shop/origin" => answer(
            200,
            json!({ "name": "origin", "type": "classic", "durable": true, "exclusive": false,
                "auto_delete": false, "arguments": {}, "effective_policy_definition": {} }),
        ),
        "exchanges/shop/direct" => answer(200, json!({ "type": "direct", "internal": false })),
        "exchanges/shop/fanout" => answer(200, json!({ "type": "fanout", "internal": false })),
        "exchanges/shop/plugin" => answer(200, json!({ "type": "x-new", "internal": false })),
        "exchanges/shop/direct/bindings/source"
        | "exchanges/shop/fanout/bindings/source"
        | "exchanges/shop/plugin/bindings/source" => answer(
            200,
            json!([{ "destination": "origin", "destination_type": "queue", "routing_key": "k" }]),
        ),
        "queues/shop/flaky" => answer(200, json!({ "name": "flaky", "type": "classic" })),
        "bindings/shop/e/dead/q/dotted" => answer(
            200,
            json!([{ "routing_key": ".", "arguments": {}, "properties_key": "." },
                { "routing_key": "..", "arguments": {}, "properties_key": ".." }]),
        ),
        "bindings/shop/e/dead/q/failed" => answer(
            200,
            json!([{ "routing_key": "a.*", "arguments": {}, "properties_key": "a.%2A" }]),
        ),
        "queues/shop/log" => answer(200, json!({ "name": "log", "type": "stream" })),
        "queues/shop/jobs/get" => answer(
            200,
            json!([
                { "payload_bytes": 4, "redelivered": true, "exchange": "", "routing_key": "jobs",
                  "properties": { "headers": { "n": 7 }, "message_id": "m1" },
                  "payload": STANDARD.encode("one!"), "payload_encoding": "base64" },
                { "payload_bytes": 9, "redelivered": false, "exchange": "orders",
                  "routing_key": "eu.new", "properties": [],
                  "payload": STANDARD.encode("two"), "payload_encoding": "base64" },
            ]),
        ),
        "exchanges" => answer(
            200,
            json!([{ "name": "dead", "vhost": "shop", "type": "fanout" }]),
        ),
        "bindings" => answer(
            200,
            json!([{ "source": "dead", "vhost": "shop", "destination": "failed",
                     "destination_type": "queue", "routing_key": "" }]),
        ),
        "nodes" => answer(
            200,
            json!([{ "name": "rabbit@a", "mem_alarm": true, "disk_free_alarm": false }]),
        ),
        "exchanges/shop/amq.default/publish" => match body["routing_key"].as_str() {
            Some("nowhere") => answer(200, json!({ "routed": false })),
            // A proxy in front of it gave up, or RabbitMQ failed: the message may have arrived.
            Some("proxy") => (StatusCode::BAD_GATEWAY, "<html>bad gateway</html>").into_response(),
            Some("late") => StatusCode::GATEWAY_TIMEOUT.into_response(),
            Some("broken") => answer(500, json!({ "error": "internal", "reason": "it broke" })),
            Some("page") => "<html>sign in</html>".into_response(),
            Some("other") => answer(200, json!({ "ok": true })),
            Some("full") => answer(400, json!({ "error": "rejected", "reason": "nacked" })),
            Some("slow") => answer(
                400,
                json!({ "error": "confirm_timeout", "reason": "no confirm" }),
            ),
            _ => answer(200, json!({ "routed": true })),
        },
        _ => return None,
    })
}

/// The stand-in on loopback; `redirect` answers every request with a 302 to that address.
pub(crate) async fn start_broker(redirect: Option<SocketAddr>) -> (Broker, SocketAddr) {
    let broker = Broker::default();
    let recorder = broker.clone();
    let app = axum::Router::new().fallback(move |request: Request| {
        let recorder = recorder.clone();
        async move {
            let path = request.uri().path().to_owned();
            let query = request.uri().query().unwrap_or_default().to_owned();
            let method = request.method().to_string();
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
            let body = axum::body::to_bytes(request.into_body(), MAX_BODY)
                .await
                .unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap_or_default();
            match method.as_str() {
                "POST" => {
                    let mut posted = recorder.posted.lock().unwrap();
                    posted.push((path.clone(), body.clone()));
                }
                "PUT" | "DELETE" => {
                    let what = format!("{method} {path}?{query}");
                    recorder.changed.lock().unwrap().push((what, body.clone()));
                }
                _ => {}
            }
            match redirect {
                Some(to) => (
                    StatusCode::FOUND,
                    [("location", format!("http://{to}{path}"))],
                )
                    .into_response(),
                None => respond(&method, &path, &query, &authorization, &body),
            }
        }
    });
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (broker, addr)
}

pub(crate) fn profile(url: &str, password: &str) -> Value {
    json!({ "name": "mq", "managementUrl": url, "username": "app", "password": password,
            "vhost": "shop", "amqp": { "addresses": ["127.0.0.1:1"], "tls": false } })
}

fn draft(url: &str, password: &str) -> Value {
    json!({ "draft": { "name": "mq", "secrets": { "password": password },
        "fields": { "managementUrl": url, "username": "app", "amqp": null } } })
}

#[tokio::test]
async fn connect_says_what_the_server_is_and_how_amqp_is() {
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
    // Nothing listens at the AMQP address: it is said, and the profile opens all the same.
    assert_eq!(connected["amqp"]["state"], "error");
    let error = &connected["amqp"]["error"];
    assert_eq!(error["kind"], "Connect");
    assert!(
        error["message"].as_str().unwrap().contains("127.0.0.1:1"),
        "{error}"
    );
    assert_eq!(connected["schemaIssues"], json!([]));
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

/// Connects to the stand-in, whose AMQP address nobody answers.
pub(crate) async fn connected(tab: &mut Tab, addr: SocketAddr) -> String {
    let input = json!({ "profile": profile(&format!("http://{addr}/broker"), PASSWORD) });
    tab.call(1, "rabbitmq.connect", input).await;
    tab.result(1).await["connId"].as_str().unwrap().to_owned()
}

#[tokio::test]
async fn lists_carry_signals_and_a_page_past_the_end_is_the_last() {
    let (_, addr) = start_broker(None).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let conn = connected(&mut tab, addr).await;
    for (id, page) in [(2, 1), (3, 9)] {
        let input = json!({ "connId": conn, "vhost": "shop", "page": page });
        tab.call(id, "rabbitmq.queues.list", input).await;
        let list = tab.result(id).await;
        assert_eq!(
            (&list["page"], &list["matched"], &list["total"]),
            (&json!(1), &json!(2), &json!(5))
        );
        let jobs = &list["queues"][0];
        assert_eq!(jobs["signals"], json!(["noConsumers", "membersDown"]));
        assert_eq!(
            (&jobs["type"], &jobs["ready"]),
            (&json!("quorum"), &json!(3))
        );
        // What the server does not say is absent, not 0.
        assert!(list["queues"][1].get("ready").is_none(), "{list}");
        assert_eq!(list["queues"][1]["signals"], json!([]));
    }
    tab.call(4, "rabbitmq.deadLetters.queues", json!({ "connId": conn }))
        .await;
    let dead = tab.result(4).await;
    assert_eq!(dead["queues"][0]["name"], "failed", "{dead}");
    assert_eq!(dead["queues"][0]["from"], json!(["jobs"]));
    assert_eq!(dead["total"], 1);
    for (id, input) in [
        (5, json!({ "connId": conn, "size": 501 })),
        (6, json!({ "connId": conn, "page": 0 })),
    ] {
        tab.call(id, "rabbitmq.queues.list", input).await;
        tab.error(id, Code::InvalidArgument).await;
    }
}

/// The stream's Arrow batches and its summary.
pub(crate) async fn read_messages(tab: &mut Tab, id: u32) -> (Vec<RecordBatch>, Value) {
    let mut ipc = Vec::new();
    loop {
        tab.credit(id, 1).await;
        let frame = tab.frame(id).await;
        match frame.kind {
            Kind::Chunk => ipc.extend_from_slice(&frame.payload),
            Kind::StreamEnd => {
                let batches = arrow_ipc::reader::StreamReader::try_new(ipc.as_slice(), None)
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                return (batches, serde_json::from_slice(&frame.payload).unwrap());
            }
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    }
}

/// A text column over all batches.
pub(crate) fn texts(batches: &[RecordBatch], name: &str) -> Vec<Option<String>> {
    batches
        .iter()
        .flat_map(|b| {
            let column = b.column_by_name(name).unwrap().clone();
            let column: &StringArray = column.as_any().downcast_ref().unwrap();
            column
                .iter()
                .map(|v| v.map(str::to_owned))
                .collect::<Vec<_>>()
        })
        .collect()
}

/// Without AMQP the HTTP API stands in for a look, in the one mode that gives messages back.
#[tokio::test]
async fn messages_are_looked_at_through_the_http_api_without_amqp() {
    let (broker, addr) = start_broker(None).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let conn = connected(&mut tab, addr).await;
    let look = |stream: &str, more: Value| {
        let mut input =
            json!({ "connId": conn, "streamId": stream, "vhost": "shop", "queue": "jobs" });
        input
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        input
    };
    tab.call(2, "rabbitmq.messages.get", look("a", json!({})))
        .await;
    let (batches, summary) = read_messages(&mut tab, 2).await;
    assert_eq!(summary["way"], "httpApi");
    assert_eq!(summary["amqpError"]["kind"], "Connect");
    assert_eq!(
        (&summary["taken"], &summary["end"], &summary["givenBack"]),
        (&json!(2), &json!("empty"), &json!(true))
    );
    let text = |name| texts(&batches, name);
    assert_eq!(text("source"), [Some("jobs".into()), Some("jobs".into())]);
    assert_eq!(
        text("subject"),
        [Some("jobs".into()), Some("eu.new".into())]
    );
    assert_eq!(text("payloadText")[0].as_deref(), Some("one!"));
    assert_eq!(text("headers")[0].as_deref(), Some(r#"[["n","7","text"]]"#));
    let properties: Value =
        serde_json::from_str(text("properties")[0].as_deref().unwrap()).unwrap();
    assert_eq!(
        properties,
        json!({ "messageId": "m1", "exchange": "", "redelivered": true })
    );
    // The second was cut by RabbitMQ: it says how to see more.
    let error = text("decodeError")[1].clone().unwrap();
    assert!(error.contains("larger limit"), "{error}");
    let asked = broker.posted("/jobs/get");
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0]["ackmode"], "ack_requeue_true");
    assert_eq!(
        (&asked[0]["count"], &asked[0]["encoding"]),
        (&json!(50), &json!("base64"))
    );

    // The routing key filter reads the copies; all that were taken still count.
    let filter = json!({ "filter": { "routingKey": "eu.#" }, "count": 7 });
    tab.call(3, "rabbitmq.messages.get", look("b", filter))
        .await;
    let (batches, summary) = read_messages(&mut tab, 3).await;
    assert_eq!(texts(&batches, "subject"), [Some("eu.new".into())]);
    assert_eq!(
        (&summary["taken"], &summary["matched"]),
        (&json!(2), &json!(1))
    );

    // Refused before anything is taken: a stream, a count out of range, a filter that is wrong.
    for (id, more) in [
        (4, json!({ "queue": "log" })),
        (5, json!({ "count": 501 })),
        (6, json!({ "count": 0 })),
        (7, json!({ "filter": { "jq": "(" } })),
        (8, json!({ "queue": "" })),
    ] {
        tab.call(id, "rabbitmq.messages.get", look(&format!("s{id}"), more))
            .await;
        tab.error(id, Code::InvalidArgument).await;
    }
    assert_eq!(broker.posted("/get").len(), 2);
}

#[tokio::test]
async fn a_publish_through_the_http_api_says_what_became_of_it() {
    let (broker, addr) = start_broker(None).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let conn = connected(&mut tab, addr).await;
    for (id, key, outcome, says) in [
        (2, "jobs", "confirmed", ""),
        (3, "nowhere", "unroutable", "no queue"),
        (4, "full", "refused", "nacked"),
        (5, "slow", "notConfirmed", "memory alarm is on at rabbit@a"),
        (6, "proxy", "notConfirmed", "502"),
        (7, "late", "notConfirmed", "504"),
        (8, "broken", "notConfirmed", "it broke"),
        (9, "page", "notConfirmed", "something else than RabbitMQ"),
        (10, "other", "notConfirmed", "something else than RabbitMQ"),
    ] {
        let input = json!({ "connId": conn, "vhost": "shop", "exchange": "", "routingKey": key,
            "payload": { "codec": "json", "text": "{\"a\":1}" },
            "properties": { "priority": 4 }, "headers": [{ "key": "h", "value": "v" }] });
        tab.call(id, "rabbitmq.messages.publish", input).await;
        let out = tab.result(id).await;
        assert_eq!(out["outcome"], outcome, "{out}");
        assert_eq!(out["way"], "httpApi");
        assert_eq!(out["amqpError"]["kind"], "Connect");
        let reason = out["reason"].as_str().unwrap_or_default();
        assert!(reason.contains(says), "{reason}");
    }
    assert_eq!(broker.posted("/publish").len(), 9, "each was sent once");
    let sent = &broker.posted("/publish")[0];
    assert_eq!(sent["payload"], STANDARD.encode("{\"a\":1}"));
    assert_eq!(
        sent["properties"],
        json!({ "delivery_mode": 2, "priority": 4, "headers": { "h": "v" } })
    );
}

/// What a stand-in for AMQP was asked and did, in order, over all its connections: `get 1`,
/// `publish <key>`, `confirm`, `ack 1`, `nack 0`.
#[derive(Clone, Default)]
pub(crate) struct Amqpd {
    events: Arc<Mutex<Vec<String>>>,
    /// Ends the connections that wait for a frame.
    cut: Arc<tokio::sync::Notify>,
}

impl Amqpd {
    fn did(&self, what: String) {
        self.events.lock().unwrap().push(what);
    }

    pub(crate) fn events(&self) -> Vec<String> {
        self.events.lock().unwrap().clone()
    }

    pub(crate) fn clear(&self) {
        self.events.lock().unwrap().clear();
    }

    fn nacks(&self) -> Vec<String> {
        let mut events = self.events();
        events.retain(|e| e.starts_with("nack"));
        events
    }
}

/// Enough of an AMQP server to publish to and to take messages from. What becomes of a published
/// message is its routing key. A queue always has a message ready and says it has 3, but a channel
/// that asks for the counts of `jobs` gets no answer any more, as when the queue has no leader. The
/// queue `flaky` ends the connection at the first ack, `slow` takes 3 s to give a message, and the
/// messages of `died` came from `origin`, through the exchange `direct` with the key `k`.
pub(crate) async fn start_amqp() -> (SocketAddr, Amqpd) {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    fn frame_of(kind: u8, channel: u16, payload: &[u8]) -> Vec<u8> {
        let mut out = vec![kind];
        out.extend(channel.to_be_bytes());
        out.extend(u32::try_from(payload.len()).unwrap().to_be_bytes());
        out.extend(payload);
        out.push(0xce);
        out
    }
    fn method(channel: u16, class: u16, id: u16, arguments: &[u8]) -> Vec<u8> {
        let name = [class.to_be_bytes(), id.to_be_bytes()].concat();
        frame_of(1, channel, &[&name, arguments].concat())
    }
    /// Get-Ok with the message `x`: its tag, not redelivered, no names, none left.
    fn got(channel: u16, tag: u64, headers: &[u8]) -> Vec<u8> {
        let ok = method(channel, 60, 71, &[&tag.to_be_bytes()[..], &[0; 7]].concat());
        let flags = if headers.is_empty() {
            [0, 0]
        } else {
            [0x20, 0]
        };
        let header = [&[0, 60, 0, 0][..], &1u64.to_be_bytes(), &flags, headers].concat();
        [
            ok,
            frame_of(2, channel, &header),
            frame_of(3, channel, b"x"),
        ]
        .concat()
    }
    /// The headers of a message of `died`, as a table.
    fn died() -> Vec<u8> {
        fn long(bytes: &[u8]) -> Vec<u8> {
            let size = u32::try_from(bytes.len()).unwrap().to_be_bytes();
            [&size[..], bytes].concat()
        }
        fn field(name: &str, kind: u8, value: &[u8]) -> Vec<u8> {
            let size = u8::try_from(name.len()).unwrap();
            [&[size][..], name.as_bytes(), &[kind], &long(value)].concat()
        }
        let keys = [&b"S"[..], &long(b"k")].concat();
        let death = [
            field("queue", b'S', b"origin"),
            field("exchange", b'S', b"direct"),
            field("routing-keys", b'A', &keys),
        ];
        let deaths = [&b"F"[..], &long(&death.concat())].concat();
        long(&field("x-death", b'A', &deaths))
    }
    /// The arguments of a close: code, text, and no method to blame.
    fn close(code: u16, text: &str) -> Vec<u8> {
        let mut out = code.to_be_bytes().to_vec();
        out.push(u8::try_from(text.len()).unwrap());
        out.extend(text.as_bytes());
        out.extend([0; 4]);
        out
    }
    async fn serve(mut s: tokio::net::TcpStream, log: Amqpd) -> std::io::Result<()> {
        let mut header = [0; 8];
        s.read_exact(&mut header).await?;
        let start = [
            &[0, 9, 0, 0, 0, 0][..],
            &[0, 0, 0, 5],
            b"PLAIN",
            &[0, 0, 0, 5],
            b"en_US",
        ];
        s.write_all(&method(0, 10, 10, &start.concat())).await?;
        let mut key = String::new();
        let mut tag = 0;
        let mut published = 0u64;
        let mut stuck = None;
        let mut flaky = false;
        loop {
            let mut head = [0; 7];
            tokio::select! {
                read = s.read_exact(&mut head) => read?,
                () = log.cut.notified() => return Ok(()),
            };
            let size = u32::from_be_bytes(head[3..7].try_into().unwrap()) as usize;
            let mut frame = vec![0; size + 1];
            s.read_exact(&mut frame).await?;
            let channel = u16::from_be_bytes([head[1], head[2]]);
            if let (1, [0, 60, 0, id @ (80 | 120)]) = (head[0], &frame[..4.min(size)]) {
                let tag = u64::from_be_bytes(frame[4..12].try_into().unwrap());
                let ack = *id == 80;
                log.did(format!("{} {tag}", if ack { "ack" } else { "nack" }));
                if ack && flaky {
                    return Ok(());
                }
            }
            if stuck == Some(channel) {
                continue;
            }
            let answer = match (head[0], &frame[..4.min(size)]) {
                // Queue.Declare: Declare-Ok with the queue's name, 3 messages and no consumer.
                (1, [0, 50, 0, 10]) => {
                    let name = &frame[6..7 + usize::from(frame[6])];
                    if &name[1..] == b"jobs" {
                        stuck = Some(channel);
                        continue;
                    }
                    flaky = &name[1..] == b"flaky";
                    let counts = [0, 0, 0, 3, 0, 0, 0, 0];
                    method(channel, 50, 11, &[name, &counts].concat())
                }
                (1, [0, 60, 0, 70]) if frame[7..].starts_with(b"locked") => method(
                    channel,
                    20,
                    40,
                    &close(405, "RESOURCE_LOCKED - one consumer"),
                ),
                (1, [0, 60, 0, 70]) => {
                    tag += 1;
                    log.did(format!("get {tag}"));
                    let headers = match &frame[7..7 + usize::from(frame[6])] {
                        b"slow" => {
                            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
                            Vec::new()
                        }
                        b"died" => died(),
                        _ => Vec::new(),
                    };
                    got(channel, tag, &headers)
                }
                // Start-Ok: Tune. Open, Channel.Open, Confirm.Select and Channel.Close: their Ok.
                (1, [0, 10, 0, 11]) => method(0, 10, 30, &[0, 0, 0, 2, 0, 0, 0, 0]),
                (1, [0, 10, 0, 40]) => method(0, 10, 41, &[0]),
                (1, [0, 20, 0, 10]) => {
                    published = 0;
                    method(channel, 20, 11, &[0; 4])
                }
                (1, [0, 85, 0, 10]) => method(channel, 85, 11, &[]),
                (1, [0, 20, 0, 40]) => method(channel, 20, 41, &[]),
                (1, [0, 60, 0, 40]) => {
                    let exchange = usize::from(frame[6]);
                    let at = 8 + exchange;
                    let length = usize::from(frame[7 + exchange]);
                    key = String::from_utf8(frame[at..at + length].to_vec()).unwrap();
                    published += 1;
                    log.did(format!("publish {key}"));
                    continue;
                }
                // The body: the message is all here.
                (3, _) => match key.as_str() {
                    "forced" => {
                        method(0, 10, 50, &close(320, "CONNECTION_FORCED - closed by hand"))
                    }
                    "internal" => method(0, 10, 50, &close(541, "INTERNAL_ERROR")),
                    "missing" => method(channel, 20, 40, &close(404, "NOT_FOUND - no exchange")),
                    "dropped" => return Ok(()),
                    "mute" => continue,
                    "nacked" => method(
                        channel,
                        60,
                        120,
                        &[&published.to_be_bytes()[..], &[0]].concat(),
                    ),
                    // Basic.Return, then the confirm.
                    "unrouted" => {
                        let why = [&[1, 56, 8][..], b"NO_ROUTE", &[0, 0]].concat();
                        let header = [&[0, 60, 0, 0][..], &1u64.to_be_bytes(), &[0, 0]].concat();
                        [
                            method(channel, 60, 50, &why),
                            frame_of(2, channel, &header),
                            frame_of(3, channel, b"x"),
                            method(
                                channel,
                                60,
                                80,
                                &[&published.to_be_bytes()[..], &[0]].concat(),
                            ),
                        ]
                        .concat()
                    }
                    key => {
                        if key == "cut" {
                            // The connection that holds the message is gone before the confirm.
                            log.cut.notify_waiters();
                            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
                        }
                        log.did("confirm".into());
                        method(
                            channel,
                            60,
                            80,
                            &[&published.to_be_bytes()[..], &[0]].concat(),
                        )
                    }
                },
                _ => continue,
            };
            s.write_all(&answer).await?;
        }
    }
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let amqpd = Amqpd::default();
    let log = amqpd.clone();
    tokio::spawn(async move {
        while let Ok((s, _)) = listener.accept().await {
            tokio::spawn(serve(s, log.clone()));
        }
    });
    (addr, amqpd)
}

/// Keeping the order is worth less than giving back: when the queue does not say what it has, all
/// goes back at once, well before the time for giving back is over.
#[tokio::test]
async fn a_queue_that_does_not_answer_gets_its_messages_back_all_the_same() {
    let (_, addr) = start_broker(None).await;
    let (amqp, nacks) = start_amqp().await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut p = profile(&format!("http://{addr}/broker"), PASSWORD);
    p["amqp"]["addresses"] = json!([amqp.to_string()]);
    tab.call(1, "rabbitmq.connect", json!({ "profile": p }))
        .await;
    let connected = tab.result(1).await;
    let look = json!({ "connId": connected["connId"], "streamId": "a", "vhost": "shop",
        "queue": "jobs", "count": 30 });
    tab.call(2, "rabbitmq.messages.get", look).await;
    let until = tokio::time::Instant::now() + std::time::Duration::from_secs(8);
    while nacks.nacks().is_empty() {
        assert!(tokio::time::Instant::now() < until, "nothing went back");
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    // Tag 0 is every message.
    assert_eq!(nacks.nacks(), ["nack 0"]);
}

/// Once the message left, only a refusal of the channel's says that it did not arrive. A lost
/// connection, whoever closed it, is "not confirmed", and the HTTP API does not send it again.
#[tokio::test]
async fn a_connection_lost_after_a_publish_is_not_confirmed() {
    let (broker, addr) = start_broker(None).await;
    let (amqp, _) = start_amqp().await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut p = profile(&format!("http://{addr}/broker"), PASSWORD);
    p["amqp"]["addresses"] = json!([amqp.to_string()]);
    tab.call(1, "rabbitmq.connect", json!({ "profile": p }))
        .await;
    let connected = tab.result(1).await;
    assert_eq!(connected["amqp"], json!({ "state": "ok" }));
    let publish = |key: &str| {
        json!({ "connId": connected["connId"], "vhost": "shop", "exchange": "x",
            "routingKey": key, "payload": { "codec": "utf8", "text": "hello" } })
    };
    for (id, key, outcome, says) in [
        (2, "fine", "confirmed", ""),
        (3, "forced", "notConfirmed", "CONNECTION_FORCED"),
        (4, "internal", "notConfirmed", "INTERNAL_ERROR"),
        (5, "dropped", "notConfirmed", "AMQP connection broke"),
        (6, "fine", "confirmed", ""),
    ] {
        tab.call(id, "rabbitmq.messages.publish", publish(key))
            .await;
        let out = tab.result(id).await;
        assert_eq!(
            (&out["outcome"], &out["way"]),
            (&json!(outcome), &json!("amqp")),
            "{key}: {out}"
        );
        let reason = out["reason"].as_str().unwrap_or_default();
        assert!(reason.contains(says), "{key}: {reason}");
    }
    tab.call(7, "rabbitmq.messages.publish", publish("missing"))
        .await;
    let error = tab.error(7, Code::NotFound).await;
    assert!(error.message.contains("NOT_FOUND"), "{error:?}");

    // The outcome is told before the call's own time is over.
    let input = publish("mute");
    tab.call_for(8, "rabbitmq.messages.publish", input, 9000)
        .await;
    let out = tab.result(8).await;
    assert_eq!(out["outcome"], "notConfirmed", "{out}");
    assert!(broker.posted("/publish").is_empty(), "it was sent again");
}

/// Looking takes messages, so a viewer may not (DOC-36 §8); the refusal is in the audit log.
#[tokio::test]
async fn a_viewer_reads_the_lists_and_not_the_messages() {
    let (broker, addr) = start_broker(None).await;
    let server = start_with_durable_audit(StartOptions::default()).await;
    server
        .server
        .policy()
        .update(|p| p.default_role = Some("viewer".into()));
    let admin = server.server.store().account_by_username("admin");
    let admin = admin.unwrap().unwrap().principal_id();
    let admin = server.browser_as(&admin, &[]).await;
    let mut tab = server.tab(&admin).await;
    tab.call(
        1,
        "profiles.create",
        json!({ "tool": "rabbitmq", "name": "Team", "owner": { "kind": "shared" },
            "secrets": { "password": PASSWORD },
            "fields": { "managementUrl": format!("http://{addr}/broker"), "username": "app" } }),
    )
    .await;
    let team = tab.result(1).await["id"].clone();
    let viewer = server.browser_as("human:oidc:vera", &[]).await;
    let mut tab = server.tab(&viewer).await;
    tab.call(1, "rabbitmq.connect", json!({ "profileId": team }))
        .await;
    let conn = tab.result(1).await["connId"].clone();
    tab.call(2, "rabbitmq.queues.list", json!({ "connId": conn }))
        .await;
    tab.result(2).await;
    let look = json!({ "connId": conn, "streamId": "s", "vhost": "shop", "queue": "jobs" });
    let publish = json!({ "connId": conn, "vhost": "shop", "exchange": "", "routingKey": "jobs",
        "payload": { "codec": "utf8", "text": "x" } });
    for (id, procedure, input) in [
        (3, "rabbitmq.messages.get", look),
        (4, "rabbitmq.messages.publish", publish),
    ] {
        tab.call(id, procedure, input).await;
        let error = tab.error(id, Code::PermissionDenied).await;
        assert_eq!(error.details.unwrap()["perm"], "rabbitmq.write");
    }
    assert!(broker.posted("").is_empty());
    tab.disconnect().await;
    let data = server._dir.path().to_path_buf();
    server.server.shutdown().await.unwrap();
    let audit: String = std::fs::read_dir(data.join("audit"))
        .unwrap()
        .map(|f| String::from_utf8_lossy(&std::fs::read(f.unwrap().path()).unwrap()).into_owned())
        .collect();
    for procedure in ["rabbitmq.messages.get", "rabbitmq.messages.publish"] {
        let refused = audit
            .lines()
            .any(|l| l.contains(procedure) && l.contains("Deny"));
        assert!(refused, "{procedure} is not refused in the log");
    }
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
    // A server that takes the login and repeats it whatever it is asked.
    id += 1;
    let url = format!("http://{addr}/leaky");
    let input = json!({ "profile": profile(&url, PASSWORD) });
    tab.call(id, "rabbitmq.connect", input).await;
    let connected = tab.result(id).await;
    places.push(connected.to_string());
    let queue = json!({ "vhost": "shop", "name": "jobs" });
    let look = json!({ "vhost": "shop", "queue": "jobs", "streamId": "s" });
    let publish = json!({ "vhost": "shop", "exchange": "", "routingKey": "jobs",
        "payload": { "codec": "utf8", "text": "x" } });
    let binding = json!({ "vhost": "shop", "source": "dead", "destination": "failed",
        "destinationType": "queue", "routingKey": "a.*" });
    let calls = [
        (
            "rabbitmq.queues.create",
            json!({ "vhost": "shop", "name": "q", "type": "classic" }),
        ),
        (
            "rabbitmq.exchanges.create",
            json!({ "vhost": "shop", "name": "x", "type": "fanout" }),
        ),
        ("rabbitmq.bindings.create", binding.clone()),
        ("rabbitmq.queues.delete", queue.clone()),
        ("rabbitmq.queues.purge", queue.clone()),
        ("rabbitmq.exchanges.delete", queue.clone()),
        ("rabbitmq.bindings.delete", binding),
        ("rabbitmq.queues.list", json!({})),
        ("rabbitmq.queues.get", queue.clone()),
        ("rabbitmq.exchanges.list", json!({})),
        ("rabbitmq.exchanges.get", queue),
        ("rabbitmq.bindings.list", json!({})),
        ("rabbitmq.deadLetters.queues", json!({})),
        ("rabbitmq.messages.get", look),
        ("rabbitmq.messages.publish", publish),
    ];
    for (procedure, mut input) in calls {
        id += 1;
        input["connId"] = connected["connId"].clone();
        tab.call_answered(id, procedure, input).await;
        let frame = tab.frame(id).await;
        assert_eq!(frame.kind, Kind::Error, "{procedure}");
        let text = String::from_utf8_lossy(&frame.payload).into_owned();
        assert!(text.contains("400 Bad Request"), "{procedure}: {text}");
        places.push(text);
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
    for procedure in [
        "rabbitmq.connect",
        "rabbitmq.messages.get",
        "rabbitmq.messages.publish",
    ] {
        assert!(audit.iter().any(|a| a.contains(procedure)), "{procedure}");
    }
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
