//! AMQP (DOC-36 §9): lapin over a stream this module opens, so every connection goes through the
//! profile's path and the outbound policy, and TLS ([`crate::core::tls`]) checks the real host's
//! name (`super::transport`).
//!
//! Per virtual host there is one connection for reading and one for publishing: RabbitMQ stops
//! reading from publishing connections during a memory or disk alarm. Each is opened on first use
//! and closed after a minute unused; every operation has a channel of its own.
//!
//! **Which failure is what.** An address that cannot be reached is `Connect`: get and publish go
//! through the HTTP API then ([`Amqp::lease`] fails before anything was sent). A refused login,
//! TLS or the outbound policy is shown as an error and never worked around.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

use lapin::protocol::{AMQPErrorKind, AMQPHardError, AMQPSoftError};
use lapin::tcp::AsyncTcpStream;
use lapin::types::ShortString;
use lapin::uri::{AMQPUri, AMQPUserInfo};
use lapin::{Channel, Connection, ConnectionProperties, ErrorKind};
use rustls::ClientConfig;
use rustls::pki_types::ServerName;
use tokio::time::Instant;
use tokio_rustls::TlsConnector;

use super::TOOL;
use super::profile::{ConnectRabbitmqProfile, split_address};
use super::transport::{Io, Kit};
use crate::core::outbound;
use crate::core::route::Via;
use crate::core::tls::client_config;
use crate::core::{RemoteError, ToolError, ToolErrorKind};

/// The connection's name in RabbitMQ (DOC-36 §9).
const CONNECTION_NAME: &str = "mightyconsole";

/// Time to open a connection, all addresses together. Shorter than connect's and Test's own.
pub const OPEN_TIMEOUT: Duration = Duration::from_secs(10);

/// Time for a channel on an open connection.
const CHANNEL_TIMEOUT: Duration = Duration::from_secs(5);

/// A connection nobody used for this long is closed.
const IDLE: Duration = Duration::from_secs(60);

/// How long an unreachable AMQP is remembered: what can go through the HTTP API does so at once
/// instead of waiting for the address again.
const REMEMBER_DOWN: Duration = Duration::from_secs(30);

/// Time to say goodbye to RabbitMQ.
const CLOSE_TIMEOUT: Duration = Duration::from_secs(5);

/// Longest reason of RabbitMQ's kept.
const MAX_DETAIL: usize = 2000;

/// What a connection is for; they never share one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Purpose {
    Read,
    Publish,
}

struct Tls {
    config: Arc<ClientConfig>,
    /// The profile's `tls.serverName`, else the address's host.
    server_name: Option<String>,
}

/// An open connection, and who uses it.
struct Live {
    connection: Connection,
    usage: Mutex<Usage>,
}

struct Usage {
    leases: usize,
    last: Instant,
}

#[derive(Default)]
struct Slot {
    /// Held while a connection is being opened, so two callers do not open two.
    opening: tokio::sync::Mutex<()>,
    live: Mutex<Option<Arc<Live>>>,
}

/// A connection in use: it is not closed as idle while this lives.
pub struct Lease(Arc<Live>);

impl Lease {
    fn new(live: Arc<Live>) -> Lease {
        lock(&live.usage).leases += 1;
        Lease(live)
    }

    /// Whether RabbitMQ has stopped reading from this connection (a memory or disk alarm).
    pub fn blocked(&self) -> bool {
        self.0.connection.status().blocked()
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let mut usage = lock(&self.0.usage);
        usage.leases -= 1;
        usage.last = Instant::now();
    }
}

/// The AMQP side of a profile.
pub struct Amqp {
    addresses: Vec<String>,
    tls: Option<Tls>,
    username: String,
    password: String,
    via: Via,
    slots: Mutex<HashMap<(String, Purpose), Arc<Slot>>>,
    /// The last failure to reach any address, and when.
    down: Mutex<Option<(Instant, ToolError)>>,
    idle: Duration,
}

impl fmt::Debug for Amqp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Amqp")
            .field("addresses", &self.addresses)
            .field("tls", &self.tls.is_some())
            .field("username", &self.username)
            .finish_non_exhaustive()
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A name as AMQP carries it: at most 255 bytes.
pub fn short(field: &str, name: &str) -> Result<ShortString, ToolError> {
    ShortString::try_new(name)
        .ok()
        .filter(|_| !name.contains('\0'))
        .ok_or_else(|| ToolError::invalid(TOOL, field, "at most 255 bytes, without a zero byte"))
}

