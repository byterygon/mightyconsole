//! Browsing a context (DOC-21 §8.3, §8.5): discovery, lists through the Table API (the same
//! columns as `kubectl get`), their watch, one object as JSON, an object's events, and a
//! Secret's values on request.
//!
//! **Secrets.** A list carries only the Table's cells (name, type, number of keys, age). `get`
//! and the watch never carry a Secret's `data` or `stringData`, nor the
//! `kubectl.kubernetes.io/last-applied-configuration` annotation, which holds the whole Secret
//! as it was applied. Only `k8s.secrets.reveal` (`k8s.secrets.read`, audited) returns values.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use futures_util::StreamExt as _;
use futures_util::io::AsyncBufReadExt as _;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::Instant;
use ts_rs::TS;

use super::TOOL;
use super::client::{ACCEPT_TABLE, K8sClient};
use crate::core::{ToolError, ToolErrorKind};

/// The most rows one page of a list returns (DOC-21 §8.5: `limit: 500`).
pub const MAX_LIMIT: u32 = 500;

/// The annotation `kubectl apply` keeps the applied object in.
pub const LAST_APPLIED: &str = "kubectl.kubernetes.io/last-applied-configuration";

/// `Accept` of aggregated discovery (Kubernetes 1.30+): every group in two requests.
const ACCEPT_DISCOVERY: &str =
    "application/json;g=apidiscovery.k8s.io;v=v2;as=APIGroupDiscoveryList,application/json";

/// A resource type, as discovery lists it (the preferred version of each group).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiResource {
    /// `""` for the core group.
    pub group: String,
    pub version: String,
    pub kind: String,
    /// The plural the URL uses (`pods`, `deployments`).
    pub plural: String,
    pub namespaced: bool,
    pub verbs: Vec<String>,
    pub short_names: Vec<String>,
    pub categories: Vec<String>,
}

/// What `k8s.discovery` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveryOutput {
    pub resources: Vec<ApiResource>,
    /// Groups whose discovery failed (an aggregated API that is down, such as `metrics.k8s.io`);
    /// the others are listed.
    pub failed_groups: Vec<String>,
}

/// A group, version and resource (its plural).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Gvr {
    /// `""` for the core group.
    pub group: String,
    pub version: String,
    pub resource: String,
}

/// A column of the Table API.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TableColumn {
    pub name: String,
    /// `string`, `integer`, `number`, `boolean`, `date`.
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub format: Option<String>,
    /// 0 for the columns `kubectl get` shows, higher for `-o wide`.
    pub priority: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub description: Option<String>,
}

/// A row of the Table API (DOC-21 §8.5 `TableRow`).
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TableRow {
    pub uid: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub namespace: Option<String>,
    /// One value per column.
    #[ts(type = "unknown[]")]
    #[schemars(with = "Vec<Value>")]
    pub cells: Vec<Value>,
    /// `metadata.creationTimestamp` (RFC 3339).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub created: Option<String>,
    /// With `view: "map"`: the object as the map sees it ([`super::map`]); no cells then.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "Record<string, unknown>")]
    #[schemars(with = "Option<serde_json::Map<String, Value>>")]
    pub object: Option<Value>,
}

/// What a list or a watch carries: the Table's cells (the default), or the map's projection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ListView {
    Map,
}

/// The input of `k8s.resources.list`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListInput {
    pub conn_id: String,
    pub gvr: Gvr,
    /// One namespace; every namespace when absent (a cluster-scoped resource ignores it).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub namespace: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub label_selector: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub field_selector: Option<String>,
    /// At most 500, the default.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub limit: Option<u32>,
    /// The `continue` token of the previous page.
    #[serde(default, rename = "continue")]
    #[ts(optional = nullable, rename = "continue")]
    pub continue_token: Option<String>,
    /// `map`: each row carries the map's projection of its object instead of cells (OQ 106).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub view: Option<ListView>,
}

/// What `k8s.resources.list` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ListOutput {
    pub columns: Vec<TableColumn>,
    pub rows: Vec<TableRow>,
    /// Where `k8s.resources.watch` starts.
    pub resource_version: String,
    /// The token of the next page, when there is one.
    #[serde(rename = "continue", skip_serializing_if = "Option::is_none")]
    #[ts(optional, rename = "continue")]
    pub continue_token: Option<String>,
}

/// The input of `k8s.resources.watch`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WatchInput {
    pub conn_id: String,
    pub gvr: Gvr,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub namespace: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub label_selector: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub field_selector: Option<String>,
    /// The list's `resourceVersion`.
    pub resource_version: String,
    pub stream_id: String,
    /// As the list's.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub view: Option<ListView>,
}

