//! The audit log of Mightyconsole (DOC-25 §3.5, TSK-137).
//!
//! The log is the shared durable one: hash-chained JSON Lines on the `security-types` v1 record,
//! one `fsync` per entry (`audit-jsonl`), in `DATA/audit/`. This module decides what goes into it
//! and in which words:
//!
//! - [`McAuditSink`] sits between the Ambidex router and the log. The router offers every call
//!   that runs (admission and completion) and every refusal; the sink keeps the Write and
//!   Destructive calls, the **sensitive reads** and every refusal, and drops the rest. A sensitive
//!   read is a procedure marked `audit = "always"` (DOC-25 §3.5.2): the classification lives in
//!   the procedure, the sink reads it from the router's table ([`SensitiveTable::fill`]) and has
//!   no list of names. `audit.reads = "all"` keeps every call. The quiet calls (`term.write`,
//!   `term.resize`, `nats.obj.uploadPart`, `api.uploads.part`: one per keystroke batch or 4 MiB
//!   part; `api.live.message`: its own entry is written before it leaves) stay out
//!   whatever the setting, because terminal input carries typed passwords and the upload that
//!   started them is recorded; a refusal of one is still recorded.
//! - [`EventLog`] writes the events that are not calls: sign-in, sign-out, a session ending, the
//!   server starting and stopping ([`Event`]). They come from the sign-in hooks and are written
//!   in order by one task, outside every lock. A failure to write one is reported on stderr and
//!   never blocks the sign-in: the calls that follow still fail closed.
//! - A log that cannot be opened (broken chain, unreadable) stops the start; the
//!   [`UnavailableAuditSink`](audit_jsonl::UnavailableAuditSink) stands in only where the server
//!   is built without a log, and refuses every entry, so Write, Destructive and sensitive Read
//!   calls end with `Unavailable` and nothing happens unrecorded.
//!
//! Entries never hold an input, a secret, a token or data read from a target: the router's entry
//! carries only the digest of the input with its `redact` paths replaced, and the detail added
//! here is limited to the keys of §3.5.1 with identifiers, counts and addresses as values.
//! `audit.stderr = true` keeps v0.1's one-line-per-call log on stderr for operators who want it.

use std::collections::HashSet;
use std::io::Write as _;
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use ambidex::{AuditMode, Router};
use audit_jsonl::{AuditLogError, SegmentOptions, SegmentPolicy, SegmentedSink, segments::Warn};
use security_types::{
    Action, AuditDecision, AuditDetail, AuditEntry, AuditError, AuditPrincipal, AuditSink,
    BoxFuture, Digest, Outcome, Principal, PrincipalKind, Reason, Risk, SessionId, TenantId,
    new_correlation_id, unix_now_ms,
};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;

/// Where the lines go: stderr, or a buffer in tests.
pub trait LineWriter: Send + Sync + 'static {
    fn line(&self, line: &str);
}

/// Writes to the process's stderr.
pub struct Stderr;

impl LineWriter for Stderr {
    fn line(&self, line: &str) {
        let _ = writeln!(std::io::stderr().lock(), "{line}");
    }
}

/// What a start refused for a broken log adds (DOC-25 §3.6.2 point 6, Open question 37 (i)).
pub const NEW_CHAIN_HINT: &str = "To start anyway, give --audit-new-chain. It moves the whole \
     log to audit/broken-<utc>/ and starts an empty one. The server no longer checks the old \
     records, and nothing shows what broke them until someone runs audit verify on that folder.";

/// The audit directory under the data directory (DOC-25 §3.6.3).
pub const AUDIT_DIR: &str = "audit";

/// `audit.reads` (DOC-25 §3.5.1, Open question 7).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Reads {
    /// Sensitive reads only (`audit = "always"`); the default.
    #[default]
    Sensitive,
    /// Every call that runs, as Ambidex §8 describes.
    All,
}

impl Reads {
    pub fn as_str(self) -> &'static str {
        match self {
            Reads::Sensitive => "sensitive",
            Reads::All => "all",
        }
    }
}

/// `[audit]`, resolved.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct AuditSettings {
    pub reads: Reads,
    /// Also write v0.1's one line per recorded call to stderr.
    pub stderr: bool,
    /// Segment size, retention and the size limit (DOC-25 §3.5.4, §3.5.6).
    pub policy: SegmentPolicy,
    /// `--audit-new-chain`: move a broken log aside and start a new chain (DOC-25 §3.6.2).
    pub new_chain: bool,
}

/// The calls the router's table marks `audit = "always"`.
///
/// Filled once from the router after every namespace is mounted (the sink is attached first).
/// Until then nothing is sensitive: no call can run before the server serves.
#[derive(Clone, Default)]
pub struct SensitiveTable(Arc<OnceLock<HashSet<String>>>);

impl SensitiveTable {
    /// Reads the table from `router`. The first fill wins.
    pub fn fill(&self, router: &Router) {
        let names = router
            .procedures()
            .iter()
            .filter(|meta| meta.audit == AuditMode::Always)
            .map(|meta| meta.name.clone())
            .collect();
        let _ = self.0.set(names);
    }

    pub fn contains(&self, procedure: &str) -> bool {
        self.0.get().is_some_and(|names| names.contains(procedure))
    }

    /// The marked procedures, sorted.
    pub fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = self
            .0
            .get()
            .map(|names| names.iter().cloned().collect())
            .unwrap_or_default();
        names.sort();
        names
    }
}

/// Detail a handler adds to its call's completion entry (DOC-27 §3.5: the group, the people and
/// the mappings a group change touched). The router writes the entry itself, after the handler
/// returned or was dropped, so the handler leaves its fields here under the call's correlation
/// id, and the sink takes them for that call's completion entry. At most [`AuditNotes::MAX`]
/// calls wait at once (the oldest is dropped first); a call that ends without one leaves nothing.
#[derive(Clone, Default)]
pub struct AuditNotes(Arc<std::sync::Mutex<NotesInner>>);

#[derive(Default)]
struct NotesInner {
    next: u64,
    /// By the call's correlation id: its order number and its fields.
    by_call: std::collections::HashMap<String, (u64, Vec<Note>)>,
}

