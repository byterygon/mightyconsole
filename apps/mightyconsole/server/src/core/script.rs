//! JavaScript in a sandbox, in a child process (DOC-39 §3, TSK-404).
//!
//! The server starts itself again as `mightyconsole-server script-worker` for each send, with an
//! empty environment and the root as its directory. The worker runs every script in a fresh
//! instance of one WebAssembly module (QuickJS-NG, `script-engine/`), which can call four
//! functions and nothing else: write a message, read an answer, the time, and random bytes. A
//! fault in the engine stays inside the module's memory.
//!
//! The worker opens no connection. A script's request is a [`Message::Send`] that the server
//! checks and sends itself. Everything the worker writes is untrusted: the limits of §3.4 are
//! counted here, on the server's side ([`ScriptWorker`]), except the computing time and the
//! memory of one script, which the sandbox ends with a named error. The deadline of the whole send
//! ends a worker that does not keep to its own limits.
//!
//! On the wire a line is one JSON value: `Order` to the worker, `Said` from it.

use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::process::Stdio;
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, ChildStdout};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use tokio::time::Instant;
use ts_rs::TS;
use wasmi::{
    Caller, Engine, Instance, Linker, Memory, Module, Store, StoreLimits, StoreLimitsBuilder,
};

/// The argument that makes the binary a script worker.
pub const WORKER_ARG: &str = "script-worker";

/// One script's source.
pub const MAX_SOURCE_BYTES: usize = 256 * 1024;
/// Computing time of one script; waiting for the answer to a request does not count.
pub const SCRIPT_TIME: Duration = Duration::from_secs(5);
/// All scripts of a send, with the requests they make.
pub const SEND_TIME: Duration = Duration::from_secs(60);
/// The sandbox's memory. The engine's own limit is 112 MiB (`guest.c`).
pub const MAX_MEMORY_BYTES: usize = 128 * 1024 * 1024;
/// `pm.sendRequest` in one send.
pub const MAX_SENDS: usize = 20;
/// The console of one send.
pub const MAX_LOG_LINES: usize = 500;
pub const MAX_LOG_BYTES: usize = 256 * 1024;
/// The tests of one send.
pub const MAX_TESTS: usize = 500;
/// Workers at a time, on the server and for one person.
pub const MAX_WORKERS: usize = 4;
pub const MAX_WORKERS_PER_PERSON: usize = 2;

/// The names and errors of those tests.
pub const MAX_TEST_BYTES: usize = 256 * 1024;
/// The message of the error a script ended with; the rest is cut.
pub const MAX_ERROR_CHARS: usize = 4096;

/// The longest line the server takes from a worker: a request body of 1 MiB, escaped twice.
const MAX_LINE_BYTES: u64 = 8 * 1024 * 1024;
/// The worker process on Linux: the sandbox, a copy of it while it grows, and the lines.
const PROCESS_MEMORY_BYTES: u64 = 512 * 1024 * 1024;

static ENGINE_WASM: &[u8] = include_bytes!("../../script-engine/engine.wasm");
/// Its memory with `library.js` loaded, zstd (build.rs).
static IMAGE: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/script.img"));

/// One script to run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Script {
    pub source: String,
    /// What `pm` is made from, as JSON text (`script-lib/src/pm.js` lists the fields).
    pub input: String,
}

/// What `pm` tells the server, as JSON text through `host.write`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Message {
    /// Send this request; the script waits for the answer in `host.read`.
    Send {
        request: Value,
    },
    /// `pm.cookies.jar()`.
    Cookies(CookieCall),
    /// The value of a `{{$name}}`.
    Dynamic {
        name: String,
    },
    /// A PAC file looks up a name (DOC-23 §4.7).
    Resolve {
        name: String,
    },
    /// A timer: go on after this time.
    Wait {
        ms: f64,
    },
    Log(LogLine),
    /// Empties the console.
    Clear {},
    Test(TestResult),
    /// Sets or removes a variable; the script waits for the server's yes.
    Set(Change),
    /// The request as the script left it, and what to do next.
    Done {
        result: Value,
    },
}

/// What a script asks and waits for.
#[derive(Debug, Clone, PartialEq)]
pub enum Ask {
    Send(Value),
    Cookies(CookieCall),
    Dynamic(String),
    Resolve(String),
    Set(Change),
}

