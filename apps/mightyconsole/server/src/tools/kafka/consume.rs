//! Reading a topic (Mightyconsole spec §7.3 "Topic: Messages", §7.5): `kafka.topics.offsets`,
//! `kafka.consume` and `kafka.messages.get`. Partitions are assigned by hand: no group joins and
//! nothing is committed, so reading never moves anyone's offsets.
//!
//! A consume reads through connections of its own ([`Cluster::fork`]): a Fetch that follows
//! waits up to a second at the broker, and the other screens must not queue behind it. Each
//! partition is read from its leader; a leader that moved is looked up again. Without Follow a
//! partition stops at the end it had at the start (the high watermark, or the last stable offset
//! under `read_committed`); `latestN` spreads n over the partitions by their message counts.

use std::collections::BTreeMap;
use std::time::Duration;

use kafka_protocol::messages::FetchRequest;
use kafka_protocol::messages::fetch_request::{FetchPartition, FetchTopic};
use kafka_protocol::messages::fetch_response::PartitionData;
use kafka_protocol::messages::metadata_response::MetadataResponseTopic;
use message_codecs::filter::Filter;
use message_codecs::{DecodeOptions, Message};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::TOOL;
use super::admin::{EARLIEST, LATEST, offsets_at, one_topic, topic_name};
use super::client::{Cluster, check};
use super::records::{Aborted, batches, message};
use crate::core::messaging::tail::PullSource;
use crate::core::{ToolError, ToolErrorKind};

/// The most one partition answers per Fetch (a larger first batch still comes whole).
const PARTITION_MAX_BYTES: i32 = 1 << 20;
/// The most one Fetch answers.
const FETCH_MAX_BYTES: i32 = 16 << 20;
/// How long a Fetch that follows waits at the broker for new records.
const FOLLOW_WAIT: Duration = Duration::from_secs(1);
/// How many messages `latestN` reads when no n is given (spec §7.1, `consume.limit`).
pub const DEFAULT_LATEST_N: u64 = 500;
/// Leader moves a consume rides out in a row before it gives up.
const LEADER_RETRIES: u32 = 5;
/// Decompressed bytes one round reads at most (a batch is read whole, so it may end past it,
/// by one batch of at most [`super::records::MAX_BATCH_BYTES`]).
const ROUND_BYTES: usize = 8 << 20;
/// Rounds without a step forward before a consume that does not follow ends: what is left
/// before the end at the start can no longer be read.
const IDLE_ROUNDS: u32 = 3;

