//! What changed between two versions of a spec (DOC-30 §3.4): what a caller of the API would
//! notice, so a reworded description is no change.

use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::document::{
    ApiEndpoint, Document, Operation, clip, operations, percent_decoded, resolve,
};

/// Parameters read of one endpoint, and entries listed of one kind: many endpoints may share one
/// path item by reference, so the list is kept to what a person reads.
const MAX_PARAMS: usize = 200;
const MAX_LISTED: usize = 100;
const MAX_NAME: usize = 200;

/// The changes from one version to another.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiChanges {
    /// `info.version`, when it changed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub info_version: Option<ApiFromTo>,
    pub added: Vec<ApiEndpoint>,
    pub removed: Vec<ApiEndpoint>,
    /// The same `operationId` at another method or path.
    pub moved: Vec<ApiMoved>,
    pub changed: Vec<ApiEndpointChange>,
    pub servers_added: Vec<String>,
    pub servers_removed: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiFromTo {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMoved {
    pub operation_id: String,
    /// The endpoint key before.
    pub from: String,
    /// The endpoint now.
    pub to: ApiEndpoint,
}

/// What changed on one endpoint, named by its key in the newer version.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiEndpointChange {
    pub key: String,
    pub params_added: Vec<ApiParam>,
    pub params_removed: Vec<ApiParam>,
    pub params_retyped: Vec<ApiParamRetyped>,
    /// The body's media types or schemas.
    pub body: bool,
    /// The statuses whose answer changed, came or went.
    pub responses: Vec<String>,
    pub security: bool,
}

/// A parameter: where it goes, its name and its type with its format (`string uuid`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiParam {
    /// `path`, `query`, `header` or `cookie`.
    #[serde(rename = "in")]
    pub location: String,
    pub name: String,
    #[serde(rename = "type")]
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiParamRetyped {
    #[serde(rename = "in")]
    pub location: String,
    pub name: String,
    pub from: String,
    pub to: String,
}

/// The changes from `before` to `after`.
pub fn changes(before: &Document, after: &Document) -> ApiChanges {
    let mut out = ApiChanges::default();
    if before.index.version != after.index.version {
        out.info_version = Some(ApiFromTo {
            from: before.index.version.clone(),
            to: after.index.version.clone(),
        });
    }
    let old = by_key(before);
    let new = by_key(after);
    // The operations an id names alone, in the newer version.
    let mut ids: HashMap<&str, Option<&ApiEndpoint>> = HashMap::new();
    for endpoint in &after.index.endpoints {
        if let Some(id) = &endpoint.operation_id {
            ids.entry(id)
                .and_modify(|e| *e = None)
                .or_insert(Some(endpoint));
        }
    }
    let mut arrived: HashSet<&str> = HashSet::new();
    let mut pairs: Vec<(&str, &str)> = Vec::new();
    for gone in &before.index.endpoints {
        if new.contains_key(gone.key.as_str()) {
            pairs.push((&gone.key, &gone.key));
            continue;
        }
        let id = gone.operation_id.as_deref().unwrap_or_default();
        match ids.get(id).copied().flatten() {
            Some(to) if !old.contains_key(to.key.as_str()) && arrived.insert(&to.key) => {
                out.moved.push(ApiMoved {
                    operation_id: id.to_owned(),
                    from: gone.key.clone(),
                    to: to.clone(),
                });
                pairs.push((&gone.key, &to.key));
            }
            _ => out.removed.push(gone.clone()),
        }
    }
    for come in &after.index.endpoints {
        if !old.contains_key(come.key.as_str()) && !arrived.contains(come.key.as_str()) {
            out.added.push(come.clone());
        }
    }

    let compare = Compare {
        before: &before.value,
        after: &after.value,
        dirty: changed_components(&before.value, &after.value),
    };
    let found = |root| -> HashMap<String, Operation<'_>> {
        operations(root).map(|o| (o.key.clone(), o)).collect()
    };
    let (was, now) = (found(&before.value), found(&after.value));
    for (from, to) in pairs {
        if let (Some(a), Some(b)) = (was.get(from), now.get(to)) {
            out.changed.extend(compare.endpoint(a, b));
        }
    }

    let urls = |d: &Document| -> BTreeSet<String> {
        d.index.servers.iter().map(|s| s.url.clone()).collect()
    };
    let (was, now) = (urls(before), urls(after));
    out.servers_added = now.difference(&was).cloned().collect();
    out.servers_removed = was.difference(&now).cloned().collect();
    out
}

fn by_key(of: &Document) -> HashMap<&str, &ApiEndpoint> {
    let all = of.index.endpoints.iter();
    all.map(|e| (e.key.as_str(), e)).collect()
}

struct Compare<'a> {
    before: &'a Value,
    after: &'a Value,
    /// The components that changed, or that name one that did ([`component`]).
    dirty: HashSet<String>,
}