/// A variable a script changes: kept as it comes, so what a script set before it failed stays
/// (DOC-39 §13, question 5).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Change {
    pub scope: Scope,
    pub name: String,
    /// None removes it; text, a number, true or false, or JSON.
    pub value: Option<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Scope {
    /// Of the active environment.
    Environment,
    /// Of every environment.
    Collection,
    /// Of all the person's APIs.
    Global,
    /// Of this send only.
    Local,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CookieCall {
    pub action: CookieAction,
    pub url: String,
    pub args: Vec<Value>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CookieAction {
    Get,
    GetAll,
    Set,
    Unset,
    Clear,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogLine {
    pub level: LogLevel,
    pub text: String,
    #[serde(default)]
    pub line: Option<u32>,
    /// Which run of the send wrote it, from 0, and after how many requests of its scripts.
    #[serde(skip)]
    pub run: usize,
    #[serde(skip)]
    pub sends: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "ApiLogLevel")]
#[schemars(rename = "ApiLogLevel")]
pub enum LogLevel {
    Debug,
    Log,
    Info,
    Warn,
    Error,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TestResult {
    pub name: String,
    pub outcome: TestOutcome,
    /// Why it failed.
    #[serde(default)]
    pub error: Option<String>,
    #[serde(default)]
    pub line: Option<u32>,
    #[serde(skip)]
    pub run: usize,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "ApiTestOutcome")]
#[schemars(rename = "ApiTestOutcome")]
pub enum TestOutcome {
    Passed,
    Failed,
    Skipped,
}

/// Why a script did not finish.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScriptError {
    pub kind: ScriptErrorKind,
    pub message: String,
    /// The script's line, from 1.
    pub line: Option<u32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScriptErrorKind {
    /// It threw, or it is not JavaScript.
    Threw,
    /// [`SCRIPT_TIME`] or [`SEND_TIME`] passed.
    TimedOut,
    Memory,
    /// It recursed too deeply.
    Stack,
    TooLarge,
    /// Every worker stayed busy.
    Busy,
    /// The worker or the sandbox failed; the script may be right.
    Worker,
}

impl ScriptError {
    fn new(kind: ScriptErrorKind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            line: None,
        }
    }

    fn worker(why: impl std::fmt::Display) -> Self {
        Self::new(
            ScriptErrorKind::Worker,
            format!("the script worker failed: {why}"),
        )
    }
}

/// A line to the worker.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Order {
    /// The script, and the milliseconds it may compute.
    Run(Script, f64),
    Answer(String),
}

/// A line from the worker.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Said {
    Message(String),
    Finished,
    Failed(ScriptError),
}

// The server's side ----------------------------------------------------------------------------

/// The places for workers ([`MAX_WORKERS`], [`MAX_WORKERS_PER_PERSON`]).
pub struct ScriptWorkers {
    all: Arc<Semaphore>,
    people: Mutex<HashMap<String, Arc<Semaphore>>>,
}

static WORKERS: LazyLock<ScriptWorkers> = LazyLock::new(ScriptWorkers::new);

/// The server's places.
pub fn workers() -> &'static ScriptWorkers {
    &WORKERS
}

impl Default for ScriptWorkers {
    fn default() -> Self {
        Self::new()
    }
}

impl ScriptWorkers {
    pub fn new() -> Self {
        Self {
            all: Arc::new(Semaphore::new(MAX_WORKERS)),
            people: Mutex::default(),
        }
    }

    /// Starts a worker for the scripts before or after one send of `person`, waiting for a place
    /// as long as the send's scripts have time left. Dropping it kills the process.
    pub async fn start(
        &self,
        person: &str,
        tally: &mut Tally,
    ) -> Result<ScriptWorker, ScriptError> {
        let from = Instant::now();
        let started = self.start_until(person, from + tally.left).await;
        tally.left = tally.left.saturating_sub(from.elapsed());
        started
    }

    async fn start_until(
        &self,
        person: &str,
        deadline: Instant,
    ) -> Result<ScriptWorker, ScriptError> {
        // The person's place first: someone who waits for their own scripts holds no place of the
        // server's.
        let theirs = {
            let mut people = self.people.lock().unwrap_or_else(PoisonError::into_inner);
            people.retain(|_, places| Arc::strong_count(places) > 1);
            people
                .entry(person.to_owned())
                .or_insert_with(|| Arc::new(Semaphore::new(MAX_WORKERS_PER_PERSON)))
                .clone()
        };
        let places = tokio::time::timeout_at(deadline, async {
            Ok::<_, tokio::sync::AcquireError>([
                theirs.acquire_owned().await?,
                self.all.clone().acquire_owned().await?,
            ])
        })
        .await
        .map_err(|_| {
            ScriptError::new(
                ScriptErrorKind::Busy,
                "the server is busy with other scripts; try again in a moment",
            )
        })?
        .map_err(ScriptError::worker)?;

        let child = super::jq::worker_program()
            .and_then(|program| {
                tokio::process::Command::new(program)
                    .arg(WORKER_ARG)
                    .env_clear()
                    .current_dir(
                        std::env::temp_dir()
                            .ancestors()
                            .last()
                            .unwrap_or(std::path::Path::new("/")),
                    )
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::null())
                    .kill_on_drop(true)
                    .spawn()
            })
            .map_err(|e| ScriptError::worker(format!("cannot start it: {e}")))?;
        Ok(ScriptWorker::new(child, places))
    }
}

/// What the scripts of one send used and said, over its workers.
pub struct Tally {
    /// Of [`SEND_TIME`]. The request itself does not count.
    left: Duration,
    /// What `left` began with.
    whole: Duration,
    /// Computing time of one script.
    compute: Duration,
    /// Of one script's source.
    max_source: usize,
    /// Scripts run.
    pub runs: usize,
    sends: usize,
    log_bytes: usize,
    test_bytes: usize,
    /// What the scripts logged, up to [`MAX_LOG_LINES`] and [`MAX_LOG_BYTES`].
    pub log: Vec<LogLine>,
    /// Later lines were dropped.
    pub log_cut: bool,
    /// The requests made before the console was last emptied.
    pub cleared: usize,
    /// What the scripts tested, up to [`MAX_TESTS`] and [`MAX_TEST_BYTES`].
    pub tests: Vec<TestResult>,
    pub tests_cut: bool,
}

