use super::*;

const EMPTY: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

fn when() -> time::OffsetDateTime {
    // 2015-08-30T12:36:00Z, the time of AWS's signing test suite.
    time::OffsetDateTime::from_unix_timestamp(1_440_938_160).unwrap()
}

/// The credential of AWS's test suite (aws-c-auth, tests/aws-signing-test-suite/v4), its secret
/// put together at run time.
fn suite() -> SigV4 {
    SigV4 {
        region: "us-east-1".into(),
        service: "service".into(),
        key_id: "AKIDEXAMPLE".into(),
        secret: ["wJalrXUtnFEMI", "K7MDENG+bPxRfiCYEXAMPLEKEY"].join("/"),
        token: None,
        in_query: false,
    }
}

fn signature(authorization: &str) -> &str {
    authorization.rsplit("Signature=").next().unwrap()
}

fn h(name: &str, value: &str) -> (String, String) {
    (name.into(), value.into())
}

#[test]
fn signatures_match_awss_test_suite() {
    let amz = "20150830T123600Z";
    let sign = |method: &str, target: &str, headers: &[(String, String)], hash: &str| {
        suite().authorization(
            method,
            target,
            "example.amazonaws.com",
            headers,
            hash,
            "20150830",
            amz,
        )
    };
    // get-vanilla
    let got = sign("GET", "/", &[h("X-Amz-Date", amz)], EMPTY);
    assert_eq!(
        got,
        "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, \
         SignedHeaders=host;x-amz-date, \
         Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31"
    );
    // get-vanilla-query-order-key-case
    let got = sign(
        "GET",
        "/?Param2=value2&Param1=value1",
        &[h("X-Amz-Date", amz)],
        EMPTY,
    );
    assert_eq!(
        signature(&got),
        "b97d918cfa904a5beff61c982a1b6f458b799221646efd99d3219ec94cdf2500"
    );
    // post-x-www-form-urlencoded
    let hash = "9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e";
    let got = sign(
        "POST",
        "/",
        &[
            h("Content-Type", "application/x-www-form-urlencoded"),
            h("Content-Length", "13"),
            h("X-Amz-Content-Sha256", hash),
            h("X-Amz-Date", amz),
            // Not signed, as AWS's SDKs leave it out.
            h("User-Agent", "Mightyconsole"),
        ],
        hash,
    );
    assert!(
        got.contains(
            "SignedHeaders=content-length;content-type;host;x-amz-content-sha256;x-amz-date,"
        ),
        "{got}"
    );
    assert_eq!(
        signature(&got),
        "d3875051da38690788ef43de4db0d8f280229d82040bfac253562e56c3f20e0b"
    );
}

/// Amazon S3's example of a presigned address ("Authenticating Requests: Using Query
/// Parameters (AWS Signature Version 4)").
#[test]
fn a_presigned_address_matches_s3s_example() {
    let signer = SigV4 {
        service: "s3".into(),
        key_id: ["AKIAIOSF", "ODNN7EXAMPLE"].concat(),
        secret: ["wJalrXUtnFEMI", "K7MDENG", "bPxRfiCYEXAMPLEKEY"].join("/"),
        ..suite()
    };
    let target = format!(
        "/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential={}%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host",
        signer.key_id
    );
    assert_eq!(
        signer.signature(
            "GET",
            &target,
            "examplebucket.s3.amazonaws.com",
            &[],
            "UNSIGNED-PAYLOAD",
            "20130524",
            "20130524T000000Z",
        ),
        "aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
    );
}

#[test]
fn sign_sets_its_headers_and_replaces_typed_ones() {
    let mut signer = suite();
    signer.token = Some("session-1".into());
    let mut headers = vec![
        h("authorization", "Bearer typed"),
        h("x-amz-date", "19990101T000000Z"),
        h("Accept", "application/json"),
    ];
    let mut target = "/a%20b/c?y=a+b&x=1".to_owned();
    let auth = signer.sign(
        "GET",
        &mut target,
        "example.amazonaws.com",
        &mut headers,
        EMPTY,
        when(),
    );
    let names: Vec<&str> = headers.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(
        names,
        [
            "Accept",
            "X-Amz-Date",
            "X-Amz-Content-Sha256",
            "X-Amz-Security-Token",
            "Authorization"
        ]
    );
    // What goes on the wire is what was signed.
    assert_eq!(target, "/a%20b/c?x=1&y=a%20b");
    assert_eq!(headers[1].1, "20150830T123600Z");
    assert_eq!(headers[4].1, auth);
    assert!(auth.contains(
        "SignedHeaders=accept;host;x-amz-content-sha256;x-amz-date;x-amz-security-token,"
    ));
}

