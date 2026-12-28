//! Logins to the vaults (DOC-40 §5): each person's own, and the one an API's editors store with the
//! API. Write-only like every secret, and tied to the vault's address: at another one a login is not
//! used, and it is removed at the next start.

use std::collections::BTreeMap;
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::{
    Login, Reader, Reference, StoredLogin, VaultError, VaultSettings, Vaults, is_vault_name,
};
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult};
use crate::secrets::{Owner, OwnerKind, Secret, SecretError};
use crate::store::Store;

const TOOL: &str = "vaults";
/// One token or id, in bytes.
const MAX_PART: usize = 8 * 1024;
/// An API's login among the profile's secrets: `vaults.<name>`.
const FIELD: &str = "vaults.";
const PARTS: [&str; 3] = ["token", "roleId", "secretId"];

/// `Login` from its parts: a token, or both ids of an AppRole.
fn login_of(mut part: impl FnMut(&str) -> Option<String>) -> Result<Option<Login>, String> {
    let mut given = |name: &str| {
        part(name)
            .map(|v| v.trim().to_owned())
            .filter(|v| !v.is_empty())
    };
    let login = match (given("token"), given("roleId"), given("secretId")) {
        (None, None, None) => return Ok(None),
        (Some(token), None, None) => Login::Token { token },
        (None, Some(role_id), Some(secret_id)) => Login::AppRole { role_id, secret_id },
        _ => return Err("a token, or a role id with its secret id".into()),
    };
    let parts = match &login {
        Login::Token { token } => [token.as_str(), ""],
        Login::AppRole { role_id, secret_id } => [role_id.as_str(), secret_id.as_str()],
    };
    if parts
        .iter()
        .any(|p| p.len() > MAX_PART || p.chars().any(char::is_control))
    {
        return Err("at most 8 KiB, in one line".into());
    }
    Ok(Some(login))
}

fn sealed(vault: &VaultSettings, login: Login) -> String {
    let stored = StoredLogin {
        address: vault.address.to_string(),
        login,
    };
    serde_json::to_string(&stored).expect("a login is JSON")
}

/// The vault an API's secret `field` is the login of.
pub fn vault_of(field: &str) -> Option<&str> {
    field.strip_prefix(FIELD).filter(|name| is_vault_name(name))
}

/// Whether `value` is a login as it is kept.
pub fn is_kept(value: &str) -> bool {
    serde_json::from_str::<StoredLogin>(value).is_ok()
}

/// Turns the parts of an API's logins among the secrets of a save (`vaults.<name>.token`,
/// `.roleId`, `.secretId`) into what is kept; the field at fault and why.
pub fn open(
    vaults: &Vaults,
    secrets: &mut BTreeMap<String, String>,
) -> Result<(), (String, String)> {
    let names: std::collections::BTreeSet<String> = secrets
        .keys()
        .filter_map(|f| f.strip_prefix(FIELD)?.rsplit_once('.'))
        .filter(|(_, part)| PARTS.contains(part))
        .map(|(name, _)| name.to_owned())
        .collect();
    for name in names {
        let field = format!("{FIELD}{name}");
        let login = login_of(|part| secrets.remove(&format!("{field}.{part}")))
            .map_err(|why| (field.clone(), why))?;
        let Some(vault) = vaults.get(&name) else {
            return Err((field, format!("this server has no vault {name:?}")));
        };
        if let Some(login) = login {
            secrets.insert(field, sealed(vault, login));
        }
    }
    Ok(())
}

fn owner(user: &str) -> Owner {
    Owner::new(OwnerKind::VaultPerson, user)
}

fn remote(e: impl std::fmt::Display) -> ToolError {
    ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string())
}