/// One field of a handler's detail: a key of DOC-25 §3.5.1 and its value.
pub type Note = (&'static str, String);

/// A list in a handler's detail (DOC-27 OQ 15): `key` holds the entries joined with `", "` while
/// they fit in one value, `count_key` the total. Nothing when the list is empty.
pub fn list_note(
    notes: &mut Vec<Note>,
    key: &'static str,
    count_key: &'static str,
    items: impl IntoIterator<Item = String>,
) {
    let mut joined = String::new();
    let mut total = 0;
    let mut full = false;
    for item in items {
        total += 1;
        let more = if joined.is_empty() { 0 } else { 2 } + item.len();
        if full || joined.len() + more > AuditDetail::MAX_VALUE_BYTES {
            full = true;
            continue;
        }
        if !joined.is_empty() {
            joined.push_str(", ");
        }
        joined.push_str(&item);
    }
    if total > 0 {
        notes.push((key, joined));
        notes.push((count_key, total.to_string()));
    }
}

impl AuditNotes {
    /// Calls whose notes are kept at once: more than the statements a server runs at a time,
    /// whose notes wait from their start.
    pub const MAX: usize = 4096;

    /// Leaves `fields` for the completion entry of the call `ctx` is, after those it already left
    /// (values are clipped to the detail's limit when written).
    pub fn add(&self, ctx: &ambidex::Ctx, fields: Vec<Note>) {
        if fields.is_empty() {
            return;
        }
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let n = inner.next;
        inner.next += 1;
        inner
            .by_call
            .entry(ctx.correlation_id().to_owned())
            .or_insert((n, Vec::new()))
            .1
            .extend(fields);
        if inner.by_call.len() > AuditNotes::MAX {
            let oldest = inner.by_call.iter().min_by_key(|(_, (n, _))| *n);
            if let Some(id) = oldest.map(|(id, _)| id.clone()) {
                inner.by_call.remove(&id);
            }
        }
    }

    /// The fields left for the call `entry` completes; none for an admission or a refusal.
    fn take(&self, entry: &AuditEntry) -> Vec<Note> {
        if entry.outcome == Outcome::Started || entry.decision != AuditDecision::Allow {
            return Vec::new();
        }
        let mut inner = self.0.lock().unwrap_or_else(|e| e.into_inner());
        inner
            .by_call
            .remove(&entry.correlation_id)
            .map(|(_, fields)| fields)
            .unwrap_or_default()
    }
}

/// The calls that are never recorded unless refused (see the module docs).
const QUIET: [&str; 5] = [
    "term.write",
    "term.resize",
    "nats.obj.uploadPart",
    "api.uploads.part",
    // Its one entry is written before the message leaves (`Event::ApiLive`).
    "api.live.message",
];

/// What the router writes into: the filter in front of the log.
pub struct McAuditSink {
    inner: Arc<dyn AuditSink>,
    sensitive: SensitiveTable,
    settings: AuditSettings,
    lines: Arc<dyn LineWriter>,
    notes: AuditNotes,
    confirmations: Option<Arc<crate::authz::confirm::Confirmations>>,
}

impl McAuditSink {
    pub fn new(
        inner: Arc<dyn AuditSink>,
        sensitive: SensitiveTable,
        settings: AuditSettings,
        lines: Arc<dyn LineWriter>,
    ) -> McAuditSink {
        McAuditSink {
            inner,
            sensitive,
            settings,
            lines,
            notes: AuditNotes::default(),
            confirmations: None,
        }
    }

    /// Names, on an allowed Destructive call's entries, the confirmation it used (DOC-25 §3.5:
    /// `approval`).
    #[must_use]
    pub fn with_confirmations(
        mut self,
        confirmations: Arc<crate::authz::confirm::Confirmations>,
    ) -> McAuditSink {
        self.confirmations = Some(confirmations);
        self
    }

    /// Takes the handlers' detail from `notes` ([`AuditNotes`]).
    #[must_use]
    pub fn with_notes(mut self, notes: AuditNotes) -> McAuditSink {
        self.notes = notes;
        self
    }

    /// Whether the entry of a call or a refusal goes into the log.
    pub fn recorded(&self, entry: &AuditEntry) -> bool {
        let name = entry.action.name.as_str();
        if !matches!(entry.decision, AuditDecision::Allow) {
            return true;
        }
        if QUIET.contains(&name) {
            return false;
        }
        entry.risk >= Risk::Write
            || self.settings.reads == Reads::All
            || self.sensitive.contains(name)
    }

    /// v0.1's line for an entry (`audit.stderr`).
    pub fn line(entry: &AuditEntry) -> String {
        let refused = !matches!(entry.decision, AuditDecision::Allow);
        let what = match (&entry.decision, &entry.outcome) {
            (AuditDecision::Allow, Outcome::Started) => "started".to_owned(),
            (AuditDecision::Allow, Outcome::Success) => "ok".to_owned(),
            (AuditDecision::Allow, Outcome::Error { code }) => format!("error {code}"),
            _ => "refused".to_owned(),
        };
        let risk = match entry.risk {
            Risk::Read => "read",
            Risk::Write => "write",
            Risk::Destructive => "destructive",
        };
        let duration = entry
            .duration_ms
            .filter(|_| !refused)
            .map(|ms| format!(" {ms} ms"))
            .unwrap_or_default();
        format!(
            "mightyconsole-server: call {} {risk} {what}{duration} ({})",
            entry.action.name, entry.correlation_id
        )
    }
}

/// The detail of a call's entry: its tool, for a refusal the kind of reason (§3.5.1), and what
/// the handler left ([`AuditNotes`]), each value clipped to the detail's limit.
fn call_detail(entry: &AuditEntry, notes: Vec<Note>) -> Option<AuditDetail> {
    let mut fields: Vec<(&str, String)> = Vec::new();
    if let Some((tool, _)) = entry.action.name.split_once('.') {
        fields.push(("tool", tool.to_owned()));
    }
    if let AuditDecision::Deny { reason } = &entry.decision {
        fields.push(("reason", reason_kind(reason).to_owned()));
    }
    fields.extend(notes.into_iter().map(|(key, value)| (key, clip(&value))));
    detail(fields)
}

/// What a detail over the limit goes without first, the last of these before the others: a send
/// with everything has more than the 16 fields an entry holds, and must still say how it went.
const CUT_FIRST: [&str; 4] = ["variables_set", "files", "scripts", "tests_failed"];

/// `fields` as a detail, the first of each key. Over the limit, [`CUT_FIRST`] are left out.
fn detail(fields: Vec<(&str, String)>) -> Option<AuditDetail> {
    let mut kept: Vec<(&str, String)> = Vec::new();
    for (key, value) in fields {
        if !kept.iter().any(|(k, _)| *k == key) {
            kept.push((key, value));
        }
    }
    if kept.len() > AuditDetail::MAX_FIELDS {
        kept.sort_by_key(|(key, _)| CUT_FIRST.iter().position(|c| c == key).map(|at| at + 1));
        kept.truncate(AuditDetail::MAX_FIELDS);
    }
    AuditDetail::new(kept).ok()
}

fn reason_kind(reason: &Reason) -> &'static str {
    match reason {
        Reason::UnknownPermission { .. } => "unknown_permission",
        Reason::MissingPermission { .. } => "missing_permission",
        Reason::OutOfScope { .. } => "out_of_scope",
        Reason::TenantMismatch => "tenant_mismatch",
        Reason::Policy { .. } => "policy",
    }
}

impl AuditSink for McAuditSink {
    fn append(&self, mut entry: AuditEntry) -> BoxFuture<'_, Result<(), AuditError>> {
        let notes = self.notes.take(&entry);
        // A handler's refusal (its detail names a `reason`) is recorded whatever the call's risk.
        // So `reason` is reserved for refusals: a handler note under that key is always kept.
        if !self.recorded(&entry) && !notes.iter().any(|(k, _)| *k == "reason") {
            return Box::pin(std::future::ready(Ok(())));
        }
        if self.settings.stderr {
            self.lines.line(&McAuditSink::line(&entry));
        }
        if entry.detail.is_none() {
            entry.detail = call_detail(&entry, notes);
        }
        if entry.approval_id.is_none()
            && entry.risk == Risk::Destructive
            && entry.decision == AuditDecision::Allow
            && let (Some(c), Some(p)) = (&self.confirmations, entry.principal_chain.first())
        {
            entry.approval_id = c.approval_of(
                (
                    ambidex_axum::login_session_of(p.session.as_str()),
                    &p.id,
                    &entry.action.name,
                    entry.input_digest,
                ),
                &entry.correlation_id,
                entry.outcome == Outcome::Started,
            );
        }
        self.inner.append(entry)
    }
}

