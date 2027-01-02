//! The schema of a GraphQL API (DOC-41 §5.1, §12.1; TSK-424): asked for by introspection with the
//! API's own credential, or uploaded; its versions, what changed, and the saved queries that no
//! longer fit.

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};

use crate::api_graphql::{asked_lately, body, query, recorded, schema_of, set};
use crate::api_live::*;
use crate::support::*;

const SECRET: &str = "schema \"only\" secret";

fn of(conn: &Value, more: Value) -> Value {
    let mut input = json!({ "connId": conn, "kind": "graphql" });
    for (k, v) in more.as_object().unwrap() {
        input[k] = v.clone();
    }
    input
}

/// Starts a sync and gives the site's side of it.
async fn asks_schema(b: &mut Bench, tab: &mut Tab, n: u32, conn: &Value) -> Asked {
    let input = of(conn, json!({ "force": true }));
    tab.call(n, "api.schema.sync", input).await;
    b.site.next().await
}

/// The message of the error that answers `n`.
async fn why(tab: &mut Tab, n: u32) -> String {
    let e: Value = serde_json::from_slice(&tab.frame(n).await.payload).unwrap();
    assert_eq!(e["outcome"], Value::Null, "{e}");
    e["message"].as_str().unwrap().to_owned()
}

fn answer(status: &str, body: &str) -> String {
    format!(
        "HTTP/1.1 {status}\r\ncontent-length: {}\r\n\r\n{body}",
        body.len()
    )
}

async fn uploaded(tab: &mut Tab, n: u32, conn: &Value, text: &str) -> Value {
    let start = json!({ "connId": conn, "fileName": "f", "size": text.len() });
    tab.call(n, "api.uploads.start", start).await;
    let id = tab.result(n).await["uploadId"].clone();
    let part = json!({ "connId": conn, "uploadId": id, "index": 0, "data": BASE64.encode(text) });
    tab.call(n + 1, "api.uploads.part", part).await;
    tab.result(n + 1).await;
    let finish = json!({ "connId": conn, "uploadId": id });
    tab.call(n + 2, "api.uploads.finish", finish).await;
    tab.result(n + 2).await;
    json!({ "uploadId": id, "path": "shop.graphql" })
}

/// A bench whose API has a GraphQL address and a schema credential, asked for its schema lately.
async fn bench() -> Bench {
    let mut b = Bench::start(limits()).await;
    b.api["fields"]["schema"] = json!({ "credential": "header", "headerName": "X-Schema-Key" });
    set(&mut b, 900, json!({ "graphqlUrl": "/graphql" })).await;
    let secret = json!({ "id": b.api["id"], "etag": b.api["etag"], "fields": b.api["fields"],
        "secrets": { "schema.secret": SECRET } });
    b.admin.call(901, "profiles.update", secret).await;
    b.api["etag"] = b.admin.result(901).await["profile"]["etag"].clone();
    asked_lately(&b, &b.api["id"]);
    b
}

