//! A cURL command line, as a browser's "Copy as cURL" or a person writes it (DOC-30 §3.16).
//! Only what makes a request is read; a file it names (`@path`) is not on this server.

use std::collections::VecDeque;

use base64::Engine as _;

use super::super::requests::{ApiItemDraft, ApiParamIn};
use super::{Imported, blank, body, field, file_ref, header, param, unreadable};
use crate::store::api_mine::MineError;

/// Flags that take a value we have no use for.
const SKIPPED: [&str; 12] = [
    "-o",
    "--output",
    "-m",
    "--max-time",
    "--connect-timeout",
    "-x",
    "--proxy",
    "--cacert",
    "--cert",
    "--key",
    "--retry",
    "-w",
];
/// Short flags that take a value.
const SHORT_VALUE: &str = "XHdFubAeomxwET";

/// `$'…'` (what Chrome writes for a body with quotes or newlines) as a quoted word a shell
/// splitter reads.
fn ansi_c(command: &str) -> String {
    let mut out = String::with_capacity(command.len());
    let mut chars = command.chars().peekable();
    // The quote we are inside, if any: `$'` is only special outside quotes.
    let mut quote = None;
    while let Some(c) = chars.next() {
        match (quote, c) {
            (None, '$') if chars.peek() == Some(&'\'') => {
                chars.next();
                let mut word = String::new();
                while let Some(c) = chars.next() {
                    match c {
                        '\'' => break,
                        '\\' => match chars.next() {
                            Some('n') => word.push('\n'),
                            Some('r') => word.push('\r'),
                            Some('t') => word.push('\t'),
                            Some(code @ ('x' | 'u')) => {
                                let digits = if code == 'x' { 2 } else { 4 };
                                let hex: String = chars.by_ref().take(digits).collect();
                                let decoded = u32::from_str_radix(&hex, 16).ok();
                                word.extend(decoded.and_then(char::from_u32));
                            }
                            Some(other) => word.push(other),
                            None => {}
                        },
                        c => word.push(c),
                    }
                }
                out.push('\'');
                out.push_str(&word.replace('\'', r"'\''"));
                out.push('\'');
                continue;
            }
            (None, '\\') => {
                out.push(c);
                out.extend(chars.next());
                continue;
            }
            (None, '\'' | '"') => quote = Some(c),
            (Some('"'), '\\') => {
                out.push(c);
                out.extend(chars.next());
                continue;
            }
            (Some(q), c) if q == c => quote = None,
            _ => {}
        }
        out.push(c);
    }
    out
}

fn encoded(value: &str) -> String {
    url::form_urlencoded::byte_serialize(value.as_bytes()).collect()
}

