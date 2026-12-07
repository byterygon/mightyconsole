//! Changing a context (DOC-21 §8.4, §8.5): server-side apply of documents (a dry run first, in
//! the UI), delete with a propagation, and scale and restart of the workloads that have them.
//!
//! **Targets.** `k8s.resources.apply` has no `namespace` field, so its target is the context:
//! only a grant on the whole context applies, whatever namespaces the documents name. Delete,
//! scale and restart name one `namespace`, which narrows the target; the path is built from it,
//! and discovery decides whether the resource takes one, so a namespaced grant cannot reach a
//! cluster-wide object.
//!
//! **What comes back.** Every object is redacted as `get` redacts it (a Secret's values, the
//! last-applied annotation, `managedFields`). The audit entry names the objects, never their
//! content: the documents are redacted from the input's digest.

use std::sync::Arc;

use hyper::Method;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use super::TOOL;
use super::client::{K8sClient, status_error};
use super::resources::{ApiResource, Gvr, collection_path, discover, redact, segment};
use crate::audit::{Note, list_note};
use crate::core::{RemoteError, ToolError, ToolErrorKind};

/// The field manager of every apply (§8.5).
pub const FIELD_MANAGER: &str = "mightyconsole";

/// The most documents one apply takes, and the most names one delete takes.
pub const MAX_DOCUMENTS: usize = 100;
pub const MAX_NAMES: usize = 100;

/// The annotation a restart sets on the pod template, as `kubectl rollout restart`.
pub const RESTARTED_AT: &str = "kubectl.kubernetes.io/restartedAt";

/// What every apply changes, left out when comparing the live object with the result
/// (Open question 73).
const ALWAYS_CHANGED: [&str; 4] = [
    "/metadata/generation",
    "/metadata/resourceVersion",
    "/metadata/managedFields",
    "/status",
];

/// A group, version and kind.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Gvk {
    /// `""` for the core group.
    pub group: String,
    pub version: String,
    pub kind: String,
}

/// The input of `k8s.resources.apply`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApplyInput {
    pub conn_id: String,
    /// The documents as JSON (the browser parses the YAML); a namespaced kind names its
    /// `metadata.namespace`.
    #[ts(type = "Array<Record<string, unknown>>")]
    #[schemars(with = "Vec<serde_json::Map<String, Value>>")]
    pub documents: Vec<Value>,
    pub dry_run: bool,
    /// Take over the fields other managers own.
    pub force: bool,
}

/// What an apply did to one document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApplyAction {
    Created,
    Configured,
    Unchanged,
    /// Refused: see `error`.
    Failed,
}

/// A field another manager owns, from an apply's conflict.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApplyConflict {
    pub manager: String,
    /// As the API server names it (`.spec.replicas`).
    pub field: String,
}

/// One document's result.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApplyResult {
    /// The document's place in the input.
    pub index: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub gvk: Option<Gvk>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub namespace: Option<String>,
    pub name: String,
    pub action: ApplyAction,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<ToolError>,
    /// For a field-manager conflict: who owns what (Force takes them over); else empty.
    pub conflicts: Vec<ApplyConflict>,
    /// The object as the API server returned it (as it would be, on a dry run), redacted.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "Record<string, unknown>")]
    #[schemars(with = "Option<serde_json::Map<String, Value>>")]
    pub result: Option<Value>,
}

/// What `k8s.resources.apply` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApplyOutput {
    pub results: Vec<ApplyResult>,
}

/// How a delete reaches what the object owns.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
pub enum Propagation {
    Background,
    Foreground,
    Orphan,
}

/// The input of `k8s.resources.delete`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteInput {
    pub conn_id: String,
    pub gvr: Gvr,
    /// For a namespaced resource, required; for a cluster-wide one, absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub namespace: Option<String>,
    pub names: Vec<String>,
    pub propagation: Propagation,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub grace_period_seconds: Option<u32>,
}

/// One name's result.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteResult {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<ToolError>,
}

/// What `k8s.resources.delete` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteOutput {
    pub results: Vec<DeleteResult>,
}