/// One line of `k8s.resources.watch` (`jsonl`).
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WatchLine {
    /// `ADDED`, `MODIFIED`, `DELETED`, or `RESYNC` (after a 410 Gone: `rows` is the whole list
    /// again and replaces what the client had).
    #[serde(rename = "type")]
    pub kind: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub row: Option<TableRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rows: Option<Vec<TableRow>>,
    /// The columns, with a `RESYNC`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub columns: Option<Vec<TableColumn>>,
}

/// How `k8s.resources.watch` ended. A watch runs until the tab closes it (the call is
/// cancelled) or the connection is released, so it ends with that error, not with this.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WatchSummary {
    pub end_reason: String,
}

/// The input of `k8s.resources.get`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GetInput {
    pub conn_id: String,
    pub gvr: Gvr,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub namespace: Option<String>,
    pub name: String,
    /// Keep `metadata.managedFields` (the YAML view's switch).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub managed_fields: Option<bool>,
}

/// What `k8s.resources.get` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GetOutput {
    #[ts(type = "Record<string, unknown>")]
    #[schemars(with = "serde_json::Map<String, Value>")]
    pub object: Value,
}

/// The input of `k8s.events.forObject`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EventsInput {
    pub conn_id: String,
    /// The object's namespace; absent for a cluster-scoped object (its events are looked for
    /// in every namespace).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub namespace: Option<String>,
    pub uid: String,
}

/// One event of an object.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EventRow {
    /// `Normal` or `Warning`.
    #[serde(rename = "type")]
    pub kind: String,
    pub reason: String,
    pub message: String,
    pub count: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub first_seen: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_seen: Option<String>,
}

/// What `k8s.events.forObject` returns, newest first.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EventsOutput {
    pub events: Vec<EventRow>,
}

/// The input of `k8s.secrets.reveal`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RevealInput {
    pub conn_id: String,
    pub namespace: String,
    pub name: String,
}

/// One key of a revealed Secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SecretValue {
    pub key: String,
    /// The value as text, when its bytes are UTF-8.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub text: Option<String>,
    pub base64: String,
}

/// What `k8s.secrets.reveal` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RevealOutput {
    pub data: Vec<SecretValue>,
}

/// `value` as one path segment, refused when it could change the path.
pub fn segment<'a>(field: &str, value: &'a str) -> Result<&'a str, ToolError> {
    let bad = value.is_empty()
        || value == "."
        || value == ".."
        || value.len() > 253
        || value
            .chars()
            .any(|c| c.is_whitespace() || c.is_control() || "/?#%&\\".contains(c));
    if bad {
        return Err(ToolError::invalid(
            TOOL,
            field,
            format!("{value:?} is not a Kubernetes name"),
        ));
    }
    Ok(value)
}

/// The collection path of `gvr` in `namespace` (all namespaces when `None`).
pub fn collection_path(gvr: &Gvr, namespace: Option<&str>) -> Result<String, ToolError> {
    let version = segment("gvr.version", &gvr.version)?;
    let resource = segment("gvr.resource", &gvr.resource)?;
    let mut path = if gvr.group.is_empty() {
        format!("/api/{version}")
    } else {
        format!("/apis/{}/{version}", segment("gvr.group", &gvr.group)?)
    };
    if let Some(ns) = namespace.filter(|n| !n.is_empty()) {
        path.push_str(&format!("/namespaces/{}", segment("namespace", ns)?));
    }
    path.push('/');
    path.push_str(resource);
    Ok(path)
}

fn query(pairs: &[(&str, Option<&str>)]) -> String {
    let mut out = url::form_urlencoded::Serializer::new(String::new());
    for (k, v) in pairs {
        if let Some(v) = v.filter(|v| !v.is_empty()) {
            out.append_pair(k, v);
        }
    }
    let q = out.finish();
    if q.is_empty() { q } else { format!("?{q}") }
}

