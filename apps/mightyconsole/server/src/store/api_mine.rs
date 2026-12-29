//! Each person's own rows of the API client (DOC-30 §3.1, §3.12): `api_requests`, my requests and
//! folders, keyed `<profile>\x1f<user>\x1f<id>`; `api_trash`, those I deleted, by [`trash_id`]
//! (TSK-395); `api_prefs`, my settings for an API, keyed
//! `<profile>\x1f<user>`; and `api_usage`, the bytes each person keeps over every API, keyed by
//! the user (DOC-30 §3.9.5); `api_samples`, the samples of an API (§3.6), keyed
//! `<profile>\x1f<author>\x1f<id>` so their bytes count to their author; `api_history` and
//! `api_history_responses`, my last sends and the responses I chose to keep (§3.16, OQ 23),
//! keyed `<profile>\x1f<user>\x1f<id>` with an id that starts with the send's time. Values are
//! JSON; this module reads none of them, the tool does.
//!
//! The profile leads the keys so an API's rows go with it in one range (`forget_in`). Every
//! change is one transaction that checks the limits and moves the person's usage with it.

use std::collections::BTreeMap;

use ambidex_axum::accounts::StoreError;
use redb::{ReadableDatabase, ReadableTable, TableDefinition};

use super::{Store, err};

pub(crate) const API_REQUESTS: TableDefinition<&str, &[u8]> = TableDefinition::new("api_requests");
/// What I deleted, for [`TRASH_MS`]: a request's or folder's row as it was.
pub(crate) const API_TRASH: TableDefinition<&str, &[u8]> = TableDefinition::new("api_trash");
pub(crate) const API_PREFS: TableDefinition<&str, &[u8]> = TableDefinition::new("api_prefs");
pub(crate) const API_USAGE: TableDefinition<&str, u64> = TableDefinition::new("api_usage");
pub(crate) const API_SAMPLES: TableDefinition<&str, &[u8]> = TableDefinition::new("api_samples");
pub(crate) const API_HISTORY: TableDefinition<&str, &[u8]> = TableDefinition::new("api_history");
pub(crate) const API_HISTORY_RESPONSES: TableDefinition<&str, &[u8]> =
    TableDefinition::new("api_history_responses");

/// Requests and folders per person and API.
pub const MAX_ITEMS: usize = 500;
/// Samples per API.
pub const MAX_SAMPLES: usize = 1000;
/// One request, folder or settings row, as JSON.
pub const MAX_ROW: usize = 1024 * 1024;
/// What one person keeps over every API: requests, settings, samples and history.
pub const MAX_USAGE: u64 = 64 * 1024 * 1024;
/// My sends kept per API (DOC-30 OQ 23).
pub const MAX_HISTORY: usize = 200;
/// How long a send is kept, and its response (headers and body).
pub const HISTORY_MS: u64 = 30 * 24 * 3600 * 1000;
pub const HISTORY_RESPONSE_MS: u64 = 7 * 24 * 3600 * 1000;
/// How long the trash keeps a request or folder (DOC-30 OQ 58).
pub const TRASH_MS: u64 = 30 * 24 * 3600 * 1000;
/// A kept response body, and the kept response with its headers.
pub const MAX_HISTORY_BODY: usize = 1024 * 1024;
pub const MAX_HISTORY_RESPONSE: usize = 2 * 1024 * 1024;
/// The digits of the time an id starts with.
const TIME_DIGITS: usize = 16;

const SEP: char = '\u{1f}';

/// Why a change of my rows was refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MineError {
    /// No such row of mine.
    NotFound(String),
    /// Another version is stored, or the change breaks a rule over my rows.
    Conflict(String),
    /// Over a limit: delete one first.
    Full(String),
    /// Not the caller's to change.
    Forbidden(String),
    /// A value the tool refused.
    Invalid {
        field: String,
        message: String,
    },
    Store(StoreError),
}

impl From<StoreError> for MineError {
    fn from(e: StoreError) -> MineError {
        MineError::Store(e)
    }
}

pub(super) fn store_err(e: impl std::fmt::Display) -> MineError {
    MineError::Store(err(e))
}

fn mine_store_err(e: MineError) -> StoreError {
    match e {
        MineError::Store(e) => e,
        other => err(format!("{other:?}")),
    }
}

pub(super) fn checked(part: &str) -> Result<&str, MineError> {
    if part.is_empty() || part.contains(SEP) {
        return Err(MineError::Invalid {
            field: "id".into(),
            message: "not an id".into(),
        });
    }
    Ok(part)
}

