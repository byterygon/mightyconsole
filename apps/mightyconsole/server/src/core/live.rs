//! Open connections (DOC-41 §3): a tool's connection to its target that goes on giving messages,
//! and may take some, for as long as the page keeps its stream open. This part knows no protocol:
//! one hands over an [`Offer`] (what comes in, and where messages go out).
//!
//! - [`park`] keeps a connection that is open already, under the session that opened it;
//!   [`run`] is the page's stream that takes it. One nobody takes closes after [`Limits::claim`].
//!   Both count in the limits.
//! - A connection is found by its session, `connId` and id together: any other is `NotFound`.
//! - A slow page is waited for: nothing is read from the target until it can take more.
//! - The permission, the profile and its line are checked when the page takes it, every [`Limits::check_every`] and before
//!   each message sent; a change closes the connection and says why.
//! - The page's call is audited when it starts and when it ends, with counts only. Each message
//!   sent has an entry of its own, written before it leaves.

use std::any::Any;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::Duration;

use ambidex::{BinarySink, Code, Ctx, RpcError};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use futures_util::stream::BoxStream;
use futures_util::{FutureExt as _, StreamExt as _};
use schemars::JsonSchema;
use security_types::{Outcome, Principal, Risk, TargetRef};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use super::{BusyGuard, Hub, ToolError, ToolErrorKind, ToolResult, mask, mask_bytes, random_id};
use crate::audit::{Event, Note};

/// One message to the target at most.
pub const MAX_SENT: usize = 1024 * 1024;
/// One message from the target at most; the protocol ends the connection at a larger one.
pub const MAX_RECEIVED: usize = 4 * 1024 * 1024;
/// What waits at most in a WebSocket's buffer for a target that does not read: a message of ours,
/// and the answers to its pings, which would otherwise grow without end.
pub const MAX_UNSENT: usize = 4 * 1024 * 1024;
/// Messages that are here already go to the page together, up to about this much.
const TOGETHER: usize = 64 * 1024;
/// One chunk to the page at most.
const CHUNK_BYTES: usize = 1024 * 1024;

/// The limits of DOC-41 §3.2 that a configuration or a test changes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub per_person: usize,
    pub server: usize,
    /// How long an answer that is open waits for the page to take it.
    pub claim: Duration,
    /// Without a message in either direction.
    pub idle: Duration,
    pub length: Duration,
    pub check_every: Duration,
}

impl Default for Limits {
    fn default() -> Limits {
        Limits {
            per_person: 5,
            server: 50,
            claim: Duration::from_secs(30),
            idle: Duration::from_secs(30 * 60),
            // Just under the call's own 12 hours, so that the page is told why it ended.
            length: Duration::from_secs(12 * 3600 - 5),
            check_every: Duration::from_secs(60),
        }
    }
}

/// Why a connection closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum LiveEnd {
    /// The API ended it.
    Ended,
    /// The person closed it.
    Closed,
    /// The page went away: its tab, its connection to the server, or the sign-in.
    Page,
    /// The connection to the API broke.
    Lost,
    /// A message was over 4 MiB.
    TooLarge,
    /// What came could not be read (a broken compression).
    Unreadable,
    /// No message for 30 minutes.
    Idle,
    /// Open for 12 hours.
    Length,
    /// The person may not use the API any more.
    Access,
    /// The API, its addresses, secrets or line changed.
    Changed,
    /// The API was disconnected or deleted.
    Disconnected,
    /// Reconnecting stopped.
    Reconnect,
    /// The server stops.
    Stopping,
    /// The page never opened the answer.
    Unclaimed,
    /// Too many were open already.
    Limit,
}

/// How a connection went: what the page's stream ends with, and what history keeps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LiveClosed {
    pub ended: LiveEnd,
    /// More about it, in words.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub why: Option<String>,
    pub duration_ms: u64,
    pub messages_in: u64,
    pub bytes_in: u64,
    pub messages_out: u64,
    pub bytes_out: u64,
    pub reconnects: u32,
}

/// A message sent: its number on the connection, from 1.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LiveSent {
    pub number: u64,
}

/// A message received.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Message {
    /// Its type, where the protocol has one.
    pub kind: Option<String>,
    pub id: Option<String>,
    pub text: String,
    /// Bytes in place of `text`: the page gets them as Base64.
    pub binary: Option<Vec<u8>>,
}

