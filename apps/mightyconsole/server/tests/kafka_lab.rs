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
    refused(
        &mut tab,
        &mut id,
        "kafka.topics.describe",
        topic,
        Code::NotFound,
    )
    .await;
}
