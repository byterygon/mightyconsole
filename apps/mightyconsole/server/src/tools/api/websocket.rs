//! WebSocket requests (DOC-41 §7): what one holds beside its address, the handshake over HTTP/1.1,
//! and the messages of the open connection. The connection itself is made by `tools/api/http.rs`,
//! so it goes through the line, the outbound policy and TLS as any send, and its limits, checks
//! and audit are [`crate::core::live`]'s. A refused handshake is an answer like any other.
//!
//! The frames are tungstenite's: it masks, joins fragments and answers pings. Pings are no
//! messages, so they do not keep a silent connection open.

use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::stream::{BoxStream, SplitSink, SplitStream};
use futures_util::{SinkExt as _, StreamExt as _};
use hyper::HeaderMap;
use hyper::header::{
    HeaderValue, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_EXTENSIONS, SEC_WEBSOCKET_PROTOCOL,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::{Error, Message as Frame};
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use super::TOOL;
use super::build::{MAX_BODY, REFUSED_HEADERS};
use super::graphql::socket;
use super::http::Stream;
use super::requests::{
    ApiFileRef, ApiItemDraft, ApiRequestProtocol, MAX_NAME, check_text, invalid,
};
use super::variables::{Answers, Variables, check_answers};
use crate::core::ToolError;
use crate::core::live::{
    self, End, LiveEnd, MAX_RECEIVED, MAX_SENT, MAX_UNSENT, Out, Step, Written,
};
use crate::store::api_mine::MineError;

/// Saved messages of one request at most (§7.2).
const MAX_MESSAGES: usize = 200;
const MAX_SUBPROTOCOLS: usize = 16;
/// How long the goodbye may take: the API's own close frame ends it.
const GOODBYE: Duration = Duration::from_secs(2);
/// Codes that are never sent: it closed without one, and it vanished.
const NO_CODE: u16 = 1005;
const LOST: u16 = 1006;

/// What a WebSocket request holds beside its path, query and headers (DOC-41 §7).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWebsocket {
    /// Offered in this order; at most 16.
    pub subprotocols: Vec<String>,
    /// Saved messages, at most 200, together at most 1 MiB as they are written.
    pub messages: Vec<ApiWebsocketMessage>,
}

impl ApiWebsocket {
    /// Without the upload ids of its files: what a saved request and history keep.
    pub fn without_uploads(mut self) -> ApiWebsocket {
        let files = self.messages.iter_mut().filter_map(|m| m.file.as_mut());
        files.for_each(|f| f.upload_id = None);
        self
    }
}

/// A saved message. It may hold `{{name}}`, filled in when it is sent.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWebsocketMessage {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub group: Option<String>,
    pub format: ApiMessageFormat,
    pub text: String,
    /// The message is this file, in place of `text`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub file: Option<ApiFileRef>,
}

/// How a message is written.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiMessageFormat {
    #[default]
    Text,
    /// Bytes as hex, spaces and line ends between them or not.
    Hex,
    Base64,
}

impl ApiMessageFormat {
    /// The bytes that `text` says; none for text, or when it is not of the format.
    pub fn bytes(self, text: &str) -> Option<Vec<u8>> {
        let text: String = text.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        match self {
            ApiMessageFormat::Text => None,
            ApiMessageFormat::Base64 => BASE64.decode(text).ok(),
            ApiMessageFormat::Hex => {
                let nibble = |b: &u8| char::from(*b).to_digit(16);
                let pair = |p: &[u8]| u8::try_from(nibble(&p[0])? * 16 + nibble(p.get(1)?)?).ok();
                text.as_bytes().chunks(2).map(pair).collect()
            }
        }
    }
}

pub fn is_websocket(draft: &ApiItemDraft) -> bool {
    draft.protocol == Some(ApiRequestProtocol::Websocket)
}

