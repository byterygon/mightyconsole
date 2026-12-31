//! GraphQL documents (DOC-41 §1 question 1, §5.2): which operation a send runs decides who may
//! send it, so the document is read here after everything was filled in, and the bytes that leave
//! are built from the text that was read ([`Filled::body`]).
//!
//! The parser goes down a document by recursion and checks its own depth only when it is done, so
//! [`scan`] bounds the nesting first, in one pass. It also refuses what two parsers may read in
//! two ways: characters some of them take for a line's end, and definitions that do not start with
//! a whole keyword. The parser refuses some valid documents, so it is given another writing of the
//! same tokens ([`legible`]); what is sent stays the text itself. What cannot be read clearly is
//! not an error: it needs `api.write`.

use std::borrow::Cow;

use async_graphql_parser::types::{DocumentOperations, OperationType};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;
use url::Url;

use super::build::{self, Refused, Target};

pub mod changes;
pub mod fits;
pub mod introspect;
pub mod schema;
pub mod socket;

/// A document read for its operation at most.
pub const MAX_DOCUMENT: usize = 256 * 1024;
/// A name at most: some texts repeat it for everything below it.
const MAX_NAME: usize = 512;
/// Brackets in brackets, of any kind.
pub const MAX_DEPTH: usize = 64;

/// What an answer to a query or a mutation may be (§5.2), and to a subscription over events.
pub const ACCEPT: &str = "application/graphql-response+json, application/json;q=0.9";
pub const JSON: &str = "application/json";
pub const ACCEPT_EVENTS: &str = "text/event-stream";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiGraphqlOperation {
    Query,
    Mutation,
    Subscription,
}

impl ApiGraphqlOperation {
    pub fn as_str(self) -> &'static str {
        match self {
            ApiGraphqlOperation::Query => "query",
            ApiGraphqlOperation::Mutation => "mutation",
            ApiGraphqlOperation::Subscription => "subscription",
        }
    }
}

/// The operation a send runs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Operation {
    pub kind: ApiGraphqlOperation,
    pub name: Option<String>,
    /// A server older than block strings may read another operation: a block string holds a `"`.
    pub two_ways: bool,
}

/// A request's GraphQL parts with everything filled in.
#[derive(Debug, Clone, PartialEq)]
pub struct Filled {
    pub query: String,
    /// A JSON object.
    pub variables: Option<Value>,
    pub operation_name: Option<String>,
    /// What `connection_init` carries, a JSON object.
    pub init: Option<Value>,
}

impl Filled {
    /// The body of a `POST`, and the payload of `subscribe`.
    pub fn body(&self) -> Value {
        let mut out = json!({ "query": self.query });
        if let Some(name) = &self.operation_name {
            out["operationName"] = json!(name);
        }
        if let Some(variables) = &self.variables {
            out["variables"] = variables.clone();
        }
        out
    }

    /// The query parameters of a `GET`.
    pub fn params(&self) -> Vec<(String, String)> {
        let mut out = vec![("query".to_owned(), self.query.clone())];
        if let Some(name) = &self.operation_name {
            out.push(("operationName".to_owned(), name.clone()));
        }
        if let Some(variables) = &self.variables {
            out.push(("variables".to_owned(), variables.to_string()));
        }
        out
    }

    /// The operation that runs, or why nobody can say. Off the async threads: it is work of the
    /// document's size.
    pub async fn operation(&self) -> Result<Operation, String> {
        let (query, name) = (self.query.clone(), self.operation_name.clone());
        let read = tokio::task::spawn_blocking(move || operation(&query, name.as_deref()));
        read.await
            .unwrap_or_else(|_| Err("the document could not be read".to_owned()))
    }
}

/// `text` as a JSON object; `None` when it is empty.
pub fn object(field: &str, text: &str) -> Result<Option<Value>, Refused> {
    if text.trim().is_empty() {
        return Ok(None);
    }
    let value = serde_json::from_str::<Value>(text)
        .ok()
        .filter(Value::is_object);
    value.map(Some).ok_or_else(|| Refused {
        field: field.to_owned(),
        message: "a JSON object".into(),
        names: Vec::new(),
    })
}

