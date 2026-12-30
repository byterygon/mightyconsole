//! `api.schema.*`: the schemas an API has beside its OpenAPI spec (DOC-41 §5.1, §8.1): today gRPC's,
//! from server reflection or uploaded files, kept as its descriptor set. A schema follows the model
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
use prost_reflect::{Cardinality, DescriptorPool, FieldDescriptor, Kind};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tokio::sync::Semaphore;
use ts_rs::TS;
use url::Url;

use self::changes::{ApiSchemaChanges, is_own, method_name, types_below};
use self::proto::{MAX_BYTES, MAX_FILES, Refused, Schema};
use super::grpc::reflect;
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
pub mod proto;

/// How a version came, as its row says it.
const REFLECTION: &str = "reflection";
const UPLOAD: &str = "upload";
/// Two schemas are read at once in the whole server: each can take some hundred megabytes.
static READING: Semaphore = Semaphore::const_new(2);
/// Methods and types of one answer at most, and about how many bytes of names.
const MAX_METHODS: usize = 20_000;
const MAX_TYPES: usize = 500;
const MAX_ANSWER: usize = 4 * 1024 * 1024;
const MAX_IMPORT_PATHS: usize = 20;
const MAX_PATH: usize = 1024;

/// A kind of schema.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSchemaKind {
    Grpc,
}

impl ApiSchemaKind {
    pub fn key(self) -> &'static str {
        match self {
            ApiSchemaKind::Grpc => "grpc",
        }
    }
}

/// How a schema came.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSchemaSource {
    Reflection,
    Upload,
}

