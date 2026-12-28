//! What signs a whole request (DOC-40 §3.1): AWS Signature v4, OAuth 1, Hawk, WSSE and Akamai
//! EdgeGrid. Each runs last, once the URL, headers, cookies and body are final, and again for a
//! followed redirect; the nonce and the time are the server's.
//!
//! SHA-1 is here because OAuth 1, Hawk and WSSE name it; nothing else may use it (DOC-40 §1,
//! question 7).

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use hmac::{Hmac, KeyInit, Mac};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::digest::DynDigest;
use ts_rs::TS;

use super::build::{self, Piece, Refused, Target};
use super::schemes::{AWS_QUERY, SigV4, aws_encode};
use super::send::host_header;

/// EdgeGrid hashes this much of a body unless the API's settings say otherwise.
pub const EDGE_GRID_BODY: u32 = 131_072;
const FORM: &str = "application/x-www-form-urlencoded";

fn refused(message: impl Into<String>) -> Refused {
    Refused {
        field: "request.auth.scheme".into(),
        message: message.into(),
        names: Vec::new(),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Hash {
    Md5,
    Sha1,
    Sha256,
    Sha512,
    Sha512_256,
}

impl Hash {
    fn hasher(self) -> Box<dyn DynDigest + Send> {
        match self {
            Hash::Md5 => Box::<md5::Md5>::default(),
            Hash::Sha1 => Box::<sha1::Sha1>::default(),
            Hash::Sha256 => Box::<sha2::Sha256>::default(),
            Hash::Sha512 => Box::<sha2::Sha512>::default(),
            Hash::Sha512_256 => Box::<sha2::Sha512_256>::default(),
        }
    }

    pub fn of(self, data: &[u8]) -> Vec<u8> {
        let mut hash = self.hasher();
        hash.update(data);
        hash.finalize().into_vec()
    }
}

/// The hash of `before`, the body as it goes (its bytes and its files, read from disk; at most
/// `limit` bytes of it) and `after`.
pub async fn hash_body(
    hash: Hash,
    before: Vec<u8>,
    body: Vec<Piece>,
    after: &'static [u8],
    limit: Option<u64>,
) -> Result<Vec<u8>, Refused> {
    use std::io::Read as _;
    tokio::task::spawn_blocking(move || {
        let mut hash = hash.hasher();
        hash.update(&before);
        let mut left = limit.unwrap_or(u64::MAX);
        let mut buf = vec![0; 64 * 1024];
        for piece in &body {
            let mut from: Box<dyn std::io::Read> = match piece {
                Piece::Bytes(b) => Box::new(b.as_slice()),
                Piece::File(f) => Box::new(std::fs::File::open(&f.path)?),
            };
            loop {
                let n = from.by_ref().take(left).read(&mut buf)?;
                if n == 0 {
                    break;
                }
                left -= n as u64;
                hash.update(&buf[..n]);
            }
        }
        hash.update(after);
        Ok(hash.finalize().into_vec())
    })
    .await
    .map_err(std::io::Error::other)
    .and_then(|r| r)
    .map_err(|e| Refused {
        field: "request.body".into(),
        message: format!("a file could not be read: {e}"),
        names: Vec::new(),
    })
}

/// HMAC of `data`; `hash` is one a signing method names.
pub fn mac(hash: Hash, key: &[u8], data: &[u8]) -> Vec<u8> {
    fn with<M: Mac + KeyInit>(key: &[u8], data: &[u8]) -> Vec<u8> {
        let mut mac = <M as KeyInit>::new_from_slice(key).expect("HMAC takes any key length");
        mac.update(data);
        mac.finalize().into_bytes().to_vec()
    }
    match hash {
        Hash::Sha1 => with::<Hmac<sha1::Sha1>>(key, data),
        Hash::Sha512 => with::<Hmac<sha2::Sha512>>(key, data),
        Hash::Sha256 => with::<Hmac<sha2::Sha256>>(key, data),
        Hash::Md5 | Hash::Sha512_256 => unreachable!("no signing method names it"),
    }
}

/// The request to sign, changed in place.
pub struct Whole<'a> {
    pub method: &'a str,
    pub url: &'a mut Target,
    pub headers: &'a mut Vec<(String, String)>,
    pub body: &'a mut Vec<Piece>,
}

impl Whole<'_> {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(h, _)| h.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    /// Sets the header `name`, in place of a typed one.
    fn set(&mut self, name: &str, value: String) {
        self.headers.retain(|(h, _)| !h.eq_ignore_ascii_case(name));
        self.headers.push((name.to_owned(), value));
    }
}

