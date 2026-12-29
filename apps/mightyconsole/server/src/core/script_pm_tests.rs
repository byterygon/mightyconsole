//! Scripts as people write them for Postman, with what each must give (DOC-39 §4, §11).

use serde_json::{Value, json};

use super::tests::{Running, refuse, start};
use super::*;

fn input(event: &str) -> Value {
    json!({
        "event": event,
        "request": {
            "method": "POST",
            "url": "{{baseUrl}}/pay?x=1",
            "headers": [{ "key": "Accept", "value": "*/*" }],
            "body": { "mode": "raw", "raw": "{\"a\":1}" },
        },
        "response": {
            "code": 201,
            "status": "Created",
            "headers": [{ "key": "Content-Type", "value": "application/json" }],
            "body": "{\"id\":\"p1\",\"amount\":\"10.0\",\"list\":[1,2]}",
            "timeMs": 12,
            "size": 40,
        },
        "scopes": {
            "environment": { "both": "environment", "e": "1" },
            "shared": { "e": "0", "f": "shared", "c": "shared" },
            "folders": { "f": "folder", "c": "folder" },
            "collection": { "both": "collection", "c": "2" },
            "data": { "row": 7 },
            "local": {},
        },
        "cookies": [{ "name": "sid", "value": "abc" }],
        "info": { "requestName": "Pay", "requestId": "r1", "location": ["Checkout", "Pay"] },
    })
}

/// Stands in for the server.
async fn server(ask: Ask) -> Result<Value, String> {
    match ask {
        Ask::Send(request) if request["url"] == "/refused" => Err("outside the base URL".into()),
        Ask::Send(request) => Ok(json!({
            "code": 200, "status": "OK", "headers": [], "timeMs": 1, "size": 1,
            "body": request.to_string(),
        })),
        Ask::Set(change) if change.name == "a b" => Err("not a variable's name".into()),
        Ask::Set(_) => Ok(Value::Null),
        Ask::Resolve(_) => Err("not for scripts".into()),
        Ask::Dynamic(name) => Ok(json!(format!("<{name}>"))),
        Ask::Cookies(call) => Ok(json!([format!("{:?}", call.action), call.url, call.args])),
    }
}

async fn run(event: &str, source: &str) -> (Result<Value, ScriptError>, Running) {
    let mut worker = start().await;
    // What a script does, not how fast: an unoptimised build beside others that compute.
    worker.1.compute = SEND_TIME;
    let mut input = input(event);
    if event == "prerequest" {
        input.as_object_mut().unwrap().remove("response");
    }
    let script = Script {
        source: source.to_owned(),
        input: input.to_string(),
    };
    let result = worker.run(script, server).await;
    (result.map(Option::unwrap), worker)
}

fn lines(worker: &Running) -> Vec<&str> {
    worker.log.iter().map(|l| l.text.as_str()).collect()
}

#[tokio::test]
async fn tests_pass_and_fail_as_in_postman() {
    let (result, worker) = run(
        "test",
        r#"pm.test("status", () => pm.response.to.have.status(201));
pm.test("reason", () => pm.response.to.have.status("Created"));
pm.test("amount", () => pm.expect(pm.response.json().amount).to.eql("10.00"));
pm.test("words", () => {
  pm.response.to.be.success;
  pm.response.to.be.ok;
  pm.response.to.not.be.error;
  pm.response.to.have.header("content-type", "application/json");
  pm.response.to.have.jsonBody("list[1]", 2);
  pm.response.to.have.jsonSchema({ type: "object", required: ["id"] });
  pm.expect(pm.response.responseTime).to.be.below(200);
  pm.expect(1).to.be.ok;
});
pm.test("schema", () => pm.response.to.have.jsonSchema({ required: ["nope"] }));
pm.test("not found", () => pm.response.to.be.notFound);
pm.test("promise", async () => { await 0; pm.expect(1).to.equal(2); });
pm.test("done", (done) => setTimeout(done, 5));
pm.test.skip("later");
tests["old"] = responseCode.code === 201 && JSON.parse(responseBody).id === "p1";
"#,
    )
    .await;
    result.unwrap();
    let test = |name: &str| worker.tests.iter().find(|t| t.name == name).unwrap();
    for name in ["status", "reason", "words", "done", "old"] {
        assert_eq!(test(name).outcome, TestOutcome::Passed, "{:?}", test(name));
    }
    assert_eq!(test("later").outcome, TestOutcome::Skipped);
    for (name, error, line) in [
        ("amount", "expected '10.0' to deeply equal '10.00'", 3),
        ("schema", "should have required property 'nope'", 14),
        ("not found", "expected response to be 404 but got 201", 15),
        ("promise", "expected 1 to equal 2", 16),
    ] {
        let test = test(name);
        assert_eq!(test.outcome, TestOutcome::Failed, "{name}");
        assert!(test.error.as_ref().unwrap().contains(error), "{test:?}");
        assert_eq!(test.line, Some(line), "{test:?}");
    }
    assert_eq!(worker.tests.len(), 10);
}

