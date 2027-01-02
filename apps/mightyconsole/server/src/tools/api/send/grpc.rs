//! A gRPC call as a send (DOC-41 §8.2): the request is `POST /package.Service/Method`, its body the
//! message as JSON. The method and its types come from the API's current schema, so nothing is sent
//! that the schema does not know. A unary call answers as any send does. A streaming one goes on
//! as an open connection ([`super::super::live`]) once it has left: most APIs send no headers
//! before their first message.

use std::pin::Pin;

use bytes::Bytes;
use hyper::header::{HeaderMap, HeaderName, HeaderValue};
use prost_reflect::{DescriptorPool, MessageDescriptor, MethodDescriptor};
use rustls::ClientConfig;
use tokio::sync::mpsc;
use tokio_util::task::AbortOnDropHandle;

use super::*;
use crate::core::MASK;
use crate::core::live::{End, LiveEnd, MAX_SENT, Message, Out, Step, Written};
use crate::core::route::Via;
use crate::tools::api::grpc::json::{self, Shown as Json};
use crate::tools::api::grpc::{
    self, Call, Failure, Head, MAX_MESSAGE, Next, Opening, Status, status_name,
};
use crate::tools::api::http::{Exchange, ms, where_};
use crate::tools::api::requests::ApiRequestProtocol;
use crate::tools::api::schema;

/// Read on the way in: a message up to this size takes no time worth a thread.
const INLINE: usize = 32 * 1024;
/// The JSON of a status's details together; the others stay bytes.
const MAX_DETAILS: usize = 1024 * 1024;
const UNAUTHENTICATED: u32 = 16;

/// How a gRPC call ended (DOC-41 §8.2). A message is in the answer's `body`, as JSON.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiGrpcAnswer {
    /// None: the API gave no gRPC status, and `problem` says so.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<ApiGrpcStatus>,
    pub trailers: Vec<ApiHeaderValue>,
    /// The message has fields or types the schema does not know: they are shown as such.
    pub unknown: bool,
    /// Why there is no message, or no status.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
    /// Scripts or rules were set, and do not run for gRPC.
    pub not_run: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiGrpcStatus {
    pub code: u32,
    /// `NOT_FOUND`; empty for a code gRPC does not have.
    pub name: String,
    pub message: String,
    pub details: Vec<ApiGrpcDetail>,
}

/// One of a status's details.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiGrpcDetail {
    /// As the API names it: `type.googleapis.com/google.rpc.BadRequest`.
    #[serde(rename = "type")]
    pub url: String,
    /// The message as JSON; none when the schema does not have its type.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub json: Option<String>,
    /// Its bytes when there is no JSON.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub base64: Option<String>,
}

pub fn is_grpc(draft: &ApiItemDraft) -> bool {
    draft.protocol == Some(ApiRequestProtocol::Grpc)
}

fn bad(field: &str, message: impl Into<String>) -> Refused {
    Refused {
        field: field.into(),
        message: message.into(),
        names: Vec::new(),
    }
}

/// What a gRPC request does not have, checked before it is built (a draft may be sent unsaved).
pub(super) fn check(draft: &ApiItemDraft) -> Result<(), Refused> {
    requests::check_grpc(draft).map_err(|e| match e {
        crate::store::api_mine::MineError::Invalid { field, message } => bad(&field, message),
        other => bad("request", requests::mine_error(other).message),
    })
}

/// The gRPC address of `env`.
pub(super) fn base(env: &crate::tools::api::ApiEnvironmentTarget) -> Result<Url, Refused> {
    schema::grpc_url(env).map_err(|e| bad("environment", e.message))
}

/// The metadata of `headers`, the credential's among it.
pub(super) fn check_metadata(headers: &[(String, String)]) -> Result<(), Refused> {
    for (name, value) in headers {
        let at = || format!("request.headers.{name}");
        if grpc::reserved(name) {
            return Err(bad(
                &at(),
                format!("{name} is set by gRPC itself: take it out"),
            ));
        }
        let binary = name.trim().to_ascii_lowercase().ends_with("-bin");
        let parts = value.split(',').map(str::trim);
        if binary && !parts.into_iter().all(|p| grpc::base64(p).is_some()) {
            return Err(bad(
                &at(),
                format!("{name} takes Base64, as every name that ends in -bin"),
            ));
        }
    }
    Ok(())
}

