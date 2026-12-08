//! Writing one record (Mightyconsole spec §7.3 "Produce", §7.5 `kafka.produce`): the Composer's
//! Send. acks=all, idempotence off; a null value is a tombstone.
//!
//! The partition is the one asked for, or the one the Java client picks: murmur2 of the encoded
//! key, so a key lands where the cluster's other producers put it; a record without a key goes
//! to a random partition. Only an answer that says nothing was written (the leader moved, or
//! was not yet known) is sent again: with idempotence off, a retry after a lost answer could
//! write the record twice.

use bytes::{Bytes, BytesMut};
use kafka_protocol::ResponseError;
use kafka_protocol::messages::ProduceRequest;
use kafka_protocol::messages::produce_request::{PartitionProduceData, TopicProduceData};
use kafka_protocol::protocol::StrBytes;
use kafka_protocol::records::{
    Compression, Record, RecordBatchEncoder, RecordEncodeOptions, TimestampType,
};
use message_codecs::message::HeaderInput;
use message_codecs::{ComposePayload, Header};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::TOOL;
use super::admin::{one_topic, topic_name};
use super::client::{Cluster, check};
use crate::core::{ToolError, ToolErrorKind};

/// Sends of one record after such an answer, each to the leader looked up again.
const RETRIES: u32 = 5;
/// The first pause before sending again, doubled each time (about 3 s in all): a new topic's
/// leader takes a moment to be elected (the Java client waits `retry.backoff.ms`, 100 ms).
const RETRY_PAUSE: std::time::Duration = std::time::Duration::from_millis(100);

#[derive(Debug, Clone, Copy, Default, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "lowercase")]
pub enum KafkaCompression {
    #[default]
    None,
    Gzip,
    Snappy,
    Lz4,
    Zstd,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaProduceInput {
    pub conn_id: String,
    pub topic: String,
    /// The partition; the key's (murmur2, as the Java client), or a random one, when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub partition: Option<i32>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub key: Option<ComposePayload>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub headers: Option<Vec<HeaderInput>>,
    /// `null` writes a tombstone.
    pub value: Option<ComposePayload>,
    /// The record's CreateTime in microseconds since the epoch; now when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub timestamp_us: Option<i64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub compression: Option<KafkaCompression>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaProduceOutput {
    pub partition: i32,
    /// Decimal, as every offset on the wire.
    pub offset: String,
    /// The record's time: the broker's LogAppendTime when the topic uses it, else CreateTime.
    pub timestamp_us: i64,
    /// Value bytes sent (0 for a tombstone).
    pub size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub schema_ref: Option<String>,
}

/// One encoded record, ready to send.
pub struct Draft {
    pub partition: Option<i32>,
    pub key: Option<Vec<u8>>,
    pub value: Option<Vec<u8>>,
    pub headers: Vec<Header>,
    pub timestamp_ms: i64,
    pub compression: KafkaCompression,
}

/// The CreateTime to send, in milliseconds.
pub fn timestamp_ms(timestamp_us: Option<i64>) -> Result<i64, ToolError> {
    match timestamp_us {
        None => Ok(std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))),
        Some(us) if us >= 0 => Ok(us / 1000),
        Some(us) => Err(ToolError::invalid(
            TOOL,
            "timestampUs",
            format!("{us} is before 1970"),
        )),
    }
}

/// Kafka allows a header name twice, but the record's headers are a map: refuse rather than
/// drop one silently.
pub fn headers(inputs: &[HeaderInput]) -> Result<Vec<Header>, ToolError> {
    let mut out: Vec<Header> = Vec::with_capacity(inputs.len());
    for input in inputs {
        let header = input
            .to_header()
            .map_err(|e| crate::core::messaging::tool_error(TOOL, e))?;
        if header.name.trim().is_empty() {
            return Err(ToolError::invalid(TOOL, "headers", "a header needs a name"));
        }
        if out.iter().any(|h| h.name == header.name) {
            return Err(ToolError::invalid(
                TOOL,
                "headers",
                format!("header {:?} is given twice; send it once", header.name),
            ));
        }
        out.push(header);
    }
    Ok(out)
}

