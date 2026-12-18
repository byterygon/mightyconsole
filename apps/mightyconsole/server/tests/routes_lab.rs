//! The tools through proxies and SSH hosts against the lab (DOC-23 §7, §12; DOC-29): the Docker
//! host on `routes-internal` (which only a proxy or a jump host reaches) over TCP through squid,
//! over TCP with TLS through Dante, and its unix socket on an SSH host behind a jump host;
//! Temporal and LangGraph through squid; NATS with TLS on `routes-internal` through both proxies,
//! a jump host and a command on one, with its session cut (TSK-118); the Schema Registry of NATS
//! and Kafka through both proxies and a jump host (TSK-298); the SSH host Test of a jump
//! host behind another; and Docker over SSH before and after the migration from an old file's route (TSK-211, TSK-212).
//! Needs `lab up routes docker temporal langgraph kafka`; run with
//! `cargo test -p mightyconsole-server --features lab-tests --test integration routes_lab`. The
//! lab's files come from `lab/.generated` (or `MIGHTYCONSOLE_LAB_GENERATED`).
#![cfg(feature = "lab-tests")]

use std::path::PathBuf;

use crate::support::*;
use ambidex::{Code, Kind};
use serde_json::{Value, json};

fn generated() -> PathBuf {
    std::env::var_os("MIGHTYCONSOLE_LAB_GENERATED")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../lab/.generated"))
}

fn credentials() -> Value {
    let path = generated().join("credentials.json");
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|e| panic!("{}: {e} (run `lab up routes docker`)", path.display()));
    serde_json::from_str(&text).unwrap()
}

fn read(relative: &str) -> String {
    std::fs::read_to_string(generated().join(relative)).unwrap()
}

fn s(v: &Value) -> String {
    v.as_str()
        .unwrap_or_else(|| panic!("not a string: {v}"))
        .to_owned()
}

fn split(address: &str) -> (String, u16) {
    let (host, port) = address.rsplit_once(':').unwrap();
    (host.to_owned(), port.parse().unwrap())
}

async fn setup() -> (TestServer, Tab) {
    let t = start().await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    tab.subscribe_events(1).await;
    (t, tab)
}

/// A personal proxy of `kind` at `address` with the lab's login, reached from this server; the
/// Reached from of what goes through it.
async fn proxy_line(
    tab: &mut Tab,
    id: u32,
    name: &str,
    kind: &str,
    login: &Value,
    address: &str,
) -> Value {
    let (host, port) = split(address);
    tab.call(
        id,
        "proxies.create",
        json!({ "name": name, "owner": { "kind": "personal" },
                "fields": { "kind": kind, "host": host, "port": port, "tls": false, "username": login["user"] },
                "password": login["password"],
                "line": { "from": { "kind": "server" }, "method": "tcp" } }),
    )
    .await;
    let proxy = tab.result(id).await["id"].clone();
    json!({ "from": { "kind": "proxy", "id": proxy }, "method": "connect" })
}

/// A personal SSH host with the lab key at `address`; its id. Its host key is trusted on first
/// use, as a person would: from the `HostKey` error of [`trust`].
async fn ssh_host(
    tab: &mut Tab,
    id: u32,
    name: &str,
    address: &str,
    user: &str,
    key_file: &str,
    line: Value,
) -> Value {
    let (host, port) = split(address);
    tab.call(
        id,
        "sshHosts.create",
        json!({ "name": name, "owner": { "kind": "personal" },
                "fields": { "host": host, "port": port, "username": user, "auth": "privateKey" },
                "secrets": { "privateKey": read(key_file) }, "line": line }),
    )
    .await;
    tab.result(id).await
}

