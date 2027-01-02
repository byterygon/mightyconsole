//! The secret detector (DOC-30 §3.17.7): what looks like a credential typed into a request, where
//! only a secret variable should be. A save is warned (its findings come back with it); a sample
//! is published only when each finding is moved or kept on purpose (OQ 38).
//!
//! Scanned: header names and every typed value (params, cookies, headers, variables, the body's
//! text, form fields, GraphQL query and variables, a path outside the spec and what an assertion
//! expects, scripts, my notes), with each `{{variable}}` taken out first, since a variable is
//! the right place. Never a value in a finding: only where it is and why.

use base64::Engine as _;
use schemars::JsonSchema;
use serde::Serialize;
use serde_json::Value;
use ts_rs::TS;

use super::requests::{ApiItem, ApiParamIn};
use super::rules::ApiAfterRule;
use super::variables::text;

/// Findings listed for one request.
const MAX_FINDINGS: usize = 50;
/// A random-looking string is at least this long, and this many bits a character.
const RANDOM_LEN: usize = 32;
const RANDOM_BITS: f64 = 4.0;
/// Headers that carry a credential whatever their value looks like.
const SECRET_HEADERS: [&str; 7] = [
    "authorization",
    "proxy-authorization",
    "cookie",
    "x-api-key",
    "api-key",
    "x-auth-token",
    "x-access-token",
];
const KEY_PREFIXES: [&str; 6] = ["AKIA", "ghp_", "github_pat_", "xox", "sk-", "-----BEGIN"];

/// Why a value looks like a secret.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiFindingWhy {
    /// A header such as `Authorization` with a typed value.
    SecretHeader,
    /// `Bearer …` or `Basic …`.
    Credential,
    Jwt,
    /// A known key prefix (`AKIA`, `ghp_`, `xox`, `sk-`, `-----BEGIN`).
    KeyPrefix,
    /// 32 characters or more that look random.
    Random,
}

/// A place in a request whose value looks like a secret.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiFinding {
    /// `params.0`, `headers.1`, `variables.<name>`, `body.text`, `body.form.2`,
    /// `body.graphql.query`, `body.graphql.variables`, `path`, `after.0`,
    /// `websocket.messages.0`, `scripts.before`, `scripts.after`, `notes`.
    pub place: String,
    pub why: ApiFindingWhy,
}

/// The findings of `item`, at most one a place.
pub fn scan(item: &ApiItem) -> Vec<ApiFinding> {
    let mut out = Vec::new();
    let mut add = |place: String, why: Option<ApiFindingWhy>| {
        if let Some(why) = why
            && out.len() < MAX_FINDINGS
        {
            out.push(ApiFinding { place, why });
        }
    };
    for (n, p) in item.params.iter().enumerate() {
        // A header of the spec is a header, and a typed cookie is a session whatever its name.
        let named = match p.location {
            ApiParamIn::Header => typed(&p.value) && secret_header(&p.name),
            ApiParamIn::Cookie => typed(&p.value),
            _ => false,
        };
        add(
            format!("params.{n}"),
            why(&p.value).or(named.then_some(ApiFindingWhy::SecretHeader)),
        );
    }
    for (n, h) in item.headers.iter().enumerate() {
        let named = typed(&h.value) && secret_header(&h.name);
        add(
            format!("headers.{n}"),
            why(&h.value).or(named.then_some(ApiFindingWhy::SecretHeader)),
        );
    }
    for (name, value) in &item.variables {
        add(format!("variables.{name}"), why(&text(value)));
    }
    if let Some(body) = &item.body {
        add("body.text".into(), why(&body.text));
        for (n, f) in body.form.iter().enumerate() {
            add(format!("body.form.{n}"), why(&f.value));
        }
        if let Some(g) = &body.graphql {
            add("body.graphql.query".into(), why(&g.query));
            add("body.graphql.variables".into(), why(&g.variables));
            let payload = g.init_payload.as_deref().unwrap_or_default();
            add("body.graphql.initPayload".into(), why(payload));
        }
    }
    // A path of the spec is the spec's; one typed for a request outside it may hold anything.
    if item.endpoint.is_none() {
        let segments = item.path.as_deref().unwrap_or_default().split('/');
        add("path".into(), segments.filter_map(why).next());
    }
    for (n, rule) in item.after.iter().enumerate() {
        if let ApiAfterRule::Assert { value, .. } = rule {
            add(format!("after.{n}"), why(value));
        }
    }
    for (n, m) in item
        .websocket
        .iter()
        .flat_map(|w| w.messages.iter().enumerate())
    {
        // Base64 always looks random, and hides what looks like a secret in it.
        let why = match m.format.bytes(&m.text) {
            Some(bytes) => why(&String::from_utf8_lossy(&bytes)),
            None => why(&m.text),
        };
        add(format!("websocket.messages.{n}"), why);
    }
    if let Some(scripts) = &item.scripts {
        add("scripts.before".into(), why(&scripts.before));
        add("scripts.after".into(), why(&scripts.after));
    }
    if let Some(notes) = &item.notes {
        add("notes".into(), why(notes));
    }
    out
}