pub enum Signer {
    Aws(SigV4),
    OAuth1(OAuth1),
    Hawk(Hawk),
    Wsse { username: String, password: String },
    EdgeGrid(EdgeGrid),
}

impl Signer {
    /// The header that carries the credential; `no_body`: the request has none.
    pub fn header(&self, no_body: bool) -> Option<&'static str> {
        match self {
            Signer::Aws(aws) if aws.in_query => None,
            Signer::OAuth1(o) if o.place == ApiOAuth1In::Query => None,
            Signer::OAuth1(o) if o.place == ApiOAuth1In::Body && !no_body => None,
            Signer::Wsse { .. } => Some("X-WSSE"),
            _ => Some("Authorization"),
        }
    }

    /// The header a typed one of which gives way: AWS refuses one beside a signed query.
    pub fn replaces(&self, no_body: bool) -> Option<&'static str> {
        match self {
            Signer::Aws(_) => Some("Authorization"),
            _ => self.header(no_body),
        }
    }

    pub fn is_in_the_body(&self) -> bool {
        matches!(self, Signer::OAuth1(o) if o.place == ApiOAuth1In::Body)
    }

    /// The query parameters it adds.
    pub fn query(&self) -> &'static [&'static str] {
        match self {
            Signer::Aws(aws) if aws.in_query => &AWS_QUERY,
            Signer::OAuth1(o) if o.place == ApiOAuth1In::Query => &OAUTH1,
            _ => &[],
        }
    }

    /// The other headers it adds, and whether each holds a secret.
    pub fn others(&self) -> Vec<(&'static str, bool)> {
        match self {
            Signer::Aws(aws) if !aws.in_query => {
                let mut out = vec![("X-Amz-Date", false), ("X-Amz-Content-Sha256", false)];
                if aws.token.is_some() {
                    out.push(("X-Amz-Security-Token", true));
                }
                out
            }
            _ => Vec::new(),
        }
    }

    /// Signs `request`; the values to mask in what is shown.
    pub async fn sign(
        &self,
        request: &mut Whole<'_>,
        now: time::OffsetDateTime,
        nonce: &str,
    ) -> Result<Vec<String>, Refused> {
        match self {
            Signer::Aws(aws) => {
                let hash = match aws.unsigned_payload() {
                    true => "UNSIGNED-PAYLOAD".to_owned(),
                    false => {
                        let body = request.body.clone();
                        hex(&hash_body(Hash::Sha256, Vec::new(), body, b"", None).await?)
                    }
                };
                let host = host_header(&request.url.base);
                let path_query = &mut request.url.path_query;
                Ok(vec![aws.sign(
                    request.method,
                    path_query,
                    &host,
                    request.headers,
                    &hash,
                    now,
                )])
            }
            Signer::OAuth1(oauth) => oauth.sign(request, now, nonce).await,
            Signer::Hawk(hawk) => hawk.sign(request, now, nonce).await,
            Signer::Wsse { username, password } => {
                let created = stamp(now, "-", "Z");
                let digest =
                    BASE64.encode(Hash::Sha1.of(format!("{nonce}{created}{password}").as_bytes()));
                let value = format!(
                    "UsernameToken Username=\"{}\", PasswordDigest=\"{digest}\", Nonce=\"{}\", Created=\"{created}\"",
                    quote(username),
                    BASE64.encode(nonce),
                );
                request.set("X-WSSE", value.clone());
                Ok(vec![value, digest])
            }
            Signer::EdgeGrid(edge) => edge.sign(request, now, nonce).await,
        }
    }
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// `now` as `YYYY-MM-DDTHH:MM:SS`, with `dash` in the date and `zone` after.
fn stamp(now: time::OffsetDateTime, dash: &str, zone: &str) -> String {
    format!(
        "{:04}{dash}{:02}{dash}{:02}T{:02}:{:02}:{:02}{zone}",
        now.year(),
        u8::from(now.month()),
        now.day(),
        now.hour(),
        now.minute(),
        now.second()
    )
}

/// A quoted-string's contents (RFC 9110 §5.6.4).
pub fn quote(text: &str) -> String {
    text.replace('\\', "\\\\").replace('"', "\\\"")
}

/// How OAuth 1 signs (RFC 5849 §3.4, and the SHA-2 forms the three products have).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
pub enum ApiOAuth1Method {
    #[serde(rename = "HMAC-SHA1")]
    HmacSha1,
    #[serde(rename = "HMAC-SHA256")]
    HmacSha256,
    #[serde(rename = "HMAC-SHA512")]
    HmacSha512,
    #[serde(rename = "RSA-SHA1")]
    RsaSha1,
    #[serde(rename = "RSA-SHA256")]
    RsaSha256,
    #[serde(rename = "RSA-SHA512")]
    RsaSha512,
    /// Over TLS only.
    #[serde(rename = "PLAINTEXT")]
    Plaintext,
}

