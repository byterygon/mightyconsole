//! JetStream streams and consumers (Mightyconsole spec §6.3 to §6.5, TSK-85 batch 2).
//!
//! - `nats.js.streams.*`: list, info (with messages per subject when asked), create, update,
//!   purge (all, a subject, keep the newest n, below a sequence), delete; `browse` reads a stream
//!   through an ordered ephemeral consumer (no acks, inactive threshold 30 s) as a pull source of
//!   the messaging core, and stops at the last sequence seen at the start unless it follows;
//!   `getMessage` is one whole message (direct get when the stream allows it).
//! - `nats.js.consumers.*`: list, info, create (pull or push, durable or ephemeral), delete.
//!
//! The JetStream API is called directly (`$JS.API.STREAM.*`, `$JS.API.CONSUMER.*`) so every call
//! answers the server's own error the same way: `NotFound`, `Conflict` when a stream or consumer
//! exists, `Invalid` with the field the server's description names, `Remote` otherwise.
//! Updates are applied on top of the stream's current configuration, so settings this screen does
//! not show (sources, mirror, the first sequence) are kept as they are.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Ctx, RegistryError, Router, rpc};
use async_nats::jetstream::consumer::{
    self, AckPolicy, DeliverPolicy, PriorityPolicy, ReplayPolicy,
};
use async_nats::jetstream::stream::{
    self, Compression, DiscardPolicy, RetentionPolicy, StorageType,
};
use futures_util::{FutureExt as _, StreamExt as _};
use message_codecs::filter::Filter;
use message_codecs::{DecodeOptions, Message, Target, TimestampKind};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use time::OffsetDateTime;
use ts_rs::TS;

use super::client::{LEVEL_2_12, LEVEL_2_14, NatsClient, headers_of, remote, subscribe_subject};
use super::{TOOL, handle};
use crate::core::messaging::decode_row;
use crate::core::messaging::record::MessageRecord;
use crate::core::messaging::tail::{self, BATCH_ROWS, Feed, PullSource, TailRequest, TailSummary};
use crate::core::{Empty, Hub, RemoteError, ToolError, ToolErrorKind, ToolResult};

/// Subjects a stream may list.
pub const MAX_STREAM_SUBJECTS: usize = 64;
/// The busiest subjects `info` returns, at most.
pub const SUBJECT_COUNTS: usize = 20;
/// Replicas a stream or consumer may ask for.
pub const MAX_REPLICAS: u32 = 5;
/// The least a TTL can be: NATS refuses less than a second (10165, checked on 2.12.15).
pub(super) const MIN_TTL_MS: u64 = 1000;
/// A non-durable consumer's inactive threshold when the form gives none.
pub const EPHEMERAL_INACTIVE: Duration = Duration::from_secs(300);

// ---- Wire types: streams ---------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsStorage {
    #[default]
    File,
    Memory,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsRetention {
    #[default]
    Limits,
    Interest,
    WorkQueue,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsDiscard {
    #[default]
    Old,
    New,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsCompression {
    #[default]
    None,
    S2,
}

/// A stream this one mirrors or sources from (read only here: spec §6.6, "later").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamSource {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub filter_subject: Option<String>,
    /// The other side's JetStream API prefix, for a source in another account or domain.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub external_api: Option<String>,
}

/// Messages are stored under `destination` instead of the subject they arrived on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsSubjectTransform {
    pub source: String,
    pub destination: String,
}

/// Each stored message is also published on `destination`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsRepublish {
    pub source: String,
    pub destination: String,
    pub headers_only: bool,
}

/// The cluster and server tags a stream is placed on.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsPlacement {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cluster: Option<String>,
    pub tags: Vec<String>,
}

