//! Profiles on the server (DOC-25 §3.4.2): personal and shared profiles in `store.redb`, their
//! secrets in the secret store, who sees, uses and edits which.
//!
//! - **Personal** profiles belong to one user. Only the owner sees, uses and edits them and sets
//!   their secrets. Administrators with `profiles.manage` see their metadata (name, tool, owner,
//!   target fields) and transfer them (`admin.profiles.transfer`), never their secrets.
//!   `policy.allow_personal_profiles = false` stops new ones.
//! - **Shared** profiles belong to the tenant. `profiles.manage` edits them and sets their
//!   secrets; whoever holds `<tool>.read` on one sees and connects with it, never seeing its
//!   secrets.
//! - **Workspace** profiles (DOC-27 §3.1 to §3.4) belong to one workspace. Its admins have every
//!   right, as an owner of a personal profile; the people its assignments name (by person or
//!   group) see and use one with the assigned roles' permissions on it (the Authorizer decides
//!   them from the workspace alone: tenant roles never reach a workspace profile); tenant
//!   administrators with `profiles.manage` see their metadata and move or delete them; nobody else
//!   sees them. Their secrets are write-only. A workspace profile names only SSH hosts and routes
//!   of the same workspace. Moving one out or deleting it removes the assignments scoped to it and
//!   ends the sessions of the people who lose it (reason `workspace_access_removed`).
//! - Names are unique per tool among the profiles a user sees, except that a personal row and a
//!   workspace's (or two workspaces') never clash. Edits name the `etag` they read.
//! - A change of a target field removes the secrets of its group unless the same call sets them
//!   (§3.4.8, [`spec::ToolSpec::secrets_to_unbind`]).
//! - Host-access fields need `profiles.hostAccess` to be saved.
//! - Deleting a profile, or giving it to another user, ends its live connections.
//! - Every change is pushed on `app.events` as `ProfileChanged { id, tool }` to the sessions that
//!   may see the profile.
//!
//! The procedures are in [`api`]; [`StoreOwners`] tells the Authorizer whose a profile is.

pub mod api;
pub mod api_tool;
mod certificates;
pub mod connect;
pub mod docker;
pub mod forget;
pub mod lines;
pub mod migrate_tree;
pub mod routes;
pub mod routes_api;
pub mod spec;
pub mod ssh_hosts;
pub mod table;
pub mod tree;

use std::collections::BTreeMap;
use std::sync::Arc;

use security_types::{PROFILE_TARGET, Principal, TargetRef};
use serde_json::Value;

use crate::authz::policy::{Policy, PolicyHandle, WorkspaceAccess};
use crate::authz::{ProfileOwner, ProfileOwners, RoleAuthorizer};
use crate::core::{AppEvent, Hub};
use crate::secrets::{Owner as SecretOwner, Secret, SecretStatus, Vault, size_limit};
use crate::store::Store;
use crate::tools::{db, nats};
use spec::ToolSpec;
use table::{Ownership, StoredProfile, WriteError};

/// The largest `fields` and `extras` together, as JSON (§3.4.2).
pub const MAX_RECORD_BYTES: usize = 4 << 20;
/// The longest profile name, in characters.
pub const MAX_NAME_CHARS: usize = 100;
/// Personal profiles one user may keep (TSK-141; DOC-25 Open question 26). Sign-up is open by
/// default (Open question 1), so without a quota anyone who can reach the server could fill its
/// disk with records of [`MAX_RECORD_BYTES`].
pub const MAX_PERSONAL_PROFILES: usize = 200;
/// The largest total of one user's personal profiles, as stored.
pub const MAX_PERSONAL_BYTES: usize = 64 << 20;

/// What a person may do with a profile.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Access {
    /// Nothing: it is not shown.
    None,
    /// Its metadata only (an administrator, another user's personal profile).
    Metadata,
    /// See it and connect with it (a shared profile with `<tool>.read`).
    Use,
    /// Edit it and set its secrets (a shared profile with `profiles.manage`).
    Edit,
    /// Its owner: full rights.
    Owner,
}

impl Access {
    pub fn as_str(self) -> &'static str {
        match self {
            Access::None => "none",
            Access::Metadata => "metadata",
            Access::Use => "use",
            Access::Edit => "edit",
            Access::Owner => "owner",
        }
    }

    pub fn may_edit(self) -> bool {
        self >= Access::Edit
    }

    pub fn may_use(self) -> bool {
        self >= Access::Use
    }
}

/// The target of a stored profile.
pub fn target_of(id: &str) -> TargetRef {
    TargetRef::new(PROFILE_TARGET, id)
}

/// A profile id: 26 characters of Crockford base32 (a ULID: time, then randomness).
pub fn new_id(now_ms: u64) -> String {
    const CROCKFORD: &[u8] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";
    let mut out = String::with_capacity(26);
    let mut t = now_ms;
    let mut time = [0u8; 10];
    for slot in time.iter_mut().rev() {
        *slot = CROCKFORD[(t % 32) as usize];
        t /= 32;
    }
    out.extend(time.iter().map(|&b| b as char));
    let mut random = [0u8; 16];
    getrandom::fill(&mut random).expect("OS randomness");
    out.extend(random.iter().map(|b| CROCKFORD[(*b % 32) as usize] as char));
    out
}

fn now_text(now_ms: u64) -> String {
    time::OffsetDateTime::from_unix_timestamp_nanos(i128::from(now_ms) * 1_000_000)
        .ok()
        .and_then(|t| {
            t.format(&time::format_description::well_known::Rfc3339)
                .ok()
        })
        .unwrap_or_default()
}

/// Why a profile operation was refused. Never holds a secret value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProfileError {
    /// The input is wrong: the field and why.
    Invalid {
        field: String,
        message: String,
    },
    /// Not visible to the caller, or gone.
    NotFound,
    /// Visible but not editable, or a permission is missing.
    Forbidden(String),
    /// A stale etag, or a name taken.
    Conflict(String),
    Store(String),
}

impl std::fmt::Display for ProfileError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ProfileError::Invalid { field, message } => write!(f, "{field}: {message}"),
            ProfileError::NotFound => f.write_str("no such profile"),
            ProfileError::Forbidden(m) | ProfileError::Conflict(m) | ProfileError::Store(m) => {
                f.write_str(m)
            }
        }
    }
}

fn invalid(field: &str, message: impl Into<String>) -> ProfileError {
    ProfileError::Invalid {
        field: field.to_owned(),
        message: message.into(),
    }
}

impl From<WriteError> for ProfileError {
    fn from(e: WriteError) -> ProfileError {
        match e {
            WriteError::Stale | WriteError::NameTaken => ProfileError::Conflict(e.to_string()),
            WriteError::Missing => ProfileError::NotFound,
            WriteError::Store(e) => ProfileError::Store(e),
        }
    }
}

impl From<crate::secrets::SecretError> for ProfileError {
    fn from(e: crate::secrets::SecretError) -> ProfileError {
        match &e {
            crate::secrets::SecretError::TooLarge { field, .. }
            | crate::secrets::SecretError::Empty { field } => {
                invalid(&format!("secrets.{field}"), e.to_string())
            }
            other => ProfileError::Store(other.to_string()),
        }
    }
}

