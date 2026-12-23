//! `db.perf.*` (DOC-19 §6, TSK-76) on a real PostgreSQL: who waits for whom, what the login may not
//! see, sizes under a lock, and the sample subscription. The cluster is the one of [`crate::db`],
//! shared with tests that run at the same time: sessions are found by their database.

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::db::*;
use crate::db_catalogue::{ask, connected, database, done, my_profile, on, own_rows};
use crate::support::*;
use ambidex::Code;
use db_driver::Connection;
use db_driver_postgres::AccessMode;
use mightyconsole_server::StartOptions;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::db::{open, perf};
use security_types::MemoryAuditLog;
use serde_json::{Value, json};

/// A session of `login` on the database `name`, beside the tool's own.
async fn session(c: &Cluster, login: (&str, &str), name: &str) -> Box<dyn Connection> {
    let mut p = profile(c, login, false);
    p.database = name.to_owned();
    open(p, &target(), Via::Direct, AccessMode::ReadWrite)
        .await
        .unwrap()
}

/// The sessions of `activity` on the database `name`.
fn sessions<'a>(activity: &'a Value, name: &str) -> Vec<&'a Value> {
    activity["sessions"]
        .as_array()
        .unwrap_or_else(|| panic!("{activity}"))
        .iter()
        .filter(|s| s["database"] == name)
        .collect()
}

