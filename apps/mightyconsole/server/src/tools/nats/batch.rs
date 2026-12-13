//! `nats.js.publishBatch`: an atomic batch publish (DOC-21 §6.8.5, Open question 161). async-nats
//! has no sender for it, so the headers `Nats-Batch-Id`, `-Sequence` and `-Commit` are set here and
//! the whole batch goes out from this server in one burst, well inside the 10 s window the server
//! gives a batch to commit. Messages 1 to n-1 are plain publishes (the server stores nothing before
//! the commit); the last one is a request whose reply is the answer.

use std::collections::HashMap;
use std::time::Instant;

use async_nats::HeaderMap;
use async_nats::header::{
    NATS_BATCH_COMMIT, NATS_BATCH_COMMIT_FINAL, NATS_BATCH_ID, NATS_BATCH_SEQUENCE,
};
use async_nats::jetstream::stream;
use message_codecs::message::HeaderInput;
use message_codecs::{ComposePayload, subject_matches};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::client::{LEVEL_2_12, NatsClient, header_map, publish_subject, remote};
use super::jetstream::list_streams;
use super::{TOOL, encode, handle};
use crate::core::{Hub, RemoteError, ToolError, ToolErrorKind, ToolResult};

/// Messages in one batch (the server refuses more: 10199).
pub const MAX_BATCH: usize = 1000;

/// One message of a batch.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsBatchMessage {
    pub subject: String,
    /// `Nats-Msg-Id` and `Nats-Expected-*` are plain headers; `Nats-Batch-*` are set here.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub headers: Option<Vec<HeaderInput>>,
    pub payload: ComposePayload,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsJsPublishBatchInput {
    pub conn_id: String,
    /// 1 to 1,000 messages, all on subjects of one stream that allows atomic publish.
    pub messages: Vec<NatsBatchMessage>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NatsJsPublishBatchOutput {
    pub stream: String,
    /// The id this server gave the batch.
    pub batch_id: String,
    /// Messages stored.
    pub count: u64,
    pub first_sequence: u64,
    pub last_sequence: u64,
    /// From the first message sent to the commit's answer.
    pub elapsed_ms: f64,
}

/// What the commit answers: the PubAck with `batch` and `count`, or the refusal of the whole batch.
#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    stream: String,
    #[serde(default)]
    seq: u64,
    #[serde(default)]
    count: u64,
    error: Option<AnswerError>,
}

#[derive(Deserialize)]
struct AnswerError {
    #[serde(default)]
    err_code: u32,
    #[serde(default)]
    description: String,
}

fn at(i: usize, field: &str) -> String {
    format!("messages.{i}.{field}")
}

/// The refusals that need no server: count, subjects, the headers a batch may not carry, an id used
/// twice. The field is `messages.<index>.<subject|headers|payload>`.
pub fn check_messages(messages: &[NatsBatchMessage]) -> Result<(), ToolError> {
    if messages.is_empty() || messages.len() > MAX_BATCH {
        return Err(ToolError::invalid(
            TOOL,
            "messages",
            format!(
                "a batch has 1 to {MAX_BATCH} messages, not {}",
                messages.len()
            ),
        ));
    }
    let mut ids: HashMap<String, usize> = HashMap::new();
    for (i, m) in messages.iter().enumerate() {
        publish_subject(&at(i, "subject"), &m.subject)?;
        for h in m.headers.as_deref().unwrap_or_default() {
            let name = h.key.trim().to_ascii_lowercase();
            let refusal = if name.starts_with("nats-batch-") {
                Some(format!(
                    "{} is set by Mightyconsole for the batch",
                    h.key.trim()
                ))
            } else if name == "nats-expected-last-msg-id" {
                Some("NATS refuses Nats-Expected-Last-Msg-Id in a batch (10177)".to_owned())
            } else {
                None
            };
            if let Some(why) = refusal {
                return Err(ToolError::invalid(TOOL, &at(i, "headers"), why));
            }
            if name == "nats-msg-id"
                && let Some(first) = ids.insert(h.value.trim().to_owned(), i)
            {
                return Err(ToolError::invalid(
                    TOOL,
                    &at(i, "headers"),
                    format!(
                        "Nats-Msg-Id {} is also on message {}: the server refuses a batch that uses an id twice",
                        h.value.trim(),
                        first + 1
                    ),
                ));
            }
        }
    }
    Ok(())
}

