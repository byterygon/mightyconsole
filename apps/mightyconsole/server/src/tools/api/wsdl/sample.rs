//! Sample XML from XML schemas (DOC-41 §6): the elements that must be there with a value of
//! their type, the optional ones as comments, of a choice the first with the others named.
//!
//! A schema may name itself again and may grow with every step, so a sample stops at a type it
//! is inside of already, after [`MAX_DEPTH`] steps and after [`MAX_STEPS`] parts, and says so.
//! What a schema gives (a default value, a name) is data: it is escaped, and a `{{` in it is
//! written so that no variable of the person is filled in.

use std::cell::Cell;
use std::collections::HashMap;
use std::fmt::Write as _;
use std::rc::Rc;

use super::xml::{Name, Node, XSD};

/// Parts of the schema one sample looks at.
const MAX_STEPS: usize = 4_000;
/// Elements, types and groups in one another: with the envelope a sample is no deeper than what
/// this import and Beautify read, 64.
const MAX_DEPTH: usize = 60;
/// Steps into one another, the parts inside a type counted too: they are on the thread's stack.
const MAX_NESTED: usize = 200;
/// A name or a value taken from the schema; a longer one is not.
const MAX_WORD: usize = 256;
/// What is done for one import, over all its operations: counted, not timed, so that a file is
/// refused on every machine or on none. A unit is about one element looked at.
const MAX_WORK: usize = 20_000_000;
/// The other elements of a choice that are named.
const MAX_NAMED: usize = 20;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Kind {
    Element,
    Type,
    Group,
    Attribute,
    AttributeGroup,
}

/// A part of a schema and the schema it stands in.
#[derive(Clone, Copy)]
pub struct Part<'a> {
    pub node: &'a Node,
    schema: usize,
}

struct Schema {
    ns: Rc<str>,
    qualified: bool,
    qualified_attributes: bool,
}

/// What the schemas of all the files declare, and the work left for the import they are read for.
pub struct Schemas<'a> {
    schemas: Vec<Schema>,
    parts: HashMap<(Kind, Rc<str>, &'a str), Part<'a>>,
    work: Cell<usize>,
}

impl<'a> Schemas<'a> {
    pub fn new() -> Schemas<'a> {
        Schemas {
            schemas: Vec::new(),
            parts: HashMap::new(),
            work: Cell::new(MAX_WORK),
        }
    }

    pub fn spend(&self, work: usize) {
        self.work.set(self.work.get().saturating_sub(work));
    }

    /// Nothing is left: whoever reads stops soon, and the import is refused.
    pub fn spent(&self) -> bool {
        self.work.get() == 0
    }

    /// Adds a `schema` element, whose parts are in `ns`: its own, or that of the schema that
    /// includes it.
    // shortcut: what a `redefine` changes is not applied, when a WSDL that uses it turns up.
    pub fn add(&mut self, node: &'a Node, ns: &Rc<str>) {
        self.spend(node.weight());
        let schema = self.schemas.len();
        let qualified = |name| node.attr(name) == Some("qualified");
        self.schemas.push(Schema {
            ns: Rc::clone(ns),
            qualified: qualified("elementFormDefault"),
            qualified_attributes: qualified("attributeFormDefault"),
        });
        for child in node.children.iter().filter(|c| *c.ns == *XSD) {
            let kind = match child.name.as_str() {
                "element" => Kind::Element,
                "complexType" | "simpleType" => Kind::Type,
                "group" => Kind::Group,
                "attribute" => Kind::Attribute,
                "attributeGroup" => Kind::AttributeGroup,
                _ => continue,
            };
            if let Some(name) = child.attr("name") {
                // Both are hashed.
                self.spend(1 + (ns.len() + name.len()) / 64);
                if self.spent() {
                    return;
                }
                let key = (kind, Rc::clone(ns), name);
                let part = Part {
                    node: child,
                    schema,
                };
                self.parts.entry(key).or_insert(part);
            }
        }
    }

    fn find(&self, kind: Kind, (ns, name): &Name) -> Option<Part<'a>> {
        self.spend(1 + (ns.len() + name.len()) / 64);
        // The borrowed name of a lookup need not live as long as the files.
        let key = (kind, Rc::clone(ns), name.as_str());
        let parts: &HashMap<(Kind, Rc<str>, &str), Part<'a>> = &self.parts;
        parts.get(&key).copied()
    }

    /// The part that `attribute` of `at` names. In a schema without a namespace that another
    /// includes, a name without a prefix is one of that other's.
    fn named(&self, kind: Kind, at: Part<'a>, attribute: &str) -> Option<(Name, Option<Part<'a>>)> {
        let mut name = at.node.named(attribute)?;
        let mut found = self.find(kind, &name);
        if found.is_none() && name.0.is_empty() {
            let here = (Rc::clone(&self.schemas[at.schema].ns), name.1.clone());
            found = self.find(kind, &here);
            if found.is_some() {
                name = here;
            }
        }
        Some((name, found))
    }
}

