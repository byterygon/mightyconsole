//! `api.requests.export`, `import`, `importPostman` and `parseCurl`. The imports change only my
//! own requests, settings and secrets, keyed by my own principal: they carry `api.read`
//! (DOC-30 §3.10, the completeness exception). Their inputs are files that may hold secrets, so
//! they are redacted whole, and the audit entry names counts and secret variables, never content.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;
use ts_rs::TS;

use super::super::mine_secrets;
use super::super::prefs::{self, Prefs};
use super::super::requests::{
    ApiAuthChoice, ApiItem, ApiItemDraft, ApiItemKind, ApiRequestProtocol, current_spec,
    decode_all, mine_error,
};
use super::super::send::INLINE_BYTES;
use super::super::variables::{Own, Values, shared};
use super::super::{ApiEnvironmentTarget, TOOL, blocking, conn, store_of};
use super::export::{
    ApiExportDropped, ApiExportDroppedWhat, ApiExportFile, ApiExportFormat, ApiExportInput,
    ApiExportOutput, Export,
};
use super::{ApiCurlInput, ApiImportOutput, Destination, Imported, MAX_FILE};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};
use crate::store::Store;
use crate::store::api_mine::MineError;

/// The id of the folder an export puts the samples in; ids of mine are random, never this.
const SAMPLES: &str = "samples";

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiImportInput {
    pub conn_id: String,
    /// A Mightyconsole, HAR, Insomnia or Bruno export, or a cURL command.
    pub file: String,
    /// The environment variables and secrets go into; my active one when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub into: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiImportPostmanInput {
    pub conn_id: String,
    /// A Collection v2.1 file.
    pub collection: String,
    /// An environment file: its variables go into `into`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub environment: Option<String>,
    /// A globals file: its variables are for every environment.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub globals: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub into: Option<String>,
}

/// The API as its record holds it now: name and environments, without any secret.
struct Api {
    name: String,
    environments: Vec<ApiEnvironmentTarget>,
    /// For every environment.
    variables: Values,
    envs: Vec<prefs::Env>,
}

fn api(store: &Store, profile: &str) -> Result<Api, ToolError> {
    let record = store
        .profile(profile)
        .map_err(|e| {
            let why = format!("the profile store: {e}");
            ToolError::new(ToolErrorKind::Remote, TOOL, why)
        })?
        .ok_or_else(|| ToolError::connection_gone(TOOL))?;
    let environments = super::rows(&record.fields["environments"])
        .filter_map(|e| serde_json::from_value(e.clone()).ok())
        .collect();
    Ok(Api {
        envs: prefs::environments(&record.fields),
        name: record.name,
        environments,
        variables: serde_json::from_value(record.fields["variables"].clone()).unwrap_or_default(),
    })
}

impl Api {
    /// The shared variables a request to `environment` finds.
    fn shared(&self, environment: Option<&str>) -> Values {
        let mut out = self.variables.clone();
        out.extend(shared(&self.environments, environment.unwrap_or_default()));
        out
    }
}

fn mine(store: &Store, profile: &str, user: &str) -> Result<Prefs, ToolError> {
    prefs::decode(store.api_prefs(profile, user).map_err(mine_error)?).map_err(mine_error)
}

/// The environment asked for, else my active one.
fn environment(
    api: &Api,
    mine: &Prefs,
    asked: Option<String>,
) -> Result<Option<String>, ToolError> {
    match asked {
        Some(id) if api.envs.iter().any(|e| e.id == id) => Ok(Some(id)),
        Some(id) => Err(ToolError::invalid(
            TOOL,
            "into",
            format!("this API has no environment {id:?}"),
        )),
        None => Ok(prefs::output(mine.clone(), &api.envs).active_environment),
    }
}

