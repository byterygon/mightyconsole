//! A RabbitMQ message as the messaging core's (DOC-36 §7), read over AMQP or through the HTTP API.
//! Both ways show the same: headers that are text as text, everything else as JSON text, and what
//! has no column of its own (the other properties, the exchange, redelivered) in `properties`.
//! Over AMQP `properties` also has `hash`, by which a selected message is found again ([`hash`]).
//! [`copy_of`] is what the copy of a moved message carries (DOC-36 §6.7).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use lapin::BasicProperties;
use lapin::message::Delivery;
use lapin::types::{AMQPValue, FieldTable};
use message_codecs::{Header, Message, TimestampKind};
use serde_json::{Map, Value, json};
use sha2::{Digest as _, Sha256};

/// The last moment a browser's date can hold, in seconds. A `timestamp` property past it (some
/// clients write nanoseconds) is no time.
const MAX_SECONDS: u64 = 8_640_000_000_000;

/// The properties without a column, in the HTTP API's order: its name, and ours.
const PROPERTIES: [(&str, &str); 11] = [
    ("content_type", "contentType"),
    ("content_encoding", "contentEncoding"),
    ("delivery_mode", "deliveryMode"),
    ("priority", "priority"),
    ("correlation_id", "correlationId"),
    ("expiration", "expiration"),
    ("message_id", "messageId"),
    ("type", "type"),
    ("user_id", "userId"),
    ("app_id", "appId"),
    ("cluster_id", "clusterId"),
];

/// The headers a queue changes each time it delivers a message.
const COUNTS: [&str; 2] = ["x-delivery-count", "x-acquired-count"];

/// The headers that tell of a dead letter's past, beside `x-first-death-*` and `x-last-death-*`.
const DEATHS: &str = "x-death";

/// RabbitMQ would send a copy to each of the queues they name.
const EXTRA_COPIES: [&str; 2] = ["CC", "BCC"];

/// Added to the copy of a moved message.
pub const MOVED_FROM: &str = "x-mightyconsole-moved-from";
pub const MOVED_AT: &str = "x-mightyconsole-moved-at";

/// By what a selected message is found again: its properties, body, exchange and routing key,
/// without what changes from one delivery to the next. Two messages with the same hash are the same
/// to anyone who reads them.
pub fn hash(delivery: &Delivery) -> String {
    let p = &delivery.properties;
    let mut h = Hasher(Sha256::new());
    h.bytes(delivery.exchange.as_str().as_bytes());
    h.bytes(delivery.routing_key.as_str().as_bytes());
    for text in [
        p.content_type(),
        p.content_encoding(),
        p.correlation_id(),
        p.reply_to(),
        p.expiration(),
        p.message_id(),
        p.kind(),
        p.user_id(),
        p.app_id(),
        p.cluster_id(),
    ] {
        h.some(text.is_some());
        h.bytes(text.as_ref().map_or(&[][..], |t| t.as_str().as_bytes()));
    }
    for number in [
        p.delivery_mode().map(u64::from),
        p.priority().map(u64::from),
        *p.timestamp(),
    ] {
        h.some(number.is_some());
        h.0.update(number.unwrap_or_default().to_be_bytes());
    }
    let headers = p.headers().as_ref().map(FieldTable::inner);
    let headers = headers.into_iter().flatten();
    // No headers at all and an empty table are the same.
    h.table(headers.filter(|(name, _)| !COUNTS.contains(&name.as_str())));
    h.bytes(&delivery.data);
    h.0.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Every part with its type and length, so no two messages give the same input.
struct Hasher(Sha256);

impl Hasher {
    fn some(&mut self, there: bool) {
        self.0.update([u8::from(there)]);
    }

    fn bytes(&mut self, bytes: &[u8]) {
        self.0.update((bytes.len() as u64).to_be_bytes());
        self.0.update(bytes);
    }

    fn table<'a>(
        &mut self,
        entries: impl Iterator<Item = (&'a lapin::types::ShortString, &'a AMQPValue)>,
    ) {
        for (name, value) in entries {
            self.0.update(b"+");
            self.bytes(name.as_str().as_bytes());
            self.value(value);
        }
        self.0.update(b".");
    }

    fn value(&mut self, value: &AMQPValue) {
        let mut fixed = |kind: &[u8; 1], bytes: &[u8]| {
            self.0.update(kind);
            self.0.update(bytes);
        };
        match value {
            AMQPValue::Boolean(v) => fixed(b"t", &[u8::from(*v)]),
            AMQPValue::ShortShortInt(v) => fixed(b"b", &v.to_be_bytes()),
            AMQPValue::ShortShortUInt(v) => fixed(b"B", &v.to_be_bytes()),
            AMQPValue::ShortInt(v) => fixed(b"s", &v.to_be_bytes()),
            AMQPValue::ShortUInt(v) => fixed(b"u", &v.to_be_bytes()),
            AMQPValue::LongInt(v) => fixed(b"I", &v.to_be_bytes()),
            AMQPValue::LongUInt(v) => fixed(b"i", &v.to_be_bytes()),
            AMQPValue::LongLongInt(v) => fixed(b"l", &v.to_be_bytes()),
            AMQPValue::Float(v) => fixed(b"f", &v.to_bits().to_be_bytes()),
            AMQPValue::Double(v) => fixed(b"d", &v.to_bits().to_be_bytes()),
            AMQPValue::DecimalValue(v) => {
                fixed(b"D", &[v.scale]);
                self.0.update(v.value.to_be_bytes());
            }
            AMQPValue::Timestamp(v) => fixed(b"T", &v.to_be_bytes()),
            AMQPValue::Void => fixed(b"V", &[]),
            AMQPValue::ShortString(v) => {
                fixed(b"z", &[]);
                self.bytes(v.as_str().as_bytes());
            }
            AMQPValue::LongString(v) => {
                fixed(b"S", &[]);
                self.bytes(v.as_bytes());
            }
            AMQPValue::ByteArray(v) => {
                fixed(b"x", &[]);
                self.bytes(v.as_slice());
            }
            AMQPValue::FieldArray(v) => {
                fixed(b"A", &(v.as_slice().len() as u64).to_be_bytes());
                for v in v.as_slice() {
                    self.value(v);
                }
            }
            AMQPValue::FieldTable(v) => {
                fixed(b"F", &[]);
                self.table(v.inner().iter());
            }
        }
    }
}