/// What a WebSocket request may hold, saved or sent unsaved.
pub(super) fn check(draft: &ApiItemDraft) -> Result<(), MineError> {
    if draft.method.as_deref() != Some("GET") {
        return Err(invalid(
            "request.method",
            "a WebSocket is asked for with GET",
        ));
    }
    if draft.endpoint.is_some() {
        let why = "a WebSocket request is not of an endpoint of the API's spec";
        return Err(invalid("request.endpoint", why));
    }
    if draft.body.is_some() {
        let why = "a WebSocket request has messages, not a body";
        return Err(invalid("request.body", why));
    }
    let Some(ws) = &draft.websocket else {
        return Ok(());
    };
    let offered = &ws.subprotocols;
    // The token of RFC 9110, §5.6.2.
    let of_a_token = |b: u8| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b);
    let token = |p: &String| (1..=128).contains(&p.len()) && p.bytes().all(of_a_token);
    let twice = |n: usize| offered[..n].contains(&offered[n]);
    let good = offered.len() <= MAX_SUBPROTOCOLS && offered.iter().all(token);
    if !good || (0..offered.len()).any(twice) {
        let why = format!(
            "at most {MAX_SUBPROTOCOLS}, each once: 1 to 128 letters, digits and !#$%&'*+-.^_`|~"
        );
        return Err(invalid("request.websocket.subprotocols", why));
    }
    let typed: usize = ws.messages.iter().map(|m| m.text.len()).sum();
    if ws.messages.len() > MAX_MESSAGES || typed > MAX_BODY {
        let why = format!(
            "at most {MAX_MESSAGES} saved messages, together at most {} KiB",
            MAX_BODY / 1024
        );
        return Err(invalid("request.websocket.messages", why));
    }
    for (n, m) in ws.messages.iter().enumerate() {
        check_text(
            &format!("request.websocket.messages.{n}.name"),
            &m.name,
            MAX_NAME,
        )?;
        if let Some(group) = &m.group {
            check_text(
                &format!("request.websocket.messages.{n}.group"),
                group,
                MAX_NAME,
            )?;
        }
    }
    Ok(())
}

/// Whether the handshake sets the header `name` itself.
pub(super) fn reserved(name: &str) -> bool {
    let name = name.trim().to_ascii_lowercase();
    name.starts_with("sec-websocket-") || REFUSED_HEADERS.contains(&name.as_str())
}

/// The headers of the handshake as they are shown; the key is another one each time.
pub(super) fn shown(offered: &[String]) -> Vec<(&'static str, String)> {
    let mut out = vec![
        ("Connection", "Upgrade".to_owned()),
        ("Upgrade", "websocket".to_owned()),
        ("Sec-WebSocket-Version", "13".to_owned()),
    ];
    if !offered.is_empty() {
        out.push(("Sec-WebSocket-Protocol", offered.join(", ")));
    }
    out
}

/// Adds what asks for the WebSocket; the key, which the answer has to name.
pub(super) fn ask(headers: &mut HeaderMap, offered: &[String]) -> String {
    let key = socket::ask(headers);
    headers.remove(SEC_WEBSOCKET_PROTOCOL);
    if !offered.is_empty() {
        let offered = HeaderValue::from_str(&offered.join(", ")).expect("tokens");
        headers.insert(SEC_WEBSOCKET_PROTOCOL, offered);
    }
    key
}

/// The subprotocol that the answer 101 picked, when the answer is to this request.
fn agreed(headers: &HeaderMap, key: &str, offered: &[String]) -> Result<Option<String>, String> {
    let accept = headers.get(SEC_WEBSOCKET_ACCEPT);
    if accept.is_none_or(|a| a != derive_accept_key(key.as_bytes()).as_str()) {
        return Err("does not answer this WebSocket request.".to_owned());
    }
    if headers.contains_key(SEC_WEBSOCKET_EXTENSIONS) {
        return Err("uses a WebSocket extension that was not offered.".to_owned());
    }
    let mut picked = headers.get_all(SEC_WEBSOCKET_PROTOCOL).iter();
    let Some(one) = picked.next() else {
        return Ok(None);
    };
    let one = one.to_str().unwrap_or_default().trim();
    match picked.next().is_none() && offered.iter().any(|o| o == one) {
        true => Ok(Some(one.to_owned())),
        false => Err("picked a subprotocol that was not offered.".to_owned()),
    }
}

type Ws = WebSocketStream<Box<dyn Stream>>;

/// An open WebSocket. However it is dropped, the API is told.
pub struct Socket {
    pub subprotocol: Option<String>,
    to: mpsc::Sender<Out>,
    reading: Option<SplitStream<Ws>>,
    /// Takes the reading half and the code to close with.
    goodbye: Option<oneshot::Sender<(SplitStream<Ws>, CloseCode)>>,
    code: CloseCode,
    /// A message found no room: the API does not read.
    full: CancellationToken,
}

impl std::fmt::Debug for Socket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Socket").finish_non_exhaustive()
    }
}

impl Drop for Socket {
    fn drop(&mut self) {
        if let (Some(reading), Some(goodbye)) = (self.reading.take(), self.goodbye.take()) {
            let _ = goodbye.send((reading, self.code));
        }
    }
}

