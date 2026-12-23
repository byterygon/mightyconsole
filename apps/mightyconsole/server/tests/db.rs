//! The `db` tool (DOC-33, TSK-315): `db.connect` and `db.test` along a connection's line, the
//! access mode a caller's roles give, and the driver's adapters against a throwaway PostgreSQL.
//!
//! The PostgreSQL cases start a cluster from `initdb`/`postgres` (on `PATH`, in
//! `BYTERYGON_PG_BIN` or under `/usr/lib/postgresql/*/bin`) on 127.0.0.1 with TLS from a test CA,
//! trust for `postgres` and SCRAM for the rest, as `db-driver-postgres`'s tests do. Without the
//! binaries (or as root) they are skipped, unless `BYTERYGON_REQUIRE_POSTGRES` is set (CI).
//! `BYTERYGON_PG_EXTERNAL=<dir>` uses a running server instead: its port in `<dir>/port`, the CA
//! of its certificate (for [`SERVER_NAME`]) in `<dir>/ca.pem`, with the same `pg_hba` rules.

use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant};

use crate::support::*;
use arrow_array::RecordBatch;
use db_driver::{Connection, DbError, ExecuteOptions, NextItem, OperationId};
use db_driver_postgres::AccessMode;
use mightyconsole_server::StartOptions;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::db::{open, profile::ConnectDbProfile};
use parquet::arrow::arrow_reader::ParquetRecordBatchReaderBuilder;
use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, Issuer, KeyPair};
use security_types::TargetRef;
use serde_json::{Value, json};

/// The name in the server's certificate.
const SERVER_NAME: &str = "db.test";

/// The login the tests connect with: it may write in `public`.
pub(crate) const APP: (&str, &str) = ("app", "db-test-6b1f");

pub(crate) struct Cluster {
    pub port: u16,
    pub ca_pem: String,
}

/// The cluster of this test process, started and set up on first use; `None` to skip.
pub(crate) fn cluster() -> Option<&'static Cluster> {
    static CLUSTER: OnceLock<Option<Cluster>> = OnceLock::new();
    CLUSTER
        .get_or_init(|| {
            let started = std::thread::spawn(|| start_cluster().and_then(set_up))
                .join()
                .unwrap();
            match started {
                Ok(c) => Some(c),
                Err(why) if std::env::var_os("BYTERYGON_REQUIRE_POSTGRES").is_some() => {
                    panic!("PostgreSQL is required but unavailable: {why}")
                }
                Err(why) => {
                    eprintln!("skipping the db tool's PostgreSQL tests: {why}");
                    None
                }
            }
        })
        .as_ref()
}

fn bin_dir() -> Option<PathBuf> {
    let has = |d: &Path| d.join("initdb").is_file() && d.join("postgres").is_file();
    if let Some(dir) = std::env::var_os("BYTERYGON_PG_BIN") {
        return Some(dir.into());
    }
    if let Some(path) = std::env::var_os("PATH")
        && let Some(dir) = std::env::split_paths(&path).find(|d| has(d))
    {
        return Some(dir);
    }
    let mut found: Vec<(u32, PathBuf)> = std::fs::read_dir("/usr/lib/postgresql")
        .ok()?
        .filter_map(|e| {
            let e = e.ok()?;
            let version = e.file_name().to_str()?.parse().ok()?;
            let dir = e.path().join("bin");
            has(&dir).then_some((version, dir))
        })
        .collect();
    found.sort();
    found.pop().map(|(_, dir)| dir)
}

