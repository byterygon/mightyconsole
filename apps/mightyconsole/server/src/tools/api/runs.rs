//! Runs (DOC-39 §5): my requests sent one after another on the server, with iterations, a data
//! file and a delay. A run goes on when its page closes; the server checks the person's access
//! again before every send. One run per person at a time, within [`Budget`]. The last 20 of an
//! API are kept ([`crate::store::api_runs`]), masked.
//!
//! A contract run (DOC-39 §6) is one of the spec's endpoints instead: `contract` makes their
//! requests, no script and no rule runs, and the endpoints left out are its first rows.

mod contract;
mod data;
mod export;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use ambidex::{Ctx, EventSink, Risk, rpc};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::watch;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use self::contract::ApiContractEndpoint;
use self::data::Row;
use super::check::ApiMismatch;
use super::history::ApiHistoryDetail;
use super::requests::{ApiHeaderValue, ApiItemDraft, ApiItemKind, mine_error};
use super::rules::ApiRuleResult;
use super::scripts::{
    ApiConsoleLine, ApiNotSent, ApiScriptFailure, ApiScriptTest, Changed, Host, keep_changed,
};
use super::send::{ApiSendInput, ApiSendOutput, INLINE_BYTES, clip, mask, send_noted};
use super::transfer::export::ApiExportFile;
use super::uploads::Uploads;
use super::variables::{Answers, MyVariables};
use super::{ApiConn, ApiEnvironmentTarget, ConnectApiProfile, TOOL, blocking, build, check, conn};
use super::{requests, store_of};
use crate::core::script::TestOutcome;
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult, random_id};
use crate::store::Store;
use crate::store::api_mine::{MineError, history_id};
use crate::store::api_runs::KeptRun;

pub const MAX_ITERATIONS: u32 = 1000;
pub const MAX_DELAY_MS: u64 = 60_000;
/// Requests chosen for a run: as many as a person has for an API.
const MAX_REQUESTS: usize = crate::store::api_mine::MAX_ITEMS;
/// A run's longest time.
const MAX_TIME: Duration = Duration::from_secs(3600);
/// Sends of a run, those of its scripts included.
const PER_MINUTE: usize = 600;
const MAX_SENDS: u32 = 10_000;
/// A kept run, at most (DOC-39 §5.3).
const MAX_RESULTS: usize = 4 * 1024 * 1024;
/// Rows in one answer or event.
const PAGE: usize = 200;
/// How often a watcher hears of a run that moves fast.
const EVERY: Duration = Duration::from_millis(200);
const MAX_URL: usize = 2048;

// What a run is started with ---------------------------------------------------------------------

/// A data file: CSV with a header row, or a JSON array of objects when its name ends in `.json`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunFile {
    pub name: String,
    /// At most 5 MiB and 1,000 rows.
    pub text: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunInput {
    pub conn_id: String,
    pub environment: String,
    /// What the run is called: its folder's name, or the API's.
    pub name: String,
    /// The folder it was started on.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub folder: Option<String>,
    /// My saved requests, in the order to send them; the endpoint keys of a contract run.
    pub requests: Vec<String>,
    /// A contract run (DOC-39 §6): each endpoint once, with no script and no rule.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub contract: Option<bool>,
    /// 1 to 1,000; one per row of the data file when left out, else 1.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub iterations: Option<u32>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub data: Option<ApiRunFile>,
    /// Between two requests; at most 60 s.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub delay_ms: Option<u64>,
    pub stop_on_failure: bool,
    pub keep_bodies: bool,
    /// Writes the variables the run set to mine when it ends.
    pub keep_variables: bool,
    /// The answers to the questions of its requests, asked once at the start; never kept.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub answers: Option<Answers>,
    /// The vault references of a shared variable or a sample that the person confirms to read with
    /// their login (DOC-40 §5): one without is refused the first time, field
    /// `acceptedReferences`, and says which.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub accepted_references: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunData {
    pub name: String,
    pub rows: u32,
}

/// What a run was started with, to start it again. The data file is not kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunSettings {
    pub environment: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub folder: Option<String>,
    pub requests: Vec<String>,
    pub iterations: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub data: Option<ApiRunData>,
    pub delay_ms: u64,
    pub stop_on_failure: bool,
    pub keep_bodies: bool,
    pub keep_variables: bool,
}

// What a run gives -------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiRunState {
    Running,
    /// Every iteration ended.
    Done,
    /// At the first failure, as asked.
    StoppedAtFailure,
    Cancelled,
    /// The server stopped while it ran.
    Interrupted,
    /// 10,000 sends or one hour.
    Limit,
    /// The person may no longer use the API, or send such a request.
    AccessLost,
}

/// What a contract run covers; its rows are every endpoint, sent or left out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunContract {
    /// The spec's version it was started with.
    pub version: u64,
    pub endpoints: u32,
    /// The statuses the spec declares, over every endpoint, and those that were seen.
    pub statuses: u32,
    pub statuses_seen: u32,
}

/// A run, as the list shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRun {
    pub id: String,
    pub settings: ApiRunSettings,
    /// Only for a contract run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub contract: Option<ApiRunContract>,
    pub state: ApiRunState,
    /// Why it ended before its time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub why: Option<String>,
    /// Unix milliseconds.
    pub started_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub ended_at: Option<u64>,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
    /// Sends made, those of scripts included.
    pub sends: u32,
    /// Passed requests whose details were dropped, since the run is large.
    pub details_dropped: u32,
    /// Its results were not kept: my 64 MiB are full, or the server stopped at once.
    pub without_results: bool,
    /// Variables it set that could not be written to mine, and why.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub not_kept: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiRunOutcome {
    Passed,
    /// A failed test, rule or check against the spec, a script's error, or no answer.
    Failed,
    Skipped,
}

/// Why a contract run left an endpoint out.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunLeftOut {
    /// Required values no source gives; empty when the person did not choose it.
    pub needs: Vec<String>,
}

/// One request of one iteration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunRow {
    /// Its place in the run, from 0.
    pub n: u32,
    /// From 0.
    pub iteration: u32,
    /// My request's id; the endpoint key in a contract run.
    pub request: String,
    pub name: String,
    pub method: String,
    /// The URL sent to, secrets masked; empty when it was not sent.
    pub url: String,
    pub outcome: ApiRunOutcome,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<u16>,
    /// How a gRPC call ended: `5 NOT_FOUND`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub grpc_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub total_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bytes_in: Option<u64>,
    /// Checks that passed, and all of them that were not skipped.
    pub checks_passed: u32,
    pub checks: u32,
    /// Why it got no answer, was skipped, or which script failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    pub tests: Vec<ApiScriptTest>,
    pub rules: Vec<ApiRuleResult>,
    pub mismatches: Vec<ApiMismatch>,
    /// Why the answer was not checked against the spec, though its endpoint is there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unchecked: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub left_out: Option<ApiRunLeftOut>,
}