/// Text of a file, or of a sample, as XML.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut before = ' ';
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            // `{{name}}` would be filled in when the request is sent.
            '{' if before == '{' => out.push_str("&#123;"),
            // A comment may not hold two.
            '-' if before == '-' => out.push_str("&#45;"),
            c if c.is_control() => out.push(' '),
            c => out.push(c),
        }
        before = c;
    }
    out
}

/// Whether `name` can be written as an element's or an attribute's name.
pub fn is_name(name: &str) -> bool {
    let mut chars = name.chars();
    let first = chars.next().is_some_and(|c| c == '_' || c.is_alphabetic());
    let rest = |c: char| c.is_alphanumeric() || matches!(c, '_' | '-' | '.' | '\u{b7}');
    first && name.len() <= MAX_WORD && chars.all(rest)
}

/// A value of a type of XML Schema itself.
fn built_in(name: &str) -> &'static str {
    match name {
        "boolean" => "false",
        "byte" | "decimal" | "double" | "float" | "int" | "integer" | "long"
        | "nonNegativeInteger" | "short" | "unsignedByte" | "unsignedInt" | "unsignedLong"
        | "unsignedShort" => "0",
        "positiveInteger" => "1",
        "negativeInteger" | "nonPositiveInteger" => "-1",
        "date" => "2026-01-01",
        "dateTime" => "2026-01-01T00:00:00Z",
        "time" => "00:00:00Z",
        "duration" => "P1D",
        "gYear" => "2026",
        "gYearMonth" => "2026-01",
        "gMonthDay" => "--01-01",
        "gMonth" => "--01",
        "gDay" => "---01",
        "language" => "en",
        "anyURI" => "http://example.org/",
        "base64Binary" | "hexBinary" | "anyType" | "anySimpleType" => "",
        _ => "string",
    }
}

fn short(value: Option<&str>) -> Option<String> {
    value.filter(|v| v.len() <= MAX_WORD).map(escape)
}

/// A name for a note, cut when it is long.
fn clip(text: &str) -> String {
    escape(&text.chars().take(MAX_WORD).collect::<String>())
}

/// `text` for a comment, which may not hold two hyphens; a name may.
fn no_hyphens(text: &str) -> String {
    let mut out = text.to_owned();
    while out.contains("--") {
        out = out.replace("--", "- -");
    }
    out
}

/// Writes one sample.
pub struct Writer<'a, 's> {
    schemas: &'s Schemas<'a>,
    pub out: String,
    /// The namespaces used and their prefixes, in the order they came.
    pub prefixes: Vec<(Rc<str>, String)>,
    /// Where the prefixes of the file are looked up.
    names: &'a Node,
    steps: usize,
    pub level: usize,
    in_comment: bool,
    /// The notes of the comment it writes, which stand after it: a comment holds no other.
    later: Vec<String>,
    /// The types, groups and elements it is inside of.
    inside: Vec<*const Node>,
    nested: usize,
    /// Said that the sample is cut, and that optional parts are.
    pub said_cut: bool,
    pub said_short: bool,
    /// What was written before the comment it writes.
    before: usize,
}

