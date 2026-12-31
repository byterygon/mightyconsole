//! What changed between two versions of a gRPC API's schema, and what of it breaks a caller
//! (DOC-41 §5.1, §8.1). Only what a method can reach counts. A field is the same field by its
//! number; its name counts too, because messages are written as JSON.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use prost_reflect::{
    Cardinality, DescriptorPool, EnumDescriptor, FieldDescriptor, Kind, MessageDescriptor,
    MethodDescriptor,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::proto::shown;
use crate::tools::api::document::clip;

/// Changes listed at most; all of them count.
const MAX_LISTED: usize = 2_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSchemaChangeKind {
    Added,
    Removed,
    Changed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSchemaPart {
    Service,
    Method,
    /// A message or an enumeration; any type of GraphQL.
    Type,
    Field,
    /// A value of an enumeration.
    Value,
    /// Of GraphQL: the type of its queries, mutations or subscriptions.
    Operation,
    /// Of GraphQL: an argument of a field or a directive.
    Argument,
    /// Of GraphQL: a member of a union, or an interface a type has.
    Member,
    /// Of GraphQL.
    Directive,
}

/// One change.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaChange {
    pub kind: ApiSchemaChangeKind,
    pub part: ApiSchemaPart,
    /// Its full name: `shop.v1.Shop/Get`, `shop.v1.Item.price`.
    pub name: String,
    /// What it was, for a change: `int32 price = 2`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub before: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after: Option<String>,
    /// A caller of the older version can fail.
    pub breaking: bool,
}

/// What changed, in the order services, types.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaChanges {
    pub changes: Vec<ApiSchemaChange>,
    pub added: u32,
    pub removed: u32,
    pub changed: u32,
    pub breaking: u32,
    /// There are more than are listed.
    pub more: bool,
}

impl ApiSchemaChanges {
    pub fn add(
        &mut self,
        (kind, part, name): (ApiSchemaChangeKind, ApiSchemaPart, &str),
        (before, after): (Option<String>, Option<String>),
        breaking: bool,
    ) {
        match kind {
            ApiSchemaChangeKind::Added => self.added += 1,
            ApiSchemaChangeKind::Removed => self.removed += 1,
            ApiSchemaChangeKind::Changed => self.changed += 1,
        }
        self.breaking += u32::from(breaking);
        if self.changes.len() == MAX_LISTED {
            self.more = true;
            return;
        }
        self.changes.push(ApiSchemaChange {
            kind,
            part,
            name: shown(name),
            before: before.map(|t| shown(&t)),
            after: after.map(|t| shown(&t)),
            breaking,
        });
    }

    /// The parts of `was` and `now` by their key: gone, new, and both for `same`.
    pub fn compare<K: Ord, T>(
        &mut self,
        part: ApiSchemaPart,
        (was, now): (&BTreeMap<K, T>, &BTreeMap<K, T>),
        name: impl Fn(&T) -> String,
        new_breaks: impl Fn(&T) -> bool,
        mut same: impl FnMut(&mut Self, &T, &T),
    ) {
        for (key, old) in was {
            match now.get(key) {
                Some(new) => same(self, old, new),
                None => {
                    let what = (ApiSchemaChangeKind::Removed, part, &*name(old));
                    self.add(what, (None, None), true);
                }
            }
        }
        for (key, new) in now.iter().filter(|(key, _)| !was.contains_key(key)) {
            let _ = key;
            let what = (ApiSchemaChangeKind::Added, part, &*name(new));
            self.add(what, (None, None), new_breaks(new));
        }
    }
}

/// Whether reflection's own services are meant, which nobody calls by hand.
pub fn is_own(service: &str) -> bool {
    service.starts_with("grpc.reflection.")
}

type Types = (
    BTreeMap<String, MessageDescriptor>,
    BTreeMap<String, EnumDescriptor>,
);

/// Everything the methods of `pool` can carry, without Google's own types.
fn reachable(pool: &DescriptorPool) -> Types {
    let services = pool.services().filter(|s| !is_own(s.full_name()));
    let methods: Vec<MethodDescriptor> = services
        .flat_map(|s| s.methods().collect::<Vec<_>>())
        .collect();
    types_below(
        methods.iter().flat_map(|m| [m.input(), m.output()]),
        usize::MAX,
    )
    .0
}

