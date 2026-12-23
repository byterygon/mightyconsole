//! A map source (DOC-33 §8, DOC-19 §5.4): a Databases profile of the `map` kind that names an
//! internal tile server. `db.map.openSource` reads its style, TileJSON or XYZ template,
//! `db.map.sourceFile` one tile, range of glyphs or sprite; the browser asks the tile server
//! nothing and never names an address, only numbers of what the opening found.
//!
//! - **What is asked.** GET only, along the profile's line and the outbound policy, of the
//!   origins the profile approves: its address' own and `origins`. Every address passes
//!   `Rules::admit` each time it is asked, redirects too, and a redirect stays on its origin.
//!   The headers and the client certificate go to the address' own origin alone.
//! - **What is read.** At most `MAX_BYTES` as sent and again unpacked, gzip only, in
//!   `FETCH_TIMEOUT`. JSON is read a few documents at a time (`PARSING`).
//! - **What leaves.** The style is made again from what is known (`rewrite`): its sources and
//!   layers get names of ours, so none can draw from (or name in a request) the map's own
//!   sources, which hold the person's rows; whatever else it had is left out, and so is a layer
//!   that costs the browser too much (`cost`). A tile, glyphs and
//!   a sprite must start like one; the browser checks the rest, as it does a basemap file's.
//! - **What is kept.** A cache in the handle, so in one session and for one profile; the handle
//!   ends when the profile changes. No error has a header's value, a query or an answer's text.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::io::Read as _;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::time::Duration;

use bytes::Bytes;
use futures_util::StreamExt as _;
use http_body_util::{BodyExt as _, Empty, Limited};
use hyper::header::{
    ACCEPT_ENCODING, CONTENT_ENCODING, HeaderMap, HeaderName, HeaderValue, LOCATION, USER_AGENT,
};
use hyper::{Request, StatusCode};
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use tokio::sync::{Semaphore, SemaphorePermit};
use ts_rs::TS;
use url::{Origin, Url};

use super::TOOL;
use super::basemaps::{DbBasemapKind, is_tile};
use super::profile::{FieldError, bad};
use crate::core::outbound::Connector;
use crate::core::route::Via;
use crate::core::tls::{TlsOptions, client_config, plain_config};
use crate::core::{RemoteError, ToolError, ToolErrorKind};

/// The value of `fields.kind` that makes a Databases profile a map source.
pub const KIND: &str = "map";

/// One answer, as sent and again unpacked.
const MAX_BYTES: usize = 4 * 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
const OPEN_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_REDIRECTS: usize = 3;
const MAX_FETCHES: usize = 8;
const MAX_ORIGINS: usize = 20;
const MAX_URL: usize = 4096;
const MAX_ZOOM: u8 = 24;
const MAX_SOURCES: usize = 32;
const MAX_LAYERS: usize = 1000;
const MAX_SPRITES: usize = 8;
const MAX_ICONS: usize = 5000;
const MAX_ICON: u64 = 1024;
const MAX_NAME: usize = 200;
const MAX_PROBLEMS: usize = 20;
/// What one open source keeps, and all of them together, in KiB: a file takes one more than it
/// fills, so that empty ones count.
const CACHE_KIB: usize = 8 * 1024;
const MAX_KEPT_KIB: usize = 64 * 1024;
/// Styles a person has opened and not read yet.
const MAX_UNREAD: usize = 4;
/// What a layer and a whole style may cost ([`cost`]). MapLibre 6.22's own check of a style that
/// costs 100,000 took at most 0.4 s, measured with the worst shapes known.
const MAX_LAYER_COST: u32 = 50_000;
const MAX_STYLE_COST: u32 = 200_000;
const MAX_DEPTH: usize = 24;
/// A heatmap has a picture of its own on the graphics card.
const HEATMAP_COST: u32 = 5_000;

/// Documents read at a time: a small one can take thirty times its size in memory.
static PARSING: Semaphore = Semaphore::const_new(4);
static KEPT: Semaphore = Semaphore::const_new(MAX_KEPT_KIB);

// ---- The profile ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Address {
    Style,
    Tilejson,
    Xyz,
}

/// A map source as `profiles::connect` builds it, with its secrets (the headers' values, the
/// client key).
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectMapProfile {
    pub address: Address,
    pub url: String,
    pub origins: Vec<String>,
    pub raster: bool,
    pub tile_size: u16,
    pub min_zoom: u8,
    pub max_zoom: u8,
    pub attribution: String,
    #[serde(default)]
    pub view: Option<DbMapHome>,
    pub headers: Vec<Header>,
    pub tls: TlsOptions,
}

/// Where the map opens while nothing on it says where to look.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapHome {
    /// Degrees east.
    pub lng: f64,
    /// Degrees north.
    pub lat: f64,
    pub zoom: f64,
}

#[derive(Clone, Deserialize)]
pub struct Header {
    pub name: String,
    pub value: String,
}

/// Whether a record is a map source.
pub fn is_map(fields: &Value) -> bool {
    fields.get("kind").and_then(Value::as_str) == Some(KIND)
}

/// Checks a map source's fields before it is saved or tested.
pub fn check_fields(fields: &Value) -> Result<(), FieldError> {
    let address = match fields.get("address").and_then(Value::as_str) {
        Some("style") => Address::Style,
        Some("tilejson") => Address::Tilejson,
        Some("xyz") => Address::Xyz,
        _ => return Err(bad("address", "style, tilejson or xyz")),
    };
    let url = fields
        .get("url")
        .and_then(Value::as_str)
        .unwrap_or_default();
    home(url, address).map_err(|m| bad("url", m))?;
    match fields.get("origins") {
        None | Some(Value::Null) => {}
        Some(Value::Array(all)) if all.len() <= MAX_ORIGINS => {
            for one in all {
                // A form's empty line.
                let text = one.as_str().unwrap_or("?");
                if !text.trim().is_empty() && origin(text).is_none() {
                    return Err(bad(
                        "origins",
                        "each is an address such as https://fonts.example.lan, without a path or a login",
                    ));
                }
            }
        }
        Some(_) => return Err(bad("origins", "at most 20 addresses")),
    }
    match fields.get("attribution") {
        None | Some(Value::Null) => {}
        Some(Value::String(s)) if s.len() <= 1000 => {}
        Some(_) => return Err(bad("attribution", "at most 1000 bytes of text")),
    }
    match fields.get("view") {
        None | Some(Value::Null) => {}
        Some(view) => {
            serde_json::from_value::<DbMapHome>(view.clone())
                .ok()
                .filter(|v| {
                    v.lng.abs() <= 180.0
                        && v.lat.abs() <= 85.0
                        && (0.0..=f64::from(MAX_ZOOM)).contains(&v.zoom)
                })
                .ok_or_else(|| bad("view", "a longitude, a latitude up to 85 and a zoom to 24"))?;
        }
    }
    if address == Address::Xyz {
        if !matches!(
            fields.get("tiles").and_then(Value::as_str),
            Some("vector" | "raster")
        ) {
            return Err(bad("tiles", "vector or raster"));
        }
        if !matches!(
            fields.get("tileSize").and_then(Value::as_u64),
            Some(256 | 512 | 1024)
        ) {
            return Err(bad("tileSize", "256, 512 or 1024"));
        }
        let zoom = |key: &str| {
            fields
                .get(key)
                .and_then(Value::as_u64)
                .filter(|z| *z <= u64::from(MAX_ZOOM))
                .ok_or_else(|| bad(key, "a zoom from 0 to 24"))
        };
        if zoom("minZoom")? > zoom("maxZoom")? {
            return Err(bad("maxZoom", "at least the smallest zoom"));
        }
    }
    Ok(())
}

/// Checks the header lines before they are stored; the reason never has a value.
pub fn check_headers(lines: &str) -> Result<(), String> {
    let all: Vec<Header> = crate::profiles::connect::header_lines(lines)
        .into_iter()
        .filter_map(|h| serde_json::from_value(h).ok())
        .collect();
    if all.len() < lines.lines().filter(|l| !l.trim().is_empty()).count() {
        return Err(format!("line {} is not `Name: value`", all.len() + 1));
    }
    header_map(&all).map(|_| ())
}

fn header_map(all: &[Header]) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    for (n, header) in all.iter().enumerate() {
        let wrong = |why: &str| format!("header {} {why}", n + 1);
        let name = HeaderName::from_bytes(header.name.as_bytes())
            .map_err(|_| wrong("has no usable name"))?;
        if OWN_HEADERS.contains(&name.as_str()) {
            return Err(wrong("is one the server sets itself"));
        }
        let mut value = HeaderValue::from_str(&header.value)
            .map_err(|_| wrong("has characters a header cannot carry"))?;
        value.set_sensitive(true);
        headers.insert(name, value);
    }
    Ok(headers)
}

