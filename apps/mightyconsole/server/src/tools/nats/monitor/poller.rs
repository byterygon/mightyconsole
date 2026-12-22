//! The poller of one connection handle (DOC-28 §3.1, §3.3, §3.6, §3.10).
//!
//! It exists while at least one `nats.monitor.watch` holds it: the handle's client keeps only a
//! [`Weak`] to it, every watch an [`Arc`], and its tick task upgrades the weak for the length of
//! one tick. When the last watch ends the poller drops, its token fires, the tick task and the
//! advisory subscription stop, and the history is gone (§3.4). Only its dead-letter advisories stay
//! on the handle for 10 minutes, so following a link out of the Monitor does not lose them
//! (DOC-28 OQ 29).
//!
//! Each tick asks ACCOUNT.INFO, every STREAM.LIST page and CONSUMER.LIST for the streams whose
//! consumers are needed (expanded or pinned in a watch, not OK at the last pass, or all of them on
//! every sixth tick), four calls at a time, all under one deadline of 80% of the interval. A tick
//! that misses the deadline changes nothing and is counted as skipped ("slow server"). The result
//! is published on a `tokio::sync::watch` channel; each watch sends it at its own pace.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use async_nats::jetstream::{consumer, stream};
use futures_util::StreamExt as _;
use futures_util::future::BoxFuture;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};
use tokio::sync::{Notify, watch};
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use super::history::{ConsumerSample, Ring, StreamSample};
use super::rules::{
    self, Cluster, ConsumerFacts, Drain, Finding, Level, LimitUse, Peer, RulesFrom, Source,
    StreamFacts, Thresholds,
};
use crate::tools::nats::NatsAccountInfo;
use crate::tools::nats::client::NatsClient;
use crate::tools::nats::jetstream::{list_consumers, list_streams};

/// The shortest interval a watch may ask for (§3.2).
pub const MIN_INTERVAL_MS: u64 = 5_000;
pub const DEFAULT_INTERVAL_MS: u64 = 10_000;
pub const MAX_INTERVAL_MS: u64 = 60_000;
/// Every this many ticks, the consumers of every stream are asked for (§3.3).
pub const FULL_PASS_EVERY: u64 = 6;
/// JetStream API calls at once.
pub const CALLS_AT_ONCE: usize = 4;
/// Advisories kept (§3.6), at most one hour.
pub const MAX_EVENTS: usize = 10_000;
/// An advisory larger than this is kept without its JSON.
pub const MAX_ADVISORY_BYTES: usize = 8 * 1024;
/// Points of a sparkline in a full snapshot (DOC-28 OQ 23): one a minute.
pub const SERIES_POINTS: usize = 60;
const HOUR_MS: i64 = 3_600_000;

/// `[nats.monitor]` (§3.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub max_streams: usize,
    pub max_consumers: usize,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits {
            max_streams: 2_000,
            max_consumers: 10_000,
        }
    }
}

static LIMITS: RwLock<Limits> = RwLock::new(Limits {
    max_streams: 2_000,
    max_consumers: 10_000,
});

/// The limits every poller follows from now on (at start).
pub fn set_limits(limits: Limits) {
    *LIMITS
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner) = limits;
}