fn start_cluster() -> Result<Cluster, String> {
    if let Some(dir) = std::env::var_os("BYTERYGON_PG_EXTERNAL") {
        let dir = PathBuf::from(dir);
        let read = |name: &str| {
            std::fs::read_to_string(dir.join(name)).map_err(|e| format!("{name}: {e}"))
        };
        let port = read("port")?
            .trim()
            .parse()
            .map_err(|e| format!("port: {e}"))?;
        return Ok(Cluster {
            port,
            ca_pem: read("ca.pem")?,
        });
    }
    let bin = bin_dir().ok_or("no initdb/postgres binaries found")?;
    let uid = Command::new("id")
        .arg("-u")
        .output()
        .map_err(|e| e.to_string())?;
    if String::from_utf8_lossy(&uid.stdout).trim() == "0" {
        return Err("initdb refuses to run as root".into());
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .subsec_nanos();
    let data = std::env::temp_dir().join(format!("mc-db-pg-{}-{nanos}", std::process::id()));
    let out = Command::new(bin.join("initdb"))
        .arg("-D")
        .arg(&data)
        .args([
            "-U",
            "postgres",
            "--auth=trust",
            "--no-sync",
            "-E",
            "UTF8",
            "--locale=C",
        ])
        .output()
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!(
            "initdb failed: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    let ca_key = KeyPair::generate().unwrap();
    let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
    ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    ca_params
        .distinguished_name
        .push(DnType::CommonName, "Mightyconsole db test CA");
    let ca = ca_params.self_signed(&ca_key).unwrap();
    let ca_pem = ca.pem();
    let issuer = Issuer::new(ca_params, ca_key);
    let key = KeyPair::generate().unwrap();
    let cert = CertificateParams::new(vec![SERVER_NAME.to_owned()])
        .unwrap()
        .signed_by(&key, &issuer)
        .unwrap();
    std::fs::write(data.join("server.crt"), cert.pem()).unwrap();
    std::fs::write(data.join("server.key"), key.serialize_pem()).unwrap();
    use std::os::unix::fs::PermissionsExt;
    std::fs::set_permissions(
        data.join("server.key"),
        std::fs::Permissions::from_mode(0o600),
    )
    .unwrap();
    let port = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let conf = format!(
        "listen_addresses = '127.0.0.1'\nport = {port}\nunix_socket_directories = ''\n\
         ssl = on\nssl_cert_file = 'server.crt'\nssl_key_file = 'server.key'\n\
         fsync = off\nsynchronous_commit = off\nfull_page_writes = off\n"
    );
    let mut existing = std::fs::read_to_string(data.join("postgresql.conf")).unwrap();
    existing.push_str(&conf);
    std::fs::write(data.join("postgresql.conf"), existing).unwrap();
    std::fs::write(
        data.join("pg_hba.conf"),
        "host all postgres 127.0.0.1/32 trust\nhost all all 127.0.0.1/32 scram-sha-256\n",
    )
    .unwrap();
    // The watchdog stops the server and deletes its files once this test process is gone.
    Command::new("sh")
        .arg("-c")
        .arg(
            r#""$1/postgres" -D "$2" >"$2.log" 2>&1 & pg=$!
               while kill -0 "$3" 2>/dev/null && kill -0 "$pg" 2>/dev/null; do sleep 0.2; done
               kill -INT "$pg" 2>/dev/null; wait "$pg"; rm -rf "$2" "$2.log""#,
        )
        .arg("sh")
        .arg(&bin)
        .arg(&data)
        .arg(std::process::id().to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let deadline = Instant::now() + Duration::from_secs(60);
    while std::net::TcpStream::connect(("127.0.0.1", port)).is_err() {
        if Instant::now() > deadline {
            return Err("server not ready".into());
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(Cluster { port, ca_pem })
}

/// The `app` login and a table it may write, made through the tool's own adapters as
/// `postgres` (trusted on loopback). An external server may have them already.
fn set_up(cluster: Cluster) -> Result<Cluster, String> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    runtime.block_on(async {
        let deadline = Instant::now() + Duration::from_secs(60);
        let conn = loop {
            match open(
                profile(&cluster, ("postgres", ""), false),
                &target(),
                Via::Direct,
                AccessMode::ReadWrite,
            )
            .await
            {
                Ok(conn) => break conn,
                Err(e) if Instant::now() > deadline => return Err(format!("not ready: {e:?}")),
                Err(_) => tokio::time::sleep(Duration::from_millis(100)).await,
            }
        };
        for sql in [
            format!("CREATE ROLE {} LOGIN PASSWORD '{}'", APP.0, APP.1),
            "CREATE TABLE public.items (id int PRIMARY KEY, name text)".to_owned(),
            format!("GRANT ALL ON public.items TO {}", APP.0),
            // The export test's own table: no other test touches it.
            "CREATE TABLE public.big_export (id int, v text)".to_owned(),
            format!("GRANT ALL ON public.big_export TO {}", APP.0),
            // The row-limit test's one row: its value alone is the driver's whole row limit.
            "CREATE TABLE public.wide_row (v text)".to_owned(),
            format!("GRANT SELECT ON public.wide_row TO {}", APP.0),
            format!(
                "INSERT INTO public.wide_row SELECT repeat('x', {}) \
                 WHERE NOT EXISTS (SELECT 1 FROM public.wide_row)",
                db_driver_postgres::DEFAULT_MAX_ROW_BYTES
            ),
        ] {
            match run(&*conn, &sql).await {
                // 42710 duplicate_object, 42P07 duplicate_table: an external server set up before.
                Err(DbError::DatabaseError(q) | DbError::InvalidQuery(q))
                    if matches!(q.sqlstate.as_deref(), Some("42710" | "42P07")) => {}
                Err(e) => return Err(format!("{sql}: {e:?}")),
                Ok(_) => {}
            }
        }
        Ok(())
    })?;
    Ok(cluster)
}

pub(crate) fn target() -> TargetRef {
    TargetRef::new("profile", "P1")
}

/// A connect profile for `login` on the cluster, with TLS against its CA when `tls`.
pub(crate) fn profile(cluster: &Cluster, login: (&str, &str), tls: bool) -> ConnectDbProfile {
    serde_json::from_value(json!({
        "name": "pg",
        "engine": "postgresql",
        "host": "127.0.0.1",
        "port": cluster.port,
        "database": "postgres",
        "user": login.0,
        "password": if login.1.is_empty() { Value::Null } else { json!(login.1) },
        "tls": { "enabled": tls, "caPem": cluster.ca_pem, "serverName": SERVER_NAME },
        "applicationName": "Mightyconsole",
    }))
    .unwrap()
}

/// Runs one statement to its end: the rows it changed.
pub(crate) async fn run(conn: &dyn Connection, sql: &str) -> Result<Option<u64>, DbError> {
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let id = OperationId(format!(
        "op-{}",
        NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
    ));
    let mut stream = conn.execute(&id, sql, ExecuteOptions::default()).await?;
    while let Some(item) = stream.next().await? {
        if let NextItem::Finished(summary) = item {
            return Ok(summary.rows_affected);
        }
    }
    Err(DbError::Internal)
}

#[tokio::test]
async fn a_read_only_session_refuses_a_write_and_a_writer_s_session_writes() {
    let Some(c) = cluster() else { return };
    for tls in [false, true] {
        let reader = open(
            profile(c, APP, tls),
            &target(),
            Via::Direct,
            AccessMode::ReadOnly,
        )
        .await
        .unwrap();
        match run(&*reader, "INSERT INTO public.items VALUES (1, 'x')").await {
            // read_only_sql_transaction
            Err(DbError::DatabaseError(q)) => assert_eq!(q.sqlstate.as_deref(), Some("25006")),
            other => panic!("a read-only session wrote: {other:?}"),
        }
        run(&*reader, "SELECT count(*) FROM public.items")
            .await
            .unwrap();
        let writer = open(
            profile(c, APP, tls),
            &target(),
            Via::Direct,
            AccessMode::ReadWrite,
        )
        .await
        .unwrap();
        let id = if tls { 3 } else { 2 };
        assert_eq!(
            run(
                &*writer,
                &format!("INSERT INTO public.items VALUES ({id}, 'y')")
            )
            .await
            .unwrap(),
            Some(1)
        );
    }
}

#[tokio::test]
async fn tls_is_checked_against_the_profile_and_a_wrong_password_is_auth() {
    let Some(c) = cluster() else { return };
    let mut wrong_name = profile(c, APP, true);
    wrong_name.tls.as_mut().unwrap().server_name = Some("other.test".into());
    let e = open(wrong_name, &target(), Via::Direct, AccessMode::ReadOnly)
        .await
        .err()
        .unwrap();
    assert_eq!(
        e.kind,
        mightyconsole_server::core::ToolErrorKind::Tls,
        "{e:?}"
    );
    let mut system_trust = profile(c, APP, true);
    system_trust.tls.as_mut().unwrap().ca_pem = None;
    let e = open(system_trust, &target(), Via::Direct, AccessMode::ReadOnly)
        .await
        .err()
        .unwrap();
    assert_eq!(
        e.kind,
        mightyconsole_server::core::ToolErrorKind::Tls,
        "{e:?}"
    );
    let e = open(
        profile(c, (APP.0, "wrong"), true),
        &target(),
        Via::Direct,
        AccessMode::ReadOnly,
    )
    .await
    .err()
    .unwrap();
    assert_eq!(
        e.kind,
        mightyconsole_server::core::ToolErrorKind::Auth,
        "{e:?}"
    );
    assert!(!e.message.contains("wrong"), "{e:?}");
}

pub(crate) fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

/// The fields of a stored profile on the cluster.
pub(crate) fn fields(c: &Cluster, tls: bool) -> Value {
    json!({ "engine": "postgresql", "host": "127.0.0.1", "port": c.port, "database": "postgres",
            "user": APP.0, "tls": { "enabled": tls, "caPem": c.ca_pem, "serverName": SERVER_NAME } })
}

/// The answer of call `id`: its result, or its error's details.
pub(crate) async fn answer(tab: &mut Tab, id: u32) -> Value {
    let frame = tab.frame(id).await;
    let v: Value = serde_json::from_slice(&frame.payload).unwrap();
    match v.get("details") {
        Some(details) if v.get("code").is_some() => details.clone(),
        _ => v,
    }
}

/// `db.connect` of `profile` as `user`: the answer.
async fn connect_as(t: &TestServer, user: &str, profile: &str) -> Value {
    let mut tab = t.tab(&t.browser_as(user, &[]).await).await;
    tab.call(1, "db.connect", json!({ "profileId": profile }))
        .await;
    answer(&mut tab, 1).await
}

#[tokio::test]
async fn a_viewer_s_connection_is_read_only_and_an_operator_s_is_not() {
    let Some(c) = cluster() else { return };
    let t = start_with(None, StartOptions::default()).await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": "shop", "owner": { "kind": "shared" },
                "fields": fields(c, true), "secrets": { "password": APP.1 } }),
    )
    .await;
    let shared = a.result(1).await["id"].as_str().unwrap().to_owned();
    let mut users = Vec::new();
    for (n, (name, role)) in [("vera", "viewer"), ("otto", "operator"), ("mel", "member")]
        .into_iter()
        .enumerate()
    {
        let id = n as u32 + 2;
        a.call(
            id,
            "admin.users.create",
            json!({ "username": name, "roles": [{ "role": role }] }),
        )
        .await;
        users.push(a.result(id).await["userId"].as_str().unwrap().to_owned());
    }
    let vera = connect_as(&t, &users[0], &shared).await;
    assert_eq!(
        (&vera["readOnly"], &vera["unencrypted"]),
        (&json!(true), &json!(false)),
        "{vera}"
    );
    let otto = connect_as(&t, &users[1], &shared).await;
    assert_eq!(otto["readOnly"], json!(false), "{otto}");
    // A member holds no db.read on a shared connection.
    let mel = connect_as(&t, &users[2], &shared).await;
    assert!(mel.get("connId").is_none(), "{mel}");

    // The owner of a personal connection holds all three on it; Test connection is read only and
    // keeps nothing.
    let mut me = t.tab(&t.browser().await).await;
    let mine = me
        .store_profile("db", "mine", fields(c, false), json!({ "password": APP.1 }))
        .await;
    me.call(1, "db.connect", json!({ "profileId": mine })).await;
    let out = answer(&mut me, 1).await;
    assert_eq!(
        (&out["readOnly"], &out["unencrypted"]),
        (&json!(false), &json!(true)),
        "{out}"
    );
    me.call(2, "db.disconnect", json!({ "connId": out["connId"] }))
        .await;
    me.result(2).await;
    me.call(
        3,
        "db.test",
        json!({ "draft": { "name": "d", "fields": fields(c, true), "secrets": { "password": "wrong" } } }),
    )
    .await;
    assert_eq!(answer(&mut me, 3).await["kind"], "Auth");
    me.call(
        4,
        "db.test",
        json!({ "draft": { "name": "d", "fields": fields(c, true), "secrets": { "password": APP.1 } } }),
    )
    .await;
    me.result(4).await;
}

#[tokio::test]
async fn a_refused_line_is_refused_before_anything_is_sent_and_names_its_hop() {
    let t = start_with(None, StartOptions::default()).await;
    let mut tab = t.tab(&t.browser().await).await;
    let target = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = target.local_addr().unwrap().port();
    let db = json!({ "engine": "postgresql", "host": "127.0.0.1", "port": port,
                     "database": "d", "user": "u" });

    // Reached from nothing: never Direct.
    tab.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": "nowhere", "owner": { "kind": "personal" }, "fields": db,
                "secrets": { "password": "p" }, "line": { "from": null, "method": "tcp" } }),
    )
    .await;
    let nowhere = tab.result(1).await["id"].clone();
    tab.call(2, "db.connect", json!({ "profileId": nowhere }))
        .await;
    let e = answer(&mut tab, 2).await;
    assert!(
        e["message"]
            .as_str()
            .unwrap_or_default()
            .contains("eached from nothing"),
        "{e}"
    );

    // Through a proxy nothing listens on: the error names the proxy's hop.
    let closed = closed_port();
    tab.call(
        3,
        "proxies.create",
        json!({ "name": "gone", "owner": { "kind": "personal" },
                "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": closed.addr.port(), "tls": false },
                "line": { "from": { "kind": "server" }, "method": "tcp" } }),
    )
    .await;
    let proxy = tab.result(3).await["id"].clone();
    tab.call(
        4,
        "profiles.create",
        json!({ "tool": "db", "name": "behind", "owner": { "kind": "personal" }, "fields": db,
                "secrets": { "password": "p" },
                "line": { "from": { "kind": "proxy", "id": proxy }, "method": "connect" } }),
    )
    .await;
    let behind = tab.result(4).await["id"].clone();
    tab.call(5, "db.connect", json!({ "profileId": behind }))
        .await;
    let e = answer(&mut tab, 5).await;
    assert_eq!(e["hop"]["index"], 0, "{e}");
    assert_eq!(e["hop"]["kind"], "httpConnect", "{e}");
    assert!(
        e["message"].as_str().unwrap_or_default().contains("hop 1"),
        "{e}"
    );

    // Neither reached the database.
    assert!(
        tokio::time::timeout(Duration::from_millis(50), target.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn a_record_is_checked_when_it_is_saved() {
    let t = start_with(None, StartOptions::default()).await;
    let mut tab = t.tab(&t.browser().await).await;
    tab.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": "x", "owner": { "kind": "personal" },
                "fields": { "engine": "mysql", "host": "h", "database": "d", "user": "u" } }),
    )
    .await;
    assert_eq!(answer(&mut tab, 1).await["field"], "fields.engine");
    tab.call(
        2,
        "profiles.create",
        json!({ "tool": "db", "name": "x", "owner": { "kind": "personal" },
                "fields": { "engine": "postgresql", "host": "h", "user": "u", "password": "p" } }),
    )
    .await;
    // The password is a secret, never a field.
    assert_eq!(answer(&mut tab, 2).await["field"], "fields.password");
}

