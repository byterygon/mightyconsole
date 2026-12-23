//! The destroy confirmation (DOC-25 §3.3.6): every Destructive call by a person needs a
//! confirmation the server issues and checks, on Ambidex's approval path.
//!
//! 1. The call arrives without a confirmed challenge: the [`RoleAuthorizer`](super::RoleAuthorizer)
//!    answers `NeedsApproval` (expiring in [`PENDING_FOR_MS`]); the router asks [`Confirmations`]
//!    (its [`Approvals`]) to record it, with the call's redacted input, and the client gets
//!    `ApprovalRequired { approvalId }`.
//! 2. `app.confirmations.get` shows the challenge to the same login session only: the action,
//!    where, and the **phrase** to type: the resource's name ([`subject`]).
//! 3. `app.confirmations.confirm { approvalId, typed }`: the same login session and principal, not
//!    expired, not used, and `typed` equal to the phrase (case-sensitive, not trimmed). The
//!    challenge is then confirmed for [`CONFIRMED_FOR_MS`]. Wrong answers: [`WRONG_PER_MINUTE`] per
//!    minute per session, then `ResourceExhausted` for a minute.
//! 4. The same call again, with the same input: the Authorizer finds the confirmed challenge for
//!    (login session, principal, action, target, input digest), marks it used and allows the
//!    call. Any other input gets a new challenge; a challenge is used once.
//!
//! At most [`MAX_PENDING`] challenges per session, in memory only: a restart drops them (the
//! oldest goes first when a session asks for more). Re-authentication before a destroy
//! (`auth.reauth_for_destroy`, default off, Open question 12) is not built yet; `reauth` is
//! always false.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ambidex::Approvals;
use ambidex::engine::BoxFuture;
use ambidex_axum::login_session_of;
use security_types::{ApprovalSpec, Clock, Digest, Principal, ProfileTarget, TargetRef};
use serde_json::Value;

use super::targets;

/// How long a challenge waits for its answer.
pub const PENDING_FOR_MS: u64 = 120_000;
/// How long a confirmed challenge waits for the call it allows.
pub const CONFIRMED_FOR_MS: u64 = 60_000;
/// Pending challenges kept per login session.
pub const MAX_PENDING: usize = 16;
/// Wrong answers per minute per login session before a minute's pause.
pub const WRONG_PER_MINUTE: u32 = 5;
/// How long the audit log can still name the challenge a call used: the longest call (a stream
/// of 12 hours, such as `rabbitmq.messages.moveAll`) and a margin. It allows nothing: a used
/// challenge stays used. At most [`MAX_USED`] are kept.
pub const USED_FOR_MS: u64 = 13 * 60 * 60 * 1000;
pub const MAX_USED: usize = 1024;

/// Names of at most this many characters are typed whole; longer ones by their first
/// [`SHORT_PHRASE`] characters (a container id, a UUID).
pub const LONG_NAME: usize = 32;
pub const SHORT_PHRASE: usize = 12;

/// Procedures whose name is typed whole however long it is: a Destructive statement is confirmed
/// by the connection's whole name (DOC-33 Open questions 1 and 21).
pub const WHOLE_NAME: [&str; 2] = ["db.explain.destroy", "db.query.destroy"];

