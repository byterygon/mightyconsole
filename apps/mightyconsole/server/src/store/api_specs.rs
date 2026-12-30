//! The spec copies of the API client (DOC-30 §3.3, §3.4, §3.12): `api_specs`, one row per API
//! (its profile id) with the current version, where a sync fetches and the versions kept; and
//! `api_spec_versions`, the parts of each version compressed with zstd, keyed
//! `<profile>\0<version, 10 digits>\0<part>`: `d` the document (JSON), `i` its index, `c` the
//! changes against the version before (none for the first).
//!
//! `api_drift` counts where the API's answers differ from its spec (§3.17.9), keyed
//! `<profile>\0<endpoint>\0<status>\0<path>\0<kind>\0<found>`: never a value, never who sent.
//!
//! `api_opened` keeps when each person last opened each API (`<profile>\0<user>` → ms), for the
//! background check and who is told of a breaking version (§3.17.6).
//!
//! `api_schemas` and `api_schema_versions` hold the schemas of other kinds (DOC-41 §5.1, §8.1) in
//! the same shape, keyed `<profile>\0<kind>` and `<profile>\0<kind>\0<version>\0<part>`: `d` is a
//! gRPC API's descriptor set; there is no index. Of their row, `link` is the environment it came
//! from and `definition` how (`reflection`, `upload`); so is `title` of a version, and
//! `endpoints` counts its methods.
//!
//! A version is written with its row in one transaction, and the versions past the limits
//! ([`MAX_VERSIONS`], [`MAX_KEPT_BYTES`]) go in the same transaction, oldest first, never the
//! current one.

use ambidex_axum::accounts::StoreError;
use redb::{ReadableDatabase, ReadableTable, TableDefinition};
use serde::{Deserialize, Serialize};

use super::{Store, err, json, read_json};

pub(crate) const API_SPECS: TableDefinition<&str, &[u8]> = TableDefinition::new("api_specs");
pub(crate) const API_SPEC_VERSIONS: TableDefinition<&str, &[u8]> =
    TableDefinition::new("api_spec_versions");
pub(crate) const API_SCHEMAS: TableDefinition<&str, &[u8]> = TableDefinition::new("api_schemas");
pub(crate) const API_SCHEMA_VERSIONS: TableDefinition<&str, &[u8]> =
    TableDefinition::new("api_schema_versions");
pub(crate) const API_DRIFT: TableDefinition<&str, &[u8]> = TableDefinition::new("api_drift");
pub(crate) const API_OPENED: TableDefinition<&str, u64> = TableDefinition::new("api_opened");

/// Kinds of difference kept per API; past it new ones are not counted.
pub const MAX_DRIFT_ROWS: usize = 1000;

/// One kind of difference at one place, counted (DOC-30 §3.17.9).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DriftRow {
    pub endpoint: String,
    pub status: u16,
    /// Where in the body, from the schema (`$.users[*].email`); empty for the status or type.
    pub path: String,
    pub kind: String,
    /// The JSON type found, for a type mismatch (`null`).
    pub found: String,
    /// The spec version it was counted against.
    pub version: u64,
    pub count: u64,
    pub first: u64,
    pub last: u64,
}

fn drift_key(profile: &str, r: &DriftRow) -> String {
    format!(
        "{profile}\0{}\0{}\0{}\0{}\0{}",
        r.endpoint, r.status, r.path, r.kind, r.found
    )
}

fn drift_range(profile: &str) -> (String, String) {
    (format!("{profile}\0"), format!("{profile}\u{1}"))
}

/// Versions kept per API (§3.4).
pub const MAX_VERSIONS: usize = 20;
/// Their compressed size kept per API.
pub const MAX_KEPT_BYTES: u64 = 128 * 1024 * 1024;

/// A part of a version.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Part {
    Document,
    Index,
    Changes,
}

impl Part {
    fn tag(self) -> char {
        match self {
            Part::Document => 'd',
            Part::Index => 'i',
            Part::Changes => 'c',
        }
    }

    const ALL: [Part; 3] = [Part::Document, Part::Index, Part::Changes];
}

fn key(profile: &str, version: u64, part: Part) -> String {
    format!("{profile}\0{version:010}\0{}", part.tag())
}

/// One kept version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VersionMeta {
    pub version: u64,
    /// Unix ms.
    pub fetched_at: u64,
    pub fetched_by: String,
    /// Hex SHA-256 of the normalised document.
    pub sha256: String,
    /// Its parts, compressed.
    pub bytes: u64,
    pub title: String,
    pub info_version: String,
    pub endpoints: u32,
}

