//! `api`: the API client (DOC-30). An API is a profile with a link to its OpenAPI document, of
//! which the server keeps a copy everyone who sees the API reads, and one or more environments
//! (where requests go). The profile's rules are in [`crate::profiles::api_tool`].
//!
//! - `api.connect { profileId }` opens an API; the connection holds only its id, so each call
//!   that needs the spec link or a secret resolves the profile afresh: an old connection never
//!   fetches an old link.
//! - `api.test { draft, basedOn? }`: the add form's Test. Discovery on the draft's link
//!   (§3.2) and a GET of each environment's base URL, without credentials.

pub mod arrange;
pub mod auth;
pub mod background;
pub mod build;
pub mod changes;
pub mod check;
pub mod client;
pub mod cookies;
pub mod detect;
pub mod digest;
pub mod discover;
pub mod document;
pub mod drift;
pub mod dynamic;
pub mod env_file;
pub mod graphql;
pub mod grpc;
pub mod history;
pub mod hosts;
pub mod http;
pub mod live;
pub mod login;
pub mod marks;
pub mod mine_certificate;
pub mod mine_schemes;
pub mod mine_secrets;
pub mod ntlm;
pub mod page;
pub mod prefs;
pub mod read;
pub mod replace;
pub mod requests;
pub mod rules;
pub mod runs;
pub mod samples;
pub mod schema;
pub mod schemes;
pub mod scripts;
pub mod search;
pub mod send;
pub mod sign_in;
pub mod signing;
mod swagger2;
pub mod sync;
pub mod tokens;
pub mod transfer;
pub mod uploads;
pub mod variables;
pub mod variables_api;
pub mod websocket;
pub mod wsdl;

use std::fmt;
use std::sync::{Arc, LazyLock, Mutex};
use std::time::Instant;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use url::Url;

use self::client::SpecClient;
use self::discover::{ApiDefinition, ApiFoundVia, ApiTried, Outcome};
use self::document::{ApiServer, Document};
use self::read::{ApiEndpointDetail, ApiIndexPage, ApiSchema};
use self::sync::{ApiSyncOutput, STALE_MS};
use crate::core::route::Via;
use crate::core::stored::ToolTestInput;
use crate::core::tls::TlsOptions;
use crate::core::{Empty, Handle, Hub, ToolError, ToolErrorKind, ToolResult};
use crate::store::Store;
use crate::store::api_specs::{Part, SpecRow};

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

/// How the API's schema is asked for by reflection (DOC-41 §1, question 4): the API's own
/// credential, never a person's.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaCredential {
    pub credential: ApiCredential,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub header_name: Option<String>,
    /// The password or the header's value. A secret.
    #[serde(default)]
    pub secret: Option<String>,
}