impl ApiSchemaSource {
    fn of(kept: &str) -> ApiSchemaSource {
        match kept {
            UPLOAD => ApiSchemaSource::Upload,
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
    /// `.proto` files, or one descriptor set under any other name.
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
    if let Some(pool) = kept(&POOLS.lock().unwrap_or_else(|e| e.into_inner())) {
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
    let with_address = |e: &&ApiEnvironmentTarget| grpc_url(e).is_ok();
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
                let why = "no environment of this API has a gRPC address: its editors set it";
                ToolError::invalid(TOOL, "environment", why)
            })?,
    };
    grpc_url(env)?;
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

/// Syncs the gRPC schema of `profile_id` by reflection, one at a time for an API.
pub async fn sync(
    store: Arc<Store>,
    profile_id: &str,
    profile: &ConnectApiProfile,
    via: Via,
    asker: Asker<'_>,
) -> Result<ApiSchemaSyncOutput, ToolError> {
    let kind = ApiSchemaKind::Grpc.key();
    let lock = lock_of(&format!("{profile_id}\0{kind}"));
    let _held = lock.lock().await;
    let row = {
        let (store, id) = (Arc::clone(&store), profile_id.to_owned());
        blocking(move || store.api_schema(&id, kind).map_err(store_error)).await?
    }
    .unwrap_or_default();
    let (env, other) = environment_for(profile, &row, asker.environment)?;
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
    let url = grpc_url(env)?;
    let attempt = |outcome: &str, error: Option<String>| Attempt {
        at: now,
        by: asker.by.to_owned(),
        outcome: outcome.to_owned(),
        error,
    };
    let found = async {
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
        Ok::<_, ToolError>((schema.await?, found.undescribed))
    };
    let (schema, undescribed) = match found.await {
        Ok(found) => found,
        Err(e) => {
            let mut next = row.clone();
            next.last_attempt = Some(attempt("failed", Some(e.message.clone())));
            // The copy keeps its own source; without a copy, the next sync asks here again.
            if next.current.is_none() {
                next.link = Some(env.id.clone());
            }
            let id = profile_id.to_owned();
            blocking(move || store.put_api_schema(&id, kind, &next).map_err(store_error)).await?;
            return Err(e);
        }
    };
    let next = SpecRow {
        link: Some(env.id.clone()),
        definition: Some(REFLECTION.into()),
        resolved_url: Some(url.to_string()),
        ..row
    };
    let kept = Kept {
        now,
        new: attempt("new", None),
        unchanged: attempt("unchanged", None),
    };
    let id = profile_id.to_owned();
    let sync = in_turn(move || keep(&store, &id, next, &schema, kept)).await?;
    Ok(ApiSchemaSyncOutput { sync, undescribed })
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
    schema: &Schema,
    kept: Kept,
) -> Result<ApiSyncOutput, ToolError> {
    let kind = ApiSchemaKind::Grpc.key();
    let sha256 = hex(&Sha256::digest(&schema.bytes));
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
    let (before, error) = match current.map(|v| pool_of(store, profile, v)) {
        Some(Ok(before)) => (Some(before), None),
        Some(Err(e)) => (None, Some(format!("no list of changes: {}", e.message))),
        None => (None, None),
    };
    let found = before.map(|before| changes::changes(&before, &schema.pool));
    let packed = |bytes: &[u8]| compress(bytes).map_err(store_error);
    let part = match &found {
        Some(c) => Some(packed(&serde_json::to_vec(c).map_err(store_error)?)?),
        None => None,
    };
    let methods = schema.pool.services().filter(|s| !is_own(s.full_name()));
    let meta = VersionMeta {
        version: row.next_version(),
        fetched_at: kept.now,
        fetched_by: kept.new.by.clone(),
        sha256,
        bytes: 0,
        title: row.definition.clone().unwrap_or_default(),
        info_version: String::new(),
        endpoints: methods.map(|s| s.methods().len() as u32).sum(),
    };
    let version = meta.version;
    row.last_attempt = Some(Attempt {
        error: error.clone(),
        ..kept.new
    });
    let parts = [Some(packed(&schema.bytes)?), None, part];
    store
        .put_api_schema_version(profile, kind, row, meta, parts)
        .map_err(store_error)?;
    keep_pool(profile, version, &schema.pool);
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
pub(super) fn syncs(profile: &ConnectApiProfile, row: Option<&SpecRow>) -> bool {
    environment_for(profile, row.unwrap_or(&SpecRow::default()), None).is_ok()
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
        let out = sync(Arc::clone(&store), &id, &profile, via, asker).await?;
        self.hub
            .audit_notes()
            .add(&ctx, super::sync_notes(&out.sync));
        announce_schema(&self.hub, store, id, input.kind, &out.sync).await;
        Ok(out)
    }

    /// Makes a version from uploaded `.proto` files or a descriptor set, for everyone who uses the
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
        let proto = |path: &str| path.to_ascii_lowercase().ends_with(".proto");
        let set = count == 1 && !proto(&input.files[0].path);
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
        if files.iter().map(|(_, f)| f.size).sum::<u64>() > MAX_BYTES as u64 {
            let why = format!("at most {} MiB together", MAX_BYTES >> 20);
            return Err(bad("files", why).into());
        }
        let read = in_turn(move || {
            let mut texts = Vec::new();
            for (path, file) in files {
                let bytes = std::fs::read(&file.path).map_err(|e| {
                    let why = format!("reading an upload: {e}");
                    ToolError::new(ToolErrorKind::Remote, TOOL, why)
                })?;
                if set {
                    return Ok(proto::from_set(&bytes));
                }
                let Ok(text) = String::from_utf8(bytes) else {
                    return Ok(Err(Refused::Bad {
                        file: Some(path),
                        line: None,
                        message: "not UTF-8 text".into(),
                    }));
                };
                texts.push((path, text));
            }
            Ok(proto::compile(texts, &import_paths))
        });
        let mut out = ApiSchemaUploadOutput::default();
        let schema = match read.await? {
            Ok(schema) if schema.pool.services().any(|s| !is_own(s.full_name())) => schema,
            Ok(_) => {
                out.refused = Some(ApiSchemaRefused {
                    file: None,
                    line: None,
                    message: "the files declare no service".into(),
                });
                return Ok(out);
            }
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
        let lock = lock_of(&format!("{id}\0{kind}"));
        let _held = lock.lock().await;
        let sync = {
            let (store, id) = (Arc::clone(&store), id.clone());
            in_turn(move || {
                let row = store.api_schema(&id, kind).map_err(store_error)?;
                let row = SpecRow {
                    link: None,
                    resolved_url: None,
                    definition: Some(UPLOAD.into()),
                    ..row.unwrap_or_default()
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
                keep(&store, &id, row, &schema, kept)
            })
            .await?
        };
        self.hub.audit_notes().add(&ctx, super::sync_notes(&sync));
        announce_schema(&self.hub, store, id, input.kind, &sync).await;
        out.sync = Some(sync);
        Ok(out)
    }

    /// The services of the schema, or one method with the types of its messages.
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
            let (before, after) = (pool_of(&store, &id, from)?, pool_of(&store, &id, to)?);
            Ok(changes::changes(&before, &after))
        })
        .await?)
    }
}
