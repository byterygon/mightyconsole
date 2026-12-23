//! What the catalogue says (DOC-33 §4, DOC-19 §2, TSK-66): the schema tree's tables and columns
//! (`db.schema.tables`, `columns`), the server's version, the relations of
//! a schema (`db.relations`, the ER diagram's and what [`super::compare`] compares), the PostGIS
//! columns (`db.map.detect`) and the names of a result's user-defined types ([`headers`]).
//!
//! - **Fixed statements.** Each read is one statement of this module on the connection's browser
//!   session, which is read only whatever the caller's role: the driver runs it inside `BEGIN
//!   TRANSACTION READ ONLY` … `ROLLBACK`. Names go in as string literals (`literal`); the one
//!   identifier, the schema PostGIS is installed in, is quoted (`identifier`).
//! - **One statement, one moment.** The schema model is one statement, so a table never comes
//!   without the columns it had then. For that transaction the `search_path` is the schema itself
//!   (names of the schema come bare and all others qualified) and the settings PostgreSQL prints
//!   constants with are fixed (`PRINTED_WITH`), so the same schema reads the same on two
//!   connections, whatever their logins' settings.
//! - **The login's `search_path`** decides only which tables are listed without a schema and which
//!   type names come bare: `as_the_login` sets it when the statement already runs, and its
//!   operators and functions were found before that.
//! - **No long wait for a lock.** Printing a definition locks its table, so a table another session
//!   has locked ends the read after `LOCK_WAIT_MS`: the schema tree waits for the same session.
//! - **The server is not trusted.** Rows come as one JSON text each and are decoded strictly: an
//!   answer that does not read is an error, never a partial model. An answer is at most
//!   [`MAX_ANSWER_BYTES`] and 30 seconds long.
//! - **What a login may not see.** `pg_catalog` shows every login the definition of every object, as
//!   in the schema tree, so a table the login may not SELECT from is in the model. A schema it has no
//!   USAGE on is refused: PostgreSQL leaves such a schema out of the `search_path`, so its model
//!   would read differently from the same schema's elsewhere. PostGIS's own views list only the
//!   columns of tables the login may SELECT from.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;
use std::time::{Duration, Instant};

use ambidex::{Ctx, rpc};
use arrow_array::cast::AsArray as _;
use arrow_schema::{Field, Schema, SchemaRef};
use db_driver::{Connection, DbError, ExecuteOptions, NextItem, OperationId};
use db_driver_postgres::{AccessMode, TYPE_MODIFIER_METADATA, TYPE_OID_METADATA};
use schemars::JsonSchema;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use super::basemaps::{
    self, DbBasemap, DbBasemapInput, DbBasemapList, DbBasemapTileInput, DbBasemapTileSummary,
};
use super::export::IpcDecoder;
use super::mapsource::{self, DbMapOpenSourceInput, DbMapSource, DbMapSourceFileInput, MapSource};
use super::maptable::{
    self, DbMapCloseTableInput, DbMapOpenTableInput, DbMapRow, DbMapRowInput, DbMapTable,
    DbMapTileInput, DbMapTileSummary,
};
use super::profile::ConnectDbProfile;
use super::schema::{DbColumnInfo, DbTableInfo};
use super::{DbConnIdInput, DbConnection, TOOL, db_error};
use crate::core::{Empty, Hub, RemoteError, ToolError, ToolErrorKind, ToolResult, random_id};

/// One catalogue answer, at most: two of them and what differs still fit a frame (16 MiB).
pub const MAX_ANSWER_BYTES: usize = 6 * 1024 * 1024;
/// One catalogue read, at most.
const DEADLINE_MS: u64 = 30_000;
/// A catalogue read waits at most this long for a table another session has locked.
pub(super) const LOCK_WAIT_MS: u64 = 2_000;
/// What `pg_get_expr`, `pg_get_constraintdef` and `pg_get_indexdef` print constants and names
/// with, set to PostgreSQL's own defaults (and UTC): a login or a database may have others.
const PRINTED_WITH: [(&str, &str); 8] = [
    ("TimeZone", "UTC"),
    ("DateStyle", "ISO, MDY"),
    ("IntervalStyle", "postgres"),
    ("extra_float_digits", "1"),
    ("bytea_output", "hex"),
    ("lc_monetary", "C"),
    ("standard_conforming_strings", "on"),
    ("quote_all_identifiers", "off"),
];
/// Tables one `db.relations` may name.
pub const MAX_TABLES: usize = 1000;

// ---- What goes over the wire (and, for the model, into a snapshot) ----

