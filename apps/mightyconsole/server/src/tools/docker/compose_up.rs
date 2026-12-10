//! `docker.compose.upCheck` and `docker.compose.up` (DOC-21 Open questions 116, 117, 119;
//! TSK-246; mockup `docs/mockups/mightyconsole/docker-compose`, frames c-up, c-up-run, u-socket,
//! u-noexec, u-nocli, u-nofile, u-label, st-up-fail).
//!
//! Up runs `docker --host 'unix://<socket>' compose … up --detach --no-build` on the host, over
//! the connection's SSH session, as the profile's login, on the engine the screen shows (the
//! profile's socket path, whatever the login's Docker context; Open question 154 (a), (b)); a
//! socket or TCP connection reaches only the Docker API and has no Up. The
//! values come from the labels of the project's containers, or from what the server remembered
//! of a project that is Down (Open question 118), and anyone who can start a container on the
//! host can set those labels. So:
//!
//! - every value, and the profile's socket path, is checked before any command runs
//!   ([`check_values`]): a valid Compose project name; absolute paths without a line break (or another control character), a single quote, a
//!   backslash or a `..` step. Each goes into the command single-quoted, and one function builds the command
//!   for the check and for the run ([`command`]);
//! - then the host, stopping at the first check that fails: the login may run a command and
//!   `docker compose version` answers 2 or later (one exec), then each compose and env file
//!   exists (`test -f`) ([`host_checks`]);
//! - `up` reads the values and runs every check again itself, and runs only the command the
//!   dialog showed: when the values changed since, it refuses with `Conflict`;
//! - the command goes on when the call ends (the tab closed): a task of its own reads its output
//!   to the end, forwards it while the call is there, and waits at most [`UP_WAIT`]. The audit
//!   log has `command.start` once the host runs it and `command.end` with how it ended, both
//!   with the connection, the login, the project and the command line; the output is never kept.

use std::collections::BTreeSet;
use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Code, Ctx, RpcError};
use net_route::{CommandOutput, OpenError, RunningCommand};
use schemars::JsonSchema;
use security_types::{AuditDetail, ProfileTarget};
use serde::{Deserialize, Serialize};
use tokio::sync::{mpsc, oneshot};
use tokio::time::Instant;
use ts_rs::TS;

use super::compose::{MAX_PROJECT_CHARS, project_name};
use super::containers::{
    CONFIG_FILES_LABEL, ContainerRow, ENV_FILE_LABEL, LogStream, WORKING_DIR_LABEL,
};
use super::ssh::shell_quote;
use super::stream::{CHUNK_BYTES, COALESCE, LineSplitter, ended};
use super::transport::SshTransport;
use super::{DockerClient, TOOL};
use crate::audit::{CommandPhase, Event, Note};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};

/// How long the server waits for Up's command (DOC-21 Open question 119); then it stops waiting,
/// and the command may still run on the host.
pub const UP_WAIT: Duration = Duration::from_secs(30 * 60);

/// How long a check's command may take.
pub const CHECK_TIMEOUT: Duration = Duration::from_secs(30);

/// The longest value taken from a label (as the remembered store keeps them).
pub const MAX_VALUE_CHARS: usize = 4096;

/// The audit fields that hold the command, a piece each: a detail's value is at most 256 bytes
/// and a detail at most 16 fields, of which Up's entries use up to 8 others.
const COMMAND_KEYS: [&str; 8] = [
    "command",
    "command_2",
    "command_3",
    "command_4",
    "command_5",
    "command_6",
    "command_7",
    "command_8",
];

/// The longest command Up runs, options included: one that the audit fields hold whole, since
/// the audit log records the command line (Open question 119).
pub const MAX_COMMAND_BYTES: usize = 2000;

/// The most of a check's output read.
const CHECK_OUTPUT: usize = 64 * 1024;

/// A line of Up's output longer than this is cut into pieces.
const MAX_LINE: usize = 16 * 1024;

/// Lines waiting for the client; past this, a line is dropped (and counted), so a slow view
/// never holds back the reading of the command's output.
const QUEUED_LINES: usize = 4096;

/// Printed by a check before its answer: a login that runs another command (`ForceCommand`)
/// does not print it, and what the login's shell prints first (a banner) comes before it.
const EXEC_MARK: &str = "mightyconsole-exec";

/// `--pull always`, an option of Up.
pub const PULL_FLAG: &str = " --pull always";
/// `--remove-orphans`, an option of Up.
pub const ORPHANS_FLAG: &str = " --remove-orphans";

// ---- Wire types -------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeUpInput {
    pub conn_id: String,
    pub project: String,
    /// `--pull always`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub pull: bool,
    /// `--remove-orphans`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub remove_orphans: bool,
    /// The command the dialog showed, options included: Up runs only that one.
    pub command: String,
    pub stream_id: String,
}

/// A value Up puts in the command: one taken from the labels, or the connection's socket path.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum UpField {
    /// The socket path of the connection (its profile), not a label.
    Socket,
    Project,
    WorkingDir,
    ConfigFiles,
    EnvFiles,
}

/// Why a value is refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum UpProblem {
    /// No container carries the label.
    Missing,
    /// The project's containers carry different values.
    Differ,
    /// Not a Compose project name.
    Name,
    /// Longer than [`MAX_VALUE_CHARS`], or the command is longer than [`MAX_COMMAND_BYTES`].
    TooLong,
    /// A line break or another control character.
    LineBreak,
    /// A single quote, or a backslash: in fish, `\'` inside single quotes does not end them.
    Quote,
    /// Not an absolute path.
    Relative,
    /// A `..` step.
    DotDot,
}

