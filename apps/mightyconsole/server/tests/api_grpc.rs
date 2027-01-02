//! gRPC (DOC-41 §8) against an API of this file: its schema by reflection or from files, and the
//! connection both go on, which is the API client's own.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use bytes::{Bytes, BytesMut};
use http_body_util::{BodyExt as _, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::header::HeaderMap;
use hyper::{Request, Response};
use hyper_util::rt::{TokioExecutor, TokioIo};
use mightyconsole_server::tools::api::grpc::reflect::{
    Ask, Error, Files, Question, Reply, Said, Service, Services,
};
use prost::Message as _;
use prost_types::FileDescriptorProto;
use protox::file::{ChainFileResolver, File, FileResolver, GoogleFileResolver};
use security_types::{AuditEntry, MemoryAuditLog, Outcome};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio_rustls::TlsAcceptor;

use crate::api_send::person;
use crate::support::*;

pub const SECRET: &str = "schema-only-secret";

pub const ITEM: &str = r#"syntax = "proto3";
package shop.v1;
enum Size { SIZE_UNKNOWN = 0; SMALL = 1; }
message Item {
  string id = 1;
  int64 price_cents = 2;
  Size size = 3;
  repeated string tags = 4;
}
"#;

/// The shop's service; `more` goes into it.
pub fn shop(more: &str) -> String {
    format!(
        r#"syntax = "proto3";
package shop.v1;
import "google/protobuf/timestamp.proto";
import "shop/v1/item.proto";
service Shop {{
  rpc Get(GetRequest) returns (Item);
  rpc Watch(GetRequest) returns (stream Item);
  rpc Add(stream Item) returns (Summary);
  rpc Talk(stream Item) returns (stream Item);
  {more}
}}
message GetRequest {{ string id = 1; google.protobuf.Timestamp since = 2; }}
message Summary {{ int32 count = 1; }}
"#
    )
}

struct Sources(Vec<(String, String)>);

impl FileResolver for Sources {
    fn open_file(&self, name: &str) -> Result<File, protox::Error> {
        match self.0.iter().find(|(n, _)| n == name) {
            Some((name, text)) => File::from_source(name, text),
            None => Err(protox::Error::file_not_found(name)),
        }
    }
}

/// The files of a service, compiled as an API has them.
fn compiled(files: &[(&str, String)]) -> Vec<FileDescriptorProto> {
    let mut resolver = ChainFileResolver::new();
    resolver.add(Sources(
        files
            .iter()
            .map(|(n, t)| ((*n).to_owned(), t.clone()))
            .collect(),
    ));
    resolver.add(GoogleFileResolver::new());
    let mut compiler = protox::Compiler::with_file_resolver(resolver);
    for (name, _) in files {
        compiler.open_file(name).unwrap();
    }
    compiler.file_descriptor_set().file
}

pub fn shop_files(more: &str) -> Vec<FileDescriptorProto> {
    compiled(&[
        ("shop/v1/item.proto", ITEM.to_owned()),
        ("shop/v1/shop.proto", shop(more)),
    ])
}

type Answers = Arc<dyn Fn(&Question) -> Option<Said> + Send + Sync>;

/// What the API does with its reflection.
#[derive(Clone, Default)]
pub enum Reflects {
    #[default]
    Off,
    /// The package it has it in, and the services it lists beside its files' own.
    On(&'static str, Vec<FileDescriptorProto>, Vec<String>),
    /// The same as v1, one call for each permit.
    Held(Arc<tokio::sync::Semaphore>, Vec<FileDescriptorProto>),
    /// Any other answers, for each question.
    With(Answers),
    /// A web server: no gRPC.
    Web,
    /// Refuses whoever does not bring `authorization` with this text.
    Asks(String, Vec<FileDescriptorProto>),
}

pub type Out = mpsc::Sender<Frame<Bytes>>;

/// A call the site got.
#[derive(Clone, Debug)]
pub struct Got {
    pub path: String,
    pub headers: HeaderMap,
    /// Whether the client showed a certificate.
    pub certificate: bool,
    /// When it came.
    #[expect(dead_code, reason = "a failed count prints it")]
    pub at: std::time::SystemTime,
}

/// A gRPC API.
#[derive(Clone)]
pub struct Api {
    pub port: u16,
    reflects: Arc<Mutex<Reflects>>,
    got: Arc<Mutex<Vec<Got>>>,
    /// Its answers to the calls of its own services.
    pub calls: crate::api_grpc_calls::Calls,
    /// Ends its connections as they are.
    pub cut: Arc<tokio::sync::Notify>,
}

/// `message` in its frame, as it is.
pub fn frame(message: &[u8]) -> Bytes {
    let mut out = vec![0];
    out.extend_from_slice(&u32::try_from(message.len()).unwrap().to_be_bytes());
    out.extend_from_slice(message);
    out.into()
}

/// The messages of a request, one after the other.
pub struct Asked {
    body: Incoming,
    held: BytesMut,
}

impl Asked {
    pub async fn next(&mut self) -> Option<Vec<u8>> {
        loop {
            if let Some((head, rest)) = self.held.split_first_chunk::<5>() {
                let length = u32::from_be_bytes([head[1], head[2], head[3], head[4]]) as usize;
                if rest.len() >= length {
                    let _ = self.held.split_to(5);
                    return Some(self.held.split_to(length).to_vec());
                }
            }
            let data = self.body.frame().await?.ok()?.into_data().ok()?;
            self.held.extend_from_slice(&data);
        }
    }
}

pub fn status(code: u32, message: &str) -> Frame<Bytes> {
    let mut trailers = HeaderMap::new();
    trailers.insert("grpc-status", code.into());
    trailers.insert("grpc-message", message.parse().unwrap());
    Frame::trailers(trailers)
}

impl Api {
    pub async fn start(tls: Option<TlsAcceptor>) -> Api {
        let tls = tls.map(|a| {
            let mut config = (**a.config()).clone();
            config.alpn_protocols = vec![b"h2".to_vec()];
            TlsAcceptor::from(Arc::new(config))
        });
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let api = Api {
            port: listener.local_addr().unwrap().port(),
            reflects: Arc::default(),
            got: Arc::default(),
            calls: crate::api_grpc_calls::Calls::default(),
            cut: Arc::default(),
        };
        let own = api.clone();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let (own, tls) = (own.clone(), tls.clone());
                tokio::spawn(async move {
                    match tls {
                        None => own.serve(tcp, false).await,
                        Some(tls) => {
                            if let Ok(s) = tls.accept(tcp).await {
                                let shown = s.get_ref().1.peer_certificates().is_some();
                                own.serve(s, shown).await;
                            }
                        }
                    }
                });
            }
        });
        api
    }

    async fn serve<S>(self, stream: S, certificate: bool)
    where
        S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin + Send + 'static,
    {
        let cut = Arc::clone(&self.cut);
        let service = hyper::service::service_fn(move |request| {
            let own = self.clone();
            async move { Ok::<_, std::convert::Infallible>(own.answer(request, certificate)) }
        });
        let served = hyper::server::conn::http2::Builder::new(TokioExecutor::new())
            .serve_connection(TokioIo::new(stream), service);
        tokio::select! {
            _ = served => {}
            () = cut.notified() => {}
        }
    }

    pub fn reflects(&self, how: Reflects) {
        *self.reflects.lock().unwrap() = how;
    }

    pub fn got(&self) -> Vec<Got> {
        self.got.lock().unwrap().clone()
    }

    /// The calls without those to its reflection: opening an API asks for its schema by itself,
    /// at any time beside a test's own calls.
    pub fn called(&self) -> Vec<Got> {
        let mut all = self.got();
        all.retain(|g| !g.path.starts_with("/grpc.reflection."));
        all
    }

    fn answer(
        &self,
        request: Request<Incoming>,
        certificate: bool,
    ) -> Response<http_body_util::combinators::UnsyncBoxBody<Bytes, std::convert::Infallible>> {
        let (head, body) = request.into_parts();
        let path = head.uri.path().to_owned();
        self.got.lock().unwrap().push(Got {
            path: path.clone(),
            headers: head.headers.clone(),
            certificate,
            at: std::time::SystemTime::now(),
        });
        let (to, from) = mpsc::channel(1);
        let frames = futures_util::stream::unfold(from, |mut from: mpsc::Receiver<_>| async {
            let next = from.recv().await?;
            Some((Ok(next), from))
        });
        let how = self.reflects.lock().unwrap().clone();
        let mut answer = Response::new(StreamBody::new(frames).boxed_unsync());
        let web = matches!(how, Reflects::Web);
        let kind = if web { "text/html" } else { "application/grpc" };
        answer
            .headers_mut()
            .insert("content-type", kind.parse().unwrap());
        let asked = Asked {
            body,
            held: BytesMut::new(),
        };
        if path.starts_with("/shop.v1.") {
            self.calls
                .answer(&path, &head.headers, asked, to, answer.headers_mut());
        } else if !web {
            tokio::spawn(reflect(how, path, head.headers, asked, to));
        }
        answer
    }
}

