//! The `nats` tool against the test lab's NATS servers (Mightyconsole spec §6, §14, §18;
//! TSK-85): the main server (password and nkey users, no-auth default user, TLS from the lab CA,
//! JetStream), a token server and an operator-mode server for `.creds` files. Needs
//! `pnpm --filter @byterygon/mightyconsole lab up nats`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration nats_lab::`.
//! Credentials come from `apps/mightyconsole/lab/.generated` (or `$MIGHTYCONSOLE_LAB_GENERATED`).
#![cfg(feature = "lab-tests")]

use std::path::PathBuf;

use crate::support::*;
use ambidex::{Code, Kind};
use arrow_array::{Array, RecordBatch, StringArray};
use serde_json::{Value, json};

const ORDER_PROTO: &str =
    include_str!("../../../../crates/message-codecs/tests/fixtures/order.proto");
const MONEY_PROTO: &str =
    include_str!("../../../../crates/message-codecs/tests/fixtures/money.proto");

fn generated() -> PathBuf {
    std::env::var_os("MIGHTYCONSOLE_LAB_GENERATED")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../lab/.generated"))
}

pub(crate) fn creds() -> Value {
    let text = std::fs::read_to_string(generated().join("credentials.json"))
        .expect("lab/.generated/credentials.json: run `lab up nats` first");
    serde_json::from_str::<Value>(&text).unwrap()["nats"].clone()
}

fn file(name: &str) -> String {
    std::fs::read_to_string(generated().join(name)).unwrap()
}

pub(crate) fn s(v: &Value) -> &str {
    v.as_str().unwrap()
}

pub(crate) async fn setup() -> (TestServer, Tab) {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    (t, tab)
}

/// The password profile with the Protobuf schema mapped to `lab.proto.>`.
pub(crate) fn lab_profile() -> Value {
    let c = creds();
    json!({
        "name": "lab",
        "servers": [c["url"]],
        "auth": "userPassword",
        "user": c["user"],
        "password": c["password"],
        "schemas": [{ "id": "orders", "name": "orders", "type": "protobuf", "files": [
            { "path": "lab/orders/order.proto", "text": ORDER_PROTO },
            { "path": "lab/common/money.proto", "text": MONEY_PROTO }
        ] }],
        "mappings": [{ "id": "m1", "target": { "kind": "subject", "pattern": "lab.proto.>" }, "part": "value", "schemaId": "orders", "messageType": "lab.orders.Order" }]
    })
}

pub(crate) async fn connect(tab: &mut Tab, id: u32, profile: Value) -> Value {
    tab.call(id, "nats.connect", json!({ "profile": profile }))
        .await;
    tab.result(id).await
}

pub(crate) async fn call(tab: &mut Tab, id: u32, procedure: &str, input: Value) -> Value {
    tab.call_answered(id, procedure, input).await;
    tab.result(id).await
}

pub(crate) fn decode(ipc: &[u8]) -> Vec<RecordBatch> {
    let reader =
        arrow_ipc::reader::StreamReader::try_new(std::io::Cursor::new(ipc.to_vec()), None).unwrap();
    reader.map(Result::unwrap).collect()
}

pub(crate) fn column(batches: &[RecordBatch], name: &str) -> Vec<Option<String>> {
    batches
        .iter()
        .flat_map(|b| {
            let a: &StringArray = b
                .column_by_name(name)
                .unwrap()
                .as_any()
                .downcast_ref()
                .unwrap();
            (0..a.len())
                .map(|i| (!a.is_null(i)).then(|| a.value(i).to_owned()))
                .collect::<Vec<_>>()
        })
        .collect()
}

#[tokio::test]
async fn every_authentication_connects_and_wrong_credentials_are_auth() {
    let (_t, mut tab) = setup().await;
    let c = creds();
    let mut id = 10;
    let mut next = || {
        id += 1;
        id
    };
    // No credentials: the main server's no_auth_user.
    let out = connect(
        &mut tab,
        next(),
        json!({ "name": "anon", "servers": [c["url"]] }),
    )
    .await;
    assert_eq!(out["server"]["serverName"], "lab");
    assert!(out["server"]["jetstream"].as_bool().unwrap());
    // User and password.
    connect(&mut tab, next(), lab_profile()).await;
    // Token, on its own server.
    let out = connect(
        &mut tab,
        next(),
        json!({ "name": "token", "servers": [c["tokenUrl"]], "auth": "token", "token": c["token"] }),
    )
    .await;
    assert_eq!(out["server"]["serverName"], "lab-token");
    // An nkey over TLS with the lab CA pinned.
    let nkey = file(s(&c["nkeySeedFile"]));
    let ca = file(s(&c["caFile"]));
    let out = connect(
        &mut tab,
        next(),
        json!({
            "name": "nkey",
            "servers": ["tls://127.0.0.1:4222"],
            "auth": "nkey",
            "nkeySeed": nkey.trim(),
            "tls": { "enabled": true, "caPem": ca }
        }),
    )
    .await;
    let conn = s(&out["connId"]).to_owned();
    let info = call(
        &mut tab,
        next(),
        "nats.server.info",
        json!({ "connId": conn }),
    )
    .await;
    assert_eq!(info["connection"]["tls"], true);
    assert_eq!(info["connection"]["auth"], "nkey");
    // A .creds file, on the operator-mode server.
    let out = connect(
        &mut tab,
        next(),
        json!({ "name": "creds", "servers": [c["credsUrl"]], "auth": "creds", "creds": file(s(&c["credsFile"])) }),
    )
    .await;
    assert_eq!(out["server"]["serverName"], "lab-jwt");

    // Wrong credentials are Auth (Unauthenticated), whatever the kind.
    for profile in [
        json!({ "name": "bad", "servers": [c["url"]], "auth": "userPassword", "user": "lab", "password": "wrong" }),
        json!({ "name": "bad", "servers": [c["tokenUrl"]], "auth": "token", "token": "wrong" }),
        json!({ "name": "bad", "servers": [c["tokenUrl"]] }),
    ] {
        let call_id = next();
        tab.call(call_id, "nats.connect", json!({ "profile": profile }))
            .await;
        let err = tab.error(call_id, Code::Unauthenticated).await;
        assert_eq!(err.details.unwrap()["kind"], "Auth");
    }
    // TLS against the system store does not trust the lab CA: Tls.
    let call_id = next();
    tab.call(
        call_id,
        "nats.connect",
        json!({ "profile": { "name": "tls", "servers": ["tls://127.0.0.1:4222"] } }),
    )
    .await;
    let err = tab.error(call_id, Code::Unavailable).await;
    assert_eq!(err.details.unwrap()["kind"], "Tls", "{}", err.message);
    // Nothing listens: Connect.
    let call_id = next();
    tab.call(
        call_id,
        "nats.connect",
        json!({ "profile": { "name": "none", "servers": ["nats://127.0.0.1:1"] } }),
    )
    .await;
    let err = tab.error(call_id, Code::Unavailable).await;
    assert_eq!(err.details.unwrap()["kind"], "Connect", "{}", err.message);
}

#[tokio::test]
async fn server_info_and_the_jetstream_account() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let info = call(&mut tab, 3, "nats.server.info", json!({ "connId": conn })).await;
    assert_eq!(info["server"]["serverName"], "lab");
    assert!(info["rttMs"].as_f64().unwrap() >= 0.0);
    assert_eq!(info["connection"]["name"], "mightyconsole");
    assert_eq!(info["connection"]["state"], "connected");
    let js = &info["jetstream"];
    assert!(js["streams"].as_u64().unwrap() >= 1, "{info}");
    assert!(js["storage"].as_u64().unwrap() > 0);
    // The lab runs NATS 2.14 (DOC-21 OQ 162): JetStream API level 4.
    assert_eq!(js["apiLevel"], 4, "{info}");
    // The token server runs without JetStream and says so.
    let c = creds();
    let out = connect(
        &mut tab,
        4,
        json!({ "name": "token", "servers": [c["tokenUrl"]], "auth": "token", "token": c["token"] }),
    )
    .await;
    let info = call(
        &mut tab,
        5,
        "nats.server.info",
        json!({ "connId": out["connId"] }),
    )
    .await;
    assert!(info["jetstream"].is_null());
    assert_eq!(
        info["jetstreamError"],
        "JetStream is not enabled on this server"
    );
}

