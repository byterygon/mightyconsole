//! Whether a saved query still fits the API's schema (DOC-41 §5.1): the fields, arguments, types
//! and values it names, with the place of each that is not there. Not a full validation: whether
//! two selections can be merged is left to the editor and the API.
//!
//! One pass: a fragment is looked at once, for its own type, never again where it is spread, and
//! the work of looking for what a caller must give is counted.

use std::collections::HashMap;

use async_graphql_parser::types::{
    BaseType, Directive as Used, FragmentDefinition, OperationType, Selection, SelectionSet, Type,
    VariableDefinition,
};
use async_graphql_parser::{Pos, Positioned};
use async_graphql_value::{Name, Value as Given};
use schemars::JsonSchema;
use serde::Serialize;
use ts_rs::TS;

use super::schema::{Def, Field, Kind, Schema, base, find};
use super::{MAX_DOCUMENT, at, legible, plain, scan};
use crate::tools::api::schema::proto::shown;

/// Places told of one query at most.
pub const MAX_PLACES: usize = 20;
/// Definitions of arguments and input fields looked at for one query at most.
const MAX_STEPS: usize = 2_000_000;

/// A place that does not fit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Place {
    pub line: u32,
    pub column: u32,
    /// What it names: `Order.total`, `Order.items(first)`, `Money`, `$id`.
    pub name: String,
    pub why: Why,
}

/// What is wrong there.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "ApiSchemaMisfitWhy")]
#[schemars(rename = "ApiSchemaMisfitWhy")]
pub enum Why {
    /// The schema has no such type, field, argument, value, directive or operation.
    Gone,
    /// It has to be given and is not.
    Missing,
    /// It is of another type than the one asked for.
    Type,
}

/// Where `document` does not fit `schema`, or why nobody can say.
pub fn fits(schema: &Schema, document: &str) -> Result<Vec<Place>, String> {
    if document.len() > MAX_DOCUMENT {
        return Err(format!("the document is over {} KiB", MAX_DOCUMENT / 1024));
    }
    let document = stand_ins(document);
    scan(&document, None)?;
    let read = async_graphql_parser::parse_query(legible(&document, false)?)
        .map_err(|e| format!("the document is not valid: {}", at(&e)))?;
    let mut check = Check {
        schema,
        fragments: &read.fragments,
        variables: None,
        found: Vec::new(),
        steps: 0,
    };
    for (_, operation) in read.operations.iter() {
        let word = match operation.node.ty {
            OperationType::Query => "query",
            OperationType::Mutation => "mutation",
            OperationType::Subscription => "subscription",
        };
        let Some(root) = schema.root(word) else {
            check.say(operation.pos, word, Why::Gone);
            continue;
        };
        let mut variables = HashMap::new();
        for v in &operation.node.variable_definitions {
            let name = base(&v.node.var_type.node);
            let input = |t: &Def| matches!(t.kind, Kind::Scalar | Kind::Enum | Kind::Input);
            match schema.types.get(name) {
                _ if stands_in(name) => {}
                None if !schema.has(name) => check.say(v.node.var_type.pos, name, Why::Gone),
                Some(t) if !input(t) => check.say(v.node.var_type.pos, name, Why::Type),
                _ => {}
            }
            variables.insert(v.node.name.node.as_str(), &v.node);
        }
        check.variables = Some(variables);
        check.directives(&operation.node.directives);
        check.selections(&operation.node.selection_set.node, root);
    }
    // A fragment does not know whose variables it uses.
    check.variables = None;
    for fragment in read.fragments.values() {
        let on = &fragment.node.type_condition;
        check.directives(&fragment.node.directives);
        if check.composite(&on.node.on.node, on.node.on.pos) {
            check.selections(&fragment.node.selection_set.node, &on.node.on.node);
        }
    }
    if check.steps > MAX_STEPS {
        return Err("checking it takes too long".to_owned());
    }
    check.found.sort_by_key(|p| (p.line, p.column));
    check.found.truncate(MAX_PLACES);
    Ok(check.found)
}

