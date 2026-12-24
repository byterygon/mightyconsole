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
use super::build::{self, Piece, Refused, Source, Variables};
use super::requests::{
    self, ApiHeaderValue, ApiItem, ApiItemDraft, ApiItemKind, ApiParamIn, decode_all, mine_error,
};
use super::{ConnectApiProfile, TOOL, blocking, conn, store_of};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult, random_id};
use crate::secrets::SecretError;

/// The whole call when the request names no time (§3.8.3).
const DEFAULT_TIMEOUT_MS: u64 = 30_000;
const MAX_TIMEOUT_MS: u64 = 300_000;
/// Sends at once per person and API (§3.9.5).
pub const MAX_IN_FLIGHT: usize = 4;
/// A body up to this size comes with the answer; a larger one in parts.
pub const INLINE_BYTES: usize = 1024 * 1024;
/// How long a large body is held for `api.response.read` (§3.8.5).
pub const HELD_FOR: Duration = Duration::from_secs(5 * 60);
/// Bodies held per connection at most; the oldest go first.
const HELD_BYTES: usize = 128 * 1024 * 1024;
/// A typed path in the audit entry, at most (§3.9.4).
const AUDIT_PATH_BYTES: usize = 256;
/// What replaces a secret in what the timeline shows.
const MASK: &str = "•••";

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
}

