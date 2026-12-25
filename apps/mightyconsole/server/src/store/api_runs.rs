//! My runs of an API's requests (DOC-39 §5.3, §9.2): `api_runs`, what a run was started with and
//! how it ended, and `api_run_results`, its rows and their details, both keyed
//! `<profile>\x1f<user>\x1f<id>` with an id that starts with the run's time. Apart, so a list
//! reads no results. Values are JSON; this module reads none of them, the tool does.

use redb::{ReadableDatabase, ReadableTable, TableDefinition};

use super::Store;
use super::api_mine::{
    API_USAGE, MAX_USAGE, MineError, checked, history_time, move_usage, person_prefix, read_items,
    store_err,
};

pub(crate) const API_RUNS: TableDefinition<&str, &[u8]> = TableDefinition::new("api_runs");
pub(crate) const API_RUN_RESULTS: TableDefinition<&str, &[u8]> =
    TableDefinition::new("api_run_results");

/// Runs kept per person and API, and how long (DOC-39 §5.3).
pub const MAX_RUNS: usize = 20;
pub const RUNS_MS: u64 = 30 * 24 * 3600 * 1000;

/// What [`Store::end_api_run`] kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeptRun {
    All,
    /// No room for the results within [`MAX_USAGE`].
    WithoutResults,
    /// The run's row is gone: its API or its person was deleted meanwhile.
    Nothing,
}

impl Store {
    /// Keeps a run that starts, after dropping what is past its time or over [`MAX_RUNS`].
    pub fn start_api_run(
        &self,
        profile: &str,
        user: &str,
        id: &str,
        run: &[u8],
        now: u64,
    ) -> Result<(), MineError> {
        let prefix = person_prefix(profile, user)?;
        let key = format!("{prefix}{}", checked(id)?);
        let write = self.db.begin_write().map_err(store_err)?;
        {
            let mut runs = write.open_table(API_RUNS).map_err(store_err)?;
            let mut results = write.open_table(API_RUN_RESULTS).map_err(store_err)?;
            let kept = read_items(&runs, &prefix)?;
            let (mut freed, mut left) = (0u64, kept.len());
            // The oldest first.
            for (old, value) in &kept {
                if now.saturating_sub(history_time(old)) <= RUNS_MS && left < MAX_RUNS {
                    break;
                }
                let old = format!("{prefix}{old}");
                runs.remove(old.as_str()).map_err(store_err)?;
                freed += value.len() as u64;
                left -= 1;
                if let Some(r) = results.remove(old.as_str()).map_err(store_err)? {
                    freed += r.value().len() as u64;
                }
            }
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(&mut usage, user, freed, 0)?;
            move_usage(&mut usage, user, 0, run.len() as u64)?;
            runs.insert(key.as_str(), run).map_err(store_err)?;
        }
        write.commit().map_err(store_err)
    }

    /// Keeps how a run ended and its results; `without` in place of `run` when the results do not
    /// fit in what its person may keep.
    pub fn end_api_run(
        &self,
        profile: &str,
        user: &str,
        id: &str,
        run: &[u8],
        without: &[u8],
        results: &[u8],
    ) -> Result<KeptRun, MineError> {
        let key = format!("{}{}", person_prefix(profile, user)?, checked(id)?);
        let write = self.db.begin_write().map_err(store_err)?;
        let out = {
            let mut runs = write.open_table(API_RUNS).map_err(store_err)?;
            let before = runs
                .get(key.as_str())
                .map_err(store_err)?
                .map(|v| v.value().len() as u64);
            let Some(before) = before else {
                return Ok(KeptRun::Nothing);
            };
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            let has = usage.get(user).map_err(store_err)?.map_or(0, |v| v.value());
            let room = MAX_USAGE.saturating_sub(has.saturating_sub(before));
            let all = (run.len() + results.len()) as u64 <= room;
            let run = if all { run } else { without };
            runs.insert(key.as_str(), run).map_err(store_err)?;
            let mut after = run.len() as u64;
            if all {
                let mut table = write.open_table(API_RUN_RESULTS).map_err(store_err)?;
                table.insert(key.as_str(), results).map_err(store_err)?;
                after += results.len() as u64;
            }
            // The row was there and is a few hundred bytes: its end is kept even when full.
            let next = has.saturating_sub(before).saturating_add(after);
            usage.insert(user, next).map_err(store_err)?;
            match all {
                true => KeptRun::All,
                false => KeptRun::WithoutResults,
            }
        };
        write.commit().map_err(store_err)?;
        Ok(out)
    }

    /// My runs of `profile` kept at `now`, the newest first.
    pub fn api_runs(
        &self,
        profile: &str,
        user: &str,
        now: u64,
    ) -> Result<Vec<(String, Vec<u8>)>, MineError> {
        let prefix = person_prefix(profile, user)?;
        let read = self.db.begin_read().map_err(store_err)?;
        let rows = read_items(&read.open_table(API_RUNS).map_err(store_err)?, &prefix)?;
        Ok(rows
            .into_iter()
            .rev()
            .filter(|(id, _)| now.saturating_sub(history_time(id)) <= RUNS_MS)
            .collect())
    }