/// Answers a reflection call as `how` says.
async fn reflect(how: Reflects, path: String, headers: HeaderMap, mut asked: Asked, to: Out) {
    let version = path
        .strip_prefix("/grpc.reflection.")
        .and_then(|p| p.strip_suffix(".ServerReflection/ServerReflectionInfo"));
    let (files, extra) = match (&how, version) {
        (Reflects::On(v, files, extra), Some(version)) if *v == version => {
            (files.clone(), extra.clone())
        }
        (Reflects::Held(gate, files), Some("v1")) => {
            gate.acquire().await.unwrap().forget();
            (files.clone(), Vec::new())
        }
        (Reflects::Asks(wanted, files), Some(_)) => {
            if headers.get("authorization").and_then(|v| v.to_str().ok()) != Some(wanted) {
                let had = headers
                    .get("authorization")
                    .map_or("", |v| v.to_str().unwrap());
                let _ = to.send(status(16, &format!("not for {had}"))).await;
                return;
            }
            (files.clone(), Vec::new())
        }
        (Reflects::With(_), Some(_)) => (Vec::new(), Vec::new()),
        _ => {
            let _ = to.send(status(12, "unknown service")).await;
            return;
        }
    };
    let mut services = BTreeMap::new();
    for file in &files {
        for service in &file.service {
            services.insert(
                format!("{}.{}", file.package(), service.name()),
                file.clone(),
            );
        }
    }
    while let Some(message) = asked.next().await {
        let question = Ask::decode(&*message).unwrap().question.unwrap();
        let of = |file: Option<&FileDescriptorProto>| match file {
            Some(file) => Said::Files(Files {
                file: vec![file.encode_to_vec()],
            }),
            None => Said::Error(Error {
                code: 5,
                message: "no such file".into(),
            }),
        };
        let said = match (&how, &question) {
            (Reflects::With(answers), question) => match answers(question) {
                Some(said) => said,
                // The API is gone in the middle.
                None => return,
            },
            (_, Question::Services(_)) => {
                let own = ["grpc.reflection.v1.ServerReflection".to_owned()];
                let all = services.keys().chain(&extra).chain(&own);
                Said::Services(Services {
                    service: all.map(|name| Service { name: name.clone() }).collect(),
                })
            }
            (_, Question::Symbol(name)) => of(services.get(name)),
            (_, Question::File(name)) => of(files.iter().find(|f| f.name() == name)),
        };
        let reply = Reply { said: Some(said) }.encode_to_vec();
        if to.send(Frame::data(frame(&reply))).await.is_err() {
            return;
        }
    }
    let _ = to.send(status(0, "")).await;
}

pub struct Bench {
    pub t: TestServer,
    pub log: Arc<MemoryAuditLog>,
    pub admin: Tab,
}

impl Bench {
    pub async fn start() -> Bench {
        let log = Arc::new(MemoryAuditLog::new());
        let options = mightyconsole_server::StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..mightyconsole_server::StartOptions::default()
        };
        // Open connections look soon whether the right is still there.
        let soon = |c: &mut mightyconsole_server::ServeConfig| {
            c.api_live.check_every = std::time::Duration::from_millis(200);
        };
        let t = start_configured(None, options, soon).await;
        let id = t.server.store().account_by_username("admin").unwrap();
        let id = id.unwrap().principal_id();
        let admin = t.tab(&t.browser_as(&id, &[]).await).await;
        Bench { t, log, admin }
    }

    /// Makes an API of `fields` and opens it: its id and the connection.
    pub async fn api(&mut self, n: u32, fields: Value, more: Value) -> (String, Value) {
        let mut profile = json!({ "tool": "api", "name": format!("Shop {n}"),
            "owner": { "kind": "shared" }, "fields": fields });
        for (k, v) in more.as_object().unwrap() {
            profile[k] = v.clone();
        }
        self.admin.call(n, "profiles.create", profile).await;
        let id = self.admin.result(n).await["id"]
            .as_str()
            .unwrap()
            .to_owned();
        let conn = connect(&mut self.admin, n + 1, &id).await;
        (id, conn)
    }

    pub fn done(&self, name: &str) -> Vec<AuditEntry> {
        let all = self.log.entries().into_iter();
        all.filter(|e| e.action.name == name && e.outcome != Outcome::Started)
            .collect()
    }
}