/// Refuses the credentials that a gRPC call cannot carry as metadata.
pub(super) fn check_credential(built: &Built) -> Result<(), Refused> {
    let elsewhere = |place: &Place| !matches!(place, Place::Header(_));
    let placed = built.applied.place.as_ref().map(|(place, _)| place);
    let login = built.login.as_ref().map(|l| &l.place);
    if built.sign.is_some() || built.digest.is_some() || built.ntlm.is_some() {
        let why = "this sign-in signs an HTTP request or answers a challenge: gRPC takes one \
                   that is sent as metadata";
        return Err(bad("request.auth.scheme", why));
    }
    if placed.is_some_and(elsewhere) || login.is_some_and(elsewhere) {
        let why = "this sign-in goes in the query or a cookie: gRPC takes one that is sent as \
                   metadata";
        return Err(bad("request.auth.scheme", why));
    }
    Ok(())
}

/// A call ready to leave: its method, from the schema.
pub(super) struct Ready {
    method: MethodDescriptor,
    /// `package.Service`, for the audit.
    pub service: String,
    gzip: bool,
    vars: Variables,
}

/// The method of `built` in the API's current schema, and its message encoded in the body's place.
pub(super) async fn ready(
    store: &Arc<crate::store::Store>,
    profile_id: &str,
    built: &mut Built,
    gzip: bool,
    run: Option<&crate::tools::api::runs::RunSend>,
) -> Result<Ready, ToolError> {
    let text: Vec<u8> = built
        .body
        .iter()
        .flat_map(|piece| match piece {
            Piece::Bytes(b) => b.clone(),
            Piece::File(_) => Vec::new(),
        })
        .collect();
    let path = built.url.path().trim_start_matches('/').to_owned();
    let (store, profile_id, secrets) = (
        Arc::clone(store),
        profile_id.to_owned(),
        built.secrets.clone(),
    );
    let read = schema::in_turn(move || {
        let Some((pool, version)) = schema::current(&store, &profile_id)? else {
            let why = "this API has no gRPC schema yet: sync it or upload its .proto files";
            return Err(ToolError::invalid(TOOL, "schema", why));
        };
        let method = schema::method_of(&pool, &path).ok_or_else(|| {
            let why = format!("the schema (version {version}) has no method {path}");
            ToolError::invalid(TOOL, "request.path", why)
        })?;
        // With several messages to send, each comes on the open connection.
        if method.is_client_streaming() {
            return Ok((method, Vec::new()));
        }
        let text = String::from_utf8_lossy(&text);
        let bytes = encoded(&method.input(), &text, &secrets, "request.body.text")?;
        Ok((method, bytes))
    });
    let (method, bytes) = read.await?;
    if let Some(run) = run.filter(|_| streams(&method)) {
        let why = "it is a streaming call: open it by itself";
        run.skip(why);
        return Err(ToolError::new(ToolErrorKind::Conflict, TOOL, why));
    }
    built.body = vec![Piece::Bytes(bytes)];
    Ok(Ready {
        service: method.parent_service().full_name().to_owned(),
        method,
        gzip,
        vars: built.vars.probe(),
    })
}

fn streams(method: &MethodDescriptor) -> bool {
    method.is_client_streaming() || method.is_server_streaming()
}

/// `text` as the bytes of a message `of`. What the parser says may repeat a value: masked.
fn encoded(
    of: &MessageDescriptor,
    text: &str,
    secrets: &[String],
    field: &str,
) -> Result<Vec<u8>, ToolError> {
    let bytes = json::written(of, text).map_err(|e| {
        let why = format!(
            "not a {}: {}",
            of.full_name(),
            clip(&mask(&e, secrets), 500)
        );
        ToolError::invalid(TOOL, field, why)
    })?;
    if bytes.len() > MAX_SENT {
        let why = format!("a message has at most {} MiB", MAX_SENT >> 20);
        return Err(ToolError::invalid(TOOL, field, why));
    }
    Ok(bytes)
}

