//! The performance view (DOC-19 §6, DOC-33 §4 and §6, TSK-76): `db.perf.*`, what PostgreSQL's
//! statistics say about the server and the connection's database. All of it only reads, except
//! `cancelBackend` and `terminateBackend` (TSK-77).
//!
//! - **Fixed statements**, as in [`super::introspect`]: each runs READ ONLY on the connection's
//!   browser session, one at a time, for at most `DEADLINE_MS`, and answers one JSON text. Rows
//!   and the length of a query's text are bounded; `total` says how many there were.
//! - **Nothing piles up.** `db.perf.sample` reads, sends, then waits the interval; a slow answer
//!   makes the next one later, never doubled.
//! - **Versions.** PostgreSQL 12 to 18. A column that only some versions have is read through the
//!   row's JSON (`waitstart`, `last_idx_scan`) or after asking the catalogue (the time columns of
//!   `pg_stat_statements`, the progress views).
//! - **What the login may not see** is marked `hidden`, never left out: PostgreSQL shows other
//!   roles' sessions and statements only to members of `pg_read_all_stats`.
//! - **Other sessions' SQL** goes to the screen only: the types that hold it have no `Debug`, so it
//!   cannot reach a log line, and the audit log takes nothing from an answer (DOC-33 §6).
//! - **No wait for a lock.** The size functions lock their table, so a table that somebody holds
//!   exclusively has no size here (`ACCESS EXCLUSIVE` is when this view is needed most).
//! - **Signals** (DOC-33 §5.4, §6). Cancel and terminate are Destructive, confirmed by the typed pid.
//!   A pid is used again, so the statement that sends the signal also compares the session's start,
//!   and for a cancel its query's, with what the person saw (`SIGNAL`). Only client sessions are
//!   signalled, never the one this runs on. The database's own privileges have the last word. The
//!   audit completion has the pid, the database user and the application, left before the signal is
//!   sent, and a `reason` when nothing was sent; a failure without a `reason` may have signalled.

use std::sync::Arc;
use std::time::{Duration, Instant};

use ambidex::{Ctx, EventSink, rpc};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::introspect::{LOCK_WAIT_MS, identifier, rows_on, set_local, unreadable};
use super::{DbConnIdInput, DbConnection, TOOL};
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult};

/// One read of the statistics, at most.
const DEADLINE_MS: u64 = 10_000;
/// How often `db.perf.sample` samples when it is not told.
const DEFAULT_EVERY_MS: u32 = 5_000;
const MIN_EVERY_MS: u32 = 2_000;
const MAX_EVERY_MS: u32 = 60_000;
/// The database's size reads every file's length: it has a short limit of its own, a sample repeats
/// it for a while, and one that could not be read is not asked for again soon.
const SIZE_DEADLINE_MS: u64 = 2_000;
const SIZE_KEPT: Duration = Duration::from_secs(60);
const SIZE_GIVEN_UP: Duration = Duration::from_secs(600);
/// Rows of one answer.
const MAX_SESSIONS: usize = 500;
const MAX_LOCKS: usize = 500;
const MAX_STATEMENTS: usize = 100;
const MAX_RELATIONS: usize = 200;
/// Characters of a query's text.
const SESSION_TEXT: usize = 2_000;
const STATEMENT_TEXT: usize = 8_000;

// ---- What goes over the wire ----

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfSampleInput {
    pub conn_id: String,
    /// Milliseconds from one answer to the next question: 2000 to 60000, 5000 when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub every_ms: Option<u32>,
}

/// The server's and the database's counters at one moment. The counters only grow, until
/// `resetMs` or `startedMs` changes; a rate is the difference of two samples.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfSample {
    /// When the counters were read, by the server's clock.
    pub at_ms: i64,
    /// When the server started.
    pub started_ms: i64,
    /// When the database's statistics were last reset, if ever.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reset_ms: Option<i64>,
    pub database: String,
    /// The database's size, at most a minute old; absent when it could not be read in time.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size_bytes: Option<u64>,
    /// Client connections of the whole server, by state.
    pub active: u32,
    pub idle: u32,
    pub idle_in_transaction: u32,
    /// Connections whose state PostgreSQL hides from the login.
    pub hidden: u32,
    /// All of them, with the states not named here.
    pub connections: u32,
    pub max_connections: u32,
    pub commits: u64,
    pub rollbacks: u64,
    pub blocks_hit: u64,
    pub blocks_read: u64,
    pub rows_returned: u64,
    pub rows_fetched: u64,
    pub deadlocks: u64,
    pub temp_files: u64,
    pub temp_bytes: u64,
}

/// A session of the server.
#[derive(Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfSession {
    pub pid: i32,
    /// When the session started, in microseconds since 1970: with the pid it names one session.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub started_us: Option<i64>,
    /// When its query (for an idle session, the last one) started, in microseconds since 1970.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub query_started_us: Option<i64>,
    /// PostgreSQL hides what the session does from the login: only the fields it still gives are
    /// here.
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user: Option<String>,
    pub application: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub database: Option<String>,
    /// The client's address; absent for a local socket.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub client: Option<String>,
    /// `client backend`, `autovacuum worker`, `walsender`, …
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<String>,
    /// As PostgreSQL says it: `active`, `idle`, `idle in transaction`, …
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub wait_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub wait_event: Option<String>,
    /// Since the query started; for an idle session it is the last one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub query_age_ms: Option<i64>,
    /// Since its open transaction started.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub transaction_age_ms: Option<i64>,
    /// It waits for a lock these sessions hold or asked for first; 0 is a prepared transaction.
    pub blocked_by: Vec<i32>,
    /// Since it waits for the lock (PostgreSQL 14 and later).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub wait_ms: Option<i64>,
    /// The query, or the last one, at most 2000 characters; bytes that are no UTF-8 as `\351`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub query: Option<String>,
}

#[derive(Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfActivity {
    /// Of `total`, those that block or wait first, then the active ones, the oldest first; at most
    /// 500. The session this is read on is left out.
    pub sessions: Vec<DbPerfSession>,
    pub total: u32,
    pub active: u32,
}

/// The query to cancel, as `db.perf.activity` gave it.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfCancelInput {
    pub conn_id: String,
    /// What the person types to confirm.
    pub pid: i32,
    pub started_us: i64,
    pub query_started_us: i64,
}