/// A table and the columns of a foreign key's other side, in the key's order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnsRef {
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbTableRef {
    pub schema: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnModel {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    /// What follows the type: `COLLATE …`, `DEFAULT …`, `GENERATED …`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub clause: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbConstraintKind {
    PrimaryKey,
    ForeignKey,
    Unique,
    Check,
    Exclusion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbConstraintModel {
    pub name: String,
    pub kind: DbConstraintKind,
    /// In the constraint's order; empty for a check over no column.
    pub columns: Vec<String>,
    /// As the server writes it: `FOREIGN KEY (a, b) REFERENCES t(x, y) ON DELETE CASCADE`.
    pub definition: String,
    /// A foreign key's other side.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub references: Option<DbColumnsRef>,
}

/// An index that is not a constraint's own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbIndexModel {
    pub name: String,
    pub unique: bool,
    /// From the method on: `btree (placed_at DESC) WHERE …`.
    pub definition: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbTableModel {
    pub name: String,
    /// As the schema tree names it: `table`, `partitioned table`, `view`, …
    pub kind: String,
    /// The table this is a partition of.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub partition_of: Option<DbTableRef>,
    /// Which of its rows a partition holds: `FOR VALUES FROM (…) TO (…)`, `DEFAULT`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub partition_bound: Option<String>,
    /// How a partitioned table is divided: `RANGE (placed_at)`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub partition_key: Option<String>,
    /// The tables it inherits from (`INHERITS`), in that order; a partition has none.
    pub inherits: Vec<DbTableRef>,
    /// In table order.
    pub columns: Vec<DbColumnModel>,
    /// By name.
    pub constraints: Vec<DbConstraintModel>,
    /// By name.
    pub indexes: Vec<DbIndexModel>,
}

/// The tables of one schema, by name.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSchemaModel {
    pub schema: String,
    pub tables: Vec<DbTableModel>,
}

/// A foreign key of a table outside the answer, into one inside it.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbIncomingKey {
    pub schema: String,
    pub table: String,
    pub name: String,
    pub columns: Vec<String>,
    /// The table of the answer it references, and its columns.
    pub to_table: String,
    pub to_columns: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbRelationsInput {
    pub conn_id: String,
    pub schema: String,
    /// Only these tables (1 to 1000); `null` is every table of the schema.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub tables: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbRelations {
    pub schema: String,
    pub tables: Vec<DbTableModel>,
    /// Foreign keys into these tables from any other table, of any schema.
    pub referenced_by: Vec<DbIncomingKey>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbPostgisKind {
    Geometry,
    Geography,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapDetectInput {
    pub conn_id: String,
    /// Only the columns of this schema.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub schema: Option<String>,
}

/// A PostGIS column of a table or view the login may SELECT from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapColumn {
    pub schema: String,
    pub table: String,
    pub column: String,
    pub kind: DbPostgisKind,
    /// The shape the column is declared with, as PostGIS writes it (`POINT`, `Polygon`,
    /// `GEOMETRY` for any).
    #[serde(rename = "type")]
    pub shape: String,
    /// 0 when the column does not declare one.
    pub srid: i32,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapDetectOutput {
    /// The PostGIS extension's version; absent when the database has no PostGIS.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub postgis: Option<String>,
    pub columns: Vec<DbMapColumn>,
}

// ---- Reading the catalogue ----

/// `text` as a string literal, whatever `standard_conforming_strings` says; a NUL, which no
/// PostgreSQL text holds, is refused.
pub(super) fn literal(field: &str, text: &str) -> Result<String, ToolError> {
    if text.contains('\0') {
        return Err(ToolError::invalid(TOOL, field, "no NUL character"));
    }
    let quoted = text.replace('\'', "''");
    Ok(if quoted.contains('\\') {
        format!("E'{}'", quoted.replace('\\', "\\\\"))
    } else {
        format!("'{quoted}'")
    })
}

/// `name` as a quoted identifier.
pub(super) fn identifier(name: &str) -> String {
    format!("\"{}\"", name.replace('"', "\"\""))
}

/// SQLSTATE `lock_not_available`: `lock_timeout` passed.
const LOCK_NOT_AVAILABLE: &str = "55P03";

/// The browser session, held.
pub(super) type BrowserSession = tokio::sync::OwnedMutexGuard<Box<dyn Connection>>;

pub(super) fn unreadable() -> ToolError {
    ToolError::new(
        ToolErrorKind::Remote,
        TOOL,
        "the database's catalogue answer does not read",
    )
}

/// An error with the SQLSTATE the server would give for it.
fn remote(message: String, sqlstate: &str) -> ToolError {
    ToolError::new(ToolErrorKind::Remote, TOOL, message).with_remote(RemoteError {
        code: sqlstate.into(),
        name: None,
        detail: None,
    })
}

/// The refusal of an answer over a size limit; `narrow` says how to ask for less.
pub fn too_large(narrow: &str) -> ToolError {
    let message = format!("the answer is too large to show: {narrow}");
    remote(message, "54000")
}

/// The error of a catalogue statement: a lock not had in time says so.
fn read_error(e: DbError) -> ToolError {
    match e {
        DbError::DatabaseError(q) if q.sqlstate.as_deref() == Some(LOCK_NOT_AVAILABLE) => remote(
            "another session has locked a table this reads: try again when it is done".into(),
            LOCK_NOT_AVAILABLE,
        )
        .retryable(true),
        e => db_error(e),
    }
}

/// [`rows_on`] the browser session, after the reads before it.
async fn rows<T: DeserializeOwned + Send + 'static>(
    c: &DbConnection,
    sql: String,
    narrow: &'static str,
) -> Result<Vec<T>, ToolError> {
    let session = Arc::clone(&c.browser).lock_owned().await;
    rows_on(session, sql, narrow, DEADLINE_MS).await
}

/// Runs one fixed statement whose single column is a JSON text, one `T` per row. It runs as its
/// own task: a caller that goes away does not leave the session's wire in the middle of a message.
pub(super) async fn rows_on<T: DeserializeOwned + Send + 'static>(
    session: BrowserSession,
    sql: String,
    narrow: &'static str,
    deadline_ms: u64,
) -> Result<Vec<T>, ToolError> {
    read_rows(session, sql, narrow, deadline_ms, CancellationToken::new()).await
}

/// [`rows_on`], whose statement is cancelled on the server when the caller goes away.
pub(super) async fn rows_wanted<T: DeserializeOwned + Send + 'static>(
    session: BrowserSession,
    sql: String,
    narrow: &'static str,
    deadline_ms: u64,
) -> Result<Vec<T>, ToolError> {
    let unwanted = CancellationToken::new();
    let _wanted = unwanted.clone().drop_guard();
    read_rows(session, sql, narrow, deadline_ms, unwanted).await
}

async fn read_rows<T: DeserializeOwned + Send + 'static>(
    session: BrowserSession,
    sql: String,
    narrow: &'static str,
    deadline_ms: u64,
    unwanted: CancellationToken,
) -> Result<Vec<T>, ToolError> {
    let op = OperationId(format!("catalogue-{}", random_id()));
    let read = async move {
        let answer = rows_of(&session, &op, &sql, narrow, deadline_ms);
        tokio::pin!(answer);
        tokio::select! {
            biased;
            answer = &mut answer => answer,
            () = unwanted.cancelled() => {
                let _ = session.cancel(&op).await;
                // The session is given back when the statement has ended.
                let _ = tokio::time::timeout(super::query::CANCEL_SETTLE, answer).await;
                Err(db_error(DbError::Cancelled))
            }
        }
    };
    tokio::spawn(read).await.map_err(|_| unreadable())?
}