pub(super) fn person_prefix(profile: &str, user: &str) -> Result<String, MineError> {
    Ok(format!("{}{SEP}{}{SEP}", checked(profile)?, checked(user)?))
}

fn prefs_key(profile: &str, user: &str) -> Result<String, MineError> {
    Ok(format!("{}{SEP}{}", checked(profile)?, checked(user)?))
}

/// My requests and folders of one API, by id.
pub type Items = BTreeMap<String, Vec<u8>>;

pub(super) fn read_items(
    table: &impl ReadableTable<&'static str, &'static [u8]>,
    prefix: &str,
) -> Result<Items, MineError> {
    let mut out = Items::new();
    for row in table.range(prefix..).map_err(store_err)? {
        let (key, value) = row.map_err(store_err)?;
        let Some(id) = key.value().strip_prefix(prefix) else {
            break;
        };
        out.insert(id.to_owned(), value.value().to_vec());
    }
    Ok(out)
}

/// Writes what changed between `before` and `after`, each row at most [`MAX_ROW`].
fn write_items(
    table: &mut redb::Table<'_, &'static str, &'static [u8]>,
    prefix: &str,
    before: &Items,
    after: &Items,
) -> Result<(), MineError> {
    for (id, value) in after {
        checked(id)?;
        if value.len() > MAX_ROW && before.get(id) != Some(value) {
            return Err(MineError::Full(format!(
                "a request is at most {} MiB",
                MAX_ROW / (1024 * 1024)
            )));
        }
    }
    for id in before.keys().filter(|id| !after.contains_key(*id)) {
        table
            .remove(format!("{prefix}{id}").as_str())
            .map_err(store_err)?;
    }
    for (id, value) in after.iter().filter(|(id, v)| before.get(*id) != Some(*v)) {
        table
            .insert(format!("{prefix}{id}").as_str(), value.as_slice())
            .map_err(store_err)?;
    }
    Ok(())
}

/// The samples of one API, by id: their author and their JSON.
pub type Samples = BTreeMap<String, (String, Vec<u8>)>;

fn read_samples(
    table: &impl ReadableTable<&'static str, &'static [u8]>,
    prefix: &str,
) -> Result<Samples, MineError> {
    let mut out = Samples::new();
    for row in table.range(prefix..).map_err(store_err)? {
        let (key, value) = row.map_err(store_err)?;
        let Some(rest) = key.value().strip_prefix(prefix) else {
            break;
        };
        if let Some((author, id)) = rest.split_once(SEP) {
            out.insert(id.to_owned(), (author.to_owned(), value.value().to_vec()));
        }
    }
    Ok(out)
}

fn size_of(items: &Items) -> u64 {
    items.values().map(|v| v.len() as u64).sum()
}

/// Moves `user`'s usage by `before` → `after` bytes, refused past [`MAX_USAGE`] when it grows.
pub(super) fn move_usage(
    usage: &mut redb::Table<'_, &'static str, u64>,
    user: &str,
    before: u64,
    after: u64,
) -> Result<(), MineError> {
    let now = usage.get(user).map_err(store_err)?.map_or(0, |v| v.value());
    let next = now.saturating_sub(before).saturating_add(after);
    if after > before && next > MAX_USAGE {
        return Err(MineError::Full(format!(
            "you keep {} MiB of requests, samples and settings: delete some for good first (the \
             trash counts too)",
            MAX_USAGE / (1024 * 1024)
        )));
    }
    if next == 0 {
        usage.remove(user).map_err(store_err)?;
    } else {
        usage.insert(user, next).map_err(store_err)?;
    }
    Ok(())
}

impl Store {
    /// My requests and folders of `profile`.
    pub fn api_items(&self, profile: &str, user: &str) -> Result<Items, MineError> {
        let read = self.db.begin_read().map_err(store_err)?;
        let table = read.open_table(API_REQUESTS).map_err(store_err)?;
        read_items(&table, &person_prefix(profile, user)?)
    }

    /// Changes my requests and folders of `profile` in one transaction: `change` gets them all,
    /// edits the map and answers what the call returns. Refused past [`MAX_ITEMS`], [`MAX_ROW`]
    /// or the person's [`MAX_USAGE`] (a change that shrinks is never refused).
    pub fn change_api_items<T>(
        &self,
        profile: &str,
        user: &str,
        change: impl FnOnce(&mut Items) -> Result<T, MineError>,
    ) -> Result<T, MineError> {
        self.change_items(profile, user, false, |items, _| change(items))
    }

    /// As [`Store::change_api_items`], with my trash of `profile` too, by [`trash_id`].
    pub fn change_api_items_and_trash<T>(
        &self,
        profile: &str,
        user: &str,
        change: impl FnOnce(&mut Items, &mut Items) -> Result<T, MineError>,
    ) -> Result<T, MineError> {
        self.change_items(profile, user, true, change)
    }

