//! Queues, exchanges and bindings (DOC-36 §6.2, §9), read through the HTTP API: lists searched,
//! sorted and paged by RabbitMQ (bindings by this server, RabbitMQ does not page them), and what
//! the signals on a queue's row need. Nothing here takes a message.

use std::cmp::Ordering;
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::client::HttpApi;
use super::{RabbitmqConnection, TOOL};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};

/// Rows per page when the call says nothing (DOC-36 §6.2), and at most (RabbitMQ's own limit).
pub const PAGE_SIZE: u32 = 100;
pub const MAX_PAGE_SIZE: u32 = 500;

/// A queue is near its limit from this share of it on.
const NEAR_LIMIT: f64 = 0.8;

/// How often the ready count has to have risen in a row for "Growing".
const RISES: usize = 6;

/// RabbitMQ's samples for [`RISES`]: one each 5 s, the newest first.
const SAMPLES: [(&str, &str); 2] = [("lengths_age", "30"), ("lengths_incr", "5")];

/// What a row and its signals need of a queue: about 700 bytes, where the whole is over 3 KB.
const QUEUE_COLUMNS: &str = "name,vhost,type,state,messages_ready,messages_unacknowledged,\
    message_stats.publish_details.rate,message_stats.deliver_get_details.rate,\
    message_stats.ack_details.rate,consumers,policy,operator_policy,arguments,\
    effective_policy_definition,message_bytes_ready,members,online,\
    messages_ready_details.samples";

const EXCHANGE_COLUMNS: &str = "name,vhost,type,durable,auto_delete,internal,policy,\
    message_stats.publish_in_details.rate,message_stats.publish_out_details.rate";

/// The name the HTTP API gives the default exchange in a path; its own name is empty.
const DEFAULT_EXCHANGE: &str = "amq.default";

/// How a path names an exchange.
pub fn exchange_segment(name: &str) -> &str {
    if name.is_empty() {
        DEFAULT_EXCHANGE
    } else {
        name
    }
}

/// The page asked for: from 1, and its size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Paging {
    pub page: u32,
    pub size: u32,
}

impl Paging {
    pub fn of(page: Option<u32>, size: Option<u32>) -> Result<Paging, ToolError> {
        let size = size.unwrap_or(PAGE_SIZE);
        if !(1..=MAX_PAGE_SIZE).contains(&size) {
            return Err(ToolError::invalid(TOOL, "size", "from 1 to 500"));
        }
        let page = page.unwrap_or(1);
        if page == 0 {
            return Err(ToolError::invalid(TOOL, "page", "pages count from 1"));
        }
        Ok(Paging { page, size })
    }

    /// The rows of this page, and the page it is: the last one when there are fewer.
    pub fn cut<T>(self, all: Vec<T>) -> (u32, Vec<T>) {
        let pages = u32::try_from(all.len().div_ceil(self.size as usize)).unwrap_or(u32::MAX);
        let page = self.page.min(pages.max(1));
        let skip = (page as usize - 1) * self.size as usize;
        let rows = all.into_iter().skip(skip).take(self.size as usize);
        (page, rows.collect())
    }
}

/// `text` when it says something.
fn given(text: &Option<String>) -> Option<&str> {
    text.as_deref().map(str::trim).filter(|t| !t.is_empty())
}

/// A page of `resource` (`queues`, `exchanges`) in one virtual host or in all. A page past the
/// end is the last one: rows go away between two refreshes.
async fn page_of(
    http: &HttpApi,
    resource: &str,
    vhost: Option<&str>,
    paging: Paging,
    query: &[(&str, &str)],
) -> Result<Value, ToolError> {
    let mut path = vec![resource];
    path.extend(vhost);
    let size = paging.size.to_string();
    let ask = async |page: u32| {
        let page = page.to_string();
        let mut all = vec![("page", page.as_str()), ("page_size", size.as_str())];
        all.extend_from_slice(query);
        http.get_with(&path, &all, "vhost").await
    };
    match ask(paging.page).await {
        Err(e)
            if paging.page > 1
                && e.remote.as_ref().and_then(|r| r.name.as_deref())
                    == Some("page_out_of_range") =>
        {
            let first = ask(1).await?;
            match u32::try_from(first["page_count"].as_u64().unwrap_or(1)) {
                Ok(last) if last > 1 => ask(last).await,
                _ => Ok(first),
            }
        }
        page => page,
    }
}

fn number(v: &Value) -> Option<u32> {
    v.as_u64().and_then(|n| u32::try_from(n).ok())
}

pub fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_owned()
}

/// A name that is there: RabbitMQ writes `null`, an empty text or nothing for none.
fn name(v: &Value) -> Option<String> {
    v.as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

fn object(v: &Value) -> Map<String, Value> {
    v.as_object().cloned().unwrap_or_default()
}

// --- Queues -----------------------------------------------------------------------------------

/// What a row calls out (DOC-36 §6.2). None shows when the server does not collect its figures.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqSignal {
    /// Messages are ready and nobody consumes.
    NoConsumers,
    /// The ready count rose in each of the last 6 samples (30 s).
    Growing,
    /// 80% of the most messages or bytes it may hold.
    NearLimit,
    /// A member of a quorum queue or stream is offline.
    MembersDown,
}