/// The session to terminate, as `db.perf.activity` gave it.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfTerminateInput {
    pub conn_id: String,
    /// What the person types to confirm.
    pub pid: i32,
    pub started_us: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfLock {
    /// Absent for a prepared transaction's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pid: Option<i32>,
    /// `relation`, `transactionid`, `tuple`, …
    #[serde(rename = "type")]
    pub lock_type: String,
    /// The table or index, for a lock on one of this database.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub object: Option<String>,
    /// The database, when it is another one: its tables cannot be named from here.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub other_database: Option<String>,
    pub mode: String,
    pub granted: bool,
    pub blocked_by: Vec<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfLocks {
    /// Of `total`, those waited for first; at most 500.
    pub locks: Vec<DbPerfLock>,
    pub total: u32,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbPerfStatementSort {
    TotalTime,
    MeanTime,
    Calls,
    Rows,
    BlocksHit,
    BlocksRead,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfStatementsInput {
    pub conn_id: String,
    pub sort: DbPerfStatementSort,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbPerfStatementsStatus {
    Ready,
    /// The database has no `pg_stat_statements` extension.
    NotInstalled,
    /// It has, but the server did not load the library (`shared_preload_libraries`).
    NotLoaded,
}

#[derive(Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfStatement {
    /// PostgreSQL hides the statement's text from the login.
    pub hidden: bool,
    /// The statement with its constants taken out, at most 8000 characters. Absent on one that is
    /// not hidden: a text of another database's encoding keeps PostgreSQL from giving any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub query: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user: Option<String>,
    pub calls: u64,
    pub total_ms: f64,
    pub mean_ms: f64,
    pub rows: u64,
    pub blocks_hit: u64,
    pub blocks_read: u64,
}

#[derive(Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfStatements {
    pub status: DbPerfStatementsStatus,
    pub database: String,
    /// Since when the statistics count (PostgreSQL 14 and later).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reset_ms: Option<i64>,
    /// The first 100 of `total` in the order asked for, of this database only.
    pub statements: Vec<DbPerfStatement>,
    pub total: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfTable {
    pub schema: String,
    pub name: String,
    /// With its indexes and TOAST; absent while another session holds the table exclusively.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size_bytes: Option<u64>,
    pub sequential_scans: u64,
    pub index_scans: u64,
    pub live_rows: u64,
    pub dead_rows: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub vacuumed_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub analyzed_ms: Option<i64>,
    /// The share of the table's pages its rows do not need, 0 to 1, estimated from the planner's
    /// statistics; absent for a small table or one without them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bloat: Option<f64>,
    /// The login may not read the table, so PostgreSQL hides the statistics `bloat` needs.
    pub bloat_hidden: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfTables {
    /// The largest 200 of `total`.
    pub tables: Vec<DbPerfTable>,
    pub total: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfIndex {
    pub schema: String,
    pub table: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size_bytes: Option<u64>,
    pub scans: u64,
    /// PostgreSQL 16 and later.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub last_used_ms: Option<i64>,
    /// It keeps values unique (a key, a constraint), so it is needed without a scan too.
    pub unique: bool,
    /// False: left behind by a CREATE INDEX CONCURRENTLY that failed, or still being built.
    pub valid: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfIndexes {
    /// The largest 200 of `total`.
    pub indexes: Vec<DbPerfIndex>,
    pub total: u32,
    /// When the database's statistics were last reset: no scan means none since then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub reset_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfReplica {
    pub pid: i32,
    /// PostgreSQL hides how far the replica is from the login.
    pub hidden: bool,
    pub application: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub client: Option<String>,
    /// `streaming`, `catchup`, …
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub state: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unsent_bytes: Option<i64>,
    /// Absent while the replica has nothing to replay.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub replay_lag_ms: Option<i64>,
    /// `async`, `sync`, `quorum`, `potential`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfReplication {
    /// This server is a replica itself.
    pub in_recovery: bool,
    pub replicas: Vec<DbPerfReplica>,
}

/// A command that says how far it is.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfTask {
    pub pid: i32,
    /// PostgreSQL hides the rest from the login.
    pub hidden: bool,
    /// `VACUUM`, `CREATE INDEX CONCURRENTLY`, …
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub database: Option<String>,
    /// The table, when it is one of this database.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub object: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub phase: Option<String>,
    /// Of the phase, 0 to 1, when PostgreSQL knows the total.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub done: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbPerfProgress {
    pub tasks: Vec<DbPerfTask>,
}

// ---- The statements ----

/// `pg_stat_get_snapshot_timestamp` is when the counters are from, before PostgreSQL 15: its
/// collector writes them up to half a second late. A hidden session has no `backend_type`.
const SAMPLE: &str = r#"
SELECT pg_catalog.json_build_object(
  'atMs', (extract(epoch FROM COALESCE(pg_catalog.pg_stat_get_snapshot_timestamp(),
                                       pg_catalog.clock_timestamp())) * 1000)::int8,
  'startedMs', (extract(epoch FROM pg_catalog.pg_postmaster_start_time()) * 1000)::int8,
  'resetMs', (extract(epoch FROM d.stats_reset) * 1000)::int8,
  'database', d.datname,
  'active', a.active, 'idle', a.idle, 'idleInTransaction', a.open, 'hidden', a.hidden,
  'connections', a.n,
  'maxConnections', pg_catalog.current_setting('max_connections')::int4,
  'commits', d.xact_commit, 'rollbacks', d.xact_rollback,
  'blocksHit', d.blks_hit, 'blocksRead', d.blks_read,
  'rowsReturned', d.tup_returned, 'rowsFetched', d.tup_fetched,
  'deadlocks', d.deadlocks, 'tempFiles', d.temp_files, 'tempBytes', d.temp_bytes)::text
FROM pg_catalog.pg_stat_database d
CROSS JOIN (
  SELECT pg_catalog.count(*) AS n,
         pg_catalog.count(*) FILTER (WHERE state = 'active') AS active,
         pg_catalog.count(*) FILTER (WHERE state = 'idle') AS idle,
         pg_catalog.count(*) FILTER (WHERE state LIKE 'idle in transaction%') AS open,
         pg_catalog.count(*) FILTER (WHERE backend_type IS NULL) AS hidden
  FROM pg_catalog.pg_stat_activity
  WHERE backend_type = 'client backend' OR (backend_type IS NULL AND datid IS NOT NULL)) a
WHERE d.datname = pg_catalog.current_database()
"#;

const SIZE: &str = "SELECT pg_catalog.to_json( \
    pg_catalog.pg_database_size(pg_catalog.current_database()))::text";

/// The server's own processes are left out; a sender of WAL has no database, so it is found by its
/// replica. `pg_blocking_pids` stops the lock manager for a moment, so it is asked only about those that
/// wait: `pg_locks` shows them to every login.
const ACTIVITY: &str = r#"
WITH w AS MATERIALIZED (
  SELECT l.pid, pg_catalog.min(pg_catalog.to_jsonb(l) ->> 'waitstart')::timestamptz AS since
  FROM pg_catalog.pg_locks l WHERE NOT l.granted GROUP BY l.pid
), b AS MATERIALIZED (
  SELECT w.pid, w.since, pg_catalog.pg_blocking_pids(w.pid) AS by FROM w
), a AS MATERIALIZED (
  SELECT s.*, b.since, b.by, s.backend_type IS NULL AS hidden,
         CASE WHEN b.pid IS NOT NULL OR s.pid IN (SELECT pg_catalog.unnest(by) FROM b) THEN 0
              WHEN s.state = 'active' THEN 1
              WHEN s.state LIKE 'idle in transaction%' THEN 2 ELSE 3 END AS rank,
         pg_catalog.clock_timestamp() AS now
  FROM pg_catalog.pg_stat_activity s LEFT JOIN b ON b.pid = s.pid
  WHERE s.pid <> pg_catalog.pg_backend_pid() AND (
    s.datid IS NOT NULL OR s.pid IN (SELECT r.pid FROM pg_catalog.pg_stat_replication r))
), top AS (
  SELECT a.*, CASE WHEN NOT hidden AND query <> '' THEN {query} END AS shown
  FROM a ORDER BY rank, COALESCE(xact_start, query_start, backend_start), pid LIMIT {rows}
)
SELECT pg_catalog.json_build_object(
  'total', (SELECT pg_catalog.count(*) FROM a),
  'active', (SELECT pg_catalog.count(*) FROM a WHERE state = 'active'),
  'sessions', COALESCE((SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
    'pid', pid, 'startedUs', (extract(epoch FROM backend_start) * 1000000)::int8,
    'queryStartedUs', (extract(epoch FROM query_start) * 1000000)::int8,
    'hidden', hidden, 'user', {usename}, 'application', COALESCE(application_name, ''),
    'database', {datname}, 'client', pg_catalog.host(client_addr), 'kind', backend_type,
    'state', state, 'waitType', wait_event_type, 'waitEvent', wait_event,
    'queryAgeMs', (extract(epoch FROM now - query_start) * 1000)::int8,
    'transactionAgeMs', (extract(epoch FROM now - xact_start) * 1000)::int8,
    'blockedBy', COALESCE((SELECT pg_catalog.json_agg(DISTINCT p) FROM pg_catalog.unnest(by) p), '[]'),
    'waitMs', (extract(epoch FROM now - since) * 1000)::int8,
    'query', CASE WHEN pg_catalog.length(shown) > {text} THEN {cut} || '...'
                  ELSE shown END)
    ORDER BY rank, COALESCE(xact_start, query_start, backend_start), pid) FROM top), '[]'))::text
"#;

/// The session `{pid}`, whether it is still the one the person saw, and only then `{signal}`: `CASE`
/// stops at the first that holds. A hidden session has no start to compare, so it is never signalled.
/// Operators and types are named with `pg_catalog`, as in [`readable`], although the browser session
/// finds no others ([`super`]): this one does more than read.
const SIGNAL: &str = r#"
WITH s AS MATERIALIZED (SELECT * FROM pg_catalog.pg_stat_activity WHERE pid OPERATOR(pg_catalog.=) {pid})
SELECT pg_catalog.json_build_object(
  'user', {usename}, 'application', {application},
  'found', CASE
    WHEN s.pid IS NULL THEN 'gone'
    WHEN s.pid OPERATOR(pg_catalog.=) pg_catalog.pg_backend_pid() THEN 'own'
    WHEN s.backend_type IS NULL THEN 'hidden'
    WHEN s.backend_type OPERATOR(pg_catalog.<>) 'client backend' THEN 'notClient'
    WHEN {started} IS NOT TRUE THEN 'gone'
    WHEN {same} IS NOT TRUE THEN 'changed'
    ELSE {signal} END)::pg_catalog.text
FROM (SELECT 1) one LEFT JOIN s ON true
"#;

const LOCKS: &str = r#"
WITH l AS MATERIALIZED (
  SELECT * FROM pg_catalog.pg_locks WHERE pid IS DISTINCT FROM pg_catalog.pg_backend_pid()
), b AS MATERIALIZED (
  SELECT w.pid, pg_catalog.pg_blocking_pids(w.pid) AS by
  FROM (SELECT DISTINCT pid FROM l WHERE NOT granted) w
), top AS (
  SELECT l.*, b.by FROM l LEFT JOIN b ON b.pid = l.pid AND NOT l.granted
  ORDER BY l.granted, l.pid, l.locktype, l.relation, l.mode LIMIT {rows}
), me AS (
  SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()
)
SELECT pg_catalog.json_build_object(
  'total', (SELECT pg_catalog.count(*) FROM l),
  'locks', COALESCE((SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
    'pid', t.pid, 'type', t.locktype,
    'object', (SELECT n.nspname || '.' || c.relname
               FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
               WHERE c.oid = t.relation AND t.database IN (0, me.oid)),
    'otherDatabase', (SELECT {datname} FROM pg_catalog.pg_database d
                      WHERE d.oid = t.database AND d.oid <> me.oid),
    'mode', t.mode, 'granted', t.granted,
    'blockedBy', COALESCE((SELECT pg_catalog.json_agg(DISTINCT p) FROM pg_catalog.unnest(t.by) p), '[]'))
    ORDER BY t.granted, t.pid, t.locktype, t.relation, t.mode) FROM top t CROSS JOIN me), '[]'))::text
"#;

/// Where `pg_stat_statements` is. Its version is the extension's, not the server's: 1.8 split the
/// time into planning and execution, 1.9 says when it was reset. What is read there must be the
/// extension's (`own`, `info`): whoever may create in its schema can make what an old version lacks,
/// and that would run with the login's rights.
const STATEMENTS_EXTENSION: &str = r#"
SELECT pg_catalog.json_build_object('schema', n.nspname,
  'own', EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_depend d ON d.objid = p.oid
                 WHERE p.pronamespace = n.oid AND p.proname = 'pg_stat_statements'
                   AND p.proargtypes::text = 'bool'::pg_catalog.regtype::oid::text
                   AND d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass AND d.deptype = 'e'
                   AND d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass AND d.refobjid = e.oid),
  'split', EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid
                   WHERE c.relnamespace = n.oid AND c.relname = 'pg_stat_statements'
                     AND a.attname = 'total_exec_time'),
  'info', EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_depend d ON d.objid = c.oid
                  WHERE c.relnamespace = n.oid AND c.relname = 'pg_stat_statements_info'
                    AND d.classid = 'pg_catalog.pg_class'::pg_catalog.regclass AND d.deptype = 'e'
                    AND d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass
                    AND d.refobjid = e.oid))::text
FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace
WHERE e.extname = 'pg_stat_statements'
"#;

/// A hidden statement has no `queryid`.
const STATEMENTS: &str = r#"
WITH s AS MATERIALIZED (
  SELECT userid, queryid, query, calls, {total} AS total_ms, {mean} AS mean_ms, rows,
         shared_blks_hit, shared_blks_read
  FROM {schema}.pg_stat_statements({texts})
  WHERE dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database())
), top AS (
  SELECT s.*, CASE WHEN queryid IS NOT NULL THEN {query} END AS shown
  FROM s ORDER BY {sort} DESC, queryid LIMIT {rows}
)
SELECT pg_catalog.json_build_object(
  'status', 'ready', 'database', pg_catalog.current_database(), 'resetMs', {reset},
  'total', (SELECT pg_catalog.count(*) FROM s),
  'statements', COALESCE((SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
    'hidden', queryid IS NULL,
    'query', CASE WHEN pg_catalog.length(shown) > {text} THEN {cut} || '...'
                  ELSE shown END,
    'user', (SELECT {rolname} FROM pg_catalog.pg_roles r WHERE r.oid = userid),
    'calls', calls, 'totalMs', total_ms, 'meanMs', mean_ms, 'rows', rows,
    'blocksHit', shared_blks_hit, 'blocksRead', shared_blks_read)
    ORDER BY {sort} DESC, queryid) FROM top), '[]'))::text