fn text(value: &Value, pointer: &str) -> String {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn opt_text(value: &Value, pointer: &str) -> Option<String> {
    value
        .pointer(pointer)
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// The rows' metadata: a Table row's `object` (PartialObjectMetadata), or a list item.
fn row_of(metadata_owner: &Value, cells: Vec<Value>) -> TableRow {
    TableRow {
        uid: text(metadata_owner, "/metadata/uid"),
        name: text(metadata_owner, "/metadata/name"),
        namespace: opt_text(metadata_owner, "/metadata/namespace"),
        cells,
        created: opt_text(metadata_owner, "/metadata/creationTimestamp"),
        object: None,
    }
}

/// A Table (or, from a server that ignored `as=Table`, a plain list) as columns and rows.
pub fn table(value: &Value) -> (Vec<TableColumn>, Vec<TableRow>) {
    if value.get("kind").and_then(Value::as_str) != Some("Table")
        && let Some(items) = value.get("items").and_then(Value::as_array)
    {
        let columns = vec![
            TableColumn {
                name: "Name".into(),
                kind: "string".into(),
                format: Some("name".into()),
                priority: 0,
                description: None,
            },
            TableColumn {
                name: "Created At".into(),
                kind: "date".into(),
                format: None,
                priority: 0,
                description: None,
            },
        ];
        let rows = items
            .iter()
            .map(|item| {
                let cells = vec![
                    json!(text(item, "/metadata/name")),
                    json!(text(item, "/metadata/creationTimestamp")),
                ];
                row_of(item, cells)
            })
            .collect();
        return (columns, rows);
    }
    let columns = value
        .get("columnDefinitions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|c| TableColumn {
            name: text(c, "/name"),
            kind: text(c, "/type"),
            format: opt_text(c, "/format"),
            priority: c.get("priority").and_then(Value::as_i64).unwrap_or(0),
            description: opt_text(c, "/description"),
        })
        .collect();
    let rows = value
        .get("rows")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|r| {
            let cells = r
                .get("cells")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            row_of(r.get("object").unwrap_or(&Value::Null), cells)
        })
        .collect();
    (columns, rows)
}

/// One page of a list.
pub async fn list(client: &K8sClient, input: &ListInput) -> Result<ListOutput, ToolError> {
    let limit = input
        .limit
        .unwrap_or(MAX_LIMIT)
        .clamp(1, MAX_LIMIT)
        .to_string();
    let path = collection_path(&input.gvr, input.namespace.as_deref())?
        + &query(&[
            ("labelSelector", input.label_selector.as_deref()),
            ("fieldSelector", input.field_selector.as_deref()),
            ("limit", Some(&limit)),
            ("continue", input.continue_token.as_deref()),
        ]);
    let map = map_view(input.view, &input.gvr)?;
    let value = client
        .get_json(&path, map.map_or(ACCEPT_TABLE, |_| ACCEPT_JSON))
        .await?;
    let (columns, rows) = match map {
        None => table(&value),
        Some(gvr) => (Vec::new(), projected(gvr, &value)),
    };
    Ok(ListOutput {
        columns,
        rows,
        resource_version: text(&value, "/metadata/resourceVersion"),
        continue_token: opt_text(&value, "/metadata/continue"),
    })
}

const ACCEPT_JSON: &str = "application/json";

/// The kind, when the map's view is asked for and the map draws it.
fn map_view(view: Option<ListView>, gvr: &Gvr) -> Result<Option<&Gvr>, ToolError> {
    match view {
        None => Ok(None),
        Some(ListView::Map) => super::map::check(gvr).map(|()| Some(gvr)),
    }
}

/// A plain list's items as rows with the map's projection.
fn projected(gvr: &Gvr, list: &Value) -> Vec<TableRow> {
    let items = list.get("items").and_then(Value::as_array);
    items
        .into_iter()
        .flatten()
        .map(|item| TableRow {
            object: Some(super::map::project(gvr, item)),
            ..row_of(item, Vec::new())
        })
        .collect()
}

/// What one watch event means for the stream.
#[derive(Debug, PartialEq)]
pub enum Event {
    /// A row added, changed or deleted; the version it brings.
    Row(Box<WatchLine>, String),
    /// A bookmark: only the version.
    Bookmark(String),
    /// 410 Gone: the version is too old; list again.
    Gone,
    /// Another error the server sent in the stream.
    Error(Box<ToolError>),
}

/// One line of a Table watch, or of a plain one for the map's view (`map`: its kind).
pub fn event(line: &str, map: Option<&Gvr>) -> Option<Event> {
    let value: Value = serde_json::from_str(line).ok()?;
    let kind = value.get("type").and_then(Value::as_str)?.to_owned();
    let object = value.get("object").unwrap_or(&Value::Null);
    match kind.as_str() {
        "ERROR" => {
            let code = object.get("code").and_then(Value::as_u64).unwrap_or(0) as u16;
            if code == 410 {
                return Some(Event::Gone);
            }
            Some(Event::Error(Box::new(super::client::status_error(
                code,
                &text(object, "/reason"),
                &text(object, "/message"),
            ))))
        }
        "BOOKMARK" => {
            let version = opt_text(object, "/metadata/resourceVersion")
                .or_else(|| opt_text(object, "/rows/0/object/metadata/resourceVersion"))?;
            Some(Event::Bookmark(version))
        }
        "ADDED" | "MODIFIED" | "DELETED" => {
            let (_, rows) = table(&json!({
                "kind": "Table",
                "rows": object.get("rows").cloned().unwrap_or_else(|| json!([{ "cells": [], "object": object }])),
            }));
            let mut row = rows.into_iter().next()?;
            if let Some(gvr) = map {
                row.cells.clear();
                row.object = Some(super::map::project(gvr, object));
            }
            let version = opt_text(object, "/rows/0/object/metadata/resourceVersion")
                .or_else(|| opt_text(object, "/metadata/resourceVersion"))
                .unwrap_or_default();
            Some(Event::Row(
                Box::new(WatchLine {
                    kind,
                    row: Some(row),
                    rows: None,
                    columns: None,
                }),
                version,
            ))
        }
        _ => None,
    }
}