/// The operation of `document` that runs when `picked` is sent as `operationName`.
pub fn operation(document: &str, picked: Option<&str>) -> Result<Operation, String> {
    if document.trim().is_empty() {
        return Err("it has no document".to_owned());
    }
    if document.len() > MAX_DOCUMENT {
        return Err(format!("the document is over {} KiB", MAX_DOCUMENT / 1024));
    }
    let starts = ["query", "mutation", "subscription", "fragment"];
    scan(document, Some(&starts))?;
    let read = async_graphql_parser::parse_query(legible(document, false)?)
        .map_err(|e| format!("the document is not valid: {}", at(&e)))?;
    let (name, found) = match &read.operations {
        DocumentOperations::Single(one) => match picked {
            None => (None, one),
            // The name is filled in: it may be a secret.
            Some(_) => return Err("the document has no operation of that name".to_owned()),
        },
        DocumentOperations::Multiple(all) => {
            let one = match picked {
                Some(name) => all.get_key_value(name),
                None if all.len() == 1 => all.iter().next(),
                None => return Err("it has several operations: choose one".to_owned()),
            };
            let (name, one) =
                one.ok_or_else(|| "the document has no operation of that name".to_owned())?;
            (Some(name.to_string()), one)
        }
    };
    Ok(Operation {
        kind: match found.node.ty {
            OperationType::Query => ApiGraphqlOperation::Query,
            OperationType::Mutation => ApiGraphqlOperation::Mutation,
            OperationType::Subscription => ApiGraphqlOperation::Subscription,
        },
        name,
        two_ways: quote_in_block(document),
    })
}

/// Whether a block string of `text` holds a `"`, escaped or not. A server from before block
/// strings reads `"""` as an empty string and the start of another one, which ends at that `"`:
/// what is text here is an operation there. Without one both read the strings to the same end.
fn quote_in_block(text: &str) -> bool {
    tokens(text).flatten().any(|(from, to)| {
        let token = &text.as_bytes()[from..to];
        token.starts_with(b"\"\"\"") && token[3..token.len() - 3].contains(&b'"')
    })
}

/// Where a document or a schema is wrong. The parser's own words repeat the whole line, which may
/// hold a secret or megabytes.
pub fn at(e: &async_graphql_parser::Error) -> String {
    match e.positions().next() {
        Some(p) => format!("line {}, column {}", p.line, p.column),
        None => "it breaks a rule of GraphQL".to_owned(),
    }
}

/// The tokens of `text` as `(from, to)`, comments too: a string is one, a mark and each byte that
/// is not ASCII are one each. `None` for a string without its end.
fn tokens(text: &str) -> impl Iterator<Item = Option<(usize, usize)>> + '_ {
    let bytes = text.as_bytes();
    let mut n = 0;
    std::iter::from_fn(move || {
        while matches!(bytes.get(n), Some(b' ' | b',' | b'\t' | b'\n' | b'\r')) {
            n += 1;
        }
        let from = n;
        let first = *bytes.get(n)?;
        n += 1;
        match first {
            b'#' => {
                while n < bytes.len() && !matches!(bytes[n], b'\n' | b'\r') {
                    n += 1;
                }
            }
            b'"' if bytes[n..].starts_with(b"\"\"") => {
                n += 2;
                loop {
                    match bytes.get(n) {
                        None => return Some(None),
                        Some(b'\\') if bytes[n + 1..].starts_with(b"\"\"\"") => n += 4,
                        Some(b'"') if bytes[n + 1..].starts_with(b"\"\"") => {
                            n += 3;
                            break;
                        }
                        Some(_) => n += 1,
                    }
                }
            }
            b'"' => loop {
                match bytes.get(n) {
                    None | Some(b'\n' | b'\r') => return Some(None),
                    Some(b'\\') => n += 2,
                    Some(b'"') => {
                        n += 1;
                        break;
                    }
                    Some(_) => n += 1,
                }
            },
            b if in_name(b) => {
                while n < bytes.len() && in_name(bytes[n]) {
                    n += 1;
                }
            }
            _ => {}
        }
        Some(Some((from, n)))
    })
}

fn in_name(b: u8) -> bool {
    b == b'_' || b.is_ascii_alphanumeric()
}

