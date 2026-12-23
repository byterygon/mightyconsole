//! What Return, Move and Discard do with a message when RabbitMQ, the connection or this server
//! fails between taking it and acknowledging it (DOC-36 §6.7), against the stand-ins of
//! [`crate::rabbitmq`]: a lab does not fail on demand. The order of what the stand-in was asked is
//! the point: no `ack` before its `confirm`.

use std::time::{Duration, Instant};

use crate::rabbitmq::{Amqpd, Broker, PASSWORD, connected, profile, start_amqp, start_broker};
use crate::support::*;
use ambidex::Code;
use ambidex::frame::Kind;
use lapin::message::Delivery;
use mightyconsole_server::StartOptions;
use mightyconsole_server::tools::rabbitmq::message::hash;
use serde_json::{Value, json};

struct Moves {
    http: Broker,
    server: TestServer,
    tab: Tab,
    amqp: Amqpd,
    conn: Value,
}

impl Moves {
    async fn start() -> Moves {
        let (broker, http) = start_broker(None).await;
        let (addr, amqp) = start_amqp().await;
        let server = start_with_durable_audit(StartOptions::default()).await;
        let browser = server.browser().await;
        let mut tab = server.tab(&browser).await;
        let mut p = profile(&format!("http://{http}/broker"), PASSWORD);
        p["amqp"]["addresses"] = json!([addr.to_string()]);
        tab.call(1, "rabbitmq.connect", json!({ "profile": p }))
            .await;
        let conn = tab.result(1).await["connId"].clone();
        Moves {
            http: broker,
            server,
            tab,
            amqp,
            conn,
        }
    }

    /// Starts to move the 3 messages of `source` to the queue `to`; the stand-in does with a
    /// message what its routing key says.
    async fn move_all(&mut self, id: u32, source: &str, to: &str) {
        self.amqp.clear();
        let input = json!({ "connId": self.conn, "vhost": "shop", "queue": source,
            "target": { "kind": "queue", "name": to } });
        self.tab
            .confirmed(id, "rabbitmq.messages.moveAll", input)
            .await;
    }

    async fn end(&mut self, id: u32) -> Value {
        batch_end(&mut self.tab, id).await.1
    }

    async fn asked(&self, what: &str) {
        eventually(what, || self.amqp.events().iter().any(|e| e == what)).await;
    }
}

/// The progress of a batch and its summary, or its error.
pub(crate) async fn batch_end(tab: &mut Tab, id: u32) -> (Vec<Value>, Value) {
    let mut progress = Vec::new();
    loop {
        let frame = tab.frame(id).await;
        let value = serde_json::from_slice(&frame.payload).unwrap();
        if frame.kind != Kind::Chunk {
            return (progress, value);
        }
        progress.push(value);
        tab.credit(id, 1).await;
    }
}

/// The audit entries of `procedure` in the log of a server that stopped.
fn entries(data: &std::path::Path, procedure: &str) -> Vec<String> {
    let mut lines = Vec::new();
    for file in std::fs::read_dir(data.join("audit")).unwrap() {
        let bytes = std::fs::read(file.unwrap().path()).unwrap();
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let of = format!("\"{procedure}\"");
        lines.extend(text.lines().filter(|l| l.contains(&of)).map(str::to_owned));
    }
    lines
}

/// Each message is acknowledged after the confirm of its copy, and before the next is taken.
#[tokio::test]
async fn a_message_is_acknowledged_only_after_its_copy_is_confirmed() {
    let mut m = Moves::start().await;
    m.move_all(2, "failed", "fine").await;
    let out = m.end(2).await;
    assert_eq!(
        (&out["done"], &out["total"]),
        (&json!(3), &json!(3)),
        "{out}"
    );
    assert_eq!(
        (&out["end"], &out["maybeTwice"]),
        (&json!("done"), &json!(0))
    );
    assert_eq!(out["givenBack"], true);
    let one = |n: u32| {
        [
            format!("get {n}"),
            "publish fine".into(),
            "confirm".into(),
            format!("ack {n}"),
        ]
    };
    let mut expected: Vec<String> = (1..=3).flat_map(one).collect();
    expected.push("nack 0".into());
    assert_eq!(m.amqp.events(), expected);
}

