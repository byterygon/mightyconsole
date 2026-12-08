//! Record batches from a Fetch (Mightyconsole spec §7.5, `kafka.consume`): each batch framed by
//! its own header, decompressed with a size limit, and read as the Java consumer reads it.
//!
//! - **Framing.** A Fetch answer may end in the middle of a batch (the broker cuts at
//!   `max_bytes`): that part is left for the next Fetch, which starts at the same offset.
//! - **Decompression.** `kafka-protocol` decompresses without a limit, so the four codecs are ours,
//!   each stopped at [`MAX_BATCH_BYTES`]: a batch that grows past it is refused, not read.
//! - **Old formats.** Message sets v0 and v1 (before Kafka 0.11; Kafka 4 writes and keeps none)
//!   are refused with the offsets they cover.
//! - **What is left out.** Control records (transaction markers), records before the offset asked
//!   for (a batch starts where it starts), and, under `read_committed`, the records of aborted
//!   transactions: a producer's records are dropped from its aborted transaction's first offset to
//!   its ABORT marker.

use std::collections::HashSet;
use std::io::Read;

use bytes::{Buf, Bytes};
use kafka_protocol::messages::fetch_response::AbortedTransaction;
use kafka_protocol::records::{Compression, Record, RecordBatchDecoder, TimestampType};
use message_codecs::{Header, Message, Operation, TimestampKind};

/// The most a record batch may decompress to.
pub const MAX_BATCH_BYTES: usize = 64 << 20;
/// The xerial snappy stream header Java producers write.
const XERIAL: &[u8] = b"\x82SNAPPY\x00";
/// Header bytes before the batch length: baseOffset (8) and batchLength (4).
const LOG_OVERHEAD: usize = 12;

fn capped(reader: impl Read, what: &str) -> anyhow::Result<Bytes> {
    let mut out = Vec::new();
    reader
        .take(MAX_BATCH_BYTES as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|e| anyhow::anyhow!("cannot decompress the {what} batch: {e}"))?;
    if out.len() > MAX_BATCH_BYTES {
        anyhow::bail!(
            "a {what} batch decompresses to more than {} MiB",
            MAX_BATCH_BYTES >> 20
        );
    }
    Ok(Bytes::from(out))
}

fn snappy_block(block: &[u8], out: &mut Vec<u8>) -> anyhow::Result<()> {
    let len = snap::raw::decompress_len(block)?;
    if out.len() + len > MAX_BATCH_BYTES {
        anyhow::bail!(
            "a snappy batch decompresses to more than {} MiB",
            MAX_BATCH_BYTES >> 20
        );
    }
    let start = out.len();
    out.resize(start + len, 0);
    snap::raw::Decoder::new().decompress(block, &mut out[start..])?;
    Ok(())
}

/// Snappy as Kafka writes it: xerial blocks (a 16-byte header, then length-prefixed raw blocks),
/// or one raw block, as the Java client falls back to.
fn snappy(data: &[u8]) -> anyhow::Result<Bytes> {
    let mut out = Vec::new();
    if data.starts_with(XERIAL) {
        let mut rest = data.get(16..).unwrap_or_default();
        while !rest.is_empty() {
            anyhow::ensure!(rest.len() >= 4, "a snappy block is cut short");
            let len = u32::from_be_bytes([rest[0], rest[1], rest[2], rest[3]]) as usize;
            let block = rest
                .get(4..4 + len)
                .ok_or_else(|| anyhow::anyhow!("a snappy block is cut short"))?;
            snappy_block(block, &mut out)?;
            rest = &rest[4 + len..];
        }
    } else {
        snappy_block(data, &mut out)?;
    }
    Ok(Bytes::from(out))
}

/// The decompressor given to `kafka-protocol`: every codec stopped at [`MAX_BATCH_BYTES`].
pub fn decompress(data: &mut Bytes, compression: Compression) -> anyhow::Result<Bytes> {
    let data = data.copy_to_bytes(data.remaining());
    match compression {
        Compression::None => Ok(data),
        Compression::Gzip => capped(flate2::read::GzDecoder::new(&data[..]), "gzip"),
        Compression::Snappy => snappy(&data),
        Compression::Lz4 => capped(lz4::Decoder::new(&data[..])?, "lz4"),
        Compression::Zstd => capped(zstd::stream::read::Decoder::new(&data[..])?, "zstd"),
    }
}

/// A whole batch, framed but not yet decompressed: [`Batch::records`] reads it, so a caller
/// decompresses only the batches it has room for.
pub struct Batch {
    pub base_offset: i64,
    /// The offset after the batch's last one: where the next Fetch starts.
    pub next_offset: i64,
    magic: i8,
    raw: Bytes,
}