/// A queue in a list. A figure the server does not collect is absent.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqQueueRow {
    pub name: String,
    pub vhost: String,
    /// `classic`, `quorum`, `stream`, or another type's name.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ready: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unacked: Option<u64>,
    /// Messages per second in, delivered (consumed or got) and acknowledged.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub in_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deliver_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ack_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub consumers: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub policy: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub operator_policy: Option<String>,
    pub signals: Vec<RabbitmqSignal>,
}

impl RabbitmqQueueRow {
    pub fn of(q: &Value) -> RabbitmqQueueRow {
        let stats = &q["message_stats"];
        RabbitmqQueueRow {
            name: text(&q["name"]),
            vhost: text(&q["vhost"]),
            kind: kind_of(q),
            state: name(&q["state"]),
            ready: q["messages_ready"].as_u64(),
            unacked: q["messages_unacknowledged"].as_u64(),
            in_rate: stats["publish_details"]["rate"].as_f64(),
            deliver_rate: stats["deliver_get_details"]["rate"].as_f64(),
            ack_rate: stats["ack_details"]["rate"].as_f64(),
            consumers: number(&q["consumers"]),
            policy: name(&q["policy"]),
            operator_policy: name(&q["operator_policy"]),
            signals: signals(q),
        }
    }
}

/// The queue's type: RabbitMQ says it, and its argument does where statistics are off.
pub fn kind_of(q: &Value) -> String {
    name(&q["type"])
        .or_else(|| name(&q["arguments"]["x-queue-type"]))
        .unwrap_or_else(|| "classic".into())
}

/// A setting of the queue: the argument `x-<key>`, else the policy's.
pub fn setting<'a>(q: &'a Value, key: &str) -> Option<&'a Value> {
    let argument = &q["arguments"][format!("x-{key}")];
    [argument, &q["effective_policy_definition"][key]]
        .into_iter()
        .find(|v| !v.is_null())
}

/// A limit both an argument and a policy may set: the lower one holds.
fn limit(q: &Value, key: &str) -> Option<u64> {
    let argument = q["arguments"][format!("x-{key}")].as_u64();
    let policy = q["effective_policy_definition"][key].as_u64();
    argument.into_iter().chain(policy).min()
}

fn signals(q: &Value) -> Vec<RabbitmqSignal> {
    let mut out = Vec::new();
    // A stream keeps what was read: its count only grows, and its limits drop the oldest by design.
    let stream = kind_of(q) == "stream";
    let ready = q["messages_ready"].as_u64();
    if !stream && ready.is_some_and(|n| n > 0) && q["consumers"].as_u64() == Some(0) {
        out.push(RabbitmqSignal::NoConsumers);
    }
    if !stream && growing(&q["messages_ready_details"]["samples"]) {
        out.push(RabbitmqSignal::Growing);
    }
    let near = |used: Option<u64>, key: &str| match (used, limit(q, key)) {
        (Some(used), Some(most)) => used as f64 >= most as f64 * NEAR_LIMIT && used > 0,
        _ => false,
    };
    if !stream
        && (near(ready, "max-length")
            || near(q["message_bytes_ready"].as_u64(), "max-length-bytes"))
    {
        out.push(RabbitmqSignal::NearLimit);
    }
    if !members_down(q).is_empty() {
        out.push(RabbitmqSignal::MembersDown);
    }
    out
}

/// Whether the ready count rose from each of the last samples to the next (the newest first).
fn growing(samples: &Value) -> bool {
    let counts: Vec<i64> = samples
        .as_array()
        .into_iter()
        .flatten()
        .take(RISES + 1)
        .filter_map(|s| s["sample"].as_i64())
        .collect();
    counts.len() == RISES + 1 && counts.windows(2).all(|pair| pair[0] > pair[1])
}

fn names(v: &Value) -> Vec<String> {
    v.as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

/// The members RabbitMQ does not list as online; none when it does not say.
fn members_down(q: &Value) -> Vec<String> {
    if !q["online"].is_array() {
        return Vec::new();
    }
    let online = names(&q["online"]);
    let mut members = names(&q["members"]);
    members.retain(|m| !online.contains(m));
    members
}

/// A column the queue list sorts by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqQueueSort {
    Name,
    Vhost,
    Type,
    State,
    Ready,
    Unacked,
    InRate,
    DeliverRate,
    AckRate,
    Consumers,
    Policy,
}

