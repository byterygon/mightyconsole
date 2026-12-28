//! `db`: Databases (DOC-33, TSK-315), PostgreSQL through the first-party driver
//! (`db-driver-postgres`), which merges DBee into Mightyconsole.
//!
//! A connection is a stored profile reached along its line in the connection tree, as every
//! tool's: `db.connect` and `db.test` load the profile, its path and its secrets
//! ([`crate::core::stored`]), and the driver gets two adapters bound to that profile
//! ([`broker`]): the broker dials only that profile's host along that path, and the settings
//! source hands the password out once. A line that is refused (reached from nothing, a command
//! nobody confirmed, the outbound policy) is refused before any byte is sent, naming its hop.
//!
//! **Access mode.** A caller who holds `db.read` but not `db.write` on the connection gets
//! sessions in [`AccessMode::ReadOnly`] (`default_transaction_read_only = on`, each statement in
//! `BEGIN TRANSACTION READ ONLY`), decided when each session opens by asking the roles again: a
//! role change applies to sessions opened after it.
//!
//! The live handle (`connId`) belongs to the login session, as every tool's, and holds the
//! browser session of the schema tree ([`schema`]) and the query tabs' sessions ([`sessions`]),
//! which end with it. Statements run through [`query`]: three streams whose permissions follow
//! the risk [`classify`] gives (DOC-33 §5.2), and `db.export` streams one Read statement's result
//! as a download ([`export`]).
//!
//! The browser session is READ ONLY for everyone: only fixed statements over the catalogue run on
//! it: the schema tree's, those of [`introspect`] (relations, PostGIS columns, type names) and
//! those of [`perf`] over the statistics. A database's owner chooses its `search_path`, so on that
//! session it is always `pg_catalog, pg_temp` ([`AccessMode::Catalogue`]): what a statement does not
//! qualify is PostgreSQL's own, never something the owner made. The query tabs' sessions keep the
//! database's `search_path`, so a fixed statement on one qualifies everything.
//! A table map's tiles ([`maptable`]) have sessions of their own, READ ONLY too.
//! [`compare`] and [`snapshots`] work on what those read.

pub mod basemaps;
pub mod broker;
pub mod classify;
mod columnar;
pub mod compare;
pub mod export;
pub mod introspect;
pub mod mapsource;
pub mod maptable;
pub mod perf;
pub mod profile;
pub mod query;
pub mod schema;
pub mod sessions;
pub mod snapshots;

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use ambidex::{Ctx, rpc};
use db_driver::{Connection, DbError, Driver as _};
use db_driver_postgres::{AccessMode, Password, PgTls, PostgresDriver};
use schemars::JsonSchema;
use security_types::TargetRef;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use self::broker::{BoundTls, ProfileBroker, ProfileSettings};
use self::profile::ConnectDbProfile;
use crate::core::route::Via;
use crate::core::stored::ToolTestInput;
use crate::core::{Empty, Hub, RemoteError, ToolError, ToolErrorKind, ToolResult};

/// The tool's id and namespace.
pub const TOOL: &str = "db";

/// Read on a connection: what its catalogue says, and my snapshots of it.
pub const READ: &str = "db.read";