impl fmt::Debug for ApiSchemaCredential {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ApiSchemaCredential")
            .field("credential", &self.credential)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiEnvironmentTarget {
    pub id: String,
    pub name: String,
    pub base_url: String,
    /// Where gRPC calls and reflection go (DOC-41 §8).
    #[serde(default)]
    pub grpc_url: Option<String>,
    /// Where GraphQL goes, and its subscriptions (DOC-41 §1, question 3).
    #[serde(default)]
    pub graphql_url: Option<String>,
    #[serde(default)]
    pub subscription_url: Option<String>,
    /// A Write send needs `protectedConfirmed` (DOC-30 §3.17.2).
    #[serde(default)]
    pub protected: bool,
    /// Shared and not secret (DOC-30 §3.7).
    #[serde(default)]
    pub variables: variables::Values,
    /// The environment it builds on (DOC-40 §4.2).
    #[serde(default)]
    pub base: Option<String>,
    /// The API's credential per security scheme: secrets.
    #[serde(default)]
    pub schemes: std::collections::BTreeMap<String, String>,
    /// The login requests, by scheme (DOC-30 OQ 71).
    #[serde(default)]
    pub logins: std::collections::BTreeMap<String, login::ApiLoginRequest>,
}

impl fmt::Debug for ApiEnvironmentTarget {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ApiEnvironmentTarget")
            .field("id", &self.id)
            .field("name", &self.name)
            .field("base_url", &self.base_url)
            .field("grpc_url", &self.grpc_url)
            .field("graphql_url", &self.graphql_url)
            .field("subscription_url", &self.subscription_url)
            .field("protected", &self.protected)
            .field("schemes", &self.schemes.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

/// An API as `profiles::connect` builds it from the record.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectApiProfile {
    pub name: String,
    #[serde(default)]
    pub spec: Option<ApiSpecSource>,
    #[serde(default)]
    pub schema: Option<ApiSchemaCredential>,
    #[serde(default)]
    pub environments: Vec<ApiEnvironmentTarget>,
    /// The API's shared variables, for every environment (DOC-40 §4.1).
    #[serde(default)]
    pub variables: variables::Values,
    #[serde(default)]
    pub tls: Option<TlsOptions>,
    /// The hosts with TLS settings of their own (DOC-40 §6.1), the first match first.
    #[serde(default)]
    pub tls_hosts: Vec<hosts::ApiTlsHost>,
    /// "On this server's machine": loopback may be reached (DOC-30 OQ 2).
    #[serde(default)]
    pub on_server_host: bool,
    /// The API's after-response rules (DOC-30 §3.16), checked when the profile is saved.
    #[serde(default)]
    pub after: Vec<rules::ApiAfterRule>,
    /// The API's own scripts (DOC-39 §9.2), checked when the profile is saved.
    #[serde(default)]
    pub scripts: Option<scripts::ApiScripts>,
    /// The schemes the API's editors add beside the spec's (DOC-30 OQ 66).
    #[serde(default)]
    pub extra_schemes: Vec<schemes::ApiExtraScheme>,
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
pub struct ApiPeopleInput {
    /// The stored API: no connection is needed, so the edit form and the delete confirmation ask.
    pub profile_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiPeopleOutput {
    /// The people with their own requests, settings or credentials on the API.
    pub people: u32,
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
    /// Its security schemes: what the API's credentials are set for, per environment.
    pub schemes: Vec<ApiSchemeFound>,
}

/// A security scheme of the spec, as the add form lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemeFound {
    pub name: String,
    /// `http bearer`, `apiKey header X-API-Key`, `oauth2`: the spec's words, shown as they are.
    pub kind: String,
}

/// The security schemes of a document, by name.
fn schemes_of(doc: &Value) -> Vec<ApiSchemeFound> {
    let all = doc["components"]["securitySchemes"].as_object();
    all.into_iter()
        .flatten()
        .map(|(name, s)| {
            let words = [&s["type"], &s["scheme"], &s["in"], &s["name"]];
            let kind = words
                .iter()
                .filter_map(|w| w.as_str())
                .collect::<Vec<_>>()
                .join(" ");
            ApiSchemeFound {
                name: name.clone(),
                kind,
            }
        })
        .collect()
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

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSyncInput {
    pub conn_id: String,
    /// Sync now even within 30 s of the last attempt, and fetch the whole document again.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub force: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiIndexInput {
    pub conn_id: String,
    /// The current version when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub version: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub page: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiEndpointInput {
    pub conn_id: String,
    /// The endpoint key, `GET /users/{}`.
    pub key: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub version: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaInput {
    pub conn_id: String,
    /// An internal reference, `#/components/schemas/User`.
    #[serde(rename = "ref")]
    pub reference: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub version: Option<u64>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiChangesInput {
    pub conn_id: String,
    pub from: u64,
    pub to: u64,
}

/// One kept version.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiVersion {
    pub version: u64,
    pub fetched_at: u64,
    pub fetched_by: String,
    pub title: String,
    pub info_version: String,
    pub endpoints: u32,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiVersionsOutput {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub current: Option<u64>,
    /// What a sync fetches.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub resolved_url: Option<String>,
    /// Oldest first.
    pub versions: Vec<ApiVersion>,
    /// The last sync attempt.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_attempt: Option<ApiAttempt>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiAttempt {
    pub at: u64,
    pub by: String,
    pub outcome: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

/// An open API: its profile, resolved afresh by each call that needs it, and the responses its
/// sends hold for `api.response.read`.
pub struct ApiConn {
    pub profile_id: String,
    pub responses: send::Held,
    /// The cookies the API's answers set, for this connection only (DOC-30 OQ 24).
    pub cookies: cookies::Jar,
    /// The tokens the server asked for, for this connection only (DOC-30 OQ 35).
    pub tokens: tokens::Tokens,
    /// The references to a vault that a shared variable or a sample names and the person
    /// confirmed, each with the address its value goes to: the base URL, or the address for
    /// gRPC, GraphQL or its subscriptions (DOC-40 §5).
    accepted: std::sync::Mutex<std::collections::BTreeSet<(String, String)>>,
}

impl ApiConn {
    fn accepted(&self) -> std::sync::MutexGuard<'_, std::collections::BTreeSet<(String, String)>> {
        self.accepted
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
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

/// Starts a sync in the background of each copy that is older than [`STALE_MS`] (DOC-30 §3.4),
/// with the profile this connect resolved; recorded once it ends ([`crate::audit::Event::ApiSync`]).
/// How long an opening counts for the notification (DOC-30 §3.17.6).
pub const OPENED_WINDOW_MS: u64 = 14 * 24 * 60 * 60 * 1000;

/// Tells who opened the API lately and may still read it of a new version that breaks callers.
async fn announce(hub: &Arc<Hub>, store: Arc<Store>, profile_id: String, out: &ApiSyncOutput) {
    let profile = profile_id.clone();
    tell(hub, store, profile_id, out, |version, breaking| {
        crate::core::AppEvent::ApiSpecChanged {
            profile,
            version,
            breaking,
        }
    })
    .await;
}

/// The same of a schema (DOC-41 §5.1).
async fn announce_schema(
    hub: &Arc<Hub>,
    store: Arc<Store>,
    profile_id: String,
    schema: schema::ApiSchemaKind,
    out: &ApiSyncOutput,
) {
    let profile = profile_id.clone();
    tell(hub, store, profile_id, out, |version, breaking| {
        crate::core::AppEvent::ApiSchemaChanged {
            profile,
            schema: schema.key().to_owned(),
            version,
            breaking,
        }
    })
    .await;
}

async fn tell(
    hub: &Arc<Hub>,
    store: Arc<Store>,
    profile_id: String,
    out: &ApiSyncOutput,
    event: impl FnOnce(u64, u32) -> crate::core::AppEvent,
) {
    let (Some(version), Some(counts)) = (out.version, out.counts) else {
        return;
    };
    if out.outcome != sync::ApiSyncOutcome::New || counts.breaking == 0 {
        return;
    }
    let since = security_types::unix_now_ms().saturating_sub(OPENED_WINDOW_MS);
    let opened = {
        let id = profile_id.clone();
        tokio::task::spawn_blocking(move || store.api_opened_since(&id, since)).await
    };
    let Ok(Ok(opened)) = opened else {
        return;
    };
    let event = event(version, counts.breaking);
    let _ = hub
        .publish_to_readers(TOOL, profile_id, event, move |p| opened.contains(&p.id))
        .await;
}

/// Confirmed by a sync within [`STALE_MS`] (an unchanged one too), or tried within the spacing.
fn is_fresh(row: Option<&SpecRow>, now: u64) -> bool {
    row.and_then(|r| r.last_attempt.as_ref()).is_some_and(|a| {
        let age = now.saturating_sub(a.at);
        age < sync::SPACING_MS || (a.outcome != "failed" && age < STALE_MS)
    })
}

/// Who a sync by itself is recorded as, and where.
struct Recorded {
    principal: security_types::Principal,
    target: security_types::TargetRef,
    /// The call it belongs to; empty for the background check.
    parent: String,
}

impl Recorded {
    fn write(
        self,
        hub: &Hub,
        schema: Option<schema::ApiSchemaKind>,
        profile_id: &str,
        done: Result<&ApiSyncOutput, &ToolError>,
    ) {
        let (mut fields, error) = match done {
            Ok(out) => (sync_notes(out), None),
            Err(e) => (
                vec![("profile", profile_id.to_owned())],
                Some(e.message.clone()),
            ),
        };
        if let Some(kind) = schema {
            fields.push(("protocol", kind.key().to_owned()));
        }
        hub.audit_event(&crate::audit::Event::ApiSync {
            name: schema.map_or(SPEC_SYNC, |_| SCHEMA_SYNC),
            principal: self.principal,
            target: Some(self.target),
            parent: self.parent,
            fields,
            error,
        });
    }
}

const SPEC_SYNC: &str = "api.spec.sync";
const SCHEMA_SYNC: &str = "api.schema.sync";

/// The copies that a sync by itself brings in line when they are stale: the spec and the schemas
/// of each kind. For a blocking thread.
fn stale(
    store: &Store,
    id: &str,
    profile: &ConnectApiProfile,
    now: u64,
) -> (bool, Vec<schema::ApiSchemaKind>) {
    let spec = profile.spec.is_some()
        && matches!(store.api_spec(id), Ok(row) if !is_fresh(row.as_ref(), now));
    let old = |kind: &schema::ApiSchemaKind| {
        matches!(store.api_schema(id, kind.key()), Ok(row)
            if schema::syncs(*kind, profile, row.as_ref()) && !is_fresh(row.as_ref(), now))
    };
    let schemas = schema::ApiSchemaKind::ALL.into_iter().filter(old);
    (spec, schemas.collect())
}

async fn sync_if_stale(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    store: Arc<Store>,
    profile_id: String,
    profile: ConnectApiProfile,
    via: Via,
    target: security_types::TargetRef,
) {
    let profile = Arc::new(profile);
    let found = {
        let (store, id, profile) = (Arc::clone(&store), profile_id.clone(), Arc::clone(&profile));
        let now = security_types::unix_now_ms();
        tokio::task::spawn_blocking(move || stale(&store, &id, &profile, now)).await
    };
    let (spec, schemas) = found.unwrap_or_default();
    let recorded = || Recorded {
        principal: ctx.principal().clone(),
        target: target.clone(),
        parent: ambidex::CallScope::current()
            .map(|s| s.correlation_id().to_owned())
            .unwrap_or_default(),
    };
    if spec {
        let (hub, store, id) = (Arc::clone(hub), Arc::clone(&store), profile_id.clone());
        let (profile, via, recorded) = (Arc::clone(&profile), via.clone(), recorded());
        tokio::spawn(async move {
            let by = recorded.principal.id.clone();
            let done = sync::sync(Arc::clone(&store), &id, &profile, via, &by, false).await;
            recorded.write(&hub, None, &id, done.as_ref());
            if let Ok(out) = &done {
                announce(&hub, store, id, out).await;
            }
        });
    }
    for kind in schemas {
        let (hub, store, id) = (Arc::clone(hub), Arc::clone(&store), profile_id.clone());
        let (profile, via, recorded) = (Arc::clone(&profile), via.clone(), recorded());
        tokio::spawn(async move {
            sync_schema(kind, &hub, store, id, &profile, via, recorded).await;
        });
    }
}

/// A sync of a schema by itself, recorded and announced; whether it went well.
async fn sync_schema(
    kind: schema::ApiSchemaKind,
    hub: &Arc<Hub>,
    store: Arc<Store>,
    id: String,
    profile: &ConnectApiProfile,
    via: Via,
    recorded: Recorded,
) -> bool {
    let by = recorded.principal.id.clone();
    let asker = schema::Asker {
        by: &by,
        environment: None,
        force: false,
        editor: false,
    };
    let done = schema::sync(kind, Arc::clone(&store), &id, profile, via, asker).await;
    let done = done.map(|out| out.sync);
    recorded.write(hub, Some(kind), &id, done.as_ref());
    match &done {
        Ok(out) => {
            announce_schema(hub, store, id, kind, out).await;
            true
        }
        Err(_) => false,
    }
}

/// The audit detail of a sync: the version and how many endpoints changed (DOC-30 §3.9.4).
fn sync_notes(out: &ApiSyncOutput) -> Vec<(&'static str, String)> {
    let mut notes = vec![("outcome", format!("{:?}", out.outcome).to_lowercase())];
    if let Some(v) = out.version {
        notes.push(("version", v.to_string()));
    }
    if let Some(c) = out.counts {
        notes.push(("changed", c.total().to_string()));
    }
    notes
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
        SpecClient::new(&profile, via.clone())?;
        let conn = ApiConn {
            profile_id: input.profile_id.clone(),
            responses: send::Held::default(),
            cookies: cookies::Jar::default(),
            tokens: tokens::Tokens::default(),
            accepted: std::sync::Mutex::default(),
        };
        let handle = self
            .0
            .insert_for(&ctx.session().id, TOOL, Arc::new(conn), target.clone());
        if let Some(store) = self.0.store() {
            // Who opened it lately is told of a breaking version (§3.17.6); never fails the call.
            let (store, id, user) = (store, input.profile_id.clone(), ctx.principal().id.clone());
            let now = security_types::unix_now_ms();
            let _ =
                tokio::task::spawn_blocking(move || store.note_api_opened(&id, &user, now)).await;
        }
        if let Some(store) = self.0.store() {
            sync_if_stale(&self.0, &ctx, store, input.profile_id, profile, via, target).await;
        }
        Ok(ApiConnectOutput {
            conn_id: handle.conn_id,
        })
    }

    /// The add form's Test: what discovery finds behind the draft's link, and whether each
    /// environment answers. Nothing is kept.
    #[rpc::mutation(
        perm = "api.read",
        risk = Risk::Read,
        redact = ["draft.secrets", "draft.line.env.value", "draft.line.pac.password"],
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
                        schemes: schemes_of(&spec.document.value),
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

    /// How many people keep their own data on an API (DOC-30 OQ 51, 61): what the edit form says
    /// before a save that removes their credentials, and the delete confirmation. Editors only.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn people(&self, ctx: Ctx, input: ApiPeopleInput) -> ToolResult<ApiPeopleOutput> {
        // A profile the caller cannot see answers as one they may not edit: nothing is revealed.
        if !self
            .0
            .may_edit_profile(&ctx, TOOL, input.profile_id.clone())
            .await?
        {
            return Err(ToolError::new(
                ToolErrorKind::Forbidden,
                TOOL,
                "only an editor of the API sees how many people keep their own data on it",
            )
            .into());
        }
        let store = store_of(&self.0)?;
        let people =
            blocking(move || store.api_people(&input.profile_id).map_err(store_error)).await?;
        Ok(ApiPeopleOutput { people })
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

    #[test]
    fn schemes_are_listed_in_the_spec_s_words() {
        let doc = json!({ "components": { "securitySchemes": {
            "bearerAuth": { "type": "http", "scheme": "bearer", "bearerFormat": "JWT" },
            "key": { "type": "apiKey", "in": "header", "name": "X-API-Key" },
            "oidc": { "type": "openIdConnect", "openIdConnectUrl": "https://id.example" },
        } } });
        let kinds: Vec<(String, String)> = schemes_of(&doc)
            .into_iter()
            .map(|s| (s.name, s.kind))
            .collect();
        assert_eq!(
            kinds,
            [
                ("bearerAuth".into(), "http bearer".into()),
                ("key".into(), "apiKey header X-API-Key".into()),
                ("oidc".into(), "openIdConnect".into()),
            ]
        );
        assert!(schemes_of(&json!({})).is_empty());
    }
}

pub(crate) fn conn(hub: &Hub, ctx: &Ctx, conn_id: &str) -> Result<Handle<ApiConn>, ToolError> {
    hub.get::<ApiConn>(&ctx.session().id, TOOL, conn_id)
}

fn store_of(hub: &Hub) -> Result<Arc<Store>, ToolError> {
    hub.store().ok_or_else(|| {
        ToolError::new(
            ToolErrorKind::Remote,
            TOOL,
            "this server keeps no spec copies",
        )
    })
}

pub(crate) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string()))?
}

fn store_error(e: impl fmt::Display) -> ToolError {
    ToolError::new(ToolErrorKind::Remote, TOOL, format!("the spec store: {e}"))
}

/// The row of an API and the version asked (the current one when none is).
fn version_of(row: Option<SpecRow>, asked: Option<u64>) -> Result<(SpecRow, u64), ToolError> {
    version_in(row, asked, "spec")
}

/// [`version_of`] for the copies of `what`: `spec` or `schema`.
fn version_in(
    row: Option<SpecRow>,
    asked: Option<u64>,
    what: &str,
) -> Result<(SpecRow, u64), ToolError> {
    let none = || {
        let why = format!("this API has no {what} copy yet: sync it");
        ToolError::not_found(TOOL, what, why)
    };
    let row = row.ok_or_else(none)?;
    let version = asked.or(row.current).ok_or_else(none)?;
    if !row.versions.iter().any(|v| v.version == version) {
        return Err(ToolError::not_found(
            TOOL,
            "version",
            format!("version {version} is not kept"),
        ));
    }
    Ok((row, version))
}

/// Documents read lately, so that reading endpoint after endpoint does not decompress and parse
/// the whole document each time.
// shortcut: two documents of the whole server, when more people read specs at once make it per API.
/// A document read lately: the profile, the version and the parsed document.
type Read = (String, u64, Arc<Value>);
static DOCUMENTS: LazyLock<Mutex<Vec<Read>>> = LazyLock::new(Mutex::default);
const DOCUMENTS_KEPT: usize = 2;

fn document_of(store: &Store, profile: &str, version: u64) -> Result<Arc<Value>, ToolError> {
    {
        let cache = DOCUMENTS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((_, _, doc)) = cache.iter().find(|(p, v, _)| p == profile && *v == version) {
            return Ok(Arc::clone(doc));
        }
    }
    let bytes = store
        .api_spec_part(
            profile,
            version,
            Part::Document,
            document::MAX_DOCUMENT_BYTES,
        )
        .map_err(store_error)?
        .ok_or_else(|| {
            ToolError::not_found(TOOL, "version", format!("version {version} is not kept"))
        })?;
    let doc = Arc::new(serde_json::from_slice::<Value>(&bytes).map_err(store_error)?);
    let mut cache = DOCUMENTS.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|(p, v, _)| !(p == profile && *v == version));
    cache.insert(0, (profile.to_owned(), version, Arc::clone(&doc)));
    cache.truncate(DOCUMENTS_KEPT);
    Ok(doc)
}

/// `api.spec.*`: sync and read the spec copy.
pub struct ApiSpecApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.spec")]
impl ApiSpecApi {
    /// Brings the copy in line with the link (DOC-30 §3.4); the profile is resolved again, so an
    /// old connection never syncs an old link.
    #[rpc::mutation(
        perm = "api.read",
        risk = Risk::Read,
        audit = "always",
        timeout_default = "2m",
        timeout_max = "5m",
    )]
    async fn sync(&self, ctx: Ctx, input: ApiSyncInput) -> ToolResult<ApiSyncOutput> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let store = store_of(&self.0)?;
        let id = handle.value.profile_id.clone();
        let (profile, _, via) = self
            .0
            .connect_profile_via::<ConnectApiProfile>(&ctx, TOOL, id.clone())
            .await?;
        let force = input.force.unwrap_or(false);
        let out = sync::sync(
            Arc::clone(&store),
            &id,
            &profile,
            via,
            &ctx.principal().id,
            force,
        )
        .await?;
        self.0.audit_notes().add(&ctx, sync_notes(&out));
        announce(&self.0, store, id, &out).await;
        Ok(out)
    }

