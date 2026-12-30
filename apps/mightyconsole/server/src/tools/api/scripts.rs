//! Scripts in a send (DOC-39 §3.5 to §3.7, §9): which run and in what order, what each may see,
//! and what the server does with what it asks for. The JavaScript itself runs in the sandbox of
//! [`crate::core::script`]; everything that comes back is untrusted and checked here.
//!
//! - The API's scripts run first, then each folder's from the outside in, then the request's:
//!   before the send, and in the same order after it.
//! - No script gets the API's credentials: the server adds them after the scripts before the send,
//!   and [`super::send`] builds the request from what those left.
//! - The person's own scripts read their secret variables. The API's scripts, which its editors
//!   wrote, do not: they get no secret variable, may not add a `{{name}}` of one or change one,
//!   and see `•••` where a value of one stands in what they get after the send.
//! - `pm.sendRequest` goes under the environment's base URL only, with no credential and no
//!   cookie of the jar, by a method its caller may send, counted as one of their sends and
//!   written to the audit log before it leaves.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use ambidex::Ctx;
use schemars::JsonSchema;
use security_types::Risk;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;
use url::Url;

use super::build::{self, Piece, Refused};
use super::mine_secrets;
use super::prefs::{self, ALL_APIS, EVERY_ENVIRONMENT, VariableChange};
use super::requests::{
    self, ApiBody, ApiFormField, ApiHeaderValue, ApiItem, ApiItemDraft, ApiParamIn,
};
use super::requests::{ApiGraphql, ApiParamValue, invalid};
use super::rules::ApiRuleOn;
use super::send::{AUDIT_PATH_BYTES, clip, host_header, mask};
use super::variables::{
    self, Answers, Around, MAX_VARIABLE_BYTES, MAX_VARIABLES, MyVariables, Values, Variables, text,
};
use super::{ApiEnvironmentTarget, ConnectApiProfile, blocking};
use crate::core::script::{
    Ask, Change, CookieAction, CookieCall, LogLevel, MAX_SOURCE_BYTES, Scope, Script, ScriptError,
    Tally, TestOutcome, workers,
};
use crate::core::{Hub, ToolError};
use crate::profiles::api_tool::is_variable;
use crate::store::Store;
use crate::store::api_mine::MineError;

/// A response body given to a script, at most (DOC-39 §3.4).
const MAX_SCRIPT_BODY: usize = 8 * 1024 * 1024;
/// One request a script makes, at most; the send's scripts have their own time too.
const SCRIPT_SEND_TIME: Duration = Duration::from_secs(30);

/// JavaScript before and after a send, in Postman's `pm`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApiScripts {
    pub before: String,
    pub after: String,
    /// Off: kept and shown, never run. So is every script that came from an import or a sample,
    /// until the person turns it on.
    pub on: bool,
}

impl ApiScripts {
    pub fn is_empty(&self) -> bool {
        self.before.trim().is_empty() && self.after.trim().is_empty()
    }

    pub fn switched_off(self) -> ApiScripts {
        ApiScripts { on: false, ..self }
    }
}

/// Parts of Postman's `pm` that throw here (DOC-39 §4.2).
const NOT_HERE: [&str; 8] = [
    "pm.vault",
    "pm.visualizer",
    "pm.require",
    "pm.mock",
    "pm.message",
    "pm.state",
    "pm.datasets",
    "pm.execution.runRequest",
];
/// What `require` gives, as `script-lib/src/modules.js` has it.
const MODULES: [&str; 19] = [
    "ajv",
    "assert",
    "atob",
    "btoa",
    "buffer",
    "chai",
    "cheerio",
    "crypto-js",
    "csv-parse/lib/sync",
    "events",
    "lodash",
    "moment",
    "path",
    "querystring",
    "tv4",
    "url",
    "util",
    "uuid",
    "xml2js",
];

/// What `source` uses that throws here, as it is written there. It reads words, not JavaScript: a
/// call in a comment is named too, and one made of parts is not.
pub fn unsupported(source: &str) -> BTreeSet<String> {
    let word = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    let starts = |at: usize| !source[..at].ends_with(|c| word(c) || c == '.');
    let mut out = BTreeSet::new();
    for name in NOT_HERE {
        for (at, _) in source.match_indices(name) {
            if starts(at) && !source[at + name.len()..].starts_with(word) {
                out.insert(name.to_owned());
            }
        }
    }
    for (at, call) in source.match_indices("require(") {
        let rest = source[at + call.len()..].trim_start();
        let quote = rest.chars().next().filter(|c| "'\"`".contains(*c));
        if let Some(quote) = quote.filter(|_| starts(at))
            && let Some((name, _)) = rest[1..].split_once(quote)
            && !MODULES.contains(&name)
        {
            out.insert(format!("require('{}')", clip(name, 60)));
        }
    }
    out
}

/// Checks scripts when they are saved or sent.
pub fn check(scripts: Option<&ApiScripts>) -> Result<(), MineError> {
    let Some(scripts) = scripts else {
        return Ok(());
    };
    for (field, text) in [("before", &scripts.before), ("after", &scripts.after)] {
        if text.len() > MAX_SOURCE_BYTES {
            return Err(invalid(
                &format!("request.scripts.{field}"),
                format!("at most {} KiB", MAX_SOURCE_BYTES / 1024),
            ));
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiScriptEvent {
    Before,
    After,
}

/// Which script.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiScriptRef {
    pub on: ApiRuleOn,
    /// The folder it is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub folder: Option<String>,
    pub event: ApiScriptEvent,
}

/// What a `pm.test` gave.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiScriptTest {
    pub script: ApiScriptRef,
    pub name: String,
    pub outcome: TestOutcome,
    /// Why it failed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<u32>,
}

/// A line of the console: what a script logged, or a request it made.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum ApiConsoleLine {
    Log {
        script: ApiScriptRef,
        level: LogLevel,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        line: Option<u32>,
    },
    Request {
        script: ApiScriptRef,
        method: String,
        url: String,
        /// None when it got no answer.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        status: Option<u16>,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        total_ms: Option<u64>,
        /// Why it was not sent or got no answer.
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        error: Option<String>,
    },
}

/// Why a script did not finish.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiScriptFailure {
    pub script: ApiScriptRef,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<u32>,
}

/// Why a request was not sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiNotSent {
    /// A script before it failed.
    ScriptFailed,
    /// A script called `pm.execution.skipRequest()`.
    Skipped,
}

