//! `rabbitmq.messages.return`, `returnAll`, `move`, `moveAll`, `discard` and `destinations`
//! (DOC-36 §6.7, §8): messages leave a queue for good here, so the order of the steps is the point.
//!
//! For each message, in order: take it, publish the copy as mandatory and persistent, wait for
//! RabbitMQ's confirm, and **only then** acknowledge the original. What this gives:
//!
//! - Whatever ends it before the acknowledgement (a refusal, no route, no confirm, a lost
//!   connection, a killed server), this server never removes the original: it is given back, or
//!   RabbitMQ puts it back by itself. The worst this leaves is a copy beside its original
//!   (`maybeTwice`).
//! - Giving back is not free on a quorum queue: before 4.3 every message given back counts as a
//!   delivery, and in every version one that comes back with a lost connection does. Past the
//!   queue's delivery limit (20 unless it is set) RabbitMQ itself drops the message, or makes it a
//!   dead letter. So each call that ends at a message, a refused Return too, brings it one closer
//!   to that, as a look at the queue does (DOC-36 §6.3).
//! - The batch stops at the first message that is not confirmed or not allowed: going on would take
//!   the same message again and again.
//! - The batch runs in a task of its own ([`crate::core::Finishing`]). A Cancel, a closed tab, a
//!   released profile or a stop only tells it to end: the message under way is finished, what is
//!   held goes back as [`super::holding`] says. A stop waits for a confirm for `STOP_GRACE` only.
//! - One message is under way at a time; selected ones hold the messages between them too, for at
//!   most [`HOLD`] and the last confirm.
//!
//! Return finds the destination itself, from the newest `x-death` entry, and refuses a queue that
//! could drop the copy ([`routes::obstacle`]): it needs `rabbitmq.write` only. Move asks for
//! `rabbitmq.destroy` and a typed confirmation, and never leaves the only copy in a Live view.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Ctx, rpc};
use lapin::BasicProperties;
use lapin::message::Delivery;
use lapin::types::{AMQPValue, FieldTable, ShortString};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use tokio::sync::{oneshot, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use super::amqp::{Purpose, short};
use super::holding::{Got, HOLD, Holding};
use super::lists::{self, TAKE_MAX, named};
use super::message::{Copying, copy_of, hash};
use super::messages::RabbitmqPublishOutcome;
use super::publisher::{ALARM, CONFIRM, Publisher};
use super::routes::{self, NOW, RabbitmqStopReason, Routes, Stop, is_live};
use super::{RabbitmqConnection, TOOL};
use crate::audit::{Note, list_note};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};

/// How long a stop of the server waits for a confirm: a part of the time it has
/// (`FINISH_WAIT`), the rest is for giving back.
const STOP_GRACE: Duration = Duration::from_secs(2);

/// Between two lines of progress.
const PROGRESS: Duration = Duration::from_millis(200);

/// Different queues named in an audit entry of a Return.
const MAX_TARGETS: usize = 50;

/// Queues `destinations` names.
const MAX_DESTINATIONS: usize = 100;

/// RabbitMQ takes these keys for a client that waits for an answer, not for a queue.
const REPLY_TO: &str = "amq.rabbitmq.reply-to";

// --- Wire types ---------------------------------------------------------------------------------

/// Selected messages of a queue.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqSelectedInput {
    pub conn_id: String,
    pub vhost: String,
    pub queue: String,
    /// The `hash` of each selected message, from its `properties`. Of messages that are the same,
    /// as many are taken as the hash is given times.
    pub messages: Vec<String>,
    /// How many messages the look that showed them took (`taken`): at most twice as many are taken
    /// to find them again.
    pub looked: u32,
}

/// All messages of a queue that are ready now.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqAllInput {
    pub conn_id: String,
    pub vhost: String,
    pub queue: String,
}

/// Where a Move takes messages, in the same virtual host.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RabbitmqMoveTarget {
    /// One queue, through the default exchange: the routing key becomes the queue's name.
    Queue { name: String },
    /// Every queue the exchange takes a message with this routing key to.
    Exchange {
        name: String,
        #[serde(rename = "routingKey")]
        #[ts(rename = "routingKey")]
        routing_key: String,
    },
}

/// What the copies of a Move keep.
#[derive(Debug, Clone, Copy, Default, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqCopyOptions {
    /// Keep `x-death` and the other headers that count deliveries. Applications that count retries
    /// may give up on such a message at once.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub keep_death_headers: Option<bool>,
    /// Set the `expiration` again that RabbitMQ removed when the message became a dead letter.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub restore_expiration: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqMoveInput {
    #[serde(flatten)]
    #[ts(flatten)]
    pub selected: RabbitmqSelectedInput,
    pub target: RabbitmqMoveTarget,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub copies: Option<RabbitmqCopyOptions>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqMoveAllInput {
    #[serde(flatten)]
    #[ts(flatten)]
    pub all: RabbitmqAllInput,
    pub target: RabbitmqMoveTarget,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub copies: Option<RabbitmqCopyOptions>,
}