/// The first check that failed; the ones after it did not run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(
    tag = "check",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum UpFailure {
    /// A value is refused; nothing ran on the host.
    Values { field: UpField, problem: UpProblem },
    /// The login may not run commands: the host refused the exec request (`refused`), or
    /// something else answered it (a `ForceCommand`), which `said` starts with.
    Exec {
        refused: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        said: Option<String>,
    },
    /// `docker compose version` did not answer Compose 2 or later.
    Compose {
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        exit_code: Option<u32>,
        said: String,
    },
    /// A compose or env file is not on the host.
    Files { file: String },
}

/// Where Up's values come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum UpSource {
    /// The labels of the project's containers.
    Labels,
    /// What the server remembered of the project, which has no container left (Down).
    Remembered,
}

/// The first compose file, as the host's `stat` describes it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpFile {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub modified_ms: Option<u64>,
}

/// A piece of the command: fixed text, or a checked value (quoted, as it runs).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CommandPart {
    pub text: String,
    /// A checked value, marked in the dialog: a label's, or the connection's socket path
    /// (`'unix://<path>'`).
    pub from_label: bool,
}

/// `docker.compose.upCheck`: the values, the checks and the command Up would run.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeUpCheck {
    pub project: String,
    pub source: UpSource,
    /// Who runs the command: `user@host:port`.
    pub login: String,
    /// The values as read, refused ones too (clipped to [`MAX_VALUE_CHARS`]).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub working_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub config_files: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub env_files: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub failed: Option<UpFailure>,
    /// Docker Compose's version, once that check passed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub file: Option<UpFile>,
    /// The command without options ([`PULL_FLAG`] and [`ORPHANS_FLAG`] go at its end); empty
    /// when a check failed.
    pub command: Vec<CommandPart>,
}

/// One line of Up's output (`jsonl`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeUpLine {
    /// When the server read it (Unix ms).
    pub time_ms: u64,
    pub stream: LogStream,
    pub text: String,
}

/// How Up's command ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum UpEnd {
    /// It exited (`exitCode`).
    Exited,
    /// The server stopped waiting after [`UP_WAIT`]; it may still run on the host.
    StoppedWaiting,
    /// The SSH session ended first; it may still run on the host.
    SessionEnded,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeUpSummary {
    pub end: UpEnd,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub exit_code: Option<u32>,
    pub duration_ms: u64,
    pub lines: u64,
    /// Lines not sent because the view fell behind.
    pub dropped: u64,
}

// ---- The values -------------------------------------------------------------------------------

/// What the labels (or the remembered entry) say: each field's distinct non-empty values; and
/// the connection's socket path.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RawValues {
    /// The profile's socket path on the host, never a label.
    pub socket: String,
    pub project: String,
    pub working_dir: Vec<String>,
    pub config_files: Vec<String>,
    pub env_files: Vec<String>,
}

impl RawValues {
    /// From the labels of the project's containers.
    pub fn of_rows(project: &str, rows: &[&ContainerRow]) -> RawValues {
        let distinct = |key: &str| -> Vec<String> {
            rows.iter()
                .filter_map(|r| r.labels.get(key).filter(|v| !v.is_empty()).cloned())
                .collect::<BTreeSet<_>>()
                .into_iter()
                .collect()
        };
        RawValues {
            socket: String::new(),
            project: project.to_owned(),
            working_dir: distinct(WORKING_DIR_LABEL),
            config_files: distinct(CONFIG_FILES_LABEL),
            env_files: distinct(ENV_FILE_LABEL),
        }
    }

    /// From what the server remembered.
    pub fn of_remembered(r: &crate::store::compose::RememberedProject) -> RawValues {
        let one = |v: &Option<String>| v.iter().filter(|v| !v.is_empty()).cloned().collect();
        RawValues {
            socket: String::new(),
            project: r.project.clone(),
            working_dir: one(&r.working_dir),
            config_files: one(&r.config_files),
            env_files: one(&r.env_files),
        }
    }
}

/// Checked values, ready to be quoted.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UpValues {
    pub socket: String,
    pub project: String,
    pub working_dir: String,
    pub config_files: Vec<String>,
    pub env_files: Vec<String>,
}

/// An absolute path the host's shell may get single-quoted.
fn path_problem(path: &str) -> Option<UpProblem> {
    if path.chars().count() > MAX_VALUE_CHARS {
        Some(UpProblem::TooLong)
    } else if path.chars().any(char::is_control) {
        Some(UpProblem::LineBreak)
    } else if path.contains(['\'', '\\']) {
        Some(UpProblem::Quote)
    } else if !path.starts_with('/') {
        Some(UpProblem::Relative)
    } else if path.split('/').any(|step| step == "..") {
        Some(UpProblem::DotDot)
    } else {
        None
    }
}

/// The one value of a field; `Missing` without one, `Differ` with several.
fn one(field: UpField, values: &[String]) -> Result<&str, (UpField, UpProblem)> {
    match values {
        [] => Err((field, UpProblem::Missing)),
        [v] => Ok(v),
        _ => Err((field, UpProblem::Differ)),
    }
}

/// A comma-separated list of paths, as Compose writes `config_files` and `environment_file`.
fn paths(field: UpField, list: &str) -> Result<Vec<String>, (UpField, UpProblem)> {
    if list.chars().count() > MAX_VALUE_CHARS {
        return Err((field, UpProblem::TooLong));
    }
    list.split(',')
        .map(|p| match path_problem(p) {
            None => Ok(p.to_owned()),
            Some(problem) => Err((field, problem)),
        })
        .collect()
}

