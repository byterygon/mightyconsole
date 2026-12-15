//! The NATS Monitor (DOC-28, TSK-189) against the test lab's NATS server: `nats.monitor.watch`
//! with its full update and deltas, health rules, thresholds changed on the profile, advisories
//! and dead letters, and `nats.monitor.control`. Needs `pnpm --filter @byterygon/mightyconsole
//! lab up nats`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration nats_monitor_lab::`.
#![cfg(feature = "lab-tests")]

use std::time::Duration;

use ambidex::Code;
use async_nats::jetstream::consumer::pull;
use futures_util::StreamExt as _;
use serde_json::{Value, json};

use crate::nats_lab::{call, connect, creds, lab_profile, s, scratch, setup, stream_form};
use crate::support::*;

/// The lines of the next update (`begin` to `end`) of the watch `id`, granting a credit for
/// every chunk read.
async fn update(tab: &mut Tab, id: u32) -> Vec<Value> {
    let mut lines = Vec::new();
    loop {
        let chunk = tab.chunk(id).await;
        tab.credit(id, 1).await;
        for line in chunk.split(|b| *b == b'\n').filter(|l| !l.is_empty()) {
            lines.push(serde_json::from_slice::<Value>(line).unwrap());
        }
        if lines.last().is_some_and(|l| l["t"] == "end") {
            return lines;
        }
    }
}

/// The next update for which `pick` holds; at most `n` updates are read.
async fn update_where(
    tab: &mut Tab,
    id: u32,
    n: usize,
    what: &str,
    pick: impl Fn(&[Value]) -> bool,
) -> Vec<Value> {
    for _ in 0..n {
        let lines = update(tab, id).await;
        if pick(&lines) {
            return lines;
        }
    }
    panic!("no update within {n} ticks: {what}");
}

fn row<'a>(lines: &'a [Value], t: &str, name: &str) -> Option<&'a Value> {
    lines.iter().find(|l| l["t"] == t && l["name"] == name)
}