/// What the scripts of a send did; the person's secrets are `•••` in all of it.
#[derive(Debug, Clone, PartialEq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiScriptsRun {
    pub tests: Vec<ApiScriptTest>,
    /// More than 500 tests, or 256 KiB of them: the rest are left out.
    pub tests_cut: bool,
    pub console: Vec<ApiConsoleLine>,
    /// More than 500 lines, or 256 KiB of them: the rest are left out.
    pub console_cut: bool,
    /// One before the send stops it; after it, the other scripts still run.
    pub errors: Vec<ApiScriptFailure>,
    /// Variables the scripts set that could not be kept, and why.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub not_kept: Option<String>,
    /// Set when the request was not sent: the answer's other fields are empty.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub not_sent: Option<ApiNotSent>,
}

/// The scripts of one place that are on.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Placed {
    on: ApiRuleOn,
    folder: Option<String>,
    scripts: ApiScripts,
}

impl Placed {
    /// Whether it has a script for after the response.
    pub fn runs_after(&self) -> bool {
        !self.scripts.after.trim().is_empty()
    }

    fn at(&self, event: ApiScriptEvent) -> ApiScriptRef {
        ApiScriptRef {
            on: self.on,
            folder: self.folder.clone(),
            event,
        }
    }

    /// Whether the person wrote or turned on this script themselves: the API's is its editors'.
    fn theirs(&self) -> bool {
        self.on != ApiRuleOn::Api
    }
}

/// The scripts that run for `item`, in their order.
pub fn placed(
    profile: &ConnectApiProfile,
    items: &BTreeMap<String, ApiItem>,
    item: &ApiItem,
) -> Vec<Placed> {
    let api = (ApiRuleOn::Api, None, &profile.scripts);
    let folders = requests::ancestors(items, item).into_iter().rev();
    let folders = folders.map(|f| (ApiRuleOn::Folder, Some(f.id.clone()), &f.scripts));
    std::iter::once(api)
        .chain(folders)
        .chain([(ApiRuleOn::Request, None, &item.scripts)])
        .filter_map(|(on, folder, scripts)| {
            let scripts = scripts.clone().filter(|s| s.on && !s.is_empty())?;
            Some(Placed {
                on,
                folder,
                scripts,
            })
        })
        .collect()
}

// The request as a script sees it ----------------------------------------------------------------

/// What the scripts before a send left for it (`send::build_request`).
#[derive(Debug, Clone, Default)]
pub struct Scripted {
    /// The method, when a script changed it.
    pub method: Option<String>,
    /// The path under the base URL, when a script changed it.
    pub path: Option<String>,
    /// `pm.variables.set`: this send's own values, looked up first.
    pub local: Values,
    /// The person's secrets: a script may have written one into the request as it is.
    pub secrets: Vec<String>,
}