/// The JSON of a message, read off the async threads unless it is small.
async fn decoded(of: &MessageDescriptor, bytes: Bytes) -> Result<Result<Json, String>, ToolError> {
    if bytes.len() <= INLINE {
        return Ok(json::shown(of, &bytes));
    }
    let of = of.clone();
    schema::in_turn(move || Ok(json::shown(&of, &bytes))).await
}

/// Whether `bytes` hold a secret: their Base64 would hide it from the masking.
fn holds(bytes: &[u8], secrets: &[String]) -> bool {
    let text = String::from_utf8_lossy(bytes);
    mask(&text, secrets) != text
}

/// Headers or trailers of the API, secrets masked. The message and the details of the status are
/// shown apart: as they come, they are encoded. Without a status that can be read, the message is
/// here, decoded.
fn listed(headers: &HeaderMap, secrets: &[String]) -> Vec<ApiHeaderValue> {
    let value = |name: &HeaderName, v: &HeaderValue| {
        if name.as_str() == "grpc-message" {
            return mask(&grpc::message_text(v.as_bytes()), secrets);
        }
        let text = String::from_utf8_lossy(v.as_bytes());
        let binary = name.as_str().ends_with("-bin");
        let mut parts = text.split(',').filter_map(|p| grpc::base64(p.trim()));
        match binary && parts.any(|p| holds(&p, secrets)) {
            true => MASK.to_owned(),
            false => mask(&text, secrets),
        }
    };
    let status = Status::of(headers).is_some();
    headers
        .iter()
        .filter(|(name, _)| match name.as_str() {
            "grpc-status-details-bin" => false,
            "grpc-message" => !status,
            _ => true,
        })
        .map(|(name, v)| ApiHeaderValue {
            name: name.as_str().to_owned(),
            value: value(name, v),
            off: false,
        })
        .collect()
}

/// `all` for the page as far as `pool` has their types, secrets masked.
fn details_of(
    all: Vec<prost_types::Any>,
    pool: &DescriptorPool,
    secrets: &[String],
) -> Vec<ApiGrpcDetail> {
    let mut left = MAX_DETAILS;
    let details = all.into_iter().map(|any| {
        let name = any.type_url.rsplit('/').next().unwrap_or_default();
        let of = pool.get_message_by_name(name);
        let json = of.and_then(|of| json::shown_within(&of, &any.value, &mut left).ok());
        ApiGrpcDetail {
            base64: json.is_none().then(|| match holds(&any.value, secrets) {
                true => MASK.to_owned(),
                false => BASE64.encode(&any.value),
            }),
            json: json.map(|j| mask(&j.json, secrets)),
            url: mask(&any.type_url, secrets),
        }
    });
    details.collect()
}

/// `status` for the page, its details read off the async threads.
async fn status_of(
    status: Status,
    pool: &DescriptorPool,
    secrets: &[String],
) -> Result<ApiGrpcStatus, ToolError> {
    let (all, pool, hide) = (status.details, pool.clone(), secrets.to_vec());
    Ok(ApiGrpcStatus {
        details: match all.is_empty() {
            true => Vec::new(),
            false => schema::in_turn(move || Ok(details_of(all, &pool, &hide))).await?,
        },
        code: status.code,
        name: status_name(status.code).to_owned(),
        message: mask(&status.message, secrets),
    })
}

/// Why an answer without a gRPC status is none.
fn no_status(head: &Head) -> String {
    match head.is_grpc() {
        true => "the API ended the call without a gRPC status".to_owned(),
        false => format!(
            "HTTP {} without a gRPC status: something in front of the API may have answered, such \
             as a proxy without HTTP/2, or this is not its gRPC address",
            head.status
        ),
    }
}

/// What a call gave.
pub(super) struct Went {
    pub answer: Exchange,
    pub grpc: ApiGrpcAnswer,
    /// A streaming call goes on.
    pub open: Option<Box<Open>>,
}