/// The parts of a profile its owner or an editor gives (create, update, import).
#[derive(Debug, Clone, Default)]
pub struct Draft {
    pub name: Option<String>,
    pub color: Option<Option<String>>,
    pub fields: Option<Value>,
    pub extras: Option<Value>,
    /// The connection's Reached from (DOC-29); left out, it stays as it is.
    pub line: Option<tree::LineSpec>,
}

/// Who does what to profiles: see the [module docs](self).
pub struct ProfileService {
    pub store: Arc<Store>,
    pub vault: Arc<Vault>,
    authorizer: RoleAuthorizer,
    hub: Arc<Hub>,
    allow_personal: bool,
    /// The login sessions, to end those of people who lose a group connection (none in tests
    /// that never sign anyone in).
    sessions: Option<Arc<ambidex_axum::LoginSessions>>,
    /// Where the procedures leave their audit detail (`owner`, DOC-27 §3.6).
    pub notes: crate::audit::AuditNotes,
    /// The management lock and the policy in force: a move or a delete that removes workspace
    /// assignments changes the policy as `Management` does (none in tests without one).
    changes: Option<(Arc<tokio::sync::Mutex<()>>, PolicyHandle)>,
}

impl std::fmt::Debug for ProfileService {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProfileService").finish_non_exhaustive()
    }
}

/// Checks a name: 1 to 100 characters after trimming, no control characters.
fn check_name(name: &str) -> Result<String, ProfileError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(invalid("name", "a profile needs a name"));
    }
    if name.chars().count() > MAX_NAME_CHARS {
        return Err(invalid(
            "name",
            format!("at most {MAX_NAME_CHARS} characters"),
        ));
    }
    if name.chars().any(char::is_control) {
        return Err(invalid("name", "no control characters"));
    }
    Ok(name.to_owned())
}

fn check_color(color: &Option<String>) -> Result<(), ProfileError> {
    match color {
        Some(c) if c.len() > 32 || !c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') => {
            Err(invalid("color", "a palette name (letters, digits, -)"))
        }
        _ => Ok(()),
    }
}

/// The size of a record's `fields` and `extras`, as JSON.
fn record_bytes(fields: &Value, extras: &Value) -> usize {
    json_len(fields) + json_len(extras)
}

/// The length of `value` as compact JSON (what `serde_json::to_vec` writes), counted without
/// writing it out: a record is up to [`MAX_RECORD_BYTES`]. `Value`'s `Display` is serde_json's
/// own code, so a test build runs it optimised (`profile.dev.package.serde_json`, TSK-156).
fn json_len(value: &Value) -> usize {
    struct Count(usize);
    impl std::fmt::Write for Count {
        fn write_str(&mut self, s: &str) -> std::fmt::Result {
            self.0 += s.len();
            Ok(())
        }
    }
    let mut count = Count(0);
    std::fmt::write(&mut count, format_args!("{value}")).expect("counting cannot fail");
    count.0
}

/// What a save of `current` with `next` fields and the line `planned` (none: it keeps
/// `stored_line`) unbinds (§3.4.8), for an edit and a move alike: the secrets of each changed
/// target, every one when its own Reached from takes another way, as a changed route did; an
/// API's secrets of an environment follow its base URL (DOC-30 §3.9.2).
fn unbinding(
    spec: &'static ToolSpec,
    current: &StoredProfile,
    next: &Value,
    stored_line: Option<&tree::LineFields>,
    planned: Option<&lines::PlannedLine>,
) -> (Vec<&'static str>, Option<api_tool::Unbound>) {
    let own_changed = planned.is_some_and(|l| {
        lines::own_line_changed(
            stored_line,
            lines::legacy_line(&current.tool, &current.id, &current.fields).as_ref(),
            &l.fields,
        )
    });
    let unbind = if own_changed {
        spec.secrets.to_vec()
    } else {
        spec.secrets_to_unbind(&current.fields, next)
    };
    let other_way = own_changed
        || spec::at(&current.fields, spec::ROUTE_FIELD) != spec::at(next, spec::ROUTE_FIELD);
    let api_unbound = (current.tool == api_tool::TOOL)
        .then(|| api_tool::Unbound::of(&current.fields, next, other_way))
        .filter(|u| !u.is_nothing());
    (unbind, api_unbound)
}

/// `fields` and `extras` are objects, small enough, and `fields` holds no secret.
fn check_record(spec: &ToolSpec, fields: &Value, extras: &Value) -> Result<(), ProfileError> {
    if !fields.is_object() {
        return Err(invalid("fields", "an object"));
    }
    if !extras.is_object() {
        return Err(invalid("extras", "an object"));
    }
    for secret in spec.secrets {
        if !spec::at(fields, secret).is_null() {
            return Err(invalid(
                &format!("fields.{secret}"),
                "is a secret: give it in `secrets` (it is stored encrypted, never in the record)",
            ));
        }
    }
    if spec.tool == crate::tools::db::TOOL {
        crate::tools::db::profile::check_fields(fields)
            .map_err(|e| invalid(&e.field, e.message))?;
    }
    if spec.tool == crate::tools::rabbitmq::TOOL {
        crate::tools::rabbitmq::profile::check_fields(fields)
            .map_err(|(field, message)| invalid(field, message))?;
    }
    // The NATS Monitor's thresholds (DOC-28 §3.5): the poller trusts what the store kept.
    if spec.tool == "nats" {
        nats::monitor::rules::parse(extras.get("monitor"))
            .map_err(|e| invalid(&e.field, e.message))?;
    }
    let size = record_bytes(fields, extras);
    if size > MAX_RECORD_BYTES {
        return Err(invalid(
            "extras",
            format!("the record is {size} bytes; at most {MAX_RECORD_BYTES}"),
        ));
    }
    Ok(())
}

/// The secrets given with a write: known fields of the tool, within their size, as [`Secret`]s.
/// An empty value is left out.
fn check_secrets(
    spec: &ToolSpec,
    fields: &Value,
    secrets: BTreeMap<String, String>,
) -> Result<Vec<(String, Secret)>, ProfileError> {
    let mut out = Vec::new();
    for (field, value) in secrets {
        let api = spec.tool == api_tool::TOOL;
        if !spec.is_secret(&field) && !(api && api_tool::is_secret(&field)) {
            return Err(invalid(
                &format!("secrets.{field}"),
                format!("{} profiles have no secret {field:?}", spec.tool),
            ));
        }
        if api {
            api_tool::check_secret(fields, &field)?;
        }
        if value.is_empty() {
            continue;
        }
        if value.len() > size_limit(&field) {
            return Err(invalid(
                &format!("secrets.{field}"),
                format!("larger than {} bytes", size_limit(&field)),
            ));
        }
        if api
            && crate::vaults::login::vault_of(&field).is_some()
            && !crate::vaults::login::is_kept(&value)
        {
            return Err(invalid(
                &format!("secrets.{field}"),
                format!("give {field}.token, or {field}.roleId and {field}.secretId, with a save"),
            ));
        }
        if field == "headerValues" && db::mapsource::is_map(fields) {
            db::mapsource::check_headers(&value)
                .map_err(|why| invalid(&format!("secrets.{field}"), why))?;
        }
        out.push((field, Secret::new(value.into_bytes())));
    }
    Ok(out)
}

impl ProfileService {
    pub fn new(
        store: Arc<Store>,
        vault: Arc<Vault>,
        authorizer: RoleAuthorizer,
        hub: Arc<Hub>,
        allow_personal: bool,
    ) -> ProfileService {
        ProfileService {
            store,
            vault,
            authorizer,
            hub,
            allow_personal,
            sessions: None,
            notes: crate::audit::AuditNotes::default(),
            changes: None,
        }
    }

