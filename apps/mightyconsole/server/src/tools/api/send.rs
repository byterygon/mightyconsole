//! Sending a request (DOC-30 §3.8, §3.9): `api.send.read` for `GET`, `HEAD` and `OPTIONS`
//! (Read, `api.read`), `api.send.write` for `POST`, `PUT`, `PATCH` and `DELETE` (Write,
//! `api.write`), each refusing the other's methods (§3.9.3). The request is the one in the editor,
//! saved or not; the server builds its URL under the active environment's base URL, resolves its
//! variables, adds the credential, and sends it through the API's line.
//!
//! - Every send is audited with identifiers only (§3.9.4): environment, method, endpoint, status,
//!   bytes out and in, whose credential. The input digest covers the redacted input: header
//!   values, cookie values and the body are redacted, method, environment, path and query not.
//! - A Write send to a protected environment needs `protectedConfirmed` (§3.17.2).
//! - Sends draw from a budget of 120 a minute per person ([`crate::authz::limits`]) and at most
//!   [`MAX_IN_FLIGHT`] run at once per person and API.
//! - A body over [`INLINE_BYTES`] comes in parts: the response holds it for
//!   [`HELD_FOR`] and `api.response.read` reads it from an offset.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use ambidex::{Code, Ctx, RpcError, rpc};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;
use url::Url;

use super::auth::{self, Applied, Place};
use super::build::{self, Piece, Refused};
use super::graphql::{self, ApiGraphqlOperation};
use super::prefs::EVERY_ENVIRONMENT;
use super::requests::{
    self, ApiHeaderValue, ApiItem, ApiItemDraft, ApiItemKind, ApiParamIn, ApiRequestProtocol,
    decode_all, mine_error,
};
use super::schemes::{ApiExtraScheme, Prepared};
use super::tokens::{Answer, Failed, Grant, Kind, Login, read};
use super::variables::{self, Answers, ApiAnswer, Around, MyVariables, Values, Variables};
use super::websocket::{self, ApiWebsocket, is_websocket};
use super::{ConnectApiProfile, TOOL, blocking, conn, store_of};
pub(super) use crate::core::mask;
use crate::core::{Hub, MASK, ToolError, ToolErrorKind, ToolResult, random_id};
use crate::secrets::SecretError;

/// The whole call when the request names no time (§3.8.3).
const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
/// Redirects followed when the request names no number.
const DEFAULT_REDIRECTS: u32 = 5;
/// Sends at once per person and API (§3.9.5).
pub const MAX_IN_FLIGHT: usize = 4;
/// A body up to this size comes with the answer; a larger one in parts.
pub const INLINE_BYTES: usize = 1024 * 1024;
/// How long a large body is held for `api.response.read` (§3.8.5).
pub const HELD_FOR: Duration = Duration::from_secs(5 * 60);
/// Bodies held per connection at most; the oldest go first.
const HELD_BYTES: usize = 128 * 1024 * 1024;
/// A typed path in the audit entry, at most (§3.9.4).
pub(super) const AUDIT_PATH_BYTES: usize = 256;
/// The name of a method in the audit: a spec may write anything there.
const AUDIT_AUTH_BYTES: usize = 40;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSendInput {
    pub conn_id: String,
    /// The environment the request goes to (the person's active one).
    pub environment: String,
    /// The request as it is in the editor, saved or not.
    pub request: ApiItemDraft,
    /// The whole call; the request's own, else 30 s; at most 300 s.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub timeout_ms: Option<u64>,
    /// The person confirmed a Write send to a protected environment (§3.17.2).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub protected_confirmed: Option<bool>,
    /// The answers to the `{{?questions}}` of the request (DOC-40 §4.5): one without them is
    /// refused, field `answers`, and says which it asks.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub answers: Option<Answers>,
    /// The vault references of a shared variable or a sample that the person confirms to read with
    /// their login (DOC-40 §5): one without is refused the first time, field
    /// `acceptedReferences`, and says which.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub accepted_references: Option<Vec<String>>,
}

/// Whose credential a send used, never its value.
#[derive(Debug, Clone, Default, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCredentialUsed {
    /// `mine`, `api` or `none`.
    pub whose: String,
    /// The security scheme it was for.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scheme: Option<String>,
    /// The token the server asked for (DOC-30 §3.17.1): "Token from login, refreshed 2 min ago".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub login: Option<ApiLoginUsed>,
}

/// A token from a token endpoint, never its value.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiLoginUsed {
    /// When it was got, in ms since the epoch.
    pub fetched_at: u64,
    /// The token endpoint is plain `http://` (DOC-30 OQ 4).
    pub unencrypted: bool,
    /// The API answered 401: the server logged in again and sent once more.
    pub resent: bool,
}

#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponseBody {
    /// The body (or its first part), base64.
    pub base64: String,
    /// The whole body's size, as received after decompression.
    pub bytes: u64,
    /// The read stopped at the limit (§3.8.5).
    pub cut: bool,
    /// `gzip`, `deflate`, `br` or `zstd` when the server decompressed it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub decoded: Option<String>,
    /// More than the first part: read the rest with `api.response.read` within 5 minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub response_id: Option<String>,
}

/// A redirect the server followed (§3.8.5): what was answered, and where the send went
/// next. Secrets masked.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiFollowed {
    pub status: u16,
    /// The method and URL that answered it.
    pub method: String,
    pub url: String,
    /// The `Location` it gave.
    pub location: String,
    pub total_ms: u64,
}

/// A 3xx answer: where it points, and the path to send to when it may be followed (same origin,
/// under the base path, §3.8.5).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRedirect {
    pub location: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub follow: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTimings {
    /// To the end of the TCP connection or the line's last hop.
    pub connect_ms: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tls_ms: Option<u64>,
    pub first_byte_ms: u64,
    pub total_ms: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTls {
    pub version: String,
    pub cipher: String,
    /// SHA-256 of the server's certificate, hex.
    pub certificate_sha256: String,
    /// How many certificates the server sent.
    pub chain: u32,
}

/// A dynamic value made for the send (§3.17.3).
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiDynamicValue {
    pub name: String,
    pub value: String,
}

/// The raw exchange (§3.16 Timeline): credentials and secret values masked as •••.
#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTimeline {
    /// `GET /v1/users/42?x=1 HTTP/1.1`
    pub request_line: String,
    pub request_headers: Vec<ApiHeaderValue>,
    pub bytes_out: u64,
    /// `HTTP/1.1 200 OK`, `HTTP/2 200 OK`
    pub response_line: String,
    pub timings: ApiTimings,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tls: Option<ApiTls>,
    /// The redirects followed before this exchange, in order.
    pub redirects: Vec<ApiFollowed>,
    /// NTLM's three messages before the answer, masked; none with another method.
    pub handshake: Vec<String>,
    /// The hops of the Reached from line, `ssh bastion`; none when Direct.
    pub hops: Vec<String>,
    pub dynamic: Vec<ApiDynamicValue>,
}

#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSendOutput {
    pub status: u16,
    pub reason: String,
    pub headers: Vec<ApiHeaderValue>,
    pub body: ApiResponseBody,
    /// The URL sent to, secrets masked.
    pub url: String,
    pub environment: String,
    pub credential: ApiCredentialUsed,
    /// Sent over plain `http://` (§3.8.2).
    pub unencrypted: bool,
    /// Headers (or query and cookie params) the person typed that the credential replaced.
    pub replaced: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub redirect: Option<ApiRedirect>,
    /// The cookies the answer set, now in the jar.
    pub cookies_set: Vec<super::cookies::ApiCookie>,
    /// Whether the send is in my history (it is not when my usage is full).
    pub in_history: bool,
    /// The answer against the spec; none for a request outside it (DOC-30 §3.8.5).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub check: Option<super::check::ApiResponseCheck>,
    /// The after-response rules' results: the folders' first, then the request's (§3.16).
    pub rules: Vec<super::rules::ApiRuleResult>,
    /// What the scripts did; none when none ran (DOC-39 §9.1).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub scripts: Option<super::scripts::ApiScriptsRun>,
    /// The answer goes on: the page takes it with `api.live.*`, and `body` is empty (DOC-41 §4).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub live: Option<super::live::ApiLiveOffer>,
    /// How a gRPC call ended; none for one that streams, which says it on its connection
    /// (DOC-41 §8.2). `body` is then the message as JSON.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub grpc: Option<grpc::ApiGrpcAnswer>,
    /// Scripts or rules were set, and do not run for a WebSocket request.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    #[ts(optional, as = "Option<bool>")]
    pub not_run: bool,
    pub timeline: ApiTimeline,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponseReadInput {
    pub conn_id: String,
    pub response_id: String,
    pub offset: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponsePart {
    /// At most 1 MiB from `offset`, base64.
    pub base64: String,
    pub offset: u64,
    pub total: u64,
    pub end: bool,
}

/// A held body: its id, when it was kept, and the bytes.
type HeldBody = (String, Instant, Arc<Vec<u8>>);

/// Large bodies held for `api.response.read`, per connection (§3.8.5).
#[derive(Default)]
pub struct Held(Mutex<VecDeque<HeldBody>>);

impl Held {
    fn sweep(list: &mut VecDeque<HeldBody>) {
        list.retain(|(_, at, _)| at.elapsed() < HELD_FOR);
        while list.iter().map(|(_, _, b)| b.len()).sum::<usize>() > HELD_BYTES {
            list.pop_front();
        }
    }

    pub(super) fn keep(&self, body: Arc<Vec<u8>>) -> String {
        let id = random_id();
        let mut list = self.0.lock().unwrap_or_else(|e| e.into_inner());
        list.push_back((id.clone(), Instant::now(), body));
        Held::sweep(&mut list);
        id
    }

    fn get(&self, id: &str) -> Option<Arc<Vec<u8>>> {
        let mut list = self.0.lock().unwrap_or_else(|e| e.into_inner());
        Held::sweep(&mut list);
        list.iter()
            .find(|(i, _, _)| i == id)
            .map(|(_, _, b)| Arc::clone(b))
    }
}

/// Sends running per (person, API).
static IN_FLIGHT: LazyLock<Mutex<HashMap<(String, String), usize>>> = LazyLock::new(Mutex::default);

/// One send of a person on an API, counted while it lives.
struct Flight((String, String));

impl Flight {
    fn start(user: &str, profile: &str) -> Result<Flight, RpcError<ToolError>> {
        let key = (user.to_owned(), profile.to_owned());
        let mut running = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
        let n = running.entry(key.clone()).or_default();
        if *n >= MAX_IN_FLIGHT {
            let message = format!(
                "{MAX_IN_FLIGHT} of your requests to this API are running: wait for one to end"
            );
            return Err(RpcError::new(Code::ResourceExhausted, message.clone())
                .with_details(ToolError::new(ToolErrorKind::Conflict, TOOL, message))
                .with_retryable(true));
        }
        *n += 1;
        Ok(Flight(key))
    }
}

impl Drop for Flight {
    fn drop(&mut self) {
        let mut running = IN_FLIGHT.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(n) = running.get_mut(&self.0) {
            *n -= 1;
            if *n == 0 {
                running.remove(&self.0);
            }
        }
    }
}

pub(super) fn refused(e: Refused) -> ToolError {
    ToolError::invalid(TOOL, &e.field, e.message).about(e.names)
}

/// Whether `text` holds one of `values`, however often and in whatever way it is percent-encoded.
fn carries(text: &str, values: &[String]) -> bool {
    let plain = |s: &str| s.replace('+', " ");
    let mut text = text.to_owned();
    for _ in 0..5 {
        if values.iter().any(|v| plain(&text).contains(&plain(v))) {
            return true;
        }
        let next = percent_encoding::percent_decode_str(&text)
            .decode_utf8_lossy()
            .into_owned();
        if next == text {
            return false;
        }
        text = next;
    }
    // Encoded more often than any API does: not shown.
    true
}

/// `location` with every secret replaced by •••, also one of `values` (the credentials of the
/// query) that the API spells in its own way.
fn mask_location(location: &str, secrets: &[String], values: &[String]) -> String {
    let shown = mask(location, secrets);
    if !carries(&shown, values) {
        return shown;
    }
    match shown.split_once('?') {
        Some((path, _)) if !carries(path, values) => format!("{path}?{MASK}"),
        _ => MASK.to_owned(),
    }
}

/// What a send needs from the store, read in one blocking call.
pub(super) struct Mine {
    spec: Option<Arc<Value>>,
    items: BTreeMap<String, ApiItem>,
    prefs: super::prefs::Prefs,
    /// My credentials for the environment, by scheme.
    schemes: BTreeMap<String, String>,
    /// My client certificate and its key for the environment, as PEM.
    certificate: Option<String>,
    /// The secrets of my own methods, keyed as `schemes`.
    own_schemes: BTreeMap<String, String>,
    /// My variables, the secret ones for the environment too.
    variables: MyVariables,
    /// The other variables; `folders` is each request's.
    around: Around,
    /// The answers to the questions of the request.
    answers: Arc<Answers>,
    /// What was read from the vaults with my login, by reference.
    vaults: Arc<BTreeMap<String, String>>,
    /// Every value read from a vault for this send, the API's too: masked.
    hidden: Vec<String>,
    /// The version `spec` is (0 before the first copy).
    spec_version: u64,
    /// The files the draft names, by upload id: uploaded by this session on this connection.
    files: BTreeMap<String, super::uploads::Ready>,
    /// The API's extra schemes (DOC-30 OQ 66), from its profile.
    pub extra: Vec<super::schemes::ApiExtraScheme>,
    /// What the scripts before the send left; the draft is then [`flat`].
    scripted: Option<super::scripts::Scripted>,
}

fn read_mine(
    store: &crate::store::Store,
    profile: &str,
    user: &str,
    env: &str,
) -> Result<Mine, ToolError> {
    let spec = requests::current_spec(store, profile)?;
    let items =
        decode_all(&store.api_items(profile, user).map_err(mine_error)?).map_err(mine_error)?;
    let prefs = super::prefs::decode(store.api_prefs(profile, user).map_err(mine_error)?)
        .map_err(mine_error)?;
    let vault = store
        .vault()
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.0))?;
    let owner = super::mine_secrets::owner(profile, user);
    let secret_error = |e: SecretError| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string());
    let (mut schemes, mut own_schemes, mut variables) =
        (BTreeMap::new(), BTreeMap::new(), BTreeMap::new());
    let mut certificate = BTreeMap::new();
    let prefix = format!("environments.{env}.");
    for status in vault.status(store, &owner).map_err(secret_error)? {
        let Some(rest) = status.field.strip_prefix(&prefix) else {
            continue;
        };
        let into = match rest.split_once('.') {
            None if rest == "certificate" => (&mut certificate, rest.to_owned()),
            Some(("schemes", name)) => (&mut schemes, name.to_owned()),
            Some(("mySchemes", name)) => (&mut own_schemes, name.to_owned()),
            Some(("variables", name)) => (&mut variables, name.to_owned()),
            _ => continue,
        };
        let value = vault
            .get(store, &owner, &status.field)
            .map_err(secret_error)?
            .and_then(|s| s.as_str().map(str::to_owned));
        if let Some(value) = value {
            into.0.insert(into.1, value);
        }
    }
    let all_apis = store.api_prefs(super::prefs::ALL_APIS, user);
    let all_apis = super::prefs::decode(all_apis.map_err(mine_error)?).map_err(mine_error)?;
    let variables = MyVariables {
        secret: variables,
        environment: prefs.own(env),
        every: prefs.own(EVERY_ENVIRONMENT),
        all_apis: all_apis.own(EVERY_ENVIRONMENT),
    };
    Ok(Mine {
        spec,
        items,
        prefs,
        schemes,
        certificate: certificate.into_values().next(),
        own_schemes,
        variables,
        around: Around::default(),
        answers: Arc::default(),
        vaults: Arc::default(),
        hidden: Vec::new(),
        spec_version: store
            .api_spec(profile)
            .map_err(super::store_error)?
            .and_then(|r| r.current)
            .unwrap_or(0),
        files: BTreeMap::new(),
        extra: Vec::new(),
        scripted: None,
    })
}