pub fn limits() -> Limits {
    *LIMITS
        .read()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn ms_of(t: time::OffsetDateTime) -> Option<i64> {
    let ms = (t.unix_timestamp_nanos() / 1_000_000) as i64;
    (ms > 0).then_some(ms)
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

// ---- The handle's side -----------------------------------------------------------------------

/// How long the dead-letter advisories of an ended poller are kept (DOC-28 OQ 29).
const KEEP_LEFT: Duration = Duration::from_secs(10 * 60);

/// The dead-letter advisories ended pollers saw, and when the last of them ended.
#[derive(Default)]
struct Left(Option<(Instant, Vec<Arc<MonitorEvent>>)>);

impl Left {
    fn add(&mut self, events: impl Iterator<Item = Arc<MonitorEvent>>, now: Instant) {
        let mut all = match self.0.take() {
            Some((at, old)) if now.duration_since(at) < KEEP_LEFT => old,
            _ => Vec::new(),
        };
        all.extend(events.filter(|e| is_dead_letter(&e.kind)));
        all.drain(..all.len().saturating_sub(MAX_EVENTS));
        self.0 = Some((now, all));
    }

    fn of(
        &self,
        stream: &str,
        consumer: &str,
        now: Instant,
        now_ms: i64,
    ) -> Vec<Arc<MonitorEvent>> {
        match &self.0 {
            Some((at, events)) if now.duration_since(*at) < KEEP_LEFT => events
                .iter()
                .filter(|e| e.t_ms >= now_ms - HOUR_MS && is_for(e, stream, consumer))
                .cloned()
                .collect(),
            _ => Vec::new(),
        }
    }
}

/// Whether `e` announces a dead letter of this consumer.
fn is_for(e: &MonitorEvent, stream: &str, consumer: &str) -> bool {
    is_dead_letter(&e.kind)
        && e.stream.as_deref() == Some(stream)
        && e.consumer.as_deref() == Some(consumer)
}

/// What a NATS handle keeps for the Monitor: its poller while one runs, and the profile's
/// thresholds (replaced when the profile changes).
pub struct Shared {
    poller: Mutex<Weak<Poller>>,
    left: Mutex<Left>,
    thresholds: RwLock<Arc<Thresholds>>,
}

impl Shared {
    pub fn new(thresholds: Thresholds) -> Shared {
        Shared {
            poller: Mutex::new(Weak::new()),
            left: Mutex::default(),
            thresholds: RwLock::new(Arc::new(thresholds)),
        }
    }

    /// The dead-letter advisories of one consumer that pollers now ended had seen.
    pub fn left_behind(&self, stream: &str, consumer: &str) -> Vec<Arc<MonitorEvent>> {
        lock(&self.left).of(stream, consumer, Instant::now(), now_ms())
    }

    pub fn set_thresholds(&self, thresholds: Thresholds) {
        *self
            .thresholds
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Arc::new(thresholds);
        if let Some(p) = self.running() {
            p.wake.notify_waiters();
        }
    }

    fn thresholds(&self) -> Arc<Thresholds> {
        Arc::clone(
            &self
                .thresholds
                .read()
                .unwrap_or_else(std::sync::PoisonError::into_inner),
        )
    }

    /// The running poller, if any.
    pub fn running(&self) -> Option<Arc<Poller>> {
        lock(&self.poller).upgrade()
    }

    /// The client lost the server: the watches hear it now, not when the next tick fails.
    pub fn disconnected(&self) {
        if let Some(p) = self.running() {
            p.fail(LOST);
        }
    }

    /// The client has the server back: the next tick is now, not an interval after the last one.
    pub fn reconnected(&self) {
        if let Some(p) = self.running() {
            p.tick_now.store(true, Ordering::Relaxed);
            p.wake.notify_waiters();
        }
    }

    /// Takes a server error that refuses the advisory subscription (§3.6); `true` when it was
    /// one, so the connection's status does not report it.
    pub fn server_error(&self, text: &str) -> bool {
        if !refuses_advisories(text) {
            return false;
        }
        match self.running() {
            Some(p) => {
                p.events_denied.store(true, Ordering::Relaxed);
                true
            }
            // Someone else's subscription to the same subject (a Subscribe tab).
            None => false,
        }
    }
}

/// A tick's error while the client has no server.
const LOST: &str = "the connection to the NATS server was lost";

/// The poller's advisory subscription (§3.6).
pub const ADVISORIES: &str = "$JS.EVENT.ADVISORY.>";

/// Whether a server error refuses the poller's own subscription, [`ADVISORIES`].
fn refuses_advisories(text: &str) -> bool {
    text.to_lowercase()
        .contains("permissions violation for subscription")
        && text.contains(&format!("\"{ADVISORIES}\""))
}

// ---- Wire ------------------------------------------------------------------------------------

/// A stream row of the tree grid (§3.2).
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StreamRow {
    pub name: String,
    pub level: Level,
    /// The worst level of its consumers (the dot after the status).
    pub consumers_level: Level,
    /// The rules that fired, worst first.
    pub findings: Vec<Finding>,
    pub rules_from: RulesFrom,
    pub messages: u64,
    pub bytes: u64,
    pub last_seq: u64,
    /// Messages per second since the previous sample; absent right after a (re)start.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub inflow: Option<f64>,
    /// The highest of messages and bytes in use, or max age when it is the only limit; absent
    /// without limits.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub limit: Option<LimitUse>,
    pub discard_new: bool,
    /// Unix milliseconds of the newest message.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_ms: Option<i64>,
    pub replicas: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cluster: Option<Cluster>,
    pub sources: Vec<Source>,
    pub consumer_count: usize,
    /// A KV or Object Store backing stream (`KV_`, `OBJ_`).
    pub backing: bool,
    pub created_ms: i64,
    /// When its numbers were read.
    pub sampled_ms: i64,
}

/// A consumer row (§3.2).
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConsumerRow {
    pub stream: String,
    pub name: String,
    pub level: Level,
    pub findings: Vec<Finding>,
    pub pending: u64,
    pub ack_pending: u64,
    /// `<= 0` is unlimited.
    pub max_ack_pending: i64,
    pub redelivered: u64,
    pub waiting: u64,
    /// Acknowledgements per second since the previous sample.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ack_rate: Option<f64>,
    pub drain: Drain,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_active_ms: Option<i64>,
    pub paused: bool,
    /// Max-deliveries and terminated advisories for it in the last hour.
    pub dead_letters: u64,
    pub created_ms: i64,
    /// When its numbers were read: once a minute for a stream nobody expanded.
    pub sampled_ms: i64,
}

/// A JetStream advisory (§3.6).
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MonitorEvent {
    /// Its order in this poller.
    pub seq: u64,
    /// Unix milliseconds it arrived.
    pub t_ms: i64,
    /// The subject after `$JS.EVENT.ADVISORY.`, up to the names: `CONSUMER.MAX_DELIVERIES`,
    /// `CONSUMER.MSG_TERMINATED`, `CONSUMER.MSG_NAKED`, `STREAM.CREATED`, `STREAM.LEADER_ELECTED`...
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stream: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub consumer: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stream_seq: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deliveries: Option<u64>,
    /// The advisory as the server sent it; absent over 8 KiB.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "unknown")]
    pub advisory: Option<Value>,
}

/// What a tick could not show.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LeftOut {
    /// Streams beyond `max_streams`.
    pub streams: u64,
    /// Consumers beyond `max_consumers`.
    pub consumers: u64,
}

/// The header of a snapshot or delta: the KPI strip and the controls (§3.2).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Header {
    pub version: u64,
    /// Unix milliseconds of the tick.
    pub t_ms: i64,
    /// Unix milliseconds of the last tick that read the streams: `t_ms` while the rows are current,
    /// older while ticks fail (the rows are that tick's), absent before the first such tick.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub good_ms: Option<i64>,
    /// `jetStream`; `jsz` when the system-account source exists (TSK-191).
    pub source: String,
    /// The interval the poller runs at (the shortest among the open watches).
    pub interval_ms: u64,
    /// Ticks skipped because the server was too slow, since the poller started.
    pub skipped: u64,
    /// Why the last tick failed, if it did. With `good_ms` at `t_ms` only the account is missing.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub account: Option<NatsAccountInfo>,
    pub left_out: LeftOut,
    /// Streams and consumers at warning and at critical.
    pub warnings: u64,
    pub criticals: u64,
    /// The account may not subscribe to advisories: the Events view says so.
    pub events_denied: bool,
}

