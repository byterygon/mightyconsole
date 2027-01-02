//! Exports of my requests (DOC-30 §3.13, §3.16): our own format, or a Postman v2.1 collection
//! with its environment. Credentials are not part of a request and secret variables go by name
//! only; what the secret detector finds must be moved or kept on purpose first (§3.17.7), which
//! the caller does with `kept`.

use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use super::super::ApiEnvironmentTarget;
use super::super::detect::{self, ApiFindingWhy};
use super::super::prefs::EVERY_ENVIRONMENT;
use super::super::prefs::Marks;
use super::super::requests::{
    ApiBody, ApiItem, ApiItemKind, ApiParamIn, ApiParamValue, draft_of, in_order, inherited,
};
use super::super::variables::{Values, text};
use super::native;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiExportFormat {
    #[default]
    Mightyconsole,
    Postman,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiExportInput {
    pub conn_id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub format: Option<ApiExportFormat>,
    /// The API's samples too, in a folder `Samples`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub samples: Option<bool>,
    /// The environment of the Postman environment file; my active one when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub environment: Option<String>,
    /// The `key`s of findings kept on purpose ("This is not a secret").
    #[serde(default)]
    #[ts(optional = nullable)]
    pub kept: Option<Vec<String>>,
}

/// A value that looks like a secret; the export is refused until it is moved or kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiExportFinding {
    /// What `kept` takes: `<request id>:<place>`, `variables:<environment>.<name>` (mine) or
    /// `shared:<environment>.<name>`.
    pub key: String,
    /// The request, folder or variable.
    pub name: String,
    pub why: ApiFindingWhy,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiExportFile {
    pub name: String,
    pub total: u64,
    /// The first 1 MiB, base64.
    pub base64: String,
    /// Reads the rest with `api.response.read`, for 5 minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub response_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiExportOutput {
    /// Not yet moved or kept: while any is listed, `files` is empty.
    pub findings: Vec<ApiExportFinding>,
    pub files: Vec<ApiExportFile>,
    /// What the format has no place for: it is in no file.
    pub dropped: Vec<ApiExportDropped>,
}

/// A request that an export leaves out, or leaves a part of out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiExportDropped {
    pub id: String,
    /// The request's name.
    pub name: String,
    pub what: ApiExportDroppedWhat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiExportDroppedWhat {
    /// All of it: a Postman collection holds no gRPC.
    Grpc,
    /// All of it: it holds no WebSocket request either.
    Websocket,
    /// What the `connection_init` of a GraphQL subscription carries; the rest is in the file.
    InitPayload,
}

/// What an export holds, gathered from the store.
pub struct Export<'a> {
    /// The API's name.
    pub api: &'a str,
    pub environments: &'a [ApiEnvironmentTarget],
    /// The environment of the Postman environment file.
    pub environment: Option<&'a str>,
    /// The shared variables a request to it finds.
    pub shared: Values,
    /// My requests and folders, and the samples asked for, by id.
    pub items: BTreeMap<String, ApiItem>,
    /// My variables by environment id and `*`.
    pub variables: &'a BTreeMap<String, Values>,
    /// Those of `variables` that came from an answer or a script.
    pub as_is: Marks,
    /// My secret variables: `(environment id, name)`.
    pub secrets: Vec<(String, String)>,
}

