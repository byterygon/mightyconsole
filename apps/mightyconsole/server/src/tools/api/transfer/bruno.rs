//! A Bruno collection exported as JSON (DOC-30 §3.16): `version: "1"` with `items`. Scripts,
//! tests, assertions and auth are dropped; an environment's variables go to the API's
//! environment of the same name.

use serde_json::Value;

use super::super::requests::{ApiGraphql, ApiItemDraft, ApiParamIn};
use super::{
    Imported, Scope, Variable, blank, body, field, file_ref, folder, header, param, rows, text,
};

fn on(row: &&Value) -> bool {
    row["enabled"] != false
}

fn has(value: &Value) -> bool {
    value.as_str().is_some_and(|s| !s.trim().is_empty())
}

fn drop_extras(out: &mut Imported, request: &Value) {
    if request["auth"]["mode"]
        .as_str()
        .is_some_and(|m| m != "none" && m != "inherit")
    {
        out.dropped.auth += 1;
    }
    if has(&request["script"]["req"]) {
        out.dropped.scripts += 1;
    }
    let tested = has(&request["tests"])
        || has(&request["script"]["res"])
        || rows(&request["assertions"]).next().is_some();
    if tested {
        out.dropped.tests += 1;
    }
}

fn request_body(out: &mut Imported, draft: &mut ApiItemDraft, from: &Value) {
    let mode = from["mode"].as_str().unwrap_or_default();
    let made = match mode {
        "json" | "text" | "xml" => {
            let mut b = body(match mode {
                "json" => "application/json",
                "xml" => "application/xml",
                _ => "text/plain",
            });
            b.text = text(&from[mode]);
            Some(b)
        }
        "formUrlEncoded" | "multipartForm" => {
            let mut b = body(if mode == "formUrlEncoded" {
                "application/x-www-form-urlencoded"
            } else {
                "multipart/form-data"
            });
            for f in rows(&from[mode]).filter(on) {
                let mut one = field(&text(&f["name"]), text(&f["value"]));
                if f["type"] == "file" {
                    let path = match &f["value"] {
                        Value::Array(many) => many.first().map(text).unwrap_or_default(),
                        one => text(one),
                    };
                    one.value = String::new();
                    one.file = Some(file_ref(&path));
                    out.dropped.files += 1;
                }
                b.form.push(one);
            }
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
        "file" => rows(&from["file"]).next().map(|f| {
            let mut b = body("application/octet-stream");
            b.file = Some(file_ref(&text(&f["filePath"])));
            out.dropped.files += 1;
            b
        }),
        _ => None,
    };
    draft.body = made;
}

fn walk(out: &mut Imported, list: &Value, parent: Option<&str>) {
    for node in rows(list) {
        let name = text(&node["name"]);
        match node["type"].as_str() {
            Some("folder") => {
                let id = format!("f{}", out.items.len());
                let mut f = folder(&name);
                f.id = Some(id.clone());
                f.parent = parent.map(str::to_owned);
                out.items.push(f);
                drop_extras(out, &node["root"]["request"]);
                walk(out, &node["items"], Some(&id));
            }
            Some("http-request" | "graphql-request") => {
                let from = &node["request"];
                let mut draft = blank(&name);
                draft.parent = parent.map(str::to_owned);
                draft.method = Some(text(&from["method"]));
                let mut url = text(&from["url"]);
                if let Some(params) = from["params"].as_array() {
                    // The rows hold the query of the URL, the switched off ones too.
                    url.truncate(url.find('?').unwrap_or(url.len()));
                    for p in params {
                        let at = if p["type"] == "path" {
                            ApiParamIn::Path
                        } else {
                            ApiParamIn::Query
                        };
                        let mut one = param(at, &text(&p["name"]), text(&p["value"]));
                        one.off = !on(&p);
                        draft.params.push(one);
                    }
                }
                draft.path = Some(url);
                for h in rows(&from["headers"]) {
                    let mut one = header(&text(&h["name"]), text(&h["value"]));
                    one.off = !on(&h);
                    draft.headers.push(one);
                }
                request_body(out, &mut draft, &from["body"]);
                drop_extras(out, from);
                out.items.push(draft);
            }
            _ => out.dropped.entries += 1,
        }
    }
}

pub fn read(value: &Value) -> Imported {
    let mut out = Imported::default();
    drop_extras(&mut out, &value["root"]["request"]);
    walk(&mut out, &value["items"], None);
    for environment in rows(&value["environments"]) {
        let at = text(&environment["name"]);
        for v in rows(&environment["variables"]).filter(on) {
            let (name, value) = (text(&v["name"]), text(&v["value"]));
            let secret = v["secret"] == true;
            // Bruno leaves a secret's value out of its export.
            if secret && value.is_empty() {
                out.to_set.push(name);
                continue;
            }
            out.variables.push(Variable {
                scope: Scope::Named(at.clone()),
                name,
                value,
                secret,
            });
        }
    }
    out
}