async fn rows_of<T: DeserializeOwned>(
    session: &BrowserSession,
    op: &OperationId,
    sql: &str,
    narrow: &str,
    deadline_ms: u64,
) -> Result<Vec<T>, ToolError> {
    let opts = ExecuteOptions {
        max_rows: None,
        deadline_ms: Some(deadline_ms),
        batch_size_hint: None,
    };
    let mut stream = session.execute(op, sql, opts).await.map_err(read_error)?;
    let mut decoder = IpcDecoder::new();
    let mut out = Vec::new();
    let mut size = 0;
    loop {
        match stream.next().await.map_err(read_error)? {
            Some(NextItem::Chunk(chunk)) => {
                for batch in decoder.push(&chunk).map_err(|_| unreadable())? {
                    let texts = batch
                        .columns()
                        .first()
                        .and_then(|c| c.as_string_opt::<i32>())
                        .ok_or_else(unreadable)?;
                    for text in texts {
                        let text = text.ok_or_else(unreadable)?;
                        size += text.len();
                        if size > MAX_ANSWER_BYTES {
                            return Err(too_large(narrow));
                        }
                        out.push(serde_json::from_str(text).map_err(|_| unreadable())?);
                    }
                }
            }
            Some(NextItem::Finished(_)) => return Ok(out),
            None => return Err(unreadable()),
        }
    }
}

// ---- The schema tree ----

/// The kinds of relation listed as tables.
const RELKINDS: &str = "('r', 'p', 'v', 'm', 'f')";

/// The name of the relation kind `relkind`, as SQL.
fn kind_name(relkind: &str) -> String {
    format!(
        "CASE {relkind} WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned table' \
           WHEN 'v' THEN 'view' WHEN 'm' THEN 'materialized view' ELSE 'foreign table' END"
    )
}

/// The relations `c` (in the namespace `n`) of `schema`, or without one those an unqualified name
/// finds, as SQL.
fn listed(schema: Option<&str>) -> Result<String, ToolError> {
    let of = match schema {
        Some(schema) => format!("n.nspname::text = {}", literal("schema", schema)?),
        None => as_the_login("pg_catalog.pg_table_is_visible(c.oid)"),
    };
    Ok(format!("c.relkind IN {RELKINDS} AND {of}"))
}

/// The tables and views of `schema`, by name, with PostgreSQL's estimate of their rows.
pub async fn tables(c: &DbConnection, schema: Option<&str>) -> Result<Vec<DbTableInfo>, ToolError> {
    let kind = kind_name("c.relkind");
    let mut only = listed(schema)?;
    if schema.is_none() {
        // Always on the search path.
        only += " AND n.nspname NOT IN ('pg_catalog', 'information_schema')";
    }
    // A table never analysed has -1, before PostgreSQL 14 no row and no page: not known, not empty.
    let sql = format!(
        "SELECT pg_catalog.json_build_object('schema', n.nspname, 'name', c.relname, \
           'kind', {kind}, \
           'rows', CASE WHEN c.relkind <> 'v' AND c.reltuples >= 0 \
                     AND (c.reltuples > 0 OR c.relpages <> 0) THEN c.reltuples::int8 END)::text \
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         WHERE {only} ORDER BY n.nspname, c.relname"
    );
    rows(c, sql, "the schema has too many tables").await
}

/// The columns of a table, in its order, with the marks of its primary and foreign keys. A missing
/// table is an error (`42P01`), not an empty list, because a table can have no columns.
pub async fn columns(
    c: &DbConnection,
    schema: Option<&str>,
    table: &str,
) -> Result<Vec<DbColumnInfo>, ToolError> {
    let only = listed(schema)?;
    let name = literal("table", table)?;
    let type_name = as_the_login("pg_catalog.format_type(a.atttypid, a.atttypmod)");
    // A table without columns answers one null. A foreign key PostgreSQL keeps for its own use is
    // left out, as in the model.
    let sql = format!(
        "SELECT CASE WHEN a.attnum IS NULL THEN 'null' ELSE pg_catalog.json_build_object( \
           'name', a.attname, 'typeName', {type_name}, \
           'nullable', NOT a.attnotnull, \
           'primaryKey', EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k \
              WHERE k.conrelid = c.oid AND k.contype = 'p' AND a.attnum = ANY (k.conkey)), \
           'references', (SELECT pg_catalog.json_build_object('schema', o.nspname, 'name', r.relname) \
              FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class r ON r.oid = k.confrelid \
              JOIN pg_catalog.pg_namespace o ON o.oid = r.relnamespace \
              WHERE k.conrelid = c.oid AND k.contype = 'f' AND a.attnum = ANY (k.conkey) \
                AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint p \
                                WHERE p.oid = k.conparentid AND p.conrelid = k.conrelid) \
              ORDER BY k.conname LIMIT 1))::text END \
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace \
         LEFT JOIN pg_catalog.pg_attribute a \
           ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped \
         WHERE {only} AND c.relname::text = {name} ORDER BY a.attnum"
    );
    let found: Vec<Option<DbColumnInfo>> = rows(c, sql, "the table has too many columns").await?;
    if found.is_empty() {
        return Err(remote("relation does not exist".into(), "42P01"));
    }
    Ok(found.into_iter().flatten().collect())
}

/// The server's version number, without what its packager adds (`16.4 (Debian …)`). A server that
/// does not say one is still a connection.
pub async fn server_version(c: &DbConnection) -> Option<String> {
    let sql = "SELECT pg_catalog.to_json(pg_catalog.current_setting('server_version'))::text";
    let said: Vec<String> = rows(c, sql.into(), "").await.ok()?;
    let number = said.first()?.split_whitespace().next()?;
    Some(number.chars().take(32).collect())
}

// ---- The schema model ----

/// One row of the model's statement.
#[derive(Deserialize)]
#[serde(tag = "k", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum Row {
    /// The schema exists; whether the login has USAGE on it.
    Schema {
        usable: bool,
    },
    Table {
        name: String,
        kind: String,
        partition_of: Option<DbTableRef>,
        partition_bound: Option<String>,
        partition_key: Option<String>,
        inherits: Vec<DbTableRef>,
    },
    Column {
        table: String,
        n: i32,
        #[serde(flatten)]
        column: DbColumnModel,
    },
    Constraint {
        table: String,
        #[serde(flatten)]
        constraint: DbConstraintModel,
    },
    Index {
        table: String,
        #[serde(flatten)]
        index: DbIndexModel,
    },
    Incoming(DbIncomingKey),
}

/// The names of the columns `$numbers` (an `int2[]`) of the table `$table`, in that order, as SQL.
fn column_names(numbers: &str, table: &str) -> String {
    format!(
        "(SELECT COALESCE(pg_catalog.json_agg(a.attname ORDER BY u.n), '[]') \
          FROM pg_catalog.unnest({numbers}) WITH ORDINALITY u(num, n) \
          JOIN pg_catalog.pg_attribute a ON a.attrelid = {table} AND a.attnum = u.num)"
    )
}