#[tokio::test]
async fn subscribe_with_wildcards_and_a_queue_group_publish_and_request() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    tab.call(
        3,
        "nats.core.subscribe",
        json!({
            "connId": conn,
            "streamId": "s-1",
            "subjects": ["lab.test.*.created", "lab.proto.>"],
            "queueGroup": "mc-test",
            "limit": 3
        }),
    )
    .await;
    // The schema comes first: the subscriptions exist from then on.
    let mut ipc = tab.chunk(3).await;
    tab.credit(3, 1).await;

    let published = call(
        &mut tab,
        4,
        "nats.core.publish",
        json!({
            "connId": conn,
            "subject": "lab.test.eu.created",
            "replyTo": "lab.reply.here",
            "headers": [{ "key": "Lab-Seq", "value": "1" }, { "key": "Lab-Seq", "value": "2" }],
            "payload": { "codec": "json", "text": "{\"id\": 1}" }
        }),
    )
    .await;
    assert_eq!(published["bytes"], 9); // JSON goes as typed, validated
    // Not matched by the patterns: never shows.
    call(
        &mut tab,
        5,
        "nats.core.publish",
        json!({ "connId": conn, "subject": "lab.test.eu.x.created", "payload": { "codec": "utf8", "text": "no" } }),
    )
    .await;
    call(
        &mut tab,
        6,
        "nats.core.publish",
        json!({
            "connId": conn,
            "subject": "lab.proto.eu",
            "payload": {
                "codec": "protobuf",
                "text": "{\"id\": \"ord-1\", \"customer\": \"c\", \"status\": \"PAID\"}",
                "schema": { "local": "orders" },
                "messageType": "lab.orders.Order"
            }
        }),
    )
    .await;
    call(
        &mut tab,
        7,
        "nats.core.publish",
        json!({ "connId": conn, "subject": "lab.test.us.created", "payload": { "codec": "utf8", "text": "plain" } }),
    )
    .await;
    let summary = loop {
        let frame = tab.frame(3).await;
        match frame.kind {
            Kind::Chunk => {
                ipc.extend_from_slice(&frame.payload);
                tab.credit(3, 1).await;
            }
            Kind::StreamEnd => break serde_json::from_slice::<Value>(&frame.payload).unwrap(),
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    };
    assert_eq!(summary["endReason"], "limit");
    assert_eq!(summary["matched"], 3);
    let batches = decode(&ipc);
    assert_eq!(
        column(&batches, "subject"),
        [
            Some("lab.test.eu.created".into()),
            Some("lab.proto.eu".into()),
            Some("lab.test.us.created".into())
        ]
    );
    assert_eq!(
        column(&batches, "replyTo")[0].as_deref(),
        Some("lab.reply.here")
    );
    assert_eq!(
        column(&batches, "headers")[0].as_deref(),
        Some(r#"[["Lab-Seq","1","text"],["Lab-Seq","2","text"]]"#)
    );
    assert_eq!(
        column(&batches, "timestampKind")[0].as_deref(),
        Some("received")
    );
    // The local Protobuf schema mapped to lab.proto.> decodes the second one.
    let codecs = column(&batches, "payloadCodec");
    assert_eq!(codecs[0].as_deref(), Some("json"));
    assert_eq!(codecs[1].as_deref(), Some("protobuf"));
    let text: Value =
        serde_json::from_str(column(&batches, "payloadText")[1].as_deref().unwrap()).unwrap();
    assert_eq!(text["id"], "ord-1");
    assert_eq!(text["status"], "PAID");
    assert_eq!(
        column(&batches, "schemaRef")[1].as_deref(),
        Some("local:orders#lab.orders.Order")
    );

    // Request: the lab's echo service answers, with its header.
    let out = call(
        &mut tab,
        8,
        "nats.core.request",
        json!({ "connId": conn, "subject": "lab.echo", "headers": [{ "key": "X", "value": "y" }], "payload": { "codec": "json", "text": "{\"ping\": true}" }, "timeoutMs": 5000 }),
    )
    .await;
    assert_eq!(out["reply"]["payloadCodec"], "json");
    let echoed: Value = serde_json::from_str(s(&out["reply"]["payloadText"])).unwrap();
    assert_eq!(echoed, json!({ "ping": true }));
    let headers = out["reply"]["headers"].as_array().unwrap();
    assert!(
        headers
            .iter()
            .any(|h| h["name"] == "Lab-Service" && h["value"] == "echo"),
        "{headers:?}"
    );
    assert!(out["elapsedMs"].as_f64().unwrap() >= 0.0);
    // Nobody listens: Remote with no_responders, at once.
    tab.call(
        9,
        "nats.core.request",
        json!({ "connId": conn, "subject": "lab.nobody.here", "payload": { "codec": "utf8", "text": "?" }, "timeoutMs": 5000 }),
    )
    .await;
    let err = tab.error(9, Code::Unavailable).await;
    let d = err.details.unwrap();
    assert_eq!(d["kind"], "Remote");
    assert_eq!(d["remote"]["code"], "no_responders");
    assert_eq!(d["message"], "No responders on lab.nobody.here");
    // Wildcards do not publish.
    tab.call(
        10,
        "nats.core.publish",
        json!({ "connId": conn, "subject": "lab.*", "payload": { "codec": "utf8", "text": "x" } }),
    )
    .await;
    let err = tab.error(10, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "subject");
}

#[tokio::test]
async fn a_paused_subscription_drops_the_oldest_and_counts_them() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    // Ends after 2,500 matches: the first batches before the pause, then the buffer's newest.
    tab.call(
        3,
        "nats.core.subscribe",
        json!({ "connId": conn, "streamId": "s-2", "subjects": ["lab.flood"], "limit": 2500 }),
    )
    .await;
    let _schema = tab.chunk(3).await;
    // About 2,000 leave the buffer before the pause takes hold (3 batches sent, one coalescing,
    // one waiting for a credit); 14,000 overflow the 10,000 kept.
    for i in 0..14_000 {
        tab.call(
            100 + i,
            "nats.core.publish",
            json!({ "connId": conn, "subject": "lab.flood", "payload": { "codec": "utf8", "text": format!("{i}") } }),
        )
        .await;
        let _ = tab.result(100 + i).await;
    }
    // Resume: the stream reads the buffer again and ends at the limit with what was dropped.
    let summary = loop {
        let frame = tab.frame(3).await;
        match frame.kind {
            Kind::Chunk => tab.credit(3, 1).await,
            Kind::StreamEnd => break serde_json::from_slice::<Value>(&frame.payload).unwrap(),
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
        if tab.pending.iter().all(|f| f.call_id != 3) {
            tab.credit(3, 8).await;
        }
    };
    assert_eq!(summary["endReason"], "limit");
    let dropped = summary["dropped"].as_u64().unwrap();
    assert!(
        (1..=14_000 - 10_000).contains(&dropped),
        "dropped {dropped}: {summary}"
    );
}

// ---- JetStream (batch 2) -----------------------------------------------------------------------

pub(crate) fn u64s(batches: &[RecordBatch], name: &str) -> Vec<u64> {
    batches
        .iter()
        .flat_map(|b| {
            let a: &arrow_array::UInt64Array = b
                .column_by_name(name)
                .unwrap()
                .as_any()
                .downcast_ref()
                .unwrap();
            a.values().to_vec()
        })
        .collect()
}

pub(crate) fn i64s(batches: &[RecordBatch], name: &str) -> Vec<i64> {
    batches
        .iter()
        .flat_map(|b| {
            let a: &arrow_array::Int64Array = b
                .column_by_name(name)
                .unwrap()
                .as_any()
                .downcast_ref()
                .unwrap();
            a.values().to_vec()
        })
        .collect()
}

/// Reads a finite message stream to its end: the batches and the summary.
pub(crate) async fn read_stream(tab: &mut Tab, id: u32) -> (Vec<RecordBatch>, Value) {
    let mut ipc = tab.chunk(id).await;
    tab.credit(id, 1).await;
    loop {
        let frame = tab.frame(id).await;
        match frame.kind {
            Kind::Chunk => {
                ipc.extend_from_slice(&frame.payload);
                tab.credit(id, 1).await;
            }
            Kind::StreamEnd => {
                let summary = serde_json::from_slice::<Value>(&frame.payload).unwrap();
                return (decode(&ipc), summary);
            }
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    }
}

/// A stream of this test run, gone when the test ends.
pub(crate) fn scratch(tag: &str) -> (String, String) {
    let id = format!("{}{}", std::process::id(), tag);
    (format!("MC_LABTEST_{id}"), format!("mc.labtest.{id}"))
}

pub(crate) fn stream_form(name: &str, subjects: &[String]) -> Value {
    json!({
        "name": name, "subjects": subjects, "storage": "memory", "retention": "limits",
        "discard": "old", "discardNewPerSubject": false, "maxMessages": 100, "replicas": 1,
        "allowDirect": true, "allowRollup": false, "denyDelete": false, "denyPurge": false,
        "allowMessageTtl": false, "allowCounter": false, "allowSchedules": false,
        "allowAtomic": false, "allowBatched": false, "compression": "none", "sealed": false,
        "sources": []
    })
}

#[tokio::test]
async fn streams_list_info_create_update_purge_and_delete() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();

    let list = call(
        &mut tab,
        3,
        "nats.js.streams.list",
        json!({ "connId": conn }),
    )
    .await;
    let orders = list
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "ORDERS")
        .expect("ORDERS is listed");
    assert_eq!(orders["messages"], 1051, "{orders}");
    assert_eq!(orders["subjects"], json!(["orders.>"]));
    let info = call(
        &mut tab,
        4,
        "nats.js.streams.info",
        json!({ "connId": conn, "stream": "ORDERS", "subjectCounts": true }),
    )
    .await;
    assert_eq!(info["state"]["messages"], 1051);
    assert_eq!(info["state"]["firstSequence"], 1);
    assert!(info["state"]["lastUs"].as_i64().unwrap() > 0);
    let counts = info["subjectCounts"].as_array().unwrap();
    assert_eq!(counts[0]["subject"], "orders.eu.created", "{info}");
    assert_eq!(counts[0]["messages"], 334);
    // A consumer's filters: the messages on their subjects, each subject once (Open question 136).
    let one = call(
        &mut tab,
        900,
        "nats.js.streams.info",
        json!({ "connId": conn, "stream": "ORDERS", "subjectsFilter": ["orders.eu.created", "orders.eu.created"] }),
    )
    .await;
    assert_eq!(one["filteredMessages"], 334, "{one}");
    let all = call(
        &mut tab,
        901,
        "nats.js.streams.info",
        json!({ "connId": conn, "stream": "ORDERS", "subjectsFilter": ["orders.>"] }),
    )
    .await;
    assert_eq!(all["filteredMessages"], 1051, "{all}");
    assert!(info.get("filteredMessages").is_none(), "none asked: {info}");

    let (name, prefix) = scratch("a");
    let subjects = vec![format!("{prefix}.>")];
    let created = call(
        &mut tab,
        5,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &subjects) }),
    )
    .await;
    assert_eq!(created["config"]["name"], name.as_str());
    assert_eq!(created["config"]["storage"], "memory");
    assert_eq!(created["config"]["maxMessages"], 100);
    assert!(created["config"].get("maxBytes").is_none());
    // The same name again: Conflict on the name.
    tab.call(
        6,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &[format!("{prefix}.other")]) }),
    )
    .await;
    let err = tab.error(6, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "name");
    // Another stream on the same subjects: Invalid on the subjects.
    let (other, _) = scratch("b");
    tab.call(
        7,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&other, &subjects) }),
    )
    .await;
    let err = tab.error(7, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "subjects");

    // Update: the form's values on top of the server's; storage cannot change.
    let mut form = stream_form(&name, &subjects);
    form["maxMessages"] = json!(50);
    form["description"] = json!("Mightyconsole lab test");
    let updated = call(
        &mut tab,
        8,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    assert_eq!(updated["config"]["maxMessages"], 50);
    assert_eq!(updated["config"]["description"], "Mightyconsole lab test");
    let mut form = stream_form(&name, &subjects);
    form["storage"] = json!("file");
    tab.call(
        9,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    let err = tab.error(9, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "storage", "{}", err.message);

    // Ten messages, five on each subject; then purge a subject, keep 2, and all.
    for i in 0..10u32 {
        let subject = format!("{prefix}.{}", if i % 2 == 0 { "a" } else { "b" });
        call(
            &mut tab,
            20 + i,
            "nats.core.publish",
            json!({ "connId": conn, "subject": subject, "payload": { "codec": "utf8", "text": format!("{i}") } }),
        )
        .await;
    }
    // Core publish is not acknowledged by JetStream: wait until all ten are stored.
    let mut stored = 0;
    for attempt in 0..50u32 {
        let info = call(
            &mut tab,
            40 + attempt,
            "nats.js.streams.info",
            json!({ "connId": conn, "stream": name }),
        )
        .await;
        stored = info["state"]["messages"].as_u64().unwrap();
        if stored == 10 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(stored, 10);
    let out = call(
        &mut tab,
        100,
        "nats.js.streams.purge",
        json!({ "connId": conn, "stream": name, "subject": format!("{prefix}.a") }),
    )
    .await;
    assert_eq!(out["purged"], 5);
    let out = call(
        &mut tab,
        101,
        "nats.js.streams.purge",
        json!({ "connId": conn, "stream": name, "keep": 2 }),
    )
    .await;
    assert_eq!(out["purged"], 3);
    tab.confirmed(
        102,
        "nats.js.streams.purge",
        json!({ "connId": conn, "stream": name, "keep": 1, "upToSequence": 3 }),
    )
    .await;
    let err = tab.error(102, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "keep");
    // Delete the first of the two left (OQ 143); the same sequence again is gone.
    let info = call(
        &mut tab,
        110,
        "nats.js.streams.info",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
    let first = info["state"]["firstSequence"].as_u64().unwrap();
    call(
        &mut tab,
        111,
        "nats.js.streams.deleteMessage",
        json!({ "connId": conn, "stream": name, "sequence": first }),
    )
    .await;
    tab.confirmed(
        112,
        "nats.js.streams.deleteMessage",
        json!({ "connId": conn, "stream": name, "sequence": first }),
    )
    .await;
    let err = tab.error(112, Code::NotFound).await;
    assert!(
        err.message.contains("No message at sequence"),
        "{}",
        err.message
    );
    let out = call(
        &mut tab,
        103,
        "nats.js.streams.purge",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
    assert_eq!(out["purged"], 1);

    call(
        &mut tab,
        104,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
    tab.call(
        105,
        "nats.js.streams.info",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
    let err = tab.error(105, Code::NotFound).await;
    assert_eq!(err.details.unwrap()["resource"], "stream");
}

#[tokio::test]
async fn browse_from_first_last_a_sequence_and_a_time_and_follow() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let info = call(
        &mut tab,
        3,
        "nats.js.streams.info",
        json!({ "connId": conn, "stream": "ORDERS" }),
    )
    .await;
    let last = info["state"]["lastSequence"].as_u64().unwrap();
    let browse = |id: &str, start: Value, extra: Value| {
        let mut input = json!({ "connId": conn, "streamId": id, "stream": "ORDERS", "start": start, "follow": false });
        for (k, v) in extra.as_object().unwrap() {
            input[k] = v.clone();
        }
        input
    };

    // The last 5 sequences, then the end.
    tab.call(
        4,
        "nats.js.streams.browse",
        browse("b-1", json!({ "from": "last", "n": 5 }), json!({})),
    )
    .await;
    let (batches, summary) = read_stream(&mut tab, 4).await;
    assert_eq!(summary["endReason"], "end", "{summary}");
    assert_eq!(
        u64s(&batches, "sequence"),
        ((last - 4)..=last).collect::<Vec<_>>()
    );
    assert_eq!(column(&batches, "source")[0].as_deref(), Some("ORDERS"));
    assert_eq!(
        column(&batches, "timestampKind")[0].as_deref(),
        Some("stored")
    );

    // From sequence 10 to 14.
    tab.call(
        5,
        "nats.js.streams.browse",
        browse(
            "b-2",
            json!({ "from": "sequence", "sequence": 10 }),
            json!({ "end": { "sequence": 14 } }),
        ),
    )
    .await;
    let (batches, summary) = read_stream(&mut tab, 5).await;
    assert_eq!(
        u64s(&batches, "sequence"),
        vec![10, 11, 12, 13, 14],
        "{summary}"
    );
    let headers = column(&batches, "headers");
    assert!(
        headers[0].as_deref().unwrap().contains("Lab-Seq"),
        "{headers:?}"
    );

    // From the first message, one subject pattern: the 50 Protobuf orders.
    tab.call(
        6,
        "nats.js.streams.browse",
        browse(
            "b-3",
            json!({ "from": "first" }),
            json!({ "subject": "orders.proto.>" }),
        ),
    )
    .await;
    let (batches, summary) = read_stream(&mut tab, 6).await;
    assert_eq!(summary["matched"], 50, "{summary}");
    assert!(
        column(&batches, "subject")
            .iter()
            .all(|s| s.as_deref().unwrap().starts_with("orders.proto."))
    );

    // From a time: the messages stored at or after the last one's time.
    let last_us = info["state"]["lastUs"].as_i64().unwrap();
    tab.call(
        7,
        "nats.js.streams.browse",
        browse(
            "b-4",
            json!({ "from": "time", "timeUs": last_us }),
            json!({}),
        ),
    )
    .await;
    let (batches, _) = read_stream(&mut tab, 7).await;
    let seqs = u64s(&batches, "sequence");
    assert_eq!(seqs.last(), Some(&last));
    assert!(seqs.len() < 1051);

    // The message over 1 MiB: its first MiB in the batch, the whole of it from getMessage.
    tab.call(
        8,
        "nats.js.streams.browse",
        browse(
            "b-5",
            json!({ "from": "first" }),
            json!({ "subject": "orders.large" }),
        ),
    )
    .await;
    let (batches, _) = read_stream(&mut tab, 8).await;
    let seq = u64s(&batches, "sequence")[0];
    let size = i64s(&batches, "payloadSize")[0];
    assert!(size > 1 << 20, "{size}");
    let truncated: &arrow_array::BooleanArray = batches[0]
        .column_by_name("payloadTruncated")
        .unwrap()
        .as_any()
        .downcast_ref()
        .unwrap();
    assert!(truncated.value(0));
    let full = call(
        &mut tab,
        9,
        "nats.js.streams.getMessage",
        json!({ "connId": conn, "stream": "ORDERS", "sequence": seq }),
    )
    .await;
    assert_eq!(full["payloadSize"], size);
    assert_eq!(full["payloadTruncated"], false);
    assert_eq!(full["subject"], "orders.large");
    assert_eq!(full["sequence"], seq.to_string());
    use base64::Engine as _;
    let raw = base64::engine::general_purpose::STANDARD
        .decode(s(&full["payloadRaw"]))
        .unwrap();
    assert_eq!(raw.len() as i64, size);

    // Follow: a scratch stream read from its start; new messages arrive until the limit.
    let (name, prefix) = scratch("f");
    call(
        &mut tab,
        10,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &[format!("{prefix}.>")]) }),
    )
    .await;
    tab.call(
        11,
        "nats.js.streams.browse",
        json!({ "connId": conn, "streamId": "b-6", "stream": name, "start": { "from": "first" }, "follow": true, "limit": 3 }),
    )
    .await;
    let mut ipc = tab.chunk(11).await;
    tab.credit(11, 1).await;
    for i in 0..3u32 {
        call(
            &mut tab,
            20 + i,
            "nats.core.publish",
            json!({ "connId": conn, "subject": format!("{prefix}.x"), "payload": { "codec": "utf8", "text": format!("{i}") } }),
        )
        .await;
    }
    let summary = loop {
        let frame = tab.frame(11).await;
        match frame.kind {
            Kind::Chunk => {
                ipc.extend_from_slice(&frame.payload);
                tab.credit(11, 1).await;
            }
            Kind::StreamEnd => break serde_json::from_slice::<Value>(&frame.payload).unwrap(),
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    };
    assert_eq!(summary["endReason"], "limit");
    assert_eq!(u64s(&decode(&ipc), "sequence"), vec![1, 2, 3]);
    // An empty stream without follow ends at once.
    call(
        &mut tab,
        30,
        "nats.js.streams.purge",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
    tab.call(
        31,
        "nats.js.streams.browse",
        json!({ "connId": conn, "streamId": "b-7", "stream": name, "start": { "from": "first" }, "follow": false }),
    )
    .await;
    let (_, summary) = read_stream(&mut tab, 31).await;
    assert_eq!(summary["scanned"], 0);
    assert_eq!(summary["endReason"], "end");
    call(
        &mut tab,
        32,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
    // Each browse deleted its ordered consumer when it ended: only durable ones remain.
    let mut left = usize::MAX;
    for attempt in 0..40u32 {
        let list = call(
            &mut tab,
            50 + attempt,
            "nats.js.consumers.list",
            json!({ "connId": conn, "stream": "ORDERS" }),
        )
        .await;
        left = list
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["config"]["durable"] == false)
            .count();
        if left == 0 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert_eq!(left, 0, "ephemeral consumers left on ORDERS");
}

/// A work-queue or interest stream (TSK-195, spec §6.5): browse reads it without a consumer and
/// acks nothing, so a real worker's messages stay, the one waiting for redelivery among them; by
/// direct get and by `STREAM.MSG.GET`.
#[tokio::test]
async fn a_work_queue_stream_is_browsed_without_a_consumer() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let c = creds();
    let nc = async_nats::ConnectOptions::with_user_and_password(
        s(&c["user"]).into(),
        s(&c["password"]).into(),
    )
    .connect(s(&c["url"]))
    .await
    .unwrap();
    let js = async_nats::jetstream::new(nc);
    browse_beside_a_worker(&mut tab, &conn, &js, "workQueue", true, 100).await;
    browse_beside_a_worker(&mut tab, &conn, &js, "workQueue", false, 200).await;
    browse_beside_a_worker(&mut tab, &conn, &js, "interest", true, 300).await;
}

async fn browse_beside_a_worker(
    tab: &mut Tab,
    conn: &str,
    js: &async_nats::jetstream::Context,
    retention: &str,
    direct: bool,
    ids: u32,
) {
    use async_nats::jetstream::AckKind;
    use async_nats::jetstream::consumer::pull;
    use futures_util::StreamExt as _;
    let case = format!("{retention}, direct get {direct}");
    let (name, prefix) = scratch(&format!("w{ids}"));
    let mut form = stream_form(&name, &[format!("{prefix}.>")]);
    form["retention"] = json!(retention);
    form["allowDirect"] = json!(direct);
    call(
        tab,
        ids,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    // The worker first (an interest stream keeps nothing nobody is interested in).
    let worker = js
        .get_stream(&name)
        .await
        .unwrap()
        .create_consumer(pull::Config {
            durable_name: Some("worker".into()),
            ack_wait: std::time::Duration::from_secs(60),
            ..Default::default()
        })
        .await
        .unwrap();
    for i in 1..=6u32 {
        let subject = if i % 2 == 0 { "even" } else { "odd" };
        js.publish(format!("{prefix}.{subject}"), format!("job {i}").into())
            .await
            .unwrap()
            .await
            .unwrap();
        // Distinct stored times for the time search.
        tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    }
    // Job 1 acknowledged (gone), job 2 refused for later (waiting for redelivery).
    let mut jobs = worker.fetch().max_messages(2).messages().await.unwrap();
    jobs.next()
        .await
        .unwrap()
        .unwrap()
        .double_ack()
        .await
        .unwrap();
    let held = jobs.next().await.unwrap().unwrap();
    assert_eq!(held.info().unwrap().stream_sequence, 2);
    held.ack_with(AckKind::Nak(Some(std::time::Duration::from_secs(60))))
        .await
        .unwrap();

    let counts = async |tab: &mut Tab, id: u32| {
        let info = call(
            tab,
            id,
            "nats.js.streams.info",
            json!({ "connId": conn, "stream": name }),
        )
        .await;
        (
            info["state"]["messages"].as_u64().unwrap(),
            info["state"]["consumers"].as_u64().unwrap(),
        )
    };
    assert_eq!(counts(tab, ids + 1).await, (5, 1), "{case}");

    let mut id = ids + 10;
    let mut browse = async |tab: &mut Tab, start: Value, extra: Value| {
        id += 1;
        let mut input = json!({ "connId": conn, "streamId": format!("wq-{id}"), "stream": name, "start": start, "follow": false });
        for (k, v) in extra.as_object().unwrap() {
            input[k] = v.clone();
        }
        tab.call(id, "nats.js.streams.browse", input).await;
        let (batches, summary) = read_stream(tab, id).await;
        assert_eq!(summary["endReason"], "end", "{case}: {summary}");
        batches
    };
    // From the first: the acknowledged job is gone, the refused one is there.
    let all = browse(tab, json!({ "from": "first" }), json!({})).await;
    assert_eq!(u64s(&all, "sequence"), vec![2, 3, 4, 5, 6], "{case}");
    assert_eq!(
        column(&all, "payloadText")[0].as_deref(),
        Some("job 2"),
        "{case}"
    );
    // Only the stored message's own headers, not a direct get reply's.
    assert!(
        column(&all, "headers")
            .iter()
            .all(|h| h.as_deref().is_none_or(|h| !h.contains("Nats-Sequence"))),
        "{case}"
    );
    // The last 2, a sequence to an end, a subject.
    let b = browse(tab, json!({ "from": "last", "n": 2 }), json!({})).await;
    assert_eq!(u64s(&b, "sequence"), vec![5, 6], "{case}");
    let b = browse(
        tab,
        json!({ "from": "sequence", "sequence": 1 }),
        json!({ "end": { "sequence": 4 } }),
    )
    .await;
    assert_eq!(u64s(&b, "sequence"), vec![2, 3, 4], "{case}");
    let b = browse(
        tab,
        json!({ "from": "first" }),
        json!({ "subject": format!("{prefix}.odd") }),
    )
    .await;
    assert_eq!(u64s(&b, "sequence"), vec![3, 5], "{case}");
    // A time: the 4th job's stored time starts at the 4th; an end time stops after the 5th.
    let stored: Vec<i64> = all
        .iter()
        .flat_map(|b| {
            let a: &arrow_array::TimestampMicrosecondArray = b
                .column_by_name("timestamp")
                .unwrap()
                .as_any()
                .downcast_ref()
                .unwrap();
            a.values().to_vec()
        })
        .collect();
    let b = browse(
        tab,
        json!({ "from": "time", "timeUs": stored[2] }),
        json!({ "end": { "timeUs": stored[3] } }),
    )
    .await;
    assert_eq!(u64s(&b, "sequence"), vec![4, 5], "{case}");

    // Follow: while it waits there is still only the worker; a job published then arrives.
    let f = ids + 50;
    tab.call(
        f,
        "nats.js.streams.browse",
        json!({ "connId": conn, "streamId": format!("wq-f{ids}"), "stream": name, "start": { "from": "sequence", "sequence": 6 }, "follow": true, "limit": 2 }),
    )
    .await;
    let mut ipc = tab.chunk(f).await;
    tab.credit(f, 1).await;
    assert_eq!(counts(tab, f + 1).await, (5, 1), "{case}: while following");
    js.publish(format!("{prefix}.odd"), "job 7".into())
        .await
        .unwrap()
        .await
        .unwrap();
    let summary = loop {
        let frame = tab.frame(f).await;
        match frame.kind {
            Kind::Chunk => {
                ipc.extend_from_slice(&frame.payload);
                tab.credit(f, 1).await;
            }
            Kind::StreamEnd => break serde_json::from_slice::<Value>(&frame.payload).unwrap(),
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    };
    assert_eq!(summary["endReason"], "limit", "{case}: {summary}");
    assert_eq!(u64s(&decode(&ipc), "sequence"), vec![6, 7], "{case}");

    // Nothing was consumed or acknowledged, and no consumer was made.
    assert_eq!(counts(tab, f + 2).await, (6, 1), "{case}: after");
    call(
        tab,
        f + 3,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
}

/// The message detail's Query (TSK-113, spec §5.4.1): jq on a NATS message's decoded value as
/// the UI holds it, and on the 1.5 MiB message loaded whole, which is over the inline cap but
/// under the query's 8 MiB.
#[tokio::test]
async fn a_jq_query_on_a_nats_message() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    tab.call(
        3,
        "nats.js.streams.browse",
        json!({ "connId": conn, "streamId": "q-1", "stream": "ORDERS", "start": { "from": "first" },
                "follow": false, "limit": 1 }),
    )
    .await;
    let (batches, _) = read_stream(&mut tab, 3).await;
    let text = column(&batches, "payloadText")[0].clone().unwrap();
    let out = call(
        &mut tab,
        4,
        "messaging.query",
        json!({ "text": text, "jq": ".id, .region, (.amount | type)", "timeoutMs": 30000 }),
    )
    .await;
    assert_eq!(out["results"], json!(["ord-00000", "eu", "number"]));
    assert_eq!(out["count"], 3);

    tab.call(
        5,
        "nats.js.streams.browse",
        json!({ "connId": conn, "streamId": "q-2", "stream": "ORDERS", "start": { "from": "first" },
                "follow": false, "subject": "orders.large" }),
    )
    .await;
    let (batches, _) = read_stream(&mut tab, 5).await;
    let seq = u64s(&batches, "sequence")[0];
    let full = call(
        &mut tab,
        6,
        "nats.js.streams.getMessage",
        json!({ "connId": conn, "stream": "ORDERS", "sequence": seq }),
    )
    .await;
    let out = call(
        &mut tab,
        7,
        "messaging.query",
        json!({ "text": s(&full["payloadText"]), "jq": "{id, note: (.note | length)}", "timeoutMs": 30000 }),
    )
    .await;
    assert_eq!(
        out["results"],
        json!([{ "id": "ord-large", "note": 1536 * 1024 }])
    );
    // `.` on it: the result is over 1 MiB, so nothing comes back and the reply says why.
    let out = call(
        &mut tab,
        8,
        "messaging.query",
        json!({ "text": s(&full["payloadText"]), "jq": ".", "timeoutMs": 30000 }),
    )
    .await;
    assert_eq!(out["stopped"], "output");
    assert_eq!(out["count"], 0);
}

#[tokio::test]
async fn consumers_list_info_create_and_delete() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let list = call(
        &mut tab,
        3,
        "nats.js.consumers.list",
        json!({ "connId": conn, "stream": "ORDERS" }),
    )
    .await;
    let billing = list
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["name"] == "billing")
        .expect("billing is listed");
    assert!(billing["config"]["durable"].as_bool().unwrap());
    assert_eq!(billing["config"]["filterSubjects"], json!(["orders.eu.>"]));
    assert_eq!(billing["numAckPending"], 3, "{billing}");
    assert!(billing["numPending"].as_u64().unwrap() > 0);
    assert!(billing["ackFloor"]["stream"].as_u64().unwrap() > 0);
    let info = call(
        &mut tab,
        4,
        "nats.js.consumers.info",
        json!({ "connId": conn, "stream": "ORDERS", "consumer": "billing" }),
    )
    .await;
    assert_eq!(info["config"]["ackPolicy"], "explicit");
    assert_eq!(info["config"]["ackWaitMs"], 30_000);

    let name = format!("mc-labtest-{}", std::process::id());
    let config = json!({
        "name": name, "durable": true, "filterSubjects": ["orders.us.>"], "deliver": "all",
        "ackPolicy": "explicit", "ackWaitMs": 30000, "maxDeliver": 5, "replay": "instant", "headersOnly": false
    });
    let created = call(
        &mut tab,
        5,
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": "ORDERS", "config": config }),
    )
    .await;
    assert_eq!(created["name"], name.as_str());
    assert_eq!(created["numPending"], 333);
    assert_eq!(created["config"]["maxDeliver"], 5);
    let mut other = config.clone();
    other["filterSubjects"] = json!(["orders.apac.>"]);
    tab.call(
        6,
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": "ORDERS", "config": other }),
    )
    .await;
    let err = tab.error(6, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "name");
    call(
        &mut tab,
        7,
        "nats.js.consumers.delete",
        json!({ "connId": conn, "stream": "ORDERS", "consumer": name }),
    )
    .await;
    tab.call(
        8,
        "nats.js.consumers.info",
        json!({ "connId": conn, "stream": "ORDERS", "consumer": name }),
    )
    .await;
    let err = tab.error(8, Code::NotFound).await;
    assert_eq!(err.details.unwrap()["resource"], "consumer");
}

/// Messages a pull request of the consumer gets within a second (acknowledged at once).
async fn delivered(js: &async_nats::jetstream::Context, name: &str) -> usize {
    use async_nats::jetstream::consumer::pull;
    let consumer = js
        .get_stream("ORDERS")
        .await
        .unwrap()
        .get_consumer::<pull::Config>(name)
        .await
        .unwrap();
    let mut batch = consumer
        .fetch()
        .max_messages(1)
        .expires(std::time::Duration::from_secs(1))
        .messages()
        .await
        .unwrap();
    let mut n = 0;
    while let Some(Ok(m)) = futures_util::StreamExt::next(&mut batch).await {
        m.double_ack().await.unwrap();
        n += 1;
    }
    n
}

#[tokio::test]
async fn a_paused_consumer_delivers_nothing_and_resumes() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let name = format!("mc-pause-{}", std::process::id());
    let config = json!({
        "name": name, "durable": true, "filterSubjects": ["orders.us.>"], "deliver": "all",
        "ackPolicy": "explicit", "ackWaitMs": 30000, "replay": "instant", "headersOnly": false
    });
    call(
        &mut tab,
        3,
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": "ORDERS", "config": config }),
    )
    .await;
    let target = json!({ "connId": conn, "stream": "ORDERS", "consumer": name });
    let now_us = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_micros() as i64;

    let js = crate::nats_dead_letters_lab::raw_jetstream().await;
    assert_eq!(
        delivered(&js, &name).await,
        1,
        "an active consumer delivers"
    );
    // A time that is not in the future is refused before the server can take it as "not paused".
    tab.call(4, "nats.js.consumers.pause", json!({ "connId": conn, "stream": "ORDERS", "consumer": name, "untilUs": now_us - 1_000_000 })).await;
    let err = tab.error(4, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "untilUs");

    let until_us = now_us + 600_000_000;
    let paused = call(
        &mut tab,
        5,
        "nats.js.consumers.pause",
        json!({ "connId": conn, "stream": "ORDERS", "consumer": name, "untilUs": until_us }),
    )
    .await;
    assert_eq!(paused["paused"], true, "{paused}");
    let left = paused["pauseRemainingMs"].as_u64().expect("the time left");
    assert!((590_000..=600_000).contains(&left), "{left}");
    assert!((paused["config"]["pauseUntilUs"].as_i64().unwrap() - until_us).abs() < 1_000_000);
    assert_eq!(
        delivered(&js, &name).await,
        0,
        "a paused consumer delivers nothing"
    );

    let resumed = call(&mut tab, 7, "nats.js.consumers.resume", target.clone()).await;
    assert_eq!(resumed["paused"], false, "{resumed}");
    assert!(resumed.get("pauseRemainingMs").is_none(), "{resumed}");
    assert_eq!(
        delivered(&js, &name).await,
        1,
        "after Resume a new fetch gets a message"
    );

    call(&mut tab, 9, "nats.js.consumers.delete", target).await;
}

#[tokio::test]
async fn publish_to_a_stream_shows_its_ack() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    // A stream of its own: the seeded ones are other tests' counts (TSK-272).
    let (name, prefix) = scratch("p");
    call(
        &mut tab,
        90,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &[format!("{prefix}.>")]) }),
    )
    .await;
    let subject = format!("{prefix}.ack");
    let id = format!("msg-{}", std::process::id());
    let publish = |headers: Value| json!({ "connId": conn, "subject": subject, "headers": headers, "payload": { "codec": "utf8", "text": "hello" } });

    let first = call(
        &mut tab,
        3,
        "nats.js.publish",
        publish(json!([{ "key": "Nats-Msg-Id", "value": id }])),
    )
    .await;
    assert_eq!(first["stream"], name.as_str(), "{first}");
    assert_eq!(first["duplicate"], false);
    let seq = first["sequence"].as_u64().unwrap();
    assert!(seq > 0 && first["bytes"] == 5, "{first}");

    // The same Nats-Msg-Id inside the window: acked as a duplicate of the first.
    let again = call(
        &mut tab,
        4,
        "nats.js.publish",
        publish(json!([{ "key": "Nats-Msg-Id", "value": id }])),
    )
    .await;
    assert_eq!(again["duplicate"], true, "{again}");
    assert_eq!(again["sequence"].as_u64(), Some(seq));

    // A wrong expected last sequence is refused, with the reason.
    tab.call(
        5,
        "nats.js.publish",
        publish(json!([{ "key": "Nats-Expected-Last-Sequence", "value": "999" }])),
    )
    .await;
    let err = tab.error(5, Code::Unavailable).await;
    let d = err.details.unwrap();
    assert_eq!(d["kind"], "Remote");
    assert_eq!(d["remote"]["code"], "wrong_last_sequence", "{d}");

    // No stream takes this subject.
    tab.call(6, "nats.js.publish", json!({ "connId": conn, "subject": "nobody.takes.this", "payload": { "codec": "utf8", "text": "?" } })).await;
    let err = tab.error(6, Code::Unavailable).await;
    let d = err.details.unwrap();
    assert_eq!(d["remote"]["code"], "no_responders", "{d}");
    assert_eq!(d["message"], "No stream takes this subject");

    // Wildcards do not publish.
    tab.call(7, "nats.js.publish", json!({ "connId": conn, "subject": format!("{prefix}.>"), "payload": { "codec": "utf8", "text": "?" } })).await;
    tab.error(7, Code::InvalidArgument).await;

    call(
        &mut tab,
        91,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
}

