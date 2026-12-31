//! The schema of a GraphQL API (DOC-41 §5.1): an uploaded SDL file, or the JSON of an introspection
//! (uploaded too, or as the API answered). Kept as one SDL text in a fixed order, so the same
//! schema gives the same bytes: types, their fields and their arguments by name.
//!
//! Both come from outside. The parser makes some hundred bytes of a short word, so the words are
//! counted before it runs, and [`scan`] bounds the nesting it goes down by recursion. A name is
//! shared, never copied for each place that uses it, and everything is looked up by search.
//! CPU work for a blocking thread.

use std::collections::BTreeMap;
use std::fmt::Write as _;

use async_graphql_parser::Positioned;
use async_graphql_parser::types::{
    BaseType, ConstDirective, DirectiveLocation, FieldDefinition, InputValueDefinition, Type,
    TypeKind, TypeSystemDefinition,
};
use async_graphql_value::{ConstValue, Name};
use serde::Deserialize;

use super::{at, legible, plain, scan};
use crate::tools::api::schema::proto::shown;

/// A schema's file, its introspection and its kept text at most (§9).
pub const MAX_BYTES: usize = 32 * 1024 * 1024;
/// Words, strings and marks of an SDL text at most: a large public API has some hundred thousand.
const MAX_WORDS: usize = 1_000_000;
/// Objects in an introspection's JSON at most.
const MAX_OBJECTS: usize = 1_000_000;

/// The scalars every schema has without saying so.
pub const BUILT_IN: [&str; 5] = ["Boolean", "Float", "ID", "Int", "String"];
/// The directives every schema has.
const KNOWN: [&str; 5] = ["deprecated", "include", "oneOf", "skip", "specifiedBy"];
const LOCATIONS: [&str; 19] = [
    "ARGUMENT_DEFINITION",
    "ENUM",
    "ENUM_VALUE",
    "FIELD",
    "FIELD_DEFINITION",
    "FRAGMENT_DEFINITION",
    "FRAGMENT_SPREAD",
    "INLINE_FRAGMENT",
    "INPUT_FIELD_DEFINITION",
    "INPUT_OBJECT",
    "INTERFACE",
    "MUTATION",
    "OBJECT",
    "QUERY",
    "SCALAR",
    "SCHEMA",
    "SUBSCRIPTION",
    "UNION",
    "VARIABLE_DEFINITION",
];
/// The operations, as [`Schema::roots`] has their types.
pub const ROOTS: [&str; 3] = ["query", "mutation", "subscription"];

/// Why a text makes no schema.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Bad {
    pub line: Option<u32>,
    pub message: String,
}

fn bad(line: u32, message: impl AsRef<str>) -> Bad {
    Bad {
        line: (line > 0).then_some(line),
        message: shown(message.as_ref()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Scalar,
    Object,
    Interface,
    Union,
    Enum,
    Input,
}

impl Kind {
    /// As SDL writes it.
    pub fn word(self) -> &'static str {
        match self {
            Kind::Scalar => "scalar",
            Kind::Object => "type",
            Kind::Interface => "interface",
            Kind::Union => "union",
            Kind::Enum => "enum",
            Kind::Input => "input",
        }
    }
}

#[derive(Debug, Clone)]
pub struct Def {
    pub kind: Kind,
    pub about: Option<String>,
    /// The interfaces it has, or the members of a union. By name, as the two below.
    pub of: Vec<Name>,
    pub fields: Vec<Field>,
    /// Of an enumeration.
    pub values: Vec<Value>,
    /// Exactly one field of the input object may be given.
    pub one_of: bool,
    /// The address of a scalar's description.
    pub specified_by: Option<String>,
    line: u32,
}

/// A field, an argument or a field of an input object.
#[derive(Debug, Clone)]
pub struct Field {
    pub name: Name,
    pub about: Option<String>,
    pub args: Vec<Field>,
    pub ty: Type,
    pub default: Option<String>,
    pub deprecated: Option<String>,
    line: u32,
}

impl Field {
    /// Whether a caller has to give it.
    pub fn required(&self) -> bool {
        !self.ty.nullable && self.default.is_none()
    }
}

#[derive(Debug, Clone)]
pub struct Value {
    pub name: Name,
    pub about: Option<String>,
    pub deprecated: Option<String>,
    line: u32,
}

#[derive(Debug, Clone)]
pub struct Directive {
    pub about: Option<String>,
    pub args: Vec<Field>,
    pub repeatable: bool,
    pub locations: Vec<&'static str>,
}

#[derive(Debug, Clone, Default)]
pub struct Schema {
    /// The types of [`ROOTS`].
    pub roots: [Option<Name>; 3],
    pub types: BTreeMap<Name, Def>,
    pub directives: BTreeMap<Name, Directive>,
}

/// What has a name, and the line that says it.
pub trait Named {
    fn name(&self) -> &str;
    fn line(&self) -> u32;
}

impl Named for Field {
    fn name(&self) -> &str {
        &self.name
    }
    fn line(&self) -> u32 {
        self.line
    }
}

impl Named for Value {
    fn name(&self) -> &str {
        &self.name
    }
    fn line(&self) -> u32 {
        self.line
    }
}

/// The one called `name` of a sorted list.
pub fn find<'a, T: Named>(all: &'a [T], name: &str) -> Option<&'a T> {
    let at = all.binary_search_by(|one| one.name().cmp(name)).ok()?;
    all.get(at)
}