    fn change_items<T>(
        &self,
        profile: &str,
        user: &str,
        with_trash: bool,
        change: impl FnOnce(&mut Items, &mut Items) -> Result<T, MineError>,
    ) -> Result<T, MineError> {
        let prefix = person_prefix(profile, user)?;
        let write = self.db.begin_write().map_err(store_err)?;
        let out = {
            let mut table = write.open_table(API_REQUESTS).map_err(store_err)?;
            let mut trash_table = write.open_table(API_TRASH).map_err(store_err)?;
            let before = read_items(&table, &prefix)?;
            let trash_before = match with_trash {
                true => read_items(&trash_table, &prefix)?,
                false => Items::new(),
            };
            let (mut after, mut trash_after) = (before.clone(), trash_before.clone());
            let out = change(&mut after, &mut trash_after)?;
            if after.len() > MAX_ITEMS && after.len() > before.len() {
                return Err(MineError::Full(format!(
                    "you keep {MAX_ITEMS} requests and folders of this API: delete one first"
                )));
            }
            write_items(&mut table, &prefix, &before, &after)?;
            write_items(&mut trash_table, &prefix, &trash_before, &trash_after)?;
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(
                &mut usage,
                user,
                size_of(&before) + size_of(&trash_before),
                size_of(&after) + size_of(&trash_after),
            )?;
            out
        };
        write.commit().map_err(store_err)?;
        Ok(out)
    }

    /// My trash of `profile` at `now`, by [`trash_id`]: what is past its time is left out.
    pub fn api_trash(&self, profile: &str, user: &str, now: u64) -> Result<Items, MineError> {
        let read = self.db.begin_read().map_err(store_err)?;
        let table = read.open_table(API_TRASH).map_err(store_err)?;
        let mut rows = read_items(&table, &person_prefix(profile, user)?)?;
        rows.retain(|id, _| in_trash_at(id, now));
        Ok(rows)
    }

    /// Removes from everyone's trash what is past its time at `now`; gives back how many rows.
    pub fn sweep_api_trash(&self, now: u64) -> Result<usize, StoreError> {
        let mut old = Vec::new();
        {
            let read = self.db.begin_read().map_err(err)?;
            let table = read.open_table(API_TRASH).map_err(err)?;
            for row in table.iter().map_err(err)? {
                let (key, _) = row.map_err(err)?;
                let key = key.value();
                if !in_trash_at(key.rsplit(SEP).next().unwrap_or_default(), now) {
                    old.push(key.to_owned());
                }
            }
        }
        if old.is_empty() {
            return Ok(0);
        }
        let write = self.db.begin_write().map_err(err)?;
        let mut gone = 0;
        {
            let mut table = write.open_table(API_TRASH).map_err(err)?;
            let mut usage = write.open_table(API_USAGE).map_err(err)?;
            for key in &old {
                let freed = table
                    .remove(key.as_str())
                    .map_err(err)?
                    .map(|v| v.value().len() as u64);
                // Restored or deleted for good meanwhile.
                let Some(freed) = freed else { continue };
                gone += 1;
                move_usage(&mut usage, person_of(key).unwrap_or_default(), freed, 0)
                    .map_err(mine_store_err)?;
            }
        }
        write.commit().map_err(err)?;
        Ok(gone)
    }

    /// My settings for `profile`, `None` when I set nothing.
    pub fn api_prefs(&self, profile: &str, user: &str) -> Result<Option<Vec<u8>>, MineError> {
        let read = self.db.begin_read().map_err(store_err)?;
        let table = read.open_table(API_PREFS).map_err(store_err)?;
        let key = prefs_key(profile, user)?;
        Ok(table
            .get(key.as_str())
            .map_err(store_err)?
            .map(|v| v.value().to_vec()))
    }

    /// Writes my settings for `profile` (`None` removes them), as [`Store::change_api_items`].
    pub fn change_api_prefs<T>(
        &self,
        profile: &str,
        user: &str,
        change: impl FnOnce(Option<Vec<u8>>) -> Result<(Option<Vec<u8>>, T), MineError>,
    ) -> Result<T, MineError> {
        let key = prefs_key(profile, user)?;
        let write = self.db.begin_write().map_err(store_err)?;
        let out = {
            let mut table = write.open_table(API_PREFS).map_err(store_err)?;
            let before = table
                .get(key.as_str())
                .map_err(store_err)?
                .map(|v| v.value().to_vec());
            let (after, out) = change(before.clone())?;
            if after.as_ref().is_some_and(|v| v.len() > MAX_ROW) {
                return Err(MineError::Full(format!(
                    "your settings for an API are at most {} MiB",
                    MAX_ROW / (1024 * 1024)
                )));
            }
            match &after {
                Some(value) => table.insert(key.as_str(), value.as_slice()),
                None => table.remove(key.as_str()),
            }
            .map_err(store_err)?;
            let len = |v: &Option<Vec<u8>>| v.as_ref().map_or(0, |v| v.len() as u64);
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(&mut usage, user, len(&before), len(&after))?;
            out
        };
        write.commit().map_err(store_err)?;
        Ok(out)
    }

