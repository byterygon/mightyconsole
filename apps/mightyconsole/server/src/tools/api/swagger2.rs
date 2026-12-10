//! Swagger 2.0 to the OpenAPI 3.0 shape (DOC-30 §3.3), so everything after the read knows one
//! shape: body and form parameters become `requestBody`, `definitions` `components.schemas`,
//! `host`, `basePath` and `schemes` `servers`.
//!
//! shortcut: an operation's own `schemes` are not read (servers are information only), revisit
//! when a server of the spec is ever used for a request.

use std::cell::Cell;

use serde_json::{Map, Value, json};

use super::document::{MAX_DOCUMENT_BYTES, METHODS};

type Object = Map<String, Value>;

const FORM: &str = "application/x-www-form-urlencoded";
const MULTIPART: &str = "multipart/form-data";

/// Media types read of a `consumes` or `produces`: each holds a copy of the schema in 3.0.
const MAX_MEDIA_TYPES: usize = 16;
/// What those copies may take together ([`weight`]), so that a small document that names one
/// large body many times does not fill the memory.
const MAX_COPIED: usize = 4 * MAX_DOCUMENT_BYTES;

/// What 2.0 writes beside a parameter or header and 3.0 inside its `schema`.
const SCHEMA_KEYS: [&str; 16] = [
    "type",
    "format",
    "items",
    "default",
    "enum",
    "maximum",
    "exclusiveMaximum",
    "minimum",
    "exclusiveMinimum",
    "maxLength",
    "minLength",
    "pattern",
    "maxItems",
    "minItems",
    "uniqueItems",
    "multipleOf",
];

/// `None` when the copies 3.0 needs are over [`MAX_COPIED`].
pub fn to_openapi3(from: &Object) -> Option<Object> {
    let mut to = Object::new();
    to.insert("openapi".into(), json!("3.0.3"));
    for (key, value) in from {
        match key.as_str() {
            "swagger"
            | "host"
            | "basePath"
            | "schemes"
            | "consumes"
            | "produces"
            | "paths"
            | "definitions"
            | "parameters"
            | "responses"
            | "securityDefinitions" => {}
            _ => {
                to.insert(key.clone(), value.clone());
            }
        }
    }
    to.insert("servers".into(), servers(from));
    let all = Whole {
        consumes: media_types(from.get("consumes")),
        produces: media_types(from.get("produces")),
        parameters: from.get("parameters").and_then(Value::as_object),
        left: Cell::new(Some(MAX_COPIED)),
    };
    to.insert("paths".into(), all.paths(from.get("paths")));
    let mut components = Object::new();
    if let Some(definitions) = object(from.get("definitions")) {
        components.insert(
            "schemas".into(),
            named(definitions, |schema| converted(schema.clone())),
        );
    }
    if let Some(parameters) = all.parameters {
        // Body and form ones are written out where they are used.
        let plain: Object = parameters
            .iter()
            .filter(|(_, p)| !in_body(p))
            .map(|(name, p)| (name.clone(), parameter(p)))
            .collect();
        components.insert("parameters".into(), plain.into());
    }
    if let Some(responses) = object(from.get("responses")) {
        components.insert(
            "responses".into(),
            named(responses, |r| all.response(r, &all.produces)),
        );
    }
    if let Some(schemes) = object(from.get("securityDefinitions")) {
        components.insert("securitySchemes".into(), named(schemes, security_scheme));
    }
    to.insert("components".into(), components.into());
    all.left.get().map(|_| to)
}

fn object(value: Option<&Value>) -> Option<&Object> {
    value.and_then(Value::as_object)
}

fn strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|v| v.as_str().map(str::to_owned))
        .collect()
}

fn media_types(value: Option<&Value>) -> Vec<String> {
    let mut out = strings(value);
    out.truncate(MAX_MEDIA_TYPES);
    out
}

/// About what a value takes in memory.
fn weight(value: &Value) -> usize {
    32 + match value {
        Value::String(s) => s.len(),
        Value::Array(items) => items.iter().map(weight).sum(),
        Value::Object(map) => map.iter().map(|(k, v)| 32 + k.len() + weight(v)).sum(),
        _ => 0,
    }
}

