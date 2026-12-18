//! The Schema Registry of a connection goes along the connection's path, for NATS and for Kafka
//! (TSK-298; DOC-23 §4.1, (cx)), against fake registries behind fake proxies: no request is ever
//! dialled from here beside a path, TLS and the credentials are the registry's own, a draft goes
//! its own way, and two connections share no schema. A Kafka connection, and real proxies and SSH
//! hosts: `routes_lab`.

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use ambidex::Code;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

use crate::nats::{Proxy, details, fake_nats, tls_for};
use crate::support::*;

/// Both tools with a registry: their connect profile needs nothing else here.
const TOOLS: [&str; 2] = ["nats", "kafka"];

/// A registry with one Avro subject, `orders-value`, whose record has the one string field `field`.
struct Registry {
    addr: SocketAddr,
    /// The head of every request; "(connection)" for one that sent none yet.
    heads: Arc<Mutex<Vec<String>>>,
}

impl Registry {
    async fn start(field: &'static str, tls: Option<TlsAcceptor>) -> Registry {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let heads = Arc::new(Mutex::new(Vec::new()));
        let seen = Arc::clone(&heads);
        tokio::spawn(async move {
            while let Ok((sock, _)) = listener.accept().await {
                seen.lock().unwrap().push("(connection)".to_owned());
                let (seen, tls) = (Arc::clone(&seen), tls.clone());
                tokio::spawn(async move {
                    match tls {
                        None => answer(sock, field, seen).await,
                        Some(tls) => {
                            if let Ok(sock) = tls.accept(sock).await {
                                answer(sock, field, seen).await;
                            }
                        }
                    }
                });
            }
        });
        Registry { addr, heads }
    }

    /// The requests since the last call, as `GET /path`; a connection alone counts too.
    fn asked(&self) -> Vec<String> {
        std::mem::take(&mut *self.heads.lock().unwrap())
            .into_iter()
            .map(|h| h.split(" HTTP").next().unwrap().to_owned())
            .filter(|h| h != "(connection)")
            .collect()
    }

    fn untouched(&self) {
        let heads = self.heads.lock().unwrap();
        assert!(heads.is_empty(), "dialled straight from here: {heads:?}");
    }
}

async fn answer(
    mut sock: impl AsyncRead + AsyncWrite + Unpin,
    field: &str,
    heads: Arc<Mutex<Vec<String>>>,
) {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        match sock.read_u8().await {
            Ok(byte) => head.push(byte),
            Err(_) => return,
        }
    }
    let head = String::from_utf8(head).unwrap();
    let path = head.split_whitespace().nth(1).unwrap().to_owned();
    heads.lock().unwrap().push(head);
    let schema = json!({ "type": "record", "name": "Order", "fields": [{ "name": field, "type": "string" }] }).to_string();
    let (status, body) = match path.split('?').next().unwrap() {
        "/subjects" => (200, json!(["orders-value"])),
        "/mode" => (200, json!({ "mode": "READWRITE" })),
        "/config" => (200, json!({ "compatibilityLevel": "BACKWARD" })),
        "/schemas/ids/1" => (200, json!({ "schema": schema })),
        "/subjects/orders-value/versions" => (200, json!([1])),
        "/subjects/orders-value/versions/latest" => (
            200,
            json!({ "subject": "orders-value", "version": 1, "id": 1, "schema": schema }),
        ),
        _ => (404, json!({ "error_code": 40403, "message": "not found" })),
    };
    let body = body.to_string();
    let _ = sock
        .write_all(
            format!(
                "HTTP/1.1 {status} X\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}",
                body.len()
            )
            .as_bytes(),
        )
        .await;
    let _ = sock.shutdown().await;
}

async fn setup() -> (TestServer, Tab) {
    let t = start().await;
    let browser = t.browser().await;
    let tab = t.tab(&browser).await;
    (t, tab)
}

/// `messaging.registry.test` of a draft.
fn draft(tool: &str, registry: &Value, line: &Value) -> Value {
    json!({ "tool": tool, "draft": { "name": "d", "fields": { "schemaRegistry": registry }, "secrets": {}, "line": line } })
}

/// Wire-format bytes of schema 1: a record whose one string is "x".
const ORDER: &str = "AAAAAAECeA==";

