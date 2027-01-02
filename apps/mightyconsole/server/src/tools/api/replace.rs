//! Find and replace in my requests and folders (DOC-30 §3.16; TSK-399): every change is listed
//! before it is made, and a request that was saved since is left as it is.
//!
//! It looks where the search looks, but for what the spec owns: an endpoint's method and path and
//! the names of its params. A place whose match is part of what the detector takes for a secret is
//! told without its text and is never changed. My own requests only, never the trash or a sample.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::detect::{self, ApiFindingWhy};
use super::requests::{
    ApiItem, ApiItemKind, check_draft, check_text, decode_all, draft_of, encode, in_order, invalid,
    mine_error, tidy_tags,
};
use super::search::lower;
use super::{blocking, conn, store_of};
use crate::core::{Hub, ToolResult, random_id};
use crate::store::api_mine::{Items, MAX_ITEMS, MineError};

const MAX_TEXT: usize = 200;
/// Places listed at once; the rest are found again after these are changed.
const MAX_CHANGES: usize = 500;
/// Lines shown of one place.
const MAX_LINES: usize = 3;
/// Characters shown before the word, and in all.
const LEAD: usize = 40;
const EXCERPT: usize = 160;

const HIDDEN: &str = "•••";

/// What to look for and what to put in its place.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplaceInput {
    pub conn_id: String,
    /// 1 to 200 characters, spaces around it included.
    pub find: String,
    /// At most 200 characters; empty takes the word away.
    pub with: String,
    pub match_case: bool,
    /// Only in this folder of mine and what it holds; everywhere when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub folder: Option<String>,
}

/// A line that changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplaceLine {
    /// What looks like a secret beside the word is •••.
    pub before: String,
    /// None for a match in a secret, which is not changed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub after: Option<String>,
}

/// One place of a request where the word is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplaceChange {
    /// As a search's place (`headers.1`, `body.text`, `name`).
    pub place: String,
    /// The word is in what looks like a secret: shown so, and never changed.
    pub secret: bool,
    /// At most 3.
    pub lines: Vec<ApiReplaceLine>,
    /// Lines that change and are not in `lines`.
    pub more_lines: u32,
}

/// A request or folder of mine with changes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplaceItem {
    pub id: String,
    pub kind: ApiItemKind,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub method: Option<String>,
    pub etag: String,
    pub changes: Vec<ApiReplaceChange>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplacePreviewOutput {
    /// In the order of the list.
    pub items: Vec<ApiReplaceItem>,
    /// There are more places than are listed at once.
    pub more: bool,
}

