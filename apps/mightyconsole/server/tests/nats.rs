//! The state of a NATS connection through an outage of its server (DOC-28 OQ 34, TSK-288),
//! against a fake server: the test stops it, starts it again and has it say errors. Real servers
//! are in `nats_lab`.

use std::net::SocketAddr;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio::task::JoinSet;

use crate::support::*;

/// Serves NATS's handshake on `addr` until the set is shut down. `refuse` answers every login with
/// an authorization violation; a text sent on `errors` goes to the open connections as `-ERR`.
async fn nats(
    addr: SocketAddr,
    refuse: bool,
    errors: watch::Receiver<String>,
) -> (SocketAddr, JoinSet<()>) {
    let listener = TcpListener::bind(addr).await.unwrap();
    let addr = listener.local_addr().unwrap();
    let mut serving = JoinSet::new();
    serving.spawn(async move {
        let mut open = JoinSet::new();
        loop {
            let (sock, _) = listener.accept().await.unwrap();
            open.spawn(client(sock, addr.port(), refuse, errors.clone()));
        }
    });
    (addr, serving)
}

async fn client(sock: TcpStream, port: u16, refuse: bool, mut errors: watch::Receiver<String>) {
    let (read, mut write) = sock.into_split();
    let mut lines = BufReader::new(read).lines();
    let info = json!({
        "server_id": "FAKE", "server_name": "fake", "version": "2.14.0", "go": "", "host": "127.0.0.1",
        "port": port, "headers": true, "max_payload": 1_048_576, "proto": 1, "client_id": 1
    });
    if write
        .write_all(format!("INFO {info}\r\n").as_bytes())
        .await
        .is_err()
    {
        return;
    }
    errors.mark_unchanged();
    loop {
        let answer = tokio::select! {
            line = lines.next_line() => match line {
                Ok(Some(l)) if l.starts_with("PING") && refuse => "-ERR 'Authorization Violation'\r\n".to_owned(),
                Ok(Some(l)) if l.starts_with("PING") => "PONG\r\n".to_owned(),
                Ok(Some(_)) => continue,
                _ => return,
            },
            Ok(()) = errors.changed() => format!("-ERR '{}'\r\n", *errors.borrow()),
        };
        if write.write_all(answer.as_bytes()).await.is_err()
            || (refuse && answer.starts_with("-ERR"))
        {
            return;
        }
    }
}

#[tokio::test]
async fn a_connection_says_reconnecting_until_its_server_is_back() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    let (say, errors) = watch::channel(String::new());
    let (addr, mut serving) = nats("127.0.0.1:0".parse().unwrap(), false, errors.clone()).await;
    let profile = json!({ "name": "fake", "servers": [format!("nats://{addr}")] });
    tab.call(2, "nats.connect", json!({ "profile": profile }))
        .await;
    let conn = s(&tab.result(2).await["connId"]);
    let status = |e: &Value| e["kind"] == "ConnectionStatus" && e["connId"] == conn.as_str();
    assert_eq!(tab.event(1, status).await["status"], "connected");

    // An error on a healthy connection is told, and the connection stays connected.
    say.send("Slow Consumer Detected".to_owned()).unwrap();
    let told = tab.event(1, status).await;
    assert_eq!(told["status"], "connected", "{told}");
    assert!(
        s(&told["message"]).contains("Slow Consumer Detected"),
        "{told}"
    );

    // The server stops: every failed attempt is told, and none of them says connected.
    serving.shutdown().await;
    for attempt in 0..5 {
        let told = tab.event(1, status).await;
        assert_eq!(told["status"], "reconnecting", "event {attempt}: {told}");
        assert!(told["message"].is_string(), "{told}");
    }

    // It is back but refuses the login: the client has no connection yet, and keeps trying.
    let (_, mut serving) = nats(addr, true, errors.clone()).await;
    let refused = tab
        .event(1, |e| {
            assert!(!status(e) || e["status"] == "reconnecting", "{e}");
            status(e) && s(&e["message"]).contains("authorization violation")
        })
        .await;
    assert_eq!(refused["status"], "reconnecting");

    // It takes the login again: connected, by itself, and later errors leave it so.
    serving.shutdown().await;
    let (_, _serving) = nats(addr, false, errors).await;
    tab.event(1, |e| status(e) && e["status"] == "connected")
        .await;
    say.send("Slow Consumer Detected".to_owned()).unwrap();
    assert_eq!(tab.event(1, status).await["status"], "connected");
}

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("no text: {v}"))
        .to_owned()
}