#[tokio::test]
async fn connect_and_test_are_audited_with_the_profile_and_never_the_password() {
    let log = std::sync::Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(
                std::sync::Arc::clone(&log) as std::sync::Arc<dyn security_types::AuditSink>
            ),
            ..StartOptions::default()
        },
    )
    .await;
    let mut tab = t.tab(&t.browser().await).await;
    // Nothing listens there: both calls fail, and are recorded all the same.
    let closed = closed_port();
    let db = json!({ "engine": "postgresql", "host": "127.0.0.1", "port": closed.addr.port(),
                     "database": "d", "user": "u" });
    let profile = tab
        .store_profile(
            "db",
            "audited",
            db.clone(),
            json!({ "password": "audit-pw-91c3" }),
        )
        .await;
    tab.call(1, "db.connect", json!({ "profileId": profile }))
        .await;
    assert_eq!(answer(&mut tab, 1).await["kind"], "Connect");
    tab.call(
        2,
        "db.test",
        json!({ "draft": { "name": "d", "fields": db, "secrets": { "password": "audit-pw-77ab" } } }),
    )
    .await;
    assert_eq!(answer(&mut tab, 2).await["kind"], "Connect");
    completions_written(|| Some(log.entries())).await;
    let entries = log.entries();
    // The profile is the admission's target, as for every tool; the tool is in the detail.
    let entry = |action: &str| {
        entries
            .iter()
            .rfind(|e| e.action.name == action && e.outcome == security_types::Outcome::Started)
            .unwrap_or_else(|| panic!("no {action}"))
    };
    let tool = |e: &security_types::AuditEntry| {
        e.detail
            .as_ref()
            .is_some_and(|d| d.iter().any(|(k, v)| k == "tool" && v == "db"))
    };
    let connect = entry("db.connect");
    assert_eq!(
        connect.target,
        Some(TargetRef::new("profile", profile.as_str())),
        "{connect:?}"
    );
    assert!(tool(connect), "{connect:?}");
    assert!(tool(entry("db.test")));
    let text = format!("{entries:?}");
    assert!(
        !text.contains("audit-pw"),
        "a password reached the audit log"
    );
}

/// What stream call `id` answered: its chunks and summary, or its error's code and details. One
/// credit goes back per chunk.
pub(crate) async fn stream(
    tab: &mut Tab,
    id: u32,
) -> Result<(Vec<Vec<u8>>, Value), (ambidex::Code, Value)> {
    let mut chunks = Vec::new();
    loop {
        let frame = tab.frame(id).await;
        match frame.kind {
            ambidex::Kind::Chunk => {
                chunks.push(frame.payload);
                tab.credit(id, 1).await;
            }
            ambidex::Kind::StreamEnd => {
                return Ok((chunks, serde_json::from_slice(&frame.payload).unwrap()));
            }
            ambidex::Kind::Error => {
                let e: ambidex::ErrorPayload = serde_json::from_slice(&frame.payload).unwrap();
                return Err((e.code, e.details.unwrap_or_default()));
            }
            other => panic!("{other:?}"),
        }
    }
}

/// The first cell of the Arrow IPC stream in `chunks`, as text.
pub(crate) fn first_text(chunks: &[Vec<u8>]) -> String {
    use arrow_array::Array as _;
    use arrow_array::cast::AsArray as _;
    let reader =
        arrow_ipc::reader::StreamReader::try_new(std::io::Cursor::new(chunks.concat()), None)
            .unwrap();
    for batch in reader {
        let batch = batch.unwrap();
        let column = batch.column(0);
        if column.is_empty() {
            continue;
        }
        return match column.as_string_opt::<i32>() {
            Some(s) => s.value(0).to_owned(),
            None => column.as_string::<i64>().value(0).to_owned(),
        };
    }
    panic!("no rows")
}

/// A query tab's session on a new connection to `profile`: (connId, sessionId, readOnly).
pub(crate) async fn session_on(tab: &mut Tab, profile: &str) -> (Value, Value, Value) {
    tab.call(90, "db.connect", json!({ "profileId": profile }))
        .await;
    let conn = tab.result(90).await["connId"].clone();
    tab.call(91, "db.sessions.open", json!({ "connId": conn }))
        .await;
    let out = tab.result(91).await;
    (conn, out["sessionId"].clone(), out["readOnly"].clone())
}

pub(crate) fn query(conn: &Value, session: &Value, sql: &str) -> Value {
    json!({ "connId": conn, "sessionId": session, "sql": sql })
}

