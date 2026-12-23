//! Where RabbitMQ would take a message, and whether a queue keeps what it is given (DOC-36 §6.7):
//! what decides a Return, and what a Move checks. Read through the HTTP API, as it is now.
//!
//! Everything here errs on one side. What cannot be read, or not be told from the settings, is
//! never taken for "it is safe": a route that depends on a message's headers or on a plugin's
//! exchange is only *possible*, and a setting that is not there to read is an obstacle.
//!
//! What was read of a queue, and for a Move of the bindings, is used for up to `MESSAGES`
//! messages or `AGE`: a change within that time is seen late.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use lapin::types::{AMQPValue, FieldTable};
use message_codecs::schema::routing_key_matches;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};
use tokio::time::Instant;
use ts_rs::TS;

use super::RabbitmqConnection;
use super::client::HttpApi;
use super::lists::{RabbitmqBinding, RabbitmqDestinationType, exchange_segment, kind_of};
use crate::core::{ToolError, ToolErrorKind};

/// What was read is asked again after this many messages (DOC-36 §6.7), or after this long.
const MESSAGES: usize = 100;
const AGE: Duration = Duration::from_secs(10);

/// Time to read what one message needs: it is held meanwhile.
const READ: Duration = Duration::from_secs(5);

/// A queue as it is set up now. With its figures RabbitMQ sends what was gathered with them, where
/// a policy shows only seconds later.
pub const NOW: [(&str, &str); 1] = [("disable_stats", "true")];

/// Exchanges followed from one.
const MAX_EXCHANGES: usize = 200;

/// The queues of Live views (DOC-36 §6.5): they vanish with their tab.
pub const LIVE: &str = "mightyconsole.live.";

pub fn is_live(queue: &str) -> bool {
    queue.starts_with(LIVE)
}

/// Why a batch stopped at a message, which went back to its queue.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqStopReason {
    /// RabbitMQ did not take the copy.
    Refused,
    /// The copy reached no queue.
    Unroutable,
    /// No answer in time, or the connection broke: the copy may be there too.
    NotConfirmed,
    /// Move: only Live views would get the copy.
    OnlyLive,
    /// Move: the message would only come back to the queue it is in.
    OnlySource,
    /// Move: a Live view may be the only one to get the copy.
    RouteUnknown,
    /// Return: the message has no `x-death`, so it is no dead letter. One that has it need not be a
    /// dead letter: RabbitMQ takes the header from any publisher, and nothing tells the two apart.
    NotDeadLetter,
    /// Return: the queue the message came from no longer exists.
    QueueGone,
    /// Return: the message came from the queue it is in now.
    SameQueue,
    /// Return: the queue it came from is exclusive.
    Exclusive,
    /// Return: the queue it came from deletes itself.
    AutoDelete,
    /// Return: the queue it came from does not outlive a restart.
    NotDurable,
    /// Return: a queue of that name is there, but a stream or a plugin's type.
    QueueType,
    /// Return: the queue it came from has a message TTL.
    MessageTtl,
    /// Return: the queue it came from expires when unused.
    Expires,
    /// Return: the queue it came from has a length limit that drops messages.
    LengthLimit,
    /// Return: what is needed to decide could not be read.
    Unreadable,
}

/// A refusal, for a person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Stop {
    pub reason: RabbitmqStopReason,
    pub message: String,
}

impl Stop {
    pub fn new(reason: RabbitmqStopReason, message: impl Into<String>) -> Stop {
        Stop {
            reason,
            message: message.into(),
        }
    }
}

/// How sure a route is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Match {
    No,
    Maybe,
    Yes,
}

/// An exchange as routing needs it.
#[derive(Debug, Clone)]
struct Exchange {
    kind: String,
    internal: bool,
    /// `Err`: it may have one, from a policy that could not be read.
    alternate: Result<Option<String>, ()>,
    bindings: Vec<RabbitmqBinding>,
}

/// How a queue is reached.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hit {
    pub certain: bool,
    /// Only through an alternate exchange.
    pub alternate: bool,
}

/// The queues a message reaches.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reach {
    pub queues: BTreeMap<String, Hit>,
    /// There may be others.
    pub unknown: bool,
    /// The exchange takes messages from other exchanges only.
    pub internal: bool,
    /// An exchange on the way decides by more than the routing key: by headers, or by a plugin's
    /// own rules.
    pub by_more: bool,
    /// One of them is of a plugin's type, or could not be read.
    pub plugin: bool,
}