impl ApiOAuth1Method {
    pub fn is_rsa(self) -> bool {
        use ApiOAuth1Method as M;
        matches!(self, M::RsaSha1 | M::RsaSha256 | M::RsaSha512)
    }

    fn name(self) -> &'static str {
        use ApiOAuth1Method as M;
        match self {
            M::HmacSha1 => "HMAC-SHA1",
            M::HmacSha256 => "HMAC-SHA256",
            M::HmacSha512 => "HMAC-SHA512",
            M::RsaSha1 => "RSA-SHA1",
            M::RsaSha256 => "RSA-SHA256",
            M::RsaSha512 => "RSA-SHA512",
            M::Plaintext => "PLAINTEXT",
        }
    }

    fn hash(self) -> Hash {
        use ApiOAuth1Method as M;
        match self {
            M::HmacSha1 | M::RsaSha1 | M::Plaintext => Hash::Sha1,
            M::HmacSha256 | M::RsaSha256 => Hash::Sha256,
            M::HmacSha512 | M::RsaSha512 => Hash::Sha512,
        }
    }
}

/// Where the `oauth_` parameters go (RFC 5849 §3.5).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiOAuth1In {
    #[default]
    Header,
    Query,
    /// Of a form body; a request without a body has them in the header.
    Body,
}

pub struct OAuth1 {
    pub consumer_key: String,
    /// The consumer secret; for RSA the key, as PKCS#1 DER.
    pub secret: Vec<u8>,
    pub token: Option<String>,
    pub token_secret: Option<String>,
    pub method: ApiOAuth1Method,
    pub realm: Option<String>,
    pub place: ApiOAuth1In,
    /// `oauth_body_hash` for a body that is not a form.
    pub body_hash: bool,
}

/// The parameters OAuth 1 may set. A typed one of those it does set gives way, on the wire and
/// in what is signed; another `oauth_…` is the request's own and is signed (RFC 5849 §3.4.1.3).
const OAUTH1: [&str; 8] = [
    "oauth_consumer_key",
    "oauth_token",
    "oauth_signature_method",
    "oauth_timestamp",
    "oauth_nonce",
    "oauth_version",
    "oauth_body_hash",
    "oauth_signature",
];

fn pairs(text: &str) -> Vec<(String, String)> {
    url::form_urlencoded::parse(text.as_bytes())
        .into_owned()
        .collect()
}

fn encoded(pairs: &[(String, String)]) -> String {
    let one = |(n, v): &(String, String)| {
        format!("{}={}", aws_encode(n.as_bytes()), aws_encode(v.as_bytes()))
    };
    pairs.iter().map(one).collect::<Vec<_>>().join("&")
}