impl Mine {
    /// The extra scheme `name`, and whether it is my own. What the API defines goes first, its
    /// extra schemes and then its spec's, so a method of mine never stands in for one of its.
    fn scheme(
        &self,
        name: &str,
        spec: Option<&Value>,
    ) -> Option<(&super::schemes::ApiExtraScheme, bool)> {
        let of =
            |list: &'_ [super::schemes::ApiExtraScheme]| list.iter().position(|s| s.name() == name);
        match of(&self.extra) {
            Some(n) => Some((&self.extra[n], false)),
            None if auth::scheme(spec, name).is_ok() => None,
            None => of(&self.prefs.schemes).map(|n| (&self.prefs.schemes[n], true)),
        }
    }
}

/// The variables a request finds: `given`, mine, `folders` and the shared ones.
fn variables_of(mine: &Mine, given: Values, folders: Values) -> Variables {
    let around = Around {
        folders,
        ..mine.around.clone()
    };
    variables::ordered(given, &mine.variables, &around)
        .answered(Arc::clone(&mine.answers))
        .with_vaults(Arc::clone(&mine.vaults))
}

/// The variables of the folders `item` is in, under its own.
fn folder_variables(mine: &Mine, item: &ApiItem) -> Values {
    let mut out = requests::inherited(&mine.items, item).variables;
    out.extend(item.variables.clone());
    out
}

/// The variables of `draft` once every text it sends was filled in: the questions it asks at send,
/// whether answered or not (DOC-40 §4.5), and the vault references not read yet (§5).
fn used(draft: &ApiItemDraft, mine: &Mine) -> Variables {
    let item = item_of(draft, mine);
    let sent = flat(draft, &item, mine);
    let mut vars = variables_of(mine, Values::new(), folder_variables(mine, &item));
    vars = vars.answered(Arc::default());
    let mut ask = |text: &str| {
        vars.resolve(text);
    };
    sent.params.iter().for_each(|p| ask(&p.value));
    sent.headers.iter().for_each(|h| ask(&h.value));
    ask(sent.path.as_deref().unwrap_or_default());
    match &sent.body {
        Some(b) if b.graphql.is_some() => {
            b.graphql.iter().for_each(|g| {
                ask(&g.query);
                ask(&g.variables);
                ask(g.operation_name.as_deref().unwrap_or_default());
                ask(g.init_payload.as_deref().unwrap_or_default());
            });
        }
        Some(b) if b.file.is_some() => {}
        Some(b) if !b.form.is_empty() => {
            let live = b.form.iter().filter(|f| !f.off && f.file.is_none());
            live.for_each(|f| ask(&f.value));
        }
        Some(b) => ask(&b.text),
        None => {}
    }
    // A message asks its questions when it is sent. What it reads from a vault is read when the
    // connection opens, as for a gRPC call.
    let asks = vars.asks.clone();
    for m in sent.websocket.iter().flat_map(|w| &w.messages) {
        if m.file.is_none() {
            vars.resolve(&m.text);
        }
    }
    vars.asks = asks;
    let scheme = scheme_name(draft, mine);
    if let Some((scheme, own)) = scheme.and_then(|name| mine.scheme(&name, mine.spec.as_deref()))
        && let Ok(settings) = serde_json::to_string(scheme)
    {
        let before = vars.wanted.clone();
        vars.resolve(&settings);
        // The API's method may not name a secret of mine: the build refuses it, nothing is read.
        if !own {
            vars.wanted = before;
        }
    }
    // Another person wrote a sample: what it names is asked about, as a shared variable's is.
    let stored = draft.id.as_deref().and_then(|id| mine.items.get(id));
    if draft.from_sample == Some(true) || stored.is_some_and(|i| i.from_sample == Some(true)) {
        vars.wanted.values_mut().for_each(|shared| *shared = true);
    }
    vars
}

/// Refuses requests with a question `mine` has no answer to, before anything is sent.
fn all_answered<'a>(
    drafts: impl IntoIterator<Item = &'a ApiItemDraft>,
    mine: &Mine,
) -> Result<(), Refused> {
    let mut open: Vec<String> = Vec::new();
    for question in drafts.into_iter().flat_map(|d| used(d, mine).asks) {
        if !mine.answers.contains_key(&question) && !open.contains(&question) {
            open.push(question);
        }
    }
    variables::none_open(&open)
}

/// The scheme `draft` is sent with, if any.
fn scheme_name(draft: &ApiItemDraft, mine: &Mine) -> Option<String> {
    let item = item_of(draft, mine);
    let root = mine.spec.as_deref();
    let op = root
        .and_then(|r| super::marks::matched(r, &item))
        .map(|(op, _)| op);
    let inherited = requests::inherited(&mine.items, &item);
    auth::chosen(&draft.auth, &inherited.auth, root, op.as_ref())
}

/// What the scheme `name` needs when the server asks for its token: it is OAuth 2, or has a login
/// request in `env`. `None`: neither. One token serves every request of the environment, so its
/// settings take the environment's variables, not a folder's or a script's, and no value that is
/// made anew each time.
pub(super) fn token_login(
    name: &str,
    mine: &Mine,
    env: &super::ApiEnvironmentTarget,
) -> Result<Option<Prepared>, Refused> {
    let refused = |message: String| Refused {
        field: "request.auth.scheme".into(),
        message,
        names: Vec::new(),
    };
    let root = mine.spec.as_deref();
    let extra = match mine.scheme(name, root) {
        // My own method never asks another address, and no login of the API's is for it.
        Some((_, true)) => return Ok(None),
        Some((scheme, false)) => Some(scheme),
        None => None,
    };
    let filled = |scheme: &ApiExtraScheme| {
        let mut vars = variables_of(mine, Values::new(), Values::new());
        let filled = scheme.filled(&mut vars, true)?;
        if let Some(question) = vars.asks.first() {
            return Err(refused(format!(
                "{name} asks {question:?} at each send: its token could not be kept"
            )));
        }
        vars.all_found()?;
        match vars.dynamic.first() {
            None => Ok(filled),
            Some((made, _)) => Err(refused(format!(
                "{name} uses {{{{{made}}}}}, which is another value each time: its token could not be kept"
            ))),
        }
    };
    let now = time::OffsetDateTime::now_utc();
    if let Some(login) = env.logins.get(name) {
        // Where the scheme puts a token, read off what it does with one.
        const TOKEN: &str = "TOKEN";
        let placed = match extra {
            Some(scheme) => {
                let one =
                    BTreeMap::from([(format!("{name}.{}", scheme.main_part()), TOKEN.into())]);
                super::schemes::prepare(&filled(scheme)?, &one, &BTreeMap::new(), now)
                    .ok()
                    .and_then(|p| p.applied.place)
            }
            None => {
                let value = Some((TOKEN.to_owned(), auth::Whose::Api));
                auth::apply(name, auth::scheme(root, name)?, value)?.place
            }
        };
        let at = placed.and_then(|(place, value)| {
            let prefix = value.strip_suffix(TOKEN)?.to_owned();
            Some((place, prefix))
        });
        let at = at.ok_or_else(|| {
            refused(format!(
                "{name} does not send a token: a login request is for a Bearer token or an API key"
            ))
        })?;
        let applied = Applied::none(Some(name.to_owned()));
        let got = login.login(name, &base_of(env)?, &mine.schemes, &env.schemes, at)?;
        return Ok(Some(match got {
            None => Prepared::new(applied),
            Some((login, whose)) => Prepared {
                also: login.secrets.clone(),
                login: Some(login),
                ..Prepared::new(Applied { whose, ..applied })
            },
        }));
    }
    match extra.filter(|s| s.oauth2().is_some()) {
        None => Ok(None),
        Some(scheme) => {
            let scheme = filled(scheme)?;
            super::schemes::prepare(&scheme, &mine.schemes, &env.schemes, now).map(Some)
        }
    }
}

/// `secrets` as they appear on the request line too: a path value and a query value are encoded.
/// The longest first, so a secret that holds another is masked whole.
pub(super) fn with_encoded(mut secrets: Vec<String>) -> Vec<String> {
    let encoded: Vec<String> = secrets
        .iter()
        .flat_map(|s| {
            [
                build::encode_segment(s),
                url::form_urlencoded::byte_serialize(s.as_bytes()).collect(),
                build::as_typed(s),
                // In the JSON of an answer, or of a gRPC message.
                serde_json::to_string(s)
                    .map(|j| j[1..j.len() - 1].to_owned())
                    .unwrap_or_default(),
            ]
        })
        .collect();
    secrets.extend(encoded);
    secrets.sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
    secrets.dedup();
    secrets
}

/// The request built, ready to go: what it sends and what the answer reports.
struct Built {
    base: Url,
    url: build::Target,
    headers: Vec<(String, String)>,
    body: Vec<Piece>,
    applied: Applied,
    replaced: Vec<String>,
    secrets: Vec<String>,
    dynamic: Vec<(String, String)>,
    endpoint: String,
    /// The after-response rules: the folders', outermost first, then the request's own.
    rules: Vec<super::rules::Placed>,
    /// Signs the request when it is whole (after the jar's cookies).
    sign: Option<super::signing::Signer>,
    /// OAuth 2: the token is asked for when the request is sent.
    login: Option<Login>,
    /// HTTP Digest: the user and password, answered after the API's 401 challenge.
    digest: Option<(String, String)>,
    /// NTLM: who signs in the connection.
    ntlm: Option<super::ntlm::Ntlm>,
    /// The method of the credential, for the audit: `basic`, `awsSigV4`.
    auth: Option<String>,
    /// The GraphQL parts, filled in: `body` or the query is made of them.
    graphql: Option<graphql::Filled>,
    /// It goes to the GraphQL address the API's editors set.
    at_graphql: bool,
    /// The query parameters that the API's own credential adds.
    api_params: Vec<String>,
    /// The variables it was built with.
    vars: Variables,
}

fn base_of(env: &super::ApiEnvironmentTarget) -> Result<Url, Refused> {
    Url::parse(env.base_url.trim()).map_err(|_| Refused {
        field: "environment".into(),
        message: format!("{} has no usable base URL", env.name),
        names: Vec::new(),
    })
}

/// The draft as a row, with the basis of its stored self (a moved endpoint is found by it).
fn item_of(draft: &ApiItemDraft, mine: &Mine) -> ApiItem {
    let stored = draft.id.as_deref().and_then(|id| mine.items.get(id));
    ApiItem {
        id: draft.id.clone().unwrap_or_default(),
        kind: ApiItemKind::Request,
        name: draft.name.clone(),
        protocol: ApiRequestProtocol::of(draft.protocol, draft.body.as_ref()),
        parent: draft.parent.clone(),
        endpoint: draft.endpoint.clone(),
        method: draft.method.clone(),
        path: draft.path.clone(),
        params: draft.params.clone(),
        headers: draft.headers.clone(),
        body: draft.body.clone(),
        auth: draft.auth.clone(),
        variables: draft.variables.clone(),
        timeout_ms: draft.timeout_ms,
        settings: None,
        websocket: draft.websocket.clone(),
        from_sample: None,
        wsdl: draft
            .wsdl
            .clone()
            .or_else(|| stored.and_then(|s| s.wsdl.clone())),
        after: draft.after.clone().unwrap_or_default(),
        scripts: draft.scripts.clone(),
        notes: None,
        tags: Vec::new(),
        position: None,
        basis: stored.and_then(|s| s.basis.clone()),
        etag: String::new(),
        created_at: 0,
        updated_at: 0,
    }
}

/// The headers of the folders `item` is in. Those that gRPC sets itself were meant for the HTTP
/// requests beside it.
fn folder_headers(item: &ApiItem, mine: &Mine) -> Vec<ApiHeaderValue> {
    let mut headers = requests::inherited(&mine.items, item).headers;
    if item.protocol == ApiRequestProtocol::Grpc {
        headers.retain(|h| !super::grpc::reserved(&h.name));
    }
    headers
}

/// `draft` as scripts get it: only the rows that are sent, the folders' headers among its own,
/// and a header parameter as the header it is.
fn flat(draft: &ApiItemDraft, item: &ApiItem, mine: &Mine) -> ApiItemDraft {
    let root = mine.spec.as_deref();
    let known = root.and_then(|root| {
        let (op, _) = super::marks::matched(root, item)?;
        Some(super::marks::params(root, &op))
    });
    let mut out = draft.clone();
    out.params.retain(|p| {
        let field = format!("{}:{}", p.location.as_str(), p.name);
        !p.off && (p.send_anyway || known.as_ref().is_none_or(|k| k.contains_key(&field)))
    });
    out.params.iter_mut().for_each(|p| p.send_anyway = true);
    let (headers, params): (Vec<_>, Vec<_>) = std::mem::take(&mut out.params)
        .into_iter()
        .partition(|p| p.location == ApiParamIn::Header);
    out.params = params;
    let typed = headers.into_iter().map(|p| ApiHeaderValue {
        name: p.name,
        value: p.value,
        off: false,
    });
    out.headers = typed
        .chain(folder_headers(item, mine))
        .chain(std::mem::take(&mut out.headers))
        .filter(|h| !h.off)
        .collect();
    out
}

