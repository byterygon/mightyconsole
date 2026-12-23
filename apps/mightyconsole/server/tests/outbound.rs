//! What a profile may make the server reach (TSK-141; DOC-25 §3.7, Open question 27), per tool
//! over the wire: by default the cloud metadata address is refused by every tool's connection
//! (NATS, its Schema Registry, Temporal's frontend, codec endpoint and external storage, Docker
//! over SSH, LangGraph), and with `[outbound] allow` narrowed an address outside it is refused
//! too. The refusal comes from the policy, before anything is sent.
//!
//! One test in this file: the policy is the process's.

mod support;

use mightyconsole_server::StartOptions;
use mightyconsole_server::core::outbound::{Policy, Rule};
use serde_json::{Value, json};
use support::*;

/// A draft of each tool's profile reaching `host` (an address, a name).
fn drafts(host: &str) -> Vec<(&'static str, &'static str, Value, Value)> {
    vec![
        (
            "nats.test",
            "nats",
            json!({ "servers": [format!("nats://{host}:4222")] }),
            json!({}),
        ),
        (
            "messaging.registry.test",
            "nats",
            json!({ "servers": [format!("nats://{host}:4222")],
                    "schemaRegistry": { "url": format!("http://{host}:8081") } }),
            json!({}),
        ),
        (
            "temporal.test",
            "temporal",
            json!({ "address": format!("{host}:7233"), "namespace": "default" }),
            json!({}),
        ),
        (
            "temporal.testCodec",
            "temporal",
            json!({ "address": format!("{host}:7233"), "namespace": "default",
                    "codec": { "enabled": true, "endpoint": format!("http://{host}:8888") } }),
            json!({}),
        ),
        // Docker over SSH logs into a saved SSH host (TSK-144): the host form's Test.
        (
            "sshHosts.test",
            "docker",
            json!({ "host": host, "port": 22, "username": "u", "auth": "password" }),
            json!({ "password": "p" }),
        ),
        (
            "langgraph.test",
            "langgraph",
            json!({ "url": format!("http://{host}:2024") }),
            json!({}),
        ),
        (
            "db.test",
            "db",
            json!({ "engine": "postgresql", "host": host, "port": 5432, "database": "d", "user": "u" }),
            json!({ "password": "p" }),
        ),
        (
            "db.test",
            "db",
            json!({ "kind": "map", "address": "style", "url": format!("http://{host}/style.json") }),
            json!({}),
        ),
        (
            "rabbitmq.test",
            "rabbitmq",
            json!({ "managementUrl": format!("http://{host}:15672"), "username": "u" }),
            json!({ "password": "p" }),
        ),
    ]
}

/// Every tool's Test connection to `host`: the answers, by procedure.
async fn tests_to(t: &TestServer, host: &str) -> Vec<(String, Value)> {
    let browser = t.browser_as("human:account:reach", &[]).await;
    let mut tab = t.tab(&browser).await;
    let mut out = Vec::new();
    for (n, (procedure, tool, fields, secrets)) in drafts(host).into_iter().enumerate() {
        let id = n as u32 + 1;
        let input = if procedure == "messaging.registry.test" {
            json!({ "tool": tool, "draft": { "name": "r", "fields": fields, "secrets": secrets } })
        } else if procedure == "sshHosts.test" {
            json!({ "fields": fields, "secrets": secrets })
        } else {
            json!({ "draft": { "name": "r", "fields": fields, "secrets": secrets } })
        };
        tab.call(id, procedure, input).await;
        let frame = tab.frame(id).await;
        let mut answer: Value = serde_json::from_slice(&frame.payload).unwrap_or(Value::Null);
        // RabbitMQ's Test answers a line per protocol, each with its own error (DOC-36 §5.1).
        if procedure == "rabbitmq.test" {
            answer = answer["httpApi"]["error"].take();
        }
        out.push((procedure.to_owned(), answer));
    }
    // A stored Docker profile connects through its SSH host, through the policy too.
    let host = tab
        .store_ssh_host(
            &format!("h {host}"),
            json!({ "host": host, "port": 22, "username": "u", "auth": "password" }),
            json!({ "password": "p" }),
        )
        .await;
    let profile = tab.store_socket_on_host(&format!("d {host}"), &host).await;
    tab.call_raw(100, "docker.connect", json!({ "profileId": profile }))
        .await;
    let frame = tab.frame(100).await;
    out.push((
        "docker.connect".to_owned(),
        serde_json::from_slice(&frame.payload).unwrap_or(Value::Null),
    ));
    tab.disconnect().await;
    out
}