impl Default for Tally {
    fn default() -> Self {
        Self {
            left: SEND_TIME,
            whole: SEND_TIME,
            compute: SCRIPT_TIME,
            max_source: MAX_SOURCE_BYTES,
            runs: 0,
            sends: 0,
            log_bytes: 0,
            test_bytes: 0,
            log: Vec::new(),
            log_cut: false,
            cleared: 0,
            tests: Vec::new(),
            tests_cut: false,
        }
    }
}

impl Tally {
    /// For one script of up to `max_source` bytes that has `left` to finish, and may compute all of it.
    pub fn within(left: Duration, max_source: usize) -> Tally {
        Tally {
            left,
            whole: left,
            compute: left,
            max_source,
            ..Tally::default()
        }
    }

    fn log(&mut self, line: LogLine) {
        let bytes = self.log_bytes + line.text.len();
        if self.log_cut || self.log.len() == MAX_LOG_LINES || bytes > MAX_LOG_BYTES {
            self.log_cut = true;
            return;
        }
        self.log_bytes = bytes;
        self.log.push(LogLine {
            run: self.runs - 1,
            sends: self.sends,
            ..line
        });
    }

    fn test(&mut self, test: TestResult) {
        let bytes = self.test_bytes + test.name.len() + test.error.as_ref().map_or(0, String::len);
        if self.tests_cut || self.tests.len() == MAX_TESTS || bytes > MAX_TEST_BYTES {
            self.tests_cut = true;
            return;
        }
        self.test_bytes = bytes;
        self.tests.push(TestResult {
            run: self.runs - 1,
            ..test
        });
    }

    fn clear(&mut self) {
        self.log.clear();
        self.log_bytes = 0;
        self.log_cut = false;
        self.cleared = self.sends;
    }
}

/// A worker: the scripts before a send, or after it, run here one after another. It does not wait
/// through the send itself, so a slow API keeps no place from other people's scripts.
pub struct ScriptWorker {
    to: ChildStdin,
    from: BufReader<ChildStdout>,
    _child: Child,
    _places: [OwnedSemaphorePermit; 2],
    /// A run ended in the middle of the exchange: no other script may run here.
    broken: bool,
}

impl ScriptWorker {
    fn new(mut child: Child, places: [OwnedSemaphorePermit; 2]) -> Self {
        Self {
            to: child.stdin.take().expect("piped stdin"),
            from: BufReader::new(child.stdout.take().expect("piped stdout")),
            _child: child,
            _places: places,
            broken: false,
        }
    }

    /// Whether no other script can run here.
    pub fn is_broken(&self) -> bool {
        self.broken
    }

    /// Runs one script and returns the result it reported, if any. `ask` checks and does what the
    /// script asks for and returns its answer, or the reason it was refused; the script gets
    /// `{"answer": ...}` or `{"error": ...}`.
    pub async fn run<F>(
        &mut self,
        script: Script,
        tally: &mut Tally,
        mut ask: impl FnMut(Ask) -> F,
    ) -> Result<Option<Value>, ScriptError>
    where
        F: Future<Output = Result<Value, String>>,
    {
        if script.source.len() > tally.max_source {
            return Err(ScriptError::new(
                ScriptErrorKind::TooLarge,
                format!("a script is at most {} KiB", tally.max_source / 1024),
            ));
        }
        if self.broken {
            return Err(ScriptError::worker("an earlier script ended it"));
        }
        // Until this script's last line has been read.
        self.broken = true;
        tally.runs += 1;
        let from = Instant::now();
        let deadline = from + tally.left;
        let ended = tokio::time::timeout_at(deadline, self.exchange(script, tally, &mut ask)).await;
        tally.left = tally.left.saturating_sub(from.elapsed());
        let ended = ended.map_err(|_| {
            ScriptError::new(
                ScriptErrorKind::TimedOut,
                format!(
                    "the scripts of this send took more than {} s and were stopped",
                    tally.whole.as_secs()
                ),
            )
        })??;
        self.broken = false;
        ended
    }

    /// The outer error is the worker's; the inner result is the script's.
    async fn exchange<F>(
        &mut self,
        script: Script,
        tally: &mut Tally,
        ask: &mut impl FnMut(Ask) -> F,
    ) -> Result<Result<Option<Value>, ScriptError>, ScriptError>
    where
        F: Future<Output = Result<Value, String>>,
    {
        let compute = tally.compute.as_secs_f64() * 1000.0;
        self.order(&Order::Run(script, compute)).await?;
        let mut result = None;
        loop {
            let text = match self.next().await? {
                Said::Message(text) => text,
                Said::Finished => return Ok(Ok(result)),
                Said::Failed(mut error) => {
                    if let Some((at, _)) = error.message.char_indices().nth(MAX_ERROR_CHARS) {
                        error.message.truncate(at);
                        error.message.push('…');
                    }
                    return Ok(Err(error));
                }
            };
            match serde_json::from_str(&text) {
                Ok(Message::Log(line)) => tally.log(line),
                Ok(Message::Test(test)) => tally.test(test),
                Ok(Message::Done { result: value }) => result = Some(value),
                Ok(Message::Clear {}) => tally.clear(),
                Ok(Message::Send { request }) => {
                    tally.sends += 1;
                    let answer = if tally.sends > MAX_SENDS {
                        Err(format!("scripts may make {MAX_SENDS} requests in one send"))
                    } else {
                        ask(Ask::Send(request)).await
                    };
                    self.answer(answer).await?;
                }
                Ok(Message::Cookies(call)) => {
                    let answer = ask(Ask::Cookies(call)).await;
                    self.answer(answer).await?;
                }
                Ok(Message::Dynamic { name }) => {
                    let answer = ask(Ask::Dynamic(name)).await;
                    self.answer(answer).await?;
                }
                Ok(Message::Resolve { name }) => {
                    let answer = ask(Ask::Resolve(name)).await;
                    self.answer(answer).await?;
                }
                Ok(Message::Set(change)) => {
                    let answer = ask(Ask::Set(change)).await;
                    self.answer(answer).await?;
                }
                Ok(Message::Wait { ms }) => {
                    // The send's deadline ends a longer wait.
                    let longest = SEND_TIME.as_secs_f64() * 1000.0;
                    let time = Duration::from_secs_f64(ms.clamp(0.0, longest) / 1000.0);
                    tokio::time::sleep(time).await;
                    self.answer(Ok(Value::Null)).await?;
                }
                Err(_) => {
                    return Err(ScriptError::worker(
                        "it wrote something the server cannot read",
                    ));
                }
            }
        }
    }