/// The changes to make in one request.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplacePick {
    pub id: String,
    /// The etag of the list; another one stored leaves the request as it is.
    pub etag: String,
    pub places: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplaceRunInput {
    pub conn_id: String,
    pub find: String,
    pub with: String,
    pub match_case: bool,
    pub picks: Vec<ApiReplacePick>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiReplaceLeftWhy {
    /// It was saved, or deleted, since the list was made.
    Changed,
    /// The change would leave it without a name, or break another rule of a save.
    Invalid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplaceLeft {
    pub id: String,
    pub why: ApiReplaceLeftWhy,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiReplaceRunOutput {
    /// Each changed request as it was, with the etag it has now: saving one with that etag undoes
    /// its changes, unless it was saved again.
    pub before: Vec<ApiItem>,
    /// Places changed.
    pub changed: u32,
    pub left: Vec<ApiReplaceLeft>,
}

/// A word to put in place of another.
struct Swap<'a> {
    find: Vec<char>,
    with: &'a str,
    match_case: bool,
}

impl<'a> Swap<'a> {
    fn new(find: &str, with: &'a str, match_case: bool) -> Result<Self, MineError> {
        check_text("find", find, MAX_TEXT)?;
        if with.chars().count() > MAX_TEXT || with.chars().any(char::is_control) {
            return Err(invalid(
                "with",
                format!("at most {MAX_TEXT} characters, no control characters"),
            ));
        }
        let find = if match_case {
            find.to_owned()
        } else {
            lower(find)
        };
        Ok(Swap {
            find: find.chars().collect(),
            with,
            match_case,
        })
    }

    /// Where the word starts in `text`, in characters.
    fn at(&self, text: &str) -> Vec<usize> {
        let text: Vec<char> = if self.match_case {
            text.chars().collect()
        } else {
            lower(text).chars().collect()
        };
        let mut out = Vec::new();
        let mut n = 0;
        while n + self.find.len() <= text.len() {
            if text[n..].starts_with(&self.find) {
                out.push(n);
                n += self.find.len();
            } else {
                n += 1;
            }
        }
        out
    }

    fn apply(&self, text: &str) -> String {
        let at: BTreeSet<usize> = self.at(text).into_iter().collect();
        let mut out = String::with_capacity(text.len());
        let mut skip = 0;
        for (n, c) in text.chars().enumerate() {
            if at.contains(&n) {
                out.push_str(self.with);
                skip = self.find.len();
            }
            if skip > 0 {
                skip -= 1;
            } else {
                out.push(c);
            }
        }
        out
    }

    /// The lines of `text` that change, each cut around its first match.
    fn lines(&self, text: &str) -> (Vec<ApiReplaceLine>, u32) {
        let mut out = Vec::new();
        let mut more = 0;
        for line in text.lines() {
            let Some(first) = self.at(line).first().copied() else {
                continue;
            };
            if out.len() == MAX_LINES {
                more += 1;
                continue;
            }
            // Leading spaces of a body's line say nothing here.
            let start = first
                .saturating_sub(LEAD)
                .max(line.chars().take(first).take_while(|c| *c == ' ').count());
            let part: String = line.chars().skip(start).take(EXCERPT).collect();
            let cut = |s: String| {
                let lead = if start > 0 && !line.trim_start().starts_with(part.as_str()) {
                    "…"
                } else {
                    ""
                };
                let end = if line.chars().count() > start + EXCERPT {
                    "…"
                } else {
                    ""
                };
                format!("{lead}{}{end}", s.replace(char::is_control, " "))
            };
            out.push(ApiReplaceLine {
                before: cut(part.clone()),
                after: Some(cut(self.apply(&part))),
            });
        }
        (out, more)
    }
}

/// Every place of `item` that can change: its name in a request, the name beside the value (none
/// when it is the spec's or stands alone) and the value.
fn visit(item: &mut ApiItem, look: &mut dyn FnMut(&str, Option<&mut String>, &mut String)) {
    look("name", None, &mut item.name);
    // The path and the params' names of an endpoint are the spec's.
    let own = item.endpoint.is_none();
    if own && let Some(path) = &mut item.path {
        look("path", None, path);
    }
    for (n, p) in item.params.iter_mut().enumerate() {
        look(
            &format!("params.{n}"),
            own.then_some(&mut p.name),
            &mut p.value,
        );
    }
    for (n, h) in item.headers.iter_mut().enumerate() {
        look(&format!("headers.{n}"), Some(&mut h.name), &mut h.value);
    }
    // A variable's name is what `{{name}}` in the requests points at.
    for (name, value) in &mut item.variables {
        // A number or JSON is changed by hand: a replace could leave neither.
        if let Value::String(value) = value {
            look(&format!("variables.{name}"), None, value);
        }
    }
    if let Some(body) = &mut item.body {
        look("body.text", None, &mut body.text);
        for (n, f) in body.form.iter_mut().enumerate() {
            look(&format!("body.form.{n}"), Some(&mut f.name), &mut f.value);
        }
        if let Some(g) = &mut body.graphql {
            look("body.graphql.query", None, &mut g.query);
            look("body.graphql.variables", None, &mut g.variables);
            if let Some(name) = &mut g.operation_name {
                look("body.graphql.operationName", None, name);
            }
            if let Some(payload) = &mut g.init_payload {
                look("body.graphql.initPayload", None, payload);
            }
        }
    }
    let messages = item.websocket.iter_mut().flat_map(|w| &mut w.messages);
    for (n, m) in messages.enumerate() {
        let place = format!("websocket.messages.{n}");
        look(&place, Some(&mut m.name), &mut m.text);
    }
    if let Some(scripts) = &mut item.scripts {
        look("scripts.before", None, &mut scripts.before);
        look("scripts.after", None, &mut scripts.after);
    }
    if let Some(notes) = &mut item.notes {
        look("notes", None, notes);
    }
    for (n, tag) in item.tags.iter_mut().enumerate() {
        look(&format!("tags.{n}"), None, tag);
    }
}

/// The places whose whole value is a credential by its name (`Authorization`).
fn hidden(item: &ApiItem) -> BTreeSet<String> {
    detect::scan(item)
        .into_iter()
        .filter(|f| f.why == ApiFindingWhy::SecretHeader)
        .map(|f| f.place)
        .collect()
}

/// The value as it may be shown, and whether a match of `swap` is in what it hides.
fn shown(swap: &Swap, hidden: bool, value: &str) -> (String, bool) {
    let shown = if hidden {
        HIDDEN.to_owned()
    } else {
        detect::masked(value)
    };
    let secret = swap.at(value).len() != swap.at(&shown).len();
    (shown, secret)
}

fn changes(item: &ApiItem, swap: &Swap) -> Vec<ApiReplaceChange> {
    let hidden = hidden(item);
    // The names a value is shown beside; `visit` gives only those that can change.
    let label = |place: &str| -> Option<String> {
        let (part, n) = place.rsplit_once('.')?;
        match part {
            "params" => item.params.get(n.parse::<usize>().ok()?).map(|p| &p.name),
            "variables" => return Some(n.to_owned()),
            _ => None,
        }
        .cloned()
    };
    let mut out = Vec::new();
    visit(&mut item.clone(), &mut |place, name, value| {
        let in_name = name.as_ref().is_some_and(|n| !swap.at(n).is_empty());
        if !in_name && swap.at(value).is_empty() {
            return;
        }
        let (text, secret) = shown(swap, hidden.contains(place), value);
        let beside = name.map(|n| n.clone());
        if secret {
            let before = match beside.or_else(|| label(place)) {
                Some(name) => format!("{name}: {HIDDEN}"),
                None => HIDDEN.to_owned(),
            };
            out.push(ApiReplaceChange {
                place: place.to_owned(),
                secret,
                lines: vec![ApiReplaceLine {
                    before,
                    after: None,
                }],
                more_lines: 0,
            });
            return;
        }
        let (mut lines, more_lines) = match &beside {
            Some(name) => swap.lines(&format!("{name}: {text}")),
            None => swap.lines(&text),
        };
        // The name that stays is shown, so the value says what it is.
        if let Some(name) = beside.is_none().then(|| label(place)).flatten() {
            for l in &mut lines {
                l.before = format!("{name}: {}", l.before);
                l.after = l.after.take().map(|a| format!("{name}: {a}"));
            }
        }
        out.push(ApiReplaceChange {
            place: place.to_owned(),
            secret,
            lines,
            more_lines,
        });
    });
    out
}

fn preview(
    all: &BTreeMap<String, ApiItem>,
    folder: Option<&str>,
    swap: &Swap,
) -> Result<ApiReplacePreviewOutput, MineError> {
    if let Some(folder) = folder
        && all.get(folder).map(|f| f.kind) != Some(ApiItemKind::Folder)
    {
        return Err(MineError::NotFound(format!("you have no folder {folder}")));
    }
    let inside = |item: &ApiItem| {
        folder.is_none_or(|f| {
            super::arrange::within(all, &item.id)
                .iter()
                .any(|id| id == f)
        })
    };
    let mut items = Vec::new();
    let mut left = MAX_CHANGES;
    let mut more = false;
    for item in in_order(all).into_iter().filter(|i| inside(i)) {
        let mut changes = changes(item, swap);
        more |= changes.len() > left;
        changes.truncate(left);
        left -= changes.len();
        if !changes.is_empty() {
            items.push(ApiReplaceItem {
                id: item.id.clone(),
                kind: item.kind,
                name: item.name.clone(),
                method: item.method.clone(),
                etag: item.etag.clone(),
                changes,
            });
        }
    }
    Ok(ApiReplacePreviewOutput { items, more })
}

/// Makes the picked changes, each request whole or not at all.
fn replace(
    items: &mut Items,
    picks: &[ApiReplacePick],
    swap: &Swap,
    now: u64,
) -> Result<ApiReplaceRunOutput, MineError> {
    if picks.len() > MAX_ITEMS {
        return Err(invalid("picks", format!("at most {MAX_ITEMS}")));
    }
    let all = decode_all(items)?;
    let mut out = ApiReplaceRunOutput {
        before: Vec::new(),
        changed: 0,
        left: Vec::new(),
    };
    for pick in picks {
        let mut leave = |why| {
            out.left.push(ApiReplaceLeft {
                id: pick.id.clone(),
                why,
            });
        };
        let Some(stored) = all.get(&pick.id).filter(|i| i.etag == pick.etag) else {
            leave(ApiReplaceLeftWhy::Changed);
            continue;
        };
        let hidden = hidden(stored);
        let mut item = stored.clone();
        let mut count = 0;
        visit(&mut item, &mut |place, name, value| {
            // A match in a secret is never changed, also when it is asked for by its place.
            if !pick.places.iter().any(|p| p == place)
                || shown(swap, hidden.contains(place), value).1
            {
                return;
            }
            let mut touched = false;
            for text in name.into_iter().chain([value]) {
                if !swap.at(text).is_empty() {
                    *text = swap.apply(text);
                    touched = true;
                }
            }
            count += u32::from(touched);
        });
        if count == 0 {
            continue;
        }
        item.name = item.name.trim().to_owned();
        item.notes = item.notes.filter(|n| !n.trim().is_empty());
        if check_draft(&draft_of(&item)).is_err() {
            leave(ApiReplaceLeftWhy::Invalid);
            continue;
        }
        item.tags = tidy_tags(item.tags);
        item.etag = random_id();
        item.updated_at = now;
        items.insert(item.id.clone(), encode(&item)?);
        out.changed += count;
        out.before.push(ApiItem {
            etag: item.etag,
            ..stored.clone()
        });
    }
    Ok(out)
}

/// `api.requests.*`: find and replace.
pub struct ApiReplaceApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.requests")]
impl ApiReplaceApi {
    /// Every change a find and replace would make in my requests and folders of this API.
    #[rpc::query(name = "replacePreview", perm = "api.read", risk = Risk::Read)]
    async fn replace_preview(
        &self,
        ctx: Ctx,
        input: ApiReplaceInput,
    ) -> ToolResult<ApiReplacePreviewOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let swap = Swap::new(&input.find, &input.with, input.match_case).map_err(mine_error)?;
            let all = decode_all(&store.api_items(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?;
            preview(&all, input.folder.as_deref(), &swap).map_err(mine_error)
        })
        .await?)
    }

    /// Makes the picked changes of a preview. A request saved since is left as it is and named in
    /// `left`.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["find", "with"])]
    async fn replace(
        &self,
        ctx: Ctx,
        input: ApiReplaceRunInput,
    ) -> ToolResult<ApiReplaceRunOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        Ok(blocking(move || {
            let swap = Swap::new(&input.find, &input.with, input.match_case).map_err(mine_error)?;
            store
                .change_api_items(&profile, &user, |items| {
                    replace(items, &input.picks, &swap, now)
                })
                .map_err(mine_error)
        })
        .await?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(id: &str, more: serde_json::Value) -> ApiItem {
        let mut item = serde_json::json!({
            "id": id, "kind": "request", "name": "Pay", "method": "POST", "path": "/payments",
            "etag": "e", "createdAt": 0, "updatedAt": 0,
        });
        item.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        serde_json::from_value(item).unwrap()
    }

    fn swap<'a>(find: &str, with: &'a str) -> Swap<'a> {
        Swap::new(find, with, true).unwrap()
    }

    fn pick(item: &ApiItem, places: &[&str]) -> ApiReplacePick {
        ApiReplacePick {
            id: item.id.clone(),
            etag: item.etag.clone(),
            places: places.iter().map(|p| (*p).to_owned()).collect(),
        }
    }

    fn rows(items: &[&ApiItem]) -> Items {
        items
            .iter()
            .map(|i| (i.id.clone(), encode(i).unwrap()))
            .collect()
    }

    #[test]
    fn each_place_is_listed_with_its_line_before_and_after() {
        let r = item(
            "r",
            serde_json::json!({
                "name": "Card, 10 EUR",
                "params": [{ "in": "query", "name": "currency", "value": "EUR", "sendAnyway": false }],
                "headers": [{ "name": "X-EUR", "value": "yes" }],
                "scripts": { "before": "set('EUR')", "after": "", "on": true },
                "body": { "mediaType": "application/json", "form": [],
                          "text": "{\n  \"a\": \"EUR\",\n  \"b\": 1\n}" },
            }),
        );
        let got: Vec<(String, String, String)> = changes(&r, &swap("EUR", "USD"))
            .into_iter()
            .map(|c| {
                let l = c.lines[0].clone();
                (c.place, l.before, l.after.unwrap())
            })
            .collect();
        let row = |p: &str, b: &str, a: &str| (p.to_owned(), b.to_owned(), a.to_owned());
        assert_eq!(
            got,
            [
                row("name", "Card, 10 EUR", "Card, 10 USD"),
                row("params.0", "currency: EUR", "currency: USD"),
                row("headers.0", "X-EUR: yes", "X-USD: yes"),
                row("body.text", "\"a\": \"EUR\",", "\"a\": \"USD\","),
                row("scripts.before", "set('EUR')", "set('USD')"),
            ]
        );
        assert!(changes(&r, &swap("eur", "x")).is_empty(), "the case counts");
        let any = Swap::new("eur", "x", false).unwrap();
        assert_eq!(changes(&r, &any).len(), 5);
        assert_eq!(any.apply("Eur eUR É"), "x x É");
        assert_eq!(swap("aa", "a").apply("aaaaa"), "aaa", "not found in itself");
    }

    #[test]
    fn what_the_spec_owns_stays() {
        let r = item(
            "r",
            serde_json::json!({
                "endpoint": "GET /currency/{}", "path": "/currency/{id}",
                "params": [{ "in": "query", "name": "currency", "value": "a", "sendAnyway": false }],
            }),
        );
        assert!(changes(&r, &swap("currency", "money")).is_empty());
    }

    #[test]
    fn a_match_in_a_secret_is_told_without_it_and_never_changed() {
        let key = format!("ghp_{}", "x".repeat(36));
        let r = item(
            "r",
            serde_json::json!({
                "headers": [{ "name": "Authorization", "value": "hunter2" }],
                "body": { "mediaType": "application/json", "form": [],
                          "text": format!("{{\"key\": \"{key}\", \"user\": \"mia\"}}") },
            }),
        );
        let got = changes(&r, &swap("hunter2", "x"));
        assert!(got[0].secret);
        assert_eq!(got[0].lines[0].before, "Authorization: •••");
        assert_eq!(got[0].lines[0].after, None);
        let got = changes(&r, &swap("xxx", "y"));
        assert!(got[0].secret && !format!("{got:?}").contains("ghp_"));
        // Beside the secret the word is changed, and the secret stays hidden and whole.
        let got = changes(&r, &swap("mia", "bo"));
        assert!(!got[0].secret && !format!("{got:?}").contains("ghp_"));
        let mut items = rows(&[&r]);
        let out = replace(
            &mut items,
            &[pick(&r, &["headers.0", "body.text"])],
            &swap("hunter2", "x"),
            5,
        )
        .unwrap();
        assert_eq!((out.changed, out.before.len()), (0, 0));
        replace(
            &mut items,
            &[pick(&r, &["body.text"])],
            &swap("mia", "bo"),
            5,
        )
        .unwrap();
        let text = decode_all(&items).unwrap()["r"].body.clone().unwrap().text;
        assert!(text.contains(&key) && text.contains("\"bo\""));
    }

    #[test]
    fn only_the_picked_places_of_unchanged_requests() {
        let a = item("a", serde_json::json!({ "name": "EUR", "notes": "EUR" }));
        let b = item("b", serde_json::json!({ "name": "EUR" }));
        let mut old = pick(&b, &["name"]);
        old.etag = "older".into();
        let mut items = rows(&[&a, &b]);
        let out = replace(
            &mut items,
            &[pick(&a, &["notes"]), old],
            &swap("EUR", "USD"),
            9,
        )
        .unwrap();
        let all = decode_all(&items).unwrap();
        assert_eq!(
            (all["a"].name.as_str(), all["a"].notes.as_deref()),
            ("EUR", Some("USD"))
        );
        assert_eq!(all["b"].name, "EUR");
        assert_eq!(out.changed, 1);
        assert_eq!(
            out.left,
            [ApiReplaceLeft {
                id: "b".into(),
                why: ApiReplaceLeftWhy::Changed
            }]
        );
        // What undoes it: the request as it was, on the etag it has now.
        assert_eq!(out.before[0].notes.as_deref(), Some("EUR"));
        assert_eq!(out.before[0].etag, all["a"].etag);
        assert_ne!(all["a"].etag, a.etag);
        // One that would lose its name is left, the others are not held back.
        let out = replace(&mut items, &[pick(&b, &["name"])], &swap("EUR", ""), 9).unwrap();
        assert_eq!(out.left[0].why, ApiReplaceLeftWhy::Invalid);
        assert_eq!(decode_all(&items).unwrap()["b"].name, "EUR");
    }

    #[test]
    fn a_folder_limits_it_to_what_it_holds() {
        let folder = item(
            "f",
            serde_json::json!({ "kind": "folder", "name": "EUR", "method": null, "path": null }),
        );
        let inside = item("in", serde_json::json!({ "name": "EUR", "parent": "f" }));
        let out = item("out", serde_json::json!({ "name": "EUR" }));
        let all = decode_all(&rows(&[&folder, &inside, &out])).unwrap();
        let ids = |folder| -> BTreeSet<String> {
            preview(&all, folder, &swap("EUR", "USD"))
                .unwrap()
                .items
                .into_iter()
                .map(|i| i.id)
                .collect()
        };
        assert_eq!(ids(None).len(), 3);
        assert_eq!(ids(Some("f")), BTreeSet::from(["f".into(), "in".into()]));
        assert!(preview(&all, Some("in"), &swap("EUR", "USD")).is_err());
    }
}
