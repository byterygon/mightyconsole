//! The API client against the lab's `api` stand-in (DOC-30 §3.15, TSK-264): the spec found from
//! each captured Swagger UI page, a spec behind an SSH jump host synced to its second version, and a
//! send through that jump host to the stand-in's echo (TSK-266).
//! Its event stream that drops goes on after the last event (TSK-422). Its SOAP service gives its
//! WSDL, an answer and a fault (TSK-426). Its gRPC port gives its schema and answers each type of
//! call (TSK-428). Its WebSockets echo, close, refuse and flood (TSK-427).
//! Needs `lab up routes`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration api_lab`. The lab's
//! files come from `lab/.generated` (or `MIGHTYCONSOLE_LAB_GENERATED`).
#![cfg(feature = "lab-tests")]

use std::path::PathBuf;

use crate::api_live::Lines;
use crate::support::*;
use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;

/// The stand-in as this machine reaches it, and as the jump hosts do (lab/compose.yaml).
const HERE: &str = "127.0.0.1";
const INTERNAL: &str = "api.routes.internal";

fn credentials() -> Value {
    let dir = std::env::var_os("MIGHTYCONSOLE_LAB_GENERATED")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../lab/.generated"));
    let text = std::fs::read_to_string(dir.join("credentials.json"))
        .unwrap_or_else(|e| panic!("{e} (run `lab up routes`)"));
    let mut lab: Value = serde_json::from_str(&text).unwrap();
    let key = lab["routes"]["jumps"]["keyFile"]
        .as_str()
        .unwrap()
        .to_owned();
    lab["routes"]["jumps"]["key"] = json!(std::fs::read_to_string(dir.join(key)).unwrap());
    lab
}

/// Moves the stand-in's spec to `version` (1 or 2).
async fn set_version(version: u8) {
    let mut tcp = TcpStream::connect((HERE, 8090)).await.unwrap();
    let request = format!(
        "POST /_lab/version HTTP/1.1\r\nhost: {HERE}\r\ncontent-length: 1\r\nconnection: close\r\n\r\n{version}"
    );
    tcp.write_all(request.as_bytes()).await.unwrap();
    let mut answer = String::new();
    tcp.read_to_string(&mut answer).await.unwrap();
    assert!(
        answer.starts_with("HTTP/1.0 200") || answer.starts_with("HTTP/1.1 200"),
        "{answer}"
    );
}

async fn admin_tab(t: &TestServer) -> Tab {
    let admin = t
        .server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id();
    t.tab(&t.browser_as(&admin, &[]).await).await
}

#[tokio::test]
async fn each_captured_page_leads_to_its_spec() {
    let t = start().await;
    let mut tab = admin_tab(&t).await;
    let test = |link: String| {
        json!({ "draft": { "name": "Payments", "secrets": {},
            "fields": { "spec": { "link": link }, "onServerHost": true,
                "environments": [{ "id": "lab", "name": "lab", "baseUrl": format!("http://{HERE}:8090/v1") }] } } })
    };
    for (n, (port, page, spec, title)) in [
        (8090, "/docs", "/openapi.json", "Payments API"),
        (8090, "/swagger", "/swagger/v1/swagger.json", "Payments API"),
        (8090, "/swagger-ui.html", "/v3/api-docs", "Payments API"),
        // NestJS writes the document into its script.
        (8091, "/docs", "/docs/swagger-ui-init.js", "Payments API"),
    ]
    .into_iter()
    .enumerate()
    {
        let id = n as u32 + 1;
        tab.call(id, "api.test", test(format!("http://{HERE}:{port}{page}")))
            .await;
        let out = tab.result(id).await;
        assert_eq!(
            out["spec"]["url"],
            format!("http://{HERE}:{port}{spec}"),
            "{page}: {out}"
        );
        assert_eq!(out["spec"]["title"], title, "{page}: {out}");
    }
    // Several documents: the API's settings pick one.
    for (id, page, names) in [
        (10, "/swagger", ["Payments v1", "Payments v2"]),
        (
            11,
            "/swagger-ui.html",
            ["payments-admin", "payments-public"],
        ),
    ] {
        tab.call(id, "api.test", test(format!("http://{HERE}:8091{page}")))
            .await;
        let out = tab.result(id).await;
        assert!(out["spec"].is_null(), "{page}: {out}");
        let listed: Vec<&str> = out["definitions"]
            .as_array()
            .unwrap()
            .iter()
            .map(|d| d["name"].as_str().unwrap())
            .collect();
        assert_eq!(listed, names, "{page}: {out}");
    }
}

