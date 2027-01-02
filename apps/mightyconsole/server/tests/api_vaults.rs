//! Secrets kept in a vault (DOC-40 §5, TSK-417): a person's own login and the API's, references in
//! a send, a run and a script, what is asked first, and what no log, audit or history may hold.

use std::sync::{Arc, Mutex};

use ambidex::Code;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use mightyconsole_server::vaults::VaultSettings;
use rustls::pki_types::PrivatePkcs8KeyDer;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio_rustls::TlsAcceptor;

use crate::api_send::{echo_site, echoed, header};
use crate::support::*;

type Seen = Arc<Mutex<Vec<(String, String)>>>;

/// A vault over TLS with three tokens; the path `team` holds each one's own value. `seen`: the
/// token and path of each request.
async fn vault() -> (VaultSettings, Seen) {
    let key = rcgen::KeyPair::generate().unwrap();
    let params = rcgen::CertificateParams::new(vec!["localhost".to_owned()]).unwrap();
    let cert = params.self_signed(&key).unwrap();
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(
            vec![cert.der().clone()],
            PrivatePkcs8KeyDer::from(key.serialize_der()).into(),
        )
        .unwrap();
    let acceptor = TlsAcceptor::from(Arc::new(config));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = Seen::default();
    let all = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((tcp, _)) = listener.accept().await {
            let Ok(mut stream) = acceptor.accept(tcp).await else {
                continue;
            };
            let mut data = Vec::new();
            while !data.windows(4).any(|w| w == b"\r\n\r\n") {
                if stream.read_buf(&mut data).await.unwrap_or(0) == 0 {
                    break;
                }
            }
            let head = String::from_utf8_lossy(&data).into_owned();
            let path = head.split(' ').nth(1).unwrap_or_default().to_owned();
            let token = head
                .lines()
                .find_map(|l| l.strip_prefix("x-vault-token: "))
                .unwrap_or_default()
                .to_owned();
            let (status, answer) = match (token.as_str(), path.as_str()) {
                ("tok-ann" | "tok-api" | "tok-new", "/v1/secret/data/team") => {
                    let data = json!({ "password": format!("pw+{token}"), "tricky": "{{hidden}}" });
                    let data = json!({ "data": data, "metadata": { "version": 1 } });
                    (200, json!({ "data": data }))
                }
                ("tok-ann" | "tok-low", "/v1/auth/token/lookup-self") => {
                    (200, json!({ "data": {} }))
                }
                ("tok-ann" | "tok-api" | "tok-new", _) => (404, json!({ "errors": [] })),
                _ => (403, json!({ "errors": ["permission denied"] })),
            };
            all.lock().unwrap().push((token, path));
            let answer = answer.to_string();
            let head = format!(
                "HTTP/1.1 {status} X\r\ncontent-length: {}\r\nconnection: close\r\n\r\n",
                answer.len()
            );
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(answer.as_bytes()).await;
            let _ = stream.shutdown().await;
        }
    });
    let settings = VaultSettings {
        name: "corp".into(),
        address: url::Url::parse(&format!("https://localhost:{port}")).unwrap(),
        ca_pem: Some(cert.pem()),
        namespace: None,
    };
    (settings, seen)
}

const PASSWORD: &str = "vault:corp/secret/data/team#password";

/// `GET /echo` with the header `x-from: value`.
fn request(value: &str, auth: Value) -> Value {
    json!({ "kind": "request", "name": "r", "method": "GET", "path": "/echo", "params": [],
        "headers": [{ "name": "x-from", "value": value }], "auth": auth, "variables": {} })
}

fn sending(conn: &Value, request: &Value) -> Value {
    json!({ "connId": conn, "environment": "dev", "request": request })
}

/// The first field at fault and the message.
fn why(e: &ambidex::ErrorPayload) -> String {
    format!("{} {}", e.message, e.details.clone().unwrap_or_default())
}

