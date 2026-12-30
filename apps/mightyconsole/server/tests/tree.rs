//! The connection tree over the wire (DOC-29, TSK-211): a line travels in the save of the thing
//! it goes into; connect and Test (of a connection and of an SSH host) follow the path and never
//! connect Direct for a thing reached from nothing; a connection's own Reached from removes its
//! secrets, a change higher up keeps them; a command line needs `profiles.hostAccess` and a
//! confirmation; nothing is deleted or moved while something is reached from it; who uses a
//! connection sees what it goes through.

use crate::support::*;
use ambidex::Code;
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

async fn member(t: &TestServer, admin: &mut Tab, id: u32, user: &str) -> Tab {
    with_role(t, admin, id, user, "member").await
}

async fn with_role(t: &TestServer, admin: &mut Tab, id: u32, user: &str, role: &str) -> Tab {
    t.server
        .store()
        .record_oidc_user(user, user, user, None, &[], 1)
        .unwrap();
    admin
        .call(
            id,
            "admin.users.setRoles",
            json!({ "userId": user, "assignments": [{ "role": role }] }),
        )
        .await;
    admin.result(id).await;
    let browser = t.browser_as(user, &[]).await;
    t.tab(&browser).await
}

/// An HTTP CONNECT proxy that answers every CONNECT with `status` (and reads nothing more).
pub(crate) async fn refusing_proxy(status: u16) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if client.read(&mut byte).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let _ = client
                    .write_all(format!("HTTP/1.1 {status} No\r\n\r\n").as_bytes())
                    .await;
            });
        }
    });
    port
}

/// An HTTP CONNECT proxy that joins the client to the address it asked for.
pub(crate) async fn forwarding_proxy() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            tokio::spawn(async move {
                let mut head = Vec::new();
                let mut byte = [0u8; 1];
                while !head.ends_with(b"\r\n\r\n") {
                    if client.read(&mut byte).await.unwrap_or(0) == 0 {
                        return;
                    }
                    head.push(byte[0]);
                }
                let text = String::from_utf8_lossy(&head).to_string();
                let target = text
                    .split_whitespace()
                    .nth(1)
                    .unwrap_or_default()
                    .to_owned();
                let Ok(mut upstream) = tokio::net::TcpStream::connect(&target).await else {
                    let _ = client.write_all(b"HTTP/1.1 502 Bad\r\n\r\n").await;
                    return;
                };
                let _ = client.write_all(b"HTTP/1.1 200 OK\r\n\r\n").await;
                let _ = tokio::io::copy_bidirectional(&mut client, &mut upstream).await;
            });
        }
    });
    port
}

/// A plain HTTP server that keeps every byte it receives and answers 404.
async fn recorder() -> (u16, std::sync::Arc<std::sync::Mutex<Vec<u8>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let keep = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let keep = keep.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 4096];
                while let Ok(n) = client.read(&mut buf).await {
                    if n == 0 {
                        return;
                    }
                    keep.lock().unwrap().extend_from_slice(&buf[..n]);
                    let _ = client
                        .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                        .await;
                }
            });
        }
    });
    (port, seen)
}

pub(crate) fn direct() -> Value {
    json!({ "from": { "kind": "server" }, "method": "tcp" })
}

fn nothing() -> Value {
    json!({ "from": null, "method": "tcp" })
}

pub(crate) fn from_proxy(id: &Value) -> Value {
    json!({ "from": { "kind": "proxy", "id": id }, "method": "connect" })
}

pub(crate) fn from_host(id: &Value) -> Value {
    json!({ "from": { "kind": "sshHost", "id": id }, "method": "sshChannel" })
}

pub(crate) async fn proxy(tab: &mut Tab, id: u32, name: &str, port: u16, line: Value) -> Value {
    tab.call(
        id,
        "proxies.create",
        json!({ "name": name, "owner": { "kind": "personal" },
                "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": port, "tls": false },
                "line": line }),
    )
    .await;
    tab.result(id).await["id"].clone()
}