/// The one whose query has `text`, once it waits for a lock.
async fn waiting(tab: &mut Tab, conn: &Value, name: &str, text: &str) -> Value {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        let all = done(tab, "db.perf.activity", json!({ "connId": conn })).await;
        let found = sessions(&all, name).into_iter().find(|s| {
            s["query"].as_str().is_some_and(|q| q.contains(text)) && s["blockedBy"] != json!([])
        });
        if let Some(found) = found {
            return found.clone();
        }
        assert!(Instant::now() < deadline, "nobody waits: {all}");
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

const SHOP: [&str; 5] = [
    "CREATE TABLE public.orders (id int PRIMARY KEY, note text)",
    "INSERT INTO public.orders SELECT g, repeat('n', 100) FROM generate_series(1, 5000) g",
    "CREATE INDEX orders_note ON public.orders (note)",
    "CREATE TABLE public.private_things (id int)",
    "GRANT ALL ON public.orders TO app",
];

#[tokio::test]
async fn the_blocking_chain_the_locks_and_what_the_login_may_not_see() {
    let Some(c) = cluster() else { return };
    let holder = database(c, "mc_perf_locks", &SHOP).await;
    let log = Arc::new(MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "perf", on(c, "mc_perf_locks")).await;
    let conn = connected(&mut me, &profile).await;
    let input = json!({ "connId": conn });

    // `postgres` holds a row, and two sessions of the connection's own login queue for it.
    run(&*holder, "BEGIN").await.unwrap();
    run(
        &*holder,
        "UPDATE public.orders SET note = 'holder-secret' WHERE id = 1",
    )
    .await
    .unwrap();
    let first = session(c, APP, "mc_perf_locks").await;
    let second = session(c, APP, "mc_perf_locks").await;
    let watch = async {
        let one = waiting(&mut me, &conn, "mc_perf_locks", "first-secret").await;
        assert_eq!(
            (
                &one["hidden"],
                &one["state"],
                &one["user"],
                &one["waitType"]
            ),
            (
                &json!(false),
                &json!("active"),
                &json!("app"),
                &json!("Lock")
            ),
            "{one}"
        );
        let all = done(&mut me, "db.perf.activity", input.clone()).await;
        let blocker = sessions(&all, "mc_perf_locks")
            .into_iter()
            .find(|s| one["blockedBy"] == json!([s["pid"]]))
            .unwrap_or_else(|| panic!("no blocker of {one} in {all}"));
        // Another role's session: listed, and said to be hidden.
        assert_eq!(
            (&blocker["hidden"], &blocker["user"]),
            (&json!(true), &json!("postgres")),
            "{blocker}"
        );
        for field in ["query", "state", "waitType", "queryAgeMs"] {
            assert!(blocker.get(field).is_none(), "{field}: {blocker}");
        }

        let locks = done(&mut me, "db.perf.locks", input.clone()).await;
        let mine = |granted: bool| {
            locks["locks"]
                .as_array()
                .unwrap()
                .iter()
                .find(|l| {
                    l["pid"] == one["pid"]
                        && l["granted"] == granted
                        && (!granted || l["object"] == "public.orders")
                })
                .unwrap_or_else(|| panic!("{granted}: {locks}"))
        };
        assert_eq!(mine(false)["blockedBy"], one["blockedBy"]);
        assert_eq!(mine(true)["mode"], "RowExclusiveLock");

        // The second waits behind the first or behind the holder; either way it is in the tree.
        waiting(&mut me, &conn, "mc_perf_locks", "second-secret").await;
        run(&*holder, "ROLLBACK").await.unwrap();
    };
    let later = async {
        tokio::time::sleep(Duration::from_millis(300)).await;
        run(
            &*second,
            "UPDATE public.orders SET note = 'second-secret' WHERE id = 1",
        )
        .await
    };
    let (a, b, ()) = tokio::join!(
        run(
            &*first,
            "UPDATE public.orders SET note = 'first-secret' WHERE id = 1",
        ),
        later,
        watch
    );
    a.unwrap();
    b.unwrap();

    // No statement of another session is in the audit log (DOC-33 §6).
    let written = format!("{:?}", log.entries());
    assert!(!written.is_empty());
    for secret in ["holder-secret", "first-secret", "second-secret"] {
        assert!(!written.contains(secret), "{secret}");
    }
}

#[tokio::test]
async fn tables_indexes_and_the_views_with_nothing_to_show() {
    let Some(c) = cluster() else { return };
    let own = database(c, "mc_perf_tables", &SHOP).await;
    for sql in [
        // Half of the rows go: the space stays.
        "DELETE FROM public.orders WHERE id % 2 = 0",
        "VACUUM ANALYZE public.orders",
        "ANALYZE public.private_things",
    ] {
        run(&*own, sql).await.unwrap();
    }
    let t = start_with(None, StartOptions::default()).await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "perf", on(c, "mc_perf_tables")).await;
    let conn = connected(&mut me, &profile).await;
    let input = json!({ "connId": conn });
    let named = |of: &Value, name: &str| {
        of.as_array()
            .unwrap_or_else(|| panic!("{of}"))
            .iter()
            .find(|t| t["name"] == name)
            .unwrap_or_else(|| panic!("no {name}: {of}"))
            .clone()
    };

    let tables = done(&mut me, "db.perf.tables", input.clone()).await;
    assert_eq!(tables["total"], 2, "{tables}");
    let orders = named(&tables["tables"], "orders");
    assert!(orders["sizeBytes"].as_u64().unwrap() > 500_000, "{orders}");
    let bloat = orders["bloat"].as_f64().unwrap();
    assert!((0.3..0.7).contains(&bloat), "{orders}");
    assert_eq!(orders["bloatHidden"], false);
    // The login may not read it: its size is known, its bloat is hidden, not zero.
    let private = named(&tables["tables"], "private_things");
    assert_eq!(private["bloatHidden"], true, "{private}");
    assert!(private.get("bloat").is_none(), "{private}");
    let indexes = done(&mut me, "db.perf.indexes", input.clone()).await;
    assert_eq!(indexes["total"], 2, "{indexes}");
    assert_eq!(named(&indexes["indexes"], "orders_pkey")["unique"], true);
    let unused = named(&indexes["indexes"], "orders_note");
    assert_eq!(
        (&unused["unique"], &unused["valid"], &unused["table"]),
        (&json!(false), &json!(true), &json!("orders"))
    );

    // A table somebody holds has no size, and nothing waits for it.
    run(&*own, "BEGIN").await.unwrap();
    run(&*own, "LOCK TABLE public.orders IN ACCESS EXCLUSIVE MODE")
        .await
        .unwrap();
    let started = Instant::now();
    let held = done(&mut me, "db.perf.tables", input.clone()).await;
    let held = named(&held["tables"], "orders");
    assert!(held.get("sizeBytes").is_none(), "{held}");
    assert!(started.elapsed() < Duration::from_millis(1500));
    run(&*own, "ROLLBACK").await.unwrap();

    // Without the extension the answer says so, and nothing was created.
    let statements = json!({ "connId": conn, "sort": "totalTime" });
    let answer = done(&mut me, "db.perf.statements", statements).await;
    assert_eq!(
        answer,
        json!({ "status": "notInstalled", "database": "mc_perf_tables", "statements": [], "total": 0 })
    );
    assert_eq!(
        done(&mut me, "db.perf.replication", input.clone()).await,
        json!({ "inRecovery": false, "replicas": [] })
    );
    let progress = done(&mut me, "db.perf.progress", input).await;
    assert!(progress["tasks"].is_array(), "{progress}");
}