    /// The samples of `profile`.
    pub fn api_samples(&self, profile: &str) -> Result<Samples, MineError> {
        let read = self.db.begin_read().map_err(store_err)?;
        let table = read.open_table(API_SAMPLES).map_err(store_err)?;
        read_samples(&table, &format!("{}{SEP}", checked(profile)?))
    }

    /// Changes the samples of `profile` in one transaction, as [`Store::change_api_items`]: each
    /// sample's bytes count to its author. Refused past [`MAX_SAMPLES`] or [`MAX_ROW`], or when
    /// an author grows past [`MAX_USAGE`].
    pub fn change_api_samples<T>(
        &self,
        profile: &str,
        change: impl FnOnce(&mut Samples) -> Result<T, MineError>,
    ) -> Result<T, MineError> {
        let prefix = format!("{}{SEP}", checked(profile)?);
        let write = self.db.begin_write().map_err(store_err)?;
        let out = {
            let mut table = write.open_table(API_SAMPLES).map_err(store_err)?;
            let before = read_samples(&table, &prefix)?;
            let mut after = before.clone();
            let out = change(&mut after)?;
            if after.len() > MAX_SAMPLES && after.len() > before.len() {
                return Err(MineError::Full(format!(
                    "this API keeps {MAX_SAMPLES} samples: delete one first"
                )));
            }
            let key = |id: &str, author: &str| format!("{prefix}{author}{SEP}{id}");
            let mut sizes: BTreeMap<&str, (u64, u64)> = BTreeMap::new();
            for (id, row) in &after {
                checked(id)?;
                checked(&row.0)?;
                if row.1.len() > MAX_ROW && before.get(id) != Some(row) {
                    return Err(MineError::Full(format!(
                        "a sample is at most {} MiB",
                        MAX_ROW / (1024 * 1024)
                    )));
                }
                sizes.entry(&row.0).or_default().1 += row.1.len() as u64;
            }
            for (id, row) in &before {
                sizes.entry(&row.0).or_default().0 += row.1.len() as u64;
                if after.get(id) != Some(row) {
                    table.remove(key(id, &row.0).as_str()).map_err(store_err)?;
                }
            }
            for (id, row) in after.iter().filter(|(id, r)| before.get(*id) != Some(*r)) {
                table
                    .insert(key(id, &row.0).as_str(), row.1.as_slice())
                    .map_err(store_err)?;
            }
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            // Only authors whose samples changed: a deleted author's usage row stays gone.
            for (author, (was, now)) in sizes.into_iter().filter(|(_, (was, now))| was != now) {
                move_usage(&mut usage, author, was, now)?;
            }
            out
        };
        write.commit().map_err(store_err)?;
        Ok(out)
    }

    /// The bytes `user` keeps over every API.
    pub fn api_usage(&self, user: &str) -> Result<u64, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(API_USAGE).map_err(err)?;
        Ok(table.get(user).map_err(err)?.map_or(0, |v| v.value()))
    }

    /// How many people keep their own data on `profile`: requests or folders, settings, or own
    /// credentials (DOC-30 OQ 51). Samples are the API's, not their author's own data.
    pub fn api_people(&self, profile: &str) -> Result<u32, StoreError> {
        use crate::secrets::{OwnerKind, table};
        let prefix = format!("{}{SEP}", checked(profile).map_err(|_| err("not an id"))?);
        let read = self.db.begin_read().map_err(err)?;
        let mut people = std::collections::BTreeSet::new();
        for def in [API_REQUESTS, API_TRASH, API_PREFS] {
            let rows = read.open_table(def).map_err(err)?;
            for row in rows.range(prefix.as_str()..).map_err(err)? {
                let (key, _) = row.map_err(err)?;
                let Some(rest) = key.value().strip_prefix(&prefix) else {
                    break;
                };
                people.insert(rest.split(SEP).next().unwrap_or_default().to_owned());
            }
        }
        let owner_prefix = format!("{profile}/");
        let secrets = read.open_table(table::SECRETS).map_err(err)?;
        let owners =
            table::owners_in(&secrets, OwnerKind::ApiPerson, &owner_prefix).map_err(err)?;
        people.extend(
            owners
                .iter()
                .filter_map(|id| id.strip_prefix(&owner_prefix).map(str::to_owned)),
        );
        Ok(u32::try_from(people.len()).unwrap_or(u32::MAX))
    }
}