pub async fn connect(tab: &mut Tab, n: u32, id: &str) -> Value {
    tab.call(n, "api.connect", json!({ "profileId": id })).await;
    tab.result(n).await["connId"].clone()
}

pub fn fields(url: &str) -> Value {
    json!({ "environments": [
        { "id": "dev", "name": "dev", "baseUrl": "http://127.0.0.1:9", "grpcUrl": url }],
        "onServerHost": true })
}

fn asks(conn: &Value, more: Value) -> Value {
    let mut input = json!({ "connId": conn, "kind": "grpc", "force": true });
    for (k, v) in more.as_object().unwrap() {
        input[k] = v.clone();
    }
    input
}

pub async fn synced(tab: &mut Tab, n: u32, conn: &Value) -> Value {
    tab.call(n, "api.schema.sync", asks(conn, json!({}))).await;
    tab.result(n).await
}

/// The message of a sync that fails.
async fn not_synced(tab: &mut Tab, n: u32, conn: &Value) -> String {
    tab.call(n, "api.schema.sync", asks(conn, json!({}))).await;
    let e: Value = serde_json::from_slice(&tab.frame(n).await.payload).unwrap();
    assert_eq!(e["outcome"], Value::Null, "{e}");
    e["message"].as_str().unwrap().to_owned()
}

pub async fn upload(tab: &mut Tab, n: u32, conn: &Value, bytes: &[u8]) -> Value {
    let start = json!({ "connId": conn, "fileName": "f", "size": bytes.len() });
    tab.call(n, "api.uploads.start", start).await;
    let id = tab.result(n).await["uploadId"].clone();
    let part = json!({ "connId": conn, "uploadId": id, "index": 0, "data": BASE64.encode(bytes) });
    tab.call(n + 1, "api.uploads.part", part).await;
    tab.result(n + 1).await;
    let finish = json!({ "connId": conn, "uploadId": id });
    tab.call(n + 2, "api.uploads.finish", finish).await;
    tab.result(n + 2).await;
    id
}

/// Uploads `files` as a schema.
pub async fn uploaded(tab: &mut Tab, n: u32, conn: &Value, files: &[(&str, &[u8])]) -> Value {
    let mut given = Vec::new();
    for (at, (path, bytes)) in files.iter().enumerate() {
        let id = upload(tab, n + 1 + 3 * at as u32, conn, bytes).await;
        given.push(json!({ "uploadId": id, "path": path }));
    }
    let input = json!({ "connId": conn, "kind": "grpc", "files": given });
    tab.call(n, "api.schema.upload", input).await;
    tab.result(n).await
}

