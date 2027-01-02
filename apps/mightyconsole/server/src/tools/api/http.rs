//! One exchange of a send (DOC-30 §3.8.2, §3.8.5, §3.16 Timeline): a new connection through the
//! API's Reached from line and the outbound policy ([`Connector`]), TLS verified by
//! [`crate::core::tls::client_config`], HTTP/1.1 or HTTP/2 (DOC-40 §6.2), NTLM's messages where the
//! request signs in with it, and the response read within its limits. Each step is timed for the timeline; nothing is pooled, so a cancelled call drops its connection.

use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt as _, Full, StreamBody};
use hyper::body::{Body as _, Frame, Incoming};
use hyper::header::{AUTHORIZATION, CONTENT_LENGTH, HOST, HeaderValue, WWW_AUTHENTICATE};
use hyper::{Request, Response, Version};
use hyper_util::rt::{TokioExecutor, TokioIo};
use rustls::ClientConfig;
use rustls::pki_types::ServerName;
use sha2::{Digest as _, Sha256};
use tower_service::Service as _;
use url::Url;

use super::TOOL;
use super::build::Piece;
use super::graphql::socket::{self, Socket, Subscribe};
use super::live::ApiLiveProtocol;
use super::ntlm::Ntlm;
use super::requests::ApiHttpVersion;
use super::websocket;
use crate::core::outbound::{Conn, Connector};
use crate::core::{ToolError, ToolErrorKind};

/// Response headers at most (§3.8.5).
pub const MAX_HEADERS_BYTES: usize = 256 * 1024;
/// Response body at most; past it the read stops and the response is marked cut.
pub const MAX_BODY_BYTES: usize = 32 * 1024 * 1024;

/// The largest window a zstd answer may ask for, as a power of two: 8 MiB (DOC-40 §6.3).
pub(super) const ZSTD_WINDOW_LOG: u32 = 23;
/// What `Accept-Encoding` says when a request asks for a compressed answer.
pub const ACCEPTED: &str = "gzip, deflate, br, zstd";
/// The body of an NTLM challenge at most: it is read so that the connection can go on.
const MAX_CHALLENGE_BODY: usize = 1024 * 1024;

/// What a request asks of its connection.
#[derive(Clone, Copy)]
pub struct Wire<'a> {
    /// `None`: the best both sides have.
    pub version: Option<ApiHttpVersion>,
    pub ntlm: Option<&'a Ntlm>,
    /// An answer that is a stream of events is given back unread, in [`Exchange::rest`].
    pub streams: bool,
    /// The request asks for a WebSocket, and this is said on it.
    pub subscribe: Option<&'a Subscribe>,
    /// The request asks for a WebSocket for the person's own messages, and offers these
    /// subprotocols.
    pub messages: Option<&'a [String]>,
}

impl Wire<'_> {
    /// HTTP/1.1, for what has no settings of its own: a token endpoint, a script's request.
    pub const HTTP1: Wire<'static> = Wire {
        version: Some(ApiHttpVersion::Http1),
        ntlm: None,
        streams: false,
        subscribe: None,
        messages: None,
    };
}

/// The TLS of an exchange, for the timeline.
#[derive(Debug, Clone, Default)]
pub struct TlsFacts {
    pub version: String,
    pub cipher: String,
    /// SHA-256 of the server's certificate (DER), hex.
    pub certificate_sha256: String,
    /// Certificates the server sent.
    pub chain: usize,
}

/// What came back, with the timings of each step in milliseconds.
#[derive(Debug, Default)]
pub struct Exchange {
    /// `HTTP/1.1`, `HTTP/2`.
    pub version: String,
    /// The `Authorization` that ended an NTLM handshake.
    pub signed: Option<String>,
    pub status: u16,
    pub reason: String,
    pub headers: Vec<(String, String)>,
    /// The body as received (after its compression is undone, within the limit).
    pub body: Vec<u8>,
    /// Bytes read from the wire.
    pub bytes_in: u64,
    pub cut: bool,
    /// `gzip`, `deflate`, `br` or `zstd` when the body was decompressed.
    pub decoded: Option<String>,
    pub connect_ms: u64,
    pub tls_ms: Option<u64>,
    pub first_byte_ms: u64,
    pub total_ms: u64,
    pub tls: Option<TlsFacts>,
    /// The unread body of a stream (DOC-41 §4): reading it goes on past the deadline, and
    /// dropping it closes the connection.
    pub rest: Option<Rest>,
    /// The WebSocket that [`Wire::messages`] asked for.
    pub websocket: Option<websocket::Socket>,
}