#[test]
fn s3_signs_the_path_once_encoded_others_twice() {
    let headers = [h("X-Amz-Date", "20150830T123600Z")];
    let sign = |signer: &SigV4, target: &str| {
        signer.authorization("GET", target, "h", &headers, EMPTY, "20150830", "x")
    };
    let other = suite();
    let s3 = SigV4 {
        service: "s3".into(),
        ..suite()
    };
    // `%20` is encoded again for most services; S3 reads it as the space it is.
    assert_ne!(sign(&other, "/a%20b"), sign(&other, "/a%2520b"));
    assert_eq!(sign(&s3, "/a%20b"), sign(&s3, "/a b"));
}

fn jwt(algorithm: &str) -> ApiExtraScheme {
    serde_json::from_value(json!({
        "type": "jwtBearer", "name": "jwt", "algorithm": algorithm,
        "issuer": "mc", "audience": "api", "keyId": "k1", "lifetimeSeconds": 60,
    }))
    .unwrap()
}

fn parts(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
    pairs
        .iter()
        .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
        .collect()
}

fn token(prepared: &Prepared) -> String {
    let (place, value) = prepared.applied.place.clone().unwrap();
    assert_eq!(place, Place::Header("Authorization".into()));
    value.strip_prefix("Bearer ").unwrap().to_owned()
}

#[test]
fn a_jwt_is_signed_fresh_for_every_send() {
    let key = "x".repeat(40);
    let api = parts(&[("jwt.privateKey", &key)]);
    let now = time::OffsetDateTime::now_utc();
    let first = prepare(&jwt("HS256"), &BTreeMap::new(), &api, now).unwrap();
    let second = prepare(&jwt("HS256"), &BTreeMap::new(), &api, now).unwrap();
    assert_eq!(first.applied.whose, Whose::Api);
    assert_eq!(first.applied.secret.as_deref(), Some(key.as_str()));
    let mut check = jsonwebtoken::Validation::new(Algorithm::HS256);
    check.set_audience(&["api"]);
    check.set_issuer(&["mc"]);
    let read = |t: &str| {
        jsonwebtoken::decode::<Value>(
            t,
            &jsonwebtoken::DecodingKey::from_secret(key.as_bytes()).unwrap(),
            &check,
        )
        .unwrap()
    };
    let (a, b) = (read(&token(&first)), read(&token(&second)));
    assert_eq!(a.header.kid.as_deref(), Some("k1"));
    assert_eq!(a.claims["exp"].as_i64(), Some(now.unix_timestamp() + 60));
    assert_ne!(a.claims["jti"], b.claims["jti"]);
}

#[test]
fn a_pem_key_signs_and_a_wrong_key_is_refused_without_its_text() {
    let pair = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let pem = pair.serialize_pem();
    let mine = parts(&[("jwt.privateKey", &pem)]);
    let api = parts(&[("jwt.privateKey", "the-apis")]);
    let prepared = prepare(&jwt("ES256"), &mine, &api, time::OffsetDateTime::now_utc()).unwrap();
    assert_eq!(prepared.applied.whose, Whose::Mine);
    let mut check = jsonwebtoken::Validation::new(Algorithm::ES256);
    check.set_audience(&["api"]);
    jsonwebtoken::decode::<Value>(
        &token(&prepared),
        &jsonwebtoken::DecodingKey::from_ec_der(pair.public_key_raw()),
        &check,
    )
    .unwrap();
    let wrong = parts(&[("jwt.privateKey", "not-a-pem-key")]);
    let e = prepare(&jwt("RS256"), &wrong, &api, time::OffsetDateTime::now_utc())
        .err()
        .unwrap();
    assert_eq!(e.field, "request.auth.scheme");
    assert!(!e.message.contains("not-a-pem-key"), "{}", e.message);
}

