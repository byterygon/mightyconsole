//! gRPC (DOC-41 §8) on the API client's own connection: [`Connector`] (the line, its proxy and the
//! outbound policy) and the API's verified TLS, then HTTP/2 by `hyper`. Tonic's channel is not used:
//! it dials by itself. The frames are read here too, so that a length is refused before anything is
//! kept for it and a compressed message grows no further than its limit.
//!
//! Dropping a [`Call`] closes its connection: nothing of it runs on.

use std::io::Read as _;
use std::pin::Pin;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use bytes::{Buf as _, Bytes, BytesMut};
use http_body_util::{BodyExt as _, StreamBody};
use hyper::body::{Frame, Incoming};
use hyper::header::{CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue, TE, USER_AGENT};
use hyper::{Request, Response};
use hyper_util::rt::TokioIo;
use prost::Message as _;
use rustls::ClientConfig;
use tokio::sync::mpsc;
use tokio_util::sync::{CancellationToken, DropGuard};
use url::Url;

use super::TOOL;
use super::http::{self, Link, MAX_HEADERS_BYTES, SendBody, TlsFacts, where_};
use super::requests::ApiHttpVersion;
use crate::core::outbound::Connector;
use crate::core::{ToolError, ToolErrorKind};

pub mod json;
pub mod reflect;

/// One message from the API at most, compressed or not (§3.2).
pub const MAX_MESSAGE: usize = 4 * 1024 * 1024;

/// Base64 with or without its padding, as metadata has it.
const BASE64: base64::engine::GeneralPurpose = base64::engine::GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    base64::engine::GeneralPurposeConfig::new()
        .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
);

/// The bytes of `text` in Base64, as the value of a `-bin` name has to be (§8.2).
pub fn base64(text: &str) -> Option<Vec<u8>> {
    BASE64.decode(text).ok()
}

/// Whether a metadata name is the protocol's: the server sets it, a person does not (§8.2).
pub fn reserved(name: &str) -> bool {
    let name = name.trim().to_ascii_lowercase();
    name.starts_with("grpc-")
        || matches!(
            name.as_str(),
            "accept-encoding"
                | "connection"
                | "content-encoding"
                | "content-length"
                | "content-type"
                | "host"
                | "keep-alive"
                | "proxy-connection"
                | "te"
                | "transfer-encoding"
                | "upgrade"
        )
}

/// The name of a status, as gRPC writes it.
pub fn status_name(code: u32) -> &'static str {
    const NAMES: [&str; 17] = [
        "OK",
        "CANCELLED",
        "UNKNOWN",
        "INVALID_ARGUMENT",
        "DEADLINE_EXCEEDED",
        "NOT_FOUND",
        "ALREADY_EXISTS",
        "PERMISSION_DENIED",
        "RESOURCE_EXHAUSTED",
        "FAILED_PRECONDITION",
        "ABORTED",
        "OUT_OF_RANGE",
        "UNIMPLEMENTED",
        "INTERNAL",
        "UNAVAILABLE",
        "DATA_LOSS",
        "UNAUTHENTICATED",
    ];
    let at = usize::try_from(code).ok();
    at.and_then(|at| NAMES.get(at)).copied().unwrap_or("")
}

/// The text of a `grpc-message`.
pub fn message_text(raw: &[u8]) -> String {
    let text = percent_encoding::percent_decode(raw);
    text.decode_utf8_lossy().into_owned()
}

/// How a call ended, in the API's words.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Status {
    pub code: u32,
    pub message: String,
    pub details: Vec<prost_types::Any>,
}

impl Status {
    /// The status in `headers`; `None` when it has none that is a number.
    pub fn of(headers: &HeaderMap) -> Option<Status> {
        /// `google.rpc.Status`, of which only the details are new.
        #[derive(Clone, PartialEq, prost::Message)]
        struct Rich {
            #[prost(message, repeated, tag = "3")]
            details: Vec<prost_types::Any>,
        }
        let code = headers.get("grpc-status")?.to_str().ok()?;
        let message = headers.get("grpc-message").map(HeaderValue::as_bytes);
        let details = headers.get("grpc-status-details-bin");
        let details = details.and_then(|v| BASE64.decode(v.as_bytes()).ok());
        Some(Status {
            code: code.trim().parse().ok()?,
            message: message_text(message.unwrap_or_default()),
            details: details
                .and_then(|bytes| Rich::decode(&*bytes).ok())
                .map(|rich| rich.details)
                .unwrap_or_default(),
        })
    }

