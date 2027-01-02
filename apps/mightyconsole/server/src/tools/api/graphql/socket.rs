//! A GraphQL subscription over a WebSocket (DOC-41 §5.3): the client side of
//! `graphql-transport-ws` on a connection that is open already (`tools/api/http.rs` made it, so
//! it went through the line, the outbound policy and TLS as any send). One subscription for each
//! connection. Every frame is built here: a person gives the payloads, never a frame.
//!
//! shortcut: closing drops the connection without `complete` and a close frame, say goodbye when an
//! API is found that keeps a subscription going after that.

use futures_util::{SinkExt as _, StreamExt as _};
use hyper::HeaderMap;
use hyper::header::{HeaderValue, SEC_WEBSOCKET_ACCEPT, SEC_WEBSOCKET_PROTOCOL};
use serde::Deserialize;
use serde_json::value::RawValue;
use serde_json::{Value, json};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::handshake::{client::generate_key, derive_accept_key};
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::{Error, Message as Frame};

use super::super::http::Stream;
use crate::core::live::{self, End, LiveEnd, MAX_RECEIVED, MAX_SENT, MAX_UNSENT};

pub const PROTOCOL: &str = "graphql-transport-ws";
/// The one subscription of a connection.
const ID: &str = "1";

/// What a connection asks for once it is open.
#[derive(Debug, Clone)]
pub struct Subscribe {
    pub init: Option<Value>,
    pub payload: Value,
}

#[derive(Deserialize)]
struct Received<'a> {
    #[serde(rename = "type")]
    kind: &'a str,
    #[serde(default, borrow)]
    id: Option<std::borrow::Cow<'a, str>>,
    #[serde(default, borrow)]
    payload: Option<&'a RawValue>,
}

/// Adds what asks for the WebSocket; the key, which the answer has to name.
pub fn ask(headers: &mut HeaderMap) -> String {
    let key = generate_key();
    let set = [
        ("connection", "Upgrade"),
        ("upgrade", "websocket"),
        ("sec-websocket-version", "13"),
        ("sec-websocket-protocol", PROTOCOL),
        ("sec-websocket-key", &key),
    ];
    for (name, value) in set {
        headers.insert(name, HeaderValue::from_str(value).expect("plain text"));
    }
    key
}

/// Whether the answer 101 is to this request, and speaks the protocol; else what the API does.
pub fn agreed(headers: &HeaderMap, key: &str) -> Result<(), String> {
    let of = |name| {
        headers
            .get(name)
            .and_then(|v: &HeaderValue| v.to_str().ok())
    };
    if of(SEC_WEBSOCKET_ACCEPT) != Some(&derive_accept_key(key.as_bytes())) {
        return Err("does not answer this WebSocket request.".to_owned());
    }
    match of(SEC_WEBSOCKET_PROTOCOL).map(str::trim) {
        Some(PROTOCOL) => Ok(()),
        _ => Err(format!(
            "does not accept {PROTOCOL}. The old protocol graphql-ws is not supported."
        )),
    }
}

/// An open subscription.
pub struct Socket {
    stream: WebSocketStream<Box<dyn Stream>>,
    end: Option<End>,
}

impl std::fmt::Debug for Socket {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Socket").finish_non_exhaustive()
    }
}

impl Socket {
    /// Says hello on `io`, waits for the API to accept it and subscribes.
    pub async fn open(io: Box<dyn Stream>, ask: &Subscribe) -> Result<Socket, String> {
        let config = WebSocketConfig::default()
            .max_write_buffer_size(MAX_UNSENT)
            .max_message_size(Some(MAX_RECEIVED))
            .max_frame_size(Some(MAX_RECEIVED));
        let mut socket = Socket {
            stream: WebSocketStream::from_raw_socket(io, Role::Client, Some(config)).await,
            end: None,
        };
        let mut hello = json!({ "type": "connection_init" });
        if let Some(payload) = &ask.init {
            hello["payload"] = payload.clone();
        }
        let failed = |(_, why): End| why.unwrap_or_else(|| "it ended the connection".to_owned());
        socket.send(&hello).await.map_err(failed)?;
        loop {
            let text = socket.frame().await.map_err(failed)?;
            match read(&text).map_err(failed)?.kind {
                "connection_ack" => break,
                "ping" => socket.pong(&text).await.map_err(failed)?,
                "pong" => {}
                _ => return Err("it did not accept connection_init first".to_owned()),
            }
        }
        let subscribe = json!({ "id": ID, "type": "subscribe", "payload": ask.payload });
        socket.send(&subscribe).await.map_err(failed)?;
        Ok(socket)
    }