/// Removes every person's rows of an API, in a transaction the caller holds (the profile's
/// delete), giving their usage back.
pub(crate) fn forget_in(write: &redb::WriteTransaction, profile: &str) -> Result<(), StoreError> {
    let prefix = format!("{profile}{SEP}");
    let mut freed: BTreeMap<String, u64> = BTreeMap::new();
    for table in [
        API_REQUESTS,
        API_TRASH,
        API_PREFS,
        API_SAMPLES,
        API_HISTORY,
        API_HISTORY_RESPONSES,
        super::api_runs::API_RUNS,
        super::api_runs::API_RUN_RESULTS,
    ] {
        let mut table = write.open_table(table).map_err(err)?;
        let mut keys = Vec::new();
        for row in table.range(prefix.as_str()..).map_err(err)? {
            let (key, value) = row.map_err(err)?;
            let key = key.value();
            let Some(rest) = key.strip_prefix(&prefix) else {
                break;
            };
            let user = rest.split(SEP).next().unwrap_or_default().to_owned();
            *freed.entry(user).or_default() += value.value().len() as u64;
            keys.push(key.to_owned());
        }
        for key in keys {
            table.remove(key.as_str()).map_err(err)?;
        }
    }
    let mut usage = write.open_table(API_USAGE).map_err(err)?;
    for (user, bytes) in freed {
        move_usage(&mut usage, &user, bytes, 0).map_err(mine_store_err)?;
    }
    Ok(())
}

/// The person of a `<profile>\x1f<user>[\x1f<id>]` key.
fn person_of(key: &str) -> Option<&str> {
    key.split(SEP).nth(1)
}

/// The person of an `api_opened` key, `<profile>\0<user>`.
fn opener_of(key: &str) -> Option<&str> {
    key.split_once('\0').map(|(_, user)| user)
}

/// Removes `user`'s own rows on every API, in a transaction the caller holds (an account's
/// delete, DOC-30 OQ 88): requests and folders, the trash, settings, history, kept responses, runs, usage and
/// last-opened times. The samples they published stay: they are the API's content. Gives back
/// how many rows went.
pub(crate) fn forget_person_in(
    write: &redb::WriteTransaction,
    user: &str,
) -> Result<usize, StoreError> {
    fn remove_keys<V: redb::Value + 'static>(
        write: &redb::WriteTransaction,
        def: TableDefinition<&'static str, V>,
        user: &str,
        person: fn(&str) -> Option<&str>,
    ) -> Result<usize, StoreError> {
        let mut table = write.open_table(def).map_err(err)?;
        let mut keys = Vec::new();
        for row in table.iter().map_err(err)? {
            let (key, _) = row.map_err(err)?;
            if person(key.value()) == Some(user) {
                keys.push(key.value().to_owned());
            }
        }
        for key in &keys {
            table.remove(key.as_str()).map_err(err)?;
        }
        Ok(keys.len())
    }
    let mut gone = 0;
    for def in [
        API_REQUESTS,
        API_TRASH,
        API_PREFS,
        API_HISTORY,
        API_HISTORY_RESPONSES,
        super::api_runs::API_RUNS,
        super::api_runs::API_RUN_RESULTS,
    ] {
        gone += remove_keys(write, def, user, person_of)?;
    }
    gone += remove_keys(write, super::api_specs::API_OPENED, user, opener_of)?;
    gone += remove_keys(write, API_USAGE, user, |user| Some(user))?;
    Ok(gone)
}

/// The people [`forget_person_in`] would remove rows of. Kept responses are not read (they can
/// be large and this runs at every start): each has its send's row in `api_history`.
pub(crate) fn people_in(
    write: &redb::WriteTransaction,
) -> Result<std::collections::BTreeSet<String>, StoreError> {
    fn add<V: redb::Value + 'static>(
        out: &mut std::collections::BTreeSet<String>,
        write: &redb::WriteTransaction,
        def: TableDefinition<&'static str, V>,
        person: fn(&str) -> Option<&str>,
    ) -> Result<(), StoreError> {
        let table = write.open_table(def).map_err(err)?;
        for row in table.iter().map_err(err)? {
            let (key, _) = row.map_err(err)?;
            out.extend(person(key.value()).map(str::to_owned));
        }
        Ok(())
    }
    let mut out = std::collections::BTreeSet::new();
    for def in [
        API_REQUESTS,
        API_TRASH,
        API_PREFS,
        API_HISTORY,
        super::api_runs::API_RUNS,
    ] {
        add(&mut out, write, def, person_of)?;
    }
    add(&mut out, write, super::api_specs::API_OPENED, opener_of)?;
    add(&mut out, write, API_USAGE, |user| Some(user))?;
    Ok(out)
}