/// Checks every value before anything runs (DOC-21 Open question 117).
pub fn check_values(raw: &RawValues) -> Result<UpValues, (UpField, UpProblem)> {
    if let Some(problem) = path_problem(&raw.socket) {
        return Err((UpField::Socket, problem));
    }
    let project = project_name("project", &raw.project)
        .map_err(|_| {
            let too_long = raw.project.len() > MAX_PROJECT_CHARS;
            (
                UpField::Project,
                if too_long {
                    UpProblem::TooLong
                } else {
                    UpProblem::Name
                },
            )
        })?
        .to_owned();
    let working_dir = one(UpField::WorkingDir, &raw.working_dir)?;
    if let Some(problem) = path_problem(working_dir) {
        return Err((UpField::WorkingDir, problem));
    }
    let config_files = paths(
        UpField::ConfigFiles,
        one(UpField::ConfigFiles, &raw.config_files)?,
    )?;
    let env_files = match raw.env_files.as_slice() {
        [] => Vec::new(),
        _ => paths(UpField::EnvFiles, one(UpField::EnvFiles, &raw.env_files)?)?,
    };
    let values = UpValues {
        socket: raw.socket.clone(),
        project,
        working_dir: working_dir.to_owned(),
        config_files,
        env_files,
    };
    if line(&command(&values, true, true)).len() > MAX_COMMAND_BYTES {
        return Err((UpField::ConfigFiles, UpProblem::TooLong));
    }
    Ok(values)
}

/// The command Up runs (Open questions 117 and 154), in parts: fixed text and quoted values.
pub fn command(v: &UpValues, pull: bool, remove_orphans: bool) -> Vec<CommandPart> {
    let mut parts = Vec::new();
    let fixed = |parts: &mut Vec<CommandPart>, text: &str| match parts.last_mut() {
        Some(last) if !last.from_label => last.text.push_str(text),
        _ => parts.push(CommandPart {
            text: text.to_owned(),
            from_label: false,
        }),
    };
    let value = |parts: &mut Vec<CommandPart>, value: &str| {
        parts.push(CommandPart {
            text: shell_quote(value),
            from_label: true,
        });
    };
    fixed(&mut parts, "docker --host ");
    value(&mut parts, &format!("unix://{}", v.socket));
    fixed(&mut parts, " compose --project-name ");
    value(&mut parts, &v.project);
    fixed(&mut parts, " --project-directory ");
    value(&mut parts, &v.working_dir);
    for file in &v.config_files {
        fixed(&mut parts, " --file ");
        value(&mut parts, file);
    }
    for file in &v.env_files {
        fixed(&mut parts, " --env-file ");
        value(&mut parts, file);
    }
    fixed(&mut parts, " up --detach --no-build");
    if pull {
        fixed(&mut parts, PULL_FLAG);
    }
    if remove_orphans {
        fixed(&mut parts, ORPHANS_FLAG);
    }
    parts
}

/// The command as one line.
pub fn line(parts: &[CommandPart]) -> String {
    parts.iter().map(|p| p.text.as_str()).collect()
}

// ---- The host ---------------------------------------------------------------------------------

/// What a check's command gave.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Ran {
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub exit: Option<u32>,
}

/// What the host checks found.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HostFacts {
    pub version: Option<String>,
    pub file: Option<UpFile>,
}

/// The last line of `text` that has something, printable, at most 300 characters.
fn last_line(text: &[u8]) -> String {
    let text = String::from_utf8_lossy(text);
    let line = text
        .lines()
        .map(str::trim)
        .rfind(|l| !l.is_empty())
        .unwrap_or_default();
    line.chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(300)
        .collect()
}

/// Compose's version from `docker compose version --short` (`2.32.1`, `v2.32.1`), when it is 2
/// or later.
fn compose_version(text: &str) -> Option<String> {
    let text = text.trim();
    let major: u32 = text
        .strip_prefix('v')
        .unwrap_or(text)
        .split('.')
        .next()?
        .parse()
        .ok()?;
    (major >= 2 && text.len() <= 64).then(|| text.to_owned())
}

/// The check of the login and of Compose: one exec.
fn version_command() -> String {
    format!("echo {EXEC_MARK}; docker compose version --short")
}

/// The answer's lines, after [`EXEC_MARK`]; `None` without it.
fn after_mark(stdout: &str) -> Option<std::str::Lines<'_>> {
    let mut lines = stdout.lines();
    lines.find(|l| l.trim() == EXEC_MARK)?;
    Some(lines)
}

/// `test -f` per file; for a file that is there, its size and modification time when the host's
/// `stat` (GNU or BSD) answers.
fn files_command(files: &[&str]) -> String {
    let tests = files
        .iter()
        .map(|f| {
            let q = shell_quote(f);
            format!(
                "if test -f {q}; then echo \"ok $(stat -c '%s %Y' {q} 2>/dev/null || stat -f '%z %m' {q} 2>/dev/null)\"; else echo missing; fi"
            )
        })
        .collect::<Vec<_>>()
        .join("; ");
    format!("echo {EXEC_MARK}; {tests}")
}

/// The first missing file, or the first file's facts.
fn read_files(files: &[&str], out: &[u8]) -> Result<UpFile, UpFailure> {
    let text = String::from_utf8_lossy(out);
    let lines: Vec<&str> = after_mark(&text).into_iter().flatten().collect();
    let mut first = None;
    for (i, file) in files.iter().enumerate() {
        let Some(rest) = lines.get(i).and_then(|l| l.strip_prefix("ok")) else {
            return Err(UpFailure::Files {
                file: (*file).to_owned(),
            });
        };
        if i == 0 {
            let mut words = rest.split_whitespace().map(str::parse::<u64>);
            let (size, modified) = (words.next(), words.next());
            first = Some(UpFile {
                path: (*file).to_owned(),
                size: size.and_then(Result::ok),
                modified_ms: modified.and_then(Result::ok).map(|s| s * 1000),
            });
        }
    }
    first.ok_or(UpFailure::Files {
        file: String::new(),
    })
}

