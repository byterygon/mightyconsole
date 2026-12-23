//! Map sources (DOC-33 §8, TSK-75) against a tile server of the test's own, most of the time a
//! hostile one: what is asked of it, what is refused, and what reaches the browser.

use std::io::Write as _;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use ambidex::Code;
use rustls::pki_types::PrivateKeyDer;
use serde_json::{Value, json};
use tokio::io::{AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _};

use crate::support::*;

const PNG: &[u8] = b"\x89PNG\r\n\x1a\n tile";
const SECRET: &str = "s3cret-token";

/// A tile server: what it answers to a path, and the heads of the requests it got.
struct Tiles {
    addr: SocketAddr,
    seen: Arc<Mutex<Vec<String>>>,
}

impl Tiles {
    fn origin(&self) -> String {
        format!("http://{}", self.addr)
    }
    /// The heads of the requests whose path starts with `path`.
    fn asked(&self, path: &str) -> Vec<String> {
        let seen = self.seen.lock().unwrap();
        let start = format!("GET {path}");
        seen.iter()
            .filter(|h| h.starts_with(&start))
            .cloned()
            .collect()
    }
}

type Answers = Arc<dyn Fn(&str) -> Vec<u8> + Send + Sync>;

async fn answer_one<S: AsyncRead + AsyncWrite + Unpin>(
    mut stream: S,
    answers: Answers,
    seen: Arc<Mutex<Vec<String>>>,
) {
    let mut head = Vec::new();
    while !head.ends_with(b"\r\n\r\n") {
        match stream.read_u8().await {
            Ok(b) => head.push(b),
            Err(_) => return,
        }
    }
    let head = String::from_utf8_lossy(&head).into_owned();
    let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
    seen.lock().unwrap().push(head);
    let _ = stream.write_all(&answers(&path)).await;
    let _ = stream.shutdown().await;
}

async fn tiles(answers: impl Fn(&str) -> Vec<u8> + Send + Sync + 'static) -> Tiles {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (seen, answers): (Arc<Mutex<Vec<String>>>, Answers) = (Arc::default(), Arc::new(answers));
    let log = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(answer_one(stream, Arc::clone(&answers), Arc::clone(&log)));
        }
    });
    Tiles { addr, seen }
}

fn http(status: &str, headers: &str, body: &[u8]) -> Vec<u8> {
    let mut out = format!(
        "HTTP/1.1 {status}\r\n{headers}content-length: {}\r\nconnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    out.extend(body);
    out
}
fn ok(body: &[u8]) -> Vec<u8> {
    http("200 OK", "", body)
}
fn to(location: &str) -> Vec<u8> {
    http("302 Found", &format!("location: {location}\r\n"), b"")
}
fn gzip(data: &[u8]) -> Vec<u8> {
    let mut z = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    z.write_all(data).unwrap();
    z.finish().unwrap()
}

fn xyz(url: String, tiles: &str) -> Value {
    json!({ "kind": "map", "address": "xyz", "url": url, "tiles": tiles, "tileSize": 256,
            "minZoom": 0, "maxZoom": 14 })
}

async fn stored(tab: &mut Tab, fields: Value) -> String {
    static NEXT: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);
    let n = NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let secrets = json!({ "headerValues": format!("X-Tile-Key: {SECRET}") });
    tab.store_profile("db", &format!("Tiles {n}"), fields, secrets)
        .await
}

async fn opened(tab: &mut Tab, id: u32, profile: &str) -> Value {
    tab.call(id, "db.map.openSource", json!({ "profileId": profile }))
        .await;
    tab.result(id).await
}

async fn ask(tab: &mut Tab, id: u32, conn: &Value, file: Value) {
    tab.call(
        id,
        "db.map.sourceFile",
        json!({ "connId": conn, "file": file }),
    )
    .await;
}

/// A small file, in one chunk.
async fn file(tab: &mut Tab, id: u32, conn: &Value, file: Value) -> Vec<u8> {
    ask(tab, id, conn, file).await;
    let got = tab.chunk(id).await;
    assert_eq!(tab.stream_end(id).await["bytes"], got.len());
    got
}

fn tile(z: u32) -> Value {
    json!({ "type": "tile", "source": 0, "z": z, "x": 0, "y": 0 })
}

