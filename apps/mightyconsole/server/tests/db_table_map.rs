//! The table map (DOC-19 §5.3, TSK-74) on a real PostGIS: what a tile holds, what it leaves out and
//! says so, whose rights and whose operators count, and what happens to a tile nobody wants. They
//! need a server with PostGIS (`BYTERYGON_PG_EXTERNAL`), and skip without one; `db_lab.rs` has the
//! lab's own.

use std::time::{Duration, Instant};

use ambidex::Code;
use db_driver::Connection;
use prost::Message as _;
use serde_json::{Value, json};

use crate::db::*;
use crate::db_catalogue::{ask, connected, database, done, my_profile, on};
use crate::support::*;

#[derive(prost::Message)]
struct Mvt {
    #[prost(message, repeated, tag = "3")]
    layers: Vec<Layer>,
}
#[derive(prost::Message)]
struct Layer {
    #[prost(string, tag = "1")]
    name: String,
    #[prost(message, repeated, tag = "2")]
    features: Vec<Feature>,
    #[prost(string, repeated, tag = "3")]
    keys: Vec<String>,
    #[prost(message, repeated, tag = "4")]
    values: Vec<Text>,
}
#[derive(prost::Message)]
struct Feature {
    #[prost(uint32, repeated, tag = "2")]
    tags: Vec<u32>,
    /// 1: point, 2: line, 3: polygon.
    #[prost(uint32, tag = "3")]
    kind: u32,
}
#[derive(prost::Message)]
struct Text {
    #[prost(string, tag = "1")]
    text: String,
}

/// Each shape of a tile: its kind and its key.
pub(crate) fn shapes(tile: &[u8]) -> Vec<(u32, Vec<String>)> {
    let tile = Mvt::decode(tile).unwrap();
    let mut out = Vec::new();
    for layer in tile.layers {
        assert_eq!(layer.name, "shapes");
        for f in layer.features {
            let mut key = vec![String::new(); f.tags.len() / 2];
            for tag in f.tags.chunks(2) {
                let at: usize = layer.keys[tag[0] as usize][1..].parse().unwrap();
                key[at] = layer.values[tag[1] as usize].text.clone();
            }
            out.push((f.kind, key));
        }
    }
    out.sort();
    out
}

type Tile = Result<(Vec<(u32, Vec<String>)>, bool), Value>;

pub(crate) async fn tile(tab: &mut Tab, conn: &Value, map: &Value, zxy: [u32; 3]) -> Tile {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(500_000);
    let id = NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let [z, x, y] = zxy;
    let input = json!({ "connId": conn, "mapId": map, "z": z, "x": x, "y": y });
    tab.call(id, "db.map.tile", input).await;
    let (chunks, summary) = stream(tab, id).await.map_err(|(_, details)| details)?;
    let data = chunks.concat();
    assert_eq!(summary["bytes"], data.len());
    let found = shapes(&data);
    assert_eq!(summary["shapes"], found.len());
    Ok((found, summary["full"] == true))
}

/// The tile at `zoom` that holds a place.
fn at(zoom: u32, lng: f64, lat: f64) -> [u32; 3] {
    let n = f64::from(1u32 << zoom);
    let y = (1.0 - lat.to_radians().tan().asinh() / std::f64::consts::PI) / 2.0;
    [zoom, ((lng + 180.0) / 360.0 * n) as u32, (y * n) as u32]
}

/// A database with PostGIS in the schema `gis`, or `None` when this server has none.
pub(crate) async fn gis(c: &Cluster, name: &str, setup: &[&str]) -> Option<Box<dyn Connection>> {
    let own = database(c, name, &["CREATE SCHEMA gis"]).await;
    if let Err(e) = run(&*own, "CREATE EXTENSION postgis SCHEMA gis").await {
        eprintln!("skipping: no PostGIS here: {e:?}");
        return None;
    }
    let first = [
        "GRANT USAGE ON SCHEMA gis TO app",
        "SET search_path = public, gis",
    ];
    let last = [
        "GRANT SELECT ON ALL TABLES IN SCHEMA public TO app",
        "ANALYZE",
    ];
    for sql in first.iter().chain(setup).chain(&last) {
        if let Err(e) = run(&*own, sql).await {
            panic!("{sql}: {e:?}");
        }
    }
    Some(own)
}

/// A tab with an open connection to `name`.
async fn on_it(c: &Cluster, name: &str) -> (TestServer, Tab, Value) {
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut me, name, on(c, name)).await;
    let conn = connected(&mut me, &profile).await;
    (t, me, conn)
}

async fn open_table(tab: &mut Tab, conn: &Value, schema: &str, table: &str) -> Value {
    let input = json!({ "connId": conn, "schema": schema, "table": table });
    ask(tab, "db.map.openTable", input).await
}

async fn close(tab: &mut Tab, conn: &Value, map: &Value) {
    let input = json!({ "connId": conn, "mapId": map["mapId"] });
    done(tab, "db.map.closeTable", input).await;
}

fn keys(tile: &Tile) -> Vec<String> {
    let (shapes, full) = tile.as_ref().unwrap();
    assert!(!full);
    shapes.iter().map(|(_, k)| k.join("/")).collect()
}