/// How a batch ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqBatchEnd {
    /// Every message asked for was looked for.
    Done,
    /// At a message that could not go: `stopped` says why. It is still in the queue.
    Stopped,
    Cancelled,
    /// Selected messages: the others are held for 10 seconds at most. The rest was not looked for.
    Time,
    /// The connection or the channel broke; `error` says why.
    Broken,
}

/// Why a batch stopped at a message.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqStopped {
    pub reason: RabbitmqStopReason,
    /// In RabbitMQ's words where it said something.
    pub message: String,
}

/// What became of a batch. Nothing here is a message's content.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqBatchSummary {
    /// Messages that left the queue: returned, moved or discarded.
    pub done: u32,
    /// Messages asked for: the selected ones, or those that were ready at the start.
    pub total: u32,
    /// Messages that may be there twice (a Discard: that may still be there), because it broke off
    /// between RabbitMQ's confirm and the removal of the original.
    pub maybe_twice: u32,
    /// Returned messages whose routing key is now the queue's name: through their own exchange they
    /// would have reached other queues too, or not this one.
    pub rekeyed: u32,
    pub end: RabbitmqBatchEnd,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stopped: Option<RabbitmqStopped>,
    /// Hashes of selected messages that are no longer in the queue, or too far back in it; only
    /// when `end` is `done`.
    pub not_found: Vec<String>,
    /// What was held and did not go went back with `basic.nack`: a quorum queue counts that as a
    /// delivery before RabbitMQ 4.3. When false the connection broke first: RabbitMQ puts it back
    /// by itself, and a quorum queue counts that in every version. Past the queue's delivery limit
    /// RabbitMQ drops the message or makes it a dead letter.
    pub given_back: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<ToolError>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDestinationsInput {
    pub conn_id: String,
    pub vhost: String,
    pub target: RabbitmqMoveTarget,
}

/// A queue that gets a copy of what is moved.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDestination {
    pub queue: String,
    /// Every message gets there; when false it depends on the message or on a plugin's exchange.
    pub certain: bool,
    /// Only because nothing else takes the message (an alternate exchange).
    pub alternate: bool,
    /// It goes away by itself: exclusive, auto-delete, or it expires. Absent when that could not be
    /// read.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub temporary: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDestinations {
    /// By name, at most 100; `count` counts them all. Live views are left out.
    pub queues: Vec<RabbitmqDestination>,
    pub count: u32,
    /// Live views that would get a copy too. They are no destination.
    pub live: u32,
    /// Other queues may get a copy: not everything could be read.
    pub unknown: bool,
}

// --- The batch ----------------------------------------------------------------------------------

/// What happens to each message.
enum Work {
    Return,
    Move {
        exchange: String,
        key: String,
        options: RabbitmqCopyOptions,
    },
    Discard,
}

/// Which messages.
enum Pick {
    All,
    Selected {
        /// How many of each hash are still to be found.
        wanted: HashMap<String, usize>,
        total: usize,
        /// Messages taken at most.
        most: usize,
    },
}

impl Pick {
    fn selected(input: &RabbitmqSelectedInput) -> Result<Pick, ToolError> {
        let total = input.messages.len();
        if !(1..=TAKE_MAX as usize).contains(&total) {
            return Err(ToolError::invalid(TOOL, "messages", "from 1 to 500"));
        }
        if input.looked > TAKE_MAX || (input.looked as usize) < total {
            return Err(ToolError::invalid(
                TOOL,
                "looked",
                "at least the number selected, at most 500",
            ));
        }
        let mut wanted = HashMap::new();
        for h in &input.messages {
            if h.len() != 64
                || !h
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
            {
                return Err(ToolError::invalid(TOOL, "messages", "not a message's hash"));
            }
            *wanted.entry(h.clone()).or_insert(0) += 1;
        }
        Ok(Pick::Selected {
            wanted,
            total,
            most: input.looked as usize * 2,
        })
    }

    /// Whether this message is one of them. The same one is not asked for twice.
    fn takes(&mut self, delivery: &Delivery) -> bool {
        let Pick::Selected { wanted, .. } = self else {
            return true;
        };
        let hash = hash(delivery);
        let Some(left) = wanted.get_mut(&hash) else {
            return false;
        };
        *left -= 1;
        if *left == 0 {
            wanted.remove(&hash);
        }
        true
    }

