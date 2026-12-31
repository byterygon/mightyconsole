//! gRPC calls (DOC-41 §8.2) against the API of [`crate::api_grpc`]: unary as a send, streaming on
//! the open connection, and that each leaves on the API client's own connection.

use std::io::{Read as _, Write as _};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Duration;

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use bytes::Bytes;
use hyper::body::Frame;
use hyper::header::HeaderMap;
use prost::Message as _;
use prost_reflect::{DescriptorPool, DynamicMessage};
use security_types::Outcome;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use crate::api_grpc::{
    Asked, Bench, ITEM, Out, Reflects, connect, fields, frame, shop, shop_files, status, synced,
    uploaded,
};
use crate::api_live::{Lines, until};
use crate::api_send::{echoed, person};
use crate::support::*;

const TOKEN: &str = "grpc-token-1234";
const PIN: &str = "s3cret-pin";

static POOL: LazyLock<DescriptorPool> = LazyLock::new(|| {
    // With the well-known types, which the files do not hold.
    let mut pool = DescriptorPool::global();
    pool.add_file_descriptor_protos(shop_files("")).unwrap();
    pool
});

/// The bytes of a `shop.v1` message.
fn bytes(name: &str, json: Value) -> Vec<u8> {
    let of = POOL.get_message_by_name(&format!("shop.v1.{name}"));
    let message = DynamicMessage::deserialize(of.unwrap(), json).unwrap();
    message.encode_to_vec()
}

fn read(name: &str, bytes: &[u8]) -> DynamicMessage {
    let of = POOL.get_message_by_name(&format!("shop.v1.{name}"));
    DynamicMessage::decode(of.unwrap(), bytes).unwrap()
}

fn id_of(name: &str, bytes: &[u8]) -> String {
    let message = read(name, bytes);
    let id = message.get_field_by_name("id").unwrap();
    id.as_str().unwrap().to_owned()
}

fn zipped(message: &[u8]) -> Vec<u8> {
    let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    gz.write_all(message).unwrap();
    gz.finish().unwrap()
}

/// `message` in a frame that says it is compressed.
fn zipped_frame(message: &[u8]) -> Bytes {
    let mut out = frame(&zipped(message)).to_vec();
    out[0] = 1;
    out.into()
}

/// A part of an answer.
#[derive(Clone)]
enum Part {
    Data(Bytes),
    Trailers(u32),
    End(HeaderMap),
}

type Headers = &'static [(&'static str, &'static str)];

/// What the API does with a call.
#[derive(Clone, Default)]
enum How {
    /// As its service says; [`shop_answer`].
    #[default]
    Shop,
    /// These headers and parts, whatever it is asked. It then ends without a word.
    Says(Vec<(&'static str, &'static str)>, Vec<Part>),
    /// Nothing, as long as it is asked.
    Quiet,
}

#[derive(Clone, Default)]
pub struct Calls {
    how: Arc<Mutex<How>>,
    /// The messages it got.
    sent: Arc<Mutex<Vec<Vec<u8>>>>,
    /// Calls that are not over.
    open: Arc<AtomicUsize>,
    /// Messages it could write.
    wrote: Arc<AtomicUsize>,
}

struct Open(Arc<AtomicUsize>);

impl Drop for Open {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Calls {
    fn says(&self, headers: Headers, parts: Vec<Part>) {
        *self.how.lock().unwrap() = How::Says(headers.to_vec(), parts);
    }

    fn as_a_shop(&self) {
        *self.how.lock().unwrap() = How::Shop;
    }

    fn open(&self) -> usize {
        self.open.load(Ordering::SeqCst)
    }

    pub fn answer(
        &self,
        path: &str,
        headers: &HeaderMap,
        mut asked: Asked,
        to: Out,
        out: &mut HeaderMap,
    ) {
        if let Some(token) = headers.get("authorization") {
            out.insert("x-echo", token.clone());
        }
        let zip = headers.get("grpc-encoding").is_some_and(|v| v == "gzip");
        if zip {
            out.insert("grpc-encoding", "gzip".parse().unwrap());
        }
        self.open.fetch_add(1, Ordering::SeqCst);
        let (own, open) = (self.clone(), Open(Arc::clone(&self.open)));
        let method = path.rsplit('/').next().unwrap().to_owned();
        let how = self.how.lock().unwrap().clone();
        if let How::Says(headers, _) = &how {
            for (name, value) in headers {
                out.insert(*name, value.parse().unwrap());
            }
        }
        let refused = headers
            .get("authorization")
            .is_some_and(|v| v == "Bearer tok-1");
        tokio::spawn(async move {
            let _open = open;
            match how {
                How::Shop if refused => {
                    let _ = to.send(status(16, "the token is old")).await;
                }
                How::Shop => own.shop_answer(&method, zip, &mut asked, &to).await,
                How::Quiet => to.closed().await,
                How::Says(_, parts) => {
                    for part in parts {
                        let part = match part {
                            Part::Data(bytes) => Frame::data(bytes),
                            Part::Trailers(code) => status(code, ""),
                            Part::End(trailers) => Frame::trailers(trailers),
                        };
                        if to.send(part).await.is_err() {
                            return;
                        }
                    }
                }
            }
        });
    }

    async fn next(&self, zip: bool, asked: &mut Asked) -> Option<Vec<u8>> {
        let message = asked.next().await?;
        let mut plain = Vec::new();
        match zip {
            true => {
                let mut from = flate2::read::GzDecoder::new(&*message);
                from.read_to_end(&mut plain).unwrap();
            }
            false => plain = message,
        }
        self.sent.lock().unwrap().push(plain.clone());
        Some(plain)
    }

