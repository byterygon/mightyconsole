//! The two host services of the PostgreSQL driver (DOC-33), each bound to one profile's
//! connection: the driver has no socket, TLS or DNS of its own (`db-driver-postgres`), so every
//! byte goes through [`ProfileBroker`], and its login comes from [`ProfileSettings`].
//!
//! - [`ProfileBroker::open`] dials the profile's host and port along its path (Reached from, the
//!   outbound policy: [`crate::core::route`], [`crate::core::outbound`]) for `data` and `cancel`
//!   alike, and nothing else: another target id or purpose is refused. A refused or failed dial
//!   keeps its [`ToolError`] (the hop it names, the TLS cause) for the procedure to report; the
//!   driver only sees a [`DbError`].
//! - With TLS on, the transport lets through the `SSLRequest` and its one-byte answer, then only
//!   TLS: [`Transport::start_tls`] runs rustls with the profile's `TlsOptions` for the profile's
//!   own server name, and any other byte before it is refused. There is no plaintext fallback.
//!   With TLS off, `start_tls` is refused.
//! - [`ProfileSettings`] hands the login out once: the password leaves it with the first call
//!   and is zeroed when the driver drops the settings after authentication. A new session loads
//!   the profile and its secrets again.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use db_driver::{ConnectionBroker, DbError, DbFuture, Transport};
use db_driver_postgres::{AccessMode, Password, PgSettings, PgTls, SettingsSource};
use net_route::BoxStream;
use rustls::ClientConfig;
use rustls::pki_types::ServerName;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio_rustls::TlsConnector;
use tokio_rustls::client::TlsStream;

use super::TOOL;
use crate::core::route::Via;
use crate::core::{ToolError, ToolErrorKind, outbound};

/// Bound on a dial, the TLS handshake, startup and authentication.
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(20);

/// PostgreSQL's `SSLRequest`: length 8, code 80877103.
const SSL_REQUEST: [u8; 8] = [0, 0, 0, 8, 0x04, 0xd2, 0x16, 0x2f];

/// Bytes read from the stream per `recv`, at most.
const RECV_MAX: usize = 64 * 1024;

/// What a dial or an upgrade failed with, for the procedure to report.
type Failure = Arc<Mutex<Option<ToolError>>>;

fn keep(failure: &Failure, e: ToolError) {
    *failure.lock().unwrap_or_else(|e| e.into_inner()) = Some(e);
}

/// TLS of a profile with TLS on: the rustls configuration of its `TlsOptions` and the name its
/// certificate must carry (`tls.serverName`, else the host).
#[derive(Clone)]
pub struct BoundTls {
    pub config: Arc<ClientConfig>,
    pub server_name: String,
}

/// The connection broker of one profile's connection.
pub struct ProfileBroker {
    target: String,
    host: String,
    port: u16,
    via: Via,
    tls: Option<BoundTls>,
    failure: Failure,
}

impl ProfileBroker {
    /// A broker that opens only `target`: `host:port` along `via`, with `tls` when TLS is on.
    pub fn new(
        target: impl Into<String>,
        host: impl Into<String>,
        port: u16,
        via: Via,
        tls: Option<BoundTls>,
    ) -> ProfileBroker {
        ProfileBroker {
            target: target.into(),
            host: host.into(),
            port,
            via,
            tls,
            failure: Failure::default(),
        }
    }

    /// The error of the last failed dial or TLS upgrade, once.
    pub fn take_failure(&self) -> Option<ToolError> {
        self.failure
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
    }

    async fn dial(&self) -> Result<BoxStream, ToolError> {
        match self.via.routed() {
            None => Ok(Box::new(
                outbound::connect_tcp(TOOL, &self.host, self.port, Some(CONNECT_TIMEOUT)).await?,
            )),
            Some(routed) => {
                routed
                    .dial(&self.host, self.port, Some(CONNECT_TIMEOUT))
                    .await
            }
        }
    }
}

