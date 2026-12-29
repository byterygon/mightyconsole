//! Kafka (Mightyconsole spec §7, TSK-86): connect, the cluster and its brokers, topics, and
//! reading them ([`consume`]). The client is ours, on `kafka-protocol` ([`client`], §7.6).

pub mod admin;
pub mod client;
pub mod consume;
pub mod groups;
pub mod produce;
pub mod profile;
pub mod records;
pub mod registry;
pub mod sasl;

use std::collections::BTreeMap;
use std::sync::Arc;

use ambidex::{BinarySink, Ctx, RegistryError, Router, rpc};
use message_codecs::{Message, Part, SchemaIssue, Target};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use self::admin::{
    KafkaBroker, KafkaClusterInfo, KafkaConfigEntry, KafkaTopicDetail, KafkaTopicSummary,
};
use self::client::Cluster;
use self::consume::{
    Consume, KafkaConsumeInput, KafkaGetMessageInput, KafkaOffsetAt, KafkaOffsetsInput,
};
use self::groups::{
    KafkaGroupDetail, KafkaGroupInput, KafkaGroupsList, KafkaGroupsListInput,
    KafkaResetOffsetsInput, KafkaResetRow,
};
use self::produce::{Draft, KafkaProduceInput, KafkaProduceOutput};
use self::profile::ConnectKafkaProfile;
use crate::core::messaging::record::MessageRecord;
use crate::core::messaging::tail::{self, Feed, TailRequest, TailSummary};
use crate::core::messaging::{decode_row, jq_filter, tool_error};
use crate::core::stored::ToolTestInput;
use crate::core::{Empty, Handle, Hub, ToolError, ToolResult};