impl Reach {
    /// Whether the message reaches `queue`, surely, and nothing else.
    fn only(&self, queue: &str) -> bool {
        let sure = Hit {
            certain: true,
            alternate: false,
        };
        !self.unknown
            && !self.internal
            && !self.by_more
            && self.queues.len() == 1
            && self.queues.get(queue) == Some(&sure)
    }
}

/// Whether a Move from `source` may publish to what `reach` says.
pub fn may_move(reach: &Reach, source: &str) -> Result<(), Stop> {
    use RabbitmqStopReason::{OnlyLive, OnlySource, RouteUnknown};
    let others: Vec<(&String, &Hit)> = reach.queues.iter().filter(|(q, _)| !is_live(q)).collect();
    let live = reach.queues.len() - others.len();
    if !reach.unknown && !others.is_empty() && others.iter().all(|(q, _)| *q == source) {
        return Err(Stop::new(
            OnlySource,
            format!(
                "only {source} is bound for this exchange and routing key, and the message is there now"
            ),
        ));
    }
    if others.iter().any(|(_, hit)| hit.certain) || (live == 0 && !reach.unknown) {
        return Ok(());
    }
    if !reach.unknown && others.is_empty() {
        return Err(Stop::new(
            OnlyLive,
            "only a Live view is bound for this exchange and routing key: the message would vanish \
             with its tab",
        ));
    }
    Err(Stop::new(
        RouteUnknown,
        "it cannot be told whether another queue than a Live view gets the message",
    ))
}

/// The exchange an entry of `x-death` names: the queue the message left last, and how it got there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Origin {
    pub queue: String,
    exchange: String,
    key: Option<String>,
}

impl Origin {
    /// Whether the message's routing key was the queue's name already.
    pub fn was_through_default(&self) -> bool {
        self.exchange.is_empty() && self.key.as_ref() == Some(&self.queue)
    }
}

fn text(value: Option<&AMQPValue>) -> Option<String> {
    match value? {
        AMQPValue::LongString(s) => std::str::from_utf8(s.as_bytes()).ok().map(str::to_owned),
        _ => None,
    }
}

/// The newest entry of `x-death`: RabbitMQ writes them newest first.
pub fn newest_death(headers: Option<&FieldTable>) -> Option<&FieldTable> {
    match headers?.inner().get("x-death")? {
        AMQPValue::FieldArray(deaths) => match deaths.as_slice().first()? {
            AMQPValue::FieldTable(death) => Some(death),
            _ => None,
        },
        _ => None,
    }
}

/// Where a dead letter came from, by its headers alone.
pub fn origin(headers: Option<&FieldTable>) -> Result<Origin, Stop> {
    let not_dead = || {
        Stop::new(
            RabbitmqStopReason::NotDeadLetter,
            "the message has no x-death header that names a queue, so it is no dead letter",
        )
    };
    let death = newest_death(headers).ok_or_else(not_dead)?;
    let queue = text(death.inner().get("queue"))
        .filter(|q| !q.is_empty())
        .ok_or_else(not_dead)?;
    let last = headers.and_then(|h| h.inner().get("x-last-death-queue"));
    if last.is_some() && text(last).as_ref() != Some(&queue) {
        return Err(Stop::new(
            RabbitmqStopReason::Unreadable,
            "the message's x-death and x-last-death-queue headers name different queues",
        ));
    }
    let key = match death.inner().get("routing-keys") {
        // The first is the message's own; the others came from CC.
        Some(AMQPValue::FieldArray(keys)) => text(keys.as_slice().first()),
        _ => None,
    };
    Ok(Origin {
        queue,
        exchange: text(death.inner().get("exchange")).unwrap_or_default(),
        key,
    })
}

/// The object `v` is; RabbitMQ writes an empty one as an empty list at times.
fn settings(v: &Value) -> Option<Map<String, Value>> {
    match v {
        Value::Object(m) => Some(m.clone()),
        Value::Array(a) if a.is_empty() => Some(Map::new()),
        _ => None,
    }
}