    /// `5 NOT_FOUND: no such user`.
    pub fn text(&self) -> String {
        let name = format!("{} {}", self.code, status_name(self.code));
        match self.message.is_empty() {
            true => name.trim_end().to_owned(),
            false => format!("{}: {}", name.trim_end(), self.message),
        }
    }
}

/// Why a call cannot be read on.
#[derive(Debug)]
pub enum Failure {
    /// A message over its limit.
    TooLarge,
    /// Not the frames gRPC has.
    Unreadable(String),
    /// The connection is gone.
    Lost(Box<ToolError>),
}

impl From<ToolError> for Failure {
    fn from(e: ToolError) -> Failure {
        Failure::Lost(Box::new(e))
    }
}

/// Cuts a body into its messages: a flag, a length of four bytes, the message.
struct Frames {
    held: BytesMut,
    max: usize,
    gzip: bool,
}

impl Frames {
    fn push(&mut self, data: &[u8]) {
        self.held.extend_from_slice(data);
    }

    /// The next message, once all of it is here.
    fn next(&mut self) -> Result<Option<Bytes>, Failure> {
        let Some((head, rest)) = self.held.split_first_chunk::<5>() else {
            return Ok(None);
        };
        let [flag, length @ ..] = *head;
        if flag > 1 {
            let why = format!("a message starts with {flag}, not with 0 or 1");
            return Err(Failure::Unreadable(why));
        }
        let length = u32::from_be_bytes(length) as usize;
        if length > self.max {
            return Err(Failure::TooLarge);
        }
        if rest.len() < length {
            return Ok(None);
        }
        self.held.advance(5);
        let message = self.held.split_to(length).freeze();
        match (flag, self.gzip) {
            (0, _) => Ok(Some(message)),
            (_, false) => Err(Failure::Unreadable(
                "a message is compressed in a way the headers do not name".into(),
            )),
            (_, true) => self.inflate(&message).map(Some),
        }
    }

    fn inflate(&self, message: &[u8]) -> Result<Bytes, Failure> {
        let mut out = Vec::new();
        flate2::read::MultiGzDecoder::new(message)
            .take(self.max as u64 + 1)
            .read_to_end(&mut out)
            .map_err(|e| Failure::Unreadable(format!("a gzip message: {e}")))?;
        match out.len() > self.max {
            true => Err(Failure::TooLarge),
            false => Ok(out.into()),
        }
    }
}

/// `message` as a frame, compressed when `gzip`.
fn framed(message: &[u8], gzip: bool) -> Bytes {
    let packed = gzip.then(|| {
        let level = flate2::Compression::default();
        let mut out = Vec::new();
        let read = flate2::read::GzEncoder::new(message, level).read_to_end(&mut out);
        read.map(|_| out).unwrap_or_default()
    });
    let body = packed.as_deref().unwrap_or(message);
    let mut out = Vec::with_capacity(body.len() + 5);
    out.push(u8::from(gzip));
    out.extend_from_slice(&u32::try_from(body.len()).unwrap_or(u32::MAX).to_be_bytes());
    out.extend_from_slice(body);
    out.into()
}

/// What starts a call beside its messages.
pub struct Opening<'a> {
    /// `/package.Service/Method`.
    pub path: &'a str,
    pub metadata: HeaderMap,
    pub gzip: bool,
    /// What `grpc-timeout` says.
    pub timeout: Option<Duration>,
    /// One message from the API at most.
    pub max: usize,
}

type Answer = Pin<Box<dyn Future<Output = hyper::Result<Response<Incoming>>> + Send>>;

/// The first part of an answer.
#[derive(Debug, Clone)]
pub struct Head {
    pub status: u16,
    pub headers: HeaderMap,
}

impl Head {
    /// Whether gRPC answered: a proxy or a web server between does not.
    pub fn is_grpc(&self) -> bool {
        let kind = self.headers.get(CONTENT_TYPE).map(HeaderValue::as_bytes);
        self.status == 200 && kind.is_some_and(|k| k.starts_with(b"application/grpc"))
    }
}

