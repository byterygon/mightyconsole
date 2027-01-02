//! My requests and folders (DOC-30 §3.1, §3.5, §3.16): what a person typed, kept on the server
//! for them alone and keyed by their own principal, never by an id from the input. A request
//! stores the values typed, never a copy of the spec. Folders hold requests and other folders, at
//! most [`MAX_DEPTH`] deep, and may carry auth, headers and variables that what they hold
//! inherits ([`inherited`]).
//!
//! The procedures change only the caller's own rows, so they carry `api.read` (DOC-30 §3.10, the
//! completeness exception), and their audit entries name the request, never its content.

use std::collections::BTreeMap;

use ambidex_axum::accounts::StoreError;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use serde_json::Value;

use super::marks::{self, ApiBasis, ApiFit};
use super::variables::Values;
use super::{TOOL, blocking, conn, document_of, store_error, store_of};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult, random_id};
use crate::store::Store;
use crate::store::api_mine::{Items, MineError};

/// How deep folders nest.
pub const MAX_DEPTH: usize = 4;
pub(super) const MAX_NAME: usize = 200;
const MAX_PATH: usize = 2048;
pub(super) const MAX_PARAMS: usize = 500;
const MAX_NOTES: usize = 10_000;
const MAX_TAGS: usize = 20;
const MAX_TAG: usize = 50;
/// The whole call, as the send procedures take it (DOC-30 §3.8.3).
const MAX_TIMEOUT_MS: u64 = 300_000;
/// Redirects followed for one send, at most.
const MAX_REDIRECTS: u32 = 20;
/// The usual methods; a request may have any valid name (`build::check_method_name`).
pub const METHODS: [&str; 7] = ["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiItemKind {
    Request,
    Folder,
}

/// What a request speaks (DOC-41 §10.2, there `kind`). Left out: `http`. Its `method` and `path`
/// stay what goes over the wire. A save tells `graphql` from the body.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiRequestProtocol {
    #[default]
    Http,
    /// `POST /package.Service/Method` at the environment's gRPC address. The body's text is the
    /// message as JSON, the headers are the metadata.
    Grpc,
    Graphql,
    /// A `GET` below the base URL that asks for a WebSocket; `websocket` has the rest.
    Websocket,
}

impl ApiRequestProtocol {
    /// `said`: by the draft, or by the stored request when the draft does not say.
    pub fn of(said: Option<ApiRequestProtocol>, body: Option<&ApiBody>) -> ApiRequestProtocol {
        match (said, body.is_some_and(|b| b.graphql.is_some())) {
            (Some(own @ (ApiRequestProtocol::Grpc | ApiRequestProtocol::Websocket)), _) => own,
            (_, true) => ApiRequestProtocol::Graphql,
            (_, false) => ApiRequestProtocol::Http,
        }
    }

    pub(super) fn is_http(&self) -> bool {
        *self == ApiRequestProtocol::Http
    }
}

/// Where a parameter goes.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum ApiParamIn {
    Path,
    Query,
    Header,
    Cookie,
}

impl ApiParamIn {
    pub fn as_str(self) -> &'static str {
        match self {
            ApiParamIn::Path => "path",
            ApiParamIn::Query => "query",
            ApiParamIn::Header => "header",
            ApiParamIn::Cookie => "cookie",
        }
    }

    pub fn parse(text: &str) -> Option<ApiParamIn> {
        [
            ApiParamIn::Path,
            ApiParamIn::Query,
            ApiParamIn::Header,
            ApiParamIn::Cookie,
        ]
        .into_iter()
        .find(|at| at.as_str() == text)
    }
}

/// A parameter's value as typed. It may hold `{{name}}`, resolved at send.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiParamValue {
    #[serde(rename = "in")]
    pub location: ApiParamIn,
    pub name: String,
    pub value: String,
    /// Sent although the spec no longer has it (DOC-30 §3.5, OQ 9).
    pub send_anyway: bool,
    /// Kept with its value and not sent. A header that is off also leaves out the folders' of its name.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub off: bool,
}

/// A header the spec does not declare, or one a folder adds to what it holds.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiHeaderValue {
    pub name: String,
    pub value: String,
    /// Kept with its value and not sent. A header that is off also leaves out the folders' of its name.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub off: bool,
}

/// A field of a form body.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiFormField {
    pub name: String,
    pub value: String,
    /// A file part of a `multipart/form-data` body; `value` is then not sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub file: Option<ApiFileRef>,
    /// Kept with its value and not sent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub off: bool,
}

/// A file a body sends (DOC-30 OQ 27, OQ 68): the bytes stay on the server under `uploadId`
/// while the request is open; a saved request keeps only the name and size.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiFileRef {
    /// From `api.uploads.finish`; dropped when the request is saved or kept in history.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub upload_id: Option<String>,
    pub file_name: String,
    pub size: u64,
}

/// A GraphQL document and what goes with it (DOC-41 §5.2). It is sent to the environment's
/// GraphQL address, a subscription to its subscription address; without one, to the request's
/// own path.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiGraphql {
    pub query: String,
    /// A JSON object as typed; empty for none.
    pub variables: String,
    /// The operation that runs, when the document has several.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub operation_name: Option<String>,
    /// What `connection_init` of a subscription carries: a JSON object as typed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub init_payload: Option<String>,
}

/// The body as typed, for one media type.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiBody {
    pub media_type: String,
    /// JSON, XML, text: what the editor holds.
    pub text: String,
    /// A form body (`application/x-www-form-urlencoded`, `multipart/form-data` parts).
    pub form: Vec<ApiFormField>,
    /// A binary body: the whole body is this file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub file: Option<ApiFileRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub graphql: Option<ApiGraphql>,
}

impl ApiBody {
    /// The body without its upload ids: what a saved request and history keep.
    pub fn without_uploads(mut self) -> ApiBody {
        let files = self.form.iter_mut().filter_map(|f| f.file.as_mut());
        for f in files.chain(self.file.as_mut()) {
            f.upload_id = None;
        }
        self
    }
}