    /// A run's results; none when they were not kept.
    pub fn api_run_results(
        &self,
        profile: &str,
        user: &str,
        id: &str,
    ) -> Result<Option<Vec<u8>>, MineError> {
        let key = format!("{}{}", person_prefix(profile, user)?, checked(id)?);
        let read = self.db.begin_read().map_err(store_err)?;
        let table = read.open_table(API_RUN_RESULTS).map_err(store_err)?;
        let found = table.get(key.as_str()).map_err(store_err)?;
        Ok(found.map(|v| v.value().to_vec()))
    }

    /// Deletes one of my runs with its results.
    pub fn delete_api_run(&self, profile: &str, user: &str, id: &str) -> Result<(), MineError> {
        let key = format!("{}{}", person_prefix(profile, user)?, checked(id)?);
        let write = self.db.begin_write().map_err(store_err)?;
        {
            let mut freed = 0u64;
            let mut runs = write.open_table(API_RUNS).map_err(store_err)?;
            match runs.remove(key.as_str()).map_err(store_err)? {
                Some(v) => freed += v.value().len() as u64,
                None => return Err(MineError::NotFound(format!("no run {id}"))),
            }
            let mut results = write.open_table(API_RUN_RESULTS).map_err(store_err)?;
            if let Some(v) = results.remove(key.as_str()).map_err(store_err)? {
                freed += v.value().len() as u64;
            }
            let mut usage = write.open_table(API_USAGE).map_err(store_err)?;
            move_usage(&mut usage, user, freed, 0)?;
        }
        write.commit().map_err(store_err)
    }
}

#[cfg(test)]
mod tests {
    use super::super::api_mine::history_id;
    use super::*;

    const DAY: u64 = 24 * 3600 * 1000;
    const NOW: u64 = 100 * DAY;

    fn store() -> (tempfile::TempDir, Store) {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open(dir.path()).unwrap();
        (dir, store)
    }

    fn usage(store: &Store) -> u64 {
        let read = store.db.begin_read().unwrap();
        let table = read.open_table(API_USAGE).unwrap();
        table.get("u").unwrap().map_or(0, |v| v.value())
    }

    #[test]
    fn the_last_twenty_are_kept_for_thirty_days_and_counted() {
        let (_dir, store) = store();
        let ids: Vec<String> = (0..22).map(|n| history_id(NOW + n, "x")).collect();
        for id in &ids {
            store.start_api_run("P", "u", id, b"run", NOW).unwrap();
            let kept = store.end_api_run("P", "u", id, b"done", b"-", b"results");
            assert_eq!(kept, Ok(KeptRun::All));
        }
        let list = store.api_runs("P", "u", NOW).unwrap();
        assert_eq!(list.len(), MAX_RUNS);
        assert_eq!((&list[0].0, &list[0].1[..]), (&ids[21], &b"done"[..]));
        assert_eq!(usage(&store), 20 * (4 + 7));
        assert_eq!(store.api_run_results("P", "u", &ids[0]).unwrap(), None);
        assert!(store.api_runs("P", "other", NOW).unwrap().is_empty());
        assert!(store.api_runs("P", "u", NOW + 31 * DAY).unwrap().is_empty());

        store.delete_api_run("P", "u", &ids[21]).unwrap();
        assert!(store.delete_api_run("P", "u", &ids[21]).is_err());
        assert_eq!(usage(&store), 19 * (4 + 7));
        // Deleted while it ran: nothing comes back.
        let kept = store.end_api_run("P", "u", &ids[21], b"done", b"-", b"results");
        assert_eq!(kept, Ok(KeptRun::Nothing));

        let late = history_id(NOW + 40 * DAY, "x");
        store
            .start_api_run("P", "u", &late, b"run", NOW + 40 * DAY)
            .unwrap();
        assert_eq!(usage(&store), 3, "the old ones gave their bytes back");
    }

    #[test]
    fn results_with_no_room_are_left_out_and_the_end_is_kept() {
        let (_dir, store) = store();
        let id = history_id(NOW, "x");
        store.start_api_run("P", "u", &id, b"run", NOW).unwrap();
        let write = store.db.begin_write().unwrap();
        write
            .open_table(API_USAGE)
            .unwrap()
            .insert("u", MAX_USAGE - 1)
            .unwrap();
        write.commit().unwrap();
        let kept = store.end_api_run("P", "u", &id, b"done", b"cut", b"results");
        assert_eq!(kept, Ok(KeptRun::WithoutResults));
        assert_eq!(store.api_runs("P", "u", NOW).unwrap()[0].1, b"cut");
        assert_eq!(store.api_run_results("P", "u", &id).unwrap(), None);
        assert_eq!(usage(&store), MAX_USAGE - 1);
    }
}