/// Builds the request `draft` for the environment `env` of `profile` (§3.7, §3.8.1, §3.8.3,
/// §3.8.4): pure, so every refusal is tested without a network.
fn build_request(
    draft: &ApiItemDraft,
    env: &super::ApiEnvironmentTarget,
    mine: &Mine,
) -> Result<Built, Refused> {
    // An unsaved draft's rules are checked as a saved one's are: a kept name becomes a store key.
    if let Err(crate::store::api_mine::MineError::Invalid { field, message }) =
        super::rules::check(draft.after.as_deref().unwrap_or_default())
            .and_then(|()| requests::check_settings(draft.settings.as_ref()))
            .and_then(|()| super::scripts::check(draft.scripts.as_ref()))
    {
        return Err(Refused {
            field,
            message,
            names: Vec::new(),
        });
    }
    let grpc = grpc::is_grpc(draft);
    let base = match grpc {
        true => {
            grpc::check(draft)?;
            grpc::base(env)?
        }
        false => base_of(env)?,
    };
    let websocket = is_websocket(draft);
    if websocket {
        websocket::check(draft).map_err(|e| {
            let e = mine_error(e);
            Refused {
                field: e.field.unwrap_or_default(),
                message: e.message,
                names: Vec::new(),
            }
        })?;
    }
    let item = item_of(draft, mine);
    let scripted = mine.scripted.clone().unwrap_or_default();
    let root = mine.spec.as_deref();
    let op = root
        .and_then(|r| super::marks::matched(r, &item))
        .map(|(op, _)| op);
    let path = match (&scripted.path, &op) {
        (Some(path), _) => path.clone(),
        (None, Some(op)) => op.path.to_owned(),
        (None, None) => draft.path.clone().unwrap_or_default(),
    };
    // One a script sent elsewhere is not the endpoint's: no check against the spec (DOC-39 §3.5).
    let elsewhere = scripted.path.is_some() || scripted.method.is_some();
    let endpoint = match &op {
        Some(op) if !elsewhere => op.key.clone(),
        _ => clip(&path, AUDIT_PATH_BYTES),
    };
    let inherited = requests::inherited(&mine.items, &item);
    let empty = BTreeMap::new();
    let mut vars = variables_of(mine, scripted.local.clone(), folder_variables(mine, &item));

    vars.secrets_used.clone_from(&scripted.secrets);

    // The parameters, without those the spec no longer has unless ticked (§3.5, OQ 9).
    let spec_params = match (&op, root) {
        (Some(op), Some(root)) => Some(super::marks::params(root, op)),
        _ => None,
    };
    let (mut path_values, mut query, mut headers, mut cookies) =
        (BTreeMap::new(), Vec::new(), Vec::new(), Vec::new());
    for p in draft.params.iter().filter(|p| !p.off) {
        let field = format!("{}:{}", p.location.as_str(), p.name);
        if spec_params
            .as_ref()
            .is_some_and(|s| !s.contains_key(&field) && !p.send_anyway)
        {
            continue;
        }
        let value = vars.resolve(&p.value);
        let at = format!("params.{field}");
        match p.location {
            ApiParamIn::Path => {
                path_values.insert(p.name.clone(), value);
            }
            ApiParamIn::Query => query.push((p.name.clone(), value)),
            ApiParamIn::Header => {
                build::check_header_name(&at, &p.name)?;
                build::check_value(&at, &value)?;
                headers.push((p.name.clone(), value));
            }
            ApiParamIn::Cookie => {
                build::check_value(&at, &value)?;
                if p.name.contains([';', '=', ' ']) {
                    return Err(Refused {
                        field: at,
                        message: "a cookie's name has no ; = or space".into(),
                        names: Vec::new(),
                    });
                }
                cookies.push((p.name.clone(), value));
            }
        }
    }
    let above = match mine.scripted {
        Some(_) => Vec::new(),
        None => folder_headers(&item, mine),
    };
    for (n, h) in above.iter().chain(&draft.headers).enumerate() {
        if h.off {
            continue;
        }
        let at = format!("request.headers.{n}");
        build::check_header_name(&at, &h.name)?;
        let value = vars.resolve(&h.value);
        build::check_value(&at, &value)?;
        headers.push((h.name.clone(), value));
    }
    // GraphQL goes to the address the API's editors set, whatever the request's path is, unless a
    // script sent it elsewhere.
    let is_graphql = draft.body.as_ref().is_some_and(|b| b.graphql.is_some());
    let set = env
        .graphql_url
        .as_deref()
        .filter(|_| is_graphql && scripted.path.is_none());
    let set = match set {
        Some(url) => Some(graphql::address(url).ok_or_else(|| Refused {
            field: "environment".into(),
            message: format!("{} has no usable GraphQL address", env.name),
            names: Vec::new(),
        })?),
        None => None,
    };
    let (path, endpoint) = match &set {
        Some((url, _)) => ("/".to_owned(), clip(url.path(), AUDIT_PATH_BYTES)),
        None => (path, endpoint),
    };
    // Variables in a path the person typed (§3.7, OQ 64); a spec's template has none.
    let path = match &op {
        _ if set.is_some() => path,
        Some(_) if scripted.path.is_none() => path,
        _ => build::fill_path(&path, &mut vars, &mut path_values)?,
    };
    let file = |at: &str, f: &super::requests::ApiFileRef| {
        f.upload_id
            .as_deref()
            .and_then(|id| mine.files.get(id))
            .ok_or_else(|| Refused {
                field: at.to_owned(),
                message: format!(
                    "{} is no longer on the server: choose it again",
                    f.file_name
                ),
                names: Vec::new(),
            })
    };
    let method = scripted.method.as_deref().or(draft.method.as_deref());
    let mut filled = None;
    let body: Option<(Vec<Piece>, String)> = match &draft.body {
        None => None,
        Some(b) if b.graphql.is_some() => {
            let g = b.graphql.as_ref().expect("checked");
            let mut text = |t: &Option<String>| vars.resolve(t.as_deref().unwrap_or_default());
            let (name, init) = (text(&g.operation_name), text(&g.init_payload));
            let parts = graphql::Filled {
                query: vars.resolve(&g.query),
                variables: graphql::object(
                    "request.body.graphql.variables",
                    &vars.resolve(&g.variables),
                )?,
                operation_name: Some(name).filter(|n| !n.is_empty()),
                init: graphql::object("request.body.graphql.initPayload", &init)?,
            };
            if init.len() > build::MAX_BODY {
                return Err(Refused {
                    field: "request.body.graphql.initPayload".into(),
                    message: format!("at most {} KiB", build::MAX_BODY / 1024),
                    names: Vec::new(),
                });
            }
            let body = match method {
                Some("GET") => {
                    let params = parts.params();
                    query.retain(|(q, _)| !params.iter().any(|(p, _)| p == q));
                    query.extend(params);
                    None
                }
                _ => {
                    let sent = parts.body().to_string().into_bytes();
                    Some((vec![Piece::Bytes(sent)], graphql::JSON.to_owned()))
                }
            };
            filled = Some(parts);
            body
        }
        Some(b) if b.file.is_some() => {
            let f = file("request.body.file", b.file.as_ref().expect("checked"))?;
            let media = if b.media_type.trim().is_empty() {
                f.media_type.clone()
            } else {
                b.media_type.clone()
            };
            Some((vec![Piece::File(f.clone())], media))
        }
        Some(b) if !b.form.is_empty() => match build::essence(&b.media_type).as_str() {
            "multipart/form-data" => {
                let mut parts = Vec::new();
                for (n, f) in b.form.iter().enumerate().filter(|(_, f)| !f.off) {
                    parts.push(match &f.file {
                        Some(r) => build::Part::File(
                            f.name.clone(),
                            file(&format!("request.body.form.{n}.file"), r)?,
                        ),
                        None => build::Part::Text(f.name.clone(), vars.resolve(&f.value)),
                    });
                }
                let (pieces, boundary) = build::multipart(&parts);
                Some((pieces, format!("multipart/form-data; boundary={boundary}")))
            }
            _ => {
                let fields: Vec<(String, String)> = b
                    .form
                    .iter()
                    .filter(|f| !f.off)
                    .map(|f| (f.name.clone(), vars.resolve(&f.value)))
                    .collect();
                Some((
                    vec![Piece::Bytes(build::form_urlencoded(&fields))],
                    "application/x-www-form-urlencoded".to_owned(),
                ))
            }
        },
        Some(b) => Some((
            vec![Piece::Bytes(vars.resolve(&b.text).into_bytes())],
            b.media_type.clone(),
        )),
    };
    vars.all_found()?;

    // The credential, added by the server after the rest (§3.8.4).
    let (mut also, mut sign, mut login, mut digest, mut ntlm) =
        (Vec::new(), None, None, None, None);
    let chosen = auth::chosen(&draft.auth, &inherited.auth, root, op.as_ref());
    let extra = chosen.as_deref().and_then(|name| mine.scheme(name, root));
    let own_method = matches!(extra, Some((_, true)));
    let auth_method = chosen.as_deref().map(|name| match &extra {
        Some((scheme, _)) => scheme.kind(),
        None => auth::scheme(root, name).map_or_else(
            |_| String::new(),
            |s| {
                let kind = if s["type"] == "http" {
                    "scheme"
                } else {
                    "type"
                };
                clip(s[kind].as_str().unwrap_or_default(), AUDIT_AUTH_BYTES)
            },
        ),
    });
    let asked = match &chosen {
        Some(name) => token_login(name, mine, env)?,
        None => None,
    };
    let applied = match (chosen, extra) {
        (None, _) => Applied::none(None),
        _ if asked.is_some() => {
            let prepared = asked.expect("checked");
            (also, login) = (prepared.also, prepared.login);
            prepared.applied
        }
        (Some(_), Some((scheme, own))) => {
            let scheme = scheme.filled(&mut vars, !own)?;
            vars.all_found()?;
            // A method of my own never takes a secret of the API's, nor the API's one of my own's.
            let (my, theirs) = match own {
                true => (&mine.own_schemes, &empty),
                false => (&mine.schemes, &env.schemes),
            };
            let now = time::OffsetDateTime::now_utc();
            let prepared = super::schemes::prepare(&scheme, my, theirs, now)?;
            (also, sign, login, digest, ntlm) = (
                prepared.also,
                prepared.sign,
                prepared.login,
                prepared.digest,
                prepared.ntlm,
            );
            prepared.applied
        }
        (Some(name), None) => {
            // Its secrets would be stored under the extra scheme's parts.
            if let Some(extra) = mine
                .extra
                .iter()
                .find(|s| name.starts_with(&format!("{}.", s.name())))
            {
                return Err(Refused {
                    field: "request.auth.scheme".into(),
                    message: format!(
                        "{name} reads as a part of the scheme {}: rename that one",
                        extra.name()
                    ),
                    names: Vec::new(),
                });
            }
            let scheme = auth::scheme(root, &name)?;
            let value = match (mine.schemes.get(&name), env.schemes.get(&name)) {
                (Some(v), _) if !v.is_empty() => Some((v.clone(), auth::Whose::Mine)),
                (_, Some(v)) if !v.is_empty() => Some((v.clone(), auth::Whose::Api)),
                _ => None,
            };
            let applied = auth::apply(&name, scheme, value)?;
            if scheme["type"] == "http"
                && scheme["scheme"]
                    .as_str()
                    .is_some_and(|s| s.eq_ignore_ascii_case("digest"))
            {
                digest = applied
                    .secret
                    .as_deref()
                    .and_then(|v| v.split_once(':'))
                    .map(|(user, password)| (user.to_owned(), password.to_owned()));
                also.extend(digest.as_ref().map(|(_, password)| password.clone()));
            }
            applied
        }
    };
    // What the API's editors or its spec named, not a method of the person's own.
    let places = [
        applied.place.as_ref().map(|(p, _)| p),
        login.as_ref().map(|l: &Login| &l.place),
    ];
    let mut api_params: Vec<String> = places
        .into_iter()
        .flatten()
        .filter_map(|p| match p {
            Place::Query(name) if !own_method => Some(name.clone()),
            _ => None,
        })
        .collect();
    let signs = sign.as_ref().map_or(&[][..], |s| s.query());
    api_params.extend(signs.iter().map(|&name| name.to_owned()));
    let mut replaced = Vec::new();
    match &applied.place {
        Some((Place::Header(name), value)) => {
            let before = headers.len();
            headers.retain(|(h, _)| !h.eq_ignore_ascii_case(name));
            if headers.len() != before {
                replaced.push(name.clone());
            }
            headers.push((name.clone(), value.clone()));
        }
        Some((Place::Query(name), value)) => {
            let before = query.len();
            query.retain(|(q, _)| q != name);
            if query.len() != before {
                replaced.push(format!("query:{name}"));
            }
            query.push((name.clone(), value.clone()));
        }
        Some((Place::Cookie(name), value)) => {
            let before = cookies.len();
            cookies.retain(|(c, _)| c != name);
            if cookies.len() != before {
                replaced.push(format!("cookie:{name}"));
            }
            cookies.push((name.clone(), value.clone()));
        }
        None => {}
    }
    if digest.is_some() || ntlm.is_some() {
        let before = headers.len();
        headers.retain(|(h, _)| !h.eq_ignore_ascii_case("authorization"));
        if headers.len() != before {
            replaced.push("Authorization".into());
        }
    }

    let encode = draft
        .settings
        .as_ref()
        .and_then(|s| s.encode_url)
        .unwrap_or(true);
    // A document is no query as typed.
    let encode = encode || filled.is_some();
    let mut url = build::url(&base, &path, &path_values, &query, encode)?;
    let at_graphql = set.is_some();
    let base = match set {
        Some((address, _)) => {
            url = graphql::retarget(&url, &address);
            address
        }
        None => base,
    };
    if !cookies.is_empty() {
        let jar: Vec<String> = cookies.iter().map(|(n, v)| format!("{n}={v}")).collect();
        match headers
            .iter_mut()
            .find(|(h, _)| h.eq_ignore_ascii_case("cookie"))
        {
            Some((_, typed)) => *typed = format!("{typed}; {}", jar.join("; ")),
            None => headers.push(("Cookie".into(), jar.join("; "))),
        }
    }
    let leaves_out = |h: &str| draft.settings.as_ref().is_some_and(|s| s.leaves_out(h));
    let mut body_pieces = Vec::new();
    if let Some((pieces, media)) = body {
        // What is typed counts to the 1 MiB; files to their own limits (DOC-30 OQ 68).
        let typed: usize = pieces
            .iter()
            .map(|p| match p {
                Piece::Bytes(b) => b.len(),
                Piece::File(_) => 0,
            })
            .sum();
        if typed > build::MAX_BODY {
            return Err(Refused {
                field: "request.body".into(),
                message: format!("at most {} KiB", build::MAX_BODY / 1024),
                names: Vec::new(),
            });
        }
        if !grpc && !media.trim().is_empty() && !leaves_out("Content-Type") {
            headers.retain(|(h, _)| !h.eq_ignore_ascii_case("content-type"));
            build::check_value("request.body.mediaType", &media)?;
            headers.push(("Content-Type".into(), media));
        }
        body_pieces = pieces;
    }
    if !leaves_out("User-Agent")
        && !headers
            .iter()
            .any(|(h, _)| h.eq_ignore_ascii_case("user-agent"))
    {
        headers.push((
            "User-Agent".into(),
            concat!("Mightyconsole/", env!("CARGO_PKG_VERSION")).into(),
        ));
    }
    if filled.is_some()
        && !headers
            .iter()
            .any(|(h, _)| h.eq_ignore_ascii_case("accept"))
    {
        headers.push(("Accept".into(), graphql::ACCEPT.into()));
    }
    let settings = draft.settings.as_ref();
    if !grpc
        && settings.and_then(|s| s.accept_compressed) == Some(true)
        && !headers
            .iter()
            .any(|(h, _)| h.eq_ignore_ascii_case("accept-encoding"))
    {
        headers.push(("Accept-Encoding".into(), super::http::ACCEPTED.into()));
    }
    let mut secrets = vars.secrets_used.clone();
    secrets.extend(mine.hidden.iter().cloned());
    secrets.extend(applied.secret.clone());
    secrets.extend(also);
    if let Some((_, value)) = &applied.place {
        secrets.push(value.clone());
    }
    let secrets = with_encoded(secrets);
    if grpc {
        grpc::check_metadata(&headers)?;
    }
    if websocket {
        let login = login.as_ref().and_then(|l: &Login| match &l.place {
            Place::Header(name) => Some(name),
            _ => None,
        });
        let names = headers.iter().map(|(name, _)| name).chain(login);
        if let Some(name) = names.into_iter().find(|n| websocket::reserved(n)) {
            return Err(Refused {
                field: format!("request.headers.{name}"),
                message: format!("{name} is set by the WebSocket handshake: take it out"),
                names: Vec::new(),
            });
        }
        if ntlm.is_some() {
            return Err(Refused {
                field: "request.auth.scheme".into(),
                message: "NTLM signs in one HTTP connection: a WebSocket takes a sign-in that is \
                          sent as a header, in the query or as a cookie"
                    .into(),
                names: Vec::new(),
            });
        }
    }
    let mut rules = requests::folder_rules(&mine.items, &item);
    rules.extend(
        item.after
            .iter()
            .enumerate()
            .map(|(n, r)| (super::rules::ApiRuleOn::Request, None, n as u32, r.clone())),
    );
    let built = Built {
        base,
        rules,
        sign,
        login,
        digest,
        ntlm,
        auth: auth_method,
        graphql: filled,
        at_graphql,
        api_params,
        url,
        headers,
        body: body_pieces,
        applied,
        replaced,
        secrets,
        vars: vars.probe(),
        dynamic: vars.dynamic,
        endpoint,
    };
    if grpc {
        grpc::check_credential(&built)?;
    }
    Ok(built)
}

