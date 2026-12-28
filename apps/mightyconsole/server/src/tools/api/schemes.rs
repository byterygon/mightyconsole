//! The schemes an API's editors add beside the spec's (DOC-30 §3.16, OQ 66): the auth types an
//! OpenAPI document cannot declare. Their settings are target fields of the profile; their
//! secrets are parts, `environments.<id>.schemes.<name>.<part>`, mine or the API's (§3.8.4). A
//! request or folder picks one by name, as it picks a spec scheme; an extra scheme hides a spec
//! scheme of the same name.
//!
//! A person may add their own too ([`super::mine_schemes`], DOC-40 §1, question 1), of the types
//! that only add to or sign the request ([`ApiExtraScheme::calls_elsewhere`]).

use std::collections::{BTreeMap, BTreeSet};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD};
use jsonwebtoken::{Algorithm, EncodingKey};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use ts_rs::TS;

use super::auth::{Applied, Place, Whose};
use super::build::{self, Refused};
use super::signing::{
    ApiHawkHash, ApiOAuth1In, ApiOAuth1Method, EDGE_GRID_BODY, EdgeGrid, Hash, Hawk, OAuth1,
    Signer, hex, mac,
};
use super::tokens::{How, Login};
use super::variables::Variables;

pub const MAX_SCHEMES: usize = 20;
const MAX_TEXT: usize = 256;
/// A signed JWT lives 5 minutes unless the scheme says otherwise, and never more than an hour.
const DEFAULT_LIFETIME: u32 = 300;
const MAX_LIFETIME: u32 = 3600;
/// A JWT's own claims and headers together (DOC-40 §8).
const MAX_JWT_BYTES: usize = 16 * 1024;
/// The claims the server sets for every send.
const SERVER_CLAIMS: [&str; 4] = ["iat", "nbf", "exp", "jti"];
const MAX_SIGNED_HEADERS: usize = 20;
/// How long a signature in an AWS query is good for.
const AWS_QUERY_SECONDS: u32 = 300;

fn is_default<T: Default + PartialEq>(value: &T) -> bool {
    *value == T::default()
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, TS, JsonSchema)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum ApiExtraScheme {
    /// The part `username` and, unless it is empty, `password`.
    Basic {
        name: String,
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<ApiBasicEncoding>")]
        encoding: ApiBasicEncoding,
    },
    /// The part `token`.
    Bearer {
        name: String,
        /// Before the token: `Bearer` when not given, nothing when empty.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        prefix: Option<String>,
    },
    /// The part `value`, sent as the header, query parameter or cookie `key`.
    ApiKey {
        name: String,
        key: String,
        #[serde(rename = "in")]
        place: ApiKeyIn,
    },
    /// A JWT the server signs for every send with the part `privateKey` (an HMAC secret for
    /// HS*, a PEM key otherwise), sent as `Authorization: Bearer`.
    JwtBearer {
        name: String,
        /// `none` is not one of them.
        #[ts(type = "string")]
        #[schemars(with = "String")]
        algorithm: Algorithm,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        issuer: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        subject: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        audience: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        key_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        lifetime_seconds: Option<u32>,
        /// More claims; one named here goes before the setting of the same claim.
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<Map<String, Value>>")]
        claims: Map<String, Value>,
        /// More headers of the token.
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<Map<String, Value>>")]
        headers: Map<String, Value>,
        /// As a Bearer token's.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        prefix: Option<String>,
        /// The query parameter that carries the token, in place of the header.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        query_param: Option<String>,
    },
    /// Atlassian ASAP: a JWT with an issuer, an audience and a key id, signed with the part
    /// `privateKey`, a PEM key.
    Asap {
        name: String,
        #[ts(type = "string")]
        #[schemars(with = "String")]
        algorithm: Algorithm,
        issuer: String,
        audience: String,
        key_id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        subject: Option<String>,
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<Map<String, Value>>")]
        claims: Map<String, Value>,
    },
    /// AWS Signature Version 4 with the parts `accessKeyId`, `secretAccessKey` and, for
    /// temporary credentials, `sessionToken`.
    AwsSigV4 {
        name: String,
        region: String,
        service: String,
        /// Signed in the query (a presigned address), not in headers.
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<bool>")]
        in_query: bool,
    },
    /// OAuth 1 (RFC 5849) with the part `consumerSecret`, or `privateKey` for RSA, and, once the
    /// person has them, `token` and `tokenSecret`.
    Oauth1 {
        name: String,
        consumer_key: String,
        method: ApiOAuth1Method,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        realm: Option<String>,
        #[serde(rename = "in", default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<ApiOAuth1In>")]
        place: ApiOAuth1In,
        /// The hash of a body that is not a form is signed too.
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<bool>")]
        body_hash: bool,
    },
    /// Hawk with the part `key`.
    Hawk {
        name: String,
        id: String,
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<ApiHawkHash>")]
        algorithm: ApiHawkHash,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        ext: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        app: Option<String>,
        /// With `app` only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        dlg: Option<String>,
        /// The body's hash is signed too.
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<bool>")]
        body_hash: bool,
    },
    /// WSSE's `X-WSSE` header with a password digest: the parts `username` and `password`.
    Wsse { name: String },
    /// Akamai EdgeGrid with the parts `clientSecret`, `clientToken` and `accessToken`.
    EdgeGrid {
        name: String,
        /// Headers that are signed too, in this order.
        #[serde(default, skip_serializing_if = "is_default")]
        #[ts(optional, as = "Option<Vec<String>>")]
        headers: Vec<String>,
        /// How much of a POST's body is signed; 128 KiB when not given.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        max_body: Option<u32>,
    },
    /// OAuth 2 client credentials (RFC 6749 §4.4): the part `clientSecret`. The server asks for
    /// the token and keeps it in memory ([`super::tokens`]).
    Oauth2ClientCredentials(OAuth2),
    /// OAuth 2 password grant (RFC 6749 §4.3): the parts `username` and `password`, and
    /// `clientSecret` for a confidential client.
    Oauth2Password(OAuth2),
    /// OAuth 2 authorization code with PKCE (DOC-40 §3.2): the person signs in at the provider in a
    /// browser window ([`super::sign_in`]). The part `clientSecret` for a confidential client.
    Oauth2AuthorizationCode(OAuth2),
    /// OAuth 2 device code (RFC 8628): the person types a code on another device. The part
    /// `clientSecret` for a confidential client.
    Oauth2DeviceCode(OAuth2),
    /// HTTP Digest (RFC 7616) with the parts `username` and `password`, answered after the API's
    /// 401 challenge ([`super::digest`]).
    Digest { name: String },
    /// NTLM version 2 (DOC-40 §3.3) with the parts `username` (`user`, `DOMAIN\user` or
    /// `user@domain`) and `password`: signs in one HTTP/1.1 connection ([`super::ntlm`]).
    Ntlm {
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        domain: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional = nullable)]
        workstation: Option<String>,
    },
}