impl ApiRunRow {
    /// The row of `draft`, before it is sent.
    fn new(n: u32, iteration: u32, draft: &ApiItemDraft, contract: bool) -> ApiRunRow {
        let request = match contract {
            true => &draft.endpoint,
            false => &draft.id,
        };
        ApiRunRow {
            n,
            iteration,
            request: request.clone().unwrap_or_default(),
            name: draft.name.clone(),
            method: draft.method.clone().unwrap_or_default(),
            url: String::new(),
            outcome: ApiRunOutcome::Passed,
            status: None,
            grpc_status: None,
            total_ms: None,
            bytes_in: None,
            checks_passed: 0,
            checks: 0,
            error: None,
            tests: Vec::new(),
            rules: Vec::new(),
            mismatches: Vec::new(),
            unchecked: None,
            left_out: None,
        }
    }
}

/// A request of a run as sent, masked, with what its scripts logged.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunDetail {
    /// Its row of the data file, masked: what to run it again with. The file is not kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional, type = "Record<string, unknown>")]
    pub data: Option<Row>,
    pub request_line: String,
    pub request_headers: Vec<ApiHeaderValue>,
    pub response_headers: Vec<ApiHeaderValue>,
    /// Only when the run keeps response bodies; base64.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body_base64: Option<String>,
    pub console: Vec<ApiConsoleLine>,
    pub errors: Vec<ApiScriptFailure>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Results {
    pub rows: Vec<ApiRunRow>,
    /// By [`ApiRunRow::n`].
    pub details: BTreeMap<u32, ApiRunDetail>,
}

/// The run so far, within [`MAX_RESULTS`].
struct Book {
    run: ApiRun,
    results: Results,
    /// What each row and each detail takes as JSON.
    rows: Vec<usize>,
    details: BTreeMap<u32, usize>,
}

fn size(value: &impl Serialize) -> usize {
    // A comma, and a detail's key.
    serde_json::to_vec(value).map_or(0, |v| v.len() + 12)
}

impl Book {
    fn new(run: ApiRun) -> Book {
        Book {
            run,
            results: Results::default(),
            rows: Vec::new(),
            details: BTreeMap::new(),
        }
    }

    fn add(&mut self, row: ApiRunRow, detail: Option<ApiRunDetail>, most: usize) {
        match row.outcome {
            ApiRunOutcome::Passed => self.run.passed += 1,
            ApiRunOutcome::Failed => self.run.failed += 1,
            ApiRunOutcome::Skipped => self.run.skipped += 1,
        }
        if let Some(detail) = detail {
            self.details.insert(row.n, size(&detail));
            self.results.details.insert(row.n, detail);
        }
        self.rows.push(size(&row));
        self.results.rows.push(row);
        self.fit(most);
    }

    /// Drops until it fits: the details of passed requests first, then of the others, then what
    /// was checked on each; the oldest first. The rows stay, with their counts.
    fn fit(&mut self, most: usize) {
        let mut has = self.rows.iter().sum::<usize>() + self.details.values().sum::<usize>();
        for passed in [true, false] {
            while has > most {
                let rows = &self.results.rows;
                let is = |n: &u32| rows[*n as usize].outcome == ApiRunOutcome::Passed;
                let Some(n) = self.details.keys().copied().find(|n| is(n) == passed) else {
                    break;
                };
                has -= self.details.remove(&n).unwrap_or(0);
                self.results.details.remove(&n);
                self.run.details_dropped += 1;
            }
        }
        for (row, bytes) in self.results.rows.iter_mut().zip(&mut self.rows) {
            if has <= most {
                break;
            }
            if row.checks == 0 {
                continue;
            }
            row.tests.clear();
            row.rules.clear();
            row.mismatches.clear();
            let now = size(row);
            has = has.saturating_sub(bytes.saturating_sub(now));
            *bytes = now;
        }
    }
}

// The sends of a run -----------------------------------------------------------------------------

/// How fast and how much a run sends (DOC-30 OQ 30). One over the pace waits; over the total
/// the run ends.
pub struct Budget {
    per_minute: usize,
    most: u32,
    sent: Mutex<(VecDeque<Instant>, u32)>,
}

impl Budget {
    fn new(per_minute: usize, most: u32) -> Budget {
        Budget {
            per_minute,
            most,
            sent: Mutex::default(),
        }
    }

    fn sends(&self) -> u32 {
        self.sent.lock().unwrap_or_else(PoisonError::into_inner).1
    }

    /// Spends one send, when its turn comes.
    pub async fn take(&self) -> Result<(), String> {
        const MINUTE: Duration = Duration::from_secs(60);
        loop {
            let until = {
                let mut sent = self.sent.lock().unwrap_or_else(PoisonError::into_inner);
                let (times, total) = &mut *sent;
                if *total >= self.most {
                    return Err(format!("a run sends at most {} requests", self.most));
                }
                let now = Instant::now();
                while times.front().is_some_and(|t| now - *t >= MINUTE) {
                    times.pop_front();
                }
                match times.front() {
                    Some(first) if times.len() >= self.per_minute => *first + MINUTE,
                    _ => {
                        times.push_back(now);
                        *total += 1;
                        return Ok(());
                    }
                }
            };
            tokio::time::sleep_until(until).await;
        }
    }
}

/// The variables as the run has them: mine at its start, then what it set.
#[derive(Default)]
struct Carried {
    /// None before the first send.
    variables: Option<MyVariables>,
    changed: Changed,
    hide: Vec<String>,
}

type Kept = (
    ApiHistoryDetail,
    Option<(Vec<ApiHeaderValue>, Option<Vec<u8>>)>,
);

/// What one send left for the run.
#[derive(Default)]
struct Left {
    kept: Option<Kept>,
    next: Option<Option<String>>,
    /// Why the environment refused it.
    skipped: Option<String>,
}

/// The run's side of one send (`send_noted`).
pub struct RunSend {
    pub run_id: String,
    pub iteration: u32,
    pub iterations: u32,
    pub row: Arc<Row>,
    pub budget: Arc<Budget>,
    pub keep_bodies: bool,
    /// Of a contract run: no script and no rule.
    pub contract: bool,
    carried: Arc<Mutex<Carried>>,
    left: Mutex<Left>,
}

