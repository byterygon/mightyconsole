//! The management procedures (DOC-25 §3.3.7): users and their roles, custom roles, group
//! mappings and local groups, sessions. Each carries its own `admin.*` permission (target kind
//! tenant: only an unscoped assignment grants it); `app.sessions.*` is one's own (`app.self`).
//! Every change goes through [`Management::change`]: the last-administrator rule, the store, the
//! policy in force, and the sessions of everyone who lost a permission. The router audits every
//! call (they are Write or Destructive); deletions need the destroy confirmation.
//!
//! Users are named by their principal id (`human:account:<id>`, `human:oidc:<sub>`). An OIDC user
//! exists once they have signed in; before that, an IdP group gives them roles.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::{Code, Ctx, RpcError, rpc};
use ambidex_axum::accounts::{AccountStore as _, CreateAccountError, CreatedBy, account_id_of};
use schemars::JsonSchema;
use security_types::{Scope, ScopeEntry};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::admin::ADMIN_USERNAME;
use crate::audit::{Note, list_note};
use crate::authz::catalogue::{self, TargetKind};
use crate::authz::policy::{
    Assignment, CustomRole, GroupMapping, InForce, Policy, is_group, is_role_id,
};
use crate::core::{Empty, ToolError, ToolErrorKind, ToolResult};
use crate::management::{ChangeError, Management};
use crate::store::groups::{GroupError, GroupRecord, MAX_DESCRIPTION_CHARS};

const SYSTEM: &str = "admin";

/// Users per page of `admin.users.list`.
pub const PAGE: usize = 500;

fn invalid(field: &str, message: impl Into<String>) -> ToolError {
    ToolError::invalid(SYSTEM, field, message)
}

fn not_found(resource: &str, message: impl Into<String>) -> ToolError {
    ToolError::not_found(SYSTEM, resource, message)
}

fn conflict(message: impl Into<String>) -> ToolError {
    ToolError::new(ToolErrorKind::Conflict, SYSTEM, message)
}

fn store_error(e: impl std::fmt::Display) -> ToolError {
    ToolError::new(ToolErrorKind::Remote, SYSTEM, e.to_string())
}

fn change_error(e: ChangeError) -> RpcError<ToolError> {
    match e {
        ChangeError::LastAdministrator => conflict(e.to_string()).into(),
        ChangeError::Store(e) => store_error(e).into(),
        ChangeError::Refused(e) => *e,
    }
}

/// A refusal with its own code (`ResourceExhausted`), the tool error as details.
fn with_code(code: Code, e: ToolError) -> RpcError<ToolError> {
    RpcError::new(code, e.message.clone()).with_details(e)
}

fn refused(e: impl Into<RpcError<ToolError>>) -> ChangeError {
    ChangeError::Refused(Box::new(e.into()))
}

/// A group write the store refused, as the caller's answer.
fn group_error(e: GroupError) -> ChangeError {
    match e {
        GroupError::Missing => refused(not_found("group", e.to_string())),
        // Ambidex has no AlreadyExists: an existing resource is a conflict (FailedPrecondition).
        GroupError::Exists => refused(conflict(e.to_string())),
        GroupError::Full => refused(with_code(Code::ResourceExhausted, conflict(e.to_string()))),
        GroupError::Mapped => refused(conflict(
            "a mapping names the new name already: its role would reach the members",
        )),
        GroupError::Assigned(_) => refused(conflict(e.to_string())),
        GroupError::Store(e) => ChangeError::Store(e),
    }
}

/// Runs blocking store work off the async threads.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| store_error(format!("the store task failed: {e}")))?
}

// ---- wire types ------------------------------------------------------------------------------

/// A scope on the wire: `null` (everywhere) or its entries (`profile:<id>/ns:<pattern>`, ...).
pub type ScopeWire = Option<Vec<String>>;

fn scope_to_wire(scope: &Scope) -> ScopeWire {
    scope
        .0
        .as_ref()
        .map(|entries| entries.iter().map(ToString::to_string).collect())
}

fn scope_from_wire(field: &str, scope: &ScopeWire) -> Result<Scope, ToolError> {
    match scope {
        None => Ok(Scope::everywhere()),
        Some(entries) => Ok(Scope::only(
            entries
                .iter()
                .map(|e| {
                    e.parse::<ScopeEntry>()
                        .map_err(|e| invalid(field, e.to_string()))
                })
                .collect::<Result<_, _>>()?,
        )),
    }
}

/// A role in force for a user, and how it reached them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RoleGrant {
    pub role: String,
    /// `null`: everywhere.
    pub scope: ScopeWire,
    /// `default`, `direct`, `group:<idp:…|local:…>` or `pinned`.
    pub via: String,
}

/// A permission a user holds, and where.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PermissionGrant {
    pub perm: String,
    /// Held everywhere (an unscoped assignment grants it).
    pub everywhere: bool,
    /// Otherwise, the scope entries it is held in.
    pub scope: Vec<String>,
}

/// The roles in force as the wire shows them.
pub fn role_grants(in_force: &[InForce]) -> Vec<RoleGrant> {
    in_force
        .iter()
        .map(|a| RoleGrant {
            role: a.role.clone(),
            scope: scope_to_wire(&a.scope),
            via: a.via.label(),
        })
        .collect()
}

/// The permissions those roles grant, each with where (`app.me`, for the UI to adapt).
pub fn permission_grants(policy: &Policy, in_force: &[InForce]) -> Vec<PermissionGrant> {
    let mut by_perm: BTreeMap<String, (bool, BTreeSet<String>)> = BTreeMap::new();
    for a in in_force {
        for perm in policy.role_permissions(&a.role).into_iter().flatten() {
            let entry = by_perm.entry(perm.clone()).or_default();
            match &a.scope.0 {
                None => entry.0 = true,
                Some(entries) => entry.1.extend(entries.iter().map(ToString::to_string)),
            }
        }
    }
    by_perm
        .into_iter()
        .map(|(perm, (everywhere, scope))| PermissionGrant {
            perm,
            everywhere,
            scope: if everywhere {
                Vec::new()
            } else {
                scope.into_iter().collect()
            },
        })
        .collect()
}

/// What `user`'s assignments in workspace `id` grant there (`app.me.workspaces[]`, DOC-27 OQ 18
/// (a)): the roles, scope `null` for the whole workspace, `via` `direct` or the group; and their
/// tool permissions, `everywhere` for the whole workspace. The same assignments, and the same
/// filter, as [`Policy::workspace_access`]; a workspace admin's are empty (they hold everything).
pub fn workspace_grants(
    policy: &Policy,
    user: &str,
    idp_groups: &[String],
    id: &str,
) -> (Vec<RoleGrant>, Vec<PermissionGrant>) {
    let mut roles = Vec::new();
    let mut by_perm: BTreeMap<String, (bool, BTreeSet<String>)> = BTreeMap::new();
    if policy.is_workspace_admin(user, id) {
        return (roles, Vec::new());
    }
    for a in policy.assignments_of(user, idp_groups, id) {
        if crate::authz::policy::Where::parse(&a.at).is_none() {
            continue;
        }
        let whole = a.at == "workspace";
        roles.push(RoleGrant {
            role: a.role.clone(),
            scope: (!whole).then(|| vec![a.at.clone()]),
            via: if a.who.starts_with("user:") {
                "direct".into()
            } else {
                a.who.clone()
            },
        });
        // Only a tool's own permissions act on a workspace connection (`catalogue::belongs_to`).
        let perms = policy.role_permissions(&a.role).into_iter().flatten();
        for perm in perms.filter(|p| catalogue::tool_of(p).is_some() || *p == catalogue::TERM_WRITE)
        {
            let entry = by_perm.entry(perm.clone()).or_default();
            if whole {
                entry.0 = true;
            } else {
                entry.1.insert(a.at.clone());
            }
        }
    }
    let permissions = by_perm
        .into_iter()
        .map(|(perm, (everywhere, scope))| PermissionGrant {
            perm,
            everywhere,
            scope: if everywhere {
                Vec::new()
            } else {
                scope.into_iter().collect()
            },
        })
        .collect();
    (roles, permissions)
}

