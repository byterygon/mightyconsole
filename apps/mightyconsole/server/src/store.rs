//! The server's store, `DATA/store.redb` (DOC-25 §3.1, §3.6.3): one redb file, mode 0600,
//! opened by one process at a time (redb's exclusive-writer lock, so `reset-admin` can tell a
//! running server from a stopped one, §3.2.7).
//!
//! Tables (schema version [`SCHEMA_VERSION`] in `meta`):
//!
//! - `meta`: `schema` → the version.
//! - `accounts`: account id → the account as JSON ([`ambidex_axum::accounts::Account`]).
//! - `usernames`: user name (lower case) → account id, so names stay unique.
//! - `setup_links`: SHA-256 of a setup link's token → `{account, expires}` as JSON.
//!
//! - `users`: principal id (`human:oidc:<sub>`) → an OIDC user's record as JSON ([`OidcUser`]),
//!   made at the first sign-in (DOC-25 §3.2.3). Built-in accounts are in `accounts`.
//! - `roles`: role id → a custom role as JSON ([`CustomRole`]); built-in roles are not stored.
//! - `assignments`: principal id → the user's direct assignments as JSON (`[{ role, scope }]`).
//! - `group_roles`: `mappings` → the editable group mappings with their etag as JSON.
//! - `groups`: group (`local:<name>`, `idp:<name>`) → its record as JSON ([`GroupRecord`], DOC-27
//!   §3.1); rows of older stores (bare local name → members) read as local groups ([`groups`]).
//! - `compose_projects`: `<connection id>\0<project>` → a remembered Compose project as JSON
//!   ([`compose::RememberedProject`], DOC-21 Open question 118); a connection's rows go with it.
//! - `db_snapshots`, `db_snapshot_models`: `<person>\x1f<id>` → a person's own schema snapshot
//!   ([`db_snapshots`], DOC-33 Open question 10); they go with the person and the connection.
//! - `preferences`: principal id → the person's own preferences as JSON ([`Preferences`], DOC-26
//!   §3.6.1): the UI's language. Only the person reads and sets it; a row with nothing set is
//!   removed, and an account's row goes with the account.
//!
//! - `profiles`, `imports`: stored profiles and the browser records imported as them; `ssh_hosts`:
//!   saved SSH hosts (DOC-23 §4.3); `profiles_backup`: profiles as they were before a migration
//!   rewrote them ([`crate::profiles::table`]).
//! - `secrets`: one encrypted entry per secret ([`crate::secrets::table`]); `meta` also counts
//!   the data keys wrapped under each key (`wraps:<kekId>`).
//!
//! The tables of roles, groups, preferences and secrets are made on open when an older store lacks
//! them.
//! An account's TOTP key is a `secrets` entry
//! (owner kind `account`, field `totp`), written in the transaction of its row; rows of TSK-142's
//! stores that still hold the key are moved at start ([`Store::migrate_totp_keys`]). Reading an
//! account with TOTP needs the keys ([`Store::set_vault`]).
//!
//! Every write is one transaction, durable when it commits. [`McAccountStore`] runs them on the
//! blocking pool.

use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use ambidex::engine::BoxFuture;
use ambidex_axum::accounts::{
    Account, AccountStore, CreateError, CreatedBy, StoreError, TotpRecord,
};
use redb::{
    Database, DatabaseError, ReadableDatabase, ReadableTable, ReadableTableMetadata,
    TableDefinition,
};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use std::collections::HashMap;

use crate::authz::policy::{Assignment, CustomRole, GroupMapping, PolicyParts};

pub mod api_mine;
pub mod api_runs;
pub mod api_specs;
pub mod compose;
pub mod db_snapshots;
pub mod groups;
pub mod workspaces;
pub use groups::{GroupError, GroupRecord};

/// The store's file in the data directory.
pub const STORE_FILE: &str = "store.redb";
/// The store version this build reads and writes; it opens older ones after keeping a copy
/// (`store-v<old>.redb` beside the store) and refuses newer ones (DOC-25 §3.6.2 point 7).
///
/// Raise it, and add the step from the old version in `Store::migrate`, whenever a table or
/// the shape of a stored record changes, so an older server refuses the store instead of
/// misreading it (a test checks the tables; nothing checks the shapes). Versions:
///
/// - 1: 0.1.0 to 0.1.3 (tables and shapes changed under it, so it says little).
/// - 2: the tables of [`Store::TABLES`]. Stores of version 1 need no step: the tables are made
///   on open and the moves at start (TOTP keys, Docker logins, routes) go by what a row holds.
/// - 3: `db_snapshots` and `db_snapshot_models` (TSK-66), made on open.
/// - 4: `api_trash`, made on open, and `notes`, `tags` and `position` on a row of `api_requests`,
///   which an older row lacks (TSK-395).
/// - 5: `api_runs` and `api_run_results` (TSK-407), made on open.
/// - 6: `api_schemas` and `api_schema_versions` (TSK-428), made on open.
pub const SCHEMA_VERSION: &str = "6";

const META: TableDefinition<&str, &str> = TableDefinition::new("meta");
const ACCOUNTS: TableDefinition<&str, &[u8]> = TableDefinition::new("accounts");
const USERNAMES: TableDefinition<&str, &str> = TableDefinition::new("usernames");
const SETUP_LINKS: TableDefinition<&[u8], &[u8]> = TableDefinition::new("setup_links");
const USERS: TableDefinition<&str, &[u8]> = TableDefinition::new("users");
const ROLES: TableDefinition<&str, &[u8]> = TableDefinition::new("roles");
const ASSIGNMENTS: TableDefinition<&str, &[u8]> = TableDefinition::new("assignments");
const GROUP_ROLES: TableDefinition<&str, &[u8]> = TableDefinition::new("group_roles");
const GROUPS: TableDefinition<&str, &[u8]> = TableDefinition::new("groups");
const PREFERENCES: TableDefinition<&str, &[u8]> = TableDefinition::new("preferences");

/// The one row of `group_roles`.
const MAPPINGS_KEY: &str = "mappings";

/// A person's own preferences (DOC-26 §3.6.1), keyed by their principal id. Every field is
/// optional and defaults when absent, so a later field needs no migration.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Preferences {
    /// The UI's language (`en`, `vi`); `None` follows the browser.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locale: Option<String>,
    /// The person's sidebar folders (DOC-27 OQ 1, OQ 14), checked by `app.preferences.set`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub folders: Vec<Folder>,
    /// The person's BI tool links (DOC-33 §8), checked by `app.preferences.set`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bi_tools: Vec<BiTool>,
}

/// A link to the organisation's BI tool: the browser fills `url`'s placeholders and opens it; the
/// server never requests it (DOC-33 §7).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BiTool {
    pub name: String,
    /// `http` or `https`, with `{sql}`, `{database}`, `{schema}`, `{table}` after the host.
    pub url: String,
}

impl Preferences {
    /// Nothing is set: the row is removed rather than kept.
    fn is_empty(&self) -> bool {
        self.locale.is_none() && self.folders.is_empty() && self.bi_tools.is_empty()
    }
}

/// One of a person's own sidebar folders (DOC-27 OQ 1, OQ 14): a name and the profiles filed in
/// it, in one tool's pane and one section of it. It sorts that person's sidebar and grants nothing.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ts_rs::TS, schemars::JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    /// 1 to 64 characters, unique in its tool's section (ignoring case).
    pub name: String,
    /// The tool whose pane shows it (`nats`, `docker`, ...).
    pub tool: String,
    /// The pane's section: `personal`, `shared` or `workspace:<id>`. An empty folder needs it.
    pub section: String,
    /// The profiles filed in it, by id, in order; a profile is in one folder at most.
    pub profiles: Vec<String>,
}

/// An OIDC user's record (DOC-25 §3.2.3): made at the first sign-in, updated at each. The name
/// and e-mail are shown only, never used for authorization.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OidcUser {
    /// `human:oidc:<sub>`.
    pub id: String,
    pub sub: String,
    pub display_name: String,
    pub email: Option<String>,
    /// The IdP's groups as of the last sign-in.
    pub groups: Vec<String>,
    pub first_seen_ms: u64,
    pub last_seen_ms: u64,
    pub disabled: bool,
}

/// The editable group mappings and their etag (a stale etag is a conflict).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct StoredMappings {
    pub etag: u64,
    pub mappings: Vec<GroupMapping>,
}

/// Why the store did not open.
#[derive(Debug)]
pub enum OpenError {
    /// Another process has it open (a running server).
    Locked(PathBuf),
    /// A store version this build does not know (a newer server wrote it).
    Schema {
        path: PathBuf,
        found: String,
        /// The copy an upgrade kept of a store of this build's version, when there is one.
        copy: Option<PathBuf>,
    },
    Other {
        path: PathBuf,
        message: String,
    },
}

impl fmt::Display for OpenError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            OpenError::Locked(path) => write!(
                f,
                "store {}: another process has it open (is a server running on this data directory?)",
                path.display()
            ),
            OpenError::Schema { path, found, copy } => {
                if version_number(found).is_none() {
                    return write!(
                        f,
                        "store {}: store version {found:?} is not one this server knows. It \
                         reads store version {SCHEMA_VERSION} and older.",
                        path.display()
                    );
                }
                write!(
                    f,
                    "store {} is store version {found}, written by a newer release. This server \
                     reads store version {SCHEMA_VERSION} and older. Start the newer release \
                     again, or ",
                    path.display()
                )?;
                match copy {
                    Some(copy) => write!(
                        f,
                        "go back to the copy kept at the upgrade: stop the server, put {} in \
                         place of {STORE_FILE} and start this release. Every change made since \
                         the upgrade is lost.",
                        copy.display()
                    ),
                    None => write!(
                        f,
                        "restore a backup made by this release or an older one into a new data \
                         directory."
                    ),
                }
            }
            OpenError::Other { path, message } => write!(f, "store {}: {message}", path.display()),
        }
    }
}

impl std::error::Error for OpenError {}

/// The store file of a data directory.
pub fn store_path(data: &Path) -> PathBuf {
    data.join(STORE_FILE)
}

/// The copy an upgrade keeps of a store of version `version`, beside it.
fn copy_path(data: &Path, version: u32) -> PathBuf {
    data.join(format!("store-v{version}.redb"))
}

fn version_number(version: &str) -> Option<u32> {
    version
        .parse()
        .ok()
        .filter(|_| version.bytes().all(|b| b.is_ascii_digit()))
}

/// Bytes free for this user on the file system of `dir`.
fn free_bytes(dir: &Path) -> io::Result<u64> {
    #[cfg(unix)]
    {
        let stat = rustix::fs::statvfs(dir)?;
        Ok(stat.f_bavail.saturating_mul(stat.f_frsize))
    }
    // shortcut: no check before the copy off Unix; a full disk still fails the copy, which
    // refuses the upgrade. Ask the system (GetDiskFreeSpaceExW) if that is not enough on Windows.
    #[cfg(not(unix))]
    {
        let _ = dir;
        Ok(u64::MAX)
    }
}