/// The request between scripts: rows that are off or gone are left out, the folders' headers are
/// in it.
#[derive(Debug, Clone)]
pub struct Work {
    pub draft: ApiItemDraft,
    pub method: Option<String>,
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Seen {
    method: String,
    url: String,
    headers: Vec<Pair>,
    #[serde(default)]
    body: Option<SeenBody>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Pair {
    key: String,
    value: String,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct SeenBody {
    mode: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    raw: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    urlencoded: Option<Vec<Field>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    formdata: Option<Vec<Field>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    graphql: Option<Value>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
struct Field {
    key: String,
    #[serde(default)]
    value: Value,
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    /// The name of a file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    src: Option<Value>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    disabled: bool,
}

/// `base` as text, with no `/` at its end.
fn base_text(base: &Url) -> String {
    format!(
        "{}{}",
        base.origin().ascii_serialization(),
        base.path().trim_end_matches('/')
    )
}

/// What of a query's text would read as its own punctuation.
fn quoted(text: &str, name: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '%' | '&' | '#' | '+' => out.push_str(&format!("%{:02X}", c as u32)),
            '=' if name => out.push_str("%3D"),
            c => out.push(c),
        }
    }
    out
}

impl Work {
    fn encodes(&self) -> bool {
        self.draft
            .settings
            .as_ref()
            .and_then(|s| s.encode_url)
            .unwrap_or(true)
    }

    fn method(&self) -> &str {
        self.method
            .as_deref()
            .or(self.draft.method.as_deref())
            .unwrap_or_default()
    }

    /// The path with the values of its parameters, `{{variables}}` as typed.
    fn path(&self) -> String {
        if let Some(path) = &self.path {
            return path.clone();
        }
        let mut path = self.draft.path.clone().unwrap_or_default();
        for p in &self.draft.params {
            if p.location == ApiParamIn::Path && !p.value.is_empty() {
                path = path.replace(&format!("{{{}}}", p.name), &segment(&p.value));
            }
        }
        path
    }

    fn query(&self) -> Vec<String> {
        let encodes = self.encodes();
        self.draft
            .params
            .iter()
            .filter(|p| p.location == ApiParamIn::Query)
            .map(|p| match encodes {
                true => format!("{}={}", quoted(&p.name, true), quoted(&p.value, false)),
                false => format!("{}={}", p.name, p.value),
            })
            .collect()
    }

    fn body(&self) -> Option<SeenBody> {
        let body = self.draft.body.as_ref()?;
        if let Some(g) = &body.graphql {
            return Some(SeenBody {
                mode: "graphql".into(),
                graphql: Some(json!({
                    "query": g.query,
                    "variables": g.variables,
                    "operationName": g.operation_name.as_deref().unwrap_or_default(),
                })),
                ..SeenBody::default()
            });
        }
        // A script sees no file.
        if body.file.is_some() {
            return None;
        }
        if body.form.is_empty() {
            return (!body.text.is_empty()).then(|| SeenBody {
                mode: "raw".into(),
                raw: Some(body.text.clone()),
                ..SeenBody::default()
            });
        }
        let parts = build::essence(&body.media_type) == "multipart/form-data";
        let fields: Vec<Field> = body
            .form
            .iter()
            .filter(|f| !f.off)
            .map(|f| Field {
                key: f.name.clone(),
                value: Value::String(f.value.clone()),
                kind: parts.then(|| if f.file.is_some() { "file" } else { "text" }.to_owned()),
                src: f.file.as_ref().map(|f| Value::String(f.file_name.clone())),
                disabled: false,
            })
            .collect();
        (!fields.is_empty()).then(|| match parts {
            true => SeenBody {
                mode: "formdata".into(),
                formdata: Some(fields),
                ..SeenBody::default()
            },
            false => SeenBody {
                mode: "urlencoded".into(),
                urlencoded: Some(fields),
                ..SeenBody::default()
            },
        })
    }

    fn seen(&self, base: &Url) -> Seen {
        let query = self.query().join("&");
        let mark = if query.is_empty() { "" } else { "?" };
        Seen {
            method: self.method().to_owned(),
            url: format!("{}{}{mark}{query}", base_text(base), self.path()),
            headers: self
                .draft
                .headers
                .iter()
                .map(|h| Pair {
                    key: h.name.clone(),
                    value: h.value.clone(),
                })
                .collect(),
            body: self.body(),
        }
    }

    /// Takes what a script made of `given`: only the parts it changed, so the rest keeps what a
    /// script cannot see (a file, a parameter's place in the spec).
    fn take(
        &mut self,
        given: &Seen,
        got: Seen,
        base: &Url,
        read: impl Fn(&str) -> Option<String>,
    ) -> Result<(), String> {
        if got.method != given.method {
            build::check_method_name(&got.method).map_err(|e| e.message)?;
            self.method = Some(got.method);
        }
        if got.url != given.url {
            let (path, query) = under_base(base, &got.url, read)?;
            if path != self.path() {
                self.draft.params.retain(|p| p.location != ApiParamIn::Path);
                self.path = Some(path);
            }
            if query.as_deref().unwrap_or_default() != self.query().join("&") {
                let pairs = self.pairs(query.as_deref().unwrap_or_default());
                self.draft
                    .params
                    .retain(|p| p.location != ApiParamIn::Query);
                self.draft
                    .params
                    .extend(pairs.into_iter().map(|(name, value)| ApiParamValue {
                        location: ApiParamIn::Query,
                        name,
                        value,
                        send_anyway: true,
                        off: false,
                    }));
            }
        }
        if got.body != given.body {
            self.draft.body = got.body.map(|b| self.body_of(b)).transpose()?;
        }
        if got.headers != given.headers {
            self.draft.headers = got
                .headers
                .into_iter()
                .map(|h| ApiHeaderValue {
                    name: h.key,
                    value: h.value,
                    off: false,
                })
                .collect();
        }
        // A body's type is its own field here; in Postman it is the header.
        if let Some(body) = &mut self.draft.body
            && body.form.is_empty()
            && let Some(typed) = self
                .draft
                .headers
                .iter()
                .find(|h| h.name.eq_ignore_ascii_case("content-type"))
        {
            body.media_type.clone_from(&typed.value);
        }
        let most = requests::MAX_PARAMS;
        if self.draft.headers.len() > most || self.draft.params.len() > most {
            return Err(format!("at most {most} params and {most} headers"));
        }
        Ok(())
    }

    fn pairs(&self, query: &str) -> Vec<(String, String)> {
        if self.encodes() {
            return url::form_urlencoded::parse(query.as_bytes())
                .into_owned()
                .collect();
        }
        query
            .split('&')
            .filter(|p| !p.is_empty())
            .map(|p| p.split_once('=').unwrap_or((p, "")))
            .map(|(n, v)| (n.to_owned(), v.to_owned()))
            .collect()
    }

    fn body_of(&self, body: SeenBody) -> Result<ApiBody, String> {
        let before = self.draft.body.as_ref();
        let of = |media_type: &str| ApiBody {
            media_type: media_type.to_owned(),
            text: String::new(),
            form: Vec::new(),
            file: None,
            graphql: None,
        };
        let live = |fields: Option<Vec<Field>>| {
            fields
                .unwrap_or_default()
                .into_iter()
                .filter(|f| !f.disabled)
        };
        Ok(match body.mode.as_str() {
            "raw" => {
                let same = before
                    .filter(|b| b.form.is_empty() && b.file.is_none() && b.graphql.is_none())
                    .map(|b| b.media_type.clone());
                ApiBody {
                    text: body.raw.unwrap_or_default(),
                    ..of(&same.unwrap_or_else(|| "text/plain".into()))
                }
            }
            "graphql" => {
                let g = body.graphql.unwrap_or_default();
                ApiBody {
                    graphql: Some(ApiGraphql {
                        query: text(&g["query"]),
                        variables: text(&g["variables"]),
                        operation_name: Some(text(&g["operationName"])).filter(|n| !n.is_empty()),
                        init_payload: before
                            .and_then(|b| b.graphql.as_ref())
                            .and_then(|g| g.init_payload.clone()),
                    }),
                    ..of("application/json")
                }
            }
            "urlencoded" => ApiBody {
                form: live(body.urlencoded)
                    .map(|f| ApiFormField {
                        name: f.key,
                        value: text(&f.value),
                        file: None,
                        off: false,
                    })
                    .collect(),
                ..of("application/x-www-form-urlencoded")
            },
            "formdata" => ApiBody {
                form: live(body.formdata)
                    .map(|f| {
                        let file = match f.kind.as_deref() {
                            Some("file") => Some(
                                before
                                    .into_iter()
                                    .flat_map(|b| &b.form)
                                    .filter(|o| o.name == f.key)
                                    .filter_map(|o| o.file.clone())
                                    .find(|o| {
                                        f.src.as_ref().map(text).as_ref() == Some(&o.file_name)
                                    })
                                    .ok_or_else(|| {
                                        format!("{}: a script cannot add a file", f.key)
                                    })?,
                            ),
                            _ => None,
                        };
                        Ok(ApiFormField {
                            name: f.key,
                            value: text(&f.value),
                            file,
                            off: false,
                        })
                    })
                    .collect::<Result<_, String>>()?,
                ..of("multipart/form-data")
            },
            other => return Err(format!("a body of the mode {other:?} is not one we send")),
        })
    }

    /// How often each name that `counts` stands as `{{name}}` in the request.
    fn uses(&self, counts: &impl Fn(&str) -> bool) -> BTreeMap<String, usize> {
        fn walk(value: &Value, found: &mut impl FnMut(&str)) {
            match value {
                Value::String(s) => variables::names(s).for_each(&mut *found),
                Value::Array(all) => all.iter().for_each(|v| walk(v, found)),
                Value::Object(all) => all.values().for_each(|v| walk(v, found)),
                _ => {}
            }
        }
        let mut out = BTreeMap::new();
        let mut found = |name: &str| {
            if out.contains_key(name) || counts(name) {
                *out.entry(name.to_owned()).or_default() += 1;
            }
        };
        walk(&json!([self.draft, self.path]), &mut found);
        out
    }
}

/// A parameter's value in a path: what is typed is encoded, its `{{variables}}` stay.
fn segment(value: &str) -> String {
    let mut out = String::new();
    let mut rest = value;
    while let Some(open) = rest.find("{{") {
        let Some(close) = rest[open..].find("}}") else {
            break;
        };
        out.push_str(&build::encode_segment(&rest[..open]));
        out.push_str(&rest[open..open + close + 2]);
        rest = &rest[open + close + 2..];
    }
    out + &build::encode_segment(rest)
}

/// The path and the query of `address`, which must be under `base` (DOC-39 §1, question 3): a
/// whole URL, one that starts with a variable (`{{baseUrl}}/x`), or a path from `/`. What goes out is
/// built from `base` again, never from the script's host.
fn under_base(
    base: &Url,
    address: &str,
    read: impl Fn(&str) -> Option<String>,
) -> Result<(String, Option<String>), String> {
    let base_url = base_text(base);
    let outside = || {
        format!(
            "{} is outside {base_url}: a script reaches only this environment's base URL. For a \
             token from another host, use a login request or OAuth 2",
            address.split(['?', '#']).next().unwrap_or_default()
        )
    };
    let mut address = address.trim().to_owned();
    if let Some(after) = address.strip_prefix("{{")
        && let Some((name, rest)) = after.split_once("}}")
    {
        let name = name.trim();
        let value = read(name).ok_or_else(|| format!("no value for {name}"))?;
        address = format!("{value}{rest}");
    }
    let (rest, prefix) = if address.starts_with('/') {
        (address.as_str(), "")
    } else {
        let host = address.find("://").ok_or_else(outside)? + 3;
        let end = address[host..]
            .find(['/', '?', '#'])
            .map_or(address.len(), |n| host + n);
        let head = Url::parse(&address[..end]).map_err(|_| outside())?;
        let same = head.origin() == base.origin()
            && head.username().is_empty()
            && head.password().is_none()
            && head.path() == "/";
        if !same {
            return Err(outside());
        }
        (&address[end..], base.path().trim_end_matches('/'))
    };
    let rest = rest.split('#').next().unwrap_or_default();
    let (path, query) = match rest.split_once('?') {
        Some((path, query)) => (path, Some(query.to_owned())),
        None => (rest, None),
    };
    let path = path
        .strip_prefix(prefix)
        .filter(|p| p.is_empty() || p.starts_with('/'))
        .ok_or_else(outside)?;
    let path = if path.is_empty() { "/" } else { path };
    Ok((path.to_owned(), query))
}

// The server's side of a script ------------------------------------------------------------------

/// The send the scripts belong to.
pub struct Scene<'a> {
    pub hub: &'a Arc<Hub>,
    pub ctx: &'a Ctx,
    pub profile: &'a ConnectApiProfile,
    pub profile_id: &'a str,
    pub via: &'a crate::core::route::Via,
    pub target: &'a security_types::TargetRef,
    pub env: &'a ApiEnvironmentTarget,
    pub cookies: &'a super::cookies::Jar,
    pub base: Url,
    /// Whether the caller may send a method that writes: the send came through `api.send.write`.
    pub write: bool,
    pub around: Around,
    pub answers: Arc<Answers>,
    /// What was read from the vaults for this send: the person's own scripts only.
    pub vaults: Arc<BTreeMap<String, String>>,
    /// The names of the API, the folders and the request.
    pub location: Vec<String>,
    /// The run the send is of (DOC-39 §5).
    pub run: Option<&'a super::runs::RunSend>,
}

/// Variables changed and not yet kept, by where and name; true for a secret one.
pub type Changed = BTreeMap<(String, String), (Option<Value>, bool)>;

/// The variables as the scripts change them.
struct State {
    mine: MyVariables,
    local: Values,
    changed: Changed,
    /// Secret values that must not be shown.
    hide: Vec<String>,
    /// The requests scripts made, in order.
    sent: Vec<ApiConsoleLine>,
    /// By [`Tally::runs`].
    ran: Vec<ApiScriptRef>,
    errors: Vec<ApiScriptFailure>,
    not_sent: Option<ApiNotSent>,
    /// `setNextRequest`: the last one called, none in it for the end of the iteration.
    next: Option<Option<String>>,
}

pub struct Host<'a> {
    scene: Scene<'a>,
    state: Mutex<State>,
}

