#![cfg(feature = "lab-tests")]
//! Return, Move and Discard (DOC-36 §6.7) and creating, deleting and purging (§8) against the
//! lab's RabbitMQ 4.4 and 4.2: `lab up rabbitmq`. Every queue, exchange and policy is the test's
//! own, `mc-labtest.*`, and deleted at the end; the seeded ones are not touched.
//!
//! What fails between taking and acknowledging a message is in [`crate::rabbitmq_moves`].

use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use crate::rabbitmq::{read_messages, texts};
use crate::rabbitmq_lab::{Own, Session, admin_at, creds, nodes, numbered, profile};
use crate::rabbitmq_moves::batch_end;
use crate::support::*;
use ambidex::Code;
use hyper::Method;
use lapin::options::{
    BasicGetOptions, BasicPublishOptions, BasicRejectOptions, ConfirmSelectOptions,
    QueueDeclareOptions,
};
use lapin::types::{AMQPValue, DecimalValue, FieldTable};
use lapin::{BasicProperties, message::Delivery};
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::rabbitmq::client::HttpApi;
use serde_json::{Value, json};

/// One node, with the test's own connections to it.
struct Lab {
    own: Own,
    api: HttpApi,
    c: Value,
    url: Value,
    version: &'static str,
    /// Queues and exchanges to delete, as paths of the HTTP API.
    made: Vec<String>,
}

