//! The schemes an API's editors add beside the spec's (DOC-30 §3.16, OQ 66): the auth types an
//! OpenAPI document cannot declare. Their settings are target fields of the profile; their
//! secrets are parts, `environments.<id>.schemes.<name>.<part>`, mine or the API's (§3.8.4). A
//! request or folder picks one by name, as it picks a spec scheme; an extra scheme hides a spec
//! scheme of the same name.

use std::collections::{BTreeMap, BTreeSet};

use hmac::{Hmac, KeyInit, Mac};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::auth::{Applied, Place, Whose};
use super::build::{Piece, Refused};

const MAX_SCHEMES: usize = 20;
const MAX_TEXT: usize = 256;
/// A signed JWT lives 5 minutes unless the scheme says otherwise, and never more than an hour.
const DEFAULT_LIFETIME: u32 = 300;
const MAX_LIFETIME: u32 = 3600;

#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ApiExtraScheme {
    /// A JWT the server signs for every send with the part `privateKey` (an HMAC secret for
    /// HS*, a PEM key otherwise), sent as `Authorization: Bearer`.
    JwtBearer {
        name: String,
        /// `none` is not one of them.
        algorithm: Algorithm,
        #[serde(default)]
        issuer: Option<String>,
        #[serde(default)]
        subject: Option<String>,
        #[serde(default)]
        audience: Option<String>,
        #[serde(default)]
        key_id: Option<String>,
        #[serde(default)]
        lifetime_seconds: Option<u32>,
    },
    /// AWS Signature Version 4 with the parts `accessKeyId`, `secretAccessKey` and, for
    /// temporary credentials, `sessionToken`.
    AwsSigV4 {
        name: String,
        region: String,
        service: String,
    },
    /// OAuth 2 client credentials (RFC 6749 §4.4): the part `clientSecret`. The server asks for
    /// the token and keeps it in memory ([`super::tokens`]).
    Oauth2ClientCredentials(OAuth2),
    /// OAuth 2 password grant (RFC 6749 §4.3): the parts `username` and `password`, and
    /// `clientSecret` for a confidential client.
    Oauth2Password(OAuth2),
    /// HTTP Digest (RFC 7616) with the parts `username` and `password`, answered after the API's
    /// 401 challenge ([`super::digest`]).
    Digest { name: String },
}

/// The settings of an OAuth 2 scheme.
#[derive(Debug, Clone, PartialEq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OAuth2 {
    pub name: String,
    /// Checked as a base URL is, and reached the same way (DOC-30 OQ 66).
    pub token_url: String,
    pub client_id: String,
    #[serde(default)]
    pub scopes: Vec<String>,
    #[serde(default)]
    pub client_auth: ClientAuth,
}

/// How the client authenticates to the token endpoint (RFC 6749 §2.3.1).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ClientAuth {
    /// `Authorization: Basic` with the id and secret form-encoded.
    #[default]
    Basic,
    /// `client_id` and `client_secret` in the form.
    Body,
}

impl ApiExtraScheme {
    pub fn name(&self) -> &str {
        match self {
            ApiExtraScheme::JwtBearer { name, .. }
            | ApiExtraScheme::AwsSigV4 { name, .. }
            | ApiExtraScheme::Digest { name } => name,
            ApiExtraScheme::Oauth2ClientCredentials(o) | ApiExtraScheme::Oauth2Password(o) => {
                &o.name
            }
        }
    }

    /// The part whose presence decides whose credential is used.
    fn main_part(&self) -> &'static str {
        match self {
            ApiExtraScheme::JwtBearer { .. } => "privateKey",
            ApiExtraScheme::AwsSigV4 { .. } => "secretAccessKey",
            ApiExtraScheme::Oauth2ClientCredentials(_) => "clientSecret",
            ApiExtraScheme::Oauth2Password(_) | ApiExtraScheme::Digest { .. } => "password",
        }
    }
}

