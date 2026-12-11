//! Reading an OpenAPI document (DOC-30 §3.3): JSON or YAML, OpenAPI 3.0/3.1 or Swagger 2.0
//! (converted by `swagger2`), within limits, with the index of its endpoints.
//!
//! The document comes from whoever runs the target: nothing in it is trusted, no external
//! reference is fetched, and its text is data.

use std::collections::HashSet;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

/// The fetched document's size.
pub const MAX_DOCUMENT_BYTES: usize = 32 * 1024 * 1024;
/// How deep the document nests. `serde_json` itself stops at its 128th level, and the copy kept
/// is read back with it, so YAML gets the same limit.
pub const MAX_DEPTH: usize = 127;
pub const MAX_ENDPOINTS: usize = 20_000;
/// A title, a summary, a name in the index: many paths may share one item by reference, so a
/// long text in it is not copied whole for each. The document keeps it.
const MAX_INDEX_TEXT: usize = 1000;
const MAX_ENDPOINT_TAGS: usize = 50;
/// YAML aliases followed (a "billion laughs" document is refused).
pub const MAX_ALIASES: usize = 10_000;

/// The methods a path item may have, in the order OpenAPI lists them.
pub const METHODS: [&str; 8] = [
    "get", "put", "post", "delete", "options", "head", "patch", "trace",
];

/// Why an answer is not a spec this server keeps.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadError {
    /// Not an OpenAPI document (an HTML page, other JSON, a version not read).
    NotASpec(String),
    /// A spec over a limit.
    OverLimit(String),
}

/// An OpenAPI 3 document (a 2.0 one is converted) and its index.
#[derive(Debug, Clone, PartialEq)]
pub struct Document {
    pub value: Value,
    pub index: Index,
}

/// What the endpoint list shows without the document.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Index {
    pub title: String,
    /// `info.version`: the API's own version.
    pub version: String,
    /// The version the document was written in: `3.0.3`, `3.1.0` or `2.0`.
    pub openapi: String,
    pub servers: Vec<ApiServer>,
    /// The document's `tags` in their order, then the ones only endpoints name.
    pub tags: Vec<String>,
    pub endpoints: Vec<ApiEndpoint>,
}

/// A server the spec lists: information only, never adopted (DOC-30 §3.9.2).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiServer {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
}

/// One operation of the spec.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiEndpoint {
    /// The method and the path with its parameters' names blanked: `GET /users/{}/posts`.
    pub key: String,
    pub method: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub operation_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub summary: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub deprecated: bool,
}

/// The endpoint key of `method` and `path` (DOC-30 §3.3).
pub fn endpoint_key(method: &str, path: &str) -> String {
    let mut key = method.to_ascii_uppercase();
    key.push(' ');
    let mut rest = path;
    while let Some(open) = rest.find('{') {
        let Some(close) = rest[open..].find('}') else {
            break;
        };
        key.push_str(&rest[..open]);
        key.push_str("{}");
        rest = &rest[open + close + 1..];
    }
    key.push_str(rest);
    key
}

/// Reads `bytes` as an OpenAPI document.
pub fn read(bytes: &[u8]) -> Result<Document, ReadError> {
    if bytes.len() > MAX_DOCUMENT_BYTES {
        return Err(ReadError::OverLimit(format!(
            "the document is over {} MiB",
            MAX_DOCUMENT_BYTES / (1024 * 1024)
        )));
    }
    let text = std::str::from_utf8(bytes)
        .map_err(|_| ReadError::NotASpec("not UTF-8 text".into()))?
        .trim_start_matches('\u{feff}')
        .trim_start();
    let value = match text.as_bytes().first() {
        None => return Err(ReadError::NotASpec("an empty answer".into())),
        Some(b'<') => return Err(ReadError::NotASpec("HTML, not a spec".into())),
        Some(b'{' | b'[') => serde_json::from_str(text).map_err(|e| {
            if e.to_string().contains("recursion limit") {
                too_deep()
            } else {
                ReadError::NotASpec(format!("not valid JSON: {e}"))
            }
        })?,
        Some(_) => read_yaml(text, false)?,
    };
    from_value(value)
}