/// Sets `name` for the transaction, as SQL.
pub(super) fn set_local(name: &str, value: &str) -> String {
    format!("pg_catalog.set_config('{name}', '{value}', true)")
}

/// `value`, as SQL, with the `search_path` the database gives the login, for the rest of the
/// transaction. Only for a function in C that looks names up when it runs: the statement itself was
/// analysed before, with the browser session's own path. `CASE` makes the setting come first.
fn as_the_login(value: &str) -> String {
    format!(
        "CASE WHEN (SELECT pg_catalog.set_config('search_path', reset_val, true) \
           FROM pg_catalog.pg_settings WHERE name = 'search_path') IS NOT NULL THEN {value} END"
    )
}

/// The one statement of a schema's model.
///
/// - The settings are made in `s`, which every other part reads from, so before any definition is
///   printed.
/// - PostgreSQL keeps extra foreign keys for its own use, one per partition of a referenced
///   partitioned table, on the same referencing table as the key they come from: those are left
///   out (`f`), and an incoming key is listed once, as declared.
/// - An index's `CREATE … USING ` is taken off when it is exactly the one expected, so what is left
///   does not name the schema or the table.
/// - `NOT NULL` constraints (PostgreSQL 18) and triggers are not constraints here: the column says
///   whether it is nullable.
fn model_sql(schema: &str, tables: Option<&[String]>) -> Result<String, ToolError> {
    let schema = literal("schema", schema)?;
    let only = match tables {
        None => String::new(),
        Some(names) => {
            let names = names
                .iter()
                .map(|n| literal("tables", n))
                .collect::<Result<Vec<_>, _>>()?;
            format!(
                "AND c.relname::text = ANY (ARRAY[{}]::text[])",
                names.join(", ")
            )
        }
    };
    let settings = PRINTED_WITH
        .iter()
        .map(|(name, value)| set_local(name, value))
        .collect::<Vec<_>>()
        .join(", ");
    let lock_wait = set_local("lock_timeout", &LOCK_WAIT_MS.to_string());
    let parents = |of: &str| {
        format!(
            "SELECT pg_catalog.json_build_object('schema', n.nspname, 'name', p.relname) AS parent, \
               i.inhseqno \
             FROM pg_catalog.pg_inherits i JOIN pg_catalog.pg_class p ON p.oid = i.inhparent \
             JOIN pg_catalog.pg_namespace n ON n.oid = p.relnamespace \
             WHERE i.inhrelid = r.oid AND {of}"
        )
    };
    let (partition_of, inherits) = (parents("r.relispartition"), parents("NOT r.relispartition"));
    let kind = kind_name("r.relkind");
    let own = column_names("c.conkey", "c.conrelid");
    let other = column_names("c.confkey", "c.confrelid");
    Ok(format!(
        r#"
WITH s AS MATERIALIZED (
  SELECT n.oid, n.nspname,
         pg_catalog.concat({lock_wait}, {settings},
           pg_catalog.set_config('search_path', pg_catalog.quote_ident(n.nspname), true)) AS settings
  FROM pg_catalog.pg_namespace n WHERE n.nspname::text = {schema}
), r AS MATERIALIZED (
  SELECT c.oid, c.relname, c.relkind, c.relispartition, c.relpartbound, s.nspname, s.settings
  FROM s JOIN pg_catalog.pg_class c ON c.relnamespace = s.oid
  WHERE c.relkind IN {RELKINDS} {only}
), f AS (
  SELECT c.* FROM pg_catalog.pg_constraint c
  LEFT JOIN pg_catalog.pg_constraint p ON p.oid = c.conparentid
  WHERE p.oid IS NULL OR p.conrelid <> c.conrelid
)
SELECT pg_catalog.json_build_object('k', 'schema',
  'usable', pg_catalog.has_schema_privilege(s.oid, 'USAGE'))::text
FROM s
UNION ALL
SELECT pg_catalog.json_build_object('k', 'table', 'name', r.relname,
  'kind', {kind},
  'partitionOf', (SELECT o.parent FROM ({partition_of}) o),
  'partitionBound', pg_catalog.pg_get_expr(r.relpartbound, r.oid),
  'partitionKey', pg_catalog.pg_get_partkeydef(r.oid),
  'inherits', (SELECT COALESCE(pg_catalog.json_agg(o.parent ORDER BY o.inhseqno), '[]')
               FROM ({inherits}) o))::text
FROM r
UNION ALL
SELECT pg_catalog.json_build_object('k', 'column', 'table', r.relname, 'n', a.attnum,
  'name', a.attname, 'typeName', pg_catalog.format_type(a.atttypid, a.atttypmod),
  'nullable', NOT a.attnotnull,
  'clause', NULLIF(pg_catalog.concat_ws(' ',
    (SELECT 'COLLATE ' || pg_catalog.format('%I.%I', n.nspname, o.collname)
     FROM pg_catalog.pg_collation o JOIN pg_catalog.pg_namespace n ON n.oid = o.collnamespace
     WHERE o.oid = a.attcollation AND a.attcollation <> t.typcollation),
    CASE WHEN a.attidentity = 'a' THEN 'GENERATED ALWAYS AS IDENTITY'
         WHEN a.attidentity = 'd' THEN 'GENERATED BY DEFAULT AS IDENTITY'
         WHEN a.attgenerated <> '' THEN
           'GENERATED ALWAYS AS (' || pg_catalog.pg_get_expr(d.adbin, d.adrelid) || ') '
           || CASE a.attgenerated WHEN 's' THEN 'STORED' ELSE 'VIRTUAL' END
         ELSE 'DEFAULT ' || pg_catalog.pg_get_expr(d.adbin, d.adrelid) END), ''))::text
FROM r JOIN pg_catalog.pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped
JOIN pg_catalog.pg_type t ON t.oid = a.atttypid
LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
UNION ALL
SELECT pg_catalog.json_build_object('k', 'constraint', 'table', r.relname, 'name', c.conname,
  'kind', CASE c.contype WHEN 'p' THEN 'primaryKey' WHEN 'f' THEN 'foreignKey' WHEN 'u' THEN 'unique'
                         WHEN 'c' THEN 'check' ELSE 'exclusion' END,
  'columns', {own}, 'definition', pg_catalog.pg_get_constraintdef(c.oid),
  'references', (
    SELECT pg_catalog.json_build_object('schema', n.nspname, 'table', p.relname, 'columns', {other})
    FROM pg_catalog.pg_class p JOIN pg_catalog.pg_namespace n ON n.oid = p.relnamespace
    WHERE p.oid = c.confrelid AND c.contype = 'f'))::text
FROM r JOIN f c ON c.conrelid = r.oid AND c.contype IN ('p', 'f', 'u', 'c', 'x')
UNION ALL
SELECT pg_catalog.json_build_object('k', 'index', 'table', r.relname, 'name', x.relname,
  'unique', i.indisunique,
  'definition', CASE WHEN pg_catalog.starts_with(d.def, d.head)
                     THEN pg_catalog.substr(d.def, pg_catalog.length(d.head) + 1) ELSE d.def END)::text
FROM r JOIN pg_catalog.pg_index i ON i.indrelid = r.oid
JOIN pg_catalog.pg_class x ON x.oid = i.indexrelid
CROSS JOIN LATERAL (
  SELECT pg_catalog.pg_get_indexdef(x.oid) AS def,
         pg_catalog.format('CREATE %sINDEX %I ON %s%I.%I USING ',
           CASE WHEN i.indisunique THEN 'UNIQUE ' ELSE '' END, x.relname,
           CASE x.relkind WHEN 'I' THEN 'ONLY ' ELSE '' END, r.nspname, r.relname) AS head) d
WHERE NOT EXISTS (SELECT 1 FROM pg_catalog.pg_constraint k
                  WHERE k.conindid = x.oid AND k.contype IN ('p', 'u', 'x'))
UNION ALL
SELECT pg_catalog.json_build_object('k', 'incoming', 'schema', n.nspname, 'table', p.relname,
  'name', c.conname, 'columns', {own}, 'toTable', r.relname, 'toColumns', {other})::text
FROM r JOIN pg_catalog.pg_constraint c
  ON c.confrelid = r.oid AND c.contype = 'f' AND c.conparentid = 0
JOIN pg_catalog.pg_class p ON p.oid = c.conrelid
JOIN pg_catalog.pg_namespace n ON n.oid = p.relnamespace
WHERE c.conrelid NOT IN (SELECT oid FROM r)
"#
    ))
}

