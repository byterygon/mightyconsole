//! The Authorizer (DOC-25 §3.3): roles that grant permissions per tool and risk, limited to
//! some profiles or namespaces, decided on the server for every call.
//!
//! - [`catalogue`]: the permissions, their target kinds and the built-in roles.
//! - [`policy`]: who holds which role, where (a snapshot swapped atomically on every change).
//! - [`targets`]: each call's target, built on the server before the check.
//! - [`completeness`]: the rules that stop a procedure from shipping unprotected.
//!
//! [`RoleAuthorizer::check`] decides in this order; the first step that applies decides
//! (DOC-25 §3.3.4):
//!
//! 1. A chain of principals, or anyone but a person → Deny ("only people act in Mightyconsole").
//! 2. Another tenant → Deny `TenantMismatch`.
//! 3. No live login session, a principal that is not the session's user, or a disabled user →
//!    Deny. A session that must change its password may call only
//!    `app.account.changePassword` and `app.me`; one that must enrol a second factor
//!    (`auth.require_totp`) only the TOTP enrolment and `app.me` (DOC-25 §3.2.6).
//! 4. A permission outside the catalogue → Deny `UnknownPermission`. `app.self` → Allow. A
//!    target that is the caller's own personal profile, with a permission of that profile's tool
//!    → Allow whatever the roles (Uy Son, 2026-11-23): their own credentials limit them at the
//!    target. Another user's personal profile → Deny, administrators included.
//!
//!    **Workspaces** (DOC-27 §3.2, §3.3), the workspace hook: a permission of target kind profile
//!    on a workspace's connection (`profile:<id>`, its `/ctx:` and `/ns:`) is decided only from
//!    the workspace, never from roles, so a tenant role or a group mapping (with no scope, or
//!    with `profile:<id>` in it) does not reach it: a workspace admin holds every permission of
//!    the connection's tool, anyone else the union of the workspace assignments naming them or
//!    their groups whose `where` covers the target ([`policy::Policy::workspace_access`]), and
//!    nothing more. `workspaces.manage` (target kind workspace, `workspace:<id>`) is held by the
//!    workspace's admins and by tenant administrators (`admin.roles.write` unscoped).
//!    Permissions of target kind any or tenant still come from roles, except that someone who
//!    takes part in a workspace also holds [`WORKSPACE_IMPLIED`] and the reads of
//!    [`catalogue::PROFILE_READS`] (DOC-27 OQ 16: a workspace assignment is enough to open the
//!    app; the handlers answer only what each row's access allows), and a workspace admin
//!    `profiles.personal` on the procedures of [`CONNECTION_NAMESPACES`] (the handlers decide by
//!    each row's owner; a personal row still needs the role's `profiles.personal`).
//! 5. The assignments in force: direct ones, the default role, the mappings of the session's IdP
//!    groups and of the user's local groups, pinned ones ([`policy::Policy::in_force`]).
//! 6. No assignment grants the permission → Deny `MissingPermission`; only assignments whose
//!    scope does not cover the target → Deny `OutOfScope`; a procedure that needs a target and
//!    has none → Deny ("no target"). The reads of [`catalogue::PROFILE_READS`] carry
//!    `profiles.personal` and are also granted by some `<tool>.read` (DOC-25 §3.4.7: "`<tool>.read`
//!    or the owner's `profiles.personal`"); their handlers answer only the rows the caller sees.
//! 7. A Destructive call (the caller's own profile included) → Allow when a confirmed challenge
//!    matches it ([`confirm`]), else `NeedsApproval`.
//! 8. Allow.
//!
//! A draft of the profile form (`<tool>.test` with no `basedOn`, [`targets::BROWSER_TARGET`]) is
//! the caller's own: it counts as their personal profile when they hold `profiles.personal`
//! (every built-in role does; a site that takes it away with a custom default role makes roles
//! bind there too).

pub mod catalogue;
pub mod completeness;
pub mod confirm;
pub mod limits;
pub mod policy;
pub mod targets;

use std::future::Future;
use std::sync::Arc;

use ambidex_axum::{LoginSessions, login_session_of};
use security_types::{
    ApprovalSpec, Authorizer, AuthzRequest, Decision, PROFILE_TARGET, PrincipalKind, Reason, Risk,
    TargetRef, TenantId,
};

use self::confirm::Confirmations;

use self::catalogue::TargetKind;
use self::policy::{InForce, Policy, PolicyHandle, WorkspaceAccess};

/// The prefixes of the principals a sign-in makes (DOC-25 §3.2.3).
pub const PRINCIPAL_PREFIXES: [&str; 2] = ["human:oidc:", "human:account:"];

/// What a session that must change its password may call.
pub const WHILE_CHANGING_PASSWORD: [&str; 2] = ["app.me", "app.account.changePassword"];
/// What a session that must enrol a second factor may call.
pub const WHILE_ENROLLING: [&str; 3] = [
    "app.me",
    "app.account.totp.begin",
    "app.account.totp.confirm",
];

/// What someone who takes part in a workspace holds without a role (DOC-27 OQ 16): opening the
/// app and decoding the messages of the workspace connections they use.
pub const WORKSPACE_IMPLIED: [&str; 2] = ["app.read", "messaging.read"];

/// The action name of [`RoleAuthorizer::permits`] (the handlers' own questions, never a
/// procedure): what a workspace implies never answers it.
const PERMITS_ACTION: &str = "profiles.access";

/// The namespaces of the procedures on connections, which a workspace admin calls for the
/// workspace's own (their handlers decide by each row's owner).
pub const CONNECTION_NAMESPACES: [&str; 6] = [
    "profiles", "secrets", "sshHosts", "routes", "proxies", "links",
];

/// The tenant administration a tenant administrator holds unscoped, which also runs every
/// workspace (DOC-27 §3.2).
pub const TENANT_ADMINISTRATION: &str = "admin.roles.write";

/// Who a stored profile belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ProfileOwner {
    /// A user's personal profile: their principal id and the profile's tool.
    Personal { user: String, tool: String },
    /// The tenant's.
    Shared,
    /// A workspace's (DOC-27 §3.1): its id and the profile's tool.
    Workspace { id: String, tool: String },
}

/// Looks up the owner of a stored profile. The store of profiles comes with TSK-139; until then
/// [`NoStoredProfiles`] knows none.
pub trait ProfileOwners: Send + Sync + 'static {
    fn owner(&self, profile: &str) -> Option<ProfileOwner>;
}

/// No profile is stored on the server yet (TSK-139).
pub struct NoStoredProfiles;

impl ProfileOwners for NoStoredProfiles {
    fn owner(&self, _profile: &str) -> Option<ProfileOwner> {
        None
    }
}

/// Whose the target of a call is.
enum Whose {
    /// The caller's own personal profile, of this tool.
    Own(String),
    /// Another user's personal profile.
    Other,
    /// A workspace's connection, of this tool.
    Workspace { id: String, tool: String },
    /// A shared profile, or no target.
    Roles,
}

fn deny(message: &str) -> Decision {
    Decision::Deny {
        reason: Reason::Policy {
            message: message.into(),
        },
    }
}

/// Whether the assignments `in_force` make `user` an administrator: `admin` unscoped.
pub fn is_administrator(in_force: &[InForce]) -> bool {
    in_force
        .iter()
        .any(|a| a.role == catalogue::ADMIN_ROLE && a.scope.is_everywhere())
}

/// The role-based Authorizer of DOC-25 §3.3.4.
#[derive(Clone)]
pub struct RoleAuthorizer {
    tenant: TenantId,
    sessions: Arc<LoginSessions>,
    policy: PolicyHandle,
    owners: Arc<dyn ProfileOwners>,
    confirmations: Option<Arc<Confirmations>>,
}