#[tokio::test]
async fn statements_run_by_their_risk_in_the_caller_s_access_mode_and_are_audited() {
    use ambidex::Code;
    let Some(c) = cluster() else { return };
    let log = std::sync::Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(
                std::sync::Arc::clone(&log) as std::sync::Arc<dyn security_types::AuditSink>
            ),
            ..StartOptions::default()
        },
    )
    .await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    // A name longer than a confirmation's short form: it is typed whole.
    let name = "shop primary database, eu-central (rw)";
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": name, "owner": { "kind": "shared" },
                "fields": fields(c, true), "secrets": { "password": APP.1 } }),
    )
    .await;
    let shared = a.result(1).await["id"].as_str().unwrap().to_owned();
    let mut users = Vec::new();
    for (n, (user, role)) in [("vic", "viewer"), ("oona", "operator")]
        .into_iter()
        .enumerate()
    {
        let id = n as u32 + 2;
        a.call(
            id,
            "admin.users.create",
            json!({ "username": user, "roles": [{ "role": role }] }),
        )
        .await;
        users.push(a.result(id).await["userId"].as_str().unwrap().to_owned());
    }

    // A viewer: a READ ONLY session; a write is refused by its permission, and a call the
    // classifier cannot see into needs db.query.write.
    let mut v = t.tab(&t.browser_as(&users[0], &[]).await).await;
    let (vc, vs, read_only) = session_on(&mut v, &shared).await;
    assert_eq!(read_only, json!(true));
    v.call(
        1,
        "db.query.read",
        query(&vc, &vs, "SHOW transaction_read_only"),
    )
    .await;
    let (chunks, summary) = stream(&mut v, 1).await.unwrap();
    assert_eq!(first_text(&chunks), "on");
    assert_eq!(summary["risk"], "Read");
    v.call(2, "db.query.read", query(&vc, &vs, "SELECT purge_items()"))
        .await;
    let (code, details) = stream(&mut v, 2).await.unwrap_err();
    assert_eq!(code, Code::InvalidArgument);
    assert_eq!(
        (&details["kind"], &details["procedure"]),
        (&json!("NeedsProcedure"), &json!("db.query.write")),
        "{details}"
    );
    v.call(
        3,
        "db.query.write",
        query(&vc, &vs, "INSERT INTO public.items VALUES (50, 'v')"),
    )
    .await;
    assert_eq!(
        stream(&mut v, 3).await.unwrap_err().0,
        Code::PermissionDenied
    );
    v.call(4, "db.query.read", query(&vc, &vs, "select 1; select 2"))
        .await;
    assert_eq!(
        stream(&mut v, 4).await.unwrap_err().1["kind"],
        "OneStatement"
    );

    // An operator: read-write; a DROP needs db.query.destroy.
    let mut o = t.tab(&t.browser_as(&users[1], &[]).await).await;
    let (oc, os, read_only) = session_on(&mut o, &shared).await;
    assert_eq!(read_only, json!(false));
    o.call(
        1,
        "db.query.write",
        query(&oc, &os, "DROP TABLE public.items"),
    )
    .await;
    let (code, details) = stream(&mut o, 1).await.unwrap_err();
    assert_eq!(code, Code::InvalidArgument);
    assert_eq!(details["procedure"], "db.query.destroy", "{details}");
    let insert = "INSERT INTO public.items VALUES (51, 'o'), (52, 'o')";
    o.call(2, "db.query.write", query(&oc, &os, insert)).await;
    let (_, summary) = stream(&mut o, 2).await.unwrap();
    assert_eq!(
        (&summary["rowsAffected"], &summary["statementKind"]),
        (&json!(2), &json!("INSERT"))
    );
    // A session that turns standard_conforming_strings off runs nothing more.
    o.call(
        3,
        "db.query.write",
        query(&oc, &os, "SET standard_conforming_strings = off"),
    )
    .await;
    stream(&mut o, 3).await.unwrap();
    o.call(4, "db.query.write", query(&oc, &os, "SELECT 1"))
        .await;
    let (code, details) = stream(&mut o, 4).await.unwrap_err();
    assert_eq!(
        (code, &details["kind"]),
        (Code::FailedPrecondition, &json!("StandardStringsOff"))
    );

    // The administrator: a Destructive statement needs the connection's whole name typed, and
    // that name must be the connection's.
    let (ac, asn, _) = session_on(&mut a, &shared).await;
    let delete = "DELETE FROM public.items";
    a.call(
        10,
        "db.query.destroy",
        json!({ "connId": ac, "sessionId": asn, "sql": delete, "connectionName": name }),
    )
    .await;
    assert_eq!(
        stream(&mut a, 10).await.unwrap_err().0,
        Code::ApprovalRequired
    );
    a.confirmed(
        11,
        "db.query.destroy",
        json!({ "connId": ac, "sessionId": asn, "sql": delete, "connectionName": "shop" }),
    )
    .await;
    assert_eq!(
        stream(&mut a, 11).await.unwrap_err().1["kind"],
        "WrongConnectionName"
    );
    a.confirmed(
        12,
        "db.query.destroy",
        json!({ "connId": ac, "sessionId": asn, "sql": delete, "connectionName": name }),
    )
    .await;
    let (_, summary) = stream(&mut a, 12).await.unwrap();
    assert!(summary["rowsAffected"].as_u64().unwrap() >= 2, "{summary}");
    assert_eq!(summary["risk"], "Destructive");

    // A result larger than a chunk is cut by bytes, and every row arrives.
    let wide = "SELECT repeat('x', 1000000) FROM generate_series(1, 10)";
    a.call(13, "db.query.write", query(&ac, &asn, wide)).await;
    let (chunks, summary) = stream(&mut a, 13).await.unwrap();
    assert_eq!(summary["rowsReturned"], 10);
    let limit = mightyconsole_server::tools::db::query::CHUNK_BYTES;
    assert!(
        chunks.iter().all(|c| c.len() <= limit),
        "a chunk over {limit} bytes"
    );
    assert!(chunks.len() > 3, "{} chunks", chunks.len());
    // Cancel reaches the database: the session runs the next statement at once.
    a.call(
        14,
        "db.query.write",
        query(&ac, &asn, "SELECT pg_sleep(30)"),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    a.cancel(14).await;
    assert_eq!(stream(&mut a, 14).await.unwrap_err().0, Code::Cancelled);
    let started = Instant::now();
    a.call(15, "db.query.read", query(&ac, &asn, "SELECT 1"))
        .await;
    tokio::time::timeout(Duration::from_secs(10), stream(&mut a, 15))
        .await
        .expect("the session is free again")
        .unwrap();
    assert!(started.elapsed() < Duration::from_secs(10));

    completions_written(|| Some(log.entries())).await;
    let entries = log.entries();
    let detail = |e: &security_types::AuditEntry, key: &str| {
        e.detail
            .as_ref()
            .and_then(|d| d.iter().find(|(k, _)| *k == key).map(|(_, v)| v.to_owned()))
    };
    let done = |action: &str| {
        entries
            .iter()
            .filter(|e| e.action.name == action && e.is_completion())
            .collect::<Vec<_>>()
    };
    let insert_entry = done("db.query.write")
        .into_iter()
        .find(|e| detail(e, "kind").as_deref() == Some("INSERT"))
        .expect("the INSERT's completion");
    assert_eq!(
        detail(insert_entry, "sql_sha256"),
        Some(mightyconsole_server::tools::db::query::sql_sha256(insert))
    );
    assert_eq!(detail(insert_entry, "rows").as_deref(), Some("2"));
    // The profile is the admission's target, as for every tool.
    let admission = entries
        .iter()
        .find(|e| {
            e.correlation_id == insert_entry.correlation_id
                && e.outcome == security_types::Outcome::Started
        })
        .expect("the INSERT's admission");
    assert_eq!(
        admission.target,
        Some(TargetRef::new("profile", shared.as_str()))
    );
    let destroyed = done("db.query.destroy")
        .into_iter()
        .find(|e| e.outcome == security_types::Outcome::Success)
        .expect("the DELETE's completion");
    assert_eq!(detail(destroyed, "kind").as_deref(), Some("DELETE"));
    assert!(destroyed.approval_id.is_some(), "{destroyed:?}");
    // The viewer's refused write: one entry, with its reason.
    let refused: Vec<_> = entries
        .iter()
        .filter(|e| {
            e.action.name == "db.query.write" && e.decision != security_types::AuditDecision::Allow
        })
        .collect();
    assert_eq!(refused.len(), 1, "{refused:?}");
    assert_eq!(
        detail(refused[0], "reason").as_deref(),
        Some("missing_permission")
    );
    // A read is not recorded, but each refusal by the handler is: one entry with its reason
    // (DOC-33 Open question 34).
    let reasons = |action: &str| {
        let mut r: Vec<String> = entries
            .iter()
            .filter(|e| e.action.name == action)
            .filter_map(|e| detail(e, "reason"))
            .collect();
        r.sort();
        r
    };
    let reads: Vec<_> = entries
        .iter()
        .filter(|e| e.action.name == "db.query.read")
        .collect();
    assert_eq!(reads.len(), 2, "{reads:?}");
    assert_eq!(
        reasons("db.query.read"),
        ["needs_procedure", "one_statement"]
    );
    assert!(
        reasons("db.query.write")
            .iter()
            .any(|r| r == "standard_conforming_strings_off")
    );
    assert!(
        reasons("db.query.write")
            .iter()
            .any(|r| r == "needs_procedure")
    );
    assert!(
        reasons("db.query.destroy")
            .iter()
            .any(|r| r == "wrong_confirmation_name")
    );
    // Opening a session is recorded with its access mode (Open question 33).
    let mut modes: Vec<String> = done("db.sessions.open")
        .into_iter()
        .filter_map(|e| detail(e, "access"))
        .collect();
    modes.sort();
    assert_eq!(
        modes,
        ["read_only", "read_write", "read_write"],
        "{modes:?}"
    );
    // No entry holds SQL text.
    let text = format!("{entries:?}");
    for sql in [
        "public.items",
        "transaction_read_only",
        "standard_conforming_strings = off",
        "purge_items",
    ] {
        assert!(!text.contains(sql), "{sql} reached the audit log");
    }

    // A database error names its table and constraint; the server's detail, which quotes the row,
    // is not sent (DOC-33 OQ 60).
    let mut o = t.tab(&t.browser_as(&users[1], &[]).await).await;
    let (oc, os, _) = session_on(&mut o, &shared).await;
    for (id, sql) in [
        (
            70,
            "CREATE TEMP TABLE pay (ref text CONSTRAINT pay_ref UNIQUE)",
        ),
        (71, "INSERT INTO pay VALUES ('s3cret-value')"),
    ] {
        o.call(id, "db.query.write", query(&oc, &os, sql)).await;
        stream(&mut o, id).await.unwrap();
    }
    let again = "INSERT INTO pay VALUES (concat('s3cret', '-value'))";
    o.call(72, "db.query.write", query(&oc, &os, again)).await;
    let (code, details) = stream(&mut o, 72).await.unwrap_err();
    assert_eq!(code, Code::FailedPrecondition);
    assert_eq!(
        (&details["sqlstate"], &details["constraint"]),
        (&json!("23505"), &json!("pay_ref")),
        "{details}"
    );
    let table = details["table"].as_str().unwrap();
    assert!(
        table.starts_with("pg_temp") && table.ends_with(".pay"),
        "{details}"
    );
    assert!(!details.to_string().contains("s3cret"), "{details}");
}

