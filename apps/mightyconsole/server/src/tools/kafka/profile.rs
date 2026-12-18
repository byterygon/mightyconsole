//! The Kafka connect profile (Mightyconsole spec §7.1) and the client options made from it.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;
use std::time::Duration;

use message_codecs::{Codecs, CodecsConfig, LocalSchema, NamingConfig, SchemaIssue, SchemaMapping};
use schemars::JsonSchema;
use serde::Deserialize;
use ts_rs::TS;

use super::TOOL;
use super::client::{Mechanism, Options, Sasl, Tls};
use crate::core::ToolError;
use crate::core::messaging::registry::RegistryProfile;
use crate::core::route::Via;
use crate::core::tls::{TlsOptions, client_config};

const DEFAULT_BOOTSTRAP: &str = "127.0.0.1:9092";
const DEFAULT_CLIENT_ID: &str = "mightyconsole";
const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 300_000;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, TS, JsonSchema)]
pub enum KafkaSecurity {
    #[default]
    #[serde(rename = "PLAINTEXT")]
    Plaintext,
    #[serde(rename = "SSL")]
    Ssl,
    #[serde(rename = "SASL_PLAINTEXT")]
    SaslPlaintext,
    #[serde(rename = "SASL_SSL")]
    SaslSsl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
pub enum KafkaSaslMechanism {
    #[serde(rename = "PLAIN")]
    Plain,
    #[serde(rename = "SCRAM-SHA-256")]
    ScramSha256,
    #[serde(rename = "SCRAM-SHA-512")]
    ScramSha512,
}

#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KafkaSasl {
    pub mechanism: KafkaSaslMechanism,
    pub username: String,
    /// Secret `saslPassword`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub password: Option<String>,
}

/// The profile as the server builds it from the stored record
/// ([`crate::profiles::connect`]). `sasl.password` and `tls.clientKeyPem` are secrets.
#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConnectKafkaProfile {
    pub name: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub bootstrap_servers: Option<Vec<String>>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub client_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub security: Option<KafkaSecurity>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sasl: Option<KafkaSasl>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub tls: Option<TlsOptions>,
    /// An advertised `host:port` to the address to dial instead.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub address_map: Option<BTreeMap<String, String>>,
    #[serde(default)]
    #[ts(optional = nullable, type = "number | null")]
    pub request_timeout_ms: Option<u64>,
    /// The profile's `extras.schemas`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub schemas: Option<Vec<LocalSchema>>,
    /// The profile's `extras.mappings` (topics).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub mappings: Option<Vec<SchemaMapping>>,
    /// The profile's Schema Registry (`fields.schemaRegistry` and its secrets).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub schema_registry: Option<RegistryProfile>,
    /// Which registry subject a topic's key or value uses (`fields.namingStrategy`, spec §5.3).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub naming_strategy: Option<NamingConfig>,
}

/// The connection's message codecs: the profile's schemas, mappings, naming and registry. The
/// Confluent wire format is looked for on every topic. A registry the profile cannot use fails
/// the connect (`Invalid` naming its field); it goes `via` the path of the brokers.
pub fn codecs(
    profile: &ConnectKafkaProfile,
    via: &Via,
) -> Result<(Codecs, Vec<SchemaIssue>), ToolError> {
    let registry = match &profile.schema_registry {
        Some(r) => Some(r.client(via)?),
        None => None,
    };
    let codecs = Codecs::new(CodecsConfig {
        registry,
        wire_format_on: None,
        local_schemas: profile.schemas.clone().unwrap_or_default(),
        mappings: profile.mappings.clone().unwrap_or_default(),
        naming: profile.naming_strategy.clone().unwrap_or_default(),
        ..CodecsConfig::default()
    });
    let issues = codecs.issues().to_vec();
    Ok((codecs, issues))
}

impl fmt::Debug for ConnectKafkaProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ConnectKafkaProfile")
            .field("name", &self.name)
            .field("bootstrap_servers", &self.bootstrap_servers)
            .field("security", &self.security)
            .field("tls", &self.tls)
            .field("schema_registry", &self.schema_registry)
            .finish_non_exhaustive()
    }
}

/// The client options of `profile`; `Invalid` names the profile field.
pub fn options(profile: &ConnectKafkaProfile, via: Via) -> Result<Options, ToolError> {
    let trimmed = |s: &String| Some(s.trim().to_owned()).filter(|s| !s.is_empty());
    let mut bootstrap: Vec<String> = profile
        .bootstrap_servers
        .iter()
        .flatten()
        .filter_map(trimmed)
        .collect();
    if bootstrap.is_empty() {
        bootstrap.push(DEFAULT_BOOTSTRAP.to_owned());
    }
    let (tls_on, sasl_on) = match profile.security.unwrap_or_default() {
        KafkaSecurity::Plaintext => (false, false),
        KafkaSecurity::Ssl => (true, false),
        KafkaSecurity::SaslPlaintext => (false, true),
        KafkaSecurity::SaslSsl => (true, true),
    };
    let tls = if tls_on {
        let options = profile.tls.clone().unwrap_or_default();
        let config =
            client_config(&options).map_err(|e| ToolError::invalid(TOOL, e.field, e.message))?;
        Some(Tls {
            config: Arc::new(config),
            server_name: options.server_name.as_ref().and_then(trimmed),
        })
    } else {
        None
    };
    let sasl = if sasl_on {
        let sasl = profile
            .sasl
            .as_ref()
            .ok_or_else(|| ToolError::invalid(TOOL, "sasl.mechanism", "choose a SASL mechanism"))?;
        if sasl.username.is_empty() {
            return Err(ToolError::invalid(
                TOOL,
                "sasl.username",
                "a user name is required",
            ));
        }
        let password = sasl
            .password
            .clone()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| ToolError::invalid(TOOL, "saslPassword", "the password is required"))?;
        Some(Sasl {
            mechanism: match sasl.mechanism {
                KafkaSaslMechanism::Plain => Mechanism::Plain,
                KafkaSaslMechanism::ScramSha256 => Mechanism::ScramSha256,
                KafkaSaslMechanism::ScramSha512 => Mechanism::ScramSha512,
            },
            username: sasl.username.clone(),
            password,
        })
    } else {
        None
    };
    Ok(Options {
        bootstrap,
        client_id: profile
            .client_id
            .as_ref()
            .and_then(trimmed)
            .unwrap_or_else(|| DEFAULT_CLIENT_ID.to_owned()),
        tls,
        sasl,
        address_map: profile.address_map.clone().unwrap_or_default(),
        via,
        timeout: Duration::from_millis(
            profile
                .request_timeout_ms
                .filter(|ms| (1..=MAX_TIMEOUT_MS).contains(ms))
                .unwrap_or(DEFAULT_TIMEOUT_MS),
        ),
    })
}
