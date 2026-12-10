//! One exchange of a send (DOC-30 §3.8.2, §3.8.5, §3.16 Timeline): a new connection through the
//! API's Reached from line and the outbound policy ([`Connector`]), TLS verified by
//! [`crate::core::tls::client_config`], HTTP/1.1, and the response read within its limits. Each
//! step is timed for the timeline; nothing is pooled, so a cancelled call drops its connection.

use std::sync::Arc;
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::combinators::UnsyncBoxBody;
use http_body_util::{BodyExt as _, Full, StreamBody};
use hyper::Request;
use hyper::body::Frame;
use hyper_util::rt::TokioIo;
use rustls::ClientConfig;
use rustls::pki_types::ServerName;
use sha2::{Digest as _, Sha256};
use tower_service::Service as _;
use url::Url;

use super::TOOL;
use super::build::Piece;
use crate::core::outbound::{Conn, Connector};
use crate::core::{ToolError, ToolErrorKind};

/// Response headers at most (§3.8.5).
pub const MAX_HEADERS_BYTES: usize = 256 * 1024;
/// Response body at most; past it the read stops and the response is marked cut.
pub const MAX_BODY_BYTES: usize = 32 * 1024 * 1024;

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
    pub status: u16,
    pub reason: String,
    pub headers: Vec<(String, String)>,
    /// The body as received (after gzip or deflate are undone, within the limit).
    pub body: Vec<u8>,
    /// Bytes read from the wire.
    pub bytes_in: u64,
    pub cut: bool,
    /// `gzip` or `deflate` when the body was decompressed.
    pub decoded: Option<String>,
    pub connect_ms: u64,
    pub tls_ms: Option<u64>,
    pub first_byte_ms: u64,
    pub total_ms: u64,
    pub tls: Option<TlsFacts>,
}

fn ms(since: Instant) -> u64 {
    u64::try_from(since.elapsed().as_millis()).unwrap_or(u64::MAX)
}

fn connect_error(message: impl Into<String>) -> ToolError {
    ToolError::new(ToolErrorKind::Connect, TOOL, message)
}

/// `scheme://host:port/path` of `url`, for messages (no query: it may carry a key).
pub fn where_(url: &Url) -> String {
    format!("{}{}", url.origin().ascii_serialization(), url.path())
}

trait Stream: tokio::io::AsyncRead + tokio::io::AsyncWrite + Send + Unpin {}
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

/// Sends `request` to `url` and reads the answer, all within `deadline`.
pub async fn exchange(
    mut connector: Connector,
    tls: Option<Arc<ClientConfig>>,
    url: &Url,
    request: Request<SendBody>,
    deadline: Duration,
) -> Result<Exchange, ToolError> {
    let started = Instant::now();
    let work = async {
        let uri: hyper::Uri = url
            .as_str()
            .parse()
            .map_err(|_| connect_error(format!("{} is not an address", where_(url))))?;
        let tcp: Conn = connector
            .call(uri)
            .await
            .map_err(|e| transport(url, e.as_ref()))?
            .into_inner();
        let mut out = Exchange {
            connect_ms: ms(started),
            ..Exchange::default()
        };
        let stream: Box<dyn Stream> = match (url.scheme(), tls) {
            ("https", Some(config)) => {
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
                out.tls_ms = Some(ms(at));
                let (_, session) = stream.get_ref();
                let certs = session.peer_certificates().unwrap_or_default();
                out.tls = Some(TlsFacts {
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
                });
                Box::new(stream)
            }
            ("https", None) => return Err(connect_error("https needs TLS options")),
            _ => Box::new(tcp),
        };
        let (mut sender, conn) = hyper::client::conn::http1::Builder::new()
            .max_buf_size(MAX_HEADERS_BYTES)
            .handshake(TokioIo::new(stream))
            .await
            .map_err(|e| connect_error(format!("{}: {e}", where_(url))))?;
        tokio::spawn(async move {
            let _ = conn.await;
        });
        let response = sender.send_request(request).await.map_err(|e| {
            if e.is_parse_too_large() {
                ToolError::new(
                    ToolErrorKind::Remote,
                    TOOL,
                    format!(
                        "{} answered headers over {} KiB",
                        where_(url),
                        MAX_HEADERS_BYTES / 1024
                    ),
                )
            } else {
                connect_error(format!("{} did not answer: {e}", where_(url)))
            }
        })?;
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
        let encoding = response
            .headers()
            .get(hyper::header::CONTENT_ENCODING)
            .and_then(|v| v.to_str().ok())
            .map(|v| v.trim().to_ascii_lowercase());
        let mut body = response.into_body();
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
            Some(e @ ("gzip" | "deflate")) if !out.cut => match decompress(e, &raw) {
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
}