/// A nack, no such exchange or right, a connection lost before the confirm: the batch stops, the
/// original goes back, nothing is acknowledged and nothing sent twice.
#[tokio::test]
async fn a_copy_that_is_not_confirmed_leaves_the_original() {
    let mut m = Moves::start().await;
    for (id, to, reason, says, twice) in [
        (2, "nacked", "refused", "did not accept", 0),
        (3, "missing", "refused", "NOT_FOUND", 0),
        (4, "dropped", "notConfirmed", "connection broke", 1),
        (5, "forced", "notConfirmed", "CONNECTION_FORCED", 1),
    ] {
        m.move_all(id, "failed", to).await;
        let out = m.end(id).await;
        assert_eq!((&out["done"], &out["end"]), (&json!(0), &json!("stopped")));
        assert_eq!(out["stopped"]["reason"], reason, "{to}: {out}");
        let message = out["stopped"]["message"].as_str().unwrap();
        assert!(message.contains(says), "{to}: {message}");
        assert_eq!(out["maybeTwice"], twice, "{to}: {out}");
        assert_eq!(out["givenBack"], true, "{to}: {out}");
        let events = m.amqp.events();
        let expected = [&events[0], &format!("publish {to}"), "nack 0"];
        assert!(
            events[0].starts_with("get ") && events == expected,
            "{events:?}"
        );
    }
}

/// RabbitMQ says nothing for 30 seconds: the copy may be there, the original goes back.
#[tokio::test]
async fn no_confirm_in_time_leaves_the_original() {
    let mut m = Moves::start().await;
    m.move_all(2, "failed", "mute").await;
    // The tab gives up when it hears nothing for 10 s, so it asks for something meanwhile.
    let until = Instant::now() + Duration::from_secs(45);
    let mut id = 2;
    while m.amqp.events().last().is_none_or(|e| e != "nack 0") {
        assert!(Instant::now() < until, "the batch does not end");
        id += 1;
        let input = json!({ "connId": m.conn, "vhost": "shop", "name": "failed" });
        m.tab.call(id, "rabbitmq.queues.get", input).await;
        m.tab.result(id).await;
        tokio::time::sleep(Duration::from_millis(500)).await;
    }
    let out = m.end(2).await;
    assert_eq!(out["stopped"]["reason"], "notConfirmed", "{out}");
    let message = out["stopped"]["message"].as_str().unwrap();
    assert!(
        message.contains("memory alarm is on at rabbit@a"),
        "{message}"
    );
    assert_eq!((&out["done"], &out["maybeTwice"]), (&json!(0), &json!(1)));
    assert_eq!(m.amqp.events(), ["get 1", "publish mute", "nack 0"]);
}

/// The connection that holds the message is gone when the confirm comes: it cannot be
/// acknowledged, so RabbitMQ keeps it, and the summary says that it may be there twice. (Whether it
/// counts as done depends on whether the loss was noticed before the acknowledgement was written.)
#[tokio::test]
async fn a_connection_lost_between_the_confirm_and_the_ack_leaves_a_duplicate() {
    let mut m = Moves::start().await;
    m.move_all(2, "failed", "cut").await;
    let out = m.end(2).await;
    assert_eq!(out["end"], "broken", "{out}");
    assert_eq!(
        (&out["maybeTwice"], &out["givenBack"]),
        (&json!(1), &json!(false))
    );
    assert_eq!(out["error"]["kind"], "Connect", "{out}");
    assert_eq!(m.amqp.events(), ["get 1", "publish cut", "confirm"]);
}

/// The acknowledgement left, and the connection broke before anything says that it arrived.
#[tokio::test]
async fn an_ack_nothing_vouches_for_counts_as_a_possible_duplicate() {
    let mut m = Moves::start().await;
    m.move_all(2, "flaky", "fine").await;
    let out = m.end(2).await;
    assert_eq!(
        (&out["end"], &out["done"]),
        (&json!("broken"), &json!(1)),
        "{out}"
    );
    assert_eq!(
        (&out["maybeTwice"], &out["givenBack"]),
        (&json!(1), &json!(false))
    );
}

