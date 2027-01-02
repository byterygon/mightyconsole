use super::*;
use crate::tools::api::requests::{ApiAuthChoice, ApiBody, ApiFormField, ApiParamValue};
use crate::tools::api::{ApiEnvironmentTarget, document, marks};
use serde_json::json;

fn spec() -> Value {
    json!({
        "openapi": "3.0.3",
        "info": { "title": "t", "version": "1" },
        "security": [{ "bearerAuth": [] }],
        "components": { "securitySchemes": {
            "bearerAuth": { "type": "http", "scheme": "bearer" },
            "key": { "type": "apiKey", "in": "query", "name": "api_key" },
            "sid": { "type": "apiKey", "in": "cookie", "name": "sid" },
        }},
        "paths": {
            "/users/{id}": {
                "parameters": [{ "name": "id", "in": "path", "required": true, "schema": { "type": "string" } }],
                "get": {
                    "operationId": "getUser",
                    "parameters": [
                        { "name": "expand", "in": "query", "schema": { "type": "string" } },
                        { "name": "X-Trace", "in": "header", "schema": { "type": "string" } },
                    ],
                    "responses": {},
                },
            },
        },
    })
}

fn env() -> ApiEnvironmentTarget {
    ApiEnvironmentTarget {
        id: "staging".into(),
        name: "Staging".into(),
        base_url: "https://api.example/v1".into(),
        grpc_url: None,
        graphql_url: None,
        subscription_url: None,
        protected: false,
        variables: [("user".to_owned(), json!("shared-user"))].into(),
        base: None,
        schemes: [("bearerAuth".to_owned(), "api-token".to_owned())].into(),
        logins: BTreeMap::new(),
    }
}

fn mine() -> Mine {
    Mine {
        certificate: None,
        spec: Some(Arc::new(spec())),
        items: BTreeMap::new(),
        prefs: super::super::prefs::Prefs::default(),
        schemes: BTreeMap::new(),
        own_schemes: BTreeMap::new(),
        variables: MyVariables::default(),
        around: Around {
            shared: env().variables,
            ..Around::default()
        },
        answers: Arc::default(),
        vaults: Arc::default(),
        hidden: Vec::new(),
        spec_version: 1,
        files: BTreeMap::new(),
        extra: Vec::new(),
        scripted: None,
    }
}

fn param(at: ApiParamIn, name: &str, value: &str) -> ApiParamValue {
    ApiParamValue {
        location: at,
        name: name.into(),
        value: value.into(),
        send_anyway: false,
        off: false,
    }
}

fn draft() -> ApiItemDraft {
    ApiItemDraft {
        id: None,
        kind: ApiItemKind::Request,
        name: "Get a user".into(),
        parent: None,
        endpoint: Some("GET /users/{}".into()),
        method: Some("GET".into()),
        path: Some("/users/{id}".into()),
        params: vec![
            param(ApiParamIn::Path, "id", "{{user}}"),
            param(ApiParamIn::Query, "expand", "posts"),
        ],
        headers: Vec::new(),
        body: None,
        auth: ApiAuthChoice::Inherit,
        variables: BTreeMap::new(),
        timeout_ms: None,
        settings: None,
        after: None,
        scripts: None,
        notes: None,
        tags: None,
        from_sample: None,
        wsdl: None,
        websocket: None,
        protocol: None,
    }
}

