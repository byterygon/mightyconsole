//! Runs (DOC-39 §5): the order, a data file, `setNextRequest`, stop at a failure, cancel, access
//! removed while one goes on, a page that closes, and what a viewer's run may send.

use std::sync::Arc;
use std::time::Duration;

use ambidex::Code;
use base64::Engine as _;
use serde_json::{Value, json};

use crate::api_send::{echo_site, outside, scripted, scripts};
use crate::support::*;

/// Saves a request with these scripts; its id.
async fn save(
    tab: &mut Tab,
    n: u32,
    conn: &Value,
    name: &str,
    request: Value,
    code: Value,
) -> Value {
    let mut request = request;
    request["name"] = json!(name);
    if !code.is_null() {
        request["scripts"] = code;
    }
    if request["method"] == "GET" {
        request["body"] = Value::Null;
    }
    tab.call(
        n,
        "api.requests.save",
        json!({ "connId": conn, "request": request }),
    )
    .await;
    tab.result(n).await["id"].clone()
}

fn input(conn: &Value, requests: &[&Value], more: Value) -> Value {
    let mut input = json!({ "connId": conn, "environment": "dev", "name": "Flow", "requests": requests,
        "stopOnFailure": false, "keepBodies": false, "keepVariables": false });
    for (key, value) in more.as_object().into_iter().flatten() {
        input[key] = value.clone();
    }
    input
}

async fn start_run(tab: &mut Tab, n: u32, procedure: &str, input: Value) -> Value {
    tab.call(n, procedure, input).await;
    tab.result(n).await["runId"].clone()
}

/// Waits for the run's end; the run and its rows.
async fn ended(tab: &mut Tab, n: u32, conn: &Value, run: &Value) -> Value {
    for i in 0..400 {
        tab.call(
            n + i,
            "api.runs.get",
            json!({ "connId": conn, "runId": run }),
        )
        .await;
        let page = tab.result(n + i).await;
        if page["run"]["state"] != "running" {
            return page;
        }
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    panic!("the run did not end");
}

fn of<'a>(page: &'a Value, field: &str) -> Vec<&'a Value> {
    let rows = page["rows"].as_array().unwrap();
    rows.iter().map(|r| &r[field]).collect()
}