#[tokio::test]
async fn a_script_before_the_request_changes_it() {
    let (result, _) = run(
        "prerequest",
        r#"pm.request.method = "PUT";
pm.request.url.query.add({ key: "y", value: "2" });
pm.request.headers.upsert({ key: "accept", value: "text/plain" });
pm.request.headers.add({ key: "X-Sign", value: CryptoJS.HmacSHA256("a", "b").toString() });
pm.request.body.raw = JSON.stringify({ b: 2 });"#,
    )
    .await;
    assert_eq!(
        result.unwrap()["request"],
        json!({
            "method": "PUT",
            "url": "{{baseUrl}}/pay?x=1&y=2",
            "headers": [
                { "key": "accept", "value": "text/plain" },
                { "key": "X-Sign", "value": "cb448b440c42ac8ad084fc8a8795c98f5b7802359c305eabd57ecdb20e248896" },
            ],
            "body": { "mode": "raw", "raw": "{\"b\":2}" },
        })
    );
    let (result, worker) = run("prerequest", "pm.execution.skipRequest(); console.log(1)").await;
    assert_eq!(result.unwrap()["skip"], true);
    assert_eq!(lines(&worker), [""; 0]);
}

#[tokio::test]
async fn variables_are_read_in_order_and_each_change_is_told_at_once() {
    let source = r#"console.log(pm.variables.get("both"), pm.globals.get("both"), pm.iterationData.get("row"));
pm.variables.set("both", "local");
console.log(pm.variables.get("both"), pm.variables.replaceIn("{{c}}/{{f}}/{{nope}}/{{$guid}}"));
pm.environment.set("n", { a: 1 });
postman.clearEnvironmentVariable("e");
console.log(pm.environment.get("e"), pm.environment.get("n"), pm.environment.get("f"));
try { pm.iterationData.set("row", 1) } catch (error) { console.warn(error.message) }
pm.globals.set("a b", 1);"#;
    let mut worker = start().await;
    let changes = std::sync::Mutex::new(Vec::new());
    let script = Script {
        source: source.to_owned(),
        input: input("test").to_string(),
    };
    let ended = worker
        .run(script, |ask| {
            if let Ask::Set(change) = &ask {
                changes.lock().unwrap().push(change.clone());
            }
            server(ask)
        })
        .await;
    // The server's refusal is the script's error, at its line; what it set before stays told.
    let error = ended.unwrap_err();
    assert_eq!(error.message, "Error: not a variable's name");
    assert_eq!(error.line, Some(8));
    let change = |scope, name: &str, value: Option<Value>| Change {
        scope,
        name: name.to_owned(),
        value,
    };
    assert_eq!(
        changes.into_inner().unwrap(),
        [
            change(Scope::Local, "both", Some(json!("local"))),
            change(Scope::Environment, "n", Some(json!({ "a": 1 }))),
            change(Scope::Environment, "e", None),
            change(Scope::Global, "a b", Some(json!(1))),
        ]
    );
    assert_eq!(
        lines(&worker),
        [
            "environment collection 7",
            "local 2/folder/{{nope}}/<$guid>",
            // Mine is gone: the shared one shows.
            "0 {\n  \"a\": 1\n} shared",
            "pm.iterationData is read only",
        ]
    );
    assert_eq!(worker.log[3].level, LogLevel::Warn);
    assert_eq!(worker.log[3].line, Some(7));
}

