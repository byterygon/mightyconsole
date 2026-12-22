//! Health rules and their thresholds (DOC-28 §3.5).
//!
//! Thresholds live on the NATS profile, `extras.monitor`:
//!
//! ```json
//! { "defaults": { "nearLimit": { "warning": 85 } },
//!   "streams": { "ORDERS": { "quiet": { "on": true, "afterMs": 900000 } } } }
//! ```
//!
//! Both are patches: a stream's rules are the built-in table ([`Rules::default`]) with the
//! profile's `defaults` over it, then the stream's own entry over that, field by field. A stream
//! is named, not identified, so a recreated stream keeps its thresholds, and thresholds of a
//! stream that no longer exists are kept until someone deletes them.

use std::collections::BTreeMap;

use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::history::{ConsumerSample, Ring};

/// Streams `extras.monitor.streams` may name (the poller's default `max_streams`).
pub const MAX_STREAM_ENTRIES: usize = 2_000;
const MIN_MS: u64 = 1_000;
const DAY_MS: u64 = 86_400_000;
/// The history is one hour (§3.4): a window cannot be longer.
const HOUR_MS: u64 = 3_600_000;
const MAX_SAMPLES: u32 = 60;

/// OK, warning or critical; a row shows its worst rule.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default, Serialize, TS, JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum Level {
    #[default]
    Ok,
    Warning,
    Critical,
}

/// The rules of §3.5, as the UI names them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RuleId {
    NearLimit,
    Quiet,
    Replicas,
    SourceBehind,
    BacklogGrows,
    AckPending,
    Redeliveries,
    DeadLetters,
    IdleWithWork,
    Paused,
}

/// A rule that fired, with the numbers that set it (the status tooltip, OQ 13).
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Finding {
    pub rule: RuleId,
    pub level: Level,
    /// What was measured: `messages`, `bytes` or `age` (near a limit), `sinceLastMs`, `replica`
    /// (with `name`), `noLeader`, `lag` or `activeMs` (a mirror or source), `pending`,
    /// `drainMs`, `ackPending`, `redelivered`, `redeliveryRate`, `deadLetters`, `idleMs`,
    /// `paused`.
    pub measure: String,
    pub value: f64,
    /// The threshold it was compared with.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub threshold: Option<f64>,
    /// The limit a percentage is of (max messages, max ack pending...), or the first value of
    /// a trend.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub limit: Option<f64>,
    /// A replica's or a source's name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
}

impl Finding {
    fn new(rule: RuleId, level: Level, measure: &str, value: f64) -> Finding {
        Finding {
            rule,
            level,
            measure: measure.to_owned(),
            value,
            threshold: None,
            limit: None,
            name: None,
        }
    }
    fn at(mut self, threshold: f64) -> Finding {
        self.threshold = Some(threshold);
        self
    }
    fn of(mut self, limit: f64) -> Finding {
        self.limit = Some(limit);
        self
    }
    fn named(mut self, name: &str) -> Finding {
        self.name = Some(name.to_owned());
        self
    }
}

/// The worst level of some findings.
pub fn worst<'a>(findings: impl IntoIterator<Item = &'a Finding>) -> Level {
    findings
        .into_iter()
        .map(|f| f.level)
        .max()
        .unwrap_or_default()
}

// ---- Thresholds ------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Switch {
    pub on: bool,
}

