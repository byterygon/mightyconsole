//! Statements (DOC-33 §4, §5.2, §6): `db.query.classify`, and the three streams that run one
//! statement on a query tab's session, `db.query.read` (`db.read`), `db.query.write`
//! (`db.write`) and `db.query.destroy` (`db.destroy`).
//!
//! - **The risk selects the permission** (DOC-33 Open question 12). Each stream classifies the
//!   statement again ([`classify`]) and refuses one whose risk is above its own
//!   ([`DbQueryError::NeedsProcedure`], naming the procedure that may run it), and text that is
//!   not exactly one statement. The UI's `classify` only shapes the screen.
//! - **Destructive** statements go through DOC-25's confirmation: `db.query.destroy` names the
//!   connection in `connectionName`, which is the phrase to type (the whole name, Open questions
//!   1 and 21), and the server refuses a name that is not the connection's.
//! - **Running**: autocommit, one statement per run (DOC-18 Decision 11), one at a time per
//!   session. A read-write session is checked for `standard_conforming_strings` before each
//!   statement ([`super::sessions::check_standard_strings`]). Cancel (the stream's cancel, a
//!   deadline, the handle's release) sends the driver's cancel request on a socket of its own,
//!   through the same line.
//! - **Results**: the driver's Arrow IPC stream is decoded and encoded again by
//!   [`ArrowSink`], which cuts batches by bytes to [`CHUNK_BYTES`] (never above the frame limit);
//!   the driver is pulled only when the client has a credit. The columns of user-defined types get
//!   their type's name for the grid's header ([`headers`]).
//! - **Audit** (§6): `db.query.write` and `db.query.destroy` are recorded at admission and
//!   completion (by their risk); the completion carries `kind`, `sql_sha256` and `rows` (rows
//!   affected), and the approval id of a confirmed Destructive call (the audit sink). Never the
//!   SQL text or rows read. `db.query.read` is an ordinary read. A refusal by the handler
//!   ([`refusal`]) is recorded on all three with its `reason` (DOC-33 Open question 34).
//! - The confirmation's name is the profile's as the session loaded it.
//!
//! - **Export** (`db.export`, mounted on `db`): only a statement classified Read, because it runs
//!   the statement again (DOC-33 Open question 13), on one of the caller's sessions (READ ONLY for
//!   a viewer). The result is encoded as CSV, TSV or JSON Lines ([`super::export`]) and streamed in
//!   chunks of at most [`EXPORT_CHUNK_BYTES`], pulled only against credits, up to
//!   [`MAX_EXPORT_BYTES`] (an error names the cap). Always audited as a download: `format`,
//!   `rows`, `bytes`, `sql_sha256`; a refusal with its `reason`.
//!
//! - **Explain** (`db.explain.read` / `write` / `destroy`, DOC-19 §3.2): the same classification,
//!   permission and confirmation as a run of the statement (OQ 41); the server writes the `EXPLAIN`
//!   itself and refuses a text that already starts with it. `analyze` runs the statement, so it is
//!   refused above Read (OQ 42). The plan's JSON is at most [`MAX_PLAN_BYTES`] and
//!   [`MAX_PLAN_DEPTH`] levels deep; it holds literals, so it goes to the caller only, never to a
//!   log or the audit log.
//!
//! Errors keep DOC-18's `QueryError` shape ([`DbQueryError`]).

use std::sync::Arc;

use ambidex::arrow::{ArrowSink, ArrowSinkError};
use ambidex::{BinarySink, Code, Ctx, DomainError, RpcError, rpc};
use arrow_array::RecordBatch;
use arrow_array::cast::AsArray as _;
use arrow_schema::SchemaRef;
use db_driver::{DbError, ExecuteOptions, NextItem};
use db_driver_postgres::AccessMode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use ts_rs::TS;

use super::classify::{Classification, SqlRisk, classify};
use super::export::{
    EncodeError, ExportFormat, ExportOptionsInput, FileEncoder, IpcDecoder, MAX_EXPORT_BYTES,
};
use super::introspect::headers;
use super::sessions::{StringsCheck, check_standard_strings};
use super::{DbConnection, TOOL};
use crate::audit::Note;
use crate::core::{ErrorHop, Hub, ToolError, ToolResult};

/// Arrow chunks sent to the client are at most this large (the frame limit when it is lower).
pub const CHUNK_BYTES: usize = 4 * 1024 * 1024;

/// Export chunks are at most this large (the frame limit when it is lower).
pub const EXPORT_CHUNK_BYTES: usize = 1024 * 1024;

/// The largest plan `db.explain.*` sends.
pub const MAX_PLAN_BYTES: usize = 4 * 1024 * 1024;

/// The deepest nesting of a plan's JSON (a step of the plan is two levels).
pub const MAX_PLAN_DEPTH: usize = 256;

/// What the server puts before the statement: parenthesised options, so that only a statement
/// PostgreSQL can explain may follow.
const EXPLAIN: &str = "EXPLAIN (FORMAT JSON) ";
const EXPLAIN_ANALYZE: &str = "EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ";

