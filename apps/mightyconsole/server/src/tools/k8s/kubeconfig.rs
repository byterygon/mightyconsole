//! The kubeconfig of a Kubernetes profile (DOC-21 §8.1, §8.5 `k8s.kubeconfig.inspect`): parsed
//! on the server, one context at a time turned into what the client needs, and checked first.
//!
//! A kubeconfig can make the program that reads it reach more than the cluster. Mightyconsole
//! reads it on the server, for people who are not the server's operator, so a context is refused
//! (DOC-21 Open questions 89 and 90) when it would:
//!
//! - read a file on the server's machine: `certificate-authority`, `client-certificate`,
//!   `client-key`, `tokenFile` (the `*-data` forms and `token` carry the same values inline);
//! - run a program there: `exec`. Not in v0.1, whatever the profile's `allowExecPlugins` says
//!   (DOC-21 Open question 89): that switch is a host-access field (DOC-25 §3.4.2), but the
//!   program is in the kubeconfig, which a draft's Test or a later change of the secret could
//!   set without `profiles.hostAccess`. The switch only changes the wording until the gate is
//!   decided;
//! - skip TLS verification: `insecure-skip-tls-verify` (spec §4.2: there is no "skip
//!   verification");
//! - go out another way than the profile's Reached from: `proxy-url`;
//! - refresh against an identity provider outside the cluster: `auth-provider`;
//! - send its credentials in clear: an `http://` server.
//!
//! Nothing here connects. Errors and warnings name the context, never a credential.

use std::collections::BTreeMap;

use base64::Engine as _;
use kube::config::{AuthInfo, Cluster, Kubeconfig, NamedAuthInfo, NamedCluster};
use schemars::JsonSchema;
use secrecy::ExposeSecret as _;
use serde::Serialize;
use ts_rs::TS;

use super::TOOL;
use crate::core::ToolError;
use crate::core::tls::TlsOptions;

/// The largest kubeconfig accepted (a kubeconfig with many contexts and embedded certificates
/// is tens of KiB).
pub const MAX_KUBECONFIG: usize = 1024 * 1024;

/// How a context's user signs in, as the profile form shows it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum AuthKind {
    Token,
    ClientCert,
    Basic,
    Exec,
    AuthProvider,
    None,
}

/// One context of a kubeconfig, for the profile form (`k8s.kubeconfig.inspect`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContextInfo {
    pub name: String,
    pub cluster: String,
    /// The cluster's API server URL.
    pub server: String,
    pub user: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub namespace: Option<String>,
    pub auth_kind: AuthKind,
    /// The program an `exec` user runs (`aws`, `gke-gcloud-auth-plugin`, `kubelogin`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub exec_command: Option<String>,
    /// Why Mightyconsole cannot connect with this context as it is; `None` when it can (with
    /// exec plugins allowed for an `exec` user).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub refused: Option<String>,
}

/// What `k8s.kubeconfig.inspect` returns.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct KubeconfigInfo {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub current_context: Option<String>,
    pub contexts: Vec<ContextInfo>,
    /// Problems that do not stop every context: a context naming a missing cluster or user,
    /// the current context missing.
    pub warnings: Vec<String>,
}

/// Parses a kubeconfig (YAML or JSON; several documents are merged as kubectl does).
pub fn parse(text: &str) -> Result<Kubeconfig, ToolError> {
    if text.trim().is_empty() {
        return Err(ToolError::invalid(
            TOOL,
            "kubeconfig",
            "the kubeconfig is empty",
        ));
    }
    if text.len() > MAX_KUBECONFIG {
        return Err(ToolError::invalid(
            TOOL,
            "kubeconfig",
            format!("the kubeconfig is over {} KiB", MAX_KUBECONFIG / 1024),
        ));
    }
    // The parser's message may quote the text it stopped at, a credential included: say only
    // where.
    Kubeconfig::from_yaml(text).map_err(|e| {
        let text = e.to_string();
        let at = text
            .find(" at line ")
            .map(|i| {
                text[i..]
                    .split(['\n', ','])
                    .next()
                    .unwrap_or_default()
                    .to_owned()
            })
            .unwrap_or_default();
        ToolError::invalid(TOOL, "kubeconfig", format!("not a kubeconfig{at}"))
    })
}

