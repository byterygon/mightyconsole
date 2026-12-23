//! The RabbitMQ profile (DOC-36 §5.1, version 1): what the form saves and what `rabbitmq.connect`
//! connects with.
//!
//! - `managementUrl`: the HTTP API, `http` or `https`, with a path prefix if it has one. Required.
//! - `amqp`: `{ addresses, tls }`; `null` means administration only. A record without the field
//!   reads as `null`: the target check ([`crate::profiles::spec`]) cannot tell the two apart, so
//!   the server never fills in an address the person did not save.
//! - `username`, for both; `vhost`, the virtual host opened first (`/` when absent).
//! - `tls`: the CA, client certificate and expected name, for both. Whether TLS is used comes from
//!   the URL's scheme and from `amqp.tls`.
//!
//! The messages' `schemas` and `mappings` come from the record's `extras`.
//!
//! Secrets: `password` and `clientKeyPem`, bound to `managementUrl`, `amqp`, `tls.caPem` and
//! `tls.serverName`.

use std::fmt;

use message_codecs::{Codecs, CodecsConfig, LocalSchema, SchemaIssue, SchemaMapping};
use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;
use ts_rs::TS;
use url::Url;

use crate::core::tls::TlsOptions;

/// The virtual host when the profile names none.
pub const DEFAULT_VHOST: &str = "/";

/// Where RabbitMQ's AMQP listeners are, tried in order.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqAmqp {
    /// `host:port`.
    pub addresses: Vec<String>,
    pub tls: bool,
}

/// The profile as [`crate::profiles::connect`] builds it from the stored record, with its secrets.
#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConnectRabbitmqProfile {
    pub name: String,
    pub management_url: String,
    /// `null`: administration only.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub amqp: Option<RabbitmqAmqp>,
    pub username: String,
    /// Secret `password`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub password: Option<String>,
    pub vhost: String,
    /// `clientKeyPem` is the secret `clientKeyPem`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub tls: Option<TlsOptions>,
    /// The profile's `extras.schemas`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub schemas: Option<Vec<LocalSchema>>,
    /// The profile's `extras.mappings` (queues and exchanges).
    #[serde(default)]
    #[ts(optional = nullable)]
    pub mappings: Option<Vec<SchemaMapping>>,
}

/// The connection's message codecs and what is wrong with the schemas and mappings left out. There
/// is no registry, so the Confluent wire format is looked for only where a mapping says so.
pub fn codecs(profile: &ConnectRabbitmqProfile) -> (Codecs, Vec<SchemaIssue>) {
    let codecs = Codecs::new(CodecsConfig {
        wire_format_on: Some(Vec::new()),
        local_schemas: profile.schemas.clone().unwrap_or_default(),
        mappings: profile.mappings.clone().unwrap_or_default(),
        ..CodecsConfig::default()
    });
    let issues = codecs.issues().to_vec();
    (codecs, issues)
}

impl fmt::Debug for ConnectRabbitmqProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ConnectRabbitmqProfile")
            .field("name", &self.name)
            .field("management_url", &self.management_url)
            .field("amqp", &self.amqp)
            .field("username", &self.username)
            .field("vhost", &self.vhost)
            .field("tls", &self.tls)
            .finish_non_exhaustive()
    }
}

/// The HTTP API's address, or what is wrong with it. The message never repeats the text: it may
/// hold a password.
pub fn management_url(text: &str) -> Result<Url, &'static str> {
    let url = Url::parse(text.trim()).map_err(|_| "not a URL, e.g. http://127.0.0.1:15672")?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err("the URL must start with http:// or https://");
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err("put the user name and the password in their own fields, not in the URL");
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err("the URL may have a path, but no ? or #");
    }
    Ok(url)
}

/// `host:port` in its parts (`[::1]:5672` too); `None` for anything else.
pub fn split_address(address: &str) -> Option<(&str, u16)> {
    let (host, port) = address.rsplit_once(':')?;
    let port = port.parse().ok().filter(|p| *p != 0)?;
    let host = match host.strip_prefix('[') {
        Some(v6) => v6.strip_suffix(']')?,
        None if host.contains(':') => return None,
        None => host,
    };
    let bad = |c: char| c.is_whitespace() || c.is_control() || "/@?#[]".contains(c);
    (!host.is_empty() && !host.contains(bad)).then_some((host, port))
}