/// The answer as the scripts after it get it.
pub struct Answered<'a> {
    pub status: u16,
    pub reason: &'a str,
    pub headers: &'a [(String, String)],
    pub body: &'a [u8],
    pub cut: bool,
    pub total_ms: u64,
}

impl Answered<'_> {
    fn value(&self) -> Value {
        let reason = match self.reason {
            "" => hyper::StatusCode::from_u16(self.status)
                .ok()
                .and_then(|s| s.canonical_reason())
                .unwrap_or_default(),
            said => said,
        };
        let headers: Vec<Value> = self
            .headers
            .iter()
            .map(|(k, v)| json!({ "key": k, "value": v }))
            .collect();
        let mut out = json!({
            "code": self.status, "status": reason, "headers": headers,
            "timeMs": self.total_ms, "size": self.body.len(),
        });
        if self.cut || self.body.len() > MAX_SCRIPT_BODY {
            let most = MAX_SCRIPT_BODY / (1024 * 1024);
            out["bodyError"] = json!(format!("the body is larger than {most} MiB"));
        } else {
            out["body"] = json!(String::from_utf8_lossy(self.body));
        }
        out
    }
}

/// Every text in `value` with the secrets as `•••`.
fn mask_all(value: &mut Value, hide: &[String]) {
    match value {
        Value::String(s) => *s = mask(s, hide),
        Value::Array(all) => all.iter_mut().for_each(|v| mask_all(v, hide)),
        Value::Object(all) => all.values_mut().for_each(|v| mask_all(v, hide)),
        _ => {}
    }
}

impl<'a> Host<'a> {
    /// `schemes`: my own credentials.
    pub fn new(
        scene: Scene<'a>,
        mine: MyVariables,
        schemes: &BTreeMap<String, String>,
    ) -> Host<'a> {
        let host = Host {
            state: Mutex::new(State {
                hide: Vec::new(),
                mine,
                local: Values::new(),
                changed: BTreeMap::new(),
                sent: Vec::new(),
                ran: Vec::new(),
                errors: Vec::new(),
                not_sent: None,
                next: None,
            }),
            scene,
        };
        let known: Vec<String> = {
            let state = host.state();
            let theirs = state.mine.secret.values().chain(schemes.values());
            theirs
                .chain(host.scene.env.schemes.values())
                .cloned()
                .collect()
        };
        host.hide(known);
        host
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Adds secrets that must not be shown; the longest go first, so one that holds another is
    /// masked whole.
    pub fn hide(&self, secrets: impl IntoIterator<Item = String>) {
        let mut state = self.state();
        state
            .hide
            .extend(secrets.into_iter().filter(|s| !s.is_empty()));
        state
            .hide
            .sort_by(|a, b| b.len().cmp(&a.len()).then_with(|| a.cmp(b)));
        state.hide.dedup();
    }

    /// My variables as they are now, for the request, and what the send needs besides.
    pub fn variables(&self) -> (MyVariables, Scripted) {
        let state = self.state();
        // The row of the data file goes after the send's own values (DOC-39 §3.6).
        let mut local = self.row();
        local.extend(state.local.clone());
        let scripted = Scripted {
            method: None,
            path: None,
            local,
            secrets: state.hide.clone(),
        };
        (state.mine.clone(), scripted)
    }

    /// The row of the data file as variables.
    fn row(&self) -> Values {
        self.scene.run.map(|r| (*r.row).clone()).unwrap_or_default()
    }

    /// The secrets known so far.
    pub fn hidden(&self) -> Vec<String> {
        self.state().hide.clone()
    }