/// A TCP relay to the cluster that, once `stalled`, accepts new connections and answers nothing: a
/// cancel request, which goes on its own connection, then never reaches the database.
async fn stalling_relay(port: u16, stalled: std::sync::Arc<std::sync::atomic::AtomicBool>) -> u16 {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let local = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        let mut held = Vec::new();
        while let Ok((mut client, _)) = listener.accept().await {
            if stalled.load(std::sync::atomic::Ordering::SeqCst) {
                held.push(client);
                continue;
            }
            tokio::spawn(async move {
                let mut server = tokio::net::TcpStream::connect(("127.0.0.1", port))
                    .await
                    .unwrap();
                let _ = tokio::io::copy_bidirectional(&mut client, &mut server).await;
            });
        }
    });
    local
}

/// DOC-33 OQ 72: a statement whose cancel the database does not answer within the engine's 1 s
/// still names its kind and digest, whatever ended it.
#[tokio::test]
async fn a_slow_cancel_keeps_the_audit_detail() {
    use ambidex::Code;
    use std::sync::Arc;
    let Some(c) = cluster() else { return };
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    let stalled = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let mut via = fields(c, false);
    via["port"] = json!(stalling_relay(c.port, Arc::clone(&stalled)).await);
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let profile = tab
        .store_profile("db", "slow", via, json!({ "password": APP.1 }))
        .await;
    let (conn, first, _) = session_on(&mut tab, &profile).await;
    let mut session = async |id| {
        tab.call(id, "db.sessions.open", json!({ "connId": conn }))
            .await;
        tab.result(id).await["sessionId"].clone()
    };
    let (second, third, fourth) = (session(92).await, session(93).await, session(94).await);

    // Cancelled; the same call again, which waits for the session; out of time; an export; and a
    // destroy whose browser goes away.
    let sleep = "SELECT 'slow-cancel', pg_sleep(20)";
    tab.call(1, "db.query.write", query(&conn, &first, sleep))
        .await;
    tab.call(2, "db.query.write", query(&conn, &first, sleep))
        .await;
    tab.call_for(3, "db.query.write", query(&conn, &second, sleep), 1500)
        .await;
    // An export runs Read statements only, which `pg_sleep` is not: some seconds of counting.
    let count = "SELECT count(*) FROM generate_series(1, 10000) a, generate_series(1, 20000) b";
    let mut export = query(&conn, &third, count);
    export["format"] = json!("csv");
    tab.call(4, "db.export", export).await;
    tab.confirmed(
        5,
        "db.query.destroy",
        json!({ "connId": conn, "sessionId": fourth, "sql": sleep, "connectionName": "slow" }),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    stalled.store(true, std::sync::atomic::Ordering::SeqCst);
    for id in [1, 2, 4] {
        tab.cancel(id).await;
    }
    for (id, code) in [
        (1, Code::Cancelled),
        (2, Code::Cancelled),
        (3, Code::DeadlineExceeded),
        (4, Code::Cancelled),
    ] {
        assert_eq!(stream(&mut tab, id).await.unwrap_err().0, code, "call {id}");
    }
    tab.disconnect().await;
    completions_written(|| Some(log.entries())).await;

    let entries = log.entries();
    for (action, sql, key, value, calls) in [
        ("db.query.write", sleep, "kind", "SELECT", 3),
        ("db.query.destroy", sleep, "kind", "SELECT", 1),
        ("db.export", count, "format", "csv", 1),
    ] {
        let done: Vec<_> = entries
            .iter()
            .filter(|e| {
                e.action.name == action
                    && e.is_completion()
                    && e.decision == security_types::AuditDecision::Allow
            })
            .collect();
        assert_eq!(done.len(), calls, "{action}: {done:?}");
        let digest = mightyconsole_server::tools::db::query::sql_sha256(sql);
        for e in done {
            let detail: Vec<(&str, &str)> = e.detail.iter().flat_map(|d| d.iter()).collect();
            for want in [(key, value), ("sql_sha256", digest.as_str())] {
                assert_eq!(
                    detail.iter().filter(|d| **d == want).count(),
                    1,
                    "{action} {want:?}: {detail:?}"
                );
            }
        }
    }
    let text = format!("{entries:?}");
    assert!(!text.contains("slow-cancel") && !text.contains(APP.1));
}

/// The bytes of export call `id`, or its error's code and details.
async fn exported(tab: &mut Tab, id: u32) -> Result<(String, Value), (ambidex::Code, Value)> {
    let (chunks, summary) = stream(tab, id).await?;
    Ok((String::from_utf8(chunks.concat()).unwrap(), summary))
}

#[tokio::test]
async fn export_large_rows_and_a_role_change() {
    use ambidex::Code;
    let Some(c) = cluster() else { return };
    let log = std::sync::Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(
                std::sync::Arc::clone(&log) as std::sync::Arc<dyn security_types::AuditSink>
            ),
            ..StartOptions::default()
        },
    )
    .await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": "exports", "owner": { "kind": "shared" },
                "fields": fields(c, false), "secrets": { "password": APP.1 } }),
    )
    .await;
    let shared = a.result(1).await["id"].as_str().unwrap().to_owned();
    a.call(
        2,
        "admin.users.create",
        json!({ "username": "vito", "roles": [{ "role": "viewer" }] }),
    )
    .await;
    let vito = a.result(2).await["userId"].as_str().unwrap().to_owned();

    // 27 rows of 10 MB (more than an export may hold) and one of 20 MB (more than a frame).
    let (ac, asn, _) = session_on(&mut a, &shared).await;
    for (n, sql) in [
        "DELETE FROM public.big_export WHERE true",
        "INSERT INTO public.big_export SELECT g, repeat('x', 10000000) FROM generate_series(1, 27) g",
        "INSERT INTO public.big_export VALUES (100, repeat('y', 20000000))",
    ]
    .into_iter()
    .enumerate()
    {
        let id = 10 + n as u32;
        a.call(id, "db.query.write", query(&ac, &asn, sql)).await;
        stream(&mut a, id).await.unwrap();
    }

    // A row larger than an Arrow chunk but within the frame limit goes in one frame.
    a.call(
        20,
        "db.query.read",
        query(&ac, &asn, "SELECT v FROM public.big_export WHERE id = 1"),
    )
    .await;
    let (chunks, summary) = stream(&mut a, 20).await.unwrap();
    assert_eq!(summary["rowsReturned"], 1);
    assert_eq!(first_text(&chunks).len(), 10_000_000);
    // A row larger than the frame limit ends the call with a clear error; the connection and
    // the session go on.
    a.call(
        21,
        "db.query.read",
        query(&ac, &asn, "SELECT v FROM public.big_export WHERE id = 100"),
    )
    .await;
    assert_eq!(
        stream(&mut a, 21).await.unwrap_err().0,
        Code::ResourceExhausted
    );
    a.call(22, "db.query.read", query(&ac, &asn, "SELECT 1"))
        .await;
    stream(&mut a, 22).await.unwrap();

    // A viewer exports on a READ ONLY session.
    let mut v = t.tab(&t.browser_as(&vito, &[]).await).await;
    let (vc, vs, read_only) = session_on(&mut v, &shared).await;
    assert_eq!(read_only, json!(true));
    let export = |sql: &str, format: &str| json!({ "connId": vc, "sessionId": vs, "sql": sql, "format": format });
    v.call(1, "db.export", export("SHOW transaction_read_only", "csv"))
        .await;
    let (text, summary) = exported(&mut v, 1).await.unwrap();
    assert_eq!(text, "transaction_read_only\non\n");
    assert_eq!(
        (&summary["rows"], &summary["bytes"]),
        (&json!(1), &json!(25))
    );
    v.call(
        2,
        "db.export",
        export(
            "SELECT id FROM public.big_export WHERE id < 3 ORDER BY id",
            "jsonl",
        ),
    )
    .await;
    assert_eq!(
        exported(&mut v, 2).await.unwrap().0,
        "{\"id\":1}\n{\"id\":2}\n"
    );
    // Options left out or null take their defaults; options that cannot make a file are refused.
    let mut with_options = export("SELECT 1 AS n", "csv");
    with_options["options"] = json!({ "header": null, "delimiter": ";" });
    v.call(7, "db.export", with_options).await;
    assert_eq!(exported(&mut v, 7).await.unwrap().0, "n\n1\n");
    let mut bad = export("SELECT 1 AS n", "csv");
    bad["options"] = json!({ "delimiter": "" });
    v.call(8, "db.export", bad).await;
    assert_eq!(
        exported(&mut v, 8).await.unwrap_err().0,
        Code::InvalidArgument
    );
    // A statement that writes is not run again by an export.
    v.call(
        3,
        "db.export",
        export("DELETE FROM public.big_export", "csv"),
    )
    .await;
    let (code, details) = exported(&mut v, 3).await.unwrap_err();
    assert_eq!(
        (code, &details["kind"]),
        (Code::InvalidArgument, &json!("ExportNeedsRead"))
    );
    // More than 256 MiB ends with an error that names the cap.
    v.call(
        4,
        "db.export",
        export("SELECT v FROM public.big_export WHERE id <= 27", "tsv"),
    )
    .await;
    let (code, details) = exported(&mut v, 4).await.unwrap_err();
    assert_eq!(
        (code, &details["maxBytes"]),
        (Code::ResourceExhausted, &json!(256 * 1024 * 1024))
    );

    // A role change reaches the sessions opened after it, not the ones open already.
    a.call(
        30,
        "admin.users.setRoles",
        json!({ "userId": vito, "assignments": [{ "role": "operator" }] }),
    )
    .await;
    a.result(30).await;
    v.call(5, "db.sessions.open", json!({ "connId": vc })).await;
    assert_eq!(v.result(5).await["readOnly"], json!(false));
    v.call(
        6,
        "db.query.read",
        query(&vc, &vs, "SHOW transaction_read_only"),
    )
    .await;
    assert_eq!(first_text(&stream(&mut v, 6).await.unwrap().0), "on");
    a.call(
        31,
        "db.query.write",
        query(&ac, &asn, "DELETE FROM public.big_export WHERE true"),
    )
    .await;
    stream(&mut a, 31).await.unwrap();

    // Every export is recorded as a download with its format, rows, bytes and digest; the
    // refused one with its reason; never the SQL text.
    completions_written(|| Some(log.entries())).await;
    let entries = log.entries();
    let detail = |e: &security_types::AuditEntry, key: &str| {
        e.detail
            .as_ref()
            .and_then(|d| d.iter().find(|(k, _)| *k == key).map(|(_, v)| v.to_owned()))
    };
    let exports: Vec<_> = entries
        .iter()
        .filter(|e| e.action.name == "db.export" && e.is_completion())
        .collect();
    assert_eq!(exports.len(), 6, "{exports:?}");
    let first = exports
        .iter()
        .find(|e| {
            detail(e, "format").as_deref() == Some("csv")
                && detail(e, "rows").as_deref() == Some("1")
        })
        .expect("the first export");
    assert_eq!(detail(first, "bytes").as_deref(), Some("25"));
    assert_eq!(
        detail(first, "sql_sha256"),
        Some(mightyconsole_server::tools::db::query::sql_sha256(
            "SHOW transaction_read_only"
        ))
    );
    assert!(
        exports
            .iter()
            .any(|e| detail(e, "reason").as_deref() == Some("export_not_read"))
    );
    assert!(
        exports
            .iter()
            .any(|e| detail(e, "reason").as_deref() == Some("bad_options"))
    );
    let text = format!("{entries:?}");
    assert!(
        !text.contains("big_export"),
        "SQL text reached the audit log"
    );
}