/// A stream's configuration as the form edits it (spec §6.3, Stream form). Limits are absent
/// when there is none. `sealed`, `mirror` and `sources` are read only: `update` keeps the
/// server's values.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamConfig {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    pub subjects: Vec<String>,
    pub storage: NatsStorage,
    pub retention: NatsRetention,
    pub discard: NatsDiscard,
    /// With `discard: new`: the per-subject limit refuses new messages too.
    pub discard_new_per_subject: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_messages: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_bytes: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_age_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_message_size: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_messages_per_subject: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_consumers: Option<i32>,
    pub replicas: u32,
    /// The server's default (2 minutes) when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub duplicate_window_ms: Option<u64>,
    pub allow_direct: bool,
    pub allow_rollup: bool,
    pub deny_delete: bool,
    pub deny_purge: bool,
    /// Messages may carry their own `Nats-TTL` (NATS 2.11). The server refuses to turn it off
    /// again (10052), so the form says so before it is turned on (DOC-21 OQ 144).
    pub allow_message_ttl: bool,
    /// How long a delete marker stays when a TTL removes a subject's last message, at least 1 s;
    /// absent: no marker.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub subject_delete_marker_ttl_ms: Option<u64>,
    /// Counters (`allow_msg_counter`, NATS 2.12): only at create (DOC-21 §6.8.3).
    pub allow_counter: bool,
    /// Message schedules (`allow_msg_schedules`, NATS 2.12): never off again (§6.8.4).
    pub allow_schedules: bool,
    /// Atomic batch publish (`allow_atomic`, NATS 2.12).
    pub allow_atomic: bool,
    /// Batch publish, fast ingest (`allow_batched`, NATS 2.14): shown and kept, not used to
    /// publish (OQ 161). NATS 2.12 refuses the field (10025), so it is sent only when on.
    pub allow_batched: bool,
    pub compression: NatsCompression,
    /// Labels for people and tools. The server adds `_nats.*` keys: they are shown, never sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub metadata: Option<BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub subject_transform: Option<NatsSubjectTransform>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub republish: Option<NatsRepublish>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub placement: Option<NatsPlacement>,
    /// The most inactive threshold a consumer of this stream may ask, and its default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub consumer_inactive_threshold_ms: Option<u64>,
    /// The most max ack pending a consumer of this stream may ask, and its default. -1: no
    /// limit. Absent: the server's default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub consumer_max_ack_pending: Option<i64>,
    /// Only when creating: the server accepts a change and ignores it (DOC-21 OQ 148).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub first_sequence: Option<u64>,
    pub sealed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mirror: Option<NatsStreamSource>,
    pub sources: Vec<NatsStreamSource>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamState {
    pub messages: u64,
    pub bytes: u64,
    pub first_sequence: u64,
    /// Microseconds since the epoch; absent for an empty stream.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub first_us: Option<i64>,
    pub last_sequence: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_us: Option<i64>,
    pub consumers: u64,
    pub subjects: u64,
    /// Messages deleted inside the range (interior gaps).
    pub deleted: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsPeer {
    pub name: String,
    pub current: bool,
    pub offline: bool,
    /// Operations behind the leader.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lag: Option<u64>,
    /// Since it was last heard from, in milliseconds.
    pub active_ms: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsClusterInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub leader: Option<String>,
    /// The other peers (the leader is not one of them).
    pub replicas: Vec<NatsPeer>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsSourceState {
    pub name: String,
    /// Messages behind the origin.
    pub lag: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub active_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub filter_subject: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsSubjectCount {
    pub subject: String,
    pub messages: u64,
}

/// A stream's configuration and state (spec §6.5, `StreamInfo`).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamInfo {
    pub config: NatsStreamConfig,
    pub created_us: i64,
    pub state: NatsStreamState,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cluster: Option<NatsClusterInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mirror: Option<NatsSourceState>,
    pub sources: Vec<NatsSourceState>,
    /// The busiest subjects, at most 20, when `subjectCounts` was asked; empty otherwise.
    pub subject_counts: Vec<NatsSubjectCount>,
    /// The messages on the subjects `subjectsFilter` names, each subject once (DOC-21 Open
    /// question 136). Absent when none was asked, or when the server pages its answer or a read
    /// failed: the screen then draws no share of the stream.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub filtered_messages: Option<u64>,
}

/// One line of the stream list (spec §6.5, `StreamSummary`).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamSummary {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    pub subjects: Vec<String>,
    pub messages: u64,
    pub bytes: u64,
    pub consumers: u64,
    pub created_us: i64,
    pub storage: NatsStorage,
    pub retention: NatsRetention,
    pub sealed: bool,
    /// Whether a message may carry `Nats-TTL`: the Publish tab shows its TTL field only then.
    pub allow_message_ttl: bool,
    /// The NATS 2.12 and 2.14 switches, as in `NatsStreamConfig` (DOC-21 §6.8.8).
    pub allow_counter: bool,
    pub allow_schedules: bool,
    pub allow_atomic: bool,
    pub allow_batched: bool,
    /// The stream it mirrors.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mirror: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamsListInput {
    pub conn_id: String,
    /// Only streams that take this subject.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamInfoInput {
    pub conn_id: String,
    pub stream: String,
    /// Also count the messages per subject (the busiest 20).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject_counts: Option<bool>,
    /// Also count the messages on these subjects (a consumer's filter; wildcards allowed).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subjects_filter: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamConfigInput {
    pub conn_id: String,
    pub config: NatsStreamConfig,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamInput {
    pub conn_id: String,
    pub stream: String,
}

/// What a purge removes: everything, one subject, all but the newest `keep`, or every message
/// below `upToSequence` (that one stays). `subject` combines with either of the others.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamPurgeInput {
    pub conn_id: String,
    pub stream: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub keep: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub up_to_sequence: Option<u64>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamPurgeOutput {
    pub purged: u64,
}

/// Where a browse starts.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsBrowseFrom {
    First,
    /// The last `n` sequences of the stream.
    Last,
    Sequence,
    Time,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsBrowseStart {
    pub from: NatsBrowseFrom,
    /// `last`: how many sequences back (1 when absent).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub n: Option<u64>,
    /// `sequence`: the first sequence read.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sequence: Option<u64>,
    /// `time`: the first message stored at or after it, microseconds since the epoch.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub time_us: Option<i64>,
}

/// Where a browse stops (the last message read is the one at or before it).
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsBrowseEnd {
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sequence: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub time_us: Option<i64>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsBrowseInput {
    pub conn_id: String,
    pub stream_id: String,
    pub stream: String,
    pub start: NatsBrowseStart,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub end: Option<NatsBrowseEnd>,
    /// Only messages on this subject or pattern.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
    /// Keep reading new messages after the last one there was at the start.
    pub follow: bool,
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

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsGetMessageInput {
    pub conn_id: String,
    pub stream: String,
    pub sequence: u64,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub decode: Option<DecodeOptions>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamStepDownInput {
    pub conn_id: String,
    pub stream: String,
    /// The server that should lead next; absent: any current replica.
    #[serde(default)]
    #[ts(optional)]
    pub preferred: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsStreamRemovePeerInput {
    pub conn_id: String,
    pub stream: String,
    /// A server of the stream's cluster, as `cluster.leader` and `cluster.replicas` name it.
    pub peer: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsDeleteMessageInput {
    pub conn_id: String,
    pub stream: String,
    pub sequence: u64,
}

// ---- Wire types: consumers -------------------------------------------------------------------

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsDeliverFrom {
    #[default]
    All,
    Last,
    New,
    ByStartSequence,
    ByStartTime,
    LastPerSubject,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsAckPolicy {
    #[default]
    Explicit,
    All,
    None,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsReplayPolicy {
    #[default]
    Instant,
    Original,
}

/// How a pull consumer shares its messages between the pulls of a priority group (NATS 2.11+).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsPriorityPolicy {
    /// A pull can ask for messages only when many wait.
    Overflow,
    /// One pull client gets the messages; the others wait for its pin.
    PinnedClient,
    /// NATS 2.12+. The forms do not offer it; a consumer that has it keeps it.
    Prioritized,
}

/// A priority group's state, as the server reports it.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsPriorityGroup {
    pub group: String,
    /// The `Nats-Pin-Id` of the pinned client; absent while nobody is pinned.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pinned_client_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pinned_since_us: Option<i64>,
}

/// A consumer's configuration (spec §6.3, Consumer). A push consumer has a `deliverSubject`;
/// without one it is a pull consumer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerConfig {
    pub name: String,
    /// Durable consumers stay; the others go after `inactiveThresholdMs` without a client.
    pub durable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
    pub filter_subjects: Vec<String>,
    pub deliver: NatsDeliverFrom,
    /// `byStartSequence`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_sequence: Option<u64>,
    /// `byStartTime`, microseconds since the epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub start_time_us: Option<i64>,
    pub ack_policy: NatsAckPolicy,
    pub ack_wait_ms: u64,
    /// Absent: no limit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_deliver: Option<i64>,
    /// -1: no limit. Absent: the server's default (1,000, or the stream's consumer limit).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_ack_pending: Option<i64>,
    /// Pull: pull requests that may wait at once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub max_waiting: Option<i64>,
    pub replay: NatsReplayPolicy,
    /// Push: where the server sends the messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deliver_subject: Option<String>,
    /// Push: the queue group that shares them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deliver_group: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub inactive_threshold_ms: Option<u64>,
    pub headers_only: bool,
    /// The stream's replica count when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub replicas: Option<u32>,
    /// Paused until this time, microseconds since the epoch. Read only: the create and edit
    /// forms do not send it, `nats.js.consumers.pause` sets it (DOC-21 OQ 140).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pause_until_us: Option<i64>,
    /// The wait before each redelivery, in order; the last one repeats. Needs `maxDeliver` above
    /// the number of steps (server error 10116). Empty: the ack wait.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub backoff_ms: Option<Vec<u64>>,
    /// Labels for people and tools. The server adds `_nats.*` keys: they are shown, never sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub metadata: Option<BTreeMap<String, String>>,
    /// Pull only. Absent: no priority groups.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub priority_policy: Option<NatsPriorityPolicy>,
    /// The groups a pull names; at least one with a policy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub priority_groups: Option<Vec<String>>,
    /// Pinned client: how long it may go without pulling. Absent: the server's 2 minutes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub priority_timeout_ms: Option<u64>,
}

/// A consumer sequence and the stream sequence it stands for.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsSequencePair {
    pub consumer: u64,
    pub stream: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_active_us: Option<i64>,
}

/// A consumer's configuration and state (spec §6.5, `ConsumerInfo`).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerInfo {
    pub stream: String,
    pub name: String,
    pub created_us: i64,
    pub config: NatsConsumerConfig,
    /// The last message delivered.
    pub delivered: NatsSequencePair,
    /// Every message up to here is acknowledged.
    pub ack_floor: NatsSequencePair,
    /// Messages not delivered yet.
    pub num_pending: u64,
    /// Delivered and not acknowledged.
    pub num_ack_pending: u64,
    pub num_redelivered: u64,
    /// Pull requests waiting.
    pub num_waiting: u64,
    /// Push: a client listens on the deliver subject.
    pub push_bound: bool,
    pub paused: bool,
    /// While paused: the time left, in milliseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pause_remaining_ms: Option<u64>,
    /// NATS 2.12 reports the first group only: it keeps one pin per consumer.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub priority_groups: Option<Vec<NatsPriorityGroup>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cluster: Option<NatsClusterInfo>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerInput {
    pub conn_id: String,
    pub stream: String,
    pub consumer: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerUnpinInput {
    pub conn_id: String,
    pub stream: String,
    pub consumer: String,
    /// One of the consumer's priority groups.
    pub group: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerPauseInput {
    pub conn_id: String,
    pub stream: String,
    pub consumer: String,
    /// When delivery starts again, microseconds since the epoch; in the future.
    pub until_us: i64,
}

/// Where a consumer starts again after a reset (DOC-21 §6.8.7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsResetTo {
    /// Back to the ack floor: what is not acknowledged is delivered again.
    AckFloor,
    /// `sequence` is the next message delivered.
    Sequence,
    /// The stream's last sequence plus one: nothing waiting is delivered.
    End,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerResetInput {
    pub conn_id: String,
    pub stream: String,
    pub consumer: String,
    pub to: NatsResetTo,
    /// With `to: sequence`: from 1.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sequence: Option<u64>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerResetOutput {
    /// The consumer after the reset: consumer sequences start again from 1.
    pub consumer: NatsConsumerInfo,
    /// The next stream sequence it delivers.
    pub reset_seq: u64,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsConsumerCreateInput {
    pub conn_id: String,
    pub stream: String,
    pub config: NatsConsumerConfig,
}

// ---- The JetStream API -----------------------------------------------------------------------

/// The error a JetStream API call answers with.
#[derive(Debug, Clone, Default, Deserialize)]
pub(super) struct ApiError {
    #[serde(default)]
    code: u16,
    #[serde(default)]
    pub(super) err_code: u32,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
pub(super) enum ApiResponse<T> {
    Err { error: ApiError },
    Ok(T),
}

/// Server error codes this module answers specially (nats-server `server/errors.json`).
mod code {
    pub const INSUFFICIENT_RESOURCES: u32 = 10023;
    pub const CONSUMER_NOT_FOUND: u32 = 10014;
    pub const CONSUMER_NAME_EXIST: u32 = 10013;
    pub const MESSAGE_NOT_FOUND: u32 = 10037;
    pub const STREAM_INVALID_CONFIG: u32 = 10052;
    pub const STREAM_NAME_EXIST: u32 = 10058;
    pub const STREAM_NOT_FOUND: u32 = 10059;
    pub const STREAM_SUBJECT_OVERLAP: u32 = 10065;
    pub const JETSTREAM_NOT_ENABLED_FOR_ACCOUNT: u32 = 10039;
    pub const JETSTREAM_NOT_ENABLED: u32 = 10076;
    pub const CONSUMER_ALREADY_EXISTS: u32 = 10148;
    /// `CONSUMER.RESET` refused: a sequence the deliver policy or start sequence does not allow.
    pub const CONSUMER_INVALID_RESET: u32 = 10204;
}

/// The form field a server's description is about, when it names one.
fn field_of(description: &str) -> Option<&'static str> {
    let d = description.to_ascii_lowercase();
    let rules: &[(&[&str], &str)] = &[
        // NATS 2.14.10's words (10052): "counter stream cannot use message TTLs", "can not change
        // message counter setting", "message schedules can not be disabled".
        (&["counter"], "allowCounter"),
        (&["message schedul"], "allowSchedules"),
        (&["transform"], "subjectTransform"),
        (&["republish"], "republish"),
        (&["metadata"], "metadata"),
        (&["first seq"], "firstSequence"),
        (&["inactive"], "consumerInactiveThresholdMs"),
        (&["ack pending"], "consumerMaxAckPending"),
        (&["delete marker"], "subjectDeleteMarkerTtlMs"),
        (&["ttl"], "allowMessageTtl"),
        (&["subject"], "subjects"),
        (&["replica", "peer"], "replicas"),
        (&["placement"], "placement"),
        (
            &["max bytes", "max_bytes", "storage resources", "bytes"],
            "maxBytes",
        ),
        (&["max age", "max_age"], "maxAgeMs"),
        (&["duplicate"], "duplicateWindowMs"),
        (&["message size", "max_msg_size"], "maxMessageSize"),
        (
            &["per subject", "max_msgs_per_subject"],
            "maxMessagesPerSubject",
        ),
        (&["max messages", "max_msgs"], "maxMessages"),
        (&["max consumers"], "maxConsumers"),
        (&["retention"], "retention"),
        (&["storage type", "storage"], "storage"),
        (&["discard"], "discard"),
        (&["compression"], "compression"),
        (&["deny delete"], "denyDelete"),
        (&["deny purge"], "denyPurge"),
        (&["direct"], "allowDirect"),
        (&["rollup"], "allowRollup"),
        (&["name"], "name"),
    ];
    rules
        .iter()
        .find(|(words, _)| words.iter().any(|w| d.contains(w)))
        .map(|(_, field)| *field)
}

/// "No suitable peers for placement" reads as the replicas; when the form places the stream, it is
/// the placement that cannot be met.
fn refused_placement(mut e: ToolError, c: &NatsStreamConfig) -> ToolError {
    if c.placement.is_some() && e.message.contains("placement") {
        e.field = Some("placement".into());
    }
    e
}

pub(super) fn api_error(what: &str, e: ApiError) -> ToolError {
    let remote = RemoteError {
        code: e.err_code.to_string(),
        name: None,
        detail: Some(e.description.clone()),
    };
    let text = if e.description.is_empty() {
        format!("{what}: the server answered {}", e.code)
    } else {
        e.description.clone()
    };
    let mut out = match e.err_code {
        code::STREAM_NOT_FOUND => ToolError::not_found(TOOL, "stream", text),
        code::CONSUMER_NOT_FOUND => ToolError::not_found(TOOL, "consumer", text),
        code::MESSAGE_NOT_FOUND => ToolError::not_found(TOOL, "message", text),
        code::STREAM_NAME_EXIST | code::CONSUMER_NAME_EXIST | code::CONSUMER_ALREADY_EXISTS => {
            let mut c = ToolError::new(ToolErrorKind::Conflict, TOOL, text);
            c.field = Some("name".into());
            c
        }
        code::STREAM_SUBJECT_OVERLAP => ToolError::invalid(TOOL, "subjects", text),
        code::CONSUMER_INVALID_RESET => ToolError::invalid(TOOL, "sequence", text),
        code::INSUFFICIENT_RESOURCES => {
            let field = field_of(&e.description).unwrap_or("maxBytes");
            ToolError::invalid(TOOL, field, text)
        }
        code::JETSTREAM_NOT_ENABLED | code::JETSTREAM_NOT_ENABLED_FOR_ACCOUNT => {
            ToolError::new(ToolErrorKind::Remote, TOOL, text)
        }
        _ if e.code == 400 || e.err_code == code::STREAM_INVALID_CONFIG => {
            match field_of(&e.description) {
                Some(field) => ToolError::invalid(TOOL, field, text),
                None => ToolError::new(ToolErrorKind::Invalid, TOOL, text),
            }
        }
        _ if e.code == 404 => ToolError::new(ToolErrorKind::NotFound, TOOL, text),
        _ => ToolError::new(ToolErrorKind::Remote, TOOL, text),
    };
    out.remote = Some(remote);
    out
}

/// One JetStream API call: `$JS.API.<subject>` (or the profile's prefix or domain).
pub(super) async fn api<T: DeserializeOwned, B: Serialize + ?Sized>(
    c: &NatsClient,
    what: &str,
    subject: String,
    body: &B,
) -> Result<T, ToolError> {
    use async_nats::jetstream::context::RequestErrorKind;
    let answer: ApiResponse<T> =
        c.jetstream
            .request(subject, body)
            .await
            .map_err(|e| {
                match e.kind() {
            RequestErrorKind::NoResponders => ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                "JetStream did not answer: it is not enabled on this server or for this account",
            )
            .with_remote(RemoteError {
                code: "no_responders".into(),
                name: None,
                detail: Some(e.to_string()),
            }),
            RequestErrorKind::TimedOut => {
                ToolError::new(ToolErrorKind::Remote, TOOL, format!("{what}: timed out"))
                    .with_remote(RemoteError {
                        code: "timeout".into(),
                        name: None,
                        detail: Some(e.to_string()),
                    })
                    .retryable(true)
            }
            RequestErrorKind::InvalidSubject => {
                ToolError::invalid(TOOL, "name", format!("{what}: not a valid name"))
            }
            RequestErrorKind::Other => remote(what, e),
        }
            })?;
    match answer {
        ApiResponse::Ok(v) => Ok(v),
        ApiResponse::Err { error } => Err(api_error(what, error)),
    }
}

// ---- Conversions -----------------------------------------------------------------------------

pub(super) fn us(t: OffsetDateTime) -> i64 {
    i64::try_from(t.unix_timestamp_nanos() / 1000).unwrap_or(i64::MAX)
}

/// A JetStream time, `None` for the zero time an empty stream reports.
pub(super) fn us_opt(t: OffsetDateTime) -> Option<i64> {
    let v = us(t);
    (v > 0).then_some(v)
}

pub(super) fn time_of(field: &str, micros: i64) -> Result<OffsetDateTime, ToolError> {
    OffsetDateTime::from_unix_timestamp_nanos(i128::from(micros) * 1000)
        .map_err(|_| ToolError::invalid(TOOL, field, "not a valid time"))
}

pub(super) fn ms(d: Duration) -> u64 {
    u64::try_from(d.as_millis()).unwrap_or(u64::MAX)
}

/// A positive limit, `None` for the server's "no limit" (`-1` or `0`).
pub(super) fn limit<T: Into<i64> + Copy>(v: T) -> Option<T> {
    (v.into() > 0).then_some(v)
}

/// Max ack pending as the server has it: -1 (no limit) is kept apart from 0 (not set). Unlike
/// the other limits, the server reads a 0 sent back as its default, not as no limit (TSK-361).
fn ack_pending_of(v: i64) -> Option<i64> {
    (v != 0).then_some(v.max(-1))
}

/// The form's max ack pending as the server reads it.
fn ack_pending(field: &str, v: Option<i64>) -> Result<i64, ToolError> {
    match v {
        None => Ok(0),
        Some(n) if n == -1 || n > 0 => Ok(n),
        Some(_) => Err(ToolError::invalid(
            TOOL,
            field,
            "more than 0, -1 for no limit, or empty for the server's default",
        )),
    }
}

fn source_of(s: &stream::Source) -> NatsStreamSource {
    NatsStreamSource {
        name: s.name.clone(),
        filter_subject: s.filter_subject.clone().filter(|f| !f.is_empty()),
        external_api: s.external.as_ref().map(|e| e.api_prefix.clone()),
    }
}

impl From<&stream::Config> for NatsStreamConfig {
    fn from(c: &stream::Config) -> Self {
        NatsStreamConfig {
            name: c.name.clone(),
            description: c.description.clone().filter(|d| !d.is_empty()),
            subjects: c.subjects.clone(),
            storage: match c.storage {
                StorageType::File => NatsStorage::File,
                StorageType::Memory => NatsStorage::Memory,
            },
            retention: match c.retention {
                RetentionPolicy::Limits => NatsRetention::Limits,
                RetentionPolicy::Interest => NatsRetention::Interest,
                RetentionPolicy::WorkQueue => NatsRetention::WorkQueue,
            },
            discard: match c.discard {
                DiscardPolicy::Old => NatsDiscard::Old,
                DiscardPolicy::New => NatsDiscard::New,
            },
            discard_new_per_subject: c.discard_new_per_subject,
            max_messages: limit(c.max_messages),
            max_bytes: limit(c.max_bytes),
            max_age_ms: (!c.max_age.is_zero()).then(|| ms(c.max_age)),
            max_message_size: limit(c.max_message_size),
            max_messages_per_subject: limit(c.max_messages_per_subject),
            max_consumers: limit(c.max_consumers),
            replicas: u32::try_from(c.num_replicas.max(1)).unwrap_or(1),
            duplicate_window_ms: (!c.duplicate_window.is_zero()).then(|| ms(c.duplicate_window)),
            allow_direct: c.allow_direct,
            allow_rollup: c.allow_rollup,
            deny_delete: c.deny_delete,
            deny_purge: c.deny_purge,
            allow_message_ttl: c.allow_message_ttl,
            subject_delete_marker_ttl_ms: c.subject_delete_marker_ttl.map(ms),
            allow_counter: c.allow_message_counter,
            allow_schedules: c.allow_message_schedules,
            allow_atomic: c.allow_atomic_publish,
            allow_batched: c.allow_batch_publish,
            compression: match c.compression {
                Some(Compression::S2) => NatsCompression::S2,
                _ => NatsCompression::None,
            },
            metadata: (!c.metadata.is_empty()).then(|| {
                c.metadata
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect()
            }),
            subject_transform: c.subject_transform.as_ref().map(|t| NatsSubjectTransform {
                source: t.source.clone(),
                destination: t.destination.clone(),
            }),
            republish: c.republish.as_ref().map(|r| NatsRepublish {
                source: r.source.clone(),
                destination: r.destination.clone(),
                headers_only: r.headers_only,
            }),
            placement: c
                .placement
                .as_ref()
                .map(|p| NatsPlacement {
                    cluster: p.cluster.clone().filter(|n| !n.is_empty()),
                    tags: p.tags.clone(),
                })
                .filter(|p| p.cluster.is_some() || !p.tags.is_empty()),
            consumer_inactive_threshold_ms: c
                .consumer_limits
                .as_ref()
                .filter(|l| !l.inactive_threshold.is_zero())
                .map(|l| ms(l.inactive_threshold)),
            consumer_max_ack_pending: c
                .consumer_limits
                .as_ref()
                .and_then(|l| ack_pending_of(l.max_ack_pending)),
            first_sequence: c.first_sequence.filter(|n| *n > 0),
            sealed: c.sealed,
            mirror: c.mirror.as_ref().map(source_of),
            sources: c.sources.iter().flatten().map(source_of).collect(),
        }
    }
}

fn cluster_of(c: &stream::ClusterInfo) -> NatsClusterInfo {
    NatsClusterInfo {
        name: c.name.clone().filter(|n| !n.is_empty()),
        leader: c.leader.clone().filter(|n| !n.is_empty()),
        replicas: c
            .replicas
            .iter()
            .map(|p| NatsPeer {
                name: p.name.clone(),
                current: p.current,
                offline: p.offline,
                lag: p.lag,
                active_ms: ms(p.active),
            })
            .collect(),
    }
}

fn source_state(s: &stream::SourceInfo) -> NatsSourceState {
    NatsSourceState {
        name: s.name.clone(),
        lag: s.lag,
        active_ms: s.active.map(ms),
        filter_subject: s.filter_subject.clone().filter(|f| !f.is_empty()),
    }
}

fn stream_info(i: &stream::Info, subject_counts: Vec<NatsSubjectCount>) -> NatsStreamInfo {
    let s = &i.state;
    NatsStreamInfo {
        config: NatsStreamConfig::from(&i.config),
        created_us: us(i.created),
        state: NatsStreamState {
            messages: s.messages,
            bytes: s.bytes,
            first_sequence: s.first_sequence,
            first_us: (s.messages > 0)
                .then(|| us_opt(s.first_timestamp))
                .flatten(),
            last_sequence: s.last_sequence,
            last_us: us_opt(s.last_timestamp),
            consumers: s.consumer_count as u64,
            subjects: s.subjects_count,
            deleted: s.deleted_count.unwrap_or(0),
        },
        cluster: i.cluster.as_ref().map(cluster_of),
        mirror: i.mirror.as_ref().map(source_state),
        sources: i.sources.iter().map(source_state).collect(),
        subject_counts,
        filtered_messages: None,
    }
}

fn summary(i: &stream::Info) -> NatsStreamSummary {
    let c = NatsStreamConfig::from(&i.config);
    NatsStreamSummary {
        name: c.name,
        description: c.description,
        subjects: c.subjects,
        messages: i.state.messages,
        bytes: i.state.bytes,
        consumers: i.state.consumer_count as u64,
        created_us: us(i.created),
        storage: c.storage,
        retention: c.retention,
        sealed: c.sealed,
        allow_message_ttl: c.allow_message_ttl,
        allow_counter: c.allow_counter,
        allow_schedules: c.allow_schedules,
        allow_atomic: c.allow_atomic,
        allow_batched: c.allow_batched,
        mirror: c.mirror.map(|m| m.name),
    }
}

/// Refuses a NATS 2.12 or 2.14 switch the server's API level does not know, as `Conflict` before
/// anything is sent (DOC-21 §6.8.2, OQ 156).
async fn check_switches(c: &NatsClient, s: &NatsStreamConfig) -> Result<(), ToolError> {
    for (on, need, field) in [
        (s.allow_counter, LEVEL_2_12, "allowCounter"),
        (s.allow_schedules, LEVEL_2_12, "allowSchedules"),
        (s.allow_atomic, LEVEL_2_12, "allowAtomic"),
        (s.allow_batched, LEVEL_2_14, "allowBatched"),
    ] {
        if on {
            c.need_level(need, field).await?;
        }
    }
    Ok(())
}

/// A stream or consumer name: not empty, none of `. * > / \` or spaces (nats-server's rule).
pub fn name_of(field: &str, what: &str, name: &str) -> Result<String, ToolError> {
    let n = name.trim();
    if n.is_empty() {
        return Err(ToolError::invalid(
            TOOL,
            field,
            format!("a {what} name is required"),
        ));
    }
    if n.chars()
        .any(|c| c.is_whitespace() || matches!(c, '.' | '*' | '>' | '/' | '\\'))
    {
        return Err(ToolError::invalid(
            TOOL,
            field,
            format!("a {what} name has no spaces and none of . * > / \\"),
        ));
    }
    if n.len() > 255 {
        return Err(ToolError::invalid(
            TOOL,
            field,
            format!("a {what} name is at most 255 bytes"),
        ));
    }
    Ok(n.to_owned())
}

pub(super) fn positive<T: Into<i64> + Copy>(
    field: &str,
    v: Option<T>,
) -> Result<Option<T>, ToolError> {
    match v {
        Some(x) if x.into() <= 0 => Err(ToolError::invalid(
            TOOL,
            field,
            "more than 0, or empty for no limit",
        )),
        other => Ok(other),
    }
}

/// Applies the form's values onto a stream configuration (a new one, or the server's current one
/// for an update). The read-only parts (`sealed`, `mirror`, `sources`) are left as they are, and
/// so is the first sequence, which only `create` sets.
fn apply(target: &mut stream::Config, c: &NatsStreamConfig) -> Result<(), ToolError> {
    let subjects = c
        .subjects
        .iter()
        .map(|s| subscribe_subject(s))
        .collect::<Result<Vec<_>, _>>()?;
    if subjects.len() > MAX_STREAM_SUBJECTS {
        return Err(ToolError::invalid(
            TOOL,
            "subjects",
            format!("at most {MAX_STREAM_SUBJECTS} subjects"),
        ));
    }
    if subjects.is_empty() && target.mirror.is_none() && target.sources.is_none() {
        return Err(ToolError::invalid(
            TOOL,
            "subjects",
            "name at least one subject",
        ));
    }
    if c.replicas == 0 || c.replicas > MAX_REPLICAS {
        return Err(ToolError::invalid(
            TOOL,
            "replicas",
            format!("1 to {MAX_REPLICAS}"),
        ));
    }
    target.description = c
        .description
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .map(str::to_owned);
    target.subjects = subjects;
    target.storage = match c.storage {
        NatsStorage::File => StorageType::File,
        NatsStorage::Memory => StorageType::Memory,
    };
    target.retention = match c.retention {
        NatsRetention::Limits => RetentionPolicy::Limits,
        NatsRetention::Interest => RetentionPolicy::Interest,
        NatsRetention::WorkQueue => RetentionPolicy::WorkQueue,
    };
    target.discard = match c.discard {
        NatsDiscard::Old => DiscardPolicy::Old,
        NatsDiscard::New => DiscardPolicy::New,
    };
    target.discard_new_per_subject = c.discard_new_per_subject;
    target.max_messages = positive("maxMessages", c.max_messages)?.unwrap_or(-1);
    target.max_bytes = positive("maxBytes", c.max_bytes)?.unwrap_or(-1);
    target.max_age = Duration::from_millis(positive_u("maxAgeMs", c.max_age_ms)?.unwrap_or(0));
    target.max_message_size = positive("maxMessageSize", c.max_message_size)?.unwrap_or(-1);
    target.max_messages_per_subject =
        positive("maxMessagesPerSubject", c.max_messages_per_subject)?.unwrap_or(-1);
    target.max_consumers = positive("maxConsumers", c.max_consumers)?.unwrap_or(-1);
    target.num_replicas = c.replicas as usize;
    target.duplicate_window =
        Duration::from_millis(positive_u("duplicateWindowMs", c.duplicate_window_ms)?.unwrap_or(0));
    target.allow_direct = c.allow_direct;
    target.allow_rollup = c.allow_rollup;
    target.deny_delete = c.deny_delete;
    target.deny_purge = c.deny_purge;
    target.allow_message_ttl = c.allow_message_ttl;
    target.allow_message_counter = c.allow_counter;
    target.allow_message_schedules = c.allow_schedules;
    target.allow_atomic_publish = c.allow_atomic;
    target.allow_batch_publish = c.allow_batched;
    target.subject_delete_marker_ttl =
        match positive_u("subjectDeleteMarkerTtlMs", c.subject_delete_marker_ttl_ms)? {
            Some(v) if v < MIN_TTL_MS => {
                return Err(ToolError::invalid(
                    TOOL,
                    "subjectDeleteMarkerTtlMs",
                    "at least 1 s",
                ));
            }
            v => v.map(Duration::from_millis),
        };
    target.compression = Some(match c.compression {
        NatsCompression::None => Compression::None,
        NatsCompression::S2 => Compression::S2,
    });
    // The server owns `_nats.*`: it writes them again.
    target.metadata = c
        .metadata
        .iter()
        .flatten()
        .filter(|(k, _)| !k.starts_with("_nats."))
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    target.subject_transform = c
        .subject_transform
        .as_ref()
        .map(|t| stream::SubjectTransform {
            source: t.source.trim().to_owned(),
            destination: t.destination.trim().to_owned(),
        });
    target.republish = c.republish.as_ref().map(|r| stream::Republish {
        source: r.source.trim().to_owned(),
        destination: r.destination.trim().to_owned(),
        headers_only: r.headers_only,
    });
    target.placement = c
        .placement
        .as_ref()
        .map(|p| stream::Placement {
            cluster: p
                .cluster
                .as_deref()
                .map(str::trim)
                .filter(|n| !n.is_empty())
                .map(str::to_owned),
            tags: p.tags.clone(),
        })
        .filter(|p| p.cluster.is_some() || !p.tags.is_empty());
    let inactive = positive_u(
        "consumerInactiveThresholdMs",
        c.consumer_inactive_threshold_ms,
    )?;
    let max_ack_pending = ack_pending("consumerMaxAckPending", c.consumer_max_ack_pending)?;
    target.consumer_limits =
        (inactive.is_some() || max_ack_pending != 0).then(|| stream::ConsumerLimits {
            inactive_threshold: Duration::from_millis(inactive.unwrap_or(0)),
            max_ack_pending,
        });
    Ok(())
}

pub(super) fn positive_u(field: &str, v: Option<u64>) -> Result<Option<u64>, ToolError> {
    match v {
        Some(0) => Err(ToolError::invalid(
            TOOL,
            field,
            "more than 0, or empty for none",
        )),
        other => Ok(other),
    }
}

impl From<&consumer::Config> for NatsConsumerConfig {
    fn from(c: &consumer::Config) -> Self {
        let durable = c.durable_name.as_deref().is_some_and(|d| !d.is_empty());
        let name = c
            .durable_name
            .clone()
            .filter(|d| !d.is_empty())
            .or_else(|| c.name.clone())
            .unwrap_or_default();
        let mut filter_subjects = c.filter_subjects.clone();
        if !c.filter_subject.is_empty() {
            filter_subjects.insert(0, c.filter_subject.clone());
        }
        let (deliver, start_sequence, start_time_us) = match c.deliver_policy {
            DeliverPolicy::All => (NatsDeliverFrom::All, None, None),
            DeliverPolicy::Last => (NatsDeliverFrom::Last, None, None),
            DeliverPolicy::New => (NatsDeliverFrom::New, None, None),
            DeliverPolicy::LastPerSubject => (NatsDeliverFrom::LastPerSubject, None, None),
            DeliverPolicy::ByStartSequence { start_sequence } => {
                (NatsDeliverFrom::ByStartSequence, Some(start_sequence), None)
            }
            DeliverPolicy::ByStartTime { start_time } => {
                (NatsDeliverFrom::ByStartTime, None, Some(us(start_time)))
            }
        };
        NatsConsumerConfig {
            name,
            durable,
            description: c.description.clone().filter(|d| !d.is_empty()),
            filter_subjects,
            deliver,
            start_sequence,
            start_time_us,
            ack_policy: match c.ack_policy {
                AckPolicy::None => NatsAckPolicy::None,
                AckPolicy::All => NatsAckPolicy::All,
                _ => NatsAckPolicy::Explicit,
            },
            ack_wait_ms: ms(c.ack_wait),
            max_deliver: limit(c.max_deliver),
            max_ack_pending: ack_pending_of(c.max_ack_pending),
            max_waiting: limit(c.max_waiting),
            replay: match c.replay_policy {
                ReplayPolicy::Instant => NatsReplayPolicy::Instant,
                ReplayPolicy::Original => NatsReplayPolicy::Original,
            },
            deliver_subject: c.deliver_subject.clone().filter(|d| !d.is_empty()),
            deliver_group: c.deliver_group.clone().filter(|d| !d.is_empty()),
            inactive_threshold_ms: (!c.inactive_threshold.is_zero())
                .then(|| ms(c.inactive_threshold)),
            headers_only: c.headers_only,
            replicas: (c.num_replicas > 0).then(|| u32::try_from(c.num_replicas).unwrap_or(1)),
            pause_until_us: c.pause_until.and_then(us_opt),
            backoff_ms: (!c.backoff.is_empty()).then(|| c.backoff.iter().map(|d| ms(*d)).collect()),
            metadata: (!c.metadata.is_empty()).then(|| {
                c.metadata
                    .iter()
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect()
            }),
            priority_policy: match c.priority_policy {
                PriorityPolicy::Overflow => Some(NatsPriorityPolicy::Overflow),
                PriorityPolicy::PinnedClient => Some(NatsPriorityPolicy::PinnedClient),
                PriorityPolicy::Prioritized => Some(NatsPriorityPolicy::Prioritized),
                PriorityPolicy::None => None,
            },
            priority_groups: (!c.priority_groups.is_empty()).then(|| c.priority_groups.clone()),
            priority_timeout_ms: (!c.priority_timeout.is_zero()).then(|| ms(c.priority_timeout)),
        }
    }
}

fn consumer_info(i: &consumer::Info) -> NatsConsumerInfo {
    let pair = |s: &consumer::SequenceInfo| NatsSequencePair {
        consumer: s.consumer_sequence,
        stream: s.stream_sequence,
        last_active_us: s.last_active.map(us),
    };
    NatsConsumerInfo {
        stream: i.stream_name.clone(),
        name: i.name.clone(),
        created_us: us(i.created),
        config: NatsConsumerConfig::from(&i.config),
        delivered: pair(&i.delivered),
        ack_floor: pair(&i.ack_floor),
        num_pending: i.num_pending,
        num_ack_pending: i.num_ack_pending as u64,
        num_redelivered: i.num_redelivered as u64,
        num_waiting: i.num_waiting as u64,
        push_bound: i.push_bound,
        paused: i.paused,
        pause_remaining_ms: i.pause_remaining.map(ms).filter(|_| i.paused),
        priority_groups: (!i.priority_groups.is_empty()).then(|| {
            i.priority_groups
                .iter()
                .map(|g| NatsPriorityGroup {
                    group: g.group.clone(),
                    pinned_client_id: g.pinned_client_id.clone(),
                    pinned_since_us: g.pinned_ts.map(us),
                })
                .collect()
        }),
        cluster: i.cluster.as_ref().map(cluster_of),
    }
}

/// The server's consumer configuration from the form.
fn consumer_config(c: &NatsConsumerConfig) -> Result<consumer::Config, ToolError> {
    let name = name_of("name", "consumer", &c.name)?;
    let filters = c
        .filter_subjects
        .iter()
        .map(|s| {
            subscribe_subject(s).map_err(|mut e| {
                e.field = Some("filterSubjects".into());
                e
            })
        })
        .collect::<Result<Vec<_>, _>>()?;
    let deliver_policy = match c.deliver {
        NatsDeliverFrom::All => DeliverPolicy::All,
        NatsDeliverFrom::Last => DeliverPolicy::Last,
        NatsDeliverFrom::New => DeliverPolicy::New,
        NatsDeliverFrom::LastPerSubject => DeliverPolicy::LastPerSubject,
        NatsDeliverFrom::ByStartSequence => DeliverPolicy::ByStartSequence {
            start_sequence: c
                .start_sequence
                .filter(|s| *s > 0)
                .ok_or_else(|| ToolError::invalid(TOOL, "startSequence", "a sequence from 1"))?,
        },
        NatsDeliverFrom::ByStartTime => DeliverPolicy::ByStartTime {
            start_time: time_of(
                "startTimeUs",
                c.start_time_us
                    .ok_or_else(|| ToolError::invalid(TOOL, "startTimeUs", "a time is required"))?,
            )?,
        },
    };
    if c.ack_wait_ms == 0 && c.ack_policy != NatsAckPolicy::None {
        return Err(ToolError::invalid(TOOL, "ackWaitMs", "more than 0"));
    }
    let deliver_subject = match c
        .deliver_subject
        .as_deref()
        .map(str::trim)
        .filter(|d| !d.is_empty())
    {
        Some(d) => Some(super::client::publish_subject("deliverSubject", d)?),
        None => None,
    };
    let deliver_group = c
        .deliver_group
        .as_deref()
        .map(str::trim)
        .filter(|g| !g.is_empty())
        .map(str::to_owned);
    if deliver_group.is_some() && deliver_subject.is_none() {
        return Err(ToolError::invalid(
            TOOL,
            "deliverGroup",
            "a queue group needs a deliver subject (a push consumer)",
        ));
    }
    if let Some(r) = c.replicas
        && (r == 0 || r > MAX_REPLICAS)
    {
        return Err(ToolError::invalid(
            TOOL,
            "replicas",
            format!("1 to {MAX_REPLICAS}"),
        ));
    }
    let mut out = consumer::Config {
        durable_name: c.durable.then(|| name.clone()),
        name: Some(name),
        description: c
            .description
            .as_deref()
            .map(str::trim)
            .filter(|d| !d.is_empty())
            .map(str::to_owned),
        deliver_policy,
        ack_policy: match c.ack_policy {
            NatsAckPolicy::Explicit => AckPolicy::Explicit,
            NatsAckPolicy::All => AckPolicy::All,
            NatsAckPolicy::None => AckPolicy::None,
        },
        ack_wait: Duration::from_millis(c.ack_wait_ms),
        max_deliver: positive("maxDeliver", c.max_deliver)?.unwrap_or(-1),
        max_ack_pending: ack_pending("maxAckPending", c.max_ack_pending)?,
        replay_policy: match c.replay {
            NatsReplayPolicy::Instant => ReplayPolicy::Instant,
            NatsReplayPolicy::Original => ReplayPolicy::Original,
        },
        headers_only: c.headers_only,
        num_replicas: c.replicas.map_or(0, |r| r as usize),
        backoff: c
            .backoff_ms
            .iter()
            .flatten()
            .map(|m| match m {
                0 => Err(ToolError::invalid(
                    TOOL,
                    "backoffMs",
                    "each wait is more than 0",
                )),
                m => Ok(Duration::from_millis(*m)),
            })
            .collect::<Result<_, _>>()?,
        // The server owns `_nats.*`: sending one back is refused or ignored.
        metadata: c
            .metadata
            .iter()
            .flatten()
            .filter(|(k, _)| !k.starts_with("_nats."))
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect(),
        priority_policy: match c.priority_policy {
            Some(NatsPriorityPolicy::Overflow) => PriorityPolicy::Overflow,
            Some(NatsPriorityPolicy::PinnedClient) => PriorityPolicy::PinnedClient,
            Some(NatsPriorityPolicy::Prioritized) => PriorityPolicy::Prioritized,
            None => PriorityPolicy::None,
        },
        priority_groups: c.priority_groups.clone().unwrap_or_default(),
        priority_timeout: Duration::from_millis(c.priority_timeout_ms.unwrap_or(0)),
        ..consumer::Config::default()
    };
    match filters.len() {
        0 => {}
        1 => out.filter_subject = filters[0].clone(),
        _ => out.filter_subjects = filters,
    }
    match deliver_subject {
        Some(subject) => {
            out.deliver_subject = Some(subject);
            out.deliver_group = deliver_group;
        }
        None => out.max_waiting = positive("maxWaiting", c.max_waiting)?.unwrap_or(0),
    }
    if !c.durable {
        out.inactive_threshold = Duration::from_millis(
            positive_u("inactiveThresholdMs", c.inactive_threshold_ms)?
                .unwrap_or(ms(EPHEMERAL_INACTIVE)),
        );
    } else if let Some(t) = positive_u("inactiveThresholdMs", c.inactive_threshold_ms)? {
        out.inactive_threshold = Duration::from_millis(t);
    }
    Ok(out)
}

// ---- Browse ----------------------------------------------------------------------------------

/// A stored JetStream message in the §5.1 model.
pub fn stored_message(
    stream: &str,
    m: &async_nats::Message,
    sequence: u64,
    stored_us: i64,
) -> Message {
    let mut out = Message::new(stream, m.payload.to_vec(), stored_us, TimestampKind::Stored);
    out.subject = Some(m.subject.to_string());
    out.sequence = Some(sequence);
    out.headers = Some(headers_of(m.headers.as_ref()));
    out
}

/// A browse: an ordered consumer read as a pull source, up to the end it was given, or up to the
/// last message there was at the start unless it follows.
struct Browse {
    stream: String,
    messages: Option<consumer::pull::Ordered>,
    follow: bool,
    /// The last sequence when the browse started.
    stop_at: u64,
    end_sequence: Option<u64>,
    end_us: Option<i64>,
    done: bool,
    /// The ordered consumer's first name, deleted when the browse ends rather than left to its
    /// 30 s inactive threshold (one it recreated after a gap still goes by itself).
    cleanup: Option<(async_nats::jetstream::Context, String)>,
}

impl Drop for Browse {
    fn drop(&mut self) {
        let Some((js, consumer)) = self.cleanup.take() else {
            return;
        };
        let subject = format!("CONSUMER.DELETE.{}.{consumer}", self.stream);
        if let Ok(rt) = tokio::runtime::Handle::try_current() {
            rt.spawn(async move {
                let _: Result<serde_json::Value, _> =
                    js.request(subject, &serde_json::json!({})).await;
            });
        }
    }
}

impl Browse {
    /// Takes one message; `false` once the browse is over (the message may still be kept).
    fn take(
        &mut self,
        m: &async_nats::jetstream::Message,
        out: &mut Vec<Message>,
    ) -> Result<(), ToolError> {
        let info = m.info().map_err(|e| remote("browse", e))?;
        let sequence = info.stream_sequence;
        let stored = us(info.published);
        if self.end_sequence.is_some_and(|e| sequence > e)
            || self.end_us.is_some_and(|e| stored > e)
        {
            self.done = true;
            return Ok(());
        }
        out.push(stored_message(&self.stream, &m.message, sequence, stored));
        let caught_up = info.pending == 0 || sequence >= self.stop_at;
        if !self.follow && caught_up {
            self.done = true;
        }
        if self.end_sequence.is_some_and(|e| sequence >= e) {
            self.done = true;
        }
        Ok(())
    }
}

impl PullSource for Browse {
    async fn next(&mut self) -> Result<Option<Vec<Message>>, ToolError> {
        let Some(messages) = self.messages.as_mut() else {
            return Ok(None);
        };
        if self.done {
            return Ok(None);
        }
        let first = messages.next().await;
        let mut out = Vec::new();
        let mut next = first;
        loop {
            match next {
                Some(Ok(m)) => self.take(&m, &mut out)?,
                Some(Err(e)) => return Err(remote("browse", e)),
                None => {
                    self.done = true;
                    break;
                }
            }
            if self.done || out.len() >= BATCH_ROWS {
                break;
            }
            // What is already here joins this batch; the next one waits.
            match self.messages.as_mut().and_then(|m| m.next().now_or_never()) {
                Some(n) => next = n,
                None => break,
            }
        }
        if out.is_empty() && self.done {
            return Ok(None);
        }
        Ok(Some(out))
    }
}

// ---- Procedures: streams ---------------------------------------------------------------------

#[derive(Deserialize)]
struct StreamPage {
    #[serde(default)]
    total: usize,
    #[serde(default)]
    streams: Option<Vec<stream::Info>>,
}

#[derive(Deserialize)]
struct ConsumerPage {
    #[serde(default)]
    total: usize,
    #[serde(default)]
    consumers: Option<Vec<consumer::Info>>,
}

#[derive(Deserialize)]
struct SubjectsState {
    #[serde(default)]
    subjects: Option<HashMap<String, u64>>,
}

#[derive(Deserialize)]
struct SubjectsInfo {
    state: SubjectsState,
    /// How many subjects match; more than the answer holds when the server pages it.
    #[serde(default)]
    total: u64,
}

/// One plain `STREAM.MSG.DELETE` (`no_erase`: no secure erase, DOC-21 OQ 143), shared by the
/// Messages view and Dead letters.
pub(super) async fn delete_one(c: &NatsClient, stream: &str, seq: u64) -> Result<(), ToolError> {
    let _: serde_json::Value = api(
        c,
        "delete message",
        format!("STREAM.MSG.DELETE.{stream}"),
        &serde_json::json!({ "seq": seq, "no_erase": true }),
    )
    .await?;
    Ok(())
}

/// The leader of a stream or consumer that has other replicas; an error when it has none (one
/// replica, or one server): a cluster action there changes nothing, or loses messages.
fn needs_replicas(
    cluster: Option<&stream::ClusterInfo>,
    what: &str,
    action: &str,
) -> Result<String, ToolError> {
    match cluster {
        Some(c) if !c.replicas.is_empty() => Ok(c.leader.clone().unwrap_or_default()),
        _ => Err(ToolError::invalid(
            TOOL,
            what,
            format!("cannot {action} a {what} that has one replica: there is no other server"),
        )),
    }
}

/// Reads the stream until `done` holds or 3 s have passed: an election or a peer change takes
/// a moment to show, and mid-election the server answers "temporarily unavailable" (kept
/// quiet while an earlier read is at hand).
async fn settled(
    c: &NatsClient,
    name: &str,
    done: impl Fn(&stream::Info) -> bool,
) -> Result<stream::Info, ToolError> {
    let mut last: Result<stream::Info, ToolError> = get_info(c, name).await;
    for _ in 0..30 {
        if last.as_ref().is_ok_and(&done) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        match get_info(c, name).await {
            Ok(i) => last = Ok(i),
            Err(e) if last.is_err() => last = Err(e),
            Err(_) => {}
        }
    }
    last
}

#[derive(Deserialize)]
struct Success {
    #[serde(default)]
    success: bool,
}

#[derive(Deserialize)]
struct Purged {
    #[serde(default)]
    purged: u64,
}

#[derive(Deserialize)]
pub(super) struct RawGet {
    pub(super) message: RawStored,
}

#[derive(Deserialize)]
pub(super) struct RawStored {
    subject: String,
    seq: u64,
    #[serde(default)]
    data: String,
    #[serde(default, rename = "hdrs")]
    headers: Option<String>,
    #[serde(with = "time::serde::rfc3339")]
    time: OffsetDateTime,
}

/// Every stream of the account, in name order.
pub(super) async fn list_streams(
    c: &NatsClient,
    subject: Option<&str>,
) -> Result<Vec<stream::Info>, ToolError> {
    let mut out = Vec::new();
    loop {
        let mut body = serde_json::json!({ "offset": out.len() });
        if let Some(s) = subject {
            body["subject"] = serde_json::Value::String(s.to_owned());
        }
        let page: StreamPage = api(c, "list streams", "STREAM.LIST".into(), &body).await?;
        let got = page.streams.unwrap_or_default();
        let empty = got.is_empty();
        out.extend(got);
        if empty || out.len() >= page.total {
            break;
        }
    }
    out.sort_by(|a, b| a.config.name.cmp(&b.config.name));
    Ok(out)
}

/// Every consumer of the stream `name`, in name order.
pub(super) async fn list_consumers(
    c: &NatsClient,
    name: &str,
) -> Result<Vec<consumer::Info>, ToolError> {
    let mut out: Vec<consumer::Info> = Vec::new();
    loop {
        let page: ConsumerPage = api(
            c,
            "list consumers",
            format!("CONSUMER.LIST.{name}"),
            &serde_json::json!({ "offset": out.len() }),
        )
        .await?;
        let got = page.consumers.unwrap_or_default();
        let empty = got.is_empty();
        out.extend(got);
        if empty || out.len() >= page.total {
            break;
        }
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub(super) async fn get_info(c: &NatsClient, name: &str) -> Result<stream::Info, ToolError> {
    api(
        c,
        "stream info",
        format!("STREAM.INFO.{name}"),
        &serde_json::json!({}),
    )
    .await
}

/// The busiest subjects of a stream (one page of the server's subject counts).
async fn subject_counts(c: &NatsClient, name: &str) -> Result<Vec<NatsSubjectCount>, ToolError> {
    let info: SubjectsInfo = api(
        c,
        "stream subjects",
        format!("STREAM.INFO.{name}"),
        &serde_json::json!({ "subjects_filter": ">" }),
    )
    .await?;
    let mut counts: Vec<NatsSubjectCount> = info
        .state
        .subjects
        .unwrap_or_default()
        .into_iter()
        .map(|(subject, messages)| NatsSubjectCount { subject, messages })
        .collect();
    counts.sort_by(|a, b| {
        b.messages
            .cmp(&a.messages)
            .then_with(|| a.subject.cmp(&b.subject))
    });
    counts.truncate(SUBJECT_COUNTS);
    Ok(counts)
}

/// The subjects of a stream that match `filter` (wildcards allowed) in name order, and how many
/// match in all: more than the list holds when the server pages its answer.
pub(super) async fn subjects_matching(
    c: &NatsClient,
    name: &str,
    filter: &str,
) -> Result<(Vec<String>, u64), ToolError> {
    let info: SubjectsInfo = api(
        c,
        "stream subjects",
        format!("STREAM.INFO.{name}"),
        &serde_json::json!({ "subjects_filter": filter }),
    )
    .await?;
    let mut subjects: Vec<String> = info
        .state
        .subjects
        .unwrap_or_default()
        .into_keys()
        .collect();
    subjects.sort();
    let total = info.total.max(subjects.len() as u64);
    Ok((subjects, total))
}

/// The messages on the subjects that match any of `filters`, each subject counted once. `None`
/// when the server pages an answer (the screen reads one page) or a read fails: a share built on
/// part of the subjects would be wrong.
async fn filtered_messages(c: &NatsClient, name: &str, filters: &[String]) -> Option<u64> {
    let mut seen: HashMap<String, u64> = HashMap::new();
    for f in filters {
        let info: SubjectsInfo = api(
            c,
            "stream subjects",
            format!("STREAM.INFO.{name}"),
            &serde_json::json!({ "subjects_filter": f }),
        )
        .await
        .ok()?;
        let page = info.state.subjects.unwrap_or_default();
        if info.total > page.len() as u64 {
            return None;
        }
        seen.extend(page);
    }
    Some(seen.values().sum())
}

/// `nats.js.streams.*`.
pub struct NatsStreamsApi(pub Arc<Hub>);

#[rpc::router(namespace = "nats.js.streams")]
impl NatsStreamsApi {
    /// Every stream of the account (or those that take `subject`), in name order.
    #[rpc::query(perm = "nats.read", risk = Risk::Read)]
    async fn list(
        &self,
        ctx: Ctx,
        input: NatsStreamsListInput,
    ) -> ToolResult<Vec<NatsStreamSummary>> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let subject = match input
            .subject
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(s) => Some(subscribe_subject(s).map_err(|mut e| {
                e.field = Some("subject".into());
                e
            })?),
            None => None,
        };
        let streams = list_streams(&h.value, subject.as_deref()).await?;
        Ok(streams.iter().map(summary).collect())
    }

    /// A stream's configuration and state; with `subjectCounts`, its busiest subjects too.
    #[rpc::query(perm = "nats.read", risk = Risk::Read)]
    async fn info(&self, ctx: Ctx, input: NatsStreamInfoInput) -> ToolResult<NatsStreamInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        let info = get_info(&h.value, &name).await?;
        let counts = if input.subject_counts.unwrap_or(false) && info.state.subjects_count > 0 {
            subject_counts(&h.value, &name).await?
        } else {
            Vec::new()
        };
        let mut out = stream_info(&info, counts);
        out.filtered_messages = match input.subjects_filter.as_deref() {
            Some(f) if !f.is_empty() => filtered_messages(&h.value, &name, f).await,
            _ => None,
        };
        Ok(out)
    }

    /// Creates a stream; `Conflict` on `name` when one by that name exists.
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn create(&self, ctx: Ctx, input: NatsStreamConfigInput) -> ToolResult<NatsStreamInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("name", "stream", &input.config.name)?;
        let mut config = stream::Config {
            name: name.clone(),
            ..stream::Config::default()
        };
        apply(&mut config, &input.config)?;
        config.first_sequence = positive_u("firstSequence", input.config.first_sequence)?;
        check_switches(&h.value, &input.config).await?;
        let info: stream::Info = api(
            &h.value,
            "create stream",
            format!("STREAM.CREATE.{name}"),
            &config,
        )
        .await
        .map_err(|e| refused_placement(e, &input.config))?;
        Ok(stream_info(&info, Vec::new()))
    }

    /// Changes a stream: the form's values on top of its current configuration, so what the form
    /// does not show is kept. The server refuses changes it does not allow (storage, retention),
    /// with the field marked.
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn update(&self, ctx: Ctx, input: NatsStreamConfigInput) -> ToolResult<NatsStreamInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("name", "stream", &input.config.name)?;
        let current = get_info(&h.value, &name).await?;
        if current.config.sealed {
            return Err(ToolError::new(
                ToolErrorKind::Invalid,
                TOOL,
                format!("{name} is sealed: it cannot change"),
            )
            .into());
        }
        let mut config = current.config.clone();
        apply(&mut config, &input.config)?;
        check_switches(&h.value, &input.config).await?;
        let info: stream::Info = api(
            &h.value,
            "update stream",
            format!("STREAM.UPDATE.{name}"),
            &config,
        )
        .await
        .map_err(|e| refused_placement(e, &input.config))?;
        Ok(stream_info(&info, Vec::new()))
    }

    /// Removes messages: all, those of a subject, all but the newest `keep`, or those below
    /// `upToSequence`.
    #[rpc::mutation(perm = "nats.destroy", risk = Risk::Destructive)]
    async fn purge(
        &self,
        ctx: Ctx,
        input: NatsStreamPurgeInput,
    ) -> ToolResult<NatsStreamPurgeOutput> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        if input.keep.is_some() && input.up_to_sequence.is_some() {
            return Err(ToolError::invalid(TOOL, "keep", "keep or a sequence, not both").into());
        }
        if input.up_to_sequence == Some(0) {
            return Err(ToolError::invalid(TOOL, "upToSequence", "a sequence from 1").into());
        }
        let mut body = serde_json::Map::new();
        if let Some(s) = input
            .subject
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let s = subscribe_subject(s).map_err(|mut e| {
                e.field = Some("subject".into());
                e
            })?;
            body.insert("filter".into(), s.into());
        }
        if let Some(k) = input.keep {
            body.insert("keep".into(), k.into());
        }
        if let Some(s) = input.up_to_sequence {
            body.insert("seq".into(), s.into());
        }
        let out: Purged = api(
            &h.value,
            "purge stream",
            format!("STREAM.PURGE.{name}"),
            &body,
        )
        .await?;
        Ok(NatsStreamPurgeOutput { purged: out.purged })
    }

    /// Deletes one message of a stream, by sequence (DOC-21 OQ 143). The sequence stays a gap.
    #[rpc::mutation(name = "deleteMessage", perm = "nats.destroy", risk = Risk::Destructive)]
    async fn delete_message(&self, ctx: Ctx, input: NatsDeleteMessageInput) -> ToolResult<Empty> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        if input.sequence == 0 {
            return Err(ToolError::invalid(TOOL, "sequence", "a sequence from 1").into());
        }
        delete_one(&h.value, &name, input.sequence)
            .await
            .map_err(|e| {
                if super::dead_letters::is_message_gone(&e) {
                    ToolError::not_found(
                        TOOL,
                        "message",
                        format!("No message at sequence {} in {name}", input.sequence),
                    )
                } else {
                    e
                }
            })?;
        Ok(Empty {})
    }

    /// Makes another replica the stream's leader (DOC-21 OQ 145). A stream on one replica has
    /// none to move to: the server answers success and changes nothing, so it is refused here.
    /// The answer is the stream once the election has settled (up to 3 s).
    #[rpc::mutation(name = "stepDown", perm = "nats.write", risk = Risk::Write)]
    async fn step_down(
        &self,
        ctx: Ctx,
        input: NatsStreamStepDownInput,
    ) -> ToolResult<NatsStreamInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        let before = get_info(&h.value, &name).await?;
        let leader = needs_replicas(before.cluster.as_ref(), "stream", "move the leader of")?;
        let body = match input.preferred.as_deref().map(str::trim) {
            Some(p) if !p.is_empty() => serde_json::json!({ "placement": { "preferred": p } }),
            _ => serde_json::json!({}),
        };
        let _: Success = api(
            &h.value,
            "step down the stream leader",
            format!("STREAM.LEADER.STEPDOWN.{name}"),
            &body,
        )
        .await?;
        let info = settled(&h.value, &name, |i| {
            i.cluster
                .as_ref()
                .and_then(|c| c.leader.as_deref())
                .is_some_and(|l| l != leader)
        })
        .await?;
        Ok(stream_info(&info, Vec::new()))
    }

    /// Takes a server out of the stream's peers (DOC-21 OQ 145). On one replica the server
    /// answers success and the stream returns on another server with no messages, so that is
    /// refused here. With no spare server the server answers 10075 and removes the peer anyway:
    /// the screen reads the stream again after any answer.
    #[rpc::mutation(name = "removePeer", perm = "nats.destroy", risk = Risk::Destructive)]
    async fn remove_peer(
        &self,
        ctx: Ctx,
        input: NatsStreamRemovePeerInput,
    ) -> ToolResult<NatsStreamInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        let peer = input.peer.trim();
        if peer.is_empty() {
            return Err(ToolError::invalid(TOOL, "peer", "the name of a server").into());
        }
        let before = get_info(&h.value, &name).await?;
        needs_replicas(before.cluster.as_ref(), "stream", "remove a peer of")?;
        let _: Success = api(
            &h.value,
            "remove the peer",
            format!("STREAM.PEER.REMOVE.{name}"),
            &serde_json::json!({ "peer": peer }),
        )
        .await?;
        let info = settled(&h.value, &name, |i| {
            i.cluster.as_ref().is_some_and(|c| {
                c.leader.as_deref() != Some(peer) && c.replicas.iter().all(|p| p.name != peer)
            })
        })
        .await?;
        Ok(stream_info(&info, Vec::new()))
    }

    /// Deletes a stream with its messages and consumers.
    #[rpc::mutation(perm = "nats.destroy", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: NatsStreamInput) -> ToolResult<Empty> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        let out: Success = api(
            &h.value,
            "delete stream",
            format!("STREAM.DELETE.{name}"),
            &serde_json::json!({}),
        )
        .await?;
        if !out.success {
            return Err(ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!("the server did not delete {name}"),
            )
            .into());
        }
        Ok(Empty {})
    }

    /// Reads a stream from the first message, the last `n`, a sequence or a time, through an
    /// ordered ephemeral consumer (no acks), or on a work-queue or interest stream without any
    /// consumer ([`Peek`], TSK-195); stops at the last message there was at the start unless it
    /// follows (spec §6.5).
    #[rpc::stream(perm = "nats.read", risk = Risk::Read, timeout_max = "12h")]
    async fn browse(
        &self,
        ctx: Ctx,
        input: NatsBrowseInput,
        sink: BinarySink,
    ) -> ToolResult<TailSummary> {
        let session = ctx.session().id.clone();
        let name = name_of("stream", "stream", &input.stream)?;
        let subject = match input
            .subject
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(s) => Some(subscribe_subject(s).map_err(|mut e| {
                e.field = Some("subject".into());
                e
            })?),
            None => None,
        };
        let claim = self.0.claim_stream(&session, TOOL, &input.stream_id)?;
        let (h, _busy) = self.0.busy::<NatsClient>(&session, TOOL, &input.conn_id)?;
        let codecs = self.0.codecs(&session, &input.conn_id)?;
        let progress = self.0.progress(&session, claim.stream_id());
        let info = get_info(&h.value, &name).await?;
        let state = &info.state;
        let end = input.end.clone().unwrap_or(NatsBrowseEnd {
            sequence: None,
            time_us: None,
        });
        let decode = input.decode.unwrap_or_default();
        let stream_name = name.clone();
        let target = |m: &Message| {
            m.subject
                .as_ref()
                .map(|s| Target::stream_subject(stream_name.clone(), s.clone()))
        };
        let req = TailRequest {
            codecs: &codecs,
            decode: &decode,
            filter: input.filter.as_ref(),
            max_scan: input.max_scan,
            jq_budget: crate::core::messaging::jq_filter::budget(input.jq_timeout_ms),
            limit: input.limit,
            target: &target,
            system: TOOL,
        };
        // A consumer on these would take the workers' messages (work queue: the server even
        // refuses one that does not ack) or hold them back (interest): read without one.
        if matches!(
            info.config.retention,
            RetentionPolicy::WorkQueue | RetentionPolicy::Interest
        ) {
            let mut peek = Peek {
                client: h.value.clone(),
                stream: name.clone(),
                direct: info.config.allow_direct,
                subject: subject.clone().unwrap_or_else(|| ">".into()),
                cursor: 1,
                follow: input.follow,
                stop_at: state.last_sequence,
                end_sequence: end.sequence,
                end_us: end.time_us,
                done: state.last_sequence == 0 && !input.follow,
            };
            let first = state.first_sequence.max(1);
            peek.cursor = match input.start.from {
                NatsBrowseFrom::First => first,
                NatsBrowseFrom::Last => state
                    .last_sequence
                    .saturating_sub(input.start.n.unwrap_or(1).max(1) - 1)
                    .max(first),
                NatsBrowseFrom::Sequence => {
                    input.start.sequence.filter(|s| *s > 0).ok_or_else(|| {
                        ToolError::invalid(TOOL, "start.sequence", "a sequence from 1")
                    })?
                }
                NatsBrowseFrom::Time => {
                    let at = input.start.time_us.ok_or_else(|| {
                        ToolError::invalid(TOOL, "start.timeUs", "a time is required")
                    })?;
                    time_of("start.timeUs", at)?;
                    peek.seek_time(first, state.last_sequence, at).await?
                }
            };
            let feed = Feed::pull(peek, h.token.child_token());
            return tail::run(sink, feed, req, &progress, &h.token).await;
        }
        let deliver_policy = match input.start.from {
            NatsBrowseFrom::First => DeliverPolicy::All,
            NatsBrowseFrom::Last => {
                let n = input.start.n.unwrap_or(1).max(1);
                let start = state
                    .last_sequence
                    .saturating_sub(n - 1)
                    .max(state.first_sequence)
                    .max(1);
                DeliverPolicy::ByStartSequence {
                    start_sequence: start,
                }
            }
            NatsBrowseFrom::Sequence => DeliverPolicy::ByStartSequence {
                start_sequence: input.start.sequence.filter(|s| *s > 0).ok_or_else(|| {
                    ToolError::invalid(TOOL, "start.sequence", "a sequence from 1")
                })?,
            },
            NatsBrowseFrom::Time => DeliverPolicy::ByStartTime {
                start_time: time_of(
                    "start.timeUs",
                    input.start.time_us.ok_or_else(|| {
                        ToolError::invalid(TOOL, "start.timeUs", "a time is required")
                    })?,
                )?,
            },
        };
        let nothing_yet = state.messages == 0 || state.last_sequence == 0;
        let mut cleanup = None;
        let messages = if nothing_yet && !input.follow {
            None
        } else {
            let js_stream = h
                .value
                .jetstream
                .get_stream_no_info(&name)
                .await
                .map_err(|e| remote("browse", e))?;
            let mut consumer = js_stream
                .create_consumer(consumer::pull::OrderedConfig {
                    filter_subject: subject.clone().unwrap_or_default(),
                    deliver_policy,
                    ..consumer::pull::OrderedConfig::default()
                })
                .await
                .map_err(|e| remote("browse", e))?;
            cleanup = Some((
                h.value.jetstream.clone(),
                consumer.cached_info().name.clone(),
            ));
            let pending = consumer.info().await.map(|i| i.num_pending).unwrap_or(1);
            if pending == 0 && !input.follow {
                None
            } else {
                Some(consumer.messages().await.map_err(|e| remote("browse", e))?)
            }
        };
        let source = Browse {
            stream: name,
            messages,
            follow: input.follow,
            stop_at: state.last_sequence,
            end_sequence: end.sequence,
            end_us: end.time_us,
            done: false,
            cleanup,
        };
        let feed = Feed::pull(source, h.token.child_token());
        tail::run(sink, feed, req, &progress, &h.token).await
    }

    /// One whole message, for "Load full payload": direct get when the stream allows it.
    #[rpc::query(name = "getMessage", perm = "nats.read", risk = Risk::Read)]
    async fn get_message(&self, ctx: Ctx, input: NatsGetMessageInput) -> ToolResult<MessageRecord> {
        let session = ctx.session().id.clone();
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        if input.sequence == 0 {
            return Err(ToolError::invalid(TOOL, "sequence", "a sequence from 1").into());
        }
        let info = get_info(&h.value, &name).await?;
        let message = stored_get(
            &h.value,
            &name,
            info.config.allow_direct,
            input.sequence,
            None,
        )
        .await?
        .ok_or_else(|| {
            ToolError::not_found(
                TOOL,
                "message",
                format!("no message at sequence {} in {name}", input.sequence),
            )
        })?;
        let codecs = self.0.codecs(&session, &input.conn_id)?;
        let mut decode = input.decode.unwrap_or_default();
        decode.max_payload_bytes = Some(
            u32::try_from(message.payload.len())
                .unwrap_or(u32::MAX)
                .max(1),
        );
        let target = message
            .subject
            .clone()
            .map(|subject| Target::stream_subject(name.clone(), subject));
        let row = decode_row(&codecs, message, &decode, target.as_ref(), 0).await;
        Ok(MessageRecord::from_row(&row))
    }
}