    /// `Get` gives the item asked for, `Watch` as many as its id says, `Add` counts and `Talk`
    /// repeats.
    async fn shop_answer(&self, method: &str, zip: bool, asked: &mut Asked, to: &Out) {
        let framed = |message: Vec<u8>| match zip {
            true => Frame::data(zipped_frame(&message)),
            false => Frame::data(frame(&message)),
        };
        let item =
            |id: &str| json!({ "id": id, "priceCents": "9007199254740993", "size": "SMALL" });
        match method {
            "Get" => {
                let Some(message) = self.next(zip, asked).await else {
                    return;
                };
                let id = id_of("GetRequest", &message);
                if id == "none" {
                    let _ = to.send(not_found()).await;
                    return;
                }
                let _ = to.send(framed(bytes("Item", item(&id)))).await;
            }
            "Watch" => {
                let Some(message) = self.next(zip, asked).await else {
                    return;
                };
                let id = id_of("GetRequest", &message);
                let (count, size) = id.split_once('x').unwrap();
                let id = "i".repeat(size.parse().unwrap());
                for _ in 0..count.parse().unwrap() {
                    if to.send(framed(bytes("Item", item(&id)))).await.is_err() {
                        return;
                    }
                    self.wrote.fetch_add(1, Ordering::SeqCst);
                }
            }
            "Add" => {
                let mut count = 0;
                while self.next(zip, asked).await.is_some() {
                    count += 1;
                }
                let _ = to
                    .send(framed(bytes("Summary", json!({ "count": count }))))
                    .await;
            }
            _ => {
                while let Some(message) = self.next(zip, asked).await {
                    if to.send(framed(message)).await.is_err() {
                        return;
                    }
                }
            }
        }
        let _ = to.send(status(0, "")).await;
    }
}

/// `NOT_FOUND` with two details, one of a type the schema does not have.
fn not_found() -> Frame<Bytes> {
    let any = |name: &str, value: Vec<u8>| prost_types::Any {
        type_url: format!("type.googleapis.com/{name}"),
        value,
    };
    // google.rpc.Status: its details are field 3.
    let mut details = Vec::new();
    for any in [
        any("shop.v1.Summary", bytes("Summary", json!({ "count": 3 }))),
        any("other.Thing", vec![1, 2]),
        any("other.Thing", format!("\u{1}{TOKEN}").into_bytes()),
    ] {
        prost::encoding::message::encode(3, &any, &mut details);
    }
    let mut frame = status(5, &format!("no%20such item {TOKEN}"))
        .into_trailers()
        .unwrap();
    let details = BASE64.encode(details).parse().unwrap();
    frame.insert("grpc-status-details-bin", details);
    frame.insert("x-note", TOKEN.parse().unwrap());
    let hidden = BASE64.encode(format!("in {TOKEN}")).parse().unwrap();
    frame.insert("x-note-bin", hidden);
    Frame::trailers(frame)
}

fn call(conn: &Value, method: &str, message: Value, more: Value) -> Value {
    let mut input = json!({ "connId": conn, "environment": "dev", "request": { "kind": "request",
        "name": "g", "protocol": "grpc", "method": "POST", "path": format!("/shop.v1.Shop/{method}"),
        "params": [], "headers": [], "auth": { "kind": "none" }, "variables": {},
        "body": { "mediaType": "application/json", "text": message.to_string(), "form": [] } } });
    for (k, v) in more.as_object().unwrap() {
        match k.as_str() {
            "environment" | "protectedConfirmed" => input[k] = v.clone(),
            _ => input["request"][k] = v.clone(),
        }
    }
    input
}

async fn sent(tab: &mut Tab, n: u32, input: Value) -> Value {
    tab.call(n, "api.send.write", input).await;
    tab.result(n).await
}

/// A bench whose shop has its schema, a token and a protected environment beside `dev`.
async fn ready() -> (Bench, crate::api_grpc::Api, Value, Value) {
    let mut b = Bench::start().await;
    let api = crate::api_grpc::Api::start(None).await;
    api.reflects(Reflects::On("v1", shop_files(""), Vec::new()));
    let url = format!("http://127.0.0.1:{}", api.port);
    let mut f = fields(&url);
    let prod = json!({ "id": "prod", "name": "production", "baseUrl": "http://127.0.0.1:9",
        "grpcUrl": url, "protected": true });
    let bare = json!({ "id": "bare", "name": "bare", "baseUrl": "http://127.0.0.1:9" });
    f["environments"]
        .as_array_mut()
        .unwrap()
        .extend([prod, bare]);
    f["extraSchemes"] = json!([{ "type": "bearer", "name": "bearerAuth" },
        { "type": "apiKey", "name": "inQuery", "in": "query", "key": "k" },
        { "type": "digest", "name": "digest" }]);
    let secrets = json!({ "secrets": { "environments.dev.schemes.bearerAuth.token": TOKEN,
        "environments.dev.schemes.inQuery.value": "in-the-query",
        "environments.dev.schemes.digest.username": "u",
        "environments.dev.schemes.digest.password": "digest-password" } });
    let (id, conn) = b.api(1, f, secrets).await;
    assert_eq!(synced(&mut b.admin, 3, &conn).await["version"], 1);
    (b, api, json!(id), conn)
}

#[tokio::test]
async fn a_unary_call_answers_with_its_message_and_how_it_ended() {
    let (mut b, api, id, _) = ready().await;
    let mut op = person(&b.t, &mut b.admin, 10, "human:oidc:op", "operator").await;
    let conn = connect(&mut op, 1, id.as_str().unwrap()).await;
    let more = json!({ "auth": { "kind": "scheme", "scheme": "bearerAuth" },
        "variables": { "item": "a-7" },
        "headers": [{ "name": "x-note", "value": "n" }, { "name": "x-raw-bin", "value": "AQI" }] });
    let input = call(&conn, "Get", json!({ "id": "{{item}}" }), more.clone());
    let out = sent(&mut op, 2, input).await;
    assert_eq!(
        echoed(&out),
        json!({ "id": "a-7", "priceCents": "9007199254740993", "size": "SMALL" }),
        "{out}"
    );
    assert_eq!(out["grpc"]["status"]["code"], 0);
    assert_eq!(out["grpc"]["status"]["name"], "OK");
    assert_eq!(out["grpc"]["problem"], Value::Null);
    assert_eq!(
        (&out["live"], &out["inHistory"]),
        (&Value::Null, &json!(true))
    );
    let got = api.called().pop().unwrap();
    assert_eq!(got.path, "/shop.v1.Shop/Get");
    let header = |name: &str| {
        got.headers
            .get(name)
            .map(|v| v.to_str().unwrap().to_owned())
    };
    for (name, want) in [
        ("authorization", format!("Bearer {TOKEN}")),
        ("x-note", "n".into()),
        ("x-raw-bin", "AQI".into()),
        ("te", "trailers".into()),
        ("content-type", "application/grpc".into()),
    ] {
        assert!(
            header(name).is_some_and(|v| v.starts_with(&want)),
            "{name}: {got:?}"
        );
    }
    assert!(header("grpc-timeout").is_some() && header("accept-encoding").is_none());
    // The API repeats the token in its headers.
    assert!(out.to_string().contains("x-echo") && !out.to_string().contains(TOKEN));

    // A status that is not OK, its details and its trailers.
    let input = call(&conn, "Get", json!({ "id": "none" }), more);
    let out = sent(&mut op, 3, input).await;
    let grpc = &out["grpc"];
    assert_eq!(grpc["status"]["name"], "NOT_FOUND", "{out}");
    assert_eq!(grpc["status"]["message"], "no such item •••");
    let details = &grpc["status"]["details"];
    assert_eq!(details[0]["type"], "type.googleapis.com/shop.v1.Summary");
    let json: Value = serde_json::from_str(details[0]["json"].as_str().unwrap()).unwrap();
    assert_eq!(json, json!({ "count": 3 }));
    assert_eq!(
        (&details[1]["json"], &details[1]["base64"]),
        (&Value::Null, &json!("AQI="))
    );
    assert_eq!(details[2]["base64"], "•••");
    let trailers = grpc["trailers"].as_array().unwrap();
    let trailer = |name: &str| {
        let found = trailers.iter().find(|t| t["name"] == name);
        found.map(|t| t["value"].clone())
    };
    assert_eq!(trailer("x-note-bin"), Some(json!("•••")));
    assert_eq!(trailer("grpc-status-details-bin"), None);
    assert!(
        trailers
            .iter()
            .any(|t| t["name"] == "x-note" && t["value"] == "•••"),
        "{grpc}"
    );
    assert!(!out.to_string().contains(TOKEN));

    // History has both, and the audit says which call it was and how it ended, not what it said.
    op.call(4, "api.history.list", json!({ "connId": conn }))
        .await;
    let entries = op.result(4).await["entries"].clone();
    assert_eq!(entries[0]["grpcStatus"], "5 NOT_FOUND", "{entries}");
    assert_eq!(entries[1]["grpcStatus"], "0 OK");
    op.call(
        5,
        "api.history.get",
        json!({ "connId": conn, "id": entries[0]["id"] }),
    )
    .await;
    let kept = op.result(5).await.to_string();
    assert!(kept.contains("x-note") && !kept.contains(TOKEN));
    let done = b.done("api.send.write");
    let detail = serde_json::to_value(&done[1].detail).unwrap();
    for (key, want) in [
        ("protocol", "grpc"),
        ("service", "shop.v1.Shop"),
        ("method", "Get"),
        ("status", "5 NOT_FOUND"),
        ("environment", "dev"),
    ] {
        assert_eq!(detail[key], want, "{key}: {detail}");
    }
    let all = serde_json::to_string(&b.log.entries()).unwrap();
    assert!(!all.contains("a-7") && !all.contains(TOKEN) && !all.contains("no such item"));
}

#[tokio::test]
async fn messages_are_compressed_when_asked_and_empty_ones_need_no_text() {
    let (mut b, api, _, conn) = ready().await;
    let zip = json!({ "settings": { "compressMessages": true } });
    let input = call(&conn, "Get", json!({ "id": "z" }), zip);
    let out = sent(&mut b.admin, 10, input).await;
    assert_eq!(echoed(&out)["id"], "z", "{out}");
    assert_eq!(api.called().pop().unwrap().headers["grpc-encoding"], "gzip");
    let mut input = call(&conn, "Get", json!({}), json!({}));
    input["request"]["body"] = Value::Null;
    let out = sent(&mut b.admin, 11, input).await;
    assert_eq!(out["grpc"]["status"]["code"], 0, "{out}");
    assert_eq!(api.calls.sent.lock().unwrap().pop(), Some(Vec::new()));
}

#[tokio::test]
async fn what_does_not_fit_is_refused_before_anything_leaves() {
    let (mut b, api, id, conn) = ready().await;
    let before = api.called().len();
    let get = |more: Value| call(&conn, "Get", json!({ "id": "a" }), more);
    let header =
        |name: &str, value: &str| get(json!({ "headers": [{ "name": name, "value": value }] }));
    let scheme = |name: &str| get(json!({ "auth": { "kind": "scheme", "scheme": name } }));
    let body = |v: Value| {
        let mut body = json!({ "mediaType": "application/json", "text": "", "form": [] });
        body.as_object_mut()
            .unwrap()
            .extend(v.as_object().unwrap().clone());
        get(json!({ "body": body }))
    };
    let long = "x".repeat(1 << 20);
    for (n, (input, why)) in [
        (header("grpc-timeout", "1S"), "set by gRPC itself"),
        (header("TE", "x"), "set by the server"),
        (header("x-bin", "not base64!"), "takes Base64"),
        (scheme("inQuery"), "sent as metadata"),
        (scheme("digest"), "sent as metadata"),
        (get(json!({ "path": "/shop.v1.Shop/Buy" })), "has no method"),
        (get(json!({ "path": "/shop.v1.Shop" })), "/package.Service/Method"),
        (get(json!({ "path": "/shop.v1.Shop/{{m}}" })), "/package.Service/Method"),
        (get(json!({ "method": "GET" })), "api.send.read"),
        (get(json!({ "method": "PUT" })), "gRPC is sent with POST"),
        (get(json!({ "environment": "bare" })), "gRPC"),
        (
            get(json!({ "params": [{ "in": "query", "name": "q", "value": "1", "sendAnyway": false }] })),
            "metadata only",
        ),
        (
            body(json!({ "form": [{ "name": "a", "value": "b" }] })),
            "written as JSON",
        ),
        (call(&conn, "Get", json!({ "idd": "a" }), json!({})), "shop.v1.GetRequest"),
        (call(&conn, "Get", json!({ "id": 5 }), json!({})), "shop.v1.GetRequest"),
        (body(json!({ "text": "{" })), "shop.v1.GetRequest"),
        (body(json!({ "text": "[1]" })), "shop.v1.GetRequest"),
        (call(&conn, "Get", json!({ "id": long }), json!({})), "at most 1024 KiB"),
        (call(&conn, "Get", json!({ "id": "{{nowhere}}" }), json!({})), "nowhere"),
    ]
    .into_iter()
    .enumerate()
    {
        let n = 20 + u32::try_from(n).unwrap();
        b.admin.call(n, "api.send.write", input).await;
        let e: Value = serde_json::from_slice(&b.admin.frame(n).await.payload).unwrap();
        assert!(e["code"].is_string(), "{why}: {e}");
        assert!(e.to_string().contains(why), "{why}: {e}");
    }
    // It is a write, whatever it is called: not through read, not for a viewer.
    b.admin.call(60, "api.send.read", get(json!({}))).await;
    b.admin.error(60, Code::InvalidArgument).await;
    let mut eve = person(&b.t, &mut b.admin, 61, "human:oidc:eve", "viewer").await;
    let eves = connect(&mut eve, 1, id.as_str().unwrap()).await;
    let input = call(&eves, "Get", json!({ "id": "a" }), json!({}));
    eve.call(2, "api.send.write", input).await;
    eve.error(2, Code::PermissionDenied).await;
    // A protected environment asks first.
    let prod = json!({ "environment": "prod" });
    b.admin.call(62, "api.send.write", get(prod)).await;
    b.admin.error(62, Code::InvalidArgument).await;
    assert_eq!(api.called().len(), before);
    let yes = json!({ "environment": "prod", "protectedConfirmed": true });
    assert_eq!(
        sent(&mut b.admin, 63, get(yes)).await["grpc"]["status"]["code"],
        0
    );

    // An API with an address and no schema yet.
    let url = format!("http://127.0.0.1:{}", api.port);
    let (_, none) = b.api(70, fields(&url), json!({ "name": "None" })).await;
    let input = call(&none, "Get", json!({ "id": "a" }), json!({}));
    b.admin.call(72, "api.send.write", input).await;
    let e: Value = serde_json::from_slice(&b.admin.frame(72).await.payload).unwrap();
    assert!(e.to_string().contains("no gRPC schema yet"), "{e}");
}

#[tokio::test]
async fn an_answer_that_is_none_is_said_to_be_that() {
    let (mut b, api, _, conn) = ready().await;
    let item = || bytes("Item", json!({ "id": "a" }));
    let whole = Part::Data(frame(&item()));
    let ok = Part::Trailers(0);
    let bomb = zipped_frame(&vec![0; 50 << 20]);
    assert!(bomb.len() < 100_000);
    let web: Headers = &[("content-type", "text/html"), ("x-from", "proxy")];
    let zip: Headers = &[("grpc-encoding", "gzip")];
    let mut strange = item();
    // Field 9, which the schema does not have.
    strange.extend([0x48, 1]);
    let huge = Part::Data(Bytes::from_static(&[0, 0x7f, 0, 0, 0]));
    let cases: Vec<(Headers, Vec<Part>, &str)> = vec![
        (
            web,
            vec![Part::Data("<html>".into())],
            "HTTP 200 without a gRPC status",
        ),
        (&[], vec![whole.clone()], "without a gRPC status"),
        (&[], vec![ok.clone()], "said OK and sent no message"),
        (
            &[],
            vec![whole.clone(), whole.clone(), ok.clone()],
            "more than one message",
        ),
        (
            &[],
            vec![Part::Data(frame(&[0x0a, 0x7f])), ok.clone()],
            "cannot be shown",
        ),
        (&[], vec![huge, ok.clone()], "over 4 MiB"),
        (zip, vec![Part::Data(bomb), ok.clone()], "over 4 MiB"),
        (
            &[],
            vec![Part::Data(zipped_frame(&item())), ok.clone()],
            "cannot be read",
        ),
        (
            &[],
            vec![Part::Data(frame(&item()).slice(..7)), ok.clone()],
            "cannot be read",
        ),
    ];
    let input = || call(&conn, "Get", json!({ "id": "a" }), json!({}));
    for (n, (headers, parts, why)) in cases.into_iter().enumerate() {
        api.calls.says(headers, parts);
        let out = sent(&mut b.admin, 20 + u32::try_from(n).unwrap(), input()).await;
        let problem = out["grpc"]["problem"].as_str().unwrap_or_default();
        assert!(problem.contains(why), "{why}: {out}");
        assert_eq!(out["body"]["bytes"], 0, "{out}");
    }
    let done = b.done("api.send.write");
    let status = |n: usize| serde_json::to_value(&done[n].detail).unwrap()["status"].clone();
    assert_eq!(status(0), "HTTP 200 without a gRPC status");

    // What the schema does not know is shown and marked.
    api.calls.says(&[], vec![Part::Data(frame(&strange)), ok]);
    let out = sent(&mut b.admin, 50, input()).await;
    assert_eq!(out["grpc"]["unknown"], true, "{out}");
    assert!(echoed(&out).to_string().contains("unknown fields"));
    until("the calls are over", || api.calls.open() == 0).await;
}

#[tokio::test]
async fn a_login_that_the_api_refuses_is_made_once_more() {
    let api = crate::api_grpc::Api::start(None).await;
    api.reflects(Reflects::On("v1", shop_files(""), Vec::new()));
    let tokens = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = tokens.local_addr().unwrap().port();
    let asked = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&asked);
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = tokens.accept().await {
            let mut data = vec![0; 8192];
            let _ = tcp.read(&mut data).await;
            let n = count.fetch_add(1, Ordering::SeqCst) + 1;
            let body = json!({ "access_token": format!("tok-{n}"), "token_type": "Bearer",
                "expires_in": 3600 })
            .to_string();
            let head = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = tcp.write_all(head.as_bytes()).await;
        }
    });
    let mut b = Bench::start().await;
    let mut f = fields(&format!("http://127.0.0.1:{}", api.port));
    f["extraSchemes"] = json!([{ "type": "oauth2ClientCredentials", "name": "cc",
        "tokenUrl": format!("http://127.0.0.1:{port}/token"), "clientId": "app" }]);
    let secrets =
        json!({ "secrets": { "environments.dev.schemes.cc.clientSecret": "c".repeat(24) } });
    let (_, conn) = b.api(1, f, secrets).await;
    synced(&mut b.admin, 3, &conn).await;
    let auth = json!({ "auth": { "kind": "scheme", "scheme": "cc" } });
    let out = sent(
        &mut b.admin,
        10,
        call(&conn, "Get", json!({ "id": "a" }), auth.clone()),
    )
    .await;
    assert_eq!(out["grpc"]["status"]["code"], 0, "{out}");
    assert_eq!(out["credential"]["login"]["resent"], true, "{out}");
    assert_eq!(asked.load(Ordering::SeqCst), 2);
    let out = sent(
        &mut b.admin,
        11,
        call(&conn, "Get", json!({ "id": "a" }), auth),
    )
    .await;
    assert_eq!(out["grpc"]["status"]["code"], 0, "{out}");
    assert_eq!(asked.load(Ordering::SeqCst), 2);
}

