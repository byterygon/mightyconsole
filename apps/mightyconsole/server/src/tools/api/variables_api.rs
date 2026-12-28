//! `api.variables.*` (DOC-40 §9.1): my variables for all my APIs, and the preview of a dropped
//! `.env` file. Mine are kept as my settings of an API are ([`super::prefs`]), under
//! [`ALL_APIS`]; they need `api.read` only.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::detect::{self, ApiFinding};
use super::env_file::{ApiDroppedFileInput, ApiEnvFile, read_env};
use super::prefs::{ALL_APIS, ApiPrefsSetInput, EVERY_ENVIRONMENT, Prefs, apply, decode, encode};
use super::requests::mine_error;
use super::variables::{Values, text};
use super::{ApiConnIdInput, TOOL, blocking, conn, store_of};
use crate::core::{Hub, ToolError, ToolResult};
use crate::store::Store;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMyVariablesInput {
    pub conn_id: String,
    /// All of them: one left out is removed.
    pub variables: Values,
    /// Those I took from an answer, beside the ones already marked: a `{{…}}` in one is text.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub as_is: Option<BTreeSet<String>>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMyVariables {
    pub variables: Values,
    /// Those whose value came from an answer or a script.
    pub as_is: BTreeSet<String>,
    /// Those that look like a secret (`variables.<name>`): a secret belongs to one environment.
    pub findings: Vec<ApiFinding>,
    /// Those the API's editors share that do: `variables.<name>` and
    /// `environments.<id>.variables.<name>`.
    pub shared_findings: Vec<ApiFinding>,
}

fn shared_findings(store: &Store, profile: &str) -> Result<Vec<ApiFinding>, ToolError> {
    let record = store
        .profile(profile)
        .map_err(super::store_error)?
        .ok_or_else(|| ToolError::connection_gone(TOOL))?;
    let of = |at: &str, kept: &Value| {
        let values = serde_json::from_value(kept.clone()).unwrap_or_default();
        findings(at, &values)
    };
    let mut out = of("variables", &record.fields["variables"]);
    for env in super::transfer::rows(&record.fields["environments"]) {
        let id = env["id"].as_str().unwrap_or_default();
        out.extend(of(
            &format!("environments.{id}.variables"),
            &env["variables"],
        ));
    }
    Ok(out)
}

/// The variables of `values` that look like a secret, each at `<at>.<name>`.
pub(super) fn findings(at: &str, values: &Values) -> Vec<ApiFinding> {
    let found = values.iter().filter_map(|(name, value)| {
        let why = detect::why(&text(value))?;
        let place = format!("{at}.{name}");
        Some(ApiFinding { place, why })
    });
    found.collect()
}

fn output(prefs: &Prefs, shared_findings: Vec<ApiFinding>) -> ApiMyVariables {
    let own = prefs.own(EVERY_ENVIRONMENT);
    ApiMyVariables {
        findings: findings("variables", &own.values),
        variables: own.values,
        as_is: own.as_is,
        shared_findings,
    }
}

pub struct ApiVariablesApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.variables")]
impl ApiVariablesApi {
    /// What a `.env` file holds, to choose from; saves nothing.
    #[rpc::query(name = "importEnv", perm = "api.read", risk = Risk::Read, redact = ["text"])]
    async fn import_env(&self, ctx: Ctx, input: ApiDroppedFileInput) -> ToolResult<ApiEnvFile> {
        conn(&self.0, &ctx, &input.conn_id)?;
        let read = move || read_env(&input.text).map_err(|e| ToolError::invalid(TOOL, "text", e));
        Ok(blocking(read).await?)
    }
}

pub struct ApiMyVariablesApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.variables.mine")]
impl ApiMyVariablesApi {
    /// My variables for all my APIs.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: ApiConnIdInput) -> ToolResult<ApiMyVariables> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let read = move || {
            let kept = store.api_prefs(ALL_APIS, &user).and_then(decode);
            let shared = shared_findings(&store, &profile)?;
            Ok(output(&kept.map_err(mine_error)?, shared))
        };
        Ok(blocking(read).await?)
    }

    /// Sets my variables for all my APIs.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["variables", "asIs"])]
    async fn set(&self, ctx: Ctx, input: ApiMyVariablesInput) -> ToolResult<ApiMyVariables> {
        let profile = conn(&self.0, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let set = ApiPrefsSetInput {
            conn_id: String::new(),
            active_environment: None,
            variables: Some(BTreeMap::from([(
                EVERY_ENVIRONMENT.to_owned(),
                input.variables,
            )])),
            as_is: input
                .as_is
                .map(|names| BTreeMap::from([(EVERY_ENVIRONMENT.to_owned(), names)])),
            seen_version: None,
            favourites: None,
            recent: None,
            history_bodies: None,
        };
        let write = move || {
            let shared = shared_findings(&store, &profile)?;
            store
                .change_api_prefs(ALL_APIS, &user, |before| {
                    let prefs = apply(decode(before)?, set, &[])?;
                    Ok((encode(&prefs)?, output(&prefs, shared)))
                })
                .map_err(mine_error)
        };
        Ok(blocking(write).await?)
    }
}