#[tokio::test]
async fn a_connection_follows_its_reached_from_and_never_connects_direct() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let port = refusing_proxy(407).await;
    let p = proxy(&mut a, 1, "corp", port, direct()).await;

    a.call(
        2,
        "profiles.create",
        json!({ "tool": "temporal", "name": "T", "owner": { "kind": "personal" },
                "fields": { "address": "temporal.prod.internal:7233" }, "line": from_proxy(&p) }),
    )
    .await;
    let profile = a.result(2).await;
    assert_eq!(profile["line"]["from"], json!({ "kind": "proxy", "id": p }));
    let id = profile["id"].clone();
    // The proxy is its first hop: its 407 is the error, named after the hop.
    a.call(3, "temporal.connect", json!({ "profileId": id }))
        .await;
    let err = a.error(3, Code::Unauthenticated).await;
    assert_eq!(err.details.unwrap()["hop"]["index"], 0);

    // Its Test follows a draft line too: from nothing is refused, never Direct.
    a.call(
        4,
        "temporal.test",
        json!({ "draft": { "fields": { "address": "temporal.prod.internal:7233" }, "secrets": {},
                           "line": nothing() }, "basedOn": id }),
    )
    .await;
    let err = a.error(4, Code::InvalidArgument).await;
    assert!(
        err.message.contains("Reached from nothing"),
        "{}",
        err.message
    );

    // The proxy reached from nothing leaves everything below it unreached.
    a.call(5, "proxies.get", json!({ "id": p })).await;
    let etag = a.result(5).await["etag"].clone();
    a.call(
        6,
        "proxies.update",
        json!({ "id": p, "etag": etag, "line": nothing(), "impactSeen": 1 }),
    )
    .await;
    a.result(6).await;
    a.call(7, "temporal.connect", json!({ "profileId": id }))
        .await;
    let err = a.error(7, Code::InvalidArgument).await;
    assert!(
        err.message
            .contains("reached through corp, which is reached from nothing"),
        "{}",
        err.message
    );

    // A route beside a Reached from is refused.
    a.call(
        8,
        "profiles.create",
        json!({ "tool": "temporal", "name": "R", "owner": { "kind": "personal" },
                "fields": { "address": "t:7233", "routeId": "R1" }, "line": direct() }),
    )
    .await;
    a.error(8, Code::InvalidArgument).await;
    // NATS follows a path, its Schema Registry with it.
    a.call(
        9,
        "profiles.create",
        json!({ "tool": "nats", "name": "N", "owner": { "kind": "personal" },
                "fields": { "servers": ["nats://n:4222"], "schemaRegistry": { "url": "http://r:8081" } },
                "line": from_proxy(&p) }),
    )
    .await;
    let nats = a.result(9).await["id"].clone();
    // A path that ends in nothing reaches no registry either, and is never left out.
    a.call(
        14,
        "messaging.registry.test",
        json!({ "tool": "nats", "basedOn": nats,
                "draft": { "fields": { "servers": ["nats://n:4222"], "schemaRegistry": { "url": "http://r:8081" } },
                           "secrets": {} } }),
    )
    .await;
    let err = a.error(14, Code::InvalidArgument).await;
    assert!(
        err.message
            .contains("reached through corp, which is reached from nothing"),
        "{}",
        err.message
    );
    a.confirmed(15, "profiles.delete", json!({ "id": nats, "name": "N" }))
        .await;
    a.result(15).await;

    // Nothing is deleted while something is reached from it.
    a.confirmed(10, "proxies.delete", json!({ "id": p, "name": "corp" }))
        .await;
    let err = a.error(10, Code::FailedPrecondition).await;
    assert!(err.message.contains("T (temporal)"), "{}", err.message);
    a.confirmed(11, "profiles.delete", json!({ "id": id, "name": "T" }))
        .await;
    a.result(11).await;
    a.confirmed(12, "proxies.delete", json!({ "id": p, "name": "corp" }))
        .await;
    a.result(12).await;
}

#[tokio::test]
async fn lines_make_no_loop_and_keep_one_owner() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let mut mia = member(&t, &mut a, 1, "human:oidc:mia").await;
    let host = |name: &str, line: Value| {
        json!({ "name": name, "owner": { "kind": "personal" },
                "fields": { "host": format!("{name}.lan"), "username": "ops", "auth": "agent" },
                "line": line })
    };
    a.call(2, "sshHosts.create", host("b", direct())).await;
    let b = a.result(2).await["id"].clone();
    a.call(3, "sshHosts.create", host("c", from_host(&b))).await;
    let c = a.result(3).await;
    assert_eq!(c["line"]["method"], "sshChannel");
    let c = c["id"].clone();
    a.call(4, "sshHosts.get", json!({ "id": b })).await;
    let b_view = a.result(4).await;
    assert_eq!(b_view["usedBy"][0]["name"], "c");
    a.call(
        5,
        "sshHosts.update",
        json!({ "id": b, "etag": b_view["etag"], "line": from_host(&c) }),
    )
    .await;
    let err = a.error(5, Code::InvalidArgument).await;
    assert!(err.message.contains("loop"), "{}", err.message);
    // Another person's host is no source of theirs.
    mia.call(1, "sshHosts.create", host("m", from_host(&b)))
        .await;
    let err = mia.error(1, Code::InvalidArgument).await;
    assert_eq!(err.details.unwrap()["field"], "line.from");
    // b cannot go while c is reached from it.
    a.confirmed(6, "sshHosts.delete", json!({ "id": b, "name": "b" }))
        .await;
    let err = a.error(6, Code::FailedPrecondition).await;
    assert!(err.message.contains("c (sshHost)"), "{}", err.message);
}

