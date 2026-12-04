//! Workspaces (DOC-27 §3.1 to §3.6): `admin.workspaces.*` for tenant administrators and
//! `workspaces.*` for a workspace's admins and the people assigned in it.
//!
//! - **Who.** `admin.workspaces.*` read with `admin.users.read` and change with
//!   `admin.roles.write` (delete Destructive, the phrase is the workspace's name).
//!   `workspaces.manage` (Write, target kind workspace: `workspace:<id>`) is held by the
//!   workspace's admins and by tenant administrators through the Authorizer's workspace hook,
//!   never through a role. `workspaces.mine` and `workspaces.get` carry `app.read` (which taking
//!   part in a workspace implies) and answer only the caller's own workspaces.
//! - **Assignments** `{who, role, where}`: `who` a known person (`user:<principal id>`) or a group
//!   (`group:<local:x|idp:x>`, a local one that exists); `role` one holding no `admin.*` and at
//!   least one tool permission (checked here and again at every call); `where` the whole
//!   workspace or one of its connections (`profile:<id>[/ctx:][/ns:]`). Replaced as a whole with
//!   an etag; at most 1,000 per workspace.
//! - **Changes** go through [`Management::try_change`]: the lock, the last-administrator rule,
//!   the policy in force, and the sessions of whoever lost something (reason
//!   `workspace_access_removed`).
//! - **Audit** (DOC-27 §3.6, OQ 15): `workspace` (its id), `new_name` on a rename, and the lists
//!   `admins_added`, `admins_removed` (ids) and `assignments_added`, `assignments_removed`
//!   (`who → role @ where`), each joined while it fits in a value, with a `*_count` total.
//!   Descriptions are never recorded.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::{Ctx, RpcError, rpc};
use ambidex_axum::login_session_of;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::audit::{Note, list_note};
use crate::authz::policy::{
    PolicyParts, Where, WorkspaceAccess, WorkspaceAssignment, is_grantee, is_group,
};
use crate::core::{Empty, ToolError, ToolErrorKind, ToolResult};
use crate::management::{ChangeError, Management};
use crate::store::groups::MAX_DESCRIPTION_CHARS;
use crate::store::workspaces::{
    MAX_ASSIGNMENTS, MAX_NAME_CHARS, Stamp, WorkspaceError, WorkspaceRecord,
};

const SYSTEM: &str = "workspaces";

/// The most people (and the most groups) `workspaces.directory` answers (DOC-27 OQ 11).
pub const MAX_DIRECTORY: usize = 20;
/// The shortest query `workspaces.directory` takes.
pub const MIN_QUERY_CHARS: usize = 2;
/// The longest query `workspaces.directory` takes.
pub const MAX_QUERY_CHARS: usize = 100;
/// The most admins one workspace names.
pub const MAX_ADMINS: usize = 1_000;

fn invalid(field: &str, message: impl Into<String>) -> ToolError {
    ToolError::invalid(SYSTEM, field, message)
}

fn conflict(message: impl Into<String>) -> ToolError {
    ToolError::new(ToolErrorKind::Conflict, SYSTEM, message)
}

fn store_error(e: impl std::fmt::Display) -> ToolError {
    ToolError::new(ToolErrorKind::Remote, SYSTEM, e.to_string())
}

fn refused(e: impl Into<RpcError<ToolError>>) -> ChangeError {
    ChangeError::Refused(Box::new(e.into()))
}

fn change_error(e: ChangeError) -> RpcError<ToolError> {
    match e {
        ChangeError::LastAdministrator => conflict(e.to_string()).into(),
        ChangeError::Store(e) => store_error(e).into(),
        ChangeError::Refused(e) => *e,
    }
}

fn workspace_error(e: WorkspaceError) -> ChangeError {
    match e {
        WorkspaceError::Missing => {
            refused(ToolError::not_found(SYSTEM, "workspace", e.to_string()))
        }
        // Ambidex has no AlreadyExists: an existing name is a conflict (FailedPrecondition).
        WorkspaceError::NameTaken | WorkspaceError::Stale | WorkspaceError::Owns(_) => {
            refused(conflict(e.to_string()))
        }
        WorkspaceError::Full => refused(
            RpcError::new(ambidex::Code::ResourceExhausted, e.to_string())
                .with_details(conflict(e.to_string())),
        ),
        WorkspaceError::Store(e) => ChangeError::Store(e),
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| store_error(format!("the store task failed: {e}")))?
}

