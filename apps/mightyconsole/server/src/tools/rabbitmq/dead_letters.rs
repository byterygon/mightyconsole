//! The queues that receive dead letters (DOC-36 §6.6), worked out from the dead-letter settings of
//! queues and policies and the bindings of those exchanges, as they are now.
//!
//! A dead letter keeps its routing key unless the queue sets another. Without one, any binding of
//! the exchange may match, so every queue behind it is listed. Two things cannot be known from the
//! settings and are left out: where the *default* exchange takes a message that keeps its key (to
//! the queue of that name, whichever it is), and an alternate exchange's queues.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use message_codecs::schema::routing_key_matches;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::lists::{
    self, Paging, RabbitmqBinding, RabbitmqDestinationType, RabbitmqQueueRow, by_name,
};
use super::{RabbitmqConnection, TOOL};
use crate::core::{Hub, ToolResult};

/// Origins named in a row; `fromCount` counts them all.
const MAX_ORIGINS: usize = 50;

/// A column the dead-letter list sorts by.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqDeadLetterSort {
    Name,
    Vhost,
    Ready,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDeadLettersInput {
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
    /// A part of the queue's name, or of one it gets dead letters from, in any case.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub search: Option<String>,
    /// By name when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sort: Option<RabbitmqDeadLetterSort>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub descending: Option<bool>,
}

/// A queue that receives dead letters.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDeadLetterQueue {
    #[serde(flatten)]
    #[ts(flatten)]
    pub row: RabbitmqQueueRow,
    /// The queues whose dead letters it gets, by name, at most 50.
    pub from: Vec<String>,
    pub from_count: u32,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDeadLetterQueues {
    pub queues: Vec<RabbitmqDeadLetterQueue>,
    /// The page these are, which is not the one asked for when that is past the end.
    pub page: u32,
    pub size: u32,
    /// Queues that match the search, and all that receive dead letters.
    pub matched: u32,
    pub total: u32,
}

/// A queue or an exchange: its virtual host and name.
type Place<'a> = (&'a str, &'a str);

/// The bindings out of each exchange, and each exchange's type.
struct Topology<'a> {
    bindings: HashMap<Place<'a>, Vec<&'a RabbitmqBinding>>,
    types: HashMap<Place<'a>, &'a str>,
}

impl<'a> Topology<'a> {
    /// The queues a message with `key` reaches from `exchange` (`None`: a key nobody knows).
    fn reached(&self, vhost: &'a str, exchange: &'a str, key: Option<&str>) -> BTreeSet<&'a str> {
        let mut queues = BTreeSet::new();
        let mut seen = BTreeSet::from([exchange]);
        let mut open = vec![exchange];
        while let Some(exchange) = open.pop() {
            let kind = self.types.get(&(vhost, exchange)).copied();
            for b in self.bindings.get(&(vhost, exchange)).into_iter().flatten() {
                if !may_match(kind, &b.routing_key, key) {
                    continue;
                }
                match b.destination_type {
                    RabbitmqDestinationType::Queue => {
                        queues.insert(b.destination.as_str());
                    }
                    RabbitmqDestinationType::Exchange => {
                        if seen.insert(&b.destination) {
                            open.push(&b.destination);
                        }
                    }
                }
            }
        }
        queues
    }
}

/// Whether an exchange of type `kind` may take a message with `key` along a binding. Headers and
/// the types of plugins do not go by the key, so they may.
fn may_match(kind: Option<&str>, binding: &str, key: Option<&str>) -> bool {
    match (kind, key) {
        (Some("direct"), Some(key)) => binding == key,
        (Some("topic"), Some(key)) => routing_key_matches(binding, key),
        _ => true,
    }
}

