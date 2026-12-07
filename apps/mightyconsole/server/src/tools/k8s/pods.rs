//! A pod's logs and a terminal in one of its containers (Mightyconsole spec §8.3 Logs and
//! Terminal, §8.5 `k8s.pods.logs` and `k8s.pods.exec`, TSK-82 batch 2).
//!
//! Logs are the API server's `pods/log` with timestamps, read line by line: each line becomes a
//! `jsonl` [`PodLogLine`] with its timestamp split off, and a line over [`MAX_LINE`] bytes is cut
//! with a note. A container that has not started yet, and a previous container that does not
//! exist, are errors of their own so the UI can wait or say so ([`log_error`]).
//!
//! Exec is `pods/exec` over a WebSocket (kube's `ws` feature, through the same connector and TLS
//! as every other request): a TTY with stdin and stdout, the terminal's size on its own channel.
//! The output is a `bytes` stream as Docker's exec sends it (spec §2.5: the channel byte 1, then
//! raw bytes, sent at 64 KiB or 16 ms); the input comes through `term.*` on the terminal the
//! call opened. The audit log records the session's start, once the cluster opened it, as a
//! `terminal.start` event, and the call's end; both name the namespace, the pod, the container
//! and the command (Open question 80). `term.*` input is never recorded.

use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Ctx};
use futures_util::io::{AsyncBufRead, AsyncBufReadExt};
use k8s_openapi::api::core::v1::Pod;
use k8s_openapi::apimachinery::pkg::apis::meta::v1::Status;
use kube::api::{Api, AttachParams, TerminalSize};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::time::Instant;
use ts_rs::TS;

use super::TOOL;
use super::client::K8sClient;
use super::resources::segment;
use crate::audit::{Event, Note};
use crate::authz::targets::with_namespace;
use crate::core::{Hub, RemoteError, TermInput, ToolError, ToolErrorKind, ToolResult};

/// A log line longer than this is cut, with [`PodLogLine::cut`] set (spec §8.5).
pub const MAX_LINE: usize = 64 * 1024;

/// A `jsonl` chunk is sent at this size or [`COALESCE`] after its first line (spec §2.5).
const CHUNK_BYTES: usize = 256 * 1024;
const COALESCE: Duration = Duration::from_millis(50);

/// The remote code of a log request for a container that has not started yet.
pub const CONTAINER_WAITING: &str = "ContainerWaiting";
/// The remote code of a log request for a previous container that does not exist.
pub const NO_PREVIOUS_CONTAINER: &str = "NoPreviousContainer";

/// The most lines `tailLines` may ask for; the whole log is `tailLines` absent.
pub const MAX_TAIL: u32 = 1_000_000;

/// The terminal's output channel byte (spec §2.5): a TTY merges stdout and stderr.
pub const STDOUT: u8 = 1;
/// An exec chunk is sent at this size or [`EXEC_COALESCE`] after its first byte.
const EXEC_CHUNK: usize = 64 * 1024;
const EXEC_COALESCE: Duration = Duration::from_millis(16);
/// The largest terminal accepted.
pub const MAX_SIZE: u16 = 1000;
/// How long the exit status may lag the end of the output.
const STATUS_WAIT: Duration = Duration::from_secs(5);

/// The command when the call names none: bash when the image has it, else sh (spec §8.3).
pub const DEFAULT_CMD: [&str; 3] = [
    "/bin/sh",
    "-c",
    "command -v bash >/dev/null && exec bash || exec sh",
];

/// The input of `k8s.pods.logs`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PodLogsInput {
    pub conn_id: String,
    pub namespace: String,
    pub pod: String,
    pub container: String,
    /// Keep the stream open for new lines while the container runs.
    pub follow: bool,
    /// The container that ran before the last restart.
    pub previous: bool,
    /// The last lines only; the whole log when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub tail_lines: Option<u32>,
    /// Lines from this time on (RFC 3339), as after a lost connection.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub since_time: Option<String>,
    pub stream_id: String,
}

/// One line of the log.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PodLogLine {
    /// When the container wrote it (RFC 3339 with nanoseconds), empty when the line had none.
    pub ts: String,
    pub text: String,
    /// The line was longer than 64 KiB: the rest is not sent.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cut: Option<bool>,
}