/// What a direct get's reply adds to the stored message's own headers.
const DIRECT_GET_HEADERS: [&str; 7] = [
    "Nats-Stream",
    "Nats-Sequence",
    "Nats-Time-Stamp",
    "Nats-Subject",
    "Nats-Num-Pending",
    "Nats-Last-Sequence",
    "Nats-UpTo-Sequence",
];

/// The stored message at `sequence`, or with `next` the first one at or after it on that
/// subject (wildcards allowed); `None` when there is none. Direct get when the stream allows it,
/// `STREAM.MSG.GET` otherwise. Neither creates a consumer nor acknowledges anything.
pub(super) async fn stored_get(
    c: &NatsClient,
    stream: &str,
    direct: bool,
    sequence: u64,
    next: Option<&str>,
) -> Result<Option<Message>, ToolError> {
    if !direct {
        let mut body = serde_json::json!({ "seq": sequence });
        if let Some(subject) = next {
            body["next_by_subj"] = subject.into();
        }
        return msg_get(c, stream, &body).await;
    }
    let js_stream = direct_stream(c, stream).await?;
    let got = match next {
        Some(subject) => {
            js_stream
                .direct_get_next_for_subject(subject, Some(sequence))
                .await
        }
        None => js_stream.direct_get(sequence).await,
    };
    direct_message(stream, got)
}

