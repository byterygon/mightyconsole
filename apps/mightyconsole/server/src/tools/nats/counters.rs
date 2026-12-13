//! NATS counters (DOC-21 §6.8.3, TSK-276): a counter stream (`allow_msg_counter`, NATS 2.12) keeps
//! each subject's total as the stored message `{"val":"6"}`; a publish with `Nats-Incr` and an empty
//! payload adds to it.
//!
//! - `nats.js.counters.list` (`nats.read`): the subjects of a counter stream with the total, the
//!   last increment and what the sources added, read from each subject's last message.
//! - `nats.js.counters.add` (`nats.write`): one increment, with a fresh `Nats-Msg-Id` so a retry
//!   after a lost answer does not count twice. The answer carries the new total.
//!
//! Totals are decimal strings of any size and never pass through a number. Starting a subject
//! again from 0 is the stream purge of that subject (`nats.js.streams.purge`, Destructive).

use std::collections::BTreeMap;
use std::sync::Arc;

use ambidex::{Ctx, RegistryError, Router, rpc};
use futures_util::StreamExt as _;
use message_codecs::Message;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::client::{LEVEL_2_12, NatsClient, publish_subject, subscribe_subject};
use super::jetstream::{ApiResponse, api_error, get_info, name_of, stored_last, subjects_matching};
use super::{TOOL, handle};
use crate::core::{Hub, RemoteError, ToolError, ToolErrorKind, ToolResult, random_id};

/// Subjects one list reads (one request each).
pub const MAX_COUNTERS: usize = 1000;
/// Reads in flight at once.
const AT_ONCE: usize = 16;

/// The server's words for a refused increment (nats-server `server/errors.json`).
mod code {
    /// The stream that takes the subject has no counters.
    pub const NOT_A_COUNTER: u32 = 10168;
    /// No `Nats-Incr`, a payload, or a value that is not an integer.
    pub const BAD_INCREMENT: std::ops::RangeInclusive<u32> = 10169..=10171;
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsCountersListInput {
    pub conn_id: String,
    pub stream: String,
    /// Only subjects that match (wildcards allowed); all when empty.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
}

/// What a source stream added to a counter that sources it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsCounterSource {
    pub stream: String,
    pub subject: String,
    /// The source's total, a decimal string.
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsCounter {
    pub subject: String,
    /// The total, a decimal string of any size.
    pub value: String,
    /// The `Nats-Incr` of the last message, as written (`+1`, `-3`); none when the total came from
    /// the sources alone.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_increment: Option<String>,
    pub time_us: i64,
    #[ts(type = "number")]
    pub sequence: u64,
    pub sources: Vec<NatsCounterSource>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsCountersList {
    pub counters: Vec<NatsCounter>,
    /// More subjects match than this answer holds (at most 1,000): narrow with a filter.
    pub truncated: bool,
    /// How many subjects match.
    #[ts(type = "number")]
    pub total: u64,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsCounterAddInput {
    pub conn_id: String,
    pub subject: String,
    /// A whole number of any size, with or without a sign (`+25`, `-3`, `1000000000000000000000`).
    pub increment: String,
    /// The `Nats-Msg-Id`: the same for a retry after a lost answer, so it is not counted twice.
    /// A fresh one when empty.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub msg_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsCounterAdded {
    /// The stream that took the subject.
    pub stream: String,
    #[ts(type = "number")]
    pub sequence: u64,
    /// The new total as the server answered: other publishers' increments may be in it.
    pub value: String,
    /// The server saw this `Nats-Msg-Id` already and counted nothing.
    pub duplicate: bool,
}

/// The answer to a counter publish.
#[derive(Deserialize)]
struct Ack {
    #[serde(default)]
    stream: String,
    #[serde(default)]
    seq: u64,
    #[serde(default)]
    val: Option<String>,
    #[serde(default)]
    duplicate: bool,
}

/// `[+-]digits`: what `Nats-Incr` takes (the server reads a big integer).
pub fn increment_of(text: &str) -> Result<&str, ToolError> {
    let t = text.trim();
    let digits = t.strip_prefix(['+', '-']).unwrap_or(t);
    if digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ToolError::invalid(
            TOOL,
            "increment",
            "a whole number, such as 1, +25 or -3",
        ));
    }
    Ok(t)
}

fn header<'a>(m: &'a Message, name: &str) -> Option<&'a str> {
    m.headers
        .as_deref()?
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case(name))?
        .text()
}