/// An event that is not a call (DOC-25 §3.5.1). Values are identifiers, counts, addresses and
/// reasons: never a token, code, cookie or secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Event {
    /// `auth.login` by the user.
    Login {
        user: String,
        session: String,
        method: String,
        ip: Option<IpAddr>,
        groups: usize,
        roles: Vec<String>,
    },
    /// `auth.login` that failed, by `system:auth`.
    LoginFailed {
        error: String,
        reason: String,
        ip: Option<IpAddr>,
    },
    /// `auth.logout`.
    Logout {
        user: String,
        session: String,
        ip: Option<IpAddr>,
    },
    /// `auth.session.end`: a session ended without sign-out.
    SessionEnd {
        user: String,
        session: String,
        reason: String,
        by: Option<String>,
    },
    /// `server.start`.
    ServerStart {
        version: String,
        mode: String,
        exposed: bool,
    },
    /// `server.stop`.
    ServerStop,
    /// `auth.admin.reset` (DOC-25 §3.2.7): `via` is `stopped` (the command opened the store) or
    /// `request` (the running server performed it).
    AdminReset { via: String },
    /// `auth.signup`: a built-in account made by sign-up, by that account.
    Signup { user: String, ip: Option<IpAddr> },
    /// `auth.lockout`, by `system:auth`: too many failures locked `user` until `until_ms`.
    Lockout {
        user: String,
        ip: Option<IpAddr>,
        until_ms: u64,
    },
    /// `secrets.rewrap` (DOC-25 §3.4.5), by `system:server`, when the re-wrap job starts and
    /// when it ends: the keys it moves entries from, the active key, how many entries.
    SecretsRewrap {
        phase: &'static str,
        from: Vec<String>,
        to: String,
        count: u64,
    },
    /// `server.restore` (DOC-25 §3.4.6), by `system:server`: the first start after a restore,
    /// with the backup's last audit record.
    ServerRestore {
        backup_seq: String,
        backup_hash: String,
    },
    /// `auth.account.leftovers` (DOC-25 §3.2.6), by `system:server`: at start, what accounts
    /// deleted before their delete took it with them still owned alone was removed: how many
    /// accounts, and their personal profiles, other personal things, secrets and other rows.
    AccountLeftovers {
        accounts: usize,
        profiles: usize,
        things: usize,
        secrets: usize,
        rows: usize,
    },
    /// `codec.decode` or `codec.encode` (DOC-25 §3.5.1, Open question 9), by `system:codec`: one
    /// request to the codec endpoint. `token` is the first 8 bytes, hex, of the SHA-256 of the
    /// caller's `Authorization` (none without one); `status` is the HTTP status answered.
    Codec {
        operation: String,
        profile: String,
        namespace: String,
        origin: Option<String>,
        count: usize,
        token: Option<String>,
        status: u16,
    },
    /// `terminal.start` (DOC-21 Open question 80): a terminal the call `procedure` of
    /// `principal` opened, with what it runs (`fields`: identifiers, never what is typed). The
    /// call's own entries carry the same `input_digest`; its completion entry the same fields.
    TerminalStart {
        principal: Principal,
        procedure: String,
        target: Option<security_types::TargetRef>,
        input_digest: Digest,
        fields: Vec<Note>,
    },
    /// `command.start` and `command.end` (DOC-21 Open question 119): a command the call
    /// `procedure` of `principal` runs on a host over SSH (Compose Up), with the connection, the
    /// login, the project and the command line in `fields`; the end adds how it ended. Its
    /// output is never recorded. The call's own entries carry the same `input_digest`; the end
    /// may come after the call's completion (the command goes on when the tab closes).
    HostCommand {
        phase: CommandPhase,
        principal: Principal,
        procedure: String,
        target: Option<security_types::TargetRef>,
        input_digest: Digest,
        fields: Vec<Note>,
    },
    /// `api.spec.sync` started by `api.connect` (DOC-30 §3.4, OQ 53): recorded as the person who
    /// connected, the connect's call as its parent, once it ended (trigger `connect`). Started by
    /// the background check (§3.17.6): `system:api-sync`, no parent, trigger `background`.
    /// `fields`: identifiers and counts (`version`, `changed`); `error` when it failed.
    ApiSync {
        principal: Principal,
        target: Option<security_types::TargetRef>,
        parent: String,
        fields: Vec<Note>,
        error: Option<String>,
    },
    /// `api.send.script` (DOC-39 §9.3): a request a script of a send makes, written before it
    /// leaves. The send's call is its parent. `fields`: identifiers only (profile, environment,
    /// method, path).
    ApiScriptSend {
        principal: Principal,
        target: Option<security_types::TargetRef>,
        parent: String,
        risk: Risk,
        fields: Vec<Note>,
    },
    /// `api.runs.send` and `api.runs.end` (DOC-39 §9.3): a send of a run, and how the run ended.
    /// The call that started the run is their parent. `fields`: identifiers and counts only, the
    /// run's id among them.
    ApiRun {
        principal: Principal,
        target: Option<security_types::TargetRef>,
        parent: String,
        end: bool,
        risk: Risk,
        fields: Vec<Note>,
        error: Option<String>,
    },
    /// `api.live.*` that is not a call's entry (DOC-41 §3.1): a message sent on an open connection
    /// and a reconnect, each written before it leaves, and the end of an answer the page never
    /// opened. The call that holds the connection is their parent. `fields`: identifiers, numbers
    /// and sizes, never a message.
    ApiLive {
        name: &'static str,
        principal: Principal,
        target: Option<security_types::TargetRef>,
        parent: Option<String>,
        risk: Risk,
        outcome: Outcome,
        fields: Vec<Note>,
    },
    /// A request to an OAuth 2 token endpoint made for a send (DOC-30 §3.17.1): "every login is
    /// a send in the audit log (`credential: login`)". The send's call is its parent. `fields`:
    /// identifiers only (profile, environment, scheme, whose, grant, the endpoint's origin,
    /// status); `error`: RFC 6749's `error` code or the status, never the endpoint's text.
    ApiLogin {
        principal: Principal,
        target: Option<security_types::TargetRef>,
        parent: String,
        fields: Vec<Note>,
        error: Option<String>,
    },
    /// One value read from a vault of the configuration (DOC-40 §9.3), a child of the call it is
    /// for. `fields`: the vault, path, key and whose login; `error`: a code. Never the value.
    VaultRead {
        principal: Principal,
        target: Option<security_types::TargetRef>,
        parent: String,
        fields: Vec<Note>,
        error: Option<String>,
    },
    /// The end of a person's sign-in at an identity provider for the API client (DOC-40 §9.3); the
    /// call that waited for it is its parent. `fields`: identifiers and the provider's origin;
    /// `error`: a code, never what the provider sent.
    ApiSignIn {
        principal: Principal,
        target: Option<security_types::TargetRef>,
        parent: String,
        fields: Vec<Note>,
        error: Option<String>,
    },
}

/// Which entry of a command on a host ([`Event::HostCommand`]).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CommandPhase {
    Start,
    /// The end: `None` when it exited with 0, else the outcome's code (`Failed` for another exit
    /// code, `DeadlineExceeded` when the server stopped waiting, `Unavailable` when the SSH
    /// session ended first).
    End(Option<&'static str>),
}

/// Clips `text` to the detail's value limit on a character boundary and replaces control
/// characters, so that an attacker-chosen string (an IdP's error text) cannot break the entry.
fn clip(text: &str) -> String {
    let mut out = String::new();
    for c in text.chars() {
        let c = if c.is_control() { ' ' } else { c };
        if out.len() + c.len_utf8() > AuditDetail::MAX_VALUE_BYTES {
            break;
        }
        out.push(c);
    }
    out
}

fn ip_text(ip: &Option<IpAddr>) -> String {
    ip.map_or_else(|| "-".to_owned(), |ip| ip.to_string())
}