#[tokio::test]
async fn a_send_reads_a_vault_with_the_right_login_and_shows_no_value() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let options = mightyconsole_server::StartOptions {
        audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
        ..mightyconsole_server::StartOptions::default()
    };
    let (settings, seen) = vault().await;
    let t = start_configured(None, options, |c| c.vaults = vec![settings]).await;
    let port = echo_site().await;
    let admin = t.server.store().account_by_username("admin").unwrap();
    let admin = admin.unwrap().principal_id();
    let mut tab = t.tab(&t.browser_as(&admin, &[]).await).await;
    let none = json!({ "kind": "none" });
    let basic = json!({ "kind": "scheme", "scheme": "team" });

    tab.call(1, "vaults.list", json!({})).await;
    assert_eq!(tab.result(1).await, json!({ "names": ["corp"] }));

    // The API's login: given in parts with a save, kept as one secret, never on its own.
    let fields = json!({
        "onServerHost": true,
        "environments": [{ "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}/v1"),
            "variables": { "shared": format!("{{{{{PASSWORD}}}}}") } }],
        "extraSchemes": [{ "type": "basic", "name": "team" }],
    });
    let api = |secrets: Value| json!({ "tool": "api", "name": "x", "owner": { "kind": "shared" }, "fields": fields, "secrets": secrets });
    for (secrets, at) in [
        (json!({ "vaults.nowhere.token": "tok-api" }), "no vault"),
        (json!({ "vaults.corp.roleId": "role" }), "secret id"),
        (json!({ "vaults.corp": "tok-api" }), "vaults.corp"),
    ] {
        tab.call(2, "profiles.create", api(secrets)).await;
        let e = why(&tab.error(2, Code::InvalidArgument).await);
        assert!(e.contains(at) && !e.contains("tok-api"), "{e}");
    }
    let part = format!("{{{{{PASSWORD}}}}}");
    let secrets = json!({ "vaults.corp.token": "tok-api",
        "environments.dev.schemes.team.username": "svc",
        "environments.dev.schemes.team.password": part });
    tab.call(3, "profiles.create", api(secrets)).await;
    let made = tab.result(3).await;
    let id = made["id"].clone();
    let owner = json!({ "owner": { "kind": "profile", "id": id } });
    tab.call(4, "secrets.status", owner.clone()).await;
    let kept = tab.result(4).await.to_string();
    assert!(kept.contains("vaults.corp") && !kept.contains("token"));
    tab.call(5, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(5).await["connId"].clone();

    // The API's credential is read with its login; I need none of my own for it.
    tab.call(6, "api.send.read", sending(&conn, &request("x", basic)))
        .await;
    let out = tab.result(6).await;
    let expected = format!("Basic {}", BASE64.encode("svc:pw+tok-api"));
    assert_eq!(
        header(&echoed(&out), "authorization"),
        Some(expected.as_str())
    );
    assert_eq!(seen.lock().unwrap()[0].0, "tok-api");

    // An API without a login says that it is the API's that is missing, not mine.
    let secrets = json!({ "environments.dev.schemes.team.username": "svc",
        "environments.dev.schemes.team.password": part });
    let mut other = api(secrets);
    other["name"] = json!("y");
    tab.call(41, "profiles.create", other).await;
    let other = tab.result(41).await["id"].clone();
    tab.call(42, "api.connect", json!({ "profileId": other }))
        .await;
    let other = tab.result(42).await["connId"].clone();
    let basic = json!({ "kind": "scheme", "scheme": "team" });
    tab.call(43, "api.send.read", sending(&other, &request("x", basic)))
        .await;
    let e = tab.error(43, Code::InvalidArgument).await;
    assert_eq!(e.details.as_ref().unwrap()["field"], "vaults.noApiLogin");

    // My request needs mine: refused before anything is asked or sent.
    let mine = request(&part, none.clone());
    tab.call(7, "api.send.read", sending(&conn, &mine)).await;
    let e = why(&tab.error(7, Code::InvalidArgument).await);
    assert!(e.contains("your own login") && e.contains(PASSWORD), "{e}");
    assert_eq!(seen.lock().unwrap().len(), 1);

    let login = |token: &str| json!({ "vault": "corp", "token": token });
    // One the vault does not take is not kept.
    tab.call(31, "vaults.login.set", login("tok-bad")).await;
    let e = tab.error(31, Code::InvalidArgument).await;
    assert_eq!(e.details.as_ref().unwrap()["field"], "vaults.login");
    assert!(why(&e).contains("refused the login") && !why(&e).contains("tok-bad"));
    tab.call(32, "vaults.login.status", json!({})).await;
    assert_eq!(tab.result(32).await["logins"], json!([]));
    tab.call(8, "vaults.login.set", login("tok-low")).await;
    assert_eq!(tab.result(8).await["kind"], "token");
    tab.call(9, "api.send.read", sending(&conn, &mine)).await;
    let e = why(&tab.error(9, Code::InvalidArgument).await);
    assert!(e.contains("refuses secret/data/team"), "{e}");
    tab.call(10, "vaults.login.set", login("tok-ann")).await;
    tab.result(10).await;
    tab.call(11, "vaults.login.status", json!({})).await;
    let status = tab.result(11).await;
    assert_eq!(status["logins"][0]["vault"], "corp");
    assert!(!status.to_string().contains("tok-"));

    // My value, masked in what the answer shows; the preview asks no vault.
    let before = seen.lock().unwrap().len();
    tab.call(12, "api.send.preview", sending(&conn, &mine))
        .await;
    tab.result(12).await;
    assert_eq!(seen.lock().unwrap().len(), before);
    tab.call(13, "api.send.read", sending(&conn, &mine)).await;
    let out = tab.result(13).await;
    assert_eq!(header(&echoed(&out), "x-from"), Some("pw+tok-ann"));
    let mut shown = out.clone();
    shown.as_object_mut().unwrap().remove("body");
    assert!(!shown.to_string().contains("pw+tok"), "{shown}");
    // What it holds is text: never filled in further.
    let tricky = request("{{vault:corp/secret/data/team#tricky}}", none.clone());
    tab.call(14, "api.send.read", sending(&conn, &tricky)).await;
    let out = tab.result(14).await;
    assert_eq!(header(&echoed(&out), "x-from"), Some("{{hidden}}"));
    assert_eq!(seen.lock().unwrap().len(), before + 1, "kept for a while");
    tab.call(15, "vaults.forget", json!({})).await;
    tab.result(15).await;
    tab.call(16, "api.send.read", sending(&conn, &mine)).await;
    tab.result(16).await;
    assert_eq!(seen.lock().unwrap().len(), before + 2, "read again now");

    // A shared variable that names one: asked the first time, then known.
    let shared = request("{{shared}}", none.clone());
    tab.call(17, "api.send.read", sending(&conn, &shared)).await;
    let e = tab.error(17, Code::InvalidArgument).await;
    assert_eq!(e.details.as_ref().unwrap()["field"], "acceptedReferences");
    assert_eq!(e.details.as_ref().unwrap()["names"], json!([PASSWORD]));
    let mut accepted = sending(&conn, &shared);
    accepted["acceptedReferences"] = json!([PASSWORD]);
    for (n, input) in [(18, accepted), (19, sending(&conn, &shared))] {
        tab.call(n, "api.send.read", input).await;
        let out = tab.result(n).await;
        assert_eq!(header(&echoed(&out), "x-from"), Some("pw+tok-ann"));
    }

    // One that is no reference, and one that is not there, say so.
    for (value, at) in [
        ("{{vault:corp/sys/seal-status#x}}", "not a reference"),
        ("{{vault:other/secret/data/team#x}}", "no vault"),
        ("{{vault:corp/secret/data/team#none}}", "no key none"),
        ("{{vault:corp/secret/data/gone#x}}", "nothing at"),
    ] {
        let input = sending(&conn, &request(value, none.clone()));
        tab.call(20, "api.send.read", input).await;
        let e = why(&tab.error(20, Code::InvalidArgument).await);
        assert!(e.contains(at), "{value}: {e}");
    }
    for (reference, exists) in [
        (PASSWORD, true),
        ("vault:corp/secret/data/team#none", false),
    ] {
        let input = json!({ "connId": conn, "reference": reference });
        tab.call(21, "vaults.check", input).await;
        let out = tab.result(21).await;
        assert_eq!(out["exists"], exists);
        assert_eq!(
            out["why"],
            if exists { json!(null) } else { json!("noKey") }
        );
        assert!(!out.to_string().contains("pw+tok"));
    }

    // Mine to a script of mine, as a secret variable; not to one of the API's.
    let mut scripted = mine.clone();
    scripted["scripts"] = json!({ "on": true, "before":
        format!("pm.variables.set('got', pm.variables.replaceIn('{part}')); pm.request.headers.add({{ key: 'x-script', value: '{{{{got}}}}' }}); console.log(pm.variables.get('got'));"),
        "after": "" });
    tab.call(22, "api.send.write", sending(&conn, &scripted))
        .await;
    let out = tab.result(22).await;
    assert_eq!(header(&echoed(&out), "x-script"), Some("pw+tok-ann"));
    let mut shown = out;
    shown.as_object_mut().unwrap().remove("body");
    assert!(!shown.to_string().contains("pw+tok"), "{shown}");

    // One that only the script adds is read after it, and masked in what the next script prints.
    let mut adds = request("x", none.clone());
    adds["scripts"] = json!({ "on": true,
        "before": format!("pm.request.headers.add({{ key: 'x-script', value: '{part}' }});"),
        "after": "console.log(pm.response.text());" });
    tab.call(29, "vaults.forget", json!({})).await;
    tab.result(29).await;
    tab.call(30, "api.send.write", sending(&conn, &adds)).await;
    let out = tab.result(30).await;
    assert_eq!(header(&echoed(&out), "x-script"), Some("pw+tok-ann"));
    let mut shown = out;
    shown.as_object_mut().unwrap().remove("body");
    assert!(shown.to_string().contains("x-script"), "{shown}");
    assert!(!shown.to_string().contains("pw+tok"), "{shown}");

    // The history has none of it.
    tab.call(23, "api.history.list", json!({ "connId": conn }))
        .await;
    let history = tab.result(23).await.to_string();
    assert!(!history.contains("pw+tok") && !history.contains("tok-ann"));

    // A new address of the API: its login goes, since an editor could have its value sent there.
    let mut moved = made["fields"].clone();
    moved["environments"][0]["name"] = json!("renamed");
    let update = json!({ "id": id, "etag": made["etag"], "fields": moved });
    tab.call(24, "profiles.update", update).await;
    let out = tab.result(24).await;
    tab.call(25, "secrets.status", owner.clone()).await;
    assert!(tab.result(25).await.to_string().contains("vaults.corp"));
    let more = json!({ "id": "two", "name": "two", "baseUrl": "https://elsewhere.example" });
    moved["environments"].as_array_mut().unwrap().push(more);
    let update = json!({ "id": id, "etag": out["profile"]["etag"], "fields": moved });
    tab.call(26, "profiles.update", update).await;
    tab.result(26).await;
    tab.call(27, "secrets.status", owner).await;
    let kept = tab.result(27).await.to_string();
    assert!(!kept.contains("vaults.corp"), "{kept}");
    assert!(kept.contains("schemes.team.password"), "{kept}");

    tab.call(28, "vaults.login.remove", json!({ "vault": "corp" }))
        .await;
    assert_eq!(tab.result(28).await["removed"], true);

    let events = log.entries();
    let reads: Vec<String> = events
        .iter()
        .filter(|e| e.action.name == "vaults.read")
        .map(|e| format!("{e:?}"))
        .collect();
    assert!(reads.iter().any(|e| e.contains("\"api\"")));
    assert!(reads.iter().all(|e| e.contains("corp")));
    assert!(reads.iter().any(|e| e.contains("noPath")));
    let all = format!("{events:?}");
    for secret in ["pw+tok", "tok-ann", "tok-api", "tok-bad", "tok-low"] {
        assert!(!all.contains(secret), "{secret}");
    }
}

