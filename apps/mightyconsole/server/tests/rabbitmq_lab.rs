//! The RabbitMQ tool against the test lab (DOC-36, TSK-347): RabbitMQ 4.4 and 4.2, each tag, HTTPS,
//! a path prefix. Needs `pnpm --filter @byterygon/mightyconsole lab up rabbitmq`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration rabbitmq_lab::`.
#![cfg(feature = "lab-tests")]

use std::path::PathBuf;

use crate::support::*;
use ambidex::Code;
use mightyconsole_server::core::ToolErrorKind;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::rabbitmq::client::HttpApi;
use serde_json::{Value, json};

fn generated() -> PathBuf {
    std::env::var_os("MIGHTYCONSOLE_LAB_GENERATED")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../lab/.generated"))
}

fn file(path: &str) -> String {
    std::fs::read_to_string(generated().join(path))
        .unwrap_or_else(|e| panic!("lab/.generated/{path} ({e}): run `lab up rabbitmq` first"))
}

fn creds() -> Value {
    serde_json::from_str::<Value>(&file("credentials.json")).unwrap()["rabbitmq"].clone()
}

/// The two nodes: their version and the HTTP API's address (4.2's is under a path prefix).
fn nodes(c: &Value) -> [(&'static str, Value); 2] {
    [
        ("4.4.", c["managementUrl"].clone()),
        ("4.2.", c["v42"]["managementUrl"].clone()),
    ]
}

fn profile(c: &Value, url: &Value, tag: &str) -> Value {
    let user = &c["users"][tag];
    json!({ "name": tag, "managementUrl": url, "username": user["user"], "password": user["password"],
            "vhost": c["vhost"], "amqp": { "addresses": [c["amqp"]], "tls": false } })
}

/// Connects and answers the reply or the error, checked to hold no password of the lab.
async fn connect(tab: &mut Tab, id: u32, profile: Value) -> Value {
    let password = profile["password"].as_str().unwrap().to_owned();
    tab.call(id, "rabbitmq.connect", json!({ "profile": profile }))
        .await;
    let payload = tab.frame(id).await.payload;
    let text = String::from_utf8_lossy(&payload).into_owned();
    assert!(!text.contains(&password), "the answer holds the password");
    serde_json::from_str(&text).unwrap()
}

#[tokio::test]
async fn each_tag_connects_to_both_versions_and_a_user_without_one_does_not() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let c = creds();
    let mut id = 0;
    for (version, url) in nodes(&c) {
        for tag in ["administrator", "monitoring", "policymaker", "management"] {
            id += 1;
            let connected = connect(&mut tab, id, profile(&c, &url, tag)).await;
            let s = &connected["server"];
            assert!(
                s["version"]
                    .as_str()
                    .is_some_and(|v| v.starts_with(version)),
                "{tag} on {url}: {connected}"
            );
            assert_eq!(s["versionTested"], true);
            assert_eq!(s["tags"], json!([tag]));
            assert_eq!(s["user"], c["users"][tag]["user"]);
            assert_eq!(s["vhost"], "/");
            assert_eq!(s["plugins"], json!(["federation", "shovel"]));
            assert_eq!(s["statistics"], true);
            assert_eq!(connected["amqp"], json!({ "state": "notChecked" }));
        }
        id += 1;
        let refused = connect(&mut tab, id, profile(&c, &url, "none")).await;
        assert_eq!(refused["details"]["kind"], "Forbidden", "{refused}");
        let message = refused["message"].as_str().unwrap();
        assert!(message.contains("tag"), "{message}");

        id += 1;
        let mut wrong = profile(&c, &url, "administrator");
        wrong["password"] = json!("not-the-password");
        let refused = connect(&mut tab, id, wrong).await;
        assert_eq!(refused["details"]["kind"], "Auth", "{refused}");
    }
    // Without its path prefix the 4.2 node's API is not there.
    let url = c["v42"]["managementUrl"].as_str().unwrap();
    let bare = json!(url.trim_end_matches("/broker"));
    let refused = connect(&mut tab, id + 1, profile(&c, &bare, "administrator")).await;
    assert_eq!(refused["details"]["kind"], "NotFound", "{refused}");
}

#[tokio::test]
async fn https_is_checked_against_the_profile_s_ca() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let c = creds();
    let url = &c["managementTlsUrl"];
    let with = |tls: Value| {
        let mut p = profile(&c, url, "monitoring");
        p["tls"] = tls;
        p
    };
    let ca = file(c["caFile"].as_str().unwrap());
    let connected = connect(&mut tab, 1, with(json!({ "caPem": ca }))).await;
    assert_eq!(connected["server"]["tags"], json!(["monitoring"]));
    // The CA of the lab's NATS and Kafka, the system's trust store, and a name the certificate
    // does not carry.
    for (id, tls) in [
        (2, json!({ "caPem": file("tls/ca.pem") })),
        (3, json!({})),
        (4, json!({ "caPem": ca, "serverName": "elsewhere.test" })),
    ] {
        let refused = connect(&mut tab, id, with(tls)).await;
        assert_eq!(refused["details"]["kind"], "Tls", "{refused}");
    }
}

#[tokio::test]
async fn test_connection_answers_both_lines_and_keeps_nothing() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let c = creds();
    let user = &c["users"]["management"];
    let draft = |password: &Value| {
        json!({ "draft": { "name": "t", "secrets": { "password": password },
            "fields": { "managementUrl": c["managementUrl"], "username": user["user"],
                        "amqp": { "addresses": [c["amqp"]], "tls": false } } } })
    };
    tab.call(1, "rabbitmq.test", draft(&user["password"])).await;
    let tested = tab.result(1).await;
    assert_eq!(tested["httpApi"], json!({ "state": "ok" }));
    assert_eq!(tested["amqp"], json!({ "state": "notChecked" }));
    tab.call(2, "rabbitmq.test", draft(&json!("not-the-password")))
        .await;
    let tested = tab.result(2).await;
    assert_eq!(tested["httpApi"]["error"]["kind"], "Auth");
    tab.call(3, "rabbitmq.test", draft(&Value::String(String::new())))
        .await;
    tab.error(3, Code::InvalidArgument).await;
}

/// The seeded queues by name in the virtual host `/`, which travels as `%2F`.
#[tokio::test]
async fn names_are_found_in_the_default_virtual_host() {
    let c = creds();
    for (_, url) in nodes(&c) {
        let connect = serde_json::from_value(profile(&c, &url, "monitoring")).unwrap();
        let api = HttpApi::new(&connect, Via::Direct).unwrap();
        for (queue, kind) in [
            ("billing.jobs", "classic"),
            ("orders.new", "quorum"),
            ("orders.audit", "stream"),
        ] {
            let found = api.get(&["queues", "/", queue], "queue").await.unwrap();
            assert_eq!(found["type"], kind, "{queue}");
        }
        let missing = api.get(&["queues", "/", "nope"], "queue").await;
        assert_eq!(missing.unwrap_err().kind, ToolErrorKind::NotFound);
    }
}
