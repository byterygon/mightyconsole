//! Changing who may do what (DOC-25 §3.3.5, §3.3.7): the state behind the management
//! procedures ([`crate::admin_api`]) and the rules every change follows.
//!
//! A change is computed on a copy of the policy, checked, written to the store, and only then put
//! in force, all under one lock, so the store and the policy in force never disagree:
//!
//! - **The last administrator** (DOC-25 §3.2.7): a change that would leave no enabled user
//!   holding `admin` unscoped (directly, through a mapping of their groups at their last sign-in,
//!   or as the default administrator) and no pinned mapping granting it is refused with
//!   `FailedPrecondition` "this would remove the last administrator".
//! - **Losing permissions ends sessions** (DOC-25 §3.2.4): after a change, every live session
//!   whose user lost a permission (or a scope of one) is revoked, so streams and subscriptions
//!   authorized before it end. Gains apply to the next call without that. What a workspace
//!   gives counts too (DOC-27 §3.6): being its admin, and the permissions of the assignments
//!   naming the person or their groups, where each applies; a loss there (an assignment removed
//!   or narrowed, an admin removed, a workspace deleted, a group losing a member, a role used by
//!   an assignment losing a permission) ends the sessions with the reason
//!   `workspace_access_removed`.

use std::collections::BTreeSet;
use std::sync::Arc;

use ambidex_axum::LoginSessions;
use security_types::Scope;
use tokio::sync::Mutex;

use crate::authz::catalogue;
use crate::authz::policy::{InForce, Policy, PolicyHandle, PolicyParts};
use crate::sessions::McAccounts;
use crate::store::Store;

/// Why a change was refused.
#[derive(Debug, Clone)]
pub enum ChangeError {
    /// It would leave no administrator.
    LastAdministrator,
    /// The store did not take it.
    Store(String),
    /// A rule of the change refused it (checked under the lock, against the policy in force or
    /// in the store's transaction): the caller's answer as it is.
    Refused(Box<ambidex::RpcError<crate::core::ToolError>>),
}

impl From<String> for ChangeError {
    fn from(e: String) -> ChangeError {
        ChangeError::Store(e)
    }
}

impl std::fmt::Display for ChangeError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ChangeError::LastAdministrator => {
                f.write_str("this would remove the last administrator")
            }
            ChangeError::Store(e) => write!(f, "the store: {e}"),
            ChangeError::Refused(e) => f.write_str(&e.message),
        }
    }
}

/// What the management procedures change, and the lock their changes take.
pub struct Management {
    pub store: Arc<Store>,
    pub policy: PolicyHandle,
    pub sessions: Arc<LoginSessions>,
    /// The built-in accounts (`None` when the server has none mounted, in tests).
    pub accounts: Option<McAccounts>,
    /// Where the management procedures leave the detail of their audit entries.
    pub notes: crate::audit::AuditNotes,
    changes: Arc<Mutex<()>>,
}

/// (permission, where) pairs a user holds.
type Grants = BTreeSet<(String, String)>;

/// What being a workspace's admin gives, on `workspace:<id>`.
pub const WORKSPACE_ADMIN_GRANT: &str = "workspace.admin";

/// What a user holds, to tell whether a change takes something away: every (permission, scope)
/// pair of their assignments in force, and what workspaces give (DOC-27 §3.6): on
/// `workspace:<id>`, `workspace.admin` and every permission a role may hold for an admin, and on
/// `workspace:<id>@<where>` the permissions of each assignment naming them or their groups.
/// Nothing for a disabled user. The second set is the workspaces' part.
fn grants(policy: &Policy, user: &str, groups: &[String]) -> (Grants, Grants) {
    let mut out = BTreeSet::new();
    let mut by_workspaces = BTreeSet::new();
    if policy.is_disabled(user) {
        return (out, by_workspaces);
    }
    for a in policy.in_force(user, groups) {
        let scope = serde_json::to_string(&a.scope).unwrap_or_default();
        for perm in policy.role_permissions(&a.role).into_iter().flatten() {
            out.insert((perm.clone(), scope.clone()));
        }
    }
    for (id, admin) in policy.workspaces_of(user, groups) {
        if admin {
            let on = format!("workspace:{id}");
            by_workspaces.insert((WORKSPACE_ADMIN_GRANT.to_owned(), on.clone()));
            for perm in catalogue::all() {
                if catalogue::role_may_hold(&perm) {
                    by_workspaces.insert((perm, on.clone()));
                }
            }
        }
        for a in policy.assignments_of(user, groups, &id) {
            let on = format!("workspace:{id}@{}", a.at);
            for perm in policy.role_permissions(&a.role).into_iter().flatten() {
                by_workspaces.insert((perm.clone(), on.clone()));
            }
        }
    }
    out.extend(by_workspaces.iter().cloned());
    (out, by_workspaces)
}