#[tokio::test]
async fn a_connection_s_own_reached_from_takes_its_secrets_a_change_higher_up_keeps_them() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let port = refusing_proxy(407).await;
    let p1 = proxy(&mut a, 1, "one", port, direct()).await;
    let p2 = proxy(&mut a, 2, "two", port, direct()).await;
    a.call(
        3,
        "profiles.create",
        json!({ "tool": "temporal", "name": "T", "owner": { "kind": "personal" },
                "fields": { "address": "t.internal:7233" }, "secrets": { "apiKey": "k-1" },
                "line": from_proxy(&p1) }),
    )
    .await;
    let profile = a.result(3).await;
    let id = profile["id"].clone();
    // A change higher up (the proxy's own line) keeps them, as a route's edit did.
    a.call(4, "proxies.get", json!({ "id": p1 })).await;
    let etag = a.result(4).await["etag"].clone();
    a.call(
        5,
        "proxies.update",
        json!({ "id": p1, "etag": etag, "line": direct() }),
    )
    .await;
    a.result(5).await;
    // The same line again is no change either.
    a.call(
        6,
        "profiles.update",
        json!({ "id": id, "etag": profile["etag"], "line": from_proxy(&p1) }),
    )
    .await;
    let same = a.result(6).await;
    assert_eq!(same["removedSecrets"], json!([]));
    // Another way removes them unless the same save sets them.
    a.call(
        7,
        "profiles.update",
        json!({ "id": id, "etag": same["profile"]["etag"], "line": from_proxy(&p2) }),
    )
    .await;
    let moved = a.result(7).await;
    assert_eq!(moved["removedSecrets"], json!(["apiKey"]));
    a.call(
        8,
        "profiles.update",
        json!({ "id": id, "etag": moved["profile"]["etag"], "line": from_proxy(&p1),
                "secrets": { "apiKey": "k-2" } }),
    )
    .await;
    let kept = a.result(8).await;
    assert_eq!(kept["removedSecrets"], json!([]));
    assert_eq!(kept["profile"]["secrets"][0]["field"], "apiKey");
}

#[tokio::test]
async fn a_move_to_another_line_takes_a_connection_s_secrets_and_an_ssh_host_keeps_them_as_its_edit_does()
 {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let port = refusing_proxy(407).await;
    a.call(
        1,
        "admin.workspaces.create",
        json!({ "name": "Payments", "admins": [admin_id(&t)] }),
    )
    .await;
    let ws = json!({ "kind": "workspace", "id": a.result(1).await["id"] });
    a.call(
        2,
        "proxies.create",
        json!({ "name": "P", "owner": ws,
                "fields": { "kind": "httpConnect", "host": "127.0.0.1", "port": port, "tls": false },
                "line": direct() }),
    )
    .await;
    let p = a.result(2).await["id"].clone();
    let mut temporal = Vec::new();
    for (n, name) in ["kept", "moved"].into_iter().enumerate() {
        let call = 3 + n as u32;
        a.call(
            call,
            "profiles.create",
            json!({ "tool": "temporal", "name": name, "owner": { "kind": "personal" },
                    "fields": { "address": "t.internal:7233" }, "secrets": { "apiKey": "k-1" },
                    "line": direct() }),
        )
        .await;
        temporal.push(a.result(call).await["id"].clone());
    }
    // A move that keeps its line keeps its secrets.
    a.call(
        5,
        "profiles.move",
        json!({ "id": temporal[0], "owner": ws }),
    )
    .await;
    let kept = a.result(5).await;
    assert_eq!(kept["removedSecrets"], json!([]));
    assert_eq!(kept["peopleAffected"], 0);
    assert_eq!(kept["profile"]["secrets"][0]["field"], "apiKey");
    // A move to another line removes them, as an edit of its line does (DOC-30 OQ 55).
    a.call(
        6,
        "profiles.move",
        json!({ "id": temporal[1], "owner": ws, "line": from_proxy(&p) }),
    )
    .await;
    let moved = a.result(6).await;
    assert_eq!(moved["removedSecrets"], json!(["apiKey"]));
    assert_eq!(moved["profile"]["secrets"], json!([]));
    // An SSH host's edit of its line keeps its secrets; so does its move to another line.
    let login = json!({ "host": "h.lan", "port": 22, "username": "u", "auth": "password" });
    a.call(
        7,
        "sshHosts.create",
        json!({ "name": "h", "owner": { "kind": "personal" }, "fields": login,
                "secrets": { "password": "pw" }, "line": direct() }),
    )
    .await;
    let host = a.result(7).await;
    let mine = proxy(&mut a, 8, "mine", port, direct()).await;
    a.call(
        9,
        "sshHosts.update",
        json!({ "id": host["id"], "etag": host["etag"], "line": from_proxy(&mine) }),
    )
    .await;
    let edited = a.result(9).await;
    assert_eq!(edited["removedSecrets"], json!([]));
    a.call(
        10,
        "sshHosts.move",
        json!({ "id": host["id"], "owner": ws, "line": from_proxy(&p) }),
    )
    .await;
    let moved = a.result(10).await;
    assert_eq!(moved["line"]["from"]["id"], p);
    assert_eq!(moved["secrets"][0]["field"], "password");
}