impl RoleAuthorizer {
    pub fn new(
        tenant: &str,
        sessions: Arc<LoginSessions>,
        policy: PolicyHandle,
        owners: Arc<dyn ProfileOwners>,
    ) -> RoleAuthorizer {
        RoleAuthorizer {
            tenant: TenantId::new(tenant),
            sessions,
            policy,
            owners,
            confirmations: None,
        }
    }

    /// Destructive calls are allowed against the challenges confirmed in `confirmations`
    /// (DOC-25 §3.3.6); without it every Destructive call needs an approval it cannot get.
    #[must_use]
    pub fn with_confirmations(mut self, confirmations: Arc<Confirmations>) -> RoleAuthorizer {
        self.confirmations = Some(confirmations);
        self
    }

    /// Whether `principal` holds `perm` on `target` (`None`: anywhere it applies), by the same
    /// steps as a call (DOC-25 §3.3.4) but as a Read, so no confirmation is asked. The profile
    /// procedures use it for what one procedure permission cannot say: who sees, uses and edits
    /// which profile (§3.4.2).
    pub fn permits(
        &self,
        principal: &security_types::Principal,
        perm: &str,
        target: Option<&TargetRef>,
    ) -> bool {
        let action = security_types::Action::new(PERMITS_ACTION, perm);
        self.decide(&AuthzRequest {
            principal,
            action: &action,
            target,
            risk: Risk::Read,
            input_digest: security_types::Digest::ZERO,
        })
        .is_allow()
    }

    /// The policy in force.
    pub fn policy(&self) -> Arc<Policy> {
        self.policy.current()
    }

    /// The IdP groups of `principal`'s live session, when it is live and theirs.
    fn live_groups(&self, principal: &security_types::Principal) -> Option<Vec<String>> {
        match self
            .sessions
            .get(login_session_of(principal.session.as_str()))
        {
            Some(session) if session.user == principal.id => Some(session.groups),
            _ => None,
        }
    }

    /// The IdP groups of `principal`'s live session (none without one).
    pub fn session_groups(&self, principal: &security_types::Principal) -> Vec<String> {
        self.live_groups(principal).unwrap_or_default()
    }

    /// What `principal` may do in workspace `id` on `target` at this call (DOC-27 §3.3), from
    /// their live session's groups and the policy in force; nothing without a live session.
    pub fn workspace_access(
        &self,
        principal: &security_types::Principal,
        id: &str,
        target: Option<&TargetRef>,
    ) -> WorkspaceAccess {
        match self.live_groups(principal) {
            Some(groups) => {
                self.policy
                    .current()
                    .workspace_access(&principal.id, &groups, id, target)
            }
            None => WorkspaceAccess::None,
        }
    }

    /// Whether `principal` is an admin of workspace `id`.
    pub fn is_workspace_admin(&self, principal: &security_types::Principal, id: &str) -> bool {
        self.live_groups(principal).is_some()
            && self.policy.current().is_workspace_admin(&principal.id, id)
    }

    /// Step 4 for a workspace's connection: a permission of target kind profile, from the
    /// workspace alone.
    fn on_workspace_connection(
        &self,
        policy: &Policy,
        req: &AuthzRequest<'_>,
        groups: &[String],
        id: &str,
        tool: &str,
    ) -> Decision {
        let perm = req.action.perm.as_str();
        let granted = match policy.workspace_access(&req.principal.id, groups, id, req.target) {
            WorkspaceAccess::Admin => catalogue::belongs_to(perm, tool),
            WorkspaceAccess::Assigned(perms) => {
                catalogue::belongs_to(perm, tool) && perms.contains(perm)
            }
            WorkspaceAccess::None => {
                return deny("this connection belongs to a workspace you are not assigned to");
            }
        };
        if granted {
            self.confirmed(req)
        } else {
            Decision::Deny {
                reason: Reason::MissingPermission {
                    perm: req.action.perm.clone(),
                },
            }
        }
    }

    /// Step 6 for `workspaces.manage`: the target workspace's admins, and tenant administrators.
    fn on_workspace(
        &self,
        policy: &Policy,
        in_force: &[InForce],
        req: &AuthzRequest<'_>,
    ) -> Decision {
        let Some(target) = req.target.filter(|t| t.kind == catalogue::WORKSPACE_TARGET) else {
            return deny("no target");
        };
        if policy.is_workspace_admin(&req.principal.id, &target.id)
            || policy.holds_everywhere(in_force, TENANT_ADMINISTRATION)
        {
            self.confirmed(req)
        } else {
            deny("only this workspace's admins and tenant administrators run it")
        }
    }

    /// Whether `user` takes part in a workspace (an admin, or named by an assignment).
    fn in_a_workspace(policy: &Policy, user: &str, groups: &[String]) -> bool {
        !policy.workspaces_of(user, groups).is_empty()
    }

    /// Step 7: a Destructive call needs a confirmed challenge.
    fn confirmed(&self, req: &AuthzRequest<'_>) -> Decision {
        if req.risk < Risk::Destructive {
            return Decision::Allow;
        }
        let now = match &self.confirmations {
            Some(c) => {
                if c.consume(
                    req.principal,
                    &req.action.name,
                    req.target,
                    req.input_digest,
                ) {
                    return Decision::Allow;
                }
                c.now_ms()
            }
            None => security_types::unix_now_ms(),
        };
        Decision::NeedsApproval {
            approval: ApprovalSpec {
                action: req.action.clone(),
                target: req.target.cloned(),
                risk: req.risk,
                input_digest: req.input_digest,
                expires_at_unix_ms: now + confirm::PENDING_FOR_MS,
            },
        }
    }

    fn whose(
        &self,
        policy: &Policy,
        in_force: &[InForce],
        user: &str,
        target: Option<&TargetRef>,
    ) -> Whose {
        let Some(target) = target else {
            return Whose::Roles;
        };
        if let Some(tool) = targets::browser_tool(target) {
            // Built from the caller's own input and handles: theirs, when they may keep
            // personal profiles.
            return if policy.holds_anywhere(in_force, catalogue::PROFILES_PERSONAL) {
                Whose::Own(tool.to_owned())
            } else {
                Whose::Roles
            };
        }
        if target.kind != PROFILE_TARGET {
            return Whose::Roles;
        }
        let Some(t) = security_types::ProfileTarget::of(target) else {
            return Whose::Roles;
        };
        match self.owners.owner(t.profile) {
            Some(ProfileOwner::Personal { user: owner, tool }) if owner == user => Whose::Own(tool),
            Some(ProfileOwner::Personal { .. }) => Whose::Other,
            Some(ProfileOwner::Workspace { id, tool }) => Whose::Workspace { id, tool },
            Some(ProfileOwner::Shared) | None => Whose::Roles,
        }
    }

    /// Step 6 for [`catalogue::PROFILE_READS`]: `<tool>.read` **or** `profiles.personal` (DOC-25
    /// §3.4.7). Only those procedures by name, only as a Read carrying `profiles.personal`; the
    /// handler answers only the rows the caller may see.
    fn reads_profiles(
        &self,
        policy: &Policy,
        in_force: &[InForce],
        req: &AuthzRequest<'_>,
    ) -> bool {
        req.action.perm.as_str() == catalogue::PROFILES_PERSONAL
            && req.risk == Risk::Read
            && catalogue::PROFILE_READS.contains(&req.action.name.as_str())
            && catalogue::tool_reads().any(|read| policy.holds_anywhere(in_force, &read))
    }