/// Messages, bytes or the age of the oldest message against the stream's limits, in percent.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NearLimit {
    pub on: bool,
    pub warning: u32,
    pub critical: u32,
    /// Critical with `discard: new`, where publishers get refused at the limit.
    pub critical_discard_new: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Quiet {
    pub on: bool,
    pub after_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SourceBehind {
    pub on: bool,
    pub lag: u64,
    pub active_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BacklogGrows {
    pub on: bool,
    /// Warning when pending rose over this many samples.
    pub samples: u32,
    /// Critical when the time to drain is longer.
    pub drain_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AckPending {
    pub on: bool,
    /// Percent of max ack pending; reaching it is always critical (delivery has stopped).
    pub warning: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Redeliveries {
    pub on: bool,
    /// Warning when any happened within this window.
    pub window_ms: u64,
    /// Critical when the redelivery rate rose over this many samples.
    pub rising_samples: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdleWithWork {
    pub on: bool,
    pub after_ms: u64,
}

/// Every rule's thresholds, resolved: what the poller evaluates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Rules {
    pub near_limit: NearLimit,
    pub quiet: Quiet,
    pub replicas: Switch,
    pub source_behind: SourceBehind,
    pub backlog_grows: BacklogGrows,
    pub ack_pending: AckPending,
    pub redeliveries: Redeliveries,
    pub dead_letters: Switch,
    pub idle_with_work: IdleWithWork,
    /// On: a paused consumer is a warning; off: it is shown, without one.
    pub paused: Switch,
}

impl Default for Rules {
    /// The table of DOC-28 §3.5 (OQ 6).
    fn default() -> Rules {
        Rules {
            near_limit: NearLimit {
                on: true,
                warning: 80,
                critical: 95,
                critical_discard_new: 90,
            },
            quiet: Quiet {
                on: false,
                after_ms: 15 * 60_000,
            },
            replicas: Switch { on: true },
            source_behind: SourceBehind {
                on: true,
                lag: 1_000,
                active_ms: 60_000,
            },
            backlog_grows: BacklogGrows {
                on: true,
                samples: 6,
                drain_ms: 30 * 60_000,
            },
            ack_pending: AckPending {
                on: true,
                warning: 80,
            },
            redeliveries: Redeliveries {
                on: true,
                window_ms: 5 * 60_000,
                rising_samples: 6,
            },
            dead_letters: Switch { on: true },
            idle_with_work: IdleWithWork {
                on: true,
                after_ms: 5 * 60_000,
            },
            paused: Switch { on: false },
        }
    }
}

/// Where a stream's thresholds come from (the tooltip's last line).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RulesFrom {
    BuiltIn,
    Profile,
    Stream,
}

/// `extras.monitor`, parsed and resolved.
#[derive(Debug, Clone, PartialEq)]
pub struct Thresholds {
    pub defaults: Rules,
    pub defaults_from: RulesFrom,
    pub streams: BTreeMap<String, Rules>,
}

impl Default for Thresholds {
    fn default() -> Thresholds {
        Thresholds {
            defaults: Rules::default(),
            defaults_from: RulesFrom::BuiltIn,
            streams: BTreeMap::new(),
        }
    }
}

impl Thresholds {
    /// The rules of `stream` (and its consumers), and where they come from.
    pub fn of(&self, stream: &str) -> (&Rules, RulesFrom) {
        match self.streams.get(stream) {
            Some(r) => (r, RulesFrom::Stream),
            None => (&self.defaults, self.defaults_from),
        }
    }
}

/// A rejected `extras.monitor`: the field's path below the profile and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invalid {
    pub field: String,
    pub message: String,
}

fn invalid(field: impl Into<String>, message: impl Into<String>) -> Invalid {
    Invalid {
        field: field.into(),
        message: message.into(),
    }
}

/// Lays `patch` over `base`, one level of objects deep (a rule, then its fields).
fn merge(base: &mut Value, patch: &Value, field: &str) -> Result<(), Invalid> {
    let patch = patch
        .as_object()
        .ok_or_else(|| invalid(field, "an object of rules"))?;
    let base = base.as_object_mut().expect("rules serialize as an object");
    for (rule, fields) in patch {
        let at = format!("{field}.{rule}");
        let target = base
            .get_mut(rule)
            .ok_or_else(|| invalid(&at, "not a health rule"))?;
        let fields = fields
            .as_object()
            .ok_or_else(|| invalid(&at, "an object"))?;
        let target = target.as_object_mut().expect("a rule is an object");
        for (k, v) in fields {
            if !target.contains_key(k) {
                return Err(invalid(format!("{at}.{k}"), "not a field of this rule"));
            }
            target.insert(k.clone(), v.clone());
        }
    }
    Ok(())
}

fn resolve(base: &Rules, patch: &Value, field: &str) -> Result<Rules, Invalid> {
    let mut v = serde_json::to_value(base).expect("rules serialize");
    merge(&mut v, patch, field)?;
    let rules: Rules = parse_value(v, field)?;
    rules.check(field)?;
    Ok(rules)
}

fn parse_value<T: DeserializeOwned>(v: Value, field: &str) -> Result<T, Invalid> {
    serde_json::from_value(v).map_err(|e| invalid(field, e.to_string()))
}

fn within<T: PartialOrd + std::fmt::Display>(
    v: T,
    min: T,
    max: T,
    field: String,
) -> Result<(), Invalid> {
    if v < min || v > max {
        return Err(invalid(field, format!("from {min} to {max}")));
    }
    Ok(())
}

impl Rules {
    fn check(&self, field: &str) -> Result<(), Invalid> {
        let f = |rule: &str, name: &str| format!("{field}.{rule}.{name}");
        let n = &self.near_limit;
        within(n.warning, 1, 100, f("nearLimit", "warning"))?;
        within(n.critical, 1, 100, f("nearLimit", "critical"))?;
        within(
            n.critical_discard_new,
            1,
            100,
            f("nearLimit", "criticalDiscardNew"),
        )?;
        if n.warning > n.critical {
            return Err(invalid(
                f("nearLimit", "warning"),
                "at most the critical threshold",
            ));
        }
        within(self.quiet.after_ms, MIN_MS, DAY_MS, f("quiet", "afterMs"))?;
        within(self.source_behind.lag, 1, 1 << 40, f("sourceBehind", "lag"))?;
        within(
            self.source_behind.active_ms,
            MIN_MS,
            DAY_MS,
            f("sourceBehind", "activeMs"),
        )?;
        within(
            self.backlog_grows.samples,
            2,
            MAX_SAMPLES,
            f("backlogGrows", "samples"),
        )?;
        within(
            self.backlog_grows.drain_ms,
            MIN_MS,
            DAY_MS,
            f("backlogGrows", "drainMs"),
        )?;
        within(self.ack_pending.warning, 1, 100, f("ackPending", "warning"))?;
        within(
            self.redeliveries.window_ms,
            MIN_MS,
            HOUR_MS,
            f("redeliveries", "windowMs"),
        )?;
        within(
            self.redeliveries.rising_samples,
            2,
            MAX_SAMPLES,
            f("redeliveries", "risingSamples"),
        )?;
        within(
            self.idle_with_work.after_ms,
            MIN_MS,
            DAY_MS,
            f("idleWithWork", "afterMs"),
        )?;
        Ok(())
    }
}

/// A JetStream stream name as the server takes it: no whitespace, `.`, `*`, `>` or path
/// separators.
pub fn valid_stream_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !name
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || ".*>/\\".contains(c))
}

