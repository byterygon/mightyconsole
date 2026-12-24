//! A URL as another tool wrote it, made into a request of this API (DOC-30 §3.13): the part
//! under the base URL, matched to an endpoint by method and path.

use percent_encoding::percent_decode_str;
use serde_json::Value;

use super::super::document::operations;
use super::super::requests::{ApiItemDraft, ApiParamIn, ApiParamValue};

/// The paths `head` (a URL without its query) may stand for under `bases`, the likelier first.
fn paths(head: &str, bases: &[String]) -> Vec<String> {
    for base in bases {
        let base = base.trim_end_matches('/');
        let under = head
            .get(..base.len())
            .filter(|p| !base.is_empty() && p.eq_ignore_ascii_case(base))
            .map(|_| &head[base.len()..]);
        if let Some(rest) = under.filter(|r| r.is_empty() || r.starts_with('/')) {
            return vec![rooted(rest)];
        }
    }
    let path = if let Some(rest) = head.strip_prefix("{{") {
        rest.split_once("}}").map_or(head, |(_, after)| after)
    } else if let Some((_, after)) = head.split_once("://") {
        after.find('/').map_or("", |at| &after[at..])
    } else if head.starts_with('/') {
        head
    } else {
        // `example.com/users`, `localhost:8080/users`: a host without its scheme.
        let first = &head[..head.find('/').unwrap_or(head.len())];
        if first.contains('.') || first.contains(':') || first == "localhost" {
            &head[first.len()..]
        } else {
            head
        }
    };
    let full = rooted(path);
    // A base URL's own path in front of the endpoint's is not part of it.
    let mut out: Vec<String> = bases
        .iter()
        .filter_map(|base| {
            let (_, after) = base.split_once("://")?;
            let prefix = after[after.find('/')?..].trim_end_matches('/');
            let rest = full.strip_prefix(prefix)?;
            (!prefix.is_empty() && (rest.is_empty() || rest.starts_with('/'))).then(|| rooted(rest))
        })
        .take(1)
        .collect();
    out.push(full);
    out
}

fn rooted(path: &str) -> String {
    format!("/{}", path.trim_start_matches('/'))
}

fn decoded(segment: &str) -> String {
    percent_decode_str(segment).decode_utf8_lossy().into_owned()
}

/// The name a segment stands a value in for (`:id`, `{id}` or `{{id}}`) and whether it is a
/// variable.
fn placeholder(segment: &str) -> Option<(&str, bool)> {
    if let Some(name) = segment
        .strip_prefix("{{")
        .and_then(|s| s.strip_suffix("}}"))
    {
        return Some((name.trim(), true));
    }
    segment
        .strip_prefix(':')
        .or_else(|| segment.strip_prefix('{').and_then(|s| s.strip_suffix('}')))
        .filter(|name| !name.is_empty())
        .map(|name| (name, false))
}

/// The value of the parameter `segment` fills: a variable stays, a named placeholder takes the
/// value the file gives it, anything else is itself.
fn value_of(segment: &str, given: &[ApiParamValue]) -> String {
    match placeholder(segment) {
        Some((_, true)) => segment.to_owned(),
        Some((name, false)) => given
            .iter()
            .find(|p| p.name == name)
            .map(|p| p.value.clone())
            .unwrap_or_default(),
        None => decoded(segment),
    }
}

/// An endpoint a path matches: its key, its path template and the path parameters' values.
type Match = (String, String, Vec<(String, String)>);

/// The endpoint of `method` that `path` matches, the one with the most literal segments.
fn endpoint(spec: &Value, method: &str, path: &str, given: &[ApiParamValue]) -> Option<Match> {
    let segments: Vec<&str> = path.split('/').collect();
    let mut best: Option<(usize, Match)> = None;
    'ops: for op in operations(spec) {
        let template: Vec<&str> = op.path.split('/').collect();
        if !op.method.eq_ignore_ascii_case(method) || template.len() != segments.len() {
            continue;
        }
        let (mut literal, mut values) = (0, Vec::new());
        for (t, s) in template.iter().zip(&segments) {
            let parameter = t.split_once('{').and_then(|(pre, rest)| {
                let (name, post) = rest.split_once('}')?;
                Some((pre, name, post))
            });
            match parameter {
                None if *t == *s || *t == decoded(s) => literal += 1,
                None => continue 'ops,
                // A whole segment, or `{name}.json`: what is around the parameter must be there.
                Some((pre, name, post)) => {
                    let inner = if pre.is_empty() && post.is_empty() {
                        Some(*s)
                    } else {
                        s.strip_prefix(pre).and_then(|r| r.strip_suffix(post))
                    };
                    match inner.filter(|i| !i.is_empty()) {
                        Some(inner) => values.push((name.to_owned(), value_of(inner, given))),
                        None => continue 'ops,
                    }
                }
            }
        }
        if best.as_ref().is_none_or(|(n, _)| literal > *n) {
            let found = (op.key.clone(), op.path.to_owned(), values);
            best = Some((literal, found));
        }
    }
    best.map(|(_, found)| found)
}

