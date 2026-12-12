//! A HAR 1.2 file from a browser's network tab (DOC-30 §3.16): its requests, not the page's
//! assets, and not the headers a browser adds on its own.

use serde_json::Value;

use super::{Imported, blank, body, field, file_ref, header, rows, text};

/// Chrome's `_resourceType` of what is not a call to an API.
const ASSETS: [&str; 9] = [
    "document",
    "stylesheet",
    "script",
    "image",
    "font",
    "media",
    "manifest",
    "websocket",
    "preflight",
];

pub fn read(value: &Value) -> Imported {
    let mut out = Imported::default();
    for entry in rows(&value["log"]["entries"]) {
        let kind = entry["_resourceType"].as_str().unwrap_or_default();
        let request = &entry["request"];
        let url = text(&request["url"]);
        if ASSETS.contains(&kind) || !url.starts_with("http") {
            out.dropped.entries += 1;
            continue;
        }
        let mut draft = blank("");
        draft.method = Some(text(&request["method"]));
        draft.path = Some(url);
        for h in rows(&request["headers"]) {
            let name = text(&h["name"]);
            let lower = name.to_ascii_lowercase();
            // HTTP/2's pseudo-headers, the browser's own, and an encoding we would show raw.
            if lower.starts_with(':') || lower.starts_with("sec-") || lower == "accept-encoding" {
                continue;
            }
            draft.headers.push(header(&name, text(&h["value"])));
        }
        let post = &request["postData"];
        if post.is_object() {
            let media = text(&post["mimeType"]);
            let mut made = body(&media);
            let form = media.starts_with("application/x-www-form-urlencoded")
                || media.starts_with("multipart/form-data");
            if form && rows(&post["params"]).next().is_some() {
                // The boundary of the browser's multipart is not the one we send.
                made.media_type = media.split(';').next().unwrap_or_default().to_owned();
                for p in rows(&post["params"]) {
                    let mut one = field(&text(&p["name"]), text(&p["value"]));
                    if let Some(path) = p["fileName"].as_str() {
                        one.value = String::new();
                        one.file = Some(file_ref(path));
                        out.dropped.files += 1;
                    }
                    made.form.push(one);
                }
                // Our send writes the header, with its own boundary.
                draft
                    .headers
                    .retain(|h| !h.name.eq_ignore_ascii_case("content-type"));
            } else {
                made.text = text(&post["text"]);
            }
            draft.body = Some(made);
        }
        out.items.push(draft);
    }
    out
}
