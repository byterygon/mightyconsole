//! Groups over the wire (DOC-27 §3.1, §3.4, §3.5, TSK-168 batch 1): group records with a
//! description, rename and delete that carry the editable mappings, the refusals that keep a
//! role from reaching people silently, the last-administrator rule through every group path,
//! `app.me.groups`, the 1,000-record limit and the audit detail of each change.

use crate::support::*;
use ambidex::Code;
use mightyconsole_server::StartOptions;
use mightyconsole_server::authz::policy::GroupMapping;
use mightyconsole_server::store::GroupRecord;
use security_types::Scope;
use serde_json::{Value, json};

fn admin_id(t: &TestServer) -> String {
    t.server
        .store()
        .account_by_username("admin")
        .unwrap()
        .expect("the default administrator")
        .principal_id()
}

fn pinned(group: &str, role: &str) -> GroupMapping {
    GroupMapping {
        group: group.into(),
        role: role.into(),
        scope: Scope::everywhere(),
    }
}

/// A server whose configuration pins `local:ops` → admin (no group `ops`, as `tests/startup.rs`
/// boots) and `local:pinned` → viewer.
async fn start_pinned() -> TestServer {
    start_configured(None, StartOptions::default(), |c| {
        c.auth.group_roles.push(pinned("local:ops", "admin"));
        c.auth.group_roles.push(pinned("local:pinned", "viewer"));
    })
    .await
}

fn field(err: &ambidex::ErrorPayload) -> Value {
    err.details.clone().unwrap_or(Value::Null)["field"].clone()
}

fn local_group<'a>(list: &'a Value, name: &str) -> &'a Value {
    list["localGroups"]
        .as_array()
        .unwrap()
        .iter()
        .find(|g| g["name"] == name)
        .unwrap_or_else(|| panic!("no local group {name} in {list}"))
}