/// Whether a name or a question is of a secret (`DB_PASSWORD`, `What is the API key?`).
pub(super) fn is_secret_name(name: &str) -> bool {
    const IN: [&str; 10] = [
        "password",
        "passwd",
        "passphrase",
        "secret",
        "token",
        "apikey",
        "accesskey",
        "privatekey",
        "credential",
        "authorization",
    ];
    const WHOLE: [&str; 4] = ["pass", "pwd", "pin", "otp"];
    let lower = name.to_lowercase();
    let mut words = lower.split(|c: char| !c.is_alphanumeric());
    let joined: String = lower.chars().filter(|c| c.is_alphanumeric()).collect();
    IN.iter().any(|w| joined.contains(w))
        || lower.contains("mật khẩu")
        || words.any(|w| WHOLE.contains(&w))
}

fn secret_header(name: &str) -> bool {
    SECRET_HEADERS.contains(&name.trim().to_ascii_lowercase().as_str())
}

/// Whether something is typed beside variables: `Bearer {{token}}` types only the scheme's word.
fn typed(value: &str) -> bool {
    let rest = without_variables(value).trim().to_ascii_lowercase();
    let rest = ["bearer", "basic", "token"]
        .iter()
        .fold(rest.as_str(), |r, w| r.strip_prefix(w).unwrap_or(r));
    !rest.trim().is_empty()
}

fn between_words(c: char) -> bool {
    c.is_whitespace() || "\"'`,;&=<>()[]{}".contains(c)
}

/// Why one word looks like a secret.
fn word_why(word: &str) -> Option<ApiFindingWhy> {
    if is_jwt(word) {
        Some(ApiFindingWhy::Jwt)
    } else if KEY_PREFIXES
        .iter()
        .any(|p| word.starts_with(p) && word.len() >= p.len() + 8)
    {
        Some(ApiFindingWhy::KeyPrefix)
    } else if word.chars().count() >= RANDOM_LEN && bits(word) >= RANDOM_BITS {
        Some(ApiFindingWhy::Random)
    } else {
        None
    }
}

/// `value` with each word that looks like a secret as •••, for a search that never reads one:
/// also what follows `Bearer` or `Basic`, and everything from a PEM key's first line on.
pub(super) fn masked(value: &str) -> String {
    let (value, key) = match value.find("-----BEGIN ") {
        Some(at) => (&value[..at], "•••"),
        None => (value, ""),
    };
    let mut out = String::with_capacity(value.len());
    let mut after_scheme = false;
    for piece in value.split_inclusive(between_words) {
        let word = piece.trim_end_matches(between_words);
        if word.is_empty() {
            out.push_str(piece);
            // `Bearer {{token}}` names a variable, not a value.
            after_scheme &= piece.chars().all(char::is_whitespace);
            continue;
        }
        if after_scheme || word_why(word).is_some() {
            out.push_str("•••");
            out.push_str(&piece[word.len()..]);
        } else {
            out.push_str(piece);
        }
        after_scheme = ["bearer", "basic"]
            .iter()
            .any(|s| word.eq_ignore_ascii_case(s))
            && piece[word.len()..].chars().all(char::is_whitespace);
    }
    out + key
}

/// Why `value` looks like a secret, once its variables are taken out.
pub(super) fn why(value: &str) -> Option<ApiFindingWhy> {
    let value = without_variables(value);
    let words = value.split(between_words).filter(|w| !w.is_empty());
    let lower = value.trim_start().to_ascii_lowercase();
    if ["bearer ", "basic "]
        .iter()
        .any(|s| lower.starts_with(s) && lower.len() > s.len())
        || value.contains("\"Bearer ")
        || value.contains("\"Basic ")
    {
        return Some(ApiFindingWhy::Credential);
    }
    let mut found = None;
    for word in words {
        let Some(one) = word_why(word) else {
            continue;
        };
        found = Some(one);
        if one != ApiFindingWhy::Random {
            break;
        }
    }
    // `-----BEGIN` is followed by a space ("-----BEGIN PRIVATE KEY-----").
    found.or(value
        .contains("-----BEGIN ")
        .then_some(ApiFindingWhy::KeyPrefix))
}