impl RabbitmqQueueSort {
    fn column(self) -> &'static str {
        match self {
            RabbitmqQueueSort::Name => "name",
            RabbitmqQueueSort::Vhost => "vhost",
            RabbitmqQueueSort::Type => "type",
            RabbitmqQueueSort::State => "state",
            RabbitmqQueueSort::Ready => "messages_ready",
            RabbitmqQueueSort::Unacked => "messages_unacknowledged",
            RabbitmqQueueSort::InRate => "message_stats.publish_details.rate",
            RabbitmqQueueSort::DeliverRate => "message_stats.deliver_get_details.rate",
            RabbitmqQueueSort::AckRate => "message_stats.ack_details.rate",
            RabbitmqQueueSort::Consumers => "consumers",
            RabbitmqQueueSort::Policy => "policy",
        }
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqQueuesInput {
    pub conn_id: String,
    /// One virtual host; all when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub vhost: Option<String>,
    /// From 1; past the end is the last page.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub page: Option<u32>,
    /// Rows per page, 100 when absent, at most 500.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub size: Option<u32>,
    /// A part of the name, in any case.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub search: Option<String>,
    /// By name when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sort: Option<RabbitmqQueueSort>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub descending: Option<bool>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqQueues {
    pub queues: Vec<RabbitmqQueueRow>,
    /// The page these are, which is not the one asked for when that is past the end.
    pub page: u32,
    pub size: u32,
    /// Queues that match the search, and all of them.
    pub matched: u32,
    pub total: u32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqNameInput {
    pub conn_id: String,
    pub vhost: String,
    /// The queue's or the exchange's; empty is the default exchange.
    pub name: String,
}

/// One point of a history.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqSample {
    /// Milliseconds since the epoch.
    pub at: u64,
    pub value: f64,
}

/// The last hour from RabbitMQ's own samples, oldest first; empty where it keeps none.
#[derive(Debug, Clone, Default, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqQueueHistory {
    pub ready: Vec<RabbitmqSample>,
    pub unacked: Vec<RabbitmqSample>,
    /// Messages per second between two samples.
    pub in_rate: Vec<RabbitmqSample>,
    pub deliver_rate: Vec<RabbitmqSample>,
    pub ack_rate: Vec<RabbitmqSample>,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqMember {
    pub node: String,
    pub online: bool,
    pub leader: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqConsumer {
    pub tag: String,
    /// The consumer acknowledges what it gets.
    pub acks: bool,
    pub prefetch: u32,
    pub exclusive: bool,
    /// Of a queue with a single active consumer: whether this is the one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub active: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user: Option<String>,
    /// The connection's name in RabbitMQ (`10.0.0.7:50432 -> 10.0.0.2:5672`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub connection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub channel: Option<String>,
}

/// Where a queue's dead letters go.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDeadLetterTarget {
    /// Empty is the default exchange.
    pub exchange: String,
    /// The message's own key when absent.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub routing_key: Option<String>,
}

/// What taking messages to look at them does to this queue (DOC-36 §6.3): the words beside the
/// button.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqLooking {
    /// How many to take when the person says nothing, and at most.
    pub default_count: u32,
    pub max_count: u32,
    /// The queue has consumers, or may have: they get the messages behind the held ones.
    pub consumers: bool,
    /// Each look counts as a delivery (a quorum queue before RabbitMQ 4.3): a message over
    /// `deliveryLimit` is deleted or dead-lettered.
    pub counts_deliveries: bool,
    /// The deliveries a message may have; absent where there is no such limit.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub delivery_limit: Option<u64>,
    /// The queue holds returned messages back before it delivers them again (from 4.3).
    pub delays_returned: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqQueue {
    #[serde(flatten)]
    #[ts(flatten)]
    pub row: RabbitmqQueueRow,
    pub durable: bool,
    pub auto_delete: bool,
    pub exclusive: bool,
    /// The queue's own arguments, and what its policies set: an argument wins, and of two limits
    /// the lower one.
    #[ts(type = "Record<string, unknown>")]
    pub arguments: Map<String, Value>,
    #[ts(type = "Record<string, unknown>")]
    pub policy_definition: Map<String, Value>,
    /// Bytes of the ready messages' bodies.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ready_bytes: Option<u64>,
    /// The node a classic queue is on, or the leader's.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub node: Option<String>,
    /// Of a quorum queue or stream.
    pub members: Vec<RabbitmqMember>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub dead_letters: Option<RabbitmqDeadLetterTarget>,
    pub consumer_details: Vec<RabbitmqConsumer>,
    pub history: RabbitmqQueueHistory,
    /// Absent for a stream, which is read without taking anything.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub looking: Option<RabbitmqLooking>,
}

/// Messages to take when the person says nothing, and with consumers; at most (DOC-36 §6.3).
pub const TAKE_DEFAULT: u32 = 50;
pub const TAKE_BESIDE_CONSUMERS: u32 = 10;
pub const TAKE_MAX: u32 = 500;

/// RabbitMQ's delivery limit when nothing sets one, since 4.0.
const DEFAULT_DELIVERY_LIMIT: u64 = 20;

/// From this version on, giving a message back with `basic.nack` is no delivery.
const RETURNS_ARE_FREE: (u32, u32) = (4, 3);

/// What a look does to `q` on a server of `version`. What is not known is told as if it were so.
pub fn looking(q: &Value, version: Option<(u32, u32)>) -> Option<RabbitmqLooking> {
    let kind = kind_of(q);
    if kind == "stream" {
        return None;
    }
    let quorum = kind == "quorum";
    let consumers = q["consumers"].as_u64() != Some(0);
    let retry = q["delayed_retry"]
        .as_str()
        .or_else(|| setting(q, "delayed-retry-type").and_then(Value::as_str))
        .unwrap_or_default();
    Some(RabbitmqLooking {
        default_count: if consumers {
            TAKE_BESIDE_CONSUMERS
        } else {
            TAKE_DEFAULT
        },
        max_count: TAKE_MAX,
        consumers,
        counts_deliveries: quorum && version.is_none_or(|v| v < RETURNS_ARE_FREE),
        delivery_limit: if quorum { delivery_limit(q) } else { None },
        // `all (min: 3000ms, max: 3000ms)`; before 4.3 the argument does nothing.
        delays_returned: quorum
            && version.is_none_or(|v| v >= RETURNS_ARE_FREE)
            && (retry.starts_with("all") || retry.starts_with("returned")),
    })
}

/// The limit in force; `None` is no limit. RabbitMQ says it once the queue has figures: a number,
/// or `unlimited`. Before that it follows from the argument and the policy as RabbitMQ works it
/// out (seen on 4.2 and 4.4): the lower one, where a negative one counts only when no other is set.
fn delivery_limit(q: &Value) -> Option<u64> {
    match &q["delivery_limit"] {
        Value::Null => {}
        said => return said.as_u64(),
    }
    let set: Vec<i64> = [
        &q["arguments"]["x-delivery-limit"],
        &q["effective_policy_definition"]["delivery-limit"],
    ]
    .into_iter()
    .filter_map(Value::as_i64)
    .collect();
    if set.is_empty() {
        return Some(DEFAULT_DELIVERY_LIMIT);
    }
    set.into_iter().filter_map(|n| u64::try_from(n).ok()).min()
}

/// Where `q`'s dead letters go, by argument or policy.
pub fn dead_letter_target(q: &Value) -> Option<RabbitmqDeadLetterTarget> {
    let exchange = setting(q, "dead-letter-exchange")?.as_str()?.to_owned();
    Some(RabbitmqDeadLetterTarget {
        exchange,
        routing_key: setting(q, "dead-letter-routing-key")
            .and_then(Value::as_str)
            .map(str::to_owned),
    })
}

/// RabbitMQ's samples (`[{ sample, timestamp }]`, newest first) oldest first.
fn samples(v: &Value) -> Vec<RabbitmqSample> {
    let mut out: Vec<RabbitmqSample> = v["samples"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|s| {
            Some(RabbitmqSample {
                at: s["timestamp"].as_u64()?,
                value: s["sample"].as_f64()?,
            })
        })
        .collect();
    out.reverse();
    out
}

/// A counter's samples as messages per second between each and the one before.
fn rates(v: &Value) -> Vec<RabbitmqSample> {
    samples(v)
        .windows(2)
        .filter(|pair| pair[1].at > pair[0].at)
        .map(|pair| {
            let seconds = (pair[1].at - pair[0].at) as f64 / 1000.0;
            RabbitmqSample {
                at: pair[1].at,
                // A counter that starts again (its node did) is no negative rate.
                value: ((pair[1].value - pair[0].value) / seconds).max(0.0),
            }
        })
        .collect()
}

fn consumers(q: &Value) -> Vec<RabbitmqConsumer> {
    q["consumer_details"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|c| {
            let channel = &c["channel_details"];
            RabbitmqConsumer {
                tag: text(&c["consumer_tag"]),
                acks: c["ack_required"] == Value::Bool(true),
                prefetch: number(&c["prefetch_count"]).unwrap_or(0),
                exclusive: c["exclusive"] == Value::Bool(true),
                active: c["active"].as_bool(),
                user: name(&channel["user"]),
                connection: name(&channel["connection_name"]),
                channel: name(&channel["name"]),
            }
        })
        .collect()
}

fn queue(q: &Value, version: Option<(u32, u32)>) -> RabbitmqQueue {
    let online = names(&q["online"]);
    let leader = name(&q["leader"]);
    let stats = &q["message_stats"];
    RabbitmqQueue {
        row: RabbitmqQueueRow::of(q),
        durable: q["durable"] == Value::Bool(true),
        auto_delete: q["auto_delete"] == Value::Bool(true),
        exclusive: q["exclusive"] == Value::Bool(true),
        arguments: object(&q["arguments"]),
        policy_definition: object(&q["effective_policy_definition"]),
        ready_bytes: q["message_bytes_ready"].as_u64(),
        members: names(&q["members"])
            .into_iter()
            .map(|node| RabbitmqMember {
                online: online.contains(&node),
                leader: leader.as_ref() == Some(&node),
                node,
            })
            .collect(),
        node: leader.or_else(|| name(&q["node"])),
        dead_letters: dead_letter_target(q),
        consumer_details: consumers(q),
        history: RabbitmqQueueHistory {
            ready: samples(&q["messages_ready_details"]),
            unacked: samples(&q["messages_unacknowledged_details"]),
            in_rate: rates(&stats["publish_details"]),
            deliver_rate: rates(&stats["deliver_get_details"]),
            ack_rate: rates(&stats["ack_details"]),
        },
        looking: looking(q, version),
    }
}

/// `rabbitmq.queues.list`, `rabbitmq.queues.get`.
pub struct RabbitmqQueuesApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq.queues")]
impl RabbitmqQueuesApi {
    /// A page of queues, with the signals of each.
    #[rpc::query(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: RabbitmqQueuesInput) -> ToolResult<RabbitmqQueues> {
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let paging = Paging::of(input.page, input.size)?;
        let mut query = vec![
            ("columns", QUEUE_COLUMNS),
            (
                "sort",
                input.sort.unwrap_or(RabbitmqQueueSort::Name).column(),
            ),
            (
                "sort_reverse",
                if input.descending == Some(true) {
                    "true"
                } else {
                    "false"
                },
            ),
        ];
        query.extend(SAMPLES);
        query.extend(given(&input.search).map(|s| ("name", s)));
        let page = page_of(
            &h.value.http,
            "queues",
            input.vhost.as_deref(),
            paging,
            &query,
        )
        .await?;
        let rows = page["items"]
            .as_array()
            .ok_or_else(|| h.value.http.not_rabbitmq("/api/queues"))?;
        Ok(RabbitmqQueues {
            queues: rows.iter().map(RabbitmqQueueRow::of).collect(),
            page: number(&page["page"]).unwrap_or(1),
            size: paging.size,
            matched: number(&page["filtered_count"]).unwrap_or(0),
            total: number(&page["total_count"]).unwrap_or(0),
        })
    }