#[tokio::test]
async fn a_schema_is_asked_for_kept_by_version_and_checked_against_my_saved_queries() {
    let mut b = bench().await;
    let id = b.api["id"].as_str().unwrap().to_owned();
    let store = std::sync::Arc::clone(b.t.server.store());
    // Never asked: opening the API does.
    store
        .put_api_schema(&id, "graphql", &Default::default())
        .unwrap();
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    eve.subscribe_events(3).await;
    let mut api = b.site.next().await;
    assert!(
        api.head.starts_with("POST /graphql HTTP/1.1\r\n"),
        "{}",
        api.head
    );
    // The API's schema credential and nobody's else.
    assert_eq!(api.header("x-schema-key"), Some(SECRET));
    assert_eq!(api.header("authorization"), None);
    let asked = body(&mut api).await;
    assert_eq!(asked["operationName"], "IntrospectionQuery");
    api.say(&schema_of("a b")).await;
    until("the sync on open", || {
        let row = store.api_schema(&id, "graphql").unwrap();
        row.is_some_and(|r| r.current == Some(1))
    })
    .await;

    let mut request = query(&conn, "query Mine {\n a\n b\n}")["request"].clone();
    request["name"] = json!("mine");
    let save = json!({ "connId": conn, "request": request });
    eve.call(10, "api.requests.save", save).await;
    let saved = eve.result(10).await;
    let saved = saved.get("item").unwrap_or(&saved)["id"].clone();
    eve.call(11, "api.schema.misfits", of(&conn, json!({})))
        .await;
    let out = eve.result(11).await;
    assert_eq!(out, json!({ "version": 1, "requests": [], "more": false }));

    // The API has no field `b` any more, and a new one.
    let mut api = asks_schema(&mut b, &mut eve, 12, &conn).await;
    api.say(&schema_of("a c")).await;
    let out = eve.result(12).await;
    assert_eq!(
        (&out["outcome"], &out["version"]),
        (&json!("new"), &json!(2)),
        "{out}"
    );
    assert_eq!(
        (&out["counts"]["breaking"], &out["counts"]["added"]),
        (&json!(1), &json!(1)),
        "{out}"
    );
    let event = eve.event(3, |e| e["kind"] == "ApiSchemaChanged").await;
    assert_eq!(event["schema"], "graphql", "{event}");
    eve.call(13, "api.schema.misfits", of(&conn, json!({})))
        .await;
    let out = eve.result(13).await;
    assert_eq!(
        out["requests"],
        json!([{ "request": saved, "places":
            [{ "line": 3, "column": 2, "name": "Query.b", "why": "gone" }] }]),
        "{out}"
    );
    // One that is damaged is said, and the others are checked all the same.
    let own = |change: &'static str| {
        let (store, id) = (std::sync::Arc::clone(&store), id.clone());
        store
            .change_api_items(&id, "human:oidc:eve", |items| {
                match change {
                    "" => items.remove("damaged"),
                    text => items.insert("damaged".into(), text.into()),
                };
                Ok(())
            })
            .unwrap();
    };
    own("{");
    eve.call(20, "api.schema.misfits", of(&conn, json!({})))
        .await;
    let both = eve.result(20).await["requests"].clone();
    let both = both.as_array().unwrap();
    let damaged = json!({ "request": "damaged", "places": [],
        "unread": "the saved request is damaged" });
    assert!(
        both.contains(&damaged) && both.contains(&out["requests"][0]),
        "{both:?}"
    );
    own("");
    // Another person has none, and the query is as it was.
    let (mut op, theirs) = b.person(4, "op", "operator").await;
    op.call(10, "api.schema.misfits", of(&theirs, json!({})))
        .await;
    assert_eq!(op.result(10).await["requests"], json!([]));
    let wrong = json!({ "connId": conn, "kind": "grpc" });
    eve.call(14, "api.schema.misfits", wrong).await;
    eve.error(14, Code::InvalidArgument).await;

    eve.call(
        15,
        "api.schema.changes",
        of(&conn, json!({ "from": 2, "to": 1 })),
    )
    .await;
    let changes = eve.result(15).await;
    assert_eq!(
        changes["changes"][0],
        json!({ "kind": "removed", "part": "field", "name": "Query.c", "breaking": true }),
        "{changes}"
    );
    eve.call(16, "api.schema.versions", of(&conn, json!({})))
        .await;
    let versions = eve.result(16).await;
    let last = &versions["versions"][1];
    assert_eq!(
        (&last["source"], &last["methods"], &last["fetchedBy"]),
        (&json!("introspection"), &json!(2), &json!("human:oidc:eve"))
    );
    eve.call(17, "api.schema.get", of(&conn, json!({}))).await;
    let got = eve.result(17).await;
    let sdl = got["sdl"].as_str().unwrap();
    assert_eq!(
        sdl,
        "schema {\n  query: Query\n}\n\ntype Query {\n  a: Int\n  c: Int\n}\n"
    );
    assert_eq!((&got["more"], got.get("next")), (&json!(false), None));
    eve.call(18, "api.schema.get", of(&conn, json!({ "offset": 1_000 })))
        .await;
    eve.error(18, Code::InvalidArgument).await;
    // The same again is no version.
    let mut api = asks_schema(&mut b, &mut eve, 19, &conn).await;
    api.say(&schema_of("c a")).await;
    assert_eq!(eve.result(19).await["outcome"], "unchanged");

    let entry = recorded(&b, "api.schema.sync", 2).await;
    assert_eq!(
        (&entry["protocol"], &entry["profile"]),
        (&json!("graphql"), &json!(id))
    );

    // The background check covers it too.
    let mut row = store.api_schema(&id, "graphql").unwrap().unwrap();
    row.last_attempt.as_mut().unwrap().at = 0;
    store.put_api_schema(&id, "graphql", &row).unwrap();
    let hub = std::sync::Arc::clone(b.t.server.hub());
    let now = security_types::unix_now_ms();
    let check = mightyconsole_server::tools::api::background::check_due;
    let check = tokio::spawn(async move { check(&hub, now).await });
    let mut api = b.site.next().await;
    assert_eq!(api.header("x-schema-key"), Some(SECRET));
    api.say(&schema_of("a")).await;
    assert_eq!(check.await.unwrap(), 1);
    let row = store.api_schema(&id, "graphql").unwrap().unwrap();
    assert_eq!(row.current, Some(3));
    assert_eq!(row.versions[2].fetched_by, "system:api-sync");
}

