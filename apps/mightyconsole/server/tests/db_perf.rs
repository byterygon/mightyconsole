//! `db.perf.*` (DOC-19 §6, TSK-76) on a real PostgreSQL: who waits for whom, what the login may not
//! see, sizes under a lock, and the sample subscription. The cluster is the one of [`crate::db`],
//! shared with tests that run at the same time: sessions are found by their database.

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::db::*;
use crate::db_catalogue::{ask, connected, database, done, my_profile, on};
use crate::support::*;
use ambidex::Code;
use db_driver::Connection;
use db_driver_postgres::AccessMode;
use mightyconsole_server::StartOptions;
use mightyconsole_server::core::route::Via;
use mightyconsole_server::tools::db::open;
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
        let e = ask(&mut me, "db.perf.sample", input).await;
        assert_eq!(
            (&e["kind"], &e["field"]),
            (&json!("Invalid"), &json!("everyMs")),
            "{e}"
        );
    }

    let input = json!({ "connId": conn, "everyMs": 2000 });
    me.call(1, "db.perf.sample", input.clone()).await;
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
    me.call(2, "db.perf.sample", input).await;
    me.event(2, |_| true).await;
    done(&mut me, "db.disconnect", json!({ "connId": conn })).await;
    not_found_connection(&me.error(2, Code::NotFound).await);
    for procedure in ["sample", "activity", "locks", "tables", "indexes"] {
        let e = ask(
            &mut me,
            &format!("db.perf.{procedure}"),
            json!({ "connId": conn }),
        )
        .await;
        assert_eq!(e["kind"], "NotFound", "{procedure}: {e}");
    }
}