    fn not_found(self) -> Vec<String> {
        let Pick::Selected { wanted, .. } = self else {
            return Vec::new();
        };
        let mut left: Vec<String> = wanted
            .into_iter()
            .flat_map(|(hash, n)| std::iter::repeat_n(hash, n))
            .collect();
        left.sort();
        left
    }
}

/// How far a batch is, for the progress and the audit log.
#[derive(Debug, Clone, Default)]
struct Tally {
    done: u32,
    total: u32,
    /// A message may be gone that `done` does not count yet: set before one is asked for, and
    /// cleared when it stays.
    under_way: bool,
    /// The queues a Return found.
    targets: Vec<String>,
}

struct Batch {
    connection: Arc<RabbitmqConnection>,
    holding: Holding,
    vhost: String,
    queue: String,
    pick: Pick,
    work: Work,
    /// Any of them ends the batch.
    stops: [CancellationToken; 4],
    /// The server stops: a confirm is not waited for as long.
    stopping: CancellationToken,
    tally: watch::Sender<Tally>,
}

/// A copy to publish.
struct Copy {
    to: (ShortString, ShortString),
    properties: BasicProperties,
    /// Of a Return: the queue, and whether the routing key changed.
    back: Option<(String, bool)>,
    /// A plugin's exchange has a part in where it goes.
    plugin: bool,
}

/// A Return that is refused names the other way (DOC-36 §6.7).
fn or_move(mut stop: Stop) -> Stop {
    stop.message
        .push_str("; use Move to choose where it goes instead");
    stop
}

/// RabbitMQ did not confirm the copy: the original stays.
struct NotThere {
    stop: Stop,
    /// A queue may have it all the same.
    perhaps: bool,
}

/// `original-expiration` of the newest entry of `x-death` that has one: RabbitMQ writes it where it
/// took the `expiration` away.
fn original_expiration(headers: Option<&FieldTable>) -> Option<ShortString> {
    let AMQPValue::FieldArray(deaths) = headers?.inner().get("x-death")? else {
        return None;
    };
    deaths.as_slice().iter().find_map(|death| {
        let AMQPValue::FieldTable(death) = death else {
            return None;
        };
        let AMQPValue::LongString(text) = death.inner().get("original-expiration")? else {
            return None;
        };
        let text = std::str::from_utf8(text.as_bytes()).ok()?;
        // Something else would have RabbitMQ close the channel.
        text.parse::<u32>().ok()?;
        short("expiration", text).ok()
    })
}

impl Work {
    /// The copy of `d`, a message of `source`, or why it may not go. `None`: there is no copy.
    async fn copy(
        &self,
        d: &Delivery,
        source: &str,
        user: &str,
        routes: &mut Routes,
    ) -> Result<Option<Copy>, Stop> {
        let p = &d.properties;
        let headers = p.headers().as_ref();
        let options = match self {
            Work::Discard => return Ok(None),
            Work::Return => RabbitmqCopyOptions::default(),
            Work::Move { options, .. } => *options,
        };
        let expiration = match self {
            // Returned without a confirmation: nothing may expire it.
            Work::Return => None,
            _ if options.restore_expiration == Some(true) => p
                .expiration()
                .clone()
                .or_else(|| original_expiration(headers)),
            _ => p.expiration().clone(),
        };
        let at = OffsetDateTime::now_utc()
            .format(&Rfc3339)
            .unwrap_or_default();
        let properties = copy_of(
            p,
            &Copying {
                from: source,
                at: &at,
                user,
                keep_deaths: options.keep_death_headers == Some(true),
                expiration,
            },
        );
        // Where the copy goes: its headers are not the original's.
        let sent = properties.headers().as_ref();
        let (to, back, plugin) = match self {
            Work::Move { exchange, key, .. } => {
                let plugin = routes.away((exchange, key), source, sent).await?;
                ((exchange.clone(), key.clone()), None, plugin)
            }
            _ => {
                let origin = routes::origin(headers).map_err(or_move)?;
                let to = routes.back(&origin, source, sent).await;
                let to = to.map_err(or_move)?;
                let rekeyed = to.0.is_empty() && !origin.was_through_default();
                (to, Some((origin.queue, rekeyed)), false)
            }
        };
        // Such a name cannot have come over AMQP.
        let name = |name: &str| {
            short("target", name).map_err(|e| Stop::new(RabbitmqStopReason::Unreadable, e.message))
        };
        Ok(Some(Copy {
            to: (name(&to.0)?, name(&to.1)?),
            properties,
            back,
            plugin,
        }))
    }
}

