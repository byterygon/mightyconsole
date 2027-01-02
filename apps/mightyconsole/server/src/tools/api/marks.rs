//! How a request of mine (or a sample) fits the current spec (DOC-30 §3.5). A request keeps what
//! the person typed; it is matched again every time it is shown, so a sync rewrites nothing and
//! nothing typed is lost. The server works the marks out, so every client shows the same ones.
//!
//! - The endpoint: the same key; else the same `operationId` on exactly one endpoint (moved);
//!   else the request is not in the spec.
//! - Each field by where it goes and its name: new in the spec, removed from it, or retyped
//!   against the **basis**, the types the request was saved against ([`basis`]), so the marks
//!   need no old spec version.
//! - The body: a JSON body property by property against the media type's schema (a part under
//!   `oneOf`, `anyOf` or a discriminator as a whole: "can't check this part"); a form body by
//!   field name; any body whose media type the endpoint no longer accepts.

use std::collections::{BTreeMap, BTreeSet};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use ts_rs::TS;

use super::changes::{followed, kind};
use super::document::{Operation, operations};
use super::requests::{ApiItem, ApiItemKind, ApiParamIn};

/// Schema properties read per body (a huge schema is checked as far as this).
const MAX_SHAPE: usize = 2000;
const MAX_SHAPE_DEPTH: usize = 12;
/// Marks listed per request.
const MAX_MARKS: usize = 200;

/// The types a request was saved against (DOC-30 §3.5): set by the server at each save from the
/// current spec, never by the client.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiBasis {
    /// The endpoint's `operationId` then: how a moved endpoint is found again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub operation_id: Option<String>,
    /// `<in>:<name>` to the parameter's type.
    #[serde(default)]
    pub fields: BTreeMap<String, String>,
    /// The body's properties (`/user/name`, an array's items as `*`, form fields `/<name>`) to
    /// their type, for the media type the request had.
    #[serde(default)]
    pub body: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiMatchState {
    /// Its endpoint key is in the spec.
    Attached,
    /// Found again by its `operationId` under another key.
    Moved,
    /// Kept as typed and sendable as a request outside the spec.
    NotInSpec,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMatch {
    pub state: ApiMatchState,
    /// The endpoint it is attached to now.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub key: Option<String>,
    /// For a moved one: the key it was saved under.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub was: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiMarkKind {
    /// New in the spec: an empty row (or a property to insert), nothing sent.
    New,
    /// Not in the spec any more: kept, sent only with Send anyway.
    Removed,
    /// The spec now expects another type (`expected`): kept and sent, with the mark.
    Retyped,
    /// The endpoint no longer accepts the body's media type.
    MediaType,
    /// Under `oneOf`, `anyOf` or a discriminator: checked as a whole.
    Uncheckable,
}

/// A field of a request that does not fit the current spec as it did.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMark {
    /// `<in>:<name>` for a parameter, `body:<path>` for a JSON body property (`body:/user/name`,
    /// `body:` the body itself), `form:<name>` for a form field.
    pub field: String,
    pub kind: ApiMarkKind,
    /// A new field the spec requires.
    pub required: bool,
    /// What the spec expects now, for Retyped.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub expected: Option<String>,
    /// A new path parameter in the place of a removed one: its old name, whose value one click
    /// copies across.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub was: Option<String>,
}

/// How a request fits the current spec.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiFit {
    #[serde(rename = "match")]
    pub endpoint: ApiMatch,
    pub marks: Vec<ApiMark>,
    /// More marks than listed.
    pub more: bool,
}

impl ApiFit {
    pub fn not_in_spec() -> ApiFit {
        ApiFit {
            endpoint: ApiMatch {
                state: ApiMatchState::NotInSpec,
                key: None,
                was: None,
            },
            marks: Vec::new(),
            more: false,
        }
    }
}

pub(super) struct Param {
    pub required: bool,
    pub kind: String,
}

