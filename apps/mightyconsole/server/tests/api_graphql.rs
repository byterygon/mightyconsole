//! GraphQL (DOC-41 §1 questions 1 and 3, §5.2, §5.3, §12.1; TSK-424): who may send which
//! operation, and where; subscriptions over a WebSocket and over events; the same line, TLS and
//! policy as any send.

use ambidex::Code;
use futures_util::{SinkExt as _, StreamExt as _};
use mightyconsole_server::core::live::Limits;
use mightyconsole_server::store::api_specs::{Attempt, SpecRow};
use serde_json::{Value, json};
use tokio::io::AsyncReadExt as _;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message as Frame;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};

use crate::api_live::*;
use crate::support::*;

const PROTOCOL: &str = "graphql-transport-ws";

/// A request with the GraphQL parts `graphql`, to `path`.
fn sends(conn: &Value, method: &str, path: &str, graphql: Value) -> Value {
    let mut body = json!({ "query": "", "variables": "" });
    for (k, v) in graphql.as_object().unwrap() {
        body[k] = v.clone();
    }
    let body = json!({ "mediaType": "application/json", "text": "", "form": [], "graphql": body });
    asks(conn, method, json!({ "path": path, "body": body }))
}

pub fn query(conn: &Value, document: &str) -> Value {
    sends(conn, "POST", "/ignored", json!({ "query": document }))
}

/// Says that the API at `id` was asked for its schema just now, so opening it asks nothing.
pub fn asked_lately(b: &Bench, id: &Value) {
    let attempt = Attempt {
        at: security_types::unix_now_ms(),
        by: "test".into(),
        outcome: "unchanged".into(),
        error: None,
    };
    let row = SpecRow {
        last_attempt: Some(attempt),
        ..SpecRow::default()
    };
    let store = b.t.server.store();
    store
        .put_api_schema(id.as_str().unwrap(), "graphql", &row)
        .unwrap();
}