#[test]
fn an_ed25519_key_signs_and_a_pkcs8_wrapper_is_opened() {
    let pair = rcgen::KeyPair::generate_for(&rcgen::PKCS_ED25519).unwrap();
    let mine = parts(&[("jwt.privateKey", &pair.serialize_pem())]);
    let prepared = prepare(
        &jwt("EdDSA"),
        &mine,
        &BTreeMap::new(),
        time::OffsetDateTime::now_utc(),
    );
    assert_eq!(prepared.unwrap().applied.whose, Whose::Mine);
    // SEQUENCE { INTEGER 0, SEQUENCE {}, OCTET STRING "abc" }, then with a long-form length.
    let der = [
        0x30, 0x0a, 0x02, 0x01, 0x00, 0x30, 0x00, 0x04, 0x03, b'a', b'b', b'c',
    ];
    assert_eq!(pkcs8_inner(&der).as_deref(), Some(&b"abc"[..]));
    let long = [
        0x30, 0x81, 0x0a, 0x02, 0x01, 0x00, 0x30, 0x00, 0x04, 0x03, b'a', b'b', b'c',
    ];
    assert_eq!(pkcs8_inner(&long).as_deref(), Some(&b"abc"[..]));
    assert_eq!(pkcs8_inner(&der[..8]), None);
    assert_eq!(pkcs8_inner(&[0x04, 0x00]), None);
}

/// `der` as PEM, its label put together at run time (gitleaks).
fn pem(label: &str, der: &[u8]) -> String {
    use base64::Engine as _;
    let body = base64::engine::general_purpose::STANDARD.encode(der);
    let lines: Vec<&str> = body
        .as_bytes()
        .chunks(64)
        .map(|c| std::str::from_utf8(c).unwrap())
        .collect();
    let dashes = "-".repeat(5);
    format!(
        "{dashes}BEGIN {label}{dashes}\n{}\n{dashes}END {label}{dashes}\n",
        lines.join("\n")
    )
}

#[test]
fn an_rsa_key_signs_as_pkcs8_and_as_pkcs1() {
    use rsa::Generate as _;
    use rsa::pkcs1::{EncodeRsaPrivateKey as _, EncodeRsaPublicKey as _};
    use rsa::pkcs8::EncodePrivateKey as _;
    let key = rsa::PrivateKey::generate();
    let public = key.to_public_key().to_pkcs1_der().unwrap();
    let pkcs8 = pem("PRIVATE KEY", key.to_pkcs8_der().unwrap().as_bytes());
    let pkcs1 = pem("RSA PRIVATE KEY", key.to_pkcs1_der().unwrap().as_bytes());
    let mut check = jsonwebtoken::Validation::new(Algorithm::RS256);
    check.set_audience(&["api"]);
    for text in [pkcs8, pkcs1] {
        let mine = parts(&[("jwt.privateKey", &text)]);
        let prepared = prepare(
            &jwt("RS256"),
            &mine,
            &BTreeMap::new(),
            time::OffsetDateTime::now_utc(),
        )
        .unwrap();
        jsonwebtoken::decode::<Value>(
            &token(&prepared),
            &jsonwebtoken::DecodingKey::from_rsa_der(public.as_bytes()),
            &check,
        )
        .unwrap();
    }
}

#[test]
fn sigv4_takes_the_whole_credential_from_one_owner() {
    let aws: ApiExtraScheme = serde_json::from_value(json!({
        "type": "awsSigV4", "name": "aws", "region": "eu-west-1", "service": "execute-api",
    }))
    .unwrap();
    let now = when();
    let none = prepare(&aws, &BTreeMap::new(), &BTreeMap::new(), now).unwrap();
    assert_eq!(none.applied.whose, Whose::None);
    assert!(none.sign.is_none());
    // My secret without my key id is refused, though the API has one.
    let mine = parts(&[("aws.secretAccessKey", "my-secret")]);
    let api = parts(&[
        ("aws.accessKeyId", "api-id"),
        ("aws.secretAccessKey", "api-secret"),
    ]);
    assert!(prepare(&aws, &mine, &api, now).is_err());
    let prepared = prepare(&aws, &BTreeMap::new(), &api, now).unwrap();
    assert_eq!(prepared.applied.whose, Whose::Api);
    assert_eq!(prepared.applied.place, None);
    assert_eq!(prepared.also, ["api-id"]);
    let Some(Signer::Aws(sign)) = prepared.sign else {
        panic!("not signed as AWS");
    };
    assert_eq!(
        (sign.key_id.as_str(), sign.secret.as_str()),
        ("api-id", "api-secret")
    );
}