/// The login `reader` has for `vault`, if it was stored for its address.
pub fn stored(
    store: &Store,
    vault: &VaultSettings,
    reader: &Reader,
) -> Result<Option<Login>, ToolError> {
    let (owner, field) = match reader {
        Reader::Person(user) => (owner(user), vault.name.clone()),
        Reader::Api(profile) => (Owner::profile(profile), format!("{FIELD}{}", vault.name)),
    };
    let held = store
        .vault()
        .map_err(|e| remote(e.0))?
        .get(store, &owner, &field)
        .map_err(remote)?;
    let read = held
        .as_ref()
        .and_then(|h| h.as_str())
        .and_then(|t| serde_json::from_str::<StoredLogin>(t).ok());
    Ok(read
        .filter(|s| s.address == vault.address.as_str())
        .map(|s| s.login))
}

/// Removes, at start, the logins stored for another address than their vault has now; how many.
/// One of a vault that is not configured any more is kept and used by nothing.
pub fn remove_moved(store: &Store, vaults: &Vaults) -> Result<usize, SecretError> {
    let mut removed = 0;
    for entry in store.secret_entries(None)? {
        let owner = entry.owner();
        let name = match owner.kind {
            OwnerKind::VaultPerson => Some(entry.field.as_str()),
            OwnerKind::Profile => vault_of(&entry.field),
            _ => None,
        };
        let Some(vault) = name.and_then(|n| vaults.get(n)) else {
            continue;
        };
        let keys = store.vault().map_err(|e| SecretError::Store(e.0))?;
        let held = keys.get(store, &owner, &entry.field)?;
        let same = held
            .as_ref()
            .and_then(|h| h.as_str())
            .and_then(|t| serde_json::from_str::<StoredLogin>(t).ok())
            .is_some_and(|s| s.address == vault.address.as_str());
        if !same && store.remove_secret(&owner, &entry.field)? {
            removed += 1;
        }
    }
    Ok(removed)
}

/// The login `reader` has for the vault of `at`, or why there is none to read with.
pub async fn login_for(hub: &Hub, reader: &Reader, at: &Reference) -> Result<Login, ToolError> {
    let refused = |why: String| ToolError::invalid(TOOL, "vaults", why);
    // Who can set it: the person, or the API's editors.
    let field = match reader {
        Reader::Person(_) => "vaults.noLogin",
        Reader::Api(_) => "vaults.noApiLogin",
    };
    let no_login = |why: String| ToolError::invalid(TOOL, field, why).about(vec![at.vault.clone()]);
    let vault = hub.vaults().get(&at.vault).cloned().ok_or_else(|| {
        refused(format!(
            "this server has no vault {:?}, named by {at}",
            at.vault
        ))
    })?;
    let (store, who) = (store_of(hub)?, reader.clone());
    let login = crate::tools::api::blocking(move || stored(&store, &vault, &who)).await?;
    login.ok_or_else(|| {
        no_login(match reader {
            Reader::Person(_) => {
                format!(
                    "{at} is read with your own login to {}: you have none yet",
                    at.vault
                )
            }
            Reader::Api(_) => format!(
                "{at} is read with the API's login to {}: its editors have not stored one",
                at.vault
            ),
        })
    })
}

/// The call a read is for, for its audit.
pub struct Call<'a> {
    pub hub: &'a Arc<Hub>,
    pub ctx: &'a Ctx,
    pub target: &'a security_types::TargetRef,
    pub profile: &'a str,
}

