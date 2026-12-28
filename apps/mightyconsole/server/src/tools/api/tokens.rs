//! Tokens the server asks for (DOC-30 §3.16, §3.17.1): OAuth 2 client credentials and password
//! grants. A token is kept in memory per connection, environment and scheme, never in the store
//! or the browser, and dropped at disconnect (OQ 35). It is asked for again when it is missing,
//! expires within 30 seconds, was given for other settings, another base URL or other secrets,
//! or the API answered 401 with it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD};
use serde_json::Value;

use sha2::{Digest as _, Sha256};

use super::auth::Place;
use super::schemes::{ClientAuth, OAuth2, OAuth2ParamIn};

/// A token expiring this soon is asked for again before a send.
const EARLY_MS: i64 = 30_000;
/// The lifetime of a token whose answer says none (§3.17.1).
const DEFAULT_LIFETIME_MS: i64 = 15 * 60 * 1000;
/// The `error` codes of RFC 6749 §5.2 and, for a device code, RFC 8628 §3.5.
const KNOWN_ERRORS: [&str; 10] = [
    "authorization_pending",
    "slow_down",
    "access_denied",
    "expired_token",
    "invalid_request",
    "invalid_client",
    "invalid_grant",
    "unauthorized_client",
    "unsupported_grant_type",
    "invalid_scope",
];
/// The part of the endpoint's `error_description` shown.
const MAX_DESCRIPTION: usize = 200;

/// What a send needs to log in: where the token comes from and where it goes.
pub struct Login {
    pub kind: Kind,
    pub place: Place,
    /// Before the token, `Bearer ` with its space.
    pub prefix: String,
    /// The secrets it uses, masked wherever they are echoed.
    pub secrets: Vec<String>,
    /// A hash of the settings, whose they are and the secrets' values (never the values): a
    /// rotated secret is not served a token got with the old one.
    pub fingerprint: String,
}

pub enum Kind {
    OAuth(Box<OAuth>),
    /// A login request of the API (DOC-30 OQ 71).
    Request(Box<super::login::Filled>),
}

/// An OAuth 2 scheme with its secrets filled in.
pub struct OAuth {
    pub settings: OAuth2,
    pub how: How,
    pub client_secret: Option<String>,
}

/// How the first token is got.
pub enum How {
    ClientCredentials,
    Password {
        username: String,
        password: String,
    },
    /// The person signs in at the provider ([`super::sign_in`]).
    Browser,
    /// The person types a code on another device.
    Device,
}

/// Which request to the token endpoint is made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Grant {
    /// The scheme's own: client credentials, password or its login request.
    Login,
    Refresh(String),
    /// The code the browser brought back.
    Code {
        code: String,
        verifier: String,
        redirect_uri: String,
    },
    /// The device code.
    Device(String),
}

impl Grant {
    /// For the audit.
    pub fn name(&self, login: &Login) -> &'static str {
        match (self, &login.kind) {
            (Grant::Refresh(_), _) => "refresh_token",
            (Grant::Code { .. }, _) => "authorization_code",
            (Grant::Device(_), _) => "device_code",
            (Grant::Login, Kind::Request(_)) => "login_request",
            (Grant::Login, Kind::OAuth(o)) => match o.how {
                How::Password { .. } => "password",
                _ => "client_credentials",
            },
        }
    }
}

impl Login {
    /// Whether only the person can get the first token: nobody is asked in their place.
    pub fn interactive(&self) -> bool {
        matches!(&self.kind, Kind::OAuth(o) if matches!(o.how, How::Browser | How::Device))
    }

    /// The address asked for `grant`.
    pub fn url(&self, grant: &Grant) -> &str {
        match (&self.kind, grant) {
            (Kind::Request(r), _) => &r.url,
            (Kind::OAuth(o), Grant::Refresh(_)) => o
                .settings
                .refresh_url
                .as_ref()
                .unwrap_or(&o.settings.token_url),
            (Kind::OAuth(o), _) => &o.settings.token_url,
        }
    }

    /// The token as it is sent.
    pub fn value(&self, token: &str) -> String {
        format!("{}{token}", self.prefix)
    }
}