fn named_cluster<'a>(config: &'a Kubeconfig, name: &str) -> Option<&'a NamedCluster> {
    config.clusters.iter().find(|c| c.name == name)
}

fn named_user<'a>(config: &'a Kubeconfig, name: &str) -> Option<&'a NamedAuthInfo> {
    config.auth_infos.iter().find(|u| u.name == name)
}

fn auth_kind(user: &AuthInfo) -> AuthKind {
    if user.exec.is_some() {
        AuthKind::Exec
    } else if user.auth_provider.is_some() {
        AuthKind::AuthProvider
    } else if user.token.is_some() || user.token_file.is_some() {
        AuthKind::Token
    } else if user.client_certificate_data.is_some() || user.client_certificate.is_some() {
        AuthKind::ClientCert
    } else if user.username.is_some() {
        AuthKind::Basic
    } else {
        AuthKind::None
    }
}

/// Why `cluster` cannot be used, if it cannot.
fn cluster_refusal(cluster: &Cluster) -> Option<String> {
    let server = cluster.server.as_deref().unwrap_or_default().trim();
    if server.is_empty() {
        return Some("its cluster has no server".into());
    }
    if !server.starts_with("https://") {
        return Some(
            "its server is not https://: Mightyconsole does not send Kubernetes credentials in \
             clear"
                .into(),
        );
    }
    if cluster.insecure_skip_tls_verify == Some(true) {
        return Some(
            "it sets insecure-skip-tls-verify: Mightyconsole always verifies TLS; put the \
             cluster's CA in certificate-authority-data instead"
                .into(),
        );
    }
    if cluster.certificate_authority.is_some() {
        return Some(
            "its certificate-authority is a file path: the server does not read its own files \
             for a profile; use certificate-authority-data"
                .into(),
        );
    }
    if cluster.proxy_url.is_some() {
        return Some(
            "it sets proxy-url: a profile goes out through its Reached from; remove proxy-url \
             and pick the proxy there"
                .into(),
        );
    }
    None
}

/// Why `user` cannot be used, if it cannot; `allow_exec` is the profile's exec plugin switch.
fn user_refusal(user: &AuthInfo, allow_exec: bool) -> Option<String> {
    let file = |field: &str, inline: &str| {
        Some(format!(
            "its user's {field} is a file path: the server does not read its own files for a \
             profile; use {inline}"
        ))
    };
    if user.token_file.is_some() {
        return file("tokenFile", "token");
    }
    if user.client_certificate.is_some() {
        return file("client-certificate", "client-certificate-data");
    }
    if user.client_key.is_some() {
        return file("client-key", "client-key-data");
    }
    if let Some(provider) = &user.auth_provider {
        return Some(format!(
            "its user signs in with the {} auth-provider, which Mightyconsole does not support; \
             use a token or an exec plugin",
            provider.name
        ));
    }
    if let Some(exec) = &user.exec {
        let program = exec.command.as_deref().unwrap_or("(no command)");
        return Some(if allow_exec {
            format!(
                "its user runs the exec plugin {program} on the server's machine: Mightyconsole \
                 does not run exec plugins yet; use a token or a client certificate"
            )
        } else {
            format!(
                "its user runs the exec plugin {program} on the server's machine: exec plugins \
                 are off for this profile"
            )
        });
    }
    if user.client_certificate_data.is_some() != user.client_key_data.is_some() {
        return Some(
            "its user has a client certificate without its key, or a key without its \
                     certificate"
                .into(),
        );
    }
    None
}

