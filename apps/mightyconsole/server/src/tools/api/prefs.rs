//! My settings for an API (DOC-30 §3.1, §3.7, §3.17.2, §3.17.4): the active environment, my
//! variables (per environment and for every environment, not secret), the last spec version I
//! looked at, my favourites and what I opened lately. Only the person reads and sets them, keyed
//! by their own principal; a row with nothing set is removed.

use std::collections::{BTreeMap, BTreeSet};

use ambidex::{Ctx, rpc};
use ambidex_axum::accounts::StoreError;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::requests::mine_error;
use super::variables::{self, Own, Values, text};
use super::{TOOL, blocking, conn, store_of};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};
use crate::store::api_mine::MineError;

/// The key of my variables for every environment.
pub const EVERY_ENVIRONMENT: &str = "*";
/// The API my variables for all my APIs are kept under (DOC-40 §4.1), and the place of one in a
/// [`VariableChange`]. No API and no environment has this id.
pub const ALL_APIS: &str = "all APIs";
/// The names in each place, by environment id and [`EVERY_ENVIRONMENT`].
pub type Marks = BTreeMap<String, BTreeSet<String>>;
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
    pub variables: BTreeMap<String, Values>,
    /// The variables whose value came from an answer or a script: its `{{…}}` is text (DOC-40
    /// §1, question 9). None only in a row kept before there was one; [`decode`] fills it in.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub as_is: Option<Marks>,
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

impl Prefs {
    /// My variables of one place.
    pub fn own(&self, at: &str) -> Own {
        let marks = self.as_is.as_ref().and_then(|m| m.get(at));
        Own {
            values: self.variables.get(at).cloned().unwrap_or_default(),
            as_is: marks.cloned().unwrap_or_default(),
        }
    }

    pub(super) fn put_own(&mut self, at: &str, own: Own) {
        self.variables.insert(at.to_owned(), own.values);
        if !own.as_is.is_empty() {
            let marks = self.as_is.get_or_insert_default();
            marks.insert(at.to_owned(), own.as_is);
        }
    }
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
    pub variables: BTreeMap<String, Values>,
    /// Those whose value came from an answer or a script, by the same ids: a `{{…}}` in one is
    /// text. One I change is mine again.
    pub as_is: Marks,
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
    pub variables: Option<BTreeMap<String, Values>>,
    /// Of `variables`, those I took from an answer, beside the ones already marked.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub as_is: Option<Marks>,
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
            variables::check(vars).map_err(|e| invalid("variables", e))?;
        }
        let before = prefs.as_is.take().unwrap_or_default();
        let marked = |marks: &Marks, at: &str, name: &str| {
            marks.get(at).is_some_and(|names| names.contains(name))
        };
        let given = input.as_is.unwrap_or_default();
        let mut marks = Marks::new();
        for (at, vars) in &variables {
            for (name, value) in vars {
                // Unchanged, it still has the value from outside.
                let same = prefs.variables.get(at).and_then(|v| v.get(name)) == Some(value);
                if marked(&given, at, name) || (same && marked(&before, at, name)) {
                    marks.entry(at.clone()).or_default().insert(name.clone());
                }
            }
        }
        prefs.as_is = Some(marks);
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
        as_is: prefs.as_is.unwrap_or_default(),
        seen_version: prefs.seen_version,
        favourites: prefs.favourites,
        recent: prefs.recent,
        history_bodies: prefs.history_bodies,
        schemes: prefs.schemes,
    }
}

/// `prefs` as kept; none when nothing is set.
pub(super) fn encode(prefs: &Prefs) -> Result<Option<Vec<u8>>, MineError> {
    let mut prefs = prefs.clone();
    prefs.as_is = prefs.as_is.filter(|marks| !marks.is_empty());
    if prefs == Prefs::default() {
        return Ok(None);
    }
    // Written even when empty: a row without it is an old one.
    prefs.as_is.get_or_insert_default();
    serde_json::to_vec(&prefs)
        .map(Some)
        .map_err(|e| MineError::Store(StoreError(e.to_string())))
}

