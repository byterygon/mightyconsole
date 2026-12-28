//! Signing in at an identity provider (DOC-40 §3.2): in a browser window with an authorization
//! code and PKCE, or with a code typed on another device (RFC 8628). `api.signIn.start` begins
//! one, `api.signIn.watch` waits for its end and asks for the token, which stays in the
//! connection's memory ([`super::tokens`]); `api.tokens.*` says what is held and drops it.
//!
//! Two HTTP routes, under the base path:
//!
//! - `GET /auth/api/start?id=`: only for the browser session that asked, once. Sets a cookie that
//!   lives as long as the sign-in and goes to the provider.
//! - `GET /auth/api/callback`: works without a session, whose cookie another site's redirect does
//!   not carry. The state is taken once and must come with that cookie; an `iss` must be the
//!   provider's (RFC 9207). The code goes to the tab that waits, never to a page.
//!
//! A code, state, verifier, device code or token is never logged, audited or shown.

use std::collections::{BTreeSet, HashMap};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use ambidex::{Ctx, EventSink, rpc};
use ambidex_axum::LoginSessions;
use ambidex_axum::web::{self, SameSite};
use axum::extract::rejection::QueryRejection;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use tokio::sync::Notify;
use tokio_util::sync::CancellationToken;
use ts_rs::TS;
use url::Url;

use super::auth::Whose;
use super::cookies::now_ms;
use super::schemes::Prepared;
use super::send::{Ready, origin, ready_for, refused, token, token_login};
use super::tokens::{Failed, Grant, How, Kind, Login, UNREACHABLE, clip, read};
use super::{TOOL, conn};
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult, random_id};

/// Sign-ins of one person that wait at once, and how long one waits (DOC-40 §8).
pub const MAX_WAITING: usize = 5;
pub const WAITS_MS: i64 = 10 * 60 * 1000;
/// Polling a provider for a device's sign-in: never more often.
const LEAST_POLL: Duration = Duration::from_secs(5);
/// One request to a provider: under the 30 s of a call, so that the call says what went wrong.
const ASK_TIMEOUT: Duration = Duration::from_secs(20);

/// What a sign-in waits for.
enum What {
    Browser {
        /// The provider's page, with this sign-in's parameters.
        page: Url,
        state: String,
        verifier: String,
        /// What `iss` must be; without one, of the page's origin.
        issuer: Option<String>,
    },
    Device {
        code: String,
        /// Longer after each `slow_down`; kept for a tab that watches again.
        every: Mutex<Duration>,
    },
}

/// How far the browser is.
#[derive(Default)]
struct Moves {
    /// The hash of the cookie given with the redirect to the provider.
    bound: Option<[u8; 32]>,
    /// The state was taken: a second answer is refused.
    taken: bool,
    /// The code, or why there is none; the watcher takes it.
    answer: Option<Result<String, String>>,
    /// A watcher took the code: it works once, so another one cannot go on.
    spent: bool,
}

struct Waiting {
    user: String,
    /// The login session of the tab that asked.
    session: String,
    conn_id: String,
    profile_id: String,
    environment: String,
    scheme: String,
    provider: String,
    target: security_types::TargetRef,
    /// The login's settings and secrets then: a token is not asked for with others.
    fingerprint: String,
    ends_ms: i64,
    what: What,
    moves: Mutex<Moves>,
    moved: Notify,
    cancelled: CancellationToken,
    /// Held by the watcher, one at a time.
    turn: tokio::sync::Mutex<()>,
    watched: AtomicBool,
}

impl Waiting {
    fn moves(&self) -> MutexGuard<'_, Moves> {
        self.moves.lock().unwrap_or_else(|e| e.into_inner())
    }
}

fn hash(text: &str) -> [u8; 32] {
    Sha256::digest(text.as_bytes()).into()
}

/// 32 random bytes, as an address and a cookie can hold them.
fn random() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("OS randomness");
    URL_SAFE_NO_PAD.encode(bytes)
}

/// The login session of a call: a tab's own session is `<login session>.<random>`.
fn login_session(ctx: &Ctx) -> String {
    let id = &ctx.session().id;
    id.split_once('.')
        .map_or(id.as_str(), |(s, _)| s)
        .to_owned()
}

