//! PostGIS (TSK-66) against the test lab's database: `db.map.detect` and the type names of a
//! result's columns. Needs `pnpm --filter @byterygon/mightyconsole lab up db`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration db_lab::`.
#![cfg(feature = "lab-tests")]

use db_driver::{Connection, ExecuteOptions, NextItem, OperationId};
use db_driver_postgres::AccessMode;
use mightyconsole_server::core::{random_id, route::Via};
use mightyconsole_server::tools::db::open;
use security_types::TargetRef;
use serde_json::{Value, json};

use crate::db::answer;
use crate::db_catalogue::{done, header_of};
use crate::db_table_map::tile;
use crate::support::*;

fn generated(name: &str) -> String {
    let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../lab/.generated");
    std::fs::read_to_string(dir.join(name))
        .unwrap_or_else(|e| panic!("lab/.generated/{name}: {e}: run `lab up db` first"))
}

/// The lab's read-only login.
fn reader() -> Value {
    serde_json::from_str::<Value>(&generated("credentials.json")).unwrap()["db"]["readOnly"].clone()
}

fn fields(database: &str) -> Value {
    json!({ "engine": "postgresql", "host": "127.0.0.1", "port": 15432, "database": database,
            "user": reader()["user"], "applicationName": "Mightyconsole",
            "tls": { "enabled": true, "caPem": generated("db/ca.pem"), "serverName": "localhost" } })
}

async fn connected(tab: &mut Tab, database: &str) -> Value {
    let password = json!({ "password": reader()["password"] });
    let profile = tab
        .store_profile("db", database, fields(database), password)
        .await;
    done(tab, "db.connect", json!({ "profileId": profile })).await["connId"].clone()
}

/// The lab's superuser on `database`, who may install an extension.
async fn superuser(database: &str) -> Box<dyn Connection> {
    let mut p = fields(database);
    p["name"] = json!("lab");
    p["user"] = json!("postgres");
    p["password"] = json!(generated("db/postgres-password").trim());
    open(
        serde_json::from_value(p).unwrap(),
        &TargetRef::new("profile", "P1"),
        Via::Direct,
        AccessMode::ReadWrite,
    )
    .await
    .unwrap()
}

async fn run(conn: &dyn Connection, sql: &str) {
    let id = OperationId(random_id());
    let end = async {
        let mut stream = conn.execute(&id, sql, ExecuteOptions::default()).await?;
        while !matches!(stream.next().await?, Some(NextItem::Finished(_)) | None) {}
        Ok::<_, db_driver::DbError>(())
    };
    end.await.unwrap_or_else(|e| panic!("{sql}: {e:?}"));
}

#[tokio::test]
async fn lab_postgis_columns_and_their_types_are_found() {
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let conn = connected(&mut me, "lab").await;
    let mut detect = async |schema: Value| {
        done(
            &mut me,
            "db.map.detect",
            json!({ "connId": conn, "schema": schema }),
        )
        .await
    };
    let geo = json!([
        { "schema": "geo", "table": "parcels", "column": "geom", "kind": "geometry",
          "type": "POLYGON", "srid": 3857 },
        { "schema": "geo", "table": "places", "column": "geom", "kind": "geometry",
          "type": "POINT", "srid": 4326 },
    ]);
    let all = detect(Value::Null).await;
    assert!(all["postgis"].as_str().unwrap().starts_with("3."), "{all}");
    assert_eq!(all["columns"], geo);
    assert_eq!(detect(json!("geo")).await["columns"], geo);
    let none = detect(json!("shop")).await;
    assert_eq!(
        (&none["postgis"], &none["columns"]),
        (&all["postgis"], &json!([]))
    );

    // The grid's header says the shape and SRID of a declared column, and the bare type of an
    // expression.
    let header = header_of(&mut me, &conn, "SELECT geom FROM geo.places").await;
    assert_eq!(
        (&*header["pg.type_name"], &*header["pg.postgis"]),
        ("geometry(Point,4326)", "geometry")
    );
    let sql = "SELECT NULL::geography";
    let header = header_of(&mut me, &conn, sql).await;
    assert_eq!(
        (&*header["pg.type_name"], &*header["pg.postgis"]),
        ("geography", "geography")
    );
    // An array of geometries is not one.
    let sql = "SELECT array_agg(geom) FROM geo.places";
    let header = header_of(&mut me, &conn, sql).await;
    assert_eq!(header["pg.type_name"], "geometry[]");
    assert!(!header.contains_key("pg.postgis"));
}

/// The table map (TSK-74) over the lab's tables, as its read-only login.
#[tokio::test]
async fn lab_a_tables_shapes_come_as_tiles() {
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let conn = connected(&mut me, "lab").await;
    for (table, srid, kind, count) in [("places", 4326, 1, 4), ("parcels", 3857, 3, 20)] {
        let input = json!({ "connId": conn, "schema": "geo", "table": table });
        let open = done(&mut me, "db.map.openTable", input).await;
        assert_eq!(
            (&open["column"], &open["srid"]),
            (&json!("geom"), &json!(srid))
        );
        assert!(open["bounds"].is_array(), "{open}");
        let world = tile(&mut me, &conn, &open["mapId"], [0, 0, 0]).await;
        let (shapes, full) = world.unwrap();
        assert_eq!((shapes.len(), full), (count, false));
        // A parcel is smaller than a pixel of the whole world: a point stands for it.
        assert!(
            shapes.iter().all(|(k, _)| *k == kind || *k == 1),
            "{shapes:?}"
        );
        let input = json!({ "connId": conn, "mapId": open["mapId"], "key": shapes[0].1 });
        let row = done(&mut me, "db.map.row", input).await;
        assert!(!row["fields"].as_array().unwrap().is_empty(), "{row}");
    }
}

