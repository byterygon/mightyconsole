//! The HTTP client of an API (DOC-30 §3.2, §3.8.2): GETs of the spec link, the URLs found from it
//! and the environments' base URLs. Every connection goes through the API's Reached from line and
//! the outbound policy ([`Connector`]); TLS is always verified ([`client_config`]). The server's
//! own machine is reached only when the API is marked so (DOC-30 OQ 2).
//!
//! Redirects are followed here, so each one is a new connection the policy checks, and the spec
//! link's credential goes only to the origin of the link as entered (§3.2): a redirect or a spec
//! on another origin is fetched without it. Messages name addresses, never a header value.

use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use bytes::Bytes;
use http_body_util::{BodyExt as _, Empty, Limited};
use hyper::header::{
    ACCEPT, AUTHORIZATION, CONTENT_LENGTH, CONTENT_TYPE, ETAG, HeaderName, HeaderValue,
    IF_MODIFIED_SINCE, IF_NONE_MATCH, LAST_MODIFIED, LOCATION, USER_AGENT,
};
use hyper::{Request, StatusCode};
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use url::{Origin, Url};

use super::discover::{ACCEPT as SPEC_ACCEPT, Answer, Fetch, FetchError, MAX_REDIRECTS, max_bytes};
use super::{ApiCredential, ConnectApiProfile, TOOL};
use crate::core::outbound::Connector;
use crate::core::route::Via;
use crate::core::tls::{client_config, plain_config};
use crate::core::{ToolError, ToolErrorKind};

/// Time to open a connection (§3.8.3).
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// One fetch, its body included.
const FETCH_TIMEOUT: Duration = Duration::from_secs(30);
/// An environment's base URL, which only says whether it answers.
const PROBE_BYTES: usize = 64 * 1024;

type Http = Client<HttpsConnector<Connector>, Empty<Bytes>>;

/// The header the spec link's credential travels in, and the origin it may go to.
struct Credential {
    origin: Origin,
    name: HeaderName,
    value: HeaderValue,
}

pub struct SpecClient {
    http: Http,
    credential: Option<Credential>,
}

/// A conditional GET's validators (§3.4).
#[derive(Debug, Clone, Default)]
pub struct Validators {
    pub etag: Option<String>,
    pub last_modified: Option<String>,
}

fn invalid(field: &str, message: impl Into<String>) -> ToolError {
    ToolError::invalid(TOOL, field, message)
}

fn sensitive(text: &str, field: &str) -> Result<HeaderValue, ToolError> {
    let mut value = HeaderValue::from_str(text)
        .map_err(|_| invalid(field, "has characters a header cannot carry"))?;
    value.set_sensitive(true);
    Ok(value)
}

/// The TLS of `profile`: always verified, against its pinned CA or the system's roots. The
/// system's trust store is needed only for https: a plain HTTP API on a machine without one
/// still works.
pub fn tls_config(profile: &ConnectApiProfile) -> Result<rustls::ClientConfig, ToolError> {
    // A token endpoint is reached as the API is: its pinned CA, expected name and client
    // certificate hold there too (DOC-30 OQ 66).
    let token_urls = profile
        .extra_schemes
        .iter()
        .filter_map(|s| s.oauth2())
        .flat_map(|o| {
            [
                Some(&o.token_url),
                o.refresh_url.as_ref(),
                o.device_url.as_ref(),
            ]
            .into_iter()
            .flatten()
            .map(String::as_str)
        });
    let https = profile
        .spec
        .iter()
        .map(|s| s.link.as_str())
        .chain(profile.environments.iter().map(|e| e.base_url.as_str()))
        .chain(token_urls)
        .any(|u| u.trim_start().starts_with("https:"));
    if !https {
        return Ok(plain_config());
    }
    client_config(&profile.tls.clone().unwrap_or_default()).map_err(|e| invalid(e.field, e.message))
}

/// The TCP side of `profile`'s connections: through `via` and the outbound policy, the server's
/// own machine only when the API is marked so (DOC-30 OQ 2).
pub fn connector(profile: &ConnectApiProfile, via: Via) -> Connector {
    Connector::new(TOOL, Some(CONNECT_TIMEOUT))
        .via(via)
        .own_machine(profile.on_server_host)
}

