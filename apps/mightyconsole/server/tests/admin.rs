//! The management procedures over the wire (DOC-25 §3.3.7, TSK-138): users and their roles, custom
//! roles, group mappings and local groups, sessions; the last-administrator rule; sessions end when
//! their user loses a permission; `app.me` shows the roles and permissions in force.

use crate::support::*;
use ambidex::Code;
use mightyconsole_server::StartOptions;
use mightyconsole_server::profiles::table::Ownership;
use serde_json::{Value, json};
use std::sync::Arc;

/// The default administrator's principal id.
fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

fn reason(err: &ambidex::ErrorPayload) -> Value {
    err.details.clone().unwrap_or(Value::Null)["reason"].clone()
}

#[tokio::test]
async fn an_administrator_assigns_roles_and_a_lost_permission_ends_the_session() {
    let t = start().await;
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let member = t.browser_as("human:oidc:mia", &[]).await;
    let mut m = t.tab(&member).await;
    t.server
        .store()
        .record_oidc_user("human:oidc:mia", "mia", "Mia", Some("mia@lab"), &[], 1)
        .unwrap();

    // A member may not read users.
    m.call(1, "admin.users.list", json!({})).await;
    let err = m.error(1, Code::PermissionDenied).await;
    assert_eq!(reason(&err), "missing");

    a.call(1, "admin.users.list", json!({ "text": "mia" }))
        .await;
    let list = a.result(1).await;
    assert_eq!(list["total"], 1);
    let mia = &list["users"][0];
    assert_eq!(
        (mia["kind"].as_str(), mia["email"].as_str()),
        (Some("oidc"), Some("mia@lab"))
    );
    assert_eq!(
        mia["roles"],
        json!([{ "role": "member", "scope": null, "via": "default" }])
    );

    // A gain applies to the next call, without ending the session.
    a.call(
        2,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:mia", "assignments": [{ "role": "viewer" }, { "role": "operator", "scope": ["profile:P1/ns:team-a-*"] }] }),
    )
    .await;
    a.result(2).await;
    m.call(2, "app.me", json!({})).await;
    let me = m.result(2).await;
    let roles: Vec<&str> = me["roles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["role"].as_str().unwrap())
        .collect();
    assert_eq!(roles, ["member", "viewer", "operator"]);
    let write = me["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["perm"] == "temporal.write")
        .unwrap();
    assert_eq!(write["everywhere"], false);
    assert_eq!(write["scope"], json!(["profile:P1/ns:team-a-*"]));

    // A loss ends the session at once.
    a.call(
        3,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:mia", "assignments": [{ "role": "viewer" }] }),
    )
    .await;
    a.result(3).await;
    let goaway = m.client.expect_goaway().await;
    assert_eq!(goaway.code, Code::Unauthenticated);

    // Invalid roles and scopes are refused.
    a.call(
        4,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:mia", "assignments": [{ "role": "root" }] }),
    )
    .await;
    a.error(4, Code::InvalidArgument).await;
    a.call(5, "admin.users.setRoles", json!({ "userId": "human:oidc:mia", "assignments": [{ "role": "viewer", "scope": ["namespace:x"] }] }))
        .await;
    a.error(5, Code::InvalidArgument).await;
    a.call(
        6,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:nobody", "assignments": [] }),
    )
    .await;
    a.error(6, Code::NotFound).await;
}

#[tokio::test]
async fn the_last_administrator_cannot_be_removed() {
    let t = start().await;
    let admin = admin_id(&t);
    let browser = t.browser_as(&admin, &[]).await;
    let mut a = t.tab(&browser).await;
    // The default administrator is the only one: it cannot be disabled.
    a.call(1, "admin.users.disable", json!({ "userId": admin }))
        .await;
    let err = a.error(1, Code::FailedPrecondition).await;
    assert!(
        err.message.contains("last administrator"),
        "{}",
        err.message
    );
    // Its own admin is pinned: replacing its direct roles keeps it an administrator.
    a.call(
        2,
        "admin.users.setRoles",
        json!({ "userId": admin, "assignments": [] }),
    )
    .await;
    a.result(2).await;
    a.call(3, "admin.users.get", json!({ "userId": admin }))
        .await;
    let me = a.result(3).await;
    assert_eq!(me["defaultAdmin"], true);
    assert!(
        me["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["role"] == "admin" && r["via"] == "pinned")
    );

    // With a second administrator, the default one can be disabled; the second then cannot.
    t.server
        .store()
        .record_oidc_user("human:oidc:ada", "ada", "Ada", None, &[], 1)
        .unwrap();
    a.call(
        4,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:ada", "assignments": [{ "role": "admin" }] }),
    )
    .await;
    a.result(4).await;
    let ada = t.browser_as("human:oidc:ada", &[]).await;
    let mut b = t.tab(&ada).await;
    b.call(1, "admin.users.disable", json!({ "userId": admin }))
        .await;
    b.result(1).await;
    // The disabled administrator's sessions ended.
    a.client.expect_goaway().await;
    b.call(
        2,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:ada", "assignments": [] }),
    )
    .await;
    b.error(2, Code::FailedPrecondition).await;
    b.call(3, "admin.users.enable", json!({ "userId": admin }))
        .await;
    b.result(3).await;
    b.call(
        4,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:ada", "assignments": [] }),
    )
    .await;
    // Ada took her own admin away: her session ends with the change.
    b.client.expect_goaway().await;
    let ada = t.server.policy().current().in_force("human:oidc:ada", &[]);
    assert!(!mightyconsole_server::authz::is_administrator(&ada));
}

#[tokio::test]
async fn accounts_are_made_reset_and_deleted_by_an_administrator() {
    let t = start().await;
    let browser = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&browser).await;
    a.call(1, "admin.groups.create", json!({ "name": "team-a" }))
        .await;
    a.result(1).await;
    a.call(
        2,
        "admin.users.create",
        json!({ "username": "dora", "displayName": "Dora", "roles": [{ "role": "operator" }], "groups": ["team-a"] }),
    )
    .await;
    let made = a.result(2).await;
    assert!(made["url"].as_str().unwrap().contains("/auth/setup?token="));
    let dora = made["userId"].as_str().unwrap().to_owned();
    a.call(3, "admin.users.get", json!({ "userId": dora }))
        .await;
    let user = a.result(3).await;
    assert_eq!(user["username"], "dora");
    assert_eq!(user["localGroups"], json!(["team-a"]));
    assert!(
        user["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["role"] == "operator" && r["via"] == "direct")
    );
    a.call(4, "admin.users.create", json!({ "username": "dora" }))
        .await;
    a.error(4, Code::InvalidArgument).await;

    a.call(
        5,
        "admin.users.resetPassword",
        json!({ "userId": dora, "removeTotp": true }),
    )
    .await;
    assert!(
        a.result(5).await["url"]
            .as_str()
            .unwrap()
            .contains("token=")
    );
    a.call(6, "admin.users.unlock", json!({ "userId": dora }))
        .await;
    a.result(6).await;

    // A wrong user name is refused after the confirmation; the right one deletes the account,
    // its assignments and its group memberships.
    a.confirmed(
        7,
        "admin.users.delete",
        json!({ "userId": dora, "username": "dore" }),
    )
    .await;
    a.error(7, Code::InvalidArgument).await;
    a.confirmed(
        12,
        "admin.users.delete",
        json!({ "userId": dora, "username": "dora" }),
    )
    .await;
    a.result(12).await;
    a.call(17, "admin.users.get", json!({ "userId": dora }))
        .await;
    a.error(17, Code::NotFound).await;
    a.call(18, "admin.groups.list", json!({})).await;
    let groups = a.result(18).await["localGroups"].clone();
    assert_eq!(
        (groups[0]["name"].as_str(), groups[0]["members"].clone()),
        (Some("team-a"), json!([]))
    );
    // The default administrator cannot be deleted, and an OIDC user is disabled instead.
    let admin = admin_id(&t);
    a.confirmed(
        19,
        "admin.users.delete",
        json!({ "userId": admin, "username": "admin" }),
    )
    .await;
    a.error(19, Code::FailedPrecondition).await;
}

#[tokio::test]
async fn custom_roles_and_group_mappings() {
    let t = start().await;
    let browser = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&browser).await;
    a.call(1, "admin.roles.list", json!({})).await;
    let roles = a.result(1).await;
    let ids: Vec<&str> = roles["roles"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| r["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["member", "viewer", "operator", "admin"]);
    assert!(
        roles["catalogue"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p["perm"] == "k8s.exec" && p["targetKind"] == "profile")
    );

    // A custom role: exec brings term.write; unknown permissions and built-in ids are refused.
    a.call(
        2,
        "admin.roles.create",
        json!({ "id": "shell", "name": "Shell", "permissions": ["docker.read", "docker.exec"] }),
    )
    .await;
    let shell = a.result(2).await;
    assert_eq!(
        shell["permissions"],
        json!(["docker.exec", "docker.read", "term.write"])
    );
    for bad in [
        json!({ "id": "viewer", "name": "x", "permissions": [] }),
        json!({ "id": "x1", "name": "x", "permissions": ["docker.everything"] }),
        json!({ "id": "x2", "name": "x", "permissions": ["app.self"] }),
        json!({ "id": "Bad", "name": "x", "permissions": [] }),
    ] {
        a.call(3, "admin.roles.create", bad).await;
        a.error(3, Code::InvalidArgument).await;
        a.call(4, "app.me", json!({})).await;
        a.result(4).await;
    }

    // Mapped to a local group with members.
    t.server
        .store()
        .record_oidc_user("human:oidc:sam", "sam", "Sam", None, &[], 1)
        .unwrap();
    a.call(
        5,
        "admin.groups.create",
        json!({ "name": "shells", "members": ["human:oidc:sam"] }),
    )
    .await;
    a.result(5).await;
    a.call(6, "admin.groups.list", json!({})).await;
    let etag = a.result(6).await["etag"].as_u64().unwrap();
    a.call(
        7,
        "admin.groups.set",
        json!({ "etag": etag, "mappings": [{ "group": "local:shells", "role": "shell" }] }),
    )
    .await;
    let groups = a.result(7).await;
    assert_eq!(
        groups["mappings"],
        json!([{ "group": "local:shells", "role": "shell", "scope": null }])
    );
    a.call(
        8,
        "admin.groups.set",
        json!({ "etag": etag, "mappings": [] }),
    )
    .await;
    let stale = a.error(8, Code::FailedPrecondition).await;
    assert!(stale.message.contains("changed"), "{}", stale.message);
    a.call(9, "admin.users.get", json!({ "userId": "human:oidc:sam" }))
        .await;
    let sam = a.result(9).await;
    assert!(
        sam["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["role"] == "shell" && r["via"] == "group:local:shells")
    );

    // The role does not go while the mapping names it; the group takes its mappings with it
    // (DOC-27 OQ 2).
    a.confirmed(10, "admin.roles.delete", json!({ "roleId": "shell" }))
        .await;
    a.error(10, Code::FailedPrecondition).await;
    a.call(
        21,
        "admin.groups.removeMembers",
        json!({ "name": "shells", "members": ["human:oidc:sam"] }),
    )
    .await;
    a.result(21).await;
    a.confirmed(22, "admin.groups.delete", json!({ "name": "shells" }))
        .await;
    a.result(22).await;
    a.call(23, "admin.groups.list", json!({})).await;
    let groups = a.result(23).await;
    assert_eq!(groups["mappings"], json!([]));
    assert_eq!(groups["etag"], etag + 2);
    a.confirmed(27, "admin.roles.delete", json!({ "roleId": "shell" }))
        .await;
    a.result(27).await;
    a.call(32, "admin.roles.get", json!({ "roleId": "shell" }))
        .await;
    a.error(32, Code::NotFound).await;
    // Members must be known users.
    a.call(
        33,
        "admin.groups.create",
        json!({ "name": "ghosts", "members": ["human:oidc:nobody"] }),
    )
    .await;
    a.error(33, Code::InvalidArgument).await;
}

#[tokio::test]
async fn sessions_are_listed_and_revoked_own_and_by_an_administrator() {
    let t = start().await;
    let admin = admin_id(&t);
    let browser = t.browser_as(&admin, &[]).await;
    let mut a = t.tab(&browser).await;
    let other = t.browser_as("human:oidc:olga", &[]).await;
    let mut o = t.tab(&other).await;
    let second = t.browser_as("human:oidc:olga", &[]).await;
    let mut o2 = t.tab(&second).await;

    // Olga sees and ends one of her own sessions; not someone else's.
    o.call(1, "app.sessions.list", json!({})).await;
    let mine = o.result(1).await["sessions"].as_array().unwrap().clone();
    assert_eq!(mine.len(), 2);
    let other_one = mine.iter().find(|s| s["current"] == false).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned();
    o.call(2, "app.sessions.revoke", json!({ "sessionId": other_one }))
        .await;
    assert_eq!(o.result(2).await["revoked"], 1);
    o2.client.expect_goaway().await;
    a.call(1, "app.sessions.list", json!({})).await;
    let admins = a.result(1).await["sessions"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    o.call(3, "app.sessions.revoke", json!({ "sessionId": admins }))
        .await;
    o.error(3, Code::NotFound).await;
    // Olga may not list or end others' sessions.
    o.call(4, "admin.sessions.list", json!({})).await;
    o.error(4, Code::PermissionDenied).await;

    a.call(2, "admin.sessions.list", json!({})).await;
    assert_eq!(a.result(2).await["sessions"].as_array().unwrap().len(), 2);
    a.call(3, "admin.sessions.revoke", json!({ "all": true }))
        .await;
    assert_eq!(a.result(3).await["revoked"], 1);
    o.client.expect_goaway().await;
    a.call(4, "admin.sessions.revoke", json!({})).await;
    a.error(4, Code::InvalidArgument).await;
    a.call(5, "admin.sessions.list", json!({})).await;
    assert_eq!(
        a.result(5).await["sessions"].as_array().unwrap().len(),
        1,
        "the caller's own kept"
    );
}

#[tokio::test]
async fn a_refusal_by_role_and_a_role_change_are_in_the_audit_log() {
    use audit_jsonl::read_records;
    use mightyconsole_server::StartOptions;
    use mightyconsole_server::audit::log_path;
    use security_types::{AuditDecision, Outcome, Reason};

    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let admin = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&admin).await;
    let member = t.browser_as("human:oidc:mia", &[]).await;
    let mut m = t.tab(&member).await;
    t.server
        .store()
        .record_oidc_user("human:oidc:mia", "mia", "Mia", None, &[], 1)
        .unwrap();
    m.call(1, "admin.users.list", json!({})).await;
    m.error(1, Code::PermissionDenied).await;
    a.call(
        1,
        "admin.users.setRoles",
        json!({ "userId": "human:oidc:mia", "assignments": [{ "role": "viewer" }] }),
    )
    .await;
    a.result(1).await;
    a.disconnect().await;
    m.disconnect().await;
    crate::support::log_settled(&path).await;
    t.server.shutdown().await.unwrap();

    let records = read_records(&path).unwrap();
    let refused = records
        .iter()
        .map(|r| &r.entry)
        .find(|e| e.action.name == "admin.users.list")
        .expect("the refusal");
    assert_eq!(
        refused.decision,
        AuditDecision::Deny {
            reason: Reason::MissingPermission {
                perm: "admin.users.read".into()
            }
        }
    );
    assert_eq!(refused.principal_chain[0].id, "human:oidc:mia");
    let change = records
        .iter()
        .map(|r| &r.entry)
        .find(|e| e.action.name == "admin.users.setRoles" && e.outcome == Outcome::Success)
        .expect("the role change");
    assert_eq!(change.risk, security_types::Risk::Write);
}

/// The detail of the last successful entry of `action`, as (key, value) pairs.
fn last_detail(log: &security_types::MemoryAuditLog, action: &str) -> Vec<(String, String)> {
    let entry = log
        .entries()
        .into_iter()
        .rfind(|e| e.action.name == action && e.outcome == security_types::Outcome::Success)
        .unwrap_or_else(|| panic!("no {action}"));
    entry
        .detail
        .map(|d| {
            d.iter()
                .map(|(k, v)| (k.to_owned(), v.to_owned()))
                .collect()
        })
        .unwrap_or_default()
}

/// The ids of every stored secret's owner (`<kind> <id>`).
fn secret_owners(t: &TestServer) -> Vec<String> {
    t.server
        .store()
        .secret_entries(None)
        .unwrap()
        .into_iter()
        .map(|e| format!("{} {}", e.owner_kind, e.owner_id))
        .collect()
}

#[tokio::test]
async fn deleting_an_account_deletes_its_personal_profiles_and_their_secrets() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    a.call(
        1,
        "admin.users.create",
        json!({ "username": "dora", "roles": [{ "role": "viewer" }] }),
    )
    .await;
    let dora = a.result(1).await["userId"].as_str().unwrap().to_owned();
    // A shared profile with its secret, and a shared API.
    a.call(
        2,
        "profiles.create",
        json!({ "tool": "nats", "name": "team", "owner": { "kind": "shared" }, "fields": {},
                "secrets": { "password": "shared-pw" } }),
    )
    .await;
    let shared = a.result(2).await["id"].as_str().unwrap().to_owned();
    a.call(
        3,
        "profiles.create",
        json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
            "environments": [{ "id": "prod", "name": "production", "baseUrl": "https://shop.example" }] } }),
    )
    .await;
    let api = a.result(3).await["id"].as_str().unwrap().to_owned();
    let shared_before = t.server.store().profile(&shared).unwrap().unwrap();

    // Dora keeps a personal profile (a database, DOC-33) and an SSH host with secrets, and her
    // own credential for the shared API.
    let mut d = t.tab(&t.browser_as(&dora, &[]).await).await;
    let mine = d
        .store_profile(
            "db",
            "mine",
            json!({ "engine": "postgresql", "host": "db.lan", "database": "shop", "user": "dora" }),
            json!({ "password": "dora-pw" }),
        )
        .await;
    let host = d
        .store_ssh_host(
            "box",
            json!({ "host": "box.lan", "port": 22, "username": "u", "auth": "password" }),
            json!({ "password": "dora-ssh" }),
        )
        .await;
    d.call(1, "api.connect", json!({ "profileId": api })).await;
    let conn = d.result(1).await["connId"].clone();
    d.call(
        2,
        "api.mine.secrets.set",
        json!({ "connId": conn, "field": "environments.prod.variables.token", "value": "dora-tok" }),
    )
    .await;
    d.result(2).await;
    assert!(secret_owners(&t).iter().any(|o| o.ends_with(&dora)));

    // The confirmation can say how many personal profiles go.
    a.call(5, "admin.users.get", json!({ "userId": dora }))
        .await;
    assert_eq!(a.result(5).await["personalProfiles"], 1);
    a.confirmed(
        6,
        "admin.users.delete",
        json!({ "userId": dora, "username": "dora" }),
    )
    .await;
    a.result(6).await;

    // Nothing of hers is left: no row, no secret; the shared profile is untouched.
    let store = t.server.store();
    assert!(store.profile(&mine).unwrap().is_none());
    assert!(store.ssh_host(&host).unwrap().is_none());
    let owned = |user: &str| {
        store
            .profiles()
            .unwrap()
            .into_iter()
            .chain(store.ssh_hosts().unwrap())
            .filter(|p| p.owner == Ownership::Personal { user: user.into() })
            .count()
    };
    assert_eq!(owned(&dora), 0);
    let owners = secret_owners(&t);
    assert!(
        !owners
            .iter()
            .any(|o| o.ends_with(&dora) || o.contains(&mine) || o.contains(&host)),
        "{owners:?}"
    );
    assert!(owners.contains(&format!("profile {shared}")), "{owners:?}");
    assert!(store.preferences(&dora).unwrap().is_none());
    assert_eq!(store.setup_links().unwrap(), 0, "her setup link went too");
    // Her rows of the API client on the shared API stay until DOC-30 Open question 88 is
    // answered: here, when she last opened it.
    assert!(store.api_opened_since(&api, 0).unwrap().contains(&dora));
    assert_eq!(store.profile(&shared).unwrap().unwrap(), shared_before);
    // The audit entry counts what went.
    completions_written(|| Some(log.entries())).await;
    let detail = last_detail(&log, "admin.users.delete");
    for (k, v) in [("profiles", "1"), ("things", "1"), ("secrets", "3")] {
        assert!(detail.contains(&(k.to_owned(), v.to_owned())), "{detail:?}");
    }

    // A new account with the same user name sees none of it.
    a.call(7, "admin.users.create", json!({ "username": "dora" }))
        .await;
    let again = a.result(7).await["userId"].as_str().unwrap().to_owned();
    assert_ne!(again, dora);
    let mut n = t.tab(&t.browser_as(&again, &[]).await).await;
    n.call(1, "profiles.list", json!({})).await;
    assert_eq!(n.result(1).await["profiles"], json!([]));
    n.call(2, "sshHosts.list", json!({})).await;
    assert_eq!(n.result(2).await["hosts"], json!([]));
}

#[tokio::test]
async fn connections_given_to_another_account_outlive_the_deleted_one() {
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    let mut a = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    let mut ids = Vec::new();
    for (wire, name) in [(1, "dora"), (2, "erin")] {
        a.call(wire, "admin.users.create", json!({ "username": name }))
            .await;
        ids.push(a.result(wire).await["userId"].as_str().unwrap().to_owned());
    }
    let [dora, erin] = [ids[0].clone(), ids[1].clone()];

    // Dora keeps a profile with a secret, reached from her own SSH host, and a second one.
    let mut d = t.tab(&t.browser_as(&dora, &[]).await).await;
    let host = d
        .store_ssh_host(
            "box",
            json!({ "host": "box.lan", "port": 22, "username": "u", "auth": "password" }),
            json!({ "password": "dora-ssh" }),
        )
        .await;
    let socket = d.store_socket_on_host("Build socket", &host).await;
    let mine = d
        .store_profile("nats", "alpha", json!({}), json!({ "password": "dora-pw" }))
        .await;

    // The dialog's list: names and tools only, by name; under the transfer's permission.
    a.call(3, "admin.profiles.personal", json!({ "userId": dora }))
        .await;
    assert_eq!(
        a.result(3).await["profiles"],
        json!([{ "id": mine, "tool": "nats", "name": "alpha" },
               { "id": socket, "tool": "docker", "name": "Build socket" }])
    );
    d.call(1, "admin.profiles.personal", json!({ "userId": erin }))
        .await;
    d.error(1, Code::PermissionDenied).await;
    // Reading users is not enough: both need admin.users.write.
    a.call(
        10,
        "admin.roles.create",
        json!({ "id": "user-readers", "name": "User readers", "permissions": ["admin.users.read"] }),
    )
    .await;
    a.result(10).await;
    a.call(
        11,
        "admin.users.setRoles",
        json!({ "userId": erin, "assignments": [{ "role": "user-readers" }] }),
    )
    .await;
    a.result(11).await;
    let mut r = t.tab(&t.browser_as(&erin, &[]).await).await;
    r.call(1, "admin.users.get", json!({ "userId": dora }))
        .await;
    r.result(1).await;
    r.call(2, "admin.profiles.personal", json!({ "userId": dora }))
        .await;
    r.error(2, Code::PermissionDenied).await;
    r.call(
        3,
        "admin.profiles.transfer",
        json!({ "profileIds": [mine], "toUserId": erin }),
    )
    .await;
    r.error(3, Code::PermissionDenied).await;
    drop(r);
    // Not to the owner it has.
    a.call(
        12,
        "admin.profiles.transfer",
        json!({ "profileIds": [mine], "toUserId": dora }),
    )
    .await;
    a.error(12, Code::InvalidArgument).await;
    // Refused on the second profile: the first has moved, and the entry says so.
    a.call(
        13,
        "profiles.create",
        json!({ "tool": "nats", "name": "team", "owner": { "kind": "shared" }, "fields": {} }),
    )
    .await;
    let team = a.result(13).await["id"].as_str().unwrap().to_owned();
    a.call(
        14,
        "admin.profiles.transfer",
        json!({ "profileIds": [socket, team], "toUserId": erin }),
    )
    .await;
    a.error(14, Code::InvalidArgument).await;
    completions_written(|| Some(log.entries())).await;
    let refused = log
        .entries()
        .into_iter()
        .rfind(|e| {
            e.action.name == "admin.profiles.transfer"
                && e.outcome != security_types::Outcome::Started
        })
        .and_then(|e| e.detail)
        .map(|d| {
            d.iter()
                .map(|(k, v)| (k.to_owned(), v.to_owned()))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    for (k, v) in [
        ("owner", format!("personal:{dora} → personal:{erin}")),
        ("profile", socket.clone()),
        ("profile_count", "1".to_owned()),
    ] {
        assert!(refused.contains(&(k.to_owned(), v)), "{refused:?}");
    }
    assert_eq!(
        t.server.store().profile(&socket).unwrap().unwrap().owner,
        Ownership::Personal { user: erin.clone() }
    );
    // Never to someone the server does not know.
    a.call(
        4,
        "admin.profiles.transfer",
        json!({ "profileIds": [mine], "toUserId": "human:account:01NOBODY" }),
    )
    .await;
    a.error(4, Code::InvalidArgument).await;
    assert_eq!(
        t.server.store().profile(&mine).unwrap().unwrap().owner,
        Ownership::Personal { user: dora.clone() }
    );

    a.call(
        5,
        "admin.profiles.transfer",
        json!({ "profileIds": [mine], "toUserId": erin }),
    )
    .await;
    assert_eq!(a.result(5).await["transferred"], 1);
    a.confirmed(
        6,
        "admin.users.delete",
        json!({ "userId": dora, "username": "dora" }),
    )
    .await;
    a.result(6).await;

    // Both are Erin's with their secret; the SSH host went with Dora, so the socket is reached
    // from nothing until Erin picks a way.
    let store = t.server.store();
    assert!(store.ssh_host(&host).unwrap().is_none());
    let mut e = t.tab(&t.browser_as(&erin, &[]).await).await;
    e.call(1, "profiles.get", json!({ "id": mine })).await;
    let hers = e.result(1).await;
    assert_eq!(hers["access"], "owner");
    assert_eq!(hers["secrets"][0]["field"], "password", "{hers}");
    assert!(secret_owners(&t).contains(&format!("profile {mine}")));
    e.call(2, "profiles.get", json!({ "id": socket })).await;
    let socket_view = e.result(2).await;
    assert_eq!(socket_view["access"], "owner");
    assert_eq!(socket_view["line"]["from"], Value::Null, "{socket_view}");
    completions_written(|| Some(log.entries())).await;
    // The delete counts only what went: her SSH host, no profile.
    let detail = last_detail(&log, "admin.users.delete");
    assert!(!detail.iter().any(|(k, _)| k == "profiles"), "{detail:?}");
    assert!(
        detail.contains(&("things".into(), "1".into())),
        "{detail:?}"
    );
    // The transfer is in the log as the administrator's, with the owners and the profiles.
    assert!(
        log.entries()
            .iter()
            .any(|e| e.action.name == "admin.profiles.transfer"
                && e.outcome == security_types::Outcome::Success
                && e.principal_chain[0].id == admin_id(&t))
    );
    let detail = last_detail(&log, "admin.profiles.transfer");
    for (k, v) in [
        ("owner", format!("personal:{dora} → personal:{erin}")),
        ("profile", mine.clone()),
        ("profile_count", "1".to_owned()),
    ] {
        assert!(detail.contains(&(k.to_owned(), v)), "{detail:?}");
    }
}

#[tokio::test]
async fn the_start_removes_what_accounts_deleted_before_left_and_says_so() {
    // An account deleted by an older server: its principal still owns a profile with a secret.
    let t = start().await;
    let gone = "human:account:01OLDDELETEDACCOUNT0000000";
    let mut g = t.tab(&t.browser_as(gone, &[]).await).await;
    let left = g
        .store_profile("nats", "left", json!({}), json!({ "password": "old" }))
        .await;
    // An OIDC user's personal profile is not an account's: it stays.
    let mut o = t.tab(&t.browser_as("human:oidc:olga", &[]).await).await;
    let kept = o
        .store_profile("nats", "olga", json!({}), json!({ "password": "o" }))
        .await;
    drop((g, o));
    let dir = t._dir;
    t.server.shutdown().await.unwrap();

    let log = Arc::new(security_types::MemoryAuditLog::new());
    let options = StartOptions {
        jq_worker: Some(env!("CARGO_BIN_EXE_mightyconsole-server").into()),
        audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
        ..Default::default()
    };
    let server = mightyconsole_server::Server::start_with(config(dir.path(), None), options)
        .await
        .expect("starts again");
    assert!(server.store().profile(&left).unwrap().is_none());
    assert!(server.store().profile(&kept).unwrap().is_some());
    let owners: Vec<String> = server
        .store()
        .secret_entries(None)
        .unwrap()
        .into_iter()
        .map(|e| e.owner_id)
        .collect();
    assert!(!owners.contains(&left), "{owners:?}");
    assert!(owners.contains(&kept), "{owners:?}");
    let detail = last_detail(&log, "auth.account.leftovers");
    for (k, v) in [("accounts", "1"), ("profiles", "1"), ("secrets", "1")] {
        assert!(detail.contains(&(k.to_owned(), v.to_owned())), "{detail:?}");
    }
    server.shutdown().await.unwrap();
}
