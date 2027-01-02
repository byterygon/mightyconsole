//! WebSocket requests (DOC-41 §1 questions 2, 5, 6 and 7, §3, §7, §10.4, §12.1; TSK-427): who may
//! connect, the handshake, messages both ways, how a connection ends, and saved messages.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::{SinkExt as _, StreamExt as _};
use mightyconsole_server::core::live::Limits;
use serde_json::{Value, json};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::Message as Frame;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role};

use crate::api_graphql::recorded;
use crate::api_live::*;
use crate::support::*;

pub type Ws = WebSocketStream<Box<dyn Io>>;

/// A WebSocket request to `/live`, with `more` in it.
fn request(conn: &Value, more: Value) -> Value {
    let mut input = asks(
        conn,
        "GET",
        json!({ "path": "/live", "protocol": "websocket" }),
    );
    for (key, value) in more.as_object().unwrap() {
        match key.as_str() {
            "environment" | "protectedConfirmed" | "timeoutMs" | "answers"
            | "acceptedReferences" => {
                input[key] = value.clone();
            }
            _ => input["request"][key] = value.clone(),
        }
    }
    input
}

/// Agrees to the WebSocket that `asked` asks for, with `more` lines in the answer.
pub async fn accept(mut asked: Asked, more: &str) -> Ws {
    assert_eq!(asked.header("upgrade"), Some("websocket"));
    let key = derive_accept_key(asked.header("sec-websocket-key").unwrap().as_bytes());
    asked
        .say(&format!(
            "HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\
             sec-websocket-accept: {key}\r\n{more}\r\n"
        ))
        .await;
    WebSocketStream::from_raw_socket(asked.io, Role::Server, None).await
}

/// Sends `input` and accepts it: the send's output, the page's stream and the API's side.
async fn open(b: &mut Bench, tab: &mut Tab, n: u32, input: Value) -> (Value, Lines, Ws) {
    let conn = input["connId"].clone();
    tab.call(n, "api.send.write", input).await;
    let ws = accept(b.site.next().await, "").await;
    let out = tab.result(n).await;
    let live = out["live"]["liveId"].clone();
    let lines = Lines::open(tab, n + 1, "api.live.openWrite", at(&conn, &live)).await;
    (out, lines, ws)
}

/// The next message that is no ping.
pub async fn heard(ws: &mut Ws) -> Frame {
    let next = async {
        loop {
            match ws.next().await.expect("a frame").unwrap() {
                Frame::Ping(_) | Frame::Pong(_) => {}
                frame => return frame,
            }
        }
    };
    tokio::time::timeout(WAIT, next).await.expect("a frame")
}

/// The code the server closed with.
async fn goodbye(ws: &mut Ws) -> u16 {
    match heard(ws).await {
        Frame::Close(Some(frame)) => frame.code.into(),
        other => panic!("{other:?}"),
    }
}

fn says(conn: &Value, live: &Value, more: Value) -> Value {
    let mut input = json!({ "connId": conn, "liveId": live, "text": "" });
    for (key, value) in more.as_object().unwrap() {
        input[key] = value.clone();
    }
    input
}

async fn my_secret(tab: &mut Tab, n: u32, conn: &Value, name: &str, value: &str) {
    let field = format!("environments.dev.variables.{name}");
    let mine = json!({ "connId": conn, "field": field, "value": value });
    tab.call(n, "api.mine.secrets.set", mine).await;
    tab.result(n).await;
}

async fn field(tab: &mut Tab, n: u32) -> (String, String) {
    let e = tab.error(n, Code::InvalidArgument).await;
    let field = e.details.unwrap()["field"].as_str().unwrap().to_owned();
    (field, e.message)
}

