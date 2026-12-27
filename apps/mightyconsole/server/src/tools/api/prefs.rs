//! My settings for an API (DOC-30 §3.1, §3.7, §3.17.2, §3.17.4): the active environment, my
//! variables (per environment and for every environment, not secret), the last spec version I
//! looked at, my favourites and what I opened lately. Only the person reads and sets them, keyed
//! by their own principal; a row with nothing set is removed.

use std::collections::BTreeMap;

use ambidex::{Ctx, rpc};
use ambidex_axum::accounts::StoreError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::requests::mine_error;
use super::{TOOL, blocking, conn, store_of};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};
use crate::profiles::api_tool::is_variable;
use crate::store::api_mine::MineError;

/// The key of my variables for every environment.
pub const EVERY_ENVIRONMENT: &str = "*";
/// My variables per environment (DOC-30 §3.7).
pub(super) const MAX_VARIABLES: usize = 200;
pub(super) const MAX_VARIABLE_BYTES: usize = 64 * 1024;
const MAX_FAVOURITES: usize = 200;
/// My last opened (DOC-30 §3.17.4).
const MAX_RECENT: usize = 20;
/// A favourite or recent entry: an endpoint key or a request id, as the UI names it.
const MAX_ENTRY: usize = 2100;

/// My settings as kept.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Prefs {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_environment: Option<String>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub variables: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seen_version: Option<u64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub favourites: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub recent: Vec<String>,
    /// Keep the response bodies of my sends in history (DOC-30 OQ 23).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub history_bodies: bool,
    /// My own sign-in methods ([`super::mine_schemes`]).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub schemes: Vec<super::schemes::ApiExtraScheme>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiPrefsOutput {
    /// The environment my requests go to: the one I chose while the API still has it, else the
    /// first that is not protected (none when all are: the person picks one, DOC-30 §3.17.2).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub active_environment: Option<String>,
    /// Whether I chose it.
    pub environment_chosen: bool,
    /// My variables by environment id, and `*` for every environment.
    pub variables: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub seen_version: Option<u64>,
    pub favourites: Vec<String>,
    /// Newest first.
    pub recent: Vec<String>,
    /// Whether history keeps my response bodies (7 days, at most 1 MiB each).
    pub history_bodies: bool,
    /// My own sign-in methods; `api.schemes.mine` changes them.
    pub schemes: Vec<super::schemes::ApiExtraScheme>,
}

/// Each part given replaces mine; the parts left out stay.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiPrefsSetInput {
    pub conn_id: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub active_environment: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub variables: Option<BTreeMap<String, BTreeMap<String, String>>>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub seen_version: Option<u64>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub favourites: Option<Vec<String>>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub recent: Option<Vec<String>>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub history_bodies: Option<bool>,
}

/// An environment of the API, as the settings need it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Env {
    pub id: String,
    pub protected: bool,
}

/// The environments of an API's record (`fields`).
pub fn environments(fields: &Value) -> Vec<Env> {
    fields["environments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| {
            Some(Env {
                id: e["id"].as_str()?.to_owned(),
                protected: e["protected"] == Value::Bool(true),
            })
        })
        .collect()
}

fn invalid(field: &str, message: impl Into<String>) -> MineError {
    MineError::Invalid {
        field: field.to_owned(),
        message: message.into(),
    }
}

fn check_entries(field: &str, list: &[String], max: usize) -> Result<(), MineError> {
    if list.len() > max {
        return Err(invalid(field, format!("at most {max}")));
    }
    if list
        .iter()
        .any(|e| e.is_empty() || e.len() > MAX_ENTRY || e.chars().any(char::is_control))
    {
        return Err(invalid(
            field,
            format!("each 1 to {MAX_ENTRY} bytes, no control characters"),
        ));
    }
    Ok(())
}