/// One published state; every watch sends it whole or as the change from its previous one.
pub struct Published {
    pub header: Header,
    /// Rows as JSON objects, by stream and by (stream, consumer).
    pub streams: BTreeMap<String, Map<String, Value>>,
    pub consumers: BTreeMap<(String, String), Map<String, Value>>,
    pub events: Arc<VecDeque<Arc<MonitorEvent>>>,
}

fn object<T: Serialize>(row: &T) -> Map<String, Value> {
    match serde_json::to_value(row) {
        Ok(Value::Object(m)) => m,
        _ => Map::new(),
    }
}

// ---- Where the numbers come from -------------------------------------------------------------

/// The account and every stream, as one tick reads them.
pub type StreamsRead = (
    Result<NatsAccountInfo, String>,
    Result<Vec<stream::Info>, String>,
);

/// The consumers of each stream asked for, each with its own answer.
pub type ConsumersRead = Vec<(String, Result<Vec<consumer::Info>, String>)>;

/// A source of the Monitor's numbers (DOC-28 §3.3). The JetStream API is the only one in this
/// version (OQ 1); a JSZ source over a system account (TSK-191) plugs in here.
pub trait Collector: Send + Sync {
    /// The header's `source`: `jetStream`, or `jsz`.
    fn name(&self) -> &'static str;
    /// The account and every stream, in name order.
    fn streams<'a>(&'a self, c: &'a NatsClient) -> BoxFuture<'a, StreamsRead>;
    /// The consumers of `streams`, at most [`CALLS_AT_ONCE`] requests at a time.
    fn consumers<'a>(
        &'a self,
        c: &'a NatsClient,
        streams: Vec<String>,
    ) -> BoxFuture<'a, ConsumersRead>;
}

/// ACCOUNT.INFO, STREAM.LIST and CONSUMER.LIST on the profile's own connection.
pub struct JetStreamApi;

impl Collector for JetStreamApi {
    fn name(&self) -> &'static str {
        "jetStream"
    }

    fn streams<'a>(&'a self, c: &'a NatsClient) -> BoxFuture<'a, StreamsRead> {
        Box::pin(async move {
            let account = c
                .jetstream
                .query_account()
                .await
                .map(NatsAccountInfo::from)
                .map_err(|e| e.to_string());
            let streams = list_streams(c, None).await.map_err(|e| e.message);
            (account, streams)
        })
    }

    fn consumers<'a>(
        &'a self,
        c: &'a NatsClient,
        streams: Vec<String>,
    ) -> BoxFuture<'a, ConsumersRead> {
        Box::pin(
            futures_util::stream::iter(streams)
                .map(move |name| async move {
                    let got = list_consumers(c, &name).await.map_err(|e| e.message);
                    (name, got)
                })
                .buffer_unordered(CALLS_AT_ONCE)
                .collect(),
        )
    }
}

// ---- The poller ------------------------------------------------------------------------------

/// What one watch asks of the poller (DOC-28 OQ 22).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WatchSettings {
    pub paused: bool,
    pub interval_ms: u64,
    pub expanded: BTreeSet<String>,
    pub pinned: BTreeSet<String>,
}

impl Default for WatchSettings {
    fn default() -> WatchSettings {
        WatchSettings {
            paused: false,
            interval_ms: DEFAULT_INTERVAL_MS,
            expanded: BTreeSet::new(),
            pinned: BTreeSet::new(),
        }
    }
}

#[derive(Default)]
struct Kept {
    stream: Option<stream::Info>,
    ring: Ring<StreamSample>,
    sampled_ms: i64,
}

struct KeptConsumer {
    info: consumer::Info,
    ring: Ring<ConsumerSample>,
    sampled_ms: i64,
}

#[derive(Default)]
struct State {
    ticks: u64,
    version: u64,
    skipped: u64,
    good_ms: Option<i64>,
    streams: BTreeMap<String, Kept>,
    consumers: BTreeMap<(String, String), KeptConsumer>,
    /// Streams not OK at the last tick: their consumers are asked for every tick.
    troubled: HashSet<String>,
    account: Option<NatsAccountInfo>,
    left_out: LeftOut,
    error: Option<String>,
    events: VecDeque<Arc<MonitorEvent>>,
    event_seq: u64,
    rows: BTreeMap<String, Map<String, Value>>,
    consumer_rows: BTreeMap<(String, String), Map<String, Value>>,
    counts: (u64, u64),
}