/// How long a cancelled statement may take to end before its session is given up.
pub(super) const CANCEL_SETTLE: std::time::Duration = std::time::Duration::from_secs(10);

/// Statements that end a transaction: they run without the strings check, so a session whose
/// transaction failed can still roll it back.
const TRANSACTION_END: [&str; 4] = ["ROLLBACK", "ABORT", "COMMIT", "END"];

/// The procedure that may run a statement of `risk`.
pub fn procedure_for(risk: SqlRisk) -> &'static str {
    match risk {
        SqlRisk::Read => "db.query.read",
        SqlRisk::Write => "db.query.write",
        SqlRisk::Destructive => "db.query.destroy",
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbClassifyInput {
    pub conn_id: String,
    pub sql: String,
}

/// Input of `db.query.read` and `db.query.write`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbQueryInput {
    pub conn_id: String,
    pub session_id: String,
    /// One statement.
    pub sql: String,
    /// Row limit for this run; `null` is unlimited (DOC-18 Decision 13).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub max_rows: Option<u64>,
}

/// Input of `db.query.destroy`: also the connection's name, the phrase of the confirmation.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbDestroyInput {
    pub conn_id: String,
    pub session_id: String,
    pub sql: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub max_rows: Option<u64>,
    /// The connection's (profile's) name, whole: what the person types to confirm.
    pub connection_name: String,
}

/// Input of `db.explain.read` and `db.explain.write`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbExplainInput {
    pub conn_id: String,
    pub session_id: String,
    /// One statement, without `EXPLAIN`.
    pub sql: String,
    /// Run the statement and measure it (`EXPLAIN ANALYZE`); only for a Read statement.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub analyze: Option<bool>,
}

/// Input of `db.explain.destroy`: also the connection's name, the phrase of the confirmation.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbExplainDestroyInput {
    pub conn_id: String,
    pub session_id: String,
    pub sql: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub analyze: Option<bool>,
    /// The connection's (profile's) name, whole: what the person types to confirm.
    pub connection_name: String,
}

/// Input of `db.export`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbExportInput {
    pub conn_id: String,
    pub session_id: String,
    /// One Read statement: the export runs it again.
    pub sql: String,
    pub format: ExportFormat,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub options: Option<ExportOptionsInput>,
    /// Row limit for this export; `null` is unlimited (the 256 MiB cap still holds).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub max_rows: Option<u64>,
}

/// The end of an export.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbExportSummary {
    pub rows: u64,
    pub bytes: u64,
}

/// The end of a run (Ambidex §13's summary).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbQuerySummary {
    pub rows_affected: Option<u64>,
    pub rows_returned: Option<u64>,
    pub elapsed_ms: u64,
    pub notices: Vec<String>,
    /// `maxRows` cut the result short.
    pub truncated: bool,
    /// The classifier's kind of the statement.
    pub statement_kind: String,
    pub risk: SqlRisk,
}

/// Typed errors of `db.query.read` / `write` / `destroy` (DOC-18's `QueryError`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(tag = "kind", rename_all_fields = "camelCase")]
pub enum DbQueryError {
    /// The statement does not parse; `position` is a one-based character offset.
    Syntax {
        message: String,
        position: Option<u64>,
        sqlstate: Option<String>,
    },
    Database {
        message: String,
        sqlstate: Option<String>,
        vendor_code: Option<String>,
        /// The table (`schema.table`) and the constraint the error is about: names, never
        /// values. The server's detail can quote a row, so it is not sent (DOC-33 OQ 60).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        table: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        constraint: Option<String>,
    },
    /// The database session is gone, or the statement could not be sent.
    Connection {
        message: String,
        /// The hop of the connection's path that failed, when a dial did (DOC-33 OQ 60).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        hop: Option<ErrorHop>,
    },
    Cancelled,
    Unsupported {
        message: String,
    },
    /// The statement's risk is above this procedure's: `procedure` may run it.
    NeedsProcedure {
        procedure: String,
        risk: SqlRisk,
        statement_kind: String,
    },
    /// A run takes exactly one statement.
    OneStatement {
        statements: u32,
    },
    /// `connectionName` is not the connection's name.
    WrongConnectionName,
    /// The session has `standard_conforming_strings` off.
    StandardStringsOff,
    /// `db.export` runs the statement again, so it takes only a Read statement.
    ExportNeedsRead {
        risk: SqlRisk,
        statement_kind: String,
    },
    /// The export reached the largest download, `maxBytes`.
    TooLarge {
        max_bytes: u64,
    },
    /// The text to explain starts with `EXPLAIN` itself.
    ExplainOfExplain,
    /// `EXPLAIN ANALYZE` runs the statement, so it takes only a Read statement.
    ExplainAnalyzeNeedsRead {
        risk: SqlRisk,
        statement_kind: String,
    },
    /// No such session (closed, or another connection's), or the connection is gone.
    NotFound,
}

