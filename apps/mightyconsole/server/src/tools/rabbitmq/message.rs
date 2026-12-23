//! A RabbitMQ message as the messaging core's (DOC-36 §7), read over AMQP or through the HTTP API.
//! Both ways show the same: headers that are text as text, everything else as JSON text, and what
//! has no column of its own (the other properties, the exchange, redelivered) in `properties`.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use lapin::BasicProperties;
use lapin::message::Delivery;
use lapin::types::{AMQPValue, FieldTable};
use message_codecs::{Header, Message, TimestampKind};
use serde_json::{Map, Value, json};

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

/// A message of `queue` as AMQP delivers it, read at `now_us`.
pub fn from_amqp(queue: &str, delivery: Delivery, now_us: i64) -> Message {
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

    fn properties(m: &Message) -> Value {
        serde_json::from_str(m.properties.as_deref().unwrap()).unwrap()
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
}