/// Saves `host_key` (the details of a `HostKey` error) into the SSH host it names.
async fn trust(tab: &mut Tab, id: u32, host_key: &Value) {
    let host_id = s(&host_key["sshHostId"]);
    tab.call(id, "sshHosts.get", json!({ "id": host_id })).await;
    let host = tab.result(id).await;
    let mut fields = host["fields"].clone();
    fields["hostKey"] = json!({ "algorithm": host_key["algorithm"], "fingerprintSha256": host_key["fingerprintSha256"] });
    tab.call(
        id + 1,
        "sshHosts.update",
        json!({ "id": host_id, "etag": host["etag"], "fields": fields }),
    )
    .await;
    tab.result(id + 1).await;
}

#[tokio::test]
async fn docker_on_the_internal_network_over_tcp_through_squid_and_with_tls_through_dante() {
    let lab = credentials();
    let routes = &lab["routes"];
    let tcp = &lab["docker"]["tcp"];
    let (_t, mut tab) = setup().await;

    // Plain TCP through squid: the Engine's 2375 on routes-internal, which only a route reaches.
    let squid = proxy_line(
        &mut tab,
        2,
        "squid",
        "httpConnect",
        &routes["httpProxy"],
        &s(&routes["httpProxy"]["http"]),
    )
    .await;
    let (internal, _) = split(&s(&tcp["internal"]));
    let plain = json!({ "name": "internal plain", "transport": "tcp", "host": internal, "port": 2375,
                        "unencrypted": { "accepted": true }, "line": squid });
    tab.call(4, "docker.connect", json!({ "profile": plain }))
        .await;
    let out = tab.result(4).await;
    assert_eq!(out["host"]["route"], "squid");
    assert_eq!(out["host"]["unencrypted"], true);

    // TLS through Dante: the TLS runs end to end and is checked for the Engine's own name.
    let dante = proxy_line(
        &mut tab,
        5,
        "dante",
        "socks5",
        &routes["socks5"],
        &s(&routes["socks5"]["address"]),
    )
    .await;
    let (host, port) = split(&s(&tcp["internal"]));
    let tls = json!({
        "name": "internal tls", "transport": "tcp", "host": host, "port": port, "line": dante,
        "tls": {
            "enabled": true,
            "caPem": read(&s(&tcp["caFile"])),
            "clientCertPem": read(&s(&tcp["clientCertFile"])),
            "clientKeyPem": read(&s(&tcp["clientKeyFile"])),
        },
    });
    tab.call(7, "docker.connect", json!({ "profile": tls }))
        .await;
    let out = tab.result(7).await;
    assert_eq!(out["host"]["route"], "dante");
    assert_eq!(out["host"]["tls"], true);
    let conn_id = s(&out["connId"]);
    tab.call(8, "docker.containers.list", json!({ "connId": conn_id }))
        .await;
    assert!(
        tab.result(8)
            .await
            .as_array()
            .is_some_and(|c| !c.is_empty())
    );
}