impl OAuth1 {
    async fn sign(
        &self,
        request: &mut Whole<'_>,
        now: time::OffsetDateTime,
        nonce: &str,
    ) -> Result<Vec<String>, Refused> {
        if self.method == ApiOAuth1Method::Plaintext && request.url.scheme() != "https" {
            return Err(refused(
                "OAuth 1 with PLAINTEXT sends the secrets themselves: only over https",
            ));
        }
        let media = request.header("content-type").unwrap_or_default();
        let form = match build::essence(media) == FORM && !request.body.is_empty() {
            false => None,
            true => {
                let mut bytes = Vec::new();
                for piece in request.body.iter() {
                    match piece {
                        Piece::Bytes(b) => bytes.extend_from_slice(b),
                        Piece::File(_) => {
                            return Err(refused(
                                "OAuth 1 signs a form's fields: type them, a file cannot be signed as a form",
                            ));
                        }
                    }
                }
                Some(String::from_utf8_lossy(&bytes).into_owned())
            }
        };
        let place = match (self.place, &form) {
            (ApiOAuth1In::Body, None) if request.body.is_empty() => ApiOAuth1In::Header,
            (ApiOAuth1In::Body, None) => {
                return Err(refused(
                    "OAuth 1 in the body needs a form body (application/x-www-form-urlencoded)",
                ));
            }
            (place, _) => place,
        };
        let mut ours = vec![("oauth_consumer_key", self.consumer_key.clone())];
        if let Some(token) = &self.token {
            ours.push(("oauth_token", token.clone()));
        }
        ours.push(("oauth_signature_method", self.method.name().to_owned()));
        ours.push(("oauth_timestamp", now.unix_timestamp().to_string()));
        ours.push(("oauth_nonce", nonce.to_owned()));
        ours.push(("oauth_version", "1.0".to_owned()));
        if self.body_hash && form.is_none() {
            let body = request.body.clone();
            let hash = hash_body(self.method.hash(), Vec::new(), body, b"", None).await?;
            ours.push(("oauth_body_hash", BASE64.encode(hash)));
        }
        let mut ours: Vec<(String, String)> =
            ours.into_iter().map(|(n, v)| (n.to_owned(), v)).collect();

        let names: Vec<&str> = ours
            .iter()
            .map(|(n, _)| n.as_str())
            .chain(["oauth_signature"])
            .collect();
        request.url.path_query = build::without_params(&request.url.path_query, &names);
        let form = form.map(|f| build::without_pairs(&f, &names));
        let typed = pairs(request.url.query().unwrap_or_default());
        let fields = pairs(form.as_deref().unwrap_or_default());
        let path = request.url.path();
        let base = base_string(
            request.method,
            &format!(
                "{}://{}{path}",
                request.url.scheme(),
                host_header(&request.url.base).to_ascii_lowercase()
            ),
            typed.iter().chain(&fields).chain(&ours),
        );
        let signature = self.signature(&base)?;
        ours.push(("oauth_signature".into(), signature.clone()));
        let mut hide = vec![aws_encode(signature.as_bytes()), signature];
        match place {
            ApiOAuth1In::Header => {
                let realm = self.realm.iter().map(|r| format!("realm=\"{}\"", quote(r)));
                let rest = ours.iter().map(|(n, v)| {
                    format!(
                        "{}=\"{}\"",
                        aws_encode(n.as_bytes()),
                        aws_encode(v.as_bytes())
                    )
                });
                let value = format!("OAuth {}", realm.chain(rest).collect::<Vec<_>>().join(", "));
                hide.push(value.clone());
                request.set("Authorization", value);
            }
            ApiOAuth1In::Query => {
                let mark = match request.url.query() {
                    None => '?',
                    Some(_) => '&',
                };
                request.url.path_query.push(mark);
                request.url.path_query.push_str(&encoded(&ours));
            }
            ApiOAuth1In::Body => {}
        }
        if let Some(mut form) = form {
            if place == ApiOAuth1In::Body {
                if !form.is_empty() {
                    form.push('&');
                }
                form.push_str(&encoded(&ours));
            }
            *request.body = vec![Piece::Bytes(form.into_bytes())];
        }
        Ok(hide)
    }

    fn signature(&self, base: &str) -> Result<String, Refused> {
        use rsa::pkcs1::DecodeRsaPrivateKey as _;
        use rsa::pkcs1v15::SigningKey;
        use rsa::signature::{SignatureEncoding as _, Signer as _};
        let token_secret = self.token_secret.as_deref().unwrap_or_default();
        let key = format!(
            "{}&{}",
            aws_encode(&self.secret),
            aws_encode(token_secret.as_bytes())
        );
        if self.method == ApiOAuth1Method::Plaintext {
            return Ok(key);
        }
        if !self.method.is_rsa() {
            let mac = mac(self.method.hash(), key.as_bytes(), base.as_bytes());
            return Ok(BASE64.encode(mac));
        }
        let bad = || refused("the privateKey is not an RSA key that can sign this");
        let key = rsa::PrivateKey::from_pkcs1_der(&self.secret).map_err(|_| bad())?;
        let base = base.as_bytes();
        let signed = match self.method.hash() {
            Hash::Sha1 => SigningKey::<sha1::Sha1>::new(key).try_sign(base),
            Hash::Sha256 => SigningKey::<sha2::Sha256>::new(key).try_sign(base),
            _ => SigningKey::<sha2::Sha512>::new(key).try_sign(base),
        };
        Ok(BASE64.encode(signed.map_err(|_| bad())?.to_vec()))
    }
}