fn param(location: ApiParamIn, name: String, value: String) -> ApiParamValue {
    ApiParamValue {
        location,
        name,
        value,
        send_anyway: false,
        off: false,
    }
}

/// Turns `draft`, whose `path` is a URL as the file wrote it, into a request of this API: its
/// path under `bases`, its query as params, and the endpoint it matches. A request that matches
/// none is kept outside the spec, its placeholders as path parameters so it can still be sent.
pub fn resolve(draft: &mut ApiItemDraft, bases: &[String], spec: Option<&Value>) {
    let raw = draft.path.take().unwrap_or_default();
    let raw = raw.split('#').next().unwrap_or_default().trim();
    let (head, query) = raw.split_once('?').unwrap_or((raw, ""));
    for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
        draft.params.push(param(
            ApiParamIn::Query,
            name.into_owned(),
            value.into_owned(),
        ));
    }
    let (given, mut params): (Vec<_>, Vec<_>) = std::mem::take(&mut draft.params)
        .into_iter()
        .partition(|p| p.location == ApiParamIn::Path);
    let method = draft.method.clone().unwrap_or_default();
    let candidates = paths(head, bases);
    let found = spec.and_then(|s| {
        candidates
            .iter()
            .find_map(|p| endpoint(s, &method, p, &given))
    });
    let mut path_values = Vec::new();
    match found {
        Some((key, template, values)) => {
            draft.endpoint = Some(key);
            draft.path = Some(template);
            path_values.extend(
                values
                    .into_iter()
                    .map(|(n, v)| param(ApiParamIn::Path, n, v)),
            );
        }
        None => {
            draft.endpoint = None;
            let segments: Vec<String> = candidates[0]
                .split('/')
                .map(|s| match placeholder(s) {
                    Some((name, _)) => {
                        let value = value_of(s, &given);
                        path_values.push(param(ApiParamIn::Path, name.to_owned(), value));
                        format!("{{{name}}}")
                    }
                    None => s.to_owned(),
                })
                .collect();
            draft.path = Some(segments.join("/"));
        }
    }
    path_values.append(&mut params);
    draft.params = path_values;
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::super::blank;
    use super::*;

    fn spec() -> Value {
        let op = json!({ "responses": {} });
        json!({ "openapi": "3.0.3", "info": { "title": "t", "version": "1" }, "paths": {
            "/users/{id}": { "get": op },
            "/users/me": { "get": op },
            "/files/{name}.json": { "get": op },
        } })
    }

    fn resolved(method: &str, url: &str, given: &[(&str, &str)]) -> (Option<String>, String) {
        let mut draft = blank("r");
        draft.method = Some(method.into());
        draft.path = Some(url.into());
        for (name, value) in given {
            draft
                .params
                .push(param(ApiParamIn::Path, (*name).into(), (*value).into()));
        }
        let bases = ["https://api.example/v1".to_owned()];
        resolve(&mut draft, &bases, Some(&spec()));
        let params: Vec<String> = draft
            .params
            .iter()
            .map(|p| format!("{}:{}={}", p.location.as_str(), p.name, p.value))
            .collect();
        let at = format!("{} {}", draft.path.unwrap(), params.join(" "));
        (draft.endpoint, at.trim_end().to_owned())
    }

    #[test]
    fn urls_match_endpoints_by_method_and_path() {
        let users = Some("GET /users/{}".to_owned());
        for (url, given, endpoint, want) in [
            // Under the base URL, and a literal fills the parameter.
            (
                "https://api.example/v1/users/a%20b?x=1+2#top",
                &[][..],
                users.clone(),
                "/users/{id} path:id=a b query:x=1 2",
            ),
            // A variable in front, with or without the base's path.
            (
                "{{baseUrl}}/users/:userId",
                &[("userId", "7")][..],
                users.clone(),
                "/users/{id} path:id=7",
            ),
            (
                "{{host}}/v1/users/{{uid}}",
                &[][..],
                users.clone(),
                "/users/{id} path:id={{uid}}",
            ),
            // The more literal endpoint wins.
            (
                "https://other.example/v1/users/me",
                &[][..],
                Some("GET /users/me".into()),
                "/users/me",
            ),
            (
                "api.example/files/report.json",
                &[][..],
                Some("GET /files/{}.json".into()),
                "/files/{name}.json path:name=report",
            ),
            // Nothing matches: kept, with its placeholders as path parameters.
            (
                "{{baseUrl}}/orders/:id/{{kind}}",
                &[("id", "3")][..],
                None,
                "/orders/{id}/{kind} path:id=3 path:kind={{kind}}",
            ),
            ("https://api.example/v1", &[][..], None, "/"),
        ] {
            assert_eq!(
                resolved("GET", url, given),
                (endpoint, want.to_owned()),
                "{url}"
            );
        }
        assert_eq!(
            resolved("DELETE", "/users/1", &[]).0,
            None,
            "the method counts"
        );
    }
}