/// Bounds the nesting of `text` in one pass, over strings and comments as GraphQL has them.
/// `starts`: the names a definition may start with, when that is checked: a document that decides
/// who may send it. Answers how many words, strings and marks there are.
pub fn scan(text: &str, starts: Option<&[&str]>) -> Result<usize, String> {
    // A byte order mark, and what is a line's end for some readers and not for others.
    let odd = |c: char| {
        matches!(c, '\u{feff}' | '\u{85}' | '\u{2028}' | '\u{2029}')
            || (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    };
    if starts.is_some() && text.contains(odd) {
        return Err("the document has control characters".to_owned());
    }
    let (mut depth, mut start, mut words) = (0usize, true, 0);
    for token in tokens(text) {
        let (from, to) =
            token.ok_or_else(|| "the document has a string without its end".to_owned())?;
        words += 1;
        match text.as_bytes()[from] {
            b'{' | b'[' | b'(' => {
                (depth, start) = (depth + 1, false);
                if depth > MAX_DEPTH {
                    return Err(format!("the document is nested over {MAX_DEPTH} deep"));
                }
            }
            b @ (b'}' | b']' | b')') => {
                depth = depth
                    .checked_sub(1)
                    .ok_or_else(|| "the document closes a bracket it did not open".to_owned())?;
                start |= depth == 0 && b == b'}';
            }
            b if in_name(b) => {
                if to - from > MAX_NAME {
                    return Err(format!("a name is over {MAX_NAME} long"));
                }
                let known = |starts: &[&str]| starts.contains(&&text[from..to]);
                if std::mem::take(&mut start) && !starts.is_none_or(known) {
                    return Err("a definition starts with an unknown word".to_owned());
                }
            }
            _ => {}
        }
    }
    Ok(words)
}

// What the parser does not take ------------------------------------------------------------------

/// Names the parser takes for the word they start with, and what stands for that start: of the
/// same length, so every place stays.
const SPARED: [(&str, &str); 3] = [("null", "nULl"), ("true", "tRUe"), ("false", "fALSe")];

/// What a bracket holds.
#[derive(Clone, Copy, PartialEq, Eq)]
enum In {
    /// Names with their types.
    Declared,
    /// Names with their values: arguments.
    Given,
    /// The same as one value.
    Object,
    /// Values.
    List,
    /// The values an enumeration declares.
    Values,
    Other,
}

/// `text`, which [`scan`] accepted, as the parser takes it: that refuses a space inside a type and
/// a value whose name starts with `null`, `true` or `false`. What stands between the tokens of a
/// type goes after it, and such a value is written in another way, of the same length, until
/// [`plain`] gives it back. The tokens and their order stay, and so do all other names: those of
/// operations too.
///
/// `schema`: of a schema's text the description of `schema` is blank, and an extension that only
/// adds interfaces to an interface gets a directive, which nobody keeps.
pub fn legible(text: &str, schema: bool) -> Result<Cow<'_, str>, String> {
    let bytes = text.as_bytes();
    let all = tokens(text).flatten();
    let all: Vec<(usize, usize)> = all.filter(|(from, _)| bytes[*from] != b'#').collect();
    let word = |n: usize| all.get(n).map_or(&b""[..], |(from, to)| &bytes[*from..*to]);
    let mut within: Vec<In> = Vec::new();
    let (mut out, mut done) = (Vec::new(), 0);
    // Outside of brackets: the next `{` is an enumeration's, the next word is a name.
    let (mut values, mut name_next) = (false, false);
    for (n, &(from, to)) in all.iter().enumerate() {
        let before = |back: usize| n.checked_sub(back).map_or(&b""[..], word);
        let top = within.last().copied();
        let value = match before(1) {
            b":" => matches!(top, Some(In::Given | In::Object)),
            b"=" => top.is_some(),
            b"$" | b"@" => false,
            _ => matches!(top, Some(In::List | In::Values)),
        };
        match bytes[from] {
            b'(' => {
                // A directive's use has values, its declaration has types.
                let used = before(2) == b"@" && !(schema && before(3) == b"directive");
                within.push(match (schema || top.is_none()) && !used {
                    true => In::Declared,
                    false => In::Given,
                });
            }
            b'{' if top.is_none() && values => within.push(In::Values),
            b'"' if schema && top.is_none() && word(n + 1) == b"schema" => {
                out.extend_from_slice(&bytes[done..from]);
                let line = |b: &u8| matches!(b, b'\n' | b'\r');
                out.extend(
                    bytes[from..to]
                        .iter()
                        .map(|b| if line(b) { *b } else { b' ' }),
                );
                done = to;
            }
            b'{' => within.push(if value { In::Object } else { In::Other }),
            b'[' => within.push(if value { In::List } else { In::Other }),
            b')' | b'}' | b']' => drop(within.pop()),
            b':' if top == Some(In::Declared) || (schema && top == Some(In::Other)) => {
                let Some(end) = type_end(&word, n + 1) else {
                    continue;
                };
                let ty = &all[n + 1..end];
                out.extend_from_slice(&bytes[done..ty[0].0]);
                ty.iter()
                    .for_each(|t| out.extend_from_slice(&bytes[t.0..t.1]));
                let gaps = ty.windows(2).map(|two| &bytes[two[0].1..two[1].0]);
                gaps.for_each(|gap| out.extend_from_slice(gap));
                done = ty[ty.len() - 1].1;
            }
            b if in_name(b) => {
                let name = &text[from..to];
                if SPARED.iter().any(|(_, spared)| name.starts_with(spared)) {
                    return Err("a name starts with nULl, tRUe or fALSe".to_owned());
                }
                let longer = |word: &str| name.len() > word.len() && name.starts_with(word);
                if let Some((word, spared)) = SPARED.iter().find(|(word, _)| longer(word))
                    && value
                {
                    out.extend_from_slice(&bytes[done..from]);
                    out.extend_from_slice(spared.as_bytes());
                    done = from + word.len();
                }
                if !schema || top.is_some() {
                    continue;
                }
                let named = name_next || matches!(before(1), b"@" | b"&" | b"|" | b"=");
                name_next = !named && NAMED_AFTER.contains(&name);
                if !named {
                    values = name == "enum";
                    if let Some(end) = bare_extension(&word, n) {
                        let end = all[end - 1].1;
                        out.extend_from_slice(&bytes[done..end]);
                        out.extend_from_slice(b" @_");
                        done = end;
                    }
                }
            }
            _ => {}
        }
    }
    if done == 0 {
        return Ok(Cow::Borrowed(text));
    }
    out.extend_from_slice(&bytes[done..]);
    String::from_utf8(out)
        .map(Cow::Owned)
        .map_err(|_| "the document is not text".to_owned())
}