#[tokio::test]
async fn an_api_that_does_not_say_keeps_the_copy_and_its_words_show_no_credential() {
    let mut b = bench().await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let mut api = asks_schema(&mut b, &mut eve, 10, &conn).await;
    api.say(&schema_of("a")).await;
    assert_eq!(eve.result(10).await["version"], 1);

    // Introspection is off: every question is asked, and what the API says is masked.
    let said = json!({ "errors": [{ "message": format!("no {SECRET} here") }] }).to_string();
    let mut api = asks_schema(&mut b, &mut eve, 11, &conn).await;
    for (last, has) in [
        (false, [true, true, true]),
        (false, [false, true, true]),
        (false, [false, false, true]),
        (true, [false, false, false]),
    ] {
        let asked = body(&mut api).await["query"].as_str().unwrap().to_owned();
        let parts = ["isOneOf", "specifiedByURL", "args(includeDeprecated: true)"];
        assert_eq!(parts.map(|part| asked.contains(part)), has, "{asked}");
        api.say(&answer("400 Bad Request", &said)).await;
        if !last {
            api = b.site.next().await;
        }
    }
    let text = why(&mut eve, 11).await;
    assert!(
        text.contains("/graphql does not describe its schema: no ••• here."),
        "{text}"
    );
    assert!(!text.contains("only"), "{text}");

    // An API of the specification before `isOneOf` tells its deprecated arguments all the same.
    let mut api = asks_schema(&mut b, &mut eve, 12, &conn).await;
    api.say(&answer(
        "400 Bad Request",
        "{\"errors\":[{\"message\":\"no isOneOf\"}]}",
    ))
    .await;
    let mut api = b.site.next().await;
    let asked = body(&mut api).await["query"].as_str().unwrap().to_owned();
    assert!(asked.contains("inputFields(includeDeprecated: true)"));
    api.say(&schema_of("a")).await;
    assert_eq!(eve.result(12).await["outcome"], "unchanged");

    for (n, status, more, says) in [
        (20, "401 Unauthorized", "", "another schema credential"),
        (
            21,
            "302 Found",
            "location: /elsewhere\r\n",
            "a redirect is not followed",
        ),
        (22, "500 Oops", "", "status 500"),
        (23, "200 OK", "", "not valid JSON"),
    ] {
        let mut api = asks_schema(&mut b, &mut eve, n, &conn).await;
        let text = format!("HTTP/1.1 {status}\r\n{more}content-length: 4\r\n\r\nnope");
        api.say(&text).await;
        if status == "200 OK" {
            for _ in 0..3 {
                b.site.next().await.say(&text).await;
            }
        }
        let text = why(&mut eve, n).await;
        assert!(text.contains(says), "{status}: {text}");
    }
    b.site.quiet().await;
    eve.call(30, "api.schema.versions", of(&conn, json!({})))
        .await;
    let versions = eve.result(30).await;
    assert_eq!(versions["current"], 1);
    assert_eq!(versions["lastAttempt"]["outcome"], "failed");
    assert!(!versions.to_string().contains("only"), "{versions}");

    // The environment without an address is not asked at its base URL.
    let input = of(&conn, json!({ "environment": "prod" }));
    eve.call(31, "api.schema.sync", input).await;
    let text = why(&mut eve, 31).await;
    assert!(text.contains("no GraphQL address"), "{text}");
    b.site.quiet().await;
}

