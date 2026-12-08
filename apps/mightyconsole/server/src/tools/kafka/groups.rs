//! Consumer groups (Mightyconsole spec §7.3 "Consumer groups", "Group", "Reset offsets"; §7.5):
//! `kafka.groups.list`, `describe`, `previewReset` and `resetOffsets`.
//!
//! A broker lists the groups it coordinates, so the list asks every broker and describes each
//! group at the broker that listed it. Classic groups are described with DescribeGroups (the
//! members' assignments decoded from the consumer protocol); groups on the Kafka 4 `consumer`
//! protocol (KIP-848) with ConsumerGroupDescribe. Lag is the high watermark minus the committed
//! offset, as `kafka-consumer-groups` shows it.
//!
//! A reset commits with generation -1, as an admin, only while the group is Empty or Dead. The
//! preview computes the same plan and commits nothing: it is a query of its own, so it needs
//! only `kafka.read` (DOC-21 Open question 111).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Duration;

use bytes::Bytes;
use kafka_protocol::ResponseError;
use kafka_protocol::messages::offset_commit_request::{
    OffsetCommitRequestPartition, OffsetCommitRequestTopic,
};
use kafka_protocol::messages::offset_fetch_request::OffsetFetchRequestGroup;
use kafka_protocol::messages::{
    ConsumerGroupDescribeRequest, ConsumerProtocolAssignment, DescribeGroupsRequest,
    FindCoordinatorRequest, GroupId, ListGroupsRequest, OffsetCommitRequest, OffsetFetchRequest,
};
use kafka_protocol::protocol::{Decodable, StrBytes};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::TOOL;
use super::admin::{EARLIEST, LATEST, offsets, offsets_at, one_topic, topic_name};
use super::client::{Cluster, check};
use crate::core::{ToolError, ToolErrorKind};