"#;

/// The tables or indexes (of the CTE `x`) nobody holds exclusively, and the wait of a race.
const FREE: &str = r#"
  s AS MATERIALIZED (SELECT {lock_wait} AS set),
  held AS MATERIALIZED (
    SELECT relation FROM pg_catalog.pg_locks
    WHERE locktype = 'relation' AND mode = 'AccessExclusiveLock' AND database = (
      SELECT oid FROM pg_catalog.pg_database WHERE datname = pg_catalog.current_database()))
"#;

/// One without a size that nobody holds was dropped while this read ran: it is left out. The size
/// opens the table, its TOAST table and the indexes of both.
///
/// The bloat estimate: the pages the live rows need, by the average width of the columns, with a
/// row's header and line pointer (28 bytes), a page's header (24) and the table's fill factor.
const TABLES: &str = r#"
WITH {free}, t AS MATERIALIZED (
  SELECT c.oid, c.relname, n.nspname, c.relpages, c.reltuples, c.reltoastrelid,
         u.seq_scan, u.idx_scan, u.n_live_tup, u.n_dead_tup, u.last_vacuum, u.last_autovacuum,
         u.last_analyze, u.last_autoanalyze,
         COALESCE((SELECT option_value::int4 FROM pg_catalog.pg_options_to_table(c.reloptions)
                   WHERE option_name = 'fillfactor'), 100) AS fill
  FROM pg_catalog.pg_stat_user_tables u
  JOIN pg_catalog.pg_class c ON c.oid = u.relid AND c.relkind IN ('r', 'm')
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  ORDER BY c.relpages + COALESCE((SELECT o.relpages FROM pg_catalog.pg_class o WHERE o.oid = c.reltoastrelid), 0)
         + COALESCE((SELECT pg_catalog.sum(o.relpages) FROM pg_catalog.pg_index i
                     JOIN pg_catalog.pg_class o ON o.oid = i.indexrelid WHERE i.indrelid = c.oid), 0) DESC,
           c.oid
  LIMIT {rows}
), m AS MATERIALIZED (
  SELECT t.*, s.set, h.busy,
    CASE WHEN NOT h.busy THEN pg_catalog.pg_total_relation_size(t.oid) END AS size,
    NOT COALESCE(pg_catalog.has_table_privilege(t.oid, 'SELECT'), false) OR pg_catalog.row_security_active(t.oid) AS shut,
    (SELECT CASE WHEN pg_catalog.count(*) = (
        SELECT pg_catalog.count(*) FROM pg_catalog.pg_attribute a
        WHERE a.attrelid = t.oid AND a.attnum > 0 AND NOT a.attisdropped)
      THEN pg_catalog.sum((1 - p.null_frac) * p.avg_width) END
     FROM pg_catalog.pg_stats p
     WHERE p.schemaname = t.nspname AND p.tablename = t.relname AND NOT p.inherited) AS width
  FROM t CROSS JOIN s CROSS JOIN LATERAL (
    SELECT EXISTS (
      SELECT 1 FROM held WHERE held.relation IN (t.oid, t.reltoastrelid) OR held.relation IN (
        SELECT i.indexrelid FROM pg_catalog.pg_index i WHERE i.indrelid IN (t.oid, t.reltoastrelid))
    ) AS busy) h
)
SELECT pg_catalog.json_build_object(
  'total', (SELECT pg_catalog.count(*) FROM pg_catalog.pg_stat_user_tables u
            JOIN pg_catalog.pg_class c ON c.oid = u.relid AND c.relkind IN ('r', 'm')),
  'tables', COALESCE((SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
    'schema', nspname, 'name', relname, 'sizeBytes', size,
    'sequentialScans', COALESCE(seq_scan, 0), 'indexScans', COALESCE(idx_scan, 0),
    'liveRows', n_live_tup, 'deadRows', n_dead_tup,
    'vacuumedMs', (extract(epoch FROM GREATEST(last_vacuum, last_autovacuum)) * 1000)::int8,
    'analyzedMs', (extract(epoch FROM GREATEST(last_analyze, last_autoanalyze)) * 1000)::int8,
    'bloatHidden', shut,
    'bloat', CASE WHEN NOT shut AND relpages > 10 AND reltuples > 0 AND width IS NOT NULL THEN
      GREATEST(0, 1 - pg_catalog.ceil(reltuples * (28 + pg_catalog.ceil(width / 8) * 8)
        / ((pg_catalog.current_setting('block_size')::float8 - 24) * fill / 100)) / relpages) END)
    ORDER BY size DESC NULLS FIRST, nspname, relname) FROM m WHERE busy OR size IS NOT NULL), '[]'))::text