/// The stream that takes every subject, when it allows atomic publish. A stream with no subjects of
/// its own (a mirror) never matches.
pub fn stream_of<'a>(
    streams: &'a [stream::Info],
    messages: &[NatsBatchMessage],
) -> Result<&'a stream::Info, ToolError> {
    let mut found: Option<&stream::Info> = None;
    for (i, m) in messages.iter().enumerate() {
        let subject = m.subject.trim();
        let Some(s) = streams.iter().find(|s| {
            s.config
                .subjects
                .iter()
                .any(|p| subject_matches(p, subject))
        }) else {
            return Err(ToolError::invalid(
                TOOL,
                &at(i, "subject"),
                format!("no stream takes {subject}"),
            ));
        };
        match found {
            Some(f) if f.config.name != s.config.name => {
                return Err(ToolError::invalid(
                    TOOL,
                    &at(i, "subject"),
                    format!(
                        "{subject} belongs to {}, not {}: a batch is one stream's",
                        s.config.name, f.config.name
                    ),
                ));
            }
            _ => found = Some(s),
        }
    }
    let s = found.ok_or_else(|| ToolError::invalid(TOOL, "messages", "a batch has messages"))?;
    if !s.config.allow_atomic_publish {
        let mut e = ToolError::new(
            ToolErrorKind::Conflict,
            TOOL,
            format!(
                "{} does not allow atomic batch publish: turn it on in the stream's settings",
                s.config.name
            ),
        );
        e.field = Some("allowAtomic".into());
        return Err(e);
    }
    Ok(s)
}

/// The commit's answer in words: `Remote` with the server's code, the server's reason as it said it.
fn refused(stream: &str, e: AnswerError) -> ToolError {
    ToolError::new(
        ToolErrorKind::Remote,
        TOOL,
        format!("Refused by {stream}: nothing was stored. {}", e.description),
    )
    .with_remote(RemoteError {
        code: e.err_code.to_string(),
        name: None,
        detail: Some(e.description),
    })
}

async fn send(
    c: &NatsClient,
    stream: &str,
    batch: Vec<(String, HeaderMap, bytes::Bytes)>,
    id: &str,
) -> Result<NatsJsPublishBatchOutput, ToolError> {
    let n = batch.len();
    let start = Instant::now();
    for (i, (subject, mut headers, payload)) in batch.into_iter().enumerate() {
        headers.insert(NATS_BATCH_ID, id);
        headers.insert(NATS_BATCH_SEQUENCE, (i + 1).to_string());
        if i + 1 < n {
            c.client
                .publish_with_headers(subject, headers, payload)
                .await
                .map_err(|e| remote("publish", e))?;
            continue;
        }
        headers.insert(NATS_BATCH_COMMIT, NATS_BATCH_COMMIT_FINAL);
        let reply = tokio::time::timeout(
            c.request_timeout,
            c.client.request_with_headers(subject, headers, payload),
        )
        .await;
        let timed_out = |detail: String| {
            ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!(
                    "No answer within {} ms: the batch may have been stored",
                    c.request_timeout.as_millis()
                ),
            )
            .with_remote(RemoteError {
                code: "timeout".into(),
                name: None,
                detail: Some(detail),
            })
        };
        let m = match reply {
            Err(e) => return Err(timed_out(e.to_string())),
            Ok(Err(e))
                if matches!(e.kind(), async_nats::client::RequestErrorKind::NoResponders) =>
            {
                return Err(ToolError::new(
                    ToolErrorKind::Remote,
                    TOOL,
                    "No stream takes this subject",
                )
                .with_remote(RemoteError {
                    code: "no_responders".into(),
                    name: None,
                    detail: Some(e.to_string()),
                }));
            }
            Ok(Err(e)) if matches!(e.kind(), async_nats::client::RequestErrorKind::TimedOut) => {
                return Err(timed_out(e.to_string()));
            }
            Ok(Err(e)) => return Err(remote("publish", e)),
            Ok(Ok(m)) => m,
        };
        let a: Answer =
            serde_json::from_slice(&m.payload).map_err(|e| remote("batch answer", e))?;
        if let Some(e) = a.error {
            return Err(refused(stream, e));
        }
        return Ok(NatsJsPublishBatchOutput {
            stream: a.stream,
            batch_id: id.to_owned(),
            count: a.count,
            first_sequence: (a.seq + 1).saturating_sub(a.count),
            last_sequence: a.seq,
            elapsed_ms: start.elapsed().as_secs_f64() * 1000.0,
        });
    }
    Err(ToolError::invalid(TOOL, "messages", "a batch has messages"))
}

