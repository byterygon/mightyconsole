//! `api.schema.*`: the schemas an API has beside its OpenAPI spec (DOC-41 §5.1, §8.1): gRPC's,
//! from server reflection or uploaded files, kept as its descriptor set, and GraphQL's, from
//! introspection or an uploaded file, kept as SDL. A schema follows the model
//! of the spec copy ([`super::sync`]): shared by everyone who sees the API, the last 20 versions
//! kept, synced on opening, on demand and by the background check, a failure keeps the copy.
//!
//! - It is asked for with the API's own schema credential, never a person's (§1, question 4).
//! - The copy comes from one environment. Taking it from another one, or replacing an uploaded one
//!   by reflection, changes what everyone reads, so only an editor does that; an uploaded one
//!   changes in no other way.

use std::collections::BTreeMap;
use std::sync::{Arc, LazyLock, Mutex};

use ambidex::{Ctx, rpc};
use prost_reflect::{Cardinality, DescriptorPool, FieldDescriptor, Kind, MethodDescriptor};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tokio::sync::Semaphore;
use ts_rs::TS;
use url::Url;

use self::changes::{ApiSchemaChanges, is_own, method_name, types_below};
use self::proto::{MAX_BYTES, MAX_FILES, Refused, Schema};
use super::graphql;
use super::grpc::reflect;
use super::requests::{decode, mine_error};
use super::sync::{ApiChangeCounts, ApiSyncOutcome, ApiSyncOutput, SPACING_MS, hex, lock_of};
use super::uploads::Uploads;
use super::{
    ApiAttempt, ApiEnvironmentTarget, ConnectApiProfile, TOOL, announce_schema, blocking, conn,
    store_error, store_of, version_in,
};
use crate::core::route::Via;
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};
use crate::store::Store;
use crate::store::api_specs::{Attempt, Part, SpecRow, VersionMeta, compress};

pub mod changes;
pub mod fit;
pub mod proto;

/// How a version came, as its row says it.
const REFLECTION: &str = "reflection";
const INTROSPECTION: &str = "introspection";
const UPLOAD: &str = "upload";
/// Two schemas are read at once in the whole server: a hostile one near its limits can take some
/// 750 MB, so 1.5 GB for both.
static READING: Semaphore = Semaphore::const_new(2);
/// Methods and types of one answer at most, and about how many bytes of names.
const MAX_METHODS: usize = 20_000;
const MAX_TYPES: usize = 500;
const MAX_ANSWER: usize = 4 * 1024 * 1024;
/// Text of the saved queries checked against a schema at once at most.
const MAX_DOCUMENTS: usize = 16 * 1024 * 1024;
const MAX_IMPORT_PATHS: usize = 20;
const MAX_PATH: usize = 1024;

/// A kind of schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSchemaKind {
    Grpc,
    Graphql,
}

impl ApiSchemaKind {
    pub fn key(self) -> &'static str {
        match self {
            ApiSchemaKind::Grpc => "grpc",
            ApiSchemaKind::Graphql => "graphql",
        }
    }

    /// Every kind, in the order a sync by itself takes them.
    pub const ALL: [ApiSchemaKind; 2] = [ApiSchemaKind::Grpc, ApiSchemaKind::Graphql];

    /// As a message says it.
    fn word(self) -> &'static str {
        match self {
            ApiSchemaKind::Grpc => "gRPC",
            ApiSchemaKind::Graphql => "GraphQL",
        }
    }
}

/// How a schema came.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSchemaSource {
    Reflection,
    Introspection,
    Upload,
}

