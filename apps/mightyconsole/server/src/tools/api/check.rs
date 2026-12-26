//! A response checked against the spec (DOC-30 §3.8.5) and what the drift report keeps of it
//! (§3.17.9).
//!
//! The status must be one the endpoint declares (the code, then `2XX`, then `default`), the
//! media type one its response lists, and a JSON body must match the schema: JSON Schema 2020-12
//! with the linear regex engine, OpenAPI 3.0 schemas converted first (`nullable`, boolean
//! `exclusiveMinimum`/`Maximum`, nothing beside a `$ref`). A reference outside the spec is never
//! fetched: the body is then not checked rather than wrong.
//!
//! The person who sent sees each mismatch with its place and message. The drift report gets only
//! the place as the schema names it (`$.users[*].email`), the kind and the JSON type found: a key
//! or value of the answer never reaches it.

use jsonschema::error::ValidationErrorKind;
use jsonschema::{Draft, PatternOptions, Retrieve, Uri};
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};
use ts_rs::TS;

use super::{document, read};

/// Mismatches listed for one response, at most.
pub const MAX_MISMATCHES: usize = 100;
/// The schemas a check reads, at most (the endpoint's answer budget is 2 MiB, §3.3).
const MAX_SCHEMA_BYTES: usize = 8 * 1024 * 1024;

/// What a mismatch is about.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    PartialOrd,
    Ord,
    Serialize,
    serde::Deserialize,
    TS,
    JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum ApiMismatchKind {
    /// A status the endpoint does not declare.
    Status,
    /// A media type its response does not list.
    MediaType,
    /// A JSON media type whose body is not JSON.
    NotJson,
    Type,
    Required,
    Enum,
    Format,
    /// A property where `additionalProperties` is false.
    ExtraProperty,
    /// Any other keyword (a length, a pattern, a range…).
    Schema,
}

impl ApiMismatchKind {
    pub fn as_str(self) -> &'static str {
        match self {
            ApiMismatchKind::Status => "status",
            ApiMismatchKind::MediaType => "mediaType",
            ApiMismatchKind::NotJson => "notJson",
            ApiMismatchKind::Type => "type",
            ApiMismatchKind::Required => "required",
            ApiMismatchKind::Enum => "enum",
            ApiMismatchKind::Format => "format",
            ApiMismatchKind::ExtraProperty => "extraProperty",
            ApiMismatchKind::Schema => "schema",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMismatch {
    pub kind: ApiMismatchKind,
    /// Where in this body (a JSON pointer); empty for the status or the media type.
    pub path: String,
    pub message: String,
}

/// The response against the spec.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponseCheck {
    /// Why the body was not checked: the request is outside the spec, the body was cut, the
    /// schema reaches outside the spec or cannot be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unchecked: Option<String>,
    pub mismatches: Vec<ApiMismatch>,
    /// More than [`MAX_MISMATCHES`]: the rest are not listed.
    pub more: bool,
}

/// What the drift report counts of one mismatch.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord)]
pub struct Drift {
    pub kind: ApiMismatchKind,
    /// From the schema (`$.users[*].email`), never from the answer; empty for the status.
    pub path: String,
    /// The JSON type found, for a type mismatch.
    pub found: String,
}

/// The response to a send of the endpoint `key`.
pub struct Answer<'a> {
    pub status: u16,
    pub content_type: Option<&'a str>,
    pub body: &'a [u8],
    pub cut: bool,
    pub head: bool,
}

/// What `operation` declares for `status`: the status itself, its range, else `default`.
fn declared(operation: &Value, status: u16) -> Option<&Value> {
    let all = operation["responses"].as_object()?;
    let range = format!("{}XX", status / 100);
    let in_range = || all.iter().find(|(k, _)| k.eq_ignore_ascii_case(&range));
    all.get(&status.to_string())
        .or_else(|| in_range().map(|(_, v)| v))
        .or_else(|| all.get("default"))
}

/// Whether the endpoint `key` of `root` declares `status`.
pub fn declares(root: &Value, key: &str, status: u16) -> bool {
    document::operations(root)
        .find(|o| o.key == key)
        .is_some_and(|o| declared(o.operation, status).is_some())
}