// ---- Wire types ------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum KafkaConsumeFrom {
    /// The last n messages, spread over the partitions.
    LatestN,
    Earliest,
    /// Only what arrives after the start (with Follow).
    Latest,
    /// The same offset on every partition read.
    Offset,
    /// An offset per partition; the partitions read are these.
    Offsets,
    /// The first message at or after a time, on each partition.
    Time,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaPartitionOffset {
    pub partition: i32,
    #[ts(type = "number")]
    pub offset: i64,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaConsumeStart {
    pub from: KafkaConsumeFrom,
    /// `latestN`: how many messages (500 when absent).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub n: Option<u64>,
    /// `offset`: the first offset read on each partition.
    #[serde(default)]
    #[ts(optional = nullable, type = "number | null")]
    pub offset: Option<i64>,
    /// `offsets`: the first offset of each partition read.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub offsets: Option<Vec<KafkaPartitionOffset>>,
    /// `time`: microseconds since the epoch.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub time_us: Option<i64>,
}

/// Where a consume stops: the last message read is the one at or before it.
#[derive(Debug, Clone, Default, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaConsumeEnd {
    #[serde(default)]
    #[ts(optional = nullable, type = "number | null")]
    pub offset: Option<i64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub time_us: Option<i64>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum KafkaIsolation {
    #[default]
    ReadUncommitted,
    /// Committed transactions only, up to the last stable offset.
    ReadCommitted,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaConsumeInput {
    pub conn_id: String,
    pub stream_id: String,
    pub topic: String,
    /// The partitions read; every one when absent (`offsets` names its own).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub partitions: Option<Vec<i32>>,
    pub start: KafkaConsumeStart,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub end: Option<KafkaConsumeEnd>,
    /// Keep reading new messages after the end there was at the start.
    pub follow: bool,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub isolation: Option<KafkaIsolation>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub decode: Option<DecodeOptions>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub filter: Option<Filter>,
    /// The filter's jq time limit per message, in milliseconds (0.5 to 30 s; 1 s when absent).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub jq_timeout_ms: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub max_scan: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub limit: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum KafkaOffsetsAt {
    Earliest,
    Latest,
    Time,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaOffsetsInput {
    pub conn_id: String,
    pub topic: String,
    pub at: KafkaOffsetsAt,
    /// `time`: microseconds since the epoch.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub time_us: Option<i64>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaOffsetAt {
    pub partition: i32,
    /// Absent for a time with no message at or after it, or a partition without a leader.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub offset: Option<i64>,
    /// The found message's time, microseconds since the epoch (for a time only).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timestamp_us: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGetMessageInput {
    pub conn_id: String,
    pub topic: String,
    pub partition: i32,
    #[ts(type = "number")]
    pub offset: i64,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub decode: Option<DecodeOptions>,
}

// ---- Offsets ---------------------------------------------------------------------------------

fn invalid(field: &str, message: impl Into<String>) -> ToolError {
    ToolError::invalid(TOOL, field, message)
}

fn ms_of(field: &str, time_us: Option<i64>) -> Result<i64, ToolError> {
    match time_us {
        Some(t) if t >= 0 => Ok(t / 1000),
        _ => Err(invalid(field, "a time is required")),
    }
}

/// Each partition's offset at the earliest, the latest or a time, by partition.
pub async fn topic_offsets(
    cluster: &Cluster,
    input: &KafkaOffsetsInput,
) -> Result<Vec<KafkaOffsetAt>, ToolError> {
    let topic = one_topic(cluster, &input.topic).await?;
    let timestamp = match input.at {
        KafkaOffsetsAt::Earliest => EARLIEST,
        KafkaOffsetsAt::Latest => LATEST,
        KafkaOffsetsAt::Time => ms_of("timeUs", input.time_us)?,
    };
    let found = offsets_at(cluster, std::slice::from_ref(&topic), timestamp, false).await?;
    let mut out: Vec<KafkaOffsetAt> = topic
        .partitions
        .iter()
        .map(|p| {
            let at = found.get(&(input.topic.clone(), p.partition_index));
            KafkaOffsetAt {
                partition: p.partition_index,
                offset: at.map(|(o, _)| *o).filter(|o| *o >= 0),
                timestamp_us: at
                    .filter(|(o, t)| input.at == KafkaOffsetsAt::Time && *o >= 0 && *t >= 0)
                    .map(|(_, t)| t * 1000),
            }
        })
        .collect();
    out.sort_by_key(|o| o.partition);
    Ok(out)
}

/// How many of the last `n` messages each partition gives: shares by message count, the rest
/// to the largest remainders, never more than a partition holds.
pub fn spread(n: u64, counts: &BTreeMap<i32, i64>) -> BTreeMap<i32, i64> {
    let total: u128 = counts.values().map(|c| (*c).max(0) as u128).sum();
    if total <= u128::from(n) {
        return counts.iter().map(|(p, c)| (*p, (*c).max(0))).collect();
    }
    let n = u128::from(n);
    let mut out: BTreeMap<i32, i64> = BTreeMap::new();
    let mut rest: Vec<(u128, i32)> = Vec::new();
    let mut given: u128 = 0;
    for (p, c) in counts {
        let c = (*c).max(0) as u128;
        let share = n * c / total;
        given += share;
        out.insert(*p, share as i64);
        rest.push((n * c % total, *p));
    }
    rest.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.cmp(&b.1)));
    for (_, p) in rest.into_iter().take((n - given) as usize) {
        *out.entry(p).or_default() += 1;
    }
    out
}

// ---- Consume ---------------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct Part {
    leader: i32,
    next: i64,
    /// The first offset not read (the end at the start, or after `end.offset`).
    stop: Option<i64>,
    done: bool,
}

/// A consume as a pull source (spec §2.5): one Fetch per leader per batch.
pub struct Consume {
    cluster: Cluster,
    topic: MetadataResponseTopic,
    name: String,
    parts: BTreeMap<i32, Part>,
    follow: bool,
    committed: bool,
    end_us: Option<i64>,
}