fn check_text(field: String, text: &str) -> Result<(), (String, String)> {
    if text.trim().is_empty()
        || text.chars().count() > MAX_TEXT
        || text.chars().any(char::is_control)
    {
        return Err((
            field,
            format!("1 to {MAX_TEXT} characters, no control characters"),
        ));
    }
    Ok(())
}

/// An AWS region or service: lowercase letters, digits and `-`.
fn is_aws_word(text: &str) -> bool {
    (1..=64).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// The rules of the list; the field is `extraSchemes.N.x`. A name has no dot, so that a secret's
/// part is never read as another scheme's name.
pub fn check(schemes: &[ApiExtraScheme]) -> Result<(), (String, String)> {
    if schemes.len() > MAX_SCHEMES {
        return Err((
            "extraSchemes".into(),
            format!("at most {MAX_SCHEMES} schemes"),
        ));
    }
    let mut names = BTreeSet::new();
    for (n, scheme) in schemes.iter().enumerate() {
        let at = |field: &str| format!("extraSchemes.{n}.{field}");
        if !crate::profiles::api_tool::is_id(scheme.name()) || !names.insert(scheme.name()) {
            return Err((
                at("name"),
                "letters, digits, - and _, once in the API".into(),
            ));
        }
        match scheme {
            ApiExtraScheme::JwtBearer {
                issuer,
                subject,
                audience,
                key_id,
                lifetime_seconds,
                ..
            } => {
                for (field, text) in [
                    ("issuer", issuer),
                    ("subject", subject),
                    ("audience", audience),
                    ("keyId", key_id),
                ] {
                    if let Some(text) = text {
                        check_text(at(field), text)?;
                    }
                }
                if lifetime_seconds.is_some_and(|s| !(1..=MAX_LIFETIME).contains(&s)) {
                    return Err((
                        at("lifetimeSeconds"),
                        format!("1 to {MAX_LIFETIME} seconds"),
                    ));
                }
            }
            ApiExtraScheme::AwsSigV4 {
                region, service, ..
            } => {
                for (field, text) in [("region", region), ("service", service)] {
                    if !is_aws_word(text) {
                        return Err((at(field), "lowercase letters, digits and -".into()));
                    }
                }
            }
            // Its settings are the API's challenge.
            ApiExtraScheme::Digest { .. } => {}
            ApiExtraScheme::Oauth2ClientCredentials(o) | ApiExtraScheme::Oauth2Password(o) => {
                if !is_token_url(&o.token_url) {
                    return Err((
                        at("tokenUrl"),
                        "an http:// or https:// address without a login or #, at most 2048 characters"
                            .into(),
                    ));
                }
                check_text(at("clientId"), &o.client_id)?;
                if o.scopes.len() > MAX_SCOPES || !o.scopes.iter().all(|s| is_scope(s)) {
                    return Err((
                        at("scopes"),
                        format!(
                            "at most {MAX_SCOPES} scopes, each 1 to 128 printable characters without spaces, \\ or \""
                        ),
                    ));
                }
            }
        }
    }
    Ok(())
}

const MAX_SCOPES: usize = 20;

/// A token endpoint's address: as a base URL's (DOC-30 OQ 66), with no fragment.
fn is_token_url(text: &str) -> bool {
    text.len() <= 2048
        && url::Url::parse(text.trim()).is_ok_and(|u| {
            matches!(u.scheme(), "http" | "https")
                && u.has_host()
                && u.username().is_empty()
                && u.password().is_none()
                && u.fragment().is_none()
        })
}

/// A scope token (RFC 6749 §3.3): `%x21 / %x23-5B / %x5D-7E`.
fn is_scope(text: &str) -> bool {
    (1..=128).contains(&text.len())
        && text
            .bytes()
            .all(|b| b == 0x21 || (0x23..=0x5b).contains(&b) || (0x5d..=0x7e).contains(&b))
}

/// The names whose settings `before` and `after` (two records' `extraSchemes`) differ in, or
/// that one of them lacks: their secrets were given for what the scheme was.
pub fn changed(before: &Value, after: &Value) -> BTreeSet<String> {
    let by_name = |list: &Value| -> BTreeMap<String, Value> {
        list.as_array()
            .into_iter()
            .flatten()
            .filter_map(|s| Some((s["name"].as_str()?.to_owned(), s.clone())))
            .collect()
    };
    let (was, now) = (by_name(before), by_name(after));
    was.keys()
        .chain(now.keys())
        .filter(|name| was.get(*name) != now.get(*name))
        .cloned()
        .collect()
}

/// What a send with an extra scheme needs once its request is whole.
pub struct Prepared {
    pub applied: Applied,
    /// Other secrets to mask: the access key id, the session token.
    pub also: Vec<String>,
    /// AWS: signed by [`SigV4::sign`] when the request is whole.
    pub sign: Option<SigV4>,
    /// OAuth 2: the token is asked for when the request is sent ([`super::tokens`]).
    pub login: Option<super::tokens::Login>,
    /// Digest: the user and password, answered after the API's 401 ([`super::digest`]).
    pub digest: Option<(String, String)>,
}

fn refused(message: String) -> Refused {
    Refused {
        field: "request.auth.scheme".into(),
        message,
    }
}

/// Prepares `scheme` with my parts (`mine`) if I set its main part, else the API's (`api`); both
/// are keyed `<scheme>.<part>`. No main part: nothing is added.
pub fn prepare(
    scheme: &ApiExtraScheme,
    mine: &BTreeMap<String, String>,
    api: &BTreeMap<String, String>,
    now: time::OffsetDateTime,
) -> Result<Prepared, Refused> {
    let name = scheme.name();
    let part_of = |from: &BTreeMap<String, String>, part: &str| {
        from.get(&format!("{name}.{part}"))
            .filter(|v| !v.is_empty())
            .cloned()
    };
    let (from, whose) = match (
        part_of(mine, scheme.main_part()),
        part_of(api, scheme.main_part()),
    ) {
        (Some(_), _) => (mine, Whose::Mine),
        (None, Some(_)) => (api, Whose::Api),
        (None, None) => {
            return Ok(Prepared {
                applied: Applied::none(Some(name.to_owned())),
                also: Vec::new(),
                sign: None,
                login: None,
                digest: None,
            });
        }
    };
    let main = part_of(from, scheme.main_part()).unwrap_or_default();
    match scheme {
        ApiExtraScheme::JwtBearer {
            algorithm,
            issuer,
            subject,
            audience,
            key_id,
            lifetime_seconds,
            ..
        } => {
            use jsonwebtoken::AlgorithmFamily as F;
            let family = algorithm.family();
            let key = match family {
                F::Hmac => EncodingKey::from_secret(main.as_bytes()).ok(),
                F::Rsa => key_der(&main, true).map(|d| EncodingKey::from_rsa_der(&d)),
                F::Ec => key_der(&main, false).map(|d| EncodingKey::from_ec_der(&d)),
                F::Ed => key_der(&main, false).map(|d| EncodingKey::from_ed_der(&d)),
            }
            .ok_or_else(|| {
                refused(format!(
                    "the privateKey of {name} is not a key for {algorithm:?}: give a PEM \"PRIVATE KEY\" (PKCS#8), or \"RSA PRIVATE KEY\" for RSA"
                ))
            })?;
            let mut header = Header::new(*algorithm);
            header.kid = key_id.clone();
            let iat = now.unix_timestamp();
            let lifetime = lifetime_seconds
                .unwrap_or(DEFAULT_LIFETIME)
                .min(MAX_LIFETIME);
            let mut claims = Map::new();
            for (claim, value) in [("iss", issuer), ("sub", subject), ("aud", audience)] {
                if let Some(value) = value {
                    claims.insert(claim.into(), json!(value));
                }
            }
            claims.insert("iat".into(), json!(iat));
            claims.insert("nbf".into(), json!(iat));
            claims.insert("exp".into(), json!(iat + i64::from(lifetime)));
            claims.insert("jti".into(), json!(crate::core::random_id()));
            let token = jsonwebtoken::encode(&header, &claims, &key)
                .map_err(|_| refused(format!("{name} could not sign with {algorithm:?}")))?;
            Ok(Prepared {
                applied: Applied {
                    scheme: Some(name.to_owned()),
                    whose,
                    place: Some((
                        Place::Header("Authorization".into()),
                        format!("Bearer {token}"),
                    )),
                    secret: Some(main),
                },
                also: Vec::new(),
                sign: None,
                login: None,
                digest: None,
            })
        }
        ApiExtraScheme::AwsSigV4 {
            region, service, ..
        } => {
            // The whole credential is one person's or the API's, never a mix.
            let key_id = part_of(from, "accessKeyId").ok_or_else(|| {
                refused(format!(
                    "{name} needs an accessKeyId beside its secretAccessKey"
                ))
            })?;
            let token = part_of(from, "sessionToken");
            let also = [Some(key_id.clone()), token.clone()]
                .into_iter()
                .flatten()
                .collect();
            Ok(Prepared {
                applied: Applied {
                    scheme: Some(name.to_owned()),
                    whose,
                    place: None,
                    secret: Some(main.clone()),
                },
                also,
                sign: Some(SigV4 {
                    region: region.clone(),
                    service: service.clone(),
                    key_id,
                    secret: main,
                    token,
                }),
                login: None,
                digest: None,
            })
        }
        ApiExtraScheme::Oauth2ClientCredentials(settings)
        | ApiExtraScheme::Oauth2Password(settings) => {
            let password = match scheme {
                ApiExtraScheme::Oauth2Password(_) => {
                    // The person (or account) who logs in is one owner's whole credential.
                    let username = part_of(from, "username").ok_or_else(|| {
                        refused(format!("{name} needs a username beside its password"))
                    })?;
                    Some((username, main.clone()))
                }
                _ => None,
            };
            // The client is the API's when the one who logs in has no secret for it.
            let client_secret = match &password {
                None => Some(main.clone()),
                Some(_) => part_of(from, "clientSecret").or_else(|| part_of(api, "clientSecret")),
            };
            let also: Vec<String> = password
                .iter()
                .flat_map(|(u, p)| [u.clone(), p.clone()])
                .chain(client_secret.clone())
                .filter(|v| *v != main)
                .collect();
            let fingerprint = {
                let mut hash = Sha256::new();
                hash.update(serde_json::to_vec(scheme).unwrap_or_default());
                for part in [Some(whose.as_str()), Some(main.as_str())]
                    .into_iter()
                    .chain([password.as_ref().map(|(u, _)| u.as_str())])
                    .chain([client_secret.as_deref()])
                {
                    hash.update([0]);
                    hash.update(part.unwrap_or_default());
                }
                hex(&hash.finalize())
            };
            Ok(Prepared {
                applied: Applied {
                    scheme: Some(name.to_owned()),
                    whose,
                    place: None,
                    secret: Some(main),
                },
                also,
                sign: None,
                login: Some(super::tokens::Login {
                    settings: settings.clone(),
                    password,
                    client_secret,
                    fingerprint,
                }),
                digest: None,
            })
        }
        ApiExtraScheme::Digest { .. } => {
            let username = part_of(from, "username")
                .ok_or_else(|| refused(format!("{name} needs a username beside its password")))?;
            Ok(Prepared {
                applied: Applied {
                    scheme: Some(name.to_owned()),
                    whose,
                    place: None,
                    secret: Some(main.clone()),
                },
                also: vec![username.clone()],
                sign: None,
                login: None,
                digest: Some((username, main)),
            })
        }
    }
}

/// The DER of the PEM key `pem`, as jsonwebtoken reads it: PKCS#8, but PKCS#1 for RSA (`rsa`).
fn key_der(pem: &str, rsa: bool) -> Option<Vec<u8>> {
    use rustls_pki_types::{PrivateKeyDer, pem::PemObject};
    match (PrivateKeyDer::from_pem_slice(pem.as_bytes()).ok()?, rsa) {
        (PrivateKeyDer::Pkcs1(key), true) => Some(key.secret_pkcs1_der().to_vec()),
        (PrivateKeyDer::Pkcs8(key), true) => pkcs8_inner(key.secret_pkcs8_der()),
        (PrivateKeyDer::Pkcs8(key), false) => Some(key.secret_pkcs8_der().to_vec()),
        _ => None,
    }
}

/// The key inside a PKCS#8 one (RFC 5208): `SEQUENCE { INTEGER, SEQUENCE, OCTET STRING key }`.
/// Its contents are checked by the signer that reads them.
fn pkcs8_inner(der: &[u8]) -> Option<Vec<u8>> {
    /// A DER item: its tag, its contents and what follows it.
    fn item(d: &[u8]) -> Option<(u8, &[u8], &[u8])> {
        let (&tag, d) = d.split_first()?;
        let (&len, mut d) = d.split_first()?;
        let len = if len < 0x80 {
            usize::from(len)
        } else {
            let n = usize::from(len & 0x7f);
            if n == 0 || n > 4 || d.len() < n {
                return None;
            }
            let l = d[..n].iter().fold(0usize, |a, &b| a << 8 | usize::from(b));
            d = &d[n..];
            l
        };
        (d.len() >= len).then(|| (tag, &d[..len], &d[len..]))
    }
    let (0x30, body, _) = item(der)? else {
        return None;
    };
    let (0x02, _, rest) = item(body)? else {
        return None;
    };
    let (0x30, _, rest) = item(rest)? else {
        return None;
    };
    let (0x04, key, _) = item(rest)? else {
        return None;
    };
    Some(key.to_vec())
}

/// The query as AWS signs it: each name and value decoded (`+` is a space), encoded again by
/// [`aws_encode`], sorted.
fn canonical_query(query: &str) -> String {
    let mut pairs: Vec<(String, String)> = url::form_urlencoded::parse(query.as_bytes())
        .map(|(k, v)| (aws_encode(k.as_bytes()), aws_encode(v.as_bytes())))
        .collect();
    pairs.sort();
    pairs
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("&")
}

/// An AWS Signature Version 4 to add once the request is whole.
pub struct SigV4 {
    region: String,
    service: String,
    key_id: String,
    secret: String,
    pub token: Option<String>,
}

/// Headers a proxy or the client may change on the way: not signed (as AWS's own SDKs do).
const UNSIGNED: [&str; 4] = ["user-agent", "expect", "x-amzn-trace-id", "authorization"];

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac =
        <Hmac<Sha256> as KeyInit>::new_from_slice(key).expect("HMAC takes any key length");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

/// RFC 3986 encoding as AWS defines it: all but `A-Z a-z 0-9 - _ . ~`.
fn aws_encode(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        if b.is_ascii_alphanumeric() || b"-_.~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn percent_decode(text: &str) -> Vec<u8> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes
            .get(i + 1..i + 3)
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(b)) => {
                out.push(b);
                i += 3;
            }
            (b, _) => {
                out.push(b);
                i += 1;
            }
        }
    }
    out
}

