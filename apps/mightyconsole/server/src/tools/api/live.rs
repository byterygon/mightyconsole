//! `api.live.*` (DOC-41 §3, §4): a send whose answer is an event stream or newline-delimited
//! JSON goes on as an open connection. The send keeps the unread answer (`offer`) and the page
//! takes it with `api.live.openRead` or `openWrite`, so the API gets one request. The limits,
//! checks and audit are [`crate::core::live`]'s; here is what the two formats need: reading
//! them, and Reconnect.
//!
//! The page's stream is JSON lines, `{"event": "opened" | "message" | "reconnecting", …}`; a line
//! may go on in the next chunk. It ends with [`LiveClosed`].

use std::io::Write;
use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Ctx, rpc};
use bytes::{Buf as _, Bytes};
use http_body_util::BodyExt as _;
use hyper::body::Incoming;
use schemars::JsonSchema;
use security_types::{Outcome, Risk as AuditRisk};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::Instant;
use ts_rs::TS;

use super::ApiConn;
use super::graphql::socket::Socket;
use super::http::{self, Rest, ZSTD_WINDOW_LOG};
use super::send::grpc::Open;
use super::send::{ApiSendInput, ApiSendOutput, send_noted};
use super::uploads::Uploads;
use super::variables::Answers;
use super::websocket::{self, ApiMessageFormat};
use crate::audit::{Event, Note};
use crate::core::live::{
    self, End, Guard, LiveClosed, LiveEnd, LiveFull, LiveSent, MAX_RECEIVED, MAX_SENT, Step,
    Written,
};
use crate::core::types::Empty;
use crate::core::{Hub, ToolError, ToolResult, mask};

/// The wait before a reconnect when the API names none (DOC-41 §4), and its bounds.
const RETRY: Duration = Duration::from_secs(3);
const MIN_RETRY: Duration = Duration::from_secs(1);
const MAX_RETRY: Duration = Duration::from_secs(60);
/// Reconnects that fail in a row before it stops.
const MAX_FAILED: u32 = 10;
/// Compressed bytes undone at a time: the page's pace holds for what they become.
const PIECE: usize = 1024;

/// The formats of an answer that goes on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiLiveProtocol {
    /// `text/event-stream`.
    Sse,
    /// `application/x-ndjson`, `application/jsonl`.
    Ndjson,
    /// A GraphQL subscription over a WebSocket.
    GraphqlTransportWs,
    /// A WebSocket request (§7): text and bytes, both ways.
    Websocket,
    /// A gRPC call that streams (§8.2): it has left, and the API's headers are still to come.
    Grpc,
}

impl ApiLiveProtocol {
    pub fn of(content_type: &str) -> Option<ApiLiveProtocol> {
        let media = content_type.split(';').next().unwrap_or_default().trim();
        match media.to_ascii_lowercase().as_str() {
            "text/event-stream" => Some(ApiLiveProtocol::Sse),
            "application/x-ndjson" | "application/jsonl" => Some(ApiLiveProtocol::Ndjson),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            ApiLiveProtocol::Sse => "sse",
            ApiLiveProtocol::Ndjson => "ndjson",
            ApiLiveProtocol::GraphqlTransportWs => "graphqlTransportWs",
            ApiLiveProtocol::Websocket => "websocket",
            ApiLiveProtocol::Grpc => "grpc",
        }
    }
}

/// The answer of a send goes on as an open connection.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiLiveOffer {
    /// What `api.live.*` takes, within 30 seconds; none when it was closed at once.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub live_id: Option<String>,
    pub protocol: ApiLiveProtocol,
    /// Taken with `api.live.openWrite`, else with `openRead`.
    pub write: bool,
    /// It takes messages with `api.live.message`, until `api.live.endSending`.
    pub takes_messages: bool,
    /// It reconnects by itself when it drops.
    pub reconnects: bool,
    /// The one the API picked of those a WebSocket request offers.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub subprotocol: Option<String>,
    /// Rules or scripts after the response were set, and do not run on an open connection.
    pub not_run: bool,
    /// Why it was closed at once: the request was sent, and too many connections are open.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub refused: Option<String>,
    /// The limit that `refused` is about.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub full: Option<LiveFull>,
}