/// The name at the end of a type, without its lists and marks.
pub fn base(ty: &Type) -> &Name {
    let mut at = &ty.base;
    loop {
        match at {
            BaseType::Named(name) => return name,
            BaseType::List(inner) => at = &inner.base,
        }
    }
}

/// Reads a file: an introspection's JSON when it is an object, else SDL.
pub fn read(text: &str) -> Result<Schema, Bad> {
    let text = text.trim_start_matches('\u{feff}');
    match text.trim_start().starts_with('{') {
        true => from_introspection(text.as_bytes()),
        // As what is kept is read: it can be larger than the text it was made of.
        false => kept(&from_sdl(text)?),
    }
}

/// `schema` read again from the text that is kept of it: what cannot be read later is refused now.
fn kept(schema: &Schema) -> Result<Schema, Bad> {
    from_sdl(&schema.sdl()).map_err(|e| Bad { line: None, ..e })
}

// SDL --------------------------------------------------------------------------------------------

/// Reads SDL. `extend` adds to what it names; directives other than the known ones are left out of
/// what is kept, as an introspection leaves them out too.
pub fn from_sdl(text: &str) -> Result<Schema, Bad> {
    if text.len() > MAX_BYTES {
        return Err(bad(
            0,
            format!("the schema is over {} MiB", MAX_BYTES >> 20),
        ));
    }
    if scan(text, None).map_err(|e| bad(0, e))? > MAX_WORDS {
        return Err(bad(0, "the schema declares too much"));
    }
    let text = legible(text, true).map_err(|e| bad(0, e))?;
    let document = async_graphql_parser::parse_schema(text).map_err(|e| {
        let line = e.positions().next().map_or(0, |p| line_of(p.line));
        bad(line, format!("not a GraphQL schema: {}", at(&e)))
    })?;
    let mut out = Schema::default();
    let mut said = false;
    let mut declared: BTreeMap<Name, bool> = BTreeMap::new();
    for definition in document.definitions {
        match definition {
            TypeSystemDefinition::Schema(s) => {
                let line = line_of(s.pos.line);
                let s = s.node;
                if !s.extend && std::mem::replace(&mut said, true) {
                    return Err(bad(line, "the schema is declared twice"));
                }
                let given = [s.query, s.mutation, s.subscription];
                for ((root, given), word) in out.roots.iter_mut().zip(given).zip(ROOTS) {
                    if let Some(given) = given
                        && root.replace(given.node).is_some()
                    {
                        return Err(bad(line, format!("{word} is declared twice")));
                    }
                }
            }
            TypeSystemDefinition::Directive(d) => {
                // A definition starts at its description: the line of its name says more.
                let d = d.node;
                let line = line_of(d.name.pos.line);
                let name = d.name.node;
                let made = Directive {
                    about: d.description.map(|t| t.node),
                    args: inputs(d.arguments)?,
                    repeatable: d.is_repeatable,
                    locations: places(d.locations.iter().map(|l| screaming(l.node))),
                };
                if KNOWN.contains(&name.as_str()) {
                    continue;
                }
                if out.directives.contains_key(&name) {
                    return Err(bad(line, format!("@{name} is declared twice")));
                }
                out.directives.insert(name, made);
            }
            TypeSystemDefinition::Type(t) => {
                let t = t.node;
                let line = line_of(t.name.pos.line);
                let name = t.name.node;
                if BUILT_IN.contains(&name.as_str()) || name.starts_with("__") {
                    continue;
                }
                let first = declared.entry(name.clone()).or_default();
                if !t.extend && std::mem::replace(first, true) {
                    return Err(bad(line, format!("{name} is declared twice")));
                }
                let mut made = def(t.kind, &t.directives, line)?;
                made.about = t.description.map(|t| t.node);
                match out.types.get_mut(&name) {
                    None => {
                        out.types.insert(name, made);
                    }
                    Some(old) if old.kind != made.kind => {
                        let (a, b) = (old.kind.word(), made.kind.word());
                        return Err(bad(line, format!("{name} is a {a} and a {b}")));
                    }
                    Some(old) => {
                        old.about = old.about.take().or(made.about);
                        old.of.append(&mut made.of);
                        old.fields.append(&mut made.fields);
                        old.values.append(&mut made.values);
                        old.one_of |= made.one_of;
                        old.specified_by = old.specified_by.take().or(made.specified_by);
                    }
                }
            }
        }
    }
    if !said {
        for (root, name) in out
            .roots
            .iter_mut()
            .zip(["Query", "Mutation", "Subscription"])
        {
            let found = out.types.get_key_value(name);
            let found = found.filter(|(_, t)| t.kind == Kind::Object);
            *root = root.take().or_else(|| found.map(|(name, _)| name.clone()));
        }
    }
    out.settle()?;
    Ok(out)
}