#[tokio::test]
async fn a_command_line_needs_host_access_and_a_confirmation() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let mut mia = member(&t, &mut a, 1, "human:oidc:mia").await;
    let command = json!({ "from": { "kind": "server" }, "method": "command",
                          "program": "/bin/false", "args": ["{host}", "{port}"] });
    // A program on the server's machine needs profiles.hostAccess.
    mia.call(
        1,
        "profiles.create",
        json!({ "tool": "temporal", "name": "T", "owner": { "kind": "personal" },
                "fields": { "address": "t.internal:7233" }, "line": command }),
    )
    .await;
    mia.error(1, Code::PermissionDenied).await;

    a.call(
        2,
        "profiles.create",
        json!({ "tool": "temporal", "name": "T", "owner": { "kind": "personal" },
                "fields": { "address": "t.internal:7233" }, "line": command }),
    )
    .await;
    let profile = a.result(2).await;
    assert_eq!(profile["line"]["needsConfirmation"], true);
    assert!(profile["line"].get("confirmed").is_none());
    let id = profile["id"].clone();
    a.call(3, "temporal.connect", json!({ "profileId": id }))
        .await;
    let err = a.error(3, Code::InvalidArgument).await;
    assert!(err.message.contains("nobody confirmed"), "{}", err.message);
    // A confirmation names the line read: one changed since is not confirmed unread.
    let read = profile["line"]["etag"].clone();
    a.call(
        30,
        "profiles.update",
        json!({ "id": id, "etag": profile["etag"],
                "line": { "from": { "kind": "server" }, "method": "command",
                          "program": "/bin/false", "args": ["-x", "{host}", "{port}"] } }),
    )
    .await;
    let swapped = a.result(30).await;
    a.call(
        31,
        "lines.confirm",
        json!({ "thing": { "kind": "connection", "id": id }, "etag": read }),
    )
    .await;
    a.error(31, Code::FailedPrecondition).await;
    a.call(
        4,
        "lines.confirm",
        json!({ "thing": { "kind": "connection", "id": id },
                "etag": swapped["profile"]["line"]["etag"] }),
    )
    .await;
    a.result(4).await;
    a.call(5, "profiles.get", json!({ "id": id })).await;
    let confirmed = a.result(5).await;
    assert!(confirmed["line"]["confirmed"]["by"].is_string());
    // Now it runs: /bin/false exits, and the error is the command's, not the confirmation's.
    a.call(6, "temporal.connect", json!({ "profileId": id }))
        .await;
    let reply = a.frame(6).await;
    let text = String::from_utf8_lossy(&reply.payload).to_string();
    assert!(!text.contains("nobody confirmed"), "{text}");
    // A changed program is not confirmed again.
    a.call(
        7,
        "profiles.update",
        json!({ "id": id, "etag": confirmed["etag"],
                "line": { "from": { "kind": "server" }, "method": "command",
                          "program": "/bin/true", "args": [] } }),
    )
    .await;
    let changed = a.result(7).await;
    assert!(changed["profile"]["line"].get("confirmed").is_none());
}

#[tokio::test]
async fn the_ssh_host_test_follows_its_path() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let port = refusing_proxy(407).await;
    let p = proxy(&mut a, 1, "corp", port, direct()).await;
    let fields = json!({ "host": "bastion.internal", "username": "ops", "auth": "agent" });
    // Through the proxy: its 407 answers, so the Test did not dial bastion.internal Direct.
    a.call(
        2,
        "sshHosts.test",
        json!({ "fields": fields, "secrets": {}, "line": from_proxy(&p) }),
    )
    .await;
    let err = a.error(2, Code::Unauthenticated).await;
    assert_eq!(err.details.unwrap()["hop"]["index"], 0);
    // A saved host reached from nothing is not tested.
    a.call(
        3,
        "sshHosts.create",
        json!({ "name": "bastion", "owner": { "kind": "personal" }, "fields": fields,
                "line": nothing() }),
    )
    .await;
    let host = a.result(3).await["id"].clone();
    a.call(
        4,
        "sshHosts.test",
        json!({ "fields": fields, "secrets": {}, "hostId": host }),
    )
    .await;
    let err = a.error(4, Code::InvalidArgument).await;
    assert!(
        err.message.contains("Reached from nothing"),
        "{}",
        err.message
    );
}