/// How long one watch request runs before the server ends it and it is made again.
const WATCH_SECONDS: &str = "540";

/// A `jsonl` chunk is sent at this size or [`COALESCE`] after its first line (spec §2.5).
const CHUNK_BYTES: usize = 256 * 1024;
const COALESCE: Duration = Duration::from_millis(50);

/// The watch of a list: lines until the handle is released or the call cancelled. Each line
/// costs no credit; each chunk costs one, and the API server's stream is read only while the
/// client holds one.
pub async fn watch(
    ctx: &ambidex::Ctx,
    released: &tokio_util::sync::CancellationToken,
    sink: &ambidex::BinarySink,
    client: Arc<K8sClient>,
    input: &WatchInput,
    progress: &crate::core::Progress,
) -> Result<WatchSummary, ambidex::RpcError<ToolError>> {
    let base = collection_path(&input.gvr, input.namespace.as_deref())?;
    let map = map_view(input.view, &input.gvr)?;
    let mut version = input.resource_version.clone();
    let cancelled =
        || ambidex::RpcError::new(ambidex::Code::Cancelled, "the connection was closed");
    loop {
        let path = base.clone()
            + &query(&[
                ("watch", Some("1")),
                ("allowWatchBookmarks", Some("true")),
                ("resourceVersion", Some(&version)),
                ("timeoutSeconds", Some(WATCH_SECONDS)),
                ("labelSelector", input.label_selector.as_deref()),
                ("fieldSelector", input.field_selector.as_deref()),
            ]);
        let body = tokio::select! {
            biased;
            () = released.cancelled() => return Err(cancelled()),
            () = ctx.cancelled() => return Err(cancelled()),
            body = client.stream(&path, map.map_or(ACCEPT_TABLE, |_| ACCEPT_JSON)) => body,
        };
        let mut gone = false;
        match body {
            Err(e) if is_gone(&e) => gone = true,
            Err(e) => return Err(e.into()),
            Ok(body) => {
                let mut lines = body.lines();
                let mut ended = false;
                while !ended && !gone {
                    tokio::select! {
                        biased;
                        () = released.cancelled() => return Err(cancelled()),
                        () = ctx.cancelled() => return Err(cancelled()),
                        ready = sink.ready() => ready?,
                    }
                    let mut chunk = Vec::new();
                    let mut count = 0u64;
                    let mut deadline: Option<Instant> = None;
                    while chunk.len() < CHUNK_BYTES {
                        let next = match deadline {
                            None => tokio::select! {
                                biased;
                                () = released.cancelled() => return Err(cancelled()),
                                () = ctx.cancelled() => return Err(cancelled()),
                                next = lines.next() => next,
                            },
                            Some(at) => match tokio::time::timeout_at(at, lines.next()).await {
                                Err(_) => break,
                                Ok(next) => next,
                            },
                        };
                        let Some(line) = next else {
                            ended = true;
                            break;
                        };
                        let line = line.map_err(|e| {
                            ToolError::new(
                                ToolErrorKind::Connect,
                                TOOL,
                                format!("the watch of {} broke: {e}", client.server),
                            )
                        })?;
                        match event(&line, map) {
                            None => {}
                            Some(Event::Bookmark(v)) => version = v,
                            Some(Event::Gone) => {
                                gone = true;
                                break;
                            }
                            Some(Event::Error(e)) => return Err((*e).into()),
                            Some(Event::Row(out, v)) => {
                                if !v.is_empty() {
                                    version = v;
                                }
                                serde_json::to_writer(&mut chunk, &out).expect("a watch line");
                                chunk.push(b'\n');
                                count += 1;
                                deadline.get_or_insert_with(|| Instant::now() + COALESCE);
                            }
                        }
                    }
                    if count > 0 {
                        progress.scanned(count);
                        progress.matched(count, chunk.len() as u64);
                        sink.send(chunk).await?;
                    }
                }
            }
        }
        if gone {
            // The version is too old: list again, every page, and send it all as one RESYNC.
            let mut page = ListInput {
                conn_id: input.conn_id.clone(),
                gvr: input.gvr.clone(),
                namespace: input.namespace.clone(),
                label_selector: input.label_selector.clone(),
                field_selector: input.field_selector.clone(),
                limit: None,
                continue_token: None,
                view: input.view,
            };
            let mut all = list(&client, &page).await?;
            while let Some(next) = all.continue_token.take() {
                page.continue_token = Some(next);
                let more = list(&client, &page).await?;
                all.rows.extend(more.rows);
                all.continue_token = more.continue_token;
            }
            let page = all;
            version = page.resource_version;
            let mut chunk = serde_json::to_vec(&WatchLine {
                kind: "RESYNC".into(),
                row: None,
                rows: Some(page.rows),
                columns: Some(page.columns),
            })
            .expect("a resync line");
            chunk.push(b'\n');
            tokio::select! {
                biased;
                () = released.cancelled() => return Err(cancelled()),
                () = ctx.cancelled() => return Err(cancelled()),
                ready = sink.ready() => ready?,
            }
            sink.send(chunk).await?;
        }
    }
}