/// PostGIS installed in a schema whose name must be quoted (PostgreSQL allows no quote character in
/// the name of an extension's schema; `identifier`'s own test has one), beside a user's own `geometry` type and
/// `geometry_columns` table, and a table the login may not read.
#[tokio::test]
async fn lab_postgis_in_an_oddly_named_schema() {
    let own = superuser("postgres").await;
    let database = "mc_postgis_odd";
    let drop = format!("DROP DATABASE IF EXISTS {database} WITH (FORCE)");
    run(&*own, &drop).await;
    run(
        &*own,
        &format!("CREATE DATABASE {database} TEMPLATE template0"),
    )
    .await;
    let odd = superuser(database).await;
    for sql in [
        r#"CREATE SCHEMA "Bản đồ.X""#,
        r#"CREATE EXTENSION postgis SCHEMA "Bản đồ.X""#,
        "CREATE TYPE public.geometry AS (x float8)",
        "CREATE TABLE public.geometry_columns (f_table_schema text, f_table_name text, \
           f_geometry_column text, coord_dimension int, srid int, type text)",
        "INSERT INTO public.geometry_columns VALUES ('public', 'decoy', 'g', 2, 1, 'POINT')",
        r#"CREATE TABLE public."Điểm" ("Vị.trí" "Bản đồ.X".geography(PointZ, 4326), own public.geometry)"#,
        r#"CREATE TABLE public.closed (g "Bản đồ.X".geometry(Point, 4326))"#,
        r#"GRANT USAGE ON SCHEMA "Bản đồ.X" TO lab_ro"#,
        r#"GRANT SELECT ON ALL TABLES IN SCHEMA "Bản đồ.X", public TO lab_ro"#,
        "REVOKE ALL ON public.closed FROM lab_ro",
        r#"CREATE TABLE public.checked (g "Bản đồ.X".geometry CHECK (g IS NOT NULL))"#,
    ] {
        run(&*odd, sql).await;
    }
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let conn = connected(&mut me, database).await;
    let detect = json!({ "connId": conn });
    let mut expected = json!([
        { "schema": "public", "table": "Điểm", "column": "Vị.trí", "kind": "geography",
          "type": "PointZ", "srid": 4326 },
    ]);
    let found = done(&mut me, "db.map.detect", detect.clone()).await;
    assert_eq!(found["columns"], expected, "{found}");
    // Allowed, the other table is there too: it was the right that hid it.
    run(&*odd, "GRANT SELECT ON public.closed TO lab_ro").await;
    expected.as_array_mut().unwrap().push(json!(
        { "schema": "public", "table": "closed", "column": "g", "kind": "geometry",
          "type": "POINT", "srid": 4326 }
    ));
    let mut found = done(&mut me, "db.map.detect", detect.clone()).await["columns"].clone();
    let by_table = |c: &Value| c["table"].as_str().unwrap().to_owned();
    found.as_array_mut().unwrap().sort_by_key(by_table);
    expected.as_array_mut().unwrap().sort_by_key(by_table);
    assert_eq!(found, expected);

    let header = header_of(&mut me, &conn, r#"SELECT "Vị.trí" FROM public."Điểm""#).await;
    assert_eq!(
        (&*header["pg.type_name"], &*header["pg.postgis"]),
        (r#""Bản đồ.X".geography(PointZ,4326)"#, "geography")
    );
    let header = header_of(&mut me, &conn, r#"SELECT own FROM public."Điểm""#).await;
    assert_eq!(header["pg.type_name"], "geometry");
    assert!(!header.contains_key("pg.postgis"), "{header:?}");

    // PostGIS's views print the check constraints of a table with such a column that the login may
    // read: one that is locked ends the read soon, with an error that says why.
    run(&*odd, "GRANT SELECT ON public.checked TO lab_ro").await;
    run(&*odd, "BEGIN").await;
    run(&*odd, "LOCK TABLE public.checked IN ACCESS EXCLUSIVE MODE").await;
    let started = std::time::Instant::now();
    me.call(9, "db.map.detect", detect.clone()).await;
    let e = answer(&mut me, 9).await;
    assert_eq!(e["remote"]["code"], "55P03", "{e}");
    assert!(started.elapsed() < std::time::Duration::from_secs(8));
    run(&*odd, "ROLLBACK").await;
    done(&mut me, "db.map.detect", detect).await;

    drop_after(odd, me, &*own, &drop).await;
}

/// Leaves the lab as it was.
async fn drop_after(odd: Box<dyn Connection>, me: Tab, own: &dyn Connection, sql: &str) {
    std::mem::drop(odd);
    me.disconnect().await;
    run(own, sql).await;
}

#[tokio::test]
async fn lab_statements_come_from_the_extension() {
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let conn = connected(&mut me, "lab").await;
    // The other sorts are the same statement with another ORDER BY.
    for sort in [
        "totalTime",
        "meanTime",
        "calls",
        "rows",
        "blocksHit",
        "blocksRead",
    ] {
        let input = json!({ "connId": conn, "sort": sort });
        let out = done(&mut me, "db.perf.statements", input).await;
        assert_eq!(out["status"], "ready", "{out}");
        assert_eq!(out["database"], "lab");
        let first = &out["statements"][0];
        assert!(first["calls"].as_u64().unwrap() >= 1, "{out}");
        // A text, or said to be hidden from this login.
        assert_eq!(
            first["query"].is_string(),
            first["hidden"] == false,
            "{first}"
        );
    }
}