/// Keeps a byte copy of the closed store file of version `from` as `store-v<from>.redb` (mode
/// 0600, on disk before it returns), then removes the copies of other versions. Refuses, leaving
/// nothing behind, when the disk has no room for it.
fn keep_copy(
    data: &Path,
    from: u32,
    free: &dyn Fn(&Path) -> io::Result<u64>,
) -> Result<PathBuf, String> {
    let store = store_path(data);
    let copy = copy_path(data, from);
    let to = SCHEMA_VERSION;
    let need = fs::metadata(&store).map_err(|e| e.to_string())?.len();
    let free = free(data).map_err(|e| format!("unable to read the free space: {e}"))?;
    let mib = |bytes: u64| bytes as f64 / f64::from(1 << 20);
    if free < need {
        return Err(format!(
            "the upgrade from store version {from} to {to} keeps a copy of the store first, in \
             {}. The copy needs {:.1} MiB and the disk has {:.1} MiB free. Free some space and \
             start again. The store was not changed.",
            copy.display(),
            mib(need),
            mib(free)
        ));
    }
    let tmp = data.join(format!("store-v{from}.redb.tmp"));
    let written = (|| {
        fs::copy(&store, &tmp)?;
        restrict(&tmp, true)?;
        fs::File::open(&tmp)?.sync_all()?;
        fs::rename(&tmp, &copy)?;
        #[cfg(unix)]
        fs::File::open(data)?.sync_all()?;
        io::Result::Ok(())
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(format!(
            "the upgrade from store version {from} to {to} keeps a copy of the store first, and \
             writing {} failed: {e}. The store was not changed.",
            copy.display()
        ));
    }
    // Only once the new copy is on disk. A copy that cannot be removed stays: it costs only space.
    for entry in fs::read_dir(data).map_err(|e| e.to_string())?.flatten() {
        let name = entry.file_name();
        let older = name
            .to_str()
            .and_then(|n| n.strip_prefix("store-v")?.strip_suffix(".redb"))
            .and_then(version_number)
            .is_some_and(|v| v != from);
        if older {
            let _ = fs::remove_file(entry.path());
        }
    }
    Ok(copy)
}

/// An open `store.redb`.
pub struct Store {
    db: Database,
    path: PathBuf,
    /// The copy kept when this open upgraded the store.
    kept_copy: Option<PathBuf>,
    /// The secret store's keys, once loaded: accounts' TOTP keys are entries of the `secrets`
    /// table (DOC-25 §3.2.6, owner kind `account`).
    vault: std::sync::OnceLock<Arc<crate::secrets::Vault>>,
    /// The last field, so it is dropped after `db` has unlocked the file: see [`Store::closed`].
    open: tokio::sync::watch::Sender<()>,
}

impl fmt::Debug for Store {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Store").field("path", &self.path).finish()
    }
}

fn err(e: impl fmt::Display) -> StoreError {
    StoreError(e.to_string())
}