/// The queues that receive dead letters, each with the queues they come from.
fn receivers(
    queues: &[Value],
    exchanges: &[Value],
    bindings: &[RabbitmqBinding],
) -> Vec<RabbitmqDeadLetterQueue> {
    let mut topology = Topology {
        bindings: HashMap::new(),
        types: HashMap::new(),
    };
    for b in bindings {
        topology
            .bindings
            .entry((&b.vhost, &b.source))
            .or_default()
            .push(b);
    }
    for x in exchanges {
        if let (Some(v), Some(n), Some(t)) =
            (x["vhost"].as_str(), x["name"].as_str(), x["type"].as_str())
        {
            topology.types.insert((v, n), t);
        }
    }
    // Queues with the same settings reach the same ones: each is worked out once.
    let mut groups: BTreeMap<(&str, String, Option<String>), Vec<&str>> = BTreeMap::new();
    for q in queues {
        // A stream has no dead letters.
        let target = match lists::kind_of(q).as_str() {
            "stream" => None,
            _ => lists::dead_letter_target(q),
        };
        if let (Some(target), Some(vhost), Some(name)) =
            (target, q["vhost"].as_str(), q["name"].as_str())
        {
            groups
                .entry((vhost, target.exchange, target.routing_key))
                .or_default()
                .push(name);
        }
    }
    let mut from: HashMap<Place<'_>, BTreeSet<&str>> = HashMap::new();
    for ((vhost, exchange, key), origins) in &groups {
        let reached = if exchange.is_empty() {
            // The default exchange: the queue of that name.
            key.iter().map(String::as_str).collect()
        } else {
            topology.reached(vhost, exchange, key.as_deref())
        };
        for queue in reached {
            from.entry((vhost, queue)).or_default().extend(origins);
        }
    }
    queues
        .iter()
        .filter_map(|q| {
            let origins = from.get(&(q["vhost"].as_str()?, q["name"].as_str()?))?;
            Some(RabbitmqDeadLetterQueue {
                row: RabbitmqQueueRow::of(q),
                from: origins.iter().map(|n| (*n).to_owned()).collect(),
                from_count: u32::try_from(origins.len()).unwrap_or(u32::MAX),
            })
        })
        .collect()
}

fn page(
    all: Vec<RabbitmqDeadLetterQueue>,
    input: &RabbitmqDeadLettersInput,
    paging: Paging,
) -> RabbitmqDeadLetterQueues {
    let total = all.len();
    let mut rows = all;
    if let Some(search) = input.search.as_deref().map(str::trim)
        && !search.is_empty()
    {
        let search = search.to_lowercase();
        rows.retain(|q| {
            std::iter::once(&q.row.name)
                .chain(&q.from)
                .any(|n| n.to_lowercase().contains(&search))
        });
    }
    rows.sort_by(|a, b| {
        let name = || by_name(&a.row.name, &b.row.name).then_with(|| a.row.vhost.cmp(&b.row.vhost));
        match input.sort.unwrap_or(RabbitmqDeadLetterSort::Name) {
            RabbitmqDeadLetterSort::Name => name(),
            RabbitmqDeadLetterSort::Vhost => by_name(&a.row.vhost, &b.row.vhost).then_with(name),
            RabbitmqDeadLetterSort::Ready => a.row.ready.cmp(&b.row.ready).then_with(name),
        }
    });
    if input.descending == Some(true) {
        rows.reverse();
    }
    let matched = rows.len();
    let (page, mut queues) = paging.cut(rows);
    for q in &mut queues {
        q.from.truncate(MAX_ORIGINS);
    }
    RabbitmqDeadLetterQueues {
        queues,
        page,
        size: paging.size,
        matched: u32::try_from(matched).unwrap_or(u32::MAX),
        total: u32::try_from(total).unwrap_or(u32::MAX),
    }
}

