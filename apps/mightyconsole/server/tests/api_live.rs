//! Open connections (DOC-41 §3, §4, §12.1; TSK-422): the answer of a send that goes on, taken by
//! the page without a second request, its limits, what closes it, Reconnect, and messages to the
//! API with a protocol of the test's own.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use ambidex::Code;
use mightyconsole_server::core::live::{self, Limits, LiveClosed, Out, Step};
use mightyconsole_server::{ServeConfig, StartOptions};
use security_types::{AuditEntry, AuditSink, MemoryAuditLog, Outcome};
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_rustls::TlsAcceptor;

use crate::api_send::person;
use crate::support::*;

pub const TOKEN: &str = "live-token-1234";
pub const SSE: &str = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\n\r\n";
pub const WAIT: Duration = Duration::from_secs(20);
/// A permission on a profile that administrators hold and operators do not.
const ADMINS: &str = "nats.destroy";

pub trait Io: AsyncRead + AsyncWrite + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + Send + Unpin> Io for T {}

/// `support::eventually` with [`WAIT`]: a CI runner may stall for longer than its 5 seconds.
pub async fn until(what: &str, mut check: impl FnMut() -> bool) {
    let wait = async {
        while !check() {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    };
    let done = tokio::time::timeout(WAIT, wait).await;
    assert!(done.is_ok(), "timed out waiting for {what}");
}

/// A request the site got; the test writes the answer.
pub struct Asked {
    pub head: String,
    pub io: Box<dyn Io>,
}

impl Asked {
    pub async fn say(&mut self, text: &str) {
        self.io.write_all(text.as_bytes()).await.unwrap();
        self.io.flush().await.unwrap();
    }

    pub fn header(&self, name: &str) -> Option<&str> {
        let named = |l: &&str| l.to_ascii_lowercase().starts_with(&format!("{name}: "));
        let line = self.head.lines().find(named)?;
        line.split_once(": ").map(|(_, v)| v)
    }

    /// Waits until the server closed its side.
    pub async fn closed(&mut self) {
        let mut rest = [0; 64];
        let read = async { while !matches!(self.io.read(&mut rest).await, Ok(0) | Err(_)) {} };
        tokio::time::timeout(WAIT, read).await.expect("closed");
    }
}

pub struct Site {
    pub port: u16,
    asked: mpsc::UnboundedReceiver<Asked>,
}

impl Site {
    pub async fn start(tls: Option<TlsAcceptor>) -> Site {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let (tx, asked) = mpsc::unbounded_channel();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let (tx, tls) = (tx.clone(), tls.clone());
                tokio::spawn(async move {
                    let mut io: Box<dyn Io> = match tls {
                        Some(tls) => match tls.accept(tcp).await {
                            Ok(io) => Box::new(io),
                            Err(_) => return,
                        },
                        None => Box::new(tcp),
                    };
                    let mut data = Vec::new();
                    while !data.windows(4).any(|w| w == b"\r\n\r\n") {
                        if matches!(io.read_buf(&mut data).await, Ok(0) | Err(_)) {
                            return;
                        }
                    }
                    let head = String::from_utf8_lossy(&data).into_owned();
                    // The spec's sync is not a send.
                    if head.starts_with("GET /openapi.json") {
                        let none = "HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\n\r\n";
                        let _ = io.write_all(none.as_bytes()).await;
                        return;
                    }
                    let _ = tx.send(Asked { head, io });
                });
            }
        });
        Site { port, asked }
    }

    pub async fn next(&mut self) -> Asked {
        let next = tokio::time::timeout(WAIT, self.asked.recv());
        next.await.expect("a request").unwrap()
    }

    /// No other request came.
    pub async fn quiet(&mut self) {
        let next = tokio::time::timeout(Duration::from_millis(300), self.asked.recv());
        assert!(next.await.is_err(), "another request");
    }
}

pub struct Bench {
    pub t: TestServer,
    log: Arc<MemoryAuditLog>,
    pub admin: Tab,
    pub api: Value,
    pub site: Site,
}

pub fn limits() -> Limits {
    Limits::default()
}

impl Bench {
    pub async fn start(limits: Limits) -> Bench {
        let log = Arc::new(MemoryAuditLog::new());
        Bench::with(limits, Arc::clone(&log) as Arc<dyn AuditSink>, log).await
    }

    async fn with(limits: Limits, sink: Arc<dyn AuditSink>, log: Arc<MemoryAuditLog>) -> Bench {
        let options = StartOptions {
            audit_sink: Some(sink),
            ..StartOptions::default()
        };
        let change = |c: &mut ServeConfig| c.api_live = limits;
        let t = start_configured(None, options, change).await;
        let id = t.server.store().account_by_username("admin").unwrap();
        let id = id.unwrap().principal_id();
        let mut admin = t.tab(&t.browser_as(&id, &[]).await).await;
        let site = Site::start(None).await;
        let base = format!("http://127.0.0.1:{}", site.port);
        let profile = json!({ "tool": "api", "name": "Live", "owner": { "kind": "shared" },
            "fields": { "environments": [
                { "id": "dev", "name": "dev", "baseUrl": base },
                { "id": "prod", "name": "production", "baseUrl": base, "protected": true }],
                "extraSchemes": [{ "type": "bearer", "name": "bearerAuth" }],
                "onServerHost": true },
            "secrets": { "environments.dev.schemes.bearerAuth.token": TOKEN } });
        admin.call(1, "profiles.create", profile).await;
        let api = admin.result(1).await;
        Bench {
            t,
            log,
            admin,
            api,
            site,
        }
    }

    pub async fn connect(&self, tab: &mut Tab, n: u32) -> Value {
        tab.call(n, "api.connect", json!({ "profileId": self.api["id"] }))
            .await;
        tab.result(n).await["connId"].clone()
    }

    pub async fn person(&mut self, n: u32, name: &str, role: &str) -> (Tab, Value) {
        let mut tab = person(
            &self.t,
            &mut self.admin,
            n,
            &format!("human:oidc:{name}"),
            role,
        )
        .await;
        let conn = self.connect(&mut tab, 1).await;
        (tab, conn)
    }

    pub fn entries(&self, name: &str) -> Vec<AuditEntry> {
        let all = self.log.entries().into_iter();
        all.filter(|e| e.action.name == name).collect()
    }

    /// The details of the finished entries `name`.
    pub fn done(&self, name: &str) -> Vec<Value> {
        let done = self.entries(name).into_iter();
        let done = done.filter(|e| e.outcome != Outcome::Started);
        done.map(|e| serde_json::to_value(&e.detail).unwrap())
            .collect()
    }

    pub async fn ended(&self, name: &str, how: &str) -> Value {
        let is = |d: &&Value| d["ended"] == how;
        until(&format!("{name} {how}"), || {
            self.done(name).iter().any(|d| is(&d))
        })
        .await;
        self.done(name).iter().find(is).unwrap().clone()
    }

    pub async fn all_closed(&self) {
        until("no open connection", || {
            self.t.server.hub().live().count() == 0
        })
        .await;
    }
}