fn line_of(line: usize) -> u32 {
    u32::try_from(line).unwrap_or(0)
}

/// `FieldDefinition` as SDL writes it: `FIELD_DEFINITION`.
fn screaming(location: DirectiveLocation) -> String {
    let mut out = String::new();
    for c in format!("{location:?}").chars() {
        if c.is_ascii_uppercase() && !out.is_empty() {
            out.push('_');
        }
        out.push(c.to_ascii_uppercase());
    }
    out
}

/// The locations known by name, in order, each once.
fn places(given: impl Iterator<Item = String>) -> Vec<&'static str> {
    let known = |g: String| LOCATIONS.iter().position(|l| *l == g);
    let mut seen = [false; LOCATIONS.len()];
    for at in given.filter_map(known) {
        seen[at] = true;
    }
    let all = LOCATIONS.into_iter().zip(seen);
    all.filter(|(_, seen)| *seen).map(|(l, _)| l).collect()
}

/// The text a known directive has as `argument`; `None` without the directive.
fn text_of(
    of: &[Positioned<ConstDirective>],
    name: &str,
    argument: &str,
    otherwise: &str,
) -> Option<String> {
    let found = of.iter().find(|d| d.node.name.node == *name)?;
    Some(match found.node.get_argument(argument).map(|v| &v.node) {
        Some(ConstValue::String(text)) => text.clone(),
        _ => otherwise.to_owned(),
    })
}

const NO_REASON: &str = "No longer supported";

fn deprecated(of: &[Positioned<ConstDirective>]) -> Option<String> {
    text_of(of, "deprecated", "reason", NO_REASON)
}

