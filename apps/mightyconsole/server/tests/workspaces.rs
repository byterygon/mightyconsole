//! Workspaces over the wire (DOC-27 §3.1 to §3.6, TSK-168 batch 2): workspace records, access by
//! assignments only, workspace admins who cannot reach administration, the workspace's own SSH
//! hosts and routes, moves, every revocation of §3.6, `app.me.workspaces` and the audit detail.

use crate::support::*;
use ambidex::Code;
use mightyconsole_server::StartOptions;
use serde_json::{Value, json};

const BOB: &str = "human:oidc:bob";
const CAROL: &str = "human:oidc:carol";
const DAN: &str = "human:oidc:dan";
const ERIN: &str = "human:oidc:erin";

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

fn field(err: &ambidex::ErrorPayload) -> Value {
    err.details.clone().unwrap_or(Value::Null)["field"].clone()
}

fn known(t: &TestServer, users: &[(&str, &[&str])]) {
    for (user, groups) in users {
        let name = user.trim_start_matches("human:oidc:");
        let groups: Vec<String> = groups.iter().map(|g| (*g).to_owned()).collect();
        t.server
            .store()
            .record_oidc_user(user, name, &format!("{name} the tester"), None, &groups, 1)
            .unwrap();
    }
}

/// The default administrator's tab and the workspace Payments with Bob as its admin; Dan holds
/// viewer everywhere; the local group `dev` holds Carol.
async fn payments(t: &TestServer) -> (Tab, String) {
    known(t, &[(BOB, &[]), (CAROL, &[]), (DAN, &[]), (ERIN, &["eng"])]);
    let browser = t.browser_as(&admin_id(t), &[]).await;
    let mut a = t.tab(&browser).await;
    a.call(
        900,
        "admin.workspaces.create",
        json!({ "name": "Payments", "admins": [BOB] }),
    )
    .await;
    let ws = a.result(900).await["id"].as_str().unwrap().to_owned();
    a.call(
        901,
        "admin.users.setRoles",
        json!({ "userId": DAN, "assignments": [{ "role": "viewer" }] }),
    )
    .await;
    a.result(901).await;
    a.call(
        902,
        "admin.groups.create",
        json!({ "name": "dev", "members": [CAROL] }),
    )
    .await;
    a.result(902).await;
    (a, ws)
}

async fn tab_of(t: &TestServer, user: &str, groups: &[&str]) -> Tab {
    let browser = t.browser_as(user, groups).await;
    t.tab(&browser).await
}

fn nats(name: &str, owner: Value) -> Value {
    json!({
        "tool": "nats", "name": name, "owner": owner,
        "fields": { "servers": ["nats://a:4222"], "auth": "userPassword", "user": "u" },
        "secrets": { "password": "pw-of-the-team" }
    })
}

fn owner(ws: &str) -> Value {
    json!({ "kind": "workspace", "id": ws })
}

/// Bob adds a NATS connection to the workspace; its id.
async fn connection(b: &mut Tab, id: u32, ws: &str, name: &str) -> String {
    b.call(id, "profiles.create", nats(name, owner(ws))).await;
    b.result(id).await["id"].as_str().unwrap().to_owned()
}

/// Replaces the workspace's assignments, reading its etag first.
async fn assign(tab: &mut Tab, id: u32, ws: &str, assignments: Value) -> Value {
    tab.call(id, "workspaces.get", json!({ "id": ws })).await;
    let etag = tab.result(id).await["etag"].clone();
    tab.call(
        id + 1,
        "workspaces.assignments.set",
        json!({ "id": ws, "etag": etag, "assignments": assignments }),
    )
    .await;
    tab.result(id + 1).await
}

