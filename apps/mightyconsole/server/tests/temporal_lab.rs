//! The `temporal` tool over the wire against the test lab, for what goes through the server's
//! profile store (TSK-139, DOC-25 §3.4.7): a stored profile connects, and its codec server's
//! Authorization (a secret) is opened on the server. The tool's other lab tests call it in-crate
//! (`src/tools/temporal/lab_*_tests.rs`). Needs
//! `pnpm --filter @byterygon/mightyconsole lab up temporal`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration temporal_lab::`.
#![cfg(feature = "lab-tests")]

use std::path::PathBuf;

use crate::support::*;
use serde_json::{Value, json};

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

fn generated() -> PathBuf {
    std::env::var_os("MIGHTYCONSOLE_LAB_GENERATED")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../lab/.generated"))
}

/// The lab's codec server: `endpoint`, `authorization`.
fn codec() -> Value {
    let text = std::fs::read_to_string(generated().join("credentials.json"))
        .expect("lab/.generated/credentials.json: run `lab up temporal` first");
    serde_json::from_str::<Value>(&text).unwrap()["temporal"]["codec"].clone()
}

#[tokio::test]
async fn a_stored_temporal_profile_connects_and_its_codec_authorization_stays_on_the_server() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    let c = codec();
    let fields = json!({
        "address": "127.0.0.1:7233",
        "namespace": "lab",
        "codec": { "enabled": true, "endpoint": c["endpoint"] },
    });
    let id = tab
        .store_profile(
            "temporal",
            "lab",
            fields.clone(),
            json!({ "codecAuthorization": c["authorization"] }),
        )
        .await;
    tab.call(2, "temporal.connect", json!({ "profileId": id }))
        .await;
    let out = tab.result(2).await;
    assert!(out["serverVersion"].is_string(), "{out}");
    let conn = out["connId"].as_str().unwrap().to_owned();
    tab.call(3, "temporal.namespaces.list", json!({ "connId": conn }))
        .await;
    tab.result(3).await;

    // Test codec from the form: nothing typed, the stored Authorization decodes the samples.
    tab.call(
        4,
        "temporal.testCodec",
        json!({ "draft": { "fields": fields, "secrets": {} }, "basedOn": id }),
    )
    .await;
    let report = tab.result(4).await;
    assert!(report["sampled"].as_u64().unwrap() >= 1, "{report}");
    assert!(
        !report
            .to_string()
            .contains(c["authorization"].as_str().unwrap()),
        "the Authorization in an answer"
    );
    // Test connection of the draft.
    tab.call(
        6,
        "temporal.test",
        json!({ "draft": { "fields": fields, "secrets": {} }, "basedOn": id }),
    )
    .await;
    tab.result(6).await;
}

fn s3() -> Value {
    let text = std::fs::read_to_string(generated().join("credentials.json")).expect("credentials");
    serde_json::from_str::<Value>(&text).unwrap()["temporal"]["externalStorage"].clone()
}

/// The codec endpoint's status for a decode of nothing, with `authorization` when given.
async fn decode_status(t: &TestServer, id: &str, authorization: Option<&str>) -> u16 {
    let mut headers = vec![("X-Namespace", "lab"), ("Content-Type", "application/json")];
    if let Some(a) = authorization {
        headers.push(("Authorization", a));
    }
    t.request_with_body(
        "POST",
        &format!("{}/codec/{id}/decode", t.prefix),
        HOST,
        &headers,
        r#"{"payloads":[]}"#,
    )
    .await
    .status
}

/// Waits until the endpoint answers `want` (the server compares the stored profiles every 2 s).
async fn until_status(t: &TestServer, id: &str, authorization: Option<&str>, want: u16) {
    let mut last = 0;
    for _ in 0..60 {
        last = decode_status(t, id, authorization).await;
        if last == want {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(500)).await;
    }
    panic!("the codec endpoint answered {last}, not {want}");
}

#[tokio::test]
async fn a_shared_profile_is_served_by_the_server_with_nobody_connected() {
    let t = start().await;
    let browser = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&browser).await;
    let s3 = s3();
    let fields = |enabled: bool, anonymous: bool| {
        json!({
            "address": "127.0.0.1:7233", "namespace": "lab",
            "externalStorage": { "enabled": true, "bucket": s3["bucket"], "endpoint": s3["endpoint"],
                                 "region": s3["region"], "pathStyle": true },
            "codecServer": { "enabled": enabled, "allowAnonymous": anonymous },
        })
    };
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "temporal", "name": "Team codec", "owner": { "kind": "shared" },
                "fields": fields(true, false),
                "secrets": { "s3AccessKeyId": s3["accessKeyId"], "s3SecretAccessKey": s3["secretAccessKey"] } }),
    )
    .await;
    let made = a.result(1).await;
    let id = made["id"].as_str().unwrap().to_owned();
    // Served with nobody connected: a caller with a token, and none refused.
    until_status(&t, &id, Some("Bearer lab-caller"), 200).await;
    assert_eq!(decode_status(&t, &id, None).await, 401);
    // A change is followed: the new settings serve a caller without a token.
    a.call(
        2,
        "profiles.update",
        json!({ "id": id, "etag": made["etag"], "fields": fields(true, true) }),
    )
    .await;
    let changed = a.result(2).await;
    until_status(&t, &id, None, 200).await;
    // The switch off ends it.
    a.call(
        3,
        "profiles.update",
        json!({ "id": id, "etag": changed["profile"]["etag"], "fields": fields(false, true) }),
    )
    .await;
    let off = a.result(3).await;
    until_status(&t, &id, Some("Bearer lab-caller"), 503).await;
    // On again, then deleted.
    a.call(
        4,
        "profiles.update",
        json!({ "id": id, "etag": off["profile"]["etag"], "fields": fields(true, false) }),
    )
    .await;
    a.result(4).await;
    until_status(&t, &id, Some("Bearer lab-caller"), 200).await;
    a.confirmed(
        5,
        "profiles.delete",
        json!({ "id": id, "name": "Team codec" }),
    )
    .await;
    a.result(5).await;
    until_status(&t, &id, Some("Bearer lab-caller"), 503).await;
}