/// The fields of my secrets for the API; `None` where the server keeps no secrets.
fn secret_fields(
    store: &Store,
    profile: &str,
    user: &str,
) -> Result<Option<BTreeSet<String>>, ToolError> {
    let Ok(vault) = store.vault() else {
        return Ok(None);
    };
    let set = vault
        .status(store, &mine_secrets::owner(profile, user))
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string()))?;
    Ok(Some(set.into_iter().map(|s| s.field).collect()))
}

fn sized(field: &str, text: Option<&str>) -> Result<(), ToolError> {
    if text.is_some_and(|t| t.len() > MAX_FILE) {
        let why = format!("at most {} MiB", MAX_FILE / (1024 * 1024));
        return Err(ToolError::invalid(TOOL, field, why));
    }
    Ok(())
}

/// Writes what `read` holds: my requests in one transaction, then my secrets and variables.
fn import_into(
    store: &Store,
    profile: &str,
    user: &str,
    into: Option<String>,
    read: Imported,
) -> Result<(ApiImportOutput, Vec<String>), ToolError> {
    let api = api(store, profile)?;
    let prefs = mine(store, profile, user)?;
    let fields = secret_fields(store, profile, user)?;
    let keeps_secrets = fields.is_some();
    let spec = current_spec(store, profile)?;
    let into = environment(&api, &prefs, into)?;
    let to = Destination {
        shared: api.shared(into.as_deref()),
        environment: into,
        environments: api.environments,
        spec: spec.as_deref(),
        prefs: &prefs,
        secrets: fields.unwrap_or_default(),
    };
    let now = security_types::unix_now_ms();
    let applied = store
        .change_api_items(profile, user, |items| {
            let applied = super::apply(items, read, &to, now)?;
            if !applied.secrets.is_empty() && !keeps_secrets {
                return Err(MineError::Conflict(
                    "this file holds secrets and this server keeps none: nothing was imported"
                        .into(),
                ));
            }
            Ok(applied)
        })
        .map_err(mine_error)?;
    let mut written = Vec::new();
    for (field, value) in applied.secrets {
        mine_secrets::put(store, profile, user, &field, value)?;
        written.push(field);
    }
    if !applied.variables.is_empty() {
        add_variables(store, profile, user, applied.variables)?;
    }
    Ok((applied.output, written))
}

/// Adds to my variables; a name set meanwhile stays as it is.
fn add_variables(
    store: &Store,
    profile: &str,
    user: &str,
    variables: BTreeMap<String, Own>,
) -> Result<(), ToolError> {
    store
        .change_api_prefs(profile, user, |before| {
            let mut mine = prefs::decode(before)?;
            for (at, new) in variables {
                let mut own = mine.own(&at);
                own.under(new);
                mine.put_own(&at, own);
            }
            Ok((prefs::encode(&mine)?, ()))
        })
        .map_err(mine_error)
}

/// My requests and folders, and the samples when asked for.
fn exported_items(
    store: &Store,
    profile: &str,
    user: &str,
    samples: bool,
) -> Result<BTreeMap<String, ApiItem>, ToolError> {
    let mut items =
        decode_all(&store.api_items(profile, user).map_err(mine_error)?).map_err(mine_error)?;
    if !samples {
        return Ok(items);
    }
    let all = store.api_samples(profile).map_err(mine_error)?;
    if all.is_empty() {
        return Ok(items);
    }
    items.insert(SAMPLES.to_owned(), samples_folder());
    for (id, (_, bytes)) in all {
        let sample: super::super::samples::ApiSample =
            serde_json::from_slice(&bytes).map_err(|e| {
                let why = format!("sample {id}: {e}");
                ToolError::new(ToolErrorKind::Remote, TOOL, why)
            })?;
        let mut request = sample.request;
        request.id = id.clone();
        request.name = sample.name;
        request.parent = Some(SAMPLES.to_owned());
        items.insert(id, request);
    }
    Ok(items)
}