/// How `k8s.pods.logs` ended.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PodLogsSummary {
    pub lines: u64,
    pub end_reason: String,
}

/// The input of `k8s.pods.exec`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PodExecInput {
    pub conn_id: String,
    pub namespace: String,
    pub pod: String,
    pub container: String,
    /// The command and its arguments; bash if the image has it, else sh, when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub command: Option<Vec<String>>,
    pub cols: u16,
    pub rows: u16,
    pub terminal_id: String,
}

/// How `k8s.pods.exec` ended.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PodExecSummary {
    /// The process's exit code, when the cluster reports one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub exit_code: Option<i64>,
    pub reason: String,
}

/// A log line as the API server sends it with `timestamps=true`: the time, a space, the text.
pub fn split_line(line: &[u8], cut: bool) -> PodLogLine {
    let line = line.strip_suffix(b"\r").unwrap_or(line);
    let text = String::from_utf8_lossy(line);
    let (ts, text) = match text.split_once(' ') {
        Some((ts, rest)) if is_timestamp(ts) => (ts.to_owned(), rest.to_owned()),
        _ => (String::new(), text.into_owned()),
    };
    PodLogLine {
        ts,
        text,
        cut: cut.then_some(true),
    }
}

/// `2026-12-06T10:41:51.208123456Z` or with an offset: digits and `-:.TZ+` only.
fn is_timestamp(s: &str) -> bool {
    s.len() >= 20
        && s.len() <= 40
        && s.as_bytes()[4] == b'-'
        && s.as_bytes()[10] == b'T'
        && s.bytes()
            .all(|b| b.is_ascii_digit() || b"-:.TZ+".contains(&b))
}

/// Lines of at most [`MAX_LINE`] bytes from `reader`: a longer line's rest is skipped.
pub struct Lines<R> {
    reader: R,
    line: Vec<u8>,
    cut: bool,
}

impl<R: AsyncBufRead + Unpin> Lines<R> {
    pub fn new(reader: R) -> Self {
        Lines {
            reader,
            line: Vec::new(),
            cut: false,
        }
    }

    /// The next line and whether it was cut; `None` at the end.
    pub async fn next(&mut self) -> std::io::Result<Option<(Vec<u8>, bool)>> {
        loop {
            let buf = self.reader.fill_buf().await?;
            if buf.is_empty() {
                if self.line.is_empty() && !self.cut {
                    return Ok(None);
                }
                return Ok(Some(self.take()));
            }
            let (part, used, done) = match buf.iter().position(|&b| b == b'\n') {
                Some(i) => (&buf[..i], i + 1, true),
                None => (buf, buf.len(), false),
            };
            let room = MAX_LINE - self.line.len();
            if part.len() > room {
                self.cut = true;
            }
            self.line.extend_from_slice(&part[..part.len().min(room)]);
            self.reader.consume_unpin(used);
            if done {
                return Ok(Some(self.take()));
            }
        }
    }

    fn take(&mut self) -> (Vec<u8>, bool) {
        let cut = std::mem::take(&mut self.cut);
        (std::mem::take(&mut self.line), cut)
    }
}

/// The API server's refusal of a log request, worded for the Logs tab: a container that has not
/// started yet is `Conflict` with the remote code [`CONTAINER_WAITING`] (the tab tries again every
/// 2 s), a previous container that does not exist `NotFound` with [`NO_PREVIOUS_CONTAINER`].
pub fn log_error(e: ToolError) -> ToolError {
    if e.kind != ToolErrorKind::Invalid {
        return e;
    }
    let marked = |kind: ToolErrorKind, code: &str, resource: &str| {
        let mut out = ToolError::new(kind, TOOL, e.message.clone()).with_remote(RemoteError {
            code: code.to_owned(),
            name: Some("400".into()),
            detail: None,
        });
        out.resource = Some(resource.to_owned());
        out
    };
    if e.message.contains("is waiting to start") {
        let mut out = marked(ToolErrorKind::Conflict, CONTAINER_WAITING, "container");
        out.retryable = true;
        return out;
    }
    if e.message.contains("previous terminated container") && e.message.contains("not found") {
        return marked(
            ToolErrorKind::NotFound,
            NO_PREVIOUS_CONTAINER,
            "previousContainer",
        );
    }
    e
}