impl Went {
    /// Whether the credential was refused.
    pub fn unauthenticated(&self) -> bool {
        let code = self.grpc.status.as_ref().map(|s| s.code);
        code == Some(UNAUTHENTICATED) || (code.is_none() && self.answer.status == 401)
    }
}

impl ApiGrpcAnswer {
    /// How it ended, for the audit; `status`: HTTP's.
    pub(super) fn audited(&self, status: u16) -> String {
        match &self.status {
            Some(status) => named(status),
            None => format!("HTTP {status} without a gRPC status"),
        }
    }
}

/// `5 NOT_FOUND`.
pub(super) fn named(status: &ApiGrpcStatus) -> String {
    audited(status.code)
}

impl Ready {
    pub fn method(&self) -> &str {
        self.method.name()
    }

    /// Sends the call on a connection of its own, within `left`.
    pub async fn send(
        &self,
        profile: &ConnectApiProfile,
        via: Via,
        tls: Option<Arc<ClientConfig>>,
        built: &Built,
        left: Duration,
    ) -> Result<Went, ToolError> {
        let url = built.url.url();
        let mut metadata = HeaderMap::new();
        for (name, value) in &built.headers {
            let not =
                || ToolError::invalid(TOOL, "request.headers", format!("{name}: not metadata"));
            let key = HeaderName::from_bytes(name.as_bytes()).map_err(|_| not())?;
            let mut value = HeaderValue::from_str(value).map_err(|_| not())?;
            let secret = |v: &str| built.secrets.iter().any(|s| s == v);
            value.set_sensitive(value.to_str().is_ok_and(secret));
            metadata.append(key, value);
        }
        let message = match built.body.first() {
            Some(Piece::Bytes(b)) if !self.method.is_client_streaming() => Some(b.as_slice()),
            _ => None,
        };
        let streams = streams(&self.method);
        let opening = Opening {
            path: built.url.path(),
            metadata,
            gzip: self.gzip,
            // An open call has no end the API should know.
            timeout: (!streams).then_some(left),
            max: MAX_MESSAGE,
        };
        let started = Instant::now();
        let work = async {
            let mut connector = crate::tools::api::client::connector(profile, via);
            let link = grpc::connect(&mut connector, tls, &url).await?;
            let mut call = Call::start(link, &url, opening).await?;
            if let Some(message) = message {
                // A call that is over says why when it is read.
                let _ = call.send(message).await;
                call.end();
            }
            match streams {
                true => Ok(self.opened(call, started, &built.secrets)),
                false => self.unary(call, started, &built.secrets).await,
            }
        };
        tokio::time::timeout(left, work).await.map_err(|_| {
            let seconds = left.as_secs_f64().ceil();
            let why = format!("{} did not answer within {seconds} s", where_(&url));
            ToolError::new(ToolErrorKind::Connect, TOOL, why)
        })?
    }

    fn opened(&self, call: Call, started: Instant, secrets: &[String]) -> Went {
        let answer = Exchange {
            version: "HTTP/2".to_owned(),
            connect_ms: call.connect_ms,
            tls_ms: call.tls_ms,
            tls: call.tls.clone(),
            total_ms: ms(started),
            ..Exchange::default()
        };
        Went {
            answer,
            grpc: ApiGrpcAnswer::default(),
            open: Some(Box::new(Open {
                call,
                method: self.method.clone(),
                vars: self.vars.probe(),
                secrets: secrets.to_vec(),
            })),
        }
    }