/// The request of `command`, its URL as written in `path`, and how many files it names.
pub fn parse(command: &str) -> Result<(ApiItemDraft, u32), MineError> {
    let words = shlex::split(&ansi_c(command.trim()))
        .ok_or_else(|| unreadable("a quote of the command does not end"))?;
    let mut words: VecDeque<String> = words.into();
    if !words
        .pop_front()
        .is_some_and(|w| w == "curl" || w == "curl.exe")
    {
        return Err(unreadable("a cURL command starts with curl"));
    }
    let mut draft = blank("");
    let (mut method, mut url) = (None, None);
    let mut data: Vec<String> = Vec::new();
    let mut form = body("multipart/form-data");
    let (mut files, mut get) = (0, false);
    while let Some(word) = words.pop_front() {
        if !word.starts_with('-') || word.len() < 2 {
            url.get_or_insert(word);
            continue;
        }
        let (flag, attached) = if word.starts_with("--") {
            match word.split_once('=') {
                Some((flag, value)) => (flag.to_owned(), Some(value.to_owned())),
                None => (word, None),
            }
        } else {
            // `-XPOST` carries its value; `-sSL` is three flags.
            let letter = word.chars().nth(1).unwrap_or('-');
            let rest = word[1 + letter.len_utf8()..].to_owned();
            let attached = (SHORT_VALUE.contains(letter) && !rest.is_empty()).then(|| rest.clone());
            if attached.is_none() && !rest.is_empty() {
                words.push_front(format!("-{rest}"));
            }
            (format!("-{letter}"), attached)
        };
        let mut value = || {
            attached
                .clone()
                .or_else(|| words.pop_front())
                .unwrap_or_default()
        };
        match flag.as_str() {
            "-X" | "--request" => method = Some(value()),
            "--url" => url = Some(value()),
            "-H" | "--header" => {
                if let Some((name, value)) = value().split_once(':') {
                    draft
                        .headers
                        .push(header(name.trim(), value.trim().to_owned()));
                }
            }
            "-d" | "--data" | "--data-ascii" | "--data-binary" | "--data-raw" | "--json" => {
                let value = value();
                if flag == "--json" {
                    let json = "application/json".to_owned();
                    draft.headers.push(header("Content-Type", json.clone()));
                    draft.headers.push(header("Accept", json));
                }
                if value.starts_with('@') && flag != "--data-raw" {
                    files += 1;
                } else {
                    data.push(value);
                }
            }
            "--data-urlencode" => {
                let value = value();
                data.push(match value.split_once('=') {
                    Some(("", content)) => encoded(content),
                    Some((name, content)) => format!("{name}={}", encoded(content)),
                    None => encoded(&value),
                });
            }
            "-F" | "--form" | "--form-string" => {
                let value = value();
                let (name, content) = value.split_once('=').unwrap_or((&value, ""));
                let mut one = field(name, content.to_owned());
                let file = content.strip_prefix(['@', '<']);
                if let Some(path) = file.filter(|_| flag != "--form-string") {
                    one.value = String::new();
                    one.file = Some(file_ref(path.split(';').next().unwrap_or(path)));
                    files += 1;
                }
                form.form.push(one);
            }
            "-u" | "--user" => {
                let basic = base64::engine::general_purpose::STANDARD.encode(value());
                draft
                    .headers
                    .push(header("Authorization", format!("Basic {basic}")));
            }
            "--oauth2-bearer" => {
                let token = value();
                draft
                    .headers
                    .push(header("Authorization", format!("Bearer {token}")));
            }
            "-b" | "--cookie" => {
                // A file of cookies unless it holds `name=value`.
                let value = value();
                if value.contains('=') {
                    draft.headers.push(header("Cookie", value));
                }
            }
            "-A" | "--user-agent" => draft.headers.push(header("User-Agent", value())),
            "-e" | "--referer" => draft.headers.push(header("Referer", value())),
            "-T" | "--upload-file" => {
                value();
                files += 1;
                method.get_or_insert_with(|| "PUT".to_owned());
            }
            "-I" | "--head" => {
                method.get_or_insert_with(|| "HEAD".to_owned());
            }
            "-G" | "--get" => get = true,
            "-E" => {
                value();
            }
            other if SKIPPED.contains(&other) || other == "--write-out" => {
                value();
            }
            _ => {}
        }
    }
    let mut url = url.ok_or_else(|| unreadable("the command names no URL"))?;
    let sent = !data.is_empty() || !form.form.is_empty();
    if get && !data.is_empty() {
        let joint = if url.contains('?') { '&' } else { '?' };
        url.push(joint);
        url.push_str(&data.join("&"));
        data.clear();
    }
    draft.method = Some(method.unwrap_or_else(|| {
        let post = sent && !get;
        if post { "POST" } else { "GET" }.to_owned()
    }));
    if !form.form.is_empty() {
        draft.body = Some(form);
    } else if !data.is_empty() {
        draft.body = Some(data_body(&draft, data.join("&")));
    }
    // The query, split into rows here so a pasted command fills the Params tab.
    if let Some((head, query)) = url.split_once('?') {
        let query = query.split('#').next().unwrap_or_default();
        for (name, value) in url::form_urlencoded::parse(query.as_bytes()) {
            draft
                .params
                .push(param(ApiParamIn::Query, &name, value.into_owned()));
        }
        url = head.to_owned();
    }
    draft.path = Some(url);
    Ok((draft, files))
}

