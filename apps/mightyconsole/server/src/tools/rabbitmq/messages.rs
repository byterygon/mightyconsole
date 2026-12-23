//! `rabbitmq.messages.get` and `rabbitmq.messages.publish` (DOC-36 §6.3, §6.7, §9).
//!
//! # Looking at a queue's messages
//!
//! RabbitMQ has no look that changes nothing. The server takes messages with `basic.get`, keeps
//! copies, and gives **all of them back** with `basic.nack`. The rules:
//!
//! - It never closes the channel, or the connection, to give them back: RabbitMQ counts a lost
//!   channel as a delivery in every version. The taking runs in a task of its own
//!   (`Taking::start`), so a Cancel, a closed tab or a released profile only tells it to stop:
//!   it still gives back what it took. The nacks are done before the channel is closed.
//! - A quorum queue gets them back `CHUNK` at a time, and the next chunk only once the queue
//!   says that it has the last one. RabbitMQ makes each message of a nack a command of its own to
//!   the queue; with more than 32 of them on their way it holds the rest back and sends them on in
//!   no order. An answer on the channel alone does not say that the queue has them. Other queues
//!   keep the order with one nack.
//! - The order is worth `IN_ORDER`, not more: what is left then goes back with one nack.
//! - Messages are held for at most [`HOLD`]. What was read by then is shown and given back.
//! - It stops at the number asked or at [`MAX_BYTES`]. A message's size is known only once it is
//!   there, so the last one may go over.
//! - What the viewer shows are the copies, decoded and filtered after the messages went back.
//!
//! # Without AMQP
//!
//! Where the profile has no AMQP address, or none can be reached, both go through the HTTP API,
//! and the answer says so. A refused login, TLS or the outbound policy is an error instead, and a
//! publish that may have left is never sent again. The HTTP API gives back all
//! at once, so a look at more than 32 messages of a quorum queue can change their order there.

use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Ctx, rpc};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use lapin::options::{
    BasicGetOptions, BasicNackOptions, BasicPublishOptions, ConfirmSelectOptions,
    QueueDeclareOptions,
};
use lapin::protocol::AMQPErrorKind;
use lapin::types::{AMQPValue, ByteArray, FieldTable, LongString};
use lapin::{BasicProperties, Channel, Confirmation, ErrorKind};
use message_codecs::filter::Filter;
use message_codecs::message::HeaderInput;
use message_codecs::{ComposePayload, DecodeOptions, Header, Message, Part, Target};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::oneshot;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use super::amqp::{Amqp, Lease, Purpose, short};
use super::lists::{self, TAKE_MAX, exchange_segment, named};
use super::{RabbitmqConnection, TOOL, message};
use crate::core::messaging::tail::{self, Feed, PullSource, TailRequest, TailSummary};
use crate::core::messaging::{jq_filter, tool_error};
use crate::core::{Finishing, Hub, ToolError, ToolErrorKind, ToolResult};

/// Longest that messages are held (DOC-36 §6.3).
pub const HOLD: Duration = Duration::from_secs(10);

/// Bytes of messages taken at once, and the most one message shows (DOC-36 §6.3, §7).
pub const MAX_BYTES: usize = 16 << 20;

/// Time for RabbitMQ to take the messages back.
const GIVE_BACK: Duration = Duration::from_secs(10);

/// Messages given back to a quorum queue at once: below RabbitMQ's 32, with room for a get that
/// was still under way.
const CHUNK: usize = 25;

/// Time spent on giving messages back in order; part of [`GIVE_BACK`].
const IN_ORDER: Duration = Duration::from_secs(3);

/// Between two looks at whether the queue has a chunk.
const CHUNK_POLL: Duration = Duration::from_millis(5);

/// Time for a publish to be confirmed (DOC-36 §9).
const CONFIRM: Duration = Duration::from_secs(30);

/// Time for the HTTP API's get and publish: RabbitMQ's own work and confirm, and some for the way.
const HTTP_CALL: Duration = Duration::from_secs(40);

/// Time to ask which alarm holds publishers back.
const ALARM: Duration = Duration::from_secs(5);

/// Kept of a publish's time to answer in: its outcome has to be told before the call ends.
const ANSWER: Duration = Duration::from_secs(2);

/// Time for a publish whose call has none.
const PUBLISH: Duration = Duration::from_secs(58);

/// Base64 bytes of payloads asked of the HTTP API: with the rest of the reply below its 16 MiB.
const HTTP_PAYLOADS: u64 = 12 << 20;

/// Which way a message went.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqWay {
    Amqp,
    HttpApi,
}

fn now_us() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .and_then(|d| i64::try_from(d.as_micros()).ok())
        .unwrap_or_default()
}

/// Whether the HTTP API stands in for AMQP after `e`: only where no address can be reached.
fn falls_back(e: &ToolError) -> bool {
    e.kind == ToolErrorKind::Connect
}

// --- Get --------------------------------------------------------------------------------------

