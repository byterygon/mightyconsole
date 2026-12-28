//! Kubernetes (Mightyconsole spec §8, TSK-82): a profile is one kubeconfig, each of its
//! contexts connects on its own (`k8s.connect { profileId, context }`), and a context's handle
//! browses the cluster: discovery, lists through the Table API with their watch, one object,
//! its events, a Secret's values on request, a pod's logs and a terminal in it ([`pods`]).
//!
//! The kubeconfig is a secret (`secrets.kubeconfig`), opened on the server; the browser never
//! gets it back (DOC-25 §3.4, Open question 87). [`kubeconfig`] checks a context before it is
//! used; [`client`] builds kube's client on the server's own connector and TLS.

pub mod client;
pub mod kubeconfig;
pub mod map;
pub mod metrics;
pub mod pods;
pub mod resources;
pub mod write;

use std::collections::BTreeMap;
use std::sync::Arc;

use ambidex::{BinarySink, Ctx, RegistryError, Router, rpc};
use hyper::{Method, Request};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use self::client::K8sClient;
use self::kubeconfig::KubeconfigInfo;
use self::resources::{
    DiscoveryOutput, EventsInput, EventsOutput, GetInput, GetOutput, ListInput, ListOutput,
    RevealInput, RevealOutput, WatchInput, WatchSummary,
};
use crate::core::stored::{TestDraft, ToolTestInput};
use crate::core::{Empty, Handle, Hub, ToolError, ToolResult};

pub const TOOL: &str = "k8s";
/// The client library, for About (spec §8.6).
pub const LIBRARY: &str = "kube 5.3";

/// A Kubernetes profile as the server connects with it (spec §8.1): the stored fields with the
/// kubeconfig opened.
#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ConnectK8sProfile {
    pub name: String,
    /// The kubeconfig (YAML). A secret.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub kubeconfig: Option<String>,
    /// The contexts the tree shows; all when empty.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub contexts: Option<Vec<String>>,
    /// The context to open when none is named; the kubeconfig's `current-context` when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub default_context: Option<String>,
    /// The last namespace chosen per context.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub namespaces: Option<BTreeMap<String, String>>,
    /// Lets a user's `exec` plugin run on the server's machine: a host-access field, saved only
    /// with `profiles.hostAccess` (DOC-25 §3.4.2). Exec plugins do not run in v0.1 either way
    /// (DOC-21 Open question 89): the switch only changes the refusal's wording.
    #[serde(default)]
    pub allow_exec_plugins: bool,
}

impl std::fmt::Debug for ConnectK8sProfile {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConnectK8sProfile")
            .field("name", &self.name)
            .field(
                "kubeconfig",
                &self.kubeconfig.as_ref().map(|_| "<redacted>"),
            )
            .field("contexts", &self.contexts)
            .field("allow_exec_plugins", &self.allow_exec_plugins)
            .finish_non_exhaustive()
    }
}

impl ConnectK8sProfile {
    fn kubeconfig(&self) -> Result<kube::config::Kubeconfig, ToolError> {
        let text = self.kubeconfig.as_deref().unwrap_or_default();
        if text.trim().is_empty() {
            return Err(ToolError::invalid(
                TOOL,
                "kubeconfig",
                "the profile has no kubeconfig: paste or upload one",
            ));
        }
        kubeconfig::parse(text)
    }

    /// The context to open: `named`, which must be one the profile shows, or its default.
    fn context(
        &self,
        config: &kube::config::Kubeconfig,
        named: Option<&str>,
    ) -> Result<String, ToolError> {
        let info = kubeconfig::inspect(config, self.allow_exec_plugins);
        let shown = kubeconfig::shown(&info, self.contexts.as_deref());
        match named.filter(|n| !n.is_empty()) {
            Some(name) if shown.iter().any(|s| s == name) => Ok(name.to_owned()),
            Some(name) => Err(ToolError::not_found(
                TOOL,
                "context",
                format!("the profile shows no context {name}"),
            )),
            None => kubeconfig::default_context(&info, self.default_context.as_deref())
                .filter(|c| shown.contains(c))
                .or_else(|| shown.first().cloned())
                .ok_or_else(|| {
                    ToolError::not_found(TOOL, "context", "the kubeconfig has no context")
                }),
        }
    }
}