fn lock<T>(at: &Mutex<T>) -> MutexGuard<'_, T> {
    at.lock().unwrap_or_else(PoisonError::into_inner)
}

impl RunSend {
    /// A protected environment gets reads only, with no script on (DOC-39 §1, question 5).
    pub fn may_send(
        &self,
        env: &ApiEnvironmentTarget,
        method: &str,
        scripts: bool,
    ) -> Result<(), String> {
        let why = match (env.protected, build::READ_METHODS.contains(&method)) {
            (true, false) => format!("{} is protected: a run does not send {method}", env.name),
            (true, true) if scripts => {
                format!("{} is protected: a run does not run scripts", env.name)
            }
            _ => return Ok(()),
        };
        self.skip(&why);
        Err(why)
    }

    /// Lists the request as skipped, not as failed.
    pub fn skip(&self, why: &str) {
        lock(&self.left).skipped = Some(why.to_owned());
    }

    /// Puts the run's variables in place of the kept ones.
    pub fn start(&self, mine: &mut MyVariables) {
        if let Some(carried) = &lock(&self.carried).variables {
            mine.clone_from(carried);
        }
    }

    pub fn hide(&self, secrets: Vec<String>) {
        lock(&self.carried).hide = secrets;
    }

    /// Takes what the scripts and rules of a send left.
    pub fn take(&self, host: &Host<'_>) {
        let mut carried = lock(&self.carried);
        carried.variables = Some(host.variables().0);
        carried.changed.extend(host.take_changed());
        carried.hide = host.hidden();
        lock(&self.left).next = host.next();
    }

    pub fn kept(
        &self,
        detail: ApiHistoryDetail,
        response: Option<(Vec<ApiHeaderValue>, Option<Vec<u8>>)>,
    ) {
        lock(&self.left).kept = Some((detail, response));
    }
}

fn masked(row: &Row, hide: &[String]) -> Row {
    let value = |v: &serde_json::Value| match v {
        serde_json::Value::String(text) => mask(text, hide).into(),
        // A number or a list can hold a secret as well.
        other => {
            let plain = other.to_string();
            let shown = mask(&plain, hide);
            match shown == plain {
                true => other.clone(),
                false => shown.into(),
            }
        }
    };
    row.iter().map(|(k, v)| (k.clone(), value(v))).collect()
}

/// The row and the detail of a send.
fn row_of(
    base: ApiRunRow,
    sent: Result<ApiSendOutput, ToolError>,
    left: Left,
    hide: &[String],
) -> (ApiRunRow, Option<ApiRunDetail>) {
    let shown = |text: &str| clip(&mask(text, hide), MAX_URL);
    let out = match sent {
        Ok(out) => out,
        Err(e) => {
            let skipped = left.skipped.is_some();
            let row = ApiRunRow {
                outcome: match skipped {
                    true => ApiRunOutcome::Skipped,
                    false => ApiRunOutcome::Failed,
                },
                error: Some(shown(&left.skipped.unwrap_or(e.message))),
                ..base
            };
            return (row, None);
        }
    };
    let not_sent = out.scripts.as_ref().and_then(|s| s.not_sent);
    let (tests, console, errors) = match out.scripts {
        Some(s) => (s.tests, s.console, s.errors),
        None => Default::default(),
    };
    let unchecked = match &out.check {
        Some(check) => check.unchecked.clone(),
        None if !out.timeline.redirects.is_empty() => {
            Some("a redirect went to another address, so the answer was not checked".to_owned())
        }
        None => None,
    };
    let mismatches: Vec<ApiMismatch> = out
        .check
        .into_iter()
        .flat_map(|c| c.mismatches)
        .map(|m| ApiMismatch {
            message: shown(&m.message),
            ..m
        })
        .collect();
    let bad_rules = out
        .rules
        .iter()
        .filter(|r| r.passed == Some(false) || r.error.is_some())
        .count();
    let failed_tests = tests
        .iter()
        .filter(|t| t.outcome == TestOutcome::Failed)
        .count();
    let counted = tests
        .iter()
        .filter(|t| t.outcome != TestOutcome::Skipped)
        .count();
    let checks = counted + out.rules.len() + mismatches.len();
    let failed = failed_tests + bad_rules + mismatches.len();
    // A gRPC call without a status or a message that can be read got no answer.
    let no_answer = out.grpc.as_ref().and_then(|g| g.problem.as_deref());
    let outcome = match not_sent {
        Some(ApiNotSent::Skipped) => ApiRunOutcome::Skipped,
        None if no_answer.is_some() => ApiRunOutcome::Failed,
        None if failed == 0 && errors.is_empty() => ApiRunOutcome::Passed,
        _ => ApiRunOutcome::Failed,
    };
    // What an expression gave is the answer's own text: it can echo a secret, and a run is kept.
    let rules = out.rules.into_iter().map(|r| ApiRuleResult {
        actual: shown(&r.actual),
        error: r.error.as_deref().map(shown),
        ..r
    });
    let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
    let mut row = ApiRunRow {
        outcome,
        checks_passed: count(checks - failed),
        checks: count(checks),
        error: match (not_sent, errors.first()) {
            (Some(ApiNotSent::Skipped), _) => Some("a script skipped it".to_owned()),
            (_, first) => first.map(|e| &*e.message).or(no_answer).map(shown),
        },
        tests,
        rules: rules.collect(),
        mismatches,
        unchecked,
        ..base
    };
    let mut detail = ApiRunDetail {
        data: None,
        request_line: String::new(),
        request_headers: Vec::new(),
        response_headers: Vec::new(),
        body_base64: None,
        console,
        errors,
    };
    if not_sent.is_none() {
        row.url = clip(&out.url, MAX_URL);
        row.status = Some(out.status);
        row.total_ms = Some(out.timeline.timings.total_ms);
    }
    if let Some((sent, response)) = left.kept {
        row.method = sent.entry.method;
        row.grpc_status = sent.entry.grpc_status;
        row.bytes_in = Some(sent.entry.bytes_in);
        detail.request_line = sent.request_line;
        detail.request_headers = sent.request_headers;
        if let Some((headers, body)) = response {
            detail.response_headers = headers;
            detail.body_base64 = body.map(|b| BASE64.encode(b));
        }
    }
    (row, Some(detail))
}

// The run ----------------------------------------------------------------------------------------

/// A run that goes on.
struct Live {
    id: String,
    profile: String,
    cancel: CancellationToken,
    book: Mutex<Book>,
    /// Counts what changed in the book.
    moved: watch::Sender<u64>,
}