/// Write on a connection: without it, sessions are read only.
pub const WRITE: &str = "db.write";

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectInput {
    /// The stored profile to connect with: the server opens its secrets; the browser never sends
    /// one.
    pub profile_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbConnectOutput {
    pub conn_id: String,
    /// The caller holds `db.read` but not `db.write` here: every session is read only.
    pub read_only: bool,
    /// TLS is off: the UI marks the connection Unencrypted.
    pub unencrypted: bool,
    /// The profile's row limit for a query tab, when it sets one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub default_row_limit: Option<u64>,
    /// The server's version number (`16.4`), when it says one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub server_version: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbConnIdInput {
    pub conn_id: String,
}

/// A live connection: its browser session (the catalogue's), opened by `db.connect`, and the
/// query tabs' sessions. It keeps no access mode: each of those asks the roles when it opens.
pub struct DbConnection {
    /// Always [`AccessMode::Catalogue`]. One read at a time: the others wait for the lock.
    pub browser: Arc<tokio::sync::Mutex<Box<dyn Connection>>>,
    /// The user-defined types its results had.
    pub types: Mutex<introspect::TypeCache>,
    /// The stored profile: each session loads it and its secrets again (DOC-33 OQ 32).
    pub profile_id: String,
    pub sessions: Mutex<HashMap<String, Arc<sessions::DbSession>>>,
    /// The open table maps, each with sessions of its own.
    pub maps: maptable::Maps,
}

impl DbConnection {
    /// The query tab's session `id`, if it is open.
    pub fn session(&self, id: &str) -> Option<Arc<sessions::DbSession>> {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(id)
            .cloned()
    }
}

/// The access mode of a caller's sessions.
pub fn access_mode(may_write: bool) -> AccessMode {
    if may_write {
        AccessMode::ReadWrite
    } else {
        AccessMode::ReadOnly
    }
}

/// The tool error of a failed connect: the broker's own (a refused hop, a TLS cause) when it has
/// one, else the driver's category.
pub fn connect_error(e: DbError, broker: &ProfileBroker) -> ToolError {
    match broker.take_failure() {
        Some(e) => e,
        None => db_error(e),
    }
}

/// What a statement that ran past its deadline fails with.
const TIMED_OUT: &str = "no answer in time";

/// The tool error of a driver error.
pub fn db_error(e: DbError) -> ToolError {
    let message = |m: &str| ToolError::new(ToolErrorKind::Connect, TOOL, m).retryable(true);
    match e {
        DbError::AuthenticationFailed => ToolError::new(
            ToolErrorKind::Auth,
            TOOL,
            "the database refused the user or the password",
        ),
        DbError::TlsFailed => ToolError::new(ToolErrorKind::Tls, TOOL, "TLS failed"),
        DbError::PermissionDenied => ToolError::new(
            ToolErrorKind::Forbidden,
            TOOL,
            "this connection cannot be opened",
        ),
        DbError::Timeout => message(TIMED_OUT),
        DbError::ConnectionLost => message("the database closed the connection"),
        DbError::InvalidQuery(q) | DbError::DatabaseError(q) => {
            let code = q.sqlstate.clone().unwrap_or_default();
            ToolError::new(ToolErrorKind::Remote, TOOL, q.message).with_remote(RemoteError {
                code,
                name: None,
                detail: None,
            })
        }
        DbError::Unsupported(m) => ToolError::new(ToolErrorKind::Remote, TOOL, m),
        DbError::Cancelled | DbError::Internal => {
            ToolError::new(ToolErrorKind::Remote, TOOL, "the driver failed")
        }
    }
}

/// Opens one database session of `profile` on `target`, along `via`, in `access` mode: the
/// adapters are bound to this profile alone, and the password leaves them with this session's
/// authentication.
pub async fn open(
    profile: ConnectDbProfile,
    target: &TargetRef,
    via: Via,
    access: AccessMode,
) -> Result<Box<dyn Connection>, ToolError> {
    Ok(open_with_broker(profile, target, via, access, true)
        .await?
        .0)
}

/// [`open`], with the session's broker: it keeps why a later dial failed (a cancel's).
pub async fn open_with_broker(
    mut profile: ConnectDbProfile,
    target: &TargetRef,
    via: Via,
    access: AccessMode,
    jit: bool,
) -> Result<(Box<dyn Connection>, Arc<ProfileBroker>), ToolError> {
    let target_id = format!("{}:{}", target.kind, target.id);
    let tls_on = profile.tls_on();
    let options = profile.tls.take().unwrap_or_default();
    let (bound, pg_tls) = if tls_on {
        let config = crate::core::tls::client_config(&options)
            .map_err(|e| ToolError::invalid(TOOL, e.field, e.message))?;
        let server_name = options
            .server_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&profile.host)
            .to_owned();
        (
            Some(BoundTls {
                config: Arc::new(config),
                server_name: server_name.clone(),
            }),
            PgTls::InProtocolUpgrade { server_name },
        )
    } else {
        (None, PgTls::Disabled)
    };
    let broker = Arc::new(ProfileBroker::new(
        target_id.clone(),
        profile.host.clone(),
        profile.port,
        via,
        bound,
    ));
    let settings = ProfileSettings::new(
        target_id.clone(),
        std::mem::take(&mut profile.user),
        std::mem::take(&mut profile.database),
        std::mem::take(&mut profile.application_name),
        pg_tls,
        access,
        profile.password.take().map(Password::new),
    );
    let driver = PostgresDriver::new(Arc::clone(&broker) as _, Arc::new(settings.jit(jit)));
    driver
        .connect(&*broker, &target_id, None)
        .await
        .map_err(|e| connect_error(e, &broker))
        .map(|connection| (connection, broker))
}

/// `db.connect`, `db.disconnect`, `db.test`, `db.export`, and over the catalogue `db.relations`,
/// `db.snapshot` and `db.compare`.
pub struct DbApi(pub Arc<Hub>);

