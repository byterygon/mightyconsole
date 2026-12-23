//! The Kafka client against the test lab (Mightyconsole spec §7.6, TSK-86): PLAINTEXT, SSL with
//! the lab CA, SASL SCRAM-SHA-512, every compression codec and the consumer groups. Needs
//! `pnpm --filter @byterygon/mightyconsole lab up kafka`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration kafka_lab::`.
#![cfg(feature = "lab-tests")]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use crate::support::*;
use ambidex::Code;

use kafka_protocol::messages::fetch_request::{FetchPartition, FetchTopic};
use kafka_protocol::messages::list_offsets_request::{ListOffsetsPartition, ListOffsetsTopic};
use kafka_protocol::messages::{
    BrokerId, DescribeGroupsRequest, FetchRequest, FindCoordinatorRequest, GroupId,
    ListOffsetsRequest, TopicName,
};
use kafka_protocol::protocol::StrBytes;
use kafka_protocol::records::{Compression, RecordBatchDecoder};
use mightyconsole_server::core::ToolErrorKind;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::core::tls::{TlsOptions, client_config};
use mightyconsole_server::tools::kafka::admin;
use mightyconsole_server::tools::kafka::client::{Cluster, Mechanism, Options, Sasl, Tls};
use serde_json::{Value, json};

fn generated() -> PathBuf {
    std::env::var_os("MIGHTYCONSOLE_LAB_GENERATED")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../lab/.generated"))
}

fn creds() -> Value {
    let text = std::fs::read_to_string(generated().join("credentials.json"))
        .expect("lab/.generated/credentials.json: run `lab up kafka` first");
    serde_json::from_str::<Value>(&text).unwrap()["kafka"].clone()
}

fn options(listener: &str) -> Options {
    Options {
        bootstrap: vec![creds()[listener].as_str().unwrap().to_owned()],
        client_id: "mightyconsole-test".into(),
        tls: None,
        sasl: None,
        address_map: Default::default(),
        via: Via::Direct,
        timeout: Duration::from_secs(10),
    }
}

fn name(topic: &str) -> TopicName {
    TopicName(StrBytes::from_string(topic.to_owned()))
}

fn scram(password: &str) -> Options {
    let mut options = options("sasl");
    options.sasl = Some(Sasl {
        mechanism: Mechanism::ScramSha512,
        username: creds()["scram"]["user"].as_str().unwrap().to_owned(),
        password: password.to_owned(),
    });
    options
}

#[tokio::test]
async fn every_listener_connects_and_wrong_credentials_are_auth() {
    let password = creds()["scram"]["password"].as_str().unwrap().to_owned();
    let (_, plain) = Cluster::connect(options("plaintext")).await.unwrap();
    assert_eq!(plain.brokers.len(), 1);

    let (_, sasl) = Cluster::connect(scram(&password)).await.unwrap();
    assert_eq!(sasl.cluster_id, plain.cluster_id);
    let wrong = Cluster::connect(scram("not-it")).await.unwrap_err();
    assert_eq!(wrong.kind, ToolErrorKind::Auth, "{}", wrong.message);

    let mut ssl = options("ssl");
    let ca = std::fs::read_to_string(generated().join("tls/ca.pem")).unwrap();
    ssl.tls = Some(Tls {
        config: Arc::new(
            client_config(&TlsOptions {
                ca_pem: Some(ca),
                ..Default::default()
            })
            .unwrap(),
        ),
        server_name: None,
    });
    let (_, over_tls) = Cluster::connect(ssl).await.unwrap();
    assert_eq!(over_tls.cluster_id, plain.cluster_id);
}

#[tokio::test]
async fn an_advertised_address_can_be_dialled_elsewhere() {
    // The broker advertises localhost:9092; mapped to a closed port, the second connection fails.
    let mut options = options("plaintext");
    options
        .address_map
        .insert("localhost:9092".into(), "127.0.0.1:1".into());
    let (cluster, metadata) = Cluster::connect(options).await.unwrap();
    // The topics are still listed, without the counts only their leader knows.
    let topics = admin::list_topics(&cluster, false).await.unwrap();
    let orders = topics.iter().find(|t| t.name == "orders").unwrap();
    assert_eq!((orders.partitions, orders.messages), (6, None));
    let error = cluster
        .at(
            metadata.brokers[0].node_id.0,
            &ListOffsetsRequest::default(),
        )
        .await
        .unwrap_err();
    assert_eq!(error.kind, ToolErrorKind::Connect, "{}", error.message);
}

#[tokio::test]
async fn every_compression_codec_fetches() {
    let (cluster, _) = Cluster::connect(options("plaintext")).await.unwrap();
    for (codec, compression) in [
        ("gzip", Compression::Gzip),
        ("snappy", Compression::Snappy),
        ("lz4", Compression::Lz4),
        ("zstd", Compression::Zstd),
    ] {
        let topic = format!("compressed-{codec}");
        let metadata = cluster.metadata(Some(vec![topic.clone()])).await.unwrap();
        let found = &metadata.topics[0];
        let leader = found.partitions[0].leader_id.0;

        let offsets = ListOffsetsRequest::default()
            .with_replica_id(BrokerId(-1))
            .with_topics(vec![
                ListOffsetsTopic::default()
                    .with_name(name(&topic))
                    .with_partitions(vec![ListOffsetsPartition::default().with_timestamp(-1)]),
            ]);
        let latest = cluster.at(leader, &offsets).await.unwrap();
        assert_eq!(latest.topics[0].partitions[0].offset, 200, "{codec}");

        // Fetch names the topic by id from version 13 and by name before it.
        let fetch = FetchRequest::default()
            .with_max_wait_ms(500)
            .with_min_bytes(1)
            .with_topics(vec![
                FetchTopic::default()
                    .with_topic(name(&topic))
                    .with_topic_id(found.topic_id)
                    .with_partitions(vec![
                        FetchPartition::default().with_partition_max_bytes(1 << 20),
                    ]),
            ]);
        let answer = cluster.at(leader, &fetch).await.unwrap();
        assert_eq!(answer.error_code, 0);
        let mut bytes = answer.responses[0].partitions[0].records.clone().unwrap();
        let sets = RecordBatchDecoder::decode_all(&mut bytes).unwrap();
        assert_eq!(sets[0].compression, compression);
        let value = sets[0].records[0].value.as_ref().unwrap();
        let value: Value = serde_json::from_slice(value).unwrap();
        assert_eq!(value["codec"], codec);
    }
}

