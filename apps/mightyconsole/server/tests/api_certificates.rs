//! Certificates of an API (DOC-40 §6.1, TSK-414): TLS settings of single hosts, a client
//! certificate of my own, files that are opened once, and what a changed host takes with it.

use std::sync::Arc;

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair};
use rustls::RootCertStore;
use rustls::pki_types::pem::PemObject as _;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::WebPkiClientVerifier;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

use crate::api_send::echoed;
use crate::support::*;

/// A company of its own: its CA signs its server and its clients.
pub struct Company {
    pub ca: String,
    issuer: Issuer<'static, KeyPair>,
}

impl Company {
    pub fn new() -> Company {
        let key = KeyPair::generate().unwrap();
        let mut ca = CertificateParams::new(Vec::<String>::new()).unwrap();
        ca.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        Company {
            ca: ca.self_signed(&key).unwrap().pem(),
            issuer: Issuer::new(ca, key),
        }
    }

    /// A certificate and its key for `name`.
    pub fn signs(&self, name: &str) -> (String, String) {
        let key = KeyPair::generate().unwrap();
        let mut params = CertificateParams::new(vec![name.to_owned()]).unwrap();
        params.distinguished_name.push(DnType::CommonName, name);
        let cert = params.signed_by(&key, &self.issuer).unwrap();
        (cert.pem(), key.serialize_pem())
    }

    /// TLS for the server `name` that lets in only this company's clients.
    pub fn acceptor(&self, name: &str) -> TlsAcceptor {
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let mut roots = RootCertStore::empty();
        roots
            .add(CertificateDer::from_pem_slice(self.ca.as_bytes()).unwrap())
            .unwrap();
        let clients =
            WebPkiClientVerifier::builder_with_provider(Arc::new(roots), Arc::clone(&provider))
                .build()
                .unwrap();
        let (cert, key) = self.signs(name);
        let config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_client_cert_verifier(clients)
            .with_single_cert(
                vec![CertificateDer::from_pem_slice(cert.as_bytes()).unwrap()],
                PrivateKeyDer::from_pem_slice(key.as_bytes()).unwrap(),
            )
            .unwrap();
        TlsAcceptor::from(Arc::new(config))
    }

    /// A site that lets in only this company's clients and answers whom the certificate names,
    /// `/token` with a token and `/spec` with a spec.
    async fn site(&self, name: &str) -> u16 {
        let acceptor = self.acceptor(name);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let acceptor = acceptor.clone();
                tokio::spawn(async move {
                    let Ok(mut stream) = acceptor.accept(tcp).await else {
                        return;
                    };
                    let subject = {
                        let certs = stream.get_ref().1.peer_certificates().unwrap();
                        let (_, cert) = x509_parser::parse_x509_certificate(&certs[0]).unwrap();
                        cert.subject().to_string()
                    };
                    let mut data = Vec::new();
                    while !data.windows(4).any(|w| w == b"\r\n\r\n") {
                        match stream.read_buf(&mut data).await {
                            Ok(0) | Err(_) => return,
                            Ok(_) => {}
                        }
                    }
                    let head = String::from_utf8_lossy(&data).into_owned();
                    let auth = head
                        .lines()
                        .find_map(|l| l.strip_prefix("authorization: ").map(str::to_owned));
                    let answer = match head.split(' ').nth(1).unwrap() {
                        "/token" => json!({ "access_token": format!("for {subject}"), "expires_in": 3600 }),
                        "/spec" => json!({ "openapi": "3.0.0", "info": { "title": subject, "version": "1" }, "paths": {} }),
                        _ => json!({ "client": subject, "authorization": auth }),
                    }
                    .to_string();
                    let head = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                        answer.len()
                    );
                    let _ = stream.write_all(head.as_bytes()).await;
                    let _ = stream.write_all(answer.as_bytes()).await;
                    let _ = stream.shutdown().await;
                });
            }
        });
        port
    }
}

fn testdata(name: &str) -> String {
    let at = env!("CARGO_MANIFEST_DIR");
    BASE64.encode(std::fs::read(format!("{at}/src/core/client_cert/testdata/{name}")).unwrap())
}

fn get(conn: &Value, environment: &str, scheme: Option<&str>) -> Value {
    let auth = match scheme {
        Some(name) => json!({ "kind": "scheme", "scheme": name }),
        None => json!({ "kind": "none" }),
    };
    json!({ "connId": conn, "environment": environment, "request": { "kind": "request", "name": "r",
        "method": "GET", "path": "/who", "params": [], "headers": [], "auth": auth, "variables": {} } })
}

