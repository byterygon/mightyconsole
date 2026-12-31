//! What changed between two versions of a GraphQL API's schema, and what of it breaks a caller
//! (DOC-41 §5.1): something a query may name is gone, something has to be given that did not, or a
//! type no longer fits where it was used.

use std::collections::BTreeMap;

use async_graphql_parser::types::{BaseType, Type};

use super::schema::{Def, Directive, Field, Kind, Named, ROOTS, Schema};
use crate::tools::api::schema::changes::{
    ApiSchemaChangeKind::{self, Changed},
    ApiSchemaChanges, ApiSchemaPart,
};

/// What changed from `before` to `after`.
pub fn changes(before: &Schema, after: &Schema) -> ApiSchemaChanges {
    let mut out = ApiSchemaChanges::default();
    let roots = |s: &Schema| -> BTreeMap<&'static str, String> {
        let all = ROOTS.into_iter().zip(&s.roots);
        all.filter_map(|(word, name)| Some((word, name.as_ref()?.to_string())))
            .collect()
    };
    let (was, now) = (roots(before), roots(after));
    for word in ROOTS {
        // One that is new or gone is a type that is new or gone too, unless only `schema` says so.
        if was.get(word) != now.get(word) {
            let text = |of: &BTreeMap<_, String>| of.get(word).cloned();
            let what = (Changed, ApiSchemaPart::Operation, word);
            out.add(what, (text(&was), text(&now)), was.contains_key(word));
        }
    }
    out.compare(
        ApiSchemaPart::Type,
        (&keyed(&before.types), &keyed(&after.types)),
        |(name, _)| (*name).to_owned(),
        |_| false,
        |out, (name, was), (_, now)| def(out, name, was, now),
    );
    out.compare(
        ApiSchemaPart::Directive,
        (&keyed(&before.directives), &keyed(&after.directives)),
        |(name, _)| format!("@{name}"),
        |_| false,
        |out, (name, was), (_, now)| directive(out, name, was, now),
    );
    out
}

/// `all` by name, each with its name.
fn keyed<T>(all: &BTreeMap<async_graphql_value::Name, T>) -> BTreeMap<&str, (&str, &T)> {
    all.iter()
        .map(|(n, t)| (n.as_str(), (n.as_str(), t)))
        .collect()
}

fn by_name<T: Named>(all: &[T]) -> BTreeMap<&str, &T> {
    all.iter().map(|one| (one.name(), one)).collect()
}

fn def(out: &mut ApiSchemaChanges, name: &str, was: &Def, now: &Def) {
    if was.kind != now.kind {
        let texts = (was.kind.word().to_owned(), now.kind.word().to_owned());
        let what = (Changed, ApiSchemaPart::Type, name);
        return out.add(what, (Some(texts.0), Some(texts.1)), true);
    }
    if was.one_of != now.one_of {
        let text = |one: bool| Some(if one { "@oneOf" } else { "" }.to_owned());
        let what = (Changed, ApiSchemaPart::Type, name);
        out.add(what, (text(was.one_of), text(now.one_of)), now.one_of);
    }
    out.compare(
        ApiSchemaPart::Member,
        (&members(was), &members(now)),
        |member| format!("{name}.{member}"),
        |_| false,
        |_, _, _| {},
    );
    let input = was.kind == Kind::Input;
    let part = ApiSchemaPart::Field;
    fields(out, part, (&was.fields, &now.fields), input, &|f| {
        format!("{name}.{f}")
    });
    out.compare(
        ApiSchemaPart::Value,
        (&by_name(&was.values), &by_name(&now.values)),
        |v| format!("{name}.{}", v.name),
        |_| false,
        |out, was, now| {
            let texts = [was, now].map(|v| with_mark(v.name.to_string(), v.deprecated.is_some()));
            let what = (
                Changed,
                ApiSchemaPart::Value,
                &*format!("{name}.{}", now.name),
            );
            differ(out, what, texts, false);
        },
    );
}

/// The interfaces a type has, or the members of a union.
fn members(d: &Def) -> BTreeMap<&str, &str> {
    d.of.iter().map(|n| (n.as_str(), n.as_str())).collect()
}