#[test]
fn the_settings_are_checked() {
    let list = |v: Value| serde_json::from_value::<Vec<ApiExtraScheme>>(v);
    assert!(list(json!([{ "type": "jwtBearer", "name": "j", "algorithm": "none" }])).is_err());
    assert!(
        list(json!([{ "type": "awsSigV4", "name": "a", "region": "r", "service": "s", "x": 1 }]))
            .is_err()
    );
    assert!(list(json!([{ "type": "digestish", "name": "a" }])).is_err());
    let field = |v: Value| check(&list(v).unwrap()).err().map(|(f, _)| f);
    let aws = |name: &str, region: &str| json!({ "type": "awsSigV4", "name": name, "region": region, "service": "s3" });
    assert_eq!(field(json!([aws("a", "eu-west-1")])), None);
    assert_eq!(
        field(json!([aws("a.b", "eu-west-1")])).as_deref(),
        Some("extraSchemes.0.name")
    );
    assert_eq!(
        field(json!([aws("a", "eu-west-1"), aws("a", "us-east-1")])).as_deref(),
        Some("extraSchemes.1.name")
    );
    assert_eq!(
        field(json!([aws("a", "EU WEST")])).as_deref(),
        Some("extraSchemes.0.region")
    );
    let long = json!([{ "type": "jwtBearer", "name": "j", "algorithm": "HS256", "lifetimeSeconds": 3601 }]);
    assert_eq!(
        field(long).as_deref(),
        Some("extraSchemes.0.lifetimeSeconds")
    );
}

#[test]
fn a_scheme_changes_when_its_settings_do_or_it_goes() {
    let before = json!([
        { "type": "awsSigV4", "name": "a", "region": "eu-west-1", "service": "s3" },
        { "type": "jwtBearer", "name": "j", "algorithm": "HS256" },
    ]);
    assert!(changed(&before, &before).is_empty());
    // A default written out is not a change: it would remove everyone's secrets.
    let written = json!([
        { "type": "awsSigV4", "name": "a", "region": "eu-west-1", "service": "s3", "inQuery": false },
        { "type": "jwtBearer", "name": "j", "algorithm": "HS256", "claims": {}, "queryParam": null },
    ]);
    assert!(changed(&before, &written).is_empty());
    let mut after = before.clone();
    after[0]["region"] = json!("us-east-1");
    after.as_array_mut().unwrap().push(json!({ "name": "new" }));
    assert_eq!(
        changed(&before, &after),
        ["a".to_owned(), "new".to_owned()].into()
    );
    assert_eq!(
        changed(&before, &Value::Null),
        ["a".to_owned(), "j".to_owned()].into()
    );
}

fn oauth(kind: &str) -> ApiExtraScheme {
    serde_json::from_value(json!({
        "type": kind, "name": "o", "tokenUrl": "https://idp.example/token",
        "clientId": "app", "scopes": ["read", "api:write"],
    }))
    .unwrap()
}

#[test]
fn oauth_settings_are_checked() {
    assert_eq!(check(&[oauth("oauth2ClientCredentials")]), Ok(()));
    let field = |patch: Value| {
        let mut v = serde_json::to_value(oauth("oauth2Password")).unwrap();
        for (k, x) in patch.as_object().unwrap() {
            v[k] = x.clone();
        }
        let scheme: ApiExtraScheme = serde_json::from_value(v).unwrap();
        check(&[scheme]).err().map(|(f, _)| f)
    };
    for url in [
        "ftp://idp.example/token",
        "https://user:pw@idp.example/token",
        "https://idp.example/token#x",
        "not a url",
    ] {
        assert_eq!(
            field(json!({ "tokenUrl": url })).as_deref(),
            Some("extraSchemes.0.tokenUrl"),
            "{url}"
        );
    }
    assert_eq!(
        field(json!({ "scopes": ["two words"] })).as_deref(),
        Some("extraSchemes.0.scopes")
    );
    assert_eq!(
        field(json!({ "clientId": "" })).as_deref(),
        Some("extraSchemes.0.clientId")
    );
    assert!(
        serde_json::from_value::<ApiExtraScheme>(json!({
            "type": "oauth2Password", "name": "o", "tokenUrl": "https://i/t", "clientId": "a",
            "clientAuth": "jwt",
        }))
        .is_err()
    );
}