pub fn asks(conn: &Value, method: &str, more: Value) -> Value {
    let mut input = json!({ "connId": conn, "environment": "dev", "request": { "kind": "request",
        "name": "r", "method": method, "path": "/events", "params": [], "headers": [],
        "auth": { "kind": "none" }, "variables": {} } });
    for (k, v) in more.as_object().unwrap() {
        match k.as_str() {
            "environment" | "protectedConfirmed" => input[k] = v.clone(),
            _ => input["request"][k] = v.clone(),
        }
    }
    input
}

/// Sends a `GET` the site answers with `head`: the send's output and the site's side.
pub async fn opened(
    site: &mut Site,
    tab: &mut Tab,
    n: u32,
    input: Value,
    head: &str,
) -> (Value, Asked) {
    let read = input["request"]["method"] == "GET";
    let procedure = if read {
        "api.send.read"
    } else {
        "api.send.write"
    };
    tab.call(n, procedure, input).await;
    let mut asked = site.next().await;
    asked.say(head).await;
    (tab.result(n).await, asked)
}

pub fn at(conn: &Value, live: &Value) -> Value {
    json!({ "connId": conn, "liveId": live })
}

/// My newest send in history, once its connection is closed there too.
pub async fn history(tab: &mut Tab, n: u32, conn: &Value) -> Value {
    let from = std::time::Instant::now();
    for n in n.. {
        assert!(from.elapsed() < WAIT, "history does not say how it went");
        tab.call(n, "api.history.list", json!({ "connId": conn }))
            .await;
        let entry = tab.result(n).await["entries"][0].clone();
        if entry["live"].is_object() {
            return entry;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    unreachable!()
}

/// A page's stream, read as lines.
pub struct Lines {
    id: u32,
    text: Vec<u8>,
}

impl Lines {
    pub fn new(id: u32) -> Lines {
        let text = Vec::new();
        Lines { id, text }
    }

    pub async fn open(tab: &mut Tab, id: u32, procedure: &str, input: Value) -> Lines {
        tab.call(id, procedure, input).await;
        let text = Vec::new();
        let mut lines = Lines { id, text };
        let first = lines.next(tab).await;
        assert_eq!(first["event"], "opened", "{first}");
        lines
    }

    pub async fn next(&mut self, tab: &mut Tab) -> Value {
        loop {
            if let Some(end) = self.text.iter().position(|b| *b == b'\n') {
                let line: Vec<u8> = self.text.drain(..=end).collect();
                return serde_json::from_slice(&line).unwrap();
            }
            let chunk = tokio::time::timeout(WAIT, tab.chunk(self.id));
            self.text.extend(chunk.await.expect("a line"));
            tab.credit(self.id, 1).await;
        }
    }

    pub async fn end(self, tab: &mut Tab) -> Value {
        assert!(self.text.is_empty());
        let end = tokio::time::timeout(WAIT, tab.stream_end(self.id));
        end.await.expect("an end")
    }
}

#[tokio::test]
async fn an_event_stream_goes_on_as_an_open_connection_with_one_request() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let auth = json!({ "auth": { "kind": "scheme", "scheme": "bearerAuth" },
        "after": [{ "kind": "assert", "expression": ".status", "op": "equals", "value": "200" }] });
    let input = asks(&conn, "GET", auth);
    let head = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream; charset=utf-8\r\nx-echo: {TOKEN}\r\n\r\ndata: early\n\n"
    );
    let (out, mut api) = opened(&mut b.site, &mut eve, 10, input, &head).await;
    assert_eq!(
        api.header("authorization"),
        Some(&*format!("Bearer {TOKEN}"))
    );
    assert_eq!(out["status"], 200, "{out}");
    assert_eq!(out["body"]["bytes"], 0);
    assert_eq!(out["inHistory"], true);
    let live = &out["live"];
    let id = live["liveId"].clone();
    assert_eq!(
        *live,
        json!({ "liveId": id, "protocol": "sse", "write": false, "takesMessages": false, "reconnects": false, "notRun": true })
    );
    assert_eq!(out["rules"], json!([]));

    eve.call(11, "api.live.openRead", at(&conn, &id)).await;
    let mut lines = Lines {
        id: 11,
        text: Vec::new(),
    };
    let first = lines.next(&mut eve).await;
    assert_eq!(first["answer"]["status"], 200, "{first}");
    let headers = first["answer"]["headers"].as_array().unwrap();
    assert!(headers.contains(&json!({ "name": "x-echo", "value": "•••" })));
    let early = lines.next(&mut eve).await;
    assert_eq!(
        (&early["number"], &early["text"]),
        (&json!(1), &json!("early"))
    );
    api.say(&format!(
        "event: say\nid: 5\ndata: {{\"token\":\"{TOKEN}\"}}\n\n"
    ))
    .await;
    let next = lines.next(&mut eve).await;
    assert_eq!(next["kind"], "say");
    assert_eq!(next["id"], "5");
    assert_eq!(next["text"], "{\"token\":\"•••\"}");
    assert_eq!(next["bytes"], 27);

    // Taken once, and it takes no messages.
    eve.call(12, "api.live.openRead", at(&conn, &id)).await;
    eve.error(12, Code::NotFound).await;
    drop(api);
    let end = lines.end(&mut eve).await;
    assert_eq!(end["ended"], "ended", "{end}");
    assert_eq!(
        (&end["messagesIn"], &end["bytesIn"]),
        (&json!(2), &json!(32))
    );
    b.site.quiet().await;

    // Audited when it opened and when it ended, with counts and no text.
    let done = b.ended("api.live.openRead", "ended").await;
    let entries = b.entries("api.live.openRead");
    assert_eq!(entries[0].outcome, Outcome::Started);
    let sends = b.entries("api.send.read");
    for (key, want) in [
        ("protocol", "sse"),
        ("environment", "dev"),
        ("send", &sends[0].correlation_id),
        ("messages_in", "2"),
        ("bytes_in", "32"),
        ("messages_out", "0"),
    ] {
        assert_eq!(done[key], want, "{key}: {done}");
    }
    assert_eq!(b.done("api.send.read")[0]["protocol"], "sse");
    let all = serde_json::to_string(&b.log.entries()).unwrap();
    assert!(!all.contains("early") && !all.contains(TOKEN));

    // History has the send with how it went, and nothing it said.
    let entry = history(&mut eve, 400, &conn).await;
    assert_eq!(entry["live"]["ended"], "ended", "{entry}");
    assert_eq!(entry["live"]["messagesIn"], 2);
    assert_eq!(entry["hasResponse"], false);
    eve.call(
        600,
        "api.history.get",
        json!({ "connId": conn, "id": entry["id"] }),
    )
    .await;
    assert!(!eve.result(600).await.to_string().contains("early"));

    // An ordinary answer says it is one.
    let head = "HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: 2\r\n\r\nok";
    let (out, _) = opened(
        &mut b.site,
        &mut eve,
        30,
        asks(&conn, "GET", json!({})),
        head,
    )
    .await;
    assert_eq!(out["live"], Value::Null);
    until("the second send", || b.done("api.send.read").len() == 2).await;
    assert_eq!(b.done("api.send.read")[1]["protocol"], "http");
}