#[tokio::test]
async fn a_file_makes_the_schema_for_everyone_and_only_editors_give_one() {
    let mut b = bench().await;
    let profile = json!({ "profileId": b.api["id"] });
    b.admin.call(10, "api.connect", profile).await;
    let conn = b.admin.result(10).await["connId"].clone();
    let mut n = 20;
    let mut out = Vec::new();
    let deep = format!(
        "type Query {{ a: {}Int{} }}",
        "[".repeat(900),
        "]".repeat(900)
    );
    for text in [
        "type Query {\n  a: Int\n  b: Gone\n}",
        "type Query { a: Int",
        &deep,
        "{ \"data\": {} }",
        "scalar A",
        "\"\"\"\nWords\n\"\"\"\ntype Query { a: Int }",
        "{\"__schema\":{\"queryType\":{\"name\":\"Query\"},\"types\":[{\"kind\":\"OBJECT\",\"name\":\"Query\",\"fields\":[{\"name\":\"b\",\"type\":{\"kind\":\"SCALAR\",\"name\":\"Int\"}}]}]}}",
    ] {
        let file = uploaded(&mut b.admin, n, &conn, text).await;
        let input = of(&conn, json!({ "files": [file] }));
        b.admin.call(n + 3, "api.schema.upload", input).await;
        out.push(b.admin.result(n + 3).await);
        n += 10;
    }
    assert_eq!(
        out[0]["refused"],
        json!({ "file": "shop.graphql", "line": 3, "message": "no type is called Gone" })
    );
    for (at, says) in [
        (1, "line 1"),
        (2, "nested over"),
        (3, "no schema"),
        (4, "no query type"),
    ] {
        let refused = out[at]["refused"]["message"].as_str().unwrap();
        assert!(refused.contains(says), "{refused}");
        assert_eq!(out[at].get("sync"), None);
    }
    assert_eq!(out[5]["sync"]["version"], 1, "{}", out[5]);
    assert_eq!(out[6]["sync"]["version"], 2, "{}", out[6]);
    assert_eq!(out[6]["sync"]["counts"]["breaking"], 1, "{}", out[6]);

    let one = uploaded(&mut b.admin, 200, &conn, "type Query { a: Int }").await;
    for (n, input) in [
        (210, json!({ "files": [one, one] })),
        (211, json!({ "files": [one], "importPaths": ["."] })),
        (212, json!({ "files": [] })),
    ] {
        b.admin.call(n, "api.schema.upload", of(&conn, input)).await;
        b.admin.error(n, Code::InvalidArgument).await;
    }

    // It stays until an editor takes it from an environment.
    b.admin
        .call(213, "api.schema.sync", of(&conn, json!({ "force": true })))
        .await;
    assert!(
        why(&mut b.admin, 213)
            .await
            .contains("this schema was uploaded")
    );
    let (mut op, theirs) = b.person(3, "op", "operator").await;
    let back = json!({ "force": true, "environment": "dev" });
    op.call(10, "api.schema.sync", of(&theirs, back.clone()))
        .await;
    op.error(10, Code::PermissionDenied).await;
    let file = uploaded(&mut op, 20, &theirs, "type Query { a: Int }").await;
    op.call(
        11,
        "api.schema.upload",
        of(&theirs, json!({ "files": [file] })),
    )
    .await;
    op.error(11, Code::PermissionDenied).await;
    b.site.quiet().await;
    b.admin.call(214, "api.schema.sync", of(&conn, back)).await;
    b.site.next().await.say(&schema_of("a")).await;
    assert_eq!(b.admin.result(214).await["version"], 3);
}

#[tokio::test]
async fn a_kept_version_that_cannot_be_read_is_said_and_holds_no_new_one_back() {
    let mut b = bench().await;
    let id = b.api["id"].as_str().unwrap().to_owned();
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let mut api = asks_schema(&mut b, &mut eve, 10, &conn).await;
    api.say(&schema_of("a")).await;
    assert_eq!(eve.result(10).await["version"], 1);
    let store = std::sync::Arc::clone(b.t.server.store());
    let row = store.api_schema(&id, "graphql").unwrap().unwrap();
    let meta = mightyconsole_server::store::api_specs::VersionMeta {
        version: 2,
        fetched_at: 1,
        fetched_by: "x".into(),
        sha256: "x".into(),
        bytes: 0,
        title: "upload".into(),
        info_version: String::new(),
        endpoints: 1,
    };
    let broken = mightyconsole_server::store::api_specs::compress(b"type Query {").unwrap();
    let parts = [Some(broken), None, None];
    store
        .put_api_schema_version(&id, "graphql", row, meta, parts)
        .unwrap();
    let says = "version 2 of the schema cannot be read";
    eve.call(11, "api.schema.misfits", of(&conn, json!({})))
        .await;
    let text = why(&mut eve, 11).await;
    assert!(text.contains(says), "{text}");
    let mut api = asks_schema(&mut b, &mut eve, 12, &conn).await;
    api.say(&schema_of("a c")).await;
    let out = eve.result(12).await;
    assert_eq!(
        (&out["outcome"], &out["version"]),
        (&json!("new"), &json!(3)),
        "{out}"
    );
    assert!(out["error"].as_str().unwrap().contains(says), "{out}");
    let row = store.api_schema(&id, "graphql").unwrap().unwrap();
    assert!(row.last_attempt.unwrap().error.unwrap().contains(says));
}

