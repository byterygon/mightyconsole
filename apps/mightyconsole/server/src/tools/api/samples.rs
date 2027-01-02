//! Samples (DOC-30 §3.6): a copy of one of my requests published for everyone who sees the API.
//! Others copy it into their own requests. A sample never holds a secret: secret variables travel
//! as their `{{name}}`, credentials are never part of a request, and headers people paste tokens
//! into ([`LEFT_OUT`]) are left out with a notice, and so are cookie parameters, which travel as
//! the `Cookie` header (DOC-30 OQ 62). Publishing needs `api.write`; the author
//! republishes, the author or an editor of the API deletes; copying is a change of my own rows
//! (`api.read`, DOC-30 §3.10).

use std::collections::BTreeMap;

use ambidex::{Ctx, rpc};
use ambidex_axum::accounts::StoreError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::marks::ApiFit;
use super::requests::{
    self, ApiAuthChoice, ApiItem, ApiItemDraft, ApiItemKind, ApiParamIn, ApiRequestProtocol, Known,
    current_spec, decode_all, mine_error,
};
use super::{TOOL, blocking, conn, store_of};
use crate::core::{Empty, Hub, ToolError, ToolResult, random_id};
use crate::store::Store;
use crate::store::api_mine::{MineError, Samples};

/// Headers left out of a sample (DOC-30 §3.6), in lower case.
pub const LEFT_OUT: [&str; 5] = [
    "authorization",
    "proxy-authorization",
    "cookie",
    "x-api-key",
    "x-auth-token",
];
const MAX_NAME: usize = 200;
const MAX_DESCRIPTION: usize = 500;

/// A sample as kept.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSample {
    pub id: String,
    pub name: String,
    pub description: String,
    /// The principal who published it.
    pub author: String,
    /// Their display name when they published it.
    pub author_name: String,
    /// Unix ms.
    pub published_at: u64,
    /// The copy of the request, as it was published.
    pub request: ApiItem,
}