fn directive(out: &mut ApiSchemaChanges, name: &str, was: &Directive, now: &Directive) {
    let text = |d: &Directive| {
        let again = if d.repeatable { "repeatable " } else { "" };
        format!("{again}on {}", d.locations.join(" | "))
    };
    let gone = was.locations.iter().any(|l| !now.locations.contains(l));
    let whole = format!("@{name}");
    let what = (Changed, ApiSchemaPart::Directive, &*whole);
    let breaks = gone || (was.repeatable && !now.repeatable);
    differ(out, what, [text(was), text(now)], breaks);
    let part = ApiSchemaPart::Argument;
    fields(out, part, (&was.args, &now.args), true, &|a| {
        format!("{whole}({a})")
    });
}

/// Fields or arguments; `input`: a caller gives them.
fn fields(
    out: &mut ApiSchemaChanges,
    part: ApiSchemaPart,
    (was, now): (&[Field], &[Field]),
    input: bool,
    name: &dyn Fn(&str) -> String,
) {
    out.compare(
        part,
        (&by_name(was), &by_name(now)),
        |f| name(&f.name),
        |f| input && f.required(),
        |out, was, now| {
            let whole = name(&now.name);
            let fits = match input {
                true => fits(&now.ty, &was.ty) && (was.required() || !now.required()),
                false => fits(&was.ty, &now.ty),
            };
            differ(out, (Changed, part, &whole), [text(was), text(now)], !fits);
            let args = (&*was.args, &*now.args);
            fields(out, ApiSchemaPart::Argument, args, true, &|a| {
                format!("{whole}({a})")
            });
        },
    );
}

fn differ(
    out: &mut ApiSchemaChanges,
    what: (ApiSchemaChangeKind, ApiSchemaPart, &str),
    [was, now]: [String; 2],
    breaks: bool,
) {
    if was != now {
        out.add(what, (Some(was), Some(now)), breaks);
    }
}

fn text(f: &Field) -> String {
    let default = f.default.as_ref();
    let default = default.map_or(String::new(), |d| format!(" = {d}"));
    with_mark(format!("{}{default}", f.ty), f.deprecated.is_some())
}

fn with_mark(text: String, deprecated: bool) -> String {
    text + if deprecated { " @deprecated" } else { "" }
}