/// `object` without what must not reach the browser: a Secret's values (`data`, `stringData`,
/// the last-applied annotation), and `managedFields` unless asked for.
pub fn redact(object: &mut Value, managed_fields: bool) {
    let is_secret = object.get("kind").and_then(Value::as_str) == Some("Secret");
    if is_secret && let Some(map) = object.as_object_mut() {
        map.remove("data");
        map.remove("stringData");
    }
    if let Some(metadata) = object.get_mut("metadata").and_then(Value::as_object_mut) {
        if !managed_fields {
            metadata.remove("managedFields");
        }
        if is_secret
            && let Some(annotations) = metadata
                .get_mut("annotations")
                .and_then(Value::as_object_mut)
        {
            annotations.remove(LAST_APPLIED);
        }
    }
}

/// A `410 Gone` the API server answered a watch with.
fn is_gone(e: &ToolError) -> bool {
    e.remote.as_ref().and_then(|r| r.name.as_deref()) == Some("410")
}

/// One object, redacted.
pub async fn get(client: &K8sClient, input: &GetInput) -> Result<GetOutput, ToolError> {
    let path = format!(
        "{}/{}",
        collection_path(&input.gvr, input.namespace.as_deref())?,
        segment("name", &input.name)?
    );
    let mut object = client.get_json(&path, "application/json").await?;
    redact(&mut object, input.managed_fields == Some(true));
    Ok(GetOutput { object })
}

/// A Secret's values, decoded.
pub async fn reveal(client: &K8sClient, input: &RevealInput) -> Result<RevealOutput, ToolError> {
    let path = format!(
        "/api/v1/namespaces/{}/secrets/{}",
        segment("namespace", &input.namespace)?,
        segment("name", &input.name)?
    );
    let secret = client.get_json(&path, "application/json").await?;
    Ok(RevealOutput {
        data: secret_values(&secret),
    })
}

/// The keys of a Secret's `data`, sorted, as text when they are UTF-8.
pub fn secret_values(secret: &Value) -> Vec<SecretValue> {
    let mut out: Vec<SecretValue> = secret
        .get("data")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .map(|(key, value)| {
            let b64 = value.as_str().unwrap_or_default().to_owned();
            let text = base64::engine::general_purpose::STANDARD
                .decode(&b64)
                .ok()
                .and_then(|bytes| String::from_utf8(bytes).ok());
            SecretValue {
                key: key.clone(),
                text,
                base64: b64,
            }
        })
        .collect();
    out.sort_by(|a, b| a.key.cmp(&b.key));
    out
}

/// The events of the object `uid`: `events.k8s.io/v1`, then `v1` when that group is missing.
pub async fn events(client: &K8sClient, input: &EventsInput) -> Result<EventsOutput, ToolError> {
    let uid = segment("uid", &input.uid)?;
    let ns = input.namespace.as_deref().filter(|n| !n.is_empty());
    let scoped = |group_path: &str| -> Result<String, ToolError> {
        Ok(match ns {
            Some(ns) => format!(
                "{group_path}/namespaces/{}/events",
                segment("namespace", ns)?
            ),
            None => format!("{group_path}/events"),
        })
    };
    let new_api = scoped("/apis/events.k8s.io/v1")?
        + &query(&[("fieldSelector", Some(&format!("regarding.uid={uid}")))]);
    let mut events = match client.get_json(&new_api, "application/json").await {
        Ok(list) => event_rows(&list, true),
        Err(e) if e.kind == ToolErrorKind::NotFound => {
            let old_api = scoped("/api/v1")?
                + &query(&[("fieldSelector", Some(&format!("involvedObject.uid={uid}")))]);
            event_rows(&client.get_json(&old_api, "application/json").await?, false)
        }
        Err(e) => return Err(e),
    };
    events.sort_by(|a, b| b.last_seen.cmp(&a.last_seen));
    Ok(EventsOutput { events })
}