/// `{{name}}` is filled in when the query is sent, so it stands for anything: a name of underscores
/// of the same length, which leaves every place where it is. The number or the braces of a value
/// around it are part of it.
fn stand_ins(document: &str) -> String {
    let mut out = String::with_capacity(document.len());
    let mut rest = document;
    while let Some(from) = rest.find("{{") {
        let inner = &rest[from + 2..];
        let end = inner.find(['{', '}', '\n', '\r']);
        let end = end.filter(|end| *end > 0 && inner[*end..].starts_with("}}"));
        let Some(end) = end else {
            // The second brace may start one: `{{{name}}}`.
            out.push_str(&rest[..=from]);
            rest = &rest[from + 1..];
            continue;
        };
        out.push_str(&rest[..from]);
        rest = &inner[end + 2..];
        let mut long = inner[..end].chars().count() + 4;
        let whole = out.strip_suffix('{').map(str::trim_end);
        if whole.is_some_and(|before| before.ends_with(':')) && rest.starts_with('}') {
            (rest, long) = (&rest[1..], long + 2);
            out.pop();
        }
        while out.ends_with(|c: char| c == '-' || c.is_ascii_digit())
            || (out.ends_with('.') && out[..out.len() - 1].ends_with(|c: char| c.is_ascii_digit()))
        {
            long += 1;
            out.pop();
        }
        out.extend(std::iter::repeat_n('_', long));
    }
    out.push_str(rest);
    out
}

fn stands_in(name: &str) -> bool {
    name.contains("_____")
}

struct Check<'a> {
    schema: &'a Schema,
    fragments: &'a HashMap<Name, Positioned<FragmentDefinition>>,
    variables: Option<HashMap<&'a str, &'a VariableDefinition>>,
    found: Vec<Place>,
    steps: usize,
}

impl<'a> Check<'a> {
    fn say(&mut self, at: Pos, name: &str, why: Why) {
        // Twice as many as are told: they are put in order at the end.
        if self.found.len() < 2 * MAX_PLACES {
            self.found.push(Place {
                line: u32::try_from(at.line).unwrap_or(u32::MAX),
                column: u32::try_from(at.column).unwrap_or(u32::MAX),
                name: shown(name),
                why,
            });
        }
    }

    fn done(&self) -> bool {
        self.steps > MAX_STEPS || self.found.len() >= 2 * MAX_PLACES
    }

    /// Whether fields can be chosen of the type `name`; said when it is not there.
    fn composite(&mut self, name: &str, at: Pos) -> bool {
        let kind = self.schema.types.get(name).map(|t| t.kind);
        let ok = matches!(kind, Some(Kind::Object | Kind::Interface | Kind::Union));
        if !ok && !stands_in(name) {
            let why = if kind.is_some() { Why::Type } else { Why::Gone };
            self.say(at, name, why);
        }
        ok
    }

    /// Whether something of the type `on` can be asked for where a `parent` is. What two
    /// abstract types share is not looked at.
    fn overlaps(&self, parent: &str, on: &str) -> bool {
        let of = |name: &str| self.schema.types.get(name);
        let (Some(a), Some(b)) = (of(parent), of(on)) else {
            return true;
        };
        let within = |(name, object): (&str, &Def), (other, wide): (&str, &Def)| {
            let list = if wide.kind == Kind::Union {
                (wide, name)
            } else {
                (object, other)
            };
            list.0
                .of
                .binary_search_by(|n| n.as_str().cmp(list.1))
                .is_ok()
        };
        match (a.kind, b.kind) {
            (Kind::Object, Kind::Object) => parent == on,
            (Kind::Object, _) => within((parent, a), (on, b)),
            (_, Kind::Object) => within((on, b), (parent, a)),
            _ => true,
        }
    }

    fn selections(&mut self, set: &'a SelectionSet, parent: &str) {
        for item in &set.items {
            if self.done() {
                return;
            }
            match &item.node {
                Selection::Field(f) => {
                    self.directives(&f.node.directives);
                    self.field(f, parent);
                }
                Selection::FragmentSpread(s) => {
                    self.directives(&s.node.directives);
                    let name = &s.node.fragment_name.node;
                    match self.fragments.get(name) {
                        None if stands_in(name) => {}
                        None => self.say(s.pos, &format!("...{name}"), Why::Gone),
                        Some(f) => {
                            let on = &f.node.type_condition.node.on.node;
                            if !self.overlaps(parent, on) {
                                self.say(s.pos, &format!("...{name}"), Why::Type);
                            }
                        }
                    }
                }
                Selection::InlineFragment(i) => {
                    self.directives(&i.node.directives);
                    let on = i.node.type_condition.as_ref();
                    let on = on.map_or(parent, |c| c.node.on.node.as_str());
                    if on != parent {
                        if !self.composite(on, i.pos) {
                            continue;
                        }
                        if !self.overlaps(parent, on) {
                            self.say(i.pos, &format!("... on {on}"), Why::Type);
                            continue;
                        }
                    }
                    self.selections(&i.node.selection_set.node, on);
                }
            }
        }
    }