/// What comes next in an answer.
#[derive(Debug)]
pub enum Next {
    Message(Bytes),
    /// The answer is over. Without a status it was not gRPC's.
    End {
        status: Option<Status>,
        trailers: HeaderMap,
    },
}

/// Runs what `hyper` starts for a connection until the call is dropped. By itself it would first
/// say goodbye, which an API that reads nothing never lets it finish.
#[derive(Clone)]
struct Tied(CancellationToken);

impl<F: Future<Output = ()> + Send + 'static> hyper::rt::Executor<F> for Tied {
    fn execute(&self, work: F) {
        let over = self.0.clone();
        tokio::spawn(async move {
            over.run_until_cancelled(work).await;
        });
    }
}

/// One call on a connection of its own.
pub struct Call {
    url: Url,
    to: Option<Outgoing>,
    max: usize,
    answer: Option<Answer>,
    head: Option<Head>,
    body: Option<(Incoming, Frames)>,
    /// Bytes of messages read, as they were on the wire.
    pub bytes_in: u64,
    pub connect_ms: u64,
    pub tls_ms: Option<u64>,
    pub tls: Option<TlsFacts>,
    _tasks: DropGuard,
}

/// Where the messages of a call go, apart from what comes back. Dropped, no more come.
pub struct Outgoing {
    to: mpsc::Sender<Bytes>,
    gzip: bool,
}

impl Outgoing {
    /// Sends a message, once the API has room for it. `false`: it takes no more.
    pub async fn send(&self, message: &[u8]) -> bool {
        self.to.send(framed(message, self.gzip)).await.is_ok()
    }
}

/// Opens an HTTP/2 connection to `url`: agreed on in TLS, or without asking when it is `http`.
pub async fn connect(
    connector: &mut Connector,
    tls: Option<Arc<ClientConfig>>,
    url: &Url,
) -> Result<Link, ToolError> {
    let link = http::connect(connector, tls, url, Some(ApiHttpVersion::Http2)).await;
    let link = link.map_err(|e| match e.message.contains("NoApplicationProtocol") {
        true => no_http2(url),
        false => e,
    })?;
    match link.http2 {
        true => Ok(link),
        false => Err(no_http2(url)),
    }
}

fn no_http2(url: &Url) -> ToolError {
    let why = "does not offer HTTP/2, which gRPC needs: a proxy in front of it may not either";
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        format!("{} {why}", where_(url)),
    )
}

fn failed(url: &Url, e: &hyper::Error) -> ToolError {
    let why = format!("{}: {}", where_(url), super::http::cause(e));
    ToolError::new(ToolErrorKind::Connect, TOOL, why)
}

impl Call {
    /// Starts a call on `link`; its messages follow with [`Call::send`].
    pub async fn start(link: Link, url: &Url, opening: Opening<'_>) -> Result<Call, ToolError> {
        let tied = Tied(CancellationToken::new());
        let tasks = tied.0.clone().drop_guard();
        let (mut sender, conn) = hyper::client::conn::http2::Builder::new(tied.clone())
            .max_header_list_size(MAX_HEADERS_BYTES as u32)
            .handshake(TokioIo::new(link.stream))
            .await
            .map_err(|e| failed(url, &e))?;
        hyper::rt::Executor::execute(&tied, async move {
            let _ = conn.await;
        });
        let (to, from) = mpsc::channel::<Bytes>(1);
        let frames = futures_util::stream::unfold(from, |mut from| async {
            let next = from.recv().await?;
            Some((Ok::<_, std::io::Error>(Frame::data(next)), from))
        });
        let body: SendBody = StreamBody::new(frames).boxed_unsync();
        let target = url.join(opening.path).map(|u| u.to_string());
        let mut request = Request::post(target.unwrap_or_default())
            .body(body)
            .map_err(|e| {
                ToolError::new(ToolErrorKind::Invalid, TOOL, format!("the method: {e}"))
            })?;
        let headers = request.headers_mut();
        *headers = opening.metadata;
        let agent = concat!("Mightyconsole/", env!("CARGO_PKG_VERSION"));
        headers
            .entry(USER_AGENT)
            .or_insert(HeaderValue::from_static(agent));
        headers.insert(TE, HeaderValue::from_static("trailers"));
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/grpc"));
        let gzip = HeaderValue::from_static("gzip");
        let named = HeaderName::from_static;
        headers.insert(named("grpc-accept-encoding"), gzip.clone());
        if opening.gzip {
            headers.insert(named("grpc-encoding"), gzip);
        }
        if let Some(timeout) = opening.timeout {
            // At most eight digits.
            let ms = timeout.as_millis().clamp(1, 99_999_999).to_string();
            let value = HeaderValue::from_str(&format!("{ms}m")).expect("digits");
            headers.insert(named("grpc-timeout"), value);
        }
        sender.ready().await.map_err(|e| failed(url, &e))?;
        // It leaves now, not when the answer is waited for.
        let answer: Answer = Box::pin(sender.send_request(request));
        Ok(Call {
            url: url.clone(),
            to: Some(Outgoing {
                to,
                gzip: opening.gzip,
            }),
            max: opening.max,
            answer: Some(answer),
            head: None,
            body: None,
            bytes_in: 0,
            connect_ms: link.connect_ms,
            tls_ms: link.tls_ms,
            tls: link.tls,
            _tasks: tasks,
        })
    }

