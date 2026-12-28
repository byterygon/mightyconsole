use super::*;
use serde_json::json;

const HOUR: i64 = 3_600_000;

fn waiting(user: &str, ends_ms: i64) -> Waiting {
    Waiting {
        user: user.into(),
        session: "s1".into(),
        conn_id: "c1".into(),
        profile_id: "p1".into(),
        environment: "dev".into(),
        scheme: "oauth".into(),
        provider: "https://idp.example".into(),
        target: security_types::TargetRef::new("api", "p1"),
        fingerprint: "f".into(),
        ends_ms,
        what: What::Browser {
            page: Url::parse("https://idp.example/authorize?state=st").unwrap(),
            state: "st".into(),
            verifier: "v".into(),
            issuer: None,
        },
        moves: Mutex::default(),
        moved: Notify::new(),
        cancelled: CancellationToken::new(),
        turn: tokio::sync::Mutex::default(),
        watched: AtomicBool::new(false),
    }
}

fn sign_ins() -> SignIns {
    SignIns::new("https://mc.example", "/mc", "__Host-mc_api_sign_in")
}

fn back(state: &str) -> Back {
    Back {
        code: Some("c0de".into()),
        state: Some(state.into()),
        iss: None,
        error: None,
    }
}

/// The headers of a browser that has the cookie of `set`.
fn with(set: &HeaderValue) -> HeaderMap {
    let pair = set.to_str().unwrap().split(';').next().unwrap();
    HeaderMap::from_iter([(header::COOKIE, HeaderValue::from_str(pair).unwrap())])
}

#[test]
fn a_page_opens_once_and_only_for_the_session_that_asked() {
    let all = sign_ins();
    let id = all.add(waiting("ann", HOUR), 0).unwrap();
    assert!(all.open(&id, "bob", "s1", 1).is_none());
    assert!(all.open(&id, "ann", "s2", 1).is_none());
    let (page, cookie) = all.open(&id, "ann", "s1", 1).unwrap();
    assert_eq!(page.as_str(), "https://idp.example/authorize?state=st");
    let cookie = cookie.to_str().unwrap();
    for part in [
        "__Host-mc_api_sign_in_",
        "Secure",
        "HttpOnly",
        "SameSite=Lax",
        "Path=/;",
    ] {
        assert!(cookie.contains(part), "{part} in {cookie}");
    }
    assert!(all.open(&id, "ann", "s1", 1).is_none(), "once");
    assert!(all.open(&id, "ann", "s1", HOUR).is_none(), "expired");
}

#[test]
fn an_answer_is_taken_once_from_the_browser_that_was_sent() {
    let answer_of = |all: &SignIns, id: &str| {
        let waiting = Arc::clone(&all.live(1)[id]);
        waiting.moves().answer.clone().unwrap()
    };
    let all = sign_ins();
    let id = all.add(waiting("ann", HOUR), 0).unwrap();
    // Not before the browser went there, and not for another state.
    assert!(all.answer(back("st"), &HeaderMap::new(), 1).is_none());
    let (_, cookie) = all.open(&id, "ann", "s1", 1).unwrap();
    assert!(all.answer(back("other"), &with(&cookie), 1).is_none());
    assert!(
        all.answer(back("st"), &with(&cookie), HOUR).is_none(),
        "late"
    );
    let id = all.add(waiting("ann", HOUR), 0).unwrap();
    let (_, cookie) = all.open(&id, "ann", "s1", 1).unwrap();
    let (gone, fine) = all.answer(back("st"), &with(&cookie), 1).unwrap();
    assert!(fine && gone.to_str().unwrap().contains("Max-Age=0"));
    assert_eq!(answer_of(&all, &id), Ok("c0de".into()));
    assert!(all.answer(back("st"), &with(&cookie), 1).is_none(), "twice");

    // Another browser: the sign-in fails, and the right one cannot answer any more.
    let all = sign_ins();
    let id = all.add(waiting("ann", HOUR), 0).unwrap();
    let (_, cookie) = all.open(&id, "ann", "s1", 1).unwrap();
    assert!(!all.answer(back("st"), &HeaderMap::new(), 1).unwrap().1);
    assert!(
        answer_of(&all, &id)
            .unwrap_err()
            .contains("another browser")
    );
    assert!(all.answer(back("st"), &with(&cookie), 1).is_none());

    // A refusal says the provider's code only.
    let all = sign_ins();
    let id = all.add(waiting("ann", HOUR), 0).unwrap();
    let (_, cookie) = all.open(&id, "ann", "s1", 1).unwrap();
    let refused = Back {
        error: Some("access_denied <b>\n".into()),
        ..back("st")
    };
    assert!(!all.answer(refused, &with(&cookie), 1).unwrap().1);
    let why = answer_of(&all, &id).unwrap_err();
    assert_eq!(why, "the provider refused it: access_denied<b>");

    // Another provider's `iss`.
    let all = sign_ins();
    let id = all.add(waiting("ann", HOUR), 0).unwrap();
    let (_, cookie) = all.open(&id, "ann", "s1", 1).unwrap();
    let mixed = Back {
        iss: Some("https://evil.example".into()),
        ..back("st")
    };
    assert!(!all.answer(mixed, &with(&cookie), 1).unwrap().1);
    assert!(
        answer_of(&all, &id)
            .unwrap_err()
            .contains("another provider")
    );
}

