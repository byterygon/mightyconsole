//! The drift report (DOC-30 §3.17.9): where an API's answers differed from the current version
//! of its spec, counted from everyone's sends. It keeps the endpoint, status, place in the body
//! (as the schema names it), kind, count and first and last time: never a value, never who sent
//! it. Everyone who reads the API sees it; its editors clear it.

use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::Serialize;
use ts_rs::TS;

use super::{ApiConnIdInput, TOOL, blocking, conn, store_error, store_of};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiDriftRow {
    /// The endpoint key (`GET /users/{}`).
    pub endpoint: String,
    pub status: u16,
    /// Where in the body (`$.users[*].email`); empty for the status or the media type.
    pub path: String,
    /// `status`, `mediaType`, `notJson`, `type`, `required`, `enum`, `format`, `extraProperty`,
    /// `schema`.
    pub kind: String,
    /// The JSON type found, for `type` (`null`); the media type found, for `mediaType`.
    pub found: String,
    pub count: u64,
    /// Unix milliseconds.
    pub first: u64,
    pub last: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiDriftOutput {
    /// The spec version counted against; 0 before the first copy.
    pub version: u64,
    /// By endpoint, status and place.
    pub rows: Vec<ApiDriftRow>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiDriftClearOutput {
    pub cleared: u32,
}

/// `api.drift.*`.
pub struct ApiDriftApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.drift")]
impl ApiDriftApi {
    /// The report of the API's current spec version.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: ApiConnIdInput) -> ToolResult<ApiDriftOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        blocking(move || {
            let version = store
                .api_spec(&profile)
                .map_err(store_error)?
                .and_then(|r| r.current)
                .unwrap_or(0);
            let rows = store
                .api_drift(&profile, version)
                .map_err(store_error)?
                .into_iter()
                .map(|r| ApiDriftRow {
                    endpoint: r.endpoint,
                    status: r.status,
                    path: r.path,
                    kind: r.kind,
                    found: r.found,
                    count: r.count,
                    first: r.first,
                    last: r.last,
                })
                .collect();
            Ok(ApiDriftOutput { version, rows })
        })
        .await
        .map_err(Into::into)
    }

    /// Clears the report: the API's editors only.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write)]
    async fn clear(&self, ctx: Ctx, input: ApiConnIdInput) -> ToolResult<ApiDriftClearOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        if !self.0.may_edit_profile(&ctx, TOOL, profile.clone()).await? {
            return Err(ToolError::new(
                ToolErrorKind::Forbidden,
                TOOL,
                "only an editor of the API clears its drift report",
            )
            .into());
        }
        let store = store_of(&self.0)?;
        let cleared =
            blocking(move || store.clear_api_drift(&profile).map_err(store_error)).await?;
        Ok(ApiDriftClearOutput {
            cleared: u32::try_from(cleared).unwrap_or(u32::MAX),
        })
    }
}