#[tokio::test]
async fn json_lines_go_on_too_and_a_write_is_taken_as_a_write() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let (mut eve, eves) = b.person(3, "eve", "viewer").await;
    let head = "HTTP/1.1 200 OK\r\ncontent-type: application/x-ndjson\r\n\r\n";
    let (out, mut api) = opened(
        &mut b.site,
        &mut op,
        10,
        asks(&conn, "POST", json!({})),
        head,
    )
    .await;
    let id = out["live"]["liveId"].clone();
    assert_eq!(out["live"]["protocol"], "ndjson");
    assert_eq!(out["live"]["write"], true);

    // The wrong procedure does not use it up; a viewer has neither the right nor the id.
    op.call(11, "api.live.openRead", at(&conn, &id)).await;
    op.error(11, Code::InvalidArgument).await;
    eve.call(10, "api.live.openWrite", at(&eves, &id)).await;
    eve.error(10, Code::PermissionDenied).await;
    for n in ["message", "endSending"] {
        let mut input = at(&eves, &id);
        input["text"] = json!("x");
        eve.call(20, &format!("api.live.{n}"), input).await;
        eve.error(20, Code::PermissionDenied).await;
    }
    let mut lines = Lines::open(&mut op, 12, "api.live.openWrite", at(&conn, &id)).await;
    api.say("{\"n\":1}\n{\"n\":2}").await;
    drop(api);
    assert_eq!(lines.next(&mut op).await["text"], "{\"n\":1}");
    let last = lines.next(&mut op).await;
    assert_eq!(
        (&last["text"], &last["kind"]),
        (&json!("{\"n\":2}"), &Value::Null)
    );
    assert_eq!(lines.end(&mut op).await["messagesIn"], 2);
    b.ended("api.live.openWrite", "ended").await;
}

#[tokio::test]
async fn a_connection_belongs_to_the_tab_that_sent() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (mut bob, bobs) = b.person(3, "bob", "operator").await;
    let mut second = b.t.tab(&b.t.browser_as("human:oidc:eve", &[]).await).await;
    let seconds = b.connect(&mut second, 1).await;
    let other = b.connect(&mut eve, 5).await;
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        10,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = out["live"]["liveId"].clone();
    // Parked, then taken: another person, another tab of mine, another connection of mine.
    for (round, taken) in [(100, false), (200, true)] {
        if taken {
            Lines::open(&mut eve, 150, "api.live.openRead", at(&conn, &id)).await;
        }
        for name in ["openRead", "close"] {
            let n = round + if name == "close" { 10 } else { 0 };
            let name = format!("api.live.{name}");
            bob.call(n, &name, at(&bobs, &id)).await;
            bob.error(n, Code::NotFound).await;
            second.call(n, &name, at(&seconds, &id)).await;
            second.error(n, Code::NotFound).await;
            eve.call(n, &name, at(&other, &id)).await;
            eve.error(n, Code::NotFound).await;
        }
        for name in ["openWrite", "message", "endSending"] {
            let mut input = at(&bobs, &id);
            input["text"] = json!("x");
            bob.call(round + 20, &format!("api.live.{name}"), input)
                .await;
            bob.error(round + 20, Code::NotFound).await;
        }
    }
    eve.call(300, "api.live.close", at(&conn, &id)).await;
    eve.result(300).await;
    assert_eq!(eve.stream_end(150).await["ended"], "closed");
    api.closed().await;
    eve.call(301, "api.live.close", at(&conn, &id)).await;
    eve.error(301, Code::NotFound).await;
}