#[tokio::test]
async fn a_schema_is_reflected_kept_by_version_and_its_breaking_changes_are_told() {
    let mut b = Bench::start().await;
    let api = Api::start(None).await;
    api.reflects(Reflects::On(
        "v1",
        shop_files(""),
        vec!["shop.v1.Ghost".into()],
    ));
    let url = format!("http://127.0.0.1:{}", api.port);
    let (id, conn) = b.api(1, fields(&url), json!({})).await;
    // Opened with no copy: synced by itself.
    let store = b.t.server.store();
    let from = std::time::Instant::now();
    while store
        .api_schema(&id, "grpc")
        .unwrap()
        .is_none_or(|r| r.current.is_none())
    {
        assert!(from.elapsed() < Duration::from_secs(20), "not synced");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let out = synced(&mut b.admin, 10, &conn).await;
    assert_eq!(out["outcome"], "unchanged", "{out}");
    assert_eq!(out["undescribed"], json!(["shop.v1.Ghost"]));
    let got = api.got();
    assert!(got.iter().all(|g| g.path.contains(".v1.")), "{got:?}");
    assert!(got[0].headers.get("authorization").is_none());

    let get = |method: Option<&str>| json!({ "connId": conn, "kind": "grpc", "method": method });
    b.admin.call(11, "api.schema.get", get(None)).await;
    let all = b.admin.result(11).await;
    assert_eq!(all["services"].as_array().unwrap().len(), 1, "{all}");
    let method = |n: usize| all["services"][0]["methods"][n].clone();
    assert_eq!(
        method(1),
        json!({ "name": "Watch", "input": "shop.v1.GetRequest", "output": "shop.v1.Item",
                "clientStreaming": false, "serverStreaming": true, "deprecated": false })
    );
    assert_eq!(all["types"], json!([]));
    b.admin
        .call(12, "api.schema.get", get(Some("shop.v1.Shop/Get")))
        .await;
    let one = b.admin.result(12).await;
    let item = one["types"].as_array().unwrap().iter();
    let item = item.clone().find(|t| t["name"] == "shop.v1.Item").unwrap();
    assert_eq!(item["fields"][1]["name"], "priceCents");
    assert_eq!(item["fields"][1]["type"], "int64");
    b.admin
        .call(13, "api.schema.get", get(Some("shop.v1.Shop/None")))
        .await;
    b.admin.error(13, Code::NotFound).await;

    // A viewer syncs too; a version that breaks callers is told to who opened the API.
    let mut vic = person(&b.t, &mut b.admin, 14, "human:oidc:vic", "viewer").await;
    vic.subscribe_events(1).await;
    let theirs = connect(&mut vic, 2, &id).await;
    let less = shop("").replace("rpc Watch(GetRequest) returns (stream Item);", "");
    let less = compiled(&[
        ("shop/v1/item.proto", ITEM.to_owned()),
        ("shop/v1/shop.proto", less),
    ]);
    api.reflects(Reflects::On("v1", less, Vec::new()));
    let out = synced(&mut vic, 3, &theirs).await;
    assert_eq!(
        (&out["outcome"], &out["version"]),
        (&json!("new"), &json!(2))
    );
    assert_eq!(out["counts"]["breaking"], 1, "{out}");
    let event = vic.event(1, |e| e["kind"] == "ApiSchemaChanged").await;
    assert_eq!(
        event,
        json!({ "kind": "ApiSchemaChanged", "profile": id, "schema": "grpc", "version": 2, "breaking": 1 })
    );
    let kind = json!({ "connId": theirs, "kind": "grpc" });
    vic.call(4, "api.schema.versions", kind).await;
    let versions = vic.result(4).await;
    assert_eq!(versions["current"], 2);
    assert_eq!(versions["environment"], "dev");
    assert_eq!(versions["versions"][0]["methods"], 4, "{versions}");
    assert_eq!(versions["versions"][1]["source"], "reflection");
    assert_eq!(versions["versions"][1]["fetchedBy"], "human:oidc:vic");
    for (n, from, to) in [(5, 1, 2), (6, 2, 1)] {
        let input = json!({ "connId": theirs, "kind": "grpc", "from": from, "to": to });
        vic.call(n, "api.schema.changes", input).await;
        let changes = vic.result(n).await;
        assert!(
            changes.to_string().contains("shop.v1.Shop/Watch"),
            "{changes}"
        );
        assert_eq!(changes["breaking"], u32::from(from == 1), "{changes}");
    }

    // A failure keeps the copy and says why.
    api.reflects(Reflects::Off);
    let why = not_synced(&mut vic, 7, &theirs).await;
    assert!(why.contains("reflection is off"), "{why}");
    let kind = json!({ "connId": theirs, "kind": "grpc" });
    vic.call(8, "api.schema.versions", kind).await;
    let versions = vic.result(8).await;
    assert_eq!(versions["current"], 2);
    assert_eq!(versions["lastAttempt"]["outcome"], "failed", "{versions}");
    // Asked again too soon without force: no call.
    let before = api.got().len();
    let soon = json!({ "connId": theirs, "kind": "grpc" });
    vic.call(9, "api.schema.sync", soon).await;
    assert_eq!(vic.result(9).await["outcome"], "recent");
    assert_eq!(api.got().len(), before);

    let done = b.done("api.schema.sync");
    let entry = serde_json::to_value(done.last().unwrap()).unwrap();
    assert_eq!(entry["detail"]["protocol"], "grpc", "{entry}");
    assert_eq!(entry["detail"]["profile"], *id, "{entry}");
}

#[tokio::test]
async fn the_schema_is_asked_for_with_its_own_credential_and_only_editors_change_its_source() {
    let mut b = Bench::start().await;
    let api = Api::start(None).await;
    let other = Api::start(None).await;
    let basic = format!("Basic {}", BASE64.encode(format!("reader:{SECRET}")));
    api.reflects(Reflects::Asks(basic.clone(), shop_files("")));
    other.reflects(Reflects::On("v1alpha", shop_files(""), Vec::new()));
    let mut f = fields(&format!("http://127.0.0.1:{}", api.port));
    let second = json!({ "id": "other", "name": "other", "baseUrl": "http://127.0.0.1:9",
        "grpcUrl": format!("http://127.0.0.1:{}", other.port) });
    f["environments"].as_array_mut().unwrap().push(second);
    f["schema"] = json!({ "credential": "basic", "username": "reader" });
    f["extraSchemes"] = json!([{ "type": "bearer", "name": "bearerAuth" }]);
    let secrets = json!({ "secrets": { "schema.secret": SECRET,
        "environments.dev.schemes.bearerAuth.token": "calls-only" } });
    let (id, conn) = b.api(1, f.clone(), secrets).await;
    let out = synced(&mut b.admin, 10, &conn).await;
    assert_eq!(out["version"], 1, "{out}");
    for got in api.got() {
        assert_eq!(got.headers["authorization"], *basic);
    }

    // A person's own credential of the environment is not used for it.
    let mut ed = person(&b.t, &mut b.admin, 11, "human:oidc:ed", "operator").await;
    let theirs = connect(&mut ed, 1, &id).await;
    let own = json!({ "connId": theirs, "field": "environments.dev.schemes.bearerAuth",
        "value": "eds-own-token" });
    ed.call(3, "api.mine.secrets.set", own).await;
    ed.result(3).await;
    // Nor can they give one of their own for the schema.
    let own = json!({ "connId": theirs, "field": "schema.secret", "value": "eds-own-token" });
    ed.call(4, "api.mine.secrets.set", own).await;
    ed.error(4, Code::InvalidArgument).await;
    let before = api.got().len();
    synced(&mut ed, 2, &theirs).await;
    let got = api.got();
    assert!(got.len() > before);
    assert!(
        got.iter()
            .all(|g| !format!("{:?}", g.headers).contains("eds-own-token"))
    );
    assert!(got.iter().all(|g| g.headers["authorization"] == *basic));

    // Another environment: v1alpha there. Only for who edits the API.
    let mut vic = person(&b.t, &mut b.admin, 12, "human:oidc:vic", "viewer").await;
    let viewers = connect(&mut vic, 1, &id).await;
    let elsewhere = asks(&viewers, json!({ "environment": "other" }));
    vic.call(2, "api.schema.sync", elsewhere).await;
    vic.error(2, Code::PermissionDenied).await;
    assert!(other.got().is_empty());
    let unknown = asks(&viewers, json!({ "environment": "none" }));
    vic.call(3, "api.schema.sync", unknown).await;
    vic.error(3, Code::InvalidArgument).await;
    let elsewhere = asks(&conn, json!({ "environment": "other" }));
    b.admin.call(13, "api.schema.sync", elsewhere).await;
    assert_eq!(b.admin.result(13).await["outcome"], "unchanged");
    let paths: Vec<_> = other.got().into_iter().map(|g| g.path).collect();
    assert_eq!(paths.len(), 2, "{paths:?}");
    assert!(paths[1].contains(".v1alpha."));

    // A refused credential is said without it, whatever the API repeats.
    api.reflects(Reflects::Asks("Basic other".into(), Vec::new()));
    let back = asks(&conn, json!({ "environment": "dev" }));
    b.admin.call(14, "api.schema.sync", back).await;
    let e = String::from_utf8_lossy(&b.admin.frame(14).await.payload).into_owned();
    assert!(
        e.contains("16 UNAUTHENTICATED") && e.contains("schema credential"),
        "{e}"
    );
    let bare = BASE64.encode(format!("reader:{SECRET}"));
    assert!(!e.contains(SECRET) && !e.contains(&bare), "{e}");
    let audit = serde_json::to_string(&b.log.entries()).unwrap();
    assert!(!audit.contains(SECRET) && !audit.contains(&bare));

    // An address that changes takes the credential along: the new one gets nothing.
    f["environments"][0]["grpcUrl"] = json!(format!("http://127.0.0.1:{}", other.port));
    f["environments"].as_array_mut().unwrap().truncate(1);
    b.admin.call(15, "profiles.get", json!({ "id": id })).await;
    let etag = b.admin.result(15).await["etag"].clone();
    f["environments"][0]["grpcUrl"] = json!("http://127.0.0.1:1");
    let change = json!({ "id": id, "etag": etag, "fields": f });
    b.admin.call(16, "profiles.update", change).await;
    b.admin.result(16).await;
    let owner = json!({ "owner": { "kind": "profile", "id": id } });
    b.admin.call(17, "secrets.status", owner).await;
    let kept = b.admin.result(17).await;
    assert!(!kept.to_string().contains("schema.secret"), "{kept}");
}

#[tokio::test]
async fn a_hostile_reflection_is_refused_and_keeps_nothing() {
    let mut b = Bench::start().await;
    let api = Api::start(None).await;
    api.reflects(Reflects::Web);
    let url = format!("http://127.0.0.1:{}", api.port);
    let (id, conn) = b.api(1, fields(&url), json!({})).await;
    let file = |name: String, imports: Vec<String>, service: bool| FileDescriptorProto {
        name: Some(name),
        package: Some("a".into()),
        dependency: imports,
        service: match service {
            true => vec![prost_types::ServiceDescriptorProto {
                name: Some("S".into()),
                ..Default::default()
            }],
            false => Vec::new(),
        },
        syntax: Some("proto3".into()),
        ..Default::default()
    };
    let files = |all: Vec<FileDescriptorProto>| {
        let all = all.iter().map(prost::Message::encode_to_vec);
        Some(Said::Files(Files {
            file: all.collect(),
        }))
    };
    let listed = |names: Vec<String>| {
        let service = names.into_iter().map(|name| Service { name });
        Some(Said::Services(Services {
            service: service.collect(),
        }))
    };
    let with = |f: Answers| Reflects::With(f);
    let one = move || listed(vec!["a.S".into()]);
    type Case = (&'static str, Reflects, &'static str);
    let cases: Vec<Case> = vec![
        (
            "a web page",
            Reflects::Web,
            "did not answer as gRPC does: HTTP 200",
        ),
        (
            "every file names one more",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                Question::Symbol(_) => files(vec![file("0".into(), vec!["1".into()], true)]),
                Question::File(n) => {
                    let next = n.parse::<u32>().unwrap() + 1;
                    files(vec![file(n.clone(), vec![next.to_string()], false)])
                }
            })),
            "names too many files",
        ),
        (
            "another file than asked for",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                Question::Symbol(_) => files(vec![file("0".into(), vec!["1".into()], true)]),
                Question::File(_) => files(vec![file("x".into(), Vec::new(), false)]),
            })),
            "sent another file",
        ),
        (
            "two files with one name",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => files(vec![
                    file("0".into(), Vec::new(), true),
                    file("0".into(), Vec::new(), false),
                ]),
            })),
            "two files named 0",
        ),
        (
            "files that import each other",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => files(vec![
                    file("0".into(), vec!["1".into()], true),
                    file("1".into(), vec!["0".into()], false),
                ]),
            })),
            "does not hold",
        ),
        (
            "bytes that are no file",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => Some(Said::Files(Files {
                    file: vec![vec![0xff; 100]],
                })),
            })),
            "sent",
        ),
        (
            "a long name for every service",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => {
                    let mut long = file("n".repeat(500_000), Vec::new(), true);
                    let service = |n| prost_types::ServiceDescriptorProto {
                        name: Some(format!("S{n}")),
                        ..Default::default()
                    };
                    long.service.extend((0..20_000).map(service));
                    files(vec![long])
                }
            })),
            "too long a name",
        ),
        (
            "an import for every byte",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => files(vec![file("0".into(), vec![String::new(); 100_000], true)]),
            })),
            "too many imports",
        ),
        (
            "too many services",
            with(Arc::new(move |_| {
                listed((0..3000).map(|n| format!("a.S{n}")).collect())
            })),
            "lists too many services",
        ),
        (
            "a service of no file",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => files(vec![file("0".into(), Vec::new(), false)]),
            })),
            "describes none of its services",
        ),
        (
            "more than fits",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => Some(Said::Error(Error {
                    code: 5,
                    message: "x".repeat(17 << 20),
                })),
            })),
            "more than 16 MiB",
        ),
        (
            "gone in the middle",
            with(Arc::new(move |q| match q {
                Question::Services(_) => one(),
                _ => None,
            })),
            "did not answer as gRPC does",
        ),
    ];
    for (n, (what, how, why)) in cases.into_iter().enumerate() {
        api.reflects(how);
        let said = not_synced(&mut b.admin, 10 + n as u32, &conn).await;
        assert!(said.contains(why), "{what}: {said}");
        assert!(said.len() < 1000, "{what}: {} bytes", said.len());
    }
    let row = b.t.server.store().api_schema(&id, "grpc").unwrap().unwrap();
    assert!(row.current.is_none());
}