#[tokio::test]
async fn groups_are_described_renamed_and_deleted_with_their_mappings() {
    let t = start_pinned().await;
    let admin = admin_id(&t);
    let browser = t.browser_as(&admin, &[]).await;
    let mut a = t.tab(&browser).await;
    t.server
        .store()
        .record_oidc_user("human:oidc:sam", "sam", "Sam", None, &["eng".into()], 1)
        .unwrap();

    // Made with a description and members; a description is at most 500 characters.
    a.call(
        1,
        "admin.groups.create",
        json!({ "name": "team", "description": "x".repeat(501) }),
    )
    .await;
    assert_eq!(
        field(&a.error(1, Code::InvalidArgument).await),
        "description"
    );
    a.call(
        2,
        "admin.groups.create",
        json!({ "name": "team", "description": "The team", "members": ["human:oidc:sam"] }),
    )
    .await;
    a.result(2).await;
    a.call(3, "admin.groups.create", json!({ "name": "team" }))
        .await;
    a.error(3, Code::FailedPrecondition).await;
    a.call(4, "admin.groups.list", json!({})).await;
    let list = a.result(4).await;
    let team = local_group(&list, "team");
    assert_eq!(team["description"], "The team");
    assert_eq!(team["members"], json!(["human:oidc:sam"]));
    assert_eq!(team["createdBy"], admin);
    assert!(team["createdMs"].as_u64().unwrap() > 0);
    assert_eq!(team["updatedMs"], team["createdMs"]);
    // The pinned mapping of a group that does not exist is flagged.
    let pinned_ops = list["pinned"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["group"] == "local:ops")
        .unwrap();
    assert_eq!(pinned_ops["missingGroup"], true);
    // The IdP groups seen at sign-ins, with who had them.
    assert_eq!(
        list["idpGroups"],
        json!([{ "name": "eng", "members": ["human:oidc:sam"], "description": null, "createdMs": null, "createdBy": null, "updatedMs": null }])
    );
    let etag = list["etag"].as_u64().unwrap();

    // A mapping of a local group that does not exist is refused.
    a.call(
        5,
        "admin.groups.set",
        json!({ "etag": etag, "mappings": [{ "group": "local:team", "role": "operator" }, { "group": "local:ghost", "role": "viewer" }] }),
    )
    .await;
    assert_eq!(
        field(&a.error(5, Code::InvalidArgument).await),
        "mappings[1].group"
    );
    a.call(
        6,
        "admin.groups.set",
        json!({ "etag": etag, "mappings": [{ "group": "local:team", "role": "operator" }, { "group": "idp:eng", "role": "viewer" }] }),
    )
    .await;
    let set = a.result(6).await;
    assert_eq!(set["etag"], etag + 1);
    assert!(
        set["mappings"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| m.get("missingGroup").is_none())
    );

    // app.me lists the person's groups: local ones, and the IdP's of this session.
    let sam = t.browser_as("human:oidc:sam", &["eng"]).await;
    let mut s = t.tab(&sam).await;
    s.call(1, "app.me", json!({})).await;
    assert_eq!(
        s.result(1).await["groups"],
        json!([{ "group": "idp:eng", "admin": false }, { "group": "local:team", "admin": false }])
    );

    // Renames that would hand a role over silently are refused: into a pinned mapping's name
    // (local:ops → admin, no group ops), into an existing group, from a pinned group.
    a.call(
        7,
        "admin.groups.update",
        json!({ "group": "local:team", "newName": "ops" }),
    )
    .await;
    let err = a.error(7, Code::FailedPrecondition).await;
    assert!(err.message.contains("mapping"), "{}", err.message);
    a.call(8, "admin.groups.create", json!({ "name": "other" }))
        .await;
    a.result(8).await;
    a.call(
        9,
        "admin.groups.update",
        json!({ "group": "local:team", "newName": "other" }),
    )
    .await;
    let err = a.error(9, Code::FailedPrecondition).await;
    assert!(err.message.contains("exists"), "{}", err.message);
    a.call(10, "admin.groups.create", json!({ "name": "pinned" }))
        .await;
    a.result(10).await;
    a.call(
        11,
        "admin.groups.update",
        json!({ "group": "local:pinned", "newName": "unpinned" }),
    )
    .await;
    let err = a.error(11, Code::FailedPrecondition).await;
    assert!(err.message.contains("pinned"), "{}", err.message);
    a.confirmed(12, "admin.groups.delete", json!({ "name": "pinned" }))
        .await;
    a.error(12, Code::FailedPrecondition).await;
    // An IdP group is not renamed; a group that does not exist is not found.
    a.call(
        17,
        "admin.groups.update",
        json!({ "group": "idp:eng", "newName": "dev" }),
    )
    .await;
    assert_eq!(field(&a.error(17, Code::InvalidArgument).await), "newName");
    a.call(
        18,
        "admin.groups.update",
        json!({ "group": "local:nope", "newName": "dev" }),
    )
    .await;
    a.error(18, Code::NotFound).await;

    // A mapping kept from before that names no group stays when it is sent back, is flagged,
    // and keeps that name from a rename.
    let kept = pinned("local:legacy", "viewer");
    let stored = t.server.store().mappings().unwrap();
    let mut mappings = stored.mappings.clone();
    mappings.push(kept.clone());
    t.server
        .store()
        .set_mappings(stored.etag, &mappings)
        .unwrap();
    t.server.policy().update(|p| p.mappings.push(kept.clone()));
    a.call(19, "admin.groups.list", json!({})).await;
    let list = a.result(19).await;
    let rows = list["mappings"].as_array().unwrap().clone();
    assert_eq!(rows[2]["missingGroup"], true, "{list}");
    a.call(
        20,
        "admin.groups.set",
        json!({ "etag": list["etag"], "mappings": rows }),
    )
    .await;
    let set = a.result(20).await;
    a.call(
        21,
        "admin.groups.update",
        json!({ "group": "local:team", "newName": "legacy" }),
    )
    .await;
    let err = a.error(21, Code::FailedPrecondition).await;
    assert!(err.message.contains("mapping"), "{}", err.message);

    // The rename: its mappings follow in one change, and the etag moves.
    a.call(
        22,
        "admin.groups.update",
        json!({ "group": "local:team", "newName": "crew", "description": "The crew" }),
    )
    .await;
    a.result(22).await;
    a.call(23, "admin.groups.list", json!({})).await;
    let list = a.result(23).await;
    assert_eq!(list["etag"], set["etag"].as_u64().unwrap() + 1);
    assert_eq!(list["mappings"][0]["group"], "local:crew");
    let crew = local_group(&list, "crew");
    assert_eq!(crew["description"], "The crew");
    assert_eq!(crew["members"], json!(["human:oidc:sam"]));
    assert!(
        list["localGroups"]
            .as_array()
            .unwrap()
            .iter()
            .all(|g| g["name"] != "team")
    );
    a.call(24, "admin.users.get", json!({ "userId": "human:oidc:sam" }))
        .await;
    let user = a.result(24).await;
    assert!(
        user["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["role"] == "operator" && r["via"] == "group:local:crew"),
        "{user}"
    );
    // A description alone, for a local or an IdP group; an IdP group then has a record.
    a.call(
        25,
        "admin.groups.update",
        json!({ "group": "idp:eng", "description": "Engineering" }),
    )
    .await;
    a.result(25).await;
    a.call(26, "admin.groups.list", json!({})).await;
    let list = a.result(26).await;
    let eng = &list["idpGroups"][0];
    assert_eq!(
        (eng["name"].as_str(), eng["description"].as_str()),
        (Some("eng"), Some("Engineering"))
    );
    assert_eq!(eng["createdBy"], admin);

    // The delete takes the editable mappings with it, and Sam, who loses operator, is signed
    // out.
    let etag = list["etag"].as_u64().unwrap();
    a.confirmed(27, "admin.groups.delete", json!({ "name": "crew" }))
        .await;
    a.result(27).await;
    s.client.expect_goaway().await;
    a.call(32, "admin.groups.list", json!({})).await;
    let list = a.result(32).await;
    assert_eq!(list["etag"], etag + 1);
    assert!(
        list["mappings"]
            .as_array()
            .unwrap()
            .iter()
            .all(|m| m["group"] != "local:crew"),
        "{list}"
    );
    assert!(
        list["localGroups"]
            .as_array()
            .unwrap()
            .iter()
            .all(|g| g["name"] != "crew")
    );
}

#[tokio::test]
async fn the_last_administrator_holds_through_every_group_path() {
    let t = start().await;
    let admin = admin_id(&t);
    let browser = t.browser_as(&admin, &[]).await;
    let mut a = t.tab(&browser).await;
    t.server
        .store()
        .record_oidc_user("human:oidc:bob", "bob", "Bob", None, &[], 1)
        .unwrap();
    // Bob is an administrator through the local group ops; then the default one is disabled.
    a.call(
        1,
        "admin.groups.create",
        json!({ "name": "ops", "members": ["human:oidc:bob"] }),
    )
    .await;
    a.result(1).await;
    a.call(2, "admin.groups.list", json!({})).await;
    let etag = a.result(2).await["etag"].as_u64().unwrap();
    a.call(
        3,
        "admin.groups.set",
        json!({ "etag": etag, "mappings": [{ "group": "local:ops", "role": "admin" }] }),
    )
    .await;
    a.result(3).await;
    let bob = t.browser_as("human:oidc:bob", &[]).await;
    let mut b = t.tab(&bob).await;
    b.call(1, "admin.users.disable", json!({ "userId": admin }))
        .await;
    b.result(1).await;
    a.client.expect_goaway().await;

    // Carl joins ops at creation; Bob can then leave it, and is signed out.
    b.call(
        2,
        "admin.users.create",
        json!({ "username": "carl", "groups": ["ops"] }),
    )
    .await;
    let carl = b.result(2).await["userId"].as_str().unwrap().to_owned();
    b.call(
        3,
        "admin.groups.removeMembers",
        json!({ "name": "ops", "members": ["human:oidc:bob"] }),
    )
    .await;
    // Bob took his own admin away: his session ends with the change.
    b.client.expect_goaway().await;

    // Carl is the last administrator: no group path can take that away.
    let carl_browser = t.browser_as(&carl, &[]).await;
    let mut c = t.tab(&carl_browser).await;
    let last = |err: ambidex::ErrorPayload| {
        assert!(
            err.message.contains("last administrator"),
            "{}",
            err.message
        );
    };
    c.call(
        1,
        "admin.groups.removeMembers",
        json!({ "name": "ops", "members": [carl] }),
    )
    .await;
    last(c.error(1, Code::FailedPrecondition).await);
    c.call(2, "admin.groups.list", json!({})).await;
    let etag = c.result(2).await["etag"].as_u64().unwrap();
    c.call(
        3,
        "admin.groups.set",
        json!({ "etag": etag, "mappings": [] }),
    )
    .await;
    last(c.error(3, Code::FailedPrecondition).await);
    c.confirmed(4, "admin.groups.delete", json!({ "name": "ops" }))
        .await;
    last(c.error(4, Code::FailedPrecondition).await);
    c.confirmed(
        9,
        "admin.users.delete",
        json!({ "userId": carl, "username": "carl" }),
    )
    .await;
    last(c.error(9, Code::FailedPrecondition).await);
    // A rename keeps the mapping, so Carl stays an administrator.
    c.call(
        14,
        "admin.groups.update",
        json!({ "group": "local:ops", "newName": "admins" }),
    )
    .await;
    c.result(14).await;
    c.call(15, "app.me", json!({})).await;
    let me = c.result(15).await;
    assert_eq!(
        me["groups"],
        json!([{ "group": "local:admins", "admin": false }])
    );
    assert!(
        me["roles"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["role"] == "admin" && r["via"] == "group:local:admins"),
        "{me}"
    );
}

#[tokio::test]
async fn at_most_a_thousand_group_records() {
    let t = start().await;
    let browser = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&browser).await;
    // IdP group records count too; 999 of them and one local group fill the store.
    for i in 0..999 {
        t.server
            .store()
            .update_group(&format!("idp:g{i}"), 1, Some(GroupRecord::default()), |r| {
                r.description = Some("d".into())
            })
            .unwrap();
    }
    a.call(1, "admin.groups.create", json!({ "name": "last" }))
        .await;
    a.result(1).await;
    a.call(2, "admin.groups.create", json!({ "name": "one-more" }))
        .await;
    a.error(2, Code::ResourceExhausted).await;
    a.call(
        3,
        "admin.groups.update",
        json!({ "group": "idp:new", "description": "d" }),
    )
    .await;
    a.error(3, Code::ResourceExhausted).await;
    // Nothing was put in force.
    assert!(
        !t.server
            .policy()
            .current()
            .parts()
            .local_groups
            .contains_key("one-more")
    );
    // Changing an existing record is no new one.
    a.call(
        4,
        "admin.groups.update",
        json!({ "group": "idp:g1", "description": "" }),
    )
    .await;
    a.result(4).await;
}