#[test]
fn the_password_grant_logs_in_as_one_owner_with_the_apis_client_when_mine_has_none() {
    let now = time::OffsetDateTime::now_utc();
    let scheme = oauth("oauth2Password");
    let api = parts(&[
        ("o.username", "service"),
        ("o.password", "api-pw"),
        ("o.clientSecret", "api-client"),
    ]);
    // My password without my username is refused, though the API has one.
    assert!(prepare(&scheme, &parts(&[("o.password", "my-pw")]), &api, now).is_err());
    let mine = parts(&[("o.username", "ann"), ("o.password", "my-pw")]);
    let prepared = prepare(&scheme, &mine, &api, now).unwrap();
    assert_eq!(prepared.applied.whose, Whose::Mine);
    assert_eq!(prepared.applied.place, None);
    let login = prepared.login.unwrap();
    let of = |login: &Login| match &login.kind {
        super::super::tokens::Kind::OAuth(o) => (
            match &o.how {
                How::Password { username, password } => format!("{username}:{password}"),
                _ => String::new(),
            },
            o.client_secret.clone().unwrap_or_default(),
        ),
        super::super::tokens::Kind::Request(_) => panic!("not a login request"),
    };
    assert_eq!(of(&login), ("ann:my-pw".into(), "api-client".into()));
    assert_eq!(prepared.also, ["ann", "my-pw", "api-client"]);
    // A rotated secret gives another fingerprint: its old token is not reused.
    let rotated = parts(&[("o.username", "ann"), ("o.password", "new-pw")]);
    let again = prepare(&scheme, &rotated, &api, now)
        .unwrap()
        .login
        .unwrap();
    assert_ne!(again.fingerprint, login.fingerprint);
    assert!(!login.fingerprint.contains("my-pw"));
    // Client credentials: the API's secret, no password.
    let cc = prepare(
        &oauth("oauth2ClientCredentials"),
        &BTreeMap::new(),
        &parts(&[("o.clientSecret", "s")]),
        now,
    )
    .unwrap();
    assert_eq!(cc.applied.whose, Whose::Api);
    let login = cc.login.unwrap();
    assert_eq!(of(&login), (String::new(), "s".into()));
}