/// The input of `k8s.workloads.scale`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ScaleInput {
    pub conn_id: String,
    pub gvr: Gvr,
    pub namespace: String,
    pub name: String,
    pub replicas: u32,
}

/// What `k8s.workloads.scale` returns: the desired replicas the API server kept.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ScaleOutput {
    pub replicas: u32,
}

/// The input of `k8s.workloads.restart`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RestartInput {
    pub conn_id: String,
    pub gvr: Gvr,
    pub namespace: String,
    pub name: String,
}

/// What `k8s.workloads.restart` returns: the annotation's value.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RestartOutput {
    pub restarted_at: String,
}

/// The highest replicas a scale asks for (the API's `int32`).
const MAX_REPLICAS: u32 = i32::MAX as u32;

/// The resource types of the context: the handle's discovery, run first if it has none (or
/// again, with `refresh`).
pub async fn known(client: &K8sClient, refresh: bool) -> Result<Arc<Vec<ApiResource>>, ToolError> {
    let mut cached = client.discovery.lock().await;
    if !refresh && let Some((resources, _)) = cached.as_ref() {
        return Ok(Arc::clone(resources));
    }
    let found = discover(client).await?;
    let resources = Arc::new(found.resources);
    *cached = Some((Arc::clone(&resources), found.failed_groups));
    Ok(resources)
}

/// The type `gvr` names, refused when discovery does not have it.
fn resource_of<'a>(resources: &'a [ApiResource], gvr: &Gvr) -> Result<&'a ApiResource, ToolError> {
    resources
        .iter()
        .find(|r| r.group == gvr.group && r.plural == gvr.resource)
        .ok_or_else(|| {
            let mut e = ToolError::new(
                ToolErrorKind::NotFound,
                TOOL,
                format!("the cluster has no resource {}", gvr_text(gvr)),
            );
            e.resource = Some("resource".into());
            e
        })
}

fn gvr_text(gvr: &Gvr) -> String {
    if gvr.group.is_empty() {
        gvr.resource.clone()
    } else {
        format!("{}.{}", gvr.resource, gvr.group)
    }
}

/// `namespace` checked against the resource: required when it is namespaced, refused when it
/// is cluster-wide.
fn namespace_for<'a>(
    resource: &ApiResource,
    namespace: Option<&'a str>,
    field: &str,
) -> Result<Option<&'a str>, ToolError> {
    match (resource.namespaced, namespace.filter(|n| !n.is_empty())) {
        (true, Some(ns)) => Ok(Some(segment(field, ns)?)),
        (true, None) => Err(ToolError::invalid(
            TOOL,
            field,
            format!("{} is namespaced: name the namespace", resource.kind),
        )),
        (false, None) => Ok(None),
        (false, Some(_)) => Err(ToolError::invalid(
            TOOL,
            field,
            format!("{} is cluster-wide: it has no namespace", resource.kind),
        )),
    }
}

/// `apiVersion` as group and version.
fn group_version(api_version: &str) -> (&str, &str) {
    api_version.split_once('/').unwrap_or(("", api_version))
}

/// `value` without the fields every apply changes.
fn comparable(value: &Value) -> Value {
    let mut value = value.clone();
    for pointer in ALWAYS_CHANGED {
        let (parent, key) = pointer.rsplit_once('/').unwrap_or(("", pointer));
        let target = if parent.is_empty() {
            Some(&mut value)
        } else {
            value.pointer_mut(parent)
        };
        if let Some(map) = target.and_then(Value::as_object_mut) {
            map.remove(key);
        }
    }
    value
}

/// Created when there was no live object, else unchanged or configured.
pub fn action_of(live: Option<&Value>, result: &Value) -> ApplyAction {
    match live {
        None => ApplyAction::Created,
        Some(live) if comparable(live) == comparable(result) => ApplyAction::Unchanged,
        Some(_) => ApplyAction::Configured,
    }
}

/// The managers and fields of a field-manager conflict (`details.causes`).
pub fn conflicts_of(status: &kube::core::Status) -> Vec<ApplyConflict> {
    let Some(details) = &status.details else {
        return Vec::new();
    };
    details
        .causes
        .iter()
        .filter(|c| c.reason == "FieldManagerConflict")
        .map(|c| ApplyConflict {
            // `conflict with "kubectl-client-side-apply" using apps/v1`
            manager: c
                .message
                .split('"')
                .nth(1)
                .unwrap_or(c.message.as_str())
                .to_owned(),
            field: c.field.clone(),
        })
        .collect()
}