#[tokio::test]
async fn messages_go_both_ways_and_none_is_recorded() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    my_secret(&mut op, 9, &conn, "pin", "socket-secret-1").await;
    let websocket = json!({ "subprotocols": ["chat.v2", "chat.v1"], "messages": [
        { "name": "Asks", "format": "text", "text": "{{?Who?}}" }] });
    let input = request(
        &conn,
        json!({ "websocket": websocket, "path": "/live/{{room}}",
        "params": [{ "in": "query", "name": "from", "value": "0", "sendAnyway": false }],
        "headers": [{ "name": "Origin", "value": "https://app.example" }],
        "auth": { "kind": "scheme", "scheme": "bearerAuth" }, "variables": { "room": "a b" } }),
    );
    // A question of a saved message is not asked for the opening.
    op.call(10, "api.send.write", input).await;
    let asked = b.site.next().await;
    assert!(
        asked
            .head
            .starts_with("GET /live/a%20b?from=0 HTTP/1.1\r\n"),
        "{}",
        asked.head
    );
    for (name, value) in [
        ("origin", "https://app.example"),
        ("authorization", &format!("Bearer {TOKEN}")),
        ("connection", "Upgrade"),
        ("sec-websocket-version", "13"),
        ("sec-websocket-protocol", "chat.v2, chat.v1"),
    ] {
        assert_eq!(asked.header(name), Some(value), "{}", asked.head);
    }
    assert_eq!(asked.header("sec-websocket-extensions"), None);
    let mut ws = accept(asked, "sec-websocket-protocol: chat.v1\r\n").await;
    let out = op.result(10).await;
    let offer = &out["live"];
    assert_eq!(
        (
            &out["status"],
            &offer["protocol"],
            &offer["write"],
            &offer["takesMessages"]
        ),
        (&json!(101), &json!("websocket"), &json!(true), &json!(true)),
        "{out}"
    );
    assert_eq!(offer["subprotocol"], "chat.v1");
    assert!(out["url"].as_str().unwrap().starts_with("ws://"), "{out}");
    assert!(!out.to_string().contains(TOKEN), "{out}");
    let shown = out["timeline"]["requestHeaders"].to_string();
    assert!(shown.contains("chat.v2, chat.v1"), "{shown}");
    // The entry of its opening was there before a message could be.
    let sent = recorded(&b, "api.send.write", 1).await;
    assert_eq!(
        (&sent["protocol"], &sent["status"]),
        (&json!("websocket"), &json!("101")),
        "{sent}"
    );

    let live = offer["liveId"].clone();
    op.call(11, "api.live.openRead", at(&conn, &live)).await;
    op.error(11, Code::InvalidArgument).await;
    let mut lines = Lines::open(&mut op, 12, "api.live.openWrite", at(&conn, &live)).await;

    let file = crate::api_grpc::upload(&mut op, 20, &conn, &[0, 1, 0xfe]).await;
    let messages = [
        (
            json!({ "text": "{{room}} {{pin}}" }),
            Frame::text("a b socket-secret-1"),
        ),
        (
            json!({ "text": "00 ff", "format": "hex" }),
            Frame::binary(vec![0, 0xff]),
        ),
        (
            json!({ "text": "AAH+", "format": "base64" }),
            Frame::binary(vec![0, 1, 0xfe]),
        ),
        (json!({ "uploadId": file }), Frame::binary(vec![0, 1, 0xfe])),
        (
            json!({ "text": "{{?Who?}}", "answers": { "Who?": { "value": "mia-hidden", "hide": true } } }),
            Frame::text("mia-hidden"),
        ),
    ];
    for (n, (said, want)) in (30..).zip(messages) {
        op.call(n, "api.live.message", says(&conn, &live, said))
            .await;
        assert_eq!(op.result(n).await["number"], n - 29);
        let got = heard(&mut ws).await;
        assert_eq!(got, want);
        ws.send(got).await.unwrap();
    }
    // What went out is masked when it comes back, in text and in bytes.
    let mut back = Vec::new();
    for _ in 0..5 {
        back.push(lines.next(&mut op).await);
    }
    let text = |n: usize| back[n]["text"].as_str().unwrap();
    assert_eq!(
        (text(0), &back[0]["binary"]),
        ("a b •••", &Value::Null),
        "{back:?}"
    );
    assert_eq!(
        (text(1), &back[1]["binary"], &back[1]["bytes"]),
        ("AP8=", &json!(true), &json!(2))
    );
    assert_eq!(text(4), "•••");
    ws.send(Frame::binary(&b"\x00socket-secret-1\x01"[..]))
        .await
        .unwrap();
    let line = lines.next(&mut op).await;
    let bytes = BASE64.decode(line["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        (&*bytes, &line["bytes"]),
        ("\0•••\u{1}".as_bytes(), &json!(17))
    );

    // Nothing goes out of a message that is refused.
    let before = b.done("api.live.message").len();
    for (n, said, at) in [
        (50, json!({ "text": "{{?Who?}}" }), "answers"),
        (51, json!({ "text": "{{nobody}}" }), "variables"),
        (52, json!({ "text": "{{vault:corp/kv/pay#key}}" }), "vaults"),
        (53, json!({ "text": "0", "format": "hex" }), "text"),
        (54, json!({ "text": "x".repeat((1 << 20) + 1) }), "text"),
        (
            55,
            json!({ "text": "x".repeat((1 << 20) + 1), "format": "text" }),
            "text",
        ),
        (
            56,
            json!({ "text": "x".repeat((3 << 20) + 1), "format": "hex" }),
            "text",
        ),
    ] {
        op.call(n, "api.live.message", says(&conn, &live, said))
            .await;
        assert_eq!(field(&mut op, n).await.0, at);
    }
    let large = crate::api_grpc::upload(&mut op, 60, &conn, &vec![0; (1 << 20) + 1]).await;
    op.call(
        64,
        "api.live.message",
        says(&conn, &live, json!({ "uploadId": large })),
    )
    .await;
    assert_eq!(field(&mut op, 64).await.0, "uploadId");
    op.call(65, "api.live.endSending", at(&conn, &live)).await;
    assert_eq!(field(&mut op, 65).await.0, "liveId");
    let sent: Vec<Value> = b.done("api.live.message");
    assert_eq!(
        sent.iter()
            .skip(before)
            .filter(|d| d["number"].is_string())
            .count(),
        0,
        "{sent:?}"
    );
    let sent: Vec<&Value> = sent.iter().filter(|d| d["number"].is_string()).collect();
    assert_eq!(sent.len(), 5);
    assert_eq!(
        (&sent[1]["bytes"], &sent[1]["protocol"]),
        (&json!("2"), &json!("websocket"))
    );

    ws.close(Some(CloseFrame {
        code: CloseCode::Library(4401),
        reason: format!("no {TOKEN}").into(),
    }))
    .await
    .unwrap();
    let line = lines.next(&mut op).await;
    assert_eq!(
        (
            &line["event"],
            &line["answer"]["closeCode"],
            &line["answer"]["closeReason"]
        ),
        (&json!("answered"), &json!(4401), &json!("no •••"))
    );
    let end = lines.end(&mut op).await;
    assert_eq!(
        (&end["ended"], &end["why"]),
        (&json!("ended"), &json!("4401 no •••")),
        "{end}"
    );
    assert_eq!(end["messagesOut"], 5);
    let entry = b.ended("api.live.openWrite", "ended").await;
    for (key, want) in [
        ("subprotocol", "chat.v1"),
        ("close_code", "4401"),
        ("protocol", "websocket"),
        ("messages_in", "6"),
        ("messages_out", "5"),
    ] {
        assert_eq!(entry[key], want, "{entry}");
    }
    let went = history(&mut op, 100, &conn).await;
    assert_eq!(went["live"]["messagesOut"], 5, "{went}");
    let id = json!({ "connId": conn, "id": went["id"] });
    op.call(99, "api.history.get", id).await;
    let kept = op.result(99).await.to_string();
    let audit = serde_json::to_string(&b.done("api.live.message")).unwrap()
        + &serde_json::to_string(&b.done("api.live.openWrite")).unwrap();
    for never in ["socket-secret-1", "mia-hidden", TOKEN] {
        assert!(!kept.contains(never) && !audit.contains(never), "{never}");
    }
    b.all_closed().await;
}