pub struct Poller {
    client: Arc<NatsClient>,
    /// Where the numbers come from (DOC-28 §3.3).
    collector: Box<dyn Collector>,
    watches: Mutex<HashMap<String, WatchSettings>>,
    /// Fires when a watch's settings or the thresholds change.
    pub(super) wake: Arc<Notify>,
    state: Mutex<State>,
    tx: watch::Sender<Arc<Published>>,
    stop: CancellationToken,
    tick_now: AtomicBool,
    pub(super) events_denied: AtomicBool,
}

impl Drop for Poller {
    fn drop(&mut self) {
        self.stop.cancel();
        let state = self
            .state
            .get_mut()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        lock(&self.client.monitor.left).add(state.events.drain(..), Instant::now());
    }
}

impl Poller {
    /// The handle's running poller, or a new one started on it; `released` is the handle's
    /// token.
    pub fn get_or_start(client: &Arc<NatsClient>, released: &CancellationToken) -> Arc<Poller> {
        let mut slot = lock(&client.monitor.poller);
        if let Some(p) = slot.upgrade() {
            return p;
        }
        let (tx, _) = watch::channel(Arc::new(Published {
            header: Header {
                version: 0,
                t_ms: 0,
                good_ms: None,
                source: "jetStream".into(),
                interval_ms: DEFAULT_INTERVAL_MS,
                skipped: 0,
                error: None,
                account: None,
                left_out: LeftOut::default(),
                warnings: 0,
                criticals: 0,
                events_denied: false,
            },
            streams: BTreeMap::new(),
            consumers: BTreeMap::new(),
            events: Arc::new(VecDeque::new()),
        }));
        let p = Arc::new(Poller {
            client: Arc::clone(client),
            collector: Box::new(JetStreamApi),
            watches: Mutex::new(HashMap::new()),
            wake: Arc::new(Notify::new()),
            state: Mutex::new(State::default()),
            tx,
            stop: CancellationToken::new(),
            tick_now: AtomicBool::new(false),
            events_denied: AtomicBool::new(false),
        });
        *slot = Arc::downgrade(&p);
        drop(slot);
        tokio::spawn(run(
            Arc::downgrade(&p),
            Arc::clone(&p.wake),
            p.stop.clone(),
            released.clone(),
        ));
        tokio::spawn(advisories(Arc::downgrade(&p), p.stop.clone()));
        p
    }

    pub fn subscribe(&self) -> watch::Receiver<Arc<Published>> {
        self.tx.subscribe()
    }

    /// Adds or changes a watch.
    pub fn set_watch(&self, id: &str, settings: WatchSettings) {
        lock(&self.watches).insert(id.to_owned(), settings);
        self.wake.notify_waiters();
    }

    /// Changes a watch with `f`; `false` when there is no such watch.
    pub fn update_watch(&self, id: &str, f: impl FnOnce(&mut WatchSettings)) -> bool {
        let found = lock(&self.watches).get_mut(id).map(f).is_some();
        if found {
            self.wake.notify_waiters();
        }
        found
    }

    pub fn remove_watch(&self, id: &str) {
        lock(&self.watches).remove(id);
        self.wake.notify_waiters();
    }

    pub fn paused(&self, id: &str) -> bool {
        lock(&self.watches).get(id).is_none_or(|w| w.paused)
    }

    /// The interval to tick at: the shortest among the watches that are not paused; `None`
    /// when every watch is paused.
    fn interval(&self) -> Option<Duration> {
        lock(&self.watches)
            .values()
            .filter(|w| !w.paused)
            .map(|w| w.interval_ms)
            .min()
            .map(Duration::from_millis)
    }

    /// Streams whose consumers some watch shows.
    fn wanted(&self) -> HashSet<String> {
        lock(&self.watches)
            .values()
            .flat_map(|w| w.expanded.iter().chain(&w.pinned).cloned())
            .collect()
    }

    /// The dead-letter advisories of one consumer kept in the last hour, oldest first (§3.7).
    pub fn dead_letter_events(&self, stream: &str, consumer: &str) -> Vec<Arc<MonitorEvent>> {
        lock(&self.state)
            .events
            .iter()
            .filter(|e| is_for(e, stream, consumer))
            .cloned()
            .collect()
    }

    /// Sparklines for a full snapshot: inflow per stream and pending per consumer, at most
    /// [`SERIES_POINTS`] points, newest last, `[ms, value]`.
    pub fn series(&self) -> (HashMap<String, Value>, HashMap<(String, String), Value>) {
        let state = lock(&self.state);
        let streams = state
            .streams
            .iter()
            .map(|(name, k)| {
                let rates: Vec<(i64, f64)> = k
                    .ring
                    .iter()
                    .zip(k.ring.iter().skip(1))
                    .filter(|(a, b)| b.t_ms > a.t_ms)
                    .map(|(a, b)| {
                        let r = b.last_seq.saturating_sub(a.last_seq) as f64 * 1000.0
                            / (b.t_ms - a.t_ms) as f64;
                        (b.t_ms, r)
                    })
                    .collect();
                (name.clone(), points(&rates))
            })
            .collect();
        let consumers = state
            .consumers
            .iter()
            .map(|(key, k)| {
                let pending: Vec<(i64, f64)> =
                    k.ring.iter().map(|s| (s.t_ms, s.pending as f64)).collect();
                (key.clone(), points(&pending))
            })
            .collect();
        (streams, consumers)
    }