/// Looks at a queue's messages: takes them, gives all of them back, and streams the copies.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqGetInput {
    pub conn_id: String,
    pub stream_id: String,
    pub vhost: String,
    pub queue: String,
    /// Messages to take: 50 when absent, 10 when the queue has consumers; at most 500.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub count: Option<u32>,
    /// `maxPayloadBytes` counts up to 16 MiB, but a row must fit an answer of 16 MiB with its text
    /// and its bytes: about 8 MiB of a text show. Over the HTTP API at most 9 MiB are asked for.
    /// What was cut says so.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub decode: Option<DecodeOptions>,
    /// Applied to the copies: every message taken counts, not only the ones that match.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub filter: Option<Filter>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub jq_timeout_ms: Option<u64>,
}

/// Why no more messages were taken.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqGetEnd {
    /// The number asked for.
    Count,
    /// No more were ready.
    Empty,
    /// 16 MiB.
    Bytes,
    /// Messages are held for 10 seconds at most.
    Time,
    /// The connection or the channel broke; `error` says why.
    Broken,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqGetSummary {
    #[serde(flatten)]
    #[ts(flatten)]
    pub tail: TailSummary,
    pub way: RabbitmqWay,
    /// Why AMQP was not used although the profile has it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub amqp_error: Option<ToolError>,
    pub taken: u32,
    pub end: RabbitmqGetEnd,
    /// All messages went back with `basic.nack`. When false the connection broke first: RabbitMQ
    /// puts the rest back by itself, and that counts as a delivery. (Those of a queue deleted
    /// meanwhile are gone with it; `error` says so.)
    pub given_back: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<ToolError>,
}

/// The copies, after the messages went back.
struct Taken {
    messages: Vec<Message>,
    end: RabbitmqGetEnd,
    given_back: bool,
    error: Option<ToolError>,
}

/// One `basic.get` run over AMQP.
struct Taking {
    amqp: Arc<Amqp>,
    lease: Lease,
    channel: Channel,
    queue: String,
    /// A quorum queue: see [`CHUNK`].
    quorum: bool,
    count: usize,
    max_bytes: usize,
    hold: Duration,
    /// Any of them ends the taking.
    stops: [CancellationToken; 4],
}

impl Taking {
    /// Runs in a task of its own, so nothing that ends the call ends the giving back; dropping
    /// the answer changes nothing for it.
    fn start(self, finishing: &Finishing) -> oneshot::Receiver<Result<Taken, ToolError>> {
        let (tx, rx) = oneshot::channel();
        finishing.spawn(async move {
            let _ = tx.send(self.run().await);
        });
        rx
    }

    async fn run(self) -> Result<Taken, ToolError> {
        let queue = short("queue", &self.queue)?;
        let until = Instant::now() + self.hold;
        let mut messages: Vec<Message> = Vec::new();
        let mut tags = Vec::new();
        let mut bytes = 0usize;
        let mut error = None;
        let end = loop {
            if messages.len() >= self.count {
                break RabbitmqGetEnd::Count;
            }
            if bytes >= self.max_bytes {
                break RabbitmqGetEnd::Bytes;
            }
            if self.stops.iter().any(CancellationToken::is_cancelled) {
                break RabbitmqGetEnd::Cancelled;
            }
            // A get under way is waited for, also after Cancel: its message is ours to give back.
            let get = self
                .channel
                .basic_get(queue.clone(), BasicGetOptions { no_ack: false });
            match tokio::time::timeout_at(until, get).await {
                Err(_) => break RabbitmqGetEnd::Time,
                Ok(Ok(None)) => break RabbitmqGetEnd::Empty,
                Ok(Ok(Some(got))) => {
                    tags.push(got.delivery.delivery_tag);
                    let m = message::from_amqp(&self.queue, got.delivery, now_us());
                    bytes += weight(&m);
                    messages.push(m);
                }
                Ok(Err(e)) => {
                    let e = self.amqp.failed(&e, "queue");
                    if messages.is_empty() {
                        // RabbitMQ's own reason: exclusive, a single active consumer, no right.
                        return Err(e);
                    }
                    error = Some(e);
                    break RabbitmqGetEnd::Broken;
                }
            }
        };
        // After an error the channel is gone, and with it what it held.
        let given_back = match error {
            Some(_) => false,
            None => match tokio::time::timeout(GIVE_BACK, self.give_back(&tags)).await {
                Ok(Ok(())) => true,
                Ok(Err(e)) => {
                    error = Some(self.amqp.failed(&e, "queue"));
                    false
                }
                Err(_) => {
                    error = Some(ToolError::new(
                        ToolErrorKind::Connect,
                        TOOL,
                        "RabbitMQ did not say in time that it took the messages back",
                    ));
                    false
                }
            },
        };
        drop(self.lease);
        Ok(Taken {
            given_back,
            messages,
            end,
            error,
        })
    }

