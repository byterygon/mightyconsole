//! My credentials for an API (DOC-30 §3.1, §3.7, §3.8.4, §3.9.2): my own values for its security
//! schemes and my secret variables, per environment. Write-only like every secret: set, status,
//! remove; never read back. They live in the secret store under the owner kind `apiPerson`, whose
//! id is `<profile>/<user>` (profile ids hold no `/`), so one range holds every person's of an API
//! and the profile's rules drop them with its environment ([`crate::profiles::api_tool`]).
//!
//! The procedures change only the caller's own secrets, keyed by their own principal: they carry
//! `api.read` (DOC-30 §3.10).

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::prefs::envs_of;
use super::{TOOL, blocking, conn, store_of};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};
use crate::profiles::api_tool::{is_id, is_variable};
use crate::secrets::{Owner, OwnerKind, Secret, SecretError};

/// Sets my secret `field` of `profile` (a field `check_field` takes, of an environment the API
/// has): also how an after-response rule keeps a secret variable (§3.16).
pub fn put(
    store: &crate::store::Store,
    profile: &str,
    user: &str,
    field: &str,
    value: String,
) -> Result<ApiMineSecret, ToolError> {
    let vault = store
        .vault()
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.0))?;
    let owner = owner(profile, user);
    // shortcut: counted outside the write, so two calls at once may pass 200 by one; the write
    // budget bounds it.
    let mine = vault.status(store, &owner).map_err(secret_error)?;
    if mine.len() >= MAX_PER_PERSON && !mine.iter().any(|s| s.field == field) {
        return Err(ToolError::new(
            ToolErrorKind::Conflict,
            TOOL,
            format!("you keep {MAX_PER_PERSON} secrets for this API: remove one first"),
        ));
    }
    let s = vault
        .set(
            store,
            &owner,
            field,
            &Secret::new(value.into_bytes()),
            user,
            security_types::unix_now_ms(),
        )
        .map_err(secret_error)?;
    Ok(ApiMineSecret {
        field: s.field,
        version: s.version,
        set_at: s.set_at,
        size: s.size,
    })
}

/// Removes my secret `field` of `profile`; whether it was set.
pub fn remove(
    store: &crate::store::Store,
    profile: &str,
    user: &str,
    field: &str,
) -> Result<bool, ToolError> {
    let vault = store
        .vault()
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.0))?;
    vault
        .remove(store, &owner(profile, user), field)
        .map_err(secret_error)
}

/// My secrets per API (DOC-30 §3.9.2).
pub const MAX_PER_PERSON: usize = 200;
const MAX_SCHEME: usize = 128;

/// The owner of `user`'s own secrets for the API `profile`.
pub fn owner(profile: &str, user: &str) -> Owner {
    Owner::new(OwnerKind::ApiPerson, format!("{profile}/{user}"))
}

