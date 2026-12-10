//! What a Swagger UI page says about its spec (DOC-30 §3.2 step 3), read from its text: no
//! script runs. The shapes are the ones of `lab/tools/labtools/api_pages` (captured pages).

use serde_json::{Map, Value};

/// A script of a page, in the page's order.
#[derive(Debug, PartialEq, Eq)]
pub enum Script {
    Inline(String),
    /// Its `src`, as written.
    Source(String),
}

/// One of the specs a page lists (`urls`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Named {
    pub name: String,
    pub url: String,
}

/// What a script names. Swagger UI's own order of precedence is the fields' order.
#[derive(Debug, Default, PartialEq)]
pub struct Config {
    pub config_url: Option<String>,
    pub urls: Vec<Named>,
    /// The document itself (`swaggerDoc`, @nestjs/swagger).
    pub document: Option<Value>,
    pub url: Option<String>,
}

impl Config {
    pub fn is_empty(&self) -> bool {
        *self == Config::default()
    }

    /// The `url` or `urls` of a configuration fetched as JSON (springdoc's `swagger-config`).
    pub fn from_json(value: &Value) -> Config {
        let text = |v: &Value| v.as_str().filter(|s| !s.is_empty()).map(str::to_owned);
        Config {
            config_url: None,
            urls: value["urls"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|u| {
                    let url = text(&u["url"])?;
                    let name = text(&u["name"]).unwrap_or_else(|| url.clone());
                    Some(Named { name, url })
                })
                .collect(),
            document: None,
            url: text(&value["url"]),
        }
    }
}

/// The scripts of `html`.
pub fn scripts(html: &str) -> Vec<Script> {
    // Only ASCII letters change, so the places in `low` are the places in `html`.
    let low = html.to_ascii_lowercase();
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(next) = low[at..].find('<').map(|n| at + n) {
        if low[next..].starts_with("<!--") {
            match low[next..].find("-->") {
                Some(end) => at = next + end + 3,
                None => break,
            }
            continue;
        }
        let tag = &low[next..];
        if !tag.starts_with("<script")
            || !tag[7..].starts_with(|c: char| c.is_ascii_whitespace() || c == '>' || c == '/')
        {
            at = next + 1;
            continue;
        }
        let Some(open) = tag.find('>').map(|n| next + n) else {
            break;
        };
        let end = low[open..].find("</script").map_or(low.len(), |n| open + n);
        match source(&html[next..open]) {
            Some(src) => out.push(Script::Source(src)),
            None => out.push(Script::Inline(html[open + 1..end].to_owned())),
        }
        at = end.max(open + 1);
    }
    out
}

/// The `src` attribute of a tag.
fn source(tag: &str) -> Option<String> {
    let low = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(at) = low[from..].find("src").map(|n| from + n) {
        from = at + 3;
        let alone = low[..at].ends_with(|c: char| c.is_ascii_whitespace() || c == '"' || c == '\'');
        let Some(value) = tag[at + 3..].trim_start().strip_prefix('=') else {
            continue;
        };
        if !alone {
            continue;
        }
        let value = value.trim_start();
        let text = match value.chars().next()? {
            quote @ ('"' | '\'') => value[1..].split(quote).next()?,
            _ => value.split(|c: char| c.is_ascii_whitespace()).next()?,
        };
        return Some(text.trim().replace("&amp;", "&"));
    }
    None
}