#[tokio::test]
async fn files_make_a_schema_for_everyone_and_nothing_they_name_is_fetched() {
    let mut b = Bench::start().await;
    let api = Api::start(None).await;
    api.reflects(Reflects::On("v1", shop_files(""), Vec::new()));
    let url = format!("http://127.0.0.1:{}", api.port);
    // No gRPC address: files are all it has.
    let mut f = fields(&url);
    f["environments"][0]
        .as_object_mut()
        .unwrap()
        .remove("grpcUrl");
    let (_, bare) = b.api(1, f, json!({})).await;
    let why = not_synced(&mut b.admin, 5, &bare).await;
    assert!(
        why.contains("no environment of this API has a gRPC address"),
        "{why}"
    );
    let get = json!({ "connId": bare, "kind": "grpc" });
    b.admin.call(6, "api.schema.get", get).await;
    let none = String::from_utf8_lossy(&b.admin.frame(6).await.payload).into_owned();
    assert!(none.contains("no schema copy yet"), "{none}");
    let text = shop("");
    let out = uploaded(
        &mut b.admin,
        10,
        &bare,
        &[("shop/v1/shop.proto", text.as_bytes())],
    )
    .await;
    assert_eq!(
        out,
        json!({ "missing": [{ "name": "shop/v1/item.proto", "neededBy": "shop/v1/shop.proto" }] })
    );
    let bad = uploaded(
        &mut b.admin,
        20,
        &bare,
        &[("a.proto", b"syntax = \"proto3\";\nmessage {")],
    )
    .await;
    assert_eq!(bad["refused"]["file"], "a.proto", "{bad}");
    assert_eq!(bad["refused"]["line"], 2, "{bad}");
    let bad = uploaded(&mut b.admin, 30, &bare, &[("a.proto", &[0xff, 0xfe])]).await;
    assert_eq!(bad["refused"]["message"], "not UTF-8 text", "{bad}");
    let none = uploaded(&mut b.admin, 40, &bare, &[("a.proto", ITEM.as_bytes())]).await;
    assert_eq!(
        none["refused"]["message"], "the files declare no service",
        "{none}"
    );
    let files: [(&str, &[u8]); 2] = [
        ("shop/v1/shop.proto", text.as_bytes()),
        ("shop/v1/item.proto", ITEM.as_bytes()),
    ];
    let out = uploaded(&mut b.admin, 50, &bare, &files).await;
    assert_eq!(out["sync"]["version"], 1, "{out}");
    // The same as a descriptor set changes nothing.
    let set = prost_types::FileDescriptorSet {
        file: shop_files(""),
    }
    .encode_to_vec();
    let out = uploaded(&mut b.admin, 60, &bare, &[("shop.binpb", &set)]).await;
    assert_eq!(out["sync"]["outcome"], "unchanged", "{out}");

    // Two that are not .proto, a path with a line in it, and another person's upload.
    let own = upload(&mut b.admin, 70, &bare, &set).await;
    let ask = |files: Value| json!({ "connId": bare, "kind": "grpc", "files": files });
    let file = |path: &str| json!({ "uploadId": own, "path": path });
    for (n, files) in [
        (74, json!([file("a.binpb"), file("b.binpb")])),
        (75, json!([file("a\n.proto")])),
        (76, json!([])),
    ] {
        b.admin.call(n, "api.schema.upload", ask(files)).await;
        b.admin.error(n, Code::InvalidArgument).await;
    }

    // An uploaded schema stays until an editor takes it from an environment.
    let (id, conn) = b.api(100, fields(&url), json!({})).await;
    synced(&mut b.admin, 102, &conn).await;
    let more = shop("rpc Count(GetRequest) returns (Summary);");
    let files: [(&str, &[u8]); 2] = [
        ("shop/v1/shop.proto", more.as_bytes()),
        ("shop/v1/item.proto", ITEM.as_bytes()),
    ];
    let out = uploaded(&mut b.admin, 110, &conn, &files).await;
    assert_eq!(out["sync"]["version"], 2, "{out}");
    let why = not_synced(&mut b.admin, 120, &conn).await;
    assert!(why.contains("this schema was uploaded"), "{why}");
    let mut op = person(&b.t, &mut b.admin, 121, "human:oidc:op", "operator").await;
    let theirs = connect(&mut op, 1, &id).await;
    let back = asks(&theirs, json!({ "environment": "dev" }));
    op.call(2, "api.schema.sync", back).await;
    op.error(2, Code::PermissionDenied).await;
    let mine = upload(&mut op, 10, &theirs, &set).await;
    let input =
        json!({ "connId": theirs, "kind": "grpc", "files": [{ "uploadId": mine, "path": "s" }] });
    op.call(3, "api.schema.upload", input).await;
    op.error(3, Code::PermissionDenied).await;
    let back = asks(&conn, json!({ "environment": "dev" }));
    b.admin.call(122, "api.schema.sync", back).await;
    let out = b.admin.result(122).await;
    assert_eq!(
        (&out["version"], &out["counts"]["breaking"]),
        (&json!(3), &json!(1)),
        "{out}"
    );
}

