//! Building a request on the server (DOC-30 §3.7, §3.8.1, §3.8.3, §3.17.3): the URL from the
//! environment's base URL and the request's path, the variables and dynamic values resolved, the
//! headers and cookies a person may set. Nothing here connects; [`super::send`] does.
//!
//! The rules keep a request at the environment's origin and under its base path, whatever the
//! person typed or the spec file says: a path parameter's value is one encoded segment, and a
//! path (a spec's template or a typed one) has no `..`, no `//`, no `?`, `#`, `@` or scheme. A
//! variable in a typed path is held to the same: it fills one encoded segment, or a part of one.

use std::collections::BTreeMap;

use url::Url;

use super::requests::METHODS;
use crate::profiles::api_tool::is_variable;

/// The body as sent, at most (§3.8.3).
pub const MAX_BODY: usize = 1024 * 1024;

/// A custom method's name, at most.
pub const MAX_METHOD: usize = 32;

/// Headers a person cannot set: the server sets them or the request is refused (§3.8.3).
pub const REFUSED_HEADERS: [&str; 10] = [
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "upgrade",
    "te",
    "trailer",
    "keep-alive",
    "proxy-connection",
    "proxy-authorization",
];

/// The methods of `api.send.read`: every other one, a custom one too, is `api.send.write`'s
/// (§3.9.3, OQ 1).
pub const READ_METHODS: [&str; 3] = ["GET", "HEAD", "OPTIONS"];

/// Why a request cannot be built: a field and words for the person.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Refused {
    pub field: String,
    pub message: String,
}

fn refused(field: &str, message: impl Into<String>) -> Refused {
    Refused {
        field: field.to_owned(),
        message: message.into(),
    }
}

/// Whether a request may have `method`: a known one or any valid name (OQ 1). `CONNECT` asks a
/// proxy for a tunnel to another host, so it is never sent; `get` for `GET` is a slip that would
/// be sent as a Write.
pub fn check_method_name(method: &str) -> Result<(), Refused> {
    let bad = |why: String| Err(refused("request.method", why));
    if method.len() > MAX_METHOD || hyper::Method::from_bytes(method.as_bytes()).is_err() {
        return bad(format!(
            "a name of 1 to {MAX_METHOD} letters, digits or - _ . ! # $ % & ' * + ^ ` | ~"
        ));
    }
    let upper = method.to_ascii_uppercase();
    if upper == "CONNECT" {
        return bad("CONNECT opens a tunnel to another host and is not sent".into());
    }
    if upper != method && METHODS.contains(&upper.as_str()) {
        return bad(format!("write {upper}"));
    }
    Ok(())
}

/// Whether `method` is one a request may have, and which procedure sends it.
pub fn check_method(method: &str, write: bool) -> Result<(), Refused> {
    check_method_name(method)?;
    match (READ_METHODS.contains(&method), write) {
        (true, true) => Err(refused(
            "request.method",
            format!("{method} is sent with api.send.read"),
        )),
        (false, false) => Err(refused(
            "request.method",
            format!("{method} is sent with api.send.write"),
        )),
        _ => Ok(()),
    }
}

/// Whether a header name may be set by a person: a valid name, not one of [`REFUSED_HEADERS`].
pub fn check_header_name(field: &str, name: &str) -> Result<(), Refused> {
    if hyper::header::HeaderName::from_bytes(name.as_bytes()).is_err() {
        return Err(refused(field, format!("{name:?} is not a header name")));
    }
    if REFUSED_HEADERS.contains(&name.to_ascii_lowercase().as_str()) {
        return Err(refused(
            field,
            format!("{name} is set by the server and cannot be sent"),
        ));
    }
    Ok(())
}

/// A header or cookie value: no control characters (a tab is text).
pub fn check_value(field: &str, value: &str) -> Result<(), Refused> {
    if value.chars().any(|c| c.is_control() && c != '\t') {
        return Err(refused(field, "has control characters"));
    }
    Ok(())
}

/// Where a variable's value comes from, for the masking of what was sent.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// My secret variables: masked wherever they appear in the timeline.
    Secret,
    Plain,
}

