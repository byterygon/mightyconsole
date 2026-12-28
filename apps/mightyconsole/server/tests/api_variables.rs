//! Variables of the API client (DOC-40 §4, TSK-415): typed values, a base environment, mine for
//! all my APIs, questions asked at send, and the files a person drops.

use ambidex::Code;
use serde_json::{Value, json};

use crate::api_runs::{ended, input, save, start_run};
use crate::api_send::{echo_site, echoed, header as sent, scripted, scripts};
use crate::support::*;

fn get(path: &str, headers: Value, variables: Value) -> Value {
    json!({ "kind": "request", "name": "r", "method": "GET", "path": path, "params": [],
        "headers": headers, "auth": { "kind": "none" }, "variables": variables })
}

fn header(out: &Value, name: &str) -> Value {
    json!(sent(&echoed(out), name))
}

#[tokio::test]
async fn a_send_fills_in_typed_values_asks_its_questions_and_keeps_my_secrets_from_shared_ones() {
    let t = start().await;
    let port = echo_site().await;
    let (mut bob, conn) = scripted(&t, port, Value::Null, "operator").await;
    let store = t.server.store();
    let profile = store.profiles().unwrap()[0].id.clone();

    // Mine for all my APIs: another person has none of them, and a look-alike is pointed out.
    bob.call(
        400,
        "api.variables.mine.set",
        json!({ "connId": conn, "variables": {
            "me": { "city": "Hue", "ids": [7, 8] }, "url": "{{me.city}}/{{note}}",
            "jwt": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlLWJ5dGVz" } }),
    )
    .await;
    let set = bob.result(400).await;
    assert_eq!(set["findings"][0]["place"], "variables.jwt", "{set}");
    assert_eq!(set["sharedFindings"], json!([]));
    assert_eq!(
        store.api_prefs(&profile, "human:oidc:bob").unwrap(),
        None,
        "they are not the API's"
    );
    bob.call(401, "api.variables.mine.get", json!({ "connId": conn }))
        .await;
    let kept = bob.result(401).await;
    assert_eq!(kept["variables"]["me"]["ids"], json!([7, 8]));

    let send = |request: &Value, answers: Value| json!({ "connId": conn, "environment": "dev", "request": request, "answers": answers });
    let asks = get(
        "/a/{{me.ids[1]}}",
        json!([
            { "name": "X-Url", "value": "{{url}}" },
            { "name": "X-Own", "value": "{{own}}" },
            { "name": "X-Order", "value": "{{?Order number}}" },
            { "name": "X-Pin", "value": "{{?PIN password}}" }]),
        json!({ "own": true }),
    );
    // Nothing is sent, not even by a script, until each question has its answer.
    let mut scripted = asks.clone();
    scripted["scripts"] = scripts(r#"pm.environment.set("ran", 1);"#, "");
    for (n, request) in [(402, &asks), (403, &scripted)] {
        let procedure = ["api.send.read", "api.send.write"][usize::from(n == 403)];
        bob.call(n, procedure, send(request, json!({}))).await;
        let refused = bob.error(n, Code::InvalidArgument).await;
        assert!(
            refused.message.contains("Order number, PIN password"),
            "{refused:?}"
        );
    }
    assert_eq!(store.api_prefs(&profile, "human:oidc:bob").unwrap(), None);
    let answers = json!({ "Order number": { "value": "{{pin}}", "hide": false },
        "PIN password": { "value": "pw-4711", "hide": false } });
    bob.call(404, "api.send.read", send(&asks, answers)).await;
    let out = bob.result(404).await;
    assert_eq!(header(&out, "x-url"), "Hue/shared", "{out}");
    assert_eq!(header(&out, "x-own"), "true");
    assert_eq!(header(&out, "x-order"), "{{pin}}", "an answer is text");
    assert_eq!(header(&out, "x-pin"), "pw-4711");
    bob.call(405, "api.history.list", json!({ "connId": conn }))
        .await;
    let history = bob.result(405).await.to_string();
    assert!(!history.contains("pw-4711"), "{history}");
    // A preview asks nothing.
    bob.call(
        406,
        "api.send.preview",
        json!({ "connId": conn, "environment": "dev", "request": asks }),
    )
    .await;
    bob.result(406).await;

    // A question in the path, with a script that hands the request back.
    let mut path = get("/p/{{?Which one}}/x", json!([]), json!({}));
    path["scripts"] = scripts(
        r#"pm.request.headers.add({ key: "X-Ran", value: "1" });
        pm.sendRequest({ url: "/v1/q", header: { "X-W": "{{?Which one}}" } },
            (error, response) => console.log(error ?? response.json().headers.find((h) => h[0] === "x-w")[1]));"#,
        "",
    );
    let which = json!({ "Which one": { "value": "a b", "hide": true } });
    bob.call(411, "api.send.write", send(&path, which)).await;
    let out = bob.result(411).await;
    assert_eq!(header(&out, "x-ran"), "1", "{out}");
    // A hidden answer is masked in what a script writes too.
    assert_eq!(
        out["scripts"]["console"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["text"],
        "•••",
        "{out}"
    );
    assert_eq!(echoed(&out)["target"], "/v1/p/a%20b/x");

    // A value set by a script keeps its type, and what it holds is never filled in.
    let mut sets = get("/b", json!([]), json!({}));
    sets["scripts"] = scripts(
        r#"pm.environment.set("n", 5); pm.globals.set("took", "{{pin}}");
        console.log(pm.variables.get("me").city, pm.variables.get("note"), pm.globals.get("took"));"#,
        "",
    );
    bob.call(407, "api.send.write", send(&sets, Value::Null))
        .await;
    let out = bob.result(407).await;
    assert_eq!(
        out["scripts"]["console"][0]["text"], "Hue shared {{pin}}",
        "{out}"
    );
    bob.call(408, "api.variables.mine.get", json!({ "connId": conn }))
        .await;
    let mine = bob.result(408).await;
    assert_eq!(mine["variables"]["took"], "{{pin}}");
    assert_eq!(mine["asIs"], json!(["took"]));
    bob.call(409, "api.prefs.get", json!({ "connId": conn }))
        .await;
    assert_eq!(
        bob.result(409).await["variables"],
        json!({ "dev": { "n": 5 } })
    );
    let took = get(
        "/c",
        json!([{ "name": "X-Took", "value": "{{took}}" }]),
        json!({}),
    );
    bob.call(410, "api.send.read", send(&took, Value::Null))
        .await;
    assert_eq!(header(&bob.result(410).await, "x-took"), "{{pin}}");
}

#[tokio::test]
async fn an_environment_builds_on_another_and_a_shared_value_never_takes_my_secret() {
    let t = start().await;
    let port = echo_site().await;
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap();
    let browser = t.browser_as(&admin_id.principal_id(), &[]).await;
    let mut admin = t.tab(&browser).await;
    let base = format!("http://127.0.0.1:{port}/v1");
    let fields = |dev_base: Value| {
        json!({ "environments": [
            { "id": "dev", "name": "Dev", "baseUrl": base, "base": dev_base,
              "variables": { "a": "dev", "b": "dev", "grab": "{{pin}}" } },
            { "id": "me", "name": "Mine", "baseUrl": base, "base": "dev", "variables": { "b": "me" } }],
          "variables": { "a": "api", "c": { "d": 1 } }, "onServerHost": true })
    };
    let create = |dev_base: Value| json!({ "tool": "api", "name": "Based", "owner": { "kind": "shared" }, "fields": fields(dev_base) });
    admin.call(1, "profiles.create", create(json!("me"))).await;
    let circle = admin.error(1, Code::InvalidArgument).await;
    assert!(circle.message.contains("Dev → Mine → Dev"), "{circle:?}");
    admin.call(2, "profiles.create", create(Value::Null)).await;
    let id = admin.result(2).await["id"].clone();
    admin
        .call(3, "api.connect", json!({ "profileId": id }))
        .await;
    let conn = admin.result(3).await["connId"].clone();
    admin
        .call(
            4,
            "api.prefs.set",
            json!({ "connId": conn, "variables": { "dev": { "x": "mine for dev" } } }),
        )
        .await;
    admin.result(4).await;
    for (n, env) in [(5, "dev"), (6, "me")] {
        let field = format!("environments.{env}.variables.pin");
        let secret = json!({ "connId": conn, "field": field, "value": format!("pin-of-{env}") });
        admin.call(n, "api.mine.secrets.set", secret).await;
        admin.result(n).await;
    }
    let send = |value: &str| {
        json!({ "connId": conn, "environment": "me",
            "request": get("/a", json!([{ "name": "X-V", "value": value }]), json!({})) })
    };
    admin
        .call(
            7,
            "api.send.read",
            send("{{a}} {{b}} {{c.d}} {{x}} {{pin}}"),
        )
        .await;
    let out = admin.result(7).await;
    assert_eq!(
        header(&out, "x-v"),
        "dev me 1 mine for dev pin-of-me",
        "{out}"
    );
    admin.call(8, "api.send.read", send("{{grab}}")).await;
    let refused = admin.error(8, Code::InvalidArgument).await;
    assert!(
        refused.message.contains("grab") && refused.message.contains("{{pin}}"),
        "{refused:?}"
    );
}

#[tokio::test]
async fn a_dropped_file_is_read_and_nothing_of_it_is_kept() {
    let t = start().await;
    let port = echo_site().await;
    let (mut bob, conn) = scripted(&t, port, Value::Null, "viewer").await;
    let file = "export A=1 # one\nAPI_TOKEN='abc'\nURL=\"$HOST/x\"\n";
    bob.call(
        400,
        "api.variables.importEnv",
        json!({ "connId": conn, "text": file }),
    )
    .await;
    let read = bob.result(400).await;
    let row = |n: usize| read["variables"][n].clone();
    assert_eq!(
        (row(0)["name"].clone(), row(0)["value"].clone()),
        (json!("A"), json!("1"))
    );
    assert_eq!(
        (row(1)["secret"].clone(), row(2)["refers"].clone()),
        (json!(true), json!(true))
    );
    bob.call(
        401,
        "api.schemes.mine.importNetrc",
        json!({ "connId": conn, "text": "machine 127.0.0.1 login me password pw" }),
    )
    .await;
    let logins = bob.result(401).await["logins"].clone();
    assert_eq!(logins[0]["environments"], json!(["dev", "prod"]));
    bob.call(402, "api.prefs.get", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(402).await["variables"], json!({}));
    bob.call(403, "api.mine.secrets.status", json!({ "connId": conn }))
        .await;
    assert!(!bob.result(403).await.to_string().contains("API_TOKEN"));
}

#[tokio::test]
async fn a_run_asks_once_at_its_start() {
    let t = start().await;
    let port = echo_site().await;
    let (mut bob, conn) = scripted(&t, port, Value::Null, "viewer").await;
    let asks = get("/a/{{?Order}}", json!([]), json!({}));
    let one = save(&mut bob, 400, &conn, "One", asks.clone(), Value::Null).await;
    let two = save(&mut bob, 401, &conn, "Two", asks, Value::Null).await;
    bob.call(
        402,
        "api.runs.startRead",
        input(&conn, &[&one, &two], json!({})),
    )
    .await;
    let refused = bob.error(402, Code::InvalidArgument).await;
    assert!(
        refused.message.contains("not answered: Order"),
        "{refused:?}"
    );
    let answers = json!({ "answers": { "Order": { "value": "o-1", "hide": true } } });
    let run = start_run(
        &mut bob,
        403,
        "api.runs.startRead",
        input(&conn, &[&one, &two], answers),
    )
    .await;
    let page = ended(&mut bob, 1000, &conn, &run).await;
    let rows = page["rows"].as_array().unwrap();
    assert!(rows.iter().all(|r| r["status"] == 200), "{page}");
    assert_eq!(rows.len(), 2);
    assert!(!page.to_string().contains("o-1"), "{page}");
}