#[tokio::test]
async fn the_groups_are_described_by_their_coordinator() {
    let (cluster, _) = Cluster::connect(options("plaintext")).await.unwrap();
    for (group, state) in [("orders-batch", "Empty"), ("orders-live", "Stable")] {
        let id = StrBytes::from_static_str(group);
        let found = cluster
            .any(&FindCoordinatorRequest::default().with_coordinator_keys(vec![id.clone()]))
            .await
            .unwrap();
        let coordinator = found.coordinators[0].node_id.0;
        let described = cluster
            .at(
                coordinator,
                &DescribeGroupsRequest::default().with_groups(vec![GroupId(id)]),
            )
            .await
            .unwrap();
        let described = &described.groups[0];
        assert_eq!(described.error_code, 0, "{group}");
        assert_eq!(described.group_state.as_str(), state, "{group}");
        assert_eq!(described.protocol_type.as_str(), "consumer", "{group}");
    }
}

// ---- The procedures, with a stored profile --------------------------------------------------

async fn call(tab: &mut Tab, id: &mut u32, procedure: &str, input: Value) -> Value {
    *id += 1;
    tab.call_answered(*id, procedure, input).await;
    tab.result(*id).await
}

async fn refused(tab: &mut Tab, id: &mut u32, procedure: &str, input: Value, code: Code) -> Value {
    *id += 1;
    tab.call(*id, procedure, input).await;
    tab.error(*id, code).await.details.unwrap_or_default()
}