#[tokio::test]
async fn five_are_open_for_a_person_and_fifty_on_the_server() {
    let mut b = Bench::start(Limits {
        server: 6,
        ..limits()
    })
    .await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (mut bob, bobs) = b.person(3, "bob", "viewer").await;
    let mut open = Vec::new();
    for n in 10..15 {
        let (out, api) = opened(&mut b.site, &mut eve, n, asks(&conn, "GET", json!({})), SSE).await;
        assert_eq!(out["live"]["refused"], Value::Null, "{out}");
        open.push((out["live"]["liveId"].clone(), api));
    }
    // More than the four sends at once: they do not count as one.
    let (out, mut sixth) = opened(
        &mut b.site,
        &mut eve,
        20,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    assert_eq!(out["live"]["liveId"], Value::Null);
    let why = out["live"]["refused"].as_str().unwrap();
    assert!(why.contains("5 connections open"), "{why}");
    assert_eq!(out["live"]["full"], json!({ "mine": true, "most": 5 }));
    assert_eq!(out["status"], 200);
    sixth.closed().await;
    eve.call(21, "api.live.close", at(&conn, &open[0].0)).await;
    eve.result(21).await;
    open[0].1.closed().await;
    until("four open", || b.t.server.hub().live().count() == 4).await;
    let (out, _fifth) = opened(
        &mut b.site,
        &mut eve,
        22,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    assert!(out["live"]["liveId"].is_string(), "{out}");

    let (out, _api) = opened(
        &mut b.site,
        &mut bob,
        10,
        asks(&bobs, "GET", json!({})),
        SSE,
    )
    .await;
    assert!(out["live"]["liveId"].is_string(), "{out}");
    let (out, _) = opened(
        &mut b.site,
        &mut bob,
        11,
        asks(&bobs, "GET", json!({})),
        SSE,
    )
    .await;
    let why = out["live"]["refused"].as_str().unwrap();
    assert!(why.contains("server has 6 connections"), "{why}");
    assert_eq!(out["live"]["full"], json!({ "mine": false, "most": 6 }));
    until("history", || b.done("api.send.read").len() == 9).await;
    let refused = b.done("api.send.read");
    let refused = refused.iter().filter(|d| d["ended"] == "limit").count();
    assert_eq!(refused, 2);
}

#[tokio::test]
async fn an_answer_nobody_takes_closes_and_is_recorded() {
    let mut b = Bench::start(Limits {
        claim: Duration::from_millis(300),
        ..limits()
    })
    .await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        10,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    api.closed().await;
    b.all_closed().await;
    eve.call(11, "api.live.openRead", at(&conn, &out["live"]["liveId"]))
        .await;
    eve.error(11, Code::NotFound).await;
    let end = b.ended("api.live.end", "unclaimed").await;
    assert_eq!(end["send"], b.entries("api.send.read")[0].correlation_id);
    let entry = history(&mut eve, 400, &conn).await;
    assert_eq!(entry["live"]["ended"], "unclaimed", "{entry}");
}

#[tokio::test]
async fn one_of_an_api_that_is_disconnected_does_not_wait() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (_, mut api) = opened(
        &mut b.site,
        &mut eve,
        13,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    eve.call(14, "api.disconnect", json!({ "connId": conn }))
        .await;
    eve.result(14).await;
    api.closed().await;
    b.ended("api.live.end", "disconnected").await;
}

#[tokio::test]
async fn silence_closes_it() {
    let mut b = Bench::start(Limits {
        idle: Duration::from_millis(1500),
        ..limits()
    })
    .await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let input = asks(&conn, "GET", json!({}));
    let (out, mut api) = opened(&mut b.site, &mut eve, 10, input, SSE).await;
    let id = &out["live"]["liveId"];
    let lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    // A comment is no message: they come for as long as it is open.
    let ping = async {
        while api.io.write_all(b": ping\n\n").await.is_ok() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let (end, ()) = tokio::join!(lines.end(&mut eve), ping);
    assert_eq!(end["ended"], "idle", "{end}");
}

#[tokio::test]
async fn time_closes_it_though_messages_come() {
    let mut b = Bench::start(Limits {
        idle: Duration::from_secs(6),
        length: Duration::from_secs(10),
        ..limits()
    })
    .await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let input = asks(&conn, "GET", json!({}));
    let (out, mut api) = opened(&mut b.site, &mut eve, 10, input, SSE).await;
    let id = &out["live"]["liveId"];
    eve.call(11, "api.live.openRead", at(&conn, id)).await;
    let talk = async {
        while api.io.write_all(b"data: x\n\n").await.is_ok() {
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    };
    let read = async {
        loop {
            let frame = eve.frame(11).await;
            if frame.kind == ambidex::frame::Kind::StreamEnd {
                return serde_json::from_slice::<Value>(&frame.payload).unwrap();
            }
            eve.credit(11, 1).await;
        }
    };
    let both = async { tokio::join!(talk, read) };
    let (_, end) = tokio::time::timeout(WAIT * 2, both).await.expect("an end");
    // Past the idle time, since messages came.
    assert_eq!(end["ended"], "length", "{end}");
}

#[tokio::test]
async fn a_message_over_4_mib_ends_it_after_those_before() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        10,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    // Escaped it is several times as long, more than one frame holds.
    let big = "\u{1}".repeat(4 * 1024 * 1024 - 100);
    api.say(&format!("data: {big}\n\n")).await;
    assert_eq!(lines.next(&mut eve).await["text"], big);
    let over = format!("data: last\n\ndata: {}", "x".repeat(4 * 1024 * 1024 + 1));
    let _ = api.io.write_all(over.as_bytes()).await;
    assert_eq!(lines.next(&mut eve).await["text"], "last");
    let end = lines.end(&mut eve).await;
    assert_eq!(end["ended"], "tooLarge", "{end}");
    assert_eq!(end["messagesIn"], 2);
}

#[tokio::test]
async fn a_slow_page_stops_the_reading_and_loses_nothing() {
    let mut b = Bench::start(Limits {
        idle: Duration::from_secs(5),
        ..limits()
    })
    .await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (out, api) = opened(
        &mut b.site,
        &mut eve,
        10,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    eve.call(11, "api.live.openRead", at(&conn, id)).await;
    const COUNT: usize = 3000;
    let written = Arc::new(AtomicBool::new(false));
    let (done, mut io) = (Arc::clone(&written), api.io);
    let writer = tokio::spawn(async move {
        let filler = "y".repeat(16 * 1024);
        for n in 1..=COUNT {
            let event = format!("id: {n}\ndata: {filler}\n\n");
            io.write_all(event.as_bytes()).await.unwrap();
        }
        done.store(true, Ordering::SeqCst);
    });
    // 48 MiB do not fit in the buffers between: the API waits, longer than the idle time.
    tokio::time::sleep(Duration::from_secs(6)).await;
    assert!(!written.load(Ordering::SeqCst), "read without a reader");
    let mut lines = Lines {
        id: 11,
        text: Vec::new(),
    };
    assert_eq!(lines.next(&mut eve).await["event"], "opened");
    for n in 1..=COUNT {
        assert_eq!(lines.next(&mut eve).await["number"], n);
    }
    writer.await.unwrap();
    assert_eq!(lines.end(&mut eve).await["messagesIn"], COUNT);

    // Closing works while the page takes nothing.
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        20,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    eve.call(21, "api.live.openRead", at(&conn, id)).await;
    for _ in 0..10 {
        api.say(&format!("data: {}\n\n", "z".repeat(100_000))).await;
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    eve.call(22, "api.live.close", at(&conn, id)).await;
    eve.result(22).await;
    b.ended("api.live.openRead", "closed").await;
}

#[tokio::test]
async fn the_time_a_page_takes_for_a_long_message_is_not_the_apis_silence() {
    let mut b = Bench::start(Limits {
        idle: Duration::from_secs(3),
        ..limits()
    })
    .await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        10,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    // Three of the page's four credits go to short messages: the long one begins and has to wait.
    for _ in 0..3 {
        api.say("data: short\n\n").await;
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    api.say(&format!("data: {}\n\n", "x".repeat(4_000_000)))
        .await;
    // Longer than the idle time.
    tokio::time::sleep(Duration::from_secs(4)).await;
    for n in 1..=4 {
        assert_eq!(lines.next(&mut eve).await["number"], n);
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    api.say("data: 5\n\n").await;
    assert_eq!(lines.next(&mut eve).await["number"], 5);
}

#[tokio::test]
async fn an_api_that_vanishes_or_a_page_that_goes_ends_it() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    // Cut in the middle of what it announced.
    let head =
        "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n";
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        10,
        asks(&conn, "GET", json!({})),
        head,
    )
    .await;
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    api.say("9\r\ndata: a\n\n\r\n").await;
    assert_eq!(lines.next(&mut eve).await["text"], "a");
    drop(api);
    let end = lines.end(&mut eve).await;
    assert_eq!(end["ended"], "lost", "{end}");

    // The page's own cancel, its API's disconnect, sign-out, and its tab.
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        20,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    Lines::open(&mut eve, 21, "api.live.openRead", at(&conn, id)).await;
    eve.cancel(21).await;
    api.closed().await;
    b.ended("api.live.openRead", "page").await;

    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        30,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    let lines = Lines::open(&mut eve, 31, "api.live.openRead", at(&conn, id)).await;
    eve.call(32, "api.disconnect", json!({ "connId": conn }))
        .await;
    eve.result(32).await;
    assert_eq!(lines.end(&mut eve).await["ended"], "disconnected");
    api.closed().await;

    for sign_out in [true, false] {
        let before = b.done("api.live.openRead").len();
        let browser = b.t.browser_as("human:oidc:eve", &[]).await;
        let mut tab = b.t.tab(&browser).await;
        let conn = b.connect(&mut tab, 1).await;
        let (out, mut api) = opened(
            &mut b.site,
            &mut tab,
            10,
            asks(&conn, "GET", json!({})),
            SSE,
        )
        .await;
        let id = &out["live"]["liveId"];
        Lines::open(&mut tab, 11, "api.live.openRead", at(&conn, id)).await;
        if sign_out {
            let cookie = format!("{}={}", b.t.cookie_name, browser.cookie);
            let headers = [
                ("Cookie", &*cookie),
                ("Origin", ORIGIN),
                ("X-Mightyconsole-Csrf", &browser.csrf),
            ];
            let out = b.t.request("POST", "/auth/logout", HOST, &headers).await;
            assert!(out.status < 400, "{} {}", out.status, out.body);
        } else {
            tab.disconnect().await;
        }
        api.closed().await;
        until("its end", || b.done("api.live.openRead").len() > before).await;
        assert_eq!(b.done("api.live.openRead")[before]["ended"], "page");
        b.all_closed().await;
    }
}

#[tokio::test]
async fn lost_access_or_a_changed_api_closes_it() {
    let mut b = Bench::start(Limits {
        check_every: Duration::from_millis(200),
        ..limits()
    })
    .await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (mut bob, bobs) = b.person(3, "bob", "viewer").await;
    let (out, mut api) = opened(
        &mut b.site,
        &mut eve,
        10,
        asks(&conn, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    let (out, mut bobs_api) = opened(
        &mut b.site,
        &mut bob,
        10,
        asks(&bobs, "GET", json!({})),
        SSE,
    )
    .await;
    let id = &out["live"]["liveId"];
    let mut bobs_lines = Lines::open(&mut bob, 11, "api.live.openRead", at(&bobs, id)).await;
    tokio::time::sleep(Duration::from_millis(700)).await;
    bobs_api.say("data: still\n\n").await;
    assert_eq!(bobs_lines.next(&mut bob).await["text"], "still");

    let none = json!({ "userId": "human:oidc:eve", "assignments": [{ "role": "member" }] });
    b.admin.call(50, "admin.users.setRoles", none).await;
    b.admin.result(50).await;
    // Losing a role ends the sign-in, and the connection with it.
    api.closed().await;

    let mut fields = b.api["fields"].clone();
    fields["environments"][0]["baseUrl"] = json!(format!("http://127.0.0.1:{}/v2", b.site.port));
    let update = json!({ "id": b.api["id"], "etag": b.api["etag"], "fields": fields });
    b.admin.call(51, "profiles.update", update).await;
    b.admin.result(51).await;
    let end = bobs_lines.end(&mut bob).await;
    assert_eq!(end["ended"], "changed", "{end}");
    bobs_api.closed().await;
    b.ended("api.live.openRead", "page").await;

    // A right that is gone while the sign-in stays closes it at the next check.
    let (mut op, conn) = b.person(4, "op", "admin").await;
    b.echoing(&mut op, 10, "op", &conn, ADMINS, true).await;
    b.becomes("op", "operator");
    let end = op.stream_end(10).await;
    assert_eq!(end["ended"], "access", "{end}");
    assert_eq!(end["why"], "your access changed");
}

#[tokio::test]
async fn one_that_changed_while_it_waited_is_not_opened() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let input = asks(&conn, "GET", json!({}));
    let (out, mut api) = opened(&mut b.site, &mut eve, 10, input, SSE).await;
    let mut fields = b.api["fields"].clone();
    fields["environments"][0]["name"] = json!("development");
    let update = json!({ "id": b.api["id"], "etag": b.api["etag"], "fields": fields });
    b.admin.call(50, "profiles.update", update).await;
    b.admin.result(50).await;
    let take = |live: &Value| at(&conn, live);
    eve.call(11, "api.live.openRead", take(&out["live"]["liveId"]))
        .await;
    // The end is the first the page hears.
    assert_eq!(eve.stream_end(11).await["ended"], "changed");
    api.closed().await;

    let (mut op, conn) = b.person(4, "op", "admin").await;
    let live = b.parked("op", &conn, ADMINS, true);
    b.becomes("op", "operator");
    op.call(10, "api.live.openWrite", at(&conn, &live)).await;
    assert_eq!(op.stream_end(10).await["ended"], "access");
}

#[tokio::test]
async fn a_reconnect_cut_short_has_its_end_recorded() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (out, mut api) = opened(&mut b.site, &mut eve, 10, asks(&conn, "GET", again()), SSE).await;
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    api.say("retry: 1\n\n").await;
    drop(api);
    assert_eq!(lines.next(&mut eve).await["event"], "reconnecting");
    // The API has the request and does not answer.
    let mut api = b.site.next().await;
    assert!(b.done("api.live.reconnect").is_empty());
    eve.call(12, "api.live.close", at(&conn, id)).await;
    eve.result(12).await;
    assert_eq!(lines.end(&mut eve).await["ended"], "closed");
    api.closed().await;
    until("the reconnect's end", || {
        b.done("api.live.reconnect").len() == 1
    })
    .await;
    let entries = b.entries("api.live.reconnect");
    let code = "Cancelled".to_owned();
    assert_eq!(entries[1].outcome, Outcome::Error { code });
    let done = &b.done("api.live.reconnect")[0];
    assert_eq!(
        (&done["attempt"], &done["method"]),
        (&json!("1"), &json!("GET"))
    );
}

/// A file, scripts, a login that answers a challenge and a redirect: more than an entry holds.
#[tokio::test]
async fn a_send_with_everything_still_says_how_it_ended() {
    use base64::Engine as _;
    let mut b = Bench::start(Limits {
        per_person: 0,
        ..limits()
    })
    .await;
    let base = b.api["fields"]["environments"][0]["baseUrl"].clone();
    let profile = json!({ "tool": "api", "name": "All", "owner": { "kind": "shared" },
        "fields": { "environments": [{ "id": "dev", "name": "dev", "baseUrl": base }],
            "extraSchemes": [{ "type": "digest", "name": "dx" }], "onServerHost": true },
        "secrets": { "environments.dev.schemes.dx.username": "user-1234",
                     "environments.dev.schemes.dx.password": TOKEN } });
    b.admin.call(50, "profiles.create", profile).await;
    b.api = b.admin.result(50).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let start = json!({ "connId": conn, "fileName": "a.txt", "size": 1 });
    op.call(10, "api.uploads.start", start).await;
    let upload = op.result(10).await["uploadId"].clone();
    let data = base64::engine::general_purpose::STANDARD.encode("x");
    let part = json!({ "connId": conn, "uploadId": upload, "index": 0, "data": data });
    op.call(11, "api.uploads.part", part).await;
    op.result(11).await;
    let finish = json!({ "connId": conn, "uploadId": upload });
    op.call(12, "api.uploads.finish", finish).await;
    op.result(12).await;

    let file = json!({ "uploadId": upload, "fileName": "a.txt", "size": 1 });
    let input = asks(
        &conn,
        "POST",
        json!({ "auth": { "kind": "scheme", "scheme": "dx" },
            "settings": { "followRedirects": true },
            "scripts": { "on": true, "before": "pm.environment.set('seen', '1');", "after": "" },
            "body": { "mediaType": "", "text": "", "form": [], "file": file } }),
    );
    op.call(13, "api.send.write", input).await;
    let mut first = b.site.next().await;
    let challenge =
        "www-authenticate: Digest realm=\"r\", qop=\"auth\", algorithm=SHA-256, nonce=\"n\"";
    first
        .say(&format!(
            "HTTP/1.1 401 Unauthorized\r\n{challenge}\r\ncontent-length: 0\r\n\r\n"
        ))
        .await;
    let mut second = b.site.next().await;
    second
        .say("HTTP/1.1 303 See Other\r\nlocation: /next\r\ncontent-length: 0\r\n\r\n")
        .await;
    let mut third = b.site.next().await;
    third.say(SSE).await;
    let out = op.result(13).await;
    assert!(out["live"]["refused"].is_string(), "{out}");
    until("the send's entry", || !b.done("api.send.write").is_empty()).await;
    let done = b.done("api.send.write").remove(0);
    for (key, value) in [("protocol", "sse"), ("ended", "limit"), ("status", "200")] {
        assert_eq!(done[key], value, "{done}");
    }
    for key in ["resent", "redirects", "auth", "credential", "variables_set"] {
        assert!(done[key].is_string(), "{key}: {done}");
    }
    assert_eq!(done.as_object().unwrap().len(), 16, "{done}");
    assert!(done["tests_failed"].is_null(), "{done}");
}

fn again() -> Value {
    json!({ "settings": { "reconnect": true } })
}

#[tokio::test]
async fn a_dropped_stream_opens_again_after_its_last_event() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (out, mut api) = opened(&mut b.site, &mut eve, 10, asks(&conn, "GET", again()), SSE).await;
    assert_eq!(out["live"]["reconnects"], true);
    assert_eq!(api.header("last-event-id"), None);
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    api.say("retry: 1\nid: a-1\ndata: one\n\n").await;
    assert_eq!(lines.next(&mut eve).await["text"], "one");
    drop(api);
    let wait = lines.next(&mut eve).await;
    assert_eq!(wait["event"], "reconnecting", "{wait}");
    // At least a second, whatever the API says.
    assert_eq!(
        (&wait["attempt"], &wait["waitMs"]),
        (&json!(1), &json!(1000))
    );
    let mut api = b.site.next().await;
    assert_eq!(api.header("last-event-id"), Some("a-1"));
    // Written before it left.
    let entries = b.entries("api.live.reconnect");
    assert_eq!(entries[0].outcome, Outcome::Started);
    let open = &b.entries("api.live.openRead")[0].correlation_id;
    assert_eq!(entries[0].parent_correlation_id.as_ref(), Some(open));
    api.say(SSE).await;
    assert_eq!(lines.next(&mut eve).await["event"], "opened");
    api.say(": ping\n\ndata: two\n\n").await;
    let two = lines.next(&mut eve).await;
    assert_eq!((&two["number"], &two["text"]), (&json!(2), &json!("two")));
    drop(api);
    assert_eq!(lines.next(&mut eve).await["event"], "reconnecting");
    // Neither named an id: the last one stays, until the API clears it.
    let mut api = b.site.next().await;
    assert_eq!(api.header("last-event-id"), Some("a-1"));
    api.say(SSE).await;
    assert_eq!(lines.next(&mut eve).await["event"], "opened");
    api.say("id:\ndata: three\n\n").await;
    assert_eq!(lines.next(&mut eve).await["text"], "three");
    drop(api);
    assert_eq!(lines.next(&mut eve).await["event"], "reconnecting");
    let mut api = b.site.next().await;
    assert_eq!(api.header("last-event-id"), None);
    api.say("HTTP/1.1 204 No Content\r\n\r\n").await;
    let end = lines.end(&mut eve).await;
    assert_eq!(end["ended"], "reconnect", "{end}");
    assert!(end["why"].as_str().unwrap().contains("204"));
    assert_eq!(
        (&end["reconnects"], &end["messagesIn"]),
        (&json!(3), &json!(3))
    );
    until("the reconnects", || b.done("api.live.reconnect").len() == 3).await;
    let done = b.done("api.live.reconnect");
    let statuses: Vec<_> = done.iter().map(|d| d["status"].as_str()).collect();
    assert_eq!(statuses, [Some("200"), Some("200"), Some("204")]);
    // One row in history, of the send.
    eve.call(12, "api.history.list", json!({ "connId": conn }))
        .await;
    let list = eve.result(12).await;
    assert_eq!(list["entries"].as_array().unwrap().len(), 1);

    // An answer of another kind stops it.
    let (out, api) = opened(&mut b.site, &mut eve, 20, asks(&conn, "GET", again()), SSE).await;
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 21, "api.live.openRead", at(&conn, id)).await;
    drop(api);
    assert_eq!(lines.next(&mut eve).await["waitMs"], 3000);
    let page = "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: 0\r\n\r\n";
    b.site.next().await.say(page).await;
    let end = lines.end(&mut eve).await;
    assert_eq!(end["ended"], "reconnect", "{end}");
}

#[tokio::test]
async fn ten_reconnects_that_fail_are_enough() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (out, mut api) = opened(&mut b.site, &mut eve, 10, asks(&conn, "GET", again()), SSE).await;
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut eve, 11, "api.live.openRead", at(&conn, id)).await;
    api.say("retry: 1\n\n").await;
    drop(api);
    for attempt in 1..=10 {
        let wait = lines.next(&mut eve).await;
        assert_eq!(wait["attempt"], attempt, "{wait}");
        drop(b.site.next().await);
    }
    let end = lines.end(&mut eve).await;
    assert_eq!(end["ended"], "reconnect", "{end}");
    assert!(end["why"].as_str().unwrap().starts_with("10 reconnects"));
    b.site.quiet().await;
}

#[tokio::test]
async fn what_must_not_open_again_does_not() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let with = |more: Value| {
        let mut all = again();
        for (k, v) in more.as_object().unwrap() {
            all[k] = v.clone();
        }
        all
    };
    let ndjson = "HTTP/1.1 200 OK\r\ncontent-type: application/jsonl\r\n\r\n";
    let cases = [
        ("off", "GET", json!({}), SSE),
        ("json lines", "GET", again(), ndjson),
        ("a write", "POST", again(), SSE),
        (
            "protected",
            "GET",
            with(json!({ "environment": "prod" })),
            SSE,
        ),
        (
            "scripts",
            "GET",
            with(json!({ "scripts": { "before": "let a = 1;", "after": "", "on": true } })),
            SSE,
        ),
    ];
    for (n, (what, method, more, head)) in (10..).step_by(10).zip(cases) {
        let mut input = asks(&conn, method, more);
        let mut write = method == "POST";
        // A read with scripts is sent as a write.
        if what == "scripts" {
            write = true;
        }
        input["protectedConfirmed"] = json!(true);
        let procedure = if write {
            "api.send.write"
        } else {
            "api.send.read"
        };
        op.call(n, procedure, input).await;
        let mut api = b.site.next().await;
        api.say(head).await;
        let out = op.result(n).await;
        assert_eq!(out["live"]["reconnects"], false, "{what}: {out}");
        let open = match out["live"]["write"] == true {
            true => "api.live.openWrite",
            false => "api.live.openRead",
        };
        let id = &out["live"]["liveId"];
        let lines = Lines::open(&mut op, n + 1, open, at(&conn, id)).await;
        drop(api);
        assert_eq!(lines.end(&mut op).await["ended"], "ended", "{what}");
    }
    tokio::time::sleep(Duration::from_secs(3)).await;
    b.site.quiet().await;
}