/// Every context of `config`, checked; nothing is connected.
pub fn inspect(config: &Kubeconfig, allow_exec: bool) -> KubeconfigInfo {
    let mut warnings = Vec::new();
    let contexts = config
        .contexts
        .iter()
        .map(|named| {
            let context = named.context.clone().unwrap_or_default();
            let cluster = named_cluster(config, &context.cluster).and_then(|c| c.cluster.clone());
            let user_name = context.user.clone().unwrap_or_default();
            let user = named_user(config, &user_name).and_then(|u| u.auth_info.clone());
            let mut refused = match &cluster {
                None => {
                    warnings.push(format!(
                        "context {} names the cluster {:?}, which the kubeconfig does not have",
                        named.name, context.cluster
                    ));
                    Some(format!("its cluster {:?} is missing", context.cluster))
                }
                Some(cluster) => cluster_refusal(cluster),
            };
            if refused.is_none() && !user_name.is_empty() && user.is_none() {
                warnings.push(format!(
                    "context {} names the user {user_name:?}, which the kubeconfig does not have",
                    named.name
                ));
                refused = Some(format!("its user {user_name:?} is missing"));
            }
            if refused.is_none()
                && let Some(user) = &user
            {
                refused = user_refusal(user, allow_exec);
            }
            let user = user.unwrap_or_default();
            ContextInfo {
                name: named.name.clone(),
                cluster: context.cluster.clone(),
                server: cluster
                    .and_then(|c| c.server)
                    .unwrap_or_default()
                    .trim()
                    .to_owned(),
                user: user_name,
                namespace: context.namespace.filter(|n| !n.is_empty()),
                auth_kind: auth_kind(&user),
                exec_command: user.exec.and_then(|e| e.command),
                refused,
            }
        })
        .collect::<Vec<_>>();
    if let Some(current) = &config.current_context
        && !current.is_empty()
        && !contexts.iter().any(|c| &c.name == current)
    {
        warnings.push(format!(
            "the current-context {current} is not one of the kubeconfig's contexts"
        ));
    }
    KubeconfigInfo {
        current_context: config.current_context.clone().filter(|c| !c.is_empty()),
        contexts,
        warnings,
    }
}

/// What the client of one context needs: the API server, its TLS, and the user to sign in as.
pub struct ContextConfig {
    pub name: String,
    pub server: String,
    /// The context's namespace, `default` when it names none.
    pub namespace: String,
    /// The pinned CA, the client certificate and key, the expected name.
    pub tls: TlsOptions,
    /// The user without its client certificate (TLS carries it): token, basic, exec,
    /// impersonation.
    pub auth: AuthInfo,
}

impl std::fmt::Debug for ContextConfig {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ContextConfig")
            .field("name", &self.name)
            .field("server", &self.server)
            .field("namespace", &self.namespace)
            .finish_non_exhaustive()
    }
}

/// `*-data` base64 to the PEM text it holds.
fn pem_data(field: &'static str, data: &str) -> Result<String, ToolError> {
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data.split_whitespace().collect::<String>())
        .map_err(|_| ToolError::invalid(TOOL, "kubeconfig", format!("{field} is not base64")))?;
    String::from_utf8(bytes)
        .map_err(|_| ToolError::invalid(TOOL, "kubeconfig", format!("{field} is not PEM text")))
}

/// The context `name` of `config`, checked and ready for the client; `allow_exec` is the
/// profile's exec plugin switch.
pub fn context(
    config: &Kubeconfig,
    name: &str,
    allow_exec: bool,
) -> Result<ContextConfig, ToolError> {
    let named = config
        .contexts
        .iter()
        .find(|c| c.name == name)
        .ok_or_else(|| {
            ToolError::not_found(
                TOOL,
                "context",
                format!("the kubeconfig has no context {name}"),
            )
        })?;
    let info = inspect(
        &Kubeconfig {
            contexts: vec![named.clone()],
            current_context: None,
            ..config.clone()
        },
        allow_exec,
    );
    let checked = info.contexts.into_iter().next().expect("one context");
    if let Some(refused) = checked.refused {
        return Err(ToolError::invalid(
            TOOL,
            "kubeconfig",
            format!("context {name} cannot be used: {refused}"),
        ));
    }
    let context = named.context.clone().unwrap_or_default();
    let cluster = named_cluster(config, &context.cluster)
        .and_then(|c| c.cluster.clone())
        .unwrap_or_default();
    let mut auth = context
        .user
        .as_deref()
        .and_then(|u| named_user(config, u))
        .and_then(|u| u.auth_info.clone())
        .unwrap_or_default();
    let ca_pem = cluster
        .certificate_authority_data
        .as_deref()
        .map(|d| pem_data("certificate-authority-data", d))
        .transpose()?;
    let client_cert_pem = auth
        .client_certificate_data
        .take()
        .map(|d| pem_data("client-certificate-data", &d))
        .transpose()?;
    let client_key_pem = auth
        .client_key_data
        .take()
        .map(|d| pem_data("client-key-data", d.expose_secret()))
        .transpose()?;
    Ok(ContextConfig {
        name: name.to_owned(),
        server: checked.server,
        namespace: checked.namespace.unwrap_or_else(|| "default".into()),
        tls: TlsOptions {
            enabled: Some(true),
            ca_pem,
            client_cert_pem,
            client_key_pem,
            server_name: cluster.tls_server_name.filter(|n| !n.is_empty()),
        },
        auth,
    })
}