/// Parses `extras.monitor` (absent or `null` is the built-in table). The profile store checks
/// every write with it, so the poller can trust what it reads.
pub fn parse(monitor: Option<&Value>) -> Result<Thresholds, Invalid> {
    const FIELD: &str = "extras.monitor";
    let Some(monitor) = monitor.filter(|m| !m.is_null()) else {
        return Ok(Thresholds::default());
    };
    let obj = monitor
        .as_object()
        .ok_or_else(|| invalid(FIELD, "an object"))?;
    if let Some(k) = obj.keys().find(|k| *k != "defaults" && *k != "streams") {
        return Err(invalid(
            format!("{FIELD}.{k}"),
            "not a field (defaults, streams)",
        ));
    }
    let mut out = Thresholds::default();
    if let Some(d) = obj.get("defaults").filter(|d| !d.is_null()) {
        out.defaults = resolve(&out.defaults, d, &format!("{FIELD}.defaults"))?;
        out.defaults_from = RulesFrom::Profile;
    }
    if let Some(streams) = obj.get("streams").filter(|s| !s.is_null()) {
        let field = format!("{FIELD}.streams");
        let streams = streams
            .as_object()
            .ok_or_else(|| invalid(&field, "an object by stream name"))?;
        if streams.len() > MAX_STREAM_ENTRIES {
            return Err(invalid(
                &field,
                format!("at most {MAX_STREAM_ENTRIES} streams"),
            ));
        }
        for (name, patch) in streams {
            let at = format!("{field}.{name}");
            if !valid_stream_name(name) {
                return Err(invalid(&at, "not a stream name"));
            }
            let rules = resolve(&out.defaults, patch, &at)?;
            out.streams.insert(name.clone(), rules);
        }
    }
    Ok(out)
}

// ---- Evaluation ------------------------------------------------------------------------------

/// A RAFT peer of a stream or consumer.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub name: String,
    pub current: bool,
    pub offline: bool,
    /// Milliseconds since the leader last heard from it.
    pub active_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lag: Option<u64>,
}

/// Leader and replicas; `None` outside a cluster.
#[derive(Debug, Clone, PartialEq, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Cluster {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub leader: Option<String>,
    /// The other members (the leader is not listed).
    pub replicas: Vec<Peer>,
}

/// A mirror or source of a stream.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub name: String,
    pub mirror: bool,
    pub lag: u64,
    /// Milliseconds since it was last active; absent when never.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub active_ms: Option<u64>,
}

/// What the stream rules need of a stream.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct StreamFacts {
    pub messages: u64,
    pub bytes: u64,
    /// Unix milliseconds of the oldest and newest message; `None` when empty.
    pub first_ms: Option<i64>,
    pub last_ms: Option<i64>,
    /// Limits; `<= 0` is unlimited.
    pub max_msgs: i64,
    pub max_bytes: i64,
    /// `0` is unlimited.
    pub max_age_ms: u64,
    pub discard_new: bool,
    pub replicas: usize,
    pub cluster: Option<Cluster>,
    pub sources: Vec<Source>,
}