impl ApiSchemaSource {
    fn of(kept: &str) -> ApiSchemaSource {
        match kept {
            UPLOAD => ApiSchemaSource::Upload,
            INTROSPECTION => ApiSchemaSource::Introspection,
            _ => ApiSchemaSource::Reflection,
        }
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaSyncInput {
    pub conn_id: String,
    pub kind: ApiSchemaKind,
    /// The environment whose API is asked. Left out: the one the copy came from, else the first
    /// that has an address for this kind. Another one than the copy's, or any after an upload, is
    /// for the API's editors.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub environment: Option<String>,
    /// Ask even within 30 s of the last attempt.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub force: Option<bool>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaSyncOutput {
    #[serde(flatten)]
    pub sync: ApiSyncOutput,
    /// Services the API lists without saying what they are: they are not in the schema.
    pub undescribed: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaFileInput {
    /// From `api.uploads.finish`.
    pub upload_id: String,
    /// Its path with its folders, as other files import it: `shop/v1/shop.proto`.
    pub path: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaUploadInput {
    pub conn_id: String,
    pub kind: ApiSchemaKind,
    /// `.proto` files, or one descriptor set under any other name. Of GraphQL one file: SDL, or the
    /// JSON of an introspection.
    pub files: Vec<ApiSchemaFileInput>,
    /// The folders an import is looked for in, in order, after the importing file's own. Left out
    /// or empty: `.`, the top.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub import_paths: Option<Vec<String>>,
}

/// A file that is not read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaRefused {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub file: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<u32>,
    pub message: String,
}

/// A file that another one imports and that was not given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaMissing {
    pub name: String,
    pub needed_by: String,
}

/// What an upload did. Nothing is kept unless `sync` is there.
#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaUploadOutput {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub refused: Option<ApiSchemaRefused>,
    pub missing: Vec<ApiSchemaMissing>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sync: Option<ApiSyncOutput>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaKindInput {
    pub conn_id: String,
    pub kind: ApiSchemaKind,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaGetInput {
    pub conn_id: String,
    pub kind: ApiSchemaKind,
    /// The current version when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub version: Option<u64>,
    /// `package.Service/Method`: that method alone, with the types of its messages. Left out:
    /// every service, without types.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub method: Option<String>,
    /// Of GraphQL, whose schema comes in parts: where the next one starts, as `next` said. Ask for
    /// it with the `version` the first part came with, or a sync between them mixes two schemas.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub offset: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaChangesInput {
    pub conn_id: String,
    pub kind: ApiSchemaKind,
    pub from: u64,
    pub to: u64,
}

/// One kept version.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaVersion {
    pub version: u64,
    pub fetched_at: u64,
    pub fetched_by: String,
    pub source: ApiSchemaSource,
    pub methods: u32,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaVersionsOutput {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub current: Option<u64>,
    /// The environment the copy came from; none for an uploaded one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub environment: Option<String>,
    /// Oldest first.
    pub versions: Vec<ApiSchemaVersion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_attempt: Option<ApiAttempt>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaMethod {
    pub name: String,
    /// The full names of its messages.
    pub input: String,
    pub output: String,
    /// The caller sends several messages.
    pub client_streaming: bool,
    /// The API answers with several.
    pub server_streaming: bool,
    pub deprecated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaService {
    pub name: String,
    pub methods: Vec<ApiSchemaMethod>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaField {
    /// As JSON writes it.
    pub name: String,
    /// As the file writes it, which JSON may too.
    pub proto_name: String,
    pub number: u32,
    /// `string`, `int64`, `message`, `enum`; of a map, the type of its values.
    #[serde(rename = "type")]
    pub scalar: String,
    /// The full name of the message or the enumeration.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub type_name: Option<String>,
    pub repeated: bool,
    /// The type of a map's keys.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub map_key: Option<String>,
    pub required: bool,
    /// The group of fields of which only one may be set.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub oneof: Option<String>,
    pub deprecated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaValue {
    pub name: String,
    pub number: i32,
}

/// A message with its fields, or an enumeration with its values.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaType {
    pub name: String,
    pub fields: Vec<ApiSchemaField>,
    pub values: Vec<ApiSchemaValue>,
}

#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaView {
    pub version: u64,
    pub services: Vec<ApiSchemaService>,
    /// The types a method's messages are made of, without Google's well-known ones.
    pub types: Vec<ApiSchemaType>,
    /// Not everything fits in this answer.
    pub more: bool,
    /// Of GraphQL: the schema as SDL, or the part of it from `offset`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sdl: Option<String>,
    /// Where the next part starts; none after the last.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub next: Option<u32>,
}

/// A saved request that no longer fits the schema.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaMisfit {
    /// The request's id.
    pub request: String,
    /// Where, in the order of its document.
    pub places: Vec<ApiSchemaMisfitPlace>,
    /// Why its document could not be checked; it has no places then.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unread: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaMisfitPlace {
    pub line: u32,
    pub column: u32,
    /// What it names: `Order.total`, `Order.items(first)`, `State.NEW`, `$id`.
    pub name: String,
    pub why: graphql::fits::Why,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemaMisfitsOutput {
    pub version: u64,
    pub requests: Vec<ApiSchemaMisfit>,
    /// Not every request was looked at.
    pub more: bool,
}

/// The descriptor pools read lately, as the documents of [`super::document_of`].
type Read = (String, u64, DescriptorPool);
static POOLS: LazyLock<Mutex<Vec<Read>>> = LazyLock::new(Mutex::default);
const POOLS_KEPT: usize = 2;

/// The pool of a kept version. For a blocking thread.
pub(super) fn pool_of(
    store: &Store,
    profile: &str,
    version: u64,
) -> Result<DescriptorPool, ToolError> {
    let gone = || {
        let why = format!("version {version} of the schema is not kept");
        ToolError::not_found(TOOL, "version", why)
    };
    let kept = |cache: &Vec<Read>| {
        let mut all = cache.iter();
        let found = all.find(|(p, v, _)| p == profile && *v == version);
        found.map(|(_, _, pool)| pool.clone())
    };
    let cached = || kept(&POOLS.lock().unwrap_or_else(|e| e.into_inner()));
    if let Some(pool) = cached() {
        return Ok(pool);
    }
    // One at a time: a large one takes hundreds of megabytes while it is read.
    static READ: Mutex<()> = Mutex::new(());
    let _one = READ.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(pool) = cached() {
        return Ok(pool);
    }
    let kind = ApiSchemaKind::Grpc.key();
    let bytes = store
        .api_schema_part(profile, kind, version, Part::Document, MAX_BYTES)
        .map_err(store_error)?
        .ok_or_else(gone)?;
    let pool = proto::kept(&bytes).map_err(|why| {
        let why = proto::shown(&why);
        store_error(format!(
            "version {version} of the schema cannot be read: {why}"
        ))
    })?;
    keep_pool(profile, version, &pool);
    Ok(pool)
}

/// The current version of an API's gRPC schema with its number. For a blocking thread.
pub(super) fn current(
    store: &Store,
    profile: &str,
) -> Result<Option<(DescriptorPool, u64)>, ToolError> {
    let row = store.api_schema(profile, ApiSchemaKind::Grpc.key());
    let Some(version) = row.map_err(store_error)?.and_then(|r| r.current) else {
        return Ok(None);
    };
    Ok(Some((pool_of(store, profile, version)?, version)))
}

/// The method `path` (`package.Service/Method`) of `pool`.
pub(super) fn method_of(pool: &DescriptorPool, path: &str) -> Option<MethodDescriptor> {
    let (service, method) = path.split_once('/')?;
    let service = pool.get_service_by_name(service)?;
    service.methods().find(|m| m.name() == method)
}

fn keep_pool(profile: &str, version: u64, pool: &DescriptorPool) {
    let mut cache = POOLS.lock().unwrap_or_else(|e| e.into_inner());
    cache.retain(|(p, v, _)| !(p == profile && *v == version));
    cache.insert(0, (profile.to_owned(), version, pool.clone()));
    cache.truncate(POOLS_KEPT);
}

/// Does `work` on a blocking thread, at most two at once; a cancelled call leaves its turn taken
/// until its work has ended.
pub(super) async fn in_turn<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    let turn = READING
        .acquire()
        .await
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string()))?;
    blocking(move || {
        let _turn = turn;
        work()
    })
    .await
}

/// The kept text of a GraphQL schema. For a blocking thread.
fn sdl_of(store: &Store, profile: &str, version: u64) -> Result<String, ToolError> {
    let kind = ApiSchemaKind::Graphql.key();
    let bytes = store
        .api_schema_part(
            profile,
            kind,
            version,
            Part::Document,
            graphql::schema::MAX_BYTES,
        )
        .map_err(store_error)?
        .ok_or_else(|| {
            let why = format!("version {version} of the schema is not kept");
            ToolError::not_found(TOOL, "version", why)
        })?;
    String::from_utf8(bytes).map_err(store_error)
}

// shortcut: a kept schema is read again for each check and each comparison, keep the last ones as
// POOLS does when that shows.
fn graphql_of(
    store: &Store,
    profile: &str,
    version: u64,
) -> Result<graphql::schema::Schema, ToolError> {
    let text = sdl_of(store, profile, version)?;
    graphql::schema::from_sdl(&text).map_err(|e| {
        let why = e.message;
        store_error(format!(
            "version {version} of the schema cannot be read: {why}"
        ))
    })
}

/// A schema of either kind, just read.
enum Known {
    Grpc(Schema),
    Graphql { sdl: String, operations: u32 },
}

impl Known {
    fn graphql(schema: &graphql::schema::Schema) -> Known {
        Known::Graphql {
            sdl: schema.sdl(),
            operations: schema.operations(),
        }
    }

    fn kind(&self) -> ApiSchemaKind {
        match self {
            Known::Grpc(_) => ApiSchemaKind::Grpc,
            Known::Graphql { .. } => ApiSchemaKind::Graphql,
        }
    }

    /// What is kept: the same schema gives the same bytes.
    fn bytes(&self) -> &[u8] {
        match self {
            Known::Grpc(schema) => &schema.bytes,
            Known::Graphql { sdl, .. } => sdl.as_bytes(),
        }
    }

    /// The methods or operations a caller can start.
    fn methods(&self) -> u32 {
        match self {
            Known::Grpc(schema) => {
                let services = schema.pool.services().filter(|s| !is_own(s.full_name()));
                services.map(|s| s.methods().len() as u32).sum()
            }
            Known::Graphql { operations, .. } => *operations,
        }
    }

    /// What changed since `version`.
    fn since(
        &self,
        store: &Store,
        profile: &str,
        version: u64,
    ) -> Result<ApiSchemaChanges, ToolError> {
        Ok(match self {
            Known::Grpc(schema) => {
                let before = pool_of(store, profile, version)?;
                changes::changes(&before, &schema.pool)
            }
            Known::Graphql { sdl, .. } => {
                let before = graphql_of(store, profile, version)?;
                let now = graphql::schema::from_sdl(sdl).map_err(|e| store_error(e.message))?;
                graphql::changes::changes(&before, &now)
            }
        })
    }
}

/// The address of `kind` of an environment.
fn address_of(kind: ApiSchemaKind, env: &ApiEnvironmentTarget) -> Result<Url, ToolError> {
    if kind == ApiSchemaKind::Grpc {
        return grpc_url(env);
    }
    let bad = |why: &str| ToolError::invalid(TOOL, "environment", format!("{}: {why}", env.name));
    // Never the base URL in its place: the schema credential goes only where the editors said.
    let text = env.graphql_url.as_deref().unwrap_or_default().trim();
    if text.is_empty() {
        return Err(bad("this environment has no GraphQL address"));
    }
    Url::parse(text).map_err(|_| bad("its GraphQL address is not an address"))
}

/// The gRPC address of an environment.
pub(super) fn grpc_url(env: &ApiEnvironmentTarget) -> Result<Url, ToolError> {
    let bad = |why: &str| ToolError::invalid(TOOL, "environment", format!("{}: {why}", env.name));
    let text = env.grpc_url.as_deref().unwrap_or_default().trim();
    if text.is_empty() {
        return Err(bad("this environment has no gRPC address"));
    }
    Url::parse(text).map_err(|_| bad("its gRPC address is not an address"))
}

/// The environment to ask: `asked`, else the copy's own, else the first with an address. The flag
/// says that the copy came from somewhere else.
fn environment_for<'a>(
    kind: ApiSchemaKind,
    profile: &'a ConnectApiProfile,
    row: &SpecRow,
    asked: Option<&str>,
) -> Result<(&'a ApiEnvironmentTarget, bool), ToolError> {
    let uploaded = row.definition.as_deref() == Some(UPLOAD);
    let own = row.link.as_deref();
    if asked.is_none() && uploaded {
        let why = "this schema was uploaded: it changes by another upload, or when an editor \
                   takes it from an environment";
        return Err(ToolError::invalid(TOOL, "environment", why));
    }
    let with_address = |e: &&ApiEnvironmentTarget| address_of(kind, e).is_ok();
    let named = |id: &str| profile.environments.iter().find(|e| e.id == id);
    let env = match asked {
        Some(id) => named(id).ok_or_else(|| {
            ToolError::invalid(TOOL, "environment", "this API has no such environment")
        })?,
        None => own
            .and_then(named)
            .filter(with_address)
            .or_else(|| profile.environments.iter().find(with_address))
            .ok_or_else(|| {
                let word = kind.word();
                let why =
                    format!("no environment of this API has a {word} address: its editors set it");
                ToolError::invalid(TOOL, "environment", why)
            })?,
    };
    address_of(kind, env)?;
    let other = row.current.is_some() && (uploaded || own != Some(&*env.id));
    Ok((env, asked.is_some() && other))
}

/// Who asks for a sync, and what they may.
pub struct Asker<'a> {
    pub by: &'a str,
    pub environment: Option<&'a str>,
    pub force: bool,
    /// Whether they edit the API: only then the copy may come from somewhere else.
    pub editor: bool,
}