    /// What taking part in a workspace implies (DOC-27 OQ 16): [`WORKSPACE_IMPLIED`], and the
    /// reads of [`catalogue::PROFILE_READS`] as a Read (their handlers answer only the rows each
    /// person's access allows).
    fn workspace_implied(
        &self,
        policy: &Policy,
        groups: &[String],
        req: &AuthzRequest<'_>,
    ) -> bool {
        let perm = req.action.perm.as_str();
        let name = req.action.name.as_str();
        let implied = WORKSPACE_IMPLIED.contains(&perm)
            || (perm == catalogue::PROFILES_PERSONAL
                && req.risk == Risk::Read
                && catalogue::PROFILE_READS.contains(&name));
        if implied && Self::in_a_workspace(policy, &req.principal.id, groups) {
            return true;
        }
        // A workspace admin adds, edits and deletes the workspace's connections (DOC-27 §3.2):
        // the procedures of connections carry `profiles.personal`, and their handlers decide by
        // each row's owner (a personal row still needs `profiles.personal` itself, asked of the
        // Authorizer as `profiles.access`, which this does not imply).
        perm == catalogue::PROFILES_PERSONAL
            && name != PERMITS_ACTION
            && CONNECTION_NAMESPACES
                .iter()
                .any(|ns| name.split('.').next() == Some(*ns))
            && policy
                .workspaces_of(&req.principal.id, groups)
                .iter()
                .any(|(_, admin)| *admin)
    }

    fn decide(&self, req: &AuthzRequest<'_>) -> Decision {
        let p = req.principal;
        // 1.
        if p.kind != PrincipalKind::Human || p.on_behalf_of.is_some() {
            return deny("only people act in Mightyconsole");
        }
        // 2.
        if p.tenant != self.tenant {
            return Decision::Deny {
                reason: Reason::TenantMismatch,
            };
        }
        // 3.
        let known = PRINCIPAL_PREFIXES.iter().any(|prefix| {
            p.id.strip_prefix(prefix)
                .is_some_and(|rest| !rest.is_empty())
        });
        if !known {
            return deny("only people signed in to this server act in Mightyconsole");
        }
        let Some(session) = self.sessions.get(login_session_of(p.session.as_str())) else {
            return deny("the session has ended; sign in again");
        };
        if session.user != p.id {
            return deny("the session belongs to someone else");
        }
        let policy = self.policy.current();
        if policy.is_disabled(&p.id) {
            return deny("this user is disabled");
        }
        let name = req.action.name.as_str();
        if session.must_change_password
            && !WHILE_CHANGING_PASSWORD.contains(&name)
            && !(session.must_enrol_totp && WHILE_ENROLLING.contains(&name))
        {
            return deny("change your password first");
        }
        if session.must_enrol_totp
            && !WHILE_ENROLLING.contains(&name)
            && !(session.must_change_password && WHILE_CHANGING_PASSWORD.contains(&name))
        {
            return deny("set up two-step sign-in (TOTP) first");
        }
        // 4.
        let perm = req.action.perm.as_str();
        let Some(kind) = catalogue::target_kind(perm) else {
            return Decision::Deny {
                reason: Reason::UnknownPermission {
                    perm: req.action.perm.clone(),
                },
            };
        };
        if perm == catalogue::APP_SELF {
            return Decision::Allow;
        }
        // 5.
        let in_force = policy.in_force(&p.id, &session.groups);
        let own = match self.whose(&policy, &in_force, &p.id, req.target) {
            Whose::Own(tool) if catalogue::belongs_to(perm, &tool) => {
                return self.confirmed(req);
            }
            Whose::Own(_) => true,
            Whose::Other => {
                return deny("this is another user's personal profile");
            }
            // The workspace hook: never from roles (step 4).
            Whose::Workspace { id, tool } if kind == TargetKind::Profile => {
                return self.on_workspace_connection(&policy, req, &session.groups, &id, &tool);
            }
            Whose::Workspace { .. } | Whose::Roles => false,
        };
        // 6.
        let granted = match (kind, req.target) {
            (TargetKind::Any, _) => policy.holds_anywhere(&in_force, perm),
            (TargetKind::Tenant, _) => policy.holds_everywhere(&in_force, perm),
            (TargetKind::Profile, None) => return deny("no target"),
            (TargetKind::Profile, Some(target)) => policy.holds_on(&in_force, perm, target, own),
            (TargetKind::Workspace, _) => return self.on_workspace(&policy, &in_force, req),
        } || self.reads_profiles(&policy, &in_force, req)
            || self.workspace_implied(&policy, &session.groups, req);
        if granted {
            // 7. and 8.
            return self.confirmed(req);
        }
        let reason = if policy.holds_anywhere(&in_force, perm) {
            Reason::OutOfScope {
                perm: req.action.perm.clone(),
            }
        } else {
            Reason::MissingPermission {
                perm: req.action.perm.clone(),
            }
        };
        Decision::Deny { reason }
    }
}

impl Authorizer for RoleAuthorizer {
    fn check(&self, req: &AuthzRequest<'_>) -> impl Future<Output = Decision> + Send {
        std::future::ready(self.decide(req))
    }
}

#[cfg(test)]
mod tests {
    use super::policy::{Assignment, CustomRole, GroupMapping, PolicyParts};
    use super::*;
    use ambidex_axum::{LoginMethod, NewSession, NoSessionEvents, SessionLimits};
    use security_types::{
        Action, Digest, Principal, Risk, Scope, ScopeEntry, SessionId, SystemClock,
    };
    use std::collections::HashMap;

    const TENANT: &str = "acme";