/// Why the queue `q` (the HTTP API's answer) could throw a returned message away; `None` when it
/// keeps it.
pub fn obstacle(q: &Value) -> Option<Stop> {
    use RabbitmqStopReason as Why;
    let name = q["name"].as_str().unwrap_or_default();
    let stop = |reason, what: &str| Some(Stop::new(reason, format!("{name} {what}")));
    let unreadable = |what: &str| {
        Some(Stop::new(
            Why::Unreadable,
            format!("RabbitMQ does not say {what} of {name}"),
        ))
    };
    let (Some(exclusive), Some(auto_delete), Some(durable)) = (
        q["exclusive"].as_bool(),
        q["auto_delete"].as_bool(),
        q["durable"].as_bool(),
    ) else {
        return unreadable("the properties");
    };
    if exclusive {
        return stop(
            Why::Exclusive,
            "is exclusive: it goes with the connection that made it",
        );
    }
    if auto_delete {
        return stop(
            Why::AutoDelete,
            "deletes itself when its last consumer leaves",
        );
    }
    if !durable {
        return stop(
            Why::NotDurable,
            "is not durable: it is gone when RabbitMQ restarts",
        );
    }
    let kind = kind_of(q);
    if !matches!(kind.as_str(), "classic" | "quorum") {
        return stop(
            Why::QueueType,
            &format!("is now a queue of the type {kind}"),
        );
    }
    let Some(arguments) = settings(&q["arguments"]) else {
        return unreadable("the arguments");
    };
    // The policy and the operator policy together.
    let Some(policy) = settings(&q["effective_policy_definition"]) else {
        return unreadable("which policies are in force");
    };
    let both = |key: &str| -> Vec<Value> {
        [arguments.get(&format!("x-{key}")), policy.get(key)]
            .into_iter()
            .flatten()
            .filter(|v| !v.is_null())
            .cloned()
            .collect()
    };
    if !both("message-ttl").is_empty() {
        return stop(
            Why::MessageTtl,
            "has a message TTL: it drops messages that wait too long",
        );
    }
    if !both("expires").is_empty() {
        return stop(Why::Expires, "expires when nobody uses it");
    }
    let limited = !both("max-length").is_empty() || !both("max-length-bytes").is_empty();
    // Every other way drops messages, `reject-publish-dlx` on a quorum queue too, and RabbitMQ
    // drops the oldest when nothing is said.
    let overflow = both("overflow");
    let rejects = !overflow.is_empty() && overflow.iter().all(|v| v == "reject-publish");
    if limited && !rejects {
        return stop(
            Why::LengthLimit,
            "has a length limit that drops messages when it is full",
        );
    }
    None
}

/// The answers of the HTTP API that routing needs, kept for some messages.
pub struct Routes {
    connection: Arc<RabbitmqConnection>,
    vhost: String,
    exchanges: HashMap<String, Option<Exchange>>,
    queues: HashMap<String, Option<Stop>>,
    read: Instant,
    messages: usize,
}

impl Routes {
    pub fn new(connection: Arc<RabbitmqConnection>, vhost: String) -> Routes {
        Routes {
            connection,
            vhost,
            exchanges: HashMap::new(),
            queues: HashMap::new(),
            read: Instant::now(),
            messages: 0,
        }
    }

    /// Called before each message: what was read long ago is forgotten.
    pub fn next_message(&mut self) {
        if self.messages >= MESSAGES || self.read.elapsed() >= AGE {
            self.exchanges.clear();
            self.queues.clear();
            self.read = Instant::now();
            self.messages = 0;
        }
        self.messages += 1;
    }

    fn http(&self) -> &HttpApi {
        &self.connection.http
    }

    /// Whether a dead letter from `origin` that is in `source` now may go back, and through which
    /// exchange and key: the original ones when they reach that queue and no other, by the routing
    /// key alone. The bindings are read for each message, because this route has no confirmation
    /// of a person's. `headers` are the copy's.
    pub async fn back(
        &mut self,
        origin: &Origin,
        source: &str,
        headers: Option<&FieldTable>,
    ) -> Result<(String, String), Stop> {
        if origin.queue == source {
            return Err(Stop::new(
                RabbitmqStopReason::SameQueue,
                format!("the message came from {source}, where it is now"),
            ));
        }
        let read = async {
            if !self.queues.contains_key(&origin.queue) {
                let found = self.keeps(&origin.queue).await;
                self.queues.insert(origin.queue.clone(), found);
            }
            if let Some(Some(stop)) = self.queues.get(&origin.queue) {
                return Err(stop.clone());
            }
            let direct = (String::new(), origin.queue.clone());
            let Some(key) = origin.key.as_ref().filter(|_| !origin.exchange.is_empty()) else {
                return Ok(direct);
            };
            self.exchanges.clear();
            match self.reach(&origin.exchange, key, headers).await {
                Ok(reach) if reach.only(&origin.queue) => {
                    Ok((origin.exchange.clone(), key.clone()))
                }
                // The exchange is gone, cannot be read, or takes the message elsewhere too.
                _ => Ok(direct),
            }
        };
        tokio::time::timeout(READ, read).await.unwrap_or_else(|_| {
            Err(Stop::new(
                RabbitmqStopReason::Unreadable,
                format!(
                    "RabbitMQ's HTTP API did not say in time how {} is set up",
                    origin.queue
                ),
            ))
        })
    }