/// What `script` names: the first of each kind.
pub fn config(script: &str) -> Config {
    let tokens = tokens(script);
    let mut out = Config::default();
    let mut i = 0;
    while i < tokens.len() {
        // `configObject = JSON.parse('{…}')` (Swashbuckle before 10): JSON inside a string.
        if let Token::Text(text) = &tokens[i].kind
            && text.trim_start().starts_with('{')
            && let Ok(value) = serde_json::from_str::<Value>(text)
        {
            out.fill(Config::from_json(&value));
            i += 1;
            continue;
        }
        let key = match &tokens[i].kind {
            Token::Word(w) | Token::Text(w) => w.as_str(),
            Token::Sign(_) => "",
        };
        let colon = matches!(tokens.get(i + 1), Some(t) if t.kind == Token::Sign(':'));
        let Some(value) = tokens.get(i + 2).filter(|_| colon) else {
            i += 1;
            continue;
        };
        match (key, &value.kind) {
            ("configUrl", Token::Text(url)) if !url.is_empty() => {
                out.config_url.get_or_insert_with(|| url.clone());
                i += 3;
            }
            ("url", Token::Text(url)) if !url.is_empty() => {
                out.url.get_or_insert_with(|| url.clone());
                i += 3;
            }
            ("urls", Token::Sign('[')) => {
                let (found, end) = named(&tokens, i + 3);
                if out.urls.is_empty() {
                    out.urls = found;
                }
                i = end;
            }
            ("swaggerDoc", Token::Sign('{')) => {
                let mut read =
                    serde_json::Deserializer::from_str(&script[value.at..]).into_iter::<Value>();
                let found = read.next().and_then(Result::ok);
                let end = value.at + read.byte_offset();
                if out.document.is_none() {
                    out.document = found;
                }
                // Nothing inside the document is configuration.
                i += 3;
                while tokens.get(i).is_some_and(|t| t.at < end) {
                    i += 1;
                }
            }
            _ => i += 1,
        }
    }
    out
}

impl Config {
    fn fill(&mut self, other: Config) {
        if self.urls.is_empty() {
            self.urls = other.urls;
        }
        self.url = self.url.take().or(other.url);
        self.config_url = self.config_url.take().or(other.config_url);
    }
}

/// The `{ url, name }` objects of an array whose `[` is just before `at`, and where it ends.
fn named(tokens: &[At], at: usize) -> (Vec<Named>, usize) {
    let mut out = Vec::new();
    let mut entry: Map<String, Value> = Map::new();
    let mut open = 1;
    let mut i = at;
    while i < tokens.len() && open > 0 {
        match &tokens[i].kind {
            Token::Sign('[' | '{') => open += 1,
            Token::Sign(c @ (']' | '}')) => {
                open -= 1;
                if *c == '}' {
                    let one = serde_json::json!({ "urls": [std::mem::take(&mut entry)] });
                    out.append(&mut Config::from_json(&one).urls);
                }
            }
            Token::Word(key) | Token::Text(key) => {
                if let (Some(colon), Some(value)) = (tokens.get(i + 1), tokens.get(i + 2))
                    && colon.kind == Token::Sign(':')
                    && let Token::Text(value) = &value.kind
                {
                    entry.insert(key.clone(), value.clone().into());
                    i += 2;
                }
            }
            Token::Sign(_) => {}
        }
        i += 1;
    }
    (out, i)
}

#[derive(Debug, PartialEq)]
enum Token {
    /// A name or a number.
    Word(String),
    /// A string's content, its escapes read.
    Text(String),
    Sign(char),
}

struct At {
    at: usize,
    kind: Token,
}

/// The tokens of JavaScript this module needs: names, strings and signs; comments are skipped.
///
/// shortcut: a regular expression holding a quote reads as the start of a string, which at worst
/// hides what follows on its line; a real lexer when a framework's page needs one.
fn tokens(script: &str) -> Vec<At> {
    let mut out = Vec::new();
    let mut chars = script.char_indices().peekable();
    while let Some((at, c)) = chars.next() {
        match c {
            '/' if script[at..].starts_with("//") => {
                while chars.next_if(|(_, c)| *c != '\n').is_some() {}
            }
            '/' if script[at..].starts_with("/*") => {
                let end = script[at + 2..]
                    .find("*/")
                    .map_or(script.len(), |n| at + 2 + n + 2);
                while chars.next_if(|(i, _)| *i < end).is_some() {}
            }
            '"' | '\'' | '`' => {
                let mut text = String::new();
                let mut closed = false;
                while let Some((_, d)) = chars.next() {
                    match d {
                        _ if d == c => {
                            closed = true;
                            break;
                        }
                        // Not a string after all.
                        '\n' if c != '`' => break,
                        '\\' => escape(&mut chars, &mut text),
                        _ => text.push(d),
                    }
                }
                // A template with values in it names nothing.
                if closed && !(c == '`' && text.contains("${")) {
                    out.push(At {
                        at,
                        kind: Token::Text(text),
                    });
                }
            }
            _ if c.is_alphanumeric() || c == '_' || c == '$' => {
                let mut word = String::from(c);
                while let Some((_, d)) =
                    chars.next_if(|(_, d)| d.is_alphanumeric() || *d == '_' || *d == '$')
                {
                    word.push(d);
                }
                out.push(At {
                    at,
                    kind: Token::Word(word),
                });
            }
            _ if c.is_whitespace() => {}
            _ => out.push(At {
                at,
                kind: Token::Sign(c),
            }),
        }
    }
    out
}

