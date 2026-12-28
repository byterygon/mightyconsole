//! What a deleted built-in account takes with it (DOC-25 §3.2.6, `admin.users.delete` in §3.3.7):
//! its personal profiles and their secrets, and the rest of what it owned alone: personal SSH
//! hosts, proxies, links, routes and lines with their secrets, its import rows, the copies a
//! migration kept of its rows, its setup links, its own credentials for every API, and its rows
//! of the API client on APIs it did not own (DOC-30 OQ 88): requests, settings, history, kept
//! responses, usage and last-opened times. The samples it published stay: they are the API's. Its
//! schema snapshots go, whoever owns their connection (DOC-33 Open question 10).
//!
//! A personal profile goes as `profiles.delete` takes one (`connection_gone_in`), whatever
//! its tool, so a tool's own rows of a connection go with it once that function names them.

use redb::{ReadableTable as _, ReadableTableMetadata as _, TableHandle as _};
use serde::Deserialize;

use super::table::{
    IMPORTS, LINES, LINKS, Ownership, PROFILES, PROFILES_BACKUP, PROXIES, ROUTES, SSH_HOSTS,
    TREE_BACKUP, Table, WriteError, delete_in,
};
use crate::secrets::{Owner as SecretOwner, OwnerKind};

/// What an account delete, or the start's sweep, removed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Forgotten {
    /// Personal profiles.
    pub profiles: usize,
    /// Personal SSH hosts, proxies, links and routes (the lines into them go too, uncounted).
    pub things: usize,
    /// Secrets, of every kind.
    pub secrets: usize,
    /// Import rows, kept copies, setup links, rows of the API client and schema snapshots.
    pub rows: usize,
}

impl Forgotten {
    pub fn add(&mut self, other: &Forgotten) {
        self.profiles += other.profiles;
        self.things += other.things;
        self.secrets += other.secrets;
        self.rows += other.rows;
    }
}

/// The tables of personal rows after [`PROFILES`], with the kind of their secrets' owner (a line's
/// secrets are by its key, which is its row's id).
const THINGS: [(Table, OwnerKind); 5] = [
    (SSH_HOSTS, OwnerKind::SshHost),
    (PROXIES, OwnerKind::Proxy),
    (LINKS, OwnerKind::Link),
    (ROUTES, OwnerKind::Route),
    (LINES, OwnerKind::Line),
];

/// The copies a migration kept: an old one that does not read never stops the start.
const KEPT: [Table; 2] = [PROFILES_BACKUP, TREE_BACKUP];

fn store_err(e: impl std::fmt::Display) -> WriteError {
    WriteError::Store(e.to_string())
}

/// Every row of `def` with its owner, as `write` sees it; reads only each row's owner. A kept
/// copy ([`KEPT`]) that does not read is left out; any other row that does not read is an error.
fn owners_of(
    write: &redb::WriteTransaction,
    def: Table,
) -> Result<Vec<(String, Ownership)>, WriteError> {
    #[derive(Deserialize)]
    struct Owned {
        owner: Ownership,
    }
    let kept = KEPT.iter().any(|t| t.name() == def.name());
    let table = write.open_table(def).map_err(store_err)?;
    let mut out = Vec::new();
    for row in table.iter().map_err(store_err)? {
        let (key, value) = row.map_err(store_err)?;
        match serde_json::from_slice::<Owned>(value.value()) {
            Ok(owned) => out.push((key.value().to_owned(), owned.owner)),
            Err(_) if kept => {}
            Err(e) => return Err(store_err(format!("a row does not read: {e}"))),
        }
    }
    Ok(out)
}

/// The keys of `def` whose row is `user`'s personal one.
fn personal_keys(
    write: &redb::WriteTransaction,
    def: Table,
    user: &str,
) -> Result<Vec<String>, WriteError> {
    Ok(owners_of(write, def)?
        .into_iter()
        .filter(|(_, owner)| matches!(owner, Ownership::Personal { user: u } if u == user))
        .map(|(key, _)| key)
        .collect())
}

/// The user of an `apiPerson` secret's owner id, `<profile>/<user>` (a profile id holds no `/`, an
/// OIDC subject may).
fn api_person(id: &str) -> Option<&str> {
    id.split_once('/').map(|(_, user)| user)
}