    /// Every message this channel holds, a get still under way included: tag 0 is "all". RabbitMQ
    /// works a channel's calls in order, so its answer to the close means the nacks are done.
    async fn give_back(&self, tags: &[u64]) -> lapin::Result<()> {
        if self.quorum && tags.len() > CHUNK {
            // A queue that does not answer costs the order, never the giving back.
            let in_order = self.give_back_in_order(tags);
            if let Ok(done) = tokio::time::timeout(IN_ORDER, in_order).await {
                done?;
            }
        }
        self.nack_to(0).await?;
        self.channel.close(200, "OK".into()).await
    }

    /// All but the last chunk, each once the queue has the one before. It ends only when the queue
    /// has them: the caller bounds it.
    async fn give_back_in_order(&self, tags: &[u64]) -> lapin::Result<()> {
        let (ready_before, held_before) = self.counts().await?;
        let mut back = 0;
        for chunk in tags[..(tags.len() - 1) / CHUNK * CHUNK].chunks(CHUNK) {
            self.nack_to(chunk[CHUNK - 1]).await?;
            back += CHUNK;
            loop {
                let (ready, held) = self.counts().await?;
                // A message held by a get counts as a consumer until it is back, whatever others
                // publish meanwhile; should a server not count so, the ready ones tell. Consumers
                // and other looks that come or go mislead it: two looks that give back at once can
                // mix their messages, and one more consumer uses up the time. Only the order
                // suffers.
                let done = if held_before >= tags.len() {
                    held + back <= held_before
                } else {
                    ready >= ready_before + back
                };
                if done {
                    break;
                }
                tokio::time::sleep(CHUNK_POLL).await;
            }
        }
        Ok(())
    }

    /// The queue's own count of ready messages and of consumers. Every user may ask it.
    async fn counts(&self) -> lapin::Result<(usize, usize)> {
        let options = QueueDeclareOptions {
            passive: true,
            ..QueueDeclareOptions::default()
        };
        let queue = self.queue.as_str().into();
        let queue = self
            .channel
            .queue_declare(queue, options, FieldTable::default())
            .await?;
        Ok((
            queue.message_count() as usize,
            queue.consumer_count() as usize,
        ))
    }

    /// Gives back every message up to `tag`.
    async fn nack_to(&self, tag: u64) -> lapin::Result<()> {
        self.channel
            .basic_nack(
                tag,
                BasicNackOptions {
                    multiple: true,
                    requeue: true,
                },
            )
            .await
    }
}

/// The bytes a copy keeps in memory, roughly.
fn weight(m: &Message) -> usize {
    let headers = m.headers.iter().flatten();
    m.payload.len() + headers.map(|h| h.name.len() + h.value.len()).sum::<usize>()
}

/// The bytes of one payload to ask the HTTP API for: up to `wanted`, less when `count` messages of
/// that size would not fit its reply. `ready_bytes`: all that is ready, when RabbitMQ says it.
fn truncate(count: u32, wanted: usize, ready_bytes: Option<u64>) -> u64 {
    let room = HTTP_PAYLOADS * 3 / 4;
    let wanted = wanted as u64;
    if ready_bytes.is_some_and(|all| all <= room) {
        return wanted.min(room);
    }
    wanted.min(room / u64::from(count.max(1)))
}

/// Takes messages through the HTTP API, which gives them back itself with `basic.nack` once it
/// read them all. It is let finish whatever happens to the call: a request cut off would close
/// RabbitMQ's channel, and count.
async fn take_over_http(
    finishing: &Finishing,
    connection: Arc<RabbitmqConnection>,
    vhost: String,
    queue: String,
    count: u32,
    truncate: u64,
) -> Result<Taken, ToolError> {
    if finishing.stopping().is_cancelled() {
        return Err(ToolError::connection_gone(TOOL));
    }
    let (tx, rx) = oneshot::channel();
    finishing.spawn(async move {
        let body = json!({ "count": count, "ackmode": "ack_requeue_true", "encoding": "base64",
                           "truncate": truncate });
        let got = connection
            .http
            .post(
                &["queues", &vhost, &queue, "get"],
                &body,
                "queue",
                HTTP_CALL,
            )
            .await;
        let now = now_us();
        let taken = got.map_err(|f| f.error).and_then(|got| {
            let messages: Option<Vec<Message>> = got.as_array().and_then(|all| {
                all.iter()
                    .map(|m| message::from_http(&queue, m, now))
                    .collect()
            });
            messages.ok_or_else(|| connection.http.not_rabbitmq("a get of messages"))
        });
        let _ = tx.send(taken);
    });
    let messages = rx
        .await
        .map_err(|_| ToolError::connection_gone(TOOL))
        .flatten()?;
    let end = if messages.len() >= count as usize {
        RabbitmqGetEnd::Count
    } else {
        RabbitmqGetEnd::Empty
    };
    Ok(Taken {
        messages,
        end,
        given_back: true,
        error: None,
    })
}

/// The copies as a feed, a few at a time.
struct Copies(std::vec::IntoIter<Message>);

