//! Message framing over a brokered transport.

use bytes::{Buf, BytesMut};
use db_driver::{DbError, Transport};
use postgres_protocol::message::backend::{Header, Message};

/// Bytes asked from the broker per `recv`; the broker clamps it to its own limit.
const RECV_BYTES: u32 = 64 * 1024;
/// Largest backend message ever accepted whole. PostgreSQL's own field limit is 1 GiB.
pub(crate) const MAX_MESSAGE_BYTES: usize = 1 << 30;
/// Smallest limit: below it the server's own protocol messages (a wide `RowDescription`) would
/// be refused.
pub(crate) const MIN_MESSAGE_BYTES: usize = 1 << 20;

/// What [`Wire::read`] found next.
pub(crate) enum Frame {
    Message(Message),
    /// A message longer than the wire's limit, with this type byte (`D` for a row). Its bytes
    /// were read and dropped as they arrived, never held whole; the next message follows.
    Skipped(u8),
}

pub(crate) struct Wire {
    io: Box<dyn Transport>,
    buf: BytesMut,
    /// Largest message (type byte and length included) taken whole.
    limit: usize,
    /// Bytes of a skipped message still to drop, and its type byte.
    skip: usize,
    skipped: u8,
}

impl Wire {
    /// A wire that takes messages of at most `limit` bytes whole (kept between 1 MiB and 1 GiB)
    /// and skips longer ones.
    pub(crate) fn new(io: Box<dyn Transport>, limit: usize) -> Self {
        Self {
            io,
            buf: BytesMut::new(),
            limit: limit.clamp(MIN_MESSAGE_BYTES, MAX_MESSAGE_BYTES),
            skip: 0,
            skipped: 0,
        }
    }

    pub(crate) fn transport(&self) -> &dyn Transport {
        &*self.io
    }

    pub(crate) fn limit(&self) -> usize {
        self.limit
    }

    pub(crate) async fn write(&self, mut bytes: &[u8]) -> Result<(), DbError> {
        while !bytes.is_empty() {
            let sent = self.io.send(bytes).await? as usize;
            if sent == 0 || sent > bytes.len() {
                return Err(DbError::ConnectionLost);
            }
            bytes = &bytes[sent..];
        }
        Ok(())
    }

    /// The next backend message. Cancel-safe: dropping the future loses no received bytes, and
    /// a skip in progress goes on at the next call.
    ///
    /// The length is checked before the message is parsed, because parsing reserves the whole
    /// declared length up front.
    pub(crate) async fn read(&mut self) -> Result<Frame, DbError> {
        loop {
            if self.skip > 0 {
                let n = self.skip.min(self.buf.len());
                self.buf.advance(n);
                self.skip -= n;
                if self.skip == 0 {
                    return Ok(Frame::Skipped(self.skipped));
                }
            } else if let Some(header) =
                Header::parse(&self.buf).map_err(|_| DbError::ConnectionLost)?
            {
                // The length counts itself but not the type byte.
                let len =
                    usize::try_from(header.len()).map_or(usize::MAX, |len| len.saturating_add(1));
                if len > self.limit {
                    self.skip = len;
                    self.skipped = header.tag();
                    continue;
                }
                if let Some(message) =
                    Message::parse(&mut self.buf).map_err(|_| DbError::ConnectionLost)?
                {
                    return Ok(Frame::Message(message));
                }
            }
            let bytes = self.io.recv(RECV_BYTES).await?;
            if bytes.is_empty() {
                return Err(DbError::ConnectionLost);
            }
            self.buf.extend_from_slice(&bytes);
        }
    }

    /// The next backend message, where a skipped one is a lost session (startup, cancel).
    pub(crate) async fn message(&mut self) -> Result<Message, DbError> {
        match self.read().await? {
            Frame::Message(message) => Ok(message),
            Frame::Skipped(_) => Err(DbError::ConnectionLost),
        }
    }

    /// One raw byte, for the answer to `SSLRequest`. Reads exactly one byte so that nothing the
    /// server sends after it (CVE-2021-23222) is taken as protocol data.
    pub(crate) async fn read_byte(&mut self) -> Result<u8, DbError> {
        debug_assert!(self.buf.is_empty());
        match self.io.recv(1).await?.as_slice() {
            [byte] => Ok(*byte),
            _ => Err(DbError::ConnectionLost),
        }
    }
}