/// Whether a workspace grant `(perm, workspace:<id>@<where>)` is still held more widely in
/// `has`: on the whole workspace (`@workspace`), or as its admin (`workspace:<id>`).
fn covered((perm, on): &(String, String), has: &Grants) -> bool {
    let Some((ws, _)) = on.split_once('@') else {
        return false;
    };
    has.contains(&(perm.clone(), ws.to_owned()))
        || has.contains(&(perm.clone(), format!("{ws}@workspace")))
}

fn is_admin(in_force: &[InForce]) -> bool {
    crate::authz::is_administrator(in_force)
}

impl Management {
    pub fn new(
        store: Arc<Store>,
        policy: PolicyHandle,
        sessions: Arc<LoginSessions>,
        accounts: Option<McAccounts>,
    ) -> Management {
        Management {
            store,
            policy,
            sessions,
            accounts,
            notes: crate::audit::AuditNotes::default(),
            changes: Arc::new(Mutex::new(())),
        }
    }

    /// The lock every change takes (shared with the profile service, whose moves and deletes
    /// remove workspace assignments).
    pub fn changes_lock(&self) -> Arc<Mutex<()>> {
        Arc::clone(&self.changes)
    }

    /// Leaves the audit detail in `notes` (the sink's, [`crate::audit::McAuditSink::with_notes`]).
    #[must_use]
    pub fn with_notes(mut self, notes: crate::audit::AuditNotes) -> Management {
        self.notes = notes;
        self
    }