/// The host checks of Open question 117, in order, stopping at the first that fails. `run`
/// runs one command on the host; an error other than a refused exec is the call's error.
pub async fn host_checks<F, Fut>(
    values: &UpValues,
    run: F,
) -> Result<Result<HostFacts, UpFailure>, ToolError>
where
    F: Fn(String) -> Fut,
    Fut: Future<Output = Result<Ran, ToolError>>,
{
    let ran = match run(version_command()).await {
        Ok(ran) => ran,
        Err(e) if e.kind == ToolErrorKind::Forbidden => {
            return Ok(Err(UpFailure::Exec {
                refused: true,
                said: None,
            }));
        }
        Err(e) => return Err(e),
    };
    let stdout = String::from_utf8_lossy(&ran.stdout);
    let Some(mut lines) = after_mark(&stdout) else {
        let said = last_line(&ran.stdout);
        return Ok(Err(UpFailure::Exec {
            refused: false,
            said: (!said.is_empty()).then_some(said),
        }));
    };
    let version = lines.next().and_then(compose_version);
    let Some(version) = version.filter(|_| ran.exit == Some(0)) else {
        let said = last_line(&ran.stderr);
        let said = if said.is_empty() {
            last_line(&ran.stdout)
        } else {
            said
        };
        return Ok(Err(UpFailure::Compose {
            exit_code: ran.exit,
            said,
        }));
    };
    let files: Vec<&str> = values
        .config_files
        .iter()
        .chain(&values.env_files)
        .map(String::as_str)
        .collect();
    let ran = run(files_command(&files)).await?;
    Ok(read_files(&files, &ran.stdout).map(|file| HostFacts {
        version: Some(version),
        file: Some(file),
    }))
}

/// Runs a check's command on the host through the SSH session, within [`CHECK_TIMEOUT`]. A
/// refused exec is `Forbidden`.
async fn run_check(ssh: &SshTransport, command: String) -> Result<Ran, ToolError> {
    let collect = async {
        let (mut running, _hold) = ssh
            .session
            .run(&command)
            .await
            .map_err(|e| open_error(ssh, e))?;
        let mut ran = Ran::default();
        while let Some(piece) = running.next().await {
            let (buf, data) = match piece {
                CommandOutput::Stdout(d) => (&mut ran.stdout, d),
                CommandOutput::Stderr(d) => (&mut ran.stderr, d),
            };
            if buf.len() < CHECK_OUTPUT {
                buf.extend_from_slice(&data[..data.len().min(CHECK_OUTPUT - buf.len())]);
            }
        }
        ran.exit = running.exit_status();
        Ok(ran)
    };
    tokio::time::timeout(CHECK_TIMEOUT, collect)
        .await
        .unwrap_or_else(|_| {
            Err(ToolError::new(
                ToolErrorKind::Connect,
                TOOL,
                format!(
                    "a check on {} did not end within {} s",
                    ssh.target,
                    CHECK_TIMEOUT.as_secs()
                ),
            ))
        })
}

fn open_error(ssh: &SshTransport, e: OpenError) -> ToolError {
    match e {
        OpenError::Refused { .. } => ToolError::new(
            ToolErrorKind::Forbidden,
            TOOL,
            format!(
                "{} may not run commands: the SSH server refused the exec request",
                ssh.target
            ),
        ),
        OpenError::Lost(reason) => ToolError::new(
            ToolErrorKind::Connect,
            TOOL,
            format!("{}: {reason}; connect again", ssh.target),
        ),
        OpenError::Failed(reason) => ToolError::new(
            ToolErrorKind::Connect,
            TOOL,
            format!("running a command on {} failed: {reason}", ssh.target),
        ),
    }
}

// ---- The procedures ---------------------------------------------------------------------------

fn not_ssh(client: &DockerClient) -> ToolError {
    ToolError::invalid(
        TOOL,
        "connId",
        format!(
            "Up runs docker compose on the host through an SSH login; this connection reaches \
             Docker through {} only",
            client.engine.transport.describe()
        ),
    )
}

/// The stored connection (profile) a handle was opened with.
fn connection_of(hub: &Hub, ctx: &Ctx, conn_id: &str) -> Option<String> {
    let (_, target) = hub.handle_target(&ctx.session().id, conn_id)?;
    ProfileTarget::of(&target).map(|p| p.profile.to_owned())
}

/// The project's values: from its containers' labels, else from what the server remembered.
async fn read_values(
    hub: &Hub,
    ctx: &Ctx,
    client: &DockerClient,
    conn_id: &str,
    project: &str,
) -> Result<(UpSource, RawValues), ToolError> {
    let rows = super::containers::list(client, true).await?;
    let mine: Vec<&ContainerRow> = rows
        .iter()
        .filter(|r| r.project.as_deref() == Some(project))
        .collect();
    if !mine.is_empty() {
        return Ok((UpSource::Labels, RawValues::of_rows(project, &mine)));
    }
    let remembered = match (hub.store(), connection_of(hub, ctx, conn_id)) {
        (Some(store), Some(conn)) => {
            tokio::task::spawn_blocking(move || store.compose_projects(&conn))
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default()
        }
        _ => Vec::new(),
    };
    remembered
        .iter()
        .find(|r| r.project == project)
        .map(|r| (UpSource::Remembered, RawValues::of_remembered(r)))
        .ok_or_else(|| {
            ToolError::not_found(
                TOOL,
                "project",
                format!(
                    "no container on this host carries the project {project}, and the server \
                     does not remember it"
                ),
            )
        })
}