/// Whether a value of the type `now` can be where one of `was` is expected: it may be null only
/// where that may be.
fn fits(was: &Type, now: &Type) -> bool {
    let null = was.nullable || !now.nullable;
    null && match (&was.base, &now.base) {
        (BaseType::Named(a), BaseType::Named(b)) => a == b,
        (BaseType::List(a), BaseType::List(b)) => fits(a, b),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::api::graphql::schema::from_sdl;

    /// `(kind, part, name, breaking)` of what changed when `was` becomes `now`.
    fn found(was: &str, now: &str) -> Vec<(ApiSchemaChangeKind, ApiSchemaPart, String, bool)> {
        let read = |text: &str| from_sdl(&format!("type Query {{ q: Int }} {text}")).unwrap();
        let out = changes(&read(was), &read(now));
        let counted = out.added + out.removed + out.changed;
        assert_eq!(counted as usize, out.changes.len());
        let one = |c: crate::tools::api::schema::changes::ApiSchemaChange| {
            (c.kind, c.part, c.name, c.breaking)
        };
        out.changes.into_iter().map(one).collect()
    }

    #[test]
    fn what_breaks_a_query_is_told_from_what_does_not() {
        use ApiSchemaChangeKind::{Added, Removed};
        use ApiSchemaPart::{Argument, Directive, Field, Member, Operation, Type, Value};
        let cases = [
            ("type A { a: Int }", "", Removed, Type, "A", true),
            ("", "type A { a: Int }", Added, Type, "A", false),
            (
                "type A { a: Int }",
                "input A { a: Int }",
                Changed,
                Type,
                "A",
                true,
            ),
            (
                "type A { a: Int b: Int }",
                "type A { a: Int }",
                Removed,
                Field,
                "A.b",
                true,
            ),
            (
                "type A { a: Int }",
                "type A { a: Int b: Int! }",
                Added,
                Field,
                "A.b",
                false,
            ),
            (
                "type A { a: Int }",
                "type A { a: Int! }",
                Changed,
                Field,
                "A.a",
                false,
            ),
            (
                "type A { a: Int! }",
                "type A { a: Int }",
                Changed,
                Field,
                "A.a",
                true,
            ),
            (
                "type A { a: [Int] }",
                "type A { a: [Int!]! }",
                Changed,
                Field,
                "A.a",
                false,
            ),
            (
                "type A { a: [Int] }",
                "type A { a: Int }",
                Changed,
                Field,
                "A.a",
                true,
            ),
            (
                "type A { a: Int }",
                "type A { a: Int @deprecated }",
                Changed,
                Field,
                "A.a",
                false,
            ),
            (
                "input A { a: Int! }",
                "input A { a: Int }",
                Changed,
                Field,
                "A.a",
                false,
            ),
            (
                "input A { a: Int }",
                "input A { a: Int! }",
                Changed,
                Field,
                "A.a",
                true,
            ),
            (
                "input A { a: Int! = 1 }",
                "input A { a: Int! }",
                Changed,
                Field,
                "A.a",
                true,
            ),
            (
                "input A { a: Int = 1 }",
                "input A { a: Int = 2 }",
                Changed,
                Field,
                "A.a",
                false,
            ),
            (
                "input A { a: Int }",
                "input A { a: Int b: Int! }",
                Added,
                Field,
                "A.b",
                true,
            ),
            (
                "input A { a: Int }",
                "input A { a: Int b: Int! = 1 }",
                Added,
                Field,
                "A.b",
                false,
            ),
            (
                "input A { a: Int }",
                "input A @oneOf { a: Int }",
                Changed,
                Type,
                "A",
                true,
            ),
            (
                "type A { a: Int }",
                "type A { a(b: Int): Int }",
                Added,
                Argument,
                "A.a(b)",
                false,
            ),
            (
                "type A { a: Int }",
                "type A { a(b: Int!): Int }",
                Added,
                Argument,
                "A.a(b)",
                true,
            ),
            (
                "type A { a(b: Int): Int }",
                "type A { a: Int }",
                Removed,
                Argument,
                "A.a(b)",
                true,
            ),
            (
                "type A { a(b: Int): Int }",
                "type A { a(b: ID): Int }",
                Changed,
                Argument,
                "A.a(b)",
                true,
            ),
            (
                "enum E { A B }",
                "enum E { A }",
                Removed,
                Value,
                "E.B",
                true,
            ),
            ("enum E { A }", "enum E { A B }", Added, Value, "E.B", false),
            (
                "enum E { A }",
                "enum E { A @deprecated }",
                Changed,
                Value,
                "E.A",
                false,
            ),
            (
                "union U = Query | Query",
                "union U",
                Removed,
                Member,
                "U.Query",
                true,
            ),
            (
                "union U",
                "union U = Query",
                Added,
                Member,
                "U.Query",
                false,
            ),
            ("directive @d on FIELD", "", Removed, Directive, "@d", true),
            (
                "directive @d on FIELD | QUERY",
                "directive @d on FIELD",
                Changed,
                Directive,
                "@d",
                true,
            ),
            (
                "directive @d on FIELD",
                "directive @d(a: Int!) on FIELD",
                Added,
                Argument,
                "@d(a)",
                true,
            ),
            (
                "schema { query: Query mutation: Query }",
                "schema { query: Query }",
                Changed,
                Operation,
                "mutation",
                true,
            ),
        ];
        for (was, now, kind, part, name, breaking) in cases {
            let found = found(was, now);
            assert_eq!(
                found,
                [(kind, part, name.to_owned(), breaking)],
                "{was} -> {now}"
            );
        }
        // Words about a thing change nothing for a caller.
        assert_eq!(
            found("type A { a: Int }", "\"x\" type A { \"y\" a: Int }"),
            []
        );
    }
}
