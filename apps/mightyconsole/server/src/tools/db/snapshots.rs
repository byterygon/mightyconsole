//! `db.snapshot` and `db.snapshots.*` (DOC-19 §2.2, DOC-33 Open question 10, TSK-66): a person's
//! own copies of a schema's model, to compare with later ([`super::compare`]). They hold
//! definitions, never rows, and are kept on the server ([`crate::store::db_snapshots`]): at most
//! 50 per person, deleted with the person and with their connection.
//!
//! A snapshot is only ever looked up under the caller's own id, and only while they may read the
//! connection it was taken on (`mine`): one they may no longer read is missing from the list and
//! not found by its id, though it still counts (`kept`), and shows again with the role.
//!
//! A rename and a delete are Write, so they are audited, with the snapshot's id; they need only
//! `db.read`, because they change the caller's own rows here and nothing in the database. Taking
//! one and listing them are Read. No name, of a snapshot or in a schema, reaches the audit log.

use std::collections::BTreeMap;
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::introspect::DbSchemaModel;
use super::{DbConnIdInput, DbConnection, READ, TOOL, introspect};
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult, random_id};
use crate::store::Store;
use crate::store::db_snapshots::{KeepError, MAX_SNAPSHOTS, SnapshotRow};

/// Characters of a snapshot's name.
const MAX_NAME_CHARS: usize = 100;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSnapshotInput {
    pub conn_id: String,
    pub schema: String,
    /// 1 to 100 characters.
    pub name: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSnapshotInfo {
    pub id: String,
    pub name: String,
    /// The connection (stored profile) it was taken on.
    pub profile_id: String,
    pub schema: String,
    /// Unix ms.
    pub taken_at: u64,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSnapshotList {
    /// My snapshots of the connections I may read now, the newest first.
    pub snapshots: Vec<DbSnapshotInfo>,
    /// All I keep, with those of connections I may not read now.
    pub kept: u32,
    /// What I may keep.
    pub max: u32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSnapshotRenameInput {
    pub conn_id: String,
    pub id: String,
    /// 1 to 100 characters.
    pub name: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbSnapshotIdInput {
    pub conn_id: String,
    pub id: String,
}

fn info(id: String, row: SnapshotRow) -> DbSnapshotInfo {
    DbSnapshotInfo {
        id,
        name: row.name,
        profile_id: row.profile_id,
        schema: row.schema,
        taken_at: row.taken_at,
        bytes: row.bytes,
    }
}

fn check_name(name: &str) -> Result<String, ToolError> {
    let name = name.trim();
    if name.is_empty()
        || name.chars().count() > MAX_NAME_CHARS
        || name.chars().any(char::is_control)
    {
        return Err(ToolError::invalid(
            TOOL,
            "name",
            format!("1 to {MAX_NAME_CHARS} characters, no control characters"),
        ));
    }
    Ok(name.to_owned())
}

fn store_failed(e: impl std::fmt::Display) -> ToolError {
    ToolError::new(
        ToolErrorKind::Remote,
        TOOL,
        format!("the snapshot store: {e}"),
    )
}

/// Runs `work` on the store with the caller's id, off the async threads.
async fn with_store<T: Send + 'static>(
    hub: &Hub,
    ctx: &Ctx,
    work: impl FnOnce(&Store, &str) -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    let store = hub
        .store()
        .ok_or_else(|| store_failed("this server keeps none"))?;
    let user = ctx.principal().id.clone();
    tokio::task::spawn_blocking(move || work(&store, &user))
        .await
        .map_err(store_failed)?
}

fn not_found() -> ToolError {
    ToolError::not_found(TOOL, "snapshot", "no such snapshot")
}

/// Whether the caller may read the connection a snapshot was taken on, asked now.
async fn may_read(hub: &Hub, ctx: &Ctx, profile_id: &str) -> Result<bool, ToolError> {
    let target = crate::profiles::target_of(profile_id);
    hub.permits(ctx, TOOL, READ, &target).await
}

/// Refuses a snapshot that is not the caller's, or whose connection they may not read now: both
/// are the same "not found".
async fn mine(hub: &Hub, ctx: &Ctx, id: &str) -> Result<(), ToolError> {
    let wanted = id.to_owned();
    let row = with_store(hub, ctx, move |store, user| {
        store.db_snapshot(user, &wanted).map_err(store_failed)
    })
    .await?
    .ok_or_else(not_found)?;
    if may_read(hub, ctx, &row.profile_id).await? {
        Ok(())
    } else {
        Err(not_found())
    }
}

/// The model of the caller's snapshot `id`.
pub async fn model(hub: &Hub, ctx: &Ctx, id: &str) -> Result<DbSchemaModel, ToolError> {
    mine(hub, ctx, id).await?;
    let id = id.to_owned();
    with_store(hub, ctx, move |store, user| {
        let bytes = store
            .db_snapshot_model(user, &id)
            .map_err(store_failed)?
            .ok_or_else(not_found)?;
        serde_json::from_slice(&bytes).map_err(|_| store_failed("a snapshot does not read"))
    })
    .await
}

/// `db.snapshot`.
pub async fn take(
    hub: &Hub,
    ctx: &Ctx,
    input: DbSnapshotInput,
) -> Result<DbSnapshotInfo, ToolError> {
    let c = hub
        .get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?
        .value;
    let name = check_name(&input.name)?;
    let taken_at = hub.clock().now_unix_ms();
    let model = introspect::model(&c, &input.schema).await?;
    let id = format!("dbss_{}", random_id());
    let profile_id = c.profile_id.clone();
    with_store(hub, ctx, move |store, user| {
        let bytes = serde_json::to_vec(&model).map_err(store_failed)?;
        let row = SnapshotRow {
            name,
            profile_id,
            schema: model.schema,
            taken_at,
            bytes: bytes.len() as u64,
        };
        let full = |why: String| ToolError::new(ToolErrorKind::Conflict, TOOL, why);
        store
            .add_db_snapshot(user, &id, &row, &bytes)
            .map_err(|e| match e {
                KeepError::TooMany => full(format!(
                    "you keep {MAX_SNAPSHOTS} snapshots, the most there can be: delete one first"
                )),
                KeepError::TooLarge => {
                    full("your snapshots would take too much room: delete one first".into())
                }
                KeepError::ConnectionGone => {
                    ToolError::not_found(TOOL, "connection", "the connection was deleted")
                }
                KeepError::Store(e) => store_failed(e),
            })?;
        Ok(info(id, row))
    })
    .await
}

/// `db.snapshots.*`.
pub struct DbSnapshotsApi(pub Arc<Hub>);

impl DbSnapshotsApi {
    /// The connection of the call is live, as for every other procedure of the tool.
    fn live(&self, ctx: &Ctx, conn_id: &str) -> Result<(), ToolError> {
        self.0
            .get::<DbConnection>(&ctx.session().id, TOOL, conn_id)
            .map(|_| ())
    }

    /// Names the snapshot, known to be the caller's, in the call's audit entry.
    fn note(&self, ctx: &Ctx, id: &str) {
        self.0
            .audit_notes()
            .add(ctx, vec![("snapshot", id.to_owned())]);
    }
}

#[rpc::router(namespace = "db.snapshots")]
impl DbSnapshotsApi {
    /// My snapshots, of every connection I may read now.
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<DbSnapshotList> {
        self.live(&ctx, &input.conn_id)?;
        let mut rows = with_store(&self.0, &ctx, |store, user| {
            store.db_snapshots(user).map_err(store_failed)
        })
        .await?;
        let kept = rows.len() as u32;
        rows.sort_by(|(a, x), (b, y)| (y.taken_at, b).cmp(&(x.taken_at, a)));
        let mut readable: BTreeMap<String, bool> = BTreeMap::new();
        let mut snapshots = Vec::new();
        for (id, row) in rows {
            let may = match readable.get(&row.profile_id) {
                Some(may) => *may,
                None => {
                    let may = may_read(&self.0, &ctx, &row.profile_id).await?;
                    readable.insert(row.profile_id.clone(), may);
                    may
                }
            };
            if may {
                snapshots.push(info(id, row));
            }
        }
        Ok(DbSnapshotList {
            snapshots,
            kept,
            max: MAX_SNAPSHOTS as u32,
        })
    }

    /// Renames one of my snapshots.
    #[rpc::mutation(perm = "db.read", risk = Risk::Write)]
    async fn rename(&self, ctx: Ctx, input: DbSnapshotRenameInput) -> ToolResult<DbSnapshotInfo> {
        self.live(&ctx, &input.conn_id)?;
        let name = check_name(&input.name)?;
        mine(&self.0, &ctx, &input.id).await?;
        self.note(&ctx, &input.id);
        Ok(with_store(&self.0, &ctx, move |store, user| {
            let row = store
                .rename_db_snapshot(user, &input.id, &name)
                .map_err(store_failed)?
                .ok_or_else(not_found)?;
            Ok(info(input.id, row))
        })
        .await?)
    }

    /// Deletes one of my snapshots.
    #[rpc::mutation(perm = "db.read", risk = Risk::Write)]
    async fn delete(&self, ctx: Ctx, input: DbSnapshotIdInput) -> ToolResult<Empty> {
        self.live(&ctx, &input.conn_id)?;
        mine(&self.0, &ctx, &input.id).await?;
        self.note(&ctx, &input.id);
        with_store(&self.0, &ctx, move |store, user| {
            if store
                .delete_db_snapshot(user, &input.id)
                .map_err(store_failed)?
            {
                Ok(())
            } else {
                Err(not_found())
            }
        })
        .await?;
        Ok(Empty {})
    }
}
