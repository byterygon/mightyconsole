//! Secrets read from HashiCorp Vault (DOC-40 §5). The operator lists the vaults in the
//! configuration (`[[vaults]]`); there is no login for the whole server. A read uses one person's
//! login or one API's, so Vault's own policies decide what each may read. The server only reads:
//! one `GET` per path. What it read and Vault's own tokens are in memory only.

pub mod login;

use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use hyper::{Method, Request};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use url::Url;
use zeroize::Zeroizing;

use crate::core::outbound::Connector;
use crate::core::tls::{TlsOptions, client_config};
use crate::tools::api::build::Piece;
use crate::tools::api::http::{Exchange, Wire, body, exchange};

pub const MAX_VAULTS: usize = 20;
/// References to a vault in one send (DOC-40 §8).
pub const MAX_REFERENCES: usize = 20;
const READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_ANSWER: usize = 1024 * 1024;
/// How long what was read is kept in memory.
const KEEP: Duration = Duration::from_secs(5 * 60);
/// All that is kept, in bytes; beyond it the oldest goes.
const MAX_KEPT: usize = 32 * 1024 * 1024;
/// A Vault token ending this soon is not used any more.
const EARLY: Duration = Duration::from_secs(10);
const MAX_PATH: usize = 512;
const MAX_KEY: usize = 128;

/// One `[[vaults]]` of the configuration.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VaultSettings {
    pub name: String,
    pub address: Url,
    pub ca_pem: Option<String>,
    pub namespace: Option<String>,
}

pub fn is_vault_name(name: &str) -> bool {
    (1..=64).contains(&name.len())
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// `vault:corp/secret/data/payments#password`: the vault, the path as Vault's API has it, the key.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Reference {
    pub vault: String,
    pub path: String,
    pub key: String,
}

impl Reference {
    /// `None` when `text` is not one, or names a part of Vault that holds no key-value secrets
    /// (its system, login and identity paths).
    pub fn parse(text: &str) -> Option<Reference> {
        let (vault, rest) = text.strip_prefix("vault:")?.split_once('/')?;
        let (path, key) = rest.split_once('#')?;
        let clean = |t: &str, max: usize| {
            !t.is_empty()
                && t.len() <= max
                && !t.chars().any(|c| c.is_control() || "{}".contains(c))
        };
        let segments = || path.split('/');
        let ok = is_vault_name(vault)
            && clean(path, MAX_PATH)
            && clean(key, MAX_KEY)
            && !path.contains(['?', '%', '\\'])
            && segments().count() >= 2
            && segments().all(|s| !matches!(s.trim(), "" | "." | ".."))
            && !matches!(segments().next(), Some("sys" | "auth" | "identity"));
        ok.then(|| Reference {
            vault: vault.to_owned(),
            path: path.to_owned(),
            key: key.to_owned(),
        })
    }
}

impl std::fmt::Display for Reference {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "vault:{}/{}#{}", self.vault, self.path, self.key)
    }
}

/// How a person or an API signs in to a vault.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum Login {
    Token { token: String },
    AppRole { role_id: String, secret_id: String },
}

impl std::fmt::Debug for Login {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Login::Token { .. } => "Token",
            Login::AppRole { .. } => "AppRole",
        })
    }
}

/// A login as the secret store keeps it, tied to the vault's address: at another one it is not
/// used.
#[derive(Clone, Serialize, Deserialize)]
pub struct StoredLogin {
    pub address: String,
    pub login: Login,
}

/// Whose login reads.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub enum Reader {
    /// A person, by principal id.
    Person(String),
    /// An API, by profile id.
    Api(String),
}

/// Why a value was not read; names the path, never a value or a login.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum VaultError {
    Unreachable(String),
    Sealed,
    /// The login itself was refused.
    Login,
    /// Vault's policy refuses the path, or the token ended.
    Refused,
    NoPath,
    NoKey,
    Unexpected(String),
}