fn named(from: &Object, each: impl Fn(&Value) -> Value) -> Value {
    from.iter()
        .map(|(name, value)| (name.clone(), each(value)))
        .collect::<Object>()
        .into()
}

fn servers(from: &Object) -> Value {
    let text = |key: &str| from.get(key).and_then(Value::as_str).unwrap_or_default();
    let base = text("basePath").trim_end_matches('/');
    let host = text("host");
    let urls = if host.is_empty() {
        vec![if base.is_empty() {
            "/".into()
        } else {
            base.to_owned()
        }]
    } else {
        let schemes = strings(from.get("schemes"));
        if schemes.is_empty() {
            // The scheme the spec was read with.
            vec![format!("//{host}{base}")]
        } else {
            schemes
                .iter()
                .map(|s| format!("{s}://{host}{base}"))
                .collect()
        }
    };
    urls.into_iter().map(|url| json!({ "url": url })).collect()
}

fn location(parameter: &Value) -> &str {
    parameter["in"].as_str().unwrap_or_default()
}

fn in_body(parameter: &Value) -> bool {
    matches!(location(parameter), "body" | "formData")
}

/// What an operation inherits from the whole document.
struct Whole<'a> {
    consumes: Vec<String>,
    produces: Vec<String>,
    parameters: Option<&'a Object>,
    /// Left of [`MAX_COPIED`]; `None` once over it.
    left: Cell<Option<usize>>,
}

impl<'a> Whole<'a> {
    fn paths(&self, paths: Option<&'a Value>) -> Value {
        let Some(paths) = object(paths) else {
            return json!({});
        };
        named(paths, |item| {
            let Some(item) = item.as_object() else {
                return item.clone();
            };
            let shared = self.parameters_of(item);
            let mut out = Object::new();
            for (key, value) in item {
                if METHODS.contains(&key.as_str()) {
                    let operation = value
                        .as_object()
                        .map(|o| self.operation(o, &shared).into())
                        .unwrap_or_else(|| value.clone());
                    out.insert(key.clone(), operation);
                } else if key != "parameters" {
                    out.insert(key.clone(), value.clone());
                }
            }
            let plain: Vec<Value> = item
                .get("parameters")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter(|p| !self.target(p).is_some_and(in_body))
                .map(parameter)
                .collect();
            if !plain.is_empty() {
                out.insert("parameters".into(), plain.into());
            }
            out.into()
        })
    }

