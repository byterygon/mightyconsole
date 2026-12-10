//! From a Swagger UI link to the spec (DOC-30 §3.2): the first step that gives a spec wins. The
//! network is behind [`Fetch`], so the rules are tested on captured pages
//! (`tests/api_discovery.rs`).

use std::collections::HashSet;
use std::future::Future;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use url::Url;

use super::document::{self, Document, MAX_DOCUMENT_BYTES, ReadError};
use super::page::{self, Config, Named, Script};

/// Fetches of one discovery.
pub const MAX_FETCHES: usize = 16;
/// Redirects followed in one fetch.
pub const MAX_REDIRECTS: usize = 5;
/// An HTML page or a script.
pub const MAX_PAGE_BYTES: usize = 1024 * 1024;

pub const ACCEPT: &str = "application/json, application/yaml;q=0.9, text/html;q=0.8, */*;q=0.5";

/// An answer, its redirects followed.
#[derive(Debug, Clone, Default)]
pub struct Answer {
    /// Where the answer came from, after its redirects.
    pub url: Option<Url>,
    pub status: u16,
    pub content_type: String,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub body: Vec<u8>,
}

/// Why there is no answer, in words that carry no credential.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FetchError {
    Unreachable(String),
    OverLimit(String),
}

/// GET through the API's Reached from, the outbound policy and verified TLS.
pub trait Fetch: Sync {
    fn get(&self, url: &Url) -> impl Future<Output = Result<Answer, FetchError>> + Send;
}

/// The size an answer of `content_type` may have.
pub fn max_bytes(content_type: &str) -> usize {
    let low = content_type.to_ascii_lowercase();
    if low.contains("html") || low.contains("javascript") {
        MAX_PAGE_BYTES
    } else {
        MAX_DOCUMENT_BYTES
    }
}

/// How the spec was found.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiFoundVia {
    /// The link is the spec.
    Link,
    /// `url=` or `configUrl=` in the link.
    Query,
    /// Named by the page or its scripts.
    Page,
    /// Named by a configuration the page or the link points to (springdoc's `swagger-config`).
    Config,
    /// Written in one of the page's scripts.
    Inline,
    /// At a path a framework uses.
    WellKnown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiTriedReason {
    /// It answered `status`.
    Status,
    /// An HTML page that names no spec, nor do its scripts.
    NothingNamed,
    /// An answer that is not an OpenAPI document this server reads.
    NotASpec,
    OverLimit,
    /// No answer: refused, not resolved, not allowed, TLS.
    Unreachable,
}

/// An address the discovery tried that did not give the spec.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTried {
    pub url: String,
    pub reason: ApiTriedReason,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub detail: Option<String>,
}

/// One of the specs a page lists.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiDefinition {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone)]
pub struct FoundSpec {
    /// What a sync fetches. Of a document written in a script, the script.
    pub url: Url,
    pub via: ApiFoundVia,
    /// The definition followed, when the page lists several.
    pub definition: Option<String>,
    pub document: Document,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
}

#[derive(Debug, Clone)]
pub enum Outcome {
    Spec(Box<FoundSpec>),
    /// Several, and none of them was picked (or the picked one is not listed any more).
    Definitions(Vec<ApiDefinition>),
    Nothing,
}

#[derive(Debug, Clone)]
pub struct Discovery {
    pub outcome: Outcome,
    /// In the order tried, the one that gave the spec left out.
    pub tried: Vec<ApiTried>,
    pub fetches: usize,
}

/// The document of an answer: the spec itself, or the one written in a script
/// (`swagger-ui-init.js`), which is what a sync of such a page reads again.
pub fn read_answer(answer: &Answer) -> Result<Document, ReadError> {
    let read = document::read(&answer.body);
    if let Err(ReadError::NotASpec(_)) = &read
        && answer.body.len() <= MAX_PAGE_BYTES
        && let Ok(script) = std::str::from_utf8(&answer.body)
        && script.contains("swaggerDoc")
    {
        let scripts = match page::scripts(script) {
            found if found.is_empty() => vec![Script::Inline(script.to_owned())],
            found => found,
        };
        for script in scripts {
            if let Script::Inline(text) = script
                && let Some(inline) = page::config(&text).document
            {
                return document::from_value(inline);
            }
        }
    }
    read
}

/// Finds the spec behind `link`. `definition` is the one picked when the page lists several:
/// with one, only that one is followed, never another spec of the same host.
pub async fn discover(fetch: &impl Fetch, link: &Url, definition: Option<&str>) -> Discovery {
    let mut walk = Walk {
        fetch,
        definition,
        seen: HashSet::new(),
        tried: Vec::new(),
        fetches: 0,
    };
    let outcome = walk.run(link).await.unwrap_or(Outcome::Nothing);
    Discovery {
        outcome,
        tried: walk.tried,
        fetches: walk.fetches,
    }
}

