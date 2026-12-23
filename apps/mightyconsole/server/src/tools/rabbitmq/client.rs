//! The client of RabbitMQ's HTTP API (DOC-36 §9): hyper through the server's outbound policy and
//! the profile's path ([`Connector`]), TLS by [`crate::core::tls`], HTTP Basic.
//!
//! No redirect is followed (it would carry the password to another address), a reply is read up
//! to 16 MiB, and every name in a path is percent-encoded (`/` is `%2F`); `.` and `..` are
//! refused, because RabbitMQ resolves them after decoding. Errors name the server's address and
//! RabbitMQ's own reason, never a header, and never a text that holds the password.

use std::fmt;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use bytes::Bytes;
use http_body_util::{BodyExt as _, Full, LengthLimitError, Limited};
use hyper::header::{ACCEPT, AUTHORIZATION, CONTENT_TYPE, HeaderValue, USER_AGENT};
use hyper::{Method, Request, StatusCode};
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use serde_json::Value;

use super::TOOL;
use super::profile::{self, ConnectRabbitmqProfile};
use crate::core::outbound::{self, Connector};
use crate::core::route::Via;
use crate::core::tls::{client_config, plain_config};
use crate::core::{RemoteError, ToolError, ToolErrorKind};

/// Time to open a TCP connection to the server.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// Deadline of one call, its reply included (DOC-21 §2.4: 30 s).
const CALL_TIMEOUT: Duration = Duration::from_secs(30);

/// Largest reply read (DOC-36 §9).
pub const MAX_BODY: usize = 16 * 1024 * 1024;

/// Longest reason of RabbitMQ's kept for Details.
const MAX_DETAIL: usize = 2000;

/// A call that failed.
#[derive(Debug)]
pub struct Failure {
    pub error: ToolError,
    /// The request may have reached RabbitMQ and nobody said what came of it: what it asked for may
    /// have happened. No answer, one that is not RabbitMQ's, or any 5xx: a proxy that gave up
    /// (502, 504), or RabbitMQ failing at a point nobody knows.
    pub unanswered: bool,
}

impl From<ToolError> for Failure {
    fn from(error: ToolError) -> Failure {
        Failure {
            error,
            unanswered: false,
        }
    }
}

pub struct HttpApi {
    http: Client<HttpsConnector<Connector>, Full<Bytes>>,
    /// The API's base URL without a trailing `/` (a path prefix is kept).
    base: String,
    /// `host:port`, for messages.
    address: String,
    username: String,
    password: String,
    /// The `Authorization` header, marked sensitive.
    authorization: HeaderValue,
    timeout: Duration,
}

impl fmt::Debug for HttpApi {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("HttpApi")
            .field("base", &self.base)
            .field("username", &self.username)
            .finish_non_exhaustive()
    }
}

