//! Login requests (DOC-30 §3.17.1, OQ 71): a scheme's token taken from the API's own
//! `POST /auth/login`. The API's editors write the request, per environment and scheme
//! (`environments[].logins.<scheme>`); its `{{name}}`s are the scheme's own secret parts
//! (`environments.<id>.schemes.<scheme>.<name>`), all mine or all the API's. The token is kept as
//! any other the server asks for ([`super::tokens`]).

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use ts_rs::TS;
use url::Url;

use super::TOOL;
use super::auth::{Place, Whose};
use super::build::{self, Refused};
use super::signing::hex;
use super::tokens::{self, Answer, Failed, Kind, Login};

const MAX_HEADERS: usize = 20;
const MAX_TEXT: usize = 4096;
const MAX_BODY: usize = 64 * 1024;
/// The part of an answer read for a token.
const MAX_ANSWER: usize = 1024 * 1024;
const EXTRACT_TIMEOUT: Duration = Duration::from_secs(10);
const EXTRACT: &str = ".access_token // .token";
const EXPIRY: &str = ".expires_in";

/// A request that logs in and gives a scheme's token.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApiLoginRequest {
    /// `POST` when not given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub method: Option<String>,
    /// Under the environment's base URL, a query too.
    pub path: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    #[ts(optional, as = "Option<Vec<ApiLoginHeader>>")]
    pub headers: Vec<ApiLoginHeader>,
    /// A body of JSON or a form gets each value written as that needs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub media_type: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub body: Option<String>,
    /// The jq expression that gives the token; `.access_token // .token` when not given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub extract: Option<String>,
    /// The jq expression that gives its seconds; `.expires_in` when not given, then the token's own
    /// `exp`, then 15 minutes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub expiry: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApiLoginHeader {
    pub name: String,
    pub value: String,
}

/// A login request with its parts filled in, ready to go.
pub struct Filled {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
    extract: String,
    expiry: String,
}

/// How a value is written where it goes.
#[derive(Clone, Copy)]
enum As {
    Text,
    Form,
    Json,
}

impl As {
    fn write(self, value: &str) -> String {
        match self {
            As::Text => value.to_owned(),
            As::Form => url::form_urlencoded::byte_serialize(value.as_bytes()).collect(),
            As::Json => {
                let quoted = Value::from(value).to_string();
                quoted[1..quoted.len() - 1].to_owned()
            }
        }
    }
}

/// `text` with each `{{name}}` replaced by `value` of it, written `how`.
fn fill(text: &str, how: As, value: &impl Fn(&str) -> Option<String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(open) = rest.find("{{") {
        out.push_str(&rest[..open]);
        let after = &rest[open + 2..];
        let Some(close) = after.find("}}") else {
            break;
        };
        match value(after[..close].trim()) {
            Some(v) => out.push_str(&how.write(&v)),
            None => out.push_str(&rest[open..open + close + 4]),
        }
        rest = &after[close + 2..];
        if rest.is_empty() {
            return out;
        }
    }
    out.push_str(rest);
    out
}

impl ApiLoginRequest {
    fn method(&self) -> &str {
        self.method.as_deref().unwrap_or("POST")
    }

    /// The path with each `{{name}}` as the path parameter `{name}`, and the query.
    fn path(&self) -> (String, Option<&str>) {
        let (path, query) = match self.path.split_once('?') {
            Some((path, query)) => (path, Some(query)),
            None => (self.path.as_str(), None),
        };
        let as_parameter = |n: &str| is_part(n).then(|| format!("{{{n}}}"));
        (fill(path, As::Text, &as_parameter), query)
    }

    /// The scheme's parts it names.
    fn parts(&self) -> BTreeSet<&str> {
        [Some(self.path.as_str()), self.body.as_deref()]
            .into_iter()
            .flatten()
            .chain(self.headers.iter().map(|h| h.value.as_str()))
            .flat_map(super::variables::names)
            .filter(|n| is_part(n))
            .collect()
    }

    /// The rules when the API is saved: the field and why.
    pub fn check(&self) -> Result<(), (&'static str, String)> {
        if !["GET", "POST", "PUT"].contains(&self.method()) {
            return Err(("method", "GET, POST or PUT".into()));
        }
        let (path, query) = self.path();
        build::check_path("path", &path).map_err(|e| ("path", e.message))?;
        let query = query.unwrap_or_default();
        if self.path.len() > MAX_TEXT || query.contains('#') || query.chars().any(char::is_control)
        {
            return Err(("path", format!("at most {MAX_TEXT} characters, no #")));
        }
        if self.headers.len() > MAX_HEADERS {
            return Err(("headers", format!("at most {MAX_HEADERS}")));
        }
        for h in &self.headers {
            build::check_header_name("headers", &h.name)
                .and_then(|()| build::check_value("headers", &h.value))
                .map_err(|e| ("headers", e.message))?;
            if h.value.len() > MAX_TEXT {
                return Err(("headers", format!("at most {MAX_TEXT} characters each")));
            }
        }
        if let Some(media) = &self.media_type {
            build::check_value("mediaType", media).map_err(|e| ("mediaType", e.message))?;
        }
        if self.body.as_ref().is_some_and(|b| b.len() > MAX_BODY) {
            return Err(("body", format!("at most {} KiB", MAX_BODY / 1024)));
        }
        for (field, text) in [("extract", &self.extract), ("expiry", &self.expiry)] {
            if text
                .as_ref()
                .is_some_and(|t| t.trim().is_empty() || t.len() > MAX_TEXT)
            {
                return Err((field, format!("1 to {MAX_TEXT} characters")));
            }
        }
        Ok(())
    }