impl Compare<'_> {
    fn endpoint(&self, a: &Operation<'_>, b: &Operation<'_>) -> Option<ApiEndpointChange> {
        let mut out = ApiEndpointChange {
            key: b.key.clone(),
            ..ApiEndpointChange::default()
        };
        let was = params(self.before, a);
        let now = params(self.after, b);
        let param = |((location, name), kind): (&(&str, &str), &String)| ApiParam {
            location: (*location).to_owned(),
            name: clip(name, MAX_NAME),
            kind: kind.clone(),
        };
        let only = |these: &Params<'_>, others: &Params<'_>| -> Vec<ApiParam> {
            let these = these.iter().filter(|(at, _)| !others.contains_key(*at));
            these.map(param).take(MAX_LISTED).collect()
        };
        out.params_added = only(&now, &was);
        out.params_removed = only(&was, &now);
        out.params_retyped = was
            .iter()
            .filter_map(|(at, from)| Some((at, from, now.get(at)?)))
            .filter(|(_, from, to)| from != to)
            .map(|((location, name), from, to)| ApiParamRetyped {
                location: (*location).to_owned(),
                name: clip(name, MAX_NAME),
                from: from.clone(),
                to: to.clone(),
            })
            .take(MAX_LISTED)
            .collect();
        let same = |a: &Value, b: &Value| same(a, b, Keys::Words, &self.dirty);
        out.body = !same(&a.operation["requestBody"], &b.operation["requestBody"]);
        let (was, now) = (&a.operation["responses"], &b.operation["responses"]);
        let statuses: BTreeSet<&String> = [was, now]
            .into_iter()
            .filter_map(Value::as_object)
            .flat_map(Map::keys)
            .collect();
        out.responses = statuses
            .into_iter()
            .filter(|s| !same(&was[s.as_str()], &now[s.as_str()]))
            .map(|s| clip(s, MAX_NAME))
            .take(MAX_LISTED)
            .collect();
        let (was, now) = (security(self.before, a), security(self.after, b));
        out.security = was != now
            || schemes(now).any(|s| self.dirty.contains(&component("securitySchemes", s)));
        let unchanged = ApiEndpointChange {
            key: out.key.clone(),
            ..ApiEndpointChange::default()
        };
        (out != unchanged).then_some(out)
    }
}

/// What guards an operation: its own `security`, else the document's.
fn security<'a>(root: &'a Value, of: &Operation<'a>) -> Option<&'a Value> {
    of.operation
        .get("security")
        .or_else(|| root.get("security"))
}

fn schemes(security: Option<&Value>) -> impl Iterator<Item = &str> {
    let all = security.and_then(Value::as_array).into_iter().flatten();
    all.filter_map(Value::as_object)
        .flat_map(Map::keys)
        .map(String::as_str)
}

/// By where a parameter goes and its name: its type.
type Params<'a> = BTreeMap<(&'a str, &'a str), String>;

fn params<'a>(root: &'a Value, of: &Operation<'a>) -> Params<'a> {
    let list = |from: Option<&'a Value>| from.and_then(Value::as_array).into_iter().flatten();
    // The operation's own come last: they replace the path's.
    list(of.item.get("parameters"))
        .take(MAX_PARAMS)
        .chain(list(of.operation.get("parameters")).take(MAX_PARAMS))
        .filter_map(|p| {
            let p = followed(root, p)?;
            let at = (p["in"].as_str()?, p["name"].as_str()?);
            let schema = p.get("schema").or_else(|| {
                let media = p["content"].as_object()?.values().next()?;
                media.get("schema")
            });
            Some((
                at,
                schema.map_or_else(|| "any".into(), |s| kind(root, s, 0)),
            ))
        })
        .collect()
}

/// `value`, or what its `$ref` names (a chain of them, a short one).
pub(super) fn followed<'a>(root: &'a Value, value: &'a Value) -> Option<&'a Value> {
    let mut at = value;
    for _ in 0..8 {
        match at.get("$ref").and_then(Value::as_str) {
            Some(to) => at = resolve(root, to)?,
            None => return Some(at),
        }
    }
    None
}

/// A schema's type and format, in a word or two.
pub(super) fn kind(root: &Value, schema: &Value, depth: usize) -> String {
    let Some(schema) = followed(root, schema).filter(|_| depth < 4) else {
        return "any".into();
    };
    let name = match &schema["type"] {
        Value::String(one) => one.clone(),
        // 3.1: `["string", "null"]`.
        Value::Array(several) => {
            let names: Vec<&str> = several.iter().filter_map(Value::as_str).collect();
            names.join(" or ")
        }
        _ if schema.get("properties").is_some() => "object".into(),
        _ if schema.get("enum").is_some() => "enum".into(),
        _ => "any".into(),
    };
    if name == "array" {
        return format!("array of {}", kind(root, &schema["items"], depth + 1));
    }
    let full = match schema["format"].as_str() {
        Some(format) => format!("{name} {format}"),
        None => name,
    };
    clip(&full, MAX_NAME)
}

