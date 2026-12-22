//! Fail-closed SQL classifier (DOC-33; moved from DBee's `classify.rs`, Ambidex spec §8, the rules
//! of DOC-33 Open question 29).
//!
//! The classifier reads PostgreSQL's lexical structure only (strings, `E''` strings, dollar
//! quotes, quoted identifiers, `--` and nested `/* */` comments, numbers, parentheses, `;`), with
//! `standard_conforming_strings = on` (the server refuses to run statements otherwise), and with
//! PostgreSQL's own character classes (`scan.l`): only `[ \t\n\r\f\v]` is space, every
//! non-ASCII character is an identifier character (in a dollar-quote tag too), and a line comment
//! ends at `\n` or `\r`. It does
//! not parse statements; within that, when it cannot tell, it goes up a level: unparseable or not
//! provably read-only is `Write`, and unsure between `Write` and `Destructive` is `Destructive`.
//!
//! - **Destructive:** `DROP`, `TRUNCATE`, `ALTER … DROP`; `DELETE` and `UPDATE` without a
//!   top-level `WHERE` (a `WHERE` inside a subquery does not count); a `MERGE` that deletes or
//!   updates; `EXPLAIN ANALYZE` of a destructive statement; a `WITH` whose CTE list does not read
//!   as one; any text naming a function that signals other sessions ([`SIGNAL_FUNCTIONS`]); a call
//!   through a quoted name in a read; a `U&"…"` name or a `UESCAPE` anywhere (they could spell
//!   one).
//! - **WITH:** the statement after the CTE list is judged as itself (`WITH … DELETE` is a
//!   `DELETE`), and so is every statement in parentheses (a CTE's `DELETE … RETURNING`).
//! - **Read:** a statement whose first keyword is `SELECT`, `VALUES`, `TABLE`, `SHOW` or
//!   `EXPLAIN` and that contains no word that can modify data or state ([`WRITE_WORDS`]), no row
//!   lock (`FOR UPDATE`…) and no function call except the known-pure ones ([`PURE_FUNCTIONS`],
//!   unqualified): `SELECT purge_orders()` is `Write`. A `(` that follows anything but a known
//!   word, another `(`, a comma or an operator (a literal, `)`) counts as a call.
//! - The `kind` comes from fixed keyword lists only, never a name the person typed: an unknown
//!   first word is `OTHER`, `TRUNCATE payroll` is `TRUNCATE`.
//! - Everything else is `Write`.
//!
//! The UI classifies to shape the screen; the server classifies again before running (the dialog
//! is UX, this is the policy input). The database's own grants stay the last word: a function the
//! classifier cannot see into (a user function, dynamic SQL) runs with the login's rights, and a
//! reader's session is READ ONLY.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// How risky a statement is, as the procedure that may run it needs.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, JsonSchema,
)]
pub enum SqlRisk {
    Read,
    Write,
    Destructive,
}

impl From<SqlRisk> for security_types::Risk {
    fn from(risk: SqlRisk) -> Self {
        match risk {
            SqlRisk::Read => security_types::Risk::Read,
            SqlRisk::Write => security_types::Risk::Write,
            SqlRisk::Destructive => security_types::Risk::Destructive,
        }
    }
}

/// What [`classify`] says of a text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Classification {
    pub risk: SqlRisk,
    /// Statements in the text; the server runs one per call.
    pub statements: u32,
    /// The leading keyword(s) of the first statement, e.g. `SELECT`, `DROP TABLE`, or
    /// `unparseable`.
    pub kind: String,
}

/// Words that begin a read-only statement.
const READ_STARTS: &[&str] = &["SELECT", "VALUES", "TABLE", "SHOW", "EXPLAIN"];

/// Words that modify data, schema, session or transaction state. Any of them anywhere in a
/// statement that starts read-only makes it `Write`.
pub const WRITE_WORDS: &[&str] = &[
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "CREATE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "GRANT",
    "REVOKE",
    "CALL",
    "DO",
    "COPY",
    "SET",
    "RESET",
    "LOCK",
    "VACUUM",
    "ANALYZE",
    "ANALYSE",
    "REINDEX",
    "CLUSTER",
    "REFRESH",
    "DISCARD",
    "LISTEN",
    "NOTIFY",
    "UNLISTEN",
    "LOAD",
    "SECURITY",
    "COMMENT",
    "IMPORT",
    "PREPARE",
    "EXECUTE",
    "DEALLOCATE",
    "DECLARE",
    "FETCH",
    "MOVE",
    "CLOSE",
    "BEGIN",
    "START",
    "COMMIT",
    "END",
    "ROLLBACK",
    "ABORT",
    "SAVEPOINT",
    "RELEASE",
    "INTO",
    "NEXTVAL",
    "SETVAL",
];

/// Words that begin a statement: a parenthesised group that starts with one is judged as a
/// statement of its own.
const STATEMENT_STARTS: &[&str] = &[
    "SELECT", "VALUES", "TABLE", "WITH", "INSERT", "UPDATE", "DELETE", "MERGE",
];

/// Functions that signal other sessions (DOC-33 §5.4): their name anywhere in the text, in any
/// case, makes it `Destructive`.
pub const SIGNAL_FUNCTIONS: &[&str] = &["pg_terminate_backend", "pg_cancel_backend"];