impl ConnectionBroker for ProfileBroker {
    fn open<'a>(
        &'a self,
        target_id: &'a str,
        purpose: &'a str,
    ) -> DbFuture<'a, Box<dyn Transport>> {
        Box::pin(async move {
            if target_id != self.target || !matches!(purpose, "data" | "cancel") {
                return Err(DbError::PermissionDenied);
            }
            let stream = self.dial().await.map_err(|e| {
                let kind = e.kind;
                keep(&self.failure, e);
                match kind {
                    ToolErrorKind::Forbidden => DbError::PermissionDenied,
                    _ => DbError::ConnectionLost,
                }
            })?;
            let stage = match &self.tls {
                None => Stage::Plain(stream),
                Some(_) => Stage::Asking(stream),
            };
            Ok(Box::new(BrokerTransport {
                stage: tokio::sync::Mutex::new(stage),
                tls: self.tls.clone(),
                address: format!("{}:{}", self.host, self.port),
                failure: Arc::clone(&self.failure),
            }) as Box<dyn Transport>)
        })
    }
}

/// Where a transport is in its life.
enum Stage {
    /// TLS off: bytes as they are.
    Plain(BoxStream),
    /// TLS on, nothing sent yet: only the `SSLRequest` may go.
    Asking(BoxStream),
    /// TLS on, `SSLRequest` sent: only its one-byte answer may be read.
    Answer(BoxStream),
    /// TLS on, the server said `S`: only `start_tls` may follow.
    Upgrade(BoxStream),
    Tls(Box<TlsStream<BoxStream>>),
    Closed,
}

struct BrokerTransport {
    /// One lock: the driver never reads and writes one transport at once.
    stage: tokio::sync::Mutex<Stage>,
    tls: Option<BoundTls>,
    address: String,
    failure: Failure,
}

impl BrokerTransport {
    fn tls_error(&self, message: String) -> DbError {
        keep(
            &self.failure,
            ToolError::new(ToolErrorKind::Tls, TOOL, message),
        );
        DbError::TlsFailed
    }
}

fn lost(_: std::io::Error) -> DbError {
    DbError::ConnectionLost
}

async fn write(
    io: &mut (impl tokio::io::AsyncWrite + Unpin),
    bytes: &[u8],
) -> Result<u32, DbError> {
    let n = io.write(bytes).await.map_err(lost)?;
    io.flush().await.map_err(lost)?;
    u32::try_from(n).map_err(|_| DbError::Internal)
}

async fn read(
    io: &mut (impl tokio::io::AsyncRead + Unpin),
    max: usize,
) -> Result<Vec<u8>, DbError> {
    let mut buf = vec![0; max];
    let n = io.read(&mut buf).await.map_err(lost)?;
    buf.truncate(n);
    Ok(buf)
}

impl Transport for BrokerTransport {
    fn send<'a>(&'a self, bytes: &'a [u8]) -> DbFuture<'a, u32> {
        Box::pin(async move {
            let mut stage = self.stage.lock().await;
            match std::mem::replace(&mut *stage, Stage::Closed) {
                Stage::Plain(mut io) => {
                    let n = write(&mut io, bytes).await;
                    *stage = Stage::Plain(io);
                    n
                }
                Stage::Tls(mut io) => {
                    let n = write(&mut io, bytes).await;
                    *stage = Stage::Tls(io);
                    n
                }
                Stage::Asking(mut io) if bytes == SSL_REQUEST => {
                    io.write_all(bytes).await.map_err(lost)?;
                    io.flush().await.map_err(lost)?;
                    *stage = Stage::Answer(io);
                    Ok(SSL_REQUEST.len() as u32)
                }
                // Anything else before TLS would go in the clear: the transport is closed.
                _ => Err(self.tls_error(format!(
                    "{}: the driver tried to send data before TLS was set up",
                    self.address
                ))),
            }
        })
    }