impl VaultError {
    /// For the audit.
    pub fn code(&self) -> &'static str {
        match self {
            VaultError::Unreachable(_) => "unreachable",
            VaultError::Sealed => "sealed",
            VaultError::Login => "login",
            VaultError::Refused => "refused",
            VaultError::NoPath => "noPath",
            VaultError::NoKey => "noKey",
            VaultError::Unexpected(_) => "unexpected",
        }
    }

    /// Why a login was not taken, with no path to name.
    pub fn of_login(&self, vault: &str) -> String {
        match self {
            VaultError::Unreachable(why) => format!("the vault {vault} did not answer: {why}"),
            VaultError::Sealed => format!("the vault {vault} is sealed or in standby"),
            VaultError::Unexpected(why) => format!("the vault {vault} answered with {why}"),
            _ => format!("the vault {vault} refused the login"),
        }
    }

    pub fn message(&self, at: &Reference) -> String {
        let Reference { vault, path, key } = at;
        match self {
            VaultError::Unreachable(_) | VaultError::Sealed | VaultError::Login => {
                self.of_login(vault)
            }
            VaultError::Refused => format!("the vault {vault} refuses {path} to this login"),
            VaultError::NoPath => format!("the vault {vault} has nothing at {path}"),
            VaultError::NoKey => format!("{path} in the vault {vault} has no key {key}"),
            VaultError::Unexpected(why) => format!("the vault {vault} answered {path} with {why}"),
        }
    }
}

/// The keys of a path, with their values as text.
type Keys = BTreeMap<String, Zeroizing<String>>;

struct Kept {
    at: Instant,
    size: usize,
    keys: Arc<Keys>,
}

struct Session {
    token: Zeroizing<String>,
    until: Option<Instant>,
}

/// The reader, the vault and a hash of the login: another login shares nothing with the one before.
type Slot = (Reader, String, [u8; 32]);

fn slot_of(reader: &Reader, vault: &str, login: &Login) -> Slot {
    let hash = Sha256::digest(serde_json::to_vec(login).unwrap_or_default());
    (reader.clone(), vault.to_owned(), hash.into())
}

#[derive(Default)]
struct Memory {
    kept: HashMap<(Slot, String), Kept>,
    sessions: HashMap<Slot, Session>,
}

/// The vaults of the configuration and what was read from them.
#[derive(Default)]
pub struct Vaults {
    all: Vec<VaultSettings>,
    memory: Mutex<Memory>,
}

/// The keys of a key-value answer: version 2 keeps them one level deeper, beside its metadata.
fn keys_of(answer: &Value) -> Option<Keys> {
    let data = &answer["data"];
    let keys = match (&data["data"], &data["metadata"]) {
        (Value::Object(inner), Value::Object(_)) => inner,
        _ => data.as_object()?,
    };
    let text = |v: &Value| match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    };
    let present = keys.iter().filter(|(_, v)| !v.is_null());
    Some(
        present
            .map(|(k, v)| (k.clone(), Zeroizing::new(text(v))))
            .collect(),
    )
}

