//! Remembered Compose projects (DOC-21 Open question 118, TSK-245): the `compose_projects` table,
//! keyed by the connection (stored profile) id and the project's name, each row a
//! [`RememberedProject`] as JSON. After `docker compose down` no container names the project, so
//! the server keeps where it came from (working dir, files, env files), the images its containers
//! used (a pulled image carries no Compose label) and when it was last seen. It is the server's
//! own record, not the profile's, which a viewer cannot edit (as Open question 94).
//!
//! Written when the projects are listed and again just before Down; a row changes only when
//! something in it changed, or its last-seen time is older than [`SEEN_EVERY_MS`], so listing
//! does not write on every refresh. The values come from labels that anyone able to start a
//! container on the host can set: they are kept within [`MAX_VALUE_CHARS`] (a longer one is not
//! kept), image ids must be `sha256:` ids, and a connection keeps at most
//! [`MAX_PROJECTS_PER_CONNECTION`] projects (the one seen longest ago goes first). Up checks the
//! remembered values exactly as fresh labels (Open question 117).

use ambidex_axum::accounts::StoreError;
use redb::{ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};

use super::{Store, err, json, read_json};

pub(crate) const COMPOSE_PROJECTS: TableDefinition<&str, &[u8]> =
    TableDefinition::new("compose_projects");

/// Projects remembered per connection; the one seen longest ago goes first.
pub const MAX_PROJECTS_PER_CONNECTION: usize = 200;
/// Image ids remembered per project; the oldest goes first.
pub const MAX_IMAGE_IDS: usize = 64;
/// A label value longer than this is not kept (a path cut short would be another path).
pub const MAX_VALUE_CHARS: usize = 4096;
/// A row whose only change is its last-seen time is written at most this often.
pub const SEEN_EVERY_MS: u64 = 60_000;

/// What the server keeps of a Compose project.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RememberedProject {
    pub project: String,
    /// `com.docker.compose.project.working_dir`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub working_dir: Option<String>,
    /// `com.docker.compose.project.config_files`, comma-separated as Compose writes them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub config_files: Option<String>,
    /// `com.docker.compose.project.environment_file`, comma-separated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub env_files: Option<String>,
    /// The images the project's containers used, oldest first.
    #[serde(default)]
    pub image_ids: Vec<String>,
    /// When its containers were last seen (Unix ms).
    pub last_seen_ms: u64,
    /// Its containers and services then.
    #[serde(default)]
    pub containers: u32,
    #[serde(default)]
    pub services: u32,
}

/// The key of a project of a connection. A project's name never holds a NUL.
fn key(profile: &str, project: &str) -> String {
    format!("{profile}\0{project}")
}

fn prefix(profile: &str) -> (String, String) {
    (format!("{profile}\0"), format!("{profile}\u{1}"))
}

fn kept(value: Option<String>) -> Option<String> {
    value.filter(|v| !v.is_empty() && v.chars().count() <= MAX_VALUE_CHARS)
}

fn image_id(id: &str) -> bool {
    id.strip_prefix("sha256:")
        .is_some_and(|hex| hex.len() == 64 && hex.bytes().all(|b| b.is_ascii_hexdigit()))
}

/// `before` updated with what was `seen` at `now_ms`: the labels seen win over the remembered
/// ones, image ids add up. `None` when nothing worth a write changed.
pub fn merge(
    before: Option<&RememberedProject>,
    seen: &RememberedProject,
    now_ms: u64,
) -> Option<RememberedProject> {
    let mut image_ids = before.map(|b| b.image_ids.clone()).unwrap_or_default();
    for id in &seen.image_ids {
        if image_id(id) && !image_ids.contains(id) {
            image_ids.push(id.clone());
        }
    }
    if image_ids.len() > MAX_IMAGE_IDS {
        image_ids.drain(..image_ids.len() - MAX_IMAGE_IDS);
    }
    let pick = |seen: &Option<String>, before: Option<&Option<String>>| {
        kept(seen.clone()).or_else(|| before.cloned().flatten())
    };
    let mut next = RememberedProject {
        project: seen.project.clone(),
        working_dir: pick(&seen.working_dir, before.map(|b| &b.working_dir)),
        config_files: pick(&seen.config_files, before.map(|b| &b.config_files)),
        env_files: pick(&seen.env_files, before.map(|b| &b.env_files)),
        image_ids,
        last_seen_ms: now_ms,
        containers: seen.containers,
        services: seen.services,
    };
    match before {
        Some(b) => {
            let same = RememberedProject {
                last_seen_ms: b.last_seen_ms,
                ..next.clone()
            } == *b;
            if same && now_ms.saturating_sub(b.last_seen_ms) < SEEN_EVERY_MS {
                return None;
            }
            if same {
                // Only the time moves; never backwards.
                next.last_seen_ms = now_ms.max(b.last_seen_ms);
            }
            Some(next)
        }
        None => Some(next),
    }
}