    async fn answer(&mut self, answer: Result<Value, String>) -> Result<(), ScriptError> {
        let answer = match answer {
            Ok(answer) => serde_json::json!({ "answer": answer }),
            Err(error) => serde_json::json!({ "error": error }),
        };
        self.order(&Order::Answer(answer.to_string())).await
    }

    async fn order(&mut self, order: &Order) -> Result<(), ScriptError> {
        let mut line = serde_json::to_vec(order).map_err(ScriptError::worker)?;
        line.push(b'\n');
        self.to
            .write_all(&line)
            .await
            .map_err(ScriptError::worker)?;
        self.to.flush().await.map_err(ScriptError::worker)
    }

    async fn next(&mut self) -> Result<Said, ScriptError> {
        let mut line = Vec::new();
        (&mut self.from)
            .take(MAX_LINE_BYTES)
            .read_until(b'\n', &mut line)
            .await
            .map_err(ScriptError::worker)?;
        if line.last() != Some(&b'\n') {
            return Err(ScriptError::worker(if line.is_empty() {
                "it ended early"
            } else {
                "it wrote more than it is allowed to"
            }));
        }
        serde_json::from_slice(&line)
            .map_err(|_| ScriptError::worker("it wrote something the server cannot read"))
    }
}

// The worker's side ----------------------------------------------------------------------------

/// What `run` in `guest.c` returns.
const FINISHED: i32 = 0;
const THREW: i32 = 1;
const TIMED_OUT: i32 = 2;
const NEVER_SETTLED: i32 = 3;

/// The kinds of `host_write` in `guest.c`.
const MESSAGE: i32 = 0;
const ERROR_TEXT: i32 = 1;

/// The worker's main: limits itself where the OS allows it, then runs scripts from stdin until it
/// ends. Returns the process's exit code.
pub fn worker_main() -> u8 {
    if let Err(e) = super::jq::limit_self(PROCESS_MEMORY_BYTES, SEND_TIME.as_secs() + 2) {
        eprintln!("mightyconsole-server {WORKER_ARG}: cannot set its limits: {e}");
        return 2;
    }
    match serve(std::io::stdin().lock(), std::io::stdout().lock()) {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("mightyconsole-server {WORKER_ARG}: {e}");
            1
        }
    }
}

type Failure = Box<dyn std::error::Error>;

fn serve(input: impl BufRead + 'static, output: impl Write + 'static) -> Result<(), Failure> {
    let engine = Engine::default();
    let module = Module::new(&engine, ENGINE_WASM)?;
    let linker = linker(&engine)?;
    let image = zstd::decode_all(IMAGE)?;
    let mut pipe = Pipe {
        input: Box::new(input),
        output: Box::new(output),
    };
    while let Some(order) = pipe.order()? {
        let Order::Run(script, compute) = order else {
            return Err("an answer to nothing".into());
        };
        let mut store = Store::new(
            &engine,
            Host {
                limits: StoreLimitsBuilder::new()
                    .memory_size(MAX_MEMORY_BYTES)
                    .build(),
                pipe,
                started: std::time::Instant::now(),
                epoch: SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .unwrap_or_default(),
                answer: None,
                error: String::new(),
                stack: String::new(),
            },
        );
        store.limiter(|host| &mut host.limits);
        let ended = run(&mut store, &linker, &module, &image, &script, compute);
        let host = store.into_data();
        pipe = host.pipe;
        pipe.say(&match verdict(ended, host.error, &host.stack, compute) {
            None => Said::Finished,
            Some(error) => Said::Failed(error),
        })?;
    }
    Ok(())
}

/// Runs one script in a new instance of the module: nothing of an earlier script is left.
fn run(
    store: &mut Store<Host>,
    linker: &Linker<Host>,
    module: &Module,
    image: &[u8],
    script: &Script,
    compute: f64,
) -> Result<i32, wasmi::Error> {
    let instance = linker.instantiate_and_start(&mut *store, module)?;
    let memory = instance
        .get_memory(&*store, "memory")
        .ok_or_else(|| wasmi::Error::new("no memory"))?;
    let missing = image.len().saturating_sub(memory.data_size(&*store));
    memory
        .grow(&mut *store, missing.div_ceil(64 * 1024) as u64)
        .map_err(|e| wasmi::Error::new(e.to_string()))?;
    memory
        .write(&mut *store, 0, image)
        .map_err(|e| wasmi::Error::new(e.to_string()))?;
    let source = put(store, &instance, &script.source)?;
    let input = put(store, &instance, &script.input)?;
    instance
        .get_typed_func::<(u32, u32, u32, u32, f64), i32>(&*store, "run")?
        .call(
            store,
            (
                source,
                script.source.len() as u32,
                input,
                script.input.len() as u32,
                compute,
            ),
        )
}