#[test]
fn an_issuer_is_the_one_named_else_of_the_pages_origin() {
    let page = Url::parse("https://idp.example/realms/a/authorize").unwrap();
    assert!(is_issuer("https://idp.example/realms/a", None, &page));
    assert!(!is_issuer("https://idp.example.evil/realms/a", None, &page));
    assert!(!is_issuer("http://idp.example", None, &page));
    assert!(!is_issuer("idp", None, &page));
    let named = Some("https://login.example/a");
    assert!(is_issuer("https://login.example/a", named, &page));
    // RFC 9207 §2.4: compared as text.
    assert!(!is_issuer("https://login.example/a/", named, &page));
    assert!(!is_issuer("https://idp.example/realms/a", named, &page));
}

#[test]
fn a_persons_sixth_takes_the_place_of_the_oldest_nobody_waits_for() {
    let all = sign_ins();
    let ids: Vec<String> = (0..5)
        .map(|n| all.add(waiting("ann", HOUR + n), 0).unwrap())
        .collect();
    all.live(0)[&ids[0]].watched.store(true, Ordering::Relaxed);
    all.add(waiting("bob", HOUR), 0).unwrap();
    all.add(waiting("ann", HOUR + 9), 0).unwrap();
    let live = |id: &String| all.live(0).contains_key(id);
    assert!(live(&ids[0]) && !live(&ids[1]) && live(&ids[2]));
    for w in all.live(0).values() {
        w.watched.store(true, Ordering::Relaxed);
    }
    assert!(all.add(waiting("ann", HOUR), 0).is_err());
    // Those that ended do not count.
    assert!(all.add(waiting("ann", 3 * HOUR), 2 * HOUR).is_ok());
    assert_eq!(all.live(2 * HOUR).len(), 1);
}

#[test]
fn a_device_code_is_read_and_its_addresses_checked() {
    let answer = json!({ "device_code": "d", "user_code": "AB-12", "interval": 1,
        "verification_uri": "https://idp.example/device",
        "verification_uri_complete": "javascript:alert(1)", "expires_in": 99_999 });
    let read = |v: &Value| read_device(200, v.to_string().as_bytes(), 0, &[]);
    let d = read(&answer).ok().unwrap();
    assert_eq!((d.every, d.ends_ms), (LEAST_POLL, WAITS_MS));
    assert_eq!(d.shown.verification_uri, "https://idp.example/device");
    assert_eq!(d.shown.verification_uri_complete, None);
    for (field, bad) in [
        ("verification_uri", json!("javascript:alert(1)")),
        ("verification_uri", json!("https://idp@evil.example/")),
        ("device_code", json!("")),
        ("user_code", json!(null)),
    ] {
        let mut answer = answer.clone();
        answer[field] = bad;
        assert!(read(&answer).is_err(), "{answer}");
    }
    let refused = read_device(400, br#"{"error":"invalid_client"}"#, 0, &[]);
    assert_eq!(refused.err().unwrap().code, "invalid_client");
}