#[tokio::test]
async fn a_query_sends_rows_only_on_credit() {
    let Some(c) = cluster() else { return };
    let t = start_with(None, StartOptions::default()).await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": "credit", "owner": { "kind": "shared" },
                "fields": fields(c, false), "secrets": { "password": APP.1 } }),
    )
    .await;
    let shared = a.result(1).await["id"].as_str().unwrap().to_owned();
    let (ac, asn, _) = session_on(&mut a, &shared).await;
    // About 40 MB: many more chunks than the initial window of 4.
    let sql = "SELECT repeat('x', 1000000) FROM generate_series(1, 40)";
    a.call(10, "db.query.write", query(&ac, &asn, sql)).await;
    for _ in 0..4 {
        a.chunk(10).await;
    }
    assert!(a.quiet(10, Duration::from_millis(500)).await);
    a.credit(10, 1).await;
    a.chunk(10).await;
    assert!(a.quiet(10, Duration::from_millis(500)).await);
    a.cancel(10).await;
}

/// DOC-33 OQ 37: a row over the driver's row limit (the default Mightyconsole passes) is refused
/// in the grid and in an export with the limit named, and the session runs the next statement;
/// a row under the limit passes.
#[tokio::test]
async fn a_row_over_the_row_limit_is_refused_and_the_session_goes_on() {
    use ambidex::Code;
    let Some(c) = cluster() else { return };
    let t = start_with(None, StartOptions::default()).await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": "row limit", "owner": { "kind": "shared" },
                "fields": fields(c, false), "secrets": { "password": APP.1 } }),
    )
    .await;
    let shared = a.result(1).await["id"].as_str().unwrap().to_owned();
    let (ac, asn, _) = session_on(&mut a, &shared).await;
    // The row's message is a few bytes longer than its one value. No function call, so the
    // statement is a Read.
    let over = "SELECT v FROM public.wide_row";
    let refused = |(code, details): (Code, Value)| {
        assert_eq!(code, Code::FailedPrecondition, "{details}");
        assert_eq!(
            (&details["kind"], &details["sqlstate"]),
            (&json!("Database"), &json!("54000"))
        );
        let message = details["message"].as_str().unwrap();
        assert!(message.contains("row limit of 64 MiB"), "{message}");
    };
    a.call(10, "db.query.read", query(&ac, &asn, over)).await;
    refused(stream(&mut a, 10).await.unwrap_err());
    a.call(
        11,
        "db.query.read",
        query(
            &ac,
            &asn,
            "SELECT substring(v, 1, 1000000) FROM public.wide_row",
        ),
    )
    .await;
    assert_eq!(
        first_text(&stream(&mut a, 11).await.unwrap().0).len(),
        1_000_000
    );
    a.call(
        12,
        "db.export",
        json!({ "connId": ac, "sessionId": asn, "sql": over, "format": "csv" }),
    )
    .await;
    refused(stream(&mut a, 12).await.unwrap_err());
    a.call(13, "db.query.read", query(&ac, &asn, "SELECT 1"))
        .await;
    stream(&mut a, 13).await.unwrap();
}

/// The plan a `db.explain.*` call streamed.
async fn plan(tab: &mut Tab, id: u32) -> Value {
    let (chunks, _) = stream(tab, id).await.unwrap();
    serde_json::from_slice(&chunks.concat()).unwrap()
}