/// TSK-361: a max ack pending of -1 (no limit) stays through an edit of something else; the
/// server reads the 0 sent before as its default of 1,000.
#[tokio::test]
async fn an_edit_keeps_an_unlimited_max_ack_pending() {
    use async_nats::jetstream::{consumer::pull, stream};
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (name, prefix) = scratch("unlimited");
    let js = crate::nats_dead_letters_lab::raw_jetstream().await;
    // Made outside the tool: an unlimited consumer of a stream with no consumer limit, where the
    // server reads 0 as its default. (Under a stream limit of -1 it reads 0 as -1.)
    let raw = js
        .create_stream(stream::Config {
            name: name.clone(),
            subjects: vec![format!("{prefix}.>")],
            ..stream::Config::default()
        })
        .await
        .unwrap();
    raw.create_consumer(pull::Config {
        durable_name: Some("open".into()),
        max_ack_pending: -1,
        ..pull::Config::default()
    })
    .await
    .unwrap();
    let mut config = info_config(&mut tab, 3, &conn, &name).await;
    config["description"] = json!("edited");
    let after = call(
        &mut tab,
        4,
        "nats.js.consumers.update",
        json!({ "connId": conn, "stream": name, "config": config }),
    )
    .await;
    let kept = raw.get_consumer::<pull::Config>("open").await.unwrap();
    assert_eq!(kept.cached_info().config.max_ack_pending, -1, "{after}");
    assert_eq!(after["config"]["maxAckPending"], -1, "{after}");

    // The default, a number and no limit can each be chosen.
    config.as_object_mut().unwrap().remove("maxAckPending");
    for (id, sent, got) in [(5, None, 1_000), (6, Some(20), 20), (7, Some(-1), -1)] {
        if let Some(n) = sent {
            config["maxAckPending"] = json!(n);
        }
        let after = call(
            &mut tab,
            id,
            "nats.js.consumers.update",
            json!({ "connId": conn, "stream": name, "config": config }),
        )
        .await;
        assert_eq!(after["config"]["maxAckPending"], got, "{after}");
    }

    // The same for the stream's consumer limit.
    let (other, prefix) = scratch("unlimitedlimit");
    js.create_stream(stream::Config {
        name: other.clone(),
        subjects: vec![format!("{prefix}.>")],
        consumer_limits: Some(stream::ConsumerLimits {
            inactive_threshold: std::time::Duration::ZERO,
            max_ack_pending: -1,
        }),
        ..stream::Config::default()
    })
    .await
    .unwrap();
    let input = json!({ "connId": conn, "stream": other });
    let info = call(&mut tab, 8, "nats.js.streams.info", input).await;
    let mut config = info["config"].clone();
    config["description"] = json!("edited");
    let after = call(
        &mut tab,
        9,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": config }),
    )
    .await;
    let kept = js.get_stream(&other).await.unwrap();
    let limits = kept.cached_info().config.consumer_limits.as_ref();
    assert_eq!(limits.map(|l| l.max_ack_pending), Some(-1), "{after}");
    assert_eq!(after["config"]["consumerMaxAckPending"], -1, "{after}");

    js.delete_stream(&name).await.unwrap();
    js.delete_stream(&other).await.unwrap();
}

async fn info_config(tab: &mut Tab, id: u32, conn: &str, stream: &str) -> Value {
    let input = json!({ "connId": conn, "stream": stream, "consumer": "open" });
    call(tab, id, "nats.js.consumers.info", input).await["config"].clone()
}

#[tokio::test]
async fn an_edited_consumer_keeps_its_place_its_pause_and_what_the_form_lacks() {
    use async_nats::jetstream::consumer::pull;
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let name = format!("mc-edit-{}", std::process::id());
    // Made outside the tool, with settings the form does not model: an edit must not reset them.
    let js = crate::nats_dead_letters_lab::raw_jetstream().await;
    js.get_stream("ORDERS")
        .await
        .unwrap()
        .create_consumer(pull::Config {
            durable_name: Some(name.clone()),
            filter_subject: "orders.us.>".into(),
            max_batch: 7,
            max_expires: std::time::Duration::from_secs(30),
            memory_storage: true,
            inactive_threshold: std::time::Duration::from_secs(3600),
            ..pull::Config::default()
        })
        .await
        .unwrap();
    assert_eq!(delivered(&js, &name).await, 1);
    let target = json!({ "connId": conn, "stream": "ORDERS", "consumer": name });
    let before = call(&mut tab, 3, "nats.js.consumers.info", target.clone()).await;
    let floor = before["ackFloor"]["stream"].as_u64().unwrap();
    assert!(floor > 0 && before["delivered"]["stream"].as_u64().unwrap() >= floor);

    let update = |config: Value| json!({ "connId": conn, "stream": "ORDERS", "config": config });
    let mut config = before["config"].clone();
    config["maxDeliver"] = json!(5);
    config["backoffMs"] = json!([1_000, 10_000]);
    config["description"] = json!("billing reads this");
    // `_nats.*` comes back from the server in the config and is never sent on.
    let mut metadata = config["metadata"].as_object().cloned().unwrap_or_default();
    metadata.insert("team".into(), json!("payments"));
    config["metadata"] = Value::Object(metadata);
    let after = call(
        &mut tab,
        4,
        "nats.js.consumers.update",
        update(config.clone()),
    )
    .await;
    // With a backoff the server takes its first step as the ack wait.
    assert_eq!(after["config"]["ackWaitMs"], 1_000, "{after}");
    assert_eq!(after["config"]["maxDeliver"], 5);
    assert_eq!(after["config"]["backoffMs"], json!([1_000, 10_000]));
    assert_eq!(after["config"]["metadata"]["team"], "payments");
    assert_eq!(after["delivered"], before["delivered"], "the place is kept");
    assert_eq!(after["ackFloor"], before["ackFloor"]);
    let raw = js
        .get_stream("ORDERS")
        .await
        .unwrap()
        .get_consumer::<pull::Config>(&name)
        .await
        .unwrap();
    let kept = &raw.cached_info().config;
    assert_eq!(kept.max_batch, 7, "what the form does not model is kept");
    assert_eq!(kept.max_expires, std::time::Duration::from_secs(30));
    assert!(kept.memory_storage);
    assert_eq!(
        kept.inactive_threshold,
        std::time::Duration::from_secs(3600)
    );

    // An edit keeps the pause.
    let until_us = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_micros() as i64
        + 600_000_000;
    let mut paused_target = target.clone();
    paused_target["untilUs"] = json!(until_us);
    call(&mut tab, 5, "nats.js.consumers.pause", paused_target).await;
    config["maxAckPending"] = json!(50);
    let edited = call(
        &mut tab,
        6,
        "nats.js.consumers.update",
        update(config.clone()),
    )
    .await;
    assert_eq!(edited["config"]["maxAckPending"], 50);
    assert_eq!(edited["paused"], true, "{edited}");
    assert!((edited["config"]["pauseUntilUs"].as_i64().unwrap() - until_us).abs() < 1_000_000);

    // What NATS cannot change is refused with that field marked; nothing changes.
    for (field, key, value) in [
        ("deliver", "deliver", json!("new")),
        ("ackPolicy", "ackPolicy", json!("all")),
        ("replay", "replay", json!("original")),
        ("maxWaiting", "maxWaiting", json!(9)),
    ] {
        let mut bad = config.clone();
        bad[key] = value;
        tab.call(20, "nats.js.consumers.update", update(bad)).await;
        let err = tab.error(20, Code::InvalidArgument).await;
        assert_eq!(err.details.unwrap()["field"], field);
    }
    // Backoff needs a Max deliver above its steps (server error 10116).
    let mut bad = config.clone();
    bad["maxDeliver"] = json!(2);
    bad["backoffMs"] = json!([1_000, 2_000, 3_000]);
    tab.call(21, "nats.js.consumers.update", update(bad)).await;
    let err = tab.error(21, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "maxDeliver");
    let same = call(&mut tab, 22, "nats.js.consumers.info", target.clone()).await;
    assert_eq!(same["config"]["maxAckPending"], 50);
    assert_eq!(same["delivered"], before["delivered"]);

    call(&mut tab, 23, "nats.js.consumers.delete", target.clone()).await;
    // Edited while someone else deleted it.
    tab.call(24, "nats.js.consumers.update", update(config))
        .await;
    let err = tab.error(24, Code::NotFound).await;
    assert_eq!(err.details.unwrap()["resource"], "consumer");
}

/// The NATS 2.12 and 2.14 stream switches (DOC-21 §6.8.2): set at create, shown in Info and the
/// list, kept by an update, and the server's one-way refusals marked on the switch.
#[tokio::test]
async fn the_nats_2_12_and_2_14_stream_switches() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (name, subject) = scratch("switches");
    let mut form = stream_form(&name, &[format!("{subject}.>")]);
    form["allowAtomic"] = json!(true);
    form["allowBatched"] = json!(true);
    let created = call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    assert_eq!(created["config"]["allowAtomic"], true, "{created}");
    assert_eq!(created["config"]["allowBatched"], true, "{created}");
    let list = call(
        &mut tab,
        4,
        "nats.js.streams.list",
        json!({ "connId": conn, "subject": format!("{subject}.x") }),
    )
    .await;
    assert_eq!(list[0]["allowAtomic"], true, "{list}");
    assert_eq!(list[0]["allowBatched"], true, "{list}");
    assert_eq!(list[0]["allowCounter"], false, "{list}");

    // An edit keeps them; schedules go on later (and the server turns rollup on with them).
    form["description"] = json!("edited");
    form["allowSchedules"] = json!(true);
    let updated = call(
        &mut tab,
        5,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    let c = &updated["config"];
    assert_eq!(c["description"], "edited", "{updated}");
    assert_eq!(c["allowAtomic"], true);
    assert_eq!(c["allowBatched"], true);
    assert_eq!(c["allowSchedules"], true);
    assert_eq!(c["allowRollup"], true);

    // Schedules never go off again, and counters only at create (10052): the switch is marked.
    let mut off = form.clone();
    off["allowSchedules"] = json!(false);
    tab.call(
        6,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": off }),
    )
    .await;
    let err = tab.error(6, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "allowSchedules");
    let mut counter = form.clone();
    counter["allowCounter"] = json!(true);
    counter["allowSchedules"] = json!(true);
    tab.call(
        7,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": counter }),
    )
    .await;
    let err = tab.error(7, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "allowCounter");

    // A counter stream is made with its switch, and refuses message TTL beside it.
    let (cname, csubject) = scratch("counter");
    let mut cform = stream_form(&cname, &[format!("{csubject}.>")]);
    cform["allowCounter"] = json!(true);
    cform["allowMessageTtl"] = json!(true);
    tab.call(
        8,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": cform }),
    )
    .await;
    let err = tab.error(8, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "allowCounter");
    cform["allowMessageTtl"] = json!(false);
    let made = call(
        &mut tab,
        9,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": cform }),
    )
    .await;
    assert_eq!(made["config"]["allowCounter"], true, "{made}");

    for (id, n) in [(10, &name), (11, &cname)] {
        call(
            &mut tab,
            id,
            "nats.js.streams.delete",
            json!({ "connId": conn, "stream": n }),
        )
        .await;
    }
}

/// DOC-21 §6.8.3 (TSK-276): the counters of a counter stream, Add with a retry that counts once,
/// the Increment of Publish to stream, what the sources add, and Start again from 0.
#[tokio::test]
async fn counters_are_listed_added_published_sourced_and_started_again_from_0() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (name, prefix) = scratch("cnt");
    let mut form = stream_form(&name, &[format!("{prefix}.>")]);
    form["allowCounter"] = json!(true);
    call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    let a = format!("{prefix}.a");
    let b = format!("{prefix}.b");
    let list = |filter: Option<&str>| json!({ "connId": conn, "stream": name, "subject": filter });

    // Nothing counted yet; a stream that does not count is refused on `stream`.
    let none = call(&mut tab, 4, "nats.js.counters.list", list(None)).await;
    assert_eq!(none["counters"], json!([]), "{none}");
    let (plain, plain_prefix) = scratch("plain");
    call(
        &mut tab,
        5,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&plain, &[format!("{plain_prefix}.>")]) }),
    )
    .await;
    tab.call(
        6,
        "nats.js.counters.list",
        json!({ "connId": conn, "stream": plain }),
    )
    .await;
    let err = tab.error(6, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "stream");

    // Add: totals are strings of any size; a negative takes away.
    let add = |subject: &str, increment: &str, msg_id: Value| json!({ "connId": conn, "subject": subject, "increment": increment, "msgId": msg_id });
    let first = call(
        &mut tab,
        7,
        "nats.js.counters.add",
        add(&a, "+5", Value::Null),
    )
    .await;
    assert_eq!(
        (
            first["value"].as_str(),
            first["stream"].as_str(),
            first["duplicate"].as_bool()
        ),
        (Some("5"), Some(name.as_str()), Some(false)),
        "{first}"
    );
    assert_eq!(
        call(
            &mut tab,
            8,
            "nats.js.counters.add",
            add(&a, "-2", Value::Null)
        )
        .await["value"],
        "3"
    );
    let big = call(
        &mut tab,
        9,
        "nats.js.counters.add",
        add(&a, "1000000000000000000000", Value::Null),
    )
    .await;
    assert_eq!(big["value"], "1000000000000000000003", "{big}");
    call(
        &mut tab,
        10,
        "nats.js.counters.add",
        add(&b, "7", Value::Null),
    )
    .await;

    // The same id again counts nothing: a retry after a lost answer.
    let id = json!(format!("retry-{}", std::process::id()));
    let once = call(
        &mut tab,
        11,
        "nats.js.counters.add",
        add(&b, "1", id.clone()),
    )
    .await;
    assert_eq!(once["value"], "8", "{once}");
    let twice = call(&mut tab, 12, "nats.js.counters.add", add(&b, "1", id)).await;
    assert_eq!(twice["duplicate"], true, "{twice}");

    // Refused before sending (increment), or by the server (a subject whose stream does not count).
    tab.call(13, "nats.js.counters.add", add(&a, "1.5", Value::Null))
        .await;
    assert_eq!(
        tab.error(13, Code::InvalidArgument).await.details.unwrap()["field"],
        "increment"
    );
    tab.call(
        14,
        "nats.js.counters.add",
        add(&format!("{plain_prefix}.x"), "1", Value::Null),
    )
    .await;
    assert_eq!(
        tab.error(14, Code::InvalidArgument).await.details.unwrap()["field"],
        "subject"
    );
    tab.call(
        15,
        "nats.js.counters.add",
        add("nobody.takes.this", "1", Value::Null),
    )
    .await;
    assert_eq!(
        tab.error(15, Code::Unavailable).await.details.unwrap()["remote"]["code"],
        "no_responders"
    );

    // Publish to stream with Nats-Incr and no payload answers the total; a payload is refused.
    let published = call(&mut tab, 16, "nats.js.publish", json!({ "connId": conn, "subject": b, "headers": [{ "key": "Nats-Incr", "value": "+10" }], "payload": { "codec": "utf8", "text": "" } })).await;
    assert_eq!(published["value"], "18", "{published}");
    tab.call(17, "nats.js.publish", json!({ "connId": conn, "subject": b, "headers": [{ "key": "Nats-Incr", "value": "+1" }], "payload": { "codec": "utf8", "text": "x" } })).await;
    tab.error(17, Code::Unavailable).await;

    // The list: each subject's total (a string), its last change, sequence; a filter narrows it.
    let all = call(&mut tab, 18, "nats.js.counters.list", list(None)).await;
    assert_eq!(
        (all["total"].as_u64(), all["truncated"].as_bool()),
        (Some(2), Some(false)),
        "{all}"
    );
    let rows = all["counters"].as_array().unwrap();
    assert_eq!(
        (
            rows[0]["subject"].as_str(),
            rows[0]["value"].as_str(),
            rows[0]["lastIncrement"].as_str()
        ),
        (
            Some(a.as_str()),
            Some("1000000000000000000003"),
            Some("1000000000000000000000")
        ),
        "{all}"
    );
    assert_eq!(
        (
            rows[1]["subject"].as_str(),
            rows[1]["value"].as_str(),
            rows[1]["lastIncrement"].as_str()
        ),
        (Some(b.as_str()), Some("18"), Some("+10")),
        "{all}"
    );
    assert!(rows[1]["sequence"].as_u64().unwrap() > rows[0]["sequence"].as_u64().unwrap());
    let one = call(&mut tab, 19, "nats.js.counters.list", list(Some(&b))).await;
    assert_eq!(one["counters"].as_array().unwrap().len(), 1, "{one}");
    tab.call(20, "nats.js.counters.list", list(Some("a..b")))
        .await;
    assert_eq!(
        tab.error(20, Code::InvalidArgument).await.details.unwrap()["field"],
        "subject"
    );

    // A counter stream that sources it adds what the source counted, and says where from.
    // Sources are not set from this form (read only here), so the sink is made with the client.
    let (sink, sink_prefix) = scratch("cntsink");
    let c = creds();
    let nc = async_nats::ConnectOptions::with_user_and_password(
        s(&c["user"]).into(),
        s(&c["password"]).into(),
    )
    .connect(s(&c["url"]))
    .await
    .unwrap();
    let js = async_nats::jetstream::new(nc);
    js.create_stream(async_nats::jetstream::stream::Config {
        name: sink.clone(),
        subjects: vec![format!("{sink_prefix}.>")],
        storage: async_nats::jetstream::stream::StorageType::Memory,
        allow_message_counter: true,
        sources: Some(vec![async_nats::jetstream::stream::Source {
            name: name.clone(),
            ..Default::default()
        }]),
        ..Default::default()
    })
    .await
    .unwrap();
    let mut seen = Value::Null;
    for n in 0..50 {
        let l = call(
            &mut tab,
            100 + n,
            "nats.js.counters.list",
            json!({ "connId": conn, "stream": sink }),
        )
        .await;
        if l["counters"].as_array().is_some_and(|c| c.len() == 2) {
            seen = l;
            break;
        }
        seen = l;
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
    let sunk = seen["counters"]
        .as_array()
        .unwrap_or_else(|| panic!("the source's counters arrive: {seen}"));
    assert_eq!(sunk.len(), 2, "{seen}");
    assert_eq!(sunk[1]["value"], "18", "{seen}");
    assert_eq!(sunk[1]["sources"][0]["stream"], name.as_str(), "{seen}");
    assert_eq!(sunk[1]["sources"][0]["value"], "18", "{seen}");

    // Deliver again is refused on a counter stream (a copy has no increment, NATS says 10169).
    tab.call(
        22,
        "nats.deadLetters.redeliver",
        json!({ "connId": conn, "stream": name, "sequences": [1] }),
    )
    .await;
    assert_eq!(
        tab.error(22, Code::InvalidArgument).await.details.unwrap()["field"],
        "stream"
    );

    // Start again from 0 = the subject's purge; the others keep theirs.
    let purged = call(
        &mut tab,
        23,
        "nats.js.streams.purge",
        json!({ "connId": conn, "stream": name, "subject": a }),
    )
    .await;
    assert!(purged["purged"].as_u64().unwrap() >= 1, "{purged}");
    let after = call(&mut tab, 24, "nats.js.counters.list", list(None)).await;
    assert_eq!(after["counters"].as_array().unwrap().len(), 1, "{after}");
    assert_eq!(
        call(
            &mut tab,
            25,
            "nats.js.counters.add",
            add(&a, "1", Value::Null)
        )
        .await["value"],
        "1"
    );

    for (id, n) in [(30, &sink), (31, &name), (32, &plain)] {
        call(
            &mut tab,
            id,
            "nats.js.streams.delete",
            json!({ "connId": conn, "stream": n }),
        )
        .await;
    }
}