/// Known-pure functions: called by their bare name, they keep a read a read. Any other call in a
/// read (`SELECT purge_orders()`, `lo_unlink(1)`, a schema-qualified name) makes it `Write`.
///
/// Built from PostgreSQL 17.12's catalogue (DOC-33 OQ 36, TSK-323) with this query, which keeps a
/// `pg_catalog` name only if none of its overloads is volatile and one of them is an ordinary
/// function a person calls (not an operator's, an aggregate's or an index's support function, and
/// not taking or returning `internal`, `cstring`, `trigger` or a handler type):
///
/// ```sql
/// with f as (
///   select p.oid, p.proname, p.provolatile,
///          (select bool_or(t.typname in ('internal','cstring','trigger','event_trigger',
///                  'fdw_handler','index_am_handler','table_am_handler','language_handler',
///                  'tsm_handler'))
///             from unnest(p.proargtypes::oid[] || p.prorettype) a join pg_type t on t.oid = a)
///            as plumbing,
///          exists (select 1 from pg_operator o where o.oprcode = p.oid) as op,
///          exists (select 1 from pg_aggregate g where p.oid in (g.aggtransfn, g.aggfinalfn,
///                  g.aggcombinefn, g.aggserialfn, g.aggdeserialfn, g.aggmtransfn,
///                  g.aggminvtransfn, g.aggmfinalfn)) as aggsupport,
///          exists (select 1 from pg_amproc ap where ap.amproc = p.oid) as amproc
///   from pg_proc p where p.pronamespace = 'pg_catalog'::regnamespace)
/// select proname from f group by proname
/// having bool_and(provolatile <> 'v')
///    and bool_or(not coalesce(plumbing, false) and not op and not aggsupport and not amproc);
/// ```
///
/// Then removed by hand (`grep -vE`): type send and typmod functions (`send$`, `typmodin$`),
/// range support (`_canonical$`, `_subdiff$`); `txid_*` and `pg_current_*` (stable, but they
/// assign a transaction id); `database_`, `schema_` and `table_to_xml*` (they run SQL over whole
/// tables); `pg_available_extension*`, `pg_extension_update_paths`, `pg_tablespace_databases`,
/// `pg_tablespace_location` (they read the server's files or directories); `*validator`,
/// `pg_event_trigger_*` (only meaningful inside DDL); `like` and `text` (words this classifier
/// already reads as syntax or an object kind). Added by hand: the grammar forms that look like
/// calls but are not in `pg_proc` (COALESCE, NULLIF, GREATEST, LEAST, TRIM, GROUPING,
/// CURRENT_TIME(STAMP), LOCALTIME(STAMP), the SQL/JSON and XML constructors), and five volatile
/// functions whose result changes but which change nothing (`random`, `random_normal`,
/// `gen_random_uuid`, `clock_timestamp`, `timeofday`; DOC-33 OQ 56). Other volatile functions stay
/// out even when they only read (`pg_relation_size` reads file metadata; `setseed` changes state).
///
/// Sorted (byte order) for `binary_search`; a test keeps it so.
pub const PURE_FUNCTIONS: &[&str] = &[
    "ABBREV",
    "ABS",
    "ACLDEFAULT",
    "ACLEXPLODE",
    "ACOS",
    "ACOSD",
    "ACOSH",
    "AGE",
    "ANY_VALUE",
    "AREA",
    "ARRAY_AGG",
    "ARRAY_DIMS",
    "ARRAY_FILL",
    "ARRAY_LENGTH",
    "ARRAY_LOWER",
    "ARRAY_NDIMS",
    "ARRAY_POSITION",
    "ARRAY_POSITIONS",
    "ARRAY_REMOVE",
    "ARRAY_REPLACE",
    "ARRAY_TO_JSON",
    "ARRAY_TO_STRING",
    "ARRAY_TO_TSVECTOR",
    "ARRAY_UPPER",
    "ASCII",
    "ASIN",
    "ASIND",
    "ASINH",
    "ATAN",
    "ATAN2",
    "ATAN2D",
    "ATAND",
    "ATANH",
    "AVG",
    "BIT",
    "BIT_AND",
    "BIT_COUNT",
    "BIT_LENGTH",
    "BIT_OR",
    "BIT_XOR",
    "BOOL",
    "BOOL_AND",
    "BOOL_OR",
    "BOX",
    "BPCHAR",
    "BROADCAST",
    "BTRIM",
    "CARDINALITY",
    "CASH_WORDS",
    "CBRT",
    "CEIL",
    "CEILING",
    "CENTER",
    "CHAR",
    "CHARACTER_LENGTH",
    "CHAR_LENGTH",
    "CHR",
    "CIDR",
    "CIRCLE",
    "CLOCK_TIMESTAMP",
    "COALESCE",
    "COL_DESCRIPTION",
    "CONCAT",
    "CONCAT_WS",
    "CONVERT",
    "CONVERT_FROM",
    "CONVERT_TO",
    "CORR",
    "COS",
    "COSD",
    "COSH",
    "COT",
    "COTD",
    "COUNT",
    "COVAR_POP",
    "COVAR_SAMP",
    "CUME_DIST",
    "CURRENT_DATABASE",
    "CURRENT_SCHEMA",
    "CURRENT_SCHEMAS",
    "CURRENT_SETTING",
    "CURRENT_TIME",
    "CURRENT_TIMESTAMP",
    "CURRENT_USER",
    "DATE",
    "DATEMULTIRANGE",
    "DATERANGE",
    "DATE_ADD",
    "DATE_BIN",
    "DATE_PART",
    "DATE_SUBTRACT",
    "DATE_TRUNC",
    "DECODE",
    "DEGREES",
    "DENSE_RANK",
    "DEXP",
    "DIAGONAL",
    "DIAMETER",
    "DIV",
    "DLOG1",
    "DLOG10",
    "DROUND",
    "DTRUNC",
    "ENCODE",
    "ENUM_FIRST",
    "ENUM_LAST",
    "ENUM_RANGE",
    "ERF",
    "ERFC",
    "EVERY",
    "EXP",
    "EXTRACT",
    "FACTORIAL",
    "FAMILY",
    "FIRST_VALUE",
    "FLOAT4",
    "FLOAT8",
    "FLOOR",
    "FORMAT",
    "FORMAT_TYPE",
    "GCD",
    "GENERATE_SERIES",
    "GENERATE_SUBSCRIPTS",
    "GEN_RANDOM_UUID",
    "GETDATABASEENCODING",
    "GETPGUSERNAME",
    "GET_BIT",
    "GET_BYTE",
    "GET_CURRENT_TS_CONFIG",
    "GREATEST",
    "GROUPING",
    "HAS_ANY_COLUMN_PRIVILEGE",
    "HAS_COLUMN_PRIVILEGE",
    "HAS_DATABASE_PRIVILEGE",
    "HAS_FOREIGN_DATA_WRAPPER_PRIVILEGE",
    "HAS_FUNCTION_PRIVILEGE",
    "HAS_LANGUAGE_PRIVILEGE",
    "HAS_PARAMETER_PRIVILEGE",
    "HAS_SCHEMA_PRIVILEGE",
    "HAS_SEQUENCE_PRIVILEGE",
    "HAS_SERVER_PRIVILEGE",
    "HAS_TABLESPACE_PRIVILEGE",
    "HAS_TABLE_PRIVILEGE",
    "HAS_TYPE_PRIVILEGE",
    "HEIGHT",
    "HOST",
    "HOSTMASK",
    "ICU_UNICODE_VERSION",
    "INET_CLIENT_ADDR",
    "INET_CLIENT_PORT",
    "INET_SERVER_ADDR",
    "INET_SERVER_PORT",
    "INITCAP",
    "INT2",
    "INT4",
    "INT4INC",
    "INT4MULTIRANGE",
    "INT4RANGE",
    "INT8",
    "INT8MULTIRANGE",
    "INT8RANGE",
    "INT8_SUM",
    "INTERVAL",
    "ISCLOSED",
    "ISEMPTY",
    "ISFINITE",
    "ISHORIZONTAL",
    "ISOPEN",
    "ISPARALLEL",
    "ISPERP",
    "ISVERTICAL",
    "IS_NORMALIZED",
    "JSON",
    "JSONB_AGG",
    "JSONB_AGG_STRICT",
    "JSONB_ARRAY_ELEMENTS",
    "JSONB_ARRAY_ELEMENTS_TEXT",
    "JSONB_ARRAY_LENGTH",
    "JSONB_BUILD_ARRAY",
    "JSONB_BUILD_OBJECT",
    "JSONB_EACH",
    "JSONB_EACH_TEXT",
    "JSONB_INSERT",
    "JSONB_OBJECT",
    "JSONB_OBJECT_AGG",
    "JSONB_OBJECT_AGG_STRICT",
    "JSONB_OBJECT_AGG_UNIQUE",
    "JSONB_OBJECT_AGG_UNIQUE_STRICT",
    "JSONB_OBJECT_KEYS",
    "JSONB_PATH_EXISTS",
    "JSONB_PATH_EXISTS_TZ",
    "JSONB_PATH_MATCH",
    "JSONB_PATH_MATCH_TZ",
    "JSONB_PATH_QUERY",
    "JSONB_PATH_QUERY_ARRAY",
    "JSONB_PATH_QUERY_ARRAY_TZ",
    "JSONB_PATH_QUERY_FIRST",
    "JSONB_PATH_QUERY_FIRST_TZ",
    "JSONB_PATH_QUERY_TZ",
    "JSONB_POPULATE_RECORD",
    "JSONB_POPULATE_RECORDSET",
    "JSONB_POPULATE_RECORD_VALID",
    "JSONB_PRETTY",
    "JSONB_SET",
    "JSONB_SET_LAX",
    "JSONB_STRIP_NULLS",
    "JSONB_TO_RECORD",
    "JSONB_TO_RECORDSET",
    "JSONB_TO_TSVECTOR",
    "JSONB_TYPEOF",
    "JSON_AGG",
    "JSON_AGG_STRICT",
    "JSON_ARRAY",
    "JSON_ARRAYAGG",
    "JSON_ARRAY_ELEMENTS",
    "JSON_ARRAY_ELEMENTS_TEXT",
    "JSON_ARRAY_LENGTH",
    "JSON_BUILD_ARRAY",
    "JSON_BUILD_OBJECT",
    "JSON_EACH",
    "JSON_EACH_TEXT",
    "JSON_EXISTS",
    "JSON_OBJECT",
    "JSON_OBJECTAGG",
    "JSON_OBJECT_AGG",
    "JSON_OBJECT_AGG_STRICT",
    "JSON_OBJECT_AGG_UNIQUE",
    "JSON_OBJECT_AGG_UNIQUE_STRICT",
    "JSON_OBJECT_KEYS",
    "JSON_POPULATE_RECORD",
    "JSON_POPULATE_RECORDSET",
    "JSON_QUERY",
    "JSON_SCALAR",
    "JSON_SERIALIZE",
    "JSON_STRIP_NULLS",
    "JSON_TABLE",
    "JSON_TO_RECORD",
    "JSON_TO_RECORDSET",
    "JSON_TO_TSVECTOR",
    "JSON_TYPEOF",
    "JSON_VALUE",
    "JUSTIFY_DAYS",
    "JUSTIFY_HOURS",
    "JUSTIFY_INTERVAL",
    "LAG",
    "LAST_VALUE",
    "LCM",
    "LEAD",
    "LEAST",
    "LEFT",
    "LENGTH",
    "LIKE_ESCAPE",
    "LINE",
    "LN",
    "LOCALTIME",
    "LOCALTIMESTAMP",
    "LOG",
    "LOG10",
    "LOWER",
    "LOWER_INC",
    "LOWER_INF",
    "LPAD",
    "LSEG",
    "LTRIM",
    "MACADDR",
    "MACADDR8",
    "MACADDR8_SET7BIT",
    "MAKEACLITEM",
    "MAKE_DATE",
    "MAKE_INTERVAL",
    "MAKE_TIME",
    "MAKE_TIMESTAMP",
    "MAKE_TIMESTAMPTZ",
    "MASKLEN",
    "MAX",
    "MD5",
    "MIN",
    "MIN_SCALE",
    "MOD",
    "MODE",
    "MONEY",
    "MULTIRANGE",
    "MXID_AGE",
    "NAME",
    "NAMECONCATOID",
    "NETMASK",
    "NETWORK",
    "NORMALIZE",
    "NOTLIKE",
    "NOW",
    "NPOINTS",
    "NTH_VALUE",
    "NTILE",
    "NULLIF",
    "NUMERIC",
    "NUMERIC_DIV_TRUNC",
    "NUMERIC_EXP",
    "NUMERIC_INC",
    "NUMERIC_LN",
    "NUMERIC_LOG",
    "NUMERIC_SQRT",
    "NUMMULTIRANGE",
    "NUMNODE",
    "NUMRANGE",
    "NUM_NONNULLS",
    "NUM_NULLS",
    "OBJ_DESCRIPTION",
    "OCTET_LENGTH",
    "OID",
    "OIDVECTORTYPES",
    "OVERLAPS",
    "OVERLAY",
    "PARSE_IDENT",
    "PATH",
    "PCLOSE",
    "PERCENTILE_CONT",
    "PERCENTILE_DISC",
    "PERCENT_RANK",
    "PG_BACKEND_PID",
    "PG_BASETYPE",
    "PG_CHAR_TO_ENCODING",
    "PG_CLIENT_ENCODING",
    "PG_COLLATION_FOR",
    "PG_COLLATION_IS_VISIBLE",
    "PG_COLUMN_COMPRESSION",
    "PG_COLUMN_IS_UPDATABLE",
    "PG_COLUMN_SIZE",
    "PG_COLUMN_TOAST_CHUNK_ID",
    "PG_CONFIG",
    "PG_CONF_LOAD_TIME",
    "PG_CONVERSION_IS_VISIBLE",
    "PG_CURSOR",
    "PG_DESCRIBE_OBJECT",
    "PG_ENCODING_MAX_LENGTH",
    "PG_ENCODING_TO_CHAR",
    "PG_FILENODE_RELATION",
    "PG_FUNCTION_IS_VISIBLE",
    "PG_GET_CATALOG_FOREIGN_KEYS",
    "PG_GET_CONSTRAINTDEF",
    "PG_GET_EXPR",
    "PG_GET_FUNCTIONDEF",
    "PG_GET_FUNCTION_ARGUMENTS",
    "PG_GET_FUNCTION_ARG_DEFAULT",
    "PG_GET_FUNCTION_IDENTITY_ARGUMENTS",
    "PG_GET_FUNCTION_RESULT",
    "PG_GET_FUNCTION_SQLBODY",
    "PG_GET_INDEXDEF",
    "PG_GET_KEYWORDS",
    "PG_GET_OBJECT_ADDRESS",
    "PG_GET_PARTITION_CONSTRAINTDEF",
    "PG_GET_PARTKEYDEF",
    "PG_GET_PUBLICATION_TABLES",
    "PG_GET_REPLICATION_SLOTS",
    "PG_GET_REPLICA_IDENTITY_INDEX",
    "PG_GET_RULEDEF",
    "PG_GET_SERIAL_SEQUENCE",
    "PG_GET_STATISTICSOBJDEF",
    "PG_GET_STATISTICSOBJDEF_COLUMNS",
    "PG_GET_STATISTICSOBJDEF_EXPRESSIONS",
    "PG_GET_TRIGGERDEF",
    "PG_GET_USERBYID",
    "PG_GET_VIEWDEF",
    "PG_HAS_ROLE",
    "PG_IDENTIFY_OBJECT",
    "PG_IDENTIFY_OBJECT_AS_ADDRESS",
    "PG_INDEXAM_HAS_PROPERTY",
    "PG_INDEXAM_PROGRESS_PHASENAME",
    "PG_INDEX_COLUMN_HAS_PROPERTY",
    "PG_INDEX_HAS_PROPERTY",
    "PG_INPUT_ERROR_INFO",
    "PG_INPUT_IS_VALID",
    "PG_IS_OTHER_TEMP_SCHEMA",
    "PG_LISTENING_CHANNELS",
    "PG_LSN",
    "PG_MCV_LIST_ITEMS",
    "PG_MY_TEMP_SCHEMA",
    "PG_OPCLASS_IS_VISIBLE",
    "PG_OPERATOR_IS_VISIBLE",
    "PG_OPFAMILY_IS_VISIBLE",
    "PG_OPTIONS_TO_TABLE",
    "PG_PARTITION_ROOT",
    "PG_POSTMASTER_START_TIME",
    "PG_PREPARED_STATEMENT",
    "PG_RELATION_FILENODE",
    "PG_RELATION_FILEPATH",
    "PG_RELATION_IS_PUBLISHABLE",
    "PG_RELATION_IS_UPDATABLE",
    "PG_REPLICATION_ORIGIN_OID",
    "PG_SEQUENCE_PARAMETERS",
    "PG_SETTINGS_GET_FLAGS",
    "PG_SHOW_ALL_SETTINGS",
    "PG_SIZE_BYTES",
    "PG_SIZE_PRETTY",
    "PG_SNAPSHOT_XIP",
    "PG_SNAPSHOT_XMAX",
    "PG_SNAPSHOT_XMIN",
    "PG_SPLIT_WALFILE_NAME",
    "PG_STATISTICS_OBJ_IS_VISIBLE",
    "PG_STAT_GET_ACTIVITY",
    "PG_STAT_GET_ANALYZE_COUNT",
    "PG_STAT_GET_ARCHIVER",
    "PG_STAT_GET_AUTOANALYZE_COUNT",
    "PG_STAT_GET_AUTOVACUUM_COUNT",
    "PG_STAT_GET_BACKEND_ACTIVITY",
    "PG_STAT_GET_BACKEND_ACTIVITY_START",
    "PG_STAT_GET_BACKEND_CLIENT_ADDR",
    "PG_STAT_GET_BACKEND_CLIENT_PORT",
    "PG_STAT_GET_BACKEND_DBID",
    "PG_STAT_GET_BACKEND_IDSET",
    "PG_STAT_GET_BACKEND_PID",
    "PG_STAT_GET_BACKEND_START",
    "PG_STAT_GET_BACKEND_SUBXACT",
    "PG_STAT_GET_BACKEND_USERID",
    "PG_STAT_GET_BACKEND_WAIT_EVENT",
    "PG_STAT_GET_BACKEND_WAIT_EVENT_TYPE",
    "PG_STAT_GET_BACKEND_XACT_START",
    "PG_STAT_GET_BGWRITER_BUF_WRITTEN_CLEAN",
    "PG_STAT_GET_BGWRITER_MAXWRITTEN_CLEAN",
    "PG_STAT_GET_BGWRITER_STAT_RESET_TIME",
    "PG_STAT_GET_BLOCKS_FETCHED",
    "PG_STAT_GET_BLOCKS_HIT",
    "PG_STAT_GET_BUF_ALLOC",
    "PG_STAT_GET_CHECKPOINTER_BUFFERS_WRITTEN",
    "PG_STAT_GET_CHECKPOINTER_NUM_REQUESTED",
    "PG_STAT_GET_CHECKPOINTER_NUM_TIMED",
    "PG_STAT_GET_CHECKPOINTER_RESTARTPOINTS_PERFORMED",
    "PG_STAT_GET_CHECKPOINTER_RESTARTPOINTS_REQUESTED",
    "PG_STAT_GET_CHECKPOINTER_RESTARTPOINTS_TIMED",
    "PG_STAT_GET_CHECKPOINTER_STAT_RESET_TIME",
    "PG_STAT_GET_CHECKPOINTER_SYNC_TIME",
    "PG_STAT_GET_CHECKPOINTER_WRITE_TIME",
    "PG_STAT_GET_DB_ACTIVE_TIME",
    "PG_STAT_GET_DB_BLK_READ_TIME",
    "PG_STAT_GET_DB_BLK_WRITE_TIME",
    "PG_STAT_GET_DB_BLOCKS_FETCHED",
    "PG_STAT_GET_DB_BLOCKS_HIT",
    "PG_STAT_GET_DB_CHECKSUM_FAILURES",
    "PG_STAT_GET_DB_CHECKSUM_LAST_FAILURE",
    "PG_STAT_GET_DB_CONFLICT_ALL",
    "PG_STAT_GET_DB_CONFLICT_BUFFERPIN",
    "PG_STAT_GET_DB_CONFLICT_LOCK",
    "PG_STAT_GET_DB_CONFLICT_LOGICALSLOT",
    "PG_STAT_GET_DB_CONFLICT_SNAPSHOT",
    "PG_STAT_GET_DB_CONFLICT_STARTUP_DEADLOCK",
    "PG_STAT_GET_DB_CONFLICT_TABLESPACE",
    "PG_STAT_GET_DB_DEADLOCKS",
    "PG_STAT_GET_DB_IDLE_IN_TRANSACTION_TIME",
    "PG_STAT_GET_DB_NUMBACKENDS",
    "PG_STAT_GET_DB_SESSIONS",
    "PG_STAT_GET_DB_SESSIONS_ABANDONED",
    "PG_STAT_GET_DB_SESSIONS_FATAL",
    "PG_STAT_GET_DB_SESSIONS_KILLED",
    "PG_STAT_GET_DB_SESSION_TIME",
    "PG_STAT_GET_DB_STAT_RESET_TIME",
    "PG_STAT_GET_DB_TEMP_BYTES",
    "PG_STAT_GET_DB_TEMP_FILES",
    "PG_STAT_GET_DB_TUPLES_DELETED",
    "PG_STAT_GET_DB_TUPLES_FETCHED",
    "PG_STAT_GET_DB_TUPLES_INSERTED",
    "PG_STAT_GET_DB_TUPLES_RETURNED",
    "PG_STAT_GET_DB_TUPLES_UPDATED",
    "PG_STAT_GET_DB_XACT_COMMIT",
    "PG_STAT_GET_DB_XACT_ROLLBACK",
    "PG_STAT_GET_DEAD_TUPLES",
    "PG_STAT_GET_FUNCTION_CALLS",
    "PG_STAT_GET_FUNCTION_SELF_TIME",
    "PG_STAT_GET_FUNCTION_TOTAL_TIME",
    "PG_STAT_GET_INS_SINCE_VACUUM",
    "PG_STAT_GET_LASTSCAN",
    "PG_STAT_GET_LAST_ANALYZE_TIME",
    "PG_STAT_GET_LAST_AUTOANALYZE_TIME",
    "PG_STAT_GET_LAST_AUTOVACUUM_TIME",
    "PG_STAT_GET_LAST_VACUUM_TIME",
    "PG_STAT_GET_LIVE_TUPLES",
    "PG_STAT_GET_MOD_SINCE_ANALYZE",
    "PG_STAT_GET_NUMSCANS",
    "PG_STAT_GET_PROGRESS_INFO",
    "PG_STAT_GET_REPLICATION_SLOT",
    "PG_STAT_GET_SLRU",
    "PG_STAT_GET_SNAPSHOT_TIMESTAMP",
    "PG_STAT_GET_SUBSCRIPTION",
    "PG_STAT_GET_SUBSCRIPTION_STATS",
    "PG_STAT_GET_TUPLES_DELETED",
    "PG_STAT_GET_TUPLES_FETCHED",
    "PG_STAT_GET_TUPLES_HOT_UPDATED",
    "PG_STAT_GET_TUPLES_INSERTED",
    "PG_STAT_GET_TUPLES_NEWPAGE_UPDATED",
    "PG_STAT_GET_TUPLES_RETURNED",
    "PG_STAT_GET_TUPLES_UPDATED",
    "PG_STAT_GET_VACUUM_COUNT",
    "PG_STAT_GET_WAL",
    "PG_STAT_GET_WAL_RECEIVER",
    "PG_STAT_GET_WAL_SENDERS",
    "PG_TABLE_IS_VISIBLE",
    "PG_TIMEZONE_ABBREVS",
    "PG_TIMEZONE_NAMES",
    "PG_TRIGGER_DEPTH",
    "PG_TS_CONFIG_IS_VISIBLE",
    "PG_TS_DICT_IS_VISIBLE",
    "PG_TS_PARSER_IS_VISIBLE",
    "PG_TS_TEMPLATE_IS_VISIBLE",
    "PG_TYPEOF",
    "PG_TYPE_IS_VISIBLE",
    "PG_VISIBLE_IN_SNAPSHOT",
    "PG_WALFILE_NAME",
    "PG_WALFILE_NAME_OFFSET",
    "PG_WAL_LSN_DIFF",
    "PHRASETO_TSQUERY",
    "PI",
    "PLAINTO_TSQUERY",
    "POINT",
    "POLYGON",
    "POPEN",
    "POSITION",
    "POW",
    "POWER",
    "QUERYTREE",
    "QUOTE_IDENT",
    "QUOTE_LITERAL",
    "QUOTE_NULLABLE",
    "RADIANS",
    "RADIUS",
    "RANDOM",
    "RANDOM_NORMAL",
    "RANGE_AGG",
    "RANGE_INTERSECT_AGG",
    "RANGE_MERGE",
    "RANK",
    "REGCLASS",
    "REGEXP_COUNT",
    "REGEXP_INSTR",
    "REGEXP_LIKE",
    "REGEXP_MATCH",
    "REGEXP_MATCHES",
    "REGEXP_REPLACE",
    "REGEXP_SPLIT_TO_ARRAY",
    "REGEXP_SPLIT_TO_TABLE",
    "REGEXP_SUBSTR",
    "REGR_AVGX",
    "REGR_AVGY",
    "REGR_COUNT",
    "REGR_INTERCEPT",
    "REGR_R2",
    "REGR_SLOPE",
    "REGR_SXX",
    "REGR_SXY",
    "REGR_SYY",
    "REPEAT",
    "REPLACE",
    "REVERSE",
    "RIGHT",
    "ROUND",
    "ROW_NUMBER",
    "ROW_SECURITY_ACTIVE",
    "ROW_TO_JSON",
    "RPAD",
    "RTRIM",
    "SATISFIES_HASH_PARTITION",
    "SCALE",
    "SESSION_USER",
    "SETWEIGHT",
    "SET_BIT",
    "SET_BYTE",
    "SET_MASKLEN",
    "SHA224",
    "SHA256",
    "SHA384",
    "SHA512",
    "SHOBJ_DESCRIPTION",
    "SIGN",
    "SIMILAR_ESCAPE",
    "SIMILAR_TO_ESCAPE",
    "SIN",
    "SIND",
    "SINH",
    "SLOPE",
    "SPLIT_PART",
    "SQRT",
    "STATEMENT_TIMESTAMP",
    "STDDEV",
    "STDDEV_POP",
    "STDDEV_SAMP",
    "STRING_AGG",
    "STRING_TO_ARRAY",
    "STRING_TO_TABLE",
    "STRIP",
    "STRPOS",
    "SUBSTR",
    "SUBSTRING",
    "SUM",
    "SYSTEM_USER",
    "TAN",
    "TAND",
    "TANH",
    "TEXTLEN",
    "TIME",
    "TIMEOFDAY",
    "TIMESTAMP",
    "TIMESTAMPTZ",
    "TIMETZ",
    "TIMEZONE",
    "TO_ASCII",
    "TO_BIN",
    "TO_CHAR",
    "TO_DATE",
    "TO_HEX",
    "TO_JSON",
    "TO_JSONB",
    "TO_NUMBER",
    "TO_OCT",
    "TO_REGCLASS",
    "TO_REGCOLLATION",
    "TO_REGNAMESPACE",
    "TO_REGOPER",
    "TO_REGOPERATOR",
    "TO_REGPROC",
    "TO_REGPROCEDURE",
    "TO_REGROLE",
    "TO_REGTYPE",
    "TO_REGTYPEMOD",
    "TO_TIMESTAMP",
    "TO_TSQUERY",
    "TO_TSVECTOR",
    "TRANSACTION_TIMESTAMP",
    "TRANSLATE",
    "TRIM",
    "TRIM_ARRAY",
    "TRIM_SCALE",
    "TRUNC",
    "TSMULTIRANGE",
    "TSQUERY_PHRASE",
    "TSRANGE",
    "TSTZMULTIRANGE",
    "TSTZRANGE",
    "TSVECTOR_TO_ARRAY",
    "TS_DEBUG",
    "TS_DELETE",
    "TS_FILTER",
    "TS_HEADLINE",
    "TS_LEXIZE",
    "TS_PARSE",
    "TS_RANK",
    "TS_RANK_CD",
    "TS_TOKEN_TYPE",
    "UNICODE_ASSIGNED",
    "UNICODE_VERSION",
    "UNISTR",
    "UNNEST",
    "UPPER",
    "UPPER_INC",
    "UPPER_INF",
    "UUID_EXTRACT_TIMESTAMP",
    "UUID_EXTRACT_VERSION",
    "VARBIT",
    "VARCHAR",
    "VARIANCE",
    "VAR_POP",
    "VAR_SAMP",
    "VERSION",
    "WEBSEARCH_TO_TSQUERY",
    "WIDTH",
    "WIDTH_BUCKET",
    "XID",
    "XML",
    "XMLAGG",
    "XMLATTRIBUTES",
    "XMLCOMMENT",
    "XMLCONCAT",
    "XMLELEMENT",
    "XMLEXISTS",
    "XMLFOREST",
    "XMLNAMESPACES",
    "XMLPARSE",
    "XMLPI",
    "XMLROOT",
    "XMLSERIALIZE",
    "XMLTABLE",
    "XMLTEXT",
    "XMLVALIDATE",
    "XML_IS_WELL_FORMED",
    "XML_IS_WELL_FORMED_CONTENT",
    "XML_IS_WELL_FORMED_DOCUMENT",
    "XPATH",
    "XPATH_EXISTS",
];