    async fn tick(&self) {
        let c = &self.client;
        if self.lost() {
            return self.fail(LOST);
        }
        let (wanted, full) = {
            let mut state = lock(&self.state);
            let n = state.ticks;
            state.ticks += 1;
            let mut wanted = self.wanted();
            wanted.extend(state.troubled.iter().cloned());
            (wanted, n.is_multiple_of(FULL_PASS_EVERY))
        };
        let (account, streams) = self.collector.streams(c).await;
        let streams = match streams {
            Ok(s) => s,
            Err(e) => {
                return self.fail(&e);
            }
        };
        let limits = limits();
        let kept = streams.len().min(limits.max_streams);
        let asked: Vec<String> = streams[..kept]
            .iter()
            .filter(|s| s.state.consumer_count > 0)
            .map(|s| s.config.name.clone())
            .filter(|name| full || wanted.contains(name))
            .collect();
        let consumers = self.collector.consumers(c, asked).await;
        // Lost in the middle: what came before it is no whole tick.
        if self.lost() {
            return self.fail(LOST);
        }
        let now = now_ms();
        let thresholds = c.monitor.thresholds();
        let mut state = lock(&self.state);
        state.error = account.as_ref().err().cloned();
        state.account = account.ok();
        state.left_out.streams = (streams.len() - kept) as u64;
        apply(&mut state, streams, kept, consumers, now, limits);
        evaluate(&mut state, &thresholds, now);
        state.good_ms = Some(now);
        self.publish(&mut state, now);
    }

    /// A tick that missed its deadline.
    fn slow(&self) {
        if self.lost() {
            return self.fail(LOST);
        }
        lock(&self.state).skipped += 1;
        self.fail("the server did not answer within the interval");
    }

    fn lost(&self) -> bool {
        self.client.client.connection_state() == async_nats::connection::State::Disconnected
    }

    /// Publishes the last good tick's rows with why they are not current.
    fn fail(&self, error: &str) {
        let mut state = lock(&self.state);
        state.error = Some(error.to_owned());
        self.publish(&mut state, now_ms());
    }

    fn publish(&self, state: &mut State, now: i64) {
        state.version += 1;
        let interval_ms = self
            .interval()
            .map_or(DEFAULT_INTERVAL_MS, |d| d.as_millis() as u64);
        let header = Header {
            version: state.version,
            t_ms: now,
            good_ms: state.good_ms,
            source: self.collector.name().into(),
            interval_ms,
            skipped: state.skipped,
            error: state.error.clone(),
            account: state.account.clone(),
            left_out: state.left_out,
            warnings: state.counts.0,
            criticals: state.counts.1,
            events_denied: self.events_denied.load(Ordering::Relaxed),
        };
        self.tx.send_replace(Arc::new(Published {
            header,
            streams: state.rows.clone(),
            consumers: state.consumer_rows.clone(),
            events: Arc::new(state.events.clone()),
        }));
    }

    fn push_event(&self, event: MonitorEvent) {
        let mut state = lock(&self.state);
        state.event_seq += 1;
        let seq = state.event_seq;
        let oldest = event.t_ms - HOUR_MS;
        state
            .events
            .push_back(Arc::new(MonitorEvent { seq, ..event }));
        while state.events.len() > MAX_EVENTS
            || state.events.front().is_some_and(|e| e.t_ms < oldest)
        {
            state.events.pop_front();
        }
    }
}

/// At most [`SERIES_POINTS`] points, about one a minute, newest last.
pub fn points(samples: &[(i64, f64)]) -> Value {
    let mut picked: Vec<(i64, f64)> = Vec::new();
    for &(t, v) in samples.iter().rev() {
        if picked.len() == SERIES_POINTS {
            break;
        }
        if picked.last().is_none_or(|&(last, _)| last - t >= 60_000) {
            picked.push((t, v));
        }
    }
    picked.reverse();
    Value::Array(
        picked
            .into_iter()
            .map(|(t, v)| serde_json::json!([t, v]))
            .collect(),
    )
}

/// Folds a tick's answers into the state: rings get a sample, removed streams and consumers go.
fn apply(
    state: &mut State,
    mut streams: Vec<stream::Info>,
    kept: usize,
    consumers: Vec<(String, Result<Vec<consumer::Info>, String>)>,
    now: i64,
    limits: Limits,
) {
    streams.truncate(kept);
    let names: HashSet<String> = streams.iter().map(|s| s.config.name.clone()).collect();
    state.streams.retain(|name, _| names.contains(name));
    state.consumers.retain(|(s, _), _| names.contains(s));
    for s in streams {
        let k = state.streams.entry(s.config.name.clone()).or_default();
        k.ring.push(
            ms_of(s.created).unwrap_or(0),
            StreamSample {
                t_ms: now,
                last_seq: s.state.last_sequence,
                messages: s.state.messages,
                bytes: s.state.bytes,
            },
        );
        k.sampled_ms = now;
        // A stream without consumers has none to keep.
        if s.state.consumer_count == 0 {
            let name = s.config.name.clone();
            state.consumers.retain(|(st, _), _| *st != name);
        }
        k.stream = Some(s);
    }
    for (name, got) in consumers {
        let Ok(list) = got else { continue };
        let fresh: HashSet<String> = list.iter().map(|c| c.name.clone()).collect();
        state
            .consumers
            .retain(|(s, c), _| *s != name || fresh.contains(c));
        for info in list {
            let key = (name.clone(), info.name.clone());
            let sample = ConsumerSample {
                t_ms: now,
                pending: info.num_pending,
                ack_floor: info.ack_floor.stream_sequence,
                redelivered: info.num_redelivered as u64,
                delivered: info.delivered.stream_sequence,
            };
            let created = ms_of(info.created).unwrap_or(0);
            match state.consumers.get_mut(&key) {
                Some(k) => {
                    k.ring.push(created, sample);
                    k.sampled_ms = now;
                    k.info = info;
                }
                None => {
                    let mut ring = Ring::default();
                    ring.push(created, sample);
                    state.consumers.insert(
                        key,
                        KeptConsumer {
                            info,
                            ring,
                            sampled_ms: now,
                        },
                    );
                }
            }
        }
    }
    let total = state.consumers.len();
    if total > limits.max_consumers {
        // Keep the first ones in stream and consumer order.
        let drop: Vec<_> = state
            .consumers
            .keys()
            .skip(limits.max_consumers)
            .cloned()
            .collect();
        for key in drop {
            state.consumers.remove(&key);
        }
    }
    state.left_out.consumers = total.saturating_sub(limits.max_consumers) as u64;
}