/// The user name as HTTP Basic can carry it, or what is wrong with it.
pub fn check_username(name: &str) -> Result<(), &'static str> {
    if name.is_empty() {
        return Err("a user name is required");
    }
    if name.contains(':') {
        return Err("a user name with a colon cannot sign in to the HTTP API (HTTP Basic)");
    }
    Ok(())
}

/// Checks a record's fields before it is saved or tested: the path under `fields` and why.
pub fn check_fields(fields: &Value) -> Result<(), (&'static str, &'static str)> {
    let url = fields["managementUrl"].as_str().unwrap_or_default();
    management_url(url).map_err(|e| ("fields.managementUrl", e))?;
    let user = fields["username"].as_str().unwrap_or_default();
    check_username(user).map_err(|e| ("fields.username", e))?;
    match &fields["vhost"] {
        Value::Null | Value::String(_) => {}
        _ => return Err(("fields.vhost", "a virtual host's name")),
    }
    let amqp = &fields["amqp"];
    if amqp.is_null() {
        return Ok(());
    }
    let addresses = amqp["addresses"]
        .as_array()
        .filter(|list| !list.is_empty())
        .ok_or((
            "fields.amqp.addresses",
            "at least one host:port, or no AMQP at all",
        ))?;
    for address in addresses {
        if address.as_str().and_then(split_address).is_none() {
            return Err((
                "fields.amqp.addresses",
                "use host:port, e.g. 127.0.0.1:5672",
            ));
        }
    }
    if !amqp["tls"].is_boolean() {
        return Err(("fields.amqp.tls", "on or off"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_record_needs_its_url_and_user_and_sound_amqp_addresses() {
        let good = json!({ "managementUrl": "https://mq.lan/rabbit/", "username": "app", "vhost": "/",
            "amqp": { "addresses": ["mq1.lan:5671", "[::1]:5671"], "tls": true } });
        assert_eq!(check_fields(&good), Ok(()));
        let field = |key: &str, value: Value| {
            let mut fields = good.clone();
            fields[key] = value;
            check_fields(&fields).err().map(|(field, _)| field)
        };
        for url in [
            json!(null),
            json!(""),
            json!("mq.lan:15672"),
            json!("amqp://mq.lan"),
            json!("http://app:pw@mq.lan"),
            json!("http://mq.lan/?x=1"),
            json!("http://mq.lan/#/queues"),
        ] {
            assert_eq!(
                field("managementUrl", url.clone()),
                Some("fields.managementUrl"),
                "{url}"
            );
        }
        for user in [json!(null), json!(""), json!("a:b")] {
            assert_eq!(field("username", user), Some("fields.username"));
        }
        assert_eq!(field("vhost", json!(1)), Some("fields.vhost"));
        assert_eq!(field("vhost", Value::Null), None);
        // Administration only.
        assert_eq!(field("amqp", Value::Null), None);
        for addresses in [
            json!([]),
            json!("mq:5672"),
            json!(["mq"]),
            json!(["mq:0"]),
            json!(["mq:99999"]),
            json!([":5672"]),
            json!(["amqp://mq:5672"]),
            json!(["app:pw@mq:5672"]),
            json!(["::1:5672"]),
        ] {
            assert_eq!(
                field("amqp", json!({ "addresses": addresses, "tls": false })),
                Some("fields.amqp.addresses"),
                "{addresses}"
            );
        }
        assert_eq!(
            field("amqp", json!({ "addresses": ["mq:5672"] })),
            Some("fields.amqp.tls")
        );
    }

    #[test]
    fn a_password_in_the_url_is_refused_without_repeating_it() {
        let why = management_url("http://app:hunter2@mq.lan").unwrap_err();
        assert!(!why.contains("hunter2"));
    }

    #[test]
    fn debug_shows_no_secret() {
        let profile: ConnectRabbitmqProfile = serde_json::from_value(json!({
            "name": "n", "managementUrl": "https://mq", "username": "app", "password": "hunter2",
            "vhost": "/", "tls": { "clientKeyPem": "KEYhunter2" }
        }))
        .unwrap();
        let text = format!("{profile:?}");
        assert!(text.contains("app") && !text.contains("hunter2"), "{text}");
    }
}