impl Consume {
    /// Plans a consume: the partitions, where each starts and where it stops.
    pub async fn plan(cluster: &Cluster, input: &KafkaConsumeInput) -> Result<Consume, ToolError> {
        let cluster = cluster.fork();
        let topic = one_topic(&cluster, &input.topic).await?;
        let committed = input.isolation == Some(KafkaIsolation::ReadCommitted);
        let name = input.topic.clone();
        let all: BTreeMap<i32, i32> = topic
            .partitions
            .iter()
            .map(|p| (p.partition_index, p.leader_id.0))
            .collect();
        let given = (input.start.from == KafkaConsumeFrom::Offsets)
            .then(|| input.start.offsets.clone().unwrap_or_default());
        let chosen: Vec<i32> = match (&given, &input.partitions) {
            (Some(offsets), _) => offsets.iter().map(|o| o.partition).collect(),
            (None, Some(list)) if !list.is_empty() => list.clone(),
            _ => all.keys().copied().collect(),
        };
        if chosen.is_empty() {
            return Err(invalid(
                "start.offsets",
                "give an offset for at least one partition",
            ));
        }
        for p in &chosen {
            match all.get(p) {
                None => {
                    return Err(invalid(
                        "partitions",
                        format!("{name} has no partition {p}"),
                    ));
                }
                Some(leader) if *leader < 0 => {
                    return Err(ToolError::new(
                        ToolErrorKind::Remote,
                        TOOL,
                        format!("partition {p} of {name} has no leader; read the others"),
                    ));
                }
                Some(_) => {}
            }
        }
        let slice = std::slice::from_ref(&topic);
        let low = offsets_at(&cluster, slice, EARLIEST, false).await?;
        let high = offsets_at(&cluster, slice, LATEST, committed).await?;
        let ends = |p: i32| -> Result<(i64, i64), ToolError> {
            let key = (name.clone(), p);
            match (low.get(&key), high.get(&key)) {
                (Some((l, _)), Some((h, _))) => Ok((*l, *h)),
                _ => Err(ToolError::new(
                    ToolErrorKind::Remote,
                    TOOL,
                    format!("the leader of partition {p} of {name} did not give its offsets"),
                )),
            }
        };
        let mut starts: BTreeMap<i32, i64> = BTreeMap::new();
        match input.start.from {
            KafkaConsumeFrom::Earliest => {
                for p in &chosen {
                    starts.insert(*p, ends(*p)?.0);
                }
            }
            KafkaConsumeFrom::Latest => {
                for p in &chosen {
                    starts.insert(*p, ends(*p)?.1);
                }
            }
            KafkaConsumeFrom::LatestN => {
                let n = input.start.n.unwrap_or(DEFAULT_LATEST_N);
                let mut counts = BTreeMap::new();
                for p in &chosen {
                    let (l, h) = ends(*p)?;
                    counts.insert(*p, h - l);
                }
                for (p, take) in spread(n, &counts) {
                    starts.insert(p, ends(p)?.1 - take);
                }
            }
            KafkaConsumeFrom::Offset => {
                let offset = input
                    .start
                    .offset
                    .filter(|o| *o >= 0)
                    .ok_or_else(|| invalid("start.offset", "an offset from 0"))?;
                for p in &chosen {
                    let (l, h) = ends(*p)?;
                    starts.insert(*p, offset.clamp(l, h));
                }
            }
            KafkaConsumeFrom::Offsets => {
                for o in given.iter().flatten() {
                    if o.offset < 0 {
                        return Err(invalid("start.offsets", "offsets start at 0"));
                    }
                    let (l, h) = ends(o.partition)?;
                    starts.insert(o.partition, o.offset.clamp(l, h));
                }
            }
            KafkaConsumeFrom::Time => {
                let at = ms_of("start.timeUs", input.start.time_us)?;
                let found = offsets_at(&cluster, slice, at, committed).await?;
                for p in &chosen {
                    let (_, h) = ends(*p)?;
                    let o = found
                        .get(&(name.clone(), *p))
                        .map(|(o, _)| *o)
                        .filter(|o| *o >= 0)
                        .unwrap_or(h);
                    starts.insert(*p, o);
                }
            }
        }
        let end = input.end.clone().unwrap_or_default();
        if end.offset.is_some_and(|o| o < 0) {
            return Err(invalid("end.offset", "offsets start at 0"));
        }
        let end_us = match end.time_us {
            Some(t) if t < 0 => return Err(invalid("end.timeUs", "a time after 1970")),
            t => t,
        };
        let mut parts = BTreeMap::new();
        for (p, next) in starts {
            let (_, h) = ends(p)?;
            let after_end = end.offset.map(|o| o + 1);
            let stop = match (input.follow, after_end) {
                (true, stop) => stop,
                (false, Some(e)) => Some(e.min(h)),
                (false, None) => Some(h),
            };
            parts.insert(
                p,
                Part {
                    leader: all[&p],
                    next,
                    stop,
                    done: stop.is_some_and(|s| next >= s),
                },
            );
        }
        Ok(Consume {
            cluster,
            topic,
            name,
            parts,
            follow: input.follow,
            committed,
            end_us,
        })
    }