/// An answer that goes on, unread.
pub(super) enum Unread {
    Http(Rest),
    Grpc(Box<Open>),
    Websocket(Box<websocket::Open>),
}

impl Unread {
    pub fn protocol(&self) -> ApiLiveProtocol {
        match self {
            Unread::Http(rest) => rest.protocol,
            Unread::Grpc(_) => ApiLiveProtocol::Grpc,
            Unread::Websocket(_) => ApiLiveProtocol::Websocket,
        }
    }
}

/// What a send leaves of an answer that goes on.
pub(super) struct Streamed {
    pub rest: Unread,
    pub write: bool,
    /// A `GET` without scripts to an environment that is not protected.
    pub may_reopen: bool,
    pub not_run: bool,
    pub secrets: Vec<String>,
    pub guard: Guard,
    pub history: Option<String>,
}

/// Keeps `streamed` for the page. `again`: the request, when it asks to reconnect.
pub(super) fn offer(
    hub: &Arc<Hub>,
    uploads: &Arc<Uploads>,
    ctx: &Ctx,
    conn_id: &str,
    out: &ApiSendOutput,
    streamed: Streamed,
    again: Option<ApiSendInput>,
) -> ApiLiveOffer {
    let protocol = streamed.rest.protocol();
    let again = again.filter(|_| streamed.may_reopen && protocol == ApiLiveProtocol::Sse);
    let (profile, environment) = (streamed.guard.profile_id.clone(), out.environment.clone());
    let answer = answer(out, &streamed.secrets);
    let opened = Step::Opened {
        answer,
        secrets: streamed.secrets,
    };
    let subprotocol = match &streamed.rest {
        Unread::Websocket(open) => open.socket.subprotocol.clone(),
        _ => None,
    };
    let result = ApiLiveOffer {
        live_id: None,
        protocol,
        write: streamed.write,
        takes_messages: match &streamed.rest {
            Unread::Http(_) => false,
            Unread::Grpc(open) => open.takes_messages(),
            Unread::Websocket(_) => true,
        },
        reconnects: again.is_some(),
        subprotocol: subprotocol.clone(),
        not_run: streamed.not_run,
        refused: None,
        full: None,
    };
    let (guard, at, files) = (streamed.guard.clone(), Arc::clone(hub), Arc::clone(uploads));
    let (mut outgoing, mut encode) = (None, None);
    if let Unread::Grpc(open) = &streamed.rest
        && open.takes_messages()
    {
        // One waits at most: the next is taken when the API has room for it.
        outgoing = Some(tokio::sync::mpsc::channel(1));
        encode = Some(Arc::new(open.encoder()) as Arc<live::Encode>);
    }
    let (mut outgoing, from) = outgoing.unzip();
    if let Unread::Websocket(open) = &streamed.rest {
        outgoing = Some(open.outgoing());
        encode = Some(Arc::new(open.encoder()) as Arc<live::Encode>);
    }
    let incoming = move |ctx: Ctx| {
        let source = match streamed.rest {
            Unread::Http(rest) => Source::new(rest, String::new()),
            Unread::Grpc(open) => return open.steps(opened, from),
            Unread::Websocket(open) => return open.steps(opened),
        };
        let again = again.map(|input| Again {
            hub: at,
            uploads: files,
            ctx,
            input,
            guard,
        });
        let reader = Reader {
            first: Some(opened),
            source: Some(source),
            again,
            last_id: String::new(),
            retry: RETRY,
            failed: 0,
            due: Instant::now(),
        };
        let steps = futures_util::stream::unfold(reader, |mut reader| async move {
            let step = reader.step().await;
            Some((step, reader))
        });
        Box::pin(steps) as futures_util::stream::BoxStream<'static, Step>
    };
    let (store, user) = (hub.store(), ctx.principal().id.clone());
    let (history, of) = (streamed.history, profile.clone());
    let mut notes = vec![
        ("profile", profile),
        ("environment", environment),
        ("send", ctx.correlation_id().to_owned()),
    ];
    notes.extend(subprotocol.map(|picked| ("subprotocol", picked)));
    let offer = live::Offer {
        protocol: protocol.as_str(),
        write: streamed.write,
        guard: streamed.guard,
        incoming: Box::new(incoming),
        outgoing,
        ends_sending: protocol == ApiLiveProtocol::Grpc,
        encode,
        notes,
        closed: Box::new(move |closed| {
            if let (Some(store), Some(id)) = (store, history) {
                super::history::ended(&store, &of, &user, &id, closed);
            }
        }),
    };
    match live::park::<ApiConn>(hub, &ctx.session().id, ctx.principal(), conn_id, offer) {
        Ok(id) => ApiLiveOffer {
            live_id: Some(id),
            ..result
        },
        Err(live::NotKept { why, full }) => ApiLiveOffer {
            refused: Some(why),
            full,
            ..result
        },
    }
}

