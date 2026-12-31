//! Sync (DOC-30 §3.4): bring an API's spec copy in line with its link. A conditional GET of the
//! URL found last time; the discovery again when the link or the picked definition changed, or
//! that URL no longer answers with a spec. A new version is kept only when the normalised
//! document changed (its SHA-256), with what changed against the version before. A failure keeps
//! the current copy and records the attempt.
//!
//! One sync per API at a time (a second caller waits for it, then gets its result when it is
//! recent), and at most one attempt per [`SPACING_MS`] unless the link changed or `force` is
//! given (DOC-30 OQ 52: `force` also skips the conditional headers).

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex};

use schemars::JsonSchema;
use serde::Serialize;
use sha2::{Digest as _, Sha256};
use ts_rs::TS;
use url::Url;

use super::changes::{ApiChanges, changes};
use super::client::{SpecClient, Validators};
use super::discover::{self, Outcome};
use super::document::{self, Document, MAX_DOCUMENT_BYTES};
use super::{ConnectApiProfile, TOOL};
use crate::core::route::Via;
use crate::core::{ToolError, ToolErrorKind};
use crate::store::Store;
use crate::store::api_specs::{Attempt, Part, SpecRow, VersionMeta, compress};

/// At most one attempt per API in this time, unless the link changed or `force`.
pub const SPACING_MS: u64 = 30_000;
/// A copy older than this is synced when the API is opened.
pub const STALE_MS: u64 = 10 * 60_000;

/// The outcome of a sync.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiSyncOutcome {
    /// A new version was kept.
    New,
    /// The document is the one kept.
    Unchanged,
    /// The last attempt, made less than 30 s ago, or an upload came in while the API was asked.
    Recent,
    Failed,
}

/// What a sync did.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSyncOutput {
    pub outcome: ApiSyncOutcome,
    /// The current version after it.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub version: Option<u64>,
    /// When the attempt was made (Unix ms).
    pub at: u64,
    /// Why it failed (the current copy stays).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    /// Endpoints added, removed, moved and changed by a new version.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub counts: Option<ApiChangeCounts>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiChangeCounts {
    pub added: u32,
    pub removed: u32,
    pub moved: u32,
    pub changed: u32,
    /// Endpoints a caller of the older version sees break (DOC-30 §3.17.6).
    pub breaking: u32,
}

impl ApiChangeCounts {
    fn of(c: &ApiChanges) -> ApiChangeCounts {
        ApiChangeCounts {
            added: c.added.len() as u32,
            removed: c.removed.len() as u32,
            moved: c.moved.len() as u32,
            changed: c.changed.len() as u32,
            breaking: c.breaking(),
        }
    }

    /// For the audit detail: the number of endpoints touched.
    pub fn total(&self) -> u32 {
        self.added + self.removed + self.moved + self.changed
    }
}

/// One lock per API that is syncing; an entry goes when nobody holds or waits for it.
static LOCKS: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(Mutex::default);

pub(super) fn lock_of(profile: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut locks = LOCKS.lock().unwrap_or_else(|e| e.into_inner());
    // Entries only this map holds are unused.
    locks.retain(|_, l| Arc::strong_count(l) > 1);
    Arc::clone(locks.entry(profile.to_owned()).or_default())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string()))?
}

fn store_error(e: impl std::fmt::Display) -> ToolError {
    ToolError::new(ToolErrorKind::Remote, TOOL, format!("the spec store: {e}"))
}

/// What a fetch brought.
enum Fetched {
    /// 304, or the same document.
    Unchanged { url: Url, validators: Validators },
    Spec {
        url: Url,
        validators: Validators,
        document: Box<Document>,
    },
}

/// The current copy's row and the output of the last attempt, for a recent one.
pub(super) fn recent(row: &SpecRow) -> ApiSyncOutput {
    let attempt = row.last_attempt.clone();
    ApiSyncOutput {
        outcome: ApiSyncOutcome::Recent,
        version: row.current,
        at: attempt.as_ref().map_or(0, |a| a.at),
        error: attempt.and_then(|a| a.error),
        counts: None,
    }
}