/// An API that does not answer holds no upload back, and its answer does not replace one.
#[tokio::test]
async fn an_upload_does_not_wait_for_an_api_and_stays_current() {
    let mut b = bench().await;
    let profile = json!({ "profileId": b.api["id"] });
    b.admin.call(10, "api.connect", profile).await;
    let conn = b.admin.result(10).await["connId"].clone();
    let (mut eve, theirs) = b.person(2, "eve", "viewer").await;
    let mut first = asks_schema(&mut b, &mut eve, 10, &theirs).await;
    first.say(&schema_of("a")).await;
    assert_eq!(eve.result(10).await["version"], 1);

    let good = schema_of("a b");
    let bad = answer("401 Unauthorized", "");
    let named = json!({ "force": true, "environment": "dev" });
    // Whoever asks, naming the environment or not, and whatever the API says at last.
    for (n, editor, input, says) in [
        (20, false, json!({ "force": true }), &good),
        (40, false, named.clone(), &good),
        (60, true, named.clone(), &good),
        (80, false, json!({ "force": true }), &bad),
    ] {
        // From the environment again: an upload is not synced by itself.
        b.admin
            .call(n, "api.schema.sync", of(&conn, named.clone()))
            .await;
        b.site.next().await.say(&schema_of("a")).await;
        b.admin.result(n).await;

        let (who, at) = match editor {
            true => (&mut b.admin, &conn),
            false => (&mut eve, &theirs),
        };
        who.call(n + 1, "api.schema.sync", of(at, input)).await;
        let mut silent = b.site.next().await;
        body(&mut silent).await;
        let file = uploaded(&mut b.admin, n + 2, &conn, "type Query { up: Int }").await;
        let files = of(&conn, json!({ "files": [file] }));
        b.admin.call(n + 5, "api.schema.upload", files).await;
        let up = b.admin.result(n + 5).await["sync"].clone();
        assert_eq!(up["outcome"], "new", "{up}");

        silent.say(says).await;
        let who = if editor { &mut b.admin } else { &mut eve };
        if says == &bad {
            assert!(why(who, n + 1).await.contains("schema credential"));
        } else {
            let out = who.result(n + 1).await;
            assert_eq!(out["outcome"], "recent", "{n}: {out}");
            assert_eq!(out["version"], up["version"], "{n}: {out}");
        }
        b.admin
            .call(n + 6, "api.schema.versions", of(&conn, json!({})))
            .await;
        let kept = b.admin.result(n + 6).await;
        assert_eq!(kept["current"], up["version"], "{n}: {kept}");
        assert_eq!(kept["lastAttempt"]["outcome"], "new", "{n}: {kept}");
        b.admin
            .call(n + 7, "api.schema.get", of(&conn, json!({})))
            .await;
        let sdl = b.admin.result(n + 7).await["sdl"].clone();
        assert!(sdl.as_str().unwrap().contains("up: Int"), "{n}: {sdl}");
    }
}

#[tokio::test]
async fn two_syncs_ask_the_api_one_after_the_other() {
    let mut b = bench().await;
    let (mut eve, conn) = b.person(2, "eve", "viewer").await;
    let (mut op, theirs) = b.person(3, "op", "operator").await;
    let mut first = asks_schema(&mut b, &mut eve, 10, &conn).await;
    op.call(10, "api.schema.sync", of(&theirs, json!({ "force": true })))
        .await;
    b.site.quiet().await;
    first.say(&schema_of("a")).await;
    b.site.next().await.say(&schema_of("a b")).await;
    assert_eq!(eve.result(10).await["version"], 1);
    assert_eq!(op.result(10).await["version"], 2);
}