/// What a protocol gives while it is open.
#[derive(Debug)]
pub enum Step {
    /// Open, for the first time or again: what the target answered, for the page, and the secrets
    /// that are masked from here on.
    Opened {
        answer: Value,
        secrets: Vec<String>,
    },
    Message(Message),
    /// More of the answer than [`Step::Opened`] had: its headers when they come later, or how it
    /// ended. `note` goes with the entry of its end in the audit.
    Answered {
        answer: Value,
        note: Option<Note>,
    },
    Reconnecting {
        attempt: u32,
        wait: Duration,
        why: String,
    },
    End(End),
}

/// Why it ends, and more about it in words.
pub type End = (LiveEnd, Option<String>);

/// What goes to the target.
#[derive(Debug, PartialEq, Eq)]
pub enum Out {
    Message(String),
    /// Bytes that [`Offer::encode`] made of a message.
    Encoded(Vec<u8>),
    End,
}

/// A line of the page's stream: JSON, one object a line. A line may be longer than a chunk.
#[derive(Serialize)]
#[serde(
    tag = "event",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
enum Line {
    Opened {
        answer: Value,
    },
    Answered {
        answer: Value,
    },
    Message {
        number: u64,
        /// When the server had it, in Unix milliseconds.
        at: u64,
        #[serde(skip_serializing_if = "Option::is_none")]
        kind: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        id: Option<String>,
        text: String,
        /// `text` is Base64.
        #[serde(skip_serializing_if = "std::ops::Not::not")]
        binary: bool,
        bytes: u64,
    },
    Reconnecting {
        attempt: u32,
        wait_ms: u64,
        why: String,
    },
}

/// What a connection was opened with, asked again while it is open.
#[derive(Clone)]
pub struct Guard {
    pub tool: &'static str,
    pub perm: &'static str,
    pub target: TargetRef,
    pub profile_id: String,
    /// [`Hub::profile_stamp`] from before the profile was read.
    pub stamp: String,
}

impl Guard {
    pub async fn check(&self, hub: &Hub, ctx: &Ctx) -> Result<(), End> {
        let access = |why: &str| (LiveEnd::Access, Some(why.to_owned()));
        match hub.permits(ctx, self.tool, self.perm, &self.target).await {
            Ok(true) => {}
            Ok(false) => return Err(access("your access changed")),
            Err(e) => return Err(access(&e.message)),
        }
        let stamp = hub.profile_stamp(ctx, self.tool, self.profile_id.clone());
        match stamp.await {
            Ok(stamp) if stamp == self.stamp => Ok(()),
            Ok(_) => Err((LiveEnd::Changed, None)),
            Err(e) => Err(access(&e.message)),
        }
    }
}

/// Reads the connection for the call that took it.
type Incoming = Box<dyn FnOnce(Ctx) -> BoxStream<'static, Step> + Send>;
type OnClosed = Box<dyn FnOnce(LiveClosed) + Send>;
/// Makes a message of the page into what leaves: that, and the secrets that went into it, which
/// are masked from then on.
pub type Encode = dyn Fn(Written) -> Result<(Out, Vec<String>), ToolError> + Send + Sync;

/// A message as the page writes it.
pub struct Written {
    pub text: String,
    /// What its tool says about it, for the tool's own [`Encode`].
    pub with: Option<Box<dyn Any + Send>>,
}

/// An open connection as its protocol hands it over.
pub struct Offer {
    pub protocol: &'static str,
    /// Whether opening it was a write: the page takes it with the procedure for that.
    pub write: bool,
    pub guard: Guard,
    pub incoming: Incoming,
    /// Where messages go; none when the protocol takes none.
    pub outgoing: Option<mpsc::Sender<Out>>,
    /// The target can be told that no more messages come, and still send its own.
    pub ends_sending: bool,
    /// Runs for each message off the async threads, before it is recorded; none when they leave as
    /// they are.
    pub encode: Option<Arc<Encode>>,
    /// Identifiers for its audit entries.
    pub notes: Vec<Note>,
    /// Runs once when it closed, off the async threads.
    pub closed: OnClosed,
}

struct Tally {
    messages_in: u64,
    bytes_in: u64,
    messages_out: u64,
    bytes_out: u64,
    reconnects: u32,
    /// The last message sent, or the opening.
    sent_at: Instant,
}