"#;

const INDEXES: &str = r#"
WITH {free}, x AS MATERIALIZED (
  SELECT u.indexrelid, u.schemaname, u.relname, u.indexrelname, u.idx_scan,
         (pg_catalog.to_jsonb(u) ->> 'last_idx_scan')::timestamptz AS last_used,
         i.indisvalid, i.indisunique OR i.indisexclusion AS keeps
  FROM pg_catalog.pg_stat_user_indexes u
  JOIN pg_catalog.pg_index i ON i.indexrelid = u.indexrelid
  JOIN pg_catalog.pg_class c ON c.oid = u.indexrelid
  ORDER BY c.relpages DESC, u.indexrelid LIMIT {rows}
), m AS MATERIALIZED (
  SELECT x.*, s.set, h.busy,
    CASE WHEN NOT h.busy THEN pg_catalog.pg_relation_size(x.indexrelid) END AS size
  FROM x CROSS JOIN s CROSS JOIN LATERAL (
    SELECT EXISTS (SELECT 1 FROM held WHERE held.relation = x.indexrelid) AS busy) h
)
SELECT pg_catalog.json_build_object(
  'total', (SELECT pg_catalog.count(*) FROM pg_catalog.pg_stat_user_indexes),
  'resetMs', (SELECT (extract(epoch FROM stats_reset) * 1000)::int8 FROM pg_catalog.pg_stat_database
              WHERE datname = pg_catalog.current_database()),
  'indexes', COALESCE((SELECT pg_catalog.json_agg(pg_catalog.json_build_object(
    'schema', schemaname, 'table', relname, 'name', indexrelname, 'sizeBytes', size,
    'scans', idx_scan, 'lastUsedMs', (extract(epoch FROM last_used) * 1000)::int8,
    'unique', keeps, 'valid', indisvalid)
    ORDER BY size DESC NULLS FIRST, schemaname, indexrelname) FROM m WHERE busy OR size IS NOT NULL), '[]'))::text
"#;

/// A replica's own end is what it received; on a primary, what was written.
const REPLICATION: &str = r#"
SELECT pg_catalog.json_build_object(
  'inRecovery', pg_catalog.pg_is_in_recovery(),
  'replicas', COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object(
    'pid', r.pid, 'hidden', r.state IS NULL, 'application', COALESCE(r.application_name, ''),
    'client', pg_catalog.host(r.client_addr), 'state', r.state,
    'unsentBytes', pg_catalog.pg_wal_lsn_diff(
      CASE WHEN pg_catalog.pg_is_in_recovery() THEN pg_catalog.pg_last_wal_receive_lsn()
           ELSE pg_catalog.pg_current_wal_lsn() END, r.sent_lsn)::int8,
    'replayLagMs', (extract(epoch FROM r.replay_lag) * 1000)::int8,
    'mode', r.sync_state) ORDER BY r.application_name, r.pid), '[]'))::text
FROM pg_catalog.pg_stat_replication r
"#;

/// The progress views this server has.
const PROGRESS_VIEWS: &str = r#"
SELECT pg_catalog.to_json(c.relname)::text FROM pg_catalog.pg_class c
WHERE c.relnamespace = 'pg_catalog'::pg_catalog.regnamespace AND c.relkind = 'v'
  AND c.relname LIKE 'pg\_stat\_progress\_%'
"#;

/// Of each progress view: its name, the command, the table, the phase, and what is done of what
/// total (0 is not known).
const PROGRESS: [(&str, &str, &str, &str, &str, &str); 6] = [
    (
        "pg_stat_progress_vacuum",
        "'VACUUM'",
        "relid",
        "phase",
        "heap_blks_scanned",
        "heap_blks_total",
    ),
    (
        "pg_stat_progress_analyze",
        "'ANALYZE'",
        "relid",
        "phase",
        "sample_blks_scanned",
        "sample_blks_total",
    ),
    (
        "pg_stat_progress_create_index",
        "command",
        "relid",
        "phase",
        "CASE WHEN blocks_total > 0 THEN blocks_done ELSE tuples_done END",
        "CASE WHEN blocks_total > 0 THEN blocks_total ELSE tuples_total END",
    ),
    (
        "pg_stat_progress_cluster",
        "command",
        "relid",
        "phase",
        "heap_blks_scanned",
        "heap_blks_total",
    ),
    (
        "pg_stat_progress_copy",
        "command",
        "relid",
        "NULL",
        "bytes_processed",
        "bytes_total",
    ),
    (
        "pg_stat_progress_basebackup",
        "'BASE BACKUP'",
        "NULL::oid",
        "phase",
        "backup_streamed",
        "backup_total",
    ),
];

/// The statement over the progress views in `have`; `None` without one.
fn progress_sql(have: &[String]) -> Option<String> {
    let parts: Vec<String> = PROGRESS
        .iter()
        .filter(|(view, ..)| have.iter().any(|h| h == view))
        .map(|(view, command, relid, phase, done, total)| {
            // A base backup belongs to no database.
            let database = if *view == "pg_stat_progress_basebackup" {
                "NULL::name"
            } else {
                "datname"
            };
            // COPY has no phase, but its command is hidden with the rest.
            let seen = if *phase == "NULL" { command } else { phase };
            format!(
                "SELECT pid, {database} AS datname, {seen} IS NULL AS hidden, {command}::text AS command, \
                   {relid} AS relid, {phase}::text AS phase, ({done})::float8 AS done, \
                   ({total})::float8 AS total FROM pg_catalog.{view}"
            )
        })
        .collect();
    if parts.is_empty() {
        return None;
    }
    Some(format!(
        "SELECT pg_catalog.json_build_object('tasks', COALESCE(pg_catalog.json_agg( \
           pg_catalog.json_build_object('pid', p.pid, 'hidden', p.hidden, \
             'command', CASE WHEN NOT p.hidden THEN p.command END, 'database', {}, \
             'object', CASE WHEN p.datname = pg_catalog.current_database() THEN \
               (SELECT n.nspname || '.' || c.relname FROM pg_catalog.pg_class c \
                JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE c.oid = p.relid) END, \
             'phase', p.phase, \
             'done', CASE WHEN p.total > 0 THEN LEAST(1, p.done / p.total) END) \
           ORDER BY p.pid), '[]'))::text \
         FROM ({}) p",
        readable("p.datname"),
        parts.join(" UNION ALL ")
    ))
}

