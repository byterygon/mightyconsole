//! What a contract run sends (DOC-39 §6): for each endpoint of the spec a request from the first
//! source that exists (my request, a sample, the spec's example, or values made from the
//! schema), and what it still needs. A required value the source leaves empty is looked for in
//! the next ones. A parameter's value is never invented: an id made up gives a 404 that says
//! nothing about the spec.

use std::collections::{BTreeMap, HashMap};

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::{Map, Value};
use ts_rs::TS;

use super::super::changes::followed;
use super::super::document::{Operation, operations};
use super::super::marks::{matched, path_names};
use super::super::requests::{
    self, ApiAuthChoice, ApiBody, ApiFormField, ApiItem, ApiItemDraft, ApiItemKind, ApiParamIn,
    ApiParamValue,
};
use super::super::samples::{ApiSample, copy_draft};

/// Schema nodes read for one body.
const MAX_NODES: usize = 5000;
const MAX_DEPTH: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiContractSource {
    Mine,
    Sample,
    /// An example the spec gives.
    Example,
    /// Made from the spec: a body from its schema, or nothing to fill in.
    Schema,
}

/// An endpoint and what a contract run would send to it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiContractEndpoint {
    /// The endpoint key (`GET /users/{}`): what a run is started with.
    pub key: String,
    pub method: String,
    pub path: String,
    pub source: ApiContractSource,
    /// My request's name, or the sample's.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub name: Option<String>,
    /// Required values no source gives (`id`; `body` for the body itself): it is not sent.
    pub needs: Vec<String>,
}

pub struct Planned {
    pub endpoint: ApiContractEndpoint,
    pub draft: ApiItemDraft,
}

/// A value the spec gives, and whether it is an example of its author's.
type Given<'a> = (&'a Value, bool);

fn example_of<'a>(root: &'a Value, at: &'a Value) -> Option<&'a Value> {
    let named = at["examples"].as_object().into_iter().flatten();
    named
        .filter_map(|(_, e)| followed(root, e)?.get("value"))
        .next()
        .or_else(|| at.get("example"))
}

/// The schema's own value: an example, its default, or its first (or only) allowed value.
fn own<'a>(schema: &'a Value) -> Option<Given<'a>> {
    let example = schema.get("example").or_else(|| schema["examples"].get(0));
    example.map(|v| (v, true)).or_else(|| {
        let value = schema.get("default").or_else(|| schema.get("const"));
        value.or_else(|| schema["enum"].get(0)).map(|v| (v, false))
    })
}

/// The value the spec gives for a parameter, as text.
fn given(root: &Value, param: &Value) -> Option<(String, bool)> {
    let media = param["content"].as_object().and_then(|c| c.values().next());
    let at = media.unwrap_or(param);
    let schema = at.get("schema").and_then(|s| followed(root, s));
    let (value, example) = example_of(root, at)
        .map(|v| (v, true))
        .or_else(|| own(schema?))
        .or_else(|| own(followed(root, schema?.get("items")?)?))?;
    if media.is_some() && !value.is_string() {
        return Some((value.to_string(), example));
    }
    // One item of a list reads the same in every style.
    let value = value.get(0).unwrap_or(value);
    Some((text(value)?, example)).filter(|(t, _)| !t.is_empty())
}

fn text(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => Some(s.clone()),
        Value::Number(_) | Value::Bool(_) => Some(value.to_string()),
        _ => None,
    }
}