impl PullSource for Copies {
    async fn next(&mut self) -> Result<Option<Vec<Message>>, ToolError> {
        let batch: Vec<Message> = self.0.by_ref().take(50).collect();
        Ok(Some(batch).filter(|b| !b.is_empty()))
    }
}

// --- Publish ----------------------------------------------------------------------------------

/// The properties of a message to publish (DOC-36 §6.7).
#[derive(Debug, Clone, Default, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqPublishProperties {
    #[serde(default)]
    #[ts(optional = nullable)]
    pub content_type: Option<String>,
    /// Kept on disk by a durable queue; on when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub persistent: Option<bool>,
    /// Milliseconds the message lives in a queue.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub expiration: Option<u32>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub priority: Option<u8>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub correlation_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub reply_to: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub message_id: Option<String>,
    #[serde(default, rename = "type")]
    #[ts(optional = nullable, rename = "type")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqPublishInput {
    pub conn_id: String,
    pub vhost: String,
    /// Empty is the default exchange, which takes the message to the queue `routingKey` names.
    pub exchange: String,
    pub routing_key: String,
    pub payload: ComposePayload,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub properties: Option<RabbitmqPublishProperties>,
    /// Text, or bytes that are no text (over AMQP only).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub headers: Option<Vec<HeaderInput>>,
}

/// What became of a published message.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqPublishOutcome {
    /// RabbitMQ has it, in at least one queue.
    Confirmed,
    /// It reached no queue, and is gone.
    Unroutable,
    /// RabbitMQ did not take it (a full queue that rejects).
    Refused,
    /// No answer in time: the message may still arrive.
    NotConfirmed,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqPublishOutput {
    pub outcome: RabbitmqPublishOutcome,
    /// Why, for the outcomes that are not `confirmed`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reason: Option<String>,
    pub way: RabbitmqWay,
    /// Why AMQP was not used although the profile has it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub amqp_error: Option<ToolError>,
    /// Bytes of the body.
    pub size: u64,
    /// The schema that encoded the body.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub schema_ref: Option<String>,
}

/// A message checked and encoded, before it goes either way.
struct Draft {
    exchange: String,
    routing_key: String,
    body: Vec<u8>,
    properties: RabbitmqPublishProperties,
    headers: Vec<Header>,
}

type Outcome = (RabbitmqPublishOutcome, Option<String>);

impl Draft {
    /// What AMQP cannot carry, before anything is sent.
    fn check(&self) -> Result<(), ToolError> {
        short("exchange", &self.exchange)?;
        short("routingKey", &self.routing_key)?;
        for (field, value) in [
            ("properties.contentType", &self.properties.content_type),
            ("properties.correlationId", &self.properties.correlation_id),
            ("properties.replyTo", &self.properties.reply_to),
            ("properties.messageId", &self.properties.message_id),
            ("properties.type", &self.properties.kind),
        ] {
            if let Some(value) = value {
                short(field, value)?;
            }
        }
        let mut names = std::collections::HashSet::new();
        for h in &self.headers {
            if h.name.is_empty() {
                return Err(ToolError::invalid(TOOL, "headers", "a header needs a name"));
            }
            short("headers", &h.name)?;
            if !names.insert(&h.name) {
                return Err(ToolError::invalid(
                    TOOL,
                    "headers",
                    format!("{}: RabbitMQ takes a header once", h.name),
                ));
            }
        }
        Ok(())
    }

    fn delivery_mode(&self) -> u8 {
        if self.properties.persistent == Some(false) {
            1
        } else {
            2
        }
    }

    fn amqp_properties(&self) -> Result<BasicProperties, ToolError> {
        let p = &self.properties;
        let mut out = BasicProperties::default().with_delivery_mode(self.delivery_mode());
        if let Some(v) = &p.content_type {
            out = out.with_content_type(short("properties.contentType", v)?);
        }
        if let Some(v) = p.expiration {
            out = out.with_expiration(short("properties.expiration", &v.to_string())?);
        }
        if let Some(v) = p.priority {
            out = out.with_priority(v);
        }
        if let Some(v) = &p.correlation_id {
            out = out.with_correlation_id(short("properties.correlationId", v)?);
        }
        if let Some(v) = &p.reply_to {
            out = out.with_reply_to(short("properties.replyTo", v)?);
        }
        if let Some(v) = &p.message_id {
            out = out.with_message_id(short("properties.messageId", v)?);
        }
        if let Some(v) = &p.kind {
            out = out.with_type(short("properties.type", v)?);
        }
        if !self.headers.is_empty() {
            let mut table = FieldTable::default();
            for h in &self.headers {
                let value = match h.text() {
                    Some(text) => AMQPValue::LongString(LongString::from(text)),
                    None => AMQPValue::ByteArray(ByteArray::from(h.value.clone())),
                };
                table.insert(short("headers", &h.name)?, value);
            }
            out = out.with_headers(table);
        }
        Ok(out)
    }

