use prost_reflect::DescriptorPool;
use serde_json::{Value, json};

use super::*;

const PROTO: &str = r#"syntax = "proto3";
package a;
import "google/protobuf/any.proto";
import "google/protobuf/duration.proto";
import "google/protobuf/field_mask.proto";
import "google/protobuf/struct.proto";
import "google/protobuf/timestamp.proto";
import "google/protobuf/wrappers.proto";
enum Size { NONE = 0; SMALL = 1; }
message All {
  double d = 1; float f = 2; int32 i32 = 3; int64 i64 = 4; uint32 u32 = 5; uint64 u64 = 6;
  sint32 s32 = 7; sint64 s64 = 8; fixed32 f32 = 9; fixed64 f64 = 10; sfixed32 g32 = 11;
  sfixed64 g64 = 12; bool yes = 13; string text = 14; bytes raw = 15; Size size = 16;
  repeated int32 list = 17; repeated string words = 18; repeated All kids = 19; All kid = 20;
  map<string, int64> counts = 21; map<int32, All> by_number = 22; map<bool, Size> sizes = 23;
  oneof pick { string left = 24; All right = 25; }
  google.protobuf.Any any = 26; google.protobuf.Duration wait = 27;
  google.protobuf.FieldMask mask = 28; google.protobuf.Struct free = 29;
  google.protobuf.Timestamp at = 30; google.protobuf.Int64Value maybe = 31;
  google.protobuf.Value one = 32; google.protobuf.ListValue many = 33;
}
"#;

fn all() -> MessageDescriptor {
    let files = vec![("a.proto".to_owned(), PROTO.to_owned())];
    let schema = super::super::super::schema::proto::compile(files, &[]).unwrap();
    let pool: DescriptorPool = schema.pool;
    pool.get_message_by_name("a.All").unwrap()
}

fn read(bytes: &[u8]) -> Value {
    let out = shown(&all(), bytes).unwrap();
    serde_json::from_str(&out.json).unwrap()
}

/// A field with a length.
fn field(number: u32, bytes: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    prost::encoding::encode_varint(u64::from(number << 3 | 2), &mut out);
    prost::encoding::encode_varint(bytes.len() as u64, &mut out);
    out.extend_from_slice(bytes);
    out
}

