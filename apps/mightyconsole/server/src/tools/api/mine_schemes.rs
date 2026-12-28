//! My own sign-in methods for an API (DOC-40 §1, question 1): the types that only add to or sign
//! the request itself, so they go to the environment's base URL and nowhere else. Their settings
//! are kept with my other settings for the API ([`super::prefs`]) and are read with them; their
//! secrets are mine, `environments.<id>.mySchemes.<name>.<part>` ([`super::mine_secrets`]): apart
//! from those I keep for the API's schemes, so an editor who adds a scheme with the name of mine
//! never gets its secrets.
//!
//! As my other settings, they need `api.read` only (DOC-30 §3.10, DOC-40 §9.1).

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::env_file::{ApiDroppedFileInput, ApiNetrcFile, read_netrc};
use super::prefs::{Prefs, decode, encode};
use super::requests::{current_spec, mine_error};
use super::schemes::{ApiExtraScheme, MAX_SCHEMES, check_one};
use super::{TOOL, auth, blocking, conn, mine_secrets, store_of};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};
use crate::store::Store;
use crate::store::api_mine::MineError;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineSchemeSaveInput {
    pub conn_id: String,
    /// One of mine with this name is replaced; a new type removes its secrets.
    pub scheme: ApiExtraScheme,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineSchemeNameInput {
    pub conn_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineSchemesOutput {
    pub schemes: Vec<ApiExtraScheme>,
}

/// `prefs` with `scheme` added, or in place of mine of that name; whether its type changed.
fn put(prefs: &mut Prefs, scheme: ApiExtraScheme) -> Result<bool, MineError> {
    let bad = |field: &str, message: String| MineError::Invalid {
        field: format!("scheme.{field}"),
        message,
    };
    check_one(&scheme, false).map_err(|(field, message)| bad(field, message))?;
    if scheme.calls_elsewhere() {
        return Err(bad(
            "type",
            "asks another address for a token: only the API's editors add it".into(),
        ));
    }
    if let Some(old) = prefs.schemes.iter_mut().find(|s| s.name() == scheme.name()) {
        let other = std::mem::discriminant(old) != std::mem::discriminant(&scheme);
        *old = scheme;
        return Ok(other);
    }
    if prefs.schemes.len() >= MAX_SCHEMES {
        return Err(bad("name", format!("at most {MAX_SCHEMES} of your own")));
    }
    prefs.schemes.push(scheme);
    Ok(false)
}

/// Whether the API itself has a scheme `name`: an extra one or its spec's.
pub(super) fn is_the_apis(store: &Store, profile: &str, name: &str) -> Result<bool, ToolError> {
    let record = store
        .profile(profile)
        .map_err(super::store_error)?
        .ok_or_else(|| ToolError::connection_gone(TOOL))?;
    let extra = record.fields["extraSchemes"]
        .as_array()
        .is_some_and(|all| all.iter().any(|s| s["name"] == name));
    Ok(extra || auth::scheme(current_spec(store, profile)?.as_deref(), name).is_ok())
}

/// Removes my secrets of my scheme `name`, in every environment.
fn forget(store: &Store, profile: &str, user: &str, name: &str) -> Result<(), ToolError> {
    let vault = store
        .vault()
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.0))?;
    let failed =
        |e: crate::secrets::SecretError| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string());
    let owner = mine_secrets::owner(profile, user);
    for secret in vault.status(store, &owner).map_err(failed)? {
        let of = secret
            .field
            .strip_prefix("environments.")
            .and_then(|f| f.split_once(".mySchemes."))
            .and_then(|(_, f)| f.split_once('.'));
        if of.is_some_and(|(scheme, _)| scheme == name) {
            vault.remove(store, &owner, &secret.field).map_err(failed)?;
        }
    }
    Ok(())
}

/// `api.schemes.mine.*`: my own sign-in methods for the API a connection opened. `api.prefs.get`
/// lists them.
pub struct ApiMineSchemesApi(pub std::sync::Arc<Hub>);