impl DomainError for DbQueryError {
    fn code(&self) -> Code {
        match self {
            DbQueryError::Syntax { .. }
            | DbQueryError::NeedsProcedure { .. }
            | DbQueryError::OneStatement { .. }
            | DbQueryError::WrongConnectionName
            | DbQueryError::ExportNeedsRead { .. }
            | DbQueryError::ExplainOfExplain
            | DbQueryError::ExplainAnalyzeNeedsRead { .. } => Code::InvalidArgument,
            DbQueryError::TooLarge { .. } => Code::ResourceExhausted,
            DbQueryError::Database { .. } | DbQueryError::StandardStringsOff => {
                Code::FailedPrecondition
            }
            DbQueryError::Connection { .. } => Code::Unavailable,
            DbQueryError::Cancelled => Code::Cancelled,
            DbQueryError::Unsupported { .. } => Code::Unimplemented,
            DbQueryError::NotFound => Code::NotFound,
        }
    }

    fn message(&self) -> String {
        match self {
            DbQueryError::Syntax { message, .. }
            | DbQueryError::Database { message, .. }
            | DbQueryError::Connection { message, .. }
            | DbQueryError::Unsupported { message } => message.clone(),
            DbQueryError::Cancelled => "cancelled".into(),
            DbQueryError::NeedsProcedure { procedure, .. } => {
                format!("this statement needs {procedure}")
            }
            DbQueryError::OneStatement { statements } => {
                format!("a run takes one statement, not {statements}")
            }
            DbQueryError::WrongConnectionName => {
                "connectionName is not this connection's name".into()
            }
            DbQueryError::StandardStringsOff => {
                "standard_conforming_strings is off in this session; Mightyconsole runs statements \
                 only with it on"
                    .into()
            }
            DbQueryError::ExportNeedsRead { .. } => {
                "export runs Read statements only, because it runs the statement again: run this \
                 one in the query tab"
                    .into()
            }
            DbQueryError::ExplainOfExplain => {
                "write the statement without EXPLAIN: Mightyconsole adds it".into()
            }
            DbQueryError::ExplainAnalyzeNeedsRead { .. } => {
                "EXPLAIN ANALYZE runs the statement, so it takes Read statements only: run it in \
                 the query tab"
                    .into()
            }
            DbQueryError::TooLarge { max_bytes } => format!(
                "the export is larger than {} MiB, the most a download takes: narrow the \
                 statement or set a row limit",
                max_bytes / (1024 * 1024)
            ),
            DbQueryError::NotFound => "unknown session".into(),
        }
    }

    fn retryable(&self) -> bool {
        matches!(self, DbQueryError::Connection { .. })
    }
}

type QueryResult<T> = Result<T, RpcError<DbQueryError>>;

/// The audit `reason` of a refusal by the handler (DOC-33 Open question 34); `None` for an error
/// that is not one.
pub fn refusal(e: &DbQueryError) -> Option<&'static str> {
    match e {
        DbQueryError::NeedsProcedure { .. } => Some("needs_procedure"),
        DbQueryError::OneStatement { .. } => Some("one_statement"),
        DbQueryError::WrongConnectionName => Some("wrong_confirmation_name"),
        DbQueryError::StandardStringsOff => Some("standard_conforming_strings_off"),
        DbQueryError::ExportNeedsRead { .. } => Some("export_not_read"),
        DbQueryError::ExplainOfExplain => Some("explain_of_explain"),
        DbQueryError::ExplainAnalyzeNeedsRead { .. } => Some("explain_analyze_not_read"),
        _ => None,
    }
}

/// The typed error of a driver failure during a statement; `dial` is why the session's broker
/// could not dial since the statement began (the socket of a cancel, at its deadline), if it did.
fn query_error(e: DbError, dial: Option<ToolError>) -> RpcError<DbQueryError> {
    let connection = |message: &str| DbQueryError::Connection {
        message: message.into(),
        hop: dial.and_then(|e| e.hop),
    };
    match e {
        DbError::InvalidQuery(q) => DbQueryError::Syntax {
            message: q.message,
            position: q.position,
            sqlstate: q.sqlstate,
        },
        DbError::DatabaseError(q) => {
            let object = q.object.map(|o| *o).unwrap_or_default();
            DbQueryError::Database {
                message: q.message,
                sqlstate: q.sqlstate,
                vendor_code: q.vendor_code,
                table: object.table,
                constraint: object.constraint,
            }
        }
        DbError::Cancelled => DbQueryError::Cancelled,
        DbError::PermissionDenied => connection("the connection was refused"),
        DbError::ConnectionLost | DbError::AuthenticationFailed | DbError::TlsFailed => {
            connection("connection lost")
        }
        DbError::Timeout => connection("the database did not answer in time"),
        DbError::Unsupported(message) => DbQueryError::Unsupported { message },
        DbError::Internal => return RpcError::new(Code::Internal, "internal error"),
    }
    .into()
}

