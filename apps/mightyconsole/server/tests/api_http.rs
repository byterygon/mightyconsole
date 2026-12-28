//! How a send speaks HTTP (DOC-40 §3.3, §6.2, §6.3; TSK-413): the version, compressed answers, and
//! NTLM, which signs in a connection.

use std::convert::Infallible;
use std::sync::{Arc, Mutex};

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use bytes::Bytes;
use http_body_util::{BodyExt as _, Full};
use hyper::body::Incoming;
use hyper::{Request, Response};
use hyper_util::rt::{TokioExecutor, TokioIo};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio_rustls::TlsAcceptor;

use crate::api_send::{echoed, header};
use crate::support::*;
use crate::tree::{direct, forwarding_proxy, from_host, from_proxy, proxy};

/// Answers what it received as JSON; `/v1/long` with too many headers, `/v1/zstd` compressed.
async fn echo(request: Request<Incoming>) -> Result<Response<Full<Bytes>>, Infallible> {
    let path = request.uri().path().to_owned();
    let mut answer = Response::builder().header("content-type", "application/json");
    if path == "/v1/long" {
        for n in 0..40 {
            answer = answer.header(format!("x-{n}"), "v".repeat(8000));
        }
    }
    if path == "/v1/zstd" {
        let body = zstd::encode_all(&br#"{"small":true}"#[..], 3).unwrap();
        let answer = answer.header("content-encoding", "zstd");
        return Ok(answer.body(Full::new(Bytes::from(body))).unwrap());
    }
    let headers: Vec<Value> = request
        .headers()
        .iter()
        .map(|(k, v)| json!([k.as_str(), v.to_str().unwrap()]))
        .collect();
    let said = json!({ "version": format!("{:?}", request.version()), "method": request.method().as_str(),
        "authority": request.uri().authority().map(|a| a.as_str()), "path": path, "headers": headers });
    let body = request.into_body().collect().await.unwrap().to_bytes();
    let mut said = said;
    said["body"] = json!(String::from_utf8_lossy(&body));
    let body = Full::new(Bytes::from(said.to_string()));
    Ok(answer.body(body).unwrap())
}

async fn serve<S>(stream: S, http2: bool)
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
{
    let (io, service) = (TokioIo::new(stream), hyper::service::service_fn(echo));
    if http2 {
        let server = hyper::server::conn::http2::Builder::new(TokioExecutor::new());
        let _ = server.serve_connection(io, service).await;
    } else {
        let server = hyper::server::conn::http1::Builder::new();
        let _ = server.serve_connection(io, service).await;
    }
}

/// A site: over TLS it speaks what the handshake picks out of `offers`, else HTTP/2 when `offers`
/// has it, without being asked.
async fn site(tls: Option<&TlsAcceptor>, offers: &[&str]) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let plain = offers.contains(&"h2");
    let acceptor = tls.map(|a| {
        let mut config = rustls::ServerConfig::clone(a.config());
        config.alpn_protocols = offers.iter().map(|o| o.as_bytes().to_vec()).collect();
        TlsAcceptor::from(Arc::new(config))
    });
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let acceptor = acceptor.clone();
            tokio::spawn(async move {
                let Some(acceptor) = acceptor else {
                    return serve(tcp, plain).await;
                };
                if let Ok(stream) = acceptor.accept(tcp).await {
                    let http2 = stream.get_ref().1.alpn_protocol() == Some(b"h2");
                    serve(stream, http2).await;
                }
            });
        }
    });
    port
}

/// A SOCKS5 proxy without a login (RFC 1928) that joins the client to the address it asked for.
async fn socks_proxy() -> u16 {
    async fn join(mut client: TcpStream) -> std::io::Result<()> {
        let methods = [client.read_u8().await?, client.read_u8().await?][1];
        client.read_exact(&mut vec![0; methods.into()]).await?;
        client.write_all(&[5, 0]).await?;
        let mut head = [0; 4];
        client.read_exact(&mut head).await?;
        let host = if head[3] == 3 {
            let mut name = vec![0; client.read_u8().await?.into()];
            client.read_exact(&mut name).await?;
            String::from_utf8(name).unwrap()
        } else {
            assert_eq!(head[3], 1, "an IPv4 address");
            std::net::Ipv4Addr::from(client.read_u32().await?).to_string()
        };
        let mut upstream = TcpStream::connect((host, client.read_u16().await?)).await?;
        client.write_all(&[5, 0, 0, 1, 0, 0, 0, 0, 0, 0]).await?;
        tokio::io::copy_bidirectional(&mut client, &mut upstream).await?;
        Ok(())
    }
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((client, _)) = listener.accept().await {
            tokio::spawn(join(client));
        }
    });
    port
}