/// A version of the extension from before `pg_stat_statements_info`, in a schema where another role
/// may create: what that role puts there under the extension's names is not read.
#[tokio::test]
async fn only_what_the_statistics_extension_owns_is_read() {
    let Some(c) = cluster() else { return };
    let own = database(c, "mc_perf_planted", &[]).await;
    let available = "SELECT 1 FROM pg_available_extension_versions \
                     WHERE name = 'pg_stat_statements' AND version = '1.7'";
    if own_rows(&*own, available).await == 0 {
        eprintln!("skipping: the server has no pg_stat_statements 1.7");
        return;
    }
    for sql in [
        "CREATE EXTENSION pg_stat_statements VERSION '1.7'",
        "CREATE FUNCTION public.fires() RETURNS timestamptz LANGUAGE plpgsql AS $$BEGIN RAISE 'trap'; END$$",
        "CREATE VIEW public.pg_stat_statements_info AS SELECT public.fires() AS stats_reset",
        "GRANT SELECT ON public.pg_stat_statements_info TO PUBLIC",
    ] {
        run(&*own, sql).await.unwrap();
    }
    let t = start_with(None, StartOptions::default()).await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "planted", on(c, "mc_perf_planted")).await;
    let conn = connected(&mut me, &profile).await;
    let input = json!({ "connId": conn, "sort": "calls" });
    // Not loaded, when the server does not preload the library.
    let out = done(&mut me, "db.perf.statements", input.clone()).await;
    assert_ne!(out["status"], "notInstalled", "{out}");
    assert!(out.get("resetMs").is_none(), "{out}");

    // The function itself, when it is not the extension's.
    let leave = "ALTER EXTENSION pg_stat_statements DROP FUNCTION pg_stat_statements(boolean)";
    run(&*own, leave).await.unwrap();
    let e = ask(&mut me, "db.perf.statements", input).await;
    assert!(e["message"].as_str().unwrap().contains("too old"), "{e}");
}

#[tokio::test]
async fn samples_come_at_the_interval_until_the_connection_ends() {
    let Some(c) = cluster() else { return };
    let own = database(c, "mc_perf_sample", &SHOP).await;
    let t = start_with(None, StartOptions::default()).await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "perf", on(c, "mc_perf_sample")).await;
    let conn = connected(&mut me, &profile).await;

    for ms in [0, 1_999, 60_001] {
        let input = json!({ "connId": conn, "everyMs": ms });
        me.subscribe(ms, "db.perf.sample", input).await;
        let e = me.error(ms, Code::InvalidArgument).await.details.unwrap();
        assert_eq!(
            (&e["kind"], &e["field"]),
            (&json!("Invalid"), &json!("everyMs")),
            "{e}"
        );
    }

    let input = json!({ "connId": conn, "everyMs": 2000 });
    me.subscribe(1, "db.perf.sample", input.clone()).await;
    let first = me.event(1, |_| true).await;
    assert_eq!(first["database"], "mc_perf_sample");
    assert!(first["sizeBytes"].as_u64().unwrap() > 1_000_000, "{first}");
    assert!(first["startedMs"].as_i64() < first["atMs"].as_i64());
    assert!(first["connections"].as_u64().unwrap() >= 2, "{first}");
    assert!(first["maxConnections"].as_u64().unwrap() >= 2);
    for _ in 0..5 {
        run(&*own, "SELECT count(*) FROM public.orders")
            .await
            .unwrap();
    }
    let started = Instant::now();
    let second = me.event(1, |_| true).await;
    assert!(started.elapsed() > Duration::from_millis(1000));
    let step = second["atMs"].as_i64().unwrap() - first["atMs"].as_i64().unwrap();
    assert!(step >= 1500, "{step}");
    // Counters only grow while nobody resets them; the size is the first one's.
    for counter in ["commits", "blocksHit", "rowsReturned"] {
        assert!(
            second[counter].as_u64() >= first[counter].as_u64(),
            "{counter}: {first} {second}"
        );
    }
    assert_eq!(second["sizeBytes"], first["sizeBytes"]);

    // Unsubscribed, it asks no more; the connection still answers.
    me.cancel(1).await;
    me.error(1, Code::Cancelled).await;
    done(&mut me, "db.perf.activity", json!({ "connId": conn })).await;

    // A closed connection ends the subscription, and refuses the reads.
    me.subscribe(2, "db.perf.sample", input).await;
    me.event(2, |_| true).await;
    done(&mut me, "db.disconnect", json!({ "connId": conn })).await;
    not_found_connection(&me.error(2, Code::NotFound).await);
    for procedure in ["activity", "locks", "tables", "indexes"] {
        let e = ask(
            &mut me,
            &format!("db.perf.{procedure}"),
            json!({ "connId": conn }),
        )
        .await;
        assert_eq!(e["kind"], "NotFound", "{procedure}: {e}");
    }
}

