//! HTTP Digest authentication (RFC 7616, DOC-30 §3.16): the server sends without a credential,
//! and when the API answers 401 with a `Digest` challenge it answers it and sends once more.
//! `qop=auth`, `auth-int` (with a hash of the body) and the legacy form without `qop`; MD5,
//! SHA-256, SHA-512/256 and their `-sess` forms.

use super::build::Refused;
use super::signing::{Hash, hex, quote};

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
        names: Vec::new(),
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
/// (SHA-512/256, SHA-256, then MD5).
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
    found.sort_by_key(|c| match c.hash() {
        Some(Hash::Sha512_256) => 0,
        Some(Hash::Sha256) => 1,
        _ => 2,
    });
    found
}

impl Challenge {
    /// The hash it asks for; none when this server does not send it.
    fn hash(&self) -> Option<Hash> {
        let name = self.algorithm.to_ascii_uppercase();
        match name.strip_suffix("-SESS").unwrap_or(&name) {
            "MD5" => Some(Hash::Md5),
            "SHA-256" => Some(Hash::Sha256),
            "SHA-512-256" => Some(Hash::Sha512_256),
            _ => None,
        }
    }

    /// The hash of the body its answer holds: it offers `auth-int` and not `auth`.
    pub fn body_hash(&self) -> Option<Hash> {
        let offers = |qop: &str| self.qop.iter().any(|q| q == qop);
        self.hash()
            .filter(|_| offers("auth-int") && !offers("auth"))
    }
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

/// The `Authorization` value answering `challenge` for `method` `uri` as `user` with
/// `password`, and its `response`; `cnonce` is the client's nonce (random for each answer),
/// `body` the body's hash when [`Challenge::body_hash`] names one.
pub fn answer(
    challenge: &Challenge,
    method: &str,
    uri: &str,
    user: &str,
    password: &str,
    cnonce: &str,
    body: Option<&[u8]>,
) -> Result<(String, String), Refused> {
    let algorithm = challenge.hash().ok_or_else(|| {
        refused(format!(
            "the API asks for Digest with {}, which this server does not send",
            challenge.algorithm
        ))
    })?;
    let hash = |text: String| hex(&algorithm.of(text.as_bytes()));
    let qop = if challenge.qop.is_empty() {
        None
    } else if challenge.qop.iter().any(|q| q == "auth") {
        Some("auth")
    } else if challenge.body_hash().is_some() && body.is_some() {
        Some("auth-int")
    } else {
        return Err(refused(format!(
            "the API asks for Digest with qop={}, which this server does not send",
            challenge.qop.join(", ")
        )));
    };
    let nc = "00000001";
    let mut ha1 = hash(format!("{user}:{}:{password}", challenge.realm));
    if challenge.algorithm.to_ascii_uppercase().ends_with("-SESS") {
        ha1 = hash(format!("{ha1}:{}:{cnonce}", challenge.nonce));
    }
    let ha2 = hash(match (qop, body) {
        (Some("auth-int"), Some(body)) => format!("{method}:{uri}:{}", hex(body)),
        _ => format!("{method}:{uri}"),
    });
    let response = hash(match qop {
        Some(qop) => format!("{ha1}:{}:{nc}:{cnonce}:{qop}:{ha2}", challenge.nonce),
        None => format!("{ha1}:{}:{ha2}", challenge.nonce),
    });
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