/// Whether `iss` is the provider's: the one its settings name, else of its page's origin.
fn is_issuer(iss: &str, named: Option<&str>, page: &Url) -> bool {
    match named {
        Some(named) => iss == named,
        None => page.has_host() && Url::parse(iss).is_ok_and(|iss| iss.origin() == page.origin()),
    }
}

/// The sign-ins of the server that wait. In memory only.
pub struct SignIns {
    /// `<public origin><base path>/auth/api/callback`: the one address to register at a provider.
    redirect_uri: String,
    base_path: String,
    /// The cookie's name, before the sign-in's id.
    cookie: String,
    all: Mutex<HashMap<String, Arc<Waiting>>>,
}

impl SignIns {
    pub fn new(public_origin: &str, base_path: &str, cookie: &str) -> SignIns {
        SignIns {
            redirect_uri: format!("{public_origin}{base_path}/auth/api/callback"),
            base_path: base_path.to_owned(),
            cookie: cookie.to_owned(),
            all: Mutex::default(),
        }
    }

    /// Those that still wait at `now`.
    fn live(&self, now: i64) -> MutexGuard<'_, HashMap<String, Arc<Waiting>>> {
        let mut all = self.all.lock().unwrap_or_else(|e| e.into_inner());
        all.retain(|_, w| w.ends_ms > now);
        all
    }

    /// Adds one. A person's sixth takes the place of their oldest that no tab waits for.
    fn add(&self, waiting: Waiting, now: i64) -> Result<String, ToolError> {
        let mut all = self.live(now);
        let mine = |w: &Waiting| w.user == waiting.user;
        if all.values().filter(|w| mine(w)).count() >= MAX_WAITING {
            let left = all
                .iter()
                .filter(|(_, w)| mine(w) && !w.watched.load(Ordering::Relaxed))
                .min_by_key(|(_, w)| w.ends_ms)
                .map(|(id, _)| id.clone());
            let Some(left) = left else {
                let message =
                    format!("{MAX_WAITING} of your sign-ins wait already: finish or cancel one");
                return Err(ToolError::new(ToolErrorKind::Conflict, TOOL, message));
            };
            all.remove(&left);
        }
        let id = random_id();
        all.insert(id.clone(), Arc::new(waiting));
        Ok(id)
    }

    /// The sign-in `id` of the caller on this connection.
    fn mine(&self, ctx: &Ctx, conn_id: &str, id: &str) -> Result<Arc<Waiting>, ToolError> {
        self.live(now_ms())
            .get(id)
            .filter(|w| {
                w.user == ctx.principal().id
                    && w.session == login_session(ctx)
                    && w.conn_id == conn_id
            })
            .cloned()
            .ok_or_else(|| {
                ToolError::invalid(TOOL, "id", "this sign-in ended or expired: start it again")
            })
    }

    fn remove(&self, id: &str) {
        self.live(now_ms()).remove(id);
    }

    fn cookie_name(&self, id: &str) -> String {
        format!("{}_{id}", self.cookie)
    }

    /// Where the browser of `user`'s `session` goes for the sign-in `id`, and the cookie it takes
    /// along. Once.
    fn open(&self, id: &str, user: &str, session: &str, now: i64) -> Option<(Url, HeaderValue)> {
        let waiting = self.live(now).get(id).cloned()?;
        let What::Browser { page, .. } = &waiting.what else {
            return None;
        };
        let mut moves = waiting.moves();
        if waiting.user != user || waiting.session != session || moves.bound.is_some() {
            return None;
        }
        let binding = random();
        moves.bound = Some(hash(&binding));
        let seconds = u64::try_from((waiting.ends_ms - now) / 1000).unwrap_or(0);
        let name = self.cookie_name(id);
        // `Lax`: the provider's redirect back is another site's.
        let cookie = web::set_cookie(&name, &binding, SameSite::Lax, Some(seconds));
        Some((page.clone(), cookie))
    }

    /// Takes what a provider sent back. The cookie to remove, and whether a code goes on to the
    /// tab; `None` when no sign-in waits for this state.
    fn answer(&self, back: Back, headers: &HeaderMap, now: i64) -> Option<(HeaderValue, bool)> {
        let state = hash(back.state.as_deref()?);
        let (id, waiting) = self
            .live(now)
            .iter()
            // Hashes, so the time says nothing of the state.
            .find(|(_, w)| matches!(&w.what, What::Browser { state: s, .. } if hash(s) == state))
            .map(|(id, w)| (id.clone(), Arc::clone(w)))?;
        let What::Browser { page, issuer, .. } = &waiting.what else {
            return None;
        };
        let name = self.cookie_name(&id);
        let mut moves = waiting.moves();
        let bound = moves.bound?;
        // Once, whatever comes next.
        if std::mem::replace(&mut moves.taken, true) {
            return None;
        }
        let ours = web::cookie(headers, &name).is_some_and(|c| hash(c) == bound);
        let answer = if !ours {
            Err("the provider's answer came back in another browser".to_owned())
        } else if let Some(iss) = back
            .iss
            .as_deref()
            .filter(|iss| !is_issuer(iss, issuer.as_deref(), page))
        {
            Err(format!(
                "the answer is from another provider, {}: its settings name the issuer to expect",
                clip(iss, 200)
            ))
        } else if let Some(error) = &back.error {
            let known = |c: &char| c.is_ascii_graphic();
            let error: String = error.chars().filter(known).take(64).collect();
            Err(format!("the provider refused it: {error}"))
        } else {
            let code = back.code.filter(|c| !c.is_empty());
            code.ok_or_else(|| "the provider sent no code".to_owned())
        };
        let fine = answer.is_ok();
        moves.answer = Some(answer);
        drop(moves);
        waiting.moved.notify_one();
        Some((web::clear_cookie(&name, SameSite::Lax), fine))
    }
}