/// What each Destructive procedure asks a person to type: the kind of resource and the input
/// field that names it. A list (Docker removes several at once) is confirmed by its one name, or
/// by its count (`3 containers`). The completeness test fails for a Destructive procedure
/// missing here.
pub const SUBJECTS: [(&str, &str, &str); 47] = [
    ("admin.groups.delete", "group", "name"),
    ("admin.roles.delete", "role", "roleId"),
    ("admin.users.delete", "user", "username"),
    ("admin.workspaces.delete", "workspace", "name"),
    ("db.explain.destroy", "connection", "connectionName"),
    ("db.perf.cancelBackend", "session", "pid"),
    ("db.perf.terminateBackend", "session", "pid"),
    ("db.query.destroy", "connection", "connectionName"),
    ("docker.compose.cleanup", "project", "project"),
    ("docker.compose.down", "project", "project"),
    ("docker.containers.remove", "container", "ids"),
    ("docker.images.remove", "image", "ids"),
    ("docker.networks.remove", "network", "ids"),
    ("docker.volumes.remove", "volume", "names"),
    ("k8s.resources.delete", "object", "names"),
    ("kafka.groups.resetOffsets", "consumer group", "groupId"),
    ("kafka.topics.delete", "topic", "topic"),
    ("langgraph.runs.rollback", "run", "runId"),
    ("langgraph.store.delete", "item", "key"),
    ("langgraph.threads.delete", "thread", "threadId"),
    ("nats.deadLetters.deleteOriginals", "stream", "stream"),
    ("nats.js.consumers.delete", "consumer", "consumer"),
    ("nats.js.consumers.reset", "consumer", "consumer"),
    ("nats.js.streams.delete", "stream", "stream"),
    ("nats.js.streams.deleteMessage", "message", "sequence"),
    ("nats.js.streams.purge", "stream", "stream"),
    ("nats.js.streams.removePeer", "stream", "stream"),
    ("nats.kv.buckets.delete", "bucket", "bucket"),
    ("nats.kv.delete", "key", "key"),
    ("nats.kv.purge", "key", "key"),
    ("nats.obj.buckets.delete", "bucket", "bucket"),
    ("nats.obj.buckets.seal", "bucket", "bucket"),
    ("nats.obj.delete", "object", "name"),
    ("profiles.delete", "profile", "name"),
    ("proxies.delete", "proxy", "name"),
    ("rabbitmq.bindings.delete", "binding", "destination"),
    ("rabbitmq.exchanges.delete", "exchange", "name"),
    ("rabbitmq.messages.discard", "queue", "queue"),
    ("rabbitmq.messages.move", "queue", "queue"),
    ("rabbitmq.messages.moveAll", "queue", "queue"),
    ("rabbitmq.queues.delete", "queue", "name"),
    ("rabbitmq.queues.purge", "queue", "name"),
    ("sshHosts.delete", "SSH host", "name"),
    ("temporal.activities.terminate", "activity", "activityId"),
    ("temporal.schedules.delete", "schedule", "scheduleId"),
    ("temporal.workflows.reset", "workflow", "workflowId"),
    ("temporal.workflows.terminate", "workflow", "workflowId"),
];

/// What a person confirms: the kind and name of the resource, and the phrase to type.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Subject {
    pub kind: String,
    pub name: String,
    pub phrase: String,
}

/// The phrase for a name: whole, or the first [`SHORT_PHRASE`] characters of a long one.
pub fn phrase_of(name: &str) -> String {
    if name.chars().count() > LONG_NAME {
        name.chars().take(SHORT_PHRASE).collect()
    } else {
        name.to_owned()
    }
}

/// The subject of a call to `procedure` with `input`; `None` for a procedure not in
/// [`SUBJECTS`] or an input without its name.
pub fn subject(procedure: &str, input: &Value) -> Option<Subject> {
    let (_, kind, field) = SUBJECTS.iter().find(|(p, _, _)| *p == procedure)?;
    let name = match &input[*field] {
        Value::String(s) if !s.is_empty() => s.clone(),
        // A message is named by its sequence.
        Value::Number(n) => n.to_string(),
        Value::Array(items) => match items.as_slice() {
            [] => return None,
            [one] => one.as_str().filter(|s| !s.is_empty())?.to_owned(),
            many => {
                let count = format!("{} {kind}s", many.len());
                return Some(Subject {
                    kind: (*kind).to_owned(),
                    name: count.clone(),
                    phrase: count,
                });
            }
        },
        _ => return None,
    };
    Some(Subject {
        kind: (*kind).to_owned(),
        phrase: if WHOLE_NAME.contains(&procedure) {
            name.clone()
        } else {
            phrase_of(&name)
        },
        name,
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Pending,
    Confirmed { until_ms: u64 },
    Used,
}

#[derive(Debug, Clone)]
struct Challenge {
    login_session: String,
    principal: String,
    action: String,
    target: Option<TargetRef>,
    input_digest: Digest,
    subject: Subject,
    created_ms: u64,
    expires_ms: u64,
    state: State,
}

#[derive(Default)]
struct Wrong {
    window_start_ms: u64,
    count: u32,
    paused_until_ms: u64,
}

/// A call that used a challenge: login session, principal, action and input digest.
type UsedKey = (String, String, String, Digest);

#[derive(Default)]
struct Inner {
    challenges: HashMap<String, Challenge>,
    wrong: HashMap<String, Wrong>,
    /// Challenges used by allowed calls whose admission is not written yet, oldest first, with
    /// when (DOC-25 §3.5: `approval` of a Destructive call).
    used: std::collections::VecDeque<(UsedKey, String, u64)>,
    /// The challenge of each admitted call, by correlation id, until its completion.
    calls: HashMap<String, (String, u64)>,
}

/// What `app.confirmations.get` shows of a challenge.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ChallengeView {
    pub action: String,
    pub tool: String,
    pub target: Option<TargetRef>,
    pub context: Option<String>,
    pub namespace: Option<String>,
    pub subject: Subject,
    pub expires_ms: u64,
}

/// Why a challenge was not shown or confirmed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfirmError {
    /// No such challenge for this login session (another session's looks the same).
    NotFound,
    Expired,
    /// Confirmed or used already.
    Answered,
    /// The typed text is not the phrase.
    Wrong,
    /// Too many wrong answers: wait until then (Unix ms).
    Paused {
        until_ms: u64,
    },
}