/// [`read`] of a parsed document (one found inside a page's script).
pub fn from_value(value: Value) -> Result<Document, ReadError> {
    let Value::Object(root) = value else {
        return Err(ReadError::NotASpec("not an OpenAPI document".into()));
    };
    let openapi = root.get("openapi").map(text_of);
    let swagger = root.get("swagger").map(text_of);
    let (written, root) = match (openapi, swagger) {
        (Some(v), _) if v.starts_with("3.0") || v.starts_with("3.1") => (v, root),
        (Some(v), _) => {
            return Err(ReadError::NotASpec(format!(
                "OpenAPI {}: only 3.0, 3.1 and Swagger 2.0 are read",
                clip(&v, 20)
            )));
        }
        // YAML reads an unquoted 2.0 as a number.
        (None, Some(v)) if v == "2.0" || v == "2" => {
            let converted = super::swagger2::to_openapi3(&root).ok_or_else(|| {
                ReadError::OverLimit("the Swagger 2.0 document is too large as OpenAPI 3".into())
            })?;
            ("2.0".to_owned(), converted)
        }
        (None, Some(v)) => {
            return Err(ReadError::NotASpec(format!(
                "Swagger {}: only 2.0 is read",
                clip(&v, 20)
            )));
        }
        (None, None) => {
            return Err(ReadError::NotASpec(
                "no openapi or swagger version at its top level".into(),
            ));
        }
    };
    let value = Value::Object(root);
    if depth(&value) > MAX_DEPTH {
        return Err(too_deep());
    }
    let index = index(&value, written)?;
    Ok(Document { value, index })
}

/// The document as stored and read back: its index is kept beside it, not made again.
pub fn to_bytes(value: &Value) -> Vec<u8> {
    // serde_json's map is ordered by key (no `preserve_order` in the tree), so a server that
    // only reorders its keys gives the same bytes and no new version.
    serde_json::to_vec(value).unwrap_or_default()
}

fn too_deep() -> ReadError {
    ReadError::OverLimit(format!("the document nests over {MAX_DEPTH} levels"))
}

/// The YAML reader recurses: at [`MAX_DEPTH`] a debug build takes 4 MiB of stack, more than a
/// worker thread has, and a document must never end the process.
const YAML_STACK: usize = 16 * 1024 * 1024;

/// `strict_booleans`: only `true` and `false` are booleans (YAML 1.2).
pub(super) fn read_yaml(text: &str, strict_booleans: bool) -> Result<Value, ReadError> {
    let failed = || ReadError::NotASpec("the YAML reader failed".into());
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("api-yaml".into())
            .stack_size(YAML_STACK)
            .spawn_scoped(scope, || parse_yaml(text, strict_booleans))
            .map_err(|_| failed())?
            .join()
            .unwrap_or_else(|_| Err(failed()))
    })
}

fn parse_yaml(text: &str, strict_booleans: bool) -> Result<Value, ReadError> {
    let limits = serde_saphyr::options! {
        budget: serde_saphyr::budget! {
            max_reader_input_bytes: Some(MAX_DOCUMENT_BYTES),
            max_depth: MAX_DEPTH,
            max_aliases: MAX_ALIASES,
            max_anchors: MAX_ALIASES,
            max_documents: 1,
            // The size is the limit (32 MiB of text): these follow from it, so that a large legal
            // document is never refused for its shape.
            max_events: MAX_DOCUMENT_BYTES,
            max_nodes: MAX_DOCUMENT_BYTES,
            max_total_scalar_bytes: MAX_DOCUMENT_BYTES,
            // An anchor used many times is how generators share schemas.
            enforce_alias_anchor_ratio: false,
        },
        with_snippet: false,
        strict_booleans: strict_booleans,
    };
    serde_saphyr::from_str_with_options(text, limits).map_err(|e| {
        let said = e.to_string();
        let low = said.to_ascii_lowercase();
        if ["budget", "limit", "exceeded"]
            .iter()
            .any(|w| low.contains(w))
        {
            ReadError::OverLimit(format!(
                "the YAML document is over a limit: {}",
                clip(&said, 200)
            ))
        } else {
            ReadError::NotASpec(format!("neither JSON nor YAML: {}", clip(&said, 200)))
        }
    })
}