/// The runs that go on, one per person.
#[derive(Default)]
pub struct Runs(Mutex<HashMap<String, Arc<Live>>>);

/// Takes the run off the list when it ends, however it ends.
struct Listed {
    runs: Arc<Runs>,
    user: String,
    live: Arc<Live>,
    /// The run as it ended.
    ended: Option<ApiRun>,
}

impl Drop for Listed {
    fn drop(&mut self) {
        // Off the list before its end shows: who sees the end may start the next run.
        lock(&self.runs.0).remove(&self.user);
        let mut book = lock(&self.live.book);
        // Without an end its task stopped: no watcher waits for one.
        let ended = self.ended.take();
        book.run = ended.unwrap_or_else(|| settled(book.run.clone()));
        drop(book);
        self.live.moved.send_modify(|n| *n += 1);
    }
}

impl Runs {
    fn of(&self, user: &str, profile: &str, id: &str) -> Option<Arc<Live>> {
        let live = lock(&self.0).get(user).cloned();
        live.filter(|l| l.id == id && l.profile == profile)
    }
}

/// Everything a run needs once its call is over.
struct Engine {
    hub: Arc<Hub>,
    uploads: Arc<Uploads>,
    ctx: Ctx,
    conn_id: String,
    conn: Arc<ApiConn>,
    store: Arc<Store>,
    live: Arc<Live>,
    settings: ApiRunSettings,
    requests: Vec<ApiItemDraft>,
    rows: Vec<Arc<Row>>,
    write: bool,
    budget: Arc<Budget>,
    carried: Arc<Mutex<Carried>>,
    answers: Arc<Answers>,
    /// The spec of a contract run.
    spec: Option<Arc<serde_json::Value>>,
}

type End = (ApiRunState, Option<String>);

impl Engine {
    async fn run(self, mut listed: Listed) {
        let end = tokio::select! {
            biased;
            () = self.live.cancel.cancelled() => (ApiRunState::Cancelled, None),
            () = self.hub.finishing().stopping().cancelled() => (ApiRunState::Interrupted, None),
            () = tokio::time::sleep(MAX_TIME) => {
                (ApiRunState::Limit, Some("a run lasts at most one hour".to_owned()))
            }
            end = self.iterations() => end,
        };
        listed.ended = Some(self.end(end).await);
    }

    async fn iterations(&self) -> End {
        // After the endpoints a contract run left out.
        let first = u32::try_from(lock(&self.live.book).results.rows.len()).unwrap_or(0);
        let mut n = first;
        let empty = Arc::new(Row::new());
        for iteration in 0..self.settings.iterations {
            let row = match self.rows.len() {
                0 => &empty,
                // More iterations than rows: the last row again, as Postman does.
                len => &self.rows[(iteration as usize).min(len - 1)],
            };
            let mut at = 0;
            while let Some(draft) = self.requests.get(at) {
                if n > first && self.settings.delay_ms > 0 {
                    tokio::time::sleep(Duration::from_millis(self.settings.delay_ms)).await;
                }
                if let Err(why) = self.budget.take().await {
                    return (ApiRunState::Limit, Some(why));
                }
                let method = draft.method.clone().unwrap_or_default();
                let target = match self.access(&method).await {
                    Ok(target) => target,
                    Err(why) => return (ApiRunState::AccessLost, Some(why)),
                };
                let (failed, next) = self.one(n, iteration, row, draft, target).await;
                n += 1;
                if failed && self.settings.stop_on_failure {
                    return (ApiRunState::StoppedAtFailure, None);
                }
                at = match next {
                    None => at + 1,
                    Some(at) => at,
                };
            }
        }
        (ApiRunState::Done, None)
    }

    /// The person may still use the API and send `method`; recorded in the audit log before the
    /// request leaves.
    async fn access(&self, method: &str) -> Result<security_types::TargetRef, String> {
        let profile = self.conn.profile_id.clone();
        let (_, target, _) = self
            .hub
            .connect_profile_via::<ConnectApiProfile>(&self.ctx, TOOL, profile)
            .await
            .map_err(|e| e.message)?;
        self.ctx
            .authorize(Some(&target), risk_of(method))
            .await
            .map_err(|e| e.to_string())?;
        Ok(target)
    }

    /// Sends one request; whether it failed, and where a script goes on (past the last request
    /// for the end of the iteration).
    async fn one(
        &self,
        n: u32,
        iteration: u32,
        row: &Arc<Row>,
        draft: &ApiItemDraft,
        target: security_types::TargetRef,
    ) -> (bool, Option<usize>) {
        let method = draft.method.clone().unwrap_or_default();
        let part = RunSend {
            run_id: self.live.id.clone(),
            iteration,
            iterations: self.settings.iterations,
            row: Arc::clone(row),
            budget: Arc::clone(&self.budget),
            keep_bodies: self.settings.keep_bodies,
            contract: self.spec.is_some(),
            carried: Arc::clone(&self.carried),
            left: Mutex::default(),
        };
        let input = ApiSendInput {
            conn_id: self.conn_id.clone(),
            environment: self.settings.environment.clone(),
            request: draft.clone(),
            timeout_ms: None,
            protected_confirmed: None,
            answers: Some((*self.answers).clone()),
            accepted_references: None,
        };
        let mut notes = vec![
            ("run", self.live.id.clone()),
            ("environment", self.settings.environment.clone()),
        ];
        // Boxed: a send is a large future, and this one lives as long as the run.
        let sent = Box::pin(send_noted(
            &self.hub,
            &self.uploads,
            &self.ctx,
            Arc::clone(&self.conn),
            input,
            self.write,
            Some(&part),
            None,
            &mut notes,
        ))
        .await
        .map_err(|e| {
            e.details
                .unwrap_or_else(|| ToolError::new(ToolErrorKind::Remote, TOOL, e.message))
        });
        self.hub.audit_event(&crate::audit::Event::ApiRun {
            principal: self.ctx.principal().clone(),
            target: Some(target),
            parent: self.ctx.correlation_id().to_owned(),
            end: false,
            risk: risk_of(&method),
            fields: notes,
            // Never the message: it can hold what was typed or answered.
            error: sent.as_ref().err().map(|e| format!("{:?}", e.kind)),
        });
        // Its answer goes on, and a run waits for whole ones (DOC-41 §3.4): dropped here.
        let sent = sent.and_then(|(out, streamed)| match streamed {
            None => Ok(out),
            Some(_) => {
                let why = "its answer is a stream of events: open it by itself".to_owned();
                lock(&part.left).skipped = Some(why.clone());
                Err(ToolError::new(ToolErrorKind::Conflict, TOOL, why))
            }
        });
        let mut left = part
            .left
            .into_inner()
            .unwrap_or_else(PoisonError::into_inner);
        let next = left.next.take();
        let hide = lock(&self.carried).hide.clone();
        let base = ApiRunRow::new(n, iteration, draft, self.spec.is_some());
        let seen = self.spec.as_ref().is_some_and(|spec| {
            let answered = sent.as_ref().ok();
            // After a redirect another endpoint answered.
            let answered = answered.filter(|o| o.timeline.redirects.is_empty());
            answered.is_some_and(|o| check::declares(spec, &base.request, o.status))
        });
        let data = (!row.is_empty()).then(|| masked(row, &hide));
        let (mut row, detail) = row_of(base, sent, left, &hide);
        // One that got no answer has its data too.
        let detail = match (detail, data) {
            (Some(detail), data) => Some(ApiRunDetail { data, ..detail }),
            (None, Some(data)) => Some(ApiRunDetail {
                data: Some(data),
                ..ApiRunDetail::default()
            }),
            (None, None) => None,
        };
        let next = next.map(|name| match name {
            None => self.requests.len(),
            Some(name) => {
                let is = |r: &ApiItemDraft| r.name == name || r.id.as_ref() == Some(&name);
                self.requests.iter().position(is).unwrap_or_else(|| {
                    row.outcome = ApiRunOutcome::Failed;
                    let name = clip(&mask(&name, &hide), 200);
                    row.error = Some(format!("setNextRequest: no request {name:?} in this run"));
                    self.requests.len()
                })
            }
        });
        let failed = row.outcome == ApiRunOutcome::Failed;
        {
            let mut book = lock(&self.live.book);
            book.run.sends = self.budget.sends();
            if let Some(contract) = book.run.contract.as_mut().filter(|_| seen) {
                contract.statuses_seen += 1;
            }
            book.add(row, detail, MAX_RESULTS);
        }
        self.live.moved.send_modify(|n| *n += 1);
        (failed, next)
    }

