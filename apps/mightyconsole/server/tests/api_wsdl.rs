//! Importing a WSDL (DOC-41 §6, TSK-426): read from uploads or from an address below the base URL,
//! nothing else ever asked for, saved as ordinary requests, and a second import knows them. What a
//! file is refused for, and what a sample looks like, is tested beside the reader.

use std::sync::{Arc, Mutex};

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;

use crate::api_send::person;
use crate::support::*;

const INVOICES: &str = include_str!("../../lab/tools/labtools/api_pages/invoices.wsdl");

/// A server that keeps the head of every request it gets: the spec, the WSDL at
/// `/v1/invoices.asmx`, a redirect at `/v1/moved`, more than 32 MiB at `/v1/huge`, else a SOAP answer.
async fn soap_site(wsdl: impl Fn(u16) -> String) -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let asked = Arc::new(Mutex::new(Vec::new()));
    let (seen, wsdl) = (Arc::clone(&asked), wsdl(port));
    tokio::spawn(async move {
        while let Ok((mut tcp, _)) = listener.accept().await {
            let (seen, wsdl) = (Arc::clone(&seen), wsdl.clone());
            tokio::spawn(async move {
                let mut data = Vec::new();
                let mut buf = [0u8; 8192];
                let end = loop {
                    if let Some(at) = data.windows(4).position(|w| w == b"\r\n\r\n") {
                        break at + 4;
                    }
                    match tcp.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => data.extend_from_slice(&buf[..n]),
                    }
                };
                let head = String::from_utf8_lossy(&data[..end]).to_lowercase();
                let length = head
                    .lines()
                    .find_map(|l| l.strip_prefix("content-length: "));
                let length: usize = length.map_or(0, |l| l.trim().parse().unwrap());
                while data.len() < end + length {
                    match tcp.read(&mut buf).await {
                        Ok(0) | Err(_) => return,
                        Ok(n) => data.extend_from_slice(&buf[..n]),
                    }
                }
                let target = head.split(' ').nth(1).unwrap_or_default();
                let path = target.split('?').next().unwrap_or_default();
                let (status, extra, body) = match path {
                    "/openapi.json" => (
                        "200 OK",
                        "",
                        json!({ "openapi": "3.0.3", "info": { "title": "Invoices", "version": "1" }, "paths": {},
                            "security": [{ "bearerAuth": [] }], "components": { "securitySchemes": {
                                "bearerAuth": { "type": "http", "scheme": "bearer" } } } })
                        .to_string(),
                    ),
                    "/v1/invoices.asmx" => ("200 OK", "", wsdl),
                    "/v1/moved" => ("302 Found", "location: /v1/invoices.asmx\r\n", String::new()),
                    "/v1/huge" => ("200 OK", "", " ".repeat(32 * 1024 * 1024 + 1)),
                    _ => ("200 OK", "", "<Done/>".to_owned()),
                };
                seen.lock().unwrap().push(head);
                let head = format!(
                    "HTTP/1.1 {status}\r\ncontent-type: text/xml\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n",
                    body.len()
                );
                let _ = tcp.write_all(head.as_bytes()).await;
                let _ = tcp.write_all(body.as_bytes()).await;
            });
        }
    });
    (port, asked)
}

async fn upload(tab: &mut Tab, n: u32, conn: &Value, name: &str, text: &str) -> Value {
    let start = json!({ "connId": conn, "fileName": name, "size": text.len() });
    tab.call(n, "api.uploads.start", start).await;
    let id = tab.result(n).await["uploadId"].clone();
    for (index, part) in text.as_bytes().chunks(4 * 1024 * 1024).enumerate() {
        let data = BASE64.encode(part);
        let part = json!({ "connId": conn, "uploadId": id, "index": index, "data": data });
        tab.call(n + 1, "api.uploads.part", part).await;
        tab.result(n + 1).await;
    }
    let finish = json!({ "connId": conn, "uploadId": id });
    tab.call(n + 2, "api.uploads.finish", finish).await;
    tab.result(n + 2).await;
    id
}