/// The last sync attempt.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub at: u64,
    pub by: String,
    /// `new`, `unchanged` or `failed`.
    pub outcome: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// The row of an API.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpecRow {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub current: Option<u64>,
    /// What a sync fetches, found from `link` (and `definition`): a changed link discovers again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub definition: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_modified: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_attempt: Option<Attempt>,
    /// Oldest first.
    #[serde(default)]
    pub versions: Vec<VersionMeta>,
}

impl SpecRow {
    /// The version a new copy gets.
    pub fn next_version(&self) -> u64 {
        self.versions.last().map_or(1, |v| v.version + 1)
    }

    /// Drops the oldest versions past the limits, never the current one; the versions dropped.
    fn prune(&mut self) -> Vec<u64> {
        let mut gone = Vec::new();
        loop {
            let total: u64 = self.versions.iter().map(|v| v.bytes).sum();
            if self.versions.len() <= MAX_VERSIONS && total <= MAX_KEPT_BYTES {
                return gone;
            }
            let Some(at) = self
                .versions
                .iter()
                .position(|v| Some(v.version) != self.current)
            else {
                return gone;
            };
            gone.push(self.versions.remove(at).version);
        }
    }
}

/// The two tables of one sort of copy, and the key of an API in them.
struct At<'a> {
    rows: TableDefinition<'static, &'static str, &'static [u8]>,
    versions: TableDefinition<'static, &'static str, &'static [u8]>,
    key: std::borrow::Cow<'a, str>,
}

fn spec(profile: &str) -> At<'_> {
    At {
        rows: API_SPECS,
        versions: API_SPEC_VERSIONS,
        key: profile.into(),
    }
}

fn schema(profile: &str, kind: &str) -> At<'static> {
    At {
        rows: API_SCHEMAS,
        versions: API_SCHEMA_VERSIONS,
        key: format!("{profile}\0{kind}").into(),
    }
}

/// zstd at a level that keeps a sync quick.
pub fn compress(bytes: &[u8]) -> Result<Vec<u8>, StoreError> {
    zstd::bulk::compress(bytes, 3).map_err(err)
}

impl Store {
    /// The row of `profile`, `None` before its first sync.
    pub fn api_spec(&self, profile: &str) -> Result<Option<SpecRow>, StoreError> {
        self.copy_row(&spec(profile))
    }

    /// The row of the schema of `kind`, `None` before the first one.
    pub fn api_schema(&self, profile: &str, kind: &str) -> Result<Option<SpecRow>, StoreError> {
        self.copy_row(&schema(profile, kind))
    }

    fn copy_row(&self, at: &At<'_>) -> Result<Option<SpecRow>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(at.rows).map_err(err)?;
        match table.get(&*at.key).map_err(err)? {
            Some(row) => read_json(row.value(), "an API spec row").map(Some),
            None => Ok(None),
        }
    }

    /// A part of a version, decompressed (at most `max` bytes); `None` when not kept.
    pub fn api_spec_part(
        &self,
        profile: &str,
        version: u64,
        part: Part,
        max: usize,
    ) -> Result<Option<Vec<u8>>, StoreError> {
        self.copy_part(&spec(profile), version, part, max)
    }

    /// The same of a schema.
    pub fn api_schema_part(
        &self,
        profile: &str,
        kind: &str,
        version: u64,
        part: Part,
        max: usize,
    ) -> Result<Option<Vec<u8>>, StoreError> {
        self.copy_part(&schema(profile, kind), version, part, max)
    }