/// The parameters of an operation by `<in>:<name>`, the operation's replacing the path's.
pub(super) fn params(root: &Value, op: &Operation<'_>) -> BTreeMap<String, Param> {
    fn list(from: Option<&Value>) -> impl Iterator<Item = &Value> {
        from.and_then(Value::as_array)
            .into_iter()
            .flatten()
            .take(500)
    }
    let mut out = BTreeMap::new();
    for p in list(op.item.get("parameters")).chain(list(op.operation.get("parameters"))) {
        let Some(p) = followed(root, p) else { continue };
        let (Some(at), Some(name)) = (p["in"].as_str(), p["name"].as_str()) else {
            continue;
        };
        let schema = p.get("schema").or_else(|| {
            let media = p["content"].as_object()?.values().next()?;
            media.get("schema")
        });
        out.insert(
            format!("{at}:{name}"),
            Param {
                required: at == "path" || p["required"] == Value::Bool(true),
                kind: schema.map_or_else(|| "any".into(), |s| kind(root, s, 0)),
            },
        );
    }
    out
}

/// The media type without its parameters, in lower case.
fn essence(media: &str) -> String {
    media
        .split(';')
        .next()
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

fn is_json(media: &str) -> bool {
    let m = essence(media);
    m == "application/json" || m.ends_with("+json")
}

fn is_form(media: &str) -> bool {
    matches!(
        essence(media).as_str(),
        "application/x-www-form-urlencoded" | "multipart/form-data"
    )
}

/// The request body's `content` of an operation, `None` when it declares no body.
fn content<'a>(root: &'a Value, op: &Operation<'a>) -> Option<&'a Map<String, Value>> {
    followed(root, op.operation.get("requestBody")?)?["content"].as_object()
}

/// The entry of `content` for `media`: the same type, else its major type with any subtype, else
/// any media type.
fn media_entry<'a>(content: &'a Map<String, Value>, media: &str) -> Option<&'a Value> {
    let want = essence(media);
    let major = want.split('/').next().unwrap_or_default().to_owned();
    let find = |test: &dyn Fn(&str) -> bool| {
        content
            .iter()
            .find(|(k, _)| test(&essence(k)))
            .map(|(_, v)| v)
    };
    find(&|k| k == want)
        .or_else(|| find(&|k| k == format!("{major}/*")))
        .or_else(|| find(&|k| k == "*/*"))
}

/// The properties a schema describes, by path, with what each object requires and the parts
/// that are checked only as a whole.
#[derive(Default)]
struct Shape {
    kinds: BTreeMap<String, String>,
    required: BTreeMap<String, BTreeSet<String>>,
    open: BTreeSet<String>,
}

pub(super) fn escape(name: &str) -> String {
    name.replace('~', "~0").replace('/', "~1")
}

impl Shape {
    fn of(root: &Value, schema: &Value) -> Shape {
        let mut out = Shape::default();
        out.read(root, schema, "", 0);
        out
    }

    fn read(&mut self, root: &Value, schema: &Value, path: &str, depth: usize) {
        let Some(s) = followed(root, schema) else {
            return;
        };
        if depth > MAX_SHAPE_DEPTH || self.kinds.len() >= MAX_SHAPE {
            return;
        }
        if s.get("oneOf").is_some() || s.get("anyOf").is_some() || s.get("discriminator").is_some()
        {
            self.open.insert(path.to_owned());
            return;
        }
        for part in s["allOf"].as_array().into_iter().flatten() {
            self.read(root, part, path, depth + 1);
        }
        for (name, sub) in s["properties"].as_object().into_iter().flatten() {
            let at = format!("{path}/{}", escape(name));
            self.kinds.insert(at.clone(), kind(root, sub, 0));
            self.read(root, sub, &at, depth + 1);
        }
        let required = s["required"].as_array().into_iter().flatten();
        let required = required.filter_map(Value::as_str).map(str::to_owned);
        self.required
            .entry(path.to_owned())
            .or_default()
            .extend(required);
        if let Some(items) = s.get("items") {
            self.read(root, items, &format!("{path}/*"), depth + 1);
        }
    }