/// The rows of an event list (`events.k8s.io/v1` when `new_api`, else `v1`).
pub fn event_rows(list: &Value, new_api: bool) -> Vec<EventRow> {
    list.get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|e| {
            if new_api {
                let count = e
                    .pointer("/series/count")
                    .or_else(|| e.get("deprecatedCount"))
                    .and_then(Value::as_u64)
                    .unwrap_or(1);
                EventRow {
                    kind: text(e, "/type"),
                    reason: text(e, "/reason"),
                    message: text(e, "/note"),
                    count,
                    first_seen: opt_text(e, "/deprecatedFirstTimestamp")
                        .or_else(|| opt_text(e, "/eventTime")),
                    last_seen: opt_text(e, "/series/lastObservedTime")
                        .or_else(|| opt_text(e, "/deprecatedLastTimestamp"))
                        .or_else(|| opt_text(e, "/eventTime")),
                }
            } else {
                EventRow {
                    kind: text(e, "/type"),
                    reason: text(e, "/reason"),
                    message: text(e, "/message"),
                    count: e.get("count").and_then(Value::as_u64).unwrap_or(1),
                    first_seen: opt_text(e, "/firstTimestamp")
                        .or_else(|| opt_text(e, "/eventTime")),
                    last_seen: opt_text(e, "/lastTimestamp").or_else(|| opt_text(e, "/eventTime")),
                }
            }
        })
        .collect()
}

/// The resources of one aggregated discovery document (`APIGroupDiscoveryList`), the first
/// (preferred) version of each group.
fn aggregated(list: &Value, out: &mut Vec<ApiResource>) {
    for group in list
        .get("items")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let name = text(group, "/metadata/name");
        let Some(version) = group.pointer("/versions/0") else {
            continue;
        };
        let v = text(version, "/version");
        for r in version
            .get("resources")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let strings = |key: &str| -> Vec<String> {
                r.get(key)
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .filter_map(|s| s.as_str().map(str::to_owned))
                    .collect()
            };
            out.push(ApiResource {
                group: name.clone(),
                version: v.clone(),
                kind: text(r, "/responseKind/kind"),
                plural: text(r, "/resource"),
                namespaced: text(r, "/scope") == "Namespaced",
                verbs: strings("verbs"),
                short_names: strings("shortNames"),
                categories: strings("categories"),
            });
        }
    }
}

/// The resources of a legacy `APIResourceList` of `group`/`version` (subresources left out).
fn legacy(list: &Value, group: &str, version: &str, out: &mut Vec<ApiResource>) {
    for r in list
        .get("resources")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
    {
        let plural = text(r, "/name");
        if plural.contains('/') {
            continue;
        }
        let strings = |key: &str| -> Vec<String> {
            r.get(key)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|s| s.as_str().map(str::to_owned))
                .collect()
        };
        out.push(ApiResource {
            group: group.to_owned(),
            version: version.to_owned(),
            kind: text(r, "/kind"),
            plural,
            namespaced: r
                .get("namespaced")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            verbs: strings("verbs"),
            short_names: strings("shortNames"),
            categories: strings("categories"),
        });
    }
}

/// Every resource type of the cluster: aggregated discovery, or one request per group on an
/// API server older than 1.30.
pub async fn discover(client: &K8sClient) -> Result<DiscoveryOutput, ToolError> {
    let mut resources = Vec::new();
    let mut failed_groups = Vec::new();
    let core = client.get_json("/api", ACCEPT_DISCOVERY).await?;
    if core.get("kind").and_then(Value::as_str) == Some("APIGroupDiscoveryList") {
        aggregated(&core, &mut resources);
        let groups = client.get_json("/apis", ACCEPT_DISCOVERY).await?;
        aggregated(&groups, &mut resources);
        // A group whose aggregated API is down is listed with a stale or no version.
        for group in groups
            .get("items")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if text(group, "/versions/0/freshness") == "Stale" {
                failed_groups.push(text(group, "/metadata/name"));
            }
        }
    } else {
        let v1 = client.get_json("/api/v1", "application/json").await?;
        legacy(&v1, "", "v1", &mut resources);
        let groups = client.get_json("/apis", "application/json").await?;
        let preferred: Vec<(String, String)> = groups
            .get("groups")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|g| (text(g, "/name"), text(g, "/preferredVersion/version")))
            .collect();
        let lists = futures_util::future::join_all(preferred.iter().map(|(g, v)| async move {
            (
                g,
                v,
                client
                    .get_json(&format!("/apis/{g}/{v}"), "application/json")
                    .await,
            )
        }))
        .await;
        for (g, v, list) in lists {
            match list {
                Ok(list) => legacy(&list, g, v, &mut resources),
                Err(_) => failed_groups.push(g.clone()),
            }
        }
    }
    resources.sort_by(|a, b| (&a.group, &a.plural).cmp(&(&b.group, &b.plural)));
    Ok(DiscoveryOutput {
        resources,
        failed_groups,
    })
}