impl Batch {
    /// Its records, or why they cannot be read.
    pub fn records(self) -> Result<Vec<Record>, String> {
        let base_offset = self.base_offset;
        if self.magic != 2 {
            return Err(format!(
                "offset {base_offset} is in the message format v{} (before Kafka 0.11), which Mightyconsole does not read",
                self.magic
            ));
        }
        let mut raw = self.raw;
        RecordBatchDecoder::decode_with_custom_compression(&mut raw, Some(decompress))
            .map(|set| set.records)
            .map_err(|e| format!("offsets from {base_offset}: {e}"))
    }
}

fn be_i32(b: &[u8], at: usize) -> i32 {
    i32::from_be_bytes([b[at], b[at + 1], b[at + 2], b[at + 3]])
}

fn be_i64(b: &[u8], at: usize) -> i64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&b[at..at + 8]);
    i64::from_be_bytes(a)
}

/// The whole batches in a partition's `records`, by their headers only; a batch cut at the end
/// is left out.
pub fn batches(mut data: Bytes) -> Vec<Batch> {
    let mut out = Vec::new();
    // baseOffset, batchLength, partitionLeaderEpoch, magic: enough to frame any format.
    while data.len() >= LOG_OVERHEAD + 5 {
        let base_offset = be_i64(&data, 0);
        let Ok(length) = usize::try_from(be_i32(&data, 8)) else {
            break;
        };
        let size = LOG_OVERHEAD + length;
        if data.len() < size {
            break;
        }
        let raw = data.split_to(size);
        let magic = raw[16] as i8;
        let next_offset = if magic == 2 && raw.len() >= 27 {
            // lastOffsetDelta after magic (1), crc (4) and attributes (2).
            base_offset + i64::from(be_i32(&raw, 23)) + 1
        } else {
            // A v0/v1 set's base offset is its last record's (one wrapper per set).
            base_offset + 1
        };
        out.push(Batch {
            base_offset,
            next_offset,
            magic,
            raw,
        });
    }
    out
}

/// What `read_committed` leaves out: the producers inside an aborted transaction.
#[derive(Default)]
pub struct Aborted {
    /// `(first offset, producer id)`, by first offset.
    pending: Vec<(i64, i64)>,
    active: HashSet<i64>,
}

/// A control record's type: 0 is ABORT, 1 is COMMIT (its key: version, then type).
fn is_abort(record: &Record) -> bool {
    record
        .key
        .as_ref()
        .is_some_and(|k| k.len() >= 4 && i16::from_be_bytes([k[2], k[3]]) == 0)
}

impl Aborted {
    pub fn new(list: Option<&[AbortedTransaction]>) -> Self {
        let mut pending: Vec<(i64, i64)> = list
            .unwrap_or_default()
            .iter()
            .map(|a| (a.first_offset, a.producer_id.0))
            .collect();
        pending.sort_unstable();
        Self {
            pending,
            active: HashSet::new(),
        }
    }

    /// Whether `record` is shown: not a control record, not in an aborted transaction.
    pub fn keep(&mut self, record: &Record) -> bool {
        while let Some(&(first, producer)) = self.pending.first() {
            if first > record.offset {
                break;
            }
            self.active.insert(producer);
            self.pending.remove(0);
        }
        if record.control {
            if is_abort(record) {
                self.active.remove(&record.producer_id);
            }
            return false;
        }
        !(record.transactional && self.active.contains(&record.producer_id))
    }
}

