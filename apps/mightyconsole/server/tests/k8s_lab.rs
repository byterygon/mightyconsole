//! The `k8s` tool against the test lab's k3s (Mightyconsole spec §8, TSK-82 batches 1 and 2):
//! the kubeconfig's contexts, connect, discovery, Table lists, a Secret kept out of `get` and
//! given by `reveal`, an object's events, the watch, a pod's logs and a terminal in it. Needs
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
    setup_on(start().await).await
}

async fn setup_on(t: TestServer) -> (TestServer, Tab, String) {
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

/// A `jsonl` stream's lines until it ends, and its summary.
async fn drain_lines(tab: &mut Tab, id: u32) -> (Vec<Value>, Value) {
    let mut out = Vec::new();
    loop {
        let frame = tab.frame(id).await;
        match frame.kind {
            Kind::Chunk => {
                out.extend(
                    frame
                        .payload
                        .split(|b| *b == b'\n')
                        .filter(|l| !l.is_empty())
                        .map(|l| serde_json::from_slice::<Value>(l).unwrap()),
                );
                tab.credit(id, 1).await;
            }
            Kind::StreamEnd => return (out, serde_json::from_slice(&frame.payload).unwrap()),
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    }
}

/// The name of the first pod of `lab` whose label `app` is `app`.
async fn pod_of(tab: &mut Tab, id: u32, conn: &str, app: &str) -> String {
    let pods = call(
        tab,
        id,
        "k8s.resources.list",
        json!({ "connId": conn, "gvr": gvr("", "v1", "pods"), "namespace": "lab",
                "labelSelector": format!("app={app}") }),
    )
    .await;
    pods["rows"][0]["name"]
        .as_str()
        .unwrap_or_else(|| panic!("no pod of {app}: {pods}"))
        .to_owned()
}

#[tokio::test]
async fn logs_with_tail_previous_and_follow() {
    let (_t, mut tab, conn) = setup().await;

    // The last two lines, each with its time split off.
    tab.call_for(
        3,
        "k8s.pods.logs",
        json!({ "connId": conn, "namespace": "lab", "pod": "db-0", "container": "db",
                "follow": false, "previous": false, "tailLines": 2, "streamId": "l1" }),
        60_000,
    )
    .await;
    let (lines, summary) = drain_lines(&mut tab, 3).await;
    assert_eq!(lines.len(), 2, "{lines:?}");
    assert_eq!(summary["lines"], json!(2));
    for line in &lines {
        assert_eq!(line["text"], json!("db: checkpoint complete"), "{line}");
        assert!(line["ts"].as_str().unwrap().ends_with('Z'), "{line}");
    }

    // db-0 never restarted: no previous container.
    tab.call_for(
        4,
        "k8s.pods.logs",
        json!({ "connId": conn, "namespace": "lab", "pod": "db-0", "container": "db",
                "follow": false, "previous": true, "streamId": "l2" }),
        60_000,
    )
    .await;
    let err = tab.error(4, ambidex::Code::NotFound).await;
    assert_eq!(
        err.details.as_ref().unwrap()["resource"],
        json!("previousContainer"),
        "{err:?}"
    );

    // The crash-looping pod's previous container, with what it wrote to stderr. A fresh lab
    // may not have restarted it yet.
    let mut id = 5;
    let previous = loop {
        tab.call_for(
            id,
            "k8s.pods.logs",
            json!({ "connId": conn, "namespace": "lab", "pod": "crashloop", "container": "crash",
                    "follow": false, "previous": true, "streamId": format!("l{id}") }),
            60_000,
        )
        .await;
        let frame = tab.frame(id).await;
        if frame.kind == Kind::Error && id < 30 {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            id += 1;
            continue;
        }
        assert_eq!(
            frame.kind,
            Kind::Chunk,
            "{}",
            String::from_utf8_lossy(&frame.payload)
        );
        break String::from_utf8_lossy(&frame.payload).into_owned();
    };
    assert!(previous.contains("fatal: config missing"), "{previous}");
    tab.cancel(id).await;

    // Following: the next line arrives (db writes one every 10 s), then Stop.
    tab.call_for(
        40,
        "k8s.pods.logs",
        json!({ "connId": conn, "namespace": "lab", "pod": "db-0", "container": "db",
                "follow": true, "previous": false, "tailLines": 1, "streamId": "l40" }),
        60_000,
    )
    .await;
    let mut seen = 0;
    while seen < 2 {
        let chunk = tab.chunk(40).await;
        seen += chunk
            .split(|b| *b == b'\n')
            .filter(|l| !l.is_empty())
            .count();
        tab.credit(40, 1).await;
    }
    tab.cancel(40).await;
    tab.error(40, ambidex::Code::Cancelled).await;
}

fn b64(text: &str) -> String {
    use base64::Engine as _;
    base64::engine::general_purpose::STANDARD.encode(text)
}

/// A terminal's output until it shows `needle`.
async fn output_until(tab: &mut Tab, id: u32, needle: &str) -> String {
    let mut text = String::new();
    while !text.contains(needle) {
        let chunk = tab.chunk(id).await;
        text.push_str(&String::from_utf8_lossy(&chunk[1..]));
        tab.credit(id, 1).await;
    }
    text
}

#[tokio::test]
async fn exec_gives_a_shell_that_resizes_and_reports_its_exit_code() {
    use audit_jsonl::read_records;
    use mightyconsole_server::StartOptions;
    use mightyconsole_server::audit::log_path;
    use security_types::Outcome;

    let (t, mut tab, conn) =
        setup_on(start_with_durable_audit(StartOptions::default()).await).await;
    let path = log_path(t._dir.path());
    let pod = pod_of(&mut tab, 3, &conn, "web").await;

    // The default command: busybox has no bash, so sh.
    tab.call_for(
        4,
        "k8s.pods.exec",
        json!({ "connId": conn, "namespace": "lab", "pod": pod, "container": "web",
                "cols": 100, "rows": 30, "terminalId": "k8s-term" }),
        60_000,
    )
    .await;
    // The prompt first: input before the terminal opens finds no terminal.
    output_until(&mut tab, 4, "#").await;

    tab.call(
        5,
        "term.write",
        json!({ "terminalId": "k8s-term", "data": b64("echo hi-$((1+2))\r") }),
    )
    .await;
    tab.result(5).await;
    output_until(&mut tab, 4, "hi-3").await;
    tab.call(
        6,
        "term.resize",
        json!({ "terminalId": "k8s-term", "cols": 120, "rows": 40 }),
    )
    .await;
    tab.result(6).await;
    tab.call(
        7,
        "term.write",
        json!({ "terminalId": "k8s-term", "data": b64("stty size\r") }),
    )
    .await;
    tab.result(7).await;
    output_until(&mut tab, 4, "40 120").await;
    tab.call(
        8,
        "term.write",
        json!({ "terminalId": "k8s-term", "data": b64("exit 3\r") }),
    )
    .await;
    tab.result(8).await;
    let summary = loop {
        let frame = tab.frame(4).await;
        match frame.kind {
            Kind::Chunk => tab.credit(4, 1).await,
            Kind::StreamEnd => break serde_json::from_slice::<Value>(&frame.payload).unwrap(),
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    };
    assert_eq!(summary["exitCode"], json!(3), "{summary}");

    // A container the pod does not have: the cluster's refusal.
    tab.call_for(
        9,
        "k8s.pods.exec",
        json!({ "connId": conn, "namespace": "lab", "pod": pod, "container": "nope",
                "cols": 80, "rows": 24, "terminalId": "k8s-term-2" }),
        60_000,
    )
    .await;
    let frame = tab.frame(9).await;
    assert_eq!(
        frame.kind,
        Kind::Error,
        "{}",
        String::from_utf8_lossy(&frame.payload)
    );
    tab.disconnect().await;
    t.server.shutdown().await.unwrap();

    // Open question 80: the start and the end name the pod, the container and the command;
    // nothing typed is kept.
    let records = read_records(&path).unwrap();
    let entries: Vec<_> = records.iter().map(|r| &r.entry).collect();
    let detail = |e: &security_types::AuditEntry| serde_json::to_value(&e.detail).unwrap();
    let starts: Vec<_> = entries
        .iter()
        .filter(|e| e.action.name == "terminal.start")
        .collect();
    assert_eq!(starts.len(), 1, "only the exec that opened: {starts:?}");
    let start = starts[0];
    let want = json!({ "tool": "k8s", "procedure": "k8s.pods.exec", "namespace": "lab",
                       "pod": pod, "container": "web", "command": "bash or sh (the default)" });
    assert_eq!(detail(start), want);
    assert!(
        start
            .target
            .as_ref()
            .is_some_and(|t| t.id.ends_with("/ctx:default/ns:lab")),
        "{:?}",
        start.target
    );
    let admitted = entries
        .iter()
        .find(|e| e.action.name == "k8s.pods.exec" && e.outcome == Outcome::Started)
        .expect("the exec's admission entry");
    assert_eq!(start.input_digest, admitted.input_digest);
    let ended = entries
        .iter()
        .find(|e| {
            e.action.name == "k8s.pods.exec"
                && e.outcome == Outcome::Success
                && e.input_digest == start.input_digest
        })
        .expect("the exec's completion entry");
    let end = detail(ended);
    for key in ["namespace", "pod", "container", "command"] {
        assert_eq!(end[key], want[key], "{end}");
    }
    let refused = entries
        .iter()
        .find(|e| e.action.name == "k8s.pods.exec" && matches!(e.outcome, Outcome::Error { .. }))
        .expect("the refused exec's completion entry");
    assert_eq!(detail(refused)["container"], json!("nope"));
    let log = std::fs::read_to_string(&path).unwrap_or_default();
    for typed in ["hi-$((1+2))", "stty size", "exit 3"] {
        assert!(!log.contains(typed), "{typed} is not in the audit log");
    }
}