impl SpecClient {
    /// The client of `profile`, connecting through `via`.
    pub fn new(profile: &ConnectApiProfile, via: Via) -> Result<SpecClient, ToolError> {
        let credential = match &profile.spec {
            Some(spec) => {
                let link = Url::parse(spec.link.trim())
                    .map_err(|_| invalid("spec.link", "not an address"))?;
                let secret = spec.secret.as_deref().unwrap_or_default();
                match (spec.credential, secret.is_empty()) {
                    (ApiCredential::None, _) | (_, true) => None,
                    (ApiCredential::Basic, false) => {
                        let user = spec.username.as_deref().unwrap_or_default();
                        let token = BASE64.encode(format!("{user}:{secret}"));
                        Some(Credential {
                            origin: link.origin(),
                            name: AUTHORIZATION,
                            value: sensitive(&format!("Basic {token}"), "spec.secret")?,
                        })
                    }
                    (ApiCredential::Header, false) => {
                        let name = spec.header_name.as_deref().unwrap_or_default();
                        Some(Credential {
                            origin: link.origin(),
                            name: HeaderName::from_bytes(name.trim().as_bytes())
                                .map_err(|_| invalid("spec.headerName", "not a header name"))?,
                            value: sensitive(secret, "spec.secret")?,
                        })
                    }
                }
            }
            None => None,
        };
        let connector = hyper_rustls::HttpsConnectorBuilder::new()
            .with_tls_config(tls_config(profile)?)
            .https_or_http()
            .enable_http1()
            .wrap_connector(connector(profile, via));
        Ok(SpecClient {
            http: Client::builder(TokioExecutor::new()).build(connector),
            credential,
        })
    }

    /// One GET, no redirect followed; the body read up to `limit` bytes.
    async fn once(
        &self,
        url: &Url,
        accept: &str,
        validators: Option<&Validators>,
        limit: impl Fn(&str) -> usize,
    ) -> Result<(Answer, Option<String>), FetchError> {
        let mut request = Request::get(url.as_str())
            .header(
                USER_AGENT,
                concat!("Mightyconsole/", env!("CARGO_PKG_VERSION")),
            )
            .header(ACCEPT, accept);
        if let Some(c) = self
            .credential
            .as_ref()
            .filter(|c| c.origin == url.origin())
        {
            request = request.header(c.name.clone(), c.value.clone());
        }
        if let Some(v) = validators {
            if let Some(etag) = v
                .etag
                .as_deref()
                .and_then(|e| HeaderValue::from_str(e).ok())
            {
                request = request.header(IF_NONE_MATCH, etag);
            }
            if let Some(at) = v
                .last_modified
                .as_deref()
                .and_then(|e| HeaderValue::from_str(e).ok())
            {
                request = request.header(IF_MODIFIED_SINCE, at);
            }
        }
        let request = request
            .body(Empty::new())
            .map_err(|e| FetchError::Unreachable(format!("{}: {e}", where_(url))))?;
        let fetch = async {
            let response = self
                .http
                .request(request)
                .await
                .map_err(|e| FetchError::Unreachable(transport_error(url, &e)))?;
            let header = |name| {
                response
                    .headers()
                    .get(name)
                    .and_then(|v| v.to_str().ok())
                    .map(str::to_owned)
            };
            let content_type = header(CONTENT_TYPE).unwrap_or_default();
            let (etag, last_modified, location) =
                (header(ETAG), header(LAST_MODIFIED), header(LOCATION));
            let status = response.status();
            let max = limit(&content_type);
            let over =
                || FetchError::OverLimit(format!("{} answered more than {max} bytes", where_(url)));
            if header(CONTENT_LENGTH)
                .and_then(|n| n.parse::<usize>().ok())
                .is_some_and(|n| n > max)
            {
                return Err(over());
            }
            let body = Limited::new(response.into_body(), max)
                .collect()
                .await
                .map_err(|e| {
                    if e.is::<http_body_util::LengthLimitError>() {
                        over()
                    } else {
                        FetchError::Unreachable(format!("reading {} failed: {e}", where_(url)))
                    }
                })?
                .to_bytes()
                .to_vec();
            let answer = Answer {
                url: Some(url.clone()),
                status: status.as_u16(),
                content_type,
                etag,
                last_modified,
                body,
            };
            Ok((answer, location.filter(|_| status.is_redirection())))
        };
        tokio::time::timeout(FETCH_TIMEOUT, fetch)
            .await
            .map_err(|_| {
                FetchError::Unreachable(format!("{} did not answer in time", where_(url)))
            })?
    }

