//! Message schedules (DOC-21 §6.8.4, OQ 158, 159; TSK-277): `nats.js.schedules.*`.
//!
//! A schedule is a stored message with `Nats-Schedule` and `Nats-Schedule-Target`; the server has
//! no list of them, so `list` reads the last message of each subject under a filter and keeps
//! those that carry `Nats-Schedule`. `create` publishes one (NATS 2.12 takes only `@at`; every,
//! cron, time zone and source need 2.14), refusing before sending what the server would refuse or
//! what would fire at once. `cancel` purges the schedule's one subject, up to the message it
//! checked still holds a schedule (OQ 159: Write with `nats.write`).

use std::sync::Arc;

use ambidex::{Ctx, RegistryError, Router, rpc};
use futures_util::StreamExt as _;
use message_codecs::message::HeaderInput;
use message_codecs::{ComposePayload, Message};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;
use ts_rs::TS;

use super::client::{
    LEVEL_2_12, LEVEL_2_14, NatsClient, header_map, publish_subject, subscribe_subject,
};
use super::jetstream::{RawGet, api, name_of, raw_message};
use super::{TOOL, encode, handle, request_error};
use crate::core::{Hub, RemoteError, ToolError, ToolErrorKind, ToolResult};

/// Subjects `list` reads, at most (DOC-21 §6.8.8).
pub const MAX_SCHEDULE_SUBJECTS: usize = 1000;
/// Last-message reads in flight at once while listing.
const READS_AT_ONCE: usize = 16;

const SCHEDULE: &str = "Nats-Schedule";
const TARGET: &str = "Nats-Schedule-Target";
const SOURCE: &str = "Nats-Schedule-Source";
const TIME_ZONE: &str = "Nats-Schedule-Time-Zone";
const TTL: &str = "Nats-Schedule-TTL";
const SCHEDULER: &str = "Nats-Scheduler";

// ---- Wire types ------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsSchedulesListInput {
    pub conn_id: String,
    pub stream: String,
    /// The schedule subjects to look under (wildcards allowed); `>` when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
}

/// A schedule waiting in a stream.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsSchedule {
    /// The schedule's own subject (one schedule per subject).
    pub subject: String,
    pub sequence: u64,
    /// `Nats-Schedule` as stored: `@at …`, `@every …`, a cron pattern, `@hourly`, `@daily`.
    pub pattern: String,
    /// When an `@at` schedule fires, microseconds since the epoch.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub at_us: Option<i64>,
    pub target: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub source: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub time_zone: Option<String>,
    /// `Nats-Schedule-TTL` as stored.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ttl: Option<String>,
    /// The payload's size in bytes.
    pub size: u64,
    /// When the schedule was stored.
    pub time_us: i64,
    /// A repeating schedule's last run: the target's last message, when this schedule sent it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_run_us: Option<i64>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsSchedulesListOutput {
    /// In subject order.
    pub schedules: Vec<NatsSchedule>,
    /// More subjects matched than were read ([`MAX_SCHEDULE_SUBJECTS`]): narrow the filter.
    pub truncated: bool,
}

/// A new schedule. Exactly one of `atUs`, `everyMs` and `cron` says when.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsScheduleCreateInput {
    pub conn_id: String,
    pub stream: String,
    /// The schedule's subject: a whole subject of the stream. A schedule already there is replaced.
    pub subject: String,
    /// Where it sends: a whole subject of the stream, not `subject`.
    pub target: String,
    /// Once, at this time (microseconds since the epoch; sent as UTC to the second).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub at_us: Option<i64>,
    /// Every so often, at least a second (NATS 2.14).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub every_ms: Option<u64>,
    /// A six-field cron pattern (seconds first), `@hourly` or `@daily` (NATS 2.14).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub cron: Option<String>,
    /// The cron pattern's time zone (IANA name); UTC when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub time_zone: Option<String>,
    /// Each run sends this subject's last message in place of `payload` (NATS 2.14).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub source: Option<String>,
    /// The sent message's TTL, whole seconds; needs per-message TTL on the stream.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub ttl_ms: Option<u64>,
    /// `Nats-Schedule*` are the form's to set and are refused here.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub headers: Option<Vec<HeaderInput>>,
    pub payload: ComposePayload,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsScheduleCreateOutput {
    pub sequence: u64,
    /// The subject held a schedule, which this one replaced.
    pub replaced: bool,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsScheduleCancelInput {
    pub conn_id: String,
    pub stream: String,
    /// The schedule's subject (a whole subject).
    pub subject: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsScheduleCancelOutput {
    /// `false` when the subject no longer held a schedule (it had fired): nothing was removed.
    pub cancelled: bool,
}

// ---- Helpers ---------------------------------------------------------------------------------

fn header<'m>(m: &'m Message, name: &str) -> Option<&'m str> {
    m.headers
        .as_ref()?
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case(name))
        .and_then(|h| h.text())
}