pub const TOOL: &str = "kafka";
/// The client library, for the About page.
pub const LIBRARY: &str = "kafka-protocol 0.18";

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaConnectInput {
    pub profile_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaConnectOutput {
    pub conn_id: String,
    pub cluster_id: String,
    pub controller_id: i32,
    pub brokers: Vec<KafkaBroker>,
    /// What is wrong with the profile's local schemas and mappings (they are left out).
    pub schema_issues: Vec<SchemaIssue>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaTestOutput {
    pub cluster_id: String,
    pub brokers: Vec<KafkaBroker>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaConnIdInput {
    pub conn_id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaBrokerInput {
    pub conn_id: String,
    pub broker_id: i32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaTopicsListInput {
    pub conn_id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub include_internal: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaTopicInput {
    pub conn_id: String,
    pub topic: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaCreateTopicInput {
    pub conn_id: String,
    pub name: String,
    pub partitions: i32,
    pub replication_factor: i16,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub configs: Option<BTreeMap<String, String>>,
}

fn handle(hub: &Hub, ctx: &Ctx, conn_id: &str) -> Result<Handle<Cluster>, ToolError> {
    hub.get::<Cluster>(&ctx.session().id, TOOL, conn_id)
}

/// `kafka.connect`, `kafka.test`, `kafka.disconnect`.
pub struct KafkaApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka")]
impl KafkaApi {
    /// Opens a stored profile: the first bootstrap server that answers, and the brokers.
    #[rpc::mutation(perm = "kafka.read", risk = Risk::Read, audit = "always")]
    async fn connect(&self, ctx: Ctx, input: KafkaConnectInput) -> ToolResult<KafkaConnectOutput> {
        let (profile, target, via) = self
            .0
            .connect_profile_via::<ConnectKafkaProfile>(&ctx, TOOL, input.profile_id)
            .await?;
        // Checked before connecting: a registry the profile cannot use fails the connect.
        let (codecs, schema_issues) = profile::codecs(&profile, &via)?;
        let (cluster, metadata) = Cluster::connect(profile::options(&profile, via)?).await?;
        let session = ctx.session().id.clone();
        let handle = self.0.insert_for(&session, TOOL, Arc::new(cluster), target);
        self.0.set_codecs(&session, &handle.conn_id, codecs)?;
        Ok(KafkaConnectOutput {
            conn_id: handle.conn_id,
            cluster_id: admin::cluster_id_of(&metadata),
            controller_id: metadata.controller_id.0,
            brokers: admin::brokers_of(&metadata),
            schema_issues,
        })
    }

    /// Test connection of the profile form: the draft connects and nothing is kept.
    #[rpc::mutation(
        perm = "kafka.read",
        risk = Risk::Read,
        redact = ["draft.secrets", "draft.line.env.value", "draft.line.pac.password"],
        audit = "always"
    )]
    async fn test(&self, ctx: Ctx, input: ToolTestInput) -> ToolResult<KafkaTestOutput> {
        let (profile, _, via) = self
            .0
            .test_profile_via::<ConnectKafkaProfile>(&ctx, TOOL, input)
            .await?;
        profile::codecs(&profile, &via)?;
        let (_, metadata) = Cluster::connect(profile::options(&profile, via)?).await?;
        Ok(KafkaTestOutput {
            cluster_id: admin::cluster_id_of(&metadata),
            brokers: admin::brokers_of(&metadata),
        })
    }

    /// Releases the connection; idempotent.
    #[rpc::mutation(perm = "kafka.read", risk = Risk::Read)]
    async fn disconnect(&self, ctx: Ctx, input: KafkaConnIdInput) -> ToolResult<Empty> {
        self.0.remove(&ctx.session().id, TOOL, &input.conn_id);
        Ok(Empty {})
    }

    /// Reads a topic from the last n messages, the earliest, the latest, offsets or a time, up
    /// to the end there was at the start unless it follows (spec §7.5). Partitions are assigned
    /// by hand: no group, nothing committed.
    #[rpc::stream(perm = "kafka.read", risk = Risk::Read, timeout_max = "12h")]
    async fn consume(
        &self,
        ctx: Ctx,
        input: KafkaConsumeInput,
        sink: BinarySink,
    ) -> ToolResult<TailSummary> {
        let session = ctx.session().id.clone();
        let claim = self.0.claim_stream(&session, TOOL, &input.stream_id)?;
        let (h, _busy) = self.0.busy::<Cluster>(&session, TOOL, &input.conn_id)?;
        let codecs = self.0.codecs(&session, &input.conn_id)?;
        let progress = self.0.progress(&session, claim.stream_id());
        let source = Consume::plan(&h.value, &input).await?;
        let decode = input.decode.clone().unwrap_or_default();
        let target = |m: &Message| {
            Some(Target::Topic {
                name: m.source.clone(),
            })
        };
        let req = TailRequest {
            codecs: &codecs,
            decode: &decode,
            filter: input.filter.as_ref(),
            max_scan: input.max_scan,
            jq_budget: jq_filter::budget(input.jq_timeout_ms),
            limit: input.limit,
            target: &target,
            system: TOOL,
        };
        let feed = Feed::pull(source, h.token.child_token());
        tail::run(sink, feed, req, &progress, &h.token).await
    }

    /// Writes one record through the codecs (the Composer's Send) with acks=all, and answers
    /// with its partition and offset; a null value is a tombstone (spec §7.5).
    #[rpc::mutation(perm = "kafka.write", risk = Risk::Write)]
    async fn produce(&self, ctx: Ctx, input: KafkaProduceInput) -> ToolResult<KafkaProduceOutput> {
        let session = ctx.session().id.clone();
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let codecs = self.0.codecs(&session, &input.conn_id)?;
        let target = Target::Topic {
            name: input.topic.clone(),
        };
        let key = match &input.key {
            Some(k) => Some(
                codecs
                    .encode(Some(&target), Part::Key, k)
                    .await
                    .map_err(|e| tool_error(TOOL, e))?
                    .bytes,
            ),
            None => None,
        };
        let value = match &input.value {
            Some(v) => Some(
                codecs
                    .encode(Some(&target), Part::Value, v)
                    .await
                    .map_err(|e| tool_error(TOOL, e))?,
            ),
            None => None,
        };
        let size = value.as_ref().map_or(0, |v| v.bytes.len() as u64);
        let schema_ref = value.as_ref().and_then(|v| v.schema_ref.clone());
        let draft = Draft {
            partition: input.partition,
            key,
            value: value.map(|v| v.bytes),
            headers: produce::headers(input.headers.as_deref().unwrap_or_default())?,
            timestamp_ms: produce::timestamp_ms(input.timestamp_us)?,
            compression: input.compression.unwrap_or_default(),
        };
        let (partition, offset, timestamp_us) =
            produce::send(&h.value, &input.topic, draft).await?;
        Ok(KafkaProduceOutput {
            partition,
            offset: offset.to_string(),
            timestamp_us,
            size,
            schema_ref,
        })
    }
}

/// `kafka.messages.*`.
pub struct KafkaMessagesApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka.messages")]
impl KafkaMessagesApi {
    /// One whole record, for "Load full payload".
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: KafkaGetMessageInput) -> ToolResult<MessageRecord> {
        let session = ctx.session().id.clone();
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let message = consume::get(&h.value, &input).await?.ok_or_else(|| {
            ToolError::not_found(
                TOOL,
                "message",
                format!(
                    "no message at offset {} of {} partition {}",
                    input.offset, input.topic, input.partition
                ),
            )
        })?;
        let codecs = self.0.codecs(&session, &input.conn_id)?;
        let mut decode = input.decode.unwrap_or_default();
        decode.max_payload_bytes = Some(
            u32::try_from(message.payload.len())
                .unwrap_or(u32::MAX)
                .max(1),
        );
        let target = Target::Topic {
            name: input.topic.clone(),
        };
        let row = decode_row(&codecs, message, &decode, Some(&target), 0).await;
        Ok(MessageRecord::from_row(&row))
    }
}

/// `kafka.groups.*`: consumer groups, their lag, and resetting their offsets.
pub struct KafkaGroupsApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka.groups")]
impl KafkaGroupsApi {
    /// Every group the brokers coordinate, with its members, topics and lag; with `topic`, the
    /// groups that committed on it and their lag there.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: KafkaGroupsListInput) -> ToolResult<KafkaGroupsList> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(groups::list(&h.value, input.topic.as_deref()).await?)
    }

    /// A group's members (with their assignments) and its offsets per partition with lag.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn describe(&self, ctx: Ctx, input: KafkaGroupInput) -> ToolResult<KafkaGroupDetail> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(groups::describe(&h.value, &input.group_id).await?)
    }

    /// What `resetOffsets` would commit, committing nothing (the dialog's Preview). `Conflict`
    /// unless the group is Empty or Dead.
    #[rpc::query(name = "previewReset", perm = "kafka.read", risk = Risk::Read)]
    async fn preview_reset(
        &self,
        ctx: Ctx,
        input: KafkaResetOffsetsInput,
    ) -> ToolResult<Vec<KafkaResetRow>> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(groups::plan(&h.value, &input).await?.1)
    }

    /// Commits a topic's offsets for an Empty or Dead group (generation -1): the earliest, the
    /// latest, an offset, a time, or shifted by n; each kept within the log.
    #[rpc::mutation(name = "resetOffsets", perm = "kafka.destroy", risk = Risk::Destructive)]
    async fn reset_offsets(
        &self,
        ctx: Ctx,
        input: KafkaResetOffsetsInput,
    ) -> ToolResult<Vec<KafkaResetRow>> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(groups::reset(&h.value, &input).await?)
    }
}

