use std::sync::atomic::{AtomicI64, Ordering};

use super::*;
use serde_json::json;

fn login(password: bool, auth: ClientAuth, secret: Option<&str>) -> Login {
    Login {
        settings: OAuth2 {
            name: "oauth".into(),
            token_url: "https://idp.example/token".into(),
            client_id: "my app".into(),
            scopes: vec!["read".into(), "write".into()],
            client_auth: auth,
        },
        password: password.then(|| ("ann".to_owned(), "pw".to_owned())),
        client_secret: secret.map(str::to_owned),
        fingerprint: "f1".into(),
    }
}

fn pairs(form: &[(String, String)]) -> Vec<(&str, &str)> {
    form.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect()
}

#[test]
fn each_grant_has_its_form_and_the_client_its_place() {
    let (form, basic) = login(false, ClientAuth::Basic, Some("s&cret")).form(&Grant::Login);
    assert_eq!(
        pairs(&form),
        [
            ("grant_type", "client_credentials"),
            ("scope", "read write")
        ]
    );
    // RFC 6749 §2.3.1: `my app` and `s&cret` form-encoded before base64.
    assert_eq!(
        basic.as_deref(),
        Some(format!("Basic {}", BASE64.encode("my+app:s%26cret")).as_str())
    );
    let (form, basic) = login(true, ClientAuth::Body, Some("s")).form(&Grant::Login);
    assert_eq!(
        pairs(&form),
        [
            ("grant_type", "password"),
            ("username", "ann"),
            ("password", "pw"),
            ("scope", "read write"),
            ("client_id", "my app"),
            ("client_secret", "s"),
        ]
    );
    assert_eq!(basic, None);
    let (form, basic) = login(true, ClientAuth::Basic, None).form(&Grant::Refresh("r1".into()));
    assert_eq!(
        pairs(&form),
        [
            ("grant_type", "refresh_token"),
            ("refresh_token", "r1"),
            ("client_id", "my app")
        ]
    );
    assert_eq!(basic, None);
}

fn body(v: Value) -> Vec<u8> {
    serde_json::to_vec(&v).unwrap()
}

#[test]
fn answers_are_read_and_refused_as_rfc_6749_says() {
    let ok = read(
        200,
        &body(json!({ "access_token": "t", "token_type": "bearer", "expires_in": "60", "refresh_token": "r" })),
        1_000,
        &[],
    )
    .unwrap();
    assert_eq!(
        ok,
        Answer {
            access: "t".into(),
            refresh: Some("r".into()),
            expires_at_ms: 61_000
        }
    );
    // No expires_in: the JWT's exp, else 15 minutes.
    let claims = URL_SAFE_NO_PAD.encode(br#"{"exp":100}"#);
    let jwt = format!("h.{claims}.s");
    let at = read(200, &body(json!({ "access_token": jwt })), 0, &[]).unwrap();
    assert_eq!(at.expires_at_ms, 100_000);
    let at = read(200, &body(json!({ "access_token": "opaque" })), 0, &[]).unwrap();
    assert_eq!(at.expires_at_ms, DEFAULT_LIFETIME_MS);

    let refused = |status, b: &[u8]| read(status, b, 0, &["ann"]).err().unwrap();
    assert_eq!(refused(302, b"").code, "redirect");
    assert_eq!(refused(200, b"<html>").code, "not json");
    assert_eq!(
        refused(200, &body(json!({ "token_type": "bearer" }))).code,
        "no access_token"
    );
    assert_eq!(
        refused(
            200,
            &body(json!({ "access_token": "t", "token_type": "mac" }))
        )
        .code,
        "token_type"
    );
    let e = refused(
        400,
        &body(json!({ "error": "invalid_grant", "error_description": "wrong password for ann" })),
    );
    assert_eq!(e.code, "invalid_grant");
    assert_eq!(
        e.message,
        "the token endpoint answered 400: invalid_grant (wrong password for •••)"
    );
    assert_eq!(refused(500, b"oops").code, "status 500");
}

/// A stand-in endpoint: counts the grants and gives tokens `t1`, `t2`… that live `life` ms.
struct Endpoint {
    grants: Mutex<Vec<String>>,
    life: i64,
    refresh_fails: bool,
}

impl Endpoint {
    async fn fetch(&self, grant: Grant, now: i64) -> Result<Answer, Failed> {
        let mut grants = self.grants.lock().unwrap();
        grants.push(match &grant {
            Grant::Login => "login".into(),
            Grant::Refresh(r) => format!("refresh {r}"),
        });
        if self.refresh_fails && matches!(grant, Grant::Refresh(_)) {
            return Err(Failed {
                message: "no".into(),
                code: "invalid_grant".into(),
            });
        }
        let n = grants.len();
        Ok(Answer {
            access: format!("t{n}"),
            refresh: Some(format!("r{n}")),
            expires_at_ms: now + self.life,
        })
    }
}

#[tokio::test]
async fn a_token_is_kept_refreshed_and_asked_again_after_a_401() {
    let clock = AtomicI64::new(0);
    let now = || clock.load(Ordering::SeqCst);
    let idp = Endpoint {
        grants: Mutex::default(),
        life: 60_000,
        refresh_fails: false,
    };
    let tokens = Tokens::default();
    let get = |fingerprint: &'static str, again| {
        tokens.get("dev", "oauth", fingerprint, now, again, |g| {
            idp.fetch(g, clock.load(Ordering::SeqCst))
        })
    };
    assert_eq!(get("f", false).await.unwrap().access, "t1");
    clock.store(20_000, Ordering::SeqCst);
    let kept = get("f", false).await.unwrap();
    assert_eq!((kept.access.as_str(), kept.fetched_at_ms), ("t1", 0));
    // Within 30 s of its end: refreshed.
    clock.store(31_000, Ordering::SeqCst);
    assert_eq!(get("f", false).await.unwrap().access, "t2");
    // The API said 401: a login, not a refresh.
    assert_eq!(get("f", true).await.unwrap().access, "t3");
    // Other settings, base URL or secrets: a login.
    assert_eq!(get("g", false).await.unwrap().access, "t4");
    assert_eq!(
        *idp.grants.lock().unwrap(),
        ["login", "refresh r1", "login", "login"]
    );
}