    /// The login of the scheme `name` with my parts if I set any of those it names, else the
    /// API's; both are keyed `<scheme>.<part>`. The token goes to `place` after `prefix`.
    /// `None`: nobody set one.
    pub fn login(
        &self,
        name: &str,
        base: &Url,
        mine: &BTreeMap<String, String>,
        api: &BTreeMap<String, String>,
        (place, prefix): (Place, String),
    ) -> Result<Option<(Login, Whose)>, Refused> {
        let refused = |message: String| Refused {
            field: "request.auth.scheme".into(),
            message,
            names: Vec::new(),
        };
        let parts = self.parts();
        let part = |from: &BTreeMap<String, String>, part: &str| {
            let value = from.get(&format!("{name}.{part}"));
            value.filter(|v| !v.is_empty()).cloned()
        };
        let any = |from| parts.iter().any(|p| part(from, p).is_some());
        let (from, whose) = match (any(mine), any(api) || parts.is_empty()) {
            (true, _) => (mine, Whose::Mine),
            (false, true) => (api, Whose::Api),
            (false, false) => return Ok(None),
        };
        // The whole credential is one person's or the API's, never a mix.
        if let Some(missing) = parts.iter().find(|p| part(from, p).is_none()) {
            return Err(refused(format!("{name} needs its {missing} to log in")));
        }
        let value = |n: &str| part(from, n);
        let (path, query) = self.path();
        let values = parts
            .iter()
            .filter_map(|p| Some(((*p).to_owned(), value(p)?)));
        let mut target = build::url(base, &path, &values.collect(), &[], true)?;
        if let Some(query) = query {
            target.path_query.push('?');
            let query = fill(query, As::Form, &value);
            target.path_query.push_str(&build::as_typed(&query));
        }
        let mut headers = Vec::new();
        for h in &self.headers {
            let filled = fill(&h.value, As::Text, &value);
            build::check_value("request.auth.scheme", &filled)?;
            headers.push((h.name.clone(), filled));
        }
        let media = self.media_type.as_deref().unwrap_or("application/json");
        let how = match build::essence(media).as_str() {
            "application/x-www-form-urlencoded" => As::Form,
            m if m == "application/json" || m.ends_with("+json") => As::Json,
            _ => As::Text,
        };
        let body = self.body.as_ref().map(|b| fill(b, how, &value));
        if body.is_some()
            && !headers
                .iter()
                .any(|(h, _)| h.eq_ignore_ascii_case("content-type"))
        {
            headers.push(("Content-Type".into(), media.to_owned()));
        }
        let secrets: Vec<String> = parts.iter().filter_map(|p| value(p)).collect();
        let mut hash = Sha256::new();
        hash.update(serde_json::to_vec(self).unwrap_or_default());
        for text in [whose.as_str(), &format!("{place:?}"), &prefix]
            .into_iter()
            .chain(secrets.iter().map(String::as_str))
        {
            hash.update([0]);
            hash.update(text);
        }
        let filled = Filled {
            method: self.method().to_owned(),
            url: target.as_string(),
            headers,
            body: body.unwrap_or_default().into_bytes(),
            extract: self.extract.clone().unwrap_or_else(|| EXTRACT.into()),
            expiry: self.expiry.clone().unwrap_or_else(|| EXPIRY.into()),
        };
        let login = Login {
            kind: Kind::Request(Box::new(filled)),
            place,
            prefix,
            secrets,
            fingerprint: hex(&hash.finalize()),
        };
        Ok(Some((login, whose)))
    }
}

/// A scheme's part a login request may name.
fn is_part(name: &str) -> bool {
    crate::profiles::api_tool::is_id(name)
}

impl Filled {
    /// The token in the answer `status` `body`, got at `now_ms`. A failure never holds the
    /// answer's text: a login may repeat what it was sent.
    pub async fn read(&self, status: u16, body: Vec<u8>, now_ms: i64) -> Result<Answer, Failed> {
        let failed = |message: String, code: &str| Failed {
            message: format!("the login request {message}"),
            code: code.to_owned(),
        };
        if !(200..300).contains(&status) {
            return Err(failed(
                format!("answered {status}"),
                &format!("status {status}"),
            ));
        }
        let run = async |program: &str| {
            crate::core::jq::run(TOOL, program, body.clone(), MAX_ANSWER, EXTRACT_TIMEOUT)
                .await
                .ok()
                .filter(|out| out.stopped.is_none())
                .map(|out| out.results.into_iter().next())
        };
        let token = match run(&self.extract).await {
            Some(Some(Value::String(token))) if !token.is_empty() => token,
            None => {
                return Err(failed(
                    format!("answered {status}, and {} did not run on it", self.extract),
                    "extract",
                ));
            }
            _ => {
                return Err(failed(
                    format!(
                        "answered {status}, and {} gives no token in it",
                        self.extract
                    ),
                    "no token",
                ));
            }
        };
        if token.chars().any(char::is_control) {
            return Err(failed(
                "gave a token with control characters".into(),
                "no token",
            ));
        }
        let seconds = match run(&self.expiry).await.flatten() {
            Some(Value::Number(n)) => n.as_i64().or_else(|| n.as_f64().map(|s| s as i64)),
            Some(Value::String(s)) => s.trim().parse().ok(),
            _ => None,
        };
        Ok(Answer {
            expires_at_ms: tokens::expires(&token, seconds, now_ms),
            access: token,
            refresh: None,
            scope: None,
        })
    }
}

#[cfg(test)]
mod tests;