    fn field(&mut self, f: &'a Positioned<async_graphql_parser::types::Field>, parent: &str) {
        let name = f.node.name.node.as_str();
        let schema = self.schema;
        // `__typename`, `__schema` and `__type` are the language's own.
        if stands_in(name) || matches!(name, "__typename" | "__schema" | "__type") {
            return;
        }
        let of = schema.types.get(parent);
        let Some(def) = of.and_then(|t| find(&t.fields, name)) else {
            return self.say(f.node.name.pos, &format!("{parent}.{name}"), Why::Gone);
        };
        let whole = || format!("{parent}.{name}");
        self.given(&f.node.arguments, &def.args, f.pos, &|a| {
            format!("{}({a})", whole())
        });
        let ty = base(&def.ty);
        let below = &f.node.selection_set;
        let kind = schema.types.get(ty).map(|t| t.kind);
        let has_fields = matches!(kind, Some(Kind::Object | Kind::Interface | Kind::Union));
        match (has_fields, below.node.items.is_empty()) {
            (true, false) => self.selections(&below.node, ty),
            (false, true) => {}
            _ => self.say(f.node.name.pos, &whole(), Why::Type),
        }
    }

    fn directives(&mut self, used: &'a [Positioned<Used>]) {
        for d in used {
            let name = d.node.name.node.as_str();
            // The language's own.
            if matches!(name, "skip" | "include") || stands_in(name) {
                continue;
            }
            match self.schema.directives.get(name) {
                None => self.say(d.pos, &format!("@{name}"), Why::Gone),
                Some(def) => self.given(&d.node.arguments, &def.args, d.pos, &|a| {
                    format!("@{name}({a})")
                }),
            }
        }
    }

    /// The arguments `given` where `defs` can be.
    fn given(
        &mut self,
        given: &'a [(Positioned<Name>, Positioned<Given>)],
        defs: &'a [Field],
        pos: Pos,
        name: &dyn Fn(&str) -> String,
    ) {
        let mut required = 0;
        for (arg, value) in given {
            match find(defs, &arg.node) {
                None if stands_in(&arg.node) => return,
                None => self.say(arg.pos, &name(&arg.node), Why::Gone),
                Some(def) => {
                    required += usize::from(def.required());
                    self.value(
                        &value.node,
                        &def.ty,
                        def.default.is_some(),
                        value.pos,
                        &|| name(&arg.node),
                    );
                }
            }
        }
        let has = |n: &str| given.iter().any(|(arg, _)| arg.node == *n);
        self.missing(defs, required, pos, name, (given.len(), &has));
    }

    /// Says what of `defs` has to be given and is not; `required` are.
    fn missing(
        &mut self,
        defs: &'a [Field],
        required: usize,
        pos: Pos,
        name: &dyn Fn(&str) -> String,
        (given, has): (usize, &dyn Fn(&str) -> bool),
    ) {
        self.steps += defs.len();
        if self.steps > MAX_STEPS || defs.iter().filter(|d| d.required()).count() == required {
            return;
        }
        for def in defs.iter().filter(|d| d.required()) {
            // `has` goes through what is given.
            self.steps += given;
            if self.done() {
                return;
            }
            if !has(&def.name) {
                self.say(pos, &name(&def.name), Why::Missing);
            }
        }
    }

