//! Each person's own schema snapshots (DOC-33 Open question 10, TSK-66): `db_snapshots`, what a
//! snapshot is of ([`SnapshotRow`]) as JSON, and `db_snapshot_models`, the schema itself as the
//! tool wrote it, both keyed `<user>\x1f<id>`. Two tables, so the list never reads the models.
//!
//! The person leads the keys and every function takes the person: no function reaches another
//! person's. A person's rows go with their account (`forget_person_in`) and a connection's with
//! the connection (`forget_connection_in`), because nobody may read one whose connection is gone.

use std::collections::BTreeSet;

use ambidex_axum::accounts::StoreError;
use redb::{ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};

use super::{Store, err, json, read_json};
use crate::profiles::table::PROFILES;

pub(crate) const DB_SNAPSHOTS: TableDefinition<&str, &[u8]> = TableDefinition::new("db_snapshots");
pub(crate) const DB_SNAPSHOT_MODELS: TableDefinition<&str, &[u8]> =
    TableDefinition::new("db_snapshot_models");

/// Snapshots per person.
pub const MAX_SNAPSHOTS: usize = 50;
/// What one person's snapshots may take together.
pub const MAX_USAGE: u64 = 64 * 1024 * 1024;

const SEP: char = '\u{1f}';

/// What a snapshot is of.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRow {
    pub name: String,
    /// The connection (stored profile) it was taken on.
    pub profile_id: String,
    pub schema: String,
    /// Unix ms.
    pub taken_at: u64,
    /// The size of its model.
    pub bytes: u64,
}

/// Why a snapshot was not kept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeepError {
    /// The connection was deleted meanwhile.
    ConnectionGone,
    /// Over [`MAX_SNAPSHOTS`].
    TooMany,
    /// Over [`MAX_USAGE`].
    TooLarge,
    Store(StoreError),
}

impl From<StoreError> for KeepError {
    fn from(e: StoreError) -> KeepError {
        KeepError::Store(e)
    }
}

fn prefix(user: &str) -> Result<String, StoreError> {
    if user.is_empty() || user.contains(SEP) {
        return Err(err("not a person's id"));
    }
    Ok(format!("{user}{SEP}"))
}

fn read_rows(
    table: &impl ReadableTable<&'static str, &'static [u8]>,
    prefix: &str,
) -> Result<Vec<(String, SnapshotRow)>, StoreError> {
    let mut out = Vec::new();
    for row in table.range(prefix..).map_err(err)? {
        let (key, value) = row.map_err(err)?;
        let Some(id) = key.value().strip_prefix(prefix) else {
            break;
        };
        out.push((id.to_owned(), read_json(value.value(), "a snapshot")?));
    }
    Ok(out)
}

impl Store {
    /// Keeps a snapshot of `user`'s, within the limits and only while its connection exists,
    /// checked in the transaction that writes it.
    pub fn add_db_snapshot(
        &self,
        user: &str,
        id: &str,
        row: &SnapshotRow,
        model: &[u8],
    ) -> Result<(), KeepError> {
        let prefix = prefix(user)?;
        let key = format!("{prefix}{id}");
        // Dropping the transaction on an early return aborts it.
        let write = self.db.begin_write().map_err(err)?;
        {
            let profiles = write.open_table(PROFILES).map_err(err)?;
            if profiles
                .get(row.profile_id.as_str())
                .map_err(err)?
                .is_none()
            {
                return Err(KeepError::ConnectionGone);
            }
            let mut table = write.open_table(DB_SNAPSHOTS).map_err(err)?;
            let mine = read_rows(&table, &prefix)?;
            if mine.len() >= MAX_SNAPSHOTS {
                return Err(KeepError::TooMany);
            }
            if mine.iter().map(|(_, r)| r.bytes).sum::<u64>() + model.len() as u64 > MAX_USAGE {
                return Err(KeepError::TooLarge);
            }
            table
                .insert(key.as_str(), json(row)?.as_slice())
                .map_err(err)?;
            write
                .open_table(DB_SNAPSHOT_MODELS)
                .map_err(err)?
                .insert(key.as_str(), model)
                .map_err(err)?;
        }
        Ok(write.commit().map_err(err)?)
    }