impl Event {
    /// The action name of the entry.
    pub fn name(&self) -> &'static str {
        match self {
            Event::Login { .. } | Event::LoginFailed { .. } => "auth.login",
            Event::Logout { .. } => "auth.logout",
            Event::SessionEnd { .. } => "auth.session.end",
            Event::ServerStart { .. } => "server.start",
            Event::ServerStop => "server.stop",
            Event::AdminReset { .. } => "auth.admin.reset",
            Event::Signup { .. } => "auth.signup",
            Event::Lockout { .. } => "auth.lockout",
            Event::SecretsRewrap { .. } => "secrets.rewrap",
            Event::ServerRestore { .. } => "server.restore",
            Event::AccountLeftovers { .. } => "auth.account.leftovers",
            Event::TerminalStart { .. } => "terminal.start",
            Event::HostCommand {
                phase: CommandPhase::Start,
                ..
            } => "command.start",
            Event::HostCommand { .. } => "command.end",
            Event::ApiSync { .. } => "api.spec.sync",
            Event::ApiLogin { .. } => "api.send.login",
            Event::ApiSignIn { .. } => "api.signIn.done",
            Event::VaultRead { .. } => "vaults.read",
            Event::ApiScriptSend { .. } => "api.send.script",
            Event::ApiRun { end: false, .. } => "api.runs.send",
            Event::ApiRun { end: true, .. } => "api.runs.end",
            Event::ApiLive { name, .. } => name,
            Event::Codec { operation, .. } => match operation.as_str() {
                "decode" => "codec.decode",
                "encode" => "codec.encode",
                _ => "codec.request",
            },
        }
    }

    /// The entry for this event, in `tenant`.
    pub fn entry(&self, tenant: &TenantId, correlation_id: String, now_ms: u64) -> AuditEntry {
        let system = |id: &str| AuditPrincipal {
            kind: PrincipalKind::System,
            id: id.to_owned(),
            tenant: tenant.clone(),
            session: SessionId::new("-"),
        };
        let human = |user: &str, session: &str| {
            AuditPrincipal::chain_of(&Principal {
                kind: PrincipalKind::Human,
                id: user.to_owned(),
                tenant: tenant.clone(),
                on_behalf_of: None,
                roles: vec![],
                session: SessionId::new(session),
            })
        };
        let (principal_chain, decision, outcome, fields): (_, _, _, Vec<(&str, String)>) =
            match self {
                Event::Login {
                    user,
                    session,
                    method,
                    ip,
                    groups,
                    roles,
                } => (
                    human(user, session),
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![
                        ("method", clip(method)),
                        ("ip", ip_text(ip)),
                        ("groups", groups.to_string()),
                        ("roles", clip(&roles.join(","))),
                    ],
                ),
                Event::LoginFailed { error, reason, ip } => (
                    vec![system("system:auth")],
                    AuditDecision::Deny {
                        reason: Reason::Policy {
                            message: clip(error),
                        },
                    },
                    Outcome::Error { code: clip(error) },
                    vec![("reason", clip(reason)), ("ip", ip_text(ip))],
                ),
                Event::Logout { user, session, ip } => (
                    human(user, session),
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![("ip", ip_text(ip))],
                ),
                Event::SessionEnd {
                    user,
                    session,
                    reason,
                    by,
                } => {
                    let mut fields = vec![("reason", clip(reason))];
                    if let Some(by) = by {
                        fields.push(("by", clip(by)));
                    }
                    (
                        human(user, session),
                        AuditDecision::Allow,
                        Outcome::Success,
                        fields,
                    )
                }
                Event::ServerStart {
                    version,
                    mode,
                    exposed,
                } => (
                    vec![system("system:server")],
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![
                        ("version", clip(version)),
                        ("mode", clip(mode)),
                        ("exposed", exposed.to_string()),
                    ],
                ),
                Event::ServerStop => (
                    vec![system("system:server")],
                    AuditDecision::Allow,
                    Outcome::Success,
                    Vec::new(),
                ),
                Event::AdminReset { via } => (
                    vec![system("system:server")],
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![("via", clip(via))],
                ),
                Event::Signup { user, ip } => (
                    human(user, "-"),
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![("ip", ip_text(ip))],
                ),
                Event::Lockout { user, ip, until_ms } => (
                    vec![system("system:auth")],
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![
                        ("user", clip(user)),
                        ("ip", ip_text(ip)),
                        ("until", until_ms.to_string()),
                    ],
                ),
                Event::SecretsRewrap {
                    phase,
                    from,
                    to,
                    count,
                } => (
                    vec![system("system:server")],
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![
                        ("phase", (*phase).to_owned()),
                        ("from", clip(&from.join(","))),
                        ("to", clip(to)),
                        ("count", count.to_string()),
                    ],
                ),
                Event::ServerRestore {
                    backup_seq,
                    backup_hash,
                } => (
                    vec![system("system:server")],
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![
                        ("backup_seq", clip(backup_seq)),
                        ("backup_hash", clip(backup_hash)),
                    ],
                ),
                Event::AccountLeftovers {
                    accounts,
                    profiles,
                    things,
                    secrets,
                    rows,
                } => (
                    vec![system("system:server")],
                    AuditDecision::Allow,
                    Outcome::Success,
                    vec![
                        ("accounts", accounts.to_string()),
                        ("profiles", profiles.to_string()),
                        ("things", things.to_string()),
                        ("secrets", secrets.to_string()),
                        ("rows", rows.to_string()),
                    ],
                ),
                Event::Codec {
                    profile,
                    namespace,
                    origin,
                    count,
                    token,
                    status,
                    ..
                } => (
                    vec![system("system:codec")],
                    AuditDecision::Allow,
                    if (200..300).contains(status) {
                        Outcome::Success
                    } else {
                        Outcome::Error {
                            code: status.to_string(),
                        }
                    },
                    vec![
                        ("profile", clip(profile)),
                        (
                            "namespace",
                            clip(if namespace.is_empty() { "-" } else { namespace }),
                        ),
                        ("origin", clip(origin.as_deref().unwrap_or("-"))),
                        ("count", count.to_string()),
                        ("token", token.clone().unwrap_or_else(|| "-".to_owned())),
                        ("status", status.to_string()),
                    ],
                ),
                Event::TerminalStart {
                    principal,
                    procedure,
                    fields,
                    ..
                } => {
                    let mut all = vec![
                        (
                            "tool",
                            procedure.split('.').next().unwrap_or_default().to_owned(),
                        ),
                        ("procedure", clip(procedure)),
                    ];
                    all.extend(fields.iter().map(|(k, v)| (*k, clip(v))));
                    (
                        AuditPrincipal::chain_of(principal),
                        AuditDecision::Allow,
                        Outcome::Success,
                        all,
                    )
                }
                Event::HostCommand {
                    phase,
                    principal,
                    procedure,
                    fields,
                    ..
                } => {
                    let mut all = vec![
                        (
                            "tool",
                            procedure.split('.').next().unwrap_or_default().to_owned(),
                        ),
                        ("procedure", clip(procedure)),
                    ];
                    all.extend(fields.iter().map(|(k, v)| (*k, clip(v))));
                    let outcome = match phase {
                        CommandPhase::Start | CommandPhase::End(None) => Outcome::Success,
                        CommandPhase::End(Some(code)) => Outcome::Error {
                            code: (*code).to_owned(),
                        },
                    };
                    (
                        AuditPrincipal::chain_of(principal),
                        AuditDecision::Allow,
                        outcome,
                        all,
                    )
                }
                Event::ApiSync {
                    principal,
                    fields,
                    error,
                    ..
                } => {
                    let background = principal.kind == PrincipalKind::System;
                    let trigger = if background { "background" } else { "connect" };
                    let mut all = vec![("tool", "api".to_owned()), ("trigger", trigger.to_owned())];
                    all.extend(fields.iter().map(|(k, v)| (*k, clip(v))));
                    let outcome = match error {
                        None => Outcome::Success,
                        Some(e) => {
                            all.push(("error", clip(e)));
                            Outcome::Error {
                                code: "Remote".to_owned(),
                            }
                        }
                    };
                    let chain = if background {
                        vec![system(&principal.id)]
                    } else {
                        AuditPrincipal::chain_of(principal)
                    };
                    (chain, AuditDecision::Allow, outcome, all)
                }
                Event::ApiScriptSend {
                    principal, fields, ..
                } => {
                    let mut all = vec![("tool", "api".to_owned())];
                    all.extend(fields.iter().map(|(k, v)| (*k, clip(v))));
                    (
                        AuditPrincipal::chain_of(principal),
                        AuditDecision::Allow,
                        Outcome::Success,
                        all,
                    )
                }
                Event::ApiLive {
                    principal,
                    fields,
                    outcome,
                    ..
                } => {
                    let mut all = vec![("tool", "api".to_owned())];
                    all.extend(fields.iter().map(|(k, v)| (*k, clip(v))));
                    (
                        AuditPrincipal::chain_of(principal),
                        AuditDecision::Allow,
                        outcome.clone(),
                        all,
                    )
                }
                Event::ApiRun {
                    principal,
                    fields,
                    error,
                    ..
                } => {
                    let mut all = vec![("tool", "api".to_owned())];
                    all.extend(fields.iter().map(|(k, v)| (*k, clip(v))));
                    let outcome = match error {
                        None => Outcome::Success,
                        Some(e) => {
                            all.push(("error", clip(e)));
                            Outcome::Error {
                                code: "Failed".into(),
                            }
                        }
                    };
                    (
                        AuditPrincipal::chain_of(principal),
                        AuditDecision::Allow,
                        outcome,
                        all,
                    )
                }
                Event::ApiLogin {
                    principal,
                    fields,
                    error,
                    ..
                }
                | Event::ApiSignIn {
                    principal,
                    fields,
                    error,
                    ..
                }
                | Event::VaultRead {
                    principal,
                    fields,
                    error,
                    ..
                } => {
                    let mut all = vec![
                        ("tool", "api".to_owned()),
                        ("credential", "login".to_owned()),
                    ];
                    all.extend(fields.iter().map(|(k, v)| (*k, clip(v))));
                    let outcome = match error {
                        None => Outcome::Success,
                        Some(e) => {
                            all.push(("error", clip(e)));
                            Outcome::Error {
                                code: "Remote".to_owned(),
                            }
                        }
                    };
                    (
                        AuditPrincipal::chain_of(principal),
                        AuditDecision::Allow,
                        outcome,
                        all,
                    )
                }
            };
        let name = self.name();
        let (target, risk, input_digest) = match self {
            Event::TerminalStart {
                target,
                input_digest,
                ..
            }
            | Event::HostCommand {
                target,
                input_digest,
                ..
            } => (target.clone(), Risk::Write, *input_digest),
            Event::ApiSync { target, .. }
            | Event::ApiLogin { target, .. }
            | Event::VaultRead { target, .. }
            | Event::ApiSignIn { target, .. } => (target.clone(), Risk::Read, Digest::ZERO),
            Event::ApiScriptSend { target, risk, .. }
            | Event::ApiRun { target, risk, .. }
            | Event::ApiLive { target, risk, .. } => (target.clone(), *risk, Digest::ZERO),
            _ => (None, Risk::Read, Digest::ZERO),
        };
        let parent_correlation_id = match self {
            Event::ApiSync { parent, .. }
            | Event::ApiLogin { parent, .. }
            | Event::ApiSignIn { parent, .. }
            | Event::VaultRead { parent, .. }
            | Event::ApiScriptSend { parent, .. }
            | Event::ApiRun { parent, .. } => Some(parent.clone()),
            Event::ApiLive { parent, .. } => parent.clone(),
            _ => None,
        };
        AuditEntry {
            timestamp_unix_ms: now_ms,
            principal_chain,
            tenant: tenant.clone(),
            action: Action::new(name, name),
            target,
            risk,
            decision,
            approval_id: None,
            outcome,
            duration_ms: None,
            correlation_id,
            input_digest,
            statement_digest: None,
            delivery: None,
            parent_correlation_id,
            detail: detail(fields),
        }
    }

    /// The `audit.stderr` line for the event.
    pub fn line(&self) -> String {
        let text = match self {
            Event::Login {
                user,
                session,
                method,
                ip,
                groups,
                ..
            } => format!(
                "auth.login ok {user} session {session} method {method} from {} ({groups} groups)",
                ip_text(ip)
            ),
            Event::LoginFailed { error, reason, ip } => format!(
                "auth.login refused ({error}) from {}: {}",
                ip_text(ip),
                clip(reason)
            ),
            Event::Logout { user, session, ip } => {
                format!("auth.logout {user} session {session} from {}", ip_text(ip))
            }
            Event::SessionEnd {
                user,
                session,
                reason,
                by,
            } => {
                let by = by
                    .as_ref()
                    .map(|by| format!(" by {by}"))
                    .unwrap_or_default();
                format!("auth.session.end {user} session {session} ({reason}){by}")
            }
            Event::ServerStart {
                version,
                mode,
                exposed,
            } => format!("server.start {version} ({mode}, exposed {exposed})"),
            Event::ServerStop => "server.stop".to_owned(),
            Event::AdminReset { via } => format!("auth.admin.reset (via {via})"),
            Event::Signup { user, ip } => format!("auth.signup {user} from {}", ip_text(ip)),
            Event::Lockout { user, ip, until_ms } => format!(
                "auth.lockout {user} (failures from {}) until {until_ms}",
                ip_text(ip)
            ),
            Event::SecretsRewrap {
                phase,
                from,
                to,
                count,
            } => format!(
                "secrets.rewrap {phase}: {count} entr{} from {} to {to}",
                if *count == 1 { "y" } else { "ies" },
                from.join(", ")
            ),
            Event::ServerRestore {
                backup_seq,
                backup_hash,
            } => format!("server.restore from a backup ending at seq {backup_seq} ({backup_hash})"),
            Event::AccountLeftovers {
                accounts,
                profiles,
                things,
                secrets,
                rows,
            } => format!(
                "auth.account.leftovers of {accounts} deleted account(s): {profiles} personal \
                 profile(s), {things} other personal thing(s), {secrets} secret(s), {rows} other row(s)"
            ),
            Event::Codec {
                operation,
                profile,
                namespace,
                origin,
                count,
                status,
                ..
            } => format!(
                "codec {operation} profile={profile} namespace={} origin={} payloads={count} -> {status}",
                if namespace.is_empty() { "-" } else { namespace },
                origin.as_deref().unwrap_or("-"),
            ),
            Event::TerminalStart {
                principal,
                procedure,
                fields,
                ..
            } => format!(
                "terminal.start {procedure} by {}: {}",
                principal.id,
                fields
                    .iter()
                    .map(|(k, v)| format!("{k}={}", clip(v)))
                    .collect::<Vec<_>>()
                    .join(" ")
            ),
            Event::ApiSync {
                principal,
                fields,
                error,
                ..
            }
            | Event::ApiLogin {
                principal,
                fields,
                error,
                ..
            }
            | Event::ApiSignIn {
                principal,
                fields,
                error,
                ..
            }
            | Event::VaultRead {
                principal,
                fields,
                error,
                ..
            } => format!(
                "{} by {}: {}{}",
                match self {
                    Event::ApiLogin { .. } => "api.send.login",
                    Event::ApiSignIn { .. } => "api.signIn.done",
                    Event::VaultRead { .. } => "vaults.read",
                    _ => "api.spec.sync (on connect)",
                },
                principal.id,
                fields
                    .iter()
                    .map(|(k, v)| format!("{k}={}", clip(v)))
                    .collect::<Vec<_>>()
                    .join(" "),
                error
                    .as_ref()
                    .map(|e| format!(" failed: {}", clip(e)))
                    .unwrap_or_default()
            ),
            Event::ApiScriptSend {
                principal, fields, ..
            }
            | Event::ApiRun {
                principal, fields, ..
            }
            | Event::ApiLive {
                principal, fields, ..
            } => format!(
                "{} by {}: {}",
                self.name(),
                principal.id,
                fields
                    .iter()
                    .map(|(k, v)| format!("{k}={}", clip(v)))
                    .collect::<Vec<_>>()
                    .join(" ")
            ),
            Event::HostCommand {
                principal,
                procedure,
                fields,
                ..
            } => format!(
                "{} {procedure} by {}: {}",
                self.name(),
                principal.id,
                fields
                    .iter()
                    .map(|(k, v)| format!("{k}={}", clip(v)))
                    .collect::<Vec<_>>()
                    .join(" ")
            ),
        };
        format!("mightyconsole-server: {text}")
    }
}