#[derive(Serialize, Deserialize)]
struct TotpRow {
    /// Hex. Only in rows written before the key moved to the `secrets` table; moved at start
    /// ([`Store::migrate_totp_keys`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    key: Option<Zeroizing<String>>,
    last_step: u64,
    enrolled_ms: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AccountRow {
    id: String,
    username: String,
    display_name: String,
    password_hash: Option<String>,
    must_change_password: bool,
    /// `self`, `server`, or `admin:<principal id>`.
    created_by: String,
    created_ms: u64,
    last_seen_ms: Option<u64>,
    disabled: bool,
    locked_until_ms: Option<u64>,
    totp: Option<TotpRow>,
    recovery_codes: Vec<String>,
}

#[cfg(test)]
fn hex(bytes: &[u8]) -> Zeroizing<String> {
    let mut out = Zeroizing::new(String::with_capacity(bytes.len() * 2));
    for b in bytes {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn unhex(text: &str) -> Option<Zeroizing<Vec<u8>>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    let mut out = Zeroizing::new(Vec::with_capacity(text.len() / 2));
    for pair in text.as_bytes().chunks(2) {
        let pair = std::str::from_utf8(pair).ok()?;
        out.push(u8::from_str_radix(pair, 16).ok()?);
    }
    Some(out)
}

impl AccountRow {
    fn from_account(a: &Account) -> AccountRow {
        AccountRow {
            id: a.id.clone(),
            username: a.username.clone(),
            display_name: a.display_name.clone(),
            password_hash: a.password_hash.clone(),
            must_change_password: a.must_change_password,
            created_by: match &a.created_by {
                CreatedBy::SelfSignup => "self".into(),
                CreatedBy::Server => "server".into(),
                CreatedBy::Administrator(by) => format!("admin:{by}"),
            },
            created_ms: a.created_ms,
            last_seen_ms: a.last_seen_ms,
            disabled: a.disabled,
            locked_until_ms: a.locked_until_ms,
            totp: a.totp.as_ref().map(|t| TotpRow {
                key: None,
                last_step: t.last_step,
                enrolled_ms: t.enrolled_ms,
            }),
            recovery_codes: a.recovery_codes.clone(),
        }
    }

    /// The account; `totp_key` reads its TOTP key from the `secrets` table when the row has
    /// none of its own.
    fn into_account(
        self,
        totp_key: impl FnOnce(&str) -> Result<Zeroizing<Vec<u8>>, StoreError>,
    ) -> Result<Account, StoreError> {
        let totp = match self.totp {
            Some(t) => Some(TotpRecord {
                key: match &t.key {
                    Some(legacy) => unhex(legacy).ok_or_else(|| err("a TOTP key is not hex"))?,
                    None => totp_key(&self.id)?,
                },
                last_step: t.last_step,
                enrolled_ms: t.enrolled_ms,
            }),
            None => None,
        };
        Ok(Account {
            id: self.id,
            username: self.username,
            display_name: self.display_name,
            password_hash: self.password_hash,
            must_change_password: self.must_change_password,
            created_by: match self.created_by.as_str() {
                "self" => CreatedBy::SelfSignup,
                "server" => CreatedBy::Server,
                other => CreatedBy::Administrator(
                    other.strip_prefix("admin:").unwrap_or(other).to_owned(),
                ),
            },
            created_ms: self.created_ms,
            last_seen_ms: self.last_seen_ms,
            disabled: self.disabled,
            locked_until_ms: self.locked_until_ms,
            totp,
            recovery_codes: self.recovery_codes,
        })
    }
}

fn encode(account: &Account) -> Result<Zeroizing<Vec<u8>>, StoreError> {
    serde_json::to_vec(&AccountRow::from_account(account))
        .map(Zeroizing::new)
        .map_err(err)
}

fn decode_row(bytes: &[u8]) -> Result<AccountRow, StoreError> {
    serde_json::from_slice::<AccountRow>(bytes)
        .map_err(|e| err(format!("an account row does not read: {e}")))
}

/// The owner of an account's TOTP key in the `secrets` table, and its field.
fn totp_owner(account_id: &str) -> crate::secrets::Owner {
    crate::secrets::Owner::new(crate::secrets::OwnerKind::Account, account_id)
}
const TOTP_FIELD: &str = "totp";

fn secret_err(e: crate::secrets::SecretError) -> StoreError {
    err(e.to_string())
}

fn json(value: &impl Serialize) -> Result<Vec<u8>, StoreError> {
    serde_json::to_vec(value).map_err(err)
}

fn read_json<T: serde::de::DeserializeOwned>(bytes: &[u8], what: &str) -> Result<T, StoreError> {
    serde_json::from_slice(bytes).map_err(|e| err(format!("{what} does not read: {e}")))
}

#[derive(Serialize, Deserialize)]
struct SetupRow {
    account: String,
    expires: u64,
}

impl Store {
    /// Opens (creating it when missing) the store of a data directory. Fails when another
    /// process has it open, or when a newer release wrote it. A store of an older version is
    /// copied beside it (`store-v<old>.redb`, replacing the copy of any other version) before
    /// it is changed, and refused when the disk has no room for the copy.
    pub fn open(data: &Path) -> Result<Store, OpenError> {
        Store::open_with(data, &free_bytes)
    }

    /// [`Store::open`] with the free-space check given (tests give a full disk).
    pub(crate) fn open_with(
        data: &Path,
        free: &dyn Fn(&Path) -> io::Result<u64>,
    ) -> Result<Store, OpenError> {
        let path = store_path(data);
        let other = |message: String| OpenError::Other {
            path: path.clone(),
            message,
        };
        create_private_dir(data).map_err(|e| other(e.to_string()))?;
        let created = !path.exists();
        let mut store = Store::open_file(&path)?;
        restrict(&path, created).map_err(|e| other(e.to_string()))?;
        let current = version_number(SCHEMA_VERSION).expect("SCHEMA_VERSION is a number");
        let found = store.schema().map_err(|e| other(e.0))?;
        match found.as_deref().map(|f| (f, version_number(f))) {
            None => store.init().map_err(|e| other(e.0))?,
            Some((_, Some(n))) if n == current => {}
            Some((found, Some(n))) if n < current => {
                // Copied closed, so the copy is the file the older release wrote.
                drop(store);
                let copy = keep_copy(data, n, free).map_err(other)?;
                store = Store::open_file(&path)?;
                if store.schema().map_err(|e| other(e.0))?.as_deref() != Some(found) {
                    return Err(other(
                        "another process changed the store while its copy was made: start again"
                            .into(),
                    ));
                }
                store.migrate(n).map_err(|e| other(e.0))?;
                store.kept_copy = Some(copy);
            }
            Some((found, _)) => {
                let copy = copy_path(data, current);
                return Err(OpenError::Schema {
                    path,
                    found: found.to_owned(),
                    copy: copy.exists().then_some(copy),
                });
            }
        }
        // Also writes this build's version, after the steps of an upgrade.
        store.ensure_tables().map_err(|e| other(e.0))?;
        Ok(store)
    }

    fn open_file(path: &Path) -> Result<Store, OpenError> {
        let db = redb::Builder::new()
            .set_cache_size(16 << 20)
            .create(path)
            .map_err(|e| match e {
                DatabaseError::DatabaseAlreadyOpen => OpenError::Locked(path.to_owned()),
                e => OpenError::Other {
                    path: path.to_owned(),
                    message: e.to_string(),
                },
            })?;
        Ok(Store {
            db,
            path: path.to_owned(),
            kept_copy: None,
            vault: std::sync::OnceLock::new(),
            open: tokio::sync::watch::Sender::new(()),
        })
    }

    /// The steps that bring a store of version `from` up to [`SCHEMA_VERSION`], each in order;
    /// [`Store::ensure_tables`] then makes the new tables and writes the version.
    fn migrate(&self, from: u32) -> Result<(), StoreError> {
        for version in from..version_number(SCHEMA_VERSION).unwrap_or(from) {
            match version {
                // 1 → 2: nothing to rewrite (see SCHEMA_VERSION).
                1 => {}
                // 2 → 3: only new tables, made on open.
                2 => {}
                // 3 → 4: a new table, and fields an older row may lack.
                3 => {}
                // 4 → 5: only new tables, made on open.
                4 => {}
                // 5 → 6: only new tables, made on open.
                5 => {}
                _ => return Err(err(format!("no step from store version {version}"))),
            }
        }
        Ok(())
    }

    /// Resolves once the store is closed: its last user is gone and the file is unlocked, so it can
    /// be opened again. Waiting does not keep the store open.
    pub fn closed(&self) -> impl Future<Output = ()> + Send + use<> {
        let mut open = self.open.subscribe();
        async move { while open.changed().await.is_ok() {} }
    }

    /// The copy of the store this open kept before it upgraded the store, if it did.
    pub fn kept_copy(&self) -> Option<&Path> {
        self.kept_copy.as_deref()
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// A store with a fixed test key (tests of the crate): reopening it reads its entries.
    #[cfg(test)]
    pub(crate) fn open_for_tests(data: &Path) -> Store {
        let store = Store::open(data).unwrap();
        let key = crate::secrets::crypto::Kek::from_bytes(Zeroizing::new([7u8; 32]));
        let keyring = crate::secrets::keys::Keyring::new(vec![key]).unwrap();
        store.set_vault(Arc::new(crate::secrets::Vault::new(keyring, "default")));
        store
    }

    /// Gives the store the secret keys (once, after they load at start).
    pub fn set_vault(&self, vault: Arc<crate::secrets::Vault>) {
        let _ = self.vault.set(vault);
    }

    pub(crate) fn vault(&self) -> Result<&Arc<crate::secrets::Vault>, StoreError> {
        self.vault.get().ok_or_else(|| {
            err("the secret keys are not loaded, so an account's TOTP key cannot be read or written")
        })
    }

    /// Decodes an account row read in a transaction that also has the `secrets` table open.
    fn account_of(
        &self,
        bytes: &[u8],
        secrets: &impl redb::ReadableTable<&'static str, &'static [u8]>,
    ) -> Result<Account, StoreError> {
        decode_row(bytes)?.into_account(|id| {
            let owner = totp_owner(id);
            let entry = crate::secrets::table::get_in(secrets, &owner, TOTP_FIELD)
                .map_err(secret_err)?
                .ok_or_else(|| err(format!("account {id}: its TOTP key is missing")))?;
            let value = self.vault()?.open(&entry).map_err(secret_err)?;
            Ok(Zeroizing::new(value.expose().to_vec()))
        })
    }

    /// Writes (or removes) an account's TOTP key in the write transaction of its row: a new
    /// version only when the key changed.
    fn write_totp(
        &self,
        write: &redb::WriteTransaction,
        account: &Account,
    ) -> Result<(), StoreError> {
        let owner = totp_owner(&account.id);
        let (mut secrets, mut meta) =
            crate::secrets::table::open_tables(write).map_err(secret_err)?;
        let Some(totp) = &account.totp else {
            crate::secrets::table::remove_in(&mut secrets, &owner, TOTP_FIELD)
                .map_err(secret_err)?;
            return Ok(());
        };
        let vault = self.vault()?;
        if let Some(entry) =
            crate::secrets::table::get_in(&secrets, &owner, TOTP_FIELD).map_err(secret_err)?
            && vault
                .open(&entry)
                .is_ok_and(|v| v.expose() == totp.key.as_slice())
        {
            return Ok(());
        }
        let keyring = vault.keyring();
        let value = crate::secrets::Secret::new(totp.key.to_vec());
        let by = account.principal_id();
        let at = security_types::unix_now_ms();
        crate::secrets::table::put_in(
            &mut secrets,
            &mut meta,
            &owner,
            TOTP_FIELD,
            keyring.active().id(),
            crate::secrets::MAX_WRAPS_PER_KEK,
            |version| vault.seal_entry(&keyring, &owner, TOTP_FIELD, version, &value, &by, at),
        )
        .map_err(secret_err)?;
        Ok(())
    }

    /// Moves TOTP keys still kept in their account rows (stores of TSK-142) into the `secrets`
    /// table, in one transaction. How many moved.
    pub fn migrate_totp_keys(&self) -> Result<usize, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let moved = {
            let mut accounts = write.open_table(ACCOUNTS).map_err(err)?;
            let mut legacy = Vec::new();
            for row in accounts.iter().map_err(err)? {
                let (id, value) = row.map_err(err)?;
                let row = decode_row(value.value())?;
                if row.totp.as_ref().is_some_and(|t| t.key.is_some()) {
                    legacy.push((id.value().to_owned(), row));
                }
            }
            let moved = legacy.len();
            for (id, row) in legacy {
                // A legacy row holds its key: it decodes without the `secrets` table.
                let account =
                    row.into_account(|_| Err(err("a legacy TOTP row without its key")))?;
                self.write_totp(&write, &account)?;
                accounts
                    .insert(id.as_str(), encode(&account)?.as_slice())
                    .map_err(err)?;
            }
            moved
        };
        write.commit().map_err(err)?;
        Ok(moved)
    }

    pub(crate) fn db(&self) -> &Database {
        &self.db
    }

    fn schema(&self) -> Result<Option<String>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = match read.open_table(META) {
            Ok(table) => table,
            Err(redb::TableError::TableDoesNotExist(_)) => return Ok(None),
            Err(e) => return Err(err(e)),
        };
        Ok(table
            .get("schema")
            .map_err(err)?
            .map(|v| v.value().to_owned()))
    }

    fn init(&self) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            write
                .open_table(META)
                .map_err(err)?
                .insert("schema", SCHEMA_VERSION)
                .map_err(err)?;
            write.open_table(ACCOUNTS).map_err(err)?;
            write.open_table(USERNAMES).map_err(err)?;
            write.open_table(SETUP_LINKS).map_err(err)?;
        }
        write.commit().map_err(err)
    }

    /// Makes the tables a store of an older version lacks, and writes this build's version.
    fn ensure_tables(&self) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            write
                .open_table(META)
                .map_err(err)?
                .insert("schema", SCHEMA_VERSION)
                .map_err(err)?;
            write.open_table(USERS).map_err(err)?;
            write.open_table(PREFERENCES).map_err(err)?;
            write.open_table(ROLES).map_err(err)?;
            write.open_table(ASSIGNMENTS).map_err(err)?;
            write.open_table(GROUP_ROLES).map_err(err)?;
            write.open_table(GROUPS).map_err(err)?;
            write.open_table(workspaces::WORKSPACES).map_err(err)?;
            write.open_table(compose::COMPOSE_PROJECTS).map_err(err)?;
            write.open_table(api_specs::API_SPECS).map_err(err)?;
            write
                .open_table(api_specs::API_SPEC_VERSIONS)
                .map_err(err)?;
            write.open_table(api_specs::API_SCHEMAS).map_err(err)?;
            write
                .open_table(api_specs::API_SCHEMA_VERSIONS)
                .map_err(err)?;
            write.open_table(api_specs::API_DRIFT).map_err(err)?;
            write.open_table(api_specs::API_OPENED).map_err(err)?;
            write.open_table(api_mine::API_REQUESTS).map_err(err)?;
            write.open_table(api_mine::API_TRASH).map_err(err)?;
            write.open_table(api_mine::API_PREFS).map_err(err)?;
            write.open_table(api_mine::API_USAGE).map_err(err)?;
            write.open_table(api_mine::API_SAMPLES).map_err(err)?;
            write.open_table(api_mine::API_HISTORY).map_err(err)?;
            write
                .open_table(api_mine::API_HISTORY_RESPONSES)
                .map_err(err)?;
            write.open_table(api_runs::API_RUNS).map_err(err)?;
            write.open_table(api_runs::API_RUN_RESULTS).map_err(err)?;
            write.open_table(db_snapshots::DB_SNAPSHOTS).map_err(err)?;
            write
                .open_table(db_snapshots::DB_SNAPSHOT_MODELS)
                .map_err(err)?;
            write
                .open_table(crate::secrets::table::SECRETS)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::PROFILES)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::IMPORTS)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::SSH_HOSTS)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::PROFILES_BACKUP)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::PROXIES)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::LINKS)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::ROUTES)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::LINES)
                .map_err(err)?;
            write
                .open_table(crate::profiles::table::TREE_BACKUP)
                .map_err(err)?;
        }
        write.commit().map_err(err)
    }

    /// Records an OIDC sign-in: makes the user's record at the first one, otherwise updates its
    /// name, e-mail, groups and last sign-in. Returns the record (a disabled user stays
    /// disabled).
    pub fn record_oidc_user(
        &self,
        id: &str,
        sub: &str,
        display_name: &str,
        email: Option<&str>,
        groups: &[String],
        now_ms: u64,
    ) -> Result<OidcUser, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let user = {
            let mut users = write.open_table(USERS).map_err(err)?;
            let existing = users
                .get(id)
                .map_err(err)?
                .map(|v| read_json::<OidcUser>(v.value(), "a user"))
                .transpose()?;
            let user = OidcUser {
                id: id.to_owned(),
                sub: sub.to_owned(),
                display_name: display_name.to_owned(),
                email: email.map(str::to_owned),
                groups: groups.to_vec(),
                first_seen_ms: existing.as_ref().map_or(now_ms, |u| u.first_seen_ms),
                last_seen_ms: now_ms,
                disabled: existing.as_ref().is_some_and(|u| u.disabled),
            };
            users.insert(id, json(&user)?.as_slice()).map_err(err)?;
            user
        };
        write.commit().map_err(err)?;
        Ok(user)
    }

    pub fn oidc_user(&self, id: &str) -> Result<Option<OidcUser>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let users = read.open_table(USERS).map_err(err)?;
        users
            .get(id)
            .map_err(err)?
            .map(|v| read_json(v.value(), "a user"))
            .transpose()
    }

    /// Every OIDC user, in id order.
    pub fn oidc_users(&self) -> Result<Vec<OidcUser>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let users = read.open_table(USERS).map_err(err)?;
        let mut out = Vec::new();
        for row in users.iter().map_err(err)? {
            let (_, value) = row.map_err(err)?;
            out.push(read_json(value.value(), "a user")?);
        }
        Ok(out)
    }

    /// A person's own preferences; `None` when they set nothing.
    pub fn preferences(&self, principal: &str) -> Result<Option<Preferences>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(PREFERENCES).map_err(err)?;
        table
            .get(principal)
            .map_err(err)?
            .map(|v| read_json(v.value(), "a preferences record"))
            .transpose()
    }

    /// Sets (or, with `None`, clears) a person's language, keeping their other preferences.
    pub fn set_locale(&self, principal: &str, locale: Option<&str>) -> Result<(), StoreError> {
        self.update_preferences(principal, |p| p.locale = locale.map(str::to_owned))
    }

    /// Changes a person's own preferences; a record left with nothing set is removed. One
    /// transaction, so changes to different fields never undo each other.
    pub fn update_preferences(
        &self,
        principal: &str,
        change: impl FnOnce(&mut Preferences),
    ) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(PREFERENCES).map_err(err)?;
            let mut prefs: Preferences = table
                .get(principal)
                .map_err(err)?
                .map(|v| read_json(v.value(), "a preferences record"))
                .transpose()?
                .unwrap_or_default();
            change(&mut prefs);
            if prefs.is_empty() {
                table.remove(principal).map_err(err)?;
            } else {
                table
                    .insert(principal, json(&prefs)?.as_slice())
                    .map_err(err)?;
            }
        }
        write.commit().map_err(err)
    }

    /// Changes an OIDC user's record; `None` when there is none.
    pub fn update_oidc_user<T>(
        &self,
        id: &str,
        change: impl FnOnce(&mut OidcUser) -> T,
    ) -> Result<Option<T>, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let out = {
            let mut users = write.open_table(USERS).map_err(err)?;
            let current = users
                .get(id)
                .map_err(err)?
                .map(|v| read_json::<OidcUser>(v.value(), "a user"))
                .transpose()?;
            match current {
                None => None,
                Some(mut user) => {
                    let out = change(&mut user);
                    user.id = id.to_owned();
                    users.insert(id, json(&user)?.as_slice()).map_err(err)?;
                    Some(out)
                }
            }
        };
        write.commit().map_err(err)?;
        Ok(out)
    }

    /// Adds or replaces a custom role.
    pub fn put_role(&self, role: &CustomRole) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        write
            .open_table(ROLES)
            .map_err(err)?
            .insert(role.id.as_str(), json(role)?.as_slice())
            .map_err(err)?;
        write.commit().map_err(err)
    }

    /// Removes a custom role; `false` when there was none.
    pub fn delete_role(&self, id: &str) -> Result<bool, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let removed = write
            .open_table(ROLES)
            .map_err(err)?
            .remove(id)
            .map_err(err)?
            .is_some();
        write.commit().map_err(err)?;
        Ok(removed)
    }

    /// Replaces a user's direct assignments (none removes the row).
    pub fn set_assignments(
        &self,
        user: &str,
        assignments: &[Assignment],
    ) -> Result<(), StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut table = write.open_table(ASSIGNMENTS).map_err(err)?;
            if assignments.is_empty() {
                table.remove(user).map_err(err)?;
            } else {
                table
                    .insert(user, json(&assignments)?.as_slice())
                    .map_err(err)?;
            }
        }
        write.commit().map_err(err)
    }

    /// Replaces the editable group mappings when `etag` is the current one; returns the new
    /// etag, or `None` for a stale one.
    pub fn set_mappings(
        &self,
        etag: u64,
        mappings: &[GroupMapping],
    ) -> Result<Option<u64>, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let next = {
            let mut table = write.open_table(GROUP_ROLES).map_err(err)?;
            let current: StoredMappings = table
                .get(MAPPINGS_KEY)
                .map_err(err)?
                .map(|v| read_json(v.value(), "the group mappings"))
                .transpose()?
                .unwrap_or_default();
            if current.etag != etag {
                None
            } else {
                let next = StoredMappings {
                    etag: etag + 1,
                    mappings: mappings.to_vec(),
                };
                table
                    .insert(MAPPINGS_KEY, json(&next)?.as_slice())
                    .map_err(err)?;
                Some(next.etag)
            }
        };
        write.commit().map_err(err)?;
        Ok(next)
    }

    pub fn mappings(&self) -> Result<StoredMappings, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let table = read.open_table(GROUP_ROLES).map_err(err)?;
        Ok(table
            .get(MAPPINGS_KEY)
            .map_err(err)?
            .map(|v| read_json(v.value(), "the group mappings"))
            .transpose()?
            .unwrap_or_default())
    }

    /// Everything the policy needs from the store (DOC-25 §3.3.5): custom roles, direct
    /// assignments, editable mappings, local groups, and the disabled accounts and OIDC users.
    /// The configuration adds the rest ([`PolicyParts::default_role`], the pinned mappings, the
    /// default administrator).
    pub fn policy_parts(&self) -> Result<PolicyParts, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let mut parts = PolicyParts::default();
        for row in read.open_table(ROLES).map_err(err)?.iter().map_err(err)? {
            let (_, v) = row.map_err(err)?;
            parts.custom_roles.push(read_json(v.value(), "a role")?);
        }
        let mut direct = HashMap::new();
        for row in read
            .open_table(ASSIGNMENTS)
            .map_err(err)?
            .iter()
            .map_err(err)?
        {
            let (k, v) = row.map_err(err)?;
            direct.insert(
                k.value().to_owned(),
                read_json::<Vec<Assignment>>(v.value(), "assignments")?,
            );
        }
        parts.direct = direct;
        parts.mappings = read
            .open_table(GROUP_ROLES)
            .map_err(err)?
            .get(MAPPINGS_KEY)
            .map_err(err)?
            .map(|v| read_json::<StoredMappings>(v.value(), "the group mappings"))
            .transpose()?
            .unwrap_or_default()
            .mappings;
        parts.workspaces =
            workspaces::read_all(&read.open_table(workspaces::WORKSPACES).map_err(err)?)?
                .into_iter()
                .map(|(id, record)| (id, record.grants()))
                .collect();
        parts.local_groups = groups::read_all(&read.open_table(GROUPS).map_err(err)?)?
            .into_iter()
            .filter_map(|(group, record)| {
                let name = group.strip_prefix("local:")?.to_owned();
                Some((name, record.members))
            })
            .collect();
        for row in read
            .open_table(ACCOUNTS)
            .map_err(err)?
            .iter()
            .map_err(err)?
        {
            let (_, v) = row.map_err(err)?;
            // The row alone: no TOTP key is read for the policy.
            let account = decode_row(v.value())?;
            if account.disabled {
                parts
                    .disabled
                    .insert(ambidex_axum::accounts::principal_id(&account.id));
            }
        }
        for row in read.open_table(USERS).map_err(err)?.iter().map_err(err)? {
            let (_, v) = row.map_err(err)?;
            let user: OidcUser = read_json(v.value(), "a user")?;
            if user.disabled {
                parts.disabled.insert(user.id);
            }
        }
        Ok(parts)
    }

    /// Adds an account; its user name and id must be free.
    pub fn create_account(&self, account: &Account) -> Result<(), CreateError> {
        let bytes = encode(account)?;
        let write = self.db.begin_write().map_err(err)?;
        if account.totp.is_some() {
            self.write_totp(&write, account)?;
        }
        {
            let mut names = write.open_table(USERNAMES).map_err(err)?;
            let mut accounts = write.open_table(ACCOUNTS).map_err(err)?;
            if names.get(account.username.as_str()).map_err(err)?.is_some()
                || accounts.get(account.id.as_str()).map_err(err)?.is_some()
            {
                return Err(CreateError::UsernameTaken);
            }
            names
                .insert(account.username.as_str(), account.id.as_str())
                .map_err(err)?;
            accounts
                .insert(account.id.as_str(), bytes.as_slice())
                .map_err(err)?;
        }
        write.commit().map_err(err)?;
        Ok(())
    }

    pub fn account(&self, id: &str) -> Result<Option<Account>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let accounts = read.open_table(ACCOUNTS).map_err(err)?;
        let secrets = read
            .open_table(crate::secrets::table::SECRETS)
            .map_err(err)?;
        accounts
            .get(id)
            .map_err(err)?
            .map(|v| self.account_of(v.value(), &secrets))
            .transpose()
    }

    pub fn account_by_username(&self, username: &str) -> Result<Option<Account>, StoreError> {
        let id = {
            let read = self.db.begin_read().map_err(err)?;
            let names = read.open_table(USERNAMES).map_err(err)?;
            names
                .get(username)
                .map_err(err)?
                .map(|v| v.value().to_owned())
        };
        match id {
            Some(id) => self.account(&id),
            None => Ok(None),
        }
    }

    /// Every account, in id order (oldest first: ids are ULIDs).
    pub fn accounts(&self) -> Result<Vec<Account>, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let accounts = read.open_table(ACCOUNTS).map_err(err)?;
        let secrets = read
            .open_table(crate::secrets::table::SECRETS)
            .map_err(err)?;
        let mut out = Vec::new();
        for row in accounts.iter().map_err(err)? {
            let (_, value) = row.map_err(err)?;
            out.push(self.account_of(value.value(), &secrets)?);
        }
        Ok(out)
    }

    /// Deletes an account and frees its user name, and in the same transaction everything it
    /// owned alone (its personal profiles and their secrets, DOC-25 §3.2.6; see
    /// [`crate::profiles::forget`]); `None` when there was no account.
    pub fn delete_account(
        &self,
        id: &str,
        now: u64,
    ) -> Result<Option<crate::profiles::forget::Forgotten>, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let removed = {
            let mut accounts = write.open_table(ACCOUNTS).map_err(err)?;
            let removed = accounts
                .remove(id)
                .map_err(err)?
                .map(|v| decode_row(v.value()))
                .transpose()?;
            if let Some(account) = &removed {
                write
                    .open_table(USERNAMES)
                    .map_err(err)?
                    .remove(account.username.as_str())
                    .map_err(err)?;
                {
                    let (mut secrets, _) =
                        crate::secrets::table::open_tables(&write).map_err(secret_err)?;
                    crate::secrets::table::remove_in(&mut secrets, &totp_owner(id), TOTP_FIELD)
                        .map_err(secret_err)?;
                }
                let user = ambidex_axum::accounts::principal_id(id);
                write
                    .open_table(PREFERENCES)
                    .map_err(err)?
                    .remove(user.as_str())
                    .map_err(err)?;
                Some(crate::profiles::forget::forget_person_in(&write, &user, now).map_err(err)?)
            } else {
                None
            }
        };
        write.commit().map_err(err)?;
        Ok(removed)
    }

    /// Removes, in one transaction, what accounts deleted before their delete took it with them
    /// (DOC-25 §3.2.6) owned alone; by principal, what went.
    pub fn forget_deleted_accounts(
        &self,
        now: u64,
    ) -> Result<Vec<(String, crate::profiles::forget::Forgotten)>, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let mut out = Vec::new();
        {
            let gone: Vec<String> = {
                let accounts = write.open_table(ACCOUNTS).map_err(err)?;
                let mut gone = Vec::new();
                for user in crate::profiles::forget::owners_in(&write).map_err(err)? {
                    let id = ambidex_axum::accounts::account_id_of(&user).unwrap_or_default();
                    if accounts.get(id).map_err(err)?.is_none() {
                        gone.push(user);
                    }
                }
                gone
            };
            for user in gone {
                let forgotten =
                    crate::profiles::forget::forget_person_in(&write, &user, now).map_err(err)?;
                out.push((user, forgotten));
            }
        }
        if out.is_empty() {
            // Nothing to remove: the start writes nothing (a full disk must not stop it).
            write.abort().map_err(err)?;
        } else {
            write.commit().map_err(err)?;
        }
        Ok(out)
    }

    /// Changes an account in one transaction; `change` answers what to return. `None` when the
    /// account does not exist. The user name cannot change here.
    pub fn update_account<T>(
        &self,
        id: &str,
        change: impl FnOnce(&mut Account) -> T,
    ) -> Result<Option<T>, StoreError> {
        let write = self.db.begin_write().map_err(err)?;
        let out = {
            let mut accounts = write.open_table(ACCOUNTS).map_err(err)?;
            let current = {
                let (secrets, _) =
                    crate::secrets::table::open_tables(&write).map_err(secret_err)?;
                accounts
                    .get(id)
                    .map_err(err)?
                    .map(|v| self.account_of(v.value(), &secrets))
            };
            match current {
                None => None,
                Some(account) => {
                    let mut account = account?;
                    let username = account.username.clone();
                    let had_totp = account.totp.is_some();
                    let out = change(&mut account);
                    account.username = username;
                    if had_totp || account.totp.is_some() {
                        self.write_totp(&write, &account)?;
                    }
                    let bytes = encode(&account)?;
                    accounts.insert(id, bytes.as_slice()).map_err(err)?;
                    Some(out)
                }
            }
        };
        write.commit().map_err(err)?;
        Ok(out)
    }

    pub fn put_setup_link(
        &self,
        token_hash: [u8; 32],
        account: &str,
        expires: u64,
    ) -> Result<(), StoreError> {
        let row = serde_json::to_vec(&SetupRow {
            account: account.to_owned(),
            expires,
        })
        .map_err(err)?;
        let write = self.db.begin_write().map_err(err)?;
        {
            let mut links = write.open_table(SETUP_LINKS).map_err(err)?;
            // A new link for an account replaces its older ones.
            let mut older = Vec::new();
            for entry in links.iter().map_err(err)? {
                let (key, value) = entry.map_err(err)?;
                if let Ok(existing) = serde_json::from_slice::<SetupRow>(value.value())
                    && existing.account == account
                {
                    older.push(key.value().to_vec());
                }
            }
            for key in older {
                links.remove(key.as_slice()).map_err(err)?;
            }
            links
                .insert(token_hash.as_slice(), row.as_slice())
                .map_err(err)?;
        }
        write.commit().map_err(err)
    }

    /// The account of a live setup link; with `take`, the link is removed (whether live or
    /// expired) in the same transaction.
    pub fn setup_link(
        &self,
        token_hash: [u8; 32],
        now: u64,
        take: bool,
    ) -> Result<Option<String>, StoreError> {
        let live = |bytes: &[u8]| {
            serde_json::from_slice::<SetupRow>(bytes)
                .ok()
                .filter(|row| now < row.expires)
                .map(|row| row.account)
        };
        if !take {
            let read = self.db.begin_read().map_err(err)?;
            let links = read.open_table(SETUP_LINKS).map_err(err)?;
            return Ok(links
                .get(token_hash.as_slice())
                .map_err(err)?
                .and_then(|v| live(v.value())));
        }
        let write = self.db.begin_write().map_err(err)?;
        let found = {
            let mut links = write.open_table(SETUP_LINKS).map_err(err)?;
            let removed = links.remove(token_hash.as_slice()).map_err(err)?;
            removed.and_then(|v| live(v.value()))
        };
        write.commit().map_err(err)?;
        Ok(found)
    }

    /// Setup links held (expired ones included).
    pub fn setup_links(&self) -> Result<usize, StoreError> {
        let read = self.db.begin_read().map_err(err)?;
        let links = read.open_table(SETUP_LINKS).map_err(err)?;
        Ok(links.len().map_err(err)? as usize)
    }
}