/// Checks, encodes, then sends the batch (see the module's doc).
pub(super) async fn publish_batch(
    hub: &Hub,
    ctx: &ambidex::Ctx,
    input: NatsJsPublishBatchInput,
) -> ToolResult<NatsJsPublishBatchOutput> {
    let session = ctx.session().id.clone();
    let h = handle(hub, ctx, &input.conn_id)?;
    check_messages(&input.messages)?;
    h.value.need_level(LEVEL_2_12, "allowAtomic").await?;
    let streams = list_streams(&h.value, None).await?;
    let stream = stream_of(&streams, &input.messages)?.config.name.clone();
    // Everything is encoded before the first message goes out: a codec that is slow must not eat
    // into the commit window.
    let mut batch = Vec::with_capacity(input.messages.len());
    for (i, m) in input.messages.iter().enumerate() {
        let subject = m.subject.trim().to_owned();
        let headers = header_map(m.headers.as_deref().unwrap_or_default())
            .map_err(|mut e| {
                e.field = Some(at(i, "headers"));
                e
            })?
            .unwrap_or_default();
        let encoded = encode(hub, &session, &input.conn_id, &subject, &m.payload)
            .await
            .map_err(|mut e| {
                e.field = Some(at(i, "payload"));
                e
            })?;
        batch.push((subject, headers, bytes::Bytes::from(encoded.bytes)));
    }
    let id = format!(
        "mc-{}",
        h.value
            .client
            .new_inbox()
            .rsplit('.')
            .next()
            .unwrap_or("batch")
    );
    tokio::select! {
        biased;
        () = h.token.cancelled() => Err(ToolError::connection_gone(TOOL).into()),
        out = send(&h.value, &stream, batch, &id) => out.map_err(Into::into),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn msg(subject: &str, headers: &[(&str, &str)]) -> NatsBatchMessage {
        serde_json::from_value(json!({
            "subject": subject,
            "headers": headers.iter().map(|(k, v)| json!({"key": k, "value": v})).collect::<Vec<_>>(),
            "payload": { "codec": "utf8", "text": "x" },
        }))
        .unwrap()
    }

    fn field(r: Result<(), ToolError>) -> String {
        r.unwrap_err().field.unwrap_or_default()
    }

    #[test]
    fn the_size_of_a_batch() {
        assert_eq!(field(check_messages(&[])), "messages");
        let many = vec![msg("a.b", &[]); MAX_BATCH + 1];
        assert_eq!(field(check_messages(&many)), "messages");
        assert!(check_messages(&many[..MAX_BATCH]).is_ok());
    }

    #[test]
    fn headers_a_batch_refuses() {
        let ok = msg(
            "a.b",
            &[("Nats-Msg-Id", "1"), ("Nats-Expected-Last-Sequence", "3")],
        );
        assert!(check_messages(&[ok]).is_ok());
        let bad = [msg("a.b", &[]), msg("a.b", &[("nats-batch-id", "x")])];
        assert_eq!(field(check_messages(&bad)), "messages.1.headers");
        let bad = [msg("a.b", &[("Nats-Expected-Last-Msg-Id", "x")])];
        assert_eq!(field(check_messages(&bad)), "messages.0.headers");
    }

    #[test]
    fn an_id_used_twice_is_refused_at_the_second() {
        let twice = [
            msg("a.b", &[("Nats-Msg-Id", "1")]),
            msg("a.c", &[]),
            msg("a.b", &[("Nats-Msg-Id", "1")]),
        ];
        let e = check_messages(&twice).unwrap_err();
        assert_eq!(e.field.as_deref(), Some("messages.2.headers"));
        assert!(e.message.contains("message 1"));
    }

    #[test]
    fn a_subject_is_a_whole_subject() {
        assert_eq!(
            field(check_messages(&[msg("a.>", &[])])),
            "messages.0.subject"
        );
    }

    fn info(name: &str, subjects: &[&str], atomic: bool) -> stream::Info {
        serde_json::from_value(json!({
            "config": { "name": name, "subjects": subjects, "allow_atomic": atomic, "discard": "old", "retention": "limits", "storage": "file",
                        "max_consumers": -1, "max_msgs": -1, "max_bytes": -1, "max_age": 0, "max_msgs_per_subject": -1, "max_msg_size": -1,
                        "num_replicas": 1, "duplicate_window": 0 },
            "created": "2026-12-12T00:00:00Z",
            "state": { "messages": 0, "bytes": 0, "first_seq": 0, "first_ts": "0001-01-01T00:00:00Z",
                       "last_seq": 0, "last_ts": "0001-01-01T00:00:00Z", "consumer_count": 0 },
            "cluster": null,
        }))
        .unwrap()
    }

    #[test]
    fn one_stream_that_allows_atomic() {
        let streams = [
            info("ORDERS", &["orders.>"], true),
            info("LOGS", &["logs.>"], true),
            info("PLAIN", &["plain.>"], false),
        ];
        let s = stream_of(&streams, &[msg("orders.a", &[]), msg("orders.b.c", &[])]).unwrap();
        assert_eq!(s.config.name, "ORDERS");
        let e = stream_of(&streams, &[msg("orders.a", &[]), msg("logs.x", &[])]).unwrap_err();
        assert_eq!(e.field.as_deref(), Some("messages.1.subject"));
        let e = stream_of(&streams, &[msg("nobody.x", &[])]).unwrap_err();
        assert_eq!(e.field.as_deref(), Some("messages.0.subject"));
        let e = stream_of(&streams, &[msg("plain.x", &[])]).unwrap_err();
        assert_eq!(e.kind, ToolErrorKind::Conflict);
        assert_eq!(e.field.as_deref(), Some("allowAtomic"));
    }
}
