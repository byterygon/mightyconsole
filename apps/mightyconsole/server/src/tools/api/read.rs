//! Reading a spec copy (DOC-30 §3.3) within the frame limit: the index in pages of at most
//! [`PAGE`] endpoints, one endpoint with the schemas it references, one schema; each answer at
//! most [`MAX_ANSWER`] bytes, the references left out named so the UI reads them next.

use std::collections::{BTreeMap, BTreeSet, VecDeque};

use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;
use ts_rs::TS;

use super::document::{self, ApiEndpoint, ApiServer, Index};

/// Endpoints in one page of the index.
pub const PAGE: usize = 2000;
/// One endpoint or schema with what it references.
pub const MAX_ANSWER: usize = 2 * 1024 * 1024;

/// A page of the index.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiIndexPage {
    pub version: u64,
    pub title: String,
    pub info_version: String,
    pub openapi: String,
    pub servers: Vec<ApiServer>,
    pub tags: Vec<String>,
    pub endpoints: Vec<ApiEndpoint>,
    /// From 0.
    pub page: u32,
    pub pages: u32,
    pub total: u32,
}

/// The page `page` of `index` (an empty one past the end).
pub fn page_of(index: Index, version: u64, page: u32) -> ApiIndexPage {
    let total = index.endpoints.len();
    let pages = total.div_ceil(PAGE).max(1);
    let endpoints = index
        .endpoints
        .into_iter()
        .skip(page as usize * PAGE)
        .take(PAGE)
        .collect();
    ApiIndexPage {
        version,
        title: index.title,
        info_version: index.version,
        openapi: index.openapi,
        servers: index.servers,
        tags: index.tags,
        endpoints,
        page,
        pages: pages as u32,
        total: total as u32,
    }
}

/// What a value references, with the referenced values that fit.
#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReferenced {
    /// `#/components/…` to its value, for every internal reference reached that fits.
    #[ts(type = "Record<string, unknown>")]
    pub refs: BTreeMap<String, Value>,
    /// Internal references reached that did not fit: read each with `api.spec.schema`.
    pub left_out: Vec<String>,
    /// References to another file or URL, or that name nothing: not loaded (DOC-30 OQ 8).
    pub external: Vec<String>,
}

/// One endpoint as the document has it.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiEndpointDetail {
    pub version: u64,
    pub key: String,
    pub method: String,
    pub path: String,
    /// The operation object.
    #[ts(type = "unknown")]
    pub operation: Value,
    /// The path item's own `parameters`, which the operation's add to or override.
    #[ts(type = "unknown")]
    pub path_parameters: Value,
    #[serde(flatten)]
    pub referenced: ApiReferenced,
}

/// One schema (or any internal reference).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchema {
    pub version: u64,
    #[serde(rename = "ref")]
    pub reference: String,
    #[ts(type = "unknown")]
    pub value: Value,
    #[serde(flatten)]
    pub referenced: ApiReferenced,
}

fn json_len(value: &Value) -> usize {
    serde_json::to_vec(value).map_or(usize::MAX, |b| b.len())
}

fn refs_in(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            if let Some(Value::String(r)) = map.get("$ref") {
                out.push(r.clone());
            }
            map.values().for_each(|v| refs_in(v, out));
        }
        Value::Array(list) => list.iter().for_each(|v| refs_in(v, out)),
        _ => {}
    }
}

/// The references `start` reaches, breadth first, within `budget` bytes.
pub fn referenced(root: &Value, start: &Value, mut budget: usize) -> ApiReferenced {
    let mut out = ApiReferenced::default();
    let mut seen = BTreeSet::new();
    let mut queue = VecDeque::new();
    let mut found = Vec::new();
    refs_in(start, &mut found);
    queue.extend(found);
    while let Some(reference) = queue.pop_front() {
        if !seen.insert(reference.clone()) {
            continue;
        }
        let Some(value) = reference
            .starts_with('#')
            .then(|| document::resolve(root, &reference))
            .flatten()
        else {
            out.external.push(reference);
            continue;
        };
        let size = json_len(value) + reference.len();
        if size > budget {
            out.left_out.push(reference);
            continue;
        }
        budget -= size;
        let mut next = Vec::new();
        refs_in(value, &mut next);
        queue.extend(next);
        out.refs.insert(reference, value.clone());
    }
    out
}

/// The endpoint `key` of `root`.
pub fn endpoint(root: &Value, version: u64, key: &str) -> Option<ApiEndpointDetail> {
    let op = document::operations(root).find(|o| o.key == key)?;
    let operation = op.operation.clone();
    let path_parameters = op.item.get("parameters").cloned().unwrap_or(Value::Null);
    let used = json_len(&operation) + json_len(&path_parameters);
    let both = Value::Array(vec![operation.clone(), path_parameters.clone()]);
    Some(ApiEndpointDetail {
        version,
        key: op.key,
        method: op.method.to_uppercase(),
        path: op.path.to_owned(),
        referenced: referenced(root, &both, MAX_ANSWER.saturating_sub(used)),
        operation,
        path_parameters,
    })
}

/// The value `reference` names in `root`, with what it references.
pub fn schema(root: &Value, version: u64, reference: &str) -> Option<ApiSchema> {
    let value = document::resolve(root, reference)?.clone();
    let used = json_len(&value);
    Some(ApiSchema {
        version,
        reference: reference.to_owned(),
        referenced: referenced(root, &value, MAX_ANSWER.saturating_sub(used)),
        value,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_endpoint_comes_with_what_it_references_within_the_budget() {
        let root = json!({
            "openapi": "3.0.3",
            "paths": { "/users/{id}": {
                "parameters": [{ "$ref": "#/components/parameters/Id" }],
                "get": { "responses": { "200": { "content": { "application/json": {
                    "schema": { "$ref": "#/components/schemas/User" } } } } } },
            } },
            "components": {
                "parameters": { "Id": { "name": "id", "in": "path" } },
                "schemas": {
                    "User": { "properties": { "best": { "$ref": "#/components/schemas/User" },
                                              "pet": { "$ref": "#/components/schemas/Pet" },
                                              "far": { "$ref": "other.yaml#/Far" } } },
                    "Pet": { "description": "x".repeat(100) },
                },
            },
        });
        let detail = endpoint(&root, 3, "GET /users/{}").unwrap();
        assert_eq!(detail.path, "/users/{id}");
        assert_eq!(
            detail.referenced.refs.keys().collect::<Vec<_>>(),
            [
                "#/components/parameters/Id",
                "#/components/schemas/Pet",
                "#/components/schemas/User"
            ]
        );
        assert_eq!(detail.referenced.external, ["other.yaml#/Far"]);
        // A small budget leaves the big one out and names it.
        let small = referenced(&root, &root["components"]["schemas"]["User"], 80);
        assert!(
            small
                .left_out
                .contains(&"#/components/schemas/Pet".to_owned())
        );
        assert!(endpoint(&root, 3, "POST /users/{}").is_none());
        let page = page_of(document::from_value(root).unwrap().index, 3, 0);
        assert_eq!((page.total, page.pages), (1, 1));
    }
}