/// How long a mapping test reads records.
const TEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

/// `kafka.schemas.test`.
pub struct KafkaSchemasApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka.schemas")]
impl KafkaSchemasApi {
    /// A mapping, maybe not saved, tried on the topic's last records (20 by default, spread
    /// over its partitions): what each key or value decodes to, or why it fails.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn test(
        &self,
        ctx: Ctx,
        input: crate::core::messaging::MappingTestInput,
    ) -> ToolResult<crate::core::messaging::MappingTestOutput> {
        use crate::core::messaging::tail::PullSource;
        use crate::core::messaging::{MappingSample, test_mapping};
        let message_codecs::MappingTarget::Topic { name } = &input.mapping.target else {
            return Err(ToolError::invalid(
                TOOL,
                "mapping.target",
                "a Kafka mapping applies to a topic",
            )
            .into());
        };
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let codecs = self.0.codecs(&ctx.session().id, &input.conn_id)?;
        let want = input.limit();
        let read: KafkaConsumeInput = serde_json::from_value(serde_json::json!({
            "connId": input.conn_id, "streamId": "", "topic": name,
            "start": { "from": "latestN", "n": want }, "follow": false,
        }))
        .map_err(|e| ToolError::invalid(TOOL, "mapping.target", e.to_string()))?;
        let key = input.mapping.part == message_codecs::Part::Key;
        let sampled = async {
            let mut source = Consume::plan(&h.value, &read).await?;
            let mut samples = Vec::new();
            while samples.len() < want {
                let Some(batch) = source.next().await? else {
                    break;
                };
                for m in batch {
                    let payload = if key {
                        m.key.unwrap_or_default()
                    } else {
                        m.payload
                    };
                    samples.push(MappingSample {
                        subject: format!("{name} [{}]", m.partition.unwrap_or_default()),
                        sequence: m.offset.and_then(|o| u64::try_from(o).ok()),
                        payload,
                    });
                }
            }
            samples.truncate(want);
            Ok::<_, ToolError>(samples)
        };
        let samples = tokio::time::timeout(TEST_TIMEOUT, sampled)
            .await
            .map_err(|_| {
                ToolError::new(
                    crate::core::ToolErrorKind::Remote,
                    TOOL,
                    format!(
                        "the test read records for {} s without finishing",
                        TEST_TIMEOUT.as_secs()
                    ),
                )
                .retryable(true)
            })??;
        let note = samples.is_empty().then(|| format!("{name} has no records"));
        Ok(test_mapping(&codecs, &input, format!("topic {name}"), samples, note).await)
    }
}

