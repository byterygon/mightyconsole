//! The per-row byte limit (DOC-33 OQ 37) against a scripted server: a row over the limit is
//! refused with SQLSTATE 54000 naming the limit, the rest of its result is skipped, and the
//! connection runs the next statement. The same for a catalogue listing over its total limit.

use std::collections::VecDeque;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use db_driver::{
    Connection, ConnectionBroker, DbError, DbFuture, Driver, ExecuteOptions, NextItem, OperationId,
    Transport,
};
use db_driver_postgres::{AccessMode, PgSettings, PgTls, PostgresDriver, SettingsSource};
use tokio::sync::Notify;

const LIMIT: usize = 1 << 20;

fn msg(tag: u8, body: &[u8]) -> Vec<u8> {
    let mut m = vec![tag];
    m.extend_from_slice(&(body.len() as i32 + 4).to_be_bytes());
    m.extend_from_slice(body);
    m
}

fn data_row(value: &[u8]) -> Vec<u8> {
    let mut body = 1i16.to_be_bytes().to_vec();
    body.extend_from_slice(&(value.len() as i32).to_be_bytes());
    body.extend_from_slice(value);
    msg(b'D', &body)
}

/// `n` text columns named `v`.
fn row_description(n: i16) -> Vec<u8> {
    let mut body = n.to_be_bytes().to_vec();
    for _ in 0..n {
        body.extend_from_slice(b"v\0");
        body.extend_from_slice(&0i32.to_be_bytes()); // table
        body.extend_from_slice(&0i16.to_be_bytes()); // attribute
        body.extend_from_slice(&25i32.to_be_bytes()); // text
        body.extend_from_slice(&(-1i16).to_be_bytes());
        body.extend_from_slice(&(-1i32).to_be_bytes());
        body.extend_from_slice(&0i16.to_be_bytes());
    }
    msg(b'T', &body)
}

/// A notice (`N`) or error (`E`) with this primary message.
fn diagnostic(tag: u8, message: &str) -> Vec<u8> {
    let severity = if tag == b'E' { "ERROR" } else { "NOTICE" };
    let code = if tag == b'E' { "P0001" } else { "00000" };
    let mut body = Vec::new();
    for (field, value) in [
        (b'S', severity),
        (b'V', severity),
        (b'C', code),
        (b'M', message),
    ] {
        body.push(field);
        body.extend_from_slice(value.as_bytes());
        body.push(0);
    }
    body.push(0);
    msg(tag, &body)
}

fn describe(columns: i16) -> Vec<u8> {
    [
        msg(b'1', b""),
        msg(b't', &0i16.to_be_bytes()),
        row_description(columns),
        ready(),
    ]
    .concat()
}

fn ready() -> Vec<u8> {
    msg(b'Z', b"I")
}

/// The answers to `Parse`/`Describe`/`Sync`, then to `Bind`/`Execute`/`Sync`, for these rows.
fn statement(rows: &[Vec<u8>]) -> [Vec<u8>; 2] {
    let mut run = msg(b'2', b"");
    for row in rows {
        run.extend_from_slice(row);
    }
    run.extend(msg(b'C', format!("SELECT {}\0", rows.len()).as_bytes()));
    run.extend(ready());
    [describe(1), run]
}

/// The server's side: each `Sync` the driver sends releases the next scripted answer.
struct Server {
    out: Mutex<VecDeque<u8>>,
    answers: Mutex<VecDeque<Vec<u8>>>,
    started: Mutex<bool>,
    ready: Notify,
}

struct Wire(Arc<Server>);

impl Transport for Wire {
    fn send<'a>(&'a self, bytes: &'a [u8]) -> DbFuture<'a, u32> {
        Box::pin(async move {
            let s = &self.0;
            let mut rest = bytes;
            if !std::mem::replace(&mut *s.started.lock().unwrap(), true) {
                // The startup message has no type byte: answer it with a session.
                rest = &[];
                let mut out = s.out.lock().unwrap();
                out.extend(msg(b'R', &0i32.to_be_bytes()));
                out.extend(msg(b'K', &[0, 0, 0, 7, 0, 0, 0, 9]));
                out.extend(ready());
            }
            while rest.len() >= 5 {
                let len = i32::from_be_bytes(rest[1..5].try_into().unwrap()) as usize;
                if rest[0] == b'S' {
                    let answer = s.answers.lock().unwrap().pop_front().expect("an answer");
                    s.out.lock().unwrap().extend(answer);
                }
                rest = &rest[1 + len..];
            }
            s.ready.notify_one();
            Ok(bytes.len() as u32)
        })
    }