type Form = Vec<(String, String)>;

impl OAuth {
    /// The form of `grant` and the `Authorization` value of the client, if it goes there.
    pub fn form(&self, grant: &Grant) -> (Form, Option<String>) {
        let s = &self.settings;
        let mut form = Form::new();
        let mut put = |name: &str, value: &str| form.push((name.to_owned(), value.to_owned()));
        let mut extra = OAuth2ParamIn::Token;
        match grant {
            Grant::Refresh(token) => {
                put("grant_type", "refresh_token");
                put("refresh_token", token);
                extra = OAuth2ParamIn::Refresh;
            }
            Grant::Code {
                code,
                verifier,
                redirect_uri,
            } => {
                put("grant_type", "authorization_code");
                put("code", code);
                put("redirect_uri", redirect_uri);
                put("code_verifier", verifier);
            }
            Grant::Device(code) => {
                put("grant_type", "urn:ietf:params:oauth:grant-type:device_code");
                put("device_code", code);
            }
            Grant::Login => {
                match &self.how {
                    How::Password { username, password } => {
                        put("grant_type", "password");
                        put("username", username);
                        put("password", password);
                    }
                    _ => put("grant_type", "client_credentials"),
                }
                self.asks(&mut form);
            }
        }
        if let (Some(resource), false) = (&s.resource, *grant == Grant::Login) {
            form.push(("resource".into(), resource.clone()));
        }
        self.add(&mut form, extra);
        let basic = self.client(&mut form);
        (form, basic)
    }

    /// What is asked for: the scope, the audience and the resource.
    fn asks(&self, form: &mut Form) {
        let s = &self.settings;
        let scope = Some(s.scopes.join(" ")).filter(|s| !s.is_empty());
        for (name, value) in [
            ("scope", &scope),
            ("audience", &s.audience),
            ("resource", &s.resource),
        ] {
            if let Some(value) = value {
                form.push((name.into(), value.clone()));
            }
        }
    }

    fn add(&self, form: &mut Form, place: OAuth2ParamIn) {
        let extra = self.settings.extra.iter().filter(|p| p.place == place);
        form.extend(extra.map(|p| (p.name.clone(), p.value.clone())));
    }

    /// Names the client: its `Authorization` value, else in the form.
    fn client(&self, form: &mut Form) -> Option<String> {
        let id = &self.settings.client_id;
        match (self.settings.client_auth, &self.client_secret) {
            // RFC 6749 §2.3.1: each form-encoded, then joined.
            (ClientAuth::Basic, Some(secret)) => {
                let encode = |t: &str| {
                    url::form_urlencoded::byte_serialize(t.as_bytes()).collect::<String>()
                };
                Some(format!(
                    "Basic {}",
                    BASE64.encode(format!("{}:{}", encode(id), encode(secret)))
                ))
            }
            (ClientAuth::Body, Some(secret)) => {
                form.push(("client_id".into(), id.clone()));
                form.push(("client_secret".into(), secret.clone()));
                None
            }
            // A public client names itself.
            (_, None) => {
                form.push(("client_id".into(), id.clone()));
                None
            }
        }
    }

    /// The form that asks for a device code (RFC 8628 §3.1).
    pub fn device_form(&self) -> (Form, Option<String>) {
        let mut form = Form::new();
        self.asks(&mut form);
        self.add(&mut form, OAuth2ParamIn::SignIn);
        let basic = self.client(&mut form);
        (form, basic)
    }

    /// The provider's sign-in page for one sign-in: always with PKCE and S256 (DOC-40 §3.2).
    pub fn sign_in_url(
        &self,
        page: &url::Url,
        redirect: &str,
        state: &str,
        verifier: &str,
    ) -> url::Url {
        let mut form: Form = [
            ("response_type", "code"),
            ("client_id", self.settings.client_id.as_str()),
            ("redirect_uri", redirect),
            ("state", state),
            (
                "code_challenge",
                &URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes())),
            ),
            ("code_challenge_method", "S256"),
        ]
        .map(|(n, v)| (n.to_owned(), v.to_owned()))
        .into();
        self.asks(&mut form);
        self.add(&mut form, OAuth2ParamIn::SignIn);
        let mut url = page.clone();
        url.query_pairs_mut().extend_pairs(&form);
        url
    }
}