/// What the copy of a moved message is given or keeps.
pub struct Copying<'a> {
    /// The queue it is moved from, and when.
    pub from: &'a str,
    pub at: &'a str,
    /// The connection's user: RabbitMQ refuses another one's `user_id`.
    pub user: &'a str,
    /// Keep what tells of a dead letter's past.
    pub keep_deaths: bool,
    /// The copy's `expiration`.
    pub expiration: Option<lapin::types::ShortString>,
}

/// The properties of the copy of a message with `p`: always persistent, and nothing in it that
/// would send it elsewhere, make an application give up on it, or have RabbitMQ refuse it.
pub fn copy_of(p: &BasicProperties, how: &Copying<'_>) -> BasicProperties {
    let mut table = FieldTable::default();
    for (name, value) in p.headers().iter().flat_map(FieldTable::inner) {
        let n = name.as_str();
        let past = n == DEATHS
            || n.starts_with("x-first-death-")
            || n.starts_with("x-last-death-")
            || COUNTS.contains(&n);
        if EXTRA_COPIES.contains(&n) || (past && !how.keep_deaths) {
            continue;
        }
        table.insert(name.clone(), value.clone());
    }
    for (name, value) in [(MOVED_FROM, how.from), (MOVED_AT, how.at)] {
        table.insert(name.into(), AMQPValue::LongString(value.into()));
    }
    let mut out = BasicProperties::default()
        .with_delivery_mode(2)
        .with_headers(table);
    macro_rules! same {
        ($($get:ident $set:ident),*) => {
            $(if let Some(v) = p.$get() {
                out = out.$set(v.clone());
            })*
        };
    }
    same!(
        content_type with_content_type,
        content_encoding with_content_encoding,
        priority with_priority,
        correlation_id with_correlation_id,
        reply_to with_reply_to,
        message_id with_message_id,
        timestamp with_timestamp,
        kind with_type,
        app_id with_app_id,
        cluster_id with_cluster_id
    );
    if let Some(user) = p.user_id()
        && user.as_str() == how.user
    {
        out = out.with_user_id(user.clone());
    }
    if let Some(expiration) = &how.expiration {
        out = out.with_expiration(expiration.clone());
    }
    out
}