/// `from` and the types of their fields, nearest first, at most `max`; whether there are more.
pub fn types_below(from: impl IntoIterator<Item = MessageDescriptor>, max: usize) -> (Types, bool) {
    let google = |name: &str| name.starts_with("google.protobuf.");
    let (mut messages, mut enums) = (BTreeMap::new(), BTreeMap::new());
    let mut wait: VecDeque<MessageDescriptor> = from.into_iter().collect();
    while let Some(message) = wait.pop_front() {
        let name = message.full_name();
        if google(name) || messages.contains_key(name) {
            continue;
        }
        if messages.len() + enums.len() >= max {
            return ((messages, enums), true);
        }
        for field in message.fields() {
            // The entry message of a map is not in the files: its value is.
            let entry = field.is_map().then(|| field.kind());
            let kind = match entry.as_ref().and_then(Kind::as_message) {
                Some(entry) => entry.map_entry_value_field().kind(),
                None => field.kind(),
            };
            match kind {
                Kind::Message(m) => wait.push_back(m),
                Kind::Enum(e) if !google(e.full_name()) => {
                    enums.insert(e.full_name().to_owned(), e);
                }
                _ => {}
            }
        }
        messages.insert(name.to_owned(), message);
    }
    ((messages, enums), false)
}

/// The type of a field as a `.proto` file writes it, a name cut at `max` characters.
pub fn type_text(field: &FieldDescriptor, max: usize) -> String {
    let one = |kind: Kind| match kind {
        Kind::Message(m) => clip(m.full_name(), max),
        Kind::Enum(e) => clip(e.full_name(), max),
        other => format!("{other:?}").to_ascii_lowercase(),
    };
    if field.is_map()
        && let Kind::Message(entry) = field.kind()
    {
        let (key, value) = (entry.map_entry_key_field(), entry.map_entry_value_field());
        return format!("map<{}, {}>", one(key.kind()), one(value.kind()));
    }
    let prefix = match field.cardinality() {
        Cardinality::Repeated => "repeated ",
        Cardinality::Required => "required ",
        Cardinality::Optional => "",
    };
    format!("{prefix}{}", one(field.kind()))
}

/// The names of a message's oneofs, without those that stand for an `optional`.
fn oneofs(of: &MessageDescriptor) -> BTreeSet<String> {
    let real = of.oneofs().filter(|o| !o.is_synthetic());
    real.map(|o| o.name().to_owned()).collect()
}

/// The oneof a field was in and the one it is in, when it moved: of the fields of a oneof a caller
/// can set one only. A new name alone moves nothing. `before` and `after`: all of each message.
fn moved(
    (was, before): (&FieldDescriptor, &BTreeSet<String>),
    (now, after): (&FieldDescriptor, &BTreeSet<String>),
) -> Option<[Option<String>; 2]> {
    let of = |f: &FieldDescriptor| {
        let real = f.containing_oneof().filter(|o| !o.is_synthetic());
        real.map(|o| o.name().to_owned())
    };
    let moved = match (of(was), of(now)) {
        (Some(a), Some(b)) if a != b && !after.contains(&a) && !before.contains(&b) => return None,
        (a, b) if a == b => return None,
        moved => moved,
    };
    Some([moved.0, moved.1])
}

fn field_text(field: &FieldDescriptor) -> String {
    format!(
        "{} {} = {}",
        type_text(field, usize::MAX),
        field.json_name(),
        field.number()
    )
}

fn method_text(method: &MethodDescriptor) -> String {
    let side = |stream: bool, message: MessageDescriptor| match stream {
        true => format!("stream {}", message.full_name()),
        false => message.full_name().to_owned(),
    };
    format!(
        "({}) returns ({})",
        side(method.is_client_streaming(), method.input()),
        side(method.is_server_streaming(), method.output())
    )
}

/// `package.Service/Method`.
pub fn method_name(method: &MethodDescriptor) -> String {
    format!("{}/{}", method.parent_service().full_name(), method.name())
}