#[tokio::test]
async fn a_plan_is_authorised_as_its_statement_and_analyze_runs_reads_only() {
    use ambidex::Code;
    let Some(c) = cluster() else { return };
    let log = std::sync::Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(
                std::sync::Arc::clone(&log) as std::sync::Arc<dyn security_types::AuditSink>
            ),
            ..StartOptions::default()
        },
    )
    .await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    let name = "plans";
    a.call(
        1,
        "profiles.create",
        json!({ "tool": "db", "name": name, "owner": { "kind": "shared" },
                "fields": fields(c, true), "secrets": { "password": APP.1 } }),
    )
    .await;
    let shared = a.result(1).await["id"].as_str().unwrap().to_owned();
    a.call(
        2,
        "admin.users.create",
        json!({ "username": "vera", "roles": [{ "role": "viewer" }] }),
    )
    .await;
    let vera = a.result(2).await["userId"].as_str().unwrap().to_owned();
    let mut v = t.tab(&t.browser_as(&vera, &[]).await).await;
    let (vc, vs, _) = session_on(&mut v, &shared).await;
    let (ac, asn, _) = session_on(&mut a, &shared).await;
    let with = |conn: &Value, session: &Value, sql: &str, analyze: bool| json!({ "connId": conn, "sessionId": session, "sql": sql, "analyze": analyze });

    // A table of this test's own, in the administrator's session.
    for (id, sql) in [
        (3, "CREATE TEMP TABLE planned (n int)"),
        (4, "INSERT INTO planned VALUES (1), (2), (3)"),
    ] {
        a.call(id, "db.query.write", query(&ac, &asn, sql)).await;
        stream(&mut a, id).await.unwrap();
    }

    // A viewer: the plan of a read, and the read measured, in its READ ONLY session.
    let select = "SELECT * FROM public.items WHERE id > 1 /* s3cret */";
    v.call(1, "db.explain.read", with(&vc, &vs, select, false))
        .await;
    let out = plan(&mut v, 1).await;
    assert!(out[0]["Plan"]["Node Type"].is_string(), "{out}");
    assert!(out[0]["Plan"].get("Actual Rows").is_none(), "{out}");
    v.call(2, "db.explain.read", with(&vc, &vs, select, true))
        .await;
    let out = plan(&mut v, 2).await;
    assert!(out[0]["Plan"]["Actual Rows"].is_number(), "{out}");
    assert!(out[0]["Execution Time"].is_number(), "{out}");

    // Nothing gets a write past ANALYZE, whatever the procedure or the dress.
    let delete = "DELETE FROM planned WHERE n = 1";
    let refused = [
        (delete, "ExplainAnalyzeNeedsRead"),
        ("DELETE FROM planned", "ExplainAnalyzeNeedsRead"),
        (
            "/* x */ -- y\n delete from planned",
            "ExplainAnalyzeNeedsRead",
        ),
        (
            "WITH d AS (DELETE FROM planned RETURNING *) SELECT * FROM d",
            "ExplainAnalyzeNeedsRead",
        ),
        (
            "(SELECT n FROM planned) UNION (SELECT purge_items())",
            "ExplainAnalyzeNeedsRead",
        ),
        ("SELECT purge_items()", "ExplainAnalyzeNeedsRead"),
        ("ANALYZE planned", "ExplainAnalyzeNeedsRead"),
        ("EXPLAIN SELECT 1", "ExplainOfExplain"),
        (
            "/* x */ explain analyze delete from planned",
            "ExplainOfExplain",
        ),
        ("select 1; delete from planned", "OneStatement"),
    ];
    let mut id = 10;
    for (procedure, sql, kind) in refused.iter().flat_map(|(sql, kind)| {
        [
            ("db.explain.read", sql, kind),
            ("db.explain.write", sql, kind),
        ]
    }) {
        id += 1;
        a.call(id, procedure, with(&ac, &asn, sql, true)).await;
        let (code, details) = stream(&mut a, id).await.unwrap_err();
        assert_eq!(
            (code, &details["kind"]),
            (Code::InvalidArgument, &json!(kind)),
            "{procedure} {sql}: {details}"
        );
    }
    // Text PostgreSQL cannot explain fails there; a leading parenthesis is no way around.
    for sql in [
        "(analyze) delete from planned",
        "((explain analyze delete from planned))",
    ] {
        id += 1;
        a.call(id, "db.explain.write", with(&ac, &asn, sql, false))
            .await;
        assert!(stream(&mut a, id).await.is_err(), "{sql}");
    }

    // A plain plan needs the statement's own right.
    v.call(3, "db.explain.read", with(&vc, &vs, delete, false))
        .await;
    let (_, details) = stream(&mut v, 3).await.unwrap_err();
    assert_eq!(details["procedure"], "db.explain.write", "{details}");
    v.call(4, "db.explain.write", with(&vc, &vs, delete, false))
        .await;
    assert_eq!(
        stream(&mut v, 4).await.unwrap_err().0,
        Code::PermissionDenied
    );
    a.call(60, "db.explain.write", with(&ac, &asn, delete, false))
        .await;
    assert_eq!(
        plan(&mut a, 60).await[0]["Plan"]["Node Type"],
        "ModifyTable"
    );
    let all = json!({ "connId": ac, "sessionId": asn, "sql": "DELETE FROM planned",
                      "connectionName": name });
    a.call(61, "db.explain.destroy", all.clone()).await;
    assert_eq!(
        stream(&mut a, 61).await.unwrap_err().0,
        Code::ApprovalRequired
    );
    a.confirmed(62, "db.explain.destroy", all).await;
    assert_eq!(
        plan(&mut a, 62).await[0]["Plan"]["Node Type"],
        "ModifyTable"
    );

    // Nothing above changed the table.
    a.call(
        63,
        "db.query.read",
        query(&ac, &asn, "SELECT string_agg(n::text, ',') FROM planned"),
    )
    .await;
    assert_eq!(first_text(&stream(&mut a, 63).await.unwrap().0), "1,2,3");

    // An error's position counts the person's text, not the server's EXPLAIN.
    a.call(64, "db.explain.read", with(&ac, &asn, "SELECT nope", false))
        .await;
    let (_, details) = stream(&mut a, 64).await.unwrap_err();
    assert_eq!(details["position"], 8, "{details}");

    // Cancel reaches the database.
    a.call(
        65,
        "db.explain.read",
        with(
            &ac,
            &asn,
            "SELECT count(*) FROM generate_series(1, 2000000000)",
            true,
        ),
    )
    .await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    a.cancel(65).await;
    let (code, _) = tokio::time::timeout(Duration::from_secs(10), stream(&mut a, 65))
        .await
        .expect("the database stopped the statement")
        .unwrap_err();
    assert_eq!(code, Code::Cancelled);

    completions_written(|| Some(log.entries())).await;
    let entries = log.entries();
    let detail = |e: &security_types::AuditEntry, key: &str| {
        e.detail
            .as_ref()
            .and_then(|d| d.iter().find(|(k, _)| *k == key).map(|(_, v)| v.to_owned()))
    };
    let writes: Vec<_> = entries
        .iter()
        .filter(|e| e.action.name == "db.explain.write" && e.is_completion())
        .collect();
    let ran = writes
        .iter()
        .find(|e| e.outcome == security_types::Outcome::Success)
        .expect("the plan of the DELETE");
    assert_eq!(detail(ran, "kind").as_deref(), Some("DELETE"));
    assert_eq!(
        detail(ran, "sql_sha256"),
        Some(mightyconsole_server::tools::db::query::sql_sha256(delete))
    );
    let refusals = entries
        .iter()
        .filter(|e| {
            e.action.name.starts_with("db.explain.")
                && detail(e, "reason").as_deref() == Some("explain_analyze_not_read")
        })
        .count();
    assert_eq!(refusals, 14, "one entry for each refusal");
    // No entry holds the SQL or the plan.
    let text = format!("{entries:?}");
    for part in [
        "planned",
        "public.items",
        "s3cret",
        "Node Type",
        "purge_items",
    ] {
        assert!(!text.contains(part), "{part} reached the audit log");
    }
}

/// The record batches of an exported Parquet or Arrow IPC file, and its row groups or blocks.
fn read_file(format: &str, file: Vec<u8>) -> (arrow_schema::SchemaRef, Vec<RecordBatch>, usize) {
    if format == "parquet" {
        let builder =
            ParquetRecordBatchReaderBuilder::try_new(bytes::Bytes::from(file)).expect("parquet");
        let groups = builder.metadata().num_row_groups();
        let schema = builder.schema().clone();
        let batches = builder.build().unwrap().collect::<Result<_, _>>().unwrap();
        (schema, batches, groups)
    } else {
        let reader = arrow_ipc::reader::FileReader::try_new(std::io::Cursor::new(file), None)
            .expect("an Arrow file");
        let schema = reader.schema();
        let groups = reader.num_batches();
        (schema, reader.collect::<Result<_, _>>().unwrap(), groups)
    }
}