/// The variables of a send, in the order they are looked up (DOC-30 §3.7, OQ 60): my secret
/// variables for the active environment, my variables for it, my variables for every
/// environment, the folders' (nearest first, already merged), the environment's shared ones.
#[derive(Debug, Default)]
pub struct Variables {
    layers: Vec<(Source, BTreeMap<String, String>)>,
    /// Secret values used, masked in the timeline.
    pub secrets_used: Vec<String>,
    /// The dynamic values made for this send, `($uuid, value)`, shown in the timeline.
    pub dynamic: Vec<(String, String)>,
    /// Names found nowhere: the send is refused and lists them.
    pub missing: Vec<String>,
}

/// The dynamic values (§3.17.3).
pub const DYNAMIC: [&str; 7] = [
    "$uuid",
    "$timestamp",
    "$isoTimestamp",
    "$randomInt",
    "$randomString",
    "$randomEmail",
    "$randomName",
];

impl Variables {
    pub fn new(layers: Vec<(Source, BTreeMap<String, String>)>) -> Variables {
        Variables {
            layers,
            ..Variables::default()
        }
    }

    fn lookup(&mut self, name: &str) -> Option<String> {
        if let Some(made) = DYNAMIC.contains(&name).then(|| dynamic(name)) {
            self.dynamic.push((name.to_owned(), made.clone()));
            return Some(made);
        }
        for (source, layer) in &self.layers {
            if let Some(value) = layer.get(name) {
                if *source == Source::Secret && !self.secrets_used.contains(value) {
                    self.secrets_used.push(value.clone());
                }
                return Some(value.clone());
            }
        }
        if !self.missing.iter().any(|m| m == name) {
            self.missing.push(name.to_owned());
        }
        None
    }

    /// The first variable in `text` whose value is a secret of the person's.
    pub fn secret_in(&self, text: &str) -> Option<String> {
        names(text)
            .find(|name| {
                let layer = self
                    .layers
                    .iter()
                    .find(|(_, layer)| layer.contains_key(*name));
                layer.is_some_and(|(source, _)| *source == Source::Secret)
            })
            .map(str::to_owned)
    }

    /// `text` with each `{{name}}` replaced. A name found nowhere is listed in `missing` and left
    /// as typed (the send is refused before anything goes out). `{{` around text that is not a
    /// variable's name is text.
    pub fn resolve(&mut self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(open) = rest.find("{{") {
            out.push_str(&rest[..open]);
            let after = &rest[open + 2..];
            let Some(close) = after.find("}}") else {
                out.push_str(&rest[open..]);
                return out;
            };
            let name = after[..close].trim();
            let known = is_variable(name) || DYNAMIC.contains(&name);
            match known.then(|| self.lookup(name)).flatten() {
                Some(value) => out.push_str(&value),
                None => out.push_str(&rest[open..open + 2 + close + 2]),
            }
            rest = &after[close + 2..];
        }
        out.push_str(rest);
        out
    }
}

/// The names of the `{{variables}}` in `text`, as [`Variables::resolve`] reads them.
pub fn names(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || {
        let after = &rest[rest.find("{{")? + 2..];
        let close = after.find("}}")?;
        rest = &after[close + 2..];
        Some(after[..close].trim())
    })
}

fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).expect("OS randomness");
    bytes
}

pub(super) fn dynamic(name: &str) -> String {
    const LOWER: &[u8] = b"abcdefghijklmnopqrstuvwxyz";
    const NAMES: [&str; 8] = [
        "Alex Morgan",
        "Sam Taylor",
        "Jordan Lee",
        "Chris Nguyen",
        "Robin Garcia",
        "Kim Tran",
        "Taylor Smith",
        "Casey Brown",
    ];
    let pick = |n: u8| LOWER[usize::from(n) % LOWER.len()] as char;
    match name {
        "$uuid" => {
            let mut b = random_bytes::<16>();
            b[6] = (b[6] & 0x0f) | 0x40;
            b[8] = (b[8] & 0x3f) | 0x80;
            let hex: String = b.iter().map(|x| format!("{x:02x}")).collect();
            format!(
                "{}-{}-{}-{}-{}",
                &hex[..8],
                &hex[8..12],
                &hex[12..16],
                &hex[16..20],
                &hex[20..]
            )
        }
        "$timestamp" => (security_types::unix_now_ms() / 1000).to_string(),
        "$isoTimestamp" => {
            let now = time::OffsetDateTime::now_utc();
            now.format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_default()
        }
        "$randomInt" => (u32::from_le_bytes(random_bytes::<4>()) % 1001).to_string(),
        "$randomString" => random_bytes::<12>().into_iter().map(pick).collect(),
        "$randomEmail" => {
            let user: String = random_bytes::<10>().into_iter().map(pick).collect();
            format!("{user}@example.com")
        }
        _ => NAMES[usize::from(random_bytes::<1>()[0]) % NAMES.len()].to_owned(),
    }
}