/// An introspection of a schema with the one field `a` in its queries.
pub fn schema_of(fields: &str) -> String {
    let int = r#"{"kind":"SCALAR","name":"Int"}"#;
    let fields: Vec<String> = fields
        .split(' ')
        .map(|f| format!(r#"{{"name":"{f}","args":[],"type":{int}}}"#))
        .collect();
    let body = format!(
        r#"{{"data":{{"__schema":{{"queryType":{{"name":"Query"}},"directives":[],"types":[{{"kind":"OBJECT","name":"Query","fields":[{}]}},{int}]}}}}}}"#,
        fields.join(",")
    );
    let head = "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length:";
    format!("{head} {}\r\n\r\n{body}", body.len())
}

/// Sets the addresses of the first environment, before anyone connects.
pub async fn set(b: &mut Bench, n: u32, addresses: Value) {
    let mut fields = b.api["fields"].clone();
    for (name, path) in addresses.as_object().unwrap() {
        let path = path.as_str().unwrap();
        fields["environments"][0][name] = match path.split_once("//") {
            Some((scheme, path)) => json!(format!("{scheme}//127.0.0.1:{}{path}", b.site.port)),
            None => json!(format!("http://127.0.0.1:{}{path}", b.site.port)),
        };
    }
    let update = json!({ "id": b.api["id"], "etag": b.api["etag"], "fields": fields.clone(),
        "secrets": { "environments.dev.schemes.bearerAuth.token": TOKEN } });
    b.admin.call(n, "profiles.update", update).await;
    b.api["etag"] = b.admin.result(n).await["profile"]["etag"].clone();
    b.api["fields"] = fields;
    asked_lately(b, &b.api["id"]);
}

async fn bench(addresses: Value) -> Bench {
    let mut b = Bench::start(limits()).await;
    set(&mut b, 900, addresses).await;
    b
}

/// The body of `asked`, by its length.
pub async fn body(asked: &mut Asked) -> Value {
    let length: usize = asked.header("content-length").unwrap().parse().unwrap();
    let mut body = asked
        .head
        .split_once("\r\n\r\n")
        .unwrap()
        .1
        .as_bytes()
        .to_vec();
    while body.len() < length {
        assert!(asked.io.read_buf(&mut body).await.unwrap() > 0);
    }
    serde_json::from_slice(&body).unwrap()
}

/// The entry of the send number `n` by `name`: it is written after the answer.
pub async fn recorded(b: &Bench, name: &str, n: usize) -> Value {
    until(name, || b.done(name).len() >= n).await;
    b.done(name)[n - 1].clone()
}

const DATA: &str = "HTTP/1.1 200 OK\r\ncontent-type: application/graphql-response+json\r\ncontent-length: 21\r\n\r\n{\"data\":{\"a\":\"text\"}}";

async fn refused(tab: &mut Tab, n: u32, what: &str) -> Value {
    let e = tab.error(n, Code::InvalidArgument).await;
    let details = e.details.unwrap_or_else(|| panic!("{what}"));
    serde_json::to_value(details).unwrap()
}

#[tokio::test]
async fn a_viewer_sends_queries_to_the_graphql_address_and_nothing_else() {
    let mut b = bench(json!({ "graphqlUrl": "/graphql" })).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;

    let mut input = sends(
        &conn,
        "POST",
        "/orders",
        json!({
            "query": "query Mine($id: Int) { order(id: $id) { id } } mutation Drop { drop }",
            "variables": "{\"id\": {{n}}, \"id\": 7}",
            "operationName": "Mine",
        }),
    );
    input["request"]["variables"] = json!({ "n": 1 });
    input["request"]["auth"] = json!({ "kind": "scheme", "scheme": "bearerAuth" });
    eve.call(10, "api.send.read", input).await;
    let mut api = b.site.next().await;
    // The address the editors set, not the request's own path.
    assert!(
        api.head.starts_with("POST /graphql HTTP/1.1\r\n"),
        "{}",
        api.head
    );
    assert_eq!(api.header("content-type"), Some("application/json"));
    assert_eq!(
        api.header("accept"),
        Some("application/graphql-response+json, application/json;q=0.9")
    );
    assert_eq!(
        api.header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );
    let sent = body(&mut api).await;
    assert_eq!(sent["variables"], json!({ "id": 7 }));
    assert_eq!(sent["operationName"], "Mine");
    api.say(DATA).await;
    let out = eve.result(10).await;
    assert_eq!(out["status"], 200, "{out}");
    let entry = recorded(&b, "api.send.read", 1).await;
    assert_eq!(entry["protocol"], "graphql", "{entry}");
    assert_eq!(
        (&entry["operation"], &entry["operation_name"]),
        (&json!("query"), &json!("Mine"))
    );
    assert!(!entry.to_string().contains("order("), "{entry}");

    // As a GET too: the document is in the query, whatever the person put there.
    let mut input = sends(&conn, "GET", "/x", json!({ "query": "{ a }" }));
    input["request"]["params"] =
        json!([{ "in": "query", "name": "query", "value": "mutation { b }", "sendAnyway": true }]);
    eve.call(11, "api.send.read", input).await;
    let mut api = b.site.next().await;
    assert!(
        api.head
            .starts_with("GET /graphql?query=%7B+a+%7D HTTP/1.1"),
        "{}",
        api.head
    );
    api.say(DATA).await;
    eve.result(11).await;

    let two = "query A { a } mutation B { b }";
    let doc = |document: &str| query(&conn, document);
    let with = |more: Value| {
        let mut input = doc("{ a }");
        for (k, v) in more.as_object().unwrap() {
            input["request"][k] = v.clone();
        }
        input
    };
    let mut from_variable = doc("{{what}} { a }");
    from_variable["request"]["variables"] = json!({ "what": "mutation" });
    let mut into_text = doc("{ a(b: \"{{what}}\") { c } }");
    into_text["request"]["variables"] = json!({ "what": "\") } mutation X { b(c: \"" });
    let raw = |text: &str| json!({ "mediaType": "application/json", "text": text, "form": [] });
    let param =
        |name: &str| json!([{ "in": "query", "name": name, "value": "1", "sendAnyway": true }]);
    let header = |name: &str| json!([{ "name": name, "value": "x" }]);
    let own = |code: &str| json!({ "scripts": { "on": true, "before": code, "after": "" } });
    let cases = [
        ("a mutation", doc("mutation { a }")),
        ("a mutation from a variable", from_variable),
        ("a variable that leaves its string", into_text),
        (
            "a mutation picked",
            sends(
                &conn,
                "POST",
                "/x",
                json!({ "query": two, "operationName": "B" }),
            ),
        ),
        ("none picked", doc(two)),
        (
            "one that is not there",
            sends(
                &conn,
                "POST",
                "/x",
                json!({ "query": two, "operationName": "C" }),
            ),
        ),
        (
            "a mutation for a server from before block strings",
            sends(
                &conn,
                "POST",
                "/x",
                json!({ "query": r##"query A{f(x:[""" "])} mutation Q{drop} query B{f(x:["""])} query Q{a(x:["])} #"])}"##, "operationName": "Q" }),
            ),
        ),
        ("no document", doc("")),
        ("one that is not read", doc("{ a ")),
        ("a deep one", doc(&"{a".repeat(5_000))),
        (
            "a batch",
            with(json!({ "body": raw("[{\"query\":\"{ a }\"}]") })),
        ),
        (
            "a body as text",
            with(json!({ "body": raw("{\"query\":\"{ a }\"}") })),
        ),
        ("another parameter", with(json!({ "params": param("x") }))),
        (
            "a query beside the body",
            with(json!({ "params": param("query") })),
        ),
        (
            "another method inside",
            with(json!({ "headers": header("X-HTTP-Method-Override") })),
        ),
        (
            "another path inside",
            with(json!({ "headers": header("X-Original-URL") })),
        ),
        (
            "a body it is not",
            with(json!({ "headers": header("Content-Encoding") })),
        ),
        (
            "no content type",
            with(json!({ "settings": { "leaveOut": ["Content-Type"] } })),
        ),
        (
            "PUT",
            sends(&conn, "PUT", "/graphql", json!({ "query": "{ a }" })),
        ),
        (
            "a GET of a mutation",
            sends(&conn, "GET", "/x", json!({ "query": "mutation { a }" })),
        ),
        ("a GET that names another document", {
            let mut input = sends(&conn, "GET", "/x", json!({ "query": "{ a }" }));
            input["request"]["params"] = param("extensions");
            input
        }),
        ("a GET with another path inside", {
            let mut input = sends(&conn, "GET", "/x", json!({ "query": "{ a }" }));
            input["request"]["headers"] = header("X-Original-URL");
            input
        }),
        (
            "a HEAD",
            sends(&conn, "HEAD", "/x", json!({ "query": "{ a }" })),
        ),
    ];
    for (n, (what, input)) in (20..).zip(cases) {
        eve.call(n, "api.send.read", input).await;
        let details = refused(&mut eve, n, what).await;
        let field = details["field"].as_str().unwrap();
        // What only the request around the document makes a write has a sign of its own: a person who
        // may write sends it again as one.
        let around = [
            "another parameter",
            "a query beside the body",
            "another method inside",
            "another path inside",
            "a body it is not",
            "no content type",
        ];
        match around.contains(&what) {
            true => assert_eq!(field, "request.needsWrite", "{what}"),
            false => assert!(
                field == "request.method" || field == "request.body.graphql.query",
                "{what}: {details}"
            ),
        }
        // A GET has no other procedure: the person is told what to change.
        if what.starts_with("a GET") && field == "request.body.graphql.query" {
            let message = details["message"].as_str().unwrap();
            assert!(message.contains("remove it"), "{what}: {message}");
            assert!(!message.contains("api.write"), "{what}: {message}");
        }
    }
    // The same by a script of the viewer's own.
    for (n, (what, code)) in (60..).zip([
        (
            "a document",
            "pm.request.body.graphql.query = 'mutation { a }';",
        ),
        (
            "a picked operation",
            "pm.request.body.graphql.operationName = 'B';",
        ),
        (
            "a raw body",
            "pm.request.body.update({ mode: 'raw', raw: '{\"query\":\"mutation { a }\"}' });",
        ),
        (
            "another path",
            "pm.request.url = 'http://127.0.0.1:PORT/orders';",
        ),
        ("another method", "pm.request.method = 'DELETE';"),
        (
            "a header",
            "pm.request.headers.add({ key: 'x_http_method_override', value: 'PUT' });",
        ),
    ]) {
        let code = code.replace("PORT", &b.site.port.to_string());
        let mut input = with(own(&code));
        input["request"]["body"]["graphql"]["query"] = json!("query A { a } mutation B { b }");
        input["request"]["body"]["graphql"]["operationName"] = json!("A");
        eve.call(n, "api.send.read", input).await;
        // A script's fault is an answer of its own: what counts is that nothing was sent.
        match eve.frame(n).await.kind {
            ambidex::frame::Kind::Error | ambidex::frame::Kind::Result => {}
            other => panic!("{what}: {other:?}"),
        }
    }
    // A method of the viewer's own puts its key where a document would be read.
    let scheme = json!({ "type": "apiKey", "name": "own", "in": "query", "key": "query" });
    let save = json!({ "connId": conn, "scheme": scheme });
    eve.call(70, "api.schemes.mine.save", save).await;
    eve.result(70).await;
    let secret = json!({ "connId": conn, "field": "environments.dev.mySchemes.own.value",
        "value": "mutation { a }" });
    eve.call(71, "api.mine.secrets.set", secret).await;
    eve.result(71).await;
    let input = with(json!({ "auth": { "kind": "scheme", "scheme": "own" } }));
    eve.call(72, "api.send.read", input).await;
    refused(&mut eve, 72, "a method of my own").await;
    // A secret in the document or its operation's name is in no error.
    let secret = json!({ "connId": conn, "field": "environments.dev.variables.key",
        "value": "S3cretName" });
    eve.call(74, "api.mine.secrets.set", secret).await;
    eve.result(74).await;
    let picked = json!({ "query": "{ a }", "operationName": "{{key}}" });
    let input = sends(&conn, "POST", "/x", picked);
    eve.call(75, "api.send.read", input).await;
    let details = refused(&mut eve, 75, "a secret name").await.to_string();
    assert!(!details.contains("S3cret"), "{details}");
    // The procedure for writes is closed to a viewer.
    eve.call(73, "api.send.write", doc("mutation { a }")).await;
    eve.error(73, Code::PermissionDenied).await;
    b.site.quiet().await;
    // Nor in the audit.
    let sent = b.done("api.send.read").len();
    eve.call(76, "api.send.read", query(&conn, "query {{key}} { a }"))
        .await;
    b.site.next().await.say(DATA).await;
    eve.result(76).await;
    let entry = recorded(&b, "api.send.read", sent + 1).await;
    assert_eq!(entry["operation_name"], "•••", "{entry}");
    assert!(!entry.to_string().contains("S3cret"), "{entry}");
}

#[tokio::test]
async fn a_script_of_a_viewer_may_change_a_query_into_a_query() {
    let mut b = bench(json!({ "graphqlUrl": "/graphql" })).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let mut input = query(&conn, "{ a }");
    input["request"]["scripts"] = json!({ "on": true, "after": "",
        "before": "pm.request.body.graphql.query = '{ b }';" });
    eve.call(10, "api.send.read", input).await;
    let mut api = b.site.next().await;
    assert_eq!(body(&mut api).await, json!({ "query": "{ b }" }));
    api.say(DATA).await;
    assert_eq!(eve.result(10).await["status"], 200);
}

#[tokio::test]
async fn without_a_set_address_or_for_a_mutation_it_takes_the_permission_to_write() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    eve.call(10, "api.send.read", query(&conn, "{ a }")).await;
    let details = refused(&mut eve, 10, "no address").await;
    assert!(
        details["message"]
            .as_str()
            .unwrap()
            .contains("no GraphQL address")
    );
    let subscribes = query(&conn, "subscription { a }");
    eve.call(11, "api.send.read", subscribes.clone()).await;
    refused(&mut eve, 11, "no address").await;
    b.site.quiet().await;

    // An operator's goes to the request's own path, as before there were addresses.
    let (mut op, conn) = b.person(3, "op", "operator").await;
    op.call(10, "api.send.write", query(&conn, "{ a }")).await;
    let mut api = b.site.next().await;
    assert!(api.head.starts_with("POST /ignored "), "{}", api.head);
    api.say(DATA).await;
    op.result(10).await;

    // A mutation asks once in a protected environment; a GET of one is refused to everyone.
    let mut mutation = query(&conn, "mutation Pay { pay }");
    mutation["environment"] = json!("prod");
    op.call(11, "api.send.write", mutation.clone()).await;
    assert_eq!(
        refused(&mut op, 11, "protected").await["field"],
        "protectedConfirmed"
    );
    mutation["protectedConfirmed"] = json!(true);
    op.call(12, "api.send.write", mutation).await;
    let mut api = b.site.next().await;
    api.say(DATA).await;
    op.result(12).await;
    let entry = recorded(&b, "api.send.write", 3).await;
    assert_eq!(
        (&entry["operation"], &entry["operation_name"]),
        (&json!("mutation"), &json!("Pay")),
        "{entry}"
    );
    // What cannot be read is a write, said as such.
    op.call(13, "api.send.write", query(&conn, "{ a ")).await;
    let mut api = b.site.next().await;
    api.say(DATA).await;
    op.result(13).await;
    assert_eq!(
        recorded(&b, "api.send.write", 4).await["operation"],
        "unknown"
    );

    // A redirect is not followed, whatever the settings say.
    let mut input = query(&conn, "{ a }");
    input["request"]["settings"] = json!({ "followRedirects": true });
    op.call(14, "api.send.write", input).await;
    let mut api = b.site.next().await;
    api.say("HTTP/1.1 307 Temporary Redirect\r\nlocation: /orders\r\ncontent-length: 0\r\n\r\n")
        .await;
    assert_eq!(op.result(14).await["status"], 307);
    b.site.quiet().await;
}

#[tokio::test]
async fn a_read_that_is_a_write_is_refused_before_its_login_and_goes_once_as_a_write() {
    let mut b = Bench::start(limits()).await;
    let token = format!("http://127.0.0.1:{}/token", b.site.port);
    b.api["fields"]["extraSchemes"] = json!([{ "type": "oauth2ClientCredentials", "name": "cc",
        "tokenUrl": token, "clientId": "app" }]);
    set(&mut b, 900, json!({ "graphqlUrl": "/graphql" })).await;
    let (mut op, conn) = b.person(3, "op", "operator").await;
    let mut input = query(&conn, "{ a }");
    input["request"]["params"] =
        json!([{ "in": "query", "name": "tenant", "value": "1", "sendAnyway": true }]);
    input["request"]["auth"] = json!({ "kind": "scheme", "scheme": "cc" });
    op.call(10, "api.send.read", input.clone()).await;
    let details = refused(&mut op, 10, "a parameter").await;
    assert_eq!(details["field"], "request.needsWrite", "{details}");
    // Not even the login's request went.
    b.site.quiet().await;

    input["request"]["auth"] = json!({ "kind": "none" });
    op.call(11, "api.send.write", input).await;
    let mut api = b.site.next().await;
    assert!(
        api.head.starts_with("POST /graphql?tenant=1 "),
        "{}",
        api.head
    );
    api.say(DATA).await;
    op.result(11).await;
    b.site.quiet().await;
    // What was refused is no send of history's.
    op.call(12, "api.history.list", json!({ "connId": conn }))
        .await;
    let went = op.result(12).await;
    assert_eq!(went["entries"].as_array().unwrap().len(), 1, "{went}");
}

#[tokio::test]
async fn a_saved_body_of_before_is_graphql_when_it_is_saved() {
    let mut b = bench(json!({ "graphqlUrl": "/graphql" })).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let request = query(&conn, "{ a }")["request"].clone();
    let save = json!({ "connId": conn, "request": request });
    eve.call(10, "api.requests.save", save).await;
    let saved = eve.result(10).await;
    let item = saved.get("item").unwrap_or(&saved);
    assert_eq!(item["protocol"], "graphql", "{saved}");
    eve.call(11, "api.requests.list", json!({ "connId": conn }))
        .await;
    let list = eve.result(11).await;
    assert_eq!(list["items"][0]["protocol"], "graphql", "{list}");
}

// Subscriptions ----------------------------------------------------------------------------------

/// Agrees to the WebSocket that `asked` asks for.
async fn accept(mut asked: Asked, protocol: Option<&str>) -> WebSocketStream<Box<dyn Io>> {
    assert_eq!(asked.header("sec-websocket-protocol"), Some(PROTOCOL));
    assert_eq!(asked.header("upgrade"), Some("websocket"));
    let key = derive_accept_key(asked.header("sec-websocket-key").unwrap().as_bytes());
    let protocol = protocol.map_or(String::new(), |p| {
        format!("sec-websocket-protocol: {p}\r\n")
    });
    asked
        .say(&format!(
            "HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\
             sec-websocket-accept: {key}\r\n{protocol}\r\n"
        ))
        .await;
    WebSocketStream::from_raw_socket(asked.io, Role::Server, None).await
}

type Ws = WebSocketStream<Box<dyn Io>>;

async fn heard(ws: &mut Ws) -> Value {
    let next = tokio::time::timeout(WAIT, ws.next());
    let frame = next.await.expect("a frame").unwrap().unwrap();
    serde_json::from_str(frame.to_text().unwrap()).unwrap()
}

async fn says(ws: &mut Ws, message: Value) {
    ws.send(Frame::text(message.to_string())).await.unwrap();
}

/// Accepts the hello and gives it and the subscription.
async fn greeted(ws: &mut Ws) -> (Value, Value) {
    let hello = heard(ws).await;
    says(ws, json!({ "type": "connection_ack" })).await;
    (hello, heard(ws).await)
}

async fn gone(ws: &mut Ws) {
    let end = async { while let Some(Ok(_)) = ws.next().await {} };
    tokio::time::timeout(WAIT, end).await.expect("closed");
}

#[tokio::test]
async fn a_viewer_follows_a_subscription_over_a_websocket() {
    let addresses = json!({ "graphqlUrl": "/graphql", "subscriptionUrl": "ws:///live" });
    let mut b = bench(addresses).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let mut input = sends(
        &conn,
        "POST",
        "/x",
        json!({ "query": "subscription Ticks { tick }", "variables": "{\"a\": 1}",
            "initPayload": "{\"token\": \"{{key}}\"}" }),
    );
    input["request"]["auth"] = json!({ "kind": "scheme", "scheme": "bearerAuth" });
    input["request"]["headers"] = json!([{ "name": "Sec-WebSocket-Protocol", "value": "graphql-ws" },
        { "name": "X-Tenant", "value": "a" }]);
    let secret = "init-secret-1";
    let mine =
        json!({ "connId": conn, "field": "environments.dev.variables.key", "value": secret });
    eve.call(9, "api.mine.secrets.set", mine).await;
    eve.result(9).await;
    eve.call(10, "api.send.read", input.clone()).await;
    let asked = b.site.next().await;
    assert!(
        asked.head.starts_with("GET /live HTTP/1.1\r\n"),
        "{}",
        asked.head
    );
    assert_eq!(
        asked.header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );
    assert_eq!(asked.header("x-tenant"), Some("a"));
    assert_eq!(asked.header("content-type"), None);
    let mut ws = accept(asked, Some(PROTOCOL)).await;
    let (hello, subscribe) = greeted(&mut ws).await;
    assert_eq!(
        hello,
        json!({ "type": "connection_init", "payload": { "token": secret } })
    );
    assert_eq!(
        subscribe,
        json!({ "type": "subscribe", "id": "1", "payload":
            { "query": "subscription Ticks { tick }", "variables": { "a": 1 } } })
    );
    let out = eve.result(10).await;
    assert_eq!(out["live"]["protocol"], "graphqlTransportWs", "{out}");
    assert_eq!(
        (&out["live"]["write"], &out["status"]),
        (&json!(false), &json!(101))
    );
    assert!(out["url"].as_str().unwrap().starts_with("ws://"), "{out}");
    let live = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, live)).await;
    says(&mut ws, json!({ "type": "ping" })).await;
    assert_eq!(heard(&mut ws).await, json!({ "type": "pong" }));
    let next =
        json!({ "type": "next", "id": "1", "payload": { "data": { "tick": [TOKEN, secret] } } });
    says(&mut ws, next).await;
    let line = lines.next(&mut eve).await;
    assert_eq!(
        (&line["kind"], &line["number"]),
        (&json!("next"), &json!(1)),
        "{line}"
    );
    let text = line["text"].as_str().unwrap();
    assert!(
        text.contains("•••") && !text.contains(TOKEN) && !text.contains(secret),
        "{text}"
    );
    // Nothing of the page's goes out on it.
    let message = json!({ "connId": conn, "liveId": live, "text": "{}" });
    eve.call(12, "api.live.message", message).await;
    eve.error(12, Code::PermissionDenied).await;
    says(&mut ws, json!({ "type": "complete", "id": "1" })).await;
    assert_eq!(lines.end(&mut eve).await["ended"], "ended");
    gone(&mut ws).await;
    let entry = recorded(&b, "api.send.read", 1).await;
    assert_eq!(entry["operation"], "subscription", "{entry}");
    assert_eq!(entry["protocol"], "graphqlTransportWs", "{entry}");
    let went = history(&mut eve, 100, &conn).await;
    assert_eq!(went["live"]["messagesIn"], 1, "{went}");
    b.all_closed().await;
}

#[tokio::test]
async fn an_api_that_refuses_a_subscription_says_why_without_what_it_was_sent() {
    let mut b = bench(json!({ "graphqlUrl": "/graphql" })).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let mut input = query(&conn, "subscription { a }");
    input["request"]["auth"] = json!({ "kind": "scheme", "scheme": "bearerAuth" });
    // Without an address of its own it goes where the queries do.
    for (n, protocol) in [(10, None), (11, Some("graphql-ws"))] {
        eve.call(n, "api.send.read", input.clone()).await;
        let asked = b.site.next().await;
        assert!(asked.head.starts_with("GET /graphql "), "{}", asked.head);
        let _ws = accept(asked, protocol).await;
        let frame = eve.frame(n).await;
        assert_eq!(frame.kind, ambidex::frame::Kind::Error);
        let said = String::from_utf8_lossy(&frame.payload).into_owned();
        let text = "/graphql does not accept graphql-transport-ws. The old protocol graphql-ws is not supported.";
        assert!(said.contains("ws://") && said.contains(text), "{said}");
    }
    eve.call(12, "api.send.read", input.clone()).await;
    let mut ws = accept(b.site.next().await, Some(PROTOCOL)).await;
    heard(&mut ws).await;
    let close = CloseFrame {
        code: CloseCode::from(4403),
        reason: format!("no {TOKEN}").into(),
    };
    ws.close(Some(close)).await.unwrap();
    let frame = eve.frame(12).await;
    let said = String::from_utf8_lossy(&frame.payload).into_owned();
    assert!(said.contains("4403") && !said.contains(TOKEN), "{said}");
    // One that answers as HTTP is shown as it is.
    eve.call(13, "api.send.read", input).await;
    let mut asked = b.site.next().await;
    asked
        .say("HTTP/1.1 401 Unauthorized\r\ncontent-length: 2\r\n\r\nno")
        .await;
    let out = eve.result(13).await;
    assert_eq!((&out["status"], &out["live"]), (&json!(401), &Value::Null));
    b.all_closed().await;
}

#[tokio::test]
async fn a_subscription_over_events_is_a_post_to_its_address() {
    let addresses = json!({ "graphqlUrl": "/graphql", "subscriptionUrl": "/events" });
    let mut b = bench(addresses).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let mut input = query(&conn, "subscription { a }");
    let named =
        json!([{ "in": "query", "name": "query", "value": "mutation{a}", "sendAnyway": true }]);
    input["request"]["params"] = named;
    eve.call(10, "api.send.read", input.clone()).await;
    let mut asked = b.site.next().await;
    assert!(
        asked.head.starts_with("POST /events HTTP/1.1\r\n"),
        "{}",
        asked.head
    );
    assert_eq!(asked.header("accept"), Some("text/event-stream"));
    assert_eq!(
        body(&mut asked).await,
        json!({ "query": "subscription { a }" })
    );
    asked.say(SSE).await;
    let out = eve.result(10).await;
    assert_eq!(
        (&out["live"]["protocol"], &out["live"]["write"]),
        (&json!("sse"), &json!(false))
    );
    let live = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, live)).await;
    asked
        .say("event: next\ndata: {\"data\":1}\n\nevent: complete\n\n")
        .await;
    let line = lines.next(&mut eve).await;
    assert_eq!(
        (&line["kind"], &line["text"]),
        (&json!("next"), &json!("{\"data\":1}"))
    );
    drop(asked);
    assert_eq!(lines.end(&mut eve).await["ended"], "ended");
    // Its address takes nothing but subscriptions, and what else is refused stays refused.
    input["request"]["params"] = json!([]);
    input["request"]["headers"] = json!([{ "name": "X-HTTP-Method", "value": "PUT" }]);
    eve.call(12, "api.send.read", input).await;
    refused(&mut eve, 12, "another method").await;
    b.site.quiet().await;
}