    /// Changes the policy under `lock` (the management lock) when a connection's workspace
    /// assignments go with it.
    #[must_use]
    pub fn with_changes(
        mut self,
        lock: Arc<tokio::sync::Mutex<()>>,
        policy: PolicyHandle,
    ) -> ProfileService {
        self.changes = Some((lock, policy));
        self
    }

    /// Leaves the audit detail in `notes` (the sink's).
    #[must_use]
    pub fn with_notes(mut self, notes: crate::audit::AuditNotes) -> ProfileService {
        self.notes = notes;
        self
    }

    /// Records the owner a connection change touched (DOC-27 §3.5).
    pub fn note_owner(&self, ctx: &ambidex::Ctx, owner: &Ownership) {
        self.notes.add(ctx, vec![("owner", owner_label(owner))]);
    }

    /// Records a move's owners, before and after.
    pub fn note_move(&self, ctx: &ambidex::Ctx, from: &Ownership, to: &Ownership) {
        self.notes.add(
            ctx,
            vec![(
                "owner",
                format!("{} → {}", owner_label(from), owner_label(to)),
            )],
        );
    }

    /// Ends the sessions of people who lose a workspace connection through `sessions` (DOC-27
    /// §3.6).
    #[must_use]
    pub fn with_sessions(mut self, sessions: Arc<ambidex_axum::LoginSessions>) -> ProfileService {
        self.sessions = Some(sessions);
        self
    }

    /// What `p` may do with a row workspace `id` owns: an admin is its owner; someone whose
    /// assignments `used` says reach it uses it; a tenant administrator with `profiles.manage`
    /// sees its metadata (and moves or deletes it); anyone else nothing.
    pub(crate) fn workspace_row_access(
        &self,
        p: &Principal,
        id: &str,
        used: impl FnOnce() -> bool,
    ) -> Access {
        if self.authorizer.is_workspace_admin(p, id) {
            Access::Owner
        } else if used() {
            Access::Use
        } else if self.authorizer.permits(p, "profiles.manage", None) {
            Access::Metadata
        } else {
            Access::None
        }
    }

    /// Whether `p` sees the workspace `ws`'s profile `profile` (an admin, or an assignment
    /// covering it with a permission of its tool).
    fn sees_profile(&self, p: &Principal, ws: &str, profile: &StoredProfile) -> bool {
        sees(
            &self
                .authorizer
                .workspace_access(p, ws, Some(&target_of(&profile.id))),
            &profile.tool,
        )
    }

    /// Whether `p` may delete (or move out) a row of `owner` with `access`: an editor, or a
    /// tenant administrator with `profiles.manage` for a workspace's row (DOC-27 §3.2).
    pub(crate) fn may_remove(&self, p: &Principal, owner: &Ownership, access: Access) -> bool {
        access.may_edit()
            || (owner.workspace().is_some() && self.authorizer.permits(p, "profiles.manage", None))
    }

    /// Runs `write` (a store change that also removed the assignments scoped to the connection
    /// `profile`) under the management lock, then removes them from the policy in force. Returns
    /// what `write` returned with the policy before and after.
    pub(crate) fn unassigning<T>(
        &self,
        profile: &str,
        write: impl FnOnce() -> Result<T, ProfileError>,
    ) -> Result<(T, Arc<Policy>, Arc<Policy>), ProfileError> {
        let Some((lock, policy)) = &self.changes else {
            let current = self.authorizer.policy();
            return Ok((write()?, Arc::clone(&current), current));
        };
        let _guard = lock.blocking_lock();
        let before = policy.current();
        let out = write()?;
        let after = policy.update(|parts| {
            for w in parts.workspaces.values_mut() {
                w.assignments.retain(|a| {
                    crate::authz::policy::Where::parse(&a.at)
                        .and_then(|at| at.profile().map(str::to_owned))
                        .as_deref()
                        != Some(profile)
                });
            }
        });
        Ok((out, before, after))
    }

    /// Ends the sessions of the people who reached a row and no longer do (DOC-27 §3.6, reason
    /// `workspace_access_removed`): every live session whose user `had` reach under `before` and
    /// not `still` under `after`, `by` (who made the change) aside. Returns how many people.
    pub(crate) fn revoke_losers(
        &self,
        before: &Policy,
        after: &Policy,
        by: &str,
        had: impl Fn(&Policy, &str, &[String]) -> bool,
        still: impl Fn(&Policy, &str, &[String]) -> bool,
    ) -> usize {
        let Some(sessions) = &self.sessions else {
            return 0;
        };
        let mut revoked = std::collections::BTreeSet::new();
        for session in sessions.list() {
            if session.user == by || revoked.contains(&session.user) {
                continue;
            }
            if had(before, &session.user, &session.groups)
                && !still(after, &session.user, &session.groups)
            {
                sessions.revoke_user_because(
                    &session.user,
                    ambidex_axum::EndReason::WorkspaceAccessRemoved,
                    Some(by),
                );
                revoked.insert(session.user);
            }
        }
        revoked.len()
    }

    /// Whether the reads of [`crate::authz::catalogue::PROFILE_READS`] show `p` their own
    /// personal rows: only with `profiles.personal` (DOC-25 §3.4.7, "the owner's
    /// `profiles.personal`"). A person let in by `<tool>.read` alone sees the shared rows their
    /// roles cover and nothing else.
    pub fn reads_own(&self, p: &Principal) -> bool {
        self.authorizer
            .permits(p, crate::authz::catalogue::PROFILES_PERSONAL, None)
    }

    /// What `p` may do with `profile`.
    pub fn access(&self, p: &Principal, profile: &StoredProfile) -> Access {
        match &profile.owner {
            Ownership::Workspace { id } => {
                self.workspace_row_access(p, id, || self.sees_profile(p, id, profile))
            }
            Ownership::Personal { user } if *user == p.id => Access::Owner,
            Ownership::Personal { .. } => {
                if self.authorizer.permits(p, "profiles.manage", None) {
                    Access::Metadata
                } else {
                    Access::None
                }
            }
            Ownership::Shared => {
                let target = target_of(&profile.id);
                if self.authorizer.permits(p, "profiles.manage", Some(&target)) {
                    Access::Edit
                } else if self.authorizer.permits(
                    p,
                    &format!("{}.read", profile.tool),
                    Some(&target),
                ) {
                    Access::Use
                } else {
                    Access::None
                }
            }
        }
    }

    fn changed(&self, profile: &StoredProfile) {
        let event = AppEvent::ProfileChanged {
            id: profile.id.clone(),
            tool: profile.tool.clone(),
        };
        self.hub
            .publish_where(&event, |p| self.access(p, profile) > Access::None);
        // An open map source would go on with the address and the headers it had.
        if profile.tool == db::TOOL
            && !self
                .hub
                .values_on_profile::<db::mapsource::MapSource>(db::TOOL, &profile.id)
                .is_empty()
        {
            self.hub
                .release_profile(&profile.id, "the map source was changed");
        }
        // The Monitor's thresholds take effect at once on every open connection of the profile.
        if profile.tool == nats::TOOL {
            let thresholds =
                nats::monitor::rules::parse(profile.extras.get("monitor")).unwrap_or_default();
            for client in self
                .hub
                .values_on_profile::<nats::client::NatsClient>(nats::TOOL, &profile.id)
            {
                client.monitor.set_thresholds(thresholds.clone());
            }
        }
    }