/// `db.test` of a database at `host` behind a proxy on this machine: the answer, and whether the
/// proxy was asked for anything (DOC-33: a refused line is refused before any byte is sent).
async fn database_behind_a_proxy(t: &TestServer, host: &str) -> (Value, bool) {
    let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let browser = t.browser_as("human:account:reach", &[]).await;
    let mut tab = t.tab(&browser).await;
    tab.call(
        1,
        "proxies.create",
        json!({ "name": format!("db proxy to {host}"), "owner": { "kind": "personal" },
                "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": proxy.local_addr().unwrap().port(), "tls": false },
                "line": { "from": { "kind": "server" }, "method": "tcp" } }),
    )
    .await;
    let id = tab.result(1).await["id"].clone();
    tab.call(
        2,
        "db.test",
        json!({ "draft": { "name": "d", "secrets": { "password": "p" },
                "fields": { "engine": "postgresql", "host": host, "database": "d", "user": "u" },
                "line": { "from": { "kind": "proxy", "id": id }, "method": "connect" } } }),
    )
    .await;
    let frame = tab.frame(2).await;
    let asked = tokio::time::timeout(std::time::Duration::from_millis(50), proxy.accept()).await;
    tab.disconnect().await;
    let answer = serde_json::from_slice(&frame.payload).unwrap_or(Value::Null);
    (answer, asked.is_ok())
}

/// `messaging.registry.test` of a registry at `host` behind a proxy on this machine: the answer,
/// and whether the proxy was asked for anything (TSK-298, DOC-23 (am), (bq)).
async fn registry_behind_a_proxy(t: &TestServer, host: &str) -> (Value, bool) {
    let proxy = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let browser = t.browser_as("human:account:reach", &[]).await;
    let mut tab = t.tab(&browser).await;
    tab.call(
        1,
        "proxies.create",
        json!({ "name": format!("proxy to {host}"), "owner": { "kind": "personal" },
                "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": proxy.local_addr().unwrap().port(), "tls": false },
                "line": { "from": { "kind": "server" }, "method": "tcp" } }),
    )
    .await;
    let id = tab.result(1).await["id"].clone();
    tab.call(
        2,
        "messaging.registry.test",
        json!({ "tool": "kafka", "draft": { "name": "r", "secrets": {},
                "fields": { "schemaRegistry": { "url": format!("http://{host}:8081") } },
                "line": { "from": { "kind": "proxy", "id": id }, "method": "connect" } } }),
    )
    .await;
    let frame = tab.frame(2).await;
    let asked = tokio::time::timeout(std::time::Duration::from_millis(50), proxy.accept()).await;
    tab.disconnect().await;
    let answer = serde_json::from_slice(&frame.payload).unwrap_or(Value::Null);
    (answer, asked.is_ok())
}

#[tokio::test]
async fn every_tool_connects_through_the_outbound_policy() {
    // By default: the metadata address is refused by every tool, from the policy.
    let t = start_with(None, StartOptions::default()).await;
    for (procedure, answer) in tests_to(&t, "169.254.169.254").await {
        let message = answer["message"].as_str().unwrap_or_default();
        assert!(
            message.contains("cloud metadata"),
            "{procedure} reached 169.254.169.254: {answer}"
        );
    }
    // Nor behind a proxy, which is not even asked.
    let (answer, asked) = registry_behind_a_proxy(&t, "169.254.169.254").await;
    assert!(
        answer["message"]
            .as_str()
            .unwrap_or_default()
            .contains("cloud metadata")
            && !asked,
        "{answer}"
    );
    t.server.shutdown().await.unwrap();

    // Narrowed to 10.0.0.0/8: loopback, reached by default, is refused now.
    let t = start_configured(None, StartOptions::default(), |config| {
        config.outbound = Policy::new(vec![Rule::parse("10.0.0.0/8").unwrap()], vec![]);
    })
    .await;
    for (procedure, answer) in tests_to(&t, "127.0.0.1").await {
        let message = answer["message"].as_str().unwrap_or_default();
        assert!(
            message.contains("[outbound] allow"),
            "{procedure} reached 127.0.0.1 outside the allow rules: {answer}"
        );
    }
    t.server.shutdown().await.unwrap();

    // And denied by name.
    let t = start_configured(None, StartOptions::default(), |config| {
        let deny = ["localhost", "*.corp.example"].map(|r| Rule::parse(r).unwrap());
        config.outbound = Policy::new(vec![], deny.to_vec());
    })
    .await;
    // Behind a path a registry is checked by its name, which this server cannot resolve.
    let (answer, asked) = registry_behind_a_proxy(&t, "registry.corp.example").await;
    let details = &answer["details"];
    assert_eq!(details["kind"], "Forbidden", "{answer}");
    assert_eq!(details["hop"]["kind"], "target", "{answer}");
    assert!(
        answer["message"]
            .as_str()
            .unwrap_or_default()
            .contains("[outbound] deny")
            && !asked,
        "{answer}"
    );
    let (answer, asked) = database_behind_a_proxy(&t, "db.corp.example").await;
    let details = &answer["details"];
    assert_eq!(details["kind"], "Forbidden", "{answer}");
    assert_eq!(details["hop"]["kind"], "target", "{answer}");
    assert_eq!(details["hop"]["label"], "db.corp.example", "{answer}");
    assert!(!asked, "the proxy was asked: {answer}");
    for (procedure, answer) in tests_to(&t, "localhost").await {
        let message = answer["message"].as_str().unwrap_or_default();
        assert!(
            message.contains("[outbound] deny"),
            "{procedure} reached a denied host: {answer}"
        );
    }
    t.server.shutdown().await.unwrap();
}
