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
use super::{ApiCredential, ConnectApiProfile, TOOL, hosts};
use crate::core::outbound::Connector;
use crate::core::route::Via;
use crate::core::tls::{TlsOptions, client_config, plain_config};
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
    /// The clients of the hosts with TLS settings of their own, by their pattern.
    hosts: Vec<(String, Http)>,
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

/// The TLS `url`'s host is reached with: always verified, by the settings of its entry in the
/// API's list of hosts, else the general ones, against the pinned CA or the system's roots.
/// `mine`: my own certificate and key as PEM, in place of the API's.
pub fn tls_config(
    profile: &ConnectApiProfile,
    url: &Url,
    mine: Option<&str>,
) -> Result<rustls::ClientConfig, ToolError> {
    let (at, mut options) = profile.tls_of(url.host_str().unwrap_or_default());
    if let Some(pem) = mine {
        options.client_cert_pem = Some(pem.to_owned());
        options.client_key_pem = Some(pem.to_owned());
    }
    config_of(&at, &options)
}

fn config_of(at: &str, options: &TlsOptions) -> Result<rustls::ClientConfig, ToolError> {
    client_config(options).map_err(|e| invalid(&e.field.replacen("tls", at, 1), e.message))
}

/// The general settings of `profile`. The system's trust store is needed only for https: an API
/// that needs none of them on a machine without one still works.
fn general_config(profile: &ConnectApiProfile) -> Result<rustls::ClientConfig, ToolError> {
    let link = profile.spec.iter().map(|s| s.link.as_str());
    let used = link
        .chain(profile.environments.iter().map(|e| e.base_url.as_str()))
        .chain(
            profile
                .environments
                .iter()
                .flat_map(|e| [&e.grpc_url, &e.graphql_url, &e.subscription_url])
                .filter_map(|url| url.as_deref()),
        )
        .filter_map(hosts::https_host)
        .any(|host| profile.tls_of(&host).0 == "tls");
    if !used {
        return Ok(plain_config());
    }
    config_of("tls", &profile.tls.clone().unwrap_or_default())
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
        let client = |tls: rustls::ClientConfig| -> Http {
            let connector = hyper_rustls::HttpsConnectorBuilder::new()
                .with_tls_config(tls)
                .https_or_http()
                .enable_http1()
                .wrap_connector(connector(profile, via.clone()));
            Client::builder(TokioExecutor::new()).build(connector)
        };
        let hosts = profile
            .tls_hosts
            .iter()
            .map(|e| {
                let at = format!("tls.hosts.{}", e.host);
                Ok((e.host.clone(), client(config_of(&at, &e.tls)?)))
            })
            .collect::<Result<_, ToolError>>()?;
        Ok(SpecClient {
            http: client(general_config(profile)?),
            hosts,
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
            let host = url.host_str().unwrap_or_default();
            let own = self.hosts.iter().find(|(p, _)| hosts::matches(p, host));
            let response = own
                .map_or(&self.http, |(_, http)| http)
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

    /// One GET below an environment's base URL, at most `max` bytes: redirects not followed, no
    /// credential sent.
    pub async fn plain(&self, url: &Url, max: usize) -> Result<Answer, FetchError> {
        // The spec link's credential is not an environment's: never sent to a base URL.
        let bare = SpecClient {
            http: self.http.clone(),
            hosts: self.hosts.clone(),
            credential: None,
        };
        let (answer, _) = bare.once(url, "*/*", None, |_| max).await?;
        Ok(answer)
    }

    /// Whether `base` answers: its HTTP status, redirects not followed, no credential sent
    /// (DOC-30 §3.11 `api.test`).
    pub async fn probe(&self, base: &Url) -> Result<u16, String> {
        match self.plain(base, PROBE_BYTES).await {
            Ok(answer) => Ok(answer.status),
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