#[tokio::test]
async fn a_subscription_ends_with_the_access_and_runs_skip_it() {
    let mut b = bench(json!({ "graphqlUrl": "/graphql" })).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    eve.call(10, "api.send.read", query(&conn, "subscription { a }"))
        .await;
    let mut ws = accept(b.site.next().await, Some(PROTOCOL)).await;
    greeted(&mut ws).await;
    let live = eve.result(10).await["live"]["liveId"].clone();
    Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, &live)).await;
    let none = json!({ "userId": "human:oidc:eve", "assignments": [{ "role": "member" }] });
    b.admin.call(50, "admin.users.setRoles", none).await;
    b.admin.result(50).await;
    gone(&mut ws).await;
    b.all_closed().await;

    let (mut op, conn) = b.person(4, "op", "operator").await;
    let request = query(&conn, "subscription { a }")["request"].clone();
    let id = crate::api_runs::save(&mut op, 10, &conn, "Ticks", request, Value::Null).await;
    let input = crate::api_runs::input(&conn, &[&id], json!({ "stopOnFailure": true }));
    let run = crate::api_runs::start_run(&mut op, 11, "api.runs.startWrite", input).await;
    let page = crate::api_runs::ended(&mut op, 100, &conn, &run).await;
    assert_eq!(page["run"]["skipped"], 1, "{page}");
    assert_eq!(page["run"]["state"], "done");
    b.site.quiet().await;
}