fn cluster_of(c: Option<&stream::ClusterInfo>) -> Option<Cluster> {
    c.map(|c| Cluster {
        leader: c.leader.clone().filter(|l| !l.is_empty()),
        replicas: c
            .replicas
            .iter()
            .map(|p| Peer {
                name: p.name.clone(),
                current: p.current,
                offline: p.offline,
                active_ms: p.active.as_millis() as u64,
                lag: p.lag,
            })
            .collect(),
    })
}

fn stream_facts(s: &stream::Info) -> StreamFacts {
    let sources = s
        .mirror
        .iter()
        .map(|m| (m, true))
        .chain(s.sources.iter().map(|m| (m, false)))
        .map(|(m, mirror)| Source {
            name: m.name.clone(),
            mirror,
            lag: m.lag,
            active_ms: m.active.map(|a| a.as_millis() as u64),
        })
        .collect();
    StreamFacts {
        messages: s.state.messages,
        bytes: s.state.bytes,
        first_ms: ms_of(s.state.first_timestamp).filter(|_| s.state.messages > 0),
        last_ms: ms_of(s.state.last_timestamp).filter(|_| s.state.last_sequence > 0),
        max_msgs: s.config.max_messages,
        max_bytes: s.config.max_bytes,
        max_age_ms: s.config.max_age.as_millis() as u64,
        discard_new: s.config.discard == stream::DiscardPolicy::New,
        replicas: s.config.num_replicas,
        cluster: cluster_of(s.cluster.as_ref()),
        sources,
    }
}

/// Whether an advisory kind announces a dead letter: max deliveries, or terminated by the client.
pub fn is_dead_letter(kind: &str) -> bool {
    matches!(kind, "CONSUMER.MAX_DELIVERIES" | "CONSUMER.MSG_TERMINATED")
}

/// Max-deliveries and terminated advisories per consumer in the last hour (§3.7).
fn dead_letters(events: &VecDeque<Arc<MonitorEvent>>, now: i64) -> HashMap<(String, String), u64> {
    let mut out = HashMap::new();
    for e in events.iter().filter(|e| e.t_ms >= now - HOUR_MS) {
        if !is_dead_letter(&e.kind) {
            continue;
        }
        if let (Some(s), Some(c)) = (&e.stream, &e.consumer) {
            *out.entry((s.clone(), c.clone())).or_insert(0) += 1;
        }
    }
    out
}

/// Evaluates every row with the thresholds and keeps them as JSON for the watches.
fn evaluate(state: &mut State, thresholds: &Thresholds, now: i64) {
    let dead = dead_letters(&state.events, now);
    let mut consumer_rows = BTreeMap::new();
    let mut worst_of_stream: HashMap<String, Level> = HashMap::new();
    let (mut warnings, mut criticals) = (0u64, 0u64);
    let mut count = |level: Level| match level {
        Level::Warning => warnings += 1,
        Level::Critical => criticals += 1,
        Level::Ok => {}
    };
    for ((stream, name), k) in &state.consumers {
        let (rules, _) = thresholds.of(stream);
        let i = &k.info;
        let last_active_ms = [i.delivered.last_active, i.ack_floor.last_active]
            .into_iter()
            .flatten()
            .filter_map(ms_of)
            .max();
        let facts = ConsumerFacts {
            pending: i.num_pending,
            ack_pending: i.num_ack_pending as u64,
            max_ack_pending: i.config.max_ack_pending,
            last_active_ms,
            paused: i.paused,
            replicas: i.config.num_replicas,
            cluster: cluster_of(i.cluster.as_ref()),
            dead_letters: dead
                .get(&(stream.clone(), name.clone()))
                .copied()
                .unwrap_or(0),
        };
        let findings = rules::consumer_findings(rules, &facts, &k.ring, now);
        let level = rules::worst(&findings);
        count(level);
        let w = worst_of_stream.entry(stream.clone()).or_default();
        *w = (*w).max(level);
        let row = ConsumerRow {
            stream: stream.clone(),
            name: name.clone(),
            level,
            findings,
            pending: facts.pending,
            ack_pending: facts.ack_pending,
            max_ack_pending: facts.max_ack_pending,
            redelivered: i.num_redelivered as u64,
            waiting: i.num_waiting as u64,
            ack_rate: k.ring.rate(|s| s.ack_floor),
            drain: rules::drain(facts.pending, &k.ring),
            last_active_ms,
            paused: facts.paused,
            dead_letters: facts.dead_letters,
            created_ms: ms_of(i.created).unwrap_or(0),
            sampled_ms: k.sampled_ms,
        };
        consumer_rows.insert((stream.clone(), name.clone()), object(&row));
    }
    let mut rows = BTreeMap::new();
    let mut troubled = HashSet::new();
    for (name, k) in &state.streams {
        let Some(s) = &k.stream else { continue };
        let (rules, rules_from) = thresholds.of(name);
        let facts = stream_facts(s);
        let findings = rules::stream_findings(rules, &facts, now);
        let level = rules::worst(&findings);
        count(level);
        let consumers_level = worst_of_stream.get(name).copied().unwrap_or_default();
        if level > Level::Ok || consumers_level > Level::Ok {
            troubled.insert(name.clone());
        }
        let row = StreamRow {
            name: name.clone(),
            level,
            consumers_level,
            findings,
            rules_from,
            messages: facts.messages,
            bytes: facts.bytes,
            last_seq: s.state.last_sequence,
            inflow: k.ring.rate(|x| x.last_seq),
            limit: rules::shown_limit(&facts, now),
            discard_new: facts.discard_new,
            last_ms: facts.last_ms,
            replicas: facts.replicas,
            cluster: facts.cluster.clone(),
            sources: facts.sources.clone(),
            consumer_count: s.state.consumer_count,
            backing: name.starts_with("KV_") || name.starts_with("OBJ_"),
            created_ms: ms_of(s.created).unwrap_or(0),
            sampled_ms: k.sampled_ms,
        };
        rows.insert(name.clone(), object(&row));
    }
    state.rows = rows;
    state.consumer_rows = consumer_rows;
    state.troubled = troubled;
    state.counts = (warnings, criticals);
}