#[tokio::test]
async fn per_message_ttl_on_a_stream_and_per_key_ttl_in_a_bucket() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (name, subject) = scratch("ttl");
    let wild = format!("{subject}.>");

    // A stream that allows message TTL, with a delete marker; the list says so for the Publish tab.
    let mut form = stream_form(&name, std::slice::from_ref(&wild));
    form["allowMessageTtl"] = json!(true);
    form["subjectDeleteMarkerTtlMs"] = json!(60_000);
    let created = call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    assert_eq!(created["config"]["allowMessageTtl"], true, "{created}");
    assert_eq!(created["config"]["subjectDeleteMarkerTtlMs"], 60_000);
    let list = call(
        &mut tab,
        4,
        "nats.js.streams.list",
        json!({ "connId": conn, "subject": format!("{subject}.x") }),
    )
    .await;
    assert_eq!(list[0]["allowMessageTtl"], true, "{list}");

    // A marker under a second is refused before the server sees it.
    let mut bad = form.clone();
    bad["subjectDeleteMarkerTtlMs"] = json!(500);
    tab.call(
        5,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": bad }),
    )
    .await;
    let err = tab.error(5, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "subjectDeleteMarkerTtlMs");

    // Message TTL cannot be turned off again (10052), and the field the server names is the switch.
    let mut off = form.clone();
    off["allowMessageTtl"] = json!(false);
    off["subjectDeleteMarkerTtlMs"] = Value::Null;
    off.as_object_mut()
        .unwrap()
        .remove("subjectDeleteMarkerTtlMs");
    tab.call(
        6,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": off }),
    )
    .await;
    let err = tab.error(6, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "allowMessageTtl");

    // A message with Nats-TTL is stored; a stream without message TTL refuses it.
    let ack = call(&mut tab, 7, "nats.js.publish", json!({ "connId": conn, "subject": format!("{subject}.a"), "headers": [{ "key": "Nats-TTL", "value": "30" }], "payload": { "codec": "utf8", "text": "x" } })).await;
    assert_eq!(ack["stream"], name.as_str(), "{ack}");
    let (plain, plain_subject) = scratch("ttlnot");
    call(
        &mut tab,
        8,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&plain, &[format!("{plain_subject}.>")]) }),
    )
    .await;
    tab.call(9, "nats.js.publish", json!({ "connId": conn, "subject": format!("{plain_subject}.a"), "headers": [{ "key": "Nats-TTL", "value": "30" }], "payload": { "codec": "utf8", "text": "x" } })).await;
    tab.error(9, Code::Unavailable).await;

    // A bucket with limit markers: put with a TTL (and never), the key's expiry in the list.
    let bucket = format!("mc_labtest_ttl_{}", std::process::id());
    let cfg = |markers: Value| json!({ "connId": conn, "config": { "bucket": bucket, "history": 1, "storage": "memory", "replicas": 1, "compression": false, "limitMarkersMs": markers } });
    tab.call(10, "nats.kv.buckets.create", cfg(json!(500)))
        .await;
    let err = tab.error(10, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "limitMarkersMs");
    let created = call(&mut tab, 11, "nats.kv.buckets.create", cfg(json!(10_000))).await;
    assert_eq!(created["allowTtl"], true, "{created}");
    assert_eq!(created["limitMarkersMs"], 10_000);
    let put = |ttl: Value, key: &str| json!({ "connId": conn, "bucket": bucket, "key": key, "payload": { "codec": "utf8", "text": "v" }, "ttl": ttl, "expectRevision": 0 });
    call(
        &mut tab,
        12,
        "nats.kv.put",
        put(json!({ "kind": "after", "ms": 1_800_000 }), "session.a"),
    )
    .await;
    call(
        &mut tab,
        13,
        "nats.kv.put",
        put(json!({ "kind": "never" }), "session.b"),
    )
    .await;
    tab.call(
        14,
        "nats.kv.put",
        put(json!({ "kind": "after", "ms": 1500 }), "session.c"),
    )
    .await;
    tab.error(14, Code::InvalidArgument).await;
    // A create over an existing key is a conflict, with a TTL as without.
    tab.call(
        15,
        "nats.kv.put",
        put(json!({ "kind": "after", "ms": 60_000 }), "session.a"),
    )
    .await;
    let err = tab.error(15, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "expectRevision");
    let keys = call(
        &mut tab,
        16,
        "nats.kv.keys",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    let by = |k: &str| {
        keys["keys"]
            .as_array()
            .unwrap()
            .iter()
            .find(|e| e["key"] == k)
            .unwrap()
            .clone()
    };
    let (a, b) = (by("session.a"), by("session.b"));
    let left = a["expiresUs"].as_i64().unwrap() - a["createdUs"].as_i64().unwrap();
    assert_eq!(left, 1_800_000_000, "{a}");
    assert!(b.get("expiresUs").is_none(), "never has no expiry: {b}");
    // A purge with a TTL leaves a marker that goes.
    call(
        &mut tab,
        17,
        "nats.kv.purge",
        json!({ "connId": conn, "bucket": bucket, "key": "session.a", "ttlMs": 5000 }),
    )
    .await;
    // A bucket without it refuses a TTL on a key (10166).
    let plain_bucket = format!("mc_labtest_nottl_{}", std::process::id());
    call(&mut tab, 18, "nats.kv.buckets.create", json!({ "connId": conn, "config": { "bucket": plain_bucket, "history": 1, "storage": "memory", "replicas": 1, "compression": false } })).await;
    tab.call(19, "nats.kv.put", json!({ "connId": conn, "bucket": plain_bucket, "key": "k", "payload": { "codec": "utf8", "text": "v" }, "ttl": { "kind": "after", "ms": 60_000 } })).await;
    tab.error(19, Code::Unavailable).await;

    for (id, b) in [(20, bucket.as_str()), (21, plain_bucket.as_str())] {
        call(
            &mut tab,
            id,
            "nats.kv.buckets.delete",
            json!({ "connId": conn, "bucket": b }),
        )
        .await;
    }
    for (id, n) in [(22, name.as_str()), (23, plain.as_str())] {
        call(
            &mut tab,
            id,
            "nats.js.streams.delete",
            json!({ "connId": conn, "stream": n }),
        )
        .await;
    }
}

// ---- Key-Value (batch 3a) ----------------------------------------------------------------------

#[tokio::test]
async fn kv_buckets_keys_get_history_and_the_deleted_key() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let buckets = call(
        &mut tab,
        3,
        "nats.kv.buckets.list",
        json!({ "connId": conn }),
    )
    .await;
    let config = buckets
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["bucket"] == "config")
        .expect("the config bucket");
    assert_eq!(config["history"], 5, "{config}");
    let keys = call(
        &mut tab,
        4,
        "nats.kv.keys",
        json!({ "connId": conn, "bucket": "config" }),
    )
    .await;
    let names: Vec<&str> = keys["keys"]
        .as_array()
        .unwrap()
        .iter()
        .map(|k| s(&k["key"]))
        .collect();
    assert_eq!(names, ["feature.checkout", "limits.orders", "motd"]);
    assert_eq!(keys["truncated"], false);
    let motd = &keys["keys"][2];
    assert_eq!(motd["preview"], "Welcome to the lab");
    let all = call(
        &mut tab,
        5,
        "nats.kv.keys",
        json!({ "connId": conn, "bucket": "config", "includeDeleted": true }),
    )
    .await;
    let legacy = all["keys"]
        .as_array()
        .unwrap()
        .iter()
        .find(|k| k["key"] == "legacy.flag")
        .expect("the deleted key");
    assert_eq!(legacy["operation"], "delete");
    let filtered = call(
        &mut tab,
        6,
        "nats.kv.keys",
        json!({ "connId": conn, "bucket": "config", "filter": "feature.>" }),
    )
    .await;
    assert_eq!(filtered["keys"].as_array().unwrap().len(), 1);

    let latest = call(
        &mut tab,
        7,
        "nats.kv.get",
        json!({ "connId": conn, "bucket": "config", "key": "feature.checkout" }),
    )
    .await;
    assert_eq!(latest["source"], "config");
    assert_eq!(latest["subject"], "feature.checkout");
    assert_eq!(latest["operation"], "put");
    assert_eq!(latest["payloadCodec"], "json");
    let history = call(
        &mut tab,
        8,
        "nats.kv.history",
        json!({ "connId": conn, "bucket": "config", "key": "feature.checkout" }),
    )
    .await;
    let revisions: Vec<u64> = history
        .as_array()
        .unwrap()
        .iter()
        .map(|e| s(&e["sequence"]).parse().unwrap())
        .collect();
    assert_eq!(revisions.len(), 3);
    assert_eq!(
        revisions.last().unwrap().to_string(),
        s(&latest["sequence"])
    );
    let first = call(
        &mut tab,
        9,
        "nats.kv.get",
        json!({ "connId": conn, "bucket": "config", "key": "feature.checkout", "revision": revisions[0] }),
    )
    .await;
    assert!(
        s(&first["payloadText"]).contains("\"revision\": 0"),
        "{first}"
    );
    tab.call(
        10,
        "nats.kv.get",
        json!({ "connId": conn, "bucket": "config", "key": "no.such.key" }),
    )
    .await;
    let err = tab.error(10, Code::NotFound).await;
    assert_eq!(err.details.unwrap()["resource"], "key");
    tab.call(
        11,
        "nats.kv.buckets.info",
        json!({ "connId": conn, "bucket": "nope" }),
    )
    .await;
    let err = tab.error(11, Code::NotFound).await;
    assert_eq!(err.details.unwrap()["resource"], "bucket");

    // Watch: by default each key's current entry first (the deleted key's marker too), then
    // changes; with history, every revision kept.
    tab.call(
        12,
        "nats.kv.watch",
        json!({ "connId": conn, "streamId": "w-cur", "bucket": "config", "limit": 4 }),
    )
    .await;
    let (batches, _) = read_stream(&mut tab, 12).await;
    let mut keys = column(&batches, "subject");
    keys.sort();
    assert_eq!(
        keys,
        [
            Some("feature.checkout".into()),
            Some("legacy.flag".into()),
            Some("limits.orders".into()),
            Some("motd".into())
        ]
    );
    tab.call(
        13,
        "nats.kv.watch",
        json!({ "connId": conn, "streamId": "w-all", "bucket": "config", "keys": "feature.>", "includeHistory": true, "limit": 3 }),
    )
    .await;
    let (batches, _) = read_stream(&mut tab, 13).await;
    assert_eq!(u64s(&batches, "sequence"), revisions);
}