fn header<'a>(built: &'a Built, name: &str) -> Option<&'a str> {
    built
        .headers
        .iter()
        .find(|(h, _)| h.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

#[test]
fn a_request_of_the_spec_goes_under_the_base_url_with_the_apis_token() {
    let built = build_request(&draft(), &env(), &mine()).unwrap();
    assert_eq!(
        built.url.as_string(),
        "https://api.example/v1/users/shared-user?expand=posts"
    );
    assert_eq!(built.endpoint, "GET /users/{}");
    assert_eq!(header(&built, "authorization"), Some("Bearer api-token"));
    assert_eq!(built.applied.whose, auth::Whose::Api);
    assert!(built.secrets.contains(&"api-token".to_owned()));
    assert!(
        header(&built, "user-agent")
            .unwrap()
            .starts_with("Mightyconsole/")
    );
}

#[test]
fn rows_that_are_off_are_not_sent() {
    let mut d = draft();
    let sent = build_request(&d, &env(), &mine()).unwrap();
    assert!(sent.url.path_query.contains("expand=posts"));
    d.params
        .iter_mut()
        .filter(|p| p.location == ApiParamIn::Query)
        .for_each(|p| p.off = true);
    for (name, off) in [("X-On", false), ("X-Off", true)] {
        d.headers.push(ApiHeaderValue {
            name: name.into(),
            value: "1".into(),
            off,
        });
    }
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert!(!built.url.path_query.contains('?'));
    assert_eq!(header(&built, "x-on"), Some("1"));
    assert_eq!(header(&built, "x-off"), None);
}

#[test]
fn my_own_credential_wins_and_replaces_a_typed_header() {
    let mut mine = mine();
    mine.schemes.insert("bearerAuth".into(), "my-token".into());
    let mut d = draft();
    d.headers.push(ApiHeaderValue {
        name: "authorization".into(),
        value: "Bearer pasted".into(),
        off: false,
    });
    let built = build_request(&d, &env(), &mine).unwrap();
    assert_eq!(header(&built, "authorization"), Some("Bearer my-token"));
    assert_eq!(built.applied.whose, auth::Whose::Mine);
    assert_eq!(built.replaced, ["Authorization"]);
    assert_eq!(
        built
            .headers
            .iter()
            .filter(|(h, _)| h.eq_ignore_ascii_case("authorization"))
            .count(),
        1
    );
}

#[test]
fn no_credential_anywhere_sends_none() {
    let mut e = env();
    e.schemes.clear();
    let built = build_request(&draft(), &e, &mine()).unwrap();
    assert_eq!(built.applied.whose, auth::Whose::None);
    assert_eq!(header(&built, "authorization"), None);
    let mut d = draft();
    d.auth = ApiAuthChoice::None;
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert_eq!(header(&built, "authorization"), None);
}

#[test]
fn query_and_cookie_keys_replace_what_was_typed() {
    let mut e = env();
    e.schemes.insert("key".into(), "k1".into());
    e.schemes.insert("sid".into(), "s1".into());
    let mut d = draft();
    d.params.push(ApiParamValue {
        send_anyway: true,
        off: false,
        ..param(ApiParamIn::Query, "api_key", "typed")
    });
    d.auth = ApiAuthChoice::Scheme {
        scheme: "key".into(),
    };
    let built = build_request(&d, &e, &mine()).unwrap();
    assert_eq!(built.url.query(), Some("expand=posts&api_key=k1"));
    assert_eq!(built.replaced, ["query:api_key"]);
    let mut d = draft();
    d.params.push(ApiParamValue {
        send_anyway: true,
        off: false,
        ..param(ApiParamIn::Cookie, "theme", "dark")
    });
    d.auth = ApiAuthChoice::Scheme {
        scheme: "sid".into(),
    };
    let built = build_request(&d, &e, &mine()).unwrap();
    assert_eq!(header(&built, "cookie"), Some("theme=dark; sid=s1"));
}

#[test]
fn a_secret_is_masked_as_it_goes_on_the_request_line_too() {
    let mut e = env();
    e.schemes.insert("key".into(), "a/b= c".into());
    let mut mine = mine();
    mine.variables.secret.insert("user".into(), "u/v= w".into());
    let mut d = draft();
    d.auth = ApiAuthChoice::Scheme {
        scheme: "key".into(),
    };
    let built = build_request(&d, &e, &mine).unwrap();
    let line = built.url.as_string();
    // Encoded as a query value and as a path segment.
    assert!(line.contains("api_key=a%2Fb%3D+c"), "{line}");
    assert!(line.contains("/u%2Fv%3D%20w"), "{line}");
    let masked = mask(&line, &built.secrets);
    for form in [
        "a/b= c",
        "a%2Fb%3D+c",
        "u/v= w",
        "u%2Fv%3D%20w",
        "a%2Fb",
        "u%2Fv",
    ] {
        assert!(!masked.contains(form), "{form} in {masked}");
    }
}

#[test]
fn variables_follow_the_order_and_secret_ones_are_masked() {
    let mut mine = mine();
    mine.variables
        .secret
        .insert("user".into(), "secret-user".into());
    mine.variables.environment.values = [("user".to_owned(), json!("my-user"))].into();
    let built = build_request(&draft(), &env(), &mine).unwrap();
    assert!(built.url.path().ends_with("/secret-user"));
    assert!(built.secrets.contains(&"secret-user".to_owned()));
    assert_eq!(mask("/users/secret-user", &built.secrets), "/users/•••");
    mine.variables.secret.clear();
    let built = build_request(&draft(), &env(), &mine).unwrap();
    assert!(built.url.path().ends_with("/my-user"));
}

#[test]
fn an_unknown_variable_refuses_the_send_and_names_it() {
    let mut d = draft();
    d.params[1].value = "{{nope}}".into();
    let e = build_request(&d, &env(), &mine()).err().unwrap();
    assert_eq!(e.field, "variables");
    assert!(e.message.contains("nope"));
}

#[test]
fn a_field_the_spec_removed_is_sent_only_when_ticked() {
    let mut d = draft();
    d.params.push(param(ApiParamIn::Query, "gone", "x"));
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert_eq!(built.url.query(), Some("expand=posts"));
    d.params.last_mut().unwrap().send_anyway = true;
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert_eq!(built.url.query(), Some("expand=posts&gone=x"));
}

#[test]
fn a_request_outside_the_spec_keeps_its_typed_path_and_its_checks() {
    let mut d = draft();
    d.endpoint = None;
    d.path = Some("/health".into());
    d.params.clear();
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert_eq!(built.url.as_string(), "https://api.example/v1/health");
    assert_eq!(built.endpoint, "/health");
    d.path = Some("/../admin".into());
    assert_eq!(
        build_request(&d, &env(), &mine()).err().unwrap().field,
        "request.path"
    );
}

#[test]
fn refused_headers_are_refused_wherever_they_are_typed() {
    let mut d = draft();
    d.headers.push(ApiHeaderValue {
        name: "Host".into(),
        value: "evil.example".into(),
        off: false,
    });
    assert!(build_request(&d, &env(), &mine()).is_err());
    let mut d = draft();
    d.params
        .push(param(ApiParamIn::Header, "X-Trace", "a\r\nInjected: 1"));
    assert!(build_request(&d, &env(), &mine()).is_err());
}

#[test]
fn bodies_carry_their_media_type() {
    let mut d = draft();
    d.method = Some("POST".into());
    d.endpoint = None;
    d.path = Some("/users".into());
    d.params.clear();
    d.headers.push(ApiHeaderValue {
        name: "Content-Type".into(),
        value: "text/plain".into(),
        off: false,
    });
    d.body = Some(ApiBody {
        file: None,
        graphql: None,
        media_type: "application/json".into(),
        text: r#"{"name":"{{user}}"}"#.into(),
        form: Vec::new(),
    });
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert_eq!(
        built.body,
        [Piece::Bytes(br#"{"name":"shared-user"}"#.to_vec())]
    );
    assert_eq!(header(&built, "content-type"), Some("application/json"));
    d.body = Some(ApiBody {
        file: None,
        graphql: None,
        media_type: "application/x-www-form-urlencoded".into(),
        text: String::new(),
        form: vec![ApiFormField {
            off: false,
            file: None,
            name: "a".into(),
            value: "1 2".into(),
        }],
    });
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert_eq!(built.body, [Piece::Bytes(b"a=1+2".to_vec())]);
    d.body = Some(ApiBody {
        file: None,
        graphql: None,
        media_type: "text/plain".into(),
        text: "x".repeat(build::MAX_BODY + 1),
        form: Vec::new(),
    });
    assert_eq!(
        build_request(&d, &env(), &mine()).err().unwrap().field,
        "request.body"
    );
}

#[test]
fn files_and_graphql_bodies_are_built_and_a_gone_file_is_refused() {
    use crate::tools::api::requests::{ApiFileRef, ApiGraphql};
    use crate::tools::api::uploads::Ready;
    let mut d = draft();
    d.method = Some("POST".into());
    d.endpoint = None;
    d.path = Some("/users".into());
    d.params.clear();
    let mut mine = mine();
    let pic = Ready {
        path: "/uploads/u1".into(),
        name: "pic.png".into(),
        media_type: "image/png".into(),
        size: 5 * 1024 * 1024,
    };
    mine.files.insert("u1".into(), pic.clone());
    let file = |id: &str| ApiFileRef {
        upload_id: Some(id.into()),
        file_name: "pic.png".into(),
        size: 0,
    };

    // A binary body is the file, with its media type; it does not count to the 1 MiB.
    d.body = Some(ApiBody {
        media_type: String::new(),
        text: String::new(),
        form: Vec::new(),
        file: Some(file("u1")),
        graphql: None,
    });
    let built = build_request(&d, &env(), &mine).unwrap();
    assert_eq!(built.body, [Piece::File(pic.clone())]);
    assert_eq!(header(&built, "content-type"), Some("image/png"));

    // Multipart: text parts and a file part.
    d.body = Some(ApiBody {
        media_type: "multipart/form-data".into(),
        text: String::new(),
        form: vec![
            ApiFormField {
                off: false,
                name: "who".into(),
                value: "{{user}}".into(),
                file: None,
            },
            ApiFormField {
                off: false,
                name: "pic".into(),
                value: String::new(),
                file: Some(file("u1")),
            },
        ],
        file: None,
        graphql: None,
    });
    let built = build_request(&d, &env(), &mine).unwrap();
    let [Piece::Bytes(head), Piece::File(sent), Piece::Bytes(_)] = &built.body[..] else {
        panic!("{:?}", built.body);
    };
    assert_eq!(sent, &pic);
    let head = String::from_utf8_lossy(head);
    assert!(head.contains("shared-user"), "{head}");
    assert!(head.contains("filename=\"pic.png\""), "{head}");

    // A file no longer on the server (or another session's) is refused where it is named.
    d.body.as_mut().unwrap().form[1].file = Some(file("gone"));
    assert_eq!(
        build_request(&d, &env(), &mine).err().unwrap().field,
        "request.body.form.1.file"
    );

    // GraphQL: the query and variables as JSON, variables resolved; not an object is refused.
    d.body = Some(ApiBody {
        media_type: String::new(),
        text: String::new(),
        form: Vec::new(),
        file: None,
        graphql: Some(ApiGraphql {
            query: "query { user(name: \"{{user}}\") { id } }".into(),
            variables: r#"{"n": "{{user}}"}"#.into(),
            ..ApiGraphql::default()
        }),
    });
    let built = build_request(&d, &env(), &mine).unwrap();
    let [Piece::Bytes(sent)] = &built.body[..] else {
        panic!("{:?}", built.body);
    };
    let sent: Value = serde_json::from_slice(sent).unwrap();
    assert_eq!(
        sent,
        json!({ "query": "query { user(name: \"shared-user\") { id } }", "variables": { "n": "shared-user" } })
    );
    assert_eq!(header(&built, "content-type"), Some("application/json"));
    d.body.as_mut().unwrap().graphql.as_mut().unwrap().variables = "[1]".into();
    assert_eq!(
        build_request(&d, &env(), &mine).err().unwrap().field,
        "request.body.graphql.variables"
    );
}

#[test]
fn a_saved_body_keeps_no_upload_id() {
    use crate::tools::api::requests::ApiFileRef;
    let f = ApiFileRef {
        upload_id: Some("u1".into()),
        file_name: "a.bin".into(),
        size: 3,
    };
    let body = ApiBody {
        media_type: "multipart/form-data".into(),
        text: String::new(),
        form: vec![ApiFormField {
            off: false,
            name: "a".into(),
            value: String::new(),
            file: Some(f.clone()),
        }],
        file: Some(f),
        graphql: None,
    }
    .without_uploads();
    assert_eq!(body.file.unwrap().upload_id, None);
    assert_eq!(body.form[0].file.as_ref().unwrap().upload_id, None);
    assert_eq!(body.form[0].file.as_ref().unwrap().file_name, "a.bin");
}

#[test]
fn a_moved_endpoint_is_sent_to_its_new_path() {
    let mut moved = spec();
    let item = moved["paths"]["/users/{id}"].take();
    moved["paths"] = json!({ "/people/{id}": item });
    let mut mine = mine();
    mine.spec = Some(Arc::new(moved.clone()));
    // Saved against the old spec: its basis names the operationId.
    let mut saved = ApiItem {
        id: "r1".into(),
        kind: ApiItemKind::Request,
        name: "x".into(),
        protocol: Default::default(),
        parent: None,
        endpoint: Some("GET /users/{}".into()),
        method: Some("GET".into()),
        path: Some("/users/{id}".into()),
        params: Vec::new(),
        headers: Vec::new(),
        body: None,
        auth: ApiAuthChoice::Inherit,
        variables: BTreeMap::new(),
        timeout_ms: None,
        settings: None,
        after: Vec::new(),
        scripts: None,
        notes: None,
        tags: Vec::new(),
        from_sample: None,
        wsdl: None,
        websocket: None,
        position: None,
        basis: None,
        etag: String::new(),
        created_at: 0,
        updated_at: 0,
    };
    saved.basis = marks::basis(Some(&spec()), &saved);
    mine.items.insert("r1".into(), saved);
    let mut d = draft();
    d.id = Some("r1".into());
    let built = build_request(&d, &env(), &mine).unwrap();
    assert_eq!(built.url.path(), "/v1/people/shared-user");
    assert_eq!(
        built.endpoint,
        document::endpoint_key("get", "/people/{id}")
    );
}

#[test]
fn held_bodies_are_read_back_and_forgotten() {
    let held = Held::default();
    let id = held.keep(Arc::new(vec![1, 2, 3]));
    assert_eq!(held.get(&id).as_deref(), Some(&vec![1, 2, 3]));
    assert!(held.get("nope").is_none());
}

#[test]
fn a_person_runs_at_most_four_sends_on_one_api() {
    let flights: Vec<Flight> = (0..MAX_IN_FLIGHT)
        .map(|_| Flight::start("u-flight", "p").unwrap())
        .collect();
    let refused = Flight::start("u-flight", "p").err().unwrap();
    assert_eq!(refused.code, Code::ResourceExhausted);
    assert!(Flight::start("u-flight", "other").is_ok());
    drop(flights);
    assert!(Flight::start("u-flight", "p").is_ok());
}

#[test]
fn a_draft_rule_whose_name_is_no_variable_refuses_the_send() {
    let mut d = draft();
    d.after = Some(vec![crate::tools::api::rules::ApiAfterRule::SetVariable {
        name: "{{x}}".into(),
        expression: ".status".into(),
        secret: true,
    }]);
    let e = build_request(&d, &env(), &mine()).err().unwrap();
    assert_eq!(e.field, "request.after.0.name");
}

#[test]
fn an_extra_scheme_hides_the_spec_scheme_of_its_name_and_owns_its_dotted_names() {
    let mut mine = mine();
    mine.extra = serde_json::from_value(json!([
        { "type": "jwtBearer", "name": "bearerAuth", "algorithm": "HS256" },
        { "type": "awsSigV4", "name": "key", "region": "eu-west-1", "service": "s3" },
    ]))
    .unwrap();
    let mut e = env();
    e.schemes
        .insert("bearerAuth.privateKey".into(), "x".repeat(40));
    // The spec's bearerAuth is hidden: the API's token is not sent, a JWT signed with its key is.
    let built = build_request(&draft(), &e, &mine).unwrap();
    let auth = header(&built, "authorization").unwrap();
    assert!(
        auth.starts_with("Bearer ") && auth != "Bearer api-token",
        "{auth}"
    );
    assert!(built.secrets.contains(&"x".repeat(40)));
    assert!(built.sign.is_none());
    // A spec scheme named `key.anything` would read the parts of the extra scheme `key`.
    let mut root = spec();
    root["components"]["securitySchemes"]["key.v2"] = json!({ "type": "http", "scheme": "bearer" });
    mine.spec = Some(Arc::new(root));
    let mut d = draft();
    d.auth = ApiAuthChoice::Scheme {
        scheme: "key.v2".into(),
    };
    let refused = build_request(&d, &e, &mine).err().unwrap();
    assert_eq!(refused.field, "request.auth.scheme");
    // AWS signs later, once the request is whole: nothing is added yet.
    e.schemes.insert("key.accessKeyId".into(), "id-1".into());
    e.schemes
        .insert("key.secretAccessKey".into(), "s".repeat(40));
    d.auth = ApiAuthChoice::Scheme {
        scheme: "key".into(),
    };
    let built = build_request(&d, &e, &mine).unwrap();
    assert!(built.sign.is_some());
    assert_eq!(header(&built, "authorization"), None);
    assert!(built.secrets.contains(&"id-1".to_owned()));
}

#[test]
fn the_headers_a_send_adds_are_told_masked_and_with_where_they_come_from() {
    let mut mine = mine();
    let folder = ApiItem {
        id: "f".into(),
        kind: ApiItemKind::Folder,
        name: "f".into(),
        protocol: Default::default(),
        parent: None,
        endpoint: None,
        method: None,
        path: None,
        params: Vec::new(),
        headers: vec![ApiHeaderValue {
            name: "X-Team".into(),
            value: "{{s}}!".into(),
            off: false,
        }],
        body: None,
        auth: ApiAuthChoice::Inherit,
        variables: BTreeMap::new(),
        timeout_ms: None,
        settings: None,
        after: Vec::new(),
        scripts: None,
        notes: None,
        tags: Vec::new(),
        from_sample: None,
        wsdl: None,
        websocket: None,
        position: None,
        basis: None,
        etag: String::new(),
        created_at: 0,
        updated_at: 0,
    };
    mine.items.insert("f".into(), folder);
    mine.variables.secret.insert("s".into(), "my-secret".into());
    let mut d = draft();
    d.parent = Some("f".into());
    d.headers.push(ApiHeaderValue {
        name: "X-Own".into(),
        value: "1".into(),
        off: false,
    });
    d.body = Some(ApiBody {
        media_type: "text/plain".into(),
        text: "abc".into(),
        form: Vec::new(),
        file: None,
        graphql: None,
    });
    let built = build_request(&d, &env(), &mine).unwrap();
    let jar = [("sid".to_owned(), "1".to_owned())];
    let added = added_headers(&d, &built, &jar);
    let mut rows: Vec<_> = added
        .iter()
        .map(|h| (h.name.as_str(), h.value.as_deref().unwrap_or("?"), h.from))
        .collect();
    rows.sort_by_key(|r| r.0);
    let version = concat!("Mightyconsole/", env!("CARGO_PKG_VERSION"));
    assert_eq!(
        rows,
        [
            ("Authorization", MASK, ApiHeaderFrom::Credential),
            ("Content-Length", "3", ApiHeaderFrom::Server),
            ("Content-Type", "text/plain", ApiHeaderFrom::Body),
            ("Cookie", "sid=1", ApiHeaderFrom::Cookies),
            ("Host", "api.example", ApiHeaderFrom::Server),
            ("User-Agent", version, ApiHeaderFrom::Server),
            ("X-Team", "•••!", ApiHeaderFrom::Folder),
        ]
    );
}

#[test]
fn a_secret_in_a_typed_path_or_a_query_as_typed_is_masked() {
    let mut mine = mine();
    mine.variables.secret.insert("s".into(), "a b/ç".into());
    let mut d = draft();
    (d.endpoint, d.path) = (None, Some("/x/{{s}}".into()));
    d.params = vec![param(ApiParamIn::Query, "q", "{{s}}")];
    d.settings = Some(crate::tools::api::requests::ApiRequestSettings {
        encode_url: Some(false),
        ..Default::default()
    });
    let built = build_request(&d, &env(), &mine).unwrap();
    assert_eq!(built.url.path_query, "/v1/x/a%20b%2F%C3%A7?q=a%20b/%C3%A7");
    assert_eq!(built.endpoint, "/x/{{s}}", "the audit keeps the name");
    assert_eq!(
        Shown::of("GET", &built, "HTTP/1.1").line,
        "GET /v1/x/•••?q=••• HTTP/1.1"
    );
    d.settings.as_mut().unwrap().max_redirects = Some(21);
    let refused = build_request(&d, &env(), &mine).err().unwrap();
    assert_eq!(refused.field, "request.settings.maxRedirects");
}

#[test]
fn a_form_row_that_is_off_and_a_header_left_out_are_not_sent() {
    use crate::tools::api::requests::ApiRequestSettings;
    let row = |name: &str, off| ApiFormField {
        name: name.into(),
        value: "1".into(),
        file: None,
        off,
    };
    let mut d = draft();
    d.body = Some(ApiBody {
        media_type: "application/x-www-form-urlencoded".into(),
        text: String::new(),
        form: vec![row("a", false), row("b", true)],
        file: None,
        graphql: None,
    });
    let leave = |names: &[&str]| {
        Some(ApiRequestSettings {
            leave_out: Some(names.iter().map(|n| n.to_string()).collect()),
            ..Default::default()
        })
    };
    d.settings = leave(&["content-type", "User-Agent"]);
    let built = build_request(&d, &env(), &mine()).unwrap();
    assert_eq!(built.body, [Piece::Bytes(b"a=1".to_vec())]);
    assert_eq!(header(&built, "content-type"), None);
    assert_eq!(header(&built, "user-agent"), None);
    d.body.as_mut().unwrap().media_type = "multipart/form-data".into();
    let built = build_request(&d, &env(), &mine()).unwrap();
    let [Piece::Bytes(sent)] = &built.body[..] else {
        panic!("one piece of text")
    };
    assert!(!String::from_utf8_lossy(sent).contains("name=\"b\""));
    // The credential is chosen on Auth, and HTTP needs the others.
    for name in ["Authorization", "Host", "Content-Length"] {
        d.settings = leave(&[name]);
        let refused = build_request(&d, &env(), &mine()).err().unwrap();
        assert_eq!(refused.field, "request.settings.leaveOut", "{name}");
    }
}

#[test]
fn a_question_is_found_wherever_a_send_would_ask_it() {
    let mut d = draft();
    d.params[1].value = "{{?Which one}}".into();
    d.variables.insert("who".into(), json!("{{?Who}}"));
    d.headers.push(ApiHeaderValue {
        name: "X-Who".into(),
        value: "{{who}}".into(),
        off: false,
    });
    d.headers.push(ApiHeaderValue {
        name: "X-Off".into(),
        value: "{{?Not this}}".into(),
        off: true,
    });
    let mut mine = mine();
    let mut asked = used(&d, &mine).asks;
    asked.sort();
    assert_eq!(asked, ["Which one", "Who"]);
    let e = all_answered([&d], &mine).unwrap_err();
    assert_eq!(e.field, "answers");
    let answer = |value: &str, hide| ApiAnswer {
        value: value.into(),
        hide,
    };
    mine.answers = Arc::new(BTreeMap::from([
        ("Which one".to_owned(), answer("", false)),
        ("Who".to_owned(), answer("{{user}}", true)),
    ]));
    all_answered([&d], &mine).unwrap();
    let built = build_request(&d, &env(), &mine).unwrap();
    // An answer is text, and masked when the person hides it.
    assert_eq!(header(&built, "x-who"), Some("{{user}}"));
    assert!(built.secrets.contains(&"{{user}}".to_owned()));
}

#[test]
fn a_reconnect_confirms_no_vault_reference() {
    let input = |reconnect: bool| -> ApiSendInput {
        serde_json::from_value(json!({ "connId": "c", "environment": "dev",
            "acceptedReferences": ["vault:corp/a#b"], "answers": { "q": { "value": "v", "hide": true } },
            "request": { "kind": "request", "name": "r", "method": "GET", "path": "/", "params": [],
                "headers": [], "auth": { "kind": "none" }, "variables": {},
                "settings": { "reconnect": reconnect } } }))
        .unwrap()
    };
    assert!(to_reopen(&input(false)).is_none());
    let again = to_reopen(&input(true)).unwrap();
    assert_eq!(again.accepted_references, None);
    assert!(again.answers.is_some());
}
