//! My own client certificate for an environment (DOC-40 §6.1): it goes before the API's, as my
//! other credentials do, and only to the hosts the API's editors set for the environment: its base
//! URL, its GraphQL address and its subscription address. The certificate and its key are one
//! secret of mine, `environments.<id>.certificate` ([`super::mine_secrets`]), which goes with
//! the environment as they do and is removed as they are.

use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::mine_secrets::{owner, put};
use super::prefs::envs_of;
use super::{TOOL, blocking, conn, store_of};
use crate::core::client_cert::{CertificateFiles, CertificateInfo, describe};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};

/// The secret that holds my certificate and key for the environment `env`, as PEM.
pub fn field(env: &str) -> String {
    format!("environments.{env}.certificate")
}

#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineCertificateSetInput {
    pub conn_id: String,
    pub environment: String,
    pub files: CertificateFiles,
}

/// One of my certificates; its key is never answered.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineCertificate {
    pub environment: String,
    /// What removes it: `api.mine.secrets.remove`.
    pub field: String,
    pub certificate: CertificateInfo,
    /// Unix ms.
    pub set_at: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiMineCertificatesOutput {
    pub certificates: Vec<ApiMineCertificate>,
}

/// `api.mine.certificate.*`: my own client certificates for the API a connection opened.
pub struct ApiMineCertificateApi(pub Arc<Hub>);

#[rpc::router(namespace = "api.mine.certificate")]
impl ApiMineCertificateApi {
    /// Whom my certificates for this API name and until when; never a key.
    #[rpc::query(perm = "api.read", risk = Risk::Read)]
    async fn status(
        &self,
        ctx: Ctx,
        input: super::ApiConnIdInput,
    ) -> ToolResult<ApiMineCertificatesOutput> {
        let value = conn(&self.0, &ctx, &input.conn_id)?.value;
        let store = store_of(&self.0)?;
        let owner = owner(&value.profile_id, &ctx.principal().id);
        Ok(blocking(move || {
            let remote = |e: String| ToolError::new(ToolErrorKind::Remote, TOOL, e);
            let vault = store.vault().map_err(|e| remote(e.0))?;
            let mut certificates = Vec::new();
            for s in vault
                .status(&store, &owner)
                .map_err(|e| remote(e.to_string()))?
            {
                let Some(environment) = super::mine_secrets::environment_of(&s.field)
                    .filter(|env| field(env) == s.field)
                else {
                    continue;
                };
                let held = vault
                    .get(&store, &owner, &s.field)
                    .map_err(|e| remote(e.to_string()))?;
                let Some(text) = held.as_ref().and_then(|h| h.as_str()) else {
                    continue;
                };
                certificates.push(ApiMineCertificate {
                    environment: environment.to_owned(),
                    certificate: describe(text).map_err(remote)?,
                    set_at: s.set_at,
                    field: s.field,
                });
            }
            Ok(ApiMineCertificatesOutput { certificates })
        })
        .await?)
    }

    /// Opens my certificate's files once and keeps the certificate and its key for an environment
    /// of this API, in place of the one before.
    #[rpc::mutation(perm = "api.read", risk = Risk::Write, redact = ["files.keyPem", "files.pfx", "files.passphrase"])]
    async fn set(
        &self,
        ctx: Ctx,
        input: ApiMineCertificateSetInput,
    ) -> ToolResult<ApiMineCertificate> {
        let value = conn(&self.0, &ctx, &input.conn_id)?.value;
        let store = store_of(&self.0)?;
        let user = ctx.principal().id.clone();
        let name = field(&input.environment);
        let out = blocking(move || {
            let env = input.environment;
            if !envs_of(&store, &value.profile_id)?
                .iter()
                .any(|e| e.id == env)
            {
                let why = format!("this API has no environment {env:?}");
                return Err(ToolError::invalid(TOOL, "environment", why));
            }
            let bad =
                |(at, why): (&str, String)| ToolError::invalid(TOOL, &format!("files.{at}"), why);
            let opened = input.files.open().map_err(bad)?;
            let certificate = describe(&opened.cert_pem).map_err(|e| bad(("certPem", e)))?;
            let whole = opened.cert_pem + &opened.key_pem;
            let kept = put(&store, &value.profile_id, &user, &field(&env), whole)?;
            Ok(ApiMineCertificate {
                environment: env,
                field: kept.field,
                certificate,
                set_at: kept.set_at,
            })
        })
        .await?;
        self.0.audit_notes().add(&ctx, vec![("field", name)]);
        Ok(out)
    }
}