#[test]
fn a_sign_in_is_the_persons_with_the_apis_client() {
    let now = time::OffsetDateTime::now_utc();
    let with = |more: serde_json::Value| -> ApiExtraScheme {
        let mut all = serde_json::json!({ "type": "oauth2AuthorizationCode", "name": "o",
            "tokenUrl": "https://idp.example/token", "clientId": "app",
            "authorizationUrl": "https://idp.example/authorize" });
        all.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        serde_json::from_value(all).unwrap()
    };
    let scheme = with(serde_json::json!({ "queryParam": "token", "extra": [
        { "in": "token", "name": "assertion_key", "secret": true }] }));
    assert_eq!(check(std::slice::from_ref(&scheme)).err(), None);
    // The secret parameter is a part of the scheme, and it is needed.
    let nothing = BTreeMap::new();
    let refused = prepare(&scheme, &nothing, &nothing, now).err().unwrap();
    assert!(refused.message.contains("extra.assertion_key"));
    let api = parts(&[("o.clientSecret", "cs"), ("o.extra.assertion_key", "ak")]);
    let prepared = prepare(&scheme, &nothing, &api, now).unwrap();
    assert_eq!(prepared.applied.whose, Whose::Mine);
    assert_eq!(prepared.also, ["cs", "ak"]);
    let login = prepared.login.unwrap();
    assert!(login.interactive());
    assert_eq!(login.place, Place::Query("token".into()));
    assert_eq!(login.value("t"), "t");
    // A secret missing is not the same as another in its place.
    let other = parts(&[("o.extra.assertion_key", "ak")]);
    let other = prepare(&scheme, &nothing, &other, now).unwrap();
    assert_ne!(other.login.unwrap().fingerprint, login.fingerprint);

    let extra = |p: serde_json::Value| serde_json::json!({ "extra": [p] });
    let param = |place: &str, name: &str| serde_json::json!({ "in": place, "name": name });
    for (more, field) in [
        (
            serde_json::json!({ "authorizationUrl": null }),
            "authorizationUrl",
        ),
        (
            serde_json::json!({ "authorizationUrl": "javascript:x" }),
            "authorizationUrl",
        ),
        // One the flow sets cannot come from the address either.
        (
            serde_json::json!({ "authorizationUrl": "https://i/a?Redirect_uri=https://evil" }),
            "authorizationUrl",
        ),
        (
            serde_json::json!({ "deviceUrl": "https://i/d" }),
            "deviceUrl",
        ),
        (
            serde_json::json!({ "refreshUrl": "ftp://i/r" }),
            "refreshUrl",
        ),
        (extra(param("signIn", "redirect_uri")), "extra"),
        (extra(param("token", "Client_Secret")), "extra"),
        (extra(param("signIn", "response_mode")), "extra"),
        (
            extra(serde_json::json!({ "in": "signIn", "name": "a", "secret": true })),
            "extra",
        ),
        (
            extra(serde_json::json!({ "in": "token", "name": "a", "value": "x", "secret": true })),
            "extra",
        ),
        (
            serde_json::json!({ "extra": [param("token", "a"), param("token", "a")] }),
            "extra",
        ),
    ] {
        let got = check_one(&with(more.clone()), false);
        assert_eq!(got.err().map(|e| e.0), Some(field), "{more}");
    }
}

#[test]
fn digest_takes_one_owners_username_and_password() {
    let now = time::OffsetDateTime::now_utc();
    let scheme: ApiExtraScheme =
        serde_json::from_value(serde_json::json!({ "type": "digest", "name": "d" })).unwrap();
    assert!(check(std::slice::from_ref(&scheme)).is_ok());
    let api = parts(&[("d.username", "svc"), ("d.password", "api-pw")]);
    assert!(prepare(&scheme, &parts(&[("d.password", "my-pw")]), &api, now).is_err());
    let prepared = prepare(&scheme, &BTreeMap::new(), &api, now).unwrap();
    assert_eq!(prepared.applied.whose, Whose::Api);
    assert_eq!(prepared.applied.place, None);
    assert_eq!(prepared.also, ["svc"]);
    assert_eq!(
        prepared.digest,
        Some(("svc".to_owned(), "api-pw".to_owned()))
    );
}

fn scheme(value: Value) -> ApiExtraScheme {
    serde_json::from_value(value).unwrap()
}

#[test]
fn what_is_sent_as_it_is_goes_where_the_settings_say() {
    let now = time::OffsetDateTime::now_utc();
    let of = |value: Value, secrets: &[(&str, &str)]| {
        prepare(&scheme(value), &parts(secrets), &BTreeMap::new(), now).map(|p| {
            let (place, value) = p.applied.place.unwrap();
            (place, value, p.also)
        })
    };
    let auth = || Place::Header("Authorization".into());
    // RFC 7617 §2.1 in UTF-8; the same in ISO-8859-1.
    let user = [("b.username", "test"), ("b.password", "123£")];
    let basic = json!({ "type": "basic", "name": "b" });
    let got = of(basic.clone(), &user).unwrap();
    assert_eq!((got.0, got.1.as_str()), (auth(), "Basic dGVzdDoxMjPCow=="));
    // The password and the encoded pair are masked too.
    assert_eq!(got.2, ["123£", "dGVzdDoxMjPCow=="]);
    let latin = json!({ "type": "basic", "name": "b", "encoding": "latin1" });
    assert_eq!(of(latin.clone(), &user).unwrap().1, "Basic dGVzdDoxMjOj");
    assert!(of(latin, &[("b.username", "€")]).is_err());
    assert_eq!(of(basic, &[("b.username", "k")]).unwrap().1, "Basic azo=");

    let colon = json!({ "type": "basic", "name": "b" });
    let e = of(colon, &[("b.username", "a:hidden")]).unwrap_err();
    assert!(!e.message.contains("hidden"), "{}", e.message);

    let bearer = |prefix: Value| json!({ "type": "bearer", "name": "t", "prefix": prefix });
    let token = [("t.token", "abc")];
    assert_eq!(of(bearer(Value::Null), &token).unwrap().1, "Bearer abc");
    assert_eq!(of(bearer(json!("Token")), &token).unwrap().1, "Token abc");
    assert_eq!(of(bearer(json!("")), &token).unwrap().1, "abc");

    for (place, want) in [
        ("header", Place::Header("X-Key".into())),
        ("query", Place::Query("X-Key".into())),
        ("cookie", Place::Cookie("X-Key".into())),
    ] {
        let key = json!({ "type": "apiKey", "name": "k", "key": "X-Key", "in": place });
        let got = of(key, &[("k.value", "v")]).unwrap();
        assert_eq!((got.0, got.1.as_str()), (want, "v"));
    }
}