#[tokio::test]
async fn kv_create_put_with_revisions_delete_purge_watch_and_delete_the_bucket() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let bucket = format!("mc_labtest_{}", std::process::id());
    let created = call(
        &mut tab,
        3,
        "nats.kv.buckets.create",
        json!({ "connId": conn, "config": { "bucket": bucket, "history": 4, "storage": "memory", "replicas": 1, "compression": false, "ttlMs": 3_600_000 } }),
    )
    .await;
    assert_eq!(created["history"], 4);
    assert_eq!(created["ttlMs"], 3_600_000);
    tab.call(
        4,
        "nats.kv.buckets.create",
        json!({ "connId": conn, "config": { "bucket": bucket, "history": 1, "storage": "memory", "replicas": 1, "compression": false } }),
    )
    .await;
    let err = tab.error(4, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "bucket");

    // A watch with history over the bucket, ending after four entries.
    tab.call(
        5,
        "nats.kv.watch",
        json!({ "connId": conn, "streamId": "w-1", "bucket": bucket, "includeHistory": true, "limit": 4 }),
    )
    .await;
    let mut ipc = tab.chunk(5).await;
    tab.credit(5, 1).await;

    let put = |id: u32, value: &str, expect: Option<u64>| {
        let mut input = json!({ "connId": conn, "bucket": bucket, "key": "feature.x", "payload": { "codec": "json", "text": value } });
        if let Some(r) = expect {
            input["expectRevision"] = json!(r);
        }
        (id, input)
    };
    let (id, input) = put(6, "{\"v\": 1}", Some(0));
    let r1 = call(&mut tab, id, "nats.kv.put", input).await["revision"]
        .as_u64()
        .unwrap();
    let (id, input) = put(7, "{\"v\": 2}", Some(0));
    tab.call(id, "nats.kv.put", input).await;
    let err = tab.error(7, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "expectRevision");
    let (id, input) = put(8, "{\"v\": 2}", Some(r1));
    let r2 = call(&mut tab, id, "nats.kv.put", input).await["revision"]
        .as_u64()
        .unwrap();
    assert!(r2 > r1);
    // "Put revision 1 back" with the revision seen before a concurrent change: Conflict.
    let (id, input) = put(9, "{\"v\": 1}", Some(r1));
    tab.call(id, "nats.kv.put", input).await;
    let err = tab.error(9, Code::FailedPrecondition).await;
    assert!(
        err.message.contains("no longer at revision"),
        "{}",
        err.message
    );
    let (id, input) = put(10, "{\"v\": 1}", Some(r2));
    call(&mut tab, id, "nats.kv.put", input).await;
    call(
        &mut tab,
        11,
        "nats.kv.delete",
        json!({ "connId": conn, "bucket": bucket, "key": "feature.x" }),
    )
    .await;

    let summary = loop {
        let frame = tab.frame(5).await;
        match frame.kind {
            Kind::Chunk => {
                ipc.extend_from_slice(&frame.payload);
                tab.credit(5, 1).await;
            }
            Kind::StreamEnd => break serde_json::from_slice::<Value>(&frame.payload).unwrap(),
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    };
    assert_eq!(summary["endReason"], "limit");
    let batches = decode(&ipc);
    assert_eq!(
        column(&batches, "operation"),
        [
            Some("put".into()),
            Some("put".into()),
            Some("put".into()),
            Some("delete".into())
        ]
    );
    assert_eq!(column(&batches, "subject")[0].as_deref(), Some("feature.x"));

    let keys = call(
        &mut tab,
        12,
        "nats.kv.keys",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    assert_eq!(keys["keys"].as_array().unwrap().len(), 0);
    let history = call(
        &mut tab,
        13,
        "nats.kv.history",
        json!({ "connId": conn, "bucket": bucket, "key": "feature.x" }),
    )
    .await;
    assert_eq!(history.as_array().unwrap().len(), 4);
    call(
        &mut tab,
        14,
        "nats.kv.purge",
        json!({ "connId": conn, "bucket": bucket, "key": "feature.x" }),
    )
    .await;
    let history = call(
        &mut tab,
        15,
        "nats.kv.history",
        json!({ "connId": conn, "bucket": bucket, "key": "feature.x" }),
    )
    .await;
    assert_eq!(history.as_array().unwrap().len(), 1);
    assert_eq!(history[0]["operation"], "purge");

    call(
        &mut tab,
        16,
        "nats.kv.buckets.delete",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    tab.call(
        17,
        "nats.kv.buckets.info",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    tab.error(17, Code::NotFound).await;
}

/// Reads a `bytes` stream to its end: the bytes and the summary.
async fn download(tab: &mut Tab, id: u32) -> (Vec<u8>, Value) {
    let mut out = Vec::new();
    loop {
        let frame = tab.frame(id).await;
        match frame.kind {
            Kind::Chunk => {
                out.extend_from_slice(&frame.payload);
                tab.credit(id, 1).await;
            }
            Kind::StreamEnd => {
                return (
                    out,
                    serde_json::from_slice::<Value>(&frame.payload).unwrap(),
                );
            }
            other => panic!("{other:?}: {}", String::from_utf8_lossy(&frame.payload)),
        }
    }
}

/// The seed's 5 MiB file (`labtools/seed.py`).
fn lab_blob() -> Vec<u8> {
    (0..5 * 1024 * 1024)
        .map(|i: usize| ((i * 31 + 7) % 251) as u8)
        .collect()
}

fn sha256_digest(bytes: &[u8]) -> String {
    use base64::Engine as _;
    use sha2::Digest as _;
    format!(
        "SHA-256={}",
        base64::engine::general_purpose::URL_SAFE.encode(sha2::Sha256::digest(bytes))
    )
}

#[tokio::test]
async fn object_store_buckets_list_info_and_download_the_lab_files() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let buckets = call(
        &mut tab,
        3,
        "nats.obj.buckets.list",
        json!({ "connId": conn }),
    )
    .await;
    let files = buckets
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["bucket"] == "files")
        .expect("the lab's object store files");
    assert_eq!(files["description"], "Mightyconsole lab");
    assert!(files["bytes"].as_u64().unwrap() > 5 * 1024 * 1024);
    assert_eq!(files["sealed"], false);
    // KV buckets are not object stores.
    assert!(
        !buckets
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["bucket"] == "config")
    );
    let info = call(
        &mut tab,
        4,
        "nats.obj.buckets.info",
        json!({ "connId": conn, "bucket": "files" }),
    )
    .await;
    assert_eq!(info["bucket"], "files");

    let list = call(
        &mut tab,
        5,
        "nats.obj.list",
        json!({ "connId": conn, "bucket": "files" }),
    )
    .await;
    assert_eq!(list["truncated"], false);
    let names: Vec<&str> = list["objects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| s(&o["name"]))
        .collect();
    assert_eq!(names, ["blob-5MiB.bin", "readme.txt"]);
    let blob = &list["objects"][0];
    assert_eq!(blob["size"], 5 * 1024 * 1024);
    assert_eq!(blob["chunks"], 40, "128 KiB chunks");
    assert!(blob["modifiedUs"].as_i64().unwrap() > 0);
    let expected = lab_blob();
    assert_eq!(blob["digest"], sha256_digest(&expected));

    let readme = call(
        &mut tab,
        6,
        "nats.obj.info",
        json!({ "connId": conn, "bucket": "files", "name": "readme.txt" }),
    )
    .await;
    assert_eq!(readme["size"], 32);

    tab.call(
        7,
        "nats.obj.get",
        json!({ "connId": conn, "bucket": "files", "name": "blob-5MiB.bin" }),
    )
    .await;
    let (bytes, summary) = download(&mut tab, 7).await;
    assert_eq!(summary["size"], 5 * 1024 * 1024);
    assert_eq!(summary["digest"], blob["digest"]);
    assert!(bytes == expected, "the downloaded bytes are the seed's");

    tab.call(
        8,
        "nats.obj.info",
        json!({ "connId": conn, "bucket": "files", "name": "nope.bin" }),
    )
    .await;
    let err = tab.error(8, Code::NotFound).await;
    assert_eq!(err.details.unwrap()["resource"], "object");
    tab.call(
        9,
        "nats.obj.get",
        json!({ "connId": conn, "bucket": "files", "name": "nope.bin" }),
    )
    .await;
    tab.error(9, Code::NotFound).await;
    tab.call(
        10,
        "nats.obj.list",
        json!({ "connId": conn, "bucket": "no_such_store" }),
    )
    .await;
    let err = tab.error(10, Code::NotFound).await;
    assert_eq!(err.details.unwrap()["resource"], "bucket");
}

#[tokio::test]
async fn object_store_create_upload_in_parts_replace_abort_and_delete() {
    use base64::Engine as _;
    let b64 = |b: &[u8]| base64::engine::general_purpose::STANDARD.encode(b);
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let bucket = format!("mc_labtest_obj_{}", std::process::id());
    let created = call(
        &mut tab,
        3,
        "nats.obj.buckets.create",
        json!({ "connId": conn, "config": { "bucket": bucket, "description": "test", "storage": "memory", "replicas": 1, "compression": false } }),
    )
    .await;
    assert_eq!(created["storage"], "memory");
    tab.call(
        4,
        "nats.obj.buckets.create",
        json!({ "connId": conn, "config": { "bucket": bucket, "storage": "memory", "replicas": 1, "compression": false } }),
    )
    .await;
    let err = tab.error(4, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "bucket");

    // 9 MiB in three parts: 4 MiB, 4 MiB, 1 MiB.
    let size = 9 * 1024 * 1024;
    let data: Vec<u8> = (0..size).map(|i: usize| (i % 253) as u8).collect();
    let start = |id: u32, size: usize| {
        (
            id,
            json!({ "connId": conn, "bucket": bucket, "name": "reports/big file.bin", "size": size, "description": "nine", "headers": [{ "name": "Content-Type", "value": "application/octet-stream" }] }),
        )
    };
    let (id, input) = start(5, size);
    let started = call(&mut tab, id, "nats.obj.uploadStart", input).await;
    let upload = s(&started["uploadId"]).to_owned();
    let part = started["partBytes"].as_u64().unwrap() as usize;
    assert_eq!(part, 4 * 1024 * 1024);
    // Out of order.
    tab.call(
        6,
        "nats.obj.uploadPart",
        json!({ "uploadId": upload, "index": 1, "data": b64(&data[..part]) }),
    )
    .await;
    let err = tab.error(6, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "index");
    // Finishing early.
    tab.call(7, "nats.obj.uploadFinish", json!({ "uploadId": upload }))
        .await;
    let err = tab.error(7, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "size");
    let mut id = 8;
    for (i, chunk) in data.chunks(part).enumerate() {
        let got = call(
            &mut tab,
            id,
            "nats.obj.uploadPart",
            json!({ "uploadId": upload, "index": i, "data": b64(chunk) }),
        )
        .await;
        assert_eq!(got["received"], (i * part + chunk.len()) as u64);
        id += 1;
    }
    let hex: String = {
        use sha2::Digest as _;
        sha2::Sha256::digest(&data)
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect()
    };
    let info = call(
        &mut tab,
        id,
        "nats.obj.uploadFinish",
        json!({ "uploadId": upload, "sha256": hex }),
    )
    .await;
    id += 1;
    assert_eq!(info["size"], size as u64);
    assert_eq!(info["chunks"], 72, "9 MiB in 128 KiB chunks");
    assert_eq!(info["digest"], sha256_digest(&data));
    assert_eq!(info["description"], "nine");
    assert_eq!(info["headers"][0]["value"], "application/octet-stream");
    // The upload is over.
    tab.call(
        id,
        "nats.obj.uploadPart",
        json!({ "uploadId": upload, "index": 3, "data": b64(b"x") }),
    )
    .await;
    tab.error(id, Code::NotFound).await;
    id += 1;

    tab.call(
        id,
        "nats.obj.get",
        json!({ "connId": conn, "bucket": bucket, "name": "reports/big file.bin" }),
    )
    .await;
    let (bytes, summary) = download(&mut tab, id).await;
    id += 1;
    assert_eq!(summary["size"], size as u64);
    assert!(bytes == data, "the bytes read back are the ones uploaded");

    // Replace it with a small version: the old chunks are purged.
    let (sid, input) = start(id, 5);
    let small = call(&mut tab, sid, "nats.obj.uploadStart", input).await;
    id += 1;
    let small_id = s(&small["uploadId"]).to_owned();
    call(
        &mut tab,
        id,
        "nats.obj.uploadPart",
        json!({ "uploadId": small_id, "index": 0, "data": b64(b"hello") }),
    )
    .await;
    id += 1;
    let v2 = call(
        &mut tab,
        id,
        "nats.obj.uploadFinish",
        json!({ "uploadId": small_id, "sha256": sha256_digest(b"hello") }),
    )
    .await;
    id += 1;
    assert_eq!(v2["size"], 5);
    assert_ne!(v2["nuid"], info["nuid"]);
    let state = call(
        &mut tab,
        id,
        "nats.obj.buckets.info",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    id += 1;
    assert!(
        state["bytes"].as_u64().unwrap() < 1024 * 1024,
        "the 9 MiB version's chunks are gone: {state}"
    );

    // An aborted upload leaves nothing; a wrong digest discards the upload.
    let (sid, input) = start(id, part + 10);
    let aborted = call(&mut tab, sid, "nats.obj.uploadStart", input).await;
    id += 1;
    let aborted_id = s(&aborted["uploadId"]).to_owned();
    call(
        &mut tab,
        id,
        "nats.obj.uploadPart",
        json!({ "uploadId": aborted_id, "index": 0, "data": b64(&data[..part]) }),
    )
    .await;
    id += 1;
    call(
        &mut tab,
        id,
        "nats.obj.uploadAbort",
        json!({ "uploadId": aborted_id }),
    )
    .await;
    id += 1;
    tab.call(
        id,
        "nats.obj.uploadPart",
        json!({ "uploadId": aborted_id, "index": 1, "data": b64(b"0123456789") }),
    )
    .await;
    tab.error(id, Code::NotFound).await;
    id += 1;
    let (sid, input) = start(id, 3);
    let wrong = call(&mut tab, sid, "nats.obj.uploadStart", input).await;
    id += 1;
    let wrong_id = s(&wrong["uploadId"]).to_owned();
    call(
        &mut tab,
        id,
        "nats.obj.uploadPart",
        json!({ "uploadId": wrong_id, "index": 0, "data": b64(b"abc") }),
    )
    .await;
    id += 1;
    tab.call(
        id,
        "nats.obj.uploadFinish",
        json!({ "uploadId": wrong_id, "sha256": sha256_digest(b"abd") }),
    )
    .await;
    let err = tab.error(id, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "sha256");
    id += 1;
    let state = call(
        &mut tab,
        id,
        "nats.obj.buckets.info",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    id += 1;
    assert!(
        state["bytes"].as_u64().unwrap() < 1024 * 1024,
        "the aborted upload's chunks are gone: {state}"
    );
    let current = call(
        &mut tab,
        id,
        "nats.obj.info",
        json!({ "connId": conn, "bucket": bucket, "name": "reports/big file.bin" }),
    )
    .await;
    id += 1;
    assert_eq!(current["nuid"], v2["nuid"], "neither replaced the object");

    // Too large, and a bad header.
    tab.call(
        id,
        "nats.obj.uploadStart",
        json!({ "connId": conn, "bucket": bucket, "name": "x", "size": 2u64 << 30 }),
    )
    .await;
    let err = tab.error(id, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "size");
    id += 1;
    tab.call(id, "nats.obj.uploadStart", json!({ "connId": conn, "bucket": bucket, "name": "x", "size": 1, "headers": [{ "name": "a b", "value": "1" }] }))
        .await;
    let err = tab.error(id, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "headers");
    id += 1;

    // An empty file.
    let empty = call(
        &mut tab,
        id,
        "nats.obj.uploadStart",
        json!({ "connId": conn, "bucket": bucket, "name": "empty", "size": 0 }),
    )
    .await;
    id += 1;
    let empty = call(
        &mut tab,
        id,
        "nats.obj.uploadFinish",
        json!({ "uploadId": empty["uploadId"] }),
    )
    .await;
    id += 1;
    assert_eq!(empty["size"], 0);
    assert_eq!(empty["chunks"], 0);

    call(
        &mut tab,
        id,
        "nats.obj.delete",
        json!({ "connId": conn, "bucket": bucket, "name": "reports/big file.bin" }),
    )
    .await;
    id += 1;
    let list = call(
        &mut tab,
        id,
        "nats.obj.list",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    id += 1;
    let names: Vec<&str> = list["objects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|o| s(&o["name"]))
        .collect();
    assert_eq!(names, ["empty"]);
    tab.confirmed(
        id,
        "nats.obj.delete",
        json!({ "connId": conn, "bucket": bucket, "name": "reports/big file.bin" }),
    )
    .await;
    tab.error(id, Code::NotFound).await;
    id += 1;
    call(
        &mut tab,
        id,
        "nats.obj.buckets.delete",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    id += 1;
    tab.call(
        id,
        "nats.obj.buckets.info",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    tab.error(id, Code::NotFound).await;
}

#[tokio::test]
async fn services_discover_stats_and_ping_the_lab_echo() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let found = call(
        &mut tab,
        3,
        "nats.services.discover",
        json!({ "connId": conn, "timeoutMs": 1000 }),
    )
    .await;
    let echo = found
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["name"] == "echo")
        .unwrap_or_else(|| panic!("the lab's echo service: {found}"));
    assert_eq!(echo["version"], "1.0.0");
    assert_eq!(
        echo["description"],
        "Echoes the request (Mightyconsole lab)"
    );
    let subjects: Vec<&str> = echo["endpoints"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| s(&e["subject"]))
        .collect();
    assert!(
        subjects.contains(&"lab.echo") && subjects.contains(&"lab.echo.upper"),
        "{subjects:?}"
    );
    let id = s(&echo["id"]).to_owned();

    // A request through the service, then its counters.
    call(&mut tab, 4, "nats.core.request", json!({ "connId": conn, "subject": "lab.echo", "headers": [], "payload": { "codec": "utf8", "text": "ping" }, "timeoutMs": 5000 })).await;
    let stats = call(
        &mut tab,
        5,
        "nats.services.stats",
        json!({ "connId": conn, "name": "echo", "id": id, "timeoutMs": 1000 }),
    )
    .await;
    let stats = stats.as_array().unwrap();
    assert_eq!(stats.len(), 1, "{stats:?}");
    let endpoint = stats[0]["endpoints"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["subject"] == "lab.echo")
        .unwrap();
    assert!(endpoint["requests"].as_u64().unwrap() >= 1, "{endpoint}");
    assert!(stats[0]["started"].is_string());

    let pings = call(
        &mut tab,
        6,
        "nats.services.ping",
        json!({ "connId": conn, "name": "echo", "timeoutMs": 1000 }),
    )
    .await;
    let ping = pings
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == id.as_str())
        .unwrap();
    assert!(ping["rttMs"].as_f64().unwrap() >= 0.0);

    // Nobody by that name: an empty answer, quickly (no responders).
    let started = std::time::Instant::now();
    let none = call(
        &mut tab,
        7,
        "nats.services.ping",
        json!({ "connId": conn, "name": "nobody_here", "timeoutMs": 2000 }),
    )
    .await;
    assert_eq!(none, json!([]));
    assert!(
        started.elapsed() < std::time::Duration::from_millis(1500),
        "no responders ends the wait"
    );
    tab.call(
        8,
        "nats.services.stats",
        json!({ "connId": conn, "id": "x" }),
    )
    .await;
    let err = tab.error(8, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "id");
}

fn subjects_of(out: &Value) -> Vec<String> {
    out["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| s(&r["subject"]).to_owned())
        .collect()
}

#[tokio::test]
async fn mapping_tests_on_streams_buckets_and_a_cbor_stream_and_the_counts() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let test = |mapping: Value, extra: Value| {
        let mut input = json!({ "connId": conn, "mapping": mapping });
        for (k, v) in extra.as_object().unwrap() {
            input[k] = v.clone();
        }
        input
    };
    let proto = |pattern: &str| {
        json!({ "id": "t", "target": { "kind": "subject", "pattern": pattern }, "part": "value",
                "codec": "protobuf", "schemaId": "orders", "messageType": "lab.orders.Order" })
    };

    // The lab's Protobuf messages: the last 20 of orders.proto.>, all decoded, oldest first.
    let out = call(
        &mut tab,
        3,
        "nats.schemas.test",
        test(proto("orders.proto.>"), json!({})),
    )
    .await;
    assert_eq!(out["source"], "stream ORDERS", "{out}");
    assert_eq!(
        (out["decoded"].as_u64(), out["failed"].as_u64()),
        (Some(20), Some(0)),
        "{out}"
    );
    assert!(
        subjects_of(&out)
            .iter()
            .all(|s| s.starts_with("orders.proto."))
    );
    let seqs: Vec<u64> = out["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["sequence"].as_u64().unwrap())
        .collect();
    assert!(seqs.windows(2).all(|w| w[0] < w[1]), "{seqs:?}");
    assert!(s(&out["rows"][0]["text"]).contains("\"customer\""), "{out}");

    // orders.>: the newest is the 1.5 MiB JSON message, which is not Protobuf: it fails, shown
    // as hex cut at 400 characters, and names its subject.
    let out = call(
        &mut tab,
        4,
        "nats.schemas.test",
        test(proto("orders.>"), json!({ "limit": 5 })),
    )
    .await;
    assert_eq!(out["rows"].as_array().unwrap().len(), 5, "{out}");
    let last = &out["rows"][4];
    assert_eq!(last["subject"], "orders.large", "{out}");
    assert_eq!(last["codec"], "hex");
    assert!(last["error"].is_string());
    assert!(s(&last["text"]).chars().count() <= 401);

    // A stream, whatever the subject, as JSON: the Protobuf ones fail, the large one decodes.
    let out = call(
        &mut tab,
        5,
        "nats.schemas.test",
        test(json!({ "id": "t", "target": { "kind": "stream", "name": "ORDERS" }, "part": "value", "codec": "json" }), json!({ "limit": 3 })),
    )
    .await;
    assert_eq!(out["source"], "stream ORDERS");
    assert_eq!(
        (out["decoded"].as_u64(), out["failed"].as_u64()),
        (Some(1), Some(2)),
        "{out}"
    );

    // A KV bucket: its puts by key (the deleted key's put is history, the delete marker is not).
    let out = call(
        &mut tab,
        6,
        "nats.schemas.test",
        test(json!({ "id": "t", "target": { "kind": "kvBucket", "bucket": "config" }, "part": "value", "codec": "json" }), json!({})),
    )
    .await;
    assert_eq!(out["source"], "bucket config");
    let keys = subjects_of(&out);
    assert_eq!(
        keys.iter().filter(|k| *k == "feature.checkout").count(),
        3,
        "{out}"
    );
    assert!(
        keys.contains(&"limits.orders".to_owned()) && keys.contains(&"motd".to_owned()),
        "{out}"
    );
    let motd = out["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["subject"] == "motd")
        .unwrap();
    assert!(
        motd["error"].is_string(),
        "\"Welcome to the lab\" is not JSON: {motd}"
    );

    // A pattern no stream stores: nothing to test on, and why.
    let out = call(
        &mut tab,
        7,
        "nats.schemas.test",
        test(proto("lab.core.only.>"), json!({})),
    )
    .await;
    assert_eq!(out["rows"], json!([]));
    assert!(
        s(&out["note"]).contains("No stream stores lab.core.only.>"),
        "{out}"
    );

    // A schema as edited, not saved: its compile errors come back with the failing rows.
    let broken = json!([{ "id": "orders", "name": "orders", "type": "protobuf", "files": [{ "path": "o.proto", "text": "syntax = \"proto3\";\nmessage {" }] }]);
    let out = call(
        &mut tab,
        8,
        "nats.schemas.test",
        test(
            proto("orders.proto.>"),
            json!({ "schemas": broken, "limit": 2 }),
        ),
    )
    .await;
    assert_eq!(out["issues"][0]["file"], "o.proto", "{out}");
    assert_eq!(out["failed"], 2);

    // Keys: NATS has none. Topics: Kafka's.
    tab.call(9, "nats.schemas.test", test(json!({ "id": "t", "target": { "kind": "subject", "pattern": "orders.>" }, "part": "key", "codec": "json" }), json!({}))).await;
    assert_eq!(
        tab.error(9, Code::InvalidArgument).await.details.unwrap()["field"],
        "mapping.part"
    );
    tab.call(10, "nats.schemas.test", test(json!({ "id": "t", "target": { "kind": "topic", "name": "orders" }, "part": "value", "codec": "json" }), json!({}))).await;
    tab.error(10, Code::InvalidArgument).await;

    // CBOR end to end: published through the Composer's codec into a stream of this test, found by
    // the test, then decoded by a saved mapping in a browse, which counts it.
    let (name, prefix) = scratch("cbor");
    let subjects = vec![format!("{prefix}.>")];
    call(
        &mut tab,
        11,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &subjects) }),
    )
    .await;
    let body = r#"{"user":"c-2207","cart":[1009,1010],"exp":1795060000}"#;
    let published = call(
        &mut tab,
        12,
        "nats.core.publish",
        json!({ "connId": conn, "subject": format!("{prefix}.sessions"), "payload": { "codec": "cbor", "text": body } }),
    )
    .await;
    assert!(published["bytes"].as_u64().unwrap() < body.len() as u64);
    let cbor = json!({ "id": "c1", "target": { "kind": "subject", "pattern": format!("{prefix}.>") }, "part": "value", "codec": "cbor" });
    // The stream may take a moment to store the core publish.
    let mut out = Value::Null;
    for attempt in 0..20 {
        out = call(
            &mut tab,
            13 + attempt,
            "nats.schemas.test",
            test(cbor.clone(), json!({})),
        )
        .await;
        if out["decoded"] == 1 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    assert_eq!(out["rows"][0]["text"], body, "{out}");
    assert_eq!(out["source"], format!("stream {name}"));
    // Auto-detect finds CBOR without a mapping as well.
    tab.call(40, "nats.js.streams.browse", json!({ "connId": conn, "streamId": "cbor-1", "stream": name, "start": { "from": "first" }, "follow": false })).await;
    let (batches, _) = read_stream(&mut tab, 40).await;
    assert_eq!(
        column(&batches, "payloadCodec"),
        vec![Some("cbor".to_owned())]
    );
    assert_eq!(column(&batches, "payloadText")[0].as_deref(), Some(body));
    // Saved, the mapping decodes the browse and counts it; the other mapping keeps its place.
    let mut mappings = lab_profile()["mappings"].clone();
    mappings.as_array_mut().unwrap().insert(0, cbor.clone());
    let updated = call(
        &mut tab,
        41,
        "messaging.schemas.update",
        json!({ "connId": conn, "schemas": lab_profile()["schemas"], "mappings": mappings }),
    )
    .await;
    assert_eq!(updated["issues"], json!([]));
    tab.call(42, "nats.js.streams.browse", json!({ "connId": conn, "streamId": "cbor-2", "stream": name, "start": { "from": "first" }, "follow": false })).await;
    let (batches, _) = read_stream(&mut tab, 42).await;
    assert_eq!(
        column(&batches, "payloadCodec"),
        vec![Some("cbor".to_owned())]
    );
    let status = call(
        &mut tab,
        43,
        "messaging.schemas.status",
        json!({ "connId": conn }),
    )
    .await;
    assert_eq!(status["schemas"][0]["id"], "orders", "{status}");
    assert_eq!(status["schemas"][0]["messageTypes"][0], "lab.orders.Order");
    assert_eq!(
        status["mappings"][0],
        json!({ "id": "c1", "count": { "decoded": 1, "failed": 0 } }),
        "{status}"
    );
    assert_eq!(status["mappings"][1]["id"], "m1");
    call(
        &mut tab,
        44,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
}

/// A Confluent-compatible registry on loopback with one Avro subject (the lab has no registry on
/// its NATS profile; the codec crate's `registry_lab` covers Confluent's own). Records the paths.
async fn fake_registry() -> (String, std::sync::Arc<std::sync::Mutex<Vec<String>>>) {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
    const SCHEMA: &str = r#"{"type":"record","name":"Order","namespace":"lab","fields":[{"name":"id","type":"string"},{"name":"amount","type":"long"}]}"#;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let log = seen.clone();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                return;
            };
            let log = log.clone();
            tokio::spawn(async move {
                let mut buf = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
                        match sock.read(&mut chunk).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => buf.extend_from_slice(&chunk[..n]),
                        }
                        continue;
                    };
                    let head = String::from_utf8_lossy(&buf[..end]).into_owned();
                    buf.drain(..end + 4);
                    let path = head
                        .split(' ')
                        .nth(1)
                        .unwrap_or("")
                        .split('?')
                        .next()
                        .unwrap_or("")
                        .to_owned();
                    log.lock().unwrap().push(path.clone());
                    let version = json!({ "subject": "lab-orders-value", "version": 1, "id": 1, "schema": SCHEMA });
                    let (status, body) = match path.as_str() {
                        "/subjects" => (200, json!(["lab-orders-value"])),
                        "/schemas/ids/1" => (200, json!({ "schema": SCHEMA })),
                        "/subjects/lab-orders-value/versions" => (200, json!([1])),
                        "/subjects/lab-orders-value/versions/1"
                        | "/subjects/lab-orders-value/versions/latest" => (200, version),
                        "/mode" => (200, json!({ "mode": "READWRITE" })),
                        "/config" => (200, json!({ "compatibilityLevel": "BACKWARD" })),
                        p if p.starts_with("/schemas/ids/") => (
                            404,
                            json!({ "error_code": 40403, "message": "Schema not found" }),
                        ),
                        _ => (
                            404,
                            json!({ "error_code": 40401, "message": "Subject not found" }),
                        ),
                    };
                    let body = body.to_string();
                    let reply = format!(
                        "HTTP/1.1 {status} X\r\ncontent-type: application/vnd.schemaregistry.v1+json\r\ncontent-length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    if sock.write_all(reply.as_bytes()).await.is_err() {
                        return;
                    }
                }
            });
        }
    });
    (url, seen)
}