/// Sends a streaming call and takes its connection.
async fn streamed(tab: &mut Tab, n: u32, conn: &Value, input: Value) -> (Value, Value, Lines) {
    let out = sent(tab, n, input).await;
    let id = out["live"]["liveId"].clone();
    assert!(id.is_string(), "{out}");
    let at = json!({ "connId": conn, "liveId": id });
    let lines = Lines::open(tab, n + 1, "api.live.openWrite", at).await;
    (out, id, lines)
}

fn says(conn: &Value, live: &Value, text: Value) -> Value {
    json!({ "connId": conn, "liveId": live, "text": text.to_string() })
}

/// The next line that is not `answered`, and those before it.
async fn message(tab: &mut Tab, lines: &mut Lines) -> Value {
    loop {
        let line = lines.next(tab).await;
        if line["event"] == "message" {
            return line;
        }
        assert_eq!(line["event"], "answered", "{line}");
    }
}

#[tokio::test]
async fn calls_that_stream_go_on_as_an_open_connection() {
    let (mut b, api, _, conn) = ready().await;
    // From the API.
    let auth = json!({ "auth": { "kind": "scheme", "scheme": "bearerAuth" },
        "after": [{ "kind": "assert", "expression": ".status", "op": "equals", "value": "200" }] });
    let input = call(&conn, "Watch", json!({ "id": "3x2" }), auth);
    let (out, id, mut lines) = streamed(&mut b.admin, 10, &conn, input).await;
    assert_eq!(
        out["live"],
        json!({ "liveId": id, "protocol": "grpc", "write": true, "takesMessages": false,
            "reconnects": false, "notRun": true })
    );
    assert_eq!((&out["grpc"], &out["rules"]), (&Value::Null, &json!([])));
    assert_eq!(out["timeline"]["responseLine"], "HTTP/2");
    let got = api.called().pop().unwrap();
    assert!(!got.headers.contains_key("grpc-timeout"));
    let first = lines.next(&mut b.admin).await;
    assert_eq!(first["event"], "answered");
    assert_eq!(first["answer"]["status"], 200, "{first}");
    let headers = first["answer"]["headers"].to_string();
    assert!(
        headers.contains("x-echo") && !headers.contains(TOKEN),
        "{headers}"
    );
    for n in 1..=3 {
        let line = lines.next(&mut b.admin).await;
        assert_eq!(
            (&line["event"], &line["number"]),
            (&json!("message"), &json!(n))
        );
        let text: Value = serde_json::from_str(line["text"].as_str().unwrap()).unwrap();
        assert_eq!(text["id"], "ii");
    }
    let last = lines.next(&mut b.admin).await;
    assert_eq!(last["answer"]["grpc"]["status"]["name"], "OK", "{last}");
    let end = lines.end(&mut b.admin).await;
    assert_eq!(
        (&end["ended"], &end["messagesIn"]),
        (&json!("ended"), &json!(3))
    );

    // It takes no message.
    let input = call(&conn, "Watch", json!({ "id": "1000000x1" }), json!({}));
    let (_, id, lines) = streamed(&mut b.admin, 20, &conn, input).await;
    b.admin
        .call(22, "api.live.message", says(&conn, &id, json!({})))
        .await;
    b.admin.error(22, Code::InvalidArgument).await;
    let close = json!({ "connId": conn, "liveId": id });
    b.admin.call(23, "api.live.close", close).await;
    b.admin.result(23).await;
    drop(lines);
    until("the API's call is over", || api.calls.open() == 0).await;

    // From the page: an answer once it said that no more come.
    api.calls.sent.lock().unwrap().clear();
    let (out, id, mut lines) = streamed(
        &mut b.admin,
        30,
        &conn,
        call(&conn, "Add", json!({}), json!({})),
    )
    .await;
    assert_eq!(out["live"]["takesMessages"], true);
    for n in 0..3 {
        let text = json!({ "id": format!("m-{n}") });
        b.admin
            .call(32 + n, "api.live.message", says(&conn, &id, text))
            .await;
        b.admin.result(32 + n).await;
    }
    b.admin
        .call(
            40,
            "api.live.endSending",
            json!({ "connId": conn, "liveId": id }),
        )
        .await;
    b.admin.result(40).await;
    let line = message(&mut b.admin, &mut lines).await;
    assert_eq!(line["text"], "{\"count\":3}", "{line}");
    let sent_ids: Vec<_> = api
        .calls
        .sent
        .lock()
        .unwrap()
        .iter()
        .map(|m| id_of("Item", m))
        .collect();
    assert_eq!(sent_ids, ["m-0", "m-1", "m-2"]);

    // Both ways, a secret in a message masked when it comes back, and what is not a message.
    let pin = json!({ "connId": conn, "field": "environments.dev.variables.pin", "value": PIN });
    b.admin.call(49, "api.mine.secrets.set", pin).await;
    b.admin.result(49).await;
    let (_, id, mut lines) = streamed(
        &mut b.admin,
        50,
        &conn,
        call(&conn, "Talk", json!({}), json!({})),
    )
    .await;
    for (n, text) in [json!({ "id": "one" }), json!({ "id": "two" })]
        .into_iter()
        .enumerate()
    {
        let n = 52 + u32::try_from(n).unwrap();
        b.admin
            .call(n, "api.live.message", says(&conn, &id, text.clone()))
            .await;
        b.admin.result(n).await;
        let line = message(&mut b.admin, &mut lines).await;
        let back: Value = serde_json::from_str(line["text"].as_str().unwrap()).unwrap();
        assert_eq!(back, text);
    }
    let secret = says(&conn, &id, json!({ "id": "{{pin}}" }));
    b.admin.call(58, "api.live.message", secret).await;
    b.admin.result(58).await;
    let line = message(&mut b.admin, &mut lines).await;
    assert_eq!(line["text"], "{\"id\":\"•••\"}", "{line}");
    let got = api.calls.sent.lock().unwrap().last().unwrap().clone();
    assert_eq!(id_of("Item", &got), PIN);
    let before = b.done("api.live.message").len();
    for (n, text) in [
        json!({ "idd": 1 }),
        json!([]),
        json!({ "id": "x".repeat(1 << 20) }),
    ]
    .into_iter()
    .enumerate()
    {
        let n = 60 + u32::try_from(n).unwrap();
        b.admin
            .call(n, "api.live.message", says(&conn, &id, text))
            .await;
        b.admin.error(n, Code::InvalidArgument).await;
    }
    let refused = b.done("api.live.message").split_off(before);
    assert!(refused.iter().all(|e| e.outcome != Outcome::Success));
    b.admin
        .call(
            70,
            "api.live.endSending",
            json!({ "connId": conn, "liveId": id }),
        )
        .await;
    b.admin.result(70).await;
    let last = lines.next(&mut b.admin).await;
    assert_eq!(last["answer"]["grpc"]["status"]["code"], 0, "{last}");
    assert_eq!(lines.end(&mut b.admin).await["messagesOut"], 3);

    // The entry of the end says which protocol and status, none what was said.
    until("the ends in the audit", || {
        b.done("api.live.openWrite").len() == 4
    })
    .await;
    let ends = b.done("api.live.openWrite");
    let detail = serde_json::to_value(&ends[0].detail).unwrap();
    assert_eq!(
        (&detail["protocol"], &detail["status"]),
        (&json!("grpc"), &json!("0 OK")),
        "{detail}"
    );
    let all = serde_json::to_string(&b.log.entries()).unwrap();
    assert!(!all.contains("m-0") && !all.contains(PIN) && !all.contains("\"one\""));
}