enum Message {
    /// With who waits to hear whether it was written.
    Entry(Box<AuditEntry>, Option<oneshot::Sender<bool>>),
    Flush(oneshot::Sender<()>),
}

/// Writes [`Event`]s to the log, in order, from one task.
#[derive(Clone)]
pub struct EventLog {
    tx: Option<mpsc::UnboundedSender<Message>>,
    tenant: TenantId,
    lines: Option<Arc<dyn LineWriter>>,
}

/// How long [`EventLog::flush`] waits for the writes in front of it.
const FLUSH_WAIT: Duration = Duration::from_secs(5);

impl EventLog {
    /// An event log that writes nowhere (`config check`, tests of other parts).
    pub fn discard() -> EventLog {
        EventLog {
            tx: None,
            tenant: TenantId::new("default"),
            lines: None,
        }
    }

    /// Starts the writer task. `lines` is `audit.stderr`'s line writer, and where a failed write
    /// is reported.
    pub fn spawn(
        sink: Arc<dyn AuditSink>,
        tenant: &str,
        stderr_lines: bool,
        out: Arc<dyn LineWriter>,
    ) -> (EventLog, JoinHandle<()>) {
        let (tx, mut rx) = mpsc::unbounded_channel::<Message>();
        let report = Arc::clone(&out);
        let task = tokio::spawn(async move {
            while let Some(message) = rx.recv().await {
                match message {
                    Message::Entry(entry, wrote) => {
                        let name = entry.action.name.clone();
                        let done = sink.append(*entry).await;
                        if let Some(wrote) = wrote {
                            let _ = wrote.send(done.is_ok());
                        }
                        if let Err(e) = done {
                            report.line(&format!(
                                "mightyconsole-server: WARNING: audit entry {name} not written: {}",
                                e.0
                            ));
                        }
                    }
                    Message::Flush(done) => {
                        let _ = done.send(());
                    }
                }
            }
        });
        let log = EventLog {
            tx: Some(tx),
            tenant: TenantId::new(tenant),
            lines: stderr_lines.then_some(out),
        };
        (log, task)
    }

    /// Queues the event. Never blocks; a closed log drops it.
    pub fn record(&self, event: &Event) {
        self.queue(event, None);
    }