#[tokio::test]
async fn a_stored_profile_browses_the_cluster_and_manages_topics() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let c = creds();
    let mut id = 10;
    let profile = |password: &Value| {
        json!({
            "name": "lab",
            "bootstrapServers": [c["sasl"]],
            "security": "SASL_PLAINTEXT",
            "sasl": { "mechanism": "SCRAM-SHA-512", "username": c["scram"]["user"] },
            "saslPassword": password,
        })
    };
    refused(
        &mut tab,
        &mut id,
        "kafka.connect",
        json!({ "profile": profile(&json!("not-it")) }),
        Code::Unauthenticated,
    )
    .await;
    let input = json!({ "profile": profile(&c["scram"]["password"]) });
    let connected = call(&mut tab, &mut id, "kafka.connect", input).await;
    let conn = connected["connId"].clone();
    assert_eq!(connected["brokers"].as_array().unwrap().len(), 1);

    let input = json!({ "connId": conn });
    let cluster = call(&mut tab, &mut id, "kafka.cluster.describe", input).await;
    let broker = &cluster["brokers"][0];
    assert!(!broker["apiVersions"].as_array().unwrap().is_empty());
    assert!(broker.get("error").is_none(), "{broker}");
    let input = json!({ "connId": conn, "brokerId": broker["id"] });
    let configs = call(&mut tab, &mut id, "kafka.brokers.configs", input).await;
    let configs = configs.as_array().unwrap();
    assert!(configs.iter().any(|e| e["name"] == "log.dirs"));
    assert!(
        configs
            .iter()
            .all(|e| e["sensitive"] == false || e.get("value").is_none())
    );

    let input = json!({ "connId": conn });
    let topics = call(&mut tab, &mut id, "kafka.topics.list", input).await;
    let named = |list: &Value, name: &str| {
        list.as_array()
            .unwrap()
            .iter()
            .find(|t| t["name"] == name)
            .cloned()
    };
    let orders = named(&topics, "orders").unwrap();
    assert_eq!(orders["partitions"], 6);
    assert_eq!(orders["messages"], 2000);
    assert!(named(&topics, "__consumer_offsets").is_none());
    let input = json!({ "connId": conn, "includeInternal": true });
    let all = call(&mut tab, &mut id, "kafka.topics.list", input).await;
    assert_eq!(named(&all, "__consumer_offsets").unwrap()["internal"], true);

    let input = json!({ "connId": conn, "topic": "orders" });
    let detail = call(&mut tab, &mut id, "kafka.topics.describe", input).await;
    assert_eq!(detail["partitions"].as_array().unwrap().len(), 6);
    assert!(
        detail["configs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["name"] == "cleanup.policy")
    );

    // A topic that is not there is not found, and asking does not create it.
    let name = "tsk86-made-here";
    let topic = json!({ "connId": conn, "topic": name });
    let missing = refused(
        &mut tab,
        &mut id,
        "kafka.topics.describe",
        topic.clone(),
        Code::NotFound,
    )
    .await;
    assert_eq!(missing["resource"], "topic");

    let create = json!({ "connId": conn, "name": name, "partitions": 2, "replicationFactor": 1,
        "configs": { "retention.ms": "60000" } });
    let made = call(&mut tab, &mut id, "kafka.topics.create", create.clone()).await;
    assert_eq!(made["partitions"], 2);
    let again = refused(
        &mut tab,
        &mut id,
        "kafka.topics.create",
        create,
        Code::FailedPrecondition,
    )
    .await;
    assert_eq!(again["remote"]["name"], "TopicAlreadyExists");
    // Destructive: the helper types the topic's name when asked.
    call(&mut tab, &mut id, "kafka.topics.delete", topic.clone()).await;
    // Kafka deletes a topic in the background: the metadata may show it for a moment longer.
    for _ in 0..50 {
        id += 1;
        tab.call(id, "kafka.topics.describe", topic.clone()).await;
        if tab.frame(id).await.kind == ambidex::Kind::Error {
            break;
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    refused(
        &mut tab,
        &mut id,
        "kafka.topics.describe",
        topic,
        Code::NotFound,
    )
    .await;
}

// ---- Reading topics (batch 2) ---------------------------------------------------------------

use crate::nats_lab::{column, i64s, read_stream};
use arrow_array::{Array, Int32Array, RecordBatch};

fn i32s(batches: &[RecordBatch], name: &str) -> Vec<i32> {
    batches
        .iter()
        .flat_map(|b| {
            let a: &Int32Array = b
                .column_by_name(name)
                .unwrap()
                .as_any()
                .downcast_ref()
                .unwrap();
            (0..a.len()).map(|i| a.value(i)).collect::<Vec<_>>()
        })
        .collect()
}

fn times(batches: &[RecordBatch]) -> Vec<i64> {
    batches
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
        .collect()
}

fn registry_url() -> Value {
    let text = std::fs::read_to_string(generated().join("credentials.json")).unwrap();
    serde_json::from_str::<Value>(&text).unwrap()["schemaRegistry"]["url"].clone()
}

#[tokio::test]
async fn a_topic_is_read_from_the_last_n_offsets_and_a_time_and_decoded_with_the_registry() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut id = 10;
    let profile = json!({
        "name": "lab",
        "bootstrapServers": [creds()["plaintext"]],
        "schemaRegistry": { "url": registry_url() },
    });
    let connected = call(
        &mut tab,
        &mut id,
        "kafka.connect",
        json!({ "profile": profile }),
    )
    .await;
    let conn = connected["connId"].clone();
    assert_eq!(connected["schemaIssues"], json!([]));
    let consume = |stream: &str, topic: &str, start: Value, extra: Value| {
        let mut input = json!({ "connId": conn, "streamId": stream, "topic": topic,
            "start": start, "follow": false });
        for (k, v) in extra.as_object().unwrap() {
            input[k] = v.clone();
        }
        input
    };

    // The last 60 of 2,000 over 6 partitions: some from each, then the end.
    let input = consume(
        "k-1",
        "orders",
        json!({ "from": "latestN", "n": 60 }),
        json!({}),
    );
    id += 1;
    let n = id;
    tab.call(n, "kafka.consume", input).await;
    let (batches, summary) = read_stream(&mut tab, n).await;
    assert_eq!(summary["endReason"], "end", "{summary}");
    assert_eq!(summary["matched"], 60, "{summary}");
    let mut partitions = i32s(&batches, "partition");
    partitions.dedup();
    partitions.sort_unstable();
    partitions.dedup();
    assert_eq!(partitions, [0, 1, 2, 3, 4, 5]);
    assert_eq!(
        column(&batches, "timestampKind")[0].as_deref(),
        Some("create")
    );
    // Every partition's newest message is among the last 60.
    let newest = *times(&batches).iter().max().unwrap();

    // Partition 2 from offset 5 to 9, with its keys and headers.
    let input = consume(
        "k-2",
        "orders",
        json!({ "from": "offsets", "offsets": [{ "partition": 2, "offset": 5 }] }),
        json!({ "end": { "offset": 9 } }),
    );
    id += 1;
    let n = id;
    tab.call(n, "kafka.consume", input).await;
    let (batches, _) = read_stream(&mut tab, n).await;
    assert_eq!(i64s(&batches, "offset"), [5, 6, 7, 8, 9]);
    assert!(i32s(&batches, "partition").iter().all(|p| *p == 2));
    let key = column(&batches, "keyText")[0].clone().unwrap();
    assert!(key.starts_with("customer-"), "{key}");
    let headers = column(&batches, "headers")[0].clone().unwrap();
    assert!(headers.contains("lab-seq"), "{headers}");
    let fifth = column(&batches, "payloadText")[0].clone().unwrap();

    // From a time: the first message at or after the newest one's time, on each partition.
    id += 1;
    let latest = call(
        &mut tab,
        &mut id,
        "kafka.topics.offsets",
        json!({ "connId": conn, "topic": "orders", "at": "latest" }),
    )
    .await;
    let total: i64 = latest
        .as_array()
        .unwrap()
        .iter()
        .map(|o| o["offset"].as_i64().unwrap())
        .sum();
    assert_eq!(total, 2000);
    let input = consume(
        "k-3",
        "orders",
        json!({ "from": "time", "timeUs": newest }),
        json!({}),
    );
    id += 1;
    let n = id;
    tab.call(n, "kafka.consume", input).await;
    let (batches, summary) = read_stream(&mut tab, n).await;
    assert!(times(&batches).iter().all(|t| *t >= newest), "{summary}");
    assert!(summary["matched"].as_u64().unwrap() > 0, "{summary}");
    // A millisecond after the newest message: nothing yet.
    let input = consume(
        "k-4",
        "orders",
        json!({ "from": "time", "timeUs": newest + 1000 }),
        json!({}),
    );
    id += 1;
    let n = id;
    tab.call(n, "kafka.consume", input).await;
    let (_, summary) = read_stream(&mut tab, n).await;
    assert_eq!(summary["matched"], 0, "{summary}");

    // Avro and Protobuf values through the registry; a zstd topic whole.
    for (topic, codec) in [("orders-avro", "avro"), ("orders-proto", "protobuf")] {
        let input = consume(
            topic,
            topic,
            json!({ "from": "earliest" }),
            json!({ "limit": 5 }),
        );
        id += 1;
        let n = id;
        tab.call(n, "kafka.consume", input).await;
        let (batches, summary) = read_stream(&mut tab, n).await;
        assert_eq!(summary["endReason"], "limit", "{summary}");
        assert_eq!(
            column(&batches, "payloadCodec")[0].as_deref(),
            Some(codec),
            "{topic}"
        );
        let text = column(&batches, "payloadText")[0].clone().unwrap();
        assert!(text.contains("\"customer\""), "{topic}: {text}");
        assert!(column(&batches, "schemaRef")[0].is_some(), "{topic}");
    }
    let input = consume(
        "k-z",
        "compressed-zstd",
        json!({ "from": "earliest" }),
        json!({}),
    );
    id += 1;
    let n = id;
    tab.call(n, "kafka.consume", input).await;
    let (_, summary) = read_stream(&mut tab, n).await;
    assert_eq!(summary["matched"], 200, "{summary}");

    // read_committed: the lab writes no transactions, so the same messages.
    let input = consume(
        "k-rc",
        "orders",
        json!({ "from": "offsets", "offsets": [{ "partition": 2, "offset": 5 }] }),
        json!({ "end": { "offset": 9 }, "isolation": "readCommitted" }),
    );
    id += 1;
    let n = id;
    tab.call(n, "kafka.consume", input).await;
    let (batches, _) = read_stream(&mut tab, n).await;
    assert_eq!(i64s(&batches, "offset"), [5, 6, 7, 8, 9]);

    // One record whole; one that is not there.
    let get = |offset: i64| json!({ "connId": conn, "topic": "orders", "partition": 2, "offset": offset });
    let record = call(&mut tab, &mut id, "kafka.messages.get", get(5)).await;
    assert_eq!(record["payloadText"].as_str(), Some(fifth.as_str()));
    assert_eq!(record["offset"], "5");
    refused(
        &mut tab,
        &mut id,
        "kafka.messages.get",
        get(1 << 40),
        Code::NotFound,
    )
    .await;

    // The compacted topic keeps its tombstones: empty values.
    let input = consume("k-t", "payments", json!({ "from": "earliest" }), json!({}));
    id += 1;
    let n = id;
    tab.call(n, "kafka.consume", input).await;
    let (batches, summary) = read_stream(&mut tab, n).await;
    assert_eq!(summary["endReason"], "end", "{summary}");
    let empty = i64s(&batches, "payloadSize")
        .iter()
        .filter(|s| **s == 0)
        .count();
    assert_eq!(empty, 5, "{summary}");
}

/// One record into partition 0, through what `kafka.produce` sends.
async fn produce_one(topic: &str, value: &str) {
    use mightyconsole_server::tools::kafka::produce::{Draft, send, timestamp_ms};
    let (cluster, _) = Cluster::connect(options("plaintext")).await.unwrap();
    let draft = Draft {
        partition: Some(0),
        key: None,
        value: Some(value.as_bytes().to_vec()),
        headers: Vec::new(),
        timestamp_ms: timestamp_ms(None).unwrap(),
        compression: Default::default(),
    };
    send(&cluster, topic, draft).await.unwrap();
}

/// Whether every partition's leader answers: a new topic is in the metadata a moment before that.
async fn led(cluster: &Cluster, topic: &str) -> bool {
    let found = admin::describe_topic(cluster, topic).await;
    found.is_ok_and(|t| t.partitions.iter().all(|p| p.high.is_some()))
}

/// The topic is new and empty: whatever the stream reads arrived after its start, however long
/// planning takes.
#[tokio::test]
async fn a_consume_that_follows_reads_what_arrives_after_its_start() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut id = 10;
    let profile = json!({ "name": "lab", "bootstrapServers": [creds()["plaintext"]] });
    let connected = call(
        &mut tab,
        &mut id,
        "kafka.connect",
        json!({ "profile": profile }),
    )
    .await;
    let conn = connected["connId"].clone();
    let topic = format!("tsk86-follow-{}", std::process::id());
    let create = json!({ "connId": conn, "name": topic, "partitions": 1, "replicationFactor": 1 });
    call(&mut tab, &mut id, "kafka.topics.create", create).await;
    // The new topic reaches the metadata a moment later.
    let (probe, _) = Cluster::connect(options("plaintext")).await.unwrap();
    for _ in 0..50 {
        if led(&probe, &topic).await {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }

    let input = json!({ "connId": conn, "streamId": "f-1", "topic": topic,
        "start": { "from": "earliest" }, "follow": true, "limit": 1 });
    id += 1;
    tab.call(id, "kafka.consume", input).await;
    let writer = {
        let topic = topic.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(1500)).await;
            produce_one(&topic, "arrived later").await;
        })
    };
    let (batches, summary) = read_stream(&mut tab, id).await;
    writer.await.unwrap();
    assert_eq!(summary["endReason"], "limit", "{summary}");
    assert_eq!(
        column(&batches, "payloadText")[0].as_deref(),
        Some("arrived later")
    );
    let topic = json!({ "connId": conn, "topic": topic });
    call(&mut tab, &mut id, "kafka.topics.delete", topic).await;
}

