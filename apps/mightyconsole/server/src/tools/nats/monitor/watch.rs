//! `nats.monitor.watch` and `nats.monitor.control` (DOC-28 §3.1, §3.3, OQ 22, OQ 23).
//!
//! A watch is a `jsonl` stream. Every update is a group of lines between `begin` and `end`,
//! which the UI applies at once:
//!
//! - `{"t":"begin","full":true|false,"header":{…}}` ([`Header`]);
//! - `{"t":"stream",…}` and `{"t":"consumer",…}`: a row ([`StreamRow`], [`ConsumerRow`]).
//!   In a full update the whole row with `series`, its sparkline (`[[ms, value], …]`, at most
//!   60 points: inflow for a stream, pending for a consumer). In a delta only the fields that
//!   changed, with the row's keys (`name`, and `stream` for a consumer); a new `sampledMs`
//!   means a new point for the sparkline (`inflow` or `pending`);
//! - `{"t":"streamRemoved","name"}` and `{"t":"consumerRemoved","stream","name"}` (deltas);
//! - `{"t":"event",…}`: an advisory ([`MonitorEvent`]); a full update repeats the last hour's;
//! - `{"t":"end","version":n}`.
//!
//! A watch sends a delta when the poller published exactly one version since its last update,
//! and a full update otherwise (the first one, after a pause, or after it fell behind), so a
//! slow client never gets a backlog. Lines are packed into chunks of at most 256 KiB.
//!
//! [`Header`]: super::poller::Header
//! [`StreamRow`]: super::poller::StreamRow
//! [`ConsumerRow`]: super::poller::ConsumerRow
//! [`MonitorEvent`]: super::poller::MonitorEvent

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use ambidex::{BinarySink, Code, Ctx, RpcError, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use ts_rs::TS;

use super::poller::{
    DEFAULT_INTERVAL_MS, MAX_INTERVAL_MS, MIN_INTERVAL_MS, Poller, Published, WatchSettings,
};
use crate::core::{Empty, Hub, ToolError, ToolResult};
use crate::tools::nats::client::NatsClient;
use crate::tools::nats::{TOOL, handle};

/// A chunk of lines is at most this large (as the other `jsonl` streams, spec §2.5).
pub const CHUNK_BYTES: usize = 256 * 1024;

/// Streams a watch may expand or pin.
pub const MAX_NAMED: usize = 2_000;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MonitorWatchInput {
    pub conn_id: String,
    /// The stream's id, which `nats.monitor.control` names it by.
    pub stream_id: String,
    /// 5,000 to 60,000 ms; 10,000 when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub interval_ms: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub paused: Option<bool>,
    /// Streams expanded in the view: their consumers are asked for every tick.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub expanded: Option<Vec<String>>,
    /// Pinned streams: the same.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub pinned: Option<Vec<String>>,
}

/// Changes an open watch; absent fields stay as they are.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MonitorControlInput {
    pub conn_id: String,
    pub stream_id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub interval_ms: Option<u64>,
    /// A paused watch keeps the poller and its history but sends nothing; the poller does not
    /// tick while every watch on it is paused (a hidden tab, OQ 22).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub paused: Option<bool>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub expanded: Option<Vec<String>>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub pinned: Option<Vec<String>>,
}

/// The watch ended because the connection was closed or the call cancelled.
fn ended() -> RpcError<ToolError> {
    RpcError::new(Code::Cancelled, "the connection was closed")
}

fn interval(ms: Option<u64>) -> Result<Option<u64>, ToolError> {
    match ms {
        Some(ms) if !(MIN_INTERVAL_MS..=MAX_INTERVAL_MS).contains(&ms) => Err(ToolError::invalid(
            TOOL,
            "intervalMs",
            format!("from {MIN_INTERVAL_MS} to {MAX_INTERVAL_MS} ms"),
        )),
        other => Ok(other),
    }
}

fn names(field: &str, list: Option<Vec<String>>) -> Result<Option<BTreeSet<String>>, ToolError> {
    let Some(list) = list else { return Ok(None) };
    if list.len() > MAX_NAMED {
        return Err(ToolError::invalid(
            TOOL,
            field,
            format!("at most {MAX_NAMED} streams"),
        ));
    }
    if list.iter().any(|n| !super::rules::valid_stream_name(n)) {
        return Err(ToolError::invalid(TOOL, field, "not a stream name"));
    }
    Ok(Some(list.into_iter().collect()))
}