/// A sample in a list: no values.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSampleSummary {
    pub id: String,
    pub name: String,
    pub description: String,
    pub author: String,
    pub author_name: String,
    pub published_at: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub endpoint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "ApiRequestProtocol::is_http")]
    #[ts(optional, as = "Option<ApiRequestProtocol>")]
    pub protocol: ApiRequestProtocol,
    pub fit: ApiFit,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSamplesListOutput {
    pub samples: Vec<ApiSampleSummary>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSampleDetail {
    pub sample: ApiSample,
    pub fit: ApiFit,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSamplePublishInput {
    pub conn_id: String,
    /// One of my requests.
    pub request_id: String,
    /// A sample of mine to replace; a new sample when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sample_id: Option<String>,
    pub name: String,
    pub description: String,
    /// Places the secret detector found that the person keeps on purpose ("This is not a
    /// secret", DOC-30 §3.17.7); any other finding refuses the publish.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub kept: Option<Vec<String>>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSamplePublishOutput {
    pub sample: ApiSample,
    /// The headers left out, as the request named them (the notice).
    pub left_out: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSampleIdInput {
    pub conn_id: String,
    pub id: String,
}

fn invalid(field: &str, message: impl Into<String>) -> MineError {
    MineError::Invalid {
        field: field.to_owned(),
        message: message.into(),
    }
}

fn decode(id: &str, bytes: &[u8]) -> Result<ApiSample, MineError> {
    serde_json::from_slice(bytes)
        .map_err(|e| MineError::Store(StoreError(format!("sample {id}: {e}"))))
}

pub(super) fn decode_samples(samples: &Samples) -> Result<BTreeMap<String, ApiSample>, MineError> {
    samples
        .iter()
        .map(|(id, (_, bytes))| Ok((id.clone(), decode(id, bytes)?)))
        .collect()
}

fn left_out(name: &str) -> bool {
    LEFT_OUT.contains(&name.to_ascii_lowercase().as_str())
}

/// The copy of `request` a sample holds: out of my folders, without the headers of
/// [`LEFT_OUT`] and without cookie parameters. Returns the names left out.
pub fn copy_for_sample(mut request: ApiItem, id: &str) -> (ApiItem, Vec<String>) {
    let mut gone = Vec::new();
    request.headers.retain(|h| {
        let keep = !left_out(&h.name);
        if !keep {
            gone.push(h.name.clone());
        }
        keep
    });
    request.params.retain(|p| {
        let keep = match p.location {
            ApiParamIn::Header => !left_out(&p.name),
            ApiParamIn::Cookie => false,
            _ => true,
        };
        if !keep {
            gone.push(p.name.clone());
        }
        keep
    });
    request.id = id.to_owned();
    request.parent = None;
    request.etag = String::new();
    // My own words, not the sample's: it has a description.
    request.notes = None;
    request.tags = Vec::new();
    request.position = None;
    request.scripts = request
        .scripts
        .map(super::scripts::ApiScripts::switched_off);
    (request, gone)
}

/// Whether `place` (a secret detector's) is a header or parameter a sample leaves out anyway.
fn dropped(request: &ApiItem, place: &str) -> bool {
    let at = |n: &str| n.parse::<usize>().ok();
    match place.split_once('.') {
        Some(("headers", n)) => at(n)
            .and_then(|n| request.headers.get(n))
            .is_some_and(|h| left_out(&h.name)),
        Some(("params", n)) => {
            at(n)
                .and_then(|n| request.params.get(n))
                .is_some_and(|p| match p.location {
                    ApiParamIn::Header => left_out(&p.name),
                    ApiParamIn::Cookie => true,
                    _ => false,
                })
        }
        // Notes are never in a sample.
        _ => place == "notes",
    }
}

fn check_texts(name: &str, description: &str) -> Result<(), MineError> {
    if name.trim().is_empty()
        || name.chars().count() > MAX_NAME
        || name.chars().any(char::is_control)
    {
        return Err(invalid(
            "name",
            format!("1 to {MAX_NAME} characters, no control characters"),
        ));
    }
    if description.chars().count() > MAX_DESCRIPTION {
        return Err(invalid(
            "description",
            format!("at most {MAX_DESCRIPTION} characters"),
        ));
    }
    Ok(())
}

/// Publishes `request` (one of `author`'s) into `samples`: a new sample, or `replace`, which must
/// be the author's own.
#[allow(clippy::too_many_arguments, reason = "the sample's every part")]
pub fn publish(
    samples: &mut Samples,
    request: ApiItem,
    replace: Option<&str>,
    name: &str,
    description: &str,
    author: &str,
    author_name: &str,
    now: u64,
) -> Result<(ApiSample, Vec<String>), MineError> {
    check_texts(name, description)?;
    if request.kind != ApiItemKind::Request {
        return Err(invalid("requestId", "a folder is not published"));
    }
    let id = match replace {
        Some(id) => {
            let (old_author, _) = samples
                .get(id)
                .ok_or_else(|| MineError::NotFound(format!("no sample {id}")))?;
            if old_author != author {
                return Err(MineError::Forbidden(
                    "only its author publishes a sample again".into(),
                ));
            }
            id.to_owned()
        }
        None => random_id(),
    };
    let (copy, gone) = copy_for_sample(request, &id);
    let sample = ApiSample {
        id: id.clone(),
        name: name.trim().to_owned(),
        description: description.trim().to_owned(),
        author: author.to_owned(),
        author_name: author_name.to_owned(),
        published_at: now,
        request: copy,
    };
    let bytes =
        serde_json::to_vec(&sample).map_err(|e| MineError::Store(StoreError(e.to_string())))?;
    samples.insert(id, (author.to_owned(), bytes));
    Ok((sample, gone))
}

/// The draft of my copy of `sample`: `<name> (copy)`, at the top of my requests.
pub fn copy_draft(sample: &ApiSample) -> ApiItemDraft {
    let r = &sample.request;
    let mut name: String = format!("{} (copy)", sample.name);
    if name.chars().count() > MAX_NAME {
        name = name.chars().take(MAX_NAME).collect();
    }
    ApiItemDraft {
        id: None,
        kind: ApiItemKind::Request,
        name,
        parent: None,
        endpoint: r.endpoint.clone(),
        method: r.method.clone(),
        path: r.path.clone(),
        params: r.params.clone(),
        headers: r.headers.clone(),
        body: r.body.clone(),
        auth: r.auth.clone(),
        variables: r.variables.clone(),
        timeout_ms: r.timeout_ms,
        settings: r.settings.clone(),
        after: None,
        // Another person's code: it runs once its reader turned it on (DOC-39 §1, question 4).
        scripts: r
            .scripts
            .clone()
            .map(super::scripts::ApiScripts::switched_off),
        notes: None,
        tags: None,
        from_sample: Some(true),
        wsdl: r.wsdl.clone(),
        websocket: r.websocket.clone(),
        protocol: Some(r.protocol).filter(|p| !p.is_http()),
    }
}

/// A person's display name, empty when unknown (the UI shows the principal then).
fn display_name(store: &Store, user: &str) -> String {
    let name = match user.strip_prefix("human:account:") {
        Some(id) => store.account(id).ok().flatten().map(|a| a.display_name),
        None => store.oidc_user(user).ok().flatten().map(|u| u.display_name),
    };
    name.unwrap_or_default()
}

fn summary(sample: &ApiSample, known: &Known) -> ApiSampleSummary {
    ApiSampleSummary {
        id: sample.id.clone(),
        name: sample.name.clone(),
        description: sample.description.clone(),
        author: sample.author.clone(),
        author_name: sample.author_name.clone(),
        published_at: sample.published_at,
        endpoint: sample.request.endpoint.clone(),
        method: sample.request.method.clone(),
        path: sample.request.path.clone(),
        protocol: sample.request.protocol,
        fit: known.fit(&sample.request),
    }
}

/// `api.samples.*`: the samples of the API a connection opened.
pub struct ApiSamplesApi(pub std::sync::Arc<Hub>);

#[rpc::router(namespace = "api.samples")]
impl ApiSamplesApi {
    /// Every sample of this API, matched to the current spec.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn list(
        &self,
        ctx: Ctx,
        input: super::ApiConnIdInput,
    ) -> ToolResult<ApiSamplesListOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        Ok(blocking(move || {
            let all = decode_samples(&store.api_samples(&profile).map_err(mine_error)?)
                .map_err(mine_error)?;
            let known = Known::of(&store, &profile, all.values().map(|s| &s.request))?;
            Ok(ApiSamplesListOutput {
                samples: all.values().map(|s| summary(s, &known)).collect(),
            })
        })
        .await?)
    }

    /// One sample, with its marks.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: ApiSampleIdInput) -> ToolResult<ApiSampleDetail> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        Ok(blocking(move || {
            let sample = decode_samples(&store.api_samples(&profile).map_err(mine_error)?)
                .map_err(mine_error)?
                .remove(&input.id)
                .ok_or_else(|| {
                    ToolError::not_found(TOOL, "sample", format!("no sample {}", input.id))
                })?;
            let known = Known::of(&store, &profile, [&sample.request])?;
            Ok(ApiSampleDetail {
                fit: known.fit(&sample.request),
                sample,
            })
        })
        .await?)
    }

    /// Publishes one of my requests as a sample, or publishes a sample of mine again.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write)]
    async fn publish(
        &self,
        ctx: Ctx,
        input: ApiSamplePublishInput,
    ) -> ToolResult<ApiSamplePublishOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        let out = blocking(move || {
            let request = decode_all(&store.api_items(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?
                .remove(&input.request_id)
                .ok_or_else(|| {
                    mine_error(MineError::NotFound(format!(
                        "you have no request {}",
                        input.request_id
                    )))
                })?;
            let kept = input.kept.unwrap_or_default();
            let (open, kept): (Vec<_>, Vec<_>) = super::detect::scan(&request)
                .into_iter()
                .map(|f| f.place)
                .filter(|place| !dropped(&request, place))
                .partition(|place| !kept.contains(place));
            if !open.is_empty() {
                return Err(ToolError::new(
                    crate::core::ToolErrorKind::Conflict,
                    TOOL,
                    format!(
                        "these look like secrets: {}; move each to a secret variable, or keep it \
                         on purpose",
                        open.join(", ")
                    ),
                ));
            }
            // A method of mine means nothing to others: the sample signs in as the API says.
            let mut request = request;
            let prefs = super::prefs::decode(store.api_prefs(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?;
            let own = match &request.auth {
                ApiAuthChoice::Scheme { scheme }
                    if prefs.schemes.iter().any(|s| s.name() == scheme)
                        && !super::mine_schemes::is_the_apis(&store, &profile, scheme)? =>
                {
                    Some(scheme.clone())
                }
                _ => None,
            };
            if own.is_some() {
                request.auth = ApiAuthChoice::Inherit;
            }
            let name = display_name(&store, &user);
            let (sample, mut left_out) = store
                .change_api_samples(&profile, |samples| {
                    publish(
                        samples,
                        request,
                        input.sample_id.as_deref(),
                        &input.name,
                        &input.description,
                        &user,
                        &name,
                        now,
                    )
                })
                .map_err(mine_error)?;
            left_out.extend(own);
            Ok((ApiSamplePublishOutput { sample, left_out }, kept))
        })
        .await?;
        let (out, kept) = out;
        let mut notes = vec![("sample", out.sample.id.clone())];
        // The decision "this is not a secret" is audited (OQ 38): where, never the value.
        if !kept.is_empty() {
            notes.push(("kept", kept.join(", ")));
        }
        self.0.audit_notes().add(&ctx, notes);
        Ok(out)
    }

    /// Deletes a sample: its author, or an editor of the API. Copies already made stay.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write)]
    async fn delete(&self, ctx: Ctx, input: ApiSampleIdInput) -> ToolResult<Empty> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        // Whether the caller edits the API, as the profile store says now.
        let editor = self.0.may_edit_profile(&ctx, TOOL, profile.clone()).await?;
        let user = ctx.principal().id.clone();
        let id = input.id.clone();
        blocking(move || {
            store
                .change_api_samples(&profile, |samples| {
                    let (author, _) = samples
                        .get(&input.id)
                        .ok_or_else(|| MineError::NotFound(format!("no sample {}", input.id)))?;
                    if *author != user && !editor {
                        return Err(MineError::Forbidden(
                            "only its author or an editor of the API deletes a sample".into(),
                        ));
                    }
                    samples.remove(&input.id);
                    Ok(())
                })
                .map_err(mine_error)
        })
        .await?;
        self.0.audit_notes().add(&ctx, vec![("sample", id)]);
        Ok(Empty {})
    }

    /// Copies a sample into a new request of mine, `<sample> (copy)`.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn copy(&self, ctx: Ctx, input: ApiSampleIdInput) -> ToolResult<ApiItem> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        let made = blocking(move || {
            let sample = decode_samples(&store.api_samples(&profile).map_err(mine_error)?)
                .map_err(mine_error)?
                .remove(&input.id)
                .ok_or_else(|| {
                    ToolError::not_found(TOOL, "sample", format!("no sample {}", input.id))
                })?;
            let spec = current_spec(&store, &profile)?;
            store
                .change_api_items(&profile, &user, |items| {
                    requests::save(items, copy_draft(&sample), None, now, spec.as_deref())
                })
                .map_err(mine_error)
        })
        .await?;
        self.0
            .audit_notes()
            .add(&ctx, vec![("request", made.id.clone())]);
        Ok(made)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::api::requests::{ApiAuthChoice, ApiHeaderValue, ApiParamValue};

    fn mine() -> ApiItem {
        ApiItem {
            id: "r1".into(),
            kind: ApiItemKind::Request,
            name: "Get one".into(),
            protocol: Default::default(),
            parent: Some("folder".into()),
            endpoint: Some("GET /users/{}".into()),
            method: Some("GET".into()),
            path: Some("/users/{id}".into()),
            params: vec![
                ApiParamValue {
                    location: ApiParamIn::Path,
                    name: "id".into(),
                    value: "{{user}}".into(),
                    send_anyway: false,
                    off: false,
                },
                ApiParamValue {
                    location: ApiParamIn::Header,
                    name: "X-API-Key".into(),
                    value: "k-123".into(),
                    send_anyway: false,
                    off: false,
                },
                ApiParamValue {
                    location: ApiParamIn::Cookie,
                    name: "session".into(),
                    value: "s-123".into(),
                    send_anyway: false,
                    off: false,
                },
            ],
            headers: vec![
                ApiHeaderValue {
                    name: "authorization".into(),
                    value: "Bearer abc".into(),
                    off: false,
                },
                ApiHeaderValue {
                    name: "X-Team".into(),
                    value: "a".into(),
                    off: false,
                },
            ],
            body: None,
            auth: ApiAuthChoice::Scheme {
                scheme: "bearerAuth".into(),
            },
            variables: BTreeMap::new(),
            timeout_ms: None,
            settings: None,
            after: Vec::new(),
            scripts: None,
            notes: Some("mine".into()),
            tags: vec!["mine".into()],
            from_sample: None,
            wsdl: None,
            websocket: None,
            position: Some(3),
            basis: None,
            etag: "e".into(),
            created_at: 1,
            updated_at: 1,
        }
    }

    #[test]
    fn a_sample_holds_no_token_header_and_only_its_author_publishes_it_again() {
        let mut samples = Samples::new();
        let (sample, gone) = publish(
            &mut samples,
            mine(),
            None,
            "One user",
            "",
            "alice",
            "Alice",
            5,
        )
        .unwrap();
        assert_eq!(gone, ["authorization", "X-API-Key", "session"]);
        let r = &sample.request;
        assert_eq!(r.headers.len(), 1);
        assert_eq!(r.params.len(), 1);
        assert_eq!(
            r.params[0].value, "{{user}}",
            "a secret variable travels by name"
        );
        assert_eq!(r.parent, None);
        // My own words stay mine.
        assert_eq!((&r.notes, r.tags.len(), r.position), (&None, 0, None));
        assert_eq!(
            r.auth,
            ApiAuthChoice::Scheme {
                scheme: "bearerAuth".into()
            }
        );
        let again = publish(
            &mut samples,
            mine(),
            Some(&sample.id),
            "One user v2",
            "",
            "bob",
            "Bob",
            6,
        );
        assert!(matches!(again, Err(MineError::Forbidden(_))));
        let (v2, _) = publish(
            &mut samples,
            mine(),
            Some(&sample.id),
            "One user v2",
            "d",
            "alice",
            "Alice",
            6,
        )
        .unwrap();
        assert_eq!((v2.id, samples.len()), (sample.id.clone(), 1));
        assert!(
            publish(
                &mut samples,
                mine(),
                None,
                "x",
                &"d".repeat(501),
                "a",
                "",
                1
            )
            .is_err()
        );
        let copy = copy_draft(&decode_samples(&samples).unwrap()[&sample.id]);
        assert_eq!(copy.name, "One user v2 (copy)");
        assert_eq!(copy.parent, None);
    }
}
