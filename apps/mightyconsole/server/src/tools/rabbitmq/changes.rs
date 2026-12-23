//! Creating and deleting queues, exchanges and bindings, and purging a queue (DOC-36 §8), all
//! through the HTTP API. Deleting and purging lose messages: they need `rabbitmq.destroy` and a
//! typed confirmation. The audit log gets the names, never a message.

use std::sync::Arc;

use ambidex::{Ctx, rpc};
use hyper::Method;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use ts_rs::TS;

use super::client::is_dot_segment;
use super::lists::{RabbitmqDestinationType, RabbitmqNameInput, named, text};
use super::{RabbitmqConnection, TOOL};
use crate::audit::Note;
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult};

const TYPE: &str = "x-queue-type";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RabbitmqQueueType {
    Classic,
    Quorum,
    Stream,
}

impl RabbitmqQueueType {
    fn name(self) -> &'static str {
        match self {
            RabbitmqQueueType::Classic => "classic",
            RabbitmqQueueType::Quorum => "quorum",
            RabbitmqQueueType::Stream => "stream",
        }
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqCreateQueueInput {
    pub conn_id: String,
    pub vhost: String,
    pub name: String,
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: RabbitmqQueueType,
    /// It outlives a restart; the default.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub durable: Option<bool>,
    /// It deletes itself when its last consumer leaves.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub auto_delete: Option<bool>,
    /// RabbitMQ's `x-` arguments, as they are; the type has its own field.
    #[serde(default)]
    #[ts(optional = nullable, type = "Record<string, unknown>")]
    pub arguments: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqCreateExchangeInput {
    pub conn_id: String,
    pub vhost: String,
    pub name: String,
    /// `direct`, `fanout`, `topic`, `headers`, or a plugin's.
    #[serde(rename = "type")]
    #[ts(rename = "type")]
    pub kind: String,
    /// It outlives a restart; the default.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub durable: Option<bool>,
    /// It deletes itself when its last binding goes.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub auto_delete: Option<bool>,
    /// Only other exchanges may send to it.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub internal: Option<bool>,
    #[serde(default)]
    #[ts(optional = nullable, type = "Record<string, unknown>")]
    pub arguments: Option<Map<String, Value>>,
}

/// One binding: to create, or, with the same routing key and arguments, to delete.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqBindingInput {
    pub conn_id: String,
    pub vhost: String,
    /// The exchange; not the default one, whose bindings RabbitMQ makes itself.
    pub source: String,
    pub destination: String,
    pub destination_type: RabbitmqDestinationType,
    pub routing_key: String,
    #[serde(default)]
    #[ts(optional = nullable, type = "Record<string, unknown>")]
    pub arguments: Option<Map<String, Value>>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDeleteQueueInput {
    pub conn_id: String,
    pub vhost: String,
    pub name: String,
    /// Only when it has no messages. RabbitMQ refuses this for a quorum queue, and deletes nothing.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub if_empty: Option<bool>,
    /// Only when it has no consumers. RabbitMQ refuses this for a quorum queue, and deletes nothing.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub if_unused: Option<bool>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqDeleteExchangeInput {
    pub conn_id: String,
    pub vhost: String,
    pub name: String,
    /// Only when nothing is bound to it.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub if_unused: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RabbitmqCreated {
    /// False when it was there already, with the same settings.
    pub created: bool,
}

/// Sends one change and leaves `notes` in the audit log, whether RabbitMQ took it or not.
struct Change<'a> {
    hub: &'a Arc<Hub>,
    ctx: &'a Ctx,
    conn_id: &'a str,
    vhost: &'a str,
}

impl Change<'_> {
    fn note(&self, names: &[(&'static str, &str)]) {
        let mut notes: Vec<Note> = vec![("vhost", self.vhost.to_owned())];
        notes.extend(names.iter().map(|(key, name)| (*key, (*name).to_owned())));
        self.hub.audit_notes().add(self.ctx, notes);
    }

    async fn send(
        &self,
        method: Method,
        path: &[&str],
        query: &[(&str, &str)],
        body: Option<&Value>,
        resource: &str,
    ) -> Result<bool, ToolError> {
        let h = self
            .hub
            .get::<RabbitmqConnection>(&self.ctx.session().id, TOOL, self.conn_id)?;
        h.value
            .http
            .change(method, path, query, body, resource)
            .await
    }
}

fn conditions(pairs: &[(&'static str, Option<bool>)]) -> Vec<(&'static str, &'static str)> {
    pairs
        .iter()
        .filter(|(_, on)| *on == Some(true))
        .map(|(name, _)| (*name, "true"))
        .collect()
}

/// `rabbitmq.queues.create`, `delete`, `purge`.
pub struct RabbitmqQueueChangesApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq.queues")]
impl RabbitmqQueueChangesApi {
    /// Creates a queue. One that is there with other settings is a `Conflict`, and stays as it is.
    #[rpc::mutation(perm = "rabbitmq.write", risk = Risk::Write)]
    async fn create(
        &self,
        ctx: Ctx,
        input: RabbitmqCreateQueueInput,
    ) -> ToolResult<RabbitmqCreated> {
        named(&input.name, "name")?;
        let mut arguments = input.arguments.unwrap_or_default();
        if arguments.contains_key(TYPE) {
            return Err(
                ToolError::invalid(TOOL, "arguments", "x-queue-type is the field Type").into(),
            );
        }
        arguments.insert(TYPE.into(), input.kind.name().into());
        let change = Change {
            hub: &self.0,
            ctx: &ctx,
            conn_id: &input.conn_id,
            vhost: &input.vhost,
        };
        change.note(&[("queue", &input.name)]);
        let body = json!({
            "durable": input.durable.unwrap_or(true),
            "auto_delete": input.auto_delete.unwrap_or(false),
            "arguments": arguments,
        });
        let path = ["queues", &input.vhost, &input.name];
        let created = change
            .send(Method::PUT, &path, &[], Some(&body), "vhost")
            .await?;
        Ok(RabbitmqCreated { created })
    }

    /// Deletes a queue with its messages and bindings.
    #[rpc::mutation(perm = "rabbitmq.destroy", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: RabbitmqDeleteQueueInput) -> ToolResult<Empty> {
        named(&input.name, "name")?;
        let change = Change {
            hub: &self.0,
            ctx: &ctx,
            conn_id: &input.conn_id,
            vhost: &input.vhost,
        };
        change.note(&[("queue", &input.name)]);
        let only = conditions(&[("if-empty", input.if_empty), ("if-unused", input.if_unused)]);
        let path = ["queues", &input.vhost, &input.name];
        change
            .send(Method::DELETE, &path, &only, None, "queue")
            .await?;
        Ok(Empty {})
    }

    /// Removes the messages of a queue that are ready; those a consumer holds stay.
    #[rpc::mutation(perm = "rabbitmq.destroy", risk = Risk::Destructive)]
    async fn purge(&self, ctx: Ctx, input: RabbitmqNameInput) -> ToolResult<Empty> {
        named(&input.name, "name")?;
        let change = Change {
            hub: &self.0,
            ctx: &ctx,
            conn_id: &input.conn_id,
            vhost: &input.vhost,
        };
        change.note(&[("queue", &input.name)]);
        let path = ["queues", &input.vhost, &input.name, "contents"];
        change
            .send(Method::DELETE, &path, &[], None, "queue")
            .await?;
        Ok(Empty {})
    }
}

/// `rabbitmq.exchanges.create`, `delete`.
pub struct RabbitmqExchangeChangesApi(pub Arc<Hub>);

#[rpc::router(namespace = "rabbitmq.exchanges")]
impl RabbitmqExchangeChangesApi {
    /// Creates an exchange. One that is there with other settings is a `Conflict`, and stays as it
    /// is.
    #[rpc::mutation(perm = "rabbitmq.write", risk = Risk::Write)]
    async fn create(
        &self,
        ctx: Ctx,
        input: RabbitmqCreateExchangeInput,
    ) -> ToolResult<RabbitmqCreated> {
        named(&input.name, "name")?;
        if input.kind.is_empty() {
            return Err(ToolError::invalid(TOOL, "type", "a type is required").into());
        }
        let change = Change {
            hub: &self.0,
            ctx: &ctx,
            conn_id: &input.conn_id,
            vhost: &input.vhost,
        };
        change.note(&[("exchange", &input.name)]);
        let body = json!({
            "type": input.kind,
            "durable": input.durable.unwrap_or(true),
            "auto_delete": input.auto_delete.unwrap_or(false),
            "internal": input.internal.unwrap_or(false),
            "arguments": input.arguments.unwrap_or_default(),
        });
        let path = ["exchanges", &input.vhost, &input.name];
        let created = change
            .send(Method::PUT, &path, &[], Some(&body), "vhost")
            .await?;
        Ok(RabbitmqCreated { created })
    }

    /// Deletes an exchange with its bindings: what is published to it afterwards is lost or
    /// refused.
    #[rpc::mutation(perm = "rabbitmq.destroy", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: RabbitmqDeleteExchangeInput) -> ToolResult<Empty> {
        named(&input.name, "name")?;
        let change = Change {
            hub: &self.0,
            ctx: &ctx,
            conn_id: &input.conn_id,
            vhost: &input.vhost,
        };
        change.note(&[("exchange", &input.name)]);
        let only = conditions(&[("if-unused", input.if_unused)]);
        let path = ["exchanges", &input.vhost, &input.name];
        change
            .send(Method::DELETE, &path, &only, None, "exchange")
            .await?;
        Ok(Empty {})
    }
}

/// `rabbitmq.bindings.create`, `delete`.
pub struct RabbitmqBindingChangesApi(pub Arc<Hub>);

impl RabbitmqBindingInput {
    fn check(&self) -> Result<(), ToolError> {
        if self.source.is_empty() {
            return Err(ToolError::invalid(
                TOOL,
                "source",
                "RabbitMQ binds every queue to the default exchange itself, and only by its name",
            ));
        }
        named(&self.destination, "destination")
    }

    /// `/api/bindings/{vhost}/e/{source}/{q|e}/{destination}`.
    fn path(&self) -> [&str; 6] {
        let to = match self.destination_type {
            RabbitmqDestinationType::Queue => "q",
            RabbitmqDestinationType::Exchange => "e",
        };
        [
            "bindings",
            &self.vhost,
            "e",
            &self.source,
            to,
            &self.destination,
        ]
    }

    fn change<'a>(&'a self, hub: &'a Arc<Hub>, ctx: &'a Ctx) -> Change<'a> {
        let change = Change {
            hub,
            ctx,
            conn_id: &self.conn_id,
            vhost: &self.vhost,
        };
        change.note(&[
            ("source", &self.source),
            ("target", &self.destination),
            ("routing_key", &self.routing_key),
        ]);
        change
    }
}