/// What the page is told when it opens, secrets masked.
fn answer(out: &ApiSendOutput, secrets: &[String]) -> Value {
    let headers = out.headers.iter();
    let headers: Vec<Value> = headers
        .map(|h| json!({ "name": h.name, "value": mask(&h.value, secrets) }))
        .collect();
    json!({
        "status": out.status, "reason": out.reason, "url": out.url,
        "headers": headers, "tls": out.timeline.tls,
    })
}

// Reading ----------------------------------------------------------------------------------------

/// The lines of an answer as messages: WHATWG's event streams, or one JSON text a line. Any line
/// may come in pieces. It stops at each message, so what waits is bytes, never a list of
/// messages: a small chunk may hold thousands, each with an id of megabytes. Not `eventsource-stream`: it panics on a byte order mark, has no limit on
/// a message, and gives neither a `retry` nor an `id` that comes without data, which Reconnect needs.
struct Parser {
    protocol: ApiLiveProtocol,
    line: Vec<u8>,
    /// The last byte was a CR, which an LF may complete.
    after_cr: bool,
    started: bool,
    /// Bytes of the message so far.
    size: usize,
    data: String,
    kind: String,
    /// The id of the block being read, if it has one.
    id: Option<String>,
    /// The last event id, as of the last block that ended.
    last_id: String,
    retry: Option<Duration>,
}

impl Parser {
    /// `last_id`: the last event id of the stream this one goes on from, empty for the first.
    fn new(protocol: ApiLiveProtocol, last_id: String) -> Parser {
        Parser {
            protocol,
            line: Vec::new(),
            after_cr: false,
            started: false,
            size: 0,
            data: String::new(),
            kind: String::new(),
            id: None,
            last_id,
            retry: None,
        }
    }

    /// Reads up to the end of the next message: how many bytes that took, and the message, or
    /// all of them and none.
    fn feed(&mut self, bytes: &[u8]) -> Result<(usize, Option<live::Message>), End> {
        let sse = self.protocol == ApiLiveProtocol::Sse;
        for (at, &b) in bytes.iter().enumerate() {
            let completes = std::mem::take(&mut self.after_cr) && b == b'\n';
            if completes {
                continue;
            }
            if b == b'\n' || (sse && b == b'\r') {
                self.after_cr = b == b'\r';
                if let Some(message) = self.end_line() {
                    return Ok((at + 1, Some(message)));
                }
                continue;
            }
            self.line.push(b);
            self.size += 1;
            if self.size > MAX_RECEIVED {
                let why = format!("one message was over {} MiB", MAX_RECEIVED >> 20);
                return Err((LiveEnd::TooLarge, Some(why)));
            }
        }
        Ok((bytes.len(), None))
    }

    fn end_line(&mut self) -> Option<live::Message> {
        let line = std::mem::take(&mut self.line);
        let line = String::from_utf8_lossy(&line);
        let line = match std::mem::replace(&mut self.started, true) {
            false => line.strip_prefix('\u{feff}').unwrap_or(&line),
            true => &line,
        };
        if self.protocol == ApiLiveProtocol::Ndjson {
            self.size = 0;
            let text = line.trim();
            return (!text.is_empty()).then(|| live::Message {
                text: text.to_owned(),
                ..live::Message::default()
            });
        }
        if line.is_empty() {
            return self.end_block();
        }
        let (name, value) = line.split_once(':').unwrap_or((line, ""));
        let value = value.strip_prefix(' ').unwrap_or(value);
        match name {
            "data" => {
                self.data.push_str(value);
                self.data.push('\n');
                return None;
            }
            "event" => value.clone_into(&mut self.kind),
            "id" if !value.contains('\0') => self.id = Some(value.to_owned()),
            "retry" if !value.is_empty() && value.bytes().all(|b| b.is_ascii_digit()) => {
                self.retry = Some(Duration::from_millis(value.parse().unwrap_or(u64::MAX)));
            }
            _ => {}
        }
        // Only data adds up: an API may send comments for hours to keep the connection.
        self.size = self.data.len();
        None
    }