/// The lines of one update.
pub fn lines(
    prev: Option<&Published>,
    cur: &Published,
    series: impl FnOnce() -> (HashMap<String, Value>, HashMap<(String, String), Value>),
) -> Vec<Value> {
    let full = prev.is_none_or(|p| p.header.version + 1 != cur.header.version);
    let mut out = vec![json!({ "t": "begin", "full": full, "header": cur.header })];
    let tagged = |t: &str, mut row: Map<String, Value>| {
        row.insert("t".into(), Value::String(t.into()));
        Value::Object(row)
    };
    match prev.filter(|_| !full) {
        None => {
            let (mut ss, mut cs) = series();
            for (name, row) in &cur.streams {
                let mut row = row.clone();
                row.insert("series".into(), ss.remove(name).unwrap_or(json!([])));
                out.push(tagged("stream", row));
            }
            for (key, row) in &cur.consumers {
                let mut row = row.clone();
                row.insert("series".into(), cs.remove(key).unwrap_or(json!([])));
                out.push(tagged("consumer", row));
            }
            out.extend(cur.events.iter().map(|e| tagged("event", object(&**e))));
        }
        Some(prev) => {
            for (name, row) in &cur.streams {
                if let Some(d) = changed(prev.streams.get(name), row, &["name"]) {
                    out.push(tagged("stream", d));
                }
            }
            for name in prev
                .streams
                .keys()
                .filter(|n| !cur.streams.contains_key(*n))
            {
                out.push(json!({ "t": "streamRemoved", "name": name }));
            }
            for (key, row) in &cur.consumers {
                if let Some(d) = changed(prev.consumers.get(key), row, &["stream", "name"]) {
                    out.push(tagged("consumer", d));
                }
            }
            for (stream, name) in prev
                .consumers
                .keys()
                .filter(|k| !cur.consumers.contains_key(*k))
            {
                out.push(json!({ "t": "consumerRemoved", "stream": stream, "name": name }));
            }
            let after = prev.events.back().map_or(0, |e| e.seq);
            out.extend(
                cur.events
                    .iter()
                    .filter(|e| e.seq > after)
                    .map(|e| tagged("event", object(&**e))),
            );
        }
    }
    out.push(json!({ "t": "end", "version": cur.header.version }));
    out
}

fn object<T: Serialize>(v: &T) -> Map<String, Value> {
    match serde_json::to_value(v) {
        Ok(Value::Object(m)) => m,
        _ => Map::new(),
    }
}

/// The fields of `row` that differ from `before` (a field that disappeared is `null`), with
/// the row's keys; the whole row when it is new; `None` when nothing changed.
pub fn changed(
    before: Option<&Map<String, Value>>,
    row: &Map<String, Value>,
    keys: &[&str],
) -> Option<Map<String, Value>> {
    let Some(before) = before else {
        return Some(row.clone());
    };
    let mut d: Map<String, Value> = row
        .iter()
        .filter(|(k, v)| before.get(*k) != Some(*v))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    for k in before.keys().filter(|k| !row.contains_key(*k)) {
        d.insert(k.clone(), Value::Null);
    }
    if d.is_empty() {
        return None;
    }
    for k in keys {
        if let Some(v) = row.get(*k) {
            d.insert((*k).to_owned(), v.clone());
        }
    }
    Some(d)
}

/// Packs lines into chunks of at most `max` bytes (a longer line is a chunk of its own).
pub fn chunks(lines: &[Value], max: usize) -> Vec<Vec<u8>> {
    let mut out = Vec::new();
    let mut chunk = Vec::new();
    for line in lines {
        let mut bytes = serde_json::to_vec(line).unwrap_or_default();
        bytes.push(b'\n');
        if !chunk.is_empty() && chunk.len() + bytes.len() > max {
            out.push(std::mem::take(&mut chunk));
        }
        chunk.extend(bytes);
    }
    if !chunk.is_empty() {
        out.push(chunk);
    }
    out
}

/// Removes a watch from its poller when the watch ends, however it ends.
struct Leave(Arc<Poller>, String);