    fn spec(tool: &str) -> Result<&'static ToolSpec, ProfileError> {
        spec::spec(tool).ok_or_else(|| invalid("tool", format!("no tool {tool:?} keeps profiles")))
    }

    /// The profile `id` as `p` may see it, with that access.
    pub fn get(&self, p: &Principal, id: &str) -> Result<(StoredProfile, Access), ProfileError> {
        let profile = self.store.profile(id)?.ok_or(ProfileError::NotFound)?;
        match self.access(p, &profile) {
            Access::None => Err(ProfileError::NotFound),
            access => Ok((profile, access)),
        }
    }

    /// Every profile `p` sees, of `tool` or of every tool.
    pub fn list(
        &self,
        p: &Principal,
        tool: Option<&str>,
    ) -> Result<Vec<(StoredProfile, Access)>, ProfileError> {
        Ok(self
            .store
            .profiles()?
            .into_iter()
            .filter(|profile| tool.is_none_or(|t| t == profile.tool))
            .filter_map(|profile| match self.access(p, &profile) {
                Access::None => None,
                access => Some((profile, access)),
            })
            .collect())
    }

    /// The secrets' status of a profile `p` sees.
    pub fn secret_status(&self, id: &str) -> Result<Vec<SecretStatus>, ProfileError> {
        Ok(self.vault.status(&self.store, &SecretOwner::profile(id))?)
    }

    fn may_create(&self, p: &Principal, owner: &Ownership) -> Result<(), ProfileError> {
        match owner {
            Ownership::Personal { user } => {
                if *user != p.id {
                    return Err(ProfileError::Forbidden(
                        "a personal profile is the caller's own".into(),
                    ));
                }
                if !self.allow_personal {
                    return Err(ProfileError::Forbidden(
                        "personal profiles are turned off on this server \
                         (policy.allow_personal_profiles)"
                            .into(),
                    ));
                }
                if !self
                    .authorizer
                    .permits(p, crate::authz::catalogue::PROFILES_PERSONAL, None)
                {
                    return Err(ProfileError::Forbidden(
                        "your roles do not let you keep personal profiles (profiles.personal)"
                            .into(),
                    ));
                }
                Ok(())
            }
            Ownership::Shared => {
                if self.authorizer.permits(p, "profiles.manage", None) {
                    Ok(())
                } else {
                    Err(ProfileError::Forbidden(
                        "shared profiles are made by those who hold profiles.manage".into(),
                    ))
                }
            }
            Ownership::Workspace { id } => {
                if !self.authorizer.policy().parts().workspaces.contains_key(id) {
                    return Err(invalid("owner.id", "there is no such workspace"));
                }
                if self.authorizer.is_workspace_admin(p, id) {
                    Ok(())
                } else {
                    Err(ProfileError::Forbidden(
                        "a workspace's connections are added by its admins".into(),
                    ))
                }
            }
        }
    }

    /// The personal quota of `user` (TSK-141): `adding` bytes more, as a new profile when
    /// `replacing` is `None`, else instead of that profile's record.
    fn within_quota(
        &self,
        user: &str,
        adding: usize,
        replacing: Option<&str>,
    ) -> Result<(), ProfileError> {
        let (count, bytes) = self.store.personal_usage(user, replacing)?;
        if replacing.is_none() && count >= MAX_PERSONAL_PROFILES {
            return Err(ProfileError::Conflict(format!(
                "you keep {count} personal profiles, the most this server allows \
                 ({MAX_PERSONAL_PROFILES}): delete one first"
            )));
        }
        if bytes.saturating_add(adding) > MAX_PERSONAL_BYTES {
            return Err(ProfileError::Conflict(format!(
                "your personal profiles would take {} bytes, more than this server keeps for one \
                 person ({MAX_PERSONAL_BYTES}): make them smaller or delete one first",
                bytes.saturating_add(adding)
            )));
        }
        Ok(())
    }

    fn may_use_host(
        &self,
        p: &Principal,
        spec: &ToolSpec,
        fields: &Value,
    ) -> Result<(), ProfileError> {
        if spec.uses_host_access(fields) && !self.authorizer.permits(p, "profiles.hostAccess", None)
        {
            return Err(ProfileError::Forbidden(
                "this profile reaches the server's own machine: saving it needs profiles.hostAccess"
                    .into(),
            ));
        }
        Ok(())
    }

    /// [`Self::may_use_host`] by the record and the line it keeps or takes (`from`, `method`;
    /// `None` without one): a Docker socket on an SSH host is that host's, not this machine's, and
    /// needs no host access (DOC-29 "Docker"). A socket reached from this server, from nothing or
    /// without a line is the server's own.
    pub(crate) fn may_use_host_by(
        &self,
        p: &Principal,
        spec: &ToolSpec,
        fields: &Value,
        from: Option<&tree::Parent>,
        method: tree::LineMethod,
    ) -> Result<(), ProfileError> {
        if spec.tool == "docker" && docker::socket_on_host(fields, from, method).is_some() {
            return Ok(());
        }
        self.may_use_host(p, spec, fields)
    }

    /// Writes the secrets of `owner` (a profile, an SSH host) in a write transaction.
    pub(crate) fn write_secrets(
        &self,
        write: &redb::WriteTransaction,
        owner: &SecretOwner,
        set: &[(String, Secret)],
        remove: &[&str],
        by: &str,
        at: u64,
    ) -> Result<Vec<String>, WriteError> {
        let owner = owner.clone();
        let (mut secrets, mut meta) = crate::secrets::table::open_tables(write)?;
        let mut removed = Vec::new();
        for field in remove {
            if crate::secrets::table::remove_in(&mut secrets, &owner, field)? {
                removed.push((*field).to_owned());
            }
        }
        let keyring = self.vault.keyring();
        for (field, value) in set {
            crate::secrets::table::put_in(
                &mut secrets,
                &mut meta,
                &owner,
                field,
                keyring.active().id(),
                crate::secrets::MAX_WRAPS_PER_KEK,
                |version| {
                    self.vault
                        .seal_entry(&keyring, &owner, field, version, value, by, at)
                },
            )?;
        }
        Ok(removed)
    }

    /// The logins to vaults given with an API's save, as they are kept (DOC-40 §5).
    fn open_vault_logins(
        &self,
        secrets: &mut BTreeMap<String, String>,
    ) -> Result<(), ProfileError> {
        crate::vaults::login::open(&self.hub.vaults(), secrets)
            .map_err(|(field, why)| invalid(&format!("secrets.{field}"), why))
    }

    /// `profiles.create` and the body of `profiles.import`.
    #[allow(clippy::too_many_arguments, reason = "the record's parts")]
    pub fn create(
        &self,
        p: &Principal,
        tool: &str,
        version: Option<u32>,
        owner: Ownership,
        draft: Draft,
        mut secrets: BTreeMap<String, String>,
        import: Option<&str>,
        host: Option<ssh_hosts::PendingHost>,
        now_ms: u64,
    ) -> Result<StoredProfile, ProfileError> {
        let spec = Self::spec(tool)?;
        self.may_create(p, &owner)?;
        let name = check_name(draft.name.as_deref().unwrap_or_default())?;
        let color = draft.color.flatten();
        check_color(&color)?;
        let mut fields = draft
            .fields
            .unwrap_or_else(|| Value::Object(Default::default()));
        let extras = draft
            .extras
            .unwrap_or_else(|| Value::Object(Default::default()));
        if tool == api_tool::TOOL {
            certificates::open(&mut fields, &mut secrets)?;
            self.open_vault_logins(&mut secrets)?;
        }
        check_record(spec, &fields, &extras)?;
        if tool == api_tool::TOOL {
            api_tool::check_fields(&mut fields)?;
        }
        if tool == "docker" {
            docker::check_fields(
                &p.id,
                None,
                &mut fields,
                import.is_some(),
                &now_text(now_ms),
            )?;
        }
        if let Ownership::Personal { user } = &owner {
            self.within_quota(user, record_bytes(&fields, &extras), None)?;
        }
        let version = version.unwrap_or(spec.version);
        if version == 0 || version > spec.version {
            return Err(invalid(
                "version",
                format!(
                    "{tool} profiles are at version {} on this server",
                    spec.version
                ),
            ));
        }
        let secrets = check_secrets(spec, &fields, secrets)?;
        let now = now_text(now_ms);
        let profile = StoredProfile {
            id: new_id(now_ms),
            tool: tool.to_owned(),
            version,
            name,
            color,
            fields,
            extras,
            owner,
            etag: 0,
            created_at: now.clone(),
            updated_at: now,
            created_by: p.id.clone(),
            updated_by: p.id.clone(),
        };
        if let Some(host) = &host {
            self.check_link(&profile.owner, &profile.fields, Some(&host.row))?;
        } else {
            self.check_link(&profile.owner, &profile.fields, None)?;
        }
        if import.is_some() {
            // An old file's profile names its file's route, kept until `lines.adopt` (DOC-29).
            self.check_route_link(tool, &profile.owner, &profile.fields)?;
        } else {
            routes::refuse_route(&profile.fields)?;
        }
        let thing = tree::Thing::Connection {
            id: profile.id.clone(),
        };
        let planned = match &draft.line {
            Some(spec) => {
                let planned = self.plan_line(p, &thing, spec)?;
                lines::check_connection_line(tool, &profile.fields, &planned.fields)?;
                Some(planned)
            }
            None => None,
        };
        match &planned {
            Some(l) => self.may_use_host_by(
                p,
                spec,
                &profile.fields,
                l.fields.from.as_ref(),
                l.fields.method,
            )?,
            None => self.may_use_host(p, spec, &profile.fields)?,
        }
        let line_owner = profile.owner.clone();
        let mut refused = None;
        let stored = self
            .store
            .put_profile(profile, None, |write, stored| {
                if let Some(host) = host {
                    self.put_pending_host(write, host, &p.id, now_ms)?;
                }
                if let Some(planned) = planned {
                    self.write_line_in(write, &p.id, &line_owner, planned, &mut refused, now_ms)?;
                }
                self.write_secrets(
                    write,
                    &SecretOwner::profile(&stored.id),
                    &secrets,
                    &[],
                    &p.id,
                    now_ms,
                )?;
                if let Some(source) = import {
                    table::record_import(write, &p.id, source, &stored.id)?;
                }
                Ok(())
            })
            .map_err(|e| refused.take().unwrap_or_else(|| e.into()))?;
        self.changed(&stored);
        Ok(stored)
    }

    /// `profiles.update`: the parts given, at `etag`. Returns the profile, the secrets that
    /// were removed because their target changed (§3.4.8), and how many people lost their own
    /// credentials for an API with them (DOC-30 §3.9.2).
    pub fn update(
        &self,
        p: &Principal,
        id: &str,
        etag: u64,
        draft: Draft,
        mut secrets: BTreeMap<String, String>,
        now_ms: u64,
    ) -> Result<(StoredProfile, Vec<String>, u32), ProfileError> {
        let (current, access) = self.get(p, id)?;
        if !access.may_edit() {
            return Err(ProfileError::Forbidden(
                "you may not edit this profile".into(),
            ));
        }
        let spec = Self::spec(&current.tool)?;
        let mut next = current.clone();
        if let Some(name) = &draft.name {
            next.name = check_name(name)?;
        }
        if let Some(color) = draft.color {
            check_color(&color)?;
            next.color = color;
        }
        if let Some(fields) = draft.fields {
            next.fields = fields;
        }
        if let Some(extras) = draft.extras {
            next.extras = extras;
        }
        let line = draft.line;
        if next.tool == api_tool::TOOL {
            certificates::open(&mut next.fields, &mut secrets)?;
            self.open_vault_logins(&mut secrets)?;
        }
        check_record(spec, &next.fields, &next.extras)?;
        if next.tool == api_tool::TOOL {
            api_tool::check_fields(&mut next.fields)?;
        }
        if next.tool == "docker" {
            docker::check_fields(
                &p.id,
                Some(&current.fields),
                &mut next.fields,
                false,
                &now_text(now_ms),
            )?;
        }
        if let Ownership::Personal { user } = &next.owner {
            self.within_quota(
                user,
                record_bytes(&next.fields, &next.extras),
                Some(&current.id),
            )?;
        }
        self.check_link(&next.owner, &next.fields, None)?;
        routes::refuse_route(&next.fields)?;
        let secrets = check_secrets(spec, &next.fields, secrets)?;
        let thing = tree::Thing::Connection { id: id.to_owned() };
        let stored_line = self.line_of(&thing)?;
        let planned = match &line {
            Some(spec) => Some(self.plan_line(p, &thing, spec)?),
            None => None,
        };
        // The line the connection keeps or takes must fit it (a route beside it, another host).
        let kept = planned.as_ref().map(|l| &l.fields).or(stored_line.as_ref());
        if let Some(after) = kept {
            lines::check_connection_line(&next.tool, &next.fields, after)?;
        }
        match kept {
            Some(l) => self.may_use_host_by(p, spec, &next.fields, l.from.as_ref(), l.method)?,
            None => self.may_use_host(p, spec, &next.fields)?,
        }
        let (unbind_all, api_unbound) = unbinding(
            spec,
            &current,
            &next.fields,
            stored_line.as_ref(),
            planned.as_ref(),
        );
        let unbind: Vec<&str> = unbind_all
            .into_iter()
            .filter(|f| !secrets.iter().any(|(set, _)| set == f))
            .collect();
        next.updated_at = now_text(now_ms);
        next.updated_by = p.id.clone();
        let mut removed = Vec::new();
        let mut people = 0;
        let owner = next.owner.clone();
        let mut refused = None;
        let stored = self
            .store
            .put_profile(next, Some(etag), |write, stored| {
                if let Some(planned) = planned {
                    self.write_line_in(write, &p.id, &owner, planned, &mut refused, now_ms)?;
                }
                removed = self.write_secrets(
                    write,
                    &SecretOwner::profile(&stored.id),
                    &secrets,
                    &unbind,
                    &p.id,
                    now_ms,
                )?;
                if let Some(unbound) = &api_unbound {
                    let set = |f: &str| secrets.iter().any(|(s, _)| s == f);
                    removed.extend(api_tool::remove_in(
                        write,
                        &SecretOwner::profile(&stored.id),
                        |f| unbound.covers(f) && !set(f),
                    )?);
                    people = api_tool::remove_people_in(write, &stored.id, |f| unbound.covers(f))?;
                }
                Ok(())
            })
            .map_err(|e| refused.take().unwrap_or_else(|| e.into()))?;
        self.changed(&stored);
        Ok((stored, removed, people))
    }

    /// `profiles.duplicate`: a copy named `name`, owned by the caller (personal) or shared like
    /// the source; its secrets are copied only when the caller may edit the source and the copy
    /// has the same owner (DOC-21 Open question 22).
    pub fn duplicate(
        &self,
        p: &Principal,
        id: &str,
        name: &str,
        now_ms: u64,
    ) -> Result<(StoredProfile, bool), ProfileError> {
        let (source, access) = self.get(p, id)?;
        if !access.may_use() {
            return Err(ProfileError::Forbidden(
                "you may not copy this profile".into(),
            ));
        }
        let owner = match (&source.owner, access) {
            (Ownership::Shared, Access::Edit) => Ownership::Shared,
            // A workspace admin's copy stays the workspace's (team credentials never leave with
            // one person, DOC-27 OQ 10); an assigned person's copy is their own, without secrets.
            (Ownership::Workspace { .. }, Access::Owner) => source.owner.clone(),
            _ => Ownership::Personal { user: p.id.clone() },
        };
        let copy_secrets = access.may_edit() && owner == source.owner;
        let secrets = if copy_secrets {
            let owner = SecretOwner::profile(&source.id);
            self.vault
                .status(&self.store, &owner)?
                .into_iter()
                .map(|s| {
                    let value = self
                        .vault
                        .get(&self.store, &owner, &s.field)?
                        .and_then(|v| v.as_str().map(str::to_owned))
                        .unwrap_or_default();
                    Ok((s.field, value))
                })
                .collect::<Result<BTreeMap<_, _>, crate::secrets::SecretError>>()?
        } else {
            BTreeMap::new()
        };
        let draft = Draft {
            name: Some(name.to_owned()),
            color: Some(source.color.clone()),
            fields: Some(source.fields.clone()),
            extras: Some(source.extras.clone()),
            line: self.duplicate_line(
                &tree::Thing::Connection {
                    id: source.id.clone(),
                },
                copy_secrets,
            )?,
        };
        let copy = self.create(
            p,
            &source.tool,
            Some(source.version),
            owner,
            draft,
            secrets,
            None,
            None,
            now_ms,
        )?;
        Ok((copy, copy_secrets))
    }

    /// `profiles.delete`: the profile, its secrets and its import rows. `name` must be the
    /// profile's (the confirmation phrase).
    pub fn delete(&self, p: &Principal, id: &str, name: &str) -> Result<Ownership, ProfileError> {
        let (current, access) = self.get(p, id)?;
        if !self.may_remove(p, &current.owner, access) {
            return Err(ProfileError::Forbidden(
                "you may not delete this profile".into(),
            ));
        }
        if current.name != name {
            return Err(invalid("name", "is not the profile's name"));
        }
        let now = security_types::unix_now_ms();
        let ((), before, after) = self.unassigning(id, || {
            self.store
                .delete_row(table::PROFILES, SecretOwner::profile(id), |write| {
                    connection_gone_in(write, id, now)
                })?;
            Ok(())
        })?;
        self.hub.release_profile(id, "the profile was deleted");
        if let Some(ws) = current.owner.workspace() {
            let tool = current.tool.clone();
            self.revoke_losers(
                &before,
                &after,
                &p.id,
                |policy, user, groups| policy_sees(policy, user, groups, ws, &tool, id),
                |_, _, _| false,
            );
        }
        self.changed(&current);
        Ok(current.owner)
    }

    /// `secrets.set` on a profile the caller may edit.
    pub fn set_secret(
        &self,
        p: &Principal,
        id: &str,
        field: &str,
        value: String,
        now_ms: u64,
    ) -> Result<SecretStatus, ProfileError> {
        let (profile, access) = self.get(p, id)?;
        if !access.may_edit() {
            return Err(ProfileError::Forbidden(
                "you may not set this profile's secrets".into(),
            ));
        }
        let spec = Self::spec(&profile.tool)?;
        let mut checked = check_secrets(
            spec,
            &profile.fields,
            BTreeMap::from([(field.to_owned(), value)]),
        )?;
        let Some((field, value)) = checked.pop() else {
            return Err(invalid("value", "empty: remove the secret instead"));
        };
        let status = self.vault.set(
            &self.store,
            &SecretOwner::profile(id),
            &field,
            &value,
            &p.id,
            now_ms,
        )?;
        self.changed(&profile);
        Ok(status)
    }

    /// `secrets.remove` on a profile the caller may edit; whether it was set.
    pub fn remove_secret(
        &self,
        p: &Principal,
        id: &str,
        field: &str,
    ) -> Result<bool, ProfileError> {
        let (profile, access) = self.get(p, id)?;
        if !access.may_edit() {
            return Err(ProfileError::Forbidden(
                "you may not remove this profile's secrets".into(),
            ));
        }
        let spec = Self::spec(&profile.tool)?;
        if !spec.is_secret(field) {
            return Err(invalid(
                "field",
                format!("{} profiles have no secret {field:?}", spec.tool),
            ));
        }
        let removed = self
            .vault
            .remove(&self.store, &SecretOwner::profile(id), field)?;
        self.changed(&profile);
        Ok(removed)
    }

    /// `profiles.import` (§3.4.9): a browser record as a profile, once per `(user, sourceId)`.
    /// Returns the profile and whether this call made it.
    #[allow(clippy::too_many_arguments, reason = "the import's parts")]
    pub fn import(
        &self,
        p: &Principal,
        source_id: &str,
        tool: &str,
        version: u32,
        owner: Ownership,
        draft: Draft,
        secrets: BTreeMap<String, String>,
        now_ms: u64,
    ) -> Result<(StoredProfile, bool), ProfileError> {
        if source_id.is_empty() || source_id.len() > 128 {
            return Err(invalid("sourceId", "1 to 128 characters"));
        }
        if let Some(id) = self.store.imported(&p.id, source_id)?
            && let Ok((profile, _)) = self.get(p, &id)
        {
            return Ok((profile, false));
        }
        // A Docker profile of version 1 holds its SSH login: it becomes an SSH host (or names an
        // identical one the owner has) and a profile of version 2 (DOC-23 (z)).
        let (version, draft, secrets, host) = if tool == "docker" && version < 2 {
            self.may_create(p, &owner)?;
            self.docker_v1_to_v2(p, &owner, draft, secrets, now_ms)?
        } else {
            (version, draft, secrets, None)
        };
        let profile = self.create(
            p,
            tool,
            Some(version),
            owner,
            draft,
            secrets,
            Some(source_id),
            host,
            now_ms,
        )?;
        Ok((profile, true))
    }

    /// Whether `p` may move a row of `from` (where they have `access`) to `to` (DOC-27 §3.4,
    /// OQ 10): into a workspace W needs to be W's admin and to edit it where it is (a personal
    /// one only by its owner, a shared one with `profiles.manage`, another workspace's as its
    /// admin or a tenant administrator); out of a workspace to shared needs `profiles.manage`; a
    /// workspace's never becomes personal. Secrets are bound to the row's id, not its owner, so
    /// they move with it unchanged.
    pub(crate) fn may_move(
        &self,
        p: &Principal,
        from: &Ownership,
        to: &Ownership,
        access: Access,
    ) -> Result<(), ProfileError> {
        if from == to {
            return Err(invalid("owner", "it has this owner already"));
        }
        let manage = || self.authorizer.permits(p, "profiles.manage", None);
        match (from, to) {
            (Ownership::Workspace { .. }, Ownership::Personal { .. }) => {
                Err(ProfileError::Forbidden(
                    "a workspace's connection never becomes personal: its credentials stay with \
                     the workspace (copy its settings into a new connection of your own instead)"
                        .into(),
                ))
            }
            (_, Ownership::Personal { .. }) => Err(ProfileError::Forbidden(
                "a connection becomes another person's only by admin.profiles.transfer".into(),
            )),
            (_, Ownership::Workspace { id }) => {
                if !self.authorizer.policy().parts().workspaces.contains_key(id) {
                    return Err(invalid("owner.id", "there is no such workspace"));
                }
                if !self.authorizer.is_workspace_admin(p, id) {
                    return Err(ProfileError::Forbidden(
                        "moving a connection into a workspace needs to be its admin".into(),
                    ));
                }
                match from {
                    Ownership::Personal { user } if *user == p.id => Ok(()),
                    // Not even a tenant administrator: it would hand the person's credentials to
                    // the workspace.
                    Ownership::Personal { .. } => Err(ProfileError::Forbidden(
                        "only its owner moves a personal connection into a workspace".into(),
                    )),
                    Ownership::Shared if manage() => Ok(()),
                    Ownership::Shared => Err(ProfileError::Forbidden(
                        "moving a shared connection needs profiles.manage".into(),
                    )),
                    Ownership::Workspace { .. } if self.may_remove(p, from, access) => Ok(()),
                    Ownership::Workspace { .. } => Err(ProfileError::Forbidden(
                        "moving a connection out of a workspace needs to be its admin".into(),
                    )),
                }
            }
            (Ownership::Workspace { .. }, Ownership::Shared) if manage() => Ok(()),
            (Ownership::Workspace { .. }, Ownership::Shared) => Err(ProfileError::Forbidden(
                "making a workspace's connection shared needs profiles.manage".into(),
            )),
            (_, Ownership::Shared) => Err(ProfileError::Forbidden(
                "a connection moves into, out of or between workspaces (DOC-27 §3.4)".into(),
            )),
        }
    }

    /// Whether the person (`user`, whose session carries `groups`) reaches the profile `id` of
    /// `tool` once `to` owns it: in a workspace, as an admin or by an assignment covering it; when
    /// shared, through a role holding `<tool>.read` on it (or `profiles.manage`).
    pub(crate) fn reaches(
        policy: &Policy,
        to: &Ownership,
        tool: &str,
        id: &str,
        user: &str,
        groups: &[String],
    ) -> bool {
        match to {
            Ownership::Workspace { id: ws } => policy_sees(policy, user, groups, ws, tool, id),
            Ownership::Shared => {
                let in_force = policy.in_force(user, groups);
                policy.holds_everywhere(&in_force, "profiles.manage")
                    || policy.holds_on(&in_force, &format!("{tool}.read"), &target_of(id), false)
            }
            Ownership::Personal { user: owner } => owner == user,
        }
    }

    /// `profiles.move` (DOC-27 §3.4): gives the profile to `to` by the
    /// move rules (`may_move`). An SSH host it names that `to` does not own is
    /// refused (`sshHostId`) until a replacement of `to`'s is given. Its live connections end; moved out of a group, the sessions of the people who
    /// lose it end too.
    #[allow(clippy::too_many_arguments, reason = "the move's parts")]
    pub fn move_profile(
        &self,
        p: &Principal,
        id: &str,
        to: Ownership,
        host: Option<&str>,
        line: Option<&tree::LineSpec>,
        now_ms: u64,
    ) -> Result<(StoredProfile, Vec<String>, u32), ProfileError> {
        let (current, access) = self.get(p, id)?;
        self.may_move(p, &current.owner, &to, access)?;
        let thing = tree::Thing::Connection { id: id.to_owned() };
        let stored_line = self.line_of(&thing)?;
        let planned = self.moved_line(p, &thing, line, &self.tree()?)?;
        let mut next = current.clone();
        next.owner = to.clone();
        if let Some(fields) = next.fields.as_object_mut()
            && let Some(h) = host
        {
            fields.insert(
                ssh_hosts::HOST_FIELD.to_owned(),
                Value::String(h.to_owned()),
            );
        }
        if let Some(h) = ssh_hosts::host_id_of(&next.fields)
            && let Some(row) = self.store.ssh_host(h)?
            && row.owner != to
        {
            return Err(invalid(
                "sshHostId",
                format!(
                    "this profile names the SSH host {}, which its new owner does not own: choose \
                     one of theirs",
                    row.name
                ),
            ));
        }
        self.check_link(&next.owner, &next.fields, None)?;
        routes::refuse_route(&next.fields)?;
        if let Some(planned) = &planned {
            lines::check_connection_line(&next.tool, &next.fields, &planned.fields)?;
            // A socket the move takes from an SSH host to this server becomes the server's own.
            if line.is_some() {
                self.may_use_host_by(
                    p,
                    Self::spec(&next.tool)?,
                    &next.fields,
                    planned.fields.from.as_ref(),
                    planned.fields.method,
                )?;
            }
        }
        // A move taking another way (a new Reached from, another SSH host) unbinds its secrets as
        // an edit of the same does (DOC-30 OQ 55).
        let (unbind, api_unbound) = unbinding(
            Self::spec(&current.tool)?,
            &current,
            &next.fields,
            stored_line.as_ref(),
            planned.as_ref(),
        );
        next.updated_at = now_text(now_ms);
        next.updated_by = p.id.clone();
        let mut refused = None;
        let mut removed = Vec::new();
        let mut people = 0;
        // The assignments scoped to it stay with the workspace it leaves: they go (DOC-27 §3.4).
        let (stored, before, after) = self.unassigning(id, || {
            self.store
                .put_profile(next, Some(current.etag), |write, _| {
                    crate::store::workspaces::unassign_connection_in(write, id, now_ms)
                        .map_err(|e| WriteError::Store(e.0))?;
                    if let Some(planned) = planned {
                        self.write_line_in(write, &p.id, &to, planned, &mut refused, now_ms)?;
                    }
                    let owner = SecretOwner::profile(id);
                    removed = self.write_secrets(write, &owner, &[], &unbind, &p.id, now_ms)?;
                    if let Some(unbound) = &api_unbound {
                        removed.extend(api_tool::remove_in(write, &owner, |f| unbound.covers(f))?);
                        people = api_tool::remove_people_in(write, id, |f| unbound.covers(f))?;
                    }
                    Ok(())
                })
                .map_err(|e| refused.take().unwrap_or_else(|| e.into()))
        })?;
        self.hub
            .release_profile(id, "the profile moved to another owner");
        if let Some(ws) = current.owner.workspace() {
            let (tool, to) = (stored.tool.clone(), to.clone());
            self.revoke_losers(
                &before,
                &after,
                &p.id,
                |policy, user, groups| policy_sees(policy, user, groups, ws, &tool, id),
                |policy, user, groups| Self::reaches(policy, &to, &tool, id, user, groups),
            );
        }
        self.changed(&current);
        self.changed(&stored);
        Ok((stored, removed, people))
    }

    /// `admin.profiles.transfer`: personal profiles change owner; their secrets stay with them.
    /// One at a time: the profiles moved (with the owner each had), and the refusal that stopped
    /// the rest, if any, so the audit detail names what moved either way.
    pub fn transfer(
        &self,
        ids: &[String],
        to_user: &str,
        by: &str,
        now_ms: u64,
    ) -> (Vec<(String, Ownership)>, Option<ProfileError>) {
        let mut moved = Vec::new();
        let refused = self
            .transfer_into(ids, to_user, by, now_ms, &mut moved)
            .err();
        (moved, refused)
    }

    fn transfer_into(
        &self,
        ids: &[String],
        to_user: &str,
        by: &str,
        now_ms: u64,
        moved: &mut Vec<(String, Ownership)>,
    ) -> Result<(), ProfileError> {
        // Only to a person the server knows: a mistyped id would leave the profiles to nobody.
        let known = match ambidex_axum::accounts::account_id_of(to_user) {
            Some(account) => self.store.account(account).map(|a| a.is_some()),
            None => self.store.oidc_user(to_user).map(|u| u.is_some()),
        }
        .map_err(|e| ProfileError::Store(e.0))?;
        if !known {
            return Err(invalid(
                "toUserId",
                format!("no user {to_user:?} (an OIDC user exists once they signed in)"),
            ));
        }
        for id in ids {
            let current = self.store.profile(id)?.ok_or(ProfileError::NotFound)?;
            // Only personal profiles: a shared or a workspace's one never goes to one person (a
            // team's credentials never leave with one person, DOC-27 OQ 10).
            if !matches!(current.owner, Ownership::Personal { .. }) {
                return Err(invalid(
                    "profileIds",
                    format!("{id} is not a personal profile"),
                ));
            }
            let to = Ownership::Personal {
                user: to_user.to_owned(),
            };
            if current.owner == to {
                return Err(invalid("toUserId", format!("{id} has this owner already")));
            }
            let mut next = current.clone();
            next.owner = to;
            next.updated_at = now_text(now_ms);
            next.updated_by = by.to_owned();
            let thing = tree::Thing::Connection { id: id.clone() };
            // Its Reached from goes with it, unconfirmed; one from the old owner's things becomes
            // reached from nothing until the new owner chooses one ((ag)).
            let handed = lines::handed_line(&thing, true, &self.tree()?)?;
            let owner = next.owner.clone();
            let mut refused = None;
            let stored = self
                .store
                .put_profile(next, Some(current.etag), |write, _| {
                    if let Some(planned) = handed {
                        self.write_line_in(write, by, &owner, planned, &mut refused, now_ms)?;
                    }
                    Ok(())
                })
                .map_err(|e| refused.take().unwrap_or_else(|| e.into()))?;
            // The previous owner's connections end with their right to use it.
            self.hub
                .release_profile(id, "the profile was given to another user");
            self.changed(&current);
            self.changed(&stored);
            moved.push((id.clone(), current.owner));
        }
        Ok(())
    }
}

