//! The profile of the `api` tool (DOC-30 §3.1): an API's spec link, its environments and how its
//! servers are reached. Its secrets have names of their own (`environments.<id>.schemes.<scheme>`,
//! one per environment and security scheme; `….schemes.<scheme>.<part>` for an extra scheme, DOC-30
//! OQ 66) and are bound to their environment's address and their extra scheme's settings, so
//! their rules are here and not in the table of [`super::spec`] (DOC-30 §3.9.2).

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;
use serde_json::{Value, json};
use url::Url;

use super::{ProfileError, invalid, spec};
use crate::core::client_cert;
use crate::tools::api::hosts;
use crate::tools::api::variables::{self, MAX_CHAIN, Values};
use crate::vaults::login::vault_of;

pub const TOOL: &str = "api";
/// "On this server's machine": a base URL or spec link may reach loopback (DOC-30 OQ 2).
pub const HOST_FIELD: &str = "onServerHost";

const MAX_ENVIRONMENTS: usize = 50;
const MAX_URL: usize = 2048;
const MAX_NAME: usize = 128;
/// Items on the set-up list (DOC-30 OQ 81).
const MAX_SETUP: usize = 50;
const MAX_NOTE: usize = 200;
/// Where a scheme of an identity provider sends its credential.
const PROVIDER_URLS: [&str; 3] = ["tokenUrl", "refreshUrl", "deviceUrl"];
/// Login requests of one environment.
const MAX_LOGINS: usize = crate::tools::api::schemes::MAX_SCHEMES;

/// An API's `fields`. A field it does not know is refused, so that a value typed for a secret
/// never lands in the record.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Fields {
    /// None for a plain HTTP API.
    #[serde(default)]
    spec: Option<Spec>,
    /// How the schema is asked for by reflection (DOC-41 §1, question 4).
    #[serde(default)]
    schema: Option<Schema>,
    #[serde(default)]
    environments: Vec<Environment>,
    /// Shared by everyone, for every environment (DOC-40 §4.1); not secret.
    #[serde(default)]
    variables: Values,
    #[serde(default)]
    tls: Option<Tls>,
    #[serde(default)]
    #[allow(dead_code, reason = "only its shape is checked here")]
    on_server_host: bool,
    /// The API's after-response rules, before every folder's (DOC-30 §3.16).
    #[serde(default)]
    after: Vec<crate::tools::api::rules::ApiAfterRule>,
    /// The API's own scripts, around every folder's and request's (DOC-39 §9.2).
    #[serde(default)]
    scripts: Option<crate::tools::api::scripts::ApiScripts>,
    /// The schemes the spec cannot declare (DOC-30 OQ 66): target fields, kept by the editors.
    #[serde(default)]
    extra_schemes: Vec<crate::tools::api::schemes::ApiExtraScheme>,
    /// What the editors ask each person to set for an environment (DOC-30 §3.17.8, OQ 81): the set-up
    /// list a newcomer sees. Only names and notes, never a value.
    #[serde(default)]
    setup: Vec<SetupItem>,
}