/// What a provider sends back in the address.
#[derive(Deserialize)]
struct Back {
    code: Option<String>,
    state: Option<String>,
    iss: Option<String>,
    error: Option<String>,
}

#[derive(Deserialize)]
struct StartQuery {
    id: String,
}

/// What the two routes need.
#[derive(Clone)]
struct Pages {
    sign_ins: Arc<SignIns>,
    sessions: Arc<LoginSessions>,
    session_cookie: Arc<str>,
}

/// `GET /auth/api/start` and `GET /auth/api/callback`, under the base path.
pub fn routes(
    sign_ins: Arc<SignIns>,
    sessions: Arc<LoginSessions>,
    session_cookie: &str,
) -> axum::Router {
    let base = sign_ins.base_path.clone();
    axum::Router::new()
        .route(
            &format!("{base}/auth/api/start"),
            axum::routing::get(start_page),
        )
        .route(
            &format!("{base}/auth/api/callback"),
            axum::routing::get(callback_page),
        )
        .with_state(Pages {
            sign_ins,
            sessions,
            session_cookie: session_cookie.into(),
        })
}

/// A page with one line, no script and nothing of the request in it.
fn page(status: StatusCode, title: &str, text: &str) -> Response {
    let body = format!(
        "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n\
         <title>{title}</title>\n</head>\n<body>\n<p>{text}</p>\n</body>\n</html>\n"
    );
    let mut response = (status, body).into_response();
    let headers = response.headers_mut();
    web::auth_headers(headers);
    let html = HeaderValue::from_static("text/html; charset=utf-8");
    headers.insert(header::CONTENT_TYPE, html);
    response
}

fn gone() -> Response {
    page(
        StatusCode::BAD_REQUEST,
        "Sign-in ended",
        "This sign-in ended or was used already. Close this window and start it again in \
         Mightyconsole.",
    )
}

async fn start_page(
    State(pages): State<Pages>,
    query: Result<Query<StartQuery>, QueryRejection>,
    headers: HeaderMap,
) -> Response {
    let session =
        web::cookie(&headers, &pages.session_cookie).and_then(|cookie| pages.sessions.peek(cookie));
    let Some(session) = session else {
        return page(
            StatusCode::UNAUTHORIZED,
            "Not signed in",
            "Sign in to Mightyconsole first, then start this sign-in again.",
        );
    };
    let opened = query.ok().and_then(|Query(q)| {
        pages
            .sign_ins
            .open(&q.id, &session.user, &session.id, now_ms())
    });
    let Some((to, cookie)) = opened else {
        return gone();
    };
    let Ok(to) = HeaderValue::from_str(to.as_str()) else {
        return gone();
    };
    let mut response = StatusCode::FOUND.into_response();
    let headers = response.headers_mut();
    web::auth_headers(headers);
    headers.insert(header::LOCATION, to);
    headers.insert(header::SET_COOKIE, cookie);
    response
}