/// The tick task: ticks at the poller's interval while it lives and some watch is not paused.
async fn run(
    weak: Weak<Poller>,
    wake: Arc<Notify>,
    stop: CancellationToken,
    released: CancellationToken,
) {
    let mut last_start: Option<Instant> = None;
    loop {
        let notified = wake.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        let Some(p) = weak.upgrade() else { return };
        if p.tick_now.swap(false, Ordering::Relaxed) {
            last_start = None;
        }
        let interval = p.interval();
        let due = match (interval, last_start) {
            (None, _) => None,
            (Some(_), None) => Some(Instant::now()),
            (Some(iv), Some(at)) => Some(at + iv),
        };
        if let (Some(iv), Some(due)) = (interval, due)
            && Instant::now() >= due
        {
            last_start = Some(Instant::now());
            if tokio::time::timeout(iv.mul_f64(0.8), p.tick())
                .await
                .is_err()
            {
                p.slow();
            }
            drop(p);
            continue;
        }
        drop(p);
        let sleep = async {
            match due {
                Some(at) => tokio::time::sleep_until(at).await,
                None => std::future::pending().await,
            }
        };
        tokio::select! {
            () = stop.cancelled() => return,
            () = released.cancelled() => return,
            () = sleep => {}
            () = &mut notified => {}
        }
    }
}

/// Reads an advisory into an event.
pub fn event_of(subject: &str, payload: &[u8], t_ms: i64) -> Option<MonitorEvent> {
    let rest = subject.strip_prefix("$JS.EVENT.ADVISORY.")?;
    let mut tokens = rest.split('.');
    let kind = match (tokens.next()?, tokens.next()) {
        // Every API call is an advisory too: the poller's own would flood the feed.
        ("API", _) => return None,
        (a, Some(b)) => format!("{a}.{b}"),
        (a, None) => a.to_owned(),
    };
    let advisory: Option<Value> = serde_json::from_slice(payload).ok();
    let field = |k: &str| advisory.as_ref().and_then(|a| a.get(k));
    let text = |k: &str| field(k).and_then(Value::as_str).map(str::to_owned);
    let number = |k: &str| field(k).and_then(Value::as_u64);
    Some(MonitorEvent {
        seq: 0,
        t_ms,
        kind,
        stream: text("stream"),
        consumer: text("consumer"),
        stream_seq: number("stream_seq"),
        deliveries: number("deliveries"),
        advisory: advisory
            .clone()
            .filter(|_| payload.len() <= MAX_ADVISORY_BYTES),
    })
}