/// Changes what is kept of a schema, one at a time: `work` gets the row as it is by then. The lock
/// goes with the work, which goes on when the caller has gone.
async fn changing<T: Send + 'static>(
    store: Arc<Store>,
    id: String,
    kind: &'static str,
    work: impl FnOnce(&Store, &str, SpecRow) -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    let held = lock_of(&format!("{id}\0{kind}")).lock_owned().await;
    in_turn(move || {
        let _held = held;
        let row = store.api_schema(&id, kind).map_err(store_error)?;
        work(&store, &id, row.unwrap_or_default())
    })
    .await
}

/// Syncs the schema of `of` of `profile_id` by asking the API, one at a time for an API. An upload
/// does not wait for that, and one that came in meanwhile stays the current schema, whoever asked.
pub async fn sync(
    of: ApiSchemaKind,
    store: Arc<Store>,
    profile_id: &str,
    profile: &ConnectApiProfile,
    via: Via,
    asker: Asker<'_>,
) -> Result<ApiSchemaSyncOutput, ToolError> {
    let kind = of.key();
    // Another lock than that of `changing`: the API may take a minute to answer.
    // It goes with the write, as that one does.
    let asking = lock_of(&format!("{profile_id}\0{kind}\0asking"));
    let asking = asking.lock_owned().await;
    let row = {
        let (store, id) = (Arc::clone(&store), profile_id.to_owned());
        blocking(move || store.api_schema(&id, kind).map_err(store_error)).await?
    }
    .unwrap_or_default();
    let (env, other) = environment_for(of, profile, &row, asker.environment)?;
    if other && !asker.editor {
        let why = "everyone who uses this API reads this schema: only its editors take it from \
                   another environment";
        return Err(ToolError::new(ToolErrorKind::Forbidden, TOOL, why));
    }
    let now = security_types::unix_now_ms();
    let last = row.last_attempt.as_ref();
    let recent = last.is_some_and(|a| now.saturating_sub(a.at) < SPACING_MS);
    if recent && !asker.force && row.link.as_deref() == Some(&*env.id) {
        return Ok(ApiSchemaSyncOutput {
            sync: super::sync::recent(&row),
            undescribed: Vec::new(),
        });
    }
    let url = address_of(of, env)?;
    let attempt = |outcome: &str, error: Option<String>| Attempt {
        at: now,
        by: asker.by.to_owned(),
        outcome: outcome.to_owned(),
        error,
    };
    let found = async {
        if of == ApiSchemaKind::Graphql {
            let found = graphql::introspect::fetch(profile, via, &url).await?;
            let read = in_turn(move || Ok(Known::graphql(&found))).await?;
            return Ok((read, Vec::new()));
        }
        let found = reflect::fetch(profile, via, &url).await?;
        let schema = in_turn(move || {
            proto::assemble(found.files).map_err(|e| {
                let why = match e {
                    Refused::Bad { message, .. } => reflect::said(&message, &found.hide),
                    Refused::Missing(names) => format!("{} files are missing", names.len()),
                };
                let text = format!("the API's description of itself does not hold: {why}");
                ToolError::new(ToolErrorKind::Remote, TOOL, text)
            })
        });
        Ok::<_, ToolError>((Known::Grpc(schema.await?), found.undescribed))
    };
    let found = found.await;
    // The other syncs wait until this one is written, so whatever came in meanwhile is an upload.
    let uploaded = move |now: &SpecRow| {
        now.definition.as_deref() == Some(UPLOAD) && now.last_attempt != row.last_attempt
    };
    let (id, link) = (profile_id.to_owned(), Some(env.id.clone()));
    let (schema, undescribed) = match found {
        Ok(found) => found,
        Err(e) => {
            let failed = attempt("failed", Some(e.message.clone()));
            changing(store, id, kind, move |store, id, mut row| {
                let _asking = asking;
                if uploaded(&row) {
                    return Ok(());
                }
                row.last_attempt = Some(failed);
                // The copy keeps its own source; without a copy, the next sync asks here again.
                if row.current.is_none() {
                    row.link = link;
                }
                store.put_api_schema(id, kind, &row).map_err(store_error)
            })
            .await?;
            return Err(e);
        }
    };
    let kept = Kept {
        now,
        new: attempt("new", None),
        unchanged: attempt("unchanged", None),
    };
    changing(store, id, kind, move |store, id, row| {
        let _asking = asking;
        if uploaded(&row) {
            return Ok(ApiSchemaSyncOutput {
                sync: super::sync::recent(&row),
                undescribed: Vec::new(),
            });
        }
        let next = SpecRow {
            link,
            definition: Some(match of {
                ApiSchemaKind::Grpc => REFLECTION.into(),
                ApiSchemaKind::Graphql => INTROSPECTION.into(),
            }),
            resolved_url: Some(url.to_string()),
            ..row
        };
        let sync = keep(store, id, next, &schema, kept)?;
        Ok(ApiSchemaSyncOutput { sync, undescribed })
    })
    .await
}

