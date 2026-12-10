//! The cookie jar (DOC-30 §3.16, OQ 24): the cookies an API's answers set, kept in memory for
//! the connection that received them (one person's), per environment, and sent back by the
//! domain and path rules of RFC 6265. Gone at disconnect; never in the store.
//!
//! shortcut: no public-suffix list offline, so a `Domain` of two labels such as `co.uk` is taken
//! as asked; a target that sets one only reaches its own siblings under that name.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use url::Url;

use super::prefs::envs_of;
use super::{TOOL, blocking, conn, store_of};
use crate::core::{Hub, ToolError, ToolResult};

/// Cookies kept per environment of a connection.
pub const MAX_COOKIES: usize = 300;
/// A cookie's name and value together.
pub const MAX_COOKIE_BYTES: usize = 4096;

/// A kept cookie.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCookie {
    pub name: String,
    pub value: String,
    /// The host it is sent to, and with `hostOnly` false its subdomains too.
    pub domain: String,
    pub host_only: bool,
    pub path: String,
    pub secure: bool,
    pub http_only: bool,
    /// When it expires, in Unix milliseconds; none for a session cookie.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub expires: Option<i64>,
}

impl ApiCookie {
    fn same(&self, other: &ApiCookie) -> bool {
        self.name == other.name && self.domain == other.domain && self.path == other.path
    }

    fn sent_to(&self, url: &Url, now: i64) -> bool {
        let Some(host) = url.host_str().map(str::to_ascii_lowercase) else {
            return false;
        };
        let domain = if self.host_only {
            host == self.domain
        } else {
            domain_matches(&host, &self.domain)
        };
        domain
            && path_matches(url.path(), &self.path)
            && (!self.secure || url.scheme() == "https")
            && self.expires.is_none_or(|t| t > now)
    }
}

/// The jar of one connection.
#[derive(Default)]
pub struct Jar(Mutex<BTreeMap<String, Vec<ApiCookie>>>);

pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn is_ip(host: &str) -> bool {
    host.parse::<std::net::IpAddr>().is_ok() || host.starts_with('[')
}

fn domain_matches(host: &str, domain: &str) -> bool {
    host == domain
        || (!is_ip(host)
            && host
                .strip_suffix(domain)
                .is_some_and(|rest| rest.ends_with('.')))
}

fn path_matches(path: &str, cookie: &str) -> bool {
    path == cookie
        || path
            .strip_prefix(cookie)
            .is_some_and(|rest| cookie.ends_with('/') || rest.starts_with('/'))
}

/// The directory of a request path (RFC 6265 §5.1.4).
fn default_path(path: &str) -> String {
    match path.rfind('/') {
        Some(0) | None => "/".into(),
        Some(i) => path[..i].into(),
    }
}

/// The cookie a `Set-Cookie` value sets for an answer from `url`, and whether it is live (an
/// expired one deletes the kept one); `None` when it is refused.
fn parse(url: &Url, value: &str, now: i64) -> Option<(ApiCookie, bool)> {
    let c = cookie::Cookie::parse(value.to_owned()).ok()?;
    let host = url.host_str()?.to_ascii_lowercase();
    if c.name().is_empty() || c.name().len() + c.value().len() > MAX_COOKIE_BYTES {
        return None;
    }
    let (domain, host_only) = match c
        .domain()
        .map(|d| d.trim_start_matches('.').to_ascii_lowercase())
    {
        Some(d) if !d.is_empty() => {
            // Not a whole top-level domain, and only the host itself or a parent of it.
            if !(d == host || (d.contains('.') && domain_matches(&host, &d))) {
                return None;
            }
            (d, false)
        }
        _ => (host, true),
    };
    let secure = c.secure().unwrap_or(false);
    if secure && url.scheme() != "https" {
        return None;
    }
    let expires = match (c.max_age(), c.expires_datetime()) {
        (Some(age), _) => Some(now.saturating_add(age.whole_seconds().saturating_mul(1000))),
        (None, Some(at)) => {
            Some(i64::try_from(at.unix_timestamp_nanos() / 1_000_000).unwrap_or(i64::MAX))
        }
        (None, None) => None,
    };
    let path = c
        .path()
        .filter(|p| p.starts_with('/'))
        .map_or_else(|| default_path(url.path()), str::to_owned);
    let cookie = ApiCookie {
        name: c.name().to_owned(),
        value: c.value().to_owned(),
        domain,
        host_only,
        path,
        secure,
        http_only: c.http_only().unwrap_or(false),
        expires,
    };
    let live = cookie.expires.is_none_or(|t| t > now);
    Some((cookie, live))
}