    fn end_block(&mut self) -> Option<live::Message> {
        self.size = 0;
        if let Some(id) = self.id.take() {
            self.last_id = id;
        }
        let (mut text, kind) = (
            std::mem::take(&mut self.data),
            std::mem::take(&mut self.kind),
        );
        text.pop()?;
        Some(live::Message {
            kind: Some(match kind.is_empty() {
                true => "message".to_owned(),
                false => kind,
            }),
            id: (!self.last_id.is_empty()).then(|| self.last_id.clone()),
            text,
            binary: None,
        })
    }

    /// The body ended: a last line of NDJSON may have no newline, an unfinished event is dropped.
    fn end(&mut self) -> Option<live::Message> {
        match self.protocol {
            ApiLiveProtocol::Ndjson => self.end_line(),
            ApiLiveProtocol::Sse
            | ApiLiveProtocol::GraphqlTransportWs
            | ApiLiveProtocol::Websocket
            | ApiLiveProtocol::Grpc => None,
        }
    }
}

/// What a compressed piece became, at most a message's size: a small piece may hold gigabytes.
struct Capped(Vec<u8>);

impl Write for Capped {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        if self.0.len() + data.len() > MAX_RECEIVED {
            return Err(std::io::ErrorKind::FileTooLarge.into());
        }
        self.0.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// Undoes a compression as its bytes come.
enum Inflate {
    Gzip(flate2::write::MultiGzDecoder<Capped>),
    /// `deflate`, before its first byte says which of its two forms it is.
    Deflate,
    Zlib(flate2::write::ZlibDecoder<Capped>),
    Raw(flate2::write::DeflateDecoder<Capped>),
    Brotli(Box<brotli_decompressor::DecompressorWriter<Capped>>),
    Zstd(zstd::stream::write::Decoder<'static, Capped>),
}

impl Inflate {
    /// `None` for an encoding that is not undone: the bytes are read as they are.
    fn of(encoding: &str) -> Option<Inflate> {
        let to = Capped(Vec::new());
        Some(match encoding {
            "gzip" => Inflate::Gzip(flate2::write::MultiGzDecoder::new(to)),
            "deflate" => Inflate::Deflate,
            "br" => Inflate::Brotli(Box::new(brotli_decompressor::DecompressorWriter::new(
                to, 4096,
            ))),
            "zstd" => {
                let mut decoder = zstd::stream::write::Decoder::new(to).ok()?;
                decoder.window_log_max(ZSTD_WINDOW_LOG).ok()?;
                Inflate::Zstd(decoder)
            }
            _ => return None,
        })
    }

    fn push(&mut self, piece: &[u8]) -> std::io::Result<Vec<u8>> {
        fn all(to: &mut dyn Write, piece: &[u8]) -> std::io::Result<()> {
            to.write_all(piece)?;
            to.flush()
        }
        if let (Inflate::Deflate, Some(first)) = (&self, piece.first()) {
            // The standard's form starts with zlib's header, method 8; some servers leave it out.
            let to = Capped(Vec::new());
            *self = match first & 0x0f {
                8 => Inflate::Zlib(flate2::write::ZlibDecoder::new(to)),
                _ => Inflate::Raw(flate2::write::DeflateDecoder::new(to)),
            };
        }
        let done = match self {
            Inflate::Gzip(d) => {
                all(d, piece)?;
                d.get_mut()
            }
            Inflate::Zlib(d) => {
                all(d, piece)?;
                d.get_mut()
            }
            Inflate::Raw(d) => {
                all(d, piece)?;
                d.get_mut()
            }
            Inflate::Brotli(d) => {
                all(d, piece)?;
                d.get_mut()
            }
            Inflate::Zstd(d) => {
                all(d, piece)?;
                d.get_mut()
            }
            Inflate::Deflate => return Ok(Vec::new()),
        };
        Ok(std::mem::take(&mut done.0))
    }
}

/// An answer that is read as it comes.
struct Source {
    /// A WebSocket gives whole messages; the rest is for a body.
    socket: Option<Box<Socket>>,
    body: Option<Incoming>,
    inflate: Option<Inflate>,
    /// Received, still compressed.
    left: Bytes,
    /// To read: received or undone, at most one frame or what one [`PIECE`] became.
    plain: Bytes,
    parser: Parser,
    end: Option<End>,
}

impl Source {
    fn new(rest: Rest, last_id: String) -> Source {
        let (socket, body, encoding) = match rest.from {
            http::Unread::Socket(socket) => (Some(socket), None, None),
            http::Unread::Body(body, encoding) => (None, Some(body), encoding),
        };
        Source {
            inflate: encoding.as_deref().and_then(Inflate::of),
            socket,
            body,
            left: Bytes::new(),
            plain: Bytes::new(),
            parser: Parser::new(rest.protocol, last_id),
            end: None,
        }
    }