#[tokio::test]
async fn a_spec_behind_a_jump_host_syncs_to_its_second_version() {
    let lab = credentials();
    let jumps = &lab["routes"]["jumps"];
    let t = start().await;
    let mut tab = admin_tab(&t).await;
    let (host, port) = jumps["jump1"].as_str().unwrap().rsplit_once(':').unwrap();
    tab.call(
        1,
        "sshHosts.create",
        json!({ "name": "jump1", "owner": { "kind": "personal" },
                "fields": { "host": host, "port": port.parse::<u16>().unwrap(),
                            "username": jumps["user"], "auth": "privateKey" },
                "secrets": { "privateKey": jumps["key"] },
                "line": { "from": { "kind": "server" }, "method": "tcp" } }),
    )
    .await;
    let jump1 = tab.result(1).await;
    // Its key trusted first, as the tree's Test does.
    tab.call(
        2,
        "sshHosts.test",
        json!({ "fields": jump1["fields"], "secrets": {}, "hostId": jump1["id"] }),
    )
    .await;
    let key = tab
        .error(2, Code::FailedPrecondition)
        .await
        .details
        .unwrap()["hostKey"]
        .clone();
    let mut fields = jump1["fields"].clone();
    fields["hostKey"] =
        json!({ "algorithm": key["algorithm"], "fingerprintSha256": key["fingerprintSha256"] });
    tab.call(
        3,
        "sshHosts.update",
        json!({ "id": jump1["id"], "etag": jump1["etag"], "fields": fields }),
    )
    .await;
    tab.result(3).await;

    set_version(1).await;
    // Reached from jump1: the stand-in's internal name, which only the jump hosts resolve.
    tab.call(
        4,
        "profiles.create",
        json!({ "tool": "api", "name": "Payments", "owner": { "kind": "personal" },
                "fields": { "spec": { "link": format!("http://{INTERNAL}:8090/docs") },
                            "environments": [{ "id": "lab", "name": "lab", "baseUrl": format!("http://{INTERNAL}:8090/v1") }] },
                "line": { "from": { "kind": "sshHost", "id": jump1["id"] }, "method": "sshChannel" } }),
    )
    .await;
    let id = tab.result(4).await["id"].clone();
    tab.call(5, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(5).await["connId"].clone();
    tab.call(6, "api.spec.sync", json!({ "connId": conn, "force": true }))
        .await;
    let first = tab.result(6).await;
    assert!(
        first["outcome"] == "new" || first["outcome"] == "unchanged",
        "{first}"
    );
    assert_eq!(first["version"], 1, "{first}");

    set_version(2).await;
    tab.call(7, "api.spec.sync", json!({ "connId": conn, "force": true }))
        .await;
    let second = tab.result(7).await;
    assert_eq!(second["outcome"], "new", "{second}");
    assert_eq!(second["version"], 2);
    tab.call(
        8,
        "api.spec.changes",
        json!({ "connId": conn, "from": 1, "to": 2 }),
    )
    .await;
    let changes = tab.result(8).await;
    let keys = |list: &str| -> Vec<String> {
        changes[list]
            .as_array()
            .unwrap()
            .iter()
            .map(|e| e["key"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(keys("added"), ["GET /users"], "{changes}");
    assert_eq!(keys("removed"), ["GET /payments"], "{changes}");
    set_version(1).await;

    // A send through the jump host (TSK-266): the echo sees the exact target, and a redirect
    // under the base comes back with the path to follow.
    let request = |path: &str| {
        json!({ "connId": conn, "environment": "lab",
                "request": { "kind": "request", "name": "echo", "method": "GET", "path": path,
                             "params": [{ "in": "query", "name": "q", "value": "a b", "sendAnyway": true }],
                             "headers": [], "auth": { "kind": "none" }, "variables": {} } })
    };
    tab.call(9, "api.send.read", request("/echo/lab")).await;
    let out = tab.result(9).await;
    assert_eq!(out["status"], 200, "{out}");
    let body = BASE64
        .decode(out["body"]["base64"].as_str().unwrap())
        .unwrap();
    let echo: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(echo["target"], "/v1/echo/lab?q=a+b", "{echo}");
    tab.call(10, "api.send.read", request("/echo/redirect"))
        .await;
    let out = tab.result(10).await;
    assert_eq!(out["status"], 302, "{out}");
    assert_eq!(out["redirect"]["follow"], "/echo/moved", "{out}");

    // A file uploaded in a part goes out as the body, streamed with its length.
    tab.call(
        11,
        "api.uploads.start",
        json!({ "connId": conn, "fileName": "lab.bin", "size": 8 }),
    )
    .await;
    let upload = tab.result(11).await["uploadId"].clone();
    tab.call(
        12,
        "api.uploads.part",
        json!({ "connId": conn, "uploadId": upload, "index": 0, "data": BASE64.encode(b"lab\0file") }),
    )
    .await;
    tab.result(12).await;
    tab.call(
        13,
        "api.uploads.finish",
        json!({ "connId": conn, "uploadId": upload }),
    )
    .await;
    tab.result(13).await;
    tab.call(
        14,
        "api.send.write",
        json!({ "connId": conn, "environment": "lab",
                "request": { "kind": "request", "name": "up", "method": "POST", "path": "/echo/up",
                             "params": [], "headers": [], "auth": { "kind": "none" }, "variables": {},
                             "body": { "mediaType": "", "text": "", "form": [],
                                       "file": { "uploadId": upload, "fileName": "lab.bin", "size": 8 } } } }),
    )
    .await;
    let out = tab.result(14).await;
    let body = BASE64
        .decode(out["body"]["base64"].as_str().unwrap())
        .unwrap();
    let echo: Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(echo["method"], "POST", "{echo}");
    assert_eq!(
        BASE64.decode(echo["body"].as_str().unwrap()).unwrap(),
        b"lab\0file",
        "{echo}"
    );
}

#[tokio::test]
async fn an_event_stream_that_drops_goes_on_and_json_lines_end() {
    let t = start().await;
    let mut tab = admin_tab(&t).await;
    tab.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Events", "owner": { "kind": "personal" },
                "fields": { "onServerHost": true, "environments": [{ "id": "lab", "name": "lab",
                    "baseUrl": format!("http://{HERE}:8090/v1") }] } }),
    )
    .await;
    let id = tab.result(1).await["id"].clone();
    tab.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(2).await["connId"].clone();
    let send = |path: &str, ms: &str| {
        json!({ "connId": conn, "environment": "lab",
                "request": { "kind": "request", "name": "events", "method": "GET", "path": path,
                             "params": [{ "in": "query", "name": "ms", "value": ms, "sendAnyway": true }],
                             "headers": [], "auth": { "kind": "none" }, "variables": {},
                             "settings": { "reconnect": true } } })
    };

    tab.call(3, "api.send.read", send("/echo/events/drops", "1"))
        .await;
    let live = tab.result(3).await["live"].clone();
    assert_eq!(live["protocol"], "sse", "{live}");
    let at = |live: &Value| json!({ "connId": conn, "liveId": live["liveId"] });
    let mut lines = Lines::open(&mut tab, 4, "api.live.openRead", at(&live)).await;
    let mut seen = Vec::new();
    while seen.len() < 5 {
        let line = lines.next(&mut tab).await;
        if line["event"] == "message" {
            seen.push(line["id"].as_str().unwrap().to_owned());
        }
    }
    assert_eq!(seen, ["1", "2", "3", "4", "5"]);
    tab.call(5, "api.live.close", at(&live)).await;
    tab.result(5).await;

    tab.call(6, "api.send.read", send("/echo/lines", "1")).await;
    let live = tab.result(6).await["live"].clone();
    assert_eq!(live["protocol"], "ndjson", "{live}");
    let mut lines = Lines::open(&mut tab, 7, "api.live.openRead", at(&live)).await;
    for n in 1..=5 {
        let line = lines.next(&mut tab).await;
        assert_eq!(line["text"], format!("{{\"n\": {n}}}"), "{line}");
    }
    assert_eq!(lines.end(&mut tab).await["ended"], "ended");
}

#[tokio::test]
async fn a_wsdl_read_from_its_address_gives_requests_the_service_answers() {
    let t = start().await;
    let mut tab = admin_tab(&t).await;
    tab.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Invoices", "owner": { "kind": "personal" },
                "fields": { "spec": { "link": format!("http://{HERE}:8090/openapi.json") }, "onServerHost": true,
                            "environments": [{ "id": "lab", "name": "lab", "baseUrl": format!("http://{HERE}:8090/v1") }] } }),
    )
    .await;
    let id = tab.result(1).await["id"].clone();
    tab.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(2).await["connId"].clone();
    let read = json!({ "connId": conn, "environment": "lab", "uploadIds": [], "address": "/services/invoices?wsdl" });
    tab.call(3, "api.wsdl.read", read).await;
    let out = tab.result(3).await;
    let bindings = out["bindings"].as_array().unwrap();
    assert_eq!(bindings.len(), 2, "{out}");
    let mut n = 4;
    for binding in bindings {
        for (number, status, words) in [
            ("2026-0418", 200, "<inv:total>250.00</inv:total>"),
            ("2026-9999", 500, "Invoice 2026-9999 does not exist."),
        ] {
            let mut request = binding["operations"][0]["request"].clone();
            let sample = request["body"]["text"].as_str().unwrap();
            let (before, rest) = sample.split_once(":number>").unwrap();
            let (_, after) = rest.split_once("</").unwrap();
            request["body"]["text"] = json!(format!("{before}:number>{number}</{after}"));
            let send = json!({ "connId": conn, "environment": "lab", "request": request });
            tab.call(n, "api.send.write", send).await;
            let sent = tab.result(n).await;
            let body = BASE64.decode(sent["body"]["base64"].as_str().unwrap());
            let body = String::from_utf8(body.unwrap()).unwrap();
            assert_eq!(sent["status"], status, "{body}");
            assert!(body.contains(words), "{body}");
            n += 1;
        }
    }
}