/// The last message on a whole subject of the stream, `None` when it has none.
async fn last_of(
    c: &NatsClient,
    stream: &str,
    subject: &str,
) -> Result<Option<Message>, ToolError> {
    match api::<RawGet, _>(
        c,
        "get message",
        format!("STREAM.MSG.GET.{stream}"),
        &serde_json::json!({ "last_by_subj": subject }),
    )
    .await
    {
        Ok(raw) => raw_message(stream, raw.message).map(Some),
        Err(e) if e.remote.as_ref().is_some_and(|r| r.code == "10037") => Ok(None),
        Err(e) => Err(e),
    }
}

/// `@at <RFC 3339>` as microseconds since the epoch.
fn at_of(pattern: &str) -> Option<i64> {
    let t = OffsetDateTime::parse(pattern.strip_prefix("@at ")?.trim(), &Rfc3339).ok()?;
    i64::try_from(t.unix_timestamp_nanos() / 1000).ok()
}

/// The `Nats-Schedule` value the input asks for, after the checks the server would make.
pub(crate) fn pattern_of(
    at_us: Option<i64>,
    every_ms: Option<u64>,
    cron: Option<&str>,
    now_us: i64,
) -> Result<String, ToolError> {
    match (at_us, every_ms, cron.map(str::trim)) {
        (Some(at), None, None) => {
            if at <= now_us {
                return Err(ToolError::invalid(
                    TOOL,
                    "when",
                    "that time has passed: the server would send it at once",
                ));
            }
            let t = OffsetDateTime::from_unix_timestamp(at / 1_000_000)
                .map_err(|_| ToolError::invalid(TOOL, "when", "not a valid time"))?;
            let text = t
                .format(&Rfc3339)
                .map_err(|_| ToolError::invalid(TOOL, "when", "not a valid time"))?;
            Ok(format!("@at {text}"))
        }
        (None, Some(ms), None) => {
            if ms < 1000 {
                return Err(ToolError::invalid(TOOL, "when", "at least every second"));
            }
            Ok(if ms % 1000 == 0 {
                format!("@every {}s", ms / 1000)
            } else {
                format!("@every {ms}ms")
            })
        }
        (None, None, Some(c)) if !c.is_empty() => Ok(c.to_owned()),
        _ => Err(ToolError::invalid(
            TOOL,
            "when",
            "a time, an interval or a cron pattern: one of them",
        )),
    }
}