    /// Puts partitions whose offset fell out of the log back inside it: at the log start when
    /// below it (retention), at the end when above it (a log cut below us).
    async fn back_in_range(&mut self, ids: &[i32]) -> Result<(), ToolError> {
        let slice = std::slice::from_ref(&self.topic);
        let low = offsets_at(&self.cluster, slice, EARLIEST, false).await?;
        let high = offsets_at(&self.cluster, slice, LATEST, self.committed).await?;
        for id in ids {
            let key = (self.name.clone(), *id);
            if let (Some(part), Some((l, _)), Some((h, _))) =
                (self.parts.get_mut(id), low.get(&key), high.get(&key))
            {
                part.next = part.next.clamp(*l, (*h).max(*l));
                if part.stop.is_some_and(|s| part.next >= s) {
                    part.done = true;
                }
            }
        }
        Ok(())
    }

    /// Looks the leaders up again (after a broker said it is not the leader).
    async fn refresh_leaders(&mut self) -> Result<(), ToolError> {
        let topic = one_topic(&self.cluster, &self.name).await?;
        for p in &topic.partitions {
            if let Some(part) = self.parts.get_mut(&p.partition_index) {
                part.leader = p.leader_id.0;
            }
        }
        self.topic = topic;
        Ok(())
    }

    fn wait_ms(&self) -> i32 {
        if !self.follow {
            return 0;
        }
        // Well inside the request timeout, or the wait itself would time out.
        let most = self.cluster.timeout() / 3;
        i32::try_from(FOLLOW_WAIT.min(most).as_millis()).unwrap_or(1000)
    }

    fn request(&self, partitions: &[(i32, i64)]) -> FetchRequest {
        FetchRequest::default()
            .with_max_wait_ms(self.wait_ms())
            .with_min_bytes(1)
            .with_max_bytes(FETCH_MAX_BYTES)
            .with_isolation_level(i8::from(self.committed))
            .with_topics(vec![
                FetchTopic::default()
                    .with_topic(topic_name(&self.name))
                    .with_topic_id(self.topic.topic_id)
                    .with_partitions(
                        partitions
                            .iter()
                            .map(|(p, offset)| {
                                FetchPartition::default()
                                    .with_partition(*p)
                                    .with_fetch_offset(*offset)
                                    .with_partition_max_bytes(PARTITION_MAX_BYTES)
                            })
                            .collect(),
                    ),
            ])
    }

    /// Takes one partition's answer, decompressing no more than `budget` allows.
    fn take(
        &mut self,
        data: PartitionData,
        budget: &mut usize,
        out: &mut Vec<Message>,
    ) -> Result<Taken, ToolError> {
        let id = data.partition_index;
        let Some(part) = self.parts.get_mut(&id) else {
            return Ok(Taken::Read);
        };
        match data.error_code {
            0 => {}
            // OFFSET_OUT_OF_RANGE: retention removed them, or the log was cut below us.
            1 => return Ok(Taken::OutOfRange(id)),
            // UNKNOWN_TOPIC_OR_PARTITION, LEADER_NOT_AVAILABLE, NOT_LEADER_OR_FOLLOWER,
            // FENCED_LEADER_EPOCH, UNKNOWN_LEADER_EPOCH, UNKNOWN_TOPIC_ID.
            3 | 5 | 6 | 74 | 75 | 100 => return Ok(Taken::Moved),
            code => check(code, &format!("{} partition {id}", self.name), None)?,
        };
        let found = data.records.map(batches).unwrap_or_default();
        let end = if self.committed {
            data.last_stable_offset
        } else {
            data.high_watermark
        };
        if found.is_empty() && !self.follow && end >= 0 && end <= part.next {
            part.done = true;
            return Ok(Taken::Read);
        }
        let mut aborted = Aborted::new(data.aborted_transactions.as_deref());
        read(
            &self.name,
            id,
            part,
            self.end_us,
            &mut aborted,
            found,
            budget,
            out,
        )?;
        Ok(Taken::Read)
    }
}

/// What a partition's answer asks for next.
enum Taken {
    Read,
    /// Its leader must be looked up again.
    Moved,
    /// Its offset is out of the log's range now.
    OutOfRange(i32),
}