/// Checks `answer` against the endpoint `key` of `root`; `None` when the spec has no such
/// endpoint (a request outside the spec).
pub fn check(root: &Value, key: &str, answer: &Answer) -> Option<(ApiResponseCheck, Vec<Drift>)> {
    let op = document::operations(root).find(|o| o.key == key)?;
    let mut out = ApiResponseCheck::default();
    let mut drift = Vec::new();
    let status = answer.status;
    let Some(declared) = declared(op.operation, status) else {
        out.mismatches.push(ApiMismatch {
            kind: ApiMismatchKind::Status,
            path: String::new(),
            message: format!("the spec declares no {status} for this endpoint"),
        });
        drift.push(Drift {
            kind: ApiMismatchKind::Status,
            path: String::new(),
            found: String::new(),
        });
        return Some((out, drift));
    };
    let declared = match declared.get("$ref").and_then(Value::as_str) {
        Some(r) => document::resolve(root, r).unwrap_or(&Value::Null),
        None => declared,
    };
    let Some(content) = declared["content"].as_object().filter(|c| !c.is_empty()) else {
        return Some((out, drift));
    };
    if answer.head || answer.body.is_empty() {
        return Some((out, drift));
    }
    let essence = answer
        .content_type
        .map(super::build::essence)
        .unwrap_or_default();
    let wildcard = format!("{}/*", essence.split('/').next().unwrap_or_default());
    let media = content
        .iter()
        .find(|(k, _)| super::build::essence(k) == essence)
        .or_else(|| content.iter().find(|(k, _)| k.as_str() == wildcard))
        .or_else(|| content.iter().find(|(k, _)| k.as_str() == "*/*"));
    let Some((_, media)) = media else {
        out.mismatches.push(ApiMismatch {
            kind: ApiMismatchKind::MediaType,
            path: String::new(),
            message: format!(
                "the spec lists {} for this status, not {}",
                content.keys().cloned().collect::<Vec<_>>().join(", "),
                if essence.is_empty() {
                    "no media type"
                } else {
                    &essence
                }
            ),
        });
        drift.push(Drift {
            kind: ApiMismatchKind::MediaType,
            path: String::new(),
            found: essence.clone(),
        });
        return Some((out, drift));
    };
    if !(essence == "application/json" || essence.ends_with("+json")) {
        return Some((out, drift));
    }
    let Some(schema) = media.get("schema") else {
        return Some((out, drift));
    };
    if answer.cut {
        out.unchecked = Some("the body was cut, so it was not checked".into());
        return Some((out, drift));
    }
    let Ok(body) = serde_json::from_slice::<Value>(answer.body) else {
        out.mismatches.push(ApiMismatch {
            kind: ApiMismatchKind::NotJson,
            path: String::new(),
            message: format!("the body is not JSON, though it says {essence}"),
        });
        drift.push(Drift {
            kind: ApiMismatchKind::NotJson,
            path: String::new(),
            found: String::new(),
        });
        return Some((out, drift));
    };
    let validator = match validator(root, schema) {
        Ok(v) => v,
        Err(why) => {
            out.unchecked = Some(why);
            return Some((out, drift));
        }
    };
    for e in validator.iter_errors(&body) {
        if out.mismatches.len() == MAX_MISMATCHES {
            out.more = true;
            break;
        }
        let (kind, extra) = match e.kind() {
            ValidationErrorKind::Type { .. } => (ApiMismatchKind::Type, None),
            ValidationErrorKind::Required { property } => (
                ApiMismatchKind::Required,
                property.as_str().map(str::to_owned),
            ),
            ValidationErrorKind::Enum { .. } | ValidationErrorKind::Constant { .. } => {
                (ApiMismatchKind::Enum, None)
            }
            ValidationErrorKind::Format { .. } => (ApiMismatchKind::Format, None),
            ValidationErrorKind::AdditionalProperties { .. }
            | ValidationErrorKind::UnevaluatedProperties { .. } => {
                (ApiMismatchKind::ExtraProperty, None)
            }
            _ => (ApiMismatchKind::Schema, None),
        };
        let mut path = schema_place(&e.evaluation_path().to_string());
        if let Some(p) = extra {
            path.push('.');
            path.push_str(&p);
        }
        let found = match kind {
            ApiMismatchKind::Type => json_type(e.instance()).to_owned(),
            _ => String::new(),
        };
        out.mismatches.push(ApiMismatch {
            kind,
            path: e.instance_path().to_string(),
            message: e.to_string(),
        });
        drift.push(Drift { kind, path, found });
    }
    drift.sort();
    drift.dedup();
    Some((out, drift))
}

