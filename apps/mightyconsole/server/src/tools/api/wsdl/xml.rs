//! A small XML tree for WSDL files and XML schemas: elements with their namespace, their
//! attributes without one and the prefixes in scope. Text is not kept: nothing the import reads
//! stands in it.
//!
//! The files come from outside, so a document type declaration is refused wherever it stands
//! (DOC-41 §1 question 8), no entity but XML's own five is known, and depth and size are bounded.

use std::collections::HashMap;
use std::rc::Rc;

use quick_xml::XmlVersion;
use quick_xml::events::{BytesStart, Event};
use quick_xml::name::PrefixDeclaration;
use quick_xml::reader::Reader;

use super::ApiWsdlWhy;

/// Elements in elements, at most (DOC-41 §6).
pub const MAX_DEPTH: usize = 64;
/// Elements and attributes of all the files read together: they bound the memory of the tree.
pub const MAX_NODES: usize = 500_000;
/// Attributes of one element.
const MAX_ATTRIBUTES: usize = 256;
/// One attribute's value, as the file writes it: names and namespaces are looked up again and again.
const MAX_VALUE: usize = 8 * 1024;

pub const XSD: &str = "http://www.w3.org/2001/XMLSchema";
pub const XML: &str = "http://www.w3.org/XML/1998/namespace";

/// The prefixes an element declares, on top of those around it.
#[derive(Debug, Default)]
struct Scope {
    around: Option<Rc<Scope>>,
    prefixes: HashMap<String, Rc<str>>,
    /// Scopes a lookup may go through.
    depth: usize,
}

impl Scope {
    fn get(&self, prefix: &str) -> Option<&Rc<str>> {
        let mut at = Some(self);
        while let Some(scope) = at {
            if let Some(ns) = scope.prefixes.get(prefix) {
                return Some(ns);
            }
            at = scope.around.as_deref();
        }
        None
    }
}

/// A namespace and a name in it.
pub type Name = (Rc<str>, String);

#[derive(Debug)]
pub struct Node {
    pub ns: Rc<str>,
    pub name: String,
    attributes: Vec<(String, String)>,
    pub children: Vec<Node>,
    scope: Rc<Scope>,
}

impl Node {
    pub fn is(&self, ns: &str, name: &str) -> bool {
        self.name == name && *self.ns == *ns
    }

    pub fn attr(&self, name: &str) -> Option<&str> {
        let found = self.attributes.iter().find(|(n, _)| n == name);
        found.map(|(_, value)| value.as_str())
    }

    pub fn all<'a>(&'a self, ns: &'a str, name: &'a str) -> impl Iterator<Item = &'a Node> {
        self.children.iter().filter(move |c| c.is(ns, name))
    }

    pub fn first(&self, ns: &str, name: &str) -> Option<&Node> {
        self.children.iter().find(|c| c.is(ns, name))
    }

    /// `prefix:name` as this element's prefixes read it. A prefix nobody declared reads as no
    /// namespace: what it names is then not found, and said so.
    pub fn qname(&self, text: &str) -> Name {
        let text = text.trim();
        let (prefix, name) = text.split_once(':').unwrap_or(("", text));
        let ns = self.scope.get(prefix).cloned();
        (ns.unwrap_or_else(|| Rc::from("")), name.to_owned())
    }

    /// What looking at this element and once through its children costs ([`super::sample::Schemas`]).
    pub fn weight(&self) -> usize {
        1 + self.children.len() + self.attributes.len() + self.scope.depth
    }

    /// The attribute `name` as a qualified name.
    pub fn named(&self, name: &str) -> Option<Name> {
        self.attr(name).map(|text| self.qname(text))
    }

    /// The prefix this element's surroundings give `ns`.
    pub fn prefix_of(&self, ns: &str) -> Option<&str> {
        let mut at = Some(&*self.scope);
        while let Some(scope) = at {
            let named = scope.prefixes.iter();
            // The smallest, so that the same file always gives the same sample.
            let found = named.filter(|(p, n)| !p.is_empty() && ***n == *ns);
            if let Some((prefix, _)) = found.min() {
                return Some(prefix);
            }
            at = scope.around.as_deref();
        }
        None
    }
}

/// Why a file is not read, and the line.
#[derive(Debug, PartialEq, Eq)]
pub struct Refused {
    pub why: ApiWsdlWhy,
    pub line: Option<u32>,
}