/// Sends what comes `from` the page, then says goodbye. `full`: a message found no room.
// shortcut: a server that stops does not wait for its goodbyes, count them when an API minds.
async fn write(
    mut to: SplitSink<Ws, Frame>,
    mut from: mpsc::Receiver<Out>,
    mut goodbye: oneshot::Receiver<(SplitStream<Ws>, CloseCode)>,
    full: CancellationToken,
) {
    fn frame(out: Out) -> Option<Frame> {
        match out {
            Out::Message(text) => Some(Frame::text(text)),
            Out::Encoded(bytes) => Some(Frame::binary(bytes)),
            Out::End => None,
        }
    }
    let sending = async {
        while let Some(out) = from.recv().await {
            if let Some(frame) = frame(out)
                && let Err(e) = to.send(frame).await
            {
                // No other message is taken. Every other error is the reading half's to tell.
                from.close();
                if matches!(e, Error::WriteBufferFull(_)) {
                    full.cancel();
                }
                break;
            }
        }
        std::future::pending().await
    };
    let last = tokio::select! {
        biased;
        last = &mut goodbye => last,
        () = sending => unreachable!("it waits for the goodbye"),
    };
    let Ok((mut reading, code)) = last else {
        return;
    };
    let _ = tokio::time::timeout(GOODBYE, async {
        // Recorded as sent already.
        while let Ok(out) = from.try_recv() {
            if let Some(frame) = frame(out)
                && to.send(frame).await.is_err()
            {
                break;
            }
        }
        // The answer to the API's own close frame leaves with this; ours is then refused.
        to.flush().await?;
        let reason = "".into();
        let _ = to
            .send(Frame::Close(Some(CloseFrame { code, reason })))
            .await;
        // Unread bytes would break the connection before the API has read the goodbye.
        while let Some(Ok(_)) = reading.next().await {}
        Ok::<(), Error>(())
    })
    .await;
}

impl Socket {
    /// The WebSocket on `io`, after the answer `headers` to the request with `key`.
    pub(super) async fn open(io: Box<dyn Stream>, subprotocol: Option<String>) -> Socket {
        let config = WebSocketConfig::default()
            .max_write_buffer_size(MAX_UNSENT)
            .max_message_size(Some(MAX_RECEIVED))
            .max_frame_size(Some(MAX_RECEIVED));
        let stream = WebSocketStream::from_raw_socket(io, Role::Client, Some(config)).await;
        let (sink, reading) = stream.split();
        // One waits at most: the next is taken when the API has room for it.
        let (to, from) = mpsc::channel(1);
        let (goodbye, said) = oneshot::channel();
        let full = CancellationToken::new();
        tokio::spawn(write(sink, from, said, full.clone()));
        Socket {
            subprotocol,
            to,
            reading: Some(reading),
            goodbye: Some(goodbye),
            code: CloseCode::Normal,
            full,
        }
    }

    /// The next message, or how it closed: with which code, and why it ended.
    async fn next(&mut self) -> Result<live::Message, (Option<u16>, String, End)> {
        let lost = |why: Option<String>| (Some(LOST), String::new(), (LiveEnd::Lost, why));
        let Some(reading) = &mut self.reading else {
            return Err(lost(None));
        };
        loop {
            let next = tokio::select! {
                biased;
                () = self.full.cancelled() => {
                    let why = "it does not read: a message found no room among those that wait";
                    let end = (LiveEnd::Lost, Some(why.to_owned()));
                    return Err((None, String::new(), end));
                }
                next = reading.next() => next,
            };
            match next {
                Some(Ok(Frame::Text(text))) => {
                    return Ok(live::Message {
                        text: text.as_str().to_owned(),
                        ..live::Message::default()
                    });
                }
                Some(Ok(Frame::Binary(bytes))) => {
                    return Ok(live::Message {
                        binary: Some(bytes.into()),
                        ..live::Message::default()
                    });
                }
                Some(Ok(Frame::Close(frame))) => {
                    let (code, reason) = match frame {
                        Some(f) => (f.code.into(), f.reason.as_str().to_owned()),
                        None => (NO_CODE, String::new()),
                    };
                    let why = format!("{code} {reason}").trim_end().to_owned();
                    return Err((Some(code), reason, (LiveEnd::Ended, Some(why))));
                }
                // Pings may come without end: closing it has its turn.
                Some(Ok(_)) => tokio::task::yield_now().await,
                Some(Err(Error::Capacity(_))) => {
                    self.code = CloseCode::Size;
                    let why = format!("one message was over {} MiB", MAX_RECEIVED >> 20);
                    let end = (LiveEnd::TooLarge, Some(why));
                    return Err((None, String::new(), end));
                }
                Some(Err(Error::Utf8(_))) => {
                    self.code = CloseCode::Invalid;
                    let why = "a text message is not UTF-8".to_owned();
                    let end = (LiveEnd::Unreadable, Some(why));
                    return Err((None, String::new(), end));
                }
                Some(Err(e)) => {
                    if matches!(e, Error::Protocol(_)) {
                        self.code = CloseCode::Protocol;
                    }
                    return Err(lost(Some(e.to_string())));
                }
                None => return Err(lost(None)),
            }
        }
    }
}