    async fn keeps(&self, queue: &str) -> Option<Stop> {
        match self
            .http()
            .get_with(&["queues", &self.vhost, queue], &NOW, "queue")
            .await
        {
            Ok(q) if q["name"] == queue => obstacle(&q),
            Ok(_) => Some(Stop::new(
                RabbitmqStopReason::Unreadable,
                self.http().not_rabbitmq("a queue").message,
            )),
            Err(e) if e.kind == ToolErrorKind::NotFound => Some(Stop::new(
                RabbitmqStopReason::QueueGone,
                format!("{queue}, where the message came from, no longer exists"),
            )),
            Err(e) => Some(Stop::new(
                RabbitmqStopReason::Unreadable,
                format!("how {queue} is set up could not be read: {}", e.message),
            )),
        }
    }

    /// Whether a copy with `headers` of a message of `source` may go to `exchange` with `key`. `Ok`
    /// says whether a plugin's exchange has a part in it.
    pub async fn away(
        &mut self,
        (exchange, key): (&str, &str),
        source: &str,
        headers: Option<&FieldTable>,
    ) -> Result<bool, Stop> {
        let unknown = |why: String| Stop::new(RabbitmqStopReason::RouteUnknown, why);
        match tokio::time::timeout(READ, self.reach(exchange, key, headers)).await {
            Ok(Ok(reach)) => may_move(&reach, source).map(|()| reach.plugin),
            // RabbitMQ was asked for this very exchange (a name it would misread is `Invalid`), and
            // it says so itself when the copy is published.
            Ok(Err(e)) if e.kind == ToolErrorKind::NotFound => Ok(false),
            Ok(Err(e)) => Err(unknown(format!(
                "the bindings of {exchange} could not be read: {}",
                e.message
            ))),
            Err(_) => Err(unknown(format!(
                "RabbitMQ's HTTP API did not say in time where {exchange} takes messages"
            ))),
        }
    }

    /// The queues a message with `key` reaches from `exchange`. Without `headers`, what depends on
    /// them is possible. `Err` when `exchange` itself cannot be read.
    pub async fn reach(
        &mut self,
        exchange: &str,
        key: &str,
        headers: Option<&FieldTable>,
    ) -> Result<Reach, ToolError> {
        let mut out = Reach::default();
        if exchange.is_empty() {
            let hit = Hit {
                certain: true,
                alternate: false,
            };
            out.queues.insert(key.to_owned(), hit);
            return Ok(out);
        }
        // Each exchange once for each way it is reached.
        let mut seen: HashSet<(String, bool, bool)> = HashSet::new();
        let mut open = vec![(exchange.to_owned(), true, false)];
        while let Some((name, certain, alternate)) = open.pop() {
            if !seen.insert((name.clone(), certain, alternate)) {
                continue;
            }
            if self.exchanges.len() >= MAX_EXCHANGES && !self.exchanges.contains_key(&name) {
                out.unknown = true;
                continue;
            }
            let first = name == exchange && seen.len() == 1;
            let x = match self.exchange(&name).await {
                Ok(Some(x)) => x,
                // An alternate exchange that is not there takes nothing.
                Ok(None) if !first => continue,
                Ok(None) => {
                    return Err(ToolError::not_found(
                        super::TOOL,
                        "exchange",
                        format!("there is no exchange {name}"),
                    ));
                }
                Err(e) if first => return Err(e),
                Err(_) => {
                    out.unknown = true;
                    out.plugin = true;
                    continue;
                }
            };
            out.by_more |= !matches!(x.kind.as_str(), "direct" | "fanout" | "topic");
            out.plugin |= !matches!(x.kind.as_str(), "direct" | "fanout" | "topic" | "headers");
            out.internal |= first && x.internal;
            let mut best = Match::No;
            for b in &x.bindings {
                let matched = matches(&x.kind, b, key, headers);
                best = best.max(matched);
                if matched == Match::No {
                    continue;
                }
                let certain = certain && matched == Match::Yes;
                match b.destination_type {
                    RabbitmqDestinationType::Exchange => {
                        open.push((b.destination.clone(), certain, alternate));
                    }
                    RabbitmqDestinationType::Queue => {
                        let hit = out
                            .queues
                            .entry(b.destination.clone())
                            .or_insert(Hit { certain, alternate });
                        hit.certain |= certain;
                        hit.alternate &= alternate;
                    }
                }
            }
            // It takes what matched nothing.
            if best != Match::Yes {
                match &x.alternate {
                    Ok(None) => {}
                    Ok(Some(other)) => {
                        open.push((other.clone(), certain && best == Match::No, true));
                    }
                    Err(()) => out.unknown = true,
                }
            }
        }
        Ok(out)
    }