/// Removes the setup links of `account` in `write`; how many.
pub(crate) fn forget_setup_links_in(
    write: &redb::WriteTransaction,
    account: &str,
) -> Result<usize, StoreError> {
    let mut links = write.open_table(SETUP_LINKS).map_err(err)?;
    let mut keys = Vec::new();
    for entry in links.iter().map_err(err)? {
        let (key, value) = entry.map_err(err)?;
        if serde_json::from_slice::<SetupRow>(value.value()).is_ok_and(|row| row.account == account)
        {
            keys.push(key.value().to_vec());
        }
    }
    for key in &keys {
        links.remove(key.as_slice()).map_err(err)?;
    }
    Ok(keys.len())
}

fn copy_table<K, V>(
    read: &redb::ReadTransaction,
    write: &redb::WriteTransaction,
    table: TableDefinition<K, V>,
) -> Result<(), StoreError>
where
    K: redb::Key + 'static,
    V: redb::Value + 'static,
    for<'a> K::SelfType<'a>: std::borrow::Borrow<K::SelfType<'a>>,
    for<'a> V::SelfType<'a>: std::borrow::Borrow<V::SelfType<'a>>,
{
    let from = match read.open_table(table) {
        Ok(from) => from,
        Err(redb::TableError::TableDoesNotExist(_)) => return Ok(()),
        Err(e) => return Err(err(e)),
    };
    let mut to = write.open_table(table).map_err(err)?;
    for row in from.iter().map_err(err)? {
        let (k, v) = row.map_err(err)?;
        to.insert(k.value(), v.value()).map_err(err)?;
    }
    Ok(())
}

