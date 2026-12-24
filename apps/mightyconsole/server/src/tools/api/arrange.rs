//! Arranging my requests and folders (DOC-30 §3.16, OQ 58; TSK-395): move and delete several at
//! once, order by hand, duplicate, and the trash that keeps what I deleted for 30 days.
//!
//! A folder is deleted, restored and duplicated with everything in it. The trash holds a row as it
//! was, so nothing in it can be sent, listed, searched, exported or published; it counts to the
//! person's storage and goes with the account and the API.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::requests::{
    ApiItem, ApiItemKind, MAX_DEPTH, MAX_NAME, check_text, decode, decode_all, depth, encode,
    in_order, invalid, levels_below, mine_error,
};
use super::{blocking, conn, store_of};
use crate::core::{Empty, Hub, ToolResult, random_id};
use crate::store::api_mine::{
    Items, MAX_ITEMS, MineError, TRASH_MS, in_trash_at, trash_id, trash_parts,
};

type All = BTreeMap<String, ApiItem>;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestIdsInput {
    pub conn_id: String,
    /// Requests and folders of mine; a folder goes with what it holds.
    pub ids: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestsMoveInput {
    pub conn_id: String,
    /// What moves; none to only order the folder.
    pub ids: Vec<String>,
    /// The folder they go to; the top when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub parent: Option<String>,
    /// The whole folder in its new order, moved ones included. One left out goes last; an id that
    /// is not in the folder any more is passed over. Left out, the moved ones have no place yet.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub order: Option<Vec<String>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestDuplicateInput {
    pub conn_id: String,
    pub id: String,
    /// The copy's name; what a folder holds keeps its names.
    pub name: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRequestDuplicateOutput {
    /// The copy.
    pub id: String,
}

/// What one delete put in my trash: a request, or a folder with what it held.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTrashEntry {
    pub id: String,
    pub kind: ApiItemKind,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub method: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub path: Option<String>,
    /// The folder it goes back to; none for the top, also when its folder is gone.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub folder: Option<String>,
    /// The requests in it, itself included.
    pub requests: u32,
    /// Unix ms.
    pub deleted_at: u64,
    /// When it is deleted for good.
    pub expires_at: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTrashListOutput {
    /// The latest deleted first.
    pub entries: Vec<ApiTrashEntry>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTrashDeleteInput {
    pub conn_id: String,
    /// Entries of the trash; all of it when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub ids: Option<Vec<String>>,
}

/// `ids`, each mine, without one that is inside another of them.
fn chosen(all: &All, ids: &[String]) -> Result<Vec<String>, MineError> {
    if ids.len() > MAX_ITEMS {
        return Err(invalid("ids", format!("at most {MAX_ITEMS}")));
    }
    if let Some(id) = ids.iter().find(|id| !all.contains_key(*id)) {
        return Err(MineError::NotFound(format!("you have no request {id}")));
    }
    let named: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    let mut seen = BTreeSet::new();
    Ok(ids
        .iter()
        .filter(|id| {
            let inside = within(all, id)
                .iter()
                .skip(1)
                .any(|up| named.contains(up.as_str()));
            !inside && seen.insert(id.as_str())
        })
        .cloned()
        .collect())
}

/// `id` and the folders above it, nearest first. A missing parent or a loop ends it.
pub(super) fn within(all: &All, id: &str) -> Vec<String> {
    let mut out = vec![id.to_owned()];
    while let Some(up) = all
        .get(&out[out.len() - 1])
        .and_then(|i| i.parent.clone())
        .filter(|p| all.contains_key(p) && !out.contains(p))
    {
        out.push(up);
    }
    out
}

/// `id` and everything in it, a folder before what it holds.
fn whole(all: &All, id: &str) -> Vec<String> {
    let mut under: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for item in all.values() {
        if let Some(parent) = &item.parent {
            under.entry(parent).or_default().push(&item.id);
        }
    }
    let mut out = vec![id.to_owned()];
    let mut at = 0;
    while at < out.len() {
        for child in under.remove(out[at].as_str()).unwrap_or_default() {
            out.push(child.to_owned());
        }
        at += 1;
    }
    out
}

/// Moves `ids` into `parent` (the top for `None`) and orders that folder as `order` says. A moved
/// item gets a new etag, so an editor open on it does not put it back with its next save.
pub fn shift(
    items: &mut Items,
    ids: &[String],
    parent: Option<&str>,
    order: Option<&[String]>,
) -> Result<(), MineError> {
    let mut all = decode_all(items)?;
    let before = all.clone();
    let ids = chosen(&all, ids)?;
    if let Some(parent) = parent {
        let folder = all
            .get(parent)
            .filter(|f| f.kind == ApiItemKind::Folder)
            .ok_or_else(|| invalid("parent", "not one of your folders of this API"))?;
        let up = within(&all, parent);
        if ids.iter().any(|id| up.contains(id)) {
            return Err(invalid("parent", "a folder cannot go inside itself"));
        }
        let at = depth(&all, folder);
        let too_deep = ids.iter().any(|id| {
            all[id].kind == ApiItemKind::Folder && at + 1 + levels_below(&all, id) > MAX_DEPTH
        });
        if too_deep {
            return Err(invalid(
                "parent",
                format!("folders nest at most {MAX_DEPTH} deep"),
            ));
        }
    }
    for id in &ids {
        if let Some(item) = all.get_mut(id)
            && item.parent.as_deref() != parent
        {
            item.parent = parent.map(str::to_owned);
            item.position = None;
            item.etag = random_id();
        }
    }
    if let Some(order) = order {
        let named: BTreeMap<&str, usize> = order
            .iter()
            .enumerate()
            .map(|(n, id)| (id.as_str(), n))
            .collect();
        let mut held: Vec<String> = in_order(&all)
            .into_iter()
            .filter(|i| i.parent.as_deref() == parent)
            .map(|i| i.id.clone())
            .collect();
        // Stable: the ones the caller did not name keep their order among themselves.
        held.sort_by_key(|id| named.get(id.as_str()).copied().unwrap_or(usize::MAX));
        for (n, id) in held.iter().enumerate() {
            if let Some(item) = all.get_mut(id) {
                item.position = Some(n as u32);
            }
        }
    }
    for (id, item) in all.iter().filter(|(id, i)| before.get(*id) != Some(*i)) {
        items.insert(id.clone(), encode(item)?);
    }
    Ok(())
}

/// Copies `id` and everything in it, right after the original; the copy's id.
pub fn duplicate(items: &mut Items, id: &str, name: &str, now: u64) -> Result<String, MineError> {
    check_text("name", name, MAX_NAME)?;
    let mut all = decode_all(items)?;
    let original = all
        .get(id)
        .cloned()
        .ok_or_else(|| MineError::NotFound(format!("you have no request {id}")))?;
    let from = whole(&all, id);
    let ids: BTreeMap<&str, String> = from.iter().map(|i| (i.as_str(), random_id())).collect();
    let place = original.position.map(|p| p + 1);
    // Makes room for it in a folder ordered by hand.
    if let Some(place) = place {
        for item in all.values_mut().filter(|i| i.parent == original.parent) {
            if let Some(p) = item.position.filter(|p| *p >= place) {
                item.position = Some(p + 1);
                items.insert(item.id.clone(), encode(item)?);
            }
        }
    }
    for old in &from {
        let mut copy = all[old].clone();
        copy.id = ids[old.as_str()].clone();
        copy.etag = random_id();
        (copy.created_at, copy.updated_at) = (now, now);
        if old == id {
            copy.name = name.trim().to_owned();
            copy.position = place;
        } else {
            copy.parent = copy.parent.and_then(|p| ids.get(p.as_str()).cloned());
        }
        items.insert(copy.id.clone(), encode(&copy)?);
    }
    Ok(ids[id].clone())
}

/// Moves `ids`, and what the folders among them hold, to the trash.
pub fn delete(
    items: &mut Items,
    trash: &mut Items,
    ids: &[String],
    now: u64,
) -> Result<(), MineError> {
    let all = decode_all(items)?;
    for root in chosen(&all, ids)? {
        for id in whole(&all, &root) {
            if let Some(row) = items.remove(&id) {
                trash.insert(trash_id(now, &root, &id), row);
            }
        }
    }
    Ok(())
}

/// One entry of the trash: its rows, the chosen item first.
struct Entry {
    at: u64,
    root: String,
    rows: Vec<String>,
    items: All,
}

/// The entries of `trash` still kept at `now`, the latest deleted first.
fn entries(trash: &Items, now: u64) -> Result<Vec<Entry>, MineError> {
    let mut out: BTreeMap<(u64, String), Entry> = BTreeMap::new();
    for (key, row) in trash.iter().filter(|(key, _)| in_trash_at(key, now)) {
        let Some((at, root, id)) = trash_parts(key) else {
            continue;
        };
        let entry = out.entry((at, root.to_owned())).or_insert_with(|| Entry {
            at,
            root: root.to_owned(),
            rows: Vec::new(),
            items: All::new(),
        });
        entry.rows.push(key.clone());
        entry.items.insert(id.to_owned(), decode(id, row)?);
    }
    Ok(out.into_values().rev().collect())
}

/// The entries of `ids`, each in the trash, the latest deleted first.
fn named(trash: &Items, ids: &[String], now: u64) -> Result<Vec<Entry>, MineError> {
    let all = entries(trash, now)?;
    if let Some(id) = ids.iter().find(|id| !all.iter().any(|e| e.root == **id)) {
        return Err(MineError::NotFound(format!("your trash has no {id}")));
    }
    Ok(all.into_iter().filter(|e| ids.contains(&e.root)).collect())
}

/// Puts `ids` back where they were. One whose folder is gone, or is now too deep for it, goes to
/// the top.
pub fn restore(
    items: &mut Items,
    trash: &mut Items,
    ids: &[String],
    now: u64,
) -> Result<(), MineError> {
    let mut all = decode_all(items)?;
    // The latest first, so a folder deleted after something in it is back before that.
    for entry in named(trash, ids, now)? {
        let root = &entry.root;
        all.extend(entry.items.clone());
        let fits = all.get(root).is_none_or(|item| match &item.parent {
            None => true,
            Some(parent) => {
                all.get(parent)
                    .is_some_and(|f| f.kind == ApiItemKind::Folder)
                    && (item.kind == ApiItemKind::Request
                        || depth(&all, item) + levels_below(&all, root) <= MAX_DEPTH)
            }
        });
        if !fits && let Some(item) = all.get_mut(root) {
            item.parent = None;
            item.position = None;
        }
        for id in entry.items.keys() {
            items.insert(id.clone(), encode(&all[id])?);
        }
        trash.retain(|key, _| !entry.rows.contains(key));
    }
    Ok(())
}

/// Deletes `ids` of the trash for good, all of it with none named.
pub fn purge(trash: &mut Items, ids: Option<&[String]>, now: u64) -> Result<(), MineError> {
    match ids {
        None => trash.clear(),
        Some(ids) => {
            let rows: BTreeSet<String> = named(trash, ids, now)?
                .into_iter()
                .flat_map(|e| e.rows)
                .collect();
            trash.retain(|key, _| !rows.contains(key));
        }
    }
    Ok(())
}

/// The trash as its list shows it.
fn list(items: &Items, trash: &Items, now: u64) -> Result<Vec<ApiTrashEntry>, MineError> {
    let all = decode_all(items)?;
    Ok(entries(trash, now)?
        .into_iter()
        .filter_map(|e| {
            let root = e.items.get(&e.root)?;
            let requests = e
                .items
                .values()
                .filter(|i| i.kind == ApiItemKind::Request)
                .count();
            Some(ApiTrashEntry {
                id: root.id.clone(),
                kind: root.kind,
                name: root.name.clone(),
                method: root.method.clone(),
                path: root.path.clone(),
                folder: root
                    .parent
                    .as_ref()
                    .and_then(|p| all.get(p))
                    .map(|f| f.name.clone()),
                requests: requests as u32,
                deleted_at: e.at,
                expires_at: e.at + TRASH_MS,
            })
        })
        .collect())
}

/// `api.requests.*`: arranging my requests and folders.
pub struct ApiArrangeApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.requests")]
impl ApiArrangeApi {
    /// Moves several of my requests and folders into a folder, and orders that folder. To sort a
    /// folder once, send its order with nothing to move.
    #[rpc::mutation(name = "move", perm = "api.read", risk = Risk::Write)]
    async fn shift(&self, ctx: Ctx, input: ApiRequestsMoveInput) -> ToolResult<Empty> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        blocking(move || {
            store
                .change_api_items(&profile, &user, |items| {
                    shift(
                        items,
                        &input.ids,
                        input.parent.as_deref(),
                        input.order.as_deref(),
                    )
                })
                .map_err(mine_error)
        })
        .await?;
        Ok(Empty {})
    }

    /// Copies one of my requests, or a folder with everything in it, next to the original.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn duplicate(
        &self,
        ctx: Ctx,
        input: ApiRequestDuplicateInput,
    ) -> ToolResult<ApiRequestDuplicateOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        let id = blocking(move || {
            store
                .change_api_items(&profile, &user, |items| {
                    duplicate(items, &input.id, &input.name, now)
                })
                .map_err(mine_error)
        })
        .await?;
        self.0
            .audit_notes()
            .add(&ctx, vec![("request", id.clone())]);
        Ok(ApiRequestDuplicateOutput { id })
    }

    /// Moves requests and folders of mine to my trash, a folder with everything in it.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn delete(&self, ctx: Ctx, input: ApiRequestIdsInput) -> ToolResult<Empty> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        blocking(move || {
            store
                .change_api_items_and_trash(&profile, &user, |items, trash| {
                    delete(items, trash, &input.ids, now)
                })
                .map_err(mine_error)
        })
        .await?;
        Ok(Empty {})
    }
}

