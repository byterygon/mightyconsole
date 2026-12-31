//! Postman: a Collection v2.1 file, with an environment and a globals file when given (DOC-30
//! §3.13). Folders stay folders, collection variables are mine for every environment, an
//! environment's go to the one imported into, and values Postman marks secret are secrets.
//! Scripts are kept, switched off (DOC-39 §9.4).

use serde_json::Value;

use super::super::requests::{ApiGraphql, ApiItemDraft, ApiParamIn};
use super::super::scripts::ApiScripts;
use super::{
    Imported, Scope, Variable, blank, body, field, file_fields, file_ref, folder, header, param,
    rows, text, unreadable,
};
use crate::core::script::MAX_SOURCE_BYTES;
use crate::store::api_mine::MineError;

/// `file` as JSON; Postman's dynamic names are ours too.
fn json(file: &str) -> Result<Value, MineError> {
    let file = file.trim_start_matches('\u{feff}');
    serde_json::from_str(file).map_err(|_| unreadable("not JSON"))
}

fn enabled(row: &&Value) -> bool {
    row["disabled"] != true && row["enabled"] != false
}

/// An environment or globals file's variables.
fn values(out: &mut Imported, file: &str, scope: Scope) -> Result<(), MineError> {
    let file = json(file)?;
    let list = file["values"]
        .as_array()
        .ok_or_else(|| unreadable("not a Postman environment or globals export"))?;
    for v in list.iter().filter(enabled) {
        out.variables.push(Variable {
            as_is: false,
            scope: scope.clone(),
            name: text(&v["key"]),
            value: v["value"].clone(),
            secret: v["type"] == "secret",
        });
    }
    Ok(())
}

/// The scripts of a collection, folder or request, switched off. One over the limit of a save is
/// counted as dropped.
fn scripts(out: &mut Imported, node: &Value) -> Option<ApiScripts> {
    let mut found = ApiScripts::default();
    for event in rows(&node["event"]) {
        let code = match &event["script"]["exec"] {
            Value::Array(lines) => lines.iter().map(text).collect::<Vec<_>>().join("\n"),
            other => text(other),
        };
        let into = match event["listen"].as_str() {
            Some("prerequest") => &mut found.before,
            Some("test") => &mut found.after,
            _ => continue,
        };
        if !into.is_empty() {
            into.push('\n');
        }
        into.push_str(&code);
    }
    for (text, dropped) in [
        (&mut found.before, &mut out.dropped.scripts),
        (&mut found.after, &mut out.dropped.tests),
    ] {
        if text.len() > MAX_SOURCE_BYTES {
            text.clear();
            *dropped += 1;
        }
    }
    (!found.is_empty()).then_some(found)
}

/// Auth is counted, never imported.
fn drop_auth(out: &mut Imported, node: &Value) {
    if node["auth"]["type"].as_str().is_some_and(|t| t != "noauth") {
        out.dropped.auth += 1;
    }
}

/// The URL as written. A query the object lists row by row replaces the one in the text, so a
/// switched off row stays off.
fn address(draft: &mut ApiItemDraft, url: &Value) {
    if let Value::String(raw) = url {
        draft.path = Some(raw.clone());
        return;
    }
    let join = |value: &Value, by: &str| match value {
        Value::Array(parts) => parts.iter().map(text).collect::<Vec<_>>().join(by),
        other => text(other),
    };
    let mut raw = text(&url["raw"]);
    if raw.is_empty() {
        raw = format!("{}/{}", join(&url["host"], "."), join(&url["path"], "/"));
    }
    if let Some(query) = url["query"].as_array() {
        raw.truncate(raw.find('?').unwrap_or(raw.len()));
        for q in query {
            let mut one = param(ApiParamIn::Query, &text(&q["key"]), text(&q["value"]));
            one.off = !enabled(&q);
            draft.params.push(one);
        }
    }
    for v in rows(&url["variable"]) {
        draft
            .params
            .push(param(ApiParamIn::Path, &text(&v["key"]), text(&v["value"])));
    }
    draft.path = Some(raw);
}