/// `{"SOURCE_STREAM": {"subject": "total"}}` (ADR-49), as rows in name order.
fn sources_of(header: &str) -> Vec<NatsCounterSource> {
    let Ok(map) = serde_json::from_str::<BTreeMap<String, BTreeMap<String, String>>>(header) else {
        return Vec::new();
    };
    map.into_iter()
        .flat_map(|(stream, subjects)| {
            subjects
                .into_iter()
                .map(move |(subject, value)| NatsCounterSource {
                    stream: stream.clone(),
                    subject,
                    value,
                })
        })
        .collect()
}

/// A subject's last message as a counter. The total is the payload's `val`, a string.
fn counter_of(subject: String, m: &Message) -> NatsCounter {
    let value = serde_json::from_slice::<serde_json::Value>(&m.payload)
        .ok()
        .and_then(|v| v.get("val")?.as_str().map(str::to_owned))
        .unwrap_or_else(|| String::from_utf8_lossy(&m.payload).into_owned());
    NatsCounter {
        subject,
        value,
        last_increment: header(m, "Nats-Incr").map(str::to_owned),
        time_us: m.timestamp_us,
        sequence: m.sequence.unwrap_or(0),
        sources: header(m, "Nats-Counter-Sources")
            .map(sources_of)
            .unwrap_or_default(),
    }
}

/// `nats.js.counters.*`.
pub struct NatsCountersApi(pub Arc<Hub>);

#[rpc::router(namespace = "nats.js.counters")]
impl NatsCountersApi {
    /// The counters of a stream: each subject's total, last increment and sources.
    #[rpc::query(perm = "nats.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: NatsCountersListInput) -> ToolResult<NatsCountersList> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let c: &NatsClient = &h.value;
        let name = name_of("stream", "stream", &input.stream)?;
        c.need_level(LEVEL_2_12, "stream").await?;
        let info = get_info(c, &name).await?;
        if !info.config.allow_message_counter {
            return Err(ToolError::invalid(
                TOOL,
                "stream",
                format!("{name} is not a counter stream"),
            )
            .into());
        }
        let filter = match input.subject.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => subscribe_subject(s).map_err(|mut e| {
                e.field = Some("subject".into());
                e
            })?,
            _ => ">".to_owned(),
        };
        let (mut subjects, total) = subjects_matching(c, &name, &filter).await?;
        subjects.truncate(MAX_COUNTERS);
        let direct = info.config.allow_direct;
        let read = futures_util::stream::iter(subjects.into_iter().map(|subject| {
            let name = name.clone();
            async move {
                let m = stored_last(c, &name, direct, &subject).await?;
                Ok::<_, ToolError>(m.map(|m| counter_of(subject, &m)))
            }
        }))
        .buffered(AT_ONCE)
        .collect::<Vec<_>>()
        .await;
        // A subject purged between the two reads has no message any more: it is not listed.
        let counters = read
            .into_iter()
            .collect::<Result<Vec<_>, _>>()?
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        Ok(NatsCountersList {
            truncated: total > MAX_COUNTERS as u64,
            counters,
            total,
        })
    }

    /// Adds `increment` to the counter on `subject`: an empty message with `Nats-Incr`, and a
    /// `Nats-Msg-Id` (fresh unless the caller retries with its own).
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn add(&self, ctx: Ctx, input: NatsCounterAddInput) -> ToolResult<NatsCounterAdded> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let c = &h.value;
        let subject = publish_subject("subject", &input.subject)?;
        let increment = increment_of(&input.increment)?;
        c.need_level(LEVEL_2_12, "subject").await?;
        let mut headers = async_nats::HeaderMap::new();
        headers.insert("Nats-Incr", increment);
        let msg_id = match input.msg_id.as_deref().map(str::trim) {
            Some(id) if !id.is_empty() => {
                if id.len() > 128 || id.contains(char::is_whitespace) {
                    return Err(ToolError::invalid(
                        TOOL,
                        "msgId",
                        "at most 128 characters, no spaces",
                    )
                    .into());
                }
                id.to_owned()
            }
            _ => random_id(),
        };
        headers.insert("Nats-Msg-Id", msg_id.as_str());
        let sent = tokio::select! {
            biased;
            () = h.token.cancelled() => return Err(ToolError::connection_gone(TOOL).into()),
            r = tokio::time::timeout(
                c.request_timeout,
                c.client.request_with_headers(subject.clone(), headers, bytes::Bytes::new()),
            ) => r,
        };
        let reply = match sent {
            Ok(Ok(m)) => m,
            Ok(Err(e)) if e.kind() == async_nats::client::RequestErrorKind::NoResponders => {
                return Err(ToolError::new(
                    ToolErrorKind::Remote,
                    TOOL,
                    format!("No stream takes {subject}"),
                )
                .with_remote(RemoteError {
                    code: "no_responders".into(),
                    name: None,
                    detail: Some(e.to_string()),
                })
                .into());
            }
            Ok(Err(e)) => return Err(super::client::remote("add to a counter", e).into()),
            Err(_) => {
                // The message may have been stored: a retry with the same `msgId` is not counted twice.
                return Err(ToolError::new(
                    ToolErrorKind::Remote,
                    TOOL,
                    "No answer from the stream: the increment may have been counted. Press Add again to retry; it is counted once.",
                )
                .with_remote(RemoteError {
                    code: "timeout".into(),
                    name: None,
                    detail: None,
                })
                .into());
            }
        };
        let answer: ApiResponse<Ack> = serde_json::from_slice(&reply.payload)
            .map_err(|e| super::client::remote("add to a counter", e))?;
        match answer {
            ApiResponse::Ok(ack) => Ok(NatsCounterAdded {
                stream: ack.stream,
                sequence: ack.seq,
                value: ack.val.unwrap_or_default(),
                duplicate: ack.duplicate,
            }),
            ApiResponse::Err { error } => {
                let field = match error.err_code {
                    code::NOT_A_COUNTER => Some("subject"),
                    n if code::BAD_INCREMENT.contains(&n) => Some("increment"),
                    _ => None,
                };
                let mut e = api_error("add to a counter", error);
                if let Some(field) = field {
                    e.kind = ToolErrorKind::Invalid;
                    e.field = Some(field.into());
                }
                Err(e.into())
            }
        }
    }
}