/// What goes on after the answer.
#[derive(Debug)]
pub struct Rest {
    pub protocol: ApiLiveProtocol,
    pub from: Unread,
}

#[derive(Debug)]
pub enum Unread {
    /// A body still to read, and its `Content-Encoding`.
    Body(Incoming, Option<String>),
    Socket(Box<Socket>),
}

pub(super) fn ms(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn connect_error(message: impl Into<String>) -> ToolError {
    ToolError::new(ToolErrorKind::Connect, TOOL, message)
}

/// `scheme://host:port/path` of `url`, for messages (no query: it may carry a key).
pub fn where_(url: &Url) -> String {
    format!("{}{}", url.origin().ascii_serialization(), url.path())
}

pub trait Stream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin {}
impl<T: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin> Stream for T {}

/// A request body: built bytes, or a stream that reads files from disk as it goes.
pub type SendBody = UnsyncBoxBody<Bytes, std::io::Error>;

/// How much of a file one frame carries.
const FILE_CHUNK: usize = 64 * 1024;

/// The body of `pieces`: whole when it has no file, else streamed, each file opened when its
/// turn comes and read no further than the size it was uploaded with.
pub fn body(pieces: Vec<Piece>) -> SendBody {
    if pieces.iter().all(|p| matches!(p, Piece::Bytes(_))) {
        let bytes: Vec<u8> = pieces
            .into_iter()
            .flat_map(|p| match p {
                Piece::Bytes(b) => b,
                Piece::File(_) => Vec::new(),
            })
            .collect();
        return Full::new(Bytes::from(bytes))
            .map_err(|never| match never {})
            .boxed_unsync();
    }
    type Open = Option<(tokio::fs::File, u64)>;
    let frames = futures_util::stream::unfold(
        (pieces.into_iter(), None::<(tokio::fs::File, u64)>),
        |(mut rest, mut open): (std::vec::IntoIter<Piece>, Open)| async move {
            use tokio::io::AsyncReadExt as _;
            loop {
                if let Some((file, left)) = open.as_mut() {
                    if *left == 0 {
                        open = None;
                        continue;
                    }
                    let mut buf =
                        vec![0; FILE_CHUNK.min(usize::try_from(*left).unwrap_or(FILE_CHUNK))];
                    return match file.read(&mut buf).await {
                        Ok(0) => Some((
                            Err(std::io::Error::new(
                                std::io::ErrorKind::UnexpectedEof,
                                "a file is shorter than it was uploaded",
                            )),
                            (rest, None),
                        )),
                        Ok(n) => {
                            buf.truncate(n);
                            *left -= n as u64;
                            Some((Ok(Frame::data(Bytes::from(buf))), (rest, open)))
                        }
                        Err(e) => Some((Err(e), (rest, None))),
                    };
                }
                match rest.next()? {
                    Piece::Bytes(b) => {
                        return Some((Ok(Frame::data(Bytes::from(b))), (rest, None)));
                    }
                    Piece::File(f) => match tokio::fs::File::open(&f.path).await {
                        Ok(file) => open = Some((file, f.size)),
                        Err(e) => return Some((Err(e), (rest, None))),
                    },
                }
            }
        },
    );
    StreamBody::new(frames).boxed_unsync()
}

/// A connection to the API, before the first byte of HTTP.
pub struct Link {
    pub stream: Box<dyn Stream>,
    /// HTTP/2 was agreed on; without TLS nothing asks the API, so only when it was chosen.
    pub http2: bool,
    pub connect_ms: u64,
    pub tls_ms: Option<u64>,
    pub tls: Option<TlsFacts>,
}

/// Opens a connection to `url` with `connector`, over TLS when it is `https`.
pub async fn connect(
    connector: &mut Connector,
    tls: Option<Arc<ClientConfig>>,
    url: &Url,
    version: Option<ApiHttpVersion>,
) -> Result<Link, ToolError> {
    let started = Instant::now();
    let uri: hyper::Uri = url
        .as_str()
        .parse()
        .map_err(|_| connect_error(format!("{} is not an address", where_(url))))?;
    let tcp: Conn = connector
        .call(uri)
        .await
        .map_err(|e| transport(url, e.as_ref()))?
        .into_inner();
    let connect_ms = ms(started);
    let mut config = match (url.scheme(), tls) {
        ("https", Some(config)) => config,
        ("https", None) => return Err(connect_error("https needs TLS options")),
        _ => {
            return Ok(Link {
                stream: Box::new(tcp),
                http2: version == Some(ApiHttpVersion::Http2),
                connect_ms,
                tls_ms: None,
                tls: None,
            });
        }
    };
    Arc::make_mut(&mut config).alpn_protocols = match version {
        Some(ApiHttpVersion::Http1) => vec![b"http/1.1".to_vec()],
        Some(ApiHttpVersion::Http2) => vec![b"h2".to_vec()],
        None => vec![b"h2".to_vec(), b"http/1.1".to_vec()],
    };
    let at = Instant::now();
    let host = url.host_str().unwrap_or_default().trim_matches(['[', ']']);
    let name = ServerName::try_from(host.to_owned())
        .map_err(|_| connect_error(format!("{host} is not a host name")))?;
    let stream = tokio_rustls::TlsConnector::from(config)
        .connect(name, tcp)
        .await
        .map_err(|e| {
            ToolError::new(
                ToolErrorKind::Tls,
                TOOL,
                format!("TLS with {} failed: {e}", where_(url)),
            )
        })?;
    let (_, session) = stream.get_ref();
    let certs = session.peer_certificates().unwrap_or_default();
    let facts = TlsFacts {
        version: session
            .protocol_version()
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_owned(),
        cipher: session
            .negotiated_cipher_suite()
            .and_then(|c| c.suite().as_str())
            .unwrap_or_default()
            .to_owned(),
        certificate_sha256: certs
            .first()
            .map(|c| {
                Sha256::digest(c.as_ref())
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect()
            })
            .unwrap_or_default(),
        chain: certs.len(),
    };
    Ok(Link {
        http2: session.alpn_protocol() == Some(b"h2"),
        stream: Box::new(stream),
        connect_ms,
        tls_ms: Some(ms(at)),
        tls: Some(facts),
    })
}

/// Sends `request` to `url` and reads the answer, all within `deadline`.
pub async fn exchange(
    mut connector: Connector,
    tls: Option<Arc<ClientConfig>>,
    url: &Url,
    mut request: Request<SendBody>,
    deadline: Duration,
    wire: Wire<'_>,
) -> Result<Exchange, ToolError> {
    let started = Instant::now();
    let version = match (wire.ntlm, wire.subscribe, wire.messages) {
        (None, None, None) => wire.version,
        // It signs in a connection, which HTTP/2 shares; a WebSocket is asked for over HTTP/1.1.
        _ => Some(ApiHttpVersion::Http1),
    };
    let key = wire.subscribe.map(|_| socket::ask(request.headers_mut()));
    let own_key = wire
        .messages
        .map(|offered| websocket::ask(request.headers_mut(), offered));
    let work = async {
        let link = connect(&mut connector, tls, url, version).await?;
        if version == Some(ApiHttpVersion::Http2) && !link.http2 {
            return Err(connect_error(format!(
                "{} does not offer HTTP/2: choose Automatic or 1.1 in the request's settings",
                where_(url)
            )));
        }
        let http2 = link.http2;
        let mut out = Exchange {
            connect_ms: link.connect_ms,
            tls_ms: link.tls_ms,
            tls: link.tls,
            ..Exchange::default()
        };
        let io = TokioIo::new(link.stream);
        let failed = |e: hyper::Error| connect_error(format!("{}: {e}", where_(url)));
        let response = if http2 {
            let (mut sender, conn) = hyper::client::conn::http2::Builder::new(TokioExecutor::new())
                .max_header_list_size(MAX_HEADERS_BYTES as u32)
                .handshake(io)
                .await
                .map_err(failed)?;
            tokio::spawn(async move {
                let _ = conn.await;
            });
            sender
                .send_request(for_http2(request, url)?)
                .await
                .map_err(|e| no_answer(url, &e))?
        } else {
            let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
                .max_buf_size(MAX_HEADERS_BYTES)
                .handshake(io)
                .await
                .map_err(failed)?;
            tokio::spawn(async move {
                let _ = conn.with_upgrades().await;
            });
            match wire.ntlm {
                Some(who) => {
                    let (response, signed) = sign_in(&mut sender, who, request, url).await?;
                    out.signed = signed;
                    response
                }
                None => sender
                    .send_request(request)
                    .await
                    .map_err(|e| no_answer(url, &e))?,
            }
        };
        out.version = match response.version() {
            Version::HTTP_2 => "HTTP/2".to_owned(),
            other => format!("{other:?}"),
        };
        out.first_byte_ms = ms(started);
        out.status = response.status().as_u16();
        out.reason = response
            .status()
            .canonical_reason()
            .unwrap_or_default()
            .to_owned();
        out.headers = response
            .headers()
            .iter()
            .map(|(k, v)| {
                (
                    k.as_str().to_owned(),
                    String::from_utf8_lossy(v.as_bytes()).into_owned(),
                )
            })
            .collect();
        if let (Some(offered), Some(key), 101) = (wire.messages, &own_key, out.status) {
            let opened = websocket::upgraded(response, key, offered).await;
            out.websocket = Some(opened.map_err(|why| {
                let to = where_(url).replacen("http", "ws", 1);
                ToolError::new(ToolErrorKind::Remote, TOOL, format!("{to} {why}"))
            })?);
            out.total_ms = ms(started);
            return Ok(out);
        }
        if let (Some(ask), Some(key), 101) = (wire.subscribe, &key, out.status) {
            let to = where_(url).replacen("http", "ws", 1);
            let refused = |text| ToolError::new(ToolErrorKind::Remote, TOOL, text);
            let said = |why: String| refused(format!("{to}: {why}"));
            socket::agreed(response.headers(), key)
                .map_err(|why| refused(format!("{to} {why}")))?;
            let io = hyper::upgrade::on(response).await.map_err(failed)?;
            let socket = Socket::open(Box::new(TokioIo::new(io)), ask).await;
            out.total_ms = ms(started);
            out.rest = Some(Rest {
                protocol: ApiLiveProtocol::GraphqlTransportWs,
                from: Unread::Socket(Box::new(socket.map_err(said)?)),
            });
            return Ok(out);
        }
        let encoding = response
            .headers()
            .get(hyper::header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.trim().to_ascii_lowercase());
        let media = response.headers().get(hyper::header::CONTENT_TYPE);
        let protocol = media
            .and_then(|v| v.to_str().ok())
            .and_then(ApiLiveProtocol::of)
            .filter(|_| wire.streams && !matches!(out.status, 204 | 205 | 304));
        let mut body = response.into_body();
        if let Some(protocol) = protocol {
            out.total_ms = out.first_byte_ms;
            out.rest = Some(Rest {
                protocol,
                from: Unread::Body(body, encoding),
            });
            return Ok(out);
        }
        let mut raw = Vec::new();
        while let Some(frame) = body.frame().await {
            let frame =
                frame.map_err(|e| connect_error(format!("reading {} failed: {e}", where_(url))))?;
            if let Ok(data) = frame.into_data() {
                let room = MAX_BODY_BYTES.saturating_sub(raw.len());
                if data.len() > room {
                    raw.extend_from_slice(&data[..room]);
                    out.cut = true;
                    break;
                }
                raw.extend_from_slice(&data);
            }
        }
        out.bytes_in = raw.len() as u64;
        (out.body, out.decoded) = match encoding.as_deref() {
            Some(e @ ("gzip" | "deflate" | "br" | "zstd")) if !out.cut => match decompress(e, &raw)
            {
                Some((body, cut)) => {
                    out.cut = cut;
                    (body, Some(e.to_owned()))
                }
                None => (raw, None),
            },
            _ => (raw, None),
        };
        out.total_ms = ms(started);
        Ok(out)
    };
    tokio::time::timeout(deadline, work).await.map_err(|_| {
        connect_error(format!(
            "{} did not answer within {} s",
            where_(url),
            deadline.as_secs()
        ))
    })?
}

fn no_answer(url: &Url, e: &hyper::Error) -> ToolError {
    if e.is_parse_too_large() {
        return ToolError::new(
            ToolErrorKind::Remote,
            TOOL,
            format!(
                "{} answered headers over {} KiB",
                where_(url),
                MAX_HEADERS_BYTES / 1024
            ),
        );
    }
    connect_error(format!("{} did not answer: {}", where_(url), cause(e)))
}

/// Why a connection failed, without the text that the API may give for its end over HTTP/2: it can
/// repeat a header.
pub fn cause(e: &hyper::Error) -> String {
    let source = std::error::Error::source(e);
    let why = source.map_or(String::new(), |source| {
        let http2 = source.downcast_ref::<h2::Error>();
        let goes = http2.filter(|e| e.is_go_away());
        match goes.and_then(h2::Error::reason) {
            Some(reason) => format!(": {}", reason.description()),
            None => format!(": {source}"),
        }
    });
    format!("{e}{why}")
}

/// `request` as HTTP/2 takes it: the whole address, and no `Host`, which the address says.
fn for_http2(mut request: Request<SendBody>, url: &Url) -> Result<Request<SendBody>, ToolError> {
    let bad = |e: hyper::http::Error| connect_error(format!("{}: {e}", where_(url)));
    let host = request.headers_mut().remove(HOST);
    let path = request.uri().path_and_query().map_or("/", |p| p.as_str());
    let uri = hyper::Uri::builder()
        .scheme(url.scheme())
        .authority(host.as_ref().map_or(&b""[..], HeaderValue::as_bytes))
        .path_and_query(path)
        .build()
        .map_err(bad)?;
    *request.uri_mut() = uri;
    *request.version_mut() = Version::HTTP_2;
    Ok(request)
}

/// Signs in the connection of `sender` with NTLM and sends `request` on it: the answer, and the
/// `Authorization` that signed in. A body is held back until the API's challenge is here.
async fn sign_in(
    sender: &mut hyper::client::conn::http1::SendRequest<SendBody>,
    who: &Ntlm,
    request: Request<SendBody>,
    url: &Url,
) -> Result<(Response<Incoming>, Option<String>), ToolError> {
    let lost = |_| {
        connect_error(format!(
            "NTLM signs in one connection, and the connection to {} was closed before the last \
             message: the API or a proxy between must keep it open",
            where_(url)
        ))
    };
    let secret = |text: &str| {
        let mut value = HeaderValue::from_str(text).expect("base64");
        value.set_sensitive(true);
        value
    };
    let (mut head, whole) = request.into_parts();
    let mut first = head.clone();
    first.headers.remove(CONTENT_LENGTH);
    first
        .headers
        .insert(AUTHORIZATION, secret(&super::ntlm::negotiate()));
    let response = sender
        .send_request(Request::from_parts(first, body(Vec::new())))
        .await
        .map_err(|e| no_answer(url, &e))?;
    let signed = if response.status() == 401 {
        let offers = response.headers().get_all(WWW_AUTHENTICATE).iter();
        let answer = who
            .authorization(offers.filter_map(|v| v.to_str().ok()))
            .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e))?;
        match answer {
            Some(answer) => Some(answer),
            // Another method is wanted: the 401 says which.
            None => return Ok((response, None)),
        }
    } else if whole.is_end_stream() {
        return Ok((response, None));
    } else {
        // It asks nobody to sign in, but has not seen the body yet.
        None
    };
    let mut rest = response.into_body();
    let mut read = 0;
    while let Some(frame) = rest.frame().await {
        read += frame.map_err(lost)?.data_ref().map_or(0, Bytes::len);
        if read > MAX_CHALLENGE_BODY {
            return Err(connect_error(format!(
                "{} answered NTLM's first message with over 1 MiB",
                where_(url)
            )));
        }
    }
    if let Some(answer) = &signed {
        head.headers.insert(AUTHORIZATION, secret(answer));
    }
    sender.ready().await.map_err(lost)?;
    let response = sender
        .send_request(Request::from_parts(head, whole))
        .await
        .map_err(|e| match e.is_parse_too_large() {
            true => no_answer(url, &e),
            false => lost(e),
        })?;
    Ok((response, signed))
}