/// One limit in use, in percent (the grid's "highest limit used").
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LimitUse {
    /// `messages`, `bytes` or `age` (milliseconds).
    pub measure: String,
    pub used: f64,
    pub limit: f64,
    pub percent: f64,
}

fn use_of(measure: &str, used: f64, limit: f64) -> Option<LimitUse> {
    (limit > 0.0).then(|| LimitUse {
        measure: measure.to_owned(),
        used,
        limit,
        percent: used / limit * 100.0,
    })
}

/// The limits a stream can be near, with how much of each is used: messages and bytes. Max age is
/// not one (DOC-28): with steady traffic the oldest message is always close to it.
pub fn limit_use(s: &StreamFacts) -> Vec<LimitUse> {
    [
        use_of("messages", s.messages as f64, s.max_msgs as f64),
        use_of("bytes", s.bytes as f64, s.max_bytes as f64),
    ]
    .into_iter()
    .flatten()
    .collect()
}

/// The highest limit used, if the stream has one.
pub fn highest(uses: &[LimitUse]) -> Option<&LimitUse> {
    uses.iter().max_by(|a, b| a.percent.total_cmp(&b.percent))
}

/// What the grid's "highest limit" shows: of messages and bytes, or the age of the oldest message
/// against max age when the stream has neither.
pub fn shown_limit(s: &StreamFacts, now_ms: i64) -> Option<LimitUse> {
    highest(&limit_use(s)).cloned().or_else(|| {
        let first = s.first_ms.filter(|_| s.messages > 0)?;
        let age = now_ms.saturating_sub(first).max(0);
        use_of("age", age as f64, s.max_age_ms as f64)
    })
}

fn replica_findings(cluster: Option<&Cluster>, replicas: usize, out: &mut Vec<Finding>) {
    let Some(c) = cluster else { return };
    if replicas > 1 && c.leader.as_deref().is_none_or(str::is_empty) {
        out.push(Finding::new(
            RuleId::Replicas,
            Level::Critical,
            "noLeader",
            0.0,
        ));
    }
    for p in &c.replicas {
        let level = if p.offline {
            Level::Critical
        } else if !p.current || p.lag.unwrap_or(0) > 0 {
            Level::Warning
        } else {
            continue;
        };
        out.push(
            Finding::new(
                RuleId::Replicas,
                level,
                "replica",
                p.lag.unwrap_or(0) as f64,
            )
            .of(p.active_ms as f64)
            .named(&p.name),
        );
    }
}

/// The stream rules that fire, worst first.
pub fn stream_findings(rules: &Rules, s: &StreamFacts, now_ms: i64) -> Vec<Finding> {
    let mut out = Vec::new();
    let n = &rules.near_limit;
    if n.on {
        let critical = if s.discard_new {
            n.critical_discard_new.min(n.critical)
        } else {
            n.critical
        };
        if let Some(u) = highest(&limit_use(s)) {
            let (level, at) = if u.percent >= f64::from(critical) {
                (Level::Critical, critical)
            } else if u.percent >= f64::from(n.warning) {
                (Level::Warning, n.warning)
            } else {
                (Level::Ok, 0)
            };
            if level > Level::Ok {
                out.push(
                    Finding::new(RuleId::NearLimit, level, &u.measure, u.used)
                        .at(f64::from(at))
                        .of(u.limit),
                );
            }
        }
    }
    if rules.quiet.on
        && let Some(last) = s.last_ms
    {
        let since = now_ms.saturating_sub(last).max(0) as u64;
        if since > rules.quiet.after_ms {
            out.push(
                Finding::new(RuleId::Quiet, Level::Warning, "sinceLastMs", since as f64)
                    .at(rules.quiet.after_ms as f64),
            );
        }
    }
    if rules.replicas.on {
        replica_findings(s.cluster.as_ref(), s.replicas, &mut out);
    }
    let b = &rules.source_behind;
    if b.on {
        for src in &s.sources {
            if src.lag > b.lag {
                out.push(
                    Finding::new(RuleId::SourceBehind, Level::Warning, "lag", src.lag as f64)
                        .at(b.lag as f64)
                        .named(&src.name),
                );
            } else if src.active_ms.is_some_and(|a| a > b.active_ms) {
                let a = src.active_ms.unwrap_or_default();
                out.push(
                    Finding::new(RuleId::SourceBehind, Level::Warning, "activeMs", a as f64)
                        .at(b.active_ms as f64)
                        .named(&src.name),
                );
            }
        }
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.level));
    out
}

/// What the consumer rules need of a consumer, besides its history.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ConsumerFacts {
    pub pending: u64,
    pub ack_pending: u64,
    /// `<= 0` is unlimited.
    pub max_ack_pending: i64,
    /// Unix milliseconds of the last delivery or ack.
    pub last_active_ms: Option<i64>,
    pub paused: bool,
    pub replicas: usize,
    pub cluster: Option<Cluster>,
    /// Max-deliveries advisories for it in the last hour (§3.6).
    pub dead_letters: u64,
}