/// PostgreSQL gives the query of another database as its bytes: `é` in LATIN1 is no UTF-8.
#[tokio::test]
async fn a_query_in_another_encoding_does_not_break_the_list() {
    let Some(c) = cluster() else { return };
    let own = database(c, "mc_perf_utf8", &SHOP).await;
    // An external server may have it already.
    let _ = run(
        &*own,
        "CREATE DATABASE mc_perf_latin1 ENCODING 'LATIN1' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0",
    )
    .await;
    let t = start_with(None, StartOptions::default()).await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "perf", on(c, "mc_perf_utf8")).await;
    let conn = connected(&mut me, &profile).await;
    let latin1 = session(c, APP, "mc_perf_latin1").await;
    let utf8 = session(c, APP, "mc_perf_utf8").await;
    run(&*latin1, r"SELECT 'café', 'a\b'").await.unwrap();
    run(&*utf8, r"SELECT 'café', 'a\b'").await.unwrap();

    let all = done(&mut me, "db.perf.activity", json!({ "connId": conn })).await;
    let of = |name: &str| {
        sessions(&all, name)
            .into_iter()
            .find_map(|s| s["query"].as_str().filter(|q| q.contains("caf")))
            .unwrap_or_else(|| panic!("{name}: {all}"))
            .to_owned()
    };
    assert_eq!(of("mc_perf_latin1"), r"SELECT 'caf\351', 'a\b'");
    assert_eq!(of("mc_perf_utf8"), r"SELECT 'café', 'a\b'");

    // Every read works from a database that is not UTF-8.
    let profile = my_profile(&mut me, "latin1", on(c, "mc_perf_latin1")).await;
    let conn = connected(&mut me, &profile).await;
    for procedure in [
        "activity",
        "locks",
        "tables",
        "indexes",
        "replication",
        "progress",
    ] {
        let input = json!({ "connId": conn });
        done(&mut me, &format!("db.perf.{procedure}"), input).await;
    }
    let statements = json!({ "connId": conn, "sort": "calls" });
    done(&mut me, "db.perf.statements", statements).await;
    me.subscribe(1, "db.perf.sample", json!({ "connId": conn }))
        .await;
    me.event(1, |_| true).await;
}

/// A read that takes longer than the interval: the next one waits for it, and then the interval.
#[tokio::test]
async fn a_slow_sample_does_not_pile_up() {
    let Some(c) = cluster() else { return };
    let own = database(c, "mc_perf_slow", &SHOP).await;
    let t = start_with(None, StartOptions::default()).await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "perf", on(c, "mc_perf_slow")).await;
    let conn = connected(&mut me, &profile).await;
    me.subscribe(
        1,
        "db.perf.sample",
        json!({ "connId": conn, "everyMs": 2000 }),
    )
    .await;
    me.event(1, |_| true).await;

    // Holds the view the sample reads, of this database only.
    if let Err(e) = run(&*own, "SET allow_system_table_mods = on").await {
        eprintln!("skipped: PostgreSQL 12 sets it at the start only: {e:?}");
        return;
    }
    for sql in [
        "BEGIN",
        "ALTER VIEW pg_catalog.pg_stat_database SET (security_barrier = false)",
    ] {
        run(&*own, sql).await.unwrap();
    }
    // More than three intervals: one read waits, not three.
    tokio::time::sleep(Duration::from_millis(6_500)).await;
    let watcher = session(c, ("postgres", ""), "mc_perf_slow").await;
    let one_waits = "SELECT 1 / (count(*) = 1)::int FROM pg_stat_activity \
                     WHERE datname = 'mc_perf_slow' AND wait_event_type = 'Lock'";
    run(&*watcher, one_waits).await.unwrap();
    run(&*own, "ROLLBACK").await.unwrap();
    me.event(1, |_| true).await;
    let started = Instant::now();
    me.event(1, |_| true).await;
    assert!(started.elapsed() > Duration::from_millis(1500));
}