/// Writes the record to its partition's leader with acks=all; the partition and offset it got.
pub async fn send(
    cluster: &Cluster,
    topic: &str,
    draft: Draft,
) -> Result<(i32, i64, i64), ToolError> {
    let mut meta = one_topic(cluster, topic).await?;
    let count = i32::try_from(meta.partitions.len()).unwrap_or(i32::MAX);
    if count == 0 {
        return Err(ToolError::not_found(
            TOOL,
            "topic",
            format!("{topic} has no partitions yet"),
        ));
    }
    let partition = match (draft.partition, &draft.key) {
        (Some(p), _) if (0..count).contains(&p) => p,
        (Some(p), _) => {
            return Err(ToolError::invalid(
                TOOL,
                "partition",
                format!("{topic} has partitions 0 to {}; there is no {p}", count - 1),
            ));
        }
        (None, Some(key)) => partition_for_key(key, count),
        (None, None) => random_partition(count),
    };
    let batch = encode(&draft, partition)?;
    let mut attempt = 0;
    loop {
        let leader = meta
            .partitions
            .iter()
            .find(|p| p.partition_index == partition)
            .map_or(-1, |p| p.leader_id.0);
        let error = if leader < 0 {
            ResponseError::LeaderNotAvailable
        } else {
            let request = ProduceRequest::default()
                .with_acks(-1)
                .with_timeout_ms(i32::try_from(cluster.timeout().as_millis()).unwrap_or(i32::MAX))
                .with_topic_data(vec![
                    TopicProduceData::default()
                        .with_name(topic_name(topic))
                        // Only the field of the version spoken is sent: the name up to v12, the id from v13.
                        .with_topic_id(meta.topic_id)
                        .with_partition_data(vec![
                            PartitionProduceData::default()
                                .with_index(partition)
                                .with_records(Some(batch.clone())),
                        ]),
                ]);
            let response = cluster.at(leader, &request).await.map_err(|mut e| {
                e.message = format!(
                    "{}; the record may or may not have been written: read the partition before sending it again",
                    e.message
                );
                e.retryable = false;
                e
            })?;
            let p = response
                .responses
                .into_iter()
                .next()
                .and_then(|t| t.partition_responses.into_iter().next())
                .ok_or_else(|| {
                    ToolError::new(
                        ToolErrorKind::Remote,
                        TOOL,
                        "the broker answered without the partition",
                    )
                })?;
            match ResponseError::try_from_code(p.error_code) {
                None => {
                    let time = if p.log_append_time_ms >= 0 {
                        p.log_append_time_ms
                    } else {
                        draft.timestamp_ms
                    };
                    return Ok((partition, p.base_offset, time.saturating_mul(1000)));
                }
                // The leader moved or is not known yet: nothing was written.
                Some(
                    e @ (ResponseError::NotLeaderOrFollower
                    | ResponseError::LeaderNotAvailable
                    | ResponseError::UnknownTopicOrPartition),
                ) => e,
                Some(_) => {
                    let detail = p
                        .record_errors
                        .first()
                        .and_then(|r| r.batch_index_error_message.as_ref())
                        .or(p.error_message.as_ref())
                        .map(StrBytes::to_string);
                    let what = format!("{topic} partition {partition}");
                    let mut error =
                        check(p.error_code, &what, detail.as_deref()).expect_err("an error code");
                    // What the person can change in the form.
                    error.field = match ResponseError::try_from_code(p.error_code) {
                        Some(
                            ResponseError::MessageTooLarge
                            | ResponseError::RecordListTooLarge
                            | ResponseError::CorruptMessage,
                        ) => Some("value".into()),
                        Some(ResponseError::InvalidTimestamp) => Some("timestampUs".into()),
                        Some(ResponseError::UnsupportedCompressionType) => {
                            Some("compression".into())
                        }
                        _ => None,
                    };
                    if error.field.is_some() {
                        error.kind = ToolErrorKind::Invalid;
                    }
                    return Err(error);
                }
            }
        };
        attempt += 1;
        if attempt > RETRIES {
            let what = format!("{topic} partition {partition}");
            return Err(check(error.code(), &what, None).expect_err("an error code"));
        }
        tokio::time::sleep(RETRY_PAUSE * 2u32.pow(attempt - 1)).await;
        meta = one_topic(cluster, topic).await?;
    }
}