type Arguments = Vec<(&'static str, AMQPValue)>;

fn string(s: &str) -> AMQPValue {
    AMQPValue::LongString(s.into())
}

fn labs() -> Vec<Lab> {
    let c = creds();
    let of = |(version, url): (&'static str, Value)| {
        let connect = serde_json::from_value(profile(&c, &url, "administrator")).unwrap();
        Lab {
            own: Own::new(&c, &url),
            api: HttpApi::new(&connect, Via::Direct).unwrap(),
            c: c.clone(),
            url,
            version,
            made: Vec::new(),
        }
    };
    nodes(&c).into_iter().map(of).collect()
}

impl Lab {
    async fn session(&self) -> Session {
        Session::open(profile(&self.c, &self.url, "administrator")).await
    }

    async fn queue(&mut self, tag: &str, kind: &str, more: &[(&str, AMQPValue)]) -> String {
        let name = self.own.declare(tag, kind, more).await;
        self.made.push(format!("/api/queues/%2F/{name}"));
        name
    }

    /// Makes an exchange over the HTTP API.
    async fn exchange(&mut self, tag: &str, kind: &str, arguments: Value) -> String {
        let name = format!("mc-labtest.{}.{tag}", std::process::id());
        let body = json!({ "type": kind, "durable": true, "arguments": arguments });
        let path = ["exchanges", "/", &name];
        let made = self
            .api
            .change(Method::PUT, &path, &[], Some(&body), "vhost");
        made.await.unwrap();
        self.made.push(format!("/api/exchanges/%2F/{name}"));
        name
    }

    async fn bind(&self, source: &str, queue: &str, key: &str) {
        let body = json!({ "routing_key": key, "arguments": {} });
        let path = ["bindings", "/", "e", source, "q", queue];
        let made = self
            .api
            .change(Method::POST, &path, &[], Some(&body), "queue");
        made.await.unwrap();
    }

    /// A binding with arguments, of a headers exchange.
    async fn bind_with(&self, source: &str, queue: &str, arguments: Value) {
        let body = json!({ "routing_key": "", "arguments": arguments });
        let path = ["bindings", "/", "e", source, "q", queue];
        let made = self
            .api
            .change(Method::POST, &path, &[], Some(&body), "queue");
        made.await.unwrap();
    }

    async fn send(&self, exchange: &str, key: &str, body: &str, properties: BasicProperties) {
        let (_lease, channel) = self.own.channel().await;
        let confirms = ConfirmSelectOptions::default();
        channel.confirm_select(confirms).await.unwrap();
        let options = BasicPublishOptions {
            mandatory: true,
            ..BasicPublishOptions::default()
        };
        let sent = channel
            .basic_publish(
                exchange.into(),
                key.into(),
                options,
                body.as_bytes(),
                properties,
            )
            .await
            .unwrap()
            .await
            .unwrap();
        assert!(matches!(sent, lapin::Confirmation::Ack(None)), "{sent:?}");
    }

    /// Rejects the next message of `queue`: RabbitMQ makes it a dead letter.
    async fn reject(&self, queue: &str) {
        let (_lease, channel) = self.own.channel().await;
        let options = BasicGetOptions { no_ack: false };
        let got = channel.basic_get(queue.into(), options).await.unwrap();
        let tag = got.expect("a message").delivery.delivery_tag;
        let options = BasicRejectOptions { requeue: false };
        channel.basic_reject(tag, options).await.unwrap();
        channel.close(200, "OK".into()).await.unwrap();
    }

    /// Takes every message out of `queue`.
    async fn drain(&self, queue: &str) -> Vec<Delivery> {
        let (_lease, channel) = self.own.channel().await;
        let mut out = Vec::new();
        let options = BasicGetOptions { no_ack: true };
        while let Some(got) = channel.basic_get(queue.into(), options).await.unwrap() {
            out.push(got.delivery);
        }
        out
    }

    async fn bodies(&self, queue: &str) -> Vec<String> {
        let all = self.drain(queue).await;
        all.into_iter()
            .map(|d| String::from_utf8(d.data).unwrap())
            .collect()
    }

    /// Waits until `queue` has figures, which the HTTP API shows some seconds after it was made.
    async fn is_old(&self, queue: &str) {
        let until = Instant::now() + Duration::from_secs(30);
        loop {
            let q = self.api.get(&["queues", "/", queue], "queue").await;
            let q = q.unwrap();
            let known = !q["effective_policy_definition"].is_null();
            if known {
                return;
            }
            assert!(Instant::now() < until, "{queue}: {q}");
            tokio::time::sleep(Duration::from_millis(200)).await;
        }
    }

    async fn clean(self) {
        for path in &self.made {
            let status = admin_at(&self.c, &self.url, "DELETE", path).await;
            assert!(matches!(status, 204 | 404), "{path}: {status}");
        }
    }
}

/// Runs a batch to its end.
async fn batch(s: &mut Session, procedure: &str, input: Value) -> Value {
    let id = s.send(procedure, input).await;
    let (_, summary) = batch_end(&mut s.tab, id).await;
    assert!(summary["end"].is_string(), "{procedure}: {summary}");
    summary
}

fn all(queue: &str) -> Value {
    json!({ "vhost": "/", "queue": queue })
}

fn to_queue(queue: &str, target: &str) -> Value {
    json!({ "vhost": "/", "queue": queue, "target": { "kind": "queue", "name": target } })
}

fn to_exchange(queue: &str, exchange: &str, key: &str) -> Value {
    json!({ "vhost": "/", "queue": queue,
        "target": { "kind": "exchange", "name": exchange, "routingKey": key } })
}

/// The bodies and hashes a look at `queue` shows.
async fn looked(s: &mut Session, queue: &str) -> Vec<(String, String)> {
    let input = s.look(queue, json!({ "count": 500 }));
    let id = s.send("rabbitmq.messages.get", input).await;
    let (batches, _) = read_messages(&mut s.tab, id).await;
    let hash = |p: Option<String>| {
        let p: Value = serde_json::from_str(&p.unwrap()).unwrap();
        p["hash"].as_str().unwrap().to_owned()
    };
    let hashes = texts(&batches, "properties").into_iter().map(hash);
    let bodies = texts(&batches, "payloadText").into_iter();
    bodies.map(Option::unwrap).zip(hashes).collect()
}

/// Every reason for which Return refuses, from the queue's arguments, a policy and an operator
/// policy; the dead letter stays each time. Then the queue is right, and the message goes back
/// without `x-death`.
#[tokio::test]
async fn return_refuses_every_queue_that_could_drop_the_message() {
    let mut labs = labs().into_iter();
    let (new, old) = (labs.next().unwrap(), labs.next().unwrap());
    tokio::join!(refusals(new), refusals(old));
}

async fn refusals(mut lab: Lab) {
    let version = lab.version;
    let dead = lab.queue("ref.dead", "classic", &[]).await;
    let dlx = [
        ("x-dead-letter-exchange", string("")),
        ("x-dead-letter-routing-key", string(&dead)),
    ];
    let origin = lab.queue("ref.origin", "classic", &dlx).await;
    let properties = BasicProperties::default().with_expiration("3600000".into());
    lab.send("", &origin, "precious", properties).await;
    lab.reject(&origin).await;
    lab.own.ready_is(&dead, 1).await;
    lab.own.delete(&origin).await;
    let mut s = lab.session().await;

    let refused = async |s: &mut Session, reason: &str, case: &str| {
        let out = batch(s, "rabbitmq.messages.returnAll", all(&dead)).await;
        assert_eq!(out["stopped"]["reason"], reason, "{version} {case}: {out}");
        let message = out["stopped"]["message"].as_str().unwrap();
        assert!(message.contains("use Move"), "{case}: {message}");
        let done = (&out["done"], &out["end"], &out["givenBack"]);
        assert_eq!(done, (&json!(0), &json!("stopped"), &json!(true)), "{case}");
        assert_eq!(out["maybeTwice"], 0, "{case}");
        lab.own.ready_is(&dead, 1).await;
    };
    refused(&mut s, "queueGone", "no queue").await;

    let long = |n: i64| AMQPValue::LongLongInt(n);
    // The queue's own arguments, and its properties.
    let reject = ("x-overflow", string("reject-publish"));
    let by_argument: Vec<(&str, &str, Arguments)> = vec![
        (
            "messageTtl",
            "classic",
            vec![("x-message-ttl", long(3_600_000))],
        ),
        (
            "messageTtl",
            "quorum",
            vec![("x-message-ttl", long(3_600_000))],
        ),
        ("expires", "classic", vec![("x-expires", long(3_600_000))]),
        ("lengthLimit", "classic", vec![("x-max-length", long(10))]),
        ("lengthLimit", "quorum", vec![("x-max-length", long(10))]),
        (
            "lengthLimit",
            "classic",
            vec![("x-max-length-bytes", long(10_000))],
        ),
        (
            "lengthLimit",
            "classic",
            vec![
                ("x-max-length", long(10)),
                ("x-overflow", string("drop-head")),
            ],
        ),
        (
            "lengthLimit",
            "classic",
            vec![
                ("x-max-length", long(10)),
                ("x-overflow", string("reject-publish-dlx")),
            ],
        ),
        (
            "messageTtl",
            "classic",
            vec![
                ("x-max-length", long(10)),
                reject.clone(),
                ("x-message-ttl", long(3_600_000)),
            ],
        ),
        ("queueType", "stream", vec![]),
    ];
    for (reason, kind, arguments) in by_argument {
        assert_eq!(
            lab.own.declare("ref.origin", kind, &arguments).await,
            origin
        );
        refused(&mut s, reason, &format!("{kind} {arguments:?}")).await;
        lab.own.delete(&origin).await;
    }
    for (reason, exclusive, auto_delete, durable) in [
        ("exclusive", true, false, true),
        ("autoDelete", false, true, true),
        ("notDurable", false, false, false),
    ] {
        // 4.4 makes no such queue any more.
        if !durable && version == "4.4." {
            continue;
        }
        let (_lease, channel) = lab.own.channel().await;
        let options = QueueDeclareOptions {
            durable,
            exclusive,
            auto_delete,
            ..QueueDeclareOptions::default()
        };
        let made = channel.queue_declare(origin.as_str().into(), options, FieldTable::default());
        made.await.unwrap();
        refused(&mut s, reason, reason).await;
        let options = lapin::options::QueueDeleteOptions::default();
        let deleted = channel.queue_delete(origin.as_str().into(), options);
        deleted.await.unwrap();
    }

    // Policies and operator policies on a queue that is right by itself.
    lab.own.declare("ref.origin", "classic", &[]).await;
    let policy = format!("mc-labtest.{}.ref", std::process::id());
    let pattern = format!("^{}$", origin.replace('.', "\\."));
    // An old queue, whose figures RabbitMQ shows: a policy must be seen the moment it is set.
    lab.is_old(&origin).await;
    for (kind, reason, definition) in [
        (
            "policies",
            "messageTtl",
            json!({ "message-ttl": 3_600_000 }),
        ),
        ("policies", "expires", json!({ "expires": 3_600_000 })),
        ("policies", "lengthLimit", json!({ "max-length": 10 })),
        (
            "policies",
            "lengthLimit",
            json!({ "max-length-bytes": 10_000 }),
        ),
        (
            "operator-policies",
            "messageTtl",
            json!({ "message-ttl": 3_600_000 }),
        ),
        (
            "operator-policies",
            "expires",
            json!({ "expires": 3_600_000 }),
        ),
        (
            "operator-policies",
            "lengthLimit",
            json!({ "max-length": 10 }),
        ),
        (
            "operator-policies",
            "lengthLimit",
            json!({ "max-length-bytes": 10_000 }),
        ),
    ] {
        let path = [kind, "/", &policy];
        let body = json!({ "pattern": pattern, "definition": definition, "priority": 99,
            "apply-to": "queues" });
        let set = lab
            .api
            .change(Method::PUT, &path, &[], Some(&body), "vhost");
        set.await.unwrap();
        refused(&mut s, reason, &format!("{kind} {definition}")).await;
        let unset = lab.api.change(Method::DELETE, &path, &[], None, "policy");
        unset.await.unwrap();
    }
    lab.own.delete(&origin).await;

    // A limit that refuses a message instead of dropping one is no obstacle, and a queue made a
    // moment ago is as readable as an old one.
    let limited = [("x-max-length", long(10)), reject];
    lab.own.declare("ref.origin", "classic", &limited).await;
    let [(_, hash)] = &looked(&mut s, &dead).await[..] else {
        panic!("one dead letter");
    };
    let one = json!({ "vhost": "/", "queue": dead, "messages": [hash], "looked": 1 });
    let out = s.ask("rabbitmq.messages.return", one).await;
    assert_eq!(
        (&out["done"], &out["end"]),
        (&json!(1), &json!("done")),
        "{out}"
    );
    lab.own.ready_is(&dead, 0).await;
    let [back] = &lab.drain(&origin).await[..] else {
        panic!("one message");
    };
    assert_eq!(back.data, b"precious");
    let headers = back.properties.headers().as_ref().unwrap().inner();
    let names: Vec<&str> = headers.keys().map(|k| k.as_str()).collect();
    assert_eq!(
        names,
        ["x-mightyconsole-moved-at", "x-mightyconsole-moved-from"]
    );
    assert_eq!(headers["x-mightyconsole-moved-from"], string(&dead));
    assert_eq!(*back.properties.delivery_mode(), Some(2));
    assert_eq!(*back.properties.expiration(), None);
    lab.clean().await;
}

/// RabbitMQ shows a policy among a queue's figures only seconds later. A Return right after it was
/// set on an old queue is refused all the same.
#[tokio::test]
async fn a_policy_set_a_moment_ago_is_seen() {
    for mut lab in labs() {
        let dead = lab.queue("now.dead", "classic", &[]).await;
        let dlx = [
            ("x-dead-letter-exchange", string("")),
            ("x-dead-letter-routing-key", string(&dead)),
        ];
        let origin = lab.queue("now.origin", "classic", &dlx).await;
        lab.send("", &origin, "x", BasicProperties::default()).await;
        lab.reject(&origin).await;
        lab.own.ready_is(&dead, 1).await;
        lab.is_old(&origin).await;
        let mut s = lab.session().await;
        let name = format!("mc-labtest.{}.now", std::process::id());
        let pattern = format!("^{}$", origin.replace('.', "\\."));
        for (kind, reason, definition) in [
            ("policies", "messageTtl", json!({ "message-ttl": 60_000 })),
            (
                "operator-policies",
                "lengthLimit",
                json!({ "max-length": 9 }),
            ),
        ] {
            let path = [kind, "/", &name];
            lab.made.push(format!("/api/{kind}/%2F/{name}"));
            let body = json!({ "pattern": pattern, "definition": definition,
                "apply-to": "queues" });
            let set = lab
                .api
                .change(Method::PUT, &path, &[], Some(&body), "vhost");
            set.await.unwrap();
            let out = batch(&mut s, "rabbitmq.messages.returnAll", all(&dead)).await;
            assert_eq!(out["stopped"]["reason"], reason, "{}: {out}", lab.version);
            let unset = lab.api.change(Method::DELETE, &path, &[], None, "policy");
            unset.await.unwrap();
        }
        lab.clean().await;
    }
}

/// A message that was dead-lettered into the queue it came from, and one that is no dead letter.
#[tokio::test]
async fn return_refuses_what_came_from_here_or_nowhere() {
    for mut lab in labs() {
        let name = format!("mc-labtest.{}.loop", std::process::id());
        let dlx = [
            ("x-dead-letter-exchange", string("")),
            ("x-dead-letter-routing-key", string(&name)),
        ];
        let queue = lab.queue("loop", "classic", &dlx).await;
        assert_eq!(queue, name);
        lab.send("", &queue, "round", BasicProperties::default())
            .await;
        let mut s = lab.session().await;
        let out = batch(&mut s, "rabbitmq.messages.returnAll", all(&queue)).await;
        assert_eq!(out["stopped"]["reason"], "notDeadLetter", "{out}");
        lab.reject(&queue).await;
        lab.own.ready_is(&queue, 1).await;
        let out = batch(&mut s, "rabbitmq.messages.returnAll", all(&queue)).await;
        assert_eq!(out["stopped"]["reason"], "sameQueue", "{out}");
        lab.own.ready_is(&queue, 1).await;
        lab.clean().await;
    }
}

/// A fanout gave the message to three queues, and one of them made it a dead letter: it goes back
/// to that one only. Through an exchange that reaches that queue alone, it keeps its routing key.
#[tokio::test]
async fn a_dead_letter_goes_back_to_one_queue_only() {
    for mut lab in labs() {
        let dead = lab.queue("fan.dead", "quorum", &[]).await;
        let dlx = [
            ("x-dead-letter-exchange", string("")),
            ("x-dead-letter-routing-key", string(&dead)),
        ];
        let fan = lab.exchange("fan", "fanout", json!({})).await;
        let direct = lab.exchange("direct", "direct", json!({})).await;
        let mut queues = Vec::new();
        for tag in ["fan.a", "fan.b", "fan.c"] {
            let queue = lab.queue(tag, "classic", &dlx).await;
            lab.bind(&fan, &queue, "").await;
            queues.push(queue);
        }
        lab.bind(&direct, &queues[0], "only").await;
        lab.send(
            &fan,
            "some.key",
            "from the fanout",
            BasicProperties::default(),
        )
        .await;
        lab.reject(&queues[0]).await;
        lab.own.ready_is(&dead, 1).await;
        lab.send(
            &direct,
            "only",
            "from the direct",
            BasicProperties::default(),
        )
        .await;
        lab.reject(&queues[0]).await;
        lab.own.ready_is(&dead, 2).await;

        let mut s = lab.session().await;
        let out = batch(&mut s, "rabbitmq.messages.returnAll", all(&dead)).await;
        assert_eq!(
            (&out["done"], &out["total"]),
            (&json!(2), &json!(2)),
            "{out}"
        );
        assert_eq!(out["rekeyed"], 1, "{out}");
        lab.own.ready_is(&dead, 0).await;
        let back: Vec<(Vec<u8>, String, String)> = lab
            .drain(&queues[0])
            .await
            .into_iter()
            .map(|d| (d.data, d.exchange.to_string(), d.routing_key.to_string()))
            .collect();
        assert_eq!(
            back,
            [
                (
                    b"from the fanout".to_vec(),
                    String::new(),
                    queues[0].clone()
                ),
                (b"from the direct".to_vec(), direct.clone(), "only".into()),
            ]
        );
        for other in &queues[1..] {
            assert_eq!(lab.bodies(other).await, ["from the fanout"], "one each");
        }
        lab.clean().await;
    }
}

/// The copy goes without `x-death` and the like, so what a headers exchange does with the original
/// says nothing of the copy: here it would go to a queue that drops it.
#[tokio::test]
async fn a_return_does_not_trust_a_headers_exchange() {
    for mut lab in labs() {
        let dead = lab.queue("hdr.dead", "classic", &[]).await;
        let ttl = [("x-message-ttl", AMQPValue::LongLongInt(500))];
        let trap = lab.queue("hdr.trap", "classic", &ttl).await;
        let around = lab.exchange("hdr.around", "fanout", json!({})).await;
        lab.bind(&around, &trap, "").await;
        let to_around = json!({ "alternate-exchange": around });
        let x = lab.exchange("hdr.x", "headers", to_around).await;
        let first = lab
            .queue(
                "hdr.first",
                "classic",
                &[("x-dead-letter-exchange", string(&x))],
            )
            .await;
        let dlx = [
            ("x-dead-letter-exchange", string("")),
            ("x-dead-letter-routing-key", string(&dead)),
        ];
        let origin = lab.queue("hdr.origin", "classic", &dlx).await;
        let arguments = json!({ "x-match": "all-with-x", "x-first-death-queue": first });
        lab.bind_with(&x, &origin, arguments).await;
        lab.send("", &first, "precious", BasicProperties::default())
            .await;
        lab.reject(&first).await;
        lab.own.ready_is(&origin, 1).await;
        lab.reject(&origin).await;
        lab.own.ready_is(&dead, 1).await;
        let mut s = lab.session().await;
        let out = batch(&mut s, "rabbitmq.messages.returnAll", all(&dead)).await;
        assert_eq!(
            (&out["done"], &out["rekeyed"]),
            (&json!(1), &json!(1)),
            "{out}"
        );
        assert_eq!(lab.bodies(&origin).await, ["precious"], "{}", lab.version);
        lab.clean().await;
    }
}

/// Of a move, the bindings are asked with the headers the copy will have: here only a Live view
/// would take it, unless it keeps its `x-first-death-*`.
#[tokio::test]
async fn a_move_asks_where_the_copy_goes_not_the_original() {
    for mut lab in labs() {
        let dead = lab.queue("hdr.from", "classic", &[]).await;
        let dlx = [
            ("x-dead-letter-exchange", string("")),
            ("x-dead-letter-routing-key", string(&dead)),
        ];
        let origin = lab.queue("hdr.first2", "classic", &dlx).await;
        let good = lab.queue("hdr.good", "classic", &[]).await;
        let live = format!("mightyconsole.live.mc-labtest.{}.h", std::process::id());
        let classic = json!({ "durable": true, "arguments": { "x-queue-type": "classic" } });
        let path = ["queues", "/", &live];
        let made = lab
            .api
            .change(Method::PUT, &path, &[], Some(&classic), "vhost");
        made.await.unwrap();
        lab.made.push(format!("/api/queues/%2F/{live}"));
        let x = lab.exchange("hdr.move", "headers", json!({})).await;
        let arguments = json!({ "x-match": "all-with-x", "x-first-death-reason": "rejected" });
        lab.bind_with(&x, &good, arguments).await;
        lab.bind_with(&x, &live, json!({ "x-match": "all" })).await;
        lab.send("", &origin, "precious", BasicProperties::default())
            .await;
        lab.reject(&origin).await;
        lab.own.ready_is(&dead, 1).await;
        let mut s = lab.session().await;
        let mut input = to_exchange(&dead, &x, "");
        let out = batch(&mut s, "rabbitmq.messages.moveAll", input.clone()).await;
        assert_eq!(out["stopped"]["reason"], "onlyLive", "{out}");
        lab.own.ready_is(&dead, 1).await;
        assert_eq!(lab.own.ready(&live).await, 0);
        input["copies"] = json!({ "keepDeathHeaders": true });
        let out = batch(&mut s, "rabbitmq.messages.moveAll", input).await;
        assert_eq!(out["done"], 1, "{out}");
        assert_eq!(lab.bodies(&good).await, ["precious"]);
        lab.clean().await;
    }
}

/// How long a Return of 1,000 messages takes when the bindings are read for each, beside one that
/// needs none.
#[tokio::test]
async fn a_thousand_messages_are_returned() {
    for mut lab in labs() {
        let dead = lab.queue("many.dead", "quorum", &[]).await;
        let dlx = [
            ("x-dead-letter-exchange", string("")),
            ("x-dead-letter-routing-key", string(&dead)),
            ("x-message-ttl", AMQPValue::LongLongInt(1)),
        ];
        let x = lab.exchange("many.x", "direct", json!({})).await;
        let expected = numbered(1000);
        for through in [&x, ""] {
            let origin = lab.own.declare("many.origin", "classic", &dlx).await;
            lab.bind(&x, &origin, &origin).await;
            let (_lease, channel) = lab.own.channel().await;
            for body in &expected {
                let options = BasicPublishOptions::default();
                let p = BasicProperties::default().with_delivery_mode(2);
                let key = origin.as_str().into();
                let sent = channel.basic_publish(through.into(), key, options, body.as_bytes(), p);
                sent.await.unwrap();
            }
            lab.own.ready_is(&dead, 1000).await;
            lab.own.delete(&origin).await;
            let origin = lab.queue("many.origin", "classic", &[]).await;
            lab.bind(&x, &origin, &origin).await;
            let mut s = lab.session().await;
            let started = Instant::now();
            let id = s.send("rabbitmq.messages.returnAll", all(&dead)).await;
            while lab.own.ready(&origin).await < 1000 {
                assert!(started.elapsed() < Duration::from_secs(120));
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            let took = started.elapsed();
            let (_, out) = batch_end(&mut s.tab, id).await;
            assert_eq!(
                (&out["done"], &out["rekeyed"]),
                (&json!(1000), &json!(0)),
                "{out}"
            );
            println!(
                "{} through {through:?}: 1,000 returned in {took:?}",
                lab.version
            );
            assert_eq!(lab.drain(&origin).await.len(), 1000);
            lab.own.delete(&origin).await;
        }
        lab.clean().await;
    }
}

/// A move that routes nowhere, only to a Live view (also through an alternate exchange), or to a
/// queue that is full, stops at that message and leaves every original.
#[tokio::test]
async fn a_move_that_keeps_no_copy_leaves_every_original() {
    for mut lab in labs() {
        let source = lab.queue("mv.from", "quorum", &[]).await;
        let expected = numbered(5);
        let fill = expected.iter().map(|b| b.clone().into_bytes());
        lab.own.fill(&source, fill).await;
        let live = format!("mightyconsole.live.mc-labtest.{}", std::process::id());
        let classic = json!({ "durable": true, "arguments": { "x-queue-type": "classic" } });
        let path = ["queues", "/", &live];
        let made = lab
            .api
            .change(Method::PUT, &path, &[], Some(&classic), "vhost");
        made.await.unwrap();
        lab.made.push(format!("/api/queues/%2F/{live}"));
        let nowhere = lab.exchange("mv.nowhere", "direct", json!({})).await;
        let to_live = lab.exchange("mv.live", "fanout", json!({})).await;
        lab.bind(&to_live, &live, "").await;
        let around = json!({ "alternate-exchange": to_live });
        let around = lab.exchange("mv.around", "direct", around).await;
        let mut s = lab.session().await;
        for (exchange, reason) in [
            (&nowhere, "unroutable"),
            (&to_live, "onlyLive"),
            (&around, "onlyLive"),
            (&"mc-labtest.missing".to_owned(), "refused"),
        ] {
            let input = to_exchange(&source, exchange, "k");
            let out = batch(&mut s, "rabbitmq.messages.moveAll", input).await;
            assert_eq!(out["stopped"]["reason"], reason, "{exchange}: {out}");
            assert_eq!((&out["done"], &out["maybeTwice"]), (&json!(0), &json!(0)));
            lab.own.ready_is(&source, 5).await;
            assert_eq!(lab.own.ready(&live).await, 0);
        }

        // Two messages fit.
        let small = [
            ("x-max-length", AMQPValue::LongLongInt(2)),
            ("x-overflow", string("reject-publish")),
        ];
        let small = lab.queue("mv.small", "classic", &small).await;
        let out = batch(
            &mut s,
            "rabbitmq.messages.moveAll",
            to_queue(&source, &small),
        )
        .await;
        assert_eq!(out["stopped"]["reason"], "refused", "{out}");
        assert_eq!((&out["done"], &out["total"]), (&json!(2), &json!(5)));
        lab.own.ready_is(&source, 3).await;

        // Beside a Live view, a real queue gets the rest.
        let target = lab.queue("mv.to", "classic", &[]).await;
        lab.bind(&to_live, &target, "").await;
        let input = json!({ "vhost": "/", "target": { "kind": "exchange", "name": to_live,
            "routingKey": "k" } });
        let seen = s.ask("rabbitmq.messages.destinations", input).await;
        assert_eq!(
            seen,
            json!({ "queues": [{ "queue": target, "certain": true, "alternate": false,
                "temporary": false }], "count": 1, "live": 1, "unknown": false })
        );
        let input = to_exchange(&source, &to_live, "k");
        let out = batch(&mut s, "rabbitmq.messages.moveAll", input).await;
        assert_eq!(
            (&out["done"], &out["end"]),
            (&json!(3), &json!("done")),
            "{out}"
        );
        assert_eq!(lab.bodies(&target).await, expected[2..]);
        assert_eq!(lab.bodies(&small).await, expected[..2]);
        assert_eq!(lab.own.ready(&source).await, 0);
        lab.clean().await;
    }
}

/// "All" is what was ready at the start: a move whose exchange also takes the copies back to the
/// queue they come from ends all the same.
#[tokio::test]
async fn a_move_of_all_stops_at_the_count_of_the_start() {
    for mut lab in labs() {
        let source = lab.queue("round.from", "classic", &[]).await;
        let target = lab.queue("round.to", "classic", &[]).await;
        let expected = numbered(30);
        let fill = expected.iter().map(|b| b.clone().into_bytes());
        lab.own.fill(&source, fill).await;
        let both = lab.exchange("round", "fanout", json!({})).await;
        lab.bind(&both, &source, "").await;
        let mut s = lab.session().await;
        let input = to_exchange(&source, &both, "");
        let out = batch(&mut s, "rabbitmq.messages.moveAll", input.clone()).await;
        assert_eq!(out["stopped"]["reason"], "onlySource", "{out}");
        lab.bind(&both, &target, "").await;
        let out = batch(&mut s, "rabbitmq.messages.moveAll", input).await;
        let done = (&out["done"], &out["total"], &out["end"]);
        assert_eq!(done, (&json!(30), &json!(30), &json!("done")), "{out}");
        assert_eq!(lab.bodies(&source).await, expected);
        assert_eq!(lab.bodies(&target).await, expected);
        lab.clean().await;
    }
}

/// Selected messages that nobody took before the look are found again; of two that are the same
/// one goes; one that is no longer there is told; the rest stays, in its order on a classic queue.
#[tokio::test]
async fn selected_messages_are_found_by_their_hash() {
    for mut lab in labs() {
        for kind in ["classic", "quorum"] {
            let source = lab.queue(&format!("sel.{kind}"), kind, &[]).await;
            let target = lab.queue(&format!("sel.to.{kind}"), "classic", &[]).await;
            let mut bodies = numbered(60);
            bodies[10] = "same".into();
            bodies[40] = "same".into();
            let fill = bodies.iter().map(|b| b.clone().into_bytes());
            lab.own.fill(&source, fill).await;
            let mut s = lab.session().await;
            let seen = looked(&mut s, &source).await;
            assert_eq!(seen.len(), 60);
            let hash = |i: usize| seen[i].1.clone();
            assert_eq!(hash(10), hash(40));
            let gone = "f".repeat(64);
            let mut input = to_queue(&source, &target);
            input["messages"] = json!([hash(3), hash(10), hash(55), gone]);
            input["looked"] = json!(60);
            let out = s.ask("rabbitmq.messages.move", input).await;
            assert_eq!(
                (&out["done"], &out["total"]),
                (&json!(3), &json!(4)),
                "{out}"
            );
            assert_eq!(
                (&out["end"], &out["notFound"]),
                (&json!("done"), &json!([gone]))
            );
            lab.own.ready_is(&source, 57).await;
            let moved = lab.bodies(&target).await;
            assert_eq!(moved, [&bodies[3], "same", &bodies[55]], "{kind}");

            let input = json!({ "vhost": "/", "queue": source, "messages": [hash(0), hash(40)],
                "looked": 57 });
            let out = s.ask("rabbitmq.messages.discard", input).await;
            assert_eq!(
                (&out["done"], &out["notFound"]),
                (&json!(2), &json!([])),
                "{out}"
            );
            lab.own.ready_is(&source, 55).await;
            let mut left = bodies.clone();
            left.retain(|b| b != "same" && ![&bodies[0], &bodies[3], &bodies[55]].contains(&b));
            let mut there = lab.bodies(&source).await;
            // A quorum queue puts what comes back behind what came back earlier.
            if kind == "quorum" {
                there.sort();
            }
            assert_eq!(there, left, "{} {kind}", lab.version);
        }
        lab.clean().await;
    }
}

/// A copy keeps every property and the type of every header; not the CC that would send it to
/// another queue, nor a `user_id` RabbitMQ would refuse.
#[tokio::test]
async fn a_copy_is_the_message_and_goes_to_one_place() {
    for mut lab in labs() {
        let source = lab.queue("copy.from", "classic", &[]).await;
        let target = lab.queue("copy.to", "classic", &[]).await;
        let other = lab.queue("copy.cc", "classic", &[]).await;
        let mut inner = FieldTable::default();
        inner.insert("deep".into(), AMQPValue::Boolean(true));
        let values = vec![
            ("bool", AMQPValue::Boolean(false)),
            ("i8", AMQPValue::ShortShortInt(-3)),
            ("i16", AMQPValue::ShortInt(-300)),
            ("i32", AMQPValue::LongInt(-70_000)),
            ("i64", AMQPValue::LongLongInt(1 << 40)),
            ("f32", AMQPValue::Float(1.5)),
            ("f64", AMQPValue::Double(-2.25)),
            ("time", AMQPValue::Timestamp(1_700_000_000)),
            ("text", string("héllo")),
            (
                "decimal",
                AMQPValue::DecimalValue(DecimalValue {
                    scale: 2,
                    value: 314,
                }),
            ),
            ("bytes", AMQPValue::ByteArray(vec![0, 255, 7].into())),
            ("void", AMQPValue::Void),
            (
                "list",
                AMQPValue::FieldArray(vec![AMQPValue::LongInt(1), string("x")].into()),
            ),
            ("table", AMQPValue::FieldTable(inner)),
        ];
        let mut headers = FieldTable::default();
        for (name, value) in values {
            headers.insert(name.into(), value);
        }
        let mut expected = headers.clone();
        headers.insert(
            "CC".into(),
            AMQPValue::FieldArray(vec![string(&other)].into()),
        );
        let administrator = lab.c["users"]["administrator"]["user"].as_str().unwrap();
        let properties = BasicProperties::default()
            .with_content_type("application/json".into())
            .with_correlation_id("c".into())
            .with_priority(4)
            .with_expiration("3600000".into())
            .with_user_id(administrator.into());
        let sent = properties.clone().with_headers(headers);
        lab.send("", &source, "{}", sent).await;
        assert_eq!(
            lab.bodies(&other).await,
            ["{}"],
            "RabbitMQ sends it to CC too"
        );

        // Another user of RabbitMQ: it may not publish as the administrator.
        let mut s = Session::open(profile(&lab.c, &lab.url, "policymaker")).await;
        let input = to_queue(&source, &target);
        let out = batch(&mut s, "rabbitmq.messages.moveAll", input).await;
        assert_eq!(out["done"], 1, "{out}");
        assert_eq!(lab.own.ready(&other).await, 0, "the copy went to CC");
        let [copy] = &lab.drain(&target).await[..] else {
            panic!("one message");
        };
        let p = &copy.properties;
        let got = p.headers().as_ref().unwrap();
        for name in ["x-mightyconsole-moved-at", "x-mightyconsole-moved-from"] {
            expected.insert(name.into(), got.inner()[name].clone());
        }
        assert_eq!(*got, expected);
        assert_eq!(p.user_id(), &None);
        let rest = (
            p.content_type(),
            p.correlation_id(),
            p.priority(),
            p.expiration(),
        );
        let of = &properties;
        assert_eq!(
            rest,
            (
                of.content_type(),
                of.correlation_id(),
                of.priority(),
                of.expiration()
            )
        );
        assert_eq!(*p.delivery_mode(), Some(2));
        lab.clean().await;
    }
}

/// What a Move of a dead letter keeps when it is asked to.
#[tokio::test]
async fn a_move_keeps_a_dead_letters_past_when_asked() {
    for mut lab in labs() {
        let dead = lab.queue("past.dead", "classic", &[]).await;
        let target = lab.queue("past.to", "classic", &[]).await;
        let dlx = [
            ("x-dead-letter-exchange", string("")),
            ("x-dead-letter-routing-key", string(&dead)),
        ];
        let origin = lab.queue("past.origin", "classic", &dlx).await;
        let mut s = lab.session().await;
        for (copies, past, expiration) in [
            (Value::Null, false, None),
            (
                json!({ "keepDeathHeaders": true, "restoreExpiration": true }),
                true,
                Some("3600000"),
            ),
        ] {
            let properties = BasicProperties::default().with_expiration("3600000".into());
            lab.send("", &origin, "x", properties).await;
            lab.reject(&origin).await;
            lab.own.ready_is(&dead, 1).await;
            let mut input = to_queue(&dead, &target);
            input["copies"] = copies;
            let out = batch(&mut s, "rabbitmq.messages.moveAll", input).await;
            assert_eq!(out["done"], 1, "{out}");
            let [copy] = &lab.drain(&target).await[..] else {
                panic!("one message");
            };
            let headers = copy.properties.headers().as_ref().unwrap().inner();
            assert_eq!(headers.contains_key("x-death"), past);
            assert_eq!(headers.contains_key("x-first-death-queue"), past);
            let kept = copy.properties.expiration().as_ref();
            assert_eq!(kept.map(|e| e.as_str()), expiration);
        }
        lab.clean().await;
    }
}

/// How many there are of each message in both queues, once all are back. Every message of
/// `expected` must be there.
async fn counted(lab: &Lab, source: &str, target: &str, expected: &[String]) -> (usize, usize) {
    let until = Instant::now() + Duration::from_secs(30);
    let mut last = 0;
    loop {
        let now = lab.own.ready(source).await + lab.own.ready(target).await;
        // The one that was held comes back once RabbitMQ sees that the connection is gone.
        if now as usize >= expected.len() && now == last {
            break;
        }
        last = now;
        assert!(Instant::now() < until, "{now} of {}", expected.len());
        tokio::time::sleep(Duration::from_millis(300)).await;
    }
    let left = lab.bodies(source).await;
    let moved = lab.bodies(target).await;
    let mut count: BTreeMap<&String, usize> = BTreeMap::new();
    for body in left.iter().chain(&moved) {
        *count.entry(body).or_default() += 1;
    }
    let lost: Vec<&String> = expected.iter().filter(|b| !count.contains_key(b)).collect();
    assert!(lost.is_empty(), "{} lost: {lost:?}", lost.len());
    assert_eq!(count.len(), expected.len(), "a message nobody sent");
    let twice: usize = count.values().map(|n| n - 1).sum();
    // In order, whatever happened.
    let mut in_order = moved.clone();
    in_order.sort();
    assert_eq!(moved, in_order);
    (moved.len(), twice)
}

/// A Cancel, a released profile, a closed tab and a server that stops, in the middle of a move:
/// nothing is lost and nothing is there twice.
#[tokio::test(flavor = "multi_thread")]
async fn a_move_that_is_cut_short_loses_and_repeats_nothing() {
    const MANY: usize = 600;
    for mut lab in labs() {
        for how in ["cancel", "disconnect", "close", "stop"] {
            let source = lab.queue(&format!("cut.{how}"), "quorum", &[]).await;
            let target = lab.queue(&format!("cut.to.{how}"), "quorum", &[]).await;
            let expected = numbered(MANY);
            let fill = expected.iter().map(|b| b.clone().into_bytes());
            lab.own.fill(&source, fill).await;
            let mut s = lab.session().await;
            let input = to_queue(&source, &target);
            let id = s.send("rabbitmq.messages.moveAll", input).await;
            let until = Instant::now() + Duration::from_secs(30);
            while lab.own.ready(&target).await < 100 {
                assert!(Instant::now() < until, "the move does not get on");
            }
            let hub = std::sync::Arc::clone(s.server.server.hub());
            assert!(!hub.finishing().is_empty());
            match how {
                "cancel" => s.tab.cancel(id).await,
                "disconnect" => {
                    s.ask("rabbitmq.disconnect", json!({})).await;
                }
                "close" => s.tab.disconnect().await,
                _ => {
                    s.server.server.shutdown().await.unwrap();
                    assert!(hub.finishing().is_empty(), "the stop left it behind");
                }
            }
            eventually("the batch ends", || hub.finishing().is_empty()).await;
            let (moved, twice) = counted(&lab, &source, &target, &expected).await;
            println!("{} {how}: {moved} moved, {twice} twice", lab.version);
            assert!((100..MANY).contains(&moved), "{how}: {moved}");
            assert_eq!(twice, 0, "{how}");
        }
        lab.clean().await;
    }
}

/// What the process that [`a_server_killed_in_a_move_loses_nothing`] kills does: a server, and a
/// tab that moves all messages of a queue. Without the variable it is no test.
const TO_KILL: &str = "MC_LABTEST_MOVE_TO_KILL";

#[tokio::test(flavor = "multi_thread")]
async fn the_server_that_is_killed() {
    let Some(job) = std::env::var_os(TO_KILL) else {
        return;
    };
    let job: Value = serde_json::from_str(job.to_str().unwrap()).unwrap();
    let c = creds();
    let mut s = Session::open(profile(&c, &job["url"], "administrator")).await;
    let id = s
        .send("rabbitmq.messages.moveAll", job["move"].clone())
        .await;
    let (_, summary) = batch_end(&mut s.tab, id).await;
    panic!("the move was over before the kill: {summary}");
}

/// SIGKILL to the process of a server that moves 1,000 messages, at another moment each time: none
/// is lost, and at most the one under way is there twice.
#[tokio::test(flavor = "multi_thread")]
async fn a_server_killed_in_a_move_loses_nothing() {
    const MANY: usize = 1000;
    for mut lab in labs() {
        for (round, kind) in ["classic", "quorum", "classic", "quorum"]
            .into_iter()
            .enumerate()
        {
            let source = lab.queue(&format!("kill.{round}"), kind, &[]).await;
            let target = lab.queue(&format!("kill.to.{round}"), kind, &[]).await;
            let expected = numbered(MANY);
            let fill = expected.iter().map(|b| b.clone().into_bytes());
            lab.own.fill(&source, fill).await;
            let job = json!({ "url": lab.url, "move": to_queue(&source, &target) });
            let mut server = tokio::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "rabbitmq_moves_lab::the_server_that_is_killed",
                    "--nocapture",
                ])
                .env(TO_KILL, job.to_string())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let until = Instant::now() + Duration::from_secs(60);
            let after = 200 + u32::try_from(round).unwrap() * 150;
            while lab.own.ready(&target).await < after {
                assert!(Instant::now() < until, "the move does not get on");
                assert!(server.try_wait().unwrap().is_none(), "it ended by itself");
            }
            server.start_kill().unwrap();
            let status = server.wait().await.unwrap();
            {
                use std::os::unix::process::ExitStatusExt as _;
                assert_eq!(status.signal(), Some(9), "{status}");
            }
            let (moved, twice) = counted(&lab, &source, &target, &expected).await;
            println!(
                "{} {kind}: killed with {moved} of {MANY} moved: 0 lost, {twice} twice",
                lab.version
            );
            assert!((after as usize..MANY).contains(&moved), "{moved}");
            assert!(twice <= 1, "{twice}");
        }
        lab.clean().await;
    }
}