#[tokio::test]
async fn connecting_takes_the_permission_to_write_and_a_protected_environment_asks_once() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, eves) = b.person(2, "eve", "viewer").await;
    eve.call(10, "api.send.read", request(&eves, json!({})))
        .await;
    assert_eq!(field(&mut eve, 10).await.0, "request.protocol");
    eve.call(11, "api.send.write", request(&eves, json!({})))
        .await;
    eve.error(11, Code::PermissionDenied).await;

    let (mut op, conn) = b.person(3, "op", "operator").await;
    let prod = json!({ "environment": "prod" });
    op.call(10, "api.send.write", request(&conn, prod)).await;
    assert_eq!(field(&mut op, 10).await.0, "protectedConfirmed");
    b.site.quiet().await;
    let prod = json!({ "environment": "prod", "protectedConfirmed": true });
    let (out, mut lines, mut ws) = open(&mut b, &mut op, 20, request(&conn, prod)).await;
    let live = &out["live"]["liveId"];
    for n in [30, 31] {
        op.call(
            n,
            "api.live.message",
            says(&conn, live, json!({ "text": "x" })),
        )
        .await;
        op.result(n).await;
        assert_eq!(heard(&mut ws).await, Frame::text("x"));
    }
    // It vanishes: nothing opens it again.
    drop(ws);
    loop {
        let line = lines.next(&mut op).await;
        if line["event"] == "answered" {
            assert_eq!(line["answer"]["closeCode"], 1006, "{line}");
            break;
        }
    }
    let end = lines.end(&mut op).await;
    assert_eq!(end["ended"], "lost", "{end}");
    let entry = b.ended("api.live.openWrite", "lost").await;
    assert_eq!(entry["close_code"], "1006");
    b.site.quiet().await;
}