impl Batch {
    /// `Err` when nothing was done and nothing taken.
    async fn run(mut self) -> Result<RabbitmqBatchSummary, ToolError> {
        let connection = Arc::clone(&self.connection);
        let amqp = connection.amqp.as_ref().ok_or_else(no_amqp)?;
        // Before anything is taken.
        let publisher = match self.work {
            Work::Discard => None,
            _ => Some(
                Publisher::open(&connection, amqp, &self.vhost, Instant::now() + CONFIRM).await?,
            ),
        };
        let total = match &self.pick {
            Pick::All => self.holding.ready().await?,
            Pick::Selected { total, .. } => *total,
        };
        let most = match &self.pick {
            Pick::All => total,
            Pick::Selected { most, .. } => *most,
        };
        let total = u32::try_from(total).unwrap_or(u32::MAX);
        self.tally.send_modify(|t| t.total = total);

        let mut routes = Routes::new(Arc::clone(&connection), self.vhost.clone());
        let until = Instant::now() + HOLD;
        let (mut taken, mut rekeyed, mut maybe_twice) = (0usize, 0u32, 0u32);
        // The last acknowledgement left, and RabbitMQ answered nothing on the channel since.
        let mut ack_open = false;
        let mut stopped = None;
        let mut error = None;
        let end = loop {
            let found = matches!(&self.pick, Pick::Selected { wanted, .. } if wanted.is_empty());
            if found || taken >= most {
                break RabbitmqBatchEnd::Done;
            }
            // Before the look at the stops: a call that is cut off right after it is recorded with
            // this message.
            self.under_way(true);
            if self.stops.iter().any(CancellationToken::is_cancelled) {
                self.under_way(false);
                break RabbitmqBatchEnd::Cancelled;
            }
            let all = matches!(self.pick, Pick::All);
            if !all && Instant::now() >= until {
                self.under_way(false);
                break RabbitmqBatchEnd::Time;
            }
            let limit = if all { Instant::now() + HOLD } else { until };
            let delivery = match self.holding.take(limit).await {
                Got::Message(delivery) => delivery,
                Got::Empty => {
                    self.under_way(false);
                    ack_open = false;
                    break RabbitmqBatchEnd::Done;
                }
                Got::Late if all => {
                    self.under_way(false);
                    error = Some(ToolError::new(
                        ToolErrorKind::Connect,
                        TOOL,
                        "RabbitMQ did not give the next message in time",
                    ));
                    break RabbitmqBatchEnd::Broken;
                }
                Got::Late => {
                    self.under_way(false);
                    break RabbitmqBatchEnd::Time;
                }
                // RabbitMQ's own reason: exclusive, a single active consumer, no right.
                Got::Failed(e) if taken == 0 => {
                    self.under_way(false);
                    return Err(e);
                }
                Got::Failed(e) => {
                    maybe_twice += u32::from(ack_open);
                    self.under_way(false);
                    return Ok(RabbitmqBatchSummary {
                        done: self.tally.borrow().done,
                        total,
                        maybe_twice,
                        rekeyed,
                        end: RabbitmqBatchEnd::Broken,
                        stopped: None,
                        not_found: Vec::new(),
                        given_back: false,
                        error: Some(e),
                    });
                }
            };
            ack_open = false;
            taken += 1;
            if !self.pick.takes(&delivery) {
                self.under_way(false);
                continue;
            }
            routes.next_message();
            let copy = self
                .work
                .copy(
                    &delivery,
                    &self.queue,
                    connection.http.username(),
                    &mut routes,
                )
                .await;
            let copy = match copy {
                Ok(copy) => copy,
                Err(stop) => {
                    self.under_way(false);
                    stopped = Some(stop);
                    break RabbitmqBatchEnd::Stopped;
                }
            };
            let mut back = None;
            if let (Some(copy), Some(publisher)) = (copy, &publisher) {
                // Of several queues one may refuse what another has.
                let one_queue = copy.to.0.as_str().is_empty() || copy.back.is_some();
                let sent = self.publish(publisher, copy.to, &delivery, copy.properties);
                if let Err(NotThere { stop, perhaps }) = sent.await {
                    let there = match stop.reason {
                        RabbitmqStopReason::Refused => perhaps && !one_queue,
                        // What a plugin's exchange did with it before is not known.
                        RabbitmqStopReason::Unroutable => copy.plugin,
                        _ => perhaps,
                    };
                    maybe_twice += u32::from(there);
                    // The original stays either way.
                    self.under_way(false);
                    stopped = Some(stop);
                    break RabbitmqBatchEnd::Stopped;
                }
                back = copy.back;
            }
            // RabbitMQ has the copy, in a queue. From here on the original may go, and not before.
            if let Err(e) = self.holding.ack(delivery.delivery_tag).await {
                maybe_twice += 1;
                error = Some(e);
                break RabbitmqBatchEnd::Broken;
            }
            ack_open = true;
            rekeyed += u32::from(back.as_ref().is_some_and(|(_, rekeyed)| *rekeyed));
            self.tally.send_modify(|t| {
                t.done += 1;
                t.under_way = false;
                if let Some((queue, _)) = back
                    && t.targets.len() < MAX_TARGETS
                    && !t.targets.contains(&queue)
                {
                    t.targets.push(queue);
                }
            });
        };
        let given_back = self.holding.give_back().await;
        if given_back.is_err() {
            maybe_twice += u32::from(ack_open);
        }
        if let Some(publisher) = publisher
            && stopped.is_none()
        {
            publisher.close(Instant::now() + ALARM).await;
        }
        self.tally.send_modify(|t| t.under_way = false);
        let done = self.tally.borrow().done;
        Ok(RabbitmqBatchSummary {
            done,
            total,
            maybe_twice,
            rekeyed,
            not_found: match end {
                RabbitmqBatchEnd::Done => self.pick.not_found(),
                _ => Vec::new(),
            },
            end,
            stopped: stopped.map(|s| RabbitmqStopped {
                reason: s.reason,
                message: s.message,
            }),
            given_back: given_back.is_ok(),
            error: error.or(given_back.err()),
        })
    }