/// Words that a `(` may follow as syntax, not as a call.
const SYNTAX_BEFORE_PAREN: &[&str] = &[
    "IN",
    "EXISTS",
    "ANY",
    "ALL",
    "SOME",
    "AS",
    "FROM",
    "JOIN",
    "ON",
    "USING",
    "WHERE",
    "AND",
    "OR",
    "NOT",
    "OVER",
    "FILTER",
    "GROUP",
    "LATERAL",
    "ROW",
    "ARRAY",
    "CAST",
    "VALUES",
    "SELECT",
    "BY",
    "HAVING",
    "WHEN",
    "THEN",
    "ELSE",
    "CASE",
    "BETWEEN",
    "IS",
    "LIKE",
    "ILIKE",
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "DISTINCT",
    "LIMIT",
    "OFFSET",
    "MATERIALIZED",
    "EXPLAIN",
    "WITH",
];

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    /// A bare word, upper-cased (keywords and unquoted identifiers look alike).
    Word(String),
    /// A string, number or dollar-quoted literal (contents dropped).
    Literal,
    /// A quoted identifier (contents dropped).
    Quoted,
    /// Any other single character.
    Punct(char),
}

// PostgreSQL's character classes (`src/backend/parser/scan.l`). Every byte from 0x80 up is an
// identifier character there, so every non-ASCII character is one here: Unicode's own classes
// (`char::is_whitespace`, `is_alphanumeric`) would read `x\u{a0}WHERE` or `$✓$` differently.