/// RabbitMQ's own name for the binding among `all` with this routing key and these arguments.
/// `Err`: how many there are, when it is not one.
fn key_of(
    all: &[Value],
    routing_key: &str,
    arguments: &Map<String, Value>,
) -> Result<String, usize> {
    let mut keys: Vec<String> = all
        .iter()
        .filter(|b| b["routing_key"] == routing_key)
        .filter(|b| match &b["arguments"] {
            Value::Object(m) => m == arguments,
            // An empty one is written as a list at times.
            Value::Array(a) => a.is_empty() && arguments.is_empty(),
            _ => false,
        })
        .map(|b| text(&b["properties_key"]))
        .filter(|key| !key.is_empty())
        .collect();
    match keys.len() {
        1 => Ok(keys.remove(0)),
        n => Err(n),
    }
}

#[rpc::router(namespace = "rabbitmq.bindings")]
impl RabbitmqBindingChangesApi {
    /// Binds a queue or an exchange to an exchange. RabbitMQ takes one that is there already.
    #[rpc::mutation(perm = "rabbitmq.write", risk = Risk::Write)]
    async fn create(&self, ctx: Ctx, input: RabbitmqBindingInput) -> ToolResult<Empty> {
        input.check()?;
        let body = json!({
            "routing_key": input.routing_key,
            "arguments": input.arguments.clone().unwrap_or_default(),
        });
        let what = "exchange, queue or vhost";
        input
            .change(&self.0, &ctx)
            .send(Method::POST, &input.path(), &[], Some(&body), what)
            .await?;
        Ok(Empty {})
    }

