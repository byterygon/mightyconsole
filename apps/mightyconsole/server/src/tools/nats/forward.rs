//! NATS along a connection's path (DOC-23 §7 and Open question (a), DOC-29, TSK-118). async-nats
//! dials its servers itself and takes no connector, so each server of the profile gets a listener
//! on 127.0.0.1 whose other end is the path's dialer:
//!
//! - The path is dialled first; then the listener is **armed** with that stream and the client told
//!   to connect. A listener takes one connection each time it is armed and closes every other one,
//!   so another process of this machine has only that moment, and would still meet NATS's own login.
//! - TLS checks the certificate against the server's real name ([`DialledName`]), never 127.0.0.1.
//! - Every dial checks the real names against the outbound policy ([`Routed::dial`]).
//! - Servers the cluster announces are ignored ([`super::client::options_via`]).
//!
//! Limit: no SNI (the client asks for an address), so a NATS behind an SNI-routing proxy does not
//! work this way.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use async_nats::{ConnectOptions, ReconnectToServer, Server, ServerAddr};
use net_route::BoxStream;
use tokio::io::AsyncWriteExt as _;
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::{CancellationToken, DropGuard};

use super::TOOL;
use super::client::CONNECT_TIMEOUT;
use crate::core::route::Routed;
use crate::core::tls::DialledName;
use crate::core::{ToolError, ToolErrorKind};

/// How a connection that is not reached straight from this server goes out: its path, the name its
/// TLS checks, and what went wrong on the path last.
pub struct Path {
    pub routed: Arc<Routed>,
    pub name: DialledName,
    failure: Mutex<Option<ToolError>>,
}

impl Path {
    pub fn new(routed: Arc<Routed>) -> Arc<Path> {
        Arc::new(Path {
            routed,
            name: DialledName::default(),
            failure: Mutex::default(),
        })
    }

