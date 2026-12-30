//! GraphQL documents (DOC-41 §1 question 1, §5.2): which operation a send runs decides who may
//! send it, so the document is read here after everything was filled in, and the bytes that leave
//! are built from the text that was read ([`Filled::body`]).
//!
//! The parser goes down a document by recursion and checks its own depth only when it is done, so
//! [`scan`] bounds the nesting first, in one pass. It also refuses what two parsers may read in
//! two ways: characters some of them take for a line's end, and definitions that do not start with
//! a whole keyword. What cannot be read clearly is not an error: it needs `api.write`.

use async_graphql_parser::types::{DocumentOperations, OperationType};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;
use url::Url;

use super::build::{self, Refused, Target};

pub mod socket;

/// A document read for its operation at most.
pub const MAX_DOCUMENT: usize = 256 * 1024;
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
    let read = async_graphql_parser::parse_query(document)
        .map_err(|e| format!("the document is not valid: {}", at(&e)))?;
    let (name, found) = match &read.operations {
        DocumentOperations::Single(one) => match picked {
            None => (None, one),
            Some(name) => return Err(format!("the document has no operation {name}")),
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

/// Bounds the nesting of `text` in one pass, over strings and comments as GraphQL has them.
/// `starts`: the names a definition may start with, when that is checked.
pub fn scan(text: &str, starts: Option<&[&str]>) -> Result<(), String> {
    // A byte order mark, and what is a line's end for some readers and not for others.
    let odd = |c: char| {
        matches!(c, '\u{feff}' | '\u{85}' | '\u{2028}' | '\u{2029}')
            || (c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
    };
    if text.contains(odd) {
        return Err("the document has control characters".to_owned());
    }
    let bytes = text.as_bytes();
    let open = || Err("the document has a string without its end".to_owned());
    let (mut n, mut depth, mut start) = (0, 0usize, true);
    while n < bytes.len() {
        let from = n;
        n += 1;
        match bytes[from] {
            b'#' => {
                while n < bytes.len() && !matches!(bytes[n], b'\n' | b'\r') {
                    n += 1;
                }
            }
            b'"' if bytes[n..].starts_with(b"\"\"") => {
                n += 2;
                loop {
                    match bytes.get(n) {
                        None => return open(),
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
                    None | Some(b'\n' | b'\r') => return open(),
                    Some(b'\\') => n += 2,
                    Some(b'"') => {
                        n += 1;
                        break;
                    }
                    Some(_) => n += 1,
                }
            },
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
            b if b == b'_' || b.is_ascii_alphanumeric() => {
                while n < bytes.len() && (bytes[n] == b'_' || bytes[n].is_ascii_alphanumeric()) {
                    n += 1;
                }
                let known = |starts: &[&str]| starts.contains(&&text[from..n]);
                if std::mem::take(&mut start) && !starts.is_none_or(known) {
                    return Err("a definition starts with an unknown word".to_owned());
                }
            }
            _ => {}
        }
    }
    Ok(())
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
    for (name, _) in url::form_urlencoded::parse(target.query().unwrap_or_default().as_bytes()) {
        if !allowed.contains(&name.as_ref())
            || READ_FIRST.contains(&name.to_ascii_lowercase().as_str())
        {
            return Err(format!("it has the query parameter {}", clip(&name)));
        }
    }
    let mut json = 0;
    for (name, value) in headers {
        // Many servers read `_` and `-` in a header's name as one.
        let name = name.to_ascii_lowercase().replace('_', "-");
        if TURNS.contains(&name.as_str()) {
            return Err(format!("it has the header {}", clip(&name)));
        }
        if name == "content-type" {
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

fn clip(text: &str) -> String {
    super::send::clip(text, 64)
}

#[cfg(test)]
mod tests;
