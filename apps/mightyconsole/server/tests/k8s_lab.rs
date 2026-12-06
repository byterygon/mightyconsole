//! The `k8s` tool against the test lab's k3s (Mightyconsole spec §8, TSK-82 batch 1): the
//! kubeconfig's contexts, connect, discovery, Table lists, a Secret kept out of `get` and given
//! by `reveal`, an object's events, and the watch. Needs
//! `pnpm --filter @byterygon/mightyconsole lab up k8s`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration k8s_lab::`.
//! The kubeconfig is `lab/.generated/kubeconfig` unless `MIGHTYCONSOLE_LAB_KUBECONFIG` names
//! another file.

#![cfg(feature = "lab-tests")]

use crate::support::*;
use ambidex::Kind;
use serde_json::{Value, json};

fn kubeconfig() -> String {
    let path = std::env::var("MIGHTYCONSOLE_LAB_KUBECONFIG").unwrap_or_else(|_| {
        concat!(env!("CARGO_MANIFEST_DIR"), "/../lab/.generated/kubeconfig").into()
    });
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e} (lab up k8s?)"))
}

async fn call(tab: &mut Tab, id: u32, procedure: &str, input: Value) -> Value {
    tab.call_answered(id, procedure, input).await;
    tab.result(id).await
}

async fn setup() -> (TestServer, Tab, String) {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    let profile = tab
        .store_profile(
            "k8s",
            "lab",
            json!({}),
            json!({ "kubeconfig": kubeconfig() }),
        )
        .await;
    let out = call(
        &mut tab,
        2,
        "k8s.connect",
        json!({ "profileId": profile, "context": "default" }),
    )
    .await;
    assert!(out["version"].as_str().unwrap().contains("k3s"), "{out}");
    assert_eq!(out["server"], json!("https://127.0.0.1:6443"));
    (t, tab, out["connId"].as_str().unwrap().to_owned())
}

fn gvr(group: &str, version: &str, resource: &str) -> Value {
    json!({ "group": group, "version": version, "resource": resource })
}

#[tokio::test]
async fn the_kubeconfig_lists_its_contexts_without_connecting() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let out = call(
        &mut tab,
        1,
        "k8s.kubeconfig.inspect",
        json!({ "draft": { "fields": {}, "secrets": { "kubeconfig": kubeconfig() } } }),
    )
    .await;
    let contexts = out["contexts"].as_array().unwrap();
    assert_eq!(contexts[0]["name"], json!("default"), "{out}");
    assert_eq!(contexts[0]["authKind"], json!("clientCert"));
    assert!(contexts[0].get("refused").is_none(), "{out}");
    assert!(
        !out.to_string().contains("BEGIN"),
        "no credential comes back: {out}"
    );
}