/// Copies a text and a NUL into the module's memory.
fn put(store: &mut Store<Host>, instance: &Instance, text: &str) -> Result<u32, wasmi::Error> {
    let at = instance
        .get_typed_func::<u32, u32>(&*store, "alloc")?
        .call(&mut *store, text.len() as u32 + 1)?;
    if at == 0 {
        return Err(wasmi::Error::new("out of memory"));
    }
    let memory = instance
        .get_memory(&*store, "memory")
        .ok_or_else(|| wasmi::Error::new("no memory"))?;
    let mut bytes = Vec::with_capacity(text.len() + 1);
    bytes.extend_from_slice(text.as_bytes());
    bytes.push(0);
    memory
        .write(store, at as usize, &bytes)
        .map_err(|e| wasmi::Error::new(e.to_string()))?;
    Ok(at)
}

/// The error a run ended with.
fn verdict(
    ended: Result<i32, wasmi::Error>,
    message: String,
    stack: &str,
    compute: f64,
) -> Option<ScriptError> {
    let memory = || {
        ScriptError::new(
            ScriptErrorKind::Memory,
            format!(
                "the script needed more than {} MiB of memory and was stopped",
                MAX_MEMORY_BYTES / (1024 * 1024)
            ),
        )
    };
    let deep = || {
        ScriptError::new(
            ScriptErrorKind::Stack,
            "the script recursed too deeply and was stopped",
        )
    };
    let mut error = match ended {
        Ok(FINISHED) => return None,
        // The engine names these two itself.
        Ok(THREW) if message == "InternalError: out of memory" => memory(),
        Ok(THREW) if message == "RangeError: Maximum call stack size exceeded" => deep(),
        Ok(THREW) => ScriptError::new(
            ScriptErrorKind::Threw,
            if message.is_empty() {
                "the script failed without a message".to_owned()
            } else {
                message
            },
        ),
        Ok(TIMED_OUT) => ScriptError::new(
            ScriptErrorKind::TimedOut,
            format!(
                "the script computed for more than {} s and was stopped",
                compute / 1000.0
            ),
        ),
        Ok(NEVER_SETTLED) => ScriptError::new(
            ScriptErrorKind::Threw,
            "the script waits for something that never happens",
        ),
        Ok(code) => ScriptError::worker(format!("the sandbox returned {code}")),
        Err(e) if e.as_trap_code() == Some(wasmi::TrapCode::StackOverflow) => deep(),
        Err(e) if e.to_string() == "out of memory" => memory(),
        Err(e) => ScriptError::worker(e),
    };
    error.line = line_of(stack);
    Some(error)
}

/// The first line of the script that an error's stack names (`at f (script.js:3:5)`).
fn line_of(stack: &str) -> Option<u32> {
    let (_, rest) = stack.split_once("script.js:")?;
    rest.split(|c: char| !c.is_ascii_digit())
        .next()?
        .parse()
        .ok()
}

/// The worker's stdin and stdout.
struct Pipe {
    input: Box<dyn BufRead>,
    output: Box<dyn Write>,
}

impl Pipe {
    /// The server's next line; `None` when it has closed the pipe.
    fn order(&mut self) -> Result<Option<Order>, Failure> {
        let mut line = Vec::new();
        self.input.read_until(b'\n', &mut line)?;
        if line.is_empty() {
            return Ok(None);
        }
        Ok(Some(serde_json::from_slice(&line)?))
    }

    fn say(&mut self, said: &Said) -> Result<(), Failure> {
        serde_json::to_writer(&mut self.output, said)?;
        self.output.write_all(b"\n")?;
        Ok(self.output.flush()?)
    }
}

/// What the module's four functions work on.
struct Host {
    limits: StoreLimits,
    pipe: Pipe,
    started: std::time::Instant,
    epoch: Duration,
    /// The answer the script has not taken yet.
    answer: Option<String>,
    error: String,
    stack: String,
}