/// Syncs the spec of `profile_id` (resolved by the caller just now, so never an old link).
pub async fn sync(
    store: Arc<Store>,
    profile_id: &str,
    profile: &ConnectApiProfile,
    via: Via,
    by: &str,
    force: bool,
) -> Result<ApiSyncOutput, ToolError> {
    let source = profile.spec.as_ref().ok_or_else(|| {
        ToolError::invalid(
            TOOL,
            "spec.link",
            "this API has no spec link: it is plain HTTP",
        )
    })?;
    let link = Url::parse(source.link.trim())
        .map_err(|_| ToolError::invalid(TOOL, "spec.link", "not an address"))?;
    let lock = lock_of(profile_id);
    let _held = lock.lock().await;
    let row = {
        let (store, id) = (Arc::clone(&store), profile_id.to_owned());
        blocking(move || store.api_spec(&id).map_err(store_error)).await?
    }
    .unwrap_or_default();
    let now = security_types::unix_now_ms();
    let same_link = row.link.as_deref() == Some(link.as_str())
        && row.definition.as_deref() == source.definition.as_deref();
    if !force
        && same_link
        && row
            .last_attempt
            .as_ref()
            .is_some_and(|a| now.saturating_sub(a.at) < SPACING_MS)
    {
        return Ok(recent(&row));
    }
    let client = SpecClient::new(profile, via)?;
    let fetched = fetch(
        &client,
        &row,
        &link,
        source.definition.as_deref(),
        same_link,
        force,
    )
    .await;
    let mut next = row.clone();
    next.link = Some(link.to_string());
    next.definition = source.definition.clone();
    let who = by.to_owned();
    let attempt = move |outcome: &str, error: Option<String>| Attempt {
        at: now,
        by: who.clone(),
        outcome: outcome.to_owned(),
        error,
    };
    let fetched = match fetched {
        Ok(f) => f,
        Err(e) => {
            next.last_attempt = Some(attempt("failed", Some(e.message.clone())));
            let (store, id) = (Arc::clone(&store), profile_id.to_owned());
            blocking(move || store.put_api_spec(&id, &next).map_err(store_error)).await?;
            return Err(e);
        }
    };
    let (store, id, by) = (Arc::clone(&store), profile_id.to_owned(), by.to_owned());
    blocking(move || keep(&store, &id, next, fetched, now, &by, attempt)).await
}

/// The document behind the link: the URL found last time, else the discovery.
async fn fetch(
    client: &SpecClient,
    row: &SpecRow,
    link: &Url,
    definition: Option<&str>,
    same_link: bool,
    force: bool,
) -> Result<Fetched, ToolError> {
    let known = row
        .resolved_url
        .as_deref()
        .filter(|_| same_link)
        .and_then(|u| Url::parse(u).ok());
    if let Some(url) = known {
        let validators = Validators {
            etag: row.etag.clone(),
            last_modified: row.last_modified.clone(),
        };
        let asked = (!force && row.current.is_some()).then_some(&validators);
        // Unreachable is the answer: the discovery would ask the same host.
        let answer = client.fetch(&url, asked).await?;
        let kept = |a: &discover::Answer| Validators {
            etag: a.etag.clone(),
            last_modified: a.last_modified.clone(),
        };
        if answer.status == 304 && row.current.is_some() {
            return Ok(Fetched::Unchanged { url, validators });
        }
        if (200..300).contains(&answer.status)
            && let Ok(document) = discover::read_answer(&answer)
        {
            return Ok(Fetched::Spec {
                validators: kept(&answer),
                url,
                document: Box::new(document),
            });
        }
        // It no longer answers with a spec: from the link again.
    }
    let found = discover::discover(client, link, definition).await;
    match found.outcome {
        Outcome::Spec(spec) => Ok(Fetched::Spec {
            url: spec.url,
            validators: Validators {
                etag: spec.etag,
                last_modified: spec.last_modified,
            },
            document: Box::new(spec.document),
        }),
        Outcome::Definitions(list) => Err(ToolError::invalid(
            TOOL,
            "spec.definition",
            format!(
                "the page lists {} definitions and none of them is the one picked: pick one in \
                 the API's settings",
                list.len()
            ),
        )),
        Outcome::Nothing => Err(ToolError::new(
            ToolErrorKind::NotFound,
            TOOL,
            format!(
                "no OpenAPI document found behind {} ({} addresses tried): edit the API to give \
                 the spec's own link",
                link.origin().ascii_serialization(),
                found.tried.len()
            ),
        )),
    }
}