fn def(kind: TypeKind, on: &[Positioned<ConstDirective>], line: u32) -> Result<Def, Bad> {
    let mut out = Def {
        kind: Kind::Scalar,
        about: None,
        of: Vec::new(),
        fields: Vec::new(),
        values: Vec::new(),
        one_of: false,
        specified_by: None,
        line,
    };
    let names = |all: Vec<Positioned<Name>>| all.into_iter().map(|n| n.node).collect();
    match kind {
        TypeKind::Scalar => {
            out.specified_by = text_of(on, "specifiedBy", "url", "").filter(|url| !url.is_empty());
        }
        TypeKind::Object(o) => {
            (out.kind, out.of) = (Kind::Object, names(o.implements));
            out.fields = fields(o.fields)?;
        }
        TypeKind::Interface(i) => {
            (out.kind, out.of) = (Kind::Interface, names(i.implements));
            out.fields = fields(i.fields)?;
        }
        TypeKind::Union(u) => (out.kind, out.of) = (Kind::Union, names(u.members)),
        TypeKind::Enum(e) => {
            out.kind = Kind::Enum;
            let one = |v: Positioned<async_graphql_parser::types::EnumValueDefinition>| Value {
                line: line_of(v.node.value.pos.line),
                name: Name::new(plain(&v.node.value.node)),
                about: v.node.description.map(|t| t.node),
                deprecated: deprecated(&v.node.directives),
            };
            out.values = e.values.into_iter().map(one).collect();
        }
        TypeKind::InputObject(i) => {
            (out.kind, out.fields) = (Kind::Input, inputs(i.fields)?);
            out.one_of = text_of(on, "oneOf", "", "").is_some();
        }
    }
    Ok(out)
}

fn fields(all: Vec<Positioned<FieldDefinition>>) -> Result<Vec<Field>, Bad> {
    all.into_iter()
        .map(|f| {
            Ok(Field {
                line: line_of(f.node.name.pos.line),
                name: f.node.name.node,
                about: f.node.description.map(|t| t.node),
                args: inputs(f.node.arguments)?,
                ty: f.node.ty.node,
                default: None,
                deprecated: deprecated(&f.node.directives),
            })
        })
        .collect()
}

/// Arguments, or the fields of an input object: sorted, each once.
fn inputs(all: Vec<Positioned<InputValueDefinition>>) -> Result<Vec<Field>, Bad> {
    let one = |f: Positioned<InputValueDefinition>| Field {
        line: line_of(f.node.name.pos.line),
        name: f.node.name.node,
        about: f.node.description.map(|t| t.node),
        args: Vec::new(),
        ty: f.node.ty.node,
        default: f.node.default_value.map(|v| written(&v.node)),
        deprecated: deprecated(&f.node.directives),
    };
    let mut out: Vec<Field> = all.into_iter().map(one).collect();
    sort(&mut out)?;
    Ok(out)
}

/// Puts `all` in order; the same name twice is refused.
fn sort<T: Named>(all: &mut [T]) -> Result<(), Bad> {
    all.sort_by(|a, b| a.name().cmp(b.name()));
    match all.windows(2).find(|two| two[0].name() == two[1].name()) {
        Some(two) => {
            let line = two[0].line().max(two[1].line());
            Err(bad(line, format!("{} is declared twice", two[0].name())))
        }
        None => Ok(()),
    }
}

impl Schema {
    /// Orders everything and checks that every name leads somewhere.
    fn settle(&mut self) -> Result<(), Bad> {
        for t in self.types.values_mut() {
            sort(&mut t.fields)?;
            sort(&mut t.values)?;
            t.of.sort();
            t.of.dedup();
        }
        let unknown = |name: &str, line: u32| bad(line, format!("no type is called {name}"));
        let known = |f: &Field| {
            let name = base(&f.ty);
            match self.has(name) {
                true => Ok(()),
                false => Err(unknown(name, f.line)),
            }
        };
        for t in self.types.values() {
            if let Some(name) = t.of.iter().find(|name| !self.types.contains_key(*name)) {
                return Err(unknown(name, t.line));
            }
            for f in &t.fields {
                known(f)?;
                f.args.iter().try_for_each(known)?;
            }
        }
        for d in self.directives.values() {
            d.args.iter().try_for_each(known)?;
        }
        for (root, word) in self.roots.iter().zip(ROOTS) {
            let object = |n: &Name| self.types.get(n).is_some_and(|t| t.kind == Kind::Object);
            if root.as_ref().is_some_and(|n| !object(n)) {
                return Err(bad(0, format!("the type of {word} is not an object type")));
            }
        }
        match self.roots[0] {
            Some(_) => Ok(()),
            None => Err(bad(0, "it declares no query type")),
        }
    }