/// The four functions the module may call, and no other. The module's pointers are checked against
/// its memory by wasmi.
fn linker(engine: &Engine) -> Result<Linker<Host>, wasmi::Error> {
    fn failed(e: impl std::fmt::Display) -> wasmi::Error {
        wasmi::Error::new(e.to_string())
    }
    fn memory(caller: &Caller<'_, Host>) -> Result<Memory, wasmi::Error> {
        caller
            .get_export("memory")
            .and_then(wasmi::Extern::into_memory)
            .ok_or_else(|| failed("no memory"))
    }
    let mut linker = Linker::new(engine);
    linker.func_wrap(
        "host",
        "write",
        |mut caller: Caller<'_, Host>, kind: i32, at: u32, len: u32| -> Result<(), wasmi::Error> {
            let (bytes, host) = memory(&caller)?.data_and_store_mut(&mut caller);
            let text = bytes
                .get(at as usize..)
                .and_then(|b| b.get(..len as usize))
                .ok_or_else(|| failed("a text outside its memory"))?;
            let text = String::from_utf8_lossy(text).into_owned();
            match kind {
                MESSAGE => host.pipe.say(&Said::Message(text)).map_err(failed)?,
                ERROR_TEXT => host.error = text,
                _ => host.stack = text,
            }
            Ok(())
        },
    )?;
    linker.func_wrap(
        "host",
        "read",
        |mut caller: Caller<'_, Host>, at: u32, cap: u32| -> Result<u32, wasmi::Error> {
            let memory = memory(&caller)?;
            let host = caller.data_mut();
            let text = match host.answer.take() {
                Some(text) => text,
                None => match host.pipe.order().map_err(failed)? {
                    Some(Order::Answer(text)) => text,
                    _ => return Err(failed("no answer from the server")),
                },
            };
            let len = text.len() as u32;
            if len <= cap {
                memory
                    .write(&mut caller, at as usize, text.as_bytes())
                    .map_err(failed)?;
            } else {
                caller.data_mut().answer = Some(text);
            }
            Ok(len)
        },
    )?;
    linker.func_wrap("host", "now", |caller: Caller<'_, Host>| -> f64 {
        let host = caller.data();
        (host.epoch + host.started.elapsed()).as_secs_f64() * 1000.0
    })?;
    linker.func_wrap(
        "host",
        "random",
        |mut caller: Caller<'_, Host>, at: u32, len: u32| -> Result<(), wasmi::Error> {
            let memory = memory(&caller)?;
            let into = memory
                .data_mut(&mut caller)
                .get_mut(at as usize..)
                .and_then(|b| b.get_mut(..len as usize))
                .ok_or_else(|| failed("random bytes outside its memory"))?;
            getrandom::fill(into).map_err(failed)
        },
    )?;
    Ok(linker)
}