    struct Owners(HashMap<&'static str, ProfileOwner>);

    impl ProfileOwners for Owners {
        fn owner(&self, profile: &str) -> Option<ProfileOwner> {
            self.0.get(profile).cloned()
        }
    }

    struct Fixture {
        sessions: Arc<LoginSessions>,
        policy: PolicyHandle,
        authz: RoleAuthorizer,
    }

    fn fixture(parts: PolicyParts) -> Fixture {
        let sessions = Arc::new(LoginSessions::new(
            Arc::new(SystemClock),
            SessionLimits::default(),
            Arc::new(NoSessionEvents),
        ));
        let policy = PolicyHandle::new(Policy::new(parts));
        let owners = Owners(HashMap::from([
            ("SHARED", ProfileOwner::Shared),
            (
                "ALICES",
                ProfileOwner::Personal {
                    user: "human:account:ALICE".into(),
                    tool: "nats".into(),
                },
            ),
            (
                "ALICED",
                ProfileOwner::Personal {
                    user: "human:account:ALICE".into(),
                    tool: "docker".into(),
                },
            ),
            (
                "PAY",
                ProfileOwner::Workspace {
                    id: "W1".into(),
                    tool: "nats".into(),
                },
            ),
            (
                "PAYK",
                ProfileOwner::Workspace {
                    id: "W1".into(),
                    tool: "k8s".into(),
                },
            ),
        ]));
        let authz = RoleAuthorizer::new(
            TENANT,
            Arc::clone(&sessions),
            policy.clone(),
            Arc::new(owners),
        );
        Fixture {
            sessions,
            policy,
            authz,
        }
    }

    fn principal(kind: PrincipalKind, id: &str, tenant: &str, session: &str) -> Principal {
        Principal {
            kind,
            id: id.into(),
            tenant: TenantId::new(tenant),
            on_behalf_of: None,
            roles: vec![],
            session: SessionId::new(session),
        }
    }

    impl Fixture {
        fn sign_in(
            &self,
            user: &str,
            groups: &[&str],
            must_change: bool,
            must_enrol: bool,
        ) -> Principal {
            let issued = self
                .sessions
                .create(NewSession {
                    user: user.into(),
                    principal: principal(PrincipalKind::Human, user, TENANT, "-"),
                    groups: groups.iter().map(|g| (*g).to_owned()).collect(),
                    method: LoginMethod::Password,
                    auth_time_ms: 0,
                    id_token: None,
                    client: None,
                    must_change_password: must_change,
                    must_enrol_totp: must_enrol,
                })
                .unwrap();
            principal(
                PrincipalKind::Human,
                user,
                TENANT,
                &format!("{}.conn1", issued.session_id),
            )
        }

        fn user(&self, user: &str, groups: &[&str]) -> Principal {
            self.sign_in(user, groups, false, false)
        }

        fn check(
            &self,
            p: &Principal,
            name: &str,
            perm: &str,
            target: Option<&TargetRef>,
        ) -> Decision {
            let action = Action::new(name, perm);
            self.authz.decide(&AuthzRequest {
                principal: p,
                action: &action,
                target,
                risk: Risk::Read,
                input_digest: Digest::ZERO,
            })
        }
    }

    fn direct(user: &str, role: &str, scope: Scope) -> PolicyParts {
        let mut parts = PolicyParts {
            default_role: Some("member".into()),
            ..PolicyParts::default()
        };
        parts.direct.insert(
            user.into(),
            vec![Assignment {
                role: role.into(),
                scope,
            }],
        );
        parts
    }

    fn scope(entries: &[&str]) -> Scope {
        Scope::only(
            entries
                .iter()
                .map(|e| e.parse::<ScopeEntry>().unwrap())
                .collect(),
        )
    }

    fn shared(id: &str) -> TargetRef {
        TargetRef::new(PROFILE_TARGET, id)
    }

    fn kind(d: &Decision) -> &'static str {
        match d {
            Decision::Allow => "allow",
            Decision::Deny {
                reason: Reason::MissingPermission { .. },
            } => "missing",
            Decision::Deny {
                reason: Reason::OutOfScope { .. },
            } => "scope",
            Decision::Deny {
                reason: Reason::UnknownPermission { .. },
            } => "unknown",
            Decision::Deny {
                reason: Reason::TenantMismatch,
            } => "tenant",
            Decision::Deny {
                reason: Reason::Policy { .. },
            } => "policy",
            Decision::NeedsApproval { .. } => "approval",
        }
    }

    /// Representative procedures of every tool, with the permission each carries and the lowest
    /// built-in role that may call it on a shared profile (0 member, 1 viewer, 2 operator,
    /// 3 admin).
    const MATRIX: &[(&str, &str, u8)] = &[
        ("nats.kv.get", "nats.read", 1),
        ("nats.kv.put", "nats.write", 2),
        ("nats.kv.delete", "nats.destroy", 3),
        ("kafka.topics.list", "kafka.read", 1),
        ("kafka.produce", "kafka.write", 2),
        ("kafka.topics.delete", "kafka.destroy", 3),
        ("k8s.pods.list", "k8s.read", 1),
        ("k8s.deployments.scale", "k8s.write", 2),
        ("k8s.pods.exec", "k8s.exec", 2),
        ("k8s.pods.delete", "k8s.destroy", 3),
        ("k8s.secrets.reveal", "k8s.secrets.read", 3),
        ("temporal.workflows.list", "temporal.read", 1),
        ("temporal.workflows.start", "temporal.write", 2),
        ("temporal.workflows.terminate", "temporal.destroy", 3),
        ("docker.containers.list", "docker.read", 1),
        ("docker.containers.restart", "docker.write", 2),
        ("docker.containers.exec", "docker.exec", 2),
        ("docker.containers.files.read", "docker.files.read", 2),
        ("docker.containers.remove", "docker.destroy", 3),
        ("docker.compose.up", "docker.compose.up", 3),
        ("langgraph.threads.get", "langgraph.read", 1),
        ("langgraph.store.put", "langgraph.write", 2),
        ("langgraph.threads.delete", "langgraph.destroy", 3),
        ("echo.ping", "echo.read", 1),
        ("echo.messages.produce", "echo.write", 2),
        ("term.write", "term.write", 2),
    ];

    /// Procedures without a profile target, with the lowest role (4: nobody, it is implied).
    const UNTARGETED: &[(&str, &str, u8)] = &[
        ("app.info", "app.read", 0),
        ("messaging.decode", "messaging.read", 0),
        ("admin.users.list", "admin.users.read", 3),
        ("admin.users.setRoles", "admin.users.write", 3),
        ("admin.roles.create", "admin.roles.write", 3),
        ("admin.sessions.revoke", "admin.sessions.revoke", 3),
        ("admin.secrets.status", "admin.secrets.manage", 3),
        ("audit.list", "audit.read", 3),
    ];

    #[test]
    fn every_built_in_role_on_every_tool() {
        for (rank, role) in catalogue::BUILT_IN.iter().enumerate() {
            let f = fixture(direct("human:account:U", role, Scope::everywhere()));
            let u = f.user("human:account:U", &[]);
            for (name, perm, lowest) in MATRIX {
                let target = shared("SHARED");
                let want = if rank as u8 >= *lowest {
                    "allow"
                } else {
                    "missing"
                };
                assert_eq!(
                    kind(&f.check(&u, name, perm, Some(&target))),
                    want,
                    "{role}: {name}"
                );
            }
            for (name, perm, lowest) in UNTARGETED {
                let want = if rank as u8 >= *lowest {
                    "allow"
                } else {
                    "missing"
                };
                assert_eq!(kind(&f.check(&u, name, perm, None)), want, "{role}: {name}");
            }
            // Implied for every signed-in person.
            assert_eq!(kind(&f.check(&u, "app.me", "app.self", None)), "allow");
        }
    }

    #[test]
    fn a_user_without_a_role_can_only_see_who_they_are() {
        let f = fixture(PolicyParts::default());
        let u = f.user("human:oidc:nobody", &[]);
        assert_eq!(kind(&f.check(&u, "app.me", "app.self", None)), "allow");
        assert_eq!(kind(&f.check(&u, "app.info", "app.read", None)), "missing");
        let browser = targets::browser("nats");
        assert_eq!(
            kind(&f.check(&u, "nats.kv.get", "nats.read", Some(&browser))),
            "missing"
        );
    }

    #[test]
    fn a_browser_held_profile_is_the_callers_own() {
        // Only the default role, member: full rights on their own connections.
        let f = fixture(direct("human:account:U", "member", Scope::everywhere()));
        let u = f.user("human:account:U", &[]);
        for (name, perm, _) in MATRIX {
            let tool = name.split('.').next().unwrap();
            let target = if *perm == "term.write" {
                targets::browser("docker")
            } else {
                targets::browser(tool)
            };
            assert_eq!(
                kind(&f.check(&u, name, perm, Some(&target))),
                "allow",
                "{name}"
            );
        }
        // A namespace below it is still theirs.
        let ns = targets::with_namespace(&targets::browser("temporal"), "default");
        assert_eq!(
            kind(&f.check(
                &u,
                "temporal.workflows.terminate",
                "temporal.destroy",
                Some(&ns)
            )),
            "allow"
        );
        // Not another tool's permission, nor a tenant one, through it.
        let nats = targets::browser("nats");
        assert_eq!(
            kind(&f.check(
                &u,
                "docker.containers.remove",
                "docker.destroy",
                Some(&nats)
            )),
            "missing"
        );
        assert_eq!(
            kind(&f.check(&u, "admin.users.list", "admin.users.read", Some(&nats))),
            "missing"
        );
        // Permissions of any target kind still work through roles.
        assert_eq!(
            kind(&f.check(&u, "messaging.decode", "messaging.read", Some(&nats))),
            "allow"
        );
    }