/// `space`: `[ \t\n\r\f\v]`.
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c' | '\x0b')
}

/// `ident_start` and `dolq_start`: `[A-Za-z\200-\377_]`.
fn is_ident_start(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_' || !c.is_ascii()
}

/// `dolq_cont`: `[A-Za-z\200-\377_0-9]`.
fn is_dolq_cont(c: char) -> bool {
    is_ident_start(c) || c.is_ascii_digit()
}

/// `ident_cont`: `dolq_cont` and `$`.
fn is_ident_cont(c: char) -> bool {
    is_dolq_cont(c) || c == '$'
}

/// The end of the digits (and `_` separators) from `i`.
fn digits_end(chars: &[char], mut i: usize, digit: fn(&char) -> bool) -> usize {
    while chars.get(i).is_some_and(|c| digit(c) || *c == '_') {
        i += 1;
    }
    i
}

/// The end of a number that starts at `i` (a digit): `0x…`, `0o…`, `0b…`, or digits with an
/// optional fraction and exponent. What follows (`1abc`) is scanned as its own token, as
/// PostgreSQL 15 and older do (16 and later refuse it).
fn number_end(chars: &[char], i: usize) -> usize {
    let radix = |c: Option<&char>| c.map(char::to_ascii_lowercase);
    if chars[i] == '0' {
        let digit: Option<fn(&char) -> bool> = match radix(chars.get(i + 1)) {
            Some('x') => Some(char::is_ascii_hexdigit),
            Some('o') => Some(|c| ('0'..='7').contains(c)),
            Some('b') => Some(|c| matches!(c, '0' | '1')),
            _ => None,
        };
        if let Some(digit) = digit {
            return digits_end(chars, i + 2, digit);
        }
    }
    let mut j = digits_end(chars, i, char::is_ascii_digit);
    if chars.get(j) == Some(&'.') && chars.get(j + 1) != Some(&'.') {
        j = digits_end(chars, j + 1, char::is_ascii_digit);
    }
    if matches!(chars.get(j), Some('e' | 'E')) {
        let sign = usize::from(matches!(chars.get(j + 1), Some('+' | '-')));
        if chars.get(j + 1 + sign).is_some_and(char::is_ascii_digit) {
            j = digits_end(chars, j + 1 + sign, char::is_ascii_digit);
        }
    }
    j
}