/// The words of a schema's text after which a name stands.
const NAMED_AFTER: [&str; 8] = [
    "enum",
    "type",
    "interface",
    "union",
    "scalar",
    "input",
    "implements",
    "on",
];

/// Where `extend interface A implements B & C` ends that starts at the token `n`, when nothing
/// more belongs to it.
fn bare_extension<'a>(word: &dyn Fn(usize) -> &'a [u8], n: usize) -> Option<usize> {
    let starts =
        [word(n), word(n + 1), word(n + 3)] == [&b"extend"[..], b"interface", b"implements"];
    let name = |n: usize| word(n).first().is_some_and(|b| in_name(*b));
    let mut end = starts.then_some(n + 4)?;
    end += usize::from(word(end) == b"&");
    while name(end) {
        end += 1;
        if word(end) != b"&" {
            return Some(end).filter(|end| !matches!(word(*end), b"{" | b"@"));
        }
        end += 1;
    }
    None
}

/// Where the type that starts at the token `n` ends.
fn type_end<'a>(word: &dyn Fn(usize) -> &'a [u8], mut n: usize) -> Option<usize> {
    let mut deep = 0;
    while word(n) == b"[" {
        (n, deep) = (n + 1, deep + 1);
    }
    word(n).first().filter(|b| in_name(**b))?;
    n += 1;
    loop {
        n += usize::from(word(n) == b"!");
        if deep == 0 {
            return Some(n);
        }
        if word(n) != b"]" {
            return None;
        }
        (n, deep) = (n + 1, deep - 1);
    }
}

/// The name of a value of a document that [`legible`] wrote.
pub fn plain(name: &str) -> Cow<'_, str> {
    let found = SPARED.iter().find_map(|(word, spared)| {
        let rest = name.strip_prefix(spared)?;
        Some(format!("{word}{rest}"))
    });
    found.map_or(Cow::Borrowed(name), Cow::Owned)
}

// Where it goes ----------------------------------------------------------------------------------

/// `address` with the query of `target`: what the credential and the person put there.
pub fn retarget(target: &Target, address: &Url) -> Target {
    let path = address.path();
    Target {
        path_query: match target.query() {
            Some(query) => format!("{path}?{query}"),
            None => path.to_owned(),
        },
        base: address.clone(),
    }
}

/// `target` without the query parameters `names`.
pub fn without(target: &Target, names: &[(String, String)]) -> Target {
    let named = |pair: &str| {
        let name = pair.split('=').next().unwrap_or_default();
        names.iter().any(|(n, _)| n == name)
    };
    let query = target.query().unwrap_or_default().split('&');
    let kept: Vec<&str> = query.filter(|p| !p.is_empty() && !named(p)).collect();
    let path = target.path();
    Target {
        base: target.base.clone(),
        path_query: match kept.is_empty() {
            true => path.to_owned(),
            false => format!("{path}?{}", kept.join("&")),
        },
    }
}