    #[test]
    fn without_profiles_personal_roles_bind_on_browser_profiles_too() {
        let mut parts = PolicyParts {
            default_role: Some("reader".into()),
            ..PolicyParts::default()
        };
        parts.custom_roles.push(CustomRole {
            id: "reader".into(),
            name: "Reader".into(),
            description: String::new(),
            permissions: ["app.read", "nats.read"].map(str::to_owned).into(),
        });
        let f = fixture(parts);
        let u = f.user("human:account:U", &[]);
        let nats = targets::browser("nats");
        assert_eq!(
            kind(&f.check(&u, "nats.kv.get", "nats.read", Some(&nats))),
            "allow"
        );
        assert_eq!(
            kind(&f.check(&u, "nats.kv.put", "nats.write", Some(&nats))),
            "missing"
        );
    }

    #[test]
    fn a_tool_reader_without_profiles_personal_may_read_profiles_and_nothing_more() {
        // DOC-25 §3.4.7: `profiles.list` / `get` need `<tool>.read` or `profiles.personal`.
        let mut parts = PolicyParts::default();
        parts.custom_roles.push(CustomRole {
            id: "temporal-readers".into(),
            name: "Temporal readers".into(),
            description: String::new(),
            permissions: ["app.read", "messaging.read", "temporal.read"]
                .map(str::to_owned)
                .into(),
        });
        parts.direct.insert(
            "human:account:CAROL".into(),
            vec![Assignment {
                role: "temporal-readers".into(),
                scope: scope(&["profile:SHARED"]),
            }],
        );
        let f = fixture(parts);
        let carol = f.user("human:account:CAROL", &[]);
        for name in catalogue::PROFILE_READS {
            assert_eq!(
                kind(&f.check(&carol, name, catalogue::PROFILES_PERSONAL, None)),
                "allow",
                "{name}"
            );
        }
        let target = shared("SHARED");
        assert_eq!(
            kind(&f.check(
                &carol,
                "profiles.get",
                catalogue::PROFILES_PERSONAL,
                Some(&target)
            )),
            "allow"
        );
        // Another user's personal profile stays refused before any role is asked.
        let alices = shared("ALICES");
        assert_eq!(
            kind(&f.check(
                &carol,
                "profiles.get",
                catalogue::PROFILES_PERSONAL,
                Some(&alices)
            )),
            "policy"
        );
        // Every other use of profiles.personal still needs it: writes, other reads, and what
        // the handlers ask (`permits`, as for keeping a personal profile).
        for name in [
            "profiles.create",
            "profiles.update",
            "secrets.status",
            "secrets.set",
            "proxies.list",
            "lines.confirm",
            "sshHosts.create",
        ] {
            assert_eq!(
                kind(&f.check(&carol, name, catalogue::PROFILES_PERSONAL, None)),
                "missing",
                "{name}"
            );
        }
        assert!(!f.authz.permits(&carol, catalogue::PROFILES_PERSONAL, None));
        // Only as a Read.
        let action = Action::new("profiles.list", catalogue::PROFILES_PERSONAL);
        let write = f.authz.decide(&AuthzRequest {
            principal: &carol,
            action: &action,
            target: None,
            risk: Risk::Write,
            input_digest: Digest::ZERO,
        });
        assert_eq!(kind(&write), "missing");
        // Only for profiles.personal: the name does not open another permission.
        assert_eq!(
            kind(&f.check(&carol, "profiles.list", "profiles.manage", None)),
            "missing"
        );
        // No tool read, no profiles.personal: refused.
        let nobody = f.user("human:account:NOBODY", &[]);
        assert_eq!(
            kind(&f.check(&nobody, "profiles.list", catalogue::PROFILES_PERSONAL, None)),
            "missing"
        );
    }

    #[test]
    fn a_stored_personal_profile_is_its_owners_alone() {
        let alices = shared("ALICES");
        let mut parts = direct("human:account:ADMIN", "admin", Scope::everywhere());
        parts.default_role = None;
        let f = fixture(parts);
        let alice = f.user("human:account:ALICE", &[]);
        assert_eq!(
            kind(&f.check(&alice, "nats.kv.delete", "nats.destroy", Some(&alices))),
            "allow"
        );
        assert_eq!(
            kind(&f.check(
                &alice,
                "docker.containers.list",
                "docker.read",
                Some(&alices)
            )),
            "missing"
        );
        let admin = f.user("human:account:ADMIN", &[]);
        assert_eq!(
            kind(&f.check(&admin, "nats.kv.get", "nats.read", Some(&alices))),
            "policy"
        );

        // Compose Up too, which runs on the host as the login: the owner holds every permission
        // of the profile's tool, and an admin none on someone else's (DOC-21 Open question 116).
        let aliced = shared("ALICED");
        let up = |who| {
            kind(&f.check(
                who,
                "docker.compose.up",
                catalogue::COMPOSE_UP,
                Some(&aliced),
            ))
        };
        assert_eq!((up(&alice), up(&admin)), ("allow", "policy"));
    }

    #[test]
    fn scopes_limit_a_role_to_profiles_and_namespaces() {
        let mut parts = PolicyParts {
            default_role: Some("member".into()),
            ..PolicyParts::default()
        };
        parts.mappings.push(GroupMapping {
            group: "idp:team-a".into(),
            role: "operator".into(),
            scope: scope(&["profile:SHARED/ns:team-a-*"]),
        });
        parts.pinned.push(GroupMapping {
            group: "idp:ops".into(),
            role: "admin".into(),
            scope: scope(&["profile:OTHER"]),
        });
        let f = fixture(parts);
        let u = f.user("human:oidc:bob", &["team-a"]);
        let inside = shared("SHARED/ns:team-a-web");
        let outside = shared("SHARED/ns:team-b");
        let profile = shared("SHARED");
        let w = |t: Option<&TargetRef>| {
            kind(&f.check(&u, "temporal.workflows.start", "temporal.write", t))
        };
        assert_eq!(w(Some(&inside)), "allow");
        assert_eq!(w(Some(&outside)), "scope");
        assert_eq!(w(Some(&profile)), "scope", "a call on the whole profile");
        assert_eq!(w(None), "policy", "no target");
        assert_eq!(w(Some(&targets::browser("temporal"))), "allow", "their own");
        // The group is read from the session: without it, nothing.
        let other = f.user("human:oidc:carol", &[]);
        assert_eq!(
            kind(&f.check(
                &other,
                "temporal.workflows.start",
                "temporal.write",
                Some(&inside)
            )),
            "missing"
        );
        // A scoped administrator is no administrator for tenant permissions; any-kind ones work.
        let ops = f.user("human:oidc:dave", &["ops"]);
        assert_eq!(
            kind(&f.check(&ops, "admin.users.list", "admin.users.read", None)),
            "scope"
        );
        assert_eq!(
            kind(&f.check(
                &ops,
                "nats.kv.delete",
                "nats.destroy",
                Some(&shared("OTHER"))
            )),
            "allow"
        );
        assert_eq!(
            kind(&f.check(&ops, "nats.kv.delete", "nats.destroy", Some(&profile))),
            "scope"
        );
    }