pub(super) fn clip(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

/// `host[:port]` of `url`, for the `Host` header.
pub(super) fn host_header(url: &Url) -> String {
    let host = url.host_str().unwrap_or_default();
    match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    }
}

/// The rules' answer: one entry per rule, `{ok, n, v}` or `{ok: false, e}` ([`super::rules`]).
async fn run_rules(rules: &[super::rules::Placed], value: Vec<u8>) -> Vec<Value> {
    use super::rules::{RUN_TIMEOUT, program, program_of};
    // The answer as read (at most 32 MiB) in JSON, escapes and all.
    const MAX_INPUT: usize = 80 * 1024 * 1024;
    let failed = |message: &str| serde_json::json!({ "ok": false, "e": message });
    let all = program(rules.iter().map(|r| &r.3));
    match crate::core::jq::run(TOOL, &all, value.clone(), MAX_INPUT, RUN_TIMEOUT).await {
        Ok(out) if out.stopped.is_none() => out
            .results
            .into_iter()
            .next()
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default(),
        Ok(_) => vec![failed("the rules took more than 2 s or gave more than 1 MiB"); rules.len()],
        // One does not compile or is too slow: each alone, so each says what is wrong with it,
        // until one alone reaches the time limit (the rest are not run: a send waits 4 s at most).
        Err(e) if e.field.as_deref() == Some("jq") => {
            let mut each = Vec::new();
            let mut slow = false;
            for (_, _, _, rule) in rules {
                if slow {
                    each.push(failed("not run: a rule before it took more than 2 s"));
                    continue;
                }
                let alone = std::time::Instant::now();
                let one = crate::core::jq::run(
                    TOOL,
                    &program_of(rule),
                    value.clone(),
                    MAX_INPUT,
                    RUN_TIMEOUT,
                )
                .await;
                each.push(match one {
                    Ok(out) => out
                        .results
                        .into_iter()
                        .next()
                        .and_then(|v| v.as_array().and_then(|a| a.first().cloned()))
                        .unwrap_or_else(|| failed("the rule gave nothing")),
                    Err(e) => failed(&e.message),
                });
                slow = alone.elapsed() >= RUN_TIMEOUT;
            }
            each
        }
        Err(e) => vec![failed(&e.message); rules.len()],
    }
}

/// The request `built`, as hyper sends it: credentials and cookies marked sensitive, a body with
/// files said by its length (`streamed`).
fn request_of(
    method: &str,
    built: &Built,
    bytes_out: u64,
    streamed: bool,
) -> Result<hyper::Request<super::http::SendBody>, ToolError> {
    let mut request = hyper::Request::builder()
        .method(method)
        .uri(built.url.path_query.as_str())
        .header(hyper::header::HOST, host_header(&built.url.base));
    for (name, value) in &built.headers {
        let mut value = hyper::header::HeaderValue::from_str(value).map_err(|_| {
            ToolError::invalid(
                TOOL,
                "request.headers",
                format!("{name}: not a header value"),
            )
        })?;
        if name.eq_ignore_ascii_case("cookie")
            || built
                .secrets
                .iter()
                .any(|s| s == value.to_str().unwrap_or_default())
            || built
                .applied
                .place
                .as_ref()
                .is_some_and(|(p, _)| matches!(p, Place::Header(h) if h.eq_ignore_ascii_case(name)))
        {
            value.set_sensitive(true);
        }
        request = request.header(name.as_str(), value);
    }
    if streamed {
        // Streamed: the length is said, not chunked (many servers refuse chunked multipart).
        request = request.header(hyper::header::CONTENT_LENGTH, bytes_out);
    }
    request
        .body(super::http::body(built.body.clone()))
        .map_err(|e| ToolError::invalid(TOOL, "request", e.to_string()))
}

/// The request as the timeline and history show it: secrets masked.
#[derive(Clone)]
struct Shown {
    url: String,
    line: String,
    headers: Vec<ApiHeaderValue>,
}

impl Shown {
    /// `version`: `HTTP/2`, what the API answered with.
    fn of(method: &str, built: &Built, version: &str) -> Shown {
        let version = match version {
            "HTTP/2" => version,
            _ => "HTTP/1.1",
        };
        let header = |name: &str, value: String| ApiHeaderValue {
            name: name.to_owned(),
            value,
            off: false,
        };
        let mut headers = vec![header("Host", host_header(&built.url.base))];
        headers.extend(
            built
                .headers
                .iter()
                .map(|(name, value)| header(name, mask(value, &built.secrets))),
        );
        Shown {
            url: mask(&built.url.as_string(), &built.secrets),
            line: format!(
                "{method} {} {version}",
                mask(&built.url.path_query, &built.secrets)
            ),
            headers,
        }
    }
}

/// Notes once that the credential took the place of `name`.
fn replaced(list: &mut Vec<String>, name: &str) {
    if !list.iter().any(|n| n == name) {
        list.push(name.to_owned());
    }
}

/// How a GraphQL request goes out.
struct Spoken {
    method: String,
    /// What is said on the WebSocket it asks for.
    subscribe: Option<graphql::socket::Subscribe>,
    /// The address and the body of a `POST` with `api.read` alone.
    only: Option<(Url, Vec<u8>)>,
    /// The parameters of a `GET` that are its document.
    own: Vec<(String, String)>,
}

/// Decides who may send `filled`, whose operation is `operation`, and where (DOC-41 §1, questions
/// 1 and 3; §5.3): a subscription is turned to its address, and to a WebSocket. `moved`: a script
/// sent the request to a path of its own.
fn speak(
    built: &mut Built,
    filled: &graphql::Filled,
    operation: &Result<graphql::Operation, String>,
    (env, moved): (&super::ApiEnvironmentTarget, bool),
    method: &str,
    write: bool,
) -> Result<Spoken, ToolError> {
    let kind = operation.as_ref().ok().map(|o| o.kind);
    let mut out = Spoken {
        method: method.to_owned(),
        subscribe: None,
        only: None,
        own: Vec::new(),
    };
    if kind == Some(ApiGraphqlOperation::Subscription) {
        let set = env.subscription_url.as_deref().filter(|_| !moved);
        // Without an address of its own it is a WebSocket where the queries go.
        let (address, socket) = match set {
            None => (built.url.url(), true),
            Some(set) => {
                built.at_graphql = true;
                graphql::address(set).ok_or_else(|| {
                    let why = format!("{} has no usable subscription address", env.name);
                    ToolError::invalid(TOOL, "environment", why)
                })?
            }
        };
        // Of a GET, the query holds the document.
        let own = graphql::without(&built.url, &filled.params());
        built.url = graphql::retarget(&own, &address);
        built.base = address;
        built.endpoint = clip(built.base.path(), AUDIT_PATH_BYTES);
        built.headers.retain(|(h, _)| {
            let h = h.to_ascii_lowercase();
            h != "content-type" && h != "accept" && !h.starts_with("sec-websocket-")
        });
        let mut header = |name: &str, value: &str| {
            built.headers.push((name.to_owned(), value.to_owned()));
        };
        let payload = filled.body();
        if socket {
            header("Sec-WebSocket-Protocol", graphql::socket::PROTOCOL);
            built.body = Vec::new();
            out.method = "GET".to_owned();
            out.subscribe = Some(graphql::socket::Subscribe {
                init: filled.init.clone(),
                payload,
            });
        } else {
            header("Accept", graphql::ACCEPT_EVENTS);
            header("Content-Type", graphql::JSON);
            built.body = vec![Piece::Bytes(payload.to_string().into_bytes())];
            out.method = "POST".to_owned();
        }
    } else if build::READ_METHODS.contains(&method) {
        let why = match operation {
            _ if method != "GET" => "GraphQL goes by POST, or by GET for a query",
            Ok(o) if o.kind == ApiGraphqlOperation::Query => "",
            Ok(_) => "GET is for queries only: send a mutation with POST",
            Err(why) => why,
        };
        if !why.is_empty() {
            return Err(ToolError::invalid(TOOL, "request.method", why));
        }
        // Any GET below the base URL is a read, set address or not.
        out.own = filled.params();
        return Ok(out);
    }
    if !write {
        let why = match operation {
            Err(why) => why.as_str(),
            Ok(o) if o.kind == ApiGraphqlOperation::Mutation => "it is a mutation",
            Ok(o) if o.two_ways => {
                "a block string holds a \", and an older server ends it there: write it as \"…\""
            }
            Ok(_) if !built.at_graphql => {
                "the API's editors set no GraphQL address for this environment"
            }
            Ok(_) => "",
        };
        if !why.is_empty() {
            return Err(needs_write(why));
        }
        let body = filled.body().to_string().into_bytes();
        out.only = Some((built.base.clone(), body));
    }
    Ok(out)
}

/// A send by `api.send.read` that only `api.send.write` may make.
fn needs_write(why: &str) -> ToolError {
    let message = format!("this GraphQL request needs the permission to write (api.write): {why}");
    ToolError::invalid(TOOL, "request.body.graphql.query", message)
}

/// The field of the error that says a read is a write for this server, before anything left: the
/// screen of a person who may write sends it again as one.
const NEEDS_WRITE_FIELD: &str = "request.needsWrite";

/// The field of the error that says the person has to sign in first: the screen offers it.
pub(super) const SIGN_IN_FIELD: &str = "request.auth.signIn";

/// Puts `token` where `login`'s scheme sends it, in place of one that is there.
fn place_token(built: &mut Built, login: &Login, token: String) {
    let value = login.value(&token);
    match &login.place {
        Place::Header(name) => {
            built.headers.retain(|(h, _)| !h.eq_ignore_ascii_case(name));
            built.headers.push((name.clone(), value.clone()));
        }
        Place::Query(name) => {
            built.url.path_query = build::with_param(&built.url.path_query, name, &value);
        }
        Place::Cookie(name) => {
            let is_cookie = |(h, _): &(String, String)| h.eq_ignore_ascii_case("cookie");
            let typed = built.headers.iter().position(is_cookie);
            let typed = typed.map(|i| built.headers.remove(i).1).unwrap_or_default();
            let mut all: Vec<&str> = typed
                .split(';')
                .map(str::trim)
                .filter(|p| !p.is_empty() && p.split('=').next() != Some(name))
                .collect();
            let own = format!("{name}={value}");
            all.push(&own);
            built.headers.push(("Cookie".into(), all.join("; ")));
        }
    }
    built.applied.place = Some((login.place.clone(), value.clone()));
    let mut secrets = std::mem::take(&mut built.secrets);
    secrets.extend([token, value]);
    built.secrets = with_encoded(secrets);
}

/// Who asks for a token and for what: the send's context, for the request and its audit.
pub(super) struct Asked<'a> {
    pub hub: &'a Arc<Hub>,
    pub ctx: &'a Ctx,
    pub profile: &'a ConnectApiProfile,
    pub profile_id: &'a str,
    pub via: &'a crate::core::route::Via,
    pub target: &'a security_types::TargetRef,
    pub env: &'a super::ApiEnvironmentTarget,
    pub scheme: &'a str,
    pub whose: auth::Whose,
    pub parent: &'a str,
}

impl Asked<'_> {
    /// Another base URL is another place: its token is not reused (OQ 35), nor when the TLS
    /// settings of its host or of the token's changed (DOC-40 §6.1).
    pub fn fingerprint(&self, login: &Login) -> String {
        use sha2::Digest as _;
        let base = self.env.base_url.trim();
        let mut tls = sha2::Sha256::new();
        let refresh = Grant::Refresh(String::new());
        // The token goes to these too.
        let more = [
            &self.env.grpc_url,
            &self.env.graphql_url,
            &self.env.subscription_url,
        ];
        let more: Vec<&str> = more.into_iter().filter_map(|u| u.as_deref()).collect();
        let all = [base, login.url(&Grant::Login), login.url(&refresh)];
        for url in all.into_iter().chain(more.iter().copied()) {
            let Some(host) = super::hosts::https_host(url) else {
                continue;
            };
            let (at, o) = self.profile.tls_of(&host);
            for part in [Some(at), o.ca_pem, o.server_name, o.client_cert_pem] {
                tls.update(format!("{part:?};"));
            }
        }
        let tls = super::signing::hex(&tls.finalize());
        format!("{}:{base}:{}:{tls}", login.fingerprint, more.join(" "))
    }

    /// Posts `form` to the provider's address `url`, reached as the API is, within `left`.
    pub async fn post(
        &self,
        url: &str,
        form: &[(String, String)],
        basic: Option<String>,
        left: Duration,
    ) -> Result<super::http::Exchange, Failed> {
        let body = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(form)
            .finish();
        let mut headers = vec![(
            "Content-Type".to_owned(),
            "application/x-www-form-urlencoded".to_owned(),
        )];
        headers.extend(basic.map(|b| ("Authorization".to_owned(), b)));
        self.exchange("POST", url, &headers, body.into_bytes(), left)
            .await
    }

    async fn exchange(
        &self,
        method: &str,
        url: &str,
        headers: &[(String, String)],
        body: Vec<u8>,
        left: Duration,
    ) -> Result<super::http::Exchange, Failed> {
        let failed = |message: String, code: &str| Failed {
            message,
            code: code.to_owned(),
        };
        let url = Url::parse(url.trim())
            .map_err(|_| failed("the token URL is not an address".into(), "request"))?;
        let tls = match url.scheme() {
            "https" => Some(Arc::new(
                super::client::tls_config(self.profile, &url, None)
                    .map_err(|e| failed(e.message, "tls"))?,
            )),
            _ => None,
        };
        let mut request = hyper::Request::builder()
            .method(method)
            .uri(match url.query() {
                Some(query) => format!("{}?{query}", url.path()),
                None => url.path().to_owned(),
            })
            .header(hyper::header::HOST, host_header(&url));
        let given = |name: &str| headers.iter().any(|(h, _)| h.eq_ignore_ascii_case(name));
        for (name, value) in [
            ("Accept", "application/json"),
            (
                "User-Agent",
                concat!("Mightyconsole/", env!("CARGO_PKG_VERSION")),
            ),
        ] {
            if !given(name) {
                request = request.header(name, value);
            }
        }
        for (name, value) in headers {
            let mut value = hyper::header::HeaderValue::from_str(value).map_err(|_| {
                let message = "the client id or secret cannot go in a header";
                failed(message.into(), "client")
            })?;
            value.set_sensitive(!name.eq_ignore_ascii_case("content-type"));
            request = request.header(name, value);
        }
        let request = request
            .body(super::http::body(vec![Piece::Bytes(body)]))
            .map_err(|e| failed(e.to_string(), "request"))?;
        let connector = super::client::connector(self.profile, self.via.clone());
        super::http::exchange(
            connector,
            tls,
            &url,
            request,
            left,
            super::http::Wire::HTTP1,
        )
        .await
        .map_err(|e| {
            failed(
                format!("the token endpoint: {}", e.message),
                super::tokens::UNREACHABLE,
            )
        })
    }

    /// One request for a token. Each is audited as `api.send.login` (DOC-30 §3.17.1), one that is
    /// given up too, but a device's polls that say to wait.
    pub async fn ask(
        &self,
        login: &Login,
        grant: &Grant,
        left: Duration,
    ) -> Result<Answer, Failed> {
        let url = login.url(grant);
        let mut entry = Entry {
            asked: self,
            fields: vec![
                ("profile", self.profile_id.to_owned()),
                ("environment", self.env.id.clone()),
                ("scheme", self.scheme.to_owned()),
                ("whose", self.whose.as_str().to_owned()),
                ("grant", grant.name(login).to_owned()),
                ("token_origin", origin(url)),
            ],
            error: Some("cancelled".to_owned()),
        };
        // What a failure's text must not show, as an address or a header writes it too.
        let mut secrets = login.secrets.clone();
        let result = match &login.kind {
            Kind::OAuth(oauth) => {
                let (form, basic) = oauth.form(grant);
                // The code and the refresh token are secrets too, should they be echoed.
                match grant {
                    Grant::Refresh(t) | Grant::Device(t) => secrets.push(t.clone()),
                    Grant::Code { code, verifier, .. } => {
                        secrets.extend([code.clone(), verifier.clone()]);
                    }
                    Grant::Login => {}
                }
                secrets.extend(
                    basic
                        .iter()
                        .filter_map(|b| b.strip_prefix("Basic "))
                        .map(str::to_owned),
                );
                secrets = with_encoded(secrets);
                self.post(url, &form, basic, left).await.and_then(|answer| {
                    entry.fields.push(("status", answer.status.to_string()));
                    read(
                        answer.status,
                        &answer.body,
                        super::cookies::now_ms(),
                        &secrets,
                        oauth.settings.use_id_token,
                    )
                })
            }
            Kind::Request(r) => {
                secrets = with_encoded(secrets);
                let sent = self.exchange(&r.method, &r.url, &r.headers, r.body.clone(), left);
                match sent.await {
                    Ok(answer) => {
                        entry.fields.push(("status", answer.status.to_string()));
                        r.read(answer.status, answer.body, super::cookies::now_ms())
                            .await
                    }
                    Err(e) => Err(e),
                }
            }
        };
        // A failed connection names the address, and a login request's path may hold a secret.
        let result = result.map_err(|f| Failed {
            message: secrets
                .iter()
                .filter(|s| !s.is_empty())
                .fold(f.message, |m, s| m.replace(s, "•••")),
            code: f.code,
        });
        entry.error = result.as_ref().err().map(|f| f.code.clone());
        result
    }
}

