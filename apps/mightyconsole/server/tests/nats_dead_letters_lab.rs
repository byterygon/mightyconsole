//! Dead letters (DOC-28 §3.7, §3.8, TSK-190) against the test lab's NATS server:
//! `nats.deadLetters.list` from a capture stream and from the Monitor's advisories,
//! `redeliver` (delivered, gone, duplicate, a typed subject) and `deleteOriginals` through the
//! confirmation, with what the audit log keeps. Needs `pnpm --filter @byterygon/mightyconsole
//! lab up nats`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration nats_dead_letters_lab::`.
#![cfg(feature = "lab-tests")]

use std::time::Duration;

use ambidex::Code;
use async_nats::jetstream::consumer::pull;
use futures_util::StreamExt as _;
use serde_json::{Value, json};

use crate::nats_lab::{call, connect, creds, lab_profile, s, scratch, stream_form};
use crate::support::*;

const PAYLOAD: &str = "dead-letter-payload";

pub(crate) async fn raw_jetstream() -> async_nats::jetstream::Context {
    let c = creds();
    let nc = async_nats::ConnectOptions::with_user_and_password(
        s(&c["user"]).into(),
        s(&c["password"]).into(),
    )
    .connect(s(&c["url"]))
    .await
    .unwrap();
    async_nats::jetstream::new(nc)
}

/// Makes every message of `stream` a dead letter of a new consumer `name` that gives up after
/// one delivery: fetched without an ack, then fetched again once the ack wait has passed, which
/// is when the server sends the max-deliveries advisory (TSK-188).
async fn give_up(js: &async_nats::jetstream::Context, stream: &str, name: &str, n: usize) {
    let consumer = js
        .get_stream(stream)
        .await
        .unwrap()
        .create_consumer(pull::Config {
            durable_name: Some(name.into()),
            max_deliver: 1,
            ack_wait: Duration::from_secs(1),
            ..Default::default()
        })
        .await
        .unwrap();
    let first = consumer.fetch().max_messages(n).messages().await.unwrap();
    assert_eq!(first.count().await, n, "delivered once, never acked");
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let again = consumer.fetch().max_messages(n).messages().await.unwrap();
    assert_eq!(
        again.count().await,
        0,
        "not delivered again past max_deliver"
    );
}

/// `nats.deadLetters.list` until `rows` rows show, for at most ten seconds.
async fn list_until(tab: &mut Tab, id: &mut u32, input: Value, rows: usize) -> Value {
    for _ in 0..40 {
        *id += 1;
        let out = call(tab, *id, "nats.deadLetters.list", input.clone()).await;
        if out["rows"].as_array().unwrap().len() >= rows {
            return out;
        }
        tokio::time::sleep(Duration::from_millis(250)).await;
    }
    panic!("fewer than {rows} dead letters after ten seconds");
}