fn clipped(values: &[String]) -> Option<String> {
    values
        .first()
        .map(|v| v.chars().take(MAX_VALUE_CHARS).collect())
}

/// The values, the checks and the command (see the module docs).
async fn check(
    hub: &Hub,
    ctx: &Ctx,
    client: &DockerClient,
    ssh: &SshTransport,
    conn_id: &str,
    project: &str,
) -> Result<(ComposeUpCheck, Option<UpValues>), ToolError> {
    let (source, mut raw) = read_values(hub, ctx, client, conn_id, project).await?;
    raw.socket.clone_from(&ssh.socket_path);
    let mut out = ComposeUpCheck {
        project: project.to_owned(),
        source,
        login: ssh.target.clone(),
        working_dir: clipped(&raw.working_dir),
        config_files: clipped(&raw.config_files),
        env_files: clipped(&raw.env_files),
        failed: None,
        version: None,
        file: None,
        command: Vec::new(),
    };
    let values = match check_values(&raw) {
        Ok(values) => values,
        Err((field, problem)) => {
            out.failed = Some(UpFailure::Values { field, problem });
            return Ok((out, None));
        }
    };
    match host_checks(&values, |c| run_check(ssh, c)).await? {
        Ok(facts) => {
            out.version = facts.version;
            out.file = facts.file;
            out.command = command(&values, false, false);
            Ok((out, Some(values)))
        }
        Err(failure) => {
            out.failed = Some(failure);
            Ok((out, None))
        }
    }
}

/// `docker.compose.upCheck`.
pub async fn up_check(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    conn_id: &str,
    project: &str,
) -> ToolResult<ComposeUpCheck> {
    let project = project_name("project", project)?;
    let client = hub
        .get::<DockerClient>(&ctx.session().id, TOOL, conn_id)?
        .value;
    let ssh = client
        .engine
        .transport
        .ssh()
        .ok_or_else(|| not_ssh(&client))?;
    Ok(check(hub, ctx, &client, ssh, conn_id, project).await?.0)
}

/// Why Up is not run, from the check that failed.
fn refused(failure: &UpFailure) -> ToolError {
    let message = match failure {
        UpFailure::Values { field, problem } => {
            format!("the value of {field:?} is refused ({problem:?}); nothing was run")
        }
        UpFailure::Exec { .. } => "the SSH login may not run commands".to_owned(),
        UpFailure::Compose { said, .. } => format!("docker compose is not on the host: {said}"),
        UpFailure::Files { file } => format!("{file} is not on the host"),
    };
    ToolError::new(
        ToolErrorKind::Conflict,
        TOOL,
        format!("Up is not offered: {message}"),
    )
}

/// The audit fields of Up (Open question 119): the command whole, in pieces when it is longer
/// than one value.
fn notes(connection: &str, login: &str, project: &str, line: &str) -> Vec<Note> {
    let mut notes = vec![
        ("connection", connection.to_owned()),
        ("login", login.to_owned()),
        ("project", project.to_owned()),
    ];
    let mut rest = line;
    for key in COMMAND_KEYS {
        let (piece, after) = rest.split_at(rest.floor_char_boundary(AuditDetail::MAX_VALUE_BYTES));
        notes.push((key, piece.to_owned()));
        rest = after;
        if rest.is_empty() {
            break;
        }
    }
    notes
}

/// How the command ended, for the summary and the audit log.
struct Ended {
    end: UpEnd,
    exit: Option<u32>,
    lines: u64,
    dropped: u64,
    duration_ms: u64,
}

/// Reads the command's output to the end (or [`UP_WAIT`]), sends its lines to `tx` while the
/// call is there, and writes `command.end`.
async fn watch(
    hub: Arc<Hub>,
    mut running: RunningCommand,
    tx: mpsc::Sender<ComposeUpLine>,
    done: oneshot::Sender<Ended>,
    end_event: impl FnOnce(&Ended) -> Event,
) {
    let clock = hub.clock();
    let started = clock.now_unix_ms();
    let deadline = Instant::now() + UP_WAIT;
    let mut splitters = [LineSplitter::default(), LineSplitter::default()];
    let (mut lines, mut dropped) = (0u64, 0u64);
    let mut send = |stream: LogStream, raw: &[u8]| {
        let line = ComposeUpLine {
            time_ms: clock.now_unix_ms(),
            stream,
            text: String::from_utf8_lossy(raw).into_owned(),
        };
        lines += 1;
        match tx.try_send(line) {
            Ok(()) | Err(mpsc::error::TrySendError::Closed(_)) => {}
            Err(mpsc::error::TrySendError::Full(_)) => dropped += 1,
        }
    };
    let end = loop {
        match tokio::time::timeout_at(deadline, running.next()).await {
            Err(_) => break UpEnd::StoppedWaiting,
            Ok(None) if running.exit_status().is_some() => break UpEnd::Exited,
            Ok(None) => break UpEnd::SessionEnded,
            Ok(Some(CommandOutput::Stdout(data))) => {
                splitters[0].push(&data, MAX_LINE, |l| send(LogStream::Stdout, l));
            }
            Ok(Some(CommandOutput::Stderr(data))) => {
                splitters[1].push(&data, MAX_LINE, |l| send(LogStream::Stderr, l));
            }
        }
    };
    splitters[0].finish(|l| send(LogStream::Stdout, l));
    splitters[1].finish(|l| send(LogStream::Stderr, l));
    let ended = Ended {
        end,
        exit: running.exit_status(),
        lines,
        dropped,
        duration_ms: clock.now_unix_ms().saturating_sub(started),
    };
    drop(running);
    hub.audit_event(&end_event(&ended));
    let _ = done.send(ended);
}