    /// Why the last dial failed (it names the hop); `None` when it reached the server.
    pub fn failure(&self) -> Option<ToolError> {
        lock(&self.failure).clone()
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// One server of the profile and its listener.
struct Seat {
    host: String,
    port: u16,
    /// The listener, as the client dials it.
    local: ServerAddr,
    armed: Mutex<Option<BoxStream>>,
}

struct Shared {
    path: Arc<Path>,
    seats: Vec<Arc<Seat>>,
    /// The seat after the one tried last.
    next: AtomicUsize,
    released: CancellationToken,
}

/// The listeners of one connection; dropping it closes them and ends the client's reconnects.
pub struct Forwarder {
    shared: Arc<Shared>,
    _release: DropGuard,
}

impl Forwarder {
    pub async fn open(path: Arc<Path>, servers: &[ServerAddr]) -> Result<Forwarder, ToolError> {
        let released = CancellationToken::new();
        let release = released.clone().drop_guard();
        let failed = |e: String| {
            ToolError::new(
                ToolErrorKind::Connect,
                TOOL,
                format!("could not listen on 127.0.0.1 for the connection's path: {e}"),
            )
        };
        let mut seats = Vec::with_capacity(servers.len());
        for server in servers {
            let listener = TcpListener::bind("127.0.0.1:0")
                .await
                .map_err(|e| failed(e.to_string()))?;
            let port = listener
                .local_addr()
                .map_err(|e| failed(e.to_string()))?
                .port();
            let scheme = if server.tls_required() { "tls" } else { "nats" };
            let seat = Arc::new(Seat {
                host: server.host().to_owned(),
                port: server.port(),
                local: format!("{scheme}://127.0.0.1:{port}")
                    .parse()
                    .map_err(|e: std::io::Error| failed(e.to_string()))?,
                armed: Mutex::default(),
            });
            tokio::spawn(listen(listener, Arc::clone(&seat), released.clone()));
            seats.push(seat);
        }
        Ok(Forwarder {
            shared: Arc::new(Shared {
                path,
                seats,
                next: AtomicUsize::new(0),
                released,
            }),
            _release: release,
        })
    }

    /// The addresses the client dials instead of the profile's servers.
    pub fn servers(&self) -> Vec<ServerAddr> {
        self.shared.seats.iter().map(|s| s.local.clone()).collect()
    }

    /// `options` whose every connect, the first one and each reconnect, dials the path and arms
    /// one listener.
    pub fn arm_before_each_connect(&self, options: ConnectOptions) -> ConnectOptions {
        let shared = Arc::clone(&self.shared);
        options.reconnect_to_server_callback(move |pool, _info| {
            let shared = Arc::clone(&shared);
            // Its own task: the callback's future must be `Sync`, which a dial is not.
            let next = tokio::spawn(async move {
                tokio::select! {
                    biased;
                    () = shared.released.cancelled() => None,
                    server = shared.arm_next(&pool) => Some(server),
                }
            });
            async move {
                match next.await {
                    Ok(Some(server)) => Some(server),
                    // shortcut: async-nats has no way to stop a client that is reconnecting, so one
                    // released meanwhile sleeps here for good, dialling nothing; drop the task when
                    // async-nats can be told to stop.
                    Ok(None) => std::future::pending().await,
                    // No listener is armed: whatever the client picks refuses it.
                    Err(_) => None,
                }
            }
        })
    }
}

impl Shared {
    /// Picks the server that failed least (the next in turn among equals, as async-nats shuffles
    /// them), waits as async-nats would before trying it, dials it and arms its listener. When the
    /// path fails nothing is armed, so the client's attempt fails and it asks again.
    async fn arm_next(&self, pool: &[Server]) -> ReconnectToServer {
        for seat in &self.seats {
            lock(&seat.armed).take();
        }
        let count = self.seats.len();
        let first = self.next.load(Ordering::Relaxed);
        let failures = |seat: &Seat| {
            pool.iter()
                .find(|s| s.addr == seat.local)
                .map_or(0, |s| s.failed_attempts)
        };
        let index = (first..first + count)
            .map(|i| i % count)
            .min_by_key(|i| failures(&self.seats[*i]))
            .unwrap_or_default();
        self.next.store(index + 1, Ordering::Relaxed);
        let seat = &self.seats[index];
        tokio::time::sleep(delay(failures(seat))).await;
        self.path.name.set(&seat.host);
        let dialled = self
            .path
            .routed
            .dial(&seat.host, seat.port, Some(CONNECT_TIMEOUT))
            .await;
        *lock(&self.path.failure) = match dialled {
            Ok(stream) => {
                lock(&seat.armed).replace(stream);
                None
            }
            Err(e) => Some(e),
        };
        ReconnectToServer {
            addr: seat.local.clone(),
            delay: Some(Duration::ZERO),
        }
    }
}

/// async-nats's own delay before a server's next attempt: none at first, then doubling up to 4 s.
fn delay(failed_attempts: usize) -> Duration {
    const MAX: Duration = Duration::from_secs(4);
    match u32::try_from(failed_attempts) {
        Ok(0) => Duration::ZERO,
        Ok(n) => Duration::from_millis(2_u64.saturating_pow(n)).min(MAX),
        Err(_) => MAX,
    }
}

/// Takes connections for as long as the forwarder lives: one while armed, the others closed.
async fn listen(listener: TcpListener, seat: Arc<Seat>, released: CancellationToken) {
    loop {
        let accepted = tokio::select! {
            () = released.cancelled() => return,
            accepted = listener.accept() => accepted,
        };
        match accepted {
            Ok((client, _)) => {
                let upstream = lock(&seat.armed).take();
                if let Some(upstream) = upstream {
                    tokio::spawn(relay(client, upstream));
                }
            }
            // Out of file descriptors, say: not worth a busy loop.
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
}

/// Joins the two until either side ends (NATS never half-closes). Not ended by the release: the
/// client drains what it still had to send and closes its side itself.
async fn relay(client: TcpStream, upstream: BoxStream) {
    let _ = client.set_nodelay(true);
    let (mut from_client, mut to_client) = client.into_split();
    let (mut from_server, mut to_server) = tokio::io::split(upstream);
    tokio::select! {
        _ = tokio::io::copy(&mut from_client, &mut to_server) => {}
        _ = tokio::io::copy(&mut from_server, &mut to_client) => {}
    }
    let _ = tokio::time::timeout(Duration::from_secs(1), to_server.shutdown()).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt as _, DuplexStream};

    async fn seat() -> (Arc<Seat>, CancellationToken) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seat = Arc::new(Seat {
            host: "nats.internal".into(),
            port: 4222,
            local: format!("nats://127.0.0.1:{port}").parse().unwrap(),
            armed: Mutex::default(),
        });
        let released = CancellationToken::new();
        tokio::spawn(listen(listener, Arc::clone(&seat), released.clone()));
        (seat, released)
    }

    async fn dial(seat: &Seat) -> std::io::Result<TcpStream> {
        TcpStream::connect(("127.0.0.1", seat.local.port())).await
    }

    /// The listener's end of a closed connection reads as the end, or as a reset.
    async fn is_closed(mut client: TcpStream) -> bool {
        let mut buf = [0; 8];
        let read = tokio::time::timeout(Duration::from_secs(5), client.read(&mut buf)).await;
        matches!(read.unwrap(), Ok(0) | Err(_))
    }

    fn arm(seat: &Seat) -> DuplexStream {
        let (server, upstream) = tokio::io::duplex(64);
        lock(&seat.armed).replace(Box::new(upstream));
        server
    }

    #[tokio::test]
    async fn a_listener_takes_one_connection_each_time_it_is_armed() {
        let (seat, released) = seat().await;
        assert!(is_closed(dial(&seat).await.unwrap()).await, "not armed");
        for _ in 0..2 {
            let mut server = arm(&seat);
            let mut client = dial(&seat).await.unwrap();
            server.write_all(b"INFO").await.unwrap();
            let mut info = [0; 4];
            client.read_exact(&mut info).await.unwrap();
            assert_eq!(&info, b"INFO");
            assert!(is_closed(dial(&seat).await.unwrap()).await, "taken");
            // The first one goes on, and the server's end closes with it.
            client.write_all(b"PING").await.unwrap();
            server.read_exact(&mut info).await.unwrap();
            assert_eq!(&info, b"PING");
            drop(client);
            assert_eq!(server.read(&mut info).await.unwrap(), 0);
        }
        // Released, armed or not: nobody listens any more.
        let _server = arm(&seat);
        released.cancel();
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(dial(&seat).await.is_err());
    }

    #[test]
    fn the_delay_doubles_up_to_four_seconds() {
        let ms: Vec<u128> = [0, 1, 2, 11, 12, 70, usize::MAX]
            .map(|n| delay(n).as_millis())
            .into();
        assert_eq!(ms, [0, 2, 4, 2048, 4000, 4000, 4000]);
    }
}