/// The attempt to keep with a schema.
struct Kept {
    now: u64,
    new: Attempt,
    unchanged: Attempt,
}

/// Keeps `schema`: a new version when it differs from the current one, the attempt either way.
fn keep(
    store: &Store,
    profile: &str,
    mut row: SpecRow,
    read: &Known,
    kept: Kept,
) -> Result<ApiSyncOutput, ToolError> {
    let kind = read.kind().key();
    let sha256 = hex(&Sha256::digest(read.bytes()));
    let current = row.current;
    let mut versions = row.versions.iter();
    let same = versions.any(|m| Some(m.version) == current && m.sha256 == sha256);
    if same {
        row.last_attempt = Some(kept.unchanged);
        store
            .put_api_schema(profile, kind, &row)
            .map_err(store_error)?;
        return Ok(ApiSyncOutput {
            outcome: ApiSyncOutcome::Unchanged,
            version: current,
            at: kept.now,
            error: None,
            counts: None,
        });
    }
    // The version before, read back to say what changed. One that cannot be read holds no new one
    // back, and the attempt says so.
    let (found, error) = match current.map(|v| read.since(store, profile, v)) {
        Some(Ok(found)) => (Some(found), None),
        Some(Err(e)) => (None, Some(format!("no list of changes: {}", e.message))),
        None => (None, None),
    };
    let packed = |bytes: &[u8]| compress(bytes).map_err(store_error);
    let part = match &found {
        Some(c) => Some(packed(&serde_json::to_vec(c).map_err(store_error)?)?),
        None => None,
    };
    let meta = VersionMeta {
        version: row.next_version(),
        fetched_at: kept.now,
        fetched_by: kept.new.by.clone(),
        sha256,
        bytes: 0,
        title: row.definition.clone().unwrap_or_default(),
        info_version: String::new(),
        endpoints: read.methods(),
    };
    let version = meta.version;
    row.last_attempt = Some(Attempt {
        error: error.clone(),
        ..kept.new
    });
    let parts = [Some(packed(read.bytes())?), None, part];
    store
        .put_api_schema_version(profile, kind, row, meta, parts)
        .map_err(store_error)?;
    if let Known::Grpc(schema) = read {
        keep_pool(profile, version, &schema.pool);
    }
    Ok(ApiSyncOutput {
        outcome: ApiSyncOutcome::New,
        version: Some(version),
        at: kept.now,
        error,
        counts: found.map(|c| ApiChangeCounts {
            added: c.added,
            removed: c.removed,
            moved: 0,
            changed: c.changed,
            breaking: c.breaking,
        }),
    })
}