#[tokio::test]
async fn who_uses_a_connection_sees_what_it_goes_through_and_a_move_waits_for_what_hangs_below() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    // A viewer uses shared connections (temporal.read).
    let mut mia = with_role(&t, &mut a, 1, "human:oidc:mia", "viewer").await;
    a.call(
        2,
        "sshHosts.create",
        json!({ "name": "jump", "owner": { "kind": "shared" },
                "fields": { "host": "jump.lan", "username": "ops", "auth": "agent" },
                "line": direct() }),
    )
    .await;
    let jump = a.result(2).await["id"].clone();
    mia.call(1, "sshHosts.list", json!({})).await;
    assert_eq!(mia.result(1).await["hosts"], json!([]));
    a.call(
        3,
        "profiles.create",
        json!({ "tool": "temporal", "name": "Shared T", "owner": { "kind": "shared" },
                "fields": { "address": "t.internal:7233" }, "line": from_host(&jump) }),
    )
    .await;
    a.result(3).await;
    mia.call(2, "sshHosts.list", json!({})).await;
    let hosts = mia.result(2).await;
    assert_eq!(hosts["hosts"][0]["name"], "jump");
    assert_eq!(hosts["hosts"][0]["access"], "use");
    assert_eq!(hosts["hosts"][0]["secrets"], json!([]));

    // A personal connection never hangs under a shared host (DOC-23 (ae)).
    mia.call(
        3,
        "profiles.create",
        json!({ "tool": "temporal", "name": "Mine", "owner": { "kind": "personal" },
                "fields": { "address": "t.internal:7233" }, "line": from_host(&jump) }),
    )
    .await;
    mia.error(3, Code::InvalidArgument).await;

    // The host cannot change owner while the shared connection hangs below it.
    a.call(
        4,
        "admin.workspaces.create",
        json!({ "name": "Ops", "admins": [admin_id(&t)] }),
    )
    .await;
    let ws_id = a.result(4).await["id"].clone();
    a.call(
        5,
        "sshHosts.move",
        json!({ "id": jump, "owner": { "kind": "workspace", "id": ws_id } }),
    )
    .await;
    let err = a.error(5, Code::FailedPrecondition).await;
    assert!(err.message.contains("Shared T"), "{}", err.message);
}

#[tokio::test]
async fn two_lines_are_two_hops_in_order() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let good = forwarding_proxy().await;
    let refusing = refusing_proxy(407).await;
    let p1 = proxy(&mut a, 1, "outer", good, direct()).await;
    let p2 = proxy(&mut a, 2, "inner", refusing, from_proxy(&p1)).await;
    a.call(
        3,
        "profiles.create",
        json!({ "tool": "temporal", "name": "T", "owner": { "kind": "personal" },
                "fields": { "address": "temporal.prod.internal:7233" }, "line": from_proxy(&p2) }),
    )
    .await;
    let id = a.result(3).await["id"].clone();
    // outer lets it through to inner, whose 407 stops it: the second hop.
    a.call(4, "temporal.connect", json!({ "profileId": id }))
        .await;
    let err = a.error(4, Code::Unauthenticated).await;
    assert_eq!(err.details.unwrap()["hop"]["index"], 1);
}

#[tokio::test]
async fn a_saved_secret_never_travels_a_way_that_is_not_saved() {
    const KEY: &str = "lg-key-do-not-leak-4f1";
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let (port, seen) = recorder().await;
    let saved = forwarding_proxy().await;
    let other = forwarding_proxy().await;
    let p1 = proxy(&mut a, 1, "saved", saved, direct()).await;
    let p2 = proxy(&mut a, 2, "other", other, direct()).await;
    let url = format!("http://127.0.0.1:{port}");
    a.call(
        3,
        "profiles.create",
        json!({ "tool": "langgraph", "name": "LG", "owner": { "kind": "personal" },
                "fields": { "url": url }, "secrets": { "apiKey": KEY }, "line": from_proxy(&p1) }),
    )
    .await;
    let id = a.result(3).await["id"].clone();
    let test = |line: Value| json!({ "draft": { "fields": { "url": url }, "secrets": {}, "line": line }, "basedOn": id });
    // A Test through another proxy than the saved one sends its request without the saved key.
    a.call(4, "langgraph.test", test(from_proxy(&p2))).await;
    let _ = a.frame(4).await;
    let sent = String::from_utf8_lossy(&seen.lock().unwrap()).to_string();
    assert!(sent.contains("HTTP/1.1"), "{sent}");
    assert!(!sent.contains(KEY), "{sent}");
    seen.lock().unwrap().clear();
    // Through the saved way it goes along.
    a.call(5, "langgraph.test", test(from_proxy(&p1))).await;
    let _ = a.frame(5).await;
    let sent = String::from_utf8_lossy(&seen.lock().unwrap()).to_string();
    assert!(sent.contains(KEY), "{sent}");
}