/// The input of `k8s.connect`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sConnectInput {
    /// The stored profile (DOC-25 §3.4.7): the server opens its kubeconfig.
    pub profile_id: String,
    /// The context to open; the profile's default when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub context: Option<String>,
}

/// What `k8s.connect` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sConnectOutput {
    pub conn_id: String,
    pub context: String,
    /// The API server URL.
    pub server: String,
    /// The context's namespace (`default` when it names none).
    pub namespace: String,
    /// The API server's `gitVersion` (`v1.34.1+k3s1`).
    pub version: String,
    /// Who the cluster says the caller is (`SelfSubjectReview`), when it answers.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user: Option<String>,
}

/// The input of `k8s.test` and `k8s.kubeconfig.inspect`: the profile form's draft.
#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sDraftInput {
    pub draft: TestDraft,
    /// The stored profile the form edits, whose kubeconfig fills the draft's when it has none.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub based_on: Option<String>,
    /// `k8s.test`: the context to test; the draft's default when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub context: Option<String>,
}

impl K8sDraftInput {
    fn test_input(&self) -> ToolTestInput {
        ToolTestInput {
            draft: self.draft.clone(),
            based_on: self.based_on.clone(),
        }
    }
}

/// What `k8s.test` returns.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sTestOutput {
    pub context: String,
    pub version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub user: Option<String>,
}

/// `{ connId }`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sConnIdInput {
    pub conn_id: String,
}

/// The input of `k8s.discovery`.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct K8sDiscoveryInput {
    pub conn_id: String,
    /// Run discovery again instead of returning the handle's.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub refresh: Option<bool>,
}

/// The API server's version and who the caller is, as a connection's first requests.
async fn hello(client: &K8sClient) -> Result<(String, Option<String>), ToolError> {
    let version = client.get_json("/version", "application/json").await?;
    let version = version
        .get("gitVersion")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let review = Request::builder()
        .method(Method::POST)
        .uri("/apis/authentication.k8s.io/v1/selfsubjectreviews")
        .header("content-type", "application/json")
        .header("accept", "application/json")
        .body(
            serde_json::to_vec(&json!({
                "apiVersion": "authentication.k8s.io/v1",
                "kind": "SelfSubjectReview"
            }))
            .expect("JSON"),
        )
        .expect("a request");
    // Older clusters, or a role without it: the user is just not shown.
    let user = client
        .client
        .request::<Value>(review)
        .await
        .ok()
        .and_then(|r| {
            r.pointer("/status/userInfo/username")
                .and_then(Value::as_str)
                .map(str::to_owned)
        });
    Ok((version, user))
}

/// The client of `context` of `profile`, through `via`.
fn open(
    profile: &ConnectK8sProfile,
    context: Option<&str>,
    via: crate::core::route::Via,
) -> Result<K8sClient, ToolError> {
    let config = profile.kubeconfig()?;
    let name = profile.context(&config, context)?;
    let ready = kubeconfig::context(&config, &name, profile.allow_exec_plugins)?;
    client::build(ready, via)
}