/// The advisory subscription (§3.6), on the profile's own connection, while the poller lives.
async fn advisories(weak: Weak<Poller>, stop: CancellationToken) {
    let client = match weak.upgrade() {
        Some(p) => p.client.client.clone(),
        None => return,
    };
    let mut sub = match client.subscribe(ADVISORIES).await {
        Ok(sub) => sub,
        Err(_) => {
            if let Some(p) = weak.upgrade() {
                p.events_denied.store(true, Ordering::Relaxed);
            }
            return;
        }
    };
    loop {
        let m = tokio::select! {
            () = stop.cancelled() => break,
            m = sub.next() => match m { Some(m) => m, None => break },
        };
        let Some(p) = weak.upgrade() else { break };
        if let Some(e) = event_of(m.subject.as_str(), &m.payload, now_ms()) {
            p.push_event(e);
        }
    }
    let _ = sub.unsubscribe().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rows_beyond_the_limits_are_left_out() {
        let at = "2026-01-01T00:00:00Z";
        let stream = |name: &str| -> stream::Info {
            serde_json::from_value(serde_json::json!({
                "config": { "name": name, "subjects": [], "retention": "limits", "max_consumers": -1,
                    "max_msgs": -1, "max_bytes": -1, "max_age": 0, "storage": "file", "num_replicas": 1, "discard": "old" },
                "created": at,
                "state": { "messages": 0, "bytes": 0, "first_seq": 0, "first_ts": at, "last_seq": 0, "last_ts": at, "consumer_count": 0 },
            }))
            .unwrap()
        };
        let mut state = State::default();
        let limits = Limits {
            max_streams: 2,
            max_consumers: 10,
        };
        apply(
            &mut state,
            vec![stream("A"), stream("B"), stream("C")],
            2,
            Vec::new(),
            1,
            limits,
        );
        let mut names: Vec<_> = state.streams.keys().cloned().collect();
        names.sort();
        assert_eq!(names, ["A", "B"]);
    }

    #[test]
    fn an_ended_pollers_dead_letters_are_kept_for_a_while() {
        let seen = |subject: &str, t_ms| {
            Arc::new(event_of(subject, br#"{"stream":"S","consumer":"c"}"#, t_ms).unwrap())
        };
        let dead = "$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.S.c";
        let (start, mut left) = (Instant::now(), Left::default());
        let events = [
            seen(dead, HOUR_MS),
            seen("$JS.EVENT.ADVISORY.CONSUMER.CREATED.S.c", HOUR_MS),
        ];
        left.add(events.into_iter(), start);
        assert_eq!(left.of("S", "c", start, HOUR_MS).len(), 1);
        assert!(left.of("S", "other", start, HOUR_MS).is_empty());
        // The next poller to end adds to them; nothing survives its hour or the wait.
        let soon = start + KEEP_LEFT / 2;
        left.add([seen(dead, 2 * HOUR_MS)].into_iter(), soon);
        assert_eq!(left.of("S", "c", soon, 2 * HOUR_MS).len(), 2);
        assert_eq!(left.of("S", "c", soon, 2 * HOUR_MS + 1).len(), 1);
        assert!(left.of("S", "c", soon + KEEP_LEFT, 2 * HOUR_MS).is_empty());
    }

    #[test]
    fn advisories_become_events() {
        let e = event_of(
            "$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.ORDERS.billing",
            br#"{"type":"io.nats.jetstream.advisory.v1.max_deliver","stream":"ORDERS","consumer":"billing","stream_seq":41,"deliveries":5}"#,
            7,
        )
        .unwrap();
        assert_eq!(e.kind, "CONSUMER.MAX_DELIVERIES");
        assert_eq!(e.stream.as_deref(), Some("ORDERS"));
        assert_eq!(e.consumer.as_deref(), Some("billing"));
        assert_eq!((e.stream_seq, e.deliveries), (Some(41), Some(5)));
        assert!(e.advisory.is_some());
        assert!(event_of("$JS.EVENT.ADVISORY.API", b"{}", 0).is_none());
        let big = format!(
            r#"{{"stream":"S","pad":"{}"}}"#,
            "x".repeat(MAX_ADVISORY_BYTES)
        );
        let e = event_of("$JS.EVENT.ADVISORY.STREAM.CREATED.S", big.as_bytes(), 0).unwrap();
        assert_eq!(
            (e.kind.as_str(), e.stream.as_deref()),
            ("STREAM.CREATED", Some("S"))
        );
        assert!(e.advisory.is_none(), "too large to keep");
        let mut events = VecDeque::new();
        for kind in [
            "CONSUMER.MAX_DELIVERIES",
            "CONSUMER.MSG_TERMINATED",
            "CONSUMER.MSG_NAKED",
        ] {
            events.push_back(Arc::new(MonitorEvent {
                kind: kind.into(),
                stream: Some("S".into()),
                consumer: Some("c".into()),
                t_ms: HOUR_MS,
                ..e.clone()
            }));
        }
        let dl = dead_letters(&events, HOUR_MS);
        assert_eq!(dl[&("S".to_owned(), "c".to_owned())], 2);
        assert!(
            dead_letters(&events, 3 * HOUR_MS).is_empty(),
            "older than an hour"
        );
    }

    #[test]
    fn sparklines_are_one_point_a_minute() {
        let samples: Vec<(i64, f64)> = (0..720).map(|i| (i * 5_000, i as f64)).collect();
        let Value::Array(p) = points(&samples) else {
            panic!()
        };
        assert_eq!(p.len(), SERIES_POINTS);
        assert_eq!(p.last().unwrap()[0], 719 * 5_000, "the newest is kept");
        let few = points(&[(0, 1.0), (10, 2.0)]);
        assert_eq!(few, serde_json::json!([[10, 2.0]]));
    }

    #[test]
    fn a_refused_advisory_subscription_is_recognised() {
        let refused = r#"Permissions Violation for Subscription to "$JS.EVENT.ADVISORY.>""#;
        assert!(refuses_advisories(refused));
        // A Subscribe tab's own subject, or another refusal, is not the poller's.
        assert!(!refuses_advisories(
            r#"Permissions Violation for Subscription to "$JS.EVENT.ADVISORY.CONSUMER.>""#
        ));
        assert!(!refuses_advisories(
            r#"Permissions Violation for Publish to "orders.x""#
        ));
        // Without a running poller the connection's status reports it as before.
        assert!(!Shared::new(Thresholds::default()).server_error(refused));
    }
}