impl Drop for Leave {
    fn drop(&mut self) {
        self.0.remove_watch(&self.1);
    }
}

pub struct NatsMonitorApi(pub Arc<Hub>);

#[rpc::router(namespace = "nats.monitor")]
impl NatsMonitorApi {
    /// Every stream and consumer of the connection with their health, rates and advisories,
    /// live (DOC-28 §3.1), as `jsonl` updates; see the module docs for the lines.
    #[rpc::stream(perm = "nats.read", risk = Risk::Read, timeout_max = "12h")]
    async fn watch(
        &self,
        ctx: Ctx,
        input: MonitorWatchInput,
        sink: BinarySink,
    ) -> ToolResult<Empty> {
        let session = ctx.session().id.clone();
        let settings = WatchSettings {
            paused: input.paused.unwrap_or(false),
            interval_ms: interval(input.interval_ms)?.unwrap_or(DEFAULT_INTERVAL_MS),
            expanded: names("expanded", input.expanded)?.unwrap_or_default(),
            pinned: names("pinned", input.pinned)?.unwrap_or_default(),
        };
        let claim = self.0.claim_stream(&session, TOOL, &input.stream_id)?;
        let (h, _busy) = self.0.busy::<NatsClient>(&session, TOOL, &input.conn_id)?;
        let poller = Poller::get_or_start(&h.value, &h.token);
        let id = claim.stream_id().to_owned();
        poller.set_watch(&id, settings);
        let _leave = Leave(Arc::clone(&poller), id.clone());
        let mut rx = poller.subscribe();
        let wake = Arc::clone(&poller.wake);
        let max = CHUNK_BYTES.min(sink.max_chunk_bytes());
        let mut last: Option<Arc<Published>> = None;
        // It ends only when the client stops it, or the connection or the session ends.
        loop {
            let notified = wake.notified();
            tokio::pin!(notified);
            notified.as_mut().enable();
            let cur = Arc::clone(&rx.borrow_and_update());
            let fresh = cur.header.version > 0
                && last
                    .as_ref()
                    .is_none_or(|l| l.header.version != cur.header.version);
            if fresh && !poller.paused(&id) {
                let prev = last.as_deref();
                let lines = lines(prev, &cur, || poller.series());
                for chunk in chunks(&lines, max) {
                    tokio::select! {
                        biased;
                        () = h.token.cancelled() => return Err(ended()),
                        () = ctx.cancelled() => return Err(ended()),
                        sent = sink.send(chunk) => sent?,
                    }
                }
                last = Some(cur);
                // A paused watch catches up with a full update.
            } else if fresh {
                last = None;
            }
            tokio::select! {
                biased;
                () = h.token.cancelled() => return Err(ended()),
                () = ctx.cancelled() => return Err(ended()),
                changed = rx.changed() => if changed.is_err() { return Err(ended()) },
                () = &mut notified => {}
            }
        }
    }