    fn under_way(&self, now: bool) {
        self.tally.send_modify(|t| t.under_way = now);
    }

    /// `Ok`: RabbitMQ has the copy, in every queue it routes to.
    async fn publish(
        &self,
        publisher: &Publisher<'_>,
        to: (ShortString, ShortString),
        delivery: &Delivery,
        properties: BasicProperties,
    ) -> Result<(), NotThere> {
        let end = Instant::now() + CONFIRM + ALARM;
        let sent = tokio::select! {
            biased;
            sent = publisher.send(to, &delivery.data, properties, end) => sent,
            () = async {
                self.stopping.cancelled().await;
                tokio::time::sleep(STOP_GRACE).await;
            } => Ok((
                RabbitmqPublishOutcome::NotConfirmed,
                Some("the Mightyconsole server stopped before RabbitMQ confirmed the message".into()),
            )),
        };
        use RabbitmqStopReason::{NotConfirmed, Refused, Unroutable};
        let (reason, why, perhaps) = match sent {
            Ok((RabbitmqPublishOutcome::Confirmed, _)) => return Ok(()),
            Ok((RabbitmqPublishOutcome::Unroutable, why)) => (Unroutable, why, false),
            Ok((RabbitmqPublishOutcome::Refused, why)) => (Refused, why, true),
            Ok((RabbitmqPublishOutcome::NotConfirmed, why)) => (NotConfirmed, why, true),
            // RabbitMQ closed the channel: no such exchange, or no right.
            Err(e) => (Refused, Some(e.message), false),
        };
        Err(NotThere {
            stop: Stop::new(reason, why.unwrap_or_default()),
            perhaps,
        })
    }
}

// --- The calls ----------------------------------------------------------------------------------

fn no_amqp() -> ToolError {
    ToolError::invalid(
        TOOL,
        "amqp.addresses",
        "this needs AMQP, and the connection has no AMQP address: add one to it",
    )
}

/// The exchange and routing key of a target, checked for what can never be a destination.
fn target_of(target: &RabbitmqMoveTarget) -> Result<(String, String), ToolError> {
    let (exchange, key, field) = match target {
        RabbitmqMoveTarget::Queue { name } => ("", name, "target.name"),
        RabbitmqMoveTarget::Exchange { name, routing_key } => {
            (name.as_str(), routing_key, "target.routingKey")
        }
    };
    if exchange.is_empty() {
        named(key, field)?;
        if is_live(key) {
            return Err(ToolError::invalid(
                TOOL,
                field,
                "a Live view is no destination: the message would vanish with its tab",
            ));
        }
        if key.starts_with(REPLY_TO) {
            return Err(ToolError::invalid(TOOL, field, "not a queue"));
        }
    }
    short("target.name", exchange)?;
    short(field, key)?;
    Ok((exchange.to_owned(), key.clone()))
}

/// Writes what a batch did into its call's audit entry when the call ends, however it does: a call
/// that was cut off is recorded with what was done by then (`under_way` when one more message may
/// have gone). Never a message's content (DOC-36 §8).
struct Record {
    hub: Arc<Hub>,
    ctx: Ctx,
    notes: Vec<Note>,
    tally: watch::Receiver<Tally>,
}