impl<'a, 's> Writer<'a, 's> {
    pub fn new(schemas: &'s Schemas<'a>, names: &'a Node, level: usize) -> Writer<'a, 's> {
        Writer {
            schemas,
            out: String::new(),
            prefixes: Vec::new(),
            names,
            steps: MAX_STEPS,
            level,
            in_comment: false,
            later: Vec::new(),
            inside: Vec::new(),
            nested: 0,
            said_cut: false,
            said_short: false,
            before: 0,
        }
    }

    /// `name` with the prefix of `ns`, which the envelope then declares.
    pub fn tag(&mut self, ns: &str, name: &str) -> String {
        if ns.is_empty() {
            return name.to_owned();
        }
        self.schemas.spend(1 + self.prefixes.len() / 8);
        if let Some((_, prefix)) = self.prefixes.iter().find(|(n, _)| **n == *ns) {
            return format!("{prefix}:{name}");
        }
        let schemas = self.schemas;
        schemas.spend(self.names.weight());
        let free = |p: &str| {
            schemas.spend(1 + self.prefixes.len() / 8);
            is_name(p)
                && !p.to_ascii_lowercase().starts_with("xml")
                && p != "soap"
                && !self.prefixes.iter().any(|(_, taken)| taken == p)
        };
        let theirs = self.names.prefix_of(ns).filter(|p| free(p));
        let prefix = theirs.map(str::to_owned).unwrap_or_else(|| {
            let mut n = self.prefixes.len() + 1;
            while !free(&format!("ns{n}")) && !schemas.spent() {
                n += 1;
            }
            format!("ns{n}")
        });
        let tag = format!("{prefix}:{name}");
        self.prefixes.push((Rc::from(ns), prefix));
        tag
    }

    pub fn line(&mut self, text: &str) {
        let _ = writeln!(self.out, "{:1$}{text}", "", self.level * 2);
    }

    /// Something the person has to know.
    pub fn note(&mut self, text: &str) {
        if !self.in_comment {
            return self.line(&format!("<!-- {} -->", no_hyphens(text)));
        }
        let known = self.later.iter().any(|l| l == text);
        match self.later.len() {
            n if n < MAX_NAMED && !known => self.later.push(text.to_owned()),
            MAX_NAMED => self.later.push("there is more to know about it".to_owned()),
            _ => {}
        }
    }

    /// Whether another part may be looked at.
    pub fn step(&mut self) -> bool {
        if self.schemas.spent() {
            return false;
        }
        let most = match self.in_comment {
            true => super::MAX_SAMPLE / 2,
            false => super::MAX_SAMPLE,
        };
        let full = self.steps == 0 || self.size() > most;
        if full && !self.in_comment {
            if !std::mem::replace(&mut self.said_cut, true) {
                self.note("the rest is left out: this message is too large for a sample");
            }
            return false;
        }
        // These two are said wherever they happen: more may follow that is whole, or cut again.
        if full {
            self.say("the rest of it is left out: this message is large");
            return false;
        }
        if self.nested == MAX_NESTED || self.inside.len() == MAX_DEPTH {
            self.say("deeper parts are left out here");
            return false;
        }
        self.steps -= 1;
        true
    }

    /// What is written, with about what the open elements still need: a line each to close.
    fn size(&self) -> usize {
        self.before + self.out.len() + self.level * (self.level + 32)
    }

    /// Whether half of the sample is written: the other half is for what has to be there.
    fn is_short(&mut self) -> bool {
        let short = self.size() > super::MAX_SAMPLE / 2;
        if short && !std::mem::replace(&mut self.said_short, true) {
            self.note("more optional parts are left out: this message is large");
        }
        short
    }

