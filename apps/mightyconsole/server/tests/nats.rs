//! The state of a NATS connection through an outage of its server (DOC-28 OQ 34, TSK-288),
//! against a fake server: the test stops it, starts it again and has it say errors. Then a
//! connection along a path (TSK-118): its TLS, its cluster's other servers, its reconnects and
//! its errors. Real servers are in `nats_lab` and `routes_lab`.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use ambidex::Code;
use serde_json::{Value, json};
use tokio::io::{
    AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _, BufReader,
};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls;

use crate::support::*;

/// What the fake server does now.
#[derive(Clone, PartialEq)]
pub(crate) enum Mode {
    /// Takes every login, and says this error (when not empty) to whoever is connected.
    Up(&'static str),
    /// Drops every connection, old and new. The port stays this test's own.
    Down,
    /// Answers every login with an authorization violation.
    Refuses,
}

pub(crate) async fn fake_nats() -> (SocketAddr, watch::Sender<Mode>) {
    fake_nats_with(None, json!([])).await
}

/// [`fake_nats`] that takes TLS only with `tls`, and tells its clients about the servers `announced`.
async fn fake_nats_with(
    tls: Option<TlsAcceptor>,
    announced: Value,
) -> (SocketAddr, watch::Sender<Mode>) {
    let info = json!({
        "server_id": "FAKE", "server_name": "fake", "version": "2.14.0", "go": "", "host": "127.0.0.1",
        "port": 4222, "headers": true, "max_payload": 1_048_576, "proto": 1, "client_id": 1,
        "tls_required": tls.is_some(), "connect_urls": announced,
    });
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (set, mode) = watch::channel(Mode::Up(""));
    tokio::spawn(async move {
        loop {
            let (mut sock, _) = listener.accept().await.unwrap();
            let (mode, tls, info) = (mode.clone(), tls.clone(), format!("INFO {info}\r\n"));
            tokio::spawn(async move {
                if *mode.borrow() == Mode::Down || sock.write_all(info.as_bytes()).await.is_err() {
                    return;
                }
                match tls {
                    None => client(sock, mode).await,
                    // Refused by the client, its connection just ends.
                    Some(tls) => {
                        if let Ok(sock) = tls.accept(sock).await {
                            client(sock, mode).await;
                        }
                    }
                }
            });
        }
    });
    (addr, set)
}

async fn client(sock: impl AsyncRead + AsyncWrite, mut mode: watch::Receiver<Mode>) {
    if *mode.borrow_and_update() == Mode::Down {
        return;
    }
    let (read, mut write) = tokio::io::split(sock);
    let mut lines = BufReader::new(read).lines();
    let mut answer = String::new();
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

/// A path's proxy: names no machine here can resolve, each mapped to a server of this test.
pub(crate) struct Proxy {
    port: u16,
    pub(crate) names: Arc<Mutex<HashMap<String, SocketAddr>>>,
    /// Every address a client asked for.
    pub(crate) asked: Arc<Mutex<Vec<String>>>,
    /// The whole heads of those requests.
    pub(crate) heads: Arc<Mutex<String>>,
    /// `false` cuts every connection that goes through and refuses new ones.
    pub(crate) up: watch::Sender<bool>,
}

impl Proxy {
    pub(crate) async fn start(names: &[(&str, SocketAddr)]) -> Proxy {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let (up, is_up) = watch::channel(true);
        let proxy = Proxy {
            port: listener.local_addr().unwrap().port(),
            names: Arc::new(Mutex::new(
                names.iter().map(|(n, a)| ((*n).to_owned(), *a)).collect(),
            )),
            asked: Arc::default(),
            heads: Arc::default(),
            up,
        };
        let (names, asked, heads) = (
            Arc::clone(&proxy.names),
            Arc::clone(&proxy.asked),
            Arc::clone(&proxy.heads),
        );
        tokio::spawn(async move {
            while let Ok((client, _)) = listener.accept().await {
                let (names, asked, heads) = (names.clone(), asked.clone(), heads.clone());
                let mut up = is_up.clone();
                tokio::spawn(async move {
                    // Biased: a proxy that is down never answers, not even once.
                    tokio::select! {
                        biased;
                        _ = up.wait_for(|up| !up) => {}
                        () = through(client, names, asked, heads) => {}
                    }
                });
            }
        });
        proxy
    }

    /// The Reached from of a connection that goes through it.
    pub(crate) async fn line(&self, tab: &mut Tab, id: u32) -> Value {
        tab.call(
            id,
            "proxies.create",
            json!({ "name": format!("corp {}", self.port), "owner": { "kind": "personal" },
                    "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": self.port, "tls": false },
                    "line": { "from": { "kind": "server" }, "method": "tcp" } }),
        )
        .await;
        let proxy = tab.result(id).await["id"].clone();
        json!({ "from": { "kind": "proxy", "id": proxy }, "method": "connect" })
    }
}

async fn through(
    mut client: TcpStream,
    names: Arc<Mutex<HashMap<String, SocketAddr>>>,
    asked: Arc<Mutex<Vec<String>>>,
    heads: Arc<Mutex<String>>,
) {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        match client.read_u8().await {
            Ok(byte) => head.push(byte),
            Err(_) => return,
        }
    }
    let head = String::from_utf8(head).unwrap();
    heads.lock().unwrap().push_str(&head);
    let target = head.split_whitespace().nth(1).unwrap().to_owned();
    asked.lock().unwrap().push(target.clone());
    let addr = names.lock().unwrap().get(&target).copied();
    let Some(addr) = addr else {
        let _ = client.write_all(b"HTTP/1.1 502 Bad\r\n\r\n").await;
        return;
    };
    let mut server = TcpStream::connect(addr).await.unwrap();
    let _ = client.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await;
    let _ = tokio::io::copy_bidirectional(&mut client, &mut server).await;
}