/// The SHA-256 of the body as it goes: its bytes and its files, read from disk.
pub async fn payload_hash(body: Vec<Piece>) -> std::io::Result<String> {
    tokio::task::spawn_blocking(move || {
        let mut hash = Sha256::new();
        for piece in &body {
            match piece {
                Piece::Bytes(b) => hash.update(b),
                Piece::File(f) => {
                    use std::io::Read as _;
                    let mut file = std::fs::File::open(&f.path)?;
                    let mut buf = vec![0; 64 * 1024];
                    loop {
                        match file.read(&mut buf)? {
                            0 => break,
                            n => hash.update(&buf[..n]),
                        }
                    }
                }
            }
        }
        Ok(hex(&hash.finalize()))
    })
    .await
    .map_err(std::io::Error::other)?
}

impl SigV4 {
    /// Signs `method` `path_query` to `host` with `headers` and the body's hash, and changes
    /// them to what is signed: the query written as AWS writes it (`%20`, not `+`; sorted), and
    /// `x-amz-date`, `x-amz-content-sha256`, the session token and `Authorization` set, a typed
    /// one of them replaced. Returns the `Authorization` value.
    pub fn sign(
        &self,
        method: &str,
        path_query: &mut String,
        host: &str,
        headers: &mut Vec<(String, String)>,
        payload_hash: &str,
        now: time::OffsetDateTime,
    ) -> String {
        let date = format!(
            "{:04}{:02}{:02}",
            now.year(),
            u8::from(now.month()),
            now.day()
        );
        let amz_date = format!(
            "{date}T{:02}{:02}{:02}Z",
            now.hour(),
            now.minute(),
            now.second()
        );
        let ours = [
            "authorization",
            "x-amz-date",
            "x-amz-content-sha256",
            "x-amz-security-token",
        ];
        headers.retain(|(h, _)| !ours.contains(&h.to_ascii_lowercase().as_str()));
        if let Some((path, query)) = path_query.split_once('?') {
            let query = canonical_query(query);
            *path_query = match query.as_str() {
                "" => path.to_owned(),
                _ => format!("{path}?{query}"),
            };
        }
        headers.push(("X-Amz-Date".into(), amz_date.clone()));
        headers.push(("X-Amz-Content-Sha256".into(), payload_hash.to_owned()));
        if let Some(token) = &self.token {
            headers.push(("X-Amz-Security-Token".into(), token.clone()));
        }
        let authorization = self.authorization(
            method,
            path_query,
            host,
            headers,
            payload_hash,
            &date,
            &amz_date,
        );
        headers.push(("Authorization".into(), authorization.clone()));
        authorization
    }