/// The last stored message on `subject` (a counter's total, DOC-21 §6.8.3); `None` when there is
/// none. Direct get when the stream allows it, `STREAM.MSG.GET` otherwise.
pub(super) async fn stored_last(
    c: &NatsClient,
    stream: &str,
    direct: bool,
    subject: &str,
) -> Result<Option<Message>, ToolError> {
    if !direct {
        return msg_get(c, stream, &serde_json::json!({ "last_by_subj": subject })).await;
    }
    let got = direct_stream(c, stream)
        .await?
        .direct_get_last_for_subject(subject)
        .await;
    direct_message(stream, got)
}

/// `STREAM.MSG.GET`; only "no message" is `None`: a stream deleted under a Follow must end it,
/// not be polled.
async fn msg_get(
    c: &NatsClient,
    stream: &str,
    body: &serde_json::Value,
) -> Result<Option<Message>, ToolError> {
    match api::<RawGet, _>(c, "get message", format!("STREAM.MSG.GET.{stream}"), body).await {
        Ok(raw) => raw_message(stream, raw.message).map(Some),
        Err(e)
            if e.remote
                .as_ref()
                .is_some_and(|r| r.code == code::MESSAGE_NOT_FOUND.to_string()) =>
        {
            Ok(None)
        }
        Err(e) => Err(e),
    }
}