#[tokio::test]
async fn docker_over_ssh_through_a_jump_host_trusts_each_key_in_its_own_ssh_host() {
    let lab = credentials();
    let jumps = &lab["routes"]["jumps"];
    let docker = &lab["docker"];
    let (_t, mut tab) = setup().await;
    let jump1 = ssh_host(
        &mut tab,
        2,
        "jump1",
        &s(&jumps["jump1"]),
        &s(&jumps["user"]),
        &s(&jumps["keyFile"]),
        json!({ "from": { "kind": "server" }, "method": "tcp" }),
    )
    .await;

    // The Docker host as the jump host reaches it: its sshd on routes-internal.
    let (internal, _) = split(&s(&docker["tcp"]["internal"]));
    let docker_host = ssh_host(
        &mut tab,
        3,
        "docker",
        &format!("{internal}:22"),
        &s(&docker["user"]),
        &s(&docker["keyFile"]),
        json!({ "from": { "kind": "sshHost", "id": jump1["id"] }, "method": "sshChannel" }),
    )
    .await;
    tab.call(
        4,
        "profiles.create",
        json!({ "tool": "docker", "name": "internal ssh", "owner": { "kind": "personal" },
                "fields": { "transport": "socket", "socketPath": "/var/run/docker.sock" },
                "line": { "from": { "kind": "sshHost", "id": docker_host["id"] }, "method": "sshChannel" } }),
    )
    .await;
    let id = tab.result(4).await["id"].clone();
    // First the jump host's key, then the Docker host's own: each names where Trust saves it.
    tab.call(5, "docker.connect", json!({ "profileId": id }))
        .await;
    let err = tab.error(5, Code::FailedPrecondition).await;
    let details = err.details.unwrap();
    assert_eq!(details["hop"]["index"], 0, "{details}");
    assert_eq!(details["hostKey"]["sshHostId"], jump1["id"]);
    trust(&mut tab, 6, &details["hostKey"]).await;

    tab.call(8, "docker.connect", json!({ "profileId": id }))
        .await;
    let err = tab.error(8, Code::FailedPrecondition).await;
    let details = err.details.unwrap();
    assert_eq!(details["hostKey"]["state"], "unknown");
    // The Docker host's key goes into its own SSH host.
    let mut key = details["hostKey"].clone();
    key["sshHostId"] = docker_host["id"].clone();
    trust(&mut tab, 9, &key).await;

    tab.call(11, "docker.connect", json!({ "profileId": id }))
        .await;
    let out = tab.result(11).await;
    assert_eq!(out["host"]["route"], "jump1");
}

#[tokio::test]
async fn temporal_and_langgraph_through_squid() {
    let lab = credentials();
    let routes = &lab["routes"];
    let (_t, mut tab) = setup().await;
    let squid = proxy_line(
        &mut tab,
        2,
        "squid",
        "httpConnect",
        &routes["httpProxy"],
        &s(&routes["httpProxy"]["http"]),
    )
    .await;
    // As squid reaches them on the lab network: their service names, not 127.0.0.1.
    tab.call(
        4,
        "temporal.connect",
        json!({ "profile": { "name": "via squid", "address": "temporal:7233", "namespace": "lab", "line": squid } }),
    )
    .await;
    let out = tab.result(4).await;
    assert!(out["serverVersion"].is_string(), "{out}");
    tab.call(
        5,
        "langgraph.connect",
        json!({ "profile": { "name": "via squid", "url": "http://langgraph:2024", "line": squid } }),
    )
    .await;
    let out = tab.result(5).await;
    assert!(out["connId"].is_string(), "{out}");
}