    pub fn has(&self, name: &Name) -> bool {
        self.types.contains_key(name) || BUILT_IN.contains(&name.as_str())
    }

    /// The type of the operations `word` of [`ROOTS`].
    pub fn root(&self, word: &str) -> Option<&Name> {
        let at = ROOTS.iter().position(|w| *w == word)?;
        self.roots[at].as_ref()
    }

    /// How many operations a caller can start.
    pub fn operations(&self) -> u32 {
        let types = self
            .roots
            .iter()
            .flatten()
            .filter_map(|n| self.types.get(n));
        types.map(|t| line_of(t.fields.len())).sum()
    }

    /// The SDL that is kept.
    pub fn sdl(&self) -> String {
        let mut out = String::from("schema {\n");
        for (root, word) in self.roots.iter().zip(ROOTS) {
            if let Some(name) = root {
                put(&mut out, format_args!("  {word}: {name}\n"));
            }
        }
        out.push_str("}\n");
        for (name, d) in &self.directives {
            out.push('\n');
            about(&mut out, "", d.about.as_deref());
            put(&mut out, format_args!("directive @{name}"));
            arguments(&mut out, &d.args);
            let again = if d.repeatable { " repeatable" } else { "" };
            put(
                &mut out,
                format_args!("{again} on {}\n", d.locations.join(" | ")),
            );
        }
        for (name, t) in &self.types {
            out.push('\n');
            about(&mut out, "", t.about.as_deref());
            put(&mut out, format_args!("{} {name}", t.kind.word()));
            let of = match t.kind {
                Kind::Union => [" = ", " | "],
                _ => [" implements ", " & "],
            };
            for (n, name) in t.of.iter().enumerate() {
                put(&mut out, format_args!("{}{name}", of[usize::from(n > 0)]));
            }
            if let Some(url) = &t.specified_by {
                put(
                    &mut out,
                    format_args!(" @specifiedBy(url: {})", quoted(url)),
                );
            }
            if t.one_of {
                out.push_str(" @oneOf");
            }
            if !t.fields.is_empty() || !t.values.is_empty() {
                out.push_str(" {\n");
                for f in &t.fields {
                    about(&mut out, "  ", f.about.as_deref());
                    out.push_str("  ");
                    field(&mut out, f);
                    out.push('\n');
                }
                for v in &t.values {
                    about(&mut out, "  ", v.about.as_deref());
                    put(&mut out, format_args!("  {}", v.name));
                    old(&mut out, v.deprecated.as_deref());
                    out.push('\n');
                }
                out.push('}');
            }
            out.push('\n');
        }
        out
    }
}

fn put(out: &mut String, text: std::fmt::Arguments<'_>) {
    // Writing into a string does not fail.
    let _ = out.write_fmt(text);
}

/// As a GraphQL string: its escapes are those of JSON.
fn quoted(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_default()
}

/// A value as SDL writes it. The parser's own writing of a control character reads as another one.
fn written(value: &ConstValue) -> String {
    fn put(out: &mut String, value: &ConstValue) {
        match value {
            ConstValue::String(text) => out.push_str(&quoted(text)),
            ConstValue::Enum(name) => out.push_str(&plain(name)),
            ConstValue::List(all) => {
                out.push('[');
                for (n, one) in all.iter().enumerate() {
                    out.push_str(if n > 0 { ", " } else { "" });
                    put(out, one);
                }
                out.push(']');
            }
            ConstValue::Object(all) => {
                out.push('{');
                for (n, (name, one)) in all.iter().enumerate() {
                    out.push_str(if n > 0 { ", " } else { "" });
                    out.push_str(name);
                    out.push_str(": ");
                    put(out, one);
                }
                out.push('}');
            }
            other => out.push_str(&other.to_string()),
        }
    }
    let mut out = String::new();
    put(&mut out, value);
    out
}