fn sink_error(e: ArrowSinkError) -> RpcError<DbQueryError> {
    RpcError::new(e.code(), e.to_string())
}

/// Milliseconds left until the call's deadline, for the driver's own deadline.
fn remaining_ms(ctx: &Ctx) -> Option<u64> {
    ctx.deadline().map(|deadline| {
        u64::try_from(
            deadline
                .saturating_duration_since(tokio::time::Instant::now())
                .as_millis(),
        )
        .unwrap_or(u64::MAX)
    })
}

/// SHA-256 of the statement's text, in hex: what the audit log keeps of it.
pub fn sql_sha256(sql: &str) -> String {
    Sha256::digest(sql.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

/// One run: what the three streams share.
struct Run<'a> {
    conn_id: &'a str,
    session_id: &'a str,
    sql: &'a str,
    max_rows: Option<u64>,
    /// The highest risk the procedure may run.
    allowed: SqlRisk,
    /// `db.query.destroy`'s `connectionName`.
    connection_name: Option<&'a str>,
    /// `db.export`: only a Read statement, because it runs again (Open question 13).
    export: bool,
    /// `db.explain.*`: the statement's plan instead of its rows; `true` runs it (`ANALYZE`).
    explain: Option<bool>,
}

/// Where a run's rows go: Arrow chunks for the grid, or a file's bytes for a download.
enum Output {
    Arrow(Option<ArrowSink>),
    File(FileOut),
    /// `db.explain.*`: the plan's JSON, kept whole and checked before any of it is sent.
    Plan(BinarySink, String),
}

/// The bytes of an export, sent in chunks of at most [`EXPORT_CHUNK_BYTES`] (never above the frame
/// limit), and counted against [`MAX_EXPORT_BYTES`].
struct FileOut {
    sink: BinarySink,
    encoder: FileEncoder,
    pending: Vec<u8>,
    /// Bytes encoded so far: what the cap is counted against.
    bytes: u64,
    /// Bytes the client was sent: what the audit log and the summary say.
    sent: u64,
    chunk: usize,
}

impl FileOut {
    /// What the encoder may still produce before the cap.
    fn budget(&self) -> u64 {
        MAX_EXPORT_BYTES.saturating_sub(self.bytes)
    }

    async fn write(&mut self, encoded: Vec<u8>) -> QueryResult<()> {
        if encoded.len() as u64 > self.budget() {
            return Err(DbQueryError::TooLarge {
                max_bytes: MAX_EXPORT_BYTES,
            }
            .into());
        }
        self.bytes += encoded.len() as u64;
        self.pending.extend_from_slice(&encoded);
        // Whole chunks go out; the rest waits for more.
        let full = self.pending.len() / self.chunk * self.chunk;
        if full > 0 {
            let rest = self.pending.split_off(full);
            let body = std::mem::replace(&mut self.pending, rest);
            for chunk in body.chunks(self.chunk) {
                self.send(chunk.to_vec()).await?;
            }
        }
        Ok(())
    }

    async fn send(&mut self, chunk: Vec<u8>) -> QueryResult<()> {
        let n = chunk.len() as u64;
        self.sink.send(chunk).await.map_err(ended)?;
        self.sent += n;
        Ok(())
    }
}

/// The plan is in the one column of the result, as text.
fn push_plan(json: &mut String, batch: &RecordBatch) -> QueryResult<()> {
    let internal = || RpcError::new(Code::Internal, "internal error");
    let column = batch.columns().first().ok_or_else(internal)?;
    let column = column.as_string_opt::<i32>().ok_or_else(internal)?;
    for part in column.iter().flatten() {
        if json.len() + part.len() > MAX_PLAN_BYTES {
            return Err(DbQueryError::Unsupported {
                message: format!(
                    "the plan is larger than {} MiB",
                    MAX_PLAN_BYTES / (1024 * 1024)
                ),
            }
            .into());
        }
        json.push_str(part);
    }
    Ok(())
}

/// How deep the arrays and objects of a JSON text nest, without parsing it.
fn json_depth(json: &str) -> usize {
    let (mut depth, mut deepest, mut string, mut escaped) = (0usize, 0, false, false);
    for byte in json.bytes() {
        match byte {
            _ if escaped => escaped = false,
            b'\\' if string => escaped = true,
            b'"' => string = !string,
            b'[' | b'{' if !string => {
                depth += 1;
                deepest = deepest.max(depth);
            }
            b']' | b'}' if !string => depth = depth.saturating_sub(1),
            _ => {}
        }
    }
    deepest
}

fn ended(e: ambidex::StreamEnded) -> RpcError<DbQueryError> {
    RpcError::new(e.code(), e.to_string())
}

impl Output {
    // `&mut`: the future must be Send, and the Parquet writer is not Sync.
    async fn ready(&mut self) -> QueryResult<()> {
        match self {
            Output::Arrow(Some(out)) => out.ready().await.map_err(sink_error),
            Output::Arrow(None) => Ok(()),
            Output::File(f) => f.sink.ready().await.map_err(ended),
            Output::Plan(sink, _) => sink.ready().await.map_err(ended),
        }
    }

    async fn batches(&mut self, batches: Vec<RecordBatch>) -> QueryResult<()> {
        match self {
            Output::Arrow(out) => {
                if let Some(out) = out {
                    for batch in &batches {
                        out.send(batch).await.map_err(sink_error)?;
                    }
                }
            }
            Output::File(f) => {
                for batch in &batches {
                    let budget = f.budget();
                    let encoded = f.encoder.encode(batch, budget).map_err(encode_error)?;
                    f.write(encoded).await?;
                }
            }
            Output::Plan(_, json) => {
                for batch in &batches {
                    push_plan(json, batch)?;
                }
            }
        }
        Ok(())
    }

    async fn finish(&mut self, schema: Option<SchemaRef>) -> QueryResult<()> {
        match self {
            Output::Arrow(out) => {
                if let Some(mut out) = out.take() {
                    // A result without rows still gives the client its columns.
                    if let Some(schema) = schema {
                        out.start(&schema).await.map_err(sink_error)?;
                    }
                    out.finish().await.map_err(sink_error)?;
                }
            }
            Output::File(f) => {
                // A result without rows still gets its header; a binary file its footer.
                let end = f.encoder.finish(schema).map_err(encode_error)?;
                f.write(end).await?;
                if !f.pending.is_empty() {
                    let rest = std::mem::take(&mut f.pending);
                    f.send(rest).await?;
                }
            }
            Output::Plan(sink, json) => {
                if json_depth(json) > MAX_PLAN_DEPTH {
                    return Err(DbQueryError::Unsupported {
                        message: format!("the plan is nested deeper than {MAX_PLAN_DEPTH} levels"),
                    }
                    .into());
                }
                let chunk = sink.max_chunk_bytes().clamp(1, EXPORT_CHUNK_BYTES);
                for part in json.as_bytes().chunks(chunk) {
                    sink.send(part.to_vec()).await.map_err(ended)?;
                }
            }
        }
        Ok(())
    }
}

fn encode_error(e: EncodeError) -> RpcError<DbQueryError> {
    match e {
        EncodeError::Decode => RpcError::new(Code::Internal, "internal error"),
        EncodeError::UnsupportedType | EncodeError::Unrepresentable(_) | EncodeError::NoColumns => {
            DbQueryError::Unsupported {
                message: e.to_string(),
            }
            .into()
        }
        EncodeError::TooLarge => DbQueryError::TooLarge {
            max_bytes: MAX_EXPORT_BYTES,
        }
        .into(),
    }
}

/// `db.query.*`.
pub struct DbQueryApi(pub Arc<Hub>);

impl DbQueryApi {
    /// Runs `run` and, for the audited procedures, leaves the completion's detail.
    async fn audited(
        &self,
        ctx: &Ctx,
        run: Run<'_>,
        sink: BinarySink,
    ) -> QueryResult<DbQuerySummary> {
        let c = classify(run.sql);
        let statement = || {
            let sha256 = sql_sha256(run.sql);
            let fields = vec![("kind", c.kind.clone()), ("sql_sha256", sha256)];
            self.0.audit_notes().add(ctx, fields);
        };
        // Write and Destructive calls are recorded by their risk; a refusal is recorded on any
        // of the three (the `reason` makes the sink keep a Read completion, Open question 34).
        let recorded = run.allowed > SqlRisk::Read;
        if recorded {
            // Before the statement runs: the engine drops a call 1 s after its cancel, which the
            // database may answer later (Open question 72).
            statement();
        }
        let mut out = match run.explain {
            Some(_) => Output::Plan(sink, String::new()),
            None => Output::Arrow(Some(ArrowSink::new(sink).with_max_chunk_bytes(CHUNK_BYTES))),
        };
        let result = self.execute(ctx, &run, &c, &mut out).await;
        let refused = result
            .as_ref()
            .err()
            .and_then(|e| e.details.as_ref())
            .and_then(refusal);
        if let Some(reason) = refused {
            if !recorded {
                statement();
            }
            let fields = vec![("reason", reason.to_owned())];
            self.0.audit_notes().add(ctx, fields);
        } else if recorded
            && run.explain.is_none()
            && let Ok(Some(rows)) = result.as_ref().map(|s| s.rows_affected)
        {
            self.0
                .audit_notes()
                .add(ctx, vec![("rows", rows.to_string())]);
        }
        result
    }

    /// `db.export`: the statement's result as a file, streamed for the browser to save; always
    /// audited with `format`, `rows`, `bytes` and `sql_sha256`.
    pub async fn export(
        &self,
        ctx: &Ctx,
        input: DbExportInput,
        sink: BinarySink,
    ) -> QueryResult<DbExportSummary> {
        // Before the statement runs, as in `audited`.
        self.0.audit_notes().add(
            ctx,
            vec![
                ("format", input.format.as_str().to_owned()),
                ("sql_sha256", sql_sha256(&input.sql)),
            ],
        );
        let options = input.options.clone().unwrap_or_default().resolve();
        if let Some((field, why)) = options.problem() {
            // A refusal like the others: one entry with its reason (Open question 34).
            self.0
                .audit_notes()
                .add(ctx, vec![("reason", "bad_options".to_owned())]);
            return Err(RpcError::new(
                Code::InvalidArgument,
                format!("options.{field}: {why}"),
            ));
        }
        let c = classify(&input.sql);
        let run = Run {
            conn_id: &input.conn_id,
            session_id: &input.session_id,
            sql: &input.sql,
            max_rows: input.max_rows,
            allowed: SqlRisk::Read,
            connection_name: None,
            export: true,
            explain: None,
        };
        let chunk = sink.max_chunk_bytes().clamp(1, EXPORT_CHUNK_BYTES);
        let mut out = Output::File(FileOut {
            sink,
            encoder: FileEncoder::new(input.format, options),
            pending: Vec::new(),
            bytes: 0,
            sent: 0,
            chunk,
        });
        let result = self.execute(ctx, &run, &c, &mut out).await;
        let Output::File(file) = out else {
            unreachable!("an export writes a file")
        };
        let mut notes: Vec<Note> = vec![
            ("rows", file.encoder.rows().to_string()),
            ("bytes", file.sent.to_string()),
        ];
        let refused = result
            .as_ref()
            .err()
            .and_then(|e| e.details.as_ref())
            .and_then(refusal);
        if let Some(reason) = refused {
            notes.push(("reason", reason.to_owned()));
        }
        self.0.audit_notes().add(ctx, notes);
        result.map(|_| DbExportSummary {
            rows: file.encoder.rows(),
            bytes: file.sent,
        })
    }

    async fn execute(
        &self,
        ctx: &Ctx,
        run: &Run<'_>,
        c: &Classification,
        out: &mut Output,
    ) -> QueryResult<DbQuerySummary> {
        if c.statements != 1 {
            return Err(DbQueryError::OneStatement {
                statements: c.statements,
            }
            .into());
        }
        if run.export && c.risk > SqlRisk::Read {
            return Err(DbQueryError::ExportNeedsRead {
                risk: c.risk,
                statement_kind: c.kind.clone(),
            }
            .into());
        }
        // The classifier's first word, past any comment: PostgreSQL would take one `EXPLAIN`
        // only, and the person's own would not be the server's.
        if run.explain.is_some() && c.kind.starts_with("EXPLAIN") {
            return Err(DbQueryError::ExplainOfExplain.into());
        }
        // Before the permission: no procedure may run this one (OQ 42).
        if run.explain == Some(true) && c.risk > SqlRisk::Read {
            return Err(DbQueryError::ExplainAnalyzeNeedsRead {
                risk: c.risk,
                statement_kind: c.kind.clone(),
            }
            .into());
        }
        if c.risk > run.allowed {
            let procedure = match run.explain {
                Some(_) => procedure_for(c.risk).replacen("db.query", "db.explain", 1),
                None => procedure_for(c.risk).into(),
            };
            return Err(DbQueryError::NeedsProcedure {
                procedure,
                risk: c.risk,
                statement_kind: c.kind.clone(),
            }
            .into());
        }
        let (handle, _busy) = self
            .0
            .busy::<DbConnection>(&ctx.session().id, TOOL, run.conn_id)
            .map_err(|_| DbQueryError::NotFound)?;
        let session = handle
            .value
            .session(run.session_id)
            .ok_or(DbQueryError::NotFound)?;
        if run.connection_name.is_some_and(|name| name != session.name) {
            return Err(DbQueryError::WrongConnectionName.into());
        }
        let _turn = session.turn.lock().await;
        // What an earlier statement's cancel failed with is not this one's.
        session.broker.take_failure();
        let failed = |e| query_error(e, session.broker.take_failure());
        if session.access == AccessMode::ReadWrite
            && (run.explain.is_some() || !TRANSACTION_END.contains(&c.kind.as_str()))
        {
            match check_standard_strings(&session).await {
                Ok(()) => {}
                Err(StringsCheck::Off) => return Err(DbQueryError::StandardStringsOff.into()),
                Err(StringsCheck::Failed(e)) => return Err(failed(e)),
            }
        }
        let op = session.next_operation();
        let opts = ExecuteOptions {
            max_rows: run.max_rows,
            deadline_ms: remaining_ms(ctx),
            batch_size_hint: None,
        };
        let prefix = match run.explain {
            Some(true) => EXPLAIN_ANALYZE,
            Some(false) => EXPLAIN,
            None => "",
        };
        // PostgreSQL counts an error's position in the text it got: take the prefix off.
        let failed = |e| {
            let e = match e {
                DbError::InvalidQuery(mut q) => {
                    let added = prefix.len() as u64;
                    q.position = q.position.map(|p| p.saturating_sub(added).max(1));
                    DbError::InvalidQuery(q)
                }
                e => e,
            };
            failed(e)
        };
        let mut stream = session
            .conn
            .execute(&op, &format!("{prefix}{}", run.sql), opts)
            .await
            .map_err(failed)?;
        let mut decoder = IpcDecoder::new();
        // The result's schema with the names of its types, for the grid's headers.
        let mut named: Option<SchemaRef> = None;
        let undecodable = || RpcError::new(Code::Internal, "internal error");
        loop {
            // Pull the driver only when the client has room.
            out.ready().await?;
            let cancelled = async || {
                tokio::select! {
                    () = ctx.cancelled() => {}
                    () = handle.token.cancelled() => {}
                }
            };
            // The pull is never dropped half-way: that would leave the session's wire mid-message
            // (the driver then calls it lost). On cancel, the request goes out on its own socket
            // and the pull goes on until the statement ends.
            let item = {
                let next = stream.next();
                tokio::pin!(next);
                tokio::select! {
                    biased;
                    item = &mut next => item,
                    () = cancelled() => {
                        let _ = session.conn.cancel(&op).await;
                        let _ = tokio::time::timeout(CANCEL_SETTLE, &mut next).await;
                        return Err(DbQueryError::Cancelled.into());
                    }
                }
            };
            let item = item.map_err(failed)?;
            let batches = match &item {
                Some(NextItem::Chunk(chunk)) => decoder.push(chunk).map_err(|_| undecodable())?,
                _ => Vec::new(),
            };
            if named.is_none()
                && let Some(schema) = decoder.schema()
            {
                named = Some(match out {
                    // Without the names on a cancel: the next pull ends the statement.
                    Output::Arrow(_) => tokio::select! {
                        named = headers(&handle.value, schema) => named,
                        () = cancelled() => Arc::clone(schema),
                    },
                    // A file's header is the columns' names alone; a plan has none.
                    Output::File(_) | Output::Plan(..) => Arc::clone(schema),
                });
            }
            match item {
                Some(NextItem::Chunk(_)) => {
                    let batches = batches
                        .into_iter()
                        .map(|b| match &named {
                            Some(schema) => b.with_schema(Arc::clone(schema)),
                            None => Ok(b),
                        })
                        .collect::<Result<_, _>>()
                        .map_err(|_| undecodable())?;
                    out.batches(batches).await?;
                }
                Some(NextItem::Finished(summary)) => {
                    out.finish(named).await?;
                    return Ok(DbQuerySummary {
                        rows_affected: summary.rows_affected,
                        rows_returned: summary.rows_returned,
                        elapsed_ms: summary.elapsed_ms,
                        notices: summary.notices,
                        truncated: summary.truncated,
                        statement_kind: c.kind.clone(),
                        risk: c.risk,
                    });
                }
                None => {
                    return Err(DbQueryError::Connection {
                        message: "the driver ended the result early".into(),
                        hop: None,
                    }
                    .into());
                }
            }
        }
    }
}

#[rpc::router(namespace = "db.query")]
impl DbQueryApi {
    /// The fail-closed classification the server applies before running: the UI calls the
    /// procedure it names.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn classify(&self, ctx: Ctx, input: DbClassifyInput) -> ToolResult<Classification> {
        // The handle must be live: it names the connection.
        self.0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        Ok(classify(&input.sql))
    }

    /// Runs one Read statement.
    #[rpc::stream(
        perm = "db.read",
        risk = Risk::Read,
        timeout_default = "5m",
        timeout_max = "1h"
    )]
    async fn read(
        &self,
        ctx: Ctx,
        input: DbQueryInput,
        sink: BinarySink,
    ) -> QueryResult<DbQuerySummary> {
        let run = Run {
            conn_id: &input.conn_id,
            session_id: &input.session_id,
            sql: &input.sql,
            max_rows: input.max_rows,
            allowed: SqlRisk::Read,
            connection_name: None,
            export: false,
            explain: None,
        };
        self.audited(&ctx, run, sink).await
    }

    /// Runs one Read or Write statement.
    #[rpc::stream(
        perm = "db.write",
        risk = Risk::Write,
        timeout_default = "5m",
        timeout_max = "1h"
    )]
    async fn write(
        &self,
        ctx: Ctx,
        input: DbQueryInput,
        sink: BinarySink,
    ) -> QueryResult<DbQuerySummary> {
        let run = Run {
            conn_id: &input.conn_id,
            session_id: &input.session_id,
            sql: &input.sql,
            max_rows: input.max_rows,
            allowed: SqlRisk::Write,
            connection_name: None,
            export: false,
            explain: None,
        };
        self.audited(&ctx, run, sink).await
    }

    /// Runs one statement of any risk, after the confirmation of the connection's name.
    #[rpc::stream(
        perm = "db.destroy",
        risk = Risk::Destructive,
        timeout_default = "5m",
        timeout_max = "1h"
    )]
    async fn destroy(
        &self,
        ctx: Ctx,
        input: DbDestroyInput,
        sink: BinarySink,
    ) -> QueryResult<DbQuerySummary> {
        let run = Run {
            conn_id: &input.conn_id,
            session_id: &input.session_id,
            sql: &input.sql,
            max_rows: input.max_rows,
            allowed: SqlRisk::Destructive,
            connection_name: Some(&input.connection_name),
            export: false,
            explain: None,
        };
        self.audited(&ctx, run, sink).await
    }
}