#[tokio::test]
async fn what_a_websocket_request_cannot_have_is_refused_before_anything_is_sent() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let ntlm = json!({ "type": "ntlm", "name": "corp" });
    let mine = json!({ "connId": conn, "scheme": ntlm });
    op.call(5, "api.schemes.mine.save", mine).await;
    let saved = op.frame(5).await;
    assert_ne!(
        saved.kind,
        ambidex::frame::Kind::Error,
        "{}",
        String::from_utf8_lossy(&saved.payload)
    );
    for (n, part) in [(6, "username"), (7, "password")] {
        let field = format!("environments.dev.mySchemes.corp.{part}");
        let secret = json!({ "connId": conn, "field": field, "value": "pw-ntlm-1" });
        op.call(n, "api.mine.secrets.set", secret).await;
        op.result(n).await;
    }
    let header = |name: &str| json!({ "headers": [{ "name": name, "value": "x" }] });
    for (n, more, at) in [
        (10, json!({ "method": "POST" }), "request.method"),
        (
            11,
            json!({ "body": { "mediaType": "text/plain", "text": "x", "form": [] } }),
            "request.body",
        ),
        (
            12,
            header("Sec-WebSocket-Protocol"),
            "request.headers.Sec-WebSocket-Protocol",
        ),
        (
            13,
            header("sec-websocket-key"),
            "request.headers.sec-websocket-key",
        ),
        (14, header("Upgrade"), "request.headers.0"),
        (15, header("Host"), "request.headers.0"),
        (
            16,
            json!({ "auth": { "kind": "scheme", "scheme": "corp" } }),
            "request.auth.scheme",
        ),
        (
            17,
            json!({ "websocket": { "subprotocols": ["a b"], "messages": [] } }),
            "request.websocket.subprotocols",
        ),
        (18, json!({ "path": "/{{nobody}}" }), "variables"),
    ] {
        op.call(n, "api.send.write", request(&conn, more)).await;
        let (field, why) = field(&mut op, n).await;
        assert_eq!(field, at, "{why}");
    }
    // Nor does an HTTP request have messages.
    let http = json!({ "protocol": "http", "websocket": { "subprotocols": [], "messages": [] } });
    let save = json!({ "connId": conn, "request": request(&conn, http)["request"] });
    op.call(30, "api.requests.save", save).await;
    assert_eq!(field(&mut op, 30).await.0, "request.websocket");
    b.site.quiet().await;
}