/// Cancel, a released profile and a closed tab while a copy waits for its confirm: the message
/// under way is finished, the original goes back, and no other is taken. The audit entry says that
/// one was under way.
#[tokio::test]
async fn a_batch_that_is_cut_short_finishes_its_message_and_takes_no_other() {
    for how in ["cancel", "disconnect", "close"] {
        let mut m = Moves::start().await;
        m.move_all(2, "failed", "mute").await;
        m.asked("publish mute").await;
        match how {
            "cancel" => m.tab.cancel(2).await,
            "disconnect" => {
                let input = json!({ "connId": m.conn });
                m.tab.call(3, "rabbitmq.disconnect", input).await;
                m.tab.result(3).await;
            }
            _ => {
                let data = m.server._dir.path().to_path_buf();
                m.tab.disconnect().await;
                let until = Instant::now() + Duration::from_secs(20);
                let ended = || {
                    let all = entries(&data, "rabbitmq.messages.moveAll");
                    all.into_iter().find(|l| l.contains("\"count\""))
                };
                while ended().is_none() {
                    assert!(Instant::now() < until, "no completion in the audit log");
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                let entry = ended().unwrap();
                assert!(entry.contains("under_way"), "{entry}");
            }
        }
        // Nothing is given up while the copy may still be confirmed.
        assert_eq!(m.amqp.events(), ["get 1", "publish mute"], "{how}");
        let hub = std::sync::Arc::clone(m.server.server.hub());
        assert!(!hub.finishing().is_empty(), "{how}");
        // A stop waits for that confirm a moment only, and still gives the message back.
        let started = Instant::now();
        m.server.server.shutdown().await.unwrap();
        assert!(started.elapsed() < Duration::from_secs(8));
        assert!(hub.finishing().is_empty(), "{how}: the stop left it behind");
        assert_eq!(
            m.amqp.events(),
            ["get 1", "publish mute", "nack 0"],
            "{how}"
        );
    }
}

/// A browser that takes no progress does not hold the batch up, and progress is lines of JSON.
#[tokio::test]
async fn the_batch_does_not_wait_for_its_reader() {
    let mut m = Moves::start().await;
    m.move_all(2, "failed", "fine").await;
    // No credit was given.
    m.asked("nack 0").await;
    m.move_all(3, "failed", "mute").await;
    m.tab.credit(3, 8).await;
    let line = m.tab.chunk(3).await;
    let line: Value = serde_json::from_slice(&line).unwrap();
    assert_eq!(line, json!({ "done": 0, "total": 3 }));
    m.tab.cancel(3).await;
}

/// The names and the count are in the audit log, and nothing of the message.
#[tokio::test]
async fn a_move_is_recorded_with_its_queues_and_count() {
    let mut m = Moves::start().await;
    m.move_all(2, "failed", "fine").await;
    m.end(2).await;
    m.tab.disconnect().await;
    let data = m.server._dir.path().to_path_buf();
    m.server.server.shutdown().await.unwrap();
    let all = entries(&data, "rabbitmq.messages.moveAll");
    let entry = all.iter().find(|l| l.contains("\"count\"")).unwrap();
    for part in [
        r#""vhost":"shop""#,
        r#""source":"failed""#,
        r#""target":"fine""#,
        r#""count":"3""#,
    ] {
        assert!(entry.contains(part), "{part}: {entry}");
    }
    assert!(!entry.contains("under_way"), "{entry}");
}

/// Without AMQP nothing can be moved, and the answer says what is missing; creating, deleting and
/// purging need the HTTP API only.
#[tokio::test]
async fn without_amqp_only_what_moves_messages_is_refused() {
    let (broker, http) = start_broker(None).await;
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut p = profile(&format!("http://{http}/broker"), PASSWORD);
    p["amqp"] = Value::Null;
    tab.call(1, "rabbitmq.connect", json!({ "profile": p }))
        .await;
    let conn = tab.result(1).await["connId"].clone();
    // Its AMQP address answers nobody.
    let (_, other) = start_broker(None).await;
    let unreachable = connected(&mut tab, other).await;
    let hash = "0".repeat(64);
    let of = |more: Value| {
        let mut input = json!({ "vhost": "shop", "queue": "failed" });
        input
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        input
    };
    let selected = json!({ "messages": [hash], "looked": 1 });
    let target = json!({ "kind": "queue", "name": "jobs" });
    let mut id = 10;
    for (procedure, input) in [
        ("rabbitmq.messages.return", of(selected.clone())),
        ("rabbitmq.messages.returnAll", of(json!({}))),
        (
            "rabbitmq.messages.move",
            of(json!({ "messages": [hash], "looked": 1, "target": target })),
        ),
        ("rabbitmq.messages.moveAll", of(json!({ "target": target }))),
        ("rabbitmq.messages.discard", of(selected)),
    ] {
        for (conn, code) in [
            (&conn, Code::InvalidArgument),
            (&json!(unreachable), Code::Unavailable),
        ] {
            id += 1;
            let mut input = input.clone();
            input["connId"] = conn.clone();
            tab.call_answered(id, procedure, input).await;
            let error = tab.error(id, code).await;
            assert!(error.message.contains("this needs AMQP"), "{error:?}");
            if code == Code::InvalidArgument {
                assert_eq!(error.details.unwrap()["field"], "amqp.addresses");
            }
        }
    }
    assert!(broker.changed().is_empty() && broker.posted("").is_empty());

    let binding = json!({ "vhost": "shop", "source": "dead", "destination": "failed",
        "destinationType": "queue", "routingKey": "a.*" });
    let mut other_key = binding.clone();
    other_key["routingKey"] = json!("b");
    let queue = |name: &str| json!({ "vhost": "shop", "name": name });
    let classic = |name: &str| json!({ "vhost": "shop", "name": name, "type": "classic" });
    for (procedure, input, answer, sent) in [
        (
            "rabbitmq.queues.create",
            json!({ "vhost": "shop", "name": "a/b", "type": "quorum",
                "arguments": { "x-max-length": 5 } }),
            Ok(json!({ "created": true })),
            "PUT /broker/api/queues/shop/a%2Fb?",
        ),
        (
            "rabbitmq.queues.create",
            classic("same"),
            Ok(json!({ "created": false })),
            "PUT /broker/api/queues/shop/same?",
        ),
        (
            "rabbitmq.queues.create",
            classic("other"),
            Err(Code::FailedPrecondition),
            "PUT /broker/api/queues/shop/other?",
        ),
        (
            "rabbitmq.queues.create",
            json!({ "vhost": "shop", "name": "a", "type": "quorum",
                "arguments": { "x-queue-type": "classic" } }),
            Err(Code::InvalidArgument),
            "",
        ),
        (
            "rabbitmq.queues.purge",
            queue("failed"),
            Ok(json!({})),
            "DELETE /broker/api/queues/shop/failed/contents?",
        ),
        (
            "rabbitmq.queues.delete",
            json!({ "vhost": "shop", "name": "failed", "ifEmpty": true, "ifUnused": true }),
            Ok(json!({})),
            "DELETE /broker/api/queues/shop/failed?if-empty=true&if-unused=true",
        ),
        (
            "rabbitmq.exchanges.create",
            json!({ "vhost": "shop", "name": "x", "type": "topic" }),
            Ok(json!({ "created": true })),
            "PUT /broker/api/exchanges/shop/x?",
        ),
        (
            "rabbitmq.exchanges.delete",
            queue("x"),
            Ok(json!({})),
            "DELETE /broker/api/exchanges/shop/x?",
        ),
        (
            "rabbitmq.bindings.create",
            binding.clone(),
            Ok(json!({})),
            "",
        ),
        (
            "rabbitmq.bindings.delete",
            binding,
            Ok(json!({})),
            "DELETE /broker/api/bindings/shop/e/dead/q/failed/a.%252A?",
        ),
        (
            "rabbitmq.bindings.delete",
            other_key,
            Err(Code::NotFound),
            "",
        ),
    ] {
        id += 1;
        let mut input = input;
        input["connId"] = conn.clone();
        tab.call_answered(id, procedure, input.clone()).await;
        match answer {
            Ok(expected) => assert_eq!(tab.result(id).await, expected, "{procedure}"),
            Err(code) => drop(tab.error(id, code).await),
        }
        let changed = broker.changed();
        let paths: Vec<&str> = changed.iter().map(|(path, _)| path.as_str()).collect();
        let expected: Vec<&str> = Some(sent).filter(|s| !s.is_empty()).into_iter().collect();
        assert_eq!(paths, expected, "{procedure}");
        if input["name"] == "a/b" {
            assert_eq!(
                changed[0].1,
                json!({ "durable": true, "auto_delete": false,
                    "arguments": { "x-max-length": 5, "x-queue-type": "quorum" } })
            );
        }
    }
    let bound = broker.posted("/q/failed");
    assert_eq!(bound, [json!({ "routing_key": "a.*", "arguments": {} })]);
    // Without a name the path would be the whole list's.
    for procedure in ["rabbitmq.queues.create", "rabbitmq.exchanges.create"] {
        id += 1;
        let input = json!({ "connId": conn, "vhost": "shop", "name": "", "type": "classic" });
        tab.call(id, procedure, input).await;
        tab.error(id, Code::InvalidArgument).await;
    }
    assert!(broker.changed().is_empty());
}

/// Refused before anything is taken.
#[tokio::test]
async fn what_can_be_known_to_be_wrong_takes_nothing() {
    let mut m = Moves::start().await;
    m.amqp.clear();
    let hash = "a".repeat(64);
    let base = json!({ "connId": m.conn, "vhost": "shop", "queue": "failed", "messages": [hash],
        "looked": 1, "target": { "kind": "queue", "name": "jobs" } });
    let queue = |name: &str| json!({ "target": { "kind": "queue", "name": name } });
    for (id, more) in [
        queue("failed"),
        queue("mightyconsole.live.abc"),
        queue("amq.rabbitmq.reply-to"),
        queue(""),
        json!({ "target": { "kind": "exchange", "name": "", "routingKey": "failed" } }),
        json!({ "queue": "" }),
        json!({ "queue": "log" }),
        json!({ "messages": [] }),
        json!({ "messages": ["not a hash"] }),
        json!({ "looked": 0 }),
        json!({ "looked": 501 }),
    ]
    .into_iter()
    .enumerate()
    {
        let id = u32::try_from(id).unwrap() + 2;
        let mut input = base.clone();
        input
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        // An empty queue has no name to type: refused before that.
        if more["queue"] == "" {
            m.tab.call(id, "rabbitmq.messages.move", input).await;
            assert_eq!(m.tab.frame(id).await.kind, Kind::Error);
            continue;
        }
        m.tab.confirmed(id, "rabbitmq.messages.move", input).await;
        m.tab.error(id, Code::InvalidArgument).await;
    }
    assert_eq!(m.amqp.events(), Vec::<String>::new());
}

/// Return and creating need `rabbitmq.write`; whatever can lose a message `rabbitmq.destroy`, which
/// an operator does not have. Every refusal is in the audit log, and nothing reaches RabbitMQ.
#[tokio::test]
async fn a_viewer_and_an_operator_may_not_lose_messages() {
    let (broker, addr) = start_broker(None).await;
    for (role, allowed) in [("viewer", "read"), ("operator", "write")] {
        let server = start_with_durable_audit(StartOptions::default()).await;
        let policy = server.server.policy();
        policy.update(|p| p.default_role = Some(role.into()));
        let admin = server.server.store().account_by_username("admin");
        let admin = admin.unwrap().unwrap().principal_id();
        let admin = server.browser_as(&admin, &[]).await;
        let mut tab = server.tab(&admin).await;
        let team = json!({ "tool": "rabbitmq", "name": "Team", "owner": { "kind": "shared" },
            "secrets": { "password": PASSWORD },
            "fields": { "managementUrl": format!("http://{addr}/broker"), "username": "app" } });
        tab.call(1, "profiles.create", team).await;
        let team = tab.result(1).await["id"].clone();
        let person = server.browser_as("human:oidc:vera", &[]).await;
        let mut tab = server.tab(&person).await;
        tab.call(1, "rabbitmq.connect", json!({ "profileId": team }))
            .await;
        let conn = tab.result(1).await["connId"].clone();
        let input = json!({ "connId": conn, "vhost": "shop", "queue": "failed", "name": "failed",
            "messages": ["0".repeat(64)], "looked": 1, "target": { "kind": "queue", "name": "jobs" },
            "type": "classic", "source": "dead", "destination": "failed",
            "destinationType": "queue", "routingKey": "a.*" });
        let mut refused = Vec::new();
        for (i, (procedure, perm)) in [
            ("rabbitmq.messages.destinations", "read"),
            ("rabbitmq.messages.return", "write"),
            ("rabbitmq.messages.returnAll", "write"),
            ("rabbitmq.queues.create", "write"),
            ("rabbitmq.exchanges.create", "write"),
            ("rabbitmq.bindings.create", "write"),
            ("rabbitmq.messages.move", "destroy"),
            ("rabbitmq.messages.moveAll", "destroy"),
            ("rabbitmq.messages.discard", "destroy"),
            ("rabbitmq.queues.purge", "destroy"),
            ("rabbitmq.queues.delete", "destroy"),
            ("rabbitmq.exchanges.delete", "destroy"),
            ("rabbitmq.bindings.delete", "destroy"),
        ]
        .into_iter()
        .enumerate()
        {
            let id = u32::try_from(i).unwrap() + 2;
            tab.call(id, procedure, input.clone()).await;
            if perm == "read" || perm == allowed {
                let frame = tab.frame(id).await;
                let text = String::from_utf8_lossy(&frame.payload).into_owned();
                assert!(
                    !text.contains("PermissionDenied"),
                    "{role} {procedure}: {text}"
                );
                continue;
            }
            let error = tab.error(id, Code::PermissionDenied).await;
            assert_eq!(error.details.unwrap()["perm"], format!("rabbitmq.{perm}"));
            refused.push(procedure);
        }
        assert_eq!(refused.len(), if role == "viewer" { 12 } else { 7 });
        let deleted = broker
            .changed()
            .into_iter()
            .any(|(what, _)| what.starts_with("DELETE"));
        assert!(!deleted, "{role}");
        tab.disconnect().await;
        let data = server._dir.path().to_path_buf();
        server.server.shutdown().await.unwrap();
        for procedure in refused {
            let denied = entries(&data, procedure).iter().any(|l| l.contains("Deny"));
            assert!(denied, "{role}: {procedure} is not refused in the log");
        }
    }
}

/// A tab closed while a message is on its way to this server: the message is finished, and the
/// entry of the audit log, written before that, says that one more may have gone.
#[tokio::test]
async fn a_call_cut_off_before_its_message_came_is_recorded_with_one_under_way() {
    let same = Delivery::mock(1, "".into(), "".into(), false, b"x".to_vec());
    let selected = json!({ "messages": [hash(&same)], "looked": 1 });
    let target = json!({ "target": { "kind": "queue", "name": "fine" } });
    for (procedure, more) in [
        ("rabbitmq.messages.discard", selected),
        ("rabbitmq.messages.moveAll", target),
    ] {
        let mut m = Moves::start().await;
        let mut input = json!({ "connId": m.conn, "vhost": "shop", "queue": "slow" });
        let more = more.as_object().unwrap().clone();
        input.as_object_mut().unwrap().extend(more);
        m.tab.confirmed(2, procedure, input).await;
        m.asked("get 1").await;
        let amqp = m.amqp.clone();
        m.tab.disconnect().await;
        eventually("the ack", || amqp.events().iter().any(|e| e == "ack 1")).await;
        let data = m.server._dir.path().to_path_buf();
        m.server.server.shutdown().await.unwrap();
        let all = entries(&data, procedure);
        let entry = all.iter().find(|l| l.contains("\"count\"")).unwrap();
        assert!(entry.contains(r#""count":"0""#), "{entry}");
        assert!(entry.contains(r#""under_way":"1""#), "{entry}");
    }
}

/// RabbitMQ gives no message at all: the entry does not hint that one may have gone.
#[tokio::test]
async fn a_queue_that_gives_nothing_is_recorded_with_none_under_way() {
    let mut m = Moves::start().await;
    m.move_all(2, "locked", "fine").await;
    let out = m.end(2).await;
    assert!(out.to_string().contains("RESOURCE_LOCKED"), "{out}");
    let data = m.server._dir.path().to_path_buf();
    m.server.server.shutdown().await.unwrap();
    let all = entries(&data, "rabbitmq.messages.moveAll");
    let entry = all.iter().find(|l| l.contains("\"count\"")).unwrap();
    assert!(entry.contains(r#""count":"0""#), "{entry}");
    assert!(!entry.contains("under_way"), "{entry}");
}

/// An exchange of RabbitMQ's own types that routes a message nowhere has given it to nobody. What
/// a plugin's exchange did before it said so is not known.
#[tokio::test]
async fn unroutable_through_a_plugins_exchange_may_have_left_a_copy() {
    let mut m = Moves::start().await;
    for (id, exchange, twice) in [(2, "fanout", 0), (3, "plugin", 1)] {
        let input = json!({ "connId": m.conn, "vhost": "shop", "queue": "failed",
            "target": { "kind": "exchange", "name": exchange, "routingKey": "unrouted" } });
        m.tab
            .confirmed(id, "rabbitmq.messages.moveAll", input)
            .await;
        let out = m.end(id).await;
        assert_eq!(out["stopped"]["reason"], "unroutable", "{out}");
        assert_eq!(out["maybeTwice"], twice, "{exchange}: {out}");
    }
}

/// A Return goes through the message's own exchange only by bindings read for that message.
#[tokio::test]
async fn a_return_reads_the_bindings_for_every_message() {
    let mut m = Moves::start().await;
    let input = json!({ "connId": m.conn, "vhost": "shop", "queue": "died" });
    m.tab.call(2, "rabbitmq.messages.returnAll", input).await;
    let out = m.end(2).await;
    assert_eq!(
        (&out["done"], &out["rekeyed"]),
        (&json!(3), &json!(0)),
        "{out}"
    );
    let sent = m.amqp.events();
    assert_eq!(sent.iter().filter(|e| *e == "publish k").count(), 3);
    let bindings = "/broker/api/exchanges/shop/direct/bindings/source";
    let read = m.http.paths().iter().filter(|p| *p == bindings).count();
    assert_eq!(read, 3);
}

/// RabbitMQ reads `%2E%2E` as `..` and climbs: no request leaves with such a name in its path.
#[tokio::test]
async fn a_name_that_is_a_dot_segment_never_leaves() {
    let mut m = Moves::start().await;
    let before = m.http.paths();
    m.amqp.clear();
    let mut id = 1;
    for dots in [".", ".."] {
        let vhost = json!({ "vhost": dots, "name": "vhosts", "queue": "vhosts" });
        let name = json!({ "vhost": "shop", "name": dots, "queue": dots });
        for place in [vhost, name] {
            let mut input = json!({ "connId": m.conn, "messages": ["0".repeat(64)], "looked": 1,
                "streamId": "s", "source": "x", "destination": dots, "destinationType": "queue",
                "routingKey": "", "target": { "kind": "queue", "name": "jobs" } });
            let place = place.as_object().unwrap().clone();
            input.as_object_mut().unwrap().extend(place);
            for procedure in [
                "rabbitmq.queues.get",
                "rabbitmq.queues.create",
                "rabbitmq.queues.purge",
                "rabbitmq.queues.delete",
                "rabbitmq.exchanges.get",
                "rabbitmq.exchanges.create",
                "rabbitmq.exchanges.delete",
                "rabbitmq.bindings.create",
                "rabbitmq.bindings.delete",
                "rabbitmq.messages.get",
                "rabbitmq.messages.return",
                "rabbitmq.messages.returnAll",
                "rabbitmq.messages.move",
                "rabbitmq.messages.moveAll",
                "rabbitmq.messages.discard",
            ] {
                id += 1;
                let mut input = input.clone();
                input["type"] = json!("classic");
                m.tab.call_answered(id, procedure, input.clone()).await;
                let error = m.tab.error(id, Code::InvalidArgument).await;
                assert!(error.message.contains("HTTP API"), "{procedure}: {error:?}");
            }
        }
        // A binding whose own name in the API is such a segment.
        let input = json!({ "connId": m.conn, "vhost": "shop", "source": "dead",
            "destination": "dotted", "destinationType": "queue", "routingKey": dots });
        id += 1;
        m.tab.confirmed(id, "rabbitmq.bindings.delete", input).await;
        let error = m.tab.error(id, Code::InvalidArgument).await;
        assert!(error.message.contains("binding"), "{error:?}");
        // Where such an exchange leads is not known, so nothing is moved there.
        let input = json!({ "connId": m.conn, "vhost": "shop", "queue": "failed",
            "target": { "kind": "exchange", "name": dots, "routingKey": "k" } });
        id += 1;
        m.tab
            .confirmed(id, "rabbitmq.messages.moveAll", input)
            .await;
        let out = m.end(id).await;
        assert_eq!(out["stopped"]["reason"], "routeUnknown", "{out}");
    }
    assert!(!m.amqp.events().iter().any(|e| e.starts_with("publish")));
    let mut after = m.http.paths();
    after.retain(|p| !before.contains(p));
    after.dedup();
    let allowed = [
        "/broker/api/bindings/shop/e/dead/q/dotted",
        "/broker/api/queues/shop/failed",
    ];
    assert_eq!(after, allowed);
    assert!(m.http.changed().is_empty());
}