/// The tables of `schema` (or only `tables`) with their columns, constraints and indexes, and the
/// foreign keys into them from elsewhere. A schema, or a table that was named, that does not exist
/// is an error.
pub async fn relations(
    c: &DbConnection,
    schema: &str,
    tables: Option<&[String]>,
) -> Result<DbRelations, ToolError> {
    if tables.is_some_and(|t| t.is_empty() || t.len() > MAX_TABLES) {
        return Err(ToolError::invalid(
            TOOL,
            "tables",
            format!("1 to {MAX_TABLES} tables"),
        ));
    }
    let sql = model_sql(schema, tables)?;
    let mut usable = None;
    let mut found: BTreeMap<String, DbTableModel> = BTreeMap::new();
    let mut parts = Vec::new();
    let mut referenced_by = Vec::new();
    for row in rows::<Row>(c, sql, "choose fewer tables, or a smaller schema").await? {
        match row {
            Row::Schema { usable: may } => usable = Some(may),
            Row::Table {
                name,
                kind,
                partition_of,
                partition_bound,
                partition_key,
                inherits,
            } => {
                let table = DbTableModel {
                    name: name.clone(),
                    kind,
                    partition_of,
                    partition_bound,
                    partition_key,
                    inherits,
                    columns: Vec::new(),
                    constraints: Vec::new(),
                    indexes: Vec::new(),
                };
                if found.insert(name, table).is_some() {
                    return Err(unreadable());
                }
            }
            Row::Incoming(key) => referenced_by.push(key),
            part @ (Row::Column { .. } | Row::Constraint { .. } | Row::Index { .. }) => {
                parts.push(part);
            }
        }
    }
    match usable {
        Some(true) => {}
        Some(false) => {
            let message = format!("the login has no USAGE on the schema {schema}");
            return Err(remote(message, "42501"));
        }
        None => {
            let message = format!("no schema {schema}");
            return Err(ToolError::not_found(TOOL, "schema", message));
        }
    }
    if let Some(missing) = tables
        .unwrap_or_default()
        .iter()
        .find(|t| !found.contains_key(*t))
    {
        return Err(ToolError::not_found(
            TOOL,
            "table",
            format!("no table {missing} in {schema}"),
        ));
    }
    // The rows of a `UNION ALL` have no order of their own.
    parts.sort_by_key(|p| match p {
        Row::Column { n, .. } => *n,
        _ => 0,
    });
    for part in parts {
        let (Row::Column { table, .. } | Row::Constraint { table, .. } | Row::Index { table, .. }) =
            &part
        else {
            continue;
        };
        let of = found.get_mut(table).ok_or_else(unreadable)?;
        match part {
            Row::Column { column, .. } => of.columns.push(column),
            Row::Constraint { constraint, .. } => of.constraints.push(constraint),
            Row::Index { index, .. } => of.indexes.push(index),
            Row::Schema { .. } | Row::Table { .. } | Row::Incoming(_) => {}
        }
    }
    let mut tables: Vec<DbTableModel> = found.into_values().collect();
    for t in &mut tables {
        t.constraints.sort_by(|a, b| a.name.cmp(&b.name));
        t.indexes.sort_by(|a, b| a.name.cmp(&b.name));
    }
    referenced_by.sort();
    Ok(DbRelations {
        schema: schema.to_owned(),
        tables,
        referenced_by,
    })
}

/// The model of a whole schema.
pub async fn model(c: &DbConnection, schema: &str) -> Result<DbSchemaModel, ToolError> {
    let r = relations(c, schema, None).await?;
    Ok(DbSchemaModel {
        schema: r.schema,
        tables: r.tables,
    })
}

// ---- PostGIS ----

/// `db.map.*`.
pub struct DbMapApi(pub Arc<Hub>);

