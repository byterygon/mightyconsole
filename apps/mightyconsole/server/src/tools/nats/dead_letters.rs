//! Dead letters (DOC-28 §3.7, §3.8, TSK-190): the messages a consumer gave up on, and delivering
//! them again by publishing a copy.
//!
//! - `nats.deadLetters.list` (`nats.read`): one consumer's dead letters from two sources, the
//!   advisories the Monitor's poller kept in the last hour, and every capture stream (a stream
//!   whose subjects take the consumer's max-deliveries or terminated advisories, whatever its
//!   name). Each row says whether its message is still in the stream (OQ 5: it stays until a limit
//!   or a delete removes it).
//! - `nats.deadLetters.redeliver` (`nats.write`): reads each message (direct get) and publishes a
//!   copy through JetStream, in sequence order, waiting for each ack. Every `Nats-*` header of the
//!   original is dropped (the server acts on them: `Nats-Expected-*`, `Nats-Rollup`, `Nats-TTL`),
//!   except `Nats-Msg-Id` when asked to keep it; `Mightyconsole-Redelivered-From` and `-At` are
//!   added. An ack the server marks duplicate stored nothing, so its sequence is not delivered.
//!   The delivered sequences are kept on the handle under a `redeliveryId`.
//! - `nats.deadLetters.deleteOriginals` (`nats.destroy`, confirmed by the stream's name): deletes
//!   the originals of one redeliver call, only the sequences it delivered (OQ 2), never a list the
//!   client sends.
//!
//! The audit detail names the stream, the sequences as ranges (`101-140,150`) and their count,
//! and a typed subject; never a payload.

use std::collections::{BTreeMap, VecDeque};
use std::sync::{Arc, Mutex};

use ambidex::{Ctx, rpc};
use async_nats::jetstream::stream;
use futures_util::StreamExt as _;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use ts_rs::TS;

use super::client::{NatsClient, publish_subject};
use super::jetstream::{delete_one, get_info, list_streams, name_of, stored_get};
use super::monitor::poller::{CALLS_AT_ONCE, event_of, is_dead_letter};
use super::{TOOL, handle};
use crate::audit::Note;
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult, random_id};

/// Sequences one redeliver call may take.
pub const MAX_SEQUENCES: usize = 100;
/// Rows one list returns, newest first.
pub const MAX_ROWS: usize = 500;
/// Advisories read from one capture stream, at most.
pub const MAX_CAPTURE_READS: usize = 5_000;
/// How long a redeliver call's delivered set may be deleted: the confirmation's two minutes and
/// time to read the result first.
pub const REDELIVERY_FOR_MS: u64 = 15 * 60_000;
/// Redeliver calls remembered per connection; the oldest goes first.
pub const MAX_REDELIVERIES: usize = 32;

pub const REDELIVERED_FROM: &str = "Mightyconsole-Redelivered-From";
pub const REDELIVERED_AT: &str = "Mightyconsole-Redelivered-At";

