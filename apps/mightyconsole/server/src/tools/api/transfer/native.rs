//! Our own format, `mightyconsole.api-requests` version 1 (DOC-30 §3.13): my requests and
//! folders as a save takes them, my non-secret variables by environment name, and the names of
//! my secret variables. Never a secret value.

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::super::prefs::Marks;
use super::super::requests::ApiItemDraft;
use super::super::variables::Values;
use super::{Imported, Scope, Variable, unreadable};
use crate::store::api_mine::MineError;

pub const FORMAT: &str = "mightyconsole.api-requests";

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecretName {
    pub environment: String,
    pub name: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct File {
    pub format: String,
    pub version: u32,
    pub requests: Vec<ApiItemDraft>,
    /// `*` and environment names.
    #[serde(default)]
    pub variables: BTreeMap<String, Values>,
    /// Those whose value came from an answer or a script, by the same places.
    #[serde(default)]
    pub as_is: Marks,
    #[serde(default)]
    pub secret_variables: Vec<SecretName>,
}

/// A folder before what it holds, whatever order the file has them in.
fn parents_first(items: Vec<ApiItemDraft>) -> Vec<ApiItemDraft> {
    let ids: BTreeSet<String> = items.iter().filter_map(|i| i.id.clone()).collect();
    let mut under: BTreeMap<Option<String>, Vec<ApiItemDraft>> = BTreeMap::new();
    for item in items {
        let parent = item.parent.clone().filter(|p| ids.contains(p));
        under.entry(parent).or_default().push(item);
    }
    let mut out = under.remove(&None).unwrap_or_default();
    let mut at = 0;
    while at < out.len() {
        // What is left behind sits in a loop of parents: not a tree, so not read.
        if let Some(id) = &out[at].id
            && let Some(children) = under.remove(&Some(id.clone()))
        {
            out.extend(children);
        }
        at += 1;
    }
    out
}

pub fn read(value: Value) -> Result<Imported, MineError> {
    if value["version"] != 1 {
        return Err(unreadable("a version of our format we do not read"));
    }
    let file: File = serde_json::from_value(value).map_err(|e| unreadable(e.to_string()))?;
    let mut out = Imported {
        items: parents_first(file.requests),
        native: true,
        ..Imported::default()
    };
    for (environment, variables) in file.variables {
        let marks = file.as_is.get(&environment).cloned().unwrap_or_default();
        let scope = match environment.as_str() {
            "*" => Scope::Every,
            _ => Scope::Named(environment),
        };
        for (name, value) in variables {
            out.variables.push(Variable {
                scope: scope.clone(),
                as_is: marks.contains(&name),
                name,
                value,
                secret: false,
            });
        }
    }
    out.to_set = file
        .secret_variables
        .into_iter()
        .map(|s| format!("{} ({})", s.name, s.environment))
        .collect();
    Ok(out)
}
