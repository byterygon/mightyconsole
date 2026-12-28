//! The credential a send adds (DOC-30 §3.8.4): the request's auth choice, else its folders',
//! else the endpoint's `security`, names a security scheme of the spec; its value is mine for the
//! active environment if I set one, else the API's, else none. The server adds it after the URL
//! and headers are built, so it never passes through the browser.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::Value;

use super::build::Refused;
use super::document::Operation;
use super::requests::ApiAuthChoice;

/// Whose value was used (the audit's `credential` key, DOC-30 §3.9.4).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Whose {
    Mine,
    Api,
    None,
}

impl Whose {
    pub fn as_str(self) -> &'static str {
        match self {
            Whose::Mine => "mine",
            Whose::Api => "api",
            Whose::None => "none",
        }
    }
}

/// Where a credential goes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Place {
    Header(String),
    Query(String),
    Cookie(String),
}

/// What a scheme adds to a request.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Applied {
    pub scheme: Option<String>,
    pub whose: Whose,
    /// The value added (a header's whole value, `Bearer …`), masked in the timeline.
    pub place: Option<(Place, String)>,
    /// The raw secret, masked too (a Basic header's value hides it in base64).
    pub secret: Option<String>,
}

impl Applied {
    pub fn none(scheme: Option<String>) -> Applied {
        Applied {
            scheme,
            whose: Whose::None,
            place: None,
            secret: None,
        }
    }
}

/// The scheme a send uses: the request's choice, else the folders', else the first requirement
/// of the endpoint's `security` (the document's when the operation has none) whose schemes the
/// spec defines. `None`: no credential.
pub(super) fn chosen(
    own: &ApiAuthChoice,
    inherited: &ApiAuthChoice,
    root: Option<&Value>,
    op: Option<&Operation<'_>>,
) -> Option<String> {
    let choice = match own {
        ApiAuthChoice::Inherit => inherited,
        other => other,
    };
    match choice {
        ApiAuthChoice::None => None,
        ApiAuthChoice::Scheme { scheme } => Some(scheme.clone()),
        ApiAuthChoice::Inherit => {
            let (root, op) = (root?, op?);
            let defined = &root["components"]["securitySchemes"];
            let security = op
                .operation
                .get("security")
                .unwrap_or(&root["security"])
                .as_array()?;
            security
                .iter()
                .filter_map(Value::as_object)
                .find(|req| !req.is_empty() && req.keys().all(|k| defined.get(k).is_some()))
                .and_then(|req| req.keys().next().cloned())
        }
    }
}

/// The scheme `name` of the spec `root`.
pub fn scheme<'a>(root: Option<&'a Value>, name: &str) -> Result<&'a Value, Refused> {
    root.and_then(|r| r["components"]["securitySchemes"].get(name))
        .filter(|s| s.is_object())
        .ok_or_else(|| Refused {
            field: "request.auth.scheme".into(),
            message: format!("the spec has no security scheme {name:?}"),
            names: Vec::new(),
        })
}

/// What the scheme `name` (`scheme`, from the spec) adds with `value` (mine or the API's).
pub fn apply(
    name: &str,
    scheme: &Value,
    value: Option<(String, Whose)>,
) -> Result<Applied, Refused> {
    let unsupported = |what: &str| Refused {
        field: "request.auth.scheme".into(),
        message: format!("{name} is {what}, which this server does not send"),
        names: Vec::new(),
    };
    let kind = scheme["type"].as_str().unwrap_or_default();
    // mutualTLS: the API's client certificate, set in its TLS options, is the credential.
    if kind == "mutualTLS" {
        return Ok(Applied::none(Some(name.to_owned())));
    }
    let Some((secret, whose)) = value.filter(|(v, _)| !v.is_empty()) else {
        return Ok(Applied::none(Some(name.to_owned())));
    };
    let place = match kind {
        "http" => {
            let http = scheme["scheme"]
                .as_str()
                .unwrap_or_default()
                .to_ascii_lowercase();
            match http.as_str() {
                // Stored as `username:password` (DOC-30 OQ 63).
                "basic" => Place::Header("Authorization".into()),
                "bearer" => Place::Header("Authorization".into()),
                // Answered when the API sends its challenge (super::digest); no header first.
                "digest" => {
                    if !secret.contains(':') {
                        return Err(Refused {
                            field: "request.auth.scheme".into(),
                            message: format!("{name} is Digest: store it as username:password"),
                            names: Vec::new(),
                        });
                    }
                    return Ok(Applied {
                        scheme: Some(name.to_owned()),
                        whose,
                        place: None,
                        secret: Some(secret),
                    });
                }
                other => return Err(unsupported(&format!("HTTP {other} authentication"))),
            }
        }
        "oauth2" | "openIdConnect" => Place::Header("Authorization".into()),
        "apiKey" => {
            let key = scheme["name"].as_str().unwrap_or_default().to_owned();
            if key.is_empty() {
                return Err(unsupported("an API key without a name"));
            }
            match scheme["in"].as_str() {
                Some("header") => Place::Header(key),
                Some("query") => Place::Query(key),
                Some("cookie") => Place::Cookie(key),
                _ => return Err(unsupported("an API key in no known place")),
            }
        }
        other => return Err(unsupported(&format!("a {other:?} scheme"))),
    };
    let added = match (
        &place,
        kind,
        scheme["scheme"].as_str().map(str::to_ascii_lowercase),
    ) {
        (_, "http", Some(s)) if s == "basic" => format!("Basic {}", BASE64.encode(&secret)),
        (Place::Header(_), "http" | "oauth2" | "openIdConnect", _) => format!("Bearer {secret}"),
        _ => secret.clone(),
    };
    Ok(Applied {
        scheme: Some(name.to_owned()),
        whose,
        place: Some((place, added)),
        secret: Some(secret),
    })
}

