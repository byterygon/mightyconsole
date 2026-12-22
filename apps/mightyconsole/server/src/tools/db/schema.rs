//! `db.schema.schemas`, `tables`, `columns` (DOC-33 §4): the schema tree, read on the
//! connection's browser session (opened by `db.connect`, always read only) with the driver's fixed
//! introspection queries.

use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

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

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbTableInfo {
    pub schema: Option<String>,
    pub name: String,
    /// The driver's kind: `table`, `view`, `materialized view`, …
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbColumnInfo {
    pub name: String,
    pub type_name: String,
    pub nullable: bool,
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
        let tables = c
            .browser
            .lock()
            .await
            .tables(input.schema.as_deref())
            .await
            .map_err(db_error)?;
        Ok(tables
            .into_iter()
            .map(|t| DbTableInfo {
                schema: t.schema,
                name: t.name,
                kind: t.kind,
            })
            .collect())
    }

    #[rpc::query(perm = "db.read", risk = Risk::Read)]
    async fn columns(&self, ctx: Ctx, input: DbColumnsInput) -> ToolResult<Vec<DbColumnInfo>> {
        let c = self.connection(&ctx, &input.conn_id)?;
        let columns = c
            .browser
            .lock()
            .await
            .columns(input.schema.as_deref(), &input.table)
            .await
            .map_err(db_error)?;
        Ok(columns
            .into_iter()
            .map(|c| DbColumnInfo {
                name: c.name,
                type_name: c.type_name,
                nullable: c.nullable,
            })
            .collect())
    }
}