/// Reads a partition's batches from `part.next`, one at a time, while `budget` (decompressed
/// bytes of this round) lasts: it stops at a batch boundary, and the next round goes on there.
#[allow(clippy::too_many_arguments)]
fn read(
    name: &str,
    id: i32,
    part: &mut Part,
    end_us: Option<i64>,
    aborted: &mut Aborted,
    found: Vec<super::records::Batch>,
    budget: &mut usize,
    out: &mut Vec<Message>,
) -> Result<(), ToolError> {
    'batches: for batch in found {
        if batch.next_offset <= part.next {
            continue;
        }
        if *budget == 0 {
            break;
        }
        let next_offset = batch.next_offset;
        let records = batch.records().map_err(|why| {
            ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!("{name} partition {id}: {why}"),
            )
        })?;
        let size: usize = records
            .iter()
            .map(|r| {
                r.value.as_ref().map_or(0, |v| v.len()) + r.key.as_ref().map_or(0, |k| k.len())
            })
            .sum();
        *budget = budget.saturating_sub(size.max(1));
        for record in records {
            if record.offset < part.next || !aborted.keep(&record) {
                continue;
            }
            let past_time = end_us.is_some_and(|e| record.timestamp * 1000 > e);
            if part.stop.is_some_and(|s| record.offset >= s) || past_time {
                part.done = true;
                break 'batches;
            }
            out.push(message(name, id, record));
        }
        part.next = part.next.max(next_offset);
    }
    if part.stop.is_some_and(|s| part.next >= s) {
        part.done = true;
    }
    Ok(())
}

impl PullSource for Consume {
    async fn next(&mut self) -> Result<Option<Vec<Message>>, ToolError> {
        let mut moves = 0;
        let mut idle = 0;
        loop {
            let before: Vec<(i64, bool)> = self.parts.values().map(|p| (p.next, p.done)).collect();
            let mut by_leader: BTreeMap<i32, Vec<(i32, i64)>> = BTreeMap::new();
            for (p, part) in &self.parts {
                if !part.done {
                    by_leader
                        .entry(part.leader)
                        .or_default()
                        .push((*p, part.next));
                }
            }
            if by_leader.is_empty() {
                return Ok(None);
            }
            let this = &*self;
            let answers =
                futures_util::future::join_all(by_leader.iter().map(|(leader, parts)| {
                    let request = this.request(parts);
                    async move { this.cluster.at(*leader, &request).await }
                }))
                .await;
            let mut out = Vec::new();
            let mut moved = false;
            let mut out_of_range = Vec::new();
            let mut budget = ROUND_BYTES;
            for answer in answers {
                let answer = match answer {
                    Ok(a) => a,
                    // A broker gone: its partitions may have a new leader.
                    Err(e) if e.kind == ToolErrorKind::Connect && moves < LEADER_RETRIES => {
                        moved = true;
                        continue;
                    }
                    Err(e) => return Err(e),
                };
                check(answer.error_code, "Fetch", None)?;
                // Once the budget is spent, the rest waits for the next round.
                for data in answer.responses.into_iter().flat_map(|t| t.partitions) {
                    if budget == 0 {
                        break;
                    }
                    match self.take(data, &mut budget, &mut out)? {
                        Taken::Read => {}
                        Taken::Moved => moved = true,
                        Taken::OutOfRange(p) => out_of_range.push(p),
                    }
                }
            }
            if !out_of_range.is_empty() {
                self.back_in_range(&out_of_range).await?;
                tokio::time::sleep(Duration::from_millis(200)).await;
            }
            if moved {
                moves += 1;
                if moves > LEADER_RETRIES {
                    return Err(ToolError::new(
                        ToolErrorKind::Remote,
                        TOOL,
                        format!("the leaders of {} keep moving; try again", self.name),
                    ));
                }
                tokio::time::sleep(Duration::from_millis(200 * u64::from(moves))).await;
                self.refresh_leaders().await?;
            }
            if !out.is_empty() {
                return Ok(Some(out));
            }
            let after: Vec<(i64, bool)> = self.parts.values().map(|p| (p.next, p.done)).collect();
            if !self.follow && !moved && before == after {
                idle += 1;
                if idle >= IDLE_ROUNDS {
                    return Ok(None);
                }
            } else {
                idle = 0;
            }
        }
    }
}

