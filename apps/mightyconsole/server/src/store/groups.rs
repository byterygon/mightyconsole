//! Group records (DOC-27 §3.1): the `groups` table, keyed by the group's full name
//! (`local:<name>` or `idp:<name>`), each row a [`GroupRecord`] as a JSON object.
//!
//! Rows written before group records (TSK-138) are keyed by the bare local name and hold a JSON
//! array of member ids. They still read as `local:` groups with those members (the value's shape
//! tells them apart, so a local group whose own name starts with `local:` is no ambiguity), and
//! every write to the table first rewrites them in the new form, in the same transaction. A
//! backup copies the table as it is, so a restored store reads the same way.
//!
//! A rename and a delete move or remove the row and rewrite the editable mappings that name the
//! group in one write transaction, bumping the mappings' etag when they change. A rename also
//! rewrites the workspace assignments that name the group; a delete is refused while one names
//! it (DOC-27 OQ 2, OQ 3).
//!
//! `admins` and `memberRole` were fields of the first draft of DOC-27 (group admins, replaced by
//! workspaces on 2026-11-30): nothing writes or reads them any more, and a row that has them still
//! reads (they are kept as they are).

use std::collections::{BTreeMap, BTreeSet};

use ambidex_axum::accounts::StoreError;
use redb::{ReadableDatabase, ReadableTable, ReadableTableMetadata, Table};
use serde::{Deserialize, Serialize};

use super::{GROUP_ROLES, GROUPS, MAPPINGS_KEY, Store, StoredMappings, err, json, read_json};
use crate::authz::policy::{GroupMapping, is_group};

/// At most this many group records, local and IdP (DOC-27 OQ 9).
pub const MAX_GROUP_RECORDS: usize = 1_000;
/// A description is at most this many characters, shown only (DOC-27 §3.1).
pub const MAX_DESCRIPTION_CHARS: usize = 500;

/// A group's record (DOC-27 §3.1). A local group has one from its creation; an IdP group once a
/// tenant administrator describes it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupRecord {
    /// Principal ids (local groups only; an IdP group's members come from sign-ins).
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub members: BTreeSet<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Group admins of the first draft of DOC-27 (replaced by workspaces): kept as stored,
    /// never read for a decision.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub admins: BTreeSet<String>,
    /// The member role of the first draft of DOC-27 (replaced by workspaces): kept as stored,
    /// never read for a decision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub member_role: Option<String>,
    /// When and by whom it was made; `None` for a group made before records.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_ms: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_by: Option<String>,
    /// Its last change; `None` for a group made before records and not changed since.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_ms: Option<u64>,
}

/// Why a group write was not made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum GroupError {
    /// There is no such group.
    Missing,
    /// A group of that name exists.
    Exists,
    /// The store keeps [`MAX_GROUP_RECORDS`] already.
    Full,
    /// An editable mapping names the new name already.
    Mapped,
    /// Assignments of these workspaces name the group (a delete).
    Assigned(Vec<String>),
    Store(String),
}

impl From<StoreError> for GroupError {
    fn from(e: StoreError) -> GroupError {
        GroupError::Store(e.0)
    }
}

impl std::fmt::Display for GroupError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            GroupError::Missing => f.write_str("there is no such group"),
            GroupError::Exists => f.write_str("a group with this name exists"),
            GroupError::Full => write!(
                f,
                "this server keeps at most {MAX_GROUP_RECORDS} groups: delete one first"
            ),
            GroupError::Mapped => f.write_str("a mapping names this group already"),
            GroupError::Assigned(names) => write!(
                f,
                "assignments of the workspace(s) {} name this group: remove them first",
                names.join(", ")
            ),
            GroupError::Store(e) => write!(f, "the store: {e}"),
        }
    }
}

/// One row as read: its group and record, and whether it is in the form before records.
fn decode(key: &str, value: &[u8]) -> Result<(String, GroupRecord, bool), StoreError> {
    let raw: serde_json::Value = read_json(value, "a group")?;
    if raw.is_array() {
        let members: BTreeSet<String> = serde_json::from_value(raw)
            .map_err(|e| err(format!("the group {key:?} does not read: {e}")))?;
        let record = GroupRecord {
            members,
            ..GroupRecord::default()
        };
        return Ok((format!("local:{key}"), record, true));
    }
    if !is_group(key) {
        return Err(err(format!("a group row has the key {key:?}")));
    }
    let record: GroupRecord = serde_json::from_value(raw)
        .map_err(|e| err(format!("the group {key:?} does not read: {e}")))?;
    Ok((key.to_owned(), record, false))
}

