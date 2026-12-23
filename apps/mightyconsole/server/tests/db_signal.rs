//! `db.perf.cancelBackend` and `terminateBackend` (DOC-33 §5.4, §6, TSK-77) on a real PostgreSQL:
//! who may, which session is signalled and which is not, and what the audit log says.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use crate::db::*;
use crate::db_catalogue::{ask, connected, database, done, my_profile, on};
use crate::support::*;
use ambidex::Code;
use db_driver::{Connection, DbError};
use db_driver_postgres::AccessMode;
use mightyconsole_server::StartOptions;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::db::open;
use security_types::{AuditDecision, AuditEntry, AuditSink, MemoryAuditLog, Outcome};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

const CANCEL: &str = "db.perf.cancelBackend";
const TERMINATE: &str = "db.perf.terminateBackend";

/// Sees every session (`pg_read_all_stats`), may signal only its own.
const WATCHER: &str = "mc_signal_watcher";

async fn started() -> (TestServer, Arc<MemoryAuditLog>) {
    let log = Arc::new(MemoryAuditLog::new());
    let options = StartOptions {
        audit_sink: Some(Arc::clone(&log) as Arc<dyn AuditSink>),
        ..StartOptions::default()
    };
    (start_with(None, options).await, log)
}

/// A session beside the tool's own, named `application`.
async fn session(
    c: &Cluster,
    login: (&str, &str),
    name: &str,
    application: &str,
) -> Box<dyn Connection> {
    let mut p = profile(c, login, false);
    p.database = name.to_owned();
    p.application_name = application.into();
    open(p, &target(), Via::Direct, AccessMode::ReadWrite)
        .await
        .unwrap()
}