#[tokio::test]
async fn the_tree_tests_a_host_behind_another_and_docker_keeps_its_way_through_the_migration() {
    let lab = credentials();
    let jumps = &lab["routes"]["jumps"];
    let docker = &lab["docker"];
    let (t, mut tab) = setup().await;
    let key = read(&s(&jumps["keyFile"]));
    let host = |name: &str, address: &str, user: &str, key: &str, line: Value| {
        let (host, port) = split(address);
        json!({ "name": name, "owner": { "kind": "personal" },
                "fields": { "host": host, "port": port, "username": user, "auth": "privateKey" },
                "secrets": { "privateKey": key }, "line": line })
    };
    tab.call(
        2,
        "sshHosts.create",
        host(
            "jump1",
            &s(&jumps["jump1"]),
            &s(&jumps["user"]),
            &key,
            json!({ "from": { "kind": "server" }, "method": "tcp" }),
        ),
    )
    .await;
    let jump1 = tab.result(2).await["id"].clone();
    // jump2 is on routes-internal: only jump1 reaches it.
    tab.call(
        3,
        "sshHosts.create",
        host(
            "jump2",
            &s(&jumps["internal"]["jump2"]),
            &s(&jumps["user"]),
            &key,
            json!({ "from": { "kind": "sshHost", "id": jump1 }, "method": "sshChannel" }),
        ),
    )
    .await;
    let jump2 = tab.result(3).await;
    let test = json!({ "fields": jump2["fields"], "secrets": {}, "hostId": jump2["id"] });
    // The Test follows jump2's path: first jump1's key, then jump2's own, then it logs in.
    tab.call(4, "sshHosts.test", test.clone()).await;
    let err = tab.error(4, Code::FailedPrecondition).await;
    let details = err.details.unwrap();
    assert_eq!(details["hostKey"]["sshHostId"], jump1, "{details}");
    trust(&mut tab, 5, &details["hostKey"]).await;
    tab.call(7, "sshHosts.test", test.clone()).await;
    let err = tab.error(7, Code::FailedPrecondition).await;
    let mut key2 = err.details.unwrap()["hostKey"].clone();
    key2["sshHostId"] = jump2["id"].clone();
    trust(&mut tab, 8, &key2).await;
    tab.call(10, "sshHosts.get", json!({ "id": jump2["id"] }))
        .await;
    let jump2 = tab.result(10).await;
    tab.call(
        11,
        "sshHosts.test",
        json!({ "fields": jump2["fields"], "secrets": {}, "hostId": jump2["id"] }),
    )
    .await;
    assert!(tab.result(11).await["hostKey"]["fingerprintSha256"].is_string());

    // Docker over SSH through a route [ssh jump1], as an old file holds it.
    tab.call(
        12,
        "lines.importRoutes",
        json!({ "sourceId": "jump", "name": "jump", "owner": { "kind": "personal" },
                "hops": [{ "kind": "ssh", "sshHostId": jump1 }] }),
    )
    .await;
    let route = tab.result(12).await["routeId"].clone();
    let (internal, _) = split(&s(&docker["tcp"]["internal"]));
    tab.call(
        13,
        "sshHosts.create",
        json!({ "name": "docker", "owner": { "kind": "personal" },
                "fields": { "host": internal, "port": 22, "username": docker["user"], "auth": "privateKey" },
                "secrets": { "privateKey": read(&s(&docker["keyFile"])) } }),
    )
    .await;
    let docker_host = tab.result(13).await["id"].clone();
    tab.call(
        14,
        "profiles.import",
        json!({ "sourceId": "internal", "owner": { "kind": "personal" },
                "record": { "tool": "docker", "version": 2, "name": "internal",
                            "fields": { "transport": "ssh", "sshHostId": docker_host, "routeId": route } } }),
    )
    .await;
    let id = tab.result(14).await["profile"]["id"].clone();
    let report = t.server.profiles().migrate_to_tree(None, 1_000).unwrap();
    assert!(report.copies.is_empty(), "{report:?}");
    tab.call(19, "profiles.get", json!({ "id": id })).await;
    let migrated = tab.result(19).await;
    assert!(migrated["fields"].get("routeId").is_none());
    // A unix socket on the Docker host now (TSK-212): its sshHostId became the line's from.
    assert_eq!(migrated["fields"]["transport"], "socket");
    assert!(migrated["fields"].get("sshHostId").is_none());
    assert_eq!(migrated["line"]["from"]["id"], docker_host);
    assert_eq!(migrated["line"]["method"], "sshChannel");
    tab.call(20, "docker.connect", json!({ "profileId": id }))
        .await;
    let err = tab.error(20, Code::FailedPrecondition).await;
    // jump1's key is trusted already: this is the Docker host's own, saved in its SSH host.
    let mut key = err.details.unwrap()["hostKey"].clone();
    key["sshHostId"] = docker_host.clone();
    trust(&mut tab, 16, &key).await;
    tab.call(18, "docker.connect", json!({ "profileId": id }))
        .await;
    let after = tab.result(18).await;
    assert_eq!(after["host"]["transport"], "ssh");
    assert_eq!(after["host"]["route"], "jump1");

    // A socket profile made with the tree: the same Engine, through the same whole path.
    tab.call(
        21,
        "profiles.create",
        json!({ "tool": "docker", "name": "socket on docker", "owner": { "kind": "personal" },
                "fields": { "transport": "socket", "socketPath": "/var/run/docker.sock" },
                "line": { "from": { "kind": "sshHost", "id": docker_host }, "method": "sshChannel" } }),
    )
    .await;
    let made = tab.result(21).await["id"].clone();
    tab.call(22, "docker.connect", json!({ "profileId": made }))
        .await;
    let out = tab.result(22).await;
    assert_eq!(out["host"]["route"], "jump1");
    let conn = out["connId"].as_str().unwrap().to_owned();
    tab.call(23, "docker.host.info", json!({ "connId": conn }))
        .await;
    tab.result(23).await;
}