    /// The parameter itself, or the shared one its `$ref` names.
    fn target(&self, parameter: &'a Value) -> Option<&'a Value> {
        match parameter["$ref"].as_str() {
            Some(to) => self.parameters?.get(to.strip_prefix("#/parameters/")?),
            None => Some(parameter),
        }
    }

    fn parameters_of(&self, of: &'a Object) -> Vec<&'a Value> {
        of.get("parameters")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .collect()
    }

    fn operation(&self, from: &'a Object, shared: &[&'a Value]) -> Object {
        let mut out = Object::new();
        for (key, value) in from {
            if !matches!(
                key.as_str(),
                "consumes" | "produces" | "schemes" | "parameters" | "responses"
            ) {
                out.insert(key.clone(), value.clone());
            }
        }
        let or = |own: &str, all: &[String]| match from.get(own) {
            Some(list) => media_types(Some(list)),
            None => all.to_vec(),
        };
        let consumes = or("consumes", &self.consumes);
        let produces = or("produces", &self.produces);
        let own = self.parameters_of(from);
        let plain: Vec<Value> = own
            .iter()
            .filter(|p| !self.target(p).is_some_and(in_body))
            .map(|p| parameter(p))
            .collect();
        if !plain.is_empty() {
            out.insert("parameters".into(), plain.into());
        }
        // The operation's own body wins over the path's.
        let bodies = |list: &[&'a Value]| -> Vec<&'a Value> {
            list.iter()
                .filter_map(|p| self.target(p))
                .filter(|p| in_body(p))
                .collect()
        };
        let mut body = bodies(&own);
        if body.is_empty() {
            body = bodies(shared);
        }
        if let Some(body) = self.request_body(&body, &consumes) {
            out.insert("requestBody".into(), body);
        }
        let responses = object(from.get("responses"))
            .map(|r| named(r, |r| self.response(r, &produces)))
            .unwrap_or_else(|| json!({}));
        out.insert("responses".into(), responses);
        out
    }

    /// Takes `times` copies of `value` from what is left; `false` once over it.
    fn may_copy(&self, value: &Value, times: usize) -> bool {
        // Once over, nothing is weighed any more: that takes time too.
        let Some(left) = self.left.get() else {
            return false;
        };
        let left = left.checked_sub(weight(value) * times);
        self.left.set(left);
        left.is_some()
    }

    fn request_body(&self, parameters: &[&Value], consumes: &[String]) -> Option<Value> {
        if let Some(body) = parameters.iter().find(|p| location(p) == "body") {
            let types = if consumes.is_empty() {
                vec!["application/json".to_owned()]
            } else {
                consumes.to_vec()
            };
            let mut out = json!({ "content": self.content(&types, body.get("schema").unwrap_or(&Value::Null)) });
            for key in ["description", "required"] {
                if let Some(value) = body.get(key) {
                    out[key] = value.clone();
                }
            }
            return Some(out);
        }
        if parameters.is_empty() {
            return None;
        }
        let mut properties = Object::new();
        let mut required = Vec::new();
        for field in parameters {
            let Some(name) = field["name"].as_str() else {
                continue;
            };
            let mut schema = if self.may_copy(field, 1) {
                schema_of(field)
            } else {
                json!({})
            };
            if let Some(text) = field.get("description") {
                schema["description"] = text.clone();
            }
            properties.insert(name.to_owned(), schema);
            if field["required"] == true {
                required.push(json!(name));
            }
        }
        let file = parameters.iter().any(|p| p["type"] == "file");
        let mut types: Vec<String> = consumes
            .iter()
            .filter(|t| *t == MULTIPART || (*t == FORM && !file))
            .cloned()
            .collect();
        if types.is_empty() {
            types.push(if file { MULTIPART } else { FORM }.to_owned());
        }
        let mut schema = json!({ "type": "object", "properties": properties });
        let needed = !required.is_empty();
        if needed {
            schema["required"] = required.into();
        }
        Some(json!({ "content": self.content(&types, &schema), "required": needed }))
    }

    /// `schema` (as 2.0 writes it) for each media type.
    fn content(&self, types: &[String], schema: &Value) -> Value {
        if !self.may_copy(schema, types.len()) {
            return json!({});
        }
        let schema = match schema {
            Value::Null => json!({}),
            other => converted(other.clone()),
        };
        types
            .iter()
            .map(|t| (t.clone(), json!({ "schema": schema })))
            .collect::<Object>()
            .into()
    }

    fn response(&self, from: &Value, produces: &[String]) -> Value {
        if let Some(to) = from["$ref"].as_str() {
            return json!({ "$ref": moved(to) });
        }
        let Some(fields) = from.as_object() else {
            return from.clone();
        };
        let mut out: Object = fields
            .iter()
            .filter(|(key, _)| !matches!(key.as_str(), "schema" | "examples" | "headers"))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        if let Some(schema) = from.get("schema") {
            let types = if produces.is_empty() {
                vec!["application/json".to_owned()]
            } else {
                produces.to_vec()
            };
            let mut body = self.content(&types, schema);
            for (media, example) in object(from.get("examples")).into_iter().flatten() {
                body[media.as_str()]["example"] = example.clone();
            }
            out.insert("content".into(), body);
        }
        if let Some(headers) = object(from.get("headers")) {
            let headers = named(headers, |h| {
                let mut out = json!({ "schema": schema_of(h) });
                if let Some(text) = h.get("description") {
                    out["description"] = text.clone();
                }
                out
            });
            out.insert("headers".into(), headers);
        }
        out.into()
    }
}

/// The `schema` of a parameter, a form field or a header.
fn schema_of(from: &Value) -> Value {
    let mut schema = Object::new();
    for key in SCHEMA_KEYS {
        if let Some(value) = from.get(key) {
            schema.insert(key.into(), value.clone());
        }
    }
    converted(schema.into())
}

fn parameter(from: &Value) -> Value {
    if let Some(to) = from["$ref"].as_str() {
        return json!({ "$ref": moved(to) });
    }
    let Some(fields) = from.as_object() else {
        return from.clone();
    };
    let mut out: Object = fields
        .iter()
        .filter(|(key, _)| !SCHEMA_KEYS.contains(&key.as_str()) && *key != "collectionFormat")
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect();
    out.insert("schema".into(), schema_of(from));
    if from["type"] == "array" {
        let query = location(from) == "query";
        let (style, explode) = match from["collectionFormat"].as_str().unwrap_or("csv") {
            "multi" => ("form", true),
            "ssv" => ("spaceDelimited", false),
            "pipes" => ("pipeDelimited", false),
            _ if query => ("form", false),
            _ => ("simple", false),
        };
        out.insert("style".into(), json!(style));
        out.insert("explode".into(), json!(explode));
    }
    out.into()
}

fn security_scheme(from: &Value) -> Value {
    let mut out = match from["type"].as_str() {
        Some("basic") => json!({ "type": "http", "scheme": "basic" }),
        Some("oauth2") => {
            let flow = match from["flow"].as_str().unwrap_or_default() {
                "application" => "clientCredentials",
                "accessCode" => "authorizationCode",
                other => other,
            };
            let mut inner = Object::new();
            for key in ["authorizationUrl", "tokenUrl", "scopes"] {
                if let Some(value) = from.get(key) {
                    inner.insert(key.into(), value.clone());
                }
            }
            inner.entry("scopes").or_insert_with(|| json!({}));
            json!({ "type": "oauth2", "flows": { flow: inner } })
        }
        _ => return from.clone(),
    };
    if let Some(text) = from.get("description") {
        out["description"] = text.clone();
    }
    out
}

/// Where 3.0 keeps what a 2.0 reference names.
fn moved(reference: &str) -> String {
    for (from, to) in [
        ("#/definitions/", "#/components/schemas/"),
        ("#/parameters/", "#/components/parameters/"),
        ("#/responses/", "#/components/responses/"),
    ] {
        if let Some(name) = reference.strip_prefix(from) {
            return format!("{to}{name}");
        }
    }
    reference.to_owned()
}

/// A schema with 3.0's words: moved references, `type: file`, a discriminator object,
/// `x-nullable`.
fn converted(mut schema: Value) -> Value {
    let Some(map) = schema.as_object_mut() else {
        return schema;
    };
    if let Some(Value::String(to)) = map.get_mut("$ref") {
        *to = moved(to);
    }
    if map.get("type").is_some_and(|t| t == "file") {
        map.insert("type".into(), json!("string"));
        map.insert("format".into(), json!("binary"));
    }
    if let Some(Value::String(name)) = map.get("discriminator") {
        let name = name.clone();
        map.insert("discriminator".into(), json!({ "propertyName": name }));
    }
    if let Some(nullable) = map.remove("x-nullable") {
        map.insert("nullable".into(), nullable);
    }
    for (key, value) in map.iter_mut() {
        match key.as_str() {
            "properties" => {
                for property in value.as_object_mut().into_iter().flat_map(Map::values_mut) {
                    *property = converted(property.take());
                }
            }
            "items" | "additionalProperties" | "not" => *value = converted(value.take()),
            "allOf" | "anyOf" | "oneOf" => {
                for one in value.as_array_mut().into_iter().flatten() {
                    *one = converted(one.take());
                }
            }
            _ => {}
        }
    }
    schema
}

#[cfg(test)]
mod tests {
    use serde_json::{Map, Value, json};

    use super::super::document::{ReadError, from_value, resolve};

    #[test]
    fn one_large_body_named_by_many_operations_is_refused() {
        let paths: Map<String, Value> = (0..10_000)
            .map(|n| {
                let post = json!({ "post": { "parameters": [{ "$ref": "#/parameters/big" }] } });
                (format!("/p{n}"), post)
            })
            .collect();
        let doc = json!({
            "swagger": "2.0",
            "parameters": { "big": { "in": "body", "name": "b", "schema": { "description": "x".repeat(1024 * 1024) } } },
            "paths": paths,
        });
        assert!(matches!(from_value(doc), Err(ReadError::OverLimit(_))));
    }

    #[test]
    fn a_swagger_2_document_takes_the_3_0_shape() {
        let doc = from_value(json!({
            "swagger": "2.0",
            "info": { "title": "Old", "version": "1" },
            "host": "old.example", "basePath": "/api/", "schemes": ["https", "http"],
            "consumes": ["application/json"], "produces": ["application/json"],
            "tags": [{ "name": "pets" }],
            "securityDefinitions": {
                "basic": { "type": "basic" },
                "key": { "type": "apiKey", "in": "header", "name": "X-Key" },
                "app": { "type": "oauth2", "flow": "application", "tokenUrl": "https://t", "scopes": {} },
            },
            "parameters": {
                "page": { "in": "query", "name": "page", "type": "integer" },
                "pet": { "in": "body", "name": "pet", "required": true, "schema": { "$ref": "#/definitions/Pet" } },
            },
            "responses": { "Gone": { "description": "gone" } },
            "paths": {
                "/pets": {
                    "parameters": [{ "$ref": "#/parameters/page" }],
                    "get": {
                        "parameters": [{ "in": "query", "name": "ids", "type": "array", "items": { "type": "string" }, "collectionFormat": "multi" }],
                        "responses": { "200": {
                            "description": "ok",
                            "schema": { "type": "array", "items": { "$ref": "#/definitions/Pet" } },
                            "headers": { "X-Total": { "type": "integer" } },
                            "examples": { "application/json": [] },
                        } },
                    },
                    "post": { "parameters": [{ "$ref": "#/parameters/pet" }], "responses": { "410": { "$ref": "#/responses/Gone" } } },
                },
                "/pets/{id}/photo": { "put": {
                    "consumes": ["multipart/form-data"],
                    "parameters": [
                        { "in": "path", "name": "id", "type": "string", "required": true },
                        { "in": "formData", "name": "photo", "type": "file", "required": true },
                        { "in": "formData", "name": "note", "type": "string" },
                    ],
                    "responses": {},
                } },
            },
            "definitions": { "Pet": {
                "type": "object",
                "discriminator": "kind",
                "properties": {
                    "kind": { "type": "string" },
                    // A property's name is never read as a keyword.
                    "discriminator": { "type": "string", "x-nullable": true },
                    "friend": { "$ref": "#/definitions/Pet" },
                },
            } },
        }))
        .unwrap();
        assert_eq!(doc.index.openapi, "2.0");
        let urls: Vec<&str> = doc.index.servers.iter().map(|s| s.url.as_str()).collect();
        assert_eq!(urls, ["https://old.example/api", "http://old.example/api"]);
        let v = &doc.value;
        let list = &v["paths"]["/pets"]["get"];
        assert_eq!(list["parameters"][0]["explode"], true);
        assert_eq!(list["parameters"][0]["schema"]["items"]["type"], "string");
        let ok = &list["responses"]["200"];
        let schema = &ok["content"]["application/json"]["schema"];
        let to = schema["items"]["$ref"].as_str().unwrap();
        let pet = resolve(v, to).expect("the moved reference resolves");
        assert_eq!(pet["discriminator"], json!({ "propertyName": "kind" }));
        assert_eq!(
            pet["properties"]["discriminator"],
            json!({ "type": "string", "nullable": true })
        );
        assert_eq!(ok["headers"]["X-Total"]["schema"]["type"], "integer");
        assert_eq!(ok["content"]["application/json"]["example"], json!([]));
        let post = &v["paths"]["/pets"]["post"];
        assert_eq!(post["requestBody"]["required"], true);
        assert!(post.get("parameters").is_none());
        let gone = post["responses"]["410"]["$ref"].as_str().unwrap();
        assert_eq!(resolve(v, gone).unwrap()["description"], "gone");
        let page = v["paths"]["/pets"]["parameters"][0]["$ref"]
            .as_str()
            .unwrap();
        assert_eq!(resolve(v, page).unwrap()["schema"]["type"], "integer");
        let photo = &v["paths"]["/pets/{id}/photo"]["put"];
        let form = &photo["requestBody"]["content"]["multipart/form-data"]["schema"];
        assert_eq!(form["properties"]["photo"]["format"], "binary");
        assert_eq!(form["required"], json!(["photo"]));
        assert_eq!(photo["parameters"].as_array().unwrap().len(), 1);
        let schemes = &v["components"]["securitySchemes"];
        assert_eq!(schemes["basic"]["scheme"], "basic");
        assert!(schemes["app"]["flows"]["clientCredentials"].is_object());
        assert_eq!(schemes["key"]["name"], "X-Key");
    }
}