/// The profile's own address, or why it cannot be one.
fn home(url: &str, address: Address) -> Result<Url, &'static str> {
    let url = url.trim();
    let scheme = url.split_once(':').map_or("", |(s, _)| s);
    if scheme.eq_ignore_ascii_case("mapbox") {
        return Err(
            "mapbox:// addresses are not supported: use the tile server's http or https address",
        );
    }
    if !(scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https")) {
        return Err("the address must start with http:// or https://");
    }
    if url.len() > MAX_URL {
        return Err("the address is too long");
    }
    // The server is the profile's word, never a tile's number.
    if url
        .split(['/', '\\'])
        .nth(2)
        .is_none_or(|host| host.contains('{'))
    {
        return Err("a host name, without a placeholder");
    }
    if address == Address::Xyz && !["{z}", "{x}", "{y}"].iter().all(|p| url.contains(p)) {
        return Err("the template needs {z}, {x} and {y}");
    }
    let filled = if address == Address::Xyz {
        tile_address(url, 0, 0, 0)
    } else {
        url.to_owned()
    };
    if filled.contains(['{', '}']) {
        return Err("{z}, {x} and {y} are the only placeholders, in an XYZ template");
    }
    let url = Url::parse(&filled).map_err(|_| "not an address")?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err("put credentials in a request header, not in the address");
    }
    Ok(url)
}

/// An additional origin: scheme, host and port, nothing else.
fn origin(text: &str) -> Option<Origin> {
    let url = Url::parse(text.trim()).ok()?;
    let bare = matches!(url.scheme(), "http" | "https")
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none()
        && url.username().is_empty()
        && url.password().is_none();
    bare.then(|| url.origin())
}

fn tile_address(template: &str, z: u8, x: u32, y: u32) -> String {
    template
        .replace("{z}", &z.to_string())
        .replace("{x}", &x.to_string())
        .replace("{y}", &y.to_string())
        .replace("{ratio}", "")
}

// ---- What may be asked ----

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbMapPart {
    Tiles,
    Fonts,
    Icons,
    Layers,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbMapReason {
    /// Its host is neither the address' own nor an additional origin.
    Origin,
    /// A `mapbox://` address.
    Mapbox,
    /// A kind of source, layer or address the map does not take.
    Unsupported,
    /// It did not answer, or not with what it should.
    Failed,
}

/// A part of the source that is left out, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapProblem {
    pub part: DbMapPart,
    pub reason: DbMapReason,
    /// The origin that is not allowed or did not answer.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub origin: Option<String>,
}

type Refused = (DbMapReason, Option<String>);

/// The origins a source may be asked at.
#[derive(Clone)]
struct Rules {
    home: Origin,
    origins: HashSet<Origin>,
}

impl Rules {
    /// The address `raw` says, seen from `base`: http or https, no login, an approved origin.
    fn admit(&self, base: &Url, raw: &str) -> Result<Url, Refused> {
        let unsupported = || (DbMapReason::Unsupported, None);
        if raw.len() > MAX_URL || raw.contains(['{', '}']) {
            return Err(unsupported());
        }
        let mut url = base.join(raw).map_err(|_| unsupported())?;
        if url.scheme() == "mapbox" {
            return Err((DbMapReason::Mapbox, None));
        }
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(unsupported());
        }
        if !self.origins.contains(&url.origin()) {
            let name = url.origin().ascii_serialization();
            return Err((DbMapReason::Origin, Some(name)));
        }
        url.set_fragment(None);
        Ok(url)
    }
}

/// `scheme://host:port/path`, for messages: a query may carry a token.
fn where_(url: &Url) -> String {
    format!("{}{}", url.origin().ascii_serialization(), url.path())
}

fn remote(message: String) -> ToolError {
    ToolError::new(ToolErrorKind::Remote, TOOL, message)
}

fn refused(url: &Url, (reason, origin): Refused) -> ToolError {
    match (reason, origin) {
        (DbMapReason::Origin, Some(o)) => ToolError::invalid(
            TOOL,
            "origins",
            format!("{o} is not an allowed origin of this map source"),
        ),
        _ => remote(format!(
            "{} names an address the map cannot use",
            where_(url)
        )),
    }
}

/// A failure before any HTTP status: refused by the policy or a hop, TLS, unreachable.
fn transport_error(url: &Url, e: &(dyn std::error::Error + 'static)) -> ToolError {
    if let Some(route) = crate::core::outbound::route_failure(e) {
        return route;
    }
    let mut cause = e.to_string();
    let mut at = Some(e);
    while let Some(err) = at {
        if let Some(tls) = err.downcast_ref::<rustls::Error>() {
            return ToolError::new(
                ToolErrorKind::Tls,
                TOOL,
                format!("TLS with {} failed: {tls}", where_(url)),
            );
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
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        format!("cannot reach {}: {cause}", where_(url)),
    )
    .retryable(true)
}

type Http = Client<HttpsConnector<Connector>, Empty<Bytes>>;

struct Fetcher {
    rules: Rules,
    /// With the client certificate and the certificate's expected name: the address' own origin.
    home: Http,
    /// With the pinned CA alone.
    others: Http,
    headers: HeaderMap,
    slots: Semaphore,
}

fn http(https: bool, options: &TlsOptions, via: Via) -> Result<Http, ToolError> {
    let tls = if https {
        client_config(options).map_err(|e| ToolError::invalid(TOOL, e.field, e.message))?
    } else {
        plain_config()
    };
    let connector = hyper_rustls::HttpsConnectorBuilder::new()
        .with_tls_config(tls)
        .https_or_http()
        .enable_http1()
        .wrap_connector(Connector::new(TOOL, Some(CONNECT_TIMEOUT)).via(via));
    Ok(Client::builder(TokioExecutor::new()).build(connector))
}

/// Headers that would say something else about the request than what it is.
const OWN_HEADERS: [&str; 9] = [
    "host",
    "connection",
    "content-length",
    "transfer-encoding",
    "te",
    "trailer",
    "upgrade",
    "expect",
    "accept-encoding",
];

impl Fetcher {
    fn new(profile: &ConnectMapProfile, via: Via) -> Result<(Fetcher, Url), ToolError> {
        let base =
            home(&profile.url, profile.address).map_err(|m| ToolError::invalid(TOOL, "url", m))?;
        let mut origins = HashSet::from([base.origin()]);
        for text in profile.origins.iter().filter(|o| !o.trim().is_empty()) {
            origins.insert(
                origin(text).ok_or_else(|| ToolError::invalid(TOOL, "origins", "not an origin"))?,
            );
        }
        let headers =
            header_map(&profile.headers).map_err(|m| ToolError::invalid(TOOL, "headers", m))?;
        let others_https = origins
            .iter()
            .any(|o| o.ascii_serialization().starts_with("https:"));
        let others = TlsOptions {
            ca_pem: profile.tls.ca_pem.clone(),
            ..TlsOptions::default()
        };
        let fetcher = Fetcher {
            rules: Rules {
                home: base.origin(),
                origins,
            },
            home: http(base.scheme() == "https", &profile.tls, via.clone())?,
            others: http(others_https, &others, via)?,
            headers,
            slots: Semaphore::new(MAX_FETCHES),
        };
        Ok((fetcher, base))
    }

    /// GETs `url`, which [`Rules::admit`] gave; `None` when there is nothing there.
    async fn get(&self, url: Url) -> Result<Option<Vec<u8>>, ToolError> {
        let name = where_(&url);
        tokio::time::timeout(FETCH_TIMEOUT, async {
            let _slot = self.slots.acquire().await;
            let mut at = url;
            for _ in 0..=MAX_REDIRECTS {
                match self.once(&at).await? {
                    Answer::Body(body) => return Ok(body),
                    Answer::Redirect(to) => {
                        at = match self.rules.admit(&at, &to) {
                            Ok(next) if next.origin() == at.origin() => next,
                            _ => {
                                return Err(remote(format!(
                                    "{} redirects to another origin, which is not followed",
                                    where_(&at)
                                )));
                            }
                        };
                    }
                }
            }
            Err(remote(format!(
                "{name} redirects more than {MAX_REDIRECTS} times"
            )))
        })
        .await
        .map_err(|_| {
            ToolError::new(
                ToolErrorKind::Connect,
                TOOL,
                format!("{name} did not answer in time"),
            )
            .retryable(true)
        })?
    }

    async fn once(&self, url: &Url) -> Result<Answer, ToolError> {
        let own = url.origin() == self.rules.home;
        let mut request = Request::get(url.as_str())
            .header(
                USER_AGENT,
                concat!("Mightyconsole/", env!("CARGO_PKG_VERSION")),
            )
            .header(ACCEPT_ENCODING, "gzip")
            .body(Empty::new())
            .map_err(|_| remote(format!("{} is not an address to ask", where_(url))))?;
        if own {
            request.headers_mut().extend(self.headers.clone());
        }
        let http = if own { &self.home } else { &self.others };
        let response = http
            .request(request)
            .await
            .map_err(|e| transport_error(url, &e))?;
        let status = response.status();
        if status.is_redirection() {
            let to = response
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok());
            return Ok(Answer::Redirect(to.unwrap_or("{}").to_owned()));
        }
        match status {
            StatusCode::OK => {}
            StatusCode::NO_CONTENT | StatusCode::NOT_FOUND | StatusCode::GONE => {
                return Ok(Answer::Body(None));
            }
            _ => {
                let kind = match status {
                    StatusCode::UNAUTHORIZED => ToolErrorKind::Auth,
                    StatusCode::FORBIDDEN => ToolErrorKind::Forbidden,
                    _ => ToolErrorKind::Remote,
                };
                let message = format!("{} answered {}", where_(url), status.as_u16());
                return Err(
                    ToolError::new(kind, TOOL, message).with_remote(RemoteError {
                        code: status.as_u16().to_string(),
                        name: None,
                        detail: None,
                    }),
                );
            }
        }
        let mut encodings = response.headers().get_all(CONTENT_ENCODING).iter();
        let gzip = match (
            encodings.next().map(HeaderValue::as_bytes),
            encodings.next(),
        ) {
            (None | Some(b"" | b"identity"), None) => false,
            (Some(b"gzip" | b"x-gzip"), None) => true,
            _ => {
                return Err(remote(format!(
                    "{} answers in an encoding other than gzip",
                    where_(url)
                )));
            }
        };
        let body = Limited::new(response.into_body(), MAX_BYTES)
            .collect()
            .await
            .map_err(|e| {
                if e.is::<http_body_util::LengthLimitError>() {
                    too_large(url)
                } else {
                    remote(format!("reading {} failed", where_(url)))
                }
            })?
            .to_bytes();
        Ok(Answer::Body(Some(if gzip {
            gunzip(url, &body)?
        } else {
            body.into()
        })))
    }
}

enum Answer {
    Body(Option<Vec<u8>>),
    Redirect(String),
}

fn too_large(url: &Url) -> ToolError {
    remote(format!("{} answered more than 4 MiB", where_(url)))
}

fn gunzip(url: &Url, data: &[u8]) -> Result<Vec<u8>, ToolError> {
    let mut out = Vec::new();
    flate2::read::MultiGzDecoder::new(data)
        .take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|_| remote(format!("{} sent damaged gzip", where_(url))))?;
    if out.len() > MAX_BYTES {
        return Err(too_large(url));
    }
    Ok(out)
}