/// The challenges of every session, and the Approvals store of the router.
pub struct Confirmations {
    clock: Arc<dyn Clock>,
    inner: Mutex<Inner>,
}

fn new_id() -> String {
    format!("apr_{}", crate::core::random_id())
}

impl Confirmations {
    pub fn new(clock: Arc<dyn Clock>) -> Confirmations {
        Confirmations {
            clock,
            inner: Mutex::default(),
        }
    }

    pub fn now_ms(&self) -> u64 {
        self.clock.now_unix_ms()
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Records a challenge; `None` when the call names nothing to confirm.
    fn record(&self, principal: &Principal, spec: &ApprovalSpec, input: &Value) -> Option<String> {
        let subject = subject(&spec.action.name, input)?;
        let now = self.now_ms();
        let login_session = login_session_of(principal.session.as_str()).to_owned();
        let mut inner = self.lock();
        inner.challenges.retain(|_, c| match c.state {
            State::Pending => c.expires_ms > now,
            State::Confirmed { until_ms } => until_ms > now,
            State::Used => false,
        });
        let mut mine: Vec<(u64, String)> = inner
            .challenges
            .iter()
            .filter(|(_, c)| c.login_session == login_session && c.state == State::Pending)
            .map(|(id, c)| (c.created_ms, id.clone()))
            .collect();
        mine.sort();
        while mine.len() >= MAX_PENDING {
            let (_, oldest) = mine.remove(0);
            inner.challenges.remove(&oldest);
        }
        let id = new_id();
        let expires_ms = if spec.expires_at_unix_ms > now {
            spec.expires_at_unix_ms
        } else {
            now + PENDING_FOR_MS
        };
        inner.challenges.insert(
            id.clone(),
            Challenge {
                login_session,
                principal: principal.id.clone(),
                action: spec.action.name.clone(),
                target: spec.target.clone(),
                input_digest: spec.input_digest,
                subject,
                created_ms: now,
                expires_ms,
                state: State::Pending,
            },
        );
        Some(id)
    }

    /// The challenge `id` as its own login session sees it.
    pub fn get(&self, login_session: &str, id: &str) -> Result<ChallengeView, ConfirmError> {
        let now = self.now_ms();
        let inner = self.lock();
        let c = inner
            .challenges
            .get(id)
            .filter(|c| c.login_session == login_session)
            .ok_or(ConfirmError::NotFound)?;
        if c.state != State::Pending {
            return Err(ConfirmError::Answered);
        }
        if c.expires_ms <= now {
            return Err(ConfirmError::Expired);
        }
        let (tool, context, namespace) = match &c.target {
            Some(t) if targets::browser_tool(t).is_some() => {
                let tool = targets::browser_tool(t).unwrap_or_default().to_owned();
                let ns = t.id.split_once("/ns:").map(|(_, n)| n.to_owned());
                (tool, None, ns)
            }
            Some(t) => match ProfileTarget::of(t) {
                Some(p) => (
                    c.action.split('.').next().unwrap_or_default().to_owned(),
                    p.context.map(str::to_owned),
                    p.namespace.map(str::to_owned),
                ),
                None => (String::new(), None, None),
            },
            None => (
                c.action.split('.').next().unwrap_or_default().to_owned(),
                None,
                None,
            ),
        };
        Ok(ChallengeView {
            action: c.action.clone(),
            tool,
            target: c.target.clone(),
            context,
            namespace,
            subject: c.subject.clone(),
            expires_ms: c.expires_ms,
        })
    }

    /// Answers the challenge `id` for `principal` on its login session.
    pub fn confirm(
        &self,
        principal: &Principal,
        id: &str,
        typed: &str,
    ) -> Result<(), ConfirmError> {
        let now = self.now_ms();
        let login_session = login_session_of(principal.session.as_str());
        let mut guard = self.lock();
        let inner = &mut *guard;
        let wrong = inner.wrong.entry(login_session.to_owned()).or_default();
        if wrong.paused_until_ms > now {
            return Err(ConfirmError::Paused {
                until_ms: wrong.paused_until_ms,
            });
        }
        let c = inner
            .challenges
            .get_mut(id)
            .filter(|c| c.login_session == login_session && c.principal == principal.id)
            .ok_or(ConfirmError::NotFound)?;
        if c.state != State::Pending {
            return Err(ConfirmError::Answered);
        }
        if c.expires_ms <= now {
            return Err(ConfirmError::Expired);
        }
        if typed != c.subject.phrase {
            if now.saturating_sub(wrong.window_start_ms) >= 60_000 {
                wrong.window_start_ms = now;
                wrong.count = 0;
            }
            wrong.count += 1;
            if wrong.count >= WRONG_PER_MINUTE {
                wrong.paused_until_ms = now + 60_000;
                wrong.count = 0;
            }
            return Err(ConfirmError::Wrong);
        }
        c.state = State::Confirmed {
            until_ms: now + CONFIRMED_FOR_MS,
        };
        Ok(())
    }

    /// Uses the confirmed challenge that matches this call, if there is one: the Authorizer's
    /// step 7.
    pub fn consume(
        &self,
        principal: &Principal,
        action: &str,
        target: Option<&TargetRef>,
        input_digest: Digest,
    ) -> bool {
        let now = self.now_ms();
        let login_session = login_session_of(principal.session.as_str());
        let mut guard = self.lock();
        let inner = &mut *guard;
        let found = inner.challenges.iter_mut().find(|(_, c)| {
            matches!(c.state, State::Confirmed { until_ms } if until_ms > now)
                && c.login_session == login_session
                && c.principal == principal.id
                && c.action == action
                && c.target.as_ref() == target
                && c.input_digest == input_digest
        });
        let Some((id, c)) = found else {
            return false;
        };
        c.state = State::Used;
        let id = id.clone();
        let key = (
            login_session.to_owned(),
            principal.id.clone(),
            action.to_owned(),
            input_digest,
        );
        inner
            .used
            .retain(|(_, _, at)| now.saturating_sub(*at) < USED_FOR_MS);
        while inner.used.len() >= MAX_USED {
            inner.used.pop_front();
        }
        inner.used.push_back((key, id, now));
        true
    }

    /// The challenge an allowed call used, for its audit entries: its admission takes the oldest
    /// unclaimed one of (login session, principal, action, input digest) and ties it to the
    /// call's correlation id; its completion finds it by that id. Two calls with the same input
    /// therefore each name their own challenge. Two identical calls allowed at the same moment
    /// may swap ids if their admissions are written in the other order: the Authorizer's request
    /// carries no correlation id to tie the challenge to the call. Both ids then still name a
    /// confirmation of the same action, target and input by the same person.
    pub fn approval_of(
        &self,
        key: (&str, &str, &str, Digest),
        correlation_id: &str,
        admission: bool,
    ) -> Option<String> {
        let now = self.now_ms();
        let mut guard = self.lock();
        let inner = &mut *guard;
        if !admission {
            return inner.calls.remove(correlation_id).map(|(id, _)| id);
        }
        let (session, principal, action, digest) = key;
        let at = inner.used.iter().position(|(k, _, _)| {
            k.0 == session && k.1 == principal && k.2 == action && k.3 == digest
        })?;
        let (_, id, _) = inner.used.remove(at)?;
        inner
            .calls
            .retain(|_, (_, at)| now.saturating_sub(*at) < USED_FOR_MS);
        if inner.calls.len() >= MAX_USED {
            let oldest = inner
                .calls
                .iter()
                .min_by_key(|(_, (_, at))| *at)
                .map(|(k, _)| k.clone());
            if let Some(k) = oldest {
                inner.calls.remove(&k);
            }
        }
        inner
            .calls
            .insert(correlation_id.to_owned(), (id.clone(), now));
        Some(id)
    }

    /// Records a challenge as the router would (tests of the Authorizer).
    #[cfg(test)]
    pub fn record_for_test(
        &self,
        principal: &Principal,
        spec: &ApprovalSpec,
        input: &Value,
    ) -> String {
        self.record(principal, spec, input).expect("a subject")
    }

    /// Challenges held (tests).
    pub fn len(&self) -> usize {
        self.lock().challenges.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl Approvals for Confirmations {
    fn request<'a>(
        &'a self,
        _principal: &'a Principal,
        _spec: &'a ApprovalSpec,
    ) -> BoxFuture<'a, Option<String>> {
        // Without the input there is no name to confirm.
        Box::pin(std::future::ready(None))
    }

    fn request_for<'a>(
        &'a self,
        principal: &'a Principal,
        spec: &'a ApprovalSpec,
        input: Option<&'a Value>,
    ) -> BoxFuture<'a, Option<String>> {
        let id = input.and_then(|input| self.record(principal, spec, input));
        Box::pin(std::future::ready(id))
    }
}