/// A message of `queue` as AMQP delivers it, read at `now_us`.
pub fn from_amqp(queue: &str, delivery: Delivery, now_us: i64) -> Message {
    let hash = hash(&delivery);
    let p: &BasicProperties = &delivery.properties;
    let text = |v: &Option<lapin::types::ShortString>| {
        v.as_ref().map(|v| Value::from(v.as_str().to_owned()))
    };
    let values = [
        text(p.content_type()),
        text(p.content_encoding()),
        p.delivery_mode().map(Value::from),
        p.priority().map(Value::from),
        text(p.correlation_id()),
        text(p.expiration()),
        text(p.message_id()),
        text(p.kind()),
        text(p.user_id()),
        text(p.app_id()),
        text(p.cluster_id()),
    ];
    let properties = PROPERTIES
        .iter()
        .zip(values)
        .filter_map(|((_, ours), value)| Some(((*ours).to_owned(), value?)))
        .chain([("hash".to_owned(), hash.into())])
        .collect();
    let headers = p.headers().as_ref().map(headers).unwrap_or_default();
    build(Parts {
        queue,
        routing_key: delivery.routing_key.as_str().to_owned(),
        exchange: delivery.exchange.as_str().to_owned(),
        redelivered: delivery.redelivered,
        timestamp: *p.timestamp(),
        reply_to: p.reply_to().as_ref().map(|r| r.as_str().to_owned()),
        properties,
        headers,
        payload: delivery.data,
        now_us,
    })
}

/// A message of `queue` as `POST /api/queues/.../get` answers it; `None` when it is not one.
pub fn from_http(queue: &str, m: &Value, now_us: i64) -> Option<Message> {
    let payload = m["payload"].as_str()?;
    let payload = match m["payload_encoding"].as_str() {
        Some("base64") => BASE64.decode(payload).ok()?,
        _ => payload.as_bytes().to_vec(),
    };
    // RabbitMQ writes no properties as an empty list.
    let p = &m["properties"];
    let properties = PROPERTIES
        .iter()
        .filter(|(theirs, _)| !p[*theirs].is_null())
        .map(|(theirs, ours)| ((*ours).to_owned(), p[*theirs].clone()))
        .collect();
    let headers = p["headers"]
        .as_object()
        .into_iter()
        .flatten()
        .map(|(name, value)| Header::new(name.clone(), shown(value)))
        .collect();
    let text = |v: &Value| v.as_str().unwrap_or_default().to_owned();
    let size = m["payload_bytes"].as_u64();
    let mut message = build(Parts {
        queue,
        routing_key: text(&m["routing_key"]),
        exchange: text(&m["exchange"]),
        redelivered: m["redelivered"] == Value::Bool(true),
        timestamp: p["timestamp"].as_u64(),
        reply_to: p["reply_to"].as_str().map(str::to_owned),
        properties,
        headers,
        payload,
        now_us,
    });
    message.full_size = size.filter(|size| *size > message.payload.len() as u64);
    Some(message)
}

struct Parts<'a> {
    queue: &'a str,
    routing_key: String,
    exchange: String,
    redelivered: bool,
    /// Seconds since the epoch.
    timestamp: Option<u64>,
    reply_to: Option<String>,
    properties: Map<String, Value>,
    headers: Vec<Header>,
    payload: Vec<u8>,
    now_us: i64,
}

fn build(parts: Parts<'_>) -> Message {
    let (at, kind) = match parts.timestamp.filter(|s| *s <= MAX_SECONDS) {
        Some(seconds) => (
            i64::try_from(seconds)
                .ok()
                .and_then(|s| s.checked_mul(1_000_000))
                .unwrap_or(parts.now_us),
            TimestampKind::Create,
        ),
        None => (parts.now_us, TimestampKind::Received),
    };
    let mut properties = parts.properties;
    properties.insert("exchange".into(), parts.exchange.into());
    properties.insert("redelivered".into(), parts.redelivered.into());
    if kind == TimestampKind::Received
        && let Some(odd) = parts.timestamp
    {
        properties.insert("timestamp".into(), odd.into());
    }
    let mut m = Message::new(parts.queue, parts.payload, at, kind);
    m.subject = Some(parts.routing_key);
    m.reply_to = parts.reply_to;
    m.headers = Some(parts.headers);
    m.properties = Some(Value::Object(properties).to_string());
    m
}