fn unreachable(message: String) -> ToolError {
    ToolError::new(ToolErrorKind::Connect, TOOL, message)
}

impl Amqp {
    /// The AMQP side of `profile`, reached `via` its path; `None` when it has no address
    /// (administration only). `Invalid` names the profile's field.
    pub fn new(profile: &ConnectRabbitmqProfile, via: Via) -> Result<Option<Amqp>, ToolError> {
        let Some(amqp) = &profile.amqp else {
            return Ok(None);
        };
        let addresses: Vec<String> = amqp.addresses.iter().map(|a| a.trim().to_owned()).collect();
        if addresses.is_empty() || addresses.iter().any(|a| split_address(a).is_none()) {
            return Err(ToolError::invalid(
                TOOL,
                "amqp.addresses",
                "use host:port, e.g. 127.0.0.1:5672",
            ));
        }
        let tls = if amqp.tls {
            let options = profile.tls.clone().unwrap_or_default();
            let config = client_config(&options).map_err(|e| {
                let field = match e.field {
                    "tls.clientKeyPem" => "clientKeyPem",
                    field => field,
                };
                ToolError::invalid(TOOL, field, &*e.message)
            })?;
            Some(Tls {
                config: Arc::new(config),
                server_name: options
                    .server_name
                    .map(|n| n.trim().to_owned())
                    .filter(|n| !n.is_empty()),
            })
        } else {
            None
        };
        Ok(Some(Amqp {
            addresses,
            tls,
            username: profile.username.clone(),
            password: profile.password.clone().unwrap_or_default(),
            via,
            slots: Mutex::default(),
            down: Mutex::default(),
            idle: IDLE,
        }))
    }

    /// A connection to `vhost` for `purpose`, opened when there is none. An address that could
    /// not be reached a moment ago is not tried again yet.
    pub async fn lease(&self, vhost: &str, purpose: Purpose) -> Result<Lease, ToolError> {
        let slot = Arc::clone(
            lock(&self.slots)
                .entry((vhost.to_owned(), purpose))
                .or_default(),
        );
        let _opening = slot.opening.lock().await;
        if let Some(lease) = slot.lease() {
            return Ok(lease);
        }
        if let Some((at, error)) = lock(&self.down).as_ref()
            && at.elapsed() < REMEMBER_DOWN
        {
            return Err(error.clone());
        }
        let connection = match self.open(vhost, OPEN_TIMEOUT).await {
            Ok(connection) => connection,
            Err(e) => {
                // A name that is no virtual host leaves nothing behind.
                lock(&self.slots).remove(&(vhost.to_owned(), purpose));
                return Err(e);
            }
        };
        let live = Arc::new(Live {
            connection,
            usage: Mutex::new(Usage {
                leases: 0,
                last: Instant::now(),
            }),
        });
        let lease = Lease::new(Arc::clone(&live));
        let old = lock(&slot.live).replace(Arc::clone(&live));
        drop(old);
        tokio::spawn(close_when_idle(
            Arc::downgrade(&slot),
            Arc::downgrade(&live),
            self.idle,
        ));
        Ok(lease)
    }

    /// A channel of its own for one operation, on the connection of [`Amqp::lease`]. A connection
    /// that broke while nobody used it is replaced once.
    pub async fn channel(
        &self,
        vhost: &str,
        purpose: Purpose,
    ) -> Result<(Lease, Channel), ToolError> {
        let mut again = true;
        loop {
            let lease = self.lease(vhost, purpose).await?;
            let opened =
                tokio::time::timeout(CHANNEL_TIMEOUT, lease.0.connection.create_channel()).await;
            let error = match opened {
                Ok(Ok(channel)) => return Ok((lease, channel)),
                Ok(Err(e)) => self.failed(&e, "channel"),
                Err(_) => unreachable("RabbitMQ did not answer on the open AMQP connection".into()),
            };
            if error.kind != ToolErrorKind::Connect || !again {
                return Err(error);
            }
            again = false;
            if let Some(slot) = lock(&self.slots).get(&(vhost.to_owned(), purpose)) {
                let mut live = lock(&slot.live);
                if live.as_ref().is_some_and(|l| Arc::ptr_eq(l, &lease.0)) {
                    *live = None;
                }
            }
        }
    }