fn the(m: &Option<Arc<Management>>) -> Result<&Arc<Management>, ToolError> {
    m.as_ref().ok_or_else(|| {
        ToolError::new(
            ToolErrorKind::Remote,
            SYSTEM,
            "workspaces are not available on this server",
        )
    })
}

/// An assignment as the audit detail names it (DOC-27 OQ 15): `who → role @ where`.
fn assignment_entry(a: &WorkspaceAssignment) -> String {
    format!("{} → {} @ {}", a.who, a.role, a.at)
}

// ---- wire types ------------------------------------------------------------------------------

/// A person, as a workspace's screens show them.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    /// The principal id.
    pub id: String,
    pub display_name: String,
}

/// An assignment on the wire (DOC-27 §3.1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssignmentWire {
    /// `user:<principal id>` or `group:<local:x|idp:x>`.
    pub who: String,
    /// A role holding no `admin.*` permission and at least one tool permission.
    pub role: String,
    /// `workspace`, or one of its connections: `profile:<id>[/ctx:<c>][/ns:<pattern>]`.
    #[serde(rename = "where")]
    #[ts(rename = "where")]
    pub at: String,
}

/// An assignment as a workspace's admins and tenant administrators see it: who gave it and when
/// (DOC-27 OQ 18 (c)), absent for one from an older store and for an assigned person's own view.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssignmentView {
    pub who: String,
    pub role: String,
    #[serde(rename = "where")]
    #[ts(rename = "where")]
    pub at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub given_by: Option<Person>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub given_ms: Option<u64>,
}

impl AssignmentView {
    fn of(
        a: &WorkspaceAssignment,
        given: Option<(&Stamp, &BTreeMap<String, (String, bool)>)>,
    ) -> AssignmentView {
        AssignmentView {
            who: a.who.clone(),
            role: a.role.clone(),
            at: a.at.clone(),
            given_by: given.map(|(s, names)| person(names, &s.by)),
            given_ms: given.map(|(s, _)| s.ms),
        }
    }
}

/// A workspace admin, with who appointed them and when (absent from an older store).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AdminView {
    /// The principal id.
    pub id: String,
    pub display_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub since_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub by: Option<Person>,
}

impl From<&WorkspaceAssignment> for AssignmentWire {
    fn from(a: &WorkspaceAssignment) -> AssignmentWire {
        AssignmentWire {
            who: a.who.clone(),
            role: a.role.clone(),
            at: a.at.clone(),
        }
    }
}

/// How many connections a workspace owns.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceConnections {
    pub profiles: u32,
    pub ssh_hosts: u32,
    pub routes: u32,
}

/// A workspace as its admins and tenant administrators see it; an assigned person gets its name
/// and description, no admins, and only the assignments that name them or their groups.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceView {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    pub admins: Vec<AdminView>,
    pub assignments: Vec<AssignmentView>,
    /// Send it back with `workspaces.assignments.set`; a stale one is a conflict.
    pub etag: u64,
    /// Whether the caller is one of its admins.
    pub admin: bool,
    pub created_ms: u64,
    pub created_by: String,
    pub updated_ms: u64,
    pub connections: WorkspaceConnections,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WorkspacesOutput {
    pub workspaces: Vec<WorkspaceView>,
}

