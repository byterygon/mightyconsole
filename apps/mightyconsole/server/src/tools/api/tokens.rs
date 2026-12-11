//! Tokens the server asks for (DOC-30 §3.16, §3.17.1): OAuth 2 client credentials and password
//! grants. A token is kept in memory per connection, environment and scheme, never in the store
//! or the browser, and dropped at disconnect (OQ 35). It is asked for again when it is missing,
//! expires within 30 seconds, was given for other settings, another base URL or other secrets,
//! or the API answered 401 with it.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD};
use serde_json::Value;

use super::schemes::{ClientAuth, OAuth2};

/// A token expiring this soon is asked for again before a send.
const EARLY_MS: i64 = 30_000;
/// The lifetime of a token whose answer says none (§3.17.1).
const DEFAULT_LIFETIME_MS: i64 = 15 * 60 * 1000;
/// The `error` codes of RFC 6749 §5.2.
const RFC_6749_ERRORS: [&str; 6] = [
    "invalid_request",
    "invalid_client",
    "invalid_grant",
    "unauthorized_client",
    "unsupported_grant_type",
    "invalid_scope",
];
/// The part of the endpoint's `error_description` shown.
const MAX_DESCRIPTION: usize = 200;

/// What a send needs to log in: the scheme's settings and the secrets it uses.
pub struct Login {
    pub settings: OAuth2,
    /// The password grant's username and password.
    pub password: Option<(String, String)>,
    pub client_secret: Option<String>,
    /// A hash of the settings, whose they are and the secrets' values (never the values): a
    /// rotated secret is not served a token got with the old one.
    pub fingerprint: String,
}

/// Which grant a request to the token endpoint makes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Grant {
    /// The scheme's own: client credentials or password.
    Login,
    Refresh(String),
}

impl Grant {
    pub fn name(&self, login: &Login) -> &'static str {
        match (self, &login.password) {
            (Grant::Refresh(_), _) => "refresh_token",
            (Grant::Login, Some(_)) => "password",
            (Grant::Login, None) => "client_credentials",
        }
    }
}

impl Login {
    /// The form of `grant` and the `Authorization` value of the client, if it goes there.
    pub fn form(&self, grant: &Grant) -> (Vec<(String, String)>, Option<String>) {
        let mut form = vec![("grant_type".to_owned(), grant.name(self).to_owned())];
        match grant {
            Grant::Refresh(token) => form.push(("refresh_token".into(), token.clone())),
            Grant::Login => {
                if let Some((username, password)) = &self.password {
                    form.push(("username".into(), username.clone()));
                    form.push(("password".into(), password.clone()));
                }
                if !self.settings.scopes.is_empty() {
                    form.push(("scope".into(), self.settings.scopes.join(" ")));
                }
            }
        }
        let id = &self.settings.client_id;
        let basic = match (self.settings.client_auth, &self.client_secret) {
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
        };
        (form, basic)
    }
}

/// The token endpoint's answer, read.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub access: String,
    pub refresh: Option<String>,
    pub expires_at_ms: i64,
}

/// A refused answer: what the person sees (masked) and the audit's code (no text of the
/// endpoint's but RFC 6749's `error` code).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Failed {
    pub message: String,
    pub code: String,
}

/// The `exp` of `token` when it is a JWT, in ms.
fn jwt_exp_ms(token: &str) -> Option<i64> {
    let mut parts = token.split('.');
    let (_, claims, _) = (parts.next()?, parts.next()?, parts.next()?);
    let claims: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(claims).ok()?).ok()?;
    claims["exp"].as_i64()?.checked_mul(1000)
}