/// A name in a path or a query: everything but the unreserved characters is percent-encoded.
fn encode_segment(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for b in name.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// Whether RabbitMQ would leave this name out of a path, and with `..` the one before it too. It
/// decodes the path first, so encoding the dots does not help.
pub fn is_dot_segment(name: &str) -> bool {
    matches!(name, "." | "..")
}

/// `/api/<path>`, each part one name. `Invalid` when one is a dot segment: another object, or
/// another kind of object, would be meant.
fn api_path(path: &[&str]) -> Result<String, ToolError> {
    if let Some(at) = path.iter().position(|p| is_dot_segment(p)) {
        let field = if at == 1 { "vhost" } else { "name" };
        let message = format!(
            "RabbitMQ's HTTP API cannot be asked for something named {:?}",
            path[at]
        );
        return Err(ToolError::invalid(TOOL, field, message));
    }
    let names: Vec<String> = path.iter().map(|p| encode_segment(p)).collect();
    Ok(format!("/api/{}", names.join("/")))
}

impl HttpApi {
    /// The client of `profile`, reached `via` its path; `Invalid` names the profile's field.
    pub fn new(profile: &ConnectRabbitmqProfile, via: Via) -> Result<HttpApi, ToolError> {
        let invalid = |field: &str, message: &str| ToolError::invalid(TOOL, field, message);
        let url = profile::management_url(&profile.management_url)
            .map_err(|e| invalid("managementUrl", e))?;
        profile::check_username(&profile.username).map_err(|e| invalid("username", e))?;
        let password = profile
            .password
            .clone()
            .filter(|p| !p.is_empty())
            .ok_or_else(|| invalid("password", "the password is required"))?;
        let login = STANDARD.encode(format!("{}:{password}", profile.username));
        let mut authorization =
            HeaderValue::from_str(&format!("Basic {login}")).expect("base64 is a header value");
        authorization.set_sensitive(true);
        let tls = if url.scheme() == "https" {
            client_config(&profile.tls.clone().unwrap_or_default()).map_err(|e| {
                // The key is the profile's secret `clientKeyPem`.
                let field = match e.field {
                    "tls.clientKeyPem" => "clientKeyPem",
                    field => field,
                };
                invalid(field, &e.message)
            })?
        } else {
            plain_config()
        };
        let connector = hyper_rustls::HttpsConnectorBuilder::new()
            .with_tls_config(tls)
            .https_or_http()
            .enable_http1()
            .wrap_connector(Connector::new(TOOL, Some(CONNECT_TIMEOUT)).via(via));
        let host = url.host_str().unwrap_or_default();
        Ok(HttpApi {
            http: Client::builder(TokioExecutor::new()).build(connector),
            base: url.as_str().trim_end_matches('/').to_owned(),
            address: match url.port_or_known_default() {
                Some(port) => format!("{host}:{port}"),
                None => host.to_owned(),
            },
            username: profile.username.clone(),
            password,
            authorization,
            timeout: CALL_TIMEOUT,
        })
    }

    /// The profile's user.
    pub fn username(&self) -> &str {
        &self.username
    }

    /// `GET /api/<path>`, each part one name; `resource` is what a 404 means (`queue`, ...).
    pub async fn get(&self, path: &[&str], resource: &str) -> Result<Value, ToolError> {
        self.get_with(path, &[], resource).await
    }

    /// [`HttpApi::get`] with query parameters.
    pub async fn get_with(
        &self,
        path: &[&str],
        query: &[(&str, &str)],
        resource: &str,
    ) -> Result<Value, ToolError> {
        self.call(Method::GET, path, query, None, resource, self.timeout)
            .await
            .map_err(|failure| failure.error)
    }

    /// `POST /api/<path>` with a JSON body; its reply may take `limit`, because RabbitMQ answers
    /// some of them only when a queue or a confirm did.
    pub async fn post(
        &self,
        path: &[&str],
        body: &Value,
        resource: &str,
        limit: Duration,
    ) -> Result<Value, Failure> {
        self.call(Method::POST, path, &[], Some(body), resource, limit)
            .await
    }

    /// `PUT`, `POST` or `DELETE /api/<path>` that changes something and answers with no body;
    /// whether it made what was not there before (201).
    pub async fn change(
        &self,
        method: Method,
        path: &[&str],
        query: &[(&str, &str)],
        body: Option<&Value>,
        resource: &str,
    ) -> Result<bool, ToolError> {
        self.exchange(method, path, query, body, resource, self.timeout)
            .await
            .map(|(status, _)| status == StatusCode::CREATED)
            .map_err(|failure| {
                let mut error = failure.error;
                if failure.unanswered {
                    error
                        .message
                        .push_str("; it may have been done all the same");
                }
                error
            })
    }

    async fn call(
        &self,
        method: Method,
        path: &[&str],
        query: &[(&str, &str)],
        body: Option<&Value>,
        resource: &str,
        limit: Duration,
    ) -> Result<Value, Failure> {
        let (_, reply) = self
            .exchange(method, path, query, body, resource, limit)
            .await?;
        serde_json::from_slice(&reply).map_err(|_| Failure {
            error: self.not_rabbitmq(&format!("/api/{}", path.join("/"))),
            unanswered: true,
        })
    }

    async fn exchange(
        &self,
        method: Method,
        path: &[&str],
        query: &[(&str, &str)],
        body: Option<&Value>,
        resource: &str,
        limit: Duration,
    ) -> Result<(StatusCode, Bytes), Failure> {
        let mut url = format!("{}{}", self.base, api_path(path)?);
        for (i, (key, value)) in query.iter().enumerate() {
            url.push(if i == 0 { '?' } else { '&' });
            url.push_str(&format!("{key}={}", encode_segment(value)));
        }
        let mut request = Request::builder()
            .method(method)
            .uri(url)
            .header(
                USER_AGENT,
                concat!("mightyconsole/", env!("CARGO_PKG_VERSION")),
            )
            // Not only JSON: RabbitMQ answers a purge, which has no body, with 406 then.
            .header(ACCEPT, "application/json, */*;q=0.5")
            .header(AUTHORIZATION, self.authorization.clone());
        if body.is_some() {
            request = request.header(CONTENT_TYPE, "application/json");
        }
        let body = body.map(|b| Bytes::from(b.to_string())).unwrap_or_default();
        let request = request
            .body(Full::new(body))
            .map_err(|_| ToolError::invalid(TOOL, "managementUrl", "not an address of HTTP"))?;
        let (status, body) = tokio::time::timeout(limit, self.send(request))
            .await
            .map_err(|_| Failure {
                error: self.timed_out(),
                unanswered: true,
            })??;
        if !status.is_success() {
            return Err(Failure {
                error: self.refused(status, &body, resource),
                unanswered: status.is_server_error(),
            });
        }
        Ok((status, body))
    }

    async fn send(&self, request: Request<Full<Bytes>>) -> Result<(StatusCode, Bytes), Failure> {
        let response = self.http.request(request).await.map_err(|e| Failure {
            error: self.transport_error(&e, e.is_connect()),
            unanswered: !e.is_connect(),
        })?;
        let status = response.status();
        let body = Limited::new(response.into_body(), MAX_BODY)
            .collect()
            .await
            .map_err(|e| {
                let error = if e.is::<LengthLimitError>() {
                    self.remote(format!(
                        "{} sent a reply of more than {} MiB",
                        self.address,
                        MAX_BODY >> 20
                    ))
                } else {
                    self.transport_error(&*e, false)
                };
                Failure {
                    error,
                    unanswered: true,
                }
            })?;
        Ok((status, body.to_bytes()))
    }

    /// The server took the request, or the connection, and said nothing.
    pub fn timed_out(&self) -> ToolError {
        ToolError::new(
            ToolErrorKind::Connect,
            TOOL,
            format!("{} did not answer in time", self.address),
        )
    }

    fn remote(&self, message: String) -> ToolError {
        ToolError::new(ToolErrorKind::Remote, TOOL, message)
    }

    /// A 200 that is not the HTTP API's: another service, or a proxy's sign-in page.
    pub fn not_rabbitmq(&self, path: &str) -> ToolError {
        self.remote(format!(
            "{} answered {path} with something else than RabbitMQ's HTTP API does; check the \
             management URL and its path",
            self.address
        ))
    }

    /// A failure before any HTTP status: the path, TLS, unreachable, or a broken connection.
    fn transport_error(
        &self,
        e: &(dyn std::error::Error + 'static),
        connecting: bool,
    ) -> ToolError {
        if let Some(route) = outbound::route_failure(e) {
            return route;
        }
        let causes = causes(e);
        if let Some(tls) = causes
            .iter()
            .find_map(|c| c.downcast_ref::<rustls::Error>())
        {
            let message = format!("TLS with {} failed: {tls}", self.address);
            return ToolError::new(ToolErrorKind::Tls, TOOL, message);
        }
        let root = causes.last().map(ToString::to_string).unwrap_or_default();
        let message = if connecting {
            format!("cannot reach {}: {root}", self.address)
        } else {
            format!("the connection to {} failed: {root}", self.address)
        };
        ToolError::new(ToolErrorKind::Connect, TOOL, message)
    }

    /// A status that is no success, as a [`ToolError`]. Only RabbitMQ's own `error` and `reason`
    /// are kept; another body (a proxy's page) is not shown.
    fn refused(&self, status: StatusCode, body: &[u8], resource: &str) -> ToolError {
        let body: Value = serde_json::from_slice(body).unwrap_or_default();
        let text = |key: &str| {
            body[key]
                .as_str()
                .filter(|s| !s.is_empty() && !self.holds_secret(s))
                .map(|s| s.chars().take(MAX_DETAIL).collect::<String>())
        };
        let reason = text("reason");
        let answered = format!(
            "{} answered {} {}",
            self.address,
            status.as_u16(),
            status.canonical_reason().unwrap_or("error")
        );
        let said = match &reason {
            Some(reason) => format!("{answered}: {reason}"),
            None => answered.clone(),
        };
        let error = |kind, message| ToolError::new(kind, TOOL, message);
        let error = match status.as_u16() {
            // RabbitMQ answers 401 both to a wrong login and to a right one without a tag. The
            // reason is compared as it came: a password such as `user` hides it from `reason`.
            401 if body["reason"] == "Not management user" => error(
                ToolErrorKind::Forbidden,
                format!(
                    "RabbitMQ's HTTP API refuses the user {}: it needs the management, policymaker, \
                     monitoring or administrator tag",
                    self.username
                ),
            ),
            // The login is right, and RabbitMQ refuses this one thing (a virtual host, an exchange
            // of its own).
            401 if body["reason"] == "Access refused." => error(ToolErrorKind::Forbidden, said),
            401 => error(
                ToolErrorKind::Auth,
                match reason.as_deref() {
                    // Another reason than the login itself, such as `guest` from another machine.
                    Some(why) if !matches!(why, "Not_Authorized" | "Login failed") => {
                        format!("{} refused the sign-in: {why}", self.address)
                    }
                    _ => format!("{} refused the user or the password", self.address),
                },
            ),
            403 => error(ToolErrorKind::Forbidden, said),
            404 => ToolError::not_found(TOOL, resource, said),
            409 => error(ToolErrorKind::Conflict, said),
            // It is there already, with other settings.
            400 if reason
                .as_deref()
                .is_some_and(|r| r.starts_with("inequivalent arg")) =>
            {
                error(ToolErrorKind::Conflict, said)
            }
            400 | 422 => error(ToolErrorKind::Invalid, said),
            300..=399 => error(
                ToolErrorKind::Remote,
                format!("{answered}; redirects are not followed, enter the final address"),
            ),
            _ => error(ToolErrorKind::Remote, said).retryable(status.is_server_error()),
        };
        error.with_remote(RemoteError {
            code: status.as_u16().to_string(),
            name: text("error"),
            detail: reason,
        })
    }

    /// Whether `text` repeats the password, as it is or as the header carries it.
    fn holds_secret(&self, text: &str) -> bool {
        let login = self.authorization.to_str().unwrap_or_default();
        text.contains(&self.password) || text.contains(login.trim_start_matches("Basic "))
    }
}

/// `e` and what caused it, the innermost last. `io::Error::source` skips the error it wraps, so
/// this steps into it.
fn causes<'a>(
    e: &'a (dyn std::error::Error + 'static),
) -> Vec<&'a (dyn std::error::Error + 'static)> {
    let mut out = vec![e];
    let mut at = e;
    loop {
        let wrapped = at
            .downcast_ref::<std::io::Error>()
            .and_then(std::io::Error::get_ref)
            .map(|inner| inner as &(dyn std::error::Error + 'static));
        match wrapped.or_else(|| at.source()) {
            Some(next) => {
                out.push(next);
                at = next;
            }
            None => return out,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn profile(url: &str) -> ConnectRabbitmqProfile {
        ConnectRabbitmqProfile {
            name: "lab".into(),
            management_url: url.into(),
            amqp: None,
            username: "app".into(),
            password: Some("hunter2".into()),
            vhost: "/".into(),
            tls: None,
            schemas: None,
            mappings: None,
        }
    }

    fn api(url: &str) -> HttpApi {
        HttpApi::new(&profile(url), Via::Direct).unwrap()
    }

    #[test]
    fn names_are_one_segment_each() {
        assert_eq!(encode_segment("/"), "%2F");
        assert_eq!(encode_segment("orders.new"), "orders.new");
        assert_eq!(
            api_path(&["queues", "/", "..."]).unwrap(),
            "/api/queues/%2F/..."
        );
        // RabbitMQ resolves them after it decoded the path.
        for path in [["queues", "..", "vhosts"], ["queues", "/", "."]] {
            assert_eq!(api_path(&path).unwrap_err().kind, ToolErrorKind::Invalid);
        }
        assert_eq!(encode_segment("a b?c#d%é"), "a%20b%3Fc%23d%25%C3%A9");
    }

    #[test]
    fn a_path_prefix_is_kept() {
        let api = api("https://mq.example/rabbit/");
        assert_eq!(api.base, "https://mq.example/rabbit");
        assert_eq!(api.address, "mq.example:443");
    }

    #[test]
    fn what_the_profile_lacks_is_named() {
        let field = |change: fn(&mut ConnectRabbitmqProfile)| {
            let mut p = profile("https://mq");
            change(&mut p);
            HttpApi::new(&p, Via::Direct).unwrap_err().field.unwrap()
        };
        assert_eq!(field(|p| p.management_url = "mq".into()), "managementUrl");
        assert_eq!(field(|p| p.username = String::new()), "username");
        assert_eq!(field(|p| p.password = None), "password");
        assert_eq!(
            field(|p| p.tls = serde_json::from_str(r#"{"caPem":"x"}"#).unwrap()),
            "tls.caPem"
        );
    }

    #[test]
    fn statuses_map_to_kinds() {
        let api = api("http://mq");
        let refused = |status: u16, body: &str| {
            api.refused(
                StatusCode::from_u16(status).unwrap(),
                body.as_bytes(),
                "queue",
            )
        };
        let bad = r#"{"error":"bad_request","reason":"no"}"#;
        for (status, kind) in [
            (400, ToolErrorKind::Invalid),
            (401, ToolErrorKind::Auth),
            (403, ToolErrorKind::Forbidden),
            (404, ToolErrorKind::NotFound),
            (409, ToolErrorKind::Conflict),
            (302, ToolErrorKind::Remote),
            (500, ToolErrorKind::Remote),
        ] {
            assert_eq!(refused(status, bad).kind, kind, "{status}");
        }
        let e = refused(400, bad);
        assert_eq!(e.message, "mq:80 answered 400 Bad Request: no");
        let remote = e.remote.unwrap();
        assert_eq!(remote.name.as_deref(), Some("bad_request"));
        let e = refused(
            401,
            r#"{"error":"not_authorised","reason":"Not management user"}"#,
        );
        assert_eq!(e.kind, ToolErrorKind::Forbidden);
        assert!(e.message.contains("tag"), "{}", e.message);
        // Another reason than a wrong login is said.
        let e = refused(
            401,
            r#"{"error":"not_authorized","reason":"User can only log in via localhost"}"#,
        );
        assert_eq!(e.kind, ToolErrorKind::Auth);
        assert!(e.message.contains("via localhost"), "{}", e.message);
        let e = refused(
            401,
            r#"{"error":"not_authorized","reason":"Not_Authorized"}"#,
        );
        assert_eq!(e.message, "mq:80 refused the user or the password");
        // A proxy's page is not repeated.
        let e = refused(502, "<html>secret page</html>");
        assert_eq!(e.message, "mq:80 answered 502 Bad Gateway");
        assert!(e.retryable);
    }

    #[test]
    fn a_missing_tag_is_told_whatever_the_password_is() {
        let mut p = profile("http://mq");
        p.password = Some("user".into());
        let api = HttpApi::new(&p, Via::Direct).unwrap();
        let body = br#"{"error":"not_authorised","reason":"Not management user"}"#;
        let e = api.refused(StatusCode::UNAUTHORIZED, body, "user");
        assert_eq!(e.kind, ToolErrorKind::Forbidden);
        assert_eq!(e.remote.unwrap().detail, None);
    }

    #[test]
    fn a_reply_that_repeats_the_password_is_not_shown() {
        let api = api("http://mq");
        let login = STANDARD.encode("app:hunter2");
        for echoed in ["hunter2", login.as_str()] {
            let body = format!(r#"{{"error":"bad {echoed}","reason":"got {echoed}"}}"#);
            let e = api.refused(StatusCode::BAD_REQUEST, body.as_bytes(), "queue");
            assert!(!format!("{e:?}").contains(echoed), "{e:?}");
        }
        let shown = format!("{api:?}");
        assert!(shown.contains("app") && !shown.contains("hunter2") && !shown.contains(&login));
    }

    #[tokio::test]
    async fn a_silent_server_times_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut api = api(&format!("http://{}", listener.local_addr().unwrap()));
        api.timeout = Duration::from_millis(50);
        let e = api.get(&["whoami"], "user").await.unwrap_err();
        assert_eq!(e.kind, ToolErrorKind::Connect);
        assert!(e.message.contains("in time"), "{}", e.message);
    }
}