/// kube's error of an apply: a field-manager conflict keeps its causes and the remote code
/// `FieldManagerConflict`, so the UI offers Force only for it.
fn apply_error(client: &K8sClient, e: kube::Error) -> (ToolError, Vec<ApplyConflict>) {
    match e {
        kube::Error::Api(status) => {
            let conflicts = conflicts_of(&status);
            let mut error = status_error(status.code, &status.reason, &status.message);
            if !conflicts.is_empty() {
                error.remote = Some(RemoteError {
                    code: "FieldManagerConflict".into(),
                    name: Some(status.code.to_string()),
                    detail: None,
                });
            }
            (error, conflicts)
        }
        other => (client.error(other), Vec::new()),
    }
}

/// One document before any call: its type, namespace and name, or why it cannot be applied.
struct Parsed<'a> {
    gvk: Gvk,
    resource: Option<&'a ApiResource>,
    namespace: Option<String>,
    name: String,
}

fn parse<'a>(
    document: &Value,
    resources: &'a [ApiResource],
) -> Result<Parsed<'a>, (Parsed<'a>, ToolError)> {
    let text = |pointer: &str| document.pointer(pointer).and_then(Value::as_str);
    let (group, version) = group_version(text("/apiVersion").unwrap_or_default());
    let gvk = Gvk {
        group: group.to_owned(),
        version: version.to_owned(),
        kind: text("/kind").unwrap_or_default().to_owned(),
    };
    let mut parsed = Parsed {
        gvk,
        resource: None,
        namespace: text("/metadata/namespace")
            .filter(|n| !n.is_empty())
            .map(str::to_owned),
        name: text("/metadata/name").unwrap_or_default().to_owned(),
    };
    let invalid = |field: &str, message: String| ToolError::invalid(TOOL, field, message);
    if !document.is_object() {
        return Err((
            parsed,
            invalid("documents", "a document is an object".into()),
        ));
    }
    if parsed.gvk.version.is_empty() || parsed.gvk.kind.is_empty() {
        return Err((
            parsed,
            invalid("documents", "a document needs apiVersion and kind".into()),
        ));
    }
    if parsed.name.is_empty() {
        return Err((
            parsed,
            invalid("documents", "a document needs metadata.name".into()),
        ));
    }
    if let Err(e) = segment("metadata.name", &parsed.name) {
        return Err((parsed, e));
    }
    let Some(resource) = resources
        .iter()
        .find(|r| r.group == parsed.gvk.group && r.kind == parsed.gvk.kind)
    else {
        let mut e = ToolError::new(
            ToolErrorKind::NotFound,
            TOOL,
            format!(
                "the cluster has no kind {} in {}",
                parsed.gvk.kind,
                if parsed.gvk.group.is_empty() {
                    "the core group"
                } else {
                    &parsed.gvk.group
                }
            ),
        );
        e.resource = Some("kind".into());
        return Err((parsed, e));
    };
    parsed.resource = Some(resource);
    if let Err(e) = namespace_for(resource, parsed.namespace.as_deref(), "metadata.namespace") {
        return Err((parsed, e));
    }
    Ok(parsed)
}

/// The path of the object `name` of `resource` in `namespace`, at the document's version.
fn object_path(
    resource: &ApiResource,
    version: &str,
    namespace: Option<&str>,
    name: &str,
) -> Result<String, ToolError> {
    let gvr = Gvr {
        group: resource.group.clone(),
        version: version.to_owned(),
        resource: resource.plural.clone(),
    };
    Ok(format!(
        "{}/{}",
        collection_path(&gvr, namespace)?,
        segment("metadata.name", name)?
    ))
}