#[rpc::router(namespace = "db.map")]
impl DbMapApi {
    /// Whether the database has PostGIS, and the geometry and geography columns the login may
    /// SELECT, read from the database at each call.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn detect(&self, ctx: Ctx, input: DbMapDetectInput) -> ToolResult<DbMapDetectOutput> {
        let c = self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?
            .value;
        Ok(detect(&c, input.schema.as_deref()).await?)
    }

    /// The MBTiles files an operator placed in the data directory's `basemaps` folder.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn basemaps(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbBasemapList> {
        self.0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        Ok(basemaps::list(&self.0).await?)
    }

    /// What one of those files holds: its kind of tile, zooms, bounds and layers.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn basemap(&self, ctx: Ctx, input: DbBasemapInput) -> ToolResult<DbBasemap> {
        self.0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        Ok(basemaps::basemap(&self.0, input.name).await?)
    }

    /// One tile of such a file, as the file has it (a vector tile is usually gzip), at most 4 MiB.
    #[rpc::stream(name = "basemapTile", perm = "db.read", risk = Risk::Read)]
    async fn basemap_tile(
        &self,
        ctx: Ctx,
        input: DbBasemapTileInput,
        sink: ambidex::BinarySink,
    ) -> ToolResult<DbBasemapTileSummary> {
        self.0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let data = basemaps::tile(&self.0, input).await?.unwrap_or_default();
        for chunk in data.chunks(sink.max_chunk_bytes().clamp(1, 256 * 1024)) {
            sink.send(chunk.to_vec()).await?;
        }
        Ok(DbBasemapTileSummary {
            bytes: data.len() as u32,
        })
    }

    /// Opens a map source, an internal tile server: what it holds and what of it is left out.
    #[rpc::mutation(name = "openSource", perm = "db.read", risk = Risk::Read, audit = "always")]
    async fn open_source(&self, ctx: Ctx, input: DbMapOpenSourceInput) -> ToolResult<DbMapSource> {
        let id = input.profile_id;
        let before = self.0.profile_stamp(&ctx, TOOL, id.clone()).await?;
        let (profile, target, via) = self.0.connect_profile_via(&ctx, TOOL, id.clone()).await?;
        let (source, info) = mapsource::open(profile, via).await?;
        let source = Arc::new(source);
        mapsource::await_reading(&ctx.principal().id, &source);
        let session = &ctx.session().id;
        let handle = self.0.insert_for(session, TOOL, source, target);
        // A change made before now shows in the stamp; one made after finds the handle and ends it.
        let after = self.0.profile_stamp(&ctx, TOOL, id).await;
        if after.as_ref() != Ok(&before) {
            self.0.remove(session, TOOL, &handle.conn_id);
            return Err(after
                .err()
                .unwrap_or_else(mapsource::changed_meanwhile)
                .into());
        }
        Ok(DbMapSource {
            conn_id: handle.conn_id,
            ..info
        })
    }

    /// The style, a tile, glyphs or a sprite of an open map source, unpacked, at most 4 MiB.
    #[rpc::stream(name = "sourceFile", perm = "db.read", risk = Risk::Read)]
    async fn source_file(
        &self,
        ctx: Ctx,
        input: DbMapSourceFileInput,
        sink: ambidex::BinarySink,
    ) -> ToolResult<DbBasemapTileSummary> {
        let source = self
            .0
            .get::<MapSource>(&ctx.session().id, TOOL, &input.conn_id)?
            .value;
        let data = source.file(input.file).await?;
        for chunk in data.chunks(sink.max_chunk_bytes().clamp(1, 256 * 1024)) {
            sink.send(chunk.to_vec()).await?;
        }
        Ok(DbBasemapTileSummary {
            bytes: data.len() as u32,
        })
    }

    /// Opens a table's geometry column as a map: what it is, about where its shapes are, or why it
    /// cannot be drawn. The map has database sessions of its own, which are read only.
    #[rpc::mutation(name = "openTable", perm = "db.read", risk = Risk::Read, audit = "always")]
    async fn open_table(&self, ctx: Ctx, input: DbMapOpenTableInput) -> ToolResult<DbMapTable> {
        let c = self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?
            .value;
        let place = c.maps.place()?;
        let (profile, target, via) = self
            .0
            .connect_profile_via::<ConnectDbProfile>(&ctx, TOOL, c.profile_id.clone())
            .await?;
        self.0.audit_notes().add(
            &ctx,
            vec![
                ("access", "read_only".to_owned()),
                ("schema", input.schema.clone()),
                ("table", input.table.clone()),
            ],
        );
        // The planner takes PostGIS's functions for so dear that it would compile each tile's
        // statement, for longer than the tile then takes.
        let only = AccessMode::ReadOnly;
        let ((a, _), (b, _)) = tokio::try_join!(
            super::open_with_broker(profile.clone(), &target, via.clone(), only, false),
            super::open_with_broker(profile, &target, via, only, false),
        )?;
        let sessions = [a, b].map(|s| Arc::new(tokio::sync::Mutex::new(s)));
        let (mut out, map) = maptable::open(sessions, &input).await?;
        out.map_id = map.map(|m| c.maps.keep(m, place));
        Ok(out)
    }

    /// One vector tile of an open table map, its layer `shapes`; no bytes where there is none.
    #[rpc::stream(perm = "db.read", risk = Risk::Read)]
    async fn tile(
        &self,
        ctx: Ctx,
        input: DbMapTileInput,
        sink: ambidex::BinarySink,
    ) -> ToolResult<DbMapTileSummary> {
        let (h, _busy) = self
            .0
            .busy::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let map = h.value.maps.get(&input.map_id)?;
        let tile = tokio::select! {
            biased;
            () = h.token.cancelled() => return Err(ToolError::connection_gone(TOOL).into()),
            () = map.closed.cancelled() => return Err(maptable::closed().into()),
            // Dropping the read cancels its statement.
            () = ctx.cancelled() => return Err(db_error(DbError::Cancelled).into()),
            tile = map.tile(input.z, input.x, input.y) => tile?,
        };
        for chunk in tile
            .data
            .chunks(sink.max_chunk_bytes().clamp(1, 256 * 1024))
        {
            sink.send(chunk.to_vec()).await?;
        }
        Ok(DbMapTileSummary {
            bytes: tile.data.len() as u32,
            shapes: tile.shapes,
            full: tile.full,
        })
    }

    /// The other columns of one shape's row, by its primary key.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn row(&self, ctx: Ctx, input: DbMapRowInput) -> ToolResult<DbMapRow> {
        let h = self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let map = h.value.maps.get(&input.map_id)?;
        tokio::select! {
            biased;
            () = h.token.cancelled() => Err(ToolError::connection_gone(TOOL).into()),
            () = map.closed.cancelled() => Err(maptable::closed().into()),
            () = ctx.cancelled() => Err(db_error(DbError::Cancelled).into()),
            row = map.row(&input.key) => Ok(row?),
        }
    }

    /// Closes a table map and its sessions; idempotent.
    #[rpc::mutation(name = "closeTable", perm = "db.read", risk = Risk::Read)]
    async fn close_table(&self, ctx: Ctx, input: DbMapCloseTableInput) -> ToolResult<Empty> {
        if let Ok(h) = self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)
        {
            h.value.maps.close(&input.map_id);
        }
        Ok(Empty {})
    }
}

