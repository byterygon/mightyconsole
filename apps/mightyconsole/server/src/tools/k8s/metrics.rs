//! Top (DOC-21 Open question 88): CPU and memory of nodes and pods now, from
//! `metrics.k8s.io/v1beta1`, joined on the server with the nodes' allocatable and the pods'
//! limits, so a poll is one call. Usage only: no history.
//!
//! **Target.** With a `namespace` the call's target narrows to it, so only that namespace's pods
//! come back and no node: nodes are cluster-wide, and a grant on one namespace does not reach
//! them (Open question 105).
//!
//! **No Metrics API.** `metrics.k8s.io` not registered answers 404, its service down 503; both
//! come back as an error with `resource: "metrics"`, so the tab draws its own state.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::client::K8sClient;
use super::resources::segment;
use crate::core::{ToolError, ToolErrorKind};

const METRICS: &str = "/apis/metrics.k8s.io/v1beta1";

/// The input of `k8s.metrics.top`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sTopInput {
    pub conn_id: String,
    /// One namespace's pods, and no node; absent for every namespace and the nodes.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub namespace: Option<String>,
}

/// What `k8s.metrics.top` returns.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sTopOutput {
    /// Absent when the call named a namespace.
    pub nodes: Option<Vec<K8sNodeTop>>,
    /// The pods that are not finished (Succeeded and Failed pods have no usage).
    pub pods: Vec<K8sPodTop>,
    /// The newest sample's time (RFC 3339), when there is one.
    pub sampled_at: Option<String>,
}

/// A node's usage and what it can give.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sNodeTop {
    pub name: String,
    pub ready: bool,
    /// Absent when metrics-server has no sample of it yet.
    pub cpu_millis: Option<u64>,
    pub memory_bytes: Option<u64>,
    pub cpu_allocatable_millis: Option<u64>,
    pub memory_allocatable_bytes: Option<u64>,
    /// Unfinished pods scheduled on it.
    pub pods: u32,
    pub pod_capacity: Option<u32>,
}

/// A pod's usage against its limits.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sPodTop {
    pub namespace: String,
    pub name: String,
    pub node: Option<String>,
    pub phase: String,
    /// A container's waiting reason (`CrashLoopBackOff`), the first there is.
    pub reason: Option<String>,
    /// Absent when there is no sample (a restarting container, a pod just started).
    pub cpu_millis: Option<u64>,
    pub memory_bytes: Option<u64>,
    /// The sum of the containers' limits; absent when one of them has none.
    pub cpu_limit_millis: Option<u64>,
    pub memory_limit_bytes: Option<u64>,
    pub containers: Vec<K8sContainerTop>,
}

/// One container of a pod.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sContainerTop {
    pub name: String,
    pub cpu_millis: Option<u64>,
    pub memory_bytes: Option<u64>,
    pub cpu_limit_millis: Option<u64>,
    pub memory_limit_bytes: Option<u64>,
}

/// A Kubernetes quantity (`250m`, `1.5`, `3254Mi`, `1e3`, `12345n`) in base units.
pub fn quantity(text: &str) -> Option<f64> {
    let text = text.trim();
    if let Ok(n) = text.parse::<f64>() {
        return n.is_finite().then_some(n);
    }
    const SUFFIXES: [(&str, f64); 15] = [
        ("Ki", 1024.0),
        ("Mi", 1024.0 * 1024.0),
        ("Gi", 1024.0 * 1024.0 * 1024.0),
        ("Ti", 1024.0 * 1024.0 * 1024.0 * 1024.0),
        ("Pi", 1024.0 * 1024.0 * 1024.0 * 1024.0 * 1024.0),
        ("Ei", 1024.0 * 1024.0 * 1024.0 * 1024.0 * 1024.0 * 1024.0),
        ("n", 1e-9),
        ("u", 1e-6),
        ("m", 1e-3),
        ("k", 1e3),
        ("M", 1e6),
        ("G", 1e9),
        ("T", 1e12),
        ("P", 1e15),
        ("E", 1e18),
    ];
    SUFFIXES.iter().find_map(|(suffix, factor)| {
        let n = text.strip_suffix(suffix)?.parse::<f64>().ok()?;
        n.is_finite().then_some(n * factor)
    })
}

