//! Kafka (Mightyconsole spec §7, TSK-86): connect, the cluster and its brokers, topics. The
//! client is ours, on `kafka-protocol` ([`client`], §7.6).

pub mod admin;
pub mod client;
pub mod profile;
pub mod sasl;

use std::collections::BTreeMap;
use std::sync::Arc;

use ambidex::{Ctx, RegistryError, Router, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use self::admin::{
    KafkaBroker, KafkaClusterInfo, KafkaConfigEntry, KafkaTopicDetail, KafkaTopicSummary,
};
use self::client::Cluster;
use self::profile::ConnectKafkaProfile;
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
        let (cluster, metadata) = Cluster::connect(profile::options(&profile, via)?).await?;
        let handle = self
            .0
            .insert_for(&ctx.session().id, TOOL, Arc::new(cluster), target);
        Ok(KafkaConnectOutput {
            conn_id: handle.conn_id,
            cluster_id: admin::cluster_id_of(&metadata),
            controller_id: metadata.controller_id.0,
            brokers: admin::brokers_of(&metadata),
        })
    }

    /// Test connection of the profile form: the draft connects and nothing is kept.
    #[rpc::mutation(
        perm = "kafka.read",
        risk = Risk::Read,
        redact = ["draft.secrets", "draft.line.env.value"],
        audit = "always"
    )]
    async fn test(&self, ctx: Ctx, input: ToolTestInput) -> ToolResult<KafkaTestOutput> {
        let (profile, _, via) = self
            .0
            .test_profile_via::<ConnectKafkaProfile>(&ctx, TOOL, input)
            .await?;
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
    Ok(())
}