async fn callback_page(
    State(pages): State<Pages>,
    query: Result<Query<Back>, QueryRejection>,
    headers: HeaderMap,
) -> Response {
    let answered = query
        .ok()
        .and_then(|Query(back)| pages.sign_ins.answer(back, &headers, now_ms()));
    let Some((cookie, fine)) = answered else {
        return gone();
    };
    let mut response = match fine {
        true => page(
            StatusCode::OK,
            "Back to Mightyconsole",
            "You can close this window. Mightyconsole goes on with the sign-in.",
        ),
        false => page(
            StatusCode::BAD_REQUEST,
            "Sign-in failed",
            "The sign-in did not succeed. Close this window: Mightyconsole says why.",
        ),
    };
    response.headers_mut().insert(header::SET_COOKIE, cookie);
    response
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSchemeInput {
    pub conn_id: String,
    pub environment: String,
    pub scheme: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSignInInput {
    pub conn_id: String,
    /// `api.signIn.start` gave it.
    pub id: String,
}

/// A sign-in that waits.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSignInStarted {
    pub id: String,
    /// The provider's origin, said before a window opens.
    pub provider: String,
    pub expires_at: u64,
    /// In a browser: the path on this server to open in a window, once.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub open: Option<String>,
    /// In a browser: the return address to register at the provider.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub redirect_uri: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub device: Option<ApiDeviceCode>,
}

/// What a person types on another device.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiDeviceCode {
    pub user_code: String,
    /// Where to type it.
    pub verification_uri: String,
    /// The same with the code in it, when the provider gives one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub verification_uri_complete: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSignInState {
    Waiting,
    Done,
    Failed,
    Expired,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSignInEvent {
    pub state: ApiSignInState,
    /// Why it failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub message: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiTokenGrant {
    ClientCredentials,
    Password,
    AuthorizationCode,
    DeviceCode,
    LoginRequest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiTokenHeld {
    None,
    Held,
    /// Ended, and nothing to refresh it with.
    Expired,
}

/// The state of a scheme's token: never its value.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTokenStatus {
    pub scheme: String,
    /// Left out when the scheme cannot be used now: `problem` says why.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub grant: Option<ApiTokenGrant>,
    /// `mine`, `api` or `none`.
    pub whose: String,
    pub state: ApiTokenHeld,
    /// The origin of who gives it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub provider: Option<String>,
    /// Those given, else those asked for.
    pub scopes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub fetched_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expires_at: Option<u64>,
    /// It is refreshed on its own.
    pub refreshes: bool,
    /// The claims of a JWT, for a token of mine only.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub claims: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTokens {
    pub tokens: Vec<ApiTokenStatus>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTokensInput {
    pub conn_id: String,
    pub environment: String,
}

fn invalid(field: &str, message: impl Into<String>) -> ToolError {
    ToolError::invalid(TOOL, field, message)
}

fn at(ms: i64) -> u64 {
    u64::try_from(ms).unwrap_or(0)
}

/// The login of `scheme`, or why it has none.
fn login_of(ready: &Ready, scheme: &str) -> Result<(Login, Whose), ToolError> {
    let prepared = token_login(scheme, &ready.mine, &ready.env).map_err(refused)?;
    match prepared {
        None => Err(invalid("scheme", "this method has no token to ask for")),
        Some(Prepared {
            login: Some(login),
            applied,
            ..
        }) => Ok((login, applied.whose)),
        Some(_) => Err(invalid(
            "scheme",
            format!("{scheme} has no credential in this environment: set yours first"),
        )),
    }
}

/// The address whose origin is the provider's: the one a person sees, else the one asked.
fn provider(login: &Login) -> String {
    let shown = match &login.kind {
        Kind::OAuth(o) => match o.how {
            How::Browser => o.settings.authorization_url.as_deref(),
            How::Device => o.settings.device_url.as_deref(),
            _ => None,
        },
        Kind::Request(_) => None,
    };
    origin(shown.unwrap_or_else(|| login.url(&Grant::Login)))
}

/// The state of the token of `scheme`.
fn status_of(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    value: &super::ApiConn,
    ready: &Ready,
    scheme: &str,
) -> ApiTokenStatus {
    let mut out = ApiTokenStatus {
        scheme: scheme.to_owned(),
        grant: None,
        whose: Whose::None.as_str().to_owned(),
        state: ApiTokenHeld::None,
        provider: None,
        scopes: Vec::new(),
        fetched_at: None,
        expires_at: None,
        refreshes: false,
        claims: None,
        problem: None,
    };
    let (login, whose) = match login_of(ready, scheme) {
        Ok(login) => login,
        Err(e) => {
            out.problem = Some(e.message);
            return out;
        }
    };
    out.whose = whose.as_str().to_owned();
    out.provider = Some(provider(&login));
    out.grant = Some(match &login.kind {
        Kind::Request(_) => ApiTokenGrant::LoginRequest,
        Kind::OAuth(o) => {
            out.scopes.clone_from(&o.settings.scopes);
            match o.how {
                How::ClientCredentials => ApiTokenGrant::ClientCredentials,
                How::Password { .. } => ApiTokenGrant::Password,
                How::Browser => ApiTokenGrant::AuthorizationCode,
                How::Device => ApiTokenGrant::DeviceCode,
            }
        }
    });
    let asked = ready.asked(hub, ctx, &value.profile_id, scheme, whose);
    let fingerprint = asked.fingerprint(&login);
    let env = &ready.env.id;
    if let Some(held) = value.tokens.state(env, scheme, &fingerprint) {
        out.state = match held.usable(now_ms()) {
            true => ApiTokenHeld::Held,
            false => ApiTokenHeld::Expired,
        };
        if let Some(scope) = held.scope {
            out.scopes = scope.split_whitespace().map(str::to_owned).collect();
        }
        out.fetched_at = Some(at(held.fetched_at_ms));
        out.expires_at = Some(at(held.expires_at_ms));
        out.refreshes = held.refreshes;
        out.claims = held.claims.filter(|_| whose == Whose::Mine);
    }
    out
}

/// What the audit says of a sign-in: identifiers and the provider's origin.
fn notes(waiting: &Waiting) -> Vec<(&'static str, String)> {
    vec![
        ("tool", TOOL.to_owned()),
        ("profile", waiting.profile_id.clone()),
        ("environment", waiting.environment.clone()),
        ("scheme", waiting.scheme.clone()),
        ("provider", waiting.provider.clone()),
    ]
}

/// The provider's answer to the request for a device code (RFC 8628 §3.2).
struct Device {
    code: String,
    every: Duration,
    ends_ms: i64,
    shown: ApiDeviceCode,
}

fn read_device(status: u16, body: &[u8], now: i64, secrets: &[String]) -> Result<Device, Failed> {
    if !(200..300).contains(&status) {
        return Err(match read(status, body, now, secrets, false) {
            Err(failed) => failed,
            Ok(_) => unreachable!("not a success"),
        });
    }
    let bad = |what: &str| Failed {
        message: format!("the provider's answer has {what}"),
        code: "device code".into(),
    };
    let json: Value = serde_json::from_slice(body).map_err(|_| bad("no JSON"))?;
    let text = |field: &str| json[field].as_str().filter(|t| !t.is_empty());
    let page = |field: &str| {
        let url = Url::parse(text(field)?).ok()?;
        let fine = matches!(url.scheme(), "http" | "https")
            && url.has_host()
            && url.username().is_empty()
            && url.password().is_none()
            && url.as_str().len() <= 2048;
        fine.then(|| String::from(url))
    };
    let code = text("device_code").ok_or_else(|| bad("no device_code"))?;
    let user_code = text("user_code").ok_or_else(|| bad("no user_code"))?;
    // Some providers wrote it as `verification_url` before the RFC.
    let verification_uri = page("verification_uri")
        .or_else(|| page("verification_url"))
        .ok_or_else(|| bad("no address to type the code at"))?;
    let lives = json["expires_in"].as_i64().unwrap_or(WAITS_MS / 1000);
    let every = json["interval"].as_u64().unwrap_or(5).min(24 * 3600);
    Ok(Device {
        code: code.to_owned(),
        every: Duration::from_secs(every).max(LEAST_POLL),
        ends_ms: now + lives.saturating_mul(1000).clamp(1, WAITS_MS),
        shown: ApiDeviceCode {
            user_code: clip(user_code, 64),
            verification_uri,
            verification_uri_complete: page("verification_uri_complete"),
        },
    })
}

/// `api.signIn.*`: signing in at a provider.
pub struct ApiSignInApi(pub Arc<Hub>, pub Arc<SignIns>);

impl ApiSignInApi {
    /// Waits for the person, then for the token; how it ended.
    async fn wait(
        &self,
        ctx: &Ctx,
        value: &super::ApiConn,
        waiting: &Waiting,
    ) -> Result<(), Failed> {
        let failed = |message: &str, code: &str| Failed {
            message: message.to_owned(),
            code: code.to_owned(),
        };
        let settings = async || {
            let mut ready = ready_for(&self.0, ctx, &waiting.profile_id, &waiting.environment)
                .await
                .map_err(|e| failed(&e.message, "access"))?;
            ready
                .parts(&self.0, ctx, value, &waiting.scheme)
                .await
                .map_err(|e| failed(&e.message, "settings"))?;
            let (login, whose) =
                login_of(&ready, &waiting.scheme).map_err(|e| failed(&e.message, "settings"))?;
            let asked = ready.asked(&self.0, ctx, &waiting.profile_id, &waiting.scheme, whose);
            if asked.fingerprint(&login) != waiting.fingerprint {
                let message = "the method was changed meanwhile: start the sign-in again";
                return Err(failed(message, "settings"));
            }
            Ok((ready, login, whose))
        };
        let answer = match &waiting.what {
            What::Browser { verifier, .. } => {
                let code = loop {
                    {
                        let mut moves = waiting.moves();
                        if let Some(answer) = moves.answer.take() {
                            moves.spent = true;
                            break answer.map_err(|why| failed(&why, "refused"))?;
                        }
                        if moves.spent {
                            let message = "the connection was lost while the token was asked for: \
                                           start the sign-in again";
                            return Err(failed(message, "interrupted"));
                        }
                    }
                    waiting.moved.notified().await;
                };
                let (ready, login, whose) = settings().await?;
                let asked = ready.asked(&self.0, ctx, &waiting.profile_id, &waiting.scheme, whose);
                self.0
                    .spend_send(&ctx.principal().id)
                    .map_err(|e| failed(&e, "budget"))?;
                let grant = Grant::Code {
                    code,
                    verifier: verifier.clone(),
                    redirect_uri: self.1.redirect_uri.clone(),
                };
                asked.ask(&login, &grant, ASK_TIMEOUT).await?
            }
            What::Device { code, every } => {
                let grant = Grant::Device(code.clone());
                let pace = || every.lock().unwrap_or_else(|e| e.into_inner());
                loop {
                    let now = *pace();
                    tokio::time::sleep(now).await;
                    // Afresh: access or the settings may have changed.
                    let (ready, login, whose) = settings().await?;
                    let asked =
                        ready.asked(&self.0, ctx, &waiting.profile_id, &waiting.scheme, whose);
                    match asked.ask(&login, &grant, ASK_TIMEOUT).await {
                        Ok(answer) => break answer,
                        Err(e) => match e.code.as_str() {
                            "authorization_pending" => {}
                            "slow_down" => *pace() = now + Duration::from_secs(5),
                            // Slower, but never faster than the provider asked.
                            UNREACHABLE => {
                                *pace() = (now * 2).min(Duration::from_secs(60)).max(now);
                            }
                            _ => return Err(e),
                        },
                    }
                }
            }
        };
        value.tokens.put(
            &waiting.environment,
            &waiting.scheme,
            &waiting.fingerprint,
            now_ms(),
            answer,
        );
        Ok(())
    }
}

#[rpc::router(namespace = "api.signIn")]
impl ApiSignInApi {
    /// Begins a sign-in: the path to open in a window, or the code to type on another device.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn start(&self, ctx: Ctx, input: ApiSchemeInput) -> ToolResult<ApiSignInStarted> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let profile_id = handle.value.profile_id.clone();
        let mut ready = ready_for(&self.0, &ctx, &profile_id, &input.environment).await?;
        let value = &handle.value;
        ready.parts(&self.0, &ctx, value, &input.scheme).await?;
        let (login, whose) = login_of(&ready, &input.scheme)?;
        let asked = ready.asked(&self.0, &ctx, &profile_id, &input.scheme, whose);
        let Kind::OAuth(oauth) = &login.kind else {
            return Err(invalid("scheme", "the server logs in here on its own").into());
        };
        let now = now_ms();
        let (what, ends_ms, device) = match oauth.how {
            How::Browser => {
                let page = oauth.settings.authorization_url.as_deref();
                let page = page
                    .and_then(|p| Url::parse(p.trim()).ok())
                    .ok_or_else(|| invalid("scheme", "the sign-in page is not an address"))?;
                let (state, verifier) = (random(), random());
                let page = oauth.sign_in_url(&page, &self.1.redirect_uri, &state, &verifier);
                let what = What::Browser {
                    page,
                    state,
                    verifier,
                    issuer: oauth.settings.issuer.clone(),
                };
                (what, now + WAITS_MS, None)
            }
            How::Device => {
                self.0
                    .spend_send(&ctx.principal().id)
                    .map_err(|e| ToolError::new(ToolErrorKind::Conflict, TOOL, e))?;
                let (form, basic) = oauth.device_form();
                let url = oauth.settings.device_url.clone().unwrap_or_default();
                let device = async {
                    let answer = asked.post(&url, &form, basic, ASK_TIMEOUT).await?;
                    read_device(answer.status, &answer.body, now, &login.secrets)
                };
                let device = device
                    .await
                    .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.message))?;
                let what = What::Device {
                    code: device.code,
                    every: Mutex::new(device.every),
                };
                (what, device.ends_ms, Some(device.shown))
            }
            _ => return Err(invalid("scheme", "the server logs in here on its own").into()),
        };
        let waiting = Waiting {
            user: ctx.principal().id.clone(),
            session: login_session(&ctx),
            conn_id: input.conn_id,
            profile_id: profile_id.clone(),
            environment: input.environment,
            scheme: input.scheme.clone(),
            provider: provider(&login),
            target: ready.target.clone(),
            fingerprint: asked.fingerprint(&login),
            ends_ms,
            what,
            moves: Mutex::default(),
            moved: Notify::new(),
            cancelled: CancellationToken::new(),
            turn: tokio::sync::Mutex::default(),
            watched: AtomicBool::new(false),
        };
        self.0.audit_notes().add(&ctx, notes(&waiting));
        let provider = waiting.provider.clone();
        let id = self.1.add(waiting, now)?;
        let in_browser = device.is_none();
        Ok(ApiSignInStarted {
            provider,
            expires_at: at(ends_ms),
            open: in_browser.then(|| format!("{}/auth/api/start?id={id}", self.1.base_path)),
            redirect_uri: in_browser.then(|| self.1.redirect_uri.clone()),
            device,
            id,
        })
    }

    /// Waits for a sign-in to end. The token is asked for here, so nothing is when the tab that
    /// asked is gone.
    #[rpc::subscription(perm = "api.read", risk = Risk::Read)]
    async fn watch(
        &self,
        ctx: Ctx,
        input: ApiSignInInput,
        events: EventSink<ApiSignInEvent>,
    ) -> ToolResult<()> {
        /// Says that no tab waits for it any more.
        struct Watched<'a>(&'a Waiting);
        impl Drop for Watched<'_> {
            fn drop(&mut self) {
                self.0.watched.store(false, Ordering::Relaxed);
            }
        }
        let (handle, _busy) =
            self.0
                .busy::<super::ApiConn>(&ctx.session().id, TOOL, &input.conn_id)?;
        let waiting = self.1.mine(&ctx, &input.conn_id, &input.id)?;
        let event = |state, message| ApiSignInEvent { state, message };
        events.send(&event(ApiSignInState::Waiting, None)).await?;
        let _turn = tokio::select! {
            biased;
            () = ctx.cancelled() => return Ok(()),
            turn = waiting.turn.lock() => turn,
        };
        waiting.watched.store(true, Ordering::Relaxed);
        let _watched = Watched(&waiting);
        let left = Duration::from_millis(at(waiting.ends_ms - now_ms()));
        let ended = tokio::select! {
            biased;
            () = ctx.cancelled() => return Ok(()),
            () = waiting.cancelled.cancelled() => (ApiSignInState::Cancelled, None),
            () = tokio::time::sleep(left) => (ApiSignInState::Expired, None),
            done = self.wait(&ctx, &handle.value, &waiting) => match done {
                Ok(()) => (ApiSignInState::Done, None),
                Err(e) if e.code == "expired_token" => (ApiSignInState::Expired, None),
                Err(e) => (ApiSignInState::Failed, Some(e)),
            },
        };
        self.1.remove(&input.id);
        let (state, failed) = ended;
        self.0.audit_event(&crate::audit::Event::ApiSignIn {
            principal: ctx.principal().clone(),
            target: Some(waiting.target.clone()),
            parent: ctx.correlation_id().to_owned(),
            fields: notes(&waiting),
            error: match (state, &failed) {
                (ApiSignInState::Done, _) => None,
                (_, Some(e)) => Some(e.code.clone()),
                (ApiSignInState::Cancelled, None) => Some("cancelled".into()),
                (_, None) => Some("expired".into()),
            },
        });
        events
            .send(&event(state, failed.map(|e| e.message)))
            .await?;
        Ok(())
    }

    /// Stops a sign-in that waits.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn cancel(&self, ctx: Ctx, input: ApiSignInInput) -> ToolResult<Empty> {
        let waiting = self.1.mine(&ctx, &input.conn_id, &input.id)?;
        self.0.audit_notes().add(&ctx, notes(&waiting));
        waiting.cancelled.cancel();
        self.1.remove(&input.id);
        Ok(Empty {})
    }
}

