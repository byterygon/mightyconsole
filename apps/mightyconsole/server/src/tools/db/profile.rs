//! A Databases connection (DOC-33): what the profile form saves and what `db.connect` connects
//! with. Name, description and owner are every profile's; the rest is the database's.
//!
//! - `engine`: `postgresql`, the only value.
//! - `host`, `port` (5432 when absent); `database` and `user`, both required.
//! - `tls`: the tool's usual `TlsOptions`. On: `SSLRequest`, then TLS, never plaintext instead.
//!   Off: plaintext, and the connection says it is unencrypted.
//! - `applicationName` ("Mightyconsole" when absent), `defaultRowLimit` (none when absent).
//!
//! A record whose `kind` is `map` is a map source instead ([`super::mapsource`]).
//!
//! Secrets: `password`, `tls.clientKeyPem`. Target fields: `host`, `port`, `tls.enabled`,
//! `tls.caPem`, `tls.serverName` and the line ([`crate::profiles::spec`]).

use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;
use ts_rs::TS;

use crate::core::tls::TlsOptions;

/// The only engine.
pub const ENGINE: &str = "postgresql";

/// The port when the profile names none.
pub const DEFAULT_PORT: u16 = 5432;

/// The application name when the profile names none.
pub const DEFAULT_APPLICATION_NAME: &str = "Mightyconsole";

/// PostgreSQL keeps 63 bytes of an application name (NAMEDATALEN - 1).
const MAX_APPLICATION_NAME: usize = 63;

/// A Databases profile as `profiles::connect` builds it, with its secrets.
#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConnectDbProfile {
    pub name: String,
    pub engine: String,
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    /// A secret.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub password: Option<String>,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub tls: Option<TlsOptions>,
    pub application_name: String,
    #[serde(default)]
    #[ts(optional = nullable)]
    pub default_row_limit: Option<u64>,
}

impl std::fmt::Debug for ConnectDbProfile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConnectDbProfile")
            .field("name", &self.name)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("database", &self.database)
            .field("user", &self.user)
            .field("tls", &self.tls)
            .finish_non_exhaustive()
    }
}

impl ConnectDbProfile {
    /// Whether the connection uses TLS.
    pub fn tls_on(&self) -> bool {
        self.tls.as_ref().and_then(|t| t.enabled) == Some(true)
    }
}

/// A field of the record that is not right: its path under `fields` and why.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FieldError {
    pub field: String,
    pub message: String,
}

pub(super) fn bad(field: &str, message: &str) -> FieldError {
    FieldError {
        field: format!("fields.{field}"),
        message: message.to_owned(),
    }
}

fn text<'a>(fields: &'a Value, key: &str) -> Option<&'a str> {
    fields.get(key).and_then(Value::as_str).map(str::trim)
}

/// Checks a record's fields before it is saved or tested (the secrets are checked apart).
pub fn check_fields(fields: &Value) -> Result<(), FieldError> {
    match fields.get("kind") {
        None | Some(Value::Null) => {}
        Some(_) if super::mapsource::is_map(fields) => {
            return super::mapsource::check_fields(fields);
        }
        Some(_) => return Err(bad("kind", "map, or absent for a database")),
    }
    if fields.get("engine").and_then(Value::as_str) != Some(ENGINE) {
        return Err(bad("engine", "postgresql is the only engine"));
    }
    match text(fields, "host") {
        Some(h) if !h.is_empty() && !h.contains(char::is_whitespace) => {}
        _ => return Err(bad("host", "a host name or address")),
    }
    match fields.get("port") {
        None | Some(Value::Null) => {}
        Some(p) if p.as_u64().is_some_and(|p| (1..=65535).contains(&p)) => {}
        Some(_) => return Err(bad("port", "a port from 1 to 65535")),
    }
    for key in ["database", "user"] {
        if text(fields, key).is_none_or(str::is_empty) {
            return Err(bad(key, "required"));
        }
    }
    match fields.get("applicationName") {
        None | Some(Value::Null) => {}
        Some(Value::String(s))
            if s.len() <= MAX_APPLICATION_NAME && !s.chars().any(char::is_control) => {}
        Some(_) => {
            return Err(bad(
                "applicationName",
                "at most 63 bytes, without control characters",
            ));
        }
    }
    match fields.get("defaultRowLimit") {
        None | Some(Value::Null) => {}
        Some(n) if n.as_u64().is_some_and(|n| n > 0) => {}
        Some(_) => return Err(bad("defaultRowLimit", "a number of rows above 0")),
    }
    match fields.pointer("/tls/enabled") {
        None | Some(Value::Null | Value::Bool(_)) => Ok(()),
        Some(_) => Err(bad("tls.enabled", "on or off")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_record_needs_its_engine_host_database_and_user() {
        let good =
            json!({ "engine": "postgresql", "host": "db.lan", "database": "shop", "user": "app" });
        assert_eq!(check_fields(&good), Ok(()));
        let field = |f: Value| check_fields(&f).unwrap_err().field;
        let with = |k: &str, v: Value| {
            let mut f = good.clone();
            f[k] = v;
            f
        };
        assert_eq!(field(with("engine", json!("mysql"))), "fields.engine");
        assert_eq!(
            field(json!({ "host": "db.lan", "database": "d", "user": "u" })),
            "fields.engine"
        );
        assert_eq!(field(with("host", json!(" "))), "fields.host");
        assert_eq!(field(with("host", json!("a b"))), "fields.host");
        assert_eq!(field(with("port", json!(0))), "fields.port");
        assert_eq!(field(with("port", json!(70000))), "fields.port");
        assert_eq!(field(with("port", json!("5432"))), "fields.port");
        assert_eq!(field(with("database", json!(""))), "fields.database");
        assert_eq!(field(with("user", Value::Null)), "fields.user");
        assert_eq!(
            field(with("applicationName", json!("x".repeat(64)))),
            "fields.applicationName"
        );
        assert_eq!(
            field(with("applicationName", json!("a\nb"))),
            "fields.applicationName"
        );
        assert_eq!(
            field(with("defaultRowLimit", json!(0))),
            "fields.defaultRowLimit"
        );
        assert_eq!(
            field(with("tls", json!({ "enabled": "yes" }))),
            "fields.tls.enabled"
        );
        assert_eq!(check_fields(&with("port", json!(6432))), Ok(()));
        assert_eq!(check_fields(&with("defaultRowLimit", json!(1000))), Ok(()));
    }
}