    async fn unary(
        &self,
        mut call: Call,
        started: Instant,
        secrets: &[String],
    ) -> Result<Went, ToolError> {
        let head = call.head().await?.clone();
        let mut answer = Exchange {
            version: "HTTP/2".to_owned(),
            status: head.status,
            headers: listed(&head.headers, secrets)
                .into_iter()
                .map(|h| (h.name, h.value))
                .collect(),
            connect_ms: call.connect_ms,
            tls_ms: call.tls_ms,
            tls: call.tls.clone(),
            first_byte_ms: ms(started),
            ..Exchange::default()
        };
        let mut out = ApiGrpcAnswer::default();
        let mut message = None;
        let ended = loop {
            match call.next().await {
                Ok(Next::Message(_)) if message.is_some() => {
                    out.problem = Some("the API answered with more than one message".to_owned());
                    break None;
                }
                Ok(Next::Message(m)) => message = Some(m),
                Ok(Next::End { status, trailers }) => break Some((status, trailers)),
                Err(Failure::Lost(e)) => return Err(*e),
                Err(Failure::TooLarge) => {
                    let most = MAX_MESSAGE >> 20;
                    out.problem = Some(format!("the API's message is over {most} MiB"));
                    break None;
                }
                Err(Failure::Unreadable(why)) => {
                    out.problem = Some(format!("the answer cannot be read: {why}"));
                    break None;
                }
            }
        };
        answer.bytes_in = call.bytes_in;
        if let Some((status, trailers)) = ended {
            out.trailers = listed(&trailers, secrets);
            let ok = status.as_ref().is_some_and(|s| s.code == 0);
            out.problem = match (&status, &message) {
                (None, _) => Some(no_status(&head)),
                (_, None) if ok => Some("the API said OK and sent no message".to_owned()),
                _ => None,
            };
            if let Some(status) = status {
                out.status = Some(status_of(status, self.method.parent_pool(), secrets).await?);
            }
        }
        if let Some(message) = message.filter(|_| out.problem.is_none()) {
            match decoded(&self.method.output(), message).await? {
                Ok(json) => {
                    answer.body = json.json.into_bytes();
                    out.unknown = json.unknown;
                }
                Err(why) => out.problem = Some(format!("the message cannot be shown: {why}")),
            }
        }
        answer.total_ms = ms(started);
        Ok(Went {
            answer,
            grpc: out,
            open: None,
        })
    }
}

/// A streaming call that has left.
pub struct Open {
    call: Call,
    method: MethodDescriptor,
    vars: Variables,
    secrets: Vec<String>,
}

impl Open {
    pub fn takes_messages(&self) -> bool {
        self.method.is_client_streaming()
    }

    /// Makes a message the person writes on the open call into its bytes, with the secrets that
    /// went into it. The variables are those of its opening.
    pub fn encoder(
        &self,
    ) -> impl Fn(Written) -> Result<(Out, Vec<String>), ToolError> + Send + Sync + 'static {
        let (of, vars) = (self.method.input(), self.vars.probe());
        move |written| {
            if written.with.is_some() {
                let why = "a gRPC message is JSON, with the answers of its opening";
                return Err(ToolError::invalid(TOOL, "text", why));
            }
            let mut vars = vars.probe();
            let text = vars.resolve(&written.text);
            vars.all_found().map_err(refused)?;
            if text.len() > MAX_SENT {
                let why = format!("a message has at most {} MiB", MAX_SENT >> 20);
                return Err(ToolError::invalid(TOOL, "text", why));
            }
            let secrets = with_encoded(std::mem::take(&mut vars.secrets_used));
            let bytes = encoded(&of, &text, &secrets, "text")?;
            Ok((Out::Encoded(bytes), secrets))
        }
    }

    /// What it gives from here on; `first` before the rest.
    pub fn steps(
        self: Box<Self>,
        first: Step,
        outgoing: Option<mpsc::Receiver<Out>>,
    ) -> Pin<Box<dyn futures_util::Stream<Item = Step> + Send>> {
        let mut call = self.call;
        let writer = outgoing.zip(call.sending()).map(|(mut from, to)| {
            AbortOnDropHandle::new(tokio::spawn(async move {
                // Dropping `to` says that no more come.
                while let Some(Out::Encoded(message)) = from.recv().await {
                    if !to.send(&message).await {
                        return;
                    }
                }
            }))
        });
        let reader = Reader {
            first: Some(first),
            call,
            of: self.method.output(),
            head: false,
            end: None,
            secrets: self.secrets,
            _writer: writer,
        };
        Box::pin(futures_util::stream::unfold(reader, |mut r| async move {
            let step = r.step().await;
            Some((step, r))
        }))
    }
}