struct Walk<'a, F> {
    fetch: &'a F,
    definition: Option<&'a str>,
    seen: HashSet<String>,
    tried: Vec<ApiTried>,
    fetches: usize,
}

impl<F: Fetch> Walk<'_, F> {
    async fn run(&mut self, link: &Url) -> Option<Outcome> {
        let link = without_fragment(link.clone());
        let answer = self.get(&link).await;
        // 1. The link is the spec.
        if let Some(answer) = &answer
            && let Some(found) = self.read(&link, answer, ApiFoundVia::Link)
        {
            return Some(found);
        }
        let base = answer
            .as_ref()
            .and_then(|a| a.url.clone())
            .unwrap_or_else(|| link.clone());
        // 2. The link names it.
        let asked = |name: &str| {
            link.query_pairs()
                .find(|(k, v)| k == name && !v.is_empty())
                .map(|(_, v)| v.into_owned())
        };
        let named = Config {
            config_url: asked("configUrl"),
            url: asked("url"),
            ..Config::default()
        };
        if let Some(found) = self.follow(&base, named, ApiFoundVia::Query, None).await {
            return Some(found);
        }
        // The address of the link does not answer at all: neither do its other paths.
        let answer = answer?;
        // 3. The page names it.
        if is_html(&answer) {
            if let Some(found) = self.page(&base, &answer).await {
                return Some(found);
            }
        }
        // 4. The paths the frameworks use. Not for a picked definition: another spec is not it.
        if self.definition.is_some() {
            return None;
        }
        for path in well_known(&base) {
            if let Some(url) = join(&base, &path)
                && let Some(found) = self.spec_at(&url, ApiFoundVia::WellKnown).await
            {
                return Some(found);
            }
        }
        None
    }

    async fn page(&mut self, base: &Url, answer: &Answer) -> Option<Outcome> {
        let html = String::from_utf8_lossy(&answer.body);
        let (inline, sources): (Vec<_>, Vec<_>) = page::scripts(&html)
            .into_iter()
            .partition(|s| matches!(s, Script::Inline(_)));
        for script in inline.into_iter().chain(sources) {
            let (text, from) = match script {
                Script::Inline(text) => (text, base.clone()),
                Script::Source(src) => {
                    let Some(url) = join(base, &src) else {
                        continue;
                    };
                    let file = url.path().rsplit('/').next().unwrap_or_default();
                    let library = ["bundle", "preset", "standalone"]
                        .iter()
                        .any(|w| file.contains(w));
                    if library || url.origin() != base.origin() {
                        continue;
                    }
                    let Some(script) = self.get(&url).await else {
                        continue;
                    };
                    (String::from_utf8_lossy(&script.body).into_owned(), url)
                }
            };
            let config = page::config(&text);
            if config.is_empty() {
                continue;
            }
            if let Some(found) = self
                .follow(base, config, ApiFoundVia::Page, Some(&from))
                .await
            {
                return Some(found);
            }
        }
        None
    }

    /// Follows what a page, a link or a configuration names, in Swagger UI's order. `script` is
    /// where `config` was read, for a document written in it.
    async fn follow(
        &mut self,
        base: &Url,
        config: Config,
        via: ApiFoundVia,
        script: Option<&Url>,
    ) -> Option<Outcome> {
        if let Some(url) = config.config_url.as_deref().and_then(|u| join(base, u))
            && let Some(answer) = self.get(&url).await
        {
            let inner = match serde_json::from_slice(&answer.body) {
                Ok(value) => Config::from_json(&value),
                Err(_) => Config::default(),
            };
            if inner.is_empty() {
                self.note(&url, ApiTriedReason::NotASpec, None);
            }
            if let Some(found) = self.named(base, inner, ApiFoundVia::Config).await {
                return Some(found);
            }
        }
        if let Some(document) = config.document.clone() {
            if let Some(url) = join(base, &format!("{}-json", page_path(base)))
                && let Some(found) = self.spec_at(&url, ApiFoundVia::Page).await
            {
                return Some(found);
            }
            if self.definition.is_none()
                && let Some(script) = script
            {
                match document::from_value(document) {
                    Ok(document) => {
                        return Some(Outcome::Spec(Box::new(FoundSpec {
                            url: script.clone(),
                            via: ApiFoundVia::Inline,
                            definition: None,
                            document,
                            etag: None,
                            last_modified: None,
                        })));
                    }
                    Err(e) => self.unread(script, e),
                }
            }
        }
        self.named(base, config, via).await
    }

    /// The `urls` or `url` of `config`.
    async fn named(&mut self, base: &Url, config: Config, via: ApiFoundVia) -> Option<Outcome> {
        let listed: Vec<(Named, Url)> = config
            .urls
            .into_iter()
            .filter_map(|n| join(base, &n.url).map(|url| (n, url)))
            .collect();
        if let Some(wanted) = self.definition {
            let picked = listed.iter().find(|(n, _)| n.name == wanted);
            if let Some((_, url)) = picked {
                let found = self.spec_at(url, via).await;
                return Some(match found {
                    Some(Outcome::Spec(mut spec)) => {
                        spec.definition = Some(wanted.to_owned());
                        Outcome::Spec(spec)
                    }
                    _ => Outcome::Nothing,
                });
            }
            return (!listed.is_empty()).then(|| definitions(listed));
        }
        match listed.as_slice() {
            [] => {}
            [(_, url)] => return self.spec_at(url, via).await,
            _ => return Some(definitions(listed)),
        }
        let url = join(base, &config.url?)?;
        self.spec_at(&url, via).await
    }

    async fn spec_at(&mut self, url: &Url, via: ApiFoundVia) -> Option<Outcome> {
        let answer = self.get(url).await?;
        self.read(url, &answer, via)
    }

    fn read(&mut self, asked: &Url, answer: &Answer, via: ApiFoundVia) -> Option<Outcome> {
        match read_answer(answer) {
            Ok(document) => Some(Outcome::Spec(Box::new(FoundSpec {
                url: asked.clone(),
                via,
                definition: None,
                document,
                etag: answer.etag.clone(),
                last_modified: answer.last_modified.clone(),
            }))),
            Err(_) if via == ApiFoundVia::Link && is_html(answer) => {
                self.note(asked, ApiTriedReason::NothingNamed, None);
                None
            }
            Err(e) => {
                self.unread(asked, e);
                None
            }
        }
    }

    /// A 200 answer of an address not asked before; anything else is noted.
    async fn get(&mut self, url: &Url) -> Option<Answer> {
        if self.fetches == MAX_FETCHES || !self.seen.insert(url.to_string()) {
            return None;
        }
        self.fetches += 1;
        match self.fetch.get(url).await {
            Ok(answer) if answer.status == 200 => Some(answer),
            Ok(answer) => {
                self.note(url, ApiTriedReason::Status, None);
                if let Some(last) = self.tried.last_mut() {
                    last.status = Some(answer.status);
                }
                // The page's own answer, even a refusal, says the address is there.
                (self.fetches == 1).then(|| Answer {
                    body: Vec::new(),
                    content_type: String::new(),
                    ..answer
                })
            }
            Err(FetchError::Unreachable(why)) => {
                self.note(url, ApiTriedReason::Unreachable, Some(why));
                None
            }
            Err(FetchError::OverLimit(why)) => {
                self.note(url, ApiTriedReason::OverLimit, Some(why));
                None
            }
        }
    }

    fn unread(&mut self, url: &Url, error: ReadError) {
        let (reason, detail) = match error {
            ReadError::NotASpec(why) => (ApiTriedReason::NotASpec, why),
            ReadError::OverLimit(why) => (ApiTriedReason::OverLimit, why),
        };
        self.note(url, reason, Some(detail));
    }

    /// One line per address: what was learnt first is kept.
    fn note(&mut self, url: &Url, reason: ApiTriedReason, detail: Option<String>) {
        let url = url.to_string();
        if self.tried.iter().all(|t| t.url != url) {
            self.tried.push(ApiTried {
                url,
                reason,
                status: None,
                detail,
            });
        }
    }
}