/// The secrets the API `id` has.
async fn kept(tab: &mut Tab, n: u32, id: &Value) -> Vec<String> {
    tab.call(
        n,
        "secrets.status",
        json!({ "owner": { "kind": "profile", "id": id } }),
    )
    .await;
    let all = tab.result(n).await;
    let all = all["secrets"].as_array().unwrap().iter();
    all.map(|s| s["field"].as_str().unwrap().to_owned())
        .collect()
}

#[tokio::test]
async fn each_host_has_its_own_certificates_and_mine_go_first() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let options = mightyconsole_server::StartOptions {
        audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
        ..mightyconsole_server::StartOptions::default()
    };
    let t = start_with(None, options).await;
    let admin = t.server.store().account_by_username("admin").unwrap();
    let admin = admin.unwrap().principal_id();
    let mut tab = t.tab(&t.browser_as(&admin, &[]).await).await;

    let (one, two) = (Company::new(), Company::new());
    let (a, b) = (one.site("localhost").await, two.site("b.internal").await);
    let ((cert_a, key_a), (cert_b, key_b)) = (one.signs("client-a"), two.signs("client-b"));
    let fields = json!({
        "onServerHost": true,
        "spec": { "link": format!("https://127.0.0.1:{b}/spec") },
        "environments": [
            { "id": "a", "name": "a", "baseUrl": format!("https://localhost:{a}") },
            { "id": "b", "name": "b", "baseUrl": format!("https://127.0.0.1:{b}") },
        ],
        "extraSchemes": [{ "type": "oauth2ClientCredentials", "name": "idp", "clientId": "app",
            "tokenUrl": format!("https://127.0.0.1:{b}/token") }],
        "tls": { "hosts": [
            { "host": "localhost", "caPem": one.ca, "clientCertPem": cert_a },
            { "host": "127.0.0.1", "caPem": two.ca, "serverName": "b.internal", "clientCertPem": cert_b },
            { "host": "*.partner.example" },
        ] },
    });
    let secrets = json!({
        "tls.hosts.localhost.clientKeyPem": key_a,
        "tls.hosts.127.0.0.1.clientKeyPem": key_b,
        "tls.hosts.*.partner.example.pfx": testdata("openssl3-3des.pfx"),
        "tls.hosts.*.partner.example.passphrase": "pfx-test",
        "environments.a.schemes.idp.clientSecret": "client-secret-a",
        "environments.b.schemes.idp.clientSecret": "client-secret-b",
    });
    let profile = |fields: &Value, secrets: &Value| json!({ "tool": "api", "name": "x", "owner": { "kind": "personal" }, "fields": fields, "secrets": secrets });

    // Refused before anything is kept, naming the field.
    for (host, field, value, at) in [
        ("*.partner.example", "passphrase", "nope", "passphrase"),
        ("localhost", "clientKeyPem", key_b.as_str(), "clientKeyPem"),
        ("elsewhere", "clientKeyPem", key_b.as_str(), "elsewhere"),
    ] {
        let mut wrong = secrets.clone();
        wrong[format!("tls.hosts.{host}.{field}")] = json!(value);
        tab.call(1, "profiles.create", profile(&fields, &wrong))
            .await;
        let e = tab.error(1, Code::InvalidArgument).await;
        let details = e.details.clone().unwrap().to_string();
        assert!(details.contains(at), "{details}");
        assert!(!format!("{e:?}").contains("PRIVATE KEY"), "{e:?}");
    }

    tab.call(2, "profiles.create", profile(&fields, &secrets))
        .await;
    let made = tab.result(2).await;
    let id = made["id"].clone();
    let stored = made["fields"]["tls"]["hosts"][2]["clientCertPem"]
        .as_str()
        .unwrap();
    assert!(stored.contains("BEGIN CERTIFICATE") && !stored.contains("KEY"));
    assert_eq!(
        kept(&mut tab, 101, &id).await,
        [
            "environments.a.schemes.idp.clientSecret",
            "environments.b.schemes.idp.clientSecret",
            "tls.hosts.*.partner.example.clientKeyPem",
            "tls.hosts.127.0.0.1.clientKeyPem",
            "tls.hosts.localhost.clientKeyPem",
        ],
        "neither the file nor its passphrase is kept"
    );

    tab.call(3, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(3).await["connId"].clone();
    tab.call(4, "api.spec.sync", json!({ "connId": conn }))
        .await;
    tab.result(4).await;
    let mut n = 10;
    // The token comes from the host of `b`, with that host's certificate.
    for (environment, scheme, client, authorization) in [
        ("a", None, "CN=client-a", Value::Null),
        ("b", None, "CN=client-b", Value::Null),
        (
            "a",
            Some("idp"),
            "CN=client-a",
            json!("Bearer for CN=client-b"),
        ),
    ] {
        n += 1;
        tab.call(n, "api.send.read", get(&conn, environment, scheme))
            .await;
        let got = echoed(&tab.result(n).await);
        assert_eq!(
            got,
            json!({ "client": client, "authorization": authorization })
        );
    }

    // Mine goes before the API's, in its environment only.
    let (cert, key) = one.signs("carol");
    let files = json!({ "certPem": cert, "keyPem": key });
    let mine = json!({ "connId": conn, "environment": "a", "files": files });
    tab.call(20, "api.mine.certificate.set", mine.clone()).await;
    assert_eq!(tab.result(20).await["certificate"]["subject"], "CN=carol");
    tab.call(21, "api.mine.certificate.status", json!({ "connId": conn }))
        .await;
    let status = tab.result(21).await;
    let row = &status["certificates"][0];
    assert_eq!(
        (&row["environment"], &row["certificate"]["subject"]),
        (&json!("a"), &json!("CN=carol"))
    );
    assert!(!status.to_string().contains("PRIVATE KEY"));
    for (n, environment, client) in [(22, "a", "CN=carol"), (23, "b", "CN=client-b")] {
        tab.call(n, "api.send.read", get(&conn, environment, None))
            .await;
        assert_eq!(echoed(&tab.result(n).await)["client"], client);
    }
    let field = json!({ "connId": conn, "field": row["field"], "value": "x" });
    tab.call(24, "api.mine.secrets.set", field.clone()).await;
    tab.error(24, Code::InvalidArgument).await;
    tab.call(25, "api.mine.secrets.remove", field).await;
    assert_eq!(tab.result(25).await["removed"], true);
    tab.call(26, "api.send.read", get(&conn, "a", None)).await;
    assert_eq!(echoed(&tab.result(26).await)["client"], "CN=client-a");

    // The form reads a file before it saves.
    let file = json!({ "pfx": testdata("java.p12"), "passphrase": "pfx-test" });
    tab.call(27, "profiles.certificate", file).await;
    let read = tab.result(27).await;
    assert_eq!(
        (&read["subject"], &read["key"]),
        (&json!("CN=client"), &json!("EC 256"))
    );

    // Another CA for the host of `b`: its key, the credentials of `b`, and the provider's
    // everywhere go; `a`'s key and certificate of mine stay.
    tab.call(30, "api.mine.certificate.set", mine).await;
    tab.result(30).await;
    let mut moved = made["fields"].clone();
    moved["tls"]["hosts"][1]["caPem"] = json!(one.ca);
    let update = json!({ "id": id, "etag": made["etag"], "fields": moved });
    tab.call(31, "profiles.update", update).await;
    let out = tab.result(31).await;
    assert_eq!(out["peopleAffected"], 0);
    assert_eq!(
        kept(&mut tab, 102, &id).await,
        [
            "tls.hosts.*.partner.example.clientKeyPem",
            "tls.hosts.localhost.clientKeyPem"
        ]
    );
    // Its entry gone: the general settings hold for it, and my certificate for it goes.
    let mut gone = moved.clone();
    gone["tls"]["hosts"].as_array_mut().unwrap().remove(0);
    let etag = &out["profile"]["etag"];
    let update = json!({ "id": id, "etag": etag, "fields": gone });
    tab.call(32, "profiles.update", update).await;
    assert_eq!(tab.result(32).await["peopleAffected"], 1);
    assert_eq!(
        kept(&mut tab, 103, &id).await,
        ["tls.hosts.*.partner.example.clientKeyPem"]
    );

    let events = log.entries();
    let with = |note: &str| {
        let all = events.iter().map(|e| format!("{e:?}"));
        all.filter(|e| e.contains(note)).count()
    };
    assert!(with("certificate") > 0);
    let pfx = testdata("openssl3-3des.pfx");
    for secret in ["PRIVATE KEY", "pfx-test", &pfx[..40], "client-secret"] {
        assert_eq!(with(secret), 0, "{secret}");
    }
}