    #[test]
    fn only_signed_in_people_of_the_tenant_with_a_live_session() {
        let f = fixture(direct("human:account:U", "admin", Scope::everywhere()));
        let u = f.user("human:account:U", &[]);
        assert_eq!(kind(&f.check(&u, "app.info", "app.read", None)), "allow");
        let s = u.session.as_str().to_owned();
        let ended = principal(PrincipalKind::Human, "human:account:U", TENANT, "ls_gone.c");
        let local = principal(PrincipalKind::Human, "human:local:me", TENANT, &s);
        let empty = principal(PrincipalKind::Human, "human:account:", TENANT, &s);
        let someone_else = principal(PrincipalKind::Human, "human:account:V", TENANT, &s);
        let agent = principal(PrincipalKind::Agent, "human:account:U", TENANT, &s);
        let mut behind = u.clone();
        behind.on_behalf_of = Some(Box::new(u.clone()));
        for p in [&ended, &local, &empty, &someone_else, &agent, &behind] {
            assert_eq!(
                kind(&f.check(p, "app.info", "app.read", None)),
                "policy",
                "{p:?}"
            );
        }
        let other = principal(PrincipalKind::Human, "human:account:U", "other", &s);
        assert_eq!(
            kind(&f.check(&other, "app.info", "app.read", None)),
            "tenant"
        );
        assert_eq!(
            kind(&f.check(&u, "nats.everything", "nats.everything", None)),
            "unknown"
        );
        // A disabled user is refused even with a live session, at once.
        f.policy.update(|p| {
            p.disabled.insert("human:account:U".into());
        });
        assert_eq!(kind(&f.check(&u, "app.me", "app.self", None)), "policy");
    }

    #[test]
    fn restricted_sessions_may_only_do_what_lifts_the_restriction() {
        let f = fixture(direct("human:account:01A", "admin", Scope::everywhere()));
        let user = "human:account:01A";
        let change = f.sign_in(user, &[], true, false);
        let enrol = f.sign_in(user, &[], false, true);
        let both = f.sign_in(user, &[], true, true);
        let perm = |name: &str| {
            if name == "app.me" || name.starts_with("app.account") {
                "app.self"
            } else {
                "app.read"
            }
        };
        for name in WHILE_CHANGING_PASSWORD {
            assert_eq!(
                kind(&f.check(&change, name, perm(name), None)),
                "allow",
                "{name}"
            );
            assert_eq!(
                kind(&f.check(&both, name, perm(name), None)),
                "allow",
                "{name}"
            );
        }
        for name in WHILE_ENROLLING {
            assert_eq!(
                kind(&f.check(&enrol, name, perm(name), None)),
                "allow",
                "{name}"
            );
            assert_eq!(
                kind(&f.check(&both, name, perm(name), None)),
                "allow",
                "{name}"
            );
        }
        assert_eq!(
            kind(&f.check(&change, "app.account.totp.begin", "app.self", None)),
            "policy"
        );
        assert_eq!(
            kind(&f.check(&enrol, "app.account.changePassword", "app.self", None)),
            "policy"
        );
        for p in [&change, &enrol, &both] {
            assert_eq!(kind(&f.check(p, "app.info", "app.read", None)), "policy");
        }
        // Lifted on the live session: allowed at once.
        f.sessions
            .set_must_change(login_session_of(change.session.as_str()), false);
        assert_eq!(
            kind(&f.check(&change, "app.info", "app.read", None)),
            "allow"
        );
    }

    #[test]
    fn a_destroy_needs_a_confirmed_challenge_even_on_ones_own_connection() {
        let f = fixture(direct("human:account:U", "admin", Scope::everywhere()));
        let confirmations = Arc::new(Confirmations::new(Arc::new(SystemClock)));
        let authz = f
            .authz
            .clone()
            .with_confirmations(Arc::clone(&confirmations));
        let u = f.user("human:account:U", &[]);
        let action = Action::new("nats.kv.delete", "nats.destroy");
        for target in [shared("SHARED"), targets::browser("nats")] {
            let req = AuthzRequest {
                principal: &u,
                action: &action,
                target: Some(&target),
                risk: Risk::Destructive,
                input_digest: Digest([7; 32]),
            };
            let Decision::NeedsApproval { approval } = authz.decide(&req) else {
                panic!("a destroy without a confirmation");
            };
            assert_eq!(approval.target.as_ref(), Some(&target));
            let input = serde_json::json!({ "key": "k1" });
            let id = confirmations.record_for_test(&u, &approval, &input);
            confirmations.confirm(&u, &id, "k1").unwrap();
            assert_eq!(authz.decide(&req), Decision::Allow);
            assert!(
                matches!(authz.decide(&req), Decision::NeedsApproval { .. }),
                "used once"
            );
        }
        // Without the permission, no challenge: a refusal.
        let f = fixture(direct("human:account:V", "operator", Scope::everywhere()));
        let v = f.user("human:account:V", &[]);
        let req = AuthzRequest {
            principal: &v,
            action: &action,
            target: Some(&shared("SHARED")),
            risk: Risk::Destructive,
            input_digest: Digest::ZERO,
        };
        assert_eq!(kind(&f.authz.decide(&req)), "missing");
    }

