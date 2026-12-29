//! History (DOC-30 §3.16, OQ 23): each person's last 200 sends per API, the request as sent with
//! credentials masked, its status, time and size, kept 30 days; the response (its headers, and
//! its body up to 1 MiB) only when the person turned it on (`historyBodies` in my settings), with
//! the send's secrets masked in it too, kept 7 days. Only the person reads, opens or clears them.

use std::sync::Arc;

use ambidex::{Ctx, rpc};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::requests::{ApiHeaderValue, ApiItemDraft, mine_error};
use super::send::ApiCredentialUsed;
use super::{blocking, conn, store_of};
use crate::core::{Hub, ToolResult, random_id};
use crate::store::Store;
use crate::store::api_mine::{MineError, history_id};

const MASK: &str = "•••";

/// A send in my history, as the list shows it.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiHistoryEntry {
    pub id: String,
    /// When it was sent, in Unix milliseconds.
    pub at: u64,
    pub environment: String,
    pub method: String,
    /// The URL sent to, secrets masked.
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub endpoint: Option<String>,
    /// My saved request it was sent from; none when it was not saved.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub request: Option<String>,
    pub status: u16,
    pub reason: String,
    pub total_ms: u64,
    pub bytes_out: u64,
    pub bytes_in: u64,
    pub credential: ApiCredentialUsed,
    /// Whether its response is kept.
    #[serde(default)]
    pub has_response: bool,
    /// How it went, when its answer was an open connection that closed (DOC-41 §3.4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub live: Option<crate::core::live::LiveClosed>,
}

/// A send as kept: the entry, the request to send again, and the exchange with credentials and
/// cookie values masked.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiHistoryDetail {
    pub entry: ApiHistoryEntry,
    /// The request as it was written, its variables not filled.
    pub request: ApiItemDraft,
    pub request_line: String,
    pub request_headers: Vec<ApiHeaderValue>,
    /// What the send's scripts tested, secrets masked.
    #[serde(default)]
    pub tests: Vec<super::scripts::ApiScriptTest>,
    /// The kept response's headers; none when the response is not kept.
    pub response_headers: Vec<ApiHeaderValue>,
    /// The kept response's body, base64; none when it is not kept or was over 1 MiB.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body_base64: Option<String>,
}

/// A cookie header with its values masked: the names stay.
fn mask_cookies(name: &str, value: &str) -> String {
    let pair = |p: &str| match p.split_once('=') {
        Some((n, _)) => format!("{}={MASK}", n.trim()),
        None => p.trim().to_owned(),
    };
    if name.eq_ignore_ascii_case("cookie") {
        value.split(';').map(pair).collect::<Vec<_>>().join("; ")
    } else if name.eq_ignore_ascii_case("set-cookie") {
        // The value only; the attributes stay.
        match value.split_once(';') {
            Some((first, attributes)) => format!("{};{attributes}", pair(first)),
            None => pair(value),
        }
    } else {
        value.to_owned()
    }
}

/// `headers` as history keeps them.
pub fn kept_headers(headers: &[ApiHeaderValue]) -> Vec<ApiHeaderValue> {
    headers
        .iter()
        .map(|h| ApiHeaderValue {
            name: h.name.clone(),
            value: mask_cookies(&h.name, &h.value),
            off: false,
        })
        .collect()
}

/// `body` with every one of `hide` replaced by `•••`, the longest first.
pub fn mask_bytes(body: &[u8], hide: &[String]) -> Vec<u8> {
    let mut out = body.to_vec();
    for secret in hide.iter().filter(|s| !s.is_empty()) {
        let s = secret.as_bytes();
        let mut next = Vec::with_capacity(out.len());
        let mut at = 0;
        while at < out.len() {
            if out[at..].starts_with(s) {
                next.extend_from_slice(MASK.as_bytes());
                at += s.len();
            } else {
                next.push(out[at]);
                at += 1;
            }
        }
        out = next;
    }
    out
}

/// A kept response, as `api_history_responses` holds it.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct KeptResponse {
    headers: Vec<ApiHeaderValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    body_base64: Option<String>,
}

/// Keeps a send in its person's history, with its response (headers, and a body) when given;
/// both already masked. Gives back its id when it was kept. History never fails a send.
pub fn record(
    store: &Store,
    profile: &str,
    user: &str,
    mut detail: ApiHistoryDetail,
    response: Option<(Vec<ApiHeaderValue>, Option<Vec<u8>>)>,
) -> Option<String> {
    let at = detail.entry.at;
    detail.entry.id = history_id(at, &random_id());
    detail.entry.has_response = false;
    detail.response_headers = Vec::new();
    detail.body_base64 = None;
    let row = serde_json::to_vec(&detail).ok()?;
    let response = response.and_then(|(headers, body)| {
        serde_json::to_vec(&KeptResponse {
            headers,
            body_base64: body.map(|b| BASE64.encode(b)),
        })
        .ok()
    });
    store
        .add_api_history(
            profile,
            user,
            &detail.entry.id,
            &row,
            response.as_deref(),
            at,
        )
        .is_ok_and(|(kept, _)| kept)
        .then_some(detail.entry.id)
}