#[tokio::test]
async fn a_hostile_style_leaves_only_what_the_server_may_ask_for() {
    let fonts = tiles(|_| ok(b"\x0a\x00")).await;
    let far = tiles(|_| ok(PNG)).await;
    let (font, evil) = (fonts.origin(), far.origin());
    let evil_host = far.addr.to_string();
    let style = {
        let (font, evil, evil_host) = (font.clone(), evil.clone(), evil_host.clone());
        move |own: &str| {
            json!({
                "version": 8,
                "name": evil, "metadata": { "a": evil }, "imports": [{ "url": evil }],
                "terrain": { "source": "dem" }, "font-faces": { "x": evil },
                "sources": {
                    "a": { "type": "vector", "url": "tiles.json" },
                    "b": { "type": "raster", "tiles": [format!("{evil}/{{z}}/{{x}}/{{y}}"), format!("{own}/r/{{z}}/{{x}}/{{y}}.png")], "attribution": "<b>us</b>" },
                    "c": { "type": "vector", "url": format!("//{evil_host}/tiles.json") },
                    "d": { "type": "vector", "url": "mapbox://mapbox.streets" },
                    "e": { "type": "geojson", "data": format!("{evil}/data") },
                    "f": { "type": "image", "url": format!("{evil}/i.png"), "coordinates": [] },
                    "g": { "type": "vector", "tiles": [format!("http://u:p@{}/{{z}}/{{x}}/{{y}}", own.trim_start_matches("http://"))] },
                    "h": { "type": "vector", "url": "elsewhere.json" },
                    "dem": { "type": "raster-dem", "url": evil },
                    "shapes": { "type": "vector", "tiles": ["/{z}/{quadkey}"] }
                },
                "glyphs": format!("{font}/f/{{fontstack}}/{{range}}.pbf"),
                "sprite": [{ "id": "ok", "url": "s?v=1" }, { "id": "no", "url": format!("{evil}/s") }, { "id": "../x", "url": "s" }],
                "layers": [
                    { "id": "bg", "type": "background", "paint": { "background-color": "#fff" }, "metadata": evil },
                    { "id": "steal", "type": "symbol", "source": "shapes", "source-layer": "x", "layout": { "text-field": "{name}" } },
                    { "id": "roads", "type": "line", "source": "a", "source-layer": "roads", "paint": { "line-color": "red", "__proto__": 1, "URL": evil } },
                    { "id": "pic", "type": "raster", "source": "b" },
                    { "id": "wrong", "type": "raster", "source": "a" },
                    { "id": "gone", "type": "fill", "source": "c", "source-layer": "x" },
                    { "id": "code", "type": "custom", "source": "a" }
                ]
            })
        }
    };
    let own = Arc::new(Mutex::new(String::new()));
    let here = Arc::clone(&own);
    let elsewhere = format!("{evil}/{{z}}/{{x}}/{{y}}");
    let main = tiles(move |path| {
        let me = here.lock().unwrap().clone();
        match path {
            "/style.json?key=q" => ok(style(&me).to_string().as_bytes()),
            "/tiles.json" => ok(json!({ "tiles": ["v/{z}/{x}/{y}.pbf?t=1"], "minzoom": "0", "maxzoom": 40, "scheme": "tms", "attribution": "OSM" }).to_string().as_bytes()),
            "/elsewhere.json" => ok(json!({ "tiles": [elsewhere] }).to_string().as_bytes()),
            "/v/1/0/1.pbf?t=1" => ok(&gzip(b"\x1a\x00")),
            "/s@2x.json?v=1" => ok(br#"{"pin":{"x":0,"y":0,"width":8,"height":8,"url":"http://x"}}"#),
            _ => http("404 Not Found", "", b"no"),
        }
    })
    .await;
    *own.lock().unwrap() = main.origin();

    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let fields = json!({ "kind": "map", "address": "style", "url": format!("{}/style.json?key=q", main.origin()), "origins": [font] });
    let profile = stored(&mut me, fields.clone()).await;
    let info = opened(&mut me, 1, &profile).await;
    let conn = &info["connId"];
    assert_eq!(info["attribution"], "OSM <b>us</b>");
    assert_eq!(
        info["problems"],
        json!([
            { "part": "tiles", "reason": "origin", "origin": evil },
            { "part": "tiles", "reason": "mapbox" },
            { "part": "layers", "reason": "unsupported" },
            { "part": "tiles", "reason": "unsupported" },
            { "part": "icons", "reason": "origin", "origin": evil },
            { "part": "icons", "reason": "unsupported" },
        ])
    );
    let text = String::from_utf8(file(&mut me, 2, conn, json!({ "type": "style" })).await).unwrap();
    assert!(
        !text.contains("http") && !text.contains("127.0.0.1"),
        "{text}"
    );
    let style: Value = serde_json::from_str(&text).unwrap();
    assert_eq!(
        style,
        json!({
            "version": 8,
            "sources": {
                "s0": { "type": "vector", "tiles": ["mc-map://source/t/0/{z}/{x}/{y}"], "minzoom": 0, "maxzoom": 24, "bounds": [-180.0, -85.0, 180.0, 85.0] },
                "s1": { "type": "raster", "tiles": ["mc-map://source/t/1/{z}/{x}/{y}"], "minzoom": 0, "maxzoom": 22, "bounds": [-180.0, -85.0, 180.0, 85.0], "tileSize": 256 },
            },
            "glyphs": "mc-map://source/g/{fontstack}/{range}",
            "sprite": [{ "id": "ok", "url": "mc-map://source/s/0" }],
            "layers": [
                { "id": "l0", "type": "background", "paint": { "background-color": "#fff" } },
                { "id": "l1", "type": "line", "source": "s0", "source-layer": "roads", "paint": { "line-color": "red" } },
                { "id": "l2", "type": "raster", "source": "s1" },
            ]
        })
    );
    // Read once.
    ask(&mut me, 3, conn, json!({ "type": "style" })).await;
    me.error(3, Code::InvalidArgument).await;

    // Unpacked, its row counted from the south, and asked once.
    let north = json!({ "type": "tile", "source": 0, "z": 1, "x": 0, "y": 0 });
    for id in [4, 5] {
        assert_eq!(file(&mut me, id, conn, north.clone()).await, b"\x1a\x00");
    }
    assert_eq!(main.asked("/v/1/0/1.pbf").len(), 1);
    // The headers go to the address' own origin, and to no other.
    assert!(main.asked("/").iter().all(|h| h.contains(SECRET)));
    let glyphs = json!({ "type": "glyphs", "fonts": "Noto Sans Regular,Ünï", "start": 256 });
    file(&mut me, 6, conn, glyphs).await;
    let asked = fonts.asked("/f/Noto%20Sans%20Regular,%C3%9Cn%C3%AF/256-511.pbf ");
    assert_eq!(asked.len(), 1, "{:?}", fonts.asked("/"));
    assert!(!asked[0].contains("x-tile-key") && !asked[0].contains(SECRET));
    let sprite = json!({ "type": "sprite", "sprite": 0, "double": true, "image": false });
    let sprite: Value = serde_json::from_slice(&file(&mut me, 7, conn, sprite).await).unwrap();
    assert_eq!(
        sprite["pin"],
        json!({ "x": 0, "y": 0, "width": 8, "height": 8, "pixelRatio": 1.0, "sdf": false })
    );
    // What the browser may say is numbers and a font's name.
    for (n, bad) in [
        json!({ "type": "glyphs", "fonts": "../../admin", "start": 0 }),
        json!({ "type": "glyphs", "fonts": "a%2f..%2fb", "start": 0 }),
        json!({ "type": "glyphs", "fonts": "a?b", "start": 0 }),
        json!({ "type": "glyphs", "fonts": "a", "start": 7 }),
        json!({ "type": "tile", "source": 9, "z": 0, "x": 0, "y": 0 }),
        json!({ "type": "tile", "source": 0, "z": 1, "x": 2, "y": 0 }),
        json!({ "type": "tile", "source": 0, "z": 25, "x": 0, "y": 0 }),
        json!({ "type": "sprite", "sprite": 1, "double": false, "image": true }),
    ]
    .into_iter()
    .enumerate()
    {
        let id = 20 + n as u32;
        ask(&mut me, id, conn, bad).await;
        me.error(id, Code::InvalidArgument).await;
    }
    assert!(far.asked("/").is_empty(), "{:?}", far.asked("/"));

    // Test connection names the host to allow.
    me.call(
        40,
        "db.test",
        json!({ "draft": { "name": "t", "fields": fields, "secrets": {} }, "basedOn": profile }),
    )
    .await;
    let e = me.error(40, Code::InvalidArgument).await;
    assert!(e.message.contains(&evil), "{e:?}");
}

#[tokio::test]
async fn answers_that_are_not_a_tile_are_refused_and_not_repeated() {
    let far = tiles(|_| ok(PNG)).await;
    let evil = far.origin();
    let main = tiles(move |path| match path.split('/').nth(1).unwrap() {
        "away" => to(&format!("{evil}/x")),
        "scheme" => to(&format!("//{}/x", evil.trim_start_matches("http://"))),
        "secure" => to("https://127.0.0.1/x"),
        "file" => to("file:///etc/passwd"),
        "round" => to(path),
        "once" => to("/good/0"),
        "good" => ok(PNG),
        "large" => ok(&vec![0x89; 4 * 1024 * 1024 + 1]),
        "bomb" => http(
            "200 OK",
            "content-encoding: gzip\r\n",
            &gzip(&vec![0; 5 * 1024 * 1024]),
        ),
        "inner" => ok(&gzip(&vec![0; 5 * 1024 * 1024])),
        "twice" => http(
            "200 OK",
            "content-encoding: gzip\r\n",
            &gzip(&gzip(&gzip(PNG))),
        ),
        "br" => http("200 OK", "content-encoding: br\r\n", PNG),
        "html" => ok(b"<script>PRIVATE</script>"),
        "vector" => ok(b"\x1a\x00"),
        "broken" => http("500 Oops", "", b"PRIVATE"),
        "login" => http("401 No", "", b"PRIVATE"),
        _ => http("404 Not Found", "", b""),
    })
    .await;
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let mut id = 0;
    for (path, says) in [
        ("away", "another origin"),
        ("scheme", "another origin"),
        ("secure", "another origin"),
        ("file", "another origin"),
        ("round", "more than 3 times"),
        ("large", "more than 4 MiB"),
        ("bomb", "more than 4 MiB"),
        ("inner", "more than 4 MiB"),
        ("twice", "not what the map asked for"),
        ("br", "other than gzip"),
        ("html", "not what the map asked for"),
        ("vector", "not what the map asked for"),
        ("broken", "answered 500"),
        ("login", "answered 401"),
    ] {
        let url = format!("{}/{path}/{{z}}/{{x}}/{{y}}?token=QUERY", main.origin());
        let profile = stored(&mut me, xyz(url, "raster")).await;
        let info = opened(&mut me, id + 1, &profile).await;
        ask(&mut me, id + 2, &info["connId"], tile(0)).await;
        let frame = me.frame(id + 2).await;
        let text = String::from_utf8_lossy(&frame.payload).into_owned();
        assert!(text.contains(says), "{path}: {text}");
        for secret in [SECRET, "QUERY", "PRIVATE"] {
            assert!(!text.contains(secret), "{path}: {text}");
        }
        id += 2;
    }
    assert!(far.asked("/").is_empty());
    for (path, bytes) in [("once", PNG.len()), ("good", PNG.len()), ("none", 0)] {
        let url = format!("{}/{path}/{{z}}/{{x}}/{{y}}", main.origin());
        let profile = stored(&mut me, xyz(url, "raster")).await;
        let info = opened(&mut me, id + 1, &profile).await;
        ask(&mut me, id + 2, &info["connId"], tile(0)).await;
        if bytes > 0 {
            me.chunk(id + 2).await;
        }
        assert_eq!(me.stream_end(id + 2).await["bytes"], bytes, "{path}");
        id += 2;
    }
}

#[tokio::test]
async fn a_map_source_is_bound_to_its_profile() {
    let main = tiles(|_| ok(PNG)).await;
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let url = format!("{}/{{z}}/{{x}}/{{y}}", main.origin());
    let create = |fields: Value| json!({ "tool": "db", "name": "m", "owner": { "kind": "personal" }, "fields": fields, "secrets": {} });
    let mut id = 100;
    // Saving is the approval, so what cannot be asked is not saved.
    let with = |key: &str, value: Value| {
        let mut f = xyz(url.clone(), "raster");
        f[key] = value;
        f
    };
    for (field, fields) in [
        ("url", with("url", json!("mapbox://styles/a/b"))),
        ("url", with("url", json!(" MapBox://{z}/{x}/{y}"))),
        ("url", with("url", json!("file:///{z}/{x}/{y}"))),
        ("url", with("url", json!("http://u:p@h/{z}/{x}/{y}"))),
        ("url", with("url", json!("http://{z}.h/{z}/{x}/{y}"))),
        ("url", with("url", json!("http://h/{z}/{x}"))),
        ("url", with("url", json!("http://h/{z}/{x}/{y}/{key}"))),
        ("origins", with("origins", json!(["https://h/path"]))),
        ("origins", with("origins", json!(["*"]))),
        ("origins", with("origins", json!(["https://u@h"]))),
        ("tiles", with("tiles", json!("dem"))),
        ("maxZoom", with("maxZoom", json!(25))),
        (
            "view",
            with("view", json!({ "lng": 0, "lat": 91, "zoom": 1 })),
        ),
        ("view", with("view", json!({ "lng": 0, "zoom": 1 }))),
        ("kind", with("kind", json!("other"))),
        ("headerValues", with("headerValues", json!("X: 1"))),
    ] {
        id += 1;
        me.call(id, "profiles.create", create(fields)).await;
        let e = me.error(id, Code::InvalidArgument).await;
        assert!(
            serde_json::to_string(&e.details).unwrap().contains(field) || e.message.contains(field),
            "{field}: {e:?}"
        );
    }

    // A header the server sets itself is refused before it is stored, without its value.
    let mut bad = create(xyz(url.clone(), "raster"));
    bad["secrets"] = json!({ "headerValues": format!("Host: {SECRET}") });
    me.call(150, "profiles.create", bad).await;
    let e = me.error(150, Code::InvalidArgument).await;
    let text = format!("{e:?}");
    assert!(
        text.contains("headerValues") && !text.contains(SECRET),
        "{text}"
    );

    let profile = stored(&mut me, xyz(url.clone(), "raster")).await;
    // Neither kind opens as the other.
    me.call(1, "db.connect", json!({ "profileId": profile }))
        .await;
    me.error(1, Code::InvalidArgument).await;
    let database = me
        .store_profile(
            "db",
            "d",
            json!({ "engine": "postgresql", "host": "127.0.0.1", "port": 1, "database": "d", "user": "u" }),
            json!({}),
        )
        .await;
    me.call(2, "db.map.openSource", json!({ "profileId": database }))
        .await;
    me.error(2, Code::InvalidArgument).await;

    let info = opened(&mut me, 3, &profile).await;
    let conn = info["connId"].clone();
    assert_eq!(info["kind"], "raster");
    file(&mut me, 4, &conn, tile(0)).await;
    assert!(main.asked("/0/0/0")[0].contains(SECRET));
    // Another login has neither the profile nor the handle.
    let mut other = t.tab(&t.browser_as("human:account:other", &[]).await).await;
    ask(&mut other, 1, &conn, tile(0)).await;
    let _ = other.error(1, Code::NotFound).await;

    // Another address: the open source ends, and the header's value does not go there.
    let next = tiles(|_| ok(PNG)).await;
    me.call(5, "profiles.get", json!({ "id": profile })).await;
    let etag = me.result(5).await["etag"].clone();
    me.call(
        6,
        "profiles.update",
        json!({ "id": profile, "etag": etag,
                "fields": xyz(format!("{}/{{z}}/{{x}}/{{y}}", next.origin()), "raster") }),
    )
    .await;
    me.result(6).await;
    ask(&mut me, 7, &conn, tile(0)).await;
    not_found_connection(&me.error(7, Code::NotFound).await);
    let info = opened(&mut me, 8, &profile).await;
    file(&mut me, 9, &info["connId"], tile(0)).await;
    let asked = next.asked("/0/0/0");
    assert!(asked.len() == 1 && !asked[0].contains(SECRET), "{asked:?}");
    // Nor in a test of a draft based on it.
    me.call(
        10,
        "db.test",
        json!({ "draft": { "name": "t", "fields": xyz(format!("{}/t/{{z}}/{{x}}/{{y}}", next.origin()), "raster"), "secrets": {} },
                "basedOn": profile }),
    )
    .await;
    me.result(10).await;
    assert!(!next.asked("/t/")[0].contains(SECRET));
}

#[tokio::test]
async fn a_change_while_a_source_opens_ends_the_opening() {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let fields =
        json!({ "kind": "map", "address": "tilejson", "url": format!("http://{addr}/t.json") });
    let profile = stored(&mut me, fields.clone()).await;
    let body = json!({ "tiles": ["{z}/{x}/{y}"] }).to_string();
    let changes = [
        json!({ "fields": { "kind": "map", "address": "tilejson", "url": format!("http://{addr}/other.json") } }),
        Value::Null,
    ];
    for (n, change) in changes.into_iter().enumerate() {
        let id = 10 * (n as u32 + 1);
        me.call(id, "db.map.openSource", json!({ "profileId": profile }))
            .await;
        // The old address and header are on their way: only now the profile changes.
        let (stream, _) = listener.accept().await.unwrap();
        if change.is_null() {
            let value = json!({ "owner": { "kind": "profile", "id": profile }, "field": "headerValues", "value": "X-Tile-Key: new" });
            me.call(id + 2, "secrets.set", value).await;
        } else {
            me.call(id + 1, "profiles.get", json!({ "id": profile }))
                .await;
            let mut input = change;
            input["id"] = json!(profile);
            input["etag"] = me.result(id + 1).await["etag"].clone();
            me.call(id + 2, "profiles.update", input).await;
        }
        me.result(id + 2).await;
        let body = body.clone();
        answer_one(
            stream,
            Arc::new(move |_: &str| ok(body.as_bytes())),
            Arc::default(),
        )
        .await;
        let e = me.error(id, Code::Unavailable).await;
        assert!(e.message.contains("open it again"), "{e:?}");
    }
    // With nothing changed it opens.
    me.call(40, "db.map.openSource", json!({ "profileId": profile }))
        .await;
    let (stream, _) = listener.accept().await.unwrap();
    answer_one(
        stream,
        Arc::new(move |_: &str| ok(body.as_bytes())),
        Arc::default(),
    )
    .await;
    assert_eq!(me.result(40).await["kind"], "raster");
}

#[tokio::test]
async fn styles_nobody_reads_are_dropped_for_their_own_person_only() {
    let style = json!({ "version": 8, "sources": {}, "layers": [] }).to_string();
    let main = tiles(move |_| ok(style.as_bytes())).await;
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let mut other = t.tab(&t.browser_as("human:account:other", &[]).await).await;
    let fields = json!({ "kind": "map", "address": "style", "url": format!("{}/s", main.origin()), "view": { "lng": 105.8, "lat": 21, "zoom": 9.5 } });
    let theirs = stored(&mut other, fields.clone()).await;
    let theirs = opened(&mut other, 1, &theirs).await;
    let mine = stored(&mut me, fields).await;
    let mut open = Vec::new();
    for id in 1..=6 {
        open.push(opened(&mut me, id, &mine).await);
    }
    assert_eq!(
        open[0]["view"],
        json!({ "lng": 105.8, "lat": 21.0, "zoom": 9.5 })
    );
    for (n, info) in open.iter().enumerate() {
        let id = 10 + n as u32;
        ask(&mut me, id, &info["connId"], json!({ "type": "style" })).await;
        if n < 2 {
            me.error(id, Code::InvalidArgument).await;
        } else {
            me.chunk(id).await;
            me.stream_end(id).await;
        }
    }
    file(&mut other, 2, &theirs["connId"], json!({ "type": "style" })).await;
}

#[tokio::test]
async fn a_certificate_that_is_not_trusted_ends_the_request() {
    let key = rcgen::KeyPair::generate().unwrap();
    let cert = rcgen::CertificateParams::new(vec!["localhost".to_owned()])
        .unwrap()
        .self_signed(&key)
        .unwrap();
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.der().clone()],
            PrivateKeyDer::try_from(key.serialize_der()).unwrap(),
        )
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen: Arc<Mutex<Vec<String>>> = Arc::default();
    let log = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            if let Ok(stream) = acceptor.accept(stream).await {
                answer_one(stream, Arc::new(|_: &str| ok(PNG)), Arc::clone(&log)).await;
            }
        }
    });
    let t = start().await;
    let mut me = t.tab(&t.browser().await).await;
    let fields = |host: &str, tls: Value| {
        let mut f = xyz(format!("https://{host}:{port}/{{z}}/{{x}}/{{y}}"), "raster");
        f["tls"] = tls;
        f
    };
    for (id, fields, trusted) in [
        (1, fields("localhost", json!({})), false),
        (
            2,
            fields("127.0.0.1", json!({ "caPem": cert.pem() })),
            false,
        ),
        (3, fields("localhost", json!({ "caPem": cert.pem() })), true),
        (
            4,
            fields(
                "127.0.0.1",
                json!({ "caPem": cert.pem(), "serverName": "localhost" }),
            ),
            true,
        ),
    ] {
        let draft = json!({ "name": "t", "fields": fields, "secrets": { "headerValues": format!("X-Tile-Key: {SECRET}") } });
        me.call(id, "db.test", json!({ "draft": draft })).await;
        let frame = me.frame(id).await;
        let text = String::from_utf8_lossy(&frame.payload).into_owned();
        assert_eq!(text.contains("TLS with"), !trusted, "{id}: {text}");
        assert_eq!(
            seen.lock().unwrap().len(),
            usize::from(trusted),
            "{id}: {text}"
        );
        seen.lock().unwrap().clear();
    }
}