#[tokio::test]
async fn a_silent_or_slow_api_is_given_up() {
    let mut b = Bench::start(Limits {
        idle: std::time::Duration::from_millis(400),
        ..limits()
    })
    .await;
    set(&mut b, 900, json!({ "graphqlUrl": "/graphql" })).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    // No connection_ack within the request's own time.
    let mut input = query(&conn, "subscription { a }");
    input["timeoutMs"] = json!(300);
    eve.call(10, "api.send.read", input.clone()).await;
    let mut ws = accept(b.site.next().await, Some(PROTOCOL)).await;
    assert_eq!(eve.frame(10).await.kind, ambidex::frame::Kind::Error);
    gone(&mut ws).await;
    // Pings do not count as messages.
    input["timeoutMs"] = json!(20_000);
    eve.call(11, "api.send.read", input).await;
    let mut ws = accept(b.site.next().await, Some(PROTOCOL)).await;
    greeted(&mut ws).await;
    let live = eve.result(11).await["live"]["liveId"].clone();
    let lines = Lines::open(&mut eve, 12, "api.live.openRead", at(&conn, &live)).await;
    let pings = async {
        loop {
            if ws.send(Frame::text("{\"type\":\"ping\"}")).await.is_err() {
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    };
    let ended = async {
        let end = lines.end(&mut eve).await;
        assert_eq!(end["ended"], "idle", "{end}");
    };
    tokio::select! { () = ended => {}, () = async { pings.await; std::future::pending::<()>().await } => {} }
}

#[tokio::test]
async fn graphql_goes_through_the_line_with_the_apis_ca_and_my_certificate() {
    use crate::tree::{direct, forwarding_proxy, from_host, from_proxy, proxy};
    let mut b = Bench::start(limits()).await;
    let company = crate::api_certificates::Company::new();
    // It takes no connection without a certificate of the company's.
    let mut site = Site::start(Some(company.acceptor("localhost"))).await;
    let (cert, key) = company.signs("client");
    let through = forwarding_proxy().await;
    let through = proxy(&mut b.admin, 100, "corp", through, direct()).await;
    let sshd = crate::docker::lab().await;
    let host = crate::docker::team_host(&sshd, "jump", json!({ "kind": "personal" }));
    b.admin.call(110, "sshHosts.create", host).await;
    let host = b.admin.result(110).await["id"].clone();
    let addresses = |port: u16| {
        json!({ "id": "dev", "name": "dev", "baseUrl": "http://127.0.0.1:1",
        "graphqlUrl": format!("https://localhost:{port}/graphql"),
        "subscriptionUrl": format!("wss://localhost:{port}/live") })
    };
    for (n, line) in [(200, from_proxy(&through)), (300, from_host(&host))] {
        let tls = json!({ "hosts": [{ "host": "localhost", "caPem": company.ca, "clientCertPem": cert }] });
        let profile = json!({ "tool": "api", "name": format!("tls {n}"), "owner": { "kind": "personal" },
            "line": line, "secrets": { "tls.hosts.localhost.clientKeyPem": key },
            "fields": { "tls": tls, "onServerHost": true, "environments": [addresses(site.port)] } });
        b.admin.call(n, "profiles.create", profile).await;
        let id = b.admin.result(n).await["id"].clone();
        asked_lately(&b, &id);
        b.admin
            .call(n + 1, "api.connect", json!({ "profileId": id }))
            .await;
        let conn = b.admin.result(n + 1).await["connId"].clone();
        b.admin
            .call(n + 2, "api.send.read", query(&conn, "{ a }"))
            .await;
        let mut api = site.next().await;
        assert!(api.head.starts_with("POST /graphql "));
        api.say(DATA).await;
        let out = b.admin.result(n + 2).await;
        assert_eq!(out["timeline"]["hops"].as_array().unwrap().len(), 1);
        assert!(out["timeline"]["tls"].is_object(), "{out}");

        b.admin
            .call(n + 3, "api.send.read", query(&conn, "subscription { a }"))
            .await;
        let asked = site.next().await;
        assert!(asked.head.starts_with("GET /live "));
        let mut ws = accept(asked, Some(PROTOCOL)).await;
        greeted(&mut ws).await;
        let out = b.admin.result(n + 3).await;
        assert_eq!(out["timeline"]["hops"].as_array().unwrap().len(), 1);
        assert!(out["timeline"]["tls"].is_object(), "{out}");
        let live = &out["live"]["liveId"];
        let mut lines =
            Lines::open(&mut b.admin, n + 4, "api.live.openRead", at(&conn, live)).await;
        says(&mut ws, json!({ "type": "next", "id": "1", "payload": {} })).await;
        assert_eq!(lines.next(&mut b.admin).await["text"], "{}");
        b.admin.call(n + 5, "api.live.close", at(&conn, live)).await;
        b.admin.result(n + 5).await;
        gone(&mut ws).await;

        // Its schema is asked for the same way.
        let sync = json!({ "connId": conn, "kind": "graphql", "force": true });
        b.admin.call(n + 6, "api.schema.sync", sync).await;
        let mut api = site.next().await;
        assert!(api.head.starts_with("POST /graphql "));
        api.say(&schema_of("a")).await;
        assert_eq!(b.admin.result(n + 6).await["outcome"], "new");
    }

    // Without the company's authority or my certificate it is not reached at all.
    for (n, tls) in [
        (400, json!({})),
        (
            410,
            json!({ "hosts": [{ "host": "localhost", "caPem": company.ca }] }),
        ),
    ] {
        let profile = json!({ "tool": "api", "name": format!("tls {n}"), "owner": { "kind": "personal" },
            "fields": { "tls": tls, "onServerHost": true, "environments": [addresses(site.port)] } });
        b.admin.call(n, "profiles.create", profile).await;
        let id = b.admin.result(n).await["id"].clone();
        asked_lately(&b, &id);
        b.admin
            .call(n + 1, "api.connect", json!({ "profileId": id }))
            .await;
        let conn = b.admin.result(n + 1).await["connId"].clone();
        for (m, document) in [(n + 2, "{ a }"), (n + 3, "subscription { a }")] {
            b.admin
                .call(m, "api.send.read", query(&conn, document))
                .await;
            assert_eq!(
                b.admin.frame(m).await.kind,
                ambidex::frame::Kind::Error,
                "{document}"
            );
        }
        let sync = json!({ "connId": conn, "kind": "graphql", "force": true });
        b.admin.call(n + 4, "api.schema.sync", sync).await;
        assert_eq!(b.admin.frame(n + 4).await.kind, ambidex::frame::Kind::Error);
    }

    // Addresses the policy refuses open nothing.
    let refused = json!({ "id": "dev", "name": "dev", "baseUrl": "http://127.0.0.1:1",
        "graphqlUrl": "http://169.254.169.254/graphql", "subscriptionUrl": "ws://169.254.169.254/live" });
    let profile = json!({ "tool": "api", "name": "metadata", "owner": { "kind": "personal" },
        "fields": { "onServerHost": true, "environments": [refused] } });
    b.admin.call(500, "profiles.create", profile).await;
    let id = b.admin.result(500).await["id"].clone();
    asked_lately(&b, &id);
    b.admin
        .call(501, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = b.admin.result(501).await["connId"].clone();
    let sync = json!({ "connId": conn, "kind": "graphql", "force": true });
    for (n, procedure, input) in [
        (502, "api.send.read", query(&conn, "{ a }")),
        (503, "api.send.read", query(&conn, "subscription { a }")),
        (504, "api.schema.sync", sync),
    ] {
        b.admin.call(n, procedure, input).await;
        let frame = b.admin.frame(n).await;
        assert_eq!(frame.kind, ambidex::frame::Kind::Error);
        let said = String::from_utf8_lossy(&frame.payload).into_owned();
        assert!(
            said.contains("outbound") || said.contains("refused"),
            "{said}"
        );
    }
    assert_eq!(b.t.server.hub().live().count(), 0);
}