/// Reads `at`, or says why not. Each time the vault is asked is audited (DOC-40 §9.3): the vault,
/// path and key, whose login, and the result; never the value.
pub async fn read(
    call: &Call<'_>,
    reader: &Reader,
    login: &Login,
    at: &Reference,
) -> Result<zeroize::Zeroizing<String>, VaultError> {
    let got = call.hub.vaults().read(reader, login, at).await;
    let error = got.as_ref().err().map(|e| e.code().to_owned());
    if !matches!(got, Ok((_, false))) {
        let whose = match reader {
            Reader::Person(_) => "mine",
            Reader::Api(_) => "api",
        };
        call.hub.audit_event(&crate::audit::Event::VaultRead {
            principal: call.ctx.principal().clone(),
            target: Some(call.target.clone()),
            parent: call.ctx.correlation_id().to_owned(),
            fields: vec![
                ("profile", call.profile.to_owned()),
                ("vault", at.vault.clone()),
                ("path", at.path.clone()),
                ("key", at.key.clone()),
                ("whose", whose.to_owned()),
            ],
            error,
        });
    }
    got.map(|(value, _)| value)
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultCheckInput {
    /// A connection of the API client: what the check is made for.
    pub conn_id: String,
    /// `vault:corp/secret/data/payments#password`.
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultCheckOutput {
    pub exists: bool,
    /// Why it cannot be read; never the value.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
    /// `unreachable`, `sealed`, `login`, `refused`, `noPath`, `noKey` or `unexpected`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub why: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultsOutput {
    /// The names of the vaults of the configuration; their addresses are the operator's.
    pub names: Vec<String>,
}

/// My login to one vault: everything but its value.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultLogin {
    pub vault: String,
    /// `token` or `appRole`.
    pub kind: String,
    /// Unix ms.
    pub set_at: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultLoginsOutput {
    pub logins: Vec<VaultLogin>,
}

/// A token, or a role id with its secret id.
#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultLoginSetInput {
    pub vault: String,
    /// Never answered.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub token: Option<String>,
    /// Never answered.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub role_id: Option<String>,
    /// Never answered.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub secret_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultNameInput {
    pub vault: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VaultLoginRemoveOutput {
    pub removed: bool,
}

fn store_of(hub: &Hub) -> Result<Arc<Store>, ToolError> {
    hub.store()
        .ok_or_else(|| remote("this server has no store"))
}

fn kind_of(login: &Login) -> &'static str {
    match login {
        Login::Token { .. } => "token",
        Login::AppRole { .. } => "appRole",
    }
}

/// `vaults.list`.
pub struct VaultsApi(pub Arc<Hub>);

#[rpc::router(namespace = "vaults")]
impl VaultsApi {
    /// The vaults a secret may be read from, by name.
    #[rpc::query(perm = "app.self", risk = Risk::Read)]
    async fn list(&self, _ctx: Ctx, _input: Empty) -> ToolResult<VaultsOutput> {
        let names = self.0.vaults().names().map(str::to_owned).collect();
        Ok(VaultsOutput { names })
    }

    /// Whether my login reads the value `reference` names. The value is not answered.
    #[rpc::mutation(perm = "api.read", risk = Risk::Read, audit = "always")]
    async fn check(&self, ctx: Ctx, input: VaultCheckInput) -> ToolResult<VaultCheckOutput> {
        let handle = crate::tools::api::conn(&self.0, &ctx, &input.conn_id)?;
        let target = self.0.handle_target(&ctx.session().id, &input.conn_id);
        let (_, target) = target.ok_or_else(|| ToolError::not_found(TOOL, "connection", "gone"))?;
        let text = input.reference.trim();
        let at = Reference::parse(text).ok_or_else(|| {
            let why = crate::tools::api::variables::not_a_reference(text);
            ToolError::invalid(TOOL, "reference", why)
        })?;
        self.0
            .spend_send(&ctx.principal().id)
            .map_err(|e| ToolError::new(ToolErrorKind::Conflict, TOOL, e))?;
        let me = Reader::Person(ctx.principal().id.clone());
        let login = login_for(&self.0, &me, &at).await?;
        let call = Call {
            hub: &self.0,
            ctx: &ctx,
            target: &target,
            profile: &handle.value.profile_id,
        };
        let problem = read(&call, &me, &login, &at).await.err();
        Ok(VaultCheckOutput {
            exists: problem.is_none(),
            why: problem.as_ref().map(|e| e.code().to_owned()),
            problem: problem.map(|e| e.message(&at)),
        })
    }

    /// Drops the values and tokens the server keeps in memory for me ("Read again now").
    #[rpc::mutation(perm = "app.self", risk = Risk::Read)]
    async fn forget(&self, ctx: Ctx, _input: Empty) -> ToolResult<Empty> {
        let me = Reader::Person(ctx.principal().id.clone());
        self.0.vaults().forget(&me);
        Ok(Empty {})
    }
}

/// `vaults.login.*`: my own logins.
pub struct VaultLoginApi(pub Arc<Hub>);

#[rpc::router(namespace = "vaults.login")]
impl VaultLoginApi {
    /// The vaults I have a login for, and which kind; never its value.
    #[rpc::query(perm = "app.self", risk = Risk::Read)]
    async fn status(&self, ctx: Ctx, _input: Empty) -> ToolResult<VaultLoginsOutput> {
        let (store, vaults) = (store_of(&self.0)?, self.0.vaults());
        let user = ctx.principal().id.clone();
        Ok(crate::tools::api::blocking(move || {
            let me = Reader::Person(user.clone());
            let keys = store.vault().map_err(|e| remote(e.0))?;
            let mut logins = Vec::new();
            for s in keys.status(&store, &owner(&user)).map_err(remote)? {
                let Some(vault) = vaults.get(&s.field) else {
                    continue;
                };
                if let Some(login) = stored(&store, vault, &me)? {
                    logins.push(VaultLogin {
                        vault: s.field,
                        kind: kind_of(&login).to_owned(),
                        set_at: s.set_at,
                    });
                }
            }
            Ok(VaultLoginsOutput { logins })
        })
        .await?)
    }

    /// Stores my login to a vault, in place of the one before, once the vault has taken it.
    #[rpc::mutation(perm = "app.self", risk = Risk::Write, redact = ["token", "roleId", "secretId"])]
    async fn set(&self, ctx: Ctx, input: VaultLoginSetInput) -> ToolResult<VaultLogin> {
        let (store, vaults) = (store_of(&self.0)?, self.0.vaults());
        let user = ctx.principal().id.clone();
        let vault = vaults.get(&input.vault).cloned().ok_or_else(|| {
            ToolError::not_found(TOOL, "vault", format!("no vault {:?}", input.vault))
        })?;
        let VaultLoginSetInput {
            token,
            role_id,
            secret_id,
            ..
        } = input;
        let login = login_of(|part| match part {
            "token" => token.clone(),
            "roleId" => role_id.clone(),
            _ => secret_id.clone(),
        });
        let login = login
            .and_then(|l| l.ok_or_else(|| "a token, or a role id with its secret id".into()))
            .map_err(|why| ToolError::invalid(TOOL, "token", why))?;
        let kind = kind_of(&login).to_owned();
        let me = Reader::Person(user.clone());
        self.0
            .spend_send(&user)
            .map_err(|e| ToolError::new(ToolErrorKind::Conflict, TOOL, e))?;
        vaults.forget(&me);
        vaults.try_login(&me, &vault, &login).await.map_err(|e| {
            let field = format!("vaults.{}", e.code());
            ToolError::invalid(TOOL, &field, e.of_login(&vault.name))
        })?;
        let kept = crate::tools::api::blocking(move || {
            let text = sealed(&vault, login);
            let now = security_types::unix_now_ms();
            store
                .vault()
                .map_err(|e| remote(e.0))?
                .set(
                    &store,
                    &owner(&user),
                    &vault.name,
                    &Secret::new(text.into_bytes()),
                    &user,
                    now,
                )
                .map_err(remote)
        })
        .await?;
        Ok(VaultLogin {
            vault: kept.field,
            kind,
            set_at: kept.set_at,
        })
    }

    /// Removes my login to a vault, also one that is not configured any more.
    #[rpc::mutation(perm = "app.self", risk = Risk::Write)]
    async fn remove(&self, ctx: Ctx, input: VaultNameInput) -> ToolResult<VaultLoginRemoveOutput> {
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let me = Reader::Person(user.clone());
        let removed = crate::tools::api::blocking(move || {
            let keys = store.vault().map_err(|e| remote(e.0))?;
            keys.remove(&store, &owner(&user), &input.vault)
                .map_err(remote)
        })
        .await?;
        self.0.vaults().forget(&me);
        Ok(VaultLoginRemoveOutput { removed })
    }
}