/// SQLSTATE `object_not_in_prerequisite_state`: the library is not in `shared_preload_libraries`.
const NOT_LOADED: &str = "55000";

/// SQLSTATE `insufficient_privilege`: the login may not signal that session.
const NOT_PERMITTED: &str = "42501";

/// SQLSTATE `character_not_in_repertoire`: a text that is not of this database's encoding.
const NOT_IN_ENCODING: &str = "22021";

/// `text`, as SQL that always reads. PostgreSQL hands out a query of another database, and the name
/// of a role or a database, as the bytes it was written with. One that is no UTF-8 would end the
/// whole answer and the connection with it, so its odd bytes are written as `\351`. A server in
/// another encoding converts what it sends itself.
/// shortcut: a byte that encoding has no character for still fails; check it here too if one comes up.
fn readable(text: &str) -> String {
    // The bytes, without a function that checks them.
    let bytes = format!(
        "pg_catalog.decode(pg_catalog.replace({text}::pg_catalog.text, E'\\\\', E'\\\\\\\\'), 'escape')"
    );
    format!(
        "CASE WHEN pg_catalog.getdatabaseencoding() OPERATOR(pg_catalog.<>) ALL (ARRAY['UTF8', 'SQL_ASCII']::pg_catalog.name[]) \
           OR pg_catalog.encode({bytes}, 'hex') OPERATOR(pg_catalog.~) '^([0-7].|(c[2-9a-f]|d.)[89ab].|e0[ab].[89ab].\
|e[1-9a-cef][89ab].[89ab].|ed[89].[89ab].|f0[9ab].[89ab].[89ab].|f[1-3][89ab].[89ab].[89ab].\
|f48.[89ab].[89ab].)*$' THEN {text}::pg_catalog.text \
         ELSE pg_catalog.replace(pg_catalog.encode({bytes}, 'escape'), E'\\\\\\\\', E'\\\\') END"
    )
}

/// The first characters of `shown`. A SQL_ASCII database counts bytes, and can cut one in two.
fn cut(characters: usize) -> String {
    readable(&format!("pg_catalog.left(shown, {characters})"))
}

/// The one answer of a fixed statement, after the reads before it on the browser session.
async fn one<T: DeserializeOwned + Send + 'static>(
    c: &DbConnection,
    sql: String,
) -> Result<T, ToolError> {
    many(c, sql).await?.pop().ok_or_else(unreadable)
}

async fn many<T: DeserializeOwned + Send + 'static>(
    c: &DbConnection,
    sql: String,
) -> Result<Vec<T>, ToolError> {
    let session = Arc::clone(&c.browser).lock_owned().await;
    rows_on(session, sql, "the server has too much to list", DEADLINE_MS).await
}

fn relations_sql(sql: &str) -> String {
    let lock_wait = set_local("lock_timeout", &LOCK_WAIT_MS.to_string());
    sql.replace("{free}", FREE.trim())
        .replace("{lock_wait}", &lock_wait)
        .replace("{rows}", &MAX_RELATIONS.to_string())
}

/// The statements of `tables` and `indexes`, for a test that drops a table under them.
#[doc(hidden)]
#[must_use]
pub fn relation_statements() -> [String; 2] {
    [relations_sql(TABLES), relations_sql(INDEXES)]
}

/// The database's size, or `None` when it takes too long (or may not be read): that ends no sample.
async fn database_size(c: &DbConnection) -> Option<u64> {
    let session = Arc::clone(&c.browser).lock_owned().await;
    let read = rows_on(
        session,
        SIZE.into(),
        "the size is too long",
        SIZE_DEADLINE_MS,
    );
    read.await.ok()?.pop()
}

/// Where the extension is, and which of its columns it has.
#[derive(Deserialize)]
struct Extension {
    schema: String,
    /// The function that lists the statements is the extension's.
    own: bool,
    split: bool,
    info: bool,
}

fn activity_sql() -> String {
    ACTIVITY
        .replace("{query}", &readable("query"))
        .replace("{usename}", &readable("usename"))
        .replace("{datname}", &readable("datname"))
        .replace("{rows}", &MAX_SESSIONS.to_string())
        .replace("{cut}", &cut(SESSION_TEXT))
        .replace("{text}", &SESSION_TEXT.to_string())
}

/// What a signal is for.
#[derive(Debug, Clone, Copy)]
enum Signal {
    /// The query that started then.
    Cancel {
        query_started_us: i64,
    },
    Terminate,
}

/// What [`SIGNAL`] found, or did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Found {
    /// It is the one the person saw; nothing was sent.
    Ready,
    Sent,
    /// No such session any more, or another one has its pid.
    Gone,
    /// The session does not run that query any more.
    Changed,
    Own,
    NotClient,
    Hidden,
}

#[derive(Deserialize)]
struct Target {
    user: Option<String>,
    application: Option<String>,
    found: Found,
}

/// `send`: signal the session when it is the one; otherwise only look.
fn signal_sql(pid: i32, started_us: i64, signal: Signal, send: bool) -> String {
    let at = |column: &str, us: i64| {
        format!(
            "((extract(epoch FROM s.{column}) OPERATOR(pg_catalog.*) 1000000)::pg_catalog.int8 \
             OPERATOR(pg_catalog.=) '{us}'::pg_catalog.int8)"
        )
    };
    let (function, same) = match signal {
        Signal::Cancel { query_started_us } => (
            "pg_cancel_backend",
            format!(
                "(s.state OPERATOR(pg_catalog.=) 'active' AND {})",
                at("query_start", query_started_us)
            ),
        ),
        Signal::Terminate => ("pg_terminate_backend", "true".to_owned()),
    };
    // PostgreSQL answers false for a process that has just ended.
    let sent = format!("CASE WHEN pg_catalog.{function}(s.pid) THEN 'sent' ELSE 'gone' END");
    SIGNAL
        .replace("{pid}", &pid.to_string())
        .replace("{usename}", &readable("s.usename"))
        .replace("{application}", &readable("s.application_name"))
        .replace("{started}", &at("backend_start", started_us))
        .replace("{same}", &same)
        .replace("{signal}", if send { &sent } else { "'ready'" })
}

