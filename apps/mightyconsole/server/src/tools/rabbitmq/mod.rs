//! RabbitMQ (DOC-36): administration through its HTTP API ([`client`]), messages through AMQP
//! ([`amqp`], over the stream `transport` hands to lapin). Connect, Test connection and
//! disconnect are here; the lists in [`lists`] and [`dead_letters`]; looking at a queue's messages
//! and publishing in [`messages`], whose copies [`message`] turns into the messaging core's.
//! Returning, moving and discarding messages in [`moves`], which [`routes`] tells where a message
//! would go, over [`holding`] and [`publisher`]; creating, deleting and purging in [`changes`].

pub mod amqp;
pub mod changes;
pub mod client;
pub mod dead_letters;
pub mod holding;
pub mod lists;
pub mod message;
pub mod messages;
pub mod moves;
pub mod profile;
pub mod publisher;
pub mod routes;
mod transport;

use std::sync::Arc;
use std::time::Duration;

use ambidex::{Ctx, RegistryError, Router, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use self::amqp::Amqp;
use self::client::HttpApi;
use self::profile::ConnectRabbitmqProfile;
use crate::core::stored::ToolTestInput;
use crate::core::{Empty, Hub, ToolError, ToolResult};
use message_codecs::SchemaIssue;

pub const TOOL: &str = "rabbitmq";
/// The client libraries, for the About page.
pub const LIBRARY: &str = "hyper 1.12, lapin 4.13";

/// The oldest RabbitMQ the tool is tested on (DOC-36 §5.2).
const OLDEST_TESTED: (u32, u32) = (4, 2);

/// Time for [`describe`] in all. It ends before the 30 s an RPC has: past those the answer, with
/// Test connection's two lines, would be thrown away.
const DESCRIBE_TIMEOUT: Duration = Duration::from_secs(20);

/// Time for `/api/extensions`, which the answer can do without.
const EXTENSIONS_TIMEOUT: Duration = Duration::from_secs(5);

/// The plugins that bring screens of their own, by the file each adds to the Management page.
const PLUGINS: [(&str, &str); 2] = [("federation", "federation.js"), ("shovel", "shovel.js")];

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqConnectInput {
    pub profile_id: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqConnIdInput {
    pub conn_id: String,
}

/// How one of the two ways to the server is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqCheckState {
    /// It answered and took the login.
    Ok,
    /// The profile has no such address (administration only).
    Missing,
    /// It failed: `error` says how.
    Error,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqCheck {
    pub state: RabbitmqCheckState,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<ToolError>,
}

impl RabbitmqCheck {
    fn of(state: RabbitmqCheckState) -> RabbitmqCheck {
        RabbitmqCheck { state, error: None }
    }

    fn failed(error: ToolError) -> RabbitmqCheck {
        RabbitmqCheck {
            state: RabbitmqCheckState::Error,
            error: Some(error),
        }
    }

    /// AMQP's line: it opens the profile's virtual host, and takes no message.
    async fn amqp(amqp: Option<&Amqp>, vhost: &str) -> RabbitmqCheck {
        match amqp {
            None => RabbitmqCheck::of(RabbitmqCheckState::Missing),
            Some(amqp) => match amqp.check(vhost).await {
                Ok(()) => RabbitmqCheck::of(RabbitmqCheckState::Ok),
                Err(e) => RabbitmqCheck::failed(e),
            },
        }
    }
}

/// What the HTTP API says of the server and of the profile's user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqServer {
    /// RabbitMQ's version, `4.4.2`.
    pub version: String,
    /// Whether the tool is tested on this version (4.2 and later).
    pub version_tested: bool,
    pub cluster_name: String,
    /// The profile's user and its tags in RabbitMQ: they decide which screens it may use.
    pub user: String,
    pub tags: Vec<String>,
    /// The virtual host the profile opens first.
    pub vhost: String,
    /// Which of `federation` and `shovel` are on; absent when the server did not say.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub plugins: Option<Vec<String>>,
    /// Whether the management plugin collects counts and rates.
    pub statistics: bool,
    /// Whether queue counts show although `statistics` is off
    /// (`management.enable_queue_totals`).
    pub queue_totals: bool,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqConnectOutput {
    pub conn_id: String,
    pub server: RabbitmqServer,
    pub amqp: RabbitmqCheck,
    /// What is wrong with the profile's local schemas and mappings (they are left out).
    pub schema_issues: Vec<SchemaIssue>,
}

/// Test connection's two lines (DOC-36 §5.1), each with its own result.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqTestOutput {
    pub http_api: RabbitmqCheck,
    pub amqp: RabbitmqCheck,
    /// When the HTTP API answered.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub server: Option<RabbitmqServer>,
}

/// A live connection.
pub struct RabbitmqConnection {
    pub http: HttpApi,
    /// `None` when the profile is for administration only.
    pub amqp: Option<Arc<Amqp>>,
    /// RabbitMQ's major and minor version when it connected; `None` when it cannot be read.
    pub version: Option<(u32, u32)>,
}

/// `4.4.2` as `(4, 4)`.
fn version_of(version: &str) -> Option<(u32, u32)> {
    let mut parts = version.split('.').map(|p| p.parse::<u32>().ok());
    Some((parts.next()??, parts.next()??))
}

fn version_tested(version: &str) -> bool {
    version_of(version).is_some_and(|v| v >= OLDEST_TESTED)
}

/// The user's tags: a list, or the comma-separated text of older servers.
fn tags(v: &Value) -> Vec<String> {
    let list: Vec<&str> = match v {
        Value::Array(items) => items.iter().filter_map(Value::as_str).collect(),
        Value::String(text) => text.split(',').collect(),
        _ => Vec::new(),
    };
    list.into_iter()
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The plugins of [`PLUGINS`] that are on. `javascript` is a file's name or a list of them.
fn plugins(extensions: &Value) -> Vec<String> {
    let files: Vec<&str> = extensions
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|e| match &e["javascript"] {
            Value::Array(files) => files.iter().filter_map(Value::as_str).collect(),
            file => file.as_str().into_iter().collect::<Vec<_>>(),
        })
        .collect();
    PLUGINS
        .iter()
        .filter(|(_, file)| files.contains(file))
        .map(|(plugin, _)| (*plugin).to_owned())
        .collect()
}

/// `GET /api/whoami`, then `/api/overview` and, for the plugins, `/api/extensions` (what the
/// Management page itself reads to know its screens), within `limit` together.
async fn describe(
    http: &HttpApi,
    vhost: &str,
    limit: Duration,
) -> Result<RabbitmqServer, ToolError> {
    tokio::time::timeout(limit, ask(http, vhost))
        .await
        .map_err(|_| http.timed_out())?
}

async fn ask(http: &HttpApi, vhost: &str) -> Result<RabbitmqServer, ToolError> {
    let me = http.get(&["whoami"], "user").await?;
    let user = me["name"]
        .as_str()
        .ok_or_else(|| http.not_rabbitmq("/api/whoami"))?;
    let (overview, extensions) = tokio::join!(
        http.get(&["overview"], "overview"),
        tokio::time::timeout(EXTENSIONS_TIMEOUT, http.get(&["extensions"], "extensions")),
    );
    let overview = overview?;
    let version = overview["rabbitmq_version"]
        .as_str()
        .ok_or_else(|| http.not_rabbitmq("/api/overview"))?;
    Ok(RabbitmqServer {
        version: version.to_owned(),
        version_tested: version_tested(version),
        cluster_name: overview["cluster_name"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
        user: user.to_owned(),
        tags: tags(&me["tags"]),
        vhost: vhost.to_owned(),
        plugins: extensions.ok().and_then(Result::ok).map(|e| plugins(&e)),
        statistics: overview["disable_stats"] != Value::Bool(true),
        queue_totals: overview["enable_queue_totals"] == Value::Bool(true),
    })
}

/// `rabbitmq.connect`, `rabbitmq.test`, `rabbitmq.disconnect`.
pub struct RabbitmqApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq")]
impl RabbitmqApi {
    /// Opens a stored profile: the HTTP API takes the login and says what the server is. AMQP is
    /// tried beside it; when that fails the profile still opens, and `amqp` says why.
    #[rpc::mutation(perm = "rabbitmq.read", risk = Risk::Read, audit = "always")]
    async fn connect(
        &self,
        ctx: Ctx,
        input: RabbitmqConnectInput,
    ) -> ToolResult<RabbitmqConnectOutput> {
        let (profile, target, via) = self
            .0
            .connect_profile_via::<ConnectRabbitmqProfile>(&ctx, TOOL, input.profile_id)
            .await?;
        let http = HttpApi::new(&profile, via.clone())?;
        let amqp = Amqp::new(&profile, via)?.map(Arc::new);
        let (codecs, schema_issues) = profile::codecs(&profile);
        let (server, checked) =
            tokio::try_join!(describe(&http, &profile.vhost, DESCRIBE_TIMEOUT), async {
                Ok(RabbitmqCheck::amqp(amqp.as_deref(), &profile.vhost).await)
            },)?;
        let handle = self.0.insert_for(
            &ctx.session().id,
            TOOL,
            Arc::new(RabbitmqConnection {
                http,
                amqp,
                version: version_of(&server.version),
            }),
            target,
        );
        self.0
            .set_codecs(&ctx.session().id, &handle.conn_id, codecs)?;
        Ok(RabbitmqConnectOutput {
            conn_id: handle.conn_id,
            server,
            amqp: checked,
            schema_issues,
        })
    }

    /// Test connection of the profile form: a line for the HTTP API and one for AMQP; nothing is
    /// kept. A draft that cannot be tried at all is `Invalid`, naming its field.
    #[rpc::mutation(perm = "rabbitmq.read", risk = Risk::Read, redact = ["draft.secrets", "draft.line.env.value", "draft.line.pac.password"], audit = "always")]
    async fn test(&self, ctx: Ctx, input: ToolTestInput) -> ToolResult<RabbitmqTestOutput> {
        let (profile, _, via) = self
            .0
            .test_profile_via::<ConnectRabbitmqProfile>(&ctx, TOOL, input)
            .await?;
        let http = HttpApi::new(&profile, via.clone())?;
        let amqp = Amqp::new(&profile, via)?;
        let (described, amqp) = tokio::join!(
            describe(&http, &profile.vhost, DESCRIBE_TIMEOUT),
            RabbitmqCheck::amqp(amqp.as_ref(), &profile.vhost),
        );
        let (http_api, server) = match described {
            Ok(server) => (RabbitmqCheck::of(RabbitmqCheckState::Ok), Some(server)),
            Err(e) => (RabbitmqCheck::failed(e), None),
        };
        Ok(RabbitmqTestOutput {
            http_api,
            amqp,
            server,
        })
    }

    /// Releases the connection; idempotent.
    #[rpc::mutation(perm = "rabbitmq.read", risk = Risk::Read)]
    async fn disconnect(&self, ctx: Ctx, input: RabbitmqConnIdInput) -> ToolResult<Empty> {
        self.0.remove(&ctx.session().id, TOOL, &input.conn_id);
        Ok(Empty {})
    }
}

/// Mounts the tool's API.
pub fn mount(router: &Router, hub: &Arc<Hub>) -> Result<(), RegistryError> {
    router.mount(RabbitmqApi(Arc::clone(hub)))?;
    router.mount(lists::RabbitmqQueuesApi(Arc::clone(hub)))?;
    router.mount(lists::RabbitmqExchangesApi(Arc::clone(hub)))?;
    router.mount(lists::RabbitmqBindingsApi(Arc::clone(hub)))?;
    router.mount(dead_letters::RabbitmqDeadLettersApi(Arc::clone(hub)))?;
    router.mount(messages::RabbitmqMessagesApi(Arc::clone(hub)))?;
    router.mount(moves::RabbitmqMovesApi(Arc::clone(hub)))?;
    router.mount(changes::RabbitmqQueueChangesApi(Arc::clone(hub)))?;
    router.mount(changes::RabbitmqExchangeChangesApi(Arc::clone(hub)))?;
    router.mount(changes::RabbitmqBindingChangesApi(Arc::clone(hub)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn versions_from_4_2_are_tested() {
        for v in ["4.2.0", "4.2.0-rc.1", "4.4.2", "5.0.0"] {
            assert!(version_tested(v), "{v}");
        }
        for v in ["4.1.9", "3.13.7", "", "unknown", "4"] {
            assert!(!version_tested(v), "{v}");
        }
    }

    /// Test connection keeps its two lines only when this ends before the call's own deadline.
    #[tokio::test]
    async fn a_silent_server_is_told_before_the_call_ends() {
        assert!(DESCRIBE_TIMEOUT < ambidex::procedure::DEFAULT_TIMEOUT);
        assert!(EXTENSIONS_TIMEOUT < DESCRIBE_TIMEOUT);
        assert!(amqp::OPEN_TIMEOUT < DESCRIBE_TIMEOUT);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let profile = serde_json::from_value(json!({ "name": "mq", "username": "app", "vhost": "/",
            "managementUrl": format!("http://{}", listener.local_addr().unwrap()), "password": "pw" }))
        .unwrap();
        let http = HttpApi::new(&profile, crate::core::route::Via::Direct).unwrap();
        let e = describe(&http, "/", Duration::from_millis(50))
            .await
            .unwrap_err();
        assert_eq!(e.kind, crate::core::ToolErrorKind::Connect);
        assert!(e.message.contains("in time"), "{}", e.message);
    }

    #[test]
    fn plugins_and_tags_read_both_shapes() {
        // 4.2 names one file per extension, 4.4 a list.
        let old = json!([{ "javascript": "dispatcher.js" }, { "javascript": "shovel.js" }]);
        assert_eq!(plugins(&old), ["shovel"]);
        let new = json!([{ "javascript": ["federation_management-ejs.js", "federation.js"] },
            { "javascript": "shovel.js" }, { "javascript": ["shovel_management-ejs.js", "shovel.js"] }]);
        assert_eq!(plugins(&new), ["federation", "shovel"]);
        assert_eq!(plugins(&json!([])), Vec::<String>::new());
        assert_eq!(tags(&json!(["administrator"])), ["administrator"]);
        assert_eq!(
            tags(&json!("monitoring, policymaker")),
            ["monitoring", "policymaker"]
        );
        assert_eq!(tags(&json!("")), Vec::<String>::new());
    }
}