#[rpc::router(namespace = "api.schemes.mine")]
impl ApiMineSchemesApi {
    /// Adds a sign-in method of my own, or changes one.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn save(
        &self,
        ctx: Ctx,
        input: ApiMineSchemeSaveInput,
    ) -> ToolResult<ApiMineSchemesOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let name = input.scheme.name().to_owned();
        let out = blocking(move || {
            let (name, scheme) = (input.scheme.name().to_owned(), input.scheme);
            if is_the_apis(&store, &profile, &name)? {
                return Err(ToolError::invalid(
                    TOOL,
                    "scheme.name",
                    "the API has a method with this name",
                ));
            }
            // The secrets of another type first: a failure never leaves them to the new one.
            let other_type = store
                .api_prefs(&profile, &user)
                .and_then(decode)
                .and_then(|mut prefs| put(&mut prefs, scheme.clone()))
                .map_err(mine_error)?;
            if other_type {
                forget(&store, &profile, &user, &name)?;
            }
            let schemes = store
                .change_api_prefs(&profile, &user, |before| {
                    let mut prefs = decode(before)?;
                    put(&mut prefs, scheme)?;
                    Ok((encode(&prefs)?, prefs.schemes))
                })
                .map_err(mine_error)?;
            Ok(ApiMineSchemesOutput { schemes })
        })
        .await?;
        self.0.audit_notes().add(&ctx, vec![("scheme", name)]);
        Ok(out)
    }

    /// The logins of a `netrc` file, to choose from for a Basic method; saves nothing.
    #[rpc::query(name = "importNetrc", perm = "api.read", risk = Risk::Read, redact = ["text"])]
    async fn import_netrc(&self, ctx: Ctx, input: ApiDroppedFileInput) -> ToolResult<ApiNetrcFile> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let read = move || {
            let record = store
                .profile(&profile)
                .map_err(super::store_error)?
                .ok_or_else(|| ToolError::connection_gone(TOOL))?;
            let hosts = super::transfer::rows(&record.fields["environments"]).filter_map(|e| {
                let url = url::Url::parse(e["baseUrl"].as_str()?.trim()).ok()?;
                Some((e["id"].as_str()?.to_owned(), url.host_str()?.to_owned()))
            });
            read_netrc(&input.text, &hosts.collect::<Vec<_>>())
                .map_err(|e| ToolError::invalid(TOOL, "text", e))
        };
        Ok(blocking(read).await?)
    }

    /// Removes a sign-in method of my own and its secrets.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn delete(
        &self,
        ctx: Ctx,
        input: ApiMineSchemeNameInput,
    ) -> ToolResult<ApiMineSchemesOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let name = input.name.clone();
        let out = blocking(move || {
            let mine = decode(store.api_prefs(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?;
            if !mine.schemes.iter().any(|s| s.name() == input.name) {
                return Err(ToolError::invalid(
                    TOOL,
                    "name",
                    "you have no method with this name",
                ));
            }
            // The secrets first: a failure leaves a method without them, never them alone.
            forget(&store, &profile, &user, &input.name)?;
            let schemes = store
                .change_api_prefs(&profile, &user, |before| {
                    let mut prefs = decode(before)?;
                    prefs.schemes.retain(|s| s.name() != input.name);
                    Ok((encode(&prefs)?, prefs.schemes))
                })
                .map_err(mine_error)?;
            Ok(ApiMineSchemesOutput { schemes })
        })
        .await?;
        self.0.audit_notes().add(&ctx, vec![("scheme", name)]);
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn scheme(value: serde_json::Value) -> ApiExtraScheme {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn mine_only_adds_to_or_signs_the_request() {
        let mut prefs = Prefs::default();
        let hawk = scheme(json!({ "type": "hawk", "name": "h", "id": "me" }));
        assert!(!put(&mut prefs, hawk.clone()).unwrap());
        assert!(!put(&mut prefs, hawk).unwrap());
        assert_eq!(prefs.schemes.len(), 1);
        // The same name with another type: its secrets go.
        assert!(put(&mut prefs, scheme(json!({ "type": "wsse", "name": "h" }))).unwrap());
        let field = |r: Result<bool, MineError>| match r {
            Err(MineError::Invalid { field, .. }) => field,
            other => panic!("{other:?}"),
        };
        for kind in ["oauth2ClientCredentials", "oauth2Password"] {
            let oauth = scheme(json!({
                "type": kind, "name": "o", "tokenUrl": "https://idp.example/token", "clientId": "c",
            }));
            assert_eq!(field(put(&mut prefs, oauth)), "scheme.type");
        }
        let bad = scheme(json!({ "type": "apiKey", "name": "k", "key": "Host", "in": "header" }));
        assert_eq!(field(put(&mut prefs, bad)), "scheme.key");
        for n in 1..MAX_SCHEMES {
            put(
                &mut prefs,
                scheme(json!({ "type": "digest", "name": format!("d{n}") })),
            )
            .unwrap();
        }
        let one_more = scheme(json!({ "type": "digest", "name": "more" }));
        assert_eq!(field(put(&mut prefs, one_more)), "scheme.name");
    }
}