    /// The variables changed since the last call or [`Host::keep`].
    pub fn take_changed(&self) -> Changed {
        std::mem::take(&mut self.state().changed)
    }

    /// The request a script named to come next in a run.
    pub fn next(&self) -> Option<Option<String>> {
        self.state().next.clone()
    }

    /// A variable an after-response rule set. In a run it is kept with the scripts' own.
    pub fn rule_set(&self, name: &str, value: Value, secret: bool) {
        if secret {
            self.hide([text(&value)]);
        }
        let mut state = self.state();
        if self.scene.run.is_some() {
            let at = (self.scene.env.id.clone(), name.to_owned());
            state.changed.insert(at, (Some(value.clone()), secret));
        }
        match secret {
            true => {
                state.mine.secret.insert(name.to_owned(), text(&value));
            }
            false => state.mine.environment.put(name, value),
        }
    }

    fn input(
        &self,
        placed: &Placed,
        seen: &Seen,
        draft: &ApiItemDraft,
        cookies: &[(String, String)],
        answer: Option<&Value>,
    ) -> Value {
        let state = self.state();
        let mut environment = state.mine.environment.values.clone();
        if placed.theirs() {
            let secret = state.mine.secret.iter();
            environment.extend(secret.map(|(k, v)| (k.clone(), Value::String(v.clone()))));
            // What the request reads from a vault, by its reference.
            let vaults = self.scene.vaults.iter();
            environment.extend(vaults.map(|(k, v)| (k.clone(), Value::String(v.clone()))));
        }
        let cookies: Vec<Value> = cookies
            .iter()
            .map(|(name, value)| json!({ "name": name, "value": value }))
            .collect();
        let (iteration, iterations) = self
            .scene
            .run
            .map_or((0, 1), |r| (r.iteration, r.iterations));
        let row = self.scene.run.map(|r| &*r.row);
        let mut input = json!({
            "event": if answer.is_some() { "test" } else { "prerequest" },
            "request": seen,
            "scopes": {
                "environment": environment,
                "inherited": self.scene.around.inherited.values,
                "shared": self.scene.around.shared,
                "collection": state.mine.every.values,
                "folders": self.scene.around.folders,
                "api": self.scene.around.api,
                "globals": state.mine.all_apis.values,
                "data": row.unwrap_or(&BTreeMap::new()),
                "local": state.local,
            },
            "cookies": cookies,
            "info": {
                "requestName": draft.name,
                "requestId": draft.id,
                "location": self.scene.location,
                "run": self.scene.run.is_some(),
                "iteration": iteration,
                "iterationCount": iterations,
            },
        });
        if let Some(answer) = answer {
            input["response"] = answer.clone();
        }
        // Before the send nothing of the person's scripts or secrets is in it yet.
        if !placed.theirs() && answer.is_some() {
            mask_all(&mut input, &state.hide);
        }
        input
    }

    /// Notes the `setNextRequest` of a script that ended.
    fn named(&self, result: &Value) {
        if let Some(next) = result["next"].as_object() {
            self.state().next = Some(next["name"].as_str().map(str::to_owned));
        }
    }

    fn failed(&self, script: ApiScriptRef, error: ScriptError) {
        self.state().errors.push(ApiScriptFailure {
            script,
            message: error.message,
            line: error.line,
        });
    }

    fn wrong(&self, script: ApiScriptRef, message: String) -> ApiNotSent {
        self.state().errors.push(ApiScriptFailure {
            script,
            message,
            line: None,
        });
        ApiNotSent::ScriptFailed
    }

    /// Runs the scripts before the send on `work`; says why the request is not sent, if it is not.
    pub async fn before(
        &self,
        scripts: &[Placed],
        work: &mut Work,
        tally: &mut Tally,
    ) -> Option<ApiNotSent> {
        let stop = self.run_before(scripts, work, tally).await.err();
        self.state().not_sent = stop;
        stop
    }

    async fn run_before(
        &self,
        scripts: &[Placed],
        work: &mut Work,
        tally: &mut Tally,
    ) -> Result<(), ApiNotSent> {
        let event = ApiScriptEvent::Before;
        let live: Vec<&Placed> = scripts
            .iter()
            .filter(|p| !p.scripts.before.trim().is_empty())
            .collect();
        let Some(first) = live.first() else {
            return Ok(());
        };
        let user = &self.scene.ctx.principal().id;
        let mut worker = workers()
            .start(user, tally)
            .await
            .map_err(|e| self.wrong(first.at(event), e.message))?;
        for placed in live {
            let at = placed.at(event);
            let given = work.seen(&self.scene.base);
            let cookies = self.cookies_at(&work.path());
            let input = self.input(placed, &given, &work.draft, &cookies, None);
            let script = Script {
                source: placed.scripts.before.clone(),
                input: input.to_string(),
            };
            self.state().ran.push(at.clone());
            let ran = worker
                .run(script, tally, |ask| self.ask(placed, event, ask))
                .await;
            let result = match ran {
                Ok(result) => result.unwrap_or_default(),
                Err(e) => {
                    self.failed(at, e);
                    return Err(ApiNotSent::ScriptFailed);
                }
            };
            self.named(&result);
            if result["skip"] == Value::Bool(true) {
                return Err(ApiNotSent::Skipped);
            }
            let got: Seen = serde_json::from_value(result["request"].clone()).map_err(|e| {
                self.wrong(
                    at.clone(),
                    format!("the request it left cannot be read: {e}"),
                )
            })?;
            self.changed(placed, work, &given, got)
                .map_err(|message| self.wrong(at, message))?;
        }
        Ok(())
    }

    /// Takes a script's changes to the request, within what it may do.
    fn changed(
        &self,
        placed: &Placed,
        work: &mut Work,
        given: &Seen,
        got: Seen,
    ) -> Result<(), String> {
        // One of the person's variables may name a secret one: that counts too.
        let vars = self.vars(true);
        let secret = |name: &str| !placed.theirs() && vars.reaches_secret(name);
        let before = work.uses(&secret);
        work.take(given, got, &self.scene.base, |name| {
            self.lookup(placed.theirs(), name)
        })?;
        // A GraphQL POST may be a query: the send reads its document after this and decides.
        let graphql = work
            .draft
            .body
            .as_ref()
            .is_some_and(|b| b.graphql.is_some());
        if !(graphql && work.method() == "POST") {
            self.may_send(work.method())?;
        }
        for (name, count) in work.uses(&secret) {
            if count > before.get(&name).copied().unwrap_or(0) {
                return Err(format!(
                    "the API's script added {{{{{name}}}}}, one of your secret variables: only your \
                     own scripts may use it"
                ));
            }
        }
        Ok(())
    }