#[tokio::test]
async fn a_refused_handshake_is_an_answer_and_scripts_do_not_run() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let scripts = json!({ "before": "pm.sendRequest('/x')", "after": "", "on": true });
    let input = request(
        &conn,
        json!({ "scripts": scripts,
        "settings": { "followRedirects": true }, "auth": { "kind": "scheme", "scheme": "bearerAuth" } }),
    );
    op.call(10, "api.send.write", input.clone()).await;
    let mut asked = b.site.next().await;
    asked
        .say(&format!(
            "HTTP/1.1 403 Forbidden\r\nx-why: {TOKEN}\r\ncontent-length: 2\r\n\r\nno"
        ))
        .await;
    let out = op.result(10).await;
    assert_eq!(
        (&out["status"], &out["body"]["base64"]),
        (&json!(403), &json!("bm8=")),
        "{out}"
    );
    assert!(out["headers"].to_string().contains("x-why"));
    assert_eq!((&out["notRun"], &out["live"]), (&json!(true), &Value::Null));
    assert!(out["url"].as_str().unwrap().starts_with("ws://"));
    let sent = recorded(&b, "api.send.write", 1).await;
    assert_eq!(
        (&sent["protocol"], &sent["status"]),
        (&json!("websocket"), &json!("403")),
        "{sent}"
    );
    // A redirect is shown, never followed.
    op.call(11, "api.send.write", input.clone()).await;
    let mut asked = b.site.next().await;
    asked
        .say("HTTP/1.1 302 Found\r\nlocation: /elsewhere\r\ncontent-length: 0\r\n\r\n")
        .await;
    let out = op.result(11).await;
    assert_eq!(
        (&out["status"], &out["redirect"]["location"]),
        (&json!(302), &json!("/elsewhere")),
        "{out}"
    );
    b.site.quiet().await;
    // One that answers with events is read, and not asked for again when they end.
    let mut again = input.clone();
    again["request"]["settings"]["reconnect"] = json!(true);
    op.call(40, "api.send.write", again).await;
    let mut asked = b.site.next().await;
    let events = "HTTP/1.1 403 Forbidden\r\ncontent-type: text/event-stream\r\n\r\nretry: 1\n\n";
    asked.say(events).await;
    let live = op.result(40).await["live"].clone();
    assert_eq!(
        (&live["protocol"], &live["reconnects"]),
        (&json!("sse"), &json!(false))
    );
    let at = at(&conn, &live["liveId"]);
    let lines = Lines::open(&mut op, 41, "api.live.openWrite", at).await;
    drop(asked);
    assert_eq!(lines.end(&mut op).await["ended"], "ended");
    b.site.quiet().await;
    // An answer that is not to this request, or picks what was not offered.
    for (n, more) in [
        (12, "sec-websocket-protocol: chat\r\n"),
        (13, "sec-websocket-extensions: permessage-deflate\r\n"),
    ] {
        op.call(n, "api.send.write", input.clone()).await;
        let mut ws = accept(b.site.next().await, more).await;
        assert_eq!(
            op.frame(n).await.kind,
            ambidex::frame::Kind::Error,
            "{more}"
        );
        assert!(!matches!(ws.next().await, Some(Ok(_))));
    }
    // One that opens says that they do not run either.
    let (out, _, _ws) = open(&mut b, &mut op, 20, input).await;
    assert_eq!(out["live"]["notRun"], true, "{out}");
}

#[tokio::test]
async fn every_way_to_close_says_goodbye() {
    let mut b = Bench::start(Limits {
        check_every: Duration::from_millis(200),
        claim: Duration::from_millis(900),
        ..limits()
    })
    .await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let (out, lines, mut ws) = open(&mut b, &mut op, 10, request(&conn, json!({}))).await;
    op.call(13, "api.live.close", at(&conn, &out["live"]["liveId"]))
        .await;
    op.result(13).await;
    assert_eq!(goodbye(&mut ws).await, 1000);
    assert_eq!(lines.end(&mut op).await["ended"], "closed");
    // The page never takes it.
    op.call(20, "api.send.write", request(&conn, json!({})))
        .await;
    let mut ws = accept(b.site.next().await, "").await;
    op.result(20).await;
    assert_eq!(goodbye(&mut ws).await, 1000);
    // A message that is too large ends it, with the code for that.
    let (_, lines, mut ws) = open(&mut b, &mut op, 30, request(&conn, json!({}))).await;
    let _ = ws.send(Frame::binary(vec![0; (4 << 20) + 1])).await;
    assert_eq!(lines.end(&mut op).await["ended"], "tooLarge");
    // The page goes away; then the person signs out.
    let (_, _, mut ws) = open(&mut b, &mut op, 40, request(&conn, json!({}))).await;
    op.cancel(41).await;
    assert_eq!(goodbye(&mut ws).await, 1000);
    let (_, _, mut ws) = open(&mut b, &mut op, 50, request(&conn, json!({}))).await;
    let none = json!({ "userId": "human:oidc:op", "assignments": [{ "role": "member" }] });
    b.admin.call(60, "admin.users.setRoles", none).await;
    b.admin.result(60).await;
    assert_eq!(goodbye(&mut ws).await, 1000);
    b.all_closed().await;
}