/// Which credential a request uses: the folder's (then the endpoint's `security`), none, or a
/// security scheme of the spec by name. Never a value (DOC-30 §3.8.4).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ApiAuthChoice {
    #[default]
    Inherit,
    None,
    Scheme {
        scheme: String,
    },
}

/// The HTTP a request is sent with (DOC-40 §6.2). Left out: HTTP/2 when the API picks it in the TLS
/// handshake, else HTTP/1.1.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
pub enum ApiHttpVersion {
    #[serde(rename = "1.1")]
    Http1,
    /// Over `http://` too, without asking the API first.
    #[serde(rename = "2")]
    Http2,
}

/// How one request is sent (DOC-30 §3.8, mockup p-settings). Left out: the defaults.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestSettings {
    /// Follow redirects on the same origin and under the environment's base path; off by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub follow_redirects: Option<bool>,
    /// Redirects followed at most, 1 to 20; 5 when left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub max_redirects: Option<u32>,
    /// Encode the query; off sends it as typed. On by default. The path is always encoded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub encode_url: Option<bool>,
    /// Send the jar's cookies and keep the ones the answer sets; on by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub cookies: Option<bool>,
    /// Headers the server adds that this request goes without: `Content-Type`, `User-Agent`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub leave_out: Option<Vec<String>>,
    /// The HTTP version; the best both sides have when left out. NTLM always uses 1.1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub http_version: Option<ApiHttpVersion>,
    /// Ask for a compressed answer (`Accept-Encoding`); off by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub accept_compressed: Option<bool>,
    /// Open an event stream again when it drops (DOC-41 §4): a `GET` without scripts, to an
    /// environment that is not protected; off by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub reconnect: Option<bool>,
    /// Compress the messages of a gRPC call with gzip; off by default.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub compress_messages: Option<bool>,
}

/// The headers `leaveOut` may name. The rest are the credential's, or HTTP needs them.
const MAY_LEAVE_OUT: [&str; 2] = ["Content-Type", "User-Agent"];

impl ApiRequestSettings {
    pub fn leaves_out(&self, header: &str) -> bool {
        let names = self.leave_out.iter().flatten();
        names.into_iter().any(|n| n.eq_ignore_ascii_case(header))
    }
}

/// A request or a folder as the caller writes it. `id` left out makes a new one.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiItemDraft {
    #[serde(default)]
    #[ts(optional = nullable)]
    pub id: Option<String>,
    pub kind: ApiItemKind,
    pub name: String,
    /// The folder it is in; at the top when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub parent: Option<String>,
    /// The endpoint key it was filled for (`GET /users/{}`); none for a request outside the spec.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub endpoint: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub method: Option<String>,
    /// The path template of its endpoint, or the path typed for a request outside the spec.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub path: Option<String>,
    pub params: Vec<ApiParamValue>,
    pub headers: Vec<ApiHeaderValue>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub body: Option<ApiBody>,
    pub auth: ApiAuthChoice,
    /// The request's own variables, or a folder's, inherited by what it holds. Not secret: stored in plain text.
    pub variables: Values,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub timeout_ms: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub settings: Option<ApiRequestSettings>,
    /// After-response rules: set my variables, assert (DOC-30 §3.16). A folder's run for what it
    /// holds, before the request's own.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub after: Option<Vec<super::rules::ApiAfterRule>>,
    /// JavaScript before and after the send (DOC-39). A folder's run for what it holds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub scripts: Option<super::scripts::ApiScripts>,
    /// My own words about it, plain text. Never sent, and never in a sample.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub notes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub tags: Option<Vec<String>>,
    /// It was copied from a sample, which another person wrote: the vault references in it are
    /// asked about at the first send (DOC-40 §5). Kept once set.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub from_sample: Option<bool>,
    /// The WSDL operation it was made from (DOC-41 §6). Kept once set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub wsdl: Option<super::wsdl::ApiWsdlOrigin>,
    /// Left out: as it is stored. Unless it is `grpc` or `websocket`, the body decides.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub protocol: Option<ApiRequestProtocol>,
    /// Of a WebSocket request. Left out: as it is stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub websocket: Option<super::websocket::ApiWebsocket>,
}

/// A request or folder as kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiItem {
    pub id: String,
    pub kind: ApiItemKind,
    pub name: String,
    #[serde(default, skip_serializing_if = "ApiRequestProtocol::is_http")]
    #[ts(optional, as = "Option<ApiRequestProtocol>")]
    pub protocol: ApiRequestProtocol,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parent: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub endpoint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub method: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    #[serde(default)]
    pub params: Vec<ApiParamValue>,
    #[serde(default)]
    pub headers: Vec<ApiHeaderValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub body: Option<ApiBody>,
    #[serde(default)]
    pub auth: ApiAuthChoice,
    #[serde(default)]
    pub variables: Values,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub timeout_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub settings: Option<ApiRequestSettings>,
    #[serde(default)]
    pub after: Vec<super::rules::ApiAfterRule>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scripts: Option<super::scripts::ApiScripts>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub notes: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub tags: Vec<String>,
    /// It was copied from a sample, which another person wrote: the vault references in it are
    /// asked about at the first send (DOC-40 §5). Kept once set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub from_sample: Option<bool>,
    /// The WSDL operation it was made from (DOC-41 §6). Kept once set.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub wsdl: Option<super::wsdl::ApiWsdlOrigin>,
    /// Of a WebSocket request.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub websocket: Option<super::websocket::ApiWebsocket>,
    /// Its place in its folder once ordered by hand ([`in_order`]); the server's, not a save's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub position: Option<u32>,
    /// The types it was saved against, set by the server (DOC-30 §3.5).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub basis: Option<ApiBasis>,
    /// Changes at every save: a save naming another refuses (another tab saved first).
    pub etag: String,
    /// Unix ms.
    pub created_at: u64,
    pub updated_at: u64,
}