/// Queues, exchanges and bindings are made, found as they are, and deleted; what RabbitMQ refuses
/// is told in its words, and changes nothing.
#[tokio::test]
async fn queues_exchanges_and_bindings_are_made_and_deleted() {
    for mut lab in labs() {
        let mut s = lab.session().await;
        let name = |tag: &str| format!("mc-labtest.{}.{tag}", std::process::id());
        let queue = |tag: &str, more: Value| {
            let mut input = json!({ "vhost": "/", "name": name(tag) });
            let more = more.as_object().unwrap().clone();
            input.as_object_mut().unwrap().extend(more);
            input
        };
        for kind in ["classic", "quorum", "stream"] {
            let tag = format!("made.{kind}");
            lab.made.push(format!("/api/queues/%2F/{}", name(&tag)));
            let input = queue(&tag, json!({ "type": kind }));
            let made = s.ask("rabbitmq.queues.create", input.clone()).await;
            assert_eq!(made["created"], true);
            let made = s.ask("rabbitmq.queues.create", input).await;
            assert_eq!(made["created"], false, "it was there");
            let q = s.ask("rabbitmq.queues.get", queue(&tag, json!({}))).await;
            assert_eq!(
                (&q["type"], &q["durable"]),
                (&json!(kind), &json!(true)),
                "{q}"
            );
        }
        let other = queue(
            "made.classic",
            json!({ "type": "classic", "arguments": { "x-max-length": 5 } }),
        );
        let error = s
            .refused("rabbitmq.queues.create", other, Code::FailedPrecondition)
            .await;
        assert_eq!(error["kind"], "Conflict", "{error}");

        // A stream has nothing to purge or to move.
        let (classic, quorum) = (name("made.classic"), name("made.quorum"));
        let stream = queue("made.stream", json!({}));
        s.refused("rabbitmq.queues.purge", stream, Code::InvalidArgument)
            .await;
        let input = to_queue(&name("made.stream"), &classic);
        s.refused("rabbitmq.messages.moveAll", input, Code::InvalidArgument)
            .await;

        for (tag, queue_name) in [("made.classic", &classic), ("made.quorum", &quorum)] {
            let two = [b"1".to_vec(), b"2".to_vec()];
            lab.own.fill(queue_name, two).await;
            // A quorum queue does not take the condition at all.
            let input = queue(tag, json!({ "ifEmpty": true }));
            s.refused("rabbitmq.queues.delete", input, Code::InvalidArgument)
                .await;
            lab.own.ready_is(queue_name, 2).await;
            s.ask("rabbitmq.queues.purge", queue(tag, json!({}))).await;
            lab.own.ready_is(queue_name, 0).await;
        }

        let x = queue("made.x", json!({ "type": "topic", "internal": false }));
        lab.made
            .push(format!("/api/exchanges/%2F/{}", name("made.x")));
        let made = s.ask("rabbitmq.exchanges.create", x).await;
        assert_eq!(made["created"], true);
        let bind = |key: &str, arguments: Value| {
            json!({ "vhost": "/", "source": name("made.x"), "destination": classic,
                "destinationType": "queue", "routingKey": key, "arguments": arguments })
        };
        let of = json!({ "vhost": "/", "of": { "kind": "from", "name": name("made.x") } });
        for (key, arguments) in [
            ("a.*", json!({})),
            ("a.*", json!({ "n": 1 })),
            ("", json!({})),
            ("sl/ash %2F~é", json!({})),
        ] {
            let binding = bind(key, arguments);
            s.ask("rabbitmq.bindings.create", binding).await;
        }
        let all = s.ask("rabbitmq.bindings.list", of.clone()).await;
        assert_eq!(all["total"], 4, "{all}");
        let absent = bind("a.*", json!({ "n": 2 }));
        s.refused("rabbitmq.bindings.delete", absent, Code::NotFound)
            .await;
        for (key, arguments, left) in [
            ("a.*", json!({ "n": 1 }), 3),
            ("sl/ash %2F~é", json!({}), 2),
            ("", json!({}), 1),
        ] {
            let binding = bind(key, arguments);
            s.ask("rabbitmq.bindings.delete", binding).await;
            let all = s.ask("rabbitmq.bindings.list", of.clone()).await;
            assert_eq!(all["total"], left, "{key}: {all}");
        }
        let used = queue("made.x", json!({ "ifUnused": true }));
        s.refused("rabbitmq.exchanges.delete", used, Code::InvalidArgument)
            .await;
        s.ask("rabbitmq.exchanges.delete", queue("made.x", json!({})))
            .await;
        for tag in ["made.classic", "made.quorum", "made.stream"] {
            s.ask("rabbitmq.queues.delete", queue(tag, json!({}))).await;
            let gone = queue(tag, json!({}));
            s.refused("rabbitmq.queues.delete", gone, Code::NotFound)
                .await;
        }
        // RabbitMQ's own exchanges stay.
        let own = json!({ "vhost": "/", "name": "amq.topic" });
        s.refused("rabbitmq.exchanges.delete", own, Code::PermissionDenied)
            .await;
        lab.clean().await;
    }
}