    fn value(
        &mut self,
        value: &'a Given,
        ty: &'a Type,
        default: bool,
        pos: Pos,
        name: &dyn Fn() -> String,
    ) {
        if let Given::Variable(v) = value {
            let Some(all) = &self.variables else {
                return;
            };
            match all.get(v.as_str()) {
                _ if stands_in(v) => {}
                None => self.say(pos, &format!("${v}"), Why::Gone),
                Some(def) if stands_in(base(&def.var_type.node)) => {}
                Some(def) => {
                    let own = &def.var_type.node;
                    let set = def.default_value.as_ref();
                    let set = set.is_some_and(|d| d.node != async_graphql_value::ConstValue::Null);
                    let null = own.nullable && !ty.nullable && !set && !default;
                    if null || !same(&own.base, &ty.base) {
                        self.say(pos, &format!("${v}"), Why::Type);
                    }
                }
            }
            return;
        }
        if matches!(value, Given::Enum(n) if stands_in(n)) {
            return;
        }
        if matches!(value, Given::Null) {
            if !ty.nullable {
                self.say(pos, &name(), Why::Type);
            }
            return;
        }
        let of = match &ty.base {
            BaseType::List(inner) => {
                match value {
                    Given::List(all) => {
                        for one in all {
                            self.value(one, inner, false, pos, name);
                        }
                    }
                    // One alone is a list of one.
                    one => self.value(one, inner, false, pos, name),
                }
                return;
            }
            BaseType::Named(of) => of,
        };
        let schema = self.schema;
        let ok = match (schema.types.get(of), value) {
            (None, value) => match (of.as_str(), value) {
                ("Int", Given::Number(n)) => n.is_i64() || n.is_u64(),
                ("ID", Given::Number(n)) => n.is_i64() || n.is_u64(),
                ("Float", Given::Number(_)) => true,
                ("String" | "ID", Given::String(_)) => true,
                ("Boolean", Given::Boolean(_)) => true,
                _ => false,
            },
            (Some(t), Given::Enum(n)) if t.kind == Kind::Enum => {
                let n = plain(n);
                if find(&t.values, &n).is_none() {
                    self.say(pos, &format!("{of}.{n}"), Why::Gone);
                }
                true
            }
            (Some(t), Given::Object(given)) if t.kind == Kind::Input => {
                let whole = |field: &str| format!("{of}.{field}");
                let mut required = 0;
                for (field, value) in given {
                    match find(&t.fields, field) {
                        None if stands_in(field) => return,
                        None => self.say(pos, &whole(field), Why::Gone),
                        Some(def) => {
                            required += usize::from(def.required());
                            let set = def.default.is_some();
                            self.value(value, &def.ty, set, pos, &|| whole(field));
                        }
                    }
                }
                self.missing(
                    &t.fields,
                    required,
                    pos,
                    &whole,
                    (1, &|n| given.contains_key(n)),
                );
                true
            }
            // Any value may be one of a scalar of the API's own.
            (Some(t), _) => t.kind == Kind::Scalar,
        };
        if !ok {
            self.say(pos, &name(), Why::Type);
        }
    }
}