fn ids(list: &Value) -> Vec<String> {
    list["profiles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["id"].as_str().unwrap().to_owned())
        .collect()
}

/// DOC-28 §6 (TSK-193): the Monitor's thresholds are the profile's, so another person who uses a
/// shared profile reads the same ones.
#[tokio::test]
async fn thresholds_on_a_shared_profile_are_the_same_for_everyone_who_uses_it() {
    let t = start().await;
    let (mut a, _) = payments(&t).await;
    let monitor =
        json!({ "streams": { "ORDERS": { "nearLimit": { "warning": 97, "critical": 99 } } } });
    let mut shared = nats("Bus", json!({ "kind": "shared" }));
    shared["extras"] = json!({ "monitor": monitor });
    a.call(1, "profiles.create", shared).await;
    let id = a.result(1).await["id"].clone();
    let mut d = tab_of(&t, DAN, &[]).await;
    d.call(2, "profiles.get", json!({ "id": id })).await;
    assert_eq!(d.result(2).await["extras"]["monitor"], monitor);
}

#[tokio::test]
async fn workspace_records_follow_their_rules() {
    let t = start().await;
    let (mut a, ws) = payments(&t).await;
    a.call(1, "admin.workspaces.create", json!({ "name": "payments" }))
        .await;
    a.error(1, Code::FailedPrecondition).await;
    a.call(
        2,
        "admin.workspaces.create",
        json!({ "name": "x".repeat(65) }),
    )
    .await;
    assert_eq!(field(&a.error(2, Code::InvalidArgument).await), "name");
    a.call(
        3,
        "admin.workspaces.create",
        json!({ "name": "Search", "admins": ["human:oidc:ghost"] }),
    )
    .await;
    assert_eq!(field(&a.error(3, Code::InvalidArgument).await), "admins");
    a.call(
        4,
        "admin.workspaces.update",
        json!({ "id": ws, "name": "Payments EU", "description": "The team" }),
    )
    .await;
    let view = a.result(4).await;
    assert_eq!(view["name"], "Payments EU");
    assert_eq!(
        (
            view["admins"][0]["id"].clone(),
            view["admins"][0]["displayName"].clone(),
            view["admins"].as_array().unwrap().len()
        ),
        (json!(BOB), json!("bob the tester"), 1)
    );
    a.call(5, "admin.workspaces.list", json!({})).await;
    assert_eq!(
        a.result(5).await["workspaces"][0]["description"],
        "The team"
    );
    // app.me names the workspace for its admin; nothing for anyone else.
    let mut b = tab_of(&t, BOB, &[]).await;
    b.call(1, "app.me", json!({})).await;
    assert_eq!(
        b.result(1).await["workspaces"],
        json!([{ "id": ws, "name": "Payments EU", "admin": true, "roles": [], "permissions": [] }])
    );
    let mut d = tab_of(&t, DAN, &[]).await;
    d.call(1, "app.me", json!({})).await;
    assert_eq!(d.result(1).await["workspaces"], json!([]));
    d.call(2, "workspaces.get", json!({ "id": ws })).await;
    d.error(2, Code::NotFound).await;
    // A workspace that owns connections is not deleted; the phrase is its name.
    let _ = connection(&mut b, 2, &ws, "Bus").await;
    a.confirmed(
        6,
        "admin.workspaces.delete",
        json!({ "id": ws, "name": "Payments EU" }),
    )
    .await;
    a.error(6, Code::FailedPrecondition).await;
}

#[tokio::test]
async fn access_comes_from_the_workspace_alone() {
    let t = start().await;
    let (mut a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    let bus = connection(&mut b, 1, &ws, "Bus").await;
    let kafka = connection(&mut b, 2, &ws, "Kafka-ish").await;

    // Only its admins add the workspace's connections, a tenant administrator neither.
    a.call(1, "profiles.create", nats("Admin's", owner(&ws)))
        .await;
    a.error(1, Code::PermissionDenied).await;
    let mut c = tab_of(&t, CAROL, &[]).await;
    c.call(1, "profiles.create", nats("Carol's", owner(&ws)))
        .await;
    c.error(1, Code::PermissionDenied).await;

    // Nobody assigned: a role everywhere (Dan, viewer; the tenant administrator) reaches nothing.
    let mut d = tab_of(&t, DAN, &[]).await;
    d.call(1, "profiles.list", json!({})).await;
    assert!(ids(&d.result(1).await).is_empty());
    d.call(2, "profiles.get", json!({ "id": bus })).await;
    d.error(2, Code::NotFound).await;
    a.call(2, "profiles.get", json!({ "id": bus })).await;
    let meta = a.result(2).await;
    assert_eq!(meta["access"], "metadata");
    assert!(!meta.to_string().contains("pw-of-the-team"));

    // By local group on one connection, by person on the whole workspace, by IdP group.
    assign(
        &mut b,
        3,
        &ws,
        json!([
            { "who": "group:local:dev", "role": "viewer", "where": format!("profile:{bus}") },
            { "who": format!("user:{DAN}"), "role": "operator", "where": "workspace" },
            { "who": "group:idp:eng", "role": "viewer", "where": "workspace" },
        ]),
    )
    .await;
    c.call(2, "profiles.list", json!({})).await;
    assert_eq!(ids(&c.result(2).await), std::slice::from_ref(&bus));
    c.call(3, "profiles.get", json!({ "id": bus })).await;
    assert_eq!(c.result(3).await["access"], "use");
    let mut d = tab_of(&t, DAN, &[]).await;
    d.call(1, "profiles.list", json!({})).await;
    let mut seen = ids(&d.result(1).await);
    seen.sort();
    let mut both = vec![bus.clone(), kafka.clone()];
    both.sort();
    assert_eq!(seen, both);
    // A whole-workspace assignment covers a connection added later.
    let later = connection(&mut b, 5, &ws, "Later").await;
    let mut e = tab_of(&t, ERIN, &["eng"]).await;
    e.call(1, "profiles.get", json!({ "id": later })).await;
    assert_eq!(e.result(1).await["access"], "use");
    // An assigned person never edits nor writes secrets.
    e.call(
        2,
        "secrets.set",
        json!({ "owner": { "kind": "profile", "id": later }, "field": "password", "value": "x" }),
    )
    .await;
    e.error(2, Code::PermissionDenied).await;
    // workspaces.get for an assigned person: the name and their own assignments.
    e.call(3, "workspaces.get", json!({ "id": ws })).await;
    let own = e.result(3).await;
    assert_eq!(own["admins"], json!([]));
    assert_eq!(
        own["assignments"],
        json!([{ "who": "group:idp:eng", "role": "viewer", "where": "workspace" }])
    );
    e.call(4, "workspaces.mine", json!({})).await;
    assert_eq!(e.result(4).await["workspaces"][0]["admin"], false);
}

/// DOC-27 OQ 18 (a), (c): `app.me` names what each workspace grants the person, and the
/// workspace's admins see who gave each assignment and appointed each admin, stamped by the
/// server whatever the input says.
#[tokio::test]
async fn app_me_lists_workspace_grants_and_assignments_keep_who_gave_them() {
    let t = start().await;
    let (mut a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    let bus = connection(&mut b, 1, &ws, "Bus").await;
    assign(
        &mut b,
        2,
        &ws,
        json!([
            { "who": "group:local:dev", "role": "viewer", "where": format!("profile:{bus}") },
            { "who": format!("user:{CAROL}"), "role": "operator", "where": "workspace" },
        ]),
    )
    .await;
    let mut c = tab_of(&t, CAROL, &[]).await;
    c.call(1, "app.me", json!({})).await;
    let mine = c.result(1).await["workspaces"][0].clone();
    assert_eq!(mine["admin"], false);
    assert_eq!(
        mine["roles"],
        json!([
            { "role": "viewer", "scope": [format!("profile:{bus}")], "via": "group:local:dev" },
            { "role": "operator", "scope": null, "via": "direct" },
        ])
    );
    let perm = |p: &str| {
        mine["permissions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|g| g["perm"] == p)
            .cloned()
    };
    assert_eq!(perm("nats.write").unwrap()["everywhere"], true);
    assert!(perm("app.read").is_none(), "only tool permissions");
    // The admin: everything, nothing listed; Dan (viewer everywhere): no workspace.
    b.call(3, "app.me", json!({})).await;
    let bobs = b.result(3).await["workspaces"][0].clone();
    assert_eq!(
        (bobs["admin"].clone(), bobs["permissions"].clone()),
        (json!(true), json!([]))
    );
    let mut d = tab_of(&t, DAN, &[]).await;
    d.call(1, "app.me", json!({})).await;
    assert_eq!(d.result(1).await["workspaces"], json!([]));

    // Who gave what: Bob, now; an input naming someone else is refused, not believed.
    b.call(4, "workspaces.get", json!({ "id": ws })).await;
    let view = b.result(4).await;
    let carols = view["assignments"]
        .as_array()
        .unwrap()
        .iter()
        .find(|x| x["role"] == "operator")
        .unwrap()
        .clone();
    assert_eq!(carols["givenBy"]["id"], BOB);
    assert!(carols["givenMs"].as_u64().unwrap() > 0);
    b.call(
        5,
        "workspaces.assignments.set",
        json!({ "id": ws, "etag": view["etag"], "assignments": [
            { "who": format!("user:{CAROL}"), "role": "operator", "where": "workspace", "givenBy": { "id": DAN, "displayName": "Dan" } }
        ] }),
    )
    .await;
    b.error(5, Code::InvalidArgument).await;
    // The admin the tenant administrator named at creation: appointed by them.
    let admins = view["admins"].as_array().unwrap();
    assert_eq!(admins[0]["id"], BOB);
    assert_eq!(admins[0]["by"]["id"], admin_id(&t));
    // An assigned person sees their own assignments without who gave them.
    c.call(2, "workspaces.get", json!({ "id": ws })).await;
    assert!(
        c.result(2).await["assignments"]
            .as_array()
            .unwrap()
            .iter()
            .all(|x| x.get("givenBy").is_none())
    );
    let _ = &mut a;
}

#[tokio::test]
async fn workspace_admins_cannot_reach_administration() {
    let t = start().await;
    let (mut a, ws) = payments(&t).await;
    a.call(1, "admin.workspaces.create", json!({ "name": "Search" }))
        .await;
    let other = a.result(1).await["id"].as_str().unwrap().to_owned();
    let mut b = tab_of(&t, BOB, &[]).await;
    // No administration role, no role without a tool permission.
    for (id, role) in [(1, "admin"), (3, "member")] {
        b.call(id, "workspaces.get", json!({ "id": ws })).await;
        let etag = b.result(id).await["etag"].clone();
        b.call(
            id + 1,
            "workspaces.assignments.set",
            json!({ "id": ws, "etag": etag, "assignments": [{ "who": format!("user:{CAROL}"), "role": role, "where": "workspace" }] }),
        )
        .await;
        assert_eq!(
            field(&b.error(id + 1, Code::InvalidArgument).await),
            "assignments[0].role"
        );
    }
    // A connection of another workspace is no `where`; a stale etag is a conflict.
    b.call(
        5,
        "workspaces.assignments.set",
        json!({ "id": ws, "etag": 0, "assignments": [{ "who": format!("user:{CAROL}"), "role": "viewer", "where": "profile:NOPE" }] }),
    )
    .await;
    assert_eq!(
        field(&b.error(5, Code::InvalidArgument).await),
        "assignments[0].where"
    );
    b.call(
        6,
        "workspaces.assignments.set",
        json!({ "id": ws, "etag": 7, "assignments": [] }),
    )
    .await;
    b.error(6, Code::FailedPrecondition).await;
    // Not another workspace, not groups, not tenant roles.
    b.call(
        7,
        "workspaces.setAdmins",
        json!({ "id": other, "admins": [BOB] }),
    )
    .await;
    b.error(7, Code::PermissionDenied).await;
    b.call(
        8,
        "admin.groups.addMembers",
        json!({ "name": "dev", "members": [BOB] }),
    )
    .await;
    b.error(8, Code::PermissionDenied).await;
    b.call(9, "admin.workspaces.list", json!({})).await;
    b.error(9, Code::PermissionDenied).await;
    // A role never holds workspaces.manage.
    a.call(
        2,
        "admin.roles.create",
        json!({ "id": "runner", "name": "Runner", "permissions": ["workspaces.manage"] }),
    )
    .await;
    assert_eq!(
        field(&a.error(2, Code::InvalidArgument).await),
        "permissions"
    );
    // The directory: 2+ characters, people and groups, for those who run the workspace.
    b.call(
        10,
        "workspaces.directory",
        json!({ "id": ws, "query": "d" }),
    )
    .await;
    assert_eq!(field(&b.error(10, Code::InvalidArgument).await), "query");
    b.call(
        11,
        "workspaces.directory",
        json!({ "id": ws, "query": "DE" }),
    )
    .await;
    let found = b.result(11).await;
    assert_eq!(found["groups"], json!([{ "group": "local:dev" }]));
    let mut c = tab_of(&t, CAROL, &[]).await;
    c.call(
        1,
        "workspaces.directory",
        json!({ "id": ws, "query": "bob" }),
    )
    .await;
    c.error(1, Code::PermissionDenied).await;
    // A group a workspace assignment names is not deleted; a rename carries the assignment.
    assign(
        &mut b,
        12,
        &ws,
        json!([{ "who": "group:local:dev", "role": "viewer", "where": "workspace" }]),
    )
    .await;
    a.confirmed(3, "admin.groups.delete", json!({ "name": "dev" }))
        .await;
    a.error(3, Code::FailedPrecondition).await;
    a.call(
        4,
        "admin.groups.update",
        json!({ "group": "local:dev", "newName": "devs" }),
    )
    .await;
    a.result(4).await;
    b.call(14, "workspaces.get", json!({ "id": ws })).await;
    assert_eq!(
        b.result(14).await["assignments"][0]["who"],
        "group:local:devs"
    );
    assert!(
        c.quiet(99, std::time::Duration::from_millis(200)).await,
        "a rename signs nobody out"
    );
}

#[tokio::test]
async fn a_workspace_profile_names_only_its_workspaces_hosts_and_routes() {
    let t = start().await;
    let (mut a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    let login =
        json!({ "host": "jump.lan", "port": 22, "username": "deploy", "auth": "privateKey" });
    a.call(
        1,
        "sshHosts.create",
        json!({ "name": "tenant jump", "owner": { "kind": "shared" }, "fields": login, "secrets": { "privateKey": "k" } }),
    )
    .await;
    let shared = a.result(1).await["id"].as_str().unwrap().to_owned();
    b.call(
        1,
        "sshHosts.create",
        json!({ "name": "team jump", "owner": owner(&ws), "fields": login, "secrets": { "privateKey": "k" } }),
    )
    .await;
    let own = b.result(1).await["id"].as_str().unwrap().to_owned();
    b.call(
        2,
        "profiles.create",
        json!({ "tool": "docker", "name": "d", "owner": owner(&ws), "fields": { "sshHostId": shared, "socketPath": "/var/run/docker.sock" } }),
    )
    .await;
    assert_eq!(
        field(&b.error(2, Code::InvalidArgument).await),
        "fields.sshHostId"
    );
    b.call(
        3,
        "routes.create",
        json!({ "name": "via tenant", "owner": owner(&ws), "hops": [{ "kind": "ssh", "sshHostId": shared }] }),
    )
    .await;
    b.error(3, Code::InvalidArgument).await;
    b.call(
        4,
        "profiles.create",
        json!({ "tool": "docker", "name": "Team docker", "owner": owner(&ws), "fields": { "sshHostId": own, "socketPath": "/var/run/docker.sock" } }),
    )
    .await;
    let docker = b.result(4).await["id"].as_str().unwrap().to_owned();
    // An assigned person sees the host the profile names, never its secrets.
    assign(
        &mut b,
        5,
        &ws,
        json!([{ "who": format!("user:{CAROL}"), "role": "viewer", "where": format!("profile:{docker}") }]),
    )
    .await;
    let mut c = tab_of(&t, CAROL, &[]).await;
    c.call(1, "sshHosts.get", json!({ "id": own })).await;
    let host = c.result(1).await;
    assert_eq!(host["access"], "use");
    assert_eq!(host["secrets"], json!([]));
}

#[tokio::test]
async fn moves_follow_the_owners_rules() {
    let t = start().await;
    let (mut a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    b.call(
        1,
        "profiles.create",
        nats("Bob's bus", json!({ "kind": "personal" })),
    )
    .await;
    let id = b.result(1).await["id"].as_str().unwrap().to_owned();
    let mut c = tab_of(&t, CAROL, &[]).await;
    c.call(
        1,
        "profiles.create",
        nats("Carol's bus", json!({ "kind": "personal" })),
    )
    .await;
    let carols = c.result(1).await["id"].as_str().unwrap().to_owned();
    // Personal → workspace by its owner, an admin there; its secrets come along.
    b.call(2, "profiles.move", json!({ "id": id, "owner": owner(&ws) }))
        .await;
    let moved = b.result(2).await;
    assert_eq!(moved["owner"], owner(&ws));
    assert_eq!(moved["secrets"][0]["field"], "password");
    // Not someone else's, by a tenant administrator made admin of the workspace either.
    a.call(
        1,
        "admin.workspaces.update",
        json!({ "id": ws, "admins": [BOB, admin_id(&t)] }),
    )
    .await;
    a.result(1).await;
    a.call(
        2,
        "profiles.move",
        json!({ "id": carols, "owner": owner(&ws) }),
    )
    .await;
    a.error(2, Code::PermissionDenied).await;
    // Workspace → personal: never; → shared: profiles.manage.
    b.call(
        3,
        "profiles.move",
        json!({ "id": id, "owner": { "kind": "personal" } }),
    )
    .await;
    b.error(3, Code::PermissionDenied).await;
    b.call(
        4,
        "profiles.move",
        json!({ "id": id, "owner": { "kind": "shared" } }),
    )
    .await;
    b.error(4, Code::PermissionDenied).await;
    // A profile whose SSH host the new owner does not own waits for a replacement.
    let login = json!({ "host": "h.lan", "port": 22, "username": "u", "auth": "privateKey" });
    b.call(
        5,
        "sshHosts.create",
        json!({ "name": "mine", "owner": { "kind": "personal" }, "fields": login }),
    )
    .await;
    let mine = b.result(5).await["id"].as_str().unwrap().to_owned();
    b.call(
        6,
        "sshHosts.create",
        json!({ "name": "team", "owner": owner(&ws), "fields": login }),
    )
    .await;
    let team = b.result(6).await["id"].as_str().unwrap().to_owned();
    b.call(
        7,
        "profiles.create",
        json!({ "tool": "docker", "name": "Build", "owner": { "kind": "personal" }, "fields": { "sshHostId": mine, "socketPath": "/var/run/docker.sock" } }),
    )
    .await;
    let docker = b.result(7).await["id"].as_str().unwrap().to_owned();
    b.call(
        8,
        "sshHosts.move",
        json!({ "id": mine, "owner": owner(&ws) }),
    )
    .await;
    b.error(8, Code::FailedPrecondition).await;
    b.call(
        9,
        "profiles.move",
        json!({ "id": docker, "owner": owner(&ws) }),
    )
    .await;
    assert_eq!(field(&b.error(9, Code::InvalidArgument).await), "sshHostId");
    b.call(
        10,
        "profiles.move",
        json!({ "id": docker, "owner": owner(&ws), "sshHostId": team }),
    )
    .await;
    assert_eq!(b.result(10).await["fields"]["sshHostId"], team);
    b.call(
        11,
        "sshHosts.move",
        json!({ "id": mine, "owner": owner(&ws) }),
    )
    .await;
    assert_eq!(b.result(11).await["owner"], owner(&ws));
    // A route moves through the workspace's own hosts.
    b.call(
        12,
        "routes.create",
        json!({ "name": "prod", "owner": { "kind": "personal" }, "hops": [{ "kind": "ssh", "sshHostId": team }] }),
    )
    .await;
    b.error(12, Code::InvalidArgument).await;

    // Moved out to shared by a tenant administrator: the assignments scoped to it go, and the
    // person who used it is signed out.
    assign(
        &mut b,
        13,
        &ws,
        json!([
            { "who": format!("user:{CAROL}"), "role": "viewer", "where": format!("profile:{id}") },
            { "who": format!("user:{DAN}"), "role": "viewer", "where": "workspace" },
        ]),
    )
    .await;
    let mut c = tab_of(&t, CAROL, &[]).await;
    a.call(
        3,
        "profiles.move",
        json!({ "id": id, "owner": { "kind": "shared" } }),
    )
    .await;
    assert_eq!(a.result(3).await["owner"], json!({ "kind": "shared" }));
    c.client.expect_goaway().await;
    // Bob ran it as the workspace's admin and does not see shared NATS connections: out too.
    b.client.expect_goaway().await;
    a.call(4, "workspaces.get", json!({ "id": ws })).await;
    let left: Vec<Value> = a.result(4).await["assignments"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| json!({ "who": x["who"], "role": x["role"], "where": x["where"] }))
        .collect();
    assert_eq!(
        left,
        [json!({ "who": format!("user:{DAN}"), "role": "viewer", "where": "workspace" })]
    );
}

#[tokio::test]
async fn a_route_moves_into_a_workspace_with_replacements() {
    let t = start().await;
    let (_a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    let login = json!({ "host": "jump.lan", "port": 22, "username": "u", "auth": "privateKey" });
    b.call(
        1,
        "sshHosts.create",
        json!({ "name": "mine", "owner": { "kind": "personal" }, "fields": login }),
    )
    .await;
    let mine = b.result(1).await["id"].as_str().unwrap().to_owned();
    b.call(
        2,
        "sshHosts.create",
        json!({ "name": "team", "owner": owner(&ws), "fields": login }),
    )
    .await;
    let team = b.result(2).await["id"].as_str().unwrap().to_owned();
    b.call(
        3,
        "routes.create",
        json!({ "name": "prod", "owner": { "kind": "personal" }, "hops": [{ "kind": "ssh", "sshHostId": mine }] }),
    )
    .await;
    let route = b.result(3).await["id"].as_str().unwrap().to_owned();
    b.call(
        4,
        "routes.move",
        json!({ "id": route, "owner": owner(&ws) }),
    )
    .await;
    assert_eq!(
        field(&b.error(4, Code::InvalidArgument).await),
        "replacements"
    );
    b.call(
        5,
        "routes.move",
        json!({ "id": route, "owner": owner(&ws), "replacements": { mine.clone(): team } }),
    )
    .await;
    let moved = b.result(5).await;
    assert_eq!(moved["owner"], owner(&ws));
    assert_eq!(moved["hops"][0]["sshHostId"], team);
}

#[tokio::test]
async fn a_workspace_assignment_alone_opens_the_app() {
    let t = start_configured(None, StartOptions::default(), |c| {
        c.auth.default_role = None;
    })
    .await;
    let (_a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    // Its admin, with no role, runs the workspace's connections (lists and reads them, its SSH
    // hosts and routes too) but keeps no personal ones.
    let bus = connection(&mut b, 1, &ws, "Bus").await;
    b.call(
        9,
        "profiles.create",
        nats("Bob's", json!({ "kind": "personal" })),
    )
    .await;
    b.error(9, Code::PermissionDenied).await;
    let login = json!({ "host": "jump.lan", "port": 22, "username": "u", "auth": "privateKey" });
    b.call(
        10,
        "sshHosts.create",
        json!({ "name": "team", "owner": owner(&ws), "fields": login }),
    )
    .await;
    let host = b.result(10).await["id"].as_str().unwrap().to_owned();
    b.call(
        11,
        "routes.create",
        json!({ "name": "prod", "owner": owner(&ws), "hops": [{ "kind": "ssh", "sshHostId": host }] }),
    )
    .await;
    let route = b.result(11).await["id"].as_str().unwrap().to_owned();
    b.call(12, "profiles.list", json!({})).await;
    assert_eq!(ids(&b.result(12).await), std::slice::from_ref(&bus));
    b.call(13, "profiles.get", json!({ "id": bus })).await;
    assert_eq!(b.result(13).await["access"], "owner");
    b.call(14, "sshHosts.list", json!({})).await;
    assert_eq!(b.result(14).await["hosts"][0]["id"], host);
    b.call(15, "sshHosts.get", json!({ "id": host })).await;
    b.result(15).await;
    b.call(16, "routes.list", json!({})).await;
    assert_eq!(b.result(16).await["routes"][0]["id"], route);
    b.call(17, "routes.get", json!({ "id": route })).await;
    b.result(17).await;
    assign(
        &mut b,
        2,
        &ws,
        json!([{ "who": format!("user:{CAROL}"), "role": "viewer", "where": "workspace" }]),
    )
    .await;
    let mut c = tab_of(&t, CAROL, &[]).await;
    c.call(1, "app.info", json!({})).await;
    c.result(1).await;
    c.call(2, "profiles.list", json!({})).await;
    assert_eq!(ids(&c.result(2).await), [bus]);
    c.call(3, "workspaces.mine", json!({})).await;
    assert_eq!(c.result(3).await["workspaces"][0]["id"], ws);
    // Nothing beyond it: no personal profiles without profiles.personal.
    c.call(
        4,
        "profiles.create",
        nats("Mine", json!({ "kind": "personal" })),
    )
    .await;
    c.error(4, Code::PermissionDenied).await;
    let mut e = tab_of(&t, ERIN, &[]).await;
    e.call(1, "app.info", json!({})).await;
    e.error(1, Code::PermissionDenied).await;
}

#[tokio::test]
async fn losing_what_a_workspace_gave_ends_the_sessions() {
    let t = start().await;
    let (mut a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    let bus = connection(&mut b, 1, &ws, "Bus").await;
    a.call(
        1,
        "admin.roles.create",
        json!({ "id": "helper", "name": "Helper", "permissions": ["nats.read", "nats.write"] }),
    )
    .await;
    a.result(1).await;
    let every = |role: &str| {
        json!([
            { "who": "group:local:dev", "role": role, "where": "workspace" },
            { "who": format!("user:{DAN}"), "role": "operator", "where": "workspace" },
            { "who": format!("user:{ERIN}"), "role": "viewer", "where": format!("profile:{bus}") },
        ])
    };
    assign(&mut b, 2, &ws, every("helper")).await;

    // A role used by an assignment losing a permission (Carol, through dev).
    let mut c = tab_of(&t, CAROL, &[]).await;
    a.call(
        2,
        "admin.roles.update",
        json!({ "id": "helper", "name": "Helper", "permissions": ["nats.read"] }),
    )
    .await;
    a.result(2).await;
    c.client.expect_goaway().await;
    // An assignment narrowed (Carol: helper → viewer is no narrowing of nats.read; operator →
    // viewer for Dan is).
    let mut d = tab_of(&t, DAN, &[]).await;
    assign(
        &mut b,
        4,
        &ws,
        json!([
            { "who": "group:local:dev", "role": "helper", "where": "workspace" },
            { "who": format!("user:{DAN}"), "role": "viewer", "where": "workspace" },
            { "who": format!("user:{ERIN}"), "role": "viewer", "where": format!("profile:{bus}") },
        ]),
    )
    .await;
    d.client.expect_goaway().await;
    // An assignment removed.
    let mut d = tab_of(&t, DAN, &[]).await;
    assign(
        &mut b,
        6,
        &ws,
        json!([
            { "who": "group:local:dev", "role": "helper", "where": "workspace" },
            { "who": format!("user:{ERIN}"), "role": "viewer", "where": format!("profile:{bus}") },
        ]),
    )
    .await;
    d.client.expect_goaway().await;
    // A group losing a member.
    let mut c = tab_of(&t, CAROL, &[]).await;
    a.call(
        3,
        "admin.groups.removeMembers",
        json!({ "name": "dev", "members": [CAROL] }),
    )
    .await;
    a.result(3).await;
    c.client.expect_goaway().await;
    // A workspace admin removed.
    a.call(
        4,
        "admin.workspaces.update",
        json!({ "id": ws, "admins": [BOB, DAN] }),
    )
    .await;
    a.result(4).await;
    let mut d = tab_of(&t, DAN, &[]).await;
    b.call(
        8,
        "workspaces.setAdmins",
        json!({ "id": ws, "admins": [BOB] }),
    )
    .await;
    b.result(8).await;
    d.client.expect_goaway().await;
    // A connection deleted (its deleter keeps their session).
    let mut e = tab_of(&t, ERIN, &[]).await;
    b.confirmed(9, "profiles.delete", json!({ "id": bus, "name": "Bus" }))
        .await;
    b.result(9).await;
    e.client.expect_goaway().await;
    // The workspace deleted.
    a.confirmed(
        5,
        "admin.workspaces.delete",
        json!({ "id": ws, "name": "Payments" }),
    )
    .await;
    a.result(5).await;
    b.client.expect_goaway().await;
}

/// DOC-27 §3.6, OQ 15: `workspace` and counts; connection changes name their owner, a move both.
#[tokio::test]
async fn workspace_changes_are_audited() {
    use audit_jsonl::read_records;
    use mightyconsole_server::audit::log_path;
    use security_types::{AuditEntry, Outcome};

    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let (a, ws) = payments(&t).await;
    let mut b = tab_of(&t, BOB, &[]).await;
    b.call(
        1,
        "workspaces.update",
        json!({ "id": ws, "description": "secret plan" }),
    )
    .await;
    b.result(1).await;
    b.call(
        2,
        "workspaces.setAdmins",
        json!({ "id": ws, "admins": [BOB, DAN] }),
    )
    .await;
    b.result(2).await;
    assign(
        &mut b,
        3,
        &ws,
        json!([{ "who": "group:local:dev", "role": "viewer", "where": "workspace" }]),
    )
    .await;
    b.call(
        5,
        "workspaces.directory",
        json!({ "id": ws, "query": "dan" }),
    )
    .await;
    b.result(5).await;
    b.call(
        6,
        "profiles.create",
        nats("Bus", json!({ "kind": "personal" })),
    )
    .await;
    let id = b.result(6).await["id"].as_str().unwrap().to_owned();
    b.call(7, "profiles.move", json!({ "id": id, "owner": owner(&ws) }))
        .await;
    b.result(7).await;
    b.disconnect().await;
    a.disconnect().await;
    t.server.shutdown().await.unwrap();

    let records = read_records(&path).unwrap();
    let detail = |action: &str| -> Vec<(String, String)> {
        let ok: Vec<AuditEntry> = records
            .iter()
            .map(|r| r.entry.clone())
            .filter(|e| e.action.name == action && e.outcome == Outcome::Success)
            .collect();
        assert_eq!(ok.len(), 1, "{action}: {ok:#?}");
        let mut out: Vec<(String, String)> = ok[0]
            .detail
            .as_ref()
            .map(|d| {
                d.iter()
                    .map(|(k, v)| (k.to_owned(), v.to_owned()))
                    .collect()
            })
            .unwrap_or_default();
        out.retain(|(k, _)| k != "tool");
        out.sort();
        out
    };
    let pairs = |fields: &[(&str, &str)]| -> Vec<(String, String)> {
        fields
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect()
    };
    assert_eq!(
        detail("admin.workspaces.create"),
        pairs(&[
            ("admins_added", BOB),
            ("admins_added_count", "1"),
            ("workspace", &ws)
        ])
    );
    assert_eq!(detail("workspaces.update"), pairs(&[("workspace", &ws)]));
    assert_eq!(
        detail("workspaces.setAdmins"),
        pairs(&[
            ("admins_added", DAN),
            ("admins_added_count", "1"),
            ("workspace", &ws)
        ])
    );
    assert_eq!(
        detail("workspaces.assignments.set"),
        pairs(&[
            ("assignments_added", "group:local:dev → viewer @ workspace"),
            ("assignments_added_count", "1"),
            ("workspace", &ws)
        ])
    );
    assert_eq!(detail("workspaces.directory"), pairs(&[("workspace", &ws)]));
    assert!(
        !records
            .iter()
            .any(|r| format!("{:?}", r.entry).contains("secret plan"))
    );
    assert_eq!(
        detail("profiles.create"),
        pairs(&[("owner", &format!("personal:{BOB}"))])
    );
    assert_eq!(
        detail("profiles.move"),
        pairs(&[("owner", &format!("personal:{BOB} → workspace:{ws}"))])
    );
}