    /// The body of `POST /api/exchanges/.../publish`; JSON carries text headers only.
    fn http_body(&self) -> Result<Value, ToolError> {
        let p = &self.properties;
        let mut out = Map::new();
        out.insert("delivery_mode".into(), self.delivery_mode().into());
        for (name, value) in [
            ("content_type", &p.content_type),
            ("correlation_id", &p.correlation_id),
            ("reply_to", &p.reply_to),
            ("message_id", &p.message_id),
            ("type", &p.kind),
        ] {
            if let Some(value) = value {
                out.insert(name.into(), value.clone().into());
            }
        }
        if let Some(v) = p.expiration {
            out.insert("expiration".into(), v.to_string().into());
        }
        if let Some(v) = p.priority {
            out.insert("priority".into(), v.into());
        }
        let mut headers = Map::new();
        for h in &self.headers {
            let text = h.text().ok_or_else(|| {
                ToolError::invalid(
                    TOOL,
                    "headers",
                    format!(
                        "{}: the HTTP API carries text headers only, and AMQP cannot be used",
                        h.name
                    ),
                )
            })?;
            headers.insert(h.name.clone(), text.into());
        }
        out.insert("headers".into(), Value::Object(headers));
        Ok(json!({ "properties": out, "routing_key": self.routing_key,
                   "payload": BASE64.encode(&self.body), "payload_encoding": "base64" }))
    }
}

/// Whether RabbitMQ said that it did not take a message already sent: only by closing the channel
/// (no such exchange, no right). A connection that ends, whoever ended it and why, says nothing.
fn says_not_taken(e: &lapin::Error) -> bool {
    matches!(e.kind(), ErrorKind::ProtocolError(e) if matches!(e.kind(), AMQPErrorKind::Soft(_)))
}

/// What is left until `end`, at most `most`.
fn left(end: Instant, most: Duration) -> Duration {
    end.saturating_duration_since(Instant::now()).min(most)
}

/// Publishes over AMQP as mandatory and waits for the confirm; done by `end`. `Err` of kind
/// `Connect` means nothing was sent: the HTTP API may stand in. From the moment the message
/// leaves, a lost connection is "not confirmed", never sent again.
async fn publish_over_amqp(
    connection: &RabbitmqConnection,
    amqp: &Amqp,
    vhost: &str,
    draft: &Draft,
    end: Instant,
) -> Result<Outcome, ToolError> {
    let (exchange, key) = (
        short("exchange", &draft.exchange)?,
        short("routingKey", &draft.routing_key)?,
    );
    let properties = draft.amqp_properties()?;
    // Opening leaves time for a confirm, or for the HTTP API when nobody answers.
    let opening = async {
        let (lease, channel) = amqp.channel(vhost, Purpose::Publish).await?;
        tokio::time::timeout(
            ALARM,
            channel.confirm_select(ConfirmSelectOptions { nowait: false }),
        )
        .await
        .map_err(|_| silent())?
        .map_err(|e| amqp.failed(&e, "exchange"))?;
        Ok::<_, ToolError>((lease, channel))
    };
    let opened = tokio::time::timeout(left(end, CONFIRM), opening).await;
    let (lease, channel) = opened.map_err(|_| silent())??;
    // Beside it, time to ask for the alarm.
    let confirm = left(end, CONFIRM + ALARM).saturating_sub(ALARM);
    if confirm.is_zero() {
        return Err(not_sent());
    }

    let sent = async {
        let options = BasicPublishOptions {
            mandatory: true,
            immediate: false,
        };
        channel
            .basic_publish(exchange, key, options, &draft.body, properties)
            .await?
            .await
    };
    let answer = tokio::time::timeout(confirm, sent).await;
    let outcome = match answer {
        Ok(Ok(Confirmation::Ack(None))) => (RabbitmqPublishOutcome::Confirmed, None),
        Ok(Ok(Confirmation::Ack(Some(back)) | Confirmation::Nack(Some(back)))) => (
            RabbitmqPublishOutcome::Unroutable,
            Some(format!("{} {}", back.reply_code, back.reply_text)),
        ),
        Ok(Ok(Confirmation::Nack(None))) => (
            RabbitmqPublishOutcome::Refused,
            Some("RabbitMQ did not accept the message (a queue it routes to refuses it)".into()),
        ),
        Ok(Ok(Confirmation::NotRequested)) => (
            RabbitmqPublishOutcome::NotConfirmed,
            Some("RabbitMQ did not confirm the message".into()),
        ),
        Ok(Err(e)) => {
            let error = amqp.failed(&e, "exchange");
            if says_not_taken(&e) {
                return Err(error);
            }
            (RabbitmqPublishOutcome::NotConfirmed, Some(error.message))
        }
        Err(_) => {
            let alarm = alarm(connection, lease.blocked(), end).await;
            let waited = format!("RabbitMQ did not confirm within {} s", confirm.as_secs());
            (
                RabbitmqPublishOutcome::NotConfirmed,
                Some(match alarm {
                    Some(alarm) => format!("{waited}: {alarm}"),
                    None => waited,
                }),
            )
        }
    };
    if outcome.0 != RabbitmqPublishOutcome::NotConfirmed {
        let _ = tokio::time::timeout(left(end, ALARM), channel.close(200, "OK".into())).await;
    }
    Ok(outcome)
}

