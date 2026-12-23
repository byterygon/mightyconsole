//! Messages of one queue in this server's hands (DOC-36 §6.3, §6.7): taken with `basic.get` on a
//! channel of their own, then acknowledged one by one or given back with `basic.nack`. Looking at
//! a queue ([`super::messages`]) and moving its messages ([`super::moves`]) share this.
//!
//! The rules of giving back:
//!
//! - Never by closing the channel, or the connection: RabbitMQ counts a lost channel as a delivery
//!   in every version. The nacks are done before the channel is closed.
//! - A quorum queue gets them back `CHUNK` at a time, and the next chunk only once the queue
//!   says that it has the last one. RabbitMQ makes each message of a nack a command of its own to
//!   the queue; with more than 32 of them on their way it holds the rest back and sends them on in
//!   no order. An answer on the channel alone does not say that the queue has them. Other queues
//!   keep the order with one nack.
//! - The order is worth `IN_ORDER`, not more: what is left then goes back with one nack.
//!
//! Whoever holds messages runs in a task of [`crate::core::Finishing`], so nothing that ends the
//! call ends the giving back.

use std::sync::Arc;
use std::time::Duration;

use lapin::Channel;
use lapin::message::Delivery;
use lapin::options::{BasicAckOptions, BasicGetOptions, BasicNackOptions, QueueDeclareOptions};
use lapin::types::{FieldTable, ShortString};
use tokio::time::Instant;

use super::TOOL;
use super::amqp::{Amqp, Lease, short};
use crate::core::{ToolError, ToolErrorKind};

/// Longest that messages are held (DOC-36 §6.3).
pub const HOLD: Duration = Duration::from_secs(10);

/// Time for RabbitMQ to take the messages back.
const GIVE_BACK: Duration = Duration::from_secs(10);

/// Messages given back to a quorum queue at once: below RabbitMQ's 32, with room for a get that
/// was still under way.
const CHUNK: usize = 25;

/// Time spent on giving messages back in order; part of [`GIVE_BACK`].
const IN_ORDER: Duration = Duration::from_secs(3);

/// Between two looks at whether the queue has a chunk.
const CHUNK_POLL: Duration = Duration::from_millis(5);

/// What one `basic.get` gave.
pub enum Got {
    Message(Delivery),
    /// None was ready.
    Empty,
    /// No answer in time. A message may still come: only giving back is left to do.
    Late,
    /// The channel is gone, and RabbitMQ puts what it held back by itself.
    Failed(ToolError),
}

pub struct Holding {
    amqp: Arc<Amqp>,
    lease: Lease,
    channel: Channel,
    queue: ShortString,
    /// A quorum queue: see [`CHUNK`].
    quorum: bool,
    /// The messages held, in the order they were taken.
    tags: Vec<u64>,
}

impl Holding {
    pub fn new(
        amqp: Arc<Amqp>,
        (lease, channel): (Lease, Channel),
        queue: &str,
        quorum: bool,
    ) -> Result<Holding, ToolError> {
        Ok(Holding {
            amqp,
            lease,
            channel,
            queue: short("queue", queue)?,
            quorum,
            tags: Vec::new(),
        })
    }

    /// Takes the next message. One asked for is waited for, also after a Cancel: it is ours to
    /// give back.
    pub async fn take(&mut self, until: Instant) -> Got {
        let get = self
            .channel
            .basic_get(self.queue.clone(), BasicGetOptions { no_ack: false });
        match tokio::time::timeout_at(until, get).await {
            Err(_) => Got::Late,
            Ok(Ok(None)) => Got::Empty,
            Ok(Ok(Some(got))) => {
                self.tags.push(got.delivery.delivery_tag);
                Got::Message(got.delivery)
            }
            Ok(Err(e)) => Got::Failed(self.amqp.failed(&e, "queue")),
        }
    }