async fn direct_stream(c: &NatsClient, stream: &str) -> Result<stream::Stream<()>, ToolError> {
    c.jetstream
        .get_stream_no_info(stream)
        .await
        .map_err(|e| remote("get message", e))
}

/// A direct get's answer as a message: its own headers, not the ones the reply adds.
fn direct_message(
    stream: &str,
    got: Result<async_nats::jetstream::message::StreamMessage, stream::DirectGetError>,
) -> Result<Option<Message>, ToolError> {
    use async_nats::jetstream::stream::DirectGetErrorKind;
    let m = match got {
        Ok(m) => m,
        Err(e) if e.kind() == DirectGetErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(remote("get message", e)),
    };
    let mut out = Message::new(
        stream,
        m.payload.to_vec(),
        us(m.time),
        TimestampKind::Stored,
    );
    out.subject = Some(m.subject.to_string());
    out.sequence = Some(m.sequence);
    let mut headers = headers_of(Some(&m.headers));
    headers.retain(|h| !DIRECT_GET_HEADERS.contains(&h.name.as_str()));
    out.headers = Some(headers);
    Ok(Some(out))
}

/// How often Follow asks again on a stream read without a consumer (TSK-195, DOC-21 OQ).
const PEEK_POLL: Duration = Duration::from_millis(500);

