//! `proxies.*` and `routes.*` (DOC-23 §8.1, §9, (aa) to (ac); DOC-25 §3.4: same owners,
//! permissions and write-only secrets as profiles). A proxy's password and a command hop's
//! secret variables arrive in a call (redacted) and are never answered; a view lists whether
//! they are set.

use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::api::{OwnerWire, SecretRow, SshHostUser};
use super::lines::{LineInput, LineView};
use super::routes::{ProxyFields, User};
use super::table::{Ownership, StoredProfile};
use super::tree::Thing;
use super::{Access, ProfileError, ProfileService};
use crate::core::{Empty, ToolError, ToolErrorKind, ToolResult};

pub(super) const SYSTEM: &str = "routes";

pub(super) fn tool_error(e: ProfileError) -> ToolError {
    match e {
        ProfileError::Invalid { field, message } => ToolError::invalid(SYSTEM, &field, message),
        ProfileError::NotFound => {
            ToolError::not_found(SYSTEM, "route", "no such route, proxy or link")
        }
        ProfileError::Forbidden(m) => ToolError::new(ToolErrorKind::Forbidden, SYSTEM, m),
        ProfileError::Conflict(m) => ToolError::new(ToolErrorKind::Conflict, SYSTEM, m),
        ProfileError::Store(m) => ToolError::new(ToolErrorKind::Remote, SYSTEM, m),
    }
}

pub(super) fn service(s: &Option<Arc<ProfileService>>) -> Result<Arc<ProfileService>, ToolError> {
    s.clone()
        .ok_or_else(|| ToolError::new(ToolErrorKind::Remote, SYSTEM, "no profile store"))
}

pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ProfileError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, SYSTEM, e.to_string()))?
        .map_err(tool_error)
}

pub(super) fn etag_of(text: &str) -> Result<u64, ToolError> {
    text.parse()
        .map_err(|_| ToolError::invalid(SYSTEM, "etag", "the etag a read answered"))
}

pub(super) fn now() -> u64 {
    security_types::unix_now_ms()
}

pub(super) fn owner_wire(owner: &Ownership) -> OwnerWire {
    super::api::owner_wire(owner)
}

pub(super) fn users_view(users: Vec<User>) -> (Vec<SshHostUser>, u32) {
    let hidden = users.iter().filter(|u| !u.visible).count();
    (
        users
            .into_iter()
            .filter(|u| u.visible)
            .map(|u| SshHostUser {
                id: u.id,
                tool: u.tool,
                name: u.name,
            })
            .collect(),
        u32::try_from(hidden).unwrap_or(u32::MAX),
    )
}

// ---- proxies ---------------------------------------------------------------------------------

/// A saved proxy as the caller may see it: never its password.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProxyView {
    pub id: String,
    pub name: String,
    pub fields: ProxyFields,
    /// `http://…`, `https://…` or `socks5://…`.
    pub url: String,
    pub owner: OwnerWire,
    pub etag: String,
    pub created_at: String,
    pub updated_at: String,
    pub created_by: String,
    pub updated_by: String,
    /// `owner`, `edit`, `use` or `metadata`.
    pub access: String,
    /// The secrets set (none listed for `metadata` and `use`).
    pub secrets: Vec<SecretRow>,
    /// The routes that pass it and the things reached from it, as the caller sees them.
    pub used_by: Vec<SshHostUser>,
    pub used_by_hidden: u32,
    /// Its Reached from (DOC-29); none before the migration gives it one, or as metadata.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<LineView>,
}

fn proxy_view(
    s: &ProfileService,
    proxy: StoredProfile,
    access: Access,
    users: Vec<User>,
) -> Result<ProxyView, ProfileError> {
    let fields = ProxyFields::of(&proxy)?;
    let secrets = if access.may_edit() {
        s.proxy_secret_status(&proxy.id)?
            .into_iter()
            .map(SecretRow::from)
            .collect()
    } else {
        Vec::new()
    };
    let (used_by, used_by_hidden) = users_view(users);
    let line = s.line_view(
        &Thing::Proxy {
            id: proxy.id.clone(),
        },
        access,
    )?;
    Ok(ProxyView {
        line,
        url: fields.url(),
        fields,
        owner: owner_wire(&proxy.owner),
        etag: proxy.etag.to_string(),
        access: access.as_str().to_owned(),
        secrets,
        used_by,
        used_by_hidden,
        id: proxy.id,
        name: proxy.name,
        created_at: proxy.created_at,
        updated_at: proxy.updated_at,
        created_by: proxy.created_by,
        updated_by: proxy.updated_by,
    })
}

fn proxy_view_of(
    s: &ProfileService,
    p: &security_types::Principal,
    id: &str,
) -> Result<ProxyView, ProfileError> {
    let (proxy, access) = s.get_proxy(p, id)?;
    let users = s.proxy_users(p, id);
    proxy_view(s, proxy, access, users)
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProxiesOutput {
    pub proxies: Vec<ProxyView>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IdInput {
    pub id: String,
}

#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyCreateInput {
    pub name: String,
    pub owner: OwnerWire,
    pub fields: ProxyFields,
    /// The login's password (redacted; never answered).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub password: Option<String>,
    /// Its Reached from (DOC-29); left out, none is saved.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub line: Option<LineInput>,
}

impl std::fmt::Debug for ProxyCreateInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyCreateInput")
            .field("name", &self.name)
            .field("fields", &self.fields)
            .finish_non_exhaustive()
    }
}

#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyUpdateInput {
    pub id: String,
    pub etag: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub name: Option<String>,
    /// A change of any field removes the stored password unless `password` sets it again.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub fields: Option<ProxyFields>,
    /// Redacted; `null` keeps the stored one.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub password: Option<String>,
    /// Its Reached from (DOC-29); left out, it stays as it is.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub line: Option<LineInput>,
    /// The `total` of `lines.impact` the person saw: needed when the save changes the line or
    /// the address of a thing with others below it (DOC-29's impact check).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub impact_seen: Option<u32>,
}