/// The server's refusal of a schedule, on the field it is about (codes checked on NATS 2.14.10).
#[derive(Debug, Deserialize)]
struct PubError {
    #[serde(default)]
    err_code: u32,
    #[serde(default)]
    description: String,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum PubAnswer {
    Err { error: PubError },
    Ok { seq: u64 },
}

fn refused(stream: &str, e: PubError) -> ToolError {
    let field = match e.err_code {
        10060 => Some("subject"),
        10189 => Some("when"),
        10190 => Some("target"),
        10166 | 10191 => Some("ttlMs"),
        10203 => Some("source"),
        10223 => Some("timeZone"),
        _ => None,
    };
    let text = if e.err_code == 10060 {
        format!("not a subject of {stream}")
    } else {
        e.description.clone()
    };
    let mut out = match field {
        Some(f) => ToolError::invalid(TOOL, f, text),
        None => ToolError::new(ToolErrorKind::Remote, TOOL, text),
    };
    out.remote = Some(RemoteError {
        code: e.err_code.to_string(),
        name: None,
        detail: Some(e.description),
    });
    out
}

#[derive(Deserialize)]
struct Purged {
    #[serde(default)]
    purged: u64,
}

#[derive(Deserialize)]
struct SubjectsState {
    #[serde(default)]
    subjects: Option<HashMap<String, u64>>,
}

#[derive(Deserialize)]
struct SubjectsInfo {
    state: SubjectsState,
}

/// The schedule on `subject`, with its last run when it repeats.
async fn schedule_on(
    c: &NatsClient,
    stream: &str,
    subject: String,
) -> Result<Option<NatsSchedule>, ToolError> {
    let Some(m) = last_of(c, stream, &subject).await? else {
        return Ok(None);
    };
    let Some(pattern) = header(&m, SCHEDULE).map(str::to_owned) else {
        return Ok(None);
    };
    let target = header(&m, TARGET).unwrap_or_default().to_owned();
    let at_us = at_of(&pattern);
    let last_run_us = if at_us.is_none() && !target.is_empty() {
        last_of(c, stream, &target)
            .await?
            .filter(|t| header(t, SCHEDULER) == Some(subject.as_str()))
            .map(|t| t.timestamp_us)
    } else {
        None
    };
    Ok(Some(NatsSchedule {
        sequence: m.sequence.unwrap_or_default(),
        at_us,
        target,
        source: header(&m, SOURCE).map(str::to_owned),
        time_zone: header(&m, TIME_ZONE).map(str::to_owned),
        ttl: header(&m, TTL).map(str::to_owned),
        size: m.payload.len() as u64,
        time_us: m.timestamp_us,
        last_run_us,
        pattern,
        subject,
    }))
}

fn now_us() -> i64 {
    i64::try_from(OffsetDateTime::now_utc().unix_timestamp_nanos() / 1000).unwrap_or(i64::MAX)
}

// ---- Procedures ------------------------------------------------------------------------------

/// `nats.js.schedules.*`.
pub struct NatsSchedulesApi(pub Arc<Hub>);

#[rpc::router(namespace = "nats.js.schedules")]
impl NatsSchedulesApi {
    /// The schedules waiting under a subject filter: the last message of each subject that
    /// carries `Nats-Schedule`, up to 1,000 subjects.
    #[rpc::query(perm = "nats.read", risk = Risk::Read)]
    async fn list(
        &self,
        ctx: Ctx,
        input: NatsSchedulesListInput,
    ) -> ToolResult<NatsSchedulesListOutput> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        let filter = match input.subject.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => subscribe_subject(s).map_err(|mut e| {
                e.field = Some("subject".into());
                e
            })?,
            _ => ">".to_owned(),
        };
        let info: SubjectsInfo = api(
            &h.value,
            "stream subjects",
            format!("STREAM.INFO.{stream}"),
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
        let truncated = subjects.len() > MAX_SCHEDULE_SUBJECTS;
        subjects.truncate(MAX_SCHEDULE_SUBJECTS);
        let c = &h.value;
        let found: Vec<Result<Option<NatsSchedule>, ToolError>> =
            futures_util::stream::iter(subjects)
                .map(|s| schedule_on(c, &stream, s))
                .buffered(READS_AT_ONCE)
                .collect()
                .await;
        let mut schedules = Vec::new();
        for f in found {
            schedules.extend(f?);
        }
        Ok(NatsSchedulesListOutput {
            schedules,
            truncated,
        })
    }