/// `sinceTime` checked: RFC 3339 characters only.
fn since_time(value: Option<&str>) -> Result<Option<&str>, ToolError> {
    match value.map(str::trim).filter(|v| !v.is_empty()) {
        None => Ok(None),
        Some(v) if is_timestamp(v) => Ok(Some(v)),
        Some(_) => Err(ToolError::invalid(
            TOOL,
            "sinceTime",
            "an RFC 3339 time, such as 2026-12-06T10:41:51Z",
        )),
    }
}

/// The `pods/log` path of `input`.
pub fn log_path(input: &PodLogsInput) -> Result<String, ToolError> {
    let ns = segment("namespace", &input.namespace)?;
    let pod = segment("pod", &input.pod)?;
    let container = segment("container", &input.container)?;
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("container", container);
    query.append_pair("timestamps", "true");
    if input.follow {
        query.append_pair("follow", "true");
    }
    if input.previous {
        query.append_pair("previous", "true");
    }
    if let Some(n) = input.tail_lines {
        query.append_pair("tailLines", &n.min(MAX_TAIL).to_string());
    }
    if let Some(since) = since_time(input.since_time.as_deref())? {
        query.append_pair("sinceTime", since);
    }
    Ok(format!(
        "/api/v1/namespaces/{ns}/pods/{pod}/log?{}",
        query.finish()
    ))
}

/// `k8s.pods.logs`: see the module docs. Each chunk costs one credit, and the API server's
/// stream is read only while the client holds one.
pub async fn logs(
    ctx: &Ctx,
    released: &tokio_util::sync::CancellationToken,
    sink: &BinarySink,
    client: &K8sClient,
    input: &PodLogsInput,
    progress: &crate::core::Progress,
) -> Result<PodLogsSummary, ambidex::RpcError<ToolError>> {
    let path = log_path(input)?;
    let cancelled =
        || ambidex::RpcError::new(ambidex::Code::Cancelled, "the connection was closed");
    let body = tokio::select! {
        biased;
        () = released.cancelled() => return Err(cancelled()),
        () = ctx.cancelled() => return Err(cancelled()),
        body = client.stream(&path, "*/*") => body.map_err(log_error)?,
    };
    let mut lines = Lines::new(Box::pin(body));
    let mut total = 0u64;
    loop {
        tokio::select! {
            biased;
            () = released.cancelled() => return Err(cancelled()),
            () = ctx.cancelled() => return Err(cancelled()),
            ready = sink.ready() => ready?,
        }
        let mut chunk = Vec::new();
        let mut count = 0u64;
        let mut deadline: Option<Instant> = None;
        let mut ended = false;
        while chunk.len() < CHUNK_BYTES {
            let next = match deadline {
                None => tokio::select! {
                    biased;
                    () = released.cancelled() => return Err(cancelled()),
                    () = ctx.cancelled() => return Err(cancelled()),
                    next = lines.next() => next,
                },
                Some(at) => match tokio::time::timeout_at(at, lines.next()).await {
                    Err(_) => break,
                    Ok(next) => next,
                },
            };
            let next = next.map_err(|e| {
                ToolError::new(
                    ToolErrorKind::Connect,
                    TOOL,
                    format!("the logs from {} broke: {e}", client.server),
                )
            })?;
            let Some((line, cut)) = next else {
                ended = true;
                break;
            };
            serde_json::to_writer(&mut chunk, &split_line(&line, cut)).expect("a log line");
            chunk.push(b'\n');
            count += 1;
            deadline.get_or_insert_with(|| Instant::now() + COALESCE);
        }
        if count > 0 {
            total += count;
            progress.scanned(count);
            progress.matched(count, chunk.len() as u64);
            sink.send(chunk).await?;
        }
        if ended {
            return Ok(PodLogsSummary {
                lines: total,
                end_reason: "end".into(),
            });
        }
    }
}