/// A browse of a work-queue or interest stream (TSK-195): no consumer, no ack. It reads the next
/// stored message on the subject from a cursor, one request each, so the gaps acknowledged
/// messages leave cost nothing; Follow asks again every [`PEEK_POLL`] once it has caught up.
struct Peek {
    client: Arc<NatsClient>,
    stream: String,
    direct: bool,
    /// The subject filter, `>` for all.
    subject: String,
    /// The next sequence to read from.
    cursor: u64,
    follow: bool,
    /// The last sequence when the browse started.
    stop_at: u64,
    end_sequence: Option<u64>,
    end_us: Option<i64>,
    done: bool,
}

impl Peek {
    async fn get(&self, sequence: u64) -> Result<Option<Message>, ToolError> {
        stored_get(
            &self.client,
            &self.stream,
            self.direct,
            sequence,
            Some(&self.subject),
        )
        .await
    }

    /// The first sequence whose next message on the subject was stored at or after `at`: a binary
    /// search, since stored times grow with the sequence.
    async fn seek_time(&self, first: u64, last: u64, at: i64) -> Result<u64, ToolError> {
        let (mut lo, mut hi) = (first.max(1), last.saturating_add(1));
        while lo < hi {
            let mid = lo + (hi - lo) / 2;
            match self.get(mid).await? {
                Some(m) if m.timestamp_us < at => {
                    lo = m.sequence.unwrap_or(mid).max(mid) + 1;
                }
                _ => hi = mid,
            }
        }
        Ok(lo)
    }
}

impl PullSource for Peek {
    async fn next(&mut self) -> Result<Option<Vec<Message>>, ToolError> {
        let started = tokio::time::Instant::now();
        let mut out = Vec::new();
        while !self.done && out.len() < BATCH_ROWS {
            let Some(m) = self.get(self.cursor).await? else {
                if !self.follow {
                    self.done = true;
                } else if out.is_empty() {
                    tokio::time::sleep(PEEK_POLL).await;
                    continue;
                }
                break;
            };
            let sequence = m.sequence.unwrap_or(self.cursor);
            if (!self.follow && sequence > self.stop_at)
                || self.end_sequence.is_some_and(|e| sequence > e)
                || self.end_us.is_some_and(|e| m.timestamp_us > e)
            {
                self.done = true;
                break;
            }
            self.cursor = sequence + 1;
            out.push(m);
            if self.end_sequence.is_some_and(|e| sequence >= e)
                || (!self.follow && sequence >= self.stop_at)
            {
                self.done = true;
            }
            // One round trip a message: what is here by now shows, the rest comes next batch.
            if started.elapsed() >= tail::BATCH_INTERVAL {
                break;
            }
        }
        if out.is_empty() && self.done {
            return Ok(None);
        }
        Ok(Some(out))
    }
}

/// A message the `STREAM.MSG.GET` API answered (payload and headers in base64).
pub(super) fn raw_message(stream: &str, m: RawStored) -> Result<Message, ToolError> {
    use base64::Engine as _;
    let b64 = base64::engine::general_purpose::STANDARD;
    let payload = b64
        .decode(m.data.as_bytes())
        .map_err(|e| remote("get message", e))?;
    let headers = match m.headers.as_deref().filter(|h| !h.is_empty()) {
        Some(h) => {
            let bytes = b64
                .decode(h.as_bytes())
                .map_err(|e| remote("get message", e))?;
            Some(parse_headers(&bytes))
        }
        None => None,
    };
    let mut out = Message::new(stream, payload, us(m.time), TimestampKind::Stored);
    out.subject = Some(m.subject);
    out.sequence = Some(m.seq);
    out.headers = Some(headers_of(headers.as_ref()));
    Ok(out)
}

/// `NATS/1.0\r\nName: value\r\n...` as a header map.
fn parse_headers(bytes: &[u8]) -> async_nats::HeaderMap {
    let mut map = async_nats::HeaderMap::new();
    let text = String::from_utf8_lossy(bytes);
    for line in text.split("\r\n").skip(1) {
        if let Some((k, v)) = line.split_once(':') {
            let k = k.trim();
            if !k.is_empty() {
                map.append(k, v.trim());
            }
        }
    }
    map
}

// ---- Procedures: consumers -------------------------------------------------------------------

/// `nats.js.consumers.*`.
pub struct NatsConsumersApi(pub Arc<Hub>);

