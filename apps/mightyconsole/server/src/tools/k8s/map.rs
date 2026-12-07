//! The namespace map's view of a list (DOC-21 OQ 84, OQ 106): `k8s.resources.list` and `watch`
//! with `view: "map"` give each row `object`, a projection of the object that keeps only the
//! fields the map draws, kind by kind. Anything not listed is left out: annotations, a ConfigMap's
//! or a Secret's data, an env var's value (only the names an env var or envFrom refers to). A kind
//! the map does not draw is refused.

use serde_json::{Map, Value};

use super::TOOL;
use super::resources::Gvr;
use crate::core::ToolError;

/// What every kind keeps of its metadata.
const METADATA: &[&str] = &[
    "metadata/name",
    "metadata/namespace",
    "metadata/uid",
    "metadata/labels",
    "metadata/creationTimestamp",
    "metadata/deletionTimestamp",
    "metadata/ownerReferences/*/kind",
    "metadata/ownerReferences/*/name",
    "metadata/ownerReferences/*/uid",
    "metadata/ownerReferences/*/controller",
];

const WORKLOAD: &[&str] = &[
    "spec/replicas",
    "spec/selector",
    "status/replicas",
    "status/readyReplicas",
    "status/availableReplicas",
];

/// The fields each kind keeps, `/`-separated; `*` is every item of an array.
fn fields(gvr: &Gvr) -> Option<&'static [&'static str]> {
    Some(match (gvr.group.as_str(), gvr.resource.as_str()) {
        ("", "pods") => &[
            "spec/nodeName",
            "spec/volumes/*/name",
            "spec/volumes/*/configMap/name",
            "spec/volumes/*/secret/secretName",
            "spec/volumes/*/persistentVolumeClaim/claimName",
            "spec/volumes/*/projected/sources/*/configMap/name",
            "spec/volumes/*/projected/sources/*/secret/name",
            // shortcut: init containers' references are not read; add them if the map should draw them.
            "spec/containers/*/name",
            "spec/containers/*/ports",
            "spec/containers/*/envFrom/*/configMapRef/name",
            "spec/containers/*/envFrom/*/secretRef/name",
            "spec/containers/*/env/*/name",
            "spec/containers/*/env/*/valueFrom/configMapKeyRef/name",
            "spec/containers/*/env/*/valueFrom/secretKeyRef/name",
            "status/phase",
            "status/reason",
            "status/containerStatuses/*/name",
            "status/containerStatuses/*/ready",
            "status/containerStatuses/*/restartCount",
            "status/containerStatuses/*/state/waiting/reason",
            "status/containerStatuses/*/state/terminated/reason",
        ],
        ("", "services") => &["spec/type", "spec/clusterIP", "spec/selector", "spec/ports"],
        ("discovery.k8s.io", "endpointslices") => &[
            "endpoints/*/targetRef/kind",
            "endpoints/*/targetRef/name",
            "endpoints/*/conditions/ready",
            "endpoints/*/nodeName",
            "ports",
        ],
        ("networking.k8s.io", "ingresses") => &[
            "spec/ingressClassName",
            "spec/rules",
            "spec/tls/*/hosts",
            "spec/defaultBackend",
        ],
        ("networking.k8s.io", "networkpolicies") => &["spec"],
        ("", "nodes") => &["status/conditions/*/type", "status/conditions/*/status"],
        ("apps", "deployments" | "statefulsets" | "replicasets") => WORKLOAD,
        ("apps", "daemonsets") => &[
            "spec/selector",
            "status/desiredNumberScheduled",
            "status/numberReady",
        ],
        ("batch", "jobs") => &[
            "status/active",
            "status/succeeded",
            "status/failed",
            "status/completionTime",
        ],
        ("batch", "cronjobs") => &[
            "spec/schedule",
            "spec/suspend",
            "status/lastScheduleTime",
            "status/active/*/name",
        ],
        ("", "configmaps") => &[],
        ("", "secrets") => &["type"],
        ("", "persistentvolumeclaims") => {
            &["spec/volumeName", "spec/storageClassName", "status/phase"]
        }
        ("autoscaling", "horizontalpodautoscalers") => &[
            "spec/scaleTargetRef",
            "spec/minReplicas",
            "spec/maxReplicas",
            "status/currentReplicas",
            "status/desiredReplicas",
        ],
        _ => return None,
    })
}

/// Refuses a kind the map does not draw.
pub fn check(gvr: &Gvr) -> Result<(), ToolError> {
    fields(gvr).map(|_| ()).ok_or_else(|| {
        ToolError::invalid(
            TOOL,
            "view",
            format!(
                "the map does not draw {}; view \"map\" takes the kinds it draws",
                gvr.resource
            ),
        )
    })
}

/// The map's projection of `object` (a kind [`check`] took; another gives only the metadata).
pub fn project(gvr: &Gvr, object: &Value) -> Value {
    let mut out = Value::Null;
    for path in METADATA.iter().chain(fields(gvr).unwrap_or_default()) {
        let steps: Vec<&str> = path.split('/').collect();
        pick(object, &steps, &mut out);
    }
    out
}