/// How a Basic credential's characters become bytes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiBasicEncoding {
    #[default]
    Utf8,
    /// ISO-8859-1.
    Latin1,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiKeyIn {
    Header,
    Query,
    Cookie,
}

/// The settings of an OAuth 2 scheme.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(rename = "ApiOAuth2")]
pub struct OAuth2 {
    pub name: String,
    /// Checked as a base URL is, and reached the same way (DOC-30 OQ 66).
    pub token_url: String,
    pub client_id: String,
    #[serde(default, skip_serializing_if = "is_default")]
    #[ts(optional, as = "Option<Vec<String>>")]
    pub scopes: Vec<String>,
    #[serde(default, skip_serializing_if = "is_default")]
    #[ts(optional, as = "Option<ClientAuth>")]
    pub client_auth: ClientAuth,
    /// Authorization code: the provider's sign-in page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub authorization_url: Option<String>,
    /// Device code: where a code is asked for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub device_url: Option<String>,
    /// Authorization code: what the provider's `iss` must be (RFC 9207). Without it, an `iss` must
    /// have the sign-in page's origin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub issuer: Option<String>,
    /// Where a token is refreshed; the token address when not given.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub refresh_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub audience: Option<String>,
    /// RFC 8707.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub resource: Option<String>,
    /// More parameters of the requests to the provider.
    #[serde(default, skip_serializing_if = "is_default")]
    #[ts(optional, as = "Option<Vec<OAuth2Param>>")]
    pub extra: Vec<OAuth2Param>,
    /// As a Bearer token's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub prefix: Option<String>,
    /// The query parameter that carries the token, in place of the header.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional = nullable)]
    pub query_param: Option<String>,
    /// The ID token is sent, not the access token.
    #[serde(default, skip_serializing_if = "is_default")]
    #[ts(optional, as = "Option<bool>")]
    pub use_id_token: bool,
}

/// One more parameter of a request to the provider.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(rename = "ApiOAuth2Param")]
pub struct OAuth2Param {
    #[serde(rename = "in")]
    pub place: OAuth2ParamIn,
    pub name: String,
    /// Not a secret, and empty when `secret` is on.
    #[serde(default, skip_serializing_if = "is_default")]
    #[ts(optional, as = "Option<String>")]
    pub value: String,
    /// The value is the scheme's part `extra.<name>`. Never in the sign-in address: the browser
    /// shows that one.
    #[serde(default, skip_serializing_if = "is_default")]
    #[ts(optional, as = "Option<bool>")]
    pub secret: bool,
}

/// Which request a parameter is added to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "ApiOAuth2ParamIn")]
pub enum OAuth2ParamIn {
    /// The sign-in page's address, or the request for a device code.
    SignIn,
    Token,
    Refresh,
}