/// `k8s.*`: connect, test, disconnect, discovery.
pub struct K8sApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s")]
impl K8sApi {
    /// Opens one context of a stored profile: `/version`, then who the caller is.
    #[rpc::mutation(perm = "k8s.read", risk = Risk::Read, audit = "always")]
    async fn connect(&self, ctx: Ctx, input: K8sConnectInput) -> ToolResult<K8sConnectOutput> {
        let (profile, target, via) = self
            .0
            .connect_profile_via::<ConnectK8sProfile>(&ctx, TOOL, input.profile_id)
            .await?;
        let client = open(&profile, input.context.as_deref(), via)?;
        let (version, user) = hello(&client).await?;
        let target = crate::authz::targets::with_context(&target, &client.context);
        let (context, server, namespace) = (
            client.context.clone(),
            client.server.clone(),
            client.namespace.clone(),
        );
        let handle = self
            .0
            .insert_for(&ctx.session().id, TOOL, Arc::new(client), target);
        Ok(K8sConnectOutput {
            conn_id: handle.conn_id,
            context,
            server,
            namespace,
            version,
            user,
        })
    }

    /// Test connection of the profile form: one context of the draft answers; nothing is kept.
    #[rpc::mutation(
        perm = "k8s.read",
        risk = Risk::Read,
        redact = ["draft.secrets", "draft.line.env.value", "draft.line.pac.password"],
        audit = "always"
    )]
    async fn test(&self, ctx: Ctx, input: K8sDraftInput) -> ToolResult<K8sTestOutput> {
        let (profile, _, via) = self
            .0
            .test_profile_via::<ConnectK8sProfile>(&ctx, TOOL, input.test_input())
            .await?;
        let client = open(&profile, input.context.as_deref(), via)?;
        let (version, user) = hello(&client).await?;
        Ok(K8sTestOutput {
            context: client.context.clone(),
            version,
            user,
        })
    }

    /// Releases the connection and ends its watches; idempotent.
    #[rpc::mutation(perm = "k8s.read", risk = Risk::Read)]
    async fn disconnect(&self, ctx: Ctx, input: K8sConnIdInput) -> ToolResult<Empty> {
        self.0.remove(&ctx.session().id, TOOL, &input.conn_id);
        Ok(Empty {})
    }

    /// The cluster's resource types, run once per connection (`refresh` runs it again).
    #[rpc::query(perm = "k8s.read", risk = Risk::Read)]
    async fn discovery(&self, ctx: Ctx, input: K8sDiscoveryInput) -> ToolResult<DiscoveryOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        let mut cached = handle.value.discovery.lock().await;
        if input.refresh != Some(true)
            && let Some((resources, failed)) = cached.as_ref()
        {
            return Ok(DiscoveryOutput {
                resources: resources.as_ref().clone(),
                failed_groups: failed.clone(),
            });
        }
        let found = resources::discover(&handle.value).await?;
        *cached = Some((
            Arc::new(found.resources.clone()),
            found.failed_groups.clone(),
        ));
        Ok(found)
    }
}

fn client(hub: &Hub, ctx: &Ctx, conn_id: &str) -> Result<Handle<K8sClient>, ToolError> {
    hub.get::<K8sClient>(&ctx.session().id, TOOL, conn_id)
}

/// `k8s.kubeconfig.*`.
pub struct K8sKubeconfigApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s.kubeconfig")]
impl K8sKubeconfigApi {
    /// The contexts of the profile form's kubeconfig, checked; connects to nothing. A saved
    /// profile's kubeconfig is read on the server (`basedOn`, the draft without one), so the
    /// form lists its contexts without the kubeconfig coming back (Open question 87).
    #[rpc::query(perm = "k8s.read", risk = Risk::Read, redact = ["draft.secrets", "draft.line.env.value", "draft.line.pac.password"])]
    async fn inspect(&self, ctx: Ctx, input: K8sDraftInput) -> ToolResult<KubeconfigInfo> {
        let (profile, _, _) = self
            .0
            .test_profile_via::<ConnectK8sProfile>(&ctx, TOOL, input.test_input())
            .await?;
        Ok(kubeconfig::inspect(
            &profile.kubeconfig()?,
            profile.allow_exec_plugins,
        ))
    }
}