    /// Whether `policy` leaves an administrator: a pinned unscoped `admin` mapping, or an enabled
    /// user (an account, or an OIDC user with their groups at their last sign-in) holding `admin`
    /// unscoped.
    pub fn has_administrator(&self, policy: &Policy) -> Result<bool, ChangeError> {
        let parts = policy.parts();
        if parts
            .pinned
            .iter()
            .any(|m| m.role == catalogue::ADMIN_ROLE && m.scope == Scope::everywhere())
        {
            return Ok(true);
        }
        let store = |e: ambidex_axum::accounts::StoreError| ChangeError::Store(e.0);
        for account in self.store.accounts().map_err(store)? {
            let user = account.principal_id();
            if !account.disabled
                && !policy.is_disabled(&user)
                && is_admin(&policy.in_force(&user, &[]))
            {
                return Ok(true);
            }
        }
        for oidc in self.store.oidc_users().map_err(store)? {
            if !oidc.disabled
                && !policy.is_disabled(&oidc.id)
                && is_admin(&policy.in_force(&oidc.id, &oidc.groups))
            {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Applies a change: `change` edits a copy of the policy's parts; `persist` writes what the
    /// store keeps. Refused when it would leave no administrator; otherwise put in force, and the
    /// sessions of every user who lost a permission are revoked (`by` names who changed it).
    pub async fn change<T>(
        &self,
        by: &str,
        change: impl FnOnce(&mut PolicyParts),
        persist: impl FnOnce(&Store) -> Result<T, String>,
    ) -> Result<T, ChangeError> {
        self.try_change(
            by,
            |p| {
                change(p);
                Ok(())
            },
            |store| persist(store).map_err(ChangeError::Store),
        )
        .await
    }

    /// [`Management::change`] whose steps may refuse it: `change` sees the policy in force under
    /// the lock (so a check there cannot race another change), and `persist` may refuse in the
    /// store's transaction. Nothing is put in force unless both succeed.
    pub async fn try_change<T>(
        &self,
        by: &str,
        change: impl FnOnce(&mut PolicyParts) -> Result<(), ChangeError>,
        persist: impl FnOnce(&Store) -> Result<T, ChangeError>,
    ) -> Result<T, ChangeError> {
        let _guard = self.changes.lock().await;
        let before = self.policy.current();
        let mut parts = before.parts().clone();
        change(&mut parts)?;
        let after = Policy::new(parts);
        if self.has_administrator(&before)? && !self.has_administrator(&after)? {
            return Err(ChangeError::LastAdministrator);
        }
        let out = persist(&self.store)?;
        self.policy.replace(after);
        let after = self.policy.current();
        self.revoke_losers(&before, &after, by);
        Ok(out)
    }

    /// Revokes the sessions of every user who holds less under `after` than under `before`: with
    /// the reason `workspace_access_removed` when a workspace gave something they lost (DOC-27
    /// §3.6), else `revoked`.
    pub fn revoke_losers(&self, before: &Policy, after: &Policy, by: &str) -> usize {
        let mut revoked = BTreeSet::new();
        for session in self.sessions.list() {
            if revoked.contains(&session.user) {
                continue;
            }
            let (had, had_by_workspaces) = grants(before, &session.user, &session.groups);
            let (has, _) = grants(after, &session.user, &session.groups);
            let lost: Vec<&(String, String)> =
                had.difference(&has).filter(|g| !covered(g, &has)).collect();
            if !lost.is_empty() {
                let reason = if lost.iter().any(|g| had_by_workspaces.contains(*g)) {
                    ambidex_axum::EndReason::WorkspaceAccessRemoved
                } else {
                    ambidex_axum::EndReason::Revoked
                };
                self.sessions
                    .revoke_user_because(&session.user, reason, Some(by));
                revoked.insert(session.user);
            }
        }
        revoked.len()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::authz::policy::{Assignment, WorkspaceAssignment, WorkspaceGrants};
    use ambidex_axum::{
        EndReason, EndedSession, LoginMethod, NewSession, SessionEvents, SessionLimits,
    };
    use security_types::{Principal, PrincipalKind, SessionId, SystemClock, TenantId};
    use std::sync::Mutex as StdMutex;

    #[derive(Default)]
    struct Ended(StdMutex<Vec<(String, EndReason)>>);

    impl SessionEvents for Ended {
        fn session_ended(&self, ended: &EndedSession, _by: Option<&str>) {
            self.0
                .lock()
                .unwrap()
                .push((ended.user.clone(), ended.reason));
        }
    }

    fn sign_in(sessions: &LoginSessions, user: &str) {
        sessions
            .create(NewSession {
                user: user.into(),
                principal: Principal {
                    kind: PrincipalKind::Human,
                    id: user.into(),
                    tenant: TenantId::new("t"),
                    on_behalf_of: None,
                    roles: vec![],
                    session: SessionId::new("-"),
                },
                groups: vec![],
                method: LoginMethod::Password,
                auth_time_ms: 0,
                id_token: None,
                client: None,
                must_change_password: false,
                must_enrol_totp: false,
            })
            .unwrap();
    }

    fn assignment(who: &str, role: &str, at: &str) -> WorkspaceAssignment {
        WorkspaceAssignment {
            who: who.into(),
            role: role.into(),
            at: at.into(),
        }
    }

    /// DOC-27 §3.6: a workspace loss ends the sessions with `workspace_access_removed`, a tenant
    /// loss as `revoked`; a gain, or a group renamed with its assignments, ends nothing.
    #[test]
    fn losing_what_a_workspace_gave_ends_the_sessions_with_its_reason() {
        let dir = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open_for_tests(dir.path()));
        let events = Arc::new(Ended::default());
        let sessions = Arc::new(LoginSessions::new(
            Arc::new(SystemClock),
            SessionLimits::default(),
            events.clone(),
        ));
        let mut parts = PolicyParts {
            default_role: Some("member".into()),
            ..PolicyParts::default()
        };
        parts
            .local_groups
            .insert("dev".into(), ["human:account:G".to_owned()].into());
        parts.workspaces.insert(
            "W1".into(),
            WorkspaceGrants {
                name: "Payments".into(),
                admins: ["human:account:A".to_owned()].into(),
                assignments: vec![
                    assignment("user:human:account:C", "operator", "workspace"),
                    assignment("group:local:dev", "viewer", "profile:P1"),
                ],
            },
        );
        parts.direct.insert(
            "human:account:D".into(),
            vec![Assignment {
                role: "viewer".into(),
                scope: Scope::everywhere(),
            }],
        );
        let before = Policy::new(parts.clone());
        let m = Management::new(
            Arc::clone(&store),
            PolicyHandle::new(before.clone()),
            Arc::clone(&sessions),
            None,
        );
        for user in [
            "human:account:A",
            "human:account:C",
            "human:account:G",
            "human:account:D",
        ] {
            sign_in(&sessions, user);
        }
        // A demoted to an operator assignment, C narrowed to viewer, G gains, D loses a role.
        let mut next = parts.clone();
        let w1 = next.workspaces.get_mut("W1").unwrap();
        w1.admins.clear();
        w1.assignments = vec![
            assignment("user:human:account:A", "operator", "workspace"),
            assignment("user:human:account:C", "viewer", "workspace"),
            assignment("group:local:dev", "operator", "workspace"),
        ];
        next.direct.remove("human:account:D");
        assert_eq!(
            m.revoke_losers(&before, &Policy::new(next), "human:account:X"),
            3
        );
        let mut ended = events.0.lock().unwrap().clone();
        ended.sort_by(|a, b| a.0.cmp(&b.0));
        assert_eq!(
            ended,
            [
                (
                    "human:account:A".to_owned(),
                    EndReason::WorkspaceAccessRemoved
                ),
                (
                    "human:account:C".to_owned(),
                    EndReason::WorkspaceAccessRemoved
                ),
                ("human:account:D".to_owned(), EndReason::Revoked),
            ]
        );
        // A group renamed with the assignments that name it takes nothing away.
        let mut renamed = parts.clone();
        let members = renamed.local_groups.remove("dev").unwrap();
        renamed.local_groups.insert("devs".into(), members);
        renamed.workspaces.get_mut("W1").unwrap().assignments[1].who = "group:local:devs".into();
        assert_eq!(m.revoke_losers(&before, &Policy::new(renamed), "x"), 0);
        // A group losing its member, or a role losing a permission, takes it away.
        let mut left = parts.clone();
        left.local_groups.get_mut("dev").unwrap().clear();
        assert_eq!(m.revoke_losers(&before, &Policy::new(left), "x"), 1);
    }
}