    /// The part checked as a whole that covers `path`.
    fn open_over(&self, path: &str) -> Option<&String> {
        self.open
            .iter()
            .find(|o| path == o.as_str() || path.starts_with(&format!("{o}/")))
    }
}

/// The property paths of a JSON value (arrays by `*`), and the objects among them.
fn paths_of(
    value: &Value,
    path: &str,
    props: &mut BTreeSet<String>,
    objects: &mut BTreeSet<String>,
) {
    if props.len() >= MAX_SHAPE {
        return;
    }
    match value {
        Value::Object(map) => {
            objects.insert(path.to_owned());
            for (name, sub) in map {
                let at = format!("{path}/{}", escape(name));
                props.insert(at.clone());
                paths_of(sub, &at, props, objects);
            }
        }
        Value::Array(items) => {
            for item in items {
                paths_of(item, &format!("{path}/*"), props, objects);
            }
        }
        _ => {}
    }
}

/// The schema of `item`'s body in `op`, when its media type is JSON or a form.
fn body_schema<'a>(root: &'a Value, op: &Operation<'a>, item: &ApiItem) -> Option<&'a Value> {
    let body = item.body.as_ref()?;
    if !is_json(&body.media_type) && !is_form(&body.media_type) {
        return None;
    }
    media_entry(content(root, op)?, &body.media_type)?.get("schema")
}

/// The endpoint `item` matches in `root`, with the key it was saved under when it moved.
pub(super) fn matched<'a>(
    root: &'a Value,
    item: &ApiItem,
) -> Option<(Operation<'a>, Option<String>)> {
    let key = item.endpoint.as_deref()?;
    if let Some(op) = operations(root).find(|o| o.key == key) {
        return Some((op, None));
    }
    let id = item.basis.as_ref()?.operation_id.as_deref()?;
    let mut same = operations(root).filter(|o| o.operation["operationId"].as_str() == Some(id));
    let op = same.next()?;
    same.next().is_none().then(|| (op, Some(key.to_owned())))
}

/// The basis of `item` against `root` (DOC-30 §3.5): what a later "retyped" is measured against.
/// A request whose key is not in `root` keeps the basis it had (a moved one until it is attached
/// by hand, so its marks stay).
pub fn basis(root: Option<&Value>, item: &ApiItem) -> Option<ApiBasis> {
    let Some(root) = root else {
        return item.basis.clone();
    };
    let Some(op) = item
        .endpoint
        .as_deref()
        .and_then(|key| operations(root).find(|o| o.key == key))
    else {
        return item.basis.clone();
    };
    Some(ApiBasis {
        operation_id: op.operation["operationId"].as_str().map(str::to_owned),
        fields: params(root, &op)
            .into_iter()
            .map(|(k, p)| (k, p.kind))
            .collect(),
        body: body_schema(root, &op, item)
            .map(|s| Shape::of(root, s).kinds)
            .unwrap_or_default(),
    })
}

/// The names of a path template's parameters, in order.
pub(super) fn path_names(path: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut rest = path;
    while let Some(open) = rest.find('{') {
        let Some(close) = rest[open..].find('}') else {
            break;
        };
        out.push(&rest[open + 1..open + close]);
        rest = &rest[open + close + 1..];
    }
    out
}

fn mark(field: String, kind: ApiMarkKind) -> ApiMark {
    ApiMark {
        field,
        kind,
        required: false,
        expected: None,
        was: None,
    }
}

