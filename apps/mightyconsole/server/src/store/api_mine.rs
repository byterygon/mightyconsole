//! Each person's own rows of the API client (DOC-30 §3.1, §3.12): `api_requests`, my requests and
//! folders, keyed `<profile>\x1f<user>\x1f<id>`; `api_prefs`, my settings for an API, keyed
//! `<profile>\x1f<user>`; and `api_usage`, the bytes each person keeps over every API, keyed by
//! the user (DOC-30 §3.9.5); `api_samples`, the samples of an API (§3.6), keyed
//! `<profile>\x1f<author>\x1f<id>` so their bytes count to their author. Values are JSON; this
//! module reads none of them, the tool does.
//!
//! The profile leads the keys so an API's rows go with it in one range (`forget_in`). Every
//! change is one transaction that checks the limits and moves the person's usage with it.

use std::collections::BTreeMap;

use ambidex_axum::accounts::StoreError;
use redb::{ReadableDatabase, ReadableTable, TableDefinition};

use super::{Store, err};

pub(crate) const API_REQUESTS: TableDefinition<&str, &[u8]> = TableDefinition::new("api_requests");
pub(crate) const API_PREFS: TableDefinition<&str, &[u8]> = TableDefinition::new("api_prefs");
pub(crate) const API_USAGE: TableDefinition<&str, u64> = TableDefinition::new("api_usage");
pub(crate) const API_SAMPLES: TableDefinition<&str, &[u8]> = TableDefinition::new("api_samples");

/// Requests and folders per person and API.
pub const MAX_ITEMS: usize = 500;
/// Samples per API.
pub const MAX_SAMPLES: usize = 1000;
/// One request, folder or settings row, as JSON.
pub const MAX_ROW: usize = 1024 * 1024;
/// What one person keeps over every API: requests, settings and samples.
pub const MAX_USAGE: u64 = 64 * 1024 * 1024;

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

fn store_err(e: impl std::fmt::Display) -> MineError {
    MineError::Store(err(e))
}

fn checked(part: &str) -> Result<&str, MineError> {
    if part.is_empty() || part.contains(SEP) {
        return Err(MineError::Invalid {
            field: "id".into(),
            message: "not an id".into(),
        });
    }
    Ok(part)
}

fn person_prefix(profile: &str, user: &str) -> Result<String, MineError> {
    Ok(format!("{}{SEP}{}{SEP}", checked(profile)?, checked(user)?))
}

fn prefs_key(profile: &str, user: &str) -> Result<String, MineError> {
    Ok(format!("{}{SEP}{}", checked(profile)?, checked(user)?))
}

/// My requests and folders of one API, by id.
pub type Items = BTreeMap<String, Vec<u8>>;

fn read_items(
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
fn move_usage(
    usage: &mut redb::Table<'_, &'static str, u64>,
    user: &str,
    before: u64,
    after: u64,
) -> Result<(), MineError> {
    let now = usage.get(user).map_err(store_err)?.map_or(0, |v| v.value());
    let next = now.saturating_sub(before).saturating_add(after);
    if after > before && next > MAX_USAGE {
        return Err(MineError::Full(format!(
            "you keep {} MiB of requests, samples and settings: delete some first",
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
        let prefix = person_prefix(profile, user)?;
        let write = self.db.begin_write().map_err(store_err)?;
        let out = {
            let mut table = write.open_table(API_REQUESTS).map_err(store_err)?;
            let before = read_items(&table, &prefix)?;
            let mut after = before.clone();
            let out = change(&mut after)?;
            if after.len() > MAX_ITEMS && after.len() > before.len() {
                return Err(MineError::Full(format!(
                    "you keep {MAX_ITEMS} requests and folders of this API: delete one first"
                )));
            }
            for (id, value) in &after {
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
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(&mut usage, user, size_of(&before), size_of(&after))?;
            out
        };
        write.commit().map_err(store_err)?;
        Ok(out)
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
            for (author, (was, now)) in sizes {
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
}

/// Removes every person's rows of an API, in a transaction the caller holds (the profile's
/// delete), giving their usage back.
pub(crate) fn forget_in(write: &redb::WriteTransaction, profile: &str) -> Result<(), StoreError> {
    let prefix = format!("{profile}{SEP}");
    let mut freed: BTreeMap<String, u64> = BTreeMap::new();
    for table in [API_REQUESTS, API_PREFS, API_SAMPLES] {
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
        move_usage(&mut usage, &user, bytes, 0).map_err(|e| match e {
            MineError::Store(e) => e,
            other => err(format!("{other:?}")),
        })?;
    }
    Ok(())
}