/// Reads a document off the async threads, a few at a time.
async fn parsing<T: Send + 'static>(
    read: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    let failed = || remote("the map source could not be read".into());
    let permit = PARSING.acquire().await.map_err(|_| failed())?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        read()
    })
    .await
    .map_err(|_| failed())?
}

// ---- TileJSON and styles ----

/// Where one source's tiles are.
#[derive(Clone)]
struct TileSet {
    template: String,
    base: Url,
    raster: bool,
    tile_size: u16,
    min_zoom: u8,
    max_zoom: u8,
    bounds: [f64; 4],
    /// Rows count from the south.
    tms: bool,
    layers: Vec<String>,
    attribution: String,
}

/// A source of a style, or a TileJSON.
#[derive(Default, Deserialize)]
#[serde(default)]
struct SourceJson {
    r#type: String,
    url: Option<String>,
    tiles: Option<Vec<String>>,
    minzoom: Value,
    maxzoom: Value,
    bounds: Value,
    scheme: Option<String>,
    #[serde(rename = "tileSize")]
    tile_size: Value,
    format: Option<String>,
    encoding: Option<String>,
    attribution: Option<String>,
    vector_layers: Option<Vec<LayerJson>>,
}

#[derive(Deserialize)]
struct LayerJson {
    #[serde(default)]
    id: String,
}

const WORLD: [f64; 4] = [-180.0, -85.0, 180.0, 85.0];

impl SourceJson {
    /// `None` for a kind of tile when only the TileJSON can say it.
    fn tile_set(self, rules: &Rules, base: &Url, raster: Option<bool>) -> Result<TileSet, Refused> {
        let unsupported = (DbMapReason::Unsupported, None);
        if self.encoding.as_deref().is_some_and(|e| e != "mvt") {
            return Err(unsupported);
        }
        let mut why = unsupported;
        let mut template = None;
        // A list is of servers with the same tiles.
        for one in self.tiles.into_iter().flatten().take(16) {
            match rules.admit(base, &tile_address(&one, 0, 0, 0)) {
                Ok(_) => {
                    template = Some(one);
                    break;
                }
                Err(e) => why = e,
            }
        }
        let template = template.ok_or(why)?;
        // Some servers keep the zooms as text.
        let zoom = |v: &Value, or: u8| {
            v.as_f64()
                .or_else(|| v.as_str()?.trim().parse().ok())
                .map_or(or, |z| z.clamp(0.0, f64::from(MAX_ZOOM)) as u8)
        };
        let min_zoom = zoom(&self.minzoom, 0);
        let bounds = serde_json::from_value::<[f64; 4]>(self.bounds)
            .ok()
            .filter(|[w, s, e, n]| {
                -180.0 <= *w && w < e && *e <= 180.0 && -90.0 <= *s && s < n && *n <= 90.0
            });
        let mut layers = Vec::new();
        let listed = self.vector_layers.is_some();
        for LayerJson { id } in self.vector_layers.into_iter().flatten().take(64) {
            if !id.is_empty() && id.len() <= MAX_NAME && !layers.contains(&id) {
                layers.push(id);
            }
        }
        let raster =
            raster.unwrap_or(!listed && !matches!(self.format.as_deref(), Some("pbf" | "mvt")));
        Ok(TileSet {
            template,
            base: base.clone(),
            raster,
            tile_size: match self.tile_size.as_u64() {
                Some(n @ (256 | 512 | 1024)) => n as u16,
                _ if raster => 256,
                _ => 512,
            },
            min_zoom,
            max_zoom: zoom(&self.maxzoom, 22).max(min_zoom),
            bounds: bounds.unwrap_or(WORLD),
            tms: self.scheme.as_deref() == Some("tms"),
            layers,
            attribution: self
                .attribution
                .unwrap_or_default()
                .chars()
                .take(1000)
                .collect(),
        })
    }
}

#[derive(Deserialize)]
struct StyleJson {
    version: Value,
    sources: BTreeMap<String, SourceJson>,
    layers: Vec<Map<String, Value>>,
    #[serde(default)]
    glyphs: Option<String>,
    #[serde(default)]
    sprite: Value,
}

/// A source of the style: its tiles, or the TileJSON that has them.
enum Wanted {
    Tiles(Box<TileSet>),
    TileJson { url: Url, raster: bool },
}

/// A style as it will leave, but for its tiles.
struct Rewritten {
    sources: Vec<Wanted>,
    /// Each with the number of its source.
    layers: Vec<(Option<usize>, String)>,
    glyphs: Option<String>,
    /// The id of each, and its address.
    sprites: Vec<(String, Url)>,
    problems: Problems,
}

#[derive(Default)]
struct Problems(Vec<DbMapProblem>);

impl Problems {
    fn add(&mut self, part: DbMapPart, (reason, origin): Refused) {
        let problem = DbMapProblem {
            part,
            reason,
            origin: origin.map(|o| o.chars().take(300).collect()),
        };
        if self.0.len() < MAX_PROBLEMS && !self.0.contains(&problem) {
            self.0.push(problem);
        }
    }
}

const GLYPHS_SAMPLE: (&str, u32) = ("a", 0);

fn glyphs_address(template: &str, fonts: &str, start: u32) -> String {
    template
        .replace("{range}", &format!("{start}-{}", start + 255))
        .replace("{fontstack}", fonts)
}