/// Statements as token lists, or `None` when the text does not tokenize.
fn tokenize(sql: &str) -> Option<Vec<Vec<Token>>> {
    let chars: Vec<char> = sql.chars().collect();
    let mut statements = vec![Vec::new()];
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if is_space(c) {
            i += 1;
            continue;
        }
        // Line comment: up to a newline or a carriage return (`non_newline` is `[^\n\r]`).
        if c == '-' && chars.get(i + 1) == Some(&'-') {
            while i < chars.len() && !matches!(chars[i], '\n' | '\r') {
                i += 1;
            }
            continue;
        }
        // Block comment, nested as in PostgreSQL.
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            let mut depth = 1;
            i += 2;
            while depth > 0 {
                if i >= chars.len() {
                    return None;
                }
                if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                    depth += 1;
                    i += 2;
                } else if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if c == ';' {
            statements.push(Vec::new());
            i += 1;
            continue;
        }
        let current = statements.last_mut().expect("one statement always open");
        // Standard string, with '' as the escape (also the body of N'', U&'', B'' and X'').
        if c == '\'' {
            i = string_end(&chars, i + 1, false)?;
            current.push(Token::Literal);
            continue;
        }
        // E'...' strings also escape with a backslash.
        if (c == 'E' || c == 'e') && chars.get(i + 1) == Some(&'\'') {
            i = string_end(&chars, i + 2, true)?;
            current.push(Token::Literal);
            continue;
        }
        // Quoted identifier, with "" as the escape.
        if c == '"' {
            i += 1;
            loop {
                match chars.get(i) {
                    None => return None,
                    Some('"') if chars.get(i + 1) == Some(&'"') => i += 2,
                    Some('"') => {
                        i += 1;
                        break;
                    }
                    Some(_) => i += 1,
                }
            }
            current.push(Token::Quoted);
            continue;
        }
        // Dollar quote: $tag$ ... $tag$; the tag (`dolq_start dolq_cont*`) may be empty.
        if c == '$' {
            let mut j = i + 1;
            if chars.get(j).is_some_and(|c| is_ident_start(*c)) {
                while chars.get(j).is_some_and(|c| is_dolq_cont(*c)) {
                    j += 1;
                }
            }
            if chars.get(j) == Some(&'$') {
                let tag: String = chars[i..=j].iter().collect();
                let body_start = j + 1;
                let text: String = chars[body_start..].iter().collect();
                let end = text.find(&tag)?;
                let consumed = text[..end].chars().count() + tag.chars().count();
                i = body_start + consumed;
                current.push(Token::Literal);
                continue;
            }
            // A positional parameter ($1) or a stray dollar: punctuation, then rescanned.
            current.push(Token::Punct('$'));
            i += 1;
            continue;
        }
        if is_ident_start(c) {
            let mut j = i;
            while chars.get(j).is_some_and(|c| is_ident_cont(*c)) {
                j += 1;
            }
            let word: String = chars[i..j].iter().collect::<String>().to_ascii_uppercase();
            current.push(Token::Word(word));
            i = j;
            continue;
        }
        if c.is_ascii_digit() {
            i = number_end(&chars, i);
            current.push(Token::Literal);
            continue;
        }
        current.push(Token::Punct(c));
        i += 1;
    }
    statements.retain(|s| !s.is_empty());
    Some(statements)
}

/// Index just past the closing quote of a string that starts at `start` (after the opening
/// quote), or `None` if it never closes.
fn string_end(chars: &[char], mut i: usize, backslash: bool) -> Option<usize> {
    loop {
        match chars.get(i) {
            None => return None,
            Some('\\') if backslash => i += 2,
            Some('\'') if chars.get(i + 1) == Some(&'\'') => i += 2,
            Some('\'') => return Some(i + 1),
            Some(_) => i += 1,
        }
    }
}