/// The token endpoint's answer, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub access: String,
    pub refresh: Option<String>,
    pub expires_at_ms: i64,
    /// The scopes given, when the answer says them.
    pub scope: Option<String>,
}

/// A refused answer: what the person sees (masked) and the audit's code (no text of the
/// endpoint's but the RFCs' `error` codes).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failed {
    pub message: String,
    pub code: String,
}

/// The code of a request that got no answer.
pub const UNREACHABLE: &str = "unreachable";
/// The code of an answer without the ID token asked for.
const NO_ID_TOKEN: &str = "no id_token";
/// The code when only the person can go on.
pub const SIGN_IN: &str = "sign_in";

impl Failed {
    fn sign_in(scheme: &str) -> Failed {
        Failed {
            message: format!(
                "{scheme}: sign in first, there is no token of yours that can be used"
            ),
            code: SIGN_IN.into(),
        }
    }

    /// Whether the provider refused the refresh token itself, or gives nothing to send for it (an
    /// ID token need not come with a refresh): only a new sign-in helps.
    fn ends_the_sign_in(&self) -> bool {
        ["invalid_grant", NO_ID_TOKEN].contains(&self.code.as_str())
    }
}

/// The claims of `token` when it is a JWT.
fn jwt_claims(token: &str) -> Option<Value> {
    let mut parts = token.split('.');
    let (_, claims, _) = (parts.next()?, parts.next()?, parts.next()?);
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(claims).ok()?).ok()?;
    claims.is_object().then_some(claims)
}

/// The `exp` of `token` when it is a JWT, in ms.
fn jwt_exp_ms(token: &str) -> Option<i64> {
    jwt_claims(token)?["exp"].as_i64()?.checked_mul(1000)
}

/// When a token got at `now_ms` ends: `seconds` later, else at its `exp`, else in 15 minutes.
pub fn expires(token: &str, seconds: Option<i64>, now_ms: i64) -> i64 {
    seconds
        .and_then(|s| s.checked_mul(1000))
        .map(|ms| now_ms.saturating_add(ms))
        .or_else(|| jwt_exp_ms(token))
        .unwrap_or(now_ms + DEFAULT_LIFETIME_MS)
}

/// Reads the answer `status` `body` of the token endpoint at `now_ms`; text it echoes is masked
/// with `secrets`. `id_token`: that one is sent, not the access token.
pub fn read(
    status: u16,
    body: &[u8],
    now_ms: i64,
    secrets: &[String],
    id_token: bool,
) -> Result<Answer, Failed> {
    let mask = |text: &str| {
        secrets
            .iter()
            .filter(|s| !s.is_empty())
            .fold(text.to_owned(), |m, s| m.replace(s, "•••"))
    };
    let failed = |message: String, code: &str| Failed {
        message: mask(&message),
        code: code.to_owned(),
    };
    if (300..400).contains(&status) {
        return Err(failed(
            format!("the token endpoint answered {status}: a redirect is not followed"),
            "redirect",
        ));
    }
    let json: Option<Value> = serde_json::from_slice(body).ok();
    if !(200..300).contains(&status) {
        let error = json.as_ref().and_then(|j| j["error"].as_str());
        let description = json.as_ref().and_then(|j| j["error_description"].as_str());
        let mut message = format!("the token endpoint answered {status}");
        if let Some(error) = error {
            message.push_str(&format!(": {}", clip(&mask(error), 64)));
        }
        // Masked before it is cut, so that a secret across the cut does not show in part.
        if let Some(description) = description {
            message.push_str(&format!(" ({})", clip(&mask(description), MAX_DESCRIPTION)));
        }
        // The audit records the RFCs' codes only, never the endpoint's own text.
        let code = error
            .filter(|e| KNOWN_ERRORS.contains(e))
            .map_or_else(|| format!("status {status}"), str::to_owned);
        return Err(failed(message, &code));
    }
    let Some(json) = json.filter(Value::is_object) else {
        return Err(failed(
            "the token endpoint's answer is not a JSON object".into(),
            "not json",
        ));
    };
    let (field, missing) = match id_token {
        true => ("id_token", NO_ID_TOKEN),
        false => ("access_token", "no access_token"),
    };
    let access = json[field].as_str().unwrap_or_default();
    if access.is_empty() {
        return Err(failed(
            format!("the token endpoint's answer has {missing}"),
            missing,
        ));
    }
    match json["token_type"].as_str() {
        None => {}
        Some(kind) if kind.eq_ignore_ascii_case("bearer") => {}
        Some(kind) => {
            return Err(failed(
                format!(
                    "the token is of type {}: only Bearer is sent",
                    clip(&mask(kind), 32)
                ),
                "token_type",
            ));
        }
    }
    let seconds = match &json["expires_in"] {
        Value::Number(n) => n.as_i64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    };
    // `expires_in` is the access token's: an ID token says its own end.
    let seconds = seconds.filter(|_| !id_token || jwt_exp_ms(access).is_none());
    Ok(Answer {
        access: access.to_owned(),
        refresh: json["refresh_token"]
            .as_str()
            .filter(|r| !r.is_empty())
            .map(str::to_owned),
        expires_at_ms: expires(access, seconds, now_ms),
        scope: json["scope"].as_str().map(|s| clip(s, 2048)),
    })
}