fn encode(draft: &Draft, partition: i32) -> Result<Bytes, ToolError> {
    let headers = draft
        .headers
        .iter()
        .map(|h| {
            (
                StrBytes::from_string(h.name.clone()),
                Some(Bytes::from(h.value.clone())),
            )
        })
        .collect();
    let record = Record {
        transactional: false,
        control: false,
        delete_horizon: false,
        partition_leader_epoch: -1,
        producer_id: -1,
        producer_epoch: -1,
        timestamp_type: TimestampType::Creation,
        offset: 0,
        sequence: -1,
        timestamp: draft.timestamp_ms,
        key: draft.key.clone().map(Bytes::from),
        value: draft.value.clone().map(Bytes::from),
        headers,
    };
    let compression = match draft.compression {
        KafkaCompression::None => Compression::None,
        KafkaCompression::Gzip => Compression::Gzip,
        KafkaCompression::Snappy => Compression::Snappy,
        KafkaCompression::Lz4 => Compression::Lz4,
        KafkaCompression::Zstd => Compression::Zstd,
    };
    let mut buf = BytesMut::new();
    RecordBatchEncoder::encode(
        &mut buf,
        [&record],
        &RecordEncodeOptions {
            version: 2,
            compression,
        },
    )
    .map_err(|e| ToolError::invalid(TOOL, "compression", format!("partition {partition}: {e}")))?;
    Ok(buf.freeze())
}

/// The Java client's partition for a key (`BuiltInPartitioner.partitionForKey`).
fn partition_for_key(key: &[u8], count: i32) -> i32 {
    (murmur2(key) & 0x7fff_ffff) % count
}

fn random_partition(count: i32) -> i32 {
    let mut bytes = [0u8; 4];
    getrandom::fill(&mut bytes).expect("OS randomness");
    i32::try_from(u32::from_le_bytes(bytes) % count.unsigned_abs()).unwrap_or(0)
}

/// Kafka's murmur2 (`org.apache.kafka.common.utils.Utils.murmur2`): words are little-endian.
fn murmur2(data: &[u8]) -> i32 {
    const SEED: u32 = 0x9747_b28c;
    const M: u32 = 0x5bd1_e995;
    const R: u32 = 24;
    let mut h = SEED ^ data.len() as u32;
    let (words, rest) = data.as_chunks::<4>();
    for word in words {
        let mut k = u32::from_le_bytes(*word);
        k = k.wrapping_mul(M);
        k ^= k >> R;
        k = k.wrapping_mul(M);
        h = h.wrapping_mul(M);
        h ^= k;
    }
    if rest.len() == 3 {
        h ^= u32::from(rest[2]) << 16;
    }
    if rest.len() >= 2 {
        h ^= u32::from(rest[1]) << 8;
    }
    if !rest.is_empty() {
        h ^= u32::from(rest[0]);
        h = h.wrapping_mul(M);
    }
    h ^= h >> 13;
    h = h.wrapping_mul(M);
    h ^= h >> 15;
    h as i32
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn murmur2_matches_the_java_client() {
        // Kafka's UtilsTest.testMurmur2.
        for (data, hash) in [
            (&b"21"[..], -973_932_308),
            (b"foobar", -790_332_482),
            (b"a-little-bit-long-string", -985_981_536),
            (b"a-little-bit-longer-string", -1_486_304_829),
            (
                b"lkjh234lh9fiuh90y23oiuhsafujhadof229phr9h19h89h8",
                -58_897_971,
            ),
            (b"abc", 479_470_107),
        ] {
            assert_eq!(murmur2(data), hash, "{}", String::from_utf8_lossy(data));
        }
        assert!((0..1000).all(|_| (0..3).contains(&random_partition(3))));
        assert_eq!(
            partition_for_key(b"foobar", 7),
            (-790_332_482 & 0x7fff_ffff) % 7
        );
    }

    #[test]
    fn a_header_given_twice_is_refused() {
        let h = |key: &str| HeaderInput {
            key: key.into(),
            value: "v".into(),
            encoding: None,
        };
        assert_eq!(headers(&[h("a"), h("b")]).unwrap().len(), 2);
        let e = headers(&[h("a"), h("a")]).unwrap_err();
        assert_eq!(e.field.as_deref(), Some("headers"), "{e:?}");
    }
}