struct Shared {
    principal: Principal,
    session: String,
    conn_id: String,
    protocol: &'static str,
    write: bool,
    guard: Guard,
    notes: Vec<Note>,
    opened: Instant,
    /// Ends it: with `why`, else because its handle was released.
    token: CancellationToken,
    why: OnceLock<End>,
    takes_messages: bool,
    ends_sending: bool,
    /// Held while a message is recorded and handed over, so that they leave in order.
    out: tokio::sync::Mutex<Option<mpsc::Sender<Out>>>,
    tally: Mutex<Tally>,
    /// The page's call, the parent of what is recorded about the connection.
    call: OnceLock<String>,
    encode: Option<Arc<Encode>>,
    /// What is masked in everything that comes, the longest first.
    secrets: Mutex<Arc<Vec<String>>>,
    /// Notes that came with [`Step::Answered`].
    answered: Mutex<Vec<Note>>,
}

impl Shared {
    fn tally(&self) -> MutexGuard<'_, Tally> {
        self.tally.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn secrets(&self) -> Arc<Vec<String>> {
        let held = self.secrets.lock().unwrap_or_else(PoisonError::into_inner);
        Arc::clone(&held)
    }

    fn hide(&self, more: Vec<String>) {
        let mut held = self.secrets.lock().unwrap_or_else(PoisonError::into_inner);
        let all = Arc::make_mut(&mut held);
        for secret in more {
            if !all.contains(&secret) {
                all.push(secret);
            }
        }
        all.sort_by_key(|s| std::cmp::Reverse(s.len()));
    }

    fn stop(&self, end: End) {
        let _ = self.why.set(end);
        self.token.cancel();
    }

    fn stopped(&self) -> End {
        let why = self.why.get().cloned();
        why.unwrap_or((LiveEnd::Disconnected, None))
    }

    fn event(&self, name: &'static str, risk: Risk, outcome: Outcome, more: Vec<Note>) -> Event {
        let mut fields = self.notes.clone();
        fields.push(("protocol", self.protocol.to_owned()));
        fields.extend(more);
        Event::ApiLive {
            name,
            principal: self.principal.clone(),
            target: Some(self.guard.target.clone()),
            parent: self.call.get().cloned(),
            risk,
            outcome,
            fields,
        }
    }

    fn closed(&self, (ended, why): End) -> LiveClosed {
        let t = self.tally();
        LiveClosed {
            ended,
            why,
            duration_ms: u64::try_from(self.opened.elapsed().as_millis()).unwrap_or(u64::MAX),
            messages_in: t.messages_in,
            bytes_in: t.bytes_in,
            messages_out: t.messages_out,
            bytes_out: t.bytes_out,
            reconnects: t.reconnects,
        }
    }
}

struct Parked {
    incoming: Incoming,
    closed: OnClosed,
    busy: BusyGuard,
}

struct Entry {
    shared: Arc<Shared>,
    /// Until the page takes it.
    parked: Option<Parked>,
}

/// The open connections of every session.
#[derive(Default)]
pub struct Registry {
    limits: OnceLock<Limits>,
    open: Mutex<HashMap<String, Entry>>,
}

impl Registry {
    /// Sets the limits (once, at start).
    pub fn set_limits(&self, limits: Limits) {
        let _ = self.limits.set(limits);
    }