/// A CA of the test's own, and what a server shows with a certificate for `names`.
pub(crate) fn tls_for(names: &[&[&str]]) -> (String, Vec<TlsAcceptor>) {
    use rustls::pki_types::{PrivateKeyDer, PrivatePkcs8KeyDer};
    let ca_key = rcgen::KeyPair::generate().unwrap();
    let mut ca = rcgen::CertificateParams::new(Vec::<String>::new()).unwrap();
    ca.is_ca = rcgen::IsCa::Ca(rcgen::BasicConstraints::Unconstrained);
    let ca_pem = ca.self_signed(&ca_key).unwrap().pem();
    let issuer = rcgen::Issuer::new(ca, ca_key);
    let servers = names
        .iter()
        .map(|names| {
            let names: Vec<String> = names.iter().map(|n| (*n).to_owned()).collect();
            let key = rcgen::KeyPair::generate().unwrap();
            let cert = rcgen::CertificateParams::new(names)
                .unwrap()
                .signed_by(&key, &issuer)
                .unwrap();
            let provider = Arc::new(rustls::crypto::ring::default_provider());
            let config = rustls::ServerConfig::builder_with_provider(provider)
                .with_safe_default_protocol_versions()
                .unwrap()
                .with_no_client_auth()
                .with_single_cert(
                    vec![cert.der().clone()],
                    PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key.serialize_der())),
                )
                .unwrap();
            TlsAcceptor::from(Arc::new(config))
        })
        .collect();
    (ca_pem, servers)
}

pub(crate) fn details(err: &ambidex::ErrorPayload) -> Value {
    err.details.clone().unwrap()
}

#[tokio::test]
async fn tls_along_a_path_checks_the_server_s_real_name() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    // The second server's certificate fits the address the client dials (the forwarder's), which
    // must not help it.
    let (ca, mut tls) = tls_for(&[&["nats.internal"], &["localhost", "127.0.0.1"]]);
    let (wrong, _wrong) = fake_nats_with(tls.pop(), json!([])).await;
    let (right, _right) = fake_nats_with(tls.pop(), json!([])).await;
    let proxy = Proxy::start(&[
        ("nats.internal:4222", right),
        ("other.internal:4222", wrong),
    ])
    .await;
    let line = proxy.line(&mut tab, 2).await;
    let profile = |server: &str, tls: Value| json!({ "name": server, "servers": [server], "tls": tls, "line": line });
    let pinned = json!({ "enabled": true, "caPem": ca });

    tab.call(
        3,
        "nats.connect",
        json!({ "profile": profile("nats://nats.internal:4222", pinned.clone()) }),
    )
    .await;
    assert_eq!(tab.result(3).await["server"]["serverName"], "fake");

    // The wrong name, the right name on the wrong CA, and a server that asks for TLS itself.
    let mut other_name = pinned.clone();
    other_name["serverName"] = json!("else.internal");
    for (id, refused) in [
        (4, profile("tls://other.internal:4222", pinned.clone())),
        (5, profile("nats://nats.internal:4222", other_name)),
        (
            6,
            profile("tls://nats.internal:4222", json!({ "enabled": true })),
        ),
        (
            7,
            profile("nats://other.internal:4222", json!({ "enabled": false })),
        ),
    ] {
        tab.call(id, "nats.connect", json!({ "profile": refused }))
            .await;
        let err = tab.error(id, Code::Unavailable).await;
        assert_eq!(details(&err)["kind"], "Tls", "{id}: {}", err.message);
        assert!(!err.message.contains("127.0.0.1:"), "{id}: {}", err.message);
    }
    // The name the profile gives is the one checked, on a path too.
    let mut named = pinned.clone();
    named["serverName"] = json!("localhost");
    tab.call(
        8,
        "nats.connect",
        json!({ "profile": profile("nats://other.internal:4222", named) }),
    )
    .await;
    tab.result(8).await;
}

