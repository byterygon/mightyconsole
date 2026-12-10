//! `api`: the API client (DOC-30). An API is a profile with a link to its OpenAPI document, of
//! which the server keeps a copy everyone who sees the API reads, and one or more environments
//! (where requests go). The profile's rules are in [`crate::profiles::api_tool`].
//!
//! - `api.connect { profileId }` opens an API; the connection holds only its id, so each call
//!   that needs the spec link or a secret resolves the profile afresh: an old connection never
//!   fetches an old link.
//! - `api.test { draft, basedOn? }`: the add form's Test. Discovery on the draft's link
//!   (§3.2) and a GET of each environment's base URL, without credentials.

pub mod changes;
pub mod client;
pub mod discover;
pub mod document;
pub mod page;
mod swagger2;

use std::fmt;
use std::sync::Arc;
use std::time::Instant;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use url::Url;

use self::client::SpecClient;
use self::discover::{ApiDefinition, ApiFoundVia, ApiTried, Outcome};
use self::document::{ApiServer, Document};
use crate::core::stored::ToolTestInput;
use crate::core::tls::TlsOptions;
use crate::core::{Empty, Hub, ToolError, ToolResult};

/// The tool's id and namespace.
pub const TOOL: &str = "api";

/// How the spec link is fetched.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ApiCredential {
    #[default]
    None,
    Basic,
    Header,
}

/// Where the spec comes from, with the link's credential when it has one.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiSpecSource {
    pub link: String,
    #[serde(default)]
    pub credential: ApiCredential,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub header_name: Option<String>,
    #[serde(default)]
    pub definition: Option<String>,
    /// The password or the header's value. A secret.
    #[serde(default)]
    pub secret: Option<String>,
}

impl fmt::Debug for ApiSpecSource {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ApiSpecSource")
            .field("link", &self.link)
            .field("credential", &self.credential)
            .field("definition", &self.definition)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiEnvironmentTarget {
    pub id: String,
    pub name: String,
    pub base_url: String,
}

/// An API as `profiles::connect` builds it from the record.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectApiProfile {
    pub name: String,
    #[serde(default)]
    pub spec: Option<ApiSpecSource>,
    #[serde(default)]
    pub environments: Vec<ApiEnvironmentTarget>,
    #[serde(default)]
    pub tls: Option<TlsOptions>,
    /// "On this server's machine": loopback may be reached (DOC-30 OQ 2).
    #[serde(default)]
    pub on_server_host: bool,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiConnectInput {
    /// The stored API to open: the server opens its secrets; the browser never sends one.
    pub profile_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiConnectOutput {
    pub conn_id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiConnIdInput {
    pub conn_id: String,
}

/// The spec the add form's Test found.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiFound {
    /// What a sync fetches.
    pub url: String,
    pub via: ApiFoundVia,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub definition: Option<String>,
    pub title: String,
    pub version: String,
    /// The version the document was written in (`3.1.0`, `2.0`).
    pub openapi: String,
    pub endpoints: u32,
    pub tags: u32,
    /// The servers it lists, resolved against its URL with their variables at their defaults:
    /// what the form proposes as environments.
    pub servers: Vec<ApiServer>,
}

/// Whether an environment's base URL answers.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiEnvironmentCheck {
    pub id: String,
    /// The HTTP status it answered (any status is an answer).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<u16>,
    /// Why there was no answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTestOutput {
    /// None for a plain HTTP API, or when nothing was found.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub spec: Option<ApiFound>,
    /// The page lists several and none is picked: the person picks one (`spec.definition`).
    pub definitions: Vec<ApiDefinition>,
    /// What was tried and did not give the spec, in order.
    pub tried: Vec<ApiTried>,
    pub fetches: u32,
    pub elapsed_ms: u64,
    pub environments: Vec<ApiEnvironmentCheck>,
}

/// An open API: its profile, resolved afresh by each call that needs it.
pub struct ApiConn {
    pub profile_id: String,
}

/// The servers of `doc`, resolved against `base` with their variables at their defaults.
pub fn resolved_servers(doc: &Document, base: &Url) -> Vec<ApiServer> {
    let listed = doc.value["servers"].as_array().into_iter().flatten();
    doc.index
        .servers
        .iter()
        .zip(listed)
        .map(|(server, raw)| {
            let mut url = server.url.clone();
            for (name, var) in raw["variables"].as_object().into_iter().flatten() {
                if let Some(default) = var["default"].as_str() {
                    url = url.replace(&format!("{{{name}}}"), default);
                }
            }
            let url = base.join(&url).map_or(url, String::from);
            ApiServer {
                url,
                description: server.description.clone(),
            }
        })
        .collect()
}

/// `api.connect`, `api.test` and `api.disconnect`.
pub struct ApiApi(pub Arc<Hub>);

#[rpc::router(namespace = "api")]
impl ApiApi {
    /// Opens an API the caller may read.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn connect(&self, ctx: Ctx, input: ApiConnectInput) -> ToolResult<ApiConnectOutput> {
        let (profile, target, via) = self
            .0
            .connect_profile_via::<ConnectApiProfile>(&ctx, TOOL, input.profile_id.clone())
            .await?;
        // Its TLS options and credential are usable: said now rather than at the first sync.
        SpecClient::new(&profile, via)?;
        let conn = ApiConn {
            profile_id: input.profile_id,
        };
        let handle = self
            .0
            .insert_for(&ctx.session().id, TOOL, Arc::new(conn), target);
        Ok(ApiConnectOutput {
            conn_id: handle.conn_id,
        })
    }