    /// A GET with its redirects followed, each a new connection the policy checks.
    pub async fn fetch(
        &self,
        url: &Url,
        validators: Option<&Validators>,
    ) -> Result<Answer, FetchError> {
        let mut at = url.clone();
        for _ in 0..=MAX_REDIRECTS {
            let (answer, location) = self.once(&at, SPEC_ACCEPT, validators, max_bytes).await?;
            let Some(location) = location else {
                return Ok(answer);
            };
            at = next_hop(&at, &location)?;
        }
        Err(FetchError::Unreachable(format!(
            "{} redirects more than {MAX_REDIRECTS} times",
            where_(url)
        )))
    }

    /// Whether `base` answers: its HTTP status, redirects not followed, no credential sent
    /// (DOC-30 §3.11 `api.test`).
    pub async fn probe(&self, base: &Url) -> Result<u16, String> {
        // The spec link's credential is not an environment's: never sent to a base URL.
        let bare = SpecClient {
            http: self.http.clone(),
            credential: None,
        };
        match bare.once(base, "*/*", None, |_| PROBE_BYTES).await {
            Ok((answer, _)) => Ok(answer.status),
            // A large answer is still an answer.
            Err(FetchError::OverLimit(_)) => Ok(StatusCode::OK.as_u16()),
            Err(FetchError::Unreachable(e)) => Err(e),
        }
    }
}

impl Fetch for SpecClient {
    async fn get(&self, url: &Url) -> Result<Answer, FetchError> {
        self.fetch(url, None).await
    }
}

/// Where a redirect goes: http or https, without a login in it.
fn next_hop(from: &Url, location: &str) -> Result<Url, FetchError> {
    let next = from
        .join(location)
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https") && u.has_host())
        .filter(|u| u.username().is_empty() && u.password().is_none())
        .ok_or_else(|| {
            FetchError::Unreachable(format!(
                "{} redirects to an address this server does not follow",
                where_(from)
            ))
        })?;
    Ok(next)
}

/// `scheme://host:port/path` of `url`, for messages (no query: it may carry a token).
fn where_(url: &Url) -> String {
    format!("{}{}", url.origin().ascii_serialization(), url.path())
}

/// A failure before any HTTP status, as words: refused by the policy or a hop, unreachable, TLS.
fn transport_error(url: &Url, e: &(dyn std::error::Error + 'static)) -> String {
    if let Some(route) = crate::core::outbound::route_failure(e) {
        return route.message;
    }
    let mut cause = e.to_string();
    let mut at: Option<&(dyn std::error::Error + 'static)> = Some(e);
    while let Some(err) = at {
        if let Some(tls) = err.downcast_ref::<rustls::Error>() {
            return format!("TLS with {} failed: {tls}", where_(url));
        }
        cause = err.to_string();
        at = match err
            .downcast_ref::<std::io::Error>()
            .and_then(|io| io.get_ref())
        {
            Some(inner) => Some(inner),
            None => err.source(),
        };
    }
    format!("cannot reach {}: {cause}", where_(url))
}

impl From<FetchError> for ToolError {
    fn from(e: FetchError) -> ToolError {
        match e {
            FetchError::Unreachable(m) => ToolError::new(ToolErrorKind::Connect, TOOL, m),
            FetchError::OverLimit(m) => ToolError::new(ToolErrorKind::Remote, TOOL, m),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_redirect_goes_to_http_without_a_login() {
        let from = Url::parse("https://a.example/docs/index.html").unwrap();
        assert_eq!(
            next_hop(&from, "../v3/api-docs").unwrap().as_str(),
            "https://a.example/v3/api-docs"
        );
        for refused in [
            "file:///etc/passwd",
            "https://u:p@b.example/",
            "javascript:x",
        ] {
            assert!(next_hop(&from, refused).is_err(), "{refused}");
        }
        assert_eq!(
            where_(&Url::parse("https://a.example:8443/x?token=t").unwrap()),
            "https://a.example:8443/x"
        );
    }
}