/// Avro and Protobuf values written with the registry read back as they were; a key, headers,
/// a tombstone; a partition that is not there and a header given twice are refused.
#[tokio::test]
async fn a_record_produced_with_the_registry_reads_back_identical_and_a_null_value_is_a_tombstone()
{
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut id = 10;
    let profile = json!({
        "name": "lab",
        "bootstrapServers": [creds()["plaintext"]],
        "schemaRegistry": { "url": registry_url() },
    });
    let connected = call(
        &mut tab,
        &mut id,
        "kafka.connect",
        json!({ "profile": profile }),
    )
    .await;
    let conn = connected["connId"].clone();
    let topic = format!("tsk86-produce-{}", std::process::id());
    let create = json!({ "connId": conn, "name": topic, "partitions": 3, "replicationFactor": 1 });
    call(&mut tab, &mut id, "kafka.topics.create", create).await;
    let (probe, _) = Cluster::connect(options("plaintext")).await.unwrap();
    for _ in 0..50 {
        if led(&probe, &topic).await {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    let get = |partition: &Value, offset: &Value| {
        let offset: i64 = offset.as_str().unwrap().parse().unwrap();
        json!({ "connId": conn, "topic": topic, "partition": partition, "offset": offset })
    };

    for (source, subject, codec, message_type) in [
        ("orders-avro", "orders-avro-value", "avro", None),
        (
            "orders-proto",
            "orders-proto-value",
            "protobuf",
            Some("lab.orders.Order"),
        ),
    ] {
        // The newest record of the seeded topic, written with the subject's latest version.
        id += 1;
        let n = id;
        let input = json!({ "connId": conn, "streamId": format!("p-{codec}"), "topic": source,
            "start": { "from": "latestN", "n": 1 }, "follow": false });
        tab.call(n, "kafka.consume", input).await;
        let (batches, summary) = read_stream(&mut tab, n).await;
        let text = column(&batches, "payloadText")[0]
            .clone()
            .unwrap_or_else(|| panic!("{summary}"));
        let schema_ref = column(&batches, "schemaRef")[0].clone();
        let key = column(&batches, "keyText")[0].clone().unwrap();

        let value = json!({ "codec": codec, "text": text, "messageType": message_type,
            "schema": { "registry": { "subject": subject, "version": "latest" } } });
        let input = json!({ "connId": conn, "topic": topic,
            "key": { "codec": "utf8", "text": key },
            "headers": [{ "key": "lab-run", "value": codec }], "value": value });
        let sent = call(&mut tab, &mut id, "kafka.produce", input.clone()).await;
        assert!(sent["size"].as_u64().unwrap() > 5, "{sent}");
        // Encoding names the subject and version; decoding, the id.
        let by_subject = format!("registry:{subject}/");
        assert!(
            sent["schemaRef"].as_str().unwrap().starts_with(&by_subject),
            "{sent}"
        );
        // The same key, the same partition; compressed, it reads back the same.
        let mut zstd = input.clone();
        zstd["compression"] = json!("zstd");
        let again = call(&mut tab, &mut id, "kafka.produce", zstd).await;
        assert_eq!(again["partition"], sent["partition"], "{again}");
        let record = call(
            &mut tab,
            &mut id,
            "kafka.messages.get",
            get(&again["partition"], &again["offset"]),
        )
        .await;
        assert_eq!(record["payloadText"].as_str(), Some(text.as_str()), "zstd");

        let record = call(
            &mut tab,
            &mut id,
            "kafka.messages.get",
            get(&sent["partition"], &sent["offset"]),
        )
        .await;
        assert_eq!(record["payloadCodec"], codec, "{record}");
        assert_eq!(
            record["payloadText"].as_str(),
            Some(text.as_str()),
            "{source}"
        );
        assert_eq!(record["schemaRef"].as_str(), schema_ref.as_deref());
        assert_eq!(record["keyText"].as_str(), Some(key.as_str()));
        assert_eq!(record["headers"][0]["name"], "lab-run");
        assert_eq!(record["headers"][0]["value"], codec);
        assert_eq!(record["timestampUs"], sent["timestampUs"]);
    }

    // A tombstone, to the partition asked for.
    let input = json!({ "connId": conn, "topic": topic, "partition": 2,
        "key": { "codec": "utf8", "text": "acct-1" }, "value": null });
    let sent = call(&mut tab, &mut id, "kafka.produce", input).await;
    assert_eq!(
        (sent["partition"].as_i64(), sent["size"].as_u64()),
        (Some(2), Some(0))
    );
    let record = call(
        &mut tab,
        &mut id,
        "kafka.messages.get",
        get(&sent["partition"], &sent["offset"]),
    )
    .await;
    assert_eq!(record["operation"], "delete", "{record}");
    assert_eq!(record["payloadSize"], 0);

    let value = json!({ "codec": "utf8", "text": "x" });
    let details = refused(
        &mut tab,
        &mut id,
        "kafka.produce",
        json!({ "connId": conn, "topic": topic, "partition": 3, "value": value }),
        Code::InvalidArgument,
    )
    .await;
    assert_eq!(details["field"], "partition", "{details}");
    let twice = json!([{ "key": "h", "value": "1" }, { "key": "h", "value": "2" }]);
    let details = refused(
        &mut tab,
        &mut id,
        "kafka.produce",
        json!({ "connId": conn, "topic": topic, "headers": twice, "value": value }),
        Code::InvalidArgument,
    )
    .await;
    assert_eq!(details["field"], "headers", "{details}");

    call(
        &mut tab,
        &mut id,
        "kafka.topics.delete",
        json!({ "connId": conn, "topic": topic }),
    )
    .await;
}

/// Joins `group` on the Kafka 4 `consumer` protocol (KIP-848) with one heartbeat, subscribed to
/// `topic`; the member id it holds.
async fn join_kip848(group: &str, topic: &str) -> String {
    use kafka_protocol::messages::ConsumerGroupHeartbeatRequest;
    let (cluster, _) = Cluster::connect(options("plaintext")).await.unwrap();
    let found = cluster
        .any(
            &FindCoordinatorRequest::default()
                .with_coordinator_keys(vec![StrBytes::from_string(group.to_owned())]),
        )
        .await
        .unwrap();
    let coordinator = found.coordinators[0].node_id.0;
    // From v1 (KIP-1082) the member chooses its id.
    let member = format!("tsk86-member-{}", std::process::id());
    let answer = cluster
        .at_version(coordinator, |v| {
            ConsumerGroupHeartbeatRequest::default()
                .with_group_id(GroupId(StrBytes::from_string(group.to_owned())))
                .with_member_id(StrBytes::from_string(if v >= 1 {
                    member.clone()
                } else {
                    String::new()
                }))
                .with_member_epoch(0)
                .with_rebalance_timeout_ms(30_000)
                .with_subscribed_topic_names(Some(vec![name(topic)]))
                .with_topic_partitions(Some(Vec::new()))
        })
        .await
        .unwrap();
    assert_eq!(answer.error_code, 0, "{:?}", answer.error_message);
    answer.member_id.map_or(member, |m| m.to_string())
}

/// The seeded groups listed and described (members, assignments, lag); a group of its own reset
/// to the latest, then shifted back after a preview that changed nothing; the held group and a
/// KIP-848 group refuse it.
#[tokio::test]
async fn consumer_groups_are_listed_with_lag_and_reset_only_while_nobody_holds_them() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut id = 10;
    let profile = json!({ "name": "lab", "bootstrapServers": [creds()["plaintext"]] });
    let connected = call(
        &mut tab,
        &mut id,
        "kafka.connect",
        json!({ "profile": profile }),
    )
    .await;
    let conn = connected["connId"].clone();

    // The seed: orders-batch read 500 messages and left; orders-live holds its partitions.
    let listed = call(
        &mut tab,
        &mut id,
        "kafka.groups.list",
        json!({ "connId": conn }),
    )
    .await;
    assert_eq!(listed["unreachableBrokers"], json!([]), "{listed}");
    let group = |name: &str| {
        listed["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["groupId"] == name)
            .unwrap_or_else(|| panic!("{name} in {listed}"))
            .clone()
    };
    let batch = group("orders-batch");
    assert_eq!(
        (batch["state"].as_str(), batch["groupType"].as_str()),
        (Some("Empty"), Some("classic")),
        "{batch}"
    );
    assert_eq!(batch["members"], 0);
    assert_eq!(batch["topics"], json!(["orders"]));
    assert!(
        batch["lag"].as_str().unwrap().parse::<i64>().unwrap() > 0,
        "{batch}"
    );
    let live = group("orders-live");
    assert_eq!(live["state"], "Stable", "{live}");
    assert!(live["members"].as_u64().unwrap() >= 1, "{live}");
    let on_topic = call(
        &mut tab,
        &mut id,
        "kafka.groups.list",
        json!({ "connId": conn, "topic": "payments" }),
    )
    .await;
    assert!(
        on_topic["groups"]
            .as_array()
            .unwrap()
            .iter()
            .all(|g| g["topics"] == json!(["payments"])),
        "{on_topic}"
    );

    let described = call(
        &mut tab,
        &mut id,
        "kafka.groups.describe",
        json!({ "connId": conn, "groupId": "orders-live" }),
    )
    .await;
    assert_eq!(described["protocolType"], "consumer", "{described}");
    let assigned: usize = described["members"]
        .as_array()
        .unwrap()
        .iter()
        .flat_map(|m| m["assignment"].as_array().unwrap().iter())
        .filter(|a| a["topic"] == "orders")
        .map(|a| a["partitions"].as_array().unwrap().len())
        .sum();
    assert_eq!(
        assigned, 6,
        "every partition of orders is assigned: {described}"
    );
    // orders-live commits only after reading 100 messages, maybe after this runs: its
    // partitions show with their high watermark, committed or not.
    let offsets = described["offsets"].as_array().unwrap();
    assert_eq!(offsets.len(), 6, "{described}");
    assert!(offsets.iter().all(|o| o["high"].is_string()), "{described}");
    // orders-batch committed in the seed: lag per partition, summing to the list's.
    let batch_detail = call(
        &mut tab,
        &mut id,
        "kafka.groups.describe",
        json!({ "connId": conn, "groupId": "orders-batch" }),
    )
    .await;
    assert_eq!(batch_detail["members"], json!([]), "{batch_detail}");
    let total: i64 = batch_detail["offsets"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|o| o["lag"].as_str()?.parse::<i64>().ok())
        .sum();
    assert_eq!(
        total.to_string(),
        batch["lag"].as_str().unwrap(),
        "{batch_detail}"
    );

    // Held: the preview and the reset are refused before anything is typed or committed.
    let reset = |group: &str, topic: &str, extra: Value| {
        let mut input = json!({ "connId": conn, "groupId": group, "topic": topic });
        for (k, v) in extra.as_object().unwrap() {
            input[k] = v.clone();
        }
        input
    };
    let held = reset("orders-live", "orders", json!({ "to": "earliest" }));
    refused(
        &mut tab,
        &mut id,
        "kafka.groups.previewReset",
        held.clone(),
        Code::FailedPrecondition,
    )
    .await;
    // The reset itself: the name typed, then refused all the same.
    id += 1;
    let n = tab.confirmed(id, "kafka.groups.resetOffsets", held).await;
    tab.error(n, Code::FailedPrecondition).await;

    // A group of its own on a topic of its own: 10 records in each of 2 partitions.
    let pid = std::process::id();
    let topic = format!("tsk86-groups-{pid}");
    let mine = format!("tsk86-reset-{pid}");
    let create = json!({ "connId": conn, "name": topic, "partitions": 2, "replicationFactor": 1 });
    call(&mut tab, &mut id, "kafka.topics.create", create).await;
    let (probe, _) = Cluster::connect(options("plaintext")).await.unwrap();
    for _ in 0..50 {
        if led(&probe, &topic).await {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    for partition in 0..2 {
        for i in 0..10 {
            let value = json!({ "codec": "utf8", "text": format!("r{i}") });
            let input =
                json!({ "connId": conn, "topic": topic, "partition": partition, "value": value });
            call(&mut tab, &mut id, "kafka.produce", input).await;
        }
    }
    let offsets_of = |d: &Value| -> Vec<(i64, Option<String>, Option<String>)> {
        d["offsets"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| {
                (
                    o["partition"].as_i64().unwrap(),
                    o["committed"].as_str().map(str::to_owned),
                    o["lag"].as_str().map(str::to_owned),
                )
            })
            .collect()
    };
    let describe = json!({ "connId": conn, "groupId": mine });
    let before = call(&mut tab, &mut id, "kafka.groups.describe", describe.clone()).await;
    assert_eq!(before["state"], "Dead", "a group nobody made yet: {before}");

    let rows = call(
        &mut tab,
        &mut id,
        "kafka.groups.previewReset",
        reset(&mine, &topic, json!({ "to": "earliest" })),
    )
    .await;
    assert_eq!(
        rows,
        json!([{ "partition": 0, "next": "0" }, { "partition": 1, "next": "0" }])
    );
    let after = call(&mut tab, &mut id, "kafka.groups.describe", describe.clone()).await;
    assert_eq!(
        offsets_of(&after),
        [],
        "the preview committed nothing: {after}"
    );

    let rows = call(
        &mut tab,
        &mut id,
        "kafka.groups.resetOffsets",
        reset(&mine, &topic, json!({ "to": "latest" })),
    )
    .await;
    assert_eq!(
        rows,
        json!([{ "partition": 0, "next": "10" }, { "partition": 1, "next": "10" }])
    );
    let after = call(&mut tab, &mut id, "kafka.groups.describe", describe.clone()).await;
    assert_eq!(
        after["state"], "Empty",
        "the commit made the group: {after}"
    );
    let ten = || Some("10".to_owned());
    let zero = || Some("0".to_owned());
    assert_eq!(offsets_of(&after), [(0, ten(), zero()), (1, ten(), zero())]);

    let back = json!({ "to": "shiftBy", "shiftBy": -3, "partitions": [1] });
    let rows = call(
        &mut tab,
        &mut id,
        "kafka.groups.previewReset",
        reset(&mine, &topic, back.clone()),
    )
    .await;
    assert_eq!(
        rows,
        json!([{ "partition": 1, "current": "10", "next": "7" }])
    );
    let unchanged = call(&mut tab, &mut id, "kafka.groups.describe", describe.clone()).await;
    assert_eq!(offsets_of(&unchanged), offsets_of(&after));
    call(
        &mut tab,
        &mut id,
        "kafka.groups.resetOffsets",
        reset(&mine, &topic, back),
    )
    .await;
    let after = call(&mut tab, &mut id, "kafka.groups.describe", describe.clone()).await;
    let seven = Some("7".to_owned());
    assert_eq!(
        offsets_of(&after),
        [(0, ten(), zero()), (1, seven, Some("3".to_owned()))]
    );

    // Kept within the log; a time after the newest record is the end; a partition not there.
    let rows = call(
        &mut tab,
        &mut id,
        "kafka.groups.previewReset",
        reset(
            &mine,
            &topic,
            json!({ "to": "offset", "offset": 1000, "partitions": [0] }),
        ),
    )
    .await;
    assert_eq!(rows[0]["next"], "10", "{rows}");
    let later = (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_micros() as i64)
        + 60_000_000;
    let rows = call(
        &mut tab,
        &mut id,
        "kafka.groups.previewReset",
        reset(
            &mine,
            &topic,
            json!({ "to": "time", "timeUs": later, "partitions": [1] }),
        ),
    )
    .await;
    assert_eq!(rows[0]["next"], "10", "{rows}");
    let details = refused(
        &mut tab,
        &mut id,
        "kafka.groups.previewReset",
        reset(
            &mine,
            &topic,
            json!({ "to": "earliest", "partitions": [5] }),
        ),
        Code::InvalidArgument,
    )
    .await;
    assert_eq!(details["field"], "partitions", "{details}");

    // A group on the consumer protocol (KIP-848), held by one member.
    let modern = format!("tsk86-kip848-{pid}");
    join_kip848(&modern, &topic).await;
    let d = call(
        &mut tab,
        &mut id,
        "kafka.groups.describe",
        json!({ "connId": conn, "groupId": modern }),
    )
    .await;
    assert_eq!(d["groupType"], "consumer", "{d}");
    assert_eq!(d["members"].as_array().unwrap().len(), 1, "{d}");
    let listed = call(
        &mut tab,
        &mut id,
        "kafka.groups.list",
        json!({ "connId": conn }),
    )
    .await;
    let found = listed["groups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["groupId"] == modern.as_str())
        .cloned();
    assert_eq!(
        found.as_ref().map(|g| g["groupType"].clone()),
        Some(json!("consumer")),
        "{listed}"
    );
    assert_eq!(
        found.as_ref().map(|g| g["members"].clone()),
        Some(json!(1)),
        "{listed}"
    );
    refused(
        &mut tab,
        &mut id,
        "kafka.groups.previewReset",
        reset(&modern, &topic, json!({ "to": "earliest" })),
        Code::FailedPrecondition,
    )
    .await;

    call(
        &mut tab,
        &mut id,
        "kafka.topics.delete",
        json!({ "connId": conn, "topic": topic }),
    )
    .await;
}

/// A mapping tried before it is saved: the registry's Avro on the values of orders-avro, UTF-8 on
/// its keys; a target that is not a topic is refused.
#[tokio::test]
async fn a_mapping_is_tested_on_the_topics_last_records() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut id = 10;
    let profile = json!({
        "name": "lab",
        "bootstrapServers": [creds()["plaintext"]],
        "schemaRegistry": { "url": registry_url() },
    });
    let connected = call(
        &mut tab,
        &mut id,
        "kafka.connect",
        json!({ "profile": profile }),
    )
    .await;
    let conn = connected["connId"].clone();
    let mapping = |part: &str, codec: &str, registry: Value| json!({ "id": "m1", "target": { "kind": "topic", "name": "orders-avro" }, "part": part, "codec": codec, "registry": registry });
    let mut value = mapping(
        "value",
        "avro",
        json!({ "subject": "orders-avro-value", "version": "latest" }),
    );
    value["wireFormat"] = json!("confluent");
    let out = call(
        &mut tab,
        &mut id,
        "kafka.schemas.test",
        json!({ "connId": conn, "mapping": value, "limit": 5 }),
    )
    .await;
    assert_eq!(
        (out["decoded"].as_u64(), out["failed"].as_u64()),
        (Some(5), Some(0)),
        "{out}"
    );
    assert!(
        out["rows"][0]["text"]
            .as_str()
            .unwrap()
            .contains("\"customer\""),
        "{out}"
    );
    let key = mapping("key", "utf8", Value::Null);
    let out = call(
        &mut tab,
        &mut id,
        "kafka.schemas.test",
        json!({ "connId": conn, "mapping": key, "limit": 3 }),
    )
    .await;
    assert_eq!(out["decoded"], 3, "{out}");
    assert!(
        out["rows"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("customer-"),
        "{out}"
    );
    let subject = json!({ "id": "m2", "target": { "kind": "subject", "pattern": "orders.>" }, "part": "value", "codec": "json" });
    let details = refused(
        &mut tab,
        &mut id,
        "kafka.schemas.test",
        json!({ "connId": conn, "mapping": subject }),
        Code::InvalidArgument,
    )
    .await;
    assert_eq!(details["field"], "mapping.target", "{details}");
}

/// The lab registry through `kafka.registry.*`: its subjects with their latest version and type,
/// a version's schema with its references, the topics a subject names; a subject of its own:
/// checked, registered, an incompatible change refused with the registry's reasons, its level set.
#[tokio::test]
async fn the_registry_lists_subjects_checks_registers_and_sets_levels() {
    let server = start().await;
    let browser = server.browser().await;
    let mut tab = server.tab(&browser).await;
    let mut id = 10;
    let profile = json!({
        "name": "lab",
        "bootstrapServers": [creds()["plaintext"]],
        "schemaRegistry": { "url": registry_url() },
    });
    let connected = call(
        &mut tab,
        &mut id,
        "kafka.connect",
        json!({ "profile": profile }),
    )
    .await;
    let conn = connected["connId"].clone();
    let info = call(
        &mut tab,
        &mut id,
        "kafka.registry.info",
        json!({ "connId": conn }),
    )
    .await;
    assert_eq!(info["mode"], "READWRITE", "{info}");

    let subjects = call(
        &mut tab,
        &mut id,
        "kafka.registry.subjects",
        json!({ "connId": conn }),
    )
    .await;
    let of = |name: &str| {
        subjects
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["subject"] == name)
            .cloned()
            .unwrap_or_else(|| panic!("{name} in {subjects}"))
    };
    let avro = of("orders-avro-value");
    assert_eq!(
        (avro["latestVersion"].as_u64(), avro["schemaType"].as_str()),
        (Some(2), Some("avro")),
        "{avro}"
    );
    assert_eq!(avro["compatibility"], "BACKWARD", "{avro}");
    assert_eq!(of("orders-proto-value")["schemaType"], "protobuf");

    let proto = call(
        &mut tab,
        &mut id,
        "kafka.registry.schema",
        json!({ "connId": conn, "subject": "orders-proto-value", "version": "latest" }),
    )
    .await;
    assert_eq!(
        proto["references"][0]["subject"], "lab/common/money.proto",
        "{proto}"
    );
    let by_id = call(
        &mut tab,
        &mut id,
        "kafka.registry.schema",
        json!({ "connId": conn, "id": proto["id"] }),
    )
    .await;
    assert_eq!(by_id["schema"], proto["schema"]);
    let versions = call(
        &mut tab,
        &mut id,
        "kafka.registry.versions",
        json!({ "connId": conn, "subject": "orders-avro-value" }),
    )
    .await;
    assert_eq!(versions, json!([1, 2]));
    let topics = call(
        &mut tab,
        &mut id,
        "kafka.registry.topicsForSubject",
        json!({ "connId": conn, "subject": "orders-avro-value" }),
    )
    .await;
    assert_eq!(
        topics,
        json!([{ "topic": "orders-avro", "part": "value", "strategy": "TopicNameStrategy" }])
    );

    let subject = format!("tsk86-registry-{}-value", std::process::id());
    let v1 = r#"{"type":"record","name":"R","fields":[{"name":"a","type":"string"}]}"#;
    let v2 = r#"{"type":"record","name":"R","fields":[{"name":"a","type":"string"},{"name":"b","type":"int","default":0}]}"#;
    let breaking = r#"{"type":"record","name":"R","fields":[{"name":"a","type":"int"}]}"#;
    let check = |schema: &str| json!({ "connId": conn, "subject": subject, "schema": schema, "schemaType": "avro" });
    let fresh = call(&mut tab, &mut id, "kafka.registry.check", check(v1)).await;
    assert_eq!(fresh["compatible"], true, "{fresh}");
    let mut register = check(v1);
    register["normalize"] = json!(true);
    let first = call(&mut tab, &mut id, "kafka.registry.register", register).await;
    assert_eq!(first["version"], 1, "{first}");
    let set = json!({ "connId": conn, "subject": subject, "level": "BACKWARD" });
    call(&mut tab, &mut id, "kafka.registry.setCompatibility", set).await;
    let ok = call(&mut tab, &mut id, "kafka.registry.check", check(v2)).await;
    assert_eq!(ok["compatible"], true, "{ok}");
    let second = call(&mut tab, &mut id, "kafka.registry.register", check(v2)).await;
    assert_eq!(second["version"], 2, "{second}");
    let bad = call(&mut tab, &mut id, "kafka.registry.check", check(breaking)).await;
    assert_eq!(bad["compatible"], false, "{bad}");
    assert!(!bad["messages"].as_array().unwrap().is_empty(), "{bad}");
    let wrong = json!({ "connId": conn, "subject": subject, "level": "SOMETIMES" });
    let details = refused(
        &mut tab,
        &mut id,
        "kafka.registry.setCompatibility",
        wrong,
        Code::InvalidArgument,
    )
    .await;
    assert_eq!(details["field"], "level", "{details}");
}