/// `k8s.resources.*`.
pub struct K8sResourcesApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s.resources")]
impl K8sResourcesApi {
    /// One page of a list, with the server's printer columns.
    #[rpc::query(perm = "k8s.read", risk = Risk::Read)]
    async fn list(&self, ctx: Ctx, input: ListInput) -> ToolResult<ListOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        Ok(resources::list(&handle.value, &input).await?)
    }

    /// The list's changes as `jsonl` lines from its `resourceVersion`; after a 410 Gone, one
    /// `RESYNC` line with the whole list again.
    #[rpc::stream(perm = "k8s.read", risk = Risk::Read, timeout_max = "12h")]
    async fn watch(
        &self,
        ctx: Ctx,
        input: WatchInput,
        sink: BinarySink,
    ) -> ToolResult<WatchSummary> {
        let session = ctx.session().id.clone();
        let claim = self.0.claim_stream(&session, TOOL, &input.stream_id)?;
        let (handle, _busy) = self.0.busy::<K8sClient>(&session, TOOL, &input.conn_id)?;
        let progress = self.0.progress(&session, claim.stream_id());
        resources::watch(
            &ctx,
            &handle.token,
            &sink,
            Arc::clone(&handle.value),
            &input,
            &progress,
        )
        .await
    }

    /// One object as JSON (the UI shows YAML), without a Secret's values.
    #[rpc::query(perm = "k8s.read", risk = Risk::Read)]
    async fn get(&self, ctx: Ctx, input: GetInput) -> ToolResult<GetOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        Ok(resources::get(&handle.value, &input).await?)
    }
    /// Server-side apply of documents, field manager `mightyconsole`: a result per document
    /// (created, configured, unchanged, or its refusal). The documents are left out of the
    /// audit's input digest; the entry names the objects.
    #[rpc::mutation(perm = "k8s.write", risk = Risk::Write, redact = ["documents"], timeout_default = "2m")]
    async fn apply(&self, ctx: Ctx, input: write::ApplyInput) -> ToolResult<write::ApplyOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        let mut notes = Vec::new();
        let out = write::apply(&handle.value, &input, &mut notes).await;
        self.0.audit_notes().add(&ctx, notes);
        Ok(out?)
    }

    /// Deletes objects of one resource type with a propagation: a result per name.
    #[rpc::mutation(perm = "k8s.destroy", risk = Risk::Destructive, timeout_default = "2m")]
    async fn delete(&self, ctx: Ctx, input: write::DeleteInput) -> ToolResult<write::DeleteOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        let mut notes = Vec::new();
        let out = write::delete(&handle.value, &input, &mut notes).await;
        self.0.audit_notes().add(&ctx, notes);
        Ok(out?)
    }
}

/// `k8s.workloads.*`.
pub struct K8sWorkloadsApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s.workloads")]
impl K8sWorkloadsApi {
    /// The desired replicas of a Deployment, StatefulSet or ReplicaSet (the scale subresource).
    #[rpc::mutation(perm = "k8s.write", risk = Risk::Write)]
    async fn scale(&self, ctx: Ctx, input: write::ScaleInput) -> ToolResult<write::ScaleOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        let mut notes = Vec::new();
        let out = write::scale(&handle.value, &input, &mut notes).await;
        self.0.audit_notes().add(&ctx, notes);
        Ok(out?)
    }

    /// Rolls a Deployment, StatefulSet or DaemonSet's pods out again, as
    /// `kubectl rollout restart`.
    #[rpc::mutation(perm = "k8s.write", risk = Risk::Write)]
    async fn restart(
        &self,
        ctx: Ctx,
        input: write::RestartInput,
    ) -> ToolResult<write::RestartOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        let mut notes = Vec::new();
        let now = self.0.clock().now_unix_ms();
        let out = write::restart(&handle.value, &input, now, &mut notes).await;
        self.0.audit_notes().add(&ctx, notes);
        Ok(out?)
    }
}