#[tokio::test]
async fn group_changes_are_audited_with_the_group_people_and_mappings_never_a_description() {
    use audit_jsonl::read_records;
    use mightyconsole_server::audit::log_path;
    use security_types::{AuditEntry, Outcome};

    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let browser = t.browser_as(&admin_id(&t), &[]).await;
    let mut a = t.tab(&browser).await;
    for who in ["ann", "ben"] {
        t.server
            .store()
            .record_oidc_user(&format!("human:oidc:{who}"), who, who, None, &[], 1)
            .unwrap();
    }
    const SECRET_TEXT: &str = "a description that stays out of the log";
    a.call(
        1,
        "admin.groups.create",
        json!({ "name": "team", "description": SECRET_TEXT, "members": ["human:oidc:ann"] }),
    )
    .await;
    a.result(1).await;
    a.call(
        2,
        "admin.groups.addMembers",
        json!({ "name": "team", "members": ["human:oidc:ann", "human:oidc:ben"] }),
    )
    .await;
    a.result(2).await;
    a.call(
        3,
        "admin.groups.removeMembers",
        json!({ "name": "team", "members": ["human:oidc:ann"] }),
    )
    .await;
    a.result(3).await;
    a.call(4, "admin.groups.list", json!({})).await;
    let etag = a.result(4).await["etag"].as_u64().unwrap();
    a.call(
        5,
        "admin.groups.set",
        json!({ "etag": etag, "mappings": [{ "group": "local:team", "role": "viewer" }] }),
    )
    .await;
    a.result(5).await;
    a.call(
        6,
        "admin.groups.update",
        json!({ "group": "local:team", "newName": "crew", "description": SECRET_TEXT }),
    )
    .await;
    a.result(6).await;
    a.call(
        7,
        "admin.users.create",
        json!({ "username": "cleo", "groups": ["crew"] }),
    )
    .await;
    a.result(7).await;
    a.confirmed(8, "admin.groups.delete", json!({ "name": "crew" }))
        .await;
    a.result(8).await;
    // A long list names what fits in a value and counts the rest (DOC-27 OQ 15).
    let many: Vec<String> = (0..30)
        .map(|i| format!("human:oidc:person-{i:02}"))
        .collect();
    for id in &many {
        t.server
            .store()
            .record_oidc_user(id, id, id, None, &[], 1)
            .unwrap();
    }
    a.call(
        9,
        "admin.groups.create",
        json!({ "name": "big", "members": many }),
    )
    .await;
    a.result(9).await;
    // A refused change still names its group.
    a.call(
        13,
        "admin.groups.update",
        json!({ "group": "local:nope", "newName": "x" }),
    )
    .await;
    a.error(13, Code::NotFound).await;
    a.disconnect().await;
    crate::support::log_settled(&path).await;
    t.server.shutdown().await.unwrap();

    let records = read_records(&path).unwrap();
    let completed = |action: &str| -> Vec<AuditEntry> {
        records
            .iter()
            .map(|r| r.entry.clone())
            .filter(|e| e.action.name == action && e.outcome != Outcome::Started)
            .collect()
    };
    let detail = |e: &AuditEntry| -> Vec<(String, String)> {
        e.detail
            .as_ref()
            .map(|d| {
                d.iter()
                    .map(|(k, v)| (k.to_owned(), v.to_owned()))
                    .collect()
            })
            .unwrap_or_default()
    };
    let pairs = |fields: &[(&str, &str)]| -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = fields
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        out.sort();
        out
    };
    let only = |action: &str| {
        let entries = completed(action);
        let ok: Vec<&AuditEntry> = entries
            .iter()
            .filter(|e| e.outcome == Outcome::Success)
            .collect();
        assert_eq!(ok.len(), 1, "{action}: {entries:#?}");
        detail(ok[0])
    };
    let created = |group: &str| -> Vec<(String, String)> {
        completed("admin.groups.create")
            .iter()
            .filter(|e| e.outcome == Outcome::Success)
            .map(detail)
            .find(|d| d.iter().any(|(k, v)| k == "group" && v == group))
            .unwrap()
    };
    assert_eq!(
        created("local:team"),
        pairs(&[
            ("group", "local:team"),
            ("members_added", "human:oidc:ann"),
            ("members_added_count", "1"),
            ("tool", "admin")
        ])
    );
    assert_eq!(
        only("admin.groups.addMembers"),
        pairs(&[
            ("group", "local:team"),
            ("members_added", "human:oidc:ben"),
            ("members_added_count", "1"),
            ("tool", "admin")
        ])
    );
    assert_eq!(
        only("admin.groups.removeMembers"),
        pairs(&[
            ("group", "local:team"),
            ("members_removed", "human:oidc:ann"),
            ("members_removed_count", "1"),
            ("tool", "admin")
        ])
    );
    assert_eq!(
        only("admin.groups.set"),
        pairs(&[
            ("group", "local:team"),
            ("groups", "1"),
            ("mappings_added", "local:team → viewer @ everywhere"),
            ("mappings_added_count", "1"),
            ("tool", "admin")
        ])
    );
    let renamed = completed("admin.groups.update");
    let renamed: Vec<&AuditEntry> = renamed
        .iter()
        .filter(|e| e.outcome == Outcome::Success)
        .collect();
    assert_eq!(
        detail(renamed[0]),
        pairs(&[
            ("group", "local:team"),
            ("mappings_added", "local:crew → viewer @ everywhere"),
            ("mappings_added_count", "1"),
            ("mappings_removed", "local:team → viewer @ everywhere"),
            ("mappings_removed_count", "1"),
            ("new_name", "local:crew"),
            ("tool", "admin")
        ])
    );
    assert_eq!(
        only("admin.users.create"),
        pairs(&[("groups", "1"), ("tool", "admin")])
    );
    let deleted = only("admin.groups.delete");
    let value = |key: &str| {
        deleted
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, v)| v.clone())
            .unwrap_or_default()
    };
    assert_eq!(value("group"), "local:crew");
    assert_eq!(
        value("mappings_removed"),
        "local:crew → viewer @ everywhere"
    );
    assert_eq!(value("members_removed_count"), "2");
    assert!(value("members_removed").contains("human:oidc:ben"));
    // The long list: whole ids while they fit, then the total.
    let big = created("local:big");
    let joined = &big.iter().find(|(k, _)| k == "members_added").unwrap().1;
    let named: Vec<&str> = joined.split(", ").collect();
    assert!(named.len() < 30 && joined.len() <= 256, "{joined}");
    assert_eq!(
        named,
        many[..named.len()]
            .iter()
            .map(String::as_str)
            .collect::<Vec<_>>()
    );
    assert!(big.contains(&("members_added_count".to_owned(), "30".to_owned())));
    let refused: Vec<AuditEntry> = completed("admin.groups.update")
        .into_iter()
        .filter(|e| e.outcome != Outcome::Success)
        .collect();
    assert_eq!(
        detail(&refused[0]),
        pairs(&[
            ("group", "local:nope"),
            ("new_name", "local:x"),
            ("tool", "admin")
        ])
    );
    // The admission entries carry the tool only, and no entry holds a description.
    for record in &records {
        if let Some(d) = &record.entry.detail {
            assert!(d.iter().all(|(_, v)| !v.contains(SECRET_TEXT)), "{d:?}");
            if record.entry.outcome == Outcome::Started {
                assert!(d.get("group").is_none(), "{d:?}");
            }
        }
    }
}