/// How the client authenticates to the token endpoint (RFC 6749 §2.3.1).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
#[ts(rename = "ApiOAuth2ClientAuth")]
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
            ApiExtraScheme::Basic { name, .. }
            | ApiExtraScheme::Bearer { name, .. }
            | ApiExtraScheme::ApiKey { name, .. }
            | ApiExtraScheme::JwtBearer { name, .. }
            | ApiExtraScheme::Asap { name, .. }
            | ApiExtraScheme::AwsSigV4 { name, .. }
            | ApiExtraScheme::Oauth1 { name, .. }
            | ApiExtraScheme::Hawk { name, .. }
            | ApiExtraScheme::Wsse { name }
            | ApiExtraScheme::EdgeGrid { name, .. }
            | ApiExtraScheme::Ntlm { name, .. }
            | ApiExtraScheme::Digest { name } => name,
            ApiExtraScheme::Oauth2ClientCredentials(o)
            | ApiExtraScheme::Oauth2Password(o)
            | ApiExtraScheme::Oauth2AuthorizationCode(o)
            | ApiExtraScheme::Oauth2DeviceCode(o) => &o.name,
        }
    }

    /// The part whose presence decides whose credential is used.
    pub(super) fn main_part(&self) -> &'static str {
        match self {
            // An empty password is a credential too; an empty user name is not.
            ApiExtraScheme::Basic { .. } => "username",
            ApiExtraScheme::Bearer { .. } => "token",
            ApiExtraScheme::ApiKey { .. } => "value",
            ApiExtraScheme::JwtBearer { .. } | ApiExtraScheme::Asap { .. } => "privateKey",
            ApiExtraScheme::AwsSigV4 { .. } => "secretAccessKey",
            ApiExtraScheme::Oauth1 { method, .. } if method.is_rsa() => "privateKey",
            ApiExtraScheme::Oauth1 { .. } => "consumerSecret",
            ApiExtraScheme::Hawk { .. } => "key",
            ApiExtraScheme::Oauth2ClientCredentials(_)
            | ApiExtraScheme::Oauth2AuthorizationCode(_)
            | ApiExtraScheme::Oauth2DeviceCode(_)
            | ApiExtraScheme::EdgeGrid { .. } => "clientSecret",
            ApiExtraScheme::Oauth2Password(_)
            | ApiExtraScheme::Digest { .. }
            | ApiExtraScheme::Ntlm { .. }
            | ApiExtraScheme::Wsse { .. } => "password",
        }
    }

    /// Whether the server asks another address for the credential: only the API's editors add
    /// such a scheme (DOC-40 §1, question 1).
    pub fn calls_elsewhere(&self) -> bool {
        self.oauth2().is_some()
    }

    /// Its method, as the audit names it: the `type`.
    pub fn kind(&self) -> String {
        let value = serde_json::to_value(self).unwrap_or_default();
        value["type"].as_str().unwrap_or_default().to_owned()
    }

    pub fn oauth2(&self) -> Option<&OAuth2> {
        match self {
            ApiExtraScheme::Oauth2ClientCredentials(o)
            | ApiExtraScheme::Oauth2Password(o)
            | ApiExtraScheme::Oauth2AuthorizationCode(o)
            | ApiExtraScheme::Oauth2DeviceCode(o) => Some(o),
            _ => None,
        }
    }

    /// The scheme with the `{{variables}}` of its text settings filled in (DOC-40 §3.1); its name
    /// and an identity provider's address are never one. `shared`: the API's editors wrote it, so
    /// one that names a secret variable of the person's is refused (DOC-40 §1, question 9).
    pub fn filled(&self, vars: &mut Variables, shared: bool) -> Result<ApiExtraScheme, Refused> {
        fn fill(value: &mut Value, vars: &mut Variables, shared: bool) -> Result<(), String> {
            match value {
                Value::String(text) => {
                    if let Some(name) = shared.then(|| vars.secret_in(text)).flatten() {
                        return Err(name);
                    }
                    *text = vars.resolve(text);
                }
                Value::Array(all) => {
                    for v in all {
                        fill(v, vars, shared)?;
                    }
                }
                Value::Object(all) => {
                    for (_, v) in all.iter_mut() {
                        fill(v, vars, shared)?;
                    }
                }
                _ => {}
            }
            Ok(())
        }
        let name = self.name();
        let bad = |e: serde_json::Error| refused(format!("{name}: {e}"));
        let mut value = serde_json::to_value(self).map_err(bad)?;
        for (field, v) in value.as_object_mut().into_iter().flatten() {
            if ["type", "name"].contains(&field.as_str()) || PROVIDER.contains(&field.as_str()) {
                continue;
            }
            // The name of a header, parameter or cookie: shown as it is, so it holds no secret.
            let is_name = match self {
                ApiExtraScheme::EdgeGrid { .. } => field == "headers",
                _ => field == "key" || field == "queryParam",
            };
            fill(v, vars, shared || is_name).map_err(|secret| {
                refused(match shared {
                    true => format!(
                        "{name} is the API's and names {{{{{secret}}}}}, a secret variable of yours: it is not sent"
                    ),
                    false => format!(
                        "{name}, {field}: {{{{{secret}}}}} is a secret variable, and a name is shown"
                    ),
                })
            })?;
        }
        let filled: ApiExtraScheme = serde_json::from_value(value).map_err(bad)?;
        check_one(&filled, true)
            .map_err(|(field, message)| refused(format!("{name}, {field}: {message}")))?;
        Ok(filled)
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
        if !names.insert(scheme.name()) {
            return Err((
                at("name"),
                "letters, digits, - and _, once in the API".into(),
            ));
        }
        check_one(scheme, false).map_err(|(field, message)| (at(field), message))?;
    }
    Ok(())
}

