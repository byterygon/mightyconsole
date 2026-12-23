//! `db.schema.schemas`, `tables`, `columns` (DOC-33 §4): the schema tree, read on the
//! connection's browser session (opened by `db.connect`, always read only): the schemas with the
//! driver's fixed query, the tables and columns with those of [`super::introspect`].

use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::introspect::{self, DbTableRef};
use super::{DbConnIdInput, DbConnection, TOOL, db_error};
use crate::core::{Hub, ToolResult};

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbTablesInput {
    pub conn_id: String,
    /// `null` lists what the session's search path makes visible.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub schema: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnsInput {
    pub conn_id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub schema: Option<String>,
    pub table: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbTableInfo {
    pub schema: Option<String>,
    pub name: String,
    /// `table`, `view`, `materialized view`, …
    pub kind: String,
    /// PostgreSQL's estimate of its rows; absent for a view, or before the table was analysed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub rows: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnInfo {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
    /// Part of the table's primary key.
    pub primary_key: bool,
    /// The table a foreign key of this column references (the first by name, if several do).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub references: Option<DbTableRef>,
}

/// `db.schema.*`.
pub struct DbSchemaApi(pub Arc<Hub>);

impl DbSchemaApi {
    fn connection(&self, ctx: &Ctx, conn_id: &str) -> ToolResult<Arc<DbConnection>> {
        Ok(self
            .0
            .get::<DbConnection>(&ctx.session().id, TOOL, conn_id)?
            .value)
    }
}

#[rpc::router(namespace = "db.schema")]
impl DbSchemaApi {
    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn schemas(&self, ctx: Ctx, input: DbConnIdInput) -> ToolResult<Vec<String>> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(c.browser.lock().await.schemas().await.map_err(db_error)?)
    }

    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn tables(&self, ctx: Ctx, input: DbTablesInput) -> ToolResult<Vec<DbTableInfo>> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(introspect::tables(&c, input.schema.as_deref()).await?)
    }

    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn columns(&self, ctx: Ctx, input: DbColumnsInput) -> ToolResult<Vec<DbColumnInfo>> {
        let c = self.connection(&ctx, &input.conn_id)?;
        Ok(introspect::columns(&c, input.schema.as_deref(), &input.table).await?)
    }
}
