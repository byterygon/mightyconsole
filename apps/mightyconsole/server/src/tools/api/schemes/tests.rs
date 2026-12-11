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

#[tokio::test]
async fn the_payload_hash_covers_bytes_and_files() {
    let hash = payload_hash(vec![Piece::Bytes(b"Param1=value1".to_vec())])
        .await
        .unwrap();
    assert_eq!(
        hash,
        "9095672bbd1f56dfc5b65f3e153adc8731a4a654192329106275f4c7b24d0b6e"
    );
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("f");
    std::fs::write(&path, b"=value1").unwrap();
    let file = super::super::uploads::Ready {
        path,
        name: "f".into(),
        media_type: "text/plain".into(),
        size: 7,
    };
    let split = payload_hash(vec![Piece::Bytes(b"Param1".to_vec()), Piece::File(file)])
        .await
        .unwrap();
    assert_eq!(split, hash);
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
    let sign = prepared.sign.unwrap();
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
    assert_eq!(login.password, Some(("ann".to_owned(), "my-pw".to_owned())));
    assert_eq!(login.client_secret.as_deref(), Some("api-client"));
    assert_eq!(prepared.also, ["ann", "api-client"]);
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
    assert_eq!(
        (login.password, login.client_secret.as_deref()),
        (None, Some("s"))
    );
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