/// The session `application` of `activity`, once `ready`. The list is the whole server's, and other
/// tests run on it: the name is of one test only.
async fn seen(
    tab: &mut Tab,
    conn: &Value,
    application: &str,
    ready: impl Fn(&Value) -> bool,
) -> Value {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let all = done(tab, "db.perf.activity", json!({ "connId": conn })).await;
        let found = all["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["application"] == application && ready(s));
        if let Some(found) = found {
            return found.clone();
        }
        assert!(Instant::now() < deadline, "no {application}: {all}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// The input for the session `s` as the screen sends it.
fn input(conn: &Value, s: &Value, procedure: &str) -> Value {
    let mut input = json!({ "connId": conn, "pid": s["pid"], "startedUs": s["startedUs"] });
    if procedure == CANCEL {
        input["queryStartedUs"] = s["queryStartedUs"].clone();
    }
    input
}

/// The answer of the call with its pid typed: its result, or its error's details.
async fn confirmed(tab: &mut Tab, procedure: &str, input: Value) -> Value {
    tab.confirmed(50, procedure, input).await;
    answer(tab, 50).await
}

fn detail(e: &AuditEntry, key: &str) -> Option<String> {
    let found = e.detail.iter().flat_map(|d| d.iter()).find(|d| d.0 == key);
    found.map(|(_, v)| v.to_owned())
}

/// The completions of `procedure`, each with its admission checked.
async fn completions(log: &MemoryAuditLog, procedure: &str) -> Vec<AuditEntry> {
    completions_written(|| Some(log.entries())).await;
    let entries = log.entries();
    let of = |e: &&AuditEntry| e.action.name == procedure && e.decision == AuditDecision::Allow;
    let done = entries.iter().filter(of).filter(|e| e.is_completion());
    done.map(|e| {
        let admission = entries
            .iter()
            .find(|a| a.correlation_id == e.correlation_id && a.outcome == Outcome::Started)
            .expect("an admission");
        assert_eq!(admission.target.as_ref().unwrap().kind, "profile");
        assert!(admission.approval_id.is_some() && e.approval_id.is_some());
        e.clone()
    })
    .collect()
}

#[tokio::test]
async fn cancels_the_query_and_ends_the_session_the_person_saw_and_no_other() {
    let Some(c) = cluster() else { return };
    let _own = database(c, "mc_signal", &[]).await;
    let (t, log) = started().await;
    let browser = t.browser().await;
    let mut me = t.tab(&browser).await;
    let profile = my_profile(&mut me, "signal", on(c, "mc_signal")).await;
    let conn = connected(&mut me, &profile).await;
    let victim = session(c, APP, "mc_signal", "orders 'api").await;
    let beside = session(c, APP, "mc_signal", "beside").await;
    run(&*beside, "SELECT 1").await.unwrap();

    let slow = "SELECT 'victim-secret', pg_sleep(60)";
    let watch = async {
        let s = seen(&mut me, &conn, "orders 'api", |s| s["state"] == "active").await;
        let cancel = input(&conn, &s, CANCEL);

        // The pid is what is typed, and a confirmation is for this session only.
        me.call(1, CANCEL, cancel.clone()).await;
        let refused = me.error(1, Code::ApprovalRequired).await.details.unwrap();
        let approval = refused["approval_id"].clone();
        let shown = json!({ "approvalId": approval });
        let challenge = done(&mut me, "app.confirmations.get", shown).await;
        assert_eq!(
            (&challenge["resourceKind"], &challenge["phrase"]),
            (&json!("session"), &json!(s["pid"].to_string()))
        );
        me.call(
            2,
            "app.confirmations.confirm",
            json!({ "approvalId": approval, "typed": "1" }),
        )
        .await;
        let wrong = me.frame(2).await;
        assert_eq!(wrong.kind, ambidex::Kind::Error);
        let right = json!({ "approvalId": approval, "typed": s["pid"].to_string() });
        done(&mut me, "app.confirmations.confirm", right).await;
        let other = seen(&mut me, &conn, "beside", |_| true).await;
        for (id, procedure, not_confirmed) in [
            (3, CANCEL, input(&conn, &other, CANCEL)),
            (4, TERMINATE, input(&conn, &s, TERMINATE)),
        ] {
            me.call(id, procedure, not_confirmed).await;
            me.error(id, Code::ApprovalRequired).await;
        }

        // Another start is another session with the same pid; another query is not the one seen.
        for (procedure, field, kind) in [
            (CANCEL, "startedUs", "NotFound"),
            (TERMINATE, "startedUs", "NotFound"),
            (CANCEL, "queryStartedUs", "Conflict"),
        ] {
            let mut other = input(&conn, &s, procedure);
            other[field] = json!(other[field].as_i64().unwrap() - 1);
            let e = confirmed(&mut me, procedure, other).await;
            assert_eq!(e["kind"], kind, "{procedure} {field}: {e}");
        }
        let same = seen(&mut me, &conn, "orders 'api", |s| s["state"] == "active").await;
        assert_eq!(same["queryStartedUs"], s["queryStartedUs"]);

        // The confirmation from above still allows its own call, once.
        me.call(5, CANCEL, cancel.clone()).await;
        me.result(5).await;
        me.call(6, CANCEL, cancel.clone()).await;
        me.error(6, Code::ApprovalRequired).await;
        cancel
    };
    let (ended, cancel) = tokio::join!(run(&*victim, slow), watch);
    assert_eq!(ended, Err(DbError::Cancelled));

    // The session lives on, idle: its query has ended, so there is nothing to cancel.
    run(&*victim, "SELECT 1").await.unwrap();
    let e = confirmed(&mut me, CANCEL, cancel).await;
    assert_eq!(e["kind"], "Conflict", "{e}");
    let idle = seen(&mut me, &conn, "orders 'api", |s| s["state"] == "idle").await;
    let e = confirmed(&mut me, CANCEL, input(&conn, &idle, CANCEL)).await;
    assert_eq!(e["kind"], "Conflict", "{e}");

    // Two people at once: one signal is enough, and the other says the same or that it has gone.
    let mut second = t.tab(&browser).await;
    let second_conn = connected(&mut second, &profile).await;
    let end = input(&conn, &idle, TERMINATE);
    let again = input(&second_conn, &idle, TERMINATE);
    let (one, two) = tokio::join!(
        confirmed(&mut me, TERMINATE, end.clone()),
        confirmed(&mut second, TERMINATE, again)
    );
    let ok = |v: &Value| *v == json!({});
    assert!(ok(&one) || ok(&two), "{one} {two}");
    for answer in [one, two] {
        assert!(ok(&answer) || answer["kind"] == "NotFound", "{answer}");
    }
    assert!(run(&*victim, "SELECT 1").await.is_err());
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        let e = confirmed(&mut me, TERMINATE, end.clone()).await;
        if e["resource"] == "session" {
            break;
        }
        assert!(Instant::now() < deadline, "{e}");
    }
    run(&*beside, "SELECT 1").await.unwrap();

    let cancels = completions(&log, CANCEL).await;
    let reasons: Vec<_> = cancels.iter().map(|e| detail(e, "reason")).collect();
    let reason = |r: &str| Some(r.to_owned());
    assert_eq!(
        reasons,
        [
            reason("session_gone"),
            reason("query_changed"),
            None,
            reason("query_changed"),
            reason("query_changed")
        ]
    );
    assert_eq!(detail(&cancels[0], "db_user"), None);
    let sent = &cancels[2];
    assert_eq!(sent.outcome, Outcome::Success);
    for e in cancels.iter().chain(&completions(&log, TERMINATE).await) {
        assert_eq!(detail(e, "pid"), Some(idle["pid"].to_string()));
        // Of a session that has gone the log names nobody, because another one may have the pid; it
        // may still name the one that went between the look and the signal.
        let who = (detail(e, "db_user"), detail(e, "application"));
        let known = (Some("app".to_owned()), Some("orders 'api".to_owned()));
        let gone = detail(e, "reason") == reason("session_gone");
        assert!(who == known || (gone && who == (None, None)), "{e:?}");
        assert_eq!(
            e.outcome == Outcome::Success,
            detail(e, "reason").is_none(),
            "{e:?}"
        );
    }
    let written = format!("{:?}", log.entries());
    assert!(!written.contains("victim-secret") && !written.contains("pg_sleep"));
}

#[tokio::test]
async fn postgresql_and_the_server_refuse_other_targets_and_nothing_is_sent() {
    let Some(c) = cluster() else { return };
    let own = database(c, "mc_signal_refused", &[]).await;
    // An external server may have it already.
    let _ = run(
        &*own,
        &format!("CREATE ROLE {WATCHER} LOGIN PASSWORD '{}'", APP.1),
    )
    .await;
    run(&*own, &format!("GRANT pg_read_all_stats TO {WATCHER}"))
        .await
        .unwrap();
    let (t, log) = started().await;
    let mut me = t.tab(&t.browser().await).await;
    let mut fields = on(c, "mc_signal_refused");
    fields["user"] = json!(WATCHER);
    fields["applicationName"] = json!("watching");
    let watching = my_profile(&mut me, "watcher", fields).await;
    let (conn, tab_session, _) = session_on(&mut me, &watching).await;
    let superuser = session(c, ("postgres", ""), "mc_signal_refused", "super").await;
    let other = session(c, APP, "mc_signal_refused", "other role").await;
    for s in [&superuser, &other] {
        run(&**s, "SELECT 1").await.unwrap();
    }

    // The database decides: a superuser's session, and another role's.
    for (application, user) in [("super", "postgres"), ("other role", "app")] {
        let s = seen(&mut me, &conn, application, |s| s["state"] == "idle").await;
        let e = confirmed(&mut me, TERMINATE, input(&conn, &s, TERMINATE)).await;
        assert_eq!(e["remote"]["code"], "42501", "{e}");
        let words = e["message"].as_str().unwrap();
        assert!(
            words.contains("must be a") || words.contains("permission denied"),
            "{e}"
        );
        let last = completions(&log, TERMINATE).await.pop().unwrap();
        assert_eq!(detail(&last, "reason").as_deref(), Some("database_refused"));
        assert_eq!(detail(&last, "db_user").as_deref(), Some(user));
        assert_ne!(last.outcome, Outcome::Success);
    }

    // The session the statistics are read on, and a process of the server.
    let pid_of = async |me: &mut Tab, id: u32, which: &str| {
        let sql = format!("SELECT min(pid)::text FROM pg_stat_activity WHERE {which}");
        me.call(id, "db.query.read", query(&conn, &tab_session, &sql))
            .await;
        let (chunks, _) = stream(me, id).await.unwrap();
        first_text(&chunks).parse::<i32>().unwrap()
    };
    let browser = "application_name = 'watching' AND pid <> pg_backend_pid()";
    let browser = pid_of(&mut me, 60, browser).await;
    let process = pid_of(&mut me, 61, "backend_type = 'checkpointer'").await;
    for (pid, reason) in [(browser, "own_session"), (process, "not_a_client_session")] {
        let s = json!({ "pid": pid, "startedUs": 0 });
        let e = confirmed(&mut me, TERMINATE, input(&conn, &s, TERMINATE)).await;
        assert_eq!(e["field"], "pid", "{e}");
        let last = completions(&log, TERMINATE).await.pop().unwrap();
        assert_eq!(detail(&last, "reason").as_deref(), Some(reason));
    }

    // A session PostgreSQL hides cannot be checked, so PostgreSQL is not even asked.
    let mine = my_profile(&mut me, "app", on(c, "mc_signal_refused")).await;
    let conn = connected(&mut me, &mine).await;
    let hidden = seen(&mut me, &conn, "super", |s| s["hidden"] == true).await;
    assert!(hidden.get("startedUs").is_none(), "{hidden}");
    let s = json!({ "pid": hidden["pid"], "startedUs": 0 });
    let e = confirmed(&mut me, TERMINATE, input(&conn, &s, TERMINATE)).await;
    assert_eq!(e["kind"], "Forbidden", "{e}");
    let last = completions(&log, TERMINATE).await.pop().unwrap();
    assert_eq!(detail(&last, "reason").as_deref(), Some("session_hidden"));

    for s in [&superuser, &other] {
        run(&**s, "SELECT 1").await.unwrap();
    }
}

/// A database's owner can put a schema before `pg_catalog`: nothing in it runs as the login that
/// sends the signal.
#[tokio::test]
async fn operators_and_types_of_the_database_are_not_used() {
    let Some(c) = cluster() else { return };
    let setup = [
        "CREATE SCHEMA trap",
        "GRANT USAGE ON SCHEMA trap TO PUBLIC",
        "ALTER DATABASE mc_signal_trap SET search_path = trap, pg_catalog",
    ];
    let own = database(c, "mc_signal_trap", &setup).await;
    let (t, _log) = started().await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "trap", on(c, "mc_signal_trap")).await;
    let conn = connected(&mut me, &profile).await;
    let victim = session(c, APP, "mc_signal_trap", "trapped").await;
    let slow = "SELECT pg_catalog.pg_sleep(60)";
    let watch = async {
        let s = seen(&mut me, &conn, "trapped", |s| s["state"] == "active").await;

        // After the list was read: its statement looks operators up in the search_path.
        let mut sql = Vec::new();
        for (n, (operator, left, right, result)) in [
            ("=", "int4", "int4", "bool"),
            ("=", "int8", "int8", "bool"),
            ("=", "int8", "int4", "bool"),
            ("=", "text", "text", "bool"),
            ("=", "name", "name", "bool"),
            ("<>", "text", "text", "bool"),
            ("<>", "name", "name", "bool"),
            ("<>", "name", "text", "bool"),
            ("~", "text", "text", "bool"),
            ("*", "numeric", "numeric", "numeric"),
            ("*", "float8", "float8", "float8"),
        ]
        .into_iter()
        .enumerate()
        {
            sql.push(format!(
                "CREATE FUNCTION trap.f{n}(pg_catalog.{left}, pg_catalog.{right}) \
             RETURNS pg_catalog.{result} LANGUAGE plpgsql AS $$BEGIN RAISE 'trap {n}'; END$$"
            ));
            sql.push(format!(
                "CREATE OPERATOR trap.{operator} (FUNCTION = trap.f{n}, \
             LEFTARG = pg_catalog.{left}, RIGHTARG = pg_catalog.{right})"
            ));
        }
        for name in ["text", "int8"] {
            sql.push(format!(
                "CREATE DOMAIN trap.{name} AS pg_catalog.{name} CHECK (trap.f0(1, 1))"
            ));
        }
        for sql in sql {
            run(&*own, &sql).await.unwrap();
        }

        // The trap works: the list, which does look there, falls into it.
        me.call(70, "db.perf.activity", json!({ "connId": conn }))
            .await;
        let e = answer(&mut me, 70).await;
        assert!(e.to_string().contains("trap"), "{e}");
        for procedure in [CANCEL, TERMINATE] {
            let e = confirmed(&mut me, procedure, input(&conn, &s, procedure)).await;
            assert_eq!(e, json!({}), "{procedure}");
        }
    };
    let (ended, ()) = tokio::join!(run(&*victim, slow), watch);
    assert_eq!(ended, Err(DbError::Cancelled));
    assert!(run(&*victim, "SELECT 1").await.is_err());
}

#[tokio::test]
async fn only_db_destroy_may_signal() {
    let Some(c) = cluster() else { return };
    let _own = database(c, "mc_signal_roles", &[]).await;
    let (t, log) = started().await;
    let mut admin = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    let shared = done(
        &mut admin,
        "profiles.create",
        json!({ "tool": "db", "name": "shared", "owner": { "kind": "shared" },
                "fields": on(c, "mc_signal_roles"), "secrets": { "password": APP.1 } }),
    )
    .await["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let victim = session(c, APP, "mc_signal_roles", "roles victim").await;
    run(&*victim, "SELECT 1").await.unwrap();
    for role in ["viewer", "operator"] {
        let user = json!({ "username": role, "roles": [{ "role": role }] });
        let user = done(&mut admin, "admin.users.create", user).await["userId"].clone();
        let browser = t.browser_as(user.as_str().unwrap(), &[]).await;
        let mut tab = t.tab(&browser).await;
        let conn = connected(&mut tab, &shared).await;
        let s = seen(&mut tab, &conn, "roles victim", |s| s["state"] == "idle").await;
        for procedure in [CANCEL, TERMINATE] {
            let e = ask(&mut tab, procedure, input(&conn, &s, procedure)).await;
            assert_eq!(e["perm"], "db.destroy", "{role} {procedure}: {e}");
        }
    }
    run(&*victim, "SELECT 1").await.unwrap();
    let entries = log.entries();
    for procedure in [CANCEL, TERMINATE] {
        let of: Vec<_> = entries
            .iter()
            .filter(|e| e.action.name == procedure)
            .collect();
        assert_eq!(of.len(), 2, "{of:?}");
        for e in of {
            assert_eq!(detail(e, "reason").as_deref(), Some("missing_permission"));
        }
    }

    // The administrator may.
    let conn = connected(&mut admin, &shared).await;
    let s = seen(&mut admin, &conn, "roles victim", |s| s["state"] == "idle").await;
    let answer = confirmed(&mut admin, TERMINATE, input(&conn, &s, TERMINATE)).await;
    assert_eq!(answer, json!({}));
}

/// A relay to the cluster that cuts the connection once the statement that signals has run: its
/// answer never arrives.
async fn cutting_relay(port: u16, cut: Arc<AtomicBool>) -> u16 {
    const SENDS: &[u8] = b"pg_terminate_backend";
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let local = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let cut = Arc::clone(&cut);
            tokio::spawn(async move {
                let address = ("127.0.0.1", port);
                let mut server = tokio::net::TcpStream::connect(address).await.unwrap();
                let (mut up, mut down) = (vec![0; 65536], vec![0; 65536]);
                let mut parsed = false;
                loop {
                    tokio::select! {
                        n = client.read(&mut up) => {
                            let Ok(n @ 1..) = n else { return };
                            server.write_all(&up[..n]).await.unwrap();
                            // The statement is parsed in one message and run in the next.
                            if parsed {
                                let _ = server.read(&mut down).await;
                                cut.store(true, Ordering::SeqCst);
                                return;
                            }
                            parsed = up[..n].windows(SENDS.len()).any(|w| w == SENDS);
                        }
                        n = server.read(&mut down) => {
                            let Ok(n @ 1..) = n else { return };
                            client.write_all(&down[..n]).await.unwrap();
                        }
                    }
                }
            });
        }
    });
    local
}