/// The refusal of what was found, with its audit `reason`; `None` when it is the session.
fn signal_refusal(pid: i32, found: Found) -> Option<(&'static str, ToolError)> {
    let invalid = |why: &str| ToolError::invalid(TOOL, "pid", format!("session {pid} {why}"));
    Some(match found {
        Found::Ready | Found::Sent => return None,
        Found::Gone => (
            "session_gone",
            ToolError::not_found(
                TOOL,
                "session",
                format!("session {pid} has ended; nothing was sent"),
            ),
        ),
        Found::Changed => (
            "query_changed",
            ToolError::new(
                ToolErrorKind::Conflict,
                TOOL,
                format!("session {pid} does not run that query any more; nothing was sent"),
            ),
        ),
        Found::Own => (
            "own_session",
            invalid("is the one Mightyconsole reads the statistics on"),
        ),
        Found::NotClient => (
            "not_a_client_session",
            invalid("is a process of the server, not a client's session"),
        ),
        Found::Hidden => (
            "session_hidden",
            ToolError::new(
                ToolErrorKind::Forbidden,
                TOOL,
                format!(
                    "PostgreSQL hides session {pid} from this connection's user, so it cannot be \
                     checked; nothing was sent"
                ),
            ),
        ),
    })
}

fn locks_sql() -> String {
    LOCKS
        .replace("{datname}", &readable("d.datname"))
        .replace("{rows}", &MAX_LOCKS.to_string())
}

/// `texts`: with the statements' text.
fn statements_sql(e: &Extension, sort: DbPerfStatementSort, texts: bool) -> String {
    let schema = identifier(&e.schema);
    let (total, mean) = if e.split {
        ("total_exec_time", "mean_exec_time")
    } else {
        ("total_time", "mean_time")
    };
    let reset = if e.info {
        format!(
            "(SELECT (extract(epoch FROM stats_reset) * 1000)::int8 FROM {schema}.pg_stat_statements_info)"
        )
    } else {
        "NULL".to_owned()
    };
    let sort = match sort {
        DbPerfStatementSort::TotalTime => "total_ms",
        DbPerfStatementSort::MeanTime => "mean_ms",
        DbPerfStatementSort::Calls => "calls",
        DbPerfStatementSort::Rows => "rows",
        DbPerfStatementSort::BlocksHit => "shared_blks_hit",
        DbPerfStatementSort::BlocksRead => "shared_blks_read",
    };
    // The schema's name goes in last: a brace in it is not a place to fill.
    STATEMENTS
        .replace("{total}", total)
        .replace("{mean}", mean)
        .replace("{sort}", sort)
        .replace("{rows}", &MAX_STATEMENTS.to_string())
        .replace("{cut}", &cut(STATEMENT_TEXT))
        .replace("{text}", &STATEMENT_TEXT.to_string())
        .replace("{reset}", &reset)
        .replace("{texts}", if texts { "true" } else { "false" })
        .replace("{query}", &readable("query"))
        .replace("{rolname}", &readable("r.rolname"))
        .replace("{schema}", &schema)
}

async fn statements(
    c: &DbConnection,
    sort: DbPerfStatementSort,
) -> Result<DbPerfStatements, ToolError> {
    let extension = many::<Extension>(c, STATEMENTS_EXTENSION.into())
        .await?
        .pop();
    let failed = |e: &ToolError, code: &str| e.remote.as_ref().is_some_and(|r| r.code == code);
    let status = match &extension {
        None => DbPerfStatementsStatus::NotInstalled,
        Some(e) if !e.own => {
            return Err(ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                "this version of pg_stat_statements is too old: run ALTER EXTENSION pg_stat_statements UPDATE",
            ));
        }
        Some(e) => match one::<DbPerfStatements>(c, statements_sql(e, sort, true)).await {
            Err(e) if failed(&e, NOT_LOADED) => DbPerfStatementsStatus::NotLoaded,
            // The extension reads the texts of every database, and stops at the first it cannot
            // convert: the numbers are there without them.
            Err(why) if failed(&why, NOT_IN_ENCODING) => {
                return one(c, statements_sql(e, sort, false)).await;
            }
            other => return other,
        },
    };
    let database = "SELECT pg_catalog.to_json(pg_catalog.current_database())::text";
    Ok(DbPerfStatements {
        status,
        database: one(c, database.into()).await?,
        reset_ms: None,
        statements: Vec::new(),
        total: 0,
    })
}

async fn progress(c: &DbConnection) -> Result<DbPerfProgress, ToolError> {
    match progress_sql(&many::<String>(c, PROGRESS_VIEWS.into()).await?) {
        Some(sql) => one(c, sql).await,
        None => Ok(DbPerfProgress { tasks: Vec::new() }),
    }
}

/// `everyMs` when it is in bounds, or the default.
fn every(input: Option<u32>) -> Result<Duration, ToolError> {
    let ms = input.unwrap_or(DEFAULT_EVERY_MS);
    if !(MIN_EVERY_MS..=MAX_EVERY_MS).contains(&ms) {
        return Err(ToolError::invalid(
            TOOL,
            "everyMs",
            format!("{MIN_EVERY_MS} to {MAX_EVERY_MS}"),
        ));
    }
    Ok(Duration::from_millis(ms.into()))
}

// ---- The procedures ----

/// `db.perf.*`.
pub struct DbPerfApi(pub Arc<Hub>);

impl DbPerfApi {
    fn connection(&self, ctx: &Ctx, conn_id: &str) -> Result<Arc<DbConnection>, ToolError> {
        Ok(self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, conn_id)?
            .value)
    }

    /// Signals the session `pid` when it is still the one the person saw.
    async fn signal(
        &self,
        ctx: &Ctx,
        conn_id: &str,
        pid: i32,
        started_us: i64,
        signal: Signal,
    ) -> Result<Empty, ToolError> {
        let note = |fields| self.0.audit_notes().add(ctx, fields);
        let refuse = |(reason, e): (&str, ToolError)| {
            note(vec![("reason", reason.to_owned())]);
            Err(e)
        };
        note(vec![("pid", pid.to_string())]);
        let c = match self.connection(ctx, conn_id) {
            Ok(c) => c,
            Err(e) => return refuse(("not_sent", e)),
        };
        // First who it is, for the audit log: the answer to the signal itself may never come.
        let target: Target = match one(&c, signal_sql(pid, started_us, signal, false)).await {
            Ok(target) => target,
            Err(e) => return refuse(("not_sent", e)),
        };
        // The user of another session that has the pid now is not the one the person asked for.
        if target.found != Found::Gone {
            note(vec![
                ("db_user", target.user.unwrap_or_default()),
                ("application", target.application.unwrap_or_default()),
            ]);
        }
        if let Some(refusal) = signal_refusal(pid, target.found) {
            return refuse(refusal);
        }
        let sent: Result<Target, _> = one(&c, signal_sql(pid, started_us, signal, true)).await;
        match sent {
            Ok(target) => signal_refusal(pid, target.found).map_or(Ok(Empty {}), refuse),
            Err(e) if e.remote.as_ref().is_some_and(|r| r.code == NOT_PERMITTED) => {
                refuse(("database_refused", e))
            }
            Err(e) => {
                let message = format!(
                    "{}; the signal to session {pid} may have been sent",
                    e.message
                );
                Err(ToolError { message, ..e }.retryable(false))
            }
        }
    }
}