/// What goes with a connection deleted in `write`, besides its row and its own secrets: its
/// workspace assignments, its remembered Compose projects, an API's spec copy and versions and
/// every person's rows and own credentials for it (DOC-30 §3.11), every person's schema snapshots
/// of it (DOC-33 Open question 10), and the line into it.
pub(crate) fn connection_gone_in(
    write: &redb::WriteTransaction,
    id: &str,
    now: u64,
) -> Result<(), WriteError> {
    crate::store::workspaces::unassign_connection_in(write, id, now)
        .map_err(|e| WriteError::Store(e.0))?;
    crate::store::compose::forget_connection_in(write, id).map_err(|e| WriteError::Store(e.0))?;
    crate::store::api_specs::forget_in(write, id).map_err(|e| WriteError::Store(e.0))?;
    crate::store::api_mine::forget_in(write, id).map_err(|e| WriteError::Store(e.0))?;
    crate::store::db_snapshots::forget_connection_in(write, id)
        .map_err(|e| WriteError::Store(e.0))?;
    api_tool::remove_people_in(write, id, |_| true)?;
    ProfileService::delete_line_in(write, &tree::Thing::Connection { id: id.to_owned() })
}

/// Whether `access` lets someone see a connection of `tool`: an admin, or an assigned permission
/// of that tool.
pub(crate) fn sees(access: &WorkspaceAccess, tool: &str) -> bool {
    match access {
        WorkspaceAccess::Admin => true,
        WorkspaceAccess::Assigned(perms) => perms
            .iter()
            .any(|p| crate::authz::catalogue::tool_of(p) == Some(tool)),
        WorkspaceAccess::None => false,
    }
}