/// An address the API's editors set. A WebSocket is asked for over HTTP, so `ws` and `wss` read
/// as `http` and `https`; the second value says that it was one.
pub fn address(text: &str) -> Option<(Url, bool)> {
    let text = text.trim();
    let (text, socket) = match text.split_once("://") {
        Some((s, rest)) if s.eq_ignore_ascii_case("ws") => (format!("http://{rest}"), true),
        Some((s, rest)) if s.eq_ignore_ascii_case("wss") => (format!("https://{rest}"), true),
        _ => (text.to_owned(), false),
    };
    Some((Url::parse(&text).ok()?, socket))
}

/// Headers with which some servers read another method, host, path or body than the one sent.
const TURNS: [&str; 17] = [
    "forwarded",
    "content-encoding",
    "content-location",
    "x-host",
    "x-http-method",
    "x-http-method-override",
    "x-method-override",
    "x-http-path-override",
    "x-original-method",
    "x-original-uri",
    "x-original-url",
    "x-override-url",
    "x-rewrite-url",
    "x-forwarded-host",
    "x-forwarded-path",
    "x-forwarded-prefix",
    "x-forwarded-uri",
];
/// Parameters GraphQL servers read before the body, and the method override of some frameworks.
const READ_FIRST: [&str; 8] = [
    "query",
    "operationname",
    "variables",
    "extensions",
    "id",
    "documentid",
    "method",
    "_method",
];

/// What a `POST` with `api.read` alone is, right before it leaves: whatever a script, a signature
/// or a method of the person's own did to it, it is `expected` at `address` and nothing else.
/// `allowed`: the names of query parameters the API's own methods add.
pub fn only_reads(
    target: &Target,
    headers: &[(String, String)],
    body: &[build::Piece],
    address: &Url,
    allowed: &[&str],
    expected: &[u8],
) -> Result<(), String> {
    let at = |u: &Url| {
        (
            u.scheme().to_owned(),
            u.host_str().map(str::to_owned),
            u.port(),
        )
    };
    if at(&target.base) != at(address) || target.path() != address.path() {
        return Err("it does not go to the GraphQL address".to_owned());
    }
    only_asks(target, headers, &[])?;
    let mut names = params_of(target).map(|(name, _)| name);
    if names.any(|name| !allowed.contains(&name.as_ref())) {
        return Err("it has a query parameter of its own".to_owned());
    }
    let mut json = 0;
    for (name, value) in headers {
        if header_name(name) == "content-type" {
            json += 1;
            if value != JSON {
                return Err("its content type is not application/json".to_owned());
            }
        }
    }
    if json != 1 {
        return Err("its content type is not application/json".to_owned());
    }
    match body {
        [build::Piece::Bytes(sent)] if sent == expected => Ok(()),
        _ => Err("its body is not the document that was read".to_owned()),
    }
}

/// The same for a `GET`, whose document is in the query: no parameter and no header has a server
/// read another document, method or path than the ones written down. `own`: the parameters of the
/// document. What is told is a name of the lists above, never one that was filled in.
pub fn only_asks(
    target: &Target,
    headers: &[(String, String)],
    own: &[(String, String)],
) -> Result<(), String> {
    let mut own = own.iter();
    for (name, value) in params_of(target) {
        let lower = name.to_ascii_lowercase();
        if let Some(known) = READ_FIRST.iter().find(|n| **n == lower)
            && own.next().is_none_or(|(n, v)| *n != name || *v != value)
        {
            return Err(format!("it has the query parameter {known}"));
        }
    }
    let known = |name: &str| TURNS.iter().find(|n| **n == header_name(name));
    match headers.iter().find_map(|(name, _)| known(name)) {
        Some(name) => Err(format!("it has the header {name}")),
        None => Ok(()),
    }
}

fn params_of(target: &Target) -> url::form_urlencoded::Parse<'_> {
    url::form_urlencoded::parse(target.query().unwrap_or_default().as_bytes())
}

/// Many servers read `_` and `-` in a header's name as one.
fn header_name(name: &str) -> String {
    name.to_ascii_lowercase().replace('_', "-")
}

#[cfg(test)]
mod tests;
