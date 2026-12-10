//! My requests, folders and settings of an API (DOC-30 §3.1, §3.10): a viewer keeps their own,
//! nobody else reaches them by id, and they go with the API.

use ambidex::Code;
use serde_json::{Value, json};

use crate::support::*;

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .unwrap()
        .principal_id()
}

async fn viewer(t: &TestServer, admin: &mut Tab, n: u32, user: &str) -> Tab {
    t.server
        .store()
        .record_oidc_user(user, user, user, None, &[], 1)
        .unwrap();
    admin
        .call(
            n,
            "admin.users.setRoles",
            json!({ "userId": user, "assignments": [{ "role": "viewer" }] }),
        )
        .await;
    admin.result(n).await;
    t.tab(&t.browser_as(user, &[]).await).await
}

fn request(name: &str, parent: Option<&str>) -> Value {
    json!({ "kind": "request", "name": name, "parent": parent, "endpoint": "GET /users/{}",
            "method": "GET", "path": "/users/{id}",
            "params": [{ "in": "path", "name": "id", "value": "{{user}}", "sendAnyway": false }],
            "headers": [], "auth": { "kind": "inherit" }, "variables": {} })
}

fn folder(name: &str) -> Value {
    json!({ "kind": "folder", "name": name, "params": [], "headers": [{ "name": "X-Team", "value": "a" }],
            "auth": { "kind": "scheme", "scheme": "bearerAuth" }, "variables": { "user": "42" } })
}

#[tokio::test]
async fn my_requests_and_settings_are_mine_and_go_with_the_api() {
    let t = start().await;
    let mut admin = t.tab(&t.browser_as(&admin_id(&t), &[]).await).await;
    admin
        .call(
            1,
            "profiles.create",
            json!({ "tool": "api", "name": "Shop", "owner": { "kind": "shared" }, "fields": {
                "environments": [
                    { "id": "prod", "name": "production", "baseUrl": "https://shop.example", "protected": true },
                    { "id": "staging", "name": "staging", "baseUrl": "https://staging.shop.example" }] } }),
        )
        .await;
    let id = admin.result(1).await["id"].as_str().unwrap().to_owned();
    let mut alice = viewer(&t, &mut admin, 2, "human:oidc:alice").await;
    let mut bob = viewer(&t, &mut admin, 3, "human:oidc:bob").await;
    let mut conns = Vec::new();
    for tab in [&mut alice, &mut bob] {
        tab.call(1, "api.connect", json!({ "profileId": id })).await;
        conns.push(tab.result(1).await["connId"].clone());
    }
    let (a, b) = (conns[0].clone(), conns[1].clone());

    // A viewer keeps their own requests and folders (Write calls with api.read).
    alice
        .call(
            2,
            "api.requests.save",
            json!({ "connId": a, "request": folder("Users") }),
        )
        .await;
    let users = alice.result(2).await;
    let users_id = users["id"].as_str().unwrap().to_owned();
    alice
        .call(
            3,
            "api.requests.save",
            json!({ "connId": a, "request": request("Get one", Some(&users_id)) }),
        )
        .await;
    let saved = alice.result(3).await;
    let rid = saved["id"].as_str().unwrap().to_owned();
    alice
        .call(4, "api.requests.get", json!({ "connId": a, "id": rid }))
        .await;
    let got = alice.result(4).await;
    assert_eq!(got["request"]["params"][0]["value"], "{{user}}");
    assert_eq!(
        got["inherited"]["auth"],
        json!({ "kind": "scheme", "scheme": "bearerAuth" })
    );
    assert_eq!(got["inherited"]["variables"], json!({ "user": "42" }));
    alice
        .call(5, "api.requests.list", json!({ "connId": a }))
        .await;
    let list = alice.result(5).await;
    assert_eq!(list["items"].as_array().unwrap().len(), 2);
    assert!(
        list["items"][0].get("params").is_none(),
        "a list holds no values"
    );

    // Bob sees none of them and reaches none by id.
    bob.call(4, "api.requests.list", json!({ "connId": b }))
        .await;
    assert_eq!(bob.result(4).await["items"], json!([]));
    bob.call(5, "api.requests.get", json!({ "connId": b, "id": rid }))
        .await;
    bob.error(5, Code::NotFound).await;
    let mut steal = request("mine now", None);
    steal["id"] = json!(rid);
    bob.call(
        6,
        "api.requests.save",
        json!({ "connId": b, "request": steal }),
    )
    .await;
    bob.error(6, Code::NotFound).await;
    bob.call(7, "api.requests.delete", json!({ "connId": b, "id": rid }))
        .await;
    bob.error(7, Code::NotFound).await;

    // An old etag is refused; a folder with something in it is not deleted.
    let mut edit = request("Get one again", Some(&users_id));
    edit["id"] = json!(rid);
    alice
        .call(
            6,
            "api.requests.save",
            json!({ "connId": a, "request": edit.clone(), "etag": saved["etag"] }),
        )
        .await;
    alice.result(6).await;
    alice
        .call(
            7,
            "api.requests.save",
            json!({ "connId": a, "request": edit, "etag": saved["etag"] }),
        )
        .await;
    alice.error(7, Code::FailedPrecondition).await;
    alice
        .call(
            8,
            "api.requests.delete",
            json!({ "connId": a, "id": users_id }),
        )
        .await;
    alice.error(8, Code::FailedPrecondition).await;

    // Settings: the protected environment is never picked for me.
    alice.call(9, "api.prefs.get", json!({ "connId": a })).await;
    let prefs = alice.result(9).await;
    assert_eq!(prefs["activeEnvironment"], "staging");
    assert_eq!(prefs["environmentChosen"], false);
    alice
        .call(
            10,
            "api.prefs.set",
            json!({ "connId": a, "activeEnvironment": "prod",
                    "variables": { "*": { "user": "7" }, "prod": { "region": "eu" } } }),
        )
        .await;
    assert_eq!(alice.result(10).await["activeEnvironment"], "prod");
    alice
        .call(
            11,
            "api.prefs.set",
            json!({ "connId": a, "activeEnvironment": "dev" }),
        )
        .await;
    alice.error(11, Code::InvalidArgument).await;
    bob.call(8, "api.prefs.get", json!({ "connId": b })).await;
    let theirs = bob.result(8).await;
    assert_eq!(theirs["activeEnvironment"], "staging");
    assert_eq!(theirs["variables"], json!({}));

    let store = t.server.store();
    assert!(store.api_usage("human:oidc:alice").unwrap() > 0);
    admin
        .confirmed(4, "profiles.delete", json!({ "id": id, "name": "Shop" }))
        .await;
    admin.result(4).await;
    assert!(store.api_items(&id, "human:oidc:alice").unwrap().is_empty());
    assert_eq!(store.api_prefs(&id, "human:oidc:alice").unwrap(), None);
    assert_eq!(
        store.api_usage("human:oidc:alice").unwrap(),
        0,
        "the usage comes back"
    );
}