// ---- Wire types --------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGroupsListInput {
    pub conn_id: String,
    /// Only the groups with an offset committed on this topic, their lag on it alone (the
    /// topic's Consumers tab).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub topic: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGroupSummary {
    pub group_id: String,
    /// Stable, Empty, PreparingRebalance, CompletingRebalance, Dead; Assigning or Reconciling for
    /// a `consumer` group.
    pub state: String,
    /// `classic`, `consumer` (KIP-848), `share` or `streams`.
    pub group_type: String,
    /// The classic protocol type: `consumer`, `connect`, or empty.
    pub protocol_type: String,
    pub coordinator: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub members: Option<u32>,
    /// Topics with a committed offset.
    pub topics: Vec<String>,
    /// The lag summed over the partitions with a committed offset; decimal. Absent when no
    /// offset is committed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lag: Option<String>,
    /// Why the group could not be described (a share or streams group, an ACL).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGroupsList {
    pub groups: Vec<KafkaGroupSummary>,
    /// Brokers that did not answer: the groups they coordinate are missing.
    pub unreachable_brokers: Vec<i32>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGroupInput {
    pub conn_id: String,
    pub group_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaAssigned {
    pub topic: String,
    pub partitions: Vec<i32>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGroupMember {
    pub member_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub instance_id: Option<String>,
    pub client_id: String,
    pub host: String,
    pub assignment: Vec<KafkaAssigned>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGroupOffset {
    pub topic: String,
    pub partition: i32,
    /// Decimal; absent when the group committed nothing on this partition.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub committed: Option<String>,
    /// The high watermark; decimal.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub high: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub lag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub metadata: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaGroupDetail {
    pub group_id: String,
    pub state: String,
    pub group_type: String,
    pub protocol_type: String,
    /// The assignor (`range`, `cooperative-sticky`, `uniform`, ...).
    pub protocol: String,
    pub coordinator: i32,
    pub members: Vec<KafkaGroupMember>,
    pub offsets: Vec<KafkaGroupOffset>,
}

#[derive(Debug, Clone, Copy, Deserialize, TS, JsonSchema, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum KafkaResetTo {
    Earliest,
    Latest,
    Offset,
    Time,
    ShiftBy,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaResetOffsetsInput {
    pub conn_id: String,
    pub group_id: String,
    pub topic: String,
    /// Every partition of the topic when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub partitions: Option<Vec<i32>>,
    pub to: KafkaResetTo,
    /// `offset`: the offset (kept within the partition's log).
    #[serde(default)]
    #[ts(optional = nullable, type = "number | null")]
    pub offset: Option<i64>,
    /// `time`: the first record at or after it, in microseconds since the epoch.
    #[serde(default)]
    #[ts(optional = nullable, type = "number | null")]
    pub time_us: Option<i64>,
    /// `shiftBy`: added to the committed offset (negative goes back).
    #[serde(default)]
    #[ts(optional = nullable, type = "number | null")]
    pub shift_by: Option<i64>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaResetRow {
    pub partition: i32,
    /// Decimal; absent when nothing is committed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub current: Option<String>,
    /// Decimal; absent when the partition is left as it is (`shiftBy` with nothing committed).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next: Option<String>,
    /// The broker refused this partition's commit.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

// ---- Asking the coordinators -----------------------------------------------------------------

/// What one DescribeGroups or ConsumerGroupDescribe says about a group.
struct Described {
    /// `classic` when DescribeGroups answered, `consumer` when ConsumerGroupDescribe did.
    group_type: &'static str,
    state: String,
    protocol_type: String,
    protocol: String,
    members: Vec<KafkaGroupMember>,
}

/// A committed offset: (topic, partition) → (offset, metadata).
type Commit = (i64, Option<String>);
type Committed = BTreeMap<(String, i32), Commit>;

const RETRIES: u32 = 5;
const RETRY_PAUSE: Duration = Duration::from_millis(200);

fn retriable(code: i16) -> bool {
    matches!(
        ResponseError::try_from_code(code),
        Some(
            ResponseError::NotCoordinator
                | ResponseError::CoordinatorLoadInProgress
                | ResponseError::CoordinatorNotAvailable
        )
    )
}

/// The broker that coordinates `group`, asked of the first broker that answers.
async fn coordinator(cluster: &Cluster, group: &str) -> Result<i32, ToolError> {
    let key = || StrBytes::from_string(group.to_owned());
    let mut attempt = 0;
    loop {
        let brokers = cluster.metadata(Some(Vec::new())).await?.brokers;
        let mut found = Err(ToolError::new(
            ToolErrorKind::Connect,
            TOOL,
            "no broker answered",
        ));
        for b in &brokers {
            found = cluster
                .at_version(b.node_id.0, |v| {
                    if v >= 4 {
                        FindCoordinatorRequest::default().with_coordinator_keys(vec![key()])
                    } else {
                        FindCoordinatorRequest::default().with_key(key())
                    }
                })
                .await;
            if !matches!(&found, Err(e) if e.kind == ToolErrorKind::Connect) {
                break;
            }
        }
        let found = found?;
        let (code, node, message) = match found.coordinators.first() {
            Some(c) => (c.error_code, c.node_id.0, c.error_message.clone()),
            None => (
                found.error_code,
                found.node_id.0,
                found.error_message.clone(),
            ),
        };
        if retriable(code) && attempt < RETRIES {
            attempt += 1;
            tokio::time::sleep(RETRY_PAUSE).await;
            continue;
        }
        check(code, group, message.as_deref())?;
        return Ok(node);
    }
}

/// The groups broker `id` coordinates: (group id, state, type, protocol type).
async fn listed(
    cluster: &Cluster,
    id: i32,
) -> Result<Vec<(String, String, String, String)>, ToolError> {
    let answer = cluster.at(id, &ListGroupsRequest::default()).await?;
    check(answer.error_code, "the group list", None)?;
    Ok(answer
        .groups
        .into_iter()
        .map(|g| {
            let kind = if g.group_type.is_empty() {
                "classic".to_owned()
            } else {
                g.group_type.to_lowercase()
            };
            (
                g.group_id.0.to_string(),
                g.group_state.to_string(),
                kind,
                g.protocol_type.to_string(),
            )
        })
        .collect())
}

/// The assignment a classic consumer group's leader gave a member; nothing for a member that is
/// rebalancing (no bytes yet) or for another protocol type.
fn assignment(protocol_type: &str, bytes: &Bytes) -> Vec<KafkaAssigned> {
    if protocol_type != "consumer" || bytes.len() < 2 {
        return Vec::new();
    }
    let mut buf = bytes.clone();
    // A newer version than ours keeps the fields we know first.
    let version = bytes::Buf::get_i16(&mut buf).clamp(0, 3);
    ConsumerProtocolAssignment::decode(&mut buf, version)
        .map(|a| {
            a.assigned_partitions
                .into_iter()
                .map(|t| KafkaAssigned {
                    topic: t.topic.0.to_string(),
                    partitions: t.partitions,
                })
                .collect()
        })
        .unwrap_or_default()
}

/// Describes `groups` at their coordinator `id`: classic ones with DescribeGroups, the others
/// (or a classic answer saying the group is not classic) with ConsumerGroupDescribe.
async fn describe_at(
    cluster: &Cluster,
    id: i32,
    groups: &[(String, String)],
) -> Result<HashMap<String, Result<Described, ToolError>>, ToolError> {
    let mut out = HashMap::new();
    let mut modern: Vec<String> = groups
        .iter()
        .filter(|(_, kind)| kind == "consumer")
        .map(|(g, _)| g.clone())
        .collect();
    let classic: Vec<GroupId> = groups
        .iter()
        .filter(|(_, kind)| kind != "consumer")
        .map(|(g, _)| GroupId(StrBytes::from_string(g.clone())))
        .collect();
    if !classic.is_empty() {
        let answer = cluster
            .at(id, &DescribeGroupsRequest::default().with_groups(classic))
            .await?;
        for g in answer.groups {
            let name = g.group_id.0.to_string();
            // Kafka 4 answers GROUP_ID_NOT_FOUND for a group on another protocol.
            if g.error_code == ResponseError::GroupIdNotFound.code() {
                modern.push(name);
                continue;
            }
            let described = check(g.error_code, &name, g.error_message.as_deref()).map(|()| {
                let protocol_type = g.protocol_type.to_string();
                Described {
                    group_type: "classic",
                    state: g.group_state.to_string(),
                    protocol: g.protocol_data.to_string(),
                    members: g
                        .members
                        .iter()
                        .map(|m| KafkaGroupMember {
                            member_id: m.member_id.to_string(),
                            instance_id: m.group_instance_id.as_ref().map(StrBytes::to_string),
                            client_id: m.client_id.to_string(),
                            host: m.client_host.to_string(),
                            assignment: assignment(&protocol_type, &m.member_assignment),
                        })
                        .collect(),
                    protocol_type,
                }
            });
            out.insert(name, described);
        }
    }
    if !modern.is_empty() {
        let request = ConsumerGroupDescribeRequest::default().with_group_ids(
            modern
                .iter()
                .map(|g| GroupId(StrBytes::from_string(g.clone())))
                .collect(),
        );
        let answer = cluster.at(id, &request).await?;
        for g in answer.groups {
            let name = g.group_id.0.to_string();
            let described =
                check(g.error_code, &name, g.error_message.as_deref()).map(|()| Described {
                    group_type: "consumer",
                    state: g.group_state.to_string(),
                    protocol_type: "consumer".to_owned(),
                    protocol: g.assignor_name.to_string(),
                    members: g
                        .members
                        .iter()
                        .map(|m| KafkaGroupMember {
                            member_id: m.member_id.to_string(),
                            instance_id: m.instance_id.as_ref().map(StrBytes::to_string),
                            client_id: m.client_id.to_string(),
                            host: m.client_host.to_string(),
                            assignment: m
                                .assignment
                                .topic_partitions
                                .iter()
                                .map(|t| KafkaAssigned {
                                    topic: t.topic_name.0.to_string(),
                                    partitions: t.partitions.clone(),
                                })
                                .collect(),
                        })
                        .collect(),
                });
            out.insert(name, described);
        }
    }
    Ok(out)
}

/// The offsets `groups` committed, asked of their coordinator `id`: in one request from
/// OffsetFetch v8 (Kafka 3.0), one per group before.
async fn committed_at(
    cluster: &Cluster,
    id: i32,
    groups: &[String],
) -> Result<HashMap<String, Result<Committed, ToolError>>, ToolError> {
    let mut out = HashMap::new();
    let mut spoken = 0;
    let mut rest = groups;
    while let Some(first) = rest.first() {
        let answer = cluster
            .at_version(id, |v| {
                spoken = v;
                if v >= 8 {
                    OffsetFetchRequest::default().with_groups(
                        rest.iter()
                            .map(|g| {
                                OffsetFetchRequestGroup::default()
                                    .with_group_id(GroupId(StrBytes::from_string(g.clone())))
                                    .with_topics(None)
                            })
                            .collect(),
                    )
                } else {
                    OffsetFetchRequest::default()
                        .with_group_id(GroupId(StrBytes::from_string(first.clone())))
                        .with_topics(None)
                }
            })
            .await?;
        if spoken >= 8 {
            for g in answer.groups {
                let name = g.group_id.0.to_string();
                let found = check(g.error_code, &name, None).map(|()| {
                    g.topics
                        .into_iter()
                        .flat_map(|t| {
                            let topic = t.name.0.to_string();
                            t.partitions
                                .into_iter()
                                .filter(|p| p.error_code == 0)
                                .map(move |p| {
                                    (
                                        (topic.clone(), p.partition_index),
                                        (p.committed_offset, p.metadata.map(|m| m.to_string())),
                                    )
                                })
                        })
                        .collect()
                });
                out.insert(name, found);
            }
            rest = &[];
        } else {
            let found = check(answer.error_code, first, None).map(|()| {
                answer
                    .topics
                    .into_iter()
                    .flat_map(|t| {
                        let topic = t.name.0.to_string();
                        t.partitions
                            .into_iter()
                            .filter(|p| p.error_code == 0)
                            .map(move |p| {
                                (
                                    (topic.clone(), p.partition_index),
                                    (p.committed_offset, p.metadata.map(|m| m.to_string())),
                                )
                            })
                    })
                    .collect()
            });
            out.insert(first.clone(), found);
            rest = &rest[1..];
        }
    }
    Ok(out)
}

/// The high watermark of every partition of `topics`.
async fn highs(
    cluster: &Cluster,
    topics: &BTreeSet<String>,
) -> Result<HashMap<(String, i32), i64>, ToolError> {
    if topics.is_empty() {
        return Ok(HashMap::new());
    }
    let meta = cluster
        .metadata(Some(topics.iter().cloned().collect()))
        .await?;
    let known: Vec<_> = meta
        .topics
        .into_iter()
        .filter(|t| t.error_code == 0)
        .collect();
    offsets(cluster, &known, LATEST).await
}

fn lag(committed: i64, high: Option<i64>) -> Option<i64> {
    (committed >= 0).then_some(())?;
    Some((high? - committed).max(0))
}

// ---- The procedures --------------------------------------------------------------------------

/// Every group of every broker, with its members, topics and lag.
pub async fn list(cluster: &Cluster, topic: Option<&str>) -> Result<KafkaGroupsList, ToolError> {
    let brokers: Vec<i32> = cluster
        .metadata(Some(Vec::new()))
        .await?
        .brokers
        .iter()
        .map(|b| b.node_id.0)
        .collect();
    let mut groups = Vec::new();
    let mut unreachable = Vec::new();
    let mut topics = BTreeSet::new();
    let mut commits: HashMap<String, Committed> = HashMap::new();
    for id in brokers {
        let found = match listed(cluster, id).await {
            Err(e) if e.kind == ToolErrorKind::Connect => {
                unreachable.push(id);
                continue;
            }
            found => found?,
        };
        let kinds: Vec<(String, String)> = found
            .iter()
            .map(|(g, _, kind, _)| (g.clone(), kind.clone()))
            .collect();
        let describable: Vec<(String, String)> = kinds
            .iter()
            .filter(|(_, kind)| kind == "classic" || kind == "consumer")
            .cloned()
            .collect();
        let described = describe_at(cluster, id, &describable).await?;
        let ids: Vec<String> = describable.iter().map(|(g, _)| g.clone()).collect();
        let mut committed = committed_at(cluster, id, &ids).await?;
        for (group, state, kind, protocol_type) in found {
            let mut error = None;
            let mut members = None;
            let mut state = state;
            match described.get(&group) {
                Some(Ok(d)) => {
                    members = Some(u32::try_from(d.members.len()).unwrap_or(u32::MAX));
                    state = d.state.clone();
                }
                Some(Err(e)) => error = Some(e.message.clone()),
                None if kind != "classic" && kind != "consumer" => {
                    error = Some(format!("Mightyconsole does not describe {kind} groups yet"));
                }
                None => {}
            }
            let mine = match committed.remove(&group) {
                Some(Ok(c)) => c,
                Some(Err(e)) => {
                    error.get_or_insert(e.message);
                    Committed::new()
                }
                None => Committed::new(),
            };
            let mine: Committed = mine
                .into_iter()
                .filter(|((t, _), (o, _))| *o >= 0 && topic.is_none_or(|want| t == want))
                .collect();
            if topic.is_some() && mine.is_empty() {
                continue;
            }
            topics.extend(mine.keys().map(|(t, _)| t.clone()));
            commits.insert(group.clone(), mine);
            groups.push(KafkaGroupSummary {
                group_id: group,
                state,
                group_type: kind,
                protocol_type,
                coordinator: id,
                members,
                topics: Vec::new(),
                lag: None,
                error,
            });
        }
    }
    let high = highs(cluster, &topics).await?;
    for g in &mut groups {
        let mine = commits.remove(&g.group_id).unwrap_or_default();
        let lags: Vec<i64> = mine
            .iter()
            .filter_map(|((t, p), (o, _))| lag(*o, high.get(&(t.clone(), *p)).copied()))
            .collect();
        g.lag = (!lags.is_empty()).then(|| lags.iter().sum::<i64>().to_string());
        g.topics = mine
            .keys()
            .map(|(t, _)| t.clone())
            .collect::<BTreeSet<_>>()
            .into_iter()
            .collect();
    }
    groups.sort_by(|a, b| a.group_id.cmp(&b.group_id));
    unreachable.sort_unstable();
    Ok(KafkaGroupsList {
        groups,
        unreachable_brokers: unreachable,
    })
}

fn not_found(e: &ToolError) -> bool {
    e.remote
        .as_ref()
        .is_some_and(|r| r.code == ResponseError::GroupIdNotFound.code().to_string())
}

/// Kafka 4 says GROUP_ID_NOT_FOUND both for a group nobody made yet and for one of a type that
/// DescribeGroups and ConsumerGroupDescribe do not describe: the coordinator's list tells which.
async fn missing(cluster: &Cluster, id: i32, group: &str) -> Result<Described, ToolError> {
    match listed(cluster, id)
        .await?
        .into_iter()
        .find(|(g, ..)| g == group)
    {
        Some((_, _, kind, _)) => Err(ToolError::not_found(
            TOOL,
            "group",
            format!(
                "{group} is a {kind} group; Mightyconsole describes classic and consumer groups"
            ),
        )),
        // Nobody made it yet: Dead, as older brokers say; a reset may make it.
        None => Ok(Described {
            group_type: "classic",
            state: "Dead".to_owned(),
            protocol_type: String::new(),
            protocol: String::new(),
            members: Vec::new(),
        }),
    }
}

/// One group at its coordinator, retried while the coordinator moves or loads.
async fn described(
    cluster: &Cluster,
    group: &str,
) -> Result<(i32, Described, Committed), ToolError> {
    let mut attempt = 0;
    loop {
        let id = coordinator(cluster, group).await?;
        let one = [(group.to_owned(), "classic".to_owned())];
        let answer = async {
            let mut d = describe_at(cluster, id, &one).await?;
            let mut c = committed_at(cluster, id, &[group.to_owned()]).await?;
            let d = match d.remove(group) {
                Some(Err(e)) if not_found(&e) => missing(cluster, id, group).await?,
                Some(d) => d?,
                None => missing(cluster, id, group).await?,
            };
            let c = c.remove(group).unwrap_or(Ok(Committed::new()))?;
            Ok::<_, ToolError>((id, d, c))
        }
        .await;
        match answer {
            Err(e)
                if attempt < RETRIES
                    && e.remote
                        .as_ref()
                        .is_some_and(|r| r.code.parse::<i16>().is_ok_and(retriable)) =>
            {
                attempt += 1;
                tokio::time::sleep(RETRY_PAUSE).await;
            }
            answer => return answer,
        }
    }
}

/// A group's members and its offsets per partition with lag.
pub async fn describe(cluster: &Cluster, group: &str) -> Result<KafkaGroupDetail, ToolError> {
    let (id, d, committed) = described(cluster, group).await?;
    let mut keys: BTreeMap<(String, i32), Option<Commit>> =
        committed.into_iter().map(|(k, v)| (k, Some(v))).collect();
    // An assigned partition shows even before anything is committed on it.
    for m in &d.members {
        for a in &m.assignment {
            for p in &a.partitions {
                keys.entry((a.topic.clone(), *p)).or_insert(None);
            }
        }
    }
    let topics: BTreeSet<String> = keys.keys().map(|(t, _)| t.clone()).collect();
    let high = highs(cluster, &topics).await?;
    let offsets = keys
        .into_iter()
        .map(|((topic, partition), c)| {
            let h = high.get(&(topic.clone(), partition)).copied();
            let (committed, metadata) = match c {
                Some((o, m)) if o >= 0 => (Some(o), m.filter(|m| !m.is_empty())),
                _ => (None, None),
            };
            KafkaGroupOffset {
                lag: committed.and_then(|o| lag(o, h)).map(|l| l.to_string()),
                committed: committed.map(|o| o.to_string()),
                high: h.map(|h| h.to_string()),
                metadata,
                topic,
                partition,
            }
        })
        .collect();
    Ok(KafkaGroupDetail {
        group_id: group.to_owned(),
        state: d.state,
        group_type: d.group_type.to_owned(),
        protocol_type: d.protocol_type,
        protocol: d.protocol,
        coordinator: id,
        members: d.members,
        offsets,
    })
}

/// The states a reset may commit in: nobody holds the group.
fn idle(state: &str) -> bool {
    matches!(state, "Empty" | "Dead")
}

/// What a reset would commit: one row per partition, computed and committed nowhere. Refused
/// unless the group is Empty or Dead, the preview too, so the conflict shows before anyone types
/// the group's name.
pub async fn plan(
    cluster: &Cluster,
    input: &KafkaResetOffsetsInput,
) -> Result<(i32, Vec<KafkaResetRow>), ToolError> {
    let (id, d, committed) = described(cluster, &input.group_id).await?;
    if !idle(&d.state) {
        return Err(ToolError::new(
            ToolErrorKind::Conflict,
            TOOL,
            format!(
                "The group has active members; stop them first ({} is {})",
                input.group_id, d.state
            ),
        ));
    }
    let need = |field: &str, value: Option<i64>| {
        value.ok_or_else(|| {
            ToolError::invalid(TOOL, field, format!("{field} is needed for this target"))
        })
    };
    let topic = one_topic(cluster, &input.topic).await?;
    let all: Vec<i32> = topic.partitions.iter().map(|p| p.partition_index).collect();
    let mut chosen = match &input.partitions {
        None => all.clone(),
        Some(ps) => {
            if let Some(p) = ps.iter().find(|p| !all.contains(p)) {
                return Err(ToolError::invalid(
                    TOOL,
                    "partitions",
                    format!("{} has no partition {p}", input.topic),
                ));
            }
            ps.clone()
        }
    };
    chosen.sort_unstable();
    chosen.dedup();
    let low = offsets(cluster, std::slice::from_ref(&topic), EARLIEST).await?;
    let high = offsets(cluster, std::slice::from_ref(&topic), LATEST).await?;
    let at_time = match input.to {
        KafkaResetTo::Time => {
            let us = need("timeUs", input.time_us)?;
            offsets_at(
                cluster,
                std::slice::from_ref(&topic),
                us.div_euclid(1000),
                false,
            )
            .await?
        }
        _ => HashMap::new(),
    };
    let mut rows = Vec::with_capacity(chosen.len());
    for p in chosen {
        let key = (input.topic.clone(), p);
        let (Some(&lo), Some(&hi)) = (low.get(&key), high.get(&key)) else {
            return Err(ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!(
                    "partition {p} of {} has no leader; reset the others",
                    input.topic
                ),
            ));
        };
        let current = committed.get(&key).map(|(o, _)| *o).filter(|o| *o >= 0);
        let next = match input.to {
            KafkaResetTo::Earliest => Some(lo),
            KafkaResetTo::Latest => Some(hi),
            KafkaResetTo::Offset => Some(need("offset", input.offset)?),
            // No record at or after the time: the end, where new records will come.
            KafkaResetTo::Time => Some(
                at_time
                    .get(&key)
                    .map(|(o, _)| *o)
                    .filter(|o| *o >= 0)
                    .unwrap_or(hi),
            ),
            // Nothing committed is nothing to shift: the partition stays as it is.
            KafkaResetTo::ShiftBy => {
                let by = need("shiftBy", input.shift_by)?;
                current.map(|c| c.saturating_add(by))
            }
        }
        // Kept within the log, as kafka-consumer-groups does.
        .map(|n| n.clamp(lo, hi));
        rows.push(KafkaResetRow {
            partition: p,
            current: current.map(|c| c.to_string()),
            next: next.map(|n| n.to_string()),
            error: None,
        });
    }
    Ok((id, rows))
}

/// A refusal that means someone holds the group after all.
fn held(code: i16) -> bool {
    matches!(
        ResponseError::try_from_code(code),
        Some(
            ResponseError::UnknownMemberId
                | ResponseError::IllegalGeneration
                | ResponseError::RebalanceInProgress
                | ResponseError::StaleMemberEpoch
        )
    )
}

/// Commits the plan as an admin (generation -1, no member).
pub async fn reset(
    cluster: &Cluster,
    input: &KafkaResetOffsetsInput,
) -> Result<Vec<KafkaResetRow>, ToolError> {
    let (id, mut rows) = plan(cluster, input).await?;
    let partitions: Vec<OffsetCommitRequestPartition> = rows
        .iter()
        .filter_map(|r| {
            Some(
                OffsetCommitRequestPartition::default()
                    .with_partition_index(r.partition)
                    .with_committed_offset(r.next.as_ref()?.parse().ok()?)
                    .with_committed_leader_epoch(-1),
            )
        })
        .collect();
    if partitions.is_empty() {
        return Ok(rows);
    }
    let request = OffsetCommitRequest::default()
        .with_group_id(GroupId(StrBytes::from_string(input.group_id.clone())))
        .with_generation_id_or_member_epoch(-1)
        .with_member_id(StrBytes::default())
        .with_topics(vec![
            OffsetCommitRequestTopic::default()
                .with_name(topic_name(&input.topic))
                .with_partitions(partitions),
        ]);
    let answer = cluster.at(id, &request).await?;
    let mut refused = 0;
    let mut sent = 0;
    for t in answer.topics {
        for p in t.partitions {
            sent += 1;
            if p.error_code == 0 {
                continue;
            }
            if held(p.error_code) {
                refused += 1;
            }
            let what = format!("partition {}", p.partition_index);
            let message = check(p.error_code, &what, None).err().map(|e| e.message);
            if let Some(row) = rows.iter_mut().find(|r| r.partition == p.partition_index) {
                row.error = message;
            }
        }
    }
    if sent > 0 && refused == sent {
        return Err(ToolError::new(
            ToolErrorKind::Conflict,
            TOOL,
            format!(
                "The group has active members; stop them first ({} joined while the reset was prepared)",
                input.group_id
            ),
        ));
    }
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use bytes::BytesMut;
    use kafka_protocol::messages::consumer_protocol_assignment::TopicPartition;
    use kafka_protocol::protocol::Encodable;

    #[test]
    fn a_member_assignment_is_decoded_and_an_empty_one_is_nothing() {
        let mut buf = BytesMut::new();
        bytes::BufMut::put_i16(&mut buf, 3);
        ConsumerProtocolAssignment::default()
            .with_assigned_partitions(vec![
                TopicPartition::default()
                    .with_topic(topic_name("orders"))
                    .with_partitions(vec![0, 2]),
            ])
            .encode(&mut buf, 3)
            .unwrap();
        let got = assignment("consumer", &buf.freeze());
        assert_eq!(got.len(), 1);
        assert_eq!(
            (got[0].topic.as_str(), got[0].partitions.clone()),
            ("orders", vec![0, 2])
        );
        assert!(assignment("consumer", &Bytes::new()).is_empty());
        assert!(assignment("connect", &Bytes::from_static(b"\0\0xyz")).is_empty());
    }

    #[test]
    fn lag_needs_a_commit_and_never_goes_below_zero() {
        assert_eq!(lag(5, Some(9)), Some(4));
        assert_eq!(lag(-1, Some(9)), None);
        assert_eq!(lag(5, None), None);
        assert_eq!(lag(12, Some(9)), Some(0));
        assert!(idle("Empty") && idle("Dead") && !idle("Stable"));
        assert!(held(ResponseError::UnknownMemberId.code()) && !held(0));
    }
}