    fn copy_part(
        &self,
        at: &At<'_>,
        version: u64,
        part: Part,
        max: usize,
    ) -> Result<Option<Vec<u8>>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(at.versions).map_err(err)?;
        let Some(row) = table
            .get(key(&at.key, version, part).as_str())
            .map_err(err)?
        else {
            return Ok(None);
        };
        zstd::bulk::decompress(row.value(), max)
            .map(Some)
            .map_err(err)
    }

    /// Writes the row alone (an attempt that brought no new version).
    pub fn put_api_spec(&self, profile: &str, row: &SpecRow) -> Result<(), StoreError> {
        self.put_copy_row(&spec(profile), row)
    }

    /// The same of a schema.
    pub fn put_api_schema(
        &self,
        profile: &str,
        kind: &str,
        row: &SpecRow,
    ) -> Result<(), StoreError> {
        self.put_copy_row(&schema(profile, kind), row)
    }

    fn put_copy_row(&self, at: &At<'_>, row: &SpecRow) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(at.rows).map_err(err)?;
            table.insert(&*at.key, json(row)?.as_slice()).map_err(err)?;
        }
        write.commit().map_err(err)
    }

    /// Writes a new version (its parts compressed, `meta.bytes` set here) as the current one,
    /// with `row`, and drops what the limits leave out. Returns the versions dropped.
    pub fn put_api_spec_version(
        &self,
        profile: &str,
        row: SpecRow,
        meta: VersionMeta,
        parts: [Option<Vec<u8>>; 3],
    ) -> Result<Vec<u64>, StoreError> {
        self.put_copy_version(&spec(profile), row, meta, parts)
    }

    /// The same of a schema.
    pub fn put_api_schema_version(
        &self,
        profile: &str,
        kind: &str,
        row: SpecRow,
        meta: VersionMeta,
        parts: [Option<Vec<u8>>; 3],
    ) -> Result<Vec<u64>, StoreError> {
        self.put_copy_version(&schema(profile, kind), row, meta, parts)
    }

    fn put_copy_version(
        &self,
        at: &At<'_>,
        mut row: SpecRow,
        mut meta: VersionMeta,
        parts: [Option<Vec<u8>>; 3],
    ) -> Result<Vec<u64>, StoreError> {
        meta.bytes = parts.iter().flatten().map(|p| p.len() as u64).sum();
        let version = meta.version;
        row.current = Some(version);
        row.versions.push(meta);
        let gone = row.prune();
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut versions = write.open_table(at.versions).map_err(err)?;
            for (part, bytes) in Part::ALL.into_iter().zip(parts) {
                if let Some(bytes) = bytes {
                    versions
                        .insert(key(&at.key, version, part).as_str(), bytes.as_slice())
                        .map_err(err)?;
                }
            }
            for old in &gone {
                for part in Part::ALL {
                    versions
                        .remove(key(&at.key, *old, part).as_str())
                        .map_err(err)?;
                }
            }
            let mut table = write.open_table(at.rows).map_err(err)?;
            table
                .insert(&*at.key, json(&row)?.as_slice())
                .map_err(err)?;
        }
        write.commit().map_err(err)?;
        Ok(gone)
    }
}

impl Store {
    /// Counts `seen` (one send's differences) against `version`: a row of another version starts
    /// again; past [`MAX_DRIFT_ROWS`] a new kind is not counted.
    pub fn count_api_drift(
        &self,
        profile: &str,
        version: u64,
        seen: &[DriftRow],
        now: u64,
    ) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(API_DRIFT).map_err(err)?;
            let (from, to) = drift_range(profile);
            let mut rows = 0;
            let mut old = Vec::new();
            for row in table.range(from.as_str()..to.as_str()).map_err(err)? {
                let (k, v) = row.map_err(err)?;
                let r: DriftRow = read_json(v.value(), "a drift row")?;
                if r.version == version {
                    rows += 1;
                } else {
                    old.push(k.value().to_owned());
                }
            }
            for k in old {
                table.remove(k.as_str()).map_err(err)?;
            }
            for s in seen {
                let key = drift_key(profile, s);
                let before = table
                    .get(key.as_str())
                    .map_err(err)?
                    .map(|v| read_json::<DriftRow>(v.value(), "a drift row"))
                    .transpose()?;
                let row = match before {
                    Some(b) => DriftRow {
                        count: b.count + 1,
                        last: now,
                        ..b
                    },
                    None if rows >= MAX_DRIFT_ROWS => continue,
                    None => {
                        rows += 1;
                        DriftRow {
                            version,
                            count: 1,
                            first: now,
                            last: now,
                            ..s.clone()
                        }
                    }
                };
                table
                    .insert(key.as_str(), json(&row)?.as_slice())
                    .map_err(err)?;
            }
        }
        write.commit().map_err(err)
    }

    /// The differences counted against `version`, by endpoint, status and path.
    pub fn api_drift(&self, profile: &str, version: u64) -> Result<Vec<DriftRow>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(API_DRIFT).map_err(err)?;
        let (from, to) = drift_range(profile);
        let mut out = Vec::new();
        for row in table.range(from.as_str()..to.as_str()).map_err(err)? {
            let r: DriftRow = read_json(row.map_err(err)?.1.value(), "a drift row")?;
            if r.version == version {
                out.push(r);
            }
        }
        Ok(out)
    }

    /// Notes that `user` opened `profile` at `now`.
    pub fn note_api_opened(&self, profile: &str, user: &str, now: u64) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        write
            .open_table(API_OPENED)
            .map_err(err)?
            .insert(format!("{profile}\0{user}").as_str(), now)
            .map_err(err)?;
        write.commit().map_err(err)
    }

    /// Who opened `profile` at `since` or later.
    pub fn api_opened_since(
        &self,
        profile: &str,
        since: u64,
    ) -> Result<std::collections::HashSet<String>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(API_OPENED).map_err(err)?;
        let (from, to) = (format!("{profile}\0"), format!("{profile}\u{1}"));
        let mut out = std::collections::HashSet::new();
        for row in table.range(from.as_str()..to.as_str()).map_err(err)? {
            let (k, at) = row.map_err(err)?;
            if at.value() >= since
                && let Some((_, user)) = k.value().split_once('\0')
            {
                out.insert(user.to_owned());
            }
        }
        Ok(out)
    }

    /// The APIs someone opened at `since` or later (the background check, DOC-30 §3.17.6).
    pub fn api_opened_profiles(
        &self,
        since: u64,
    ) -> Result<std::collections::BTreeSet<String>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(API_OPENED).map_err(err)?;
        let mut out = std::collections::BTreeSet::new();
        for row in table.iter().map_err(err)? {
            let (k, at) = row.map_err(err)?;
            if at.value() >= since
                && let Some((profile, _)) = k.value().split_once('\0')
            {
                out.insert(profile.to_owned());
            }
        }
        Ok(out)
    }

    /// Clears the report of `profile`; returns how many rows went.
    pub fn clear_api_drift(&self, profile: &str) -> Result<usize, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let n = clear_drift(&write, profile)?;
        write.commit().map_err(err)?;
        Ok(n)
    }
}