fn headers(table: &FieldTable) -> Vec<Header> {
    table
        .inner()
        .iter()
        .map(|(name, value)| {
            let bytes = match value {
                AMQPValue::LongString(s) => s.as_bytes().to_vec(),
                AMQPValue::ByteArray(b) => b.as_slice().to_vec(),
                other => shown(&json_of(other)),
            };
            Header::new(name.as_str(), bytes)
        })
        .collect()
}

/// A header's value as the `headers` column shows it: text as it is, the rest as JSON.
fn shown(value: &Value) -> Vec<u8> {
    match value {
        Value::String(text) => text.clone().into_bytes(),
        other => other.to_string().into_bytes(),
    }
}

/// An AMQP value as the HTTP API renders it: times in seconds, bytes that are no text said so.
fn json_of(value: &AMQPValue) -> Value {
    let bytes = |b: &[u8]| match std::str::from_utf8(b) {
        Ok(text) => Value::from(text),
        Err(_) => Value::from(format!("Not UTF-8, base64 is: {}", BASE64.encode(b))),
    };
    match value {
        AMQPValue::Boolean(v) => json!(v),
        AMQPValue::ShortShortInt(v) => json!(v),
        AMQPValue::ShortShortUInt(v) => json!(v),
        AMQPValue::ShortInt(v) => json!(v),
        AMQPValue::ShortUInt(v) => json!(v),
        AMQPValue::LongInt(v) => json!(v),
        AMQPValue::LongUInt(v) => json!(v),
        AMQPValue::LongLongInt(v) => json!(v),
        AMQPValue::Timestamp(v) => json!(v),
        AMQPValue::Float(v) => json!(v),
        AMQPValue::Double(v) => json!(v),
        AMQPValue::DecimalValue(v) => {
            json!(f64::from(v.value) / 10f64.powi(i32::from(v.scale)))
        }
        AMQPValue::ShortString(v) => json!(v.as_str()),
        AMQPValue::LongString(v) => bytes(v.as_bytes()),
        AMQPValue::ByteArray(v) => bytes(v.as_slice()),
        AMQPValue::FieldArray(v) => v.as_slice().iter().map(json_of).collect(),
        AMQPValue::FieldTable(v) => Value::Object(
            v.inner()
                .iter()
                .map(|(k, v)| (k.as_str().to_owned(), json_of(v)))
                .collect(),
        ),
        AMQPValue::Void => Value::Null,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lapin::types::{ByteArray, DecimalValue, FieldArray};

    fn header<'a>(m: &'a Message, name: &str) -> &'a [u8] {
        let all = m.headers.as_ref().unwrap();
        &all.iter().find(|h| h.name == name).unwrap().value
    }

    /// Without the hash, which has tests of its own.
    fn properties(m: &Message) -> Value {
        let mut p: Value = serde_json::from_str(m.properties.as_deref().unwrap()).unwrap();
        p.as_object_mut().unwrap().remove("hash");
        p
    }

    fn delivery(properties: BasicProperties) -> Delivery {
        let mut delivery = Delivery::mock(
            1,
            "orders".into(),
            "orders.new".into(),
            true,
            b"body".to_vec(),
        );
        delivery.properties = properties;
        delivery
    }

    #[test]
    fn a_delivery_fills_the_columns_of_section_7() {
        let mut death = FieldTable::default();
        death.insert("count".into(), AMQPValue::LongLongInt(2));
        death.insert("time".into(), AMQPValue::Timestamp(1_700_000_000));
        let mut deaths = FieldArray::default();
        deaths.push(AMQPValue::FieldTable(death));
        let mut table = FieldTable::default();
        table.insert("text".into(), AMQPValue::LongString("hé".into()));
        table.insert("int".into(), AMQPValue::LongInt(7));
        table.insert(
            "raw".into(),
            AMQPValue::ByteArray(ByteArray::from(vec![255u8, 0])),
        );
        table.insert(
            "decimal".into(),
            AMQPValue::DecimalValue(DecimalValue {
                scale: 2,
                value: 125,
            }),
        );
        table.insert("none".into(), AMQPValue::Void);
        table.insert("x-death".into(), AMQPValue::FieldArray(deaths));
        let m = from_amqp(
            "billing.failed",
            delivery(
                BasicProperties::default()
                    .with_headers(table)
                    .with_timestamp(1_700_000_000)
                    .with_reply_to("answers".into())
                    .with_type("order".into())
                    .with_delivery_mode(2),
            ),
            5,
        );
        assert_eq!(m.source, "billing.failed");
        assert_eq!(m.subject.as_deref(), Some("orders.new"));
        assert_eq!((m.offset, m.sequence), (None, None));
        assert_eq!(m.timestamp_us, 1_700_000_000_000_000);
        assert_eq!(m.timestamp_kind, TimestampKind::Create);
        assert_eq!(m.reply_to.as_deref(), Some("answers"));
        assert_eq!(m.payload, b"body");
        assert_eq!(header(&m, "text"), "hé".as_bytes());
        assert_eq!(header(&m, "int"), b"7");
        assert_eq!(header(&m, "raw"), [255, 0]);
        assert_eq!(header(&m, "decimal"), b"1.25");
        assert_eq!(header(&m, "none"), b"null");
        assert_eq!(header(&m, "x-death"), br#"[{"count":2,"time":1700000000}]"#);
        assert_eq!(
            properties(&m),
            json!({ "deliveryMode": 2, "type": "order", "exchange": "orders", "redelivered": true })
        );
    }

    #[test]
    fn without_a_sound_timestamp_the_time_is_when_it_was_read() {
        let m = from_amqp("q", delivery(BasicProperties::default()), 42);
        assert_eq!(
            (m.timestamp_us, m.timestamp_kind),
            (42, TimestampKind::Received)
        );
        assert_eq!(m.headers.as_deref(), Some(&[][..]));
        let odd = 1_700_000_000_000_000_000;
        let m = from_amqp(
            "q",
            delivery(BasicProperties::default().with_timestamp(odd)),
            42,
        );
        assert_eq!(m.timestamp_us, 42);
        assert_eq!(properties(&m)["timestamp"], odd);
    }

    #[test]
    fn the_http_api_s_message_reads_the_same() {
        let m = from_http(
            "q",
            &json!({ "payload_bytes": 10, "redelivered": false, "exchange": "", "routing_key": "q",
                "message_count": 3, "payload": BASE64.encode(b"body"), "payload_encoding": "base64",
                "properties": { "delivery_mode": 1, "message_id": "m1", "reply_to": "r",
                    "timestamp": 1_700_000_000, "headers": { "n": 7, "t": "x", "l": [1, "a"] } } }),
            1,
        )
        .unwrap();
        assert_eq!(m.payload, b"body");
        assert_eq!(m.payload_size(), 10);
        assert_eq!(m.reply_to.as_deref(), Some("r"));
        assert_eq!(m.timestamp_kind, TimestampKind::Create);
        assert_eq!(header(&m, "n"), b"7");
        assert_eq!(header(&m, "t"), b"x");
        assert_eq!(header(&m, "l"), br#"[1,"a"]"#);
        assert_eq!(
            properties(&m),
            json!({ "deliveryMode": 1, "messageId": "m1", "exchange": "", "redelivered": false })
        );
        // No properties at all is an empty list there.
        let m = from_http(
            "q",
            &json!({ "payload_bytes": 1, "payload": "x", "payload_encoding": "string",
                "routing_key": "q", "exchange": "", "redelivered": true, "properties": [] }),
            1,
        )
        .unwrap();
        assert_eq!((m.payload.as_slice(), m.full_size), (&b"x"[..], None));
        assert!(from_http("q", &json!({}), 1).is_none());
    }

    fn table(entries: &[(&str, AMQPValue)]) -> FieldTable {
        let mut t = FieldTable::default();
        for (name, value) in entries {
            t.insert((*name).into(), value.clone());
        }
        t
    }

    fn string(s: &str) -> AMQPValue {
        AMQPValue::LongString(s.into())
    }

    #[test]
    fn a_message_has_the_same_hash_each_time_it_is_delivered() {
        let with = |entries: &[(&str, AMQPValue)]| {
            delivery(BasicProperties::default().with_headers(table(entries)))
        };
        let first = with(&[("a", string("1"))]);
        let mut again = with(&[
            ("a", string("1")),
            ("x-delivery-count", AMQPValue::LongLongInt(3)),
            ("x-acquired-count", AMQPValue::LongLongInt(4)),
        ]);
        again.redelivered = false;
        again.delivery_tag = 9;
        assert_eq!(hash(&first), hash(&again));
        assert_eq!(hash(&first).len(), 64);
        let only_counts = with(&[("x-delivery-count", AMQPValue::LongLongInt(1))]);
        assert_eq!(
            hash(&delivery(BasicProperties::default())),
            hash(&only_counts)
        );
        // Everything else tells two messages apart.
        let mut other_body = with(&[("a", string("1"))]);
        other_body.data = b"bodz".to_vec();
        let mut other_key = with(&[("a", string("1"))]);
        other_key.routing_key = "orders.old".into();
        let others = [
            other_body,
            other_key,
            with(&[("a", string("2"))]),
            with(&[("a", AMQPValue::LongInt(1))]),
            with(&[("a", AMQPValue::LongLongInt(1))]),
            with(&[("b", string("1"))]),
            with(&[("a", string("1")), ("x-death", AMQPValue::Void)]),
            delivery(BasicProperties::default().with_message_id("a".into())),
            delivery(BasicProperties::default().with_app_id("a".into())),
            delivery(BasicProperties::default().with_priority(0)),
            delivery(BasicProperties::default()),
        ];
        let mut seen = std::collections::HashSet::from([hash(&first)]);
        for d in &others {
            assert!(seen.insert(hash(d)), "{d:?}");
        }
    }

    #[test]
    fn a_copy_leaves_out_what_would_send_it_elsewhere_or_have_it_refused() {
        let original = BasicProperties::default()
            .with_content_type("text/plain".into())
            .with_delivery_mode(1)
            .with_priority(3)
            .with_correlation_id("c".into())
            .with_reply_to("r".into())
            .with_expiration("5000".into())
            .with_message_id("m".into())
            .with_timestamp(7)
            .with_type("t".into())
            .with_user_id("someone".into())
            .with_app_id("a".into())
            .with_cluster_id("cl".into())
            .with_content_encoding("gzip".into())
            .with_headers(table(&[
                ("mine", AMQPValue::ShortInt(-4)),
                ("CC", string("x")),
                ("BCC", string("x")),
                ("x-death", string("x")),
                ("x-first-death-queue", string("x")),
                ("x-last-death-reason", string("x")),
                ("x-delivery-count", AMQPValue::LongLongInt(1)),
                ("x-acquired-count", AMQPValue::LongLongInt(1)),
                (MOVED_FROM, string("before")),
            ]));
        let mut how = Copying {
            from: "failed",
            at: "now",
            user: "app",
            keep_deaths: false,
            expiration: None,
        };
        let names = |p: &BasicProperties| -> Vec<String> {
            let table = p.headers().as_ref().unwrap().inner();
            table.keys().map(|k| k.as_str().to_owned()).collect()
        };
        let copy = copy_of(&original, &how);
        assert_eq!(names(&copy), ["mine", MOVED_AT, MOVED_FROM]);
        let expected = BasicProperties::default()
            .with_content_type("text/plain".into())
            .with_content_encoding("gzip".into())
            .with_delivery_mode(2)
            .with_priority(3)
            .with_correlation_id("c".into())
            .with_reply_to("r".into())
            .with_message_id("m".into())
            .with_timestamp(7)
            .with_type("t".into())
            .with_app_id("a".into())
            .with_cluster_id("cl".into())
            .with_headers(table(&[
                ("mine", AMQPValue::ShortInt(-4)),
                (MOVED_FROM, string("failed")),
                (MOVED_AT, string("now")),
            ]));
        assert_eq!(copy, expected);

        how.keep_deaths = true;
        how.user = "someone";
        how.expiration = Some("9".into());
        let copy = copy_of(&original, &how);
        assert_eq!(copy.user_id().as_ref().unwrap().as_str(), "someone");
        assert_eq!(copy.expiration().as_ref().unwrap().as_str(), "9");
        assert_eq!(names(&copy).len(), 8, "{:?}", names(&copy));
        assert!(!names(&copy).iter().any(|n| n == "CC" || n == "BCC"));
    }
}
