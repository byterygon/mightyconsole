//! Workspaces (DOC-27 §3.1): the `workspaces` table, keyed by the workspace's id (a ULID), each
//! row a [`WorkspaceRecord`] as JSON: its name, description, admins, and its assignments with
//! their etag (a stale etag is a conflict, as with `admin.groups.set`).
//!
//! The connections a workspace owns are rows of the profile tables whose owner is
//! `{kind: "workspace", id}`: a workspace is deleted only when it owns none. An assignment scoped
//! to one connection (`profile:<id>`) goes when that connection moves out of the workspace.

use std::collections::{BTreeMap, BTreeSet};

use ambidex_axum::accounts::StoreError;
use redb::{ReadableDatabase, ReadableTable, ReadableTableMetadata, Table, TableDefinition};
use serde::{Deserialize, Serialize};

use super::{Store, err, json, read_json};
use crate::authz::policy::{Where, WorkspaceAssignment, WorkspaceGrants};

pub(crate) const WORKSPACES: TableDefinition<&str, &[u8]> = TableDefinition::new("workspaces");

/// At most this many workspaces (DOC-27 OQ 14).
pub const MAX_WORKSPACES: usize = 1_000;
/// At most this many assignments in one workspace.
pub const MAX_ASSIGNMENTS: usize = 1_000;
/// A workspace's name: 1 to 64 characters.
pub const MAX_NAME_CHARS: usize = 64;

/// A workspace (DOC-27 §3.1).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecord {
    /// Unique among workspaces (ignoring case), 1 to 64 characters.
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// People (principal ids).
    #[serde(default)]
    pub admins: BTreeSet<String>,
    #[serde(default)]
    pub assignments: Vec<WorkspaceAssignment>,
    /// Changes with every change of `assignments`.
    #[serde(default)]
    pub assignments_etag: u64,
    pub created_ms: u64,
    pub created_by: String,
    pub updated_ms: u64,
    /// Who gave each assignment and when (DOC-27 OQ 18 (c)), kept beside `assignments` so the
    /// policy's type stays who + role + where. An assignment from an older store has none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub given: Vec<Given>,
    /// Who appointed each admin and when; none for admins from an older store.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub admins_since: BTreeMap<String, Stamp>,
}

/// Who did something, and when (Unix ms): stamped by the server from the caller, never read from
/// a call's input.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Stamp {
    pub by: String,
    pub ms: u64,
}

/// The stamp of one assignment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Given {
    #[serde(flatten)]
    pub assignment: WorkspaceAssignment,
    #[serde(flatten)]
    pub stamp: Stamp,
}

impl WorkspaceRecord {
    /// The stamp of `assignment`, if it has one.
    pub fn given_of(&self, assignment: &WorkspaceAssignment) -> Option<&Stamp> {
        self.given
            .iter()
            .find(|g| &g.assignment == assignment)
            .map(|g| &g.stamp)
    }

    /// Replaces the assignments: one already there keeps its stamp (or none), a new one is
    /// stamped `by` at `now`.
    pub fn replace_assignments(&mut self, next: Vec<WorkspaceAssignment>, by: &str, now: u64) {
        let given = next
            .iter()
            .filter_map(|a| {
                if self.assignments.contains(a) {
                    self.given_of(a).cloned()
                } else {
                    Some(Stamp {
                        by: by.to_owned(),
                        ms: now,
                    })
                }
                .map(|stamp| Given {
                    assignment: a.clone(),
                    stamp,
                })
            })
            .collect();
        self.assignments = next;
        self.given = given;
    }

    /// Replaces the admins: one already there keeps their stamp (or none), a new one is stamped
    /// `by` at `now`.
    pub fn replace_admins(&mut self, next: BTreeSet<String>, by: &str, now: u64) {
        for id in next.difference(&self.admins) {
            self.admins_since.insert(
                id.clone(),
                Stamp {
                    by: by.to_owned(),
                    ms: now,
                },
            );
        }
        self.admins = next;
        self.prune();
    }