/// What a folder above a request gives it (DOC-30 §3.16): the nearest auth that is not
/// Inherit, the headers of every folder (the nearer and the request's own win by name), and the
/// folders' variables (the nearer wins). `auth` Inherit here means the endpoint's `security`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiInherited {
    pub auth: ApiAuthChoice,
    /// The folder `auth` comes from.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub auth_from: Option<String>,
    pub headers: Vec<ApiHeaderValue>,
    pub variables: Values,
    /// The folder each of `variables` comes from.
    pub variables_from: BTreeMap<String, String>,
}

/// One of my requests or folders in a list: no values.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiItemSummary {
    pub id: String,
    pub kind: ApiItemKind,
    pub name: String,
    #[serde(skip_serializing_if = "ApiRequestProtocol::is_http")]
    #[ts(optional, as = "Option<ApiRequestProtocol>")]
    pub protocol: ApiRequestProtocol,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub parent: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub tags: Vec<String>,
    /// Its place in its folder; without one it comes after those that have one, by name.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub position: Option<u32>,
    /// Its own scripts are on, so they run around a send of it, or of each request in the folder.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub scripts: bool,
    pub updated_at: u64,
    /// How it fits the current spec, or the current schema of its protocol.
    pub fit: ApiFit,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestsListOutput {
    pub items: Vec<ApiItemSummary>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestDetail {
    pub request: ApiItem,
    pub inherited: ApiInherited,
    /// How it fits the current spec, with its marks.
    pub fit: ApiFit,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestIdInput {
    pub conn_id: String,
    pub id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestAttachInput {
    pub conn_id: String,
    pub id: String,
    /// An endpoint key of the current spec.
    pub key: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestSaveInput {
    pub conn_id: String,
    pub request: ApiItemDraft,
    /// The etag the editor read; left out, the save replaces whatever is stored.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub etag: Option<String>,
}

/// A saved request or folder with what the secret detector found in it (DOC-30 §3.17.7).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSaveOutput {
    #[serde(flatten)]
    #[ts(flatten)]
    pub item: ApiItem,
    /// Warnings: values that look like secrets, to move to a secret variable.
    pub findings: Vec<super::detect::ApiFinding>,
}

pub(super) fn mine_error(e: MineError) -> ToolError {
    match e {
        MineError::NotFound(what) => ToolError::not_found(TOOL, "request", what),
        MineError::Conflict(why) | MineError::Full(why) => {
            ToolError::new(ToolErrorKind::Conflict, TOOL, why)
        }
        MineError::Forbidden(why) => ToolError::new(ToolErrorKind::Forbidden, TOOL, why),
        MineError::Invalid { field, message } => ToolError::invalid(TOOL, &field, message),
        MineError::Store(e) => ToolError::new(
            ToolErrorKind::Remote,
            TOOL,
            format!("the request store: {}", e.0),
        ),
    }
}

pub(super) fn invalid(field: &str, message: impl Into<String>) -> MineError {
    MineError::Invalid {
        field: field.to_owned(),
        message: message.into(),
    }
}

pub(super) fn check_text(field: &str, text: &str, max: usize) -> Result<(), MineError> {
    if text.trim().is_empty() || text.chars().count() > max {
        return Err(invalid(field, format!("1 to {max} characters")));
    }
    if text.chars().any(char::is_control) {
        return Err(invalid(field, "no control characters"));
    }
    Ok(())
}

/// A name of a parameter, header or form field: what the target reads, so no control
/// characters. Values may hold anything (a body is text).
fn check_names<'a>(field: &str, names: impl Iterator<Item = &'a str>) -> Result<(), MineError> {
    for name in names {
        check_text(field, name, 256)?;
    }
    Ok(())
}

pub fn decode(id: &str, bytes: &[u8]) -> Result<ApiItem, MineError> {
    serde_json::from_slice(bytes)
        .map_err(|e| MineError::Store(StoreError(format!("request {id}: {e}"))))
}

pub fn encode(item: &ApiItem) -> Result<Vec<u8>, MineError> {
    serde_json::to_vec(item).map_err(|e| MineError::Store(StoreError(e.to_string())))
}

/// Every request and folder of `items`, by id.
pub fn decode_all(items: &Items) -> Result<BTreeMap<String, ApiItem>, MineError> {
    items
        .iter()
        .map(|(id, bytes)| Ok((id.clone(), decode(id, bytes)?)))
        .collect()
}

/// `all` as the lists and files show it: in each folder what was ordered by hand by its place,
/// then the rest by name.
pub fn in_order(all: &BTreeMap<String, ApiItem>) -> Vec<&ApiItem> {
    let mut out: Vec<&ApiItem> = all.values().collect();
    out.sort_by_cached_key(|i| (i.position.unwrap_or(u32::MAX), i.name.to_lowercase()));
    out
}

/// The folders from `item`'s parent to the top, nearest first. A missing parent or a loop ends
/// it.
pub(super) fn ancestors<'a>(
    all: &'a BTreeMap<String, ApiItem>,
    item: &ApiItem,
) -> Vec<&'a ApiItem> {
    let mut out: Vec<&ApiItem> = Vec::new();
    let mut next = item.parent.as_deref();
    while let Some(id) = next {
        let Some(folder) = all.get(id) else { break };
        if folder.id == item.id || out.iter().any(|f| f.id == folder.id) {
            break;
        }
        out.push(folder);
        next = folder.parent.as_deref();
    }
    out
}

/// What the folders above `item` give it.
pub fn inherited(all: &BTreeMap<String, ApiItem>, item: &ApiItem) -> ApiInherited {
    let chain = ancestors(all, item);
    let mut out = ApiInherited::default();
    if let Some(folder) = chain.iter().find(|f| f.auth != ApiAuthChoice::Inherit) {
        out.auth = folder.auth.clone();
        out.auth_from = Some(folder.id.clone());
    }
    // Outermost first, so a nearer folder replaces a header or variable of the same name.
    for folder in chain.iter().rev() {
        for header in &folder.headers {
            out.headers
                .retain(|h| !h.name.eq_ignore_ascii_case(&header.name));
            if !header.off {
                out.headers.push(header.clone());
            }
        }
        for (name, value) in &folder.variables {
            out.variables.insert(name.clone(), value.clone());
            out.variables_from.insert(name.clone(), folder.id.clone());
        }
    }
    out.headers.retain(|h| {
        !item
            .headers
            .iter()
            .any(|o| o.name.eq_ignore_ascii_case(&h.name))
    });
    out
}