#[tokio::test]
async fn a_path_s_outage_is_told_with_its_hop_and_the_client_comes_back_along_it() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    // A server the cluster announces, which nothing may dial.
    let announced = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let elsewhere = announced.local_addr().unwrap().to_string();
    let (addr, server) = fake_nats_with(None, json!([elsewhere])).await;
    let proxy = Proxy::start(&[("b.internal:4222", addr)]).await;
    let line = proxy.line(&mut tab, 2).await;
    // The first server is down: the next one answers, and a Test finds it too.
    let servers = json!(["nats://a.internal:4222", "nats://b.internal:4222"]);
    let profile = json!({ "name": "cluster", "servers": servers, "line": line });
    tab.call(
        3,
        "nats.test",
        json!({ "draft": { "name": "draft", "fields": { "servers": servers }, "secrets": {}, "line": line } }),
    )
    .await;
    tab.result(3).await;
    tab.call(4, "nats.connect", json!({ "profile": profile }))
        .await;
    let conn = s(&tab.result(4).await["connId"]);
    let status = |e: &Value| e["kind"] == "ConnectionStatus" && e["connId"] == conn.as_str();
    assert_eq!(tab.event(1, status).await["status"], "connected");

    // The server ends the connection, and is back.
    server.send_replace(Mode::Down);
    assert_eq!(tab.event(1, status).await["status"], "reconnecting");
    server.send_replace(Mode::Up(""));
    tab.event(1, |e| status(e) && e["status"] == "connected")
        .await;

    // The path breaks under a live connection: what is told names the hop, until it is back.
    proxy.up.send_replace(false);
    let told = tab
        .event(1, |e| {
            assert!(!status(e) || e["status"] == "reconnecting", "{e}");
            status(e) && s(&e["message"]).contains("through route corp")
        })
        .await;
    assert!(s(&told["message"]).contains("httpConnect"), "{told}");
    proxy.up.send_replace(true);
    tab.event(1, |e| status(e) && e["status"] == "connected")
        .await;

    // The connection works along the path, and only the profile's servers were asked for.
    tab.call(
        5,
        "nats.core.publish",
        json!({ "connId": conn, "subject": "a.b", "payload": { "codec": "utf8", "text": "x" } }),
    )
    .await;
    tab.result(5).await;
    let asked = proxy.asked.lock().unwrap().clone();
    assert!(asked.contains(&"a.internal:4222".to_owned()), "{asked:?}");
    assert!(
        asked.iter().all(|a| a.ends_with(".internal:4222")),
        "{asked:?}"
    );
    let dialled = tokio::time::timeout(std::time::Duration::from_millis(50), announced.accept());
    assert!(dialled.await.is_err(), "an announced server was dialled");

    // Released: nothing dials the path any more, even from the middle of an outage.
    proxy.up.send_replace(false);
    tab.event(1, |e| status(e) && e["status"] == "reconnecting")
        .await;
    tab.call(6, "nats.disconnect", json!({ "connId": conn }))
        .await;
    tab.result(6).await;
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    let before = proxy.asked.lock().unwrap().len();
    proxy.up.send_replace(true);
    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    assert_eq!(proxy.asked.lock().unwrap().len(), before);

    // Every server unknown to the path: the error names the target, not the loopback address.
    proxy.names.lock().unwrap().clear();
    tab.call(7, "nats.connect", json!({ "profile": profile }))
        .await;
    let err = tab.error(7, Code::Unavailable).await;
    let details = details(&err);
    assert_eq!(details["kind"], "Connect", "{details}");
    assert_eq!(details["hop"]["kind"], "target", "{details}");
    assert!(!err.message.contains("127.0.0.1:"), "{}", err.message);
}