/// [`sees`] for `user` (whose session carries `groups`) and the profile `id` of `tool` in
/// workspace `ws`, under `policy`.
pub(crate) fn policy_sees(
    policy: &Policy,
    user: &str,
    groups: &[String],
    ws: &str,
    tool: &str,
    id: &str,
) -> bool {
    sees(
        &policy.workspace_access(user, groups, ws, Some(&target_of(id))),
        tool,
    )
}

/// Whether `user` reached a row of workspace `ws` that the profiles `users` (id, tool) name: as
/// an admin, or by seeing one of them (DOC-27 §3.6, an SSH host or a route).
pub(crate) fn reached_row(
    policy: &Policy,
    user: &str,
    groups: &[String],
    ws: &str,
    users: &[(String, String)],
) -> bool {
    policy.is_workspace_admin(user, ws)
        || users
            .iter()
            .any(|(id, tool)| policy_sees(policy, user, groups, ws, tool, id))
}

/// Whether `user` still reaches an SSH host or a route once `to` owns it: an admin of a
/// workspace, or `profiles.manage` for a shared one.
pub(crate) fn reaches_row(policy: &Policy, to: &Ownership, user: &str, groups: &[String]) -> bool {
    match to {
        Ownership::Workspace { id } => policy.is_workspace_admin(user, id),
        Ownership::Shared => {
            policy.holds_everywhere(&policy.in_force(user, groups), "profiles.manage")
        }
        Ownership::Personal { user: owner } => owner == user,
    }
}