/// The alarm that keeps RabbitMQ from reading what is published, if one is on. The profile's user
/// may not be allowed to ask which; that the connection is blocked is known without.
async fn alarm(connection: &RabbitmqConnection, blocked: bool, end: Instant) -> Option<String> {
    let asked = connection.http.get_with(
        &["nodes"],
        &[("columns", "name,mem_alarm,disk_free_alarm")],
        "nodes",
    );
    let nodes = tokio::time::timeout(left(end, ALARM), asked)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let mut on = Vec::new();
    for node in nodes.as_array().into_iter().flatten() {
        let name = node["name"].as_str().unwrap_or("a node");
        for (key, what) in [("mem_alarm", "memory"), ("disk_free_alarm", "disk")] {
            if node[key] == Value::Bool(true) {
                on.push(format!("the {what} alarm is on at {name}"));
            }
        }
    }
    if !on.is_empty() {
        return Some(on.join(", "));
    }
    blocked.then(|| "RabbitMQ holds publishers back because of a memory or disk alarm".to_owned())
}

/// Publishes through the HTTP API, which publishes as mandatory and waits for the confirm too;
/// done by `end`.
async fn publish_over_http(
    connection: &RabbitmqConnection,
    vhost: &str,
    draft: &Draft,
    end: Instant,
) -> Result<Outcome, ToolError> {
    let body = draft.http_body()?;
    let path = [
        "exchanges",
        vhost,
        exchange_segment(&draft.exchange),
        "publish",
    ];
    let limit = left(end, HTTP_CALL);
    if limit.is_zero() {
        return Err(not_sent());
    }
    let answer = connection.http.post(&path, &body, "exchange", limit).await;
    let failure = match answer {
        Ok(v) => {
            return match v["routed"].as_bool() {
                Some(true) => Ok((RabbitmqPublishOutcome::Confirmed, None)),
                Some(false) => Ok((
                    RabbitmqPublishOutcome::Unroutable,
                    Some("no queue is bound for this exchange and routing key".into()),
                )),
                // Another service, or a proxy's own page: whether it passed the message on is
                // not known.
                None => Ok((
                    RabbitmqPublishOutcome::NotConfirmed,
                    Some(connection.http.not_rabbitmq("a publish").message),
                )),
            };
        }
        Err(failure) => failure,
    };
    let error = failure.error;
    let remote = error.remote.as_ref();
    match remote.and_then(|r| r.name.as_deref()) {
        Some("rejected") => Ok((RabbitmqPublishOutcome::Refused, Some(error.message))),
        Some("confirm_timeout") => {
            let why = alarm(connection, false, end).await.unwrap_or(error.message);
            Ok((RabbitmqPublishOutcome::NotConfirmed, Some(why)))
        }
        _ if failure.unanswered => Ok((RabbitmqPublishOutcome::NotConfirmed, Some(error.message))),
        _ => Err(error),
    }
}

/// Before anything was sent.
fn silent() -> ToolError {
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        "RabbitMQ did not answer on the AMQP connection in time",
    )
}

fn not_sent() -> ToolError {
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        "the time for this call was over before the message could be sent; nothing was sent",
    )
}