    /// A note of one place, once there: in a comment before the others, of which only some are told.
    fn say(&mut self, text: &str) {
        if !self.in_comment {
            if !self.out.trim_end().ends_with(&format!("<!-- {text} -->")) {
                self.note(text);
            }
        } else if !self.later.iter().any(|l| l == text) {
            self.later.insert(0, text.to_owned());
        }
    }

    /// Goes into `node` unless it is inside of it already.
    fn enter(&mut self, node: &'a Node) -> bool {
        let at: *const Node = node;
        if self.inside.len() == MAX_DEPTH || self.inside.contains(&at) {
            return false;
        }
        self.inside.push(at);
        true
    }

    /// The global element `name`; false when no file has it.
    pub fn global(&mut self, name: &Name) -> bool {
        let Some(part) = self.schemas.find(Kind::Element, name) else {
            return false;
        };
        self.element(part);
        true
    }

    /// An element of the type `name` that no schema declares: a part of an RPC call.
    pub fn of_type(&mut self, tag: &str, name: &Name) {
        let found = self.schemas.find(Kind::Type, name);
        self.with_type(tag, name, found, None);
    }

    /// An element as declared or referred to.
    fn element(&mut self, at: Part<'a>) {
        if !self.step() {
            return;
        }
        let target = match self.schemas.named(Kind::Element, at, "ref") {
            None => at,
            Some((_, Some(part))) => part,
            Some((name, None)) => return self.missing(&name),
        };
        let Some(tag) = self.tag_of(at) else { return };
        let node = target.node;
        self.schemas.spend(at.node.weight() + node.weight());
        if node.attr("abstract") == Some("true") {
            return self.note(&format!(
                "{tag} is abstract: write an element that stands for it"
            ));
        }
        let value = short(node.attr("fixed").or(node.attr("default")));
        if let Some((name, found)) = self.schemas.named(Kind::Type, target, "type") {
            return self.with_type(&tag, &name, found, value);
        }
        let own = ["complexType", "simpleType"];
        match own.iter().find_map(|name| node.first(XSD, name)) {
            Some(inner) => {
                let part = Part {
                    node: inner,
                    schema: target.schema,
                };
                self.typed(&tag, part, value);
            }
            None => self.line(&format!("<{tag}>{}</{tag}>", value.unwrap_or_default())),
        }
    }

    pub fn missing(&mut self, (ns, name): &Name) {
        let from = match &**ns {
            "" => String::new(),
            ns => format!(" of {}", clip(ns)),
        };
        self.note(&format!("{}{from} is in none of the files", clip(name)));
    }

    /// The name an element is written with: `None` for one no XML can have.
    fn tag_of(&mut self, at: Part<'a>) -> Option<String> {
        let (ns, name) = match self.schemas.named(Kind::Element, at, "ref") {
            Some((name, _)) => name,
            None => {
                let schema = &self.schemas.schemas[at.schema];
                // Whether it stands right under its schema, where every name is in its namespace.
                let name = at.node.attr("name")?;
                let key = (Kind::Element, Rc::clone(&schema.ns), name);
                let global = self.schemas.parts.get(&key);
                let global = global.is_some_and(|p| std::ptr::eq(p.node, at.node));
                let qualified = match at.node.attr("form") {
                    Some(form) => form == "qualified",
                    None => schema.qualified,
                };
                let ns = match global || qualified {
                    true => Rc::clone(&schema.ns),
                    false => Rc::from(""),
                };
                (ns, name.to_owned())
            }
        };
        is_name(&name).then(|| self.tag(&ns, &name))
    }

    fn with_type(
        &mut self,
        tag: &str,
        name: &Name,
        found: Option<Part<'a>>,
        value: Option<String>,
    ) {
        match found {
            Some(part) => self.typed(tag, part, value),
            None if *name.0 == *XSD => {
                let value = value.unwrap_or_else(|| escape(built_in(&name.1)));
                self.line(&format!("<{tag}>{value}</{tag}>"));
            }
            None => {
                self.line(&format!("<{tag}></{tag}>"));
                self.missing(name);
            }
        }
    }