/// The record at `offset` of a partition, whole; `None` when there is none (deleted, compacted
/// away, or a transaction marker).
pub async fn get(
    cluster: &Cluster,
    input: &KafkaGetMessageInput,
) -> Result<Option<Message>, ToolError> {
    if input.offset < 0 {
        return Err(invalid("offset", "offsets start at 0"));
    }
    let topic = one_topic(cluster, &input.topic).await?;
    let leader = topic
        .partitions
        .iter()
        .find(|p| p.partition_index == input.partition)
        .map(|p| p.leader_id.0)
        .ok_or_else(|| {
            invalid(
                "partition",
                format!("{} has no partition {}", input.topic, input.partition),
            )
        })?;
    let request = FetchRequest::default()
        .with_max_wait_ms(0)
        .with_min_bytes(1)
        .with_topics(vec![
            FetchTopic::default()
                .with_topic(topic_name(&input.topic))
                .with_topic_id(topic.topic_id)
                .with_partitions(vec![
                    FetchPartition::default()
                        .with_partition(input.partition)
                        .with_fetch_offset(input.offset)
                        .with_partition_max_bytes(PARTITION_MAX_BYTES),
                ]),
        ]);
    let answer = cluster.at(leader, &request).await?;
    check(answer.error_code, "Fetch", None)?;
    for data in answer.responses.into_iter().flat_map(|t| t.partitions) {
        if data.error_code == 1 {
            return Ok(None);
        }
        check(
            data.error_code,
            &format!("{} partition {}", input.topic, input.partition),
            None,
        )?;
        for batch in data.records.map(batches).unwrap_or_default() {
            if batch.next_offset <= input.offset {
                continue;
            }
            let records = batch
                .records()
                .map_err(|why| ToolError::new(ToolErrorKind::Remote, TOOL, why))?;
            return Ok(records
                .into_iter()
                .find(|r| r.offset == input.offset && !r.control)
                .map(|r| message(&input.topic, input.partition, r)));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::{Bytes, BytesMut};
    use kafka_protocol::records::{
        Compression, Record, RecordBatchEncoder, RecordEncodeOptions, TimestampType,
    };

    /// Batches of one record each, `size` zero bytes, zstd: a few KiB that grow to MiBs.
    fn zeros(count: i64, size: usize) -> Bytes {
        let mut buf = BytesMut::new();
        for offset in 0..count {
            let record = Record {
                transactional: false,
                control: false,
                delete_horizon: false,
                partition_leader_epoch: 0,
                producer_id: -1,
                producer_epoch: -1,
                timestamp_type: TimestampType::Creation,
                offset,
                sequence: offset as i32,
                timestamp: 0,
                key: None,
                value: Some(Bytes::from(vec![0u8; size])),
                headers: Default::default(),
            };
            let options = RecordEncodeOptions {
                version: 2,
                compression: Compression::Zstd,
            };
            RecordBatchEncoder::encode(&mut buf, [&record], &options).unwrap();
        }
        buf.freeze()
    }

    #[test]
    fn a_round_decompresses_no_more_than_its_budget_and_the_next_goes_on_from_there() {
        let data = zeros(5, 4 << 20);
        assert!(data.len() < 64 << 10, "{} bytes", data.len());
        let mut part = Part {
            leader: 0,
            next: 0,
            stop: Some(5),
            done: false,
        };
        let mut rounds = Vec::new();
        while !part.done {
            let mut budget = ROUND_BYTES;
            let mut out = Vec::new();
            let mut aborted = Aborted::default();
            read(
                "t",
                0,
                &mut part,
                None,
                &mut aborted,
                batches(data.clone()),
                &mut budget,
                &mut out,
            )
            .unwrap();
            rounds.push(out.iter().map(|m| m.offset.unwrap()).collect::<Vec<_>>());
        }
        // 8 MiB a round: two 4 MiB records, then the next round from where it stopped.
        assert_eq!(rounds, [vec![0, 1], vec![2, 3], vec![4]]);
    }

    #[test]
    fn latest_n_is_spread_by_message_count() {
        let counts: BTreeMap<i32, i64> = [(0, 100), (1, 300), (2, 0)].into();
        assert_eq!(spread(40, &counts), [(0, 10), (1, 30), (2, 0)].into());
        // The rest goes to the largest remainders: 10 of 3 equal partitions is 4, 3, 3.
        let even: BTreeMap<i32, i64> = [(0, 50), (1, 50), (2, 50)].into();
        assert_eq!(spread(10, &even), [(0, 4), (1, 3), (2, 3)].into());
        // Fewer messages than asked: all of them.
        assert_eq!(spread(500, &counts), counts);
        assert_eq!(spread(0, &counts), [(0, 0), (1, 0), (2, 0)].into());
    }
}