fn escape(chars: &mut std::iter::Peekable<std::str::CharIndices<'_>>, text: &mut String) {
    let Some((_, c)) = chars.next() else {
        return;
    };
    let digits = match c {
        'n' => return text.push('\n'),
        'r' => return text.push('\r'),
        't' => return text.push('\t'),
        '\n' => return,
        'u' => 4,
        'x' => 2,
        other => return text.push(other),
    };
    let mut code = 0;
    for _ in 0..digits {
        let Some((_, d)) = chars.next_if(|(_, d)| d.is_ascii_hexdigit()) else {
            return;
        };
        code = code * 16 + d.to_digit(16).unwrap_or(0);
    }
    text.push(char::from_u32(code).unwrap_or('\u{fffd}'));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn url(script: &str) -> Option<String> {
        config(script).url
    }

    #[test]
    fn scripts_are_found_in_order_and_comments_are_not() {
        let html = r#"<!-- <script src="no.js"></script> --><SCRIPT data-src="x" src = './a.js?b=1&amp;c=2'></SCRIPT>
            <scripted></scripted><script>let a = "<b>";</script><script src=b.js defer></script>"#;
        assert_eq!(
            scripts(html),
            [
                Script::Source("./a.js?b=1&c=2".into()),
                Script::Inline("let a = \"<b>\";".into()),
                Script::Source("b.js".into()),
            ]
        );
        assert_eq!(scripts("<script>open"), [Script::Inline("open".into())]);
        assert!(scripts("<script").is_empty());
    }

    #[test]
    fn strings_comments_and_other_keys_do_not_mislead() {
        assert_eq!(url("a({ url: '/x.json' })").as_deref(), Some("/x.json"));
        assert_eq!(
            url("a({ \"url\" : \"\\/x\\u002ejson\" })").as_deref(),
            Some("/x.json")
        );
        assert_eq!(
            url("// url: '/no'\n/* url: '/no' */ a({ url: `/yes` })").as_deref(),
            Some("/yes")
        );
        assert_eq!(
            url("a({ url: `${base}/x`, baseurl: '/no', url2: '/no' })"),
            None
        );
        assert_eq!(url("a({ url: location.origin + '/x' })"), None);
        assert_eq!(url("say('url: /no')"), None);
    }

    #[test]
    fn several_definitions_are_read_as_javascript_or_json() {
        let want = [
            Named {
                name: "One".into(),
                url: "/1".into(),
            },
            Named {
                name: "/2".into(),
                url: "/2".into(),
            },
        ];
        for script in [
            "ui({ urls: [{ url: '/1', name: 'One' }, { url: '/2' }], url: '/0' })",
            "var c = JSON.parse('{\"urls\":[{\"url\":\"/1\",\"name\":\"One\"},{\"url\":\"/2\"}],\"url\":\"/0\"}');",
        ] {
            let got = config(script);
            assert_eq!(got.urls, want, "{script}");
            assert_eq!(got.url.as_deref(), Some("/0"));
        }
    }

    #[test]
    fn nothing_inside_an_inline_document_is_configuration() {
        let got = config(
            "let o = { swaggerDoc: {\"openapi\":\"3.0.0\",\"x\":{\"url\":\"/no\"}}, configUrl: '/c' }",
        );
        assert_eq!(got.url, None);
        assert_eq!(got.config_url.as_deref(), Some("/c"));
        assert_eq!(got.document.unwrap()["openapi"], "3.0.0");
    }
}
