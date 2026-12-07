//! The client of one connected Kubernetes context: kube's client on the server's own stack.
//!
//! The connection goes through [`crate::core::outbound::Connector`] (the profile's Reached from
//! and the operator's outbound allowlist) and TLS through [`crate::core::tls`] (the context's CA
//! or the system's trust store, always verified). kube adds only the base URI, the user's
//! credentials (token, basic, or an exec plugin the profile allows) and impersonation headers:
//! none of kube's own connectors, proxies or tracing is used, so no request or credential is
//! logged and nothing leaves another way.

use std::time::Duration;

use hyper::{Method, Request, StatusCode};
use hyper_util::client::legacy::Client as HttpClient;
use hyper_util::rt::TokioExecutor;
use kube::client::ConfigExt as _;
use serde_json::Value;
use tokio::sync::Mutex;

use super::TOOL;
use super::kubeconfig::ContextConfig;
use super::resources::ApiResource;
use crate::core::route::Via;
use crate::core::tls::client_config;
use crate::core::{RemoteError, ToolError, ToolErrorKind};

/// How long reaching the API server may take.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// `Accept` of the Table API (DOC-21 §8.5 `k8s.resources.list`): the server's printer columns.
pub const ACCEPT_TABLE: &str = "application/json;as=Table;v=v1;g=meta.k8s.io,application/json";

/// What discovery found: the resource types, and the groups whose discovery failed.
pub type Discovered = (std::sync::Arc<Vec<ApiResource>>, Vec<String>);

/// One connected context.
pub struct K8sClient {
    pub client: kube::Client,
    pub context: String,
    /// The API server URL.
    pub server: String,
    /// The context's namespace.
    pub namespace: String,
    /// Discovery (the resources and the groups that failed), run once per handle; Refresh
    /// runs it again.
    pub discovery: Mutex<Option<Discovered>>,
}

/// The client of `context`, through `via`.
pub fn build(context: ContextConfig, via: Via) -> Result<K8sClient, ToolError> {
    let tls = client_config(&context.tls).map_err(|e| {
        ToolError::invalid(
            TOOL,
            "kubeconfig",
            format!("context {}: {}", context.name, e.message),
        )
    })?;
    let uri: hyper::Uri = context.server.parse().map_err(|_| {
        ToolError::invalid(
            TOOL,
            "kubeconfig",
            format!("context {}: its server is not a URL", context.name),
        )
    })?;
    let tcp = crate::core::outbound::Connector::new(TOOL, Some(CONNECT_TIMEOUT)).via(via);
    let https = hyper_rustls::HttpsConnectorBuilder::new()
        .with_tls_config(tls)
        .https_only()
        .enable_http1()
        .wrap_connector(tcp);
    let http: HttpClient<_, kube::client::Body> =
        HttpClient::builder(TokioExecutor::new()).build(https);
    let mut config = kube::Config::new(uri);
    config.default_namespace = context.namespace.clone();
    config.auth_info = context.auth;
    let auth = config.auth_layer().map_err(|e| {
        ToolError::new(
            ToolErrorKind::Auth,
            TOOL,
            format!("context {}: its user cannot sign in: {e}", context.name),
        )
    })?;
    let headers = config.extra_headers_layer().map_err(|e| {
        ToolError::invalid(
            TOOL,
            "kubeconfig",
            format!("context {}: impersonation: {e}", context.name),
        )
    })?;
    let service = tower::ServiceBuilder::new()
        .layer(config.base_uri_layer())
        .option_layer(auth)
        .layer(headers)
        .map_err(tower::BoxError::from)
        .service(http);
    Ok(K8sClient {
        client: kube::Client::new(service, context.namespace.clone()),
        context: context.name,
        server: context.server,
        namespace: context.namespace,
        discovery: Mutex::new(None),
    })
}

impl K8sClient {
    /// `GET path` as JSON, `accept` its `Accept` header.
    pub async fn get_json(&self, path: &str, accept: &str) -> Result<Value, ToolError> {
        let request = Request::builder()
            .method(Method::GET)
            .uri(path)
            .header("accept", accept)
            .body(Vec::new())
            .map_err(|e| ToolError::invalid(TOOL, "path", e.to_string()))?;
        self.client
            .request::<Value>(request)
            .await
            .map_err(|e| self.error(e))
    }