/// A user as the administrator sees them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserSummary {
    /// `human:account:<id>` or `human:oidc:<sub>`.
    pub id: String,
    /// `account` or `oidc`.
    pub kind: String,
    /// A built-in account's user name.
    pub username: Option<String>,
    pub display_name: String,
    pub email: Option<String>,
    /// The IdP's groups at the last sign-in (OIDC users).
    pub groups: Vec<String>,
    /// The local groups they are a member of.
    pub local_groups: Vec<String>,
    /// Their roles in force (IdP groups as of the last sign-in).
    pub roles: Vec<RoleGrant>,
    pub disabled: bool,
    /// A built-in account locked after wrong passwords.
    pub locked: bool,
    pub totp: bool,
    /// The default administrator (cannot be deleted; its `admin` is pinned).
    pub default_admin: bool,
    pub created_ms: Option<u64>,
    pub last_seen_ms: Option<u64>,
    /// Live sessions.
    pub sessions: u32,
    /// Their personal profiles: deleting an account deletes them with their secrets (DOC-25
    /// §3.2.6).
    pub personal_profiles: u32,
}

#[derive(Debug, Clone, Default, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UsersListInput {
    /// Matches the id, user name, name or e-mail (case-insensitive).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub text: Option<String>,
    /// Holds this role (any way).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub role: Option<String>,
    /// In this group (`idp:<name>` or `local:<name>`).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub group: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub disabled: Option<bool>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub offset: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UsersListOutput {
    /// At most 500, in id order, from `offset`.
    pub users: Vec<UserSummary>,
    /// Users matching the filter.
    pub total: u32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UserIdInput {
    pub user_id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssignmentInput {
    pub role: String,
    /// `null` or left out: everywhere.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub scope: ScopeWire,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetRolesInput {
    pub user_id: String,
    /// Replaces the user's direct assignments.
    pub assignments: Vec<AssignmentInput>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateUserInput {
    pub username: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub display_name: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub roles: Option<Vec<AssignmentInput>>,
    /// Local groups to add the account to (without `local:`).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub groups: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResetPasswordInput {
    pub user_id: String,
    /// Also remove the account's TOTP and recovery codes.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub remove_totp: Option<bool>,
}

/// A one-time setup link to hand to the person (DOC-25 §3.2.6): it sets the account's password.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetupLinkOutput {
    pub user_id: String,
    pub url: String,
    pub expires_ms: u64,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteUserInput {
    pub user_id: String,
    /// The account's user name: what the person types to confirm; must match the account.
    pub username: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RoleInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    /// `member`, `viewer`, `operator`, `admin`: not editable.
    pub built_in: bool,
    pub permissions: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CataloguePermission {
    pub perm: String,
    /// `any`, `tenant` or `profile`: what a role's scope must cover for it to count.
    pub target_kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RolesListOutput {
    pub roles: Vec<RoleInfo>,
    pub catalogue: Vec<CataloguePermission>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RoleIdInput {
    /// The role id; what the person types to confirm a delete.
    pub role_id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RoleInput {
    /// `[a-z][a-z0-9-]{1,31}`, not a built-in one.
    pub id: String,
    pub name: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub description: Option<String>,
    /// From the catalogue; a role with `docker.exec` or `k8s.exec` also gets `term.write`.
    pub permissions: Vec<String>,
}

/// A group mapping on the wire.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MappingRow {
    /// `idp:<name>` or `local:<name>`.
    pub group: String,
    pub role: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub scope: ScopeWire,
    /// In `admin.groups.list`: true when it names a `local:` group that does not exist (kept from
    /// before, or pinned in the configuration). Ignored by `admin.groups.set`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub missing_group: Option<bool>,
}

/// A local group and its record (DOC-27 §3.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LocalGroup {
    /// Without `local:`.
    pub name: String,
    pub members: Vec<String>,
    pub description: Option<String>,
    /// When and by whom it was made; `null` for a group made before group records.
    pub created_ms: Option<u64>,
    pub created_by: Option<String>,
    pub updated_ms: Option<u64>,
}

/// An IdP group: a name seen in OIDC users' last sign-ins, or one with a record (DOC-27 §3.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IdpGroup {
    /// Without `idp:`.
    pub name: String,
    /// The OIDC users whose last sign-in carried it.
    pub members: Vec<String>,
    pub description: Option<String>,
    pub created_ms: Option<u64>,
    pub created_by: Option<String>,
    pub updated_ms: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupsListOutput {
    /// Send it back with `admin.groups.set`; a stale one is a conflict.
    pub etag: u64,
    pub mappings: Vec<MappingRow>,
    /// `[[auth.group_roles]]` of the configuration: read-only.
    pub pinned: Vec<MappingRow>,
    pub local_groups: Vec<LocalGroup>,
    pub idp_groups: Vec<IdpGroup>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupsSetInput {
    pub etag: u64,
    /// Replaces every editable mapping.
    pub mappings: Vec<MappingRow>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupCreateInput {
    /// Without `local:`; 1 to 256 bytes.
    pub name: String,
    /// At most 500 characters, shown only.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub description: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub members: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupUpdateInput {
    /// `local:<name>` or `idp:<name>`.
    pub group: String,
    /// A local group's new name, without `local:`; its editable mappings follow.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub new_name: Option<String>,
    /// At most 500 characters, shown only; `""` removes it. An IdP group gets a record with it.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupNameInput {
    /// The local group's name; what the person types to confirm a delete.
    pub name: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GroupMembersInput {
    pub name: String,
    /// Principal ids.
    pub members: Vec<String>,
}

/// A live login session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionRow {
    /// `ls_…`.
    pub id: String,
    pub user: String,
    /// `password`, `totp` or `oidc`.
    pub method: String,
    pub created_ms: u64,
    pub last_activity_ms: u64,
    pub idle_expires_ms: u64,
    pub absolute_expires_ms: u64,
    /// The client address it signed in from.
    pub client: Option<String>,
    /// The caller's own session.
    pub current: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionsOutput {
    pub sessions: Vec<SessionRow>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SessionIdInput {
    pub session_id: String,
}

/// One of: a session, every session of a user, or every session but the caller's.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminRevokeInput {
    #[serde(default)]
    #[ts(optional = nullable)]
    pub session_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub user_id: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub all: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RevokedOutput {
    pub revoked: u32,
}

// ---- helpers -----------------------------------------------------------------------------------

fn login_of(ctx: &Ctx) -> String {
    ambidex_axum::login_session_of(&ctx.session().id).to_owned()
}

fn session_row(s: &ambidex_axum::SessionInfo, own: &str) -> SessionRow {
    SessionRow {
        id: s.id.clone(),
        user: s.user.clone(),
        method: s.method.as_str().to_owned(),
        created_ms: s.created_ms,
        last_activity_ms: s.last_activity_ms,
        idle_expires_ms: s.idle_expires_ms,
        absolute_expires_ms: s.absolute_expires_ms,
        client: s.client.map(|c| c.to_string()),
        current: s.id == own,
    }
}

fn assignments_from(
    input: &[AssignmentInput],
    policy: &Policy,
) -> Result<Vec<Assignment>, ToolError> {
    input
        .iter()
        .enumerate()
        .map(|(i, a)| {
            if !policy.has_role(&a.role) {
                return Err(invalid(
                    &format!("assignments[{i}].role"),
                    format!("no role {:?}", a.role),
                ));
            }
            Ok(Assignment {
                role: a.role.clone(),
                scope: scope_from_wire(&format!("assignments[{i}].scope"), &a.scope)?,
            })
        })
        .collect()
}

fn mapping_row(m: &GroupMapping) -> MappingRow {
    MappingRow {
        group: m.group.clone(),
        role: m.role.clone(),
        scope: scope_to_wire(&m.scope),
        missing_group: None,
    }
}

fn kind_name(kind: TargetKind) -> &'static str {
    match kind {
        TargetKind::Any => "any",
        TargetKind::Tenant => "tenant",
        TargetKind::Profile => "profile",
        TargetKind::Workspace => "workspace",
    }
}

fn role_infos(policy: &Policy) -> Vec<RoleInfo> {
    let mut out: Vec<RoleInfo> = catalogue::BUILT_IN
        .iter()
        .map(|id| RoleInfo {
            id: (*id).to_owned(),
            name: {
                let mut c = id.chars();
                c.next()
                    .map(|f| f.to_uppercase().collect::<String>() + c.as_str())
                    .unwrap_or_default()
            },
            description: String::new(),
            built_in: true,
            permissions: policy
                .role_permissions(id)
                .into_iter()
                .flatten()
                .cloned()
                .collect(),
        })
        .collect();
    for role in &policy.parts().custom_roles {
        if catalogue::built_in(&role.id).is_some() {
            continue;
        }
        out.push(RoleInfo {
            id: role.id.clone(),
            name: role.name.clone(),
            description: role.description.clone(),
            built_in: false,
            permissions: role.permissions.iter().cloned().collect(),
        });
    }
    out
}

/// A user's principal id names an account (`Some(account id)`) or an OIDC user (`None`).
fn account_of(user: &str) -> Option<&str> {
    account_id_of(user)
}

// ---- the procedures -------------------------------------------------------------------------

/// `admin.users.*`, `admin.roles.*`, `admin.groups.*`, `admin.sessions.*`.
pub struct AdminApi(pub Option<Arc<Management>>);

/// `app.sessions.*`: one's own sessions.
pub struct OwnSessionsApi(pub Option<Arc<Management>>);

fn the(m: &Option<Arc<Management>>) -> Result<&Arc<Management>, ToolError> {
    m.as_ref().ok_or_else(|| {
        ToolError::new(
            ToolErrorKind::Remote,
            SYSTEM,
            "user management is not available on this server",
        )
    })
}

impl AdminApi {
    /// Every user (accounts and OIDC users), as summaries under `policy`.
    async fn summaries(&self, m: &Arc<Management>) -> Result<Vec<UserSummary>, ToolError> {
        let store = Arc::clone(&m.store);
        let (accounts, oidc, personal) = blocking(move || {
            Ok((
                store.accounts().map_err(|e| store_error(e.0))?,
                store.oidc_users().map_err(|e| store_error(e.0))?,
                store
                    .personal_profile_counts()
                    .map_err(|e| store_error(e.to_string()))?,
            ))
        })
        .await?;
        let personal_profiles = |user: &str| personal.get(user).copied().unwrap_or(0);
        let policy = m.policy.current();
        let live = m.sessions.list();
        let sessions = |user: &str| live.iter().filter(|s| s.user == user).count() as u32;
        let now = security_types::unix_now_ms();
        let mut out = Vec::new();
        for a in accounts {
            let id = a.principal_id();
            out.push(UserSummary {
                kind: "account".into(),
                username: Some(a.username.clone()),
                display_name: a.display_name.clone(),
                email: None,
                groups: Vec::new(),
                local_groups: policy
                    .local_groups_of(&id)
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
                roles: role_grants(&policy.in_force(&id, &[])),
                disabled: a.disabled || policy.is_disabled(&id),
                locked: a.locked_until_ms.is_some_and(|until| until > now),
                totp: a.totp.is_some(),
                default_admin: policy.parts().default_admin.as_deref() == Some(id.as_str()),
                created_ms: Some(a.created_ms),
                last_seen_ms: a.last_seen_ms,
                sessions: sessions(&id),
                personal_profiles: personal_profiles(&id),
                id,
            });
        }
        for u in oidc {
            out.push(UserSummary {
                kind: "oidc".into(),
                username: None,
                display_name: u.display_name.clone(),
                email: u.email.clone(),
                local_groups: policy
                    .local_groups_of(&u.id)
                    .into_iter()
                    .map(str::to_owned)
                    .collect(),
                roles: role_grants(&policy.in_force(&u.id, &u.groups)),
                groups: u.groups.clone(),
                disabled: u.disabled || policy.is_disabled(&u.id),
                locked: false,
                totp: false,
                default_admin: false,
                created_ms: Some(u.first_seen_ms),
                last_seen_ms: Some(u.last_seen_ms),
                sessions: sessions(&u.id),
                personal_profiles: personal_profiles(&u.id),
                id: u.id,
            });
        }
        out.sort_by(|a, b| a.id.cmp(&b.id));
        Ok(out)
    }

    async fn user(&self, m: &Arc<Management>, user_id: &str) -> Result<UserSummary, ToolError> {
        self.summaries(m)
            .await?
            .into_iter()
            .find(|u| u.id == user_id)
            .ok_or_else(|| not_found("user", format!("no user {user_id:?}")))
    }

    /// Disables or enables a user (account or OIDC user).
    async fn set_disabled(&self, ctx: &Ctx, user_id: &str, disabled: bool) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        self.user(m, user_id).await?;
        let by = ctx.principal().id.clone();
        let user = user_id.to_owned();
        let store_user = user.clone();
        m.change(
            &by,
            |p| {
                if disabled {
                    p.disabled.insert(user.clone());
                } else {
                    p.disabled.remove(&user);
                }
            },
            move |store| {
                let found = match account_of(&store_user) {
                    Some(id) => store
                        .update_account(id, |a| a.disabled = disabled)
                        .map_err(|e| e.0)?,
                    None => store
                        .update_oidc_user(&store_user, |u| u.disabled = disabled)
                        .map_err(|e| e.0)?,
                };
                found.ok_or_else(|| "the user is gone".to_owned())
            },
        )
        .await
        .map_err(change_error)?;
        if disabled {
            m.sessions.revoke_user(user_id, Some(&by));
        }
        Ok(Empty {})
    }
}

#[rpc::router(namespace = "admin.users")]
impl AdminApi {
    /// Users, accounts and OIDC users alike, with their roles in force; paged by 500, filtered by
    /// text, role, group and disabled.
    #[rpc::query(perm = "admin.users.read", risk = Risk::Read)]
    async fn list(&self, _ctx: Ctx, input: UsersListInput) -> ToolResult<UsersListOutput> {
        let m = the(&self.0)?;
        let text = input.text.as_deref().map(str::to_lowercase);
        let users: Vec<UserSummary> = self
            .summaries(m)
            .await?
            .into_iter()
            .filter(|u| {
                text.as_deref().is_none_or(|t| {
                    [
                        Some(&u.id),
                        u.username.as_ref(),
                        Some(&u.display_name),
                        u.email.as_ref(),
                    ]
                    .into_iter()
                    .flatten()
                    .any(|f| f.to_lowercase().contains(t))
                })
            })
            .filter(|u| {
                input
                    .role
                    .as_deref()
                    .is_none_or(|r| u.roles.iter().any(|g| g.role == r))
            })
            .filter(|u| {
                input.group.as_deref().is_none_or(|g| {
                    if let Some(name) = g.strip_prefix("idp:") {
                        u.groups.iter().any(|x| x == name)
                    } else if let Some(name) = g.strip_prefix("local:") {
                        u.local_groups.iter().any(|x| x == name)
                    } else {
                        false
                    }
                })
            })
            .filter(|u| input.disabled.is_none_or(|d| u.disabled == d))
            .collect();
        let total = users.len() as u32;
        let offset = input.offset.unwrap_or(0) as usize;
        Ok(UsersListOutput {
            users: users.into_iter().skip(offset).take(PAGE).collect(),
            total,
        })
    }

    /// One user.
    #[rpc::query(perm = "admin.users.read", risk = Risk::Read)]
    async fn get(&self, _ctx: Ctx, input: UserIdInput) -> ToolResult<UserSummary> {
        let m = the(&self.0)?;
        Ok(self.user(m, &input.user_id).await?)
    }

    /// Replaces the user's direct assignments (the default administrator's own `admin` is pinned
    /// and stays). Refused when it would remove the last administrator; ends the user's sessions
    /// when they lose a permission.
    #[rpc::mutation(name = "setRoles", perm = "admin.users.write", risk = Risk::Write)]
    async fn set_roles(&self, ctx: Ctx, input: SetRolesInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        self.user(m, &input.user_id).await?;
        let assignments = assignments_from(&input.assignments, &m.policy.current())?;
        let user = input.user_id.clone();
        let stored = assignments.clone();
        m.change(
            &ctx.principal().id,
            |p| {
                if assignments.is_empty() {
                    p.direct.remove(&user);
                } else {
                    p.direct.insert(user.clone(), assignments);
                }
            },
            move |store| {
                store
                    .set_assignments(&input.user_id, &stored)
                    .map_err(|e| e.0)
            },
        )
        .await
        .map_err(change_error)?;
        Ok(Empty {})
    }

    /// Disables a user: their sessions end and they cannot sign in. The last administrator
    /// cannot be disabled.
    #[rpc::mutation(perm = "admin.users.write", risk = Risk::Write)]
    async fn disable(&self, ctx: Ctx, input: UserIdInput) -> ToolResult<Empty> {
        self.set_disabled(&ctx, &input.user_id, true).await
    }

    #[rpc::mutation(perm = "admin.users.write", risk = Risk::Write)]
    async fn enable(&self, ctx: Ctx, input: UserIdInput) -> ToolResult<Empty> {
        self.set_disabled(&ctx, &input.user_id, false).await
    }

    /// Makes a built-in account with no password, its roles and local groups, and answers a
    /// one-time setup link that sets the password (DOC-25 §3.2.6).
    #[rpc::mutation(perm = "admin.users.write", risk = Risk::Write)]
    async fn create(&self, ctx: Ctx, input: CreateUserInput) -> ToolResult<SetupLinkOutput> {
        let m = the(&self.0)?;
        let accounts = m.accounts.as_ref().ok_or_else(|| {
            invalid(
                "username",
                "built-in accounts are turned off on this server",
            )
        })?;
        let policy = m.policy.current();
        let assignments = assignments_from(input.roles.as_deref().unwrap_or_default(), &policy)?;
        let groups: Vec<String> = input.groups.clone().unwrap_or_default();
        for g in &groups {
            if !policy.parts().local_groups.contains_key(g) {
                return Err(invalid("groups", format!("no local group {g:?}")).into());
            }
        }
        let by = ctx.principal().id.clone();
        let account = accounts
            .create_account(
                &input.username,
                input.display_name.as_deref(),
                None,
                false,
                CreatedBy::Administrator(by.clone()),
            )
            .await
            .map_err(|e| match e {
                CreateAccountError::InvalidUsername => {
                    invalid("username", "3 to 64 characters of a-z 0-9 . _ -")
                }
                CreateAccountError::InvalidDisplayName => {
                    invalid("displayName", "1 to 128 printable characters")
                }
                CreateAccountError::UsernameTaken => invalid("username", "this user name is taken"),
                other => store_error(format!("{other:?}")),
            })?;
        let user = account.principal_id();
        if !groups.is_empty() {
            // The local groups it joins (DOC-27 §3.5), as a count like a sign-in's.
            m.notes
                .add(&ctx, vec![("groups", groups.len().to_string())]);
        }
        if !assignments.is_empty() || !groups.is_empty() {
            let (u, a, g) = (user.clone(), assignments.clone(), groups.clone());
            let (su, sa, sg) = (user.clone(), assignments, groups);
            m.change(
                &by,
                move |p| {
                    if !a.is_empty() {
                        p.direct.insert(u.clone(), a);
                    }
                    for name in g {
                        if let Some(members) = p.local_groups.get_mut(&name) {
                            members.insert(u.clone());
                        }
                    }
                },
                move |store| {
                    if !sa.is_empty() {
                        store.set_assignments(&su, &sa).map_err(|e| e.0)?;
                    }
                    let now = security_types::unix_now_ms();
                    for name in sg {
                        store
                            .update_group(&format!("local:{name}"), now, None, |r| {
                                r.members.insert(su.clone())
                            })
                            .map_err(|e| e.to_string())?;
                    }
                    Ok(())
                },
            )
            .await
            .map_err(change_error)?;
        }
        let link = accounts
            .create_setup_link(&account.id)
            .await
            .map_err(|e| store_error(e.0))?;
        Ok(SetupLinkOutput {
            user_id: user,
            url: link.url.to_string(),
            expires_ms: link.expires_ms,
        })
    }

    /// Answers a one-time setup link that sets a new password for a built-in account; ends its
    /// sessions; with `removeTotp`, also removes its second factor.
    #[rpc::mutation(name = "resetPassword", perm = "admin.users.write", risk = Risk::Write)]
    async fn reset_password(
        &self,
        ctx: Ctx,
        input: ResetPasswordInput,
    ) -> ToolResult<SetupLinkOutput> {
        let m = the(&self.0)?;
        let accounts = m
            .accounts
            .as_ref()
            .ok_or_else(|| invalid("userId", "built-in accounts are turned off on this server"))?;
        let id = account_of(&input.user_id)
            .ok_or_else(|| invalid("userId", "only a built-in account has a password"))?;
        accounts
            .store()
            .by_id(id)
            .await
            .map_err(|e| store_error(e.0))?
            .ok_or_else(|| not_found("user", format!("no user {:?}", input.user_id)))?;
        if input.remove_totp.unwrap_or(false) {
            accounts
                .clear_totp(id)
                .await
                .map_err(|e| store_error(e.0))?;
        }
        let link = accounts
            .create_setup_link(id)
            .await
            .map_err(|e| store_error(e.0))?;
        m.sessions
            .revoke_user(&input.user_id, Some(&ctx.principal().id));
        Ok(SetupLinkOutput {
            user_id: input.user_id,
            url: link.url.to_string(),
            expires_ms: link.expires_ms,
        })
    }

    /// Ends a built-in account's lockout.
    #[rpc::mutation(perm = "admin.users.write", risk = Risk::Write)]
    async fn unlock(&self, _ctx: Ctx, input: UserIdInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let accounts = m
            .accounts
            .as_ref()
            .ok_or_else(|| invalid("userId", "built-in accounts are turned off on this server"))?;
        let id = account_of(&input.user_id)
            .ok_or_else(|| invalid("userId", "only a built-in account is locked"))?;
        accounts.unlock(id).await.map_err(|e| store_error(e.0))?;
        Ok(Empty {})
    }

    /// Deletes a built-in account, its assignments and group memberships, and with the account
    /// (one transaction) its personal profiles and their secrets and everything else it owned
    /// alone (DOC-25 §3.2.6, [`crate::profiles::forget`]); an OIDC user is disabled instead. The
    /// default administrator and the last administrator cannot be deleted. Needs the destroy
    /// confirmation: the phrase is the user name.
    #[rpc::mutation(perm = "admin.users.write", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: DeleteUserInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let user = self.user(m, &input.user_id).await?;
        if user.kind != "account" {
            return Err(invalid("userId", "an OIDC user is disabled, not deleted").into());
        }
        if user.username.as_deref() != Some(input.username.as_str()) {
            return Err(invalid("username", "this is not the account's user name").into());
        }
        if user.default_admin || input.username == ADMIN_USERNAME {
            return Err(conflict("the default administrator cannot be deleted").into());
        }
        let by = ctx.principal().id.clone();
        let id = input.user_id.clone();
        let store_id = id.clone();
        let forgotten = m
            .change(
                &by,
                |p| {
                    p.direct.remove(&id);
                    p.disabled.remove(&id);
                    for members in p.local_groups.values_mut() {
                        members.remove(&id);
                    }
                    // Their workspace seats and assignments go with the account.
                    let who = format!("user:{id}");
                    for w in p.workspaces.values_mut() {
                        w.admins.remove(&id);
                        w.assignments.retain(|a| a.who != who);
                    }
                },
                move |store| {
                    store
                        .remove_member_everywhere(&store_id, security_types::unix_now_ms())
                        .map_err(|e| e.0)?;
                    store
                        .forget_in_workspaces(&store_id, security_types::unix_now_ms())
                        .map_err(|e| e.0)?;
                    store.set_assignments(&store_id, &[]).map_err(|e| e.0)?;
                    let account = account_of(&store_id).unwrap_or_default();
                    store
                        .delete_account(account, security_types::unix_now_ms())
                        .map_err(|e| e.0)
                },
            )
            .await
            .map_err(change_error)?;
        m.sessions.revoke_user(&input.user_id, Some(&by));
        if let Some(gone) = forgotten {
            let mut notes = Vec::new();
            count_note(&mut notes, "profiles", gone.profiles);
            count_note(&mut notes, "things", gone.things);
            count_note(&mut notes, "secrets", gone.secrets);
            count_note(&mut notes, "rows", gone.rows);
            m.notes.add(&ctx, notes);
        }
        Ok(Empty {})
    }
}

/// `admin.roles.*`.
pub struct AdminRolesApi(pub Option<Arc<Management>>);

fn custom_role(input: &RoleInput) -> Result<CustomRole, ToolError> {
    if !is_role_id(&input.id) {
        return Err(invalid("id", "a role id is [a-z][a-z0-9-]{1,31}"));
    }
    if catalogue::built_in(&input.id).is_some() {
        return Err(invalid("id", "the built-in roles cannot be edited"));
    }
    let name = input.name.trim();
    if name.is_empty() || name.chars().count() > 128 {
        return Err(invalid("name", "1 to 128 characters"));
    }
    let mut permissions = BTreeSet::new();
    for p in &input.permissions {
        if catalogue::HOOK_ONLY.contains(&p.as_str()) {
            return Err(invalid(
                "permissions",
                format!("{p:?} comes with a workspace's record, never through a role"),
            ));
        }
        if !catalogue::role_may_hold(p) {
            return Err(invalid(
                "permissions",
                format!("{p:?} is not in the catalogue"),
            ));
        }
        permissions.insert(p.clone());
    }
    if permissions.contains("docker.exec") || permissions.contains("k8s.exec") {
        permissions.insert(catalogue::TERM_WRITE.to_owned());
    }
    Ok(CustomRole {
        id: input.id.clone(),
        name: name.to_owned(),
        description: input.description.clone().unwrap_or_default(),
        permissions,
    })
}

#[rpc::router(namespace = "admin.roles")]
impl AdminRolesApi {
    /// The built-in and custom roles, with the permission catalogue.
    #[rpc::query(perm = "admin.users.read", risk = Risk::Read)]
    async fn list(&self, _ctx: Ctx, _input: Empty) -> ToolResult<RolesListOutput> {
        let m = the(&self.0)?;
        let policy = m.policy.current();
        Ok(RolesListOutput {
            roles: role_infos(&policy),
            catalogue: catalogue::all()
                .into_iter()
                .filter(|p| catalogue::role_may_hold(p))
                .map(|perm| CataloguePermission {
                    target_kind: kind_name(
                        catalogue::target_kind(&perm).unwrap_or(TargetKind::Tenant),
                    )
                    .to_owned(),
                    perm,
                })
                .collect(),
        })
    }

    #[rpc::query(perm = "admin.users.read", risk = Risk::Read)]
    async fn get(&self, _ctx: Ctx, input: RoleIdInput) -> ToolResult<RoleInfo> {
        let m = the(&self.0)?;
        Ok(role_infos(&m.policy.current())
            .into_iter()
            .find(|r| r.id == input.role_id)
            .ok_or_else(|| not_found("role", format!("no role {:?}", input.role_id)))?)
    }

    /// A new custom role.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Write)]
    async fn create(&self, ctx: Ctx, input: RoleInput) -> ToolResult<RoleInfo> {
        let m = the(&self.0)?;
        let role = custom_role(&input)?;
        if m.policy.current().has_role(&role.id) {
            return Err(invalid("id", "a role with this id exists").into());
        }
        let (r, stored) = (role.clone(), role.clone());
        m.change(
            &ctx.principal().id,
            move |p| p.custom_roles.push(r),
            move |store| store.put_role(&stored).map_err(|e| e.0),
        )
        .await
        .map_err(change_error)?;
        Ok(role_infos(&m.policy.current())
            .into_iter()
            .find(|r| r.id == role.id)
            .expect("just made"))
    }

    /// Changes a custom role; everyone who loses a permission by it is signed out.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Write)]
    async fn update(&self, ctx: Ctx, input: RoleInput) -> ToolResult<RoleInfo> {
        let m = the(&self.0)?;
        let role = custom_role(&input)?;
        if !m
            .policy
            .current()
            .parts()
            .custom_roles
            .iter()
            .any(|r| r.id == role.id)
        {
            return Err(not_found("role", format!("no custom role {:?}", role.id)).into());
        }
        let (r, stored) = (role.clone(), role.clone());
        m.change(
            &ctx.principal().id,
            move |p| {
                for existing in &mut p.custom_roles {
                    if existing.id == r.id {
                        *existing = r.clone();
                    }
                }
            },
            move |store| store.put_role(&stored).map_err(|e| e.0),
        )
        .await
        .map_err(change_error)?;
        Ok(role_infos(&m.policy.current())
            .into_iter()
            .find(|r| r.id == role.id)
            .expect("just changed"))
    }

    /// Deletes a custom role; refused while it is assigned or mapped. Needs the destroy
    /// confirmation: the phrase is the role id.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: RoleIdInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let policy = m.policy.current();
        let parts = policy.parts();
        if !parts.custom_roles.iter().any(|r| r.id == input.role_id) {
            return Err(not_found("role", format!("no custom role {:?}", input.role_id)).into());
        }
        let assigned = parts
            .direct
            .values()
            .flatten()
            .any(|a| a.role == input.role_id);
        let mapped = parts
            .mappings
            .iter()
            .chain(&parts.pinned)
            .any(|g| g.role == input.role_id);
        if assigned || mapped || parts.default_role.as_deref() == Some(input.role_id.as_str()) {
            return Err(conflict("the role is assigned or mapped; remove those first").into());
        }
        let (id, stored) = (input.role_id.clone(), input.role_id.clone());
        m.change(
            &ctx.principal().id,
            move |p| p.custom_roles.retain(|r| r.id != id),
            move |store| store.delete_role(&stored).map(|_| ()).map_err(|e| e.0),
        )
        .await
        .map_err(change_error)?;
        Ok(Empty {})
    }
}

/// `admin.groups.*`: group mappings, local groups and group records (DOC-25 §3.3.5, DOC-27 §3.4).
///
/// Every refusal that depends on the policy (the group exists, a pinned mapping names it, a
/// mapping names the new name) is checked inside [`Management::try_change`], under the lock and
/// against the policy in force, and the store checks the record's side again in its transaction.
/// Each call leaves its audit detail (DOC-27 §3.5) in [`Management::notes`]: `group`, and as they
/// apply `new_name`, the counts `members_added`, `members_removed`, `mappings_added`,
/// `mappings_removed`, and `groups` (the count of groups whose mappings `set` changed).
/// Descriptions are never recorded.
pub struct AdminGroupsApi(pub Option<Arc<Management>>);

fn local_group_name(field: &str, name: &str) -> Result<String, ToolError> {
    if is_group(&format!("local:{name}")) {
        Ok(name.to_owned())
    } else {
        Err(invalid(
            field,
            "a group name is 1 to 256 bytes, no control characters",
        ))
    }
}

/// A description given to a call: `None` leaves it, `Some(None)` removes it (`""`).
fn description_of(field: &str, text: Option<&str>) -> Result<Option<Option<String>>, ToolError> {
    match text {
        None => Ok(None),
        Some("") => Ok(Some(None)),
        Some(t) if t.chars().count() > MAX_DESCRIPTION_CHARS => Err(invalid(
            field,
            format!("at most {MAX_DESCRIPTION_CHARS} characters"),
        )),
        Some(t) => Ok(Some(Some(t.to_owned()))),
    }
}

fn pinned_refusal() -> ChangeError {
    refused(conflict(
        "a pinned mapping of the configuration ([[auth.group_roles]]) names this group: change \
         the configuration first",
    ))
}

/// Adds `key` with a count, when there is something to count.
fn count_note(notes: &mut Vec<Note>, key: &'static str, n: usize) {
    if n > 0 {
        notes.push((key, n.to_string()));
    }
}

/// A mapping as the audit detail names it (DOC-27 OQ 15): `group → role @ scope`.
fn mapping_entry(m: &GroupMapping) -> String {
    let scope = match scope_to_wire(&m.scope) {
        None => "everywhere".to_owned(),
        Some(entries) => entries.join(" "),
    };
    format!("{} → {} @ {scope}", m.group, m.role)
}

/// The mappings a change added and removed, as `mappings_added` / `mappings_removed` lists.
fn mapping_notes(notes: &mut Vec<Note>, added: &[GroupMapping], removed: &[GroupMapping]) {
    list_note(
        notes,
        "mappings_added",
        "mappings_added_count",
        added.iter().map(mapping_entry),
    );
    list_note(
        notes,
        "mappings_removed",
        "mappings_removed_count",
        removed.iter().map(mapping_entry),
    );
}

impl AdminGroupsApi {
    /// Checks that every member is a known user.
    async fn known_users(&self, m: &Arc<Management>, members: &[String]) -> Result<(), ToolError> {
        let store = Arc::clone(&m.store);
        let members = members.to_vec();
        blocking(move || {
            for id in &members {
                let known = match account_of(id) {
                    Some(a) => store.account(a).map_err(|e| store_error(e.0))?.is_some(),
                    None => store.oidc_user(id).map_err(|e| store_error(e.0))?.is_some(),
                };
                if !known {
                    return Err(invalid(
                        "members",
                        format!("no user {id:?} (an OIDC user exists once they signed in)"),
                    ));
                }
            }
            Ok(())
        })
        .await
    }

    /// Adds (`add`) or removes `members` of the local group `name`.
    async fn set_members(
        &self,
        m: &Arc<Management>,
        by: &str,
        name: &str,
        add: bool,
        members: BTreeSet<String>,
        notes: &mut Vec<Note>,
    ) -> ToolResult<Empty> {
        let name = local_group_name("name", name)?;
        let group = format!("local:{name}");
        notes.push(("group", group.clone()));
        let mut changed = Vec::new();
        let stored = members.clone();
        m.try_change(
            by,
            |p| {
                let Some(current) = p.local_groups.get_mut(&name) else {
                    return Err(group_error(GroupError::Missing));
                };
                for id in &members {
                    if if add {
                        current.insert(id.clone())
                    } else {
                        current.remove(id)
                    } {
                        changed.push(id.clone());
                    }
                }
                Ok(())
            },
            |store| {
                store
                    .update_group(&group, security_types::unix_now_ms(), None, |r| {
                        if add {
                            r.members.extend(stored);
                        } else {
                            r.members.retain(|id| !stored.contains(id));
                        }
                    })
                    .map_err(group_error)
            },
        )
        .await
        .map_err(change_error)?;
        let (key, count) = if add {
            ("members_added", "members_added_count")
        } else {
            ("members_removed", "members_removed_count")
        };
        list_note(notes, key, count, changed);
        Ok(Empty {})
    }

    async fn set_mappings(
        &self,
        m: &Arc<Management>,
        by: &str,
        input: GroupsSetInput,
        notes: &mut Vec<Note>,
    ) -> ToolResult<()> {
        let policy = m.policy.current();
        let mut mappings = Vec::new();
        for (i, row) in input.mappings.iter().enumerate() {
            if !is_group(&row.group) {
                return Err(invalid(
                    &format!("mappings[{i}].group"),
                    "idp:<name> or local:<name>",
                )
                .into());
            }
            if !policy.has_role(&row.role) {
                return Err(invalid(
                    &format!("mappings[{i}].role"),
                    format!("no role {:?}", row.role),
                )
                .into());
            }
            mappings.push(GroupMapping {
                group: row.group.clone(),
                role: row.role.clone(),
                scope: scope_from_wire(&format!("mappings[{i}].scope"), &row.scope)?,
            });
        }
        let (stored, etag) = (mappings.clone(), input.etag);
        let mut delta = (Vec::new(), Vec::new(), BTreeSet::new());
        m.try_change(
            by,
            |p| {
                // A mapping of a local group that does not exist would hand its role to whoever
                // is given that name later; one stored before (DOC-27 §3.4) may stay.
                for (i, mapping) in mappings.iter().enumerate() {
                    if let Some(name) = mapping.group.strip_prefix("local:")
                        && !p.local_groups.contains_key(name)
                        && !p.mappings.contains(mapping)
                    {
                        return Err(refused(invalid(
                            &format!("mappings[{i}].group"),
                            format!("there is no local group {name:?}: create it first"),
                        )));
                    }
                }
                for added in mappings.iter().filter(|x| !p.mappings.contains(x)) {
                    delta.0.push(added.clone());
                    delta.2.insert(added.group.clone());
                }
                for removed in p.mappings.iter().filter(|x| !mappings.contains(x)) {
                    delta.1.push(removed.clone());
                    delta.2.insert(removed.group.clone());
                }
                p.mappings = mappings;
                Ok(())
            },
            move |store| match store.set_mappings(etag, &stored).map_err(|e| e.0)? {
                Some(next) => Ok(next),
                None => Err(refused(conflict(
                    "the mappings changed since they were read; read them again",
                ))),
            },
        )
        .await
        .map_err(change_error)?;
        let (added, removed, groups) = delta;
        if let [only] = groups.iter().collect::<Vec<_>>()[..] {
            notes.push(("group", only.clone()));
        }
        count_note(notes, "groups", groups.len());
        mapping_notes(notes, &added, &removed);
        Ok(())
    }

    async fn create_group(
        &self,
        m: &Arc<Management>,
        by: &str,
        input: GroupCreateInput,
        notes: &mut Vec<Note>,
    ) -> ToolResult<Empty> {
        let name = local_group_name("name", &input.name)?;
        let group = format!("local:{name}");
        notes.push(("group", group.clone()));
        let description = description_of("description", input.description.as_deref())?.flatten();
        let members: BTreeSet<String> = input.members.unwrap_or_default().into_iter().collect();
        self.known_users(m, &members.iter().cloned().collect::<Vec<_>>())
            .await?;
        let now = security_types::unix_now_ms();
        let record = GroupRecord {
            members: members.clone(),
            description,
            created_ms: Some(now),
            created_by: Some(by.to_owned()),
            updated_ms: Some(now),
            ..GroupRecord::default()
        };
        let added: Vec<String> = members.iter().cloned().collect();
        m.try_change(
            by,
            |p| {
                if p.local_groups.contains_key(&name) {
                    return Err(group_error(GroupError::Exists));
                }
                p.local_groups.insert(name, members);
                Ok(())
            },
            |store| {
                store
                    .create_group(&group, &record, now)
                    .map_err(group_error)
            },
        )
        .await
        .map_err(change_error)?;
        list_note(notes, "members_added", "members_added_count", added);
        Ok(Empty {})
    }

    async fn update_group(
        &self,
        m: &Arc<Management>,
        by: &str,
        input: GroupUpdateInput,
        notes: &mut Vec<Note>,
    ) -> ToolResult<Empty> {
        if !is_group(&input.group) {
            return Err(invalid("group", "idp:<name> or local:<name>").into());
        }
        let group = input.group;
        notes.push(("group", group.clone()));
        let description = description_of("description", input.description.as_deref())?;
        let new = match &input.new_name {
            None => None,
            Some(_) if !group.starts_with("local:") => {
                return Err(invalid(
                    "newName",
                    "only a local group is renamed: an IdP group's name is the IdP's",
                )
                .into());
            }
            Some(n) => Some(format!("local:{}", local_group_name("newName", n)?))
                .filter(|new| *new != group),
        };
        let now = security_types::unix_now_ms();
        let describing = description.is_some();
        let describe = move |r: &mut GroupRecord| {
            if let Some(d) = description {
                r.description = d;
            }
        };
        if let Some(new) = new {
            notes.push(("new_name", new.clone()));
            let old_name = group.strip_prefix("local:").unwrap_or_default().to_owned();
            let new_name = new.strip_prefix("local:").unwrap_or_default().to_owned();
            let mut moved = Vec::new();
            m.try_change(
                by,
                |p| {
                    if !p.local_groups.contains_key(&old_name) {
                        return Err(group_error(GroupError::Missing));
                    }
                    if p.pinned.iter().any(|x| x.group == group) {
                        return Err(pinned_refusal());
                    }
                    if p.local_groups.contains_key(&new_name) {
                        return Err(group_error(GroupError::Exists));
                    }
                    // A mapping of the new name, pinned (`local:ops` → admin with no group
                    // `ops`) or editable, would silently reach the members.
                    if p.mappings.iter().chain(&p.pinned).any(|x| x.group == new) {
                        return Err(group_error(GroupError::Mapped));
                    }
                    let members = p.local_groups.remove(&old_name).unwrap_or_default();
                    p.local_groups.insert(new_name, members);
                    for x in p.mappings.iter_mut().filter(|x| x.group == group) {
                        let before = x.clone();
                        x.group = new.clone();
                        moved.push((before, x.clone()));
                    }
                    // Workspace assignments naming the group follow (DOC-27 OQ 3).
                    let (from, to) = (format!("group:{group}"), format!("group:{new}"));
                    for w in p.workspaces.values_mut() {
                        for a in w.assignments.iter_mut().filter(|a| a.who == from) {
                            a.who = to.clone();
                        }
                    }
                    Ok(())
                },
                |store| {
                    store
                        .rename_group(&group, &new, now, describe)
                        .map_err(group_error)
                },
            )
            .await
            .map_err(change_error)?;
            let (removed, added): (Vec<_>, Vec<_>) = moved.into_iter().unzip();
            mapping_notes(notes, &added, &removed);
            return Ok(Empty {});
        }
        if !describing {
            return Ok(Empty {});
        }
        // An IdP group gets its record with its first description.
        let made = group.starts_with("idp:").then(|| GroupRecord {
            created_ms: Some(now),
            created_by: Some(by.to_owned()),
            ..GroupRecord::default()
        });
        m.try_change(
            by,
            |p| match group.strip_prefix("local:") {
                Some(name) if !p.local_groups.contains_key(name) => {
                    Err(group_error(GroupError::Missing))
                }
                _ => Ok(()),
            },
            |store| {
                store
                    .update_group(&group, now, made, describe)
                    .map_err(group_error)
            },
        )
        .await
        .map_err(change_error)?;
        Ok(Empty {})
    }

    async fn delete_group(
        &self,
        m: &Arc<Management>,
        by: &str,
        input: GroupNameInput,
        notes: &mut Vec<Note>,
    ) -> ToolResult<Empty> {
        let name = local_group_name("name", &input.name)?;
        let group = format!("local:{name}");
        notes.push(("group", group.clone()));
        let (mut members, mut mappings) = (Vec::new(), Vec::new());
        m.try_change(
            by,
            |p| {
                let Some(current) = p.local_groups.get(&name) else {
                    return Err(group_error(GroupError::Missing));
                };
                if p.pinned.iter().any(|x| x.group == group) {
                    return Err(pinned_refusal());
                }
                // DOC-27 OQ 2: never while a workspace assignment names it.
                let who = format!("group:{group}");
                let named: Vec<String> = p
                    .workspaces
                    .values()
                    .filter(|w| w.assignments.iter().any(|a| a.who == who))
                    .map(|w| w.name.clone())
                    .collect();
                if !named.is_empty() {
                    return Err(group_error(GroupError::Assigned(named)));
                }
                members = current.iter().cloned().collect();
                p.local_groups.remove(&name);
                mappings = p
                    .mappings
                    .iter()
                    .filter(|x| x.group == group)
                    .cloned()
                    .collect();
                p.mappings.retain(|x| x.group != group);
                Ok(())
            },
            |store| {
                store
                    .delete_group(&group, security_types::unix_now_ms())
                    .map(|_| ())
                    .map_err(group_error)
            },
        )
        .await
        .map_err(change_error)?;
        list_note(notes, "members_removed", "members_removed_count", members);
        mapping_notes(notes, &[], &mappings);
        Ok(Empty {})
    }
}

#[rpc::router(namespace = "admin.groups")]
impl AdminGroupsApi {
    /// The editable mappings with their etag (a mapping of a `local:` group that does not exist is
    /// flagged `missingGroup`), the pinned ones, the local groups with their records, and the IdP
    /// groups: the names seen in OIDC users' last sign-ins, with who had them, and those with a
    /// record.
    #[rpc::query(perm = "admin.users.read", risk = Risk::Read)]
    async fn list(&self, _ctx: Ctx, _input: Empty) -> ToolResult<GroupsListOutput> {
        let m = the(&self.0)?;
        let store = Arc::clone(&m.store);
        let (stored, records, users) = blocking(move || {
            let e = |e: ambidex_axum::accounts::StoreError| store_error(e.0);
            Ok((
                store.mappings().map_err(e)?,
                store.group_records().map_err(e)?,
                store.oidc_users().map_err(e)?,
            ))
        })
        .await?;
        let policy = m.policy.current();
        let row = |mapping: &GroupMapping| MappingRow {
            missing_group: (mapping.group.starts_with("local:")
                && !records.contains_key(&mapping.group))
            .then_some(true),
            ..mapping_row(mapping)
        };
        let mut idp: BTreeMap<String, (Vec<String>, Option<&GroupRecord>)> = BTreeMap::new();
        for user in &users {
            for name in &user.groups {
                idp.entry(name.clone()).or_default().0.push(user.id.clone());
            }
        }
        let mut local_groups = Vec::new();
        for (group, record) in &records {
            if let Some(name) = group.strip_prefix("idp:") {
                idp.entry(name.to_owned()).or_default().1 = Some(record);
            } else if let Some(name) = group.strip_prefix("local:") {
                local_groups.push(LocalGroup {
                    name: name.to_owned(),
                    members: record.members.iter().cloned().collect(),
                    description: record.description.clone(),
                    created_ms: record.created_ms,
                    created_by: record.created_by.clone(),
                    updated_ms: record.updated_ms,
                });
            }
        }
        let idp_groups = idp
            .into_iter()
            .map(|(name, (members, record))| IdpGroup {
                name,
                members,
                description: record.and_then(|r| r.description.clone()),
                created_ms: record.and_then(|r| r.created_ms),
                created_by: record.and_then(|r| r.created_by.clone()),
                updated_ms: record.and_then(|r| r.updated_ms),
            })
            .collect();
        Ok(GroupsListOutput {
            etag: stored.etag,
            mappings: stored.mappings.iter().map(row).collect(),
            pinned: policy.parts().pinned.iter().map(row).collect(),
            local_groups,
            idp_groups,
        })
    }

    /// Replaces the editable mappings as a whole; a stale etag is a conflict. A `local:` group
    /// that does not exist is refused, unless that mapping was stored already. Refused when it
    /// would remove the last administrator; everyone who loses a permission is signed out.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Write)]
    async fn set(&self, ctx: Ctx, input: GroupsSetInput) -> ToolResult<GroupsListOutput> {
        let m = the(&self.0)?;
        let mut notes = Vec::new();
        let out = self
            .set_mappings(m, &ctx.principal().id, input, &mut notes)
            .await;
        m.notes.add(&ctx, notes);
        out?;
        self.list(ctx, Empty {}).await
    }

    /// A local group (DOC-25 §3.3.5, DOC-27 §3.4) with its description and members: adding
    /// someone to a group is how an administrator lets a person who signed up see shared
    /// profiles. At most 1,000 group records (`ResourceExhausted`).
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Write)]
    async fn create(&self, ctx: Ctx, input: GroupCreateInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let mut notes = Vec::new();
        let out = self
            .create_group(m, &ctx.principal().id, input, &mut notes)
            .await;
        m.notes.add(&ctx, notes);
        out
    }

    /// Renames a local group (its editable mappings follow, in one transaction) and describes a
    /// local or IdP group (an IdP group then has a record). A rename is refused while a pinned
    /// mapping names the old name, when the new name exists, and when any mapping names the new
    /// name already.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Write)]
    async fn update(&self, ctx: Ctx, input: GroupUpdateInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let mut notes = Vec::new();
        let out = self
            .update_group(m, &ctx.principal().id, input, &mut notes)
            .await;
        m.notes.add(&ctx, notes);
        out
    }

    /// Deletes a local group and its editable mappings (DOC-27 OQ 2); refused while a pinned
    /// mapping names it, and when it would remove the last administrator. Needs the destroy
    /// confirmation: the phrase is the group's name.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: GroupNameInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let mut notes = Vec::new();
        let out = self
            .delete_group(m, &ctx.principal().id, input, &mut notes)
            .await;
        m.notes.add(&ctx, notes);
        out
    }

    #[rpc::mutation(name = "addMembers", perm = "admin.roles.write", risk = Risk::Write)]
    async fn add_members(&self, ctx: Ctx, input: GroupMembersInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let mut notes = Vec::new();
        let out = match self.known_users(m, &input.members).await {
            Err(e) => {
                notes.push(("group", format!("local:{}", input.name)));
                Err(e.into())
            }
            Ok(()) => {
                let members = input.members.into_iter().collect();
                self.set_members(
                    m,
                    &ctx.principal().id,
                    &input.name,
                    true,
                    members,
                    &mut notes,
                )
                .await
            }
        };
        m.notes.add(&ctx, notes);
        out
    }

    #[rpc::mutation(name = "removeMembers", perm = "admin.roles.write", risk = Risk::Write)]
    async fn remove_members(&self, ctx: Ctx, input: GroupMembersInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let mut notes = Vec::new();
        let members = input.members.into_iter().collect();
        let out = self
            .set_members(
                m,
                &ctx.principal().id,
                &input.name,
                false,
                members,
                &mut notes,
            )
            .await;
        m.notes.add(&ctx, notes);
        out
    }
}

/// `admin.sessions.*`.
pub struct AdminSessionsApi(pub Option<Arc<Management>>);

#[rpc::router(namespace = "admin.sessions")]
impl AdminSessionsApi {
    /// Every live session: user, method, when it started and was last used, client address.
    #[rpc::query(perm = "admin.users.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, _input: Empty) -> ToolResult<SessionsOutput> {
        let m = the(&self.0)?;
        let own = login_of(&ctx);
        Ok(SessionsOutput {
            sessions: m
                .sessions
                .list()
                .iter()
                .map(|s| session_row(s, &own))
                .collect(),
        })
    }

    /// Ends a session, every session of a user, or every session but the caller's own.
    #[rpc::mutation(perm = "admin.sessions.revoke", risk = Risk::Write)]
    async fn revoke(&self, ctx: Ctx, input: AdminRevokeInput) -> ToolResult<RevokedOutput> {
        let m = the(&self.0)?;
        let by = ctx.principal().id.clone();
        let own = login_of(&ctx);
        let revoked = match (input.session_id, input.user_id, input.all.unwrap_or(false)) {
            (Some(id), None, false) => usize::from(m.sessions.end(
                &id,
                ambidex_axum::EndReason::Revoked,
                Some(&by),
            )),
            (None, Some(user), false) => m.sessions.revoke_user(&user, Some(&by)),
            (None, None, true) => m.sessions.revoke_all(Some(&own), Some(&by)),
            _ => {
                return Err(invalid("sessionId", "name one: sessionId, userId or all").into());
            }
        };
        Ok(RevokedOutput {
            revoked: revoked as u32,
        })
    }
}

#[rpc::router(namespace = "app.sessions")]
impl OwnSessionsApi {
    /// The caller's own live sessions.
    #[rpc::query(perm = "app.self", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, _input: Empty) -> ToolResult<SessionsOutput> {
        let m = the(&self.0)?;
        let own = login_of(&ctx);
        Ok(SessionsOutput {
            sessions: m
                .sessions
                .list_user(&ctx.principal().id)
                .iter()
                .map(|s| session_row(s, &own))
                .collect(),
        })
    }

    /// Ends one of the caller's own sessions (another browser, or this one).
    #[rpc::mutation(perm = "app.self", risk = Risk::Write)]
    async fn revoke(&self, ctx: Ctx, input: SessionIdInput) -> ToolResult<RevokedOutput> {
        let m = the(&self.0)?;
        let user = ctx.principal().id.clone();
        let mine = m
            .sessions
            .list_user(&user)
            .iter()
            .any(|s| s.id == input.session_id);
        if !mine {
            return Err(not_found("session", "no such session of yours").into());
        }
        let ended = m.sessions.end(
            &input.session_id,
            ambidex_axum::EndReason::Revoked,
            Some(&user),
        );
        Ok(RevokedOutput {
            revoked: u32::from(ended),
        })
    }
}