/// The signature base string (RFC 5849 §3.4.1); `address` has no query and no default port.
fn base_string<'a>(
    method: &str,
    address: &str,
    params: impl Iterator<Item = &'a (String, String)>,
) -> String {
    let mut params: Vec<(String, String)> = params
        .map(|(n, v)| (aws_encode(n.as_bytes()), aws_encode(v.as_bytes())))
        .collect();
    params.sort();
    let params: Vec<String> = params.iter().map(|(n, v)| format!("{n}={v}")).collect();
    format!(
        "{}&{}&{}",
        aws_encode(method.to_ascii_uppercase().as_bytes()),
        aws_encode(address.as_bytes()),
        aws_encode(params.join("&").as_bytes())
    )
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiHawkHash {
    #[default]
    Sha256,
    Sha1,
}

/// Hawk 1 (github.com/mozilla/hawk).
pub struct Hawk {
    pub id: String,
    pub key: String,
    pub hash: ApiHawkHash,
    pub ext: Option<String>,
    pub app: Option<String>,
    pub dlg: Option<String>,
    /// The body's hash is signed too.
    pub body_hash: bool,
}

impl Hawk {
    async fn sign(
        &self,
        request: &mut Whole<'_>,
        now: time::OffsetDateTime,
        nonce: &str,
    ) -> Result<Vec<String>, Refused> {
        let hash = match self.hash {
            ApiHawkHash::Sha256 => Hash::Sha256,
            ApiHawkHash::Sha1 => Hash::Sha1,
        };
        let body_hash = match self.body_hash {
            false => String::new(),
            true => {
                let media = build::essence(request.header("content-type").unwrap_or_default());
                let before = format!("hawk.1.payload\n{media}\n").into_bytes();
                BASE64.encode(hash_body(hash, before, request.body.clone(), b"\n", None).await?)
            }
        };
        let url = &request.url;
        let ts = now.unix_timestamp();
        let ext = self.ext.as_deref().unwrap_or_default();
        let mut text = format!(
            "hawk.1.header\n{ts}\n{nonce}\n{}\n{}\n{}\n{}\n{body_hash}\n{}\n",
            request.method.to_ascii_uppercase(),
            url.path_query,
            url.base.host_str().unwrap_or_default().to_ascii_lowercase(),
            url.base.port_or_known_default().unwrap_or_default(),
            ext.replace('\\', "\\\\").replace('\n', "\\n"),
        );
        if let Some(app) = &self.app {
            let dlg = self.dlg.as_deref().unwrap_or_default();
            text.push_str(&format!("{app}\n{dlg}\n"));
        }
        let mac = BASE64.encode(mac(hash, self.key.as_bytes(), text.as_bytes()));
        let mut fields = vec![
            ("id", self.id.as_str()),
            ("nonce", nonce),
            ("hash", &body_hash),
            ("ext", ext),
            ("mac", &mac),
        ];
        if let Some(app) = &self.app {
            fields.push(("app", app));
            fields.push(("dlg", self.dlg.as_deref().unwrap_or_default()));
        }
        let mut value = format!("Hawk ts=\"{ts}\"");
        for (name, text) in fields.into_iter().filter(|(_, t)| !t.is_empty()) {
            value.push_str(&format!(", {name}=\"{}\"", quote(text)));
        }
        request.set("Authorization", value.clone());
        Ok(vec![value, mac])
    }
}

/// Akamai EdgeGrid, EG1-HMAC-SHA256 (techdocs.akamai.com/developer/docs/edgegrid).
pub struct EdgeGrid {
    pub client_token: String,
    pub client_secret: String,
    pub access_token: String,
    /// Signed in this order, when the request has them.
    pub headers: Vec<String>,
    pub max_body: u32,
}

impl EdgeGrid {
    async fn sign(
        &self,
        request: &mut Whole<'_>,
        now: time::OffsetDateTime,
        nonce: &str,
    ) -> Result<Vec<String>, Refused> {
        let timestamp = stamp(now, "", "+0000");
        let unsigned = format!(
            "EG1-HMAC-SHA256 client_token={};access_token={};timestamp={timestamp};nonce={nonce};",
            self.client_token, self.access_token
        );
        // Only a POST's body is signed, and of a long one only its start.
        let content = match request.method == "POST" && !request.body.is_empty() {
            false => String::new(),
            true => {
                let body = request.body.clone();
                let limit = Some(u64::from(self.max_body));
                BASE64.encode(hash_body(Hash::Sha256, Vec::new(), body, b"", limit).await?)
            }
        };
        let headers: Vec<String> = self
            .headers
            .iter()
            .filter_map(|name| {
                let value = request.header(name)?;
                let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
                Some(format!("{}:{value}", name.to_ascii_lowercase()))
            })
            .collect();
        let data = [
            request.method,
            request.url.scheme(),
            &host_header(&request.url.base),
            &request.url.path_query,
            &headers.join("\t"),
            &content,
            &unsigned,
        ]
        .join("\t");
        let key = BASE64.encode(mac(
            Hash::Sha256,
            self.client_secret.as_bytes(),
            timestamp.as_bytes(),
        ));
        let signature = BASE64.encode(mac(Hash::Sha256, key.as_bytes(), data.as_bytes()));
        let value = format!("{unsigned}signature={signature}");
        request.set("Authorization", value.clone());
        Ok(vec![value, signature])
    }
}

#[cfg(test)]
mod tests;