/// A history id: the send's time, then something unique.
pub fn history_id(at_ms: u64, unique: &str) -> String {
    format!("{at_ms:0width$}{unique}", width = TIME_DIGITS)
}

/// The id of `item` in the trash: when it was deleted, then the item the person chose (`root`),
/// which holds it or is it. The row's value stays the item's own, so a delete never needs room.
pub fn trash_id(at_ms: u64, root: &str, item: &str) -> String {
    history_id(at_ms, &format!("{root}.{item}"))
}

/// When, the root and the item of a [`trash_id`].
pub fn trash_parts(id: &str) -> Option<(u64, &str, &str)> {
    let (root, item) = id.get(TIME_DIGITS..)?.split_once('.')?;
    Some((history_time(id), root, item))
}

/// Whether the trash still keeps `id` at `now`.
pub fn in_trash_at(id: &str, now: u64) -> bool {
    now.saturating_sub(history_time(id)) <= TRASH_MS
}

pub(super) fn history_time(id: &str) -> u64 {
    id.get(..TIME_DIGITS)
        .and_then(|t| t.parse().ok())
        .unwrap_or(0)
}

/// One of my sends as kept: its id, its JSON and whether its response is kept.
pub type HistoryRow = (String, Vec<u8>, bool);

impl Store {
    /// My sends to `profile` kept at `now`, the newest first, and whether their response is.
    pub fn api_history(
        &self,
        profile: &str,
        user: &str,
        now: u64,
    ) -> Result<Vec<HistoryRow>, MineError> {
        let prefix = person_prefix(profile, user)?;
        let read = self.db.begin_read().map_err(store_err)?;
        let rows = read_items(&read.open_table(API_HISTORY).map_err(store_err)?, &prefix)?;
        let responses = read.open_table(API_HISTORY_RESPONSES).map_err(store_err)?;
        let mut out = Vec::new();
        for (id, row) in rows.into_iter().rev() {
            let age = now.saturating_sub(history_time(&id));
            if age > HISTORY_MS {
                continue;
            }
            let key = format!("{prefix}{id}");
            let body = age <= HISTORY_RESPONSE_MS
                && responses.get(key.as_str()).map_err(store_err)?.is_some();
            out.push((id, row, body));
        }
        Ok(out)
    }

    /// One send's kept response, while it is kept.
    pub fn api_history_response(
        &self,
        profile: &str,
        user: &str,
        id: &str,
        now: u64,
    ) -> Result<Option<Vec<u8>>, MineError> {
        if now.saturating_sub(history_time(id)) > HISTORY_RESPONSE_MS {
            return Ok(None);
        }
        let key = format!("{}{}", person_prefix(profile, user)?, checked(id)?);
        let read = self.db.begin_read().map_err(store_err)?;
        let table = read.open_table(API_HISTORY_RESPONSES).map_err(store_err)?;
        Ok(table
            .get(key.as_str())
            .map_err(store_err)?
            .map(|v| v.value().to_vec()))
    }