#[tokio::test]
async fn a_change_of_the_way_to_things_below_needs_the_impact_check() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let host = |name: &str, line: Value| {
        json!({ "name": name, "owner": { "kind": "personal" },
                "fields": { "host": format!("{name}.lan"), "username": "ops", "auth": "agent" },
                "line": line })
    };
    a.call(1, "sshHosts.create", host("b", direct())).await;
    let b = a.result(1).await;
    let b_id = b["id"].clone();
    a.call(2, "sshHosts.create", host("c", from_host(&b_id)))
        .await;
    let c_id = a.result(2).await["id"].clone();
    a.call(
        3,
        "profiles.create",
        json!({ "tool": "temporal", "name": "T", "owner": { "kind": "personal" },
                "fields": { "address": "t.internal:7233" }, "line": from_host(&c_id) }),
    )
    .await;
    a.result(3).await;

    a.call(
        4,
        "lines.impact",
        json!({ "thing": { "kind": "sshHost", "id": b_id } }),
    )
    .await;
    let impact = a.result(4).await;
    assert_eq!(impact["total"], 2);
    assert_eq!(impact["hidden"], 0);
    let names: Vec<&str> = impact["affected"]
        .as_array()
        .unwrap()
        .iter()
        .map(|i| i["name"].as_str().unwrap())
        .collect();
    assert_eq!(names, ["T", "c"]);

    // Another address for b, without having seen what it reaches: refused.
    let moved = json!({ "host": "b2.lan", "username": "ops", "auth": "agent" });
    a.call(
        5,
        "sshHosts.update",
        json!({ "id": b_id, "etag": b["etag"], "fields": moved }),
    )
    .await;
    let err = a.error(5, Code::FailedPrecondition).await;
    assert!(err.message.contains("lines.impact"), "{}", err.message);
    // Another line, the same.
    a.call(
        6,
        "sshHosts.update",
        json!({ "id": b_id, "etag": b["etag"], "line": nothing() }),
    )
    .await;
    a.error(6, Code::FailedPrecondition).await;
    // A rename changes no way: no check.
    a.call(
        7,
        "sshHosts.update",
        json!({ "id": b_id, "etag": b["etag"], "name": "bastion" }),
    )
    .await;
    let renamed = a.result(7).await;
    // Having seen both, the address changes.
    a.call(
        8,
        "sshHosts.update",
        json!({ "id": b_id, "etag": renamed["host"]["etag"], "fields": moved, "impactSeen": 2 }),
    )
    .await;
    a.result(8).await;
}