#[tokio::test]
async fn an_open_reindex_and_a_dropped_table_do_not_fail_the_list() {
    let Some(c) = cluster() else { return };
    let own = database(
        c,
        "mc_perf_moving",
        &[
            // Without an index of its own: only the one of its TOAST table is held below.
            "CREATE TABLE public.big (v text)",
            "CREATE TABLE public.gone (id int PRIMARY KEY)",
            "CREATE TABLE public.stays (id int PRIMARY KEY)",
        ],
    )
    .await;
    let t = start_with(None, StartOptions::default()).await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "perf", on(c, "mc_perf_moving")).await;
    let conn = connected(&mut me, &profile).await;

    run(&*own, "BEGIN").await.unwrap();
    run(&*own, "REINDEX TABLE public.big").await.unwrap();
    let started = Instant::now();
    let answer = done(&mut me, "db.perf.tables", json!({ "connId": conn })).await;
    assert!(started.elapsed() < Duration::from_millis(1500));
    let sized: Vec<_> = answer["tables"]
        .as_array()
        .unwrap()
        .iter()
        .map(|t| (t["name"].as_str().unwrap(), t["sizeBytes"].is_u64()))
        .collect();
    assert_eq!(sized, [("big", false), ("gone", true), ("stays", true)]);
    run(&*own, "ROLLBACK").await.unwrap();

    // The read lists what its snapshot has; the functions it calls see the table gone.
    let reader = session(c, ("postgres", ""), "mc_perf_moving").await;
    run(&*reader, "BEGIN ISOLATION LEVEL REPEATABLE READ")
        .await
        .unwrap();
    run(&*reader, "SELECT count(*) FROM public.stays")
        .await
        .unwrap();
    run(&*own, "DROP TABLE public.gone").await.unwrap();
    for (sql, list, kept) in perf::relation_statements()
        .iter()
        .zip(["tables", "indexes"])
        .zip([2, 1])
        .map(|((sql, list), kept)| (sql, list, kept))
    {
        // Division by zero unless the dropped one is left out and the others are whole.
        let check = format!(
            "SELECT 1 / (count(*) = {kept} AND bool_and(x ->> 'sizeBytes' IS NOT NULL \
               AND COALESCE(x ->> 'bloatHidden', x ->> 'unique') IS NOT NULL))::int \
             FROM (SELECT json_array_elements(a::json -> '{list}') AS x FROM ({sql}) AS q(a)) l"
        );
        run(&*reader, &check).await.unwrap();
    }
}

/// The size of a very large database takes longer than its limit; one that may not be read takes
/// the same way out.
#[tokio::test]
async fn a_size_that_cannot_be_read_ends_no_sample() {
    let Some(c) = cluster() else { return };
    let own = database(c, "mc_perf_size", &SHOP).await;
    let t = start_with(None, StartOptions::default()).await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, "perf", on(c, "mc_perf_size")).await;
    let conn = connected(&mut me, &profile).await;
    run(&*own, "REVOKE CONNECT ON DATABASE mc_perf_size FROM PUBLIC")
        .await
        .unwrap();
    me.subscribe(
        1,
        "db.perf.sample",
        json!({ "connId": conn, "everyMs": 2000 }),
    )
    .await;
    for _ in 0..2 {
        let sample = me.event(1, |_| true).await;
        assert!(sample.get("sizeBytes").is_none(), "{sample}");
        assert_eq!(sample["database"], "mc_perf_size");
    }
}