/// What the keys of an object are: OpenAPI's words, or names the API's author chose.
#[derive(Clone, Copy, PartialEq)]
enum Keys {
    Words,
    Names,
}

/// Whether two parts of a document mean the same to a caller: texts and examples aside, and a
/// reference is the same only when what it names did not change.
///
/// shortcut: a reference to something outside `components` counts as unchanged; no generator
/// writes one.
fn same(a: &Value, b: &Value, keys: Keys, dirty: &HashSet<String>) -> bool {
    let (Value::Object(a), Value::Object(b)) = (a, b) else {
        return match (a, b) {
            (Value::Array(a), Value::Array(b)) => {
                a.len() == b.len() && a.iter().zip(b).all(|(a, b)| same(a, b, Keys::Words, dirty))
            }
            _ => a == b,
        };
    };
    if keys == Keys::Words
        && let (Some(Value::String(to)), Some(other)) = (a.get("$ref"), b.get("$ref"))
    {
        return other == to && !named_component(to).is_some_and(|c| dirty.contains(&c));
    }
    let counts = |key: &&String| keys == Keys::Names || !is_text(key);
    a.keys().filter(counts).count() == b.keys().filter(counts).count()
        && a.iter().filter(|(k, _)| counts(k)).all(|(key, a)| {
            let Some(b) = b.get(key) else {
                return false;
            };
            match (keys, key.as_str()) {
                (Keys::Words, "enum" | "const" | "default") => a == b,
                (Keys::Words, "required" | "type") => as_set(a) == as_set(b),
                (Keys::Words, "properties" | "patternProperties" | "$defs" | "definitions")
                | (Keys::Words, "content" | "headers" | "dependentSchemas") => {
                    same(a, b, Keys::Names, dirty)
                }
                _ => same(a, b, Keys::Words, dirty),
            }
        })
}

/// Words that say something to a reader only.
fn is_text(key: &str) -> bool {
    matches!(
        key,
        "description"
            | "summary"
            | "title"
            | "example"
            | "examples"
            | "externalDocs"
            | "deprecated"
            | "$comment"
    ) || key.starts_with("x-")
}

/// A list whose order says nothing, or the value itself.
fn as_set(value: &Value) -> BTreeSet<String> {
    match value {
        Value::Array(items) => items.iter().map(Value::to_string).collect(),
        one => BTreeSet::from([one.to_string()]),
    }
}

fn component(kind: &str, name: &str) -> String {
    let name = name.replace('~', "~0").replace('/', "~1");
    format!("#/components/{kind}/{name}")
}

/// The component a reference is to, or into.
fn named_component(reference: &str) -> Option<String> {
    let to = percent_decoded(reference);
    let mut parts = to.strip_prefix("#/components/")?.splitn(3, '/');
    let (kind, name) = (parts.next()?, parts.next()?);
    Some(format!("#/components/{kind}/{name}"))
}

/// The components that differ, and every one that reaches one of them.
fn changed_components(before: &Value, after: &Value) -> HashSet<String> {
    let all = |root| -> HashMap<String, &Value> { components(root).collect() };
    let (was, now) = (all(before), all(after));
    let none = HashSet::new();
    let mut dirty: HashSet<String> = was
        .keys()
        .chain(now.keys())
        .filter(|name| match (was.get(*name), now.get(*name)) {
            (Some(a), Some(b)) => !same(a, b, Keys::Words, &none),
            _ => true,
        })
        .cloned()
        .collect();
    let mut users: HashMap<String, Vec<&String>> = HashMap::new();
    for (name, value) in was.iter().chain(&now) {
        let mut to = HashSet::new();
        references(value, &mut to);
        for to in to {
            users.entry(to).or_default().push(name);
        }
    }
    let mut next: Vec<String> = dirty.iter().cloned().collect();
    while let Some(name) = next.pop() {
        for user in users.get(&name).into_iter().flatten() {
            if dirty.insert((*user).clone()) {
                next.push((*user).clone());
            }
        }
    }
    dirty
}

fn components(root: &Value) -> impl Iterator<Item = (String, &Value)> {
    let kinds = root["components"].as_object().into_iter().flatten();
    kinds
        .filter_map(|(kind, all)| Some((kind, all.as_object()?)))
        .flat_map(|(kind, all)| all.iter().map(move |(name, v)| (component(kind, name), v)))
}