/// The fields `command.end` adds: how it ended.
fn end_notes(ended: &Ended) -> Vec<Note> {
    let mut notes = vec![(
        "end",
        match ended.end {
            UpEnd::Exited => "exited",
            UpEnd::StoppedWaiting => "stopped waiting; it may still run on the host",
            UpEnd::SessionEnded => "the SSH session ended; it may still run on the host",
        }
        .to_owned(),
    )];
    if let Some(code) = ended.exit {
        notes.push(("exit_code", code.to_string()));
    }
    notes.push(("duration_ms", ended.duration_ms.to_string()));
    notes
}

/// `docker.compose.up` (see the module docs).
pub async fn up(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    input: ComposeUpInput,
    sink: &BinarySink,
) -> ToolResult<ComposeUpSummary> {
    let session = ctx.session().id.clone();
    let project = project_name("project", &input.project)?.to_owned();
    let _claim = hub.claim_stream(&session, TOOL, &input.stream_id)?;
    let (handle, busy) = hub.busy::<DockerClient>(&session, TOOL, &input.conn_id)?;
    let client = Arc::clone(&handle.value);
    let ssh = client
        .engine
        .transport
        .ssh()
        .ok_or_else(|| not_ssh(&client))?;
    let (checked, values) = check(hub, ctx, &client, ssh, &input.conn_id, &project).await?;
    let Some(values) = values else {
        return Err(refused(checked.failed.as_ref().expect("a failed check")).into());
    };
    let line = line(&command(&values, input.pull, input.remove_orphans));
    if line != input.command {
        return Err(ToolError::new(
            ToolErrorKind::Conflict,
            TOOL,
            "the project's labels changed since the checks; nothing was run, check again",
        )
        .into());
    }
    let connection = connection_of(hub, ctx, &input.conn_id).unwrap_or_default();
    let fields = notes(&connection, &ssh.target, &project, &line);
    hub.audit_notes().add(ctx, fields.clone());
    let (running, hold) = ssh
        .session
        .run(&line)
        .await
        .map_err(|e| open_error(ssh, e))?;

    let target = hub.handle_target(&session, &input.conn_id).map(|(_, t)| t);
    let (principal, procedure, input_digest) = (
        ctx.principal().clone(),
        ctx.procedure().name.clone(),
        ctx.input_digest(),
    );
    hub.audit_event(&Event::HostCommand {
        phase: CommandPhase::Start,
        principal: principal.clone(),
        procedure: procedure.clone(),
        target: target.clone(),
        input_digest,
        fields: fields.clone(),
    });
    let end_event = move |ended: &Ended| Event::HostCommand {
        phase: CommandPhase::End(match (ended.end, ended.exit) {
            (UpEnd::Exited, Some(0)) => None,
            (UpEnd::Exited, _) => Some("Failed"),
            (UpEnd::StoppedWaiting, _) => Some("DeadlineExceeded"),
            (UpEnd::SessionEnded, _) => Some("Unavailable"),
        }),
        principal,
        procedure,
        target,
        input_digest,
        fields: fields.into_iter().chain(end_notes(ended)).collect(),
    };

    // The command goes on without the call: the task holds the handle (`busy`) and the SSH
    // session (`hold`), and reads to the end.
    let (tx, mut rx) = mpsc::channel(QUEUED_LINES);
    let (done_tx, done_rx) = oneshot::channel();
    tokio::spawn({
        let hub = Arc::clone(hub);
        async move {
            let (_busy, _hold) = (busy, hold);
            watch(hub, running, tx, done_tx, end_event).await;
        }
    });
    let cancelled = || {
        RpcError::new(
            Code::Cancelled,
            "the view stopped waiting; the command goes on",
        )
    };
    loop {
        let first = tokio::select! {
            biased;
            () = ctx.cancelled() => return Err(cancelled()),
            () = handle.token.cancelled() => return Err(ended()),
            first = rx.recv() => first,
        };
        let Some(first) = first else { break };
        let mut chunk = Vec::new();
        let push = |l: &ComposeUpLine, chunk: &mut Vec<u8>| {
            serde_json::to_writer(&mut *chunk, l).expect("a line serializes");
            chunk.push(b'\n');
        };
        push(&first, &mut chunk);
        let until = Instant::now() + COALESCE;
        while chunk.len() < CHUNK_BYTES {
            match tokio::time::timeout_at(until, rx.recv()).await {
                Ok(Some(l)) => push(&l, &mut chunk),
                Ok(None) | Err(_) => break,
            }
        }
        sink.send(chunk).await?;
    }
    let ended = tokio::select! {
        biased;
        () = ctx.cancelled() => return Err(cancelled()),
        () = handle.token.cancelled() => return Err(ended()),
        ended = done_rx => ended.map_err(|_| ToolError::new(ToolErrorKind::Remote, TOOL, "the command's watch ended early"))?,
    };
    Ok(ComposeUpSummary {
        end: ended.end,
        exit_code: ended.exit,
        duration_ms: ended.duration_ms,
        lines: ended.lines,
        dropped: ended.dropped,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    fn raw(wd: &str, files: &str, env: &str) -> RawValues {
        let v = |s: &str| {
            if s.is_empty() {
                vec![]
            } else {
                vec![s.to_owned()]
            }
        };
        RawValues {
            socket: "/var/run/docker.sock".into(),
            project: "shop".into(),
            working_dir: v(wd),
            config_files: v(files),
            env_files: v(env),
        }
    }

    #[test]
    fn good_values_make_the_command_with_each_value_quoted() {
        let v = check_values(&raw(
            "/srv/shop",
            "/srv/shop/compose.yaml,/srv/shop/compose.prod.yaml",
            "/srv/shop/.env",
        ))
        .unwrap();
        let parts = command(&v, false, false);
        assert_eq!(
            line(&parts),
            "docker --host 'unix:///var/run/docker.sock' compose --project-name 'shop' \
             --project-directory '/srv/shop' --file '/srv/shop/compose.yaml' --file \
             '/srv/shop/compose.prod.yaml' --env-file '/srv/shop/.env' up --detach --no-build"
        );
        let marked: Vec<&str> = parts
            .iter()
            .filter(|p| p.from_label)
            .map(|p| p.text.as_str())
            .collect();
        assert_eq!(
            marked,
            [
                "'unix:///var/run/docker.sock'",
                "'shop'",
                "'/srv/shop'",
                "'/srv/shop/compose.yaml'",
                "'/srv/shop/compose.prod.yaml'",
                "'/srv/shop/.env'"
            ]
        );
        assert!(
            line(&command(&v, true, true))
                .ends_with(" up --detach --no-build --pull always --remove-orphans")
        );
        // A path with spaces, `$` and `;` is one word, never a second command.
        let v = check_values(&raw("/srv/a b;$(x)", "/srv/a b;$(x)/c.yml", "")).unwrap();
        assert!(line(&command(&v, false, false)).contains("--project-directory '/srv/a b;$(x)'"));
    }

    #[test]
    fn hostile_values_are_refused() {
        use UpField::*;
        use UpProblem::*;
        let refused = |r: RawValues| check_values(&r).unwrap_err();
        let ok = "/srv/shop/compose.yaml";
        assert_eq!(refused(raw("/srv/sh'op", ok, "")), (WorkingDir, Quote));
        // fish reads `'/a\' --file '/; touch /tmp/x #'` as one string and then a command.
        assert_eq!(
            refused(raw("/srv/shop", "/a\\,/; touch /tmp/x #", "")),
            (ConfigFiles, Quote)
        );
        assert_eq!(
            refused(raw("/srv/shop", "/srv/x';rm -rf /;'", "")),
            (ConfigFiles, Quote)
        );
        assert_eq!(
            refused(raw("/srv/shop\n/tmp", ok, "")),
            (WorkingDir, LineBreak)
        );
        assert_eq!(
            refused(raw("/srv/shop", "/srv/a.yaml\n/tmp/x.yaml", "")),
            (ConfigFiles, LineBreak)
        );
        assert_eq!(refused(raw("/srv/shop\r", ok, "")), (WorkingDir, LineBreak));
        assert_eq!(refused(raw("/srv/\u{0}x", ok, "")), (WorkingDir, LineBreak));
        assert_eq!(refused(raw("/srv/../etc", ok, "")), (WorkingDir, DotDot));
        assert_eq!(
            refused(raw("/srv/shop", "/srv/shop/..", "")),
            (ConfigFiles, DotDot)
        );
        assert_eq!(refused(raw("srv/shop", ok, "")), (WorkingDir, Relative));
        assert_eq!(
            refused(raw("/srv/shop", "compose.yaml", "")),
            (ConfigFiles, Relative)
        );
        assert_eq!(
            refused(raw("/srv/shop", "-f/x", "")),
            (ConfigFiles, Relative)
        );
        assert_eq!(
            refused(raw("/srv/shop", "/a.yml,,/b.yml", "")),
            (ConfigFiles, Relative)
        );
        assert_eq!(refused(raw("/srv/shop", ok, ".env")), (EnvFiles, Relative));
        assert_eq!(refused(raw("", ok, "")), (WorkingDir, Missing));
        assert_eq!(refused(raw("/srv/shop", "", "")), (ConfigFiles, Missing));
        let long = format!("/{}", "a".repeat(MAX_VALUE_CHARS));
        assert_eq!(refused(raw(&long, ok, "")), (WorkingDir, TooLong));
        for name in ["Shop", "-shop", "shop;x", "sh'op", "", "a b"] {
            let mut r = raw("/srv/shop", ok, "");
            r.project = name.into();
            assert_eq!(refused(r), (Project, Name), "{name:?}");
        }
        let mut r = raw("/srv/shop", ok, "");
        r.working_dir.push("/srv/other".into());
        assert_eq!(refused(r), (WorkingDir, Differ));
        // The socket path comes from the profile and is checked first, as the labels are.
        for (socket, problem) in [
            ("/run/d'ocker.sock", Quote),
            ("/run/docker\\.sock", Quote),
            ("/run/docker.sock\n/tmp/x", LineBreak),
            ("/run/../docker.sock", DotDot),
            ("run/docker.sock", Relative),
            ("", Relative),
        ] {
            let mut r = raw("srv/shop", ok, "");
            r.socket = socket.into();
            assert_eq!(refused(r), (Socket, problem), "{socket:?}");
        }
    }

    type Answer = Result<Ran, ToolError>;
    type Asked = Arc<Mutex<Vec<String>>>;

    /// A host that answers each command from a list, and remembers what it was asked.
    fn host(answers: Vec<Answer>) -> (Asked, impl Fn(String) -> std::future::Ready<Answer>) {
        let asked = Arc::new(Mutex::new(Vec::new()));
        let answers = Mutex::new(answers.into_iter());
        let log = Arc::clone(&asked);
        let run = move |c: String| {
            log.lock().unwrap().push(c);
            std::future::ready(answers.lock().unwrap().next().expect("no more answers"))
        };
        (asked, run)
    }

    fn out(stdout: &str, stderr: &str, exit: u32) -> Result<Ran, ToolError> {
        Ok(Ran {
            stdout: stdout.into(),
            stderr: stderr.into(),
            exit: Some(exit),
        })
    }

    #[tokio::test]
    async fn the_host_checks_stop_at_the_first_that_fails() {
        let v = check_values(&raw(
            "/srv/shop",
            "/srv/shop/compose.yaml",
            "/srv/shop/.env",
        ))
        .unwrap();

        let (asked, run) = host(vec![
            // A banner of the login's shell comes first.
            out("Welcome!\nmightyconsole-exec\n2.32.1\n", "", 0),
            out(
                "Welcome!\nmightyconsole-exec\nok 2150 1731913740\nok 12 1731913740\n",
                "",
                0,
            ),
        ]);
        let facts = host_checks(&v, run).await.unwrap().unwrap();
        assert_eq!(facts.version.as_deref(), Some("2.32.1"));
        assert_eq!(
            facts.file,
            Some(UpFile {
                path: "/srv/shop/compose.yaml".into(),
                size: Some(2150),
                modified_ms: Some(1_731_913_740_000)
            })
        );
        let asked = asked.lock().unwrap().clone();
        assert_eq!(
            asked[0],
            "echo mightyconsole-exec; docker compose version --short"
        );
        assert!(
            asked[1].contains("test -f '/srv/shop/compose.yaml'")
                && asked[1].contains("test -f '/srv/shop/.env'")
        );

        // The host refuses the exec: nothing else is asked.
        let refusal = ToolError::new(ToolErrorKind::Forbidden, TOOL, "refused");
        let (asked, run) = host(vec![Err(refusal)]);
        assert_eq!(
            host_checks(&v, run).await.unwrap(),
            Err(UpFailure::Exec {
                refused: true,
                said: None
            })
        );
        assert_eq!(asked.lock().unwrap().len(), 1);

        // A forced command answers instead.
        let (_, run) = host(vec![out("This account is for Docker only.\n", "", 1)]);
        assert_eq!(
            host_checks(&v, run).await.unwrap(),
            Err(UpFailure::Exec {
                refused: false,
                said: Some("This account is for Docker only.".into())
            })
        );

        // No Compose plugin, or Compose 1.
        let (asked, run) = host(vec![out(
            "mightyconsole-exec\n",
            "docker: 'compose' is not a docker command.\nSee 'docker --help'\n",
            1,
        )]);
        assert_eq!(
            host_checks(&v, run).await.unwrap(),
            Err(UpFailure::Compose {
                exit_code: Some(1),
                said: "See 'docker --help'".into()
            })
        );
        assert_eq!(asked.lock().unwrap().len(), 1);
        let (_, run) = host(vec![out("mightyconsole-exec\n1.29.2\n", "", 0)]);
        assert!(matches!(
            host_checks(&v, run).await.unwrap(),
            Err(UpFailure::Compose { .. })
        ));

        // A missing file names it.
        let (_, run) = host(vec![
            out("mightyconsole-exec\nv2.40.0\n", "", 0),
            out("mightyconsole-exec\nok 10 1\nmissing\n", "", 0),
        ]);
        assert_eq!(
            host_checks(&v, run).await.unwrap(),
            Err(UpFailure::Files {
                file: "/srv/shop/.env".into()
            })
        );

        // Another error is the call's.
        let (_, run) = host(vec![Err(ToolError::new(
            ToolErrorKind::Connect,
            TOOL,
            "lost",
        ))]);
        assert!(host_checks(&v, run).await.is_err());
    }

    #[test]
    fn the_audit_fields_hold_the_longest_command_whole() {
        // 3-byte characters, so that the pieces do not end on a multiple of 256.
        let values = |n: usize| raw("/srv/shop", &format!("/{}", "\u{20ac}".repeat(n)), "");
        let longest = (1..MAX_COMMAND_BYTES)
            .rev()
            .find_map(|n| check_values(&values(n)).ok())
            .unwrap();
        let line = line(&command(&longest, true, true));
        assert!(line.len() > MAX_COMMAND_BYTES - 3, "{}", line.len());
        let over = longest.config_files[0].chars().count();
        assert_eq!(
            check_values(&values(over)),
            Err((UpField::ConfigFiles, UpProblem::TooLong))
        );

        let ended = Ended {
            end: UpEnd::Exited,
            exit: Some(0),
            lines: 0,
            dropped: 0,
            duration_ms: 1,
        };
        let mut notes = notes("01D", "lab@h:22", "shop", &line);
        let whole: String = notes
            .iter()
            .filter(|(k, _)| k.starts_with("command"))
            .map(|(_, v)| v.as_str())
            .collect();
        assert_eq!(whole, line);
        // With `tool` and `procedure`, as `Event::HostCommand` writes them.
        notes.extend(end_notes(&ended));
        notes.extend([("tool", TOOL.into()), ("procedure", "p".into())]);
        assert!(AuditDetail::new(notes).is_ok());
    }

    #[test]
    fn the_end_of_up_is_in_the_audit_fields() {
        let ended = Ended {
            end: UpEnd::StoppedWaiting,
            exit: None,
            lines: 3,
            dropped: 0,
            duration_ms: 1_800_000,
        };
        assert_eq!(
            end_notes(&ended),
            vec![
                (
                    "end",
                    "stopped waiting; it may still run on the host".to_owned()
                ),
                ("duration_ms", "1800000".to_owned())
            ]
        );
        assert_eq!(compose_version("v2.32.1\n").as_deref(), Some("v2.32.1"));
        assert_eq!(compose_version("5.0.0").as_deref(), Some("5.0.0"));
        assert_eq!(compose_version("1.29.2"), None);
        assert_eq!(compose_version("garbage"), None);
    }
}