impl std::fmt::Debug for ProxyUpdateInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyUpdateInput")
            .field("id", &self.id)
            .field("fields", &self.fields)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProxyUpdateOutput {
    pub proxy: ProxyView,
    /// Secrets removed because the proxy's address or login changed.
    pub removed_secrets: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NamedIdInput {
    pub id: String,
    /// The name, typed as the confirmation (delete) or the new one (duplicate).
    pub name: String,
}

#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ProxyImportInput {
    /// The proxy's id in the export file.
    pub source_id: String,
    pub owner: OwnerWire,
    pub name: String,
    pub fields: ProxyFields,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub password: Option<String>,
    /// Its Reached from in the file, with the things it names already imported (their new ids).
    /// A command arrives not confirmed.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub line: Option<LineInput>,
}

impl std::fmt::Debug for ProxyImportInput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyImportInput")
            .field("source_id", &self.source_id)
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProxyImportOutput {
    pub proxy: ProxyView,
    /// `false` when an earlier import of the same record made it.
    pub created: bool,
}

/// `proxies.*`: saved HTTP CONNECT and SOCKS5 proxies that routes go through (DOC-23 (ac)).
/// `None` only in the codegen router.
pub struct ProxiesApi(pub Option<Arc<ProfileService>>);

#[rpc::router(namespace = "proxies")]
impl ProxiesApi {
    /// The proxies the caller sees, with the routes that pass each.
    #[rpc::query(perm = "profiles.personal", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, _input: Empty) -> ToolResult<ProxiesOutput> {
        let s = service(&self.0)?;
        let p = ctx.principal().clone();
        Ok(blocking(move || {
            let proxies = s
                .list_proxies(&p)?
                .into_iter()
                .map(|(proxy, access, users)| proxy_view(&s, proxy, access, users))
                .collect::<Result<_, _>>()?;
            Ok(ProxiesOutput { proxies })
        })
        .await?)
    }

    #[rpc::query(perm = "profiles.personal", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: IdInput) -> ToolResult<ProxyView> {
        let s = service(&self.0)?;
        let p = ctx.principal().clone();
        Ok(blocking(move || proxy_view_of(&s, &p, &input.id)).await?)
    }

    /// A new personal (the caller's) or shared (`profiles.manage`) proxy.
    #[rpc::mutation(perm = "profiles.personal", risk = Risk::Write, redact = ["password", "line.env.value", "line.pac.password"])]
    async fn create(&self, ctx: Ctx, input: ProxyCreateInput) -> ToolResult<ProxyView> {
        let s = service(&self.0)?;
        let p = ctx.principal().clone();
        Ok(blocking(move || {
            let proxy = s.create_proxy(
                &p,
                input.owner.ownership(&p.id),
                &input.name,
                input.fields,
                input.password,
                None,
                input.line.as_ref().map(LineInput::spec).as_ref(),
                now(),
            )?;
            proxy_view_of(&s, &p, &proxy.id)
        })
        .await?)
    }

    /// Changes the parts given, at `etag`; a change of the address or the login removes the
    /// stored password unless the call sets it.
    #[rpc::mutation(perm = "profiles.personal", risk = Risk::Write, redact = ["password", "line.env.value", "line.pac.password"])]
    async fn update(&self, ctx: Ctx, input: ProxyUpdateInput) -> ToolResult<ProxyUpdateOutput> {
        let s = service(&self.0)?;
        let p = ctx.principal().clone();
        let etag = etag_of(&input.etag)?;
        Ok(blocking(move || {
            let (proxy, removed) = s.update_proxy(
                &p,
                &input.id,
                etag,
                input.name.as_deref(),
                input.fields,
                input.password,
                input.line.as_ref().map(LineInput::spec).as_ref(),
                input.impact_seen,
                now(),
            )?;
            Ok(ProxyUpdateOutput {
                proxy: proxy_view_of(&s, &p, &proxy.id)?,
                removed_secrets: removed,
            })
        })
        .await?)
    }

    /// Deletes the proxy and its password (confirmed by its name); refused while a route passes
    /// it.
    #[rpc::mutation(perm = "profiles.personal", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: NamedIdInput) -> ToolResult<Empty> {
        let s = service(&self.0)?;
        let p = ctx.principal().clone();
        blocking(move || s.delete_proxy(&p, &input.id, &input.name)).await?;
        Ok(Empty {})
    }

    /// Imports a proxy from an export file once per `sourceId`.
    #[rpc::mutation(perm = "profiles.personal", risk = Risk::Write, redact = ["password", "line.env.value", "line.pac.password"])]
    async fn import(&self, ctx: Ctx, input: ProxyImportInput) -> ToolResult<ProxyImportOutput> {
        let s = service(&self.0)?;
        let p = ctx.principal().clone();
        Ok(blocking(move || {
            let (proxy, created) = s.import_proxy(
                &p,
                &input.source_id,
                input.owner.ownership(&p.id),
                &input.name,
                input.fields,
                input.password,
                input.line.as_ref().map(LineInput::spec).as_ref(),
                now(),
            )?;
            Ok(ProxyImportOutput {
                proxy: proxy_view_of(&s, &p, &proxy.id)?,
                created,
            })
        })
        .await?)
    }
}

// ---- routes ----------------------------------------------------------------------------------

/// A variable of a command hop: a secret's value is never answered.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct EnvView {
    pub name: String,
    pub secret: bool,
    /// A plain variable's value.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub value: Option<String>,
    /// A secret's: whether a value is stored.
    pub set: bool,
}
