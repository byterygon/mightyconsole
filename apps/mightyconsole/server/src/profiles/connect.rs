//! Connecting with a stored profile (DOC-25 §3.4.7): the connect profile of each tool, built on
//! the server from the record and its secrets, as the browser built it until now (each tool's
//! `toConnect` in `ui/src/tools`). Only the secrets the chosen authentication uses go in.
//!
//! - `<tool>.connect { profileId }`: a profile the caller may use (its owner, or `<tool>.read`
//!   on a shared one); the stored secrets are opened for the connection.
//! - `<tool>.test { draft, basedOn? }`: the profile form's draft, for those who may keep
//!   profiles (`profiles.personal` or `profiles.manage`). Its secrets are used for this call only.
//!   The stored secrets of `basedOn` fill the ones it leaves empty only when the caller may edit
//!   `basedOn` and the draft keeps the target fields of their group (§3.4.8): a draft pointing at
//!   another server gets no stored secret.

use std::collections::BTreeMap;

use security_types::{Principal, TargetRef};
use serde_json::{Map, Value, json};

use super::routes::Resolution;
use super::spec::{self, ToolSpec};
use super::table::StoredProfile;
use super::tree::{LineMethod, Parent, Thing};
use super::{ProfileError, ProfileService, check_record, check_secrets, target_of};
use crate::core::stored::{Resolved, ServedCodec, StoredProfiles, TestDraft};
use crate::core::{ToolError, ToolErrorKind};
use crate::secrets::{Owner as SecretOwner, Secret};

/// A record and its secrets, as a tool's connect profile is built from.
pub struct View<'a> {
    pub id: Option<&'a str>,
    pub name: &'a str,
    pub fields: &'a Value,
    pub extras: &'a Value,
    pub secrets: &'a BTreeMap<String, Secret>,
}

fn text(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

/// A trimmed, non-empty string, or `null`.
fn trimmed(v: &Value) -> Value {
    match text(v).trim() {
        "" => Value::Null,
        s => Value::String(s.to_owned()),
    }
}

/// A non-empty string as it is, or `null`.
fn non_empty(v: &Value) -> Value {
    match text(v) {
        "" => Value::Null,
        s => Value::String(s.to_owned()),
    }
}

fn array_or(v: &Value, default: Value) -> Value {
    if v.is_array() { v.clone() } else { default }
}

impl View<'_> {
    fn field(&self, path: &str) -> &Value {
        spec::at(self.fields, path)
    }

    fn extra(&self, key: &str) -> &Value {
        self.extras.get(key).unwrap_or(&Value::Null)
    }

    /// A stored secret as text, `null` when unset (or not UTF-8, which no form stores).
    fn secret(&self, path: &str) -> Value {
        match self.secrets.get(path).and_then(Secret::as_str) {
            Some(s) if !s.is_empty() => Value::String(s.to_owned()),
            _ => Value::Null,
        }
    }

    fn secret_trimmed(&self, path: &str) -> Value {
        match self
            .secrets
            .get(path)
            .and_then(Secret::as_str)
            .map(str::trim)
        {
            Some(s) if !s.is_empty() => Value::String(s.to_owned()),
            _ => Value::Null,
        }
    }
}

/// The connect profile of `tool` (its `Connect<Tool>Profile` as JSON).
pub fn connect_profile(tool: &str, view: &View<'_>) -> Result<Value, ProfileError> {
    match tool {
        "echo" => Ok(echo(view)),
        "nats" => Ok(nats(view)),
        "kafka" => Ok(kafka(view)),
        "temporal" => Ok(temporal(view)),
        "docker" => Ok(docker(view)),
        "langgraph" => Ok(langgraph(view)),
        "k8s" => Ok(k8s(view)),
        "api" => Ok(api(view)),
        "db" => Ok(db(view)),
        "rabbitmq" => Ok(rabbitmq(view)),
        other => Err(ProfileError::Invalid {
            field: "tool".into(),
            message: format!("{other} has no connect profile"),
        }),
    }
}

/// An API (DOC-30 §3.1): what fetching its spec and reaching its environments needs, with each
/// environment's shared variables and the API's own credential per security scheme (its secrets
/// `environments.<id>.schemes.<scheme>`), which a send adds when the person has none of their own.
fn api(v: &View<'_>) -> Value {
    let link = v.field("spec");
    let spec = if link.is_object() {
        let credential = match text(&link["credential"]) {
            c @ ("basic" | "header") => c,
            _ => "none",
        };
        json!({
            "link": text(&link["link"]).trim(),
            "credential": credential,
            "username": trimmed(&link["username"]),
            "headerName": trimmed(&link["headerName"]),
            "definition": non_empty(&link["definition"]),
            "secret": if credential == "none" { Value::Null } else { v.secret("spec.secret") },
        })
    } else {
        Value::Null
    };
    let schema = v.field("schema");
    let schema = match text(&schema["credential"]) {
        credential @ ("basic" | "header") => json!({
            "credential": credential,
            "username": trimmed(&schema["username"]),
            "headerName": trimmed(&schema["headerName"]),
            "secret": v.secret("schema.secret"),
        }),
        _ => Value::Null,
    };
    let environments: Vec<Value> = v
        .field("environments")
        .as_array()
        .into_iter()
        .flatten()
        .map(|e| {
            let prefix = format!("environments.{}.schemes.", text(&e["id"]));
            let schemes: Map<String, Value> = v
                .secrets
                .keys()
                .filter_map(|field| field.strip_prefix(&prefix))
                .filter_map(|scheme| {
                    let value = v.secret(&format!("{prefix}{scheme}"));
                    (!value.is_null()).then(|| (scheme.to_owned(), value))
                })
                .collect();
            json!({
                "id": e["id"],
                "name": e["name"],
                "baseUrl": text(&e["baseUrl"]).trim(),
                "grpcUrl": trimmed(&e["grpcUrl"]),
                "graphqlUrl": trimmed(&e["graphqlUrl"]),
                "subscriptionUrl": trimmed(&e["subscriptionUrl"]),
                "protected": e["protected"] == Value::Bool(true),
                "variables": if e["variables"].is_object() { e["variables"].clone() } else { json!({}) },
                "base": e["base"],
                "schemes": schemes,
                "logins": if e["logins"].is_object() { e["logins"].clone() } else { json!({}) },
            })
        })
        .collect();
    let tls_hosts: Vec<Value> = crate::tools::api::hosts::entries(v.fields)
        .map(|(host, e)| {
            json!({
                "host": host,
                "caPem": non_empty(&e["caPem"]),
                "serverName": non_empty(&e["serverName"]),
                "clientCertPem": non_empty(&e["clientCertPem"]),
                "clientKeyPem": v.secret(&crate::tools::api::hosts::key_field(host)),
            })
        })
        .collect();
    json!({
        "name": v.name,
        "spec": spec,
        "schema": schema,
        "environments": environments,
        "variables": if v.field("variables").is_object() { v.field("variables").clone() } else { json!({}) },
        "tls": {
            "caPem": non_empty(v.field("tls.caPem")),
            "serverName": non_empty(v.field("tls.serverName")),
            "clientCertPem": non_empty(v.field("tls.clientCertPem")),
            "clientKeyPem": v.secret("tls.clientKeyPem"),
        },
        "tlsHosts": tls_hosts,
        "onServerHost": v.field(super::api_tool::HOST_FIELD) == &Value::Bool(true),
        "after": if v.field("after").is_array() { v.field("after").clone() } else { json!([]) },
        "scripts": v.field("scripts"),
        "extraSchemes": if v.field("extraSchemes").is_array() { v.field("extraSchemes").clone() } else { json!([]) },
    })
}