fn samples_folder() -> ApiItem {
    ApiItem {
        id: SAMPLES.to_owned(),
        kind: ApiItemKind::Folder,
        name: "Samples".to_owned(),
        protocol: Default::default(),
        parent: None,
        endpoint: None,
        method: None,
        path: None,
        params: Vec::new(),
        headers: Vec::new(),
        body: None,
        auth: ApiAuthChoice::Inherit,
        variables: BTreeMap::new(),
        timeout_ms: None,
        settings: None,
        after: Vec::new(),
        scripts: None,
        notes: None,
        tags: Vec::new(),
        from_sample: None,
        wsdl: None,
        websocket: None,
        position: None,
        basis: None,
        etag: String::new(),
        created_at: 0,
        updated_at: 0,
    }
}

/// What an export answers before the files are held: findings, files and the kept findings.
type Written = (ApiExportOutput, Vec<(String, Vec<u8>)>, Vec<String>);

fn write_export(
    store: &Store,
    profile: &str,
    user: &str,
    input: ApiExportInput,
) -> Result<Written, ToolError> {
    let api = api(store, profile)?;
    let prefs = mine(store, profile, user)?;
    let at = environment(&api, &prefs, input.environment)?;
    let secrets = secret_fields(store, profile, user)?
        .unwrap_or_default()
        .iter()
        .filter_map(|field| {
            let (env, name) = field
                .strip_prefix("environments.")?
                .split_once(".variables.")?;
            Some((env.to_owned(), name.to_owned()))
        })
        .collect();
    let format = input.format.unwrap_or_default();
    let mut items = exported_items(store, profile, user, input.samples == Some(true))?;
    let mut dropped = Vec::new();
    if format == ApiExportFormat::Postman {
        items.retain(|_, item| {
            let left_out = match item.protocol {
                ApiRequestProtocol::Grpc => Some(ApiExportDroppedWhat::Grpc),
                ApiRequestProtocol::Websocket => Some(ApiExportDroppedWhat::Websocket),
                ApiRequestProtocol::Http | ApiRequestProtocol::Graphql => None,
            };
            let graphql = item.body.as_mut().and_then(|b| b.graphql.as_mut());
            // Taken out: nothing asks about a secret in what is not written.
            let payload = graphql.and_then(|g| g.init_payload.take());
            let what = match payload.is_some_and(|p| !p.trim().is_empty()) {
                _ if left_out.is_some() => left_out,
                true => Some(ApiExportDroppedWhat::InitPayload),
                false => None,
            };
            dropped.extend(what.map(|what| ApiExportDropped {
                id: item.id.clone(),
                name: item.name.clone(),
                what,
            }));
            left_out.is_none()
        });
        dropped.sort_by(|a, b| a.name.cmp(&b.name));
    }
    let export = Export {
        api: &api.name,
        environments: &api.environments,
        shared: api.shared(at.as_deref()),
        environment: at.as_deref(),
        items,
        variables: &prefs.variables,
        as_is: prefs.as_is.clone().unwrap_or_default(),
        secrets,
    };
    let kept = input.kept.unwrap_or_default();
    let (kept, open): (Vec<_>, Vec<_>) = export
        .findings(format)
        .into_iter()
        .partition(|f| kept.contains(&f.key));
    let kept: Vec<String> = kept.into_iter().map(|f| f.key).collect();
    let mut files = Vec::new();
    if open.is_empty() {
        for (name, content) in export.files(format) {
            let bytes = serde_json::to_vec_pretty(&content)
                .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string()))?;
            files.push((name, bytes));
        }
    }
    let out = ApiExportOutput {
        findings: open,
        files: Vec::new(),
        dropped,
    };
    Ok((out, files, kept))
}

/// The audit detail of an import: counts, and the names of the secrets it wrote.
fn import_notes(out: &ApiImportOutput, secrets: &[String]) -> Vec<(&'static str, String)> {
    let mut notes = vec![
        ("imported", out.requests.to_string()),
        ("folders", out.folders.to_string()),
    ];
    if !secrets.is_empty() {
        notes.push(("variables_set", secrets.join(", ")));
    }
    notes
}