/// An owner as the audit detail names it: `personal:<user>`, `shared` or `workspace:<id>`.
pub fn owner_label(owner: &Ownership) -> String {
    match owner {
        Ownership::Personal { user } => format!("personal:{user}"),
        Ownership::Shared => "shared".into(),
        Ownership::Workspace { id } => format!("workspace:{id}"),
    }
}

/// [`ProfileOwners`] from the store, for the Authorizer.
pub struct StoreOwners(pub Arc<Store>);

impl ProfileOwners for StoreOwners {
    fn owner(&self, profile: &str) -> Option<ProfileOwner> {
        let stored = self.0.profile(profile).ok()??;
        Some(match stored.owner {
            Ownership::Personal { user } => ProfileOwner::Personal {
                user,
                tool: stored.tool,
            },
            Ownership::Shared => ProfileOwner::Shared,
            Ownership::Workspace { id } => ProfileOwner::Workspace {
                id,
                tool: stored.tool,
            },
        })
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::json_len;

    #[test]
    fn json_len_is_the_length_serde_json_writes() {
        for value in [
            json!({}),
            json!(null),
            json!({ "servers": ["nats://a:4222"], "n": 1.5, "on": true }),
            json!({ "quote\"and\\slash": "line\nbreak\ttab\u{1}", "é": "日本語 🦀" }),
            json!({ "blob": "x".repeat(70_000), "nested": [[{ "a": [] }]] }),
        ] {
            assert_eq!(
                json_len(&value),
                serde_json::to_vec(&value).unwrap().len(),
                "{value}"
            );
        }
    }
}