/// DOC-19 §4.3: what the file's readers get is what PostgreSQL held, NULL included.
#[tokio::test]
async fn a_parquet_and_an_arrow_export_keep_types_and_values() {
    use arrow_array::Array;
    use arrow_array::cast::AsArray;
    use arrow_array::types::*;
    use arrow_schema::{DataType, TimeUnit};

    let Some(c) = cluster() else { return };
    let t = start_with(None, StartOptions::default()).await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let profile = tab
        .store_profile("db", "bi", fields(c, false), json!({ "password": APP.1 }))
        .await;
    let (conn, session, _) = session_on(&mut tab, &profile).await;
    let export = |sql: &str, format: &str| json!({ "connId": conn, "sessionId": session, "sql": sql, "format": format });

    // Row 1 holds a value in every column, row 2 NULL in every column.
    let cells = [
        ("i2", "int2", "-2"),
        ("i4", "int4", "4"),
        ("i8", "int8", "9223372036854775807"),
        ("f4", "float4", "1.5"),
        ("f8", "float8", "'NaN'"),
        ("b", "bool", "true"),
        ("t", "text", "'vi: ệ'"),
        ("raw", "bytea", r"'\x00ff'"),
        ("d", "date", "'1969-12-31'"),
        ("tm", "time", "'23:59:59.999999'"),
        ("ts", "timestamp", "'2000-01-01 00:00:00.000001'"),
        ("tz", "timestamptz", "'1970-01-01 07:00:01+07'"),
        ("u", "uuid", "'00112233-4455-6677-8899-aabbccddeeff'"),
        (
            "money",
            "numeric(38,10)",
            "'-1234567890123456789012345678.0123456789'",
        ),
        (
            "free",
            "numeric",
            "'0.1000000000000000000000000000000000000000001'",
        ),
        ("doc", "json", r#"'{"a": [1, null]}'"#),
        ("docb", "jsonb", r#"'{"a":1}'"#),
        ("arr", "int4[]", "'{{1,2},{NULL,4}}'"),
        ("span", "interval", "'1 day'"),
    ];
    // In temporary tables of this session: the classifier takes a cast such as `numeric(38,10)`
    // for a function call, so a Read statement cannot make these values itself.
    let columns: Vec<String> = cells.iter().map(|(n, ty, _)| format!("{n} {ty}")).collect();
    let values: Vec<&str> = cells.iter().map(|(_, _, v)| *v).collect();
    let nulls = vec!["NULL"; cells.len()].join(", ");
    for (id, ddl) in [
        format!(
            "CREATE TEMP TABLE bi_cells (n serial, {})",
            columns.join(", ")
        ),
        format!(
            "INSERT INTO bi_cells VALUES (1, {}), (2, {nulls})",
            values.join(", ")
        ),
        "CREATE TEMP TABLE bi_bad (m numeric(5,2), d date, tz timestamptz, tm time)".to_owned(),
        "INSERT INTO bi_bad VALUES ('NaN', 'infinity', '-infinity', '24:00')".to_owned(),
    ]
    .iter()
    .enumerate()
    {
        let id = 100 + u32::try_from(id).unwrap();
        let mut input = query(&conn, &session, ddl);
        input["connectionName"] = json!("bi");
        tab.confirmed(id, "db.query.destroy", input).await;
        stream(&mut tab, id).await.unwrap();
    }
    let names: Vec<&str> = cells.iter().map(|(n, ..)| *n).collect();
    let sql = format!("SELECT {} FROM bi_cells ORDER BY n", names.join(", "));
    for (id, format) in [(1, "parquet"), (2, "arrow")] {
        tab.call(id, "db.export", export(&sql, format)).await;
        let (chunks, summary) = stream(&mut tab, id).await.unwrap();
        let file = chunks.concat();
        assert_eq!(
            (&summary["rows"], &summary["bytes"]),
            (&json!(2), &json!(file.len()))
        );
        let (schema, batches, _) = read_file(format, file);
        let batch = &batches[0];
        assert_eq!(batch.num_rows(), 2, "{format}");
        for (i, (name, ..)) in cells.iter().enumerate() {
            assert_eq!(schema.field(i).name(), name);
            let column = batch.column(i);
            assert!(
                !column.is_null(0) && column.is_null(1),
                "{format} {name}: {column:?}"
            );
        }
        let col = |name: &str| batch.column_by_name(name).unwrap();
        let text = |name: &str| col(name).as_string::<i32>().value(0).to_owned();
        assert_eq!(col("i2").as_primitive::<Int16Type>().value(0), -2);
        assert_eq!(col("i4").as_primitive::<Int32Type>().value(0), 4);
        assert_eq!(col("i8").as_primitive::<Int64Type>().value(0), i64::MAX);
        assert_eq!(col("f4").as_primitive::<Float32Type>().value(0), 1.5);
        assert!(col("f8").as_primitive::<Float64Type>().value(0).is_nan());
        assert!(col("b").as_boolean().value(0));
        assert_eq!(text("t"), "vi: ệ");
        assert_eq!(col("raw").as_binary::<i32>().value(0), [0x00, 0xff]);
        assert_eq!(col("d").as_primitive::<Date32Type>().value(0), -1);
        assert_eq!(
            col("tm").as_primitive::<Time64MicrosecondType>().value(0),
            86_399_999_999
        );
        let micros = |name: &str| {
            col(name)
                .as_primitive::<TimestampMicrosecondType>()
                .value(0)
        };
        assert_eq!(micros("ts"), 946_684_800_000_001);
        assert_eq!(micros("tz"), 1_000_000);
        assert_eq!(
            col("ts").data_type(),
            &DataType::Timestamp(TimeUnit::Microsecond, None)
        );
        assert_eq!(
            col("tz").data_type(),
            &DataType::Timestamp(TimeUnit::Microsecond, Some("UTC".into()))
        );
        assert_eq!(
            col("u").as_fixed_size_binary().value(0),
            0x00112233_4455_6677_8899_aabbccddeeff_u128.to_be_bytes()
        );
        assert_eq!(col("money").data_type(), &DataType::Decimal128(38, 10));
        assert_eq!(
            col("money").as_primitive::<Decimal128Type>().value(0),
            -12_345_678_901_234_567_890_123_456_780_123_456_789
        );
        assert_eq!(
            text("free"),
            "0.1000000000000000000000000000000000000000001"
        );
        assert_eq!(text("doc"), r#"{"a": [1, null]}"#);
        assert_eq!(text("docb"), r#"{"a": 1}"#);
        assert_eq!(text("arr"), "{{1,2},{NULL,4}}");
        assert_eq!(text("span"), "1 day");
        for (name, extension) in [("u", "arrow.uuid"), ("doc", "arrow.json")] {
            let field = schema.field_with_name(name).unwrap();
            assert_eq!(field.extension_type_name(), Some(extension), "{format}");
        }
    }

    // A value the column's type cannot hold stops the export and names the column.
    let mut id = 10;
    for column in ["m", "d", "tz", "tm"] {
        for format in ["parquet", "arrow"] {
            id += 1;
            let sql = format!("SELECT 1 AS n, {column} FROM bi_bad");
            tab.call(id, "db.export", export(&sql, format)).await;
            let (code, details) = stream(&mut tab, id).await.unwrap_err();
            assert_eq!(details["kind"], "Unsupported", "{column}: {code:?}");
            let message = details["message"].as_str().unwrap();
            assert!(message.contains("column 2"), "{message}");
        }
    }

    // No rows: still a file with the columns.
    for (id, format) in [(30, "parquet"), (31, "arrow")] {
        let sql = "SELECT m FROM bi_bad WHERE false";
        tab.call(id, "db.export", export(sql, format)).await;
        let (chunks, _) = stream(&mut tab, id).await.unwrap();
        let (schema, batches, _) = read_file(format, chunks.concat());
        assert_eq!(schema.field(0).data_type(), &DataType::Decimal128(5, 2));
        assert_eq!(batches.iter().map(RecordBatch::num_rows).sum::<usize>(), 0);
    }

    // A long result is written as it arrives: several row groups or batches, every row once.
    let long = "SELECT i, md5(i::text) AS h FROM generate_series(1, 700000) i";
    for (id, format) in [(40, "parquet"), (41, "arrow")] {
        tab.call(id, "db.export", export(long, format)).await;
        let (chunks, summary) = stream(&mut tab, id).await.unwrap();
        assert!(chunks.len() > 3, "{format}: {} chunks", chunks.len());
        assert_eq!(summary["rows"], json!(700_000));
        let (_, batches, groups) = read_file(format, chunks.concat());
        assert!(groups > 1, "{format}: {groups}");
        let sum: i64 = batches
            .iter()
            .flat_map(|b| b.column(0).as_primitive::<Int32Type>().values().to_vec())
            .map(i64::from)
            .sum();
        assert_eq!(sum, 700_000 * 700_001 / 2);
    }
}