#[tokio::test]
async fn it_goes_through_the_line_the_policy_the_apis_ca_and_its_certificate() {
    use crate::tree::{direct, forwarding_proxy, from_host, from_proxy, proxy, refusing_proxy};
    let mut b = Bench::start().await;
    let company = crate::api_certificates::Company::new();
    let api = Api::start(Some(company.acceptor("localhost"))).await;
    api.reflects(Reflects::On("v1", shop_files(""), Vec::new()));
    let (cert, key) = company.signs("client");
    let port = forwarding_proxy().await;
    let through = proxy(&mut b.admin, 100, "corp", port, direct()).await;
    let sshd = crate::docker::lab().await;
    let host = crate::docker::team_host(&sshd, "jump", json!({ "kind": "personal" }));
    b.admin.call(110, "sshHosts.create", host).await;
    let host = b.admin.result(110).await["id"].clone();
    let url = format!("https://localhost:{}", api.port);
    for (n, line) in [
        (200, direct()),
        (300, from_proxy(&through)),
        (400, from_host(&host)),
    ] {
        let mut f = fields(&url);
        f["tls"] = json!({ "hosts": [{ "host": "localhost", "caPem": company.ca, "clientCertPem": cert }] });
        let more = json!({ "owner": { "kind": "personal" }, "line": line,
            "secrets": { "tls.hosts.localhost.clientKeyPem": key } });
        let (_, conn) = b.api(n, f, more).await;
        let before = api.got().len();
        let out = synced(&mut b.admin, n + 2, &conn).await;
        assert_eq!(out["version"], 1, "{out}");
        assert!(api.got().len() > before);
    }
    assert!(api.got().iter().all(|g| g.certificate));

    // Without the company's CA, and without a certificate of its clients: refused.
    let reached = api.got().len();
    let mut f = fields(&url);
    let own = json!({ "owner": { "kind": "personal" } });
    let (_, conn) = b.api(500, f.clone(), own.clone()).await;
    let why = not_synced(&mut b.admin, 502, &conn).await;
    assert!(why.contains("certificate"), "{why}");
    f["tls"] = json!({ "hosts": [{ "host": "localhost", "caPem": company.ca }] });
    let (_, conn) = b.api(510, f, own.clone()).await;
    not_synced(&mut b.admin, 512, &conn).await;
    // A proxy that refuses: never direct.
    let down = refusing_proxy(407).await;
    let refusing = proxy(&mut b.admin, 520, "down", down, direct()).await;
    let mut line = own.clone();
    line["line"] = from_proxy(&refusing);
    let (_, conn) = b.api(530, fields(&url), line).await;
    not_synced(&mut b.admin, 532, &conn).await;
    assert_eq!(api.got().len(), reached);

    // An address the policy refuses.
    let (_, conn) = b
        .api(540, fields("http://169.254.169.254:50051"), own.clone())
        .await;
    let why = not_synced(&mut b.admin, 542, &conn).await;
    assert!(why.contains("cloud metadata"), "{why}");
    // TLS without HTTP/2 is said to be that.
    let old = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = old.local_addr().unwrap().port();
    let acceptor = company.acceptor("localhost");
    let mut http1 = (**acceptor.config()).clone();
    http1.alpn_protocols = vec![b"http/1.1".to_vec()];
    let acceptor = TlsAcceptor::from(Arc::new(http1));
    tokio::spawn(async move {
        while let Ok((tcp, _)) = old.accept().await {
            let _ = acceptor.accept(tcp).await;
        }
    });
    let mut f = fields(&format!("https://localhost:{port}"));
    f["tls"] =
        json!({ "hosts": [{ "host": "localhost", "caPem": company.ca, "clientCertPem": cert }] });
    let more = json!({ "owner": { "kind": "personal" }, "secrets": { "tls.hosts.localhost.clientKeyPem": key } });
    let (_, conn) = b.api(560, f, more).await;
    let why = not_synced(&mut b.admin, 562, &conn).await;
    assert!(why.contains("does not offer HTTP/2"), "{why}");
}