/// A path parameter's value as one path segment: everything but the unreserved characters is
/// percent-encoded, and `.` and `..` become `%2E` and `%2E%2E`, so a value never climbs out of
/// the base path (§3.8.1).
pub fn encode_segment(value: &str) -> String {
    match value {
        "." => "%2E".into(),
        ".." => "%2E%2E".into(),
        _ => {
            let mut out = String::with_capacity(value.len());
            for b in value.bytes() {
                if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                    out.push(b as char);
                } else {
                    out.push_str(&format!("%{b:02X}"));
                }
            }
            out
        }
    }
}

/// Checks a path (a spec's template or one typed for a request outside the spec) before its
/// parameters are filled: it starts with `/`, not `//`, and holds no `..` or `.` segment, no
/// scheme, `@`, `?`, `#`, `\`, `%`-escape of a separator, or control character. `{name}`
/// placeholders are allowed.
pub fn check_path(field: &str, path: &str) -> Result<(), Refused> {
    let bad = |why: &str| Err(refused(field, format!("{path:?}: {why}")));
    if !path.starts_with('/') {
        return bad("starts with /");
    }
    if path.starts_with("//") {
        return bad("may not start with //");
    }
    if path.chars().any(char::is_control) {
        return bad("has control characters");
    }
    for c in ['?', '#', '\\', '@'] {
        if path.contains(c) {
            return bad(&format!(
                "may not contain {c} (put a query in the query params)"
            ));
        }
    }
    if path.contains("://") {
        return bad("may not contain an address");
    }
    if path.contains("{{") {
        return bad("variables go in the parameters' values, not in the path");
    }
    let lower = path.to_ascii_lowercase();
    if ["%2e", "%2f", "%5c", "%00"]
        .iter()
        .any(|e| lower.contains(e))
    {
        return bad("may not contain an encoded dot, slash or backslash");
    }
    if path.split('/').any(|s| s == "." || s == "..") {
        return bad("may not contain . or .. segments");
    }
    Ok(())
}