    async fn next(&mut self) -> Result<live::Message, End> {
        if let Some(socket) = &mut self.socket {
            return socket.next().await;
        }
        loop {
            if let Some(end) = &self.end {
                return Err(end.clone());
            }
            if !self.plain.is_empty() {
                match self.parser.feed(&self.plain) {
                    Ok((used, message)) => {
                        self.plain.advance(used);
                        if let Some(message) = message {
                            return Ok(message);
                        }
                    }
                    Err(end) => self.end = Some(end),
                }
                // Bytes without a message may go on for long: closing it has its turn.
                tokio::task::yield_now().await;
            } else if self.left.is_empty() {
                let frame = match &mut self.body {
                    Some(body) => body.frame().await,
                    None => None,
                };
                match frame {
                    None => {
                        self.end = Some((LiveEnd::Ended, None));
                        if let Some(message) = self.parser.end() {
                            return Ok(message);
                        }
                    }
                    Some(Err(e)) => self.end = Some((LiveEnd::Lost, Some(e.to_string()))),
                    Some(Ok(frame)) => {
                        let data = frame.into_data().unwrap_or_default();
                        match self.inflate {
                            None => self.plain = data,
                            Some(_) => self.left = data,
                        }
                    }
                }
            } else if let Some(inflate) = &mut self.inflate {
                let piece = self.left.split_to(self.left.len().min(PIECE));
                match inflate.push(&piece) {
                    Ok(plain) => self.plain = plain.into(),
                    Err(e) if e.kind() == std::io::ErrorKind::FileTooLarge => {
                        self.end = Some((LiveEnd::TooLarge, None));
                    }
                    Err(_) => {
                        let why = "its compression could not be undone";
                        self.end = Some((LiveEnd::Unreadable, Some(why.to_owned())));
                    }
                }
                // A piece may become nothing.
                tokio::task::yield_now().await;
            }
        }
    }
}

// Reconnect --------------------------------------------------------------------------------------

/// The request to send again, for the call that holds the connection.
struct Again {
    hub: Arc<Hub>,
    uploads: Arc<Uploads>,
    ctx: Ctx,
    input: ApiSendInput,
    guard: Guard,
}

enum Reopen {
    /// Another try may do.
    Retry(String),
    Stop(End),
}

/// Records the end of a reconnect however it stops, also when its connection closes meanwhile.
struct Recorded<'a> {
    again: &'a Again,
    notes: Vec<Note>,
    outcome: Outcome,
}

impl Drop for Recorded<'_> {
    fn drop(&mut self) {
        let (outcome, notes) = (self.outcome.clone(), std::mem::take(&mut self.notes));
        self.again
            .hub
            .audit_event(&self.again.event(outcome, notes));
    }
}

impl Again {
    fn event(&self, outcome: Outcome, fields: Vec<Note>) -> Event {
        Event::ApiLive {
            name: "api.live.reconnect",
            principal: self.ctx.principal().clone(),
            target: Some(self.guard.target.clone()),
            parent: Some(self.ctx.correlation_id().to_owned()),
            risk: AuditRisk::Read,
            outcome,
            fields,
        }
    }