/// `rabbitmq.messages.get`, `rabbitmq.messages.publish`.
pub struct RabbitmqMessagesApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq.messages")]
impl RabbitmqMessagesApi {
    /// Takes messages of a queue, gives every one back, and streams the copies (DOC-36 §6.3). It
    /// is a Write: the messages come back marked redelivered, and a quorum queue before RabbitMQ
    /// 4.3 counts each look.
    #[rpc::stream(perm = "rabbitmq.write", risk = Risk::Write, timeout_default = "5m", timeout_max = "1h")]
    async fn get(
        &self,
        ctx: Ctx,
        input: RabbitmqGetInput,
        sink: BinarySink,
    ) -> ToolResult<RabbitmqGetSummary> {
        let session = ctx.session().id.clone();
        named(&input.queue, "queue")?;
        if input.count.is_some_and(|n| !(1..=TAKE_MAX).contains(&n)) {
            return Err(ToolError::invalid(TOOL, "count", "from 1 to 500").into());
        }
        // A filter that does not compile takes nothing.
        tail::compile_filter(TOOL, input.filter.as_ref())?;
        let claim = self.0.claim_stream(&session, TOOL, &input.stream_id)?;
        let (h, _busy) = self
            .0
            .busy::<RabbitmqConnection>(&session, TOOL, &input.conn_id)?;
        let codecs = self.0.codecs(&session, &input.conn_id)?;
        let progress = self.0.progress(&session, claim.stream_id());
        let mut decode = input.decode.clone().unwrap_or_default();
        let shown = decode.max_payload_bytes().min(MAX_BYTES);
        decode.max_payload_bytes = u32::try_from(shown).ok();

        // Its type first: a stream refuses basic.get by closing the whole connection.
        let queue = h
            .value
            .http
            .get(&["queues", &input.vhost, &input.queue], "queue")
            .await?;
        let looking = lists::looking(&queue, h.value.version).ok_or_else(|| {
            ToolError::invalid(
                TOOL,
                "queue",
                "a stream is read by offset, without taking its messages",
            )
        })?;
        let count = input.count.unwrap_or(looking.default_count);

        let mut amqp_error = None;
        let mut over_amqp = None;
        if let Some(amqp) = &h.value.amqp {
            match amqp.channel(&input.vhost, Purpose::Read).await {
                Ok((lease, channel)) => over_amqp = Some((Arc::clone(amqp), lease, channel)),
                Err(e) if falls_back(&e) => amqp_error = Some(e),
                Err(e) => return Err(e.into()),
            }
        }
        let way = match over_amqp {
            Some(_) => RabbitmqWay::Amqp,
            None => RabbitmqWay::HttpApi,
        };
        // This call is over, for any reason.
        let over = CancellationToken::new();
        let _over = over.clone().drop_guard();
        let taken = match over_amqp {
            Some((amqp, lease, channel)) => {
                let taking = Taking {
                    amqp,
                    lease,
                    channel,
                    queue: input.queue.clone(),
                    quorum: lists::kind_of(&queue) == "quorum",
                    count: count as usize,
                    max_bytes: MAX_BYTES,
                    hold: HOLD,
                    stops: [
                        over,
                        // A Cancel: the call itself is dropped only a second later.
                        ctx.cancellation_token().clone(),
                        h.token.clone(),
                        self.0.finishing().stopping().clone(),
                    ],
                };
                taking
                    .start(self.0.finishing())
                    .await
                    .map_err(|_| ToolError::connection_gone(TOOL))??
            }
            None => {
                let truncate = truncate(count, shown, queue["message_bytes_ready"].as_u64());
                take_over_http(
                    self.0.finishing(),
                    Arc::clone(&h.value),
                    input.vhost.clone(),
                    input.queue.clone(),
                    count,
                    truncate,
                )
                .await?
            }
        };

        // The messages are back in the queue; from here on it is about the copies.
        let target = |m: &Message| {
            Some(Target::Queue {
                name: m.source.clone(),
            })
        };
        let req = TailRequest {
            codecs: &codecs,
            decode: &decode,
            filter: input.filter.as_ref(),
            max_scan: Some(0),
            jq_budget: jq_filter::budget(input.jq_timeout_ms),
            limit: None,
            target: &target,
            system: TOOL,
        };
        let count = u32::try_from(taken.messages.len()).unwrap_or(u32::MAX);
        let feed = Feed::pull(Copies(taken.messages.into_iter()), h.token.child_token());
        let tail = tail::run(sink, feed, req, &progress, &h.token).await?;
        Ok(RabbitmqGetSummary {
            tail,
            way,
            amqp_error,
            taken: count,
            end: taken.end,
            given_back: taken.given_back,
            error: taken.error,
        })
    }