/// An API that ends every connection with a text of its own.
async fn going_away(why: &'static str) -> u16 {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = listener.accept().await {
            tokio::spawn(async move {
                // The preface of HTTP/2; then its settings, and GOAWAY with ENHANCE_YOUR_CALM.
                tcp.read_exact(&mut [0; 24]).await.unwrap();
                let mut out = vec![0, 0, 0, 4, 0, 0, 0, 0, 0];
                let length = u8::try_from(8 + why.len()).unwrap();
                out.extend([0, 0, length, 7, 0, 0, 0, 0, 0]);
                out.extend([0, 0, 0, 0, 0, 0, 0, 11]);
                out.extend(why.as_bytes());
                tcp.write_all(&out).await.unwrap();
                let mut rest = Vec::new();
                let _ = tcp.read_to_end(&mut rest).await;
            });
        }
    });
    port
}

#[tokio::test]
async fn what_an_api_repeats_of_the_schema_credential_stays_out_of_answer_row_and_audit() {
    let mut b = Bench::start().await;
    let api = Api::start(None).await;
    let port = going_away(SECRET).await;
    // A type whose name is the credential: the schema does not hold, and the reason names it.
    let bad = compiled(&[(
        "a.proto",
        "syntax = \"proto3\"; package a; message M { M m = 1; } service S { rpc G(M) returns (M); }"
            .to_owned(),
    )]);
    let mut bad = bad[0].clone();
    // Long before it, so that a text cut first would keep a part of it.
    let long = format!(".{}{SECRET}", "x".repeat(282));
    bad.message_type[0].field[0].type_name = Some(long);
    api.reflects(Reflects::On("v1", vec![bad], Vec::new()));
    for (n, port, why) in [
        (100, port, "excessive load"),
        (200, api.port, "does not hold"),
    ] {
        let mut f = fields(&format!("http://127.0.0.1:{port}"));
        f["schema"] = json!({ "credential": "header", "headerName": "x-key" });
        let secrets = json!({ "secrets": { "schema.secret": SECRET } });
        let (id, conn) = b.api(n, f, secrets).await;
        let said = not_synced(&mut b.admin, n + 2, &conn).await;
        assert!(said.contains(why), "{said}");
        let row = b.t.server.store().api_schema(&id, "grpc").unwrap().unwrap();
        let kept = row.last_attempt.unwrap().error.unwrap();
        assert_eq!(kept, said);
        // Not a part of it either.
        for text in [said, serde_json::to_string(&b.log.entries()).unwrap()] {
            assert!(!text.contains(&SECRET[..8]), "{text}");
        }
    }
}

#[tokio::test]
async fn what_an_api_repeats_of_a_sent_header_stays_out_of_the_error_and_the_audit() {
    let mut b = Bench::start().await;
    let port = going_away(SECRET).await;
    let mut f = fields("http://127.0.0.1:9");
    f["environments"][0]["baseUrl"] = json!(format!("http://127.0.0.1:{port}"));
    let (id, conn) = b.api(100, f, json!({})).await;
    let request = json!({ "kind": "request", "name": "r", "method": "GET", "path": "/", "params": [],
        "headers": [{ "name": "x-key", "value": SECRET }], "auth": { "kind": "none" },
        "variables": {}, "settings": { "httpVersion": "2" } });
    let input = json!({ "connId": conn, "environment": "dev", "request": request });
    b.admin.call(102, "api.send.read", input).await;
    let e: Value = serde_json::from_slice(&b.admin.frame(102).await.payload).unwrap();
    let said = e["message"].as_str().unwrap();
    assert!(said.contains("excessive load"), "{said}");
    let user = b.t.server.store().account_by_username("admin").unwrap();
    let user = user.unwrap().principal_id();
    let kept = b.t.server.store().api_history(&id, &user, 0).unwrap();
    assert!(
        kept.is_empty(),
        "a send without an answer is not in history"
    );
    for text in [said, &serde_json::to_string(&b.log.entries()).unwrap()] {
        assert!(!text.contains(&SECRET[..8]), "{text}");
    }
}

#[tokio::test]
async fn a_kept_version_that_cannot_be_read_is_said_and_holds_no_new_one_back() {
    let mut b = Bench::start().await;
    let api = Api::start(None).await;
    let (id, conn) = b
        .api(
            100,
            fields(&format!("http://127.0.0.1:{}", api.port)),
            json!({}),
        )
        .await;
    let item = |more: &str| {
        format!("syntax = \"proto3\"; message A {{}} service S {{ rpc G(A) returns (A); {more} }}")
    };
    let first = item("");
    uploaded(&mut b.admin, 102, &conn, &[("a.proto", first.as_bytes())]).await;
    let store = b.t.server.store();
    let row = store.api_schema(&id, "grpc").unwrap().unwrap();
    let meta = mightyconsole_server::store::api_specs::VersionMeta {
        version: 2,
        fetched_at: 1,
        fetched_by: "x".into(),
        sha256: "x".into(),
        bytes: 0,
        title: "upload".into(),
        info_version: String::new(),
        endpoints: 1,
    };
    let broken = mightyconsole_server::store::api_specs::compress(b"\x0a\x05no").unwrap();
    store
        .put_api_schema_version(&id, "grpc", row, meta, [Some(broken), None, None])
        .unwrap();
    let get = asks(&conn, json!({}));
    b.admin.call(110, "api.schema.get", get).await;
    let e: Value = serde_json::from_slice(&b.admin.frame(110).await.payload).unwrap();
    let why = "version 2 of the schema cannot be read";
    assert!(e["message"].as_str().unwrap().contains(why), "{e}");
    let next = item("rpc H(A) returns (A);");
    let out = uploaded(&mut b.admin, 120, &conn, &[("a.proto", next.as_bytes())]).await;
    let out = &out["sync"];
    assert_eq!(
        (&out["outcome"], &out["version"]),
        (&json!("new"), &json!(3))
    );
    assert!(out["error"].as_str().unwrap().contains(why), "{out}");
    assert_eq!(out["counts"], Value::Null);
    let row = store.api_schema(&id, "grpc").unwrap().unwrap();
    assert!(row.last_attempt.unwrap().error.unwrap().contains(why));
}