fn request_body(out: &mut Imported, draft: &mut ApiItemDraft, from: &Value) {
    let mode = from["mode"].as_str().unwrap_or_default();
    let made = match mode {
        "raw" => {
            let mut b = body(match from["options"]["raw"]["language"].as_str() {
                Some("json") => "application/json",
                Some("xml") => "application/xml",
                Some("html") => "text/html",
                Some("javascript") => "application/javascript",
                _ => "",
            });
            b.text = text(&from["raw"]);
            (!b.text.is_empty()).then_some(b)
        }
        "urlencoded" | "formdata" => {
            let mut b = body(if mode == "urlencoded" {
                "application/x-www-form-urlencoded"
            } else {
                "multipart/form-data"
            });
            for f in rows(&from[mode]) {
                let mut one = field(&text(&f["key"]), text(&f["value"]));
                one.off = !enabled(&f);
                if f["type"] == "file" {
                    let files = file_fields(one, &f["src"]);
                    out.dropped.files += files.len() as u32;
                    b.form.extend(files);
                    continue;
                }
                b.form.push(one);
            }
            (!b.form.is_empty()).then_some(b)
        }
        "file" => {
            let mut b = body("application/octet-stream");
            b.file = Some(file_ref(&text(&from["file"]["src"])));
            out.dropped.files += 1;
            Some(b)
        }
        "graphql" => {
            let mut b = body("application/json");
            b.graphql = Some(ApiGraphql {
                query: text(&from["graphql"]["query"]),
                variables: text(&from["graphql"]["variables"]),
                operation_name: from["graphql"]["operationName"]
                    .as_str()
                    .filter(|name| !name.is_empty())
                    .map(str::to_owned),
                init_payload: None,
            });
            Some(b)
        }
        _ => None,
    };
    draft.body = made;
}

fn headers(draft: &mut ApiItemDraft, from: &Value) {
    // A list of rows, or in old exports one text of `Name: value` lines.
    if let Value::String(lines) = from {
        for (name, value) in lines.lines().filter_map(|l| l.split_once(':')) {
            draft
                .headers
                .push(header(name.trim(), value.trim().to_owned()));
        }
        return;
    }
    for h in rows(from) {
        let mut one = header(&text(&h["key"]), text(&h["value"]));
        one.off = !enabled(&h);
        draft.headers.push(one);
    }
}

/// The items of a collection or folder, `parent` first. Depth is bounded by the JSON reader.
fn walk(out: &mut Imported, list: &Value, parent: Option<&str>) {
    for node in rows(list) {
        let scripts = scripts(out, node);
        drop_auth(out, node);
        let name = text(&node["name"]);
        if node["item"].is_array() {
            let id = format!("f{}", out.items.len());
            let mut f = folder(&name);
            f.id = Some(id.clone());
            f.parent = parent.map(str::to_owned);
            f.scripts = scripts;
            out.items.push(f);
            walk(out, &node["item"], Some(&id));
            continue;
        }
        let request = &node["request"];
        let mut draft = blank(&name);
        draft.parent = parent.map(str::to_owned);
        draft.scripts = scripts;
        match request {
            Value::String(url) => draft.path = Some(url.clone()),
            Value::Object(_) => {
                draft.method = Some(text(&request["method"]));
                address(&mut draft, &request["url"]);
                headers(&mut draft, &request["header"]);
                request_body(out, &mut draft, &request["body"]);
                drop_auth(out, request);
            }
            _ => {
                out.dropped.entries += 1;
                continue;
            }
        }
        out.items.push(draft);
    }
}

/// A collection and its environment and globals files.
pub fn read(
    collection: &str,
    environment: Option<&str>,
    globals: Option<&str>,
) -> Result<Imported, MineError> {
    let value = json(collection)?;
    if !value["info"].is_object() || !value["item"].is_array() {
        return Err(MineError::Invalid {
            field: "collection".into(),
            message: "not a Postman collection (v2.1)".into(),
        });
    }
    let mut out = Imported::default();
    let scripts = scripts(&mut out, &value);
    drop_auth(&mut out, &value);
    for v in rows(&value["variable"]).filter(enabled) {
        out.variables.push(Variable {
            as_is: false,
            scope: Scope::Every,
            name: text(&v["key"]),
            value: v["value"].clone(),
            secret: v["type"] == "secret",
        });
    }
    // The collection's own scripts run for all of it: a folder around it does that here, since the
    // API's scripts are its editors'.
    let whole = scripts.map(|scripts| {
        let mut f = folder(&text(&value["info"]["name"]));
        f.id = Some("collection".to_owned());
        f.scripts = Some(scripts);
        out.items.push(f);
        "collection"
    });
    walk(&mut out, &value["item"], whole);
    if let Some(file) = environment {
        values(&mut out, file, Scope::Active)?;
    }
    if let Some(file) = globals {
        values(&mut out, file, Scope::Every)?;
    }
    Ok(out)
}