fn about(out: &mut String, before: &str, text: Option<&str>) {
    if let Some(text) = text.filter(|t| !t.is_empty()) {
        put(out, format_args!("{before}{}\n", quoted(text)));
    }
}

fn old(out: &mut String, why: Option<&str>) {
    if let Some(why) = why {
        put(out, format_args!(" @deprecated(reason: {})", quoted(why)));
    }
}

fn field(out: &mut String, f: &Field) {
    out.push_str(&f.name);
    arguments(out, &f.args);
    put(out, format_args!(": {}", f.ty));
    if let Some(default) = &f.default {
        put(out, format_args!(" = {default}"));
    }
    old(out, f.deprecated.as_deref());
}

fn arguments(out: &mut String, args: &[Field]) {
    for (n, a) in args.iter().enumerate() {
        out.push_str(if n == 0 { "(" } else { ", " });
        if let Some(text) = a.about.as_deref().filter(|t| !t.is_empty()) {
            put(out, format_args!("{} ", quoted(text)));
        }
        field(out, a);
    }
    if !args.is_empty() {
        out.push(')');
    }
}

// Introspection ----------------------------------------------------------------------------------

/// What an API is asked. The first has everything of today's specification; an API that does not
/// know all of it is asked the next: without `isOneOf`, then without all that came after asking for
/// deprecated arguments and input fields. The last hides those.
pub fn questions() -> [String; 4] {
    let ask = |hidden: bool, more: bool, one: bool| {
        let on = |yes: bool, text: &'static str| if yes { text } else { "" };
        let old = on(hidden, "(includeDeprecated: true)");
        let was = on(hidden, " isDeprecated deprecationReason");
        let (again, by) = (on(more, " isRepeatable"), on(more, " specifiedByURL"));
        let one = on(one, " isOneOf");
        let deep = "kind name ofType { ".repeat(9) + "kind name" + &" }".repeat(9);
        format!(
            "query IntrospectionQuery {{ __schema {{ queryType {{ name }} mutationType {{ name }} \
             subscriptionType {{ name }} types {{ kind name description{by}{one} \
             fields(includeDeprecated: true) {{ name description args{old} {{ ...I }} \
             type {{ ...T }} isDeprecated deprecationReason }} inputFields{old} {{ ...I }} \
             interfaces {{ name }} enumValues(includeDeprecated: true) {{ name description \
             isDeprecated deprecationReason }} possibleTypes {{ name }} }} \
             directives {{ name description{again} locations args{old} {{ ...I }} }} }} }} \
             fragment I on __InputValue {{ name description type {{ ...T }} defaultValue{was} }} \
             fragment T on __Type {{ {deep} }}"
        )
    };
    [
        ask(true, true, true),
        ask(true, true, false),
        ask(true, false, false),
        ask(false, false, false),
    ]
}

/// A name, checked as it is read: it is written into SDL.
struct Word(Name);

impl<'de> Deserialize<'de> for Word {
    fn deserialize<D: serde::Deserializer<'de>>(from: D) -> Result<Word, D::Error> {
        let name = Name::deserialize(from)?;
        let start = name.starts_with(|c: char| c == '_' || c.is_ascii_alphabetic());
        let rest = name.bytes().all(|b| b == b'_' || b.is_ascii_alphanumeric());
        match start && rest {
            true => Ok(Word(name)),
            false => Err(serde::de::Error::custom("not a name")),
        }
    }
}

/// An answer, or the file some tools write without `data`.
#[derive(Deserialize)]
struct Answer {
    #[serde(default)]
    data: Option<Data>,
    #[serde(default)]
    errors: Option<Vec<Said>>,
    #[serde(default, rename = "__schema")]
    schema: Option<Told>,
}