/// Applies the documents in order; each one's refusal is its own result. Leaves the audit's
/// notes in `notes`.
pub async fn apply(
    client: &K8sClient,
    input: &ApplyInput,
    notes: &mut Vec<Note>,
) -> Result<ApplyOutput, ToolError> {
    if input.documents.is_empty() || input.documents.len() > MAX_DOCUMENTS {
        return Err(ToolError::invalid(
            TOOL,
            "documents",
            format!("from 1 to {MAX_DOCUMENTS} documents"),
        ));
    }
    let mut resources = known(client, false).await?;
    let mut refreshed = false;
    let mut results = Vec::with_capacity(input.documents.len());
    for (index, document) in input.documents.iter().enumerate() {
        // A kind discovery does not have yet (a CRD applied earlier in the batch): once more.
        let missing = |r: &[ApiResource]| {
            let (group, _) = group_version(
                document
                    .pointer("/apiVersion")
                    .and_then(Value::as_str)
                    .unwrap_or_default(),
            );
            let kind = document
                .pointer("/kind")
                .and_then(Value::as_str)
                .unwrap_or_default();
            !kind.is_empty() && !r.iter().any(|x| x.group == group && x.kind == kind)
        };
        if !refreshed && missing(&resources) {
            refreshed = true;
            resources = known(client, true).await?;
        }
        results.push(apply_one(client, input, index, document, &resources).await);
    }
    notes.push(("dry_run", input.dry_run.to_string()));
    notes.push(("force", input.force.to_string()));
    list_note(
        notes,
        "objects",
        "objects_count",
        results.iter().map(|r| {
            let kind = r.gvk.as_ref().map(|g| g.kind.as_str()).unwrap_or("?");
            match &r.namespace {
                Some(ns) => format!("{kind} {ns}/{}", r.name),
                None => format!("{kind} {}", r.name),
            }
        }),
    );
    notes.push((
        "failed_count",
        results
            .iter()
            .filter(|r| r.action == ApplyAction::Failed)
            .count()
            .to_string(),
    ));
    Ok(ApplyOutput { results })
}

async fn apply_one(
    client: &K8sClient,
    input: &ApplyInput,
    index: usize,
    document: &Value,
    resources: &[ApiResource],
) -> ApplyResult {
    let failed =
        |parsed: Parsed<'_>, error: ToolError, conflicts: Vec<ApplyConflict>| ApplyResult {
            index: index as u32,
            gvk: (!parsed.gvk.kind.is_empty()).then_some(parsed.gvk),
            namespace: parsed.namespace,
            name: parsed.name,
            action: ApplyAction::Failed,
            error: Some(error),
            conflicts,
            result: None,
        };
    let parsed = match parse(document, resources) {
        Ok(parsed) => parsed,
        Err((parsed, e)) => return failed(parsed, e, Vec::new()),
    };
    let Some(resource) = parsed.resource else {
        unreachable!("parse sets the resource")
    };
    let path = match object_path(
        resource,
        &parsed.gvk.version,
        parsed.namespace.as_deref(),
        &parsed.name,
    ) {
        Ok(path) => path,
        Err(e) => return failed(parsed, e, Vec::new()),
    };
    let live = match client.get_json(&path, "application/json").await {
        Ok(live) => Some(live),
        Err(e) if e.kind == ToolErrorKind::NotFound => None,
        Err(e) => return failed(parsed, e, Vec::new()),
    };
    let query = {
        let mut query = url::form_urlencoded::Serializer::new(String::new());
        query.append_pair("fieldManager", FIELD_MANAGER);
        if input.force {
            query.append_pair("force", "true");
        }
        if input.dry_run {
            query.append_pair("dryRun", "All");
        }
        query.finish()
    };
    let body = match serde_json::to_vec(document) {
        Ok(body) => body,
        Err(e) => {
            return failed(
                parsed,
                ToolError::invalid(TOOL, "documents", e.to_string()),
                Vec::new(),
            );
        }
    };
    let answer = client
        .send(
            Method::PATCH,
            &format!("{path}?{query}"),
            "application/apply-patch+yaml",
            body,
        )
        .await;
    match answer {
        Ok(mut result) => {
            let action = action_of(live.as_ref(), &result);
            redact(&mut result, false);
            ApplyResult {
                index: index as u32,
                gvk: Some(parsed.gvk),
                namespace: parsed.namespace,
                name: parsed.name,
                action,
                error: None,
                conflicts: Vec::new(),
                result: Some(result),
            }
        }
        Err(e) => {
            let (error, conflicts) = apply_error(client, e);
            failed(parsed, error, conflicts)
        }
    }
}

