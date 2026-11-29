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

    // null, or leaving the field out, clears it.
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
    assert_eq!(locale_of(&mut tab, 15).await, Value::Null);
    tab.disconnect().await;
    other.disconnect().await;

    // Audited as an ordinary Write of app.self, with no target and without the value: the
    // entries hold the input's digest only.
    events_flushed().await;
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

/// Gives the event writer a moment to hand its queue to the sink.
async fn events_flushed() {
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
}