    /// One queue: its settings, members, consumers, the last hour, and what looking at its
    /// messages would do. It takes none.
    #[rpc::query(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: RabbitmqNameInput) -> ToolResult<RabbitmqQueue> {
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        named(&input.name, "name")?;
        let q = h
            .value
            .http
            .get_with(
                &["queues", &input.vhost, &input.name],
                &[
                    ("lengths_age", "3600"),
                    ("lengths_incr", "60"),
                    ("msg_rates_age", "3600"),
                    ("msg_rates_incr", "60"),
                ],
                "queue",
            )
            .await?;
        Ok(queue(&q, h.value.version))
    }
}

/// A name that must be there: without it the path would be the whole list's.
pub fn named(name: &str, field: &str) -> Result<(), ToolError> {
    if name.is_empty() {
        return Err(ToolError::invalid(TOOL, field, "a name is required"));
    }
    Ok(())
}

// --- Exchanges --------------------------------------------------------------------------------

/// A column the exchange list sorts by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqExchangeSort {
    Name,
    Vhost,
    Type,
    Durable,
    InRate,
    OutRate,
    Policy,
}

impl RabbitmqExchangeSort {
    fn column(self) -> &'static str {
        match self {
            RabbitmqExchangeSort::Name => "name",
            RabbitmqExchangeSort::Vhost => "vhost",
            RabbitmqExchangeSort::Type => "type",
            RabbitmqExchangeSort::Durable => "durable",
            RabbitmqExchangeSort::InRate => "message_stats.publish_in_details.rate",
            RabbitmqExchangeSort::OutRate => "message_stats.publish_out_details.rate",
            RabbitmqExchangeSort::Policy => "policy",
        }
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqExchangesInput {
    pub conn_id: String,
    /// One virtual host; all when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub vhost: Option<String>,
    /// From 1; past the end is the last page.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub page: Option<u32>,
    /// Rows per page, 100 when absent, at most 500.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub size: Option<u32>,
    /// A part of the name, in any case.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub search: Option<String>,
    /// By name when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sort: Option<RabbitmqExchangeSort>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub descending: Option<bool>,
}

/// An exchange in a list.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqExchangeRow {
    /// Empty for the default exchange.
    pub name: String,
    pub vhost: String,
    /// `direct`, `fanout`, `topic`, `headers`, or a plugin's.
    #[serde(rename = "type")]
    pub kind: String,
    pub durable: bool,
    pub auto_delete: bool,
    /// Takes messages from other exchanges only.
    pub internal: bool,
    /// Messages per second in and out; absent when the server has none.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub in_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub out_rate: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub policy: Option<String>,
}