#[test]
fn a_message_comes_back_as_it_was_written() {
    let message = json!({
        "d": 1.5, "f": 0.1, "i32": -7, "i64": "-9007199254740993", "u32": 4294967295u32,
        "u64": "18446744073709551615", "s32": -3, "s64": "-4", "f32": 5, "f64": "6", "g32": -7,
        "g64": "-8", "yes": true, "text": "a \"b\" \u{e9}\n", "raw": "AP8=", "size": "SMALL",
        "list": [1, -1, 300], "words": ["", "x"], "kids": [{}, { "yes": true }],
        "kid": { "kid": { "text": "deep" } }, "counts": { "a\"b\"": "1", "": "2" },
        "byNumber": { "-1": { "i32": 1 } }, "sizes": { "true": "SMALL" }, "right": { "i32": 9 },
        "any": { "@type": "x/a.All", "i32": 1, "any": { "@type": "x/google.protobuf.Duration", "value": "1.500s" } },
        "wait": "-3.000001s", "mask": "a.bC,d", "free": { "a": [null, 1.0, "x", { "b": false }] },
        "at": "2026-12-30T01:02:03.004Z", "maybe": "5", "one": null, "many": [1.0, []]
    });
    let of = all();
    let bytes = written(&of, &message.to_string()).unwrap();
    let back = shown(&of, &bytes).unwrap();
    assert!(!back.unknown);
    assert_eq!(serde_json::from_str::<Value>(&back.json).unwrap(), message);
    // Names as the file writes them, and nothing at all.
    assert_eq!(
        read(&written(&of, r#"{"by_number":{"1":{}}}"#).unwrap()),
        json!({ "byNumber": { "1": {} } })
    );
    assert_eq!(read(&written(&of, "  ").unwrap()), json!({}));
}

#[test]
fn what_does_not_fit_is_refused_with_its_place() {
    let of = all();
    for (json, why) in [
        (r#"{"nope": 1}"#, "nope"),
        (r#"{"i32": "x"}"#, "line 1"),
        (r#"{"i32": 1} x"#, "trailing"),
        (r#"{"size": "HUGE"}"#, "HUGE"),
        ("[]", "line 1"),
        ("{", "EOF"),
        (r#"{"any": {"@type": "x/a.None"}}"#, "a.None"),
    ] {
        let e = written(&of, json).unwrap_err();
        assert!(e.contains(why), "{json}: {e}");
    }
    let deep = format!("{}1{}", r#"{"kid":"#.repeat(5000), "}".repeat(5000));
    assert!(written(&of, &deep).is_err());
    // An `Any` is read again on each level: neither the stack nor the time runs out.
    let level =
        r#"{"any":{"@type":"x/a.All","text":""#.to_owned() + &"x".repeat(8000) + r#"","any":"#;
    let inner = level.strip_prefix(r#"{"any":"#).unwrap();
    let nested = |n: usize| format!("{level}{}{{}}{}", inner.repeat(n), "}".repeat(n + 2));
    let begun = std::time::Instant::now();
    assert!(written(&of, &nested(5000)).is_err());
    let _ = written(&of, &nested(120));
    assert!(begun.elapsed().as_secs() < 20, "{:?}", begun.elapsed());
}

#[test]
fn unknown_fields_and_types_are_shown_as_such() {
    let mut bytes = vec![0xc0, 0x3e, 7]; // 1000: 7
    bytes.extend(field(1001, b"hi"));
    // A number where the schema has a text.
    bytes.extend([14 << 3, 1]);
    let out = shown(&all(), &bytes).unwrap();
    assert!(out.unknown);
    assert_eq!(
        serde_json::from_str::<Value>(&out.json).unwrap(),
        json!({ "[unknown fields]": [{ "number": 1000, "varint": "7" },
            { "number": 1001, "bytes": "aGk=" }, { "number": 14, "varint": "1" }] })
    );
    // An unknown type, and a known one whose bytes are not it.
    for (url, value) in [("x/a.None", &b"hi"[..]), ("x/a.All", b"\xff")] {
        let any = [field(1, url.as_bytes()), field(2, value)].concat();
        let out = shown(&all(), &field(26, &any)).unwrap();
        assert!(out.unknown);
        let of = serde_json::from_str::<Value>(&out.json).unwrap();
        assert_eq!(
            of["any"],
            json!({ "@type": url, "[unknown type]": BASE64.encode(value) })
        );
    }
    // A time outside what JSON can say, and an enumeration's new value.
    let at = field(30, &[16, 0xff, 0xff, 0xff, 0xff, 0x0f]);
    assert_eq!(read(&at), json!({ "at": { "nanos": -1 } }));
    assert_eq!(read(&[0x80, 0x01, 9]), json!({ "size": 9 }));
}

#[test]
fn repeated_and_broken_bytes_are_read_as_protobuf_says() {
    // The last scalar counts, messages merge, a list may be packed in part, of a oneof the last.
    let mut bytes = vec![3 << 3, 1, 3 << 3, 2];
    bytes.extend(field(20, &[3 << 3, 5]));
    bytes.extend(field(20, &[13 << 3, 1]));
    bytes.extend(field(17, &[1, 2]));
    bytes.extend([0x88, 0x01, 3]);
    bytes.extend(field(24, b"x"));
    bytes.extend(field(25, b""));
    bytes.extend(field(21, &field(1, b"k")));
    assert_eq!(
        read(&bytes),
        json!({ "i32": 2, "kid": { "i32": 5, "yes": true }, "list": [1, 2, 3], "right": {},
                "counts": { "k": "0" } })
    );
    // Cut anywhere it is refused or shorter, never a panic.
    let whole = written(
        &all(),
        r#"{"kids":[{"text":"abc","counts":{"a":"1"}}],"d":1,"f":2,"list":[300]}"#,
    );
    let whole = whole.unwrap();
    for cut in 0..whole.len() {
        let _ = shown(&all(), &whole[..cut]);
        for bit in 0..8 {
            let mut other = whole.clone();
            other[cut] ^= 1 << bit;
            let _ = shown(&all(), &other);
        }
    }
    for bad in [
        &[0xff; 20][..],
        &[0x0f],
        &[0x00, 1],
        &[0x0b, 0x14],
        &[0x0b],
        &[0x0c],
        &[
            0x72, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x01,
        ],
    ] {
        assert!(shown(&all(), bad).is_err(), "{bad:?}");
    }
}

#[test]
fn a_hostile_message_ends_at_a_limit() {
    // Each level inside the one before, plain, in an `Any`, in a list of values, in groups.
    let nest = |wrap: &dyn Fn(Vec<u8>) -> Vec<u8>, levels: usize| {
        (0..levels).fold(Vec::new(), |inner, _| wrap(inner))
    };
    let kid = |inner: Vec<u8>| field(20, &inner);
    assert!(shown(&all(), &nest(&kid, 100)).is_ok());
    let e = shown(&all(), &nest(&kid, 101)).unwrap_err();
    assert!(e.contains("100 deep"), "{e}");
    assert!(shown(&all(), &nest(&kid, 5000)).is_err());
    let any = |inner: Vec<u8>| field(26, &[field(1, b"x/a.All"), field(2, &inner)].concat());
    let deep = shown(&all(), &nest(&any, 5000)).unwrap();
    assert!(
        deep.unknown && deep.json.len() < 200_000,
        "{}",
        deep.json.len()
    );
    let list = |inner: Vec<u8>| field(1, &field(6, &inner));
    assert!(shown(&all(), &field(33, &nest(&list, 5000))).is_err());
    let groups = [vec![0x0b; 1 << 20], vec![0x0c; 1 << 20]].concat();
    assert!(shown(&all(), &groups).unwrap().unknown);

    // Small on the wire, long as JSON.
    let four = 4 << 20;
    let e = shown(&all(), &field(17, &vec![1; four]).repeat(3)).unwrap_err();
    assert!(e.contains("16 MiB"), "{e}");
    let e = shown(&all(), &field(18, &vec![1; four])).unwrap_err();
    assert!(e.contains("16 MiB"), "{e}");
    let empties = shown(&all(), &[0x9a, 0x01, 0].repeat(four / 3)).unwrap();
    assert!(empties.json.len() > four / 3);
}

#[test]
fn a_long_name_is_not_paid_for_with_every_value() {
    let pool = |text: String| {
        let files = vec![(
            "a.proto".to_owned(),
            format!("syntax = \"proto3\";\n{text}"),
        )];
        let schema = super::super::super::schema::proto::compile(files, &[]).unwrap();
        schema.pool.get_message_by_name("A").unwrap()
    };
    // The oneof's name, for a field that comes again and again.
    let long = "o".repeat(1_000_000);
    let of = pool(format!(
        "message A {{ oneof {long} {{ int32 a = 1; int32 b = 2; }} }}"
    ));
    let started = std::time::Instant::now();
    let out = shown(&of, &[8, 1, 16, 2].repeat(100_000)).unwrap();
    assert_eq!(out.json, r#"{"b":2}"#);
    let took = started.elapsed();
    assert!(took < std::time::Duration::from_secs(5), "{took:?}");

    // A field's name, written and then cut off, as what follows it is broken.
    let of = pool(format!(
        "import \"google/protobuf/any.proto\"; message B {{}}
         message A {{ B {long} = 1; B b = 2; repeated google.protobuf.Any all = 3; }}"
    ));
    let broken = [field(1, b"x/A"), field(2, &[0x0a, 0, 0x12, 1, 8])].concat();
    let some = shown(&of, &field(3, &broken).repeat(10)).unwrap();
    assert!(some.unknown && some.json.len() < 1_000, "{}", some.json);
    let e = shown(&of, &field(3, &broken).repeat(20)).unwrap_err();
    assert!(e.contains("16 MiB"), "{e}");
}