    /// Writes the event and gives back whether it is in the log.
    pub async fn write(&self, event: &Event) -> bool {
        let (wrote, wait) = oneshot::channel();
        self.queue(event, Some(wrote));
        matches!(tokio::time::timeout(FLUSH_WAIT, wait).await, Ok(Ok(true)))
    }

    fn queue(&self, event: &Event, wrote: Option<oneshot::Sender<bool>>) {
        if let Some(lines) = &self.lines {
            lines.line(&event.line());
        }
        let Some(tx) = &self.tx else { return };
        let Ok(correlation_id) = new_correlation_id() else {
            return;
        };
        let entry = event.entry(&self.tenant, correlation_id, unix_now_ms());
        let _ = tx.send(Message::Entry(Box::new(entry), wrote));
    }

    /// Waits until everything queued so far is written (bounded).
    pub async fn flush(&self) {
        let Some(tx) = &self.tx else { return };
        let (done, wait) = oneshot::channel();
        if tx.send(Message::Flush(done)).is_ok() {
            let _ = tokio::time::timeout(FLUSH_WAIT, wait).await;
        }
    }
}

/// The log directory of a data directory.
pub fn audit_dir(data: &Path) -> PathBuf {
    data.join(AUDIT_DIR)
}

/// The first segment of a data directory's log, which holds a whole small log (tests).
pub fn log_path(data: &Path) -> PathBuf {
    audit_dir(data).join(audit_jsonl::check::segment_name(0))
}

/// Opens the log of the data directory: `DATA/audit/audit-<n>.jsonl`, every segment read and the
/// chain verified across them, a broken or unreadable log refused naming file, line and `seq`
/// (DOC-25 §3.6.2 point 6). With `settings.new_chain` a broken log is moved to `broken-<utc>/`
/// instead and a new chain starts, the name of the directory returned. With `checkpoint` keys
/// the checkpoint is checked (a tail cut before it is refused) and kept up to date (§3.5.4).
pub fn open_log(
    data: &Path,
    settings: &AuditSettings,
    tenant: &str,
    warn: Option<Warn>,
    checkpoint: Arc<audit_jsonl::checkpoint::CheckpointKeys>,
) -> Result<(SegmentedSink, Option<String>), AuditLogError> {
    let options = SegmentOptions {
        policy: settings.policy,
        tenant: TenantId::new(tenant),
        clock: Arc::new(security_types::SystemClock),
        warn,
        checkpoint,
    };
    let dir = audit_dir(data);
    if settings.new_chain {
        let (sink, moved_to) = SegmentedSink::open_new_chain(&dir, options)?;
        return Ok((sink, Some(moved_to)));
    }
    Ok((SegmentedSink::open(&dir, options)?, None))
}

#[cfg(test)]
mod tests {
    use super::*;
    use security_types::MemoryAuditLog;

    /// DOC-27 OQ 15: a short list names every entry; a long one what fits in a value, and both
    /// carry the total.
    #[test]
    fn a_list_names_what_fits_and_counts_the_rest() {
        let mut notes = Vec::new();
        list_note(
            &mut notes,
            "members_added",
            "members_added_count",
            Vec::new(),
        );
        assert!(notes.is_empty());
        list_note(
            &mut notes,
            "members_added",
            "members_added_count",
            ["human:oidc:a", "human:oidc:b"].map(str::to_owned),
        );
        assert_eq!(
            notes,
            [
                ("members_added", "human:oidc:a, human:oidc:b".to_owned()),
                ("members_added_count", "2".to_owned()),
            ]
        );
        let mut notes = Vec::new();
        let ids: Vec<String> = (0..100)
            .map(|i| format!("human:oidc:user-{i:03}"))
            .collect();
        list_note(
            &mut notes,
            "members_removed",
            "members_removed_count",
            ids.clone(),
        );
        let (_, joined) = &notes[0];
        assert!(joined.len() <= security_types::AuditDetail::MAX_VALUE_BYTES);
        let named: Vec<&str> = joined.split(", ").collect();
        assert_eq!(
            named,
            ids[..named.len()]
                .iter()
                .map(String::as_str)
                .collect::<Vec<_>>()
        );
        assert!(named.len() < 100);
        assert_eq!(notes[1], ("members_removed_count", "100".to_owned()));
    }

    /// A send with everything has more fields than an entry holds: how it went stays, for a call
    /// and for an event, and a key that comes twice does not lose the rest.
    #[test]
    fn a_detail_over_the_limit_keeps_what_happened() {
        const ALL: [&str; 19] = [
            "environment",
            "profile",
            "method",
            "variables_set",
            "scripts",
            "tests_failed",
            "endpoint",
            "credential",
            "auth",
            "files",
            "certificate",
            "resent",
            "redirects",
            "status",
            "bytes_out",
            "bytes_in",
            "profile",
            "protocol",
            "ended",
        ];
        let notes: Vec<Note> = ALL.iter().map(|k| (*k, "x".to_owned())).collect();
        let call = call_detail(&entry("api.send.write", Risk::Write), notes.clone());
        let event = Event::ApiLive {
            name: "api.live.reconnect",
            principal: Principal {
                kind: PrincipalKind::Human,
                id: "human:oidc:a".to_owned(),
                tenant: TenantId::new("t"),
                on_behalf_of: None,
                roles: vec![],
                session: SessionId::new("s"),
            },
            target: None,
            parent: None,
            risk: Risk::Read,
            outcome: Outcome::Success,
            fields: notes,
        };
        let event = event.entry(&TenantId::new("t"), "c-1".into(), 1).detail;
        for detail in [call, event] {
            let detail = detail.expect("a detail");
            assert_eq!(detail.len(), AuditDetail::MAX_FIELDS);
            for key in ALL.iter().chain(&["tool"]) {
                let cut = ["files", "scripts", "tests_failed"].contains(key);
                assert_eq!(detail.get(key).is_none(), cut, "{key}");
            }
        }
    }

    fn entry(name: &str, risk: Risk) -> AuditEntry {
        let mut entry = Event::ServerStop.entry(&TenantId::new("t"), "c-1".into(), 1);
        entry.action = Action::new(name, "x.read");
        entry.risk = risk;
        entry.principal_chain = vec![AuditPrincipal {
            kind: PrincipalKind::Human,
            id: "human:oidc:alice".into(),
            tenant: TenantId::new("t"),
            session: SessionId::new("s"),
        }];
        entry.detail = None;
        entry
    }

    struct Lines(std::sync::Mutex<Vec<String>>);

    impl LineWriter for Lines {
        fn line(&self, line: &str) {
            self.0.lock().unwrap().push(line.to_owned());
        }
    }

    fn sink(
        reads: Reads,
        stderr: bool,
        sensitive: &[&str],
    ) -> (McAuditSink, Arc<MemoryAuditLog>, Arc<Lines>) {
        let log = Arc::new(MemoryAuditLog::new());
        let lines = Arc::new(Lines(Default::default()));
        let table = SensitiveTable::default();
        let _ = table
            .0
            .set(sensitive.iter().map(|s| (*s).to_owned()).collect());
        let sink = McAuditSink::new(
            Arc::clone(&log) as Arc<dyn AuditSink>,
            table,
            AuditSettings {
                reads,
                stderr,
                ..AuditSettings::default()
            },
            Arc::clone(&lines) as Arc<dyn LineWriter>,
        );
        (sink, log, lines)
    }

    #[tokio::test]
    async fn writes_and_destroys_and_sensitive_reads_are_kept_and_other_reads_are_not() {
        let (sink, log, _) = sink(Reads::Sensitive, false, &["k8s.secrets.reveal"]);
        for (name, risk) in [
            ("nats.kv.put", Risk::Write),
            ("docker.containers.remove", Risk::Destructive),
            ("k8s.secrets.reveal", Risk::Read),
            ("nats.kv.get", Risk::Read),
            ("temporal.workflows.list", Risk::Read),
        ] {
            sink.append(entry(name, risk)).await.unwrap();
        }
        let kept: Vec<String> = log
            .entries()
            .iter()
            .map(|e| e.action.name.clone())
            .collect();
        assert_eq!(
            kept,
            [
                "nats.kv.put",
                "docker.containers.remove",
                "k8s.secrets.reveal"
            ]
        );
    }