fn millis(v: Option<&Value>) -> Option<u64> {
    quantity(v?.as_str()?).map(|q| (q * 1000.0).round() as u64)
}

fn bytes(v: Option<&Value>) -> Option<u64> {
    quantity(v?.as_str()?).map(|q| q.round() as u64)
}

fn text(v: &Value, pointer: &str) -> String {
    v.pointer(pointer)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

fn items(list: &Value) -> &[Value] {
    list.get("items")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or_default()
}

/// The sum of `values`, absent when one is (a container without a limit).
fn sum(values: impl Iterator<Item = Option<u64>>) -> Option<u64> {
    values.sum()
}

/// A failure of the Metrics API, named so (`resource: "metrics"`).
fn metrics_error(mut e: ToolError) -> ToolError {
    if e.kind == ToolErrorKind::NotFound {
        e.message =
            "metrics.k8s.io is not registered on this cluster: Top needs metrics-server".to_owned();
    }
    e.resource = Some("metrics".to_owned());
    e
}

/// Joins the lists into Top's rows (`nodes` and `node_metrics` absent for one namespace).
pub fn join(pods: &Value, pod_metrics: &Value, nodes: Option<(&Value, &Value)>) -> K8sTopOutput {
    let mut sampled_at: Option<String> = None;
    let mut seen = |m: &Value| {
        let at = text(m, "/timestamp");
        if !at.is_empty() && sampled_at.as_deref().is_none_or(|s| at.as_str() > s) {
            sampled_at = Some(at);
        }
    };
    let usage: std::collections::HashMap<(String, String), &Value> = items(pod_metrics)
        .iter()
        .inspect(|m| seen(m))
        .map(|m| {
            (
                (text(m, "/metadata/namespace"), text(m, "/metadata/name")),
                m,
            )
        })
        .collect();
    let pods: Vec<K8sPodTop> = items(pods)
        .iter()
        .filter(|p| !matches!(text(p, "/status/phase").as_str(), "Succeeded" | "Failed"))
        .map(|p| {
            let namespace = text(p, "/metadata/namespace");
            let name = text(p, "/metadata/name");
            let sample = usage.get(&(namespace.clone(), name.clone()));
            let used = |container: &str| {
                sample
                    .and_then(|m| m.get("containers"))
                    .and_then(Value::as_array)
                    .and_then(|cs| cs.iter().find(|c| c["name"] == container))
                    .map(|c| {
                        (
                            millis(c.pointer("/usage/cpu")),
                            bytes(c.pointer("/usage/memory")),
                        )
                    })
            };
            let containers: Vec<K8sContainerTop> = p
                .pointer("/spec/containers")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .map(|c| {
                    let name = text(c, "/name");
                    let (cpu, memory) = used(&name).unwrap_or((None, None));
                    K8sContainerTop {
                        cpu_millis: cpu,
                        memory_bytes: memory,
                        cpu_limit_millis: millis(c.pointer("/resources/limits/cpu")),
                        memory_limit_bytes: bytes(c.pointer("/resources/limits/memory")),
                        name,
                    }
                })
                .collect();
            let reason = p
                .pointer("/status/containerStatuses")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .find_map(|s| s.pointer("/state/waiting/reason").and_then(Value::as_str))
                .map(str::to_owned);
            K8sPodTop {
                node: p
                    .pointer("/spec/nodeName")
                    .and_then(Value::as_str)
                    .map(str::to_owned),
                phase: text(p, "/status/phase"),
                reason,
                cpu_millis: sample.and(sum(containers.iter().map(|c| c.cpu_millis))),
                memory_bytes: sample.and(sum(containers.iter().map(|c| c.memory_bytes))),
                cpu_limit_millis: sum(containers.iter().map(|c| c.cpu_limit_millis)),
                memory_limit_bytes: sum(containers.iter().map(|c| c.memory_limit_bytes)),
                containers,
                namespace,
                name,
            }
        })
        .collect();
    let nodes = nodes.map(|(nodes, node_metrics)| {
        items(node_metrics).iter().for_each(&mut seen);
        items(nodes)
            .iter()
            .map(|n| {
                let name = text(n, "/metadata/name");
                let sample = items(node_metrics)
                    .iter()
                    .find(|m| text(m, "/metadata/name") == name);
                let ready = n
                    .pointer("/status/conditions")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .any(|c| c["type"] == "Ready" && c["status"] == "True");
                K8sNodeTop {
                    ready,
                    cpu_millis: millis(sample.and_then(|m| m.pointer("/usage/cpu"))),
                    memory_bytes: bytes(sample.and_then(|m| m.pointer("/usage/memory"))),
                    cpu_allocatable_millis: millis(n.pointer("/status/allocatable/cpu")),
                    memory_allocatable_bytes: bytes(n.pointer("/status/allocatable/memory")),
                    pods: pods
                        .iter()
                        .filter(|p| p.node.as_deref() == Some(name.as_str()))
                        .count() as u32,
                    pod_capacity: quantity(&text(n, "/status/allocatable/pods")).map(|q| q as u32),
                    name,
                }
            })
            .collect()
    });
    K8sTopOutput {
        nodes,
        pods,
        sampled_at,
    }
}

/// `k8s.metrics.top`: the lists, read together, then [`join`]ed.
pub async fn top(client: &K8sClient, input: &K8sTopInput) -> Result<K8sTopOutput, ToolError> {
    // shortcut: every unfinished pod of the scope in one list, no paging; page it when a cluster's
    // pod list gets too big for a 15 s poll.
    const UNFINISHED: &str = "fieldSelector=status.phase%21%3DSucceeded%2Cstatus.phase%21%3DFailed";
    let json = "application/json";
    match input.namespace.as_deref().filter(|n| !n.is_empty()) {
        Some(ns) => {
            let ns = segment("namespace", ns)?;
            let (pods_path, metrics_path) = (
                format!("/api/v1/namespaces/{ns}/pods?{UNFINISHED}"),
                format!("{METRICS}/namespaces/{ns}/pods"),
            );
            let (pods, metrics) = tokio::join!(
                client.get_json(&pods_path, json),
                client.get_json(&metrics_path, json),
            );
            Ok(join(&pods?, &metrics.map_err(metrics_error)?, None))
        }
        None => {
            let (pods_path, metrics_path, node_metrics_path) = (
                format!("/api/v1/pods?{UNFINISHED}"),
                format!("{METRICS}/pods"),
                format!("{METRICS}/nodes"),
            );
            let (pods, metrics, nodes, node_metrics) = tokio::join!(
                client.get_json(&pods_path, json),
                client.get_json(&metrics_path, json),
                client.get_json("/api/v1/nodes", json),
                client.get_json(&node_metrics_path, json),
            );
            let (metrics, node_metrics) = (
                metrics.map_err(metrics_error)?,
                node_metrics.map_err(metrics_error)?,
            );
            Ok(join(&pods?, &metrics, Some((&nodes?, &node_metrics))))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn quantities_in_base_units() {
        assert_eq!(millis(Some(&json!("250m"))), Some(250));
        assert_eq!(millis(Some(&json!("1.5"))), Some(1500));
        assert_eq!(millis(Some(&json!("123456789n"))), Some(123));
        assert_eq!(millis(Some(&json!("4"))), Some(4000));
        assert_eq!(bytes(Some(&json!("3254Mi"))), Some(3254 * 1024 * 1024));
        assert_eq!(bytes(Some(&json!("8039544Ki"))), Some(8039544 * 1024));
        assert_eq!(bytes(Some(&json!("1e3"))), Some(1000));
        assert_eq!(bytes(Some(&json!("2G"))), Some(2_000_000_000));
        assert_eq!(quantity("1E"), Some(1e18));
        assert_eq!(quantity("lots"), None);
        assert_eq!(millis(None), None);
    }

    fn pod(ns: &str, name: &str, phase: &str, node: &str, containers: Value) -> Value {
        json!({ "metadata": { "namespace": ns, "name": name }, "spec": { "nodeName": node, "containers": containers }, "status": { "phase": phase } })
    }

    #[test]
    fn pods_join_their_samples_and_limits_and_nodes_count_their_pods() {
        let pods = json!({ "items": [
            pod("shop", "db-0", "Running", "n1", json!([{ "name": "pg", "resources": { "limits": { "cpu": "1", "memory": "512Mi" } } }])),
            pod("shop", "api", "Running", "n1", json!([{ "name": "a", "resources": { "limits": { "cpu": "500m" } } }, { "name": "b" }])),
            pod("shop", "crashy", "Running", "n1", json!([{ "name": "c" }])),
            pod("shop", "done", "Succeeded", "n1", json!([{ "name": "j" }])),
        ]});
        let mut pods = pods;
        pods["items"][2]["status"]["containerStatuses"] =
            json!([{ "name": "c", "state": { "waiting": { "reason": "CrashLoopBackOff" } } }]);
        let metrics = json!({ "items": [
            { "metadata": { "namespace": "shop", "name": "db-0" }, "timestamp": "2026-12-07T10:52:15Z", "containers": [{ "name": "pg", "usage": { "cpu": "120m", "memory": "471Mi" } }] },
            { "metadata": { "namespace": "shop", "name": "api" }, "timestamp": "2026-12-07T10:52:10Z", "containers": [{ "name": "a", "usage": { "cpu": "10m", "memory": "20Mi" } }, { "name": "b", "usage": { "cpu": "5m", "memory": "10Mi" } }] },
        ]});
        let nodes = json!({ "items": [{ "metadata": { "name": "n1" }, "status": {
            "allocatable": { "cpu": "4", "memory": "8Gi", "pods": "110" },
            "conditions": [{ "type": "Ready", "status": "True" }] } }]});
        let node_metrics = json!({ "items": [{ "metadata": { "name": "n1" }, "timestamp": "2026-12-07T10:52:20Z", "usage": { "cpu": "1120m", "memory": "3174Mi" } }]});

        let top = join(&pods, &metrics, Some((&nodes, &node_metrics)));
        assert_eq!(top.sampled_at.as_deref(), Some("2026-12-07T10:52:20Z"));
        assert_eq!(top.pods.len(), 3, "the finished pod is left out");
        let db = &top.pods[0];
        assert_eq!(
            (db.cpu_millis, db.memory_bytes),
            (Some(120), Some(471 * 1024 * 1024))
        );
        assert_eq!(
            (db.cpu_limit_millis, db.memory_limit_bytes),
            (Some(1000), Some(512 * 1024 * 1024))
        );
        let api = &top.pods[1];
        assert_eq!(api.cpu_millis, Some(15));
        assert_eq!(api.cpu_limit_millis, None, "container b has no limit");
        assert_eq!(api.containers[0].cpu_limit_millis, Some(500));
        let crashy = &top.pods[2];
        assert_eq!(
            (crashy.cpu_millis, crashy.reason.as_deref()),
            (None, Some("CrashLoopBackOff"))
        );
        let n1 = &top.nodes.as_ref().unwrap()[0];
        assert!(n1.ready);
        assert_eq!(
            (n1.cpu_millis, n1.cpu_allocatable_millis),
            (Some(1120), Some(4000))
        );
        assert_eq!((n1.pods, n1.pod_capacity), (3, Some(110)));

        let one_namespace = join(&pods, &metrics, None);
        assert!(one_namespace.nodes.is_none());
    }

    #[test]
    fn a_missing_metrics_api_is_named() {
        let missing = metrics_error(super::super::client::status_error(404, "NotFound", ""));
        assert_eq!(missing.resource.as_deref(), Some("metrics"));
        assert!(
            missing.message.contains("metrics-server"),
            "{}",
            missing.message
        );
        let down = metrics_error(super::super::client::status_error(
            503,
            "ServiceUnavailable",
            "the server is currently unable to handle the request",
        ));
        assert_eq!(
            (down.resource.as_deref(), down.kind),
            (Some("metrics"), ToolErrorKind::Remote)
        );
        assert!(down.retryable);
    }
}