    /// Keeps the run and records its end; the run as it ended.
    async fn end(&self, (state, why): End) -> ApiRun {
        // Access lost: nothing more of the person's is written for the API.
        let keep = self.settings.keep_variables && state != ApiRunState::AccessLost;
        let changed = std::mem::take(&mut lock(&self.carried).changed);
        let user = self.ctx.principal().id.clone();
        let mut not_kept = None;
        if keep {
            let env = &self.settings.environment;
            let (names, error) =
                keep_changed(&self.store, &self.conn.profile_id, &user, env, changed).await;
            not_kept = error.map(|e| format!("{}: {}", names.join(", "), e.message));
        }
        let (run, results) = {
            let book = lock(&self.live.book);
            let run = ApiRun {
                sends: self.budget.sends(),
                state,
                why,
                not_kept,
                ended_at: Some(now()),
                ..book.run.clone()
            };
            (run, serde_json::to_vec(&book.results))
        };
        let without = ApiRun {
            without_results: true,
            ..run.clone()
        };
        let (store, profile, id) = (
            Arc::clone(&self.store),
            self.conn.profile_id.clone(),
            run.id.clone(),
        );
        let bytes = |r: &ApiRun| serde_json::to_vec(r).unwrap_or_default();
        let (row, bare) = (bytes(&run), bytes(&without));
        let kept = blocking(move || {
            let results = results.unwrap_or_default();
            store
                .end_api_run(&profile, &user, &id, &row, &bare, &results)
                .map_err(mine_error)
        })
        .await;
        let mut fields = vec![
            ("run", run.id.clone()),
            ("profile", self.conn.profile_id.clone()),
            ("environment", self.settings.environment.clone()),
            ("state", format!("{:?}", run.state)),
        ];
        for (name, n) in [
            ("sends", run.sends),
            ("passed", run.passed),
            ("failed", run.failed),
            ("skipped", run.skipped),
        ] {
            fields.push((name, n.to_string()));
        }
        self.hub.audit_event(&crate::audit::Event::ApiRun {
            principal: self.ctx.principal().clone(),
            target: None,
            parent: self.ctx.correlation_id().to_owned(),
            end: true,
            risk: Risk::Read,
            fields,
            error: None,
        });
        match kept {
            Ok(KeptRun::All) => run,
            _ => without,
        }
    }
}

fn risk_of(method: &str) -> Risk {
    match build::READ_METHODS.contains(&method) {
        true => Risk::Read,
        false => Risk::Write,
    }
}

fn now() -> u64 {
    u64::try_from(super::cookies::now_ms()).unwrap_or(0)
}

fn invalid(field: &str, message: impl Into<String>) -> ToolError {
    ToolError::invalid(TOOL, field, message)
}

/// My requests `ids`, in that order.
fn chosen(
    store: &Store,
    profile: &str,
    user: &str,
    ids: &[String],
) -> Result<Vec<ApiItemDraft>, ToolError> {
    if ids.is_empty() || ids.len() > MAX_REQUESTS {
        return Err(invalid(
            "requests",
            format!("choose 1 to {MAX_REQUESTS} requests"),
        ));
    }
    let items = store.api_items(profile, user).map_err(mine_error)?;
    let items = requests::decode_all(&items).map_err(mine_error)?;
    ids.iter()
        .map(|id| {
            items
                .get(id)
                .filter(|i| i.kind == ApiItemKind::Request)
                .map(requests::draft_of)
                .ok_or_else(|| mine_error(MineError::NotFound(format!("no request {id}"))))
        })
        .collect()
}