#[cfg(test)]
mod tests {
    use super::super::document::operations;
    use super::*;
    use serde_json::json;

    fn spec() -> Value {
        json!({
            "openapi": "3.0.3",
            "security": [{ "bearerAuth": [] }],
            "components": { "securitySchemes": {
                "bearerAuth": { "type": "http", "scheme": "bearer" },
                "basicAuth": { "type": "http", "scheme": "basic" },
                "key": { "type": "apiKey", "in": "query", "name": "api_key" },
                "cookieKey": { "type": "apiKey", "in": "cookie", "name": "sid" },
                "headerKey": { "type": "apiKey", "in": "header", "name": "X-API-Key" },
                "oauth": { "type": "oauth2", "flows": {} },
                "digest": { "type": "http", "scheme": "digest" },
            }},
            "paths": {
                "/a": { "get": { "responses": {} } },
                "/b": { "get": { "security": [{}, { "missing": [] }, { "key": [] }], "responses": {} } },
                "/c": { "get": { "security": [], "responses": {} } },
            },
        })
    }

    #[test]
    fn the_choice_goes_request_then_folder_then_the_endpoints_security() {
        let root = spec();
        let ops: Vec<_> = operations(&root).collect();
        let op = |p: &str| ops.iter().find(|o| o.path == p);
        let inherit = ApiAuthChoice::Inherit;
        let pick = |s: &str| ApiAuthChoice::Scheme { scheme: s.into() };
        assert_eq!(
            chosen(&inherit, &inherit, Some(&root), op("/a")).as_deref(),
            Some("bearerAuth")
        );
        assert_eq!(
            chosen(&inherit, &inherit, Some(&root), op("/b")).as_deref(),
            Some("key")
        );
        assert_eq!(chosen(&inherit, &inherit, Some(&root), op("/c")), None);
        assert_eq!(
            chosen(&inherit, &pick("basicAuth"), Some(&root), op("/a")).as_deref(),
            Some("basicAuth")
        );
        assert_eq!(
            chosen(&pick("key"), &pick("basicAuth"), Some(&root), op("/a")).as_deref(),
            Some("key")
        );
        assert_eq!(
            chosen(&ApiAuthChoice::None, &pick("key"), Some(&root), op("/a")),
            None
        );
        assert_eq!(
            chosen(&inherit, &ApiAuthChoice::None, Some(&root), op("/a")),
            None
        );
        assert_eq!(chosen(&inherit, &inherit, None, None), None);
    }

    #[test]
    fn each_scheme_puts_its_value_in_its_place() {
        let root = spec();
        let got = |name: &str, value: &str| {
            let s = scheme(Some(&root), name).unwrap();
            apply(name, s, Some((value.into(), Whose::Mine)))
                .unwrap()
                .place
                .unwrap()
        };
        assert_eq!(
            got("bearerAuth", "t"),
            (Place::Header("Authorization".into()), "Bearer t".into())
        );
        assert_eq!(
            got("oauth", "t"),
            (Place::Header("Authorization".into()), "Bearer t".into())
        );
        assert_eq!(
            got("basicAuth", "u:p"),
            (Place::Header("Authorization".into()), "Basic dTpw".into())
        );
        assert_eq!(
            got("key", "k"),
            (Place::Query("api_key".into()), "k".into())
        );
        assert_eq!(
            got("cookieKey", "k"),
            (Place::Cookie("sid".into()), "k".into())
        );
        assert_eq!(
            got("headerKey", "k"),
            (Place::Header("X-API-Key".into()), "k".into())
        );
    }

    #[test]
    fn no_value_adds_nothing_and_unknown_schemes_are_refused() {
        let root = spec();
        let bearer = scheme(Some(&root), "bearerAuth").unwrap();
        assert_eq!(
            apply("bearerAuth", bearer, None).unwrap().whose,
            Whose::None
        );
        assert_eq!(
            apply("bearerAuth", bearer, Some((String::new(), Whose::Api)))
                .unwrap()
                .whose,
            Whose::None
        );
        assert!(scheme(Some(&root), "nope").is_err());
        let digest = scheme(Some(&root), "digest").unwrap();
        let got = apply("digest", digest, Some(("u:p".into(), Whose::Api))).unwrap();
        assert_eq!((got.place, got.secret.as_deref()), (None, Some("u:p")));
        assert!(apply("digest", digest, Some(("up".into(), Whose::Api))).is_err());
    }
}