/// A body's value made from its schema, as the request's editor makes it ("required fields"):
/// what the schema gives, else a plain value of its type. `None` past the limits.
fn made(root: &Value, schema: &Value, depth: usize, nodes: &mut usize) -> Option<Value> {
    *nodes += 1;
    if depth > MAX_DEPTH || *nodes > MAX_NODES {
        return None;
    }
    let s = followed(root, schema)?;
    if let Some((value, _)) = own(s) {
        return Some(value.clone());
    }
    let mut next = |schema: &Value| made(root, schema, depth + 1, nodes);
    if let Some(parts) = s["allOf"].as_array() {
        let mut all = Map::new();
        // The properties beside `allOf` are a part too.
        for part in parts {
            match next(part)? {
                Value::Object(map) => all.extend(map),
                other if parts.len() == 1 => return Some(other),
                _ => {}
            }
        }
        all.extend(object(root, s, &mut next)?);
        return Some(Value::Object(all));
    }
    if let Some(first) = s["oneOf"].get(0).or_else(|| s["anyOf"].get(0)) {
        return next(first);
    }
    // 3.1: `["string", "null"]`.
    let kind = s["type"].as_str().or_else(|| s["type"][0].as_str());
    Some(match kind {
        Some("array") => match s.get("items") {
            Some(items) => Value::Array(vec![next(items)?]),
            None => Value::Array(Vec::new()),
        },
        Some("integer" | "number") => s.get("minimum").cloned().unwrap_or(0.into()),
        Some("boolean") => false.into(),
        Some("string") => match s["format"].as_str() {
            Some("uuid") => "00000000-0000-4000-8000-000000000000",
            Some("date-time") => "2026-01-01T00:00:00Z",
            Some("date") => "2026-01-01",
            Some("email") => "user@example.com",
            Some("uri") => "https://example.com",
            Some("hostname") => "example.com",
            Some("ipv4") => "192.0.2.1",
            _ => "string",
        }
        .into(),
        Some("object") => Value::Object(object(root, s, &mut next)?),
        None if s.get("properties").is_some() => Value::Object(object(root, s, &mut next)?),
        _ => Value::Null,
    })
}

/// The required properties of `s`, those only an answer has left out.
fn object(
    root: &Value,
    s: &Value,
    next: &mut impl FnMut(&Value) -> Option<Value>,
) -> Option<Map<String, Value>> {
    let mut out = Map::new();
    for name in s["required"].as_array().into_iter().flatten() {
        let Some(name) = name.as_str() else { continue };
        let Some(prop) = s["properties"].get(name) else {
            continue;
        };
        if followed(root, prop).is_some_and(|p| p["readOnly"] == Value::Bool(true)) {
            continue;
        }
        out.insert(name.to_owned(), next(prop)?);
    }
    Some(out)
}

fn is_file(root: &Value, schema: &Value) -> bool {
    followed(root, schema).is_some_and(|s| {
        s["format"] == "binary" || s.get("contentMediaType").is_some_and(|m| m != "text/plain")
    })
}

/// The body the spec gives or its schema makes, whether from an example, and the required
/// fields it cannot give.
fn body_of(root: &Value, content: &Map<String, Value>) -> (Option<ApiBody>, bool, Vec<String>) {
    let essence = |k: &str| super::super::build::essence(k);
    let json = |k: &str| essence(k) == "application/json" || essence(k).ends_with("+json");
    let form = |k: &str| {
        matches!(
            essence(k).as_str(),
            "application/x-www-form-urlencoded" | "multipart/form-data"
        )
    };
    let entry = content
        .iter()
        .find(|(k, _)| json(k))
        .or_else(|| content.iter().find(|(k, _)| form(k)))
        .or_else(|| content.iter().next());
    let missing = || vec!["body".to_owned()];
    let Some((media, entry)) = entry else {
        return (None, false, missing());
    };
    let example = example_of(root, entry);
    let body = |text: String, form: Vec<ApiFormField>| ApiBody {
        // A range (`*/*`) is no type to send.
        media_type: match media.contains('*') {
            true => "application/json".to_owned(),
            false => media.clone(),
        },
        text,
        form,
        file: None,
        graphql: None,
    };
    if !(json(media) || form(media) || media.contains('*')) {
        return match example.and_then(text) {
            Some(text) => (Some(body(text, Vec::new())), true, Vec::new()),
            None => (None, false, missing()),
        };
    }
    let schema = entry.get("schema");
    let mut needs = Vec::new();
    if let Some(schema) = schema
        .and_then(|s| followed(root, s))
        .filter(|_| form(media))
    {
        for name in schema["required"].as_array().into_iter().flatten() {
            let Some(name) = name.as_str() else { continue };
            if is_file(root, &schema["properties"][name]) {
                needs.push(name.to_owned());
            }
        }
    }
    let from_schema = || made(root, schema?, 0, &mut 0);
    let in_schema = || schema.and_then(|s| followed(root, s)).and_then(own);
    let author = example.is_some() || in_schema().is_some_and(|(_, example)| example);
    let Some(value) = example.cloned().or_else(from_schema) else {
        return (None, false, missing());
    };
    if form(media) {
        let fields = value.as_object().into_iter().flatten();
        let fields = fields
            .filter(|(name, _)| !needs.contains(name))
            .map(|(name, value)| ApiFormField {
                name: name.clone(),
                value: text(value).unwrap_or_else(|| value.to_string()),
                file: None,
                off: false,
            });
        return (Some(body(String::new(), fields.collect())), author, needs);
    }
    let shown = serde_json::to_string_pretty(&value).unwrap_or_default();
    (Some(body(shown, Vec::new())), author, needs)
}