#[tokio::test]
async fn a_run_skips_a_request_whose_answer_goes_on() {
    let mut b = Bench::start(limits()).await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let request = asks(&conn, "GET", json!({}))["request"].clone();
    let id = crate::api_runs::save(&mut eve, 10, &conn, "Events", request, Value::Null).await;
    let input = crate::api_runs::input(&conn, &[&id], json!({ "stopOnFailure": true }));
    let run = crate::api_runs::start_run(&mut eve, 11, "api.runs.startRead", input).await;
    let mut api = b.site.next().await;
    api.say(SSE).await;
    api.closed().await;
    let page = crate::api_runs::ended(&mut eve, 100, &conn, &run).await;
    assert_eq!(page["run"]["skipped"], 1, "{page}");
    assert_eq!(page["run"]["state"], "done");
    assert_eq!(b.t.server.hub().live().count(), 0);
}

#[tokio::test]
async fn it_goes_through_the_line_with_the_apis_ca_and_my_certificate() {
    use crate::tree::{direct, forwarding_proxy, from_host, from_proxy, proxy};
    let mut b = Bench::start(limits()).await;
    let company = crate::api_certificates::Company::new();
    let mut site = Site::start(Some(company.acceptor("localhost"))).await;
    let (cert, key) = company.signs("client");
    let through = forwarding_proxy().await;
    let through = proxy(&mut b.admin, 100, "corp", through, direct()).await;
    let sshd = crate::docker::lab().await;
    let host = crate::docker::team_host(&sshd, "jump", json!({ "kind": "personal" }));
    b.admin.call(110, "sshHosts.create", host).await;
    let host = b.admin.result(110).await["id"].clone();
    let base = format!("https://localhost:{}", site.port);
    for (n, line) in [(200, from_proxy(&through)), (300, from_host(&host))] {
        let tls = json!({ "hosts": [{ "host": "localhost", "caPem": company.ca, "clientCertPem": cert }] });
        let profile = json!({ "tool": "api", "name": format!("tls {n}"), "owner": { "kind": "personal" },
            "line": line, "secrets": { "tls.hosts.localhost.clientKeyPem": key },
            "fields": { "tls": tls, "onServerHost": true,
                "environments": [{ "id": "dev", "name": "dev", "baseUrl": base }] } });
        b.admin.call(n, "profiles.create", profile).await;
        let id = b.admin.result(n).await["id"].clone();
        b.admin
            .call(n + 1, "api.connect", json!({ "profileId": id }))
            .await;
        let conn = b.admin.result(n + 1).await["connId"].clone();
        let input = asks(&conn, "GET", again());
        let (out, mut api) = opened(&mut site, &mut b.admin, n + 2, input, SSE).await;
        assert!(out["timeline"]["tls"].is_object(), "{out}");
        assert_eq!(out["timeline"]["hops"].as_array().unwrap().len(), 1);
        let live = &out["live"]["liveId"];
        let mut lines =
            Lines::open(&mut b.admin, n + 3, "api.live.openRead", at(&conn, live)).await;
        api.say("retry: 1\ndata: one\n\n").await;
        assert_eq!(lines.next(&mut b.admin).await["text"], "one");
        drop(api);
        assert_eq!(lines.next(&mut b.admin).await["event"], "reconnecting");
        // The reconnect goes the same way.
        let mut api = site.next().await;
        api.say(SSE).await;
        let opened = lines.next(&mut b.admin).await;
        assert!(opened["answer"]["tls"].is_object(), "{opened}");
        b.admin.call(n + 4, "api.live.close", at(&conn, live)).await;
        b.admin.result(n + 4).await;
        api.closed().await;
    }

    // An address the policy refuses opens nothing.
    let profile = json!({ "tool": "api", "name": "metadata", "owner": { "kind": "personal" },
        "fields": { "environments": [{ "id": "dev", "name": "dev", "baseUrl": "http://169.254.169.254" }] } });
    b.admin.call(400, "profiles.create", profile).await;
    let id = b.admin.result(400).await["id"].clone();
    b.admin
        .call(401, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = b.admin.result(401).await["connId"].clone();
    b.admin
        .call(402, "api.send.read", asks(&conn, "GET", json!({})))
        .await;
    let refused = b.admin.frame(402).await;
    assert_eq!(refused.kind, ambidex::frame::Kind::Error);
    assert_eq!(b.t.server.hub().live().count(), 0);
}

/// Audit entries are refused while it is set.
struct Refusing(Arc<MemoryAuditLog>, Arc<AtomicBool>);

impl AuditSink for Refusing {
    fn append(
        &self,
        entry: AuditEntry,
    ) -> security_types::BoxFuture<'_, Result<(), security_types::AuditError>> {
        if self.1.load(Ordering::SeqCst) {
            let refused = security_types::AuditError("full".into());
            return Box::pin(std::future::ready(Err(refused)));
        }
        self.0.append(entry)
    }
}

