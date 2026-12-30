//! Whether a saved gRPC call still fits the schema (DOC-41 §8.1): its method, and in its message the
//! names and the kinds of value. A message that is not JSON as it is typed (`{{variables}}` outside
//! a text) is not looked into.

use prost_reflect::{DescriptorPool, FieldDescriptor, Kind, MessageDescriptor};
use serde_json::Value;

use super::changes::type_text;
use super::method_of;
use crate::tools::api::marks::{ApiFit, ApiMark, ApiMarkKind, ApiMatch, ApiMatchState, escape};
use crate::tools::api::requests::ApiItem;

/// Marks listed per request.
const MAX_MARKS: usize = 200;

/// How `item` fits `pool` (none: no schema yet, so no method is known).
pub fn fit(pool: Option<&DescriptorPool>, item: &ApiItem) -> ApiFit {
    let path = item.path.as_deref().unwrap_or_default();
    let path = path.trim_start_matches('/');
    let Some(method) = pool.and_then(|pool| method_of(pool, path)) else {
        return ApiFit::not_in_spec();
    };
    let mut marks = Vec::new();
    let text = item.body.as_ref().map_or("", |b| &b.text);
    if let Ok(value) = serde_json::from_str::<Value>(text) {
        message(&method.input(), &value, String::new(), &mut marks);
    }
    let more = marks.len() > MAX_MARKS;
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

fn mark(at: String, kind: ApiMarkKind, expected: Option<String>) -> ApiMark {
    ApiMark {
        field: format!("body:{at}"),
        kind,
        required: false,
        expected,
        was: None,
    }
}

fn message(of: &MessageDescriptor, value: &Value, at: String, marks: &mut Vec<ApiMark>) {
    // Google's types have forms of their own.
    if of.full_name().starts_with("google.protobuf.") || marks.len() > MAX_MARKS {
        return;
    }
    let Value::Object(fields) = value else {
        let expected = Some(of.full_name().to_owned());
        return marks.push(mark(at, ApiMarkKind::Retyped, expected));
    };
    for (name, value) in fields {
        let at = format!("{at}/{}", escape(name));
        let known = of.get_field_by_json_name(name);
        match known.or_else(|| of.get_field_by_name(name)) {
            None => marks.push(mark(at, ApiMarkKind::Removed, None)),
            Some(field) => one(&field, value, at, marks),
        }
    }
}

fn one(field: &FieldDescriptor, value: &Value, at: String, marks: &mut Vec<ApiMark>) {
    let kind = field.kind();
    let entry = kind.as_message().filter(|_| field.is_map());
    match (value, entry) {
        (Value::Null, _) => {}
        (Value::Object(all), Some(entry)) => {
            let inner = entry.map_entry_value_field();
            for (key, value) in all {
                let at = format!("{at}/{}", escape(key));
                single(&inner, value, at, marks);
            }
        }
        (Value::Array(all), None) if field.is_list() => {
            for value in all {
                single(field, value, format!("{at}/*"), marks);
            }
        }
        (_, None) if !field.is_list() => single(field, value, at, marks),
        _ => marks.push(mark(at, ApiMarkKind::Retyped, Some(type_text(field)))),
    }
}

/// A value of `field` that is no list and no map.
fn single(field: &FieldDescriptor, value: &Value, at: String, marks: &mut Vec<ApiMark>) {
    // What a variable gives is known when it is sent.
    if value.as_str().is_some_and(|text| text.contains("{{")) {
        return;
    }
    let number = |text: &str| text.trim().parse::<f64>().is_ok();
    let fits = match field.kind() {
        Kind::Message(of) => return message(&of, value, at, marks),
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
        marks.push(mark(at, ApiMarkKind::Retyped, Some(type_text(field))));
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
              map<string, int32> by = 4; E e = 5; google.protobuf.Timestamp at = 6; bool on = 7; }
            enum E { ZERO = 0; ONE = 1; }";
        let pool = compile(vec![("a.proto".into(), text.into())], &[])
            .unwrap()
            .pool;
        let call = |path: &str, message: &str| {
            let mut item = request("POST x", path, Vec::new());
            item.protocol = Some(ApiRequestProtocol::Grpc);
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