/// One of the caller's workspaces.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MineRow {
    pub id: String,
    pub name: String,
    pub description: Option<String>,
    /// Whether the caller is one of its admins (else they are assigned in it).
    pub admin: bool,
    pub connections: WorkspaceConnections,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MineOutput {
    pub workspaces: Vec<MineRow>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceIdInput {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceCreateInput {
    /// 1 to 64 characters, unique among workspaces (ignoring case).
    pub name: String,
    /// At most 500 characters, shown only.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub description: Option<String>,
    /// People (principal ids).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub admins: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceUpdateInput {
    pub id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub name: Option<String>,
    /// `""` removes it.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub description: Option<String>,
    /// Every admin after the call.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub admins: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceDeleteInput {
    pub id: String,
    /// The workspace's name: what the person types to confirm.
    pub name: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct WorkspaceDescribeInput {
    pub id: String,
    /// At most 500 characters; `""` removes it; left out, nothing changes.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetAdminsInput {
    pub id: String,
    /// Every admin after the call: people (principal ids).
    pub admins: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AssignmentsSetInput {
    pub id: String,
    /// The `etag` a read answered.
    pub etag: u64,
    /// Replaces every assignment of the workspace.
    pub assignments: Vec<AssignmentWire>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DirectoryInput {
    pub id: String,
    /// 2 to 100 characters, matched against ids, display names and group names (ignoring case).
    pub query: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryGroup {
    /// `local:<name>` or `idp:<name>`.
    pub group: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DirectoryOutput {
    /// At most 20.
    pub people: Vec<Person>,
    /// At most 20.
    pub groups: Vec<DirectoryGroup>,
}

// ---- checks ----------------------------------------------------------------------------------

fn checked_name(field: &str, name: &str) -> Result<String, ToolError> {
    let name = name.trim();
    let n = name.chars().count();
    if n == 0 || n > MAX_NAME_CHARS || name.chars().any(char::is_control) {
        return Err(invalid(
            field,
            format!("1 to {MAX_NAME_CHARS} characters, no control characters"),
        ));
    }
    Ok(name.to_owned())
}

/// A description given to a call: `None` leaves it, `Some(None)` removes it (`""`).
fn description_of(text: Option<&str>) -> Result<Option<Option<String>>, ToolError> {
    match text {
        None => Ok(None),
        Some("") => Ok(Some(None)),
        Some(t) if t.chars().count() > MAX_DESCRIPTION_CHARS => Err(invalid(
            "description",
            format!("at most {MAX_DESCRIPTION_CHARS} characters"),
        )),
        Some(t) => Ok(Some(Some(t.to_owned()))),
    }
}

/// Every known user's display name and whether they are disabled, by principal id.
fn people(store: &crate::store::Store) -> Result<BTreeMap<String, (String, bool)>, ToolError> {
    let mut out = BTreeMap::new();
    for a in store.accounts().map_err(|e| store_error(e.0))? {
        out.insert(a.principal_id(), (a.display_name.clone(), a.disabled));
    }
    for u in store.oidc_users().map_err(|e| store_error(e.0))? {
        out.insert(u.id.clone(), (u.display_name.clone(), u.disabled));
    }
    Ok(out)
}

fn person(names: &BTreeMap<String, (String, bool)>, id: &str) -> Person {
    Person {
        id: id.to_owned(),
        display_name: names.get(id).map(|(n, _)| n.clone()).unwrap_or_default(),
    }
}

/// Admins given to a call: known people, at most [`MAX_ADMINS`].
fn checked_admins(
    names: &BTreeMap<String, (String, bool)>,
    admins: Vec<String>,
) -> Result<BTreeSet<String>, ToolError> {
    if admins.len() > MAX_ADMINS {
        return Err(invalid("admins", format!("at most {MAX_ADMINS}")));
    }
    for id in &admins {
        if !names.contains_key(id) {
            return Err(invalid(
                "admins",
                format!("no user {id:?} (an OIDC user exists once they signed in)"),
            ));
        }
    }
    Ok(admins.into_iter().collect())
}

/// What the store knows that an assignment check needs, read before the change.
struct Known {
    people: BTreeMap<String, (String, bool)>,
    /// The profiles workspace `id` owns.
    connections: BTreeSet<String>,
}

/// Checks assignments for workspace `id` against `parts` (under the management lock): each names
/// a known person or a group (a local one that exists), an assignable role (DOC-27 §3.1), and
/// the whole workspace or one of its connections. Duplicates are dropped.
fn check_assignments(
    parts: &PolicyParts,
    known: &Known,
    given: &[AssignmentWire],
) -> Result<Vec<WorkspaceAssignment>, ToolError> {
    if given.len() > MAX_ASSIGNMENTS {
        return Err(invalid(
            "assignments",
            format!("at most {MAX_ASSIGNMENTS} in one workspace"),
        ));
    }
    let policy = crate::authz::policy::Policy::new(parts.clone());
    let mut out: Vec<WorkspaceAssignment> = Vec::new();
    for (i, a) in given.iter().enumerate() {
        let field = |f: &str| format!("assignments[{i}].{f}");
        if !is_grantee(&a.who) {
            return Err(invalid(
                &field("who"),
                "user:<principal id> or group:<local:x|idp:x>",
            ));
        }
        if let Some(user) = a.who.strip_prefix("user:")
            && !known.people.contains_key(user)
        {
            return Err(invalid(
                &field("who"),
                format!("no user {user:?} (an OIDC user exists once they signed in)"),
            ));
        }
        if let Some(name) = a.who.strip_prefix("group:local:")
            && !parts.local_groups.contains_key(name)
        {
            return Err(invalid(
                &field("who"),
                format!("there is no local group {name:?}"),
            ));
        }
        if !policy.has_role(&a.role) {
            return Err(invalid(&field("role"), format!("no role {:?}", a.role)));
        }
        if !policy.assignable(&a.role) {
            return Err(invalid(
                &field("role"),
                format!(
                    "{} cannot be assigned in a workspace: it holds an administration \
                     permission (admin.*) or no tool permission",
                    a.role
                ),
            ));
        }
        let Some(at) = Where::parse(&a.at) else {
            return Err(invalid(
                &field("where"),
                "workspace, or profile:<id>[/ctx:<context>][/ns:<pattern>]",
            ));
        };
        if let Some(profile) = at.profile()
            && !known.connections.contains(profile)
        {
            return Err(invalid(
                &field("where"),
                format!("{profile} is not a connection of this workspace"),
            ));
        }
        let assignment = WorkspaceAssignment {
            who: a.who.clone(),
            role: a.role.clone(),
            at: a.at.clone(),
        };
        if !out.contains(&assignment) {
            out.push(assignment);
        }
    }
    Ok(out)
}

/// The view of a workspace for someone who runs it.
fn full_view(
    id: &str,
    record: &WorkspaceRecord,
    names: &BTreeMap<String, (String, bool)>,
    counts: &BTreeMap<String, [usize; 3]>,
    admin: bool,
) -> WorkspaceView {
    WorkspaceView {
        id: id.to_owned(),
        name: record.name.clone(),
        description: record.description.clone(),
        admins: record
            .admins
            .iter()
            .map(|a| {
                let since = record.admins_since.get(a);
                let Person { id, display_name } = person(names, a);
                AdminView {
                    id,
                    display_name,
                    since_ms: since.map(|s| s.ms),
                    by: since.map(|s| person(names, &s.by)),
                }
            })
            .collect(),
        assignments: record
            .assignments
            .iter()
            .map(|a| AssignmentView::of(a, record.given_of(a).map(|s| (s, names))))
            .collect(),
        etag: record.assignments_etag,
        admin,
        created_ms: record.created_ms,
        created_by: record.created_by.clone(),
        updated_ms: record.updated_ms,
        connections: connections_of(counts, id),
    }
}

fn connections_of(counts: &BTreeMap<String, [usize; 3]>, id: &str) -> WorkspaceConnections {
    let [profiles, ssh_hosts, routes] = counts.get(id).copied().unwrap_or_default();
    let n = |x: usize| u32::try_from(x).unwrap_or(u32::MAX);
    WorkspaceConnections {
        profiles: n(profiles),
        ssh_hosts: n(ssh_hosts),
        routes: n(routes),
    }
}

/// What a view needs from the store.
type Snapshot = (
    BTreeMap<String, WorkspaceRecord>,
    BTreeMap<String, (String, bool)>,
    BTreeMap<String, [usize; 3]>,
);

async fn snapshot(m: &Management) -> Result<Snapshot, ToolError> {
    let store = Arc::clone(&m.store);
    blocking(move || {
        Ok((
            store.workspaces().map_err(|e| store_error(e.0))?,
            people(&store)?,
            store.workspace_connections().map_err(store_error)?,
        ))
    })
    .await
}

/// The record of workspace `id`, as the store has it now.
async fn view_of(m: &Management, id: &str, admin: bool) -> ToolResult<WorkspaceView> {
    let (records, names, counts) = snapshot(m).await?;
    let record = records
        .get(id)
        .ok_or_else(|| ToolError::not_found(SYSTEM, "workspace", "there is no such workspace"))?;
    Ok(full_view(id, record, &names, &counts, admin))
}

/// Applies admins, a name and a description to workspace `id` (under the lock, then in the
/// store); records the counts.
#[allow(clippy::too_many_arguments, reason = "the record's parts")]
async fn set_record(
    m: &Management,
    by: &str,
    id: &str,
    name: Option<String>,
    description: Option<Option<String>>,
    admins: Option<Vec<String>>,
    notes: &mut Vec<Note>,
) -> ToolResult<()> {
    let admins = match admins {
        Some(a) => {
            let store = Arc::clone(&m.store);
            let names = blocking(move || people(&store)).await?;
            Some(checked_admins(&names, a)?)
        }
        None => None,
    };
    let now = security_types::unix_now_ms();
    let (mut added, mut removed) = (Vec::new(), Vec::new());
    let (stored_name, stored_admins) = (name.clone(), admins.clone());
    m.try_change(
        by,
        |p| {
            let Some(w) = p.workspaces.get_mut(id) else {
                return Err(workspace_error(WorkspaceError::Missing));
            };
            if let Some(name) = &name {
                w.name = name.clone();
            }
            if let Some(admins) = admins {
                added = admins.difference(&w.admins).cloned().collect();
                removed = w.admins.difference(&admins).cloned().collect();
                w.admins = admins;
            }
            Ok(())
        },
        |store| {
            store
                .update_workspace(id, now, |r| {
                    if let Some(name) = stored_name {
                        r.name = name;
                    }
                    if let Some(d) = description {
                        r.description = d;
                    }
                    if let Some(admins) = stored_admins {
                        r.replace_admins(admins, by, now);
                    }
                })
                .map_err(workspace_error)
        },
    )
    .await
    .map_err(change_error)?;
    list_note(notes, "admins_added", "admins_added_count", added);
    list_note(notes, "admins_removed", "admins_removed_count", removed);
    Ok(())
}

// ---- admin.workspaces.* ----------------------------------------------------------------------

/// `admin.workspaces.*`. `None` only in the codegen router.
pub struct AdminWorkspacesApi(pub Option<Arc<Management>>);

impl AdminWorkspacesApi {
    async fn create_workspace(
        &self,
        ctx: &Ctx,
        input: WorkspaceCreateInput,
        notes: &mut Vec<Note>,
    ) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let name = checked_name("name", &input.name)?;
        let description = description_of(input.description.as_deref())?.flatten();
        let store = Arc::clone(&m.store);
        let names = blocking(move || people(&store)).await?;
        let admins = checked_admins(&names, input.admins.unwrap_or_default())?;
        let by = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        let id = crate::profiles::new_id(now);
        notes.push(("workspace", id.clone()));
        let record = WorkspaceRecord {
            name: name.clone(),
            description,
            admins: admins.clone(),
            assignments: Vec::new(),
            assignments_etag: 0,
            created_ms: now,
            created_by: by.clone(),
            updated_ms: now,
            given: Vec::new(),
            admins_since: admins
                .iter()
                .map(|a| {
                    (
                        a.clone(),
                        crate::store::workspaces::Stamp {
                            by: by.clone(),
                            ms: now,
                        },
                    )
                })
                .collect(),
        };
        let grants = record.grants();
        m.try_change(
            &by,
            |p| {
                p.workspaces.insert(id.clone(), grants);
                Ok(())
            },
            |store| {
                store
                    .create_workspace(&id, &record)
                    .map_err(workspace_error)
            },
        )
        .await
        .map_err(change_error)?;
        list_note(
            notes,
            "admins_added",
            "admins_added_count",
            admins.iter().cloned(),
        );
        view_of(m, &id, admins.contains(&by)).await
    }
}

#[rpc::router(namespace = "admin.workspaces")]
impl AdminWorkspacesApi {
    /// Every workspace with its admins, assignments and connection counts.
    #[rpc::query(perm = "admin.users.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, _input: Empty) -> ToolResult<WorkspacesOutput> {
        let m = the(&self.0)?;
        let (records, names, counts) = snapshot(m).await?;
        let user = &ctx.principal().id;
        Ok(WorkspacesOutput {
            workspaces: records
                .iter()
                .map(|(id, r)| full_view(id, r, &names, &counts, r.admins.contains(user)))
                .collect(),
        })
    }

    /// A workspace with its name (1 to 64 characters, unique), description and admins. At most
    /// 1,000 workspaces (`ResourceExhausted`); a name taken is `FailedPrecondition`.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Write)]
    async fn create(&self, ctx: Ctx, input: WorkspaceCreateInput) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let mut notes = Vec::new();
        let out = self.create_workspace(&ctx, input, &mut notes).await;
        m.notes.add(&ctx, notes);
        out
    }

    /// Renames, describes and sets the admins of a workspace (each optional). Its connections
    /// keep its id, so a rename changes nothing else.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Write)]
    async fn update(&self, ctx: Ctx, input: WorkspaceUpdateInput) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let mut notes = vec![("workspace", input.id.clone())];
        let out = async {
            let name = input
                .name
                .as_deref()
                .map(|n| checked_name("name", n))
                .transpose()?;
            if let Some(n) = &name {
                notes.push(("new_name", n.clone()));
            }
            let description = description_of(input.description.as_deref())?;
            let by = ctx.principal().id.clone();
            set_record(
                m,
                &by,
                &input.id,
                name,
                description,
                input.admins,
                &mut notes,
            )
            .await?;
            let admin = m.policy.current().is_workspace_admin(&by, &input.id);
            view_of(m, &input.id, admin).await
        }
        .await;
        m.notes.add(&ctx, notes);
        out
    }

    /// Deletes a workspace and its assignments; refused while it owns connections (move or
    /// delete them first). Needs the destroy confirmation: the phrase is its name.
    #[rpc::mutation(perm = "admin.roles.write", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: WorkspaceDeleteInput) -> ToolResult<Empty> {
        let m = the(&self.0)?;
        let mut notes = vec![("workspace", input.id.clone())];
        let by = ctx.principal().id.clone();
        let id = input.id.clone();
        let (mut admins, mut assignments) = (Vec::new(), Vec::new());
        let out = m
            .try_change(
                &by,
                |p| {
                    let Some(w) = p.workspaces.get(&id) else {
                        return Err(workspace_error(WorkspaceError::Missing));
                    };
                    if w.name != input.name {
                        return Err(refused(invalid("name", "is not the workspace's name")));
                    }
                    admins = w.admins.iter().cloned().collect();
                    assignments = w.assignments.iter().map(assignment_entry).collect();
                    p.workspaces.remove(&id);
                    Ok(())
                },
                |store| {
                    store
                        .delete_workspace(&id)
                        .map(|_| ())
                        .map_err(workspace_error)
                },
            )
            .await
            .map_err(change_error);
        if out.is_ok() {
            list_note(&mut notes, "admins_removed", "admins_removed_count", admins);
            list_note(
                &mut notes,
                "assignments_removed",
                "assignments_removed_count",
                assignments,
            );
        }
        m.notes.add(&ctx, notes);
        out?;
        Ok(Empty {})
    }
}

// ---- workspaces.* ----------------------------------------------------------------------------

/// `workspaces.*` (but `workspaces.assignments.*`). `None` only in the codegen router.
pub struct WorkspacesApi(pub Option<Arc<Management>>);

/// The IdP groups of the caller's live session.
fn session_groups(m: &Management, ctx: &Ctx) -> Vec<String> {
    let p = ctx.principal();
    match m.sessions.get(login_session_of(p.session.as_str())) {
        Some(s) if s.user == p.id => s.groups,
        _ => Vec::new(),
    }
}

/// Whether the caller runs workspace `id` without being its admin: a tenant administrator.
fn tenant_admin(m: &Management, ctx: &Ctx) -> bool {
    let policy = m.policy.current();
    let in_force = policy.in_force(&ctx.principal().id, &session_groups(m, ctx));
    policy.holds_everywhere(&in_force, crate::authz::TENANT_ADMINISTRATION)
}

#[rpc::router(namespace = "workspaces")]
impl WorkspacesApi {
    /// The caller's workspaces: those they administer and those an assignment names them (or a
    /// group of theirs) in.
    #[rpc::query(perm = "app.read", risk = Risk::Read)]
    async fn mine(&self, ctx: Ctx, _input: Empty) -> ToolResult<MineOutput> {
        let m = the(&self.0)?;
        let (records, _, counts) = snapshot(m).await?;
        let policy = m.policy.current();
        let mine = policy.workspaces_of(&ctx.principal().id, &session_groups(m, &ctx));
        Ok(MineOutput {
            workspaces: mine
                .into_iter()
                .filter_map(|(id, admin)| {
                    let r = records.get(&id)?;
                    Some(MineRow {
                        name: r.name.clone(),
                        description: r.description.clone(),
                        admin,
                        connections: connections_of(&counts, &id),
                        id,
                    })
                })
                .collect(),
        })
    }

    /// One workspace: in full for its admins and tenant administrators; for an assigned person,
    /// its name, description and the assignments naming them or their groups. Anyone else:
    /// `NotFound`.
    #[rpc::query(perm = "app.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: WorkspaceIdInput) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let policy = m.policy.current();
        let user = ctx.principal().id.clone();
        let groups = session_groups(m, &ctx);
        let access = policy.workspace_access(&user, &groups, &input.id, None);
        let admin = access == WorkspaceAccess::Admin;
        if admin || tenant_admin(m, &ctx) {
            return view_of(m, &input.id, admin).await;
        }
        let gone = || ToolError::not_found(SYSTEM, "workspace", "you are not in this workspace");
        if access == WorkspaceAccess::None {
            return Err(gone().into());
        }
        let (records, _, counts) = snapshot(m).await?;
        let r = records.get(&input.id).ok_or_else(gone)?;
        Ok(WorkspaceView {
            id: input.id.clone(),
            name: r.name.clone(),
            description: r.description.clone(),
            admins: Vec::new(),
            assignments: r
                .assignments
                .iter()
                .filter(|a| policy.names(&a.who, &user, &groups))
                .map(|a| AssignmentView::of(a, None))
                .collect(),
            etag: 0,
            admin: false,
            created_ms: r.created_ms,
            created_by: r.created_by.clone(),
            updated_ms: r.updated_ms,
            connections: connections_of(&counts, &input.id),
        })
    }

    /// Describes the workspace (`""` removes the description).
    #[rpc::mutation(name = "update", perm = "workspaces.manage", risk = Risk::Write)]
    async fn describe(&self, ctx: Ctx, input: WorkspaceDescribeInput) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let mut notes = vec![("workspace", input.id.clone())];
        let out = async {
            let description = description_of(input.description.as_deref())?;
            let by = ctx.principal().id.clone();
            set_record(m, &by, &input.id, None, description, None, &mut notes).await?;
            let admin = m.policy.current().is_workspace_admin(&by, &input.id);
            view_of(m, &input.id, admin).await
        }
        .await;
        m.notes.add(&ctx, notes);
        out
    }

    /// Replaces the workspace's admins (known people). Who is removed and loses something is
    /// signed out.
    #[rpc::mutation(name = "setAdmins", perm = "workspaces.manage", risk = Risk::Write)]
    async fn set_admins(&self, ctx: Ctx, input: SetAdminsInput) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let mut notes = vec![("workspace", input.id.clone())];
        let out = async {
            let by = ctx.principal().id.clone();
            set_record(
                m,
                &by,
                &input.id,
                None,
                None,
                Some(input.admins),
                &mut notes,
            )
            .await?;
            let admin = m.policy.current().is_workspace_admin(&by, &input.id);
            view_of(m, &input.id, admin).await
        }
        .await;
        m.notes.add(&ctx, notes);
        out
    }

    /// People and groups to assign or appoint (DOC-27 OQ 11): at most 20 enabled people
    /// `{id, displayName}` and 20 groups `{group}` whose id, name or display name holds the query
    /// (2 to 100 characters, ignoring case). An audited read.
    #[rpc::query(perm = "workspaces.manage", risk = Risk::Read, audit = "always")]
    async fn directory(&self, ctx: Ctx, input: DirectoryInput) -> ToolResult<DirectoryOutput> {
        let m = the(&self.0)?;
        m.notes.add(&ctx, vec![("workspace", input.id.clone())]);
        let query = input.query.trim().to_lowercase();
        let n = query.chars().count();
        if !(MIN_QUERY_CHARS..=MAX_QUERY_CHARS).contains(&n) {
            return Err(invalid(
                "query",
                format!("{MIN_QUERY_CHARS} to {MAX_QUERY_CHARS} characters"),
            )
            .into());
        }
        let store = Arc::clone(&m.store);
        let (names, records, oidc) = blocking(move || {
            Ok((
                people(&store)?,
                store.group_records().map_err(|e| store_error(e.0))?,
                store.oidc_users().map_err(|e| store_error(e.0))?,
            ))
        })
        .await?;
        let policy = m.policy.current();
        let people = names
            .iter()
            .filter(|(id, (name, disabled))| {
                !*disabled
                    && !policy.is_disabled(id)
                    && (id.to_lowercase().contains(&query) || name.to_lowercase().contains(&query))
            })
            .take(MAX_DIRECTORY)
            .map(|(id, (name, _))| Person {
                id: id.clone(),
                display_name: name.clone(),
            })
            .collect();
        let mut groups: BTreeSet<String> = records.into_keys().collect();
        groups.extend(
            oidc.iter()
                .flat_map(|u| u.groups.iter().map(|g| format!("idp:{g}"))),
        );
        let groups = groups
            .into_iter()
            .filter(|g| is_group(g) && g.to_lowercase().contains(&query))
            .take(MAX_DIRECTORY)
            .map(|group| DirectoryGroup { group })
            .collect();
        Ok(DirectoryOutput { people, groups })
    }
}