fn depth(value: &Value) -> usize {
    match value {
        Value::Array(items) => 1 + items.iter().map(depth).max().unwrap_or(0),
        Value::Object(map) => 1 + map.values().map(depth).max().unwrap_or(0),
        _ => 0,
    }
}

/// A string, or a number or boolean as written (YAML's `version: 1.0`).
fn text_of(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        Value::Number(_) | Value::Bool(_) => value.to_string(),
        _ => String::new(),
    }
}

/// `text` cut at `max` characters.
pub(super) fn clip(text: &str, max: usize) -> String {
    match text.char_indices().nth(max) {
        Some((at, _)) => format!("{}…", &text[..at]),
        None => text.to_owned(),
    }
}

/// The path item itself, or the one of this document its `$ref` names.
fn path_item<'a>(root: &'a Value, item: &'a Value) -> Option<&'a Map<String, Value>> {
    match item.get("$ref").and_then(Value::as_str) {
        Some(to) => resolve(root, to)?.as_object(),
        None => item.as_object(),
    }
}

/// An operation where the document has it.
pub(super) struct Operation<'a> {
    pub key: String,
    pub path: &'a str,
    pub method: &'static str,
    pub item: &'a Map<String, Value>,
    pub operation: &'a Value,
}

/// Every operation of `root`, by path and method. Two templates that differ only by a
/// parameter's name are one path to OpenAPI, which forbids them: the first stays.
pub(super) fn operations(root: &Value) -> impl Iterator<Item = Operation<'_>> {
    let mut keys = HashSet::new();
    let paths = root["paths"].as_object().into_iter().flatten();
    paths
        // Not the extensions (`x-…`).
        .filter(|(path, _)| path.starts_with('/'))
        .filter_map(|(path, item)| Some((path.as_str(), path_item(root, item)?)))
        .flat_map(|(path, item)| METHODS.map(|method| (path, item, method)))
        .filter_map(move |(path, item, method)| {
            let operation = item.get(method).filter(|o| o.is_object())?;
            let key = endpoint_key(method, path);
            keys.insert(key.clone()).then_some(Operation {
                key,
                path,
                method,
                item,
                operation,
            })
        })
}

/// What an internal reference (`#/…`) names.
pub fn resolve<'a>(root: &'a Value, reference: &str) -> Option<&'a Value> {
    root.pointer(&percent_decoded(reference.strip_prefix('#')?))
}

pub(super) fn percent_decoded(text: &str) -> String {
    if !text.contains('%') {
        return text.to_owned();
    }
    url::form_urlencoded::parse(format!("p={}", text.replace('+', "%2B")).as_bytes())
        .next()
        .map(|(_, v)| v.into_owned())
        .unwrap_or_default()
}