    #[tokio::test]
    async fn reads_all_keeps_every_call_but_never_the_quiet_ones() {
        let (sink, log, _) = sink(Reads::All, false, &[]);
        for name in [
            "nats.kv.get",
            "term.write",
            "term.resize",
            "nats.obj.uploadPart",
            "api.uploads.part",
        ] {
            sink.append(entry(name, Risk::Write)).await.unwrap();
        }
        sink.append(entry("temporal.workflows.list", Risk::Read))
            .await
            .unwrap();
        let kept: Vec<String> = log
            .entries()
            .iter()
            .map(|e| e.action.name.clone())
            .collect();
        assert_eq!(kept, ["nats.kv.get", "temporal.workflows.list"]);
    }

    #[tokio::test]
    async fn a_refusal_is_kept_at_every_risk_and_names_why() {
        let (sink, log, _) = sink(Reads::Sensitive, false, &[]);
        for name in ["nats.kv.get", "term.write"] {
            let mut refused = entry(name, Risk::Read);
            refused.decision = AuditDecision::Deny {
                reason: Reason::MissingPermission {
                    perm: "nats.read".into(),
                },
            };
            refused.outcome = Outcome::Error {
                code: "PermissionDenied".into(),
            };
            sink.append(refused).await.unwrap();
        }
        let mut challenge = entry("nats.kv.purge", Risk::Destructive);
        challenge.decision = AuditDecision::NeedsApproval;
        challenge.approval_id = Some("apr-1".into());
        sink.append(challenge).await.unwrap();
        let entries = log.entries();
        assert_eq!(entries.len(), 3);
        let detail = |i: usize| serde_json::to_value(&entries[i].detail).unwrap();
        assert_eq!(
            detail(0),
            serde_json::json!({"reason": "missing_permission", "tool": "nats"})
        );
        assert_eq!(detail(2), serde_json::json!({"tool": "nats"}));
        assert_eq!(entries[2].approval_id.as_deref(), Some("apr-1"));
    }

    #[tokio::test]
    async fn a_call_entry_names_its_tool_and_holds_nothing_else() {
        let (sink, log, _) = sink(Reads::Sensitive, false, &[]);
        let mut write = entry("langgraph.threads.delete", Risk::Destructive);
        write.input_digest = Digest([7; 32]);
        sink.append(write).await.unwrap();
        let entries = log.entries();
        let text = serde_json::to_string(&entries[0]).unwrap();
        assert!(text.contains("\"tool\":\"langgraph\""));
        assert_eq!(entries[0].input_digest, Digest([7; 32]));
    }

    #[tokio::test]
    async fn stderr_option_prints_the_recorded_calls_only() {
        let (sink, _, lines) = sink(Reads::Sensitive, true, &["docker.containers.files.read"]);
        sink.append(entry("nats.kv.put", Risk::Write))
            .await
            .unwrap();
        sink.append(entry("docker.containers.files.read", Risk::Read))
            .await
            .unwrap();
        sink.append(entry("nats.kv.get", Risk::Read)).await.unwrap();
        {
            let lines = lines.0.lock().unwrap();
            assert_eq!(lines.len(), 2, "{lines:?}");
            assert!(lines[0].starts_with("mightyconsole-server: call nats.kv.put write"));
            assert!(lines[1].contains("docker.containers.files.read read"));
        }
        let (off, _, quiet) = sink_off();
        off.append(entry("nats.kv.put", Risk::Write)).await.unwrap();
        assert!(quiet.0.lock().unwrap().is_empty());
    }

    fn sink_off() -> (McAuditSink, Arc<MemoryAuditLog>, Arc<Lines>) {
        sink(Reads::Sensitive, false, &[])
    }

    #[test]
    fn the_table_is_read_from_the_routers_marks() {
        let router = crate::codegen_router();
        let table = SensitiveTable::default();
        assert!(!table.contains("docker.connect"), "empty until filled");
        table.fill(&router);
        let names = table.names();
        assert!(!names.is_empty());
        for meta in router.procedures() {
            assert_eq!(
                table.contains(&meta.name),
                meta.audit == AuditMode::Always,
                "{}",
                meta.name
            );
        }
    }

    fn tenant() -> TenantId {
        TenantId::new("acme")
    }

    fn fields(entry: &AuditEntry) -> serde_json::Value {
        serde_json::to_value(&entry.detail).unwrap()
    }

    #[test]
    fn a_sign_in_names_the_user_session_method_address_and_counts() {
        let event = Event::Login {
            user: "human:oidc:alice".into(),
            session: "s-1".into(),
            method: "oidc".into(),
            ip: Some("192.0.2.7".parse().unwrap()),
            groups: 3,
            roles: vec!["member".into(), "operator".into()],
        };
        let entry = event.entry(&tenant(), "c-1".into(), 5);
        assert_eq!(entry.action.name, "auth.login");
        assert_eq!(entry.principal_chain.len(), 1);
        assert_eq!(entry.principal_chain[0].id, "human:oidc:alice");
        assert_eq!(entry.principal_chain[0].session.as_str(), "s-1");
        assert_eq!(entry.tenant, tenant());
        assert_eq!(entry.outcome, Outcome::Success);
        assert_eq!(entry.input_digest, Digest::ZERO);
        assert_eq!(
            fields(&entry),
            serde_json::json!({
                "method": "oidc", "ip": "192.0.2.7", "groups": "3", "roles": "member,operator"
            })
        );
    }

    #[test]
    fn a_failed_sign_in_is_by_system_auth_and_cannot_break_the_entry() {
        let event = Event::LoginFailed {
            error: "invalid".into(),
            reason: format!("state\nmismatch {}", "x".repeat(1000)),
            ip: None,
        };
        let entry = event.entry(&tenant(), "c-2".into(), 5);
        assert_eq!(entry.principal_chain[0].id, "system:auth");
        assert_eq!(entry.principal_chain[0].kind, PrincipalKind::System);
        assert_eq!(entry.principal_chain[0].session.as_str(), "-");
        assert!(matches!(entry.decision, AuditDecision::Deny { .. }));
        assert_eq!(
            entry.outcome,
            Outcome::Error {
                code: "invalid".into()
            }
        );
        let detail = fields(&entry);
        let reason = detail["reason"].as_str().unwrap();
        assert!(reason.len() <= AuditDetail::MAX_VALUE_BYTES);
        assert!(reason.starts_with("state mismatch xxx"), "{reason}");
        assert_eq!(detail["ip"], "-");
    }

    /// A codec endpoint request (DOC-25 §3.5.1, Open question 9): by `system:codec`, with the
    /// detail keys of the spec, the token only as its hash prefix, and the HTTP status.
    #[test]
    fn a_codec_request_is_by_system_codec_with_the_documented_detail() {
        let served = Event::Codec {
            operation: "decode".into(),
            profile: "01P".into(),
            namespace: "lab".into(),
            origin: Some("http://localhost:8233".into()),
            count: 3,
            // An 8-byte hash prefix, made here so no key-shaped literal is in the source.
            token: Some("ab".repeat(8)),
            status: 200,
        };
        let entry = served.entry(&tenant(), "c-9".into(), 5);
        assert_eq!(entry.action.name, "codec.decode");
        assert_eq!(entry.principal_chain[0].id, "system:codec");
        assert_eq!(entry.outcome, Outcome::Success);
        let detail = fields(&entry);
        for (key, value) in [
            ("profile", "01P"),
            ("namespace", "lab"),
            ("origin", "http://localhost:8233"),
            ("count", "3"),
            ("token", "abababababababab"),
            ("status", "200"),
        ] {
            assert_eq!(detail[key], value, "{key}");
        }
        let refused = Event::Codec {
            operation: "encode".into(),
            profile: "01P".into(),
            namespace: String::new(),
            origin: None,
            count: 0,
            token: None,
            status: 401,
        };
        let entry = refused.entry(&tenant(), "c-10".into(), 5);
        assert_eq!(entry.action.name, "codec.encode");
        assert_eq!(entry.outcome, Outcome::Error { code: "401".into() });
        let detail = fields(&entry);
        assert_eq!(
            (detail["token"].as_str(), detail["origin"].as_str()),
            (Some("-"), Some("-"))
        );
    }