impl Export<'_> {
    fn environment_name(&self, id: &str) -> String {
        self.environments
            .iter()
            .find(|e| e.id == id)
            .map_or_else(|| id.to_owned(), |e| e.name.clone())
    }

    /// Where my variables of `id` go in our own format.
    fn place(&self, id: &str) -> String {
        match id {
            EVERY_ENVIRONMENT => id.to_owned(),
            _ => self.environment_name(id),
        }
    }

    /// Every value that looks like a secret in what would be written.
    pub fn findings(&self, format: ApiExportFormat) -> Vec<ApiExportFinding> {
        let mut out = Vec::new();
        for item in self.items.values() {
            for found in detect::scan(item) {
                out.push(ApiExportFinding {
                    key: format!("{}:{}", item.id, found.place),
                    name: item.name.clone(),
                    why: found.why,
                });
            }
        }
        let mine = self
            .variables
            .iter()
            .map(|(id, values)| ("variables", self.environment_name(id), values));
        // A Postman environment file holds the environment's shared variables too.
        let shared = self
            .environments
            .iter()
            .filter(|e| {
                format == ApiExportFormat::Postman && Some(e.id.as_str()) == self.environment
            })
            .map(|e| ("shared", e.name.clone(), &self.shared));
        for (whose, at, variables) in mine.chain(shared) {
            for (name, value) in variables {
                if let Some(why) = detect::why(&text(value)) {
                    out.push(ApiExportFinding {
                        key: format!("{whose}:{at}.{name}"),
                        name: format!("{name} ({at})"),
                        why,
                    });
                }
            }
        }
        out
    }

    /// The files, as `(name, content)`.
    pub fn files(&self, format: ApiExportFormat) -> Vec<(String, Value)> {
        let api: String = self
            .api
            .chars()
            .map(|c| match c {
                c if c.is_control() || "/\\:*?\"<>|".contains(c) => '-',
                c => c,
            })
            .take(100)
            .collect();
        match format {
            ApiExportFormat::Mightyconsole => {
                vec![(format!("{api}.api-requests.json"), self.native())]
            }
            ApiExportFormat::Postman => vec![
                (format!("{api}.postman_collection.json"), self.collection()),
                (
                    format!("{api}.postman_environment.json"),
                    self.postman_environment(),
                ),
            ],
        }
    }

    fn native(&self) -> Value {
        let file = native::File {
            format: native::FORMAT.to_owned(),
            version: 1,
            requests: in_order(&self.items).into_iter().map(draft_of).collect(),
            variables: self
                .variables
                .iter()
                .map(|(id, v)| (self.place(id), v.clone()))
                .collect(),
            as_is: self
                .as_is
                .iter()
                .map(|(id, names)| (self.place(id), names.clone()))
                .collect(),
            secret_variables: self
                .secrets
                .iter()
                .map(|(id, name)| native::SecretName {
                    environment: self.environment_name(id),
                    name: name.clone(),
                })
                .collect(),
        };
        json!(file)
    }

    fn collection(&self) -> Value {
        // Postman keeps variables for a collection, not for a folder of it: the folders' go
        // there, the first of a name winning.
        let mut variables: BTreeMap<&str, &Value> = BTreeMap::new();
        for item in self.items.values() {
            for (name, value) in &item.variables {
                variables.entry(name).or_insert(value);
            }
        }
        json!({
            "info": {
                "name": self.api,
                "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json",
            },
            "item": self.postman_items(None, 0),
            "variable": variables
                .into_iter()
                .map(|(key, value)| json!({ "key": key, "value": value }))
                .collect::<Vec<_>>(),
        })
    }

    fn postman_items(&self, parent: Option<&str>, depth: usize) -> Vec<Value> {
        // One level past the folders there can be, so a loop of parents ends.
        if depth > super::super::requests::MAX_DEPTH + 1 {
            return Vec::new();
        }
        in_order(&self.items)
            .into_iter()
            .filter(|i| i.parent.as_deref() == parent)
            .map(|item| match item.kind {
                ApiItemKind::Folder => json!({
                    "name": item.name,
                    "item": self.postman_items(Some(&item.id), depth + 1),
                    "event": events(item),
                }),
                ApiItemKind::Request => json!({
                    "name": item.name,
                    "request": self.postman_request(item),
                    "event": events(item),
                }),
            })
            .collect()
    }

    fn postman_request(&self, item: &ApiItem) -> Value {
        let value_of = |at: ApiParamIn, name: &str| {
            item.params
                .iter()
                .find(|p| p.location == at && p.name == name)
                .map(|p| p.value.as_str())
        };
        // `{id}` is Postman's `:id`; a parameter inside a segment is written as its value.
        let segments: Vec<String> = item
            .path
            .as_deref()
            .unwrap_or_default()
            .trim_start_matches('/')
            .split('/')
            .map(
                |s| match s.strip_prefix('{').and_then(|s| s.strip_suffix('}')) {
                    Some(name) if !name.contains(['{', '}']) => format!(":{name}"),
                    _ => item
                        .params
                        .iter()
                        .filter(|p| p.location == ApiParamIn::Path && !p.value.is_empty())
                        .fold(s.to_owned(), |s, p| {
                            s.replace(&format!("{{{}}}", p.name), &p.value)
                        }),
                },
            )
            .collect();
        let query: Vec<&ApiParamValue> = item
            .params
            .iter()
            .filter(|p| p.location == ApiParamIn::Query)
            .collect();
        let mut raw = format!("{{{{baseUrl}}}}/{}", segments.join("/"));
        if query.iter().any(|p| !p.off) {
            let on = query.iter().filter(|p| !p.off);
            let pairs: Vec<String> = on.map(|p| format!("{}={}", p.name, p.value)).collect();
            raw = format!("{raw}?{}", pairs.join("&"));
        }
        let pair = |(key, value): (&str, &str)| json!({ "key": key, "value": value });
        let row = |key: &str, value: &str, off: bool| {
            let mut row = pair((key, value));
            if off {
                row["disabled"] = true.into();
            }
            row
        };
        let variables: Vec<Value> = segments
            .iter()
            .filter_map(|s| s.strip_prefix(':'))
            .map(|name| pair((name, value_of(ApiParamIn::Path, name).unwrap_or_default())))
            .collect();

        let mut headers: Vec<Value> = inherited(&self.items, item)
            .headers
            .iter()
            .chain(&item.headers)
            .map(|h| row(&h.name, &h.value, h.off))
            .collect();
        headers.extend(
            item.params
                .iter()
                .filter(|p| p.location == ApiParamIn::Header)
                .map(|p| row(&p.name, &p.value, p.off)),
        );
        let cookies: Vec<String> = item
            .params
            .iter()
            .filter(|p| p.location == ApiParamIn::Cookie && !p.off)
            .map(|p| format!("{}={}", p.name, p.value))
            .collect();
        if !cookies.is_empty() {
            headers.push(pair(("Cookie", &cookies.join("; "))));
        }
        let mut request = json!({
            "method": item.method,
            "url": {
                "raw": raw,
                "host": ["{{baseUrl}}"],
                "path": segments,
                "query": query.iter().map(|p| row(&p.name, &p.value, p.off)).collect::<Vec<_>>(),
                "variable": variables,
            },
        });
        if let Some(body) = &item.body {
            let (made, content_type) = postman_body(body);
            if let Some(media) = content_type {
                headers.push(pair(("Content-Type", media)));
            }
            request["body"] = made;
        }
        request["header"] = Value::Array(headers);
        request
    }

    fn postman_environment(&self) -> Value {
        let environment = self
            .environments
            .iter()
            .find(|e| Some(e.id.as_str()) == self.environment);
        // The environment's shared variables, mine for every environment, mine for this one.
        let mut values = Values::new();
        if let Some(e) = environment {
            values.extend(self.shared.clone());
            values.insert("baseUrl".into(), e.base_url.clone().into());
        }
        for at in [Some(EVERY_ENVIRONMENT), self.environment]
            .into_iter()
            .flatten()
        {
            values.extend(self.variables.get(at).cloned().unwrap_or_default());
        }
        let secrets: BTreeSet<&str> = self.secrets.iter().map(|(_, n)| n.as_str()).collect();
        let row = |key: &str, value: &str, kind: &str| json!({ "key": key, "value": value, "type": kind, "enabled": true });
        let rows: Vec<Value> = values
            .iter()
            .filter(|(k, _)| !secrets.contains(k.as_str()))
            .map(|(k, v)| row(k, &text(v), "default"))
            .chain(secrets.iter().map(|k| row(k, "", "secret")))
            .collect();
        let name = environment.map_or(self.api.to_owned(), |e| format!("{} {}", self.api, e.name));
        json!({ "name": name, "values": rows, "_postman_variable_scope": "environment" })
    }
}