fn result_of(out: &Value, seq: u64) -> &Value {
    out["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["sequence"] == seq)
        .unwrap_or_else(|| panic!("no result for {seq}: {out}"))
}

#[tokio::test]
async fn dead_letters_are_listed_delivered_again_and_their_originals_deleted() {
    use audit_jsonl::read_records;
    use mightyconsole_server::StartOptions;
    use mightyconsole_server::audit::log_path;
    use security_types::Outcome;

    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    let out = connect(&mut tab, 2, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let js = raw_jetstream().await;

    // A stream, and a capture stream for its consumers' advisories (§3.7 (b)).
    let (name, prefix) = scratch("dl");
    let capture = format!("{name}_DL");
    call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &[format!("{prefix}.>")]) }),
    )
    .await;
    call(
        &mut tab,
        4,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&capture, &[
            format!("$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.{name}.>"),
            format!("$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.{name}.>"),
        ]) }),
    )
    .await;
    for i in 1..=3 {
        let mut h = async_nats::HeaderMap::new();
        h.insert("Nats-Msg-Id", format!("m{i}").as_str());
        h.insert("Trace-Id", format!("t{i}").as_str());
        js.publish_with_headers(format!("{prefix}.a"), h, format!("{PAYLOAD}-{i}").into())
            .await
            .unwrap()
            .await
            .unwrap();
    }
    give_up(&js, &name, "dead", 3).await;
    let stream = js.get_stream(&name).await.unwrap();
    stream.delete_message(2).await.unwrap();

    // Listed from the capture stream; no Monitor runs.
    let input = json!({ "connId": conn, "stream": name, "consumer": "dead" });
    let mut id = 10;
    let out = list_until(&mut tab, &mut id, input, 3).await;
    assert_eq!(out["captureStreams"], json!([capture]), "{out}");
    assert_eq!(out["advisoriesLive"], false);
    assert_eq!(out["truncated"], false);
    let row = |seq: u64| {
        out["rows"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["streamSeq"] == seq)
            .unwrap_or_else(|| panic!("no row {seq}: {out}"))
            .clone()
    };
    assert_eq!(row(1)["reason"], "maxDeliveries");
    assert_eq!(row(1)["deliveries"], 1);
    assert_eq!(row(1)["inStream"], true);
    assert_eq!(row(1)["subject"], format!("{prefix}.a"));
    assert_eq!(
        row(2)["inStream"],
        false,
        "deleted: no longer in the stream"
    );
    assert!(row(2).get("subject").is_none());

    // Deliver again: 1 and 3 are copied to the end of the stream, 2 is gone.
    let out = call(
        &mut tab,
        60,
        "nats.deadLetters.redeliver",
        json!({ "connId": conn, "stream": name, "sequences": [3, 1, 2] }),
    )
    .await;
    assert_eq!(result_of(&out, 1)["outcome"], "delivered", "{out}");
    assert_eq!(result_of(&out, 1)["stream"], name.as_str());
    assert_eq!(result_of(&out, 1)["newSequence"], 4, "in sequence order");
    assert_eq!(result_of(&out, 2)["outcome"], "skipped");
    assert_eq!(result_of(&out, 3)["newSequence"], 5);
    let redelivery = s(&out["redeliveryId"]).to_owned();
    let copy = stream.direct_get(4).await.unwrap();
    assert_eq!(copy.payload.as_ref(), format!("{PAYLOAD}-1").as_bytes());
    let header = |name: &str| copy.headers.get(name).map(|v| v.as_str().to_owned());
    assert_eq!(
        header("Mightyconsole-Redelivered-From"),
        Some(format!("{name}/1"))
    );
    assert!(header("Mightyconsole-Redelivered-At").is_some());
    assert_eq!(header("Trace-Id").as_deref(), Some("t1"));
    assert_eq!(header("Nats-Msg-Id"), None, "dropped by default");

    // Keeping Nats-Msg-Id inside the duplicate window stores nothing: not delivered.
    let out = call(
        &mut tab,
        61,
        "nats.deadLetters.redeliver",
        json!({ "connId": conn, "stream": name, "sequences": [3], "keepMsgId": true }),
    )
    .await;
    assert_eq!(result_of(&out, 3)["outcome"], "failed", "{out}");
    assert!(s(&result_of(&out, 3)["error"]).contains("duplicate"));
    assert!(out.get("redeliveryId").is_none());

    // A typed subject; a wildcard or too many sequences are refused.
    let out = call(
        &mut tab,
        62,
        "nats.deadLetters.redeliver",
        json!({ "connId": conn, "stream": name, "sequences": [4], "subject": format!("{prefix}.retry") }),
    )
    .await;
    assert_eq!(result_of(&out, 4)["newSequence"], 6, "{out}");
    assert_eq!(
        stream.direct_get(6).await.unwrap().subject.as_str(),
        format!("{prefix}.retry")
    );
    tab.call(
        63,
        "nats.deadLetters.redeliver",
        json!({ "connId": conn, "stream": name, "sequences": [1], "subject": format!("{prefix}.*") }),
    )
    .await;
    let err = tab.error(63, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "subject");
    let many: Vec<u64> = (1..=101).collect();
    tab.call(
        64,
        "nats.deadLetters.redeliver",
        json!({ "connId": conn, "stream": name, "sequences": many }),
    )
    .await;
    let err = tab.error(64, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "sequences");

    // Delete the originals of the first call, after the confirmation (the stream's name).
    tab.confirmed(
        70,
        "nats.deadLetters.deleteOriginals",
        json!({ "connId": conn, "stream": name, "redeliveryId": redelivery }),
    )
    .await;
    let out = tab.result(70).await;
    assert_eq!(result_of(&out, 1)["outcome"], "deleted", "{out}");
    assert_eq!(result_of(&out, 3)["outcome"], "deleted");
    assert_eq!(
        out["results"].as_array().unwrap().len(),
        2,
        "only what was delivered"
    );
    assert!(stream.direct_get(1).await.is_err(), "the original is gone");
    assert!(stream.direct_get(4).await.is_ok(), "the copy stays");
    // Again: already gone, skipped.
    tab.confirmed(
        71,
        "nats.deadLetters.deleteOriginals",
        json!({ "connId": conn, "stream": name, "redeliveryId": redelivery }),
    )
    .await;
    let out = tab.result(71).await;
    assert_eq!(result_of(&out, 1)["outcome"], "skipped", "{out}");
    // An id this connection never made, or another stream's.
    tab.confirmed(
        72,
        "nats.deadLetters.deleteOriginals",
        json!({ "connId": conn, "stream": name, "redeliveryId": "made-up" }),
    )
    .await;
    tab.error(72, Code::NotFound).await;
    tab.confirmed(
        73,
        "nats.deadLetters.deleteOriginals",
        json!({ "connId": conn, "stream": capture, "redeliveryId": redelivery }),
    )
    .await;
    tab.error(73, Code::NotFound).await;

    // The Monitor's advisories are the other source: a stream with no capture stream.
    let (other, other_prefix) = scratch("dl2");
    call(
        &mut tab,
        80,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&other, &[format!("{other_prefix}.>")]) }),
    )
    .await;
    js.publish(format!("{other_prefix}.a"), PAYLOAD.into())
        .await
        .unwrap()
        .await
        .unwrap();
    tab.call_for(
        81,
        "nats.monitor.watch",
        json!({ "connId": conn, "streamId": "dl-watch", "intervalMs": 5000 }),
        600_000,
    )
    .await;
    tab.chunk(81).await;
    give_up(&js, &other, "dead2", 1).await;
    let mut id = 90;
    let input = json!({ "connId": conn, "stream": other, "consumer": "dead2" });
    let out = list_until(&mut tab, &mut id, input, 1).await;
    assert_eq!(out["advisoriesLive"], true, "{out}");
    assert_eq!(out["captureStreams"], json!([]));
    assert_eq!(out["rows"][0]["streamSeq"], 1);
    assert_eq!(out["rows"][0]["inStream"], true);
    tab.cancel(81).await;

    for s in [&name, &capture, &other] {
        js.delete_stream(s).await.unwrap();
    }
    tab.disconnect().await;
    t.server.shutdown().await.unwrap();

    // The audit log: the stream, the sequences as ranges and counts, never a payload.
    let records = read_records(&path).unwrap();
    let done = |name: &str| -> Vec<serde_json::Value> {
        records
            .iter()
            .map(|r| &r.entry)
            .filter(|e| e.action.name == name && e.outcome == Outcome::Success)
            .map(|e| serde_json::to_value(&e.detail).unwrap())
            .collect()
    };
    let redelivers = done("nats.deadLetters.redeliver");
    let first = redelivers
        .iter()
        .find(|d| d.to_string().contains("\"1-3\""))
        .unwrap_or_else(|| panic!("no redeliver of 1-3 in {redelivers:?}"));
    let text = first.to_string();
    for want in [
        format!("\"{name}\""),
        "\"sequences_count\"".into(),
        "\"delivered_count\"".into(),
    ] {
        assert!(text.contains(&want), "{want} in {text}");
    }
    assert!(
        redelivers
            .iter()
            .any(|d| d.to_string().contains(&format!("\"{prefix}.retry\""))),
        "the typed subject: {redelivers:?}"
    );
    let deletes = done("nats.deadLetters.deleteOriginals");
    assert!(
        deletes.iter().any(|d| d.to_string().contains("\"1,3\"")),
        "{deletes:?}"
    );
    let log = std::fs::read_to_string(&path).unwrap();
    assert!(!log.contains(PAYLOAD), "a payload reached the log");
}