/// An administrator's connection to a new API of their own.
async fn connected(tab: &mut Tab, n: u32, mut profile: Value) -> Value {
    profile["tool"] = json!("api");
    profile["name"] = json!(format!("api {n}"));
    profile["owner"] = json!({ "kind": "personal" });
    profile["fields"]["onServerHost"] = json!(true);
    tab.call(n, "profiles.create", profile).await;
    let id = tab.result(n).await["id"].clone();
    tab.call(n + 1, "api.connect", json!({ "profileId": id }))
        .await;
    tab.result(n + 1).await["connId"].clone()
}

fn asks(conn: &Value, method: &str, path: &str, more: Value) -> Value {
    let mut request = json!({ "kind": "request", "name": "r", "method": method, "path": path, "params": [],
        "headers": [], "auth": { "kind": "none" }, "variables": {} });
    let more = more.as_object().unwrap().clone();
    request.as_object_mut().unwrap().extend(more);
    json!({ "connId": conn, "environment": "dev", "request": request })
}

fn environment(base: String) -> Value {
    json!([{ "id": "dev", "name": "dev", "baseUrl": base }])
}

async fn admin(t: &TestServer) -> Tab {
    let id = t.server.store().account_by_username("admin").unwrap();
    let browser = t.browser_as(&id.unwrap().principal_id(), &[]).await;
    t.tab(&browser).await
}

#[tokio::test]
async fn http_2_is_picked_in_the_handshake_or_chosen_and_the_timeline_names_it() {
    let t = start().await;
    let mut tab = admin(&t).await;
    let (ca, servers) = crate::nats::tls_for(&[&["localhost"]]);
    let both = site(Some(&servers[0]), &["h2", "http/1.1"]).await;
    let old = site(Some(&servers[0]), &["http/1.1"]).await;
    let silent = site(Some(&servers[0]), &[]).await;
    let (plain, plain2) = (site(None, &[]).await, site(None, &["h2"]).await);
    let through = forwarding_proxy().await;
    let through = from_proxy(&proxy(&mut tab, 1, "corp", through, direct()).await);
    let socks = json!({ "name": "socks", "owner": { "kind": "personal" }, "line": direct(),
        "fields": { "kind": "socks5", "host": "127.0.0.1", "port": socks_proxy().await, "tls": false } });
    tab.call(2, "proxies.create", socks).await;
    let socks = from_proxy(&tab.result(2).await["id"]);
    let sshd = crate::docker::lab().await;
    let owner = json!({ "kind": "personal" });
    let ssh = crate::docker::team_host(&sshd, "jump", owner);
    tab.call(3, "sshHosts.create", ssh).await;
    let ssh = from_host(&tab.result(3).await["id"]);
    let direct = None;
    let (one, two) = (
        json!({ "httpVersion": "1.1" }),
        json!({ "httpVersion": "2" }),
    );
    let cases = [
        ("https", both, None, "HTTP/2", direct),
        ("https", both, Some(&one), "HTTP/1.1", direct),
        ("https", both, Some(&two), "HTTP/2", direct),
        ("https", both, None, "HTTP/2", Some(&through)),
        ("https", both, None, "HTTP/2", Some(&socks)),
        ("https", both, None, "HTTP/2", Some(&ssh)),
        ("https", old, None, "HTTP/1.1", direct),
        ("https", silent, None, "HTTP/1.1", direct),
        ("http", plain, None, "HTTP/1.1", direct),
        ("http", plain2, Some(&two), "HTTP/2", direct),
        ("http", plain2, Some(&two), "HTTP/2", Some(&through)),
    ];
    let mut n = 10;
    for (scheme, port, settings, want, line) in cases {
        let mut profile = json!({ "fields": { "tls": { "caPem": ca },
            "environments": environment(format!("{scheme}://localhost:{port}/v1")) } });
        if let Some(line) = line {
            profile["line"] = line.clone();
        }
        let conn = connected(&mut tab, n, profile).await;
        let more = json!({ "settings": settings, "body": { "mediaType": "text/plain", "text": "hello", "form": [] } });
        let request = asks(&conn, "POST", "/a b", more);
        tab.call(n + 2, "api.send.write", request).await;
        let out = tab.result(n + 2).await;
        let case = format!("{scheme} {port} {settings:?} {line:?}: {out}");
        assert_eq!(out["status"], 200, "{case}");
        let line = out["timeline"]["requestLine"].as_str().unwrap();
        assert!(line.starts_with("POST /v1/a%20b"), "{case}");
        assert!(line.ends_with(want), "{case}");
        assert_eq!(out["timeline"]["responseLine"], format!("{want} 200 OK"));
        let got = echoed(&out);
        let http2 = want == "HTTP/2";
        assert_eq!(
            got["version"],
            if http2 { "HTTP/2.0" } else { "HTTP/1.1" },
            "{case}"
        );
        // The address is said once, in the way of each version.
        let host = format!("localhost:{port}");
        assert_eq!(header(&got, "host").is_some(), !http2, "{case}");
        if http2 {
            assert_eq!(got["authority"], host, "{case}");
        }
        assert_eq!(got["body"], "hello", "{case}");
        n += 3;
    }

    // Chosen and not offered: said, never sent as something else.
    for port in [old, silent] {
        let environments = environment(format!("https://localhost:{port}/v1"));
        let profile = json!({ "fields": { "tls": { "caPem": ca }, "environments": environments } });
        let conn = connected(&mut tab, n, profile).await;
        let request = asks(&conn, "GET", "/a", json!({ "settings": two }));
        tab.call(n + 2, "api.send.read", request).await;
        tab.error(n + 2, Code::Unavailable).await;
        n += 3;
    }

    // The limit on headers holds, and a compressed answer is asked for only when wanted.
    let environments = environment(format!("https://localhost:{both}/v1"));
    let profile = json!({ "fields": { "tls": { "caPem": ca }, "environments": environments } });
    let conn = connected(&mut tab, n, profile).await;
    tab.call(
        n + 2,
        "api.send.read",
        asks(&conn, "GET", "/long", json!({})),
    )
    .await;
    let e = tab.error(n + 2, Code::Unavailable).await;
    assert!(e.message.contains("http2 error: stream error"), "{e:?}");
    for (id, on, want) in [
        (n + 3, false, None),
        (n + 4, true, Some("gzip, deflate, br, zstd")),
    ] {
        let settings = json!({ "settings": { "acceptCompressed": on } });
        tab.call(id, "api.send.read", asks(&conn, "GET", "/a", settings))
            .await;
        let got = echoed(&tab.result(id).await);
        assert_eq!(header(&got, "accept-encoding"), want);
    }
    tab.call(
        n + 5,
        "api.send.read",
        asks(&conn, "GET", "/zstd", json!({})),
    )
    .await;
    let out = tab.result(n + 5).await;
    assert_eq!(out["body"]["decoded"], "zstd");
    assert_eq!(echoed(&out), json!({ "small": true }));
}

