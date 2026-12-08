//! Cluster, brokers and topics (Mightyconsole spec §7.3, §7.5).

use std::collections::{BTreeMap, HashMap};

use kafka_protocol::messages::create_topics_request::{CreatableTopic, CreatableTopicConfig};
use kafka_protocol::messages::delete_topics_request::DeleteTopicState;
use kafka_protocol::messages::describe_configs_request::DescribeConfigsResource;
use kafka_protocol::messages::list_offsets_request::{ListOffsetsPartition, ListOffsetsTopic};
use kafka_protocol::messages::metadata_response::MetadataResponseTopic;
use kafka_protocol::messages::{
    ApiKey, BrokerId, CreateTopicsRequest, DeleteTopicsRequest, DescribeConfigsRequest,
    ListOffsetsRequest, MetadataResponse, TopicName,
};
use kafka_protocol::protocol::StrBytes;
use schemars::JsonSchema;
use serde::Serialize;
use ts_rs::TS;

use super::TOOL;
use super::client::{Cluster, check};
use crate::core::{ToolError, ToolErrorKind};

/// ListOffsets' timestamps for the ends of a partition.
pub(super) const EARLIEST: i64 = -2;
pub(super) const LATEST: i64 = -1;
/// DescribeConfigs' resource types.
const TOPIC: i8 = 2;
const BROKER: i8 = 4;
/// How long the controller may take to create or delete a topic.
const ADMIN_TIMEOUT_MS: i32 = 15_000;

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaBroker {
    pub id: i32,
    pub host: String,
    pub port: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rack: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaApiVersion {
    pub key: i16,
    pub name: String,
    pub min: i16,
    pub max: i16,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaBrokerDetail {
    #[serde(flatten)]
    #[ts(flatten)]
    pub broker: KafkaBroker,
    pub api_versions: Vec<KafkaApiVersion>,
    /// Why this broker could not be reached (it is in the metadata all the same).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaClusterInfo {
    pub cluster_id: String,
    pub controller_id: i32,
    pub brokers: Vec<KafkaBrokerDetail>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaConfigEntry {
    pub name: String,
    /// Absent for a sensitive entry.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub value: Option<String>,
    /// `default`, `dynamicTopic`, `dynamicBroker`, `dynamicDefaultBroker`, `staticBroker`,
    /// `dynamicLogger` or `unknown`.
    pub source: String,
    pub read_only: bool,
    pub sensitive: bool,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaTopicSummary {
    pub name: String,
    pub partitions: u32,
    pub replication_factor: u32,
    /// High minus low watermarks over the partitions; absent when one has no leader.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub messages: Option<i64>,
    pub internal: bool,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaPartition {
    pub partition: i32,
    /// -1 without a leader.
    pub leader: i32,
    pub replicas: Vec<i32>,
    pub isr: Vec<i32>,
    pub offline: Vec<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub low: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "number")]
    pub high: Option<i64>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaTopicDetail {
    pub partitions: Vec<KafkaPartition>,
    pub configs: Vec<KafkaConfigEntry>,
}

fn str_bytes(s: &str) -> StrBytes {
    StrBytes::from_string(s.to_owned())
}

pub(super) fn topic_name(s: &str) -> TopicName {
    TopicName(str_bytes(s))
}

pub fn brokers_of(metadata: &MetadataResponse) -> Vec<KafkaBroker> {
    let mut brokers: Vec<KafkaBroker> = metadata
        .brokers
        .iter()
        .map(|b| KafkaBroker {
            id: b.node_id.0,
            host: b.host.to_string(),
            port: b.port,
            rack: b.rack.as_ref().map(ToString::to_string),
        })
        .collect();
    brokers.sort_by_key(|b| b.id);
    brokers
}

pub fn cluster_id_of(metadata: &MetadataResponse) -> String {
    metadata
        .cluster_id
        .as_ref()
        .map(ToString::to_string)
        .unwrap_or_default()
}

pub async fn describe_cluster(cluster: &Cluster) -> Result<KafkaClusterInfo, ToolError> {
    let metadata = cluster.metadata(Some(Vec::new())).await?;
    let brokers = futures_util::future::join_all(brokers_of(&metadata).into_iter().map(
        |broker| async move {
            let (api_versions, error) = match cluster.api_versions(broker.id).await {
                Ok(versions) => {
                    let versions = versions
                        .into_iter()
                        .map(|(key, (min, max))| KafkaApiVersion {
                            key,
                            name: ApiKey::try_from(key)
                                .map(|k| format!("{k:?}"))
                                .unwrap_or_else(|_| key.to_string()),
                            min,
                            max,
                        })
                        .collect();
                    (versions, None)
                }
                Err(e) => (Vec::new(), Some(e.message)),
            };
            KafkaBrokerDetail {
                broker,
                api_versions,
                error,
            }
        },
    ))
    .await;
    Ok(KafkaClusterInfo {
        cluster_id: cluster_id_of(&metadata),
        controller_id: metadata.controller_id.0,
        brokers,
    })
}

async fn configs(
    cluster: &Cluster,
    broker: Option<i32>,
    resource_type: i8,
    name: &str,
) -> Result<Vec<KafkaConfigEntry>, ToolError> {
    let request = DescribeConfigsRequest::default().with_resources(vec![
        DescribeConfigsResource::default()
            .with_resource_type(resource_type)
            .with_resource_name(str_bytes(name))
            // Null asks for every key.
            .with_configuration_keys(None),
    ]);
    let answer = match broker {
        Some(id) => cluster.at(id, &request).await?,
        None => cluster.any(&request).await?,
    };
    let result = answer.results.into_iter().next().ok_or_else(|| {
        ToolError::new(
            ToolErrorKind::Remote,
            TOOL,
            "DescribeConfigs answered nothing",
        )
    })?;
    check(
        result.error_code,
        name,
        result.error_message.as_ref().map(|m| m.as_str()),
    )?;
    let mut entries: Vec<KafkaConfigEntry> = result
        .configs
        .into_iter()
        .map(|c| KafkaConfigEntry {
            name: c.name.to_string(),
            value: c.value.filter(|_| !c.is_sensitive).map(|v| v.to_string()),
            source: match c.config_source {
                1 => "dynamicTopic",
                2 => "dynamicBroker",
                3 => "dynamicDefaultBroker",
                4 => "staticBroker",
                5 => "default",
                6 => "dynamicLogger",
                _ => "unknown",
            }
            .to_owned(),
            read_only: c.read_only,
            sensitive: c.is_sensitive,
        })
        .collect();
    entries.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(entries)
}

pub async fn broker_configs(
    cluster: &Cluster,
    broker: i32,
) -> Result<Vec<KafkaConfigEntry>, ToolError> {
    configs(cluster, Some(broker), BROKER, &broker.to_string()).await
}

/// `(topic, partition)` to the offset at `timestamp`, asked of each partition's leader. A
/// partition without a leader, or whose leader does not answer for it, is left out.
pub(super) async fn offsets(
    cluster: &Cluster,
    topics: &[MetadataResponseTopic],
    timestamp: i64,
) -> Result<HashMap<(String, i32), i64>, ToolError> {
    Ok(offsets_at(cluster, topics, timestamp, false)
        .await?
        .into_iter()
        .map(|(k, (offset, _))| (k, offset))
        .collect())
}

/// [`offsets`] with the timestamp of the record found, and `committed` for the last stable
/// offset rather than the high watermark (`read_committed`). For a time, the offset is -1 when no
/// record is at or after it.
pub(super) async fn offsets_at(
    cluster: &Cluster,
    topics: &[MetadataResponseTopic],
    timestamp: i64,
    committed: bool,
) -> Result<HashMap<(String, i32), (i64, i64)>, ToolError> {
    let mut by_leader: BTreeMap<i32, BTreeMap<String, Vec<ListOffsetsPartition>>> = BTreeMap::new();
    for topic in topics {
        let name = topic
            .name
            .as_ref()
            .map(|n| n.0.to_string())
            .unwrap_or_default();
        for p in &topic.partitions {
            if p.leader_id.0 < 0 {
                continue;
            }
            by_leader
                .entry(p.leader_id.0)
                .or_default()
                .entry(name.clone())
                .or_default()
                .push(
                    ListOffsetsPartition::default()
                        .with_partition_index(p.partition_index)
                        .with_timestamp(timestamp),
                );
        }
    }
    let mut found = HashMap::new();
    for (leader, topics) in by_leader {
        let request = ListOffsetsRequest::default()
            .with_replica_id(BrokerId(-1))
            .with_isolation_level(i8::from(committed))
            .with_topics(
                topics
                    .into_iter()
                    .map(|(name, partitions)| {
                        ListOffsetsTopic::default()
                            .with_name(topic_name(&name))
                            .with_partitions(partitions)
                    })
                    .collect(),
            );
        let answer = match cluster.at(leader, &request).await {
            // The rest of the cluster stays browsable with a broker down.
            Err(e) if e.kind == ToolErrorKind::Connect => continue,
            answer => answer?,
        };
        for topic in answer.topics {
            for p in topic.partitions {
                if p.error_code == 0 {
                    found.insert(
                        (topic.name.0.to_string(), p.partition_index),
                        (p.offset, p.timestamp),
                    );
                }
            }
        }
    }
    Ok(found)
}

async fn summaries(
    cluster: &Cluster,
    topics: &[MetadataResponseTopic],
) -> Result<Vec<KafkaTopicSummary>, ToolError> {
    let low = offsets(cluster, topics, EARLIEST).await?;
    let high = offsets(cluster, topics, LATEST).await?;
    let mut out: Vec<KafkaTopicSummary> = topics
        .iter()
        .map(|t| {
            let name = t.name.as_ref().map(|n| n.0.to_string()).unwrap_or_default();
            let messages = t
                .partitions
                .iter()
                .map(|p| {
                    let key = (name.clone(), p.partition_index);
                    Some(high.get(&key)? - low.get(&key)?)
                })
                .sum();
            KafkaTopicSummary {
                partitions: u32::try_from(t.partitions.len()).unwrap_or(u32::MAX),
                replication_factor: t
                    .partitions
                    .first()
                    .map(|p| u32::try_from(p.replica_nodes.len()).unwrap_or(u32::MAX))
                    .unwrap_or_default(),
                messages,
                internal: t.is_internal,
                name,
            }
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub async fn list_topics(
    cluster: &Cluster,
    include_internal: bool,
) -> Result<Vec<KafkaTopicSummary>, ToolError> {
    let mut topics = cluster.metadata(None).await?.topics;
    topics.retain(|t| t.error_code == 0 && (include_internal || !t.is_internal));
    summaries(cluster, &topics).await
}

/// One topic's metadata; `NotFound` when there is none.
pub(super) async fn one_topic(
    cluster: &Cluster,
    name: &str,
) -> Result<MetadataResponseTopic, ToolError> {
    let topic = cluster
        .metadata(Some(vec![name.to_owned()]))
        .await?
        .topics
        .into_iter()
        .next()
        .ok_or_else(|| ToolError::not_found(TOOL, "topic", format!("no topic {name}")))?;
    check(topic.error_code, name, None)?;
    Ok(topic)
}

pub async fn describe_topic(cluster: &Cluster, name: &str) -> Result<KafkaTopicDetail, ToolError> {
    let topic = one_topic(cluster, name).await?;
    let slice = std::slice::from_ref(&topic);
    let low = offsets(cluster, slice, EARLIEST).await?;
    let high = offsets(cluster, slice, LATEST).await?;
    let ids = |brokers: &[BrokerId]| brokers.iter().map(|b| b.0).collect();
    let mut partitions: Vec<KafkaPartition> = topic
        .partitions
        .iter()
        .map(|p| {
            let key = (name.to_owned(), p.partition_index);
            KafkaPartition {
                partition: p.partition_index,
                leader: p.leader_id.0,
                replicas: ids(&p.replica_nodes),
                isr: ids(&p.isr_nodes),
                offline: ids(&p.offline_replicas),
                low: low.get(&key).copied(),
                high: high.get(&key).copied(),
            }
        })
        .collect();
    partitions.sort_by_key(|p| p.partition);
    Ok(KafkaTopicDetail {
        partitions,
        configs: configs(cluster, None, TOPIC, name).await?,
    })
}

pub async fn create_topic(
    cluster: &Cluster,
    name: &str,
    partitions: i32,
    replication_factor: i16,
    configs: &BTreeMap<String, String>,
) -> Result<KafkaTopicSummary, ToolError> {
    let request = CreateTopicsRequest::default()
        .with_timeout_ms(ADMIN_TIMEOUT_MS)
        .with_topics(vec![
            CreatableTopic::default()
                .with_name(topic_name(name))
                .with_num_partitions(partitions)
                .with_replication_factor(replication_factor)
                .with_configs(
                    configs
                        .iter()
                        .map(|(k, v)| {
                            CreatableTopicConfig::default()
                                .with_name(str_bytes(k))
                                .with_value(Some(str_bytes(v)))
                        })
                        .collect(),
                ),
        ]);
    let controller = cluster.controller().await?;
    for result in cluster.at(controller, &request).await?.topics {
        check(
            result.error_code,
            name,
            result.error_message.as_ref().map(|m| m.as_str()),
        )?;
    }
    // The new topic may take a moment to appear in the metadata: answer with what was asked.
    Ok(KafkaTopicSummary {
        name: name.to_owned(),
        partitions: u32::try_from(partitions).unwrap_or_default(),
        replication_factor: u32::try_from(replication_factor).unwrap_or_default(),
        messages: Some(0),
        internal: false,
    })
}

pub async fn delete_topic(cluster: &Cluster, name: &str) -> Result<(), ToolError> {
    let controller = cluster.controller().await?;
    let answer = cluster
        .at_version(controller, |version| {
            let request = DeleteTopicsRequest::default().with_timeout_ms(ADMIN_TIMEOUT_MS);
            if version >= 6 {
                request.with_topics(vec![
                    DeleteTopicState::default().with_name(Some(topic_name(name))),
                ])
            } else {
                request.with_topic_names(vec![topic_name(name)])
            }
        })
        .await?;
    for result in answer.responses {
        check(
            result.error_code,
            name,
            result.error_message.as_ref().map(|m| m.as_str()),
        )?;
    }
    Ok(())
}