/// What a filter or a property costs the browser's page to read, about in values; `None` when it
/// may not go there at all. MapLibre reads and works these out where the page is drawn, so one
/// that multiplies would stop the page: a `var` is worked out again at each place that names it,
/// and an `all` or `any` of two is read three times when something in it is wrong.
fn cost(value: &Value, depth: usize) -> Option<u32> {
    if depth > MAX_DEPTH {
        return None;
    }
    fn all<'a>(mut parts: impl Iterator<Item = &'a Value>, depth: usize) -> Option<u32> {
        parts.try_fold(1u32, |sum, v| Some(sum.saturating_add(cost(v, depth + 1)?)))
    }
    match value {
        Value::String(s) => Some(1 + (s.len() / 64) as u32),
        Value::Array(items) => {
            let own = all(items.iter(), depth)?;
            match items.first().and_then(Value::as_str) {
                // The last two compare a feature with every point of a shape in the style.
                Some("let" | "var" | "within" | "distance") => None,
                Some("all" | "any") if items.len() == 3 => Some(own.saturating_mul(3)),
                Some("number-format" | "collator" | "resolved-locale") => {
                    Some(own.saturating_add(50))
                }
                _ => Some(own),
            }
        }
        Value::Object(map) => {
            let names = map.keys().map(|k| 1 + (k.len() / 64) as u32);
            Some(all(map.values(), depth)?.saturating_add(names.sum()))
        }
        _ => Some(1),
    }
}

/// What a layer costs, as it leaves; `None` when it may not.
fn layer_cost(layer: &Map<String, Value>) -> Option<u32> {
    let mut sum = if layer["type"] == "heatmap" {
        HEATMAP_COST
    } else {
        10
    };
    for (key, value) in layer {
        sum = match (key.as_str(), value) {
            ("paint", Value::Object(paint)) => paint.iter().try_fold(sum, |sum, (name, v)| {
                // Worked out for each colour of its picture. A line's is for a source this server
                // does not send, and would be made once for each line.
                let times = match name.as_str() {
                    "line-gradient" => return None,
                    "heatmap-color" => 256,
                    _ => 1,
                };
                Some(sum.saturating_add(cost(v, 0)?.saturating_mul(times)))
            })?,
            _ => sum.saturating_add(cost(value, 0)?),
        };
    }
    (sum <= MAX_LAYER_COST).then_some(sum)
}

/// The numbers and lists MapLibre walks, divides or makes room by, with the least and the most each
/// may be and, for a list, its length (0 for a number alone). The style's own rules hold for a
/// plain number and not for what an expression gives: a `symbol-spacing` of 0 walks a line without
/// end, circles are laid along a text by its padding and height (a tiny text
/// without padding never ends), and a dash below 0 runs out of the
/// dashes. The other numbers are compared, clamped or sent to the shaders.
const BOUNDED: [(&str, f64, f64, usize); 15] = [
    ("symbol-spacing", 1.0, 100_000.0, 0),
    ("icon-size", 0.0, 100.0, 0),
    ("icon-padding", -1000.0, 1000.0, 4),
    ("icon-text-fit-padding", -1000.0, 1000.0, 4),
    ("text-size", 0.0, 255.0, 0),
    ("text-max-width", 0.0, 100_000.0, 0),
    ("text-line-height", 0.1, 100.0, 0),
    ("text-letter-spacing", -10.0, 10.0, 0),
    ("text-padding", 1.0, 1000.0, 0),
    ("text-offset", -100.0, 100.0, 2),
    ("text-radial-offset", -100.0, 100.0, 0),
    ("text-variable-anchor", 0.0, 0.0, 9),
    ("text-variable-anchor-offset", -100.0, 100.0, 18),
    ("text-writing-mode", 0.0, 0.0, 2),
    ("line-dasharray", 0.0, 10_000.0, 32),
];

/// Whether a property stays inside its bounds at every zoom: it is plain, or steps or runs over the
/// zoom between plain values.
fn bounded(name: &str, value: &Value) -> bool {
    let Some((_, min, max, len)) = BOUNDED.iter().find(|(n, ..)| *n == name) else {
        return true;
    };
    let plain = |v: &Value| match v.as_array().map(Vec::as_slice) {
        Some([Value::String(op), v]) if op == "literal" => within(v, *min, *max, *len),
        _ => within(v, *min, *max, *len),
    };
    // Any other base can run past the values at both ends.
    let base = |v: &Value| v.as_f64().is_some_and(|b| (0.01..=100.0).contains(&b));
    let is_zoom = |v: &Value| *v == json!(["zoom"]);
    // Each a zoom and its value.
    let stops = |all: &[Value]| {
        all.len().is_multiple_of(2) && all.chunks(2).all(|s| s[0].is_number() && plain(&s[1]))
    };
    match value {
        Value::Object(old) => {
            old.iter().all(|(key, v)| match key.as_str() {
                "base" => base(v),
                "type" => v == "exponential" || v == "interval",
                "stops" => v.as_array().is_some_and(|all| {
                    let mut all = all.iter().map(Value::as_array);
                    all.all(|s| s.is_some_and(|s| s.len() == 2 && stops(s)))
                }),
                _ => false,
            }) && old.contains_key("stops")
        }
        Value::Array(all) => match all.as_slice() {
            [Value::String(op), by, first, rest @ ..] if op == "step" => {
                is_zoom(by) && plain(first) && stops(rest)
            }
            [Value::String(op), Value::Array(how), by, rest @ ..] if op == "interpolate" => {
                let how = match how.as_slice() {
                    [Value::String(k)] => k == "linear",
                    [Value::String(k), b] => k == "exponential" && base(b),
                    [Value::String(k), points @ ..] => {
                        k == "cubic-bezier" && points.iter().all(|p| within(p, 0.0, 1.0, 0))
                    }
                    _ => false,
                };
                how && is_zoom(by) && stops(rest)
            }
            _ => plain(value),
        },
        _ => plain(value),
    }
}

/// A number inside the bounds, the name of a side or a direction, or a list of them.
fn within(value: &Value, min: f64, max: f64, len: usize) -> bool {
    match value {
        Value::Number(n) => n.as_f64().is_some_and(|n| (min..=max).contains(&n)),
        // None is the name of an expression, so a list of them is only a list.
        Value::String(s) => {
            len > 0
                && matches!(
                    s.as_str(),
                    "center"
                        | "left"
                        | "right"
                        | "top"
                        | "bottom"
                        | "top-left"
                        | "top-right"
                        | "bottom-left"
                        | "bottom-right"
                        | "horizontal"
                        | "vertical"
                )
        }
        Value::Array(all) => {
            (1..=len).contains(&all.len()) && all.iter().all(|v| within(v, min, max, 2.min(len)))
        }
        _ => false,
    }
}