    fn limits(&self) -> Limits {
        self.limits.get().copied().unwrap_or_default()
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.open.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// How many are open or wait to be taken.
    pub fn count(&self) -> usize {
        self.lock().len()
    }

    /// The caller's connection `live_id` that the page has taken.
    fn mine(&self, ctx: &Ctx, conn_id: &str, live_id: &str) -> Result<Arc<Shared>, ToolError> {
        let open = self.lock();
        let entry = open.get(live_id).filter(|e| e.is(ctx, conn_id));
        entry
            .filter(|e| e.parked.is_none())
            .map(|e| Arc::clone(&e.shared))
            .ok_or_else(gone)
    }
}

impl Entry {
    fn is(&self, ctx: &Ctx, conn_id: &str) -> bool {
        self.shared.session == ctx.session().id && self.shared.conn_id == conn_id
    }
}

fn gone() -> ToolError {
    ToolError::not_found("live", "live", "this connection is not open any more")
}

/// Ends a connection however its stream stops: off the list, recorded, kept in history.
struct Finish {
    hub: Arc<Hub>,
    live_id: String,
    shared: Arc<Shared>,
    /// The page's call; none for one nobody took.
    ctx: Option<Ctx>,
    on_closed: Option<OnClosed>,
    closed: Option<LiveClosed>,
    _busy: BusyGuard,
}

impl Finish {
    fn end(mut self, end: End) -> LiveClosed {
        let closed = self.shared.closed(end);
        self.closed = Some(closed.clone());
        closed
    }
}

impl Drop for Finish {
    fn drop(&mut self) {
        // Dropped on the way: the page's call is gone.
        let closed = self.closed.take();
        let closed = closed.unwrap_or_else(|| self.shared.closed((LiveEnd::Page, None)));
        self.hub.live().lock().remove(&self.live_id);
        self.shared.token.cancel();
        let ended = serde_json::to_value(closed.ended).unwrap_or_default();
        let counts = vec![
            ("ended", ended.as_str().unwrap_or_default().to_owned()),
            ("duration_ms", closed.duration_ms.to_string()),
            ("messages_in", closed.messages_in.to_string()),
            ("bytes_in", closed.bytes_in.to_string()),
            ("messages_out", closed.messages_out.to_string()),
            ("bytes_out", closed.bytes_out.to_string()),
            ("reconnects", closed.reconnects.to_string()),
        ];
        match &self.ctx {
            Some(ctx) => {
                let mut notes = vec![("tool", self.shared.guard.tool.to_owned())];
                notes.extend(self.shared.notes.iter().cloned());
                notes.push(("protocol", self.shared.protocol.to_owned()));
                let answered = self.shared.answered.lock();
                notes.append(&mut answered.unwrap_or_else(PoisonError::into_inner));
                notes.extend(counts);
                self.hub.audit_notes().add(ctx, notes);
            }
            None => {
                let (risk, done) = (Risk::Read, Outcome::Success);
                let event = self.shared.event("api.live.end", risk, done, counts);
                self.hub.audit_event(&event);
            }
        }
        if let Some(on_closed) = self.on_closed.take() {
            self.hub.finishing().spawn(async move {
                let _ = tokio::task::spawn_blocking(move || on_closed(closed)).await;
            });
        }
    }
}

/// Why a connection was not kept.
#[derive(Debug)]
pub struct NotKept {
    pub why: String,
    pub full: Option<LiveFull>,
}

/// The limit of open connections that was reached.
#[derive(Debug, Clone, Copy, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LiveFull {
    /// The person's own limit, else the server's.
    pub mine: bool,
    /// How many may be open.
    pub most: u32,
}