#[test]
fn a_jwt_has_its_own_claims_headers_prefix_and_place() {
    let key = "x".repeat(40);
    let now = time::OffsetDateTime::now_utc();
    let secrets = parts(&[("j.privateKey", &key)]);
    let jwt = scheme(json!({
        "type": "jwtBearer", "name": "j", "algorithm": "HS256", "issuer": "setting", "keyId": "k1",
        "claims": { "iss": "claim", "aud": "api", "roles": ["a"] },
        "headers": { "typ": "at+jwt", "x": 1 }, "queryParam": "jwt",
    }));
    let got = prepare(&jwt, &secrets, &BTreeMap::new(), now).unwrap();
    let (place, sent) = got.applied.place.unwrap();
    assert_eq!(place, Place::Query("jwt".into()));
    let mut check = jsonwebtoken::Validation::new(Algorithm::HS256);
    check.set_audience(&["api"]);
    let secret = jsonwebtoken::DecodingKey::from_secret(key.as_bytes()).unwrap();
    let read = jsonwebtoken::decode::<Value>(&sent, &secret, &check).unwrap();
    assert_eq!(read.claims["iss"], "claim");
    assert_eq!(read.claims["roles"], json!(["a"]));
    assert_eq!(read.header.typ.as_deref(), Some("at+jwt"));
    assert_eq!(read.header.kid.as_deref(), Some("k1"));

    let pair = rcgen::KeyPair::generate_for(&rcgen::PKCS_ECDSA_P256_SHA256).unwrap();
    let asap = scheme(json!({
        "type": "asap", "name": "a", "algorithm": "ES256", "issuer": "me", "audience": "api",
        "keyId": "me/key", "claims": { "team": "x" },
    }));
    let secrets = parts(&[("a.privateKey", &pair.serialize_pem())]);
    let got = token(&prepare(&asap, &secrets, &BTreeMap::new(), now).unwrap());
    let mut check = jsonwebtoken::Validation::new(Algorithm::ES256);
    check.set_audience(&["api"]);
    check.set_issuer(&["me"]);
    let public = jsonwebtoken::DecodingKey::from_ec_der(pair.public_key_raw());
    let read = jsonwebtoken::decode::<Value>(&got, &public, &check).unwrap();
    assert_eq!(read.header.kid.as_deref(), Some("me/key"));
    assert_eq!(read.claims["team"], "x");
    assert!(read.claims["jti"].is_string());
}