/// Whether a sync by itself (on opening, by the background check) has anything to ask: some
/// environment has an address, and the copy was not uploaded.
pub(super) fn syncs(
    kind: ApiSchemaKind,
    profile: &ConnectApiProfile,
    row: Option<&SpecRow>,
) -> bool {
    environment_for(kind, profile, row.unwrap_or(&SpecRow::default()), None).is_ok()
}

fn field_of(field: &FieldDescriptor) -> ApiSchemaField {
    let typed = |kind: Kind| match kind {
        Kind::Message(m) => ("message".to_owned(), Some(m.full_name().to_owned())),
        Kind::Enum(e) => ("enum".to_owned(), Some(e.full_name().to_owned())),
        other => (format!("{other:?}").to_ascii_lowercase(), None),
    };
    let (mut kind, mut map_key) = (field.kind(), None);
    if field.is_map()
        && let Kind::Message(entry) = &kind
    {
        map_key = Some(typed(entry.map_entry_key_field().kind()).0);
        kind = entry.map_entry_value_field().kind();
    }
    let (scalar, type_name) = typed(kind);
    let options = field.field_descriptor_proto().options.as_ref();
    let oneof = field.containing_oneof().filter(|o| !o.is_synthetic());
    ApiSchemaField {
        name: field.json_name().to_owned(),
        proto_name: field.name().to_owned(),
        number: field.number(),
        scalar,
        type_name,
        repeated: field.is_list(),
        map_key,
        required: field.cardinality() == Cardinality::Required,
        oneof: oneof.map(|o| o.name().to_owned()),
        deprecated: options.is_some_and(|o| o.deprecated()),
    }
}