    /// Sends the request once more, as a send of its own: built, checked and recorded as any.
    async fn send(&self, attempt: u32, last_id: &str) -> Result<(Step, Source), Reopen> {
        let checked = self.guard.check(&self.hub, &self.ctx).await;
        checked.map_err(Reopen::Stop)?;
        let user = &self.ctx.principal().id;
        self.hub.spend_send(user).map_err(Reopen::Retry)?;
        let notes = vec![
            ("environment", self.input.environment.clone()),
            ("attempt", attempt.to_string()),
            ("profile", self.guard.profile_id.clone()),
        ];
        let started = self.event(Outcome::Started, notes.clone());
        let mut recorded = Recorded {
            again: self,
            notes,
            outcome: Outcome::Error {
                code: "Cancelled".to_owned(),
            },
        };
        if !self.hub.audit_write(&started).await {
            let why = "the audit log could not be written".to_owned();
            return Err(Reopen::Stop((LiveEnd::Reconnect, Some(why))));
        }
        let conn = super::conn(&self.hub, &self.ctx, &self.input.conn_id)
            .map_err(|_| Reopen::Stop((LiveEnd::Disconnected, None)))?;
        let sent = Box::pin(send_noted(
            &self.hub,
            &self.uploads,
            &self.ctx,
            conn.value,
            self.input.clone(),
            false,
            None,
            Some(last_id),
            &mut recorded.notes,
        ))
        .await;
        recorded.outcome = match &sent {
            Ok(_) => Outcome::Success,
            Err(e) => Outcome::Error {
                code: format!("{:?}", e.code),
            },
        };
        drop(recorded);
        let (out, streamed) = sent.map_err(|e| Reopen::Retry(e.message))?;
        match streamed {
            Some(Streamed {
                rest: Unread::Http(rest),
                secrets,
                ..
            }) if out.status == 200 && rest.protocol == ApiLiveProtocol::Sse => {
                let step = Step::Opened {
                    answer: answer(&out, &secrets),
                    secrets,
                };
                Ok((step, Source::new(rest, last_id.to_owned())))
            }
            _ => {
                let why = match out.status {
                    204 => "the API answered 204: it wants no reconnect".to_owned(),
                    status => format!("the API answered {status} without an event stream"),
                };
                Err(Reopen::Stop((LiveEnd::Reconnect, Some(why))))
            }
        }
    }
}

struct Reader {
    first: Option<Step>,
    source: Option<Source>,
    again: Option<Again>,
    last_id: String,
    retry: Duration,
    /// Reconnects that failed since it was last open.
    failed: u32,
    due: Instant,
}

impl Reader {
    async fn step(&mut self) -> Step {
        if let Some(first) = self.first.take() {
            return first;
        }
        if let Some(source) = &mut self.source {
            let (end, why) = match source.next().await {
                Ok(message) => return Step::Message(message),
                Err(end) => end,
            };
            if self.again.is_none() || !matches!(end, LiveEnd::Ended | LiveEnd::Lost) {
                return Step::End((end, why));
            }
            self.last_id = std::mem::take(&mut source.parser.last_id);
            if let Some(retry) = source.parser.retry {
                self.retry = retry.clamp(MIN_RETRY, MAX_RETRY);
            }
            self.source = None;
            return self.wait(why.unwrap_or_else(|| "the API ended the stream".to_owned()));
        }
        let Some(again) = &self.again else {
            return Step::End((LiveEnd::Ended, None));
        };
        tokio::time::sleep_until(self.due).await;
        match again.send(self.failed + 1, &self.last_id).await {
            Ok((opened, source)) => {
                self.failed = 0;
                self.source = Some(source);
                opened
            }
            Err(Reopen::Stop(end)) => Step::End(end),
            Err(Reopen::Retry(why)) => {
                self.failed += 1;
                if self.failed >= MAX_FAILED {
                    let why = format!("{MAX_FAILED} reconnects in a row failed: {why}");
                    return Step::End((LiveEnd::Reconnect, Some(why)));
                }
                self.wait(why)
            }
        }
    }

    fn wait(&mut self, why: String) -> Step {
        self.due = Instant::now() + self.retry;
        Step::Reconnecting {
            attempt: self.failed + 1,
            wait: self.retry,
            why,
        }
    }
}