struct Reader {
    first: Option<Step>,
    call: Call,
    of: MessageDescriptor,
    /// Its headers went to the page.
    head: bool,
    end: Option<End>,
    /// Those of the opening; what later messages bring, the connection masks itself.
    secrets: Vec<String>,
    _writer: Option<AbortOnDropHandle<()>>,
}

impl Reader {
    async fn step(&mut self) -> Step {
        if let Some(first) = self.first.take() {
            return first;
        }
        if let Some(end) = self.end.take() {
            return Step::End(end);
        }
        match self.read().await {
            Ok(step) => step,
            Err(end) => Step::End(end),
        }
    }

    async fn read(&mut self) -> Result<Step, End> {
        if !self.head {
            let head = self
                .call
                .head()
                .await
                .map_err(|e| (LiveEnd::Lost, Some(e.message)))?;
            let headers = listed(&head.headers, &self.secrets);
            let answer = serde_json::json!({ "status": head.status, "headers": headers });
            self.head = true;
            return Ok(Step::Answered { answer, note: None });
        }
        let message = match self.call.next().await {
            Ok(Next::Message(message)) => message,
            Ok(Next::End { status, trailers }) => return self.ended(status, &trailers).await,
            Err(Failure::Lost(e)) => return Err((LiveEnd::Lost, Some(e.message))),
            Err(Failure::TooLarge) => return Err((LiveEnd::TooLarge, None)),
            Err(Failure::Unreadable(why)) => return Err((LiveEnd::Unreadable, Some(why))),
        };
        let json = decoded(&self.of, message).await;
        let json = json.map_err(|e| (LiveEnd::Unreadable, Some(e.message)))?;
        let json = json.map_err(|why| (LiveEnd::Unreadable, Some(why)))?;
        Ok(Step::Message(Message {
            kind: json.unknown.then(|| "unknown".to_owned()),
            id: None,
            text: json.json,
            binary: None,
        }))
    }

    async fn ended(&mut self, status: Option<Status>, trailers: &HeaderMap) -> Result<Step, End> {
        let mut out = ApiGrpcAnswer {
            trailers: listed(trailers, &self.secrets),
            ..ApiGrpcAnswer::default()
        };
        let why = match &status {
            Some(s) if s.code == 0 => None,
            Some(s) => Some(clip(&mask(&s.text(), &self.secrets), 500)),
            None => self.call.head().await.ok().map(no_status),
        };
        let name = status.as_ref().map(|s| audited(s.code));
        if let Some(status) = status {
            let status = status_of(status, self.of.parent_pool(), &self.secrets).await;
            out.status = Some(status.map_err(|e| (LiveEnd::Lost, Some(e.message)))?);
        }
        if out.status.is_none() {
            out.problem.clone_from(&why);
        }
        self.end = Some((LiveEnd::Ended, why));
        Ok(Step::Answered {
            answer: serde_json::json!({ "grpc": out }),
            note: Some(("status", name.unwrap_or_else(|| "none".to_owned()))),
        })
    }
}

/// A status in the audit: `5 NOT_FOUND`.
pub(super) fn audited(code: u32) -> String {
    format!("{code} {}", status_name(code))
        .trim_end()
        .to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_details_of_a_status_share_one_limit() {
        let long = "n".repeat(300_000);
        let text = format!("syntax = \"proto3\"; message A {{ int32 {long} = 1; }}");
        let schema = schema::proto::compile(vec![("a.proto".into(), text)], &[]).unwrap();
        let detail = prost_types::Any {
            type_url: "x/A".into(),
            value: vec![8, 1],
        };
        let out = details_of(vec![detail; 2_000], &schema.pool, &[]);
        assert_eq!(out.len(), 2_000);
        let json = out.iter().filter_map(|d| d.json.as_ref());
        assert_eq!(json.map(String::len).sum::<usize>(), 3 * (300_000 + 6));
        assert!(out[3..].iter().all(|d| d.base64.as_deref() == Some("CAE=")));
    }
}