/// Whether a kept body can be sent as it is; the files it names are not kept.
fn missing_files(body: &ApiBody) -> Vec<String> {
    let whole = body.file.iter().map(|_| "body".to_owned());
    let parts = body.form.iter().filter(|f| !f.off && f.file.is_some());
    whole.chain(parts.map(|f| f.name.clone())).collect()
}

fn filled(body: &ApiBody) -> bool {
    !body.text.trim().is_empty()
        || body.form.iter().any(|f| !f.off)
        || body.file.is_some()
        || body.graphql.is_some()
}

fn value_in(draft: &ApiItemDraft, at: ApiParamIn, name: &str) -> Option<String> {
    let same = |n: &str| match at {
        ApiParamIn::Header => n.eq_ignore_ascii_case(name),
        _ => n == name,
    };
    let param = draft.params.iter();
    let param = param
        .filter(|p| p.location == at && same(&p.name) && !p.off)
        .map(|p| &p.value);
    let header = draft.headers.iter();
    let header = header
        .filter(|h| at == ApiParamIn::Header && same(&h.name) && !h.off)
        .map(|h| &h.value);
    param.chain(header).find(|v| !v.trim().is_empty()).cloned()
}

fn blank(op: &Operation<'_>) -> ApiItemDraft {
    ApiItemDraft {
        id: None,
        kind: ApiItemKind::Request,
        name: String::new(),
        parent: None,
        endpoint: Some(op.key.clone()),
        method: Some(op.method.to_ascii_uppercase()),
        path: Some(op.path.to_owned()),
        params: Vec::new(),
        headers: Vec::new(),
        body: None,
        auth: ApiAuthChoice::Inherit,
        variables: BTreeMap::new(),
        timeout_ms: None,
        settings: None,
        after: None,
        scripts: None,
        notes: None,
        tags: None,
        from_sample: None,
        wsdl: None,
        websocket: None,
        protocol: None,
    }
}

/// The first request of each endpoint, moved ones under the key they have now.
fn by_endpoint<T>(
    root: &Value,
    keys: &HashMap<&str, &Operation<'_>>,
    items: impl Iterator<Item = T>,
    item: impl Fn(&T) -> &ApiItem,
) -> HashMap<String, T> {
    let mut out = HashMap::new();
    for one in items {
        let request = item(&one);
        let Some(key) = request.endpoint.as_deref() else {
            continue;
        };
        let key = match keys.contains_key(key) {
            true => key.to_owned(),
            false => match matched(root, request) {
                Some((op, _)) => op.key,
                None => continue,
            },
        };
        out.entry(key).or_insert(one);
    }
    out
}