#[tokio::test]
async fn a_registry_on_the_profile_decodes_the_wire_format_on_listed_subjects_and_through_mappings()
{
    let (url, seen) = fake_registry().await;
    let (_t, mut tab) = setup().await;
    let (name, prefix) = scratch("registry");

    // Test before saving: the subjects, the mode, the compatibility; a wrong draft names its field.
    let registry =
        json!({ "url": url, "auth": "none", "wireFormatSubjects": [format!("{prefix}.wire.>")] });
    let draft = |registry: Value, secrets: Value| json!({ "tool": "nats", "draft": { "fields": { "schemaRegistry": registry }, "secrets": secrets } });
    let out = call(
        &mut tab,
        2,
        "messaging.registry.test",
        draft(registry.clone(), json!({})),
    )
    .await;
    assert_eq!(
        (
            out["subjects"].as_u64(),
            out["mode"].as_str(),
            out["compatibility"].as_str()
        ),
        (Some(1), Some("READWRITE"), Some("BACKWARD")),
        "{out}"
    );
    tab.call(
        3,
        "messaging.registry.test",
        draft(
            json!({ "url": "https://127.0.0.1:1", "auth": "none" }),
            json!({}),
        ),
    )
    .await;
    assert_eq!(
        tab.error(3, Code::InvalidArgument).await.details.unwrap()["field"],
        "schemaRegistry.tls.caPem"
    );
    tab.call(
        4,
        "messaging.registry.test",
        draft(
            json!({ "url": "http://127.0.0.1:1", "auth": "basic", "username": "u" }),
            json!({ "schemaRegistry.password": "secret-pw" }),
        ),
    )
    .await;
    let refused = tab.error(4, Code::Unavailable).await;
    assert!(!format!("{refused:?}").contains("secret-pw"));

    // Connect with the registry: the wire format is looked for on <prefix>.wire.> only.
    let mut profile = lab_profile();
    profile["schemaRegistry"] = registry.clone();
    let out = connect(&mut tab, 5, profile.clone()).await;
    let conn = s(&out["connId"]).to_owned();
    let status = call(
        &mut tab,
        6,
        "messaging.schemas.status",
        json!({ "connId": conn }),
    )
    .await;
    assert_eq!(
        status["registryUrl"].as_str(),
        Some(url.as_str()),
        "{status}"
    );
    assert_eq!(
        call(
            &mut tab,
            7,
            "messaging.registry.subjects",
            json!({ "connId": conn })
        )
        .await,
        json!(["lab-orders-value"])
    );
    assert_eq!(
        call(
            &mut tab,
            8,
            "messaging.registry.versions",
            json!({ "connId": conn, "subject": "lab-orders-value" })
        )
        .await,
        json!([1])
    );
    call(
        &mut tab,
        9,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &[format!("{prefix}.>")]) }),
    )
    .await;

    // The same wire-format bytes on a listed subject and elsewhere, and raw Avro bytes.
    let order = r#"{"id":"o-1","amount":1990}"#;
    let avro = |wire: &str| json!({ "codec": "avro", "text": order, "schema": { "registry": { "id": 1 } }, "wireFormat": wire });
    for (id, subject, payload) in [
        (10, format!("{prefix}.wire.a"), avro("confluent")),
        (11, format!("{prefix}.other"), avro("confluent")),
        (12, format!("{prefix}.raw"), avro("none")),
    ] {
        call(
            &mut tab,
            id,
            "nats.core.publish",
            json!({ "connId": conn, "subject": subject, "payload": payload }),
        )
        .await;
    }
    let ids_before = seen
        .lock()
        .unwrap()
        .iter()
        .filter(|p| p.starts_with("/schemas/ids/"))
        .count();
    // The stream may take a moment to store the core publishes.
    let mut batches = Vec::new();
    for attempt in 0..20u32 {
        let id = 13 + attempt;
        tab.call(id, "nats.js.streams.browse", json!({ "connId": conn, "streamId": format!("reg-1-{attempt}"), "stream": name, "start": { "from": "first" }, "follow": false })).await;
        batches = read_stream(&mut tab, id).await.0;
        if column(&batches, "payloadCodec").len() == 3 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    let codecs = column(&batches, "payloadCodec");
    assert_eq!(
        codecs[0].as_deref(),
        Some("avro"),
        "a listed subject: {codecs:?}"
    );
    assert_eq!(column(&batches, "payloadText")[0].as_deref(), Some(order));
    assert_ne!(
        codecs[1].as_deref(),
        Some("avro"),
        "elsewhere a zero byte is not a schema id: {codecs:?}"
    );
    assert_ne!(codecs[2].as_deref(), Some("avro"));
    // The id was fetched once (at publish) and cached: browsing asked for nothing more.
    assert_eq!(
        seen.lock()
            .unwrap()
            .iter()
            .filter(|p| p.starts_with("/schemas/ids/"))
            .count(),
        ids_before
    );

    // A mapping to the registry subject decodes the raw bytes; tested before saving.
    let raw = json!({ "id": "r1", "target": { "kind": "subject", "pattern": format!("{prefix}.raw") }, "part": "value",
                      "codec": "avro", "registry": { "subject": "lab-orders-value", "version": "latest" } });
    let out = call(
        &mut tab,
        40,
        "nats.schemas.test",
        json!({ "connId": conn, "mapping": raw }),
    )
    .await;
    assert_eq!(
        (out["decoded"].as_u64(), out["failed"].as_u64()),
        (Some(1), Some(0)),
        "{out}"
    );
    assert_eq!(out["rows"][0]["text"], order);
    // The id in each message: a `confluent` mapping without a schema on the other subject.
    let by_id = json!({ "id": "w1", "target": { "kind": "subject", "pattern": format!("{prefix}.other") }, "part": "value", "codec": "avro", "wireFormat": "confluent" });
    let out = call(
        &mut tab,
        41,
        "nats.schemas.test",
        json!({ "connId": conn, "mapping": by_id }),
    )
    .await;
    assert_eq!(out["rows"][0]["text"], order, "{out}");
    // A subject the registry does not know: the reason, per row.
    let missing = json!({ "id": "x", "target": { "kind": "subject", "pattern": format!("{prefix}.raw") }, "part": "value", "codec": "avro", "registry": { "subject": "nope-value", "version": 1 } });
    let out = call(
        &mut tab,
        42,
        "nats.schemas.test",
        json!({ "connId": conn, "mapping": missing }),
    )
    .await;
    assert!(
        s(&out["rows"][0]["error"]).contains("Subject not found"),
        "{out}"
    );

    // Saved, both mappings decode the browse and count.
    let mut mappings = lab_profile()["mappings"].clone();
    mappings
        .as_array_mut()
        .unwrap()
        .splice(0..0, [raw.clone(), by_id.clone()]);
    call(
        &mut tab,
        43,
        "messaging.schemas.update",
        json!({ "connId": conn, "schemas": lab_profile()["schemas"], "mappings": mappings }),
    )
    .await;
    tab.call(44, "nats.js.streams.browse", json!({ "connId": conn, "streamId": "reg-2", "stream": name, "start": { "from": "first" }, "follow": false })).await;
    let (batches, _) = read_stream(&mut tab, 44).await;
    assert_eq!(
        column(&batches, "payloadCodec"),
        vec![Some("avro".to_owned()); 3]
    );
    let status = call(
        &mut tab,
        45,
        "messaging.schemas.status",
        json!({ "connId": conn }),
    )
    .await;
    assert_eq!(
        status["mappings"][0],
        json!({ "id": "r1", "count": { "decoded": 1, "failed": 0 } }),
        "{status}"
    );
    assert_eq!(
        status["mappings"][1],
        json!({ "id": "w1", "count": { "decoded": 1, "failed": 0 } }),
        "{status}"
    );
    assert_eq!(
        status["registryUrl"].as_str(),
        Some(url.as_str()),
        "the update keeps the registry"
    );

    // Removed from the stored profile, then from the connection (`messaging.registry.set`
    // rebuilds it from the profile): the mappings that need it say so; the counts stay.
    let pid = tab.stored_connect("nats", &profile).await;
    let stored = call(&mut tab, 90, "profiles.get", json!({ "id": pid })).await;
    let mut fields = stored["fields"].clone();
    fields.as_object_mut().unwrap().remove("schemaRegistry");
    call(
        &mut tab,
        91,
        "profiles.update",
        json!({ "id": pid, "etag": stored["etag"], "fields": fields }),
    )
    .await;
    call(
        &mut tab,
        46,
        "messaging.registry.set",
        json!({ "connId": conn }),
    )
    .await;
    let status = call(
        &mut tab,
        47,
        "messaging.schemas.status",
        json!({ "connId": conn }),
    )
    .await;
    assert!(status.get("registryUrl").is_none(), "{status}");
    assert_eq!(status["mappings"][0]["count"]["decoded"], 1);
    let out = call(
        &mut tab,
        48,
        "nats.schemas.test",
        json!({ "connId": conn, "mapping": raw }),
    )
    .await;
    assert!(
        s(&out["rows"][0]["error"]).contains("no Schema Registry"),
        "{out}"
    );
    tab.call(49, "messaging.registry.subjects", json!({ "connId": conn }))
        .await;
    tab.error(49, Code::InvalidArgument).await;
    call(
        &mut tab,
        50,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
}

/// DOC-25 §6, Audit (TSK-137): a connect, a write, a destroy and a download (a sensitive read)
/// on the lab's NATS each leave their entries in the durable log, which verifies and holds no
/// credential and no object bytes.
#[tokio::test]
async fn a_connect_a_write_a_destroy_and_a_download_are_recorded_in_the_audit_log() {
    use audit_jsonl::{read_records, verify};
    use mightyconsole_server::StartOptions;
    use mightyconsole_server::audit::log_path;
    use security_types::{AuditDecision, Outcome, Risk};

    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    let profile = lab_profile();
    let password = s(&profile["password"]).to_owned();
    let out = connect(&mut tab, 2, profile).await;
    let conn = s(&out["connId"]).to_owned();
    let bucket = format!("mc_audit_{}", std::process::id());
    call(
        &mut tab,
        3,
        "nats.kv.buckets.create",
        json!({ "connId": conn, "config": { "bucket": bucket, "history": 1, "storage": "memory", "replicas": 1, "compression": false } }),
    )
    .await;
    call(
        &mut tab,
        4,
        "nats.kv.buckets.delete",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    tab.call(
        5,
        "nats.obj.get",
        json!({ "connId": conn, "bucket": "files", "name": "readme.txt" }),
    )
    .await;
    let (bytes, _) = download(&mut tab, 5).await;
    assert_eq!(bytes.len(), 32);
    // An ordinary read is not recorded.
    call(
        &mut tab,
        6,
        "nats.obj.info",
        json!({ "connId": conn, "bucket": "files", "name": "readme.txt" }),
    )
    .await;
    tab.disconnect().await;
    t.server.shutdown().await.unwrap();

    let report = verify(&path).expect("the log verifies");
    assert!(report.unfinished.is_empty(), "{:?}", report.unfinished);
    let records = read_records(&path).unwrap();
    let done = |name: &str| {
        records
            .iter()
            .map(|r| &r.entry)
            .find(|e| e.action.name == name && e.outcome == Outcome::Success)
            .unwrap_or_else(|| panic!("no completed {name} in the log"))
    };
    assert_eq!(done("nats.connect").risk, Risk::Read);
    assert_eq!(done("nats.kv.buckets.create").risk, Risk::Write);
    assert_eq!(done("nats.kv.buckets.delete").risk, Risk::Destructive);
    assert_eq!(done("nats.obj.get").risk, Risk::Read);
    for name in ["nats.connect", "nats.kv.buckets.delete", "nats.obj.get"] {
        let admission = records
            .iter()
            .map(|r| &r.entry)
            .find(|e| e.action.name == name && e.outcome == Outcome::Started)
            .unwrap_or_else(|| panic!("no admission for {name}"));
        assert_eq!(admission.decision, AuditDecision::Allow);
        assert!(!admission.principal_chain.is_empty());
    }
    assert!(
        !records
            .iter()
            .any(|r| r.entry.action.name == "nats.obj.info"),
        "an ordinary read is not recorded"
    );
    // The destroy was refused first with its approval id, then confirmed (DOC-25 §3.3.6).
    let refused = records
        .iter()
        .map(|r| &r.entry)
        .find(|e| {
            e.action.name == "nats.kv.buckets.delete" && e.decision == AuditDecision::NeedsApproval
        })
        .expect("the destroy's refusal");
    assert!(refused.approval_id.is_some());
    done("app.confirmations.confirm");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains(&password), "a credential reached the log");
}

/// The filter's throughput on the lab's ORDERS stream (TSK-143): messages per second of a browse
/// from the first message with a simple jq filter, best of 30 runs. It measures, it does not
/// check; run it by hand with `--ignored --nocapture`. The numbers are on the TSK-143 page.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "measures throughput; run by hand with --ignored --nocapture"]
async fn filter_throughput_on_orders() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let mut id = 100;
    for (name, filter) in [
        ("no filter", Value::Null),
        (
            "jq .subject | endswith(\"created\")",
            json!({ "jq": ".subject | endswith(\"created\")" }),
        ),
        (
            "jq .value.amount > 50",
            json!({ "jq": ".value.amount > 50" }),
        ),
    ] {
        let mut best = 0f64;
        let mut scanned = 0;
        for _ in 0..30 {
            id += 1;
            let mut input = json!({ "connId": conn, "streamId": format!("t{id}"), "stream": "ORDERS", "start": { "from": "first" }, "follow": false, "maxScan": 0 });
            if !filter.is_null() {
                input["filter"] = filter.clone();
            }
            let started = std::time::Instant::now();
            tab.call(id, "nats.js.streams.browse", input).await;
            let (_, summary) = read_stream(&mut tab, id).await;
            let took = started.elapsed();
            scanned = summary["scanned"].as_u64().unwrap();
            best = best.max(scanned as f64 / took.as_secs_f64());
        }
        println!("{name:<40} {best:>10.0} messages/s (best of 30, {scanned} messages)");
    }
}

/// TSK-139 (DOC-25 §3.4.7): a stored profile connects with the secrets the server opens; Test
/// connection uses a draft's secrets once, and the stored ones only on the same target.
#[tokio::test]
async fn a_stored_profile_connects_with_its_secrets_and_a_draft_is_tested_once() {
    let (_t, mut tab) = setup().await;
    let c = creds();
    let password = tab
        .store_profile(
            "nats",
            "lab password",
            json!({ "servers": [c["url"]], "auth": "userPassword", "user": c["user"] }),
            json!({ "password": c["password"] }),
        )
        .await;
    tab.call(11, "nats.connect", json!({ "profileId": password }))
        .await;
    assert_eq!(tab.result(11).await["server"]["serverName"], "lab");
    // An nkey seed over TLS with the lab CA, and a .creds file: secrets the server keeps.
    let nkey = tab
        .store_profile(
            "nats",
            "lab nkey",
            json!({ "servers": ["tls://127.0.0.1:4222"], "auth": "nkey", "tls": { "enabled": true, "caPem": file(s(&c["caFile"])) } }),
            json!({ "nkeySeed": file(s(&c["nkeySeedFile"])).trim() }),
        )
        .await;
    tab.call(12, "nats.connect", json!({ "profileId": nkey }))
        .await;
    let conn = s(&tab.result(12).await["connId"]).to_owned();
    let info = call(&mut tab, 13, "nats.server.info", json!({ "connId": conn })).await;
    assert_eq!(info["connection"]["auth"], "nkey");
    let jwt = tab
        .store_profile(
            "nats",
            "lab creds",
            json!({ "servers": [c["credsUrl"]], "auth": "creds" }),
            json!({ "creds": file(s(&c["credsFile"])) }),
        )
        .await;
    tab.call(14, "nats.connect", json!({ "profileId": jwt }))
        .await;
    assert_eq!(tab.result(14).await["server"]["serverName"], "lab-jwt");

    // Test connection: a wrong draft password is Auth; an empty one takes the stored one.
    let draft = |servers: &Value, typed: Value| json!({ "draft": { "fields": { "servers": [servers], "auth": "userPassword", "user": c["user"] }, "secrets": typed }, "basedOn": password });
    tab.call(
        15,
        "nats.test",
        draft(&c["url"], json!({ "password": "wrong" })),
    )
    .await;
    tab.error(15, Code::Unauthenticated).await;
    tab.call(16, "nats.test", draft(&c["url"], json!({}))).await;
    tab.result(16).await;
    // Pointed at another server, the draft gets no stored password: nothing is sent.
    tab.call(17, "nats.test", draft(&c["tokenUrl"], json!({})))
        .await;
    let err = tab.error(17, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "password");
}