/// `workspaces.assignments.*`. `None` only in the codegen router.
pub struct WorkspaceAssignmentsApi(pub Option<Arc<Management>>);

impl WorkspaceAssignmentsApi {
    async fn set_assignments(
        &self,
        ctx: &Ctx,
        input: AssignmentsSetInput,
        notes: &mut Vec<Note>,
    ) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let store = Arc::clone(&m.store);
        let ws = input.id.clone();
        let known = blocking(move || {
            Ok(Known {
                people: people(&store)?,
                connections: store
                    .profiles()
                    .map_err(store_error)?
                    .into_iter()
                    .filter(|p| p.owner.workspace() == Some(ws.as_str()))
                    .map(|p| p.id)
                    .collect(),
            })
        })
        .await?;
        let by = ctx.principal().id.clone();
        let id = input.id.clone();
        let now = security_types::unix_now_ms();
        let (mut added, mut removed) = (Vec::new(), Vec::new());
        let stored = std::sync::Mutex::new(Vec::new());
        m.try_change(
            &by,
            |p| {
                let checked = check_assignments(p, &known, &input.assignments).map_err(refused)?;
                let Some(w) = p.workspaces.get_mut(&id) else {
                    return Err(workspace_error(WorkspaceError::Missing));
                };
                added = checked
                    .iter()
                    .filter(|a| !w.assignments.contains(a))
                    .map(assignment_entry)
                    .collect();
                removed = w
                    .assignments
                    .iter()
                    .filter(|a| !checked.contains(a))
                    .map(assignment_entry)
                    .collect();
                *stored.lock().unwrap_or_else(|e| e.into_inner()) = checked.clone();
                w.assignments = checked;
                Ok(())
            },
            |store| {
                store
                    .set_workspace_assignments(
                        &id,
                        input.etag,
                        &stored.lock().unwrap_or_else(|e| e.into_inner()),
                        &by,
                        now,
                    )
                    .map_err(workspace_error)
            },
        )
        .await
        .map_err(change_error)?;
        list_note(notes, "assignments_added", "assignments_added_count", added);
        list_note(
            notes,
            "assignments_removed",
            "assignments_removed_count",
            removed,
        );
        let admin = m.policy.current().is_workspace_admin(&by, &input.id);
        view_of(m, &input.id, admin).await
    }
}

#[rpc::router(namespace = "workspaces.assignments")]
impl WorkspaceAssignmentsApi {
    /// Replaces the workspace's assignments as a whole; a stale etag is a conflict. Each names a
    /// known person or a group, a role holding no `admin.*` and at least one tool permission,
    /// and the whole workspace or one of its connections. Who loses something is signed out.
    #[rpc::mutation(perm = "workspaces.manage", risk = Risk::Write)]
    async fn set(&self, ctx: Ctx, input: AssignmentsSetInput) -> ToolResult<WorkspaceView> {
        let m = the(&self.0)?;
        let mut notes = vec![("workspace", input.id.clone())];
        let out = self.set_assignments(&ctx, input, &mut notes).await;
        m.notes.add(&ctx, notes);
        out
    }
}