impl Drop for Record {
    fn drop(&mut self) {
        let mut notes = std::mem::take(&mut self.notes);
        let tally = self.tally.borrow().clone();
        list_note(&mut notes, "target", "targets_count", tally.targets);
        notes.push(("count", tally.done.to_string()));
        if tally.under_way {
            notes.push(("under_way", "1".to_owned()));
        }
        self.hub.audit_notes().add(&self.ctx, notes);
    }
}

/// The queue a batch takes from.
struct Source<'a> {
    conn_id: &'a str,
    vhost: &'a str,
    queue: &'a str,
}

impl<'a> From<&'a RabbitmqSelectedInput> for Source<'a> {
    fn from(i: &'a RabbitmqSelectedInput) -> Source<'a> {
        Source {
            conn_id: &i.conn_id,
            vhost: &i.vhost,
            queue: &i.queue,
        }
    }
}

impl<'a> From<&'a RabbitmqAllInput> for Source<'a> {
    fn from(i: &'a RabbitmqAllInput) -> Source<'a> {
        Source {
            conn_id: &i.conn_id,
            vhost: &i.vhost,
            queue: &i.queue,
        }
    }
}

/// `rabbitmq.messages.return` to `destinations`; `get` and `publish` are [`super::messages`].
pub struct RabbitmqMovesApi(pub Arc<Hub>);

impl RabbitmqMovesApi {
    /// Runs a batch, and sends its progress to `sink`.
    async fn batch(
        &self,
        ctx: &Ctx,
        source: Source<'_>,
        pick: Pick,
        work: Work,
        sink: Option<BinarySink>,
    ) -> ToolResult<RabbitmqBatchSummary> {
        let hub = &self.0;
        named(source.queue, "queue")?;
        let (h, _busy) = hub.busy::<RabbitmqConnection>(&ctx.session().id, TOOL, source.conn_id)?;
        let mut notes: Vec<Note> = vec![
            ("vhost", source.vhost.to_owned()),
            ("source", source.queue.to_owned()),
        ];
        if let Work::Move { exchange, key, .. } = &work {
            if exchange.is_empty() {
                if key == source.queue {
                    return Err(ToolError::invalid(
                        TOOL,
                        "target",
                        "the messages are in this queue now",
                    )
                    .into());
                }
                notes.push(("target", key.clone()));
            } else {
                notes.push(("target_exchange", exchange.clone()));
                notes.push(("routing_key", key.clone()));
            }
        }
        let (tally, mut progress) = watch::channel(Tally::default());
        let _record = Record {
            hub: Arc::clone(hub),
            ctx: ctx.clone(),
            notes,
            tally: progress.clone(),
        };

        let amqp = h.value.amqp.as_ref().ok_or_else(no_amqp)?;
        // Its type first: a stream refuses basic.get by closing the whole connection.
        let q = h
            .value
            .http
            .get(&["queues", source.vhost, source.queue], "queue")
            .await?;
        let kind = lists::kind_of(&q);
        if kind == "stream" {
            return Err(ToolError::invalid(
                TOOL,
                "queue",
                "a stream keeps its messages: they cannot be taken out one by one",
            )
            .into());
        }
        let channel = amqp
            .channel(source.vhost, Purpose::Read)
            .await
            .map_err(|mut e| {
                e.message = format!("this needs AMQP: {}", e.message);
                e
            })?;
        let holding = Holding::new(Arc::clone(amqp), channel, source.queue, kind == "quorum")?;
        // This call is over, for any reason.
        let over = CancellationToken::new();
        let _over = over.clone().drop_guard();
        let stopping = hub.finishing().stopping().clone();
        let batch = Batch {
            connection: Arc::clone(&h.value),
            holding,
            vhost: source.vhost.to_owned(),
            queue: source.queue.to_owned(),
            pick,
            work,
            stops: [
                over,
                // A Cancel: the call itself is dropped only a second later.
                ctx.cancellation_token().clone(),
                h.token.clone(),
                stopping.clone(),
            ],
            stopping,
            tally,
        };
        let (tx, mut answer) = oneshot::channel();
        hub.finishing().spawn(async move {
            let _ = tx.send(batch.run().await);
        });

        let gone = |_| ToolError::connection_gone(TOOL);
        if let Some(sink) = &sink {
            // The batch does not wait for the browser: a reader that is slow misses lines.
            loop {
                let line = async {
                    let _ = progress.changed().await;
                    tokio::time::sleep(PROGRESS).await;
                    sink.ready().await
                };
                tokio::select! {
                    biased;
                    done = &mut answer => {
                        let summary = done.map_err(gone)??;
                        return Ok(summary);
                    }
                    ready = line => ready?,
                }
                let (done, total) = {
                    let t = progress.borrow_and_update();
                    (t.done, t.total)
                };
                let line = json!({ "done": done, "total": total });
                sink.send(format!("{line}\n")).await?;
            }
        }
        Ok(answer.await.map_err(gone)??)
    }
}