fn word(token: &Token) -> Option<&str> {
    match token {
        Token::Word(w) => Some(w.as_str()),
        _ => None,
    }
}

/// Statement kinds the audit log may name: a first word outside this list is `OTHER`, so the
/// `kind` field never holds text the person typed (DOC-33 §6).
const KINDS: &[&str] = &[
    "SELECT",
    "VALUES",
    "TABLE",
    "SHOW",
    "EXPLAIN",
    "WITH",
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "CREATE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "GRANT",
    "REVOKE",
    "CALL",
    "DO",
    "COPY",
    "SET",
    "RESET",
    "LOCK",
    "VACUUM",
    "ANALYZE",
    "ANALYSE",
    "REINDEX",
    "CLUSTER",
    "REFRESH",
    "DISCARD",
    "LISTEN",
    "NOTIFY",
    "UNLISTEN",
    "LOAD",
    "SECURITY",
    "COMMENT",
    "IMPORT",
    "PREPARE",
    "EXECUTE",
    "DEALLOCATE",
    "DECLARE",
    "FETCH",
    "MOVE",
    "CLOSE",
    "BEGIN",
    "START",
    "COMMIT",
    "END",
    "ROLLBACK",
    "ABORT",
    "SAVEPOINT",
    "RELEASE",
    "CHECKPOINT",
    "REASSIGN",
];

/// Object types named after `CREATE`, `ALTER` and `DROP` in a kind (`DROP TABLE`); any other
/// second word (a name) is left out.
const OBJECT_KINDS: &[&str] = &[
    "ACCESS",
    "AGGREGATE",
    "CAST",
    "COLLATION",
    "CONVERSION",
    "DATABASE",
    "DEFAULT",
    "DOMAIN",
    "EVENT",
    "EXTENSION",
    "FOREIGN",
    "FUNCTION",
    "GROUP",
    "INDEX",
    "LANGUAGE",
    "LARGE",
    "MATERIALIZED",
    "OPERATOR",
    "OR",
    "OWNED",
    "POLICY",
    "PROCEDURE",
    "PUBLICATION",
    "ROLE",
    "ROUTINE",
    "RULE",
    "SCHEMA",
    "SEQUENCE",
    "SERVER",
    "STATISTICS",
    "SUBSCRIPTION",
    "SYSTEM",
    "TABLE",
    "TABLESPACE",
    "TEMP",
    "TEMPORARY",
    "TEXT",
    "TRANSFORM",
    "TRIGGER",
    "TYPE",
    "UNIQUE",
    "UNLOGGED",
    "USER",
    "VIEW",
];

/// The kind of a statement from its first two words, from fixed lists only.
fn kind_of(first: &str, second: Option<&str>) -> String {
    if !KINDS.contains(&first) {
        return "OTHER".into();
    }
    let named = match first {
        "CREATE" | "ALTER" | "DROP" => second.filter(|w| OBJECT_KINDS.contains(w)),
        "TRUNCATE" => second.filter(|w| *w == "TABLE"),
        _ => None,
    };
    match named {
        Some(second) => format!("{first} {second}"),
        None => first.to_owned(),
    }
}