/// What changed from `before` to `after`.
pub fn changes(before: &DescriptorPool, after: &DescriptorPool) -> ApiSchemaChanges {
    use ApiSchemaChangeKind::Changed;
    let mut out = ApiSchemaChanges::default();
    let services = |pool: &DescriptorPool| -> BTreeMap<String, _> {
        let all = pool.services().filter(|s| !is_own(s.full_name()));
        all.map(|s| (s.full_name().to_owned(), s)).collect()
    };
    out.compare(
        ApiSchemaPart::Service,
        (&services(before), &services(after)),
        |s| s.full_name().to_owned(),
        |_| false,
        |out, was, now| {
            let methods = |s: &prost_reflect::ServiceDescriptor| -> BTreeMap<String, _> {
                s.methods().map(|m| (m.name().to_owned(), m)).collect()
            };
            out.compare(
                ApiSchemaPart::Method,
                (&methods(was), &methods(now)),
                method_name,
                |_| false,
                |out, was, now| {
                    let texts = (method_text(was), method_text(now));
                    if texts.0 != texts.1 {
                        let what = (Changed, ApiSchemaPart::Method, &*method_name(now));
                        out.add(what, (Some(texts.0), Some(texts.1)), true);
                    }
                },
            );
        },
    );
    let ((messages_was, enums_was), (messages, enums)) = (reachable(before), reachable(after));
    out.compare(
        ApiSchemaPart::Type,
        (&messages_was, &messages),
        |m| m.full_name().to_owned(),
        |_| false,
        |out, was, now| {
            let fields = |m: &MessageDescriptor| -> BTreeMap<u32, FieldDescriptor> {
                m.fields().map(|f| (f.number(), f)).collect()
            };
            // Once for the message: it may have as many as fields.
            let (before, after) = (oneofs(was), oneofs(now));
            out.compare(
                ApiSchemaPart::Field,
                (&fields(was), &fields(now)),
                |f| f.full_name().to_owned(),
                FieldDescriptor::is_required,
                |out, was, now| {
                    let mut texts = (field_text(was), field_text(now));
                    if let Some([a, b]) = moved((was, &before), (now, &after)) {
                        let of = |o: Option<String>| {
                            o.map_or(String::new(), |o| format!(" in oneof {o}"))
                        };
                        texts.0 += &of(a);
                        texts.1 += &of(b);
                    }
                    if texts.0 != texts.1 {
                        let what = (Changed, ApiSchemaPart::Field, now.full_name());
                        out.add(what, (Some(texts.0), Some(texts.1)), true);
                    }
                },
            );
        },
    );
    out.compare(
        ApiSchemaPart::Type,
        (&enums_was, &enums),
        |e| e.full_name().to_owned(),
        |_| false,
        |out, was, now| {
            let values = |e: &EnumDescriptor| -> BTreeMap<String, i32> {
                e.values()
                    .map(|v| (v.name().to_owned(), v.number()))
                    .collect()
            };
            // Cut here: it goes before each value, and may be megabytes.
            let (was, now, full) = (values(was), values(now), shown(now.full_name()));
            // A value is written by its name.
            for name in was.keys().chain(now.keys()).collect::<BTreeSet<_>>() {
                let (old, new) = (was.get(name), now.get(name));
                let kind = match (old, new) {
                    (old, new) if old == new => continue,
                    (Some(_), Some(_)) => Changed,
                    (Some(_), None) => ApiSchemaChangeKind::Removed,
                    _ => ApiSchemaChangeKind::Added,
                };
                let text = |n: Option<&i32>| n.map(i32::to_string).filter(|_| kind == Changed);
                let what = (kind, ApiSchemaPart::Value, &*format!("{full}.{name}"));
                out.add(what, (text(old), text(new)), old.is_some());
            }
        },
    );
    out
}

#[cfg(test)]
mod tests {
    use super::super::proto::compile;
    use super::*;

    fn pool(text: &str) -> DescriptorPool {
        let text = format!("syntax = \"proto3\"; package p; {text}");
        compile(vec![("a.proto".into(), text)], &[]).unwrap().pool
    }

    #[test]
    fn what_a_caller_can_reach_is_compared_and_what_breaks_is_said() {
        let before = pool(
            "service S { rpc Get(A) returns (B); rpc Gone(A) returns (B); rpc Watch(A) returns (stream B); }
             message A { string id = 1; int32 old = 2; E e = 3; string moved = 4; }
             message B { A a = 1; } message Unused { int32 x = 1; }
             enum E { ZERO = 0; ONE = 1; TWO = 2; }",
        );
        assert_eq!(changes(&before, &before), ApiSchemaChanges::default());
        let after = pool(
            "service S { rpc Get(A) returns (B); rpc Watch(stream A) returns (stream B); rpc New(A) returns (B); }
             service T { rpc Get(A) returns (B); }
             message A { string id = 1; int64 old = 2; E e = 3; string renamed = 4; repeated C c = 5; }
             message B { A a = 1; } message C {}
             enum E { ZERO = 0; ONE = 3; THREE = 4; }",
        );
        let found = changes(&before, &after);
        let lines: Vec<String> = found
            .changes
            .iter()
            .map(|c| {
                let mark = if c.breaking { "!" } else { "" };
                let text = |t: &Option<String>| t.clone().unwrap_or_default();
                format!(
                    "{mark}{:?} {} {}>{}",
                    c.kind,
                    c.name,
                    text(&c.before),
                    text(&c.after)
                )
            })
            .collect();
        assert_eq!(
            lines,
            [
                "!Removed p.S/Gone >",
                "!Changed p.S/Watch (p.A) returns (stream p.B)>(stream p.A) returns (stream p.B)",
                "Added p.S/New >",
                "Added p.T >",
                "!Changed p.A.old int32 old = 2>int64 old = 2",
                "!Changed p.A.renamed string moved = 4>string renamed = 4",
                "Added p.A.c >",
                "Added p.C >",
                "!Changed p.E.ONE 1>3",
                "Added p.E.THREE >",
                "!Removed p.E.TWO >",
            ]
        );
        assert_eq!(
            (found.added, found.removed, found.changed, found.breaking),
            (5, 2, 4, 6)
        );
        assert!(!found.more);
    }