/// What `-d` sends: form rows when it is urlencoded pairs, else the text as written.
fn data_body(draft: &ApiItemDraft, data: String) -> super::super::requests::ApiBody {
    const FORM: &str = "application/x-www-form-urlencoded";
    let declared = draft
        .headers
        .iter()
        .find(|h| h.name.eq_ignore_ascii_case("content-type"))
        .map(|h| h.value.clone());
    // curl says urlencoded when no type is given.
    let media = declared.unwrap_or_else(|| FORM.to_owned());
    let mut made = body(&media);
    let pairs = media.starts_with(FORM)
        && !data.trim_start().starts_with(['{', '['])
        && data.split('&').all(|p| p.contains('='));
    if pairs {
        made.form = url::form_urlencoded::parse(data.as_bytes())
            .map(|(name, value)| field(&name, value.into_owned()))
            .collect();
    } else {
        made.text = data;
    }
    made
}

/// A cURL command given as a file: one request.
pub fn read(command: &str) -> Result<Imported, MineError> {
    let (draft, files) = parse(command)?;
    let mut out = Imported {
        items: vec![draft],
        ..Imported::default()
    };
    out.dropped.files = files;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn heads(draft: &ApiItemDraft) -> Vec<String> {
        draft
            .headers
            .iter()
            .map(|h| format!("{}: {}", h.name, h.value))
            .collect()
    }

    #[test]
    fn a_command_becomes_a_request() {
        let (draft, files) = parse(
            "curl -sSLXPUT 'https://a.example/v1/users/7?full=1&q=a+b' \\\n  \
             -H 'Accept: application/json' -u 'a:b' \\\n  \
             --data-raw $'{\"name\": \"it\\'s\\n\"}' --compressed -o out.json",
        )
        .unwrap();
        assert_eq!(draft.method.as_deref(), Some("PUT"));
        assert_eq!(draft.path.as_deref(), Some("https://a.example/v1/users/7"));
        let params: Vec<_> = draft
            .params
            .iter()
            .map(|p| (p.name.as_str(), p.value.as_str()))
            .collect();
        assert_eq!(params, [("full", "1"), ("q", "a b")]);
        assert_eq!(
            heads(&draft),
            ["Accept: application/json", "Authorization: Basic YTpi"]
        );
        assert_eq!(draft.body.unwrap().text, "{\"name\": \"it's\n\"}");
        assert_eq!(files, 0);
    }

    #[test]
    fn data_form_and_get() {
        let (draft, _) = parse("curl a.example/x -d a=1 --data-urlencode 'b=x y'").unwrap();
        assert_eq!(draft.method.as_deref(), Some("POST"));
        let form: Vec<_> = draft
            .body
            .unwrap()
            .form
            .into_iter()
            .map(|f| (f.name, f.value))
            .collect();
        assert_eq!(form, [("a".into(), "1".into()), ("b".into(), "x y".into())]);

        let (draft, files) = parse("curl a.example/x -F n=1 -F doc=@/tmp/a.pdf").unwrap();
        let body = draft.body.unwrap();
        assert_eq!(body.media_type, "multipart/form-data");
        assert_eq!(body.form[1].file.as_ref().unwrap().file_name, "a.pdf");
        assert_eq!(files, 1);

        let (draft, _) = parse("curl -G a.example/x -d a=1").unwrap();
        assert_eq!(draft.method.as_deref(), Some("GET"));
        assert!(draft.body.is_none());
        assert_eq!(draft.params[0].value, "1");

        let (draft, files) = parse("curl a.example/x -d @body.json -I").unwrap();
        assert_eq!(draft.method.as_deref(), Some("HEAD"));
        assert_eq!(files, 1);

        for bad in ["wget a.example", "curl 'open", "curl -s"] {
            assert!(parse(bad).is_err(), "{bad}");
        }
    }
}