/// The time to drain the backlog at the ack rate of the last five minutes (§3.4).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Drain {
    /// Nothing pending.
    Empty,
    Ms {
        ms: f64,
    },
    /// Pending, and nothing acknowledged over the window.
    Never,
    /// Not enough history yet.
    Unknown,
}

/// The window of the ack rate behind the time to drain.
pub const DRAIN_WINDOW_MS: i64 = 5 * 60_000;

pub fn drain(pending: u64, ring: &Ring<ConsumerSample>) -> Drain {
    if pending == 0 {
        return Drain::Empty;
    }
    match ring.rate_over(DRAIN_WINDOW_MS, |s| s.ack_floor) {
        None => Drain::Unknown,
        Some(r) if r <= 0.0 => Drain::Never,
        Some(r) => Drain::Ms {
            ms: pending as f64 / r * 1000.0,
        },
    }
}

/// The consumer rules that fire, worst first. `ring` holds the consumer's samples, the newest
/// last.
pub fn consumer_findings(
    rules: &Rules,
    c: &ConsumerFacts,
    ring: &Ring<ConsumerSample>,
    now_ms: i64,
) -> Vec<Finding> {
    let mut out = Vec::new();
    let b = &rules.backlog_grows;
    if b.on && !c.paused {
        let last = ring.last_n(b.samples as usize);
        if last.len() == b.samples as usize
            && last.windows(2).all(|w| w[1].pending >= w[0].pending)
            && last[last.len() - 1].pending > last[0].pending
        {
            out.push(
                Finding::new(
                    RuleId::BacklogGrows,
                    Level::Warning,
                    "pending",
                    last[last.len() - 1].pending as f64,
                )
                .at(f64::from(b.samples))
                .of(last[0].pending as f64),
            );
        }
        if let Drain::Ms { ms } = drain(c.pending, ring)
            && ms > b.drain_ms as f64
        {
            out.push(
                Finding::new(RuleId::BacklogGrows, Level::Critical, "drainMs", ms)
                    .at(b.drain_ms as f64),
            );
        }
    }
    let a = &rules.ack_pending;
    if a.on && c.max_ack_pending > 0 {
        let max = c.max_ack_pending as f64;
        let level = if c.ack_pending as f64 >= max {
            Level::Critical
        } else if c.ack_pending as f64 >= max * f64::from(a.warning) / 100.0 {
            Level::Warning
        } else {
            Level::Ok
        };
        if level > Level::Ok {
            out.push(
                Finding::new(
                    RuleId::AckPending,
                    level,
                    "ackPending",
                    c.ack_pending as f64,
                )
                .at(f64::from(a.warning))
                .of(max),
            );
        }
    }
    let r = &rules.redeliveries;
    if r.on {
        let rates = ring.step_rates(r.rising_samples as usize, |s| s.redelivered);
        if rates.len() == r.rising_samples as usize
            && rates.windows(2).all(|w| w[1] >= w[0])
            && rates[rates.len() - 1] > rates[0]
        {
            out.push(
                Finding::new(
                    RuleId::Redeliveries,
                    Level::Critical,
                    "redeliveryRate",
                    rates[rates.len() - 1],
                )
                .at(f64::from(r.rising_samples))
                .of(rates[0]),
            );
        } else if let Some(n) = ring.rise_over(r.window_ms as i64, |s| s.redelivered)
            && n > 0
        {
            out.push(
                Finding::new(
                    RuleId::Redeliveries,
                    Level::Warning,
                    "redelivered",
                    n as f64,
                )
                .at(r.window_ms as f64),
            );
        }
    }
    if rules.dead_letters.on && c.dead_letters > 0 {
        out.push(Finding::new(
            RuleId::DeadLetters,
            Level::Warning,
            "deadLetters",
            c.dead_letters as f64,
        ));
    }
    let i = &rules.idle_with_work;
    if i.on
        && !c.paused
        && c.pending > 0
        && let Some(last) = c.last_active_ms
    {
        let idle = now_ms.saturating_sub(last).max(0) as u64;
        if idle > i.after_ms {
            out.push(
                Finding::new(RuleId::IdleWithWork, Level::Warning, "idleMs", idle as f64)
                    .at(i.after_ms as f64),
            );
        }
    }
    if rules.paused.on && c.paused {
        out.push(Finding::new(RuleId::Paused, Level::Warning, "paused", 1.0));
    }
    if rules.replicas.on {
        replica_findings(c.cluster.as_ref(), c.replicas, &mut out);
    }
    out.sort_by_key(|f| std::cmp::Reverse(f.level));
    out
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::history::StreamSample;
    use super::*;

    const MIN: i64 = 60_000;

    /// The UI's Health rules sheet shows the built-in table from its own copy (TSK-192).
    #[test]
    fn the_uis_copy_of_the_built_in_table_matches() {
        let ui: Value = serde_json::from_str(include_str!(
            "../../../../../ui/src/tools/nats/monitor/default-rules.json"
        ))
        .unwrap();
        assert_eq!(serde_json::to_value(Rules::default()).unwrap(), ui);
    }

    #[test]
    fn absent_thresholds_are_the_table() {
        let t = parse(None).unwrap();
        assert_eq!(t, Thresholds::default());
        assert_eq!(parse(Some(&Value::Null)).unwrap(), t);
        assert_eq!(t.of("ORDERS"), (&Rules::default(), RulesFrom::BuiltIn));
    }

    #[test]
    fn a_stream_lays_its_rules_over_the_profile_defaults() {
        let t = parse(Some(&json!({
            "defaults": { "nearLimit": { "warning": 70 } },
            "streams": { "ORDERS": { "nearLimit": { "critical": 90 }, "quiet": { "on": true } } },
        })))
        .unwrap();
        let (orders, from) = t.of("ORDERS");
        assert_eq!(from, RulesFrom::Stream);
        assert_eq!(orders.near_limit.warning, 70, "from the profile defaults");
        assert_eq!(orders.near_limit.critical, 90);
        assert!(orders.quiet.on);
        assert_eq!(orders.quiet.after_ms, 15 * 60_000);
        let (other, from) = t.of("AUDIT");
        assert_eq!(from, RulesFrom::Profile);
        assert_eq!(other.near_limit.critical, 95);
    }

    #[test]
    fn wrong_thresholds_name_their_field() {
        let field = |v: Value| parse(Some(&v)).unwrap_err().field;
        assert_eq!(
            field(json!({ "streams": { "O": { "nearLimit": { "warning": 101 } } } })),
            "extras.monitor.streams.O.nearLimit.warning"
        );
        assert_eq!(
            field(json!({ "defaults": { "nearLimit": { "warning": 96 } } })),
            "extras.monitor.defaults.nearLimit.warning",
            "above critical"
        );
        assert_eq!(
            field(json!({ "defaults": { "louder": { "on": true } } })),
            "extras.monitor.defaults.louder"
        );
        assert_eq!(
            field(json!({ "defaults": { "quiet": { "afterMinutes": 3 } } })),
            "extras.monitor.defaults.quiet.afterMinutes"
        );
        assert_eq!(
            field(json!({ "defaults": { "quiet": { "on": "yes" } } })),
            "extras.monitor.defaults"
        );
        assert_eq!(
            field(json!({ "streams": { "a.b": {} } })),
            "extras.monitor.streams.a.b"
        );
        assert_eq!(
            field(json!({ "redeliveries": {} })),
            "extras.monitor.redeliveries"
        );
        assert_eq!(
            field(json!({ "defaults": { "redeliveries": { "windowMs": 7_200_000 } } })),
            "extras.monitor.defaults.redeliveries.windowMs",
            "longer than the history"
        );
        let many: serde_json::Map<String, Value> = (0..=MAX_STREAM_ENTRIES)
            .map(|i| (format!("S{i}"), json!({})))
            .collect();
        assert_eq!(field(json!({ "streams": many })), "extras.monitor.streams");
    }

    fn stream() -> StreamFacts {
        StreamFacts {
            messages: 850,
            max_msgs: 1_000,
            replicas: 1,
            ..StreamFacts::default()
        }
    }

    #[test]
    fn near_a_limit() {
        let r = Rules::default();
        let f = stream_findings(&r, &stream(), 0);
        assert_eq!(f.len(), 1);
        assert_eq!((f[0].rule, f[0].level), (RuleId::NearLimit, Level::Warning));
        assert_eq!(
            (f[0].value, f[0].limit, f[0].threshold),
            (850.0, Some(1000.0), Some(80.0))
        );
        let mut s = stream();
        s.messages = 960;
        assert_eq!(stream_findings(&r, &s, 0)[0].level, Level::Critical);
        // discard new is critical sooner: publishers get refused at the limit.
        s.messages = 920;
        assert_eq!(stream_findings(&r, &s, 0)[0].level, Level::Warning);
        s.discard_new = true;
        assert_eq!(stream_findings(&r, &s, 0)[0].level, Level::Critical);
        s.messages = 850;
        assert_eq!(stream_findings(&r, &s, 0)[0].level, Level::Warning);
        // The worst limit counts; -1 is unlimited.
        let s = StreamFacts {
            messages: 10,
            max_msgs: -1,
            bytes: 990,
            max_bytes: 1000,
            ..StreamFacts::default()
        };
        let f = stream_findings(&r, &s, 0);
        assert_eq!(
            (f[0].measure.as_str(), f[0].level),
            ("bytes", Level::Critical)
        );
        let mut off = Rules::default();
        off.near_limit.on = false;
        assert!(stream_findings(&off, &s, 0).is_empty());
    }

    #[test]
    fn max_age_is_never_near_a_limit() {
        let r = Rules::default();
        // The oldest message is exactly at max age, with either discard policy.
        let mut s = StreamFacts {
            messages: 1,
            first_ms: Some(0),
            last_ms: Some(10 * MIN),
            max_age_ms: 10 * MIN as u64,
            ..StreamFacts::default()
        };
        for discard_new in [false, true] {
            s.discard_new = discard_new;
            assert!(stream_findings(&r, &s, 10 * MIN).is_empty());
        }
        // Age is shown when it is the only limit.
        let shown = shown_limit(&s, 10 * MIN).unwrap();
        assert_eq!((shown.measure.as_str(), shown.percent), ("age", 100.0));
        // Messages or bytes, when set, are shown even if age is higher.
        s.max_msgs = 10;
        let shown = shown_limit(&s, 10 * MIN).unwrap();
        assert_eq!((shown.measure.as_str(), shown.percent), ("messages", 10.0));
        s.bytes = 500;
        s.max_bytes = 1000;
        let shown = shown_limit(&s, 10 * MIN).unwrap();
        assert_eq!((shown.measure.as_str(), shown.percent), ("bytes", 50.0));
    }

    #[test]
    fn quiet_replicas_and_sources() {
        let mut r = Rules::default();
        let mut s = StreamFacts {
            last_ms: Some(0),
            messages: 1,
            replicas: 3,
            cluster: Some(Cluster {
                leader: Some("n1".into()),
                replicas: vec![
                    Peer {
                        name: "n2".into(),
                        current: true,
                        offline: false,
                        active_ms: 10,
                        lag: None,
                    },
                    Peer {
                        name: "n3".into(),
                        current: false,
                        offline: false,
                        active_ms: 10,
                        lag: Some(4),
                    },
                ],
            }),
            sources: vec![Source {
                name: "AUDIT".into(),
                mirror: true,
                lag: 4_210,
                active_ms: Some(1),
            }],
            ..StreamFacts::default()
        };
        let rules: Vec<_> = stream_findings(&r, &s, 20 * MIN)
            .iter()
            .map(|f| (f.rule, f.level))
            .collect();
        assert_eq!(
            rules,
            [
                (RuleId::Replicas, Level::Warning),
                (RuleId::SourceBehind, Level::Warning)
            ],
            "quiet is off by default"
        );
        r.quiet.on = true;
        assert!(
            stream_findings(&r, &s, 20 * MIN)
                .iter()
                .any(|f| f.rule == RuleId::Quiet)
        );
        s.cluster.as_mut().unwrap().replicas[1].offline = true;
        assert_eq!(stream_findings(&r, &s, 0)[0].level, Level::Critical);
        s.cluster.as_mut().unwrap().leader = None;
        assert!(
            stream_findings(&r, &s, 0)
                .iter()
                .any(|f| f.measure == "noLeader")
        );
    }

    fn ring(points: &[(i64, u64, u64, u64)]) -> Ring<ConsumerSample> {
        let mut ring = Ring::default();
        for &(t_ms, pending, ack_floor, redelivered) in points {
            ring.push(
                0,
                ConsumerSample {
                    t_ms,
                    pending,
                    ack_floor,
                    redelivered,
                    delivered: ack_floor + pending,
                },
            );
        }
        ring
    }

    #[test]
    fn a_growing_backlog_and_its_drain_time() {
        let r = Rules::default();
        let c = ConsumerFacts {
            pending: 4_812,
            ..ConsumerFacts::default()
        };
        let grows = ring(&[
            (0, 4_120, 0, 0),
            (10_000, 4_300, 1, 0),
            (20_000, 4_300, 2, 0),
            (30_000, 4_500, 3, 0),
            (40_000, 4_700, 4, 0),
            (50_000, 4_812, 5, 0),
        ]);
        let f = consumer_findings(&r, &c, &grows, 50_000);
        // 5 acks in 50 s: 4,812 pending take 48,120 s, over 30 min.
        assert_eq!(f[0].rule, RuleId::BacklogGrows);
        assert_eq!(f[0].level, Level::Critical);
        assert_eq!(f[1].level, Level::Warning);
        assert_eq!((f[1].value, f[1].limit), (4_812.0, Some(4_120.0)));
        // Not enough samples, or a dip, is no trend.
        assert!(consumer_findings(&r, &c, &ring(&[(0, 1, 0, 0), (10_000, 2, 0, 0)]), 0).is_empty());
        let dips = ring(&[
            (0, 1, 0, 0),
            (1, 2, 0, 0),
            (2, 1, 0, 0),
            (3, 3, 0, 0),
            (4, 4, 0, 0),
            (5, 5, 0, 0),
        ]);
        assert!(
            consumer_findings(&r, &c, &dips, 5)
                .iter()
                .all(|f| f.rule != RuleId::BacklogGrows || f.level == Level::Ok)
        );
        // Nothing acknowledged: never drains, which is not critical by itself (idle with work says it).
        assert_eq!(
            drain(10, &ring(&[(0, 10, 0, 0), (60_000, 10, 0, 0)])),
            Drain::Never
        );
        assert_eq!(drain(0, &Ring::default()), Drain::Empty);
        assert_eq!(drain(1, &Ring::default()), Drain::Unknown);
        let mut paused = c.clone();
        paused.paused = true;
        assert!(consumer_findings(&r, &paused, &grows, 50_000).is_empty());
    }

    #[test]
    fn ack_pending_saturated() {
        let r = Rules::default();
        let c = |n| ConsumerFacts {
            ack_pending: n,
            max_ack_pending: 10,
            ..ConsumerFacts::default()
        };
        let f = consumer_findings(&r, &c(10), &Ring::default(), 0);
        assert_eq!(
            (f[0].rule, f[0].level, f[0].value, f[0].limit),
            (RuleId::AckPending, Level::Critical, 10.0, Some(10.0))
        );
        assert_eq!(
            consumer_findings(&r, &c(8), &Ring::default(), 0)[0].level,
            Level::Warning
        );
        assert!(consumer_findings(&r, &c(7), &Ring::default(), 0).is_empty());
    }

    #[test]
    fn redeliveries_dead_letters_idle_and_paused() {
        let r = Rules::default();
        let c = ConsumerFacts::default();
        // 41 redeliveries within the last five minutes.
        let some = ring(&[(0, 0, 0, 10), (4 * MIN, 0, 0, 51)]);
        let f = consumer_findings(&r, &c, &some, 4 * MIN);
        assert_eq!(
            (f[0].rule, f[0].level, f[0].value),
            (RuleId::Redeliveries, Level::Warning, 41.0)
        );
        // Older than the window: nothing.
        let old = ring(&[(0, 0, 0, 10), (MIN, 0, 0, 51), (7 * MIN, 0, 0, 51)]);
        assert!(consumer_findings(&r, &c, &old, 7 * MIN).is_empty());
        // A rate that rises over six steps is critical.
        let rising: Vec<_> = (0..7).map(|i| (i * 10_000, 0, 0, (i * i) as u64)).collect();
        assert_eq!(
            consumer_findings(&r, &c, &ring(&rising), 60_000)[0].level,
            Level::Critical
        );
        let dl = ConsumerFacts {
            dead_letters: 7,
            ..ConsumerFacts::default()
        };
        assert_eq!(
            consumer_findings(&r, &dl, &Ring::default(), 0)[0].rule,
            RuleId::DeadLetters
        );
        let idle = ConsumerFacts {
            pending: 1_840,
            last_active_ms: Some(0),
            ..ConsumerFacts::default()
        };
        assert_eq!(
            consumer_findings(&r, &idle, &Ring::default(), 12 * MIN)[0].rule,
            RuleId::IdleWithWork
        );
        assert!(consumer_findings(&r, &idle, &Ring::default(), 4 * MIN).is_empty());
        let paused = ConsumerFacts {
            pending: 5,
            last_active_ms: Some(0),
            paused: true,
            ..ConsumerFacts::default()
        };
        assert!(
            consumer_findings(&r, &paused, &Ring::default(), 60 * MIN).is_empty(),
            "shown, no warning"
        );
        let mut warn = Rules::default();
        warn.paused.on = true;
        assert_eq!(
            consumer_findings(&warn, &paused, &Ring::default(), 0)[0].rule,
            RuleId::Paused
        );
    }

    #[test]
    fn the_worst_level() {
        assert_eq!(worst(&[]), Level::Ok);
        let f = stream_findings(
            &Rules::default(),
            &StreamFacts {
                messages: 99,
                max_msgs: 100,
                ..StreamFacts::default()
            },
            0,
        );
        assert_eq!(worst(&f), Level::Critical);
        // Samples type is shared with streams' rings.
        let _ = StreamSample::default();
    }
}
