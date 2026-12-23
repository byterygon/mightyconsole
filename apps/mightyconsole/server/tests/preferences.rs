//! A person's own language on the server (DOC-26 §3.6.1, TSK-171 batch 0): `app.preferences.set`
//! and `app.me`'s `locale` for a built-in account and an OIDC user, only `en`, `vi` or null, one
//! person's call never touching another's row, refused while the password must change, and
//! audited as an ordinary Write without the value. The row going with a deleted account is the
//! store's test (`store::tests::deleting_an_account_removes_its_preferences`).

use std::sync::Arc;

use crate::support::*;
use ambidex::Code;
use mightyconsole_server::StartOptions;
use security_types::{MemoryAuditLog, Outcome, Risk};
use serde_json::{Value, json};

async fn locale_of(tab: &mut Tab, id: u32) -> Value {
    tab.call(id, "app.me", json!({})).await;
    tab.result(id).await["locale"].clone()
}

/// A tab on a session cookie.
async fn tab_for(t: &TestServer, cookie: &str) -> Tab {
    let page = t.http("/", HOST, Some(cookie)).await;
    let browser = Browser {
        cookie: cookie.to_owned(),
        csrf: page.csrf(),
    };
    t.tab(&browser).await
}

#[tokio::test]
async fn a_built_in_account_keeps_its_language_and_only_en_vi_or_null_are_taken() {
    let log = Arc::new(MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    let (answer, cookie) = t
        .post_auth(
            "/auth/signup",
            &json!({ "username": "linh", "password": "correct horse battery staple" }),
        )
        .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    let mut tab = tab_for(&t, &cookie.expect("a session cookie")).await;

    // Nothing set: the UI follows the browser.
    assert_eq!(locale_of(&mut tab, 1).await, Value::Null);
    tab.call(2, "app.preferences.set", json!({ "locale": "vi" }))
        .await;
    tab.result(2).await;
    assert_eq!(locale_of(&mut tab, 3).await, "vi");
    // A new session of the same account reads it too: it is the account's, not the session's.
    let (_, again) = t
        .post_auth(
            "/auth/password",
            &json!({ "username": "linh", "password": "correct horse battery staple" }),
        )
        .await;
    let mut other = tab_for(&t, &again.expect("a second session")).await;
    assert_eq!(locale_of(&mut other, 1).await, "vi");

    // Only en, vi or null: anything else is refused on the field, and the value stays.
    for (id, bad) in [
        (4, json!("fr")),
        (5, json!("EN")),
        (6, json!("")),
        (7, json!("vi-VN")),
    ] {
        tab.call(id, "app.preferences.set", json!({ "locale": bad }))
            .await;
        let err = tab.error(id, Code::InvalidArgument).await;
        assert_eq!(err.details.unwrap()["field"], "locale", "{bad}");
    }
    assert_eq!(locale_of(&mut tab, 8).await, "vi");

    // null clears it; leaving the field out keeps it (DOC-27 OQ 14: each field changes only
    // when it is sent, so saving the folders never touches the language).
    tab.call(9, "app.preferences.set", json!({ "locale": "en" }))
        .await;
    tab.result(9).await;
    assert_eq!(locale_of(&mut tab, 10).await, "en");
    tab.call(11, "app.preferences.set", json!({ "locale": null }))
        .await;
    tab.result(11).await;
    assert_eq!(locale_of(&mut tab, 12).await, Value::Null);
    tab.call(13, "app.preferences.set", json!({ "locale": "vi" }))
        .await;
    tab.result(13).await;
    tab.call(14, "app.preferences.set", json!({})).await;
    tab.result(14).await;
    assert_eq!(locale_of(&mut tab, 15).await, "vi");
    tab.call(16, "app.preferences.set", json!({ "locale": null }))
        .await;
    tab.result(16).await;
    assert_eq!(locale_of(&mut tab, 17).await, Value::Null);
    tab.disconnect().await;
    other.disconnect().await;

    // Audited as an ordinary Write of app.self, with no target and without the value: the
    // entries hold the input's digest only.
    crate::support::completions_written(|| Some(log.entries())).await;
    let entries: Vec<_> = log
        .entries()
        .into_iter()
        .filter(|e| e.action.name == "app.preferences.set")
        .collect();
    assert!(
        entries.iter().any(|e| e.outcome == Outcome::Started),
        "an admission entry"
    );
    assert!(
        entries.iter().any(|e| e.outcome == Outcome::Success),
        "a completion entry"
    );
    assert!(
        entries
            .iter()
            .any(|e| matches!(&e.outcome, Outcome::Error { code } if code == "InvalidArgument")),
        "a refused value is recorded as refused"
    );
    for e in &entries {
        assert_eq!(e.action.perm.as_str(), "app.self");
        assert_eq!(e.risk, Risk::Write);
        assert!(e.target.is_none());
        let text = serde_json::to_string(e).unwrap();
        for value in ["\"vi\"", "\"en\"", "\"fr\"", "vi-VN", "\"locale\""] {
            assert!(!text.contains(value), "{value} is not in the log: {text}");
        }
    }
}

#[tokio::test]
async fn an_oidc_user_keeps_their_own_language_and_never_another_persons() {
    let t = start().await;
    let mia = t.browser_as("human:oidc:mia", &["team-a"]).await;
    let mut m = t.tab(&mia).await;
    let bob = t.browser_as("human:oidc:bob", &["team-a"]).await;
    let mut b = t.tab(&bob).await;

    m.call(1, "app.preferences.set", json!({ "locale": "vi" }))
        .await;
    m.result(1).await;
    assert_eq!(locale_of(&mut m, 2).await, "vi");
    // Bob's row is untouched, and his own choice leaves Mia's alone.
    assert_eq!(locale_of(&mut b, 1).await, Value::Null);
    b.call(2, "app.preferences.set", json!({ "locale": "en" }))
        .await;
    b.result(2).await;
    assert_eq!(locale_of(&mut b, 3).await, "en");
    assert_eq!(locale_of(&mut m, 3).await, "vi");
    // No input names a user: whatever the input carries, the call writes the caller's own row.
    b.call(
        4,
        "app.preferences.set",
        json!({ "locale": null, "user": "human:oidc:mia", "userId": "human:oidc:mia" }),
    )
    .await;
    let _ = b.frame(4).await;
    assert_eq!(locale_of(&mut m, 4).await, "vi");
    assert_eq!(
        t.server
            .store()
            .preferences("human:oidc:mia")
            .unwrap()
            .unwrap()
            .locale
            .as_deref(),
        Some("vi")
    );
}

/// A person's sidebar folders (DOC-27 OQ 1, OQ 14): kept per person on the server, read back by
/// `app.me`, changed apart from the language, checked at the boundary (count, size, names,
/// sections, a profile filed once), and never another person's.
#[tokio::test]
async fn folders_are_each_persons_own_and_checked_at_the_boundary() {
    let log = Arc::new(MemoryAuditLog::new());
    let t = start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn security_types::AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    let mia = t.browser_as("human:oidc:mia", &[]).await;
    let mut m = t.tab(&mia).await;
    let bob = t.browser_as("human:oidc:bob", &[]).await;
    let mut b = t.tab(&bob).await;

    // None yet: the field is left out.
    m.call(1, "app.me", json!({})).await;
    assert_eq!(m.result(1).await.get("folders"), None);

    m.call(2, "app.preferences.set", json!({ "locale": "vi" }))
        .await;
    m.result(2).await;
    let folders = json!([
        { "name": "  On call ", "tool": "nats", "section": "workspace:01JPAY", "profiles": ["01P1", "01P2"] },
        { "name": "Experiments", "tool": "nats", "section": "personal", "profiles": [] },
        { "name": "On call", "tool": "docker", "section": "workspace:01JPAY", "profiles": [] },
    ]);
    m.call(3, "app.preferences.set", json!({ "folders": folders }))
        .await;
    m.result(3).await;
    m.call(4, "app.me", json!({})).await;
    let me = m.result(4).await;
    // Names are trimmed; the language set before stays.
    assert_eq!(me["folders"][0]["name"], "On call");
    assert_eq!(me["folders"][0]["profiles"], json!(["01P1", "01P2"]));
    assert_eq!(me["folders"].as_array().unwrap().len(), 3);
    assert_eq!(me["locale"], "vi");
    // The language alone leaves the folders alone.
    m.call(5, "app.preferences.set", json!({ "locale": null }))
        .await;
    m.result(5).await;
    m.call(6, "app.me", json!({})).await;
    assert_eq!(m.result(6).await["folders"].as_array().unwrap().len(), 3);
    // Bob has none, and his own call never reaches Mia's.
    b.call(1, "app.me", json!({})).await;
    assert_eq!(b.result(1).await.get("folders"), None);
    b.call(
        2,
        "app.preferences.set",
        json!({ "folders": [], "user": "human:oidc:mia" }),
    )
    .await;
    let _ = b.frame(2).await;
    m.call(7, "app.me", json!({})).await;
    assert_eq!(m.result(7).await["folders"].as_array().unwrap().len(), 3);

    // Refused at the boundary, on the field, leaving what was kept.
    let folder = |name: &str, section: &str, profiles: Value| json!({ "name": name, "tool": "nats", "section": section, "profiles": profiles });
    let too_many: Vec<Value> = (0..201)
        .map(|i| folder(&format!("f{i}"), "personal", json!([])))
        .collect();
    let too_big: Vec<Value> = (0..20)
        .map(|i| {
            let ids: Vec<String> = (0..60).map(|j| format!("{i:02}{j:062}")).collect();
            folder(&format!("f{i}"), "personal", json!(ids))
        })
        .collect();
    let bad = [
        json!(too_many),
        json!(too_big),
        json!([folder("", "personal", json!([]))]),
        json!([folder(&"x".repeat(65), "personal", json!([]))]),
        json!([folder("a\u{7}b", "personal", json!([]))]),
        json!([folder("a", "team", json!([]))]),
        json!([folder("a", "workspace:", json!([]))]),
        json!([folder("a", "workspace:../x", json!([]))]),
        json!([folder("a", "personal", json!(["not an id"]))]),
        json!([
            folder("A", "personal", json!([])),
            folder("a", "personal", json!([]))
        ]),
        json!([
            folder("a", "personal", json!(["01P"])),
            folder("b", "shared", json!(["01P"]))
        ]),
        json!([{ "name": "a", "tool": "NATS!", "section": "personal", "profiles": [] }]),
    ];
    for (i, folders) in bad.into_iter().enumerate() {
        let id = 10 + i as u32;
        m.call(id, "app.preferences.set", json!({ "folders": folders }))
            .await;
        let err = m.error(id, Code::InvalidArgument).await;
        assert_eq!(err.details.unwrap()["field"], "folders", "case {i}");
    }
    m.call(40, "app.me", json!({})).await;
    assert_eq!(m.result(40).await["folders"].as_array().unwrap().len(), 3);

    // `[]` removes them, and the folder names never reach the audit log.
    m.call(41, "app.preferences.set", json!({ "folders": [] }))
        .await;
    m.result(41).await;
    m.call(42, "app.me", json!({})).await;
    assert_eq!(m.result(42).await.get("folders"), None);
    assert_eq!(
        t.server.store().preferences("human:oidc:mia").unwrap(),
        None
    );
    m.disconnect().await;
    b.disconnect().await;
    crate::support::completions_written(|| Some(log.entries())).await;
    for e in log
        .entries()
        .into_iter()
        .filter(|e| e.action.name == "app.preferences.set")
    {
        let text = serde_json::to_string(&e).unwrap();
        for value in ["On call", "Experiments", "01P1", "01JPAY"] {
            assert!(!text.contains(value), "{value} is not in the log: {text}");
        }
    }
}

/// DOC-33 §7, §8: the person's BI tool links, kept as sent; only http and https links whose
/// values cannot choose the server or carry a password are taken.
#[tokio::test]
async fn bi_tool_links_are_checked_and_kept() {
    let t = start().await;
    let mia = t.browser_as("human:oidc:mia", &[]).await;
    let mut tab = t.tab(&mia).await;
    let good = json!([
        { "name": "Superset", "url": "https://bi.corp.example/sqllab/?sql={sql}" },
        { "name": "Meta", "url": "http://10.0.0.7:3000/search?q={schema}.{table}&db={database}" },
    ]);
    tab.call(1, "app.preferences.set", json!({ "biTools": good }))
        .await;
    tab.result(1).await;
    tab.call(2, "app.me", json!({})).await;
    assert_eq!(tab.result(2).await["biTools"], good);
    for (i, url) in [
        "javascript:alert(1)",
        "file:///etc/passwd",
        "ftp://bi.example/?q={sql}",
        "//bi.example/?q={sql}",
        "https://user:pw@bi.example/",
        "https://{database}.example/",
        "https://bi.example{sql}",
        "https://bi.example\\@evil.example/",
        "https://bi.example/?q={password}",
        "https://bi.example/?q={sql",
    ]
    .iter()
    .enumerate()
    {
        let id = 10 + u32::try_from(i).unwrap();
        let input = json!({ "biTools": [{ "name": "x", "url": url }] });
        tab.call(id, "app.preferences.set", input).await;
        tab.error(id, Code::InvalidArgument).await;
    }
    tab.call(30, "app.preferences.set", json!({ "biTools": [] }))
        .await;
    tab.result(30).await;
    tab.call(31, "app.me", json!({})).await;
    assert_eq!(tab.result(31).await.get("biTools"), None);
}

/// A session that must change its password first may not set a language (it is not in
/// `WHILE_CHANGING_PASSWORD`).
#[tokio::test]
async fn refused_while_the_password_must_change() {
    let t = start().await;
    let (answer, cookie) = t
        .post_auth(
            "/auth/password",
            &json!({ "username": "admin", "password": t.admin_password() }),
        )
        .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    let mut tab = tab_for(&t, &cookie.unwrap()).await;
    tab.call(1, "app.me", json!({})).await;
    let me = tab.result(1).await;
    assert_eq!(me["mustChangePassword"], true);
    assert_eq!(me["locale"], Value::Null);
    tab.call(2, "app.preferences.set", json!({ "locale": "vi" }))
        .await;
    tab.error(2, Code::PermissionDenied).await;
}