/// TSK-212 (DOC-29 "Docker"): a Docker unix socket reached from an SSH host is opened on that
/// host, through the host's whole path, and needs no host access; never through a proxy or a
/// command, and never this server's own socket.
#[tokio::test]
async fn a_docker_socket_on_an_ssh_host_goes_through_the_host_s_path() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let mut mia = member(&t, &mut a, 1, "human:oidc:mia").await;
    let port = refusing_proxy(407).await;
    let p = proxy(&mut mia, 2, "corp", port, direct()).await;
    mia.call(
        3,
        "sshHosts.create",
        json!({ "name": "c", "owner": { "kind": "personal" },
                "fields": { "host": "docker.internal", "username": "ops", "auth": "agent" },
                "line": from_proxy(&p) }),
    )
    .await;
    let c = mia.result(3).await["id"].clone();
    let socket = json!({ "transport": "socket", "socketPath": "/var/run/docker.sock" });

    // Without profiles.hostAccess: the socket is c's, not this machine's.
    mia.call(
        4,
        "profiles.create",
        json!({ "tool": "docker", "name": "D", "owner": { "kind": "personal" },
                "fields": socket, "line": from_host(&c) }),
    )
    .await;
    let profile = mia.result(4).await;
    let id = profile["id"].clone();
    // c is behind the proxy: its 407 is the error, so the tool logged into c through c's path.
    mia.call(5, "docker.connect", json!({ "profileId": id }))
        .await;
    let err = mia.error(5, Code::Unauthenticated).await;
    assert_eq!(err.details.unwrap()["hop"]["index"], 0);
    // The Test follows it too, the stored line and a draft one.
    mia.call(
        6,
        "docker.test",
        json!({ "draft": { "fields": socket, "secrets": {} }, "basedOn": id }),
    )
    .await;
    mia.error(6, Code::Unauthenticated).await;
    mia.call(
        7,
        "docker.test",
        json!({ "draft": { "fields": socket, "secrets": {}, "line": from_host(&c) } }),
    )
    .await;
    mia.error(7, Code::Unauthenticated).await;

    // Taking it to this server makes it the server's own socket: host access, also in a Test.
    mia.call(
        8,
        "profiles.update",
        json!({ "id": id, "etag": profile["etag"], "line": direct() }),
    )
    .await;
    mia.error(8, Code::PermissionDenied).await;
    mia.call(
        9,
        "docker.test",
        json!({ "draft": { "fields": socket, "secrets": {}, "line": direct() }, "basedOn": id }),
    )
    .await;
    mia.error(9, Code::PermissionDenied).await;

    // Never through a proxy or a command.
    for (n, line, field) in [
        (10, from_proxy(&p), "line.from"),
        (
            11,
            json!({ "from": { "kind": "sshHost", "id": c }, "method": "sshCommand",
                    "command": "nc -U /var/run/docker.sock" }),
            "line.method",
        ),
    ] {
        a.call(
            n,
            "profiles.create",
            json!({ "tool": "docker", "name": format!("D{n}"), "owner": { "kind": "personal" },
                    "fields": socket, "line": line }),
        )
        .await;
        let err = a.error(n, Code::InvalidArgument).await;
        assert_eq!(err.details.unwrap()["field"], field, "{}", err.message);
    }

    // An SSH host reached Direct: the tool speaks SSH to it, never opens the local socket. The
    // listener keeps what the client sends first, then hangs up.
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let keep = seen.clone();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let mut buf = [0u8; 256];
            if let Ok(n) = client.read(&mut buf).await {
                keep.lock().unwrap().extend_from_slice(&buf[..n]);
            }
        }
    });
    mia.call(
        12,
        "sshHosts.create",
        json!({ "name": "near", "owner": { "kind": "personal" },
                "fields": { "host": "127.0.0.1", "port": port, "username": "ops", "auth": "agent" },
                "line": direct() }),
    )
    .await;
    let near = mia.result(12).await["id"].clone();
    mia.call(
        13,
        "profiles.create",
        json!({ "tool": "docker", "name": "near", "owner": { "kind": "personal" },
                "fields": socket, "line": from_host(&near) }),
    )
    .await;
    let near_profile = mia.result(13).await["id"].clone();
    mia.call(14, "docker.connect", json!({ "profileId": near_profile }))
        .await;
    mia.frame(14).await;
    assert!(seen.lock().unwrap().starts_with(b"SSH-"));
}

/// An HTTP server that answers every request with `body`, or sends it elsewhere.
async fn file_server(body: String, status: &'static str) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        while let Ok((mut client, _)) = listener.accept().await {
            let mut buf = [0u8; 4096];
            let _ = client.read(&mut buf).await;
            let head = format!(
                "HTTP/1.1 {status}\r\nLocation: http://127.0.0.1:{port}/other\r\nContent-Length: {}\r\n\r\n",
                body.len()
            );
            let _ = client.write_all(head.as_bytes()).await;
            let _ = client.write_all(body.as_bytes()).await;
        }
    });
    port
}

fn by_pac(pac: Value) -> Value {
    json!({ "from": { "kind": "server" }, "method": "pac", "pac": pac })
}