fn index(root: &Value, openapi: String) -> Result<Index, ReadError> {
    let info = |name: &str| {
        let text = root["info"].get(name).map(text_of).unwrap_or_default();
        clip(&text, MAX_INDEX_TEXT)
    };
    let mut out = Index {
        title: info("title"),
        version: info("version"),
        openapi,
        ..Index::default()
    };
    for server in root["servers"].as_array().into_iter().flatten() {
        if let Some(url) = server["url"].as_str() {
            out.servers.push(ApiServer {
                url: url.to_owned(),
                description: server["description"].as_str().map(str::to_owned),
            });
        }
    }
    let mut tags = HashSet::new();
    let mut tag = |name: &str, all: &mut Vec<String>| {
        if tags.insert(name.to_owned()) {
            all.push(name.to_owned());
        }
    };
    for t in root["tags"].as_array().into_iter().flatten() {
        if let Some(name) = t["name"].as_str() {
            tag(name, &mut out.tags);
        }
    }
    for at in operations(root) {
        if out.endpoints.len() == MAX_ENDPOINTS {
            return Err(ReadError::OverLimit(format!(
                "the document has over {MAX_ENDPOINTS} endpoints"
            )));
        }
        let names: Vec<String> = at.operation["tags"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|t| t.as_str().map(|t| clip(t, MAX_INDEX_TEXT)))
            .take(MAX_ENDPOINT_TAGS)
            .collect();
        for name in &names {
            tag(name, &mut out.tags);
        }
        let own = |field: &str| {
            let text = at.operation[field].as_str();
            text.map(|t| clip(t, MAX_INDEX_TEXT))
        };
        out.endpoints.push(ApiEndpoint {
            key: at.key,
            method: at.method.to_ascii_uppercase(),
            path: at.path.to_owned(),
            operation_id: own("operationId"),
            summary: own("summary"),
            tags: names,
            deprecated: at.operation["deprecated"].as_bool().unwrap_or(false),
        });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn nested(levels: usize) -> Value {
        (1..levels).fold(json!({}), |inner, _| json!({ "a": inner }))
    }

    #[test]
    fn endpoint_keys_blank_the_parameters_names_only() {
        assert_eq!(endpoint_key("get", "/users/{id}"), "GET /users/{}");
        assert_eq!(
            endpoint_key("GET", "/users/{userId}"),
            endpoint_key("get", "/users/{id}")
        );
        assert_eq!(
            endpoint_key("put", "/a/{b}.{c}/D/"),
            "PUT /a/{}.{}/D/",
            "case and the trailing slash count"
        );
        assert_eq!(endpoint_key("get", "/odd/{open"), "GET /odd/{open");
    }

    #[test]
    fn json_and_yaml_give_the_same_document() {
        let yaml = "openapi: 3.0.3\ninfo: {title: Payments, version: 2.4}\npaths:\n  /a/{id}:\n    get:\n      operationId: one\n      tags: [x]\n      responses:\n        200:\n          description: ok\n";
        let from_yaml = read(yaml.as_bytes()).unwrap();
        // An unquoted status is a key like any other.
        assert!(from_yaml.value["paths"]["/a/{id}"]["get"]["responses"]["200"].is_object());
        let json = serde_json::to_vec(&from_yaml.value).unwrap();
        let from_json = read(&json).unwrap();
        assert_eq!(from_yaml, from_json);
        assert_eq!(from_json.index.version, "2.4");
        assert_eq!(from_json.index.endpoints[0].key, "GET /a/{}");
        assert_eq!(from_json.index.tags, ["x"]);
    }

    #[test]
    fn what_is_not_a_spec_says_what_it_is() {
        for (body, said) in [
            ("<!DOCTYPE html>", "HTML"),
            ("", "empty"),
            ("{\"a\": 1}", "no openapi"),
            ("{\"openapi\": \"4.0.0\"}", "OpenAPI 4.0.0"),
            ("{\"swagger\": \"1.2\"}", "Swagger 1.2"),
            ("just text", "not an OpenAPI"),
            ("{\"openapi\": ", "not valid JSON"),
            ("a: [", "neither JSON nor YAML"),
        ] {
            match read(body.as_bytes()) {
                Err(ReadError::NotASpec(why)) => assert!(why.contains(said), "{body}: {why}"),
                other => panic!("{body}: {other:?}"),
            }
        }
    }

    #[test]
    fn nesting_stops_at_the_limit_in_both_formats() {
        // The root object is one level more.
        let spec = |levels| json!({ "openapi": "3.0.0", "x-deep": nested(levels - 1) });
        let yaml = |levels: usize| {
            let mut out = "openapi: 3.0.0\nx-deep:".to_owned();
            for at in 1..levels - 1 {
                out.push_str(&format!("\n{}a:", " ".repeat(at)));
            }
            out + " {}\n"
        };
        for levels in [MAX_DEPTH, MAX_DEPTH + 1] {
            for body in [spec(levels).to_string(), yaml(levels)] {
                let got = read(body.as_bytes());
                if levels == MAX_DEPTH {
                    assert!(got.is_ok(), "{levels}: {:?}", got.err());
                } else {
                    assert!(matches!(got, Err(ReadError::OverLimit(_))), "{got:?}");
                }
            }
        }
    }

    #[test]
    fn a_billion_laughs_is_refused() {
        let mut body =
            "openapi: 3.0.0\na0: &a0 [lol, lol, lol, lol, lol, lol, lol, lol, lol]\n".to_owned();
        for n in 1..12 {
            let before = vec![format!("*a{}", n - 1); 9].join(", ");
            body.push_str(&format!("a{n}: &a{n} [{before}]\n"));
        }
        assert!(matches!(
            read(body.as_bytes()),
            Err(ReadError::OverLimit(_))
        ));
        // Plain reuse, a little under the alias limit, is fine.
        let uses = "  - *s\n".repeat(MAX_ALIASES - 1);
        let many = format!("openapi: 3.0.0\nx-s: &s {{type: string}}\nx-uses:\n{uses}");
        assert!(read(many.as_bytes()).is_ok());
        let over = format!("{many}  - *s\n  - *s\n");
        assert!(matches!(
            read(over.as_bytes()),
            Err(ReadError::OverLimit(_))
        ));
    }

    #[test]
    fn aliases_do_not_nest_past_the_limit() {
        // Each anchor nests 100 levels around the one before: 6,000 levels once followed.
        let mut body = "openapi: 3.0.0\na0: &a0 1\n".to_owned();
        for n in 1..60 {
            body.push_str(&format!(
                "a{n}: &a{n} {}*a{}{}\n",
                "[".repeat(100),
                n - 1,
                " ]".repeat(100)
            ));
        }
        let got = read(body.as_bytes());
        assert!(matches!(got, Err(ReadError::OverLimit(_))), "{got:?}");
    }

    #[test]
    fn a_large_text_repeated_by_aliases_is_refused() {
        let uses = "  - *t\n".repeat(1000);
        let body = format!(
            "openapi: 3.0.0\nx-t: &t {}\nx-uses:\n{uses}",
            "a".repeat(1024 * 1024)
        );
        assert!(matches!(
            read(body.as_bytes()),
            Err(ReadError::OverLimit(_))
        ));
    }

    #[test]
    fn a_large_yaml_document_is_not_refused_for_its_shape() {
        let mut body = "openapi: 3.0.0\npaths:\n".to_owned();
        for n in 0..MAX_ENDPOINTS {
            body.push_str(&format!(
                "  /r{n}/{{id}}:\n    get:\n      operationId: op{n}\n      responses:\n        '200': {{description: ok, content: {{application/json: {{schema: {{type: object}}}}}}}}\n"
            ));
        }
        assert_eq!(
            read(body.as_bytes()).unwrap().index.endpoints.len(),
            MAX_ENDPOINTS
        );
        body.push_str("  /more:\n    get: {}\n");
        assert!(matches!(
            read(body.as_bytes()),
            Err(ReadError::OverLimit(_))
        ));
    }

    #[test]
    fn path_items_by_reference_and_same_paths_are_read_once() {
        let doc = from_value(json!({
            "openapi": "3.1.0",
            "info": { "title": "t", "version": "1" },
            "paths": {
                "/a/{x}": { "get": {} },
                "/a/{y}": { "get": {}, "post": {} },
                "/b": { "$ref": "#/components/pathItems/b" },
                "x-note": { "get": {} },
            },
            "components": { "pathItems": { "b": { "delete": { "deprecated": true } } } },
        }))
        .unwrap();
        let keys: Vec<&str> = doc.index.endpoints.iter().map(|e| e.key.as_str()).collect();
        assert_eq!(keys, ["GET /a/{}", "POST /a/{}", "DELETE /b"]);
        assert!(doc.index.endpoints[2].deprecated);
    }
}