#[tokio::test]
async fn a_wsdl_becomes_ordinary_requests_and_nothing_it_names_is_asked_for() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        mightyconsole_server::StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..mightyconsole_server::StartOptions::default()
        },
    )
    .await;
    // It names schemas and an address of this very server: were one fetched, the server would know.
    let (port, asked) = soap_site(|port| {
        let import = format!(
            "<wsdl:types><xs:schema><xs:import namespace=\"urn:other\" schemaLocation=\"http://127.0.0.1:{port}/v1/other.xsd\"/><xs:include schemaLocation=\"common.xsd\"/></xs:schema>"
        );
        let own = format!("http://127.0.0.1:{port}/v1/named-by-wsdl");
        INVOICES
            .replacen("<wsdl:types>", &import, 1)
            .replace("http://erp.internal.example:8080/v1/services/invoices", &own)
    })
    .await;
    let store = t.server.store();
    let admin = store.account_by_username("admin").unwrap().unwrap();
    let admin = admin.principal_id();
    let mut admin = t.tab(&t.browser_as(&admin, &[]).await).await;
    let base = format!("http://127.0.0.1:{port}/v1");
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Invoices", "owner": { "kind": "shared" }, "fields": {
                "spec": { "link": format!("http://127.0.0.1:{port}/openapi.json") },
                "environments": [
                    { "id": "dev", "name": "dev", "baseUrl": base },
                    { "id": "prod", "name": "production", "baseUrl": base, "protected": true }],
                "onServerHost": true },
                "secrets": { "environments.dev.schemes.bearerAuth": "api-token-1" } }),
        )
        .await;
    let id = admin.result(1).await["id"].clone();
    let mut viewer = person(&t, &mut admin, 2, "human:oidc:bob", "viewer").await;
    let mut tab = person(&t, &mut admin, 3, "human:oidc:carol", "operator").await;

    let connect = json!({ "profileId": id });
    viewer.call(10, "api.connect", connect.clone()).await;
    let theirs = viewer.result(10).await["connId"].clone();
    let read = json!({ "connId": theirs, "environment": "dev", "uploadIds": [], "address": "/invoices.asmx?wsdl" });
    viewer.call(11, "api.wsdl.read", read).await;
    viewer.error(11, Code::PermissionDenied).await;

    tab.call(10, "api.connect", connect).await;
    let conn = tab.result(10).await["connId"].clone();
    let read = |address: &str, uploads: Value| json!({ "connId": conn, "environment": "dev", "uploadIds": uploads, "address": address });
    let of_wsdl = || {
        let asked = asked.lock().unwrap();
        let asked = asked.iter().filter(|h| !h.contains(" /openapi.json"));
        asked.cloned().collect::<Vec<String>>()
    };
    assert!(of_wsdl().is_empty(), "{:?}", of_wsdl());

    // One request, with no credential; what the file names is listed and never asked for.
    tab.call(
        20,
        "api.wsdl.read",
        read("/invoices.asmx?wsdl&key=k3y", json!([])),
    )
    .await;
    let out = tab.result(20).await;
    let one = of_wsdl();
    assert_eq!(one.len(), 1, "{one:?}");
    assert!(one[0].starts_with("get /v1/invoices.asmx?wsdl&key=k3y "));
    assert!(!one[0].contains("authorization") && !one[0].contains("api-token-1"));
    assert_eq!(
        out["missing"],
        json!([{ "name": format!("http://127.0.0.1:{port}/v1/other.xsd"), "neededBy": "invoices.asmx" },
               { "name": "common.xsd", "neededBy": "invoices.asmx" }])
    );
    let binding = &out["bindings"][0];
    assert_eq!(binding["address"], format!("http://127.0.0.1:{port}"));
    assert_eq!(binding["operations"][4]["unable"], "encoded");
    let made = &binding["operations"][0];
    assert_eq!(
        (&made["name"], &made["existing"]),
        (&json!("GetInvoice"), &json!([]))
    );

    // A redirect is not followed, an address elsewhere is not asked, and the limits hold.
    tab.call(21, "api.wsdl.read", read("/moved", json!([])))
        .await;
    let e = tab.error(21, Code::Unavailable).await;
    assert!(e.message.contains("302"), "{}", e.message);
    assert_eq!(of_wsdl().len(), 2);
    let elsewhere = format!("http://127.0.0.1:{port}/admin?wsdl");
    for (n, address) in [
        (22, elsewhere.as_str()),
        (23, "http://169.254.169.254/a"),
        (24, "/../admin"),
        (25, "//localhost/a"),
    ] {
        tab.call(n, "api.wsdl.read", read(address, json!([]))).await;
        tab.error(n, Code::InvalidArgument).await;
    }
    let ids: Vec<String> = (0..50).map(|n| format!("up-{n}")).collect();
    let read_ids = read("/invoices.asmx", json!(ids));
    tab.call(26, "api.wsdl.read", read_ids).await;
    let e = tab.error(26, Code::InvalidArgument).await;
    assert!(e.message.contains("50"), "{}", e.message);
    let unknown = read("/invoices.asmx", json!(["not-mine"]));
    tab.call(27, "api.wsdl.read", unknown).await;
    tab.error(27, Code::NotFound).await;
    assert_eq!(of_wsdl().len(), 2);
    tab.call(28, "api.wsdl.read", read("/huge", json!([])))
        .await;
    let e = tab.error(28, Code::Unavailable).await;
    assert!(
        e.message.contains("more than 33554432 bytes"),
        "{}",
        e.message
    );

    // From files, with one that was missing; a DTD is an answer that says where.
    let wsdl = upload(&mut tab, 40, &conn, "invoices.wsdl", INVOICES).await;
    let dtd = upload(
        &mut tab,
        43,
        &conn,
        "bad.xsd",
        "<?xml version=\"1.0\"?>\n<!DOCTYPE a>\n<a/>",
    )
    .await;
    let files = |ids: Value| json!({ "connId": conn, "environment": "dev", "uploadIds": ids });
    tab.call(46, "api.wsdl.read", files(json!([wsdl, dtd])))
        .await;
    assert_eq!(
        tab.result(46).await,
        json!({ "refused": { "file": "bad.xsd", "line": 2, "why": "dtd" }, "missing": [], "bindings": [] })
    );
    tab.call(47, "api.wsdl.read", files(json!([wsdl]))).await;
    let out = tab.result(47).await;
    assert_eq!(out["missing"], json!([]));

    let huge = " ".repeat(32 * 1024 * 1024);
    let huge = upload(&mut tab, 60, &conn, "huge.xsd", &huge).await;
    tab.call(63, "api.wsdl.read", files(json!([wsdl, huge])))
        .await;
    let e = tab.error(63, Code::InvalidArgument).await;
    assert!(e.message.contains("32 MiB"), "{}", e.message);

    // Saved as any request, sent as any request: below the base URL, not to the WSDL's address.
    let request = out["bindings"][0]["operations"][0]["request"].clone();
    let save = json!({ "connId": conn, "request": request, "etag": null });
    tab.call(50, "api.requests.save", save).await;
    let saved = tab.result(50).await;
    let send = |env: &str| json!({ "connId": conn, "environment": env, "request": request, "requestId": saved["id"] });
    tab.call(51, "api.send.write", send("dev")).await;
    assert_eq!(tab.result(51).await["status"], 200);
    let sent = of_wsdl().pop().unwrap();
    assert!(sent.starts_with("post /v1/services/invoices "), "{sent}");
    assert!(
        sent.contains("soapaction: \"urn:example:invoices/getinvoice\""),
        "{sent}"
    );
    assert!(
        sent.contains("content-type: text/xml; charset=utf-8"),
        "{sent}"
    );
    tab.call(52, "api.send.write", send("prod")).await;
    let e = tab.error(52, Code::InvalidArgument).await;
    assert!(e.message.contains("protected"), "{}", e.message);

    // Read again, it is there; with another action it has changed. The request stays as it is.
    tab.call(53, "api.wsdl.read", files(json!([wsdl]))).await;
    let again = tab.result(53).await;
    let operations = &again["bindings"][0]["operations"];
    assert_eq!(operations[0]["existing"], json!([{ "changed": false }]));
    assert_eq!(operations[1]["existing"], json!([]));
    let other = INVOICES.replace("invoices/GetInvoice", "invoices/v2/GetInvoice");
    let other = upload(&mut tab, 54, &conn, "invoices.wsdl", &other).await;
    tab.call(57, "api.wsdl.read", files(json!([other]))).await;
    let changed = tab.result(57).await;
    assert_eq!(
        changed["bindings"][0]["operations"][0]["existing"],
        json!([{ "changed": true }])
    );
    tab.call(
        58,
        "api.requests.get",
        json!({ "connId": conn, "id": saved["id"] }),
    )
    .await;
    assert_eq!(tab.result(58).await["request"]["body"], request["body"]);

    // The audit: each read, the address without its query, and the operation of a send.
    let entries = log.entries();
    let of = |action: &str| {
        let own = entries
            .iter()
            .filter(|e| e.action.name == action && e.is_completion());
        own.map(|e| serde_json::to_value(e).unwrap()["detail"].clone())
            .collect::<Vec<_>>()
    };
    let reads = of("api.wsdl.read");
    assert_eq!(
        reads
            .iter()
            .find(|d| d["address"] == "/v1/invoices.asmx")
            .unwrap()["operations"],
        "5"
    );
    assert!(
        reads.iter().any(|d| d["address"] == "/v1/moved"),
        "{reads:?}"
    );
    assert!(reads.iter().any(|d| d["refused"] == "dtd"), "{reads:?}");
    assert_eq!(of("api.send.write")[0]["operation"], "GetInvoice");
    assert!(!format!("{entries:?}").contains("k3y"));
}