    /// Drops the stamps of assignments and admins no longer there.
    fn prune(&mut self) {
        let (assignments, admins) = (&self.assignments, &self.admins);
        self.given.retain(|g| assignments.contains(&g.assignment));
        self.admins_since.retain(|id, _| admins.contains(id));
    }

    /// What the policy keeps of it.
    pub fn grants(&self) -> WorkspaceGrants {
        WorkspaceGrants {
            name: self.name.clone(),
            admins: self.admins.clone(),
            assignments: self.assignments.clone(),
        }
    }
}

/// Why a workspace write was not made.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WorkspaceError {
    Missing,
    /// Another workspace has the name.
    NameTaken,
    /// [`MAX_WORKSPACES`] already.
    Full,
    /// The assignments changed since they were read.
    Stale,
    /// It owns this many connections (a delete).
    Owns(usize),
    Store(String),
}

impl From<StoreError> for WorkspaceError {
    fn from(e: StoreError) -> WorkspaceError {
        WorkspaceError::Store(e.0)
    }
}

impl std::fmt::Display for WorkspaceError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WorkspaceError::Missing => f.write_str("there is no such workspace"),
            WorkspaceError::NameTaken => f.write_str("another workspace has this name"),
            WorkspaceError::Full => write!(
                f,
                "this server keeps at most {MAX_WORKSPACES} workspaces: delete one first"
            ),
            WorkspaceError::Stale => {
                f.write_str("the assignments changed since they were read; read them again")
            }
            WorkspaceError::Owns(n) => write!(
                f,
                "the workspace owns {n} connection(s) (profiles, SSH hosts, routes): move or \
                 delete them first"
            ),
            WorkspaceError::Store(e) => write!(f, "the store: {e}"),
        }
    }
}

type WsTable<'t> = Table<'t, &'static str, &'static [u8]>;

fn get(table: &WsTable<'_>, id: &str) -> Result<Option<WorkspaceRecord>, StoreError> {
    table
        .get(id)
        .map_err(err)?
        .map(|v| read_json(v.value(), "a workspace"))
        .transpose()
}

fn put(table: &mut WsTable<'_>, id: &str, record: &WorkspaceRecord) -> Result<(), StoreError> {
    table.insert(id, json(record)?.as_slice()).map_err(err)?;
    Ok(())
}

/// Every workspace in `table`, by id.
pub(super) fn read_all(
    table: &impl ReadableTable<&'static str, &'static [u8]>,
) -> Result<BTreeMap<String, WorkspaceRecord>, StoreError> {
    let mut out = BTreeMap::new();
    for row in table.iter().map_err(err)? {
        let (k, v) = row.map_err(err)?;
        out.insert(k.value().to_owned(), read_json(v.value(), "a workspace")?);
    }
    Ok(out)
}

/// Whether another workspace than `id` has `name` (ignoring case).
fn name_taken(table: &WsTable<'_>, id: &str, name: &str) -> Result<bool, StoreError> {
    let name = name.to_lowercase();
    for (other, record) in read_all(table)? {
        if other != id && record.name.to_lowercase() == name {
            return Ok(true);
        }
    }
    Ok(false)
}

/// Rewrites every workspace's assignments with `change` (which answers whether it changed one),
/// bumping the etag of those that changed, in `write`.
pub(crate) fn rewrite_assignments_in(
    write: &redb::WriteTransaction,
    now: u64,
    mut change: impl FnMut(&mut Vec<WorkspaceAssignment>) -> bool,
) -> Result<(), StoreError> {
    let mut table = write.open_table(WORKSPACES).map_err(err)?;
    for (id, mut record) in read_all(&table)? {
        let before = record.assignments.clone();
        if change(&mut record.assignments) {
            // A rename rewrites in place: each stamp follows its assignment.
            if before.len() == record.assignments.len() {
                for (old, new) in before.iter().zip(&record.assignments) {
                    if let Some(g) = record.given.iter_mut().find(|g| &g.assignment == old) {
                        g.assignment = new.clone();
                    }
                }
            }
            record.prune();
            record.assignments_etag += 1;
            record.updated_ms = now;
            put(&mut table, &id, &record)?;
        }
    }
    Ok(())
}