/// `raw` decompressed within [`MAX_BODY_BYTES`]: the body and whether it was cut; `None` when it
/// does not decompress (it is shown as received).
fn decompress(encoding: &str, raw: &[u8]) -> Option<(Vec<u8>, bool)> {
    use std::io::Read as _;
    let limit = MAX_BODY_BYTES as u64 + 1;
    let mut out = Vec::new();
    let read = match encoding {
        "gzip" => flate2::read::GzDecoder::new(raw)
            .take(limit)
            .read_to_end(&mut out),
        "br" => brotli_decompressor::Decompressor::new(raw, 4096)
            .take(limit)
            .read_to_end(&mut out),
        "zstd" => {
            let mut decoder = zstd::stream::read::Decoder::new(raw).ok()?;
            decoder.window_log_max(ZSTD_WINDOW_LOG).ok()?;
            decoder.take(limit).read_to_end(&mut out)
        }
        // `deflate` is zlib-wrapped by the standard, raw deflate by some servers.
        _ => flate2::read::ZlibDecoder::new(raw)
            .take(limit)
            .read_to_end(&mut out)
            .or_else(|_| {
                out.clear();
                flate2::read::DeflateDecoder::new(raw)
                    .take(limit)
                    .read_to_end(&mut out)
            }),
    };
    read.ok()?;
    let cut = out.len() > MAX_BODY_BYTES;
    out.truncate(MAX_BODY_BYTES);
    Some((out, cut))
}