    /// Publishes one message through the codecs (the Composer's Send), as mandatory, and waits for
    /// RabbitMQ's confirm.
    #[rpc::mutation(perm = "rabbitmq.write", risk = Risk::Write, timeout_default = "1m")]
    async fn publish(
        &self,
        ctx: Ctx,
        input: RabbitmqPublishInput,
    ) -> ToolResult<RabbitmqPublishOutput> {
        let session = ctx.session().id.clone();
        let (h, _busy) = self
            .0
            .busy::<RabbitmqConnection>(&session, TOOL, &input.conn_id)?;
        let codecs = self.0.codecs(&session, &input.conn_id)?;
        // One deadline for every step, so what became of the message is told before the call ends.
        let end = ctx.deadline().and_then(|at| at.checked_sub(ANSWER));
        let end = end.unwrap_or_else(|| Instant::now() + PUBLISH);
        // Through the default exchange the message goes to the queue its key names.
        let target = if input.exchange.is_empty() {
            Target::Queue {
                name: input.routing_key.clone(),
            }
        } else {
            Target::Exchange {
                name: input.exchange.clone(),
            }
        };
        let headers = input
            .headers
            .iter()
            .flatten()
            .map(HeaderInput::to_header)
            .collect::<Result<Vec<Header>, _>>()
            .map_err(|e| tool_error(TOOL, e))?;
        let encoding = codecs.encode(Some(&target), Part::Value, &input.payload);
        let encoded = tokio::time::timeout_at(end, encoding)
            .await
            .map_err(|_| not_sent())?
            .map_err(|e| tool_error(TOOL, e))?;
        let size = encoded.bytes.len() as u64;
        let draft = Draft {
            exchange: input.exchange,
            routing_key: input.routing_key,
            body: encoded.bytes,
            properties: input.properties.unwrap_or_default(),
            headers,
        };
        draft.check()?;

        let mut amqp_error = None;
        let mut published = None;
        if let Some(amqp) = &h.value.amqp {
            match publish_over_amqp(&h.value, amqp, &input.vhost, &draft, end).await {
                Ok(outcome) => published = Some(outcome),
                Err(e) if falls_back(&e) => amqp_error = Some(e),
                Err(e) => return Err(e.into()),
            }
        }
        let (way, (outcome, reason)) = match published {
            Some(outcome) => (RabbitmqWay::Amqp, outcome),
            None => (
                RabbitmqWay::HttpApi,
                publish_over_http(&h.value, &input.vhost, &draft, end).await?,
            ),
        };
        Ok(RabbitmqPublishOutput {
            outcome,
            reason,
            way,
            amqp_error,
            size,
            schema_ref: encoded.schema_ref,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn draft() -> Draft {
        Draft {
            exchange: "orders".into(),
            routing_key: "orders.new".into(),
            body: b"body".to_vec(),
            properties: RabbitmqPublishProperties::default(),
            headers: Vec::new(),
        }
    }

    #[test]
    fn a_draft_says_what_amqp_cannot_carry() {
        assert!(draft().check().is_ok());
        let field = |change: fn(&mut Draft)| {
            let mut d = draft();
            change(&mut d);
            d.check().unwrap_err().field.unwrap()
        };
        assert_eq!(field(|d| d.routing_key = "k".repeat(256)), "routingKey");
        assert_eq!(field(|d| d.exchange = "a\0b".into()), "exchange");
        assert_eq!(
            field(|d| d.properties.reply_to = Some("r".repeat(300))),
            "properties.replyTo"
        );
        assert_eq!(field(|d| d.headers = vec![Header::new("", "x")]), "headers");
        assert_eq!(
            field(|d| d.headers = vec![Header::new("a", "x"), Header::new("a", "y")]),
            "headers"
        );
    }

    #[test]
    fn both_ways_carry_the_same_properties() {
        let mut d = draft();
        d.properties = RabbitmqPublishProperties {
            content_type: Some("application/json".into()),
            persistent: Some(false),
            expiration: Some(60_000),
            priority: Some(3),
            correlation_id: Some("c".into()),
            reply_to: Some("r".into()),
            message_id: Some("m".into()),
            kind: Some("t".into()),
        };
        d.headers = vec![Header::new("h", "v")];
        let body = d.http_body().unwrap();
        assert_eq!(
            body,
            json!({ "properties": { "content_type": "application/json", "delivery_mode": 1,
                "expiration": "60000", "priority": 3, "correlation_id": "c", "reply_to": "r",
                "message_id": "m", "type": "t", "headers": { "h": "v" } },
                "routing_key": "orders.new", "payload": BASE64.encode("body"),
                "payload_encoding": "base64" })
        );
        let p = d.amqp_properties().unwrap();
        assert_eq!(*p.delivery_mode(), Some(1));
        assert_eq!(p.expiration().as_ref().unwrap().as_str(), "60000");
        assert_eq!(p.kind().as_ref().unwrap().as_str(), "t");
        // Persistent unless the person says otherwise.
        assert_eq!(
            draft().http_body().unwrap()["properties"]["delivery_mode"],
            2
        );
        // Bytes that are no text go over AMQP only.
        d.headers = vec![Header::new("raw", vec![0xff])];
        assert_eq!(d.http_body().unwrap_err().field.as_deref(), Some("headers"));
        let p = d.amqp_properties().unwrap();
        let table = p.headers().as_ref().unwrap();
        assert!(matches!(
            table.inner().get("raw"),
            Some(AMQPValue::ByteArray(_))
        ));
    }

    #[test]
    fn a_reply_of_the_http_api_stays_within_its_limit() {
        const MIB: usize = 1 << 20;
        // All that is ready fits: each message whole.
        assert_eq!(truncate(500, MIB, Some(1000)), MIB as u64);
        assert_eq!(truncate(1, MAX_BYTES, None), 9 << 20);
        let each = truncate(500, MIB, None);
        assert!(each * 500 * 4 / 3 <= HTTP_PAYLOADS, "{each}");
        assert_eq!(truncate(10, 1000, None), 1000);
    }

    #[test]
    fn only_an_unreachable_amqp_is_worked_around() {
        for (kind, falls) in [
            (ToolErrorKind::Connect, true),
            (ToolErrorKind::Auth, false),
            (ToolErrorKind::Tls, false),
            (ToolErrorKind::Forbidden, false),
            (ToolErrorKind::HostKey, false),
            (ToolErrorKind::NotFound, false),
        ] {
            assert_eq!(falls_back(&ToolError::new(kind, TOOL, "x")), falls);
        }
    }
}