/// Removes the assignments scoped to the connection `profile` (it moved out of its workspace or
/// is gone), in `write`. Returns how many went.
pub(crate) fn unassign_connection_in(
    write: &redb::WriteTransaction,
    profile: &str,
    now: u64,
) -> Result<usize, StoreError> {
    let mut n = 0;
    rewrite_assignments_in(write, now, |assignments| {
        let before = assignments.len();
        assignments.retain(|a| {
            Where::parse(&a.at)
                .and_then(|w| w.profile().map(str::to_owned))
                .as_deref()
                != Some(profile)
        });
        n += before - assignments.len();
        before != assignments.len()
    })?;
    Ok(n)
}

/// The workspaces whose assignments name the group `group` (`local:x`, `idp:x`), by name.
pub(crate) fn naming_group_in(
    table: &impl ReadableTable<&'static str, &'static [u8]>,
    group: &str,
) -> Result<Vec<String>, StoreError> {
    let who = format!("group:{group}");
    Ok(read_all(table)?
        .into_values()
        .filter(|r| r.assignments.iter().any(|a| a.who == who))
        .map(|r| r.name)
        .collect())
}

impl Store {
    /// Every workspace, by id.
    pub fn workspaces(&self) -> Result<BTreeMap<String, WorkspaceRecord>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        read_all(&read.open_table(WORKSPACES).map_err(err)?)
    }

    /// The workspaces whose assignments name `group`, by name.
    pub fn workspaces_naming_group(&self, group: &str) -> Result<Vec<String>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        naming_group_in(&read.open_table(WORKSPACES).map_err(err)?, group)
    }

    /// Adds a workspace; refused when its name is taken or the store is full.
    pub fn create_workspace(
        &self,
        id: &str,
        record: &WorkspaceRecord,
    ) -> Result<(), WorkspaceError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(WORKSPACES).map_err(err)?;
            if table.len().map_err(err)? >= MAX_WORKSPACES as u64 {
                return Err(WorkspaceError::Full);
            }
            if get(&table, id)?.is_some() || name_taken(&table, id, &record.name)? {
                return Err(WorkspaceError::NameTaken);
            }
            put(&mut table, id, record)?;
        }
        write.commit().map_err(err)?;
        Ok(())
    }

    /// Changes a workspace's record (name, description, admins) and stamps `updatedMs`; a name
    /// another workspace has is refused.
    pub fn update_workspace<T>(
        &self,
        id: &str,
        now: u64,
        change: impl FnOnce(&mut WorkspaceRecord) -> T,
    ) -> Result<T, WorkspaceError> {
        let write = self.db.begin_write().map_err(err)?;
        let out = {
            let mut table = write.open_table(WORKSPACES).map_err(err)?;
            let mut record = get(&table, id)?.ok_or(WorkspaceError::Missing)?;
            let out = change(&mut record);
            if name_taken(&table, id, &record.name)? {
                return Err(WorkspaceError::NameTaken);
            }
            record.updated_ms = now;
            put(&mut table, id, &record)?;
            out
        };
        write.commit().map_err(err)?;
        Ok(out)
    }

    /// Replaces a workspace's assignments when its etag is `etag`; returns the next etag.
    pub fn set_workspace_assignments(
        &self,
        id: &str,
        etag: u64,
        assignments: &[WorkspaceAssignment],
        by: &str,
        now: u64,
    ) -> Result<u64, WorkspaceError> {
        let write = self.db.begin_write().map_err(err)?;
        let next = {
            let mut table = write.open_table(WORKSPACES).map_err(err)?;
            let mut record = get(&table, id)?.ok_or(WorkspaceError::Missing)?;
            if record.assignments_etag != etag {
                return Err(WorkspaceError::Stale);
            }
            record.replace_assignments(assignments.to_vec(), by, now);
            record.assignments_etag += 1;
            record.updated_ms = now;
            put(&mut table, id, &record)?;
            record.assignments_etag
        };
        write.commit().map_err(err)?;
        Ok(next)
    }

    /// Deletes a workspace (its assignments with it); refused while it owns connections.
    pub fn delete_workspace(&self, id: &str) -> Result<WorkspaceRecord, WorkspaceError> {
        let write = self.db.begin_write().map_err(err)?;
        let removed = {
            let owned = crate::profiles::table::workspace_owned_in(&write, id)
                .map_err(|e| WorkspaceError::Store(e.to_string()))?;
            if owned > 0 {
                return Err(WorkspaceError::Owns(owned));
            }
            let mut table = write.open_table(WORKSPACES).map_err(err)?;
            table
                .remove(id)
                .map_err(err)?
                .map(|v| read_json(v.value(), "a workspace"))
                .transpose()?
                .ok_or(WorkspaceError::Missing)?
        };
        write.commit().map_err(err)?;
        Ok(removed)
    }

    /// Removes `user` from every workspace's admins and assignments (a deleted account).
    pub fn forget_in_workspaces(&self, user: &str, now: u64) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(WORKSPACES).map_err(err)?;
            let who = format!("user:{user}");
            for (id, mut record) in read_all(&table)? {
                let admin = record.admins.remove(user);
                let before = record.assignments.len();
                record.assignments.retain(|a| a.who != who);
                let unassigned = before != record.assignments.len();
                if unassigned {
                    record.assignments_etag += 1;
                }
                if admin || unassigned {
                    record.prune();
                    record.updated_ms = now;
                    put(&mut table, &id, &record)?;
                }
            }
        }
        write.commit().map_err(err)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(name: &str) -> WorkspaceRecord {
        WorkspaceRecord {
            name: name.into(),
            created_ms: 1,
            created_by: "human:account:A".into(),
            updated_ms: 1,
            ..WorkspaceRecord::default()
        }
    }

    fn assignment(who: &str, at: &str) -> WorkspaceAssignment {
        WorkspaceAssignment {
            who: who.into(),
            role: "viewer".into(),
            at: at.into(),
        }
    }

    #[test]
    fn workspaces_are_unique_by_name_limited_and_etagged() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store.create_workspace("W1", &record("Payments")).unwrap();
        assert_eq!(
            store.create_workspace("W2", &record("payments")),
            Err(WorkspaceError::NameTaken)
        );
        store.create_workspace("W2", &record("Search")).unwrap();
        assert_eq!(
            store.update_workspace("W2", 2, |r| r.name = "PAYMENTS".into()),
            Err(WorkspaceError::NameTaken)
        );
        store
            .update_workspace("W2", 2, |r| r.name = "search".into())
            .unwrap();
        let a = [assignment("group:local:dev", "workspace")];
        assert_eq!(
            store.set_workspace_assignments("W1", 1, &a, "human:account:A", 3),
            Err(WorkspaceError::Stale)
        );
        assert_eq!(
            store.set_workspace_assignments("W1", 0, &a, "human:account:A", 3),
            Ok(1)
        );
        assert_eq!(
            store.workspaces_naming_group("local:dev").unwrap(),
            ["Payments"]
        );
        // A connection's assignments go with it; a group's rename rewrites them.
        let write = store.db.begin_write().unwrap();
        rewrite_assignments_in(&write, 4, |assignments| {
            assignments.push(assignment("user:human:account:C", "profile:P1/ns:x"));
            true
        })
        .unwrap();
        assert_eq!(unassign_connection_in(&write, "P1", 5).unwrap(), 2);
        write.commit().unwrap();
        let all = store.workspaces().unwrap();
        assert_eq!(all["W1"].assignments, a);
        assert_eq!(all["W1"].assignments_etag, 3);
        // A deleted account leaves admins and assignments.
        store
            .update_workspace("W1", 6, |r| {
                r.admins.insert("human:account:C".into());
            })
            .unwrap();
        store
            .set_workspace_assignments(
                "W1",
                3,
                &[
                    a[0].clone(),
                    assignment("user:human:account:C", "workspace"),
                ],
                "human:account:A",
                7,
            )
            .unwrap();
        store.forget_in_workspaces("human:account:C", 8).unwrap();
        let w1 = &store.workspaces().unwrap()["W1"];
        assert!(w1.admins.is_empty());
        assert_eq!(w1.assignments, a);
        // A backup copies the table.
        let copy = dir.path().join("copy");
        std::fs::create_dir(&copy).unwrap();
        store
            .snapshot_to(&copy.join(crate::store::STORE_FILE))
            .unwrap();
        let restored = Store::open_for_tests(&copy);
        assert_eq!(restored.workspaces().unwrap(), store.workspaces().unwrap());
        assert_eq!(
            restored.policy_parts().unwrap().workspaces["W1"].name,
            "Payments"
        );
        store.delete_workspace("W2").unwrap();
        assert_eq!(store.delete_workspace("W2"), Err(WorkspaceError::Missing));
    }

    /// DOC-27 OQ 18 (c): a new assignment or admin is stamped by whoever made the change; one
    /// already there keeps its stamp, or none from an older store; a rename carries it.
    #[test]
    fn assignments_and_admins_keep_who_gave_them_and_when() {
        let stamp = |by: &str, ms| Some(Stamp { by: by.into(), ms });
        let (dev, c) = (
            assignment("group:local:dev", "workspace"),
            assignment("user:human:account:C", "profile:P1"),
        );
        let mut r = record("Payments");
        // An older store: an assignment and an admin without stamps.
        r.assignments = vec![dev.clone()];
        r.admins.insert("human:account:A".into());
        r.replace_assignments(vec![dev.clone(), c.clone()], "human:account:B", 5);
        assert_eq!(r.given_of(&dev), None);
        assert_eq!(r.given_of(&c).cloned(), stamp("human:account:B", 5));
        r.replace_assignments(vec![c.clone()], "human:account:Z", 6);
        assert_eq!(r.given_of(&c).cloned(), stamp("human:account:B", 5));
        r.replace_assignments(vec![c.clone(), dev.clone()], "human:account:Z", 7);
        assert_eq!(r.given_of(&dev).cloned(), stamp("human:account:Z", 7));
        r.replace_admins(
            ["human:account:A".to_owned(), "human:account:B".to_owned()].into(),
            "human:account:Z",
            8,
        );
        assert_eq!(r.admins_since.get("human:account:A"), None);
        assert_eq!(
            r.admins_since.get("human:account:B").cloned(),
            stamp("human:account:Z", 8)
        );
        r.replace_admins(["human:account:A".to_owned()].into(), "human:account:Z", 9);
        assert!(r.admins_since.is_empty());

        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store.create_workspace("W1", &r).unwrap();
        let write = store.db.begin_write().unwrap();
        let renamed = assignment("group:local:devs", "workspace");
        rewrite_assignments_in(&write, 10, |assignments| {
            assignments[1] = renamed.clone();
            true
        })
        .unwrap();
        write.commit().unwrap();
        let w1 = &store.workspaces().unwrap()["W1"];
        assert_eq!(w1.given_of(&renamed).cloned(), stamp("human:account:Z", 7));
        assert_eq!(w1.given.len(), 2);
    }

    #[test]
    fn at_most_a_thousand_workspaces() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        for i in 0..MAX_WORKSPACES {
            store
                .create_workspace(&format!("W{i}"), &record(&format!("w{i}")))
                .unwrap();
        }
        assert_eq!(
            store.create_workspace("X", &record("one more")),
            Err(WorkspaceError::Full)
        );
    }
}