/// A dead-letter stream for one consumer (`<stream>.<consumer>`, DOC-28 OQ 28) is found for that
/// consumer only, and a wider one over it is refused with NATS's 10065 on `subjects`.
#[tokio::test]
async fn a_dead_letter_stream_for_one_consumer_is_found_and_a_wider_one_overlaps() {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let out = connect(&mut tab, 1, lab_profile()).await;
    let conn = s(&out["connId"]).to_owned();
    let js = raw_jetstream().await;

    let (name, prefix) = scratch("dl1");
    let capture = format!("{name}_dead_DLQ");
    let wider = format!("{name}_DLQ");
    let per_stream = |kind: &str, consumer: &str| {
        format!("$JS.EVENT.ADVISORY.CONSUMER.{kind}.{name}.{consumer}")
    };
    call(
        &mut tab,
        2,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &[format!("{prefix}.>")]) }),
    )
    .await;
    call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&capture, &[
            per_stream("MAX_DELIVERIES", "dead"),
            per_stream("MSG_TERMINATED", "dead"),
        ]) }),
    )
    .await;
    js.publish(format!("{prefix}.a"), PAYLOAD.into())
        .await
        .unwrap()
        .await
        .unwrap();
    give_up(&js, &name, "dead", 1).await;
    give_up(&js, &name, "other", 1).await;

    let mut id = 10;
    let input = json!({ "connId": conn, "stream": name, "consumer": "dead" });
    let out = list_until(&mut tab, &mut id, input, 1).await;
    assert_eq!(out["captureStreams"], json!([capture]), "{out}");
    assert_eq!(out["rows"][0]["streamSeq"], 1);
    id += 1;
    let out = call(
        &mut tab,
        id,
        "nats.deadLetters.list",
        json!({ "connId": conn, "stream": name, "consumer": "other" }),
    )
    .await;
    assert_eq!(
        out["captureStreams"],
        json!([]),
        "not this consumer's: {out}"
    );

    // Every consumer of the stream overlaps the one above: NATS's 10065, on the subjects.
    tab.call(
        50,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&wider, &[
            per_stream("MAX_DELIVERIES", ">"),
            per_stream("MSG_TERMINATED", ">"),
        ]) }),
    )
    .await;
    let err = tab.error(50, Code::InvalidArgument).await;
    let details = err.details.unwrap();
    assert_eq!(details["field"], "subjects", "{details}");
    assert_eq!(details["remote"]["code"], "10065", "{details}");

    for s in [&name, &capture] {
        js.delete_stream(s).await.unwrap();
    }
    tab.disconnect().await;
}