pub fn clip(text: &str, max: usize) -> String {
    text.chars()
        .take(max)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

#[derive(Clone)]
struct Held {
    answer: Answer,
    fingerprint: String,
    fetched_at_ms: i64,
}

/// A slot: its token, and its last failed login (for which fingerprint, when).
#[derive(Default)]
struct State {
    held: Option<Held>,
    failed: Option<(String, i64, Failed)>,
    /// Counts what a person did to it: a login under way then does not put its token over that.
    changed: u64,
}

#[derive(Default)]
struct Slot {
    /// Held for a moment only, so that saying or dropping what is held never waits for a login.
    state: Mutex<State>,
    /// Held by the one that asks for a token.
    asking: tokio::sync::Mutex<()>,
}

impl Slot {
    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// What is said of a held token: never its value.
#[derive(Debug, Clone, PartialEq)]
pub struct TokenState {
    pub fetched_at_ms: i64,
    pub expires_at_ms: i64,
    pub refreshes: bool,
    pub scope: Option<String>,
    pub claims: Option<Value>,
}

/// A token for a send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Got {
    pub access: String,
    pub fetched_at_ms: i64,
}

impl TokenState {
    /// Whether a send can use it at `now_ms`, refreshed or as it is.
    pub fn usable(&self, now_ms: i64) -> bool {
        self.refreshes || self.expires_at_ms.saturating_sub(now_ms) > EARLY_MS
    }
}

/// The tokens of one connection, by (environment, scheme). Each slot has its own lock, so that
/// sends at once wait for one login rather than each logging in (and locking the account).
#[derive(Default)]
pub struct Tokens(Mutex<HashMap<(String, String), Arc<Slot>>>);

impl Tokens {
    fn slot(&self, env: &str, scheme: &str) -> Arc<Slot> {
        let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
        Arc::clone(all.entry((env.to_owned(), scheme.to_owned())).or_default())
    }

    /// Keeps the token a person's sign-in gave.
    pub fn put(&self, env: &str, scheme: &str, fingerprint: &str, now_ms: i64, answer: Answer) {
        let slot = self.slot(env, scheme);
        let mut state = slot.state();
        state.held = Some(Held {
            answer,
            fingerprint: fingerprint.to_owned(),
            fetched_at_ms: now_ms,
        });
        state.failed = None;
        state.changed += 1;
    }

    /// Drops the token of `scheme` in `env`; whether there was one.
    pub fn clear(&self, env: &str, scheme: &str) -> bool {
        let slot = self.slot(env, scheme);
        let mut state = slot.state();
        state.changed += 1;
        state.held.take().is_some()
    }

    /// The token held for `fingerprint`, as it may be shown.
    pub fn state(&self, env: &str, scheme: &str, fingerprint: &str) -> Option<TokenState> {
        let slot = self.slot(env, scheme);
        let state = slot.state();
        let held = state
            .held
            .as_ref()
            .filter(|h| h.fingerprint == fingerprint)?;
        Some(TokenState {
            fetched_at_ms: held.fetched_at_ms,
            expires_at_ms: held.answer.expires_at_ms,
            refreshes: held.answer.refresh.is_some(),
            scope: held.answer.scope.clone(),
            claims: jwt_claims(&held.answer.access),
        })
    }

    /// The token of `scheme` in `env` for `fingerprint`: the one held, else got by `fetch` (a
    /// refresh first when one was given, a login when it fails). `again`: the API refused the
    /// held one, so a login is made whatever is held. A login that failed while this call waited
    /// for the slot is its answer too: sends at once make one failed login, not one each (a
    /// password grant failing again and again can lock the account). `interactive`: only the
    /// person can log in, so a refused token is refreshed at most, and what they signed in for is
    /// kept until the provider refuses the refresh token itself.
    pub async fn get<F, Fut>(
        &self,
        (env, scheme): (&str, &str),
        fingerprint: &str,
        now_ms: impl Fn() -> i64,
        again: bool,
        interactive: bool,
        fetch: F,
    ) -> Result<Got, Failed>
    where
        F: Fn(Grant) -> Fut,
        Fut: Future<Output = Result<Answer, Failed>>,
    {
        let slot = self.slot(env, scheme);
        let asked_at = now_ms();
        let _asking = slot.asking.lock().await;
        let (mine, changed) = {
            let state = slot.state();
            if let Some((failed_for, at, failed)) = &state.failed
                && failed_for == fingerprint
                && *at >= asked_at
            {
                return Err(failed.clone());
            }
            let held = state.held.clone();
            (held.filter(|h| h.fingerprint == fingerprint), state.changed)
        };
        if let Some(h) = &mine
            && !again
            && h.answer.expires_at_ms.saturating_sub(now_ms()) > EARLY_MS
        {
            return Ok(Got {
                access: h.answer.access.clone(),
                fetched_at_ms: h.fetched_at_ms,
            });
        }
        let refresh = mine
            .and_then(|h| h.answer.refresh)
            .filter(|_| !again || interactive);
        // Whether what is held stays when this fails.
        let mut keep = interactive;
        let answer = match &refresh {
            Some(token) => match fetch(Grant::Refresh(token.clone())).await {
                // A refresh answer that gives no new refresh token keeps the old one.
                Ok(mut a) => {
                    a.refresh = a.refresh.or(refresh);
                    Ok(a)
                }
                Err(e) if interactive && e.ends_the_sign_in() => {
                    keep = false;
                    Err(Failed {
                        message: format!("{scheme}: sign in again: {}", e.message),
                        code: SIGN_IN.into(),
                    })
                }
                Err(e) if interactive => Err(e),
                Err(_) => fetch(Grant::Login).await,
            },
            // Refused by one endpoint, a token held may do for others: it stays.
            None if interactive => Err(Failed::sign_in(scheme)),
            None => fetch(Grant::Login).await,
        };
        let now = now_ms();
        let mut state = slot.state();
        // The person signed in again or dropped the token meanwhile: that stands.
        let mine = state.changed == changed;
        match answer {
            Ok(answer) => {
                let got = Got {
                    access: answer.access.clone(),
                    fetched_at_ms: now,
                };
                if mine {
                    state.failed = None;
                    state.held = Some(Held {
                        answer,
                        fingerprint: fingerprint.to_owned(),
                        fetched_at_ms: now,
                    });
                }
                Ok(got)
            }
            Err(failed) => {
                if mine {
                    if !keep {
                        state.held = None;
                    }
                    state.failed = Some((fingerprint.to_owned(), now, failed.clone()));
                }
                Err(failed)
            }
        }
    }
}

#[cfg(test)]
mod tests;