    /// The versions kept and the last attempt.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn versions(&self, ctx: Ctx, input: ApiConnIdInput) -> ToolResult<ApiVersionsOutput> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let store = store_of(&self.0)?;
        let id = handle.value.profile_id.clone();
        let row = blocking(move || store.api_spec(&id).map_err(store_error))
            .await?
            .unwrap_or_default();
        Ok(ApiVersionsOutput {
            current: row.current,
            resolved_url: row.resolved_url,
            versions: row
                .versions
                .into_iter()
                .map(|v| ApiVersion {
                    version: v.version,
                    fetched_at: v.fetched_at,
                    fetched_by: v.fetched_by,
                    title: v.title,
                    info_version: v.info_version,
                    endpoints: v.endpoints,
                })
                .collect(),
            last_attempt: row.last_attempt.map(|a| ApiAttempt {
                at: a.at,
                by: a.by,
                outcome: a.outcome,
                error: a.error,
            }),
        })
    }

    /// A page of the endpoint index.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn index(&self, ctx: Ctx, input: ApiIndexInput) -> ToolResult<ApiIndexPage> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let store = store_of(&self.0)?;
        let id = handle.value.profile_id.clone();
        Ok(blocking(move || {
            let (_, version) =
                version_of(store.api_spec(&id).map_err(store_error)?, input.version)?;
            let bytes = store
                .api_spec_part(&id, version, Part::Index, document::MAX_DOCUMENT_BYTES)
                .map_err(store_error)?
                .ok_or_else(|| {
                    ToolError::not_found(TOOL, "version", "this version's index is gone")
                })?;
            let index = serde_json::from_slice(&bytes).map_err(store_error)?;
            Ok(read::page_of(index, version, input.page.unwrap_or(0)))
        })
        .await?)
    }

    /// One endpoint with the schemas it references.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn endpoint(&self, ctx: Ctx, input: ApiEndpointInput) -> ToolResult<ApiEndpointDetail> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let store = store_of(&self.0)?;
        let id = handle.value.profile_id.clone();
        Ok(blocking(move || {
            let (_, version) =
                version_of(store.api_spec(&id).map_err(store_error)?, input.version)?;
            let doc = document_of(&store, &id, version)?;
            read::endpoint(&doc, version, &input.key).ok_or_else(|| {
                ToolError::not_found(
                    TOOL,
                    "endpoint",
                    format!("no endpoint {} in version {version}", input.key),
                )
            })
        })
        .await?)
    }

    /// One schema (any internal reference) with what it references.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn schema(&self, ctx: Ctx, input: ApiSchemaInput) -> ToolResult<ApiSchema> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let store = store_of(&self.0)?;
        let id = handle.value.profile_id.clone();
        Ok(blocking(move || {
            let (_, version) =
                version_of(store.api_spec(&id).map_err(store_error)?, input.version)?;
            let doc = document_of(&store, &id, version)?;
            read::schema(&doc, version, &input.reference).ok_or_else(|| {
                ToolError::not_found(
                    TOOL,
                    "schema",
                    format!("{} names nothing in version {version}", input.reference),
                )
            })
        })
        .await?)
    }

    /// What changed from one kept version to another.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn changes(&self, ctx: Ctx, input: ApiChangesInput) -> ToolResult<changes::ApiChanges> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let store = store_of(&self.0)?;
        let id = handle.value.profile_id.clone();
        Ok(blocking(move || {
            let row = store.api_spec(&id).map_err(store_error)?;
            let (row, from) = version_of(row, Some(input.from))?;
            let (_, to) = version_of(Some(row), Some(input.to))?;
            // Consecutive versions: what the sync kept.
            if to == from + 1
                && let Some(bytes) = store
                    .api_spec_part(&id, to, Part::Changes, document::MAX_DOCUMENT_BYTES)
                    .map_err(store_error)?
            {
                return serde_json::from_slice(&bytes).map_err(store_error);
            }
            let read = |v| {
                document::from_value((*document_of(&store, &id, v)?).clone())
                    .map_err(|e| store_error(format!("{e:?}")))
            };
            // shortcut: computed again for versions further apart; keep them if this shows up slow.
            Ok(changes::changes(&read(from)?, &read(to)?))
        })
        .await?)
    }
}