    /// `None`: there is no such exchange.
    async fn exchange(&mut self, name: &str) -> Result<Option<Exchange>, ToolError> {
        if let Some(known) = self.exchanges.get(name) {
            return Ok(known.clone());
        }
        let found = match self.read_exchange(name).await {
            Ok(x) => Some(x),
            Err(e) if e.kind == ToolErrorKind::NotFound => None,
            Err(e) => return Err(e),
        };
        self.exchanges.insert(name.to_owned(), found.clone());
        Ok(found)
    }

    async fn read_exchange(&self, name: &str) -> Result<Exchange, ToolError> {
        let (http, vhost) = (self.http(), self.vhost.as_str());
        let path = ["exchanges", vhost, exchange_segment(name)];
        let from = [path[0], path[1], path[2], "bindings", "source"];
        let (x, bindings) =
            tokio::try_join!(http.get(&path, "exchange"), http.get(&from, "exchange"),)?;
        let (Some(kind), Some(bindings)) = (x["type"].as_str(), bindings.as_array()) else {
            return Err(http.not_rabbitmq("an exchange"));
        };
        // The argument wins over the policy.
        let alternate = match (&x["arguments"]["alternate-exchange"], &x["policy"]) {
            (Value::String(other), _) => Ok(Some(other.clone())),
            (_, Value::String(policy)) if !policy.is_empty() => {
                match http.get(&["policies", vhost, policy], "policy").await {
                    Ok(p) if p["definition"].is_object() => {
                        Ok(p["definition"]["alternate-exchange"]
                            .as_str()
                            .map(str::to_owned))
                    }
                    _ => Err(()),
                }
            }
            _ => Ok(None),
        };
        Ok(Exchange {
            kind: kind.to_owned(),
            internal: x["internal"] != Value::Bool(false),
            alternate,
            bindings: bindings.iter().map(RabbitmqBinding::of).collect(),
        })
    }
}

/// Whether an exchange of type `kind` takes a message along `b`.
fn matches(kind: &str, b: &RabbitmqBinding, key: &str, headers: Option<&FieldTable>) -> Match {
    let sure = |yes| if yes { Match::Yes } else { Match::No };
    match kind {
        "fanout" => Match::Yes,
        "direct" => sure(b.routing_key == key),
        "topic" => sure(routing_key_matches(&b.routing_key, key)),
        "headers" => headers.map_or(Match::Maybe, |h| headers_match(&b.arguments, h)),
        // A plugin's: one of its queues, or later, or by rules of its own.
        _ => Match::Maybe,
    }
}