/// How `item` fits the spec `root` (none: no copy yet, so every request is outside the spec).
pub fn fit(root: Option<&Value>, item: &ApiItem) -> ApiFit {
    if item.kind == ApiItemKind::Folder {
        return ApiFit::not_in_spec();
    }
    let Some(root) = root else {
        return ApiFit::not_in_spec();
    };
    let Some((op, was)) = matched(root, item) else {
        return ApiFit::not_in_spec();
    };
    let empty = ApiBasis::default();
    let basis = item.basis.as_ref().unwrap_or(&empty);
    let mut marks = Vec::new();

    // The fields, by where they go and their name.
    let spec = params(root, &op);
    let typed: BTreeMap<String, ApiParamIn> = item
        .params
        .iter()
        .map(|p| (format!("{}:{}", p.location.as_str(), p.name), p.location))
        .collect();
    let old_path = path_names(item.path.as_deref().unwrap_or_default());
    let new_path = path_names(op.path);
    for (field, p) in &spec {
        if typed.contains_key(field) {
            if let Some(before) = basis.fields.get(field)
                && *before != p.kind
            {
                marks.push(ApiMark {
                    expected: Some(p.kind.clone()),
                    ..mark(field.clone(), ApiMarkKind::Retyped)
                });
            }
            continue;
        }
        // A field the spec already had when this request was saved, and that I left empty, is not new.
        if basis.fields.contains_key(field) {
            continue;
        }
        // A path parameter renamed: the old name in the same place, typed and gone.
        let renamed = field.strip_prefix("path:").and_then(|name| {
            let at = new_path.iter().position(|n| *n == name)?;
            let old = old_path.get(at)?;
            let key = format!("path:{old}");
            (typed.contains_key(&key) && !spec.contains_key(&key)).then(|| (*old).to_owned())
        });
        marks.push(ApiMark {
            required: p.required,
            was: renamed,
            ..mark(field.clone(), ApiMarkKind::New)
        });
    }
    // A parameter I added to the endpoint was never the spec's: nothing was removed.
    let added = |field: &str| {
        !basis.fields.contains_key(field)
            && item
                .params
                .iter()
                .any(|p| p.send_anyway && format!("{}:{}", p.location.as_str(), p.name) == field)
    };
    for field in typed.keys().filter(|f| !spec.contains_key(*f) && !added(f)) {
        marks.push(mark(field.clone(), ApiMarkKind::Removed));
    }

    // The body.
    if let Some(body) = &item.body {
        let accepted = content(root, &op).and_then(|c| media_entry(c, &body.media_type));
        match accepted {
            None => marks.push(mark("body:".into(), ApiMarkKind::MediaType)),
            Some(entry) => {
                let shape = entry
                    .get("schema")
                    .map(|s| Shape::of(root, s))
                    .unwrap_or_default();
                if is_json(&body.media_type)
                    && let Ok(value) = serde_json::from_str::<Value>(&body.text)
                {
                    let (mut props, mut objects) = (BTreeSet::new(), BTreeSet::new());
                    paths_of(&value, "", &mut props, &mut objects);
                    body_marks(&shape, basis, &props, &objects, "body:", &mut marks);
                } else if is_form(&body.media_type) {
                    let props: BTreeSet<String> = body
                        .form
                        .iter()
                        .map(|f| format!("/{}", escape(&f.name)))
                        .collect();
                    let objects = BTreeSet::from([String::new()]);
                    let mut form = Vec::new();
                    body_marks(&shape, basis, &props, &objects, "", &mut form);
                    for mut m in form {
                        m.field = format!("form:{}", m.field.trim_start_matches('/'));
                        marks.push(m);
                    }
                }
            }
        }
    }
    let more = marks.len() > MAX_MARKS;
    marks.truncate(MAX_MARKS);
    ApiFit {
        endpoint: ApiMatch {
            state: if was.is_some() {
                ApiMatchState::Moved
            } else {
                ApiMatchState::Attached
            },
            key: Some(op.key),
            was,
        },
        marks,
        more,
    }
}