    fn recv(&self, max_bytes: u32) -> DbFuture<'_, Vec<u8>> {
        Box::pin(async move {
            loop {
                {
                    let mut out = self.0.out.lock().unwrap();
                    if !out.is_empty() {
                        let n = out.len().min(max_bytes as usize);
                        return Ok(out.drain(..n).collect());
                    }
                }
                self.0.ready.notified().await;
            }
        })
    }

    fn start_tls<'a>(&'a self, _: &'a str) -> DbFuture<'a, ()> {
        Box::pin(async { Err(DbError::TlsFailed) })
    }
}

/// A cancel connection: takes the request, then closes.
struct Closed;

impl Transport for Closed {
    fn send<'a>(&'a self, bytes: &'a [u8]) -> DbFuture<'a, u32> {
        Box::pin(async move { Ok(bytes.len() as u32) })
    }
    fn recv(&self, _: u32) -> DbFuture<'_, Vec<u8>> {
        Box::pin(async { Ok(Vec::new()) })
    }
    fn start_tls<'a>(&'a self, _: &'a str) -> DbFuture<'a, ()> {
        Box::pin(async { Err(DbError::TlsFailed) })
    }
}

struct Broker(Arc<Server>);

impl ConnectionBroker for Broker {
    fn open<'a>(&'a self, _: &'a str, purpose: &'a str) -> DbFuture<'a, Box<dyn Transport>> {
        Box::pin(async move {
            Ok(match purpose {
                "data" => Box::new(Wire(self.0.clone())) as Box<dyn Transport>,
                _ => Box::new(Closed),
            })
        })
    }
}

struct Settings;

impl SettingsSource for Settings {
    fn settings<'a>(&'a self, _: &'a str, _: Option<&'a str>) -> DbFuture<'a, PgSettings> {
        Box::pin(async {
            Ok(PgSettings {
                user: "u".into(),
                database: "d".into(),
                password: None,
                tls: PgTls::Disabled,
                access: AccessMode::ReadWrite,
                application_name: "test".into(),
                jit: true,
                connect_timeout: Duration::from_secs(5),
                max_row_bytes: LIMIT,
            })
        })
    }
}

/// Runs `sql` to its end: the bytes of the chunks and the notices, or the error.
async fn run_with_notices(
    conn: &dyn Connection,
    id: &str,
) -> Result<(usize, Vec<String>), DbError> {
    let id = OperationId(id.into());
    let mut stream = conn
        .execute(&id, "SELECT v", ExecuteOptions::default())
        .await?;
    let mut bytes = 0;
    while let Some(item) = stream.next().await? {
        match item {
            NextItem::Chunk(c) => bytes += c.len(),
            NextItem::Finished(summary) => return Ok((bytes, summary.notices)),
        }
    }
    Err(DbError::Internal)
}

async fn run(conn: &dyn Connection, id: &str) -> Result<usize, DbError> {
    run_with_notices(conn, id).await.map(|(bytes, _)| bytes)
}

/// A connection to a server that answers with `answers`, one per `Sync`.
async fn connect(answers: Vec<Vec<u8>>) -> (Arc<Server>, Box<dyn Connection>) {
    let server = Arc::new(Server {
        out: Mutex::default(),
        answers: Mutex::new(answers.into()),
        started: Mutex::new(false),
        ready: Notify::new(),
    });
    let broker = Arc::new(Broker(server.clone()));
    let driver = PostgresDriver::new(broker.clone(), Arc::new(Settings));
    let conn = driver.connect(&*broker, "t", None).await.unwrap();
    (server, conn)
}