#[tokio::test]
async fn a_connection_is_of_one_tab_and_of_the_right_to_write_now() {
    let mut b = Bench::start(Limits {
        check_every: Duration::from_millis(200),
        ..limits()
    })
    .await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let (mut bob, bobs) = b.person(3, "bob", "operator").await;
    let (out, lines, mut ws) = open(&mut b, &mut op, 10, request(&conn, json!({}))).await;
    let live = &out["live"]["liveId"];
    for (n, id) in [(20, &bobs), (21, &conn)] {
        bob.call(
            n,
            "api.live.message",
            says(id, live, json!({ "text": "x" })),
        )
        .await;
        bob.error(n, Code::NotFound).await;
        bob.call(n + 10, "api.live.close", at(id, live)).await;
        bob.error(n + 10, Code::NotFound).await;
    }
    // Nor of another sign-in of the same person.
    let mut second = b.t.tab(&b.t.browser_as("human:oidc:op", &[]).await).await;
    let seconds = b.connect(&mut second, 1).await;
    for (n, id) in [(20, &seconds), (21, &conn)] {
        let input = says(id, live, json!({ "text": "x" }));
        second.call(n, "api.live.message", input).await;
        second.error(n, Code::NotFound).await;
    }
    b.becomes("op", "viewer");
    op.call(
        20,
        "api.live.message",
        says(&conn, live, json!({ "text": "x" })),
    )
    .await;
    op.error(20, Code::PermissionDenied).await;
    // The next check closes it: nothing else came before the goodbye.
    assert_eq!(goodbye(&mut ws).await, 1000);
    drop(lines);
}