/// Every endpoint of `root`, by path, with its request.
pub fn plan(
    root: &Value,
    mine: &BTreeMap<String, ApiItem>,
    samples: &BTreeMap<String, ApiSample>,
) -> Vec<Planned> {
    let ops: Vec<Operation<'_>> = operations(root).collect();
    let keys: HashMap<&str, &Operation<'_>> = ops.iter().map(|o| (o.key.as_str(), o)).collect();
    let requests = requests::in_order(mine).into_iter();
    let requests = requests.filter(|i| i.kind == ApiItemKind::Request);
    let mine = by_endpoint(root, &keys, requests, |i| i);
    let samples = by_endpoint(root, &keys, samples.values(), |s| &s.request);
    ops.iter()
        .map(|op| {
            let own = mine.get(&op.key).map(|i| requests::draft_of(i));
            let sample = samples.get(&op.key).copied();
            planned(root, op, own, sample)
        })
        .collect()
}

fn planned(
    root: &Value,
    op: &Operation<'_>,
    mine: Option<ApiItemDraft>,
    sample: Option<&ApiSample>,
) -> Planned {
    let copy = sample.map(copy_draft);
    let name = mine.as_ref().map(|m| m.name.clone());
    let name = name.or_else(|| sample.map(|s| s.name.clone()));
    let (mut source, mut draft) = match (mine, &copy) {
        (Some(mine), _) => (ApiContractSource::Mine, mine),
        (None, Some(copy)) => (ApiContractSource::Sample, copy.clone()),
        (None, None) => (ApiContractSource::Schema, blank(op)),
    };
    let made = source == ApiContractSource::Schema;
    if draft.endpoint.as_ref() != Some(&op.key) {
        // It moved: sent where the spec has it now.
        draft.path = Some(op.path.to_owned());
        draft.method = Some(op.method.to_ascii_uppercase());
        draft.endpoint = Some(op.key.clone());
    }
    draft.name = op.path.to_owned();
    // What the API did, not what a script or a rule makes of it.
    draft.scripts = None;
    draft.after = None;

    let mut needs = Vec::new();
    let mut example = false;
    let list = |at: &'_ Value| at["parameters"].as_array().cloned().unwrap_or_default();
    let mut params: BTreeMap<(String, String), Value> = BTreeMap::new();
    let of_path = Value::Object(op.item.clone());
    for p in list(&of_path).iter().chain(&list(op.operation)) {
        let Some(p) = followed(root, p) else { continue };
        if let (Some(at), Some(name)) = (p["in"].as_str(), p["name"].as_str()) {
            params.insert((at.to_owned(), name.to_owned()), p.clone());
        }
    }
    let template = draft.path.clone().unwrap_or_default();
    let in_path = path_names(&template).into_iter().map(str::to_owned);
    let mut wanted: Vec<(ApiParamIn, String)> = in_path.map(|n| (ApiParamIn::Path, n)).collect();
    for ((at, name), p) in &params {
        let ignored = at == "header"
            && ["accept", "content-type", "authorization"]
                .contains(&name.to_ascii_lowercase().as_str());
        let Some(at) = ApiParamIn::parse(at).filter(|_| !ignored) else {
            continue;
        };
        if at != ApiParamIn::Path && p["required"] == Value::Bool(true) {
            wanted.push((at, name.clone()));
        }
    }
    for (at, name) in wanted {
        if value_in(&draft, at, &name).is_some() {
            continue;
        }
        let shared = copy.as_ref().and_then(|c| value_in(c, at, &name));
        let from_spec = || {
            let p = params.get(&(at.as_str().to_owned(), name.clone()))?;
            given(root, p)
        };
        let value = match shared {
            Some(value) => value,
            None => match from_spec() {
                Some((value, of_author)) => {
                    example |= of_author;
                    value
                }
                None => {
                    needs.push(name);
                    continue;
                }
            },
        };
        draft
            .params
            .retain(|p| p.location != at || !p.name.eq_ignore_ascii_case(&name));
        draft.params.push(ApiParamValue {
            location: at,
            name,
            value,
            send_anyway: false,
            off: false,
        });
    }

    let spec_body = op.operation.get("requestBody");
    let spec_body = spec_body.and_then(|b| followed(root, b));
    let required = spec_body.is_some_and(|b| b["required"] == Value::Bool(true));
    let empty = !draft.body.as_ref().is_some_and(filled);
    if empty && (made || required) {
        let shared = copy.and_then(|c| c.body).filter(filled);
        let content = spec_body.and_then(|b| b["content"].as_object());
        match (shared, content) {
            (Some(body), _) => draft.body = Some(body),
            (None, Some(content)) => {
                let (body, of_author, missing) = body_of(root, content);
                example |= of_author;
                if required {
                    needs.extend(missing);
                    draft.body = body;
                } else if missing.is_empty() {
                    draft.body = body;
                }
            }
            (None, None) => {}
        }
    }
    if let Some(body) = &draft.body {
        needs.extend(missing_files(body));
    }
    if made && example {
        source = ApiContractSource::Example;
    }
    Planned {
        endpoint: ApiContractEndpoint {
            key: op.key.clone(),
            method: draft.method.clone().unwrap_or_default(),
            path: op.path.to_owned(),
            source,
            name,
            needs,
        },
        draft,
    }
}