/// The audit's entry of a request for a token, written when it ends or is given up.
struct Entry<'a> {
    asked: &'a Asked<'a>,
    fields: Vec<(&'static str, String)>,
    error: Option<String>,
}

impl Drop for Entry<'_> {
    fn drop(&mut self) {
        if matches!(
            self.error.as_deref(),
            Some("authorization_pending" | "slow_down")
        ) {
            return;
        }
        let asked = self.asked;
        asked.hub.audit_event(&crate::audit::Event::ApiLogin {
            principal: asked.ctx.principal().clone(),
            target: Some(asked.target.clone()),
            parent: asked.parent.to_owned(),
            fields: std::mem::take(&mut self.fields),
            error: self.error.take(),
        });
    }
}

/// The origin of the address `url`, for the audit and the screen.
pub(super) fn origin(url: &str) -> String {
    Url::parse(url.trim()).map_or_else(|_| String::new(), |u| u.origin().ascii_serialization())
}

/// The token of `login` for a send: held, else asked of its token endpoint ([`Asked::ask`]).
/// `again`: the API answered 401 to the held one.
pub(super) async fn token(
    asked: &Asked<'_>,
    tokens: &super::tokens::Tokens,
    login: &Login,
    again: bool,
    left: Duration,
) -> Result<super::tokens::Got, ToolError> {
    let fetch = |grant: Grant| async move { asked.ask(login, &grant, left).await };
    let fingerprint = asked.fingerprint(login);
    // The wait for the slot, a refresh and a login all count to the send's deadline.
    let got = tokens.get(
        (&asked.env.id, asked.scheme),
        &fingerprint,
        super::cookies::now_ms,
        again,
        login.interactive(),
        fetch,
    );
    match tokio::time::timeout(left, got).await {
        Ok(got) => got.map_err(|f| match f.code.as_str() {
            super::tokens::SIGN_IN => ToolError::invalid(TOOL, SIGN_IN_FIELD, f.message),
            _ => ToolError::new(ToolErrorKind::Remote, TOOL, f.message),
        }),
        Err(_) => Err(ToolError::new(
            ToolErrorKind::Connect,
            TOOL,
            format!(
                "the token endpoint did not answer within the send's {} s",
                left.as_secs()
            ),
        )),
    }
}

/// Refuses requests one of which needs a sign-in the person has not made or an answer they have
/// not given: in a run nobody is there for it (DOC-40 §3.2, §4.5). A `contract` run has no scripts.
pub(super) async fn prepared(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    value: &super::ApiConn,
    environment: &str,
    (requests, contract): (&[ApiItemDraft], bool),
    answers: Arc<Answers>,
    accepted: &[String],
) -> Result<(), ToolError> {
    // A run skips them, so nothing is asked or read for them.
    let sent = requests.iter().filter(|r| !is_websocket(r)).cloned();
    let requests = &sent.collect::<Vec<_>>();
    let mut ready = ready_for(hub, ctx, &value.profile_id, environment).await?;
    ready.mine.answers = answers;
    all_answered(requests, &ready.mine).map_err(refused)?;
    let scripted = |draft: &ApiItemDraft| {
        let item = item_of(draft, &ready.mine);
        !contract && !super::scripts::placed(&ready.profile, &ready.mine.items, &item).is_empty()
    };
    let drafts: Vec<_> = requests.iter().map(|r| (r, scripted(r))).collect();
    ready.values(hub, ctx, value, &drafts, accepted).await?;
    let names: std::collections::BTreeSet<String> = requests
        .iter()
        .filter_map(|r| scheme_name(r, &ready.mine))
        .collect();
    for name in names {
        ready.parts(hub, ctx, value, &name).await?;
        // One that cannot be prepared fails its own send, with the reason.
        let Ok(Some(Prepared {
            login: Some(login), ..
        })) = token_login(&name, &ready.mine, &ready.env)
        else {
            continue;
        };
        if login.interactive() {
            let asked = ready.asked(hub, ctx, &value.profile_id, &name, auth::Whose::Mine);
            let now = super::cookies::now_ms();
            let state = value
                .tokens
                .state(&ready.env.id, &name, &asked.fingerprint(&login));
            if !state.is_some_and(|s| s.usable(now)) {
                let message = format!("{name}: sign in before the run, nobody is asked during it");
                return Err(ToolError::invalid(TOOL, SIGN_IN_FIELD, message));
            }
        }
    }
    Ok(())
}

/// What a reconnect sends, when `input` asks for one. The connection remembers what the person
/// confirmed and for which address: said again, it would confirm an address they never saw.
fn to_reopen(input: &ApiSendInput) -> Option<ApiSendInput> {
    let settings = input.request.settings.as_ref();
    let again = settings.and_then(|s| s.reconnect) == Some(true);
    again.then(|| ApiSendInput {
        accepted_references: None,
        ..input.clone()
    })
}

async fn send(
    hub: &Arc<Hub>,
    uploads: &Arc<super::uploads::Uploads>,
    ctx: &Ctx,
    input: ApiSendInput,
    write: bool,
) -> ToolResult<ApiSendOutput> {
    let value = conn(hub, ctx, &input.conn_id)?.value;
    let mut notes: Vec<(&'static str, String)> = vec![
        ("tool", TOOL.to_owned()),
        ("environment", input.environment.clone()),
    ];
    let conn_id = input.conn_id.clone();
    let again = to_reopen(&input);
    let sent = send_noted(
        hub, uploads, ctx, value, input, write, None, None, &mut notes,
    )
    .await;
    let sent = sent.map(|(mut out, streamed)| {
        if let Some(streamed) = streamed {
            let live = super::live::offer(hub, uploads, ctx, &conn_id, &out, streamed, again);
            if live.refused.is_some() {
                notes.push(("ended", "limit".to_owned()));
            }
            out.live = Some(live);
        }
        out
    });
    hub.audit_notes().add(ctx, notes);
    sent
}

/// What a send and its preview start from: the environment, my settings and secrets.
pub(super) struct Ready {
    pub profile: ConnectApiProfile,
    pub target: security_types::TargetRef,
    pub via: crate::core::route::Via,
    pub env: super::ApiEnvironmentTarget,
    store: Arc<crate::store::Store>,
    user: String,
    pub mine: Mine,
}

impl Ready {
    /// [`vaults::Reading::values`] for `drafts`.
    async fn values(
        &mut self,
        hub: &Arc<Hub>,
        ctx: &Ctx,
        conn: &super::ApiConn,
        drafts: &[(&ApiItemDraft, bool)],
        accepted: &[String],
    ) -> Result<(), ToolError> {
        let target = &self.target;
        let reading = vaults::Reading {
            hub,
            ctx,
            conn,
            target,
        };
        reading
            .values(drafts, &self.env, accepted, &mut self.mine)
            .await
    }

    /// Reads what the parts of the scheme `name` keep in a vault ([`vaults::Reading::parts`]).
    pub async fn parts(
        &mut self,
        hub: &Arc<Hub>,
        ctx: &Ctx,
        conn: &super::ApiConn,
        name: &str,
    ) -> Result<(), ToolError> {
        let target = &self.target;
        let reading = vaults::Reading {
            hub,
            ctx,
            conn,
            target,
        };
        reading.parts(name, &mut self.env, &mut self.mine).await
    }

    pub fn asked<'a>(
        &'a self,
        hub: &'a Arc<Hub>,
        ctx: &'a Ctx,
        profile_id: &'a str,
        scheme: &'a str,
        whose: auth::Whose,
    ) -> Asked<'a> {
        Asked {
            hub,
            ctx,
            profile: &self.profile,
            profile_id,
            via: &self.via,
            target: &self.target,
            env: &self.env,
            scheme,
            whose,
            parent: ctx.correlation_id(),
        }
    }
}

async fn ready(
    hub: &Arc<Hub>,
    uploads: &super::uploads::Uploads,
    ctx: &Ctx,
    conn_id: &str,
    profile_id: &str,
    environment: &str,
    draft: &ApiItemDraft,
) -> ToolResult<Ready> {
    let mut ready = ready_for(hub, ctx, profile_id, environment).await?;
    let named = draft.body.iter().flat_map(|b| {
        b.form
            .iter()
            .filter_map(|f| f.file.as_ref())
            .chain(&b.file)
            .filter_map(|f| f.upload_id.clone())
    });
    for id in named.collect::<Vec<_>>() {
        // One gone is refused by the build, with the field it is in.
        if let Ok(file) = uploads.ready(ctx, conn_id, &id).await {
            ready.mine.files.insert(id, file);
        }
    }
    Ok(ready)
}

/// [`Ready`] without the files of a request.
pub(super) async fn ready_for(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    profile_id: &str,
    environment: &str,
) -> Result<Ready, ToolError> {
    let (profile, target, via) = hub
        .connect_profile_via::<ConnectApiProfile>(ctx, TOOL, profile_id.to_owned())
        .await?;
    let env = profile
        .environments
        .iter()
        .find(|e| e.id == environment)
        .cloned()
        .ok_or_else(|| {
            ToolError::invalid(
                TOOL,
                "environment",
                format!("this API has no environment {environment:?}"),
            )
        })?;
    let store = store_of(hub)?;
    let user = ctx.principal().id.clone();
    let mine = {
        let (store, profile_id, user, env) = (
            Arc::clone(&store),
            profile_id.to_owned(),
            user.clone(),
            env.id.clone(),
        );
        blocking(move || read_mine(&store, &profile_id, &user, &env)).await?
    };
    let mut mine = mine;
    mine.extra = profile.extra_schemes.clone();
    let bases = variables::chain(&profile.environments, &env.id);
    for base in bases.iter().skip(1) {
        mine.around.inherited.under(mine.prefs.own(&base.id));
    }
    mine.around.shared = variables::shared(&profile.environments, &env.id);
    mine.around.api = profile.variables.clone();
    Ok(Ready {
        profile,
        target,
        via,
        env,
        store,
        user,
        mine,
    })
}