/// `prefs` with `input`'s parts, checked against the API's environments.
pub fn apply(mut prefs: Prefs, input: ApiPrefsSetInput, envs: &[Env]) -> Result<Prefs, MineError> {
    let known = |id: &str| envs.iter().any(|e| e.id == id);
    if let Some(id) = input.active_environment {
        if !known(&id) {
            return Err(invalid(
                "activeEnvironment",
                format!("this API has no environment {id:?}"),
            ));
        }
        prefs.active_environment = Some(id);
    }
    if let Some(variables) = input.variables {
        for (env, vars) in &variables {
            if env != EVERY_ENVIRONMENT && !known(env) {
                return Err(invalid(
                    "variables",
                    format!("this API has no environment {env:?}"),
                ));
            }
            if vars.len() > MAX_VARIABLES
                || vars
                    .iter()
                    .any(|(name, value)| !is_variable(name) || value.len() > MAX_VARIABLE_BYTES)
            {
                return Err(invalid(
                    "variables",
                    format!(
                        "at most {MAX_VARIABLES} per environment; a name is a letter or _ and up \
                         to 63 letters, digits, _ . -; a value at most 64 KiB"
                    ),
                ));
            }
        }
        prefs.variables = variables
            .into_iter()
            .filter(|(_, v)| !v.is_empty())
            .collect();
    }
    if let Some(version) = input.seen_version {
        prefs.seen_version = Some(version);
    }
    if let Some(list) = input.favourites {
        check_entries("favourites", &list, MAX_FAVOURITES)?;
        prefs.favourites = list;
    }
    if let Some(list) = input.recent {
        check_entries("recent", &list, MAX_RECENT)?;
        prefs.recent = list;
    }
    if let Some(on) = input.history_bodies {
        prefs.history_bodies = on;
    }
    Ok(prefs)
}

/// What `prefs.get` answers for `prefs`.
pub fn output(prefs: Prefs, envs: &[Env]) -> ApiPrefsOutput {
    let chosen = prefs
        .active_environment
        .filter(|id| envs.iter().any(|e| &e.id == id));
    ApiPrefsOutput {
        environment_chosen: chosen.is_some(),
        active_environment: chosen
            .or_else(|| envs.iter().find(|e| !e.protected).map(|e| e.id.clone())),
        variables: prefs.variables,
        seen_version: prefs.seen_version,
        favourites: prefs.favourites,
        recent: prefs.recent,
        history_bodies: prefs.history_bodies,
        schemes: prefs.schemes,
    }
}

/// `prefs` as kept; none when nothing is set.
pub(super) fn encode(prefs: &Prefs) -> Result<Option<Vec<u8>>, MineError> {
    (*prefs != Prefs::default())
        .then(|| serde_json::to_vec(prefs))
        .transpose()
        .map_err(|e| MineError::Store(StoreError(e.to_string())))
}

pub fn decode(bytes: Option<Vec<u8>>) -> Result<Prefs, MineError> {
    bytes
        .map(|b| {
            serde_json::from_slice(&b)
                .map_err(|e| MineError::Store(StoreError(format!("API settings: {e}"))))
        })
        .transpose()
        .map(Option::unwrap_or_default)
}

/// The environments of the API `profile`, as the store has it now.
pub(super) fn envs_of(store: &crate::store::Store, profile: &str) -> Result<Vec<Env>, ToolError> {
    let record = store
        .profile(profile)
        .map_err(|e| {
            ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!("the profile store: {e}"),
            )
        })?
        .ok_or_else(|| ToolError::connection_gone(TOOL))?;
    Ok(environments(&record.fields))
}

/// `api.prefs.*`: my settings for the API a connection opened.
pub struct ApiPrefsApi(pub std::sync::Arc<Hub>);

#[rpc::router(namespace = "api.prefs")]
impl ApiPrefsApi {
    /// My settings for this API.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: super::ApiConnIdInput) -> ToolResult<ApiPrefsOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let envs = envs_of(&store, &profile)?;
            let prefs = decode(store.api_prefs(&profile, &user).map_err(mine_error)?)
                .map_err(mine_error)?;
            Ok(output(prefs, &envs))
        })
        .await?)
    }

    /// Changes the parts of my settings given.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["variables"])]
    async fn set(&self, ctx: Ctx, input: ApiPrefsSetInput) -> ToolResult<ApiPrefsOutput> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        Ok(blocking(move || {
            let envs = envs_of(&store, &profile)?;
            store
                .change_api_prefs(&profile, &user, |before| {
                    let prefs = apply(decode(before)?, input, &envs)?;
                    Ok((encode(&prefs)?, output(prefs, &envs)))
                })
                .map_err(mine_error)
        })
        .await?)
    }
}