    #[test]
    fn very_many_oneofs_are_compared_soon() {
        let with = |name: &str| {
            let field = |f| format!("oneof {name}{f} {{ int32 f{f} = {f}; }}\n");
            let fields: String = (1..18_000).map(field).collect();
            pool(&format!(
                "service S {{ rpc Get(A) returns (A); }} message A {{ {fields} }}"
            ))
        };
        let (before, after) = (with("a"), with("b"));
        let started = std::time::Instant::now();
        assert_eq!(changes(&before, &after), ApiSchemaChanges::default());
        // It took minutes in a debug build when each field looked through all of them.
        let took = started.elapsed();
        assert!(took < std::time::Duration::from_secs(20), "{took:?}");
    }

    #[test]
    fn a_very_long_name_is_not_copied_for_each_value() {
        let long = "E".repeat(7_000_000);
        let with = |from: usize| {
            let values: String = (0..60_000).map(|v| format!("v{v}={};", v * from)).collect();
            pool(&format!(
                "service S {{ rpc Get(A) returns (A); }} message A {{ {long} e = 1; }} enum {long} {{ {values} }}"
            ))
        };
        let (before, after) = (with(1), with(2));
        let started = std::time::Instant::now();
        assert_eq!(changes(&before, &after).changed, 59_999);
        let took = started.elapsed();
        assert!(took < std::time::Duration::from_secs(20), "{took:?}");
    }

    #[test]
    fn a_field_that_moves_between_oneofs_breaks_and_a_new_name_of_one_does_not() {
        let with = |fields: &str| {
            pool(&format!(
                "service S {{ rpc Get(A) returns (A); }} message A {{ {fields} }}"
            ))
        };
        let texts = |a: &str, b: &str| -> Vec<(String, String)> {
            let found = changes(&with(a), &with(b));
            assert!(found.changes.iter().all(|c| c.breaking));
            let text = |c: ApiSchemaChange| (c.before.unwrap(), c.after.unwrap());
            found.changes.into_iter().map(text).collect()
        };
        let free = "int32 a = 1; int32 b = 2; int32 c = 3;";
        let one = "oneof x { int32 a = 1; int32 b = 2; } int32 c = 3;";
        let b = |t: &str| format!("int32 b = 2{t}");
        let c = |t: &str| format!("int32 c = 3{t}");
        let all = "oneof x { int32 a = 1; int32 b = 2; int32 c = 3; }";
        assert_eq!(texts(one, all), [(c(""), c(" in oneof x"))]);
        assert_eq!(texts(all, one), [(c(" in oneof x"), c(""))]);
        assert_eq!(texts(free, one).len(), 2);
        let renamed = "oneof y { int32 a = 1; int32 b = 2; } int32 c = 3;";
        assert_eq!(texts(one, renamed), []);
        let two = "oneof x { int32 a = 1; } oneof y { int32 b = 2; } int32 c = 3;";
        assert_eq!(texts(one, two), [(b(" in oneof x"), b(" in oneof y"))]);
        assert_eq!(texts(two, one), [(b(" in oneof y"), b(" in oneof x"))]);
        // `optional` is written as a oneof of its own.
        assert_eq!(texts("int32 a = 1;", "optional int32 a = 1;"), []);
    }

    #[test]
    fn a_map_counts_as_the_type_of_its_values_only() {
        let with = |value: &str| {
            let text = format!(
                "service S {{ rpc Get(A) returns (A); }} message A {{ map<string, {value}> m = 1; }}
                 message B {{ int32 x = 1; }}"
            );
            pool(&text)
        };
        let ((messages, _), _) =
            types_below([with("B").get_message_by_name("p.A").unwrap()], usize::MAX);
        assert_eq!(messages.keys().collect::<Vec<_>>(), ["p.A", "p.B"]);
        let found = changes(&with("int32"), &with("int64"));
        assert_eq!(found.changes.len(), 1, "{found:?}");
        assert_eq!(
            found.changes[0].after.as_deref(),
            Some("map<string, int64> m = 1")
        );
    }
}