/// The command to run, checked: 1 to 64 arguments, none with a NUL, the first not empty.
pub fn command(cmd: Option<&[String]>) -> Result<Vec<String>, ToolError> {
    let Some(cmd) = cmd.filter(|c| !c.is_empty()) else {
        return Ok(DEFAULT_CMD.iter().map(|s| (*s).to_owned()).collect());
    };
    let bad = |why: &str| ToolError::invalid(TOOL, "command", why);
    if cmd.len() > 64 {
        return Err(bad("at most 64 arguments"));
    }
    if cmd[0].trim().is_empty() {
        return Err(bad("name the program to run"));
    }
    if cmd.iter().any(|a| a.contains('\0') || a.len() > 4096) {
        return Err(bad(
            "arguments are text without NUL, at most 4096 bytes each",
        ));
    }
    Ok(cmd.to_vec())
}

fn check_size(cols: u16, rows: u16) -> Result<(), ToolError> {
    for (field, n) in [("cols", cols), ("rows", rows)] {
        if n == 0 || n > MAX_SIZE {
            return Err(ToolError::invalid(TOOL, field, format!("1 to {MAX_SIZE}")));
        }
    }
    Ok(())
}

/// The exit code a `pods/exec` status carries: 0 on `Success`, the `ExitCode` cause otherwise.
pub fn exit_code(status: &Status) -> Option<i64> {
    if status.status.as_deref() == Some("Success") {
        return Some(0);
    }
    status
        .details
        .as_ref()?
        .causes
        .as_ref()?
        .iter()
        .find(|c| c.reason.as_deref() == Some("ExitCode"))
        .and_then(|c| c.message.as_deref()?.parse().ok())
}

/// What the audit log keeps of an exec (Open question 80): where, and the command as typed
/// (the default when none). Never its input or output.
pub fn exec_fields(
    namespace: &str,
    pod: &str,
    container: &str,
    command: Option<&[String]>,
) -> Vec<Note> {
    let command = match command {
        Some(words) if !words.is_empty() => words.join(" "),
        _ => "bash or sh (the default)".to_owned(),
    };
    vec![
        ("namespace", namespace.to_owned()),
        ("pod", pod.to_owned()),
        ("container", container.to_owned()),
        ("command", command),
    ]
}

