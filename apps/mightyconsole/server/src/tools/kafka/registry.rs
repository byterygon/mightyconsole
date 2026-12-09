//! The Schema Registry of a Kafka profile (Mightyconsole spec §7.3 "Registry", "Subject"; §7.5
//! `kafka.registry.*`): its subjects with their latest version, type and compatibility; a version's
//! schema with its references; checking a schema against a version before registering it; the
//! compatibility level, global or per subject; and the topics a subject's name points to. The
//! client is the connection's (its codecs'), built from `fields.schemaRegistry`.

use std::collections::BTreeSet;
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use futures_util::{StreamExt, stream};
use message_codecs::registry::SchemaReference;
use message_codecs::{NamingStrategy, RegistryClient, SchemaType, SchemaVersion};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::TOOL;
use super::client::Cluster;
use crate::core::messaging::tool_error;
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};

const LATEST: SchemaVersion = SchemaVersion::Latest(message_codecs::Latest::Latest);

/// Registry requests in flight for one subjects list.
const AT_ONCE: usize = 8;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaRegistryInput {
    pub conn_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaRegistryInfo {
    pub url: String,
    /// The global compatibility level (BACKWARD, FULL_TRANSITIVE, NONE, ...).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compatibility: Option<String>,
    /// READWRITE, READONLY or IMPORT.
    pub mode: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaSubjectSummary {
    pub subject: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub latest_version: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub schema_type: Option<SchemaType>,
    /// The subject's own level; absent when it follows the global one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub compatibility: Option<String>,
    /// Why the subject's latest version could not be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaSubjectInput {
    pub conn_id: String,
    pub subject: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaSchemaInput {
    pub conn_id: String,
    /// With `version`; or `id` alone.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
    /// A number or `"latest"`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub version: Option<SchemaVersion>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub id: Option<u32>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaRegistrySchema {
    pub id: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u32>,
    pub schema_type: SchemaType,
    pub schema: String,
    pub references: Vec<SchemaReference>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaCheckInput {
    pub conn_id: String,
    pub subject: String,
    pub schema: String,
    pub schema_type: SchemaType,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub references: Option<Vec<SchemaReference>>,
    /// The version to check against: a number or `"latest"` (the default).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub against: Option<SchemaVersion>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaCheckOutput {
    pub compatible: bool,
    /// Why not (the registry's verbose messages).
    pub messages: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaRegisterInput {
    pub conn_id: String,
    pub subject: String,
    pub schema: String,
    pub schema_type: SchemaType,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub references: Option<Vec<SchemaReference>>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub normalize: Option<bool>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaRegisterOutput {
    pub id: u32,
    pub version: u32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaSetCompatibilityInput {
    pub conn_id: String,
    /// `null`: the global level.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub subject: Option<String>,
    pub level: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaCompatibilityOutput {
    pub level: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaSubjectTopic {
    pub topic: String,
    /// `key` or `value`; absent when the name does not say (TopicRecordName, RecordName).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub part: Option<String>,
    pub strategy: NamingStrategy,
}

/// The compatibility levels a registry takes.
pub const LEVELS: [&str; 7] = [
    "BACKWARD",
    "BACKWARD_TRANSITIVE",
    "FORWARD",
    "FORWARD_TRANSITIVE",
    "FULL",
    "FULL_TRANSITIVE",
    "NONE",
];

fn registry(hub: &Hub, ctx: &Ctx, conn_id: &str) -> Result<RegistryClient, ToolError> {
    hub.codecs(&ctx.session().id, conn_id)?
        .registry()
        .cloned()
        .ok_or_else(|| {
            ToolError::new(
                ToolErrorKind::Invalid,
                TOOL,
                "Add a Schema Registry URL to this profile",
            )
        })
}

/// The topics a subject's name points to (Open question 11): TopicName and TopicRecordName by
/// name against the topic list; RecordName only through the profile's per-topic strategies.
pub fn topics_for_subject(
    subject: &str,
    topics: &[String],
    naming: &message_codecs::NamingConfig,
) -> Vec<KafkaSubjectTopic> {
    let strategy_of = |topic: &str| {
        naming
            .topics
            .iter()
            .find(|t| t.topic == topic)
            .map_or(naming.default, |t| t.strategy)
    };
    let mut out = Vec::new();
    for topic in topics {
        let strategy = strategy_of(topic);
        let found = match strategy {
            NamingStrategy::TopicNameStrategy => ["key", "value"]
                .into_iter()
                .find(|part| subject == format!("{topic}-{part}"))
                .map(|part| Some(part.to_owned())),
            // `<topic>-<record full name>`: a dotted name after the topic.
            NamingStrategy::TopicRecordNameStrategy => subject
                .strip_prefix(&format!("{topic}-"))
                .filter(|rest| !rest.is_empty() && rest != &"key" && rest != &"value")
                .map(|_| None),
            // The subject is the record's name: any topic using RecordName may carry it.
            NamingStrategy::RecordNameStrategy => {
                (!subject.ends_with("-key") && !subject.ends_with("-value")).then_some(None)
            }
        };
        if let Some(part) = found {
            out.push(KafkaSubjectTopic {
                topic: topic.clone(),
                part,
                strategy,
            });
        }
    }
    out
}

/// `kafka.registry.*`.
pub struct KafkaRegistryApi(pub Arc<Hub>);

#[rpc::router(namespace = "kafka.registry")]
impl KafkaRegistryApi {
    /// The registry's URL, global compatibility level and mode.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn info(&self, ctx: Ctx, input: KafkaRegistryInput) -> ToolResult<KafkaRegistryInfo> {
        let r = registry(&self.0, &ctx, &input.conn_id)?;
        let compatibility = r
            .compatibility_level(None)
            .await
            .map_err(|e| tool_error(TOOL, e))?;
        let mode = r.mode().await.map_err(|e| tool_error(TOOL, e))?;
        Ok(KafkaRegistryInfo {
            url: r.url(),
            compatibility,
            mode,
        })
    }

    /// Every subject with its latest version, type and own compatibility level.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn subjects(
        &self,
        ctx: Ctx,
        input: KafkaRegistryInput,
    ) -> ToolResult<Vec<KafkaSubjectSummary>> {
        let r = registry(&self.0, &ctx, &input.conn_id)?;
        let mut names = r.subjects().await.map_err(|e| tool_error(TOOL, e))?;
        names.sort();
        let out = stream::iter(names)
            .map(|subject| {
                let r = r.clone();
                async move {
                    let latest = r.subject_version(&subject, LATEST).await;
                    let compatibility = r.compatibility_level(Some(&subject)).await.ok().flatten();
                    match latest {
                        Ok(v) => KafkaSubjectSummary {
                            latest_version: Some(v.version),
                            schema_type: Some(v.schema.schema_type),
                            compatibility,
                            error: None,
                            subject,
                        },
                        Err(e) => KafkaSubjectSummary {
                            latest_version: None,
                            schema_type: None,
                            compatibility,
                            error: Some(e.message),
                            subject,
                        },
                    }
                }
            })
            .buffered(AT_ONCE)
            .collect::<Vec<_>>()
            .await;
        Ok(out)
    }

    /// A subject's versions, oldest first.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn versions(&self, ctx: Ctx, input: KafkaSubjectInput) -> ToolResult<Vec<u32>> {
        let r = registry(&self.0, &ctx, &input.conn_id)?;
        Ok(r.versions(&input.subject)
            .await
            .map_err(|e| tool_error(TOOL, e))?)
    }

    /// A schema by subject and version, or by id, with its references.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn schema(&self, ctx: Ctx, input: KafkaSchemaInput) -> ToolResult<KafkaRegistrySchema> {
        let r = registry(&self.0, &ctx, &input.conn_id)?;
        let out = match (&input.subject, input.id) {
            (Some(subject), _) => {
                let v = r
                    .subject_version(subject, input.version.unwrap_or(LATEST))
                    .await
                    .map_err(|e| tool_error(TOOL, e))?;
                KafkaRegistrySchema {
                    id: v.id,
                    subject: Some(v.subject),
                    version: Some(v.version),
                    schema_type: v.schema.schema_type,
                    schema: v.schema.schema.clone(),
                    references: v.schema.references.clone(),
                }
            }
            (None, Some(id)) => {
                let s = r.schema_by_id(id).await.map_err(|e| tool_error(TOOL, e))?;
                KafkaRegistrySchema {
                    id,
                    subject: None,
                    version: None,
                    schema_type: s.schema_type,
                    schema: s.schema.clone(),
                    references: s.references.clone(),
                }
            }
            (None, None) => {
                return Err(ToolError::invalid(
                    TOOL,
                    "subject",
                    "give a subject and version, or an id",
                )
                .into());
            }
        };
        Ok(out)
    }

    /// Whether a schema is compatible with a version of the subject (the latest by default), and
    /// why not. A subject with no version yet is compatible with anything.
    #[rpc::query(perm = "kafka.read", risk = Risk::Read)]
    async fn check(&self, ctx: Ctx, input: KafkaCheckInput) -> ToolResult<KafkaCheckOutput> {
        let r = registry(&self.0, &ctx, &input.conn_id)?;
        let answer = r
            .check_compatibility(
                &input.subject,
                input.against.unwrap_or(LATEST),
                input.schema_type,
                &input.schema,
                input.references.as_deref().unwrap_or_default(),
            )
            .await;
        match answer {
            Ok(c) => Ok(KafkaCheckOutput {
                compatible: c.is_compatible,
                messages: c.messages,
            }),
            Err(e) if e.kind == message_codecs::ErrorKind::NotFound => Ok(KafkaCheckOutput {
                compatible: true,
                messages: vec![format!("{} has no version yet", input.subject)],
            }),
            Err(e) => Err(tool_error(TOOL, e).into()),
        }
    }

    /// Registers a schema under the subject (or finds it); its id and version.
    #[rpc::mutation(perm = "kafka.write", risk = Risk::Write)]
    async fn register(
        &self,
        ctx: Ctx,
        input: KafkaRegisterInput,
    ) -> ToolResult<KafkaRegisterOutput> {
        let r = registry(&self.0, &ctx, &input.conn_id)?;
        let id = r
            .register_with(
                &input.subject,
                input.schema_type,
                &input.schema,
                input.references.as_deref().unwrap_or_default(),
                input.normalize.unwrap_or(false),
            )
            .await
            .map_err(|e| tool_error(TOOL, e))?;
        let version = r
            .id_versions(id)
            .await
            .map_err(|e| tool_error(TOOL, e))?
            .into_iter()
            .filter(|v| v.subject == input.subject)
            .map(|v| v.version)
            .max()
            .ok_or_else(|| {
                ToolError::new(
                    ToolErrorKind::Remote,
                    TOOL,
                    format!(
                        "schema {id} is registered but {} does not list it",
                        input.subject
                    ),
                )
            })?;
        Ok(KafkaRegisterOutput { id, version })
    }

    /// Sets the compatibility level of a subject, or the global one (`subject: null`).
    #[rpc::mutation(name = "setCompatibility", perm = "kafka.write", risk = Risk::Write)]
    async fn set_compatibility(
        &self,
        ctx: Ctx,
        input: KafkaSetCompatibilityInput,
    ) -> ToolResult<KafkaCompatibilityOutput> {
        if !LEVELS.contains(&input.level.as_str()) {
            return Err(ToolError::invalid(
                TOOL,
                "level",
                format!(
                    "{} is not a level; use one of {}",
                    input.level,
                    LEVELS.join(", ")
                ),
            )
            .into());
        }
        let r = registry(&self.0, &ctx, &input.conn_id)?;
        r.set_compatibility_level(input.subject.as_deref(), &input.level)
            .await
            .map_err(|e| tool_error(TOOL, e))?;
        Ok(KafkaCompatibilityOutput { level: input.level })
    }

    /// The topics the subject's name points to, by the profile's naming strategies.
    #[rpc::query(name = "topicsForSubject", perm = "kafka.read", risk = Risk::Read)]
    async fn topics_for_subject(
        &self,
        ctx: Ctx,
        input: KafkaSubjectInput,
    ) -> ToolResult<Vec<KafkaSubjectTopic>> {
        let codecs = self.0.codecs(&ctx.session().id, &input.conn_id)?;
        let h = super::handle(&self.0, &ctx, &input.conn_id)?;
        let cluster: &Cluster = &h.value;
        let topics: BTreeSet<String> = cluster
            .metadata(None)
            .await?
            .topics
            .into_iter()
            .filter(|t| !t.is_internal)
            .filter_map(|t| t.name.map(|n| n.0.to_string()))
            .collect();
        let topics: Vec<String> = topics.into_iter().collect();
        Ok(topics_for_subject(&input.subject, &topics, codecs.naming()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use message_codecs::{NamingConfig, TopicNaming};

    #[test]
    fn a_subject_points_to_the_topics_its_strategy_names() {
        let topics = [
            "orders".to_owned(),
            "orders-avro".to_owned(),
            "payments".to_owned(),
        ];
        let plain = NamingConfig::default();
        let found = |subject: &str, naming: &NamingConfig| {
            topics_for_subject(subject, &topics, naming)
                .into_iter()
                .map(|t| (t.topic, t.part))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            found("orders-avro-value", &plain),
            [("orders-avro".to_owned(), Some("value".to_owned()))]
        );
        assert_eq!(
            found("orders-key", &plain),
            [("orders".to_owned(), Some("key".to_owned()))]
        );
        assert!(found("lab.orders.Order", &plain).is_empty());
        let per_topic = NamingConfig {
            default: NamingStrategy::TopicNameStrategy,
            topics: vec![
                TopicNaming {
                    topic: "payments".into(),
                    strategy: NamingStrategy::RecordNameStrategy,
                },
                TopicNaming {
                    topic: "orders".into(),
                    strategy: NamingStrategy::TopicRecordNameStrategy,
                },
            ],
        };
        assert_eq!(
            found("lab.orders.Order", &per_topic),
            [("payments".to_owned(), None)]
        );
        assert_eq!(
            found("orders-lab.orders.Order", &per_topic),
            // TopicRecordName of orders; a RecordName topic may carry any record name too.
            [("orders".to_owned(), None), ("payments".to_owned(), None)]
        );
    }
}