/// `api.requests.*` for imports and exports.
pub struct ApiTransferApi(pub Arc<Hub>);

impl ApiTransferApi {
    async fn import_read(
        &self,
        ctx: &Ctx,
        conn_id: &str,
        into: Option<String>,
        read: impl FnOnce() -> Result<Imported, MineError> + Send + 'static,
    ) -> Result<ApiImportOutput, ToolError> {
        let profile = conn(&self.0, ctx, conn_id)?.value.profile_id.clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let (out, secrets) = blocking(move || {
            let read = read().map_err(mine_error)?;
            import_into(&store, &profile, &user, into, read)
        })
        .await?;
        self.0.audit_notes().add(ctx, import_notes(&out, &secrets));
        Ok(out)
    }
}

#[rpc::router(namespace = "api.requests")]
impl ApiTransferApi {
    /// My requests (and the samples when asked) as files. Refused while the secret detector
    /// finds something neither moved nor kept (DOC-30 §3.17.7); what was kept is audited.
    #[rpc::query(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn export(&self, ctx: Ctx, input: ApiExportInput) -> ToolResult<ApiExportOutput> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let profile = handle.value.profile_id.clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let (mut out, files, kept) =
            blocking(move || write_export(&store, &profile, &user, input)).await?;
        for (name, bytes) in files {
            let bytes = Arc::new(bytes);
            let total = bytes.len();
            let response_id =
                (total > INLINE_BYTES).then(|| handle.value.responses.keep(Arc::clone(&bytes)));
            out.files.push(ApiExportFile {
                name,
                total: total as u64,
                base64: BASE64.encode(&bytes[..total.min(INLINE_BYTES)]),
                response_id,
            });
        }
        if !kept.is_empty() {
            self.0
                .audit_notes()
                .add(&ctx, vec![("kept", kept.join(", "))]);
        }
        Ok(out)
    }

    /// Imports a Mightyconsole, HAR, Insomnia or Bruno export, or a cURL command, into my
    /// requests of this API.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["file"])]
    async fn import(&self, ctx: Ctx, input: ApiImportInput) -> ToolResult<ApiImportOutput> {
        sized("file", Some(&input.file))?;
        let file = input.file;
        let out = self
            .import_read(&ctx, &input.conn_id, input.into, move || super::read(&file))
            .await?;
        Ok(out)
    }

    /// Imports a Postman collection with its environment and globals files.
    #[rpc::mutation(
        name = "importPostman",
        perm = "api.read",
        risk = Risk::Write,
        redact = ["collection", "environment", "globals"],
    )]
    async fn import_postman(
        &self,
        ctx: Ctx,
        input: ApiImportPostmanInput,
    ) -> ToolResult<ApiImportOutput> {
        sized("collection", Some(&input.collection))?;
        sized("environment", input.environment.as_deref())?;
        sized("globals", input.globals.as_deref())?;
        let (collection, environment, globals) =
            (input.collection, input.environment, input.globals);
        let read =
            move || super::read_postman(&collection, environment.as_deref(), globals.as_deref());
        let out = self
            .import_read(&ctx, &input.conn_id, input.into, read)
            .await?;
        Ok(out)
    }

    /// A pasted cURL command as a request of this API, for the editor. Nothing is saved.
    #[rpc::mutation(name = "parseCurl", perm = "api.read", risk = Risk::Read, redact = ["command"])]
    async fn parse_curl(&self, ctx: Ctx, input: ApiCurlInput) -> ToolResult<ApiItemDraft> {
        sized("command", Some(&input.command))?;
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let api = api(&store, &profile)?;
            let at = environment(&api, &mine(&store, &profile, &user)?, None)?;
            let spec: Option<Arc<Value>> = current_spec(&store, &profile)?;
            super::pasted(&input.command, api.environments, at, spec.as_deref()).map_err(mine_error)
        })
        .await?)
    }
}