/// Removes everything `user` (a principal id) owned alone, in `write`: see the module.
pub(crate) fn forget_person_in(
    write: &redb::WriteTransaction,
    user: &str,
    now: u64,
) -> Result<Forgotten, WriteError> {
    let secret_count = || -> Result<usize, WriteError> {
        let (secrets, _) = crate::secrets::table::open_tables(write)?;
        Ok(secrets.len().map_err(store_err)? as usize)
    };
    let secrets_before = secret_count()?;
    let mut out = Forgotten::default();
    for id in personal_keys(write, PROFILES, user)? {
        super::connection_gone_in(write, &id, now)?;
        delete_in(write, PROFILES, &SecretOwner::profile(id.as_str()))?;
        out.profiles += 1;
    }
    for (def, kind) in THINGS {
        for id in personal_keys(write, def, user)? {
            let gone = delete_in(write, def, &SecretOwner::new(kind, id))?.is_some();
            if gone && kind != OwnerKind::Line {
                out.things += 1;
            }
        }
    }
    for def in KEPT {
        let keys = personal_keys(write, def, user)?;
        let mut table = write.open_table(def).map_err(store_err)?;
        for key in keys {
            table.remove(key.as_str()).map_err(store_err)?;
            out.rows += 1;
        }
    }
    {
        let prefix = format!("{user}\u{1f}");
        let mut imports = write.open_table(IMPORTS).map_err(store_err)?;
        let keys: Vec<String> = imports
            .range(prefix.as_str()..)
            .map_err(store_err)?
            .filter_map(Result::ok)
            .map(|(k, _)| k.value().to_owned())
            .take_while(|k| k.starts_with(&prefix))
            .collect();
        for key in keys {
            imports.remove(key.as_str()).map_err(store_err)?;
            out.rows += 1;
        }
    }
    // Their own credentials for any API, keyed `<profile>/<user>` (DOC-30 §3.8.4).
    let people = {
        let (secrets, _) = crate::secrets::table::open_tables(write)?;
        crate::secrets::table::owners_in(&secrets, OwnerKind::ApiPerson, "")?
    };
    for id in people {
        if api_person(&id) == Some(user) {
            let owner = SecretOwner::new(OwnerKind::ApiPerson, id);
            super::api_tool::remove_in(write, &owner, |_| true)?;
        }
    }
    super::api_tool::remove_in(
        write,
        &SecretOwner::new(OwnerKind::VaultPerson, user),
        |_| true,
    )?;
    if let Some(account) = ambidex_axum::accounts::account_id_of(user) {
        out.rows +=
            crate::store::forget_setup_links_in(write, account).map_err(|e| store_err(e.0))?;
    }
    out.rows +=
        crate::store::api_mine::forget_person_in(write, user).map_err(|e| store_err(e.0))?;
    out.rows +=
        crate::store::db_snapshots::forget_person_in(write, user).map_err(|e| store_err(e.0))?;
    out.secrets = secrets_before.saturating_sub(secret_count()?);
    Ok(out)
}

/// The account principals that own something [`forget_person_in`] removes, as `write` sees it.
pub(crate) fn owners_in(
    write: &redb::WriteTransaction,
) -> Result<std::collections::BTreeSet<String>, WriteError> {
    let mut out = std::collections::BTreeSet::new();
    let things = THINGS.map(|(def, _)| def);
    for def in [PROFILES].into_iter().chain(KEPT).chain(things) {
        for (_, owner) in owners_of(write, def)? {
            if let Ownership::Personal { user } = owner {
                out.insert(user);
            }
        }
    }
    let imports = write.open_table(IMPORTS).map_err(store_err)?;
    for row in imports.iter().map_err(store_err)? {
        let (key, _) = row.map_err(store_err)?;
        if let Some((user, _)) = key.value().split_once('\u{1f}') {
            out.insert(user.to_owned());
        }
    }
    let (secrets, _) = crate::secrets::table::open_tables(write)?;
    for id in crate::secrets::table::owners_in(&secrets, OwnerKind::ApiPerson, "")? {
        if let Some(user) = api_person(&id) {
            out.insert(user.to_owned());
        }
    }
    out.extend(crate::secrets::table::owners_in(
        &secrets,
        OwnerKind::VaultPerson,
        "",
    )?);
    out.extend(crate::store::api_mine::people_in(write).map_err(|e| store_err(e.0))?);
    out.extend(crate::store::db_snapshots::people_in(write).map_err(|e| store_err(e.0))?);
    out.retain(|user| ambidex_axum::accounts::account_id_of(user).is_some());
    Ok(out)
}