/// A record as the messaging core models it (spec §5.1).
pub fn message(topic: &str, partition: i32, record: Record) -> Message {
    let kind = match record.timestamp_type {
        TimestampType::Creation => TimestampKind::Create,
        TimestampType::LogAppend => TimestampKind::LogAppend,
    };
    let tombstone = record.value.is_none();
    let mut out = Message::new(
        topic,
        record.value.map(|v| v.to_vec()).unwrap_or_default(),
        record.timestamp.saturating_mul(1000),
        kind,
    );
    out.partition = Some(partition);
    out.offset = Some(record.offset);
    out.key = record.key.map(|k| k.to_vec());
    out.tombstone = tombstone;
    // A tombstone deletes its key once the topic is compacted (spec OQ 38 e).
    out.operation = tombstone.then_some(Operation::Delete);
    out.headers = Some(
        record
            .headers
            .into_iter()
            .map(|(name, value)| {
                Header::new(
                    name.to_string(),
                    value.map(|v| v.to_vec()).unwrap_or_default(),
                )
            })
            .collect(),
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::BytesMut;
    use kafka_protocol::messages::ProducerId;
    use kafka_protocol::protocol::StrBytes;
    use kafka_protocol::records::{RecordBatchEncoder, RecordEncodeOptions};

    fn record(offset: i64, value: &str) -> Record {
        Record {
            transactional: false,
            control: false,
            delete_horizon: false,
            partition_leader_epoch: 0,
            producer_id: -1,
            producer_epoch: -1,
            timestamp_type: TimestampType::Creation,
            offset,
            // The encoder batches records whose offset minus sequence is the same.
            sequence: offset as i32,
            timestamp: 1_700_000_000_000,
            key: Some(Bytes::from_static(b"k")),
            value: Some(Bytes::from(value.to_owned())),
            headers: Default::default(),
        }
    }

    fn encode(records: &[Record], compression: Compression) -> Bytes {
        let mut buf = BytesMut::new();
        RecordBatchEncoder::encode(
            &mut buf,
            records,
            &RecordEncodeOptions {
                version: 2,
                compression,
            },
        )
        .unwrap();
        buf.freeze()
    }

    #[test]
    fn every_codec_decodes_and_a_cut_batch_waits_for_the_next_fetch() {
        for compression in [
            Compression::None,
            Compression::Gzip,
            Compression::Snappy,
            Compression::Lz4,
            Compression::Zstd,
        ] {
            let mut data = BytesMut::new();
            data.extend_from_slice(&encode(&[record(10, "a"), record(11, "b")], compression));
            data.extend_from_slice(&encode(&[record(12, "c")], compression));
            let whole = data.clone().freeze();
            let found = batches(whole.clone());
            assert_eq!(found.len(), 2, "{compression:?}");
            assert_eq!((found[0].base_offset, found[0].next_offset), (10, 12));
            let values: Vec<_> = found
                .into_iter()
                .flat_map(|b| b.records().unwrap())
                .map(|r| r.value.unwrap())
                .collect();
            assert_eq!(values, ["a", "b", "c"], "{compression:?}");
            // The second batch cut in two: only the first is read.
            let cut = batches(whole.slice(..whole.len() - 3));
            assert_eq!(cut.len(), 1, "{compression:?}");
        }
    }

    #[test]
    fn a_batch_that_decompresses_too_large_is_refused() {
        let big = "x".repeat(MAX_BATCH_BYTES + 1);
        for compression in [
            Compression::Gzip,
            Compression::Snappy,
            Compression::Lz4,
            Compression::Zstd,
        ] {
            let found = batches(encode(&[record(0, &big)], compression));
            let error = found.into_iter().next().unwrap().records().err().unwrap();
            assert!(
                error.contains("more than 64 MiB"),
                "{compression:?}: {error}"
            );
        }
    }

    #[test]
    fn an_old_message_set_is_refused_with_its_offset() {
        // A v1 message: offset 7, size, crc, magic 1, attributes, timestamp, key -1, value "v".
        let mut m = BytesMut::new();
        m.extend_from_slice(&7i64.to_be_bytes());
        let body: Vec<u8> = [
            &[0u8; 4][..],
            &[1, 0],
            &0i64.to_be_bytes(),
            &(-1i32).to_be_bytes(),
            &1i32.to_be_bytes(),
            b"v",
        ]
        .concat();
        m.extend_from_slice(&(body.len() as i32).to_be_bytes());
        m.extend_from_slice(&body);
        let batch = batches(m.freeze()).into_iter().next().unwrap();
        assert_eq!(batch.next_offset, 8);
        assert!(
            batch
                .records()
                .unwrap_err()
                .contains("offset 7 is in the message format v1")
        );
    }

    #[test]
    fn read_committed_drops_aborted_transactions_and_every_marker() {
        let tx = |offset: i64, producer: i64| Record {
            transactional: true,
            producer_id: producer,
            ..record(offset, "t")
        };
        let marker = |offset: i64, producer: i64, kind: i16| Record {
            control: true,
            key: Some(Bytes::from(
                [0i16.to_be_bytes(), kind.to_be_bytes()].concat(),
            )),
            ..tx(offset, producer)
        };
        let aborted = [AbortedTransaction::default()
            .with_producer_id(ProducerId(5))
            .with_first_offset(1)];
        let mut filter = Aborted::new(Some(&aborted));
        let kept: Vec<i64> = [
            record(0, "plain"),
            tx(1, 5),        // aborted
            tx(2, 6),        // another producer's, committed
            marker(3, 5, 0), // ABORT
            marker(4, 6, 1), // COMMIT
            tx(5, 5),        // producer 5's next transaction
        ]
        .iter()
        .filter(|r| filter.keep(r))
        .map(|r| r.offset)
        .collect();
        assert_eq!(kept, [0, 2, 5]);
    }

    #[test]
    fn a_record_becomes_a_message_and_a_null_value_a_tombstone() {
        let mut r = record(3, "v");
        r.headers.insert(StrBytes::from_static_str("h"), None);
        r.value = None;
        let m = message("orders", 2, r);
        assert_eq!(
            (m.partition, m.offset, m.tombstone, m.operation),
            (Some(2), Some(3), true, Some(Operation::Delete))
        );
        assert_eq!(message("orders", 2, record(4, "v")).operation, None);
        assert_eq!(m.timestamp_us, 1_700_000_000_000_000);
        assert_eq!(m.headers.unwrap()[0].value, b"");
    }
}