/// Deletes the names; each one's refusal is its own result.
pub async fn delete(
    client: &K8sClient,
    input: &DeleteInput,
    notes: &mut Vec<Note>,
) -> Result<DeleteOutput, ToolError> {
    if input.names.is_empty() || input.names.len() > MAX_NAMES {
        return Err(ToolError::invalid(
            TOOL,
            "names",
            format!("from 1 to {MAX_NAMES} names"),
        ));
    }
    let resources = known(client, false).await?;
    let resource = resource_of(&resources, &input.gvr)?;
    let namespace = namespace_for(resource, input.namespace.as_deref(), "namespace")?;
    let collection = collection_path(&input.gvr, namespace)?;
    for name in &input.names {
        segment("names", name)?;
    }
    let mut options = json!({
        "kind": "DeleteOptions",
        "apiVersion": "v1",
        "propagationPolicy": match input.propagation {
            Propagation::Background => "Background",
            Propagation::Foreground => "Foreground",
            Propagation::Orphan => "Orphan",
        },
    });
    if let Some(grace) = input.grace_period_seconds {
        options["gracePeriodSeconds"] = json!(grace);
    }
    let body = options.to_string().into_bytes();
    let mut results = Vec::with_capacity(input.names.len());
    for name in &input.names {
        let answer = client
            .send(
                Method::DELETE,
                &format!("{collection}/{name}"),
                "application/json",
                body.clone(),
            )
            .await;
        results.push(DeleteResult {
            name: name.clone(),
            error: answer.err().map(|e| client.error(e)),
        });
    }
    notes.push(("resource", gvr_text(&input.gvr)));
    if let Some(ns) = namespace {
        notes.push(("namespace", ns.to_owned()));
    }
    list_note(notes, "names", "names_count", input.names.iter().cloned());
    notes.push((
        "failed_count",
        results
            .iter()
            .filter(|r| r.error.is_some())
            .count()
            .to_string(),
    ));
    Ok(DeleteOutput { results })
}

/// The workloads scale takes (§8.4), and those restart takes.
const SCALABLE: [&str; 3] = ["deployments", "statefulsets", "replicasets"];
const RESTARTABLE: [&str; 3] = ["deployments", "statefulsets", "daemonsets"];

/// `gvr` checked against `kinds` of `apps`, the path of `name` in `namespace`.
fn workload_path(
    gvr: &Gvr,
    kinds: &[&str],
    namespace: &str,
    name: &str,
    what: &str,
) -> Result<String, ToolError> {
    if gvr.group != "apps" || !kinds.contains(&gvr.resource.as_str()) {
        return Err(ToolError::invalid(
            TOOL,
            "gvr",
            format!("{what} takes {} of apps", kinds.join(", ")),
        ));
    }
    Ok(format!(
        "{}/{}",
        collection_path(gvr, Some(segment("namespace", namespace)?))?,
        segment("name", name)?
    ))
}

/// Sets the desired replicas through the scale subresource.
pub async fn scale(
    client: &K8sClient,
    input: &ScaleInput,
    notes: &mut Vec<Note>,
) -> Result<ScaleOutput, ToolError> {
    let path = workload_path(
        &input.gvr,
        &SCALABLE,
        &input.namespace,
        &input.name,
        "scale",
    )?;
    if input.replicas > MAX_REPLICAS {
        return Err(ToolError::invalid(
            TOOL,
            "replicas",
            format!("at most {MAX_REPLICAS}"),
        ));
    }
    notes.push((
        "object",
        format!("{} {}/{}", input.gvr.resource, input.namespace, input.name),
    ));
    notes.push(("replicas", input.replicas.to_string()));
    let body = json!({ "spec": { "replicas": input.replicas } })
        .to_string()
        .into_bytes();
    let scale = client
        .send(
            Method::PATCH,
            &format!("{path}/scale"),
            "application/merge-patch+json",
            body,
        )
        .await
        .map_err(|e| client.error(e))?;
    let replicas = scale
        .pointer("/spec/replicas")
        .and_then(Value::as_u64)
        .and_then(|r| u32::try_from(r).ok())
        .unwrap_or(input.replicas);
    Ok(ScaleOutput { replicas })
}

