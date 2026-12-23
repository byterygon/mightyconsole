//! lapin over a stream of ours (DOC-36 §9, the spike's first option): a small runtime for lapin that
//! runs on the server's tokio and **cannot dial**. The stream is opened, and its TLS checked, by
//! [`super::amqp`] before lapin sees it, so every AMQP connection goes through the connection's
//! path and the outbound policy, and no local port is opened.
//!
//! lapin drives its socket from a thread of its own, outside tokio. A stream through a path may
//! need tokio's context when it is polled (a timer, a task), so [`Io`] enters it each time.

use std::future::Future;
use std::io;
use std::net::SocketAddr;
use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use async_rs::traits::{Executor, Reactor, RuntimeKit};
use async_rs::util::{Task, TaskImpl};
use futures_util::Stream;
use futures_util::io::{AsyncRead, AsyncWrite};
use tokio::io::{AsyncRead as _, AsyncWrite as _, ReadBuf};
use tokio::runtime::Handle;
use tokio::task::JoinHandle;

/// The runtime lapin gets: tasks and timers on the server's tokio, and no way to the network.
#[derive(Debug, Clone)]
pub struct Kit(Handle);

impl Kit {
    /// The runtime this is called in.
    pub fn current() -> Kit {
        Kit(Handle::current())
    }

    /// `stream` as lapin reads and writes it.
    pub fn io(&self, stream: net_route::BoxStream) -> Io {
        Io {
            handle: self.0.clone(),
            stream,
        }
    }
}

fn no_dialling() -> io::Error {
    io::Error::new(
        io::ErrorKind::Unsupported,
        "the AMQP client does not open connections of its own",
    )
}

/// A task on tokio. Dropping it lets it run on, as async-rs asks.
pub struct KitTask<T>(JoinHandle<T>);

impl<T: Send + 'static> Future for KitTask<T> {
    type Output = T;

    fn poll(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<T> {
        match Pin::new(&mut self.0).poll(cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Ok(out)) => Poll::Ready(out),
            Poll::Ready(Err(e)) => match e.try_into_panic() {
                Ok(panic) => std::panic::resume_unwind(panic),
                // The runtime is going away, and this task with it.
                Err(_) => Poll::Pending,
            },
        }
    }
}

impl<T: Send + 'static> TaskImpl for KitTask<T> {}

impl RuntimeKit for Kit {}

impl Executor for Kit {
    type Task<T: Send + 'static> = KitTask<T>;

    fn block_on<T, F: Future<Output = T>>(&self, f: F) -> T {
        self.0.block_on(f)
    }

    fn spawn<T: Send + 'static, F: Future<Output = T> + Send + 'static>(
        &self,
        f: F,
    ) -> Task<KitTask<T>> {
        KitTask(self.0.spawn(f)).into()
    }

    fn spawn_blocking<T: Send + 'static, F: FnOnce() -> T + Send + 'static>(
        &self,
        f: F,
    ) -> Task<KitTask<T>> {
        KitTask(self.0.spawn_blocking(f)).into()
    }
}

impl Reactor for Kit {
    type TcpStream = Io;
    type Sleep = tokio::time::Sleep;

    fn register<H: Send + 'static>(
        &self,
        _socket: H,
    ) -> io::Result<impl AsyncRead + AsyncWrite + Send + Unpin + 'static> {
        Err::<Io, _>(no_dialling())
    }

    fn sleep(&self, dur: Duration) -> tokio::time::Sleep {
        let _entered = self.0.enter();
        tokio::time::sleep(dur)
    }

    fn interval(&self, dur: Duration) -> impl Stream<Item = Instant> + Send + 'static {
        let _entered = self.0.enter();
        let ticks = tokio::time::interval(dur);
        futures_util::stream::unfold(ticks, |mut ticks| async move {
            let at = ticks.tick().await.into_std();
            Some((at, ticks))
        })
    }

    fn tcp_connect_addr(
        &self,
        _addr: SocketAddr,
    ) -> impl Future<Output = io::Result<Io>> + Send + 'static {
        std::future::ready(Err(no_dialling()))
    }
}

/// The opened stream, polled inside tokio's context.
pub struct Io {
    handle: Handle,
    stream: net_route::BoxStream,
}

impl AsyncRead for Io {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut [u8],
    ) -> Poll<io::Result<usize>> {
        let me = self.get_mut();
        let _entered = me.handle.enter();
        let mut buf = ReadBuf::new(buf);
        match Pin::new(&mut me.stream).poll_read(cx, &mut buf) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(read) => Poll::Ready(read.map(|()| buf.filled().len())),
        }
    }
}

impl AsyncWrite for Io {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let me = self.get_mut();
        let _entered = me.handle.enter();
        Pin::new(&mut me.stream).poll_write(cx, buf)
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let me = self.get_mut();
        let _entered = me.handle.enter();
        Pin::new(&mut me.stream).poll_flush(cx)
    }

    fn poll_close(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let me = self.get_mut();
        let _entered = me.handle.enter();
        Pin::new(&mut me.stream).poll_shutdown(cx)
    }
}