/// Adds to the send `id` how its open connection went; one deleted meanwhile stays deleted.
pub fn ended(
    store: &Store,
    profile: &str,
    user: &str,
    id: &str,
    closed: crate::core::live::LiveClosed,
) {
    let rows = store.api_history(profile, user, now()).unwrap_or_default();
    let row = rows.into_iter().find(|(i, _, _)| i == id);
    let Some(mut detail) = row.and_then(|(_, row, _)| decode(&row).ok()) else {
        return;
    };
    detail.entry.live = Some(closed);
    let Ok(row) = serde_json::to_vec(&detail) else {
        return;
    };
    if store.delete_api_history(profile, user, Some(id)).is_ok() {
        let _ = store.add_api_history(profile, user, id, &row, None, detail.entry.at);
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiHistoryGetInput {
    pub conn_id: String,
    pub id: String,
}

/// One send to delete, or all of mine for the API with no id.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiHistoryDeleteInput {
    pub conn_id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub id: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiHistoryList {
    /// The newest first.
    pub entries: Vec<ApiHistoryEntry>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiHistoryDeleted {
    pub deleted: u32,
}

fn decode(row: &[u8]) -> Result<ApiHistoryDetail, MineError> {
    serde_json::from_slice(row).map_err(|e| {
        MineError::Store(ambidex_axum::accounts::StoreError(format!(
            "API history: {e}"
        )))
    })
}

/// `api.history.*`: my sends to the API a connection opened.
pub struct ApiHistoryApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.history")]
impl ApiHistoryApi {
    /// My sends, the newest first.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: super::ApiConnIdInput) -> ToolResult<ApiHistoryList> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let rows = store
                .api_history(&profile, &user, now())
                .map_err(mine_error)?;
            let entries = rows
                .into_iter()
                .map(|(_, row, has_response)| {
                    let detail = decode(&row)?;
                    let mut entry = detail.entry;
                    entry.request = detail.request.id;
                    entry.has_response = has_response;
                    Ok(entry)
                })
                .collect::<Result<_, MineError>>()
                .map_err(mine_error)?;
            Ok(ApiHistoryList { entries })
        })
        .await?)
    }

    /// One send, with its kept response, to open or send again.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: ApiHistoryGetInput) -> ToolResult<ApiHistoryDetail> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let now = now();
            let found = store
                .api_history(&profile, &user, now)
                .map_err(mine_error)?
                .into_iter()
                .find(|(id, _, _)| *id == input.id)
                .ok_or_else(|| mine_error(MineError::NotFound(format!("no send {}", input.id))))?;
            let mut detail = decode(&found.1).map_err(mine_error)?;
            let response = store
                .api_history_response(&profile, &user, &input.id, now)
                .map_err(mine_error)?
                .and_then(|r| serde_json::from_slice::<KeptResponse>(&r).ok());
            detail.entry.has_response = response.is_some();
            detail.entry.request = detail.request.id.clone();
            if let Some(r) = response {
                detail.response_headers = r.headers;
                detail.body_base64 = r.body_base64;
            }
            Ok(detail)
        })
        .await?)
    }

    /// Deletes one send, or clears my history of the API.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn delete(
        &self,
        ctx: Ctx,
        input: ApiHistoryDeleteInput,
    ) -> ToolResult<ApiHistoryDeleted> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let deleted = store
                .delete_api_history(&profile, &user, input.id.as_deref())
                .map_err(mine_error)?;
            Ok(ApiHistoryDeleted {
                deleted: u32::try_from(deleted).unwrap_or(u32::MAX),
            })
        })
        .await?)
    }
}

fn now() -> u64 {
    u64::try_from(super::cookies::now_ms()).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_kept_body_has_the_sends_secrets_masked() {
        let hide = ["Bearer tok-1".to_owned(), "tok-1".to_owned()];
        assert_eq!(
            mask_bytes(b"{\"auth\":\"Bearer tok-1\",\"t\":\"tok-1\"}", &hide),
            "{\"auth\":\"•••\",\"t\":\"•••\"}".as_bytes()
        );
        assert_eq!(
            mask_bytes(&[0xff, b't', b'o', b'k', b'-', b'1', 0], &hide),
            {
                let mut v = vec![0xff];
                v.extend_from_slice("•••".as_bytes());
                v.push(0);
                v
            }
        );
    }

    #[test]
    fn cookie_values_are_masked_and_their_names_kept() {
        let h = |name: &str, value: &str| ApiHeaderValue {
            name: name.into(),
            value: value.into(),
            off: false,
        };
        let kept = kept_headers(&[
            h("Cookie", "sid=abc; theme=dark"),
            h("set-cookie", "sid=abc; Path=/; HttpOnly"),
            h("Set-Cookie", "x=1"),
            h("Accept", "a=b"),
        ]);
        let values: Vec<&str> = kept.iter().map(|h| h.value.as_str()).collect();
        assert_eq!(
            values,
            [
                "sid=•••; theme=•••",
                "sid=•••; Path=/; HttpOnly",
                "x=•••",
                "a=b"
            ]
        );
    }
}