/// What the page needs of a schema: every service, or one method with its types.
fn view(
    pool: &DescriptorPool,
    version: u64,
    method: Option<&str>,
) -> Result<ApiSchemaView, ToolError> {
    let mut out = ApiSchemaView {
        version,
        ..ApiSchemaView::default()
    };
    let mut left = MAX_ANSWER;
    let mut count = 0;
    let mut room = |bytes: usize| {
        let fits = bytes + 100 <= left;
        left = left.saturating_sub(bytes + 100);
        fits
    };
    let mut roots = Vec::new();
    let mut services: BTreeMap<String, _> = BTreeMap::new();
    for service in pool.services().filter(|s| !is_own(s.full_name())) {
        services.insert(service.full_name().to_owned(), service);
    }
    'all: for (name, service) in services {
        let mut listed = Vec::new();
        for m in service.methods() {
            if method.is_some_and(|wanted| wanted != method_name(&m)) {
                continue;
            }
            let (input, output) = (m.input(), m.output());
            let size = m.name().len() + input.full_name().len() + output.full_name().len();
            count += 1;
            if count > MAX_METHODS || !room(size) {
                out.more = true;
                out.services.push(ApiSchemaService {
                    name,
                    methods: listed,
                });
                break 'all;
            }
            let options = m.method_descriptor_proto().options.as_ref();
            listed.push(ApiSchemaMethod {
                name: m.name().to_owned(),
                input: input.full_name().to_owned(),
                output: output.full_name().to_owned(),
                client_streaming: m.is_client_streaming(),
                server_streaming: m.is_server_streaming(),
                deprecated: options.is_some_and(|o| o.deprecated()),
            });
            roots.extend([input, output]);
        }
        if method.is_some() && listed.is_empty() {
            continue;
        }
        if !room(name.len()) {
            out.more = true;
            break;
        }
        out.services.push(ApiSchemaService {
            name,
            methods: listed,
        });
    }
    let Some(method) = method else {
        return Ok(out);
    };
    if roots.is_empty() {
        let why = format!("no method {} in version {version}", proto::shown(method));
        return Err(ToolError::not_found(TOOL, "method", why));
    }
    let ((messages, enums), more) = types_below(roots, MAX_TYPES);
    out.more |= more;
    for (name, message) in messages {
        let mut fields = Vec::new();
        for f in message.fields().map(|f| field_of(&f)) {
            let names = f.name.len() + f.proto_name.len();
            if !room(names + f.type_name.as_ref().map_or(0, String::len) + 100) {
                out.more = true;
                break;
            }
            fields.push(f);
        }
        out.types.push(ApiSchemaType {
            name,
            fields,
            values: Vec::new(),
        });
    }
    for (name, e) in enums {
        let mut values = Vec::new();
        for v in e.values() {
            if !room(v.name().len()) {
                out.more = true;
                break;
            }
            values.push(ApiSchemaValue {
                name: v.name().to_owned(),
                number: v.number(),
            });
        }
        out.types.push(ApiSchemaType {
            name,
            fields: Vec::new(),
            values,
        });
    }
    Ok(out)
}

/// The part of `sdl` from `offset`, at most [`MAX_ANSWER`] of it.
fn part_of(mut sdl: String, version: u64, offset: Option<u32>) -> Result<ApiSchemaView, ToolError> {
    let from = offset.map_or(0, |o| o as usize);
    if !sdl.is_char_boundary(from) {
        let why = "not where a part of this schema starts";
        return Err(ToolError::invalid(TOOL, "offset", why));
    }
    sdl.drain(..from);
    let end = sdl.floor_char_boundary(MAX_ANSWER);
    let more = end < sdl.len();
    sdl.truncate(end);
    Ok(ApiSchemaView {
        version,
        more,
        sdl: Some(sdl),
        next: u32::try_from(from + end).ok().filter(|_| more),
        ..ApiSchemaView::default()
    })
}

/// The saved GraphQL requests of `items` that do not fit `schema`. For a blocking thread.
fn misfits(
    schema: &graphql::schema::Schema,
    items: &crate::store::api_mine::Items,
) -> Result<(Vec<ApiSchemaMisfit>, bool), ToolError> {
    let mut left = MAX_DOCUMENTS;
    let mut out = Vec::new();
    for (id, bytes) in items {
        let id = id.clone();
        let Ok(item) = decode(&id, bytes) else {
            // The others are checked all the same.
            out.push(ApiSchemaMisfit {
                request: id,
                places: Vec::new(),
                unread: Some("the saved request is damaged".into()),
            });
            continue;
        };
        let Some(g) = item.body.and_then(|b| b.graphql) else {
            continue;
        };
        if g.query.trim().is_empty() {
            continue;
        }
        let Some(rest) = left.checked_sub(g.query.len()) else {
            return Ok((out, true));
        };
        left = rest;
        let (places, unread) = match graphql::fits::fits(schema, &g.query) {
            Ok(places) => (places, None),
            Err(why) => (Vec::new(), Some(why)),
        };
        if places.is_empty() && unread.is_none() {
            continue;
        }
        let place = |p: graphql::fits::Place| ApiSchemaMisfitPlace {
            line: p.line,
            column: p.column,
            name: p.name,
            why: p.why,
        };
        out.push(ApiSchemaMisfit {
            request: id,
            places: places.into_iter().map(place).collect(),
            unread,
        });
    }
    Ok((out, false))
}

/// `api.schema.*`.
pub struct ApiSchemaApi {
    hub: Arc<Hub>,
    uploads: Arc<Uploads>,
}

impl ApiSchemaApi {
    pub fn new(hub: Arc<Hub>, uploads: Arc<Uploads>) -> ApiSchemaApi {
        ApiSchemaApi { hub, uploads }
    }
}