impl RabbitmqExchangeRow {
    fn of(x: &Value) -> RabbitmqExchangeRow {
        let stats = &x["message_stats"];
        RabbitmqExchangeRow {
            name: text(&x["name"]),
            vhost: text(&x["vhost"]),
            kind: text(&x["type"]),
            durable: x["durable"] == Value::Bool(true),
            auto_delete: x["auto_delete"] == Value::Bool(true),
            internal: x["internal"] == Value::Bool(true),
            in_rate: stats["publish_in_details"]["rate"].as_f64(),
            out_rate: stats["publish_out_details"]["rate"].as_f64(),
            policy: name(&x["policy"]),
        }
    }
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqExchanges {
    pub exchanges: Vec<RabbitmqExchangeRow>,
    /// The page these are, which is not the one asked for when that is past the end.
    pub page: u32,
    pub size: u32,
    /// Exchanges that match the search, and all of them.
    pub matched: u32,
    pub total: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqExchange {
    #[serde(flatten)]
    #[ts(flatten)]
    pub row: RabbitmqExchangeRow,
    #[ts(type = "Record<string, unknown>")]
    pub arguments: Map<String, Value>,
}

/// `rabbitmq.exchanges.list`, `rabbitmq.exchanges.get`.
pub struct RabbitmqExchangesApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq.exchanges")]
impl RabbitmqExchangesApi {
    /// A page of exchanges.
    #[rpc::query(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: RabbitmqExchangesInput) -> ToolResult<RabbitmqExchanges> {
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let paging = Paging::of(input.page, input.size)?;
        let mut query = vec![
            ("columns", EXCHANGE_COLUMNS),
            (
                "sort",
                input.sort.unwrap_or(RabbitmqExchangeSort::Name).column(),
            ),
            (
                "sort_reverse",
                if input.descending == Some(true) {
                    "true"
                } else {
                    "false"
                },
            ),
        ];
        query.extend(given(&input.search).map(|s| ("name", s)));
        let page = page_of(
            &h.value.http,
            "exchanges",
            input.vhost.as_deref(),
            paging,
            &query,
        )
        .await?;
        let rows = page["items"]
            .as_array()
            .ok_or_else(|| h.value.http.not_rabbitmq("/api/exchanges"))?;
        Ok(RabbitmqExchanges {
            exchanges: rows.iter().map(RabbitmqExchangeRow::of).collect(),
            page: number(&page["page"]).unwrap_or(1),
            size: paging.size,
            matched: number(&page["filtered_count"]).unwrap_or(0),
            total: number(&page["total_count"]).unwrap_or(0),
        })
    }

    /// One exchange with its arguments.
    #[rpc::query(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: RabbitmqNameInput) -> ToolResult<RabbitmqExchange> {
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let path = ["exchanges", &input.vhost, exchange_segment(&input.name)];
        let x = h.value.http.get(&path, "exchange").await?;
        Ok(RabbitmqExchange {
            row: RabbitmqExchangeRow::of(&x),
            arguments: object(&x["arguments"]),
        })
    }
}