    /// The next result. Pings are answered on the way, and count for nothing.
    pub async fn next(&mut self) -> Result<live::Message, End> {
        loop {
            if let Some(end) = &self.end {
                return Err(end.clone());
            }
            let text = match self.frame().await {
                Ok(text) => text,
                Err(end) => {
                    self.end = Some(end);
                    continue;
                }
            };
            let got = match read(&text) {
                Ok(got) => got,
                Err(end) => {
                    self.end = Some(end);
                    continue;
                }
            };
            let ours = got.id.as_deref() == Some(ID);
            match got.kind {
                "next" | "error" if ours => {
                    if got.kind == "error" {
                        // It ends the subscription.
                        self.end = Some((LiveEnd::Ended, None));
                    }
                    return Ok(live::Message {
                        kind: Some(got.kind.to_owned()),
                        id: None,
                        text: got.payload.map_or("null", RawValue::get).to_owned(),
                        binary: None,
                    });
                }
                "complete" if ours => self.end = Some((LiveEnd::Ended, None)),
                "ping" => {
                    if let Err(end) = self.pong(&text).await {
                        self.end = Some(end);
                    }
                }
                "pong" | "connection_ack" | "next" | "error" | "complete" => {}
                _ => {
                    let why = format!("a message is not one of {PROTOCOL}");
                    self.end = Some((LiveEnd::Unreadable, Some(why)));
                }
            }
            // Pings may come without end: closing it has its turn.
            tokio::task::yield_now().await;
        }
    }

    async fn pong(&mut self, ping: &str) -> Result<(), End> {
        let mut pong = json!({ "type": "pong" });
        let payload = read(ping)?.payload.map(RawValue::get);
        let payload = payload.filter(|p| p.len() <= MAX_SENT);
        if let Some(payload) = payload.and_then(|p| serde_json::from_str::<Value>(p).ok()) {
            pong["payload"] = payload;
        }
        self.send(&pong).await
    }

    async fn send(&mut self, message: &Value) -> Result<(), End> {
        let sent = self.stream.send(Frame::text(message.to_string())).await;
        sent.map_err(|e| (LiveEnd::Lost, Some(e.to_string())))
    }

    /// The next text. The WebSocket's own pings are answered by its library.
    async fn frame(&mut self) -> Result<String, End> {
        loop {
            match self.stream.next().await {
                Some(Ok(Frame::Text(text))) => return Ok(text.as_str().to_owned()),
                Some(Ok(Frame::Binary(_))) => {
                    let why = "it sent bytes where the protocol has text".to_owned();
                    return Err((LiveEnd::Unreadable, Some(why)));
                }
                Some(Ok(Frame::Close(frame))) => return Err(closed(frame)),
                Some(Ok(_)) => tokio::task::yield_now().await,
                Some(Err(Error::Capacity(_))) => {
                    let why = format!("one message was over {} MiB", MAX_RECEIVED >> 20);
                    return Err((LiveEnd::TooLarge, Some(why)));
                }
                Some(Err(e)) => return Err((LiveEnd::Lost, Some(e.to_string()))),
                None => return Err((LiveEnd::Lost, None)),
            }
        }
    }
}

/// `4401: Unauthorized` says more than any words of ours.
fn closed(frame: Option<CloseFrame>) -> End {
    let why = frame.filter(|f| u16::from(f.code) != 1000).map(|f| {
        let code = u16::from(f.code);
        format!("it closed with {code} {}", f.reason.as_str())
            .trim_end()
            .to_owned()
    });
    (LiveEnd::Ended, why)
}

fn read(text: &str) -> Result<Received<'_>, End> {
    serde_json::from_str(text).map_err(|_| {
        let why = format!("a message is not one of {PROTOCOL}");
        (LiveEnd::Unreadable, Some(why))
    })
}

#[cfg(test)]
mod tests;