/// Keeps what was fetched: a new version when the document changed, the attempt either way.
fn keep(
    store: &Store,
    profile: &str,
    mut row: SpecRow,
    fetched: Fetched,
    now: u64,
    by: &str,
    attempt: impl Fn(&str, Option<String>) -> Attempt,
) -> Result<ApiSyncOutput, ToolError> {
    let unchanged = |mut row: SpecRow, url: Url, v: Validators| {
        row.resolved_url = Some(url.to_string());
        row.etag = v.etag;
        row.last_modified = v.last_modified;
        row.last_attempt = Some(attempt("unchanged", None));
        store.put_api_spec(profile, &row).map_err(store_error)?;
        Ok(ApiSyncOutput {
            outcome: ApiSyncOutcome::Unchanged,
            version: row.current,
            at: now,
            error: None,
            counts: None,
        })
    };
    let (url, validators, document) = match fetched {
        Fetched::Unchanged { url, validators } => return unchanged(row, url, validators),
        Fetched::Spec {
            url,
            validators,
            document,
        } => (url, validators, document),
    };
    let bytes = document::to_bytes(&document.value);
    let sha256 = hex(&Sha256::digest(&bytes));
    let current = row
        .current
        .and_then(|v| row.versions.iter().find(|m| m.version == v).cloned());
    if current.as_ref().is_some_and(|m| m.sha256 == sha256) {
        return unchanged(row, url, validators);
    }
    // The version before, read back to say what changed (none when it is gone or unreadable).
    let before = current
        .as_ref()
        .and_then(|m| {
            store
                .api_spec_part(profile, m.version, Part::Document, MAX_DOCUMENT_BYTES)
                .ok()
                .flatten()
        })
        .and_then(|b| document::read(&b).ok());
    let found = before.as_ref().map(|b| changes(b, &document));
    let counts = found.as_ref().map(ApiChangeCounts::of);
    let index = serde_json::to_vec(&document.index).map_err(store_error)?;
    let changes_part = match &found {
        Some(c) => {
            Some(compress(&serde_json::to_vec(c).map_err(store_error)?).map_err(store_error)?)
        }
        None => None,
    };
    let meta = VersionMeta {
        version: row.next_version(),
        fetched_at: now,
        fetched_by: by.to_owned(),
        sha256,
        bytes: 0,
        title: document.index.title.clone(),
        info_version: document.index.version.clone(),
        endpoints: document.index.endpoints.len() as u32,
    };
    let version = meta.version;
    row.resolved_url = Some(url.to_string());
    row.etag = validators.etag;
    row.last_modified = validators.last_modified;
    row.last_attempt = Some(attempt("new", None));
    store
        .put_api_spec_version(
            profile,
            row,
            meta,
            [
                Some(compress(&bytes).map_err(store_error)?),
                Some(compress(&index).map_err(store_error)?),
                changes_part,
            ],
        )
        .map_err(store_error)?;
    Ok(ApiSyncOutput {
        outcome: ApiSyncOutcome::New,
        version: Some(version),
        at: now,
        error: None,
        counts,
    })
}

pub(super) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}