#[tokio::test]
async fn a_pac_file_picks_the_proxy_and_its_password_stays_with_the_file_it_was_typed_for() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let mut mia = member(&t, &mut a, 1, "human:oidc:mia").await;
    let (port, seen) = recorder().await;
    let corp = forwarding_proxy().await;
    let dead = closed_port();
    let text = format!(
        "function FindProxyForURL(url, host) {{\n\
         if (url === 'https://127.0.0.1:{port}/') return 'PROXY 127.0.0.1:{}; PROXY 127.0.0.1:{corp}';\n\
         throw new Error('asked for ' + url); }}",
        dead.addr.port()
    );
    let save = |line: Value| {
        json!({ "tool": "langgraph", "name": "LG", "owner": { "kind": "personal" },
                "fields": { "url": format!("http://127.0.0.1:{port}") }, "line": line })
    };

    // The file is read by the server and its answer opens connections there: profiles.hostAccess.
    mia.call(1, "profiles.create", save(by_pac(json!({ "text": text }))))
        .await;
    mia.error(1, Code::PermissionDenied).await;
    mia.call(
        2,
        "lines.fetchPac",
        json!({ "url": format!("http://127.0.0.1:{port}/") }),
    )
    .await;
    mia.error(2, Code::PermissionDenied).await;
    assert!(seen.lock().unwrap().is_empty());

    // The first proxy is dead, the second one carries the request.
    a.call(3, "profiles.create", save(by_pac(json!({ "text": text }))))
        .await;
    let profile = a.result(3).await;
    assert_eq!(profile["line"]["pac"], json!({ "bytes": text.len() }));
    let id = profile["id"].clone();
    a.call(4, "langgraph.connect", json!({ "profileId": id }))
        .await;
    let _ = a.frame(4).await;
    assert!(String::from_utf8_lossy(&seen.lock().unwrap()).contains("HTTP/1.1"));
    let thing = json!({ "thing": { "kind": "connection", "id": id } });
    a.call(5, "lines.pac", thing.clone()).await;
    assert_eq!(a.result(5).await["text"], text);
    // Another person's personal connection has no file for me.
    mia.call(3, "lines.pac", thing).await;
    mia.error(3, Code::NotFound).await;

    // A file that fails refuses the connection: never Direct.
    seen.lock().unwrap().clear();
    a.call(
        6,
        "langgraph.test",
        json!({ "draft": { "fields": { "url": format!("http://127.0.0.1:{port}") }, "secrets": {},
                           "line": by_pac(json!({ "text": "function FindProxyForURL() { nothing.here }" })) },
                "basedOn": id }),
    )
    .await;
    let reply = String::from_utf8_lossy(&a.frame(6).await.payload).to_string();
    assert!(reply.contains("the PAC file failed"), "{reply}");
    assert!(seen.lock().unwrap().is_empty());

    // The proxy it picks passes the outbound policy like any other address.
    a.call(
        60,
        "langgraph.test",
        json!({ "draft": { "fields": { "url": format!("http://127.0.0.1:{port}") }, "secrets": {},
                           "line": by_pac(json!({ "text": "function FindProxyForURL() { return 'PROXY 169.254.169.254:80' }" })) },
                "basedOn": id }),
    )
    .await;
    let reply = String::from_utf8_lossy(&a.frame(60).await.payload).to_string();
    assert!(
        reply.contains("169.254.169.254") && reply.contains("outbound"),
        "{reply}"
    );
    assert!(seen.lock().unwrap().is_empty());

    // A login needs its password, and the password needs the same file.
    let update = |etag: &Value, pac: Value| json!({ "id": id, "etag": etag, "line": by_pac(pac) });
    a.call(
        7,
        "profiles.update",
        update(&profile["etag"], json!({ "user": "ada" })),
    )
    .await;
    a.error(7, Code::InvalidArgument).await;
    a.call(
        8,
        "profiles.update",
        update(
            &profile["etag"],
            json!({ "user": "ada", "password": "pac-pw-5d1" }),
        ),
    )
    .await;
    let kept = a.result(8).await["profile"].clone();
    assert_eq!(
        kept["line"]["pac"],
        json!({ "bytes": text.len(), "user": "ada" })
    );
    assert!(!kept.to_string().contains("pac-pw-5d1"));
    a.call(
        9,
        "profiles.update",
        update(&kept["etag"], json!({ "user": "ada" })),
    )
    .await;
    let same = a.result(9).await["profile"].clone();
    a.call(
        10,
        "profiles.update",
        update(
            &same["etag"],
            json!({ "user": "ada", "text": format!("{text} ") }),
        ),
    )
    .await;
    let err = a.error(10, Code::InvalidArgument).await;
    assert!(err.message.contains("password"), "{}", err.message);

    // Nothing hangs below a thing reached by a PAC file.
    let below = proxy(&mut a, 11, "below", corp, by_pac(json!({ "text": text }))).await;
    let mut under = save(from_proxy(&below));
    under["name"] = json!("LG 2");
    a.call(12, "profiles.create", under).await;
    let err = a.error(12, Code::InvalidArgument).await;
    assert!(err.message.contains("PAC file"), "{}", err.message);
}

#[tokio::test]
async fn a_pac_file_is_fetched_once_for_the_form() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let good = file_server("function FindProxyForURL() {}".into(), "200 OK").await;
    a.call(
        1,
        "lines.fetchPac",
        json!({ "url": format!("http://127.0.0.1:{good}/proxy.pac") }),
    )
    .await;
    assert_eq!(a.result(1).await["text"], "function FindProxyForURL() {}");
    for (id, port, says) in [
        (
            2,
            file_server("x".repeat(1024 * 1024 + 1), "200 OK").await,
            "larger than",
        ),
        (
            3,
            file_server(String::new(), "302 Found").await,
            "answered 302",
        ),
        (
            4,
            file_server("gone".into(), "404 Not Found").await,
            "answered 404",
        ),
    ] {
        a.call(
            id,
            "lines.fetchPac",
            json!({ "url": format!("http://127.0.0.1:{port}/p?token=s3cret") }),
        )
        .await;
        let err = a.error(id, Code::Unavailable).await;
        assert!(
            err.message.contains(says) && !err.message.contains("s3cret"),
            "{}",
            err.message
        );
    }
    a.call(5, "lines.fetchPac", json!({ "url": "file:///etc/hosts" }))
        .await;
    a.error(5, Code::InvalidArgument).await;
}