/// The after-response rules of the folders above `item`, outermost first: each with its folder
/// and its place there.
pub fn folder_rules(all: &BTreeMap<String, ApiItem>, item: &ApiItem) -> Vec<super::rules::Placed> {
    ancestors(all, item)
        .iter()
        .rev()
        .flat_map(|f| {
            f.after.iter().enumerate().map(|(n, r)| {
                let on = super::rules::ApiRuleOn::Folder;
                (on, Some(f.id.clone()), n as u32, r.clone())
            })
        })
        .collect()
}

/// How deep `folder` is: 1 at the top.
pub(super) fn depth(all: &BTreeMap<String, ApiItem>, folder: &ApiItem) -> usize {
    1 + ancestors(all, folder).len()
}

/// The deepest folder level under `folder` (0 when it holds no folder).
pub(super) fn levels_below(all: &BTreeMap<String, ApiItem>, folder: &str) -> usize {
    all.values()
        .filter(|i| i.kind == ApiItemKind::Folder && i.parent.as_deref() == Some(folder))
        .map(|f| 1 + levels_below(all, &f.id))
        .max()
        .unwrap_or(0)
}

/// Checks a draft on its own: the values it holds for its kind.
pub(super) fn check_draft(draft: &ApiItemDraft) -> Result<(), MineError> {
    check_text("request.name", &draft.name, MAX_NAME)?;
    super::rules::check(draft.after.as_deref().unwrap_or_default())?;
    super::scripts::check(draft.scripts.as_ref())?;
    draft.wsdl.as_ref().map_or(Ok(()), |w| w.check())?;
    if draft.params.len() > MAX_PARAMS || draft.headers.len() > MAX_PARAMS {
        return Err(invalid(
            "request.params",
            format!("at most {MAX_PARAMS} params and {MAX_PARAMS} headers"),
        ));
    }
    check_names(
        "request.params",
        draft.params.iter().map(|p| p.name.as_str()),
    )?;
    check_names(
        "request.headers",
        draft.headers.iter().map(|h| h.name.as_str()),
    )?;
    if let ApiAuthChoice::Scheme { scheme } = &draft.auth {
        check_text("request.auth.scheme", scheme, 128)?;
    }
    super::variables::check(&draft.variables).map_err(|e| invalid("request.variables", e))?;
    if draft
        .notes
        .as_ref()
        .is_some_and(|n| n.chars().count() > MAX_NOTES)
    {
        return Err(invalid(
            "request.notes",
            format!("at most {MAX_NOTES} characters"),
        ));
    }
    let tags = draft.tags.as_deref().unwrap_or_default();
    if tags.len() > MAX_TAGS {
        return Err(invalid("request.tags", format!("at most {MAX_TAGS}")));
    }
    for tag in tags {
        check_text("request.tags", tag, MAX_TAG)?;
    }
    match draft.kind {
        ApiItemKind::Folder => {
            let request_only = draft.endpoint.is_some()
                || draft.method.is_some()
                || draft.path.is_some()
                || !draft.params.is_empty()
                || draft.body.is_some()
                || draft.timeout_ms.is_some()
                || draft.settings.is_some()
                || draft.protocol.is_some_and(|p| !p.is_http())
                || draft.websocket.is_some();
            if request_only {
                return Err(invalid(
                    "request.kind",
                    "a folder holds no endpoint, method, path, params, body, timeout or settings",
                ));
            }
        }
        ApiItemKind::Request => {
            let method = draft.method.as_deref().unwrap_or_default();
            super::build::check_method_name(method).map_err(|e| invalid(&e.field, e.message))?;
            let path = draft.path.as_deref().unwrap_or_default();
            if path.is_empty() || path.len() > MAX_PATH || path.chars().any(char::is_control) {
                return Err(invalid(
                    "request.path",
                    format!("1 to {MAX_PATH} characters, no control characters"),
                ));
            }
            if let Some(key) = &draft.endpoint
                && (key.len() > MAX_PATH + 8 || key.split_once(' ').map(|(m, _)| m) != Some(method))
            {
                return Err(invalid(
                    "request.endpoint",
                    "an endpoint key of the request's method, `GET /users/{}`",
                ));
            }
            if let Some(body) = &draft.body {
                check_text("request.body.mediaType", &body.media_type, 256)?;
                check_names(
                    "request.body.form",
                    body.form.iter().map(|f| f.name.as_str()),
                )?;
            }
            if draft
                .timeout_ms
                .is_some_and(|t| t == 0 || t > MAX_TIMEOUT_MS)
            {
                return Err(invalid(
                    "request.timeoutMs",
                    format!("1 to {MAX_TIMEOUT_MS} ms"),
                ));
            }
            check_settings(draft.settings.as_ref())?;
            if draft.protocol == Some(ApiRequestProtocol::Grpc) {
                check_grpc(draft)?;
            }
            match super::websocket::is_websocket(draft) {
                true => super::websocket::check(draft)?,
                false if draft.websocket.is_some() => {
                    let why = "only a WebSocket request has subprotocols and messages";
                    return Err(invalid("request.websocket", why));
                }
                false => {}
            }
        }
    }
    Ok(())
}