fn moving(
    target: &RabbitmqMoveTarget,
    options: Option<RabbitmqCopyOptions>,
) -> Result<Work, ToolError> {
    let (exchange, key) = target_of(target)?;
    Ok(Work::Move {
        exchange,
        key,
        options: options.unwrap_or_default(),
    })
}

#[rpc::router(namespace = "rabbitmq.messages")]
impl RabbitmqMovesApi {
    /// Sends selected dead letters back to the queue each came from, which the server finds in the
    /// message's newest `x-death` entry. Refused when that queue could drop the message: `stopped`
    /// says why, and a Move is the other way. The header is trusted as it is: a publisher can write
    /// one too, and its message then goes to the queue it names, if that queue keeps it.
    #[rpc::mutation(name = "return", perm = "rabbitmq.write", risk = Risk::Write, timeout_default = "2m")]
    async fn return_selected(
        &self,
        ctx: Ctx,
        input: RabbitmqSelectedInput,
    ) -> ToolResult<RabbitmqBatchSummary> {
        let pick = Pick::selected(&input)?;
        self.batch(&ctx, (&input).into(), pick, Work::Return, None)
            .await
    }

    /// Sends the dead letters that are ready now back to the queue each came from. The chunks are
    /// lines of JSON, `{ "done": 12, "total": 340 }`, a few a second.
    #[rpc::stream(name = "returnAll", perm = "rabbitmq.write", risk = Risk::Write, timeout_default = "1h", timeout_max = "12h")]
    async fn return_all(
        &self,
        ctx: Ctx,
        input: RabbitmqAllInput,
        sink: BinarySink,
    ) -> ToolResult<RabbitmqBatchSummary> {
        self.batch(&ctx, (&input).into(), Pick::All, Work::Return, Some(sink))
            .await
    }

    /// Moves selected messages to a queue, or to an exchange with a routing key.
    #[rpc::mutation(name = "move", perm = "rabbitmq.destroy", risk = Risk::Destructive, timeout_default = "2m")]
    async fn move_selected(
        &self,
        ctx: Ctx,
        input: RabbitmqMoveInput,
    ) -> ToolResult<RabbitmqBatchSummary> {
        let pick = Pick::selected(&input.selected)?;
        let work = moving(&input.target, input.copies)?;
        self.batch(&ctx, (&input.selected).into(), pick, work, None)
            .await
    }

    /// Moves the messages that are ready now. The chunks are those of `returnAll`.
    #[rpc::stream(name = "moveAll", perm = "rabbitmq.destroy", risk = Risk::Destructive, timeout_default = "1h", timeout_max = "12h")]
    async fn move_all(
        &self,
        ctx: Ctx,
        input: RabbitmqMoveAllInput,
        sink: BinarySink,
    ) -> ToolResult<RabbitmqBatchSummary> {
        let work = moving(&input.target, input.copies)?;
        self.batch(&ctx, (&input.all).into(), Pick::All, work, Some(sink))
            .await
    }

    /// Removes selected messages for good.
    #[rpc::mutation(perm = "rabbitmq.destroy", risk = Risk::Destructive, timeout_default = "2m")]
    async fn discard(
        &self,
        ctx: Ctx,
        input: RabbitmqSelectedInput,
    ) -> ToolResult<RabbitmqBatchSummary> {
        let pick = Pick::selected(&input)?;
        self.batch(&ctx, (&input).into(), pick, Work::Discard, None)
            .await
    }