impl Bench {
    /// Opens a connection of a protocol that sends each message back, for `user`'s newest
    /// connection to the API; `takes` false: it only receives.
    async fn echoing(
        &self,
        tab: &mut Tab,
        n: u32,
        user: &str,
        conn: &Value,
        perm: &'static str,
        takes: bool,
    ) -> Value {
        let live = self.parked(user, conn, perm, takes);
        Lines::open(tab, n, "api.live.openWrite", at(conn, &live)).await;
        live
    }

    /// Changes the role of `user` and leaves the sign-in, which the procedure for it ends.
    pub fn becomes(&self, user: &str, role: &str) {
        self.t.server.policy().update(|p| {
            let roles = p.direct.get_mut(&format!("human:oidc:{user}")).unwrap();
            role.clone_into(&mut roles[0].role);
        });
    }

    /// [`Bench::echoing`]'s, before the page takes it.
    fn parked(&self, user: &str, conn: &Value, perm: &'static str, takes: bool) -> Value {
        let connects = self.entries("api.connect").into_iter();
        let mut mine = connects.filter(|e| e.principal_chain[0].id == format!("human:oidc:{user}"));
        let who = mine.next_back().unwrap();
        let principal = security_types::Principal {
            kind: security_types::PrincipalKind::Human,
            id: format!("human:oidc:{user}"),
            tenant: who.principal_chain[0].tenant.clone(),
            on_behalf_of: None,
            roles: Vec::new(),
            session: who.principal_chain[0].session.clone(),
        };
        let id = self.api["id"].as_str().unwrap().to_owned();
        let profiles = Arc::clone(self.t.server.profiles());
        use mightyconsole_server::core::stored::StoredProfiles as _;
        let stamp = profiles.stamp(&principal, "api", &id).unwrap();
        let session = principal.session.as_str().to_owned();
        let hub = self.t.server.hub();
        let conn_id = conn.as_str().unwrap();
        let (_, target) = hub.handle_target(&session, conn_id).expect("the session");
        let (tx, rx) = mpsc::channel(1);
        let first = Step::Opened {
            answer: json!({}),
            secrets: vec![TOKEN.to_owned()],
        };
        let offer = live::Offer {
            protocol: "test",
            write: true,
            guard: live::Guard {
                tool: "api",
                perm,
                target,
                profile_id: id,
                stamp,
            },
            incoming: Box::new(move |_| {
                let steps =
                    futures_util::stream::unfold((Some(first), rx), |(first, mut rx)| async {
                        if let Some(first) = first {
                            return Some((first, (None, rx)));
                        }
                        // No more messages in does not end what comes out.
                        let text = match rx.recv().await {
                            Some(Out::Message(text)) => text,
                            Some(Out::End) => "end".to_owned(),
                            Some(Out::Encoded(_)) => unreachable!("no encoder"),
                            None => std::future::pending().await,
                        };
                        let message = live::Message {
                            text,
                            ..live::Message::default()
                        };
                        Some((Step::Message(message), (None, rx)))
                    });
                Box::pin(steps)
            }),
            outgoing: takes.then_some(tx),
            ends_sending: true,
            encode: None,
            notes: vec![("environment", "dev".to_owned())],
            closed: Box::new(|_: LiveClosed| {}),
        };
        let live = live::park::<mightyconsole_server::tools::api::ApiConn>(
            hub, &session, &principal, conn_id, offer,
        );
        json!(live.unwrap())
    }
}