/// The contexts a profile shows: `chosen` (the profile's `contexts`) in the kubeconfig's order,
/// or every context when it chose none.
pub fn shown(info: &KubeconfigInfo, chosen: Option<&[String]>) -> Vec<String> {
    let all = info.contexts.iter().map(|c| c.name.clone());
    match chosen.filter(|c| !c.is_empty()) {
        None => all.collect(),
        Some(chosen) => all.filter(|c| chosen.contains(c)).collect(),
    }
}

/// The context to open when the caller names none: `defaultContext`, else the kubeconfig's
/// current context, else the first one.
pub fn default_context(info: &KubeconfigInfo, default: Option<&str>) -> Option<String> {
    let names: BTreeMap<&str, ()> = info
        .contexts
        .iter()
        .map(|c| (c.name.as_str(), ()))
        .collect();
    default
        .filter(|d| names.contains_key(d))
        .map(str::to_owned)
        .or_else(|| {
            info.current_context
                .clone()
                .filter(|c| names.contains_key(c.as_str()))
        })
        .or_else(|| info.contexts.first().map(|c| c.name.clone()))
}

#[cfg(test)]
mod tests {
    use super::*;

    const CA: &str = "-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n";

    fn b64(text: &str) -> String {
        base64::engine::general_purpose::STANDARD.encode(text)
    }

    fn kubeconfig(cluster: &str, user: &str) -> String {
        format!(
            "apiVersion: v1\nkind: Config\ncurrent-context: lab\nclusters:\n- name: lab\n  \
             cluster:\n{cluster}\nusers:\n- name: admin\n  user:\n{user}\ncontexts:\n- name: \
             lab\n  context:\n    cluster: lab\n    user: admin\n    namespace: shop\n"
        )
    }

    fn ok_cluster() -> String {
        format!(
            "    server: https://10.0.0.1:6443\n    certificate-authority-data: {}",
            b64(CA)
        )
    }

    fn refused(cluster: &str, user: &str, allow_exec: bool) -> Option<String> {
        let config = parse(&kubeconfig(cluster, user)).unwrap();
        inspect(&config, allow_exec).contexts[0].refused.clone()
    }

    #[test]
    fn a_token_context_is_ready_for_the_client() {
        let config = parse(&kubeconfig(&ok_cluster(), "    token: abc.def")).unwrap();
        let info = inspect(&config, false);
        assert_eq!(info.current_context.as_deref(), Some("lab"));
        let c = &info.contexts[0];
        assert_eq!((c.auth_kind, c.refused.as_deref()), (AuthKind::Token, None));
        assert_eq!(c.server, "https://10.0.0.1:6443");
        assert_eq!(c.namespace.as_deref(), Some("shop"));
        let ready = context(&config, "lab", false).unwrap();
        assert_eq!(ready.tls.ca_pem.as_deref(), Some(CA));
        assert_eq!(ready.namespace, "shop");
        assert_eq!(
            ready
                .auth
                .token
                .as_ref()
                .map(|t| t.expose_secret().to_owned()),
            Some("abc.def".into())
        );
    }

    #[test]
    fn a_client_certificate_moves_to_tls() {
        let user = format!(
            "    client-certificate-data: {}\n    client-key-data: {}",
            b64("CERT"),
            b64("KEY")
        );
        let config = parse(&kubeconfig(&ok_cluster(), &user)).unwrap();
        let ready = context(&config, "lab", false).unwrap();
        assert_eq!(ready.tls.client_cert_pem.as_deref(), Some("CERT"));
        assert_eq!(ready.tls.client_key_pem.as_deref(), Some("KEY"));
        assert!(
            ready.auth.client_certificate_data.is_none() && ready.auth.client_key_data.is_none()
        );
        assert_eq!(
            inspect(&config, false).contexts[0].auth_kind,
            AuthKind::ClientCert
        );
    }