/// The marks of a body's properties `props` (the objects among them `objects`) against `shape`.
fn body_marks(
    shape: &Shape,
    basis: &ApiBasis,
    props: &BTreeSet<String>,
    objects: &BTreeSet<String>,
    prefix: &str,
    marks: &mut Vec<ApiMark>,
) {
    let mut open = BTreeSet::new();
    for path in props {
        if let Some(o) = shape.open_over(path) {
            if open.insert(o.clone()) {
                marks.push(mark(format!("{prefix}{o}"), ApiMarkKind::Uncheckable));
            }
            continue;
        }
        match (basis.body.get(path), shape.kinds.get(path)) {
            (Some(_), None) => marks.push(mark(format!("{prefix}{path}"), ApiMarkKind::Removed)),
            (Some(before), Some(now)) if before != now => marks.push(ApiMark {
                expected: Some(now.clone()),
                ..mark(format!("{prefix}{path}"), ApiMarkKind::Retyped)
            }),
            _ => {}
        }
    }
    for object in objects {
        if shape.open_over(object).is_some() {
            continue;
        }
        for name in shape.required.get(object).into_iter().flatten() {
            let path = format!("{object}/{}", escape(name));
            if !props.contains(&path) && !basis.body.contains_key(&path) {
                marks.push(ApiMark {
                    required: true,
                    ..mark(format!("{prefix}{path}"), ApiMarkKind::New)
                });
            }
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::tools::api::requests::{ApiAuthChoice, ApiBody, ApiFormField, ApiParamValue};
    use serde_json::json;

    fn param(location: ApiParamIn, name: &str, value: &str) -> ApiParamValue {
        ApiParamValue {
            location,
            name: name.into(),
            value: value.into(),
            send_anyway: false,
            off: false,
        }
    }

    pub(crate) fn request(key: &str, path: &str, params: Vec<ApiParamValue>) -> ApiItem {
        ApiItem {
            id: "r".into(),
            kind: ApiItemKind::Request,
            name: "r".into(),
            protocol: Default::default(),
            parent: None,
            endpoint: Some(key.into()),
            method: key.split(' ').next().map(str::to_owned),
            path: Some(path.into()),
            params,
            headers: Vec::new(),
            body: None,
            auth: ApiAuthChoice::Inherit,
            variables: BTreeMap::new(),
            timeout_ms: None,
            settings: None,
            after: Vec::new(),
            scripts: None,
            notes: None,
            tags: Vec::new(),
            from_sample: None,
            wsdl: None,
            websocket: None,
            position: None,
            basis: None,
            etag: String::new(),
            created_at: 0,
            updated_at: 0,
        }
    }

    /// A spec with `GET <path>` whose parameters are `params` (`[in, name, type, required]`).
    fn spec(path: &str, op_id: &str, params: &[(&str, &str, &str, bool)]) -> Value {
        let params: Vec<Value> = params
            .iter()
            .map(|(at, name, ty, required)| {
                json!({ "in": at, "name": name, "required": required, "schema": { "type": ty } })
            })
            .collect();
        json!({ "openapi": "3.1.0", "paths": { path: { "get": {
            "operationId": op_id, "parameters": params } } } })
    }

    /// `item` saved against `before`, then fitted to `after`.
    fn fit_after(before: &Value, after: &Value, mut item: ApiItem) -> ApiFit {
        item.basis = basis(Some(before), &item);
        fit(Some(after), &item)
    }

    fn v1() -> Value {
        spec(
            "/users/{id}",
            "getUser",
            &[
                ("path", "id", "string", true),
                ("query", "limit", "string", false),
            ],
        )
    }

    fn typed() -> ApiItem {
        request(
            "GET /users/{}",
            "/users/{id}",
            vec![
                param(ApiParamIn::Path, "id", "7"),
                param(ApiParamIn::Query, "limit", "10"),
            ],
        )
    }

    #[test]
    fn row_1_in_the_spec_and_in_my_request_shows_as_typed() {
        let got = fit_after(&v1(), &v1(), typed());
        assert_eq!(got.endpoint.state, ApiMatchState::Attached);
        assert_eq!(got.marks, []);
    }

    #[test]
    fn row_2_new_in_the_spec_is_an_empty_row_marked_new_and_required_when_it_is() {
        let v2 = spec(
            "/users/{id}",
            "getUser",
            &[
                ("path", "id", "string", true),
                ("query", "limit", "string", false),
                ("header", "X-Tenant", "string", true),
                ("query", "expand", "string", false),
            ],
        );
        let got = fit_after(&v1(), &v2, typed());
        assert_eq!(
            got.marks,
            [
                ApiMark {
                    required: true,
                    ..mark("header:X-Tenant".into(), ApiMarkKind::New)
                },
                mark("query:expand".into(), ApiMarkKind::New),
            ]
        );
    }

    #[test]
    fn a_field_i_left_empty_is_new_only_when_the_spec_added_it_after_i_saved() {
        let v1 = spec(
            "/users/{id}",
            "getUser",
            &[
                ("path", "id", "string", true),
                ("query", "limit", "string", false),
                ("header", "X-Request-Id", "string", false),
            ],
        );
        let item = typed();
        // The same spec again, and one that adds a field: only the added one is new.
        assert_eq!(fit_after(&v1, &v1, item.clone()).marks, []);
        let v2 = spec(
            "/users/{id}",
            "getUser",
            &[
                ("path", "id", "string", true),
                ("query", "limit", "string", false),
                ("header", "X-Request-Id", "string", false),
                ("query", "region", "string", true),
            ],
        );
        assert_eq!(
            fit_after(&v1, &v2, item).marks,
            [ApiMark {
                required: true,
                ..mark("query:region".into(), ApiMarkKind::New)
            }]
        );
    }

    #[test]
    fn row_3_removed_from_the_spec_is_kept_and_marked() {
        let v2 = spec("/users/{id}", "getUser", &[("path", "id", "string", true)]);
        let item = typed();
        let got = fit_after(&v1(), &v2, item.clone());
        assert_eq!(
            got.marks,
            [mark("query:limit".into(), ApiMarkKind::Removed)]
        );
        assert_eq!(item.params.len(), 2, "nothing typed is dropped");
        // One I added to the endpoint was never the spec's: nothing to mark.
        let mut mine = typed();
        mine.params.push(param(ApiParamIn::Query, "trace", "1"));
        mine.params.last_mut().unwrap().send_anyway = true;
        assert_eq!(fit_after(&v1(), &v1(), mine).marks, []);
    }

    #[test]
    fn row_4_type_changed_is_kept_and_says_what_the_spec_expects() {
        let v2 = spec(
            "/users/{id}",
            "getUser",
            &[
                ("path", "id", "string", true),
                ("query", "limit", "integer", false),
            ],
        );
        let got = fit_after(&v1(), &v2, typed());
        assert_eq!(
            got.marks,
            [ApiMark {
                expected: Some("integer".into()),
                ..mark("query:limit".into(), ApiMarkKind::Retyped)
            }]
        );
        // Saved again against v2, the mark goes: the person saw the new type.
        let mut again = typed();
        again.basis = basis(Some(&v2), &again);
        assert_eq!(fit(Some(&v2), &again).marks, []);
    }

    #[test]
    fn row_5_a_renamed_path_parameter_is_removed_and_new_with_the_old_name() {
        let v2 = spec(
            "/users/{userId}",
            "getUser",
            &[
                ("path", "userId", "string", true),
                ("query", "limit", "string", false),
            ],
        );
        let got = fit_after(&v1(), &v2, typed());
        assert_eq!(got.endpoint.state, ApiMatchState::Attached, "the same key");
        assert_eq!(
            got.marks,
            [
                ApiMark {
                    required: true,
                    was: Some("id".into()),
                    ..mark("path:userId".into(), ApiMarkKind::New)
                },
                mark("path:id".into(), ApiMarkKind::Removed),
            ]
        );
    }

    #[test]
    fn an_endpoint_is_found_by_key_then_by_operation_id_else_not_in_the_spec() {
        let moved = spec(
            "/v2/users/{id}",
            "getUser",
            &[("path", "id", "string", true)],
        );
        let got = fit_after(&v1(), &moved, typed());
        assert_eq!(got.endpoint.state, ApiMatchState::Moved);
        assert_eq!(got.endpoint.key.as_deref(), Some("GET /v2/users/{}"));
        assert_eq!(got.endpoint.was.as_deref(), Some("GET /users/{}"));
        assert_eq!(
            got.marks,
            [mark("query:limit".into(), ApiMarkKind::Removed)]
        );
        // Two endpoints with that operationId: neither is followed.
        let mut twice = moved.clone();
        twice["paths"]["/v3/users/{id}"] = twice["paths"]["/v2/users/{id}"].clone();
        let got = fit_after(&v1(), &twice, typed());
        assert_eq!(got.endpoint.state, ApiMatchState::NotInSpec);
        // Gone: kept and outside the spec, with no field marks.
        let gone = spec("/health", "health", &[]);
        assert_eq!(fit_after(&v1(), &gone, typed()), ApiFit::not_in_spec());
        // No copy yet: every request is outside the spec.
        assert_eq!(fit(None, &typed()), ApiFit::not_in_spec());
    }

    fn with_body(schema: Value, media: &str) -> Value {
        json!({ "openapi": "3.1.0", "paths": { "/users": { "post": {
            "operationId": "addUser",
            "requestBody": { "content": { media: { "schema": schema } } } } } } })
    }

    fn post(text: &str) -> ApiItem {
        let mut item = request("POST /users", "/users", Vec::new());
        item.body = Some(ApiBody {
            file: None,
            graphql: None,
            media_type: "application/json; charset=utf-8".into(),
            text: text.into(),
            form: Vec::new(),
        });
        item
    }

    #[test]
    fn a_json_body_is_checked_property_by_property() {
        let v1 = with_body(
            json!({ "type": "object", "properties": {
                "name": { "type": "string" }, "age": { "type": "string" },
                "nick": { "type": "string" },
                "pet": { "oneOf": [{ "type": "string" }, { "type": "integer" }] } } }),
            "application/json",
        );
        let v2 = with_body(
            json!({ "type": "object", "required": ["name", "email"], "properties": {
                "name": { "type": "string" }, "age": { "type": "integer" },
                "email": { "type": "string" },
                "pet": { "oneOf": [{ "type": "string" }, { "type": "integer" }] } } }),
            "application/json",
        );
        let item = post(r#"{ "name": "a", "age": "3", "nick": "n", "pet": { "kind": "cat" } }"#);
        let got = fit_after(&v1, &v2, item);
        assert_eq!(
            got.marks,
            [
                ApiMark {
                    expected: Some("integer".into()),
                    ..mark("body:/age".into(), ApiMarkKind::Retyped)
                },
                mark("body:/nick".into(), ApiMarkKind::Removed),
                mark("body:/pet".into(), ApiMarkKind::Uncheckable),
                ApiMark {
                    required: true,
                    ..mark("body:/email".into(), ApiMarkKind::New)
                },
            ]
        );
        // A media type the endpoint no longer takes.
        let xml = with_body(json!({}), "application/xml");
        let got = fit_after(&v1, &xml, post("{}"));
        assert_eq!(got.marks, [mark("body:".into(), ApiMarkKind::MediaType)]);
    }

    #[test]
    fn a_form_body_is_matched_by_field_name() {
        let schema = |props: Value| json!({ "type": "object", "properties": props });
        let v1 = with_body(
            schema(json!({ "a": { "type": "string" }, "b": { "type": "string" } })),
            "application/x-www-form-urlencoded",
        );
        let v2 = with_body(
            schema(json!({ "a": { "type": "integer" } })),
            "application/x-www-form-urlencoded",
        );
        let mut item = post("");
        item.body = Some(ApiBody {
            file: None,
            graphql: None,
            media_type: "application/x-www-form-urlencoded".into(),
            text: String::new(),
            form: vec![
                ApiFormField {
                    off: false,
                    file: None,
                    name: "a".into(),
                    value: "1".into(),
                },
                ApiFormField {
                    off: false,
                    file: None,
                    name: "b".into(),
                    value: "2".into(),
                },
            ],
        });
        let got = fit_after(&v1, &v2, item);
        assert_eq!(
            got.marks,
            [
                ApiMark {
                    expected: Some("integer".into()),
                    ..mark("form:a".into(), ApiMarkKind::Retyped)
                },
                mark("form:b".into(), ApiMarkKind::Removed),
            ]
        );
    }
}