    fn recv(&self, max_bytes: u32) -> DbFuture<'_, Vec<u8>> {
        Box::pin(async move {
            let max = usize::try_from(max_bytes)
                .unwrap_or(RECV_MAX)
                .clamp(1, RECV_MAX);
            let mut stage = self.stage.lock().await;
            // Read in place: the driver drops a read at a statement's deadline and goes on with the
            // same transport, to cancel and drain the statement.
            match &mut *stage {
                Stage::Plain(io) => return read(io, max).await,
                Stage::Tls(io) => return read(io, max).await,
                _ => {}
            }
            match std::mem::replace(&mut *stage, Stage::Closed) {
                // Exactly one byte: nothing the server sends after it is read in the clear.
                Stage::Answer(mut io) => match read(&mut io, 1).await?.as_slice() {
                    [b'S'] => {
                        *stage = Stage::Upgrade(io);
                        Ok(vec![b'S'])
                    }
                    [] => Err(DbError::ConnectionLost),
                    _ => Err(self.tls_error(format!(
                        "{}: the server does not accept TLS (it refused the SSLRequest)",
                        self.address
                    ))),
                },
                _ => Err(DbError::ConnectionLost),
            }
        })
    }

    fn start_tls<'a>(&'a self, server_name: &'a str) -> DbFuture<'a, ()> {
        Box::pin(async move {
            let mut stage = self.stage.lock().await;
            let Some(tls) = &self.tls else {
                return Err(self.tls_error(format!("{}: TLS is off in this profile", self.address)));
            };
            // The profile's name, never another one the driver asks for.
            if server_name != tls.server_name {
                return Err(DbError::PermissionDenied);
            }
            let Stage::Upgrade(io) = std::mem::replace(&mut *stage, Stage::Closed) else {
                return Err(DbError::TlsFailed);
            };
            let name = ServerName::try_from(tls.server_name.clone())
                .map_err(|_| self.tls_error(format!("{}: not a server name", tls.server_name)))?;
            let handshake = TlsConnector::from(Arc::clone(&tls.config)).connect(name, io);
            match tokio::time::timeout(CONNECT_TIMEOUT, handshake).await {
                Ok(Ok(io)) => {
                    *stage = Stage::Tls(Box::new(io));
                    Ok(())
                }
                Ok(Err(e)) => Err(self.tls_error(format!("{}: {e}", self.address))),
                Err(_) => Err(self.tls_error(format!("{}: no TLS answer in time", self.address))),
            }
        })
    }
}

/// The login of one connection: user, database, TLS mode, application name, access mode, and
/// the password, handed out once.
pub struct ProfileSettings {
    target: String,
    user: String,
    database: String,
    application_name: String,
    tls: PgTls,
    access: AccessMode,
    jit: bool,
    password: Mutex<Option<Password>>,
    used: AtomicBool,
}

impl ProfileSettings {
    pub fn new(
        target: impl Into<String>,
        user: String,
        database: String,
        application_name: String,
        tls: PgTls,
        access: AccessMode,
        password: Option<Password>,
    ) -> ProfileSettings {
        ProfileSettings {
            target: target.into(),
            user,
            database,
            application_name,
            tls,
            access,
            jit: true,
            password: Mutex::new(password),
            used: AtomicBool::new(false),
        }
    }

    /// Whether the server may compile what it runs.
    pub fn jit(self, jit: bool) -> ProfileSettings {
        ProfileSettings { jit, ..self }
    }
}