/// `unix_ms` as `kubectl rollout restart` writes it: RFC 3339 in UTC, to the second.
pub fn rfc3339(unix_ms: u64) -> String {
    let secs = i64::try_from(unix_ms / 1000).unwrap_or(i64::MAX);
    time::OffsetDateTime::from_unix_timestamp(secs)
        .ok()
        .and_then(|t| {
            t.format(&time::format_description::well_known::Rfc3339)
                .ok()
        })
        .unwrap_or_else(|| "1970-01-01T00:00:00Z".to_owned())
}

/// Sets the restart annotation on the pod template, which rolls the pods out again.
pub async fn restart(
    client: &K8sClient,
    input: &RestartInput,
    now_unix_ms: u64,
    notes: &mut Vec<Note>,
) -> Result<RestartOutput, ToolError> {
    let path = workload_path(
        &input.gvr,
        &RESTARTABLE,
        &input.namespace,
        &input.name,
        "restart",
    )?;
    let restarted_at = rfc3339(now_unix_ms);
    notes.push((
        "object",
        format!("{} {}/{}", input.gvr.resource, input.namespace, input.name),
    ));
    let body = json!({
        "spec": { "template": { "metadata": { "annotations": { RESTARTED_AT: restarted_at } } } }
    })
    .to_string()
    .into_bytes();
    client
        .send(Method::PATCH, &path, "application/merge-patch+json", body)
        .await
        .map_err(|e| client.error(e))?;
    Ok(RestartOutput { restarted_at })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn resource(kind: &str, plural: &str, group: &str, namespaced: bool) -> ApiResource {
        ApiResource {
            group: group.into(),
            version: "v1".into(),
            kind: kind.into(),
            plural: plural.into(),
            namespaced,
            verbs: vec![],
            short_names: vec![],
            categories: vec![],
        }
    }

    fn lab() -> Vec<ApiResource> {
        vec![
            resource("Deployment", "deployments", "apps", true),
            resource("Namespace", "namespaces", "", false),
            resource("ConfigMap", "configmaps", "", true),
        ]
    }

    #[test]
    fn documents_need_a_known_kind_a_name_and_the_right_namespace() {
        let resources = lab();
        let ok = parse(
            &json!({"apiVersion": "apps/v1", "kind": "Deployment",
                    "metadata": {"name": "web", "namespace": "lab"}}),
            &resources,
        )
        .ok()
        .unwrap();
        assert_eq!(
            (ok.gvk.group.as_str(), ok.gvk.version.as_str()),
            ("apps", "v1")
        );
        assert_eq!(ok.namespace.as_deref(), Some("lab"));
        let path = object_path(ok.resource.unwrap(), "v1", Some("lab"), "web").unwrap();
        assert_eq!(path, "/apis/apps/v1/namespaces/lab/deployments/web");

        let refused = |doc: Value| parse(&doc, &resources).err().unwrap().1;
        let e =
            refused(json!({"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "c"}}));
        assert!(e.message.contains("namespaced"), "{e:?}");
        let e = refused(json!({"apiVersion": "v1", "kind": "Namespace",
                               "metadata": {"name": "n", "namespace": "lab"}}));
        assert!(e.message.contains("cluster-wide"), "{e:?}");
        let e = refused(json!({"apiVersion": "example.com/v1", "kind": "Widget",
                               "metadata": {"name": "w"}}));
        assert_eq!(
            (e.kind, e.resource.as_deref()),
            (ToolErrorKind::NotFound, Some("kind"))
        );
        let e = refused(json!({"apiVersion": "v1", "kind": "ConfigMap",
                               "metadata": {"name": "../x", "namespace": "lab"}}));
        assert_eq!(e.kind, ToolErrorKind::Invalid);
        let e = refused(json!({"kind": "ConfigMap", "metadata": {"name": "c"}}));
        assert!(e.message.contains("apiVersion"), "{e:?}");
        let e = refused(json!(["not", "an", "object"]));
        assert_eq!(e.kind, ToolErrorKind::Invalid);
    }

    #[test]
    fn the_action_leaves_out_what_every_apply_changes() {
        let live = json!({"metadata": {"name": "web", "resourceVersion": "1", "generation": 1,
                                       "managedFields": [{"manager": "kubectl"}]},
                          "spec": {"replicas": 2}, "status": {"readyReplicas": 2}});
        let same = json!({"metadata": {"name": "web", "resourceVersion": "2", "generation": 2},
                          "spec": {"replicas": 2}, "status": {"readyReplicas": 1}});
        let more = json!({"metadata": {"name": "web"}, "spec": {"replicas": 5}});
        assert_eq!(action_of(None, &same), ApplyAction::Created);
        assert_eq!(action_of(Some(&live), &same), ApplyAction::Unchanged);
        assert_eq!(action_of(Some(&live), &more), ApplyAction::Configured);
    }

    #[test]
    fn a_field_manager_conflict_names_the_managers() {
        let status: kube::core::Status = serde_json::from_value(json!({
            "status": "Failure", "reason": "Conflict", "code": 409,
            "message": "Apply failed with 1 conflict: conflict with \"kubectl-client-side-apply\" using apps/v1: .spec.replicas",
            "details": {"causes": [{"reason": "FieldManagerConflict",
                                    "message": "conflict with \"kubectl-client-side-apply\" using apps/v1",
                                    "field": ".spec.replicas"}]}
        }))
        .unwrap();
        assert_eq!(
            conflicts_of(&status),
            vec![ApplyConflict {
                manager: "kubectl-client-side-apply".into(),
                field: ".spec.replicas".into()
            }]
        );
        let stale: kube::core::Status = serde_json::from_value(json!({
            "status": "Failure", "reason": "Conflict", "code": 409,
            "message": "the object has been modified"
        }))
        .unwrap();
        assert!(conflicts_of(&stale).is_empty());
    }

    #[test]
    fn workloads_are_checked_before_any_call() {
        let gvr = |r: &str| Gvr {
            group: "apps".into(),
            version: "v1".into(),
            resource: r.into(),
        };
        assert_eq!(
            workload_path(&gvr("deployments"), &SCALABLE, "lab", "web", "scale").unwrap(),
            "/apis/apps/v1/namespaces/lab/deployments/web"
        );
        assert!(workload_path(&gvr("daemonsets"), &SCALABLE, "lab", "web", "scale").is_err());
        assert!(workload_path(&gvr("replicasets"), &RESTARTABLE, "lab", "web", "restart").is_err());
        let core = Gvr {
            group: String::new(),
            version: "v1".into(),
            resource: "deployments".into(),
        };
        assert!(workload_path(&core, &SCALABLE, "lab", "web", "scale").is_err());
        assert!(workload_path(&gvr("deployments"), &SCALABLE, "../x", "web", "scale").is_err());
    }

    #[test]
    fn restarted_at_is_rfc3339_to_the_second() {
        assert_eq!(rfc3339(1_765_017_711_999), "2025-12-06T10:41:51Z");
    }

    #[test]
    fn delete_namespaces_follow_discovery() {
        let resources = lab();
        let ns = resource_of(
            &resources,
            &Gvr {
                group: String::new(),
                version: "v1".into(),
                resource: "namespaces".into(),
            },
        )
        .unwrap();
        assert!(namespace_for(ns, Some("lab"), "namespace").is_err());
        assert_eq!(namespace_for(ns, None, "namespace").unwrap(), None);
        let cm = resource_of(
            &resources,
            &Gvr {
                group: String::new(),
                version: "v1".into(),
                resource: "configmaps".into(),
            },
        )
        .unwrap();
        assert!(namespace_for(cm, None, "namespace").is_err());
        assert_eq!(
            namespace_for(cm, Some("lab"), "namespace").unwrap(),
            Some("lab")
        );
        assert!(
            resource_of(
                &resources,
                &Gvr {
                    group: "x".into(),
                    version: "v1".into(),
                    resource: "y".into()
                }
            )
            .is_err()
        );
    }
}