#[rpc::router(namespace = "db.perf")]
impl DbPerfApi {
    /// The counters now, and again every interval until the client leaves or the connection ends.
    #[rpc::subscription(perm = "db.read", risk = Risk::Read)]
    async fn sample(
        &self,
        ctx: Ctx,
        input: DbPerfSampleInput,
        events: EventSink<DbPerfSample>,
    ) -> ToolResult<()> {
        let every = every(input.every_ms)?;
        let (h, _busy) = self
            .0
            .busy::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        // Until when the size is not read again, and what it was.
        let mut size: Option<(Instant, Option<u64>)> = None;
        loop {
            let read = async {
                let bytes = match size {
                    Some((until, bytes)) if Instant::now() < until => bytes,
                    _ => {
                        let bytes = database_size(&h.value).await;
                        let keep = if bytes.is_some() {
                            SIZE_KEPT
                        } else {
                            SIZE_GIVEN_UP
                        };
                        size = Some((Instant::now() + keep, bytes));
                        bytes
                    }
                };
                let mut sample = one::<DbPerfSample>(&h.value, SAMPLE.into()).await?;
                sample.size_bytes = bytes;
                Ok::<_, ToolError>(sample)
            };
            let sample = tokio::select! {
                biased;
                () = h.token.cancelled() => return Err(ToolError::connection_gone(TOOL).into()),
                () = ctx.cancelled() => return Ok(()),
                sample = read => sample?,
            };
            events.send(&sample).await?;
            tokio::select! {
                biased;
                () = h.token.cancelled() => return Err(ToolError::connection_gone(TOOL).into()),
                () = ctx.cancelled() => return Ok(()),
                () = tokio::time::sleep(every) => {}
            }
        }
    }

    /// The server's sessions, and who waits for whom.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn activity(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbPerfActivity> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(one(&c, activity_sql()).await?)
    }

    /// The locks held and waited for.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn locks(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbPerfLocks> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(one(&c, locks_sql()).await?)
    }

    /// The database's statements that cost most, from `pg_stat_statements`; without it, why.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn statements(
        &self,
        ctx: Ctx,
        input: DbPerfStatementsInput,
    ) -> ToolResult<DbPerfStatements> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(statements(&c, input.sort).await?)
    }

    /// The largest tables: how they are read, their dead rows, vacuum, estimated bloat.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn tables(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbPerfTables> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(one(&c, relations_sql(TABLES)).await?)
    }

    /// The largest indexes, and how much each is used.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn indexes(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbPerfIndexes> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(one(&c, relations_sql(INDEXES)).await?)
    }

    /// The replicas that read from this server, with their lag.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn replication(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbPerfReplication> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(one(&c, REPLICATION.into()).await?)
    }

    /// The commands that say how far they are (vacuum, index builds, copies, backups).
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn progress(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbPerfProgress> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(progress(&c).await?)
    }

    /// Asks PostgreSQL to cancel the query a session runs, if it still runs the one named.
    #[rpc::mutation(name = "cancelBackend", perm = "db.destroy", risk = Risk::Destructive)]
    async fn cancel_backend(&self, ctx: Ctx, input: DbPerfCancelInput) -> ToolResult<Empty> {
        let signal = Signal::Cancel {
            query_started_us: input.query_started_us,
        };
        Ok(self
            .signal(&ctx, &input.conn_id, input.pid, input.started_us, signal)
            .await?)
    }

    /// Asks PostgreSQL to end a session, if the pid is still the one named.
    #[rpc::mutation(name = "terminateBackend", perm = "db.destroy", risk = Risk::Destructive)]
    async fn terminate_backend(&self, ctx: Ctx, input: DbPerfTerminateInput) -> ToolResult<Empty> {
        let signal = Signal::Terminate;
        Ok(self
            .signal(&ctx, &input.conn_id, input.pid, input.started_us, signal)
            .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_interval_has_bounds() {
        assert_eq!(every(None).unwrap(), Duration::from_secs(5));
        assert_eq!(every(Some(2_000)).unwrap(), Duration::from_secs(2));
        for ms in [0, 1_999, 60_001] {
            assert!(every(Some(ms)).is_err(), "{ms}");
        }
    }

    #[test]
    fn every_place_of_a_statement_is_filled() {
        let mut all = vec![
            SAMPLE.to_owned(),
            relations_sql(TABLES),
            relations_sql(INDEXES),
            activity_sql(),
            locks_sql(),
            signal_sql(1, 2, Signal::Terminate, true),
            signal_sql(
                1,
                2,
                Signal::Cancel {
                    query_started_us: 3,
                },
                true,
            ),
        ];
        for split in [false, true] {
            let e = Extension {
                schema: "ext".into(),
                own: true,
                split,
                info: split,
            };
            all.push(statements_sql(&e, DbPerfStatementSort::TotalTime, split));
        }
        for sql in all {
            assert!(!sql.contains('{'), "{sql}");
            // A database in another encoding may have no other characters.
            assert!(sql.is_ascii(), "{sql}");
        }
        // The extension's schema may have any name.
        let odd = Extension {
            schema: "a\"{rows}".into(),
            own: true,
            split: true,
            info: true,
        };
        let sql = statements_sql(&odd, DbPerfStatementSort::Calls, true);
        assert!(sql.contains("FROM \"a\"\"{rows}\".pg_stat_statements(true)\n"));
        assert!(sql.contains("ORDER BY calls DESC"));
    }

    #[test]
    fn only_the_progress_views_of_the_server_are_read() {
        assert!(progress_sql(&[]).is_none());
        assert!(progress_sql(&["pg_stat_progress_new".to_owned()]).is_none());
        let sql = progress_sql(&["pg_stat_progress_vacuum".to_owned()]).unwrap();
        assert!(sql.contains("pg_stat_progress_vacuum") && !sql.contains("UNION"));
    }
}