    /// Stores a schedule (replacing the one on its subject). Every, cron, a time zone and a
    /// source need NATS 2.14; a time already gone is refused, as the server would send it at once.
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn create(
        &self,
        ctx: Ctx,
        input: NatsScheduleCreateInput,
    ) -> ToolResult<NatsScheduleCreateOutput> {
        let session = ctx.session().id.clone();
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let c = &h.value;
        let stream = name_of("stream", "stream", &input.stream)?;
        let subject = publish_subject("subject", &input.subject)?;
        let target = publish_subject("target", &input.target)?;
        if target == subject {
            return Err(ToolError::invalid(
                TOOL,
                "target",
                "another subject than the schedule's own",
            )
            .into());
        }
        let source = match input.source.as_deref().map(str::trim) {
            Some(s) if !s.is_empty() => Some(publish_subject("source", s)?),
            _ => None,
        };
        let time_zone = input
            .time_zone
            .as_deref()
            .map(str::trim)
            .filter(|z| !z.is_empty());
        if time_zone.is_some() && input.cron.is_none() {
            return Err(ToolError::invalid(TOOL, "timeZone", "only with a cron pattern").into());
        }
        if let Some(ms) = input.ttl_ms
            && (ms < 1000 || ms % 1000 != 0)
        {
            return Err(ToolError::invalid(TOOL, "ttlMs", "whole seconds, at least one").into());
        }
        let user = input.headers.as_deref().unwrap_or_default();
        if let Some(bad) = user.iter().find(|h| {
            h.key
                .trim()
                .to_ascii_lowercase()
                .starts_with("nats-schedule")
        }) {
            return Err(ToolError::invalid(
                TOOL,
                "headers",
                format!("{} is set by the form", bad.key.trim()),
            )
            .into());
        }
        let pattern = pattern_of(input.at_us, input.every_ms, input.cron.as_deref(), now_us())?;
        // Checked before anything is sent: 2.12 takes only `@at` (DOC-21 §6.8.1).
        let need = if input.at_us.is_some() {
            LEVEL_2_12
        } else {
            LEVEL_2_14
        };
        c.need_level(need, "when").await?;
        if source.is_some() {
            c.need_level(LEVEL_2_14, "source").await?;
        }
        let replaced = last_of(c, &stream, &subject)
            .await?
            .is_some_and(|m| header(&m, SCHEDULE).is_some());
        let mut headers = header_map(user)?.unwrap_or_default();
        headers.insert(SCHEDULE, pattern.as_str());
        headers.insert(TARGET, target.as_str());
        // The subject must be this stream's, or the schedule lands in another (10060).
        headers.insert("Nats-Expected-Stream", stream.as_str());
        if let Some(z) = time_zone {
            headers.insert(TIME_ZONE, z);
        }
        if let Some(s) = &source {
            headers.insert(SOURCE, s.as_str());
        }
        if let Some(ms) = input.ttl_ms {
            headers.insert(TTL, (ms / 1000).to_string().as_str());
        }
        // The payload is what the target receives: its codecs encode it.
        let encoded = encode(&self.0, &session, &input.conn_id, &target, &input.payload).await?;
        let timeout = c.request_timeout;
        let request = async_nats::Request::new()
            .payload(bytes::Bytes::from(encoded.bytes))
            .headers(headers)
            .timeout(Some(timeout));
        let reply = tokio::select! {
            biased;
            () = h.token.cancelled() => return Err(ToolError::connection_gone(TOOL).into()),
            reply = c.client.send_request(subject.clone(), request) => reply,
        }
        .map_err(|e| {
            if e.kind() == async_nats::client::RequestErrorKind::NoResponders {
                ToolError::invalid(TOOL, "subject", format!("no stream takes {subject}"))
            } else {
                request_error(e, &subject, timeout)
            }
        })?;
        match serde_json::from_slice::<PubAnswer>(&reply.payload) {
            Ok(PubAnswer::Ok { seq }) => Ok(NatsScheduleCreateOutput {
                sequence: seq,
                replaced,
            }),
            Ok(PubAnswer::Err { error }) => Err(refused(&stream, error).into()),
            Err(e) => Err(super::client::remote("create schedule", e).into()),
        }
    }