impl Store {
    /// The projects remembered for the connection `profile`, by name.
    pub fn compose_projects(&self, profile: &str) -> Result<Vec<RememberedProject>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(COMPOSE_PROJECTS).map_err(err)?;
        let (from, to) = prefix(profile);
        let mut out = Vec::new();
        for row in table.range(from.as_str()..to.as_str()).map_err(err)? {
            let (_, v) = row.map_err(err)?;
            out.push(read_json(v.value(), "a remembered Compose project")?);
        }
        Ok(out)
    }

    /// Records what was seen of the projects of the connection `profile` at `now_ms`, in one
    /// write transaction (read, merge and write together, so a list and Down racing never drop
    /// what the other added); nothing is written when nothing changed ([`merge`]).
    pub fn remember_compose(
        &self,
        profile: &str,
        seen: &[RememberedProject],
        now_ms: u64,
    ) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let changed = {
            let mut table = write.open_table(COMPOSE_PROJECTS).map_err(err)?;
            let mut changes = Vec::new();
            for s in seen {
                let k = key(profile, &s.project);
                let before: Option<RememberedProject> = table
                    .get(k.as_str())
                    .map_err(err)?
                    .map(|v| read_json(v.value(), "a remembered Compose project"))
                    .transpose()?;
                if let Some(row) = merge(before.as_ref(), s, now_ms) {
                    changes.push((k, row));
                }
            }
            for (k, row) in &changes {
                table
                    .insert(k.as_str(), json(row)?.as_slice())
                    .map_err(err)?;
            }
            let (from, to) = prefix(profile);
            let mut all: Vec<(u64, String)> = Vec::new();
            for row in table.range(from.as_str()..to.as_str()).map_err(err)? {
                let (k, v) = row.map_err(err)?;
                let r: RememberedProject = read_json(v.value(), "a remembered Compose project")?;
                all.push((r.last_seen_ms, k.value().to_owned()));
            }
            if all.len() > MAX_PROJECTS_PER_CONNECTION {
                all.sort();
                for (_, k) in &all[..all.len() - MAX_PROJECTS_PER_CONNECTION] {
                    table.remove(k.as_str()).map_err(err)?;
                }
            }
            !changes.is_empty()
        };
        if changed {
            write.commit().map_err(err)
        } else {
            write.abort().map_err(err)
        }
    }

    /// Forgets a project of the connection `profile`; `false` when it was not remembered.
    pub fn forget_compose(&self, profile: &str, project: &str) -> Result<bool, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let removed = write
            .open_table(COMPOSE_PROJECTS)
            .map_err(err)?
            .remove(key(profile, project).as_str())
            .map_err(err)?
            .is_some();
        write.commit().map_err(err)?;
        Ok(removed)
    }
}

/// Removes every project remembered for the connection `profile`, inside `write` (the
/// connection is being deleted).
pub(crate) fn forget_connection_in(
    write: &redb::WriteTransaction,
    profile: &str,
) -> Result<(), StoreError> {
    let mut table = write.open_table(COMPOSE_PROJECTS).map_err(err)?;
    let (from, to) = prefix(profile);
    table
        .retain_in(from.as_str()..to.as_str(), |_, _| false)
        .map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const B: &str = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

    fn seen(images: &[&str]) -> RememberedProject {
        RememberedProject {
            project: "shop".into(),
            working_dir: Some("/srv/shop".into()),
            config_files: Some("/srv/shop/compose.yaml".into()),
            env_files: None,
            image_ids: images.iter().map(|s| (*s).to_owned()).collect(),
            last_seen_ms: 0,
            containers: 5,
            services: 4,
        }
    }

    #[test]
    fn image_ids_add_up_and_labels_seen_win() {
        let first = merge(None, &seen(&[A, "not-an-id"]), 1_000).unwrap();
        assert_eq!(first.image_ids, [A]);
        assert_eq!(first.last_seen_ms, 1_000);
        // Nothing new within a minute: no write.
        assert_eq!(merge(Some(&first), &seen(&[A]), 30_000), None);
        // The time alone moves after a minute.
        let later = merge(Some(&first), &seen(&[A]), 70_000).unwrap();
        assert_eq!(later.last_seen_ms, 70_000);
        // A new version keeps the one before: Clean up still finds it.
        let mut next = seen(&[B]);
        next.working_dir = None;
        let upgraded = merge(Some(&later), &next, 71_000).unwrap();
        assert_eq!(upgraded.image_ids, [A, B]);
        assert_eq!(upgraded.working_dir.as_deref(), Some("/srv/shop"), "kept");
        let mut long = seen(&[]);
        long.working_dir = Some("/".repeat(MAX_VALUE_CHARS + 1));
        assert_eq!(merge(None, &long, 1).unwrap().working_dir, None);
    }

    #[test]
    fn a_connection_keeps_its_newest_projects_and_forgets_on_request() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        for i in 0..=MAX_PROJECTS_PER_CONNECTION as u64 {
            let mut p = seen(&[A]);
            p.project = format!("p{i:03}");
            store.remember_compose("conn1", &[p], 1_000 + i).unwrap();
        }
        store.remember_compose("conn2", &[seen(&[B])], 5).unwrap();
        let kept = store.compose_projects("conn1").unwrap();
        assert_eq!(kept.len(), MAX_PROJECTS_PER_CONNECTION);
        assert_eq!(kept[0].project, "p001", "p000 was seen longest ago");
        assert!(store.forget_compose("conn1", "p001").unwrap());
        assert!(!store.forget_compose("conn1", "p001").unwrap());
        let write = store.db.begin_write().unwrap();
        forget_connection_in(&write, "conn1").unwrap();
        write.commit().unwrap();
        assert!(store.compose_projects("conn1").unwrap().is_empty());
        assert_eq!(store.compose_projects("conn2").unwrap()[0].image_ids, [B]);
    }
}