/// `api.tokens.*`: the tokens of a connection, by what is known of them.
pub struct ApiTokensApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.tokens")]
impl ApiTokensApi {
    /// The methods of an environment whose token the server keeps, each with its state.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn status(&self, ctx: Ctx, input: ApiTokensInput) -> ToolResult<ApiTokens> {
        let value = conn(&self.0, &ctx, &input.conn_id)?.value;
        let mut ready = ready_for(&self.0, &ctx, &value.profile_id, &input.environment).await?;
        let extra = ready.mine.extra.iter().filter(|s| s.oauth2().is_some());
        let names: BTreeSet<String> = extra
            .map(|s| s.name().to_owned())
            .chain(ready.env.logins.keys().cloned())
            .collect();
        let mut tokens = Vec::new();
        for name in names {
            // A vault that does not answer leaves the parts as they are typed: no token fits them.
            let read = ready.parts(&self.0, &ctx, &value, &name).await;
            let mut status = status_of(&self.0, &ctx, &value, &ready, &name);
            status.problem = status.problem.or(read.err().map(|e| e.message));
            tokens.push(status);
        }
        Ok(ApiTokens { tokens })
    }

    /// Gets a new token now: logs in again, or refreshes one a person signed in for.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn fetch(&self, ctx: Ctx, input: ApiSchemeInput) -> ToolResult<ApiTokenStatus> {
        let value = conn(&self.0, &ctx, &input.conn_id)?.value;
        let mut ready = ready_for(&self.0, &ctx, &value.profile_id, &input.environment).await?;
        ready.parts(&self.0, &ctx, &value, &input.scheme).await?;
        self.0.audit_notes().add(&ctx, named(&input));
        let (login, whose) = login_of(&ready, &input.scheme)?;
        self.0
            .spend_send(&ctx.principal().id)
            .map_err(|e| ToolError::new(ToolErrorKind::Conflict, TOOL, e))?;
        let asked = ready.asked(&self.0, &ctx, &value.profile_id, &input.scheme, whose);
        token(&asked, &value.tokens, &login, true, ASK_TIMEOUT).await?;
        Ok(status_of(&self.0, &ctx, &value, &ready, &input.scheme))
    }

    /// Drops the token held for a method.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn clear(&self, ctx: Ctx, input: ApiSchemeInput) -> ToolResult<Empty> {
        let value = conn(&self.0, &ctx, &input.conn_id)?.value;
        let ready = ready_for(&self.0, &ctx, &value.profile_id, &input.environment).await?;
        // One the API has: no other name is kept or audited.
        login_of(&ready, &input.scheme)?;
        self.0.audit_notes().add(&ctx, named(&input));
        value.tokens.clear(&input.environment, &input.scheme);
        Ok(Empty {})
    }
}

fn named(input: &ApiSchemeInput) -> Vec<(&'static str, String)> {
    vec![
        ("tool", TOOL.to_owned()),
        ("environment", input.environment.clone()),
        ("scheme", input.scheme.clone()),
    ]
}

#[cfg(test)]
mod tests;