#[tokio::test]
async fn a_sample_and_a_run_ask_before_a_vault_is_read() {
    let (settings, seen) = vault().await;
    let t = start_configured(None, mightyconsole_server::StartOptions::default(), |c| {
        c.vaults = vec![settings];
    })
    .await;
    let port = echo_site().await;
    let admin = t.server.store().account_by_username("admin").unwrap();
    let admin = admin.unwrap().principal_id();
    let mut tab = t.tab(&t.browser_as(&admin, &[]).await).await;
    let fields = json!({ "onServerHost": true, "environments": [
        { "id": "dev", "name": "dev", "baseUrl": format!("http://127.0.0.1:{port}/v1") }] });
    let api =
        json!({ "tool": "api", "name": "x", "owner": { "kind": "shared" }, "fields": fields });
    tab.call(1, "profiles.create", api).await;
    let id = tab.result(1).await["id"].clone();
    tab.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(2).await["connId"].clone();
    let login = json!({ "vault": "corp", "token": "tok-ann" });
    tab.call(3, "vaults.login.set", login).await;
    tab.result(3).await;
    // The check of the login itself.
    seen.lock().unwrap().clear();

    let part = format!("{{{{{PASSWORD}}}}}");
    let mine = request(&part, json!({ "kind": "none" }));
    let save = json!({ "connId": conn, "request": mine });
    tab.call(4, "api.requests.save", save).await;
    let rid = tab.result(4).await["id"].clone();
    let publish = json!({ "connId": conn, "requestId": rid, "name": "s", "description": "" });
    tab.call(5, "api.samples.publish", publish).await;
    let sample = tab.result(5).await["sample"]["id"].clone();
    let copy = json!({ "connId": conn, "id": sample });
    tab.call(6, "api.samples.copy", copy).await;
    let copy = tab.result(6).await;
    assert_eq!(copy["fromSample"], true);

    // Saved again by a screen that does not know the mark: it stays.
    let mut again = mine.clone();
    again["id"] = copy["id"].clone();
    let save = json!({ "connId": conn, "request": again, "etag": copy["etag"] });
    tab.call(7, "api.requests.save", save).await;
    assert_eq!(tab.result(7).await["fromSample"], true);
    tab.call(8, "api.send.read", sending(&conn, &again)).await;
    let e = tab.error(8, Code::InvalidArgument).await;
    assert_eq!(e.details.unwrap()["field"], "acceptedReferences");

    // A run asks before its first send, since nobody is there during it.
    let mut run = json!({ "connId": conn, "environment": "dev", "name": "r", "requests": [copy["id"]],
        "stopOnFailure": false, "keepBodies": false, "keepVariables": false });
    tab.call(9, "api.runs.startRead", run.clone()).await;
    let e = tab.error(9, Code::InvalidArgument).await;
    assert!(e.details.is_some(), "{e:?}");
    assert_eq!(e.details.unwrap()["field"], "acceptedReferences");
    assert!(seen.lock().unwrap().is_empty());
    run["acceptedReferences"] = json!([PASSWORD]);
    let started = crate::api_runs::start_run(&mut tab, 10, "api.runs.startRead", run).await;
    let page = crate::api_runs::ended(&mut tab, 100, &conn, &started).await;
    assert_eq!(page["run"]["failed"], 0, "{page}");
    assert!(!page.to_string().contains("pw+tok"), "{page}");
    assert_eq!(seen.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn a_confirmed_reference_is_asked_for_again_for_another_grpc_address() {
    use crate::api_grpc::{Api, Reflects, shop_files, synced};
    let (settings, seen) = vault().await;
    let options = mightyconsole_server::StartOptions::default();
    let t = start_configured(None, options, |c| c.vaults = vec![settings]).await;
    let port = echo_site().await;
    let admin = t.server.store().account_by_username("admin").unwrap();
    let admin = admin.unwrap().principal_id();
    let mut tab = t.tab(&t.browser_as(&admin, &[]).await).await;
    let (api, other) = (Api::start(None).await, Api::start(None).await);
    api.reflects(Reflects::On("v1", shop_files(""), Vec::new()));
    let at = |api: &Api| json!(format!("http://127.0.0.1:{}", api.port));
    let mut fields = json!({ "onServerHost": true,
        "environments": [{ "id": "dev", "name": "dev", "grpcUrl": at(&api),
            "baseUrl": format!("http://127.0.0.1:{port}/v1"),
            "variables": { "shared": format!("{{{{{PASSWORD}}}}}") } }] });
    let new =
        json!({ "tool": "api", "name": "x", "owner": { "kind": "shared" }, "fields": fields });
    tab.call(1, "profiles.create", new).await;
    let made = tab.result(1).await;
    tab.call(2, "api.connect", json!({ "profileId": made["id"] }))
        .await;
    let conn = tab.result(2).await["connId"].clone();
    let login = json!({ "vault": "corp", "token": "tok-ann" });
    tab.call(3, "vaults.login.set", login).await;
    tab.result(3).await;
    synced(&mut tab, 4, &conn).await;

    let none = json!({ "kind": "none" });
    let http = sending(&conn, &request("{{shared}}", none.clone()));
    let mut grpc = http.clone();
    grpc["request"] = json!({ "kind": "request", "name": "g", "protocol": "grpc", "method": "POST",
        "path": "/shop.v1.Shop/Get", "params": [], "auth": none, "variables": {},
        "headers": [{ "name": "x-from", "value": "{{shared}}" }],
        "body": { "mediaType": "application/json", "text": "{\"id\":\"a\"}", "form": [] } });
    let confirmed = |input: &Value| {
        let mut input = input.clone();
        input["acceptedReferences"] = json!([PASSWORD]);
        input
    };
    tab.call(5, "api.send.read", confirmed(&http)).await;
    tab.result(5).await;
    let got = |api: &Api| {
        let calls = api
            .got()
            .into_iter()
            .filter(|g| g.path == "/shop.v1.Shop/Get");
        calls
            .map(|g| g.headers["x-from"].clone())
            .collect::<Vec<_>>()
    };
    // The gRPC address is another place than the base URL, and each new one another again.
    for (n, api) in [(10, &api), (20, &other)] {
        if n == 20 {
            fields["environments"][0]["grpcUrl"] = at(api);
            tab.call(21, "profiles.get", json!({ "id": made["id"] }))
                .await;
            let etag = tab.result(21).await["etag"].clone();
            let change = json!({ "id": made["id"], "etag": etag, "fields": fields });
            tab.call(22, "profiles.update", change).await;
            tab.result(22).await;
        }
        let asked = seen.lock().unwrap().len();
        tab.call(n + 3, "api.send.write", grpc.clone()).await;
        let e = tab.error(n + 3, Code::InvalidArgument).await;
        let details = e.details.as_ref().unwrap();
        assert_eq!(details["field"], "acceptedReferences", "{details}");
        assert!(got(api).is_empty());
        assert_eq!(seen.lock().unwrap().len(), asked);
        for (n, input) in [(n + 4, confirmed(&grpc)), (n + 5, grpc.clone())] {
            tab.call(n, "api.send.write", input).await;
            let out = tab.result(n).await;
            assert_eq!(out["grpc"]["status"]["code"], 0, "{out}");
        }
        assert_eq!(got(api), ["pw+tok-ann", "pw+tok-ann"]);
    }
}

#[tokio::test]
async fn a_confirmed_reference_is_asked_for_again_for_each_address_of_graphql() {
    let (settings, seen) = vault().await;
    let options = mightyconsole_server::StartOptions::default();
    let t = start_configured(None, options, |c| c.vaults = vec![settings]).await;
    let mut sites = Vec::new();
    for _ in 0..7 {
        sites.push(format!("http://127.0.0.1:{}", echo_site().await));
    }
    let admin = t.server.store().account_by_username("admin").unwrap();
    let admin = admin.unwrap().principal_id();
    let mut tab = t.tab(&t.browser_as(&admin, &[]).await).await;
    let mut fields = json!({ "onServerHost": true,
        "environments": [{ "id": "dev", "name": "dev", "baseUrl": sites[0],
            "variables": { "shared": format!("{{{{{PASSWORD}}}}}") } }] });
    let new =
        json!({ "tool": "api", "name": "x", "owner": { "kind": "shared" }, "fields": fields });
    tab.call(1, "profiles.create", new).await;
    let made = tab.result(1).await;
    tab.call(2, "api.connect", json!({ "profileId": made["id"] }))
        .await;
    let conn = tab.result(2).await["connId"].clone();
    let login = json!({ "vault": "corp", "token": "tok-ann" });
    tab.call(3, "vaults.login.set", login).await;
    tab.result(3).await;

    let http = sending(&conn, &request("{{shared}}", json!({ "kind": "none" })));
    let mut query = http.clone();
    query["request"]["method"] = json!("POST");
    query["request"]["body"] = json!({ "mediaType": "application/json", "text": "", "form": [],
        "graphql": { "query": "{ a }", "variables": "" } });
    let mut scripted = query.clone();
    scripted["request"]["scripts"] = json!({ "on": true, "after": "", "before": "1;" });
    let mut turned = http.clone();
    turned["request"]["scripts"] = scripted["request"]["scripts"].clone();

    // What changes, what is sent then, whether it is asked about, and where it goes.
    let steps = [
        ("baseUrl", 0, &http, true, 0),
        // Without an address of its own GraphQL goes to the base URL.
        ("baseUrl", 0, &query, false, 0),
        ("graphqlUrl", 1, &query, true, 1),
        ("graphqlUrl", 2, &query, true, 2),
        ("graphqlUrl", 2, &http, false, 0),
        // The document may turn into a subscription.
        ("subscriptionUrl", 3, &query, true, 2),
        // A script may send it below the base URL, or make a GraphQL request of another.
        ("baseUrl", 4, &query, false, 2),
        ("baseUrl", 4, &scripted, true, 2),
        ("graphqlUrl", 1, &query, false, 1),
        ("graphqlUrl", 5, &http, false, 4),
        ("graphqlUrl", 5, &turned, true, 4),
        // The last one stays for the run below: a new base URL, which GraphQL does not go to.
        ("baseUrl", 6, &query, false, 5),
    ];
    for (n, (field, site, input, asks, goes)) in (1u32..).zip(steps) {
        let (n, at) = (n * 10, format!("step {n}: {field} {site}"));
        fields["environments"][0][field] = json!(sites[site]);
        tab.call(n, "profiles.get", json!({ "id": made["id"] }))
            .await;
        let etag = tab.result(n).await["etag"].clone();
        let change = json!({ "id": made["id"], "etag": etag, "fields": fields });
        tab.call(n + 1, "profiles.update", change).await;
        tab.result(n + 1).await;
        let send = match std::ptr::eq(input, &http) {
            true => "api.send.read",
            false => "api.send.write",
        };
        let mut input = input.clone();
        if asks {
            let read = seen.lock().unwrap().len();
            tab.call(n + 2, send, input.clone()).await;
            let e = tab.error(n + 2, Code::InvalidArgument).await;
            let details = e.details.as_ref().unwrap();
            assert_eq!(details["field"], "acceptedReferences", "{at}: {details}");
            assert_eq!(seen.lock().unwrap().len(), read, "{at}");
            input["acceptedReferences"] = json!([PASSWORD]);
        }
        for n in [n + 3, n + 4] {
            tab.call(n, send, input.clone()).await;
            let out = tab.result(n).await;
            assert_eq!(header(&echoed(&out), "x-from"), Some("pw+tok-ann"), "{at}");
            let url = out["url"].as_str().unwrap();
            assert!(url.starts_with(&sites[goes]), "{at}: {url}");
            input.as_object_mut().unwrap().remove("acceptedReferences");
        }
    }

    let save = json!({ "connId": conn, "request": query["request"] });
    tab.call(900, "api.requests.save", save).await;
    let saved = tab.result(900).await;
    let id = saved.get("item").unwrap_or(&saved)["id"].clone();
    let run = json!({ "connId": conn, "environment": "dev", "name": "r", "requests": [id],
        "stopOnFailure": false, "keepBodies": false, "keepVariables": false });
    let started = crate::api_runs::start_run(&mut tab, 901, "api.runs.startWrite", run).await;
    let page = crate::api_runs::ended(&mut tab, 910, &conn, &started).await;
    assert_eq!(page["run"]["failed"], 0, "{page}");
    assert_eq!(page["run"]["passed"], 1, "{page}");
}

#[tokio::test]
async fn a_stream_with_a_confirmed_reference_opens_again() {
    use crate::api_live::{Lines, SSE, Site, at};
    let (settings, _) = vault().await;
    let options = mightyconsole_server::StartOptions::default();
    let t = start_configured(None, options, |c| c.vaults = vec![settings]).await;
    let mut site = Site::start(None).await;
    let admin = t.server.store().account_by_username("admin").unwrap();
    let admin = admin.unwrap().principal_id();
    let mut tab = t.tab(&t.browser_as(&admin, &[]).await).await;
    let fields = json!({ "onServerHost": true, "environments": [{ "id": "dev", "name": "dev",
        "baseUrl": format!("http://127.0.0.1:{}", site.port),
        "variables": { "shared": format!("{{{{{PASSWORD}}}}}") } }] });
    let new =
        json!({ "tool": "api", "name": "x", "owner": { "kind": "shared" }, "fields": fields });
    tab.call(1, "profiles.create", new).await;
    let made = tab.result(1).await;
    tab.call(2, "api.connect", json!({ "profileId": made["id"] }))
        .await;
    let conn = tab.result(2).await["connId"].clone();
    let login = json!({ "vault": "corp", "token": "tok-ann" });
    tab.call(3, "vaults.login.set", login).await;
    tab.result(3).await;

    let mut input = sending(&conn, &request("{{shared}}", json!({ "kind": "none" })));
    input["request"]["settings"] = json!({ "reconnect": true });
    input["acceptedReferences"] = json!([PASSWORD]);
    let (out, api) = crate::api_live::opened(&mut site, &mut tab, 4, input, SSE).await;
    assert_eq!(api.header("x-from"), Some("pw+tok-ann"));
    let id = &out["live"]["liveId"];
    let mut lines = Lines::open(&mut tab, 5, "api.live.openRead", at(&conn, id)).await;
    drop(api);
    assert_eq!(lines.next(&mut tab).await["event"], "reconnecting");
    let mut api = site.next().await;
    assert_eq!(api.header("x-from"), Some("pw+tok-ann"));
    api.say(SSE).await;
    assert_eq!(lines.next(&mut tab).await["event"], "opened");
}

#[tokio::test]
async fn a_websocket_reads_what_its_saved_messages_name_when_it_opens_and_no_more() {
    use crate::api_live::{Lines, Site, at};
    use crate::api_websocket::{accept, heard};
    use futures_util::SinkExt as _;
    use tokio_tungstenite::tungstenite::Message as Frame;

    let (settings, seen) = vault().await;
    let options = mightyconsole_server::StartOptions::default();
    let t = start_configured(None, options, |c| c.vaults = vec![settings]).await;
    let mut site = Site::start(None).await;
    let admin = t.server.store().account_by_username("admin").unwrap();
    let admin = admin.unwrap().principal_id();
    let mut tab = t.tab(&t.browser_as(&admin, &[]).await).await;
    let fields = json!({ "onServerHost": true, "environments": [{ "id": "dev", "name": "dev",
        "baseUrl": format!("http://127.0.0.1:{}", site.port),
        "variables": { "shared": format!("{{{{{PASSWORD}}}}}") } }] });
    let api =
        json!({ "tool": "api", "name": "x", "owner": { "kind": "shared" }, "fields": fields });
    tab.call(1, "profiles.create", api).await;
    let id = tab.result(1).await["id"].clone();
    tab.call(2, "api.connect", json!({ "profileId": id })).await;
    let conn = tab.result(2).await["connId"].clone();
    let login = json!({ "vault": "corp", "token": "tok-ann" });
    tab.call(3, "vaults.login.set", login).await;
    tab.result(3).await;
    let before = seen.lock().unwrap().len();

    let mut input = sending(&conn, &request("x", json!({ "kind": "none" })));
    input["request"]["protocol"] = json!("websocket");
    input["request"]["websocket"] = json!({ "subprotocols": [], "messages": [
        { "name": "Signs in", "format": "text", "text": "{{shared}}" }] });
    // Asked at the opening, for the base URL: nothing is read or sent before the answer.
    tab.call(4, "api.send.write", input.clone()).await;
    let e = tab.error(4, Code::InvalidArgument).await;
    assert_eq!(e.details.as_ref().unwrap()["field"], "acceptedReferences");
    assert_eq!(e.details.as_ref().unwrap()["names"], json!([PASSWORD]));
    assert_eq!(seen.lock().unwrap().len(), before);
    site.quiet().await;

    input["acceptedReferences"] = json!([PASSWORD]);
    tab.call(5, "api.send.write", input).await;
    let mut ws = accept(site.next().await, "").await;
    let live = tab.result(5).await["live"]["liveId"].clone();
    assert_eq!(seen.lock().unwrap().len(), before + 1);
    let mut lines = Lines::open(&mut tab, 6, "api.live.openWrite", at(&conn, &live)).await;

    // One that no saved message names is refused: nothing is read for it, nothing leaves.
    let says = |text: &str| json!({ "connId": conn, "liveId": live, "text": text });
    let other = says("{{vault:corp/secret/data/team#tricky}}");
    tab.call(7, "api.live.message", other).await;
    let e = tab.error(7, Code::InvalidArgument).await;
    assert_eq!(e.details.as_ref().unwrap()["field"], "vaults");
    assert_eq!(seen.lock().unwrap().len(), before + 1);

    tab.call(8, "api.live.message", says("{{shared}}")).await;
    tab.result(8).await;
    assert_eq!(heard(&mut ws).await, Frame::text("pw+tok-ann"));
    ws.send(Frame::text("you said pw+tok-ann")).await.unwrap();
    loop {
        let line = lines.next(&mut tab).await;
        assert!(!line.to_string().contains("pw+tok"), "{line}");
        if line["event"] == "message" {
            break;
        }
    }
}