    fn typed(&mut self, tag: &str, part: Part<'a>, value: Option<String>) {
        self.schemas.spend(part.node.weight());
        if part.node.name == "simpleType" {
            let value = value.unwrap_or_else(|| self.simple(part));
            return self.line(&format!("<{tag}>{value}</{tag}>"));
        }
        if !self.enter(part.node) {
            self.line(&format!("<{tag}></{tag}>"));
            return self.note(&format!("{tag} holds its own type again: left empty"));
        }
        let (mut attributes, mut optional) = (Vec::new(), Vec::new());
        self.attributes(part, &mut attributes, &mut optional);
        let mut open = tag.to_owned();
        for (name, value) in &attributes {
            let _ = write!(open, " {name}=\"{value}\"");
        }
        if part.node.attr("abstract") == Some("true") {
            self.note(&format!(
                "the type of {tag} is abstract: name the type you send with xsi:type"
            ));
        }
        if !optional.is_empty() {
            let more = if optional.len() > MAX_NAMED {
                ", …"
            } else {
                ""
            };
            optional.truncate(MAX_NAMED);
            self.note(&format!(
                "optional attributes of {tag}: {}{more}",
                optional.join(", ")
            ));
        }
        let simple = part.node.first(XSD, "simpleContent");
        let text = simple.map(|_| value.unwrap_or_else(|| self.simple(part)));
        if let Some(text) = text {
            self.line(&format!("<{open}>{text}</{tag}>"));
        } else {
            self.line(&format!("<{open}>"));
            let body = self.out.len();
            self.level += 1;
            self.content(part);
            self.level -= 1;
            if self.out.len() == body {
                self.out.pop();
                let _ = writeln!(self.out, "</{tag}>");
            } else {
                self.line(&format!("</{tag}>"));
            }
        }
        self.inside.pop();
    }

    /// The attributes of a type, those of the type it builds on first.
    fn attributes(
        &mut self,
        at: Part<'a>,
        required: &mut Vec<(String, String)>,
        optional: &mut Vec<String>,
    ) {
        self.schemas.spend(at.node.weight());
        self.nested += 1;
        for child in at.node.children.iter().filter(|c| *c.ns == *XSD) {
            if !self.step() {
                break;
            }
            let child = Part {
                node: child,
                schema: at.schema,
            };
            match child.node.name.as_str() {
                "complexContent" | "simpleContent" => {
                    self.attributes(child, required, optional);
                }
                "extension" | "restriction" => {
                    if let Some((_, Some(base))) = self.schemas.named(Kind::Type, child, "base")
                        && self.enter(base.node)
                    {
                        self.attributes(base, required, optional);
                        self.inside.pop();
                    }
                    self.attributes(child, required, optional);
                }
                "attributeGroup" => {
                    if let Some((_, Some(group))) =
                        self.schemas.named(Kind::AttributeGroup, child, "ref")
                        && self.enter(group.node)
                    {
                        self.attributes(group, required, optional);
                        self.inside.pop();
                    }
                }
                "attribute" => self.attribute(child, required, optional),
                _ => {}
            }
        }
        self.nested -= 1;
    }