/// A typed path with its variables filled (§3.7, OQ 64): each `{{name}}` becomes a placeholder
/// whose value goes through [`encode_segment`] as a path parameter's does, so a value cannot add
/// a segment, a query or a host. A value that is empty, `.` or `..` is refused. For a typed path
/// only: a `{{` in a spec's template stays refused by [`check_path`].
pub fn fill_path(
    path: &str,
    vars: &mut Variables,
    values: &mut BTreeMap<String, String>,
) -> Result<String, Refused> {
    let bad = |why: String| Err(refused("request.path", why));
    let mut out = String::with_capacity(path.len());
    let mut rest = path;
    while let Some(open) = rest.find("{{") {
        out.push_str(&rest[..open]);
        let after = &rest[open + 2..];
        let Some(close) = after.find("}}") else {
            return bad("a {{ without its }}".into());
        };
        let name = after[..close].trim();
        if !is_variable(name) && !DYNAMIC.contains(&name) {
            return bad(format!("{name:?} is not a variable's name"));
        }
        let value = vars.resolve(&format!("{{{{{name}}}}}"));
        if value.is_empty() {
            return bad(format!("{name} is empty"));
        }
        if value == "." || value == ".." {
            return bad(format!("{name} is {value}, which is no part of a path"));
        }
        let mut key = format!("${name}");
        while values.contains_key(&key) {
            key.push('$');
        }
        out.push_str(&format!("{{{key}}}"));
        values.insert(key, value);
        rest = &after[close + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

/// Where a request goes: the environment's base URL (scheme, host, port) and the exact request
/// target. The target is kept as text because a URL parser folds `%2E` back into a dot segment.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Target {
    pub base: Url,
    /// `/v1/users/42?x=1`
    pub path_query: String,
}

impl Target {
    pub fn path(&self) -> &str {
        self.path_query
            .split_once('?')
            .map_or(self.path_query.as_str(), |(p, _)| p)
    }

    pub fn query(&self) -> Option<&str> {
        self.path_query.split_once('?').map(|(_, q)| q)
    }

    pub fn scheme(&self) -> &str {
        self.base.scheme()
    }

    /// `https://api.example/v1/users/42?x=1`
    pub fn as_string(&self) -> String {
        format!(
            "{}{}",
            self.base.origin().ascii_serialization(),
            self.path_query
        )
    }

    /// The target as a URL, for what reads one (the connector, a redirect's base). A dot value
    /// is folded here, never in what is sent.
    pub fn url(&self) -> Url {
        let mut url = self.base.clone();
        url.set_path(self.path());
        url.set_query(self.query());
        url.set_fragment(None);
        url
    }
}

/// The target of a request (§3.8.1): `base` + `path` with each `{name}` replaced by the encoded
/// value of the path parameter `name`, then `query` (already resolved) in order. The result is
/// checked once more: under the base's path. `encode` off sends the query as typed (what a request
/// line cannot hold is still encoded); the path is always encoded.
pub fn url(
    base: &Url,
    path: &str,
    path_values: &BTreeMap<String, String>,
    query: &[(String, String)],
    encode: bool,
) -> Result<Target, Refused> {
    check_path("request.path", path)?;
    let mut filled = String::with_capacity(path.len());
    let mut rest = path;
    while let Some(open) = rest.find('{') {
        filled.push_str(&literal(&rest[..open]));
        let Some(close) = rest[open..].find('}') else {
            return Err(refused("request.path", "a { without its }"));
        };
        let name = &rest[open + 1..open + close];
        let value = path_values
            .get(name)
            .filter(|v| !v.is_empty())
            .ok_or_else(|| {
                refused(
                    &format!("params.path:{name}"),
                    format!("the path parameter {name} has no value"),
                )
            })?;
        filled.push_str(&encode_segment(value));
        rest = &rest[open + close + 1..];
    }
    filled.push_str(&literal(rest));
    // Values beside each other or beside a typed dot: `%2E.` reads as `..` to some servers.
    let joined = path
        .split('/')
        .zip(filled.split('/'))
        .filter(|(typed, _)| typed.contains('{') && !is_one_placeholder(typed))
        .any(|(_, sent)| matches!(sent.replace("%2E", ".").as_str(), "." | ".."));
    if joined {
        return Err(refused("request.path", "a part of the path is . or .."));
    }
    let base_path = literal(base.path().trim_end_matches('/'));
    let mut path_query = format!("{base_path}{filled}");
    if !query.is_empty() {
        path_query.push('?');
        path_query.push_str(&if encode {
            let mut pairs = url::form_urlencoded::Serializer::new(String::new());
            for (name, value) in query {
                pairs.append_pair(name, value);
            }
            pairs.finish()
        } else {
            let pairs = query.iter().map(|(name, value)| match value.as_str() {
                "" => as_typed(name),
                _ => format!("{}={}", as_typed(name), as_typed(value)),
            });
            pairs.collect::<Vec<_>>().join("&")
        });
    }
    let target = Target {
        base: base.clone(),
        path_query,
    };
    let under = base_path.is_empty()
        || target.path() == base_path
        || target.path().starts_with(&format!("{base_path}/"));
    if !under || target.path().split('/').any(|s| s == "." || s == "..") {
        return Err(refused(
            "request.path",
            "the request would leave the environment's base URL",
        ));
    }
    Ok(target)
}

/// Whether a path segment is one `{name}` and nothing else.
fn is_one_placeholder(segment: &str) -> bool {
    segment
        .strip_prefix('{')
        .and_then(|s| s.strip_suffix('}'))
        .is_some_and(|name| !name.contains('}'))
}

/// A part of a query as typed: only what cannot stand in a request line is encoded.
pub fn as_typed(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for b in text.bytes() {
        if b.is_ascii_graphic() && !b"\"#<>`\\^{|}".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The literal part of a path: kept as typed, but anything a URL path cannot hold is encoded.
fn literal(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        if c.is_ascii_alphanumeric() || "-._~!$&'()*+,;=:/%".contains(c) {
            out.push(c);
        } else {
            let mut buf = [0u8; 4];
            for b in c.encode_utf8(&mut buf).bytes() {
                out.push_str(&format!("%{b:02X}"));
            }
        }
    }
    out
}

/// Where a redirect may be followed (§3.8.5): on the same origin and under the base path, as a
/// path relative to the base URL with its query; `None` elsewhere. A query that holds `{{` is
/// refused: the server that answered would pick which of the person's variables it is sent.
pub fn follow_path(base: &Url, from: &Url, location: &str) -> Option<String> {
    let to = from.join(location).ok()?;
    if to.origin() != base.origin() {
        return None;
    }
    let base_path = base.path().trim_end_matches('/');
    let rest = to.path().strip_prefix(base_path)?;
    if !(rest.is_empty() || rest.starts_with('/')) || check_path("location", rest).is_err() {
        return None;
    }
    if to
        .query_pairs()
        .any(|(name, value)| name.contains("{{") || value.contains("{{"))
    {
        return None;
    }
    let rest = if rest.is_empty() { "/" } else { rest };
    Some(match to.query() {
        Some(q) => format!("{rest}?{q}"),
        None => rest.to_owned(),
    })
}

/// The method a redirect is followed with, as browsers and RFC 9110 have it; `None` for a status
/// that is not followed. A `GET` in place of the method leaves the body out.
pub fn redirect_method(status: u16, method: &str) -> Option<&str> {
    match (status, method) {
        (301 | 302, "POST") => Some("GET"),
        (303, m) if m != "HEAD" => Some("GET"),
        (301 | 302 | 303 | 307 | 308, m) => Some(m),
        _ => None,
    }
}

/// Where a followed redirect goes: `path` is [`follow_path`]'s, `credential` the query pair the
/// credential adds, once.
pub fn redirect_target(base: &Url, path: &str, credential: Option<(&str, &str)>) -> Target {
    let mut path_query = format!("{}{path}", literal(base.path().trim_end_matches('/')));
    if let Some((name, value)) = credential {
        path_query = with_param(&path_query, name, value);
    }
    Target {
        base: base.clone(),
        path_query,
    }
}

/// `path_query` with the query parameter `name` once, last.
pub fn with_param(path_query: &str, name: &str, value: &str) -> String {
    let (path, query) = path_query.split_once('?').unwrap_or((path_query, ""));
    let mut pairs: Vec<String> = query
        .split('&')
        .filter(|p| !p.is_empty())
        .filter(|p| url::form_urlencoded::parse(p.as_bytes()).all(|(n, _)| n != name))
        .map(str::to_owned)
        .collect();
    let mut own = url::form_urlencoded::Serializer::new(String::new());
    pairs.push(own.append_pair(name, value).finish());
    format!("{path}?{}", pairs.join("&"))
}

/// `path_query` without the query parameters `names`; the others stay as they are written.
pub fn without_params(path_query: &str, names: &[&str]) -> String {
    match path_query.split_once('?') {
        None => path_query.to_owned(),
        Some((path, query)) => match without_pairs(query, names) {
            q if q.is_empty() => path.to_owned(),
            q => format!("{path}?{q}"),
        },
    }
}

/// `form` (a query or a form body) without the pairs `names`.
pub fn without_pairs(form: &str, names: &[&str]) -> String {
    let kept = form.split('&').filter(|pair| {
        url::form_urlencoded::parse(pair.as_bytes()).all(|(n, _)| !names.contains(&n.as_ref()))
    });
    kept.collect::<Vec<_>>().join("&")
}

/// A form body (`application/x-www-form-urlencoded`).
pub fn form_urlencoded(fields: &[(String, String)]) -> Vec<u8> {
    let mut out = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in fields {
        out.append_pair(name, value);
    }
    out.finish().into_bytes()
}

/// A part of a body as sent: bytes built here, or a file streamed from disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Piece {
    Bytes(Vec<u8>),
    File(super::uploads::Ready),
}

/// A part of a multipart body: text, or a file.
pub enum Part<'a> {
    Text(String, String),
    File(String, &'a super::uploads::Ready),
}

/// A multipart body, and the boundary its `Content-Type` names. Names go in quotes with no
/// quote, backslash or line end, so none can add a header to its part.
pub fn multipart(parts: &[Part]) -> (Vec<Piece>, String) {
    let boundary = format!(
        "mightyconsole-{}",
        random_bytes::<12>()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect::<String>()
    );
    let mut out = Vec::new();
    let mut text = Vec::new();
    for part in parts {
        text.extend_from_slice(format!("--{boundary}\r\n").as_bytes());
        match part {
            Part::Text(name, value) => {
                let name = super::uploads::safe_name(name);
                text.extend_from_slice(
                    format!("Content-Disposition: form-data; name=\"{name}\"\r\n\r\n").as_bytes(),
                );
                text.extend_from_slice(value.as_bytes());
            }
            Part::File(name, file) => {
                let (name, file_name) = (
                    super::uploads::safe_name(name),
                    super::uploads::safe_name(&file.name),
                );
                text.extend_from_slice(
                    format!(
                        "Content-Disposition: form-data; name=\"{name}\"; filename=\"{file_name}\"\r\nContent-Type: {}\r\n\r\n",
                        file.media_type
                    )
                    .as_bytes(),
                );
                out.push(Piece::Bytes(std::mem::take(&mut text)));
                out.push(Piece::File((*file).clone()));
            }
        }
        text.extend_from_slice(b"\r\n");
    }
    text.extend_from_slice(format!("--{boundary}--\r\n").as_bytes());
    out.push(Piece::Bytes(text));
    (out, boundary)
}

/// The media type without its parameters, in lower case.
pub fn essence(media: &str) -> String {
    media
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> Url {
        Url::parse("https://api.example/v1").unwrap()
    }

    fn values(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    }

    #[test]
    fn a_path_value_is_one_segment_under_the_base_path() {
        let got = url(
            &base(),
            "/users/{id}/posts",
            &values(&[("id", "a b/c?d#e%f")]),
            &[],
            true,
        )
        .unwrap();
        assert_eq!(
            got.as_string(),
            "https://api.example/v1/users/a%20b%2Fc%3Fd%23e%25f/posts"
        );
        for (value, encoded) in [(".", "%2E"), ("..", "%2E%2E")] {
            let got = url(&base(), "/users/{id}", &values(&[("id", value)]), &[], true).unwrap();
            assert_eq!(got.path(), format!("/v1/users/{encoded}"));
        }
        let trailing = Url::parse("https://api.example/v1/").unwrap();
        let got = url(&trailing, "/users", &BTreeMap::new(), &[], true).unwrap();
        assert_eq!(got.as_string(), "https://api.example/v1/users");
    }

    #[test]
    fn the_query_follows_in_order_and_replaces_none_in_the_base() {
        let got = url(
            &base(),
            "/search",
            &BTreeMap::new(),
            &[("q".into(), "a&b=c".into()), ("q".into(), "d e".into())],
            true,
        )
        .unwrap();
        assert_eq!(got.query(), Some("q=a%26b%3Dc&q=d+e"));
    }

    #[test]
    fn every_escape_from_the_base_url_is_refused() {
        for path in [
            "users",
            "//evil.example/x",
            "/../admin",
            "/a/../../admin",
            "/./x",
            "/a/..",
            "/http://evil.example/",
            "/@evil.example",
            "/a?b=c",
            "/a#b",
            "/a\\..\\b",
            "/%2e%2e/admin",
            "/a%2Fb",
            "/a\nb",
            "/a/{{host}}",
        ] {
            assert!(
                url(&base(), path, &BTreeMap::new(), &[], true).is_err(),
                "{path:?} was built"
            );
        }
    }

    #[test]
    fn a_path_parameter_without_a_value_is_refused() {
        let e = url(&base(), "/users/{id}", &BTreeMap::new(), &[], true).unwrap_err();
        assert_eq!(e.field, "params.path:id");
        let e = url(&base(), "/users/{id}", &values(&[("id", "")]), &[], true).unwrap_err();
        assert_eq!(e.field, "params.path:id");
    }

    /// `path` filled with the variables `pairs` and built under the base.
    fn typed(path: &str, pairs: &[(&str, &str)]) -> Result<String, Refused> {
        let mut vars = Variables::new(vec![(Source::Secret, values(pairs))]);
        let mut into = BTreeMap::new();
        let path = fill_path(path, &mut vars, &mut into)?;
        url(&base(), &path, &into, &[], true).map(|t| t.path().to_owned())
    }

    #[test]
    fn a_variable_in_a_path_is_one_encoded_part() {
        let v = [
            ("id", "4 2"),
            ("climb", "../../admin"),
            ("host", "//evil.example/x?a#b@c\\"),
            ("dot", "."),
            ("dots", ".."),
            ("coded", "%2e%2e"),
            ("empty", ""),
        ];
        let ok = |path: &str| typed(path, &v).unwrap();
        assert_eq!(ok("/users/{{id}}"), "/v1/users/4%202");
        assert_eq!(ok("/users/{{ id }}.json"), "/v1/users/4%202.json");
        assert_eq!(ok("/{{id}}/{{id}}"), "/v1/4%202/4%202");
        assert_eq!(ok("/x/{{climb}}/y"), "/v1/x/..%2F..%2Fadmin/y");
        assert_eq!(ok("/{{host}}"), "/v1/%2F%2Fevil.example%2Fx%3Fa%23b%40c%5C");
        // An escape in a value is text: its % is encoded.
        assert_eq!(ok("/{{coded}}"), "/v1/%252e%252e");
        for path in [
            "/x/{{dot}}",
            "/x/{{dots}}/y",
            "/x/{{dot}}./y",
            "/x/.{{dot}}",
            "/{{empty}}",
            "/{{id",
            "/{{no name}}",
            "{{id}}/x",
            "/../{{id}}",
        ] {
            assert!(typed(path, &v).is_err(), "{path} was built");
        }
        // A spec's template is no place for a variable.
        assert!(check_path("request.path", "/users/{{id}}").is_err());
        // One found nowhere is listed, and refuses the send later.
        let mut vars = Variables::new(Vec::new());
        fill_path("/{{gone}}", &mut vars, &mut BTreeMap::new()).unwrap();
        assert_eq!(vars.missing, ["gone"]);
    }

    #[test]
    fn a_query_as_typed_keeps_its_escapes_and_no_line_end() {
        let query = [
            ("q".to_owned(), "a%20b+c=d&e".to_owned()),
            ("flag".to_owned(), String::new()),
            ("x".to_owned(), "é #\r\nHost: evil".to_owned()),
        ];
        let got = url(&base(), "/s", &BTreeMap::new(), &query, false).unwrap();
        assert_eq!(
            got.query(),
            Some("q=a%20b+c=d&e&flag&x=%C3%A9%20%23%0D%0AHost:%20evil")
        );
    }

    #[test]
    fn a_followed_redirect_has_its_method_and_the_credential_once() {
        for (status, method, next) in [
            (301, "POST", Some("GET")),
            (302, "POST", Some("GET")),
            (303, "DELETE", Some("GET")),
            (303, "HEAD", Some("HEAD")),
            (302, "PUT", Some("PUT")),
            (307, "POST", Some("POST")),
            (308, "PURGE", Some("PURGE")),
            (300, "GET", None),
            (304, "GET", None),
            (305, "GET", None),
        ] {
            assert_eq!(redirect_method(status, method), next, "{status} {method}");
        }
        let to = |path, credential| redirect_target(&base(), path, credential).as_string();
        assert_eq!(to("/a?x=1", None), "https://api.example/v1/a?x=1");
        assert_eq!(
            to("/a?api%5Fkey=old&x=1", Some(("api_key", "k&1"))),
            "https://api.example/v1/a?x=1&api_key=k%261"
        );
        assert_eq!(
            to("/a", Some(("api_key", "k"))),
            "https://api.example/v1/a?api_key=k"
        );
    }

    #[test]
    fn methods_go_to_the_procedure_of_their_risk() {
        for m in READ_METHODS {
            assert!(check_method(m, false).is_ok());
            assert!(check_method(m, true).is_err());
        }
        for m in ["POST", "PUT", "PATCH", "DELETE"] {
            assert!(check_method(m, true).is_ok());
            assert!(check_method(m, false).is_err());
        }
        // Any valid name is a Write; a tunnel, a slip and what is no name are not sent.
        for m in ["TRACE", "PURGE", "QUERY", "purge", "M-SEARCH"] {
            assert!(check_method(m, true).is_ok(), "{m}");
            assert!(check_method(m, false).is_err(), "{m}");
        }
        for m in [
            "CONNECT",
            "connect",
            "get",
            "",
            "A B",
            "GET\r\nX: 1",
            &"X".repeat(33),
        ] {
            assert!(check_method(m, true).is_err(), "{m:?}");
            assert!(check_method(m, false).is_err(), "{m:?}");
        }
    }

    #[test]
    fn refused_headers_and_control_characters_are_refused() {
        for name in REFUSED_HEADERS.iter().chain(&["Host", "Transfer-Encoding"]) {
            assert!(check_header_name("h", name).is_err(), "{name}");
        }
        assert!(check_header_name("h", "bad name").is_err());
        assert!(check_header_name("h", "X-Request-Id").is_ok());
        assert!(check_value("h", "a\r\nX-Injected: 1").is_err());
        assert!(check_value("h", "a\tb").is_ok());
    }

    #[test]
    fn variables_resolve_in_order_and_missing_ones_are_listed() {
        let mut vars = Variables::new(vec![
            (Source::Secret, values(&[("token", "s3cret")])),
            (
                Source::Plain,
                values(&[("token", "plain"), ("user", "bob")]),
            ),
            (Source::Plain, values(&[("user", "alice"), ("host", "h")])),
        ]);
        assert_eq!(
            vars.resolve("Bearer {{token}} for {{ user }} at {{host}}"),
            "Bearer s3cret for bob at h"
        );
        assert_eq!(vars.secrets_used, ["s3cret"]);
        assert_eq!(
            vars.resolve("{{nope}} and {{x y}} and {{"),
            "{{nope}} and {{x y}} and {{"
        );
        assert_eq!(vars.missing, ["nope"]);
    }

    #[test]
    fn dynamic_values_are_made_at_send_and_listed() {
        let mut vars = Variables::new(Vec::new());
        let out = vars.resolve("{{$uuid}}|{{$randomInt}}|{{$randomEmail}}|{{$timestamp}}");
        let parts: Vec<&str> = out.split('|').collect();
        assert_eq!(parts[0].len(), 36);
        assert_eq!(&parts[0][14..15], "4");
        assert!(parts[1].parse::<u32>().unwrap() <= 1000);
        assert!(parts[2].ends_with("@example.com"));
        assert!(parts[3].parse::<u64>().unwrap() > 1_700_000_000);
        assert_eq!(vars.dynamic.len(), 4);
        assert!(vars.missing.is_empty());
        assert_eq!(Variables::new(Vec::new()).resolve("{{$nope}}"), "{{$nope}}");
    }

    #[test]
    fn a_redirect_is_followed_only_under_the_base_path() {
        let from = Url::parse("https://api.example/v1/users/1").unwrap();
        assert_eq!(
            follow_path(&base(), &from, "/v1/users/2?x=1").as_deref(),
            Some("/users/2?x=1")
        );
        assert_eq!(
            follow_path(&base(), &from, "3").as_deref(),
            Some("/users/3")
        );
        for away in [
            "https://evil.example/v1/x",
            "/v2/users",
            "/v1x",
            "http://api.example/v1/x",
            "/v1/x?t={{cardToken}}",
            "/v1/x?t=%7B%7BcardToken%7D%7D",
        ] {
            assert_eq!(follow_path(&base(), &from, away), None, "{away}");
        }
    }

    #[test]
    fn form_bodies() {
        assert_eq!(
            form_urlencoded(&[("a".into(), "1 2".into()), ("b".into(), "&".into())]),
            b"a=1+2&b=%26"
        );
        let file = super::super::uploads::Ready {
            path: "/nowhere".into(),
            name: "a\".png\r\nX: y".into(),
            media_type: "image/png".into(),
            size: 3,
        };
        let (body, boundary) = multipart(&[
            Part::Text("note".into(), "hi".into()),
            Part::File("pic".into(), &file),
        ]);
        let [Piece::Bytes(head), Piece::File(sent), Piece::Bytes(tail)] = &body[..] else {
            panic!("{body:?}");
        };
        assert_eq!(sent, &file);
        let head = String::from_utf8(head.clone()).unwrap();
        assert!(head.starts_with(&format!("--{boundary}\r\n")));
        assert!(head.contains("name=\"note\"\r\n\r\nhi\r\n"));
        assert!(head.ends_with(
            "name=\"pic\"; filename=\"a_.png__X: y\"\r\nContent-Type: image/png\r\n\r\n"
        ));
        assert_eq!(tail, format!("\r\n--{boundary}--\r\n").as_bytes());
    }
}