/// What of a style leaves this server: vector and raster sources at approved origins, the layers
/// that draw them, glyphs and sprites. Everything is named again, and what is not known is gone.
fn rewrite(rules: &Rules, base: &Url, style: StyleJson) -> Result<Rewritten, ToolError> {
    const LAYERS: DbMapPart = DbMapPart::Layers;
    if style.version != json!(8) {
        return Err(not_a_style(base));
    }
    let unsupported = || (DbMapReason::Unsupported, None);
    let mut problems = Problems::default();
    let mut sources = Vec::new();
    let mut names = HashMap::new();
    for (name, source) in style.sources {
        let raster = match source.r#type.as_str() {
            "vector" => false,
            "raster" => true,
            _ => {
                problems.add(LAYERS, unsupported());
                continue;
            }
        };
        if sources.len() == MAX_SOURCES {
            problems.add(LAYERS, unsupported());
            break;
        }
        let wanted = match &source.url {
            Some(url) => rules
                .admit(base, url)
                .map(|url| Wanted::TileJson { url, raster }),
            None => source
                .tile_set(rules, base, Some(raster))
                .map(|t| Wanted::Tiles(Box::new(t))),
        };
        match wanted {
            Ok(wanted) => {
                names.insert(name, (sources.len(), raster));
                sources.push(wanted);
            }
            Err(why) => problems.add(DbMapPart::Tiles, why),
        }
    }
    let glyphs = style.glyphs.filter(|template| {
        let (fonts, start) = GLYPHS_SAMPLE;
        match rules.admit(base, &glyphs_address(template, fonts, start)) {
            Ok(_) => true,
            Err(why) => {
                problems.add(DbMapPart::Fonts, why);
                false
            }
        }
    });
    let listed = match style.sprite {
        Value::Null => Vec::new(),
        Value::Array(all) => all,
        one => vec![json!({ "id": "default", "url": one })],
    };
    let mut sprites: Vec<(String, Url)> = Vec::new();
    for sprite in listed {
        let id = sprite["id"].as_str().unwrap_or_default();
        let safe = (1..=64).contains(&id.len())
            && id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
            && sprites.iter().all(|(other, _)| other != id);
        let url = sprite["url"].as_str().filter(|_| safe);
        match url.map(|url| rules.admit(base, url)) {
            Some(Ok(url)) if sprites.len() < MAX_SPRITES => sprites.push((id.to_owned(), url)),
            Some(Err(why)) => problems.add(DbMapPart::Icons, why),
            _ => problems.add(DbMapPart::Icons, unsupported()),
        }
    }
    let mut layers = Vec::new();
    let mut spent = 0;
    for mut layer in style.layers {
        if layers.len() == MAX_LAYERS {
            problems.add(LAYERS, unsupported());
            break;
        }
        let kind = layer
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned();
        let raster = match kind.as_str() {
            "background" => None,
            "raster" => Some(true),
            "fill" | "line" | "symbol" | "circle" | "fill-extrusion" | "heatmap" => Some(false),
            _ => {
                problems.add(LAYERS, unsupported());
                continue;
            }
        };
        let source = layer
            .get("source")
            .and_then(Value::as_str)
            .and_then(|name| names.get(name));
        let source = match (raster, source) {
            (None, _) => None,
            (Some(wants), Some((n, is))) if wants == *is => Some(*n),
            // Its source was left out, which is told already.
            _ => continue,
        };
        let mut out = Map::new();
        out.insert("id".into(), format!("l{}", layers.len()).into());
        out.insert("type".into(), kind.into());
        if let Some(n) = source {
            out.insert("source".into(), format!("s{n}").into());
        }
        if raster == Some(false) {
            match layer.remove("source-layer") {
                Some(Value::String(name)) => out.insert("source-layer".into(), name.into()),
                _ => continue,
            };
        }
        for key in ["minzoom", "maxzoom", "filter"] {
            if let Some(value) = layer.remove(key) {
                out.insert(key.into(), value);
            }
        }
        for key in ["layout", "paint"] {
            if let Some(Value::Object(mut all)) = layer.remove(key) {
                let mut unbounded = false;
                all.retain(|name, value| {
                    let fine = bounded(name, value);
                    unbounded |= !fine;
                    fine && name.bytes().all(|b| b.is_ascii_lowercase() || b == b'-')
                        // Without glyphs a text is not allowed at all.
                        && (glyphs.is_some() || !name.starts_with("text-"))
                });
                if unbounded {
                    problems.add(LAYERS, unsupported());
                }
                out.insert(key.into(), Value::Object(all));
            }
        }
        match layer_cost(&out).filter(|c| spent + c <= MAX_STYLE_COST) {
            Some(c) => spent += c,
            None => {
                problems.add(LAYERS, unsupported());
                continue;
            }
        }
        layers.push((source, Value::Object(out).to_string()));
    }
    Ok(Rewritten {
        sources,
        layers,
        glyphs,
        sprites,
        problems,
    })
}

fn not_a_style(url: &Url) -> ToolError {
    remote(format!("{} is not a MapLibre style", where_(url)))
}

/// A sprite's index with only what places an icon.
fn sprite_index(url: &Url, data: &[u8]) -> Result<Vec<u8>, ToolError> {
    #[derive(Deserialize)]
    struct Icon {
        x: u64,
        y: u64,
        width: u64,
        height: u64,
        #[serde(rename = "pixelRatio", default = "one")]
        pixel_ratio: f64,
        #[serde(default)]
        sdf: bool,
    }
    fn one() -> f64 {
        1.0
    }
    let wrong = || remote(format!("{} is not a sprite's index", where_(url)));
    let icons: BTreeMap<String, Icon> = serde_json::from_slice(data).map_err(|_| wrong())?;
    let fine = icons.len() <= MAX_ICONS
        && icons.iter().all(|(name, i)| {
            name.len() <= MAX_NAME
                && i.x <= 8192
                && i.y <= 8192
                && (1..=MAX_ICON).contains(&i.width)
                && (1..=MAX_ICON).contains(&i.height)
                && (0.5..=8.0).contains(&i.pixel_ratio)
        })
        // Icons may lie over each other, so a small picture can hold very many large ones.
        && icons.values().map(|i| i.width * i.height).sum::<u64>() <= 16 * 1024 * 1024;
    if !fine {
        return Err(wrong());
    }
    let out: Map<String, Value> = icons
        .into_iter()
        .map(|(name, i)| {
            let icon = json!({ "x": i.x, "y": i.y, "width": i.width, "height": i.height,
                "pixelRatio": i.pixel_ratio, "sdf": i.sdf });
            (name, icon)
        })
        .collect();
    Ok(Value::Object(out).to_string().into_bytes())
}

// ---- The open source ----

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapOpenSourceInput {
    /// A stored profile of the map kind.
    pub profile_id: String,
}

/// What an open map source holds.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapSource {
    /// Closed with `db.disconnect`.
    pub conn_id: String,
    /// The kind of its tiles, which are source 0; absent when it has a style of its own, to be
    /// read with `db.map.sourceFile`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub kind: Option<DbBasemapKind>,
    pub min_zoom: u8,
    pub max_zoom: u8,
    /// West, south, east, north in degrees.
    pub bounds: Vec<f64>,
    pub tile_size: u16,
    /// The vector layers its TileJSON lists, at most 64.
    pub layers: Vec<String>,
    /// As the profile or the tile server has it: often HTML, not to be shown as such.
    pub attribution: String,
    /// The profile's default view.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub view: Option<DbMapHome>,
    /// What is left out, at most 20.
    pub problems: Vec<DbMapProblem>,
}

/// One thing of an open map source.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum DbMapFile {
    /// Its style, once: every address in it is `mc-map://source/…`.
    Style,
    Tile {
        source: u32,
        z: u8,
        /// From the west.
        x: u32,
        /// From the north.
        y: u32,
    },
    Glyphs {
        /// The fonts' names, as the style has them.
        fonts: String,
        /// The first of 256 characters.
        start: u32,
    },
    Sprite {
        sprite: u32,
        /// For a screen with more pixels.
        double: bool,
        /// The picture, not its index.
        image: bool,
    },
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapSourceFileInput {
    pub conn_id: String,
    pub file: DbMapFile,
}

type Kept = (Bytes, SemaphorePermit<'static>);

#[derive(Default)]
struct Cache {
    files: HashMap<String, Kept>,
    order: VecDeque<String>,
    kib: usize,
}

impl Cache {
    /// Keeps `data` in place of the oldest, or not at all while `pool` is full: a source that
    /// finds no room asks its server again, and never fails for what others keep.
    fn insert(&mut self, pool: &'static Semaphore, name: String, data: Bytes) {
        // Two calls may have asked for the same.
        if self.files.contains_key(&name) {
            return;
        }
        let kib = data.len() / 1024 + 1;
        while self.kib + kib > CACHE_KIB
            && let Some(oldest) = self.order.pop_front()
        {
            if let Some((_, permit)) = self.files.remove(&oldest) {
                self.kib -= permit.num_permits();
            }
        }
        if let Ok(permit) = pool.try_acquire_many(kib as u32) {
            self.kib += kib;
            self.order.push_back(name.clone());
            self.files.insert(name, (data, permit));
        }
    }
}

/// The sources whose style nobody has read yet, by person.
static UNREAD: Mutex<BTreeMap<String, VecDeque<Weak<MapSource>>>> = Mutex::new(BTreeMap::new());

/// Counts `source`'s style among those `person` has not read, and drops the oldest past
/// `MAX_UNREAD`: a style is large, and read once, right after the opening.
pub fn await_reading(person: &str, source: &Arc<MapSource>) {
    let mut all = UNREAD.lock().unwrap_or_else(|e| e.into_inner());
    all.retain(|_, waiting| {
        waiting.retain(|w| w.upgrade().is_some_and(|s| s.style().is_some()));
        !waiting.is_empty()
    });
    if source.style().is_none() {
        return;
    }
    let mine = all.entry(person.to_owned()).or_default();
    mine.push_back(Arc::downgrade(source));
    if mine.len() > MAX_UNREAD
        && let Some(oldest) = mine.pop_front().and_then(|w| w.upgrade())
    {
        oldest.style().take();
    }
}

/// The profile is no longer the one that was opened.
pub fn changed_meanwhile() -> ToolError {
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        "the map source was changed while it was opened: open it again",
    )
    .retryable(true)
}

