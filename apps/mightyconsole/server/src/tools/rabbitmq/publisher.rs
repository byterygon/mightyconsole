//! Publishing over AMQP as mandatory with publisher confirms, one message at a time (DOC-36 §6.7,
//! §9). [`super::messages`] publishes what a person wrote with it, [`super::moves`] the copies of a
//! queue's messages.

use std::time::Duration;

use lapin::options::{BasicPublishOptions, ConfirmSelectOptions};
use lapin::protocol::AMQPErrorKind;
use lapin::types::ShortString;
use lapin::{BasicProperties, Channel, Confirmation, ErrorKind};
use serde_json::Value;
use tokio::time::Instant;

use super::amqp::{Amqp, Lease, Purpose};
use super::messages::RabbitmqPublishOutcome;
use super::{RabbitmqConnection, TOOL};
use crate::core::{ToolError, ToolErrorKind};

/// Time for a publish to be confirmed (DOC-36 §9).
pub const CONFIRM: Duration = Duration::from_secs(30);

/// Time to ask which alarm holds publishers back.
pub const ALARM: Duration = Duration::from_secs(5);

pub type Outcome = (RabbitmqPublishOutcome, Option<String>);

/// What is left until `end`, at most `most`.
pub fn left(end: Instant, most: Duration) -> Duration {
    end.saturating_duration_since(Instant::now()).min(most)
}

/// Whether RabbitMQ said that it did not take a message already sent: only by closing the channel
/// (no such exchange, no right). A connection that ends, whoever ended it and why, says nothing.
fn says_not_taken(e: &lapin::Error) -> bool {
    matches!(e.kind(), ErrorKind::ProtocolError(e) if matches!(e.kind(), AMQPErrorKind::Soft(_)))
}

/// A channel that confirms.
pub struct Publisher<'a> {
    connection: &'a RabbitmqConnection,
    amqp: &'a Amqp,
    lease: Lease,
    channel: Channel,
}

impl<'a> Publisher<'a> {
    /// `Err` of kind `Connect` means that nobody can be reached; nothing was sent.
    pub async fn open(
        connection: &'a RabbitmqConnection,
        amqp: &'a Amqp,
        vhost: &str,
        end: Instant,
    ) -> Result<Publisher<'a>, ToolError> {
        let opening = async {
            let (lease, channel) = amqp.channel(vhost, Purpose::Publish).await?;
            tokio::time::timeout(
                ALARM,
                channel.confirm_select(ConfirmSelectOptions { nowait: false }),
            )
            .await
            .map_err(|_| silent())?
            .map_err(|e| amqp.failed(&e, "exchange"))?;
            Ok::<_, ToolError>((lease, channel))
        };
        let opened = tokio::time::timeout(left(end, CONFIRM), opening).await;
        let (lease, channel) = opened.map_err(|_| silent())??;
        Ok(Publisher {
            connection,
            amqp,
            lease,
            channel,
        })
    }

    /// Sends one message and waits for its confirm; done by `end`. `Err` means that RabbitMQ does
    /// not have it. From the moment the message leaves, a lost connection is "not confirmed". After
    /// anything but `confirmed`, the publisher is not used again.
    pub async fn send(
        &self,
        (exchange, key): (ShortString, ShortString),
        body: &[u8],
        properties: BasicProperties,
        end: Instant,
    ) -> Result<Outcome, ToolError> {
        // Beside it, time to ask for the alarm.
        let confirm = left(end, CONFIRM + ALARM).saturating_sub(ALARM);
        if confirm.is_zero() {
            return Err(not_sent());
        }
        let sent = async {
            let options = BasicPublishOptions {
                mandatory: true,
                immediate: false,
            };
            self.channel
                .basic_publish(exchange, key, options, body, properties)
                .await?
                .await
        };
        Ok(match tokio::time::timeout(confirm, sent).await {
            Ok(Ok(Confirmation::Ack(None))) => (RabbitmqPublishOutcome::Confirmed, None),
            Ok(Ok(Confirmation::Ack(Some(back)) | Confirmation::Nack(Some(back)))) => (
                RabbitmqPublishOutcome::Unroutable,
                Some(format!("{} {}", back.reply_code, back.reply_text)),
            ),
            Ok(Ok(Confirmation::Nack(None))) => (
                RabbitmqPublishOutcome::Refused,
                Some(
                    "RabbitMQ did not accept the message (a queue it routes to refuses it)".into(),
                ),
            ),
            Ok(Ok(Confirmation::NotRequested)) => (
                RabbitmqPublishOutcome::NotConfirmed,
                Some("RabbitMQ did not confirm the message".into()),
            ),
            Ok(Err(e)) => {
                let error = self.amqp.failed(&e, "exchange");
                if says_not_taken(&e) {
                    return Err(error);
                }
                (RabbitmqPublishOutcome::NotConfirmed, Some(error.message))
            }
            Err(_) => {
                let alarm = alarm(self.connection, self.lease.blocked(), end).await;
                let waited = format!("RabbitMQ did not confirm within {} s", confirm.as_secs());
                (
                    RabbitmqPublishOutcome::NotConfirmed,
                    Some(match alarm {
                        Some(alarm) => format!("{waited}: {alarm}"),
                        None => waited,
                    }),
                )
            }
        })
    }

    pub async fn close(self, end: Instant) {
        let close = self.channel.close(200, "OK".into());
        let _ = tokio::time::timeout(left(end, ALARM), close).await;
    }
}

/// The alarm that keeps RabbitMQ from reading what is published, if one is on. The profile's user
/// may not be allowed to ask which; that the connection is blocked is known without.
pub async fn alarm(connection: &RabbitmqConnection, blocked: bool, end: Instant) -> Option<String> {
    let asked = connection.http.get_with(
        &["nodes"],
        &[("columns", "name,mem_alarm,disk_free_alarm")],
        "nodes",
    );
    let nodes = tokio::time::timeout(left(end, ALARM), asked)
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default();
    let mut on = Vec::new();
    for node in nodes.as_array().into_iter().flatten() {
        let name = node["name"].as_str().unwrap_or("a node");
        for (key, what) in [("mem_alarm", "memory"), ("disk_free_alarm", "disk")] {
            if node[key] == Value::Bool(true) {
                on.push(format!("the {what} alarm is on at {name}"));
            }
        }
    }
    if !on.is_empty() {
        return Some(on.join(", "));
    }
    blocked.then(|| "RabbitMQ holds publishers back because of a memory or disk alarm".to_owned())
}

/// Before anything was sent.
fn silent() -> ToolError {
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        "RabbitMQ did not answer on the AMQP connection in time",
    )
}

pub fn not_sent() -> ToolError {
    ToolError::new(
        ToolErrorKind::Connect,
        TOOL,
        "the time for this call was over before the message could be sent; nothing was sent",
    )
}