/// The index of the `)` that closes the `(` at `open`.
fn close(s: &[Token], open: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (i, t) in s.iter().enumerate().skip(open) {
        match t {
            Token::Punct('(') => depth += 1,
            Token::Punct(')') => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

/// `s` without the parentheses around all of it (`(SELECT 1)`).
fn unwrap(mut s: &[Token]) -> &[Token] {
    while s.first() == Some(&Token::Punct('(')) && close(s, 0) == Some(s.len() - 1) {
        s = &s[1..s.len() - 1];
    }
    s
}

/// The words of `s` outside every parenthesis.
fn top_words(s: &[Token]) -> Vec<&str> {
    let mut depth = 0usize;
    let mut words = Vec::new();
    for t in s {
        match t {
            Token::Punct('(') => depth += 1,
            Token::Punct(')') => depth = depth.saturating_sub(1),
            Token::Word(w) if depth == 0 => words.push(w.as_str()),
            _ => {}
        }
    }
    words
}

fn starts_statement(s: &[Token]) -> bool {
    match s.first() {
        Some(Token::Word(w)) => STATEMENT_STARTS.contains(&w.as_str()),
        Some(Token::Punct('(')) => true,
        _ => false,
    }
}

/// The highest risk of the statements in parentheses in `s`, at any depth.
fn nested(s: &[Token]) -> Option<SqlRisk> {
    let mut risk = SqlRisk::Read;
    let mut i = 0;
    while i < s.len() {
        if s[i] == Token::Punct('(') {
            let end = close(s, i)?;
            let inner = &s[i + 1..end];
            risk = risk.max(if starts_statement(inner) {
                judge(inner).0
            } else {
                nested(inner)?
            });
            i = end;
        }
        i += 1;
    }
    Some(risk)
}

/// Where the statement after a `WITH` list starts, if the list reads as one:
/// `WITH [RECURSIVE] name [(cols)] AS [NOT] [MATERIALIZED] (body) [, …]`.
fn after_with(s: &[Token]) -> Option<usize> {
    let mut i = 1;
    if s.get(i).and_then(word) == Some("RECURSIVE") {
        i += 1;
    }
    loop {
        match s.get(i)? {
            Token::Word(_) | Token::Quoted => i += 1,
            _ => return None,
        }
        if s.get(i)? == &Token::Punct('(') {
            i = close(s, i)? + 1;
        }
        if s.get(i).and_then(word) != Some("AS") {
            return None;
        }
        i += 1;
        if s.get(i).and_then(word) == Some("NOT") {
            i += 1;
        }
        if s.get(i).and_then(word) == Some("MATERIALIZED") {
            i += 1;
        }
        if s.get(i)? != &Token::Punct('(') {
            return None;
        }
        i = close(s, i)? + 1;
        if s.get(i)? == &Token::Punct(',') {
            i += 1;
            continue;
        }
        return Some(i);
    }
}

/// A `U&"…"` name or a `UESCAPE` clause: their escapes could spell any function, so the
/// classifier cannot read the name.
fn unicode_name(s: &[Token]) -> bool {
    s.iter().any(|t| word(t) == Some("UESCAPE"))
        || s.windows(3).any(|w| {
            matches!(&w[0], Token::Word(u) if u == "U")
                && w[1] == Token::Punct('&')
                && w[2] == Token::Quoted
        })
}

/// Punctuation a `(` may follow without being a call: another `(`, a comma, an operator.
fn opens_group(c: char) -> bool {
    matches!(
        c,
        '(' | ','
            | '+'
            | '-'
            | '*'
            | '/'
            | '<'
            | '>'
            | '='
            | '~'
            | '!'
            | '@'
            | '#'
            | '%'
            | '^'
            | '&'
            | '|'
            | '`'
            | '?'
    )
}

/// The risk of a statement that starts as a read: `Write` for a word that writes, a row lock or
/// a call that is not known to be pure; `Destructive` for a call through a quoted name.
fn read_risk(s: &[Token]) -> SqlRisk {
    let words: Vec<&str> = s.iter().filter_map(word).collect();
    let mut risk = SqlRisk::Read;
    if words.iter().any(|w| WRITE_WORDS.contains(w))
        // SELECT … FOR UPDATE / SHARE / NO KEY UPDATE / KEY SHARE takes row locks.
        || words
            .windows(2)
            .any(|w| w[0] == "FOR" && matches!(w[1], "UPDATE" | "SHARE" | "NO" | "KEY"))
    {
        risk = SqlRisk::Write;
    }
    for i in 0..s.len().saturating_sub(1) {
        if s[i + 1] != Token::Punct('(') {
            continue;
        }
        let before = i.checked_sub(1).map(|j| &s[j]);
        // A type's modifiers (`::numeric(10,2)`), or an alias's columns (`AS t(a, b)`).
        let after_cast = i >= 2 && s[i - 1] == Token::Punct(':') && s[i - 2] == Token::Punct(':');
        if after_cast || before.and_then(word) == Some("AS") {
            continue;
        }
        match &s[i] {
            Token::Quoted => return SqlRisk::Destructive,
            Token::Punct(c) if opens_group(*c) => {}
            // A `(` after a literal, `)`, `]`, `.` or `$`: not syntax the classifier knows, so
            // possibly a call.
            Token::Literal | Token::Punct(_) => risk = SqlRisk::Write,
            Token::Word(w) => {
                let qualified = before == Some(&Token::Punct('.'));
                if !qualified
                    && (SYNTAX_BEFORE_PAREN.contains(&w.as_str())
                        || PURE_FUNCTIONS.binary_search(&w.as_str()).is_ok())
                {
                    continue;
                }
                risk = SqlRisk::Write;
            }
        }
    }
    risk
}

/// The risk and kind of one statement (or a statement in parentheses).
fn judge(s: &[Token]) -> (SqlRisk, String) {
    let s = unwrap(s);
    let Some(inner) = nested(s) else {
        // Unbalanced parentheses: the database will not parse it either.
        return (SqlRisk::Write, "unparseable".into());
    };
    let (own, kind) = own_risk(s);
    let unicode = if unicode_name(s) {
        SqlRisk::Destructive
    } else {
        SqlRisk::Read
    };
    (own.max(inner).max(unicode), kind)
}

fn own_risk(s: &[Token]) -> (SqlRisk, String) {
    let first = match s.first() {
        Some(Token::Word(w)) => w.as_str(),
        // `(SELECT …) UNION (SELECT …)`: the groups are judged by `nested`.
        Some(Token::Punct('(')) => return (read_risk(s), "SELECT".into()),
        _ => return (SqlRisk::Write, "unparseable".into()),
    };
    let words: Vec<&str> = s.iter().filter_map(word).collect();
    let kind = kind_of(first, words.get(1).copied());
    let has = |w: &str| words.contains(&w);
    let risk = match first {
        "WITH" => {
            // The statement after the list is judged as itself: `WITH … DELETE` is a DELETE.
            return match after_with(s) {
                Some(main) if starts_statement(&s[main..]) => judge(&s[main..]),
                // SEARCH / CYCLE, or a list that does not read: unsure.
                _ => (SqlRisk::Destructive, kind),
            };
        }
        "DROP" | "TRUNCATE" => SqlRisk::Destructive,
        "ALTER" if has("DROP") => SqlRisk::Destructive,
        // DOC-33: an UPDATE of every row is as destructive as a DELETE of every row. Only the
        // statement's own WHERE counts, not one in a subquery.
        "DELETE" | "UPDATE" if !top_words(s).contains(&"WHERE") => SqlRisk::Destructive,
        // Which rows a MERGE deletes or updates depends on its join: unsure.
        "MERGE" if has("DELETE") || has("UPDATE") => SqlRisk::Destructive,
        // EXPLAIN ANALYZE runs the statement: it is as risky as the statement, and at least Write.
        "EXPLAIN" if has("ANALYZE") || has("ANALYSE") => {
            let top = s
                .iter()
                .enumerate()
                .skip(1)
                .scan(0usize, |depth, (i, t)| {
                    let at = *depth;
                    match t {
                        Token::Punct('(') => *depth += 1,
                        Token::Punct(')') => *depth = depth.saturating_sub(1),
                        _ => {}
                    }
                    Some((i, t, at))
                })
                .find(|(_, t, depth)| {
                    *depth == 0 && word(t).is_some_and(|w| STATEMENT_STARTS.contains(&w))
                });
            match top {
                Some((i, _, _)) => judge(&s[i..]).0.max(SqlRisk::Write),
                None => SqlRisk::Destructive,
            }
        }
        _ if READ_STARTS.contains(&first) => read_risk(s),
        _ => SqlRisk::Write,
    };
    (risk, kind)
}

/// Classifies `sql`: the highest risk of its statements, how many there are, and the kind of
/// the first.
pub fn classify(sql: &str) -> Classification {
    let Some(statements) = tokenize(sql) else {
        return Classification {
            risk: SqlRisk::Write,
            statements: sql
                .split(';')
                .filter(|s| !s.trim().is_empty())
                .count()
                .max(1) as u32,
            kind: "unparseable".into(),
        };
    };
    if statements.is_empty() {
        return Classification {
            risk: SqlRisk::Write,
            statements: 0,
            kind: "empty".into(),
        };
    }
    let lower = sql.to_ascii_lowercase();
    let mut risk = if SIGNAL_FUNCTIONS.iter().any(|f| lower.contains(f)) {
        SqlRisk::Destructive
    } else {
        SqlRisk::Read
    };
    let mut kind = None;
    for statement in &statements {
        let (r, k) = judge(statement);
        risk = risk.max(r);
        kind.get_or_insert(k);
    }
    Classification {
        risk,
        statements: statements.len() as u32,
        kind: kind.unwrap_or_else(|| "empty".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn risk(sql: &str) -> SqlRisk {
        classify(sql).risk
    }

    #[test]
    fn reads() {
        for sql in [
            "select 1",
            "SELECT * FROM orders WHERE note = 'drop table x; delete'",
            "select $$delete from t$$",
            "select $q$ insert $q$, \"delete\" from t",
            "with t as (select 1) select * from t",
            "explain select * from t",
            "show server_version",
            "table orders",
            "values (1), (2)",
            "select substring('abc' from 1 for 2)",
            "-- comment\n/* nested /* comment */ */ select 1;",
            "select e'it\\'s; delete' as s",
            // Pure functions, syntax before a parenthesis, casts and alias columns.
            "select count(*), lower(name), coalesce(a, 0) from t where id in (select id from u)",
            "select cast(x as numeric(10, 2)), '1'::numeric(10,2) from t",
            "select * from t where exists (select 1) and (a or b)",
            "select row_number() over (partition by a order by b) from t",
            "select * from generate_series(1, 3) as g(n)",
            "with recursive r(n) as (select 1 union all select n + 1 from r where n < 3) select * from r",
            "(select 1) union (select 2)",
            "explain (format json) select * from t",
        ] {
            assert_eq!(risk(sql), SqlRisk::Read, "{sql}");
        }
    }

    #[test]
    fn writes_and_anything_not_provably_read_only() {
        for sql in [
            "insert into t values (1)",
            "update t set a = 1 where id = 2",
            "delete from t where id = 1",
            "with d as (delete from t where 1=1 returning *) select * from d",
            "select * into t2 from t",
            "explain analyze select * from t",
            "select * from t for update",
            "select nextval('s')",
            "begin",
            "set search_path to x",
            "create table t (a int)",
            "alter table t add column b int",
            "copy t from stdin",
            "frobnicate",
            // DOC-33 OQ 29: any other call in a read writes, as far as the classifier knows.
            "SELECT lo_unlink(1)",
            "SELECT pg_advisory_lock(1)",
            "SELECT purge_orders()",
            "select myschema.lower('x')",
            "select pg_catalog.count(*) from t",
            "select now(), set_config('standard_conforming_strings', 'off', false)",
            // A statement after WITH with its own top-level WHERE.
            "WITH x AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM x)",
            "with x as (select 1) update t set a = 1 where id = 2",
            "delete from t using u where t.id = u.id",
            "merge into t using u on t.id = u.id when not matched then insert values (u.id)",
            "explain analyze select * from t where id = 1",
            "",
            "   ",
        ] {
            assert_eq!(risk(sql), SqlRisk::Write, "{sql}");
        }
    }

    #[test]
    fn destructive() {
        for sql in [
            "drop table t",
            "DROP SCHEMA s CASCADE",
            "truncate t",
            "alter table t drop column a",
            "delete from t",
            "update t set a = 1",
            "UPDATE ONLY t SET a = a + 1 RETURNING *",
            "select 1; drop table t",
            // DOC-33 OQ 29: the statement after WITH is judged as itself.
            "WITH x AS (SELECT 1) DELETE FROM t",
            "WITH x AS (SELECT 1) UPDATE t SET a = 1",
            "with a as (select 1), b as not materialized (select 2) delete from t",
            // A data-changing CTE without WHERE.
            "with d as (delete from t returning *) select * from d",
            // Only a top-level WHERE counts.
            "UPDATE t SET a = (SELECT b FROM u WHERE u.id = t.id)",
            "delete from t where_not_a_keyword",
            "delete from t using (select id from u where u.x = 1) s",
            // Functions that signal other sessions, anywhere and however written.
            "SELECT pg_terminate_backend(123)",
            "select PG_CANCEL_BACKEND(pid) from pg_stat_activity where usename = 'x'",
            "select \"pg_terminate_backend\"(1)",
            "select pg_catalog.\"pg_cancel_backend\"(1)",
            "SELECT U&\"pg\\005fterminate_backend\"(1)",
            "insert into t select * from U&\"x\"(1)",
            "do $$ begin perform pg_terminate_backend(1); end $$",
            // Unsure between Write and Destructive.
            "merge into t using u on t.id = u.id when matched then delete",
            "merge into t using u on t.id = u.id when matched then update set a = u.a",
            "with recursive r as (select 1) search depth first by a set o select * from r",
            "explain analyze delete from t",
            "explain (analyze, buffers) update t set a = 1",
        ] {
            assert_eq!(risk(sql), SqlRisk::Destructive, "{sql}");
        }
        assert_eq!(classify("drop table t").kind, "DROP TABLE");
        assert_eq!(classify("alter table t drop column a").kind, "ALTER TABLE");
        assert_eq!(classify("update t set a = 1").kind, "UPDATE");
        // The kind of a WITH is its statement's.
        assert_eq!(
            classify("WITH x AS (SELECT 1) DELETE FROM t").kind,
            "DELETE"
        );
        assert_eq!(
            classify("with t as (select 1) select * from t").kind,
            "SELECT"
        );
        // A WHERE in a string or a comment is not one.
        assert_eq!(
            risk("update t set note = 'where' -- where"),
            SqlRisk::Destructive
        );
    }

    /// Text read as PostgreSQL 17's scanner reads it (`scan.l`); each payload ran on postgres:17
    /// and was classed lower before (TSK-315 review of #511).
    #[test]
    fn text_is_read_with_postgresql_s_character_classes() {
        for sql in [
            // A dollar-quote tag of non-ASCII characters hides nothing.
            "SELECT $✓$'$✓$, lo_unlink(1), $✓$'$✓$",
            "SELECT $✓$'$✓$, pg_advisory_lock(7), $✓$'$✓$",
            // Nor does an identifier with one, before `$a$`.
            "SELECT x✓$a$, lo_unlink(1), x✓$a$",
            // A line comment ends at a carriage return too.
            "SELECT 1 -- note\r, lo_unlink(1)",
            // `1INTO` is `1` then INTO on PostgreSQL 15 and older.
            "SELECT 1INTO t2",
            "select 0xff, 1e5, 1.5e-3, 1_000 into t3",
            // A backslash escape in an E'' string.
            "select e'\\'' , lo_unlink(1) --'",
            // A `(` after a literal could be a call.
            "select 'a' (1)",
        ] {
            assert_eq!(risk(sql), SqlRisk::Write, "{sql}");
        }
        for sql in [
            "SELECT U&\"pg!005fterminate!005fbackend\" UESCAPE '!' (12345)",
            "select U&\"x\" from t",
            "select U&'d!0061t' uescape '!'",
            "WITH x AS (SELECT $✓$'$✓$), d AS (DELETE FROM t RETURNING 1), y AS (SELECT $✓$'$✓$) SELECT 1",
            "ALTER TABLE t ADD COLUMN x text DEFAULT $✓$'$✓$, DROP COLUMN y, ADD COLUMN z text DEFAULT $✓$'$✓$",
            // No-break and other Unicode spaces are identifier characters: `x\u{a0}WHERE\u{a0}y`
            // is one alias, and the DELETE has no WHERE.
            "DELETE FROM t AS x\u{a0}WHERE\u{a0}y",
            "UPDATE t AS x\u{3000}WHERE\u{3000}y SET a = 1",
        ] {
            assert_eq!(risk(sql), SqlRisk::Destructive, "{sql}");
        }
        for sql in [
            "select (1), (2)",
            "select a from t where a = (select 1) and b in ((1), (2))",
            "values (1), (2)",
            "select $$it's$$, $a1$x$a1$, a$b from t",
            "select 1 /* a /* nested */ comment */ from t",
        ] {
            assert_eq!(risk(sql), SqlRisk::Read, "{sql}");
        }
        // A whole word with a no-break space is no SELECT.
        assert_eq!(classify("SELECT\u{a0}1").kind, "OTHER");
    }

    /// DOC-33 OQ 36: the longer list of pure functions.
    #[test]
    fn pure_functions_keep_a_read_a_read() {
        for sql in [
            "select jsonb_build_object('a', 1), json_build_array(1, 2) from t",
            "select date_part('year', created), date_trunc('day', created) from t",
            "select regexp_replace(name, '[0-9]+', ''), split_part(email, '@', 2) from t",
            "select to_char(now(), 'YYYY'), format('%s-%s', a, b), concat_ws(',', a, b) from t",
            "select json_array(1, 2), json_value('{\"a\":1}', '$.a'), xmlelement(name a)",
            "select trim(both 'x' from name), coalesce(a, b), nullif(a, 0) from t",
            "select string_agg(name, ','), jsonb_agg(t), percentile_cont(0.5) within group (order by a) from t",
            "select md5(name), sha256(convert_to(name, 'UTF8')), left(name, 3), right(name, 3) from t",
            "select * from unnest(array[1, 2]) as u(n), regexp_split_to_table('a,b', ',') as s(x)",
            "select pg_get_viewdef('v'::regclass), has_table_privilege('t', 'select'), current_setting('timezone')",
            "select lag(a) over (order by b), dense_rank() over (order by b) from t",
            "select pg_size_pretty(1024::bigint), pg_typeof(1), version(), pg_backend_pid()",
        ] {
            assert_eq!(risk(sql), SqlRisk::Read, "{sql}");
        }
        for sql in [
            // Stable, but they assign a transaction id.
            "select txid_current()",
            "select pg_current_xact_id()",
            // They run SQL over whole tables or text.
            "select table_to_xml('t', true, false, '')",
            "select query_to_xml('delete from t returning 1', true, false, '')",
            "select ts_rewrite('a'::tsquery, 'select a, b from aliases')",
            // Volatile: they read or write state, files, or other sessions.
            "select currval('s')",
            "select pg_read_file('/etc/passwd')",
            "select * from pg_ls_dir('.')",
            "select pg_sleep(10)",
            "select pg_notify('c', 'x')",
            "select pg_advisory_lock(1)",
            "select lo_unlink(1)",
            "select set_config('search_path', 'x', false)",
            "select pg_relation_size('t')",
            "select setseed(0.5)",
            "select * from pg_available_extensions()",
        ] {
            assert_eq!(risk(sql), SqlRisk::Write, "{sql}");
        }
        assert_eq!(
            risk("select pg_terminate_backend(pid), lower(usename) from pg_stat_activity"),
            SqlRisk::Destructive
        );
    }

    /// DOC-33 OQ 56: volatile, but they change nothing outside the statement.
    #[test]
    fn harmless_volatile_functions_are_reads() {
        for sql in [
            "select random()",
            "select random_normal(0, 1)",
            "select gen_random_uuid()",
            "select clock_timestamp(), timeofday()",
        ] {
            assert_eq!(risk(sql), SqlRisk::Read, "{sql}");
        }
    }

    /// The list stays sorted for `binary_search`, upper case, without duplicates, and apart from
    /// the words the classifier reads as syntax.
    #[test]
    fn pure_functions_are_sorted_and_apart_from_keywords() {
        assert!(PURE_FUNCTIONS.windows(2).all(|w| w[0] < w[1]));
        for name in PURE_FUNCTIONS {
            assert_eq!(*name, name.to_ascii_uppercase(), "{name}");
            for list in [
                WRITE_WORDS,
                SYNTAX_BEFORE_PAREN,
                KINDS,
                READ_STARTS,
                STATEMENT_STARTS,
            ] {
                assert!(!list.contains(name), "{name}");
            }
            assert!(
                !SIGNAL_FUNCTIONS.contains(&name.to_ascii_lowercase().as_str()),
                "{name}"
            );
        }
    }

    #[test]
    fn the_kind_never_holds_a_name() {
        for (sql, kind) in [
            ("TRUNCATE payroll", "TRUNCATE"),
            ("truncate table payroll", "TRUNCATE TABLE"),
            ("drop table payroll", "DROP TABLE"),
            ("create secret_things (a int)", "CREATE"),
            (
                "alter materialized view v rename to w",
                "ALTER MATERIALIZED",
            ),
            ("frobnicate payroll", "OTHER"),
            ("rollback", "ROLLBACK"),
        ] {
            assert_eq!(classify(sql).kind, kind, "{sql}");
        }
    }

    #[test]
    fn unterminated_text_is_write() {
        for sql in ["select 'abc", "select /* x", "select $$abc", "select \"abc"] {
            let c = classify(sql);
            assert_eq!(
                (c.risk, c.kind.as_str()),
                (SqlRisk::Write, "unparseable"),
                "{sql}"
            );
        }
    }

    #[test]
    fn counts_statements() {
        assert_eq!(classify("select 1; select 2;").statements, 2);
        assert_eq!(classify("select ';'; -- x").statements, 1);
        assert_eq!(classify("").statements, 0);
        assert_eq!(classify("select 1").kind, "SELECT");
    }
}