impl Store {
    /// The tables a snapshot copies: every table the store has (a test checks that none is
    /// missing).
    pub const TABLES: [&'static str; 39] = [
        "meta",
        "accounts",
        "usernames",
        "setup_links",
        "users",
        "roles",
        "assignments",
        "group_roles",
        "groups",
        "workspaces",
        "preferences",
        "secrets",
        "profiles",
        "imports",
        "ssh_hosts",
        "profiles_backup",
        "proxies",
        "links",
        "routes",
        "lines",
        "tree_backup",
        "compose_projects",
        "api_specs",
        "api_spec_versions",
        "api_schemas",
        "api_schema_versions",
        "api_drift",
        "api_opened",
        "api_requests",
        "api_trash",
        "api_prefs",
        "api_usage",
        "api_samples",
        "api_history",
        "api_history_responses",
        "api_runs",
        "api_run_results",
        "db_snapshots",
        "db_snapshot_models",
    ];

    /// Writes a consistent copy of the store to a new file `to` (DOC-25 §3.4.6): a new redb file
    /// filled from one read transaction, mode 0600. Refuses a table this build does not know,
    /// so nothing is left out silently.
    pub fn snapshot_to(&self, to: &Path) -> Result<(), StoreError> {
        use redb::TableHandle as _;
        let read = self.db.begin_read().map_err(err)?;
        for table in read.list_tables().map_err(err)? {
            if !Store::TABLES.contains(&table.name()) {
                return Err(err(format!(
                    "the store has a table {:?} a snapshot does not know",
                    table.name()
                )));
            }
        }
        let copy = redb::Builder::new().create(to).map_err(err)?;
        restrict(to, true).map_err(err)?;
        let write = copy.begin_write().map_err(err)?;
        copy_table(&read, &write, META)?;
        copy_table(&read, &write, ACCOUNTS)?;
        copy_table(&read, &write, USERNAMES)?;
        copy_table(&read, &write, SETUP_LINKS)?;
        copy_table(&read, &write, USERS)?;
        copy_table(&read, &write, ROLES)?;
        copy_table(&read, &write, ASSIGNMENTS)?;
        copy_table(&read, &write, GROUP_ROLES)?;
        copy_table(&read, &write, GROUPS)?;
        copy_table(&read, &write, workspaces::WORKSPACES)?;
        copy_table(&read, &write, PREFERENCES)?;
        copy_table(&read, &write, crate::secrets::table::SECRETS)?;
        copy_table(&read, &write, crate::profiles::table::PROFILES)?;
        copy_table(&read, &write, crate::profiles::table::IMPORTS)?;
        copy_table(&read, &write, crate::profiles::table::SSH_HOSTS)?;
        copy_table(&read, &write, crate::profiles::table::PROFILES_BACKUP)?;
        copy_table(&read, &write, crate::profiles::table::PROXIES)?;
        copy_table(&read, &write, crate::profiles::table::LINKS)?;
        copy_table(&read, &write, crate::profiles::table::ROUTES)?;
        copy_table(&read, &write, crate::profiles::table::LINES)?;
        copy_table(&read, &write, crate::profiles::table::TREE_BACKUP)?;
        copy_table(&read, &write, compose::COMPOSE_PROJECTS)?;
        copy_table(&read, &write, api_specs::API_SPECS)?;
        copy_table(&read, &write, api_specs::API_SPEC_VERSIONS)?;
        copy_table(&read, &write, api_specs::API_SCHEMAS)?;
        copy_table(&read, &write, api_specs::API_SCHEMA_VERSIONS)?;
        copy_table(&read, &write, api_specs::API_DRIFT)?;
        copy_table(&read, &write, api_specs::API_OPENED)?;
        copy_table(&read, &write, api_mine::API_REQUESTS)?;
        copy_table(&read, &write, api_mine::API_TRASH)?;
        copy_table(&read, &write, api_mine::API_PREFS)?;
        copy_table(&read, &write, api_mine::API_USAGE)?;
        copy_table(&read, &write, api_mine::API_SAMPLES)?;
        copy_table(&read, &write, api_mine::API_HISTORY)?;
        copy_table(&read, &write, api_mine::API_HISTORY_RESPONSES)?;
        copy_table(&read, &write, api_runs::API_RUNS)?;
        copy_table(&read, &write, api_runs::API_RUN_RESULTS)?;
        copy_table(&read, &write, db_snapshots::DB_SNAPSHOTS)?;
        copy_table(&read, &write, db_snapshots::DB_SNAPSHOT_MODELS)?;
        write.commit().map_err(err)
    }
}

/// Makes the data directory (and missing parents) with mode 0700 (DOC-25 §3.6.3); an existing
/// one is left as it is, and the start checks it (`preflight`).
pub fn create_private_dir(path: &Path) -> std::io::Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt as _;
        builder.mode(0o700);
    }
    builder.create(path)
}

/// Mode 0600 on Unix. A file that already existed keeps its content but has its mode put right.
fn restrict(path: &Path, _created: bool) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt as _;
        fs::set_permissions(path, fs::Permissions::from_mode(0o600))?;
    }
    #[cfg(not(unix))]
    let _ = path;
    Ok(())
}

/// [`AccountStore`] on the server's [`Store`], each operation on the blocking pool.
#[derive(Clone)]
pub struct McAccountStore(pub Arc<Store>);

impl McAccountStore {
    fn run<'a, T: Send + 'static>(
        &'a self,
        work: impl FnOnce(&Store) -> T + Send + 'static,
    ) -> BoxFuture<'a, Result<T, StoreError>> {
        let store = Arc::clone(&self.0);
        Box::pin(async move {
            tokio::task::spawn_blocking(move || work(&store))
                .await
                .map_err(|e| err(format!("the store task failed: {e}")))
        })
    }
}