/// `value` with every `{{…}}` taken out.
fn without_variables(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        match rest[start..].find("}}") {
            Some(end) => rest = &rest[start + end + 2..],
            None => {
                rest = &rest[start..];
                break;
            }
        }
    }
    out.push_str(rest);
    out
}

/// Three base64url parts whose first is a JSON object with `alg`.
fn is_jwt(word: &str) -> bool {
    let parts: Vec<&str> = word.split('.').collect();
    let url = |p: &str| {
        p.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    };
    if parts.len() != 3 || parts[0].len() < 10 || !parts.iter().all(|p| url(p)) {
        return false;
    }
    base64::engine::general_purpose::URL_SAFE_NO_PAD
        .decode(parts[0])
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .is_some_and(|v| v.get("alg").is_some())
}

/// Shannon entropy of `word`, in bits a character.
fn bits(word: &str) -> f64 {
    let mut counts = std::collections::HashMap::new();
    let mut total: f64 = 0.0;
    for c in word.chars() {
        *counts.entry(c).or_insert(0.0_f64) += 1.0;
        total += 1.0;
    }
    counts
        .values()
        .map(|n| {
            let p = n / total;
            -p * p.log2()
        })
        .sum()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_looks_like_a_secret_and_what_does_not() {
        use ApiFindingWhy::*;
        let jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlLWJ5dGVz";
        for (value, want) in [
            ("Bearer abc.def", Some(Credential)),
            ("basic dTpw", Some(Credential)),
            (jwt, Some(Jwt)),
            ("{\"token\": \"Bearer x\"}", Some(Credential)),
            ("AKIAIOSFODNN7EXAMPLE", Some(KeyPrefix)),
            // Built here so a secret scanner does not take the test's value for a token.
            (&*format!("ghp_{}", "x".repeat(36)), Some(KeyPrefix)),
            ("xoxb-1234-5678-abcdefgh", Some(KeyPrefix)),
            ("-----BEGIN PRIVATE KEY-----\nMIIE", Some(KeyPrefix)),
            (
                "q=K7gNU3sdo+OL0wNhqoVWhr3g6s1xYv72ol/pe/Unols",
                Some(Random),
            ),
            // Not secrets: a variable, words, a UUID, a path, a short word with a prefix.
            ("Bearer {{token}}", None),
            ("{{apiKey}}", None),
            ("a list of ordinary words that is rather long indeed", None),
            ("123e4567-e89b-12d3-a456-426614174000", None),
            ("/users/42/orders?expand=items", None),
            ("sk-", None),
            ("", None),
        ] {
            assert_eq!(why(value), want, "{value}");
        }
    }

    #[test]
    fn a_name_or_a_question_may_be_of_a_secret() {
        for name in [
            "DB_PASSWORD",
            "stripe.api-key",
            "What is the API key?",
            "Mật khẩu của bạn",
            "one time PIN",
        ] {
            assert!(is_secret_name(name), "{name}");
        }
        for name in ["user", "Which customer?", "SPINNER", "compass", "HOST"] {
            assert!(!is_secret_name(name), "{name}");
        }
    }

    #[test]
    fn a_request_is_scanned_by_place_and_a_header_name_counts() {
        let item: ApiItem = serde_json::from_value(serde_json::json!({
            "id": "r", "kind": "request", "name": "r", "etag": "e", "createdAt": 0, "updatedAt": 0,
            "params": [
                { "in": "query", "name": "page", "value": "2", "sendAnyway": false },
                { "in": "query", "name": "key", "value": "AKIAIOSFODNN7EXAMPLE", "sendAnyway": false }],
            "headers": [
                { "name": "Authorization", "value": "Bearer {{token}}" },
                { "name": "X-API-Key", "value": "plain" },
                { "name": "Accept", "value": "application/json" }],
            "variables": { "id": "7", "copied": format!("ghp_{}", "x".repeat(36)) },
            "body": { "mediaType": "application/x-www-form-urlencoded", "text": "",
                "form": [{ "name": "password", "value": "Basic dTpw" }] },
        }))
        .unwrap();
        let got: Vec<(String, ApiFindingWhy)> =
            scan(&item).into_iter().map(|f| (f.place, f.why)).collect();
        assert_eq!(
            got,
            [
                ("params.1".into(), ApiFindingWhy::KeyPrefix),
                ("headers.1".into(), ApiFindingWhy::SecretHeader),
                ("variables.copied".into(), ApiFindingWhy::KeyPrefix),
                ("body.form.0".into(), ApiFindingWhy::Credential),
            ]
        );
    }
}