/// The rules of one scheme: the field and why. `filled`: its variables have their values; until
/// then a setting that holds one is checked only as text.
pub fn check_one(scheme: &ApiExtraScheme, filled: bool) -> Result<(), (&'static str, String)> {
    let text = |field: &'static str, text: &str| {
        check_text(field.to_owned(), text).map_err(|(_, message)| (field, message))
    };
    let optional = |field: &'static str, value: &Option<String>| match value {
        Some(value) => text(field, value),
        None => Ok(()),
    };
    let open = |text: &str| !filled && super::variables::names(text).next().is_some();
    let prefix = |value: &Option<String>| match value.as_deref() {
        None | Some("") => Ok(()),
        Some(value) => text("prefix", value),
    };
    // What the token holds, and the claims and headers the server sets itself.
    let token = |claims: &Map<String, Value>, headers: &Map<String, Value>| {
        if let Some(name) = SERVER_CLAIMS.iter().find(|c| claims.contains_key(**c)) {
            return Err(("claims", format!("{name} is set by the server")));
        }
        if let Some(name) = ["alg", "kid"].iter().find(|h| headers.contains_key(**h)) {
            return Err(("headers", format!("{name} has its own setting")));
        }
        let bytes = json!([claims, headers]).to_string().len();
        if bytes > MAX_JWT_BYTES {
            let message = format!("claims and headers together: at most {MAX_JWT_BYTES} bytes");
            return Err(("claims", message));
        }
        Ok(())
    };
    let named = |field: &'static str, name: &str, place: ApiKeyIn| {
        text(field, name)?;
        if open(name) {
            return Ok(());
        }
        match place {
            ApiKeyIn::Header => {
                build::check_header_name(field, name).map_err(|e| (field, e.message))
            }
            ApiKeyIn::Cookie if name.contains([';', '=', ' ']) => {
                Err((field, "a cookie's name has no ; = or space".to_owned()))
            }
            _ => Ok(()),
        }
    };
    if !crate::profiles::api_tool::is_id(scheme.name()) {
        return Err(("name", "letters, digits, - and _, once in the API".into()));
    }
    match scheme {
        ApiExtraScheme::Basic { .. } | ApiExtraScheme::Wsse { .. } => {}
        // Its settings are the API's challenge.
        ApiExtraScheme::Digest { .. } => {}
        ApiExtraScheme::Ntlm {
            domain,
            workstation,
            ..
        } => {
            optional("domain", domain)?;
            optional("workstation", workstation)?;
        }
        ApiExtraScheme::Bearer { prefix: p, .. } => prefix(p)?,
        ApiExtraScheme::ApiKey { key, place, .. } => named("key", key, *place)?,
        ApiExtraScheme::JwtBearer {
            issuer,
            subject,
            audience,
            key_id,
            lifetime_seconds,
            claims,
            headers,
            prefix: p,
            query_param,
            ..
        } => {
            optional("issuer", issuer)?;
            optional("subject", subject)?;
            optional("audience", audience)?;
            optional("keyId", key_id)?;
            if lifetime_seconds.is_some_and(|s| !(1..=MAX_LIFETIME).contains(&s)) {
                return Err(("lifetimeSeconds", format!("1 to {MAX_LIFETIME} seconds")));
            }
            token(claims, headers)?;
            prefix(p)?;
            if let Some(name) = query_param {
                named("queryParam", name, ApiKeyIn::Query)?;
            }
        }
        ApiExtraScheme::Asap {
            algorithm,
            issuer,
            audience,
            key_id,
            subject,
            claims,
            ..
        } => {
            if algorithm.family() == jsonwebtoken::AlgorithmFamily::Hmac {
                return Err(("algorithm", "ASAP signs with a key pair, not HS*".into()));
            }
            text("issuer", issuer)?;
            text("audience", audience)?;
            text("keyId", key_id)?;
            optional("subject", subject)?;
            token(claims, &Map::new())?;
        }
        ApiExtraScheme::AwsSigV4 {
            region, service, ..
        } => {
            for (field, value) in [("region", region), ("service", service)] {
                if !open(value) && !is_aws_word(value) {
                    return Err((field, "lowercase letters, digits and -".into()));
                }
            }
        }
        ApiExtraScheme::Oauth1 {
            consumer_key,
            realm,
            ..
        } => {
            text("consumerKey", consumer_key)?;
            optional("realm", realm)?;
        }
        ApiExtraScheme::Hawk {
            id, ext, app, dlg, ..
        } => {
            text("id", id)?;
            optional("ext", ext)?;
            optional("app", app)?;
            optional("dlg", dlg)?;
            if dlg.is_some() && app.is_none() {
                return Err(("dlg", "needs an app beside it".into()));
            }
        }
        ApiExtraScheme::EdgeGrid {
            headers, max_body, ..
        } => {
            if headers.len() > MAX_SIGNED_HEADERS {
                return Err(("headers", format!("at most {MAX_SIGNED_HEADERS}")));
            }
            for name in headers {
                named("headers", name, ApiKeyIn::Header)?;
            }
            if max_body.is_some_and(|b| b == 0 || b as usize > build::MAX_BODY) {
                return Err(("maxBody", format!("1 to {} bytes", build::MAX_BODY)));
            }
        }
        ApiExtraScheme::Oauth2ClientCredentials(o)
        | ApiExtraScheme::Oauth2Password(o)
        | ApiExtraScheme::Oauth2AuthorizationCode(o)
        | ApiExtraScheme::Oauth2DeviceCode(o) => {
            let in_browser = matches!(scheme, ApiExtraScheme::Oauth2AuthorizationCode(_));
            let on_device = matches!(scheme, ApiExtraScheme::Oauth2DeviceCode(_));
            for (field, url, needed, taken) in [
                ("tokenUrl", Some(&o.token_url), true, true),
                ("refreshUrl", o.refresh_url.as_ref(), false, true),
                (
                    "authorizationUrl",
                    o.authorization_url.as_ref(),
                    in_browser,
                    in_browser,
                ),
                ("deviceUrl", o.device_url.as_ref(), on_device, on_device),
            ] {
                let fine = match url {
                    None => !needed,
                    Some(url) => taken && is_token_url(url),
                };
                if !fine {
                    return Err((
                        field,
                        match taken {
                            true => "an http:// or https:// address without a login or #, at most 2048 characters",
                            false => "this grant does not use it",
                        }
                        .into(),
                    ));
                }
            }
            if let Some(url) = &o.authorization_url
                && let Ok(url) = url::Url::parse(url.trim())
                && let Some((name, _)) = url.query_pairs().find(|(n, _)| is_flows(n))
            {
                return Err(("authorizationUrl", format!("{name} is set by the server")));
            }
            text("clientId", &o.client_id)?;
            optional("issuer", &o.issuer)?;
            optional("audience", &o.audience)?;
            optional("resource", &o.resource)?;
            prefix(&o.prefix)?;
            if let Some(name) = &o.query_param {
                named("queryParam", name, ApiKeyIn::Query)?;
            }
            check_extra(&o.extra).map_err(|message| ("extra", message))?;
            if o.scopes.len() > MAX_SCOPES || !o.scopes.iter().all(|s| is_scope(s)) {
                return Err((
                    "scopes",
                    format!(
                        "at most {MAX_SCOPES} scopes, each 1 to 128 printable characters without spaces, \\ or \""
                    ),
                ));
            }
        }
    }
    Ok(())
}