impl Vaults {
    pub fn new(all: Vec<VaultSettings>) -> Vaults {
        Vaults {
            all,
            memory: Mutex::default(),
        }
    }

    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.all.iter().map(|v| v.name.as_str())
    }

    pub fn get(&self, name: &str) -> Option<&VaultSettings> {
        self.all.iter().find(|v| v.name == name)
    }

    fn memory(&self) -> MutexGuard<'_, Memory> {
        self.memory.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Drops what `reader` read and its Vault tokens ("Read again now", a login that changed).
    pub fn forget(&self, reader: &Reader) {
        let mut memory = self.memory();
        memory.kept.retain(|((r, ..), _), _| r != reader);
        memory.sessions.retain(|(r, ..), _| r != reader);
    }

    /// The value `at` names, read with `login`; whether Vault was asked for it.
    pub async fn read(
        &self,
        reader: &Reader,
        login: &Login,
        at: &Reference,
    ) -> Result<(Zeroizing<String>, bool), VaultError> {
        let settings = self
            .get(&at.vault)
            .ok_or_else(|| VaultError::Unexpected("no such vault in the configuration".into()))?;
        let slot = slot_of(reader, &at.vault, login);
        let place = (slot.clone(), at.path.clone());
        let of = |keys: &Keys| keys.get(&at.key).cloned().ok_or(VaultError::NoKey);
        {
            let mut memory = self.memory();
            memory.kept.retain(|_, k| k.at.elapsed() < KEEP);
            if let Some(kept) = memory.kept.get(&place) {
                return of(&kept.keys).map(|v| (v, false));
            }
        }
        let work = self.fetch(settings, &slot, login, &at.path);
        let (keys, size) = tokio::time::timeout(READ_TIMEOUT, work)
            .await
            .map_err(|_| VaultError::Unreachable("no answer within 10 s".into()))??;
        let value = of(&keys);
        let mut memory = self.memory();
        while memory.kept.values().map(|k| k.size).sum::<usize>() + size > MAX_KEPT {
            let oldest = memory.kept.iter().min_by_key(|(_, k)| k.at);
            let Some(oldest) = oldest.map(|(place, _)| place.clone()) else {
                break;
            };
            memory.kept.remove(&oldest);
        }
        let kept = Kept {
            at: Instant::now(),
            size,
            keys: Arc::new(keys),
        };
        memory.kept.insert(place, kept);
        value.map(|v| (v, true))
    }

    /// Whether `vault` takes `login`. The token of an AppRole stays in memory: its secret id may
    /// be good for one login only.
    pub async fn try_login(
        &self,
        reader: &Reader,
        vault: &VaultSettings,
        login: &Login,
    ) -> Result<(), VaultError> {
        let slot = slot_of(reader, &vault.name, login);
        let work = async {
            let (token, _) = self.session(vault, &slot, login).await?;
            if matches!(login, Login::AppRole { .. }) {
                return Ok(());
            }
            let path = "auth/token/lookup-self";
            match call(vault, Method::GET, path, Some(&token), None)
                .await?
                .status
            {
                200 => Ok(()),
                401 | 403 => Err(VaultError::Login),
                other => Err(failed(other)),
            }
        };
        tokio::time::timeout(READ_TIMEOUT, work)
            .await
            .map_err(|_| VaultError::Unreachable("no answer within 10 s".into()))?
    }

    async fn fetch(
        &self,
        settings: &VaultSettings,
        slot: &Slot,
        login: &Login,
        path: &str,
    ) -> Result<(Keys, usize), VaultError> {
        for again in [false, true] {
            let (token, held) = self.session(settings, slot, login).await?;
            let got = call(settings, Method::GET, path, Some(&token), None).await?;
            let result = match got.status {
                200 => {
                    let size = got.body.len();
                    let body = Zeroizing::new(got.body);
                    return serde_json::from_slice(&body)
                        .ok()
                        .and_then(|v| keys_of(&v))
                        .map(|keys| (keys, size))
                        .ok_or_else(|| VaultError::Unexpected("no key-value secret".into()));
                }
                403 => VaultError::Refused,
                404 => VaultError::NoPath,
                other => failed(other),
            };
            // A token from an earlier login may have ended or been revoked: one new login.
            if again || got.status != 403 || !held {
                return Err(result);
            }
            self.memory().sessions.remove(slot);
        }
        unreachable!("the second round returns")
    }

    /// The Vault token of `login`, and whether it was held already.
    async fn session(
        &self,
        settings: &VaultSettings,
        slot: &Slot,
        login: &Login,
    ) -> Result<(Zeroizing<String>, bool), VaultError> {
        let (role_id, secret_id) = match login {
            Login::Token { token } => return Ok((Zeroizing::new(token.clone()), false)),
            Login::AppRole { role_id, secret_id } => (role_id, secret_id),
        };
        if let Some(held) = self.memory().sessions.get(slot)
            && held.until.is_none_or(|t| t > Instant::now() + EARLY)
        {
            return Ok((held.token.clone(), true));
        }
        let ids = json!({ "role_id": role_id, "secret_id": secret_id });
        let got = call(
            settings,
            Method::POST,
            "auth/approle/login",
            None,
            Some(ids),
        )
        .await?;
        match got.status {
            200 => {}
            400 | 401 | 403 | 404 => return Err(VaultError::Login),
            other => return Err(failed(other)),
        }
        let body = Zeroizing::new(got.body);
        let answer: Value = serde_json::from_slice(&body).unwrap_or_default();
        let auth = &answer["auth"];
        let Some(token) = auth["client_token"].as_str().filter(|t| !t.is_empty()) else {
            return Err(VaultError::Unexpected("a login without a token".into()));
        };
        let token = Zeroizing::new(token.to_owned());
        // 0: the token does not end.
        let lease = auth["lease_duration"].as_u64().filter(|s| *s > 0);
        let until = lease.and_then(|s| Instant::now().checked_add(Duration::from_secs(s)));
        let mut memory = self.memory();
        let now = Instant::now();
        memory
            .sessions
            .retain(|_, s| s.until.is_none_or(|t| t > now));
        let session = Session {
            token: token.clone(),
            until,
        };
        memory.sessions.insert(slot.clone(), session);
        Ok((token, false))
    }
}