    fn may_send(&self, method: &str) -> Result<(), String> {
        if !self.scene.write && !build::READ_METHODS.contains(&method) {
            return Err(format!(
                "a script may send {method} only with the permission api.write"
            ));
        }
        Ok(())
    }

    /// Runs the scripts after the send. One that fails does not stop the others.
    pub async fn after(
        &self,
        scripts: &[Placed],
        work: &Work,
        answer: &Answered<'_>,
        url: &Url,
        tally: &mut Tally,
    ) {
        let event = ApiScriptEvent::After;
        let live: Vec<&Placed> = scripts
            .iter()
            .filter(|p| !p.scripts.after.trim().is_empty())
            .collect();
        let Some(first) = live.first() else {
            return;
        };
        let user = &self.scene.ctx.principal().id;
        let mut worker = match workers().start(user, tally).await {
            Ok(worker) => worker,
            Err(e) => return self.failed(first.at(event), e),
        };
        let seen = work.seen(&self.scene.base);
        let answer = answer.value();
        for placed in live {
            let at = placed.at(event);
            let cookies = self.scene.cookies.pairs(&self.scene.env.id, url);
            let input = self.input(placed, &seen, &work.draft, &cookies, Some(&answer));
            let script = Script {
                source: placed.scripts.after.clone(),
                input: input.to_string(),
            };
            self.state().ran.push(at.clone());
            let ran = worker
                .run(script, tally, |ask| self.ask(placed, event, ask))
                .await;
            match ran {
                Ok(result) => self.named(&result.unwrap_or_default()),
                Err(e) => {
                    self.failed(at, e);
                    if worker.is_broken() {
                        break;
                    }
                }
            }
        }
    }

    /// What a script asks for and waits for; an error becomes the script's, at its line.
    async fn ask(&self, placed: &Placed, event: ApiScriptEvent, ask: Ask) -> Result<Value, String> {
        match ask {
            Ask::Set(change) => self.set(placed.theirs(), change).map(|()| Value::Null),
            // An unknown one stays as typed.
            Ask::Dynamic(name) => Ok(super::dynamic::make(&name).into()),
            Ask::Resolve(_) => Err("a script may not look up names".to_owned()),
            Ask::Cookies(call) => self.cookies(placed.theirs(), &call),
            Ask::Send(request) => self.send(placed, event, &request).await,
        }
    }

    /// The variables as they are now, as a request resolves them; without the secret ones for the
    /// API's scripts.
    fn vars(&self, theirs: bool) -> Variables {
        let mut given = self.row();
        let mut mine = {
            let state = self.state();
            given.extend(state.local.clone());
            state.mine.clone()
        };
        if !theirs {
            mine.secret.clear();
        }
        let vaults = match theirs {
            true => Arc::clone(&self.scene.vaults),
            false => Arc::default(),
        };
        variables::ordered(given, &mine, &self.scene.around)
            .answered(Arc::clone(&self.scene.answers))
            .with_vaults(vaults)
    }

    /// The variable `name`, as a request resolves it.
    fn lookup(&self, theirs: bool, name: &str) -> Option<String> {
        let mut vars = self.vars(theirs);
        let value = vars.resolve(&format!("{{{{{name}}}}}"));
        (variables::is_name(name) && vars.all_found().is_ok()).then_some(value)
    }

    fn set(&self, theirs: bool, change: Change) -> Result<(), String> {
        let Change { scope, name, value } = change;
        if !is_variable(&name) {
            return Err(format!(
                "{name:?} is not a variable's name: a letter or _ and up to 63 letters, digits, _ . -"
            ));
        }
        let written = value.as_ref().map(text);
        if written
            .as_ref()
            .is_some_and(|v| v.len() > MAX_VARIABLE_BYTES)
        {
            let most = MAX_VARIABLE_BYTES / 1024;
            return Err(format!("{name}: a value is at most {most} KiB"));
        }
        let mut state = self.state();
        let state = &mut *state;
        if scope == Scope::Environment && !theirs && state.mine.secret.contains_key(&name) {
            return Err(format!(
                "{name} is one of your secret variables: the API's script cannot change it"
            ));
        }
        // One that holds a secret is kept as a secret, and so is a new value of a secret one.
        let secret = scope != Scope::Local
            && written.as_ref().filter(|v| !v.is_empty()).is_some_and(|v| {
                (scope == Scope::Environment && state.mine.secret.contains_key(&name))
                    || state.hide.iter().any(|s| v.contains(s.as_str()))
            });
        let at = match scope {
            Scope::Local => None,
            Scope::Collection => Some(EVERY_ENVIRONMENT),
            Scope::Global => Some(ALL_APIS),
            Scope::Environment => Some(self.scene.env.id.as_str()),
        };
        // What a script gives is text to a send: a `{{name}}` in it is not filled in.
        let full = |has: bool, len: usize| match !has && len >= MAX_VARIABLES {
            true => Err(format!("at most {MAX_VARIABLES} variables")),
            false => Ok(()),
        };
        let mine = &mut state.mine;
        let own = match scope {
            Scope::Local => {
                match &value {
                    Some(value) => {
                        full(state.local.contains_key(&name), state.local.len())?;
                        state.local.insert(name.clone(), value.clone());
                    }
                    None => {
                        state.local.remove(&name);
                    }
                }
                None
            }
            Scope::Environment if secret => {
                full(mine.secret.contains_key(&name), mine.secret.len())?;
                mine.environment.remove(&name);
                mine.secret
                    .insert(name.clone(), written.clone().unwrap_or_default());
                None
            }
            Scope::Environment => {
                mine.secret.remove(&name);
                Some(&mut mine.environment)
            }
            Scope::Collection => Some(&mut mine.every),
            Scope::Global => Some(&mut mine.all_apis),
        };
        match (own, &value) {
            (Some(own), Some(value)) => {
                full(own.values.contains_key(&name), own.values.len())?;
                own.put(&name, value.clone());
            }
            (Some(own), None) => own.remove(&name),
            (None, _) => {}
        }
        let new_secret = written.filter(|_| secret);
        if let Some(at) = at {
            state.changed.insert((at.to_owned(), name), (value, secret));
        }
        if let Some(value) = new_secret
            && !state.hide.contains(&value)
        {
            let at = state.hide.partition_point(|s| s.len() >= value.len());
            state.hide.insert(at, value);
        }
        Ok(())
    }

    /// Keeps the variables changed since the last call; gives back their names and, when they
    /// could not be kept, why.
    pub async fn keep(&self, store: &Arc<Store>) -> (Vec<String>, Option<ToolError>) {
        let changed = self.take_changed();
        let user = &self.scene.ctx.principal().id;
        keep_changed(
            store,
            self.scene.profile_id,
            user,
            &self.scene.env.id,
            changed,
        )
        .await
    }