fn definitions(listed: Vec<(Named, Url)>) -> Outcome {
    Outcome::Definitions(
        listed
            .into_iter()
            .map(|(n, url)| ApiDefinition {
                name: n.name,
                url: url.into(),
            })
            .collect(),
    )
}

fn is_html(answer: &Answer) -> bool {
    answer.content_type.to_ascii_lowercase().contains("html")
        || answer.body.trim_ascii_start().starts_with(b"<")
}

fn without_fragment(mut url: Url) -> Url {
    url.set_fragment(None);
    url
}

/// `to` seen from the page at `base`; only HTTP addresses, without a login of their own (a page
/// never makes this server send one).
fn join(base: &Url, to: &str) -> Option<Url> {
    let url = without_fragment(base.join(to.trim()).ok()?);
    (matches!(url.scheme(), "http" | "https")
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

/// The page's path as @nestjs/swagger names its JSON after it: `/docs` of `/docs/`.
fn page_path(base: &Url) -> String {
    let path = base.path();
    path.strip_suffix("index.html")
        .unwrap_or(path)
        .trim_end_matches('/')
        .to_owned()
}

fn well_known(base: &Url) -> Vec<String> {
    let mut paths: Vec<String> = [
        "openapi.json",
        "swagger.json",
        "/v3/api-docs",
        "/openapi.json",
        "/swagger/v1/swagger.json",
    ]
    .map(str::to_owned)
    .into();
    let page = page_path(base);
    if !page.is_empty() {
        paths.push(format!("{page}-json"));
    }
    paths.extend(["/api-docs", "/v2/api-docs"].map(str::to_owned));
    paths
}