/// What a gRPC request may hold, saved or sent unsaved: a method, metadata, one JSON text.
pub(super) fn check_grpc(draft: &ApiItemDraft) -> Result<(), MineError> {
    if draft.method.as_deref() != Some("POST") {
        return Err(invalid("request.method", "gRPC is sent with POST"));
    }
    let path = draft.path.as_deref().unwrap_or_default();
    let name = |part: &str| {
        let of_a_name = |c: char| c == '_' || c == '.' || c.is_ascii_alphanumeric();
        !part.is_empty() && part.len() <= 1024 && part.chars().all(of_a_name)
    };
    let mut parts = path.split('/');
    let (first, service, method) = (parts.next(), parts.next(), parts.next());
    let whole = first == Some("") && service.is_some_and(name) && method.is_some_and(name);
    if !whole || parts.next().is_some() {
        let why = "`/package.Service/Method`, with no variables in it";
        return Err(invalid("request.path", why));
    }
    if draft.endpoint.is_some() {
        let why = "a gRPC request is of the API's schema, not of an endpoint of its spec";
        return Err(invalid("request.endpoint", why));
    }
    if !draft.params.is_empty() {
        return Err(invalid(
            "request.params",
            "a gRPC request has metadata only",
        ));
    }
    let other = |b: &ApiBody| !b.form.is_empty() || b.file.is_some() || b.graphql.is_some();
    if draft.body.as_ref().is_some_and(other) {
        return Err(invalid("request.body", "a gRPC message is written as JSON"));
    }
    Ok(())
}

/// The settings of a request, saved or sent unsaved.
pub fn check_settings(settings: Option<&ApiRequestSettings>) -> Result<(), MineError> {
    if settings
        .and_then(|s| s.max_redirects)
        .is_some_and(|n| n == 0 || n > MAX_REDIRECTS)
    {
        return Err(invalid(
            "request.settings.maxRedirects",
            format!("1 to {MAX_REDIRECTS}"),
        ));
    }
    let names = settings.and_then(|s| s.leave_out.as_deref());
    let names = names.unwrap_or_default();
    let known = |n: &String| MAY_LEAVE_OUT.iter().any(|m| m.eq_ignore_ascii_case(n));
    if names.len() > MAY_LEAVE_OUT.len() || !names.iter().all(known) {
        return Err(invalid(
            "request.settings.leaveOut",
            format!("only {}", MAY_LEAVE_OUT.join(", ")),
        ));
    }
    Ok(())
}

/// `tags` trimmed, each once whatever its case.
pub(super) fn tidy_tags(tags: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for tag in tags {
        let tag = tag.trim();
        if !out.iter().any(|t| t.to_lowercase() == tag.to_lowercase()) {
            out.push(tag.to_owned());
        }
    }
    out
}

/// An item as a save takes it, without the server's basis, etag and times.
pub(super) fn draft_of(item: &ApiItem) -> ApiItemDraft {
    ApiItemDraft {
        id: Some(item.id.clone()),
        kind: item.kind,
        name: item.name.clone(),
        parent: item.parent.clone(),
        endpoint: item.endpoint.clone(),
        method: item.method.clone(),
        path: item.path.clone(),
        params: item.params.clone(),
        headers: item.headers.clone(),
        body: item.body.clone(),
        auth: item.auth.clone(),
        variables: item.variables.clone(),
        timeout_ms: item.timeout_ms,
        settings: item.settings.clone(),
        after: (!item.after.is_empty()).then(|| item.after.clone()),
        scripts: item.scripts.clone(),
        notes: item.notes.clone(),
        tags: (!item.tags.is_empty()).then(|| item.tags.clone()),
        from_sample: item.from_sample,
        wsdl: item.wsdl.clone(),
        websocket: item.websocket.clone(),
        protocol: Some(item.protocol).filter(|p| !p.is_http()),
    }
}

/// Saves `draft` into `items` (the caller's rows of one API): a new row when it has no id, else
/// the row with its id when `etag` matches. Folders: the parent is a folder of mine, at most
/// [`MAX_DEPTH`] deep, never inside itself.
pub fn save(
    items: &mut Items,
    draft: ApiItemDraft,
    etag: Option<&str>,
    now: u64,
    spec: Option<&Value>,
) -> Result<ApiItem, MineError> {
    let all = decode_all(items)?;
    // Before the check: a page that does not know the field saves it as it was.
    let mut draft = draft;
    let stored = draft.id.as_ref().and_then(|id| all.get(id));
    draft.protocol = draft.protocol.or(stored.map(|s| s.protocol));
    if super::websocket::is_websocket(&draft) {
        let kept = || stored.and_then(|s| s.websocket.clone());
        draft.websocket = draft.websocket.or_else(kept);
    }
    check_draft(&draft)?;
    let before = match &draft.id {
        Some(id) => {
            let stored = all
                .get(id)
                .ok_or_else(|| MineError::NotFound(format!("you have no request {id}")))?;
            if etag.is_some_and(|e| e != stored.etag) {
                return Err(MineError::Conflict(
                    "this request changed since you opened it (another tab saved it): open it again"
                        .into(),
                ));
            }
            if stored.kind != draft.kind {
                return Err(invalid(
                    "request.kind",
                    "a request stays a request, a folder a folder",
                ));
            }
            Some(stored.clone())
        }
        None => None,
    };
    // In another folder it has no place yet.
    let position = before
        .as_ref()
        .filter(|b| b.parent == draft.parent)
        .and_then(|b| b.position);
    let item = ApiItem {
        id: draft.id.clone().unwrap_or_else(random_id),
        kind: draft.kind,
        name: draft.name.trim().to_owned(),
        protocol: ApiRequestProtocol::of(draft.protocol, draft.body.as_ref()),
        parent: draft.parent,
        endpoint: draft.endpoint,
        method: draft.method,
        path: draft.path,
        params: draft.params,
        headers: draft.headers,
        body: draft.body.map(ApiBody::without_uploads),
        auth: draft.auth,
        variables: draft.variables,
        timeout_ms: draft.timeout_ms,
        settings: draft
            .settings
            .filter(|s| *s != ApiRequestSettings::default()),
        after: draft.after.unwrap_or_default(),
        scripts: draft.scripts.filter(|s| !s.is_empty()),
        notes: draft.notes.filter(|n| !n.trim().is_empty()),
        tags: tidy_tags(draft.tags.unwrap_or_default()),
        from_sample: (draft.from_sample == Some(true)
            || before.as_ref().is_some_and(|b| b.from_sample == Some(true)))
        .then_some(true),
        wsdl: draft
            .wsdl
            .or_else(|| before.as_ref().and_then(|b| b.wsdl.clone())),
        websocket: draft
            .websocket
            .map(super::websocket::ApiWebsocket::without_uploads),
        position,
        basis: before.as_ref().and_then(|b| b.basis.clone()),
        etag: random_id(),
        created_at: before.as_ref().map_or(now, |b| b.created_at),
        updated_at: now,
    };
    if let Some(parent) = &item.parent {
        let folder = all
            .get(parent)
            .filter(|f| f.kind == ApiItemKind::Folder)
            .ok_or_else(|| invalid("request.parent", "not one of your folders of this API"))?;
        let mut up = Some(folder);
        while let Some(f) = up {
            if f.id == item.id {
                return Err(invalid(
                    "request.parent",
                    "a folder cannot go inside itself",
                ));
            }
            up = f.parent.as_deref().and_then(|p| all.get(p));
        }
        let at = depth(&all, folder) + 1;
        let below = match item.kind {
            ApiItemKind::Folder => levels_below(&all, &item.id),
            ApiItemKind::Request => 0,
        };
        if item.kind == ApiItemKind::Folder && at + below > MAX_DEPTH {
            return Err(invalid(
                "request.parent",
                format!("folders nest at most {MAX_DEPTH} deep"),
            ));
        }
    }
    let mut item = item;
    if item.kind == ApiItemKind::Request {
        item.basis = marks::basis(spec, &item);
    }
    items.insert(item.id.clone(), encode(&item)?);
    Ok(item)
}