    fn attribute(
        &mut self,
        at: Part<'a>,
        required: &mut Vec<(String, String)>,
        optional: &mut Vec<String>,
    ) {
        let (tag, target) = match self.schemas.named(Kind::Attribute, at, "ref") {
            Some(((ns, name), found)) => {
                if !is_name(&name) || *ns == *super::xml::XML {
                    return;
                }
                (self.tag(&ns, &name), found.unwrap_or(at))
            }
            None => {
                let Some(name) = at.node.attr("name").filter(|n| is_name(n)) else {
                    return;
                };
                let schema = &self.schemas.schemas[at.schema];
                let qualified = match at.node.attr("form") {
                    Some(form) => form == "qualified",
                    None => schema.qualified_attributes,
                };
                match qualified {
                    true => (self.tag(&Rc::clone(&schema.ns), name), at),
                    false => (name.to_owned(), at),
                }
            }
        };
        self.schemas.spend((required.len() + optional.len()) / 8);
        required.retain(|(name, _)| *name != tag);
        optional.retain(|name| *name != tag);
        match at.node.attr("use") {
            Some("required") => {
                let given = |n: &Node| short(n.attr("fixed").or(n.attr("default")));
                let value = given(at.node).or_else(|| given(target.node));
                let value = value.unwrap_or_else(|| self.simple(target));
                required.push((tag, value));
            }
            Some("prohibited") => {}
            _ => optional.push(tag),
        }
    }

    /// The text of a simple type, of an attribute, or of a type with simple content.
    fn simple(&mut self, at: Part<'a>) -> String {
        let mut at = at;
        // A chain of types that name one another ends.
        for _ in 0..MAX_DEPTH {
            let node = at.node;
            self.schemas.spend(node.weight());
            if self.schemas.spent() {
                break;
            }
            let inner = ["simpleContent", "restriction", "extension", "list", "union"];
            let inner = inner.iter().find_map(|name| node.first(XSD, name));
            if let Some(inner) = inner {
                self.schemas.spend(inner.weight());
                let first = inner
                    .first(XSD, "enumeration")
                    .and_then(|e| e.attr("value"));
                let least = inner
                    .first(XSD, "minInclusive")
                    .and_then(|e| e.attr("value"));
                if let Some(value) = short(first.or(least)) {
                    return value;
                }
                at.node = inner;
                continue;
            }
            // `memberTypes` lists several: the first.
            let one = node.attr("memberTypes").map(|all| {
                let first = all.split_whitespace().next().unwrap_or_default();
                let name = node.qname(first);
                let found = self.schemas.find(Kind::Type, &name);
                (name, found)
            });
            let named = one.or_else(|| {
                let from = ["base", "type", "itemType"].iter();
                from.filter_map(|a| self.schemas.named(Kind::Type, at, a))
                    .next()
            });
            match named {
                Some((_, Some(next))) => at = next,
                Some((name, None)) if *name.0 == *XSD => return escape(built_in(&name.1)),
                Some(_) => return String::new(),
                None => match node.first(XSD, "simpleType") {
                    Some(own) => at.node = own,
                    None => return "string".to_owned(),
                },
            }
        }
        String::new()
    }

    /// What stands in an element of the type, or in a group.
    fn content(&mut self, at: Part<'a>) {
        self.schemas.spend(at.node.weight());
        self.nested += 1;
        for child in at.node.children.iter().filter(|c| *c.ns == *XSD) {
            let child = Part {
                node: child,
                schema: at.schema,
            };
            match child.node.name.as_str() {
                "complexContent" | "restriction" if !self.step() => {}
                "complexContent" => self.content(child),
                "extension" if self.step() => {
                    match self.schemas.named(Kind::Type, child, "base") {
                        Some((_, Some(base))) if self.enter(base.node) => {
                            self.content(base);
                            self.inside.pop();
                        }
                        Some((name, None)) if *name.0 != *XSD => self.missing(&name),
                        _ => {}
                    }
                    self.content(child);
                }
                "restriction" => self.content(child),
                "element" | "sequence" | "all" | "choice" | "group" | "any" => {
                    self.particle(child);
                }
                _ => {}
            }
        }
        self.nested -= 1;
    }