    /// Sends a message, once the API has room for it. `false`: it takes no more.
    pub async fn send(&mut self, message: &[u8]) -> bool {
        match &self.to {
            Some(to) => to.send(message).await,
            None => false,
        }
    }

    /// The sending side alone; none when it ended or was taken.
    pub fn sending(&mut self) -> Option<Outgoing> {
        self.to.take()
    }

    /// No more messages come.
    pub fn end(&mut self) {
        self.to = None;
    }

    fn answered(&mut self, answer: hyper::Result<Response<Incoming>>) -> Result<(), ToolError> {
        self.answer = None;
        let (head, body) = answer.map_err(|e| failed(&self.url, &e))?.into_parts();
        let encoding = head.headers.get("grpc-encoding").map(HeaderValue::as_bytes);
        let frames = Frames {
            held: BytesMut::new(),
            max: self.max,
            gzip: encoding == Some(b"gzip"),
        };
        self.head = Some(Head {
            status: head.status.as_u16(),
            headers: head.headers,
        });
        self.body = Some((body, frames));
        Ok(())
    }

    /// The headers of the answer; a call that is cancelled here can be waited for again.
    pub async fn head(&mut self) -> Result<&Head, ToolError> {
        if let Some(answer) = &mut self.answer {
            let answer = answer.await;
            self.answered(answer)?;
        }
        self.head
            .as_ref()
            .ok_or_else(|| ToolError::new(ToolErrorKind::Connect, TOOL, "the call is over"))
    }

    /// The next message or the end; cancelled, it goes on with the next call.
    pub async fn next(&mut self) -> Result<Next, Failure> {
        let head = self.head().await?;
        if !head.is_grpc() {
            return Ok(Next::End {
                status: Status::of(&head.headers),
                trailers: HeaderMap::new(),
            });
        }
        let early = Status::of(&head.headers);
        let Some((body, frames)) = &mut self.body else {
            return Err(Failure::Unreadable("the answer is over".into()));
        };
        loop {
            if let Some(message) = frames.next()? {
                return Ok(Next::Message(message));
            }
            let frame = match body.frame().await {
                Some(Ok(frame)) => frame,
                Some(Err(e)) => return Err(failed(&self.url, &e).into()),
                None if frames.held.is_empty() => {
                    return Ok(Next::End {
                        status: early,
                        trailers: HeaderMap::new(),
                    });
                }
                None => return Err(Failure::Unreadable("the last message is cut".into())),
            };
            match frame.into_data() {
                Ok(data) => {
                    self.bytes_in += data.len() as u64;
                    frames.push(&data);
                }
                Err(frame) => {
                    let Ok(trailers) = frame.into_trailers() else {
                        continue;
                    };
                    if !frames.held.is_empty() {
                        return Err(Failure::Unreadable("the last message is cut".into()));
                    }
                    return Ok(Next::End {
                        status: Status::of(&trailers).or(early),
                        trailers,
                    });
                }
            }
        }
    }
}

#[cfg(test)]
mod tests;