    /// `user`'s snapshots, by id.
    pub fn db_snapshots(&self, user: &str) -> Result<Vec<(String, SnapshotRow)>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        read_rows(&read.open_table(DB_SNAPSHOTS).map_err(err)?, &prefix(user)?)
    }

    /// `user`'s snapshot `id`.
    pub fn db_snapshot(&self, user: &str, id: &str) -> Result<Option<SnapshotRow>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(DB_SNAPSHOTS).map_err(err)?;
        let found = table
            .get(format!("{}{id}", prefix(user)?).as_str())
            .map_err(err)?;
        found
            .map(|v| read_json(v.value(), "a snapshot"))
            .transpose()
    }

    /// The model of `user`'s snapshot `id`.
    pub fn db_snapshot_model(&self, user: &str, id: &str) -> Result<Option<Vec<u8>>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(DB_SNAPSHOT_MODELS).map_err(err)?;
        let found = table
            .get(format!("{}{id}", prefix(user)?).as_str())
            .map_err(err)?;
        Ok(found.map(|v| v.value().to_vec()))
    }

    /// Renames `user`'s snapshot `id`; `None` when there is none.
    pub fn rename_db_snapshot(
        &self,
        user: &str,
        id: &str,
        name: &str,
    ) -> Result<Option<SnapshotRow>, StoreError> {
        let key = format!("{}{id}", prefix(user)?);
        let write = self.db.begin_write().map_err(err)?;
        let row = {
            let mut table = write.open_table(DB_SNAPSHOTS).map_err(err)?;
            let found: Option<SnapshotRow> = table
                .get(key.as_str())
                .map_err(err)?
                .map(|v| read_json(v.value(), "a snapshot"))
                .transpose()?;
            let Some(mut row) = found else {
                return Ok(None);
            };
            row.name = name.to_owned();
            table
                .insert(key.as_str(), json(&row)?.as_slice())
                .map_err(err)?;
            row
        };
        write.commit().map_err(err)?;
        Ok(Some(row))
    }

    /// Deletes `user`'s snapshot `id`; `false` when there is none.
    pub fn delete_db_snapshot(&self, user: &str, id: &str) -> Result<bool, StoreError> {
        let key = format!("{}{id}", prefix(user)?);
        let write = self.db.begin_write().map_err(err)?;
        let found = remove_in(&write, &[key])? > 0;
        write.commit().map_err(err)?;
        Ok(found)
    }
}

/// Removes these snapshots and their models; the number of snapshots there were.
fn remove_in(write: &redb::WriteTransaction, keys: &[String]) -> Result<usize, StoreError> {
    let mut rows = write.open_table(DB_SNAPSHOTS).map_err(err)?;
    let mut models = write.open_table(DB_SNAPSHOT_MODELS).map_err(err)?;
    let mut gone = 0;
    for key in keys {
        gone += usize::from(rows.remove(key.as_str()).map_err(err)?.is_some());
        models.remove(key.as_str()).map_err(err)?;
    }
    Ok(gone)
}

/// Removes a deleted person's snapshots, in their account's transaction; how many. The keys say
/// whose they are, so a row that does not read goes too.
pub(crate) fn forget_person_in(
    write: &redb::WriteTransaction,
    user: &str,
) -> Result<usize, StoreError> {
    let prefix = prefix(user)?;
    let mut keys = Vec::new();
    for row in write
        .open_table(DB_SNAPSHOTS)
        .map_err(err)?
        .range(prefix.as_str()..)
        .map_err(err)?
    {
        let (key, _) = row.map_err(err)?;
        if !key.value().starts_with(&prefix) {
            break;
        }
        keys.push(key.value().to_owned());
    }
    remove_in(write, &keys)
}

/// Whether the row `value` is of the connection `profile`. A row that does not read whole is, when
/// it still names the connection as [`SnapshotRow`] is written: a name or a schema that holds the
/// same text has its quotes escaped.
fn is_of(value: &[u8], profile: &str) -> Result<bool, StoreError> {
    if let Ok(row) = read_json::<SnapshotRow>(value, "a snapshot") {
        return Ok(row.profile_id == profile);
    }
    let named = [b"\"profileId\":", json(&profile)?.as_slice()].concat();
    Ok(value.windows(named.len()).any(|w| w == named))
}

/// Removes every person's snapshots of a deleted connection, in its transaction. A row that does
/// not read and does not name the connection stays, and does not stop the delete.
pub(crate) fn forget_connection_in(
    write: &redb::WriteTransaction,
    profile: &str,
) -> Result<(), StoreError> {
    let mut keys = Vec::new();
    for row in write
        .open_table(DB_SNAPSHOTS)
        .map_err(err)?
        .iter()
        .map_err(err)?
    {
        let (key, value) = row.map_err(err)?;
        if is_of(value.value(), profile)? {
            keys.push(key.value().to_owned());
        }
    }
    remove_in(write, &keys).map(|_| ())
}