// --- Bindings ---------------------------------------------------------------------------------

/// Whose bindings.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RabbitmqBindingsOf {
    /// Into a queue.
    Queue { name: String },
    /// Out of an exchange.
    From { name: String },
    /// Into an exchange, from other exchanges.
    To { name: String },
}

/// A column the binding list sorts by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqBindingSort {
    Source,
    Destination,
    RoutingKey,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqBindingsInput {
    pub conn_id: String,
    /// One virtual host; all when absent. `of` needs it.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub vhost: Option<String>,
    /// The bindings of one queue or exchange; all when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub of: Option<RabbitmqBindingsOf>,
    /// From 1; past the end is the last page.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub page: Option<u32>,
    /// Rows per page, 100 when absent, at most 500.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub size: Option<u32>,
    /// A part of the source, the destination or the routing key, in any case.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub search: Option<String>,
    /// By source when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sort: Option<RabbitmqBindingSort>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub descending: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqDestinationType {
    Queue,
    Exchange,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqBinding {
    pub vhost: String,
    /// The exchange; empty is the default one, which is bound to every queue by its name.
    pub source: String,
    pub destination: String,
    pub destination_type: RabbitmqDestinationType,
    pub routing_key: String,
    #[ts(type = "Record<string, unknown>")]
    pub arguments: Map<String, Value>,
}

impl RabbitmqBinding {
    pub fn of(b: &Value) -> RabbitmqBinding {
        RabbitmqBinding {
            vhost: text(&b["vhost"]),
            source: text(&b["source"]),
            destination: text(&b["destination"]),
            destination_type: if b["destination_type"] == "exchange" {
                RabbitmqDestinationType::Exchange
            } else {
                RabbitmqDestinationType::Queue
            },
            routing_key: text(&b["routing_key"]),
            arguments: object(&b["arguments"]),
        }
    }
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqBindings {
    pub bindings: Vec<RabbitmqBinding>,
    /// The page these are, which is not the one asked for when that is past the end.
    pub page: u32,
    pub size: u32,
    /// Bindings that match the search, and all of them.
    pub matched: u32,
    pub total: u32,
}

/// The order of two texts for a person: without regard to case, then exactly.
pub fn by_name(a: &str, b: &str) -> Ordering {
    a.to_lowercase()
        .cmp(&b.to_lowercase())
        .then_with(|| a.cmp(b))
}

fn count(n: usize) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn bindings_page(
    all: Vec<RabbitmqBinding>,
    input: &RabbitmqBindingsInput,
    paging: Paging,
) -> RabbitmqBindings {
    let total = all.len();
    let mut rows = all;
    if let Some(search) = given(&input.search) {
        let search = search.to_lowercase();
        rows.retain(|b| {
            [&b.source, &b.destination, &b.routing_key]
                .iter()
                .any(|t| t.to_lowercase().contains(&search))
        });
    }
    let key = |b: &RabbitmqBinding| -> [String; 4] {
        let (s, d, r) = (
            b.source.clone(),
            b.destination.clone(),
            b.routing_key.clone(),
        );
        let v = b.vhost.clone();
        match input.sort.unwrap_or(RabbitmqBindingSort::Source) {
            RabbitmqBindingSort::Source => [s, d, r, v],
            RabbitmqBindingSort::Destination => [d, s, r, v],
            RabbitmqBindingSort::RoutingKey => [r, s, d, v],
        }
    };
    rows.sort_by_cached_key(|b| key(b).map(|t| (t.to_lowercase(), t)));
    if input.descending == Some(true) {
        rows.reverse();
    }
    let matched = rows.len();
    let (page, bindings) = paging.cut(rows);
    RabbitmqBindings {
        bindings,
        page,
        size: paging.size,
        matched: count(matched),
        total: count(total),
    }
}

/// `rabbitmq.bindings.list`.
pub struct RabbitmqBindingsApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq.bindings")]
impl RabbitmqBindingsApi {
    /// A page of bindings: of one queue or exchange, of a virtual host, or all.
    #[rpc::query(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: RabbitmqBindingsInput) -> ToolResult<RabbitmqBindings> {
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let paging = Paging::of(input.page, input.size)?;
        let vhost = input.vhost.as_deref();
        let (path, resource) = match &input.of {
            None => {
                let mut path = vec!["bindings"];
                path.extend(vhost);
                (path, "vhost")
            }
            Some(of) => {
                let vhost = vhost.ok_or_else(|| {
                    ToolError::invalid(TOOL, "vhost", "a queue or exchange is in a virtual host")
                })?;
                match of {
                    RabbitmqBindingsOf::Queue { name } => {
                        named(name, "of.name")?;
                        (vec!["queues", vhost, name, "bindings"], "queue")
                    }
                    RabbitmqBindingsOf::From { name } => (
                        vec![
                            "exchanges",
                            vhost,
                            exchange_segment(name),
                            "bindings",
                            "source",
                        ],
                        "exchange",
                    ),
                    RabbitmqBindingsOf::To { name } => (
                        vec![
                            "exchanges",
                            vhost,
                            exchange_segment(name),
                            "bindings",
                            "destination",
                        ],
                        "exchange",
                    ),
                }
            }
        };
        let all = h.value.http.get(&path, resource).await?;
        let all = all
            .as_array()
            .ok_or_else(|| h.value.http.not_rabbitmq("/api/bindings"))?;
        let all = all.iter().map(RabbitmqBinding::of).collect();
        Ok(bindings_page(all, &input, paging))
    }
}

/// Every item of `path`, with `QUEUE_COLUMNS` and the samples for `queues`.
pub async fn all_queues(http: &HttpApi, vhost: Option<&str>) -> Result<Vec<Value>, ToolError> {
    let mut query = vec![("columns", QUEUE_COLUMNS)];
    query.extend(SAMPLES);
    let mut path = vec!["queues"];
    path.extend(vhost);
    match http.get_with(&path, &query, "vhost").await? {
        Value::Array(all) => Ok(all),
        _ => Err(ToolError::new(
            ToolErrorKind::Remote,
            TOOL,
            "RabbitMQ's HTTP API did not answer with a list of queues",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn samples_of(counts: &[u64]) -> Value {
        // Newest first, as RabbitMQ sends them.
        let list: Vec<Value> = counts
            .iter()
            .rev()
            .enumerate()
            .map(|(i, n)| json!({ "sample": n, "timestamp": 1_000_000 - i * 5000 }))
            .collect();
        json!({ "samples": list })
    }

    #[test]
    fn signals_follow_the_fixed_rules() {
        use RabbitmqSignal::*;
        for (q, expected) in [
            (
                json!({ "messages_ready": 1, "consumers": 0 }),
                vec![NoConsumers],
            ),
            (json!({ "messages_ready": 0, "consumers": 0 }), vec![]),
            (json!({ "messages_ready": 1, "consumers": 1 }), vec![]),
            // Without figures there is no signal.
            (json!({ "arguments": { "x-max-length": 10 } }), vec![]),
            (
                json!({ "messages_ready_details": samples_of(&[1, 2, 3, 4, 5, 6, 7]) }),
                vec![Growing],
            ),
            (
                json!({ "messages_ready_details": samples_of(&[1, 2, 3, 3, 5, 6, 7]) }),
                vec![],
            ),
            (
                json!({ "messages_ready_details": samples_of(&[2, 3, 4, 5, 6, 7]) }),
                vec![],
            ),
            (
                json!({ "messages_ready": 80, "arguments": { "x-max-length": 100 } }),
                vec![NearLimit],
            ),
            (
                json!({ "messages_ready": 79, "arguments": { "x-max-length": 100 } }),
                vec![],
            ),
            // The lower of argument and policy.
            (
                json!({ "messages_ready": 8, "arguments": { "x-max-length": 100 },
                        "effective_policy_definition": { "max-length": 10 } }),
                vec![NearLimit],
            ),
            (
                json!({ "message_bytes_ready": 900,
                        "effective_policy_definition": { "max-length-bytes": 1000 } }),
                vec![NearLimit],
            ),
            (
                json!({ "type": "quorum", "members": ["a", "b"], "online": ["b"] }),
                vec![MembersDown],
            ),
            (json!({ "type": "quorum", "members": ["a", "b"] }), vec![]),
            // A stream only grows, and is read by offset.
            (
                json!({ "type": "stream", "messages_ready": 90, "consumers": 0,
                        "arguments": { "x-max-length-bytes": 1 }, "message_bytes_ready": 9,
                        "messages_ready_details": samples_of(&[1, 2, 3, 4, 5, 6, 7]) }),
                vec![],
            ),
        ] {
            assert_eq!(signals(&q), expected, "{q}");
        }
    }

    #[test]
    fn looking_says_what_it_does_to_this_queue_on_this_version() {
        let look = |q: Value, version: (u32, u32)| looking(&q, Some(version)).unwrap();
        let quorum = json!({ "type": "quorum", "consumers": 0, "delivery_limit": 20 });
        let old = look(quorum.clone(), (4, 2));
        assert!(old.counts_deliveries && !old.delays_returned && !old.consumers);
        assert_eq!((old.default_count, old.max_count), (50, 500));
        assert_eq!(old.delivery_limit, Some(20));
        assert!(!look(quorum.clone(), (4, 3)).counts_deliveries);
        // An unknown version is told as the one that counts.
        assert!(looking(&quorum, None).unwrap().counts_deliveries);
        let classic = look(json!({ "type": "classic", "consumers": 2 }), (4, 2));
        assert!(!classic.counts_deliveries && classic.consumers);
        assert_eq!((classic.default_count, classic.delivery_limit), (10, None));
        // Consumers that are not counted may be there.
        assert_eq!(look(json!({}), (4, 4)).default_count, 10);
        assert_eq!(looking(&json!({ "type": "stream" }), Some((4, 4))), None);
        for (retry, delays) in [
            ("all (min: 3000ms, max: 3000ms)", true),
            ("returned (min: 1ms, max: 2ms)", true),
            ("failed (min: 1ms, max: 2ms)", false),
            ("disabled", false),
        ] {
            let q = json!({ "type": "quorum", "consumers": 0, "delayed_retry": retry });
            assert_eq!(look(q.clone(), (4, 4)).delays_returned, delays, "{retry}");
            assert!(!look(q, (4, 2)).delays_returned);
        }
        let by_argument = json!({ "type": "quorum", "consumers": 0,
            "arguments": { "x-delayed-retry-type": "all" } });
        assert!(look(by_argument, (4, 4)).delays_returned);
    }

    #[test]
    fn the_delivery_limit_is_worked_out_until_rabbitmq_says_it() {
        for (q, limit) in [
            (json!({ "delivery_limit": 7 }), Some(7)),
            (json!({}), Some(20)),
            (json!({ "arguments": { "x-delivery-limit": 5 } }), Some(5)),
            (
                json!({ "arguments": { "x-delivery-limit": 5 },
                        "effective_policy_definition": { "delivery-limit": 3 } }),
                Some(3),
            ),
            (json!({ "arguments": { "x-delivery-limit": -1 } }), None),
            (
                json!({ "arguments": { "x-delivery-limit": 5 },
                        "effective_policy_definition": { "delivery-limit": -1 } }),
                Some(5),
            ),
            (
                json!({ "arguments": { "x-delivery-limit": -1 },
                        "effective_policy_definition": { "delivery-limit": 5 } }),
                Some(5),
            ),
            (
                json!({ "arguments": { "x-delivery-limit": -1 }, "delivery_limit": "unlimited" }),
                None,
            ),
        ] {
            assert_eq!(delivery_limit(&q), limit, "{q}");
        }
    }

    #[test]
    fn a_page_past_the_end_is_the_last_one() {
        let page = |page, size| Paging::of(Some(page), Some(size)).unwrap();
        assert_eq!(page(1, 2).cut(vec![1, 2, 3]), (1, vec![1, 2]));
        assert_eq!(page(9, 2).cut(vec![1, 2, 3]), (2, vec![3]));
        assert_eq!(page(9, 2).cut(Vec::<u8>::new()), (1, vec![]));
        assert_eq!(Paging::of(None, None).unwrap(), page(1, 100));
        for (page, size) in [(Some(0), None), (None, Some(0)), (None, Some(501))] {
            assert_eq!(
                Paging::of(page, size).unwrap_err().kind,
                ToolErrorKind::Invalid
            );
        }
    }

    #[test]
    fn bindings_are_searched_sorted_and_paged_here() {
        let binding = |source: &str, destination: &str, key: &str| {
            RabbitmqBinding::of(&json!({ "source": source, "destination": destination,
                "destination_type": "queue", "routing_key": key, "vhost": "/", "arguments": {} }))
        };
        let all = vec![
            binding("orders", "b", "eu"),
            binding("Orders", "a", "us"),
            binding("", "orders.new", "orders.new"),
            binding("other", "c", "x"),
        ];
        let ask = |input: Value| {
            let mut input = input;
            input["connId"] = json!("c");
            let input: RabbitmqBindingsInput = serde_json::from_value(input).unwrap();
            let paging = Paging::of(input.page, input.size).unwrap();
            let page = bindings_page(all.clone(), &input, paging);
            let names: Vec<String> = page
                .bindings
                .iter()
                .map(|b| b.destination.clone())
                .collect();
            (names.join(" "), page.page, page.matched, page.total)
        };
        assert_eq!(
            ask(json!({ "search": "ORDERS" })),
            ("orders.new a b".into(), 1, 3, 4)
        );
        assert_eq!(
            ask(json!({ "sort": "routingKey", "descending": true, "size": 3, "page": 1 })),
            ("c a orders.new".into(), 1, 4, 4)
        );
        assert_eq!(ask(json!({ "size": 3, "page": 7 })).1, 2);
    }

    #[test]
    fn a_counter_becomes_a_rate_and_never_a_negative_one() {
        let v = json!({ "samples": [
            { "sample": 5, "timestamp": 30_000 },
            { "sample": 120, "timestamp": 20_000 },
            { "sample": 20, "timestamp": 10_000 },
        ] });
        let rates: Vec<(u64, f64)> = rates(&v).iter().map(|s| (s.at, s.value)).collect();
        assert_eq!(rates, [(20_000, 10.0), (30_000, 0.0)]);
    }
}