pub fn mount(router: &Router, hub: &Arc<Hub>) -> Result<(), RegistryError> {
    router.mount(NatsCountersApi(Arc::clone(hub)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use message_codecs::{Header, TimestampKind};

    fn stored(payload: &str, headers: &[(&str, &str)]) -> Message {
        let mut m = Message::new(
            "PAGEVIEWS",
            payload,
            1_700_000_000_000_000,
            TimestampKind::Stored,
        );
        m.sequence = Some(88);
        m.headers = Some(headers.iter().map(|(k, v)| Header::new(*k, *v)).collect());
        m
    }

    #[test]
    fn increments_are_whole_numbers_of_any_size() {
        for ok in ["1", "+25", "-3", "0", " 7 ", "18446744073709551616"] {
            assert!(increment_of(ok).is_ok(), "{ok}");
        }
        for bad in ["", "+", "-", "1.5", "1e3", "abc", "--1", "1 2", "+-1"] {
            let e = increment_of(bad).unwrap_err();
            assert_eq!(e.field.as_deref(), Some("increment"), "{bad}");
        }
    }

    #[test]
    fn a_counter_keeps_its_total_as_a_string() {
        let m = stored(
            r#"{"val":"18446744073709551616"}"#,
            &[
                ("Nats-Incr", "+65536"),
                (
                    "Nats-Counter-Sources",
                    r#"{"PV_US":{"pageviews.home":"472503"},"PV_EU":{"pageviews.home":"812004"}}"#,
                ),
            ],
        );
        let c = counter_of("pageviews.bytes".into(), &m);
        assert_eq!(c.value, "18446744073709551616");
        assert_eq!(c.last_increment.as_deref(), Some("+65536"));
        assert_eq!(c.sequence, 88);
        let names: Vec<_> = c
            .sources
            .iter()
            .map(|s| (s.stream.as_str(), s.value.as_str()))
            .collect();
        assert_eq!(names, [("PV_EU", "812004"), ("PV_US", "472503")]);
    }

    #[test]
    fn a_total_with_no_increment_or_sources() {
        let c = counter_of("a".into(), &stored(r#"{"val":"0"}"#, &[]));
        assert_eq!(
            (c.value.as_str(), c.last_increment, c.sources.len()),
            ("0", None, 0)
        );
    }
}