/// `rabbitmq.deadLetters.queues`.
pub struct RabbitmqDeadLettersApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq.deadLetters")]
impl RabbitmqDeadLettersApi {
    /// A page of the queues that receive dead letters, from today's settings and bindings. It
    /// takes no message.
    #[rpc::query(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn queues(
        &self,
        ctx: Ctx,
        input: RabbitmqDeadLettersInput,
    ) -> ToolResult<RabbitmqDeadLetterQueues> {
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let paging = Paging::of(input.page, input.size)?;
        let http = &h.value.http;
        let vhost = input.vhost.as_deref();
        let within = |resource: &'static str| {
            let mut path = vec![resource];
            path.extend(vhost);
            path
        };
        let (exchanges, bindings) = (within("exchanges"), within("bindings"));
        let (queues, exchanges, bindings) = tokio::try_join!(
            lists::all_queues(http, vhost),
            http.get_with(&exchanges, &[("columns", "name,vhost,type")], "vhost"),
            http.get(&bindings, "vhost"),
        )?;
        let list =
            |v: &Value, path: &str| v.as_array().cloned().ok_or_else(|| http.not_rabbitmq(path));
        let exchanges = list(&exchanges, "/api/exchanges")?;
        let bindings: Vec<RabbitmqBinding> = list(&bindings, "/api/bindings")?
            .iter()
            .map(RabbitmqBinding::of)
            .collect();
        Ok(page(
            receivers(&queues, &exchanges, &bindings),
            &input,
            paging,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn queue(name: &str, dlx: Option<&str>, key: Option<&str>) -> Value {
        let mut arguments = json!({});
        if let Some(x) = dlx {
            arguments["x-dead-letter-exchange"] = json!(x);
        }
        if let Some(k) = key {
            arguments["x-dead-letter-routing-key"] = json!(k);
        }
        json!({ "name": name, "vhost": "/", "type": "classic", "arguments": arguments,
                "messages_ready": name.len() })
    }

    fn bind(source: &str, to: &str, kind: &str, key: &str) -> RabbitmqBinding {
        RabbitmqBinding::of(&json!({ "vhost": "/", "source": source, "destination": to,
            "destination_type": kind, "routing_key": key }))
    }

    fn found(queues: &[Value], bindings: &[RabbitmqBinding]) -> Vec<(String, String)> {
        let exchanges: Vec<Value> = [
            ("d", "direct"),
            ("f", "fanout"),
            ("t", "topic"),
            ("h", "headers"),
            ("e", "fanout"),
        ]
        .iter()
        .map(|(n, t)| json!({ "vhost": "/", "name": n, "type": t }))
        .collect();
        receivers(queues, &exchanges, bindings)
            .into_iter()
            .map(|r| (r.row.name, r.from.join(",")))
            .collect()
    }

    fn expect(list: &[(&str, &str)]) -> Vec<(String, String)> {
        list.iter()
            .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
            .collect()
    }

    #[test]
    fn dead_letters_are_followed_as_the_exchange_routes_them() {
        let bindings = [
            bind("d", "one", "queue", "k1"),
            bind("d", "two", "queue", "k2"),
            bind("t", "one", "queue", "a.*"),
            bind("t", "two", "queue", "b.#"),
            bind("h", "one", "queue", ""),
            bind("f", "e", "exchange", ""),
            // A circle of exchanges ends.
            bind("e", "f", "exchange", ""),
            bind("e", "two", "queue", ""),
        ];
        for (dlx, key, expected) in [
            ("d", Some("k1"), vec![("one", "src")]),
            ("d", Some("none"), vec![]),
            // The message keeps its own key: either may get it.
            ("d", None, vec![("one", "src"), ("two", "src")]),
            ("t", Some("b.x.y"), vec![("two", "src")]),
            ("h", Some("x"), vec![("one", "src")]),
            ("f", Some("x"), vec![("two", "src")]),
            // The default exchange: the queue of that name.
            ("", Some("two"), vec![("two", "src")]),
            ("", None, vec![]),
            ("gone", Some("x"), vec![]),
        ] {
            let queues = [
                queue("src", Some(dlx), key),
                queue("one", None, None),
                queue("two", None, None),
            ];
            assert_eq!(
                found(&queues, &bindings),
                expect(&expected),
                "{dlx} {key:?}"
            );
        }
    }

    #[test]
    fn a_policy_names_the_exchange_too_and_a_stream_has_no_dead_letters() {
        let bindings = [bind("f", "one", "queue", "")];
        let mut by_policy = queue("p", None, None);
        by_policy["effective_policy_definition"] = json!({ "dead-letter-exchange": "f" });
        let mut stream = queue("s", Some("f"), None);
        stream["type"] = json!("stream");
        let mut elsewhere = queue("q", Some("f"), None);
        elsewhere["vhost"] = json!("other");
        let queues = [
            by_policy,
            stream,
            elsewhere,
            queue("a", Some("f"), None),
            queue("one", None, None),
        ];
        assert_eq!(found(&queues, &bindings), expect(&[("one", "a,p")]));
    }

    #[test]
    fn the_list_is_searched_by_origin_too_and_sorted() {
        let bindings = [
            bind("d", "short", "queue", "k1"),
            bind("d", "a.longer.one", "queue", "k2"),
        ];
        let queues = [
            queue("billing", Some("d"), Some("k1")),
            queue("orders", Some("d"), Some("k2")),
            queue("short", None, None),
            queue("a.longer.one", None, None),
        ];
        let exchanges = [json!({ "vhost": "/", "name": "d", "type": "direct" })];
        let all = receivers(&queues, &exchanges, &bindings);
        let ask = |mut input: Value| {
            input["connId"] = json!("c");
            let input = serde_json::from_value(input).unwrap();
            let out = page(all.clone(), &input, Paging::of(None, None).unwrap());
            let names: Vec<String> = out.queues.into_iter().map(|q| q.row.name).collect();
            (names.join(" "), out.matched, out.total)
        };
        assert_eq!(ask(json!({})), ("a.longer.one short".into(), 2, 2));
        assert_eq!(
            ask(json!({ "sort": "ready" })),
            ("short a.longer.one".into(), 2, 2)
        );
        assert_eq!(ask(json!({ "search": "BILL" })), ("short".into(), 1, 2));
    }
}