/// A NATS profile of the internal server (TLS, a certificate for `nats.routes.internal` only).
fn internal_nats(lab: &Value, name: &str, line: &Value) -> Value {
    let nats = &lab["routes"]["nats"];
    json!({ "name": name, "servers": [format!("nats://{}", s(&nats["address"]))], "line": line,
            "tls": { "enabled": true, "caPem": read(&s(&nats["caFile"])) } })
}

/// Connects and asks the server something over the connection; its `connId`.
async fn nats_works(tab: &mut Tab, id: u32, profile: &Value) -> String {
    tab.call(id, "nats.connect", json!({ "profile": profile }))
        .await;
    let conn = s(&tab.result(id).await["connId"]);
    nats_answers(tab, id + 1, &conn).await;
    conn
}

async fn nats_answers(tab: &mut Tab, id: u32, conn: &str) {
    tab.call(id, "nats.server.info", json!({ "connId": conn }))
        .await;
    let info = tab.result(id).await;
    assert_eq!(info["connection"]["state"], "connected", "{info}");
    assert_eq!(info["connection"]["tls"], true, "{info}");
    // The profile's server, never the forwarder's address.
    assert!(
        s(&info["connection"]["servers"][0]).contains("nats.routes.internal"),
        "{info}"
    );
}

#[tokio::test]
async fn nats_with_tls_through_squid_and_dante_checks_the_server_s_own_name() {
    let lab = credentials();
    let routes = &lab["routes"];
    let (_t, mut tab) = setup().await;
    for (id, name, kind, login, address) in [
        (10, "squid", "httpConnect", "httpProxy", "http"),
        (20, "dante", "socks5", "socks5", "address"),
    ] {
        let login = &routes[login];
        let line = proxy_line(&mut tab, id, name, kind, login, &s(&login[address])).await;
        let profile = internal_nats(&lab, name, &line);
        nats_works(&mut tab, id + 1, &profile).await;

        let mut wrong = profile.clone();
        wrong["tls"]["serverName"] = json!("other.routes.internal");
        tab.call(id + 3, "nats.connect", json!({ "profile": wrong }))
            .await;
        let err = tab.error(id + 3, Code::Unavailable).await;
        assert_eq!(err.details.unwrap()["kind"], "Tls", "{}", err.message);
    }
}

