use std::sync::atomic::{AtomicI64, Ordering};

use super::*;
use serde_json::json;

fn login(how: How, auth: ClientAuth, secret: Option<&str>) -> OAuth {
    let settings = json!({ "name": "oauth", "tokenUrl": "https://idp.example/token",
        "clientId": "my app", "scopes": ["read", "write"] });
    OAuth {
        settings: OAuth2 {
            client_auth: auth,
            ..serde_json::from_value(settings).unwrap()
        },
        how,
        client_secret: secret.map(str::to_owned),
    }
}

fn password() -> How {
    How::Password {
        username: "ann".into(),
        password: "pw".into(),
    }
}

fn pairs(form: &[(String, String)]) -> Vec<(&str, &str)> {
    form.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect()
}

#[test]
fn each_grant_has_its_form_and_the_client_its_place() {
    let (form, basic) =
        login(How::ClientCredentials, ClientAuth::Basic, Some("s&cret")).form(&Grant::Login);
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
    let (form, basic) = login(password(), ClientAuth::Body, Some("s")).form(&Grant::Login);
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
    let (form, basic) =
        login(password(), ClientAuth::Basic, None).form(&Grant::Refresh("r1".into()));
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
        false,
    )
    .unwrap();
    assert_eq!(
        ok,
        Answer {
            access: "t".into(),
            refresh: Some("r".into()),
            expires_at_ms: 61_000,
            scope: None,
        }
    );
    // No expires_in: the JWT's exp, else 15 minutes.
    let claims = URL_SAFE_NO_PAD.encode(br#"{"exp":100}"#);
    let jwt = format!("h.{claims}.s");
    let at = read(200, &body(json!({ "access_token": jwt })), 0, &[], false).unwrap();
    assert_eq!(at.expires_at_ms, 100_000);
    let at = read(
        200,
        &body(json!({ "access_token": "opaque" })),
        0,
        &[],
        false,
    )
    .unwrap();
    assert_eq!(at.expires_at_ms, DEFAULT_LIFETIME_MS);

    let refused = |status, b: &[u8]| read(status, b, 0, &["ann".into()], false).err().unwrap();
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
            other => panic!("{other:?}"),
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
            scope: None,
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
        tokens.get(("dev", "oauth"), fingerprint, now, again, false, |g| {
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
            .get(("dev", "oauth"), "f", now, false, false, |g| {
                idp.fetch(g, 0)
            })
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
        tokens.get(("dev", "oauth"), "f", || 0, false, false, slow),
        tokens.get(("dev", "oauth"), "f", || 0, false, false, slow)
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
        tokens.get(("dev", "pw"), "f", now, false, false, failing),
        tokens.get(("dev", "pw"), "f", now, false, false, failing)
    );
    assert!(a.is_err() && b.is_err());
    assert_eq!(*grants.lock().unwrap(), 1);
    // A send made afterwards on purpose tries again.
    clock.store(6, Ordering::SeqCst);
    assert!(
        tokens
            .get(("dev", "pw"), "f", now, false, false, failing)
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
        false,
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
        &["hunter2-secret".into()],
        false,
    )
    .err()
    .unwrap();
    assert!(!e.message.contains("hunter"), "{}", e.message);
    assert!(e.message.contains("•••"), "{}", e.message);
}

#[test]
fn a_sign_in_asks_with_pkce_and_what_the_scheme_adds() {
    let mut oauth = login(How::Browser, ClientAuth::Basic, None);
    oauth.settings.audience = Some("https://api.example".into());
    oauth.settings.resource = Some("urn:r".into());
    oauth.settings.extra = serde_json::from_value(json!([
        { "in": "signIn", "name": "prompt", "value": "login" },
        { "in": "token", "name": "t", "value": "1" },
        { "in": "refresh", "name": "r", "value": "2" }]))
    .unwrap();
    let page = url::Url::parse("https://idp.example/authorize?tenant=a").unwrap();
    // The verifier and challenge of RFC 7636, appendix B.
    let verifier = ["dBjftJeZ4CVP-mB92K27", "uhbUJU1p1r_wW1gFWFOEjXk"].concat();
    let url = oauth.sign_in_url(
        &page,
        "https://mc.example/auth/api/callback",
        "st",
        &verifier,
    );
    let sent: Vec<(String, String)> = url.query_pairs().into_owned().collect();
    assert_eq!(
        pairs(&sent),
        [
            ("tenant", "a"),
            ("response_type", "code"),
            ("client_id", "my app"),
            ("redirect_uri", "https://mc.example/auth/api/callback"),
            ("state", "st"),
            (
                "code_challenge",
                "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
            ),
            ("code_challenge_method", "S256"),
            ("scope", "read write"),
            ("audience", "https://api.example"),
            ("resource", "urn:r"),
            ("prompt", "login"),
        ]
    );
    let (form, _) = oauth.form(&Grant::Code {
        code: "c0de".into(),
        verifier: "v".into(),
        redirect_uri: "https://mc.example/auth/api/callback".into(),
    });
    assert_eq!(
        pairs(&form),
        [
            ("grant_type", "authorization_code"),
            ("code", "c0de"),
            ("redirect_uri", "https://mc.example/auth/api/callback"),
            ("code_verifier", "v"),
            ("resource", "urn:r"),
            ("t", "1"),
            ("client_id", "my app"),
        ]
    );
    let (form, _) = oauth.form(&Grant::Refresh("r1".into()));
    assert_eq!(
        pairs(&form),
        [
            ("grant_type", "refresh_token"),
            ("refresh_token", "r1"),
            ("resource", "urn:r"),
            ("r", "2"),
            ("client_id", "my app"),
        ]
    );
}

#[test]
fn an_id_token_is_read_when_the_scheme_sends_that_one() {
    let claims = URL_SAFE_NO_PAD.encode(br#"{"exp":100}"#);
    let id = format!("h.{claims}.s");
    let answer = body(json!({ "access_token": "a", "id_token": id, "expires_in": 9 }));
    let got = read(200, &answer, 0, &[], true).unwrap();
    // Its own end, not the access token's.
    assert_eq!((got.access, got.expires_at_ms), (id, 100_000));
    let none = read(200, &body(json!({ "access_token": "a" })), 0, &[], true);
    assert_eq!(none.unwrap_err().code, "no id_token");
}

#[tokio::test]
async fn a_token_a_person_signed_in_for_is_refreshed_but_never_asked_for() {
    let tokens = Tokens::default();
    let clock = AtomicI64::new(0);
    let now = || clock.load(Ordering::SeqCst);
    let given = |refresh: Option<&str>| Answer {
        access: "mine".into(),
        refresh: refresh.map(str::to_owned),
        expires_at_ms: 60_000,
        scope: Some("read".into()),
    };
    // What the provider answers to a refresh: a code of failure, or a token.
    let answers = Mutex::new(vec![UNREACHABLE, "status 503", "ok", "invalid_grant"]);
    let fetch = |grant: Grant| {
        let next = match grant {
            Grant::Refresh(_) => answers.lock().unwrap().remove(0),
            other => panic!("{other:?}: nobody signs in for the person"),
        };
        async move {
            match next {
                "ok" => Ok(Answer {
                    access: "second".into(),
                    refresh: None,
                    expires_at_ms: 120_000,
                    scope: None,
                }),
                code => Err(Failed {
                    message: "no".into(),
                    code: code.into(),
                }),
            }
        }
    };
    let get = |fingerprint: &'static str, again| {
        tokens.get(("dev", "o"), fingerprint, now, again, true, fetch)
    };
    assert_eq!(get("f", false).await.unwrap_err().code, SIGN_IN);
    clock.store(1, Ordering::SeqCst);
    tokens.put("dev", "o", "f", 1, given(Some("r")));
    assert_eq!(get("f", false).await.unwrap().access, "mine");
    let state = tokens.state("dev", "o", "f").unwrap();
    assert!(state.refreshes && state.usable(59_000));
    assert_eq!(state.scope.as_deref(), Some("read"));
    // The provider is away: the refresh token stays for the next send.
    clock.store(50_000, Ordering::SeqCst);
    assert_eq!(get("f", false).await.unwrap_err().code, UNREACHABLE);
    clock.store(50_001, Ordering::SeqCst);
    assert_eq!(get("f", false).await.unwrap_err().code, "status 503");
    clock.store(50_002, Ordering::SeqCst);
    assert_eq!(get("f", false).await.unwrap().access, "second");
    // Refused: the person signs in again.
    clock.store(110_000, Ordering::SeqCst);
    assert_eq!(get("f", false).await.unwrap_err().code, SIGN_IN);
    assert_eq!(tokens.state("dev", "o", "f"), None);

    // The API refused a token that has no refresh: it stays, for other endpoints.
    tokens.put("dev", "o", "f", 110_000, given(None));
    clock.store(110_001, Ordering::SeqCst);
    assert_eq!(get("f", true).await.unwrap_err().code, SIGN_IN);
    let state = tokens.state("dev", "o", "f").unwrap();
    assert!(!state.usable(110_001), "ended");
    // Other settings or secrets: not this token.
    assert_eq!(tokens.state("dev", "o", "g"), None);
    assert_eq!(get("g", false).await.unwrap_err().code, SIGN_IN);
    tokens.put("dev", "o", "f", 0, given(None));
    assert!(tokens.clear("dev", "o"));
    assert!(!tokens.clear("dev", "o"));
}

#[tokio::test]
async fn what_a_person_does_does_not_wait_for_a_login_and_stands() {
    let tokens = Tokens::default();
    let (begun, finish) = (tokio::sync::Notify::new(), tokio::sync::Notify::new());
    let slow = |_: Grant| async {
        begun.notify_one();
        finish.notified().await;
        Ok(Answer {
            access: "late".into(),
            refresh: None,
            expires_at_ms: i64::MAX,
            scope: None,
        })
    };
    let sent = tokens.get(("dev", "o"), "f", || 0, false, false, slow);
    let person = async {
        begun.notified().await;
        assert_eq!(tokens.state("dev", "o", "f"), None);
        tokens.clear("dev", "o");
        finish.notify_one();
    };
    let (sent, ()) = tokio::join!(sent, person);
    assert_eq!(sent.unwrap().access, "late");
    assert_eq!(tokens.state("dev", "o", "f"), None, "cleared meanwhile");
}

#[test]
fn a_lifetime_out_of_range_has_ended() {
    let claims = URL_SAFE_NO_PAD.encode(br#"{"exp":-9223372036854775}"#);
    let answer = body(json!({ "access_token": format!("h.{claims}.s") }));
    let got = read(200, &answer, 1_800_000_000_000, &[], false).unwrap();
    let state = TokenState {
        fetched_at_ms: 0,
        expires_at_ms: got.expires_at_ms,
        refreshes: false,
        scope: None,
        claims: None,
    };
    assert!(!state.usable(1_800_000_000_000));
    // A secret across the cut of `error` does not show in part.
    let error = format!("{}{}", "e".repeat(60), "hunter2-secret");
    let secrets = ["hunter2-secret".to_owned()];
    let failed = read(400, &body(json!({ "error": error })), 0, &secrets, false);
    let message = failed.unwrap_err().message;
    assert!(!message.contains("hunt"), "{message}");
}