async fn detect(c: &DbConnection, schema: Option<&str>) -> Result<DbMapDetectOutput, ToolError> {
    #[derive(Deserialize)]
    struct Extension {
        version: String,
        schema: String,
    }
    const NARROW: &str = "choose a schema";
    // The extension's name is unique in a database, and only a trusted role can install it: a type
    // or a view somebody named `geometry` is not PostGIS.
    let sql = "SELECT pg_catalog.json_build_object('version', e.extversion, 'schema', n.nspname)::text \
               FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid = e.extnamespace \
               WHERE e.extname = 'postgis'";
    let Some(postgis) = rows::<Extension>(c, sql.into(), NARROW).await?.pop() else {
        return Ok(DbMapDetectOutput {
            postgis: None,
            columns: Vec::new(),
        });
    };
    let only = match schema {
        Some(schema) => format!("AND n.nspname::text = {}", literal("schema", schema)?),
        None => String::new(),
    };
    let installed = identifier(&postgis.schema);
    // Its views print check constraints, so they wait for a locked table with a PostGIS column: the
    // setting is a condition on no row, which PostgreSQL evaluates before it reads one.
    let lock_wait = set_local("lock_timeout", &LOCK_WAIT_MS.to_string());
    // PostGIS's views take any type of that name, so the column's own type is checked too.
    let select = |kind: &str| -> Result<String, ToolError> {
        let ty = literal("schema", &format!("{installed}.{kind}"))?;
        Ok(format!(
            "SELECT pg_catalog.json_build_object('schema', n.nspname, 'table', c.relname, \
               'column', a.attname, 'kind', '{kind}', 'type', v.type, 'srid', v.srid)::text \
             FROM {installed}.{kind}_columns v \
             JOIN pg_catalog.pg_namespace n ON n.nspname::text = v.f_table_schema::text \
             JOIN pg_catalog.pg_class c ON c.relnamespace = n.oid \
               AND c.relname::text = v.f_table_name::text \
             JOIN pg_catalog.pg_attribute a ON a.attrelid = c.oid \
               AND a.attname::text = v.f_{kind}_column::text \
             WHERE (SELECT {lock_wait}) IS NOT NULL AND a.atttypid = {ty}::pg_catalog.regtype {only}"
        ))
    };
    let sql = format!("{} UNION ALL {}", select("geometry")?, select("geography")?);
    let mut columns = rows::<DbMapColumn>(c, sql, NARROW).await?;
    columns.sort_by(|a, b| (&a.schema, &a.table, &a.column).cmp(&(&b.schema, &b.table, &b.column)));
    Ok(DbMapDetectOutput {
        postgis: Some(postgis.version),
        columns,
    })
}

// ---- The types of a result's columns ----

/// Field metadata the grid's header reads: the type's name, with its modifier.
const TYPE_NAME_METADATA: &str = "pg.type_name";
/// Field metadata of a column of a PostGIS type: `geometry` or `geography`.
const POSTGIS_METADATA: &str = "pg.postgis";
/// The first OID PostgreSQL gives to an object that is not its own.
const FIRST_USER_OID: u32 = 16_384;
/// How long a type's name is kept: a renamed type, or one whose extension was dropped, shows its
/// old name at most this long.
const TYPES_KEPT: Duration = Duration::from_secs(5 * 60);
/// Types kept per connection; past it they are read again.
const MAX_TYPES: usize = 4096;
/// A longer type name is the server's mischief: the header then says what it would without one.
const MAX_TYPE_NAME: usize = 1024;
/// A result waits at most this long for the names of its types,
const TYPES_WAIT_MS: u64 = 2_000;
/// of which this for the browser session, when something else is read on it.
const TYPES_TURN: Duration = Duration::from_millis(100);
/// After a lookup that failed or took too long, no other is made for this long.
const TYPES_PAUSE: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
struct PgType {
    name: String,
    postgis: Option<DbPostgisKind>,
}

/// The user-defined types this live connection's results had, by OID and modifier (the modifier
/// holds a geometry's shape and SRID). It belongs to one live handle, so to one login session and
/// one database, and ends with it. Every 5 minutes it is emptied whole; a type that was not
/// found is not remembered.
#[derive(Default)]
pub struct TypeCache {
    since: Option<Instant>,
    known: HashMap<(u32, i32), PgType>,
    /// No lookup before this.
    paused: Option<Instant>,
}

impl TypeCache {
    /// What is known at `now`.
    fn at(&mut self, now: Instant) -> &mut HashMap<(u32, i32), PgType> {
        let old = self
            .since
            .is_none_or(|t| now.saturating_duration_since(t) >= TYPES_KEPT);
        if old || self.known.len() >= MAX_TYPES {
            self.since = Some(now);
            self.known.clear();
        }
        &mut self.known
    }
}

/// `schema` with the names of its user-defined types in the fields' metadata, from the
/// connection's cache or the catalogue. The header is worth no failed statement and no long wait:
/// a type that is not found in time leaves its field as it was, and a later result asks again.
/// Nothing is lost when the caller stops waiting.
pub async fn headers(c: &DbConnection, schema: &SchemaRef) -> SchemaRef {
    let wanted: BTreeSet<(u32, i32)> = schema.fields().iter().filter_map(|f| type_of(f)).collect();
    if wanted.is_empty() {
        return Arc::clone(schema);
    }
    let types = types(c, wanted).await;
    let fields: Vec<Field> = schema
        .fields()
        .iter()
        .map(|field| {
            let mut metadata = field.metadata().clone();
            if let Some(t) = type_of(field).and_then(|key| types.get(&key)) {
                metadata.insert(TYPE_NAME_METADATA, t.name.as_str());
                if let Some(kind) = t.postgis {
                    let kind = match kind {
                        DbPostgisKind::Geometry => "geometry",
                        DbPostgisKind::Geography => "geography",
                    };
                    metadata.insert(POSTGIS_METADATA, kind);
                }
            }
            field.as_ref().clone().with_metadata(metadata)
        })
        .collect();
    Arc::new(Schema::new_with_metadata(fields, schema.metadata().clone()))
}