    #[test]
    fn a_terminal_start_is_the_callers_write_with_where_it_runs() {
        let principal = Principal {
            kind: PrincipalKind::Human,
            id: "human:oidc:alice".into(),
            tenant: tenant(),
            on_behalf_of: None,
            roles: vec![],
            session: SessionId::new("s-1"),
        };
        let event = Event::TerminalStart {
            principal,
            procedure: "k8s.pods.exec".into(),
            target: Some(security_types::TargetRef::new(
                "profile",
                "01P/ctx:lab/ns:lab",
            )),
            input_digest: Digest([7; 32]),
            fields: crate::tools::k8s::pods::exec_fields("lab", "web-1", "web", None),
        };
        let entry = event.entry(&tenant(), "c-1".into(), 5);
        assert_eq!(entry.action.name, "terminal.start");
        assert_eq!(entry.principal_chain[0].id, "human:oidc:alice");
        assert_eq!(entry.principal_chain[0].session.as_str(), "s-1");
        assert_eq!(entry.risk, Risk::Write);
        assert_eq!(entry.input_digest, Digest([7; 32]));
        assert_eq!(entry.target.as_ref().unwrap().id, "01P/ctx:lab/ns:lab");
        assert_eq!(
            fields(&entry),
            serde_json::json!({"tool": "k8s", "procedure": "k8s.pods.exec", "namespace": "lab",
                               "pod": "web-1", "container": "web",
                               "command": "bash or sh (the default)"})
        );
        assert!(event.line().contains("pod=web-1"), "{}", event.line());
    }

    #[test]
    fn a_host_command_has_a_start_and_an_end_with_how_it_ended() {
        let principal = Principal {
            kind: PrincipalKind::Human,
            id: "human:oidc:alice".into(),
            tenant: tenant(),
            on_behalf_of: None,
            roles: vec![],
            session: SessionId::new("s-1"),
        };
        let notes = vec![
            ("connection", "01D".to_owned()),
            ("login", "lab@docker-host:22".to_owned()),
            ("project", "drop".to_owned()),
            (
                "command",
                "docker compose --project-name 'drop' up --detach".to_owned(),
            ),
        ];
        let event = |phase| Event::HostCommand {
            phase,
            principal: principal.clone(),
            procedure: "docker.compose.up".into(),
            target: Some(security_types::TargetRef::new("profile", "01D")),
            input_digest: Digest([9; 32]),
            fields: notes.clone(),
        };
        let start = event(CommandPhase::Start).entry(&tenant(), "c-1".into(), 5);
        assert_eq!(start.action.name, "command.start");
        assert_eq!(start.risk, Risk::Write);
        assert_eq!(start.input_digest, Digest([9; 32]));
        assert!(matches!(start.outcome, Outcome::Success));
        assert_eq!(
            fields(&start),
            serde_json::json!({"tool": "docker", "procedure": "docker.compose.up",
                               "connection": "01D", "login": "lab@docker-host:22",
                               "project": "drop",
                               "command": "docker compose --project-name 'drop' up --detach"})
        );
        let ok = event(CommandPhase::End(None)).entry(&tenant(), "c-1".into(), 6);
        assert_eq!(ok.action.name, "command.end");
        assert!(matches!(ok.outcome, Outcome::Success));
        let failed = event(CommandPhase::End(Some("Failed")));
        assert!(matches!(
            failed.entry(&tenant(), "c-1".into(), 7).outcome,
            Outcome::Error { ref code } if code == "Failed"
        ));
        assert!(
            failed
                .line()
                .contains("command.end docker.compose.up by human:oidc:alice: connection=01D"),
            "{}",
            failed.line()
        );
    }

    #[test]
    fn sign_out_session_end_and_server_events_have_the_documented_detail() {
        let out = Event::Logout {
            user: "human:oidc:alice".into(),
            session: "s-1".into(),
            ip: Some("::1".parse().unwrap()),
        }
        .entry(&tenant(), "c".into(), 1);
        assert_eq!(out.action.name, "auth.logout");
        assert_eq!(fields(&out), serde_json::json!({"ip": "::1"}));

        let ended = Event::SessionEnd {
            user: "human:oidc:alice".into(),
            session: "s-1".into(),
            reason: "revoked".into(),
            by: Some("human:oidc:root".into()),
        }
        .entry(&tenant(), "c".into(), 1);
        assert_eq!(ended.action.name, "auth.session.end");
        assert_eq!(
            fields(&ended),
            serde_json::json!({"by": "human:oidc:root", "reason": "revoked"})
        );
        let idle = Event::SessionEnd {
            user: "u".into(),
            session: "s".into(),
            reason: "idle".into(),
            by: None,
        }
        .entry(&tenant(), "c".into(), 1);
        assert_eq!(fields(&idle), serde_json::json!({"reason": "idle"}));

        let start = Event::ServerStart {
            version: "0.1.0".into(),
            mode: "oidc".into(),
            exposed: true,
        }
        .entry(&tenant(), "c".into(), 1);
        assert_eq!(start.principal_chain[0].id, "system:server");
        assert_eq!(
            fields(&start),
            serde_json::json!({"exposed": "true", "mode": "oidc", "version": "0.1.0"})
        );
        let stop = Event::ServerStop.entry(&tenant(), "c".into(), 1);
        assert_eq!(stop.action.name, "server.stop");
        assert_eq!(stop.detail, None);
    }

    #[tokio::test]
    async fn the_event_log_writes_in_order_and_reports_a_failed_write() {
        let log = Arc::new(MemoryAuditLog::new());
        let lines = Arc::new(Lines(Default::default()));
        let (events, _task) = EventLog::spawn(
            Arc::clone(&log) as Arc<dyn AuditSink>,
            "acme",
            true,
            Arc::clone(&lines) as Arc<dyn LineWriter>,
        );
        events.record(&Event::ServerStop);
        events.record(&Event::Logout {
            user: "u".into(),
            session: "s".into(),
            ip: None,
        });
        events.flush().await;
        let names: Vec<String> = log
            .entries()
            .iter()
            .map(|e| e.action.name.clone())
            .collect();
        assert_eq!(names, ["server.stop", "auth.logout"]);
        assert_eq!(log.entries()[0].tenant, TenantId::new("acme"));
        assert_eq!(lines.0.lock().unwrap().len(), 2, "audit.stderr prints them");

        let broken = Arc::new(Lines(Default::default()));
        let (events, _task) = EventLog::spawn(
            Arc::new(audit_jsonl::UnavailableAuditSink("disk full".into())),
            "acme",
            false,
            Arc::clone(&broken) as Arc<dyn LineWriter>,
        );
        events.record(&Event::ServerStop);
        events.flush().await;
        let reported = broken.0.lock().unwrap();
        assert_eq!(reported.len(), 1);
        assert!(reported[0].contains("server.stop not written: disk full"));
    }

    #[tokio::test]
    async fn the_durable_log_resumes_and_a_tampered_one_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let settings = AuditSettings::default();
        let open = |settings: &AuditSettings| {
            open_log(dir.path(), settings, "t", None, Default::default())
        };
        let (sink, moved) = open(&settings).unwrap();
        assert!(moved.is_none());
        let first = audit_dir(dir.path()).join("audit-000000000001.jsonl");
        assert!(first.exists());
        sink.append(Event::ServerStop.entry(&tenant(), "c-1".into(), 1))
            .await
            .unwrap();
        drop(sink);
        let (sink, _) = open(&settings).unwrap();
        sink.append(Event::ServerStop.entry(&tenant(), "c-2".into(), 2))
            .await
            .unwrap();
        assert_eq!(sink.len(), 2);
        drop(sink);
        let text = std::fs::read_to_string(&first).unwrap();
        std::fs::write(&first, text.replacen("server.stop", "server.start", 1)).unwrap();
        let Err(err) = open(&settings) else {
            panic!("a tampered log must not open");
        };
        assert!(
            err.to_string().contains("audit-000000000001.jsonl"),
            "{err}"
        );
        // --audit-new-chain moves it aside and starts again, naming it.
        let fresh = AuditSettings {
            new_chain: true,
            ..settings
        };
        let (sink, moved) = open(&fresh).unwrap();
        let moved = moved.expect("the directory it moved to");
        assert!(moved.starts_with("broken-"));
        assert!(audit_dir(dir.path()).join(&moved).is_dir());
        assert_eq!(sink.len(), 1, "the new chain's first entry");
    }
}