impl Jar {
    /// Keeps the cookies an answer from `url` set; gives back the ones kept.
    pub fn store(&self, env: &str, url: &Url, set_cookies: &[&str]) -> Vec<ApiCookie> {
        self.store_at(env, url, set_cookies, now_ms())
    }

    fn store_at(&self, env: &str, url: &Url, set_cookies: &[&str], now: i64) -> Vec<ApiCookie> {
        let mut jar = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let list = jar.entry(env.to_owned()).or_default();
        let mut kept = Vec::new();
        for value in set_cookies {
            let Some((cookie, live)) = parse(url, value, now) else {
                continue;
            };
            list.retain(|c| !c.same(&cookie));
            if live {
                list.push(cookie.clone());
                kept.push(cookie);
            }
        }
        list.retain(|c| c.expires.is_none_or(|t| t > now));
        // The oldest go first.
        let over = list.len().saturating_sub(MAX_COOKIES);
        list.drain(..over);
        kept
    }

    /// The `Cookie` pairs for a request to `url`, the longest path first.
    pub fn pairs(&self, env: &str, url: &Url) -> Vec<(String, String)> {
        self.pairs_at(env, url, now_ms())
    }

    fn pairs_at(&self, env: &str, url: &Url, now: i64) -> Vec<(String, String)> {
        let jar = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let mut sent: Vec<&ApiCookie> = jar
            .get(env)
            .into_iter()
            .flatten()
            .filter(|c| c.sent_to(url, now))
            .collect();
        sent.sort_by_key(|c| std::cmp::Reverse(c.path.len()));
        sent.into_iter()
            .map(|c| (c.name.clone(), c.value.clone()))
            .collect()
    }

    /// Every live cookie of an environment.
    pub fn list(&self, env: &str) -> Vec<ApiCookie> {
        let now = now_ms();
        let jar = self.0.lock().unwrap_or_else(|e| e.into_inner());
        jar.get(env)
            .into_iter()
            .flatten()
            .filter(|c| c.expires.is_none_or(|t| t > now))
            .cloned()
            .collect()
    }

    /// Adds a cookie, or replaces the one with its name, domain and path.
    pub fn set(&self, env: &str, cookie: ApiCookie) -> Result<(), &'static str> {
        if cookie.name.is_empty()
            || cookie.name.len() + cookie.value.len() > MAX_COOKIE_BYTES
            || cookie.domain.is_empty()
            || !cookie.path.starts_with('/')
            || [&cookie.name, &cookie.value, &cookie.domain, &cookie.path]
                .iter()
                .any(|s| s.chars().any(|c| c.is_control() || c == ';'))
            || cookie.name.contains(['=', ' ', ','])
        {
            return Err(
                "a name without = ; , or spaces, a value without ;, a domain, and a path from /; \
                 at most 4 KiB",
            );
        }
        let mut jar = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let list = jar.entry(env.to_owned()).or_default();
        list.retain(|c| !c.same(&cookie));
        if list.len() >= MAX_COOKIES {
            list.remove(0);
        }
        list.push(ApiCookie {
            domain: cookie.domain.to_ascii_lowercase(),
            ..cookie
        });
        Ok(())
    }

    /// Removes the cookies of an environment that match what is given; all of them when nothing
    /// is. Gives back how many went.
    pub fn delete(
        &self,
        env: &str,
        name: Option<&str>,
        domain: Option<&str>,
        path: Option<&str>,
    ) -> usize {
        let mut jar = self.0.lock().unwrap_or_else(|e| e.into_inner());
        let Some(list) = jar.get_mut(env) else {
            return 0;
        };
        let before = list.len();
        list.retain(|c| {
            !(name.is_none_or(|n| c.name == n)
                && domain.is_none_or(|d| c.domain.eq_ignore_ascii_case(d))
                && path.is_none_or(|p| c.path == p))
        });
        before - list.len()
    }
}