#[rpc::router(namespace = "api.schema")]
impl ApiSchemaApi {
    /// Asks the API for its schema with the API's schema credential; the profile is resolved
    /// again, so an old connection never asks an old address.
    #[rpc::mutation(
        perm = "api.read",
        risk = Risk::Read,
        audit = "always",
        timeout_default = "2m",
        timeout_max = "5m",
    )]
    async fn sync(&self, ctx: Ctx, input: ApiSchemaSyncInput) -> ToolResult<ApiSchemaSyncOutput> {
        let id = conn(&self.hub, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.hub)?;
        let (profile, _, via) = self
            .hub
            .connect_profile_via::<ConnectApiProfile>(&ctx, TOOL, id.clone())
            .await?;
        let mut notes = vec![
            ("profile", id.clone()),
            ("protocol", input.kind.key().into()),
        ];
        if let Some(env) = &input.environment {
            notes.push(("environment", env.clone()));
        }
        self.hub.audit_notes().add(&ctx, notes);
        let editor = input.environment.is_some()
            && self.hub.may_edit_profile(&ctx, TOOL, id.clone()).await?;
        let asker = Asker {
            by: &ctx.principal().id,
            environment: input.environment.as_deref(),
            force: input.force.unwrap_or(false),
            editor,
        };
        let out = sync(input.kind, Arc::clone(&store), &id, &profile, via, asker).await?;
        self.hub
            .audit_notes()
            .add(&ctx, super::sync_notes(&out.sync));
        announce_schema(&self.hub, store, id, input.kind, &out.sync).await;
        Ok(out)
    }

    /// Makes a version from uploaded `.proto` files or a descriptor set, or a GraphQL schema, for everyone who uses the
    /// API: only its editors may, as they change its profile. Nothing is fetched because a file
    /// names it.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write, timeout_default = "2m")]
    async fn upload(
        &self,
        ctx: Ctx,
        input: ApiSchemaUploadInput,
    ) -> ToolResult<ApiSchemaUploadOutput> {
        let id = conn(&self.hub, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let kind = input.kind.key();
        let count = input.files.len();
        let notes = vec![
            ("profile", id.clone()),
            ("protocol", kind.into()),
            ("count", count.to_string()),
        ];
        self.hub.audit_notes().add(&ctx, notes);
        if !self.hub.may_edit_profile(&ctx, TOOL, id.clone()).await? {
            let why = "everyone who uses this API reads this schema: only its editors change it";
            return Err(ToolError::new(ToolErrorKind::Forbidden, TOOL, why).into());
        }
        let store = store_of(&self.hub)?;
        let bad = |field: &str, why: String| ToolError::invalid(TOOL, field, why);
        if count == 0 || count > MAX_FILES {
            return Err(bad("files", format!("1 to {MAX_FILES} files")).into());
        }
        let import_paths = input.import_paths.unwrap_or_default();
        if import_paths.len() > MAX_IMPORT_PATHS || import_paths.iter().any(|p| p.len() > MAX_PATH)
        {
            let why = format!("at most {MAX_IMPORT_PATHS} folders");
            return Err(bad("importPaths", why).into());
        }
        let of = input.kind;
        if of == ApiSchemaKind::Graphql && (count != 1 || !import_paths.is_empty()) {
            let why = "one file, without folders to look in";
            return Err(bad("files", why.into()).into());
        }
        let proto = |path: &str| path.to_ascii_lowercase().ends_with(".proto");
        let set = of == ApiSchemaKind::Graphql || (count == 1 && !proto(&input.files[0].path));
        let mut files = Vec::new();
        for (n, file) in input.files.iter().enumerate() {
            let ends = set || proto(&file.path);
            let plain = file.path.len() <= MAX_PATH && !file.path.chars().any(char::is_control);
            if !ends || !plain || file.path.trim().is_empty() {
                let why = ".proto files, or one descriptor set alone";
                return Err(bad(&format!("files.{n}.path"), why.into()).into());
            }
            let ready = self
                .uploads
                .ready(&ctx, &input.conn_id, &file.upload_id)
                .await?;
            files.push((file.path.clone(), ready));
        }
        let most = match of {
            ApiSchemaKind::Grpc => MAX_BYTES,
            ApiSchemaKind::Graphql => graphql::schema::MAX_BYTES,
        };
        if files.iter().map(|(_, f)| f.size).sum::<u64>() > most as u64 {
            let why = format!("at most {} MiB together", most >> 20);
            return Err(bad("files", why).into());
        }
        let read = in_turn(move || {
            let mut texts = Vec::new();
            for (path, file) in files {
                let bytes = std::fs::read(&file.path).map_err(|e| {
                    let why = format!("reading an upload: {e}");
                    ToolError::new(ToolErrorKind::Remote, TOOL, why)
                })?;
                if set && of == ApiSchemaKind::Grpc {
                    return Ok(proto::from_set(&bytes).map(Known::Grpc));
                }
                let Ok(text) = String::from_utf8(bytes) else {
                    return Ok(Err(Refused::Bad {
                        file: Some(path),
                        line: None,
                        message: "not UTF-8 text".into(),
                    }));
                };
                if of == ApiSchemaKind::Graphql {
                    let read = graphql::schema::read(&text).map_err(|e| Refused::Bad {
                        file: Some(path),
                        line: e.line,
                        message: e.message,
                    });
                    return Ok(read.map(|schema| Known::graphql(&schema)));
                }
                texts.push((path, text));
            }
            Ok(proto::compile(texts, &import_paths).map(Known::Grpc))
        });
        let mut out = ApiSchemaUploadOutput::default();
        let schema = match read.await? {
            Ok(Known::Grpc(schema)) if !schema.pool.services().any(|s| !is_own(s.full_name())) => {
                out.refused = Some(ApiSchemaRefused {
                    file: None,
                    line: None,
                    message: "the files declare no service".into(),
                });
                return Ok(out);
            }
            Ok(schema) => schema,
            Err(Refused::Missing(names)) => {
                let each = names.into_iter();
                out.missing = each
                    .map(|(name, needed_by)| ApiSchemaMissing { name, needed_by })
                    .collect();
                return Ok(out);
            }
            Err(Refused::Bad {
                file,
                line,
                message,
            }) => {
                out.refused = Some(ApiSchemaRefused {
                    file: file.map(|f| proto::shown(&f)),
                    line,
                    message: proto::shown(&message),
                });
                return Ok(out);
            }
        };
        let by = ctx.principal().id.clone();
        let keeps = move |store: &Store, id: &str, row: SpecRow| {
            let row = SpecRow {
                link: None,
                resolved_url: None,
                definition: Some(UPLOAD.into()),
                ..row
            };
            let now = security_types::unix_now_ms();
            let attempt = |outcome: &str| Attempt {
                at: now,
                by: by.clone(),
                outcome: outcome.into(),
                error: None,
            };
            let kept = Kept {
                now,
                new: attempt("new"),
                unchanged: attempt("unchanged"),
            };
            keep(store, id, row, &schema, kept)
        };
        let sync = changing(Arc::clone(&store), id.clone(), kind, keeps).await?;
        self.hub.audit_notes().add(&ctx, super::sync_notes(&sync));
        announce_schema(&self.hub, store, id, input.kind, &sync).await;
        out.sync = Some(sync);
        Ok(out)
    }

    /// The services of the schema, or one method with the types of its messages; of GraphQL its
    /// SDL, in parts.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: ApiSchemaGetInput) -> ToolResult<ApiSchemaView> {
        let id = conn(&self.hub, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.hub)?;
        Ok(in_turn(move || {
            let row = store
                .api_schema(&id, input.kind.key())
                .map_err(store_error)?;
            let (_, version) = version_in(row, input.version, "schema")?;
            if input.kind == ApiSchemaKind::Graphql {
                return part_of(sdl_of(&store, &id, version)?, version, input.offset);
            }
            let pool = pool_of(&store, &id, version)?;
            view(&pool, version, input.method.as_deref())
        })
        .await?)
    }

    /// The versions kept, where they came from and the last attempt.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn versions(
        &self,
        ctx: Ctx,
        input: ApiSchemaKindInput,
    ) -> ToolResult<ApiSchemaVersionsOutput> {
        let id = conn(&self.hub, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.hub)?;
        let kind = input.kind.key();
        let row = blocking(move || store.api_schema(&id, kind).map_err(store_error))
            .await?
            .unwrap_or_default();
        let versions = row.versions.into_iter().map(|v| ApiSchemaVersion {
            version: v.version,
            fetched_at: v.fetched_at,
            fetched_by: v.fetched_by,
            source: ApiSchemaSource::of(&v.title),
            methods: v.endpoints,
        });
        Ok(ApiSchemaVersionsOutput {
            current: row.current,
            environment: row.link,
            versions: versions.collect(),
            last_attempt: row.last_attempt.map(|a| ApiAttempt {
                at: a.at,
                by: a.by,
                outcome: a.outcome,
                error: a.error,
            }),
        })
    }

    /// The caller's own saved queries that do not fit the current schema (DOC-41 §5.1), each with
    /// its places. Nothing is sent and nothing is changed.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn misfits(
        &self,
        ctx: Ctx,
        input: ApiSchemaKindInput,
    ) -> ToolResult<ApiSchemaMisfitsOutput> {
        let id = conn(&self.hub, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        if input.kind != ApiSchemaKind::Graphql {
            let why = "only GraphQL requests are checked";
            return Err(ToolError::invalid(TOOL, "kind", why).into());
        }
        let store = store_of(&self.hub)?;
        let who = ctx.principal().id.clone();
        Ok(in_turn(move || {
            let row = store
                .api_schema(&id, input.kind.key())
                .map_err(store_error)?;
            let (_, version) = version_in(row, None, "schema")?;
            let schema = graphql_of(&store, &id, version)?;
            let items = store.api_items(&id, &who).map_err(mine_error)?;
            let (requests, more) = misfits(&schema, &items)?;
            Ok(ApiSchemaMisfitsOutput {
                version,
                requests,
                more,
            })
        })
        .await?)
    }

    /// What changed from one kept version to another.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn changes(
        &self,
        ctx: Ctx,
        input: ApiSchemaChangesInput,
    ) -> ToolResult<ApiSchemaChanges> {
        let id = conn(&self.hub, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.hub)?;
        Ok(in_turn(move || {
            let kind = input.kind.key();
            let row = store.api_schema(&id, kind).map_err(store_error)?;
            let (row, from) = version_in(row, Some(input.from), "schema")?;
            let (_, to) = version_in(Some(row), Some(input.to), "schema")?;
            // Consecutive versions: what the sync kept.
            if Some(to) == from.checked_add(1)
                && let Some(bytes) = store
                    .api_schema_part(&id, kind, to, Part::Changes, MAX_BYTES)
                    .map_err(store_error)?
            {
                return serde_json::from_slice(&bytes).map_err(store_error);
            }
            if input.kind == ApiSchemaKind::Graphql {
                let (before, after) =
                    (graphql_of(&store, &id, from)?, graphql_of(&store, &id, to)?);
                return Ok(graphql::changes::changes(&before, &after));
            }
            let (before, after) = (pool_of(&store, &id, from)?, pool_of(&store, &id, to)?);
            Ok(changes::changes(&before, &after))
        })
        .await?)
    }
}

#[cfg(test)]
mod tests;