/// Reads a file. `left` is what remains of [`MAX_NODES`] for all of them.
pub fn read(bytes: &[u8], left: &mut usize) -> Result<Node, Refused> {
    let text = std::str::from_utf8(bytes).map_err(|_| Refused {
        why: ApiWsdlWhy::NotUtf8,
        line: None,
    })?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    // Where the part that is being read begins.
    let mut at = 0;
    tree(text, left, &mut at).map_err(|why| {
        let before = text.as_bytes().get(..at).unwrap_or_default();
        let line = before.iter().filter(|b| **b == b'\n').count() + 1;
        Refused {
            why,
            line: u32::try_from(line).ok(),
        }
    })
}

fn tree(text: &str, left: &mut usize, at: &mut usize) -> Result<Node, ApiWsdlWhy> {
    let mut reader = Reader::from_str(text);
    let mut open: Vec<Node> = Vec::new();
    let mut root = None;
    let mut close = |node: Node, open: &mut Vec<Node>| match open.last_mut() {
        // What people read about a type or an operation is not kept.
        Some(_) if node.name == "documentation" || node.name == "annotation" => Ok(()),
        Some(parent) => {
            parent.children.push(node);
            Ok(())
        }
        None if root.is_some() => Err(ApiWsdlWhy::NotXml),
        None => {
            root = Some(node);
            Ok(())
        }
    };
    loop {
        *at = usize::try_from(reader.buffer_position()).unwrap_or(0);
        match reader.read_event().map_err(|_| ApiWsdlWhy::NotXml)? {
            Event::DocType(_) => return Err(ApiWsdlWhy::Dtd),
            Event::Start(tag) => {
                let node = element(&tag, open.last(), left)?;
                if open.len() == MAX_DEPTH {
                    return Err(ApiWsdlWhy::TooDeep);
                }
                open.push(node);
            }
            Event::Empty(tag) => {
                let node = element(&tag, open.last(), left)?;
                close(node, &mut open)?;
            }
            Event::End(_) => {
                let node = open.pop().ok_or(ApiWsdlWhy::NotXml)?;
                close(node, &mut open)?;
            }
            Event::Eof if open.is_empty() => return root.ok_or(ApiWsdlWhy::NotXml),
            Event::Eof => return Err(ApiWsdlWhy::NotXml),
            _ => {}
        }
    }
}

fn element(
    tag: &BytesStart<'_>,
    parent: Option<&Node>,
    left: &mut usize,
) -> Result<Node, ApiWsdlWhy> {
    let mut spend = || {
        *left = left.checked_sub(1).ok_or(ApiWsdlWhy::TooLarge)?;
        Ok(())
    };
    spend()?;
    let mut prefixes = HashMap::new();
    let mut attributes = Vec::new();
    let mut all = tag.attributes();
    // Its own check for a name given twice looks through all of them each time.
    for (n, attribute) in all.with_checks(false).enumerate() {
        if n == MAX_ATTRIBUTES {
            return Err(ApiWsdlWhy::TooLarge);
        }
        spend()?;
        let attribute = attribute.map_err(|_| ApiWsdlWhy::NotXml)?;
        if attribute.value.len() > MAX_VALUE {
            return Err(ApiWsdlWhy::TooLarge);
        }
        let value = attribute
            .normalized_value(XmlVersion::Implicit1_0)
            .map_err(|_| ApiWsdlWhy::NotXml)?;
        match attribute.key.as_namespace_binding() {
            Some(PrefixDeclaration::Default) => {
                prefixes.insert(String::new(), Rc::from(&*value));
            }
            Some(PrefixDeclaration::Named(prefix)) => {
                prefixes.insert(prefix.to_owned(), Rc::from(&*value));
            }
            None if attribute.key.prefix().is_none() => {
                attributes.push((attribute.key.as_ref().to_owned(), value.into_owned()));
            }
            None => {}
        }
    }
    let around = parent.map(|p| Rc::clone(&p.scope));
    let scope = match around {
        Some(around) if prefixes.is_empty() => around,
        around => Rc::new(Scope {
            depth: 1 + around.as_ref().map_or(0, |a| a.depth),
            around,
            prefixes,
        }),
    };
    let (name, prefix) = tag.name().decompose();
    let ns = match prefix {
        Some(prefix) if prefix.as_ref() == "xml" => Rc::from(XML),
        Some(prefix) => Rc::clone(scope.get(prefix.as_ref()).ok_or(ApiWsdlWhy::NotXml)?),
        None => scope.get("").cloned().unwrap_or_else(|| Rc::from("")),
    };
    Ok(Node {
        ns,
        name: name.as_ref().to_owned(),
        attributes,
        children: Vec::new(),
        scope,
    })
}