// Procedures -------------------------------------------------------------------------------------

/// An open connection of the caller's on `connId`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiLiveInput {
    pub conn_id: String,
    pub live_id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiLiveMessageInput {
    pub conn_id: String,
    pub live_id: String,
    /// At most 1 MiB, or bytes of at most 1 MiB in the `format` of a WebSocket message.
    pub text: String,
    /// Of a WebSocket message: how `text` is written; text when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub format: Option<ApiMessageFormat>,
    /// Of a WebSocket message: the bytes of this file (`api.uploads`), in place of `text`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub upload_id: Option<String>,
    /// Of a WebSocket message: the answers to its `{{?questions}}`; one without them is refused,
    /// field `answers`, and says which it asks.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub answers: Option<Answers>,
}

impl ApiLiveMessageInput {
    /// What it says beside its text, its file read.
    async fn with(
        &mut self,
        ctx: &Ctx,
        uploads: &Uploads,
    ) -> Result<Option<websocket::With>, ToolError> {
        if self.format.is_none() && self.upload_id.is_none() && self.answers.is_none() {
            return Ok(None);
        }
        let file = match &self.upload_id {
            None => None,
            Some(id) => {
                let file = uploads.ready(ctx, &self.conn_id, id).await?;
                let bad = |why: String| ToolError::invalid(super::TOOL, "uploadId", why);
                if file.size > MAX_SENT as u64 {
                    let why = format!("a message has at most {} MiB", MAX_SENT >> 20);
                    return Err(bad(why));
                }
                let read = tokio::fs::read(&file.path).await;
                Some(read.map_err(|e| bad(format!("{} cannot be read: {e}", file.name)))?)
            }
        };
        Ok(Some(websocket::With {
            format: self.format.unwrap_or_default(),
            file,
            answers: self.answers.take().unwrap_or_default(),
        }))
    }
}

pub struct ApiLiveApi(pub Arc<Hub>, pub Arc<Uploads>);

#[rpc::router(namespace = "api.live")]
impl ApiLiveApi {
    /// Takes the answer of a read that goes on, until it closes.
    #[rpc::stream(
        perm = "api.read",
        risk = Risk::Read,
        name = "openRead",
        audit = "always",
        timeout_default = "12h",
        timeout_max = "12h",
    )]
    async fn open_read(
        &self,
        ctx: Ctx,
        input: ApiLiveInput,
        sink: BinarySink,
    ) -> ToolResult<LiveClosed> {
        live::run(&self.0, &ctx, &input.conn_id, &input.live_id, false, &sink).await
    }

    /// Takes the answer of a write that goes on, until it closes.
    #[rpc::stream(
        perm = "api.write",
        risk = Risk::Write,
        name = "openWrite",
        timeout_default = "12h",
        timeout_max = "12h",
    )]
    async fn open_write(
        &self,
        ctx: Ctx,
        input: ApiLiveInput,
        sink: BinarySink,
    ) -> ToolResult<LiveClosed> {
        live::run(&self.0, &ctx, &input.conn_id, &input.live_id, true, &sink).await
    }

    /// Sends a message on an open connection whose protocol takes them.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write, redact = ["text", "answers"])]
    async fn message(&self, ctx: Ctx, mut input: ApiLiveMessageInput) -> ToolResult<LiveSent> {
        let with = input.with(&ctx, &self.1).await?;
        let written = Written {
            text: input.text,
            with: with.map(|w| Box::new(w) as Box<dyn std::any::Any + Send>),
        };
        live::message(&self.0, &ctx, &input.conn_id, &input.live_id, written).await
    }

    /// Says that no more messages come; the API may still send its own.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write, name = "endSending")]
    async fn end_sending(&self, ctx: Ctx, input: ApiLiveInput) -> ToolResult<Empty> {
        live::end_sending(&self.0, &ctx, &input.conn_id, &input.live_id).await?;
        Ok(Empty {})
    }

    /// Closes an open connection.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read)]
    async fn close(&self, ctx: Ctx, input: ApiLiveInput) -> ToolResult<Empty> {
        live::close(&self.0, &ctx, &input.conn_id, &input.live_id)?;
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests;