/// Whose credential a send used, never its value.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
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

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiResponseBody {
    /// The body (or its first part), base64.
    pub base64: String,
    /// The whole body's size, as received after decompression.
    pub bytes: u64,
    /// The read stopped at the limit (§3.8.5).
    pub cut: bool,
    /// `gzip` or `deflate` when the server decompressed it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub decoded: Option<String>,
    /// More than the first part: read the rest with `api.response.read` within 5 minutes.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub response_id: Option<String>,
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

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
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
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTimeline {
    /// `GET /v1/users/42?x=1 HTTP/1.1`
    pub request_line: String,
    pub request_headers: Vec<ApiHeaderValue>,
    pub bytes_out: u64,
    /// `HTTP/1.1 200 OK`
    pub response_line: String,
    pub timings: ApiTimings,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub tls: Option<ApiTls>,
    /// The hops of the Reached from line, `ssh bastion`; none when Direct.
    pub hops: Vec<String>,
    pub dynamic: Vec<ApiDynamicValue>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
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
    ToolError::invalid(TOOL, &e.field, e.message)
}

/// `text` with every secret replaced by •••.
fn mask(text: &str, secrets: &[String]) -> String {
    secrets
        .iter()
        .filter(|s| !s.is_empty())
        .fold(text.to_owned(), |t, s| t.replace(s.as_str(), MASK))
}

/// What a send needs from the store, read in one blocking call.
struct Mine {
    spec: Option<Arc<Value>>,
    items: BTreeMap<String, ApiItem>,
    prefs: super::prefs::Prefs,
    /// My credentials for the environment, by scheme.
    schemes: BTreeMap<String, String>,
    /// My secret variables for the environment.
    variables: BTreeMap<String, String>,
    /// The version `spec` is (0 before the first copy).
    spec_version: u64,
    /// The files the draft names, by upload id: uploaded by this session on this connection.
    files: BTreeMap<String, super::uploads::Ready>,
    /// The API's extra schemes (DOC-30 OQ 66), from its profile.
    extra: Vec<super::schemes::ApiExtraScheme>,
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
    let (mut schemes, mut variables) = (BTreeMap::new(), BTreeMap::new());
    let prefix = format!("environments.{env}.");
    for status in vault.status(store, &owner).map_err(secret_error)? {
        let Some(rest) = status.field.strip_prefix(&prefix) else {
            continue;
        };
        let into = match (
            rest.strip_prefix("schemes."),
            rest.strip_prefix("variables."),
        ) {
            (Some(name), _) => (&mut schemes, name.to_owned()),
            (None, Some(name)) => (&mut variables, name.to_owned()),
            (None, None) => continue,
        };
        let value = vault
            .get(store, &owner, &status.field)
            .map_err(secret_error)?
            .and_then(|s| s.as_str().map(str::to_owned));
        if let Some(value) = value {
            into.0.insert(into.1, value);
        }
    }
    Ok(Mine {
        spec,
        items,
        prefs,
        schemes,
        variables,
        spec_version: store
            .api_spec(profile)
            .map_err(super::store_error)?
            .and_then(|r| r.current)
            .unwrap_or(0),
        files: BTreeMap::new(),
        extra: Vec::new(),
    })
}

/// The request built, ready to go: what it sends and what the answer reports.
struct Built {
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
    /// AWS Signature v4, added when the request is whole (after the jar's cookies).
    sign: Option<super::schemes::SigV4>,
    /// OAuth 2: the token is asked for when the request is sent.
    login: Option<super::tokens::Login>,
    /// HTTP Digest: the user and password, answered after the API's 401 challenge.
    digest: Option<(String, String)>,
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
    {
        return Err(Refused { field, message });
    }
    let base = Url::parse(env.base_url.trim()).map_err(|_| Refused {
        field: "environment".into(),
        message: format!("{} has no usable base URL", env.name),
    })?;
    // The draft as a row, with the basis of its stored self (a moved endpoint is found by it).
    let stored = draft.id.as_deref().and_then(|id| mine.items.get(id));
    let item = ApiItem {
        id: draft.id.clone().unwrap_or_default(),
        kind: ApiItemKind::Request,
        name: draft.name.clone(),
        parent: draft.parent.clone(),
        endpoint: draft.endpoint.clone(),
        method: draft.method.clone(),
        path: draft.path.clone(),
        params: draft.params.clone(),
        headers: draft.headers.clone(),
        body: draft.body.clone(),
        auth: draft.auth.clone(),
        variables: BTreeMap::new(),
        timeout_ms: draft.timeout_ms,
        after: draft.after.clone().unwrap_or_default(),
        basis: stored.and_then(|s| s.basis.clone()),
        etag: String::new(),
        created_at: 0,
        updated_at: 0,
    };
    let root = mine.spec.as_deref();
    let op = root
        .and_then(|r| super::marks::matched(r, &item))
        .map(|(op, _)| op);
    let path = match &op {
        Some(op) => op.path.to_owned(),
        None => draft.path.clone().unwrap_or_default(),
    };
    let endpoint = match &op {
        Some(op) => op.key.clone(),
        None => clip(&path, AUDIT_PATH_BYTES),
    };
    let inherited = requests::inherited(&mine.items, &item);
    let empty = BTreeMap::new();
    let mut vars = Variables::new(vec![
        (Source::Secret, mine.variables.clone()),
        (
            Source::Plain,
            mine.prefs.variables.get(&env.id).unwrap_or(&empty).clone(),
        ),
        (
            Source::Plain,
            mine.prefs
                .variables
                .get(super::prefs::EVERY_ENVIRONMENT)
                .unwrap_or(&empty)
                .clone(),
        ),
        (Source::Plain, inherited.variables.clone()),
        (Source::Plain, env.variables.clone()),
    ]);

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
                    });
                }
                cookies.push((p.name.clone(), value));
            }
        }
    }
    for (n, h) in inherited.headers.iter().chain(&draft.headers).enumerate() {
        if h.off {
            continue;
        }
        let at = format!("request.headers.{n}");
        build::check_header_name(&at, &h.name)?;
        let value = vars.resolve(&h.value);
        build::check_value(&at, &value)?;
        headers.push((h.name.clone(), value));
    }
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
            })
    };
    let body: Option<(Vec<Piece>, String)> = match &draft.body {
        None => None,
        Some(b) if b.graphql.is_some() => {
            let g = b.graphql.as_ref().expect("checked");
            let mut sent = serde_json::json!({ "query": vars.resolve(&g.query) });
            let variables = vars.resolve(&g.variables);
            if !variables.trim().is_empty() {
                sent["variables"] = serde_json::from_str::<Value>(&variables)
                    .ok()
                    .filter(Value::is_object)
                    .ok_or_else(|| Refused {
                        field: "request.body.graphql.variables".into(),
                        message: "a JSON object".into(),
                    })?;
            }
            Some((
                vec![Piece::Bytes(sent.to_string().into_bytes())],
                "application/json".to_owned(),
            ))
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
                for (n, f) in b.form.iter().enumerate() {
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
    if !vars.missing.is_empty() {
        return Err(Refused {
            field: "variables".into(),
            message: format!(
                "no value for {}: set them in your variables or the environment's",
                vars.missing.join(", ")
            ),
        });
    }

    // The credential, added by the server after the rest (§3.8.4).
    let (mut also, mut sign, mut login, mut digest) = (Vec::new(), None, None, None);
    let applied = match auth::chosen(&draft.auth, &inherited.auth, root, op.as_ref()) {
        None => Applied::none(None),
        Some(name) if mine.extra.iter().any(|s| s.name() == name) => {
            let extra = mine.extra.iter().find(|s| s.name() == name);
            let prepared = super::schemes::prepare(
                extra.expect("found above"),
                &mine.schemes,
                &env.schemes,
                time::OffsetDateTime::now_utc(),
            )?;
            (also, sign, login, digest) = (
                prepared.also,
                prepared.sign,
                prepared.login,
                prepared.digest,
            );
            prepared.applied
        }
        Some(name) => {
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
    if digest.is_some() {
        let before = headers.len();
        headers.retain(|(h, _)| !h.eq_ignore_ascii_case("authorization"));
        if headers.len() != before {
            replaced.push("Authorization".into());
        }
    }

    let url = build::url(&base, &path, &path_values, &query)?;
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
            });
        }
        if !media.trim().is_empty() {
            headers.retain(|(h, _)| !h.eq_ignore_ascii_case("content-type"));
            build::check_value("request.body.mediaType", &media)?;
            headers.push(("Content-Type".into(), media));
        }
        body_pieces = pieces;
    }
    if !headers
        .iter()
        .any(|(h, _)| h.eq_ignore_ascii_case("user-agent"))
    {
        headers.push((
            "User-Agent".into(),
            concat!("Mightyconsole/", env!("CARGO_PKG_VERSION")).into(),
        ));
    }
    let mut secrets = vars.secrets_used.clone();
    secrets.extend(applied.secret.clone());
    secrets.extend(also);
    if let Some((_, value)) = &applied.place {
        secrets.push(value.clone());
    }
    // As they appear on the request line too: a path value and a query value are encoded.
    let encoded: Vec<String> = secrets
        .iter()
        .flat_map(|s| {
            [
                build::encode_segment(s),
                url::form_urlencoded::byte_serialize(s.as_bytes()).collect(),
            ]
        })
        .collect();
    secrets.extend(encoded);
    // The longest first, so a secret that holds another is masked whole.
    secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    secrets.dedup();
    let mut rules = requests::folder_rules(&mine.items, &item);
    rules.extend(
        item.after
            .iter()
            .enumerate()
            .map(|(n, r)| (super::rules::ApiRuleOn::Request, None, n as u32, r.clone())),
    );
    Ok(Built {
        rules,
        sign,
        login,
        digest,
        url,
        headers,
        body: body_pieces,
        applied,
        replaced,
        secrets,
        dynamic: vars.dynamic,
        endpoint,
    })
}