    fn cookies_at(&self, path: &str) -> Vec<(String, String)> {
        let mut url = self.scene.base.clone();
        url.set_path(&format!("{}{path}", url.path().trim_end_matches('/')));
        self.scene.cookies.pairs(&self.scene.env.id, &url)
    }

    /// `pm.cookies.jar()`: the cookies of the base URL's own host.
    fn cookies(&self, theirs: bool, call: &CookieCall) -> Result<Value, String> {
        let (path, _) = under_base(&self.scene.base, &call.url, |n| self.lookup(theirs, n))?;
        let env = self.scene.env.id.as_str();
        let jar = self.scene.cookies;
        let host = self.scene.base.host_str().unwrap_or_default();
        let named = || {
            let name = call.args.first().and_then(Value::as_str);
            name.ok_or_else(|| "a cookie's name is missing".to_owned())
        };
        Ok(match call.action {
            CookieAction::Get => {
                let name = named()?;
                let found = self.cookies_at(&path).into_iter().find(|(n, _)| n == name);
                found.map(|(_, value)| value).into()
            }
            CookieAction::GetAll => self
                .cookies_at(&path)
                .into_iter()
                .map(|(name, value)| json!({ "name": name, "value": value }))
                .collect(),
            CookieAction::Set => {
                let given = call.args.first().unwrap_or(&Value::Null);
                if let (Some(line), None) = (given.as_str(), call.args.get(1)) {
                    let mut url = self.scene.base.clone();
                    url.set_path(&format!("{}{path}", url.path().trim_end_matches('/')));
                    jar.store(env, &url, &[line]);
                    return Ok(Value::Null);
                }
                let part = |key: &str| given.get(key).map(text);
                let name = given.as_str().map(str::to_owned);
                let cookie = super::cookies::ApiCookie {
                    name: name
                        .or_else(|| part("name"))
                        .or_else(|| part("key"))
                        .unwrap_or_default(),
                    value: match call.args.get(1) {
                        Some(value) => text(value),
                        None => part("value").unwrap_or_default(),
                    },
                    domain: host.to_owned(),
                    host_only: true,
                    path: part("path").unwrap_or_else(|| "/".to_owned()),
                    secure: given["secure"] == Value::Bool(true),
                    http_only: given["httpOnly"] == Value::Bool(true),
                    expires: None,
                };
                jar.set(env, cookie).map_err(str::to_owned)?;
                Value::Null
            }
            CookieAction::Unset => {
                jar.delete(env, Some(named()?), Some(host), None);
                Value::Null
            }
            CookieAction::Clear => {
                jar.delete(env, None, Some(host), None);
                Value::Null
            }
        })
    }

    /// `pm.sendRequest`.
    async fn send(
        &self,
        placed: &Placed,
        event: ApiScriptEvent,
        request: &Value,
    ) -> Result<Value, String> {
        let made = self.make(placed.theirs(), request);
        let (method, url) = match &made {
            Ok(made) => (made.method.clone(), made.target.as_string()),
            Err(_) => (
                clip(&text(&request["method"]), build::MAX_METHOD),
                clip(&text(&request["url"]), 2048),
            ),
        };
        let sent = match made {
            Ok(made) => self.exchange(made).await,
            Err(e) => Err(e),
        };
        let (status, total_ms, error) = match &sent {
            Ok(a) => (Some(a.status), Some(a.total_ms), None),
            Err(e) => (None, None, Some(e.clone())),
        };
        self.state().sent.push(ApiConsoleLine::Request {
            script: placed.at(event),
            method,
            url,
            status,
            total_ms,
            error,
        });
        let a = sent?;
        let mut answer = Answered {
            status: a.status,
            reason: &a.reason,
            headers: &a.headers,
            body: &a.body,
            cut: a.cut,
            total_ms: a.total_ms,
        }
        .value();
        if !placed.theirs() {
            mask_all(&mut answer, &self.state().hide);
        }
        Ok(answer)
    }

    /// The request a script describes, checked as every send is (DOC-30 §3.8).
    fn make(&self, theirs: bool, request: &Value) -> Result<Made, String> {
        let request: Seen = serde_json::from_value(request.clone())
            .map_err(|e| format!("the request cannot be read: {e}"))?;
        let method = request.method.to_ascii_uppercase();
        let said = |e: Refused| e.message;
        build::check_method_name(&method).map_err(said)?;
        self.may_send(&method)?;
        let mut vars = self.vars(theirs);
        let (path, query) = under_base(&self.scene.base, &request.url, |n| self.lookup(theirs, n))?;
        let mut values = BTreeMap::new();
        let path = build::fill_path(&path, &mut vars, &mut values).map_err(said)?;
        let query: Vec<(String, String)> =
            url::form_urlencoded::parse(query.unwrap_or_default().as_bytes())
                .map(|(name, value)| (vars.resolve(&name), vars.resolve(&value)))
                .collect();
        let target = build::url(&self.scene.base, &path, &values, &query, true).map_err(said)?;
        let mut headers = Vec::new();
        for h in &request.headers {
            build::check_header_name("", &h.key).map_err(said)?;
            let value = vars.resolve(&h.value);
            build::check_value("", &value).map_err(|e| format!("{}: {}", h.key, e.message))?;
            headers.push((h.key.clone(), value));
        }
        let fields = |fields: Option<Vec<Field>>, vars: &mut Variables| {
            let live = fields.unwrap_or_default().into_iter();
            live.filter(|f| !f.disabled)
                .map(|f| match f.kind.as_deref() {
                    Some("file") => Err(format!("{}: a script cannot send a file", f.key)),
                    _ => Ok((f.key, vars.resolve(&text(&f.value)))),
                })
                .collect::<Result<Vec<_>, String>>()
        };
        let mut media = None;
        let body = match request.body {
            None => Vec::new(),
            Some(b) => match b.mode.as_str() {
                "urlencoded" => {
                    media = Some("application/x-www-form-urlencoded".to_owned());
                    build::form_urlencoded(&fields(b.urlencoded, &mut vars)?)
                }
                "formdata" => {
                    let parts: Vec<build::Part> = fields(b.formdata, &mut vars)?
                        .into_iter()
                        .map(|(name, value)| build::Part::Text(name, value))
                        .collect();
                    let (pieces, boundary) = build::multipart(&parts);
                    media = Some(format!("multipart/form-data; boundary={boundary}"));
                    pieces
                        .into_iter()
                        .flat_map(|p| match p {
                            Piece::Bytes(bytes) => bytes,
                            Piece::File(_) => Vec::new(),
                        })
                        .collect()
                }
                "graphql" => {
                    let g = b.graphql.unwrap_or_default();
                    let variables = vars.resolve(&text(&g["variables"]));
                    let variables: Value = serde_json::from_str(&variables).unwrap_or_default();
                    media = Some("application/json".to_owned());
                    let mut sent = json!({ "query": vars.resolve(&text(&g["query"])), "variables": variables });
                    let name = vars.resolve(&text(&g["operationName"]));
                    if !name.is_empty() {
                        sent["operationName"] = Value::String(name);
                    }
                    sent.to_string().into_bytes()
                }
                _ => vars.resolve(&b.raw.unwrap_or_default()).into_bytes(),
            },
        };
        if body.len() > build::MAX_BODY {
            let most = build::MAX_BODY / 1024;
            return Err(format!("a request body is at most {most} KiB"));
        }
        if let Some(name) = vars.missing.first()
            && self.state().mine.secret.contains_key(name)
        {
            return Err(format!(
                "{name} is one of your secret variables: only your own scripts may use it"
            ));
        }
        vars.all_found().map_err(said)?;
        let has = |headers: &[(String, String)], name: &str| {
            headers.iter().any(|(h, _)| h.eq_ignore_ascii_case(name))
        };
        if let Some(media) = media {
            headers.retain(|(h, _)| !h.eq_ignore_ascii_case("content-type"));
            headers.push(("Content-Type".into(), media));
        } else if !body.is_empty() && !has(&headers, "content-type") {
            headers.push(("Content-Type".into(), "text/plain".into()));
        }
        if !has(&headers, "user-agent") {
            let agent = concat!("Mightyconsole/", env!("CARGO_PKG_VERSION"));
            headers.push(("User-Agent".into(), agent.into()));
        }
        Ok(Made {
            method,
            target,
            headers,
            body,
        })
    }