    /// Keeps a send and its response, after dropping what is past its time or over
    /// [`MAX_HISTORY`]. History never refuses a send: past [`MAX_USAGE`] the response is left
    /// out, then the send. Gives back whether it was kept, and its response.
    pub fn add_api_history(
        &self,
        profile: &str,
        user: &str,
        id: &str,
        row: &[u8],
        body: Option<&[u8]>,
        now: u64,
    ) -> Result<(bool, bool), MineError> {
        let prefix = person_prefix(profile, user)?;
        let key = format!("{prefix}{}", checked(id)?);
        if row.len() > MAX_ROW {
            return Ok((false, false));
        }
        let body = body.filter(|b| b.len() <= MAX_HISTORY_RESPONSE);
        let write = self.db.begin_write().map_err(store_err)?;
        let out = {
            let mut rows = write.open_table(API_HISTORY).map_err(store_err)?;
            let mut responses = write.open_table(API_HISTORY_RESPONSES).map_err(store_err)?;
            let kept = read_items(&rows, &prefix)?;
            let mut freed = 0u64;
            let mut left = kept.len();
            for (old, value) in &kept {
                let age = now.saturating_sub(history_time(old));
                let old_key = format!("{prefix}{old}");
                // The oldest first: one over the limit makes room for this one.
                let gone = age > HISTORY_MS || left >= MAX_HISTORY;
                if gone {
                    rows.remove(old_key.as_str()).map_err(store_err)?;
                    freed += value.len() as u64;
                    left -= 1;
                }
                if (gone || age > HISTORY_RESPONSE_MS)
                    && let Some(b) = responses.remove(old_key.as_str()).map_err(store_err)?
                {
                    freed += b.value().len() as u64;
                }
            }
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(&mut usage, user, freed, 0)?;
            let has = usage.get(user).map_err(store_err)?.map_or(0, |v| v.value());
            let room = MAX_USAGE.saturating_sub(has);
            let body = body.filter(|b| (row.len() + b.len()) as u64 <= room);
            let added = row.len() as u64 + body.map_or(0, |b| b.len() as u64);
            if added <= room {
                rows.insert(key.as_str(), row).map_err(store_err)?;
                if let Some(b) = body {
                    responses.insert(key.as_str(), b).map_err(store_err)?;
                }
                move_usage(&mut usage, user, 0, added)?;
                (true, body.is_some())
            } else {
                (false, false)
            }
        };
        write.commit().map_err(store_err)?;
        Ok(out)
    }

    /// Writes what `change` makes of the send `id`; one deleted meanwhile, or `None`, changes
    /// nothing.
    pub fn change_api_history(
        &self,
        profile: &str,
        user: &str,
        id: &str,
        change: impl FnOnce(&[u8]) -> Option<Vec<u8>>,
    ) -> Result<(), MineError> {
        let key = format!("{}{}", person_prefix(profile, user)?, checked(id)?);
        let write = self.db.begin_write().map_err(store_err)?;
        {
            let mut rows = write.open_table(API_HISTORY).map_err(store_err)?;
            let old = rows.get(key.as_str()).map_err(store_err)?;
            let Some(old) = old.map(|v| v.value().to_vec()) else {
                return Ok(());
            };
            let Some(new) = change(&old).filter(|new| new.len() <= MAX_ROW) else {
                return Ok(());
            };
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(&mut usage, user, old.len() as u64, new.len() as u64)?;
            rows.insert(key.as_str(), new.as_slice())
                .map_err(store_err)?;
        }
        write.commit().map_err(store_err)
    }

    /// Deletes one of my sends, or all of them for `profile` with no id. Gives back how many.
    pub fn delete_api_history(
        &self,
        profile: &str,
        user: &str,
        id: Option<&str>,
    ) -> Result<usize, MineError> {
        let prefix = person_prefix(profile, user)?;
        let write = self.db.begin_write().map_err(store_err)?;
        let out = {
            let mut rows = write.open_table(API_HISTORY).map_err(store_err)?;
            let mut responses = write.open_table(API_HISTORY_RESPONSES).map_err(store_err)?;
            let ids: Vec<String> = match id {
                Some(id) => vec![checked(id)?.to_owned()],
                None => read_items(&rows, &prefix)?.into_keys().collect(),
            };
            let mut freed = 0u64;
            let mut count = 0;
            for id in ids {
                let key = format!("{prefix}{id}");
                if let Some(v) = rows.remove(key.as_str()).map_err(store_err)? {
                    freed += v.value().len() as u64;
                    count += 1;
                }
                if let Some(v) = responses.remove(key.as_str()).map_err(store_err)? {
                    freed += v.value().len() as u64;
                }
            }
            if id.is_some() && count == 0 {
                return Err(MineError::NotFound(format!(
                    "no send {}",
                    id.unwrap_or_default()
                )));
            }
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(&mut usage, user, freed, 0)?;
            count
        };
        write.commit().map_err(store_err)?;
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const DAY: u64 = 24 * 3600 * 1000;
    const NOW: u64 = 1_700_000_000_000;

    #[test]
    fn history_keeps_the_last_sends_for_their_time_and_counts_them() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let add = |at: u64, n: u32, body: Option<&[u8]>| {
            store
                .add_api_history(
                    "P",
                    "u",
                    &history_id(at, &format!("{n:04}")),
                    b"{}",
                    body,
                    at,
                )
                .unwrap()
        };
        assert_eq!(add(NOW - 20 * DAY, 0, Some(b"old body")), (true, true));
        assert_eq!(add(NOW, 1, Some(b"body")), (true, true));
        let list = store.api_history("P", "u", NOW).unwrap();
        assert_eq!(list.len(), 2);
        assert!(list[0].0 > list[1].0, "newest first");
        // A body is kept 7 days, a send 30.
        assert_eq!((list[0].2, list[1].2), (true, false));
        assert_eq!(
            store
                .api_history_response("P", "u", &list[0].0, NOW)
                .unwrap(),
            Some(b"body".to_vec())
        );
        assert!(
            store
                .api_history("P", "u", NOW + 31 * DAY)
                .unwrap()
                .is_empty()
        );
        assert!(store.api_history("P", "other", NOW).unwrap().is_empty());
        // Adding the second dropped the first's body, past its 7 days.
        assert_eq!(store.api_usage("u").unwrap(), 2 + 2 + 4);
        add(NOW + DAY, 2, None);
        assert_eq!(store.api_usage("u").unwrap(), 2 + 2 + 4 + 2);
        // At most MAX_HISTORY, the oldest dropped.
        for n in 3..(MAX_HISTORY as u32 + 10) {
            add(NOW + DAY + u64::from(n), n, None);
        }
        let list = store.api_history("P", "u", NOW + 2 * DAY).unwrap();
        assert_eq!(list.len(), MAX_HISTORY);
        assert!(list.iter().all(|(id, _, _)| history_time(id) > NOW + DAY));
        assert_eq!(
            store
                .delete_api_history("P", "u", Some(&list[0].0))
                .unwrap(),
            1
        );
        assert_eq!(
            store.delete_api_history("P", "u", None).unwrap(),
            MAX_HISTORY - 1
        );
        assert_eq!(store.api_usage("u").unwrap(), 0);
        assert!(matches!(
            store.delete_api_history("P", "u", Some(&list[0].0)),
            Err(MineError::NotFound(_))
        ));
    }