#[tokio::test]
async fn a_stream_that_breaks_or_is_left_leaves_nothing_behind() {
    let (mut b, api, id, conn) = ready().await;
    let item = Part::Data(frame(&bytes("Item", json!({ "id": "a" }))));
    let watch = || call(&conn, "Watch", json!({ "id": "1x1" }), json!({}));
    for (n, (parts, ended, why)) in [
        // It ends without a status, or with another than OK.
        (vec![item.clone()], "ended", "without a gRPC status"),
        (
            vec![item.clone(), Part::Trailers(14)],
            "ended",
            "14 UNAVAILABLE",
        ),
        (
            vec![
                item.clone(),
                Part::Data(Bytes::from_static(&[0, 1, 0, 0, 0])),
            ],
            "tooLarge",
            "",
        ),
        (
            vec![item.clone(), Part::Data(frame(&[0x0a, 0x7f]))],
            "unreadable",
            "end too early",
        ),
    ]
    .into_iter()
    .enumerate()
    {
        api.calls.says(&[], parts);
        let n = 10 * (u32::try_from(n).unwrap() + 1);
        let (_, _, mut lines) = streamed(&mut b.admin, n, &conn, watch()).await;
        // Nothing before the break is lost.
        assert_eq!(message(&mut b.admin, &mut lines).await["number"], 1);
        if ended == "ended" {
            assert_eq!(lines.next(&mut b.admin).await["event"], "answered");
        }
        let end = lines.end(&mut b.admin).await;
        assert_eq!(end["ended"], ended, "{end}");
        assert!(
            end["why"].as_str().unwrap_or_default().contains(why),
            "{end}"
        );
    }

    // The API's connection is cut in the middle.
    api.calls.as_a_shop();
    let talk = || call(&conn, "Talk", json!({}), json!({}));
    let (_, live, mut lines) = streamed(&mut b.admin, 70, &conn, talk()).await;
    let text = says(&conn, &live, json!({ "id": "x" }));
    b.admin.call(72, "api.live.message", text).await;
    b.admin.result(72).await;
    message(&mut b.admin, &mut lines).await;
    api.cut.notify_waiters();
    let end = lines.end(&mut b.admin).await;
    assert_eq!(end["ended"], "lost", "{end}");
    api.calls.sent.lock().unwrap().clear();

    // Another person has nothing of it, and a page that goes takes the call with it.
    let mut op = person(&b.t, &mut b.admin, 90, "human:oidc:op", "operator").await;
    let ops = connect(&mut op, 1, id.as_str().unwrap()).await;
    let (_, live, _) = streamed(&mut op, 10, &ops, call(&ops, "Talk", json!({}), json!({}))).await;
    b.admin
        .call(
            100,
            "api.live.message",
            says(&conn, &live, json!({ "id": "x" })),
        )
        .await;
    b.admin.error(100, Code::NotFound).await;
    until("one call", || api.calls.open() == 1).await;
    op.disconnect().await;
    until("the call is over", || api.calls.open() == 0).await;
    until("no open connection", || {
        b.t.server.hub().live().count() == 0
    })
    .await;
    assert!(api.calls.sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn a_slow_page_stops_the_reading_and_loses_nothing() {
    let (mut b, api, _, conn) = ready().await;
    // 40 MiB, and the page takes one line.
    let input = call(&conn, "Watch", json!({ "id": "400x100000" }), json!({}));
    let out = sent(&mut b.admin, 10, input).await;
    let at = json!({ "connId": conn, "liveId": out["live"]["liveId"] });
    b.admin.call(11, "api.live.openWrite", at).await;
    let (mut before, begun) = (0, std::time::Instant::now());
    // Written until all between is full: the same count for a second.
    loop {
        assert!(begun.elapsed() < Duration::from_secs(60), "nothing came");
        tokio::time::sleep(Duration::from_secs(1)).await;
        let wrote = api.calls.wrote.load(Ordering::SeqCst);
        if wrote == before && wrote > 0 {
            break;
        }
        before = wrote;
    }
    assert!(before < 200, "read {before} for a page that takes none");
    let mut lines = Lines::new(11);
    assert_eq!(lines.next(&mut b.admin).await["event"], "opened");
    for n in 1..=400 {
        assert_eq!(message(&mut b.admin, &mut lines).await["number"], n);
    }
    assert_eq!(lines.next(&mut b.admin).await["event"], "answered");
    assert_eq!(lines.end(&mut b.admin).await["messagesIn"], 400);
}

#[tokio::test]
async fn a_run_takes_a_unary_call_and_skips_one_that_streams() {
    let (mut b, api, _, conn) = ready().await;
    let mut ids = Vec::new();
    for (n, (method, message)) in [
        ("Get", json!({ "id": "{{which}}" })),
        ("Get", json!({ "id": "none" })),
        ("Watch", json!({ "id": "1x1" })),
        ("Add", json!({})),
    ]
    .into_iter()
    .enumerate()
    {
        let vars = json!({ "variables": { "which": "r-1" } });
        let request = call(&conn, method, message, vars)["request"].clone();
        let n = 10 + u32::try_from(n).unwrap();
        ids.push(crate::api_runs::save(&mut b.admin, n, &conn, method, request, Value::Null).await);
    }
    let all: Vec<&Value> = ids.iter().collect();
    let input = crate::api_runs::input(&conn, &all, json!({ "keepBodies": true }));
    let run = crate::api_runs::start_run(&mut b.admin, 20, "api.runs.startWrite", input).await;
    let page = crate::api_runs::ended(&mut b.admin, 100, &conn, &run).await;
    let rows = page["rows"].as_array().unwrap();
    let of = |field: &str| rows.iter().map(|r| r[field].clone()).collect::<Vec<_>>();
    assert_eq!(
        of("outcome"),
        ["passed", "passed", "skipped", "skipped"],
        "{page}"
    );
    assert_eq!(of("grpcStatus")[..2], ["0 OK", "5 NOT_FOUND"]);
    assert!(
        rows[2]["error"].as_str().unwrap().contains("streaming"),
        "{page}"
    );
    let sent = api.calls.sent.lock().unwrap().clone();
    let sent: Vec<_> = sent.iter().map(|m| id_of("GetRequest", m)).collect();
    assert_eq!(sent, ["r-1", "none"]);
    let input = json!({ "connId": conn, "runId": run, "n": 0 });
    b.admin.call(600, "api.runs.detail", input).await;
    let detail = b.admin.result(600).await;
    let body = BASE64
        .decode(detail["bodyBase64"].as_str().unwrap())
        .unwrap();
    assert!(String::from_utf8(body).unwrap().contains("r-1"), "{detail}");
    // A run that only reads takes none.
    let input = crate::api_runs::input(&conn, &all[..1], json!({}));
    b.admin.call(601, "api.runs.startRead", input).await;
    b.admin.error(601, Code::InvalidArgument).await;
}

#[tokio::test]
async fn a_call_leaves_on_the_apis_own_connection_or_not_at_all() {
    use crate::tree::{direct, forwarding_proxy, from_host, from_proxy, proxy, refusing_proxy};
    let mut b = Bench::start().await;
    let company = crate::api_certificates::Company::new();
    let api = crate::api_grpc::Api::start(Some(company.acceptor("localhost"))).await;
    let (cert, key) = company.signs("client");
    let port = forwarding_proxy().await;
    let through = proxy(&mut b.admin, 100, "corp", port, direct()).await;
    let down = refusing_proxy(407).await;
    let refusing = proxy(&mut b.admin, 105, "down", down, direct()).await;
    let sshd = crate::docker::lab().await;
    let host = crate::docker::team_host(&sshd, "jump", json!({ "kind": "personal" }));
    b.admin.call(110, "sshHosts.create", host).await;
    let host = b.admin.result(110).await["id"].clone();
    let url = format!("https://localhost:{}", api.port);
    let secrets = json!({ "tls.hosts.localhost.clientKeyPem": key });
    let whole = json!({ "host": "localhost", "caPem": company.ca, "clientCertPem": cert });
    let files = [
        ("shop/v1/shop.proto", shop("")),
        ("shop/v1/item.proto", ITEM.to_owned()),
    ];
    let files: Vec<(&str, &[u8])> = files.iter().map(|(n, t)| (*n, t.as_bytes())).collect();
    let meta = "http://169.254.169.254:50051";
    let ca = json!({ "host": "localhost", "caPem": company.ca });
    for (at, (url, tls, line, refused)) in [
        (&*url, Some(whole.clone()), direct(), None),
        (&*url, Some(whole.clone()), from_proxy(&through), None),
        (&*url, Some(whole.clone()), from_host(&host), None),
        // A proxy that refuses, no CA, no certificate of its clients, an address of the policy.
        (
            &*url,
            Some(whole.clone()),
            from_proxy(&refusing),
            Some("407"),
        ),
        (&*url, None, direct(), Some("certificate")),
        (&*url, Some(ca), direct(), Some("")),
        (meta, None, direct(), Some("cloud metadata")),
    ]
    .into_iter()
    .enumerate()
    {
        let n = 200 + 100 * u32::try_from(at).unwrap();
        let mut f = fields(url);
        let mut more = json!({ "owner": { "kind": "personal" }, "line": line });
        if let Some(host) = tls {
            if host["clientCertPem"].is_string() {
                more["secrets"] = secrets.clone();
            }
            f["tls"] = json!({ "hosts": [host] });
        }
        let (_, conn) = b.api(n, f, more).await;
        uploaded(&mut b.admin, n + 10, &conn, &files).await;
        for (m, (method, message)) in [
            ("Get", json!({ "id": "a" })),
            ("Watch", json!({ "id": "1x1" })),
        ]
        .into_iter()
        .enumerate()
        {
            let m = n + 50 + 10 * u32::try_from(m).unwrap();
            let before = api.called().len();
            let input = call(&conn, method, message, json!({}));
            if method == "Watch" && refused == Some("") {
                // In TLS 1.3 the server refuses a certificate after the client is done.
                let (_, _, lines) = streamed(&mut b.admin, m, &conn, input).await;
                assert_eq!(lines.end(&mut b.admin).await["ended"], "lost");
                assert_eq!(api.called().len(), before, "{at}");
                continue;
            }
            if let Some(why) = refused {
                b.admin.call(m, "api.send.write", input).await;
                let e: Value = serde_json::from_slice(&b.admin.frame(m).await.payload).unwrap();
                assert!(
                    e["code"].is_string() && e.to_string().contains(why),
                    "{at} {why}: {e}"
                );
                assert_eq!(api.called().len(), before, "{at}");
                continue;
            }
            if method == "Watch" {
                let (_, _, mut lines) = streamed(&mut b.admin, m, &conn, input).await;
                message_of(&mut b.admin, &mut lines).await;
            } else {
                let out = sent(&mut b.admin, m, input).await;
                assert_eq!(echoed(&out)["id"], "a", "{out}");
            }
            // Once, whatever else the API is asked meanwhile.
            let got = api.called();
            assert_eq!(got.len(), before + 1, "{at} {method}: {got:#?}");
            assert!(got.last().unwrap().certificate, "{at}");
        }
    }
    // Nothing came later either: a unary and a streaming call by each of the three ways.
    let got = api.called();
    assert_eq!(got.len(), 6, "{got:#?}");
}

async fn message_of(tab: &mut Tab, lines: &mut Lines) {
    let line = message(tab, lines).await;
    assert!(line["text"].as_str().unwrap().contains("\"id\""), "{line}");
}

#[tokio::test]
async fn an_api_that_says_nothing_ends_the_call_at_its_limit() {
    let (mut b, api, _, conn) = ready().await;
    *api.calls.how.lock().unwrap() = How::Quiet;
    let short = json!({ "timeoutMs": 1000 });
    let input = call(&conn, "Get", json!({ "id": "a" }), short);
    b.admin.call(30, "api.send.write", input).await;
    let e: Value = serde_json::from_slice(&b.admin.frame(30).await.payload).unwrap();
    assert!(e.to_string().contains("did not answer within 1 s"), "{e}");
    until("the call is over", || api.calls.open() == 0).await;
}

#[tokio::test]
async fn a_saved_call_stays_one_and_is_marked_against_the_schema() {
    let (mut b, _, _, conn) = ready().await;
    let saves = |request: Value| json!({ "connId": conn, "request": request });
    let get = call(&conn, "Get", json!({ "id": "a" }), json!({}))["request"].clone();
    b.admin
        .call(10, "api.requests.save", saves(get.clone()))
        .await;
    let kept = b.admin.result(10).await;
    assert_eq!(
        (&kept["protocol"], &kept["method"]),
        (&json!("grpc"), &json!("POST")),
        "{kept}"
    );

    // A page that does not know the field changes the name only.
    let mut old = get.clone();
    old.as_object_mut().unwrap().remove("protocol");
    old["id"] = kept["id"].clone();
    old["name"] = json!("renamed");
    let mut save = saves(old);
    save["etag"] = kept["etag"].clone();
    b.admin.call(11, "api.requests.save", save).await;
    let out = b.admin.result(11).await;
    assert_eq!(
        (&out["protocol"], &out["name"]),
        (&json!("grpc"), &json!("renamed")),
        "{out}"
    );

    // One of a method the schema does not have, and one of HTTP, which says nothing of it.
    let mut gone = get.clone();
    gone["path"] = json!("/shop.v1.Shop/Buy");
    b.admin.call(12, "api.requests.save", saves(gone)).await;
    let gone = b.admin.result(12).await["id"].clone();
    let http = crate::api_send::outside("GET", "/x");
    let http = crate::api_runs::save(&mut b.admin, 13, &conn, "h", http, Value::Null).await;
    b.admin
        .call(14, "api.requests.list", json!({ "connId": conn }))
        .await;
    let list = b.admin.result(14).await;
    let of = |id: &Value| {
        let all = list["items"].as_array().unwrap();
        all.iter().find(|i| i["id"] == *id).unwrap().clone()
    };
    let (get_row, gone_row, http_row) = (of(&kept["id"]), of(&gone), of(&http));
    assert_ne!(get_row["fit"], gone_row["fit"], "{list}");
    assert_eq!(get_row["protocol"], "grpc");
    assert!(http_row.get("protocol").is_none(), "{http_row}");

    // What is not a call is refused when it is saved too.
    let mut bad = get;
    bad["path"] = json!("/shop");
    b.admin.call(15, "api.requests.save", saves(bad)).await;
    b.admin.error(15, Code::InvalidArgument).await;
}

/// A secret that changes its looks in JSON and in a status message.
const ODD: &str = "\"qu\"ote\\pin %x\"";

/// Trailers of `NOT_FOUND` whose message, metadata and detail hold [`ODD`].
fn odd_end() -> Part {
    let mut text = Vec::new();
    let detail = prost_types::Any {
        type_url: "x/shop.v1.Item".into(),
        value: bytes("Item", json!({ "id": ODD })),
    };
    prost::encoding::message::encode(3, &detail, &mut text);
    let mut end = status(5, "gone: \"qu\"ote\\pin%20%25x\"")
        .into_trailers()
        .unwrap();
    let details = BASE64.encode(text).parse().unwrap();
    end.insert("grpc-status-details-bin", details);
    Part::End(end)
}

/// Whether [`ODD`] is in `out` in any of its forms.
fn shows_odd(out: &Value) -> bool {
    // As the page gets it, each text is JSON once more.
    let mut texts = vec![out];
    while let Some(value) = texts.pop() {
        match value {
            Value::String(t) if ["ote\\", "pin %", "pin%20"].iter().any(|p| t.contains(p)) => {
                return true;
            }
            Value::Array(all) => texts.extend(all),
            Value::Object(all) => texts.extend(all.values()),
            _ => {}
        }
    }
    false
}

#[tokio::test]
async fn a_secret_that_json_or_the_status_writes_in_another_way_is_masked() {
    let (mut b, api, _, conn) = ready().await;
    let pin = json!({ "connId": conn, "field": "environments.dev.variables.pin", "value": ODD });
    b.admin.call(10, "api.mine.secrets.set", pin).await;
    b.admin.result(10).await;
    let more = json!({ "headers": [{ "name": "x-pin", "value": "{{pin}}" }] });
    api.calls.says(&[], vec![odd_end()]);
    let input = call(&conn, "Get", json!({ "id": "a" }), more.clone());
    let out = sent(&mut b.admin, 11, input).await;
    assert_eq!(api.called().pop().unwrap().headers["x-pin"], ODD);
    let grpc = &out["grpc"];
    assert_eq!(grpc["status"]["message"], "gone: •••", "{out}");
    let detail = &grpc["status"]["details"][0];
    assert_eq!(detail["json"], r#"{"id":"•••"}"#, "{out}");
    assert!(!shows_odd(&out), "{out}");
    // The status says it already.
    assert!(!grpc["trailers"].to_string().contains("grpc-message"));

    // A status that is no number: the message is all there is, decoded and masked.
    let Part::End(mut end) = odd_end() else {
        unreachable!()
    };
    end.insert("grpc-status", "oops".parse().unwrap());
    api.calls.says(&[], vec![Part::End(end)]);
    let input = call(&conn, "Get", json!({ "id": "a" }), more.clone());
    let out = sent(&mut b.admin, 12, input).await;
    assert_eq!(out["grpc"]["status"], Value::Null, "{out}");
    let trailers = out["grpc"]["trailers"].as_array().unwrap();
    let said = trailers.iter().find(|t| t["name"] == "grpc-message");
    assert_eq!(said.unwrap()["value"], "gone: •••", "{out}");
    assert!(!shows_odd(&out), "{out}");

    // The same on an open connection, in its messages too.
    let item = Part::Data(frame(&bytes("Item", json!({ "id": ODD }))));
    api.calls.says(&[], vec![item, odd_end()]);
    let input = call(&conn, "Watch", json!({ "id": "1x1" }), more);
    let (out, _, mut lines) = streamed(&mut b.admin, 20, &conn, input).await;
    assert!(!shows_odd(&out), "{out}");
    let line = message(&mut b.admin, &mut lines).await;
    assert_eq!(line["text"], r#"{"id":"•••"}"#, "{line}");
    let last = lines.next(&mut b.admin).await;
    let detail = &last["answer"]["grpc"]["status"]["details"][0];
    assert_eq!(detail["json"], r#"{"id":"•••"}"#, "{last}");
    assert!(!shows_odd(&last), "{last}");
    assert!(!last.to_string().contains("grpc-message"), "{last}");
    let end = lines.end(&mut b.admin).await;
    assert!(!shows_odd(&end), "{end}");
}

#[tokio::test]
async fn a_streaming_call_asks_first_in_a_protected_environment_and_ends_with_the_right() {
    let (mut b, api, id, _) = ready().await;
    let mut op = person(&b.t, &mut b.admin, 10, "human:oidc:op", "operator").await;
    let conn = connect(&mut op, 1, id.as_str().unwrap()).await;
    let before = api.called().len();
    let talk = |more: Value| call(&conn, "Talk", json!({}), more);
    let prod = json!({ "environment": "prod" });
    op.call(2, "api.send.write", talk(prod)).await;
    let e = op.error(2, Code::InvalidArgument).await;
    assert_eq!(e.details.as_ref().unwrap()["field"], "protectedConfirmed");
    assert_eq!(api.called().len(), before);
    let yes = json!({ "environment": "prod", "protectedConfirmed": true });
    let (_, live, mut lines) = streamed(&mut op, 3, &conn, talk(yes)).await;
    assert_eq!(lines.next(&mut op).await["event"], "answered");
    assert_eq!(api.calls.open(), 1);

    // Another role, the sign-in stays.
    b.t.server.policy().update(|p| {
        let roles = p.direct.get_mut("human:oidc:op").unwrap();
        "viewer".clone_into(&mut roles[0].role);
    });
    let end = lines.end(&mut op).await;
    assert_eq!(end["ended"], "access", "{end}");
    until("the API's call is over", || api.calls.open() == 0).await;
    let text = says(&conn, &live, json!({ "id": "late" }));
    op.call(9, "api.live.message", text).await;
    assert!(op.frame(9).await.payload.starts_with(b"{\"code\""));
    assert!(api.calls.sent.lock().unwrap().is_empty());
}

#[tokio::test]
async fn another_grpc_address_alone_takes_the_stored_secrets_along() {
    let (mut b, api, id, conn) = ready().await;
    for (n, field) in [
        (10, "environments.dev.schemes.bearerAuth"),
        (11, "environments.dev.variables.pin"),
    ] {
        let own = json!({ "connId": conn, "field": field, "value": "my-own-secret" });
        b.admin.call(n, "api.mine.secrets.set", own).await;
        b.admin.result(n).await;
    }
    let owner = json!({ "owner": { "kind": "profile", "id": id } });
    b.admin.call(12, "secrets.status", owner.clone()).await;
    let shared = b.admin.result(12).await.to_string();
    assert!(shared.contains("environments.dev.schemes.bearerAuth"));
    let status = json!({ "connId": conn });
    b.admin
        .call(13, "api.mine.secrets.status", status.clone())
        .await;
    let mine = b.admin.result(13).await.to_string();
    assert!(mine.contains("bearerAuth") && mine.contains("variables.pin"));

    b.admin.call(14, "profiles.get", json!({ "id": id })).await;
    let kept = b.admin.result(14).await;
    let mut f = kept["fields"].clone();
    let elsewhere = crate::api_grpc::Api::start(None).await;
    f["environments"][0]["grpcUrl"] = json!(format!("http://127.0.0.1:{}", elsewhere.port));
    let change = json!({ "id": id, "etag": kept["etag"], "fields": f });
    b.admin.call(15, "profiles.update", change).await;
    b.admin.result(15).await;

    b.admin.call(16, "secrets.status", owner).await;
    let shared = b.admin.result(16).await.to_string();
    assert!(!shared.contains("environments.dev"), "{shared}");
    b.admin.call(17, "api.mine.secrets.status", status).await;
    let mine = b.admin.result(17).await.to_string();
    assert!(!mine.contains("environments.dev"), "{mine}");
    // Nothing of them reaches the new address.
    let auth = json!({ "auth": { "kind": "scheme", "scheme": "bearerAuth" } });
    let input = call(&conn, "Get", json!({ "id": "a" }), auth);
    sent(&mut b.admin, 18, input).await;
    let got = elsewhere.called().pop().unwrap();
    assert!(!got.headers.contains_key("authorization"), "{got:?}");
    assert!(!api.got().is_empty());
}

#[tokio::test]
async fn a_schema_that_cannot_be_read_leaves_the_list_of_requests() {
    let (mut b, _api, id, conn) = ready().await;
    let request = call(&conn, "Get", json!({ "id": "a" }), json!({}))["request"].clone();
    crate::api_runs::save(&mut b.admin, 10, &conn, "g", request, Value::Null).await;
    let store = b.t.server.store();
    let id = id.as_str().unwrap();
    let mut row = store.api_schema(id, "grpc").unwrap().unwrap();
    row.current = Some(99);
    store.put_api_schema(id, "grpc", &row).unwrap();
    b.admin
        .call(20, "api.requests.list", json!({ "connId": conn }))
        .await;
    let list = b.admin.result(20).await;
    assert!(list.to_string().contains("notInSpec"), "{list}");
    // A send says what is wrong.
    let input = call(&conn, "Get", json!({ "id": "a" }), json!({}));
    b.admin.call(21, "api.send.write", input).await;
    let e: Value = serde_json::from_slice(&b.admin.frame(21).await.payload).unwrap();
    assert!(e.to_string().contains("version 99"), "{e}");
}

#[tokio::test]
async fn a_postman_export_names_what_it_leaves_out() {
    let (mut b, _api, _, conn) = ready().await;
    // It also holds what looks like a secret: no reason to ask about what is not written.
    let leaky = json!({ "headers": [{ "name": "x-debug", "value": "Bearer typed-value-123" }] });
    let grpc = call(&conn, "Get", json!({ "id": "a" }), leaky)["request"].clone();
    let http = crate::api_send::outside("POST", "/plain");
    let graphql = |payload: &str| {
        let mut request = http.clone();
        request["body"] = json!({ "mediaType": "application/json", "text": "", "form": [],
            "graphql": { "query": "subscription { a }", "variables": "", "initPayload": payload } });
        request
    };
    let (init, blank) = (
        graphql("{\"authorization\": \"Bearer typed-value-456\"}"),
        graphql(" "),
    );
    for (n, name, request) in [
        (10, "By gRPC", grpc),
        (11, "By HTTP", http.clone()),
        (12, "Prices", init),
        (13, "Without a payload", blank),
    ] {
        crate::api_runs::save(&mut b.admin, n, &conn, name, request, Value::Null).await;
    }
    let postman = json!({ "connId": conn, "format": "postman" });
    b.admin.call(20, "api.requests.export", postman).await;
    let out = b.admin.result(20).await;
    let dropped = out["dropped"].as_array().unwrap().iter();
    let dropped: Vec<_> = dropped.map(|d| (&d["name"], &d["what"])).collect();
    let (grpc, init) = (json!(["By gRPC", "grpc"]), json!(["Prices", "initPayload"]));
    assert_eq!(dropped, [(&grpc[0], &grpc[1]), (&init[0], &init[1])]);
    assert_eq!(out["findings"], json!([]));
    let text = |out: &Value| {
        let file = BASE64.decode(out["files"][0]["base64"].as_str().unwrap());
        String::from_utf8(file.unwrap()).unwrap()
    };
    let written = text(&out);
    assert!(written.contains("By HTTP") && !written.contains("By gRPC"));
    assert!(!written.contains("shop.v1.Shop"), "{written}");
    assert!(written.contains("Prices") && !written.contains("typed-value"));

    // Our own format keeps both, as what they are.
    let own = json!({ "connId": conn });
    b.admin.call(21, "api.requests.export", own.clone()).await;
    let keys: Vec<Value> = b.admin.result(21).await["findings"]
        .as_array()
        .unwrap()
        .iter()
        .map(|f| f["key"].clone())
        .collect();
    assert_eq!(keys.len(), 2);
    let mut own = own;
    own["kept"] = json!(keys);
    b.admin.call(22, "api.requests.export", own).await;
    let out = b.admin.result(22).await;
    assert_eq!(out["dropped"], json!([]));
    let file: Value = serde_json::from_str(&text(&out)).unwrap();
    let requests = file["requests"].as_array().unwrap();
    let grpc = requests.iter().find(|r| r["name"] == "By gRPC").unwrap();
    assert_eq!(grpc["protocol"], "grpc");
    let init = requests.iter().find(|r| r["name"] == "Prices").unwrap();
    let payload = init["body"]["graphql"]["initPayload"].as_str().unwrap();
    assert!(payload.contains("typed-value-456"));
}