/// Keeps the open connection `offer` for the page to take ([`run`]): its id, or why it was closed
/// instead. `T` is what the handle `conn_id` of `session` holds; releasing the handle closes it.
pub fn park<T: Send + Sync + 'static>(
    hub: &Arc<Hub>,
    session: &str,
    principal: &Principal,
    conn_id: &str,
    offer: Offer,
) -> Result<String, NotKept> {
    let limits = hub.live().limits();
    let refuse = |closed: OnClosed, why: String, full: Option<LiveFull>| {
        let ended = LiveClosed {
            ended: LiveEnd::Limit,
            why: Some(why.clone()),
            duration_ms: 0,
            messages_in: 0,
            bytes_in: 0,
            messages_out: 0,
            bytes_out: 0,
            reconnects: 0,
        };
        hub.finishing().spawn(async move {
            let _ = tokio::task::spawn_blocking(move || closed(ended)).await;
        });
        Err(NotKept { why, full })
    };
    let (handle, busy) = match hub.busy::<T>(session, offer.guard.tool, conn_id) {
        Ok(found) => found,
        Err(e) => return refuse(offer.closed, e.message, None),
    };
    let shared = Arc::new(Shared {
        principal: principal.clone(),
        session: session.to_owned(),
        conn_id: conn_id.to_owned(),
        protocol: offer.protocol,
        write: offer.write,
        guard: offer.guard,
        notes: offer.notes,
        opened: Instant::now(),
        token: handle.token.child_token(),
        why: OnceLock::new(),
        takes_messages: offer.outgoing.is_some(),
        ends_sending: offer.ends_sending,
        out: tokio::sync::Mutex::new(offer.outgoing),
        tally: Mutex::new(Tally {
            messages_in: 0,
            bytes_in: 0,
            messages_out: 0,
            bytes_out: 0,
            reconnects: 0,
            sent_at: Instant::now(),
        }),
        call: OnceLock::new(),
        encode: offer.encode,
        secrets: Mutex::default(),
        answered: Mutex::default(),
    });
    let live_id = random_id();
    {
        let mut open = hub.live().lock();
        let who = &shared.principal.id;
        let mine = open.values().filter(|e| e.shared.principal.id == *who);
        let full = if mine.count() >= limits.per_person {
            let why = format!(
                "you have {} connections open: close one and send again",
                limits.per_person
            );
            Some((why, true, limits.per_person))
        } else if open.len() >= limits.server {
            let why = format!(
                "the server has {} connections open, its most: try again later",
                limits.server
            );
            Some((why, false, limits.server))
        } else {
            None
        };
        if let Some((why, mine, most)) = full {
            drop(open);
            let most = u32::try_from(most).unwrap_or(u32::MAX);
            return refuse(offer.closed, why, Some(LiveFull { mine, most }));
        }
        let parked = Parked {
            incoming: offer.incoming,
            closed: offer.closed,
            busy,
        };
        let entry = Entry {
            shared: Arc::clone(&shared),
            parked: Some(parked),
        };
        open.insert(live_id.clone(), entry);
    }
    let (at, id) = (Arc::clone(hub), live_id.clone());
    hub.finishing().spawn(async move {
        let end = tokio::select! {
            biased;
            () = shared.token.cancelled() => shared.stopped(),
            () = at.finishing().stopping().cancelled() => (LiveEnd::Stopping, None),
            () = tokio::time::sleep(limits.claim) => (LiveEnd::Unclaimed, None),
        };
        let parked = at.live().lock().get_mut(&id).and_then(|e| e.parked.take());
        if let Some(Parked { closed, busy, .. }) = parked {
            let finish = Finish {
                hub: at,
                live_id: id,
                shared,
                ctx: None,
                on_closed: Some(closed),
                closed: None,
                _busy: busy,
            };
            finish.end(end);
        }
    });
    Ok(live_id)
}

/// The page's stream of the connection `live_id`, until it closes. `write`: which procedure asks.
pub async fn run(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    conn_id: &str,
    live_id: &str,
    write: bool,
    sink: &BinarySink,
) -> ToolResult<LiveClosed> {
    let (finish, incoming) = {
        let mut open = hub.live().lock();
        let entry = open.get_mut(live_id).filter(|e| e.is(ctx, conn_id));
        let entry = entry.filter(|e| e.parked.is_some()).ok_or_else(gone)?;
        if entry.shared.write != write {
            let why = match write {
                true => "this connection was opened by a read: open it as one",
                false => "this connection was opened by a write: open it as one",
            };
            return Err(ToolError::invalid("live", "liveId", why).into());
        }
        let parked = entry.parked.take().ok_or_else(gone)?;
        let _ = entry.shared.call.set(ctx.correlation_id().to_owned());
        let finish = Finish {
            hub: Arc::clone(hub),
            live_id: live_id.to_owned(),
            shared: Arc::clone(&entry.shared),
            ctx: Some(ctx.clone()),
            on_closed: Some(parked.closed),
            closed: None,
            _busy: parked.busy,
        };
        (finish, parked.incoming)
    };
    let shared = Arc::clone(&finish.shared);
    let limits = hub.live().limits();
    // It may have waited for the page while the access or the API changed.
    if let Err(end) = shared.guard.check(hub, ctx).await {
        return Ok(finish.end(end));
    }
    let end = tokio::select! {
        biased;
        end = watch(hub, ctx, &shared, &limits) => end,
        end = pump(&shared, incoming(ctx.clone()), sink, limits.idle) => end,
    };
    Ok(finish.end(end))
}

/// Everything that closes it from outside, also while the page is slow.
async fn watch(hub: &Hub, ctx: &Ctx, shared: &Shared, limits: &Limits) -> End {
    let length = tokio::time::sleep_until(shared.opened + limits.length);
    tokio::pin!(length);
    loop {
        tokio::select! {
            biased;
            () = ctx.cancelled() => return (LiveEnd::Page, None),
            () = shared.token.cancelled() => return shared.stopped(),
            () = hub.finishing().stopping().cancelled() => return (LiveEnd::Stopping, None),
            () = &mut length => return (LiveEnd::Length, None),
            () = tokio::time::sleep(limits.check_every) => {
                if let Err(end) = shared.guard.check(hub, ctx).await {
                    return end;
                }
            }
        }
    }
}