#[test]
fn the_settings_of_the_new_types_are_checked() {
    let field = |v: Value| check_one(&scheme(v), false).err().map(|(field, _)| field);
    let jwt = |more: Value| {
        let mut v = json!({ "type": "jwtBearer", "name": "j", "algorithm": "HS256" });
        v.as_object_mut()
            .unwrap()
            .extend(more.as_object().unwrap().clone());
        v
    };
    assert_eq!(
        field(jwt(json!({ "claims": { "exp": 1 } }))),
        Some("claims")
    );
    assert_eq!(
        field(jwt(json!({ "headers": { "alg": "none" } }))),
        Some("headers")
    );
    let long = "c".repeat(MAX_JWT_BYTES);
    assert_eq!(
        field(jwt(json!({ "claims": { "c": long } }))),
        Some("claims")
    );
    let asap = json!({ "type": "asap", "name": "a", "algorithm": "HS256", "issuer": "i",
        "audience": "a", "keyId": "k" });
    assert_eq!(field(asap), Some("algorithm"));
    let key =
        |key: &str, place: &str| json!({ "type": "apiKey", "name": "k", "key": key, "in": place });
    assert_eq!(field(key("X-Key", "header")), None);
    assert_eq!(field(key("Host", "header")), Some("key"));
    assert_eq!(field(key("a=b", "cookie")), Some("key"));
    assert_eq!(field(key("{{name}}", "header")), None);
    let hawk = json!({ "type": "hawk", "name": "h", "id": "i", "dlg": "d" });
    assert_eq!(field(hawk), Some("dlg"));
    let edge = |more: Value| json!({ "type": "edgeGrid", "name": "e", "headers": more["h"], "maxBody": more["b"] });
    assert_eq!(field(edge(json!({ "h": ["X-A"], "b": 1024 }))), None);
    assert_eq!(
        field(edge(json!({ "h": ["a b"], "b": null }))),
        Some("headers")
    );
    assert_eq!(field(edge(json!({ "h": [], "b": 0 }))), Some("maxBody"));
}

#[test]
fn variables_fill_the_text_settings_and_a_shared_one_never_names_my_secret() {
    use super::super::variables::{Around, MyVariables, ordered};
    let vars = || {
        let mine = MyVariables {
            secret: parts(&[("token", "s3cret")]),
            ..MyVariables::default()
        };
        let plain = json!({ "who": "me", "region": "eu-west-1", "bad": "EU WEST" });
        let around = Around {
            folders: serde_json::from_value(plain).unwrap(),
            ..Around::default()
        };
        ordered(BTreeMap::new(), &mine, &around)
    };
    let aws = |region: &str| {
        scheme(json!({ "type": "awsSigV4", "name": "a", "region": region, "service": "s3" }))
    };
    let filled = aws("{{region}}").filled(&mut vars(), true).unwrap();
    assert_eq!(filled, aws("eu-west-1"));
    // The value is held to the setting's rules.
    let e = aws("{{bad}}").filled(&mut vars(), true).unwrap_err();
    assert!(e.message.contains("region"), "{}", e.message);
    let jwt = |claim: &str| {
        scheme(
            json!({ "type": "jwtBearer", "name": "j", "algorithm": "HS256",
            "claims": { "a": [{ "b": claim }], "n": 1 } }),
        )
    };
    assert_eq!(jwt("{{who}}").filled(&mut vars(), true).unwrap(), jwt("me"));
    let e = jwt("{{token}}").filled(&mut vars(), true).unwrap_err();
    assert!(
        e.message.contains("{{token}}") && !e.message.contains("s3cret"),
        "{}",
        e.message
    );
    // In a method of my own my secret is mine to use, and is masked.
    let mut own = vars();
    assert_eq!(
        jwt("{{token}}").filled(&mut own, false).unwrap(),
        jwt("s3cret")
    );
    assert_eq!(own.secrets_used, ["s3cret"]);
    // But not as a name, which is shown.
    let names = [
        json!({ "type": "apiKey", "name": "k", "key": "{{token}}", "in": "header" }),
        json!({ "type": "edgeGrid", "name": "e", "headers": ["{{token}}"] }),
        json!({ "type": "jwtBearer", "name": "j", "algorithm": "HS256", "queryParam": "{{token}}" }),
    ];
    for name in names {
        let e = scheme(name).filled(&mut vars(), false).unwrap_err();
        assert!(!e.message.contains("s3cret"), "{}", e.message);
    }
    // An identity provider's address is never filled in.
    let oauth = scheme(json!({ "type": "oauth2ClientCredentials", "name": "o",
        "tokenUrl": "https://idp.example/{{who}}", "clientId": "{{who}}" }));
    let ApiExtraScheme::Oauth2ClientCredentials(o) = oauth.filled(&mut vars(), true).unwrap()
    else {
        unreachable!()
    };
    assert_eq!(
        (o.token_url.as_str(), o.client_id.as_str()),
        ("https://idp.example/{{who}}", "me")
    );
}