/// [`Approvals`] for an `Arc<Confirmations>` shared with the Authorizer and the procedures.
pub struct SharedConfirmations(pub Arc<Confirmations>);

impl Approvals for SharedConfirmations {
    fn request<'a>(
        &'a self,
        principal: &'a Principal,
        spec: &'a ApprovalSpec,
    ) -> BoxFuture<'a, Option<String>> {
        self.0.request(principal, spec)
    }

    fn request_for<'a>(
        &'a self,
        principal: &'a Principal,
        spec: &'a ApprovalSpec,
        input: Option<&'a Value>,
    ) -> BoxFuture<'a, Option<String>> {
        self.0.request_for(principal, spec, input)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use security_types::{Action, PrincipalKind, Risk, SessionId, TenantId};
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};

    struct TestClock(AtomicU64);

    impl Clock for TestClock {
        fn now_unix_ms(&self) -> u64 {
            self.0.load(Ordering::SeqCst)
        }

        fn sleep_until(&self, _deadline_unix_ms: u64) -> security_types::BoxFuture<'_, ()> {
            Box::pin(std::future::ready(()))
        }
    }

    fn principal(id: &str, session: &str) -> Principal {
        Principal {
            kind: PrincipalKind::Human,
            id: id.into(),
            tenant: TenantId::new("t"),
            on_behalf_of: None,
            roles: vec![],
            session: SessionId::new(format!("{session}.conn1")),
        }
    }

    fn spec(target: &str, digest: u8) -> ApprovalSpec {
        ApprovalSpec {
            action: Action::new("nats.kv.delete", "nats.destroy"),
            target: Some(targets::browser(target)),
            risk: Risk::Destructive,
            input_digest: Digest([digest; 32]),
            expires_at_unix_ms: 0,
        }
    }

    fn fixture() -> (Arc<TestClock>, Confirmations) {
        let clock = Arc::new(TestClock(AtomicU64::new(1_000_000)));
        let c = Confirmations::new(Arc::clone(&clock) as Arc<dyn Clock>);
        (clock, c)
    }

    fn ask(c: &Confirmations, p: &Principal, digest: u8) -> String {
        c.record(
            p,
            &spec("nats", digest),
            &json!({ "bucket": "b", "key": "orders.1" }),
        )
        .unwrap()
    }

    #[test]
    fn the_right_phrase_allows_the_same_call_once() {
        let (_, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        let id = ask(&c, &alice, 1);
        let view = c.get("ls_a", &id).unwrap();
        assert_eq!(view.subject.phrase, "orders.1");
        assert_eq!(
            (view.tool.as_str(), view.subject.kind.as_str()),
            ("nats", "key")
        );
        let target = targets::browser("nats");
        assert!(
            !c.consume(&alice, "nats.kv.delete", Some(&target), Digest([1; 32])),
            "not yet"
        );
        assert_eq!(c.confirm(&alice, &id, "Orders.1"), Err(ConfirmError::Wrong));
        assert_eq!(
            c.confirm(&alice, &id, " orders.1"),
            Err(ConfirmError::Wrong)
        );
        c.confirm(&alice, &id, "orders.1").unwrap();
        assert_eq!(
            c.confirm(&alice, &id, "orders.1"),
            Err(ConfirmError::Answered)
        );
        // Another input, target or action is another call.
        assert!(!c.consume(&alice, "nats.kv.delete", Some(&target), Digest([2; 32])));
        assert!(!c.consume(&alice, "nats.kv.purge", Some(&target), Digest([1; 32])));
        assert!(!c.consume(
            &alice,
            "nats.kv.delete",
            Some(&targets::browser("docker")),
            Digest([1; 32])
        ));
        assert!(c.consume(&alice, "nats.kv.delete", Some(&target), Digest([1; 32])));
        assert!(
            !c.consume(&alice, "nats.kv.delete", Some(&target), Digest([1; 32])),
            "used"
        );
    }

    #[test]
    fn two_calls_with_the_same_input_each_name_their_own_challenge() {
        let (_, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        let target = targets::browser("nats");
        let key = ("ls_a", "human:account:A", "nats.kv.delete", Digest([1; 32]));
        let first = ask(&c, &alice, 1);
        c.confirm(&alice, &first, "orders.1").unwrap();
        assert!(c.consume(&alice, "nats.kv.delete", Some(&target), Digest([1; 32])));
        assert_eq!(
            c.approval_of(key, "corr-a", true).as_deref(),
            Some(first.as_str())
        );
        let second = ask(&c, &alice, 1);
        c.confirm(&alice, &second, "orders.1").unwrap();
        assert!(c.consume(&alice, "nats.kv.delete", Some(&target), Digest([1; 32])));
        assert_eq!(
            c.approval_of(key, "corr-b", true).as_deref(),
            Some(second.as_str())
        );
        // The first call's completion, after the second began, still names the first challenge.
        assert_eq!(
            c.approval_of(key, "corr-a", false).as_deref(),
            Some(first.as_str())
        );
        assert_eq!(
            c.approval_of(key, "corr-b", false).as_deref(),
            Some(second.as_str())
        );
        assert_eq!(c.approval_of(key, "corr-c", true), None);
    }

    /// A stream may run for 12 hours, and other calls are confirmed meanwhile.
    #[test]
    fn the_longest_call_still_names_its_challenge_when_it_ends() {
        let (clock, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        let target = targets::browser("nats");
        let key = |n| ("ls_a", "human:account:A", "nats.kv.delete", Digest([n; 32]));
        let mut ids = Vec::new();
        for (n, call) in [(1, "corr-long"), (2, "corr-short")] {
            let id = ask(&c, &alice, n);
            c.confirm(&alice, &id, "orders.1").unwrap();
            let digest = Digest([n; 32]);
            assert!(c.consume(&alice, "nats.kv.delete", Some(&target), digest));
            c.approval_of(key(n), call, true).unwrap();
            ids.push(id);
            clock.0.fetch_add(12 * 60 * 60 * 1000, Ordering::SeqCst);
        }
        let named = c.approval_of(key(1), "corr-long", false);
        assert_eq!(named.as_ref(), Some(&ids[0]));
        // It is for the audit log only: the challenge is used.
        assert!(!c.consume(&alice, "nats.kv.delete", Some(&target), Digest([1; 32])));
    }

    #[test]
    fn another_session_or_principal_cannot_see_or_answer_it() {
        let (_, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        let id = ask(&c, &alice, 1);
        assert_eq!(c.get("ls_b", &id), Err(ConfirmError::NotFound));
        let alice_elsewhere = principal("human:account:A", "ls_b");
        assert_eq!(
            c.confirm(&alice_elsewhere, &id, "orders.1"),
            Err(ConfirmError::NotFound)
        );
        let mallory = principal("human:account:M", "ls_a");
        assert_eq!(
            c.confirm(&mallory, &id, "orders.1"),
            Err(ConfirmError::NotFound)
        );
        // Confirmed by Alice, the call of another session does not use it.
        c.confirm(&alice, &id, "orders.1").unwrap();
        let target = targets::browser("nats");
        assert!(!c.consume(
            &alice_elsewhere,
            "nats.kv.delete",
            Some(&target),
            Digest([1; 32])
        ));
    }

    #[test]
    fn challenges_expire_pending_and_confirmed() {
        let (clock, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        let id = ask(&c, &alice, 1);
        clock.0.fetch_add(PENDING_FOR_MS, Ordering::SeqCst);
        assert_eq!(c.get("ls_a", &id), Err(ConfirmError::Expired));
        assert_eq!(
            c.confirm(&alice, &id, "orders.1"),
            Err(ConfirmError::Expired)
        );
        let id = ask(&c, &alice, 1);
        c.confirm(&alice, &id, "orders.1").unwrap();
        clock.0.fetch_add(CONFIRMED_FOR_MS, Ordering::SeqCst);
        let target = targets::browser("nats");
        assert!(!c.consume(&alice, "nats.kv.delete", Some(&target), Digest([1; 32])));
    }

    #[test]
    fn wrong_answers_pause_the_session() {
        let (clock, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        let id = ask(&c, &alice, 1);
        for _ in 0..WRONG_PER_MINUTE {
            assert_eq!(c.confirm(&alice, &id, "nope"), Err(ConfirmError::Wrong));
        }
        assert!(matches!(
            c.confirm(&alice, &id, "orders.1"),
            Err(ConfirmError::Paused { .. })
        ));
        clock.0.fetch_add(60_000, Ordering::SeqCst);
        let id = ask(&c, &alice, 1);
        c.confirm(&alice, &id, "orders.1").unwrap();
    }

    #[test]
    fn a_session_keeps_its_newest_challenges() {
        let (clock, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        let first = ask(&c, &alice, 0);
        for i in 1..=MAX_PENDING as u8 {
            clock.0.fetch_add(1, Ordering::SeqCst);
            ask(&c, &alice, i);
        }
        assert_eq!(c.len(), MAX_PENDING);
        assert_eq!(c.get("ls_a", &first), Err(ConfirmError::NotFound));
    }

    #[test]
    fn subjects_name_what_is_destroyed() {
        let s = subject(
            "docker.volumes.remove",
            &json!({ "names": ["lab-scratch"] }),
        )
        .unwrap();
        assert_eq!(
            (s.kind.as_str(), s.phrase.as_str()),
            ("volume", "lab-scratch")
        );
        let s = subject(
            "docker.containers.remove",
            &json!({ "ids": ["a", "b", "c"] }),
        )
        .unwrap();
        assert_eq!(s.phrase, "3 containers");
        let long = "4f1c2a9e8d7b6c5a4f1c2a9e8d7b6c5a4f1c2a9e8d7b6c5a4f1c2a9e8d7b6c5a";
        let s = subject("docker.containers.remove", &json!({ "ids": [long] })).unwrap();
        assert_eq!((s.name.as_str(), s.phrase.as_str()), (long, "4f1c2a9e8d7b"));
        // A Destructive statement: the connection's whole name, however long.
        let name = "payments primary (read-write, eu-central-1, 2026)";
        let s = subject("db.query.destroy", &json!({ "connectionName": name })).unwrap();
        assert_eq!((s.kind.as_str(), s.phrase.as_str()), ("connection", name));
        assert!(subject("docker.containers.remove", &json!({ "ids": [] })).is_none());
        assert!(subject("nats.kv.delete", &json!({ "key": "" })).is_none());
        assert!(subject("nats.kv.get", &json!({ "key": "k" })).is_none());
        // Without the input (a handler's re-check) nothing is recorded.
        let (_, c) = fixture();
        let alice = principal("human:account:A", "ls_a");
        assert!(c.record(&alice, &spec("nats", 1), &json!({})).is_none());
    }
}