/// Where a header the server adds comes from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiHeaderFrom {
    /// A folder the request is in.
    Folder,
    /// The credential chosen on Auth.
    Credential,
    /// The body's media type.
    Body,
    /// The cookie jar.
    Cookies,
    /// Every request has it.
    Server,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiAddedHeader {
    pub name: String,
    /// Secrets masked; none when it is known only once sent (a signature's date).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub value: Option<String>,
    pub from: ApiHeaderFrom,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSendPreviewInput {
    pub conn_id: String,
    pub environment: String,
    pub request: ApiItemDraft,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSendPreview {
    /// The headers a send adds to the request's own, as it would send them now.
    pub added: Vec<ApiAddedHeader>,
}

/// The headers `built` has beside `draft`'s own. `jar`: the cookies the jar adds.
fn added_headers(
    draft: &ApiItemDraft,
    built: &Built,
    jar: &[(String, String)],
) -> Vec<ApiAddedHeader> {
    let same = |a: &str, b: &str| a.eq_ignore_ascii_case(b);
    let row = |name: &str, value: Option<String>, from| ApiAddedHeader {
        name: name.to_owned(),
        value,
        from,
    };
    // The credential's header, whatever way it is made.
    let secret = Some(MASK.to_owned());
    let mut out = Vec::new();
    let mut credential: Vec<String> = Vec::new();
    if built.digest.is_some() || built.ntlm.is_some() {
        credential.push("Authorization".into());
    }
    match built.login.as_ref().map(|l| &l.place) {
        Some(Place::Header(name)) => credential.push(name.clone()),
        Some(Place::Cookie(_)) => credential.push("Cookie".into()),
        _ => {}
    }
    if let Some(name) = built
        .sign
        .as_ref()
        .and_then(|s| s.header(built.body.is_empty()))
    {
        credential.push(name.into());
    }
    match &built.applied.place {
        Some((Place::Header(name), _)) => credential.push(name.clone()),
        Some((Place::Cookie(_), _)) => credential.push("Cookie".into()),
        _ => {}
    }
    for name in &credential {
        out.push(row(name, secret.clone(), ApiHeaderFrom::Credential));
    }
    for (name, masked) in built.sign.iter().flat_map(|s| s.others()) {
        let value = secret.clone().filter(|_| masked);
        out.push(row(name, value, ApiHeaderFrom::Credential));
    }
    let own = |name: &str| {
        draft.headers.iter().any(|h| !h.off && same(&h.name, name))
            || draft
                .params
                .iter()
                .any(|p| p.location == ApiParamIn::Header && !p.off && same(&p.name, name))
    };
    for (name, value) in &built.headers {
        let from = match name.to_ascii_lowercase().as_str() {
            "content-type" if draft.body.is_some() => ApiHeaderFrom::Body,
            // The request's cookie params make it, or the credential above.
            "cookie" => continue,
            _ if own(name) || credential.iter().any(|c| same(c, name)) => continue,
            "user-agent" if value.starts_with("Mightyconsole/") => ApiHeaderFrom::Server,
            "accept-encoding" if value == super::http::ACCEPTED => ApiHeaderFrom::Server,
            _ => ApiHeaderFrom::Folder,
        };
        out.push(row(name, Some(mask(value, &built.secrets)), from));
    }
    if let Some(cookies) = super::cookies::merge(jar, None) {
        let cookies = mask(&cookies, &built.secrets);
        out.push(row("Cookie", Some(cookies), ApiHeaderFrom::Cookies));
    }
    let host = host_header(&built.url.base);
    out.push(row("Host", Some(host), ApiHeaderFrom::Server));
    if draft.body.is_some() && !grpc::is_grpc(draft) {
        // A signature that goes in the body makes it longer.
        let grows = built.sign.as_ref().is_some_and(|s| s.is_in_the_body());
        let length = (!grows).then(|| body_length(&built.body).to_string());
        out.push(row("Content-Length", length, ApiHeaderFrom::Server));
    }
    if is_websocket(draft) {
        for (name, value) in websocket::shown(offered(draft)) {
            out.push(row(name, Some(value), ApiHeaderFrom::Server));
        }
        out.push(row("Sec-WebSocket-Key", None, ApiHeaderFrom::Server));
    }
    out
}

/// The subprotocols a WebSocket request offers.
fn offered(draft: &ApiItemDraft) -> &[String] {
    draft.websocket.as_ref().map_or(&[], |w| &w.subprotocols)
}

fn body_length(body: &[Piece]) -> u64 {
    body.iter()
        .map(|p| match p {
            Piece::Bytes(b) => b.len() as u64,
            Piece::File(f) => f.size,
        })
        .sum()
}

/// Adds `names` to the call's audited `variables_set`.
fn note_variables(notes: &mut Vec<(&'static str, String)>, names: &[String]) {
    if names.is_empty() {
        return;
    }
    let mut all: Vec<String> = Vec::new();
    notes.retain(|(key, value)| {
        let other = *key != "variables_set";
        if !other {
            all.extend(value.split(", ").map(str::to_owned));
        }
        other
    });
    for name in names {
        if !all.contains(name) {
            all.push(name.clone());
        }
    }
    notes.push(("variables_set", all.join(", ")));
}

/// Keeps the variables the scripts changed; gives back why, when they could not be kept.
async fn keep_variables(
    host: &super::scripts::Host<'_>,
    store: &Arc<crate::store::Store>,
    run: Option<&super::runs::RunSend>,
    notes: &mut Vec<(&'static str, String)>,
) -> Option<String> {
    if let Some(run) = run {
        // The run's own until it ends (DOC-39 §5.2).
        run.take(host);
        return None;
    }
    let (names, error) = host.keep(store).await;
    match error {
        None => {
            note_variables(notes, &names);
            None
        }
        Some(e) => Some(format!("{}: not kept: {}", names.join(", "), e.message)),
    }
}

/// The audited counts of the scripts so far; never a script's text or a test's name.
fn note_scripts(
    host: &super::scripts::Host<'_>,
    tally: &crate::core::script::Tally,
    notes: &mut Vec<(&'static str, String)>,
) {
    use crate::core::script::TestOutcome;
    notes.retain(|(key, _)| !["scripts", "tests_failed"].contains(key));
    let failed = tally.tests.iter();
    let failed = failed.filter(|t| t.outcome == TestOutcome::Failed).count();
    notes.push(("scripts", host.ran().to_string()));
    notes.push(("tests_failed", failed.to_string()));
}

/// One send on the connection `value`; `run`: it is one of a run (DOC-39 §5), whose variables,
/// budget and results are the run's own; `reopen`: an event stream is opened again after this
/// event id (DOC-41 §4), which history does not keep. An answer that goes on is given back unread.
#[allow(clippy::too_many_arguments, reason = "the parts of one send")]
pub(super) async fn send_noted(
    hub: &Arc<Hub>,
    uploads: &super::uploads::Uploads,
    ctx: &Ctx,
    value: Arc<super::ApiConn>,
    input: ApiSendInput,
    write: bool,
    run: Option<&super::runs::RunSend>,
    reopen: Option<&str>,
    notes: &mut Vec<(&'static str, String)>,
) -> ToolResult<(ApiSendOutput, Option<super::live::Streamed>)> {
    let profile_id = value.profile_id.clone();
    notes.push(("profile", profile_id.clone()));
    let is_grpc = grpc::is_grpc(&input.request);
    let is_websocket = is_websocket(&input.request);
    let protocol = match (is_grpc, is_websocket) {
        (true, _) => "grpc",
        (_, true) => "websocket",
        _ => "http",
    };
    notes.push(("protocol", protocol.to_owned()));
    // Before the profile is read: a change after it closes an open connection.
    let stamp = hub.profile_stamp(ctx, TOOL, profile_id.clone()).await?;
    let draft = input.request;
    let mut method = draft.method.clone().unwrap_or_default();
    notes.push(("method", clip(&method, build::MAX_METHOD)));
    if draft.kind != ApiItemKind::Request {
        return Err(ToolError::invalid(TOOL, "request.kind", "a folder is not sent").into());
    }
    if is_websocket {
        if let Some(run) = run {
            let why = "a WebSocket stays open: open it by itself";
            run.skip(why);
            return Err(ToolError::new(ToolErrorKind::Conflict, TOOL, why).into());
        }
        // From the moment it connects: opening one may already do something (DOC-41 §1, question 2).
        if !write {
            let why = "a WebSocket request needs the permission to write (api.write)";
            return Err(ToolError::invalid(TOOL, "request.protocol", why).into());
        }
    }
    // A read goes through `api.send.write` too when its scripts are on, since they may write: known
    // once the folders are read (DOC-39 §1, question 6).
    // A GraphQL POST may be a query: known once its document is filled in and read (DOC-41 §1).
    let is_graphql = |draft: &ApiItemDraft, method: &str| {
        method == "POST" && draft.body.as_ref().is_some_and(|b| b.graphql.is_some())
    };
    let late = !write && is_graphql(&draft, &method);
    match write || late {
        true => build::check_method_name(&method),
        false => build::check_method(&method, write),
    }
    .map_err(refused)?;
    let Ready {
        profile,
        target,
        via,
        mut env,
        store,
        user,
        mut mine,
    } = ready(
        hub,
        uploads,
        ctx,
        &input.conn_id,
        &profile_id,
        &input.environment,
        &draft,
    )
    .await?;
    let item = item_of(&draft, &mine);
    // A contract run says only what the API did (DOC-39 §6): no script, and no rule below.
    let contract = run.is_some_and(|r| r.contract);
    let mut placed = match contract {
        true => Vec::new(),
        false => super::scripts::placed(&profile, &mine.items, &item),
    };
    // Scripts and rules read an HTTP answer: none runs for gRPC or a WebSocket, and the answer
    // says so (DOC-41 §3.4, §10.4).
    let no_scripts = is_grpc || is_websocket;
    let mut not_run = no_scripts && !placed.is_empty();
    if no_scripts {
        placed.clear();
    }
    let answers = input.answers.unwrap_or_default();
    variables::check_answers(&answers).map_err(refused)?;
    mine.answers = Arc::new(answers);
    if placed.is_empty() && run.is_none() && !late && !is_websocket {
        build::check_method(&method, write).map_err(refused)?;
    }
    if reopen.is_some() && (env.protected || !placed.is_empty()) {
        let why = "a protected environment, or a request with scripts, is not opened again";
        return Err(ToolError::new(ToolErrorKind::Conflict, TOOL, why).into());
    }
    if let Some(run) = run {
        run.may_send(&env, &method, !placed.is_empty())
            .map_err(|why| ToolError::new(ToolErrorKind::Conflict, TOOL, why))?;
        run.start(&mut mine.variables);
    }
    let (protected, name) = (env.protected, env.name.clone());
    let confirm = |path: &str| {
        let ask = write && protected && run.is_none();
        match ask && input.protected_confirmed != Some(true) {
            true => Err(ToolError::invalid(
                TOOL,
                "protectedConfirmed",
                format!(
                    "{} is protected: confirm sending {} {path} to it",
                    name,
                    draft.method.as_deref().unwrap_or_default(),
                ),
            )),
            false => Ok(()),
        }
    };
    // Before a script runs: it may send, and nothing is sent until every question is answered.
    all_answered([&draft], &mine).map_err(refused)?;
    let accepted = input.accepted_references.unwrap_or_default();
    let reading = vaults::Reading {
        hub,
        ctx,
        conn: &value,
        target: &target,
    };
    reading
        .values(&[(&draft, !placed.is_empty())], &env, &accepted, &mut mine)
        .await?;
    if let Some(name) = scheme_name(&draft, &mine) {
        reading.parts(&name, &mut env, &mut mine).await?;
    }
    let mut scripts = None;
    let mut flight = None;
    // A send of a run always has the scripts' side: its row and variables go through it.
    if !placed.is_empty() || run.is_some() {
        requests::check_settings(draft.settings.as_ref())
            .and_then(|()| super::scripts::check(draft.scripts.as_ref()))
            .map_err(mine_error)?;
        confirm(draft.path.as_deref().unwrap_or_default())?;
        if run.is_none() {
            flight = Some(Flight::start(&user, &profile_id)?);
        }
        let host = super::scripts::Host::new(
            super::scripts::Scene {
                hub,
                ctx,
                profile: &profile,
                profile_id: &profile_id,
                via: &via,
                target: &target,
                env: &env,
                cookies: &value.cookies,
                base: base_of(&env).map_err(refused)?,
                write,
                around: Around {
                    folders: folder_variables(&mine, &item),
                    ..mine.around.clone()
                },
                answers: Arc::clone(&mine.answers),
                vaults: Arc::clone(&mine.vaults),
                location: requests::ancestors(&mine.items, &item)
                    .into_iter()
                    .rev()
                    .map(|f| f.name.clone())
                    .chain([draft.name.clone()])
                    .collect(),
                run,
            },
            mine.variables.clone(),
            &mine.schemes,
        );
        host.hide(mine.own_schemes.values().cloned());
        host.hide(variables::hidden(&mine.answers));
        host.hide(mine.hidden.iter().cloned());
        if let Some(run) = run {
            run.hide(host.hidden());
        }
        let mut work = super::scripts::Work {
            draft: flat(&draft, &item, &mine),
            method: None,
            path: None,
        };
        let mut tally = crate::core::script::Tally::default();
        let not_sent = host.before(&placed, &mut work, &mut tally).await;
        // Before the send: what a script set stays, whatever comes next (DOC-39 §13, question 5).
        let problem = keep_variables(&host, &store, run, notes).await;
        note_scripts(&host, &tally, notes);
        if not_sent.is_some() {
            notes.push(("sent", "false".to_owned()));
            let out = ApiSendOutput {
                environment: env.id.clone(),
                scripts: Some(host.outcome(&tally, problem)),
                ..ApiSendOutput::default()
            };
            return Ok((out, None));
        }
        let (changed, scripted) = host.variables();
        mine.variables = changed;
        mine.scripted = Some(super::scripts::Scripted {
            method: work.method.clone(),
            path: work.path.clone(),
            ..scripted
        });
        if let Some(changed) = &work.method {
            method.clone_from(changed);
            notes.retain(|(key, _)| *key != "method");
            notes.push(("method", clip(&method, build::MAX_METHOD)));
        }
        scripts = Some((host, work, tally, problem));
    }
    let sent = scripts
        .as_ref()
        .map_or(&draft, |(_, work, _, _)| &work.draft);
    if mine.scripted.is_some() {
        // A script of mine may have added one.
        reading
            .values(&[(sent, !placed.is_empty())], &env, &accepted, &mut mine)
            .await?;
        if let Some((host, ..)) = &scripts {
            host.hide(mine.hidden.iter().cloned());
            if let Some(run) = run {
                run.hide(host.hidden());
            }
        }
    }
    let mut built = build_request(sent, &env, &mine).map_err(refused)?;
    let api_rules = profile.after.iter().enumerate();
    let api_rules =
        api_rules.map(|(n, r)| (super::rules::ApiRuleOn::Api, None, n as u32, r.clone()));
    built.rules.splice(0..0, api_rules);
    not_run |= no_scripts && !built.rules.is_empty();
    if contract || no_scripts {
        built.rules.clear();
    }
    if let Some(id) = reopen.filter(|id| !id.is_empty()) {
        built
            .headers
            .retain(|(h, _)| !h.eq_ignore_ascii_case("last-event-id"));
        built.headers.push(("Last-Event-ID".into(), id.to_owned()));
    }
    let mut settings = draft.settings.clone().unwrap_or_default();
    if is_websocket {
        settings.follow_redirects = None;
    }
    let mut subscribe = None;
    // What a POST with `api.read` alone has to be when it leaves: the address and the body.
    let mut only = None;
    let mut own = Vec::new();
    let speaks_graphql = built.graphql.is_some();
    if let Some(filled) = built.graphql.take() {
        notes.retain(|(key, _)| *key != "protocol");
        notes.push(("protocol", "graphql".to_owned()));
        // The confirmation and the permission were for this address.
        settings.follow_redirects = None;
        let operation = filled.operation().await;
        let kind = operation.as_ref().ok().map(|o| o.kind);
        let said = kind.map_or("unknown", ApiGraphqlOperation::as_str);
        notes.push(("operation", said.to_owned()));
        let name = operation.as_ref().ok().and_then(|o| o.name.as_deref());
        notes.extend(name.map(|n| {
            (
                "operation_name",
                clip(&mask(n, &built.secrets), AUDIT_PATH_BYTES),
            )
        }));
        if let (Some(run), Some(ApiGraphqlOperation::Subscription)) = (run, kind) {
            let why = "a subscription stays open: open it by itself";
            run.skip(why);
            return Err(ToolError::new(ToolErrorKind::Conflict, TOOL, why).into());
        }
        let moved = mine.scripted.as_ref().is_some_and(|s| s.path.is_some());
        let spoken = speak(
            &mut built,
            &filled,
            &operation,
            (&env, moved),
            &method,
            write,
        )?;
        (method, subscribe, only) = (spoken.method, spoken.subscribe, spoken.only);
        own = spoken.own;
        notes.retain(|(key, _)| *key != "method");
        notes.push(("method", clip(&method, build::MAX_METHOD)));
    }
    // A script may have changed the body to another kind.
    if !write && !speaks_graphql && run.is_none() {
        build::check_method(&method, write).map_err(refused)?;
    }
    let asks_socket = is_websocket || subscribe.is_some();
    let use_jar = settings.cookies.unwrap_or(true) && !is_grpc;
    let sign = built.sign.take();
    notes.push(("endpoint", built.endpoint.clone()));
    let operation = item.wsdl.as_ref().map(|w| &w.operation);
    notes.extend(operation.map(|name| ("operation", clip(name, AUDIT_PATH_BYTES))));
    confirm(built.url.path())?;
    notes.push(("credential", built.applied.whose.as_str().to_owned()));
    notes.extend(built.auth.take().map(|method| ("auth", method)));
    let _flight = match flight {
        None if run.is_none() => Some(Flight::start(&user, &profile_id)?),
        flight => flight,
    };
    let first_method = method.clone();
    let call = match is_grpc {
        true => {
            let gzip = settings.compress_messages == Some(true);
            let call = grpc::ready(&store, &profile_id, &mut built, gzip, run).await?;
            // The method of HTTP is always POST.
            notes.retain(|(key, _)| *key != "method");
            notes.push(("service", clip(&call.service, AUDIT_PATH_BYTES)));
            notes.push(("method", clip(call.method(), AUDIT_PATH_BYTES)));
            Some(call)
        }
        false => None,
    };

    let files: Vec<String> = built
        .body
        .iter()
        .filter_map(|p| match p {
            Piece::File(f) => Some(format!("{} ({} bytes)", f.name, f.size)),
            Piece::Bytes(_) => None,
        })
        .collect();
    if !files.is_empty() {
        notes.push(("files", files.join(", ")));
    }
    // One deadline for the login, the send and a send again after a 401.
    let deadline = Duration::from_millis(
        input
            .timeout_ms
            .or(draft.timeout_ms)
            .unwrap_or(DEFAULT_TIMEOUT_MS)
            .clamp(1, MAX_TIMEOUT_MS),
    );
    let started = Instant::now();
    let left = || deadline.saturating_sub(started.elapsed());
    let tls = match built.url.scheme() {
        "https" => {
            let own = mine.certificate.as_deref();
            let url = built.url.url();
            if own.is_some() {
                notes.push(("certificate", auth::Whose::Mine.as_str().to_owned()));
            }
            Some(Arc::new(super::client::tls_config(&profile, &url, own)?))
        }
        _ => None,
    };
    let hops = via
        .routed()
        .map(|r| {
            r.hops()
                .into_iter()
                .map(|(k, l)| format!("{k} {l}"))
                .collect()
        })
        .unwrap_or_default();
    match built.login.as_ref().map(|l| &l.place) {
        Some(Place::Header(name))
            if built
                .headers
                .iter()
                .any(|(h, _)| h.eq_ignore_ascii_case(name)) =>
        {
            replaced(&mut built.replaced, name);
        }
        Some(Place::Query(name))
            if built
                .url
                .url()
                .query_pairs()
                .any(|(n, _)| n == name.as_str()) =>
        {
            replaced(&mut built.replaced, &format!("query:{name}"));
        }
        _ => {}
    }
    let parent = ctx.correlation_id().to_owned();
    // What each hop starts from: without the jar's cookies, a signature or a Digest answer.
    let mut plain = built.headers.clone();
    let mut streamed = !files.is_empty();
    let most = match settings.follow_redirects {
        Some(true) => settings.max_redirects.unwrap_or(DEFAULT_REDIRECTS),
        _ => 0,
    };
    let (mut followed, mut cookies_set, mut hide) =
        (Vec::<ApiFollowed>::new(), Vec::new(), Vec::new());
    let (mut first, mut sent_at, mut bytes_sent) = (None, 0, 0);
    let mut login_used = None;
    let mut handshake = Vec::new();
    let mut in_query: Vec<String>;
    let (mut went, mut open) = (None, None);
    let (mut answer, redirect, bytes_out) = loop {
        built.headers = plain.clone();
        // The jar's cookies first; the request's own and the credential's win (DOC-30 OQ 24).
        let jar = match use_jar {
            true => value.cookies.pairs(&env.id, &built.url.url()),
            false => Vec::new(),
        };
        if !jar.is_empty() {
            let typed = built
                .headers
                .iter()
                .position(|(h, _)| h.eq_ignore_ascii_case("cookie"))
                .map(|i| built.headers.remove(i).1);
            if let Some(value) = super::cookies::merge(&jar, typed.as_deref()) {
                built.headers.push(("Cookie".into(), value));
            }
        }
        hide.extend(jar.into_iter().map(|(_, v)| v));
        if let Some(sign) = &sign {
            if let Some(name) = sign.replaces(built.body.is_empty())
                && built
                    .headers
                    .iter()
                    .any(|(h, _)| h.eq_ignore_ascii_case(name))
            {
                replaced(&mut built.replaced, name);
            }
            let mut whole = super::signing::Whole {
                method: &method,
                url: &mut built.url,
                headers: &mut built.headers,
                body: &mut built.body,
            };
            let hide = sign
                .sign(&mut whole, time::OffsetDateTime::now_utc(), &random_id())
                .await
                .map_err(refused)?;
            built.secrets.extend(hide);
            built.secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
        }
        let bytes_out = body_length(&built.body);
        // Whatever touched it, a send with `api.read` alone is the document that was read.
        let reads = |built: &Built| match &only {
            Some((address, expected)) if !build::READ_METHODS.contains(&method.as_str()) => {
                let allowed: Vec<&str> = built.api_params.iter().map(String::as_str).collect();
                let (url, headers, body) = (&built.url, &built.headers, &built.body);
                match method == "POST" {
                    true => graphql::only_reads(url, headers, body, address, &allowed, expected),
                    false => Err(format!("it is sent with {method}")),
                }
                .map_err(|why| needs_write(&why))
            }
            _ => Ok(()),
        };
        // Before the login, which is a request of its own; a script may have sent some too.
        reads(&built).map_err(|mut e| {
            if scripts.is_none() {
                e.field = Some(NEEDS_WRITE_FIELD.into());
            }
            e
        })?;
        let mut answer = None;
        for again in [false, true] {
            if let Some(login) = built.login.take() {
                let got = token(
                    &Asked {
                        hub,
                        ctx,
                        profile: &profile,
                        profile_id: &profile_id,
                        via: &via,
                        target: &target,
                        env: &env,
                        scheme: built.applied.scheme.as_deref().unwrap_or_default(),
                        whose: built.applied.whose,
                        parent: &parent,
                    },
                    &value.tokens,
                    &login,
                    again,
                    left(),
                )
                .await;
                let got = match got {
                    Ok(got) => got,
                    // Only the person can get another one: the 401 is shown as it is.
                    Err(e) if again && e.field.as_deref() == Some(SIGN_IN_FIELD) => {
                        built.login = Some(login);
                        break;
                    }
                    Err(e) => return Err(e.into()),
                };
                place_token(&mut built, &login, got.access);
                if again {
                    notes.push(("resent", "after 401, with a new login".to_owned()));
                }
                login_used = Some(ApiLoginUsed {
                    fetched_at: u64::try_from(got.fetched_at_ms).unwrap_or(0),
                    unencrypted: login
                        .url(&super::tokens::Grant::Login)
                        .trim_start()
                        .starts_with("http:"),
                    resent: again,
                });
                built.login = Some(login);
            }
            // Right before it leaves: the login's token is in it now.
            reads(&built)?;
            // The audit names the operation of the document: a GET runs that one.
            if speaks_graphql && !write && method == "GET" {
                graphql::only_asks(&built.url, &built.headers, &own).map_err(|why| {
                    let why = format!(
                        "this GraphQL GET may run another document, {why}: remove it, or use POST"
                    );
                    ToolError::invalid(TOOL, "request.body.graphql.query", why)
                })?;
            }
            if sent_at == 0 {
                sent_at = u64::try_from(super::cookies::now_ms()).unwrap_or(0);
            }
            bytes_sent += bytes_out;
            if let Some(call) = &call {
                let got = call.send(&profile, via.clone(), tls.clone(), &built, left());
                let got = got.await?;
                // A token from a login that is refused: log in once more and send again once.
                let resend = !again && built.login.is_some() && got.unauthenticated();
                answer = Some(got.answer);
                (went, open) = (Some(got.grpc), got.open);
                if !resend {
                    break;
                }
                continue;
            }
            let request = request_of(&method, &built, bytes_out, streamed)?;
            let connector = super::client::connector(&profile, via.clone());
            let wire = super::http::Wire {
                version: settings.http_version,
                ntlm: built.ntlm.as_ref(),
                streams: method != "HEAD",
                subscribe: subscribe.as_ref(),
                messages: is_websocket.then(|| offered(&draft)),
            };
            let url = built.url.url();
            let got =
                super::http::exchange(connector, tls.clone(), &url, request, left(), wire).await;
            // What an API says when it closes may repeat what it was sent.
            let mut got = got.map_err(|mut e| {
                e.message = mask(&e.message, &built.secrets);
                e
            })?;
            handshake.clear();
            if let Some(signed) = got.signed.take() {
                handshake.extend([
                    format!("Authorization: NTLM {MASK}"),
                    format!("401 WWW-Authenticate: NTLM {MASK}"),
                    format!("Authorization: NTLM {MASK}"),
                ]);
                built.headers.push(("Authorization".into(), signed.clone()));
                // An API may echo it, with or without its scheme's name.
                built
                    .secrets
                    .extend(signed.strip_prefix("NTLM ").map(str::to_owned));
                built.secrets.push(signed);
                built.secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
            }
            // A 401 to a token from a login: log in once more and send again once (§3.17.1).
            let resend = !again && built.login.is_some() && got.status == 401;
            // A 401 with a Digest challenge: answer it and send again once (§3.16).
            let digest = match &built.digest {
                Some((user, password)) if !again && got.status == 401 => {
                    let challenges = super::digest::challenges(
                        got.headers
                            .iter()
                            .filter(|(h, _)| h.eq_ignore_ascii_case("www-authenticate"))
                            .map(|(_, v)| v.as_str()),
                    );
                    let cnonce = random_id();
                    // The strongest one this server can answer, refused only if none: the body
                    // is hashed for that one alone, however many the API sends.
                    let mut answered = None;
                    for c in &challenges {
                        let body = match c.body_hash() {
                            Some(hash) => {
                                let body = built.body.clone();
                                super::signing::hash_body(hash, Vec::new(), body, b"", None)
                                    .await
                                    .map(Some)
                                    .map_err(refused)?
                            }
                            None => None,
                        };
                        let answer = super::digest::answer(
                            c,
                            &method,
                            &built.url.path_query,
                            user,
                            password,
                            &cnonce,
                            body.as_deref(),
                        );
                        let done = answer.is_ok();
                        if done || answered.is_none() {
                            answered = Some(answer);
                        }
                        if done {
                            break;
                        }
                    }
                    answered
                        .transpose()
                        .map_err(refused)?
                        .map(|answered| (user.clone(), answered))
                }
                _ => None,
            };
            answer = Some(got);
            if let Some((user, (value, response))) = digest {
                built.headers.push(("Authorization".into(), value.clone()));
                // Each alone too: an API that echoes the header escapes its quotes.
                built.secrets.extend([value, response, user]);
                built.secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
                notes.push(("resent", "after 401, with a Digest answer".to_owned()));
                continue;
            }
            if !resend {
                break;
            }
        }
        let answer = answer.expect("sent at least once");
        if use_jar {
            let set: Vec<&str> = answer
                .headers
                .iter()
                .filter(|(h, _)| h.eq_ignore_ascii_case("set-cookie"))
                .map(|(_, v)| v.as_str())
                .collect();
            cookies_set.extend(value.cookies.store(&env.id, &built.url.url(), &set));
        }
        // The API may repeat the query in a redirect, and with it a credential that went there.
        let mut ours = sign.as_ref().map_or(&[][..], |s| s.query()).to_vec();
        if let Some((Place::Query(name), _)) = &built.applied.place {
            ours.push(name);
        }
        in_query = built
            .url
            .url()
            .query_pairs()
            .filter(|(n, v)| ours.contains(&n.as_ref()) && built.secrets.iter().any(|s| s == v))
            .map(|(_, v)| v.into_owned())
            .filter(|v| !v.is_empty())
            .collect();
        let shown = Shown::of(&method, &built, &answer.version);
        if first.is_none() {
            first = Some(shown.clone());
        }
        if is_grpc {
            break (answer, None, bytes_out);
        }
        let location = answer
            .headers
            .iter()
            .find(|(h, _)| h.eq_ignore_ascii_case("location"))
            .filter(|_| (300..400).contains(&answer.status))
            .map(|(_, v)| v.clone());
        let Some(location) = location else {
            break (answer, None, bytes_out);
        };
        let follow = build::follow_path(&built.base, &built.url.url(), &location);
        // The confirmation of a protected environment was for this path: a Write is not repeated on
        // another one.
        let next = build::redirect_method(answer.status, &method)
            .filter(|m| build::READ_METHODS.contains(m) || !env.protected)
            .map(str::to_owned);
        let (Some(to), Some(next), true) = (&follow, next, followed.len() < most as usize) else {
            let follow = follow
                .map(|f| build::without_params(&f, &ours))
                .filter(|f| !carries(f, &in_query));
            let location = mask_location(&location, &built.secrets, &in_query);
            break (answer, Some(ApiRedirect { location, follow }), bytes_out);
        };
        followed.push(ApiFollowed {
            status: answer.status,
            method: method.clone(),
            url: shown.url,
            location: mask_location(&location, &built.secrets, &in_query),
            total_ms: answer.total_ms,
        });
        // Noted before the next hop goes out: one that fails is in the audit too.
        let paths = followed.iter().map(|f| {
            let path = f.location.split(['?', '#']).next().unwrap_or_default();
            format!("{} {}", f.status, clip(path, AUDIT_PATH_BYTES))
        });
        let paths = paths.collect::<Vec<_>>().join(", ");
        notes.retain(|(key, _)| *key != "redirects");
        notes.push(("redirects", paths));
        if next != method {
            // POST answered with "see this instead": a GET with no body.
            built.body = Vec::new();
            streamed = false;
            plain.retain(|(h, _)| !h.eq_ignore_ascii_case("content-type"));
            method = next;
        }
        let credential = match &built.applied.place {
            Some((Place::Query(name), value)) => Some((name.as_str(), value.as_str())),
            _ => None,
        };
        built.url = build::redirect_target(&built.base, to, credential);
    };
    match &went {
        None => notes.push(("status", answer.status.to_string())),
        // One that streams has it in the entry of its end.
        Some(_) if open.is_some() => {}
        Some(went) => notes.push(("status", went.audited(answer.status))),
    }
    if let Some(went) = &mut went {
        went.not_run = not_run;
    }
    notes.push(("bytes_out", bytes_sent.to_string()));
    notes.push(("bytes_in", answer.bytes_in.to_string()));

    let rest = answer.rest.take().map(super::live::Unread::Http);
    let rest = rest.or(open.map(super::live::Unread::Grpc));
    let rest = rest.or(answer.websocket.take().map(|socket| {
        let vars = built.vars.probe();
        super::live::Unread::Websocket(Box::new(websocket::Open { socket, vars }))
    }));
    if let Some(rest) = &rest {
        notes.retain(|(key, _)| *key != "protocol");
        notes.push(("protocol", rest.protocol().as_str().to_owned()));
        // It says how it ended on its connection.
        went = None;
    }
    let total = answer.body.len();
    let body = Arc::new(answer.body);
    let response_id =
        (total > INLINE_BYTES && run.is_none()).then(|| value.responses.keep(Arc::clone(&body)));
    let mut shown = Shown::of(&method, &built, &answer.version);
    if is_websocket {
        let rows = websocket::shown(offered(&draft)).into_iter();
        shown
            .headers
            .extend(rows.map(|(name, value)| ApiHeaderValue {
                name: name.to_owned(),
                value,
                off: false,
            }));
        first = None;
    }
    let mut first = first.unwrap_or_else(|| shown.clone());
    if asks_socket {
        first.url = first.url.replacen("http", "ws", 1);
    }
    let mut out = ApiSendOutput {
        status: answer.status,
        reason: answer.reason.clone(),
        headers: answer
            .headers
            .iter()
            .map(|(name, value)| ApiHeaderValue {
                name: name.clone(),
                value: match name.eq_ignore_ascii_case("location") {
                    true => mask_location(value, &built.secrets, &in_query),
                    false => value.clone(),
                },
                off: false,
            })
            .collect(),
        body: ApiResponseBody {
            base64: BASE64.encode(&body[..total.min(INLINE_BYTES)]),
            bytes: total as u64,
            cut: answer.cut,
            decoded: answer.decoded.clone(),
            response_id,
        },
        url: match asks_socket {
            true => shown.url.replacen("http", "ws", 1),
            false => shown.url,
        },
        environment: env.id.clone(),
        credential: ApiCredentialUsed {
            whose: built.applied.whose.as_str().to_owned(),
            scheme: built.applied.scheme.clone(),
            login: login_used,
        },
        unencrypted: built.url.scheme() == "http",
        replaced: built.replaced.clone(),
        redirect,
        cookies_set,
        in_history: false,
        check: None,
        rules: Vec::new(),
        scripts: None,
        live: None,
        grpc: went,
        not_run: is_websocket && not_run,
        timeline: ApiTimeline {
            request_line: shown.line,
            request_headers: shown.headers,
            redirects: followed,
            handshake,
            bytes_out,
            response_line: match answer.status {
                // A gRPC call that streams: its headers are still to come.
                0 => answer.version.clone(),
                status => format!("{} {status} {}", answer.version, answer.reason)
                    .trim_end()
                    .to_owned(),
            },
            timings: ApiTimings {
                connect_ms: answer.connect_ms,
                tls_ms: answer.tls_ms,
                first_byte_ms: answer.first_byte_ms,
                total_ms: answer.total_ms,
            },
            tls: answer.tls.as_ref().map(|t| ApiTls {
                version: t.version.clone(),
                cipher: t.cipher.clone(),
                certificate_sha256: t.certificate_sha256.clone(),
                chain: u32::try_from(t.chain).unwrap_or(u32::MAX),
            }),
            hops,
            dynamic: built
                .dynamic
                .iter()
                .map(|(name, value)| ApiDynamicValue {
                    name: name.clone(),
                    value: value.clone(),
                })
                .collect(),
        },
    };

    // The answer against the spec (§3.8.5), and its differences counted for the drift report
    // (§3.17.9): a failure to count never fails the send.
    if let Some(spec) = mine
        .spec
        .clone()
        // After a redirect another endpoint answered.
        .filter(|_| !built.endpoint.is_empty() && out.timeline.redirects.is_empty())
        .filter(|_| rest.is_none() && !is_grpc)
    {
        let (body, endpoint, status, cut, head) = (
            Arc::clone(&body),
            built.endpoint.clone(),
            answer.status,
            answer.cut,
            method == "HEAD",
        );
        let media = answer
            .headers
            .iter()
            .find(|(h, _)| h.eq_ignore_ascii_case("content-type"))
            .map(|(_, v)| v.clone());
        let (store, profile_id, version) =
            (Arc::clone(&store), profile_id.clone(), mine.spec_version);
        out.check = blocking(move || {
            let answer = super::check::Answer {
                status,
                content_type: media.as_deref(),
                body: &body,
                cut,
                head,
            };
            let Some((check, drift)) = super::check::check(&spec, &endpoint, &answer) else {
                return Ok(None);
            };
            let rows: Vec<crate::store::api_specs::DriftRow> = drift
                .into_iter()
                .map(|d| crate::store::api_specs::DriftRow {
                    endpoint: endpoint.clone(),
                    status,
                    path: d.path,
                    kind: d.kind.as_str().to_owned(),
                    found: d.found,
                    version,
                    count: 0,
                    first: 0,
                    last: 0,
                })
                .collect();
            if !rows.is_empty() && version > 0 {
                let now = u64::try_from(super::cookies::now_ms()).unwrap_or(0);
                let _ = store.count_api_drift(&profile_id, version, &rows, now);
            }
            Ok(Some(check))
        })
        .await
        .unwrap_or(None);
    }

    // After-response rules (§3.16): one jq run on the answer; the variables they set are mine.
    if !built.rules.is_empty() && rest.is_none() {
        let cookies: Vec<(String, String)> = out
            .cookies_set
            .iter()
            .map(|c| (c.name.clone(), c.value.clone()))
            .collect();
        let input = super::rules::input(answer.status, &answer.headers, &cookies, &body);
        let ran = run_rules(&built.rules, input).await;
        let (mut results, set) = super::rules::outcome(&built.rules, &ran);
        if !set.is_empty() {
            let names: Vec<String> = set.iter().map(|s| s.name.clone()).collect();
            note_variables(notes, &names);
            if let Some((host, ..)) = &scripts {
                for s in &set {
                    host.rule_set(&s.name, s.value.clone(), s.secret);
                }
            }
            let (store, profile_id, user, env_id) = (
                Arc::clone(&store),
                profile_id.clone(),
                user.clone(),
                env.id.clone(),
            );
            let in_run = run.is_some();
            let kept = blocking(move || {
                if in_run {
                    return Ok(());
                }
                let plain: Vec<super::prefs::VariableChange> = set
                    .iter()
                    .filter(|s| !s.secret)
                    .map(|s| (env_id.clone(), s.name.clone(), Some(s.value.clone())))
                    .collect();
                if !plain.is_empty() {
                    super::prefs::change_variables(&store, &profile_id, &user, &plain)?;
                }
                for s in set.into_iter().filter(|s| s.secret) {
                    let field = format!("environments.{env_id}.variables.{}", s.name);
                    let value = variables::text(&s.value);
                    super::mine_secrets::put(&store, &profile_id, &user, &field, value)?;
                }
                Ok(())
            })
            .await;
            if let Err(e) = kept {
                for r in results
                    .iter_mut()
                    .filter(|r| r.variable.is_some() && r.error.is_none())
                {
                    r.error = Some(format!("not kept: {}", e.message));
                }
            }
        }
        out.rules = results;
    }

    // The scripts after it, on the same answer (DOC-39 §3.5).
    if let Some((host, work, mut tally, mut problem)) = scripts {
        host.hide(built.secrets.iter().cloned());
        let answered = super::scripts::Answered {
            status: answer.status,
            reason: &answer.reason,
            headers: &answer.headers,
            body: &body,
            cut: answer.cut,
            total_ms: answer.total_ms,
        };
        // Not on an open connection (DOC-41 §3.4): the page says so.
        if rest.is_none() {
            host.after(&placed, &work, &answered, &built.url.url(), &mut tally)
                .await;
        }
        problem = keep_variables(&host, &store, run, notes).await.or(problem);
        note_scripts(&host, &tally, notes);
        out.scripts = (!placed.is_empty()).then(|| host.outcome(&tally, problem));
    }

    // History (DOC-30 OQ 23): the request as sent, credentials and cookie values masked; the
    // response only when I keep them, with the send's secrets masked in it too (an API may echo
    // them back, and history is plain at rest).
    let detail = super::history::ApiHistoryDetail {
        entry: super::history::ApiHistoryEntry {
            id: String::new(),
            at: sent_at,
            environment: env.id.clone(),
            method: first_method.clone(),
            url: first.url,
            endpoint: (!built.endpoint.is_empty()).then(|| built.endpoint.clone()),
            // Read from the kept request when it is listed.
            request: None,
            status: out.status,
            reason: out.reason.clone(),
            grpc_status: out
                .grpc
                .as_ref()
                .and_then(|g| g.status.as_ref())
                .map(grpc::named),
            total_ms: answer.total_ms,
            bytes_out: bytes_sent,
            bytes_in: answer.bytes_in,
            credential: out.credential.clone(),
            has_response: false,
            live: None,
        },
        request: ApiItemDraft {
            body: draft.body.map(super::requests::ApiBody::without_uploads),
            websocket: draft.websocket.map(ApiWebsocket::without_uploads),
            ..draft
        },
        request_line: first.line,
        request_headers: super::history::kept_headers(&first.headers),
        tests: out
            .scripts
            .as_ref()
            .map_or_else(Vec::new, |s| s.tests.clone()),
        response_headers: Vec::new(),
        body_base64: None,
    };
    let keep = run.map_or(mine.prefs.history_bodies, |_| true);
    let keep_body = run.is_none_or(|r| r.keep_bodies);
    // shortcut: a jar cookie value under 8 bytes is left in a kept body so it stays readable;
    // session ids are longer.
    hide.retain(|v: &String| v.len() >= 8);
    hide.extend(built.secrets.clone());
    hide.sort_by_key(|s| std::cmp::Reverse(s.len()));
    // Nothing of an open connection is kept but how it went (DOC-41 §3.4).
    let response = (keep && rest.is_none()).then(|| {
        let trailers = out.grpc.iter().flat_map(|g| &g.trailers).cloned();
        let headers: Vec<_> = out.headers.iter().cloned().chain(trailers).collect();
        let headers = super::history::kept_headers(&headers)
            .into_iter()
            .map(|h| ApiHeaderValue {
                value: mask(&h.value, &hide),
                ..h
            })
            .collect();
        let body = (keep_body && !answer.cut && total <= crate::store::api_mine::MAX_HISTORY_BODY)
            .then(|| crate::core::mask_bytes(&body, &hide));
        (headers, body)
    });
    // A subscription sent with `api.send.write` goes on with that permission.
    let reads = match speaks_graphql {
        true => !write,
        false => !is_websocket && build::READ_METHODS.contains(&first_method.as_str()),
    };
    let streamed = |rest, history| super::live::Streamed {
        rest,
        write: !reads,
        may_reopen: first_method == "GET" && !is_websocket && !env.protected && placed.is_empty(),
        not_run: not_run || !built.rules.is_empty() || placed.iter().any(|p| p.runs_after()),
        secrets: hide,
        guard: crate::core::live::Guard {
            tool: TOOL,
            perm: match reads {
                true => "api.read",
                false => "api.write",
            },
            target,
            profile_id: value.profile_id.clone(),
            stamp,
        },
        history,
    };
    if let Some(run) = run {
        run.kept(detail, response);
        return Ok((out, rest.map(|rest| streamed(rest, None))));
    }
    if reopen.is_some() {
        return Ok((out, rest.map(|rest| streamed(rest, None))));
    }
    let id = blocking(move || {
        Ok(super::history::record(
            &store,
            &profile_id,
            &user,
            detail,
            response,
        ))
    })
    .await
    .unwrap_or(None);
    out.in_history = id.is_some();
    Ok((out, rest.map(|rest| streamed(rest, id))))
}

/// `api.send.*` and `api.response.read`.
pub struct ApiSendApi(pub Arc<Hub>, pub Arc<super::uploads::Uploads>);

#[rpc::router(namespace = "api.send")]
impl ApiSendApi {
    /// Sends a `GET`, `HEAD` or `OPTIONS` (DOC-30 §3.9.3).
    #[rpc::mutation(
        perm = "api.read",
        risk = Risk::Read,
        audit = "always",
        redact = [
            "answers",
            "request.variables",
            "request.headers.value",
            "request.params[in=header|cookie].value",
            "request.body.text",
            "request.body.form.value",
            "request.body.graphql.query",
            "request.body.graphql.variables",
            "request.body.graphql.initPayload",
            "request.websocket.messages.text",
            "request.scripts.before",
            "request.scripts.after",
        ],
        timeout_default = "5m",
        timeout_max = "6m",
    )]
    async fn read(&self, ctx: Ctx, input: ApiSendInput) -> ToolResult<ApiSendOutput> {
        send(&self.0, &self.1, &ctx, input, false).await
    }

    /// The headers a send would add now, with where each comes from; nothing is sent and no login
    /// is asked for. Secrets are masked as in the timeline.
    #[rpc::query(
        perm = "api.read",
        risk = Risk::Read,
        redact = [
            "answers",
            "request.variables",
            "request.headers.value",
            "request.params[in=header|cookie].value",
            "request.body.text",
            "request.body.form.value",
            "request.body.graphql.query",
            "request.body.graphql.variables",
            "request.body.graphql.initPayload",
            "request.websocket.messages.text",
            "request.scripts.before",
            "request.scripts.after",
        ],
    )]
    async fn preview(&self, ctx: Ctx, input: ApiSendPreviewInput) -> ToolResult<ApiSendPreview> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let draft = input.request;
        let mut ready = ready(
            &self.0,
            &self.1,
            &ctx,
            &input.conn_id,
            &handle.value.profile_id,
            &input.environment,
            &draft,
        )
        .await?;
        // A question is asked at send, not for a preview: it stands as it is typed.
        let used = used(&draft, &ready.mine);
        // Nor is a vault read for one.
        let named = used.wanted.into_keys();
        ready.mine.vaults = Arc::new(named.map(|n| (n.clone(), format!("{{{{{n}}}}}"))).collect());
        let asked = used.asks.into_iter().map(|q| {
            let value = format!("{{{{?{q}}}}}");
            (q, ApiAnswer { value, hide: false })
        });
        ready.mine.answers = Arc::new(asked.collect());
        let built = build_request(&draft, &ready.env, &ready.mine).map_err(refused)?;
        let use_jar = draft.settings.as_ref().and_then(|s| s.cookies);
        let jar = match use_jar.unwrap_or(true) {
            true => handle.value.cookies.pairs(&ready.env.id, &built.url.url()),
            false => Vec::new(),
        };
        Ok(ApiSendPreview {
            added: added_headers(&draft, &built, &jar),
        })
    }

    /// Sends a `POST`, `PUT`, `PATCH`, `DELETE` or a custom method (DOC-30 §3.9.3): no typed confirmation; a
    /// protected environment needs `protectedConfirmed`.
    #[rpc::mutation(
        perm = "api.write",
        risk = Risk::Write,
        redact = [
            "answers",
            "request.variables",
            "request.headers.value",
            "request.params[in=header|cookie].value",
            "request.body.text",
            "request.body.form.value",
            "request.body.graphql.query",
            "request.body.graphql.variables",
            "request.body.graphql.initPayload",
            "request.websocket.messages.text",
            "request.scripts.before",
            "request.scripts.after",
        ],
        timeout_default = "5m",
        timeout_max = "6m",
    )]
    async fn write(&self, ctx: Ctx, input: ApiSendInput) -> ToolResult<ApiSendOutput> {
        send(&self.0, &self.1, &ctx, input, true).await
    }
}

/// `api.response.read`: the parts of a large body.
pub struct ApiResponseApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.response")]
impl ApiResponseApi {
    /// Up to 1 MiB of a held body from `offset`, for 5 minutes after the send.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn read(&self, ctx: Ctx, input: ApiResponseReadInput) -> ToolResult<ApiResponsePart> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let body = handle
            .value
            .responses
            .get(&input.response_id)
            .ok_or_else(|| {
                ToolError::not_found(
                    TOOL,
                    "response",
                    "this response is no longer held (5 minutes): send the request again",
                )
            })?;
        let total = body.len();
        let from = usize::try_from(input.offset)
            .unwrap_or(usize::MAX)
            .min(total);
        let to = (from + INLINE_BYTES).min(total);
        Ok(ApiResponsePart {
            base64: BASE64.encode(&body[from..to]),
            offset: from as u64,
            total: total as u64,
            end: to == total,
        })
    }
}

pub(super) mod grpc;
mod vaults;

#[cfg(test)]
mod tests;