/// One request read off `tcp`: its head and its body.
async fn read_one(tcp: &mut TcpStream) -> Option<(String, String)> {
    let mut data = Vec::new();
    let mut byte = [0u8; 1];
    while !data.ends_with(b"\r\n\r\n") {
        if tcp.read(&mut byte).await.ok()? == 0 {
            return None;
        }
        data.push(byte[0]);
    }
    let head = String::from_utf8(data).unwrap();
    let length = head
        .lines()
        .find_map(|l| l.strip_prefix("content-length: "))
        .map_or(0, |v| v.trim().parse().unwrap());
    let mut body = vec![0; length];
    tcp.read_exact(&mut body).await.ok()?;
    Some((head, String::from_utf8(body).unwrap()))
}

/// The API's message: version 2 with the domain `CORP` and no time.
fn challenge() -> String {
    let mut out = b"NTLMSSP\0\x02\0\0\0\0\0\0\0\0\0\0\0".to_vec();
    out.extend(0x0088_8205u32.to_le_bytes());
    out.extend(*b"12345678");
    out.extend([0; 8]);
    let info: Vec<u8> = [2u8, 0, 8, 0]
        .into_iter()
        .chain("CORP".encode_utf16().flat_map(u16::to_le_bytes))
        .chain([0; 4])
        .collect();
    out.extend([info.len() as u8, 0, info.len() as u8, 0, 48, 0, 0, 0]);
    out.extend(info);
    BASE64.encode(out)
}

type Seen = Arc<Mutex<Vec<(usize, String, String)>>>;

/// An API that signs in with NTLM. `/v1/drops` closes after its challenge, `/v1/open` asks nobody.
async fn ntlm_site() -> (u16, Seen) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Seen::default();
    let keep = Arc::clone(&seen);
    tokio::spawn(async move {
        let mut number = 0;
        while let Ok((mut tcp, _)) = listener.accept().await {
            number += 1;
            let keep = Arc::clone(&keep);
            tokio::spawn(async move {
                while let Some((head, body)) = read_one(&mut tcp).await {
                    keep.lock()
                        .unwrap()
                        .push((number, head.clone(), body.clone()));
                    let message = head
                        .lines()
                        .find_map(|l| l.strip_prefix("authorization: NTLM "))
                        .map(|v| BASE64.decode(v).unwrap()[8]);
                    let (drops, open) = (head.contains("/v1/drops"), head.contains("/v1/open"));
                    let answer = match message {
                        Some(1) if !open => format!(
                            "HTTP/1.1 401 Unauthorized\r\nwww-authenticate: NTLM {}\r\ncontent-length: 4\r\n\r\nwait",
                            challenge()
                        ),
                        // What was sent comes back, the credential with it.
                        _ => format!(
                            "HTTP/1.1 200 OK\r\ncontent-length: {}\r\n\r\n{head}{body}",
                            head.len() + body.len()
                        ),
                    };
                    tcp.write_all(answer.as_bytes()).await.unwrap();
                    if drops {
                        return;
                    }
                }
            });
        }
    });
    (port, seen)
}