#[rpc::router(namespace = "nats.js.consumers")]
impl NatsConsumersApi {
    /// A stream's consumers, in name order.
    #[rpc::query(perm = "nats.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: NatsStreamInput) -> ToolResult<Vec<NatsConsumerInfo>> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let name = name_of("stream", "stream", &input.stream)?;
        let out = list_consumers(&h.value, &name).await?;
        Ok(out.iter().map(consumer_info).collect())
    }

    /// A consumer's configuration and state (pending, ack pending, redelivered, waiting).
    #[rpc::query(perm = "nats.read", risk = Risk::Read)]
    async fn info(&self, ctx: Ctx, input: NatsConsumerInput) -> ToolResult<NatsConsumerInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let name = name_of("consumer", "consumer", &input.consumer)?;
        let info: consumer::Info = api(
            &h.value,
            "consumer info",
            format!("CONSUMER.INFO.{stream}.{name}"),
            &serde_json::json!({}),
        )
        .await?;
        Ok(consumer_info(&info))
    }

    /// Creates a pull or push consumer; `Conflict` on `name` when one by that name exists.
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn create(
        &self,
        ctx: Ctx,
        input: NatsConsumerCreateInput,
    ) -> ToolResult<NatsConsumerInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let config = consumer_config(&input.config)?;
        let name = config.name.clone().unwrap_or_default();
        let body =
            serde_json::json!({ "stream_name": stream, "config": config, "action": "create" });
        let info: consumer::Info = api(
            &h.value,
            "create consumer",
            format!("CONSUMER.CREATE.{stream}.{name}"),
            &body,
        )
        .await
        .map_err(consumer_field)?;
        Ok(consumer_info(&info))
    }

    /// Changes a consumer in place (`action: update`, NATS 2.10+): delivered and the ack floor
    /// stay. What the form does not model (pause, batch limits, memory storage)
    /// is kept as the server has it; a field NATS cannot change is sent as the form has it and
    /// refused with that field marked (DOC-21 OQ 141).
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn update(
        &self,
        ctx: Ctx,
        input: NatsConsumerCreateInput,
    ) -> ToolResult<NatsConsumerInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let mut config = consumer_config(&input.config)?;
        let name = config.name.clone().unwrap_or_default();
        let current = consumer_info_of(&h.value, &stream, &name).await?.config;
        keep_unmodeled(&mut config, &current);
        let body =
            serde_json::json!({ "stream_name": stream, "config": config, "action": "update" });
        let info: consumer::Info = api(
            &h.value,
            "update consumer",
            format!("CONSUMER.CREATE.{stream}.{name}"),
            &body,
        )
        .await
        .map_err(consumer_field)?;
        Ok(consumer_info(&info))
    }

    /// Stops delivery until `untilUs` (NATS 2.11+); the position and the messages are kept.
    /// A time that is not in the future is refused: the server would take it as "not paused".
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn pause(&self, ctx: Ctx, input: NatsConsumerPauseInput) -> ToolResult<NatsConsumerInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let name = name_of("consumer", "consumer", &input.consumer)?;
        let until = time_of("untilUs", input.until_us)?;
        if until <= OffsetDateTime::now_utc() {
            return Err(
                ToolError::invalid(TOOL, "untilUs", "the time must be in the future").into(),
            );
        }
        pause_request(&h.value, &stream, &name, Some(until)).await?;
        Ok(consumer_info(
            &consumer_info_of(&h.value, &stream, &name).await?,
        ))
    }

    /// Releases the pinned client (NATS 2.11+): the next pull of a group gets the pin. The
    /// server keeps one pin per consumer, so naming any of its groups releases it.
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn unpin(&self, ctx: Ctx, input: NatsConsumerUnpinInput) -> ToolResult<NatsConsumerInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let name = name_of("consumer", "consumer", &input.consumer)?;
        let _: serde::de::IgnoredAny = api(
            &h.value,
            "unpin consumer",
            format!("CONSUMER.UNPIN.{stream}.{name}"),
            &serde_json::json!({ "group": input.group }),
        )
        .await?;
        Ok(consumer_info(
            &consumer_info_of(&h.value, &stream, &name).await?,
        ))
    }

    /// Makes another replica the consumer's leader (DOC-21 OQ 145); refused when it has one
    /// replica, as for a stream. The answer is the consumer once the election has settled.
    #[rpc::mutation(name = "stepDown", perm = "nats.write", risk = Risk::Write)]
    async fn step_down(&self, ctx: Ctx, input: NatsConsumerInput) -> ToolResult<NatsConsumerInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let name = name_of("consumer", "consumer", &input.consumer)?;
        let before = consumer_info_of(&h.value, &stream, &name).await?;
        let leader = needs_replicas(before.cluster.as_ref(), "consumer", "move the leader of")?;
        let _: Success = api(
            &h.value,
            "step down the consumer leader",
            format!("CONSUMER.LEADER.STEPDOWN.{stream}.{name}"),
            &serde_json::json!({}),
        )
        .await?;
        // The server answers "temporarily unavailable" while the new leader is elected.
        let mut last: Result<consumer::Info, ToolError> =
            consumer_info_of(&h.value, &stream, &name).await;
        for _ in 0..30 {
            let moved = last.as_ref().is_ok_and(|i| {
                i.cluster
                    .as_ref()
                    .and_then(|c| c.leader.as_deref())
                    .is_some_and(|l| l != leader)
            });
            if moved {
                break;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
            match consumer_info_of(&h.value, &stream, &name).await {
                Ok(i) => last = Ok(i),
                Err(e) if last.is_err() => last = Err(e),
                Err(_) => {}
            }
        }
        let info = last?;
        Ok(consumer_info(&info))
    }

    /// Delivers again at once (a push consumer sends what waits when the next message arrives).
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn resume(&self, ctx: Ctx, input: NatsConsumerInput) -> ToolResult<NatsConsumerInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let name = name_of("consumer", "consumer", &input.consumer)?;
        pause_request(&h.value, &stream, &name, None).await?;
        Ok(consumer_info(
            &consumer_info_of(&h.value, &stream, &name).await?,
        ))
    }

    /// Starts a consumer again (NATS 2.14, `CONSUMER.RESET`): at the ack floor, at a sequence, or at
    /// the end. Below level 4 it is refused as `Conflict` before anything is sent, as 2.12 never
    /// answers. Consumer sequences start again from 1; a pause stays (DOC-21 OQ 160).
    #[rpc::mutation(perm = "nats.destroy", risk = Risk::Destructive)]
    async fn reset(
        &self,
        ctx: Ctx,
        input: NatsConsumerResetInput,
    ) -> ToolResult<NatsConsumerResetOutput> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let c = &h.value;
        let stream = name_of("stream", "stream", &input.stream)?;
        let name = name_of("consumer", "consumer", &input.consumer)?;
        c.need_level(LEVEL_2_14, "consumer").await?;
        let before = consumer_info_of(c, &stream, &name).await?;
        let seq = match (input.to, input.sequence) {
            (NatsResetTo::AckFloor, _) => None,
            (NatsResetTo::Sequence, Some(n)) if n > 0 => Some(n),
            (NatsResetTo::Sequence, _) => {
                return Err(ToolError::invalid(TOOL, "sequence", "a sequence from 1").into());
            }
            (NatsResetTo::End, _) => Some(get_info(c, &stream).await?.state.last_sequence + 1),
        };
        let body = match seq {
            Some(n) => serde_json::json!({ "seq": n }),
            None => serde_json::json!({}),
        };
        let out: ResetResponse = api(
            c,
            "reset consumer",
            format!("CONSUMER.RESET.{stream}.{name}"),
            &body,
        )
        .await?;
        let mut notes: Vec<crate::audit::Note> = vec![
            ("stream", stream),
            ("consumer", name),
            (
                "ack_floor_was",
                before.ack_floor.stream_sequence.to_string(),
            ),
            (
                "delivered_was",
                before.delivered.stream_sequence.to_string(),
            ),
            ("reset_seq", out.reset_seq.to_string()),
        ];
        if let Some(n) = seq {
            notes.push(("sequence", n.to_string()));
        }
        self.0.audit_notes().add(&ctx, notes);
        Ok(NatsConsumerResetOutput {
            consumer: consumer_info(&out.info),
            reset_seq: out.reset_seq,
        })
    }

    /// Deletes a consumer (its position goes with it).
    #[rpc::mutation(perm = "nats.destroy", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: NatsConsumerInput) -> ToolResult<Empty> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let name = name_of("consumer", "consumer", &input.consumer)?;
        let out: Success = api(
            &h.value,
            "delete consumer",
            format!("CONSUMER.DELETE.{stream}.{name}"),
            &serde_json::json!({}),
        )
        .await?;
        if !out.success {
            return Err(ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!("the server did not delete {name}"),
            )
            .into());
        }
        Ok(Empty {})
    }
}

/// What the consumer forms do not model, taken from the consumer as it is: an edit would reset
/// each of these to its default otherwise.
fn keep_unmodeled(new: &mut consumer::Config, cur: &consumer::Config) {
    new.rate_limit = cur.rate_limit;
    new.sample_frequency = cur.sample_frequency;
    new.flow_control = cur.flow_control;
    new.idle_heartbeat = cur.idle_heartbeat;
    new.max_batch = cur.max_batch;
    new.max_bytes = cur.max_bytes;
    new.max_expires = cur.max_expires;
    new.memory_storage = cur.memory_storage;
    new.pause_until = cur.pause_until;
    // The edit form has no replicas, and shows the inactive threshold of an ephemeral consumer only.
    if new.num_replicas == 0 {
        new.num_replicas = cur.num_replicas;
    }
    if cur.durable_name.is_some() && new.inactive_threshold.is_zero() {
        new.inactive_threshold = cur.inactive_threshold;
    }
}

/// The consumer form's field a server refusal is about (it names the setting, not our field).
/// More specific words come first.
fn consumer_field_of(description: &str) -> Option<&'static str> {
    let d = description.to_ascii_lowercase();
    let rules: &[(&[&str], &str)] = &[
        // 10159, 10161, 10162 and 10196 name the groups; 10197 the timeout; 10178 (push) the policy.
        (
            &[
                "at least one prioritygroup",
                "priority group name",
                "group name cannot",
                "have priority groups",
            ],
            "priorityGroups",
        ),
        (&["pinnedttl"], "priorityTimeoutMs"),
        (&["priority"], "priorityPolicy"),
        (&["max deliver"], "maxDeliver"),
        (&["backoff"], "backoffMs"),
        (&["deliver policy", "deliver_policy"], "deliver"),
        (&["ack policy", "ack_policy"], "ackPolicy"),
        (&["ack wait", "ack_wait"], "ackWaitMs"),
        (&["max ack pending", "max_ack_pending"], "maxAckPending"),
        (&["max waiting", "max_waiting"], "maxWaiting"),
        (&["replay"], "replay"),
        (&["deliver subject", "deliver_subject"], "deliverSubject"),
        (&["filter", "subject"], "filterSubjects"),
        (&["inactive"], "inactiveThresholdMs"),
        (&["replica"], "replicas"),
        (&["metadata"], "metadata"),
        (&["description"], "description"),
    ];
    rules
        .iter()
        .find(|(words, _)| words.iter().any(|w| d.contains(w)))
        .map(|(_, field)| *field)
}

/// A refused consumer change: `Invalid` with the consumer form's field, not a stream's. The server
/// answers some refusals ("deliver policy can not be updated", 10012) as a plain API failure, so
/// an answer with a server error code that names a field counts too.
fn consumer_field(mut e: ToolError) -> ToolError {
    let api_answer = e
        .remote
        .as_ref()
        .is_some_and(|r| r.code.parse::<u32>().is_ok());
    if e.kind == ToolErrorKind::Invalid || (e.kind == ToolErrorKind::Remote && api_answer) {
        let text = e
            .remote
            .as_ref()
            .and_then(|r| r.detail.as_deref())
            .unwrap_or(&e.message);
        e.field = consumer_field_of(text).map(str::to_owned);
        if e.field.is_some() {
            e.kind = ToolErrorKind::Invalid;
        }
    }
    e
}

async fn consumer_info_of(
    c: &NatsClient,
    stream: &str,
    name: &str,
) -> Result<consumer::Info, ToolError> {
    api(
        c,
        "consumer info",
        format!("CONSUMER.INFO.{stream}.{name}"),
        &serde_json::json!({}),
    )
    .await
}

/// `CONSUMER.RESET`'s answer: the consumer as it is now, and where it starts.
#[derive(Deserialize)]
struct ResetResponse {
    #[serde(flatten)]
    info: consumer::Info,
    reset_seq: u64,
}

/// `CONSUMER.PAUSE`: a time pauses, no time resumes.
async fn pause_request(
    c: &NatsClient,
    stream: &str,
    name: &str,
    until: Option<OffsetDateTime>,
) -> Result<(), ToolError> {
    #[derive(Serialize)]
    struct Body {
        #[serde(
            with = "time::serde::rfc3339::option",
            skip_serializing_if = "Option::is_none"
        )]
        pause_until: Option<OffsetDateTime>,
    }
    let what = if until.is_some() {
        "pause consumer"
    } else {
        "resume consumer"
    };
    let _: async_nats::jetstream::stream::PauseResponse = api(
        c,
        what,
        format!("CONSUMER.PAUSE.{stream}.{name}"),
        &Body { pause_until: until },
    )
    .await?;
    Ok(())
}