pub fn decode(bytes: Option<Vec<u8>>) -> Result<Prefs, MineError> {
    let mut prefs: Prefs = bytes
        .map(|b| {
            serde_json::from_slice(&b)
                .map_err(|e| MineError::Store(StoreError(format!("API settings: {e}"))))
        })
        .transpose()?
        .unwrap_or_default();
    if prefs.as_is.is_none() {
        // Kept when no value was filled in, and nobody knows which came from an answer: a `{{…}}`
        // in one stays the text it was, until the person changes the value.
        let named = |vars: &Values| -> BTreeSet<String> {
            let named = vars.iter().filter(|(_, v)| text(v).contains("{{"));
            named.map(|(name, _)| name.clone()).collect()
        };
        let marks = prefs.variables.iter().map(|(at, v)| (at.clone(), named(v)));
        prefs.as_is = Some(marks.filter(|(_, names)| !names.is_empty()).collect());
    }
    Ok(prefs)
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
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["variables", "asIs"])]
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
/// [`EVERY_ENVIRONMENT`], or [`ALL_APIS`]), its name, its value.
pub type VariableChange = (String, String, Option<Value>);

/// Changes my variables (an after-response rule, DOC-30 §3.16, or a script, DOC-39 §3.6), within
/// the limits a person's settings keep.
pub fn change_variables(
    store: &crate::store::Store,
    profile: &str,
    user: &str,
    changes: &[VariableChange],
) -> Result<(), ToolError> {
    let (every_api, changes): (Vec<_>, Vec<_>) =
        changes.iter().cloned().partition(|(at, ..)| at == ALL_APIS);
    if !every_api.is_empty() {
        change_in(store, ALL_APIS, user, &every_api)?;
    }
    match changes.is_empty() {
        true => Ok(()),
        false => change_in(store, profile, user, &changes),
    }
}

fn change_in(
    store: &crate::store::Store,
    profile: &str,
    user: &str,
    changes: &[VariableChange],
) -> Result<(), ToolError> {
    let envs = match profile {
        ALL_APIS => Vec::new(),
        profile => envs_of(store, profile)?,
    };
    store
        .change_api_prefs(profile, user, |before| {
            let prefs = decode(before)?;
            let mut all = prefs.variables.clone();
            let mut from_outside = Marks::new();
            for (at, name, value) in changes {
                let at = if profile == ALL_APIS {
                    EVERY_ENVIRONMENT
                } else {
                    at
                };
                let mine = all.entry(at.to_owned()).or_default();
                match value {
                    Some(value) => {
                        mine.insert(name.clone(), value.clone());
                        let marks = from_outside.entry(at.to_owned()).or_default();
                        marks.insert(name.clone());
                    }
                    None => {
                        mine.remove(name);
                    }
                };
            }
            let input = ApiPrefsSetInput {
                conn_id: String::new(),
                active_environment: None,
                variables: Some(all),
                as_is: Some(from_outside),
                seen_version: None,
                favourites: None,
                recent: None,
                history_bodies: None,
            };
            let prefs = apply(prefs, input, &envs)?;
            Ok((encode(&prefs)?, ()))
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
            as_is: None,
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
                BTreeMap::from([(name.to_owned(), json!("v"))]),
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

    #[test]
    fn a_value_from_outside_stays_text_until_i_change_it() {
        let marked = |prefs: &Prefs| -> Vec<String> {
            let names = prefs.own("*").as_is;
            names.into_iter().collect()
        };
        let set = |prefs: Prefs, values: Value, from: &[&str]| {
            let from: BTreeSet<String> = from.iter().map(|n| (*n).to_owned()).collect();
            let set = ApiPrefsSetInput {
                variables: Some(serde_json::from_value(json!({ "*": values })).unwrap()),
                as_is: Some(BTreeMap::from([("*".to_owned(), from)])),
                ..input()
            };
            apply(prefs, set, &[]).unwrap()
        };
        let took = set(
            Prefs::default(),
            json!({ "a": "{{b}}", "b": 1 }),
            &["a", "gone"],
        );
        assert_eq!(marked(&took), ["a"]);
        // Kept and read back, and still marked when only another one changes.
        let back = decode(encode(&took).unwrap()).unwrap();
        assert_eq!(back, took);
        assert_eq!(
            marked(&set(back.clone(), json!({ "a": "{{b}}", "b": 2 }), &[])),
            ["a"]
        );
        let mine = set(back, json!({ "a": "{{c}}" }), &[]);
        assert!(marked(&mine).is_empty());
        let again = decode(encode(&mine).unwrap()).unwrap();
        assert!(
            marked(&again).is_empty(),
            "what I typed is not taken for an old row's"
        );
        // A row from before values were filled in.
        let old = json!({ "variables": { "*": { "a": "{{b}}", "b": "1" } } }).to_string();
        assert_eq!(marked(&decode(Some(old.into_bytes())).unwrap()), ["a"]);
    }
}