/// Reads the answer `status` `body` of the token endpoint at `now_ms`; text it echoes is masked
/// with `secrets`.
pub fn read(status: u16, body: &[u8], now_ms: i64, secrets: &[&str]) -> Result<Answer, Failed> {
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
            message.push_str(&format!(": {}", clip(error, 64)));
        }
        // Masked before it is cut, so that a secret across the cut does not show in part.
        if let Some(description) = description {
            message.push_str(&format!(" ({})", clip(&mask(description), MAX_DESCRIPTION)));
        }
        // The audit records RFC 6749's codes only, never the endpoint's own text.
        let code = error
            .filter(|e| RFC_6749_ERRORS.contains(e))
            .map_or_else(|| format!("status {status}"), str::to_owned);
        return Err(failed(message, &code));
    }
    let Some(json) = json.filter(Value::is_object) else {
        return Err(failed(
            "the token endpoint's answer is not a JSON object".into(),
            "not json",
        ));
    };
    let access = json["access_token"].as_str().unwrap_or_default();
    if access.is_empty() {
        return Err(failed(
            "the token endpoint's answer has no access_token".into(),
            "no access_token",
        ));
    }
    match json["token_type"].as_str() {
        None => {}
        Some(kind) if kind.eq_ignore_ascii_case("bearer") => {}
        Some(kind) => {
            return Err(failed(
                format!(
                    "the token is of type {}: only Bearer is sent",
                    clip(kind, 32)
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
    let expires_at_ms = seconds
        .and_then(|s| s.checked_mul(1000))
        .map(|ms| now_ms.saturating_add(ms))
        .or_else(|| jwt_exp_ms(access))
        .unwrap_or(now_ms + DEFAULT_LIFETIME_MS);
    Ok(Answer {
        access: access.to_owned(),
        refresh: json["refresh_token"]
            .as_str()
            .filter(|r| !r.is_empty())
            .map(str::to_owned),
        expires_at_ms,
    })
}

fn clip(text: &str, max: usize) -> String {
    text.chars()
        .take(max)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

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
}

type Slot = Arc<tokio::sync::Mutex<State>>;

/// A token for a send.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Got {
    pub access: String,
    pub fetched_at_ms: i64,
}

/// The tokens of one connection, by (environment, scheme). Each slot has its own lock, so that
/// sends at once wait for one login rather than each logging in (and locking the account).
#[derive(Default)]
pub struct Tokens(Mutex<HashMap<(String, String), Slot>>);

impl Tokens {
    /// The token of `scheme` in `env` for `fingerprint`: the one held, else got by `fetch` (a
    /// refresh first when one was given, a login when it fails). `again`: the API refused the
    /// held one, so a login is made whatever is held. A login that failed while this call waited
    /// for the slot is its answer too: sends at once make one failed login, not one each (a
    /// password grant failing again and again can lock the account).
    pub async fn get<F, Fut>(
        &self,
        env: &str,
        scheme: &str,
        fingerprint: &str,
        now_ms: impl Fn() -> i64,
        again: bool,
        fetch: F,
    ) -> Result<Got, Failed>
    where
        F: Fn(Grant) -> Fut,
        Fut: Future<Output = Result<Answer, Failed>>,
    {
        let slot = {
            let mut all = self.0.lock().unwrap_or_else(|e| e.into_inner());
            Arc::clone(all.entry((env.to_owned(), scheme.to_owned())).or_default())
        };
        let asked_at = now_ms();
        let mut state = slot.lock().await;
        if let Some((failed_for, at, failed)) = &state.failed
            && failed_for == fingerprint
            && *at >= asked_at
        {
            return Err(failed.clone());
        }
        let held = &mut state.held;
        let mine = held.take().filter(|h| h.fingerprint == fingerprint);
        if let Some(h) = &mine
            && !again
            && h.answer.expires_at_ms - now_ms() > EARLY_MS
        {
            let got = Got {
                access: h.answer.access.clone(),
                fetched_at_ms: h.fetched_at_ms,
            };
            *held = mine;
            return Ok(got);
        }
        let refresh = mine.and_then(|h| h.answer.refresh).filter(|_| !again);
        let answer = match &refresh {
            Some(token) => match fetch(Grant::Refresh(token.clone())).await {
                // A refresh answer that gives no new refresh token keeps the old one.
                Ok(mut a) => {
                    a.refresh = a.refresh.or(refresh);
                    Ok(a)
                }
                Err(_) => fetch(Grant::Login).await,
            },
            None => fetch(Grant::Login).await,
        };
        let answer = match answer {
            Ok(answer) => answer,
            Err(failed) => {
                state.failed = Some((fingerprint.to_owned(), now_ms(), failed.clone()));
                return Err(failed);
            }
        };
        state.failed = None;
        let fetched_at_ms = now_ms();
        let got = Got {
            access: answer.access.clone(),
            fetched_at_ms,
        };
        state.held = Some(Held {
            answer,
            fingerprint: fingerprint.to_owned(),
            fetched_at_ms,
        });
        Ok(got)
    }
}

#[cfg(test)]
mod tests;