/// A `Cookie` header with `jar`'s pairs first and `typed`'s (the request's own cookie parameters
/// and the credential) after; a typed name wins over the jar's.
pub fn merge(jar: &[(String, String)], typed: Option<&str>) -> Option<String> {
    let typed_names: Vec<&str> = typed
        .into_iter()
        .flat_map(|t| t.split("; "))
        .filter_map(|p| p.split_once('=').map(|(n, _)| n))
        .collect();
    let mut parts: Vec<String> = jar
        .iter()
        .filter(|(n, _)| !typed_names.contains(&n.as_str()))
        .map(|(n, v)| format!("{n}={v}"))
        .collect();
    parts.extend(typed.filter(|t| !t.is_empty()).map(str::to_owned));
    (!parts.is_empty()).then(|| parts.join("; "))
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCookiesInput {
    pub conn_id: String,
    pub environment: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCookiesOutput {
    pub cookies: Vec<ApiCookie>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCookieSetInput {
    pub conn_id: String,
    pub environment: String,
    pub cookie: ApiCookie,
}

/// What to delete: the cookies matching every part given; all of the environment's when none is.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCookiesDeleteInput {
    pub conn_id: String,
    pub environment: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub name: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub domain: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub path: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCookiesDeleted {
    pub deleted: u32,
}

/// `api.cookies.*`: the cookie manager of a connection's jar.
pub struct ApiCookiesApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.cookies")]
impl ApiCookiesApi {
    /// The cookies the jar holds for an environment.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: ApiCookiesInput) -> ToolResult<ApiCookiesOutput> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        Ok(ApiCookiesOutput {
            cookies: handle.value.cookies.list(&input.environment),
        })
    }

    /// Adds a cookie by hand, or changes the one with its name, domain and path.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["cookie.value"])]
    async fn set(&self, ctx: Ctx, input: ApiCookieSetInput) -> ToolResult<ApiCookiesOutput> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let profile = handle.value.profile_id.clone();
        let store = store_of(&self.0)?;
        let env = input.environment.clone();
        blocking(move || {
            if envs_of(&store, &profile)?.iter().any(|e| e.id == env) {
                Ok(())
            } else {
                Err(ToolError::invalid(
                    TOOL,
                    "environment",
                    format!("this API has no environment {env:?}"),
                ))
            }
        })
        .await?;
        handle
            .value
            .cookies
            .set(&input.environment, input.cookie)
            .map_err(|m| ToolError::invalid(TOOL, "cookie", m))?;
        Ok(ApiCookiesOutput {
            cookies: handle.value.cookies.list(&input.environment),
        })
    }

    /// Deletes cookies from the jar.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn delete(
        &self,
        ctx: Ctx,
        input: ApiCookiesDeleteInput,
    ) -> ToolResult<ApiCookiesDeleted> {
        let handle = conn(&self.0, &ctx, &input.conn_id)?;
        let deleted = handle.value.cookies.delete(
            &input.environment,
            input.name.as_deref(),
            input.domain.as_deref(),
            input.path.as_deref(),
        );
        Ok(ApiCookiesDeleted {
            deleted: u32::try_from(deleted).unwrap_or(u32::MAX),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOW: i64 = 1_700_000_000_000;

    fn url(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    fn names(jar: &Jar, to: &str) -> Vec<String> {
        jar.pairs_at("dev", &url(to), NOW)
            .into_iter()
            .map(|(n, v)| format!("{n}={v}"))
            .collect()
    }

    #[test]
    fn a_cookie_goes_back_to_its_host_and_path() {
        let jar = Jar::default();
        let from = url("https://api.example.com/v1/login");
        let kept = jar.store_at(
            "dev",
            &from,
            &[
                "sid=abc; Path=/v1; HttpOnly; Secure",
                "theme=dark",
                "wide=1; Domain=.example.com; Path=/",
            ],
            NOW,
        );
        assert_eq!(kept.len(), 3);
        assert_eq!(kept[1].path, "/v1", "the default path is the directory");
        assert!(kept[0].http_only && kept[0].secure && kept[1].host_only && !kept[2].host_only);
        assert_eq!(
            names(&jar, "https://api.example.com/v1/users"),
            ["sid=abc", "theme=dark", "wide=1"]
        );
        // Another host of the domain gets only the domain cookie; a sibling path none of /v1's.
        assert_eq!(names(&jar, "https://www.example.com/v1/users"), ["wide=1"]);
        assert_eq!(names(&jar, "https://api.example.com/v10"), ["wide=1"]);
        // Secure only over https; other environments have their own jar.
        assert_eq!(
            names(&jar, "http://api.example.com/v1/x"),
            ["theme=dark", "wide=1"]
        );
        assert!(jar.pairs_at("prod", &from, NOW).is_empty());
    }

    #[test]
    fn a_foreign_or_top_level_domain_or_an_insecure_secure_cookie_is_refused() {
        let jar = Jar::default();
        let from = url("http://api.example.com/");
        let kept = jar.store_at(
            "dev",
            &from,
            &[
                "a=1; Domain=other.com",
                "b=1; Domain=com",
                "c=1; Secure",
                "=nameless",
                "d=1; Domain=example.com",
            ],
            NOW,
        );
        assert_eq!(
            kept.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(),
            ["d"]
        );
        // An IP address takes no domain cookies but its own.
        let ip = url("http://10.0.0.5/");
        assert!(
            jar.store_at("dev", &ip, &["e=1; Domain=0.0.5"], NOW)
                .is_empty()
        );
        assert_eq!(jar.store_at("dev", &ip, &["e=1"], NOW).len(), 1);
    }

    #[test]
    fn expiry_replaces_and_deletes() {
        let jar = Jar::default();
        let from = url("https://h.test/");
        jar.store_at("dev", &from, &["a=1; Max-Age=60", "b=1"], NOW);
        assert_eq!(names(&jar, "https://h.test/"), ["a=1", "b=1"]);
        jar.store_at("dev", &from, &["a=2"], NOW);
        assert_eq!(names(&jar, "https://h.test/"), ["b=1", "a=2"]);
        jar.store_at("dev", &from, &["b=; Max-Age=0"], NOW);
        assert_eq!(names(&jar, "https://h.test/"), ["a=2"]);
        jar.store_at("dev", &from, &["c=1; Max-Age=1"], NOW);
        assert_eq!(
            jar.pairs_at("dev", &url("https://h.test/"), NOW + 2000)
                .len(),
            1
        );
        jar.store_at(
            "dev",
            &from,
            &["d=1; Expires=Wed, 21 Oct 2015 07:28:00 GMT"],
            NOW,
        );
        assert!(!names(&jar, "https://h.test/").contains(&"d=1".to_owned()));
    }

    #[test]
    fn the_jar_keeps_at_most_its_limit() {
        let jar = Jar::default();
        let from = url("https://h.test/");
        let many: Vec<String> = (0..MAX_COOKIES + 5).map(|i| format!("c{i}=1")).collect();
        let refs: Vec<&str> = many.iter().map(String::as_str).collect();
        jar.store_at("dev", &from, &refs, NOW);
        let left = jar.pairs_at("dev", &from, NOW);
        assert_eq!(left.len(), MAX_COOKIES);
        assert_eq!(left[0].0, "c5", "the oldest went");
        let big = format!("big={}", "x".repeat(MAX_COOKIE_BYTES));
        assert!(jar.store_at("dev", &from, &[big.as_str()], NOW).is_empty());
    }

    #[test]
    fn set_and_delete_by_hand() {
        let jar = Jar::default();
        let cookie = ApiCookie {
            name: "sid".into(),
            value: "v".into(),
            domain: "H.test".into(),
            host_only: true,
            path: "/".into(),
            secure: false,
            http_only: false,
            expires: None,
        };
        jar.set("dev", cookie.clone()).unwrap();
        assert_eq!(jar.list("dev")[0].domain, "h.test");
        assert!(
            jar.set(
                "dev",
                ApiCookie {
                    value: "a;b".into(),
                    ..cookie.clone()
                }
            )
            .is_err()
        );
        assert!(
            jar.set(
                "dev",
                ApiCookie {
                    path: "x".into(),
                    ..cookie.clone()
                }
            )
            .is_err()
        );
        jar.set(
            "dev",
            ApiCookie {
                name: "other".into(),
                ..cookie
            },
        )
        .unwrap();
        assert_eq!(jar.delete("dev", Some("sid"), None, None), 1);
        assert_eq!(jar.delete("dev", None, None, None), 1);
        assert!(jar.list("dev").is_empty());
    }

    #[test]
    fn typed_cookies_win_over_the_jars() {
        let jar = [
            ("sid".to_owned(), "jar".to_owned()),
            ("t".to_owned(), "1".to_owned()),
        ];
        assert_eq!(
            merge(&jar, Some("sid=typed; x=2")).as_deref(),
            Some("t=1; sid=typed; x=2")
        );
        assert_eq!(merge(&jar, None).as_deref(), Some("sid=jar; t=1"));
        assert_eq!(merge(&[], None), None);
    }
}