fn json_type(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// Refuses every reference outside the document: a spec never makes the server fetch.
struct NoFetch;

impl Retrieve for NoFetch {
    fn retrieve(
        &self,
        uri: &Uri<String>,
    ) -> Result<Value, Box<dyn std::error::Error + Send + Sync>> {
        Err(format!("{} is outside the spec", uri.as_str()).into())
    }
}

/// A validator for `schema` with the parts of `root` it references, converted.
fn validator(root: &Value, schema: &Value) -> Result<jsonschema::Validator, String> {
    let reached = read::referenced(root, schema, MAX_SCHEMA_BYTES);
    if !reached.external.is_empty() || !reached.left_out.is_empty() {
        return Err("the schema reaches outside the spec, so the body was not checked".into());
    }
    let mut whole = Value::Object(Map::new());
    for (reference, value) in reached.refs {
        place(&mut whole, &reference, value);
    }
    whole["x-mightyconsole-check"] = schema.clone();
    whole["$ref"] = Value::String("#/x-mightyconsole-check".into());
    if root["openapi"]
        .as_str()
        .is_none_or(|v| v.starts_with("3.0"))
    {
        from_openapi_30(&mut whole);
    }
    jsonschema::options()
        .with_draft(Draft::Draft202012)
        .should_validate_formats(true)
        .should_ignore_unknown_formats(true)
        .with_pattern_options(PatternOptions::regex())
        .with_retriever(NoFetch)
        .build(&whole)
        .map_err(|e| format!("the spec's schema cannot be read ({e}), so the body was not checked"))
}

/// Puts `value` at the JSON pointer of `reference` (`#/components/schemas/User`) in `whole`.
fn place(whole: &mut Value, reference: &str, value: Value) {
    let Some(pointer) = reference.strip_prefix('#') else {
        return;
    };
    let mut at = whole;
    let parts: Vec<String> = pointer
        .split('/')
        .skip(1)
        .map(|p| p.replace("~1", "/").replace("~0", "~"))
        .collect();
    for (n, part) in parts.iter().enumerate() {
        if !at.is_object() {
            *at = Value::Object(Map::new());
        }
        let map = at.as_object_mut().expect("an object");
        if n + 1 == parts.len() {
            map.insert(part.clone(), value);
            return;
        }
        at = map
            .entry(part.clone())
            .or_insert_with(|| Value::Object(Map::new()));
    }
}

/// OpenAPI 3.0's schema dialect as JSON Schema 2020-12. Data (`enum`, `example`, `default`…) is
/// left as it is.
fn from_openapi_30(v: &mut Value) {
    match v {
        Value::Array(list) => list.iter_mut().for_each(from_openapi_30),
        Value::Object(map) => {
            // In 3.0 a `$ref` stands alone: what is beside it is ignored. Not at the top, which
            // holds the components.
            if map.contains_key("$ref") && !map.contains_key("x-mightyconsole-check") {
                map.retain(|k, _| k == "$ref");
                return;
            }
            for (k, child) in map.iter_mut() {
                match (k.as_str(), child) {
                    // Data, not schemas.
                    ("enum" | "const" | "example" | "examples" | "default", _) => {}
                    // Maps of names to schemas: a property may be called `enum` or `nullable`.
                    (
                        "properties" | "patternProperties" | "$defs" | "schemas",
                        Value::Object(named),
                    ) => named.values_mut().for_each(from_openapi_30),
                    (_, child) => from_openapi_30(child),
                }
            }
            for (flag, bound) in [
                ("exclusiveMinimum", "minimum"),
                ("exclusiveMaximum", "maximum"),
            ] {
                if let Some(Value::Bool(on)) = map.get(flag).cloned() {
                    map.remove(flag);
                    if on && let Some(limit) = map.remove(bound) {
                        map.insert(flag.into(), limit);
                    }
                }
            }
            if map.remove("nullable") == Some(Value::Bool(true)) {
                if let Some(Value::Array(e)) = map.get_mut("enum")
                    && !e.contains(&Value::Null)
                {
                    e.push(Value::Null);
                }
                match map.get_mut("type") {
                    Some(Value::String(t)) => {
                        let t = std::mem::take(t);
                        map.insert("type".into(), serde_json::json!([t, "null"]));
                    }
                    Some(Value::Array(types)) => {
                        if !types.contains(&Value::from("null")) {
                            types.push(Value::from("null"));
                        }
                    }
                    _ => {
                        let inner = Value::Object(std::mem::take(map));
                        map.insert(
                            "anyOf".into(),
                            serde_json::json!([{ "type": "null" }, inner]),
                        );
                    }
                }
            }
        }
        _ => {}
    }
}

/// The place a mismatch is at, as the schema names it: `$.users[*].email`. A segment that only
/// the answer would give (a key under `additionalProperties`, an index) is `*`.
fn schema_place(evaluation_path: &str) -> String {
    let parts: Vec<String> = evaluation_path
        .split('/')
        .skip(1)
        .map(|p| p.replace("~1", "/").replace("~0", "~"))
        .collect();
    let mut out = String::from("$");
    let mut it = parts.iter().peekable();
    while let Some(part) = it.next() {
        match part.as_str() {
            "$ref" | "$dynamicRef" | "not" | "if" | "then" | "else" | "propertyNames" => {}
            "properties" => {
                if let Some(name) = it.next() {
                    out.push('.');
                    out.push_str(name);
                }
            }
            "items" | "contains" | "unevaluatedItems" | "additionalItems" => out.push_str("[*]"),
            "prefixItems" => {
                if let Some(n) = it.next() {
                    out.push_str(&format!("[{n}]"));
                }
            }
            "additionalProperties" | "unevaluatedProperties" => out.push_str(".*"),
            "patternProperties" => {
                it.next();
                out.push_str(".*");
            }
            "allOf" | "anyOf" | "oneOf" | "dependentSchemas" => {
                it.next();
            }
            // The keyword that failed, or a place the check went through (the component).
            _ if it.peek().is_none() => break,
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn spec(openapi: &str) -> Value {
        json!({ "openapi": openapi, "info": { "title": "t", "version": "1" },
            "components": { "schemas": {
                "User": { "type": "object", "required": ["id"], "additionalProperties": false,
                    "properties": {
                        "id": { "type": "integer", "format": "int64" },
                        "email": { "type": "string", "format": "email" },
                        "nick": { "type": "string", "nullable": true },
                        "age": { "type": "integer", "minimum": 0, "exclusiveMinimum": true },
                        "role": { "type": "string", "enum": ["admin", "user"] },
                        "tags": { "type": "object", "additionalProperties": { "type": "string" } } } } } },
            "paths": { "/users": { "get": { "responses": {
                "200": { "content": { "application/json": { "schema": {
                    "type": "array", "items": { "$ref": "#/components/schemas/User" } } } } },
                "4XX": { "content": { "application/problem+json": {} } } } } } } })
    }

    fn answer<'a>(status: u16, media: &'a str, body: &'a [u8]) -> Answer<'a> {
        Answer {
            status,
            content_type: Some(media),
            body,
            cut: false,
            head: false,
        }
    }

    #[test]
    fn a_json_body_is_checked_and_the_report_keeps_no_value_of_it() {
        let root = spec("3.0.3");
        let body = json!([
            { "id": 1, "email": "a@b.c", "nick": null, "age": 1, "role": "user", "tags": { "x": "y" } },
            { "email": null, "age": 0, "role": "root", "secret-key": "s", "tags": { "alice@corp": 5 } },
        ])
        .to_string();
        let (out, drift) = check(
            &root,
            "GET /users",
            &answer(200, "application/json; charset=utf-8", body.as_bytes()),
        )
        .unwrap();
        assert_eq!(out.unchecked, None, "{out:?}");
        let kinds: Vec<(ApiMismatchKind, &str)> = out
            .mismatches
            .iter()
            .map(|m| (m.kind, m.path.as_str()))
            .collect();
        for expected in [
            (ApiMismatchKind::Required, "/1"),
            (ApiMismatchKind::Type, "/1/email"),
            (ApiMismatchKind::Schema, "/1/age"),
            (ApiMismatchKind::Enum, "/1/role"),
            (ApiMismatchKind::ExtraProperty, "/1"),
            (ApiMismatchKind::Type, "/1/tags/alice@corp"),
        ] {
            assert!(kinds.contains(&expected), "{expected:?} in {kinds:?}");
        }
        let report = format!("{drift:?}");
        for value in ["alice@corp", "secret-key", "root", "a@b.c"] {
            assert!(!report.contains(value), "{value} in {report}");
        }
        assert!(drift.contains(&Drift {
            kind: ApiMismatchKind::Type,
            path: "$[*].email".into(),
            found: "null".into(),
        }));
        assert!(drift.contains(&Drift {
            kind: ApiMismatchKind::Required,
            path: "$[*].id".into(),
            found: String::new(),
        }));
        assert!(drift.contains(&Drift {
            kind: ApiMismatchKind::Type,
            path: "$[*].tags.*".into(),
            found: "number".into(),
        }));
        assert!(drift.contains(&Drift {
            kind: ApiMismatchKind::ExtraProperty,
            path: "$[*].*".into(),
            found: String::new(),
        }));
    }

    #[test]
    fn status_and_media_type_are_matched_as_the_spec_declares_them() {
        let root = spec("3.0.3");
        let (out, drift) = check(&root, "GET /users", &answer(500, "text/plain", b"x")).unwrap();
        assert_eq!(out.mismatches[0].kind, ApiMismatchKind::Status);
        assert_eq!(drift[0].kind, ApiMismatchKind::Status);
        let (out, _) = check(
            &root,
            "GET /users",
            &answer(404, "application/problem+json", b"{}"),
        )
        .unwrap();
        assert!(out.mismatches.is_empty(), "{out:?}");
        let (out, _) = check(&root, "GET /users", &answer(200, "text/html", b"<p>")).unwrap();
        assert_eq!(out.mismatches[0].kind, ApiMismatchKind::MediaType);
        let (out, _) = check(&root, "GET /users", &answer(200, "application/json", b"{")).unwrap();
        assert_eq!(out.mismatches[0].kind, ApiMismatchKind::NotJson);
        assert!(check(&root, "GET /other", &answer(200, "application/json", b"[]")).is_none());
        let mut cut = answer(200, "application/json", b"[");
        cut.cut = true;
        let (out, _) = check(&root, "GET /users", &cut).unwrap();
        assert!(out.unchecked.is_some() && out.mismatches.is_empty());
    }

    #[test]
    fn a_reference_outside_the_spec_is_not_fetched_and_nothing_is_called_wrong() {
        let mut root = spec("3.0.3");
        root["paths"]["/users"]["get"]["responses"]["200"]["content"]["application/json"]["schema"] =
            json!({ "$ref": "http://169.254.169.254/latest/schema.json" });
        let (out, drift) =
            check(&root, "GET /users", &answer(200, "application/json", b"[]")).unwrap();
        assert!(out.unchecked.is_some(), "{out:?}");
        assert!(out.mismatches.is_empty() && drift.is_empty());
    }

    #[test]
    fn a_3_1_schema_is_json_schema_as_it_is() {
        let mut root = spec("3.1.0");
        root["components"]["schemas"]["User"]["properties"]["nick"] =
            json!({ "type": ["string", "null"] });
        root["components"]["schemas"]["User"]["properties"]["age"] =
            json!({ "type": "integer", "exclusiveMinimum": 0 });
        let body = json!([{ "id": 1, "nick": null, "age": 0 }]).to_string();
        let (out, _) = check(
            &root,
            "GET /users",
            &answer(200, "application/json", body.as_bytes()),
        )
        .unwrap();
        assert_eq!(out.mismatches.len(), 1, "{out:?}");
        assert_eq!(out.mismatches[0].path, "/0/age");
    }
}