/// How many statuses the spec declares, over every endpoint.
pub fn statuses(root: &Value) -> u32 {
    let of = |op: Operation<'_>| {
        let all = op.operation["responses"].as_object().into_iter().flatten();
        all.filter(|(k, _)| !k.starts_with("x-")).count()
    };
    u32::try_from(operations(root).map(of).sum::<usize>()).unwrap_or(u32::MAX)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn spec() -> Value {
        json!({ "openapi": "3.0.3", "components": { "schemas": {
            "Node": { "type": "object", "required": ["id", "name", "next"], "properties": {
                "id": { "type": "string", "readOnly": true }, "name": { "type": "string" },
                "next": { "$ref": "#/components/schemas/Node" } } },
            "User": { "allOf": [
                { "type": "object", "required": ["email"], "properties": { "email": { "type": "string", "format": "email" } } },
                { "type": "object", "required": ["age", "role"], "properties": { "age": { "type": "integer", "minimum": 18 },
                    "role": { "enum": ["admin", "user"] }, "note": { "type": "string" } } }] } } },
          "paths": {
            "/users": {
              "get": { "parameters": [
                  { "in": "query", "name": "sort", "required": true, "schema": { "type": "string", "enum": ["name", "age"] } },
                  { "in": "query", "name": "page", "schema": { "type": "integer" } },
                  { "in": "header", "name": "Authorization", "required": true, "schema": { "type": "string" } }],
                "responses": { "200": {}, "default": {}, "x-note": {} } },
              "post": { "requestBody": { "required": true, "content": { "application/json": { "schema": { "$ref": "#/components/schemas/User" } } } },
                "responses": { "201": {} } } },
            "/users/{id}": {
              "parameters": [{ "in": "path", "name": "id", "required": true, "schema": { "type": "string" } }],
              "get": { "operationId": "getUser", "responses": { "200": {}, "404": {} } },
              "delete": { "parameters": [{ "in": "path", "name": "id", "required": true, "example": 7 }], "responses": { "204": {} } } },
            "/nodes": { "post": { "requestBody": { "required": true, "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Node" } } } }, "responses": {} } },
            "/files": { "post": { "requestBody": { "required": true, "content": { "multipart/form-data": { "schema": { "type": "object",
                "required": ["file", "title"], "properties": { "file": { "type": "string", "format": "binary" }, "title": { "type": "string" } } } } } }, "responses": {} } }
          } })
    }

    fn item(id: &str, endpoint: &str, path: &str, params: Value) -> (String, ApiItem) {
        let item = json!({ "id": id, "kind": "request", "name": id, "endpoint": endpoint, "method": "GET",
            "path": path, "params": params, "auth": { "kind": "none" }, "basis": { "operationId": "getUser" },
            "scripts": { "before": "1", "after": "2", "on": true }, "createdAt": 1, "updatedAt": 1, "etag": "e" });
        (id.to_owned(), serde_json::from_value(item).unwrap())
    }

    fn of<'a>(plan: &'a [Planned], key: &str) -> &'a Planned {
        plan.iter().find(|p| p.endpoint.key == key).unwrap()
    }

    #[test]
    fn a_request_comes_from_the_spec_when_nothing_else_has_one() {
        let spec = spec();
        let plan = plan(&spec, &BTreeMap::new(), &BTreeMap::new());
        assert_eq!(plan.len(), 6);
        let list = of(&plan, "GET /users");
        assert_eq!(list.endpoint.source, ApiContractSource::Schema);
        assert_eq!(list.endpoint.needs, [""; 0]);
        assert_eq!(
            value_in(&list.draft, ApiParamIn::Query, "sort").unwrap(),
            "name"
        );
        assert_eq!(list.draft.params.len(), 1, "nothing optional");

        let post = of(&plan, "POST /users").draft.body.as_ref().unwrap();
        let body: Value = serde_json::from_str(&post.text).unwrap();
        assert_eq!(
            body,
            json!({ "email": "user@example.com", "age": 18, "role": "admin" })
        );

        // An id is not made up; the spec's example is one.
        assert_eq!(of(&plan, "GET /users/{}").endpoint.needs, ["id"]);
        let delete = of(&plan, "DELETE /users/{}");
        assert_eq!(delete.endpoint.source, ApiContractSource::Example);
        assert_eq!(
            value_in(&delete.draft, ApiParamIn::Path, "id").unwrap(),
            "7"
        );

        // A schema that needs itself, and a file.
        assert_eq!(of(&plan, "POST /nodes").endpoint.needs, ["body"]);
        let files = of(&plan, "POST /files");
        assert_eq!(files.endpoint.needs, ["file"]);
        assert_eq!(statuses(&spec), 6);
    }

    #[test]
    fn my_request_goes_first_then_a_sample_and_each_fills_what_is_empty() {
        let spec = spec();
        let id = |v: &str| json!([{ "in": "path", "name": "id", "value": v, "sendAnyway": false }]);
        let sample = |id_: &str, params| ApiSample {
            id: id_.into(),
            name: "Shared".into(),
            description: String::new(),
            author: "a".into(),
            author_name: String::new(),
            published_at: 1,
            request: item(id_, "GET /users/{}", "/users/{id}", params).1,
        };
        let samples = BTreeMap::from([("s".to_owned(), sample("s", id("9")))]);
        let from = plan(&spec, &BTreeMap::new(), &samples);
        let get = of(&from, "GET /users/{}");
        assert_eq!(get.endpoint.source, ApiContractSource::Sample);
        assert_eq!(get.endpoint.name.as_deref(), Some("Shared"));
        assert!(get.draft.scripts.is_none() && get.draft.after.is_none());

        // Mine, saved under a path the endpoint had before, with its id left empty.
        let mine = BTreeMap::from([item("Old", "GET /people/{}", "/people/{id}", id(""))]);
        let from = plan(&spec, &mine, &samples);
        let get = of(&from, "GET /users/{}");
        assert_eq!(get.endpoint.source, ApiContractSource::Mine);
        assert_eq!(get.draft.path.as_deref(), Some("/users/{id}"));
        assert_eq!(value_in(&get.draft, ApiParamIn::Path, "id").unwrap(), "9");
        assert_eq!(get.draft.params.len(), 1);
        assert!(get.draft.scripts.is_none());
        assert_eq!(get.endpoint.needs, [""; 0]);
    }
}
