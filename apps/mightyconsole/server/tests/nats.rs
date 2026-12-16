//! The state of a NATS connection through an outage of its server (DOC-28 OQ 34, TSK-288),
//! against a fake server: the test stops it, starts it again and has it say errors. Real servers
//! are in `nats_lab`.

use std::net::SocketAddr;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use crate::support::*;

/// What the fake server does now.
#[derive(Clone, PartialEq)]
enum Mode {
    /// Takes every login, and says this error (when not empty) to whoever is connected.
    Up(&'static str),
    /// Drops every connection, old and new. The port stays this test's own.
    Down,
    /// Answers every login with an authorization violation.
    Refuses,
}

async fn fake_nats() -> (SocketAddr, watch::Sender<Mode>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (set, mode) = watch::channel(Mode::Up(""));
    tokio::spawn(async move {
        loop {
            let (sock, _) = listener.accept().await.unwrap();
            tokio::spawn(client(sock, addr.port(), mode.clone()));
        }
    });
    (addr, set)
}

async fn client(sock: TcpStream, port: u16, mut mode: watch::Receiver<Mode>) {
    if *mode.borrow_and_update() == Mode::Down {
        return;
    }
    let (read, mut write) = sock.into_split();
    let mut lines = BufReader::new(read).lines();
    let info = json!({
        "server_id": "FAKE", "server_name": "fake", "version": "2.14.0", "go": "", "host": "127.0.0.1",
        "port": port, "headers": true, "max_payload": 1_048_576, "proto": 1, "client_id": 1
    });
    let mut answer = format!("INFO {info}\r\n");
    loop {
        if write.write_all(answer.as_bytes()).await.is_err() {
            return;
        }
        answer = tokio::select! {
            line = lines.next_line() => match line {
                Ok(Some(l)) if !l.starts_with("PING") => String::new(),
                Ok(Some(_)) if *mode.borrow() == Mode::Refuses => "-ERR 'Authorization Violation'\r\n".to_owned(),
                Ok(Some(_)) => "PONG\r\n".to_owned(),
                _ => return,
            },
            changed = mode.changed() => match (changed, mode.borrow_and_update().clone()) {
                (Ok(()), Mode::Up("")) => String::new(),
                (Ok(()), Mode::Up(error)) => format!("-ERR '{error}'\r\n"),
                _ => return,
            },
        };
    }
}

#[tokio::test]
async fn a_connection_says_reconnecting_until_its_server_is_back() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    let (addr, server) = fake_nats().await;
    let profile = json!({ "name": "fake", "servers": [format!("nats://{addr}")] });
    tab.call(2, "nats.connect", json!({ "profile": profile }))
        .await;
    let conn = s(&tab.result(2).await["connId"]);
    let status = |e: &Value| e["kind"] == "ConnectionStatus" && e["connId"] == conn.as_str();
    assert_eq!(tab.event(1, status).await["status"], "connected");

    // An error on a healthy connection is told, and the connection stays connected.
    server.send_replace(Mode::Up("Slow Consumer Detected"));
    let told = tab.event(1, status).await;
    assert_eq!(told["status"], "connected", "{told}");
    assert!(
        s(&told["message"]).contains("Slow Consumer Detected"),
        "{told}"
    );

    // The server stops: every failed attempt is told, and none of them says connected.
    server.send_replace(Mode::Down);
    for attempt in 0..5 {
        let told = tab.event(1, status).await;
        assert_eq!(told["status"], "reconnecting", "event {attempt}: {told}");
        assert!(told["message"].is_string(), "{told}");
    }

    // It is back but refuses the login: the client has no connection yet, and keeps trying.
    server.send_replace(Mode::Refuses);
    let refused = tab
        .event(1, |e| {
            assert!(!status(e) || e["status"] == "reconnecting", "{e}");
            status(e) && s(&e["message"]).contains("authorization violation")
        })
        .await;
    assert_eq!(refused["status"], "reconnecting");

    // It takes the login again: connected, by itself, and later errors leave it so.
    server.send_replace(Mode::Up(""));
    tab.event(1, |e| status(e) && e["status"] == "connected")
        .await;
    server.send_replace(Mode::Up("Slow Consumer Detected"));
    assert_eq!(tab.event(1, status).await["status"], "connected");
}

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("no text: {v}"))
        .to_owned()
}
