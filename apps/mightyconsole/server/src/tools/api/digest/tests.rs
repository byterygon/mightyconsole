use super::*;

fn response(header: &str) -> &str {
    let at = header.find("response=\"").unwrap() + "response=\"".len();
    &header[at..at + header[at..].find('"').unwrap()]
}

/// RFC 7616 §3.9.1: the same request answered with MD5 and with SHA-256.
#[test]
fn answers_match_rfc_7616() {
    let header = r#"Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=SHA-256, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS""#;
    let md5 = r#"Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm=MD5, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS""#;
    let found = challenges([md5, header]);
    assert_eq!(found.len(), 2);
    // The strongest first.
    assert_eq!(found[0].algorithm, "SHA-256");
    assert_eq!(found[0].qop, ["auth", "auth-int"]);
    assert_eq!(
        found[0].opaque.as_deref(),
        Some("FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS")
    );
    let cnonce = "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ";
    let sign = |c: &Challenge| {
        answer(
            c,
            "GET",
            "/dir/index.html",
            "Mufasa",
            "Circle of Life",
            cnonce,
            None,
        )
        .unwrap()
        .0
    };
    let sha = sign(&found[0]);
    assert_eq!(
        response(&sha),
        "753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"
    );
    assert!(sha.contains("qop=auth, nc=00000001, cnonce=\""), "{sha}");
    assert!(sha.ends_with("opaque=\"FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS\""));
    assert_eq!(
        response(&sign(&found[1])),
        "8ca523f5e9506fed4657c9700eebdbec"
    );
}

/// RFC 2617 §3.5: MD5 with qop=auth, the challenge beside a Basic one.
#[test]
fn answers_match_rfc_2617_and_skip_other_schemes() {
    let header = r#"Basic realm="x", Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41""#;
    let found = challenges([header]);
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].realm, "testrealm@host.com");
    let got = answer(
        &found[0],
        "GET",
        "/dir/index.html",
        "Mufasa",
        "Circle Of Life",
        "0a4f113b",
        None,
    )
    .unwrap()
    .0;
    assert_eq!(response(&got), "6629fae49393a05397450978507c4ef1");
}

#[test]
fn what_is_not_sent_is_refused_and_quotes_are_escaped() {
    let challenge = |algorithm: &str, qop: &[&str]| Challenge {
        realm: "r".into(),
        nonce: "n".into(),
        opaque: None,
        algorithm: algorithm.into(),
        qop: qop.iter().map(|q| (*q).to_owned()).collect(),
    };
    let refused = |c: Challenge| answer(&c, "GET", "/", "u", "p", "c", None).is_err();
    assert!(refused(challenge("SHA-1", &["auth"])));
    assert!(refused(challenge("MD5", &["other"])));
    // `auth-int` without the body's hash.
    assert!(refused(challenge("MD5", &["auth-int"])));
    // The legacy form (no qop): no nc or cnonce.
    let legacy = answer(&challenge("MD5", &[]), "GET", "/", "u", "p", "c", None)
        .unwrap()
        .0;
    assert!(!legacy.contains("cnonce"), "{legacy}");
    let (sess, hash) = answer(
        &challenge("MD5-sess", &["auth"]),
        "GET",
        "/",
        "u",
        "p",
        "c",
        None,
    )
    .unwrap();
    assert_eq!(response(&sess), hash);
    let plain = answer(
        &challenge("MD5", &["auth"]),
        "GET",
        "/",
        "u",
        "p",
        "c",
        None,
    )
    .unwrap();
    assert_ne!(hash, plain.1);
    let quoted = answer(
        &challenge("MD5", &["auth"]),
        "GET",
        "/",
        "a\"b\\c",
        "p",
        "c",
        None,
    )
    .unwrap()
    .0;
    assert!(quoted.contains(r#"username="a\"b\\c""#), "{quoted}");
    // Escapes in a challenge are read.
    let found = challenges([r#"Digest realm="a \"b\"", nonce="n""#]);
    assert_eq!(found[0].realm, "a \"b\"");
    assert!(challenges(["Bearer realm=\"x\""]).is_empty());
    // A challenge this server cannot answer comes first; the next one is answered.
    let found = challenges([
        r#"Digest realm="r", nonce="n", algorithm=SHA-256, qop="auth-int""#,
        r#"Digest realm="r", nonce="n", algorithm=MD5, qop="auth""#,
    ]);
    let answers: Vec<_> = found
        .iter()
        .map(|c| answer(c, "GET", "/", "u", "p", "c", None))
        .collect();
    assert!(answers[0].is_err() && answers[1].is_ok());
}

/// `auth-int` hashes the body, here an empty one; the expected value is from Python's hashlib.
#[test]
fn auth_int_and_sha_512_256_are_answered() {
    let found = challenges([
        r#"Digest realm="r", nonce="n", algorithm=SHA-256, qop="auth""#,
        r#"Digest realm="r", nonce="n", algorithm=SHA-512-256, qop="auth-int""#,
    ]);
    assert_eq!(found[0].algorithm, "SHA-512-256");
    assert_eq!(found[0].body_hash(), Some(Hash::Sha512_256));
    assert_eq!(found[1].body_hash(), None);
    let body = Hash::Sha512_256.of(b"{}");
    let (value, response) = answer(&found[0], "POST", "/a", "u", "p", "c", Some(&body)).unwrap();
    assert!(value.contains("qop=auth-int"), "{value}");
    assert_eq!(
        response,
        "01fff157cfde16b1adfcb222320b4f866dc835d4f604daeafcdd312e456d1ed8"
    );
}