/// A variable of mine to set, or to remove with no value: where (an environment's id or
/// [`EVERY_ENVIRONMENT`]), its name, its value.
pub type VariableChange = (String, String, Option<String>);

/// Changes my variables (an after-response rule, DOC-30 §3.16, or a script, DOC-39 §3.6), within
/// the limits a person's settings keep.
pub fn change_variables(
    store: &crate::store::Store,
    profile: &str,
    user: &str,
    changes: &[VariableChange],
) -> Result<(), ToolError> {
    let envs = envs_of(store, profile)?;
    store
        .change_api_prefs(profile, user, |before| {
            let prefs = decode(before)?;
            let mut all = prefs.variables.clone();
            for (at, name, value) in changes {
                let mine = all.entry(at.clone()).or_default();
                match value {
                    Some(value) => mine.insert(name.clone(), value.clone()),
                    None => mine.remove(name),
                };
            }
            let input = ApiPrefsSetInput {
                conn_id: String::new(),
                active_environment: None,
                variables: Some(all),
                seen_version: None,
                favourites: None,
                recent: None,
                history_bodies: None,
            };
            let prefs = apply(prefs, input, &envs)?;
            let bytes = serde_json::to_vec(&prefs)
                .map_err(|e| MineError::Store(StoreError(e.to_string())))?;
            Ok((Some(bytes), ()))
        })
        .map_err(mine_error)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn input() -> ApiPrefsSetInput {
        ApiPrefsSetInput {
            conn_id: String::new(),
            active_environment: None,
            variables: None,
            seen_version: None,
            favourites: None,
            recent: None,
            history_bodies: None,
        }
    }

    fn envs() -> Vec<Env> {
        environments(&json!({ "environments": [
            { "id": "prod", "protected": true },
            { "id": "staging" },
        ] }))
    }

    #[test]
    fn a_protected_environment_is_never_picked_for_me() {
        let envs = envs();
        let out = output(Prefs::default(), &envs);
        assert_eq!(out.active_environment.as_deref(), Some("staging"));
        assert!(!out.environment_chosen);
        let only_prod = &envs[..1];
        assert_eq!(output(Prefs::default(), only_prod).active_environment, None);
        let chose = apply(
            Prefs::default(),
            ApiPrefsSetInput {
                active_environment: Some("prod".into()),
                ..input()
            },
            &envs,
        )
        .unwrap();
        let out = output(chose.clone(), &envs);
        assert_eq!(out.active_environment.as_deref(), Some("prod"));
        assert!(out.environment_chosen);
        // The environment removed from the API: back to the default.
        assert_eq!(
            output(chose, &envs[1..]).active_environment.as_deref(),
            Some("staging")
        );
    }

    #[test]
    fn settings_are_checked_and_replaced_part_by_part() {
        let envs = envs();
        let vars = |env: &str, name: &str| {
            Some(BTreeMap::from([(
                env.to_owned(),
                BTreeMap::from([(name.to_owned(), "v".to_owned())]),
            )]))
        };
        let prefs = apply(
            Prefs::default(),
            ApiPrefsSetInput {
                variables: vars("*", "user"),
                seen_version: Some(3),
                recent: Some(vec!["GET /users/{}".into()]),
                ..input()
            },
            &envs,
        )
        .unwrap();
        let prefs = apply(
            prefs,
            ApiPrefsSetInput {
                favourites: Some(vec!["r1".into()]),
                ..input()
            },
            &envs,
        )
        .unwrap();
        assert_eq!(prefs.seen_version, Some(3), "parts left out stay");
        assert_eq!(prefs.favourites, ["r1"]);
        assert_eq!(prefs.variables["*"]["user"], "v");
        for bad in [
            ApiPrefsSetInput {
                active_environment: Some("dev".into()),
                ..input()
            },
            ApiPrefsSetInput {
                variables: vars("dev", "a"),
                ..input()
            },
            ApiPrefsSetInput {
                variables: vars("*", "1a"),
                ..input()
            },
            ApiPrefsSetInput {
                recent: Some(vec!["x".into(); MAX_RECENT + 1]),
                ..input()
            },
            ApiPrefsSetInput {
                favourites: Some(vec![String::new()]),
                ..input()
            },
        ] {
            assert!(apply(prefs.clone(), bad, &envs).is_err());
        }
    }
}