#[tokio::test]
async fn a_run_sends_in_order_with_its_data_and_keeps_its_variables_to_itself() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let options = mightyconsole_server::StartOptions {
        audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
        ..mightyconsole_server::StartOptions::default()
    };
    let t = start_with(None, options).await;
    let port = echo_site().await;
    let (mut bob, conn) = scripted(&t, port, Value::Null, "operator").await;
    let first = save(
        &mut bob,
        400,
        &conn,
        "Login",
        outside("POST", "/a/{{card}}"),
        scripts(
            "",
            r#"pm.environment.set("last", pm.iterationData.get("card"));
            pm.environment.set("token", pm.environment.get("pin") + "-x");
            console.log(pm.info.iteration, pm.info.iterationCount, pm.environment.get("pin"));"#,
        ),
    )
    .await;
    let second = save(
        &mut bob, 401, &conn, "Pay", outside("GET", "/b/{{last}}"),
        scripts("", r#"pm.test("is the second card", () => pm.expect(pm.variables.get("card")).to.eql("5555"));"#),
    )
    .await;
    let data = json!({ "name": "cards.csv", "text": "card,note\r\n4242,\"a,b\"\r\n5555,\r\n" });
    bob.call(
        402,
        "api.runs.readData",
        json!({ "connId": conn, "data": data }),
    )
    .await;
    let seen = bob.result(402).await;
    assert_eq!(seen["rows"], 2);
    assert_eq!(seen["first"][0], json!({ "card": "4242", "note": "a,b" }));

    let run = start_run(
        &mut bob,
        403,
        "api.runs.startWrite",
        input(
            &conn,
            &[&first, &second],
            json!({ "data": data, "keepBodies": true }),
        ),
    )
    .await;
    bob.subscribe(
        404,
        "api.runs.watch",
        json!({ "connId": conn, "runId": run }),
    )
    .await;
    let mut watched = 0;
    loop {
        let event = bob.event(404, |_| true).await;
        watched += event["rows"].as_array().unwrap().len();
        if event["run"]["state"] == "done" {
            break;
        }
    }
    assert_eq!(watched, 4, "each row once");
    let page = ended(&mut bob, 1000, &conn, &run).await;
    assert_eq!(page["run"]["state"], "done", "{page}");
    assert_eq!(page["run"]["settings"]["iterations"], 2, "one per row");
    assert_eq!(of(&page, "name"), ["Login", "Pay", "Login", "Pay"]);
    assert_eq!(of(&page, "iteration"), [0, 0, 1, 1]);
    assert_eq!(
        of(&page, "outcome"),
        ["passed", "failed", "passed", "passed"]
    );
    let url = page["rows"][1]["url"].as_str().unwrap();
    assert!(url.ends_with("/v1/b/4242"), "{url}");
    assert_eq!(
        (&page["run"]["passed"], &page["run"]["failed"]),
        (&json!(3), &json!(1))
    );

    // The request as sent, its console with the secret masked, and its body, as asked.
    bob.call(
        405,
        "api.runs.detail",
        json!({ "connId": conn, "runId": run, "n": 2 }),
    )
    .await;
    let detail = bob.result(405).await;
    assert_eq!(detail["console"][0]["text"], "1 2 •••", "{detail}");
    assert_eq!(detail["requestLine"], "POST /v1/a/5555 HTTP/1.1");
    assert!(detail["bodyBase64"].is_string());

    // What it set stays its own, and it is not in the history.
    bob.call(406, "api.prefs.get", json!({ "connId": conn }))
        .await;
    let prefs = bob.result(406).await;
    assert_eq!(prefs["variables"]["dev"]["last"], Value::Null, "{prefs}");
    bob.call(407, "api.history.list", json!({ "connId": conn }))
        .await;
    assert_eq!(bob.result(407).await["entries"], json!([]));

    for format in ["json", "junit", "html"] {
        bob.call(
            408,
            "api.runs.export",
            json!({ "connId": conn, "runId": run, "format": format }),
        )
        .await;
        let file = bob.result(408).await;
        let text = base64::engine::general_purpose::STANDARD
            .decode(file["base64"].as_str().unwrap())
            .unwrap();
        let text = String::from_utf8(text).unwrap();
        assert!(text.contains("is the second card"), "{text}");
        assert!(!text.contains("s3cret-pin"), "{format}");
    }

    // Kept when asked; the secret one as a secret.
    let more = json!({ "keepVariables": true, "iterations": 1, "data": { "name": "c.json", "text": r#"[{"card": 7}]"# } });
    let kept = start_run(
        &mut bob,
        409,
        "api.runs.startWrite",
        input(&conn, &[&first], more),
    )
    .await;
    let page = ended(&mut bob, 2000, &conn, &kept).await;
    assert!(
        page["rows"][0]["url"]
            .as_str()
            .unwrap()
            .ends_with("/v1/a/7")
    );
    bob.call(410, "api.prefs.get", json!({ "connId": conn }))
        .await;
    let prefs = bob.result(410).await;
    assert_eq!(prefs["variables"]["dev"]["last"], "7", "{prefs}");
    assert_eq!(prefs["variables"]["dev"]["token"], Value::Null);

    bob.call(411, "api.runs.list", json!({ "connId": conn }))
        .await;
    let runs = bob.result(411).await;
    assert_eq!(runs["runs"][0]["id"], kept);
    assert_eq!(runs["runs"][1]["id"], run);
    bob.call(
        412,
        "api.runs.delete",
        json!({ "connId": conn, "runId": run }),
    )
    .await;
    bob.result(412).await;
    bob.call(413, "api.runs.get", json!({ "connId": conn, "runId": run }))
        .await;
    bob.error(413, Code::NotFound).await;

    // Every send is in the audit log with the run's id, and so is its end; no data, no secret.
    let entries = log.entries();
    let named = |name: &str| {
        let is = |e: &&security_types::AuditEntry| e.action.name == name;
        entries.iter().filter(is).count()
    };
    assert_eq!((named("api.runs.send"), named("api.runs.end")), (5, 2));
    let all = serde_json::to_string(&entries).unwrap();
    assert!(all.contains(run.as_str().unwrap()));
    for leak in ["s3cret-pin", "a,b", "second card"] {
        assert!(!all.contains(leak), "{leak} is in the audit log");
    }
}

#[tokio::test]
async fn a_script_names_the_next_request_and_a_run_stops_as_asked() {
    let t = start().await;
    let port = echo_site().await;
    let (mut bob, conn) = scripted(&t, port, Value::Null, "operator").await;
    let get = || outside("GET", "/x");
    let a = save(
        &mut bob,
        400,
        &conn,
        "A",
        get(),
        scripts("", r#"pm.execution.setNextRequest("C")"#),
    )
    .await;
    let b = save(
        &mut bob,
        401,
        &conn,
        "B",
        get(),
        scripts("", r#"pm.test("no", () => pm.expect(1).to.eql(2))"#),
    )
    .await;
    let c = save(
        &mut bob,
        402,
        &conn,
        "C",
        get(),
        scripts("", "pm.execution.setNextRequest(null)"),
    )
    .await;
    let lost = save(
        &mut bob,
        403,
        &conn,
        "Lost",
        get(),
        scripts("", r#"pm.execution.setNextRequest("Nowhere")"#),
    )
    .await;
    let none = save(
        &mut bob,
        404,
        &conn,
        "Gone",
        outside("GET", "/gone"),
        Value::Null,
    )
    .await;

    let twice = json!({ "iterations": 2 });
    let run = start_run(
        &mut bob,
        500,
        "api.runs.startWrite",
        input(&conn, &[&a, &b, &c, &b], twice),
    )
    .await;
    let page = ended(&mut bob, 1000, &conn, &run).await;
    assert_eq!(of(&page, "name"), ["A", "C", "A", "C"], "{page}");

    let stop = json!({ "iterations": 3, "stopOnFailure": true });
    let run = start_run(
        &mut bob,
        501,
        "api.runs.startWrite",
        input(&conn, &[&c, &b], stop.clone()),
    )
    .await;
    let page = ended(&mut bob, 1500, &conn, &run).await;
    assert_eq!(
        (&page["run"]["state"], &page["run"]["passed"]),
        (&json!("done"), &json!(3))
    );
    let run = start_run(
        &mut bob,
        502,
        "api.runs.startWrite",
        input(&conn, &[&b, &c], stop),
    )
    .await;
    let page = ended(&mut bob, 2000, &conn, &run).await;
    assert_eq!(page["run"]["state"], "stoppedAtFailure");
    assert_eq!(of(&page, "name"), ["B"]);

    // A name that is not in the run and a request with no answer fail; the run goes on.
    let run = start_run(
        &mut bob,
        503,
        "api.runs.startWrite",
        input(&conn, &[&none, &lost], json!({})),
    )
    .await;
    let page = ended(&mut bob, 2500, &conn, &run).await;
    assert_eq!(of(&page, "outcome"), ["failed", "failed"], "{page}");
    assert!(
        page["rows"][1]["error"]
            .as_str()
            .unwrap()
            .contains("Nowhere")
    );

    // One at a time; cancelled while it waits.
    let slow = json!({ "iterations": 50, "delayMs": 60_000 });
    let run = start_run(
        &mut bob,
        504,
        "api.runs.startWrite",
        input(&conn, &[&c], slow.clone()),
    )
    .await;
    bob.call(505, "api.runs.startWrite", input(&conn, &[&c], slow))
        .await;
    bob.error(505, Code::FailedPrecondition).await;
    bob.call(
        506,
        "api.runs.delete",
        json!({ "connId": conn, "runId": run }),
    )
    .await;
    bob.error(506, Code::FailedPrecondition).await;
    bob.call(
        507,
        "api.runs.cancel",
        json!({ "connId": conn, "runId": run }),
    )
    .await;
    bob.result(507).await;
    let page = ended(&mut bob, 3000, &conn, &run).await;
    assert_eq!(page["run"]["state"], "cancelled");
}

#[tokio::test]
async fn a_viewers_run_only_reads_and_a_protected_environment_gets_reads_only() {
    let t = start().await;
    let port = echo_site().await;
    let (mut viewer, conn) = scripted(&t, port, Value::Null, "viewer").await;
    let post = save(
        &mut viewer,
        400,
        &conn,
        "Post",
        outside("POST", "/x"),
        Value::Null,
    )
    .await;
    let sneaky = r#"const r = await pm.sendRequest({ url: "/x", method: "POST" });"#;
    let get = save(
        &mut viewer,
        401,
        &conn,
        "Get",
        outside("GET", "/x"),
        scripts(sneaky, ""),
    )
    .await;
    viewer
        .call(
            500,
            "api.runs.startRead",
            input(&conn, &[&get, &post], json!({})),
        )
        .await;
    let refused = viewer.error(500, Code::InvalidArgument).await;
    assert!(refused.message.contains("Post sends POST"), "{refused:?}");
    viewer
        .call(501, "api.runs.startWrite", input(&conn, &[&get], json!({})))
        .await;
    viewer.error(501, Code::PermissionDenied).await;
    let run = start_run(
        &mut viewer,
        502,
        "api.runs.startRead",
        input(&conn, &[&get], json!({})),
    )
    .await;
    let page = ended(&mut viewer, 1000, &conn, &run).await;
    assert_eq!(of(&page, "outcome"), ["failed"]);
    assert!(
        page["rows"][0]["error"]
            .as_str()
            .unwrap()
            .contains("api.write"),
        "{page}"
    );

    // Another person sees none of it.
    let t = start().await;
    let (mut bob, conn) = scripted(&t, port, Value::Null, "operator").await;
    let post = save(
        &mut bob,
        400,
        &conn,
        "Post",
        outside("POST", "/x"),
        Value::Null,
    )
    .await;
    let coded = save(
        &mut bob,
        401,
        &conn,
        "Coded",
        outside("GET", "/x"),
        scripts("1", ""),
    )
    .await;
    let get = save(
        &mut bob,
        402,
        &conn,
        "Get",
        outside("GET", "/x"),
        Value::Null,
    )
    .await;
    let prod = json!({ "environment": "prod" });
    let run = start_run(
        &mut bob,
        500,
        "api.runs.startWrite",
        input(&conn, &[&post, &coded, &get], prod),
    )
    .await;
    let page = ended(&mut bob, 1000, &conn, &run).await;
    assert_eq!(
        of(&page, "outcome"),
        ["skipped", "skipped", "passed"],
        "{page}"
    );
    assert!(
        page["rows"][0]["error"]
            .as_str()
            .unwrap()
            .contains("protected")
    );
}

#[tokio::test]
async fn a_run_outlives_its_page_and_ends_when_access_goes() {
    let t = start().await;
    let port = echo_site().await;
    let (mut bob, conn) = scripted(&t, port, Value::Null, "operator").await;
    let get = save(
        &mut bob,
        400,
        &conn,
        "Get",
        outside("GET", "/x"),
        Value::Null,
    )
    .await;
    let often = json!({ "iterations": 1000, "delayMs": 40 });
    let run = start_run(
        &mut bob,
        500,
        "api.runs.startWrite",
        input(&conn, &[&get], often),
    )
    .await;
    bob.disconnect().await;

    let mut bob = t.tab(&t.browser_as("human:oidc:bob", &[]).await).await;
    bob.call(1, "profiles.list", json!({ "tool": "api" })).await;
    let id = bob.result(1).await["profiles"][0]["id"].clone();
    bob.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = bob.result(2).await["connId"].clone();
    let at = |page: &Value| page["run"]["passed"].as_u64().unwrap();
    bob.call(3, "api.runs.get", json!({ "connId": conn, "runId": run }))
        .await;
    let before = bob.result(3).await;
    assert_eq!(before["run"]["state"], "running", "{before}");
    tokio::time::sleep(Duration::from_millis(400)).await;
    bob.call(4, "api.runs.get", json!({ "connId": conn, "runId": run }))
        .await;
    assert!(at(&bob.result(4).await) > at(&before), "it goes on");

    // Bob becomes a viewer: the run was started to write.
    let admin_id = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap();
    let browser = t.browser_as(&admin_id.principal_id(), &[]).await;
    let mut admin = t.tab(&browser).await;
    let roles = json!({ "userId": "human:oidc:bob", "assignments": [{ "role": "viewer" }] });
    admin.call(1, "admin.users.setRoles", roles).await;
    admin.result(1).await;
    let mut bob = t.tab(&t.browser_as("human:oidc:bob", &[]).await).await;
    bob.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = bob.result(2).await["connId"].clone();
    let page = ended(&mut bob, 1000, &conn, &run).await;
    assert_eq!(page["run"]["state"], "accessLost", "{page}");
    assert!(at(&page) < 1000);
}