#[tokio::test]
async fn its_grpc_services_give_a_schema_and_answer_each_type_of_call() {
    let t = start().await;
    let mut tab = admin_tab(&t).await;
    let environment = json!({ "id": "lab", "name": "lab", "baseUrl": format!("http://{HERE}:8090/v1"),
        "grpcUrl": format!("http://{HERE}:8093") });
    let new = json!({ "tool": "api", "name": "gRPC", "owner": { "kind": "personal" },
        "fields": { "onServerHost": true, "environments": [environment] } });
    tab.call(1, "profiles.create", new).await;
    let id = tab.result(1).await["id"].clone();
    tab.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(2).await["connId"].clone();
    // Every method of the service that the reflection lists; the other one is not there.
    let synced = crate::api_grpc::synced(&mut tab, 3, &conn).await;
    assert_eq!(synced["version"], 1, "{synced}");

    let call = |path: &str, message: Value| {
        json!({ "connId": conn, "environment": "lab", "request": { "kind": "request", "name": "g",
            "protocol": "grpc", "method": "POST", "path": path, "params": [], "headers": [],
            "auth": { "kind": "none" }, "variables": {}, "body": { "mediaType": "application/json",
                "text": message.to_string(), "form": [] } } })
    };
    let payments = |method: &str| format!("/lab.payments.v1.Payments/{method}");
    let body = |out: &Value| -> Value {
        let body = BASE64.decode(out["body"]["base64"].as_str().unwrap());
        serde_json::from_slice(&body.unwrap()).unwrap()
    };
    let get = call(&payments("GetPayment"), json!({ "id": "p-1" }));
    tab.call(4, "api.send.write", get).await;
    let out = tab.result(4).await;
    let paid = json!({ "currency": "EUR", "units": "250" });
    assert_eq!(body(&out), json!({ "id": "p-1", "amount": paid }));
    assert_eq!(out["grpc"]["status"]["name"], "OK");
    assert!(out["headers"].to_string().contains("x-lab-server"));
    let trailers = out["grpc"]["trailers"].to_string();
    assert!(trailers.contains("x-lab-call") && trailers.contains("AAE"));

    let locked = call(&payments("GetPayment"), json!({ "id": "locked" }));
    tab.call(5, "api.send.write", locked).await;
    let status = tab.result(5).await["grpc"]["status"].clone();
    assert_eq!(status["name"], "FAILED_PRECONDITION", "{status}");
    let details = &status["details"];
    let refusal = r#"{"field":"id","reason":"the period is closed"}"#;
    assert_eq!(details[0]["json"], refusal, "{status}");
    assert!(details[1]["base64"].is_string(), "{status}");

    for (n, method, takes) in [
        (10, "WatchPayments", 0),
        (20, "ImportPayments", 2),
        (30, "Talk", 2),
    ] {
        let message = match takes {
            0 => json!({ "count": 2, "ms": 10 }),
            _ => json!({}),
        };
        tab.call(n, "api.send.write", call(&payments(method), message))
            .await;
        let live = tab.result(n).await["live"]["liveId"].clone();
        let at = json!({ "connId": conn, "liveId": live });
        let mut lines = Lines::open(&mut tab, n + 1, "api.live.openWrite", at.clone()).await;
        for m in 0..takes {
            let text = match method {
                "Talk" => json!({ "text": format!("n-{m}") }),
                _ => json!({ "id": format!("p-{m}") }),
            };
            let mut said = at.clone();
            said["text"] = json!(text.to_string());
            tab.call(n + 2 + m, "api.live.message", said).await;
            tab.result(n + 2 + m).await;
        }
        if takes > 0 {
            tab.call(n + 5, "api.live.endSending", at).await;
            tab.result(n + 5).await;
        }
        let mut got = Vec::new();
        let status = loop {
            let line = lines.next(&mut tab).await;
            match line["event"].as_str() {
                Some("message") => got.push(line["text"].as_str().unwrap().to_owned()),
                _ if line["answer"]["grpc"].is_object() => {
                    break line["answer"]["grpc"]["status"]["name"].clone();
                }
                _ => {}
            }
        };
        assert_eq!(status, "OK", "{method}");
        let count = if method == "ImportPayments" { 1 } else { 2 };
        assert_eq!(got.len(), count, "{method}: {got:?}");
        if method == "ImportPayments" {
            assert_eq!(got, [r#"{"count":2}"#]);
        }
        assert_eq!(lines.end(&mut tab).await["ended"], "ended");
    }

    // The service without reflection: from its files.
    let balance = call(
        "/lab.ledger.v1.Ledger/GetBalance",
        json!({ "account": "a" }),
    );
    tab.call(40, "api.send.write", balance.clone()).await;
    tab.error(40, Code::InvalidArgument).await;
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../lab/schemas");
    let read = |path: &str| std::fs::read(dir.join(path)).unwrap();
    let files = ["lab/ledger/ledger.proto", "lab/common/money.proto"];
    let (ledger, money) = (read(files[0]), read(files[1]));
    let files = [(files[0], &*ledger), (files[1], &*money)];
    crate::api_grpc::uploaded(&mut tab, 50, &conn, &files).await;
    tab.call(60, "api.send.write", balance).await;
    let out = tab.result(60).await;
    assert_eq!(body(&out)["amount"]["units"], "1000", "{out}");
}

#[tokio::test]
async fn its_websockets_echo_close_refuse_and_flood() {
    let t = start().await;
    let mut tab = admin_tab(&t).await;
    tab.call(
        1,
        "profiles.create",
        json!({ "tool": "api", "name": "Sockets", "owner": { "kind": "personal" },
                "fields": { "onServerHost": true, "environments": [{ "id": "lab", "name": "lab",
                    "baseUrl": format!("http://{HERE}:8092/ws") }] } }),
    )
    .await;
    let id = tab.result(1).await["id"].clone();
    tab.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(2).await["connId"].clone();
    let send = |path: &str| {
        json!({ "connId": conn, "environment": "lab",
                "request": { "kind": "request", "name": "socket", "protocol": "websocket",
                             "method": "GET", "path": path, "params": [], "headers": [],
                             "auth": { "kind": "none" }, "variables": {},
                             "websocket": { "subprotocols": ["chat.v1"], "messages": [] } } })
    };
    let at = |live: &Value| json!({ "connId": conn, "liveId": live["liveId"] });
    let says = |live: &Value, format: &str, text: &str| json!({ "connId": conn, "liveId": live["liveId"], "format": format, "text": text });

    tab.call(3, "api.send.write", send("/refused")).await;
    let refused = tab.result(3).await;
    assert_eq!(refused["status"], 403, "{refused}");
    assert!(refused["live"].is_null(), "{refused}");

    tab.call(4, "api.send.write", send("/echo")).await;
    let live = tab.result(4).await["live"].clone();
    assert_eq!(live["subprotocol"], "chat.v1", "{live}");
    let mut lines = Lines::open(&mut tab, 5, "api.live.openWrite", at(&live)).await;
    for (n, format, text, back) in [(6, "text", "hello", "hello"), (7, "hex", "00 ff", "AP8=")] {
        tab.call(n, "api.live.message", says(&live, format, text))
            .await;
        tab.result(n).await;
        let line = loop {
            let line = lines.next(&mut tab).await;
            if line["event"] == "message" {
                break line;
            }
        };
        assert_eq!(line["text"], back, "{line}");
        assert_eq!(line["binary"] == true, format == "hex", "{line}");
    }
    tab.call(8, "api.live.close", at(&live)).await;
    tab.result(8).await;

    tab.call(10, "api.send.write", send("/close/4401")).await;
    let live = tab.result(10).await["live"].clone();
    let mut lines = Lines::open(&mut tab, 11, "api.live.openWrite", at(&live)).await;
    tab.call(12, "api.live.message", says(&live, "text", "bye"))
        .await;
    tab.result(12).await;
    let line = loop {
        let line = lines.next(&mut tab).await;
        if line["event"] == "answered" {
            break line;
        }
    };
    let said = json!({ "closeCode": 4401, "closeReason": "as asked" });
    assert_eq!(line["answer"], said, "{line}");
    let end = lines.end(&mut tab).await;
    assert_eq!(end["why"], "4401 as asked", "{end}");

    // A flood is read as the page reads it, and a close ends it.
    tab.call(20, "api.send.write", send("/flood")).await;
    let live = tab.result(20).await["live"].clone();
    let mut lines = Lines::open(&mut tab, 21, "api.live.openWrite", at(&live)).await;
    let mut seen = 0;
    while seen < 2000 {
        let line = lines.next(&mut tab).await;
        if line["event"] == "message" {
            seen += 1;
            assert_eq!(line["text"], format!("flood {seen}"), "{line}");
        }
    }
    tab.call(22, "api.live.close", at(&live)).await;
    tab.result(22).await;
}