const MAX_SCOPES: usize = 20;
/// More parameters of the requests to a provider, and one's value (DOC-40 §8).
const MAX_EXTRA: usize = 20;
const MAX_EXTRA_BYTES: usize = 4096;
/// The settings that say who the identity provider is: never filled in from a variable.
const PROVIDER: [&str; 5] = [
    "tokenUrl",
    "refreshUrl",
    "authorizationUrl",
    "deviceUrl",
    "issuer",
];

/// Whether the flow itself sets the parameter `name`, or reads the answer by it (`response_mode`),
/// or it would bring others (`request`, RFC 9101).
fn is_flows(name: &str) -> bool {
    const FLOWS: [&str; 24] = [
        "assertion",
        "audience",
        "client_assertion",
        "client_assertion_type",
        "client_id",
        "client_secret",
        "code",
        "code_challenge",
        "code_challenge_method",
        "code_verifier",
        "device_code",
        "grant_type",
        "password",
        "redirect_uri",
        "refresh_token",
        "request",
        "request_uri",
        "resource",
        "response_mode",
        "response_type",
        "scope",
        "state",
        "user_code",
        "username",
    ];
    FLOWS.iter().any(|f| f.eq_ignore_ascii_case(name))
}

fn check_extra(extra: &[OAuth2Param]) -> Result<(), String> {
    if extra.len() > MAX_EXTRA {
        return Err(format!("at most {MAX_EXTRA} parameters"));
    }
    let mut seen = BTreeSet::new();
    for p in extra {
        let name = &p.name;
        // No brace: a name is never filled in.
        if !(1..=128).contains(&name.len())
            || !name.bytes().all(|b| b.is_ascii_graphic() && b != b'{')
        {
            return Err("a name has 1 to 128 printable characters, no space or {".into());
        }
        if is_flows(name) {
            return Err(format!(
                "{name} is set by the server or has its own setting"
            ));
        }
        if !seen.insert((p.place as u8, name)) {
            return Err(format!("{name} is there twice"));
        }
        if p.value.len() > MAX_EXTRA_BYTES || p.value.chars().any(char::is_control) {
            return Err(format!(
                "{name}: at most {MAX_EXTRA_BYTES} bytes, no control characters"
            ));
        }
        if p.secret && !p.value.is_empty() {
            return Err(format!("{name} is a secret: its value is not a setting"));
        }
        if p.secret && p.place == OAuth2ParamIn::SignIn {
            return Err(format!(
                "{name} is a secret, and the address of the sign-in page is shown"
            ));
        }
    }
    Ok(())
}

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
            .filter_map(|s| {
                // As read: a default written out is not a change.
                let read = serde_json::from_value::<ApiExtraScheme>(s.clone())
                    .and_then(serde_json::to_value);
                let name = s["name"].as_str()?.to_owned();
                Some((name, read.unwrap_or_else(|_| s.clone())))
            })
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
    /// Signs the request once it is whole ([`super::signing`]).
    pub sign: Option<Signer>,
    /// OAuth 2: the token is asked for when the request is sent ([`super::tokens`]).
    pub login: Option<Login>,
    /// Digest: the user and password, answered after the API's 401 ([`super::digest`]).
    pub digest: Option<(String, String)>,
    /// NTLM: who signs in the connection.
    pub ntlm: Option<super::ntlm::Ntlm>,
}

impl Prepared {
    pub(super) fn new(applied: Applied) -> Prepared {
        Prepared {
            applied,
            also: Vec::new(),
            sign: None,
            login: None,
            digest: None,
            ntlm: None,
        }
    }
}

/// `text` after `prefix` (`Bearer` when not given), as an `Authorization` header has it.
fn prefixed(prefix: Option<&str>, text: &str) -> String {
    match prefix.unwrap_or("Bearer") {
        "" => text.to_owned(),
        prefix => format!("{prefix} {text}"),
    }
}

/// What a signed token holds beside the claims the server sets.
struct Token<'a> {
    algorithm: Algorithm,
    /// `iss`, `sub` and `aud`.
    settings: [Option<&'a str>; 3],
    key_id: Option<&'a str>,
    lifetime: Option<u32>,
    claims: &'a Map<String, Value>,
    headers: &'a Map<String, Value>,
}