    /// Opens `vhost` and says whether that worked; the connection is kept for the first use.
    pub async fn check(&self, vhost: &str) -> Result<(), ToolError> {
        *lock(&self.down) = None;
        self.lease(vhost, Purpose::Read).await.map(drop)
    }

    /// The addresses in order, the next one only when one cannot be reached: a refused login, TLS
    /// or the outbound policy is an answer.
    async fn open(&self, vhost: &str, limit: Duration) -> Result<Connection, ToolError> {
        short("vhost", vhost)?;
        let end = Instant::now() + limit;
        let mut failures: Vec<ToolError> = Vec::new();
        for (i, address) in self.addresses.iter().enumerate() {
            let left = end.saturating_duration_since(Instant::now());
            let share = left / u32::try_from(self.addresses.len() - i).unwrap_or(u32::MAX);
            let opened = tokio::time::timeout(share, self.open_at(address, vhost, share))
                .await
                .unwrap_or_else(|_| {
                    Err(unreachable(format!(
                        "{address} did not answer AMQP in time"
                    )))
                });
            match opened {
                Ok(connection) => {
                    *lock(&self.down) = None;
                    return Ok(connection);
                }
                Err(e) if e.kind == ToolErrorKind::Connect => failures.push(e),
                Err(e) => return Err(e),
            }
        }
        let texts: Vec<&str> = failures.iter().map(|e| e.message.as_str()).collect();
        let text = texts.join("; ");
        // The last one, for its hop on the path.
        let mut error = failures
            .pop()
            .unwrap_or_else(|| unreachable("no AMQP address".into()));
        error.message = text;
        *lock(&self.down) = Some((Instant::now(), error.clone()));
        Err(error)
    }

    async fn open_at(
        &self,
        address: &str,
        vhost: &str,
        limit: Duration,
    ) -> Result<Connection, ToolError> {
        let (host, port) = split_address(address)
            .ok_or_else(|| ToolError::invalid(TOOL, "amqp.addresses", "use host:port"))?;
        let stream: net_route::BoxStream = match self.via.routed() {
            None => Box::new(outbound::connect_tcp(TOOL, host, port, Some(limit)).await?),
            Some(routed) => routed.dial(host, port, Some(limit)).await?,
        };
        let stream = match &self.tls {
            None => stream,
            Some(tls) => tls.handshake(address, host, stream).await?,
        };
        let kit = Kit::current();
        // One stream, handed out once: lapin does not reconnect by itself.
        let io = Mutex::new(Some(kit.io(stream)));
        let mut uri = AMQPUri {
            vhost: vhost.to_owned(),
            ..AMQPUri::default()
        };
        uri.authority.userinfo = AMQPUserInfo {
            username: self.username.clone(),
            password: self.password.clone(),
        };
        Connection::connector(
            uri,
            async_rs::Runtime::new(kit),
            async move |_uri, _runtime| {
                let io: Option<Io> = lock(&io).take();
                io.map(AsyncTcpStream::Plain)
                    .ok_or_else(|| std::io::Error::other("the connection is over").into())
            },
            ConnectionProperties::default().with_connection_name(CONNECTION_NAME.into()),
        )
        .await
        .map_err(|e| self.refused(address, vhost, &e))
    }