    /// Removes one message from the queue for good. RabbitMQ does not answer this: that it has it
    /// is known from its next answer on this channel.
    pub async fn ack(&mut self, tag: u64) -> Result<(), ToolError> {
        self.channel
            .basic_ack(tag, BasicAckOptions { multiple: false })
            .await
            .map_err(|e| self.amqp.failed(&e, "queue"))?;
        self.tags.retain(|t| *t != tag);
        Ok(())
    }

    /// The messages ready now, by the queue itself (the HTTP API's counts lag).
    pub async fn ready(&self) -> Result<usize, ToolError> {
        tokio::time::timeout(HOLD, self.counts())
            .await
            .map_err(|_| silent("RabbitMQ did not say in time how many messages are ready"))?
            .map(|(ready, _)| ready)
            .map_err(|e| self.amqp.failed(&e, "queue"))
    }

    /// Gives back all that is still held and closes the channel. `Ok` means that RabbitMQ has done
    /// it, and every [`Holding::ack`] before it.
    pub async fn give_back(self) -> Result<(), ToolError> {
        let given = match tokio::time::timeout(GIVE_BACK, self.nack_all()).await {
            Ok(Ok(())) => Ok(()),
            Ok(Err(e)) => Err(self.amqp.failed(&e, "queue")),
            Err(_) => Err(silent(
                "RabbitMQ did not say in time that it took the messages back",
            )),
        };
        drop(self.lease);
        given
    }

    /// Every message this channel holds, a get still under way included: tag 0 is "all". RabbitMQ
    /// works a channel's calls in order, so its answer to the close means the nacks are done.
    async fn nack_all(&self) -> lapin::Result<()> {
        if self.quorum && self.tags.len() > CHUNK {
            // A queue that does not answer costs the order, never the giving back.
            let in_order = self.nack_in_order();
            if let Ok(done) = tokio::time::timeout(IN_ORDER, in_order).await {
                done?;
            }
        }
        self.nack_to(0).await?;
        self.channel.close(200, "OK".into()).await
    }

    /// All but the last chunk, each once the queue has the one before. It ends only when the queue
    /// has them: the caller bounds it.
    async fn nack_in_order(&self) -> lapin::Result<()> {
        let tags = &self.tags;
        let (ready_before, held_before) = self.counts().await?;
        let mut back = 0;
        for chunk in tags[..(tags.len() - 1) / CHUNK * CHUNK].chunks(CHUNK) {
            self.nack_to(chunk[CHUNK - 1]).await?;
            back += CHUNK;
            loop {
                let (ready, held) = self.counts().await?;
                // A message held by a get counts as a consumer until it is back, whatever others
                // publish meanwhile; should a server not count so, the ready ones tell. Consumers
                // and other looks that come or go mislead it: two looks that give back at once can
                // mix their messages, and one more consumer uses up the time. Only the order
                // suffers.
                let done = if held_before >= tags.len() {
                    held + back <= held_before
                } else {
                    ready >= ready_before + back
                };
                if done {
                    break;
                }
                tokio::time::sleep(CHUNK_POLL).await;
            }
        }
        Ok(())
    }

    /// The queue's own count of ready messages and of consumers. Every user may ask it.
    async fn counts(&self) -> lapin::Result<(usize, usize)> {
        let options = QueueDeclareOptions {
            passive: true,
            ..QueueDeclareOptions::default()
        };
        let queue = self
            .channel
            .queue_declare(self.queue.clone(), options, FieldTable::default())
            .await?;
        Ok((
            queue.message_count() as usize,
            queue.consumer_count() as usize,
        ))
    }

    /// Gives back every message still held up to `tag`.
    async fn nack_to(&self, tag: u64) -> lapin::Result<()> {
        self.channel
            .basic_nack(
                tag,
                BasicNackOptions {
                    multiple: true,
                    requeue: true,
                },
            )
            .await
    }
}

fn silent(message: &str) -> ToolError {
    ToolError::new(ToolErrorKind::Connect, TOOL, message)
}