impl SettingsSource for ProfileSettings {
    fn settings<'a>(
        &'a self,
        target_id: &'a str,
        credential_ref: Option<&'a str>,
    ) -> DbFuture<'a, PgSettings> {
        Box::pin(async move {
            if target_id != self.target
                || credential_ref.is_some()
                || self.used.swap(true, Ordering::SeqCst)
            {
                return Err(DbError::PermissionDenied);
            }
            Ok(PgSettings {
                user: self.user.clone(),
                database: self.database.clone(),
                password: self
                    .password
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take(),
                tls: self.tls.clone(),
                access: self.access,
                application_name: self.application_name.clone(),
                jit: self.jit,
                connect_timeout: CONNECT_TIMEOUT,
                // DOC-33 OQ 37: one huge row cannot exhaust the server's memory.
                max_row_bytes: db_driver_postgres::DEFAULT_MAX_ROW_BYTES,
            })
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn settings(access: AccessMode) -> ProfileSettings {
        ProfileSettings::new(
            "profile:P1",
            "app".into(),
            "shop".into(),
            "Mightyconsole".into(),
            PgTls::Disabled,
            access,
            Some(Password::new("pw")),
        )
    }

    #[tokio::test]
    async fn the_login_is_handed_out_once_and_only_for_its_profile() {
        let s = settings(AccessMode::ReadOnly);
        assert_eq!(
            s.settings("profile:P2", None).await.err(),
            Some(DbError::PermissionDenied)
        );
        let s = settings(AccessMode::ReadOnly);
        assert_eq!(
            s.settings("profile:P1", Some("other")).await.err(),
            Some(DbError::PermissionDenied)
        );
        let s = settings(AccessMode::ReadOnly);
        let first = s.settings("profile:P1", None).await.unwrap();
        assert!(first.password.is_some());
        assert_eq!(first.access, AccessMode::ReadOnly);
        assert!(!format!("{first:?}").contains("pw\""));
        assert_eq!(
            s.settings("profile:P1", None).await.err(),
            Some(DbError::PermissionDenied)
        );
        assert!(s.password.lock().unwrap().is_none());
    }

    fn broker(tls: Option<BoundTls>, port: u16) -> ProfileBroker {
        ProfileBroker::new("profile:P1", "127.0.0.1", port, Via::Direct, tls)
    }

    fn bound() -> BoundTls {
        BoundTls {
            config: Arc::new(crate::core::tls::plain_config()),
            server_name: "db.test".into(),
        }
    }

    #[tokio::test]
    async fn only_its_target_and_purposes_are_opened() {
        let b = broker(None, 1);
        for (target, purpose) in [("profile:P2", "data"), ("profile:P1", "admin")] {
            assert_eq!(
                b.open(target, purpose).await.err(),
                Some(DbError::PermissionDenied)
            );
        }
        // Nothing listens on port 1: the dial's error is kept for the procedure.
        assert_eq!(
            b.open("profile:P1", "data").await.err(),
            Some(DbError::ConnectionLost)
        );
        assert_eq!(b.take_failure().unwrap().kind, ToolErrorKind::Connect);
        assert!(b.take_failure().is_none());
    }

    /// A listener that records what it receives and answers `reply` once.
    async fn server(reply: &'static [u8]) -> (u16, tokio::task::JoinHandle<Vec<u8>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let task = tokio::spawn(async move {
            let (mut s, _) = listener.accept().await.unwrap();
            let mut got = vec![0; 8];
            s.read_exact(&mut got).await.unwrap();
            s.write_all(reply).await.unwrap();
            let mut rest = Vec::new();
            let _ =
                tokio::time::timeout(Duration::from_millis(300), s.read_to_end(&mut rest)).await;
            got.extend(rest);
            got
        });
        (port, task)
    }

    #[tokio::test]
    async fn with_tls_on_nothing_but_the_ssl_request_goes_in_the_clear() {
        // A startup message instead of the SSLRequest is refused before it is sent.
        let b = broker(Some(bound()), 1);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let b = ProfileBroker {
            port: listener.local_addr().unwrap().port(),
            ..b
        };
        let t = b.open("profile:P1", "data").await.unwrap();
        assert_eq!(
            t.send(b"\0\0\0\x08\0\x03\0\0").await.err(),
            Some(DbError::TlsFailed)
        );
        assert!(
            t.send(&SSL_REQUEST).await.is_err(),
            "the transport is closed"
        );
        drop(t);
        let (mut s, _) = listener.accept().await.unwrap();
        let mut got = Vec::new();
        let _ = tokio::time::timeout(Duration::from_millis(300), s.read_to_end(&mut got)).await;
        assert!(got.is_empty(), "the server received {got:?}");

        // A server that answers N (no TLS) is not talked to in the clear.
        let (port, seen) = server(b"Nhello").await;
        let b = broker(Some(bound()), port);
        let t = b.open("profile:P1", "data").await.unwrap();
        assert_eq!(t.send(&SSL_REQUEST).await.unwrap(), 8);
        assert_eq!(t.recv(64).await.err(), Some(DbError::TlsFailed));
        assert_eq!(b.take_failure().unwrap().kind, ToolErrorKind::Tls);
        assert!(t.send(b"startup").await.is_err());
        drop(t);
        assert_eq!(seen.await.unwrap(), SSL_REQUEST);

        // The answer is read one byte at a time; the upgrade uses the profile's name only.
        let (port, _seen) = server(b"S").await;
        let b = broker(Some(bound()), port);
        let t = b.open("profile:P1", "cancel").await.unwrap();
        t.send(&SSL_REQUEST).await.unwrap();
        assert_eq!(t.recv(64).await.unwrap(), b"S");
        assert_eq!(
            t.start_tls("evil.test").await.err(),
            Some(DbError::PermissionDenied)
        );
    }

    #[tokio::test]
    async fn with_tls_off_there_is_no_upgrade() {
        let (port, _seen) = server(b"S").await;
        let b = broker(None, port);
        let t = b.open("profile:P1", "data").await.unwrap();
        assert_eq!(t.send(&SSL_REQUEST).await.unwrap(), 8);
        assert_eq!(t.recv(64).await.unwrap(), b"S");
        assert_eq!(t.start_tls("db.test").await.err(), Some(DbError::TlsFailed));
        assert_eq!(b.take_failure().unwrap().kind, ToolErrorKind::Tls);
    }
}