    /// Deletes the one binding with this routing key and these arguments.
    #[rpc::mutation(perm = "rabbitmq.destroy", risk = Risk::Destructive)]
    async fn delete(&self, ctx: Ctx, input: RabbitmqBindingInput) -> ToolResult<Empty> {
        input.check()?;
        let change = input.change(&self.0, &ctx);
        let h = self
            .0
            .get::<RabbitmqConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
        let path = input.path();
        let all = h.value.http.get(&path, "binding").await?;
        let all = all
            .as_array()
            .ok_or_else(|| h.value.http.not_rabbitmq("/api/bindings"))?;
        let arguments = input.arguments.clone().unwrap_or_default();
        let key = key_of(all, &input.routing_key, &arguments).map_err(|n| {
            if n == 0 {
                ToolError::not_found(TOOL, "binding", "there is no such binding")
            } else {
                ToolError::new(
                    ToolErrorKind::Conflict,
                    TOOL,
                    "more than one binding is like this one; none was deleted",
                )
            }
        })?;
        if is_dot_segment(&key) {
            return Err(ToolError::invalid(
                TOOL,
                "routingKey",
                format!(
                    "RabbitMQ's HTTP API cannot delete a binding whose routing key is {key:?}: a \
                     client has to unbind it over AMQP"
                ),
            )
            .into());
        }
        let path: Vec<&str> = path.into_iter().chain([key.as_str()]).collect();
        change
            .send(Method::DELETE, &path, &[], None, "binding")
            .await?;
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_binding_is_found_by_its_key_and_its_arguments() {
        let all = [
            json!({ "routing_key": "a", "arguments": {}, "properties_key": "a" }),
            json!({ "routing_key": "a", "arguments": { "x": 1 }, "properties_key": "a~h1" }),
            json!({ "routing_key": "b", "arguments": [], "properties_key": "b" }),
            json!({ "routing_key": "c", "arguments": { "x": 1 }, "properties_key": "c~1" }),
            json!({ "routing_key": "c", "arguments": { "x": 1 }, "properties_key": "c~2" }),
            json!({ "routing_key": "d", "arguments": {} }),
        ];
        let find = |key: &str, arguments: Value| {
            key_of(&all, key, arguments.as_object().expect("an object"))
        };
        assert_eq!(find("a", json!({})), Ok("a".into()));
        assert_eq!(find("a", json!({ "x": 1 })), Ok("a~h1".into()));
        assert_eq!(find("b", json!({})), Ok("b".into()));
        assert_eq!(find("a", json!({ "x": 2 })), Err(0));
        assert_eq!(find("c", json!({ "x": 1 })), Err(2));
        // Without its name the path would be all the bindings'.
        assert_eq!(find("d", json!({})), Err(0));
    }
}