fn says(conn: &Value, live: &Value, text: &str) -> Value {
    json!({ "connId": conn, "liveId": live, "text": text })
}

#[tokio::test]
async fn messages_leave_in_order_each_recorded_before() {
    let log = Arc::new(MemoryAuditLog::new());
    let full = Arc::new(AtomicBool::new(false));
    let sink = Refusing(Arc::clone(&log), Arc::clone(&full));
    let mut b = Bench::with(limits(), Arc::new(sink), log).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let live = b.echoing(&mut op, 10, "op", &conn, "api.write", true).await;
    let mut lines = Lines {
        id: 10,
        text: Vec::new(),
    };
    for n in 1..=20 {
        let text = format!("hello {n}");
        op.call(10 + n, "api.live.message", says(&conn, &live, &text))
            .await;
    }
    let mut got = Vec::new();
    for _ in 1..=20 {
        let line = lines.next(&mut op).await;
        got.push(line["text"].as_str().unwrap().to_owned());
    }
    // Calls at once take turns: each has a number of its own.
    let mut numbers = Vec::new();
    for n in 1..=20 {
        numbers.push(op.result(10 + n).await["number"].as_u64().unwrap());
    }
    numbers.sort_unstable();
    assert_eq!(numbers, (1..=20).collect::<Vec<_>>());
    let open = &b.entries("api.live.openWrite")[0].correlation_id;
    let entries = b.entries("api.live.message");
    assert_eq!(entries.len(), 20, "one entry a message");
    for (n, (entry, text)) in (1..).zip(entries.iter().zip(&got)) {
        assert_eq!(entry.parent_correlation_id.as_ref(), Some(open));
        assert_eq!(entry.outcome, Outcome::Success);
        let detail = serde_json::to_value(&entry.detail).unwrap();
        assert_eq!(detail["number"], n.to_string());
        assert_eq!(detail["bytes"], text.len().to_string());
        assert_eq!(detail["protocol"], "test");
    }
    let mut sorted = got.clone();
    sorted.sort();
    sorted.dedup();
    assert_eq!(sorted.len(), 20);
    assert!(
        !serde_json::to_string(&b.log.entries())
            .unwrap()
            .contains("hello")
    );

    // A secret the target sends back is masked.
    op.call(
        40,
        "api.live.message",
        says(&conn, &live, &format!("k={TOKEN}")),
    )
    .await;
    op.result(40).await;
    assert_eq!(lines.next(&mut op).await["text"], "k=•••");

    // Over 1 MiB, and one that cannot be recorded: neither leaves.
    let mib = "x".repeat(1024 * 1024);
    op.call(41, "api.live.message", says(&conn, &live, &mib))
        .await;
    op.result(41).await;
    assert_eq!(lines.next(&mut op).await["bytes"], 1024 * 1024);
    op.call(
        42,
        "api.live.message",
        says(&conn, &live, &format!("{mib}x")),
    )
    .await;
    op.error(42, Code::InvalidArgument).await;
    full.store(true, Ordering::SeqCst);
    op.call(43, "api.live.message", says(&conn, &live, "unseen"))
        .await;
    op.error(43, Code::Unavailable).await;
    full.store(false, Ordering::SeqCst);

    op.call(44, "api.live.endSending", at(&conn, &live)).await;
    op.result(44).await;
    assert_eq!(lines.next(&mut op).await["text"], "end");
    op.call(45, "api.live.message", says(&conn, &live, "late"))
        .await;
    let e = op.error(45, Code::FailedPrecondition).await;
    assert!(e.message.contains("has ended"), "{e:?}");
    op.call(46, "api.live.close", at(&conn, &live)).await;
    op.result(46).await;
    let end = lines.end(&mut op).await;
    assert_eq!(
        (&end["ended"], &end["messagesOut"]),
        (&json!("closed"), &json!(22))
    );
    op.call(47, "api.live.message", says(&conn, &live, "gone"))
        .await;
    op.error(47, Code::NotFound).await;

    // A connection that only receives, as an event stream, says so.
    let deaf = b
        .echoing(&mut op, 50, "op", &conn, "api.write", false)
        .await;
    for name in ["message", "endSending"] {
        op.call(51, &format!("api.live.{name}"), says(&conn, &deaf, "x"))
            .await;
        let e = op.error(51, Code::InvalidArgument).await;
        assert!(e.message.contains("takes no messages"), "{e:?}");
        op.pending.clear();
        op.call(52, "app.info", json!({})).await;
        op.result(52).await;
    }
}

