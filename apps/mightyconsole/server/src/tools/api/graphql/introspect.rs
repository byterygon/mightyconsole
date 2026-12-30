//! What a GraphQL API says about itself (DOC-41 §5.1): its schema by introspection, asked for with
//! the API's own schema credential only (§1, question 4), at the address its editors set. No
//! redirect is followed: the credential goes nowhere else.

use std::sync::Arc;
use std::time::{Duration, Instant};

use hyper::Request;
use hyper::header::{ACCEPT, CONTENT_TYPE, HOST, HeaderValue, USER_AGENT};
use serde_json::json;
use url::Url;

use super::schema::{self, Schema};
use super::{ACCEPT as ANSWERS, JSON};
use crate::core::route::Via;
use crate::core::{ToolError, ToolErrorKind, mask};
use crate::tools::api::build::Piece;
use crate::tools::api::client::{connector, tls_config};
use crate::tools::api::grpc::reflect;
use crate::tools::api::http::{self, Wire, where_};
use crate::tools::api::schema::{in_turn, proto::shown};
use crate::tools::api::send::{host_header, with_encoded};
use crate::tools::api::{ConnectApiProfile, TOOL};

/// All of it: every question, connecting included.
const DEADLINE: Duration = Duration::from_secs(60);

/// Asks the API at `url` for its schema.
pub async fn fetch(profile: &ConnectApiProfile, via: Via, url: &Url) -> Result<Schema, ToolError> {
    let started = Instant::now();
    let credential = reflect::credential(profile.schema.as_ref())?;
    let texts = credential.values().filter_map(|v| v.to_str().ok());
    let texts = texts.flat_map(|v| [v, v.strip_prefix("Basic ").unwrap_or(v)]);
    let secret = profile.schema.iter().filter_map(|s| s.secret.as_deref());
    let hide = with_encoded(texts.chain(secret).map(str::to_owned).collect());
    let failed = |kind: ToolErrorKind, what: &str| {
        let text = format!("{} {what}", where_(url));
        ToolError::new(kind, TOOL, mask(&text, &hide))
    };
    let tls = match url.scheme() {
        "https" => Some(Arc::new(tls_config(profile, url, None)?)),
        _ => None,
    };
    let mut said = String::new();
    for question in schema::questions() {
        let body = json!({ "query": question, "operationName": "IntrospectionQuery" });
        let mut request = Request::post(match url.query() {
            Some(query) => format!("{}?{query}", url.path()),
            None => url.path().to_owned(),
        })
        .header(HOST, host_header(url))
        .header(ACCEPT, ANSWERS)
        .header(CONTENT_TYPE, JSON)
        .header(
            USER_AGENT,
            HeaderValue::from_static(concat!("Mightyconsole/", env!("CARGO_PKG_VERSION"))),
        )
        .body(http::body(vec![Piece::Bytes(
            body.to_string().into_bytes(),
        )]))
        .map_err(|e| failed(ToolErrorKind::Invalid, &e.to_string()))?;
        // One of these names is a header the API's editors chose themselves.
        request.headers_mut().extend(credential.clone());
        let left = DEADLINE.saturating_sub(started.elapsed());
        let got = http::exchange(
            connector(profile, via.clone()),
            tls.clone(),
            url,
            request,
            left,
            Wire::HTTP1,
        )
        .await
        .map_err(|mut e| {
            e.message = mask(&e.message, &hide);
            e
        })?;
        let status = got.status;
        match status {
            401 | 403 => {
                let what = format!("answered {status}: it needs another schema credential");
                return Err(failed(ToolErrorKind::Remote, &what));
            }
            300..=399 => {
                let what = format!("answered {status}: a redirect is not followed");
                return Err(failed(ToolErrorKind::Remote, &what));
            }
            _ if got.cut => {
                let what = format!("describes more than {} MiB", schema::MAX_BYTES >> 20);
                return Err(failed(ToolErrorKind::Remote, &what));
            }
            _ => {}
        }
        // Masked before it is cut, here too: what an API says may be megabytes.
        let hide_in = hide.clone();
        let read = in_turn(move || {
            let read = schema::from_introspection(&got.body);
            Ok(read.map_err(|e| shown(&mask(&e.message, &hide_in))))
        });
        match read.await? {
            Ok(schema) => return Ok(schema),
            Err(why) => said = why,
        }
        // The next question is for an API that does not know all of this one.
        if !matches!(status, 200..=299 | 400 | 422) {
            said = format!("status {status}, {said}");
            break;
        }
    }
    let what = format!(
        "does not describe its schema ({said}). When introspection is off there, upload the \
         schema instead"
    );
    Err(failed(ToolErrorKind::NotFound, &what))
}
