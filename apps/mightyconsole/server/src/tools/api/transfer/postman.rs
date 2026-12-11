//! Postman: a Collection v2.1 file, with an environment and a globals file when given (DOC-30
//! §3.13). Folders stay folders, collection variables are mine for every environment, an
//! environment's go to the one imported into, and values Postman marks secret are secrets.

use serde_json::Value;

use super::super::requests::{ApiGraphql, ApiItemDraft, ApiParamIn};
use super::{
    Imported, Scope, Variable, blank, body, field, file_ref, folder, header, param, rows, text,
    unreadable,
};
use crate::store::api_mine::MineError;

/// `file` as JSON, with Postman's dynamic names written as ours.
fn json(file: &str) -> Result<Value, MineError> {
    let file = file
        .trim_start_matches('\u{feff}')
        .replace("{{$guid}}", "{{$uuid}}")
        .replace("{{$randomUUID}}", "{{$uuid}}");
    serde_json::from_str(&file).map_err(|_| unreadable("not JSON"))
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
            scope: scope.clone(),
            name: text(&v["key"]),
            value: text(&v["value"]),
            secret: v["type"] == "secret",
        });
    }
    Ok(())
}

/// Scripts and auth of a collection, folder or request: counted, never imported.
fn drop_scripts(out: &mut Imported, node: &Value) {
    for event in rows(&node["event"]) {
        let code = match &event["script"]["exec"] {
            Value::Array(lines) => lines.iter().map(text).collect::<String>(),
            other => text(other),
        };
        if code.trim().is_empty() {
            continue;
        }
        if event["listen"] == "test" {
            out.dropped.tests += 1;
        } else {
            out.dropped.scripts += 1;
        }
    }
}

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
        for q in query.iter().filter(enabled) {
            draft.params.push(param(
                ApiParamIn::Query,
                &text(&q["key"]),
                text(&q["value"]),
            ));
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
            for f in rows(&from[mode]).filter(enabled) {
                let mut one = field(&text(&f["key"]), text(&f["value"]));
                if f["type"] == "file" {
                    let path = match &f["src"] {
                        Value::Array(many) => many.first().map(text).unwrap_or_default(),
                        one => text(one),
                    };
                    one.value = String::new();
                    one.file = Some(file_ref(&path));
                    out.dropped.files += 1;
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
    for h in rows(from).filter(enabled) {
        draft
            .headers
            .push(header(&text(&h["key"]), text(&h["value"])));
    }
}

/// The items of a collection or folder, `parent` first. Depth is bounded by the JSON reader.
fn walk(out: &mut Imported, list: &Value, parent: Option<&str>) {
    for node in rows(list) {
        drop_scripts(out, node);
        drop_auth(out, node);
        let name = text(&node["name"]);
        if node["item"].is_array() {
            let id = format!("f{}", out.items.len());
            let mut f = folder(&name);
            f.id = Some(id.clone());
            f.parent = parent.map(str::to_owned);
            out.items.push(f);
            walk(out, &node["item"], Some(&id));
            continue;
        }
        let request = &node["request"];
        let mut draft = blank(&name);
        draft.parent = parent.map(str::to_owned);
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
    drop_scripts(&mut out, &value);
    drop_auth(&mut out, &value);
    for v in rows(&value["variable"]).filter(enabled) {
        out.variables.push(Variable {
            scope: Scope::Every,
            name: text(&v["key"]),
            value: text(&v["value"]),
            secret: v["type"] == "secret",
        });
    }
    walk(&mut out, &value["item"], None);
    if let Some(file) = environment {
        values(&mut out, file, Scope::Active)?;
    }
    if let Some(file) = globals {
        values(&mut out, file, Scope::Every)?;
    }
    Ok(out)
}