#[tokio::test]
async fn nats_behind_a_jump_host_comes_back_after_its_session_drops() {
    let lab = credentials();
    let jumps = &lab["routes"]["jumps"];
    let (_t, mut tab) = setup().await;
    let relay = crate::docker_lab::Relay::start(s(&jumps["jump1"])).await;
    let mut id = 10;
    // An SSH channel, then `nc` on a login that may not forward (an SSH command).
    for (user, command) in [("user", None), ("noForwardUser", Some("nc {host} {port}"))] {
        let host = ssh_host(
            &mut tab,
            id,
            &s(&jumps[user]),
            &format!("127.0.0.1:{}", relay.port),
            &s(&jumps[user]),
            &s(&jumps["keyFile"]),
            json!({ "from": { "kind": "server" }, "method": "tcp" }),
        )
        .await["id"]
            .clone();
        let from = json!({ "kind": "sshHost", "id": host });
        let channel = json!({ "from": from, "method": "sshChannel" });
        let profile = internal_nats(&lab, &s(&jumps[user]), &channel);
        // The jump host's key is unknown, as for any other tool, and Trust saves it in the host.
        tab.call(id + 1, "nats.connect", json!({ "profile": profile }))
            .await;
        let err = tab.error(id + 1, Code::FailedPrecondition).await;
        let key = err.details.unwrap()["hostKey"].clone();
        assert_eq!(key["sshHostId"], host, "{key}");
        trust(&mut tab, id + 2, &key).await;

        let conn = match command {
            None => nats_works(&mut tab, id + 4, &profile).await,
            Some(command) => {
                tab.call(id + 4, "nats.connect", json!({ "profile": profile }))
                    .await;
                let reply = tab.frame(id + 4).await;
                assert_eq!(reply.kind, Kind::Error, "nofwd forwarded: {reply:?}");

                let nats = &lab["routes"]["nats"];
                tab.call(
                    id + 5,
                    "profiles.create",
                    json!({ "tool": "nats", "name": "by command", "owner": { "kind": "personal" },
                            "fields": { "servers": [format!("tls://{}", s(&nats["address"]))],
                                        "tls": { "enabled": true, "caPem": read(&s(&nats["caFile"])) } },
                            "line": { "from": from, "method": "sshCommand", "command": command } }),
                )
                .await;
                let made = tab.result(id + 5).await;
                tab.call(
                    id + 6,
                    "lines.confirm",
                    json!({ "thing": { "kind": "connection", "id": made["id"] }, "etag": made["line"]["etag"] }),
                )
                .await;
                tab.result(id + 6).await;
                tab.call(id + 7, "nats.connect", json!({ "profileId": made["id"] }))
                    .await;
                let conn = s(&tab.result(id + 7).await["connId"]);
                nats_answers(&mut tab, id + 8, &conn).await;
                conn
            }
        };

        let status = |e: &Value| e["kind"] == "ConnectionStatus" && e["connId"] == conn.as_str();
        relay.cut.notify_waiters();
        tab.event(1, |e| status(e) && e["status"] == "reconnecting")
            .await;
        tab.event(1, |e| status(e) && e["status"] == "connected")
            .await;
        nats_answers(&mut tab, id + 9, &conn).await;
        id += 20;
    }
}