/// `k8s.pods.exec`: see the module docs.
pub async fn exec(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    input: PodExecInput,
    sink: &BinarySink,
) -> ToolResult<PodExecSummary> {
    let session = ctx.session().id.clone();
    let namespace = segment("namespace", &input.namespace)?.to_owned();
    let pod = segment("pod", &input.pod)?.to_owned();
    let container = segment("container", &input.container)?.to_owned();
    let cmd = command(input.command.as_deref())?;
    check_size(input.cols, input.rows)?;
    let (handle, _busy) = hub.busy::<K8sClient>(&session, TOOL, &input.conn_id)?;
    let mut terminal = hub.open_terminal(&session, TOOL, &input.conn_id, &input.terminal_id)?;
    // Open question 80: the start and the end name the pod, the container and the command.
    let fields = exec_fields(&namespace, &pod, &container, input.command.as_deref());
    hub.audit_notes().add(ctx, fields.clone());
    let ended = || ambidex::RpcError::new(ambidex::Code::Cancelled, "the connection was closed");

    let pods: Api<Pod> = Api::namespaced(handle.value.client.clone(), &namespace);
    let params = AttachParams::interactive_tty().container(container);
    let started = tokio::select! {
        biased;
        () = handle.token.cancelled() => {
            terminal.exit(None, "the connection was closed");
            return Err(ended());
        }
        () = ctx.cancelled() => {
            terminal.exit(None, "disconnected");
            return Err(ended());
        }
        started = pods.exec(&pod, cmd, &params) => started,
    };
    let mut process = match started {
        Ok(process) => {
            hub.audit_event(&Event::TerminalStart {
                principal: ctx.principal().clone(),
                procedure: ctx.procedure().name.clone(),
                target: hub
                    .terminal_target(&session, &input.terminal_id)
                    .map(|t| with_namespace(&t, &namespace)),
                input_digest: ctx.input_digest(),
                fields,
            });
            process
        }
        Err(e) => {
            let e = handle.value.error(e);
            terminal.exit(None, e.message.clone());
            return Err(e.into());
        }
    };
    let (Some(mut stdin), Some(mut stdout), Some(mut size), Some(status)) = (
        process.stdin(),
        process.stdout(),
        process.terminal_size(),
        process.take_status(),
    ) else {
        terminal.exit(None, "the cluster opened no terminal");
        return Err(ToolError::new(
            ToolErrorKind::Remote,
            TOOL,
            "the cluster opened the exec without a terminal",
        )
        .into());
    };
    let _ = size.try_send(TerminalSize {
        width: input.cols,
        height: input.rows,
    });
    let mut buf = vec![0u8; EXEC_CHUNK];
    loop {
        tokio::select! {
            biased;
            () = handle.token.cancelled() => {
                process.abort();
                terminal.exit(None, "the connection was closed");
                return Err(ended());
            }
            () = ctx.cancelled() => {
                process.abort();
                terminal.exit(None, "disconnected");
                return Err(ended());
            }
            next = terminal.input.recv() => {
                let written = match next {
                    None => {
                        process.abort();
                        terminal.exit(None, "the page closed its connection to the server");
                        return Err(ended());
                    }
                    Some(TermInput::Data(bytes)) => stdin.write_all(&bytes).await,
                    Some(TermInput::Interrupt) => stdin.write_all(&[0x03]).await,
                    Some(TermInput::Eof) => stdin.write_all(&[0x04]).await,
                    Some(TermInput::Resize { cols, rows }) => {
                        if check_size(cols, rows).is_ok() {
                            let _ = size.try_send(TerminalSize { width: cols, height: rows });
                        }
                        Ok(())
                    }
                };
                // The process ended while input was on its way: its output says the rest.
                if written.is_ok() {
                    let _ = stdin.flush().await;
                }
            }
            read = stdout.read(&mut buf) => {
                let n = match read {
                    Ok(0) | Err(_) => break,
                    Ok(n) => n,
                };
                let mut chunk = Vec::with_capacity(n + 1);
                chunk.push(STDOUT);
                chunk.extend_from_slice(&buf[..n]);
                let deadline = Instant::now() + EXEC_COALESCE;
                let mut ended_too = false;
                while chunk.len() < EXEC_CHUNK {
                    let room = (EXEC_CHUNK - chunk.len()).min(buf.len());
                    match tokio::time::timeout_at(deadline, stdout.read(&mut buf[..room])).await {
                        Err(_) => break,
                        Ok(Ok(0) | Err(_)) => {
                            ended_too = true;
                            break;
                        }
                        Ok(Ok(n)) => chunk.extend_from_slice(&buf[..n]),
                    }
                }
                sink.send(chunk).await?;
                if ended_too {
                    break;
                }
            }
        }
    }
    let status = tokio::time::timeout(STATUS_WAIT, status)
        .await
        .ok()
        .flatten();
    let code = status.as_ref().and_then(exit_code);
    let reason = match (code, &status) {
        (Some(code), _) => format!("exited with code {code}"),
        (None, Some(s)) if s.message.as_deref().is_some_and(|m| !m.is_empty()) => {
            s.message.clone().unwrap_or_default()
        }
        _ => "ended".to_owned(),
    };
    terminal.exit(code.and_then(|c| i32::try_from(c).ok()), reason.clone());
    Ok(PodExecSummary {
        exit_code: code,
        reason,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use k8s_openapi::apimachinery::pkg::apis::meta::v1::{StatusCause, StatusDetails};

    fn input() -> PodLogsInput {
        PodLogsInput {
            conn_id: "c".into(),
            namespace: "lab".into(),
            pod: "crashloop".into(),
            container: "crash".into(),
            follow: true,
            previous: false,
            tail_lines: Some(1000),
            since_time: None,
            stream_id: "s".into(),
        }
    }

    #[test]
    fn log_lines_lose_their_timestamp_and_long_ones_are_cut() {
        assert_eq!(
            split_line(
                b"2026-12-06T10:41:51.208123456Z fatal: config missing\r",
                false
            ),
            PodLogLine {
                ts: "2026-12-06T10:41:51.208123456Z".into(),
                text: "fatal: config missing".into(),
                cut: None
            }
        );
        assert_eq!(split_line(b"no time here", false).ts, "");
        assert_eq!(
            split_line(b"2026-12-06T10:41:51Z ", true),
            PodLogLine {
                ts: "2026-12-06T10:41:51Z".into(),
                text: String::new(),
                cut: Some(true)
            }
        );
        let json = serde_json::to_string(&split_line(b"x", false)).unwrap();
        assert!(!json.contains("cut"), "{json}");
    }

    #[tokio::test]
    async fn lines_are_bounded_whatever_the_reads() {
        let long = vec![b'a'; MAX_LINE + 10];
        let mut text = b"one\n".to_vec();
        text.extend_from_slice(&long);
        text.extend_from_slice(b"\ntwo\nthree");
        let reader =
            futures_util::io::BufReader::with_capacity(7, futures_util::io::Cursor::new(text));
        let mut lines = Lines::new(reader);
        let mut out = Vec::new();
        while let Some((line, cut)) = lines.next().await.unwrap() {
            out.push((line.len(), cut));
        }
        assert_eq!(out, [(3, false), (MAX_LINE, true), (3, false), (5, false)]);
    }

    #[test]
    fn the_log_path_carries_the_choices() {
        assert_eq!(
            log_path(&input()).unwrap(),
            "/api/v1/namespaces/lab/pods/crashloop/log?container=crash&timestamps=true&follow=true&tailLines=1000"
        );
        let mut i = input();
        i.follow = false;
        i.previous = true;
        i.tail_lines = None;
        i.since_time = Some("2026-12-06T10:41:51.2Z".into());
        assert_eq!(
            log_path(&i).unwrap(),
            "/api/v1/namespaces/lab/pods/crashloop/log?container=crash&timestamps=true&previous=true&sinceTime=2026-12-06T10%3A41%3A51.2Z"
        );
        i.since_time = Some("yesterday".into());
        assert_eq!(
            log_path(&i).unwrap_err().field.as_deref(),
            Some("sinceTime")
        );
        i.since_time = None;
        i.pod = "../x".into();
        assert_eq!(log_path(&i).unwrap_err().field.as_deref(), Some("pod"));
    }

    #[test]
    fn waiting_and_no_previous_container_have_their_own_errors() {
        let waiting = log_error(super::super::client::status_error(
            400,
            "BadRequest",
            "container \"crash\" in pod \"crashloop\" is waiting to start: ContainerCreating",
        ));
        assert_eq!(waiting.kind, ToolErrorKind::Conflict);
        assert_eq!(waiting.resource.as_deref(), Some("container"));
        assert_eq!(waiting.remote.unwrap().code, CONTAINER_WAITING);
        let previous = log_error(super::super::client::status_error(
            400,
            "BadRequest",
            "previous terminated container \"web\" in pod \"web-1\" not found",
        ));
        assert_eq!(previous.kind, ToolErrorKind::NotFound);
        assert_eq!(previous.resource.as_deref(), Some("previousContainer"));
        assert_eq!(previous.remote.unwrap().code, NO_PREVIOUS_CONTAINER);
        let other = log_error(super::super::client::status_error(403, "Forbidden", "no"));
        assert_eq!(other.kind, ToolErrorKind::Forbidden);
    }

    #[test]
    fn commands_sizes_and_exit_codes() {
        assert_eq!(command(None).unwrap()[0], "/bin/sh");
        assert_eq!(command(Some(&["ls".into()])).unwrap(), ["ls"]);
        assert!(command(Some(&[" ".into()])).is_err());
        assert!(command(Some(&vec!["x".to_owned(); 65])).is_err());
        assert!(check_size(80, 24).is_ok());
        assert_eq!(
            check_size(0, 24).unwrap_err().field.as_deref(),
            Some("cols")
        );
        let ok = Status {
            status: Some("Success".into()),
            ..Status::default()
        };
        assert_eq!(exit_code(&ok), Some(0));
        let failed = Status {
            status: Some("Failure".into()),
            reason: Some("NonZeroExitCode".into()),
            details: Some(StatusDetails {
                causes: Some(vec![StatusCause {
                    reason: Some("ExitCode".into()),
                    message: Some("3".into()),
                    ..StatusCause::default()
                }]),
                ..StatusDetails::default()
            }),
            ..Status::default()
        };
        assert_eq!(exit_code(&failed), Some(3));
        assert_eq!(exit_code(&Status::default()), None);
    }
}