    /// The queues a Move to this target gives a copy to, from today's bindings: what its dialog
    /// lists and warns of. It takes and sends nothing.
    #[rpc::query(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn destinations(
        &self,
        ctx: Ctx,
        input: RabbitmqDestinationsInput,
    ) -> ToolResult<RabbitmqDestinations> {
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let (exchange, key) = target_of(&input.target)?;
        let mut routes = Routes::new(Arc::clone(&h.value), input.vhost.clone());
        let reach = routes.reach(&exchange, &key, None).await?;
        let all = reach.queues.len();
        let hits: Vec<_> = reach
            .queues
            .into_iter()
            .filter(|(q, _)| !is_live(q))
            .collect();
        let (count, live) = (hits.len(), all - hits.len());
        let mut queues = Vec::new();
        for (queue, hit) in hits.into_iter().take(MAX_DESTINATIONS) {
            let q = h
                .value
                .http
                .get_with(&["queues", &input.vhost, &queue], &NOW, "queue")
                .await;
            let temporary = match q {
                Ok(q) => Some(
                    q["exclusive"] == Value::Bool(true)
                        || q["auto_delete"] == Value::Bool(true)
                        || lists::setting(&q, "expires").is_some(),
                ),
                // The one a person typed.
                Err(e) if e.kind == ToolErrorKind::NotFound && exchange.is_empty() => {
                    return Err(e.into());
                }
                Err(_) => None,
            };
            queues.push(RabbitmqDestination {
                queue,
                certain: hit.certain,
                alternate: hit.alternate,
                temporary,
            });
        }
        let number = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        Ok(RabbitmqDestinations {
            queues,
            count: number(count),
            live: number(live),
            unknown: reach.unknown,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn delivery(body: &str) -> Delivery {
        Delivery::mock(1, "x".into(), "k".into(), false, body.as_bytes().to_vec())
    }

    fn input(messages: Vec<String>, looked: u32) -> RabbitmqSelectedInput {
        serde_json::from_value(json!({ "connId": "c", "vhost": "/", "queue": "q",
            "messages": messages, "looked": looked }))
        .unwrap()
    }

    #[test]
    fn of_messages_that_are_the_same_only_as_many_are_taken_as_were_selected() {
        let (same, other) = (hash(&delivery("a")), hash(&delivery("b")));
        let mut pick = Pick::selected(&input(vec![same.clone(), other.clone()], 5)).unwrap();
        assert!(pick.takes(&delivery("a")));
        assert!(!pick.takes(&delivery("a")), "one was selected");
        assert!(!pick.takes(&delivery("c")));
        assert_eq!(pick.not_found(), [other]);
        let mut pick = Pick::selected(&input(vec![same.clone(), same.clone()], 2)).unwrap();
        assert!(pick.takes(&delivery("a")) && pick.takes(&delivery("a")));
        assert!(!pick.takes(&delivery("a")));
        assert_eq!(pick.not_found(), Vec::<String>::new());
    }

    #[test]
    fn a_selection_is_bounded() {
        let one = hash(&delivery("a"));
        let field = |messages: Vec<String>, looked| {
            let refused = Pick::selected(&input(messages, looked)).err();
            refused.and_then(|e| e.field)
        };
        assert_eq!(field(vec![one.clone()], 1), None);
        assert_eq!(field(vec![one.clone(); 500], 500), None);
        assert_eq!(field(vec![], 1).as_deref(), Some("messages"));
        assert_eq!(field(vec!["x".into()], 1).as_deref(), Some("messages"));
        // Not as the server writes it: it would match nothing.
        let upper = one.to_uppercase();
        assert_eq!(field(vec![upper], 1).as_deref(), Some("messages"));
        assert_eq!(
            field(vec![one.clone(); 501], 501).as_deref(),
            Some("messages")
        );
        assert_eq!(field(vec![one.clone(); 2], 1).as_deref(), Some("looked"));
        assert_eq!(field(vec![one], 501).as_deref(), Some("looked"));
    }

    #[test]
    fn what_is_never_a_destination_is_refused_before_anything_is_taken() {
        let of = |target: Value| target_of(&serde_json::from_value(target).unwrap());
        let queue = |name: &str| of(json!({ "kind": "queue", "name": name }));
        let default = |key: &str| of(json!({ "kind": "exchange", "name": "", "routingKey": key }));
        assert_eq!(queue("q").unwrap(), (String::new(), "q".into()));
        assert_eq!(default("q").unwrap(), (String::new(), "q".into()));
        for name in ["", "mightyconsole.live.7", "amq.rabbitmq.reply-to.g1"] {
            assert!(queue(name).is_err() && default(name).is_err(), "{name}");
        }
        // Of an exchange it is only a key.
        let x = json!({ "kind": "exchange", "name": "x", "routingKey": "mightyconsole.live.7" });
        assert!(of(x).is_ok());
    }

    #[test]
    fn the_expiration_rabbitmq_took_away_is_found() {
        let entry = |expiration: Option<&str>| {
            let mut t = FieldTable::default();
            if let Some(e) = expiration {
                t.insert(
                    "original-expiration".into(),
                    AMQPValue::LongString(e.into()),
                );
            }
            AMQPValue::FieldTable(t)
        };
        let of = |entries: Vec<AMQPValue>| {
            let mut t = FieldTable::default();
            t.insert("x-death".into(), AMQPValue::FieldArray(entries.into()));
            original_expiration(Some(&t)).map(|e| e.as_str().to_owned())
        };
        assert_eq!(
            of(vec![entry(None), entry(Some("5000"))]).as_deref(),
            Some("5000")
        );
        assert_eq!(of(vec![entry(None)]), None);
        assert_eq!(of(vec![entry(Some("soon"))]), None);
        assert_eq!(original_expiration(None), None);
    }
}