/// What the page says about a message beside its text.
pub(super) struct With {
    pub format: ApiMessageFormat,
    /// The bytes of a file, in place of the text.
    pub file: Option<Vec<u8>>,
    /// The answers to the questions of this message.
    pub answers: Answers,
}

/// An open WebSocket with the variables of its opening.
pub struct Open {
    pub socket: Socket,
    pub vars: Variables,
}

impl Open {
    pub fn outgoing(&self) -> mpsc::Sender<Out> {
        self.socket.to.clone()
    }

    /// Makes a message the person writes into its frame, with the secrets that went into it. The
    /// variables and the values from a vault are those of its opening, as on a gRPC call; the
    /// answers are the message's own.
    pub fn encoder(
        &self,
    ) -> impl Fn(Written) -> Result<(Out, Vec<String>), ToolError> + Send + Sync + 'static {
        let vars = self.vars.probe();
        move |written| {
            let with = written.with.and_then(|w| w.downcast::<With>().ok());
            let (format, file, answers) = match with.map(|w| *w) {
                Some(w) => (w.format, w.file, w.answers),
                None => Default::default(),
            };
            let bad = |why: String| ToolError::invalid(TOOL, "text", why);
            let fits = |bytes: usize| match bytes > MAX_SENT {
                true => Err(bad(format!("a message has at most {} MiB", MAX_SENT >> 20))),
                false => Ok(()),
            };
            if let Some(file) = file {
                fits(file.len())?;
                return Ok((Out::Encoded(file), Vec::new()));
            }
            check_answers(&answers).map_err(super::send::refused)?;
            let mut vars = vars.probe().answered(answers.into());
            let text = vars.resolve(&written.text);
            vars.all_found().map_err(super::send::refused)?;
            let secrets = super::send::with_encoded(std::mem::take(&mut vars.secrets_used));
            if format == ApiMessageFormat::Text {
                fits(text.len())?;
                return Ok((Out::Message(text), secrets));
            }
            let bytes = format.bytes(&text).ok_or_else(|| {
                bad(match format {
                    ApiMessageFormat::Hex => "not bytes as hex: two of 0-9 a-f for each".to_owned(),
                    _ => "not Base64".to_owned(),
                })
            })?;
            fits(bytes.len())?;
            Ok((Out::Encoded(bytes), secrets))
        }
    }

    /// What it gives from here on; `first` before the rest.
    pub fn steps(self: Box<Self>, first: Step) -> BoxStream<'static, Step> {
        struct Reader {
            first: Option<Step>,
            socket: Socket,
            end: Option<End>,
        }
        let reader = Reader {
            first: Some(first),
            socket: self.socket,
            end: None,
        };
        futures_util::stream::unfold(reader, |mut r| async move {
            let step = match (r.first.take(), r.end.take()) {
                (Some(first), _) => first,
                (None, Some(end)) => Step::End(end),
                (None, None) => match r.socket.next().await {
                    Ok(message) => Step::Message(message),
                    Err((None, _, end)) => Step::End(end),
                    Err((Some(code), reason, end)) => {
                        r.end = Some(end);
                        Step::Answered {
                            answer: serde_json::json!({
                                "closeCode": code, "closeReason": reason,
                            }),
                            note: Some(("close_code", code.to_string())),
                        }
                    }
                },
            };
            Some((step, r))
        })
        .boxed()
    }
}

/// Makes the answer 101 `response` a WebSocket.
pub(super) async fn upgraded(
    response: hyper::Response<hyper::body::Incoming>,
    key: &str,
    offered: &[String],
) -> Result<Socket, String> {
    let picked = agreed(response.headers(), key, offered)?;
    let io = hyper::upgrade::on(response)
        .await
        .map_err(|e| format!("did not open the WebSocket: {e}"))?;
    Ok(Socket::open(Box::new(hyper_util::rt::TokioIo::new(io)), picked).await)
}

#[cfg(test)]
mod tests;