/// Every group record in `table`, by group (legacy rows read as `local:` groups).
pub(super) fn read_all(
    table: &impl ReadableTable<&'static str, &'static [u8]>,
) -> Result<BTreeMap<String, GroupRecord>, StoreError> {
    let mut out = BTreeMap::new();
    for row in table.iter().map_err(err)? {
        let (k, v) = row.map_err(err)?;
        let (group, record, _) = decode(k.value(), v.value())?;
        if out.insert(group.clone(), record).is_some() {
            return Err(err(format!("the group {group:?} has two rows")));
        }
    }
    Ok(out)
}

type GroupsTable<'t> = Table<'t, &'static str, &'static [u8]>;

/// Rewrites the rows written before records in the new form (keyed `local:<name>`), in the
/// caller's transaction. The legacy rows are all removed before any is written back, so a legacy
/// name that is itself `local:<x>` never overwrites another legacy row.
fn migrate(table: &mut GroupsTable<'_>, now: u64) -> Result<(), StoreError> {
    let mut legacy = Vec::new();
    for row in table.iter().map_err(err)? {
        let (k, v) = row.map_err(err)?;
        let (group, record, old) = decode(k.value(), v.value())?;
        if old {
            legacy.push((k.value().to_owned(), group, record));
        }
    }
    for (key, _, _) in &legacy {
        table.remove(key.as_str()).map_err(err)?;
    }
    for (_, group, mut record) in legacy {
        if table.get(group.as_str()).map_err(err)?.is_some() {
            return Err(err(format!("the group {group:?} has two rows")));
        }
        record.updated_ms = Some(now);
        table
            .insert(group.as_str(), json(&record)?.as_slice())
            .map_err(err)?;
    }
    Ok(())
}

fn get(table: &GroupsTable<'_>, group: &str) -> Result<Option<GroupRecord>, StoreError> {
    table
        .get(group)
        .map_err(err)?
        .map(|v| read_json(v.value(), "a group"))
        .transpose()
}

fn put(table: &mut GroupsTable<'_>, group: &str, record: &GroupRecord) -> Result<(), StoreError> {
    table.insert(group, json(record)?.as_slice()).map_err(err)?;
    Ok(())
}

fn full(table: &GroupsTable<'_>) -> Result<bool, StoreError> {
    Ok(table.len().map_err(err)? >= MAX_GROUP_RECORDS as u64)
}

/// Rewrites the editable mappings with `change`; bumps the etag when they changed. Returns the
/// etag after.
fn rewrite_mappings(
    write: &redb::WriteTransaction,
    change: impl FnOnce(&mut Vec<GroupMapping>),
) -> Result<u64, StoreError> {
    let mut table = write.open_table(GROUP_ROLES).map_err(err)?;
    let mut stored: StoredMappings = table
        .get(MAPPINGS_KEY)
        .map_err(err)?
        .map(|v| read_json(v.value(), "the group mappings"))
        .transpose()?
        .unwrap_or_default();
    let before = stored.mappings.clone();
    change(&mut stored.mappings);
    if stored.mappings != before {
        stored.etag += 1;
        table
            .insert(MAPPINGS_KEY, json(&stored)?.as_slice())
            .map_err(err)?;
    }
    Ok(stored.etag)
}