#[tokio::test]
async fn a_registry_beside_a_path_is_reached_along_it_for_every_use_and_never_from_here() {
    let (_t, mut tab) = setup().await;
    // The registry's address answers from here too, with another registry that nothing may ask:
    // behind the path the same address is the right one.
    let here = Registry::start("wrong", None).await;
    let behind = Registry::start("id", None).await;
    let (nats, _nats) = fake_nats().await;
    let proxy = Proxy::start(&[
        (&here.addr.to_string(), behind.addr),
        ("nats.internal:4222", nats),
    ])
    .await;
    let line = proxy.line(&mut tab, 1).await;
    let registry = json!({ "url": format!("http://{}", here.addr) });

    for (id, tool) in [(2, "nats"), (3, "kafka")] {
        tab.call(id, "messaging.registry.test", draft(tool, &registry, &line))
            .await;
        assert_eq!(tab.result(id).await["mode"], "READWRITE", "{tool}");
        assert_eq!(
            behind.asked(),
            ["GET /subjects", "GET /mode", "GET /config"]
        );
    }

    // Test connection checks the registry's settings; connect keeps its client for every read.
    let profile = json!({ "name": "n", "servers": ["nats://nats.internal:4222"], "schemaRegistry": registry, "line": line });
    tab.call(
        4,
        "nats.test",
        json!({ "draft": { "name": "d", "secrets": {}, "line": line,
                           "fields": { "servers": ["nats://nats.internal:4222"], "schemaRegistry": registry } } }),
    )
    .await;
    tab.result(4).await;
    tab.call(5, "nats.connect", json!({ "profile": profile }))
        .await;
    let conn = tab.result(5).await["connId"].clone();
    let by_subject = json!({ "registry": { "subject": "orders-value", "version": "latest" } });
    let encode = json!({ "connId": conn, "part": "value",
                         "payload": { "codec": "avro", "text": r#"{"id":"x"}"#, "schema": by_subject, "wireFormat": "confluent" } });
    let decode = |bytes: &str| json!({ "connId": conn, "part": "value", "bytes": bytes, "choice": { "codec": "avro" } });
    for (id, procedure, input, asked) in [
        (6, "messaging.encode", encode, true),
        (7, "messaging.decode", decode(ORDER), false),
        (
            8,
            "messaging.schemas.inspect",
            json!({ "connId": conn, "schema": by_subject }),
            true,
        ),
        (
            9,
            "messaging.registry.subjects",
            json!({ "connId": conn }),
            true,
        ),
        (
            10,
            "messaging.registry.versions",
            json!({ "connId": conn, "subject": "orders-value" }),
            true,
        ),
        (
            11,
            "messaging.registry.set",
            json!({ "connId": conn }),
            false,
        ),
        // The stored registry's own client now, with nothing cached.
        (12, "messaging.decode", decode(ORDER), true),
    ] {
        tab.call(id, procedure, input).await;
        let out = tab.result(id).await;
        assert_eq!(!behind.asked().is_empty(), asked, "{procedure}: {out}");
        if procedure == "messaging.encode" {
            assert_eq!(out["bytes"], ORDER, "{out}");
        }
        if procedure == "messaging.decode" {
            assert_eq!(out["json"], json!({ "id": "x" }), "{out}");
        }
    }

    // The path fails: every use says where, and nothing is tried from here. First the registry is
    // not found behind the proxy, then the proxy is down.
    proxy.names.lock().unwrap().clear();
    for (id, hop, kind) in [(20, 1, "target"), (30, 0, "httpConnect")] {
        for (id, procedure, input) in [
            (id, "messaging.registry.subjects", json!({ "connId": conn })),
            (
                id + 1,
                "messaging.schemas.inspect",
                json!({ "connId": conn, "schema": by_subject }),
            ),
            (
                id + 2,
                "messaging.registry.test",
                draft("nats", &registry, &line),
            ),
            (
                id + 3,
                "messaging.registry.test",
                draft("kafka", &registry, &line),
            ),
        ] {
            tab.call(id, procedure, input).await;
            let err = tab.error(id, Code::Unavailable).await;
            let details = details(&err);
            assert_eq!(details["kind"], "Connect", "{procedure}: {details}");
            assert_eq!(details["hop"]["index"], hop, "{procedure}: {details}");
            assert_eq!(details["hop"]["kind"], kind, "{procedure}: {details}");
            assert!(
                err.message.contains("through route corp"),
                "{}",
                err.message
            );
        }
        // A message is still shown, with the reason it is not decoded: schema 2, not cached.
        tab.call(id + 4, "messaging.decode", decode("AAAAAAICeA=="))
            .await;
        let out = tab.result(id + 4).await;
        assert!(
            out["error"]
                .as_str()
                .unwrap()
                .contains("through route corp"),
            "{out}"
        );
        proxy.up.send_replace(false);
    }
    assert!(behind.asked().is_empty());
    here.untouched();
}

#[tokio::test]
async fn tls_and_credentials_along_a_path_are_the_registry_s_own() {
    let (_t, mut tab) = setup().await;
    // The second certificate fits the address the proxy dials, which must not help it.
    let (ca, mut tls) = tls_for(&[&["registry.internal"], &["localhost", "127.0.0.1"]]);
    let (other_ca, _) = tls_for(&[]);
    let wrong = Registry::start("id", tls.pop()).await;
    let right = Registry::start("id", tls.pop()).await;
    let proxy = Proxy::start(&[
        ("registry.internal:8443", right.addr),
        ("other.internal:8443", wrong.addr),
    ])
    .await;
    let line = proxy.line(&mut tab, 1).await;
    let registry = |host: &str, ca: &str, name: Value| {
        json!({ "url": format!("https://{host}:8443"), "auth": "basic", "username": "reader",
                                                               "tls": { "caPem": ca, "serverName": name } })
    };
    let mut id = 2;
    for tool in TOOLS {
        for (registry, works) in [
            (registry("registry.internal", &ca, Value::Null), true),
            (registry("registry.internal", &other_ca, Value::Null), false),
            (registry("other.internal", &ca, Value::Null), false),
            // The name the profile gives is the one checked.
            (registry("other.internal", &ca, json!("localhost")), true),
            (
                registry("registry.internal", &ca, json!("other.internal")),
                false,
            ),
        ] {
            let mut input = draft(tool, &registry, &line);
            input["draft"]["secrets"] = json!({ "schemaRegistry.password": "hunter2" });
            tab.call(id, "messaging.registry.test", input).await;
            if works {
                assert_eq!(tab.result(id).await["subjects"], 1, "{tool} {registry}");
            } else {
                let err = tab.error(id, Code::Unavailable).await;
                assert_eq!(details(&err)["kind"], "Tls", "{tool}: {}", err.message);
            }
            id += 1;
        }
    }
    // The registry is told who asks; the proxy only where to go.
    let heads = right.heads.lock().unwrap().join("\n").to_lowercase();
    assert!(heads.contains("host: registry.internal:8443"), "{heads}");
    assert!(
        heads.contains("authorization: basic cmvhzgvyomh1bnrlcji="),
        "{heads}"
    );
    let told = proxy.heads.lock().unwrap().to_lowercase();
    assert!(
        told.contains("connect registry.internal:8443") && !told.contains("authorization"),
        "{told}"
    );
}

#[tokio::test]
async fn a_draft_s_registry_goes_the_draft_s_way_without_the_stored_password() {
    let (_t, mut tab) = setup().await;
    let here = Registry::start("id", None).await;
    let behind = Registry::start("id", None).await;
    let address = here.addr.to_string();
    let stored = Proxy::start(&[(&address, behind.addr)]).await;
    let edited = Proxy::start(&[(&address, behind.addr)]).await;
    let stored_line = stored.line(&mut tab, 1).await;
    let edited_line = edited.line(&mut tab, 2).await;
    let direct = json!({ "from": { "kind": "server" }, "method": "tcp" });
    let mut id = 3;
    for tool in TOOLS {
        let registry =
            json!({ "url": format!("http://{address}"), "auth": "basic", "username": "reader" });
        tab.call(
            id,
            "profiles.create",
            json!({ "tool": tool, "name": tool, "owner": { "kind": "personal" },
                    "fields": { "schemaRegistry": registry },
                    "secrets": { "schemaRegistry.password": "hunter2" }, "line": stored_line }),
        )
        .await;
        let based_on = tab.result(id).await["id"].clone();
        let test = |line: Option<&Value>, password: Option<&str>| {
            let mut input = draft(tool, &registry, &Value::Null);
            input["basedOn"] = based_on.clone();
            if let Some(line) = line {
                input["draft"]["line"] = line.clone();
            }
            if let Some(password) = password {
                input["draft"]["secrets"] = json!({ "schemaRegistry.password": password });
            }
            input
        };
        // No line in the draft (the registry's sheet), then the stored one: the stored way, with
        // the stored password.
        for line in [None, Some(&stored_line)] {
            id += 1;
            tab.call(id, "messaging.registry.test", test(line, None))
                .await;
            tab.result(id).await;
            assert_eq!(stored.asked.lock().unwrap().len(), 3, "{tool} {line:?}");
            stored.asked.lock().unwrap().clear();
        }
        here.untouched();

        // Another way, not saved yet: the stored password stays here.
        id += 1;
        tab.call(
            id,
            "messaging.registry.test",
            test(Some(&edited_line), None),
        )
        .await;
        let err = tab.error(id, Code::InvalidArgument).await;
        assert_eq!(details(&err)["field"], "schemaRegistry.password");
        assert!(edited.asked.lock().unwrap().is_empty());
        id += 1;
        tab.call(
            id,
            "messaging.registry.test",
            test(Some(&edited_line), Some("typed")),
        )
        .await;
        tab.result(id).await;
        assert_eq!(edited.asked.lock().unwrap().len(), 3, "{tool}");
        edited.asked.lock().unwrap().clear();
        here.untouched();

        // Straight from this server, as before.
        id += 1;
        tab.call(
            id,
            "messaging.registry.test",
            test(Some(&direct), Some("typed")),
        )
        .await;
        tab.result(id).await;
        assert_eq!(here.asked().len(), 3, "{tool}");
        assert!(stored.asked.lock().unwrap().is_empty() && edited.asked.lock().unwrap().is_empty());
        id += 1;
    }
}

#[tokio::test]
async fn connections_that_reach_different_registries_at_one_address_share_no_schema() {
    let (_t, mut tab) = setup().await;
    let (nats, _nats) = fake_nats().await;
    let registry = json!({ "url": "http://registry.internal:8081" });
    let decode = |conn: &Value| json!({ "connId": conn, "part": "value", "bytes": ORDER, "choice": { "codec": "avro" } });
    let mut proxies = Vec::new();
    for (id, field) in [(1, "north"), (11, "south")] {
        let behind = Registry::start(field, None).await;
        let proxy = Proxy::start(&[
            ("registry.internal:8081", behind.addr),
            ("nats.internal:4222", nats),
        ])
        .await;
        let line = proxy.line(&mut tab, id).await;
        tab.call(
            id + 1,
            "profiles.create",
            json!({ "tool": "nats", "name": field, "owner": { "kind": "personal" }, "line": line,
                    "fields": { "servers": ["nats://nats.internal:4222"], "schemaRegistry": registry } }),
        )
        .await;
        let profile = tab.result(id + 1).await;
        tab.call(
            id + 2,
            "nats.connect",
            json!({ "profileId": profile["id"] }),
        )
        .await;
        let conn = tab.result(id + 2).await["connId"].clone();
        tab.call(id + 3, "messaging.decode", decode(&conn)).await;
        let out = tab.result(id + 3).await;
        assert_eq!(out["json"], json!({ field: "x" }), "{out}");
        proxies.push((proxy, line, profile, conn));
    }
    // The first connection's profile takes the second one's way: once it is given its registry as
    // saved, schema 1 is that registry's.
    let (_, _, north, conn) = &proxies[0];
    tab.call(
        21,
        "profiles.update",
        json!({ "id": north["id"], "etag": north["etag"], "line": proxies[1].1 }),
    )
    .await;
    tab.result(21).await;
    tab.call(22, "messaging.registry.set", json!({ "connId": conn }))
        .await;
    tab.result(22).await;
    tab.call(23, "messaging.decode", decode(conn)).await;
    let out = tab.result(23).await;
    assert_eq!(out["json"], json!({ "south": "x" }), "{out}");
}