#[cfg(test)]
#[path = "script_pm_tests.rs"]
mod pm_tests;

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    pub(super) async fn refuse(_: Ask) -> Result<Value, String> {
        Err("no requests in this test".to_owned())
    }

    fn script(source: &str) -> Script {
        Script {
            source: source.to_owned(),
            input: json!({
                "event": "test",
                "request": { "method": "GET", "url": "/", "headers": [], "body": null },
                "scopes": {},
                "info": {},
            })
            .to_string(),
        }
    }

    /// A worker with what its scripts said.
    pub(super) struct Running(ScriptWorker, pub(super) Tally);

    impl Running {
        pub(super) async fn run<F>(
            &mut self,
            script: Script,
            ask: impl FnMut(Ask) -> F,
        ) -> Result<Option<Value>, ScriptError>
        where
            F: Future<Output = Result<Value, String>>,
        {
            self.0.run(script, &mut self.1, ask).await
        }
    }

    impl std::ops::Deref for Running {
        type Target = Tally;
        fn deref(&self) -> &Tally {
            &self.1
        }
    }

    /// The smoke check of a release writes this line itself (release/release.mts): change both.
    #[test]
    fn an_order_is_read_as_the_release_check_writes_it() {
        let line = r#"{"run":[{"source":"1","input":"{}"},5000]}"#;
        assert!(matches!(
            serde_json::from_str(line),
            Ok(Order::Run(_, compute)) if compute == 5000.0
        ));
    }

    async fn start_within(
        workers: &ScriptWorkers,
        person: &str,
        left: Duration,
    ) -> Result<Running, ScriptError> {
        let mut tally = Tally {
            left,
            ..Tally::default()
        };
        let worker = workers.start(person, &mut tally).await?;
        Ok(Running(worker, tally))
    }

    pub(super) async fn start() -> Running {
        start_within(&ScriptWorkers::new(), "ada", SEND_TIME)
            .await
            .unwrap()
    }

    /// Runs one script in a worker of its own and returns what it logged with `done(...)`.
    async fn value(source: &str) -> Result<Value, ScriptError> {
        let mut worker = start().await;
        let source =
            format!("const done = (value) => console.log(JSON.stringify(value)); {source}");
        worker.run(script(&source), refuse).await?;
        Ok(serde_json::from_str(&worker.log[0].text).unwrap())
    }

    #[tokio::test]
    async fn runaway_scripts_end_with_a_named_error_and_the_worker_goes_on() {
        let cases = [
            ("for (;;) {}", ScriptErrorKind::TimedOut),
            // It cannot catch its own end.
            (
                "for (;;) { try { for (;;) {} } catch {} finally { continue } }",
                ScriptErrorKind::TimedOut,
            ),
            (
                "/^(a+)+$/.test('a'.repeat(40) + 'b')",
                ScriptErrorKind::TimedOut,
            ),
            (
                "const all = []; for (;;) all.push(new Uint8Array(1e5))",
                ScriptErrorKind::Memory,
            ),
            ("new Uint8Array(200 * 1024 * 1024)", ScriptErrorKind::Memory),
            (
                "function f(n) { return f(n + 1) + 1 } f(0)",
                ScriptErrorKind::Stack,
            ),
            (
                "let a = []; for (let i = 0; i < 1e5; i++) a = [a]; JSON.stringify(a)",
                ScriptErrorKind::Stack,
            ),
        ];
        // Side by side, each in a worker of its own: three of them compute for SCRIPT_TIME.
        futures_util::future::join_all(cases.map(async |(source, kind)| {
            let mut worker = start().await;
            let error = worker.run(script(source), refuse).await.unwrap_err();
            assert_eq!(error.kind, kind, "{source}: {error:?}");
            assert!(worker.run(script("1 + 1"), refuse).await.is_ok());
        }))
        .await;
    }

    #[tokio::test]
    async fn the_deadline_of_the_send_ends_a_worker_that_waits() {
        let workers = ScriptWorkers::new();
        let mut worker = start_within(&workers, "ada", Duration::from_secs(3))
            .await
            .unwrap();
        let ask = script("await pm.sendRequest('/')");
        let error = worker
            .run(ask, |_| std::future::pending())
            .await
            .unwrap_err();
        assert_eq!(error.kind, ScriptErrorKind::TimedOut);
        // The answer never came, so the worker cannot take another script.
        let error = worker.run(script("1"), refuse).await.unwrap_err();
        assert_eq!(error.kind, ScriptErrorKind::Worker);
    }

    #[tokio::test]
    async fn a_script_finds_nothing_but_the_language() {
        // The language's own names in QuickJS-NG 0.19.0, and Postman's. A new name here is a new way
        // out to look at.
        let names = value("done(Object.getOwnPropertyNames(globalThis).sort().join(' '))")
            .await
            .unwrap();
        assert_eq!(names.as_str().unwrap(), GLOBALS);
        let imports: Vec<String> = Module::new(&Engine::default(), ENGINE_WASM)
            .unwrap()
            .imports()
            .map(|i| format!("{}.{}", i.module(), i.name()))
            .collect();
        assert_eq!(imports.len(), 4, "{imports:?}");
        for name in ["host.write", "host.read", "host.now", "host.random"] {
            assert!(imports.iter().any(|i| i == name), "{imports:?}");
        }
        let error = value("await import('fs')").await.unwrap_err();
        assert_eq!(error.kind, ScriptErrorKind::Threw);
    }

    const GLOBALS: &str = "AggregateError Array ArrayBuffer AsyncDisposableStack BigInt BigInt64Array \
        BigUint64Array Boolean Buffer CryptoJS DOMException DataView Date \
        DisposableStack Error EvalError FinalizationRegistry Float16Array Float32Array \
        Float64Array Function Infinity Int16Array Int32Array Int8Array InternalError \
        Iterator JSON Map Math NaN Number Object Promise Proxy RangeError ReferenceError \
        Reflect RegExp Set SharedArrayBuffer String SuppressedError Symbol SyntaxError \
        TypeError URIError Uint16Array Uint32Array Uint8Array Uint8ClampedArray WeakMap \
        WeakRef WeakSet _ atob btoa cheerio clearImmediate clearInterval clearTimeout \
        console crypto data decodeURI decodeURIComponent encodeURI encodeURIComponent \
        environment escape eval globalThis globals isFinite isNaN iteration parseFloat \
        parseInt performance pm postman queueMicrotask request require setImmediate \
        setInterval setTimeout tests tv4 undefined unescape xml2Json";

    #[tokio::test]
    async fn a_script_cannot_change_the_next_one() {
        let mut worker = start().await;
        let first = "Array.prototype.map = () => 'mine'; globalThis.left = 1; pm.expect = null; require('lodash').get = null";
        worker.run(script(first), refuse).await.unwrap();
        let second =
            "console.log(typeof left, [1].map((x) => x + 1)[0], typeof pm.expect, typeof _.get)";
        worker.run(script(second), refuse).await.unwrap();
        assert_eq!(worker.log[0].text, "undefined 2 function function");
    }

    #[tokio::test]
    async fn an_error_names_its_line() {
        for (source, message, line) in [
            ("let a = 1;\n\nthrow new Error('no')", "Error: no", Some(3)),
            ("const x = 1;\nconst y = ;", "SyntaxError", Some(2)),
            (
                "\nawait Promise.reject(new TypeError('late'))",
                "TypeError: late",
                Some(2),
            ),
            ("throw 'text'", "text", None),
            ("await new Promise(() => {})", "never happens", None),
        ] {
            let error = start().await.run(script(source), refuse).await.unwrap_err();
            assert_eq!(error.kind, ScriptErrorKind::Threw, "{source}");
            assert!(error.message.contains(message), "{source}: {error:?}");
            assert_eq!(error.line, line, "{source}: {error:?}");
        }
    }

    #[tokio::test]
    async fn requests_go_through_the_server_and_are_counted() {
        let mut worker = start().await;
        let source = "const out = [];
            for (let i = 0; i < 12; i++) {
              try { out.push((await pm.sendRequest('/' + i)).json()); }
              catch (error) { out.push(error.message); }
            }
            console.log(JSON.stringify(out))";
        let answer = async |ask: Ask| match ask {
            Ask::Send(request) if request["url"] == "/3" => Err("outside the base URL".to_owned()),
            Ask::Send(request) => Ok(json!({
                "code": 200, "status": "OK", "headers": [], "timeMs": 1, "size": 1,
                "body": json!({ "é\n": request["url"] }).to_string(),
            })),
            other => Err(format!("{other:?}")),
        };
        worker.run(script(source), answer).await.unwrap();
        // 12 were used: 8 are left for the next script of this send.
        worker.run(script(source), answer).await.unwrap();
        let out = |at: usize| serde_json::from_str::<Value>(&worker.log[at].text).unwrap();
        assert_eq!(out(0)[0], json!({ "é\n": "/0" }));
        assert_eq!(out(0)[3], "outside the base URL");
        assert!(out(1)[7].is_object());
        assert_eq!(out(1)[8], "scripts may make 20 requests in one send");
    }

    #[tokio::test]
    async fn the_console_and_the_tests_are_cut_at_their_limits() {
        let mut worker = start().await;
        let log = "for (let i = 0; i < 600; i++) console.info('a')";
        worker.run(script(log), refuse).await.unwrap();
        assert_eq!((worker.log.len(), worker.log_cut), (MAX_LOG_LINES, true));
        let test = "for (let i = 0; i < 501; i++) pm.test('a', () => {})";
        worker.run(script(test), refuse).await.unwrap();
        assert_eq!((worker.tests.len(), worker.tests_cut), (MAX_TESTS, true));
        let mut worker = start().await;
        let long = "for (let i = 0; i < 3; i++) console.log('a'.repeat(1e5))";
        worker.run(script(long), refuse).await.unwrap();
        assert_eq!((worker.log.len(), worker.log_cut), (2, true));
        let clear = "console.clear(); console.log('after')";
        worker.run(script(clear), refuse).await.unwrap();
        assert_eq!((worker.log.len(), worker.log_cut), (1, false));
        let long =
            "for (let i = 0; i < 3; i++) pm.test('a'.repeat(1e5), () => { throw 'b'.repeat(1e4) })";
        worker.run(script(long), refuse).await.unwrap();
        assert_eq!((worker.tests.len(), worker.tests_cut), (2, true));
        let error = worker
            .run(script("throw 'é'.repeat(1e6)"), refuse)
            .await
            .unwrap_err();
        assert_eq!(error.message.chars().count(), MAX_ERROR_CHARS + 1);
    }

    #[tokio::test]
    async fn a_script_that_is_too_long_is_refused() {
        let mut worker = start().await;
        let long = script(&" ".repeat(MAX_SOURCE_BYTES + 1));
        let error = worker.run(long, refuse).await.unwrap_err();
        assert_eq!(error.kind, ScriptErrorKind::TooLarge);
        assert!(worker.run(script("1"), refuse).await.is_ok());
    }

    /// A worker that was taken over writes what it likes.
    #[cfg(unix)]
    #[tokio::test]
    async fn what_the_server_cannot_read_ends_the_worker() {
        for line in [
            "nothing",
            r#"{"message":"nothing"}"#,
            r#"{"message":"{\"type\":\"exec\"}"}"#,
            r#"{"message":"{\"type\":\"clear\",\"more\":1}"}"#,
            "",
        ] {
            let child = tokio::process::Command::new("/bin/sh")
                .args(["-c", "read order; printf '%s\\n' \"$0\"; read order", line])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .kill_on_drop(true)
                .spawn()
                .unwrap();
            let places = Arc::new(Semaphore::new(2));
            let places = [
                places.clone().try_acquire_owned().unwrap(),
                places.try_acquire_owned().unwrap(),
            ];
            let mut worker = Running(ScriptWorker::new(child, places), Tally::default());
            for _ in 0..2 {
                let error = worker.run(script("1"), refuse).await.unwrap_err();
                assert_eq!(error.kind, ScriptErrorKind::Worker, "{line}");
            }
        }
    }

    #[tokio::test]
    async fn a_body_of_eight_mebibytes_fits_and_time_and_randomness_are_real() {
        let mut worker = start().await;
        let source =
            "console.log(JSON.stringify([pm.response.text().length, Date.now(), Math.random()]))";
        let mut script = script(source);
        let mut input: Value = serde_json::from_str(&script.input).unwrap();
        input["response"] = json!({
            "code": 200, "status": "OK", "headers": [], "timeMs": 1, "size": 1,
            "body": "\"".repeat(8 * 1024 * 1024),
        });
        script.input = input.to_string();
        worker.run(script.clone(), refuse).await.unwrap();
        worker.run(script, refuse).await.unwrap();
        let out = |at: usize| serde_json::from_str::<Value>(&worker.log[at].text).unwrap();
        let (a, b) = (out(0), out(1));
        assert_eq!(a[0], 8 * 1024 * 1024);
        let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
        assert!((now.as_millis() as f64 - a[1].as_f64().unwrap()).abs() < 60_000.0);
        assert_ne!(a[2], b[2]);
    }

    #[tokio::test]
    async fn one_person_has_two_places_and_the_server_four() {
        let workers = ScriptWorkers::new();
        let short = Duration::from_millis(200);
        let ada = [
            start_within(&workers, "ada", SEND_TIME).await,
            start_within(&workers, "ada", SEND_TIME).await,
        ];
        let error = start_within(&workers, "ada", short).await.err().unwrap();
        assert_eq!(error.kind, ScriptErrorKind::Busy);
        let _bob = [
            start_within(&workers, "bob", SEND_TIME).await,
            start_within(&workers, "bob", SEND_TIME).await,
        ];
        let error = start_within(&workers, "cy", short).await.err().unwrap();
        assert_eq!(error.kind, ScriptErrorKind::Busy);
        drop(ada);
        start_within(&workers, "cy", SEND_TIME).await.unwrap();
        // People with no worker are forgotten.
        assert!(workers.people.lock().unwrap().len() <= 2);
    }
}