/// The ways to what only a hop reaches: squid, Dante, and an SSH channel of jump1, whose key is
/// not trusted yet.
async fn ways(tab: &mut Tab, lab: &Value) -> [(&'static str, Value); 3] {
    let routes = &lab["routes"];
    let [http, socks] = [&routes["httpProxy"], &routes["socks5"]];
    let squid = proxy_line(tab, 1, "squid", "httpConnect", http, &s(&http["http"])).await;
    let dante = proxy_line(tab, 2, "dante", "socks5", socks, &s(&socks["address"])).await;
    let jumps = &routes["jumps"];
    let jump1 = ssh_host(
        tab,
        3,
        "jump1",
        &s(&jumps["jump1"]),
        &s(&jumps["user"]),
        &s(&jumps["keyFile"]),
        json!({ "from": { "kind": "server" }, "method": "tcp" }),
    )
    .await;
    let jump1 = json!({ "from": { "kind": "sshHost", "id": jump1["id"] }, "method": "sshChannel" });
    [("squid", squid), ("dante", dante), ("jump1", jump1)]
}

/// `messaging.registry.test` of a draft.
fn registry_test(tool: &str, registry: &Value, line: &Value) -> Value {
    json!({ "tool": tool, "draft": { "name": "d", "fields": { "schemaRegistry": registry }, "secrets": {}, "line": line } })
}

/// TSK-298: the registry on `routes-internal` (TLS, a certificate for its own name only) and Kafka
/// by its name on the lab's network, along one path; NATS the same.
#[tokio::test]
async fn a_registry_behind_the_hop_serves_nats_and_kafka_through_squid_dante_and_a_jump_host() {
    let lab = credentials();
    let (_t, mut tab) = setup().await;
    let there = &lab["routes"]["registry"];
    let registry = json!({ "url": format!("https://{}", s(&there["address"])),
                           "tls": { "caPem": read(&s(&there["caFile"])) } });
    let mut wrong = registry.clone();
    wrong["tls"]["serverName"] = json!("other.routes.internal");
    let topic = format!("tsk298-{}", std::process::id());
    let subject = json!({ "registry": { "subject": "orders-avro-value", "version": 2 } });
    let mut id = 10;
    for (name, line) in ways(&mut tab, &lab).await {
        if name == "jump1" {
            // The registry's Test names the SSH host its unknown key is saved into, as a connect does.
            let input = registry_test("kafka", &registry, &line);
            tab.call(id, "messaging.registry.test", input).await;
            let err = tab.error(id, Code::FailedPrecondition).await;
            let key = err.details.unwrap()["hostKey"].clone();
            assert_eq!(key["sshHostId"], line["from"]["id"], "{key}");
            trust(&mut tab, id + 1, &key).await;
        }
        for (n, tool) in [(3, "nats"), (4, "kafka")] {
            let input = registry_test(tool, &registry, &line);
            tab.call(id + n, "messaging.registry.test", input).await;
            let out = tab.result(id + n).await;
            assert!(out["subjects"].as_u64().unwrap() >= 3, "{name}: {out}");
            let input = registry_test(tool, &wrong, &line);
            tab.call(id + n + 2, "messaging.registry.test", input).await;
            let err = tab.error(id + n + 2, Code::Unavailable).await;
            assert_eq!(err.details.unwrap()["kind"], "Tls", "{}", err.message);
        }

        // Kafka: the seeded Avro decodes; a record produced with the registry reads back the same.
        let profile = json!({ "name": format!("kafka {name}"), "bootstrapServers": ["kafka:19092"],
                              "schemaRegistry": registry, "line": line });
        tab.call(id + 7, "kafka.connect", json!({ "profile": profile }))
            .await;
        let conn = tab.result(id + 7).await["connId"].clone();
        tab.call(id + 8, "kafka.registry.subjects", json!({ "connId": conn }))
            .await;
        let subjects = tab.result(id + 8).await.to_string();
        assert!(subjects.contains("orders-avro-value"), "{subjects}");
        tab.call(
            id + 9,
            "kafka.consume",
            json!({ "connId": conn, "streamId": format!("r-{name}"), "topic": "orders-avro",
                    "start": { "from": "latestN", "n": 1 }, "follow": false }),
        )
        .await;
        let (batches, summary) = crate::nats_lab::read_stream(&mut tab, id + 9).await;
        let column = |c: &str| crate::nats_lab::column(&batches, c)[0].clone();
        assert_eq!(column("payloadCodec").as_deref(), Some("avro"), "{summary}");
        let order = column("payloadText").unwrap();
        if name == "squid" {
            tab.call_answered(
                id + 10,
                "kafka.topics.create",
                json!({ "connId": conn, "name": topic, "partitions": 1, "replicationFactor": 1 }),
            )
            .await;
            tab.result(id + 10).await;
        }
        let payload = json!({ "codec": "avro", "text": order, "schema": subject });
        let record = json!({ "connId": conn, "topic": topic, "value": payload });
        // The new topic's leader may take a moment.
        let mut sent = Value::Null;
        for attempt in 11..31 {
            tab.call(id + attempt, "kafka.produce", record.clone())
                .await;
            let reply = tab.frame(id + attempt).await;
            sent = serde_json::from_slice(&reply.payload).unwrap();
            if reply.kind != Kind::Error {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
        let offset: u64 = sent["offset"]
            .as_str()
            .unwrap_or_else(|| panic!("{name}: {sent}"))
            .parse()
            .unwrap();
        tab.call(
            id + 31,
            "kafka.messages.get",
            json!({ "connId": conn, "topic": topic, "partition": 0, "offset": offset }),
        )
        .await;
        let back = tab.result(id + 31).await;
        assert_eq!(back["payloadCodec"], "avro", "{back}");
        assert_eq!(back["payloadText"], order.as_str(), "{back}");

        // NATS: a publish encoded with the registry, and its bytes decoded.
        let mut profile = internal_nats(&lab, &format!("nats {name}"), &line);
        profile["schemaRegistry"] = registry.clone();
        let conn = nats_works(&mut tab, id + 32, &profile).await;
        tab.call(
            id + 34,
            "nats.core.publish",
            json!({ "connId": conn, "subject": "tsk298.orders", "payload": payload }),
        )
        .await;
        tab.result(id + 34).await;
        tab.call(
            id + 35,
            "messaging.encode",
            json!({ "connId": conn, "part": "value", "payload": payload }),
        )
        .await;
        let bytes = tab.result(id + 35).await["bytes"].clone();
        tab.call(
            id + 36,
            "messaging.decode",
            json!({ "connId": conn, "part": "value", "bytes": bytes, "choice": { "codec": "avro" } }),
        )
        .await;
        let back = tab.result(id + 36).await;
        assert_eq!(back["text"], order.as_str(), "{name}: {back}");
        id += 40;
    }
}

/// TSK-298: the Confluent registry the lab publishes on 127.0.0.1:8081. This server reaches it, the
/// hops do not (their 127.0.0.1 is their own): beside a path it must fail, and say where.
#[tokio::test]
async fn a_registry_this_server_could_reach_is_not_dialled_when_the_path_fails() {
    let lab = credentials();
    let (_t, mut tab) = setup().await;
    let registry = json!({ "url": lab["kafka"]["schemaRegistry"]["url"] });
    let direct = json!({ "from": { "kind": "server" }, "method": "tcp" });
    let [squid, dante, jump1] = ways(&mut tab, &lab).await;
    let login = &lab["routes"]["httpProxy"];
    let down = proxy_line(&mut tab, 5, "down", "httpConnect", login, "127.0.0.1:1").await;
    let input = registry_test("kafka", &registry, &jump1.1);
    tab.call(6, "messaging.registry.test", input).await;
    let err = tab.error(6, Code::FailedPrecondition).await;
    trust(&mut tab, 7, &err.details.unwrap()["hostKey"]).await;

    let mut id = 10;
    for tool in ["nats", "kafka"] {
        let input = registry_test(tool, &registry, &direct);
        tab.call(id, "messaging.registry.test", input).await;
        tab.result(id).await;
        id += 1;
        for (name, line, hop) in [
            ("squid", &squid.1, "target"),
            ("dante", &dante.1, "target"),
            ("jump1", &jump1.1, "target"),
            ("down", &down, "httpConnect"),
        ] {
            let input = registry_test(tool, &registry, line);
            tab.call(id, "messaging.registry.test", input).await;
            let err = tab.error(id, Code::Unavailable).await;
            let details = err.details.unwrap();
            assert_eq!(details["hop"]["kind"], hop, "{tool} {name}: {details}");
            id += 1;
        }
    }

    // Connections that work along squid, whose registry does not.
    let mut nats = internal_nats(&lab, "nats", &squid.1);
    nats["schemaRegistry"] = registry.clone();
    let nats = nats_works(&mut tab, 30, &nats).await;
    tab.call(
        32,
        "kafka.connect",
        json!({ "profile": { "name": "kafka", "bootstrapServers": ["kafka:19092"],
                             "schemaRegistry": registry, "line": squid.1 } }),
    )
    .await;
    let kafka = s(&tab.result(32).await["connId"]);
    for (id, procedure, conn) in [
        (33, "messaging.registry.subjects", nats),
        (34, "kafka.registry.subjects", kafka),
    ] {
        tab.call(id, procedure, json!({ "connId": conn })).await;
        let err = tab.error(id, Code::Unavailable).await;
        let details = err.details.unwrap();
        assert_eq!(details["hop"]["kind"], "target", "{procedure}: {details}");
    }
}