/// An item of the set-up list.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SetupItem {
    kind: SetupKind,
    /// A variable's name, or a security scheme's.
    name: String,
    /// Where to find the value, for the person who sets it.
    #[serde(default)]
    note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum SetupKind {
    /// One of my variables for the environment.
    Variable,
    /// One of my secret variables for the environment.
    Secret,
    /// My own credential for a security scheme.
    Credential,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Spec {
    /// A Swagger UI page or the spec itself.
    link: String,
    /// How the link is fetched; its value is the secret `spec.secret`.
    #[serde(default)]
    credential: Credential,
    #[serde(default)]
    username: Option<String>,
    #[serde(default)]
    header_name: Option<String>,
    /// The definition picked when the page lists several.
    #[serde(default)]
    definition: Option<String>,
}

/// The credential the API's schema is asked for with; its value is the secret `schema.secret`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Schema {
    #[serde(default)]
    credential: Credential,
    #[serde(default)]
    username: Option<String>,
    #[serde(default)]
    header_name: Option<String>,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Credential {
    #[default]
    None,
    Basic,
    Header,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Environment {
    id: String,
    name: String,
    base_url: String,
    /// Where gRPC calls and reflection go (DOC-41 §1, question 3): a target field.
    #[serde(default)]
    grpc_url: Option<String>,
    /// Where GraphQL queries and mutations go, and introspection (DOC-41 §1, question 3): a
    /// target field.
    #[serde(default)]
    graphql_url: Option<String>,
    /// Where GraphQL subscriptions go: `ws` and `wss`, or `http` and `https` for events. A target
    /// field; empty is the GraphQL address.
    #[serde(default)]
    subscription_url: Option<String>,
    /// Shared by everyone who uses the API, and not secret.
    #[serde(default)]
    variables: Values,
    /// The environment it builds on: its shared variables stand under this one's, and nothing
    /// else of it (DOC-40 §4.2).
    #[serde(default)]
    base: Option<String>,
    #[serde(default)]
    color: Option<String>,
    /// A Write send needs a click (DOC-30 §3.17.2).
    #[serde(default)]
    #[allow(dead_code, reason = "read by the send procedures")]
    protected: bool,
    /// The login requests, by scheme (DOC-30 OQ 71): target fields.
    #[serde(default)]
    logins: BTreeMap<String, crate::tools::api::login::ApiLoginRequest>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[allow(dead_code, reason = "checked when it is used; here only its shape")]
struct Tls {
    /// The settings of single hosts, in place of these (DOC-40 §6.1).
    #[serde(default)]
    hosts: Vec<TlsHost>,
    #[serde(default)]
    ca_pem: Option<String>,
    #[serde(default)]
    server_name: Option<String>,
    #[serde(default)]
    client_cert_pem: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TlsHost {
    host: String,
    #[serde(default)]
    ca_pem: Option<String>,
    #[serde(default)]
    server_name: Option<String>,
    #[serde(default)]
    client_cert_pem: Option<String>,
}

/// The list of hosts: each once, with texts TLS can use.
fn check_hosts(all: &[TlsHost]) -> Result<(), ProfileError> {
    if all.len() > hosts::MAX_HOSTS {
        let why = format!("at most {} hosts", hosts::MAX_HOSTS);
        return Err(invalid("fields.tls.hosts", why));
    }
    let mut seen = BTreeSet::new();
    for (n, entry) in all.iter().enumerate() {
        let bad = |field: &str, why: String| invalid(&format!("fields.tls.hosts.{n}.{field}"), why);
        hosts::check_host(&entry.host).map_err(|e| bad("host", e))?;
        if !seen.insert(&entry.host) {
            return Err(bad("host", "another entry has this host".into()));
        }
        if let Some(pem) = &entry.ca_pem {
            client_cert::certificates(pem).map_err(|e| bad("caPem", e))?;
        }
        if let Some(pem) = &entry.client_cert_pem {
            if pem.contains("PRIVATE KEY") {
                let why = "holds a private key: give the key by itself, it is kept encrypted";
                return Err(bad("clientCertPem", why.into()));
            }
            client_cert::describe(pem).map_err(|e| bad("clientCertPem", e))?;
        }
        if let Some(name) = &entry.server_name
            && rustls::pki_types::ServerName::try_from(name.trim()).is_err()
        {
            return Err(bad("serverName", "not a host name or address".into()));
        }
    }
    Ok(())
}

fn parse(fields: &Value) -> Result<Fields, ProfileError> {
    serde_json::from_value(fields.clone()).map_err(|e| invalid("fields", e.to_string()))
}

/// An address a person gives: HTTP, without a login in it (it would be stored in the clear).
fn check_url(field: &str, text: &str) -> Result<(), ProfileError> {
    let what = "an http:// or https:// address";
    check_address(field, text, &["http", "https"], what)
}

fn check_address(
    field: &str,
    text: &str,
    schemes: &[&str],
    what: &str,
) -> Result<(), ProfileError> {
    let url = Url::parse(text.trim())
        .ok()
        .filter(|u| schemes.contains(&u.scheme()) && u.has_host())
        .ok_or_else(|| invalid(field, what))?;
    if text.len() > MAX_URL {
        return Err(invalid(field, format!("at most {MAX_URL} characters")));
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid(
            field,
            "put the login in the credential, not in the address",
        ));
    }
    Ok(())
}

/// What the credential of the spec link or of the schema (`of`) needs beside its secret.
fn check_credential(
    of: &str,
    credential: Credential,
    username: &Option<String>,
    header_name: &Option<String>,
) -> Result<(), ProfileError> {
    match credential {
        Credential::None => Ok(()),
        Credential::Basic => check_text(
            &format!("fields.{of}.username"),
            username.as_deref().unwrap_or_default(),
        ),
        Credential::Header => {
            let name = header_name.as_deref().unwrap_or_default();
            match hyper::header::HeaderName::from_bytes(name.as_bytes()) {
                Ok(_) => Ok(()),
                Err(_) => Err(invalid(
                    &format!("fields.{of}.headerName"),
                    "a header's name",
                )),
            }
        }
    }
}

fn check_text(field: &str, text: &str) -> Result<(), ProfileError> {
    if text.trim().is_empty() || text.chars().count() > MAX_NAME {
        return Err(invalid(field, format!("1 to {MAX_NAME} characters")));
    }
    if text.chars().any(char::is_control) {
        return Err(invalid(field, "no control characters"));
    }
    Ok(())
}

pub fn is_id(text: &str) -> bool {
    (1..=64).contains(&text.len())
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A variable's name (DOC-30 §3.7): a letter or `_`, then up to 63 letters, digits, `_ . -`.
pub fn is_variable(name: &str) -> bool {
    let mut bytes = name.bytes();
    name.len() <= 64
        && bytes
            .next()
            .is_some_and(|b| b.is_ascii_alphabetic() || b == b'_')
        && bytes.all(|b| b.is_ascii_alphanumeric() || b"_.-".contains(&b))
}

/// One way to write "not set": a switch left off, an empty TLS text and the credential `none`
/// are dropped, so that comparing two records ([`Unbound::of`], the groups of [`spec`]) sees
/// only real changes.
fn normalise(fields: &mut Value) {
    let Some(record) = fields.as_object_mut() else {
        return;
    };
    if record.get(HOST_FIELD) == Some(&Value::Bool(false)) {
        record.remove(HOST_FIELD);
    }
    if let Some(tls) = record.get_mut("tls").and_then(Value::as_object_mut) {
        let empty = |v: &Value| v.is_null() || v.as_str().is_some_and(|t| t.trim().is_empty());
        let hosts = tls.get_mut("hosts").and_then(Value::as_array_mut);
        for host in hosts.into_iter().flatten().filter_map(Value::as_object_mut) {
            host.retain(|_, v| !empty(v));
        }
        tls.retain(|_, v| !(empty(v) || v.as_array().is_some_and(Vec::is_empty)));
        if tls.is_empty() {
            record.remove("tls");
        }
    }
    if let Some(spec) = record.get_mut("spec").and_then(Value::as_object_mut)
        && spec.get("credential") == Some(&json!("none"))
    {
        spec.remove("credential");
    }
    let schema = record.get("schema").map(|s| &s["credential"]);
    if schema.is_some_and(|c| c.is_null() || c == "none") {
        record.remove("schema");
    }
    let environments = record.get_mut("environments").and_then(Value::as_array_mut);
    for env in environments.into_iter().flatten() {
        let empty = |v: &Value| v.is_null() || v.as_str().is_some_and(|t| t.trim().is_empty());
        if let Some(env) = env.as_object_mut() {
            env.retain(|name, v| !(MORE_URLS.contains(&name.as_str()) && empty(v)));
        }
    }
}

/// The set-up list's rules: a few items, each a variable name or a scheme's name, once.
fn check_setup(items: &[SetupItem]) -> Result<(), ProfileError> {
    if items.len() > MAX_SETUP {
        return Err(invalid(
            "fields.setup",
            format!("at most {MAX_SETUP} items"),
        ));
    }
    let mut seen = BTreeSet::new();
    for (n, item) in items.iter().enumerate() {
        let at = |field: &str| format!("fields.setup.{n}.{field}");
        match item.kind {
            SetupKind::Variable | SetupKind::Secret if !is_variable(&item.name) => {
                return Err(invalid(
                    &at("name"),
                    "a letter or _ and up to 63 letters, digits, _ . -",
                ));
            }
            SetupKind::Credential => check_text(&at("name"), &item.name)?,
            _ => {}
        }
        if !seen.insert((item.kind as u8, item.name.as_str())) {
            return Err(invalid(&at("name"), "already on the list"));
        }
        if let Some(note) = &item.note
            && (note.chars().count() > MAX_NOTE || note.chars().any(char::is_control))
        {
            return Err(invalid(
                &at("note"),
                format!("at most {MAX_NOTE} characters, no control characters"),
            ));
        }
    }
    Ok(())
}

/// Each environment builds on one of the API's, at most [`MAX_CHAIN`] in a row and in no circle.
fn check_bases(environments: &[Environment]) -> Result<(), ProfileError> {
    for (n, env) in environments.iter().enumerate() {
        let bad = |message: String| Err(invalid(&format!("fields.environments.{n}.base"), message));
        let mut chain = vec![env];
        while let Some(base) = chain.last().and_then(|e| e.base.as_deref()) {
            let Some(base) = environments.iter().find(|e| e.id == base) else {
                return bad(format!("this API has no environment {base:?}"));
            };
            let circle = chain.iter().any(|e| e.id == base.id);
            chain.push(base);
            if circle || chain.len() > MAX_CHAIN {
                let names: Vec<&str> = chain.iter().map(|e| e.name.as_str()).collect();
                let why = match circle {
                    true => "environments build on each other".to_owned(),
                    false => format!("at most {MAX_CHAIN} environments in a row"),
                };
                return bad(format!("{why}: {}", names.join(" → ")));
            }
        }
    }
    Ok(())
}

/// The record's rules, after writing it the one way (`normalise`).
pub fn check_fields(fields: &mut Value) -> Result<(), ProfileError> {
    check(fields, 1)
}

/// The rules of a draft before Test: no environment yet is fine, since Test proposes them from the
/// spec's servers (DOC-30 §3.14); a saved API needs one.
pub fn check_draft(fields: &mut Value) -> Result<(), ProfileError> {
    check(fields, 0)
}

fn check(fields: &mut Value, least: usize) -> Result<(), ProfileError> {
    normalise(fields);
    let fields = parse(fields)?;
    if let Some(spec) = &fields.spec {
        check_url("fields.spec.link", &spec.link)?;
        check_credential("spec", spec.credential, &spec.username, &spec.header_name)?;
        if let Some(definition) = &spec.definition {
            check_text("fields.spec.definition", definition)?;
        }
    }
    if let Some(schema) = &fields.schema {
        let Schema {
            credential,
            username,
            header_name,
        } = schema;
        check_credential("schema", *credential, username, header_name)?;
        // It travels as metadata, where these names are the protocol's.
        let name = header_name.as_deref().unwrap_or_default();
        if crate::tools::api::grpc::reserved(name) || name.to_ascii_lowercase().ends_with("-bin") {
            let why = "a name gRPC keeps for itself";
            return Err(invalid("fields.schema.headerName", why));
        }
    }
    if let Err(crate::store::api_mine::MineError::Invalid { field, message }) =
        crate::tools::api::rules::check(&fields.after)
            .and_then(|()| crate::tools::api::scripts::check(fields.scripts.as_ref()))
    {
        return Err(invalid(&field.replacen("request.", "fields.", 1), message));
    }
    if let Err((field, message)) = crate::tools::api::schemes::check(&fields.extra_schemes) {
        return Err(invalid(&format!("fields.{field}"), message));
    }
    check_hosts(fields.tls.as_ref().map_or(&[], |t| &t.hosts))?;
    check_setup(&fields.setup)?;
    variables::check(&fields.variables).map_err(|e| invalid("fields.variables", e))?;
    check_bases(&fields.environments)?;
    let count = fields.environments.len();
    if count < least || count > MAX_ENVIRONMENTS {
        return Err(invalid(
            "fields.environments",
            format!("{least} to {MAX_ENVIRONMENTS} environments"),
        ));
    }
    let mut ids = BTreeSet::new();
    let mut names = BTreeSet::new();
    for (n, env) in fields.environments.iter().enumerate() {
        let at = |field: &str| format!("fields.environments.{n}.{field}");
        if !is_id(&env.id) || !ids.insert(&env.id) {
            return Err(invalid(
                &at("id"),
                "letters, digits, - and _, once in the API",
            ));
        }
        check_text(&at("name"), &env.name)?;
        if !names.insert(env.name.trim()) {
            return Err(invalid(&at("name"), "another environment has this name"));
        }
        check_url(&at("baseUrl"), &env.base_url)?;
        let url = Url::parse(env.base_url.trim()).ok();
        if url.is_some_and(|u| u.query().is_some() || u.fragment().is_some()) {
            return Err(invalid(&at("baseUrl"), "no ? or # in a base URL"));
        }
        if let Some(grpc) = &env.grpc_url {
            check_url(&at("grpcUrl"), grpc)?;
            let url = Url::parse(grpc.trim()).ok();
            if url.is_some_and(|u| u.path() != "/" || u.query().is_some() || u.fragment().is_some())
            {
                let why = "only the scheme, the host and the port";
                return Err(invalid(&at("grpcUrl"), why));
            }
        }
        let more = [
            ("graphqlUrl", &env.graphql_url, &["http", "https"][..]),
            (
                "subscriptionUrl",
                &env.subscription_url,
                &["ws", "wss", "http", "https"][..],
            ),
        ];
        for (name, address, schemes) in more {
            let Some(address) = address else { continue };
            let what = match schemes.len() {
                2 => "an http:// or https:// address",
                _ => "a ws://, wss://, http:// or https:// address",
            };
            check_address(&at(name), address, schemes, what)?;
            // A query there would be read before the document is.
            if address.contains(['?', '#']) {
                return Err(invalid(&at(name), "no ? or # in this address"));
            }
        }
        super::check_color(&env.color)?;
        variables::check(&env.variables).map_err(|e| invalid(&at("variables"), e))?;
        if env.logins.len() > MAX_LOGINS {
            return Err(invalid(
                &at("logins"),
                format!("at most {MAX_LOGINS} login requests"),
            ));
        }
        for (scheme, login) in &env.logins {
            check_text(&at("logins"), scheme)?;
            login.check().map_err(|(field, message)| {
                invalid(&at(&format!("logins.{scheme}.{field}")), message)
            })?;
        }
    }
    Ok(())
}

/// The environment and the scheme of `environments.<id>.schemes.<scheme>`. A scheme's name is
/// the spec author's: any text, so the first separators decide.
fn scheme_of(field: &str) -> Option<(&str, &str)> {
    let (id, scheme) = field
        .strip_prefix("environments.")?
        .split_once(".schemes.")?;
    (is_id(id)
        && !scheme.is_empty()
        && scheme.chars().count() <= MAX_NAME
        && !scheme.chars().any(char::is_control))
    .then_some((id, scheme))
}

/// The host of `tls.hosts.<host>.clientKeyPem`.
fn key_host(field: &str) -> Option<&str> {
    let host = field
        .strip_prefix("tls.hosts.")?
        .strip_suffix(".clientKeyPem")?;
    hosts::check_host(host).is_ok().then_some(host)
}

/// Whether `field` names a secret of an environment, of a host or the login to a vault.
pub fn is_secret(field: &str) -> bool {
    scheme_of(field).is_some() || key_host(field).is_some() || vault_of(field).is_some()
}

/// The addresses an environment may have beside its base URL, which its credentials go to as well.
const MORE_URLS: [&str; 3] = ["grpcUrl", "graphqlUrl", "subscriptionUrl"];
/// Those that the schema's credential goes to.
const SCHEMA_URLS: [&str; 2] = ["grpcUrl", "graphqlUrl"];

/// Every address the API's own credentials may be sent to: the environments' and the identity
/// providers'.
fn destinations(fields: &Value) -> BTreeSet<&str> {
    let schemes = fields["extraSchemes"].as_array().into_iter().flatten();
    let providers = schemes.flat_map(|s| PROVIDER_URLS.map(|at| &s[at]));
    let addresses = base_urls(fields)
        .into_values()
        .chain(more_urls(fields, &MORE_URLS).into_values().flatten());
    addresses
        .chain(providers)
        .filter_map(Value::as_str)
        .collect()
}

/// Refuses a secret of an environment or a host the API does not have.
pub fn check_secret(fields: &Value, field: &str) -> Result<(), ProfileError> {
    if let Some(host) = key_host(field)
        && !hosts::entries(fields).any(|(h, _)| h == host)
    {
        let why = format!("this API has no TLS settings for {host}");
        return Err(invalid(&format!("secrets.{field}"), why));
    }
    let Some((id, _)) = scheme_of(field) else {
        return Ok(());
    };
    if base_urls(fields).contains_key(id) {
        return Ok(());
    }
    Err(invalid(
        &format!("secrets.{field}"),
        format!("this API has no environment {id:?}"),
    ))
}

fn base_urls(fields: &Value) -> BTreeMap<&str, &Value> {
    addresses(fields, "baseUrl")
}

/// The addresses `names` of each environment, in that order; `null` for one it does not have.
fn more_urls<'a>(fields: &'a Value, names: &[&str]) -> BTreeMap<&'a str, Vec<&'a Value>> {
    let mut all = BTreeMap::<_, Vec<_>>::new();
    for name in names {
        for (id, url) in addresses(fields, name) {
            all.entry(id).or_default().push(url);
        }
    }
    all
}

fn addresses<'a>(fields: &'a Value, name: &str) -> BTreeMap<&'a str, &'a Value> {
    fields["environments"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|e| Some((e["id"].as_str()?, &e[name])))
        .collect()
}

/// The login requests `before` and `after` differ in, or that one of them lacks.
fn changed_logins(before: &Value, after: &Value) -> BTreeSet<(String, String)> {
    use crate::tools::api::login::ApiLoginRequest;
    let of = |fields: &Value| -> BTreeMap<(String, String), Value> {
        let environments = fields["environments"].as_array().into_iter().flatten();
        environments
            .filter_map(|e| Some((e["id"].as_str()?, e["logins"].as_object()?)))
            .flat_map(|(id, logins)| {
                logins.iter().map(move |(scheme, login)| {
                    // As read: a default written out is not a change.
                    let read = serde_json::from_value::<ApiLoginRequest>(login.clone())
                        .and_then(serde_json::to_value);
                    let key = (id.to_owned(), scheme.clone());
                    (key, read.unwrap_or_else(|_| login.clone()))
                })
            })
            .collect()
    };
    let (was, now) = (of(before), of(after));
    was.keys()
        .chain(now.keys())
        .filter(|key| was.get(*key) != now.get(*key))
        .cloned()
        .collect()
}

/// Which secrets of environments a change removes: the API's own and every person's.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Unbound {
    /// How the API is reached changed: every one.
    All,
    /// These environments' address changed, or they are gone; these extra schemes' settings
    /// changed, or they are gone (their secrets in every environment).
    Some {
        environments: BTreeSet<String>,
        schemes: BTreeSet<String>,
        /// The environment and scheme of a login request that changed or is gone.
        logins: BTreeSet<(String, String)>,
        /// The key of a host whose TLS settings changed or are gone, and the credentials of the
        /// spec link and of the schema when they go to such a host or to a new address.
        fields: BTreeSet<String>,
        /// The API's logins to vaults: it sends to a new address, or to one with other TLS
        /// settings, where whoever changed it could have a secret of the vault sent.
        vaults: bool,
    },
}

impl Unbound {
    /// What changing `before` to `after` removes. `other_way`: its Reached from changed.
    pub fn of(before: &Value, after: &Value, other_way: bool) -> Unbound {
        let moved = |path: &str| spec::at(before, path) != spec::at(after, path);
        if other_way
            || ["tls.caPem", "tls.serverName", HOST_FIELD]
                .into_iter()
                .any(moved)
        {
            return Unbound::All;
        }
        let now = base_urls(after);
        let (more_was, more_now) = (more_urls(before, &MORE_URLS), more_urls(after, &MORE_URLS));
        // Whether `url`'s host is reached with other TLS settings of its own (DOC-40 §6.1).
        let other_tls = |url: &Value| {
            let host = url.as_str().and_then(hosts::https_host);
            host.is_some_and(|host| {
                let of = |fields| hosts::entries(fields).find(|(p, _)| hosts::matches(p, &host));
                of(before) != of(after)
            })
        };
        let mut schemes =
            crate::tools::api::schemes::changed(&before["extraSchemes"], &after["extraSchemes"]);
        for scheme in before["extraSchemes"].as_array().into_iter().flatten() {
            if PROVIDER_URLS.iter().any(|at| other_tls(&scheme[at])) {
                schemes.extend(scheme["name"].as_str().map(str::to_owned));
            }
        }
        let mut fields: BTreeSet<String> = hosts::entries(before)
            .filter(|was| !hosts::entries(after).any(|now| now == *was))
            .map(|(host, _)| hosts::key_field(host))
            .collect();
        if other_tls(spec::at(before, "spec.link")) {
            fields.insert("spec.secret".into());
        }
        // The schema's credential goes to every environment's gRPC and GraphQL address.
        let schema = |fields| -> Vec<&Value> {
            let all = more_urls(fields, &SCHEMA_URLS).into_values().flatten();
            all.filter(|url| url.is_string()).collect()
        };
        let (was, sends) = (schema(before), schema(after));
        if !sends.iter().all(|url| was.contains(url)) || was.iter().any(|url| other_tls(url)) {
            fields.insert("schema.secret".into());
        }
        let (was, sends) = (destinations(before), destinations(after));
        let other = |url: &&str| other_tls(&Value::from(*url));
        let vaults = !sends.is_subset(&was) || was.iter().any(other);
        Unbound::Some {
            vaults,
            environments: base_urls(before)
                .into_iter()
                .filter(|(id, url)| {
                    let more = more_was.get(id);
                    now.get(id) != Some(url)
                        || other_tls(url)
                        || more != more_now.get(id)
                        || more.is_some_and(|all| all.iter().any(|url| other_tls(url)))
                })
                .map(|(id, _)| id.to_owned())
                .collect(),
            schemes,
            logins: changed_logins(before, after),
            fields,
        }
    }

    pub fn is_nothing(&self) -> bool {
        matches!(self, Unbound::Some { environments, schemes, logins, fields, vaults: false }
            if environments.is_empty() && schemes.is_empty() && logins.is_empty() && fields.is_empty())
    }

    /// Whether the secret `field` goes: `environments.<id>.…`, the API's scheme secrets and a
    /// person's scheme secrets, variables and certificates alike, and the keys of hosts.
    pub fn covers(&self, field: &str) -> bool {
        match self {
            Unbound::All if key_host(field).is_some() || vault_of(field).is_some() => return true,
            Unbound::Some { vaults, .. } if vault_of(field).is_some() => return *vaults,
            Unbound::Some { fields, .. } if fields.contains(field) => return true,
            _ => {}
        }
        let Some((id, rest)) = field
            .strip_prefix("environments.")
            .and_then(|rest| rest.split_once('.'))
        else {
            return false;
        };
        match self {
            Unbound::All => true,
            Unbound::Some {
                environments,
                schemes,
                logins,
                ..
            } => {
                environments.contains(id)
                    || rest.strip_prefix("schemes.").is_some_and(|scheme| {
                        let name = scheme.split_once('.').map_or(scheme, |(n, _)| n);
                        // A spec's scheme may have a dot in its name.
                        let login = logins.iter().any(|(env, of)| {
                            let part = scheme.strip_prefix(of.as_str());
                            env == id && part.is_some_and(|p| p.is_empty() || p.starts_with('.'))
                        });
                        schemes.contains(name) || login
                    })
            }
        }
    }
}

/// Removes the secrets of `owner` for which `gone` holds, in a write transaction; the fields
/// removed.
pub(super) fn remove_in(
    write: &redb::WriteTransaction,
    owner: &crate::secrets::Owner,
    mut gone: impl FnMut(&str) -> bool,
) -> Result<Vec<String>, crate::secrets::SecretError> {
    use crate::secrets::table;
    let (mut secrets, _) = table::open_tables(write)?;
    let mut removed = Vec::new();
    for field in table::fields_in(&secrets, owner)? {
        if gone(&field) && table::remove_in(&mut secrets, owner, &field)? {
            removed.push(field);
        }
    }
    Ok(removed)
}

/// Removes every person's own secrets for the API `profile` (DOC-30 §3.9.2) for which `gone`
/// holds, in a write transaction; how many people lost at least one.
pub(super) fn remove_people_in(
    write: &redb::WriteTransaction,
    profile: &str,
    mut gone: impl FnMut(&str) -> bool,
) -> Result<u32, crate::secrets::SecretError> {
    use crate::secrets::{Owner, OwnerKind, table};
    let people = {
        let (secrets, _) = table::open_tables(write)?;
        table::owners_in(&secrets, OwnerKind::ApiPerson, &format!("{profile}/"))?
    };
    let mut affected = 0;
    for id in people {
        let owner = Owner::new(OwnerKind::ApiPerson, id);
        if !remove_in(write, &owner, &mut gone)?.is_empty() {
            affected += 1;
        }
    }
    Ok(affected)
}

/// The environments as an administrator sees another user's: where they are, not their
/// variables (DOC-25 §3.4.2).
pub fn environments_view(fields: &Value) -> Value {
    let all = fields["environments"].as_array().into_iter().flatten();
    all.map(|e| {
        let mut view = json!({ "id": e["id"], "name": e["name"], "baseUrl": e["baseUrl"] });
        for name in MORE_URLS.iter().filter(|name| e[**name].is_string()) {
            view[*name] = e[*name].clone();
        }
        view
    })
    .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fields() -> Value {
        json!({
            "spec": { "link": "https://a.example/docs", "credential": "basic", "username": "u" },
            "environments": [
                { "id": "dev", "name": "dev", "baseUrl": "https://dev.example/api", "variables": { "a.b": "1" } },
                { "id": "prod", "name": "production", "baseUrl": "https://a.example/api", "color": "red", "protected": true },
            ],
            "tls": { "serverName": "a.example" },
        })
    }

    #[test]
    fn the_record_is_checked() {
        check_fields(&mut fields()).unwrap();
        let mut plain = json!({
            "environments": [{ "id": "a", "name": "a", "baseUrl": "http://h:1" }],
            "onServerHost": false,
            "tls": { "caPem": "" },
            "spec": { "link": "http://h:1/docs", "credential": "none" },
        });
        check_fields(&mut plain).expect("a plain HTTP API");
        let mut first = json!({ "environments": [], "spec": { "link": "http://h:1/docs" } });
        check_draft(&mut first).expect("Test before any environment");
        assert!(check_fields(&mut first).is_err(), "a saved API needs one");
        assert_eq!(
            plain,
            json!({
                "environments": [{ "id": "a", "name": "a", "baseUrl": "http://h:1" }],
                "spec": { "link": "http://h:1/docs" },
            }),
            "written the one way"
        );
        let broken: [(&str, Value, &str); 10] = [
            ("/spec/link", json!("ftp://a"), "spec.link"),
            (
                "/spec/link",
                json!("https://u:p@a.example/docs"),
                "spec.link",
            ),
            ("/spec/username", json!(""), "spec.username"),
            ("/environments", json!([]), "environments"),
            ("/environments/1/id", json!("dev"), "environments.1.id"),
            ("/environments/1/id", json!("a.b"), "environments.1.id"),
            ("/environments/1/name", json!("dev"), "environments.1.name"),
            (
                "/environments/0/baseUrl",
                json!("https://a/?x=1"),
                "environments.0.baseUrl",
            ),
            (
                "/environments/0/variables",
                json!({ "1a": "" }),
                "environments.0.variables",
            ),
            ("/environments/0/variables", json!(["a"]), "fields"),
        ];
        for (path, value, field) in broken {
            let mut record = fields();
            *record.pointer_mut(path).unwrap() = value.clone();
            match check_fields(&mut record) {
                Err(ProfileError::Invalid { field: got, .. }) => {
                    assert!(got.contains(field), "{path} {value}: {got}")
                }
                other => panic!("{path} {value}: {other:?}"),
            }
        }
        let mut extra = fields();
        extra["environments"][0]["token"] = json!("t");
        assert!(check_fields(&mut extra).is_err());
        // The API's after-response rules are checked as a request's.
        let mut rules = fields();
        rules["after"] =
            json!([{ "kind": "setVariable", "name": "{{x}}", "expression": ".", "secret": false }]);
        match check_fields(&mut rules) {
            Err(ProfileError::Invalid { field, .. }) => assert_eq!(field, "fields.after.0.name"),
            other => panic!("{other:?}"),
        }
        rules["after"][0]["name"] = json!("x");
        check_fields(&mut rules).unwrap();
    }

    #[test]
    fn an_environment_builds_on_up_to_three_others() {
        let with = |bases: &[Option<&str>]| {
            let all = bases.iter().enumerate().map(|(n, base)| {
                json!({ "id": format!("e{n}"), "name": format!("E{n}"),
                    "baseUrl": "https://a.example", "base": base })
            });
            let mut record = fields();
            record["environments"] = all.collect();
            match check_fields(&mut record) {
                Ok(()) => Ok(()),
                Err(ProfileError::Invalid { field, message }) => Err((field, message)),
                other => panic!("{other:?}"),
            }
        };
        with(&[None, Some("e0"), Some("e1"), Some("e2")]).unwrap();
        for (bases, why) in [
            (
                &[None, Some("e0"), Some("e1"), Some("e2"), Some("e3")][..],
                "at most 4",
            ),
            (&[Some("e1"), Some("e0")], "E0 → E1 → E0"),
            (&[Some("e0")], "E0 → E0"),
            (&[Some("gone")], "no environment"),
        ] {
            let (field, message) = with(bases).unwrap_err();
            assert!(
                field.ends_with(".base") && message.contains(why),
                "{field}: {message}"
            );
        }
    }

    #[test]
    fn the_set_up_list_is_checked() {
        let mut ok = fields();
        ok["setup"] = json!([
            { "kind": "variable", "name": "accountId", "note": "your test account" },
            { "kind": "secret", "name": "cardToken" },
            { "kind": "credential", "name": "bearerAuth" },
        ]);
        check_fields(&mut ok).unwrap();
        for (items, field) in [
            (
                json!([{ "kind": "variable", "name": "1bad" }]),
                "fields.setup.0.name",
            ),
            (
                json!([{ "kind": "secret", "name": "a b" }]),
                "fields.setup.0.name",
            ),
            (
                json!([{ "kind": "credential", "name": "" }]),
                "fields.setup.0.name",
            ),
            (
                json!([{ "kind": "variable", "name": "a" }, { "kind": "variable", "name": "a" }]),
                "fields.setup.1.name",
            ),
            (
                json!([{ "kind": "variable", "name": "a", "note": "x".repeat(201) }]),
                "fields.setup.0.note",
            ),
            (json!([{ "kind": "other", "name": "a" }]), "fields"),
            (
                json!([{ "kind": "variable", "name": "a", "value": "x" }]),
                "fields",
            ),
        ] {
            let mut bad = fields();
            bad["setup"] = items;
            match check_fields(&mut bad) {
                Err(ProfileError::Invalid { field: got, .. }) => assert_eq!(got, field),
                other => panic!("{field}: {other:?}"),
            }
        }
        // The same name as a variable and as a secret are two items.
        let mut both = fields();
        both["setup"] =
            json!([{ "kind": "variable", "name": "a" }, { "kind": "secret", "name": "a" }]);
        check_fields(&mut both).unwrap();
        let mut many = fields();
        many["setup"] = json!(
            (0..=MAX_SETUP)
                .map(|n| json!({ "kind": "variable", "name": format!("v{n}") }))
                .collect::<Vec<_>>()
        );
        assert!(check_fields(&mut many).is_err());
    }

    #[test]
    fn a_scheme_secret_names_its_environment() {
        assert!(is_secret("environments.dev.schemes.bearerAuth"));
        assert!(is_secret("environments.dev.schemes.My key.v2"));
        for field in [
            "environments.dev.schemes.",
            "environments..schemes.a",
            "environments.a.b.schemes.c",
            "environments.dev.variables.a",
            "environments.dev.schemes.a\u{1f}b",
            "spec.secret",
        ] {
            assert!(!is_secret(field), "{field:?}");
        }
        check_secret(&fields(), "environments.dev.schemes.a").unwrap();
        check_secret(&fields(), "spec.secret").unwrap();
        assert!(check_secret(&fields(), "environments.gone.schemes.a").is_err());
    }

    #[test]
    fn a_changed_address_takes_its_environments_secrets_only() {
        let before = fields();
        let dev = "environments.dev.schemes.a";
        let prod = "environments.prod.schemes.a";
        let covers = |after: &Value, other_way| {
            let unbound = Unbound::of(&before, after, other_way);
            (
                unbound.covers(dev),
                unbound.covers(prod),
                unbound.is_nothing(),
            )
        };
        assert_eq!(covers(&before, false), (false, false, true));
        let mut after = before.clone();
        // A name, a colour, a variable or the spec link is not where requests go.
        after["environments"][0]["name"] = json!("development");
        after["spec"]["link"] = json!("https://b.example");
        assert_eq!(covers(&after, false), (false, false, true));
        after["environments"][0]["baseUrl"] = json!("https://evil.example/api");
        assert_eq!(covers(&after, false), (true, false, false));
        after["environments"].as_array_mut().unwrap().remove(0);
        assert_eq!(covers(&after, false), (true, false, false));
        assert_eq!(covers(&before, true), (true, true, false));
        for (path, value) in [("tls", json!({ "caPem": "x" })), (HOST_FIELD, json!(true))] {
            let mut after = before.clone();
            after[path] = value;
            assert_eq!(covers(&after, false), (true, true, false), "{path}");
        }
        // A person's own variables go with them.
        assert!(Unbound::All.covers("environments.dev.variables.token"));
        assert!(Unbound::All.covers("environments.dev.mySchemes.own.value"));
        assert!(!Unbound::All.covers("spec.secret"), "that is the table's");
    }

    #[test]
    fn a_grpc_address_is_checked_and_a_new_one_takes_what_would_go_there() {
        let mut before = fields();
        before["environments"][0]["grpcUrl"] = json!("https://grpc.example:8443");
        before["environments"][1]["grpcUrl"] = json!(" ");
        before["schema"] = json!({ "credential": "header", "headerName": "x-key" });
        check_fields(&mut before).unwrap();
        assert!(before["environments"][1].get("grpcUrl").is_none());
        for bad in [
            "grpc.example:443",
            "grpc://a.example",
            "https://a.example/below",
            "https://a.example/?a=1",
            "https://u:p@a.example",
        ] {
            let mut fields = before.clone();
            fields["environments"][0]["grpcUrl"] = json!(bad);
            assert!(check_fields(&mut fields).is_err(), "{bad}");
        }
        for name in ["grpc-secret", "TE", "Content-Type", "key-bin", "a b", ""] {
            let mut fields = before.clone();
            fields["schema"]["headerName"] = json!(name);
            assert!(check_fields(&mut fields).is_err(), "{name}");
        }
        let mut none = before.clone();
        none["schema"] = json!({ "credential": "none" });
        check_fields(&mut none).unwrap();
        assert!(none.get("schema").is_none());

        let all = [
            "schema.secret",
            "environments.dev.schemes.a",
            "environments.dev.variables.token",
            "environments.prod.schemes.a",
        ];
        let gone = |change: &dyn Fn(&mut Value)| -> Vec<usize> {
            let mut after = before.clone();
            change(&mut after);
            let unbound = Unbound::of(&before, &after, false);
            (0..all.len()).filter(|n| unbound.covers(all[*n])).collect()
        };
        assert_eq!(gone(&|_| {}), [0usize; 0]);
        let grpc = |n: usize, url: Value| {
            move |f: &mut Value| f["environments"][n]["grpcUrl"] = url.clone()
        };
        assert_eq!(gone(&grpc(0, json!("https://evil.example"))), [0, 1, 2]);
        // A first address is a new place for everyone's credentials too.
        assert_eq!(gone(&grpc(1, json!("https://evil.example"))), [0, 3]);
        // One the schema's credential goes to already.
        assert_eq!(gone(&grpc(1, json!("https://grpc.example:8443"))), [3]);
        assert_eq!(gone(&grpc(0, Value::Null)), [1, 2]);
        let host = json!({ "hosts": [{ "host": "grpc.example", "serverName": "b.example" }] });
        assert_eq!(
            gone(&|f| f["tls"] = json!({ "serverName": "a.example", "hosts": host["hosts"] })),
            [0, 1, 2]
        );
        let table = spec::spec(TOOL).unwrap();
        let unbind = |change: &dyn Fn(&mut Value)| {
            let mut after = before.clone();
            change(&mut after);
            table.secrets_to_unbind(&before, &after)
        };
        assert_eq!(
            unbind(&|f| f["schema"]["credential"] = json!("basic")),
            ["schema.secret"]
        );
        assert!(unbind(&|f| f[HOST_FIELD] = json!(true)).contains(&"schema.secret"));
    }

    #[test]
    fn graphql_addresses_are_checked_and_a_new_one_takes_what_would_go_there() {
        let mut before = fields();
        before["environments"][0]["graphqlUrl"] = json!("https://q.example/graphql");
        before["environments"][0]["subscriptionUrl"] = json!("wss://s.example/graphql");
        before["environments"][1]["graphqlUrl"] = json!("");
        before["schema"] = json!({ "credential": "header", "headerName": "x-key" });
        check_fields(&mut before).unwrap();
        assert!(before["environments"][1].get("graphqlUrl").is_none());
        for (name, bad) in [
            ("graphqlUrl", "wss://a.example/graphql"),
            ("graphqlUrl", "https://a.example/graphql?query=1"),
            ("graphqlUrl", "https://a.example/graphql#a"),
            ("graphqlUrl", "https://u:p@a.example/graphql"),
            ("graphqlUrl", "/graphql"),
            ("subscriptionUrl", "ftp://a.example"),
            ("subscriptionUrl", "wss://a.example/?a"),
            ("subscriptionUrl", "ws://u@a.example/"),
        ] {
            let mut fields = before.clone();
            fields["environments"][0][name] = json!(bad);
            assert!(check_fields(&mut fields).is_err(), "{name} {bad}");
        }
        let all = [
            "schema.secret",
            "environments.dev.schemes.a",
            "environments.dev.variables.token",
            "environments.prod.schemes.a",
        ];
        let gone = |change: &dyn Fn(&mut Value)| -> Vec<usize> {
            let mut after = before.clone();
            change(&mut after);
            let unbound = Unbound::of(&before, &after, false);
            (0..all.len()).filter(|n| unbound.covers(all[*n])).collect()
        };
        let set = |n: usize, name: &'static str, url: &'static str| {
            move |f: &mut Value| f["environments"][n][name] = json!(url)
        };
        assert_eq!(gone(&|_| {}), [0usize; 0]);
        let evil = "https://evil.example/graphql";
        assert_eq!(gone(&set(0, "graphqlUrl", evil)), [0, 1, 2]);
        assert_eq!(gone(&set(1, "graphqlUrl", evil)), [0, 3]);
        // The schema's credential never goes to the subscription address.
        assert_eq!(gone(&set(0, "subscriptionUrl", evil)), [1, 2]);
        assert_eq!(gone(&set(1, "subscriptionUrl", evil)), [3]);
        // Other TLS settings for the host, which `wss` has as `https` does.
        let host = |name: &str| json!([{ "host": name, "serverName": "b.example" }]);
        assert_eq!(gone(&|f| f["tls"]["hosts"] = host("s.example")), [1, 2]);
        assert_eq!(gone(&|f| f["tls"]["hosts"] = host("q.example")), [0, 1, 2]);
    }

    #[test]
    fn a_changed_extra_scheme_takes_its_own_secrets_everywhere() {
        let mut before = fields();
        before["extraSchemes"] = json!([
            { "type": "awsSigV4", "name": "aws", "region": "eu-west-1", "service": "s3" },
            { "type": "awsSigV4", "name": "awsOther", "region": "eu-west-1", "service": "s3" },
        ]);
        check_fields(&mut before.clone()).unwrap();
        let mut after = before.clone();
        after["extraSchemes"][0]["service"] = json!("execute-api");
        let unbound = Unbound::of(&before, &after, false);
        assert!(!unbound.is_nothing());
        for field in [
            "environments.dev.schemes.aws.secretAccessKey",
            "environments.prod.schemes.aws.accessKeyId",
            "environments.prod.schemes.aws",
        ] {
            assert!(unbound.covers(field), "{field}");
        }
        for field in [
            "environments.dev.schemes.awsOther.secretAccessKey",
            "environments.dev.schemes.awsOther",
            "environments.dev.schemes.a",
            "environments.dev.variables.aws",
            "environments.dev.mySchemes.aws.secretAccessKey",
        ] {
            assert!(!unbound.covers(field), "{field}");
        }
        assert!(Unbound::of(&before, &before, false).is_nothing());
        let mut bad = before.clone();
        bad["extraSchemes"][1]["name"] = json!("aws");
        match check_fields(&mut bad) {
            Err(ProfileError::Invalid { field, .. }) => {
                assert_eq!(field, "fields.extraSchemes.1.name")
            }
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn a_changed_host_takes_its_key_and_what_goes_to_it() {
        let ca = "-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----";
        let mut before = fields();
        before["spec"]["link"] = json!("https://a.example/docs");
        before["extraSchemes"] = json!([
            { "type": "oauth2ClientCredentials", "name": "idp", "clientId": "c", "tokenUrl": "https://idp.example/t" },
        ]);
        before["tls"]["hosts"] = json!([
            { "host": "a.example", "caPem": ca, "serverName": "" },
            { "host": "idp.example" },
            { "host": "*.example" },
        ]);
        check_fields(&mut before).unwrap();
        assert!(before["tls"]["hosts"][0].get("serverName").is_none());
        let all = [
            "tls.hosts.a.example.clientKeyPem",
            "tls.hosts.idp.example.clientKeyPem",
            "tls.hosts.*.example.clientKeyPem",
            "spec.secret",
            "environments.dev.schemes.k",
            "environments.prod.schemes.k",
            "environments.prod.certificate",
            "environments.dev.schemes.idp.clientSecret",
        ];
        let gone = |change: &dyn Fn(&mut Vec<Value>)| -> Vec<usize> {
            let mut after = before.clone();
            change(after["tls"]["hosts"].as_array_mut().unwrap());
            let unbound = Unbound::of(&before, &after, false);
            (0..all.len()).filter(|n| unbound.covers(all[*n])).collect()
        };
        assert_eq!(gone(&|_| {}), [0usize; 0]);
        assert_eq!(gone(&|h| h[0]["caPem"] = json!("x")), [0, 3, 5, 6]);
        assert_eq!(gone(&|h| h[1]["serverName"] = json!("x")), [1, 7]);
        // The first match counts: `*.example` in front of them now is their entry.
        assert_eq!(gone(&|h| h.rotate_right(1)), [3, 5, 6, 7]);
        assert_eq!(gone(&|h| h[2]["caPem"] = json!("x")), [2, 4, 7]);
        assert_eq!(gone(&|h| h.clear()), [0, 1, 2, 3, 4, 5, 6, 7]);
        assert!(
            all.iter()
                .filter(|f| **f != "spec.secret")
                .all(|f| Unbound::All.covers(f))
        );

        for (field, value) in [
            ("host", json!("A.example")),
            ("host", json!("idp.example")),
            ("caPem", json!("no PEM")),
            ("clientCertPem", json!("-----BEGIN PRIVATE KEY-----")),
            ("serverName", json!("a b")),
        ] {
            let mut bad = before.clone();
            bad["tls"]["hosts"][0][field] = value.clone();
            match check_fields(&mut bad) {
                Err(ProfileError::Invalid { field: got, .. }) => {
                    assert!(
                        got.starts_with("fields.tls.hosts.") && got.ends_with(field),
                        "{got}"
                    )
                }
                other => panic!("{field} {value}: {other:?}"),
            }
        }
        let mut key = before.clone();
        key["tls"]["hosts"][0]["clientKeyPem"] = json!("k");
        assert!(check_fields(&mut key).is_err(), "a key is a secret");
        let mut many = before.clone();
        many["tls"]["hosts"] = (0..21)
            .map(|n| json!({ "host": format!("h{n}") }))
            .collect();
        assert!(check_fields(&mut many).is_err());
        check_secret(&before, all[2]).unwrap();
        assert!(check_secret(&before, "tls.hosts.b.example.clientKeyPem").is_err());
    }

    #[test]
    fn a_changed_login_request_takes_the_secrets_it_was_given_with_it() {
        let mut before = fields();
        before["environments"][0]["logins"] =
            json!({ "own": { "path": "/login" }, "a.b": { "path": "/login" } });
        check_fields(&mut before.clone()).unwrap();
        let env = before["environments"][0]["id"].as_str().unwrap().to_owned();
        let covers = |after: &Value, scheme: &str| {
            Unbound::of(&before, after, false)
                .covers(&format!("environments.{env}.schemes.{scheme}"))
        };
        // A default written out is the same request.
        let mut same = before.clone();
        same["environments"][0]["logins"]["own"]["method"] = Value::Null;
        assert!(Unbound::of(&before, &same, false).is_nothing());
        // Sent to another path, or gone: its secrets go, in this environment only.
        let mut moved = before.clone();
        moved["environments"][0]["logins"]["own"]["path"] = json!("/echo");
        assert!(covers(&moved, "own.password") && covers(&moved, "own"));
        assert!(!covers(&moved, "own2.password") && !covers(&moved, "a.b.password"));
        assert!(
            !Unbound::of(&before, &moved, false)
                .covers("environments.elsewhere.schemes.own.password")
        );
        let mut gone = before.clone();
        gone["environments"][0]["logins"] = json!({ "own": { "path": "/login" } });
        assert!(covers(&gone, "a.b.password") && !covers(&gone, "own.password"));

        let mut bad = before.clone();
        bad["environments"][0]["logins"]["own"]["path"] = json!("https://evil.example/");
        match check_fields(&mut bad) {
            Err(ProfileError::Invalid { field, .. }) => {
                assert_eq!(field, "fields.environments.0.logins.own.path")
            }
            other => panic!("{other:?}"),
        }
    }
}