/// Attaches my request `id` to the endpoint `key` of `spec` by hand (DOC-30 §3.5): its method
/// and path become the endpoint's, and each value moves to the parameter of the same name.
pub fn attach(
    items: &mut Items,
    id: &str,
    key: &str,
    spec: Option<&Value>,
    now: u64,
) -> Result<ApiItem, MineError> {
    let spec = spec.ok_or_else(|| invalid("key", "this API has no spec copy yet: sync it"))?;
    let op = super::document::operations(spec)
        .find(|o| o.key == key)
        .ok_or_else(|| invalid("key", format!("the spec has no endpoint {key}")))?;
    let mut item = decode_all(items)?
        .remove(id)
        .ok_or_else(|| MineError::NotFound(format!("you have no request {id}")))?;
    if item.kind != ApiItemKind::Request {
        return Err(invalid("id", "a folder has no endpoint"));
    }
    if item.protocol == ApiRequestProtocol::Grpc {
        let why = "a gRPC request has no endpoint of the spec";
        return Err(invalid("id", why));
    }
    if item.protocol == ApiRequestProtocol::Websocket {
        let why = "a WebSocket request has no endpoint of the spec";
        return Err(invalid("id", why));
    }
    let names = marks::params(spec, &op);
    for p in &mut item.params {
        let here = format!("{}:{}", p.location.as_str(), p.name);
        if names.contains_key(&here) {
            continue;
        }
        let elsewhere = names
            .keys()
            .find(|k| k.split_once(':').map(|(_, n)| n) == Some(p.name.as_str()));
        if let Some(at) = elsewhere.and_then(|k| ApiParamIn::parse(k.split(':').next()?)) {
            p.location = at;
        }
    }
    item.endpoint = Some(op.key.clone());
    item.method = Some(op.method.to_ascii_uppercase());
    item.path = Some(op.path.to_owned());
    item.basis = marks::basis(Some(spec), &item);
    item.etag = random_id();
    item.updated_at = now;
    items.insert(item.id.clone(), encode(&item)?);
    Ok(item)
}

/// The current spec copy of `profile`, `None` before its first sync.
pub(super) fn current_spec(
    store: &Store,
    profile: &str,
) -> Result<Option<std::sync::Arc<Value>>, ToolError> {
    let row = store.api_spec(profile).map_err(store_error)?;
    match row.and_then(|r| r.current) {
        Some(version) => document_of(store, profile, version).map(Some),
        None => Ok(None),
    }
}

/// What requests are matched to: the current spec, and the gRPC schema when one of them needs it.
pub(super) struct Known {
    spec: Option<std::sync::Arc<Value>>,
    grpc: Option<prost_reflect::DescriptorPool>,
}

impl Known {
    /// For `items` of `profile`, on a blocking thread.
    pub fn of<'a>(
        store: &Store,
        profile: &str,
        items: impl IntoIterator<Item = &'a ApiItem>,
    ) -> Result<Known, ToolError> {
        let grpc = ApiRequestProtocol::Grpc;
        let asked = items.into_iter().any(|i| i.protocol == grpc);
        Ok(Known {
            spec: current_spec(store, profile)?,
            grpc: match asked {
                // One that cannot be read is none here: the list has more than gRPC, and a send
                // says what is wrong.
                true => {
                    let current = super::schema::current(store, profile).unwrap_or_else(|_| {
                        // Without the reason, which may repeat the schema's own text.
                        eprintln!(
                            "mightyconsole-server: warning: the kept gRPC schema of the API \
                             {profile} cannot be read: sync it or upload it again"
                        );
                        None
                    });
                    current.map(|(pool, _)| pool)
                }
                false => None,
            },
        })
    }

    pub fn fit(&self, item: &ApiItem) -> ApiFit {
        match item.protocol {
            ApiRequestProtocol::Grpc => super::schema::fit::fit(self.grpc.as_ref(), item),
            ApiRequestProtocol::Http
            | ApiRequestProtocol::Graphql
            | ApiRequestProtocol::Websocket => marks::fit(self.spec.as_deref(), item),
        }
    }
}

fn summary(item: &ApiItem, known: &Known) -> ApiItemSummary {
    ApiItemSummary {
        id: item.id.clone(),
        kind: item.kind,
        name: item.name.clone(),
        // A GraphQL body saved before the field was there says it too.
        protocol: ApiRequestProtocol::of(Some(item.protocol), item.body.as_ref()),
        parent: item.parent.clone(),
        endpoint: item.endpoint.clone(),
        method: item.method.clone(),
        path: item.path.clone(),
        tags: item.tags.clone(),
        position: item.position,
        scripts: item.scripts.as_ref().is_some_and(|s| s.on && !s.is_empty()),
        updated_at: item.updated_at,
        fit: known.fit(item),
    }
}