    /// `method path` with `body` of `content_type` (empty for none), the answer as JSON. kube's
    /// error stays as it is: an apply reads a conflict's causes ([`K8sClient::error`] for the rest).
    pub async fn send(
        &self,
        method: Method,
        path: &str,
        content_type: &str,
        body: Vec<u8>,
    ) -> Result<Value, kube::Error> {
        let mut request = Request::builder()
            .method(method)
            .uri(path)
            .header("accept", "application/json");
        if !body.is_empty() {
            request = request.header("content-type", content_type);
        }
        let request = request.body(body).map_err(kube::Error::HttpError)?;
        self.client.request::<Value>(request).await
    }

    /// A streaming `GET path` (a watch): its body, line by line.
    pub async fn stream(
        &self,
        path: &str,
        accept: &str,
    ) -> Result<impl futures_util::io::AsyncBufRead + use<>, ToolError> {
        let request = Request::builder()
            .method(Method::GET)
            .uri(path)
            .header("accept", accept)
            .body(Vec::new())
            .map_err(|e| ToolError::invalid(TOOL, "path", e.to_string()))?;
        self.client
            .request_stream(request)
            .await
            .map_err(|e| self.error(e))
    }

    /// kube's error as the tool's (spec §2.6), naming the API server rather than kube.
    pub fn error(&self, e: kube::Error) -> ToolError {
        error(&self.server, e)
    }
}

/// `e` as a [`ToolError`]: the API's `Status` by its code, a transport failure as `Connect` or
/// `Tls`, a route's failure with its hop.
pub fn error(server: &str, e: kube::Error) -> ToolError {
    match e {
        kube::Error::Api(status) => status_error(status.code, &status.reason, &status.message),
        kube::Error::Auth(e) => ToolError::new(
            ToolErrorKind::Auth,
            TOOL,
            format!("signing in to {server} failed: {e}"),
        ),
        kube::Error::SerdeError(e) => ToolError::new(
            ToolErrorKind::Remote,
            TOOL,
            format!("{server} answered with something that is not Kubernetes JSON: {e}"),
        ),
        kube::Error::HyperError(e) => transport(server, &e),
        kube::Error::Service(e) => transport(server, e.as_ref()),
        other => ToolError::new(ToolErrorKind::Remote, TOOL, other.to_string()),
    }
}

/// An API `Status` (or a status line) as a [`ToolError`].
pub fn status_error(code: u16, reason: &str, message: &str) -> ToolError {
    let kind = match code {
        401 => ToolErrorKind::Auth,
        403 => ToolErrorKind::Forbidden,
        404 => ToolErrorKind::NotFound,
        409 | 410 => ToolErrorKind::Conflict,
        400 | 422 => ToolErrorKind::Invalid,
        _ => ToolErrorKind::Remote,
    };
    let message = if message.is_empty() {
        StatusCode::from_u16(code)
            .ok()
            .and_then(|s| s.canonical_reason())
            .unwrap_or("the API server refused")
            .to_owned()
    } else {
        message.to_owned()
    };
    let mut error = ToolError::new(kind, TOOL, message).with_remote(RemoteError {
        code: if reason.is_empty() {
            code.to_string()
        } else {
            reason.to_owned()
        },
        name: Some(code.to_string()),
        detail: None,
    });
    if kind == ToolErrorKind::NotFound {
        error.resource = Some("object".into());
    }
    error.retryable = code == 429 || code >= 500;
    error
}

/// A failure before any HTTP status.
fn transport(server: &str, e: &(dyn std::error::Error + 'static)) -> ToolError {
    if let Some(route) = crate::core::outbound::route_failure(e) {
        return route;
    }
    let mut at: Option<&(dyn std::error::Error + 'static)> = Some(e);
    while let Some(err) = at {
        if let Some(tls) = err.downcast_ref::<rustls::Error>() {
            return ToolError::new(
                ToolErrorKind::Tls,
                TOOL,
                format!("TLS with {server} failed: {tls}"),
            );
        }
        at = err.source();
    }
    let mut root = e;
    while let Some(next) = root.source() {
        root = next;
    }
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        format!("cannot reach {server}: {root}"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn statuses_map_to_kinds() {
        let e = status_error(
            403,
            "Forbidden",
            "pods is forbidden: User \"ci\" cannot list",
        );
        assert_eq!(e.kind, ToolErrorKind::Forbidden);
        assert_eq!(
            e.remote.as_ref().map(|r| r.code.as_str()),
            Some("Forbidden")
        );
        assert_eq!(
            status_error(404, "NotFound", "").kind,
            ToolErrorKind::NotFound
        );
        assert_eq!(
            status_error(410, "Expired", "too old").kind,
            ToolErrorKind::Conflict
        );
        let busy = status_error(503, "", "");
        assert!(
            busy.retryable && busy.message == "Service Unavailable",
            "{busy:?}"
        );
    }
}