#[rpc::router(namespace = "db")]
impl DbApi {
    /// Opens a connection: its browser session, which is read only; `readOnly` says whether the
    /// query tabs' sessions would be.
    #[rpc::mutation(perm = "db.read", risk = Risk::Read, audit = "always")]
    async fn connect(&self, ctx: Ctx, input: DbConnectInput) -> ToolResult<DbConnectOutput> {
        let (profile, target, via) = self
            .0
            .connect_profile_via::<ConnectDbProfile>(&ctx, TOOL, input.profile_id.clone())
            .await?;
        let may_write = self.0.permits(&ctx, TOOL, WRITE, &target).await?;
        let unencrypted = !profile.tls_on();
        let default_row_limit = profile.default_row_limit;
        let browser = open(profile, &target, via, AccessMode::Catalogue).await?;
        let connection = Arc::new(DbConnection {
            browser: Arc::new(tokio::sync::Mutex::new(browser)),
            types: Mutex::default(),
            profile_id: input.profile_id,
            sessions: Mutex::default(),
            maps: maptable::Maps::default(),
        });
        let server_version = introspect::server_version(&connection).await;
        let handle = self
            .0
            .insert_for(&ctx.session().id, TOOL, connection, target);
        Ok(DbConnectOutput {
            conn_id: handle.conn_id,
            read_only: !may_write,
            unencrypted,
            default_row_limit,
            server_version,
        })
    }

    /// Test connection of the profile form: the draft's database accepts its login, read only, or
    /// the draft's map source answers; nothing is kept.
    #[rpc::mutation(perm = "db.read", risk = Risk::Read, redact = ["draft.secrets", "draft.line.env.value", "draft.line.pac.password"], audit = "always")]
    async fn test(&self, ctx: Ctx, input: ToolTestInput) -> ToolResult<Empty> {
        if mapsource::is_map(&input.draft.fields) {
            let (profile, _, via) = self.0.test_profile_via(&ctx, TOOL, input).await?;
            mapsource::test(profile, via).await?;
            return Ok(Empty {});
        }
        let (profile, target, via) = self
            .0
            .test_profile_via::<ConnectDbProfile>(&ctx, TOOL, input)
            .await?;
        drop(open(profile, &target, via, AccessMode::ReadOnly).await?);
        Ok(Empty {})
    }

    /// Exports one Read statement's result on a query tab's session as CSV, TSV or JSON Lines:
    /// the bytes stream to the browser as a download, at most 256 MiB (DOC-33 §4, §7).
    #[rpc::stream(
        perm = "db.read",
        risk = Risk::Read,
        audit = "always",
        timeout_default = "5m",
        timeout_max = "1h"
    )]
    async fn export(
        &self,
        ctx: Ctx,
        input: query::DbExportInput,
        sink: ambidex::BinarySink,
    ) -> Result<query::DbExportSummary, ambidex::RpcError<query::DbQueryError>> {
        query::DbQueryApi(Arc::clone(&self.0))
            .export(&ctx, input, sink)
            .await
    }

    /// The tables of a schema, or the ones named, with their columns, constraints and indexes,
    /// and the foreign keys into them from elsewhere.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn relations(
        &self,
        ctx: Ctx,
        input: introspect::DbRelationsInput,
    ) -> ToolResult<introspect::DbRelations> {
        let c = self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?
            .value;
        Ok(introspect::relations(&c, &input.schema, input.tables.as_deref()).await?)
    }

    /// Keeps a schema's model as one of my snapshots.
    #[rpc::mutation(perm = "db.read", risk = Risk::Read)]
    async fn snapshot(
        &self,
        ctx: Ctx,
        input: snapshots::DbSnapshotInput,
    ) -> ToolResult<snapshots::DbSnapshotInfo> {
        Ok(snapshots::take(&self.0, &ctx, input).await?)
    }

    /// What differs between two schemas, each live or one of my snapshots.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn compare(
        &self,
        ctx: Ctx,
        input: compare::DbCompareInput,
    ) -> ToolResult<compare::DbComparison> {
        Ok(compare::compare(&self.0, &ctx, input).await?)
    }

    /// Releases the connection and its sessions; idempotent.
    #[rpc::mutation(perm = "db.read", risk = Risk::Read)]
    async fn disconnect(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<Empty> {
        self.0.remove(&ctx.session().id, TOOL, &input.conn_id);
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_writer_gets_read_write_sessions() {
        assert_eq!(access_mode(false), AccessMode::ReadOnly);
        assert_eq!(access_mode(true), AccessMode::ReadWrite);
    }

    #[test]
    fn the_broker_s_own_error_wins_and_driver_errors_keep_their_sqlstate() {
        let broker = ProfileBroker::new("p", "h", 1, Via::Direct, None);
        let e = connect_error(DbError::AuthenticationFailed, &broker);
        assert_eq!(e.kind, ToolErrorKind::Auth);
        let e = connect_error(
            DbError::DatabaseError(db_driver::QueryError {
                message: "database \"x\" does not exist".into(),
                position: None,
                sqlstate: Some("3D000".into()),
                vendor_code: None,
                object: None,
            }),
            &broker,
        );
        assert_eq!(e.remote.unwrap().code, "3D000");
    }
}