// The procedures ---------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunIdInput {
    pub conn_id: String,
    pub run_id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunGetInput {
    pub conn_id: String,
    pub run_id: String,
    /// The rows from this one on; from the first when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub from: Option<u32>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunDetailInput {
    pub conn_id: String,
    pub run_id: String,
    /// [`ApiRunRow::n`].
    pub n: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiRunFormat {
    Json,
    Junit,
    Html,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunExportInput {
    pub conn_id: String,
    pub run_id: String,
    pub format: ApiRunFormat,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunDataInput {
    pub conn_id: String,
    pub data: ApiRunFile,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunDataPreview {
    pub rows: u32,
    /// The first five.
    #[ts(type = "Array<Record<string, unknown>>")]
    pub first: Vec<BTreeMap<String, serde_json::Value>>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiContractPlan {
    /// The spec's version.
    pub version: u64,
    /// Every endpoint, by path.
    pub endpoints: Vec<ApiContractEndpoint>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunStarted {
    pub run_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunList {
    /// The newest first.
    pub runs: Vec<ApiRun>,
}

/// A run and some of its rows.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRunPage {
    pub run: ApiRun,
    pub rows: Vec<ApiRunRow>,
    /// More rows follow these now.
    pub more: bool,
}

fn page(run: &ApiRun, rows: &[ApiRunRow], from: usize) -> ApiRunPage {
    let rows = rows.get(from..).unwrap_or_default();
    // A row can hold hundreds of tests: a page also ends at 1 MiB.
    let mut bytes = 0;
    let fit = rows.iter().take(PAGE).take_while(|r| {
        let first = bytes == 0;
        bytes += size(r);
        first || bytes <= 1024 * 1024
    });
    let shown: Vec<ApiRunRow> = fit.cloned().collect();
    ApiRunPage {
        run: run.clone(),
        more: shown.len() < rows.len(),
        rows: shown,
    }
}

/// A contract run made ready: the requests, the endpoints left out as rows, what it covers and
/// the spec.
struct Contract {
    requests: Vec<ApiItemDraft>,
    left_out: Vec<ApiRunRow>,
    covers: ApiRunContract,
    spec: Arc<serde_json::Value>,
}

/// Every endpoint of the API's current spec with its request, the spec, and its version.
fn planned(
    store: &Store,
    profile: &str,
    user: &str,
) -> Result<(Vec<contract::Planned>, Arc<serde_json::Value>, u64), ToolError> {
    let row = store.api_spec(profile).map_err(super::store_error)?;
    let version = row.and_then(|r| r.current).ok_or_else(|| {
        let message = "a contract run needs the API's spec, and there is no copy of it yet";
        ToolError::new(ToolErrorKind::Conflict, TOOL, message)
    })?;
    let spec = super::document_of(store, profile, version)?;
    let mine = store.api_items(profile, user).map_err(mine_error)?;
    let mine = requests::decode_all(&mine).map_err(mine_error)?;
    let samples = store.api_samples(profile).map_err(mine_error)?;
    let samples = super::samples::decode_samples(&samples).map_err(mine_error)?;
    let all = contract::plan(&spec, &mine, &samples);
    Ok((all, spec, version))
}

fn contracted(
    store: &Store,
    profile: &str,
    user: &str,
    keys: &[String],
) -> Result<Contract, ToolError> {
    let (all, spec, version) = planned(store, profile, user)?;
    let mut chosen: std::collections::HashSet<&str> = keys.iter().map(String::as_str).collect();
    let endpoints = u32::try_from(all.len()).unwrap_or(u32::MAX);
    let (mut requests, mut left_out) = (Vec::new(), Vec::<ApiRunRow>::new());
    for one in all {
        let ticked = chosen.remove(one.endpoint.key.as_str());
        let needs = one.endpoint.needs;
        if ticked && needs.is_empty() {
            requests.push(one.draft);
            continue;
        }
        let why = match needs.is_empty() {
            true => "not chosen".to_owned(),
            false => format!("needs a value for {}", needs.join(", ")),
        };
        let n = u32::try_from(left_out.len()).unwrap_or(u32::MAX);
        left_out.push(ApiRunRow {
            outcome: ApiRunOutcome::Skipped,
            error: Some(clip(&why, MAX_URL)),
            left_out: Some(ApiRunLeftOut { needs }),
            ..ApiRunRow::new(n, 0, &one.draft, true)
        });
    }
    if let Some(key) = chosen.into_iter().next() {
        return Err(invalid("requests", format!("the spec has no {key}")));
    }
    if requests.is_empty() {
        let message =
            "none of these endpoints can be sent: choose others, or give the values they need";
        return Err(invalid("requests", message));
    }
    Ok(Contract {
        requests,
        left_out,
        covers: ApiRunContract {
            version,
            endpoints,
            statuses: contract::statuses(&spec),
            statuses_seen: 0,
        },
        spec,
    })
}

fn decode<T: serde::de::DeserializeOwned>(row: &[u8]) -> Result<T, ToolError> {
    serde_json::from_slice(row).map_err(|e| super::store_error(format!("a run: {e}")))
}

async fn read_file(file: ApiRunFile) -> Result<(String, Vec<Row>), ToolError> {
    if file.text.len() > data::MAX_BYTES {
        let most = data::MAX_BYTES / (1024 * 1024);
        return Err(invalid("data", format!("the file is over {most} MiB")));
    }
    blocking(move || {
        let json = file.name.to_ascii_lowercase().ends_with(".json");
        let rows = data::rows(&file.text, json).map_err(|e| invalid("data", e))?;
        Ok((clip(&file.name, requests::MAX_NAME), rows))
    })
    .await
}

/// A kept run that says it runs, and does not: the server stopped under it.
fn settled(mut run: ApiRun) -> ApiRun {
    if run.state == ApiRunState::Running {
        run.state = ApiRunState::Interrupted;
        run.without_results = true;
    }
    run
}

/// `api.runs.*`: my runs of the API a connection opened.
pub struct ApiRunsApi {
    hub: Arc<Hub>,
    uploads: Arc<Uploads>,
    runs: Arc<Runs>,
}

impl ApiRunsApi {
    pub fn new(hub: Arc<Hub>, uploads: Arc<Uploads>) -> ApiRunsApi {
        ApiRunsApi {
            hub,
            uploads,
            runs: Arc::default(),
        }
    }

    async fn start(&self, ctx: Ctx, input: ApiRunInput, write: bool) -> ToolResult<ApiRunStarted> {
        let conn = conn(&self.hub, &ctx, &input.conn_id)?.value;
        let profile = conn.profile_id.clone();
        let store = store_of(&self.hub)?;
        let user = ctx.principal().id.clone();
        requests::check_text("name", &input.name, requests::MAX_NAME).map_err(mine_error)?;
        let delay_ms = input.delay_ms.unwrap_or(0);
        if delay_ms > MAX_DELAY_MS {
            return Err(invalid("delayMs", "at most 60 s between two requests").into());
        }
        let (api, _, _) = self
            .hub
            .connect_profile_via::<ConnectApiProfile>(&ctx, TOOL, profile.clone())
            .await?;
        if !api.environments.iter().any(|e| e.id == input.environment) {
            return Err(invalid("environment", "this API has no such environment").into());
        }
        let (file, rows) = match input.data {
            Some(file) => {
                let (name, rows) = read_file(file).await?;
                (Some(name), rows)
            }
            None => (None, Vec::new()),
        };
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        let iterations = input.iterations.unwrap_or(count(rows.len()).max(1));
        if !(1..=MAX_ITERATIONS).contains(&iterations) {
            return Err(invalid("iterations", format!("1 to {MAX_ITERATIONS}")).into());
        }
        let is_contract = input.contract == Some(true);
        if is_contract && (iterations > 1 || !rows.is_empty() || input.keep_variables) {
            let message =
                "a contract run sends each endpoint once, with no data file and no scripts";
            return Err(invalid("contract", message).into());
        }
        let (requests, contract) = {
            let (store, profile, user) = (Arc::clone(&store), profile.clone(), user.clone());
            let ids = input.requests.clone();
            blocking(move || match is_contract {
                false => Ok((chosen(&store, &profile, &user, &ids)?, None)),
                true => {
                    let mut contract = contracted(&store, &profile, &user, &ids)?;
                    Ok((std::mem::take(&mut contract.requests), Some(contract)))
                }
            })
            .await?
        };
        let writes = requests
            .iter()
            .find(|r| !build::READ_METHODS.contains(&r.method.as_deref().unwrap_or_default()));
        if let Some(r) = writes.filter(|_| !write) {
            let method = r.method.as_deref().unwrap_or_default();
            let message = format!("{} sends {method}: this run needs api.write", r.name);
            return Err(invalid("requests", message).into());
        }
        let answers = input.answers.unwrap_or_default();
        super::variables::check_answers(&answers).map_err(super::send::refused)?;
        let answers = Arc::new(answers);
        let known = Arc::clone(&answers);
        let accepted = input.accepted_references.unwrap_or_default();
        let environment = &input.environment;
        super::send::prepared(
            &self.hub,
            &ctx,
            &conn,
            environment,
            (&requests, is_contract),
            known,
            &accepted,
        )
        .await?;
        let settings = ApiRunSettings {
            environment: input.environment,
            name: input.name,
            folder: input.folder,
            requests: input.requests,
            iterations,
            data: file.map(|name| ApiRunData {
                name,
                rows: count(rows.len()),
            }),
            delay_ms,
            stop_on_failure: input.stop_on_failure,
            keep_bodies: input.keep_bodies,
            keep_variables: input.keep_variables,
        };
        let started_at = now();
        let run = ApiRun {
            id: history_id(started_at, &random_id()),
            settings: settings.clone(),
            contract: contract.as_ref().map(|c| c.covers.clone()),
            state: ApiRunState::Running,
            why: None,
            started_at,
            ended_at: None,
            passed: 0,
            failed: 0,
            skipped: 0,
            sends: 0,
            details_dropped: 0,
            without_results: false,
            not_kept: None,
        };
        let id = run.id.clone();
        let row = serde_json::to_vec(&run).unwrap_or_default();
        let mut book = Book::new(run);
        let spec = contract.map(|c| {
            for row in c.left_out {
                book.add(row, None, usize::MAX);
            }
            c.spec
        });
        let live = Arc::new(Live {
            id: id.clone(),
            profile: profile.clone(),
            cancel: CancellationToken::new(),
            book: Mutex::new(book),
            moved: watch::Sender::new(0),
        });
        {
            let mut all = lock(&self.runs.0);
            if all.contains_key(&user) {
                let message = "one of your runs goes on: wait for it to end, or stop it";
                return Err(ToolError::new(ToolErrorKind::Conflict, TOOL, message).into());
            }
            all.insert(user.clone(), Arc::clone(&live));
        }
        let listed = Listed {
            runs: Arc::clone(&self.runs),
            user: user.clone(),
            live: Arc::clone(&live),
            ended: None,
        };
        {
            let (store, profile, id) = (Arc::clone(&store), profile.clone(), id.clone());
            blocking(move || {
                store
                    .start_api_run(&profile, &user, &id, &row, started_at)
                    .map_err(mine_error)
            })
            .await?;
        }
        self.hub.audit_notes().add(
            &ctx,
            vec![
                ("tool", TOOL.to_owned()),
                ("profile", profile),
                ("run", id.clone()),
                ("environment", settings.environment.clone()),
                ("requests", requests.len().to_string()),
                ("iterations", iterations.to_string()),
            ],
        );
        let engine = Engine {
            hub: Arc::clone(&self.hub),
            uploads: Arc::clone(&self.uploads),
            ctx,
            conn_id: input.conn_id,
            conn,
            answers,
            store,
            live,
            settings,
            requests,
            rows: rows.into_iter().map(Arc::new).collect(),
            write,
            budget: Arc::new(Budget::new(PER_MINUTE, MAX_SENDS)),
            carried: Arc::default(),
            spec,
        };
        self.hub.finishing().spawn(engine.run(listed));
        Ok(ApiRunStarted { run_id: id })
    }

    /// Where my runs of a connection's API are kept.
    fn mine(&self, ctx: &Ctx, conn_id: &str) -> Result<(Arc<Store>, String, String), ToolError> {
        let profile = conn(&self.hub, ctx, conn_id)?.value.profile_id.clone();
        Ok((store_of(&self.hub)?, profile, ctx.principal().id.clone()))
    }

    /// One of my runs, going on or kept.
    async fn read<T: Send + 'static>(
        &self,
        ctx: &Ctx,
        conn_id: &str,
        id: &str,
        read: impl FnOnce(&ApiRun, &Results) -> Result<T, ToolError> + Send + 'static,
    ) -> Result<T, ToolError> {
        let (store, profile, user) = self.mine(ctx, conn_id)?;
        if let Some(live) = self.runs.of(&user, &profile, id) {
            let book = lock(&live.book);
            return read(&book.run, &book.results);
        }
        let id = id.to_owned();
        blocking(move || {
            let run = store
                .api_runs(&profile, &user, now())
                .map_err(mine_error)?
                .into_iter()
                .find(|(i, _)| *i == id)
                .ok_or_else(|| mine_error(MineError::NotFound(format!("no run {id}"))))?;
            let run = settled(decode(&run.1)?);
            let results = store
                .api_run_results(&profile, &user, &id)
                .map_err(mine_error)?;
            let results = results.map(|r| decode(&r)).transpose()?;
            read(&run, &results.unwrap_or_default())
        })
        .await
    }
}

#[rpc::router(namespace = "api.runs")]
impl ApiRunsApi {
    /// Starts a run of `GET`, `HEAD` and `OPTIONS` requests.
    #[rpc::mutation(name = "startRead", perm = "api.read", risk = Risk::Read, audit = "always", redact = ["data.text", "answers"])]
    async fn start_read(&self, ctx: Ctx, input: ApiRunInput) -> ToolResult<ApiRunStarted> {
        self.start(ctx, input, false).await
    }

    /// Starts a run of any requests; a protected environment still gets reads only.
    #[rpc::mutation(name = "startWrite", perm = "api.write", risk = Risk::Write, redact = ["data.text", "answers"])]
    async fn start_write(&self, ctx: Ctx, input: ApiRunInput) -> ToolResult<ApiRunStarted> {
        self.start(ctx, input, true).await
    }

    /// Reads a data file as a run would: how many rows, and the first five.
    #[rpc::query(name = "readData", perm = "api.read", risk = Risk::Read, redact = ["data.text"])]
    async fn read_data(&self, ctx: Ctx, input: ApiRunDataInput) -> ToolResult<ApiRunDataPreview> {
        conn(&self.hub, &ctx, &input.conn_id)?;
        let (_, rows) = read_file(input.data).await?;
        Ok(ApiRunDataPreview {
            rows: u32::try_from(rows.len()).unwrap_or(u32::MAX),
            first: rows.into_iter().take(5).collect(),
        })
    }

    /// What a contract run would send to each endpoint, from where, and what is missing.
    #[rpc::query(name = "contractPlan", perm = "api.read", risk = Risk::Read)]
    async fn contract_plan(
        &self,
        ctx: Ctx,
        input: super::ApiConnIdInput,
    ) -> ToolResult<ApiContractPlan> {
        let (store, profile, user) = self.mine(&ctx, &input.conn_id)?;
        Ok(blocking(move || {
            let (all, _, version) = planned(&store, &profile, &user)?;
            Ok(ApiContractPlan {
                version,
                endpoints: all.into_iter().map(|p| p.endpoint).collect(),
            })
        })
        .await?)
    }

    /// The run as it goes: its rows from the first, then the new ones, until it ended.
    #[rpc::subscription(perm = "api.read", risk = Risk::Read)]
    async fn watch(
        &self,
        ctx: Ctx,
        input: ApiRunIdInput,
        events: EventSink<ApiRunPage>,
    ) -> ToolResult<()> {
        let (_, profile, user) = self.mine(&ctx, &input.conn_id)?;
        let live = self.runs.of(&user, &profile, &input.run_id);
        let mut moved = live.as_ref().map(|l| l.moved.subscribe());
        let mut from = 0;
        loop {
            if let Some(moved) = &mut moved {
                moved.borrow_and_update();
            }
            let event = match &live {
                Some(live) => {
                    let book = lock(&live.book);
                    page(&book.run, &book.results.rows, from)
                }
                None => {
                    self.read(&ctx, &input.conn_id, &input.run_id, move |run, results| {
                        Ok(page(run, &results.rows, from))
                    })
                    .await?
                }
            };
            from += event.rows.len();
            let (more, ended) = (event.more, event.run.state != ApiRunState::Running);
            events.send(&event).await?;
            if more {
                continue;
            }
            let Some(moved) = moved.as_mut().filter(|_| !ended) else {
                return Ok(());
            };
            tokio::select! {
                biased;
                () = ctx.cancelled() => return Ok(()),
                // The run's task is gone when this fails; the book has how it ended.
                _ = moved.changed() => tokio::time::sleep(EVERY).await,
            }
        }
    }

    /// My runs of the API, the newest first.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: super::ApiConnIdInput) -> ToolResult<ApiRunList> {
        let (store, profile, user) = self.mine(&ctx, &input.conn_id)?;
        let live = lock(&self.runs.0).get(&user).cloned();
        let going = live.map(|l| lock(&l.book).run.clone());
        Ok(blocking(move || {
            let rows = store.api_runs(&profile, &user, now()).map_err(mine_error)?;
            let runs = rows
                .into_iter()
                .map(|(id, row)| match &going {
                    Some(run) if run.id == id => Ok(run.clone()),
                    _ => decode(&row).map(settled),
                })
                .collect::<Result<_, _>>()?;
            Ok(ApiRunList { runs })
        })
        .await?)
    }

    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: ApiRunGetInput) -> ToolResult<ApiRunPage> {
        let from = input.from.unwrap_or(0) as usize;
        Ok(self
            .read(&ctx, &input.conn_id, &input.run_id, move |run, results| {
                Ok(page(run, &results.rows, from))
            })
            .await?)
    }

    /// One request of a run as it was sent, with its console.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn detail(&self, ctx: Ctx, input: ApiRunDetailInput) -> ToolResult<ApiRunDetail> {
        let n = input.n;
        Ok(self
            .read(&ctx, &input.conn_id, &input.run_id, move |_, results| {
                results.details.get(&n).cloned().ok_or_else(|| {
                    mine_error(MineError::NotFound(
                        "the details of this request were not kept".to_owned(),
                    ))
                })
            })
            .await?)
    }

    /// A run's results as a file, masked as they are kept.
    #[rpc::query(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn export(&self, ctx: Ctx, input: ApiRunExportInput) -> ToolResult<ApiExportFile> {
        let format = input.format;
        let (name, bytes) = self
            .read(&ctx, &input.conn_id, &input.run_id, move |run, results| {
                Ok(export::file(run, results, format))
            })
            .await?;
        let conn = conn(&self.hub, &ctx, &input.conn_id)?.value;
        let bytes = Arc::new(bytes);
        let total = bytes.len();
        Ok(ApiExportFile {
            name,
            total: total as u64,
            base64: BASE64.encode(&bytes[..total.min(INLINE_BYTES)]),
            response_id: (total > INLINE_BYTES).then(|| conn.responses.keep(Arc::clone(&bytes))),
        })
    }

    /// Stops my run; what it did so far is kept.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn cancel(&self, ctx: Ctx, input: ApiRunIdInput) -> ToolResult<Empty> {
        let (_, profile, user) = self.mine(&ctx, &input.conn_id)?;
        if let Some(live) = self.runs.of(&user, &profile, &input.run_id) {
            live.cancel.cancel();
        }
        Ok(Empty {})
    }

    /// Deletes one of my runs with its results.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn delete(&self, ctx: Ctx, input: ApiRunIdInput) -> ToolResult<Empty> {
        let (store, profile, user) = self.mine(&ctx, &input.conn_id)?;
        if self.runs.of(&user, &profile, &input.run_id).is_some() {
            let message = "this run goes on: stop it first";
            return Err(ToolError::new(ToolErrorKind::Conflict, TOOL, message).into());
        }
        Ok(blocking(move || {
            store
                .delete_api_run(&profile, &user, &input.run_id)
                .map_err(mine_error)?;
            Ok(Empty {})
        })
        .await?)
    }
}