/// An open map source, one session's.
pub struct MapSource {
    fetcher: Fetcher,
    /// What the style's own addresses are relative to.
    base: Url,
    tiles: Vec<TileSet>,
    glyphs: Option<String>,
    sprites: Vec<Url>,
    style: Mutex<Option<Bytes>>,
    cache: Mutex<Cache>,
}

/// Opens the source of `profile` along `via`: what it is (without a `connId`), and its handle.
pub async fn open(
    profile: ConnectMapProfile,
    via: Via,
) -> Result<(MapSource, DbMapSource), ToolError> {
    tokio::time::timeout(OPEN_TIMEOUT, read(profile, via))
        .await
        .map_err(|_| {
            ToolError::new(
                ToolErrorKind::Connect,
                TOOL,
                "the map source did not answer in time",
            )
            .retryable(true)
        })?
}

async fn read(profile: ConnectMapProfile, via: Via) -> Result<(MapSource, DbMapSource), ToolError> {
    let (fetcher, base) = Fetcher::new(&profile, via)?;
    let mut source = MapSource {
        fetcher,
        base: base.clone(),
        tiles: Vec::new(),
        glyphs: None,
        sprites: Vec::new(),
        style: Mutex::default(),
        cache: Mutex::default(),
    };
    let mut problems = Problems::default();
    let own = |t: &TileSet| {
        Some(if t.raster {
            DbBasemapKind::Raster
        } else {
            DbBasemapKind::Vector
        })
    };
    let kind = match profile.address {
        Address::Xyz => {
            source.tiles.push(TileSet {
                template: profile.url.trim().to_owned(),
                base,
                raster: profile.raster,
                tile_size: profile.tile_size,
                min_zoom: profile.min_zoom,
                max_zoom: profile.max_zoom,
                bounds: WORLD,
                tms: false,
                layers: Vec::new(),
                attribution: String::new(),
            });
            own(&source.tiles[0])
        }
        Address::Tilejson => {
            let tiles = source
                .tile_json(base.clone(), None)
                .await?
                .map_err(|why| refused(&base, why))?;
            source.tiles.push(tiles);
            own(&source.tiles[0])
        }
        Address::Style => {
            problems = source.read_style(base).await?;
            None
        }
    };
    let attribution = if profile.attribution.trim().is_empty() {
        let mut all: Vec<&str> = Vec::new();
        for t in &source.tiles {
            if !t.attribution.is_empty() && !all.contains(&t.attribution.as_str()) {
                all.push(&t.attribution);
            }
        }
        all.join(" ").chars().take(2000).collect()
    } else {
        profile.attribution
    };
    let first = source.tiles.first().filter(|_| kind.is_some());
    let info = DbMapSource {
        conn_id: String::new(),
        kind,
        min_zoom: first.map_or(0, |t| t.min_zoom),
        max_zoom: first.map_or(MAX_ZOOM, |t| t.max_zoom),
        bounds: first.map_or(WORLD, |t| t.bounds).to_vec(),
        tile_size: first.map_or(512, |t| t.tile_size),
        layers: first.map(|t| t.layers.clone()).unwrap_or_default(),
        attribution,
        view: profile.view,
        problems: problems.0,
    };
    Ok((source, info))
}

/// What Test connection of the form says: the source opens, all its addresses are allowed, and
/// it answers for a tile (that it has none there is an answer).
pub async fn test(profile: ConnectMapProfile, via: Via) -> Result<(), ToolError> {
    let (source, info) = open(profile, via).await?;
    if let Some(p) = info
        .problems
        .iter()
        .find(|p| p.reason != DbMapReason::Unsupported)
    {
        let what = match p.part {
            DbMapPart::Tiles => "tiles",
            DbMapPart::Fonts => "fonts",
            DbMapPart::Icons => "icons",
            DbMapPart::Layers => "layers",
        };
        let whose = p.origin.as_deref().unwrap_or_default();
        return Err(match p.reason {
            DbMapReason::Origin => ToolError::invalid(
                TOOL,
                "origins",
                format!(
                    "{whose} serves the {what} and is not an allowed origin: add it to Additional origins"
                ),
            ),
            DbMapReason::Mapbox => remote(format!(
                "the style takes its {what} from a mapbox:// address"
            )),
            _ => remote(format!(
                "{whose} serves the {what} and did not answer with them"
            )),
        });
    }
    if let Some(t) = source.tiles.first() {
        let z = t.min_zoom;
        source
            .file(DbMapFile::Tile {
                source: 0,
                z,
                x: 0,
                y: 0,
            })
            .await?;
    }
    Ok(())
}

impl MapSource {
    /// The tiles a TileJSON at `url` describes; the inner error is about what it names.
    async fn tile_json(
        &self,
        url: Url,
        raster: Option<bool>,
    ) -> Result<Result<TileSet, Refused>, ToolError> {
        let wrong = remote(format!("{} is not a TileJSON", where_(&url)));
        let missing = ToolError::not_found(
            TOOL,
            "mapSource",
            format!("{} does not exist", where_(&url)),
        );
        let data = self.fetcher.get(url.clone()).await?.ok_or(missing)?;
        let rules = self.fetcher.rules.clone();
        parsing(move || {
            let json: SourceJson = serde_json::from_slice(&data).map_err(|_| wrong)?;
            Ok(json.tile_set(&rules, &url, raster))
        })
        .await
    }

    async fn read_style(&mut self, url: Url) -> Result<Problems, ToolError> {
        let missing = ToolError::not_found(
            TOOL,
            "mapSource",
            format!("{} does not exist", where_(&url)),
        );
        let data = self.fetcher.get(url.clone()).await?.ok_or(missing)?;
        let rules = self.fetcher.rules.clone();
        let Rewritten {
            sources,
            layers,
            glyphs,
            sprites,
            mut problems,
        } = parsing(move || {
            let style = serde_json::from_slice(&data).map_err(|_| not_a_style(&url))?;
            rewrite(&rules, &url, style)
        })
        .await?;
        let this = &*self;
        let found: Vec<Result<TileSet, Refused>> = futures_util::stream::iter(sources)
            .map(|wanted| async move {
                match wanted {
                    Wanted::Tiles(tiles) => Ok(*tiles),
                    Wanted::TileJson { url, raster } => {
                        let whose = url.origin().ascii_serialization();
                        this.tile_json(url, Some(raster))
                            .await
                            .unwrap_or(Err((DbMapReason::Failed, Some(whose))))
                    }
                }
            })
            .buffered(MAX_FETCHES)
            .collect()
            .await;
        // The number of each source that answered, among those that did.
        let mut written = Map::new();
        let mut there = Vec::new();
        for (n, tiles) in found.into_iter().enumerate() {
            there.push(tiles.is_ok());
            match tiles {
                Ok(t) => {
                    let mut source = json!({
                        "type": if t.raster { "raster" } else { "vector" },
                        "tiles": [format!("mc-map://source/t/{}/{{z}}/{{x}}/{{y}}", self.tiles.len())],
                        "minzoom": t.min_zoom,
                        "maxzoom": t.max_zoom,
                        "bounds": t.bounds,
                    });
                    if t.raster {
                        source["tileSize"] = t.tile_size.into();
                    }
                    written.insert(format!("s{n}"), source);
                    self.tiles.push(t);
                }
                Err(why) => problems.add(DbMapPart::Tiles, why),
            }
        }
        let layers: Vec<&str> = layers
            .iter()
            .filter(|(source, _)| source.is_none_or(|n| there[n]))
            .map(|(_, layer)| layer.as_str())
            .collect();
        let mut rest = Map::new();
        if glyphs.is_some() {
            rest.insert(
                "glyphs".into(),
                "mc-map://source/g/{fontstack}/{range}".into(),
            );
        }
        if !sprites.is_empty() {
            let all = sprites.iter().enumerate();
            rest.insert(
                "sprite".into(),
                all.map(
                    |(n, (id, _))| json!({ "id": id, "url": format!("mc-map://source/s/{n}") }),
                )
                .collect(),
            );
        }
        rest.insert("version".into(), 8.into());
        rest.insert("sources".into(), written.into());
        let mut style = Value::Object(rest).to_string();
        style.pop();
        style.push_str(",\"layers\":[");
        style.push_str(&layers.join(","));
        style.push_str("]}");
        self.glyphs = glyphs;
        self.sprites = sprites.into_iter().map(|(_, url)| url).collect();
        *self.style() = Some(style.into());
        Ok(problems)
    }

