//! An Insomnia export (DOC-30 §3.16): the flat `__export_format` 4 (or 3) resources, or the
//! `collection.insomnia.rest/5.0` tree. Request bodies, params and environments are read;
//! scripts, tests and auth are dropped.

use serde_json::Value;

use super::super::requests::{ApiItemDraft, ApiParamIn};
use super::{
    Imported, Scope, Variable, blank, body, field, file_ref, folder, header, param, rows, text,
    unreadable,
};
use crate::store::api_mine::MineError;

/// Folders nested deeper than this are not walked: a loop of parents ends here.
const MAX_WALK: usize = 32;

fn on(row: &&Value) -> bool {
    row["disabled"] != true
}

fn has(value: &Value) -> bool {
    value.as_str().is_some_and(|s| !s.trim().is_empty())
}

/// The parts both layouts name alike.
fn request(out: &mut Imported, node: &Value, parent: Option<&str>) {
    let mut draft: ApiItemDraft = blank(&text(&node["name"]));
    draft.parent = parent.map(str::to_owned);
    draft.method = Some(text(&node["method"]));
    draft.path = Some(text(&node["url"]));
    for p in rows(&node["parameters"]) {
        let mut one = param(ApiParamIn::Query, &text(&p["name"]), text(&p["value"]));
        one.off = !on(&p);
        draft.params.push(one);
    }
    for p in rows(&node["pathParameters"]) {
        draft.params.push(param(
            ApiParamIn::Path,
            &text(&p["name"]),
            text(&p["value"]),
        ));
    }
    for h in rows(&node["headers"]) {
        if has(&h["name"]) {
            let mut one = header(&text(&h["name"]), text(&h["value"]));
            one.off = !on(&h);
            draft.headers.push(one);
        }
    }
    let from = &node["body"];
    let media = text(&from["mimeType"]);
    let mut made = body(&media);
    for p in rows(&from["params"]) {
        let mut one = field(&text(&p["name"]), text(&p["value"]));
        one.off = !on(&p);
        if p["type"] == "file" {
            one.value = String::new();
            one.file = Some(file_ref(&text(&p["fileName"])));
            out.dropped.files += 1;
        }
        made.form.push(one);
    }
    made.text = text(&from["text"]);
    if has(&from["fileName"]) {
        made.file = Some(file_ref(&text(&from["fileName"])));
        out.dropped.files += 1;
    }
    if !made.form.is_empty() || !made.text.is_empty() || made.file.is_some() {
        if made.file.is_some() && made.media_type.is_empty() {
            made.media_type = "application/octet-stream".into();
        }
        draft.body = Some(made);
    }
    let auth = &node["authentication"];
    if auth["type"].as_str().is_some_and(|t| t != "none") && auth["disabled"] != true {
        out.dropped.auth += 1;
    }
    let scripts = &node["scripts"];
    if has(&scripts["preRequest"]) || has(&node["preRequestScript"]) {
        out.dropped.scripts += 1;
    }
    if has(&scripts["afterResponse"]) || has(&node["afterResponseScript"]) {
        out.dropped.tests += 1;
    }
    out.items.push(draft);
}

/// An environment's `data`: a map of names to values.
fn variables(out: &mut Imported, environment: &Value, scope: &Scope) {
    let secret: Vec<String> = rows(&environment["confidentialKeys"]).map(text).collect();
    for (name, value) in environment["data"].as_object().into_iter().flatten() {
        out.variables.push(Variable {
            as_is: false,
            scope: scope.clone(),
            name: name.clone(),
            value: value.clone(),
            secret: secret.contains(name),
        });
    }
}

fn add_folder(out: &mut Imported, node: &Value, parent: Option<&str>) -> String {
    let id = format!("f{}", out.items.len());
    let mut f = folder(&text(&node["name"]));
    f.id = Some(id.clone());
    f.parent = parent.map(str::to_owned);
    out.items.push(f);
    id
}

/// The v4 resources under `parent_id`, in their order.
fn resources(
    out: &mut Imported,
    all: &[Value],
    parent_id: &Value,
    parent: Option<&str>,
    depth: usize,
) {
    if depth > MAX_WALK {
        return;
    }
    for r in all.iter().filter(|r| r["parentId"] == *parent_id) {
        match r["_type"].as_str() {
            Some("request_group") => {
                let id = add_folder(out, r, parent);
                resources(out, all, &r["_id"], Some(&id), depth + 1);
            }
            Some("request") => request(out, r, parent),
            Some("environment") => {}
            _ => out.dropped.entries += 1,
        }
    }
}

/// The v5 tree.
fn tree(out: &mut Imported, list: &Value, parent: Option<&str>) {
    for node in rows(list) {
        if node["children"].is_array() {
            let id = add_folder(out, node, parent);
            tree(out, &node["children"], Some(&id));
        } else if has(&node["method"]) && node["url"].is_string() {
            request(out, node, parent);
        } else {
            out.dropped.entries += 1;
        }
    }
}

pub fn read(value: &Value) -> Result<Imported, MineError> {
    let mut out = Imported::default();
    if let Some(all) = value["resources"].as_array() {
        if !matches!(value["__export_format"].as_u64(), Some(3 | 4)) {
            return Err(unreadable("an Insomnia export of a format we do not read"));
        }
        let workspaces: Vec<&Value> = all
            .iter()
            .filter(|r| r["_type"] == "workspace")
            .map(|r| &r["_id"])
            .collect();
        for r in all.iter().filter(|r| r["_type"] == "environment") {
            // The base environment of a workspace, and the ones under it, by name.
            let scope = if workspaces.contains(&&r["parentId"]) {
                Scope::Every
            } else {
                Scope::Named(text(&r["name"]))
            };
            variables(&mut out, r, &scope);
        }
        // Top level: what hangs under a workspace, or under nothing the file holds.
        let known: Vec<&Value> = all.iter().map(|r| &r["_id"]).collect();
        let mut tops: Vec<&Value> = Vec::new();
        for r in all {
            let parent = &r["parentId"];
            let top = workspaces.contains(&parent) || !known.contains(&parent);
            if top && r["_type"] != "workspace" && !tops.contains(&parent) {
                tops.push(parent);
            }
        }
        for parent in tops {
            resources(&mut out, all, parent, None, 0);
        }
        return Ok(out);
    }
    if value["type"] != "collection.insomnia.rest/5.0" {
        return Err(unreadable("not an Insomnia collection (5.0) or export (4)"));
    }
    tree(&mut out, &value["collection"], None);
    let environments = &value["environments"];
    variables(&mut out, environments, &Scope::Every);
    for sub in rows(&environments["subEnvironments"]) {
        variables(&mut out, sub, &Scope::Named(text(&sub["name"])));
    }
    Ok(out)
}