    /// One part of a content model, as a comment when it may be left out.
    fn particle(&mut self, at: Part<'a>) {
        if at.node.attr("maxOccurs") == Some("0") || !self.step() {
            return;
        }
        let optional = at.node.attr("minOccurs") == Some("0");
        if optional && self.again(at) {
            if let Some(tag) = self.tag_of(at) {
                self.note(&format!("optional: {tag}, which holds the same again"));
            }
            return;
        }
        if !optional || self.in_comment {
            return self.one(at);
        }
        if self.is_short() {
            return;
        }
        let before = std::mem::take(&mut self.out);
        self.before = before.len();
        self.in_comment = true;
        self.one(at);
        self.in_comment = false;
        self.before = 0;
        let inner = std::mem::replace(&mut self.out, before);
        let inner = no_hyphens(inner.trim_end());
        match inner.lines().count() {
            0 => {}
            1 => self.line(&format!("<!-- optional: {} -->", inner.trim_start())),
            _ => {
                self.line("<!-- optional:");
                let _ = writeln!(self.out, "{inner}");
                self.line("-->");
            }
        }
        // Only its notes are left of a part that has nothing to write.
        let of = match inner.is_empty() {
            true => "optional",
            false => "in the optional part above",
        };
        for text in std::mem::take(&mut self.later) {
            self.note(&format!("{of}: {text}"));
        }
    }

    /// Whether an element's type is one the sample is inside of.
    fn again(&self, at: Part<'a>) -> bool {
        if at.node.name != "element" {
            return false;
        }
        let target = match self.schemas.named(Kind::Element, at, "ref") {
            Some((_, Some(part))) => part,
            _ => at,
        };
        self.schemas.spend(at.node.weight() + target.node.weight());
        let named = self.schemas.named(Kind::Type, target, "type");
        let named = named.and_then(|(_, found)| found).map(|p| p.node);
        let own = named.or_else(|| target.node.first(XSD, "complexType"));
        own.is_some_and(|node| self.inside.contains(&std::ptr::from_ref(node)))
    }

    fn one(&mut self, at: Part<'a>) {
        match at.node.name.as_str() {
            "element" => self.element(at),
            "any" => self.note("any element may stand here"),
            "choice" => self.choice(at),
            "group" => match self.schemas.named(Kind::Group, at, "ref") {
                Some((_, Some(group))) if self.enter(group.node) => {
                    self.content(group);
                    self.inside.pop();
                }
                Some((name, None)) => self.missing(&name),
                _ => {}
            },
            // `sequence` and `all`: as deep as the file is, which has a limit.
            _ => self.content(at),
        }
    }

    fn choice(&mut self, at: Part<'a>) {
        self.schemas.spend(at.node.weight());
        let parts = ["element", "sequence", "choice", "group", "any"];
        let of_choice = at.node.children.iter();
        let mut of_choice = of_choice
            .filter(|c| *c.ns == *XSD && parts.contains(&c.name.as_str()))
            .map(|node| Part {
                node,
                schema: at.schema,
            });
        let Some(first) = of_choice.next() else {
            return;
        };
        self.particle(first);
        let mut names = Vec::new();
        for part in of_choice {
            if names.len() == MAX_NAMED {
                names.push("…".to_owned());
                break;
            }
            names.extend(self.words(part));
        }
        if !names.is_empty() {
            // Below the whole optional part a note has to say in place of what.
            let first = self.in_comment.then(|| self.words(first)).flatten();
            let first = first.map_or(String::new(), |first| format!("{first}, "));
            self.note(&format!("{first}or instead: {}", names.join(", ")));
        }
    }

    /// What another branch of a choice is called: its element, or the elements of its sequence.
    fn words(&mut self, at: Part<'a>) -> Option<String> {
        if !self.step() {
            return None;
        }
        self.schemas.spend(at.node.weight());
        match at.node.name.as_str() {
            "element" => self.tag_of(at),
            "any" => Some("any element".to_owned()),
            "group" => at.node.attr("ref").map(escape),
            _ => {
                let mut names = Vec::new();
                for node in at.node.children.iter().filter(|c| *c.ns == *XSD) {
                    let part = Part {
                        node,
                        schema: at.schema,
                    };
                    names.extend(self.words(part));
                }
                (!names.is_empty()).then(|| names.join(" + "))
            }
        }
    }
}