// ---- Wire types ------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsDeadLettersListInput {
    pub conn_id: String,
    pub stream: String,
    pub consumer: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsDeadLetterReason {
    /// Past `max_deliver`.
    MaxDeliveries,
    /// Terminated by the client (`-TERM`).
    Terminated,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsDeadLetter {
    pub stream_seq: u64,
    pub reason: NatsDeadLetterReason,
    /// Unix milliseconds of the latest advisory about it.
    pub t_ms: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub deliveries: Option<u64>,
    /// Whether the message is still in the stream.
    pub in_stream: bool,
    /// Its subject, when it is still in the stream.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub subject: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsDeadLettersList {
    /// Newest first, at most 500.
    pub rows: Vec<NatsDeadLetter>,
    /// The capture streams read, by name.
    pub capture_streams: Vec<String>,
    /// Whether a Monitor's poller is running on this connection (its advisories are a source).
    pub advisories_live: bool,
    /// More dead letters than the rows, or a capture stream read only in part.
    pub truncated: bool,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsRedeliverInput {
    pub conn_id: String,
    pub stream: String,
    /// 1 to 100 stream sequences.
    pub sequences: Vec<u64>,
    /// Publish to this subject instead of each message's own.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
    /// Keep `Nats-Msg-Id` (a copy inside the duplicate window is then not stored).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub keep_msg_id: Option<bool>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsRedeliverOutcome {
    Delivered,
    /// No longer in the stream.
    Skipped,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsRedelivered {
    pub sequence: u64,
    pub outcome: NatsRedeliverOutcome,
    /// The stream the copy went to (a typed subject may belong to another one).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub stream: Option<String>,
    /// The copy's sequence there.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub new_sequence: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsRedeliverOutput {
    /// Names the delivered sequences for `deleteOriginals`, for 15 minutes; absent when none
    /// was delivered.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub redelivery_id: Option<String>,
    pub results: Vec<NatsRedelivered>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsDeleteOriginalsInput {
    pub conn_id: String,
    /// The stream of the redeliver call (the phrase of the confirmation).
    pub stream: String,
    pub redelivery_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NatsDeleteOutcome {
    Deleted,
    /// Already gone.
    Skipped,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsDeletedOriginal {
    pub sequence: u64,
    pub outcome: NatsDeleteOutcome,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsDeleteOriginalsOutput {
    pub results: Vec<NatsDeletedOriginal>,
}

// ---- The handle's side -----------------------------------------------------------------------

struct Redelivery {
    id: String,
    stream: String,
    delivered: Vec<u64>,
    until_ms: u64,
}

/// The delivered sets of this connection's recent redeliver calls (OQ 2): the only sequences
/// `deleteOriginals` may delete.
#[derive(Default)]
pub struct Redeliveries(Mutex<VecDeque<Redelivery>>);

impl Redeliveries {
    fn lock(&self) -> std::sync::MutexGuard<'_, VecDeque<Redelivery>> {
        self.0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn keep(&self, stream: &str, delivered: Vec<u64>, now_ms: u64) -> String {
        let id = random_id();
        let mut kept = self.lock();
        kept.retain(|r| r.until_ms > now_ms);
        while kept.len() >= MAX_REDELIVERIES {
            kept.pop_front();
        }
        kept.push_back(Redelivery {
            id: id.clone(),
            stream: stream.to_owned(),
            delivered,
            until_ms: now_ms + REDELIVERY_FOR_MS,
        });
        id
    }

    /// The delivered sequences of `id` on `stream`, while it lasts.
    fn delivered(&self, id: &str, stream: &str, now_ms: u64) -> Option<Vec<u64>> {
        self.lock()
            .iter()
            .find(|r| r.id == id && r.stream == stream && r.until_ms > now_ms)
            .map(|r| r.delivered.clone())
    }
}

// ---- Helpers ---------------------------------------------------------------------------------

/// Sorted sequences as ranges: `101-140,150`.
pub fn ranges(sorted: &[u64]) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < sorted.len() {
        let start = sorted[i];
        let mut end = start;
        while i + 1 < sorted.len() && sorted[i + 1] == end + 1 {
            i += 1;
            end = sorted[i];
        }
        out.push(if start == end {
            start.to_string()
        } else {
            format!("{start}-{end}")
        });
        i += 1;
    }
    out.join(",")
}

/// The audit fields for sequences (DOC-27 OQ 15): their ranges while they fit in one value, and
/// always their count.
fn sequence_notes(notes: &mut Vec<Note>, key: &'static str, count_key: &'static str, s: &[u64]) {
    let text = ranges(s);
    if text.len() <= security_types::AuditDetail::MAX_VALUE_BYTES {
        notes.push((key, text));
    }
    notes.push((count_key, s.len().to_string()));
}

/// The headers of a copy: the original's without any `Nats-*` header (but `Nats-Msg-Id` when
/// kept), and where and when it came from.
pub fn copy_headers(
    original: &[message_codecs::Header],
    keep_msg_id: bool,
    from: &str,
    at: &str,
) -> async_nats::HeaderMap {
    let mut map = async_nats::HeaderMap::new();
    for h in original {
        let lower = h.name.to_ascii_lowercase();
        let server_header = lower.starts_with("nats-") && !(keep_msg_id && lower == "nats-msg-id");
        if server_header || lower.starts_with("mightyconsole-redelivered-") {
            continue;
        }
        map.append(h.name.as_str(), String::from_utf8_lossy(&h.value).as_ref());
    }
    map.insert(REDELIVERED_FROM, from);
    map.insert(REDELIVERED_AT, at);
    map
}

fn sequences_of(list: &[u64]) -> Result<Vec<u64>, ToolError> {
    let mut s = list.to_vec();
    s.sort_unstable();
    s.dedup();
    if s.is_empty() {
        return Err(ToolError::invalid(
            TOOL,
            "sequences",
            "at least one sequence",
        ));
    }
    if s.len() > MAX_SEQUENCES {
        return Err(ToolError::invalid(
            TOOL,
            "sequences",
            format!("at most {MAX_SEQUENCES} sequences at once"),
        ));
    }
    if s[0] == 0 {
        return Err(ToolError::invalid(
            TOOL,
            "sequences",
            "sequences start at 1",
        ));
    }
    Ok(s)
}

fn now_ms(hub: &Hub) -> u64 {
    hub.clock().now_unix_ms()
}

/// `MSG.DELETE` of a sequence already gone fails with "sequence N not found" (nats-server
/// `JSStreamMsgDeleteFailedF`, 10043, seen on 2.12), a get with "no message found".
/// One past the end answers 10057 "stream store EOF" (2.12), which is gone as well.
pub(super) fn is_message_gone(e: &ToolError) -> bool {
    const MSG_DELETE_FAILED: &str = "10043";
    const MSG_DELETE_REFUSED: &str = "10057";
    (e.kind == ToolErrorKind::NotFound && e.resource.as_deref() == Some("message"))
        || e.remote.as_ref().is_some_and(|r| {
            let detail = r.detail.as_deref().unwrap_or_default();
            (r.code == MSG_DELETE_FAILED && detail.ends_with("not found"))
                || (r.code == MSG_DELETE_REFUSED && detail.contains("EOF"))
        })
}

/// One advisory about a dead letter, from either source.
struct Seen {
    stream_seq: u64,
    reason: NatsDeadLetterReason,
    t_ms: i64,
    deliveries: Option<u64>,
}

fn seen_of(e: &super::monitor::poller::MonitorEvent) -> Option<Seen> {
    if !is_dead_letter(&e.kind) {
        return None;
    }
    Some(Seen {
        stream_seq: e.stream_seq?,
        reason: if e.kind == "CONSUMER.MAX_DELIVERIES" {
            NatsDeadLetterReason::MaxDeliveries
        } else {
            NatsDeadLetterReason::Terminated
        },
        t_ms: e.t_ms,
        deliveries: e.deliveries,
    })
}

/// One row per sequence, from the latest advisory about it, newest first.
fn merge(seen: impl IntoIterator<Item = Seen>) -> Vec<Seen> {
    let mut by_seq: BTreeMap<u64, Seen> = BTreeMap::new();
    for s in seen {
        match by_seq.get(&s.stream_seq) {
            Some(kept) if kept.t_ms >= s.t_ms => {}
            _ => {
                by_seq.insert(s.stream_seq, s);
            }
        }
    }
    let mut out: Vec<Seen> = by_seq.into_values().collect();
    out.sort_by(|a, b| b.t_ms.cmp(&a.t_ms).then(b.stream_seq.cmp(&a.stream_seq)));
    out
}

/// The dead-letter advisories of `stream`/`consumer` kept in the capture stream `capture`, and
/// whether it was read only in part.
async fn read_capture(
    c: &NatsClient,
    capture: &stream::Info,
    stream: &str,
    consumer: &str,
) -> Result<(Vec<Seen>, bool), ToolError> {
    let name = &capture.config.name;
    let direct = capture.config.allow_direct;
    let subject = format!("$JS.EVENT.ADVISORY.CONSUMER.*.{stream}.{consumer}");
    let mut out = Vec::new();
    let mut cursor = capture.state.first_sequence.max(1);
    for _ in 0..MAX_CAPTURE_READS {
        let Some(m) = stored_get(c, name, direct, cursor, Some(&subject)).await? else {
            return Ok((out, false));
        };
        let seq = m.sequence.unwrap_or(cursor);
        cursor = seq + 1;
        let t_ms = m.timestamp_us / 1000;
        if let Some(seen) = m
            .subject
            .as_deref()
            .and_then(|s| event_of(s, &m.payload, t_ms))
            .as_ref()
            .and_then(seen_of)
        {
            out.push(seen);
        }
    }
    // shortcut: reads the oldest MAX_CAPTURE_READS advisories; read from the end when a capture
    // stream this busy shows up.
    Ok((out, true))
}

// ---- Procedures ------------------------------------------------------------------------------

/// `nats.deadLetters.*`.
pub struct NatsDeadLettersApi(pub Arc<Hub>);

#[rpc::router(namespace = "nats.deadLetters")]
impl NatsDeadLettersApi {
    /// One consumer's dead letters, newest first: from the Monitor's advisories of the last hour
    /// and from every capture stream, each with whether its message is still in the stream.
    #[rpc::query(perm = "nats.read", risk = Risk::Read)]
    async fn list(
        &self,
        ctx: Ctx,
        input: NatsDeadLettersListInput,
    ) -> ToolResult<NatsDeadLettersList> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let c = &h.value;
        let name = name_of("stream", "stream", &input.stream)?;
        let consumer = name_of("consumer", "consumer", &input.consumer)?;
        let info = get_info(c, &name).await?;

        let poller = c.monitor.running();
        let mut seen: Vec<Seen> = poller
            .as_ref()
            .map(|p| p.dead_letter_events(&name, &consumer))
            .unwrap_or_default()
            .iter()
            .chain(&c.monitor.left_behind(&name, &consumer))
            .filter_map(|e| seen_of(e))
            .collect();

        // Capture streams: those whose subjects take this consumer's advisories.
        let mut captures: BTreeMap<String, stream::Info> = BTreeMap::new();
        for kind in ["MAX_DELIVERIES", "MSG_TERMINATED"] {
            let subject = format!("$JS.EVENT.ADVISORY.CONSUMER.{kind}.{name}.{consumer}");
            for s in list_streams(c, Some(&subject)).await? {
                captures.insert(s.config.name.clone(), s);
            }
        }
        let mut truncated = false;
        for capture in captures.values() {
            let (more, partial) = read_capture(c, capture, &name, &consumer).await?;
            seen.extend(more);
            truncated |= partial;
        }

        let mut merged = merge(seen);
        if merged.len() > MAX_ROWS {
            merged.truncate(MAX_ROWS);
            truncated = true;
        }
        let direct = info.config.allow_direct;
        let rows: Vec<Result<NatsDeadLetter, ToolError>> =
            futures_util::stream::iter(merged.into_iter().map(|s| {
                let name = name.clone();
                async move {
                    let got = stored_get(c, &name, direct, s.stream_seq, None).await?;
                    let here = got.filter(|m| m.sequence.is_none_or(|q| q == s.stream_seq));
                    Ok(NatsDeadLetter {
                        stream_seq: s.stream_seq,
                        reason: s.reason,
                        t_ms: s.t_ms,
                        deliveries: s.deliveries,
                        in_stream: here.is_some(),
                        subject: here.and_then(|m| m.subject),
                    })
                }
            }))
            .buffered(CALLS_AT_ONCE)
            .collect()
            .await;
        Ok(NatsDeadLettersList {
            rows: rows.into_iter().collect::<Result<_, _>>()?,
            capture_streams: captures.into_keys().collect(),
            advisories_live: poller.is_some(),
            truncated,
        })
    }

    /// Delivers messages again by publishing a copy of each, in sequence order (§3.8).
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn redeliver(
        &self,
        ctx: Ctx,
        input: NatsRedeliverInput,
    ) -> ToolResult<NatsRedeliverOutput> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let c = &h.value;
        let name = name_of("stream", "stream", &input.stream)?;
        let sequences = sequences_of(&input.sequences)?;
        let target = match input.subject.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => Some(publish_subject("subject", s)?),
            _ => None,
        };
        let keep_msg_id = input.keep_msg_id.unwrap_or(false);
        let info = get_info(c, &name).await?;
        // A copy has no `Nats-Incr` and keeps a payload: a counter stream refuses it (10169).
        if info.config.allow_message_counter {
            return Err(ToolError::invalid(
                TOOL,
                "stream",
                format!("{name} counts: a copy would carry no increment and the server refuses it"),
            )
            .into());
        }
        let now = now_ms(&self.0);
        let at = OffsetDateTime::from_unix_timestamp_nanos(i128::from(now) * 1_000_000)
            .ok()
            .and_then(|t| t.format(&Rfc3339).ok())
            .unwrap_or_default();

        let mut results = Vec::with_capacity(sequences.len());
        let mut delivered = Vec::new();
        for &seq in &sequences {
            let failed = |e: String| NatsRedelivered {
                sequence: seq,
                outcome: NatsRedeliverOutcome::Failed,
                stream: None,
                new_sequence: None,
                error: Some(e),
            };
            let m = match stored_get(c, &name, info.config.allow_direct, seq, None).await {
                Ok(Some(m)) if m.sequence.is_none_or(|q| q == seq) => m,
                Ok(_) => {
                    results.push(NatsRedelivered {
                        sequence: seq,
                        outcome: NatsRedeliverOutcome::Skipped,
                        stream: None,
                        new_sequence: None,
                        error: None,
                    });
                    continue;
                }
                Err(e) => {
                    results.push(failed(e.message));
                    continue;
                }
            };
            let Some(subject) = target.clone().or(m.subject.clone()) else {
                results.push(failed("the message has no subject".into()));
                continue;
            };
            let headers = copy_headers(
                m.headers.as_deref().unwrap_or_default(),
                keep_msg_id,
                &format!("{name}/{seq}"),
                &at,
            );
            let sent = match c
                .jetstream
                .publish_with_headers(subject, headers, m.payload.into())
                .await
            {
                Ok(ack) => ack.await,
                Err(e) => Err(e),
            };
            match sent {
                // A duplicate stored nothing: the original must stay (OQ 2).
                Ok(ack) if ack.duplicate => results.push(failed(
                    "not stored: the server took it for a duplicate (Nats-Msg-Id inside the \
                     duplicate window)"
                        .into(),
                )),
                Ok(ack) => {
                    delivered.push(seq);
                    results.push(NatsRedelivered {
                        sequence: seq,
                        outcome: NatsRedeliverOutcome::Delivered,
                        stream: Some(ack.stream),
                        new_sequence: Some(ack.sequence),
                        error: None,
                    });
                }
                Err(e) => results.push(failed(e.to_string())),
            }
        }

        let mut notes: Vec<Note> = vec![("stream", name.clone())];
        if let Some(t) = &target {
            notes.push(("subject", t.clone()));
        }
        sequence_notes(&mut notes, "sequences", "sequences_count", &sequences);
        notes.push(("delivered_count", delivered.len().to_string()));
        self.0.audit_notes().add(&ctx, notes);

        let redelivery_id =
            (!delivered.is_empty()).then(|| c.redeliveries.keep(&name, delivered, now));
        Ok(NatsRedeliverOutput {
            redelivery_id,
            results,
        })
    }

    /// Deletes the originals a redeliver call delivered (§3.8, OQ 2), after the confirmation.
    #[rpc::mutation(name = "deleteOriginals", perm = "nats.destroy", risk = Risk::Destructive)]
    async fn delete_originals(
        &self,
        ctx: Ctx,
        input: NatsDeleteOriginalsInput,
    ) -> ToolResult<NatsDeleteOriginalsOutput> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let c = &h.value;
        let name = name_of("stream", "stream", &input.stream)?;
        let sequences = c
            .redeliveries
            .delivered(&input.redelivery_id, &name, now_ms(&self.0))
            .ok_or_else(|| {
                ToolError::not_found(
                    TOOL,
                    "redelivery",
                    format!(
                        "no recent Deliver again on {name} with this id (it lasts 15 minutes); \
                         deliver again first"
                    ),
                )
            })?;
        let mut results = Vec::with_capacity(sequences.len());
        let mut deleted = 0usize;
        for &seq in &sequences {
            let (outcome, error) = match delete_one(c, &name, seq).await {
                Ok(_) => {
                    deleted += 1;
                    (NatsDeleteOutcome::Deleted, None)
                }
                Err(e) if is_message_gone(&e) => (NatsDeleteOutcome::Skipped, None),
                Err(e) => (NatsDeleteOutcome::Failed, Some(e.message)),
            };
            results.push(NatsDeletedOriginal {
                sequence: seq,
                outcome,
                error,
            });
        }
        let mut notes: Vec<Note> = vec![("stream", name)];
        sequence_notes(&mut notes, "sequences", "sequences_count", &sequences);
        notes.push(("deleted_count", deleted.to_string()));
        self.0.audit_notes().add(&ctx, notes);
        Ok(NatsDeleteOriginalsOutput { results })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sequences_become_ranges() {
        assert_eq!(
            ranges(&[101, 102, 103, 150, 152, 153]),
            "101-103,150,152-153"
        );
        assert_eq!(ranges(&[7]), "7");
        assert_eq!(ranges(&[]), "");
    }

    #[test]
    fn too_many_sequences_leave_only_their_count() {
        let every_other: Vec<u64> = (1..=200).map(|i| i * 2).collect();
        let mut notes = Vec::new();
        sequence_notes(&mut notes, "sequences", "sequences_count", &every_other);
        assert_eq!(notes, vec![("sequences_count", "200".to_owned())]);
        let mut notes = Vec::new();
        sequence_notes(&mut notes, "sequences", "sequences_count", &[3, 4, 5, 9]);
        assert_eq!(
            notes,
            vec![
                ("sequences", "3-5,9".to_owned()),
                ("sequences_count", "4".to_owned())
            ]
        );
    }

    #[test]
    fn sequences_are_sorted_deduplicated_and_bounded() {
        assert_eq!(sequences_of(&[5, 3, 5]).unwrap(), vec![3, 5]);
        assert_eq!(
            sequences_of(&[]).unwrap_err().field.as_deref(),
            Some("sequences")
        );
        assert!(sequences_of(&[0, 1]).is_err());
        let many: Vec<u64> = (1..=101).collect();
        assert!(sequences_of(&many).is_err());
        let enough: Vec<u64> = (1..=100).collect();
        assert_eq!(sequences_of(&enough).unwrap().len(), 100);
    }

    #[test]
    fn a_copy_drops_every_server_header_and_says_where_it_came_from() {
        let original = vec![
            message_codecs::Header::new("Nats-Msg-Id", "abc"),
            message_codecs::Header::new("Nats-Expected-Last-Sequence", "4"),
            message_codecs::Header::new("nats-rollup", "all"),
            message_codecs::Header::new("Nats-TTL", "1s"),
            message_codecs::Header::new("Mightyconsole-Redelivered-From", "OLD/1"),
            message_codecs::Header::new("Trace-Id", "t1"),
            message_codecs::Header::new("Trace-Id", "t2"),
        ];
        let h = copy_headers(&original, false, "ORDERS/7", "2026-12-03T00:00:00Z");
        let names: Vec<String> = h.iter().map(|(k, _)| k.to_string()).collect();
        assert!(
            !names
                .iter()
                .any(|n| n.to_ascii_lowercase().starts_with("nats-")),
            "{names:?}"
        );
        assert_eq!(h.get_all("Trace-Id").count(), 2);
        assert_eq!(h.get(REDELIVERED_FROM).unwrap().as_str(), "ORDERS/7");
        assert_eq!(
            h.get(REDELIVERED_AT).unwrap().as_str(),
            "2026-12-03T00:00:00Z"
        );

        let kept = copy_headers(&original, true, "ORDERS/7", "x");
        assert_eq!(kept.get("Nats-Msg-Id").unwrap().as_str(), "abc");
        assert!(kept.get("Nats-Rollup").is_none() && kept.get("nats-rollup").is_none());
    }

    #[test]
    fn the_latest_advisory_about_a_sequence_wins_and_rows_are_newest_first() {
        let s = |seq, t_ms, reason| Seen {
            stream_seq: seq,
            reason,
            t_ms,
            deliveries: Some(1),
        };
        let rows = merge([
            s(4, 10, NatsDeadLetterReason::Terminated),
            s(4, 20, NatsDeadLetterReason::MaxDeliveries),
            s(9, 15, NatsDeadLetterReason::MaxDeliveries),
            s(4, 5, NatsDeadLetterReason::Terminated),
        ]);
        let got: Vec<(u64, i64, NatsDeadLetterReason)> = rows
            .iter()
            .map(|r| (r.stream_seq, r.t_ms, r.reason))
            .collect();
        assert_eq!(
            got,
            vec![
                (4, 20, NatsDeadLetterReason::MaxDeliveries),
                (9, 15, NatsDeadLetterReason::MaxDeliveries)
            ]
        );
    }

    #[test]
    fn a_redelivery_is_found_by_id_and_stream_until_it_expires() {
        let r = Redeliveries::default();
        let id = r.keep("ORDERS", vec![3, 4], 1_000);
        assert_eq!(r.delivered(&id, "ORDERS", 1_001), Some(vec![3, 4]));
        assert_eq!(r.delivered(&id, "OTHER", 1_001), None);
        assert_eq!(r.delivered("nope", "ORDERS", 1_001), None);
        assert_eq!(r.delivered(&id, "ORDERS", 1_000 + REDELIVERY_FOR_MS), None);
        for _ in 0..MAX_REDELIVERIES {
            r.keep("ORDERS", vec![1], 2_000);
        }
        assert_eq!(
            r.delivered(&id, "ORDERS", 2_001),
            None,
            "the oldest went first"
        );
    }
}
