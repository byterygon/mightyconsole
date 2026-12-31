//! TLS settings of one host (DOC-40 §6.1): its own CA, expected name and client certificate, whole
//! in place of the API's general ones. A record keeps them in `tls.hosts`; the first entry that
//! matches a host counts.

use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;
use ts_rs::TS;
use url::Url;

use super::ConnectApiProfile;
use crate::core::tls::TlsOptions;

pub const MAX_HOSTS: usize = 20;

/// An entry of the API's list of hosts.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiTlsHost {
    /// `api.example.com`, or `*.example.com` for the names one level below; no port.
    pub host: String,
    #[serde(flatten)]
    pub tls: TlsOptions,
}

/// Refuses a host that is not written as addresses are compared, saying how to write it.
pub fn check_host(text: &str) -> Result<(), String> {
    let (star, name) = match text.strip_prefix("*.") {
        Some(name) => ("*.", name),
        None => ("", text),
    };
    let url = Url::parse(&format!("https://{}/", name.trim())).ok();
    let host = url.as_ref().and_then(Url::host);
    let is_name = matches!(host, Some(url::Host::Domain(_)));
    let Some(host) = host
        .map(|h| h.to_string())
        .filter(|h| !h.contains('*') && (star.is_empty() || is_name))
    else {
        return Err("a host such as api.example.com or *.example.com".into());
    };
    let right = format!("{star}{}", host.trim_end_matches('.'));
    match right == text {
        true => Ok(()),
        false => Err(format!("write it as {right}")),
    }
}

/// Whether the entry `pattern` is for `host`.
pub fn matches(pattern: &str, host: &str) -> bool {
    let host = host.trim_end_matches('.');
    match pattern.strip_prefix("*.") {
        Some(rest) => host
            .split_once('.')
            .is_some_and(|(label, parent)| !label.is_empty() && parent == rest),
        None => host == pattern,
    }
}

/// The host of `address` when TLS is spoken with it.
pub fn https_host(address: &str) -> Option<String> {
    let url = Url::parse(address.trim()).ok()?;
    matches!(url.scheme(), "https" | "wss").then(|| url.host_str().map(str::to_owned))?
}

/// The entries of a record's `fields`, in their order.
pub fn entries(fields: &Value) -> impl Iterator<Item = (&str, &Value)> {
    let all = fields["tls"]["hosts"].as_array().into_iter().flatten();
    all.filter_map(|e| Some((e["host"].as_str()?, e)))
}

/// The secret that holds the key of the entry `host`.
pub fn key_field(host: &str) -> String {
    format!("tls.hosts.{host}.clientKeyPem")
}

impl ConnectApiProfile {
    /// The settings `host` is reached with, and the path of the entry they are.
    pub fn tls_of(&self, host: &str) -> (String, TlsOptions) {
        match self.tls_hosts.iter().find(|e| matches(&e.host, host)) {
            Some(entry) => (format!("tls.hosts.{}", entry.host), entry.tls.clone()),
            None => ("tls".into(), self.tls.clone().unwrap_or_default()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_host_is_written_one_way_and_a_wildcard_takes_one_level() {
        for ok in [
            "api.example.com",
            "*.example.com",
            "localhost",
            "10.0.0.1",
            "[::1]",
        ] {
            check_host(ok).unwrap_or_else(|e| panic!("{ok}: {e}"));
        }
        for (bad, right) in [
            ("API.example.com", "write it as api.example.com"),
            ("api.example.com:8443", "write it as api.example.com"),
            ("api.example.com.", "write it as api.example.com"),
            ("*.Example.com", "write it as *.example.com"),
            ("bücher.example", "write it as xn--bcher-kva.example"),
            ("10.1", "write it as 10.0.0.1"),
            ("*", "a host such as"),
            ("*.10.0.0.1", "a host such as"),
            ("a.*.example.com", "a host such as"),
            ("", "a host such as"),
        ] {
            let why = check_host(bad).unwrap_err();
            assert!(why.contains(right), "{bad}: {why}");
        }
        assert!(matches("*.example.com", "a.example.com"));
        assert!(matches("a.example.com", "a.example.com."));
        for other in [
            "example.com",
            "a.b.example.com",
            ".example.com",
            "aexample.com",
        ] {
            assert!(!matches("*.example.com", other), "{other}");
        }
        assert_eq!(
            https_host("https://A.example:1/x").as_deref(),
            Some("a.example")
        );
        assert_eq!(https_host("http://a.example"), None);
    }
}