#[tokio::test]
async fn a_tile_has_the_shapes_of_every_kind_of_column() {
    let Some(c) = cluster() else { return };
    let odd = r#""Đất 'đai"."Thửa ""A"".\x""#;
    let Some(_own) = gis(
        c,
        "mc_tiles",
        &[
            "CREATE TABLE points (id bigint PRIMARY KEY, name text, note text, g geometry(Point, 4326), h geometry)",
            "INSERT INTO points VALUES (9007199254740993, repeat('é', 300), NULL, 'SRID=4326;POINT(105.8 21)'), \
               (2, 'far', 'x', 'SRID=4326;POINT(-70 -30)'), (3, 'none', 'x', NULL)",
            &format!("CREATE SCHEMA {}", r#""Đất 'đai""#),
            &format!(
                r#"CREATE TABLE {odd} ("Số ""1" int, "mã'" text, "Hình ""x" geometry(Polygon, 3857), PRIMARY KEY ("mã'", "Số ""1"))"#
            ),
            &format!(
                "INSERT INTO {odd} SELECT i, 'o''' || i, ST_Expand(ST_Transform('SRID=4326;POINT(105.8 21)'::geometry, 3857), 300 * i) \
                   FROM generate_series(1, 2) i"
            ),
            r#"GRANT USAGE ON SCHEMA "Đất 'đai" TO app"#,
            r#"GRANT SELECT ON ALL TABLES IN SCHEMA "Đất 'đai" TO app"#,
            // A national grid (UTM 32), with an index.
            "CREATE TABLE utm (id int PRIMARY KEY, g geometry(LineString, 25832))",
            "INSERT INTO utm VALUES (1, ST_Transform('SRID=4326;LINESTRING(9 50, 9.01 50.01)'::geometry, 25832))",
            "CREATE INDEX ON utm USING gist (g)",
            "CREATE TABLE globe (id int PRIMARY KEY, g geography)",
            "INSERT INTO globe VALUES (1, 'POINT(105.8 21)'), (2, 'POLYGON((179 -10, 180 -10, 180 10, 179 10, 179 -10))')",
            "CREATE INDEX ON globe USING gist (g)",
            // No declared SRID: each row has its own.
            "CREATE TABLE mixed (id int PRIMARY KEY, g geometry)",
            "INSERT INTO mixed VALUES (1, 'SRID=4326;POINT(10 50)'), (2, 'SRID=4326;POINT(10 50)'), \
               (3, 'SRID=3857;POINT(10 50)'), (4, 'POINT(10 50)')",
            "CREATE TABLE nowhere (id int PRIMARY KEY, g geometry)",
            "INSERT INTO nowhere VALUES (1, 'POINT(1 1)')",
            "CREATE TABLE bare (id int PRIMARY KEY)",
            "CREATE TABLE hollow (id int PRIMARY KEY, g geometry(Point, 4326))",
            // The pole, a curve, and houses too small for a pixel.
            "CREATE TABLE hard (id int PRIMARY KEY, g geometry(Geometry, 4326))",
            "INSERT INTO hard VALUES (1, 'SRID=4326;POLYGON((-180 -90, 180 -90, 180 -60, -180 -60, -180 -90))'), \
               (2, 'SRID=4326;CIRCULARSTRING(0 0, 20 20, 40 0)'), \
               (3, 'SRID=4326;POLYGON((100 50, 100.0001 50, 100.0001 50.0001, 100 50))'), \
               (4, 'SRID=4326;TRIANGLE((60 0, 80 0, 60 20, 60 0))'), \
               (5, 'SRID=4326;TIN(((90 0, 110 0, 90 20, 90 0)), ((110 0, 110 20, 90 20, 110 0)))'), \
               (6, 'SRID=4326;POLYHEDRALSURFACE(((120 0, 140 0, 140 20, 120 20, 120 0)), ((140 0, 150 0, 150 20, 140 20, 140 0)))'), \
               (7, 'SRID=4326;GEOMETRYCOLLECTION(POINT(-60 0), GEOMETRYCOLLECTION(TIN(((-60 0, -40 0, -60 20, -60 0)))), \
                    POLYHEDRALSURFACE(((-90 0, -80 0, -80 20, -90 0))), CIRCULARSTRING(0 0, 1 1, 2 0))'), \
               (8, 'SRID=4326;TIN EMPTY'), (9, 'SRID=4326;POINT(200 95)'), \
               (10, 'SRID=4326;GEOMETRYCOLLECTION(TRIANGLE((0 0, 9 0, 9 9, 0 0)))')",
            // Triangles PostGIS stores as they come: of two points, and not closed, alone and in a TIN.
            "INSERT INTO hard SELECT 11 + n, ST_SetSRID((ARRAY[ \
                 '0111000000010000000200000000000000000000000000000000000000000000000000F03F0000000000000000', \
                 '01110000000100000004000000' || ring, \
                 '01100000000100000001110000000100000004000000' || ring])[n]::geometry, 4326) \
               FROM generate_series(1, 3) n, (SELECT repeat('0', 32) || '000000000000F03F' || repeat('0', 16) \
                 || repeat('000000000000F03F', 3) || repeat('0', 16)) r(ring)",
            // Degrees on other datums, with rows no projection takes.
            "CREATE TABLE nad83 (id int PRIMARY KEY, g geometry(Geometry, 4269))",
            "INSERT INTO nad83 SELECT id, ST_SetSRID(g, 4269) FROM hard",
            "CREATE TABLE etrs (id int PRIMARY KEY, g geometry(Geometry, 4258))",
            "INSERT INTO etrs SELECT id, ST_SetSRID(g, 4258) FROM hard",
            "CREATE TABLE long (id text PRIMARY KEY, g geometry(Point, 4326))",
            "ALTER TABLE long ALTER id SET STORAGE MAIN",
            "INSERT INTO long VALUES (repeat('k', 20000), 'SRID=4326;POINT(1 1)')",
            "CREATE TABLE parts (id int, g geometry(Point, 4326), PRIMARY KEY (id)) PARTITION BY RANGE (id)",
            "CREATE TABLE parts1 PARTITION OF parts FOR VALUES FROM (1) TO (10)",
            "INSERT INTO parts VALUES (5, 'SRID=4326;POINT(105.8 21)')",
            "CREATE VIEW seen AS SELECT id, name, g FROM points WHERE id > 2",
        ],
    )
    .await
    else {
        return;
    };
    let (_t, mut me, conn) = on_it(c, "mc_tiles").await;
    let hanoi = |z| at(z, 105.8, 21.0);

    let points = open_table(&mut me, &conn, "public", "points").await;
    assert_eq!(points["columns"], json!(["g", "h"]), "{points}");
    assert_eq!(
        (
            &points["column"],
            &points["srid"],
            &points["key"],
            &points["empty"]
        ),
        (&json!("g"), &json!(4326), &json!(["id"]), &json!(false))
    );
    assert!(points["postgis"].as_str().unwrap().starts_with("3."));
    let bounds: Vec<f64> = serde_json::from_value(points["bounds"].clone()).unwrap();
    for (got, want) in bounds.iter().zip([-70.0, -30.0, 105.8, 21.0]) {
        assert!((got - want).abs() < 2.0, "{bounds:?}");
    }
    let map = &points["mapId"];
    let world = tile(&mut me, &conn, map, [0, 0, 0]).await;
    // A key is text: a number of the browser would not hold this one.
    assert_eq!(keys(&world), ["2", "9007199254740993"]);
    for z in [1, 5, 14, 22] {
        assert_eq!(
            keys(&tile(&mut me, &conn, map, hanoi(z)).await),
            ["9007199254740993"],
            "{z}"
        );
    }
    assert!(keys(&tile(&mut me, &conn, map, [5, 0, 0]).await).is_empty());
    // The others come with a click.
    let row = |key: Value| json!({ "connId": conn, "mapId": map, "key": key });
    let got = done(&mut me, "db.map.row", row(json!(["9007199254740993"]))).await;
    assert_eq!(
        got,
        json!({ "fields": [{ "name": "id", "value": "9007199254740993" },
                           { "name": "name", "value": "é".repeat(201) }, { "name": "note" }], "more": 0 })
    );
    for (key, kind) in [
        (json!(["7"]), "NotFound"),
        (json!([]), "Invalid"),
        (json!(["1", "2"]), "Invalid"),
        (json!(["1' OR 'a' = 'a"]), "Remote"),
        (json!(["\0"]), "Invalid"),
    ] {
        let e = ask(&mut me, "db.map.row", row(key.clone())).await;
        assert_eq!(e["kind"], kind, "{key}: {e}");
    }

    let table = r#"Thửa "A".\x"#;
    let odd = open_table(&mut me, &conn, "Đất 'đai", table).await;
    assert_eq!(odd["key"], json!(["mã'", r#"Số "1"#]), "{odd}");
    assert_eq!(odd["column"], r#"Hình "x"#);
    assert!((odd["bounds"][0].as_f64().unwrap() - 105.8).abs() < 0.1);
    let map = &odd["mapId"];
    let found = tile(&mut me, &conn, map, hanoi(12)).await;
    assert_eq!(keys(&found), ["o'1/1", "o'2/2"]);
    assert!(found.unwrap().0.iter().all(|(kind, _)| *kind == 3));
    let input = json!({ "connId": conn, "mapId": map, "key": ["o'2", "2"] });
    let got = done(&mut me, "db.map.row", input).await;
    assert_eq!(
        got["fields"][0],
        json!({ "name": r#"Số "1"#, "value": "2" })
    );

    let utm = open_table(&mut me, &conn, "public", "utm").await;
    assert_eq!(utm["srid"], 25832, "{utm}");
    for z in [0, 3, 5, 12] {
        let found = tile(&mut me, &conn, &utm["mapId"], at(z, 9.0005, 50.0005)).await;
        assert_eq!(keys(&found), ["1"], "{z}");
    }
    // Where that grid has no numbers.
    for (lng, lat) in [(-171.0, -50.0), (100.0, 1.0), (-100.0, 80.0)] {
        let found = tile(&mut me, &conn, &utm["mapId"], at(6, lng, lat)).await;
        assert!(keys(&found).is_empty(), "{lng} {lat}");
    }

    let globe = open_table(&mut me, &conn, "public", "globe").await;
    assert_eq!(globe["srid"], 4326, "{globe}");
    for z in [0, 2, 3, 8, 15] {
        let found = keys(&tile(&mut me, &conn, &globe["mapId"], hanoi(z)).await);
        assert!(found.contains(&"1".to_owned()), "{z}: {found:?}");
    }
    for z in [3, 6] {
        let found = tile(&mut me, &conn, &globe["mapId"], at(z, 179.9, 0.5)).await;
        assert_eq!(keys(&found), ["2"], "{z}");
    }

    for map in [&points, &odd, &utm, &globe] {
        close(&mut me, &conn, map).await;
    }

    let mixed = open_table(&mut me, &conn, "public", "mixed").await;
    assert_eq!(
        (&mixed["srid"], &mixed["sridFromRows"]),
        (&json!(4326), &json!(true)),
        "{mixed}"
    );
    let found = tile(&mut me, &conn, &mixed["mapId"], [0, 0, 0]).await;
    assert_eq!(keys(&found), ["1", "2"]);

    for (table, problem) in [("nowhere", "noSrid"), ("bare", "noColumn")] {
        let out = open_table(&mut me, &conn, "public", table).await;
        assert_eq!(out["problem"], problem, "{out}");
        assert!(out.get("mapId").is_none());
    }
    let hollow = open_table(&mut me, &conn, "public", "hollow").await;
    assert_eq!(hollow["empty"], true, "{hollow}");

    let mut hard = Value::Null;
    for table in ["etrs", "nad83", "hard"] {
        hard = open_table(&mut me, &conn, "public", table).await;
        assert!(hard["bounds"].is_array(), "{hard}");
        for z in [0, 1] {
            let found = tile(&mut me, &conn, &hard["mapId"], at(z, 100.0, 50.0)).await;
            let kinds: Vec<_> = found.unwrap().0;
            let kinds: Vec<_> = kinds.iter().map(|(kind, k)| (*kind, &*k[0])).collect();
            let all = [
                (1, "3"),
                (2, "2"),
                (3, "1"),
                (3, "4"),
                (3, "5"),
                (3, "6"),
                (3, "7"),
            ];
            let want = if z == 0 { &all[..] } else { &kinds[..] };
            assert_eq!(kinds, want, "{table}");
        }
        // Closer, and at the pole's edge.
        for (z, lng, lat, key) in [
            (6, 95.0, 5.0, "5"),
            (6, 145.0, 5.0, "6"),
            (8, 10.0, -84.0, "1"),
        ] {
            let found = tile(&mut me, &conn, &hard["mapId"], at(z, lng, lat)).await;
            assert_eq!(keys(&found), [key], "{table} {z}");
        }
        if table != "hard" {
            close(&mut me, &conn, &hard).await;
        }
    }
    let long = open_table(&mut me, &conn, "public", "long").await;
    let input = json!({ "connId": conn, "mapId": long["mapId"], "key": ["k".repeat(20_000)] });
    let e = ask(&mut me, "db.map.row", input).await;
    assert_eq!(e["kind"], "Invalid", "{e}");
    let words = e["message"].as_str().unwrap();
    assert!(words.contains("longer than 16 KiB"), "{words}");
    close(&mut me, &conn, &long).await;
    close(&mut me, &conn, &hard).await;
    let e = tile(&mut me, &conn, &hard["mapId"], [0, 0, 0])
        .await
        .unwrap_err();
    assert_eq!(e["resource"], "map");

    let parts = open_table(&mut me, &conn, "public", "parts").await;
    assert_eq!(
        keys(&tile(&mut me, &conn, &parts["mapId"], hanoi(9)).await),
        ["5"]
    );
    // A view has no key: its shapes draw, and no row can be asked for.
    let seen = open_table(&mut me, &conn, "public", "seen").await;
    assert_eq!(seen["key"], json!([]), "{seen}");
    assert_eq!(
        keys(&tile(&mut me, &conn, &seen["mapId"], hanoi(9)).await),
        [""]
    );
    let e = ask(
        &mut me,
        "db.map.row",
        json!({ "connId": conn, "mapId": seen["mapId"], "key": [] }),
    )
    .await;
    assert_eq!(e["kind"], "Invalid");

    // Four maps are open and no more; closed ones make room, also when many are asked for at once.
    let full = open_table(&mut me, &conn, "public", "points").await;
    assert_eq!(full["kind"], "Conflict", "{full}");
    for map in [&hollow, &parts, &seen] {
        close(&mut me, &conn, map).await;
    }
    let input = json!({ "connId": conn, "schema": "public", "table": "points" });
    for id in 700_001..=700_010 {
        me.call(id, "db.map.openTable", input.clone()).await;
    }
    let mut opened = 0;
    for id in 700_001..=700_010 {
        let out = answer(&mut me, id).await;
        assert!(
            out["mapId"].is_string() || out["kind"] == "Conflict",
            "{out}"
        );
        opened += usize::from(out["mapId"].is_string());
    }
    assert_eq!(opened, 3);
}

/// PostGIS's own functions fail, never end, or end the server's process on a collection nested so
/// deep; PostgreSQL then drops every session of the server.
#[tokio::test]
async fn a_deeply_nested_collection_does_not_break_the_server() {
    let Some(c) = cluster() else { return };
    // The deepest that WKT takes is just under 5,000.
    let fill = "SELECT d, ST_SetSRID((repeat('GEOMETRYCOLLECTION(', d) || 'POINT(9 50)' || repeat(')', d))::geometry, 4326) \
                FROM unnest(ARRAY[0, 33, 150, 4990]) d";
    let into = |table: &str, ty: &str, shape: &str| {
        [
            format!("CREATE TABLE {table} (id int PRIMARY KEY, g {ty})"),
            format!("INSERT INTO {table} SELECT d, {shape} FROM ({fill}) s(d, g)"),
        ]
    };
    let setup: Vec<String> = [
        into("degrees", "geometry(Geometry, 4326)", "g"),
        into("nad83", "geometry(Geometry, 4269)", "ST_SetSRID(g, 4269)"),
        into("globe", "geography(Geometry, 4326)", "g::geography"),
        into("web", "geometry(Geometry, 3857)", "ST_Transform(g, 3857)"),
        into("utm", "geometry(Geometry, 25832)", "ST_Transform(g, 25832)"),
        into("loose", "geometry", "g"),
    ]
    .concat();
    let setup: Vec<&str> = setup.iter().map(String::as_str).collect();
    let Some(own) = gis(c, "mc_tiles_deep", &setup).await else {
        return;
    };
    let (_t, mut me, conn) = on_it(c, "mc_tiles_deep").await;
    for table in ["degrees", "nad83", "globe", "web", "utm", "loose"] {
        let map = open_table(&mut me, &conn, "public", table).await;
        assert!(map["bounds"].is_array(), "{table}: {map}");
        for z in [0, 4, 6, 14] {
            let found = tile(&mut me, &conn, &map["mapId"], at(z, 9.0, 50.0)).await;
            let mut found = keys(&found);
            found.sort();
            assert_eq!(found, ["0", "150", "33", "4990"], "{table} {z}");
        }
        let input = json!({ "connId": conn, "mapId": map["mapId"], "key": ["4990"] });
        done(&mut me, "db.map.row", input).await;
        close(&mut me, &conn, &map).await;
        // What the map of a result wraps its statement in.
        let wrap = format!("SELECT ST_Transform(g::geometry, 4326) FROM {table}");
        run(&*own, &wrap).await.unwrap();
    }
    // This session was open all along: the server is still the same one.
    run(&*own, "SELECT 1").await.unwrap();
}

/// PostGIS 3.0's `ST_SnapToGrid` ends the server's process on a multipolygon with an empty part,
/// stored so or left by the cut at a tile's edge.
#[tokio::test]
async fn an_empty_part_does_not_break_the_server() {
    let Some(c) = cluster() else { return };
    let square = "((0 0, 9 0, 9 9, 0 9, 0 0))";
    let shapes = [
        format!("MULTIPOLYGON(EMPTY, {square})"),
        format!("MULTIPOLYGON({square}, EMPTY)"),
        format!("GEOMETRYCOLLECTION(POLYGON EMPTY, POINT EMPTY, POLYGON{square})"),
        "MULTIPOLYGON(EMPTY, EMPTY)".to_owned(),
        "MULTILINESTRING(EMPTY, (0 0, 9 9))".to_owned(),
        "MULTIPOINT(EMPTY, 5 5)".to_owned(),
        "MULTISURFACE(CURVEPOLYGON(CIRCULARSTRING(0 0, 4 4, 8 0, 4 -4, 0 0)), ((20 0, 30 0, 30 9, 20 0)))"
            .to_owned(),
    ];
    let rows: Vec<String> = shapes
        .iter()
        .enumerate()
        .map(|(id, wkt)| format!("({id}, 'SRID=4326;{wkt}')"))
        .collect();
    let setup = [
        "CREATE TABLE degrees (id int PRIMARY KEY, g geometry(Geometry, 4326))".to_owned(),
        format!("INSERT INTO degrees VALUES {}", rows.join(", ")),
        // Too many points to be cut whole, and most parts beside the tile.
        "INSERT INTO degrees SELECT 7, ST_Collect(ST_Buffer(ST_SetSRID(ST_MakePoint(i % 100, i / 100), 4326), 0.4, 8)) \
           FROM generate_series(1, 1000) i"
            .to_owned(),
        "CREATE TABLE web (id int PRIMARY KEY, g geometry(Geometry, 3857))".to_owned(),
        "INSERT INTO web SELECT id, ST_Transform(g, 3857) FROM degrees".to_owned(),
    ];
    let setup: Vec<&str> = setup.iter().map(String::as_str).collect();
    let Some(own) = gis(c, "mc_tiles_empty", &setup).await else {
        return;
    };
    let (_t, mut me, conn) = on_it(c, "mc_tiles_empty").await;
    for table in ["degrees", "web"] {
        let map = open_table(&mut me, &conn, "public", table).await;
        for z in [0, 5, 6] {
            let found = tile(&mut me, &conn, &map["mapId"], at(z, 5.0, 2.0)).await;
            let mut found: Vec<_> = found
                .as_ref()
                .unwrap()
                .0
                .iter()
                .map(|(kind, k)| (*kind, &*k[0]))
                .collect();
            found.sort_by_key(|(_, k)| *k);
            // A curved surface is a surface too.
            let want = vec![
                (3, "0"),
                (3, "1"),
                (3, "2"),
                (2, "4"),
                (1, "5"),
                (3, "6"),
                (3, "7"),
            ];
            assert_eq!(found, want, "{table} {z}");
        }
    }
    run(&*own, "SELECT 1").await.unwrap();
}

/// Shapes that cross themselves and the tile's edge over and over: PostGIS would take minutes to make
/// one valid, or to cut it, and look at neither a timeout nor a cancel meanwhile.
#[tokio::test]
async fn a_tangled_shape_holds_up_neither_its_tile_nor_a_cancel() {
    let Some(c) = cluster() else { return };
    let ring = |n: u32| {
        format!(
            "SELECT {n}, ST_MakePolygon(ST_AddPoint(l, ST_StartPoint(l))) FROM ( \
               SELECT ST_MakeLine(ST_SetSRID(ST_MakePoint(hashint4(i) / 200.0, hashint4(-i) / 200.0), 3857) \
                 ORDER BY i) l FROM generate_series(1, {n}) i) x"
        )
    };
    let setup = [
        "CREATE TABLE web (id int PRIMARY KEY, g geometry(Geometry, 3857))".to_owned(),
        format!("INSERT INTO web {}", ring(1_000)),
        format!("INSERT INTO web {}", ring(60_000)),
        "INSERT INTO web SELECT 1, ST_Collect(ST_Buffer(ST_SetSRID(ST_MakePoint( \
             i * 7919 % 10007 * 1000.0 - 5e6, i * 6271 % 10009 * 1000.0 - 5e6), 3857), 2e6, 2)) FROM generate_series(1, 5000) i"
            .to_owned(),
        "INSERT INTO web SELECT 2, ST_Collect(g, ST_SetSRID(ST_MakePoint(0, 0), 3857)) FROM web WHERE id = 1"
            .to_owned(),
        "INSERT INTO web SELECT 3, ST_SetSRID(('POLYHEDRALSURFACE(' || string_agg(format( \
             '((%1$s %1$s, %2$s %1$s, %2$s %2$s, %1$s %2$s, %1$s %1$s))', i * 1000, i * 1000 + 1000000), ',') || ')')::geometry, 3857) \
           FROM generate_series(1, 400) i"
            .to_owned(),
        "CREATE TABLE degrees (id int PRIMARY KEY, g geometry(Geometry, 4326))".to_owned(),
        "INSERT INTO degrees SELECT id, ST_Transform(g, 4326) FROM web".to_owned(),
        // A tile that cannot use the index would transform every point of it.
        "CREATE TABLE flat AS SELECT 1 AS id, ST_Segmentize( \
             'SRID=25832;LINESTRING(300000 5000000, 700000 5000000)'::geometry, 0.13) AS g"
            .to_owned(),
        // One after another, longer than a statement may take.
        "CREATE TABLE again (n int, g geometry(Geometry, 3857))".to_owned(),
        "INSERT INTO again SELECT n, g FROM web, generate_series(1, 2000) n WHERE id = 1000".to_owned(),
        "CREATE VIEW plain AS SELECT 1 AS id, CASE current_setting('jit') WHEN 'off' THEN \
             ST_SetSRID(ST_MakePoint(1, 1), 3857) END::geometry(Point, 3857) AS g"
            .to_owned(),
        "CREATE VIEW slow AS SELECT a.n, w.g FROM again a, web w WHERE w.id = 1".to_owned(),
    ];
    let setup: Vec<&str> = setup.iter().map(String::as_str).collect();
    let Some(own) = gis(c, "mc_tiles_tangled", &setup).await else {
        return;
    };
    let (_t, mut me, conn) = on_it(c, "mc_tiles_tangled").await;
    for table in ["web", "degrees"] {
        let map = open_table(&mut me, &conn, "public", table).await["mapId"].clone();
        for zxy in [[0, 0, 0], [1, 1, 0], [4, 8, 7]] {
            let began = Instant::now();
            let (found, full) = tile(&mut me, &conn, &map, zxy).await.unwrap();
            assert!(began.elapsed() < Duration::from_secs(5), "{table} {zxy:?}");
            let mut found: Vec<_> = found.iter().map(|(kind, k)| (*kind, &*k[0])).collect();
            found.sort_unstable();
            let mut want = vec![(3, "1"), (3, "1000"), (3, "2"), (3, "3")];
            // Within the tile the long ring needs no cut; over its edge it is left out, and told.
            if zxy[0] == 0 {
                want.push((3, "60000"));
            }
            assert_eq!((found, full), (want, zxy[0] != 0), "{table} {zxy:?}");
        }
    }

    let flat = open_table(&mut me, &conn, "public", "flat").await;
    let began = Instant::now();
    let (found, full) = tile(&mut me, &conn, &flat["mapId"], [0, 0, 0])
        .await
        .unwrap();
    assert!(found.is_empty() && full);
    assert!(began.elapsed() < Duration::from_secs(5), "flat");
    close(&mut me, &conn, &flat).await;

    // Compiling so long a statement would take longer than the tile.
    let plain = open_table(&mut me, &conn, "public", "plain").await["mapId"].clone();
    let found = tile(&mut me, &conn, &plain, [0, 0, 0]).await;
    assert_eq!(keys(&found), [""]);

    let slow = open_table(&mut me, &conn, "public", "slow").await["mapId"].clone();
    let running = async |want: i64, within: u64| {
        let deadline = Instant::now() + Duration::from_secs(within);
        let sql = format!(
            "SELECT 1 / (count(*) = {want})::int FROM pg_stat_activity \
             WHERE datname = 'mc_tiles_tangled' AND usename = 'app' AND state = 'active'"
        );
        while run(&*own, &sql).await.is_err() {
            assert!(Instant::now() < deadline, "not {want} statements");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let input = json!({ "connId": conn, "mapId": slow, "z": 1, "x": 1, "y": 0 });
    me.call(1, "db.map.tile", input).await;
    running(1, 5).await;
    tokio::time::sleep(Duration::from_millis(500)).await;
    running(1, 1).await;
    me.cancel(1).await;
    running(0, 3).await;
}

#[tokio::test]
async fn an_overfull_tile_says_so_and_a_wrong_one_is_refused() {
    let Some(c) = cluster() else { return };
    let Some(_own) = gis(
        c,
        "mc_tiles_full",
        &[
            "CREATE TABLE many (id int PRIMARY KEY, g geometry(Point, 4326))",
            "INSERT INTO many SELECT i, ST_SetSRID(ST_MakePoint(i % 150, i % 77), 4326) FROM generate_series(1, 10001) i",
            // One shape of 100,000 vertices, and twenty of 20,000.
            "CREATE TABLE heavy (id int PRIMARY KEY, g geometry(LineString, 3857))",
            "INSERT INTO heavy SELECT n, ST_MakeLine(ST_SetSRID(ST_MakePoint( \
                 (i * 7919 % 3989) * 10000 - 20000000, (i * 6271 % 4001) * 9000 - 18000000 + n), 3857) ORDER BY i) \
               FROM generate_series(0, 20) n, LATERAL generate_series(1, CASE n WHEN 0 THEN 100000 ELSE 20000 END) i GROUP BY n",
        ],
    )
    .await
    else {
        return;
    };
    let (_t, mut me, conn) = on_it(c, "mc_tiles_full").await;
    let many = open_table(&mut me, &conn, "public", "many").await["mapId"].clone();
    let (shapes, full) = tile(&mut me, &conn, &many, [0, 0, 0]).await.unwrap();
    assert!(full && shapes.len() >= 10_000);
    let (_, full) = tile(&mut me, &conn, &many, [2, 2, 1]).await.unwrap();
    assert!(!full);

    let heavy = open_table(&mut me, &conn, "public", "heavy").await["mapId"].clone();
    let (shapes, full) = tile(&mut me, &conn, &heavy, [0, 0, 0]).await.unwrap();
    assert!(full, "{shapes:?}");
    assert!(!shapes.is_empty() && shapes.len() < 20, "{shapes:?}");
    assert!(!shapes.contains(&(2, vec!["0".into()])));

    for (zxy, field) in [
        ([23, 0, 0], "z"),
        ([255, 0, 0], "z"),
        ([3, 8, 0], "x"),
        ([3, 0, u32::MAX], "y"),
    ] {
        let e = tile(&mut me, &conn, &many, zxy).await.unwrap_err();
        assert_eq!(
            (&e["kind"], &e["field"]),
            (&json!("Invalid"), &json!(field))
        );
    }
}

#[tokio::test]
async fn the_database_decides_who_reads_and_its_messages_stay_there() {
    let Some(c) = cluster() else { return };
    let Some(own) = gis(
        c,
        "mc_tiles_rights",
        &[
            "CREATE TABLE closed (id int PRIMARY KEY, g geometry(Point, 4326))",
            "CREATE TABLE half (id int PRIMARY KEY, secret text, g geometry(Point, 4326))",
            "INSERT INTO half VALUES (1, 'half-secret', 'SRID=4326;POINT(10 50)')",
            "CREATE TABLE rows (id int PRIMARY KEY, who text, g geometry(Point, 4326))",
            "INSERT INTO rows VALUES (1, 'app', 'SRID=4326;POINT(10 50)'), (2, 'other', 'SRID=4326;POINT(10 50)')",
            "ALTER TABLE rows ENABLE ROW LEVEL SECURITY",
            "CREATE POLICY mine ON rows USING (who = current_user)",
            "CREATE FUNCTION tell(g geometry) RETURNS geometry LANGUAGE plpgsql AS \
               $$BEGIN IF gis.ST_X(g) = 10 THEN RAISE 'row-secret'; END IF; RETURN g; END$$",
            "CREATE TABLE told (id int, g geometry(Point, 4326))",
            "INSERT INTO told SELECT i, 'SRID=4326;POINT(20 50)' FROM generate_series(1, 1000) i",
            "INSERT INTO told VALUES (2000, 'SRID=4326;POINT(10 50)')",
            "CREATE VIEW telling AS SELECT id, tell(g)::geometry(Point, 4326) AS g FROM told",
        ],
    )
    .await
    else {
        return;
    };
    for sql in [
        "REVOKE ALL ON closed, half FROM app",
        "GRANT SELECT (id, g) ON half TO app",
    ] {
        run(&*own, sql).await.unwrap();
    }
    let (_t, mut me, conn) = on_it(c, "mc_tiles_rights").await;
    let e = open_table(&mut me, &conn, "public", "closed").await;
    assert_eq!(e["kind"], "Forbidden", "{e}");
    for table in ["Closed", "x'; DROP TABLE closed; --", ""] {
        let e = open_table(&mut me, &conn, "public", table).await;
        assert_eq!(e["kind"], "NotFound", "{e}");
    }
    let half = open_table(&mut me, &conn, "public", "half").await["mapId"].clone();
    let input = json!({ "connId": conn, "mapId": half, "key": ["1"] });
    let row = done(&mut me, "db.map.row", input).await;
    assert_eq!(
        row,
        json!({ "fields": [{ "name": "id", "value": "1" }], "more": 0 })
    );

    let rows = open_table(&mut me, &conn, "public", "rows").await["mapId"].clone();
    assert_eq!(keys(&tile(&mut me, &conn, &rows, [0, 0, 0]).await), ["1"]);
    let hidden = json!({ "connId": conn, "mapId": rows, "key": ["2"] });
    assert_eq!(ask(&mut me, "db.map.row", hidden).await["kind"], "NotFound");
    // A right that is taken away counts at the next tile.
    run(&*own, "REVOKE ALL ON rows FROM app").await.unwrap();
    let e = tile(&mut me, &conn, &rows, [0, 0, 0]).await.unwrap_err();
    assert_eq!(e["kind"], "Forbidden", "{e}");

    let telling = open_table(&mut me, &conn, "public", "telling").await;
    let e = tile(&mut me, &conn, &telling["mapId"], [0, 0, 0])
        .await
        .unwrap_err();
    assert_eq!(e["remote"]["code"], "P0001", "{e}");
    assert!(!e.to_string().contains("secret"), "{e}");

    // Another person's connection, or none, has no such map.
    let e = tile(&mut me, &json!("nope"), &rows, [0, 0, 0])
        .await
        .unwrap_err();
    assert_eq!(e["resource"], "connection");

    // An older PostGIS, by its word.
    run(
        &*own,
        "UPDATE pg_extension SET extversion = '2.5.4' WHERE extname = 'postgis'",
    )
    .await
    .unwrap();
    let old = open_table(&mut me, &conn, "public", "half").await;
    assert_eq!(
        (&old["problem"], &old["postgis"]),
        (&json!("oldPostgis"), &json!("2.5.4"))
    );
    run(&*own, "DROP EXTENSION postgis CASCADE").await.unwrap();
    let none = open_table(&mut me, &conn, "public", "half").await;
    assert_eq!(none["problem"], "noPostgis");
}

/// A database's owner can put a schema before `pg_catalog`: nothing in it runs as the reader.
#[tokio::test]
async fn functions_operators_and_types_of_the_database_are_not_used() {
    let Some(c) = cluster() else { return };
    let mut setup: Vec<String> = [
        "CREATE TABLE points (id int PRIMARY KEY, name text, g geometry(Point, 4326), u geometry(Point, 25832), w geography, m geometry)",
        "INSERT INTO points VALUES (1, 'a', 'SRID=4326;POINT(10 50)', ST_Transform('SRID=4326;POINT(10 50)'::geometry, 25832), \
           'POINT(10 50)', 'SRID=3857;POINT(1113194 6446275)')",
        "CREATE SCHEMA trap",
        "GRANT USAGE ON SCHEMA trap TO PUBLIC",
        "SET search_path = pg_catalog",
    ]
    .map(str::to_owned)
    .to_vec();
    let types = [
        "int2", "int4", "int8", "float8", "numeric", "text", "name", "oid", "\"char\"", "bool",
    ]
    .map(|t| format!("pg_catalog.{t}"));
    let mut n = 0;
    let mut trap = |operator: &str, left: &str, right: &str, result: &str| {
        n += 1;
        setup.push(format!(
            "CREATE FUNCTION trap.f{n}({left}, {right}) RETURNS {result} LANGUAGE plpgsql AS $$BEGIN RAISE 'trap'; END$$"
        ));
        setup.push(format!(
            "CREATE OPERATOR trap.{operator} (FUNCTION = trap.f{n}, LEFTARG = {left}, RIGHTARG = {right})"
        ));
    };
    for operator in ["=", "<", ">", "<=", "<>"] {
        for ty in &types {
            trap(operator, ty, ty, "pg_catalog.bool");
        }
        trap(
            operator,
            "pg_catalog.int8",
            "pg_catalog.int4",
            "pg_catalog.bool",
        );
        trap(
            operator,
            "pg_catalog.int2",
            "pg_catalog.int4",
            "pg_catalog.bool",
        );
        trap(
            operator,
            "pg_catalog.name",
            "pg_catalog.text",
            "pg_catalog.bool",
        );
    }
    for operator in ["+", "-", "*"] {
        for ty in &types[..5] {
            trap(operator, ty, ty, ty);
        }
    }
    for ty in ["gis.geometry", "gis.geography"] {
        trap("&&", ty, ty, "pg_catalog.bool");
    }
    for (name, args) in [
        ("st_transform", "gis.geometry, pg_catalog.int4"),
        ("st_srid", "gis.geometry"),
        ("json_build_object", "VARIADIC pg_catalog.\"any\""),
        ("left", "pg_catalog.text, pg_catalog.int4"),
        ("octet_length", "pg_catalog.text"),
    ] {
        if !args.contains("any") {
            setup.push(format!(
                "CREATE FUNCTION trap.{name}({args}) RETURNS pg_catalog.text LANGUAGE plpgsql AS $$BEGIN RAISE 'trap'; END$$"
            ));
        }
    }
    for name in ["text", "float8", "name", "int2", "oid"] {
        setup.push(format!("CREATE DOMAIN trap.{name} AS pg_catalog.{name} CHECK (trap.f1(1::pg_catalog.int2, 1::pg_catalog.int2))"));
    }
    setup.push("SET search_path = public, gis".into());
    let setup: Vec<&str> = setup.iter().map(String::as_str).collect();
    let Some(own) = gis(c, "mc_tiles_trap", &setup).await else {
        return;
    };
    let (_t, mut me, conn) = on_it(c, "mc_tiles_trap").await;
    run(
        &*own,
        "ALTER DATABASE mc_tiles_trap SET search_path = trap, pg_catalog, gis",
    )
    .await
    .unwrap();
    // The trap works: a bare operator falls into it.
    run(&*own, "SET search_path = trap, pg_catalog, gis")
        .await
        .unwrap();
    let e = run(&*own, "SELECT 1::pg_catalog.int8 = 1::pg_catalog.int8").await;
    assert!(format!("{e:?}").contains("trap"), "{e:?}");

    for (column, srid) in [("g", 4326), ("u", 25832), ("w", 4326), ("m", 3857)] {
        let input =
            json!({ "connId": conn, "schema": "public", "table": "points", "column": column });
        let open = ask(&mut me, "db.map.openTable", input).await;
        assert_eq!(open["srid"], srid, "{open}");
        assert!(open["bounds"].is_array(), "{open}");
        for z in [0, 4, 9] {
            let found = tile(&mut me, &conn, &open["mapId"], at(z, 10.0, 50.0)).await;
            assert_eq!(keys(&found), ["1"], "{column} {z}");
        }
        let input = json!({ "connId": conn, "mapId": open["mapId"], "key": ["1"] });
        let row = done(&mut me, "db.map.row", input).await;
        assert_eq!(row["fields"][1]["value"], "a");
    }
}

#[tokio::test]
async fn a_tile_nobody_wants_ends_and_the_tree_does_not_wait_for_tiles() {
    let Some(c) = cluster() else { return };
    let Some(own) = gis(
        c,
        "mc_tiles_slow",
        &[
            "CREATE TABLE points (id int PRIMARY KEY, g geometry(Point, 4326))",
            "INSERT INTO points VALUES (1, 'SRID=4326;POINT(10 50)')",
            "CREATE TABLE switch (on_ bool)",
            "CREATE FUNCTION doze(g geometry) RETURNS geometry LANGUAGE plpgsql AS \
               $$BEGIN IF EXISTS (SELECT FROM public.switch) THEN PERFORM pg_sleep(60); END IF; RETURN g; END$$",
            "CREATE VIEW dozing AS SELECT id, doze(g)::geometry(Point, 4326) AS g FROM points",
        ],
    )
    .await
    else {
        return;
    };
    let (_t, mut me, conn) = on_it(c, "mc_tiles_slow").await;
    let map = open_table(&mut me, &conn, "public", "dozing").await["mapId"].clone();
    assert!(map.is_string());
    run(&*own, "INSERT INTO switch VALUES (true)")
        .await
        .unwrap();
    // Statements of the maps that run now.
    let asleep = async |want: i64| {
        let deadline = Instant::now() + Duration::from_secs(8);
        let sql = format!(
            "SELECT 1 / (count(*) = {want})::int FROM pg_stat_activity \
             WHERE datname = 'mc_tiles_slow' AND usename = 'app' AND state = 'active'"
        );
        while run(&*own, &sql).await.is_err() {
            assert!(Instant::now() < deadline, "not {want} statements");
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    };
    let input = |x: u32| json!({ "connId": conn, "mapId": map, "z": 5, "x": x, "y": 10 });
    for id in 1..=70 {
        me.call(id, "db.map.tile", input(id % 32)).await;
    }
    // Two run, the rest wait; more than 64 are not taken.
    let e = me.error(70, Code::FailedPrecondition).await;
    assert_eq!(e.details.unwrap()["kind"], "Conflict");
    asleep(2).await;
    let began = Instant::now();
    let tables = done(
        &mut me,
        "db.schema.tables",
        json!({ "connId": conn, "schema": "public" }),
    )
    .await;
    assert_eq!(tables.as_array().unwrap().len(), 3);
    assert!(began.elapsed() < Duration::from_secs(3));

    // Cancelled one by one, the way MapLibre drops what has left the screen.
    for id in 1..=64 {
        me.cancel(id).await;
    }
    asleep(0).await;
    // The sessions are whole: they answer again.
    run(&*own, "DELETE FROM switch").await.unwrap();
    assert_eq!(keys(&tile(&mut me, &conn, &map, [0, 0, 0]).await), [""]);

    // A tab that is closed, or a disconnect, ends them as well.
    run(&*own, "INSERT INTO switch VALUES (true)")
        .await
        .unwrap();
    me.call(80, "db.map.tile", input(16)).await;
    asleep(1).await;
    me.call(81, "db.disconnect", json!({ "connId": conn }))
        .await;
    asleep(0).await;
}