fn references(value: &Value, out: &mut HashSet<String>) {
    match value {
        Value::Array(items) => items.iter().for_each(|v| references(v, out)),
        Value::Object(map) => {
            if let Some(to) = map.get("$ref").and_then(Value::as_str) {
                out.extend(named_component(to));
            }
            map.values().for_each(|v| references(v, out));
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::document::from_value;
    use super::*;

    fn doc(paths: Value, components: Value) -> Document {
        from_value(json!({
            "openapi": "3.0.3",
            "info": { "title": "t", "version": "1" },
            "servers": [{ "url": "https://a" }],
            "paths": paths,
            "components": components,
        }))
        .unwrap()
    }

    #[test]
    fn endpoints_come_go_and_move() {
        let before = doc(
            json!({
                "/v1/users/{id}": { "get": { "operationId": "getUser" } },
                "/old": { "get": { "operationId": "old" } },
                "/same/{a}": { "get": {} },
                "/twice": { "get": { "operationId": "twice" } },
            }),
            json!({}),
        );
        let mut after = doc(
            json!({
                "/v2/users/{id}": { "get": { "operationId": "getUser" } },
                "/new": { "get": {} },
                // A renamed path parameter is the same endpoint.
                "/same/{b}": { "get": {} },
                "/t1": { "get": { "operationId": "twice" } },
                "/t2": { "get": { "operationId": "twice" } },
            }),
            json!({}),
        );
        after.index.version = "2".into();
        after.index.servers[0].url = "https://b".into();
        let got = changes(&before, &after);
        let keys = |e: &[ApiEndpoint]| e.iter().map(|e| e.key.clone()).collect::<Vec<_>>();
        assert_eq!(keys(&got.added), ["GET /new", "GET /t1", "GET /t2"]);
        assert_eq!(keys(&got.removed), ["GET /old", "GET /twice"]);
        assert_eq!(got.moved.len(), 1);
        assert_eq!(got.moved[0].from, "GET /v1/users/{}");
        assert_eq!(got.moved[0].to.key, "GET /v2/users/{}");
        assert_eq!(got.info_version.unwrap().to, "2");
        assert_eq!(got.servers_added, ["https://b"]);
        assert_eq!(got.servers_removed, ["https://a"]);
        assert!(changes(&before, &before) == ApiChanges::default());
    }

    #[test]
    fn what_changed_on_an_endpoint() {
        let op = |q: Value, pet: Value, secure: Value| {
            doc(
                json!({ "/pets": {
                    "parameters": [{ "in": "header", "name": "X-A", "schema": { "type": "string" } }],
                    "post": {
                        "parameters": [q],
                        "requestBody": { "content": { "application/json": { "schema": { "$ref": "#/components/schemas/Order" } } } },
                        "responses": { "200": { "description": "a" }, "400": { "$ref": "#/components/responses/Bad" } },
                        "security": [{ "key": [] }],
                    },
                } }),
                json!({
                    // Order reaches Pet through List, and the two name each other.
                    "schemas": {
                        "Order": { "properties": { "pets": { "$ref": "#/components/schemas/List" } } },
                        "List": { "type": "array", "items": { "$ref": "#/components/schemas/Pet" }, "x": { "$ref": "#/components/schemas/Order" } },
                        "Pet": pet,
                    },
                    "responses": { "Bad": { "description": "bad" } },
                    "securitySchemes": { "key": secure },
                }),
            )
        };
        let page =
            |kind: &str| json!({ "in": "query", "name": "page", "schema": { "type": kind } });
        let pet = json!({ "type": "object", "required": ["a", "b"], "properties": { "description": { "type": "string" } } });
        let key = json!({ "type": "http", "scheme": "basic" });
        let before = op(page("string"), pet.clone(), key.clone());

        // Texts, and the order of a `required`, are no change.
        let mut words = pet.clone();
        words["description"] = json!("a pet");
        words["required"] = json!(["b", "a"]);
        assert_eq!(
            changes(&before, &op(page("string"), words, key.clone())),
            ApiChanges::default()
        );

        // A property named `description` is not a text.
        let mut retyped = pet.clone();
        retyped["properties"]["description"]["type"] = json!("integer");
        let got = changes(&before, &op(page("integer"), retyped, key.clone()));
        let [one] = got.changed.as_slice() else {
            panic!("{got:?}");
        };
        assert_eq!(one.key, "POST /pets");
        assert!(one.body && !one.security && one.responses.is_empty());
        assert_eq!(
            (
                one.params_retyped[0].from.as_str(),
                one.params_retyped[0].to.as_str()
            ),
            ("string", "integer")
        );

        let other = json!({ "in": "query", "name": "limit", "schema": { "type": "array", "items": { "type": "string", "format": "uuid" } } });
        let bearer = json!({ "type": "http", "scheme": "bearer" });
        let got = changes(&before, &op(other, pet, bearer)).changed.remove(0);
        assert_eq!(got.params_added[0].kind, "array of string uuid");
        assert_eq!(got.params_removed[0].name, "page");
        assert!(got.security && !got.body);
    }
}