/// Scripts as Postman keeps them; those switched off here are switched off there.
fn events(item: &ApiItem) -> Vec<Value> {
    let Some(scripts) = &item.scripts else {
        return Vec::new();
    };
    [("prerequest", &scripts.before), ("test", &scripts.after)]
        .into_iter()
        .filter(|(_, code)| !code.trim().is_empty())
        .map(|(listen, code)| {
            let exec: Vec<&str> = code.split('\n').collect();
            json!({
                "listen": listen,
                "disabled": !scripts.on,
                "script": { "type": "text/javascript", "exec": exec },
            })
        })
        .collect()
}

/// A body as Postman writes it, and the `Content-Type` it needs said.
pub(super) fn postman_body(body: &ApiBody) -> (Value, Option<&str>) {
    if let Some(g) = &body.graphql {
        let mut graphql = json!({ "query": g.query, "variables": g.variables });
        if let Some(name) = &g.operation_name {
            graphql["operationName"] = json!(name);
        }
        return (json!({ "mode": "graphql", "graphql": graphql }), None);
    }
    if let Some(file) = &body.file {
        let made = json!({ "mode": "file", "file": { "src": file.file_name } });
        return (made, Some(&body.media_type));
    }
    if !body.form.is_empty() {
        let multipart = body.media_type.starts_with("multipart/");
        let mode = if multipart { "formdata" } else { "urlencoded" };
        let rows: Vec<Value> = body
            .form
            .iter()
            .map(|f| {
                let mut row = match &f.file {
                    Some(file) => json!({ "key": f.name, "type": "file", "src": file.file_name }),
                    None => json!({ "key": f.name, "value": f.value, "type": "text" }),
                };
                if f.off {
                    row["disabled"] = true.into();
                }
                row
            })
            .collect();
        let mut made = json!({ "mode": mode });
        made[mode] = Value::Array(rows);
        return (made, None);
    }
    let language = match body.media_type.as_str() {
        m if m.contains("json") => "json",
        m if m.contains("xml") => "xml",
        m if m.contains("html") => "html",
        m if m.contains("javascript") => "javascript",
        _ => "text",
    };
    let made = json!({
        "mode": "raw",
        "raw": body.text,
        "options": { "raw": { "language": language } },
    });
    (made, Some(&body.media_type))
}