/// The OID and modifier of a column of a user-defined type.
fn type_of(field: &Field) -> Option<(u32, i32)> {
    let metadata = field.metadata();
    let oid = metadata.get(TYPE_OID_METADATA)?.parse().ok()?;
    let modifier = metadata
        .get(TYPE_MODIFIER_METADATA)
        .map_or(Some(-1), |m| m.parse().ok())?;
    (oid >= FIRST_USER_OID).then_some((oid, modifier))
}

/// What is known of the types `wanted`, after looking up the others.
async fn types(c: &DbConnection, wanted: BTreeSet<(u32, i32)>) -> HashMap<(u32, i32), PgType> {
    #[derive(Deserialize)]
    struct Found {
        oid: u32,
        modifier: i32,
        #[serde(flatten)]
        ty: PgType,
    }
    let cache = || c.types.lock().unwrap_or_else(|e| e.into_inner());
    let (mut out, paused) = {
        let (mut cache, now) = (cache(), Instant::now());
        let have = cache.at(now);
        let out: HashMap<(u32, i32), PgType> = wanted
            .iter()
            .filter_map(|key| have.get(key).map(|t| (*key, t.clone())))
            .collect();
        (out, cache.paused.is_some_and(|until| now < until))
    };
    let missing: Vec<String> = wanted
        .iter()
        .filter(|key| !out.contains_key(*key))
        .map(|(oid, modifier)| format!("({oid}::int8, {modifier}::int4)"))
        .collect();
    if missing.is_empty() || paused {
        return out;
    }
    let turn = Arc::clone(&c.browser).lock_owned();
    let Ok(session) = tokio::time::timeout(TYPES_TURN, turn).await else {
        return out;
    };
    let name = as_the_login("pg_catalog.format_type(t.oid, w.modifier)");
    let sql = format!(
        "SELECT pg_catalog.json_build_object('oid', w.oid, 'modifier', w.modifier, \
           'name', {name}, \
           'postgis', (SELECT t.typname FROM pg_catalog.pg_depend d \
              JOIN pg_catalog.pg_extension e ON e.oid = d.refobjid \
              WHERE d.classid = 'pg_catalog.pg_type'::pg_catalog.regclass AND d.objid = t.oid \
                AND d.refclassid = 'pg_catalog.pg_extension'::pg_catalog.regclass \
                AND d.deptype = 'e' AND e.extname = 'postgis' \
                AND t.typname IN ('geometry', 'geography')))::text \
         FROM (VALUES {}) w(oid, modifier) JOIN pg_catalog.pg_type t ON t.oid = w.oid::oid",
        missing.join(", ")
    );
    let lookup = rows_on::<Found>(session, sql, "fewer columns", TYPES_WAIT_MS);
    // The statement's own deadline ends it on the server; this one holds whatever that does.
    let wait = Duration::from_millis(TYPES_WAIT_MS);
    let Ok(Ok(rows)) = tokio::time::timeout(wait, lookup).await else {
        cache().paused = Some(Instant::now() + TYPES_PAUSE);
        return out;
    };
    for found in rows {
        let key = (found.oid, found.modifier);
        // Only what was asked for: an answer about another type is not remembered.
        if wanted.contains(&key) && found.ty.name.len() <= MAX_TYPE_NAME {
            cache().at(Instant::now()).insert(key, found.ty.clone());
            out.insert(key, found.ty);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_quoted_so_they_cannot_leave_their_literal() {
        let lit = |s| literal("schema", s).unwrap();
        assert_eq!(lit("shop"), "'shop'");
        assert_eq!(lit("Bán.hàng \"x\""), "'Bán.hàng \"x\"'");
        assert_eq!(lit("o'; DROP SCHEMA x; --"), "'o''; DROP SCHEMA x; --'");
        // A backslash before the quote cannot escape it, with either setting of
        // standard_conforming_strings.
        assert_eq!(lit(r"a\'b"), r"E'a\\''b'");
        let e = literal("schema", "a\0b").unwrap_err();
        assert_eq!(e.kind, ToolErrorKind::Invalid);
        assert_eq!(identifier("Geo x.é"), "\"Geo x.é\"");
        assert_eq!(identifier("a\" b"), "\"a\"\" b\"");
        assert!(
            model_sql("a\0", None).is_err() && model_sql("a", Some(&["b\0".to_owned()])).is_err()
        );
        assert!(model_sql("it's", Some(&["it's".to_owned()])).is_ok());
    }

    #[test]
    fn known_types_go_when_they_are_old_or_too_many() {
        let ty = PgType {
            name: "mood".into(),
            postgis: None,
        };
        let start = Instant::now();
        let mut cache = TypeCache::default();
        cache.at(start).insert((16_400, -1), ty.clone());
        let later = start + TYPES_KEPT - Duration::from_secs(1);
        assert_eq!(cache.at(later).get(&(16_400, -1)), Some(&ty));
        // Reading does not keep them longer.
        assert!(cache.at(start + TYPES_KEPT).is_empty());

        for oid in 0..MAX_TYPES as u32 {
            cache.at(start + TYPES_KEPT).insert((oid, -1), ty.clone());
        }
        assert!(cache.at(start + TYPES_KEPT).is_empty());
    }

    #[test]
    fn only_a_user_defined_type_is_looked_up() {
        let field = |oid: &str, modifier: Option<&str>| {
            let mut m = HashMap::from([(TYPE_OID_METADATA.to_owned(), oid.to_owned())]);
            if let Some(modifier) = modifier {
                m.insert(TYPE_MODIFIER_METADATA.to_owned(), modifier.to_owned());
            }
            Field::new("c", arrow_schema::DataType::Utf8, true).with_metadata(m)
        };
        assert_eq!(type_of(&field("16384", None)), Some((16_384, -1)));
        assert_eq!(
            type_of(&field("20000", Some("1107460"))),
            Some((20_000, 1_107_460))
        );
        assert_eq!(type_of(&field("1700", Some("655366"))), None);
        assert_eq!(type_of(&field("x", None)), None);
        assert_eq!(type_of(&field("20000", Some("x"))), None);
    }
}