    /// Cancels the schedule on a subject: purges that subject up to the message checked to hold a
    /// schedule, so a schedule stored since then stays. Works where deletes are denied.
    #[rpc::mutation(perm = "nats.write", risk = Risk::Write)]
    async fn cancel(
        &self,
        ctx: Ctx,
        input: NatsScheduleCancelInput,
    ) -> ToolResult<NatsScheduleCancelOutput> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let stream = name_of("stream", "stream", &input.stream)?;
        // One whole subject: a wildcard would purge many under `nats.write`.
        let subject = publish_subject("subject", &input.subject)?;
        let Some(sequence) = last_of(&h.value, &stream, &subject)
            .await?
            .filter(|m| header(m, SCHEDULE).is_some())
            .and_then(|m| m.sequence)
        else {
            return Ok(NatsScheduleCancelOutput { cancelled: false });
        };
        let out: Purged = api(
            &h.value,
            "cancel schedule",
            format!("STREAM.PURGE.{stream}"),
            &serde_json::json!({ "filter": subject, "seq": sequence + 1 }),
        )
        .await?;
        Ok(NatsScheduleCancelOutput {
            cancelled: out.purged > 0,
        })
    }
}

pub fn mount(router: &Router, hub: &Arc<Hub>) -> Result<(), RegistryError> {
    router.mount(NatsSchedulesApi(Arc::clone(hub)))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::client::check_level;
    use super::*;

    const NOW: i64 = 1_765_000_000_000_000;

    #[test]
    fn patterns_are_what_nats_takes() {
        let at = pattern_of(Some(NOW + 90_000_000), None, None, NOW).unwrap();
        assert!(at.starts_with("@at ") && at.ends_with('Z'), "{at}");
        assert_eq!(at_of(&at), Some((NOW + 90_000_000) / 1_000_000 * 1_000_000));
        assert_eq!(
            pattern_of(None, Some(30_000), None, NOW).unwrap(),
            "@every 30s"
        );
        assert_eq!(
            pattern_of(None, Some(1500), None, NOW).unwrap(),
            "@every 1500ms"
        );
        assert_eq!(
            pattern_of(None, None, Some(" 0 0 9 * * * "), NOW).unwrap(),
            "0 0 9 * * *"
        );
    }

    #[test]
    fn what_the_server_would_refuse_or_fire_at_once_is_refused() {
        let field = |r: Result<String, ToolError>| r.unwrap_err().field;
        assert_eq!(
            field(pattern_of(Some(NOW - 1), None, None, NOW)).as_deref(),
            Some("when")
        );
        assert_eq!(
            field(pattern_of(None, Some(999), None, NOW)).as_deref(),
            Some("when")
        );
        assert_eq!(
            field(pattern_of(None, None, Some("  "), NOW)).as_deref(),
            Some("when")
        );
        assert_eq!(
            field(pattern_of(Some(NOW + 1_000_000), Some(1000), None, NOW)).as_deref(),
            Some("when")
        );
        assert_eq!(
            field(pattern_of(None, None, None, NOW)).as_deref(),
            Some("when")
        );
    }

    #[test]
    fn repeating_schedules_need_2_14() {
        let e = check_level(Some(LEVEL_2_12), LEVEL_2_14, "2.12.15", "when").unwrap_err();
        assert_eq!(e.kind, ToolErrorKind::Conflict);
        assert_eq!(e.field.as_deref(), Some("when"));
        assert!(check_level(Some(LEVEL_2_12), LEVEL_2_12, "2.12.15", "when").is_ok());
    }

    #[test]
    fn refusals_name_their_field() {
        let e = |code| PubError {
            err_code: code,
            description: "x".into(),
        };
        assert_eq!(refused("P", e(10190)).field.as_deref(), Some("target"));
        assert_eq!(refused("P", e(10223)).field.as_deref(), Some("timeZone"));
        assert_eq!(refused("P", e(10203)).field.as_deref(), Some("source"));
        assert_eq!(refused("P", e(10060)).field.as_deref(), Some("subject"));
        assert_eq!(refused("P", e(10188)).kind, ToolErrorKind::Remote);
    }
}