/// `k8s.events.*`.
pub struct K8sEventsApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s.events")]
impl K8sEventsApi {
    /// The events of one object, newest first.
    #[rpc::query(perm = "k8s.read", risk = Risk::Read, name = "forObject")]
    async fn for_object(&self, ctx: Ctx, input: EventsInput) -> ToolResult<EventsOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        Ok(resources::events(&handle.value, &input).await?)
    }
}

/// `k8s.metrics.*`.
pub struct K8sMetricsApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s.metrics")]
impl K8sMetricsApi {
    /// CPU and memory of the nodes and pods now (`kubectl top`), from `metrics.k8s.io`, with
    /// the nodes' allocatable and the pods' limits; a `namespace` narrows it to that namespace's
    /// pods, without nodes (Open questions 88 and 105).
    #[rpc::query(perm = "k8s.read", risk = Risk::Read)]
    async fn top(
        &self,
        ctx: Ctx,
        input: metrics::K8sTopInput,
    ) -> ToolResult<metrics::K8sTopOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        Ok(metrics::top(&handle.value, &input).await?)
    }
}

/// `k8s.secrets.*`.
pub struct K8sSecretsApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s.secrets")]
impl K8sSecretsApi {
    /// A Secret's values, decoded: a sensitive read, in the audit log (Open question 76).
    #[rpc::query(perm = "k8s.secrets.read", risk = Risk::Read, audit = "always")]
    async fn reveal(&self, ctx: Ctx, input: RevealInput) -> ToolResult<RevealOutput> {
        let handle = client(&self.0, &ctx, &input.conn_id)?;
        Ok(resources::reveal(&handle.value, &input).await?)
    }
}

/// `k8s.pods.*`.
pub struct K8sPodsApi(pub Arc<Hub>);

#[rpc::router(namespace = "k8s.pods")]
impl K8sPodsApi {
    /// A container's log as `jsonl` lines ([`pods::PodLogLine`]); with `follow`, until it stops or
    /// the stream is stopped.
    #[rpc::stream(perm = "k8s.read", risk = Risk::Read, timeout_max = "12h")]
    async fn logs(
        &self,
        ctx: Ctx,
        input: pods::PodLogsInput,
        sink: BinarySink,
    ) -> ToolResult<pods::PodLogsSummary> {
        let session = ctx.session().id.clone();
        let claim = self.0.claim_stream(&session, TOOL, &input.stream_id)?;
        let (handle, _busy) = self.0.busy::<K8sClient>(&session, TOOL, &input.conn_id)?;
        let progress = self.0.progress(&session, claim.stream_id());
        pods::logs(&ctx, &handle.token, &sink, &handle.value, &input, &progress).await
    }

    /// A process in a container on a TTY (`bytes`: channel 1, then the output); its input
    /// through `term.*` on `terminalId`. Ends with the exit code. The audit log has its start
    /// (`terminal.start`) and its end, both with the pod, the container and the command; never
    /// what is typed (Open question 80).
    #[rpc::stream(perm = "k8s.exec", risk = Risk::Write, timeout_max = "12h")]
    async fn exec(
        &self,
        ctx: Ctx,
        input: pods::PodExecInput,
        sink: BinarySink,
    ) -> ToolResult<pods::PodExecSummary> {
        pods::exec(&self.0, &ctx, input, &sink).await
    }
}

/// Mounts the Kubernetes API on `router`.
pub fn mount(router: &Router, hub: &Arc<Hub>) -> Result<(), RegistryError> {
    router.mount(K8sApi(Arc::clone(hub)))?;
    router.mount(K8sKubeconfigApi(Arc::clone(hub)))?;
    router.mount(K8sResourcesApi(Arc::clone(hub)))?;
    router.mount(K8sWorkloadsApi(Arc::clone(hub)))?;
    router.mount(K8sEventsApi(Arc::clone(hub)))?;
    router.mount(K8sMetricsApi(Arc::clone(hub)))?;
    router.mount(K8sSecretsApi(Arc::clone(hub)))?;
    router.mount(K8sPodsApi(Arc::clone(hub)))?;
    Ok(())
}