/// The token of the scheme `name`, signed with `secret` for one send.
fn signed_token(
    name: &str,
    token: &Token<'_>,
    secret: &str,
    now: time::OffsetDateTime,
) -> Result<String, Refused> {
    use jsonwebtoken::AlgorithmFamily as F;
    let algorithm = token.algorithm;
    let key = match algorithm.family() {
        F::Hmac => EncodingKey::from_secret(secret.as_bytes()).ok(),
        F::Rsa => key_der(secret, true).map(|d| EncodingKey::from_rsa_der(&d)),
        F::Ec => key_der(secret, false).map(|d| EncodingKey::from_ec_der(&d)),
        F::Ed => key_der(secret, false).map(|d| EncodingKey::from_ed_der(&d)),
    }
    .ok_or_else(|| {
        refused(format!(
            "the privateKey of {name} is not a key for {algorithm:?}: give a PEM \"PRIVATE KEY\" (PKCS#8), or \"RSA PRIVATE KEY\" for RSA"
        ))
    })?;
    let mut header = Map::from_iter([("typ".to_owned(), json!("JWT"))]);
    header.extend(token.headers.clone());
    header.insert("alg".into(), json!(algorithm));
    if let Some(id) = token.key_id {
        header.insert("kid".into(), json!(id));
    }
    let mut claims = Map::new();
    for (claim, value) in ["iss", "sub", "aud"].into_iter().zip(token.settings) {
        if let Some(value) = value {
            claims.insert(claim.into(), json!(value));
        }
    }
    claims.extend(token.claims.clone());
    let iat = now.unix_timestamp();
    let lifetime = token.lifetime.unwrap_or(DEFAULT_LIFETIME).min(MAX_LIFETIME);
    claims.insert("iat".into(), json!(iat));
    claims.insert("nbf".into(), json!(iat));
    claims.insert("exp".into(), json!(iat + i64::from(lifetime)));
    claims.insert("jti".into(), json!(crate::core::random_id()));
    let part = |map: Map<String, Value>| URL_SAFE_NO_PAD.encode(Value::Object(map).to_string());
    let message = format!("{}.{}", part(header), part(claims));
    let signature = jsonwebtoken::crypto::sign(message.as_bytes(), &key, algorithm)
        .map_err(|_| refused(format!("{name} could not sign with {algorithm:?}")))?;
    Ok(format!("{message}.{signature}"))
}