/// A binding of a headers exchange. The HTTP API does not tell the types of a binding's values, and
/// RabbitMQ compares them too: only texts are sure to be equal.
fn headers_match(arguments: &Map<String, Value>, headers: &FieldTable) -> Match {
    let how = arguments.get("x-match").map_or(Some("all"), Value::as_str);
    let (any, with_x) = match how {
        Some("all") => (false, false),
        Some("all-with-x") => (false, true),
        Some("any") => (true, false),
        Some("any-with-x") => (true, true),
        _ => return Match::Maybe,
    };
    let each = arguments
        .iter()
        .filter(|(name, _)| *name != "x-match" && (with_x || !name.starts_with("x-")))
        .map(
            |(name, wanted)| match (headers.inner().get(name.as_str()), wanted) {
                (None, _) => Match::No,
                // Only that the header is there counts.
                (Some(_), Value::Null) => Match::Yes,
                (Some(AMQPValue::LongString(is)), Value::String(wanted)) => {
                    if is.as_bytes() == wanted.as_bytes() {
                        Match::Yes
                    } else {
                        Match::No
                    }
                }
                _ => Match::Maybe,
            },
        );
    if any {
        // Without anything to match, RabbitMQ's answer is not in its documentation.
        each.max().unwrap_or(Match::Maybe)
    } else {
        each.min().unwrap_or(Match::Yes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lapin::types::FieldArray;
    use serde_json::json;

    fn string(s: &str) -> AMQPValue {
        AMQPValue::LongString(s.into())
    }

    fn table(entries: &[(&str, AMQPValue)]) -> FieldTable {
        let mut t = FieldTable::default();
        for (k, v) in entries {
            t.insert((*k).into(), v.clone());
        }
        t
    }

    fn death(queue: &str, exchange: &str, keys: &[&str]) -> AMQPValue {
        let keys: Vec<AMQPValue> = keys.iter().map(|k| string(k)).collect();
        AMQPValue::FieldTable(table(&[
            ("queue", string(queue)),
            ("exchange", string(exchange)),
            ("routing-keys", AMQPValue::FieldArray(keys.into())),
        ]))
    }

    fn deaths(list: Vec<AMQPValue>) -> AMQPValue {
        AMQPValue::FieldArray(FieldArray::from(list))
    }

    #[test]
    fn a_dead_letter_came_from_the_newest_entry() {
        let list = deaths(vec![death("b", "", &["b"]), death("a", "x", &["k", "cc"])]);
        let h = table(&[
            ("x-death", list.clone()),
            ("x-last-death-queue", string("b")),
        ]);
        assert_eq!(origin(Some(&h)).unwrap().queue, "b");
        let h = table(&[("x-death", deaths(vec![death("a", "x", &["k", "cc"])]))]);
        let from = origin(Some(&h)).unwrap();
        assert_eq!(
            (from.exchange.as_str(), from.key.as_deref()),
            ("x", Some("k"))
        );
        // Headers that contradict each other decide nothing.
        let h = table(&[("x-death", list), ("x-last-death-queue", string("a"))]);
        assert_eq!(
            origin(Some(&h)).unwrap_err().reason,
            RabbitmqStopReason::Unreadable
        );
        for h in [
            None,
            Some(table(&[])),
            Some(table(&[("x-death", string("a"))])),
            Some(table(&[("x-death", deaths(vec![]))])),
            Some(table(&[("x-death", deaths(vec![death("", "", &[])]))])),
        ] {
            let e = origin(h.as_ref()).unwrap_err();
            assert_eq!(e.reason, RabbitmqStopReason::NotDeadLetter);
        }
    }

    #[test]
    fn a_queue_that_may_drop_a_message_is_named_for_it() {
        use RabbitmqStopReason::*;
        let good = json!({ "name": "q", "type": "quorum", "durable": true, "auto_delete": false,
            "exclusive": false, "arguments": {}, "effective_policy_definition": {} });
        let why = |change: Value| {
            let mut q = good.clone();
            for (k, v) in change.as_object().unwrap() {
                q[k] = v.clone();
            }
            obstacle(&q).map(|s| s.reason)
        };
        let argument = |k: &str, v: Value| why(json!({ "arguments": { k: v } }));
        let policy = |k: &str, v: Value| why(json!({ "effective_policy_definition": { k: v } }));
        assert_eq!(why(json!({})), None);
        assert_eq!(why(json!({ "effective_policy_definition": [] })), None);
        for (change, reason) in [
            (json!({ "exclusive": true }), Exclusive),
            (json!({ "auto_delete": true }), AutoDelete),
            (json!({ "durable": false }), NotDurable),
            (json!({ "type": "stream" }), QueueType),
            (json!({ "type": "rabbit_mqtt_qos0_queue" }), QueueType),
            // What is not said is not taken for harmless.
            (json!({ "effective_policy_definition": null }), Unreadable),
            (json!({ "arguments": null }), Unreadable),
            (json!({ "exclusive": null }), Unreadable),
            (json!({ "durable": null }), Unreadable),
        ] {
            assert_eq!(why(change.clone()), Some(reason), "{change}");
        }
        for (key, reason) in [
            ("message-ttl", MessageTtl),
            ("expires", Expires),
            ("max-length", LengthLimit),
            ("max-length-bytes", LengthLimit),
        ] {
            assert_eq!(argument(&format!("x-{key}"), json!(0)), Some(reason));
            assert_eq!(policy(key, json!(9)), Some(reason));
        }
        // A full queue that rejects loses nothing.
        let limit = |overflow: &str| {
            why(json!({ "arguments": { "x-max-length": 5, "x-overflow": overflow } }))
        };
        assert_eq!(limit("reject-publish"), None);
        assert_eq!(limit("reject-publish-dlx"), Some(LengthLimit));
        assert_eq!(limit("drop-head"), Some(LengthLimit));
        let both = json!({ "arguments": { "x-max-length": 5, "x-overflow": "reject-publish" },
            "effective_policy_definition": { "overflow": "drop-head" } });
        assert_eq!(why(both), Some(LengthLimit));
        assert_eq!(argument("x-delivery-limit", json!(5)), None);
    }

    #[test]
    fn a_move_needs_a_queue_that_stays() {
        use RabbitmqStopReason::*;
        let reach = |queues: &[(&str, bool)], unknown| Reach {
            queues: queues
                .iter()
                .map(|(q, certain)| {
                    let hit = Hit {
                        certain: *certain,
                        alternate: false,
                    };
                    ((*q).to_owned(), hit)
                })
                .collect(),
            unknown,
            internal: false,
            by_more: false,
            plugin: false,
        };
        let live = "mightyconsole.live.1";
        let why = |r: Reach| may_move(&r, "source").map_err(|s| s.reason);
        assert_eq!(why(reach(&[("a", true)], false)), Ok(()));
        assert_eq!(why(reach(&[("a", true), (live, true)], true)), Ok(()));
        assert_eq!(why(reach(&[("source", true), ("a", true)], false)), Ok(()));
        // RabbitMQ answers these: the copy is mandatory.
        assert_eq!(why(reach(&[], false)), Ok(()));
        assert_eq!(why(reach(&[("a", false)], false)), Ok(()));
        assert_eq!(why(reach(&[(live, true)], false)), Err(OnlyLive));
        assert_eq!(why(reach(&[(live, false)], false)), Err(OnlyLive));
        assert_eq!(why(reach(&[(live, true)], true)), Err(RouteUnknown));
        assert_eq!(
            why(reach(&[(live, true), ("a", false)], false)),
            Err(RouteUnknown)
        );
        assert_eq!(why(reach(&[], true)), Err(RouteUnknown));
        assert_eq!(why(reach(&[("source", true)], false)), Err(OnlySource));
        assert_eq!(
            why(reach(&[("source", true), (live, true)], false)),
            Err(OnlySource)
        );
    }

    #[test]
    fn headers_are_compared_as_far_as_their_types_are_known() {
        let h = table(&[
            ("a", string("1")),
            ("n", AMQPValue::LongInt(1)),
            ("x-b", string("2")),
        ]);
        for (arguments, expected) in [
            (json!({}), Match::Yes),
            (json!({ "a": "1" }), Match::Yes),
            (json!({ "a": "2" }), Match::No),
            (json!({ "a": null }), Match::Yes),
            (json!({ "a": "1", "c": "1" }), Match::No),
            (json!({ "a": "1", "n": 1 }), Match::Maybe),
            (json!({ "a": "1", "x-b": "3" }), Match::Yes),
            (
                json!({ "x-match": "all-with-x", "a": "1", "x-b": "3" }),
                Match::No,
            ),
            (json!({ "x-match": "any", "a": "1", "c": "1" }), Match::Yes),
            (json!({ "x-match": "any", "a": "2", "n": 1 }), Match::Maybe),
            (json!({ "x-match": "any", "a": "2" }), Match::No),
            (json!({ "x-match": "any" }), Match::Maybe),
            (json!({ "x-match": "some", "a": "1" }), Match::Maybe),
        ] {
            let matched = headers_match(arguments.as_object().unwrap(), &h);
            assert_eq!(matched, expected, "{arguments}");
        }
    }
}