#[tokio::test]
async fn discovery_lists_and_a_secret() {
    let (_t, mut tab, conn) = setup().await;
    let found = call(&mut tab, 3, "k8s.discovery", json!({ "connId": conn })).await;
    let resources = found["resources"].as_array().unwrap();
    let has = |group: &str, plural: &str| {
        resources
            .iter()
            .any(|r| r["group"] == json!(group) && r["plural"] == json!(plural))
    };
    assert!(has("", "pods") && has("apps", "deployments") && has("lab.byterygon.dev", "widgets"));

    let pods = call(
        &mut tab,
        4,
        "k8s.resources.list",
        json!({ "connId": conn, "gvr": gvr("", "v1", "pods"), "namespace": "lab" }),
    )
    .await;
    let columns: Vec<&str> = pods["columns"]
        .as_array()
        .unwrap()
        .iter()
        .map(|c| c["name"].as_str().unwrap())
        .collect();
    assert!(
        columns.starts_with(&["Name", "Ready", "Status"]),
        "{columns:?}"
    );
    let rows = pods["rows"].as_array().unwrap();
    assert!(rows.len() >= 3, "{pods}");
    assert!(rows.iter().all(|r| r["namespace"] == json!("lab")));
    assert!(!pods["resourceVersion"].as_str().unwrap().is_empty());

    // Every namespace, a custom resource.
    let widgets = call(
        &mut tab,
        5,
        "k8s.resources.list",
        json!({ "connId": conn, "gvr": gvr("lab.byterygon.dev", "v1", "widgets") }),
    )
    .await;
    assert_eq!(widgets["rows"].as_array().unwrap().len(), 2, "{widgets}");

    // A Secret: its name in the list, no value in get, its values in reveal.
    let secrets = call(
        &mut tab,
        6,
        "k8s.resources.list",
        json!({ "connId": conn, "gvr": gvr("", "v1", "secrets"), "namespace": "lab" }),
    )
    .await;
    let name = secrets["rows"].as_array().unwrap()[0]["name"]
        .as_str()
        .unwrap()
        .to_owned();
    let got = call(
        &mut tab,
        7,
        "k8s.resources.get",
        json!({ "connId": conn, "gvr": gvr("", "v1", "secrets"), "namespace": "lab", "name": name }),
    )
    .await;
    assert!(got["object"].get("data").is_none(), "{got}");
    assert!(got["object"]["metadata"].get("managedFields").is_none());
    let revealed = call(
        &mut tab,
        8,
        "k8s.secrets.reveal",
        json!({ "connId": conn, "namespace": "lab", "name": name }),
    )
    .await;
    assert!(
        !revealed["data"].as_array().unwrap().is_empty(),
        "{revealed}"
    );
}

#[tokio::test]
async fn a_crashing_pod_has_events() {
    let (_t, mut tab, conn) = setup().await;
    let pods = call(
        &mut tab,
        3,
        "k8s.resources.list",
        json!({ "connId": conn, "gvr": gvr("", "v1", "pods"), "namespace": "lab" }),
    )
    .await;
    let crashy = pods["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["name"] == json!("crashloop"))
        .expect("the crash-looping pod");
    let events = call(
        &mut tab,
        4,
        "k8s.events.forObject",
        json!({ "connId": conn, "namespace": "lab", "uid": crashy["uid"] }),
    )
    .await;
    let events = events["events"].as_array().unwrap();
    assert!(!events.is_empty());
    assert!(
        events.iter().any(|e| e["reason"] == json!("BackOff")
            || e["reason"] == json!("Pulled")
            || e["reason"] == json!("Started")),
        "{events:?}"
    );
}

#[tokio::test]
async fn the_watch_sends_rows_and_ends_with_the_connection() {
    let (_t, mut tab, conn) = setup().await;
    // From version 0 the API server first sends every object as ADDED.
    tab.call_for(
        3,
        "k8s.resources.watch",
        json!({ "connId": conn, "gvr": gvr("apps", "v1", "deployments"), "namespace": "lab",
                "resourceVersion": "0", "streamId": "w1" }),
        60_000,
    )
    .await;
    let frame = tab.frame(3).await;
    assert_eq!(
        frame.kind,
        Kind::Chunk,
        "{}",
        String::from_utf8_lossy(&frame.payload)
    );
    let lines: Vec<Value> = frame
        .payload
        .split(|b| *b == b'\n')
        .filter(|l| !l.is_empty())
        .map(|l| serde_json::from_slice(l).unwrap())
        .collect();
    assert!(
        lines.iter().all(|l| l["type"] == json!("ADDED")),
        "{lines:?}"
    );
    assert!(
        lines.iter().any(|l| l["row"]["name"] == json!("web")),
        "{lines:?}"
    );
    // Releasing the connection ends the watch.
    call(&mut tab, 4, "k8s.disconnect", json!({ "connId": conn })).await;
    loop {
        let frame = tab.frame(3).await;
        match frame.kind {
            Kind::Chunk => tab.credit(3, 1).await,
            Kind::Error | Kind::StreamEnd => break,
            other => panic!("{other:?}"),
        }
    }
}