    #[allow(clippy::too_many_arguments, reason = "the parts of one signature")]
    fn authorization(
        &self,
        method: &str,
        path_query: &str,
        host: &str,
        headers: &[(String, String)],
        payload_hash: &str,
        date: &str,
        amz_date: &str,
    ) -> String {
        let (path, query) = path_query.split_once('?').unwrap_or((path_query, ""));
        // S3 signs the path once encoded, every other service the path as sent encoded again.
        let canonical_uri = match path {
            "" => "/".to_owned(),
            path => path
                .split('/')
                .map(|segment| match self.service.as_str() {
                    "s3" => aws_encode(&percent_decode(segment)),
                    _ => aws_encode(segment.as_bytes()),
                })
                .collect::<Vec<_>>()
                .join("/"),
        };
        let canonical_query = canonical_query(query);
        let mut signed: BTreeMap<String, Vec<String>> = BTreeMap::new();
        signed.insert("host".into(), vec![host.to_owned()]);
        for (name, value) in headers {
            let name = name.to_ascii_lowercase();
            if name == "host" || UNSIGNED.contains(&name.as_str()) {
                continue;
            }
            let value = value.split_whitespace().collect::<Vec<_>>().join(" ");
            signed.entry(name).or_default().push(value);
        }
        let canonical_headers: String = signed
            .iter()
            .map(|(k, v)| format!("{k}:{}\n", v.join(",")))
            .collect();
        let signed_headers = signed.keys().cloned().collect::<Vec<_>>().join(";");
        let canonical_request = format!(
            "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );
        let scope = format!("{date}/{}/{}/aws4_request", self.region, self.service);
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            hex(&Sha256::digest(canonical_request.as_bytes()))
        );
        let key = [
            self.region.as_bytes(),
            self.service.as_bytes(),
            b"aws4_request",
        ]
        .into_iter()
        .fold(
            hmac(format!("AWS4{}", self.secret).as_bytes(), date.as_bytes()),
            |key, part| hmac(&key, part),
        );
        let signature = hex(&hmac(&key, string_to_sign.as_bytes()));
        format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.key_id
        )
    }
}

#[cfg(test)]
mod tests;