/// Copies what `path` names in `from` into `into`, building the objects and arrays on the way
/// (only where something was found: no empty objects, no `null`s).
fn pick(from: &Value, path: &[&str], into: &mut Value) {
    let Some((step, rest)) = path.split_first() else {
        *into = from.clone();
        return;
    };
    if *step == "*" {
        let Some(items) = from.as_array() else { return };
        let mut out = match into.take() {
            Value::Array(out) => out,
            _ => vec![Value::Null; items.len()],
        };
        for (item, slot) in items.iter().zip(out.iter_mut()) {
            pick(item, rest, slot);
        }
        if out.iter().any(|v| !v.is_null()) {
            *into = Value::Array(out);
        }
        return;
    }
    let Some(child) = from.get(step) else { return };
    let mut slot = into.get_mut(*step).map(Value::take).unwrap_or(Value::Null);
    pick(child, rest, &mut slot);
    if slot.is_null() {
        if let Some(out) = into.as_object_mut() {
            out.remove(*step);
        }
        return;
    }
    if !into.is_object() {
        *into = Value::Object(Map::new());
    }
    if let Some(out) = into.as_object_mut() {
        out.insert((*step).to_owned(), slot);
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn gvr(group: &str, resource: &str) -> Gvr {
        Gvr {
            group: group.into(),
            version: "v1".into(),
            resource: resource.into(),
        }
    }

    #[test]
    fn a_pod_keeps_its_links_and_never_an_env_value() {
        let pod = json!({
            "metadata": { "name": "web-1", "namespace": "lab", "uid": "u1", "labels": { "app": "web" },
                "annotations": { "secret-ish": "x" }, "managedFields": [{}],
                "ownerReferences": [{ "kind": "ReplicaSet", "name": "web-6d", "uid": "r1", "controller": true, "apiVersion": "apps/v1" }] },
            "spec": { "nodeName": "k3s-server", "serviceAccountName": "default",
                "volumes": [{ "name": "conf", "configMap": { "name": "web-conf", "items": [{ "key": "a", "path": "a" }] } }, { "name": "tmp", "emptyDir": {} }],
                "containers": [{ "name": "web", "image": "nginx", "command": ["sh", "-c", "echo hunter2"],
                    "env": [{ "name": "PASSWORD", "value": "hunter2" }, { "name": "DB", "valueFrom": { "secretKeyRef": { "name": "db-creds", "key": "url" } } }],
                    "envFrom": [{ "secretRef": { "name": "api-keys" } }] }] },
            "status": { "phase": "Running", "podIP": "10.0.0.1", "containerStatuses": [{ "name": "web", "ready": true, "restartCount": 0, "state": { "running": {} } }] }
        });
        let out = project(&gvr("", "pods"), &pod);
        assert_eq!(
            out,
            json!({
                "metadata": { "name": "web-1", "namespace": "lab", "uid": "u1", "labels": { "app": "web" },
                    "ownerReferences": [{ "kind": "ReplicaSet", "name": "web-6d", "uid": "r1", "controller": true }] },
                "spec": { "nodeName": "k3s-server",
                    "volumes": [{ "name": "conf", "configMap": { "name": "web-conf" } }, { "name": "tmp" }],
                    "containers": [{ "name": "web",
                        "env": [{ "name": "PASSWORD" }, { "name": "DB", "valueFrom": { "secretKeyRef": { "name": "db-creds" } } }],
                        "envFrom": [{ "secretRef": { "name": "api-keys" } }] }] },
                "status": { "phase": "Running", "containerStatuses": [{ "name": "web", "ready": true, "restartCount": 0 }] }
            })
        );
        assert!(!out.to_string().contains("hunter2"));
    }

    #[test]
    fn a_secret_and_a_config_map_keep_their_metadata_only() {
        let secret = json!({ "type": "Opaque", "data": { "k": "aHVudGVyMg==" }, "stringData": { "k": "hunter2" },
            "metadata": { "name": "s", "annotations": { "kubectl.kubernetes.io/last-applied-configuration": "{\"data\":{}}" } } });
        assert_eq!(
            project(&gvr("", "secrets"), &secret),
            json!({ "type": "Opaque", "metadata": { "name": "s" } })
        );
        let map = json!({ "data": { "k": "v" }, "binaryData": { "b": "AA==" }, "metadata": { "name": "c" } });
        assert_eq!(
            project(&gvr("", "configmaps"), &map),
            json!({ "metadata": { "name": "c" } })
        );
    }

    #[test]
    fn a_kind_the_map_does_not_draw_is_refused() {
        assert!(check(&gvr("", "pods")).is_ok());
        assert!(check(&gvr("networking.k8s.io", "networkpolicies")).is_ok());
        let e = check(&gvr("rbac.authorization.k8s.io", "roles")).unwrap_err();
        assert_eq!(e.kind, crate::core::ToolErrorKind::Invalid);
        assert!(check(&gvr("", "serviceaccounts")).is_err());
    }
}