fn clip(text: &str, max: usize) -> String {
    let mut end = text.len().min(max);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

/// `host[:port]` of `url`, for the `Host` header.
fn host_header(url: &Url) -> String {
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

/// Who asks for a token and for what: the send's context, for the request and its audit.
struct Asked<'a> {
    hub: &'a Arc<Hub>,
    ctx: &'a Ctx,
    profile: &'a ConnectApiProfile,
    profile_id: &'a str,
    via: &'a crate::core::route::Via,
    target: &'a security_types::TargetRef,
    env: &'a super::ApiEnvironmentTarget,
    scheme: &'a str,
    whose: auth::Whose,
    parent: &'a str,
}

/// The token of `login` for a send: held, else asked of its token endpoint, each request
/// audited as `api.send.login` (DOC-30 §3.17.1). `again`: the API answered 401 to the held one.
async fn token(
    asked: &Asked<'_>,
    tokens: &super::tokens::Tokens,
    login: &super::tokens::Login,
    again: bool,
    left: Duration,
) -> Result<super::tokens::Got, ToolError> {
    use super::tokens::{Failed, Grant, read};
    let url = Url::parse(login.settings.token_url.trim()).map_err(|_| {
        ToolError::invalid(
            TOOL,
            "request.auth.scheme",
            "the token URL is not an address",
        )
    })?;
    let tls = match url.scheme() {
        "https" => Some(Arc::new(super::client::tls_config(asked.profile)?)),
        _ => None,
    };
    let secrets: Vec<&str> = login
        .password
        .iter()
        .flat_map(|(u, p)| [u.as_str(), p.as_str()])
        .chain(login.client_secret.as_deref())
        .collect();
    // Another base URL is another place: its token is not reused (OQ 35).
    let fingerprint = format!("{}:{}", login.fingerprint, asked.env.base_url.trim());
    let (url, tls, secrets) = (&url, &tls, &secrets);
    let fetch = |grant: Grant| async move {
        let (form, basic) = login.form(&grant);
        let body = url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(&form)
            .finish();
        let mut request = hyper::Request::builder()
            .method("POST")
            .uri(match url.query() {
                Some(query) => format!("{}?{query}", url.path()),
                None => url.path().to_owned(),
            })
            .header(hyper::header::HOST, host_header(url))
            .header(
                hyper::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            )
            .header(hyper::header::ACCEPT, "application/json")
            .header(
                hyper::header::USER_AGENT,
                concat!("Mightyconsole/", env!("CARGO_PKG_VERSION")),
            );
        if let Some(basic) = basic {
            let mut value = hyper::header::HeaderValue::from_str(&basic).map_err(|_| Failed {
                message: "the client id or secret cannot go in a header".into(),
                code: "client".into(),
            })?;
            value.set_sensitive(true);
            request = request.header(hyper::header::AUTHORIZATION, value);
        }
        let request = request
            .body(super::http::body(vec![Piece::Bytes(body.into_bytes())]))
            .map_err(|e| Failed {
                message: e.to_string(),
                code: "request".into(),
            })?;
        let connector = super::client::connector(asked.profile, asked.via.clone());
        let (result, status) =
            match super::http::exchange(connector, tls.clone(), url, request, left).await {
                Ok(answer) => (
                    read(
                        answer.status,
                        &answer.body,
                        super::cookies::now_ms(),
                        secrets,
                    ),
                    Some(answer.status),
                ),
                Err(e) => (
                    Err(Failed {
                        message: format!("the token endpoint: {}", e.message),
                        code: "unreachable".into(),
                    }),
                    None,
                ),
            };
        let mut fields = vec![
            ("profile", asked.profile_id.to_owned()),
            ("environment", asked.env.id.clone()),
            ("scheme", asked.scheme.to_owned()),
            ("whose", asked.whose.as_str().to_owned()),
            ("grant", grant.name(login).to_owned()),
            ("token_origin", url.origin().ascii_serialization()),
        ];
        if let Some(status) = status {
            fields.push(("status", status.to_string()));
        }
        asked.hub.audit_event(&crate::audit::Event::ApiLogin {
            principal: asked.ctx.principal().clone(),
            target: Some(asked.target.clone()),
            parent: asked.parent.to_owned(),
            fields,
            error: result.as_ref().err().map(|f| f.code.clone()),
        });
        result
    };
    // The wait for the slot, a refresh and a login all count to the send's deadline.
    let got = tokens.get(
        &asked.env.id,
        asked.scheme,
        &fingerprint,
        super::cookies::now_ms,
        again,
        fetch,
    );
    match tokio::time::timeout(left, got).await {
        Ok(got) => got.map_err(|f| ToolError::new(ToolErrorKind::Remote, TOOL, f.message)),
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

async fn send(
    hub: &Arc<Hub>,
    uploads: &super::uploads::Uploads,
    ctx: &Ctx,
    input: ApiSendInput,
    write: bool,
) -> ToolResult<ApiSendOutput> {
    let mut notes: Vec<(&'static str, String)> = vec![
        ("tool", TOOL.to_owned()),
        ("environment", input.environment.clone()),
    ];
    let out = send_noted(hub, uploads, ctx, input, write, &mut notes).await;
    hub.audit_notes().add(ctx, notes);
    out
}

async fn send_noted(
    hub: &Arc<Hub>,
    uploads: &super::uploads::Uploads,
    ctx: &Ctx,
    input: ApiSendInput,
    write: bool,
    notes: &mut Vec<(&'static str, String)>,
) -> ToolResult<ApiSendOutput> {
    let handle = conn(hub, ctx, &input.conn_id)?;
    let profile_id = handle.value.profile_id.clone();
    notes.push(("profile", profile_id.clone()));
    let draft = input.request;
    let method = draft.method.clone().unwrap_or_default();
    notes.push(("method", clip(&method, 16)));
    if draft.kind != ApiItemKind::Request {
        return Err(ToolError::invalid(TOOL, "request.kind", "a folder is not sent").into());
    }
    build::check_method(&method, write).map_err(refused)?;
    let (profile, target, via) = hub
        .connect_profile_via::<ConnectApiProfile>(ctx, TOOL, profile_id.clone())
        .await?;
    let env = profile
        .environments
        .iter()
        .find(|e| e.id == input.environment)
        .cloned()
        .ok_or_else(|| {
            ToolError::invalid(
                TOOL,
                "environment",
                format!("this API has no environment {:?}", input.environment),
            )
        })?;
    let store = store_of(hub)?;
    let user = ctx.principal().id.clone();
    let mine = {
        let (store, profile_id, user, env) = (
            Arc::clone(&store),
            profile_id.clone(),
            user.clone(),
            env.id.clone(),
        );
        blocking(move || read_mine(&store, &profile_id, &user, &env)).await?
    };
    let mut mine = mine;
    let named = draft.body.iter().flat_map(|b| {
        b.form
            .iter()
            .filter_map(|f| f.file.as_ref())
            .chain(&b.file)
            .filter_map(|f| f.upload_id.clone())
    });
    for id in named.collect::<Vec<_>>() {
        // One gone is refused by the build, with the field it is in.
        if let Ok(file) = uploads.ready(ctx, &input.conn_id, &id).await {
            mine.files.insert(id, file);
        }
    }
    mine.extra = profile.extra_schemes.clone();
    let mut built = build_request(&draft, &env, &mine).map_err(refused)?;
    let api_rules = profile.after.iter().enumerate();
    let api_rules =
        api_rules.map(|(n, r)| (super::rules::ApiRuleOn::Api, None, n as u32, r.clone()));
    built.rules.splice(0..0, api_rules);
    // The jar's cookies first; the request's own and the credential's win (DOC-30 OQ 24).
    let jar = handle.value.cookies.pairs(&env.id, &built.url.url());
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
    if let Some(sign) = built.sign.take() {
        let hash = super::schemes::payload_hash(built.body.clone())
            .await
            .map_err(|e| {
                ToolError::invalid(
                    TOOL,
                    "request.body",
                    format!("a file could not be read: {e}"),
                )
            })?;
        if built
            .headers
            .iter()
            .any(|(h, _)| h.eq_ignore_ascii_case("authorization"))
        {
            built.replaced.push("Authorization".into());
        }
        let authorization = sign.sign(
            &method,
            &mut built.url.path_query,
            &host_header(&built.url.base),
            &mut built.headers,
            &hash,
            time::OffsetDateTime::now_utc(),
        );
        built.secrets.push(authorization);
        built.secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
    }
    notes.push(("endpoint", built.endpoint.clone()));
    if write && env.protected && input.protected_confirmed != Some(true) {
        return Err(ToolError::invalid(
            TOOL,
            "protectedConfirmed",
            format!(
                "{} is protected: confirm sending {method} {} to it",
                env.name,
                built.url.path()
            ),
        )
        .into());
    }
    notes.push(("credential", built.applied.whose.as_str().to_owned()));
    let _flight = Flight::start(&user, &profile_id)?;

    let bytes_out: u64 = built
        .body
        .iter()
        .map(|p| match p {
            Piece::Bytes(b) => b.len() as u64,
            Piece::File(f) => f.size,
        })
        .sum();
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
        "https" => Some(Arc::new(super::client::tls_config(&profile)?)),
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
    if built.login.is_some()
        && built
            .headers
            .iter()
            .any(|(h, _)| h.eq_ignore_ascii_case("authorization"))
    {
        built.replaced.push("Authorization".into());
    }
    let parent = ambidex::CallScope::current()
        .map(|s| s.correlation_id().to_owned())
        .unwrap_or_default();
    let mut login_used = None;
    let mut sent_at = 0;
    let mut answer = None;
    for again in [false, true] {
        if let Some(login) = &built.login {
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
                &handle.value.tokens,
                login,
                again,
                left(),
            )
            .await?;
            let bearer = format!("Bearer {}", got.access);
            built
                .headers
                .retain(|(h, _)| !h.eq_ignore_ascii_case("authorization"));
            built.headers.push(("Authorization".into(), bearer.clone()));
            built.secrets.extend([got.access, bearer]);
            built.secrets.sort_by_key(|s| std::cmp::Reverse(s.len()));
            login_used = Some(ApiLoginUsed {
                fetched_at: u64::try_from(got.fetched_at_ms).unwrap_or(0),
                unencrypted: login.settings.token_url.trim_start().starts_with("http:"),
                resent: again,
            });
        }
        let request = request_of(&method, &built, bytes_out, !files.is_empty())?;
        sent_at = u64::try_from(super::cookies::now_ms()).unwrap_or(0);
        let connector = super::client::connector(&profile, via.clone());
        let got = super::http::exchange(connector, tls.clone(), &built.url.url(), request, left())
            .await?;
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
                let answers: Vec<_> = challenges
                    .iter()
                    .map(|c| {
                        super::digest::answer(
                            c,
                            &method,
                            &built.url.path_query,
                            user,
                            password,
                            &cnonce,
                        )
                    })
                    .collect();
                // The strongest one this server can answer; refused only if none.
                let pick = answers.iter().position(Result::is_ok).unwrap_or(0);
                answers
                    .into_iter()
                    .nth(pick)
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
        notes.push(("resent", "after 401, with a new login".to_owned()));
    }
    let answer = answer.expect("sent at least once");
    notes.push(("status", answer.status.to_string()));
    notes.push(("bytes_out", bytes_out.to_string()));
    notes.push(("bytes_in", answer.bytes_in.to_string()));

    let location = answer
        .headers
        .iter()
        .find(|(h, _)| h.eq_ignore_ascii_case("location"))
        .map(|(_, v)| v.clone());
    let redirect = location
        .filter(|_| (300..400).contains(&answer.status))
        .map(|location| {
            let base = Url::parse(env.base_url.trim()).ok();
            ApiRedirect {
                follow: base.and_then(|b| build::follow_path(&b, &built.url.url(), &location)),
                location,
            }
        });
    let set_cookies: Vec<&str> = answer
        .headers
        .iter()
        .filter(|(h, _)| h.eq_ignore_ascii_case("set-cookie"))
        .map(|(_, v)| v.as_str())
        .collect();
    let cookies_set = handle
        .value
        .cookies
        .store(&env.id, &built.url.url(), &set_cookies);
    let total = answer.body.len();
    let body = Arc::new(answer.body);
    let response_id =
        (total > INLINE_BYTES).then(|| handle.value.responses.keep(Arc::clone(&body)));
    let masked_url = mask(&built.url.as_string(), &built.secrets);
    let request_line = format!(
        "{method} {} HTTP/1.1",
        mask(&built.url.path_query, &built.secrets)
    );
    let mut request_headers = vec![ApiHeaderValue {
        name: "Host".into(),
        value: host_header(&built.url.base),
        off: false,
    }];
    request_headers.extend(built.headers.iter().map(|(name, value)| ApiHeaderValue {
        name: name.clone(),
        value: mask(value, &built.secrets),
        off: false,
    }));
    let mut out = ApiSendOutput {
        status: answer.status,
        reason: answer.reason.clone(),
        headers: answer
            .headers
            .iter()
            .map(|(name, value)| ApiHeaderValue {
                name: name.clone(),
                value: value.clone(),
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
        url: masked_url,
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
        timeline: ApiTimeline {
            request_line,
            request_headers,
            bytes_out,
            response_line: format!("HTTP/1.1 {} {}", answer.status, answer.reason)
                .trim_end()
                .to_owned(),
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
    if let Some(spec) = mine.spec.clone().filter(|_| !built.endpoint.is_empty()) {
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
    if !built.rules.is_empty() {
        let cookies: Vec<(String, String)> = out
            .cookies_set
            .iter()
            .map(|c| (c.name.clone(), c.value.clone()))
            .collect();
        let value = super::rules::input(answer.status, &answer.headers, &cookies, &body);
        let ran = run_rules(&built.rules, value).await;
        let (mut results, set) = super::rules::outcome(&built.rules, &ran);
        if !set.is_empty() {
            let names: Vec<&str> = set.iter().map(|s| s.name.as_str()).collect();
            notes.push(("variables_set", names.join(", ")));
            let (store, profile_id, user, env_id) = (
                Arc::clone(&store),
                profile_id.clone(),
                user.clone(),
                env.id.clone(),
            );
            let kept = blocking(move || {
                let plain: Vec<(String, String)> = set
                    .iter()
                    .filter(|s| !s.secret)
                    .map(|s| (s.name.clone(), s.value.clone()))
                    .collect();
                if !plain.is_empty() {
                    super::prefs::set_variables(&store, &profile_id, &user, &env_id, &plain)?;
                }
                for s in set.into_iter().filter(|s| s.secret) {
                    let field = format!("environments.{env_id}.variables.{}", s.name);
                    super::mine_secrets::put(&store, &profile_id, &user, &field, s.value)?;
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

    // History (DOC-30 OQ 23): the request as sent, credentials and cookie values masked; the
    // response only when I keep them, with the send's secrets masked in it too (an API may echo
    // them back, and history is plain at rest).
    let detail = super::history::ApiHistoryDetail {
        entry: super::history::ApiHistoryEntry {
            id: String::new(),
            at: sent_at,
            environment: env.id.clone(),
            method: method.clone(),
            url: out.url.clone(),
            endpoint: (!built.endpoint.is_empty()).then(|| built.endpoint.clone()),
            status: out.status,
            reason: out.reason.clone(),
            total_ms: answer.total_ms,
            bytes_out,
            bytes_in: answer.bytes_in,
            credential: out.credential.clone(),
            has_response: false,
        },
        request: ApiItemDraft {
            body: draft.body.map(super::requests::ApiBody::without_uploads),
            ..draft
        },
        request_line: out.timeline.request_line.clone(),
        request_headers: super::history::kept_headers(&out.timeline.request_headers),
        response_headers: Vec::new(),
        body_base64: None,
    };
    let response = mine.prefs.history_bodies.then(|| {
        let mut hide = built.secrets.clone();
        // shortcut: a jar cookie value under 8 bytes is left in a kept body so it stays readable;
        // session ids are longer.
        hide.extend(jar.iter().map(|(_, v)| v.clone()).filter(|v| v.len() >= 8));
        hide.sort_by_key(|s| std::cmp::Reverse(s.len()));
        let headers = super::history::kept_headers(&out.headers)
            .into_iter()
            .map(|h| ApiHeaderValue {
                value: mask(&h.value, &hide),
                ..h
            })
            .collect();
        let body = (!answer.cut && total <= crate::store::api_mine::MAX_HISTORY_BODY)
            .then(|| super::history::mask_bytes(&body, &hide));
        (headers, body)
    });
    out.in_history = blocking(move || {
        Ok(super::history::record(
            &store,
            &profile_id,
            &user,
            detail,
            response,
        ))
    })
    .await
    .unwrap_or(false);
    Ok(out)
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
            "request.headers.value",
            "request.params[in=header|cookie].value",
            "request.body.text",
            "request.body.form.value",
            "request.body.graphql.query",
            "request.body.graphql.variables",
        ],
        timeout_default = "5m",
        timeout_max = "6m",
    )]
    async fn read(&self, ctx: Ctx, input: ApiSendInput) -> ToolResult<ApiSendOutput> {
        send(&self.0, &self.1, &ctx, input, false).await
    }

    /// Sends a `POST`, `PUT`, `PATCH` or `DELETE` (DOC-30 §3.9.3): no typed confirmation; a
    /// protected environment needs `protectedConfirmed`.
    #[rpc::mutation(
        perm = "api.write",
        risk = Risk::Write,
        redact = [
            "request.headers.value",
            "request.params[in=header|cookie].value",
            "request.body.text",
            "request.body.form.value",
            "request.body.graphql.query",
            "request.body.graphql.variables",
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

#[cfg(test)]
mod tests;
