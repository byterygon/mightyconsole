//! HTTP Digest authentication (RFC 7616, DOC-30 §3.16): the server sends without a credential,
//! and when the API answers 401 with a `Digest` challenge it answers it and sends once more.
//! `qop=auth` and the legacy form without `qop`; MD5, SHA-256 and their `-sess` forms.
//! `auth-int` (a hash of the body) is not sent.

use sha2::{Digest as _, Sha256};

use super::build::Refused;

/// A `Digest` challenge of a `WWW-Authenticate` header.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Challenge {
    pub realm: String,
    pub nonce: String,
    pub opaque: Option<String>,
    pub algorithm: String,
    /// The `qop` values offered; empty for the legacy form.
    pub qop: Vec<String>,
}

fn refused(message: impl Into<String>) -> Refused {
    Refused {
        field: "request.auth.scheme".into(),
        message: message.into(),
    }
}

/// The auth-params of `text` (`a=b, c="d, e"`), names lowercased; stops at the next scheme.
fn params(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut rest = text.trim_start();
    loop {
        rest = rest.trim_start_matches([' ', ',']);
        let Some(eq) = rest.find('=') else { break };
        let name = rest[..eq].trim();
        // `Basic realm=…`: a name with a space is the start of another challenge.
        if name.is_empty() || name.contains(' ') {
            break;
        }
        rest = rest[eq + 1..].trim_start();
        let value = if let Some(quoted) = rest.strip_prefix('"') {
            let mut value = String::new();
            let mut chars = quoted.char_indices();
            let mut end = quoted.len();
            while let Some((i, c)) = chars.next() {
                match c {
                    '\\' => {
                        if let Some((_, next)) = chars.next() {
                            value.push(next);
                        }
                    }
                    '"' => {
                        end = i + 1;
                        break;
                    }
                    c => value.push(c),
                }
            }
            rest = &quoted[end.min(quoted.len())..];
            value
        } else {
            let end = rest.find(',').unwrap_or(rest.len());
            let value = rest[..end].trim().to_owned();
            rest = &rest[end..];
            value
        };
        out.push((name.to_ascii_lowercase(), value));
    }
    out
}

/// The `Digest` challenges of the `WWW-Authenticate` headers `values`, the strongest first
/// (SHA-256 before MD5).
pub fn challenges<'a>(values: impl IntoIterator<Item = &'a str>) -> Vec<Challenge> {
    let mut found = Vec::new();
    for value in values {
        let mut rest = value;
        while let Some(at) = find_scheme(rest, "digest") {
            let after = &rest[at + "digest".len()..];
            let params = params(after);
            let get = |n: &str| params.iter().find(|(k, _)| k == n).map(|(_, v)| v.clone());
            if let (Some(realm), Some(nonce)) = (get("realm"), get("nonce")) {
                found.push(Challenge {
                    realm,
                    nonce,
                    opaque: get("opaque"),
                    algorithm: get("algorithm").unwrap_or_else(|| "MD5".into()),
                    qop: get("qop")
                        .map(|q| {
                            q.split(',')
                                .map(|v| v.trim().to_ascii_lowercase())
                                .collect()
                        })
                        .unwrap_or_default(),
                });
            }
            rest = after;
        }
    }
    found.sort_by_key(|c| !c.algorithm.to_ascii_uppercase().starts_with("SHA-256"));
    found
}

/// Where the scheme `name` starts in `text`: at its start or after a comma, as a whole word.
fn find_scheme(text: &str, name: &str) -> Option<usize> {
    let lower = text.to_ascii_lowercase();
    let mut from = 0;
    while let Some(i) = lower[from..].find(name) {
        let at = from + i;
        let before = lower[..at].trim_end();
        let after = lower.as_bytes().get(at + name.len());
        if (before.is_empty() || before.ends_with(',')) && after == Some(&b' ') {
            return Some(at);
        }
        from = at + name.len();
    }
    None
}

fn hash(algorithm: &str, text: &str) -> String {
    let bytes: Vec<u8> = if algorithm.starts_with("SHA-256") {
        Sha256::digest(text.as_bytes()).to_vec()
    } else {
        md5::Md5::digest(text.as_bytes()).to_vec()
    };
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// A quoted-string's contents (RFC 7230 §3.2.6).
fn quote(text: &str) -> String {
    text.replace('\\', "\\\\").replace('"', "\\\"")
}

/// The `Authorization` value answering `challenge` for `method` `uri` as `user` with
/// `password`, and its `response`; `cnonce` is the client's nonce (random for each answer).
pub fn answer(
    challenge: &Challenge,
    method: &str,
    uri: &str,
    user: &str,
    password: &str,
    cnonce: &str,
) -> Result<(String, String), Refused> {
    let algorithm = challenge.algorithm.to_ascii_uppercase();
    if !["MD5", "MD5-SESS", "SHA-256", "SHA-256-SESS"].contains(&algorithm.as_str()) {
        return Err(refused(format!(
            "the API asks for Digest with {}, which this server does not send",
            challenge.algorithm
        )));
    }
    let qop = match (
        challenge.qop.is_empty(),
        challenge.qop.iter().any(|q| q == "auth"),
    ) {
        (true, _) => None,
        (false, true) => Some("auth"),
        (false, false) => {
            return Err(refused(
                "the API asks for Digest with qop=auth-int (a hash of the body), which this server does not send",
            ));
        }
    };
    let nc = "00000001";
    let mut ha1 = hash(
        &algorithm,
        &format!("{user}:{}:{password}", challenge.realm),
    );
    if algorithm.ends_with("-SESS") {
        ha1 = hash(&algorithm, &format!("{ha1}:{}:{cnonce}", challenge.nonce));
    }
    let ha2 = hash(&algorithm, &format!("{method}:{uri}"));
    let response = match qop {
        Some(qop) => hash(
            &algorithm,
            &format!("{ha1}:{}:{nc}:{cnonce}:{qop}:{ha2}", challenge.nonce),
        ),
        None => hash(&algorithm, &format!("{ha1}:{}:{ha2}", challenge.nonce)),
    };
    let mut value = format!(
        "Digest username=\"{}\", realm=\"{}\", nonce=\"{}\", uri=\"{}\", algorithm={}, response=\"{response}\"",
        quote(user),
        quote(&challenge.realm),
        quote(&challenge.nonce),
        quote(uri),
        challenge.algorithm,
    );
    if let Some(qop) = qop {
        value.push_str(&format!(
            ", qop={qop}, nc={nc}, cnonce=\"{}\"",
            quote(cnonce)
        ));
    }
    if let Some(opaque) = &challenge.opaque {
        value.push_str(&format!(", opaque=\"{}\"", quote(opaque)));
    }
    Ok((value, response))
}

#[cfg(test)]
mod tests;
