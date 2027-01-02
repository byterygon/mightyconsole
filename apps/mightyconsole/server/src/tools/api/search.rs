//! Search inside my requests and folders (DOC-30 §3.16; TSK-395): names, methods and URLs,
//! params, headers, variables, bodies, scripts, notes and tags, whatever the case, and where the
//! word was found.
//!
//! Never in a secret: a stored one is not in a request, which holds only its `{{name}}`, and a
//! typed value the detector takes for a secret is neither looked into nor shown.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::detect;
use super::requests::{ApiItem, check_text, decode_all, in_order, mine_error};
use super::{blocking, conn, store_of};
use crate::core::{Hub, ToolResult};

const MAX_QUERY: usize = 200;
/// Places told of one request.
const MAX_PLACES: usize = 10;
/// Characters shown before the word, and in all.
const LEAD: usize = 20;
const EXCERPT: usize = 80;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSearchInput {
    pub conn_id: String,
    /// 1 to 200 characters; upper and lower case are the same.
    pub query: String,
}

/// A place the word was found.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSearchPlace {
    /// As a finding's place (`params.0`, `headers.1`, `variables.<name>`, `body.text`,
    /// `body.form.2`, `body.graphql.query`, `body.graphql.variables`, `path`,
    /// `websocket.messages.0`, `scripts.before`, `scripts.after`, `notes`), and `name`, `tags.0`.
    pub place: String,
    /// The text around the word, on one line; what looks like a secret is •••.
    pub excerpt: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSearchHit {
    /// A request or folder of mine.
    pub id: String,
    /// At most 10.
    pub places: Vec<ApiSearchPlace>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiSearchOutput {
    /// In the order of the list.
    pub hits: Vec<ApiSearchHit>,
}

/// `text` in lower case, one character for one, so a place in it is the place in `text`.
pub(super) fn lower(text: &str) -> String {
    text.chars()
        .map(|c| c.to_lowercase().next().unwrap_or(c))
        .collect()
}

/// The text around the first `query` (in lower case) of `text`.
fn excerpt(text: &str, query: &str) -> Option<String> {
    let low = lower(text);
    let at = low[..low.find(query)?].chars().count();
    let start = at.saturating_sub(LEAD);
    let mut out: String = text
        .chars()
        .skip(start)
        .take(EXCERPT)
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    if start > 0 {
        out.insert(0, '…');
    }
    if text.chars().nth(start + EXCERPT).is_some() {
        out.push('…');
    }
    Some(out)
}

/// Where `query` (in lower case) is in `item`.
fn places(item: &ApiItem, query: &str) -> Vec<ApiSearchPlace> {
    let secret: BTreeSet<String> = detect::scan(item).into_iter().map(|f| f.place).collect();
    let mut out: Vec<ApiSearchPlace> = Vec::new();
    let mut look = |place: String, text: &str| {
        if out.len() < MAX_PLACES
            && let Some(excerpt) = excerpt(text, query)
        {
            out.push(ApiSearchPlace { place, excerpt });
        }
    };
    // A named value: a secret one is found by its name only.
    let pair = |place: &str, name: &str, value: &str| {
        let value = if secret.contains(place) {
            "•••"
        } else {
            value
        };
        format!("{name}: {value}")
    };
    look("name".into(), &item.name);
    if let Some(path) = &item.path {
        let method = item.method.as_deref().unwrap_or_default();
        look("path".into(), &detect::masked(&format!("{method} {path}")));
    }
    for (n, p) in item.params.iter().enumerate() {
        let place = format!("params.{n}");
        let text = pair(&place, &p.name, &p.value);
        look(place, &text);
    }
    for (n, h) in item.headers.iter().enumerate() {
        let place = format!("headers.{n}");
        let text = pair(&place, &h.name, &h.value);
        look(place, &text);
    }
    for (name, value) in &item.variables {
        let place = format!("variables.{name}");
        let text = pair(&place, name, &super::variables::text(value));
        look(place, &text);
    }
    if let Some(body) = &item.body {
        look("body.text".into(), &detect::masked(&body.text));
        for (n, f) in body.form.iter().enumerate() {
            let place = format!("body.form.{n}");
            let value = f.file.as_ref().map_or(&f.value, |file| &file.file_name);
            let text = pair(&place, &f.name, value);
            look(place, &text);
        }
        if let Some(g) = &body.graphql {
            look("body.graphql.query".into(), &detect::masked(&g.query));
            look(
                "body.graphql.variables".into(),
                &detect::masked(&g.variables),
            );
            for (place, text) in [
                ("operationName", &g.operation_name),
                ("initPayload", &g.init_payload),
            ] {
                let text = text.as_deref().unwrap_or_default();
                look(format!("body.graphql.{place}"), &detect::masked(text));
            }
        }
    }
    for (n, m) in item
        .websocket
        .iter()
        .flat_map(|w| w.messages.iter().enumerate())
    {
        let place = format!("websocket.messages.{n}");
        let value = m.file.as_ref().map_or(&m.text, |file| &file.file_name);
        let text = detect::masked(&pair(&place, &m.name, value));
        look(place, &text);
    }
    if let Some(scripts) = &item.scripts {
        look("scripts.before".into(), &detect::masked(&scripts.before));
        look("scripts.after".into(), &detect::masked(&scripts.after));
    }
    if let Some(notes) = &item.notes {
        look("notes".into(), &detect::masked(notes));
    }
    for (n, tag) in item.tags.iter().enumerate() {
        look(format!("tags.{n}"), tag);
    }
    out
}

fn search(all: &BTreeMap<String, ApiItem>, query: &str) -> Vec<ApiSearchHit> {
    let query = lower(query.trim());
    in_order(all)
        .into_iter()
        .map(|item| ApiSearchHit {
            id: item.id.clone(),
            places: places(item, &query),
        })
        .filter(|hit| !hit.places.is_empty())
        .collect()
}

/// `api.requests.search`.
pub struct ApiSearchApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.requests")]
impl ApiSearchApi {
    /// My requests and folders of this API that hold a word, and where. Never in a secret, nor in
    /// the trash.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn search(&self, ctx: Ctx, input: ApiSearchInput) -> ToolResult<ApiSearchOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        check_text("query", &input.query, MAX_QUERY).map_err(mine_error)?;
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let all = decode_all(&store.api_items(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?;
            Ok(ApiSearchOutput {
                hits: search(&all, &input.query),
            })
        })
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(more: serde_json::Value) -> ApiItem {
        let mut item = serde_json::json!({
            "id": "r", "kind": "request", "name": "Pay", "method": "POST", "path": "/payments",
            "etag": "e", "createdAt": 0, "updatedAt": 0,
        });
        item.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        serde_json::from_value(item).unwrap()
    }

    fn found(item: &ApiItem, query: &str) -> Vec<(String, String)> {
        let all = BTreeMap::from([(item.id.clone(), item.clone())]);
        search(&all, query)
            .into_iter()
            .flat_map(|h| h.places)
            .map(|p| (p.place, p.excerpt))
            .collect()
    }

    #[test]
    fn a_word_is_found_in_every_part_and_told_where() {
        let r = item(serde_json::json!({
            "name": "Thanh toán CARD",
            "params": [{ "in": "query", "name": "card", "value": "1", "sendAnyway": false }],
            "headers": [{ "name": "X-Kind", "value": "Card" }],
            "body": { "mediaType": "application/json", "form": [],
                      "text": "{\n  \"amount\": 10,\n  \"cardToken\": \"{{card}}\"\n}" },
            "scripts": { "before": "", "after": "pm.test('card')", "on": false },
            "notes": "The test card.",
            "tags": ["smoke", "cards"],
        }));
        let places: Vec<String> = found(&r, "card").into_iter().map(|(p, _)| p).collect();
        assert_eq!(
            places,
            [
                "name",
                "params.0",
                "headers.0",
                "body.text",
                "scripts.after",
                "notes",
                "tags.1"
            ]
        );
        assert_eq!(
            found(&r, "post /pay"),
            [("path".to_owned(), "POST /payments".to_owned())]
        );
        assert_eq!(found(&r, " TOÁN ")[0].0, "name");
        assert!(found(&r, "nothing").is_empty());
        // One line, cut on both sides.
        let long = item(
            serde_json::json!({ "notes": format!("{}\nword {}", "a".repeat(50), "b".repeat(90)) }),
        );
        let (_, text) = found(&long, "word").remove(0);
        assert!(text.starts_with("…aaa") && text.ends_with("b…"), "{text}");
        assert!(text.contains(" word "), "{text}");
    }

    #[test]
    fn a_typed_secret_is_neither_found_nor_shown() {
        let key = format!("ghp_{}", "x".repeat(36));
        let r = item(serde_json::json!({
            "headers": [
                { "name": "Authorization", "value": "Bearer hunter2" },
                { "name": "X-Auth", "value": "Bearer {{token}}" },
            ],
            "body": { "mediaType": "application/json", "form": [{ "name": "key", "value": key }],
                      "text": format!("{{\"auth\": \"Bearer hunter2\", \"key\": \"{key}\", \"user\": \"mia\"}}") },
            "notes": "-----BEGIN PRIVATE KEY-----\nhunter2\n-----END PRIVATE KEY-----",
        }));
        assert!(found(&r, "hunter2").is_empty());
        assert!(found(&r, "ghp_").is_empty());
        assert_eq!(
            found(&r, "authorization"),
            [("headers.0".to_owned(), "Authorization: •••".to_owned())]
        );
        // A variable is a name, not a value.
        assert_eq!(found(&r, "{{token}}")[0].0, "headers.1");
        // The rest of a body that holds a secret is still searched, the secret not shown.
        let (place, text) = found(&r, "mia").remove(0);
        assert_eq!(place, "body.text");
        assert!(
            !text.contains("hunter2") && !text.contains("ghp_"),
            "{text}"
        );
        assert_eq!(found(&r, "key")[0].0, "body.text");
    }
}