/// `kafka.cluster.*`.
pub struct KafkaClusterApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka.cluster")]
impl KafkaClusterApi {
    /// The brokers, the controller, and what each broker speaks.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn describe(&self, ctx: Ctx, input: KafkaConnIdInput) -> ToolResult<KafkaClusterInfo> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(admin::describe_cluster(&h.value).await?)
    }
}

/// `kafka.brokers.*`.
pub struct KafkaBrokersApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka.brokers")]
impl KafkaBrokersApi {
    /// One broker's configuration; sensitive values are never returned.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn configs(
        &self,
        ctx: Ctx,
        input: KafkaBrokerInput,
    ) -> ToolResult<Vec<KafkaConfigEntry>> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(admin::broker_configs(&h.value, input.broker_id).await?)
    }
}

/// `kafka.topics.*`.
pub struct KafkaTopicsApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka.topics")]
impl KafkaTopicsApi {
    /// The topics in name order, with their message counts.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn list(
        &self,
        ctx: Ctx,
        input: KafkaTopicsListInput,
    ) -> ToolResult<Vec<KafkaTopicSummary>> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(admin::list_topics(&h.value, input.include_internal == Some(true)).await?)
    }

    /// Partitions with their watermarks, and the topic's configuration.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn describe(&self, ctx: Ctx, input: KafkaTopicInput) -> ToolResult<KafkaTopicDetail> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(admin::describe_topic(&h.value, &input.topic).await?)
    }

    /// Each partition's offset at the earliest, the latest or a time (ListOffsets).
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn offsets(&self, ctx: Ctx, input: KafkaOffsetsInput) -> ToolResult<Vec<KafkaOffsetAt>> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        Ok(consume::topic_offsets(&h.value, &input).await?)
    }

    /// Creates a topic; `Conflict` when it exists.
    #[rpc::mutation(perm = "kafka.write", risk = Risk::Write)]
    async fn create(
        &self,
        ctx: Ctx,
        input: KafkaCreateTopicInput,
    ) -> ToolResult<KafkaTopicSummary> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        let summary = admin::create_topic(
            &h.value,
            &input.name,
            input.partitions,
            input.replication_factor,
            &input.configs.unwrap_or_default(),
        )
        .await?;
        Ok(summary)
    }

    /// Deletes a topic with its messages.
    #[rpc::mutation(perm = "kafka.destroy", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: KafkaTopicInput) -> ToolResult<Empty> {
        let h = handle(&self.0, &ctx, &input.conn_id)?;
        admin::delete_topic(&h.value, &input.topic).await?;
        Ok(Empty {})
    }
}

pub fn mount(router: &Router, hub: &Arc<Hub>) -> Result<(), RegistryError> {
    router.mount(KafkaApi(Arc::clone(hub)))?;
    router.mount(KafkaClusterApi(Arc::clone(hub)))?;
    router.mount(KafkaBrokersApi(Arc::clone(hub)))?;
    router.mount(KafkaTopicsApi(Arc::clone(hub)))?;
    router.mount(KafkaMessagesApi(Arc::clone(hub)))?;
    router.mount(KafkaGroupsApi(Arc::clone(hub)))?;
    router.mount(KafkaSchemasApi(Arc::clone(hub)))?;
    router.mount(registry::KafkaRegistryApi(Arc::clone(hub)))?;
    Ok(())
}