    #[test]
    fn the_trash_counts_to_the_person_and_is_swept_after_its_time() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let delete = |id: &'static str, at: u64| {
            store
                .change_api_items_and_trash("P", "u", |_, trash| {
                    trash.insert(trash_id(at, id, id), b"1234".to_vec());
                    Ok(())
                })
                .unwrap();
        };
        delete("a", NOW);
        delete("b", NOW + DAY);
        assert_eq!(store.api_usage("u").unwrap(), 8);
        assert_eq!(store.api_people("P").unwrap(), 1);
        assert_eq!(store.api_trash("P", "u", NOW + 30 * DAY).unwrap().len(), 2);
        // Past its time it is not shown even before the sweep.
        let later = NOW + 30 * DAY + 1;
        assert_eq!(store.api_trash("P", "u", later).unwrap().len(), 1);
        assert!(store.api_trash("P", "other", NOW).unwrap().is_empty());
        assert_eq!(store.sweep_api_trash(later).unwrap(), 1);
        assert_eq!(store.sweep_api_trash(later).unwrap(), 0);
        assert_eq!(store.api_usage("u").unwrap(), 4);
        assert_eq!(
            store.api_trash("P", "u", later).unwrap().keys().next(),
            Some(&trash_id(NOW + DAY, "b", "b"))
        );
    }

    #[test]
    fn history_never_goes_past_the_persons_usage() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        // Fill the person's usage to all but 10 bytes with settings rows of other APIs.
        let mut left = MAX_USAGE - 10;
        let mut n = 0;
        while left > 0 {
            let size = left.min(MAX_ROW as u64) as usize;
            store
                .change_api_prefs(&format!("Q{n}"), "u", |_| Ok((Some(vec![b'x'; size]), ())))
                .unwrap();
            left -= size as u64;
            n += 1;
        }
        let id = history_id(NOW, "a");
        assert_eq!(
            store
                .add_api_history("P", "u", &id, b"0123", Some(b"0123456789"), NOW)
                .unwrap(),
            (true, false),
            "the body is left out"
        );
        let id = history_id(NOW, "b");
        assert_eq!(
            store
                .add_api_history("P", "u", &id, b"0123456789", None, NOW)
                .unwrap(),
            (false, false),
            "then the send"
        );
        assert_eq!(store.api_usage("u").unwrap(), MAX_USAGE - 6);
        // A change of one counts too; one that is gone changes nothing.
        let id = history_id(NOW, "a");
        let change = |id: &str, to: &[u8]| {
            let to = to.to_vec();
            store.change_api_history("P", "u", id, |_| Some(to))
        };
        assert!(matches!(
            change(&id, b"01234567890"),
            Err(MineError::Full(_))
        ));
        change(&id, b"012345").unwrap();
        assert_eq!(store.api_usage("u").unwrap(), MAX_USAGE - 4);
        change(&history_id(NOW, "b"), b"back").unwrap();
        let rows = store.api_history("P", "u", NOW).unwrap();
        assert_eq!(rows, [(id, b"012345".to_vec(), false)]);
    }
}
