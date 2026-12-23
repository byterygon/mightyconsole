//! `db.sessions.open` / `close` (DOC-33 §3.3, DOC-18 Decision 10): one database session per query
//! tab, under the connection's live handle, so it ends with the handle (disconnect, sign-out, the
//! sweep).
//!
//! Every `open` loads the profile and its secrets again (the password leaves the store for that
//! session's authentication only, DOC-33 Open question 32) and asks the roles again whether the
//! caller holds `db.write`: without it the session is READ ONLY (§5.3). A role change therefore
//! reaches the sessions opened after it, never through a mode kept on the connection. Because it
//! releases the password and decides the access mode, `open` is always audited, with the mode
//! (`access`: `read_only` or `read_write`, Open question 33). The session keeps the profile's
//! name as it was then: the phrase of `db.query.destroy`.
//!
//! A session is checked for `standard_conforming_strings = on` when it opens, and a read-write one
//! again before each statement ([`check_standard_strings`]): the classifier reads strings that way
//! (DOC-33 Open question 29), and a read-write session could turn it off.

use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use ambidex::{Ctx, rpc};
use db_driver::{Connection, DbError, ExecuteOptions, NextItem, OperationId};
use db_driver_postgres::AccessMode;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::broker::ProfileBroker;
use super::profile::ConnectDbProfile;
use super::{DbConnection, TOOL, WRITE, access_mode, db_error, open_with_broker};
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult, random_id};

/// Query-tab sessions per connection, at most: each is a database connection.
pub const MAX_SESSIONS: usize = 32;

/// Answers one row when the session reads strings as the classifier does. Qualified, so no
/// function or operator on the search path stands in for it.
const STANDARD_STRINGS: &str = "SELECT 1 WHERE \
    pg_catalog.current_setting('standard_conforming_strings') OPERATOR(pg_catalog.=) 'on'";

/// One query tab's database session.
pub struct DbSession {
    pub conn: Box<dyn Connection>,
    pub access: AccessMode,
    /// Keeps the hop a dial of this session failed at.
    pub broker: Arc<ProfileBroker>,
    /// The profile's name when the session opened.
    pub name: String,
    /// One statement at a time.
    pub turn: tokio::sync::Mutex<()>,
    id: String,
    ops: AtomicU64,
}

impl DbSession {
    /// A fresh operation id (never reused on the connection, as the driver contract asks).
    pub fn next_operation(&self) -> OperationId {
        let n = self.ops.fetch_add(1, Ordering::Relaxed);
        OperationId(format!("{}-{n}", self.id))
    }
}

/// Why [`check_standard_strings`] refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StringsCheck {
    /// The session has `standard_conforming_strings` off.
    Off,
    Failed(DbError),
}

/// Whether the session reads `'…\'…'` as the classifier does (`standard_conforming_strings =
/// on`).
pub async fn check_standard_strings(session: &DbSession) -> Result<(), StringsCheck> {
    let op = session.next_operation();
    let mut stream = session
        .conn
        .execute(&op, STANDARD_STRINGS, ExecuteOptions::default())
        .await
        .map_err(StringsCheck::Failed)?;
    loop {
        match stream.next().await.map_err(StringsCheck::Failed)? {
            Some(NextItem::Chunk(_)) => {}
            Some(NextItem::Finished(summary)) if summary.rows_returned == Some(1) => return Ok(()),
            Some(NextItem::Finished(_)) => return Err(StringsCheck::Off),
            None => return Err(StringsCheck::Failed(DbError::ConnectionLost)),
        }
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSessionOpenInput {
    pub conn_id: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSessionOpenOutput {
    pub session_id: String,
    /// The caller holds `db.read` but not `db.write` now: the session is read only.
    pub read_only: bool,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSessionInput {
    pub conn_id: String,
    pub session_id: String,
}

/// `db.sessions.*`.
pub struct DbSessionsApi(pub Arc<Hub>);

#[rpc::router(namespace = "db.sessions")]
impl DbSessionsApi {
    /// Opens a query tab's session: read only unless the caller holds `db.write` on the
    /// connection now.
    #[rpc::mutation(perm = "db.read", risk = Risk::Read, audit = "always")]
    async fn open(&self, ctx: Ctx, input: DbSessionOpenInput) -> ToolResult<DbSessionOpenOutput> {
        let handle = self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let full = || {
            ToolError::new(
                ToolErrorKind::Conflict,
                TOOL,
                format!("a connection keeps at most {MAX_SESSIONS} query tabs open"),
            )
        };
        if handle
            .value
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .len()
            >= MAX_SESSIONS
        {
            return Err(full().into());
        }
        let (profile, target, via) = self
            .0
            .connect_profile_via::<ConnectDbProfile>(&ctx, TOOL, handle.value.profile_id.clone())
            .await?;
        let access = access_mode(self.0.permits(&ctx, TOOL, WRITE, &target).await?);
        let mode = match access {
            AccessMode::ReadOnly | AccessMode::Catalogue => "read_only",
            AccessMode::ReadWrite => "read_write",
        };
        self.0
            .audit_notes()
            .add(&ctx, vec![("access", mode.to_owned())]);
        let id = format!("dbs_{}", random_id());
        let name = profile.name.clone();
        let (conn, broker) = open_with_broker(profile, &target, via, access, true).await?;
        let session = Arc::new(DbSession {
            conn,
            access,
            broker,
            name,
            turn: tokio::sync::Mutex::new(()),
            id: id.clone(),
            ops: AtomicU64::new(0),
        });
        match check_standard_strings(&session).await {
            Ok(()) => {}
            Err(StringsCheck::Off) => return Err(strings_off().into()),
            Err(StringsCheck::Failed(e)) => return Err(db_error(e).into()),
        }
        let mut sessions = handle
            .value
            .sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if sessions.len() >= MAX_SESSIONS {
            return Err(full().into());
        }
        sessions.insert(id.clone(), session);
        Ok(DbSessionOpenOutput {
            session_id: id,
            read_only: access == AccessMode::ReadOnly,
        })
    }

    /// Closes a query tab's session; idempotent.
    #[rpc::mutation(perm = "db.read", risk = Risk::Read)]
    async fn close(&self, ctx: Ctx, input: DbSessionInput) -> ToolResult<Empty> {
        if let Ok(handle) = self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)
        {
            handle
                .value
                .sessions
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&input.session_id);
        }
        Ok(Empty {})
    }
}

/// The error of a session with `standard_conforming_strings` off.
pub fn strings_off() -> ToolError {
    ToolError::new(
        ToolErrorKind::Conflict,
        TOOL,
        "standard_conforming_strings is off on this database; Mightyconsole runs statements only \
         with it on",
    )
}