    fn style(&self) -> MutexGuard<'_, Option<Bytes>> {
        self.style.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// One file's bytes, unpacked; none where the server has nothing.
    pub async fn file(&self, file: DbMapFile) -> Result<Bytes, ToolError> {
        let missing = || ToolError::invalid(TOOL, "file", "the map source has no such file");
        if matches!(file, DbMapFile::Style) {
            return self.style().take().ok_or_else(missing);
        }
        let name = serde_json::to_string(&file).map_err(|_| missing())?;
        let cached = || self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((data, _)) = cached().files.get(&name) {
            return Ok(data.clone());
        }
        let (base, address) = match &file {
            DbMapFile::Style => return Err(missing()),
            DbMapFile::Tile { source, z, x, y } => {
                let (z, x, y) = (*z, *x, *y);
                let t = self.tiles.get(*source as usize).ok_or_else(missing)?;
                if z > MAX_ZOOM || x >> z != 0 || y >> z != 0 {
                    return Err(missing());
                }
                if !(t.min_zoom..=t.max_zoom).contains(&z) {
                    return Ok(Bytes::new());
                }
                let y = if t.tms { (1 << z) - 1 - y } else { y };
                (&t.base, tile_address(&t.template, z, x, y))
            }
            DbMapFile::Glyphs { fonts, start } => {
                let template = self.glyphs.as_ref().ok_or_else(missing)?;
                // The one text the browser gives: nothing in it can end or leave a path's segment.
                let named = (1..=MAX_NAME).contains(&fonts.len())
                    && !fonts.starts_with('.')
                    && fonts
                        .chars()
                        .all(|c| c.is_alphanumeric() || " -_,.()".contains(c));
                if !named || start % 256 != 0 || *start > 65_280 {
                    return Err(missing());
                }
                (&self.base, glyphs_address(template, fonts, *start))
            }
            DbMapFile::Sprite {
                sprite,
                double,
                image,
            } => {
                let mut url = self
                    .sprites
                    .get(*sprite as usize)
                    .ok_or_else(missing)?
                    .clone();
                let path = format!(
                    "{}{}{}",
                    url.path(),
                    if *double { "@2x" } else { "" },
                    if *image { ".png" } else { ".json" }
                );
                url.set_path(&path);
                (&self.base, url.into())
            }
        };
        let url = self
            .fetcher
            .rules
            .admit(base, &address)
            .map_err(|why| refused(base, why))?;
        let mut data = self.fetcher.get(url.clone()).await?.unwrap_or_default();
        // A tile is often packed in itself, without saying so.
        if data.starts_with(&[0x1f, 0x8b]) {
            data = gunzip(&url, &data)?;
        }
        let picture = |d: &[u8]| is_tile(d) && !matches!(d[0], 0x1a | 0x1f);
        let right = data.is_empty()
            || match &file {
                DbMapFile::Tile { source, .. } if self.tiles[*source as usize].raster => {
                    picture(&data)
                }
                DbMapFile::Tile { .. } => data[0] == 0x1a,
                DbMapFile::Glyphs { .. } => data[0] == 0x0a,
                DbMapFile::Sprite { image: true, .. } => picture(&data),
                _ => true,
            };
        if !right {
            return Err(remote(format!(
                "{} is not what the map asked for",
                where_(&url)
            )));
        }
        if matches!(file, DbMapFile::Sprite { image: false, .. }) && !data.is_empty() {
            data = parsing(move || sprite_index(&url, &data)).await?;
        }
        let data = Bytes::from(data);
        cached().insert(&KEPT, name, data.clone());
        Ok(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_approved_origin_is_asked_however_it_is_written() {
        let base = Url::parse("https://tiles.lan/styles/a/style.json").unwrap();
        let rules = Rules {
            home: base.origin(),
            origins: ["https://tiles.lan", "http://bücher.lan:8080"]
                .iter()
                .filter_map(|o| origin(o))
                .collect(),
        };
        for (raw, is) in [
            ("t/0", "https://tiles.lan/styles/a/t/0"),
            ("/t/0#x", "https://tiles.lan/t/0"),
            ("//TILES.lan:443/t", "https://tiles.lan/t"),
            ("https://tiles%2Elan/t", "https://tiles.lan/t"),
            ("../../../../t/%2e%2e/u", "https://tiles.lan/u"),
            (
                "http://xn--bcher-kva.lan:8080/f",
                "http://xn--bcher-kva.lan:8080/f",
            ),
        ] {
            assert_eq!(rules.admit(&base, raw).unwrap().as_str(), is, "{raw}");
        }
        for (raw, why) in [
            ("//evil.lan/t", DbMapReason::Origin),
            ("\\\\evil.lan\\t", DbMapReason::Origin),
            ("\t//evil.lan/t", DbMapReason::Origin),
            ("http://tiles.lan/t", DbMapReason::Origin),
            ("https://tiles.lan:8443/t", DbMapReason::Origin),
            ("https://tiles.lan.evil.lan/t", DbMapReason::Origin),
            ("https://tiles.lan./t", DbMapReason::Origin),
            ("https://tıles.lan/t", DbMapReason::Origin),
            ("http://bücher.lan/f", DbMapReason::Origin),
            ("https://tiles.lan@evil.lan/t", DbMapReason::Unsupported),
            ("https://me@tiles.lan/t", DbMapReason::Unsupported),
            ("file:///etc/passwd", DbMapReason::Unsupported),
            ("data:,x", DbMapReason::Unsupported),
            ("/t/{key}", DbMapReason::Unsupported),
            ("MAPBOX://a/b", DbMapReason::Mapbox),
        ] {
            assert_eq!(rules.admit(&base, raw).unwrap_err().0, why, "{raw}");
        }
    }

    #[tokio::test]
    async fn an_answer_that_drips_is_given_up() {
        use tokio::io::AsyncWriteExt as _;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            tokio::io::AsyncReadExt::read_u8(&mut stream).await.unwrap();
            let head = "HTTP/1.1 200 OK\r\ncontent-length: 1000\r\n\r\n";
            stream.write_all(head.as_bytes()).await.unwrap();
            // Only now: a clock that jumps would end the connecting too.
            tokio::time::pause();
            while stream.write_all(b" ").await.is_ok() {
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
        });
        let profile = json!({ "address": "tilejson", "url": format!("http://{addr}/t.json"),
            "origins": [], "raster": false, "tileSize": 512, "minZoom": 0, "maxZoom": 22,
            "attribution": "", "headers": [], "tls": {} });
        let e = open(serde_json::from_value(profile).unwrap(), Via::Direct)
            .await
            .err()
            .unwrap();
        assert!(e.message.ends_with("did not answer in time"), "{e:?}");
    }

    #[test]
    fn what_a_source_keeps_is_bounded() {
        static POOL: Semaphore = Semaphore::const_new(CACHE_KIB + 2);
        let mut cache = Cache::default();
        for n in 0..20 {
            cache.insert(&POOL, n.to_string(), vec![0; 1024 * 1024].into());
        }
        assert_eq!(cache.files.len(), 7);
        assert!(cache.files.contains_key("19"));
        // Tiles that are not there count too, and go like the others.
        for n in 0..3 * CACHE_KIB {
            cache.insert(&POOL, format!("none {n}"), Bytes::new());
        }
        assert_eq!((cache.kib, cache.files.len()), (CACHE_KIB, CACHE_KIB));
        assert_eq!(POOL.available_permits(), 2);
        // Another source finds little room: it keeps less, and that is all.
        let mut other = Cache::default();
        other.insert(&POOL, "large".into(), vec![0; 4096].into());
        assert!(other.files.is_empty());
        other.insert(&POOL, "small".into(), Bytes::from_static(b"x"));
        assert_eq!(other.files.len(), 1);
        drop(cache);
        assert_eq!(POOL.available_permits(), CACHE_KIB + 1);
    }

    /// The layers of a style that leave, with the problems.
    fn left(layers: Value) -> (Vec<String>, Vec<DbMapProblem>) {
        let base = Url::parse("https://tiles.lan/style.json").unwrap();
        let rules = Rules {
            home: base.origin(),
            origins: HashSet::from([base.origin()]),
        };
        let style = json!({ "version": 8, "layers": layers, "glyphs": "/{fontstack}/{range}",
            "sources": { "v": { "type": "vector", "tiles": ["/{z}/{x}/{y}"] } } });
        let out = rewrite(&rules, &base, serde_json::from_value(style).unwrap())
            .ok()
            .unwrap();
        let layers = out.layers.into_iter().map(|(_, l)| l).collect();
        (layers, out.problems.0)
    }
    fn layer(kind: &str, key: &str, value: Value) -> Value {
        json!({ "id": "a", "type": kind, "source": "v", "source-layer": "x", key: value })
    }

    #[test]
    fn a_layer_that_would_stop_the_page_is_left_out() {
        let density = json!(["heatmap-density"]);
        // Each level doubles what the one above costs.
        let mut lets = json!(["var", "v0"]);
        for n in (0..22).rev() {
            let twice = json!(["+", ["var", format!("v{n}")], ["var", format!("v{n}")]]);
            lets = json!(["let", format!("v{}", n + 1), twice, lets]);
        }
        let ramp = |by: Value| json!({ "heatmap-color": ["interpolate", ["linear"], by, 0, "red", 1, "blue"] });
        // Each level is read three times.
        let mut wrong = json!(["bad"]);
        for _ in 0..12 {
            wrong = json!(["all", wrong, true]);
        }
        let mut deep = json!(["get", "a"]);
        for _ in 0..40 {
            deep = json!(["to-string", deep]);
        }
        let long: Vec<Value> = std::iter::repeat_n(density.clone(), 300).collect();
        let stops: Vec<Value> = (0..40_000).map(|n| json!([n, "red"])).collect();
        for (what, bad) in [
            ("let", layer("heatmap", "paint", ramp(lets.clone()))),
            ("let in a filter", layer("line", "filter", lets.clone())),
            (
                "let in a layout",
                layer("symbol", "layout", json!({ "text-rotate": lets })),
            ),
            (
                "a ramp of many",
                layer("heatmap", "paint", ramp(json!(["max", long]))),
            ),
            ("nested all", layer("line", "filter", wrong)),
            ("deep", layer("line", "filter", json!(["==", deep, "a"]))),
            (
                "stops",
                layer("line", "paint", json!({ "line-color": { "stops": stops } })),
            ),
            (
                "a long text",
                layer(
                    "symbol",
                    "layout",
                    json!({ "text-field": "x".repeat(3_500_000) }),
                ),
            ),
            (
                "within",
                layer(
                    "line",
                    "filter",
                    json!(["within", { "type": "Polygon", "coordinates": [] }]),
                ),
            ),
            (
                "distance",
                layer("line", "filter", json!(["<", ["distance", {}], 5])),
            ),
            (
                "a gradient",
                layer(
                    "line",
                    "paint",
                    json!({ "line-gradient": ["interpolate", ["linear"], ["line-progress"], 0, "red", 1, "blue"] }),
                ),
            ),
        ] {
            let (layers, problems) = left(json!([bad]));
            assert!(layers.is_empty(), "{what}");
            assert_eq!(problems.len(), 1, "{what}");
            assert_eq!(problems[0].reason, DbMapReason::Unsupported, "{what}");
        }
        // What maps really have.
        let roads: Vec<Value> = (0..500)
            .flat_map(|n| [json!(format!("class {n}")), json!("#fff")])
            .collect();
        let mut classes = vec![json!("match"), json!(["get", "class"])];
        classes.extend(roads);
        classes.push(json!("#000"));
        let good = json!([
            layer(
                "heatmap",
                "paint",
                json!({ "heatmap-color": ["interpolate", ["linear"], density,
                0, "rgba(0,0,0,0)", 0.2, ["rgb", 1, 2, 3], 0.4, ["rgb", 1, 2, 3], 0.6, ["rgb", 1, 2, 3], 0.8, ["rgb", 1, 2, 3], 1, "red"] })
            ),
            layer("line", "paint", json!({ "line-color": classes })),
            layer(
                "symbol",
                "filter",
                json!([
                    "all",
                    [
                        "any",
                        ["all", ["has", "a"], ["==", ["get", "b"], 1]],
                        ["!", ["has", "c"]]
                    ],
                    ["<=", ["zoom"], 9]
                ])
            ),
        ]);
        let (layers, problems) = left(good);
        assert_eq!((layers.len(), problems), (3, vec![]));

        // Each is fine; so many are not.
        let one = layer(
            "line",
            "paint",
            json!({ "line-color": { "stops": vec![json!([0, "red"]); 10_000] } }),
        );
        let (layers, problems) = left(json!(vec![one; 20]));
        assert_eq!((layers.len(), problems.len()), (6, 1));
        let (layers, _) = left(json!(vec![layer("heatmap", "paint", json!({})); 100]));
        assert!(layers.len() < 40, "{}", layers.len());
    }

    #[test]
    fn a_number_the_page_loops_by_is_plain_and_inside_its_bounds() {
        let zoom =
            |how: Value, a: Value, b: Value| json!(["interpolate", how, ["zoom"], 0, a, 24, b]);
        let linear = || json!(["linear"]);
        let kept = |name: &str, value: &Value| {
            let kind = if name.starts_with("line-") {
                "line"
            } else {
                "symbol"
            };
            let key = if kind == "line" { "paint" } else { "layout" };
            let (layers, problems) = left(json!([layer(kind, key, json!({ name: value }))]));
            let out: Value = serde_json::from_str(&layers[0]).unwrap();
            let kept = out[key].get(name) == Some(value);
            // It is told when it is left out, and the layer stays.
            assert_eq!(problems.is_empty(), kept, "{name} {value}");
            kept
        };
        for (name, min, max, len) in BOUNDED {
            let as_it_is = |n: f64| match (name, len) {
                ("text-variable-anchor", _) => json!(["top", "left"]),
                ("text-writing-mode", _) => json!(["horizontal", "vertical"]),
                ("text-variable-anchor-offset", _) => json!(["top", [n, n], "left", [n, 0]]),
                (_, 0) => json!(n),
                _ => json!([n, n]),
            };
            let literal = |v: Value| if len == 0 { v } else { json!(["literal", v]) };
            let good = as_it_is(max);
            let lit = literal(good.clone());
            for value in [
                good.clone(),
                as_it_is(min),
                json!(["literal", good]),
                zoom(linear(), lit.clone(), literal(as_it_is(min))),
                zoom(json!(["exponential", 1.2]), lit.clone(), lit.clone()),
                zoom(
                    json!(["cubic-bezier", 0.2, 0, 1, 1]),
                    lit.clone(),
                    lit.clone(),
                ),
                json!(["step", ["zoom"], lit, 12, lit]),
                json!({ "base": 1.4, "stops": [[5, good], [12, good]] }),
            ] {
                assert!(kept(name, &value), "{name} {value}");
            }
            let mut bad = vec![
                json!(["get", "n"]),
                json!(["literal", ["get", "n"]]),
                json!(["-", 0, 1]),
                json!(["step", ["get", "n"], lit, 12, lit]),
                json!(["step", ["zoom"], lit, 12, ["get", "n"]]),
                zoom(json!(["exponential", -2]), lit.clone(), lit.clone()),
                zoom(
                    json!(["cubic-bezier", 0, 9, 1, 1]),
                    lit.clone(),
                    lit.clone(),
                ),
                json!({ "property": "n", "stops": [[5, good]] }),
                json!({ "type": "identity", "property": "n" }),
                json!({ "stops": [[5, ["get", "n"]]] }),
                json!([]),
                json!(vec![good.clone(); len + 1]),
            ];
            if !["text-variable-anchor", "text-writing-mode"].contains(&name) {
                for n in [min - 1e-9, max + 1.0, -1e300, 1e300] {
                    let out = as_it_is(n);
                    bad.push(out.clone());
                    bad.push(json!(["literal", out]));
                    bad.push(zoom(linear(), lit.clone(), literal(out.clone())));
                    bad.push(json!(["step", ["zoom"], literal(out.clone()), 12, lit]));
                    bad.push(json!({ "stops": [[5, good], [12, out]] }));
                }
            }
            for value in bad {
                assert!(!kept(name, &value), "{name} {value}");
            }
        }
        // As they were found.
        for zero in [
            json!(["literal", 0]),
            zoom(linear(), json!(1e-9), json!(1e-9)),
        ] {
            assert!(!kept("symbol-spacing", &zero));
        }
        // What is harmless may still come from the data.
        assert!(kept("line-width", &json!(["get", "n"])));
        assert!(kept("icon-rotate", &json!(["get", "n"])));
    }

    #[test]
    fn a_header_that_cannot_be_sent_is_told_without_its_value() {
        assert_eq!(
            check_headers("X-Key: v4lue\n\nAuthorization: Bearer v4lue\n"),
            Ok(())
        );
        for bad in [
            "Host: v4lue",
            "X-A: 1\nTransfer-Encoding: v4lue",
            "X A: v4lue",
            "X-A: v4lue\u{1}",
            "X-A: 1\nv4lue",
        ] {
            let why = check_headers(bad).unwrap_err();
            assert!(!why.contains("v4lue"), "{why}");
        }
    }
}