/// Passes on what comes, as fast as the page takes it.
async fn pump(
    shared: &Shared,
    mut incoming: BoxStream<'static, Step>,
    sink: &BinarySink,
    idle: Duration,
) -> End {
    const PAGE: End = (LiveEnd::Page, None);
    let mut quiet_since = shared.opened;
    loop {
        // Nothing is read while the page has no room, and that time is not the API's silence.
        let waiting = Instant::now();
        if sink.ready().await.is_err() {
            return PAGE;
        }
        quiet_since += waiting.elapsed();
        let mut step = loop {
            let until = quiet_since.max(shared.tally().sent_at) + idle;
            match tokio::time::timeout_at(until, incoming.next()).await {
                Ok(step) => break step,
                // A message sent meanwhile moved it.
                Err(_) if quiet_since.max(shared.tally().sent_at) + idle > Instant::now() => {}
                Err(_) => return (LiveEnd::Idle, None),
            }
        };
        let mut lines = Vec::new();
        let end = loop {
            // Each time: a message sent meanwhile may have had one.
            let secrets = shared.secrets();
            let line = match step {
                None => break Some((LiveEnd::Ended, None)),
                Some(Step::End((end, why))) => {
                    break Some((end, why.map(|w| mask(&w, &secrets))));
                }
                Some(Step::Opened {
                    answer,
                    secrets: now,
                }) => {
                    shared.hide(now);
                    Line::Opened { answer }
                }
                Some(Step::Reconnecting { attempt, wait, why }) => {
                    shared.tally().reconnects += 1;
                    Line::Reconnecting {
                        attempt,
                        wait_ms: u64::try_from(wait.as_millis()).unwrap_or(u64::MAX),
                        why: mask(&why, &secrets),
                    }
                }
                Some(Step::Answered { mut answer, note }) => {
                    quiet_since = Instant::now();
                    mask_all(&mut answer, &secrets);
                    let held = shared.answered.lock();
                    held.unwrap_or_else(PoisonError::into_inner).extend(note);
                    Line::Answered { answer }
                }
                Some(Step::Message(m)) => {
                    quiet_since = Instant::now();
                    let bytes = m.binary.as_ref().map_or(m.text.len(), Vec::len) as u64;
                    let number = {
                        let mut tally = shared.tally();
                        tally.messages_in += 1;
                        tally.bytes_in += bytes;
                        tally.messages_in
                    };
                    Line::Message {
                        number,
                        at: security_types::unix_now_ms(),
                        kind: m.kind.map(|k| mask(&k, &secrets)),
                        id: m.id.map(|i| mask(&i, &secrets)),
                        binary: m.binary.is_some(),
                        // Base64 would hide a secret: it is masked in the bytes.
                        text: match m.binary {
                            Some(b) => BASE64.encode(mask_bytes(&b, &secrets)),
                            None => mask(&m.text, &secrets),
                        },
                        bytes,
                    }
                }
            };
            serde_json::to_writer(&mut lines, &line).expect("a line serializes");
            lines.push(b'\n');
            if lines.len() >= TOGETHER {
                break None;
            }
            match incoming.next().now_or_never() {
                Some(next) => step = next,
                None => break None,
            }
        };
        // As above: a page that takes a long message slowly is not a silent API.
        let waiting = Instant::now();
        for chunk in lines.chunks(sink.max_chunk_bytes().clamp(1, CHUNK_BYTES)) {
            if sink.send(chunk).await.is_err() {
                return PAGE;
            }
        }
        quiet_since += waiting.elapsed();
        if let Some(end) = end {
            return end;
        }
    }
}

/// Masks every text in `value`, which this server made: it is not deep.
fn mask_all(value: &mut Value, secrets: &[String]) {
    match value {
        Value::String(text) => *text = mask(text, secrets),
        Value::Array(all) => all.iter_mut().for_each(|v| mask_all(v, secrets)),
        Value::Object(all) => all.values_mut().for_each(|v| mask_all(v, secrets)),
        _ => {}
    }
}