#[tokio::test]
async fn a_message_needs_the_right_now_and_counts_as_a_send() {
    let mut b = Bench::start(limits()).await;
    let (mut op, conn) = b.person(2, "op", "operator").await;
    let live = b.echoing(&mut op, 10, "op", &conn, "api.write", true).await;
    let mut lines = Lines {
        id: 10,
        text: Vec::new(),
    };
    for n in 0..120 {
        op.call(100 + n, "api.live.message", says(&conn, &live, "x"))
            .await;
        op.result(100 + n).await;
        lines.next(&mut op).await;
    }
    op.call(300, "api.live.message", says(&conn, &live, "x"))
        .await;
    op.error(300, Code::ResourceExhausted).await;
    op.call(301, "api.send.read", asks(&conn, "GET", json!({})))
        .await;
    op.error(301, Code::ResourceExhausted).await;

    // The API changes between two checks of a minute: the next message finds it.
    let (mut ann, anns) = b.person(3, "ann", "operator").await;
    let live = b
        .echoing(&mut ann, 10, "ann", &anns, "api.write", true)
        .await;
    let mut fields = b.api["fields"].clone();
    fields["environments"][0]["name"] = json!("development");
    let update = json!({ "id": b.api["id"], "etag": b.api["etag"], "fields": fields });
    b.admin.call(51, "profiles.update", update).await;
    b.admin.result(51).await;
    ann.call(11, "api.live.message", says(&anns, &live, "x"))
        .await;
    ann.error(11, Code::PermissionDenied).await;
    assert_eq!(ann.stream_end(10).await["ended"], "changed");
    let sent = b.entries("api.live.message").into_iter();
    assert_eq!(sent.filter(|e| e.outcome == Outcome::Success).count(), 120);

    // A right that is gone since the last check: the connection closes, nothing leaves.
    let (mut joe, joes) = b.person(4, "joe", "admin").await;
    let live = b.echoing(&mut joe, 10, "joe", &joes, ADMINS, true).await;
    b.becomes("joe", "operator");
    joe.call(11, "api.live.message", says(&joes, &live, "x"))
        .await;
    joe.error(11, Code::PermissionDenied).await;
    assert_eq!(joe.stream_end(10).await["ended"], "access");
    let sent = b.entries("api.live.message").into_iter();
    assert_eq!(sent.filter(|e| e.outcome == Outcome::Success).count(), 120);
}