    async fn exchange(&self, made: Made) -> Result<super::http::Exchange, String> {
        let Scene {
            hub, ctx, profile, ..
        } = self.scene;
        match self.scene.run {
            Some(run) => run.budget.take().await?,
            None => hub.spend_send(&ctx.principal().id)?,
        }
        let url = made.target.url();
        let mut request = hyper::Request::builder()
            .method(made.method.as_str())
            .uri(made.target.path_query.as_str())
            .header(hyper::header::HOST, host_header(&made.target.base));
        for (name, value) in &made.headers {
            request = request.header(name.as_str(), value);
        }
        let request = request
            .body(super::http::body(vec![Piece::Bytes(made.body)]))
            .map_err(|e| e.to_string())?;
        let tls = match url.scheme() {
            "https" => Some(Arc::new(
                super::client::tls_config(profile, &url, None).map_err(|e| e.message)?,
            )),
            _ => None,
        };
        let path = mask(made.target.path(), &self.state().hide);
        let mut fields = vec![
            ("profile", self.scene.profile_id.to_owned()),
            ("environment", self.scene.env.id.clone()),
            ("method", made.method.clone()),
            ("endpoint", clip(&path, AUDIT_PATH_BYTES)),
            ("credential", "none".to_owned()),
        ];
        if let Some(run) = self.scene.run {
            fields.push(("run", run.run_id.clone()));
        }
        hub.audit_event(&crate::audit::Event::ApiScriptSend {
            principal: ctx.principal().clone(),
            target: Some(self.scene.target.clone()),
            // The context's own: a run goes on after its call ended.
            parent: ctx.correlation_id().to_owned(),
            risk: match build::READ_METHODS.contains(&made.method.as_str()) {
                true => Risk::Read,
                false => Risk::Write,
            },
            fields,
        });
        let connector = super::client::connector(profile, self.scene.via.clone());
        super::http::exchange(
            connector,
            tls,
            &url,
            request,
            SCRIPT_SEND_TIME,
            super::http::Wire::HTTP1,
        )
        .await
        .map_err(|e| e.message)
    }

    /// How many scripts ran so far.
    pub fn ran(&self) -> usize {
        self.state().ran.len()
    }

    /// What the scripts did, for the answer: every secret known by now is masked.
    pub fn outcome(&self, tally: &Tally, not_kept: Option<String>) -> ApiScriptsRun {
        let state = self.state();
        let shown = |text: &str| mask(text, &state.hide);
        let request = |line: &ApiConsoleLine| {
            let mut line = line.clone();
            if let ApiConsoleLine::Request { url, error, .. } = &mut line {
                *url = shown(url);
                *error = error.as_deref().map(shown);
            }
            line
        };
        let mut console = Vec::new();
        let mut made = tally.cleared.min(state.sent.len());
        for line in &tally.log {
            let until = line.sends.min(state.sent.len()).max(made);
            console.extend(state.sent[made..until].iter().map(request));
            made = until;
            console.push(ApiConsoleLine::Log {
                script: state.ran[line.run].clone(),
                level: line.level,
                text: shown(&line.text),
                line: line.line,
            });
        }
        console.extend(state.sent[made..].iter().map(request));
        ApiScriptsRun {
            tests: tally
                .tests
                .iter()
                .map(|t| ApiScriptTest {
                    script: state.ran[t.run].clone(),
                    name: shown(&t.name),
                    outcome: t.outcome,
                    error: t.error.as_deref().map(shown),
                    line: t.line,
                })
                .collect(),
            tests_cut: tally.tests_cut,
            console,
            console_cut: tally.log_cut,
            errors: state
                .errors
                .iter()
                .map(|e| ApiScriptFailure {
                    message: shown(&e.message),
                    ..e.clone()
                })
                .collect(),
            not_kept,
            not_sent: state.not_sent,
        }
    }
}

/// Keeps `changed` as `user`'s variables; gives back their names and, when they could not be kept,
/// why.
pub async fn keep_changed(
    store: &Arc<Store>,
    profile: &str,
    user: &str,
    env: &str,
    changed: Changed,
) -> (Vec<String>, Option<ToolError>) {
    if changed.is_empty() {
        return (Vec::new(), None);
    }
    let names: BTreeSet<String> = changed.keys().map(|(_, name)| name.clone()).collect();
    let (store, profile, user, env) = (
        Arc::clone(store),
        profile.to_owned(),
        user.to_owned(),
        env.to_owned(),
    );
    let kept = blocking(move || {
        let field = |name: &str| format!("environments.{env}.variables.{name}");
        let mut plain: Vec<VariableChange> = Vec::new();
        for ((at, name), (value, secret)) in changed {
            // A secret variable is one environment's: one for every environment goes to this.
            match value {
                Some(value) if secret => {
                    mine_secrets::put(&store, &profile, &user, &field(&name), text(&value))?;
                    plain.push((at, name, None));
                }
                value => {
                    if at == env {
                        mine_secrets::remove(&store, &profile, &user, &field(&name))?;
                    }
                    plain.push((at, name, value));
                }
            }
        }
        prefs::change_variables(&store, &profile, &user, &plain)
    })
    .await;
    (names.into_iter().collect(), kept.err())
}

/// A request of a script, ready to go.
struct Made {
    method: String,
    target: build::Target,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

#[cfg(test)]
#[path = "scripts/tests.rs"]
mod tests;