#[derive(Deserialize)]
struct Data {
    #[serde(default, rename = "__schema")]
    schema: Option<Told>,
}

#[derive(Deserialize)]
struct Said {
    #[serde(default)]
    message: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Told {
    query_type: Option<ToldName>,
    #[serde(default)]
    mutation_type: Option<ToldName>,
    #[serde(default)]
    subscription_type: Option<ToldName>,
    types: Vec<ToldType>,
    #[serde(default)]
    directives: Option<Vec<ToldDirective>>,
}

#[derive(Deserialize)]
struct ToldName {
    name: Option<Word>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToldType {
    kind: String,
    name: Word,
    #[serde(default)]
    description: Option<String>,
    #[serde(default, rename = "specifiedByURL")]
    specified_by: Option<String>,
    #[serde(default)]
    is_one_of: Option<bool>,
    #[serde(default)]
    fields: Option<Vec<ToldField>>,
    #[serde(default)]
    input_fields: Option<Vec<ToldField>>,
    #[serde(default)]
    interfaces: Option<Vec<ToldName>>,
    #[serde(default)]
    enum_values: Option<Vec<ToldValue>>,
    #[serde(default)]
    possible_types: Option<Vec<ToldName>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToldField {
    name: Word,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    args: Option<Vec<ToldField>>,
    #[serde(rename = "type")]
    ty: ToldRef,
    #[serde(default)]
    default_value: Option<String>,
    #[serde(default)]
    is_deprecated: Option<bool>,
    #[serde(default)]
    deprecation_reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToldRef {
    kind: String,
    #[serde(default)]
    name: Option<Word>,
    #[serde(default)]
    of_type: Option<Box<ToldRef>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToldValue {
    name: Word,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    is_deprecated: Option<bool>,
    #[serde(default)]
    deprecation_reason: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ToldDirective {
    name: Word,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    is_repeatable: Option<bool>,
    locations: Vec<String>,
    #[serde(default)]
    args: Option<Vec<ToldField>>,
}

/// Reads the JSON of an introspection. An API that answers with errors and no schema: its first
/// error, as it says it.
pub fn from_introspection(json: &[u8]) -> Result<Schema, Bad> {
    if json.len() > MAX_BYTES {
        return Err(bad(
            0,
            format!("the schema is over {} MiB", MAX_BYTES >> 20),
        ));
    }
    if json.iter().filter(|b| **b == b'{').count() > MAX_OBJECTS {
        return Err(bad(0, "the schema declares too much"));
    }
    // The reader's own words may repeat what it read.
    let answer: Answer = serde_json::from_slice(json).map_err(|e| {
        let what = match e.is_data() {
            true => "it is no introspection of a GraphQL API",
            false => "it is not valid JSON",
        };
        bad(line_of(e.line()), what)
    })?;
    let told = answer.data.and_then(|d| d.schema).or(answer.schema);
    let Some(told) = told else {
        let first = answer.errors.into_iter().flatten().find_map(|e| e.message);
        // Not cut: the caller masks it first.
        return Err(Bad {
            line: None,
            message: first.unwrap_or_else(|| "it holds no schema".to_owned()),
        });
    };
    let named = |of: Option<ToldName>| of.and_then(|n| n.name).map(|w| w.0);
    let mut out = Schema {
        roots: [
            named(told.query_type),
            named(told.mutation_type),
            named(told.subscription_type),
        ],
        ..Schema::default()
    };
    // Each default is read by itself, so their words are counted together.
    let mut words = MAX_WORDS;
    for t in told.types {
        let name = t.name.0;
        if BUILT_IN.contains(&name.as_str()) || name.starts_with("__") {
            continue;
        }
        let kind = match &*t.kind {
            "SCALAR" => Kind::Scalar,
            "OBJECT" => Kind::Object,
            "INTERFACE" => Kind::Interface,
            "UNION" => Kind::Union,
            "ENUM" => Kind::Enum,
            "INPUT_OBJECT" => Kind::Input,
            _ => return Err(bad(0, format!("{name} is of no known kind"))),
        };
        let fields = match kind {
            Kind::Input => t.input_fields,
            _ => t.fields,
        };
        let of = match kind {
            Kind::Union => t.possible_types,
            _ => t.interfaces,
        };
        let value = |v: ToldValue| Value {
            name: v.name.0,
            about: v.description,
            deprecated: reason(v.is_deprecated, v.deprecation_reason),
            line: 0,
        };
        let made = Def {
            kind,
            about: t.description,
            of: of
                .into_iter()
                .flatten()
                .filter_map(|n| n.name)
                .map(|w| w.0)
                .collect(),
            fields: told_fields(fields, &mut words)?,
            values: t.enum_values.into_iter().flatten().map(value).collect(),
            one_of: t.is_one_of == Some(true),
            specified_by: t.specified_by,
            line: 0,
        };
        if out.types.insert(name.clone(), made).is_some() {
            return Err(bad(0, format!("{name} is declared twice")));
        }
    }
    for d in told.directives.into_iter().flatten() {
        let made = Directive {
            about: d.description,
            args: told_fields(d.args, &mut words)?,
            repeatable: d.is_repeatable == Some(true),
            locations: places(d.locations.into_iter()),
        };
        if !KNOWN.contains(&d.name.0.as_str()) && !made.locations.is_empty() {
            out.directives.insert(d.name.0, made);
        }
    }
    // One reader checks both kinds.
    kept(&out)
}

fn reason(old: Option<bool>, why: Option<String>) -> Option<String> {
    match old {
        Some(true) => Some(why.unwrap_or_else(|| NO_REASON.to_owned())),
        _ => None,
    }
}

fn told_fields(all: Option<Vec<ToldField>>, words: &mut usize) -> Result<Vec<Field>, Bad> {
    all.into_iter()
        .flatten()
        .map(|f| {
            Ok(Field {
                ty: told_type(f.ty).ok_or_else(|| {
                    bad(
                        0,
                        format!("the type of {} is not said to its end", f.name.0),
                    )
                })?,
                name: f.name.0,
                about: f.description,
                args: told_fields(f.args, words)?,
                default: f.default_value.map(|d| literal(d, words)).transpose()?,
                deprecated: reason(f.is_deprecated, f.deprecation_reason),
                line: 0,
            })
        })
        .collect()
}

/// By recursion: the JSON reader stops at 128 levels.
fn told_type(of: ToldRef) -> Option<Type> {
    let inner = |of: Option<Box<ToldRef>>| told_type(*of?);
    match &*of.kind {
        "NON_NULL" => {
            let mut ty = inner(of.of_type)?;
            ty.nullable = false;
            Some(ty)
        }
        "LIST" => Some(Type {
            base: BaseType::List(Box::new(inner(of.of_type)?)),
            nullable: true,
        }),
        _ => Some(Type {
            base: BaseType::Named(of.name?.0),
            nullable: true,
        }),
    }
}

/// A default as SDL writes it, of at most `words` words, which it takes. Some APIs say one that is
/// no GraphQL value: it stays, as a string.
fn literal(text: String, words: &mut usize) -> Result<String, Bad> {
    let alone = format!("input A{{a:A={text}\n}}");
    let read = match scan(&alone, None) {
        Ok(n) => {
            let left = words.checked_sub(n);
            *words = left.ok_or_else(|| bad(0, "the schema declares too much"))?;
            let alone = legible(&alone, true).ok();
            alone.map(|text| async_graphql_parser::parse_schema(text).ok())
        }
        Err(_) => None,
    };
    let value = read.flatten().and_then(|mut d| {
        let one = d.definitions.pop().filter(|_| d.definitions.is_empty())?;
        let TypeSystemDefinition::Type(t) = one else {
            return None;
        };
        let TypeKind::InputObject(mut i) = t.node.kind else {
            return None;
        };
        let field = i.fields.pop().filter(|_| i.fields.is_empty())?;
        field.node.default_value
    });
    Ok(value.map_or_else(|| quoted(&text), |v| written(&v.node)))
}

#[cfg(test)]
mod tests;