/// Sends `written` on the caller's connection `live_id`, recorded before it leaves.
pub async fn message(
    hub: &Hub,
    ctx: &Ctx,
    conn_id: &str,
    live_id: &str,
    written: Written,
) -> ToolResult<LiveSent> {
    let shared = hub.live().mine(ctx, conn_id, live_id)?;
    // Bytes are longer as they are written (`FF `): what they become is measured by `encode`.
    let most = match written.with {
        Some(_) => MAX_SENT * 3,
        None => MAX_SENT,
    };
    if written.text.len() > most {
        let why = format!("a message has at most {} MiB", MAX_SENT >> 20);
        return Err(ToolError::invalid(shared.guard.tool, "text", why).into());
    }
    let out = shared.out.lock().await;
    let to = sending(hub, ctx, &shared, out.as_ref()).await?;
    let leaves = match &shared.encode {
        None => Out::Message(written.text),
        Some(encode) => {
            let encode = Arc::clone(encode);
            let tool = shared.guard.tool;
            let made = tokio::task::spawn_blocking(move || encode(written)).await;
            let made =
                made.map_err(|e| ToolError::new(ToolErrorKind::Remote, tool, e.to_string()))?;
            let (out, secrets) = made?;
            shared.hide(secrets);
            out
        }
    };
    let bytes = match &leaves {
        Out::Message(text) => text.len(),
        Out::Encoded(bytes) => bytes.len(),
        Out::End => 0,
    } as u64;
    let number = shared.tally().messages_out + 1;
    let notes = vec![("number", number.to_string()), ("bytes", bytes.to_string())];
    let event = shared.event("api.live.message", Risk::Write, Outcome::Success, notes);
    if !hub.audit_write(&event).await {
        let why = "the audit log could not be written: the message was not sent";
        return Err(RpcError::new(Code::Unavailable, why));
    }
    to.send(leaves);
    let mut tally = shared.tally();
    tally.messages_out = number;
    tally.bytes_out += bytes;
    tally.sent_at = Instant::now();
    Ok(LiveSent { number })
}

/// Tells the target that no more messages come; it may still send its own.
pub async fn end_sending(hub: &Hub, ctx: &Ctx, conn_id: &str, live_id: &str) -> ToolResult<()> {
    let shared = hub.live().mine(ctx, conn_id, live_id)?;
    if shared.takes_messages && !shared.ends_sending {
        let why = "this protocol has no end of sending: close the connection instead";
        return Err(ToolError::invalid(shared.guard.tool, "liveId", why).into());
    }
    let mut out = shared.out.lock().await;
    sending(hub, ctx, &shared, out.as_ref())
        .await?
        .send(Out::End);
    *out = None;
    Ok(())
}

/// Room for one more to the target, when the connection takes messages and the person still may.
async fn sending<'a>(
    hub: &Hub,
    ctx: &Ctx,
    shared: &Shared,
    out: Option<&'a mpsc::Sender<Out>>,
) -> Result<mpsc::Permit<'a, Out>, ToolError> {
    let tool = shared.guard.tool;
    if !shared.takes_messages {
        let why = "this connection only receives: it takes no messages";
        return Err(ToolError::invalid(tool, "liveId", why));
    }
    let ended = "sending on this connection has ended";
    let out = out.ok_or_else(|| ToolError::new(ToolErrorKind::Conflict, tool, ended))?;
    if let Err(end) = shared.guard.check(hub, ctx).await {
        let why = match &end {
            (LiveEnd::Access, Some(why)) => why.clone(),
            _ => "the API changed".to_owned(),
        };
        shared.stop(end);
        let why = format!("{why}: the connection was closed");
        return Err(ToolError::new(ToolErrorKind::Forbidden, tool, why));
    }
    tokio::select! {
        biased;
        () = shared.token.cancelled() => Err(gone()),
        permit = out.reserve() => permit.map_err(|_| gone()),
    }
}

/// Closes the caller's connection `live_id`, taken or not.
pub fn close(hub: &Hub, ctx: &Ctx, conn_id: &str, live_id: &str) -> ToolResult<()> {
    let shared = {
        let open = hub.live().lock();
        let entry = open.get(live_id).filter(|e| e.is(ctx, conn_id));
        entry.map(|e| Arc::clone(&e.shared)).ok_or_else(gone)?
    };
    shared.stop((LiveEnd::Closed, None));
    Ok(())
}