fn failed(status: u16) -> VaultError {
    match status {
        // 429 and 473: a standby; 472: a recovery secondary; 503: sealed or in maintenance.
        429 | 472 | 473 | 503 => VaultError::Sealed,
        other => VaultError::Unexpected(format!("HTTP {other}")),
    }
}

/// One request to `path` under `/v1/`; no redirect is followed, so the token goes nowhere else.
async fn call(
    settings: &VaultSettings,
    method: Method,
    path: &str,
    token: Option<&str>,
    json: Option<Value>,
) -> Result<Exchange, VaultError> {
    let odd = |e: &dyn std::fmt::Display| VaultError::Unexpected(e.to_string());
    let mut url = settings.address.clone();
    if let Ok(mut segments) = url.path_segments_mut() {
        segments.pop_if_empty().push("v1").extend(path.split('/'));
    }
    let options = TlsOptions {
        ca_pem: settings.ca_pem.clone(),
        ..TlsOptions::default()
    };
    let tls = client_config(&options).map_err(|e| VaultError::Unreachable(e.message))?;
    let host = &url[url::Position::BeforeHost..url::Position::AfterPort];
    let mut request = Request::builder()
        .method(method)
        .uri(url.path())
        .header("Host", host)
        .header("X-Vault-Request", "true")
        .header("Accept", "application/json");
    if let Some(namespace) = &settings.namespace {
        request = request.header("X-Vault-Namespace", namespace);
    }
    if let Some(token) = token {
        let mut value =
            hyper::header::HeaderValue::from_str(token).map_err(|_| VaultError::Login)?;
        value.set_sensitive(true);
        request = request.header("X-Vault-Token", value);
    }
    let sent = json.map(|j| j.to_string().into_bytes());
    if let Some(sent) = &sent {
        request = request
            .header("Content-Type", "application/json")
            .header("Content-Length", sent.len());
    }
    let pieces = sent.map(Piece::Bytes).into_iter().collect();
    let request = request.body(body(pieces)).map_err(|e| odd(&e))?;
    // The operator's own address, as the identity provider's: not under the outbound policy.
    let connector = Connector::new("vault", Some(READ_TIMEOUT)).of_the_operator();
    let got = exchange(
        connector,
        Some(Arc::new(tls)),
        &url,
        request,
        READ_TIMEOUT,
        Wire::HTTP1,
    )
    .await
    .map_err(|e| VaultError::Unreachable(e.message))?;
    if got.cut || got.body.len() > MAX_ANSWER {
        return Err(VaultError::Unexpected("more than 1 MiB".into()));
    }
    Ok(got)
}

#[cfg(test)]
mod tests;