impl AccountStore for McAccountStore {
    fn create<'a>(&'a self, account: Account) -> BoxFuture<'a, Result<(), CreateError>> {
        let run = self.run(move |s| s.create_account(&account));
        Box::pin(async move { run.await.map_err(CreateError::Store)? })
    }

    fn by_username<'a>(
        &'a self,
        username: &'a str,
    ) -> BoxFuture<'a, Result<Option<Account>, StoreError>> {
        let username = username.to_owned();
        let run = self.run(move |s| s.account_by_username(&username));
        Box::pin(async move { run.await? })
    }

    fn by_id<'a>(&'a self, id: &'a str) -> BoxFuture<'a, Result<Option<Account>, StoreError>> {
        let id = id.to_owned();
        let run = self.run(move |s| s.account(&id));
        Box::pin(async move { run.await? })
    }

    fn set_password<'a>(
        &'a self,
        id: &'a str,
        hash: String,
        must_change: bool,
    ) -> BoxFuture<'a, Result<bool, StoreError>> {
        let id = id.to_owned();
        let run = self.run(move |s| {
            s.update_account(&id, |a| {
                a.password_hash = Some(hash);
                a.must_change_password = must_change;
            })
        });
        Box::pin(async move { Ok(run.await??.is_some()) })
    }

    fn set_locked_until<'a>(
        &'a self,
        id: &'a str,
        until_ms: Option<u64>,
    ) -> BoxFuture<'a, Result<(), StoreError>> {
        let id = id.to_owned();
        let run = self.run(move |s| s.update_account(&id, |a| a.locked_until_ms = until_ms));
        Box::pin(async move { run.await?.map(|_| ()) })
    }

    fn set_last_seen<'a>(
        &'a self,
        id: &'a str,
        at_ms: u64,
    ) -> BoxFuture<'a, Result<(), StoreError>> {
        let id = id.to_owned();
        let run = self.run(move |s| s.update_account(&id, |a| a.last_seen_ms = Some(at_ms)));
        Box::pin(async move { run.await?.map(|_| ()) })
    }

    fn put_setup_token<'a>(
        &'a self,
        token_hash: [u8; 32],
        account_id: &'a str,
        expires_ms: u64,
    ) -> BoxFuture<'a, Result<(), StoreError>> {
        let account = account_id.to_owned();
        let run = self.run(move |s| s.put_setup_link(token_hash, &account, expires_ms));
        Box::pin(async move { run.await? })
    }

    fn peek_setup_token<'a>(
        &'a self,
        token_hash: [u8; 32],
        now_ms: u64,
    ) -> BoxFuture<'a, Result<Option<String>, StoreError>> {
        let run = self.run(move |s| s.setup_link(token_hash, now_ms, false));
        Box::pin(async move { run.await? })
    }

    fn take_setup_token<'a>(
        &'a self,
        token_hash: [u8; 32],
        now_ms: u64,
    ) -> BoxFuture<'a, Result<Option<String>, StoreError>> {
        let run = self.run(move |s| s.setup_link(token_hash, now_ms, true));
        Box::pin(async move { run.await? })
    }

    fn set_totp<'a>(
        &'a self,
        id: &'a str,
        totp: Option<TotpRecord>,
        recovery_codes: Vec<String>,
    ) -> BoxFuture<'a, Result<(), StoreError>> {
        let id = id.to_owned();
        let run = self.run(move |s| {
            s.update_account(&id, |a| {
                a.totp = totp;
                a.recovery_codes = recovery_codes;
            })
        });
        Box::pin(async move { run.await?.map(|_| ()) })
    }

    fn advance_totp_step<'a>(
        &'a self,
        id: &'a str,
        step: u64,
    ) -> BoxFuture<'a, Result<bool, StoreError>> {
        let id = id.to_owned();
        let run = self.run(move |s| {
            s.update_account(&id, |a| match a.totp.as_mut() {
                Some(totp) if step > totp.last_step => {
                    totp.last_step = step;
                    true
                }
                _ => false,
            })
        });
        Box::pin(async move { Ok(run.await??.unwrap_or(false)) })
    }

    fn remove_recovery_code<'a>(
        &'a self,
        id: &'a str,
        hash: &'a str,
    ) -> BoxFuture<'a, Result<bool, StoreError>> {
        let id = id.to_owned();
        let hash = hash.to_owned();
        let run = self.run(move |s| {
            s.update_account(&id, |a| {
                let before = a.recovery_codes.len();
                a.recovery_codes.retain(|h| *h != hash);
                a.recovery_codes.len() < before
            })
        });
        Box::pin(async move { Ok(run.await??.unwrap_or(false)) })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A row of the profile shape owned by `owner`, for the forget tests.
    pub(super) fn owned_row(
        id: &str,
        tool: &str,
        owner: crate::profiles::table::Ownership,
    ) -> crate::profiles::table::StoredProfile {
        crate::profiles::table::StoredProfile {
            id: id.into(),
            tool: tool.into(),
            version: 1,
            name: id.into(),
            color: None,
            fields: serde_json::json!({}),
            extras: serde_json::json!({}),
            owner,
            etag: 0,
            created_at: String::new(),
            updated_at: String::new(),
            created_by: String::new(),
            updated_by: String::new(),
        }
    }

    #[test]
    fn deleting_an_account_and_the_next_start_forget_what_it_owned_alone() {
        use crate::profiles::table::{Ownership, SSH_HOSTS, put_in, record_import};
        use crate::secrets::{Owner, OwnerKind, Secret};
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let vault = Arc::clone(store.vault().unwrap());
        let personal = |user: &str| Ownership::Personal { user: user.into() };
        let set = |owner: &Owner| {
            vault
                .set(&store, owner, "password", &Secret::new("pw"), "x", 1)
                .unwrap();
        };
        store.create_account(&account("01A", "mia")).unwrap();
        store.create_account(&account("01K", "kim")).unwrap();
        // Mia, Kim, an account deleted by an older server (01G) and an OIDC user each own a
        // profile and an SSH host with secrets; the tenant owns a shared profile.
        let users = [
            "human:account:01A",
            "human:account:01K",
            "human:account:01G",
            "human:oidc:olga",
        ];
        for (i, user) in users.iter().enumerate() {
            let (p, h) = (format!("p{i}"), format!("h{i}"));
            // Mia's is a database (DOC-33): every tool's personal rows go the same way.
            let tool = if i == 0 { "db" } else { "nats" };
            store
                .put_profile(owned_row(&p, tool, personal(user)), None, |write, _| {
                    put_in(
                        write,
                        SSH_HOSTS,
                        owned_row(&h, "sshHost", personal(user)),
                        None,
                    )?;
                    record_import(write, user, "browser-1", &p)
                })
                .unwrap();
            set(&Owner::profile(&p));
            set(&Owner::ssh_host(&h));
        }
        store
            .put_profile(
                owned_row("shared", "nats", Ownership::Shared),
                None,
                |_, _| Ok(()),
            )
            .unwrap();
        set(&Owner::profile("shared"));
        // Mia's own credentials for the shared API.
        set(&Owner::new(
            OwnerKind::ApiPerson,
            "shared/human:account:01A",
        ));
        store.put_setup_link([1; 32], "01A", 99).unwrap();
        // Mia, Kim and 01G each keep their own rows on Kim's API p1 (DOC-30 OQ 88), Mia on the
        // shared one too, and each publishes a sample on p1.
        let api_rows = |user: &str, api: &str| {
            store
                .change_api_items_and_trash(api, user, |items, trash| {
                    items.insert("r".into(), b"{}".to_vec());
                    trash.insert(api_mine::trash_id(1, "t", "t"), b"{}".to_vec());
                    Ok(())
                })
                .unwrap();
            store
                .change_api_prefs(api, user, |_| Ok((Some(b"{}".to_vec()), ())))
                .unwrap();
            let id = api_mine::history_id(1, "a");
            store
                .add_api_history(api, user, &id, b"{}", Some(b"body"), 1)
                .unwrap();
            store.start_api_run(api, user, &id, b"{}", 1).unwrap();
            store
                .end_api_run(api, user, &id, b"{}", b"{}", b"{}")
                .unwrap();
            store.note_api_opened(api, user, 1).unwrap();
        };
        for user in [
            "human:account:01A",
            "human:account:01K",
            "human:account:01G",
        ] {
            api_rows(user, "p1");
            store
                .change_api_samples("p1", |samples| {
                    samples.insert(user.into(), (user.into(), b"{}".to_vec()));
                    Ok(())
                })
                .unwrap();
        }
        api_rows("human:account:01A", "shared");
        // Mia, Kim and 01G each keep a schema snapshot of the shared connection and one of Kim's;
        // Mia also of her own.
        let snapshot = |user: &str, profile: &str| {
            let row = db_snapshots::SnapshotRow {
                name: "before".into(),
                profile_id: profile.into(),
                schema: "public".into(),
                taken_at: 1,
                bytes: 2,
            };
            store
                .add_db_snapshot(user, &format!("{profile}-{user}"), &row, b"{}")
                .unwrap();
        };
        for user in [
            "human:account:01A",
            "human:account:01K",
            "human:account:01G",
        ] {
            snapshot(user, "shared");
            snapshot(user, "p1");
        }
        snapshot("human:account:01A", "p0");
        // The snapshots and models of `user`.
        let snapshots = |store: &Store, user: &str| -> (usize, usize) {
            let read = store.db.begin_read().unwrap();
            let count = |def: TableDefinition<&str, &[u8]>| {
                let table = read.open_table(def).unwrap();
                let rows = table.iter().unwrap();
                rows.filter(|r| r.as_ref().unwrap().0.value().starts_with(user))
                    .count()
            };
            (
                count(db_snapshots::DB_SNAPSHOTS),
                count(db_snapshots::DB_SNAPSHOT_MODELS),
            )
        };
        assert_eq!(snapshots(&store, "human:account:01A"), (3, 3));
        // Every key of the API client's own rows that names `user`.
        let api_keys = |store: &Store, user: &str| -> Vec<String> {
            let read = store.db.begin_read().unwrap();
            let mut out = Vec::new();
            for def in [
                api_mine::API_REQUESTS,
                api_mine::API_TRASH,
                api_mine::API_PREFS,
                api_mine::API_HISTORY,
                api_mine::API_HISTORY_RESPONSES,
                api_runs::API_RUNS,
                api_runs::API_RUN_RESULTS,
            ] {
                for row in read.open_table(def).unwrap().iter().unwrap() {
                    out.push(row.unwrap().0.value().to_owned());
                }
            }
            for def in [api_specs::API_OPENED, api_mine::API_USAGE] {
                for row in read.open_table(def).unwrap().iter().unwrap() {
                    out.push(row.unwrap().0.value().to_owned());
                }
            }
            out.retain(|k| k.contains(user));
            out
        };
        assert_eq!(api_keys(&store, "01A").len(), 2 * 8 + 1);
        assert_eq!(
            store
                .personal_profile_counts()
                .unwrap()
                .get("human:account:01A"),
            Some(&1)
        );

        let gone = store.delete_account("01A", 1).unwrap().unwrap();
        assert_eq!((gone.profiles, gone.things, gone.secrets), (1, 1, 3));
        // A setup link (the import row went with its profile), the API rows: eight per API and the
        // usage, and two snapshots (the one of her own connection went with it).
        assert_eq!(gone.rows, 1 + 2 * 8 + 1 + 2);
        assert_eq!(snapshots(&store, "human:account:01A"), (0, 0));
        assert_eq!(snapshots(&store, "human:account:01K"), (2, 2));
        assert!(api_keys(&store, "01A").is_empty());
        // Kim's rows on her API stay, and so does the sample Mia published there.
        assert_eq!(api_keys(&store, "01K").len(), 8 + 1);
        assert!(
            store
                .api_samples("p1")
                .unwrap()
                .contains_key("human:account:01A")
        );
        // A later sample on that API does not bring Mia's usage back.
        store
            .change_api_samples("p1", |samples| {
                samples.insert("k2".into(), ("human:account:01K".into(), b"{}".to_vec()));
                Ok(())
            })
            .unwrap();
        assert!(api_keys(&store, "01A").is_empty());
        let owners = |store: &Store| -> Vec<String> {
            store
                .secret_entries(None)
                .unwrap()
                .into_iter()
                .filter(|e| e.owner_kind != "account") // Kim's TOTP key
                .map(|e| e.owner_id)
                .collect()
        };
        let mut left = owners(&store);
        left.sort();
        assert_eq!(left, ["h1", "h2", "h3", "p1", "p2", "p3", "shared"]);
        assert!(store.profile("p0").unwrap().is_none());
        assert!(store.ssh_host("h0").unwrap().is_none());
        assert!(
            store
                .imported("human:account:01A", "browser-1")
                .unwrap()
                .is_none()
        );
        assert_eq!(store.setup_links().unwrap(), 0);
        assert_eq!(store.profile("shared").unwrap().unwrap().etag, 1);

        // At the next start the deleted account's leftovers go too, Kim's and the OIDC user's
        // stay; a second start finds nothing.
        let swept = store.forget_deleted_accounts(2).unwrap();
        assert_eq!(swept.len(), 1);
        assert_eq!(swept[0].0, "human:account:01G");
        assert_eq!(
            (swept[0].1.profiles, swept[0].1.things, swept[0].1.secrets),
            (1, 1, 2)
        );
        assert_eq!(swept[0].1.rows, 8 + 1 + 2);
        assert_eq!(snapshots(&store, "human:account:01G"), (0, 0));
        assert_eq!(snapshots(&store, "human:account:01K"), (2, 2));
        assert!(api_keys(&store, "01G").is_empty());
        assert_eq!(api_keys(&store, "01K").len(), 8 + 1);
        assert_eq!(store.api_samples("p1").unwrap().len(), 4);
        let mut left = owners(&store);
        left.sort();
        assert_eq!(left, ["h1", "h3", "p1", "p3", "shared"]);
        assert!(
            store
                .imported("human:account:01K", "browser-1")
                .unwrap()
                .is_some()
        );
        // A kept copy that no longer reads does not stop the start.
        {
            let write = store.db.begin_write().unwrap();
            write
                .open_table(crate::profiles::table::PROFILES_BACKUP)
                .unwrap()
                .insert("old", b"{\"owner\":{\"kind\":\"gone\"}}".as_slice())
                .unwrap();
            write.commit().unwrap();
        }
        assert!(store.forget_deleted_accounts(3).unwrap().is_empty());
    }

    #[test]
    fn a_totp_key_is_a_stored_secret_not_part_of_the_row() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store.create_account(&account("01A", "mia")).unwrap();
        let row = {
            let read = store.db.begin_read().unwrap();
            let accounts = read.open_table(ACCOUNTS).unwrap();
            String::from_utf8(accounts.get("01A").unwrap().unwrap().value().to_vec()).unwrap()
        };
        assert!(!row.contains("\"key\""), "{row}");
        let owner = totp_owner("01A");
        let entry = store.secret_entry(&owner, TOTP_FIELD).unwrap().unwrap();
        assert_eq!((entry.version, entry.size), (1, 3));
        assert_eq!(
            store
                .account("01A")
                .unwrap()
                .unwrap()
                .totp
                .unwrap()
                .key
                .to_vec(),
            [1, 2, 0xff]
        );
        // A sign-in moves last_step: the key does not get a new version.
        store
            .update_account("01A", |a| a.totp.as_mut().unwrap().last_step = 99)
            .unwrap();
        assert_eq!(
            store
                .secret_entry(&owner, TOTP_FIELD)
                .unwrap()
                .unwrap()
                .version,
            1
        );
        // A new key does.
        store
            .update_account("01A", |a| {
                a.totp.as_mut().unwrap().key = Zeroizing::new(vec![9])
            })
            .unwrap();
        assert_eq!(
            store
                .secret_entry(&owner, TOTP_FIELD)
                .unwrap()
                .unwrap()
                .version,
            2
        );
        // Removing TOTP, or the account, removes the entry.
        store.update_account("01A", |a| a.totp = None).unwrap();
        assert!(store.secret_entry(&owner, TOTP_FIELD).unwrap().is_none());
        store
            .update_account("01A", |a| {
                a.totp = Some(TotpRecord {
                    key: Zeroizing::new(vec![4]),
                    last_step: 0,
                    enrolled_ms: 0,
                })
            })
            .unwrap();
        assert!(store.delete_account("01A", 1).unwrap().is_some());
        assert!(store.secret_entry(&owner, TOTP_FIELD).unwrap().is_none());
        // Without the keys an account with TOTP cannot be read.
        store.create_account(&account("01B", "noor")).unwrap();
        drop(store);
        let bare = Store::open(dir.path()).unwrap();
        let e = bare.account("01B").unwrap_err();
        assert!(e.0.contains("secret keys are not loaded"), "{e}");
        assert!(bare.account_by_username("nobody").unwrap().is_none());
    }

    #[test]
    fn keys_of_rows_written_before_the_move_are_migrated() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        // A row as TSK-142 wrote it: the key in hex inside the row.
        let mut legacy = AccountRow::from_account(&account("01A", "mia"));
        legacy.totp.as_mut().unwrap().key = Some(hex(&[1, 2, 0xff]));
        {
            let write = store.db.begin_write().unwrap();
            write
                .open_table(ACCOUNTS)
                .unwrap()
                .insert("01A", serde_json::to_vec(&legacy).unwrap().as_slice())
                .unwrap();
            write
                .open_table(USERNAMES)
                .unwrap()
                .insert("mia", "01A")
                .unwrap();
            write.commit().unwrap();
        }
        assert_eq!(
            store
                .account("01A")
                .unwrap()
                .unwrap()
                .totp
                .unwrap()
                .key
                .to_vec(),
            [1, 2, 0xff]
        );
        assert_eq!(store.migrate_totp_keys().unwrap(), 1);
        assert_eq!(store.migrate_totp_keys().unwrap(), 0);
        assert!(
            store
                .secret_entry(&totp_owner("01A"), TOTP_FIELD)
                .unwrap()
                .is_some()
        );
        assert_eq!(
            store
                .account("01A")
                .unwrap()
                .unwrap()
                .totp
                .unwrap()
                .key
                .to_vec(),
            [1, 2, 0xff]
        );
    }

    fn account(id: &str, username: &str) -> Account {
        Account {
            id: id.into(),
            username: username.into(),
            display_name: username.into(),
            password_hash: Some("$argon2id$v=19$m=8,t=1,p=1$c2FsdHNhbHQ$aGFzaA".into()),
            must_change_password: true,
            created_by: CreatedBy::Administrator("human:account:01A".into()),
            created_ms: 1,
            last_seen_ms: None,
            disabled: false,
            locked_until_ms: None,
            totp: Some(TotpRecord {
                key: Zeroizing::new(vec![1, 2, 0xff]),
                last_step: 7,
                enrolled_ms: 2,
            }),
            recovery_codes: vec!["$argon2id$x".into()],
        }
    }

    #[test]
    fn accounts_round_trip_and_names_stay_unique() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let a = account("01A", "alice");
        store.create_account(&a).unwrap();
        assert_eq!(store.account("01A").unwrap(), Some(a.clone()));
        assert_eq!(store.account_by_username("alice").unwrap(), Some(a.clone()));
        assert_eq!(
            store.create_account(&account("01B", "alice")),
            Err(CreateError::UsernameTaken)
        );
        assert_eq!(
            store.create_account(&account("01A", "bob")),
            Err(CreateError::UsernameTaken)
        );
        let changed = store
            .update_account("01A", |a| {
                a.disabled = true;
                a.username = "mallory".into();
            })
            .unwrap();
        assert_eq!(changed, Some(()));
        let back = store.account("01A").unwrap().unwrap();
        assert!(back.disabled);
        assert_eq!(
            back.username, "alice",
            "the name cannot change through an update"
        );
        assert_eq!(store.update_account("nope", |_| ()).unwrap(), None);
        assert_eq!(store.accounts().unwrap().len(), 1);
    }

    #[test]
    fn the_file_is_private_reopens_and_is_locked_while_open() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store.create_account(&account("01A", "alice")).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(store.path()).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        drop(store);
        let store = Store::open_for_tests(dir.path());
        assert!(store.account("01A").unwrap().is_some());
        // A second process (here: a second open) is refused while it is open.
        assert!(matches!(Store::open(dir.path()), Err(OpenError::Locked(_))));
    }

    #[test]
    fn roles_assignments_groups_and_users_make_the_policy() {
        use crate::authz::policy::Policy;
        use security_types::{Scope, ScopeEntry};
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        // OIDC users: made at the first sign-in, kept disabled, updated after.
        let u = store
            .record_oidc_user(
                "human:oidc:bob",
                "bob",
                "Bob",
                Some("b@x"),
                &["ops".into()],
                10,
            )
            .unwrap();
        assert_eq!(
            (u.first_seen_ms, u.last_seen_ms, u.disabled),
            (10, 10, false)
        );
        store
            .update_oidc_user("human:oidc:bob", |u| u.disabled = true)
            .unwrap()
            .unwrap();
        let u = store
            .record_oidc_user("human:oidc:bob", "bob", "Robert", None, &[], 20)
            .unwrap();
        assert_eq!(
            (u.first_seen_ms, u.last_seen_ms, u.disabled),
            (10, 20, true)
        );
        assert_eq!(u.display_name, "Robert");
        assert_eq!(store.oidc_users().unwrap().len(), 1);
        assert!(
            store
                .update_oidc_user("human:oidc:none", |_| ())
                .unwrap()
                .is_none()
        );
        // A disabled account counts too.
        let mut a = account("01A", "alice");
        a.disabled = true;
        store.create_account(&a).unwrap();

        store
            .put_role(&CustomRole {
                id: "deployer".into(),
                name: "Deployer".into(),
                description: "d".into(),
                permissions: ["temporal.write".to_owned()].into(),
            })
            .unwrap();
        let scoped = Scope::only(vec!["profile:P/ns:a".parse::<ScopeEntry>().unwrap()]);
        store
            .set_assignments(
                "human:account:01B",
                &[Assignment {
                    role: "deployer".into(),
                    scope: scoped.clone(),
                }],
            )
            .unwrap();
        let mapping = GroupMapping {
            group: "local:team".into(),
            role: "viewer".into(),
            scope: Scope::everywhere(),
        };
        assert_eq!(
            store
                .set_mappings(0, std::slice::from_ref(&mapping))
                .unwrap(),
            Some(1)
        );
        assert_eq!(store.set_mappings(0, &[]).unwrap(), None, "a stale etag");
        assert_eq!(
            store.mappings().unwrap().mappings,
            std::slice::from_ref(&mapping)
        );
        store
            .create_group(
                "local:team",
                &GroupRecord {
                    members: ["human:account:01B".to_owned()].into(),
                    ..GroupRecord::default()
                },
                5,
            )
            .unwrap();

        let parts = store.policy_parts().unwrap();
        assert_eq!(parts.custom_roles.len(), 1);
        assert_eq!(parts.direct["human:account:01B"][0].scope, scoped);
        assert_eq!(parts.mappings, std::slice::from_ref(&mapping));
        assert!(parts.local_groups["team"].contains("human:account:01B"));
        assert_eq!(
            parts.disabled,
            ["human:oidc:bob".to_owned(), "human:account:01A".to_owned()].into()
        );
        let policy = Policy::new(parts);
        assert_eq!(
            policy.role_ids("human:account:01B", &[]),
            ["deployer", "viewer"]
        );

        // Removing is durable across a reopen.
        store.set_assignments("human:account:01B", &[]).unwrap();
        assert!(store.delete_role("deployer").unwrap());
        assert!(!store.delete_role("deployer").unwrap());
        assert_eq!(store.delete_group("local:team", 6).unwrap(), [mapping]);
        drop(store);
        let store = Store::open_for_tests(dir.path());
        let parts = store.policy_parts().unwrap();
        assert!(parts.custom_roles.is_empty() && parts.direct.is_empty());
        assert!(parts.local_groups.is_empty());
    }

    #[tokio::test]
    async fn the_account_store_contract() {
        let dir = tempfile::tempdir().unwrap();
        let store = McAccountStore(Arc::new(Store::open_for_tests(dir.path())));
        store.create(account("01A", "alice")).await.unwrap();
        assert!(store.by_username("alice").await.unwrap().is_some());
        assert!(store.by_username("bob").await.unwrap().is_none());
        assert!(
            store
                .set_password("01A", "$argon2id$new".into(), false)
                .await
                .unwrap()
        );
        assert!(!store.set_password("nope", "x".into(), false).await.unwrap());
        let a = store.by_id("01A").await.unwrap().unwrap();
        assert_eq!(a.password_hash.as_deref(), Some("$argon2id$new"));
        assert!(!a.must_change_password);

        // A step works once; an older one never.
        assert!(store.advance_totp_step("01A", 8).await.unwrap());
        assert!(!store.advance_totp_step("01A", 8).await.unwrap());
        assert!(!store.advance_totp_step("01A", 3).await.unwrap());
        assert!(
            store
                .remove_recovery_code("01A", "$argon2id$x")
                .await
                .unwrap()
        );
        assert!(
            !store
                .remove_recovery_code("01A", "$argon2id$x")
                .await
                .unwrap()
        );
        store.set_totp("01A", None, vec![]).await.unwrap();
        assert!(!store.advance_totp_step("01A", 9).await.unwrap());

        store.put_setup_token([1; 32], "01A", 100).await.unwrap();
        store.put_setup_token([2; 32], "01A", 100).await.unwrap();
        assert_eq!(
            store.0.setup_links().unwrap(),
            1,
            "a new link replaces the old"
        );
        assert_eq!(
            store
                .peek_setup_token([2; 32], 99)
                .await
                .unwrap()
                .as_deref(),
            Some("01A")
        );
        assert_eq!(store.peek_setup_token([2; 32], 100).await.unwrap(), None);
        assert_eq!(
            store
                .take_setup_token([2; 32], 50)
                .await
                .unwrap()
                .as_deref(),
            Some("01A")
        );
        assert_eq!(store.take_setup_token([2; 32], 50).await.unwrap(), None);
    }

    #[test]
    fn a_language_is_kept_per_person_and_an_empty_record_is_removed() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        assert_eq!(store.preferences("human:oidc:mia").unwrap(), None);
        store.set_locale("human:oidc:mia", Some("vi")).unwrap();
        store.set_locale("human:oidc:bob", Some("en")).unwrap();
        assert_eq!(
            store.preferences("human:oidc:mia").unwrap(),
            Some(Preferences {
                locale: Some("vi".into()),
                ..Preferences::default()
            })
        );
        assert_eq!(
            store.preferences("human:oidc:bob").unwrap().unwrap().locale,
            Some("en".into())
        );
        // Clearing removes the row rather than keeping an empty one.
        store.set_locale("human:oidc:mia", None).unwrap();
        assert_eq!(store.preferences("human:oidc:mia").unwrap(), None);
        let rows = {
            let read = store.db.begin_read().unwrap();
            read.open_table(PREFERENCES).unwrap().len().unwrap()
        };
        assert_eq!(rows, 1, "only bob's row is left");
        // A record written by a later version, with a field this one does not know, still reads.
        {
            let write = store.db.begin_write().unwrap();
            write
                .open_table(PREFERENCES)
                .unwrap()
                .insert("human:oidc:new", br#"{"locale":"en","later":1}"#.as_slice())
                .unwrap();
            write.commit().unwrap();
        }
        assert_eq!(
            store.preferences("human:oidc:new").unwrap().unwrap().locale,
            Some("en".into())
        );
    }

    #[test]
    fn folders_and_the_language_change_apart_and_keep_the_row_alive() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        let folder = Folder {
            name: "On call".into(),
            tool: "nats".into(),
            section: "personal".into(),
            profiles: vec!["01P".into()],
        };
        store.set_locale("human:oidc:mia", Some("vi")).unwrap();
        store
            .update_preferences("human:oidc:mia", |p| p.folders = vec![folder.clone()])
            .unwrap();
        // Clearing the language keeps the folders, and the row with them.
        store.set_locale("human:oidc:mia", None).unwrap();
        let prefs = store.preferences("human:oidc:mia").unwrap().unwrap();
        assert_eq!((prefs.locale, prefs.folders), (None, vec![folder]));
        store
            .update_preferences("human:oidc:mia", |p| p.folders.clear())
            .unwrap();
        assert_eq!(store.preferences("human:oidc:mia").unwrap(), None);
    }

    #[test]
    fn deleting_an_account_removes_its_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let store = Store::open_for_tests(dir.path());
        store.create_account(&account("01A", "mia")).unwrap();
        store.set_locale("human:account:01A", Some("vi")).unwrap();
        store.set_locale("human:account:01B", Some("en")).unwrap();
        assert!(store.delete_account("01A", 1).unwrap().is_some());
        assert_eq!(store.preferences("human:account:01A").unwrap(), None);
        assert!(store.preferences("human:account:01B").unwrap().is_some());
    }

    /// Sets the version of a closed store and removes `drop_tables`, as an older or newer
    /// release would have left it.
    fn rewrite_version(data: &Path, version: &str, drop_tables: &[&str]) {
        let db = redb::Database::create(store_path(data)).unwrap();
        let write = db.begin_write().unwrap();
        write
            .open_table(META)
            .unwrap()
            .insert("schema", version)
            .unwrap();
        for table in drop_tables {
            let table: TableDefinition<&str, &[u8]> = TableDefinition::new(table);
            assert!(write.delete_table(table).unwrap());
        }
        write.commit().unwrap();
    }

    fn version_and_tables(file: &Path) -> (String, Vec<String>) {
        use redb::TableHandle as _;
        let db = redb::Database::open(file).unwrap();
        let read = db.begin_read().unwrap();
        let version = read
            .open_table(META)
            .unwrap()
            .get("schema")
            .unwrap()
            .unwrap()
            .value()
            .to_owned();
        let mut tables: Vec<String> = read
            .list_tables()
            .unwrap()
            .map(|t| t.name().to_owned())
            .collect();
        tables.sort();
        (version, tables)
    }

    #[test]
    fn a_store_of_0_1_x_is_copied_then_upgraded() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let store = Store::open_for_tests(data);
        store.create_account(&account("01A", "alice")).unwrap();
        drop(store);
        rewrite_version(data, "1", &["api_usage", "workspaces"]);
        let (_, old_tables) = version_and_tables(&store_path(data));
        // A copy of another version goes once the new one is kept; other files stay.
        fs::write(data.join("store-v0.redb"), b"older").unwrap();
        fs::write(data.join("store-vx.redb"), b"not a copy").unwrap();

        let store = Store::open_for_tests(data);
        let copy = data.join("store-v1.redb");
        assert_eq!(store.kept_copy(), Some(copy.as_path()));
        assert!(store.account("01A").unwrap().is_some());
        drop(store);
        let (version, tables) = version_and_tables(&store_path(data));
        assert_eq!(version, SCHEMA_VERSION);
        assert!(tables.contains(&"api_usage".to_owned()), "{tables:?}");
        // The copy is the store as 0.1.x left it.
        assert_eq!(version_and_tables(&copy), ("1".to_owned(), old_tables));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&copy).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
        assert!(!data.join("store-v0.redb").exists());
        assert!(data.join("store-vx.redb").exists());
        assert!(!data.join("store-v1.redb.tmp").exists());

        // The next open has nothing to upgrade and keeps the copy as it is.
        let store = Store::open_for_tests(data);
        assert_eq!(store.kept_copy(), None);
        assert_eq!(version_and_tables(&copy).0, "1");
    }

    #[test]
    fn a_store_of_0_1_4_is_copied_and_gets_the_snapshot_tables() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        let store = Store::open_for_tests(data);
        store.create_account(&account("01A", "alice")).unwrap();
        drop(store);
        let new = ["db_snapshots", "db_snapshot_models"];
        rewrite_version(data, "2", &new);
        let (_, old_tables) = version_and_tables(&store_path(data));
        assert!(new.iter().all(|t| !old_tables.contains(&(*t).to_owned())));

        let store = Store::open_for_tests(data);
        assert_eq!(
            store.kept_copy(),
            Some(data.join("store-v2.redb").as_path())
        );
        assert!(store.account("01A").unwrap().is_some());
        assert!(store.db_snapshots("human:account:01A").unwrap().is_empty());
        drop(store);
        assert_eq!(version_and_tables(&store_path(data)).0, SCHEMA_VERSION);
    }

    #[test]
    fn no_room_for_the_copy_refuses_the_upgrade_and_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        drop(Store::open(data).unwrap());
        rewrite_version(data, "1", &["api_usage"]);
        let before = version_and_tables(&store_path(data));

        let e = Store::open_with(data, &|_| Ok(1024)).unwrap_err();
        let message = e.to_string();
        assert!(matches!(e, OpenError::Other { .. }), "{message}");
        assert!(
            message.contains("store version 1 to 6") && message.contains("Free some space"),
            "{message}"
        );
        assert_eq!(version_and_tables(&store_path(data)), before);
        let left: Vec<_> = fs::read_dir(data)
            .unwrap()
            .map(|e| e.unwrap().file_name())
            .collect();
        assert_eq!(left, [std::ffi::OsString::from(STORE_FILE)]);

        // With room, the same store upgrades.
        let store = Store::open(data).unwrap();
        assert!(store.kept_copy().is_some());
    }

    #[test]
    fn a_newer_store_is_refused_with_both_versions_and_the_way_back() {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path();
        drop(Store::open(data).unwrap());
        rewrite_version(data, "7", &["api_usage"]);
        let before = version_and_tables(&store_path(data));

        let e = Store::open(data).unwrap_err();
        let message = e.to_string();
        assert!(
            matches!(e, OpenError::Schema { copy: None, .. }),
            "{message}"
        );
        assert!(
            message.contains("is store version 7, written by a newer release")
                && message.contains("reads store version 6 and older")
                && message.contains("restore a backup made by this release"),
            "{message}"
        );
        assert_eq!(version_and_tables(&store_path(data)), before);

        // With the copy of an upgrade beside it, the way back is that copy.
        fs::write(data.join("store-v6.redb"), b"").unwrap();
        let message = Store::open(data).unwrap_err().to_string();
        assert!(
            message.contains("store-v6.redb in place of store.redb")
                && message.contains("Every change made since the upgrade is lost"),
            "{message}"
        );

        rewrite_version(data, "2-beta", &[]);
        let message = Store::open(data).unwrap_err().to_string();
        assert!(
            message.contains("store version \"2-beta\" is not one"),
            "{message}"
        );
        assert_eq!(version_and_tables(&store_path(data)).0, "2-beta");
    }

    /// The tables of the current store version. When this fails, the store's tables changed:
    /// an older server would open the store without a word and misread it.
    #[test]
    fn a_change_to_the_tables_raises_the_store_version() {
        const VERSION: &str = "6";
        const TABLES: [&str; 39] = [
            "meta",
            "accounts",
            "usernames",
            "setup_links",
            "users",
            "roles",
            "assignments",
            "group_roles",
            "groups",
            "workspaces",
            "preferences",
            "secrets",
            "profiles",
            "imports",
            "ssh_hosts",
            "profiles_backup",
            "proxies",
            "links",
            "routes",
            "lines",
            "tree_backup",
            "compose_projects",
            "api_specs",
            "api_spec_versions",
            "api_schemas",
            "api_schema_versions",
            "api_drift",
            "api_opened",
            "api_requests",
            "api_trash",
            "api_prefs",
            "api_usage",
            "api_samples",
            "api_history",
            "api_history_responses",
            "api_runs",
            "api_run_results",
            "db_snapshots",
            "db_snapshot_models",
        ];
        let sorted = |tables: &[&'static str]| {
            let mut tables = tables.to_vec();
            tables.sort_unstable();
            tables
        };
        if SCHEMA_VERSION == VERSION {
            assert_eq!(
                sorted(&Store::TABLES),
                sorted(&TABLES),
                "the store's tables changed but SCHEMA_VERSION did not: raise SCHEMA_VERSION in \
                 store.rs, add the step from the old version in Store::migrate (nothing to do \
                 when only new tables are made), and record the new version and its tables here"
            );
        } else {
            panic!(
                "SCHEMA_VERSION is {SCHEMA_VERSION}: record it and Store::TABLES in this test \
                 (and check that Store::migrate has the step to it)"
            );
        }
    }
}
