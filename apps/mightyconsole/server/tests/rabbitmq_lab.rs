//! The RabbitMQ tool against the test lab (DOC-36, TSK-347, TSK-348): RabbitMQ 4.4 and 4.2, each
//! tag, HTTPS, AMQP with and without TLS, a path prefix, the lists, looking at messages and
//! publishing. The tests make their own queues and delete them; the seeded data stays as it is. Needs `pnpm --filter @byterygon/mightyconsole lab up rabbitmq`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration rabbitmq_lab::`.
#![cfg(feature = "lab-tests")]

use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::rabbitmq::{read_messages, texts};
use crate::support::*;
use ambidex::Code;
use lapin::Channel;
use lapin::options::{QueueDeclareOptions, QueueDeleteOptions};
use lapin::types::{AMQPValue, FieldTable};
use mightyconsole_server::core::ToolErrorKind;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::rabbitmq::amqp::{Amqp, Lease, Purpose};
use mightyconsole_server::tools::rabbitmq::client::HttpApi;
use mightyconsole_server::tools::rabbitmq::lists::looking;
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

pub(crate) fn creds() -> Value {
    serde_json::from_str::<Value>(&file("credentials.json")).unwrap()["rabbitmq"].clone()
}

/// The two nodes: their version and the HTTP API's address (4.2's is under a path prefix).
pub(crate) fn nodes(c: &Value) -> [(&'static str, Value); 2] {
    [
        ("4.4.", c["managementUrl"].clone()),
        ("4.2.", c["v42"]["managementUrl"].clone()),
    ]
}

pub(crate) fn profile(c: &Value, url: &Value, tag: &str) -> Value {
    let user = &c["users"][tag];
    // The AMQP address of the same node.
    let old = *url == c["v42"]["managementUrl"];
    let c = if old {
        &json!({ "vhost": c["vhost"], "amqp": c["v42"]["amqp"] })
    } else {
        c
    };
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
            assert_eq!(connected["amqp"], json!({ "state": "ok" }));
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
    assert_eq!(tested["amqp"], json!({ "state": "ok" }));
    tab.call(2, "rabbitmq.test", draft(&json!("not-the-password")))
        .await;
    let tested = tab.result(2).await;
    assert_eq!(tested["httpApi"]["error"]["kind"], "Auth");
    assert_eq!(tested["amqp"]["error"]["kind"], "Auth", "{tested}");
    assert!(!tested.to_string().contains("not-the-password"));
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

/// AMQP over TLS is checked against the profile's CA and the address's own name; a failure is its
/// line's, and the profile still opens.
#[tokio::test]
async fn amqp_over_tls_is_checked_and_its_failure_does_not_stop_connect() {
    let (server, c) = (start().await, creds());
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let ca = file(c["caFile"].as_str().unwrap());
    let with = |address: &Value, tls: Value| {
        let mut p = profile(&c, &c["managementUrl"], "monitoring");
        p["amqp"] = json!({ "addresses": [address], "tls": true });
        p["tls"] = tls;
        p
    };
    let good = json!({ "caPem": ca });
    let elsewhere = json!({ "caPem": ca, "serverName": "elsewhere.test" });
    for (id, address, tls, kind) in [
        (1, &c["amqpTls"], good.clone(), None),
        (2, &c["amqpTls"], json!({}), Some("Tls")),
        (3, &c["amqpTls"], elsewhere, Some("Tls")),
        // The port without TLS.
        (4, &c["amqp"], good, Some("Tls")),
    ] {
        let connected = connect(&mut tab, id, with(address, tls)).await;
        assert!(connected["connId"].is_string(), "{connected}");
        match kind {
            None => assert_eq!(connected["amqp"], json!({ "state": "ok" })),
            Some(kind) => assert_eq!(connected["amqp"]["error"]["kind"], kind, "{connected}"),
        }
    }
    // Shown, never worked around through the HTTP API.
    let refused = connect(&mut tab, 5, with(&c["amqpTls"], json!({}))).await;
    tab.call(
        6,
        "rabbitmq.messages.get",
        json!({ "connId": refused["connId"], "streamId": "s", "vhost": "/", "queue": "billing.jobs" }),
    )
    .await;
    let error = tab.error(6, Code::Unavailable).await;
    assert_eq!(error.details.unwrap()["kind"], "Tls");
}

// --- Messages ----------------------------------------------------------------------------------

/// A connection of the test itself, to make and count its own queues.
pub(crate) struct Own {
    amqp: Amqp,
}

impl Own {
    pub(crate) fn new(c: &Value, url: &Value) -> Own {
        let connect = serde_json::from_value(profile(c, url, "administrator")).unwrap();
        Own {
            amqp: Amqp::new(&connect, Via::Direct).unwrap().unwrap(),
        }
    }

    pub(crate) async fn channel(&self) -> (Lease, Channel) {
        self.amqp.channel("/", Purpose::Publish).await.unwrap()
    }

    /// Makes a queue of `kind`, new each run.
    pub(crate) async fn declare(
        &self,
        tag: &str,
        kind: &str,
        more: &[(&str, AMQPValue)],
    ) -> String {
        let name = format!("mc-labtest.{}.{tag}", std::process::id());
        let mut arguments = FieldTable::default();
        arguments.insert("x-queue-type".into(), AMQPValue::LongString(kind.into()));
        for (key, value) in more {
            arguments.insert((*key).into(), value.clone());
        }
        let (_lease, channel) = self.channel().await;
        let options = QueueDeclareOptions {
            durable: true,
            ..QueueDeclareOptions::default()
        };
        channel
            .queue_declare(name.as_str().into(), options, arguments)
            .await
            .unwrap();
        name
    }

    /// The messages ready now, by the broker itself (the HTTP API's counts lag).
    pub(crate) async fn ready(&self, queue: &str) -> u32 {
        let (_lease, channel) = self.channel().await;
        let options = QueueDeclareOptions {
            passive: true,
            ..QueueDeclareOptions::default()
        };
        channel
            .queue_declare(queue.into(), options, FieldTable::default())
            .await
            .unwrap()
            .message_count()
    }

    pub(crate) async fn ready_is(&self, queue: &str, expected: u32) {
        let until = Instant::now() + Duration::from_secs(20);
        loop {
            let ready = self.ready(queue).await;
            if ready == expected {
                return;
            }
            assert!(Instant::now() < until, "{queue}: {ready}, not {expected}");
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    pub(crate) async fn fill(&self, queue: &str, bodies: impl IntoIterator<Item = Vec<u8>>) {
        let (_lease, channel) = self.channel().await;
        channel
            .confirm_select(lapin::options::ConfirmSelectOptions::default())
            .await
            .unwrap();
        for body in bodies {
            let confirm = channel
                .basic_publish(
                    "".into(),
                    queue.into(),
                    lapin::options::BasicPublishOptions::default(),
                    &body,
                    lapin::BasicProperties::default().with_delivery_mode(2),
                )
                .await
                .unwrap();
            assert!(confirm.await.unwrap().is_ack());
        }
    }

    pub(crate) async fn delete(&self, queue: &str) {
        let (_lease, channel) = self.channel().await;
        channel
            .queue_delete(queue.into(), QueueDeleteOptions::default())
            .await
            .unwrap();
    }
}

fn number(n: i64) -> AMQPValue {
    AMQPValue::LongLongInt(n)
}

/// A tab with one connection, and the ids of its calls.
pub(crate) struct Session {
    pub(crate) server: TestServer,
    pub(crate) tab: Tab,
    pub(crate) conn: Value,
    id: u32,
    password: String,
}

impl Session {
    pub(crate) async fn open(profile: Value) -> Session {
        let server = start().await;
        let browser = server.browser().await;
        let mut tab = server.tab(&browser).await;
        let password = profile["password"].as_str().unwrap().to_owned();
        let connected = connect(&mut tab, 1, profile).await;
        assert!(connected["connId"].is_string(), "{connected}");
        Session {
            server,
            tab,
            conn: connected["connId"].clone(),
            id: 1,
            password,
        }
    }

    pub(crate) async fn send(&mut self, procedure: &str, mut input: Value) -> u32 {
        self.id += 1;
        input["connId"] = self.conn.clone();
        self.tab.call_answered(self.id, procedure, input).await;
        self.id
    }

    pub(crate) async fn ask(&mut self, procedure: &str, input: Value) -> Value {
        let id = self.send(procedure, input).await;
        let answer = self.tab.result(id).await;
        assert!(!answer.to_string().contains(&self.password), "{procedure}");
        answer
    }

    pub(crate) async fn refused(&mut self, procedure: &str, input: Value, code: Code) -> Value {
        let id = self.send(procedure, input).await;
        let error = self.tab.error(id, code).await;
        assert!(!format!("{error:?}").contains(&self.password));
        error.details.unwrap()
    }

    pub(crate) fn look(&self, queue: &str, more: Value) -> Value {
        let mut input =
            json!({ "streamId": format!("s{}", self.id), "vhost": "/", "queue": queue });
        input
            .as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        input
    }

    /// Looks at `queue`: the bodies, whether each came back marked redelivered, the summary.
    pub(crate) async fn get(
        &mut self,
        queue: &str,
        more: Value,
    ) -> (Vec<String>, Vec<bool>, Value) {
        let input = self.look(queue, more);
        let id = self.send("rabbitmq.messages.get", input).await;
        let (batches, summary) = read_messages(&mut self.tab, id).await;
        let bodies = texts(&batches, "payloadText");
        let bodies = bodies.into_iter().map(Option::unwrap_or_default).collect();
        let redelivered = texts(&batches, "properties")
            .iter()
            .map(|p| {
                let p: Value = serde_json::from_str(p.as_deref().unwrap()).unwrap();
                p["redelivered"].as_bool().unwrap()
            })
            .collect();
        (bodies, redelivered, summary)
    }

    async fn publish(&mut self, exchange: &str, key: &str, text: &str) -> Value {
        self.ask(
            "rabbitmq.messages.publish",
            json!({ "vhost": "/", "exchange": exchange, "routingKey": key,
                    "payload": { "codec": "utf8", "text": text } }),
        )
        .await
    }

    /// What a person's opening and refreshing of a queue's tabs asks.
    async fn open_tabs(&mut self, queue: &str) -> Value {
        self.ask("rabbitmq.queues.list", json!({ "search": queue }))
            .await;
        self.ask("rabbitmq.deadLetters.queues", json!({})).await;
        let of = json!({ "vhost": "/", "of": { "kind": "queue", "name": queue } });
        let bindings = self.ask("rabbitmq.bindings.list", of).await;
        assert_eq!(bindings["bindings"][0]["routingKey"], queue);
        self.ask(
            "rabbitmq.queues.get",
            json!({ "vhost": "/", "name": queue }),
        )
        .await
    }
}

/// Opening and refreshing takes nothing; a look shows every message in order and gives every one
/// back; 30 looks lose none on a classic queue, nor on a quorum queue of 4.4 (DOC-36 §11).
#[tokio::test]
async fn looks_give_every_message_back_and_opening_takes_none() {
    let c = creds();
    for (version, url) in nodes(&c) {
        let own = Own::new(&c, &url);
        let mut s = Session::open(profile(&c, &url, "administrator")).await;
        for kind in ["classic", "quorum"] {
            let queue = own.declare(&format!("looks.{kind}"), kind, &[]).await;
            for i in 0..5 {
                let out = s.publish("", &queue, &format!("m{i}")).await;
                assert_eq!(
                    (&out["outcome"], &out["way"]),
                    (&json!("confirmed"), &json!("amqp"))
                );
            }
            for _ in 0..3 {
                s.open_tabs(&queue).await;
            }
            let all = ["m0", "m1", "m2", "m3", "m4"];
            let (bodies, redelivered, summary) = s.get(&queue, json!({})).await;
            assert_eq!(bodies, all, "{version} {kind}");
            assert_eq!(
                redelivered, [false; 5],
                "{version} {kind}: opening took a message"
            );
            assert_eq!(summary["end"], "empty", "{summary}");
            assert_eq!(
                (&summary["taken"], &summary["givenBack"]),
                (&json!(5), &json!(true))
            );
            assert_eq!(summary["way"], "amqp");
            own.ready_is(&queue, 5).await;

            // Fewer than there are. A classic queue puts them back where they were. A quorum queue
            // puts them behind what came back earlier, which after the first look is all of it.
            let (bodies, _, summary) = s.get(&queue, json!({ "count": 2 })).await;
            assert_eq!(bodies, ["m0", "m1"]);
            assert_eq!(summary["end"], "count");
            let all = match kind {
                "classic" => all,
                _ => ["m2", "m3", "m4", "m0", "m1"],
            };
            let (bodies, redelivered, _) = s.get(&queue, json!({})).await;
            assert_eq!(bodies, all, "{version} {kind}");
            assert_eq!(redelivered, [true; 5]);

            let info = s.open_tabs(&queue).await;
            let counts = kind == "quorum" && version == "4.2.";
            assert_eq!(info["looking"]["countsDeliveries"], counts, "{info}");
            if kind == "quorum" {
                assert_eq!(info["looking"]["deliveryLimit"], 20, "{info}");
            }
            if !counts {
                for _ in 0..30 {
                    let (bodies, _, _) = s.get(&queue, json!({})).await;
                    assert_eq!(bodies, all, "{version} {kind}");
                }
                own.ready_is(&queue, 5).await;
            }
            own.delete(&queue).await;
        }
    }
}

/// What the warning of a quorum queue before 4.3 is about: its limit is real there.
#[tokio::test]
async fn on_4_2_a_look_uses_up_a_delivery() {
    let c = creds();
    let url = &c["v42"]["managementUrl"];
    let own = Own::new(&c, url);
    let mut s = Session::open(profile(&c, url, "administrator")).await;
    let queue = own
        .declare("limit", "quorum", &[("x-delivery-limit", number(3))])
        .await;
    own.fill(&queue, [b"x".to_vec()]).await;
    let info = s.open_tabs(&queue).await;
    assert_eq!(info["looking"]["deliveryLimit"], 3, "{info}");
    let mut seen = 0;
    while s.get(&queue, json!({})).await.0.len() == 1 {
        seen += 1;
        assert!(seen < 10);
    }
    assert_eq!(seen, 4, "the first delivery and 3 more");
    own.delete(&queue).await;
}

pub(crate) fn numbered(n: usize) -> Vec<String> {
    (0..n).map(|i| format!("{i:04}")).collect()
}

/// A quorum queue has its messages back in the order they were in, however many a look took:
/// RabbitMQ mixes them up when more than 32 are returned at once.
#[tokio::test]
async fn a_long_look_keeps_the_order_of_a_quorum_queue() {
    let c = creds();
    for (version, url) in nodes(&c) {
        let own = Own::new(&c, &url);
        let mut s = Session::open(profile(&c, &url, "administrator")).await;
        for many in [25, 26, 50, 500] {
            let queue = own.declare(&format!("long.{many}"), "quorum", &[]).await;
            let expected = numbered(many);
            own.fill(&queue, expected.iter().map(|b| b.clone().into_bytes()))
                .await;
            for look in 0..5 {
                let started = Instant::now();
                let (bodies, _, summary) = s.get(&queue, json!({ "count": 500 })).await;
                println!("{version} {many}, look {look}: {:?}", started.elapsed());
                let wrong = bodies.iter().zip(&expected).position(|(a, b)| a != b);
                assert!(
                    wrong.is_none() && bodies.len() == many,
                    "{version} {many}, look {look}: from {wrong:?}: {bodies:?}"
                );
                assert_eq!(summary["givenBack"], true, "{summary}");
                own.ready_is(&queue, u32::try_from(many).unwrap()).await;
            }
            own.delete(&queue).await;
        }
    }
}

/// How many messages a look took that was cut short: each of them, and no other, was acquired
/// before, and none was delivered. Only RabbitMQ 4.3 and later tell the two apart: a message that
/// went back with its channel, and not by `basic.nack`, has a delivery there.
fn taken_and_returned(headers: &[Option<String>]) -> usize {
    let of = |name: &str| -> Vec<bool> {
        let has = |h: &Option<String>| h.as_deref().is_some_and(|h| h.contains(name));
        headers.iter().map(has).collect()
    };
    assert!(
        !of("x-delivery-count").contains(&true),
        "a message went back with its channel, not by a nack"
    );
    let acquired = of("x-acquired-count");
    let taken = acquired.iter().take_while(|a| **a).count();
    assert!(!acquired[taken..].contains(&true), "not from the head on");
    taken
}

/// A Cancel, a released connection and a closed tab in the middle of a look: all goes back, by a
/// nack, and in order.
#[tokio::test]
async fn a_look_that_is_cut_short_gives_everything_back() {
    let c = creds();
    for (version, url) in nodes(&c) {
        let own = Own::new(&c, &url);
        for kind in ["classic", "quorum"] {
            let warm = own.declare(&format!("warm.{kind}"), kind, &[]).await;
            let expected = numbered(400);
            let bodies = || expected.iter().map(|b| b.clone().into_bytes());
            own.fill(&warm, bodies()).await;
            for how in ["cancel", "disconnect", "close"] {
                // A queue nobody looked at: a quorum queue puts what comes back behind what came
                // back earlier, so a second partial look changes the order by itself.
                let queue = own.declare(&format!("cut.{kind}"), kind, &[]).await;
                own.fill(&queue, bodies()).await;
                let mut s = Session::open(profile(&c, &url, "administrator")).await;
                // Opens the connection.
                s.get(&warm, json!({ "count": 1 })).await;
                let input = s.look(&queue, json!({ "count": 400 }));
                let id = s.send("rabbitmq.messages.get", input).await;
                // Mid-look by the broker's own count, with more taken than go back at once.
                let until = Instant::now() + Duration::from_secs(10);
                while own.ready(&queue).await > 340 {
                    assert!(Instant::now() < until, "the look does not get on");
                }
                match how {
                    "cancel" => s.tab.cancel(id).await,
                    "disconnect" => {
                        s.ask("rabbitmq.disconnect", json!({})).await;
                    }
                    _ => s.tab.disconnect().await,
                }
                own.ready_is(&queue, 400).await;
                let mut s = Session::open(profile(&c, &url, "administrator")).await;
                let input = s.look(&queue, json!({ "count": 500 }));
                let id = s.send("rabbitmq.messages.get", input).await;
                let (batches, _) = read_messages(&mut s.tab, id).await;
                let bodies: Vec<String> = texts(&batches, "payloadText")
                    .into_iter()
                    .flatten()
                    .collect();
                assert_eq!(bodies, expected, "{version} {kind} {how}");
                if kind == "quorum" && version == "4.4." {
                    let taken = taken_and_returned(&texts(&batches, "headers"));
                    println!("{how}: cut after {taken}");
                    assert!((60..=399).contains(&taken), "{how}: {taken} were taken");
                }
                own.delete(&queue).await;
            }
            own.delete(&warm).await;
        }
    }
}

/// A server that stops in the middle of a look waits until everything went back.
#[tokio::test]
async fn a_stop_waits_for_a_look_to_give_back() {
    let c = creds();
    let url = &c["managementUrl"];
    let own = Own::new(&c, url);
    let queue = own.declare("stop", "quorum", &[]).await;
    let expected = numbered(400);
    own.fill(&queue, expected.iter().map(|b| b.clone().into_bytes()))
        .await;
    let mut s = Session::open(profile(&c, url, "administrator")).await;
    let input = s.look(&queue, json!({ "count": 400 }));
    s.send("rabbitmq.messages.get", input).await;
    let until = Instant::now() + Duration::from_secs(10);
    while own.ready(&queue).await > 340 {
        assert!(Instant::now() < until, "the look does not get on");
    }
    let hub = std::sync::Arc::clone(s.server.server.hub());
    assert!(!hub.finishing().is_empty());
    s.server.server.shutdown().await.unwrap();
    assert!(hub.finishing().is_empty(), "the stop left a look behind");
    assert_eq!(own.ready(&queue).await, 400);

    let mut s = Session::open(profile(&c, url, "administrator")).await;
    let input = s.look(&queue, json!({ "count": 500 }));
    let id = s.send("rabbitmq.messages.get", input).await;
    let (batches, _) = read_messages(&mut s.tab, id).await;
    let taken = taken_and_returned(&texts(&batches, "headers"));
    assert!((60..=399).contains(&taken), "{taken} were taken");
    own.delete(&queue).await;
}

/// The delivery limit in force where the argument and a policy disagree, as RabbitMQ says it and
/// as the tool works it out before RabbitMQ does.
#[tokio::test]
async fn the_delivery_limit_is_the_one_in_force() {
    let c = creds();
    for (version, url) in nodes(&c) {
        let own = Own::new(&c, &url);
        let connect = serde_json::from_value(profile(&c, &url, "administrator")).unwrap();
        let api = HttpApi::new(&connect, Via::Direct).unwrap();
        for (argument, policy, limit) in [(5, -1, Some(5)), (-1, 5, Some(5)), (5, 3, Some(3))] {
            let tag = format!("agree.{}", argument + 1);
            let queue = own
                .declare(&tag, "quorum", &[("x-delivery-limit", number(argument))])
                .await;
            let name = format!("mc-test-{}", std::process::id());
            let policy = json!({ "vhost": "/", "name": name, "pattern": format!("^{queue}$"),
                "apply-to": "queues", "priority": 90, "definition": { "delivery-limit": policy } });
            // Its answer has no body.
            let wait = Duration::from_secs(30);
            let made = json!({ "policies": [policy] });
            let _ = api.post(&["definitions"], &made, "policy", wait).await;
            let end = Instant::now() + Duration::from_secs(30);
            let said = loop {
                let q = api.get(&["queues", "/", &queue], "queue").await.unwrap();
                let in_force = !q["effective_policy_definition"]["delivery-limit"].is_null();
                if in_force && !q["delivery_limit"].is_null() {
                    break q;
                }
                assert!(Instant::now() < end, "{q}");
                tokio::time::sleep(Duration::from_millis(300)).await;
            };
            let mut unsaid = said.clone();
            unsaid.as_object_mut().unwrap().remove("delivery_limit");
            for q in [&said, &unsaid] {
                let looking = looking(q, Some((4, 4))).unwrap();
                assert_eq!(looking.delivery_limit, limit, "{version}: {q}");
            }
            own.delete(&queue).await;
            let path = format!("/api/policies/%2F/{name}");
            assert_eq!(admin_at(&c, &url, "DELETE", &path).await, 204);
        }
    }
}

/// 16 MiB ends a look; a message larger than an answer carries is cut, not an error.
#[tokio::test]
async fn a_look_stops_at_16_mib_and_cuts_a_message_that_does_not_fit() {
    let c = creds();
    let url = &c["managementUrl"];
    let own = Own::new(&c, url);
    let mut s = Session::open(profile(&c, url, "administrator")).await;
    let queue = own.declare("bytes", "classic", &[]).await;
    own.fill(&queue, (0..20).map(|_| vec![b'a'; 1 << 20])).await;
    let (bodies, _, summary) = s.get(&queue, json!({ "count": 50 })).await;
    assert_eq!(
        (bodies.len(), &summary["end"]),
        (16, &json!("bytes")),
        "{summary}"
    );
    own.ready_is(&queue, 20).await;
    own.delete(&queue).await;

    let queue = own.declare("large", "classic", &[]).await;
    own.fill(&queue, [vec![b'b'; 15 << 20]]).await;
    let (bodies, _, _) = s.get(&queue, json!({})).await;
    assert_eq!(bodies[0].len(), 1 << 20);
    let larger = json!({ "decode": { "maxPayloadBytes": 16 << 20 } });
    let (bodies, _, summary) = s.get(&queue, larger).await;
    assert!(bodies[0].len() > 7 << 20, "{}", bodies[0].len());
    assert_eq!(summary["givenBack"], true);
    own.ready_is(&queue, 1).await;
    own.delete(&queue).await;
}

/// With only the HTTP API reachable every list works, and so do Get messages and Publish.
#[tokio::test]
async fn everything_here_works_with_the_http_api_alone() {
    let c = creds();
    for (version, url) in nodes(&c) {
        let own = Own::new(&c, &url);
        for amqp in [
            Value::Null,
            json!({ "addresses": ["127.0.0.1:1"], "tls": false }),
        ] {
            let missing = amqp.is_null();
            let mut p = profile(&c, &url, "administrator");
            p["amqp"] = amqp;
            let mut s = Session::open(p).await;
            let queue = own.declare("http", "quorum", &[]).await;
            for i in 0..3 {
                let out = s.publish("", &queue, &format!("m{i}")).await;
                assert_eq!(out["outcome"], "confirmed", "{out}");
                assert_eq!(out["way"], "httpApi");
                assert_eq!(out["amqpError"].is_null(), missing);
            }
            let out = s.publish("", "mc-labtest.nowhere", "x").await;
            assert_eq!(out["outcome"], "unroutable", "{out}");
            s.open_tabs(&queue).await;
            s.ask("rabbitmq.exchanges.list", json!({})).await;
            for look in 0..2 {
                let (bodies, redelivered, summary) = s.get(&queue, json!({})).await;
                assert_eq!(bodies, ["m0", "m1", "m2"], "{version}");
                assert_eq!(redelivered, [look > 0; 3]);
                assert_eq!(summary["way"], "httpApi");
                assert_eq!(summary["amqpError"].is_null(), missing);
            }
            own.ready_is(&queue, 3).await;
            own.delete(&queue).await;
        }
    }
}

/// The same message through both ways gives the same row.
#[tokio::test]
async fn both_ways_show_a_message_the_same() {
    let c = creds();
    let url = &c["managementUrl"];
    let own = Own::new(&c, url);
    let queue = own.declare("same", "classic", &[]).await;
    let mut over_amqp = Session::open(profile(&c, url, "administrator")).await;
    let out = over_amqp
        .ask(
            "rabbitmq.messages.publish",
            json!({ "vhost": "/", "exchange": "", "routingKey": queue,
                "payload": { "codec": "json", "text": "{\"a\":1}" },
                "properties": { "contentType": "application/json", "persistent": false,
                    "expiration": 600_000, "priority": 2, "correlationId": "c", "replyTo": "r",
                    "messageId": "m", "type": "t" },
                "headers": [{ "key": "h", "value": "v" }] }),
        )
        .await;
    assert_eq!(out["outcome"], "confirmed");
    // Marked redelivered for both that follow.
    over_amqp.get(&queue, json!({})).await;
    let mut p = profile(&c, url, "administrator");
    p["amqp"] = Value::Null;
    let mut over_http = Session::open(p).await;
    let mut rows = Vec::new();
    for s in [&mut over_amqp, &mut over_http] {
        let input = s.look(&queue, json!({}));
        let id = s.send("rabbitmq.messages.get", input).await;
        let (batches, _) = read_messages(&mut s.tab, id).await;
        let mut row: Vec<Value> = ["source", "subject", "replyTo", "headers", "payloadText"]
            .iter()
            .map(|name| json!(texts(&batches, name)))
            .collect();
        let properties = texts(&batches, "properties").remove(0).unwrap();
        let mut properties: Value = serde_json::from_str(&properties).unwrap();
        // Only AMQP gives what a message is found again by.
        let hash = properties.as_object_mut().unwrap().remove("hash");
        assert_eq!(hash.is_some(), rows.is_empty());
        row.push(properties);
        rows.push(row);
    }
    assert_eq!(rows[0], rows[1]);
    assert_eq!(
        rows[0][5],
        json!({ "contentType": "application/json", "deliveryMode": 1, "expiration": "600000",
            "priority": 2, "correlationId": "c", "messageId": "m", "type": "t", "exchange": "",
            "redelivered": true })
    );
    own.delete(&queue).await;
}

/// Each result of a publish, and what RabbitMQ refuses in its own words.
#[tokio::test]
async fn a_publish_and_a_refused_look_say_what_rabbitmq_says() {
    let c = creds();
    for (version, url) in nodes(&c) {
        let own = Own::new(&c, &url);
        let mut s = Session::open(profile(&c, &url, "administrator")).await;
        let out = s.publish("", "mc-labtest.nowhere", "x").await;
        assert_eq!(out["outcome"], "unroutable", "{out}");
        let reject = AMQPValue::LongString("reject-publish".into());
        let full = own
            .declare(
                "full",
                "classic",
                &[("x-max-length", number(1)), ("x-overflow", reject)],
            )
            .await;
        assert_eq!(s.publish("", &full, "x").await["outcome"], "confirmed");
        assert_eq!(s.publish("", &full, "x").await["outcome"], "refused");
        own.delete(&full).await;
        let gone = json!({ "vhost": "/", "exchange": "mc-labtest.none", "routingKey": "",
            "payload": { "codec": "utf8", "text": "x" } });
        let error = s
            .refused("rabbitmq.messages.publish", gone, Code::NotFound)
            .await;
        assert_eq!(error["resource"], "exchange", "{error}");

        // A quorum queue with a single active consumer refuses a look; a stream is not asked.
        let single = own
            .declare(
                "single",
                "quorum",
                &[("x-single-active-consumer", AMQPValue::Boolean(true))],
            )
            .await;
        let look = s.look(&single, json!({}));
        let error = s
            .refused("rabbitmq.messages.get", look, Code::FailedPrecondition)
            .await;
        assert!(
            error["message"]
                .as_str()
                .unwrap()
                .contains("RESOURCE_LOCKED"),
            "{version}: {error}"
        );
        own.delete(&single).await;
        let look = s.look("orders.audit", json!({}));
        s.refused("rabbitmq.messages.get", look, Code::InvalidArgument)
            .await;
        let look = s.look("mc-labtest.none", json!({}));
        s.refused("rabbitmq.messages.get", look, Code::NotFound)
            .await;
        // None of that broke the connection.
        assert_eq!(
            s.publish("", "mc-labtest.nowhere", "x").await["way"],
            "amqp"
        );
    }
}

/// The seeded queues in the lists; nothing here takes a message.
#[tokio::test]
async fn the_lists_show_the_seeded_queues_and_where_dead_letters_go() {
    let c = creds();
    for (_, url) in nodes(&c) {
        let mut s = Session::open(profile(&c, &url, "monitoring")).await;
        let list = s
            .ask(
                "rabbitmq.queues.list",
                json!({ "vhost": "/", "search": "BILLING", "sort": "ready", "descending": true }),
            )
            .await;
        assert_eq!(list["matched"], 2, "{list}");
        let failed = &list["queues"][0];
        assert_eq!(
            (&failed["name"], &failed["type"], &failed["ready"]),
            (&json!("billing.failed"), &json!("quorum"), &json!(20))
        );
        assert_eq!(failed["signals"], json!(["noConsumers"]));
        let dead = s
            .ask(
                "rabbitmq.deadLetters.queues",
                json!({ "vhost": "/", "search": "billing" }),
            )
            .await;
        assert_eq!(dead["queues"][0]["name"], "billing.failed", "{dead}");
        assert_eq!(dead["queues"][0]["from"], json!(["billing.jobs"]));
        let queue = s
            .ask(
                "rabbitmq.queues.get",
                json!({ "vhost": "/", "name": "orders.new" }),
            )
            .await;
        assert_eq!(queue["policy"], "orders-limit", "{queue}");
        assert!(!queue["policyDefinition"].as_object().unwrap().is_empty());
        assert_eq!(queue["members"][0]["online"], true);
        let stream = s
            .ask(
                "rabbitmq.queues.get",
                json!({ "vhost": "/", "name": "orders.audit" }),
            )
            .await;
        assert!(stream.get("looking").is_none(), "{stream}");
        let default = s
            .ask(
                "rabbitmq.exchanges.get",
                json!({ "vhost": "/", "name": "" }),
            )
            .await;
        assert_eq!(
            (&default["name"], &default["type"]),
            (&json!(""), &json!("direct"))
        );
        let topics = s
            .ask(
                "rabbitmq.exchanges.list",
                json!({ "search": "amq.topic", "size": 1, "page": 99 }),
            )
            .await;
        assert_eq!(topics["exchanges"][0]["name"], "amq.topic", "{topics}");
    }
}

/// One request with the test's own login, for what the tool cannot do yet.
async fn admin(c: &Value, method: &str, path: &str) -> u16 {
    admin_at(c, &c["managementUrl"], method, path).await
}

pub(crate) async fn admin_at(c: &Value, url: &Value, method: &str, path: &str) -> u16 {
    use base64::Engine as _;
    use tokio::io::AsyncWriteExt as _;
    let user = &c["users"]["administrator"];
    let login = format!(
        "{}:{}",
        user["user"].as_str().unwrap(),
        user["password"].as_str().unwrap()
    );
    let login = base64::engine::general_purpose::STANDARD.encode(login);
    let host = url.as_str().unwrap().trim_start_matches("http://");
    let (host, prefix) = host.split_once('/').unwrap_or((host, ""));
    let path = match prefix {
        "" => path.to_owned(),
        prefix => format!("/{prefix}{path}"),
    };
    let mut stream = tokio::net::TcpStream::connect(host).await.unwrap();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {host}\r\nAuthorization: Basic {login}\r\n\
         Content-Length: 0\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await.unwrap();
    read_response(&mut stream).await.status
}

/// 5,000 queues in a virtual host of their own: the list and the dead letters answer in time and
/// within a frame.
#[tokio::test]
async fn five_thousand_queues_answer_a_page() {
    const MANY: usize = 5000;
    let c = creds();
    let vhost = format!("mc-labtest-{}", std::process::id());
    let connect = serde_json::from_value(profile(&c, &c["managementUrl"], "administrator"));
    let api = HttpApi::new(&connect.unwrap(), Via::Direct).unwrap();
    let user = &c["users"]["administrator"]["user"];
    let queues: Vec<Value> = (0..MANY)
        .map(|i| {
            json!({ "vhost": vhost, "name": format!("orders.{i:05}"), "durable": true,
                    "auto_delete": false, "arguments": { "x-queue-type": "classic",
                    "x-dead-letter-exchange": "", "x-dead-letter-routing-key": "orders.00007" } })
        })
        .collect();
    let definitions = json!({ "vhosts": [{ "name": vhost }], "queues": queues,
        "permissions": [{ "user": user, "vhost": vhost, "configure": ".*", "write": ".*", "read": ".*" }] });
    // Its answer has no body, so the reply reads as "not JSON" once all is made.
    let _ = api
        .post(
            &["definitions"],
            &definitions,
            "vhost",
            Duration::from_secs(120),
        )
        .await;

    let mut s = Session::open(profile(&c, &c["managementUrl"], "administrator")).await;
    let started = Instant::now();
    let list = s
        .ask(
            "rabbitmq.queues.list",
            json!({ "vhost": vhost, "page": 50 }),
        )
        .await;
    let listed = started.elapsed();
    let started = Instant::now();
    let dead = s
        .ask("rabbitmq.deadLetters.queues", json!({ "vhost": vhost }))
        .await;
    let dead_letters = started.elapsed();
    let bindings = s
        .ask(
            "rabbitmq.bindings.list",
            json!({ "vhost": vhost, "size": 500 }),
        )
        .await;
    let deleted = admin(&c, "DELETE", &format!("/api/vhosts/{vhost}")).await;

    assert_eq!(list["total"], MANY, "{}", list["total"]);
    assert_eq!(list["queues"].as_array().unwrap().len(), 100);
    assert_eq!(list["queues"][99]["name"], "orders.04999");
    assert_eq!(dead["queues"][0]["name"], "orders.00007");
    assert_eq!(dead["queues"][0]["fromCount"], MANY);
    assert_eq!(bindings["total"], MANY);
    assert_eq!(bindings["bindings"].as_array().unwrap().len(), 500);
    println!("a page of {MANY}: {listed:?}; dead letters: {dead_letters:?}");
    assert!(listed < Duration::from_secs(10), "{listed:?}");
    assert!(dead_letters < Duration::from_secs(10), "{dead_letters:?}");
    assert_eq!(deleted, 204);
}

/// One reading and one publishing connection, by name; none is left once the profile is released.
#[tokio::test]
async fn connections_are_named_shared_and_closed_with_the_profile() {
    let c = creds();
    // A user no other test uses for AMQP.
    let url = &c["managementUrl"];
    let connect = serde_json::from_value(profile(&c, url, "administrator")).unwrap();
    let api = HttpApi::new(&connect, Via::Direct).unwrap();
    let user = c["users"]["policymaker"]["user"].clone();
    let ours = async || -> Vec<String> {
        let all = api.get(&["connections"], "connections").await.unwrap();
        let all = all.as_array().unwrap();
        all.iter()
            .filter(|x| x["user"] == user)
            .map(|x| x["client_properties"]["connection_name"].to_string())
            .collect()
    };
    let own = Own::new(&c, url);
    let queue = own.declare("shared", "classic", &[]).await;
    let until = async |expected: usize| {
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            let names = ours().await;
            if names.len() == expected {
                return names;
            }
            assert!(Instant::now() < end, "{names:?}, not {expected}");
            tokio::time::sleep(Duration::from_millis(300)).await;
        }
    };
    until(0).await;
    let mut s = Session::open(profile(&c, url, "policymaker")).await;
    for _ in 0..4 {
        s.publish("", &queue, "x").await;
        s.get(&queue, json!({})).await;
    }
    assert_eq!(until(2).await, ["\"mightyconsole\"", "\"mightyconsole\""]);
    s.ask("rabbitmq.disconnect", json!({})).await;
    until(0).await;
    own.delete(&queue).await;
}
