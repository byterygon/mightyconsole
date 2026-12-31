//! Whether a saved gRPC call still fits the schema (DOC-41 §8.1): its method, and in its message the
//! names and the kinds of value. A message that is not JSON as it is typed (`{{variables}}` outside
//! a text) is not looked into.

use prost_reflect::{DescriptorPool, FieldDescriptor, Kind, MessageDescriptor};
use serde_json::Value;

use super::changes::type_text;
use super::method_of;
use crate::tools::api::document::clip;
use crate::tools::api::marks::{ApiFit, ApiMark, ApiMarkKind, ApiMatch, ApiMatchState, escape};
use crate::tools::api::requests::ApiItem;

/// Marks listed per request.
const MAX_MARKS: usize = 200;
/// Characters of a mark's path, and of a type's name in it.
const MAX_TEXT: usize = 200;

/// How `item` fits `pool` (none: no schema yet, so no method is known).
pub fn fit(pool: Option<&DescriptorPool>, item: &ApiItem) -> ApiFit {
    let path = item.path.as_deref().unwrap_or_default();
    let path = path.trim_start_matches('/');
    let Some(method) = pool.and_then(|pool| method_of(pool, path)) else {
        return ApiFit::not_in_spec();
    };
    let mut found = Found::default();
    let text = item.body.as_ref().map_or("", |b| &b.text);
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        found.message(&method.input(), &value);
    }
    let (more, mut marks) = (found.full(), found.marks);
    marks.truncate(MAX_MARKS);
    ApiFit {
        endpoint: ApiMatch {
            state: ApiMatchState::Attached,
            key: Some(path.to_owned()),
            was: None,
        },
        marks,
        more,
    }
}

/// The marks found so far, and where in the message it is looked now.
#[derive(Default)]
struct Found {
    marks: Vec<ApiMark>,
    /// One text for all: a copy for each value below a long key would be the key times the values.
    at: String,
}

impl Found {
    /// Nothing more is looked at then.
    fn full(&self) -> bool {
        self.marks.len() > MAX_MARKS
    }

    fn mark(&mut self, kind: ApiMarkKind, expected: Option<String>) {
        self.marks.push(ApiMark {
            field: format!("body:{}", clip(&self.at, MAX_TEXT)),
            kind,
            required: false,
            expected,
            was: None,
        });
    }

    fn below(&mut self, part: &str, look: impl FnOnce(&mut Found)) {
        let before = self.at.len();
        self.at.push('/');
        self.at.push_str(part);
        look(self);
        self.at.truncate(before);
    }

    fn message(&mut self, of: &MessageDescriptor, value: &Value) {
        // Google's types have forms of their own.
        if of.full_name().starts_with("google.protobuf.") {
            return;
        }
        let Value::Object(fields) = value else {
            return self.mark(ApiMarkKind::Retyped, Some(clip(of.full_name(), MAX_TEXT)));
        };
        for (name, value) in fields {
            if self.full() {
                return;
            }
            let known = of.get_field_by_json_name(name);
            let known = known.or_else(|| of.get_field_by_name(name));
            self.below(&escape(name), |found| match known {
                None => found.mark(ApiMarkKind::Removed, None),
                Some(field) => found.field(&field, value),
            });
        }
    }

    fn field(&mut self, field: &FieldDescriptor, value: &Value) {
        let kind = field.kind();
        let entry = kind.as_message().filter(|_| field.is_map());
        match (value, entry) {
            (Value::Null, _) => {}
            (Value::Object(all), Some(entry)) => {
                let inner = entry.map_entry_value_field();
                for (key, value) in all {
                    if self.full() {
                        return;
                    }
                    self.below(&escape(key), |found| found.single(&inner, value));
                }
            }
            (Value::Array(all), None) if field.is_list() => {
                for value in all {
                    if self.full() {
                        return;
                    }
                    self.below("*", |found| found.single(field, value));
                }
            }
            (_, None) if !field.is_list() => self.single(field, value),
            _ => self.mark(ApiMarkKind::Retyped, Some(type_text(field, MAX_TEXT))),
        }
    }