    /// Why RabbitMQ, or whatever answers at `address`, did not open the connection.
    fn refused(&self, address: &str, vhost: &str, e: &lapin::Error) -> ToolError {
        let ErrorKind::ProtocolError(amqp) = e.kind() else {
            let why = match e.kind() {
                ErrorKind::IOError(io) => io.to_string(),
                _ => "it does not answer as an AMQP server".to_owned(),
            };
            return unreachable(format!("the AMQP connection to {address} failed: {why}"));
        };
        let said = self.said(amqp.get_message().as_str());
        // lapin's own error for bytes that are not AMQP frames, such as an HTTP answer.
        if matches!(amqp.kind(), AMQPErrorKind::Hard(AMQPHardError::FRAMEERROR)) {
            return unreachable(format!(
                "the AMQP connection to {address} failed: it does not answer as an AMQP server ({said})"
            ));
        }
        let error = match amqp.kind() {
            AMQPErrorKind::Soft(AMQPSoftError::ACCESSREFUSED) => ToolError::new(
                ToolErrorKind::Auth,
                TOOL,
                format!("{address} refused the user or the password (AMQP): {said}"),
            ),
            AMQPErrorKind::Hard(AMQPHardError::NOTALLOWED) if said.ends_with("not found") => {
                ToolError::not_found(
                    TOOL,
                    "vhost",
                    format!("{address} has no virtual host {vhost}: {said}"),
                )
            }
            AMQPErrorKind::Hard(AMQPHardError::NOTALLOWED) => ToolError::new(
                ToolErrorKind::Forbidden,
                TOOL,
                format!("{address} refused the connection (AMQP): {said}"),
            ),
            _ => ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!("{address} refused the connection (AMQP): {said}"),
            ),
        };
        error.with_remote(remote(amqp, &said))
    }

    /// A failed operation on `resource` (`queue`, `exchange`), in RabbitMQ's words.
    pub fn failed(&self, e: &lapin::Error, resource: &str) -> ToolError {
        let ErrorKind::ProtocolError(amqp) = e.kind() else {
            let why = match e.kind() {
                ErrorKind::IOError(io) => io.to_string(),
                ErrorKind::MissingHeartbeatError => "RabbitMQ stopped answering".to_owned(),
                _ => "the connection is closed".to_owned(),
            };
            return unreachable(format!("the AMQP connection broke: {why}"));
        };
        let said = self.said(amqp.get_message().as_str());
        let error = match amqp.kind() {
            AMQPErrorKind::Soft(AMQPSoftError::NOTFOUND) => {
                ToolError::not_found(TOOL, resource, said.clone())
            }
            AMQPErrorKind::Soft(AMQPSoftError::ACCESSREFUSED) => {
                ToolError::new(ToolErrorKind::Forbidden, TOOL, said.clone())
            }
            AMQPErrorKind::Soft(AMQPSoftError::RESOURCELOCKED) => {
                ToolError::new(ToolErrorKind::Conflict, TOOL, said.clone())
            }
            AMQPErrorKind::Soft(AMQPSoftError::PRECONDITIONFAILED)
            | AMQPErrorKind::Hard(AMQPHardError::NOTIMPLEMENTED | AMQPHardError::NOTALLOWED) => {
                ToolError::new(ToolErrorKind::Invalid, TOOL, said.clone())
            }
            _ => ToolError::new(ToolErrorKind::Remote, TOOL, said.clone()),
        };
        error.with_remote(remote(amqp, &said))
    }

    /// RabbitMQ's text, unless it repeats the password.
    fn said(&self, text: &str) -> String {
        if !self.password.is_empty() && text.contains(&self.password) {
            return "RabbitMQ's reason is not shown: it holds the password".into();
        }
        text.chars().take(MAX_DETAIL).collect()
    }
}

fn remote(e: &lapin::protocol::AMQPError, said: &str) -> RemoteError {
    RemoteError {
        code: e.get_id().to_string(),
        name: None,
        detail: Some(said.to_owned()),
    }
}

impl Tls {
    async fn handshake(
        &self,
        address: &str,
        host: &str,
        stream: net_route::BoxStream,
    ) -> Result<net_route::BoxStream, ToolError> {
        let name = self.server_name.as_deref().unwrap_or(host).to_owned();
        let server = ServerName::try_from(name.clone()).map_err(|_| {
            ToolError::invalid(TOOL, "tls.serverName", format!("{name}: not a server name"))
        })?;
        let stream = TlsConnector::from(Arc::clone(&self.config))
            .connect(server, stream)
            .await
            .map_err(|e| {
                ToolError::new(
                    ToolErrorKind::Tls,
                    TOOL,
                    format!("TLS with {address} (AMQP) failed: {e}"),
                )
            })?;
        Ok(Box::new(stream))
    }
}

impl Slot {
    /// The open connection, if there is one and it still stands.
    fn lease(&self) -> Option<Lease> {
        let mut live = lock(&self.live);
        if live
            .as_ref()
            .is_some_and(|l| !l.connection.status().connected())
        {
            *live = None;
        }
        live.as_ref().map(|l| Lease::new(Arc::clone(l)))
    }