#[tokio::test]
async fn edit_a_kv_bucket_and_an_object_store_seal_rename_link_and_watch() {
    use base64::Engine as _;
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let pid = std::process::id();

    // A KV bucket: history, TTL and description change; the storage does not; a TTL on each key
    // turns on and not off again.
    let kv = format!("mc_labtest_edit_{pid}");
    let kv_form = |history: u64, marker: Value| {
        let mut f = json!({ "bucket": kv, "description": "first", "history": history, "storage": "memory", "replicas": 1, "compression": false, "ttlMs": 3_600_000 });
        if !marker.is_null() {
            f["limitMarkersMs"] = marker;
        }
        f
    };
    call(
        &mut tab,
        3,
        "nats.kv.buckets.create",
        json!({ "connId": conn, "config": kv_form(2, Value::Null) }),
    )
    .await;
    let mut form = kv_form(5, Value::Null);
    form["description"] = json!("second");
    form["ttlMs"] = Value::Null;
    let updated = call(
        &mut tab,
        4,
        "nats.kv.buckets.update",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    assert_eq!(updated["history"], 5, "{updated}");
    assert_eq!(updated["description"], "second");
    assert!(updated["ttlMs"].is_null(), "{updated}");
    let mut other = form.clone();
    other["storage"] = json!("file");
    tab.call(
        5,
        "nats.kv.buckets.update",
        json!({ "connId": conn, "config": other }),
    )
    .await;
    let err = tab.error(5, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "storage");
    let mut markers = form.clone();
    markers["limitMarkersMs"] = json!(5000);
    let on = call(
        &mut tab,
        6,
        "nats.kv.buckets.update",
        json!({ "connId": conn, "config": markers }),
    )
    .await;
    assert_eq!(on["allowTtl"], true, "{on}");
    assert_eq!(on["limitMarkersMs"], 5000);
    tab.call(
        7,
        "nats.kv.buckets.update",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    let err = tab.error(7, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "limitMarkersMs");
    let mut gone = form.clone();
    gone["bucket"] = json!(format!("mc_labtest_nope_{pid}"));
    tab.call(
        8,
        "nats.kv.buckets.update",
        json!({ "connId": conn, "config": gone }),
    )
    .await;
    tab.error(8, Code::NotFound).await;
    call(
        &mut tab,
        9,
        "nats.kv.buckets.delete",
        json!({ "connId": conn, "bucket": kv }),
    )
    .await;

    // An object store with two objects.
    let bucket = format!("mc_labtest_objedit_{pid}");
    call(
        &mut tab,
        10,
        "nats.obj.buckets.create",
        json!({ "connId": conn, "config": { "bucket": bucket, "storage": "memory", "replicas": 1, "compression": false } }),
    )
    .await;
    let updated = call(
        &mut tab,
        11,
        "nats.obj.buckets.update",
        json!({ "connId": conn, "config": { "bucket": bucket, "description": "edited", "ttlMs": 3_600_000, "storage": "memory", "replicas": 1, "compression": false } }),
    )
    .await;
    assert_eq!(updated["description"], "edited", "{updated}");
    assert_eq!(updated["ttlMs"], 3_600_000);
    let mut id = 12;
    for name in ["a.txt", "taken.txt"] {
        let started = call(
            &mut tab,
            id,
            "nats.obj.uploadStart",
            json!({ "connId": conn, "bucket": bucket, "name": name, "size": 5 }),
        )
        .await;
        let upload = s(&started["uploadId"]).to_owned();
        let data = base64::engine::general_purpose::STANDARD.encode(b"hello");
        call(
            &mut tab,
            id + 1,
            "nats.obj.uploadPart",
            json!({ "uploadId": upload, "index": 0, "data": data }),
        )
        .await;
        call(
            &mut tab,
            id + 2,
            "nats.obj.uploadFinish",
            json!({ "uploadId": upload }),
        )
        .await;
        id += 3;
    }

    // Metadata: a new name, a description and headers; the bytes stay. A name in use is refused.
    let renamed = call(
        &mut tab,
        id,
        "nats.obj.updateMetadata",
        json!({ "connId": conn, "bucket": bucket, "name": "a.txt", "newName": "b.txt", "description": "renamed", "headers": [{ "name": "X-Owner", "value": "ops" }] }),
    )
    .await;
    id += 1;
    assert_eq!(renamed["name"], "b.txt", "{renamed}");
    assert_eq!(renamed["description"], "renamed");
    assert_eq!(renamed["headers"][0]["name"], "X-Owner");
    assert_eq!(renamed["size"], 5);
    tab.call(
        id,
        "nats.obj.info",
        json!({ "connId": conn, "bucket": bucket, "name": "a.txt" }),
    )
    .await;
    tab.error(id, Code::NotFound).await;
    id += 1;
    tab.call(
        id,
        "nats.obj.updateMetadata",
        json!({ "connId": conn, "bucket": bucket, "name": "b.txt", "newName": "taken.txt", "headers": [] }),
    )
    .await;
    let err = tab.error(id, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "newName");
    id += 1;

    // Links: to an object and to a whole bucket; a name of a real object is refused; a link to a
    // link is refused.
    let link = call(
        &mut tab,
        id,
        "nats.obj.addLink",
        json!({ "connId": conn, "bucket": bucket, "name": "latest", "targetBucket": bucket, "targetName": "b.txt" }),
    )
    .await;
    id += 1;
    assert_eq!(link["link"]["name"], "b.txt", "{link}");
    let whole = call(
        &mut tab,
        id,
        "nats.obj.addLink",
        json!({ "connId": conn, "bucket": bucket, "name": "everything", "targetBucket": bucket }),
    )
    .await;
    id += 1;
    assert_eq!(whole["link"]["bucket"], bucket.as_str());
    assert!(whole["link"]["name"].is_null(), "{whole}");
    tab.call(
        id,
        "nats.obj.addLink",
        json!({ "connId": conn, "bucket": bucket, "name": "b.txt", "targetBucket": bucket, "targetName": "taken.txt" }),
    )
    .await;
    let err = tab.error(id, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "name");
    id += 1;
    tab.call(
        id,
        "nats.obj.addLink",
        json!({ "connId": conn, "bucket": bucket, "name": "again", "targetBucket": bucket, "targetName": "latest" }),
    )
    .await;
    let err = tab.error(id, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "targetName");
    id += 1;

    // Watch: the current objects first, ending after the limit.
    tab.call(
        id,
        "nats.obj.watch",
        json!({ "connId": conn, "streamId": "ow", "bucket": bucket, "includeCurrent": true, "limit": 4 }),
    )
    .await;
    let (batches, _) = read_stream(&mut tab, id).await;
    id += 1;
    let mut names = column(&batches, "subject");
    names.sort();
    assert_eq!(
        names,
        [
            Some("b.txt".into()),
            Some("everything".into()),
            Some("latest".into()),
            Some("taken.txt".into())
        ]
    );

    // Seal: one way. Reads work; changes are refused; sealing twice is fine; unsealing is not
    // offered (NATS refuses it).
    let sealed = call(
        &mut tab,
        id,
        "nats.obj.buckets.seal",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    id += 1;
    assert_eq!(sealed["sealed"], true, "{sealed}");
    call(
        &mut tab,
        id,
        "nats.obj.buckets.seal",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    id += 1;
    let listed = call(
        &mut tab,
        id,
        "nats.obj.list",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
    id += 1;
    assert_eq!(listed["objects"].as_array().unwrap().len(), 4);
    tab.call(
        id,
        "nats.obj.updateMetadata",
        json!({ "connId": conn, "bucket": bucket, "name": "b.txt", "description": "late", "headers": [] }),
    )
    .await;
    tab.error(id, Code::InvalidArgument).await;
    id += 1;
    tab.call(
        id,
        "nats.obj.buckets.update",
        json!({ "connId": conn, "config": { "bucket": bucket, "ttlMs": 1000, "storage": "memory", "replicas": 1, "compression": false } }),
    )
    .await;
    tab.error(id, Code::InvalidArgument).await;
    id += 1;
    call(
        &mut tab,
        id,
        "nats.obj.buckets.delete",
        json!({ "connId": conn, "bucket": bucket }),
    )
    .await;
}

/// TSK-257: the settings the form used to hide go to the server, come back and can be cleared.
#[tokio::test]
async fn stream_hidden_settings_are_set_kept_and_cleared() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (name, prefix) = scratch("hidden");
    let subjects = vec![format!("{prefix}.>")];

    let mut form = stream_form(&name, &subjects);
    form["metadata"] = json!({ "team": "orders" });
    form["subjectTransform"] =
        json!({ "source": format!("{prefix}.v1.>"), "destination": format!("{prefix}.v2.>") });
    form["republish"] = json!({ "source": format!("{prefix}.>"), "destination": format!("{prefix}-copy.>"), "headersOnly": true });
    form["consumerInactiveThresholdMs"] = json!(3_600_000);
    form["consumerMaxAckPending"] = json!(500);
    form["firstSequence"] = json!(100);
    let created = call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    let config = &created["config"];
    for key in [
        "subjectTransform",
        "republish",
        "consumerInactiveThresholdMs",
        "consumerMaxAckPending",
        "firstSequence",
    ] {
        assert_eq!(config[key], form[key], "{key}: {created}");
    }
    assert_eq!(config["metadata"]["team"], "orders", "{created}");

    // A consumer above the stream's limit is refused on its own field.
    tab.call(
        4,
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": name, "config": { "name": "greedy", "durable": true, "filterSubjects": [], "deliver": "all", "ackPolicy": "explicit", "ackWaitMs": 30000, "maxDeliver": 5, "maxAckPending": 1000, "replay": "instant", "headersOnly": false } }),
    )
    .await;
    let err = tab.error(4, Code::InvalidArgument).await;
    let details = err.details.unwrap();
    assert_eq!(details["field"], "maxAckPending", "{details}");
    let said = details["message"].as_str().unwrap_or(&err.message);
    assert!(said.contains("exceeds system limit of 500"), "{said}");

    tab.call(
        9,
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": name, "config": { "name": "idle", "durable": true, "filterSubjects": [], "deliver": "all", "ackPolicy": "explicit", "ackWaitMs": 30000, "maxDeliver": 5, "inactiveThresholdMs": 7_200_000, "replay": "instant", "headersOnly": false } }),
    )
    .await;
    let err = tab.error(9, Code::InvalidArgument).await;
    let details = err.details.unwrap();
    assert_eq!(details["field"], "inactiveThresholdMs", "{details}");
    let said = details["message"].as_str().unwrap_or(&err.message);
    assert!(said.contains("exceeds system limit of 1h0m0s"), "{said}");

    // A first sequence on update is accepted and ignored; what the form drops is cleared.
    let mut bare = stream_form(&name, &subjects);
    bare["firstSequence"] = json!(7);
    let updated = call(
        &mut tab,
        5,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": bare }),
    )
    .await;
    let config = &updated["config"];
    assert_eq!(config["firstSequence"], 100, "{updated}");
    for key in [
        "subjectTransform",
        "republish",
        "placement",
        "consumerInactiveThresholdMs",
        "consumerMaxAckPending",
    ] {
        assert!(config.get(key).is_none(), "{key}: {updated}");
    }
    assert!(config["metadata"].get("team").is_none(), "{updated}");

    // One server without a cluster keeps a placement it does not act on; it can be taken away.
    let mut placed = stream_form(&name, &subjects);
    placed["placement"] = json!({ "cluster": "edge", "tags": ["ssd"] });
    let updated = call(
        &mut tab,
        6,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": placed }),
    )
    .await;
    assert_eq!(
        updated["config"]["placement"], placed["placement"],
        "{updated}"
    );
    let updated = call(
        &mut tab,
        8,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": stream_form(&name, &subjects) }),
    )
    .await;
    assert!(updated["config"].get("placement").is_none(), "{updated}");

    // An empty transform source too.
    let mut every = stream_form(&name, &subjects);
    every["subjectTransform"] = json!({ "source": "", "destination": format!("{prefix}.t.>") });
    let updated = call(
        &mut tab,
        11,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": every }),
    )
    .await;
    assert_eq!(
        updated["config"]["subjectTransform"], every["subjectTransform"],
        "{updated}"
    );

    // The form's empty source means every subject.
    let mut all = stream_form(&name, &subjects);
    all["republish"] =
        json!({ "source": "", "destination": format!("{prefix}-all.>"), "headersOnly": false });
    let updated = call(
        &mut tab,
        10,
        "nats.js.streams.update",
        json!({ "connId": conn, "config": all }),
    )
    .await;
    assert_eq!(
        updated["config"]["republish"]["destination"], all["republish"]["destination"],
        "{updated}"
    );

    call(
        &mut tab,
        7,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
}

/// One pull of a priority group: the status the server answers with, or the pin id of the message.
async fn group_pull(nc: &async_nats::Client, stream: &str, name: &str, group: &str) -> String {
    use futures_util::StreamExt as _;
    let inbox = nc.new_inbox();
    let mut replies = nc.subscribe(inbox.clone()).await.unwrap();
    let body = json!({ "batch": 1, "expires": 1_000_000_000_u64, "group": group });
    nc.publish_with_reply(
        format!("$JS.API.CONSUMER.MSG.NEXT.{stream}.{name}"),
        inbox,
        body.to_string().into(),
    )
    .await
    .unwrap();
    let reply = tokio::time::timeout(std::time::Duration::from_secs(5), replies.next())
        .await
        .expect("the pull is answered")
        .unwrap();
    match reply.status {
        Some(status) => status.as_u16().to_string(),
        None => reply
            .headers
            .and_then(|h| h.get("Nats-Pin-Id").map(|v| v.as_str().to_owned()))
            .expect("a pinned message carries its pin id"),
    }
}

#[tokio::test]
async fn a_pinned_client_keeps_a_group_until_unpin_moves_the_pin() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (stream, subject) = scratch("PIN");
    let c = creds();
    let nc = async_nats::ConnectOptions::with_user_and_password(
        s(&c["user"]).into(),
        s(&c["password"]).into(),
    )
    .connect(s(&c["url"]))
    .await
    .unwrap();
    let js = async_nats::jetstream::new(nc.clone());
    js.create_stream(async_nats::jetstream::stream::Config {
        name: stream.clone(),
        subjects: vec![subject.clone()],
        ..Default::default()
    })
    .await
    .unwrap();
    for _ in 0..5 {
        js.publish(subject.clone(), "job".into())
            .await
            .unwrap()
            .await
            .unwrap();
    }
    let name = "workers";
    let config = json!({
        "name": name, "durable": true, "filterSubjects": [], "deliver": "all",
        "ackPolicy": "explicit", "ackWaitMs": 30000, "replay": "instant", "headersOnly": false,
        "priorityPolicy": "pinnedClient", "priorityGroups": ["jobs"], "priorityTimeoutMs": 60000
    });
    let made = call(
        &mut tab,
        3,
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": stream, "config": config }),
    )
    .await;
    assert_eq!(made["config"]["priorityPolicy"], "pinnedClient", "{made}");
    assert_eq!(made["config"]["priorityGroups"], json!(["jobs"]));
    assert_eq!(made["config"]["priorityTimeoutMs"], 60000);
    assert_eq!(made["priorityGroups"], json!([{ "group": "jobs" }]));

    let first = group_pull(&nc, &stream, name, "jobs").await;
    let target = json!({ "connId": conn, "stream": stream, "consumer": name });
    let info = call(&mut tab, 4, "nats.js.consumers.info", target.clone()).await;
    assert_eq!(info["priorityGroups"][0]["pinnedClientId"], first, "{info}");
    assert!(info["priorityGroups"][0]["pinnedSinceUs"].as_i64().unwrap() > 0);
    // Another pull of the group waits while the first client holds the pin.
    assert_eq!(group_pull(&nc, &stream, name, "jobs").await, "408");

    let mut unpin = target.clone();
    unpin["group"] = json!("nope");
    tab.call(5, "nats.js.consumers.unpin", unpin.clone()).await;
    tab.error(5, Code::InvalidArgument).await;
    unpin["group"] = json!("jobs");
    let after = call(&mut tab, 6, "nats.js.consumers.unpin", unpin).await;
    assert_eq!(
        after["priorityGroups"],
        json!([{ "group": "jobs" }]),
        "{after}"
    );
    let second = group_pull(&nc, &stream, name, "jobs").await;
    assert_ne!(second, first, "the pin moved to the next pull");
    let info = call(&mut tab, 7, "nats.js.consumers.info", target.clone()).await;
    assert_eq!(info["priorityGroups"][0]["pinnedClientId"], second);

    // The server keeps one pin per consumer, whatever the group, and reports the first group
    // only: the screens say so (DOC-21 Open question 155). A change here changes their words.
    let update = |config: &Value| json!({ "connId": conn, "stream": stream, "config": config });
    let mut config = made["config"].clone();
    config["priorityGroups"] = json!(["jobs", "batch"]);
    let two = call(&mut tab, 8, "nats.js.consumers.update", update(&config)).await;
    assert_eq!(two["config"]["priorityGroups"], json!(["jobs", "batch"]));
    assert_eq!(two["priorityGroups"].as_array().unwrap().len(), 1, "{two}");
    assert_eq!(group_pull(&nc, &stream, name, "batch").await, "408");

    // An edit sends what the form says: no policy takes the groups away.
    let map = config.as_object_mut().unwrap();
    for key in ["priorityPolicy", "priorityGroups", "priorityTimeoutMs"] {
        map.remove(key);
    }
    let none = call(&mut tab, 9, "nats.js.consumers.update", update(&config)).await;
    assert!(none["config"]["priorityPolicy"].is_null(), "{none}");
    assert!(none["priorityGroups"].is_null(), "{none}");

    let mut push = made["config"].clone();
    push["name"] = json!("pushed");
    push["deliverSubject"] = json!(format!("{subject}.deliver"));
    tab.call(
        10,
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": stream, "config": push }),
    )
    .await;
    let err = tab.error(10, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "priorityPolicy");

    js.delete_stream(&stream).await.unwrap();
}

#[tokio::test]
async fn a_consumer_starts_again_at_the_ack_floor_a_sequence_or_the_end() {
    use async_nats::jetstream::consumer::pull;
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (stream, subject) = scratch("RST");
    let c = creds();
    let nc = async_nats::ConnectOptions::with_user_and_password(
        s(&c["user"]).into(),
        s(&c["password"]).into(),
    )
    .connect(s(&c["url"]))
    .await
    .unwrap();
    let js = async_nats::jetstream::new(nc.clone());
    js.create_stream(async_nats::jetstream::stream::Config {
        name: stream.clone(),
        subjects: vec![subject.clone()],
        ..Default::default()
    })
    .await
    .unwrap();
    for _ in 0..10 {
        js.publish(subject.clone(), "m".into())
            .await
            .unwrap()
            .await
            .unwrap();
    }
    let config = |name: &str, deliver: Value| {
        json!({
            "name": name, "durable": true, "filterSubjects": [], "deliver": deliver,
            "ackPolicy": "explicit", "ackWaitMs": 30000, "replay": "instant", "headersOnly": false
        })
    };
    let mut tab_id = 3;
    let mut id = || {
        tab_id += 1;
        tab_id
    };
    let mut config_of = config("billing", json!("all"));
    call(
        &mut tab,
        id(),
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": stream, "config": config_of }),
    )
    .await;
    // Delivered 5, acknowledged the first 3.
    let consumer = js
        .get_stream(&stream)
        .await
        .unwrap()
        .get_consumer::<pull::Config>("billing")
        .await
        .unwrap();
    let mut batch = consumer.fetch().max_messages(5).messages().await.unwrap();
    let mut n = 0;
    while let Some(Ok(m)) = futures_util::StreamExt::next(&mut batch).await {
        n += 1;
        if n <= 3 {
            m.double_ack().await.unwrap();
        }
        if n == 5 {
            break;
        }
    }
    let target = json!({ "connId": conn, "stream": stream, "consumer": "billing" });
    let info = call(&mut tab, id(), "nats.js.consumers.info", target.clone()).await;
    assert_eq!(info["ackFloor"]["stream"], 3, "{info}");
    assert_eq!(info["delivered"]["stream"], 5, "{info}");
    assert_eq!(info["numAckPending"], 2, "{info}");
    // A pause stays through a reset (the dialog says so).
    let until = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_micros() as i64
        + 600_000_000;
    let mut pause = target.clone();
    pause["untilUs"] = json!(until);
    call(&mut tab, id(), "nats.js.consumers.pause", pause).await;

    let reset = |to: &str, sequence: Option<u64>| {
        let mut v = target.clone();
        v["to"] = json!(to);
        if let Some(n) = sequence {
            v["sequence"] = json!(n);
        }
        v
    };
    // Back to the ack floor: what was delivered and not acknowledged comes again.
    let out = call(
        &mut tab,
        id(),
        "nats.js.consumers.reset",
        reset("ackFloor", None),
    )
    .await;
    assert_eq!(out["resetSeq"], 4, "{out}");
    assert_eq!(out["consumer"]["ackFloor"]["stream"], 3, "{out}");
    assert_eq!(out["consumer"]["delivered"]["consumer"], 0, "{out}");
    assert_eq!(out["consumer"]["numAckPending"], 0, "{out}");
    assert_eq!(out["consumer"]["numPending"], 7, "{out}");
    assert_eq!(out["consumer"]["paused"], true, "{out}");
    // A sequence is the next message delivered.
    let out = call(
        &mut tab,
        id(),
        "nats.js.consumers.reset",
        reset("sequence", Some(8)),
    )
    .await;
    assert_eq!(out["resetSeq"], 8, "{out}");
    assert_eq!(out["consumer"]["numPending"], 3, "{out}");
    // The end: the last sequence plus one.
    let out = call(
        &mut tab,
        id(),
        "nats.js.consumers.reset",
        reset("end", None),
    )
    .await;
    assert_eq!(out["resetSeq"], 11, "{out}");
    assert_eq!(out["consumer"]["numPending"], 0, "{out}");
    // A sequence is from 1; a missing consumer is NotFound.
    let id1 = id();
    tab.confirmed(id1, "nats.js.consumers.reset", reset("sequence", Some(0)))
        .await;
    tab.error(id1, Code::InvalidArgument).await;
    let mut missing = reset("ackFloor", None);
    missing["consumer"] = json!("nobody");
    let id2 = id();
    tab.confirmed(id2, "nats.js.consumers.reset", missing).await;
    tab.error(id2, Code::NotFound).await;

    // The server refuses a sequence for "new" and one below the start sequence (10204), and the
    // refusal keeps its reason on `sequence`.
    config_of = config("fresh", json!("new"));
    call(
        &mut tab,
        id(),
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": stream, "config": config_of }),
    )
    .await;
    let mut fresh = reset("sequence", Some(3));
    fresh["consumer"] = json!("fresh");
    let id3 = id();
    tab.confirmed(id3, "nats.js.consumers.reset", fresh).await;
    let err = tab.error(id3, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "sequence");
    assert!(err.message.contains("invalid reset"), "{}", err.message);
    config_of = config("late", json!("byStartSequence"));
    config_of["startSequence"] = json!(5);
    call(
        &mut tab,
        id(),
        "nats.js.consumers.create",
        json!({ "connId": conn, "stream": stream, "config": config_of }),
    )
    .await;
    let mut late = reset("sequence", Some(3));
    late["consumer"] = json!("late");
    let id4 = id();
    tab.confirmed(id4, "nats.js.consumers.reset", late).await;
    let err = tab.error(id4, Code::InvalidArgument).await;
    assert!(err.message.contains("below start seq"), "{}", err.message);

    js.delete_stream(&stream).await.unwrap();
}

/// The lab's three-server cluster `edge` (`lab up nats`): host ports 14222 to 14224, user `lab`.
const EDGE: [&str; 3] = [
    "nats://127.0.0.1:14222",
    "nats://127.0.0.1:14223",
    "nats://127.0.0.1:14224",
];

/// The stream's info once `ready` holds, or the last one after 10 s for the assertion to show.
async fn info_when(tab: &mut Tab, id: u32, input: Value, ready: impl Fn(&Value) -> bool) -> Value {
    let mut info = Value::Null;
    for attempt in 0..40 {
        info = call(tab, id + attempt, "nats.js.streams.info", input.clone()).await;
        if ready(&info) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    info
}

/// A stream with `replicas` on the cluster, made through the client (the servers need a few
/// seconds to elect their meta leader after `lab up`).
async fn edge_stream(
    js: &async_nats::jetstream::Context,
    name: &str,
    subject: &str,
    replicas: usize,
) {
    for attempt in 0..30 {
        match js
            .create_stream(async_nats::jetstream::stream::Config {
                name: name.into(),
                subjects: vec![subject.into()],
                num_replicas: replicas,
                storage: async_nats::jetstream::stream::StorageType::Memory,
                ..Default::default()
            })
            .await
        {
            Ok(_) => break,
            Err(e) if attempt == 29 => panic!("the cluster has no stream leader: {e}"),
            Err(_) => tokio::time::sleep(std::time::Duration::from_secs(1)).await,
        }
    }
    for _ in 0..5 {
        js.publish(subject.to_owned(), "m".into())
            .await
            .unwrap()
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn the_leader_of_a_stream_and_a_consumer_steps_down_and_a_removed_peer_is_replaced() {
    let (_t, mut tab) = setup().await;
    let profile = json!({
        "name": "edge", "servers": EDGE, "auth": "userPassword", "user": "lab", "password": "lab"
    });
    let out = connect(&mut tab, 2, profile).await;
    let conn = s(&out["connId"]).to_owned();
    let nc = async_nats::ConnectOptions::with_user_and_password("lab".into(), "lab".into())
        .connect(EDGE[0])
        .await
        .unwrap();
    let js = async_nats::jetstream::new(nc);
    let (r3, subject) = scratch("EDGE3");
    edge_stream(&js, &r3, &subject, 3).await;
    let of = |stream: &str| json!({ "connId": conn, "stream": stream });
    let leader = |info: &Value| s(&info["cluster"]["leader"]).to_owned();

    // Stepdown moves the leader to another current replica, for a stream and for a consumer.
    let before = call(&mut tab, 3, "nats.js.streams.info", of(&r3)).await;
    assert_eq!(before["cluster"]["name"], "edge", "{before}");
    assert_eq!(before["cluster"]["replicas"].as_array().unwrap().len(), 2);
    let moved = call(&mut tab, 4, "nats.js.streams.stepDown", of(&r3)).await;
    assert_ne!(leader(&moved), leader(&before), "{moved}");
    assert_eq!(moved["state"]["messages"], 5);

    // A named server leads next.
    let wanted = moved["cluster"]["replicas"][0]["name"].clone();
    let mut named = of(&r3);
    named["preferred"] = wanted.clone();
    let named = call(&mut tab, 5, "nats.js.streams.stepDown", named).await;
    assert_eq!(named["cluster"]["leader"], wanted, "{named}");

    let mut consumer = of(&r3);
    consumer["config"] = json!({
        "name": "readers", "durable": true, "filterSubjects": [], "deliver": "all",
        "ackPolicy": "explicit", "ackWaitMs": 30000, "replay": "instant", "headersOnly": false,
        "replicas": 3
    });
    let made = call(&mut tab, 6, "nats.js.consumers.create", consumer).await;
    let mut target = of(&r3);
    target["consumer"] = json!("readers");
    // A new consumer answers once its own group has elected a leader.
    let stream = js.get_stream(&r3).await.unwrap();
    for _ in 0..40 {
        if stream
            .consumer_info("readers")
            .await
            .is_ok_and(|i| i.cluster.is_some_and(|c| c.leader.is_some()))
        {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    let moved = call(&mut tab, 7, "nats.js.consumers.stepDown", target.clone()).await;
    assert_ne!(leader(&moved), leader(&made), "{moved}");

    // On one replica there is nowhere to go: stepdown does nothing and peer remove loses the
    // messages (DOC-21 Open question 145), so both are refused before they are sent.
    let (r1, subject1) = scratch("EDGE1");
    edge_stream(&js, &r1, &subject1, 1).await;
    tab.call(8, "nats.js.streams.stepDown", of(&r1)).await;
    tab.error(8, Code::InvalidArgument).await;
    let mut remove = of(&r1);
    remove["peer"] = json!("nats-c1");
    tab.confirmed(9, "nats.js.streams.removePeer", remove).await;
    tab.error(9, Code::InvalidArgument).await;
    let still = call(&mut tab, 10, "nats.js.streams.info", of(&r1)).await;
    assert_eq!(still["state"]["messages"], 5, "{still}");

    // Two replicas on three servers: the removed peer is replaced by the third server, with
    // every message.
    let (r2, subject2) = scratch("EDGE2");
    edge_stream(&js, &r2, &subject2, 2).await;
    let before = call(&mut tab, 11, "nats.js.streams.info", of(&r2)).await;
    let gone = s(&before["cluster"]["replicas"][0]["name"]).to_owned();
    let mut remove = of(&r2);
    remove["peer"] = json!(gone);
    tab.confirmed(12, "nats.js.streams.removePeer", remove)
        .await;
    tab.result(12).await;
    let after = info_when(&mut tab, 100, of(&r2), |i| {
        let peers = &i["cluster"]["replicas"];
        peers.as_array().is_some_and(|p| p.len() == 1) && peers[0]["name"] != gone.as_str()
    })
    .await;
    let peers = after["cluster"]["replicas"].as_array().unwrap();
    assert_eq!(peers.len(), 1, "{after}");
    assert_ne!(peers[0]["name"], json!(gone), "{after}");
    assert_ne!(leader(&after), gone, "{after}");
    assert_eq!(after["state"]["messages"], 5, "{after}");

    // Three replicas on three servers: no server can take its place. The server answers
    // "peer remap failed" and removes the peer anyway (lab, NATS 2.12.15): the stream runs on 2.
    let current = call(&mut tab, 13, "nats.js.streams.info", of(&r3)).await;
    let victim = s(&current["cluster"]["replicas"][0]["name"]).to_owned();
    let mut remove = of(&r3);
    remove["peer"] = json!(victim);
    tab.confirmed(14, "nats.js.streams.removePeer", remove)
        .await;
    let err = tab.error(14, Code::Unavailable).await;
    assert_eq!(err.details.unwrap()["remote"]["code"], "10075");
    let left = info_when(&mut tab, 200, of(&r3), |i| {
        i["cluster"]["replicas"]
            .as_array()
            .is_some_and(|p| p.len() == 1)
    })
    .await;
    assert_eq!(
        left["cluster"]["replicas"].as_array().unwrap().len(),
        1,
        "{left}"
    );
    assert_eq!(left["state"]["messages"], 5);

    for name in [&r1, &r2, &r3] {
        js.delete_stream(name).await.unwrap();
    }
}

/// An atomic batch (DOC-21 §6.8.5): stored as a whole with the batch's headers kept, refused as a
/// whole with the server's code and nothing stored, and the refusals that need no server.
#[tokio::test]
async fn an_atomic_batch_is_stored_whole_or_not_at_all() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (name, prefix) = scratch("batch");
    let mut form = stream_form(&name, &[format!("{prefix}.>")]);
    form["allowAtomic"] = json!(true);
    call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    let m = |subject: &str, id: Option<&str>| {
        json!({
            "subject": format!("{prefix}.{subject}"),
            "headers": id.map(|i| json!([{ "key": "Nats-Msg-Id", "value": i }])).unwrap_or(json!([])),
            "payload": { "codec": "utf8", "text": subject },
        })
    };
    async fn count(tab: &mut Tab, id: u32, conn: &str, name: &str) -> u64 {
        let info = call(
            tab,
            id,
            "nats.js.streams.info",
            json!({ "connId": conn, "stream": name }),
        )
        .await;
        info["state"]["messages"].as_u64().unwrap()
    }

    let id = format!("a-{}", std::process::id());
    let ok = call(
        &mut tab,
        4,
        "nats.js.publishBatch",
        json!({ "connId": conn, "messages": [m("a", None), m("b", Some(&id)), m("c", None)] }),
    )
    .await;
    assert_eq!(ok["stream"], name.as_str(), "{ok}");
    assert_eq!(ok["count"], 3, "{ok}");
    let first = ok["firstSequence"].as_u64().unwrap();
    assert_eq!(ok["lastSequence"].as_u64().unwrap(), first + 2, "{ok}");
    assert!(ok["batchId"].as_str().unwrap().starts_with("mc-"), "{ok}");
    assert_eq!(count(&mut tab, 5, &conn, &name).await, 3);

    // The stored messages keep the batch's headers (6.8.5, Copies).
    let js = crate::nats_dead_letters_lab::raw_jetstream().await;
    let raw = js
        .get_stream(&name)
        .await
        .unwrap()
        .get_raw_message(first)
        .await
        .unwrap();
    let headers = raw.headers;
    assert_eq!(
        headers.get("Nats-Batch-Id").map(|v| v.as_str().to_owned()),
        ok["batchId"].as_str().map(str::to_owned)
    );

    // An id the stream stored already: the commit is refused, the server's code is 10201, nothing is stored.
    tab.call(
        6,
        "nats.js.publishBatch",
        json!({ "connId": conn, "messages": [m("a", None), m("d", Some(&id))] }),
    )
    .await;
    let err = tab.error(6, Code::Unavailable).await;
    let d = err.details.unwrap();
    assert_eq!(d["kind"], "Remote");
    assert_eq!(d["remote"]["code"], "10201", "{d}");
    assert!(
        d["remote"]["detail"]
            .as_str()
            .unwrap()
            .contains("duplicate message id"),
        "{d}"
    );
    assert_eq!(
        count(&mut tab, 7, &conn, &name).await,
        3,
        "a refused batch stores nothing"
    );

    // Refused before sending: an id used twice, a header the server sets, a stream without atomic, no stream.
    tab.call(
        8,
        "nats.js.publishBatch",
        json!({ "connId": conn, "messages": [m("a", Some("x")), m("b", Some("x"))] }),
    )
    .await;
    let err = tab.error(8, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "messages.1.headers");
    let mut with_batch = m("a", None);
    with_batch["headers"] = json!([{ "key": "Nats-Batch-Id", "value": "mine" }]);
    tab.call(
        9,
        "nats.js.publishBatch",
        json!({ "connId": conn, "messages": [with_batch] }),
    )
    .await;
    let err = tab.error(9, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "messages.0.headers");
    let (plain, plain_prefix) = scratch("batch-plain");
    call(
        &mut tab,
        10,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&plain, &[format!("{plain_prefix}.>")]) }),
    )
    .await;
    let on_plain = json!({ "subject": format!("{plain_prefix}.a"), "payload": { "codec": "utf8", "text": "a" } });
    tab.call(
        11,
        "nats.js.publishBatch",
        json!({ "connId": conn, "messages": [on_plain] }),
    )
    .await;
    let err = tab.error(11, Code::FailedPrecondition).await;
    assert_eq!(err.details.unwrap()["field"], "allowAtomic");
    let nowhere =
        json!({ "subject": "nobody.takes.this", "payload": { "codec": "utf8", "text": "a" } });
    tab.call(
        12,
        "nats.js.publishBatch",
        json!({ "connId": conn, "messages": [nowhere] }),
    )
    .await;
    let err = tab.error(12, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "messages.0.subject");

    for n in [&name, &plain] {
        js.delete_stream(n).await.unwrap();
    }
}

/// DOC-21 §6.8.4 (TSK-277): a schedule at a time, every so often and by cron in a zone with a
/// source; the one it replaced; the sent message names its scheduler; Cancel on a deny-delete
/// stream, and after an `@at` fired; what is refused before anything is sent.
#[tokio::test]
async fn message_schedules_listed_created_replaced_sent_and_cancelled() {
    let (_t, mut tab) = setup().await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let (name, p) = scratch("sched");
    let mut form = stream_form(&name, &[format!("{p}.>")]);
    form["allowSchedules"] = json!(true);
    form["allowMessageTtl"] = json!(true);
    form["denyDelete"] = json!(true);
    call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": form }),
    )
    .await;
    let now_us = || {
        i64::try_from(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_micros(),
        )
        .unwrap()
    };
    let new = |subject: &str, when: Value| {
        let mut v = json!({ "connId": conn, "stream": name, "subject": format!("{p}.sched.{subject}"),
            "target": format!("{p}.due.{subject}"), "headers": [{ "key": "Reminder", "value": subject }],
            "payload": { "codec": "utf8", "text": "hello" } });
        v.as_object_mut()
            .unwrap()
            .extend(when.as_object().unwrap().clone());
        v
    };
    let in_an_hour = now_us() + 3_600_000_000;
    let made = call(
        &mut tab,
        4,
        "nats.js.schedules.create",
        new("trial", json!({ "atUs": in_an_hour })),
    )
    .await;
    assert_eq!(made["replaced"], false, "{made}");
    let again = call(
        &mut tab,
        5,
        "nats.js.schedules.create",
        new(
            "trial",
            json!({ "atUs": in_an_hour + 60_000_000, "ttlMs": 60_000 }),
        ),
    )
    .await;
    assert_eq!(again["replaced"], true, "{again}");
    call(
        &mut tab,
        6,
        "nats.js.schedules.create",
        new("beat", json!({ "everyMs": 1000 })),
    )
    .await;
    call(
        &mut tab,
        7,
        "nats.js.schedules.create",
        new(
            "digest",
            json!({ "cron": "0 0 9 * * *", "timeZone": "Asia/Ho_Chi_Minh", "source": format!("{p}.due.beat") }),
        ),
    )
    .await;
    tokio::time::sleep(std::time::Duration::from_millis(2500)).await;

    let list = call(
        &mut tab,
        8,
        "nats.js.schedules.list",
        json!({ "connId": conn, "stream": name, "subject": format!("{p}.sched.>") }),
    )
    .await;
    let rows = list["schedules"].as_array().unwrap();
    assert_eq!(rows.len(), 3, "{list}");
    assert_eq!(list["truncated"], false);
    let row = |tail: &str| {
        rows.iter()
            .find(|r| r["subject"] == format!("{p}.sched.{tail}"))
            .unwrap()
    };
    let trial = row("trial");
    assert_eq!(
        trial["atUs"].as_i64(),
        Some((in_an_hour + 60_000_000) / 1_000_000 * 1_000_000)
    );
    assert_eq!(trial["target"], format!("{p}.due.trial"));
    assert_eq!(trial["ttl"], "60");
    assert_eq!(trial["size"], 5);
    assert_eq!(row("beat")["pattern"], "@every 1s");
    assert!(row("beat")["lastRunUs"].as_i64().is_some(), "{list}");
    assert_eq!(row("digest")["timeZone"], "Asia/Ho_Chi_Minh");
    assert_eq!(row("digest")["source"], format!("{p}.due.beat"));

    // The sent message keeps the person's header and names its scheduler.
    let js = async_nats::jetstream::new(
        async_nats::ConnectOptions::with_user_and_password(
            s(&creds()["user"]).into(),
            s(&creds()["password"]).into(),
        )
        .connect(s(&creds()["url"]))
        .await
        .unwrap(),
    );
    let sent = js
        .get_stream(&name)
        .await
        .unwrap()
        .get_last_raw_message_by_subject(&format!("{p}.due.beat"))
        .await
        .unwrap();
    let hdrs = sent.headers;
    assert_eq!(
        hdrs.get("Nats-Scheduler").map(|v| v.as_str().to_owned()),
        Some(format!("{p}.sched.beat"))
    );
    assert_eq!(
        hdrs.get("Reminder").map(|v| v.as_str().to_owned()),
        Some("beat".into())
    );

    // Cancel purges the subject, though the stream denies deletes.
    let cancelled = call(
        &mut tab,
        9,
        "nats.js.schedules.cancel",
        json!({ "connId": conn, "stream": name, "subject": format!("{p}.sched.trial") }),
    )
    .await;
    assert_eq!(cancelled["cancelled"], true, "{cancelled}");
    // An `@at` that has fired holds nothing to cancel.
    call(
        &mut tab,
        10,
        "nats.js.schedules.create",
        new("soon", json!({ "atUs": now_us() + 1_500_000 })),
    )
    .await;
    tokio::time::sleep(std::time::Duration::from_millis(3000)).await;
    let late = call(
        &mut tab,
        11,
        "nats.js.schedules.cancel",
        json!({ "connId": conn, "stream": name, "subject": format!("{p}.sched.soon") }),
    )
    .await;
    assert_eq!(late["cancelled"], false, "{late}");
    let list = call(
        &mut tab,
        12,
        "nats.js.schedules.list",
        json!({ "connId": conn, "stream": name, "subject": format!("{p}.sched.>") }),
    )
    .await;
    assert_eq!(list["schedules"].as_array().unwrap().len(), 2, "{list}");

    // Refused before sending, or by the server on the field it names.
    let refusals: [(u32, &str, Value, &str); 7] = [
        (
            20,
            "nats.js.schedules.cancel",
            json!({ "connId": conn, "stream": name, "subject": format!("{p}.sched.>") }),
            "subject",
        ),
        (
            21,
            "nats.js.schedules.create",
            new("x", json!({ "atUs": now_us() - 1_000_000 })),
            "when",
        ),
        (
            22,
            "nats.js.schedules.create",
            new("x", json!({ "everyMs": 500 })),
            "when",
        ),
        (
            23,
            "nats.js.schedules.create",
            {
                let mut v = new("x", json!({ "everyMs": 1000 }));
                v["target"] = json!(format!("{p}.sched.x"));
                v
            },
            "target",
        ),
        (
            24,
            "nats.js.schedules.create",
            {
                let mut v = new("x", json!({ "everyMs": 1000 }));
                v["headers"] = json!([{ "key": "Nats-Schedule-TTL", "value": "5" }]);
                v
            },
            "headers",
        ),
        (
            25,
            "nats.js.schedules.create",
            {
                let mut v = new("x", json!({ "everyMs": 1000 }));
                v["subject"] = json!("mc.labtest.nobody.x");
                v
            },
            "subject",
        ),
        (
            26,
            "nats.js.schedules.create",
            new(
                "x",
                json!({ "cron": "0 0 9 * * *", "timeZone": "Nowhere/Else" }),
            ),
            "timeZone",
        ),
    ];
    for (id, procedure, input, field) in refusals {
        tab.call(id, procedure, input).await;
        let err = tab.error(id, Code::InvalidArgument).await;
        assert_eq!(err.details.unwrap()["field"], field, "call {id}");
    }

    call(
        &mut tab,
        30,
        "nats.js.streams.delete",
        json!({ "connId": conn, "stream": name }),
    )
    .await;
}