/// Mounts `nats.js.*`.
pub fn mount(router: &Router, hub: &Arc<Hub>) -> Result<(), RegistryError> {
    router.mount(NatsStreamsApi(Arc::clone(hub)))?;
    router.mount(NatsConsumersApi(Arc::clone(hub)))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn form() -> NatsStreamConfig {
        NatsStreamConfig {
            name: "ORDERS".into(),
            description: None,
            subjects: vec!["orders.>".into()],
            storage: NatsStorage::File,
            retention: NatsRetention::Limits,
            discard: NatsDiscard::Old,
            discard_new_per_subject: false,
            max_messages: Some(5_000_000),
            max_bytes: None,
            max_age_ms: Some(86_400_000),
            max_message_size: None,
            max_messages_per_subject: None,
            max_consumers: None,
            replicas: 1,
            duplicate_window_ms: None,
            allow_direct: true,
            allow_rollup: false,
            deny_delete: false,
            deny_purge: false,
            allow_message_ttl: true,
            subject_delete_marker_ttl_ms: Some(600_000),
            allow_counter: false,
            allow_schedules: true,
            allow_atomic: true,
            allow_batched: false,
            compression: NatsCompression::S2,
            metadata: Some(BTreeMap::from([("team".into(), "orders".into())])),
            subject_transform: Some(NatsSubjectTransform {
                source: "orders.v1.>".into(),
                destination: "orders.>".into(),
            }),
            republish: Some(NatsRepublish {
                source: "orders.>".into(),
                destination: "mirror.orders.>".into(),
                headers_only: true,
            }),
            placement: Some(NatsPlacement {
                cluster: Some("edge".into()),
                tags: vec!["ssd".into()],
            }),
            consumer_inactive_threshold_ms: Some(3_600_000),
            consumer_max_ack_pending: Some(1000),
            first_sequence: None,
            sealed: false,
            mirror: None,
            sources: Vec::new(),
        }
    }

    #[test]
    fn the_form_goes_onto_the_config_and_back() {
        let mut c = stream::Config {
            name: "ORDERS".into(),
            ..stream::Config::default()
        };
        apply(&mut c, &form()).unwrap();
        assert_eq!(c.max_messages, 5_000_000);
        assert_eq!(c.max_bytes, -1);
        assert_eq!(c.max_age, Duration::from_secs(86_400));
        assert_eq!(c.compression, Some(Compression::S2));
        let back = NatsStreamConfig::from(&c);
        assert_eq!(back, form());
    }

    #[test]
    fn a_switch_that_is_off_is_not_sent() {
        // NATS 2.12 refuses `allow_batched` as an unknown field (10025, DOC-21 §6.8.1).
        let mut c = stream::Config {
            name: "ORDERS".into(),
            ..stream::Config::default()
        };
        apply(&mut c, &form()).unwrap();
        let json = serde_json::to_value(&c).unwrap();
        assert_eq!(json["allow_msg_schedules"], true);
        assert_eq!(json["allow_atomic"], true);
        assert!(json.get("allow_batched").is_none(), "{json}");
        assert!(json.get("allow_msg_counter").is_none(), "{json}");
    }

    #[test]
    fn an_update_keeps_what_the_form_does_not_show() {
        let mut c = stream::Config {
            name: "ORDERS".into(),
            sources: Some(vec![stream::Source {
                name: "EU".into(),
                ..stream::Source::default()
            }]),
            ..stream::Config::default()
        };
        let mut f = form();
        f.subjects.clear();
        apply(&mut c, &f).unwrap();
        assert_eq!(c.sources.as_ref().unwrap()[0].name, "EU");
    }

    #[test]
    fn hidden_settings_are_cleared_by_the_form_and_the_first_sequence_is_kept() {
        let mut c = stream::Config {
            first_sequence: Some(100),
            ..stream::Config::default()
        };
        apply(&mut c, &form()).unwrap();
        c.metadata.insert("_nats.ver".into(), "2.12.15".into());
        assert_eq!(c.metadata.len(), 2);
        let shown = NatsStreamConfig::from(&c);
        // `_nats.*` is shown, never sent back.
        apply(&mut c, &shown).unwrap();
        assert_eq!(c.metadata.keys().collect::<Vec<_>>(), ["team"]);
        let mut f = form();
        f.metadata = None;
        f.subject_transform = None;
        f.republish = None;
        f.placement = None;
        f.consumer_inactive_threshold_ms = None;
        f.consumer_max_ack_pending = None;
        f.first_sequence = Some(7);
        apply(&mut c, &f).unwrap();
        assert!(c.metadata.is_empty());
        assert_eq!(c.subject_transform, None);
        assert_eq!(c.republish, None);
        assert_eq!(c.placement, None);
        assert_eq!(c.consumer_limits, None);
        assert_eq!(c.first_sequence, Some(100));
    }

    #[test]
    fn a_placement_refusal_marks_replicas_unless_the_form_places_the_stream() {
        let said = "no suitable peers for placement";
        assert_eq!(field_of(said), Some("replicas"));
        let refused = |c: &NatsStreamConfig| {
            refused_placement(ToolError::invalid(TOOL, "replicas", said), c).field
        };
        assert_eq!(refused(&form()).as_deref(), Some("placement"));
        let mut f = form();
        f.placement = None;
        assert_eq!(refused(&f).as_deref(), Some("replicas"));
    }

    #[test]
    fn form_values_are_checked() {
        let mut c = stream::Config::default();
        let mut f = form();
        f.subjects = vec!["orders.>.x".into()];
        assert_eq!(
            apply(&mut c, &f).unwrap_err().field.as_deref(),
            Some("subjects")
        );
        let mut f = form();
        f.subjects.clear();
        assert_eq!(
            apply(&mut c, &f).unwrap_err().field.as_deref(),
            Some("subjects")
        );
        let mut f = form();
        f.replicas = 7;
        assert_eq!(
            apply(&mut c, &f).unwrap_err().field.as_deref(),
            Some("replicas")
        );
        let mut f = form();
        f.max_bytes = Some(0);
        assert_eq!(
            apply(&mut c, &f).unwrap_err().field.as_deref(),
            Some("maxBytes")
        );
        let mut f = form();
        f.subject_delete_marker_ttl_ms = Some(500);
        assert_eq!(
            apply(&mut c, &f).unwrap_err().field.as_deref(),
            Some("subjectDeleteMarkerTtlMs")
        );
        assert!(name_of("name", "stream", "OR DERS").is_err());
        assert!(name_of("name", "stream", "orders.eu").is_err());
        assert_eq!(name_of("name", "stream", " ORDERS ").unwrap(), "ORDERS");
    }

    #[test]
    fn server_errors_name_their_field() {
        let e = api_error(
            "create stream",
            ApiError {
                code: 400,
                err_code: code::STREAM_SUBJECT_OVERLAP,
                description: "subjects overlap with an existing stream".into(),
            },
        );
        assert_eq!(e.kind, ToolErrorKind::Invalid);
        assert_eq!(e.field.as_deref(), Some("subjects"));
        let e = api_error(
            "create stream",
            ApiError {
                code: 400,
                err_code: code::STREAM_NAME_EXIST,
                description: "stream name already in use with a different configuration".into(),
            },
        );
        assert_eq!(e.kind, ToolErrorKind::Conflict);
        let e = api_error(
            "update stream",
            ApiError {
                code: 500,
                err_code: code::INSUFFICIENT_RESOURCES,
                description: "insufficient resources".into(),
            },
        );
        assert_eq!(e.field.as_deref(), Some("maxBytes"));
        let e = api_error(
            "info",
            ApiError {
                code: 404,
                err_code: code::STREAM_NOT_FOUND,
                description: "stream not found".into(),
            },
        );
        assert_eq!(e.kind, ToolErrorKind::NotFound);
        assert_eq!(e.remote.unwrap().code, "10059");
        // A reset's refusal keeps the server's reason, on the sequence (its words name no field).
        let e = api_error(
            "reset consumer",
            ApiError {
                code: 400,
                err_code: code::CONSUMER_INVALID_RESET,
                description: "invalid reset: below start seq".into(),
            },
        );
        assert_eq!(e.kind, ToolErrorKind::Invalid);
        assert_eq!(e.field.as_deref(), Some("sequence"));
        assert_eq!(e.message, "invalid reset: below start seq");
    }

    #[test]
    fn max_ack_pending_keeps_no_limit_apart_from_the_default() {
        for (stored, shown) in [(-1, Some(-1)), (0, None), (20, Some(20))] {
            let consumer = consumer::Config {
                durable_name: Some("c".into()),
                max_ack_pending: stored,
                ack_wait: Duration::from_secs(30),
                ..consumer::Config::default()
            };
            let form = NatsConsumerConfig::from(&consumer);
            assert_eq!(form.max_ack_pending, shown);
            assert_eq!(consumer_config(&form).unwrap().max_ack_pending, stored);

            let stream = stream::Config {
                name: "S".into(),
                subjects: vec!["s.>".into()],
                num_replicas: 1,
                consumer_limits: (stored != 0).then_some(stream::ConsumerLimits {
                    inactive_threshold: Duration::ZERO,
                    max_ack_pending: stored,
                }),
                ..stream::Config::default()
            };
            let form = NatsStreamConfig::from(&stream);
            assert_eq!(form.consumer_max_ack_pending, shown);
            let mut back = stream.clone();
            apply(&mut back, &form).unwrap();
            assert_eq!(back.consumer_limits, stream.consumer_limits);
        }
        for wrong in [0, -2] {
            let e = ack_pending("maxAckPending", Some(wrong)).unwrap_err();
            assert_eq!(e.field.as_deref(), Some("maxAckPending"));
        }
    }

    #[test]
    fn a_consumer_from_the_form() {
        let f = NatsConsumerConfig {
            name: "billing".into(),
            durable: true,
            description: None,
            filter_subjects: vec!["orders.eu.>".into()],
            deliver: NatsDeliverFrom::ByStartSequence,
            start_sequence: Some(10),
            start_time_us: None,
            ack_policy: NatsAckPolicy::Explicit,
            ack_wait_ms: 30_000,
            max_deliver: Some(5),
            max_ack_pending: None,
            max_waiting: None,
            replay: NatsReplayPolicy::Instant,
            deliver_subject: None,
            deliver_group: None,
            inactive_threshold_ms: None,
            headers_only: false,
            replicas: None,
            pause_until_us: None,
            backoff_ms: Some(vec![1_000, 10_000]),
            metadata: Some(BTreeMap::from([("team".into(), "payments".into())])),
            priority_policy: Some(NatsPriorityPolicy::PinnedClient),
            priority_groups: Some(vec!["jobs".into()]),
            priority_timeout_ms: Some(120_000),
        };
        let c = consumer_config(&f).unwrap();
        assert_eq!(c.priority_policy, PriorityPolicy::PinnedClient);
        assert_eq!(c.durable_name.as_deref(), Some("billing"));
        assert_eq!(c.filter_subject, "orders.eu.>");
        assert_eq!(
            c.deliver_policy,
            DeliverPolicy::ByStartSequence { start_sequence: 10 }
        );
        assert_eq!(NatsConsumerConfig::from(&c), f);
        // The form never sends a pause (OQ 140); the server's pause is shown, not sent back.
        assert!(c.pause_until.is_none());
        let mut paused = c.clone();
        paused.pause_until = Some(time_of("t", 1_800_000_000_000_000).unwrap());
        assert_eq!(
            NatsConsumerConfig::from(&paused).pause_until_us,
            Some(1_800_000_000_000_000)
        );
        // The server's own `_nats.*` labels are shown, never sent back; a zero wait is refused.
        let mut labels = f.clone();
        labels
            .metadata
            .as_mut()
            .unwrap()
            .insert("_nats.ver".into(), "2.12.15".into());
        let sent = consumer_config(&labels).unwrap();
        assert_eq!(sent.metadata.keys().collect::<Vec<_>>(), ["team"]);
        let mut zero = f.clone();
        zero.backoff_ms = Some(vec![1_000, 0]);
        assert_eq!(
            consumer_config(&zero).unwrap_err().field.as_deref(),
            Some("backoffMs")
        );
        let mut eph = f.clone();
        eph.durable = false;
        let c = consumer_config(&eph).unwrap();
        assert_eq!(c.durable_name, None);
        assert_eq!(c.inactive_threshold, EPHEMERAL_INACTIVE);
        let mut push = f.clone();
        push.deliver_group = Some("workers".into());
        assert_eq!(
            consumer_config(&push).unwrap_err().field.as_deref(),
            Some("deliverGroup")
        );
        let mut bad = f;
        bad.start_sequence = None;
        assert_eq!(
            consumer_config(&bad).unwrap_err().field.as_deref(),
            Some("startSequence")
        );
    }

    #[test]
    fn a_refused_edit_names_the_consumer_field() {
        for (said, field) in [
            ("deliver policy can not be updated", "deliver"),
            ("ack policy can not be updated", "ackPolicy"),
            ("replay policy can not be updated", "replay"),
            ("max waiting can not be updated", "maxWaiting"),
            (
                "max deliver is required to be > length of backoff values",
                "maxDeliver",
            ),
            (
                "filter subject orders.> does not overlap the stream's subjects",
                "filterSubjects",
            ),
            // NATS 2.12.15's words for 10159, 10161, 10162, 10178, 10196 and 10197.
            (
                "Setting PriorityPolicy requires at least one PriorityGroup to be set",
                "priorityGroups",
            ),
            ("Group name cannot be an empty string", "priorityGroups"),
            (
                "Valid priority group name must match A-Z, a-z, 0-9, -_/=)+ and may not exceed 16 characters",
                "priorityGroups",
            ),
            (
                "priority groups can not be used with push consumers",
                "priorityPolicy",
            ),
            (
                "consumer can not have priority groups when policy is none",
                "priorityGroups",
            ),
            (
                "PinnedTTL cannot be set when PriorityPolicy is none",
                "priorityTimeoutMs",
            ),
        ] {
            assert_eq!(consumer_field_of(said), Some(field), "{said}");
        }
        let refused = |kind, code: &str| {
            let mut e = ToolError::new(kind, TOOL, "deliver policy can not be updated");
            e.remote = Some(RemoteError {
                code: code.into(),
                name: None,
                detail: Some(e.message.clone()),
            });
            consumer_field(e)
        };
        let e = refused(ToolErrorKind::Remote, "10012");
        assert_eq!(
            (e.kind, e.field.as_deref()),
            (ToolErrorKind::Invalid, Some("deliver"))
        );
        // A timeout is not a refusal, whatever its text says.
        let e = refused(ToolErrorKind::Remote, "timeout");
        assert_eq!((e.kind, e.field), (ToolErrorKind::Remote, None));
    }

    #[test]
    fn stored_headers_are_parsed() {
        let map =
            parse_headers(b"NATS/1.0\r\nLab-Seq: 7\r\nContent-Type: application/json\r\n\r\n");
        assert_eq!(map.get("Lab-Seq").map(|v| v.as_str()), Some("7"));
        assert_eq!(
            map.get("Content-Type").map(|v| v.as_str()),
            Some("application/json")
        );
    }
}