    /// Takes the connection out when it is `live`, nobody uses it and its last use is `idle` ago.
    /// A lease is given under the same lock, so none begins in between.
    fn take_idle(&self, live: Arc<Live>, idle: Duration) -> Result<Arc<Live>, Instant> {
        let mut held = lock(&self.live);
        let due = {
            let usage = lock(&live.usage);
            if usage.leases > 0 {
                return Err(Instant::now() + idle);
            }
            usage.last + idle
        };
        if due > Instant::now() {
            return Err(due);
        }
        if held.as_ref().is_some_and(|h| Arc::ptr_eq(h, &live)) {
            *held = None;
        }
        Ok(live)
    }
}

/// Closes one connection once nobody used it for `idle`; ends with it. It holds neither the slot
/// nor the connection while it waits, so a released profile closes both at once.
async fn close_when_idle(slot: Weak<Slot>, live: Weak<Live>, idle: Duration) {
    let mut wake = Instant::now() + idle;
    loop {
        tokio::time::sleep_until(wake).await;
        let (Some(slot), Some(live)) = (slot.upgrade(), live.upgrade()) else {
            return;
        };
        match slot.take_idle(live, idle) {
            Err(next) => wake = next,
            Ok(live) => {
                let close = live.connection.close(200, "OK".into());
                let _ = tokio::time::timeout(CLOSE_TIMEOUT, close).await;
                return;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tokio::io::AsyncWriteExt as _;

    fn amqp(addresses: &[String], tls: bool) -> Result<Option<Amqp>, ToolError> {
        let profile = serde_json::from_value(json!({ "name": "mq", "managementUrl": "http://mq",
            "username": "app", "password": "hunter2", "vhost": "/",
            "amqp": { "addresses": addresses, "tls": tls } }))
        .unwrap();
        Amqp::new(&profile, Via::Direct)
    }

    #[test]
    fn what_the_profile_has_wrong_is_named() {
        let field = |addresses: &[&str]| {
            let addresses: Vec<String> = addresses.iter().map(|a| (*a).to_owned()).collect();
            amqp(&addresses, false).err().and_then(|e| e.field)
        };
        assert_eq!(field(&[]).as_deref(), Some("amqp.addresses"));
        assert_eq!(field(&["mq"]).as_deref(), Some("amqp.addresses"));
        assert_eq!(field(&["mq:5672", " [::1]:5672 "]), None);
    }

    #[test]
    fn neither_debug_nor_a_reason_shows_the_password() {
        let amqp = amqp(&["mq:5672".into()], false).unwrap().unwrap();
        assert!(!format!("{amqp:?}").contains("hunter2"));
        assert!(!amqp.said("bad hunter2").contains("hunter2"));
        assert_eq!(amqp.said("fine"), "fine");
    }

    /// Nothing listens, another protocol answers, and one takes the connection and says nothing:
    /// each is `Connect`, all named, and the next call does not wait again.
    #[tokio::test]
    async fn addresses_that_do_not_speak_amqp_are_unreachable() {
        let closed = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let nobody = closed.local_addr().unwrap().to_string();
        drop(closed);
        let http = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let other = http.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = http.accept().await {
                let _ = s.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n").await;
            }
        });
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let quiet = silent.local_addr().unwrap().to_string();
        let amqp = amqp(&[nobody.clone(), other.clone(), quiet.clone()], false)
            .unwrap()
            .unwrap();
        let e = amqp
            .open("/", Duration::from_millis(900))
            .await
            .err()
            .unwrap();
        assert_eq!(e.kind, ToolErrorKind::Connect, "{e:?}");
        for address in [&nobody, &other, &quiet] {
            assert!(e.message.contains(address.as_str()), "{}", e.message);
        }
        let started = Instant::now();
        let again = amqp.lease("/", Purpose::Publish).await.err().unwrap();
        assert_eq!(again.message, e.message);
        assert!(started.elapsed() < Duration::from_millis(500));
    }

    #[tokio::test]
    async fn a_plaintext_port_fails_tls_and_is_not_worked_around() {
        let plain = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = plain.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            while let Ok((mut s, _)) = plain.accept().await {
                let _ = s.write_all(b"AMQP\x00\x00\x09\x01").await;
            }
        });
        let amqp = amqp(&[address, "127.0.0.1:1".into()], true)
            .unwrap()
            .unwrap();
        let e = amqp.lease("/", Purpose::Read).await.err().unwrap();
        assert_eq!(e.kind, ToolErrorKind::Tls, "{e:?}");
        // Not remembered: only an unreachable address is.
        assert!(lock(&amqp.down).is_none());
    }
}