#[tokio::test]
async fn a_slow_page_stops_the_reading_and_pings_are_no_messages() {
    let mut b = Bench::start(Limits {
        idle: Duration::from_secs(2),
        ..limits()
    })
    .await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    op.call(10, "api.send.write", request(&conn, json!({})))
        .await;
    let mut ws = accept(b.site.next().await, "").await;
    let live = op.result(10).await["live"]["liveId"].clone();
    op.call(11, "api.live.openWrite", at(&conn, &live)).await;
    const COUNT: usize = 1500;
    let written = Arc::new(AtomicBool::new(false));
    let done = Arc::clone(&written);
    let api = tokio::spawn(async move {
        for _ in 0..COUNT {
            ws.send(Frame::binary(vec![7; 32 * 1024])).await.unwrap();
        }
        done.store(true, Ordering::SeqCst);
        ws
    });
    // 48 MiB do not fit in the buffers between.
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(!written.load(Ordering::SeqCst), "read without a reader");
    // Sending goes on meanwhile.
    op.call(
        12,
        "api.live.message",
        says(&conn, &live, json!({ "text": "still here" })),
    )
    .await;
    op.result(12).await;
    let mut lines = Lines::new(11);
    assert_eq!(lines.next(&mut op).await["event"], "opened");
    for n in 1..=COUNT {
        assert_eq!(lines.next(&mut op).await["number"], n);
    }
    let mut ws = api.await.unwrap();
    assert_eq!(heard(&mut ws).await, Frame::text("still here"));
    let pings = async {
        while ws.send(Frame::Ping("p".into())).await.is_ok() {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        std::future::pending::<()>().await;
    };
    let ended = async {
        let end = lines.end(&mut op).await;
        assert_eq!(end["ended"], "idle", "{end}");
    };
    tokio::select! { () = ended => {}, () = pings => {} }
}

#[tokio::test]
async fn it_goes_through_the_line_with_the_apis_ca_and_my_certificate() {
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
    let base = format!("https://localhost:{}", site.port);
    let whole =
        json!({ "hosts": [{ "host": "localhost", "caPem": company.ca, "clientCertPem": cert }] });
    let no_certificate = json!({ "hosts": [{ "host": "localhost", "caPem": company.ca }] });
    for (n, line, tls, base, opens) in [
        (200, from_proxy(&through), whole.clone(), &*base, true),
        (300, from_host(&host), whole, &base, true),
        (400, Value::Null, no_certificate, &base, false),
        (500, Value::Null, json!({}), &base, false),
        (600, Value::Null, json!({}), "http://169.254.169.254", false),
    ] {
        let mut profile = json!({ "tool": "api", "name": format!("tls {n}"), "owner": { "kind": "personal" },
            "fields": { "tls": tls, "onServerHost": true,
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": base }] } });
        if opens {
            profile["line"] = line;
            profile["secrets"] = json!({ "tls.hosts.localhost.clientKeyPem": key });
        }
        b.admin.call(n, "profiles.create", profile).await;
        let id = b.admin.result(n).await["id"].clone();
        b.admin
            .call(n + 1, "api.connect", json!({ "profileId": id }))
            .await;
        let conn = b.admin.result(n + 1).await["connId"].clone();
        b.admin
            .call(n + 2, "api.send.write", request(&conn, json!({})))
            .await;
        if !opens {
            assert_eq!(
                b.admin.frame(n + 2).await.kind,
                ambidex::frame::Kind::Error,
                "{n}"
            );
            continue;
        }
        let mut ws = accept(site.next().await, "").await;
        let out = b.admin.result(n + 2).await;
        assert!(out["url"].as_str().unwrap().starts_with("wss://"), "{out}");
        assert!(out["timeline"]["tls"].is_object(), "{out}");
        assert_eq!(out["timeline"]["hops"].as_array().unwrap().len(), 1);
        let live = &out["live"]["liveId"];
        let mut lines =
            Lines::open(&mut b.admin, n + 3, "api.live.openWrite", at(&conn, live)).await;
        ws.send(Frame::text("one")).await.unwrap();
        assert_eq!(lines.next(&mut b.admin).await["text"], "one");
        b.admin.call(n + 4, "api.live.close", at(&conn, live)).await;
        b.admin.result(n + 4).await;
        assert_eq!(goodbye(&mut ws).await, 1000);
    }
    b.all_closed().await;
}

#[tokio::test]
async fn a_run_skips_it_and_asks_nothing_for_it() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let asking = request(&conn, json!({ "path": "/{{?Which?}}" }))["request"].clone();
    let id = crate::api_runs::save(&mut op, 10, &conn, "Live", asking, Value::Null).await;
    for (n, procedure) in [(20, "api.runs.startRead"), (30, "api.runs.startWrite")] {
        let input = crate::api_runs::input(&conn, &[&id], json!({}));
        let run = crate::api_runs::start_run(&mut op, n, procedure, input).await;
        let page = crate::api_runs::ended(&mut op, n * 10, &conn, &run).await;
        assert_eq!(page["run"]["skipped"], 1, "{page}");
        assert!(page.to_string().contains("open it by itself"), "{page}");
    }
    b.site.quiet().await;
}

#[tokio::test]
async fn saved_messages_are_searched_replaced_checked_for_secrets_and_exported() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let hidden = BASE64.encode("Bearer typed-value-1234");
    let file = json!({ "uploadId": "u", "fileName": "frame.bin", "size": 3 });
    let websocket = json!({ "subprotocols": ["chat"], "messages": [
        { "name": "Hello", "group": "Start", "format": "text", "text": "hi {{name}} from Hanoi" },
        { "name": "Login", "format": "base64", "text": hidden },
        { "name": "Bytes", "format": "hex", "text": "", "file": file }] });
    let draft = request(&conn, json!({ "websocket": websocket }))["request"].clone();
    let save = json!({ "connId": conn, "request": draft });
    op.call(10, "api.requests.save", save).await;
    let saved = op.result(10).await;
    let places: Vec<&Value> = saved["findings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| &f["place"])
        .collect();
    assert_eq!(places, ["websocket.messages.1"], "{saved}");
    let messages = &saved["websocket"]["messages"];
    assert_eq!(
        (&messages[0]["group"], &messages[2]["file"]),
        (
            &json!("Start"),
            &json!({ "fileName": "frame.bin", "size": 3 })
        )
    );
    assert_eq!(saved["protocol"], "websocket");

    // A page that does not know them keeps them.
    let mut plain = draft.clone();
    plain["id"] = saved["id"].clone();
    for gone in ["websocket", "protocol"] {
        plain.as_object_mut().unwrap().remove(gone);
    }
    op.call(
        11,
        "api.requests.save",
        json!({ "connId": conn, "request": plain }),
    )
    .await;
    assert_eq!(op.result(11).await["websocket"], saved["websocket"]);

    for (n, query, found) in [
        (12, "hanoi", true),
        (13, "frame.bin", true),
        (14, "typed-value", false),
        (15, &hidden[..12], false),
    ] {
        op.call(
            n,
            "api.requests.search",
            json!({ "connId": conn, "query": query }),
        )
        .await;
        let hits = op.result(n).await;
        assert_eq!(
            hits["hits"].as_array().unwrap().len(),
            usize::from(found),
            "{query}: {hits}"
        );
        assert_eq!(
            hits.to_string().contains("websocket.messages."),
            found,
            "{hits}"
        );
    }
    let words = json!({ "connId": conn, "find": "Hanoi", "with": "Hue", "matchCase": true });
    op.call(16, "api.requests.replacePreview", words.clone())
        .await;
    let item = op.result(16).await["items"][0].clone();
    assert_eq!(
        item["changes"][0]["place"], "websocket.messages.0",
        "{item}"
    );
    let mut run = words;
    run["picks"] =
        json!([{ "id": item["id"], "etag": item["etag"], "places": ["websocket.messages.0"] }]);
    op.call(17, "api.requests.replace", run).await;
    assert_eq!(op.result(17).await["changed"], 1);

    // A sample is refused until the finding is kept; it has the messages.
    let mut publish =
        json!({ "connId": conn, "requestId": saved["id"], "name": "s", "description": "" });
    op.call(20, "api.samples.publish", publish.clone()).await;
    op.error(20, Code::FailedPrecondition).await;
    publish["kept"] = json!(["websocket.messages.1"]);
    op.call(21, "api.samples.publish", publish).await;
    let sample = op.result(21).await["sample"].clone();
    assert_eq!(
        sample["request"]["websocket"]["messages"][0]["text"],
        "hi {{name}} from Hue"
    );
    op.call(
        22,
        "api.samples.copy",
        json!({ "connId": conn, "id": sample["id"] }),
    )
    .await;
    let copy = op.result(22).await;
    assert_eq!(
        (&copy["protocol"], &copy["websocket"]),
        (&json!("websocket"), &sample["request"]["websocket"])
    );

    // Postman has no place for it, and nothing is asked about what is not written.
    op.call(
        30,
        "api.requests.export",
        json!({ "connId": conn, "format": "postman" }),
    )
    .await;
    let out = op.result(30).await;
    assert_eq!(out["findings"], json!([]));
    assert_eq!(out["dropped"][0]["what"], "websocket", "{out}");
    op.call(31, "api.requests.export", json!({ "connId": conn }))
        .await;
    let keys: Vec<Value> = op.result(31).await["findings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["key"].clone())
        .collect();
    op.call(
        32,
        "api.requests.export",
        json!({ "connId": conn, "kept": keys }),
    )
    .await;
    let out = op.result(32).await;
    let file = BASE64
        .decode(out["files"][0]["base64"].as_str().unwrap())
        .unwrap();
    let text = String::from_utf8(file).unwrap();
    op.call(
        33,
        "api.requests.import",
        json!({ "connId": conn, "file": text }),
    )
    .await;
    let imported = op.frame(33).await;
    assert_ne!(
        imported.kind,
        ambidex::frame::Kind::Error,
        "{}",
        String::from_utf8_lossy(&imported.payload)
    );
    op.call(
        34,
        "api.requests.search",
        json!({ "connId": conn, "query": "from Hue" }),
    )
    .await;
    assert_eq!(op.result(34).await["hits"].as_array().unwrap().len(), 4);
}