fn clear_drift(write: &redb::WriteTransaction, profile: &str) -> Result<usize, StoreError> {
    let mut table = write.open_table(API_DRIFT).map_err(err)?;
    let (from, to) = drift_range(profile);
    let keys: Vec<String> = table
        .range(from.as_str()..to.as_str())
        .map_err(err)?
        .map(|row| row.map(|(k, _)| k.value().to_owned()))
        .collect::<Result<_, _>>()
        .map_err(err)?;
    for k in &keys {
        table.remove(k.as_str()).map_err(err)?;
    }
    Ok(keys.len())
}

/// Removes an API's copies, versions and drift report, in a transaction the caller holds (the
/// profile's delete).
pub(crate) fn forget_in(write: &redb::WriteTransaction, profile: &str) -> Result<(), StoreError> {
    clear_drift(write, profile)?;
    let mut opened = write.open_table(API_OPENED).map_err(err)?;
    let (from, to) = (format!("{profile}\0"), format!("{profile}\u{1}"));
    let keys: Vec<String> = opened
        .range(from.as_str()..to.as_str())
        .map_err(err)?
        .map(|row| row.map(|(k, _)| k.value().to_owned()))
        .collect::<Result<_, _>>()
        .map_err(err)?;
    for k in keys {
        opened.remove(k.as_str()).map_err(err)?;
    }
    drop(opened);
    write
        .open_table(API_SPECS)
        .map_err(err)?
        .remove(profile)
        .map_err(err)?;
    for table in [API_SPEC_VERSIONS, API_SCHEMAS, API_SCHEMA_VERSIONS] {
        let mut table = write.open_table(table).map_err(err)?;
        let (from, to) = (format!("{profile}\0"), format!("{profile}\u{1}"));
        let keys: Vec<String> = table
            .range(from.as_str()..to.as_str())
            .map_err(err)?
            .map(|row| row.map(|(k, _)| k.value().to_owned()))
            .collect::<Result<_, _>>()
            .map_err(err)?;
        for k in keys {
            table.remove(k.as_str()).map_err(err)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn meta(version: u64, bytes: u64) -> VersionMeta {
        VersionMeta {
            version,
            fetched_at: 0,
            fetched_by: "u".into(),
            sha256: String::new(),
            bytes,
            title: String::new(),
            info_version: String::new(),
            endpoints: 0,
        }
    }

    #[test]
    fn the_oldest_go_first_and_never_the_current() {
        let mut row = SpecRow {
            versions: (1..=21).map(|v| meta(v, 1)).collect(),
            current: Some(21),
            ..SpecRow::default()
        };
        assert_eq!(row.prune(), [1]);
        assert_eq!(row.next_version(), 22);
        // One huge current version stays alone.
        row.versions.push(meta(22, MAX_KEPT_BYTES + 1));
        row.current = Some(22);
        assert_eq!(row.prune().len(), 20);
        assert_eq!(row.versions, [meta(22, MAX_KEPT_BYTES + 1)]);
    }

    #[test]
    fn schemas_of_two_kinds_and_the_spec_stand_apart_and_go_with_the_api() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let part = |text: &[u8]| [Some(compress(text).unwrap()), None, None];
        for (profile, kind) in [("p", "grpc"), ("p", "other"), ("p2", "grpc")] {
            let text = format!("{profile} {kind}");
            store
                .put_api_schema_version(
                    profile,
                    kind,
                    SpecRow::default(),
                    meta(1, 0),
                    part(text.as_bytes()),
                )
                .unwrap();
        }
        store
            .put_api_spec_version("p", SpecRow::default(), meta(1, 0), part(b"spec"))
            .unwrap();
        let read = |profile: &str, kind: &str| {
            let part = store.api_schema_part(profile, kind, 1, Part::Document, 100);
            part.unwrap().map(|b| String::from_utf8(b).unwrap())
        };
        assert_eq!(read("p", "grpc").as_deref(), Some("p grpc"));
        assert_eq!(read("p", "other").as_deref(), Some("p other"));
        assert_eq!(
            store
                .api_spec_part("p", 1, Part::Document, 100)
                .unwrap()
                .unwrap(),
            b"spec"
        );
        let write = store.db.begin_write().unwrap();
        forget_in(&write, "p").unwrap();
        write.commit().unwrap();
        assert_eq!((read("p", "grpc"), read("p", "other")), (None, None));
        assert!(store.api_schema("p", "grpc").unwrap().is_none());
        assert!(store.api_spec("p").unwrap().is_none());
        assert_eq!(read("p2", "grpc").as_deref(), Some("p2 grpc"));
    }
}

#[cfg(test)]
mod drift_tests {
    use super::*;

    fn seen(path: &str) -> DriftRow {
        DriftRow {
            endpoint: "GET /users".into(),
            status: 200,
            path: path.into(),
            kind: "type".into(),
            found: "null".into(),
            version: 0,
            count: 0,
            first: 0,
            last: 0,
        }
    }

    #[test]
    fn who_opened_an_api_is_kept_per_person_and_forgotten_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store.note_api_opened("p", "ann", 10).unwrap();
        store.note_api_opened("p", "bob", 5).unwrap();
        store.note_api_opened("p", "bob", 20).unwrap();
        store.note_api_opened("p2", "cy", 30).unwrap();
        let since = |at| {
            let mut got: Vec<String> = store
                .api_opened_since("p", at)
                .unwrap()
                .into_iter()
                .collect();
            got.sort();
            got
        };
        assert_eq!(since(0), ["ann", "bob"]);
        assert_eq!(since(15), ["bob"]);
        let profiles = |at| {
            store
                .api_opened_profiles(at)
                .unwrap()
                .into_iter()
                .collect::<Vec<_>>()
        };
        assert_eq!(profiles(0), ["p", "p2"]);
        assert_eq!(profiles(25), ["p2"]);
        let write = store.db.begin_write().unwrap();
        forget_in(&write, "p").unwrap();
        write.commit().unwrap();
        assert!(since(0).is_empty());
        assert_eq!(store.api_opened_since("p2", 0).unwrap().len(), 1);
    }

    #[test]
    fn drift_is_counted_per_version_within_its_limit_and_cleared() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store
            .count_api_drift("p", 1, &[seen("$.email")], 10)
            .unwrap();
        store
            .count_api_drift("p", 1, &[seen("$.email")], 20)
            .unwrap();
        store
            .count_api_drift("other", 1, &[seen("$.email")], 20)
            .unwrap();
        let rows = store.api_drift("p", 1).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].count, rows[0].first, rows[0].last), (2, 10, 20));

        // A new version starts a new count.
        store
            .count_api_drift("p", 2, &[seen("$.name")], 30)
            .unwrap();
        assert!(store.api_drift("p", 1).unwrap().is_empty());
        assert_eq!(store.api_drift("p", 2).unwrap()[0].path, "$.name");

        // Past the limit a new kind is not counted; one already there still is.
        let many: Vec<DriftRow> = (0..MAX_DRIFT_ROWS + 5)
            .map(|n| seen(&format!("$.f{n}")))
            .collect();
        store.count_api_drift("p", 2, &many, 40).unwrap();
        let rows = store.api_drift("p", 2).unwrap();
        assert_eq!(rows.len(), MAX_DRIFT_ROWS);
        assert_eq!(rows.iter().find(|r| r.path == "$.name").unwrap().count, 1);

        assert_eq!(store.clear_api_drift("p").unwrap(), MAX_DRIFT_ROWS);
        assert!(store.api_drift("p", 2).unwrap().is_empty());
        assert_eq!(store.api_drift("other", 1).unwrap().len(), 1);
    }
}