impl Store {
    /// Every group record, by group (`local:<name>`, `idp:<name>`).
    pub fn group_records(&self) -> Result<BTreeMap<String, GroupRecord>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        read_all(&read.open_table(GROUPS).map_err(err)?)
    }

    /// Adds a group record; refused when the group has one or the store is full.
    pub fn create_group(
        &self,
        group: &str,
        record: &GroupRecord,
        now: u64,
    ) -> Result<(), GroupError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(GROUPS).map_err(err)?;
            migrate(&mut table, now)?;
            if get(&table, group)?.is_some() {
                return Err(GroupError::Exists);
            }
            if full(&table)? {
                return Err(GroupError::Full);
            }
            put(&mut table, group, record)?;
        }
        write.commit().map_err(err)?;
        Ok(())
    }

    /// Changes a group's record and stamps `updatedMs`. A group without one gets one made from
    /// `made` (an IdP group described for the first time), or the change is refused as
    /// [`GroupError::Missing`] when `made` is `None`.
    pub fn update_group<T>(
        &self,
        group: &str,
        now: u64,
        made: Option<GroupRecord>,
        change: impl FnOnce(&mut GroupRecord) -> T,
    ) -> Result<T, GroupError> {
        let write = self.db.begin_write().map_err(err)?;
        let out = {
            let mut table = write.open_table(GROUPS).map_err(err)?;
            migrate(&mut table, now)?;
            let mut record = match (get(&table, group)?, made) {
                (Some(record), _) => record,
                (None, Some(made)) if !full(&table)? => made,
                (None, Some(_)) => return Err(GroupError::Full),
                (None, None) => return Err(GroupError::Missing),
            };
            let out = change(&mut record);
            record.updated_ms = Some(now);
            put(&mut table, group, &record)?;
            out
        };
        write.commit().map_err(err)?;
        Ok(out)
    }

    /// Removes `user` from every local group (a deleted account), in one transaction.
    pub fn remove_member_everywhere(&self, user: &str, now: u64) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(GROUPS).map_err(err)?;
            migrate(&mut table, now)?;
            let records = read_all(&table)?;
            for (group, mut record) in records {
                if record.members.remove(user) {
                    record.updated_ms = Some(now);
                    put(&mut table, &group, &record)?;
                }
            }
        }
        write.commit().map_err(err)
    }

    /// Renames a local group (`local:<old>` → `local:<new>`): moves its record and rewrites every
    /// editable mapping of the old name to the new one, in one transaction. Refused when there is
    /// no old group, a group of the new name exists, or an editable mapping names the new name
    /// already. `change` edits the record as it moves (a description given with the rename).
    /// Returns the mappings' etag after.
    pub fn rename_group(
        &self,
        old: &str,
        new: &str,
        now: u64,
        change: impl FnOnce(&mut GroupRecord),
    ) -> Result<u64, GroupError> {
        let write = self.db.begin_write().map_err(err)?;
        let etag = {
            let mut table = write.open_table(GROUPS).map_err(err)?;
            migrate(&mut table, now)?;
            let Some(mut record) = get(&table, old)? else {
                return Err(GroupError::Missing);
            };
            if get(&table, new)?.is_some() {
                return Err(GroupError::Exists);
            }
            let mut mapped = false;
            let etag = rewrite_mappings(&write, |mappings| {
                mapped = mappings.iter().any(|m| m.group == new);
                if !mapped {
                    for m in mappings.iter_mut().filter(|m| m.group == old) {
                        m.group = new.to_owned();
                    }
                }
            })?;
            if mapped {
                return Err(GroupError::Mapped);
            }
            table.remove(old).map_err(err)?;
            change(&mut record);
            record.updated_ms = Some(now);
            put(&mut table, new, &record)?;
            let (from, to) = (format!("group:{old}"), format!("group:{new}"));
            super::workspaces::rewrite_assignments_in(&write, now, |assignments| {
                let mut changed = false;
                for a in assignments.iter_mut().filter(|a| a.who == from) {
                    a.who = to.clone();
                    changed = true;
                }
                changed
            })?;
            etag
        };
        write.commit().map_err(err)?;
        Ok(etag)
    }

    /// Deletes a group's record and every editable mapping that names it, in one transaction.
    /// Returns the mappings it removed.
    pub fn delete_group(&self, group: &str, now: u64) -> Result<Vec<GroupMapping>, GroupError> {
        let write = self.db.begin_write().map_err(err)?;
        let removed = {
            let named = super::workspaces::naming_group_in(
                &write
                    .open_table(super::workspaces::WORKSPACES)
                    .map_err(err)?,
                group,
            )?;
            if !named.is_empty() {
                return Err(GroupError::Assigned(named));
            }
            let mut table = write.open_table(GROUPS).map_err(err)?;
            migrate(&mut table, now)?;
            if table.remove(group).map_err(err)?.is_none() {
                return Err(GroupError::Missing);
            }
            let mut removed = Vec::new();
            rewrite_mappings(&write, |mappings| {
                let (gone, kept) = std::mem::take(mappings)
                    .into_iter()
                    .partition(|m| m.group == group);
                removed = gone;
                *mappings = kept;
            })?;
            removed
        };
        write.commit().map_err(err)?;
        Ok(removed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use security_types::Scope;

    fn mapping(group: &str, role: &str) -> GroupMapping {
        GroupMapping {
            group: group.into(),
            role: role.into(),
            scope: Scope::everywhere(),
        }
    }

    /// Writes a row as TSK-138's stores did: the bare name → the members as a JSON array.
    fn legacy(store: &Store, name: &str, members: &[&str]) {
        let write = store.db.begin_write().unwrap();
        write
            .open_table(GROUPS)
            .unwrap()
            .insert(name, serde_json::to_vec(members).unwrap().as_slice())
            .unwrap();
        write.commit().unwrap();
    }

    fn raw_keys(store: &Store) -> Vec<String> {
        let read = store.db.begin_read().unwrap();
        let table = read.open_table(GROUPS).unwrap();
        table
            .iter()
            .unwrap()
            .map(|row| row.unwrap().0.value().to_owned())
            .collect()
    }

    fn local(members: &[&str], now: u64) -> GroupRecord {
        GroupRecord {
            members: members.iter().map(|m| (*m).to_owned()).collect(),
            created_ms: Some(now),
            created_by: Some("human:account:A".into()),
            updated_ms: Some(now),
            ..GroupRecord::default()
        }
    }

    #[test]
    fn rows_from_before_records_read_restore_and_are_rewritten_at_the_next_change() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        legacy(&store, "ops", &["human:oidc:a", "human:oidc:b"]);
        // A legacy group whose own name starts with `local:` sits where `local:x` goes.
        legacy(&store, "local:x", &["human:oidc:c"]);

        let records = store.group_records().unwrap();
        assert_eq!(
            records.keys().collect::<Vec<_>>(),
            ["local:local:x", "local:ops"]
        );
        assert_eq!(records["local:ops"].members.len(), 2);
        assert_eq!(records["local:ops"].created_ms, None);
        let parts = store.policy_parts().unwrap();
        assert!(parts.local_groups["ops"].contains("human:oidc:a"));
        assert!(parts.local_groups["local:x"].contains("human:oidc:c"));

        // A backup copies the rows as they are, and the copy reads the same.
        let copy = dir.path().join("copy");
        std::fs::create_dir(&copy).unwrap();
        store
            .snapshot_to(&copy.join(crate::store::STORE_FILE))
            .unwrap();
        let restored = Store::open_for_tests(&copy);
        assert_eq!(restored.group_records().unwrap(), records);
        assert_eq!(raw_keys(&restored), ["local:x", "ops"]);

        // The next change rewrites every old row in the new form; group `x` then gets its own.
        store
            .create_group("local:x", &local(&["human:oidc:d"], 7), 7)
            .unwrap();
        assert_eq!(raw_keys(&store), ["local:local:x", "local:ops", "local:x"]);
        let records = store.group_records().unwrap();
        assert_eq!(records["local:ops"].members.len(), 2);
        assert_eq!(records["local:ops"].updated_ms, Some(7));
        assert!(records["local:local:x"].members.contains("human:oidc:c"));
        assert!(records["local:x"].members.contains("human:oidc:d"));
        let parts = store.policy_parts().unwrap();
        assert_eq!(
            parts.local_groups.keys().collect::<Vec<_>>(),
            ["local:x", "ops", "x"]
        );

        // Fields of later batches round-trip.
        store
            .update_group("local:ops", 8, None, |r| {
                r.admins.insert("human:oidc:a".into());
                r.member_role = Some("viewer".into());
            })
            .unwrap();
        let ops = &store.group_records().unwrap()["local:ops"];
        assert!(ops.admins.contains("human:oidc:a"));
        assert_eq!(ops.member_role.as_deref(), Some("viewer"));
    }

    #[test]
    fn a_rename_moves_the_record_and_its_mappings_in_one_transaction() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store
            .create_group("local:ops", &local(&["human:oidc:a"], 1), 1)
            .unwrap();
        store.create_group("local:dev", &local(&[], 1), 1).unwrap();
        let mappings = [
            mapping("local:ops", "operator"),
            mapping("idp:ops", "viewer"),
            mapping("local:dev", "viewer"),
        ];
        assert_eq!(store.set_mappings(0, &mappings).unwrap(), Some(1));

        // Refused: the new name exists, the old one does not, a mapping names the new one.
        assert_eq!(
            store.rename_group("local:ops", "local:dev", 2, |_| ()),
            Err(GroupError::Exists)
        );
        assert_eq!(
            store.rename_group("local:nope", "local:new", 2, |_| ()),
            Err(GroupError::Missing)
        );
        store
            .set_mappings(
                1,
                &[mappings.to_vec(), vec![mapping("local:sre", "admin")]].concat(),
            )
            .unwrap();
        assert_eq!(
            store.rename_group("local:ops", "local:sre", 2, |_| ()),
            Err(GroupError::Mapped)
        );
        // Nothing moved.
        assert_eq!(store.mappings().unwrap().etag, 2);
        assert!(store.group_records().unwrap().contains_key("local:ops"));
        store.set_mappings(2, &mappings).unwrap();

        let etag = store
            .rename_group("local:ops", "local:team", 3, |r| {
                r.description = Some("The team".into());
            })
            .unwrap();
        assert_eq!(etag, 4, "the mappings changed, so their etag did");
        let stored = store.mappings().unwrap();
        assert_eq!(
            stored.mappings,
            [
                mapping("local:team", "operator"),
                mapping("idp:ops", "viewer"),
                mapping("local:dev", "viewer"),
            ]
        );
        let records = store.group_records().unwrap();
        assert!(!records.contains_key("local:ops"));
        let team = &records["local:team"];
        assert!(team.members.contains("human:oidc:a"));
        assert_eq!(team.description.as_deref(), Some("The team"));
        assert_eq!((team.created_ms, team.updated_ms), (Some(1), Some(3)));
        // A rename of a group no mapping names keeps the etag.
        store
            .create_group("local:empty", &local(&[], 4), 4)
            .unwrap();
        assert_eq!(
            store
                .rename_group("local:empty", "local:spare", 5, |_| ())
                .unwrap(),
            4
        );
    }

    #[test]
    fn a_delete_takes_the_editable_mappings_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store
            .create_group("local:ops", &local(&["human:oidc:a"], 1), 1)
            .unwrap();
        let mappings = [
            mapping("local:ops", "operator"),
            mapping("idp:ops", "viewer"),
        ];
        store.set_mappings(0, &mappings).unwrap();
        assert_eq!(
            store.delete_group("local:ops", 2).unwrap(),
            [mapping("local:ops", "operator")]
        );
        let stored = store.mappings().unwrap();
        assert_eq!(
            (stored.etag, stored.mappings),
            (2, vec![mapping("idp:ops", "viewer")])
        );
        assert!(store.group_records().unwrap().is_empty());
        assert_eq!(store.delete_group("local:ops", 3), Err(GroupError::Missing));
        assert_eq!(store.mappings().unwrap().etag, 2);
    }

    #[test]
    fn at_most_a_thousand_group_records() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        for i in 0..MAX_GROUP_RECORDS - 1 {
            store
                .create_group(&format!("local:g{i}"), &local(&[], 1), 1)
                .unwrap();
        }
        // An IdP group's record counts too.
        store
            .update_group("idp:ops", 2, Some(local(&[], 2)), |r| {
                r.description = Some("d".into());
            })
            .unwrap();
        assert_eq!(
            store.create_group("local:one-more", &local(&[], 3), 3),
            Err(GroupError::Full)
        );
        assert_eq!(
            store.update_group("idp:dev", 3, Some(local(&[], 3)), |_| ()),
            Err(GroupError::Full)
        );
        // Changing an existing record is not adding one.
        store
            .update_group("idp:ops", 4, Some(local(&[], 4)), |r| r.description = None)
            .unwrap();
        assert_eq!(
            store.update_group("local:none", 4, None, |_| ()),
            Err(GroupError::Missing)
        );
        assert_eq!(store.group_records().unwrap().len(), MAX_GROUP_RECORDS);
    }
}