#[tokio::test]
async fn ntlm_signs_in_one_connection_and_shows_nothing_of_it() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let options = mightyconsole_server::StartOptions {
        audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
        ..mightyconsole_server::StartOptions::default()
    };
    let t = start_with(None, options).await;
    let mut tab = admin(&t).await;
    let (port, seen) = ntlm_site().await;
    let password = format!("pw-{}", "n".repeat(12));
    let profile = json!({
        "fields": { "environments": environment(format!("http://127.0.0.1:{port}/v1")),
            "extraSchemes": [{ "type": "ntlm", "name": "win", "workstation": "WS1" }] },
        "secrets": { "environments.dev.schemes.win.username": "CORP\\ntlm-user",
                     "environments.dev.schemes.win.password": password } });
    let conn = connected(&mut tab, 1, profile).await;
    tab.call(
        3,
        "api.prefs.set",
        json!({ "connId": conn, "historyBodies": true }),
    )
    .await;
    tab.result(3).await;
    let request = |path: &str| {
        // HTTP/2 is chosen in vain: it shares a connection.
        let more = json!({ "auth": { "kind": "scheme", "scheme": "win" }, "settings": { "httpVersion": "2" },
            "headers": [{ "name": "Authorization", "value": "typed" }],
            "body": { "mediaType": "text/plain", "text": "hello", "form": [] } });
        asks(&conn, "POST", path, more)
    };
    tab.call(4, "api.send.write", request("/a")).await;
    let out = tab.result(4).await;
    assert_eq!(out["status"], 200, "{out}");
    assert_eq!(out["replaced"], json!(["Authorization"]));
    let got = std::mem::take(&mut *seen.lock().unwrap());
    let sent: Vec<(usize, &str)> = got.iter().map(|(n, _, b)| (*n, b.as_str())).collect();
    assert_eq!(
        sent,
        [(1, ""), (1, "hello")],
        "one connection, the body once"
    );
    let last = got[1]
        .1
        .lines()
        .find_map(|l| l.strip_prefix("authorization: NTLM "))
        .unwrap()
        .to_owned();
    let message = BASE64.decode(&last).unwrap();
    let wide = |text: &str| -> Vec<u8> { text.encode_utf16().flat_map(u16::to_le_bytes).collect() };
    for part in ["CORP", "ntlm-user", "WS1"] {
        let part = wide(part);
        assert!(message.windows(part.len()).any(|w| w == part));
    }
    let hidden = "NTLM •••";
    assert_eq!(
        out["timeline"]["handshake"],
        json!([
            format!("Authorization: {hidden}"),
            format!("401 WWW-Authenticate: {hidden}"),
            format!("Authorization: {hidden}")
        ])
    );
    assert!(
        out["timeline"]["requestLine"]
            .as_str()
            .unwrap()
            .ends_with("HTTP/1.1")
    );
    let timeline = out["timeline"].to_string();
    let audited = format!("{:?}", log.entries());
    assert!(audited.contains(r#""auth""#) && audited.contains(r#""ntlm""#));
    tab.call(5, "api.history.list", json!({ "connId": conn }))
        .await;
    let entry = tab.result(5).await["entries"][0]["id"].clone();
    tab.call(6, "api.history.get", json!({ "connId": conn, "id": entry }))
        .await;
    let kept = tab.result(6).await;
    let body = BASE64.decode(kept["bodyBase64"].as_str().unwrap()).unwrap();
    let body = String::from_utf8(body).unwrap();
    assert!(body.contains("authorization"), "{body}");
    let kept = kept.to_string();
    for text in [&timeline, &audited, &kept, &body] {
        for leak in ["ntlm-user", password.as_str(), last.as_str()] {
            assert!(!text.contains(leak), "{leak} in {text}");
        }
    }

    // It asks nobody to sign in: the body still gets there.
    tab.call(7, "api.send.write", request("/open")).await;
    let out = tab.result(7).await;
    assert_eq!(out["timeline"]["handshake"], json!([]));
    let got = std::mem::take(&mut *seen.lock().unwrap());
    assert_eq!(got.last().unwrap().2, "hello");
    assert!(!got.last().unwrap().1.contains("authorization"));

    tab.call(8, "api.send.write", request("/drops")).await;
    let e = tab.error(8, Code::Unavailable).await;
    assert!(e.message.contains("must keep it open"), "{e:?}");
}