    /// A value of `field` that is no list and no map.
    fn single(&mut self, field: &FieldDescriptor, value: &Value) {
        // What a variable gives is known when it is sent.
        if value.as_str().is_some_and(|text| text.contains("{{")) {
            return;
        }
        let number = |text: &str| text.trim().parse::<f64>().is_ok();
        let fits = match field.kind() {
            Kind::Message(of) => return self.message(&of, value),
            Kind::Bool => value.is_boolean(),
            Kind::String | Kind::Bytes => value.is_string(),
            Kind::Enum(of) if of.full_name() == "google.protobuf.NullValue" => true,
            Kind::Enum(of) => match value {
                Value::String(name) => of.get_value_by_name(name).is_some(),
                other => other.is_i64(),
            },
            // Also written as a text: `"9007199254740993"`, `"NaN"`.
            _ => value.is_number() || value.as_str().is_some_and(number),
        };
        if !fits {
            self.mark(ApiMarkKind::Retyped, Some(type_text(field, MAX_TEXT)));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::proto::compile;
    use super::*;
    use crate::tools::api::marks::tests::request;
    use crate::tools::api::requests::ApiRequestProtocol;

    #[test]
    fn a_saved_call_is_marked_where_its_method_or_message_no_longer_fits() {
        let text = "syntax = \"proto3\"; package p; import \"google/protobuf/timestamp.proto\";
            service S { rpc Get(A) returns (A); }
            message A { string id = 1; int64 price_cents = 2; repeated A more = 3;
              map<string, int32> by = 4; E e = 5; google.protobuf.Timestamp at = 6; bool on = 7;
              map<string, A> tree = 8; repeated string ids = 9; }
            enum E { ZERO = 0; ONE = 1; }";
        let pool = compile(vec![("a.proto".into(), text.into())], &[])
            .unwrap()
            .pool;
        let call = |path: &str, message: &str| {
            let mut item = request("POST x", path, Vec::new());
            item.protocol = ApiRequestProtocol::Grpc;
            let mut body = crate::tools::api::transfer::body("application/json");
            body.text = message.into();
            item.body = Some(body);
            item
        };
        let marks = |message: &str| -> Vec<String> {
            let found = fit(Some(&pool), &call("/p.S/Get", message));
            assert_eq!(found.endpoint.state, ApiMatchState::Attached);
            let text = |m: ApiMark| {
                let expected = m.expected.unwrap_or_default();
                format!("{:?} {} {expected}", m.kind, m.field)
            };
            found.marks.into_iter().map(text).collect()
        };
        let good = r#"{ "id": "1", "priceCents": "5", "price_cents": 5, "more": [{ "on": true }],
            "by": { "a": 1 }, "e": "ONE", "at": "2026-01-01T00:00:00Z", "on": "{{on}}" }"#;
        assert_eq!(marks(good), [""; 0]);
        // Not JSON before its variables are filled in, and nothing at all.
        assert_eq!(marks("{ \"id\": {{id}} }"), [""; 0]);
        assert_eq!(marks(""), [""; 0]);
        let bad = r#"{ "gone": 1, "id": 1, "priceCents": "x", "more": { "id": "" },
            "by": { "a": "b" }, "e": "TWO", "on": 1, "at": 5 }"#;
        assert_eq!(
            marks(bad),
            [
                "Retyped body:/by/a int32",
                "Retyped body:/e p.E",
                "Removed body:/gone ",
                "Retyped body:/id string",
                "Retyped body:/more repeated p.A",
                "Retyped body:/on bool",
                "Retyped body:/priceCents int64",
            ]
        );
        assert_eq!(
            marks(r#"{ "more": [{ "x/y": 1 }] }"#),
            ["Removed body:/more/*/x~1y "]
        );
        assert_eq!(marks("[]"), ["Retyped body: p.A"]);
        let many: Vec<String> = (0..300).map(|n| format!("\"x{n}\": 1")).collect();
        let many = fit(
            Some(&pool),
            &call("/p.S/Get", &format!("{{{}}}", many.join(","))),
        );
        assert_eq!((many.marks.len(), many.more), (MAX_MARKS, true));
        // A long key over very many wrong values: neither each value nor its copy of the key counts.
        let values = vec!["0"; 250_000].join(",");
        let long = format!(
            "{{ \"tree\": {{ \"{}\": {{ \"ids\": [{values}] }} }} }}",
            "k".repeat(500_000)
        );
        let value: Value = serde_json::from_str(&long).unwrap();
        let mut found = Found::default();
        found.message(&pool.get_message_by_name("p.A").unwrap(), &value);
        assert_eq!((found.marks.len(), found.at.len()), (MAX_MARKS + 1, 0));
        let started = std::time::Instant::now();
        let long = fit(Some(&pool), &call("/p.S/Get", &long));
        assert_eq!((long.marks.len(), long.more), (MAX_MARKS, true));
        assert!(long.marks.iter().all(|m| m.field.len() < 300));
        let took = started.elapsed();
        assert!(took < std::time::Duration::from_secs(5), "{took:?}");
        for (pool, path) in [
            (Some(&pool), "/p.S/Gone"),
            (Some(&pool), "/p.T/Get"),
            (None, "/p.S/Get"),
        ] {
            let found = fit(pool, &call(path, good));
            assert_eq!(found, ApiFit::not_in_spec(), "{path}");
        }
    }
}