/// `api.requests.*`: my requests and folders of the API a connection opened.
pub struct ApiRequestsApi(pub std::sync::Arc<Hub>);

#[rpc::router(namespace = "api.requests")]
impl ApiRequestsApi {
    /// My requests and folders of this API, without their values.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn list(
        &self,
        ctx: Ctx,
        input: super::ApiConnIdInput,
    ) -> ToolResult<ApiRequestsListOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let all = decode_all(&store.api_items(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?;
            let known = Known::of(&store, &profile, all.values())?;
            Ok(ApiRequestsListOutput {
                items: in_order(&all)
                    .into_iter()
                    .map(|i| summary(i, &known))
                    .collect(),
            })
        })
        .await?)
    }

    /// One of my requests or folders, with what the folders above it give it.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: ApiRequestIdInput) -> ToolResult<ApiRequestDetail> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let all = decode_all(&store.api_items(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?;
            let request = all.get(&input.id).cloned().ok_or_else(|| {
                mine_error(MineError::NotFound(format!(
                    "you have no request {}",
                    input.id
                )))
            })?;
            let known = Known::of(&store, &profile, [&request])?;
            Ok(ApiRequestDetail {
                inherited: inherited(&all, &request),
                fit: known.fit(&request),
                request,
            })
        })
        .await?)
    }

    /// Saves one of my requests or folders: a new one without `id`.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["request"])]
    async fn save(&self, ctx: Ctx, input: ApiRequestSaveInput) -> ToolResult<ApiSaveOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        let saved = blocking(move || {
            let spec = current_spec(&store, &profile)?;
            store
                .change_api_items(&profile, &user, |items| {
                    save(
                        items,
                        input.request,
                        input.etag.as_deref(),
                        now,
                        spec.as_deref(),
                    )
                })
                .map_err(mine_error)
        })
        .await?;
        self.0
            .audit_notes()
            .add(&ctx, vec![("request", saved.id.clone())]);
        Ok(ApiSaveOutput {
            findings: super::detect::scan(&saved),
            item: saved,
        })
    }

    /// Attaches one of my requests to an endpoint of the current spec by hand: a request moved
    /// or outside the spec (DOC-30 §3.5). Values move by field name.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn attach(&self, ctx: Ctx, input: ApiRequestAttachInput) -> ToolResult<ApiRequestDetail> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        let out = blocking(move || {
            let spec = current_spec(&store, &profile)?;
            let all = store
                .change_api_items(&profile, &user, |items| {
                    attach(items, &input.id, &input.key, spec.as_deref(), now)?;
                    decode_all(items)
                })
                .map_err(mine_error)?;
            let request = all.get(&input.id).cloned().ok_or_else(|| {
                mine_error(MineError::NotFound(format!(
                    "you have no request {}",
                    input.id
                )))
            })?;
            Ok(ApiRequestDetail {
                inherited: inherited(&all, &request),
                fit: marks::fit(spec.as_deref(), &request),
                request,
            })
        })
        .await?;
        self.0
            .audit_notes()
            .add(&ctx, vec![("request", out.request.id.clone())]);
        Ok(out)
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub(crate) fn draft(kind: ApiItemKind, name: &str, parent: Option<&str>) -> ApiItemDraft {
        let request = kind == ApiItemKind::Request;
        ApiItemDraft {
            id: None,
            kind,
            name: name.into(),
            parent: parent.map(Into::into),
            endpoint: request.then(|| "GET /users/{}".into()),
            method: request.then(|| "GET".into()),
            path: request.then(|| "/users/{id}".into()),
            params: Vec::new(),
            headers: Vec::new(),
            body: None,
            auth: ApiAuthChoice::Inherit,
            variables: BTreeMap::new(),
            timeout_ms: None,
            settings: None,
            after: None,
            scripts: None,
            notes: None,
            tags: None,
            from_sample: None,
            wsdl: None,
            websocket: None,
            protocol: None,
        }
    }

    fn header(name: &str, value: &str) -> ApiHeaderValue {
        ApiHeaderValue {
            name: name.into(),
            value: value.into(),
            off: false,
        }
    }

    #[test]
    fn folders_nest_four_deep_and_never_inside_themselves() {
        let mut items = Items::new();
        let mut parent = None;
        let mut ids = Vec::new();
        for n in 0..MAX_DEPTH {
            let f = save(
                &mut items,
                draft(ApiItemKind::Folder, &format!("f{n}"), parent.as_deref()),
                None,
                1,
                None,
            )
            .unwrap();
            parent = Some(f.id.clone());
            ids.push(f.id);
        }
        let fifth = save(
            &mut items,
            draft(ApiItemKind::Folder, "f4", parent.as_deref()),
            None,
            1,
            None,
        );
        assert!(matches!(fifth, Err(MineError::Invalid { .. })), "{fifth:?}");
        // A request may sit in the deepest folder.
        save(
            &mut items,
            draft(ApiItemKind::Request, "r", parent.as_deref()),
            None,
            1,
            None,
        )
        .unwrap();
        // The top folder cannot move under its own child, nor a folder tree past the depth.
        let mut top = draft(ApiItemKind::Folder, "f0", Some(&ids[1]));
        top.id = Some(ids[0].clone());
        assert!(save(&mut items, top, None, 2, None).is_err());
        let g = save(
            &mut items,
            draft(ApiItemKind::Folder, "g", None),
            None,
            1,
            None,
        )
        .unwrap();
        let mut moved = draft(ApiItemKind::Folder, "f1", Some(&g.id));
        moved.id = Some(ids[1].clone());
        let fits = save(&mut items, moved.clone(), None, 2, None).expect("g, f1, f2, f3: 4 deep");
        let h = save(
            &mut items,
            draft(ApiItemKind::Folder, "h", Some(&g.id)),
            None,
            1,
            None,
        )
        .unwrap();
        moved.parent = Some(h.id);
        assert!(
            save(&mut items, moved, Some(&fits.etag), 3, None).is_err(),
            "g, h, f1, f2, f3: 5 deep"
        );
        // A request is never a parent.
        let req = save(
            &mut items,
            draft(ApiItemKind::Request, "q", None),
            None,
            1,
            None,
        )
        .unwrap();
        assert!(
            save(
                &mut items,
                draft(ApiItemKind::Request, "x", Some(&req.id)),
                None,
                1,
                None
            )
            .is_err()
        );
    }

    #[test]
    fn a_save_with_an_old_etag_is_refused() {
        let mut items = Items::new();
        let folder = save(
            &mut items,
            draft(ApiItemKind::Folder, "f", None),
            None,
            1,
            None,
        )
        .unwrap();
        let req = save(
            &mut items,
            draft(ApiItemKind::Request, "r", Some(&folder.id)),
            None,
            1,
            None,
        )
        .unwrap();
        let mut again = draft(ApiItemKind::Request, "r2", Some(&folder.id));
        again.id = Some(req.id.clone());
        let saved = save(&mut items, again.clone(), Some(&req.etag), 5, None).unwrap();
        assert_eq!((saved.created_at, saved.updated_at), (1, 5));
        assert!(matches!(
            save(&mut items, again, Some(&req.etag), 6, None),
            Err(MineError::Conflict(_))
        ));
    }

    #[test]
    fn what_a_request_takes_from_its_folders() {
        let mut items = Items::new();
        let mut outer = draft(ApiItemKind::Folder, "outer", None);
        outer.auth = ApiAuthChoice::Scheme {
            scheme: "bearerAuth".into(),
        };
        outer.headers = vec![header("X-Team", "a"), header("X-Trace", "1")];
        outer.variables = BTreeMap::from([("a".into(), "1".into()), ("b".into(), "1".into())]);
        let outer = save(&mut items, outer, None, 1, None).unwrap();
        let mut inner = draft(ApiItemKind::Folder, "inner", Some(&outer.id));
        inner.headers = vec![header("x-team", "b")];
        inner.variables = BTreeMap::from([("b".into(), "2".into())]);
        let inner = save(&mut items, inner, None, 1, None).unwrap();
        let mut req = draft(ApiItemKind::Request, "r", Some(&inner.id));
        req.headers = vec![header("X-TRACE", "mine")];
        let req = save(&mut items, req, None, 1, None).unwrap();
        let all = decode_all(&items).unwrap();
        let got = inherited(&all, &req);
        assert_eq!(
            got.auth,
            ApiAuthChoice::Scheme {
                scheme: "bearerAuth".into()
            }
        );
        assert_eq!(got.auth_from.as_deref(), Some(outer.id.as_str()));
        assert_eq!(
            got.headers,
            [header("x-team", "b")],
            "the request's own X-Trace wins"
        );
        assert_eq!(
            got.variables,
            BTreeMap::from([("a".into(), "1".into()), ("b".into(), "2".into())])
        );
        assert_eq!(
            got.variables_from,
            BTreeMap::from([
                ("a".into(), outer.id.clone()),
                ("b".into(), inner.id.clone())
            ])
        );
        // A header that is off leaves out the folder's of its name, on the request and on a folder.
        let mut without = req.clone();
        without.headers = vec![header("X-Team", "")];
        without.headers[0].off = true;
        assert_eq!(inherited(&all, &without).headers, [header("X-Trace", "1")]);
        let mut folders = all.clone();
        folders.get_mut(&inner.id).unwrap().headers[0].off = true;
        assert_eq!(inherited(&folders, &req).headers, []);
        // No folder: Inherit, which means the endpoint's security.
        let top = save(
            &mut items,
            draft(ApiItemKind::Request, "t", None),
            None,
            1,
            None,
        )
        .unwrap();
        assert_eq!(
            inherited(&decode_all(&items).unwrap(), &top),
            ApiInherited::default()
        );
    }

    #[test]
    fn drafts_are_checked_for_their_kind() {
        let mut items = Items::new();
        let mut bad = draft(ApiItemKind::Request, "r", None);
        bad.method = Some("TRACE".into());
        assert!(save(&mut items, bad, None, 1, None).is_err());
        let mut bad = draft(ApiItemKind::Request, "r", None);
        bad.endpoint = Some("POST /users/{}".into());
        assert!(
            save(&mut items, bad, None, 1, None).is_err(),
            "the key's method is the request's"
        );
        let mut bad = draft(ApiItemKind::Folder, "f", None);
        bad.method = Some("GET".into());
        assert!(save(&mut items, bad, None, 1, None).is_err());
        let mut own = draft(ApiItemKind::Request, "r", None);
        own.variables.insert("a".into(), serde_json::json!(1));
        let kept = save(&mut items, own, None, 1, None).unwrap();
        assert_eq!(kept.variables["a"], 1, "a request may have its own");
        let mut bad = draft(ApiItemKind::Folder, "f", None);
        bad.variables.insert("1a".into(), "1".into());
        assert!(save(&mut items, bad, None, 1, None).is_err());
        let mut bad = draft(ApiItemKind::Request, "r", None);
        bad.params.push(ApiParamValue {
            location: ApiParamIn::Header,
            name: "X-A\n".into(),
            value: String::new(),
            send_anyway: false,
            off: false,
        });
        assert!(save(&mut items, bad, None, 1, None).is_err());
        let mut bad = draft(ApiItemKind::Request, "r", None);
        bad.timeout_ms = Some(MAX_TIMEOUT_MS + 1);
        assert!(save(&mut items, bad, None, 1, None).is_err());
        // A request outside the spec has no endpoint.
        let mut free = draft(ApiItemKind::Request, "r", None);
        free.endpoint = None;
        free.path = Some("/health".into());
        save(&mut items, free, None, 1, None).unwrap();
    }
}