    /// Changes an open watch of this session: interval, pause, expanded and pinned streams.
    #[rpc::mutation(perm = "nats.read", risk = Risk::Read)]
    async fn control(&self, ctx: Ctx, input: MonitorControlInput) -> ToolResult<Empty> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let interval_ms = interval(input.interval_ms)?;
        let expanded = names("expanded", input.expanded)?;
        let pinned = names("pinned", input.pinned)?;
        let not_open =
            || ToolError::not_found(TOOL, "stream", "no open Monitor watch with this streamId");
        let poller = h.value.monitor.running().ok_or_else(not_open)?;
        let found = poller.update_watch(&input.stream_id, |w| {
            if let Some(ms) = interval_ms {
                w.interval_ms = ms;
            }
            if let Some(p) = input.paused {
                w.paused = p;
            }
            if let Some(e) = expanded {
                w.expanded = e;
            }
            if let Some(p) = pinned {
                w.pinned = p;
            }
        });
        if !found {
            return Err(not_open().into());
        }
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests {
    use std::collections::{BTreeMap, VecDeque};

    use super::super::poller::{Header, LeftOut, MonitorEvent};
    use super::*;

    fn published(version: u64, rows: &[(&str, u64)], events: &[u64]) -> Published {
        Published {
            header: Header {
                version,
                t_ms: 0,
                good_ms: None,
                source: "jetStream".into(),
                interval_ms: 10_000,
                skipped: 0,
                error: None,
                account: None,
                left_out: LeftOut::default(),
                warnings: 0,
                criticals: 0,
                events_denied: false,
            },
            streams: rows
                .iter()
                .map(|(n, m)| {
                    let row = json!({ "name": n, "messages": m, "inflow": 1.5 });
                    (n.to_string(), row.as_object().unwrap().clone())
                })
                .collect(),
            consumers: BTreeMap::new(),
            events: Arc::new(
                events
                    .iter()
                    .map(|&seq| {
                        Arc::new(MonitorEvent {
                            seq,
                            t_ms: 0,
                            kind: "STREAM.CREATED".into(),
                            stream: None,
                            consumer: None,
                            stream_seq: None,
                            deliveries: None,
                            advisory: None,
                        })
                    })
                    .collect::<VecDeque<_>>(),
            ),
        }
    }

    fn kinds(lines: &[Value]) -> Vec<&str> {
        lines.iter().map(|l| l["t"].as_str().unwrap()).collect()
    }

    #[test]
    fn a_first_update_is_full_with_sparklines() {
        let cur = published(1, &[("A", 1), ("B", 2)], &[1]);
        let series = || {
            let mut s = HashMap::new();
            s.insert("A".to_owned(), json!([[0, 1.0]]));
            (s, HashMap::new())
        };
        let l = lines(None, &cur, series);
        assert_eq!(kinds(&l), ["begin", "stream", "stream", "event", "end"]);
        assert_eq!(l[0]["full"], true);
        assert_eq!(l[1]["series"], json!([[0, 1.0]]));
        assert_eq!(l[2]["series"], json!([]));
        assert_eq!(l[4]["version"], 1);
    }

    #[test]
    fn the_next_one_is_a_delta_of_changed_fields() {
        let prev = published(1, &[("A", 1), ("B", 2)], &[1]);
        let mut cur = published(2, &[("A", 5), ("C", 0)], &[1, 2]);
        cur.streams.get_mut("C").unwrap().remove("inflow");
        let l = lines(Some(&prev), &cur, || unreachable!("no series in a delta"));
        assert_eq!(
            kinds(&l),
            ["begin", "stream", "stream", "streamRemoved", "event", "end"]
        );
        assert_eq!(l[0]["full"], false);
        assert_eq!(l[1], json!({ "t": "stream", "name": "A", "messages": 5 }));
        assert_eq!(l[2]["name"], "C", "a new row comes whole");
        assert_eq!(l[3]["name"], "B");
        assert_eq!(l[4]["seq"], 2, "only new events");
        // A watch that fell behind gets a full update.
        let behind = published(5, &[("A", 5)], &[]);
        assert_eq!(
            lines(Some(&prev), &behind, Default::default)[0]["full"],
            true
        );
    }

    #[test]
    fn a_vanished_field_is_null_and_unchanged_rows_are_left_out() {
        let a = json!({ "name": "A", "inflow": 1.0 });
        let b = json!({ "name": "A" });
        let d = changed(a.as_object(), b.as_object().unwrap(), &["name"]).unwrap();
        assert_eq!(Value::Object(d), json!({ "name": "A", "inflow": null }));
        assert!(changed(a.as_object(), a.as_object().unwrap(), &["name"]).is_none());
    }

    #[test]
    fn lines_are_packed_under_the_chunk_size() {
        let lines: Vec<Value> = (0..100).map(|i| json!({ "t": "x", "i": i })).collect();
        let c = chunks(&lines, 100);
        assert!(c.iter().all(|c| c.len() <= 100));
        let joined: Vec<u8> = c.concat();
        assert_eq!(joined.iter().filter(|b| **b == b'\n').count(), 100);
        assert_eq!(chunks(&[json!({ "big": "x".repeat(300) })], 100).len(), 1);
    }

    #[test]
    fn settings_are_checked() {
        assert!(interval(Some(4_999)).is_err());
        assert_eq!(interval(Some(5_000)).unwrap(), Some(5_000));
        assert!(names("expanded", Some(vec!["a.b".into()])).is_err());
        assert_eq!(
            names("pinned", Some(vec!["ORDERS".into()]))
                .unwrap()
                .unwrap()
                .len(),
            1
        );
    }
}