#[tokio::test]
async fn a_failed_refresh_falls_back_to_one_login() {
    let clock = AtomicI64::new(0);
    let idp = Endpoint {
        grants: Mutex::default(),
        life: 10_000,
        refresh_fails: true,
    };
    let tokens = Tokens::default();
    let now = || clock.load(Ordering::SeqCst);
    for _ in 0..2 {
        tokens
            .get("dev", "oauth", "f", now, false, |g| idp.fetch(g, 0))
            .await
            .unwrap();
    }
    assert_eq!(
        *idp.grants.lock().unwrap(),
        ["login", "refresh r1", "login"]
    );
}

#[tokio::test]
async fn sends_at_once_wait_for_one_login() {
    let idp = Endpoint {
        grants: Mutex::default(),
        life: 60_000,
        refresh_fails: false,
    };
    let tokens = Tokens::default();
    let slow = |g: Grant| async {
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        idp.fetch(g, 0).await
    };
    let (a, b) = tokio::join!(
        tokens.get("dev", "oauth", "f", || 0, false, slow),
        tokens.get("dev", "oauth", "f", || 0, false, slow)
    );
    assert_eq!(
        (a.unwrap().access, b.unwrap().access),
        ("t1".into(), "t1".into())
    );
    assert_eq!(idp.grants.lock().unwrap().len(), 1);
}

#[tokio::test]
async fn sends_at_once_make_one_failed_login_not_one_each() {
    let grants = Mutex::new(0);
    let tokens = Tokens::default();
    let failing = |_: Grant| async {
        *grants.lock().unwrap() += 1;
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        Err::<Answer, _>(Failed {
            message: "wrong password".into(),
            code: "invalid_grant".into(),
        })
    };
    let clock = AtomicI64::new(5);
    let now = || clock.load(Ordering::SeqCst);
    let (a, b) = tokio::join!(
        tokens.get("dev", "pw", "f", now, false, failing),
        tokens.get("dev", "pw", "f", now, false, failing)
    );
    assert!(a.is_err() && b.is_err());
    assert_eq!(*grants.lock().unwrap(), 1);
    // A send made afterwards on purpose tries again.
    clock.store(6, Ordering::SeqCst);
    assert!(
        tokens
            .get("dev", "pw", "f", now, false, failing)
            .await
            .is_err()
    );
    assert_eq!(*grants.lock().unwrap(), 2);
}

#[test]
fn the_audit_code_is_rfc_6749s_and_a_secret_is_masked_before_the_cut() {
    let e = read(
        400,
        &body(json!({ "error": "ann-is-locked", "error_description": "x" })),
        0,
        &[],
    )
    .err()
    .unwrap();
    assert_eq!(e.code, "status 400");
    // The secret straddles character 200 of the description.
    let description = format!("{}{}", "d".repeat(195), "hunter2-secret");
    let e = read(
        400,
        &body(json!({ "error": "invalid_grant", "error_description": description })),
        0,
        &["hunter2-secret"],
    )
    .err()
    .unwrap();
    assert!(!e.message.contains("hunter"), "{}", e.message);
    assert!(e.message.contains("•••"), "{}", e.message);
}