#[tokio::test]
async fn the_monitor_shows_health_rates_thresholds_and_dead_letters() {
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

    // A stream at 85% of its 100 messages, a consumer whose ack pending is full, and one that
    // gives up after one delivery.
    let (name, prefix) = scratch("mon");
    call(
        &mut tab,
        3,
        "nats.js.streams.create",
        json!({ "connId": conn, "config": stream_form(&name, &[format!("{prefix}.>")]) }),
    )
    .await;
    for i in 0..85 {
        js.publish(format!("{prefix}.a"), format!("{i}").into())
            .await
            .unwrap()
            .await
            .unwrap();
    }
    let stream = js.get_stream(&name).await.unwrap();
    let slow = stream
        .create_consumer(pull::Config {
            durable_name: Some("slow".into()),
            max_ack_pending: 10,
            ack_wait: Duration::from_secs(60),
            ..Default::default()
        })
        .await
        .unwrap();
    let taken = slow.fetch().max_messages(10).messages().await.unwrap();
    assert_eq!(taken.count().await, 10, "held without an ack");
    let dead = stream
        .create_consumer(pull::Config {
            durable_name: Some("dead".into()),
            max_deliver: 1,
            ack_wait: Duration::from_secs(1),
            ..Default::default()
        })
        .await
        .unwrap();
    let first = dead.fetch().max_messages(1).messages().await.unwrap();
    assert_eq!(first.count().await, 1);

    // The first update is full: every row, the KPI strip, the rules that fired.
    tab.call_for(
        10,
        "nats.monitor.watch",
        json!({ "connId": conn, "streamId": "mon-1", "intervalMs": 5000, "expanded": [name] }),
        600_000,
    )
    .await;
    let full = update(&mut tab, 10).await;
    assert_eq!(full[0]["t"], "begin");
    assert_eq!(full[0]["full"], true);
    let header = &full[0]["header"];
    assert_eq!(header["source"], "jetStream");
    assert_eq!(header["intervalMs"], 5000);
    assert!(header["tMs"].as_i64().unwrap() > 0, "{header}");
    assert_eq!(header["goodMs"], header["tMs"], "current rows: {header}");
    assert!(
        header["account"]["streams"].as_u64().unwrap() >= 1,
        "{header}"
    );
    let st = row(&full, "stream", &name).expect("the scratch stream's row");
    assert_eq!(st["level"], "warning", "{st}");
    assert_eq!(st["consumersLevel"], "critical");
    assert_eq!(st["findings"][0]["rule"], "nearLimit");
    assert_eq!(st["findings"][0]["measure"], "messages");
    assert_eq!(st["limit"]["percent"], 85.0);
    assert_eq!(st["rulesFrom"], "builtIn");
    assert!(st["series"].is_array());
    let sl = full
        .iter()
        .find(|l| l["t"] == "consumer" && l["stream"] == name.as_str() && l["name"] == "slow")
        .expect("the slow consumer's row");
    assert_eq!(sl["level"], "critical");
    assert_eq!(sl["findings"][0]["rule"], "ackPending");
    assert_eq!(
        (&sl["findings"][0]["value"], &sl["findings"][0]["limit"]),
        (&json!(10.0), &json!(10.0)),
        "10 of 10"
    );
    assert_eq!(full.last().unwrap()["t"], "end");

    // Ten more messages: a delta with the new count and a positive inflow, now critical.
    for i in 0..10 {
        js.publish(format!("{prefix}.b"), format!("{i}").into())
            .await
            .unwrap()
            .await
            .unwrap();
    }
    let delta = update_where(&mut tab, 10, 3, "95 messages", |l| {
        row(l, "stream", &name).is_some_and(|r| r["messages"] == 95)
    })
    .await;
    assert_eq!(delta[0]["full"], false);
    let st = row(&delta, "stream", &name).unwrap();
    assert!(st["inflow"].as_f64().unwrap() > 0.0, "{st}");
    assert_eq!(st["level"], "critical");
    assert!(st.get("series").is_none(), "a delta has no sparkline: {st}");
    assert!(st.get("replicas").is_none(), "only what changed: {st}");

    // Thresholds on the profile take effect on the open connection.
    let id = tab.stored_connect("nats", &lab_profile()).await;
    let profile = call(&mut tab, 20, "profiles.get", json!({ "id": id })).await;
    let profile = if profile.get("profile").is_some() {
        profile["profile"].clone()
    } else {
        profile
    };
    let mut extras = profile["extras"].clone();
    extras["monitor"] =
        json!({ "streams": { name.clone(): { "nearLimit": { "warning": 98, "critical": 99 } } } });
    call(
        &mut tab,
        21,
        "profiles.update",
        json!({ "id": id, "etag": profile["etag"], "extras": extras }),
    )
    .await;
    let relaxed = update_where(&mut tab, 10, 3, "the stream's own thresholds", |l| {
        row(l, "stream", &name).is_some_and(|r| r["rulesFrom"] == "stream")
    })
    .await;
    let st = row(&relaxed, "stream", &name).unwrap();
    assert_eq!(st["level"], "ok", "95% is under the stream's 98%: {st}");

    // The consumer that gave up: an advisory, then its dead-letter count and rule.
    tokio::time::sleep(Duration::from_millis(1500)).await;
    let again = dead
        .fetch()
        .max_messages(1)
        .expires(Duration::from_secs(1))
        .messages()
        .await
        .unwrap();
    let _ = again.count().await;
    let events = update_where(&mut tab, 10, 4, "a max deliveries advisory", |l| {
        l.iter().any(|e| {
            e["t"] == "event"
                && e["kind"] == "CONSUMER.MAX_DELIVERIES"
                && e["stream"] == name.as_str()
                && e["consumer"] == "dead"
        })
    })
    .await;
    let e = events
        .iter()
        .find(|e| {
            e["t"] == "event"
                && e["kind"] == "CONSUMER.MAX_DELIVERIES"
                && e["stream"] == name.as_str()
        })
        .unwrap();
    assert_eq!(e["stream"], name.as_str());
    // Each fetch took a message that then went past max_deliver; which one is told first
    // depends on the server's timing.
    assert!(e["streamSeq"].as_u64().unwrap() >= 1, "{e}");
    assert_eq!(e["deliveries"], 1);
    // The count changes in the update that brings the advisory, or a later one.
    let counted = |l: &[Value]| {
        l.iter().any(|r| {
            r["t"] == "consumer"
                && r["stream"] == name.as_str()
                && r["name"] == "dead"
                && r["deadLetters"].as_u64() >= Some(1)
        })
    };
    let dl = if counted(&events) {
        events.clone()
    } else {
        update_where(&mut tab, 10, 3, "the dead letter on the row", counted).await
    };
    let r = dl
        .iter()
        .find(|r| r["t"] == "consumer" && r["stream"] == name.as_str() && r["name"] == "dead")
        .unwrap();
    assert!(
        r["findings"]
            .as_array()
            .unwrap_or_else(|| panic!("{r}"))
            .iter()
            .any(|f| f["rule"] == "deadLetters"),
        "{r}"
    );

    // Paused: nothing is sent, and with no other watch the poller does not tick. Resumed: the
    // same poller goes on (the next version), so its history was kept.
    let mut seen = dl.last().unwrap()["version"].as_u64().unwrap();
    call(
        &mut tab,
        30,
        "nats.monitor.control",
        json!({ "connId": conn, "streamId": "mon-1", "paused": true }),
    )
    .await;
    // An update may already be on its way.
    while !tab.quiet(10, Duration::from_secs(7)).await {
        seen = update(&mut tab, 10).await.last().unwrap()["version"]
            .as_u64()
            .unwrap();
    }
    call(
        &mut tab,
        31,
        "nats.monitor.control",
        json!({ "connId": conn, "streamId": "mon-1", "paused": false }),
    )
    .await;
    let resumed = update(&mut tab, 10).await;
    assert_eq!(
        resumed[0]["header"]["version"],
        seen + 1,
        "no tick while paused"
    );
    assert_eq!(resumed[0]["full"], false);

    // A second watch of the session shares the poller: a full update with the hour so far.
    tab.call_for(
        11,
        "nats.monitor.watch",
        json!({ "connId": conn, "streamId": "mon-2", "intervalMs": 5000 }),
        600_000,
    )
    .await;
    let second = update(&mut tab, 11).await;
    assert_eq!(second[0]["full"], true);
    assert!(second[0]["header"]["version"].as_u64().unwrap() > seen);
    let st = row(&second, "stream", &name).unwrap();
    assert!(
        !st["series"].as_array().unwrap().is_empty(),
        "the sparkline from the shared history: {st}"
    );
    tab.cancel(11).await;

    // Control names an open watch of this session.
    tab.call(
        32,
        "nats.monitor.control",
        json!({ "connId": conn, "streamId": "nope", "paused": true }),
    )
    .await;
    tab.error(32, Code::NotFound).await;
    tab.call(
        33,
        "nats.monitor.control",
        json!({ "connId": conn, "streamId": "mon-1", "intervalMs": 1000 }),
    )
    .await;
    tab.error(33, Code::InvalidArgument).await;

    tab.cancel(10).await;
    js.delete_stream(&name).await.unwrap();
}