/// The people who keep snapshots.
pub(crate) fn people_in(write: &redb::WriteTransaction) -> Result<BTreeSet<String>, StoreError> {
    let table = write.open_table(DB_SNAPSHOTS).map_err(err)?;
    let mut out = BTreeSet::new();
    for row in table.iter().map_err(err)? {
        let (key, _) = row.map_err(err)?;
        if let Some((user, _)) = key.value().split_once(SEP) {
            out.insert(user.to_owned());
        }
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::profiles::table::{Ownership, StoredProfile};

    #[test]
    fn a_snapshot_is_kept_within_the_limits_and_only_while_its_connection_exists() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let profile: StoredProfile = super::super::tests::owned_row("p", "db", Ownership::Shared);
        store.put_profile(profile, None, |_, _| Ok(())).unwrap();
        let row = |profile: &str, bytes: u64| SnapshotRow {
            name: "n".into(),
            profile_id: profile.into(),
            schema: "public".into(),
            taken_at: 1,
            bytes,
        };
        assert_eq!(
            store.add_db_snapshot("u", "1", &row("gone", 2), b"{}"),
            Err(KeepError::ConnectionGone)
        );
        // All but three bytes of what one person may keep, by the size the rows give.
        store
            .add_db_snapshot("u", "1", &row("p", MAX_USAGE - 3), b"{}")
            .unwrap();
        assert_eq!(
            store.add_db_snapshot("u", "2", &row("p", 4), b"{12}"),
            Err(KeepError::TooLarge)
        );
        store
            .add_db_snapshot("u", "2", &row("p", 3), b"{1}")
            .unwrap();
        // Another person's snapshots count for nobody else, not even one whose id starts alike.
        store
            .add_db_snapshot("u2", "1", &row("p", 2), b"{}")
            .unwrap();
        assert_eq!(store.db_snapshots("u").unwrap().len(), 2);
        assert_eq!(store.db_snapshot("u2", "2").unwrap(), None);
        assert_eq!(store.db_snapshot_model("u2", "2").unwrap(), None);
        assert_eq!(store.rename_db_snapshot("u2", "2", "x").unwrap(), None);
        assert!(!store.delete_db_snapshot("u2", "2").unwrap());
        assert_eq!(
            store.db_snapshot_model("u", "2").unwrap().as_deref(),
            Some(&b"{1}"[..])
        );
        // An id cannot name another person's row, and nobody is nobody.
        assert!(store.db_snapshots("").is_err() && store.db_snapshots("u\u{1f}2").is_err());
        assert!(store.delete_db_snapshot("u", "2").unwrap());
        assert_eq!(store.db_snapshot_model("u", "2").unwrap(), None);
        assert_eq!(store.db_snapshots("u").unwrap().len(), 1);
    }

    #[test]
    fn a_row_that_does_not_read_stops_no_delete() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let of = |profile: &str, name: &str| {
            let row = SnapshotRow {
                name: name.into(),
                profile_id: profile.into(),
                schema: "public".into(),
                taken_at: 1,
                bytes: 2,
            };
            json(&row).unwrap()
        };
        // Cut in the middle: the connection's name is still there.
        let cut = |profile: &str| of(profile, "n").split_last_chunk::<9>().unwrap().0.to_vec();
        let rows: [(&str, Vec<u8>); 7] = [
            ("u\u{1f}whole", of("p", "n")),
            ("u\u{1f}cut", cut("p")),
            ("u\u{1f}other", of("p2", r#"","profileId":"p""#)),
            ("v\u{1f}noise", b"\xff\0 p".to_vec()),
            ("v\u{1f}cut-other", cut("p2")),
            ("v\u{1f}cut-quoting", {
                let mut row = of("p2", r#"","profileId":"p""#);
                row.pop();
                row
            }),
            ("v2\u{1f}whole", of("p2", "n")),
        ];
        let write = store.db.begin_write().unwrap();
        {
            let mut table = write.open_table(DB_SNAPSHOTS).unwrap();
            let mut models = write.open_table(DB_SNAPSHOT_MODELS).unwrap();
            for (key, value) in &rows {
                table.insert(*key, value.as_slice()).unwrap();
                models.insert(*key, b"{}".as_slice()).unwrap();
            }
        }
        let kept = |write: &redb::WriteTransaction| {
            [DB_SNAPSHOTS, DB_SNAPSHOT_MODELS].map(|t| {
                let table = write.open_table(t).unwrap();
                let keys = table.iter().unwrap();
                keys.map(|r| r.unwrap().0.value().replace('\u{1f}', "/"))
                    .collect::<Vec<_>>()
            })
        };
        forget_connection_in(&write, "p").unwrap();
        let left = [
            "u/other",
            "v/cut-other",
            "v/cut-quoting",
            "v/noise",
            "v2/whole",
        ];
        assert_eq!(kept(&write), [left, left]);
        // A person's go with them whether they read or not, and nobody else's.
        assert_eq!(forget_person_in(&write, "v").unwrap(), 3);
        let left = ["u/other", "v2/whole"];
        assert_eq!(kept(&write), [left, left]);
    }
}