fn refused(message: String) -> Refused {
    Refused {
        field: "request.auth.scheme".into(),
        message,
        names: Vec::new(),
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
    // The person signs in, so the token is theirs, whoever's client it is.
    let how = match scheme {
        ApiExtraScheme::Oauth2AuthorizationCode(o) => Some((o, How::Browser)),
        ApiExtraScheme::Oauth2DeviceCode(o) => Some((o, How::Device)),
        _ => None,
    };
    if let Some((settings, how)) = how {
        let part = |part: &str| part_of(mine, part).or_else(|| part_of(api, part));
        return oauth(
            scheme,
            settings,
            Whose::Mine,
            how,
            part("clientSecret"),
            part,
        );
    }
    let (from, whose) = match (
        part_of(mine, scheme.main_part()),
        part_of(api, scheme.main_part()),
    ) {
        (Some(_), _) => (mine, Whose::Mine),
        (None, Some(_)) => (api, Whose::Api),
        (None, None) => {
            return Ok(Prepared::new(Applied::none(Some(name.to_owned()))));
        }
    };
    let main = part_of(from, scheme.main_part()).unwrap_or_default();
    // The whole credential is one person's or the API's, never a mix.
    let needs = |part: &str| {
        part_of(from, part).ok_or_else(|| {
            refused(format!(
                "{name} needs its {part} beside its {}",
                scheme.main_part()
            ))
        })
    };
    let applied = |place: Option<(Place, String)>| Applied {
        scheme: Some(name.to_owned()),
        whose,
        place,
        secret: Some(main.clone()),
    };
    let authorization = |value: String| Some((Place::Header("Authorization".into()), value));
    let signing = |also: Vec<Option<String>>, sign: Signer| Prepared {
        also: also.into_iter().flatten().collect(),
        sign: Some(sign),
        ..Prepared::new(applied(None))
    };
    match scheme {
        ApiExtraScheme::Basic { encoding, .. } => {
            if main.contains(':') {
                return Err(refused(format!(
                    "the username of {name} has a colon, which Basic cannot send"
                )));
            }
            let password = part_of(from, "password");
            let text = format!("{main}:{}", password.as_deref().unwrap_or_default());
            let bytes = match encoding {
                ApiBasicEncoding::Utf8 => text.into_bytes(),
                ApiBasicEncoding::Latin1 => text
                    .chars()
                    .map(|c| u8::try_from(u32::from(c)).ok())
                    .collect::<Option<Vec<u8>>>()
                    .ok_or_else(|| {
                        refused(format!("{name} has characters that ISO-8859-1 lacks"))
                    })?,
            };
            let encoded = BASE64.encode(bytes);
            Ok(Prepared {
                also: password.into_iter().chain([encoded.clone()]).collect(),
                ..Prepared::new(applied(authorization(format!("Basic {encoded}"))))
            })
        }
        ApiExtraScheme::Bearer { prefix, .. } => Ok(Prepared::new(applied(authorization(
            prefixed(prefix.as_deref(), &main),
        )))),
        ApiExtraScheme::ApiKey { key, place, .. } => {
            let place = match place {
                ApiKeyIn::Header => Place::Header(key.clone()),
                ApiKeyIn::Query => Place::Query(key.clone()),
                ApiKeyIn::Cookie => Place::Cookie(key.clone()),
            };
            Ok(Prepared::new(applied(Some((place, main.clone())))))
        }
        ApiExtraScheme::JwtBearer {
            algorithm,
            issuer,
            subject,
            audience,
            key_id,
            lifetime_seconds,
            claims,
            headers,
            prefix,
            query_param,
            ..
        } => {
            let token = Token {
                algorithm: *algorithm,
                settings: [issuer.as_deref(), subject.as_deref(), audience.as_deref()],
                key_id: key_id.as_deref(),
                lifetime: *lifetime_seconds,
                claims,
                headers,
            };
            let token = signed_token(name, &token, &main, now)?;
            let place = match query_param {
                Some(param) => Some((Place::Query(param.clone()), token.clone())),
                None => authorization(prefixed(prefix.as_deref(), &token)),
            };
            Ok(Prepared {
                also: vec![token],
                ..Prepared::new(applied(place))
            })
        }
        ApiExtraScheme::Asap {
            algorithm,
            issuer,
            audience,
            key_id,
            subject,
            claims,
            ..
        } => {
            let token = Token {
                algorithm: *algorithm,
                settings: [Some(issuer), subject.as_deref(), Some(audience)],
                key_id: Some(key_id),
                lifetime: None,
                claims,
                headers: &Map::new(),
            };
            let token = signed_token(name, &token, &main, now)?;
            Ok(Prepared {
                also: vec![token.clone()],
                ..Prepared::new(applied(authorization(format!("Bearer {token}"))))
            })
        }
        ApiExtraScheme::AwsSigV4 {
            region,
            service,
            in_query,
            ..
        } => {
            let key_id = needs("accessKeyId")?;
            let token = part_of(from, "sessionToken");
            Ok(signing(
                vec![Some(key_id.clone()), token.clone()],
                Signer::Aws(SigV4 {
                    region: region.clone(),
                    service: service.clone(),
                    key_id,
                    secret: main.clone(),
                    token,
                    in_query: *in_query,
                }),
            ))
        }
        ApiExtraScheme::Oauth1 {
            consumer_key,
            method,
            realm,
            place,
            body_hash,
            ..
        } => {
            let secret = match method.is_rsa() {
                false => main.clone().into_bytes(),
                true => key_der(&main, true).ok_or_else(|| {
                    refused(format!(
                        "the privateKey of {name} is not an RSA key: give a PEM \"PRIVATE KEY\" (PKCS#8) or \"RSA PRIVATE KEY\""
                    ))
                })?,
            };
            let (token, token_secret) = (part_of(from, "token"), part_of(from, "tokenSecret"));
            Ok(signing(
                vec![token.clone(), token_secret.clone()],
                Signer::OAuth1(OAuth1 {
                    consumer_key: consumer_key.clone(),
                    secret,
                    token,
                    token_secret,
                    method: *method,
                    realm: realm.clone(),
                    place: *place,
                    body_hash: *body_hash,
                }),
            ))
        }
        ApiExtraScheme::Hawk {
            id,
            algorithm,
            ext,
            app,
            dlg,
            body_hash,
            ..
        } => Ok(signing(
            Vec::new(),
            Signer::Hawk(Hawk {
                id: id.clone(),
                key: main.clone(),
                hash: *algorithm,
                ext: ext.clone(),
                app: app.clone(),
                dlg: dlg.clone(),
                body_hash: *body_hash,
            }),
        )),
        ApiExtraScheme::Wsse { .. } => {
            let username = needs("username")?;
            Ok(signing(
                vec![Some(username.clone())],
                Signer::Wsse {
                    username,
                    password: main.clone(),
                },
            ))
        }
        ApiExtraScheme::EdgeGrid {
            headers, max_body, ..
        } => {
            let (client_token, access_token) = (needs("clientToken")?, needs("accessToken")?);
            Ok(signing(
                vec![Some(client_token.clone()), Some(access_token.clone())],
                Signer::EdgeGrid(EdgeGrid {
                    client_token,
                    client_secret: main.clone(),
                    access_token,
                    headers: headers.clone(),
                    max_body: max_body.unwrap_or(EDGE_GRID_BODY),
                }),
            ))
        }
        ApiExtraScheme::Oauth2ClientCredentials(settings)
        | ApiExtraScheme::Oauth2Password(settings) => {
            let password = match scheme {
                ApiExtraScheme::Oauth2Password(_) => {
                    // The person (or account) who logs in is one owner's whole credential.
                    Some((needs("username")?, main.clone()))
                }
                _ => None,
            };
            // The client is the API's when the one who logs in has no secret for it.
            let client_secret = match &password {
                None => Some(main.clone()),
                Some(_) => part_of(from, "clientSecret").or_else(|| part_of(api, "clientSecret")),
            };
            let extra = |part: &str| part_of(from, part).or_else(|| part_of(api, part));
            let how = match password {
                Some((username, password)) => How::Password { username, password },
                None => How::ClientCredentials,
            };
            oauth(scheme, settings, whose, how, client_secret, extra)
        }
        ApiExtraScheme::Oauth2AuthorizationCode(_) | ApiExtraScheme::Oauth2DeviceCode(_) => {
            unreachable!("prepared above")
        }
        ApiExtraScheme::Digest { .. } => {
            let username = needs("username")?;
            Ok(Prepared {
                also: vec![username.clone()],
                digest: Some((username, main.clone())),
                ..Prepared::new(applied(None))
            })
        }
        ApiExtraScheme::Ntlm {
            domain,
            workstation,
            ..
        } => {
            let username = needs("username")?;
            let who = super::ntlm::Ntlm::new(
                &username,
                &main,
                domain.as_deref(),
                workstation.as_deref().unwrap_or_default(),
            );
            Ok(Prepared {
                also: vec![username],
                ntlm: Some(who),
                ..Prepared::new(applied(None))
            })
        }
    }
}

/// The login of an OAuth 2 scheme. `part`: a secret of the scheme.
fn oauth(
    scheme: &ApiExtraScheme,
    settings: &OAuth2,
    whose: Whose,
    how: How,
    client_secret: Option<String>,
    part: impl Fn(&str) -> Option<String>,
) -> Result<Prepared, Refused> {
    let mut settings = settings.clone();
    let mut secrets = Vec::new();
    if let How::Password { username, password } = &how {
        secrets.extend([username.clone(), password.clone()]);
    }
    secrets.extend(client_secret.clone());
    for p in settings.extra.iter_mut().filter(|p| p.secret) {
        let name = format!("extra.{}", p.name);
        p.value =
            part(&name).ok_or_else(|| refused(format!("{} needs its {name}", scheme.name())))?;
        secrets.push(p.value.clone());
    }
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(scheme).unwrap_or_default());
    hash.update(whose.as_str());
    // Which of them are there is said by their places: one missing is not another's value.
    for secret in [client_secret.as_deref().unwrap_or("\0")]
        .into_iter()
        .chain(secrets.iter().map(String::as_str))
    {
        hash.update([0]);
        hash.update(secret);
    }
    Ok(Prepared {
        also: secrets.clone(),
        login: Some(Login {
            place: match &settings.query_param {
                Some(name) => Place::Query(name.clone()),
                None => Place::Header("Authorization".into()),
            },
            prefix: match &settings.query_param {
                Some(_) => String::new(),
                None => prefixed(settings.prefix.as_deref(), ""),
            },
            kind: super::tokens::Kind::OAuth(Box::new(super::tokens::OAuth {
                settings,
                how,
                client_secret,
            })),
            secrets,
            fingerprint: hex(&hash.finalize()),
        }),
        ..Prepared::new(Applied {
            whose,
            ..Applied::none(Some(scheme.name().to_owned()))
        })
    })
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
    pub region: String,
    pub service: String,
    pub key_id: String,
    pub secret: String,
    pub token: Option<String>,
    pub in_query: bool,
}