/// `api.trash.*`: what I deleted of an API, kept 30 days.
pub struct ApiTrashApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.trash")]
impl ApiTrashApi {
    /// My trash of this API, the latest deleted first.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: super::ApiConnIdInput) -> ToolResult<ApiTrashListOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        Ok(blocking(move || {
            let items = store.api_items(&profile, &user).map_err(mine_error)?;
            let trash = store.api_trash(&profile, &user, now).map_err(mine_error)?;
            let entries = list(&items, &trash, now).map_err(mine_error)?;
            Ok(ApiTrashListOutput { entries })
        })
        .await?)
    }

    /// Puts entries of my trash back in their folder, or at the top when it is gone.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn restore(&self, ctx: Ctx, input: ApiRequestIdsInput) -> ToolResult<Empty> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        blocking(move || {
            store
                .change_api_items_and_trash(&profile, &user, |items, trash| {
                    restore(items, trash, &input.ids, now)
                })
                .map_err(mine_error)
        })
        .await?;
        Ok(Empty {})
    }

    /// Deletes entries of my trash for good, or all of it.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn delete(&self, ctx: Ctx, input: ApiTrashDeleteInput) -> ToolResult<Empty> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let now = security_types::unix_now_ms();
        blocking(move || {
            store
                .change_api_items_and_trash(&profile, &user, |_, trash| {
                    purge(trash, input.ids.as_deref(), now)
                })
                .map_err(mine_error)
        })
        .await?;
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests {
    use super::super::requests::{save, tests::draft};
    use super::*;

    const DAY: u64 = 24 * 3600 * 1000;

    fn add(items: &mut Items, kind: ApiItemKind, name: &str, parent: Option<&str>) -> String {
        save(items, draft(kind, name, parent), None, 1, None)
            .unwrap()
            .id
    }

    fn folder(items: &mut Items, name: &str, parent: Option<&str>) -> String {
        add(items, ApiItemKind::Folder, name, parent)
    }

    fn request(items: &mut Items, name: &str, parent: Option<&str>) -> String {
        add(items, ApiItemKind::Request, name, parent)
    }

    /// The names in `parent`, in order.
    fn names(items: &Items, parent: Option<&str>) -> Vec<String> {
        in_order(&decode_all(items).unwrap())
            .into_iter()
            .filter(|i| i.parent.as_deref() == parent)
            .map(|i| i.name.clone())
            .collect()
    }

    #[test]
    fn a_folder_is_by_name_until_it_is_ordered_and_a_move_goes_where_it_is_put() {
        let mut items = Items::new();
        let f = folder(&mut items, "f", None);
        let b = request(&mut items, "b", Some(&f));
        let a = request(&mut items, "a", Some(&f));
        let c = request(&mut items, "c", None);
        assert_eq!(names(&items, Some(&f)), ["a", "b"]);
        let etag = decode_all(&items).unwrap()[&c].etag.clone();
        let order = [b.clone(), c.clone(), "gone".to_owned()];
        shift(&mut items, std::slice::from_ref(&c), Some(&f), Some(&order)).unwrap();
        assert_eq!(names(&items, Some(&f)), ["b", "c", "a"]);
        let all = decode_all(&items).unwrap();
        assert_ne!(all[&c].etag, etag, "an editor open on it sees the move");
        // A new one goes last, and a save keeps the place.
        request(&mut items, "0", Some(&f));
        let mut again = draft(ApiItemKind::Request, "b2", Some(&f));
        again.id = Some(b.clone());
        save(&mut items, again, None, 2, None).unwrap();
        assert_eq!(names(&items, Some(&f)), ["b2", "c", "a", "0"]);
        // Out of the folder it has no place; the rest keep theirs.
        shift(&mut items, &[c, a], None, None).unwrap();
        assert_eq!(names(&items, None), ["a", "c", "f"]);
        assert_eq!(names(&items, Some(&f)), ["b2", "0"]);
    }

    #[test]
    fn a_move_that_breaks_the_tree_changes_nothing() {
        let mut items = Items::new();
        let mut chain = vec![folder(&mut items, "1", None)];
        for n in 2..=MAX_DEPTH {
            let up = chain[n - 2].clone();
            chain.push(folder(&mut items, &n.to_string(), Some(&up)));
        }
        let other = folder(&mut items, "other", None);
        let r = request(&mut items, "r", None);
        let before = items.clone();
        for (ids, parent) in [
            (vec![chain[0].clone()], chain[2].as_str()),
            (vec![chain[0].clone()], chain[0].as_str()),
            (vec![r.clone(), chain[0].clone()], other.as_str()),
            (vec![r.clone()], r.as_str()),
            (vec![r.clone()], "nope"),
        ] {
            let got = shift(&mut items, &ids, Some(parent), None);
            assert!(matches!(got, Err(MineError::Invalid { .. })), "{got:?}");
        }
        assert!(matches!(
            shift(&mut items, &["nope".into()], None, None),
            Err(MineError::NotFound(_))
        ));
        assert_eq!(items, before);
        // A folder named with something in it moves whole.
        shift(
            &mut items,
            &[chain[2].clone(), chain[1].clone()],
            Some(&other),
            None,
        )
        .unwrap();
        assert_eq!(names(&items, Some(&other)), ["2"]);
        assert_eq!(names(&items, Some(&chain[1])), ["3"]);
    }

    #[test]
    fn a_copy_of_a_folder_holds_copies_and_comes_after_it() {
        let mut items = Items::new();
        let f = folder(&mut items, "f", None);
        let g = folder(&mut items, "g", Some(&f));
        request(&mut items, "r", Some(&g));
        let z = request(&mut items, "z", None);
        shift(&mut items, &[], None, Some(&[f.clone(), z])).unwrap();
        let copy = duplicate(&mut items, &f, " f (copy) ", 9).unwrap();
        assert_eq!(names(&items, None), ["f", "f (copy)", "z"]);
        let all = decode_all(&items).unwrap();
        assert_eq!(all.len(), 7);
        let inner = all
            .values()
            .find(|i| i.parent.as_deref() == Some(&copy))
            .unwrap();
        assert_ne!(inner.id, g);
        assert_eq!(names(&items, Some(&inner.id)), ["r"]);
        assert_eq!(names(&items, Some(&g)), ["r"]);
        assert!(duplicate(&mut items, "nope", "x", 9).is_err());
        assert!(duplicate(&mut items, &f, " ", 9).is_err());
    }

    #[test]
    fn the_trash_gives_a_folder_back_whole_and_forgets_it_in_time() {
        let mut items = Items::new();
        let mut trash = Items::new();
        let f = folder(&mut items, "f", None);
        let g = folder(&mut items, "g", Some(&f));
        let r = request(&mut items, "r", Some(&g));
        let s = request(&mut items, "s", Some(&g));
        let before = items.clone();
        delete(&mut items, &mut trash, std::slice::from_ref(&s), DAY).unwrap();
        // The folder with something in it, both named: one entry.
        delete(&mut items, &mut trash, &[r.clone(), f.clone()], 2 * DAY).unwrap();
        assert!(items.is_empty());
        let shown = list(&items, &trash, 2 * DAY).unwrap();
        let of = |e: &ApiTrashEntry| (e.name.clone(), e.requests, e.folder.clone());
        assert_eq!(
            shown.iter().map(of).collect::<Vec<_>>(),
            [("f".into(), 1, None), ("s".into(), 1, None)]
        );
        assert_eq!(shown[0].expires_at, 32 * DAY);
        // Only what was chosen is an entry.
        assert!(matches!(
            restore(&mut items, &mut trash, &[r], 2 * DAY),
            Err(MineError::NotFound(_))
        ));
        // Both at once: the folder is back before the request it held.
        restore(&mut items, &mut trash, &[s.clone(), f.clone()], 3 * DAY).unwrap();
        assert_eq!(items, before);
        assert!(trash.is_empty());

        // Its folder is gone: to the top.
        delete(&mut items, &mut trash, std::slice::from_ref(&s), 4 * DAY).unwrap();
        delete(&mut items, &mut trash, std::slice::from_ref(&f), 5 * DAY).unwrap();
        restore(&mut items, &mut trash, std::slice::from_ref(&s), 5 * DAY).unwrap();
        assert_eq!(names(&items, None), ["s"]);
        // For good, by name and all.
        purge(&mut trash, Some(std::slice::from_ref(&f)), 5 * DAY).unwrap();
        assert!(trash.is_empty());
        delete(&mut items, &mut trash, std::slice::from_ref(&s), 6 * DAY).unwrap();
        // Past its time it cannot come back, swept or not.
        assert!(list(&items, &trash, 37 * DAY).unwrap().is_empty());
        assert!(restore(&mut items, &mut trash, &[s], 37 * DAY).is_err());
        purge(&mut trash, None, 37 * DAY).unwrap();
        assert!(trash.is_empty());
    }

    #[test]
    fn a_folder_that_no_longer_fits_its_place_is_restored_at_the_top() {
        let mut items = Items::new();
        let mut trash = Items::new();
        let a = folder(&mut items, "a", None);
        let b = folder(&mut items, "b", Some(&a));
        folder(&mut items, "c", Some(&b));
        delete(&mut items, &mut trash, std::slice::from_ref(&b), 1).unwrap();
        let x = folder(&mut items, "x", None);
        let y = folder(&mut items, "y", Some(&x));
        shift(&mut items, std::slice::from_ref(&a), Some(&y), None).unwrap();
        restore(&mut items, &mut trash, std::slice::from_ref(&b), 2).unwrap();
        assert_eq!(names(&items, None), ["b", "x"]);
        assert_eq!(names(&items, Some(&b)), ["c"]);
    }
}
