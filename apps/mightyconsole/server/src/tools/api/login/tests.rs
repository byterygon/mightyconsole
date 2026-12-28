use super::*;
use serde_json::json;

fn request(v: Value) -> ApiLoginRequest {
    serde_json::from_value(v).unwrap()
}

fn parts(all: &[(&str, &str)]) -> BTreeMap<String, String> {
    let named = |(n, v): &(&str, &str)| (format!("bearerAuth.{n}"), (*v).to_owned());
    all.iter().map(named).collect()
}

fn filled(
    request: &ApiLoginRequest,
    mine: &[(&str, &str)],
    api: &[(&str, &str)],
) -> Result<Option<(Login, Whose)>, Refused> {
    request.login(
        "bearerAuth",
        &Url::parse("https://api.example/v1").unwrap(),
        &parts(mine),
        &parts(api),
        (Place::Header("Authorization".into()), "Bearer ".into()),
    )
}

fn of(login: &Login) -> &Filled {
    match &login.kind {
        Kind::Request(r) => r,
        Kind::OAuth(_) => panic!("a login request"),
    }
}

#[test]
fn each_value_is_written_as_its_place_needs() {
    let r = request(json!({ "path": "/auth/{{tenant}}/login?u={{user}}",
        "headers": [{ "name": "X-User", "value": "u:{{user}}" }],
        "body": r#"{"user":"{{ user }}","password":"{{password}}"}"# }));
    r.check().unwrap();
    let mine = [
        ("user", "a&b"),
        ("password", "p\"\\\n"),
        ("tenant", "a/../b"),
    ];
    let (login, whose) = filled(&r, &mine, &[]).unwrap().unwrap();
    assert_eq!(whose, Whose::Mine);
    let sent = of(&login);
    assert_eq!(sent.method, "POST");
    // One segment of the path, whatever is in it.
    assert_eq!(
        sent.url,
        "https://api.example/v1/auth/a%2F..%2Fb/login?u=a%26b"
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&sent.body).unwrap(),
        json!({ "user": "a&b", "password": "p\"\\\n" })
    );
    assert_eq!(
        sent.headers,
        [
            ("X-User".to_owned(), "u:a&b".to_owned()),
            ("Content-Type".to_owned(), "application/json".to_owned())
        ]
    );
    let form = request(
        json!({ "path": "/login", "mediaType": "application/x-www-form-urlencoded",
        "body": "user={{user}}&password={{password}}" }),
    );
    let (login, _) = filled(&form, &mine, &[]).unwrap().unwrap();
    assert_eq!(of(&login).body, b"user=a%26b&password=p%22%5C%0A");
    // A line break cannot begin another header.
    let mine = [("user", "a\r\nX: 1"), ("password", "p"), ("tenant", "t")];
    assert!(filled(&r, &mine, &[]).is_err());
}

#[test]
fn the_credential_is_all_mine_or_all_the_apis() {
    let r = request(json!({ "path": "/login", "body": "{{user}} {{password}}" }));
    let api = [("user", "svc"), ("password", "s")];
    assert!(filled(&r, &[], &[]).unwrap().is_none());
    let (of_api, whose) = filled(&r, &[], &api).unwrap().unwrap();
    assert_eq!(whose, Whose::Api);
    let refused = filled(&r, &[("user", "ann")], &api).err().unwrap();
    assert!(refused.message.contains("password"), "{}", refused.message);
    // The same values as mine are another login: its token is not shared.
    let (of_mine, whose) = filled(&r, &api, &api).unwrap().unwrap();
    assert_eq!(whose, Whose::Mine);
    assert_ne!(of_api.fingerprint, of_mine.fingerprint);
    let (rotated, _) = filled(&r, &[], &[("user", "svc"), ("password", "s2")])
        .unwrap()
        .unwrap();
    assert_ne!(of_api.fingerprint, rotated.fingerprint);
}

#[test]
fn a_login_request_stays_under_the_base_url() {
    for (bad, field) in [
        (json!({ "path": "https://evil.example/login" }), "path"),
        (json!({ "path": "//evil.example/login" }), "path"),
        (json!({ "path": "/../admin" }), "path"),
        (json!({ "path": "/login?a#b" }), "path"),
        (json!({ "path": "/login", "method": "DELETE" }), "method"),
        (
            json!({ "path": "/login", "headers": [{ "name": "a b", "value": "" }] }),
            "headers",
        ),
        (
            json!({ "path": "/login", "headers": [{ "name": "a", "value": "x\ny" }] }),
            "headers",
        ),
        (json!({ "path": "/login", "extract": " " }), "extract"),
    ] {
        let checked = request(bad.clone()).check();
        assert_eq!(checked.err().map(|e| e.0), Some(field), "{bad}");
    }
    let unknown = json!({ "path": "/login", "password": "x" });
    assert!(serde_json::from_value::<ApiLoginRequest>(unknown).is_err());
}

#[tokio::test]
async fn the_token_and_its_end_are_taken_out_of_the_answer() {
    let of_request = |r: Value| {
        let (login, _) = filled(&request(r), &[], &[]).unwrap().unwrap();
        match login.kind {
            Kind::Request(r) => r,
            Kind::OAuth(_) => panic!("a login request"),
        }
    };
    let read = async |r: &Filled, status, v: Value| r.read(status, v.to_string().into(), 0).await;
    let plain = of_request(json!({ "path": "/login" }));
    let got = read(&plain, 200, json!({ "token": "t", "expires_in": 60 })).await;
    let got = got.unwrap();
    assert_eq!((got.access.as_str(), got.expires_at_ms), ("t", 60_000));
    let got = read(&plain, 201, json!({ "access_token": "t" }))
        .await
        .unwrap();
    assert_eq!(got.expires_at_ms, 15 * 60 * 1000);
    let own =
        of_request(json!({ "path": "/login", "extract": ".data.jwt", "expiry": ".data.ttl" }));
    let got = read(&own, 200, json!({ "data": { "jwt": "j", "ttl": "5" } })).await;
    assert_eq!(got.unwrap().expires_at_ms, 5_000);
    // What went wrong, never with the answer's text.
    for (status, v, code) in [
        (
            401,
            json!({ "error": "bad password hunter2" }),
            "status 401",
        ),
        (200, json!({ "message": "hunter2" }), "no token"),
        (200, json!({ "token": { "a": "hunter2" } }), "no token"),
        (200, json!({ "token": "hunter2\nX: 1" }), "no token"),
        (200, json!("hunter2"), "extract"),
    ] {
        let failed = read(&plain, status, v.clone()).await.unwrap_err();
        assert_eq!(failed.code, code, "{v}");
        assert!(!failed.message.contains("hunter2"), "{}", failed.message);
    }
}