fn echo(v: &View<'_>) -> Value {
    json!({
        "name": v.name,
        "greeting": non_empty(v.field("greeting")),
        "token": v.secret("token"),
        "schemas": array_or(v.extra("schemas"), Value::Null),
        "mappings": array_or(v.extra("mappings"), Value::Null),
    })
}

const NATS_DEFAULT_SERVER: &str = "nats://127.0.0.1:4222";
const NATS_DEFAULT_TIMEOUT_MS: u64 = 5000;
const NATS_MAX_TIMEOUT_MS: u64 = 300_000;
const NATS_AUTHS: [&str; 5] = ["none", "userPassword", "token", "nkey", "creds"];

fn nats(v: &View<'_>) -> Value {
    let auth = match text(v.field("auth")) {
        a if NATS_AUTHS.contains(&a) => a,
        _ => "none",
    };
    let servers: Vec<String> = v
        .field("servers")
        .as_array()
        .map(|list| {
            list.iter()
                .map(|s| text(s).trim().to_owned())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let servers = if servers.is_empty() {
        vec![NATS_DEFAULT_SERVER.to_owned()]
    } else {
        servers
    };
    let tls_on = v.field("tls.enabled") == &Value::Bool(true);
    let mut tls = Map::new();
    tls.insert("enabled".into(), Value::Bool(tls_on));
    if tls_on {
        tls.insert("caPem".into(), non_empty(v.field("tls.caPem")));
        tls.insert(
            "clientCertPem".into(),
            non_empty(v.field("tls.clientCertPem")),
        );
        tls.insert("serverName".into(), non_empty(v.field("tls.serverName")));
        tls.insert("clientKeyPem".into(), v.secret("tls.clientKeyPem"));
    }
    let timeout = v
        .field("requestTimeoutMs")
        .as_u64()
        .filter(|ms| (1..=NATS_MAX_TIMEOUT_MS).contains(ms))
        .unwrap_or(NATS_DEFAULT_TIMEOUT_MS);
    let only = |wanted: &str, value: Value| if auth == wanted { value } else { Value::Null };
    json!({
        "name": v.name,
        "servers": servers,
        "auth": auth,
        "user": only("userPassword", trimmed(v.field("user"))),
        "password": only("userPassword", v.secret("password")),
        "token": only("token", v.secret("token")),
        "nkeySeed": only("nkey", v.secret_trimmed("nkeySeed")),
        "creds": only("creds", v.secret("creds")),
        "tls": tls,
        "connectionName": trimmed(v.field("connectionName")),
        "jetstream": {
            "domain": trimmed(v.field("jetstream.domain")),
            "apiPrefix": trimmed(v.field("jetstream.apiPrefix")),
        },
        "inboxPrefix": trimmed(v.field("inboxPrefix")),
        "requestTimeoutMs": timeout,
        "schemas": array_or(v.extra("schemas"), json!([])),
        "mappings": array_or(v.extra("mappings"), json!([])),
        "schemaRegistry": registry(v, true),
        "monitor": v.extra("monitor"),
    })
}

/// The Schema Registry of a NATS (or Kafka) profile, `fields.schemaRegistry` and its secrets
/// (`ui/src/messaging/schemas/registry.ts`). `wire_format`: whether the tool scopes the wire
/// format to subjects.
pub fn registry(v: &View<'_>, wire_format: bool) -> Value {
    let r = v.field("schemaRegistry");
    if !r.is_object() {
        return Value::Null;
    }
    let url = text(&r["url"]).trim();
    if url.is_empty() {
        return Value::Null;
    }
    let auth = match text(&r["auth"]) {
        a @ ("basic" | "bearer") => a,
        _ => "none",
    };
    let subjects: Vec<&str> = r["wireFormatSubjects"]
        .as_array()
        .map(|list| {
            list.iter()
                .map(text)
                .filter(|s| !s.trim().is_empty())
                .collect()
        })
        .unwrap_or_default();
    json!({
        "url": url,
        "auth": auth,
        "username": if auth == "basic" { trimmed(&r["username"]) } else { Value::Null },
        "password": if auth == "basic" { v.secret("schemaRegistry.password") } else { Value::Null },
        "token": if auth == "bearer" { v.secret("schemaRegistry.token") } else { Value::Null },
        "tls": {
            "enabled": url.starts_with("https://"),
            "caPem": non_empty(&r["tls"]["caPem"]),
            "serverName": non_empty(&r["tls"]["serverName"]),
            "clientCertPem": Value::Null,
            "clientKeyPem": v.secret("schemaRegistry.tls.clientKeyPem"),
        },
        "wireFormatSubjects": if wire_format { json!(subjects) } else { Value::Null },
    })
}

/// The buckets (or origins) of a comma- or line-separated list.
fn list_of(v: &Value) -> Vec<&str> {
    text(v)
        .split(|c: char| c == ',' || c.is_whitespace())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect()
}

/// "namespace url" lines (`→`, `->` or `=` may stand between them); `None` for a line that is
/// not one.
fn codec_namespaces(lines: &str) -> Option<Vec<Value>> {
    let mut out = Vec::new();
    for line in lines.lines().map(str::trim).filter(|l| !l.is_empty()) {
        let at = line.find("https://").or_else(|| line.find("http://"))?;
        let (head, url) = line.split_at(at);
        if url.contains(char::is_whitespace) {
            return None;
        }
        let trimmed_head = head.trim_end();
        let spaced = trimmed_head.len() != head.len();
        let (namespace, separated) = match ["→", "->", "="]
            .iter()
            .find_map(|sep| trimmed_head.strip_suffix(sep))
        {
            Some(rest) => (rest.trim_end(), true),
            None => (trimmed_head, false),
        };
        // A separator or a space stands between them: `nshttps://…` is not a line.
        if !(separated || spaced) || namespace.is_empty() || namespace.contains(char::is_whitespace)
        {
            return None;
        }
        out.push(json!({ "namespace": namespace, "endpoint": url }));
    }
    Some(out)
}

fn temporal(v: &View<'_>) -> Value {
    let tls_on = v.field("tls.enabled") == &Value::Bool(true);
    let mut tls = Map::new();
    tls.insert("enabled".into(), Value::Bool(tls_on));
    if tls_on {
        tls.insert("caPem".into(), non_empty(v.field("tls.caPem")));
        tls.insert(
            "clientCertPem".into(),
            non_empty(v.field("tls.clientCertPem")),
        );
        tls.insert("serverName".into(), non_empty(v.field("tls.serverName")));
    }
    let ext = v.field("externalStorage");
    let ext_on = ext["enabled"] == Value::Bool(true);
    let external_storage = if ext_on {
        json!({
            "enabled": true,
            "bucket": text(&ext["bucket"]).trim(),
            "readBuckets": list_of(&ext["readBuckets"]),
            "region": trimmed(&ext["region"]),
            "endpoint": trimmed(&ext["endpoint"]),
            "pathStyle": ext["pathStyle"] == Value::Bool(true),
            "caPem": trimmed(&ext["caPem"]),
            "driverName": Value::Null,
            "thresholdBytes": if ext["thresholdBytes"].is_number() { ext["thresholdBytes"].clone() } else { Value::Null },
            "maxPayloadBytes": Value::Null,
        })
    } else {
        Value::Null
    };
    let codec_server = v.field("codecServer");
    let codec_server = if ext_on && codec_server["enabled"] == Value::Bool(true) {
        let origins = match &codec_server["allowedOrigins"] {
            Value::String(_) => list_of(&codec_server["allowedOrigins"]),
            _ => vec!["http://localhost:8233", "http://127.0.0.1:8233"],
        };
        json!({
            "enabled": true,
            "allowedOrigins": origins,
            "allowAnonymous": codec_server["allowAnonymous"] == Value::Bool(true),
        })
    } else {
        Value::Null
    };
    let pc = v.field("codec");
    let codec = if pc["enabled"] == Value::Bool(true) {
        json!({
            "enabled": true,
            "endpoint": text(&pc["endpoint"]).trim(),
            "namespaces": codec_namespaces(text(&pc["namespaces"])).unwrap_or_default(),
            "caPem": trimmed(&pc["caPem"]),
            "sendNamespace": pc["sendNamespace"] != Value::Bool(false),
            "encodeInputs": pc["encodeInputs"] != Value::Bool(false),
            "timeoutMs": if pc["timeoutMs"].is_number() { pc["timeoutMs"].clone() } else { Value::Null },
        })
    } else {
        Value::Null
    };
    let with_ext = |path: &str| {
        if ext_on {
            v.secret_trimmed(path)
        } else {
            Value::Null
        }
    };
    json!({
        "name": v.name,
        "codecAuthorization": if codec.is_null() { Value::Null } else { v.secret_trimmed("codecAuthorization") },
        "codec": codec,
        "profileId": v.id,
        "codecServer": codec_server,
        "address": trimmed(v.field("address")),
        "namespace": trimmed(v.field("namespace")),
        "tls": tls,
        "clientKeyPem": v.secret("clientKeyPem"),
        "apiKey": v.secret("apiKey"),
        "externalStorage": external_storage,
        "s3AccessKeyId": with_ext("s3AccessKeyId"),
        "s3SecretAccessKey": with_ext("s3SecretAccessKey"),
        "s3SessionToken": with_ext("s3SessionToken"),
    })
}

const DOCKER_DEFAULT_PORT: u64 = 22;

/// Docker's connect profile for its transport (DOC-23 §6): over SSH, the SSH host's login (the
/// fields and secrets [`ProfileService::with_host`] merged in); a local socket; or TCP with its
/// TLS and the plain TCP acceptance.
pub(crate) fn docker(v: &View<'_>) -> Value {
    match super::docker::transport(v.fields) {
        Some("socket") => json!({
            "name": v.name,
            "transport": "socket",
            "socketPath": trimmed(v.field("socketPath")),
        }),
        Some("tcp") => docker_tcp(v),
        _ => docker_ssh(v),
    }
}

fn docker_tcp(v: &View<'_>) -> Value {
    let port = v.field("port");
    let enabled = v.field("tls.enabled") == &Value::Bool(true);
    let opt = |value: &Value| match value {
        Value::String(s) if !s.trim().is_empty() => value.clone(),
        _ => Value::Null,
    };
    json!({
        "name": v.name,
        "transport": "tcp",
        "host": text(v.field("host")).trim(),
        "port": if port.is_number() { port.clone() } else { Value::Null },
        "tls": {
            "enabled": enabled,
            "caPem": opt(v.field("tls.caPem")),
            "clientCertPem": opt(v.field("tls.clientCertPem")),
            "clientKeyPem": if enabled { v.secret("tls.clientKeyPem") } else { Value::Null },
            "serverName": trimmed(v.field("tls.serverName")),
        },
        "unencryptedAccepted": !enabled && super::docker::unencrypted_accepted(v.fields),
    })
}

fn docker_ssh(v: &View<'_>) -> Value {
    let auth = match text(v.field("auth")) {
        a @ ("password" | "agent") => a,
        _ => "privateKey",
    };
    let host_key = v.field("hostKey");
    let host_key = match (&host_key["algorithm"], &host_key["fingerprintSha256"]) {
        (Value::String(a), Value::String(f)) => json!({ "algorithm": a, "fingerprintSha256": f }),
        _ => Value::Null,
    };
    let port = v.field("port");
    let keepalive = v.field("keepaliveSec");
    let only = |wanted: &str, value: Value| if auth == wanted { value } else { Value::Null };
    json!({
        "name": v.name,
        "transport": "ssh",
        "host": text(v.field("host")).trim(),
        "port": if port.is_number() { port.clone() } else { json!(DOCKER_DEFAULT_PORT) },
        "username": text(v.field("username")).trim(),
        "auth": auth,
        "privateKey": only("privateKey", v.secret("privateKey")),
        "passphrase": only("privateKey", v.secret("passphrase")),
        "password": only("password", v.secret("password")),
        "hostKey": host_key,
        "socketPath": trimmed(v.field("socketPath")),
        "keepaliveSec": if keepalive.is_number() { keepalive.clone() } else { Value::Null },
    })
}

/// `Name: value` lines (the extra headers, the secret `headerValues`, DOC-25 Open question 23),
/// up to the first line that is not one.
pub fn header_lines(lines: &str) -> Vec<Value> {
    let mut out = Vec::new();
    for line in lines.lines().map(str::trim).filter(|l| !l.is_empty()) {
        match line.find(':') {
            Some(at) if at > 0 => out.push(json!({
                "name": line[..at].trim(),
                "value": line[at + 1..].trim(),
            })),
            _ => break,
        }
    }
    out
}

/// Kafka (TSK-86, DOC-21 §7.1). Secrets only for the security protocol that uses them.
fn kafka(v: &View<'_>) -> Value {
    let security = match text(v.field("security")) {
        s @ ("SSL" | "SASL_PLAINTEXT" | "SASL_SSL") => s,
        _ => "PLAINTEXT",
    };
    let sasl = security.starts_with("SASL").then(|| {
        json!({
            "mechanism": non_empty(v.field("sasl.mechanism")),
            "username": text(v.field("sasl.username")),
            "password": v.secret("saslPassword"),
        })
    });
    let tls = security.ends_with("SSL").then(|| {
        json!({
            "caPem": non_empty(v.field("tls.caPem")),
            "clientCertPem": non_empty(v.field("tls.clientCertPem")),
            "clientKeyPem": v.secret("tls.clientKeyPem"),
            "serverName": non_empty(v.field("tls.serverName")),
        })
    });
    let map = v.field("addressMap");
    json!({
        "name": v.name,
        "bootstrapServers": array_or(v.field("bootstrapServers"), json!([])),
        "clientId": trimmed(v.field("clientId")),
        "security": security,
        "sasl": sasl,
        "tls": tls,
        "addressMap": if map.is_object() { map.clone() } else { json!({}) },
        "requestTimeoutMs": v.field("requestTimeoutMs").as_u64(),
        "schemas": array_or(v.extra("schemas"), json!([])),
        "mappings": array_or(v.extra("mappings"), json!([])),
        // Every Kafka record may carry the wire format: auto-detect looks everywhere.
        "schemaRegistry": registry(v, false),
        "namingStrategy": match v.field("namingStrategy") {
            n if n.is_object() => n.clone(),
            _ => Value::Null,
        },
    })
}

/// Kubernetes (TSK-82, DOC-21 §8.1): the kubeconfig (a secret) and the context choices.
fn k8s(v: &View<'_>) -> Value {
    let strings = |value: &Value| -> Value {
        match value.as_array() {
            Some(items) => json!(
                items
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
            ),
            None => Value::Null,
        }
    };
    let namespaces: serde_json::Map<String, Value> = v
        .field("namespaces")
        .as_object()
        .into_iter()
        .flatten()
        .filter(|(_, ns)| ns.as_str().is_some_and(|s| !s.is_empty()))
        .map(|(c, ns)| (c.clone(), ns.clone()))
        .collect();
    json!({
        "name": v.name,
        "kubeconfig": v.secret("kubeconfig"),
        "contexts": strings(v.field("contexts")),
        "defaultContext": non_empty(v.field("defaultContext")),
        "namespaces": namespaces,
        "allowExecPlugins": v.field("allowExecPlugins") == &Value::Bool(true),
    })
}

fn langgraph(v: &View<'_>) -> Value {
    // A value kept as typed when it is more than spaces.
    let opt = |value: Value| match &value {
        Value::String(s) if !s.trim().is_empty() => value,
        _ => Value::Null,
    };
    let headers = v
        .secrets
        .get("headerValues")
        .and_then(Secret::as_str)
        .map(header_lines)
        .unwrap_or_default();
    json!({
        "name": v.name,
        "url": text(v.field("url")).trim(),
        "apiKey": opt(v.secret("apiKey")),
        "headers": if headers.is_empty() { Value::Null } else { json!(headers) },
        "tls": {
            "enabled": v.field("tls.enabled") == &Value::Bool(true),
            "caPem": opt(v.field("tls.caPem").clone()),
            "clientCertPem": opt(v.field("tls.clientCertPem").clone()),
            "clientKeyPem": opt(v.secret("tls.clientKeyPem")),
            "serverName": opt(v.field("tls.serverName").clone()),
        },
    })
}

/// A Databases connection (DOC-33): the port and the application name have their defaults, the
/// client key goes only with TLS on.
fn db(v: &View<'_>) -> Value {
    use crate::tools::db::profile::{DEFAULT_APPLICATION_NAME, DEFAULT_PORT};
    if crate::tools::db::mapsource::is_map(v.fields) {
        return map_source(v);
    }
    let enabled = v.field("tls.enabled") == &Value::Bool(true);
    let port = v.field("port");
    let application = match trimmed(v.field("applicationName")) {
        Value::Null => json!(DEFAULT_APPLICATION_NAME),
        name => name,
    };
    let limit = v.field("defaultRowLimit");
    json!({
        "name": v.name,
        "engine": text(v.field("engine")),
        "host": text(v.field("host")).trim(),
        "port": if port.is_u64() { port.clone() } else { json!(DEFAULT_PORT) },
        "database": text(v.field("database")).trim(),
        "user": text(v.field("user")).trim(),
        "password": v.secret("password"),
        "tls": {
            "enabled": enabled,
            "caPem": non_empty(v.field("tls.caPem")),
            "clientCertPem": non_empty(v.field("tls.clientCertPem")),
            "clientKeyPem": if enabled { v.secret("tls.clientKeyPem") } else { Value::Null },
            "serverName": trimmed(v.field("tls.serverName")),
        },
        "applicationName": application,
        "defaultRowLimit": if limit.is_u64() { limit.clone() } else { Value::Null },
    })
}

/// A map source (DOC-33 §8): only its own fields, so `db.connect` cannot open it, nor
/// `db.map.openSource` a database.
fn map_source(v: &View<'_>) -> Value {
    let or = |path: &str, default: Value| match v.field(path) {
        Value::Null => default,
        value => value.clone(),
    };
    let headers = v
        .secrets
        .get("headerValues")
        .and_then(Secret::as_str)
        .map(header_lines)
        .unwrap_or_default();
    json!({
        "address": v.field("address"),
        "url": text(v.field("url")).trim(),
        "origins": array_or(v.field("origins"), json!([])),
        "raster": v.field("tiles") == "raster",
        "tileSize": or("tileSize", json!(512)),
        "minZoom": or("minZoom", json!(0)),
        "maxZoom": or("maxZoom", json!(22)),
        "attribution": text(v.field("attribution")).trim(),
        "view": v.field("view"),
        "headers": headers,
        "tls": {
            "caPem": non_empty(v.field("tls.caPem")),
            "clientCertPem": non_empty(v.field("tls.clientCertPem")),
            "clientKeyPem": v.secret("tls.clientKeyPem"),
            "serverName": trimmed(v.field("tls.serverName")),
        },
    })
}

/// RabbitMQ (DOC-36 §5.1): the client key goes only where TLS is used, by the HTTP API's scheme or
/// by AMQP.
fn rabbitmq(v: &View<'_>) -> Value {
    use crate::tools::rabbitmq::profile::{DEFAULT_VHOST, management_url};
    let url = text(v.field("managementUrl")).trim();
    let amqp = v.field("amqp");
    // Read as the client reads it: `https:mq` is HTTPS too.
    let https = management_url(url).is_ok_and(|u| u.scheme() == "https");
    let tls = https || amqp["tls"] == Value::Bool(true);
    let vhost = match non_empty(v.field("vhost")) {
        Value::Null => json!(DEFAULT_VHOST),
        name => name,
    };
    json!({
        "name": v.name,
        "managementUrl": url,
        "amqp": if amqp.is_object() { amqp.clone() } else { Value::Null },
        "username": text(v.field("username")),
        "password": v.secret("password"),
        "vhost": vhost,
        "tls": {
            "caPem": non_empty(v.field("tls.caPem")),
            "clientCertPem": non_empty(v.field("tls.clientCertPem")),
            "clientKeyPem": if tls { v.secret("clientKeyPem") } else { Value::Null },
            "serverName": trimmed(v.field("tls.serverName")),
        },
        "schemas": array_or(v.extra("schemas"), json!([])),
        "mappings": array_or(v.extra("mappings"), json!([])),
    })
}

fn tool_error(tool: &str, e: ProfileError) -> ToolError {
    match e {
        ProfileError::Invalid { field, message } => ToolError::invalid(tool, &field, message),
        ProfileError::NotFound => ToolError::not_found(tool, "profile", "no such profile"),
        ProfileError::Forbidden(m) => ToolError::new(ToolErrorKind::Forbidden, tool, m),
        ProfileError::Conflict(m) => ToolError::new(ToolErrorKind::Conflict, tool, m),
        ProfileError::Store(m) => ToolError::new(ToolErrorKind::Remote, tool, m),
    }
}

/// The record a tool connects with along the line it keeps (`from`, `method`): a Docker socket on
/// an SSH host as today's SSH shape naming that host (its login, its path; DOC-29 "Docker"),
/// anything else as it is. Switched together with [`super::tree::Tree`]'s hops, so a socket on a
/// host is never opened on this machine.
fn login_fields(tool: &str, fields: &Value, from: Option<&Parent>, method: LineMethod) -> Value {
    match super::docker::socket_on_host(fields, from, method) {
        Some(host) if tool == "docker" => super::docker::as_ssh_login(fields, host),
        _ => fields.clone(),
    }
}

/// A Docker profile over SSH names its SSH host (DOC-23 §6.4); the other transports name none.
fn needs_host(
    tool: &str,
    fields: &Value,
    host: Option<&super::table::StoredProfile>,
) -> Result<(), ProfileError> {
    if tool == "docker" {
        super::docker::check_transport(fields)?;
    }
    if tool == "docker" && super::docker::is_ssh(fields) && host.is_none() {
        return Err(ProfileError::Invalid {
            field: format!("fields.{}", super::ssh_hosts::HOST_FIELD),
            message: "choose the SSH host this profile connects to".into(),
        });
    }
    Ok(())
}

impl ProfileService {
    /// Every stored secret of a profile, opened.
    fn open_secrets(&self, id: &str) -> Result<BTreeMap<String, Secret>, ProfileError> {
        let owner = SecretOwner::profile(id);
        let mut out = BTreeMap::new();
        for entry in self.store.secret_entries(Some(&owner))? {
            let value = self.vault.open(&entry)?;
            out.insert(entry.field.clone(), value);
        }
        Ok(out)
    }

    /// A digest of everything the connection of stored profile `id` is built from: the connect
    /// profile, and for each thing on its way (the profile itself, the proxies and SSH hosts
    /// it is reached through) its line, its row and the sealed form of its secrets. A secret set
    /// or removed on its own changes it too; an unrelated row never does. Only the digest leaves.
    fn connection_stamp(&self, id: &str, connect: &Value) -> Result<String, ProfileError> {
        use sha2::{Digest, Sha256};
        let tree = self.tree()?;
        let here = Thing::Connection { id: id.to_owned() };
        let path = tree.path(&here).unwrap_or_default();
        let mut h = Sha256::new();
        h.update(serde_json::to_vec(connect).unwrap_or_default());
        let mut owners = vec![SecretOwner::profile(id)];
        for line in &path {
            h.update(serde_json::to_vec(line).unwrap_or_default());
            if let Some(row) = tree.row(&line.to) {
                h.update(serde_json::to_vec(&(&row.fields, row.etag)).unwrap_or_default());
            }
            owners.push(SecretOwner::line(line.to.key()));
            owners.push(match &line.to {
                Thing::SshHost { id } => SecretOwner::ssh_host(id),
                Thing::Proxy { id } => SecretOwner::proxy(id),
                Thing::Connection { id } => SecretOwner::profile(id),
            });
        }
        for owner in owners {
            for e in self.store.secret_entries(Some(&owner))? {
                h.update(owner.kind.as_str());
                h.update(&e.owner_id);
                h.update(&e.field);
                h.update(e.version.to_le_bytes());
                h.update(&e.nonce);
                h.update(&e.ciphertext);
            }
        }
        Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
    }

    #[allow(clippy::type_complexity, reason = "the connection's parts")]
    fn resolve_connect(
        &self,
        p: &Principal,
        tool: &str,
        id: &str,
    ) -> Result<(Value, TargetRef, Option<Resolution>), ProfileError> {
        let (profile, access) = self.get(p, id)?;
        if profile.tool != tool {
            return Err(ProfileError::Invalid {
                field: "profileId".into(),
                message: format!("{id} is a {} profile, not a {tool} one", profile.tool),
            });
        }
        if !access.may_use() {
            return Err(ProfileError::Forbidden(
                "this is another user's personal profile".into(),
            ));
        }
        self.resolve_row(&profile, tool)
    }

    /// The connect profile of a stored row the caller may use, as [`Self::resolve_connect`] and
    /// the codec endpoint's own client (TSK-146) open it.
    #[allow(clippy::type_complexity, reason = "the connection's parts")]
    fn resolve_row(
        &self,
        profile: &StoredProfile,
        tool: &str,
    ) -> Result<(Value, TargetRef, Option<Resolution>), ProfileError> {
        let id = profile.id.as_str();
        if tool == "docker" && super::docker::is_ssh(&profile.fields) {
            // Not migrated yet (an old file imported, `lines.adopt` not run): never the old shape.
            return Err(ProfileError::Invalid {
                field: format!("fields.{}", super::docker::TRANSPORT_FIELD),
                message: "this connection is waiting for the connection tree migration".into(),
            });
        }
        let secrets = self.open_secrets(id)?;
        // A Docker profile connects with its SSH host's login (DOC-23 §6.4), or the login of the
        // SSH host its socket is on (DOC-29), checked again here in case the profile changed
        // owner since it was saved.
        let line = self.line_of(&Thing::Connection { id: id.to_owned() })?;
        let login = match &line {
            Some(l) => login_fields(tool, &profile.fields, l.from.as_ref(), l.method),
            None => profile.fields.clone(),
        };
        let host = self.check_link(&profile.owner, &login, None)?;
        needs_host(tool, &login, host.as_ref())?;
        // Its Reached from (DOC-29) when it has one, else its route, checked again too: a deleted
        // one is "Route missing", a thing reached from nothing is refused, never Direct.
        let route = self.resolve_path(profile)?;
        let (fields, secrets) = self.with_host(host, &login, secrets)?;
        let view = View {
            id: Some(&profile.id),
            name: &profile.name,
            fields: &fields,
            extras: &profile.extras,
            secrets: &secrets,
        };
        Ok((connect_profile(tool, &view)?, target_of(id), route))
    }

    fn resolve_test(
        &self,
        p: &Principal,
        tool: &str,
        draft: TestDraft,
        based_on: Option<&str>,
        build: impl FnOnce(&str, &View<'_>) -> Result<Value, ProfileError>,
    ) -> Result<(Value, TargetRef, Option<Resolution>), ProfileError> {
        let may_keep = self
            .authorizer
            .permits(p, crate::authz::catalogue::PROFILES_PERSONAL, None)
            || self.authorizer.permits(p, "profiles.manage", None);
        if !may_keep {
            return Err(ProfileError::Forbidden(
                "testing a profile needs profiles.personal or profiles.manage".into(),
            ));
        }
        let spec: &ToolSpec = spec::spec(tool).ok_or_else(|| ProfileError::Invalid {
            field: "tool".into(),
            message: format!("no tool {tool:?} keeps profiles"),
        })?;
        let mut draft = draft;
        let line = draft.line.clone();
        let extras = draft.extras.unwrap_or_else(|| json!({}));
        if tool == super::api_tool::TOOL {
            super::certificates::open(&mut draft.fields, &mut draft.secrets)?;
            self.open_vault_logins(&mut draft.secrets)?;
        }
        check_record(spec, &draft.fields, &extras)?;
        if tool == super::api_tool::TOOL {
            super::api_tool::check_draft(&mut draft.fields)?;
        }
        if tool == "docker" {
            super::docker::refuse_ssh_shape(&draft.fields)?;
        }
        // The way the draft goes: its own Reached from, else the stored one.
        let stored_way = match based_on {
            Some(b) if line.is_none() => self.line_of(&Thing::Connection { id: b.to_owned() })?,
            _ => None,
        };
        let (way_from, way_method) = match (&line, &stored_way) {
            (Some(input), _) => (input.from.clone(), input.method),
            (None, Some(l)) => (l.from.clone(), l.method),
            (None, None) => (None, LineMethod::Tcp),
        };
        self.may_use_host_by(p, spec, &draft.fields, way_from.as_ref(), way_method)?;
        let login = login_fields(tool, &draft.fields, way_from.as_ref(), way_method);
        let mut secrets: BTreeMap<String, Secret> =
            check_secrets(spec, &draft.fields, draft.secrets)?
                .into_iter()
                .collect();
        let mut target = crate::authz::targets::browser(tool);
        let mut id = None;
        let mut host = None;
        let mut route_owner = None;
        let mut merge_from: Option<(String, Vec<&str>, Option<super::api_tool::Unbound>)> = None;
        let mut stored_row = None;
        if let Some(based_on) = based_on {
            let (stored, access) = self.get(p, based_on)?;
            if stored.tool != tool {
                return Err(ProfileError::Invalid {
                    field: "basedOn".into(),
                    message: format!("{based_on} is a {} profile, not a {tool} one", stored.tool),
                });
            }
            target = target_of(based_on);
            // Someone who only uses the profile tests it with the host it names, never another.
            if !access.may_edit()
                && super::ssh_hosts::host_id_of(&draft.fields)
                    != super::ssh_hosts::host_id_of(&stored.fields)
            {
                return Err(ProfileError::Forbidden(
                    "you may not change this profile's SSH host".into(),
                ));
            }
            if !access.may_edit()
                && super::routes::route_id_of(&draft.fields)
                    != super::routes::route_id_of(&stored.fields)
            {
                return Err(ProfileError::Forbidden(
                    "you may not change the route of this profile".into(),
                ));
            }
            if line.is_some() && !access.may_edit() {
                return Err(ProfileError::Forbidden(
                    "you may not change how this profile is reached".into(),
                ));
            }
            host = Some(self.check_link(&stored.owner, &login, None)?);
            route_owner = Some(stored.owner.clone());
            if access.may_edit() {
                let unbound = spec.secrets_to_unbind(&stored.fields, &draft.fields);
                // An API's environment secrets follow their base URL (DOC-30 §3.9.2), though no
                // connect profile carries them yet: the rule holds before sends use them.
                let other_way = spec::at(&stored.fields, spec::ROUTE_FIELD)
                    != spec::at(&draft.fields, spec::ROUTE_FIELD);
                let api = (tool == super::api_tool::TOOL).then(|| {
                    super::api_tool::Unbound::of(&stored.fields, &draft.fields, other_way)
                });
                merge_from = Some((based_on.to_owned(), unbound, api));
            }
            id = Some(stored.id.clone());
            stored_row = Some(stored);
        }
        let host = match host {
            Some(host) => host,
            None => self.check_draft_link(p, &login)?,
        };
        needs_host(tool, &login, host.as_ref())?;
        let route_owner = match route_owner {
            Some(owner) => owner,
            None => self.draft_route_owner(p, &draft.fields),
        };
        let route = match &line {
            // The draft's Reached from (DOC-29), checked as a save would check it.
            Some(input) => {
                let thing = Thing::Connection {
                    id: id.clone().unwrap_or_else(|| "draft".into()),
                };
                let (row, legacy) = match &stored_row {
                    Some(stored) => (
                        StoredProfile {
                            fields: draft.fields.clone(),
                            ..stored.clone()
                        },
                        super::lines::legacy_line(&stored.tool, &stored.id, &stored.fields),
                    ),
                    None => {
                        let owner = match input.from.as_ref().and_then(super::tree::Parent::thing) {
                            Some(parent) => match self.tree()?.row(&parent) {
                                Some(r) => self.draft_owner(p, &r.owner),
                                None => route_owner.clone(),
                            },
                            None => route_owner.clone(),
                        };
                        (draft_row(p, tool, owner, &draft.fields), None)
                    }
                };
                let (route, other_way) = self.draft_resolution(
                    p,
                    &thing,
                    row,
                    &input.spec(),
                    merge_from.is_some(),
                    legacy.as_ref(),
                )?;
                // A saved secret never travels a way the person has not saved.
                if other_way {
                    merge_from = None;
                }
                route
            }
            None => {
                // The stored Reached from must fit the draft, as a save would check it.
                if let Some(kept) = &stored_way {
                    super::lines::check_connection_line(tool, &draft.fields, kept)?;
                }
                let stored_line = match &id {
                    Some(id) => self.line_resolution(&Thing::Connection { id: id.clone() })?,
                    None => None,
                };
                match stored_line {
                    Some(route) => route,
                    None => self.route_plan(tool, &route_owner, &draft.fields)?,
                }
            }
        };
        if let Some((based_on, unbound, api)) = merge_from {
            for (field, value) in self.open_secrets(&based_on)? {
                let moved = api.as_ref().is_some_and(|u| u.covers(&field));
                if !unbound.contains(&field.as_str()) && !moved {
                    secrets.entry(field).or_insert(value);
                }
            }
        }
        let (fields, secrets) = self.with_host(host, &login, secrets)?;
        let name = draft.name.unwrap_or_default();
        let name = if name.trim().is_empty() {
            "draft"
        } else {
            name.trim()
        };
        let view = View {
            id: id.as_deref(),
            name,
            fields: &fields,
            extras: &extras,
            secrets: &secrets,
        };
        Ok((build(tool, &view)?, target, route))
    }

    /// The owner a draft's route must have: shared when it names a shared route and the caller
    /// edits shared profiles, the workspace's when it names a workspace's route and the caller is
    /// its admin, else the caller's own.
    fn draft_route_owner(&self, p: &Principal, fields: &Value) -> super::table::Ownership {
        match super::routes::route_id_of(fields)
            .and_then(|id| self.store.row(super::table::ROUTES, id).ok().flatten())
        {
            Some(route) => self.draft_owner(p, &route.owner),
            None => super::table::Ownership::Personal { user: p.id.clone() },
        }
    }

    fn resolve_registry(&self, p: &Principal, id: &str) -> Result<Option<Resolved>, ProfileError> {
        let (profile, access) = self.get(p, id)?;
        if !access.may_use() {
            return Err(ProfileError::Forbidden(
                "this is another user's personal profile".into(),
            ));
        }
        let secrets = self.open_secrets(id)?;
        let view = View {
            id: Some(&profile.id),
            name: &profile.name,
            fields: &profile.fields,
            extras: &profile.extras,
            secrets: &secrets,
        };
        let registry = registry(&view, profile.tool == "nats");
        if registry.is_null() {
            return Ok(None);
        }
        Ok(Some(Resolved {
            profile: registry,
            target: target_of(id),
            route: self.resolve_path(&profile)?,
        }))
    }
}

impl StoredProfiles for ProfileService {
    fn connect(&self, p: &Principal, tool: &str, profile_id: &str) -> Result<Resolved, ToolError> {
        let (profile, target, route) = self
            .resolve_connect(p, tool, profile_id)
            .map_err(|e| tool_error(tool, e))?;
        Ok(Resolved {
            profile,
            target,
            route,
        })
    }

    fn test(
        &self,
        p: &Principal,
        tool: &str,
        draft: TestDraft,
        based_on: Option<&str>,
    ) -> Result<Resolved, ToolError> {
        let (profile, target, route) = self
            .resolve_test(p, tool, draft, based_on, connect_profile)
            .map_err(|e| tool_error(tool, e))?;
        Ok(Resolved {
            profile,
            target,
            route,
        })
    }

    fn stamp(&self, p: &Principal, tool: &str, profile_id: &str) -> Result<String, ToolError> {
        self.resolve_connect(p, tool, profile_id)
            .and_then(|(profile, ..)| self.connection_stamp(profile_id, &profile))
            .map_err(|e| tool_error(tool, e))
    }

    fn registry(&self, p: &Principal, profile_id: &str) -> Result<Option<Resolved>, ToolError> {
        self.resolve_registry(p, profile_id)
            .map_err(|e| tool_error("messaging", e))
    }

    fn may_edit(&self, p: &Principal, profile_id: &str) -> Result<bool, ToolError> {
        match self.get(p, profile_id) {
            Ok((_, access)) => Ok(access.may_edit()),
            Err(super::ProfileError::NotFound) => Ok(false),
            Err(e) => Err(tool_error("api", e)),
        }
    }

    fn may_read(&self, p: &Principal, profile_id: &str) -> Result<bool, ToolError> {
        match self.get(p, profile_id) {
            Ok(_) => Ok(true),
            Err(super::ProfileError::NotFound) => Ok(false),
            Err(e) => Err(tool_error("api", e)),
        }
    }

    fn permits(&self, p: &Principal, perm: &str, target: &TargetRef) -> bool {
        self.authorizer.permits(p, perm, Some(target))
    }

    fn codec_served(&self) -> Result<Vec<ServedCodec>, ToolError> {
        let rows = self
            .store
            .profiles()
            .map_err(|e| tool_error("temporal", e.into()))?;
        let mut out = Vec::new();
        for profile in rows {
            // A personal profile's secrets are its owner's: it is served through their connection.
            if profile.tool != "temporal"
                || matches!(profile.owner, super::table::Ownership::Personal { .. })
                || profile.fields["codecServer"]["enabled"] != Value::Bool(true)
            {
                continue;
            }
            // One that cannot be opened (a way gone) is not served.
            let Ok((connect, target, route)) = self.resolve_row(&profile, "temporal") else {
                continue;
            };
            if connect["codecServer"].is_null() {
                continue;
            }
            // A store that does not read answers an error: what is open stays open.
            let stamp = self
                .connection_stamp(&profile.id, &connect)
                .map_err(|e| tool_error("temporal", e))?;
            out.push(ServedCodec {
                id: profile.id.clone(),
                stamp,
                resolved: Resolved {
                    profile: connect,
                    target,
                    route,
                },
            });
        }
        Ok(out)
    }

    fn api_for_sync(&self, profile_id: &str) -> Result<Option<(Value, TargetRef)>, ToolError> {
        let profile = match self.store.profile(profile_id) {
            Ok(Some(p)) if p.tool == "api" => p,
            Ok(_) => return Ok(None),
            Err(e) => return Err(tool_error("api", e.into())),
        };
        // A Reached from is used only by a person who may use the API (OQ 70); a route that
        // cannot be resolved is skipped too.
        if !matches!(self.resolve_path(&profile), Ok(None)) {
            return Ok(None);
        }
        let secrets: BTreeMap<String, Secret> = self
            .open_secrets(profile_id)
            .map_err(|e| tool_error("api", e))?
            .into_iter()
            .filter(|(field, _)| {
                matches!(field.as_str(), "spec.secret" | "schema.secret")
                    || field.starts_with("tls.")
            })
            .collect();
        let view = View {
            id: Some(&profile.id),
            name: &profile.name,
            fields: &profile.fields,
            extras: &profile.extras,
            secrets: &secrets,
        };
        Ok(Some((api(&view), target_of(profile_id))))
    }

    fn test_registry(
        &self,
        p: &Principal,
        tool: &str,
        draft: TestDraft,
        based_on: Option<&str>,
    ) -> Result<Resolved, ToolError> {
        let wire_format = tool == "nats";
        let (profile, target, route) = self
            .resolve_test(p, tool, draft, based_on, |_, view| {
                Ok(registry(view, wire_format))
            })
            .map_err(|e| tool_error("messaging", e))?;
        Ok(Resolved {
            profile,
            target,
            route,
        })
    }
}

/// A row for a connection a Test draws that is not saved yet.
fn draft_row(
    p: &Principal,
    tool: &str,
    owner: super::table::Ownership,
    fields: &Value,
) -> StoredProfile {
    StoredProfile {
        id: "draft".into(),
        tool: tool.to_owned(),
        version: 1,
        name: "draft".into(),
        color: None,
        fields: fields.clone(),
        extras: json!({}),
        owner,
        etag: 0,
        created_at: String::new(),
        updated_at: String::new(),
        created_by: p.id.clone(),
        updated_by: p.id.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view<'a>(
        fields: &'a Value,
        extras: &'a Value,
        secrets: &'a BTreeMap<String, Secret>,
    ) -> View<'a> {
        View {
            id: Some("P1"),
            name: "n",
            fields,
            extras,
            secrets,
        }
    }

    fn secrets(pairs: &[(&str, &str)]) -> BTreeMap<String, Secret> {
        pairs
            .iter()
            .map(|(k, v)| ((*k).to_owned(), Secret::new(v.as_bytes().to_vec())))
            .collect()
    }

    #[test]
    fn only_the_chosen_authentications_secrets_go_in() {
        let fields = json!({ "auth": "token", "servers": [" nats://a:4222 ", ""] });
        let s = secrets(&[("token", "t0k"), ("password", "pw")]);
        let out = nats(&view(&fields, &json!({}), &s));
        assert_eq!(out["token"], "t0k");
        assert_eq!(out["password"], Value::Null);
        assert_eq!(out["servers"], json!(["nats://a:4222"]));
        assert_eq!(out["requestTimeoutMs"], 5000);
        assert_eq!(out["tls"], json!({ "enabled": false }));
    }

    #[test]
    fn the_registry_takes_its_secrets_by_auth() {
        let fields = json!({ "schemaRegistry": { "url": "https://r", "auth": "bearer", "wireFormatSubjects": ["a.>", " "] } });
        let s = secrets(&[
            ("schemaRegistry.token", "rt"),
            ("schemaRegistry.password", "rp"),
        ]);
        let out = registry(&view(&fields, &json!({}), &s), true);
        assert_eq!(out["token"], "rt");
        assert_eq!(out["password"], Value::Null);
        assert_eq!(out["tls"]["enabled"], true);
        assert_eq!(out["wireFormatSubjects"], json!(["a.>"]));
    }

    #[test]
    fn codec_lines_read_as_the_form_writes_them() {
        assert_eq!(
            codec_namespaces("payments https://c:8888\n\nops -> http://localhost:1\nx=https://y"),
            Some(vec![
                json!({ "namespace": "payments", "endpoint": "https://c:8888" }),
                json!({ "namespace": "ops", "endpoint": "http://localhost:1" }),
                json!({ "namespace": "x", "endpoint": "https://y" }),
            ])
        );
        assert_eq!(codec_namespaces("nshttps://c"), None);
        assert_eq!(codec_namespaces("https://c"), None);
        assert_eq!(codec_namespaces("a b https://c"), None);
    }

    #[test]
    fn header_lines_stop_at_the_first_bad_line() {
        assert_eq!(
            header_lines("X-A: 1\n\n X-B :two:three\nbad\nX-C: 3"),
            vec![
                json!({ "name": "X-A", "value": "1" }),
                json!({ "name": "X-B", "value": "two:three" }),
            ]
        );
    }

    // The checks the browser's `toConnect` tests made before TSK-139 (ui/test/*.test.ts).

    #[test]
    fn temporal_sends_tls_options_only_when_on_and_secrets_only_when_set() {
        let none = BTreeMap::new();
        let f = json!({ "tls": { "enabled": false, "caPem": "ignored" } });
        let off = temporal(&view(&f, &json!({}), &none));
        assert_eq!(off["tls"], json!({ "enabled": false }));
        let f = json!({ "address": " tc:7233 ", "namespace": "prod", "tls": { "enabled": true, "caPem": "CA", "serverName": "tc" } });
        let s = secrets(&[("apiKey", "secret")]);
        let on = temporal(&view(&f, &json!({}), &s));
        assert_eq!(on["address"], "tc:7233");
        assert_eq!(on["namespace"], "prod");
        assert_eq!(
            on["tls"],
            json!({ "enabled": true, "caPem": "CA", "clientCertPem": null, "serverName": "tc" })
        );
        assert_eq!(on["apiKey"], "secret");
        assert_eq!(on["clientKeyPem"], Value::Null);
        assert_eq!(on["profileId"], "P1");
    }

    #[test]
    fn temporal_external_storage_and_its_keys_only_when_on() {
        let f = json!({ "externalStorage": { "enabled": true, "bucket": " payloads ", "endpoint": "http://127.0.0.1:8333", "pathStyle": true, "readBuckets": "old, older\nother" } });
        let s = secrets(&[("s3AccessKeyId", "AK"), ("s3SecretAccessKey", "SK")]);
        let on = temporal(&view(&f, &json!({}), &s));
        assert_eq!(on["externalStorage"]["bucket"], "payloads");
        assert_eq!(
            on["externalStorage"]["readBuckets"],
            json!(["old", "older", "other"])
        );
        assert_eq!(on["externalStorage"]["region"], Value::Null);
        assert_eq!(
            (
                &on["s3AccessKeyId"],
                &on["s3SecretAccessKey"],
                &on["s3SessionToken"]
            ),
            (&json!("AK"), &json!("SK"), &Value::Null)
        );
        let f = json!({ "externalStorage": { "enabled": false, "bucket": "b" } });
        let off = temporal(&view(&f, &json!({}), &s));
        assert_eq!(
            (&off["externalStorage"], &off["s3AccessKeyId"]),
            (&Value::Null, &Value::Null)
        );
        let f = json!({ "externalStorage": { "enabled": true, "bucket": "b" }, "codecServer": { "enabled": true } });
        let with_endpoint = temporal(&view(&f, &json!({}), &s));
        assert_eq!(
            with_endpoint["codecServer"],
            json!({ "enabled": true, "allowedOrigins": ["http://localhost:8233", "http://127.0.0.1:8233"], "allowAnonymous": false })
        );
    }

    #[test]
    fn temporal_payload_codec_and_its_authorization_only_when_on() {
        let s = secrets(&[("codecAuthorization", "Bearer t")]);
        let f = json!({ "codec": { "enabled": true, "endpoint": " http://127.0.0.1:8234 ", "namespaces": "payments http://localhost:8235", "encodeInputs": false } });
        let on = temporal(&view(&f, &json!({}), &s));
        assert_eq!(
            on["codec"],
            json!({ "enabled": true, "endpoint": "http://127.0.0.1:8234", "namespaces": [{ "namespace": "payments", "endpoint": "http://localhost:8235" }], "caPem": null, "sendNamespace": true, "encodeInputs": false, "timeoutMs": null })
        );
        assert_eq!(on["codecAuthorization"], "Bearer t");
        let off = temporal(&view(&json!({}), &json!({}), &s));
        assert_eq!(off["codecAuthorization"], Value::Null);
    }

    #[test]
    fn docker_sends_only_the_chosen_methods_secrets() {
        let s = secrets(&[
            ("privateKey", "KEY"),
            ("passphrase", "PP"),
            ("password", "PW"),
        ]);
        let f = json!({ "host": " build-host.lan ", "username": "deploy", "socketPath": "/var/run/docker.sock", "keepaliveSec": 30 });
        let key = docker(&view(&f, &json!({}), &s));
        assert_eq!(
            (
                &key["host"],
                &key["port"],
                &key["auth"],
                &key["privateKey"],
                &key["passphrase"],
                &key["password"],
                &key["hostKey"],
                &key["keepaliveSec"]
            ),
            (
                &json!("build-host.lan"),
                &json!(22),
                &json!("privateKey"),
                &json!("KEY"),
                &json!("PP"),
                &Value::Null,
                &Value::Null,
                &json!(30)
            )
        );
        let f = json!({ "auth": "password" });
        let pw = docker(&view(&f, &json!({}), &s));
        assert_eq!(
            (&pw["privateKey"], &pw["passphrase"], &pw["password"]),
            (&Value::Null, &Value::Null, &json!("PW"))
        );
        let f = json!({ "auth": "agent", "hostKey": { "algorithm": "ssh-ed25519", "fingerprintSha256": "SHA256:x" } });
        let agent = docker(&view(&f, &json!({}), &s));
        assert_eq!(
            (&agent["privateKey"], &agent["password"]),
            (&Value::Null, &Value::Null)
        );
        assert_eq!(
            agent["hostKey"],
            json!({ "algorithm": "ssh-ed25519", "fingerprintSha256": "SHA256:x" })
        );
    }

    #[test]
    fn nats_defaults_tls_and_the_user() {
        let none = BTreeMap::new();
        let defaults = nats(&view(
            &json!({ "inboxPrefix": "_INBOX" }),
            &json!({}),
            &none,
        ));
        assert_eq!(defaults["servers"], json!(["nats://127.0.0.1:4222"]));
        assert_eq!(defaults["auth"], "none");
        assert_eq!(defaults["inboxPrefix"], "_INBOX");
        assert_eq!(defaults["schemaRegistry"], Value::Null);
        let f = json!({ "auth": "userPassword", "user": " lab ", "tls": { "enabled": true, "caPem": "CA" } });
        let s = secrets(&[("password", "pw")]);
        let out = nats(&view(&f, &json!({}), &s));
        assert_eq!(
            (&out["user"], &out["password"]),
            (&json!("lab"), &json!("pw"))
        );
        assert_eq!(
            out["tls"],
            json!({ "enabled": true, "caPem": "CA", "clientCertPem": null, "serverName": null, "clientKeyPem": null })
        );
    }

    #[test]
    fn langgraph_sends_its_key_headers_and_tls() {
        let f =
            json!({ "url": " https://lg.example ", "tls": { "caPem": "PEM", "serverName": "" } });
        let s = secrets(&[("apiKey", "k"), ("headerValues", "X-A: 1")]);
        let out = langgraph(&view(&f, &json!({}), &s));
        assert_eq!(out["url"], "https://lg.example");
        assert_eq!(out["apiKey"], "k");
        assert_eq!(out["headers"], json!([{ "name": "X-A", "value": "1" }]));
        assert_eq!(
            out["tls"],
            json!({ "enabled": false, "caPem": "PEM", "clientCertPem": null, "clientKeyPem": null, "serverName": null })
        );
    }

    #[test]
    fn every_connect_profile_reads_as_its_tool_s() {
        use crate::tools::{docker, echo, langgraph, nats, temporal};
        let empty = BTreeMap::new();
        let f = json!({});
        let e = json!({});
        let v = view(&f, &e, &empty);
        serde_json::from_value::<echo::ConnectEchoProfile>(echo(&v)).unwrap();
        serde_json::from_value::<nats::client::ConnectNatsProfile>(nats(&v)).unwrap();
        serde_json::from_value::<temporal::ConnectTemporalProfile>(temporal(&v)).unwrap();
        serde_json::from_value::<docker::ConnectDockerProfile>(docker(&v)).unwrap();
        serde_json::from_value::<langgraph::ConnectLanggraphProfile>(langgraph(&v)).unwrap();
        serde_json::from_value::<crate::tools::db::profile::ConnectDbProfile>(db(&v)).unwrap();
    }

    #[test]
    fn rabbitmq_sends_its_key_only_with_tls_and_never_adds_an_address() {
        use crate::tools::rabbitmq::profile::ConnectRabbitmqProfile;
        let s = secrets(&[("password", "pw"), ("clientKeyPem", "KEY")]);
        let built = |f: Value| rabbitmq(&view(&f, &json!({}), &s));
        let out = built(json!({ "managementUrl": " http://mq:15672 ", "username": "app" }));
        assert_eq!(out["managementUrl"], "http://mq:15672");
        assert_eq!((&out["vhost"], &out["amqp"]), (&json!("/"), &Value::Null));
        assert_eq!(out["password"], "pw");
        assert_eq!(out["tls"]["clientKeyPem"], Value::Null);
        serde_json::from_value::<ConnectRabbitmqProfile>(out).unwrap();
        for f in [
            json!({ "managementUrl": "https://mq", "username": "app" }),
            json!({ "managementUrl": "HTTPS:mq", "username": "app" }),
            json!({ "managementUrl": "http://mq", "username": "app",
                "amqp": { "addresses": ["mq:5671"], "tls": true } }),
        ] {
            let out = built(f);
            assert_eq!(out["tls"]["clientKeyPem"], "KEY");
            serde_json::from_value::<ConnectRabbitmqProfile>(out).unwrap();
        }
    }

    #[test]
    fn db_defaults_its_port_and_name_and_sends_the_key_only_with_tls() {
        let f = json!({ "engine": "postgresql", "host": " db.lan ", "database": "shop", "user": "app",
            "tls": { "caPem": "CA" } });
        let s = secrets(&[("password", "pw"), ("tls.clientKeyPem", "KEY")]);
        let out = db(&view(&f, &json!({}), &s));
        assert_eq!(
            (
                &out["host"],
                &out["port"],
                &out["applicationName"],
                &out["password"]
            ),
            (
                &json!("db.lan"),
                &json!(5432),
                &json!("Mightyconsole"),
                &json!("pw")
            )
        );
        assert_eq!(out["tls"]["clientKeyPem"], Value::Null);
        assert_eq!(out["defaultRowLimit"], Value::Null);
        let f = json!({ "engine": "postgresql", "host": "db", "port": 6432, "database": "d", "user": "u",
            "applicationName": "ops", "defaultRowLimit": 500, "tls": { "enabled": true } });
        let out = db(&view(&f, &json!({}), &s));
        assert_eq!(
            (&out["port"], &out["applicationName"]),
            (&json!(6432), &json!("ops"))
        );
        assert_eq!(
            (&out["tls"]["clientKeyPem"], &out["defaultRowLimit"]),
            (&json!("KEY"), &json!(500))
        );
    }
}