#[tokio::test]
async fn requests_cookies_and_timers_ask_the_server() {
    let (result, worker) = run(
        "test",
        r#"const answer = await pm.sendRequest({ url: "/a", method: "POST", header: { B: "1" }, body: { mode: "raw", raw: "x" } });
console.log(answer.json().method, answer.json().headers[0].key, answer.json().body.raw);
pm.sendRequest("/refused", (error, response) => console.log(error.message, response));
console.log(pm.cookies.get("sid"), await pm.cookies.jar().get("/", "sid"));
const from = Date.now();
setTimeout(() => console.log("late", Date.now() - from >= 50), 50);
setTimeout(() => console.log("soon"), 1);
let n = 0;
const every = setInterval(() => { if (++n === 3) { clearInterval(every); console.log("three"); } }, 1);
postman.setNextRequest("Refund");"#,
    )
    .await;
    assert_eq!(result.unwrap()["next"], json!({ "name": "Refund" }));
    let mut lines = lines(&worker);
    assert_eq!(lines.pop(), Some("late true"));
    assert_eq!(lines[0], "POST B x");
    for line in [
        "abc [\n  \"Get\",\n  \"/\",\n  [\n    \"sid\"\n  ]\n]",
        "outside the base URL undefined",
        "soon",
        "three",
    ] {
        assert!(lines.contains(&line), "{line}: {lines:?}");
    }
}

#[tokio::test]
async fn an_error_nobody_catches_fails_the_script() {
    for source in [
        "\npm.sendRequest('/a', () => { throw new Error('mine') })",
        "\npm.sendRequest('/a', async () => { await 0; throw new Error('mine') })",
        "\nsetTimeout(() => { throw new Error('mine') }, 1)",
        "\n(async () => { await 0; throw new Error('mine') })()",
    ] {
        let error = run("test", source).await.0.unwrap_err();
        assert_eq!(error.message, "Error: mine", "{source}");
        assert_eq!(error.line, Some(2), "{source}");
    }
    let caught = "pm.sendRequest('/refused').catch(() => console.log('caught'))";
    let (result, worker) = run("test", caught).await;
    result.unwrap();
    assert_eq!(lines(&worker), ["caught"]);
}

#[tokio::test]
async fn what_is_not_supported_says_so() {
    for name in [
        "pm.vault",
        "pm.visualizer",
        "pm.require",
        "pm.mock",
        "pm.message",
        "pm.state",
        "pm.datasets",
        "pm.execution.runRequest",
    ] {
        let error = run("test", &format!("{name}('x')")).await.0.unwrap_err();
        assert_eq!(
            error.message,
            format!("Error: {name} is not available in Mightyconsole")
        );
    }
    let error = run("test", "require('fs')").await.0.unwrap_err();
    assert_eq!(
        error.message,
        "Error: the module 'fs' is not available in Mightyconsole"
    );
}

#[tokio::test]
async fn every_library_works() {
    let (result, worker) = run(
        "test",
        r#"const out = [
  require("chai").expect(1).to.equal(1) && "chai",
  require("lodash").chunk([1, 2], 1).length,
  require("moment")("2026-12-25").format("DD/MM/YYYY"),
  require("uuid").v4() !== require("uuid").v4(),
  require("crypto-js").SHA256("a").toString().slice(0, 8),
  require("crypto-js").AES.decrypt(require("crypto-js").AES.encrypt("text", "k"), "k").toString(CryptoJS.enc.Utf8),
  new (require("ajv"))().validate({ type: "string" }, 1),
  require("tv4").validate(1, { type: "string" }),
  require("csv-parse/lib/sync")("a,b\n1,2", { columns: true })[0].b,
  xml2Json("<a><b>1</b></a>").a.b,
  require("cheerio").load("<p>x</p>")("p").text(),
  require("atob")(require("btoa")("a")),
  require("buffer").Buffer.from("a").toString("hex"),
  require("url").parse("http://a/b?c=1").pathname,
  require("querystring").parse("a=1").a,
  require("util").format("%s!", "a"),
  typeof require("assert").strictEqual,
  require("path").join("a", "..", "b"),
  typeof require("events").EventEmitter,
];
console.log(out.join(" "))"#,
    )
    .await;
    result.unwrap();
    assert_eq!(
        lines(&worker),
        ["chai 2 25/12/2026 true ca978112 text false false 2 1 x a 61 /b 1 a! function b function"]
    );
}

#[tokio::test]
async fn a_body_that_was_not_given_says_why() {
    let mut worker = start().await;
    let mut input = input("test");
    input["response"]["body"] = Value::Null;
    input["response"]["bodyError"] = json!("the body is larger than 8 MiB");
    let script = Script {
        source: "pm.test('body', () => pm.response.json()); pm.response.text()".to_owned(),
        input: input.to_string(),
    };
    let error = worker.run(script, refuse).await.unwrap_err();
    assert_eq!(error.message, "Error: the body is larger than 8 MiB");
    assert_eq!(worker.tests[0].outcome, TestOutcome::Failed);
}