#[tokio::test]
async fn a_row_over_the_limit_is_refused_and_the_next_statement_runs() {
    let under = vec![b'x'; LIMIT - 64];
    let over = vec![b'y'; LIMIT];
    let answers = [
        statement(&[data_row(b"a"), data_row(&over), data_row(b"b")]),
        statement(&[data_row(&under)]),
    ]
    .concat();
    let (server, conn) = connect(answers).await;

    match run(&*conn, "op-1").await {
        Err(DbError::DatabaseError(q)) => {
            assert_eq!(q.sqlstate.as_deref(), Some("54000"));
            assert!(q.message.contains("row limit of 1 MiB"), "{}", q.message);
        }
        other => panic!("an over-limit row was taken: {other:?}"),
    }
    // The rest of the first result was read and dropped; a row just under the limit passes.
    let bytes = run(&*conn, "op-2").await.unwrap();
    assert!(bytes > under.len(), "{bytes}");
    assert!(server.answers.lock().unwrap().is_empty());
    assert!(server.out.lock().unwrap().is_empty());
}

#[tokio::test]
async fn more_columns_than_postgresql_allows_are_refused() {
    let (_, conn) = connect(vec![describe(1665)]).await;
    assert_eq!(
        run(&*conn, "op-1").await.err(),
        Some(DbError::ConnectionLost)
    );
    // A server that breaks the protocol does not get the session back.
    assert_eq!(
        run(&*conn, "op-2").await.err(),
        Some(DbError::ConnectionLost)
    );
}

#[tokio::test]
async fn notice_and_error_texts_are_clipped() {
    let long = "é".repeat(20_000);
    let mut ok = msg(b'2', b"");
    ok.extend(diagnostic(b'N', &long));
    ok.extend(msg(b'C', b"SELECT 0\0"));
    ok.extend(ready());
    let mut failed = msg(b'2', b"");
    failed.extend(diagnostic(b'E', &long));
    failed.extend(ready());
    let (_, conn) = connect(vec![describe(1), ok, describe(1), failed]).await;

    let (_, notices) = run_with_notices(&*conn, "op-1").await.unwrap();
    assert_eq!(notices.len(), 1);
    assert!(
        notices[0].len() <= 8 * 1024 + "NOTICE: ".len(),
        "{}",
        notices[0].len()
    );
    assert!(notices[0].ends_with('é'));
    match run(&*conn, "op-2").await {
        Err(DbError::DatabaseError(q)) => {
            assert!(q.message.len() <= 8 * 1024 && q.message.ends_with('é'));
        }
        other => panic!("{other:?}"),
    }
}

/// The answer to a schema listing of `rows` rows, each a name and 65,534 nulls: a quarter of a
/// MiB on the wire and six times that in memory, so the test needs no 256 MiB answer.
fn listing(rows: usize) -> Vec<u8> {
    let mut body = u16::MAX.to_be_bytes().to_vec();
    body.extend_from_slice(&1i32.to_be_bytes());
    body.push(b's');
    for _ in 1..u16::MAX {
        body.extend_from_slice(&(-1i32).to_be_bytes());
    }
    let row = msg(b'D', &body);
    let mut out = [msg(b'1', b""), msg(b'2', b"")].concat();
    for _ in 0..rows {
        out.extend_from_slice(&row);
    }
    out.extend(msg(b'C', b"SELECT 0\0"));
    out.extend(ready());
    out
}

#[tokio::test]
async fn a_catalogue_listing_over_its_total_limit_is_refused_and_the_next_one_runs() {
    let (server, conn) = connect(vec![listing(200), listing(100)]).await;
    match conn.schemas().await {
        Err(DbError::DatabaseError(q)) => {
            assert_eq!(q.sqlstate.as_deref(), Some("54000"));
            assert!(q.message.contains("limit of 256 MiB"), "{}", q.message);
        }
        other => panic!(
            "an over-limit listing was kept: {:?}",
            other.map(|r| r.len())
        ),
    }
    // A listing under the limit passes, on the same session.
    assert_eq!(conn.schemas().await.unwrap(), vec!["s"; 100]);
    assert!(server.answers.lock().unwrap().is_empty());
    assert!(server.out.lock().unwrap().is_empty());
}