    /// Every Destructive procedure of every tool, as the router declares it (TSK-141's review,
    /// DOC-25 §3.3.6): a viewer and an operator are refused naming the permission, an
    /// administrator is asked to confirm, the phrase lets that call through once, a wrong phrase
    /// and another person's answer do not, and a call with another input needs its own.
    #[test]
    fn every_destructive_procedure_is_guarded_for_every_role() {
        use ambidex::ProcedureMeta;
        fn req<'a>(
            p: &'a Principal,
            action: &'a Action,
            target: Option<&'a TargetRef>,
            digest: u8,
        ) -> AuthzRequest<'a> {
            AuthzRequest {
                principal: p,
                action,
                target,
                risk: Risk::Destructive,
                input_digest: Digest([digest; 32]),
            }
        }
        let destructive: Vec<Arc<ProcedureMeta>> = crate::codegen_router()
            .procedures()
            .into_iter()
            .filter(|m| m.risk == Risk::Destructive)
            .collect();
        assert_eq!(destructive.len(), confirm::SUBJECTS.len());
        let mut parts = direct("human:account:A", "admin", Scope::everywhere());
        for (user, role) in [
            ("human:account:O", "operator"),
            ("human:account:V", "viewer"),
            ("human:account:B", "admin"),
        ] {
            parts.direct.insert(
                user.into(),
                vec![Assignment {
                    role: role.into(),
                    scope: Scope::everywhere(),
                }],
            );
        }
        let f = fixture(parts);
        let (admin, other_admin, operator, viewer) = (
            f.user("human:account:A", &[]),
            f.user("human:account:B", &[]),
            f.user("human:account:O", &[]),
            f.user("human:account:V", &[]),
        );
        for meta in &destructive {
            let name = meta.name.as_str();
            // Fresh challenges per procedure: the wrong answers below would otherwise pause the
            // session (5 a minute, tested in `confirm`).
            let confirmations = Arc::new(Confirmations::new(Arc::new(SystemClock)));
            let authz = f
                .authz
                .clone()
                .with_confirmations(Arc::clone(&confirmations));
            let (_, _, field) = confirm::SUBJECTS
                .iter()
                .find(|(p, _, _)| *p == name)
                .unwrap_or_else(|| panic!("{name} has no confirmation subject"));
            let input = serde_json::json!({ *field: "res-1" });
            let other_input = serde_json::json!({ *field: "res-2" });
            let action = Action::new(name, meta.perm.as_str());
            // The tools' procedures act on a profile; the management ones on the server.
            let target = (!name.starts_with("admin.")).then(|| shared("SHARED"));
            // `profiles.delete` and `sshHosts.delete` carry `profiles.personal`, which every role
            // holds: the profile service decides who may delete which one (a shared one needs
            // `profiles.manage`; tests/profiles.rs), so the Authorizer asks everyone to confirm.
            let refused: &[&Principal] = if meta.perm.as_str() == "profiles.personal" {
                &[]
            } else {
                &[&viewer, &operator]
            };
            for p in refused {
                let decision = authz.decide(&req(p, &action, target.as_ref(), 1));
                assert_eq!(kind(&decision), "missing", "{name} for {}", p.id);
            }
            let Decision::NeedsApproval { approval } =
                authz.decide(&req(&admin, &action, target.as_ref(), 1))
            else {
                panic!("{name}: an administrator's destroy without a confirmation");
            };
            let id = confirmations.record_for_test(&admin, &approval, &input);
            assert!(
                confirmations.confirm(&admin, &id, "res-2").is_err(),
                "{name}: a wrong phrase"
            );
            assert!(
                confirmations.confirm(&other_admin, &id, "res-1").is_err(),
                "{name}: another person"
            );
            confirmations.confirm(&admin, &id, "res-1").unwrap();
            assert!(
                matches!(
                    authz.decide(&req(&other_admin, &action, target.as_ref(), 1)),
                    Decision::NeedsApproval { .. }
                ),
                "{name}: one person's confirmation is not another's"
            );
            assert!(
                matches!(
                    authz.decide(&req(&admin, &action, target.as_ref(), 2)),
                    Decision::NeedsApproval { .. }
                ),
                "{name}: a confirmation is for that input"
            );
            assert_eq!(
                authz.decide(&req(&admin, &action, target.as_ref(), 1)),
                Decision::Allow,
                "{name}"
            );
            assert!(
                matches!(
                    authz.decide(&req(&admin, &action, target.as_ref(), 1)),
                    Decision::NeedsApproval { .. }
                ),
                "{name}: used once"
            );
            let _ = other_input;
        }
    }

    /// DOC-27 §3.3: workspace W1 ("Payments", admin A) owns PAY (NATS) and PAYK (Kubernetes).
    /// V holds admin everywhere, S an admin scoped to `profile:PAY`, and the local group `dev`
    /// (D) is mapped to operator everywhere.
    fn payments(assignments: &[(&str, &str, &str)]) -> PolicyParts {
        let mut parts = direct("human:account:V", "admin", Scope::everywhere());
        parts.direct.insert(
            "human:account:S".into(),
            vec![Assignment {
                role: "admin".into(),
                scope: scope(&["profile:PAY"]),
            }],
        );
        parts
            .local_groups
            .insert("dev".into(), ["human:account:D".to_owned()].into());
        parts.mappings.push(GroupMapping {
            group: "local:dev".into(),
            role: "operator".into(),
            scope: Scope::everywhere(),
        });
        parts.workspaces.insert(
            "W1".into(),
            policy::WorkspaceGrants {
                name: "Payments".into(),
                admins: ["human:account:A".to_owned()].into(),
                assignments: assignments
                    .iter()
                    .map(|(who, role, at)| policy::WorkspaceAssignment {
                        who: (*who).into(),
                        role: (*role).into(),
                        at: (*at).into(),
                    })
                    .collect(),
            },
        );
        parts
    }

    #[test]
    fn a_workspace_connection_is_reached_only_through_its_workspace() {
        let f = fixture(payments(&[
            ("user:human:account:C", "operator", "profile:PAYK/ns:web"),
            ("group:local:dev", "viewer", "profile:PAY"),
            ("group:idp:eng", "viewer", "workspace"),
        ]));
        let (a, c, d, v, s) = (
            f.user("human:account:A", &[]),
            f.user("human:account:C", &[]),
            f.user("human:account:D", &[]),
            f.user("human:account:V", &[]),
            f.user("human:account:S", &[]),
        );
        let pay = shared("PAY");
        let web = shared("PAYK/ns:web");
        let db = shared("PAYK/ns:db");
        // A role everywhere, or scoped to the connection itself, does not reach it.
        for p in [&v, &s] {
            assert_eq!(
                kind(&f.check(p, "nats.kv.get", "nats.read", Some(&pay))),
                "policy"
            );
            assert!(!f.authz.permits(p, "nats.read", Some(&pay)));
        }
        // The admin: every permission of the tool, no other tool's, a destroy still confirmed.
        assert_eq!(
            kind(&f.check(&a, "nats.kv.delete", "nats.destroy", Some(&pay))),
            "allow"
        );
        assert_eq!(
            kind(&f.check(&a, "term.write", "term.write", Some(&pay))),
            "allow"
        );
        assert_eq!(
            kind(&f.check(&a, "docker.containers.list", "docker.read", Some(&pay))),
            "missing"
        );
        let confirmations = Arc::new(Confirmations::new(Arc::new(SystemClock)));
        let authz = f.authz.clone().with_confirmations(confirmations);
        let action = Action::new("nats.kv.delete", "nats.destroy");
        let req = AuthzRequest {
            principal: &a,
            action: &action,
            target: Some(&pay),
            risk: Risk::Destructive,
            input_digest: Digest::ZERO,
        };
        assert!(matches!(authz.decide(&req), Decision::NeedsApproval { .. }));
        // By person, on one namespace of one connection.
        assert_eq!(
            kind(&f.check(&c, "k8s.deployments.scale", "k8s.write", Some(&web))),
            "allow"
        );
        assert_eq!(
            kind(&f.check(&c, "k8s.pods.list", "k8s.read", Some(&db))),
            "policy"
        );
        assert_eq!(
            kind(&f.check(&c, "nats.kv.get", "nats.read", Some(&pay))),
            "policy"
        );
        // By local group: the assignment's role only, not the group's tenant mapping (operator).
        assert_eq!(
            kind(&f.check(&d, "nats.kv.get", "nats.read", Some(&pay))),
            "allow"
        );
        assert_eq!(
            kind(&f.check(&d, "nats.kv.put", "nats.write", Some(&pay))),
            "missing"
        );
        // By IdP group, on the whole workspace: every connection, those added later too.
        let e = f.user("human:oidc:erin", &["eng"]);
        let e_gone = f.user("human:oidc:erin", &[]);
        let later = shared("PAYK/ctx:new");
        assert_eq!(
            kind(&f.check(&e, "k8s.pods.list", "k8s.read", Some(&later))),
            "allow"
        );
        assert_eq!(
            kind(&f.check(&e_gone, "k8s.pods.list", "k8s.read", Some(&later))),
            "policy"
        );
        // Permissions of kind any or tenant still come from roles.
        assert_eq!(
            kind(&f.check(&v, "profiles.get", catalogue::PROFILES_PERSONAL, Some(&pay))),
            "allow"
        );
    }

    /// DOC-27 OQ 18 (a): what `app.me.workspaces[]` tells the UI, read the way `access.ts` reads it
    /// (a permission of the connection's tool; an admin holds them all, else `everywhere` or a
    /// scope entry covering the target), says yes exactly where the authorizer allows.
    #[test]
    fn app_me_workspace_grants_agree_with_the_authorizer() {
        let mut parts = payments(&[
            ("user:human:account:C", "operator", "profile:PAYK/ns:web"),
            ("group:local:dev", "viewer", "profile:PAY"),
            ("group:idp:eng", "viewer", "workspace"),
            ("user:human:account:G", "gone-admin", "workspace"),
            ("user:human:account:X", "operator", "workspace"),
        ]);
        parts.custom_roles.push(CustomRole {
            id: "gone-admin".into(),
            name: "Gone admin".into(),
            description: String::new(),
            permissions: ["nats.read", "admin.users.read"].map(str::to_owned).into(),
        });
        parts.disabled.insert("human:account:X".into());
        let f = fixture(parts);
        let people = [
            ("human:account:A", &[][..]),
            ("human:account:C", &[]),
            ("human:account:D", &[]),
            ("human:account:G", &[]),
            ("human:account:V", &[]),
            ("human:account:X", &[]),
            ("human:oidc:erin", &["eng"][..]),
        ];
        let targets = [
            ("nats", "PAY"),
            ("k8s", "PAYK"),
            ("k8s", "PAYK/ns:web"),
            ("k8s", "PAYK/ns:db"),
            ("k8s", "PAYK/ctx:new/ns:web"),
        ];
        let perms = [
            "nats.read",
            "nats.write",
            "nats.destroy",
            "k8s.read",
            "k8s.write",
            "k8s.destroy",
            "term.write",
            "docker.read",
        ];
        let policy = f.policy.current();
        for (user, groups) in people {
            let p = f.user(user, groups);
            let idp: Vec<String> = groups.iter().map(|g| (*g).to_owned()).collect();
            let admin = policy.is_workspace_admin(user, "W1");
            let (_, grants) = crate::admin_api::workspace_grants(&policy, user, &idp, "W1");
            for (tool, id) in targets {
                let target = shared(id);
                for perm in perms {
                    // The UI asks only a connection's own tool's permissions there.
                    let ui = catalogue::belongs_to(perm, tool)
                        && (admin
                            || grants.iter().any(|g| {
                                g.perm == perm
                                    && (g.everywhere
                                        || g.scope.iter().any(|e| {
                                            e.parse::<ScopeEntry>().unwrap().covers(&target, false)
                                        }))
                            }));
                    let server = matches!(
                        f.check(&p, "x", perm, Some(&target)),
                        Decision::Allow | Decision::NeedsApproval { .. }
                    );
                    assert_eq!(ui, server, "{user} {perm} on {id}");
                }
            }
        }
    }

    #[test]
    fn an_assigned_role_with_administration_or_no_tool_grants_nothing() {
        let mut parts = payments(&[
            ("user:human:account:C", "helper", "workspace"),
            ("user:human:account:C", "talker", "workspace"),
        ]);
        let helper = |extra: &[&str]| CustomRole {
            id: "helper".into(),
            name: "Helper".into(),
            description: String::new(),
            permissions: ["nats.read"]
                .iter()
                .chain(extra)
                .map(|p| (*p).to_owned())
                .collect(),
        };
        parts.custom_roles.push(helper(&[]));
        parts.custom_roles.push(CustomRole {
            id: "talker".into(),
            name: "Talker".into(),
            description: String::new(),
            permissions: ["app.read", "messaging.read"].map(str::to_owned).into(),
        });
        let f = fixture(parts);
        let c = f.user("human:account:C", &[]);
        let pay = shared("PAY");
        assert_eq!(
            kind(&f.check(&c, "nats.kv.get", "nats.read", Some(&pay))),
            "allow"
        );
        assert!(!f.policy.current().assignable("talker"));
        // Given an administration permission later: nothing through the workspace, at once.
        f.policy.update(|p| {
            p.custom_roles[0] = helper(&["admin.users.read"]);
        });
        assert_eq!(
            kind(&f.check(&c, "nats.kv.get", "nats.read", Some(&pay))),
            "policy"
        );
    }

    #[test]
    fn workspaces_manage_is_held_by_its_admins_and_tenant_administrators() {
        let f = fixture(payments(&[(
            "user:human:account:C",
            "operator",
            "workspace",
        )]));
        let (a, c, v, s) = (
            f.user("human:account:A", &[]),
            f.user("human:account:C", &[]),
            f.user("human:account:V", &[]),
            f.user("human:account:S", &[]),
        );
        let w1 = TargetRef::new(catalogue::WORKSPACE_TARGET, "W1");
        let w2 = TargetRef::new(catalogue::WORKSPACE_TARGET, "W2");
        let manage = |p: &Principal, t: Option<&TargetRef>| {
            kind(&f.check(p, "workspaces.setAdmins", catalogue::WORKSPACES_MANAGE, t))
        };
        assert_eq!(manage(&a, Some(&w1)), "allow");
        assert_eq!(manage(&a, Some(&w2)), "policy", "another workspace");
        assert_eq!(manage(&a, None), "policy", "no target");
        assert_eq!(manage(&c, Some(&w1)), "policy", "assigned only");
        assert_eq!(manage(&v, Some(&w1)), "allow", "a tenant administrator");
        assert_eq!(manage(&s, Some(&w1)), "policy", "a scoped administrator");
        // A disabled admin is nothing.
        f.policy.update(|p| {
            p.disabled.insert("human:account:A".into());
        });
        assert_eq!(manage(&a, Some(&w1)), "policy");
    }

    #[test]
    fn taking_part_in_a_workspace_opens_the_app() {
        // No role at all: an assignment (or being an admin) implies app.read, messaging.read and
        // the profile reads; nothing else.
        let mut parts = payments(&[("user:human:account:C", "viewer", "profile:PAY")]);
        parts.direct.clear();
        parts.default_role = None;
        let f = fixture(parts);
        for user in ["human:account:A", "human:account:C"] {
            let p = f.user(user, &[]);
            assert_eq!(kind(&f.check(&p, "app.info", "app.read", None)), "allow");
            assert_eq!(
                kind(&f.check(&p, "profiles.list", catalogue::PROFILES_PERSONAL, None)),
                "allow"
            );
            // A workspace admin calls the connection procedures (their handlers decide by
            // owner); an assigned person does not, and nobody keeps personal ones by it.
            let want = if user == "human:account:A" {
                "allow"
            } else {
                "missing"
            };
            assert_eq!(
                kind(&f.check(&p, "profiles.create", catalogue::PROFILES_PERSONAL, None)),
                want
            );
            assert!(!f.authz.permits(&p, catalogue::PROFILES_PERSONAL, None));
            assert_eq!(
                kind(&f.check(&p, "admin.users.list", "admin.users.read", None)),
                "missing"
            );
        }
        let nobody = f.user("human:account:N", &[]);
        assert_eq!(
            kind(&f.check(&nobody, "app.info", "app.read", None)),
            "missing"
        );
    }

    #[test]
    fn no_role_holds_workspaces_manage() {
        let mut parts = direct("human:account:U", "manager", Scope::everywhere());
        parts.custom_roles.push(CustomRole {
            id: "manager".into(),
            name: "Manager".into(),
            description: String::new(),
            permissions: [catalogue::WORKSPACES_MANAGE, "app.read"]
                .map(str::to_owned)
                .into(),
        });
        let f = fixture(parts);
        let u = f.user("human:account:U", &[]);
        let w1 = TargetRef::new(catalogue::WORKSPACE_TARGET, "W1");
        assert_eq!(
            kind(&f.check(
                &u,
                "workspaces.setAdmins",
                catalogue::WORKSPACES_MANAGE,
                Some(&w1)
            )),
            "policy"
        );
        assert!(
            !f.policy
                .current()
                .grants("manager", catalogue::WORKSPACES_MANAGE)
        );
    }

    #[test]
    fn administrators_hold_admin_everywhere() {
        let policy = Policy::new(direct("human:account:U", "admin", Scope::everywhere()));
        assert!(is_administrator(&policy.in_force("human:account:U", &[])));
        let policy = Policy::new(direct("human:account:U", "admin", scope(&["profile:P"])));
        assert!(!is_administrator(&policy.in_force("human:account:U", &[])));
    }
}