/// Whether a variable's type can be given where `place` is; whether it may be null is looked at
/// where it is used.
fn same(own: &BaseType, place: &BaseType) -> bool {
    match (own, place) {
        (BaseType::Named(a), BaseType::Named(b)) => a == b,
        (BaseType::List(a), BaseType::List(b)) => {
            (!a.nullable || b.nullable) && same(&a.base, &b.base)
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use std::time::Instant;

    use super::*;
    use crate::tools::api::graphql::schema::from_sdl;

    fn shop() -> Schema {
        from_sdl(
            r#"
            type Query { order(id: ID!, by: Sort, first: Int! = 1): Order find(ids: [ID!]!): [Thing] node: Node }
            type Order implements Node { id: ID! total: Money items(state: State!): [Item!] }
            type Item { name: String }
            type Alone { a: Int }
            interface Node { id: ID! }
            union Thing = Order | Item
            scalar Money
            enum State { NEW OLD nullable }
            input Sort { up: Boolean! by: [Int] deep: Sort }
            directive @cached(for: Int!) on FIELD
            "#,
        )
        .unwrap()
    }

    fn places(document: &str) -> Vec<(u32, String, Why)> {
        let found = fits(&shop(), document).unwrap();
        found.into_iter().map(|p| (p.line, p.name, p.why)).collect()
    }

    #[test]
    fn a_query_that_fits_has_no_places() {
        for document in [
            "{ order(id: 1) { id total __typename items(state: NEW) { name } } }",
            "query A($id: ID!, $s: State!, $u: Boolean!) { order(id: $id, by: { up: $u, by: 1 }) { \
             ...O } } fragment O on Order { items(state: $s) { name } }",
            "query A($n: Int, $s: Sort = null) { order(id: \"a\", first: $n, by: $s) { id } }",
            "query A($id: ID = 1) { order(id: $id) { id @cached(for: 2) @skip(if: true) } }",
            "query A($ids: [ID!]!) { find(ids: $ids) { ... on Order { id } ... on Item { name } } \
             a: find(ids: 1) { ... on Node { id } } node { ... on Order { total } } }",
            "{ __schema { types { name } } }",
            // What is filled in later.
            "{ order(id: {{id}}, by: {{sort}}) { {{field}} ...{{more}} id } }",
            "query { order(id: \"{{id}}\") { items(state: {{ $state }}) { name } } }",
            "query A($id: {{type}}, $s: [ {{a}} ]!) { order(id: $id, by: $s) { id_{{suffix}} } }",
            "{ order(id: 1, first: {{n}}0) { id } a: order(id: -{{n}}, first: 1.{{n}}) { id } }",
            "{ order(id: 1{{n}}, by: {{{sort}}}) {{{fields}}} node { ...{{more}} } }",
            // What the parser does not take as it is.
            "query A($s: State ! , $i: [ ID ! ] !) { find(ids: $i) { ... on Order { \
             items(state: $s) { name } b: items(state: nullable) { name } } } }",
        ] {
            assert_eq!(places(document), [], "{document}");
        }
    }

    #[test]
    fn each_place_that_does_not_fit_is_named_with_its_line() {
        use Why::{Gone, Missing, Type};
        for (document, name, why) in [
            ("{\n order(id: 1) {\n gone } }", "Order.gone", Gone),
            ("{ order(id: 1)\n {\n id(a: 1) } }", "Order.id(a)", Gone),
            ("{\n\n order { id } }", "Query.order(id)", Missing),
            ("{\n\n order(id: 1) }", "Query.order", Type),
            ("{ order(id: 1) {\n\n id { a } } }", "Order.id", Type),
            (
                "{ order(id: 1) {\n\n items(state: LATE) { name } } }",
                "State.LATE",
                Gone,
            ),
            (
                "{ order(id: 1) {\n\n items(state: nulls) { name } } }",
                "State.nulls",
                Gone,
            ),
            (
                "{ order(id: 1) {\n\n items(state: 1) { name } } }",
                "Order.items(state)",
                Type,
            ),
            ("{\n\n order(id: null) { id } }", "Query.order(id)", Type),
            ("{\n\n order(id: 1.5) { id } }", "Query.order(id)", Type),
            (
                "{\n\n order(id: 1, by: { by: 1 }) { id } }",
                "Sort.up",
                Missing,
            ),
            (
                "{\n\n order(id: 1, by: { up: true, x: 1 }) { id } }",
                "Sort.x",
                Gone,
            ),
            (
                "{\n\n order(id: 1, by: { up: true, deep: 1 }) { id } }",
                "Sort.deep",
                Type,
            ),
            (
                "query A($a: String!) {\n\n order(id: $a) { id } }",
                "$a",
                Type,
            ),
            ("query A($a: ID) {\n\n order(id: $a) { id } }", "$a", Type),
            (
                "query A($a: [ID]!) {\n\n find(ids: $a) { __typename } }",
                "$a",
                Type,
            ),
            ("query A {\n\n order(id: $a) { id } }", "$a", Gone),
            ("query A(\n\n $a: Gone) { node { id } }", "Gone", Gone),
            ("query A(\n\n $a: Item) { node { id } }", "Item", Type),
            (
                "{ find(ids: 1) {\n\n ... on Alone { a } } }",
                "... on Alone",
                Type,
            ),
            ("{ find(ids: 1) {\n\n ... on Gone { a } } }", "Gone", Gone),
            ("{ find(ids: 1) {\n\n id } }", "Thing.id", Gone),
            (
                "{ find(ids: 1) {\n\n ...F } } fragment F on Alone { a }",
                "...F",
                Type,
            ),
            ("{ node {\n\n ...G } }", "...G", Gone),
            (
                "{ node { id } } fragment F\n\n on State { a }",
                "State",
                Type,
            ),
            ("{ node {\n\n id @gone } }", "@gone", Gone),
            ("{ node {\n\n id @cached } }", "@cached(for)", Missing),
            ("\n\nmutation { a }", "mutation", Gone),
        ] {
            let found = places(document);
            assert_eq!(found.len(), 1, "{document}: {found:?}");
            assert_eq!((&*found[0].1, found[0].2), (name, why), "{document}");
            assert!((2..=3).contains(&found[0].0), "{document}: {found:?}");
        }
        let many = format!("{{ {} }}", "a b\n".repeat(500));
        assert_eq!(places(&many).len(), MAX_PLACES);
        for unread in ["{ a", "", "type A { a: Int }"] {
            assert!(fits(&shop(), unread).is_err(), "{unread}");
        }
    }

    #[test]
    fn a_hostile_query_or_schema_ends_in_time() {
        let args: String = (0..100_000).map(|n| format!("a{n}: I! ")).collect();
        let fields = args.replace("I!", "Int!");
        let schema = format!("type Query {{ f({args}): Query g: Query }} input I {{ {fields} }}");
        let schema = from_sdl(&schema).unwrap();
        let spreads =
            (0..8_000).map(|n| format!("fragment F{n} on Query {{ ...F{} ...F{n} }}", n / 2));
        for document in [
            format!("{{ {} }}", "f(a1:{}) ".repeat(25_000)),
            format!("{{ f(a1:[{}]) }}", "{},".repeat(80_000)),
            format!("{{ ...F1 }} {}", spreads.collect::<String>()),
            format!("{{ {} {} }}", "g { ".repeat(60), "}".repeat(60)),
        ] {
            let from = Instant::now();
            let _ = fits(&schema, &document);
            assert!(from.elapsed().as_secs() < 20, "{:?}", from.elapsed());
        }
    }
}