    /// The add form's Test: what discovery finds behind the draft's link, and whether each
    /// environment answers. Nothing is kept.
    #[rpc::mutation(
        perm = "api.read",
        risk = Risk::Read,
        redact = ["draft.secrets", "draft.line.env.value"],
        audit = "always",
        timeout_default = "2m",
        timeout_max = "5m",
    )]
    async fn test(&self, ctx: Ctx, input: ToolTestInput) -> ToolResult<ApiTestOutput> {
        let started = Instant::now();
        let (profile, _, via) = self
            .0
            .test_profile_via::<ConnectApiProfile>(&ctx, TOOL, input)
            .await?;
        let client = SpecClient::new(&profile, via)?;
        let mut out = ApiTestOutput {
            spec: None,
            definitions: Vec::new(),
            tried: Vec::new(),
            fetches: 0,
            elapsed_ms: 0,
            environments: Vec::new(),
        };
        if let Some(source) = &profile.spec {
            let link = Url::parse(source.link.trim())
                .map_err(|_| ToolError::invalid(TOOL, "spec.link", "not an address"))?;
            let found = discover::discover(&client, &link, source.definition.as_deref()).await;
            out.tried = found.tried;
            out.fetches = found.fetches as u32;
            match found.outcome {
                Outcome::Spec(spec) => {
                    let index = &spec.document.index;
                    out.spec = Some(ApiFound {
                        url: spec.url.to_string(),
                        via: spec.via,
                        definition: spec.definition.clone(),
                        title: index.title.clone(),
                        version: index.version.clone(),
                        openapi: index.openapi.clone(),
                        endpoints: index.endpoints.len() as u32,
                        tags: index.tags.len() as u32,
                        servers: resolved_servers(&spec.document, &spec.url),
                    });
                }
                Outcome::Definitions(list) => out.definitions = list,
                Outcome::Nothing => {}
            }
        }
        for env in &profile.environments {
            let (status, error) = match Url::parse(env.base_url.trim()) {
                Ok(base) => match client.probe(&base).await {
                    Ok(status) => (Some(status), None),
                    Err(e) => (None, Some(e)),
                },
                Err(_) => (None, Some("not an address".to_owned())),
            };
            out.environments.push(ApiEnvironmentCheck {
                id: env.id.clone(),
                status,
                error,
            });
        }
        out.elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX);
        Ok(out)
    }

    /// Releases the connection; idempotent.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read)]
    async fn disconnect(&self, ctx: Ctx, input: ApiConnIdInput) -> ToolResult<Empty> {
        self.0.remove(&ctx.session().id, TOOL, &input.conn_id);
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn servers_resolve_against_the_spec_url_with_their_defaults() {
        let doc = document::read(
            json!({
                "openapi": "3.0.3",
                "info": { "title": "t", "version": "1" },
                "servers": [
                    { "url": "/v1" },
                    { "url": "https://{region}.example/{base}", "description": "cloud",
                      "variables": { "region": { "default": "eu" }, "base": { "default": "api" } } },
                ],
                "paths": {},
            })
            .to_string()
            .as_bytes(),
        )
        .unwrap();
        let base = Url::parse("https://h.example/docs/openapi.json").unwrap();
        let urls: Vec<String> = resolved_servers(&doc, &base)
            .into_iter()
            .map(|s| s.url)
            .collect();
        assert_eq!(urls, ["https://h.example/v1", "https://eu.example/api"]);
    }
}