/// `db.explain.*`: the plan of one statement, as the JSON PostgreSQL wrote (DOC-19 §3.2), under
/// the permission of the statement's risk, as a run (DOC-33 §4, OQ 41).
pub struct DbExplainApi(pub Arc<Hub>);

#[rpc::router(namespace = "db.explain")]
impl DbExplainApi {
    /// The plan of a Read statement; with `analyze` it also runs.
    #[rpc::stream(
        perm = "db.read",
        risk = Risk::Read,
        timeout_default = "5m",
        timeout_max = "1h"
    )]
    async fn read(
        &self,
        ctx: Ctx,
        input: DbExplainInput,
        sink: BinarySink,
    ) -> QueryResult<DbQuerySummary> {
        let run = Run {
            conn_id: &input.conn_id,
            session_id: &input.session_id,
            sql: &input.sql,
            max_rows: None,
            allowed: SqlRisk::Read,
            connection_name: None,
            export: false,
            explain: Some(input.analyze == Some(true)),
        };
        DbQueryApi(Arc::clone(&self.0))
            .audited(&ctx, run, sink)
            .await
    }

    /// The plan of a Read or Write statement; nothing runs.
    #[rpc::stream(
        perm = "db.write",
        risk = Risk::Write,
        timeout_default = "5m",
        timeout_max = "1h"
    )]
    async fn write(
        &self,
        ctx: Ctx,
        input: DbExplainInput,
        sink: BinarySink,
    ) -> QueryResult<DbQuerySummary> {
        let run = Run {
            conn_id: &input.conn_id,
            session_id: &input.session_id,
            sql: &input.sql,
            max_rows: None,
            allowed: SqlRisk::Write,
            connection_name: None,
            export: false,
            explain: Some(input.analyze == Some(true)),
        };
        DbQueryApi(Arc::clone(&self.0))
            .audited(&ctx, run, sink)
            .await
    }

    /// The plan of a statement of any risk, after the confirmation of the connection's name;
    /// nothing runs.
    #[rpc::stream(
        perm = "db.destroy",
        risk = Risk::Destructive,
        timeout_default = "5m",
        timeout_max = "1h"
    )]
    async fn destroy(
        &self,
        ctx: Ctx,
        input: DbExplainDestroyInput,
        sink: BinarySink,
    ) -> QueryResult<DbQuerySummary> {
        let run = Run {
            conn_id: &input.conn_id,
            session_id: &input.session_id,
            sql: &input.sql,
            max_rows: None,
            allowed: SqlRisk::Destructive,
            connection_name: Some(&input.connection_name),
            export: false,
            explain: Some(input.analyze == Some(true)),
        };
        DbQueryApi(Arc::clone(&self.0))
            .audited(&ctx, run, sink)
            .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::ToolErrorKind;

    #[test]
    fn a_connection_error_names_the_hop_a_dial_failed_at_and_no_other_error_does() {
        let dial = || {
            let mut e = ToolError::new(ToolErrorKind::Connect, TOOL, "refused");
            e.hop = Some(ErrorHop {
                index: 0,
                kind: "ssh".into(),
                label: "jump:22".into(),
            });
            Some(e)
        };
        let details = |e, dial| serde_json::to_value(query_error(e, dial).details).unwrap();
        let timeout = details(DbError::Timeout, dial());
        assert_eq!(timeout["hop"]["label"], "jump:22", "{timeout}");
        assert!(details(DbError::ConnectionLost, None).get("hop").is_none());
        assert!(details(DbError::Cancelled, dial()).get("hop").is_none());
    }

    #[test]
    fn a_plan_s_depth_counts_brackets_outside_strings() {
        assert_eq!(json_depth(r#"[{"a":[1]},{}]"#), 3);
        assert_eq!(json_depth(r#"["[[[\" {{{", "\\", []]"#), 2);
        let deep = "[".repeat(MAX_PLAN_DEPTH + 1);
        assert!(json_depth(&deep) > MAX_PLAN_DEPTH);
    }

    #[test]
    fn each_risk_names_its_procedure_and_the_digest_is_hex() {
        assert_eq!(procedure_for(SqlRisk::Write), "db.query.write");
        assert_eq!(
            DbQueryError::NeedsProcedure {
                procedure: procedure_for(SqlRisk::Destructive).into(),
                risk: SqlRisk::Destructive,
                statement_kind: "DROP TABLE".into(),
            }
            .message(),
            "this statement needs db.query.destroy"
        );
        assert_eq!(
            sql_sha256("select 1"),
            "822ae07d4783158bc1912bb623e5107cc9002d519e1143a9c200ed6ee18b6d0f"
        );
    }
}