/// A failure before any HTTP status, as words: refused by the policy or a hop, or unreachable.
fn transport(url: &Url, e: &(dyn std::error::Error + Send + Sync + 'static)) -> ToolError {
    if let Some(route) = crate::core::outbound::route_failure(e) {
        return route;
    }
    connect_error(format!("cannot reach {}: {e}", where_(url)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write as _;

    #[test]
    fn gzip_and_deflate_are_undone_and_garbage_is_kept() {
        let mut gz = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
        gz.write_all(b"hello").unwrap();
        assert_eq!(
            decompress("gzip", &gz.finish().unwrap()),
            Some((b"hello".to_vec(), false))
        );
        let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
        z.write_all(b"zlib").unwrap();
        assert_eq!(
            decompress("deflate", &z.finish().unwrap()),
            Some((b"zlib".to_vec(), false))
        );
        let mut d = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        d.write_all(b"raw").unwrap();
        assert_eq!(
            decompress("deflate", &d.finish().unwrap()),
            Some((b"raw".to_vec(), false))
        );
        assert_eq!(decompress("gzip", b"not gzip"), None);
    }

    #[test]
    fn brotli_and_zstd_are_undone_within_the_limits() {
        use base64::Engine as _;
        let br = |text: &str| {
            let raw = base64::engine::general_purpose::STANDARD.decode(text);
            decompress("br", &raw.unwrap())
        };
        assert_eq!(
            br("iwaAeyJzbWFsbCI6dHJ1ZX0D"),
            Some((br#"{"small":true}"#.to_vec(), false))
        );
        let zstd = |data: &[u8], window: u32| {
            let mut to = zstd::stream::write::Encoder::new(Vec::new(), 3).unwrap();
            to.window_log(window).unwrap();
            to.write_all(data).unwrap();
            decompress("zstd", &to.finish().unwrap())
        };
        assert_eq!(zstd(b"hello", 20), Some((b"hello".to_vec(), false)));
        // 40 MiB of zeros in a few bytes: cut at the limit.
        let zeros = vec![0; 40 << 20];
        let bomb = "y///P/gnAOKxQCD3/o///3/wTwDEYRGA7v0f////4J8AiMMCAN37P/7//8E/ARCHBQC693/5//+HfwIgDgsAdO//AA==";
        for out in [br(bomb), zstd(&zeros, 23)] {
            let (body, cut) = out.unwrap();
            assert_eq!((body.len(), cut), (MAX_BODY_BYTES, true));
        }
        assert_eq!(zstd(&zeros, 24), None, "a window above 8 MiB");
        assert_eq!(decompress("br", b"not brotli"), None);
        assert_eq!(decompress("zstd", b"not zstd"), None);
    }
}