#[tokio::test]
async fn a_connection_lost_after_the_signal_says_it_may_have_been_sent() {
    let Some(c) = cluster() else { return };
    let _own = database(c, "mc_signal_lost", &[]).await;
    let (t, log) = started().await;
    let mut me = t.tab(&t.browser().await).await;
    let cut = Arc::new(AtomicBool::new(false));
    let mut fields = on(c, "mc_signal_lost");
    fields["port"] = json!(cutting_relay(c.port, Arc::clone(&cut)).await);
    let profile = my_profile(&mut me, "lost", fields).await;
    let conn = connected(&mut me, &profile).await;
    let victim = session(c, APP, "mc_signal_lost", "lost victim").await;
    run(&*victim, "SELECT 1").await.unwrap();
    let s = seen(&mut me, &conn, "lost victim", |s| s["state"] == "idle").await;
    let e = confirmed(&mut me, TERMINATE, input(&conn, &s, TERMINATE)).await;
    assert!(cut.load(Ordering::SeqCst), "{e}");
    let words = e["message"].as_str().unwrap_or_default();
    assert!(words.contains("may have been sent"), "{e}");
    assert_eq!(e["retryable"], false);
    assert!(run(&*victim, "SELECT 1").await.is_err(), "it was sent");
    let gone = completions(&log, TERMINATE).await.pop().unwrap();
    assert_ne!(gone.outcome, Outcome::Success);
    assert_eq!(detail(&gone, "pid"), Some(s["pid"].to_string()));
    assert_eq!(detail(&gone, "db_user").as_deref(), Some("app"));
    assert_eq!(detail(&gone, "application").as_deref(), Some("lost victim"));
    // Without a reason: it is not known that nothing was sent.
    assert_eq!(detail(&gone, "reason"), None);

    // The next one cannot be sent at all, and says so.
    let e = confirmed(&mut me, TERMINATE, input(&conn, &s, TERMINATE)).await;
    // The dialog tells the two apart by this.
    assert_eq!(e["retryable"], true, "{e}");
    let last = completions(&log, TERMINATE).await.pop().unwrap();
    assert_eq!(detail(&last, "reason").as_deref(), Some("not_sent"));
}
