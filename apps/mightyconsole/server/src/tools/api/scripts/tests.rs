use serde_json::json;

use super::*;

fn base() -> Url {
    Url::parse("https://api.example/v1").unwrap()
}

fn work(more: Value) -> Work {
    let mut draft = json!({
        "kind": "request", "name": "r", "method": "POST", "path": "/users/{id}",
        "params": [{ "in": "path", "name": "id", "value": "{{user}} a", "sendAnyway": true },
                   { "in": "query", "name": "q", "value": "a&b=c+d%", "sendAnyway": true }],
        "headers": [{ "name": "Accept", "value": "*/*" }],
        "auth": { "kind": "inherit" }, "variables": {},
    });
    for (key, value) in more.as_object().unwrap() {
        draft[key] = value.clone();
    }
    Work {
        draft: serde_json::from_value(draft).unwrap(),
        method: None,
        path: None,
    }
}

fn none(_: &str) -> Option<String> {
    None
}

#[test]
fn an_address_stays_under_the_base_url() {
    let read = |name: &str| (name == "baseUrl").then(|| "https://API.example:443/v1".to_owned());
    for (address, path, query) in [
        ("https://api.example/v1/a?b=1#c", "/a", Some("b=1")),
        ("https://api.example/v1", "/", None),
        ("{{ baseUrl }}/a", "/a", None),
        ("/a?b", "/a", Some("b")),
    ] {
        let got = under_base(&base(), address, read).unwrap();
        assert_eq!(
            got,
            (path.to_owned(), query.map(str::to_owned)),
            "{address}"
        );
    }
    for address in [
        "https://evil.example/v1/a",
        "http://api.example/v1/a",
        "https://api.example:444/v1/a",
        "https://api.example@evil.example/v1/a",
        "https://me:pw@api.example/v1/a",
        "https://api.example\\@evil.example/v1/a",
        "https://api.example/v2/a",
        "https://api.example/v1x",
        "api.example/v1/a",
        "{{other}}/a",
        "",
    ] {
        assert!(under_base(&base(), address, read).is_err(), "{address}");
    }
}

#[test]
fn a_script_that_changes_nothing_leaves_the_request_as_it_was() {
    let body = json!({ "mediaType": "multipart/form-data", "text": "", "form": [
        { "name": "a", "value": "1" },
        { "name": "f", "value": "", "file": { "fileName": "x.bin", "size": 3, "uploadId": "u" } }] });
    let mut w = work(json!({ "body": body }));
    let seen = w.seen(&base());
    assert_eq!(
        seen.url,
        "https://api.example/v1/users/{{user}}%20a?q=a%26b=c%2Bd%25"
    );
    let before = serde_json::to_value(&w.draft).unwrap();
    w.take(&seen, seen.clone(), &base(), none).unwrap();
    assert_eq!(serde_json::to_value(&w.draft).unwrap(), before);
    assert_eq!((w.method, w.path), (None, None));
}

#[test]
fn a_script_changes_each_part_and_the_rest_stays() {
    let mut w =
        work(json!({ "body": { "mediaType": "application/json", "text": "{}", "form": [] } }));
    let given = w.seen(&base());
    let mut got = given.clone();
    got.url = got.url.replace("%25", "%25&n={{x}}");
    got.method = "PUT".into();
    got.body.as_mut().unwrap().raw = Some("{\"a\":1}".into());
    w.take(&given, got, &base(), none).unwrap();
    assert_eq!((w.method.as_deref(), &w.path), (Some("PUT"), &None));
    let query: Vec<_> = w.draft.params.iter().map(|p| p.value.as_str()).collect();
    assert_eq!(query, ["{{user}} a", "a&b=c+d%", "{{x}}"]);
    let body = w.draft.body.as_ref().unwrap();
    assert_eq!(
        (body.text.as_str(), body.media_type.as_str()),
        ("{\"a\":1}", "application/json")
    );

    let given = w.seen(&base());
    let mut got = given.clone();
    got.url = "https://api.example/v1/other".into();
    got.headers.push(Pair {
        key: "content-type".into(),
        value: "text/csv".into(),
    });
    w.take(&given, got, &base(), none).unwrap();
    assert_eq!(w.path.as_deref(), Some("/other"));
    assert!(w.draft.params.is_empty());
    assert_eq!(w.draft.body.as_ref().unwrap().media_type, "text/csv");

    // A script gives no file, and no address elsewhere.
    let given = w.seen(&base());
    let mut got = given.clone();
    got.body = Some(SeenBody {
        mode: "formdata".into(),
        formdata: Some(vec![Field {
            key: "f".into(),
            kind: Some("file".into()),
            src: Some(json!("/etc/passwd")),
            ..Field::default()
        }]),
        ..SeenBody::default()
    });
    assert!(w.clone().take(&given, got, &base(), none).is_err());
    let mut got = given.clone();
    got.url = "https://evil.example/v1/other".into();
    assert!(w.take(&given, got, &base(), none).is_err());
}

#[test]
fn a_reference_is_counted_wherever_a_send_resolves_it() {
    let names = BTreeSet::from(["pin".to_owned()]);
    let mut w = work(json!({}));
    assert!(w.uses(&names).is_empty());
    let given = w.seen(&base());
    let mut got = given.clone();
    // Encoded in the query it would still be filled in.
    got.url.push_str("&x=%7B%7B%20pin%20%7D%7D");
    got.headers.push(Pair {
        key: "X".into(),
        value: "{{pin}}{{pin}}".into(),
    });
    w.take(&given, got, &base(), none).unwrap();
    assert_eq!(w.uses(&names)["pin"], 3);
}

#[test]
fn what_is_not_here_is_named() {
    let uses = |source: &str| unsupported(source).into_iter().collect::<Vec<_>>();
    let source = "pm.vault.get('a'); await pm.execution.runRequest(id);\nconst s = require( 'postman-collection' )";
    assert_eq!(
        uses(source),
        [
            "pm.execution.runRequest",
            "pm.vault",
            "require('postman-collection')"
        ]
    );
    let fine = "pm.stateful; my.pm.vault; pm.test('a', () => {}); require(\"crypto-js\"); require(name); require(";
    assert_eq!(uses(fine), [""; 0]);
}

#[test]
fn the_modules_are_those_of_the_library() {
    let library = include_str!("../../../../../script-lib/src/modules.js");
    let (_, list) = library.split_once("export const modules = {").unwrap();
    let list = list.split_once('}').unwrap().0.split(',');
    let names: Vec<&str> = list
        .map(|m| m.split(':').next().unwrap().trim().trim_matches('"'))
        .collect();
    assert_eq!(names, MODULES);
}

#[test]
fn ordinary_script_lines_do_not_look_like_a_secret() {
    for line in [
        "pm.collectionVariables.replaceIn('{{a}}')",
        "pm.response.to.have.jsonSchema(schema)",
        "CryptoJS.enc.Base64.stringify(CryptoJS.HmacSHA256(text, key))",
        "postman.clearEnvironmentVariables();",
        "pm.expect(pm.response.json().data.items[0].customerIdentifier).to.eql(1)",
    ] {
        assert_eq!(super::super::detect::why(line), None, "{line}");
    }
}