/// The environment a field of mine names: `environments.<id>.schemes.<scheme>` for a scheme of the
/// API's, `environments.<id>.mySchemes.<name>.<part>` for one of my own
/// ([`super::mine_schemes`]), `environments.<id>.variables.<name>` or
/// `environments.<id>.certificate` ([`super::mine_certificate`]).
pub fn environment_of(field: &str) -> Option<&str> {
    let (id, rest) = field.strip_prefix("environments.")?.split_once('.')?;
    if rest == "certificate" {
        return is_id(id).then_some(id);
    }
    let ok = match rest.split_once('.')? {
        ("schemes", scheme) => {
            !scheme.is_empty()
                && scheme.chars().count() <= MAX_SCHEME
                && !scheme.chars().any(char::is_control)
        }
        ("mySchemes", own) => own
            .split_once('.')
            .is_some_and(|(name, part)| is_id(name) && is_id(part)),
        ("variables", name) => is_variable(name),
        _ => false,
    };
    (ok && is_id(id)).then_some(id)
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineSecretSetInput {
    pub conn_id: String,
    pub field: String,
    /// Never stored in plain text, logged or answered.
    pub value: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineFieldInput {
    pub conn_id: String,
    pub field: String,
}

/// One of my secrets: everything but its value.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineSecret {
    pub field: String,
    pub version: u64,
    /// Unix ms.
    pub set_at: u64,
    pub size: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineSecretsOutput {
    pub secrets: Vec<ApiMineSecret>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineRemoveOutput {
    pub removed: bool,
}

fn secret_error(e: SecretError) -> ToolError {
    match e {
        SecretError::TooLarge { limit, .. } => {
            ToolError::invalid(TOOL, "value", format!("at most {limit} bytes"))
        }
        SecretError::Empty { .. } => {
            ToolError::invalid(TOOL, "value", "empty: remove the secret instead")
        }
        other => ToolError::new(ToolErrorKind::Remote, TOOL, other.to_string()),
    }
}

fn check_field(field: &str) -> Result<&str, ToolError> {
    environment_of(field).ok_or_else(|| {
        ToolError::invalid(
            TOOL,
            "field",
            "environments.<id>.schemes.<scheme>, environments.<id>.mySchemes.<name>.<part> or environments.<id>.variables.<name>",
        )
    })
}

/// `api.mine.secrets.*`: my own credentials for the API a connection opened.
pub struct ApiMineSecretsApi(pub std::sync::Arc<Hub>);

#[rpc::router(namespace = "api.mine.secrets")]
impl ApiMineSecretsApi {
    /// Which of my secrets for this API are set; never a value.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn status(
        &self,
        ctx: Ctx,
        input: super::ApiConnIdInput,
    ) -> ToolResult<ApiMineSecretsOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let owner = owner(&profile, &ctx.principal().id);
        Ok(blocking(move || {
            let vault = store
                .vault()
                .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.0))?;
            let secrets = vault
                .status(&store, &owner)
                .map_err(secret_error)?
                .into_iter()
                .map(|s| ApiMineSecret {
                    field: s.field,
                    version: s.version,
                    set_at: s.set_at,
                    size: s.size,
                })
                .collect();
            Ok(ApiMineSecretsOutput { secrets })
        })
        .await?)
    }

    /// Sets (or replaces) one of my secrets for an environment of this API.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["value"])]
    async fn set(&self, ctx: Ctx, input: ApiMineSecretSetInput) -> ToolResult<ApiMineSecret> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let env = check_field(&input.field)?.to_owned();
        if input.field == super::mine_certificate::field(&env) {
            let why = "a certificate is given with its key: api.mine.certificate.set";
            return Err(ToolError::invalid(TOOL, "field", why).into());
        }
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let field = input.field.clone();
        let out = blocking(move || {
            if !envs_of(&store, &profile)?.iter().any(|e| e.id == env) {
                return Err(ToolError::invalid(
                    TOOL,
                    "field",
                    format!("this API has no environment {env:?}"),
                ));
            }
            put(&store, &profile, &user, &input.field, input.value)
        })
        .await?;
        self.0.audit_notes().add(&ctx, vec![("field", field)]);
        Ok(out)
    }

    /// Removes one of my secrets for this API.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write)]
    async fn remove(&self, ctx: Ctx, input: ApiMineFieldInput) -> ToolResult<ApiMineRemoveOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        check_field(&input.field)?;
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let field = input.field.clone();
        let removed = blocking(move || remove(&store, &profile, &user, &input.field)).await?;
        self.0.audit_notes().add(&ctx, vec![("field", field)]);
        Ok(ApiMineRemoveOutput { removed })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn my_fields_name_an_environment_and_a_scheme_or_a_variable() {
        assert_eq!(
            environment_of("environments.dev.schemes.bearerAuth"),
            Some("dev")
        );
        assert_eq!(
            environment_of("environments.dev.variables.token"),
            Some("dev")
        );
        assert_eq!(
            environment_of("environments.dev.mySchemes.hawk.key"),
            Some("dev")
        );
        assert_eq!(environment_of("environments.dev.certificate"), Some("dev"));
        for bad in [
            "environments.dev.mySchemes.hawk",
            "environments.dev.mySchemes.a.b.c",
            "environments.dev.token",
            "environments.dev.certificate.a",
            "environments.d.v.certificate",
            "environments.dev.variables.1a",
            "environments.d.v.schemes.x",
            "environments..schemes.x",
            "spec.secret",
            "environments.dev.schemes.",
        ] {
            assert_eq!(environment_of(bad), None, "{bad}");
        }
        assert_eq!(owner("P", "human:oidc:a").id, "P/human:oidc:a");
    }
}