/// Headers a proxy or the client may change on the way: not signed (as AWS's own SDKs do).
const UNSIGNED: [&str; 4] = ["user-agent", "expect", "x-amzn-trace-id", "authorization"];

fn hmac(key: &[u8], data: &[u8]) -> Vec<u8> {
    mac(Hash::Sha256, key, data)
}

/// RFC 3986 encoding as AWS defines it: all but `A-Z a-z 0-9 - _ . ~`.
pub fn aws_encode(bytes: &[u8]) -> String {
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

/// The query parameters of a presigned address.
pub const AWS_QUERY: [&str; 7] = [
    "X-Amz-Algorithm",
    "X-Amz-Credential",
    "X-Amz-Date",
    "X-Amz-Expires",
    "X-Amz-Security-Token",
    "X-Amz-SignedHeaders",
    "X-Amz-Signature",
];

impl SigV4 {
    /// S3 takes a presigned address without the body's hash.
    pub fn unsigned_payload(&self) -> bool {
        self.in_query && self.service == "s3"
    }

    /// Signs `method` `path_query` to `host` with `headers` and the body's hash, and changes
    /// them to what is signed: the query written as AWS writes it (`%20`, not `+`; sorted), and
    /// `x-amz-date`, `x-amz-content-sha256`, the session token and `Authorization` set, a typed
    /// one of them replaced. With `in_query` the same goes into the query. Returns the
    /// `Authorization` value, or the signature in the query.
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
        // AWS refuses a request that signs in twice.
        headers.retain(|(h, _)| !h.eq_ignore_ascii_case("authorization"));
        if self.in_query {
            return self.presign(
                method,
                path_query,
                host,
                headers,
                payload_hash,
                &date,
                &amz_date,
            );
        }
        let ours = ["x-amz-date", "x-amz-content-sha256", "x-amz-security-token"];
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
    fn presign(
        &self,
        method: &str,
        path_query: &mut String,
        host: &str,
        headers: &[(String, String)],
        payload_hash: &str,
        date: &str,
        amz_date: &str,
    ) -> String {
        let mut target = build::without_params(path_query, &AWS_QUERY);
        let (signed, _) = signed_headers(host, headers);
        let values = [
            Some("AWS4-HMAC-SHA256".to_owned()),
            Some(format!("{}/{}", self.key_id, self.scope(date))),
            Some(amz_date.to_owned()),
            Some(AWS_QUERY_SECONDS.to_string()),
            self.token.clone(),
            Some(signed),
        ];
        for (name, value) in AWS_QUERY.into_iter().zip(values) {
            if let Some(value) = value {
                let mark = if target.contains('?') { '&' } else { '?' };
                target.push_str(&format!("{mark}{name}={}", aws_encode(value.as_bytes())));
            }
        }
        if let Some((path, query)) = target.split_once('?') {
            target = format!("{path}?{}", canonical_query(query));
        }
        let signature =
            self.signature(method, &target, host, headers, payload_hash, date, amz_date);
        *path_query = format!("{target}&X-Amz-Signature={signature}");
        signature
    }

    fn scope(&self, date: &str) -> String {
        format!("{date}/{}/{}/aws4_request", self.region, self.service)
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
        let signature = self.signature(
            method,
            path_query,
            host,
            headers,
            payload_hash,
            date,
            amz_date,
        );
        format!(
            "AWS4-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={signature}",
            self.key_id,
            self.scope(date),
            signed_headers(host, headers).0
        )
    }

    #[allow(clippy::too_many_arguments, reason = "the parts of one signature")]
    fn signature(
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
        let (signed_headers, canonical_headers) = signed_headers(host, headers);
        let canonical_request = format!(
            "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );
        let scope = self.scope(date);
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
        hex(&hmac(&key, string_to_sign.as_bytes()))
    }
}

/// The names of the headers AWS signs, joined with `;`, and their lines.
fn signed_headers(host: &str, headers: &[(String, String)]) -> (String, String) {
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
    let lines = signed
        .iter()
        .map(|(k, v)| format!("{k}:{}\n", v.join(",")))
        .collect();
    (signed.into_keys().collect::<Vec<_>>().join(";"), lines)
}

#[cfg(test)]
mod tests;