    #[test]
    fn what_reaches_the_servers_machine_or_skips_tls_is_refused() {
        let token = "    token: t";
        let cases = [
            ("    server: http://10.0.0.1:8080", token, "not https"),
            (
                "    server: https://x\n    insecure-skip-tls-verify: true",
                token,
                "insecure-skip-tls-verify",
            ),
            (
                "    server: https://x\n    certificate-authority: /etc/ca.crt",
                token,
                "certificate-authority is a file",
            ),
            (
                "    server: https://x\n    proxy-url: http://proxy:3128",
                token,
                "proxy-url",
            ),
            (
                "    server: https://x",
                "    tokenFile: /var/run/secrets/token",
                "tokenFile",
            ),
            (
                "    server: https://x",
                "    client-certificate: /c.crt\n    client-key: /c.key",
                "client-certificate is a file",
            ),
            (
                "    server: https://x",
                "    auth-provider:\n      name: oidc\n      config: {}",
                "oidc auth-provider",
            ),
            (
                "    server: https://x",
                "    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      command: aws",
                "exec plugin aws",
            ),
        ];
        for (cluster, user, says) in cases {
            let why = refused(cluster, user, false).unwrap_or_else(|| panic!("{says}: accepted"));
            assert!(why.contains(says), "{says}: {why}");
        }
        let config = parse(&kubeconfig("    server: https://x", "    tokenFile: /t")).unwrap();
        let err = context(&config, "lab", false).unwrap_err();
        assert!(
            err.message.contains("tokenFile") && !err.message.contains("/t"),
            "{}",
            err.message
        );
    }

    #[test]
    fn an_exec_plugin_never_runs_in_v0_1() {
        let user = "    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      command: \
                    kubelogin\n      args: [get-token]";
        let off = refused("    server: https://x", user, false).unwrap();
        assert!(
            off.contains("exec plugin kubelogin") && off.contains("off for this profile"),
            "{off}"
        );
        // The switch on (Open question 89): still refused, naming the program.
        let on = refused("    server: https://x", user, true).unwrap();
        assert!(
            on.contains("exec plugin kubelogin") && on.contains("not run exec plugins yet"),
            "{on}"
        );
        let config = parse(&kubeconfig("    server: https://x", user)).unwrap();
        assert!(context(&config, "lab", true).is_err());
        let config = parse(&kubeconfig("    server: https://x", user)).unwrap();
        let c = &inspect(&config, true).contexts[0];
        assert_eq!(
            (c.auth_kind, c.exec_command.as_deref()),
            (AuthKind::Exec, Some("kubelogin"))
        );
    }

    #[test]
    fn missing_clusters_and_users_are_warned_about() {
        let text = "apiVersion: v1\nkind: Config\ncurrent-context: gone\nclusters: []\nusers: \
                    []\ncontexts:\n- name: a\n  context:\n    cluster: nowhere\n    user: nobody\n";
        let info = inspect(&parse(text).unwrap(), false);
        assert_eq!(info.warnings.len(), 2, "{:?}", info.warnings);
        assert!(
            info.contexts[0]
                .refused
                .as_deref()
                .unwrap()
                .contains("missing")
        );
        assert_eq!(default_context(&info, None).as_deref(), Some("a"));
    }

    #[test]
    fn a_parse_error_does_not_quote_the_text() {
        let err = parse("users:\n- name: x\n  user:\n    token: s3cr3t: [unclosed").unwrap_err();
        assert!(!err.message.contains("s3cr3t"), "{}", err.message);
        assert!(parse("").is_err());
    }

    #[test]
    fn shown_and_default_contexts() {
        let text = "apiVersion: v1\nkind: Config\ncurrent-context: b\nclusters: []\nusers: \
                    []\ncontexts:\n- name: a\n  context: {cluster: c}\n- name: b\n  context: \
                    {cluster: c}\n";
        let info = inspect(&parse(text).unwrap(), false);
        assert_eq!(shown(&info, None), ["a", "b"]);
        assert_eq!(shown(&info, Some(&["b".into(), "zz".into()])), ["b"]);
        assert_eq!(default_context(&info, Some("a")).as_deref(), Some("a"));
        assert_eq!(default_context(&info, Some("zz")).as_deref(), Some("b"));
    }
}