/// Counts of kinds by group, for a log line without names.
pub fn summary(resources: &[ApiResource]) -> BTreeMap<String, usize> {
    let mut out = BTreeMap::new();
    for r in resources {
        *out.entry(r.group.clone()).or_insert(0) += 1;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn gvr(group: &str, version: &str, resource: &str) -> Gvr {
        Gvr {
            group: group.into(),
            version: version.into(),
            resource: resource.into(),
        }
    }

    #[test]
    fn paths_are_built_from_checked_segments() {
        assert_eq!(
            collection_path(&gvr("", "v1", "pods"), Some("lab")).unwrap(),
            "/api/v1/namespaces/lab/pods"
        );
        assert_eq!(
            collection_path(&gvr("apps", "v1", "deployments"), None).unwrap(),
            "/apis/apps/v1/deployments"
        );
        for bad in ["../secrets", "a/b", "x?watch=1", "%2e%2e", ".."] {
            assert!(
                collection_path(&gvr("", "v1", "pods"), Some(bad)).is_err(),
                "{bad}"
            );
            assert!(segment("name", bad).is_err(), "{bad}");
        }
        // An empty namespace is every namespace; an empty name is refused.
        assert_eq!(
            collection_path(&gvr("", "v1", "pods"), Some("")).unwrap(),
            "/api/v1/pods"
        );
        assert!(segment("name", "").is_err());
        assert_eq!(
            segment("name", "system:node:k3s").unwrap(),
            "system:node:k3s"
        );
        assert_eq!(
            query(&[("labelSelector", Some("app in (web,api)")), ("x", None)]),
            "?labelSelector=app+in+%28web%2Capi%29"
        );
    }

    #[test]
    fn a_table_becomes_columns_and_rows() {
        let t = json!({
            "kind": "Table",
            "metadata": { "resourceVersion": "42" },
            "columnDefinitions": [
                { "name": "Name", "type": "string", "format": "name", "priority": 0 },
                { "name": "IP", "type": "string", "priority": 1 }
            ],
            "rows": [{
                "cells": ["web-1", "10.42.0.5"],
                "object": { "metadata": { "name": "web-1", "namespace": "lab", "uid": "u1",
                    "creationTimestamp": "2026-12-04T07:31:08Z",
                    "annotations": { LAST_APPLIED: "{\"data\":{\"password\":\"c2VjcmV0\"}}" } } }
            }]
        });
        let (columns, rows) = table(&t);
        assert_eq!(columns[1].priority, 1);
        assert_eq!(rows[0].uid, "u1");
        assert_eq!(rows[0].namespace.as_deref(), Some("lab"));
        // A row carries its cells, never the object's annotations.
        assert!(!serde_json::to_string(&rows).unwrap().contains("c2VjcmV0"));
        // A plain list (a server that ignored as=Table): names and ages.
        let (c, r) = table(
            &json!({ "kind": "WidgetList", "items": [{ "metadata": { "name": "w", "uid": "u" } }] }),
        );
        assert_eq!((c.len(), r[0].cells[0].clone()), (2, json!("w")));
    }

    #[test]
    fn watch_events() {
        let added = r#"{"type":"ADDED","object":{"kind":"Table","rows":[{"cells":["web-1","Running"],"object":{"metadata":{"name":"web-1","uid":"u1","resourceVersion":"43"}}}]}}"#;
        match event(added, None) {
            Some(Event::Row(line, v)) => {
                assert_eq!((line.kind.as_str(), v.as_str()), ("ADDED", "43"));
                assert_eq!(
                    line.row.unwrap().cells,
                    vec![json!("web-1"), json!("Running")]
                );
            }
            other => panic!("{other:?}"),
        }
        let bookmark =
            r#"{"type":"BOOKMARK","object":{"kind":"Pod","metadata":{"resourceVersion":"99"}}}"#;
        assert_eq!(event(bookmark, None), Some(Event::Bookmark("99".into())));
        let gone = r#"{"type":"ERROR","object":{"kind":"Status","code":410,"reason":"Expired","message":"too old resource version"}}"#;
        assert_eq!(event(gone, None), Some(Event::Gone));
        let forbidden = r#"{"type":"ERROR","object":{"kind":"Status","code":403,"reason":"Forbidden","message":"no"}}"#;
        assert!(
            matches!(event(forbidden, None), Some(Event::Error(e)) if e.kind == ToolErrorKind::Forbidden)
        );
        assert_eq!(event("not json", None), None);
        // The map's view: a plain object, projected, with no cells.
        let pod = r#"{"type":"MODIFIED","object":{"kind":"Pod","metadata":{"name":"web-1","uid":"u1","resourceVersion":"44","annotations":{"a":"b"}},"spec":{"nodeName":"n1","containers":[{"name":"c","env":[{"name":"P","value":"hunter2"}]}]}}}"#;
        let gvr = Gvr {
            group: String::new(),
            version: "v1".into(),
            resource: "pods".into(),
        };
        match event(pod, Some(&gvr)) {
            Some(Event::Row(line, v)) => {
                let row = line.row.unwrap();
                assert_eq!(
                    (v.as_str(), row.name.as_str(), row.cells.len()),
                    ("44", "web-1", 0)
                );
                assert_eq!(
                    row.object,
                    Some(
                        json!({ "metadata": { "name": "web-1", "uid": "u1" }, "spec": { "nodeName": "n1", "containers": [{ "name": "c", "env": [{ "name": "P" }] }] } })
                    )
                );
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_secret_loses_its_values_and_its_last_applied_copy() {
        let mut secret = json!({
            "kind": "Secret",
            "metadata": {
                "name": "db",
                "annotations": { LAST_APPLIED: "{\"data\":{\"password\":\"c2VjcmV0\"}}", "team": "a" },
                "managedFields": [{ "manager": "kubectl" }]
            },
            "data": { "password": "c2VjcmV0" },
            "stringData": { "token": "plain" },
            "type": "Opaque"
        });
        redact(&mut secret, false);
        let text = secret.to_string();
        assert!(
            !text.contains("c2VjcmV0") && !text.contains("plain"),
            "{text}"
        );
        assert_eq!(
            secret.pointer("/metadata/annotations/team"),
            Some(&json!("a"))
        );
        assert!(secret.pointer("/metadata/managedFields").is_none());
        // Another kind keeps its last-applied annotation; managedFields when asked.
        let mut cm = json!({ "kind": "ConfigMap", "metadata": { "annotations": { LAST_APPLIED: "{}" }, "managedFields": [] }, "data": { "a": "b" } });
        redact(&mut cm, true);
        assert!(cm.pointer("/data/a").is_some() && cm.pointer("/metadata/managedFields").is_some());
    }

    #[test]
    fn secret_values_are_decoded_when_text() {
        let s = json!({ "data": { "b": "/w==", "a": "aGVsbG8=" } });
        let v = secret_values(&s);
        assert_eq!(v[0].key, "a");
        assert_eq!(v[0].text.as_deref(), Some("hello"));
        assert_eq!((v[1].text.clone(), v[1].base64.as_str()), (None, "/w=="));
    }

    #[test]
    fn discovery_documents() {
        let agg = json!({ "kind": "APIGroupDiscoveryList", "items": [{
            "metadata": { "name": "apps" },
            "versions": [{ "version": "v1", "resources": [{
                "resource": "deployments", "responseKind": { "kind": "Deployment" },
                "scope": "Namespaced", "verbs": ["get", "list", "watch"], "shortNames": ["deploy"], "categories": ["all"]
            }] }]
        }] });
        let mut out = Vec::new();
        aggregated(&agg, &mut out);
        assert_eq!(out[0].plural, "deployments");
        assert!(out[0].namespaced && out[0].short_names == ["deploy"]);
        let old = json!({ "resources": [
            { "name": "pods", "kind": "Pod", "namespaced": true, "verbs": ["list"] },
            { "name": "pods/log", "kind": "Pod", "namespaced": true }
        ] });
        let mut out = Vec::new();
        legacy(&old, "", "v1", &mut out);
        assert_eq!(out.len(), 1);
        assert_eq!(summary(&out).get(""), Some(&1));
    }

    #[test]
    fn event_lists_of_both_apis() {
        let new = json!({ "items": [{ "type": "Warning", "reason": "BackOff", "note": "Back-off restarting",
            "series": { "count": 37, "lastObservedTime": "2026-12-04T10:52:00Z" }, "deprecatedFirstTimestamp": "2026-12-04T07:40:00Z" }] });
        let rows = event_rows(&new, true);
        assert_eq!(
            (rows[0].count, rows[0].message.as_str()),
            (37, "Back-off restarting")
        );
        assert_eq!(rows[0].last_seen.as_deref(), Some("2026-12-04T10:52:00Z"));
        let old = json!({ "items": [{ "type": "Normal", "reason": "Pulled", "message": "pulled", "count": 2,
            "firstTimestamp": "a", "lastTimestamp": "b" }] });
        assert_eq!(event_rows(&old, false)[0].first_seen.as_deref(), Some("a"));
    }
}