#[tokio::test]
async fn the_background_check_syncs_a_reflected_schema_reached_directly_only() {
    let mut b = Bench::start().await;
    let (api, other) = (Api::start(None).await, Api::start(None).await);
    let basic = format!("Basic {}", BASE64.encode(format!("reader:{SECRET}")));
    api.reflects(Reflects::Asks(basic.clone(), shop_files("")));
    other.reflects(Reflects::On("v1", shop_files(""), Vec::new()));
    let url = |api: &Api| format!("http://127.0.0.1:{}", api.port);
    let mut f = fields(&url(&api));
    f["schema"] = json!({ "credential": "basic", "username": "reader" });
    let secrets = json!({ "secrets": { "schema.secret": SECRET } });
    let (direct, conn) = b.api(1, f, secrets).await;
    synced(&mut b.admin, 3, &conn).await;
    let (uploads, conn) = b.api(10, fields(&url(&other)), json!({})).await;
    synced(&mut b.admin, 12, &conn).await;
    let set = prost_types::FileDescriptorSet {
        file: shop_files("rpc Count(GetRequest) returns (Summary);"),
    };
    let set = set.encode_to_vec();
    let out = uploaded(&mut b.admin, 20, &conn, &[("shop.binpb", &set)]).await;
    assert_eq!(out["sync"]["version"], 2, "{out}");
    let line = json!({ "from": { "kind": "server" }, "method": "command",
        "program": "/bin/true", "args": [] });
    let routed = json!({ "tool": "api", "name": "Routed", "owner": { "kind": "shared" },
        "fields": fields(&url(&other)), "line": line });
    b.admin.call(30, "profiles.create", routed).await;
    let routed = b.admin.result(30).await["id"].as_str().unwrap().to_owned();
    let store = b.t.server.store();
    let now = security_types::unix_now_ms();
    store
        .note_api_opened(&routed, "human:oidc:vic", now)
        .unwrap();

    // Synced just now: left alone.
    let check = mightyconsole_server::tools::api::background::check_due;
    assert_eq!(check(b.t.server.hub(), now).await, 0);
    // Later: the one that is reflected and reached directly.
    for id in [&direct, &uploads] {
        let mut row = store.api_schema(id, "grpc").unwrap().unwrap();
        row.last_attempt.as_mut().unwrap().at = 0;
        store.put_api_schema(id, "grpc", &row).unwrap();
    }
    let (before, elsewhere) = (api.got().len(), other.got().len());
    assert_eq!(check(b.t.server.hub(), now).await, 1);
    let got = api.got();
    assert!(got.len() > before);
    assert!(
        got[before..]
            .iter()
            .all(|g| g.headers["authorization"] == *basic)
    );
    assert_eq!(other.got().len(), elsewhere);
    assert!(store.api_schema(&routed, "grpc").unwrap().is_none());
    let row = store.api_schema(&uploads, "grpc").unwrap().unwrap();
    assert_eq!(row.current, Some(2));

    let mut done = b.done("api.schema.sync");
    done.retain(|e| e.principal_chain[0].id == "system:api-sync");
    assert_eq!(done.len(), 1, "{done:?}");
    let entry = serde_json::to_value(&done[0]).unwrap();
    assert_eq!(entry["detail"]["trigger"], "background", "{entry}");
    assert_eq!(entry["detail"]["protocol"], "grpc", "{entry}");
    assert_eq!(entry["target"]["id"], *direct, "{entry}");
    assert!(!entry.to_string().contains(SECRET));
}

/// An API that does not answer holds no upload back, its answer does not replace one, and it is
/// asked once at a time.
#[tokio::test]
async fn an_upload_does_not_wait_for_an_api_and_stays_current() {
    let mut b = Bench::start().await;
    let api = Api::start(None).await;
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    api.reflects(Reflects::Held(Arc::clone(&gate), shop_files("")));
    let url = format!("http://127.0.0.1:{}", api.port);
    let (id, conn) = b.api(1, fields(&url), json!({})).await;
    let mut vic = person(&b.t, &mut b.admin, 5, "human:oidc:vic", "viewer").await;
    let theirs = connect(&mut vic, 1, &id).await;
    let calls = |n: usize| {
        let api = api.clone();
        async move { crate::api_live::until("a call", || api.got().len() >= n).await }
    };

    // Opening the API asks for it.
    calls(1).await;
    gate.add_permits(1);
    let store = Arc::clone(b.t.server.store());
    crate::api_live::until("the sync on open", || {
        let row = store.api_schema(&id, "grpc").unwrap();
        row.is_some_and(|r| r.current == Some(1))
    })
    .await;

    let start = api.got().len();
    vic.call(10, "api.schema.sync", asks(&theirs, json!({})))
        .await;
    calls(start + 1).await;
    b.admin
        .call(10, "api.schema.sync", asks(&conn, json!({})))
        .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(api.got().len(), start + 1, "asked twice at once");
    gate.add_permits(1);
    assert_eq!(vic.result(10).await["outcome"], "unchanged");
    calls(start + 2).await;
    gate.add_permits(1);
    assert_eq!(b.admin.result(10).await["outcome"], "unchanged");

    for (n, input) in [(20, json!({})), (40, json!({ "environment": "dev" }))] {
        let before = api.got().len();
        vic.call(n, "api.schema.sync", asks(&theirs, input)).await;
        calls(before + 1).await;
        let text = shop(&format!("rpc Up{n}(GetRequest) returns (Item);"));
        let files: [(&str, &[u8]); 2] = [
            ("shop/v1/item.proto", ITEM.as_bytes()),
            ("shop/v1/shop.proto", text.as_bytes()),
        ];
        let up = uploaded(&mut b.admin, n, &conn, &files).await["sync"].clone();
        assert_eq!(up["outcome"], "new", "{up}");
        gate.add_permits(1);
        let out = vic.result(n).await;
        assert_eq!(out["outcome"], "recent", "{out}");
        assert_eq!(out["version"], up["version"], "{out}");
        let row = store.api_schema(&id, "grpc").unwrap().unwrap();
        assert_eq!(json!(row.current), up["version"]);
        assert_eq!(row.definition.as_deref(), Some("upload"));
        // From the environment again.
        let before = api.got().len();
        let back = asks(&conn, json!({ "environment": "dev" }));
        b.admin.call(n + 10, "api.schema.sync", back).await;
        calls(before + 1).await;
        gate.add_permits(1);
        assert_eq!(b.admin.result(n + 10).await["outcome"], "new");
    }
}
