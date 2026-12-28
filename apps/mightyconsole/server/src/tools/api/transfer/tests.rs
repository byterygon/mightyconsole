use serde_json::json;

use super::export::{ApiExportFormat, Export};
use super::*;

fn spec() -> Value {
    let op = json!({ "responses": {} });
    json!({ "openapi": "3.0.3", "info": { "title": "t", "version": "1" }, "paths": {
        "/users/{id}": { "get": op },
        "/payments": { "post": op },
    } })
}

fn environments() -> Vec<ApiEnvironmentTarget> {
    [
        json!({ "id": "dev", "name": "Dev", "baseUrl": "https://dev.example/v1" }),
        json!({ "id": "stg", "name": "Staging", "baseUrl": "https://stg.example/v1",
                "variables": { "region": "eu" } }),
    ]
    .into_iter()
    .map(|e| serde_json::from_value(e).unwrap())
    .collect()
}

/// `read` imported into Staging over the rows already there.
fn import_over(items: &mut Items, read: Imported, prefs: &Prefs) -> Applied {
    let spec = spec();
    let to = Destination {
        environments: environments(),
        environment: Some("stg".into()),
        shared: environments()[1].variables.clone(),
        spec: Some(&spec),
        prefs,
        secrets: BTreeSet::new(),
    };
    apply(items, read, &to, 1).unwrap()
}

fn import(read: Imported) -> (Items, Applied) {
    let mut items = Items::new();
    let applied = import_over(&mut items, read, &Prefs::default());
    (items, applied)
}

fn all(items: &Items) -> Vec<ApiItem> {
    let mut all: Vec<ApiItem> = requests::decode_all(items).unwrap().into_values().collect();
    all.sort_by(|a, b| a.name.cmp(&b.name));
    all
}

fn named(items: &Items, name: &str) -> ApiItem {
    all(items)
        .into_iter()
        .find(|i| i.name == name)
        .unwrap_or_else(|| panic!("no item {name}"))
}

fn secret(applied: &Applied, name: &str) -> Option<String> {
    let field = secret_field("stg", name);
    let found = applied.secrets.iter().find(|(f, _)| *f == field);
    found.map(|(_, v)| v.clone())
}

const JWT: &str = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlLWJ5dGVz";

#[test]
fn a_postman_collection_with_its_environment() {
    let collection = json!({
        "info": { "name": "p", "schema": "…/v2.1.0/collection.json" },
        "variable": [{ "key": "page", "value": "2" }],
        "event": [{ "listen": "prerequest", "script": { "exec": ["const a = 1;", "pm.vault.get(a)"] } }],
        "item": [{ "name": "Users", "item": [
            { "name": "Get", "event": [{ "listen": "test", "script": { "exec": "t()" } }],
              "request": {
                "method": "get",
                "auth": { "type": "bearer", "bearer": [{ "key": "token", "value": "auth-secret" }] },
                "header": [
                    { "key": "X-Api-Key", "value": "typed-key" },
                    { "key": "X-Off", "value": "1", "disabled": true },
                    { "key": "Host", "value": "dev.example" },
                    { "key": "X-Id", "value": "{{$guid}}" }],
                "url": { "raw": "{{baseUrl}}/users/:id?page={{page}}&off=1",
                    "query": [{ "key": "page", "value": "{{page}}" },
                              { "key": "off", "value": "1", "disabled": true }],
                    "variable": [{ "key": "id", "value": "42" }] } } }] },
            { "name": "Pay", "request": { "method": "POST", "url": "{{baseUrl}}/payments",
                "header": [{ "key": "Content-Type", "value": "application/json" }],
                "body": { "mode": "raw", "raw": "{\"amount\": 1}" } } }],
    });
    let environment = json!({ "values": [
        { "key": "tenant", "value": "acme", "enabled": true },
        { "key": "cardToken", "value": "tok", "type": "secret" },
        { "key": "bad name", "value": "x" }] });
    let read = read_postman(
        &collection.to_string(),
        Some(&environment.to_string()),
        None,
    )
    .unwrap();
    let (items, applied) = import(read);
    let out = &applied.output;
    assert_eq!(
        (out.requests, out.folders, out.matched, out.not_in_spec),
        (2, 2, 2, 0)
    );
    assert_eq!(
        (out.dropped.scripts, out.dropped.tests, out.dropped.auth),
        (0, 0, 1)
    );
    // Scripts wait to be turned on; the collection's are on a folder around it.
    let off = |before: &str, after: &str| {
        Some(ApiScripts {
            before: before.into(),
            after: after.into(),
            on: false,
        })
    };
    let whole = named(&items, "p");
    assert_eq!(whole.scripts, off("const a = 1;\npm.vault.get(a)", ""));
    assert_eq!(named(&items, "Users").parent, Some(whole.id.clone()));
    assert_eq!(named(&items, "Get").scripts, off("", "t()"));
    assert_eq!(
        out.scripts,
        [
            ApiImportScript {
                id: whole.id,
                name: "p".into(),
                uses: vec!["pm.vault".into()],
            },
            ApiImportScript {
                id: named(&items, "Get").id,
                name: "Get".into(),
                uses: vec![],
            }
        ]
    );
    // The collection's variable is for every environment, the environment's for Staging.
    assert_eq!(applied.variables["*"].values["page"], "2");
    assert_eq!(applied.variables["stg"].values["tenant"], "acme");
    assert_eq!((out.variables, out.variables_left_out), (2, 1));
    assert_eq!(secret(&applied, "cardToken").as_deref(), Some("tok"));
    assert_eq!(secret(&applied, "X-Api-Key").as_deref(), Some("typed-key"));

    let get = named(&items, "Get");
    assert_eq!(
        get.parent.as_deref(),
        Some(named(&items, "Users").id.as_str())
    );
    assert_eq!(get.endpoint.as_deref(), Some("GET /users/{}"));
    assert_eq!(get.method.as_deref(), Some("GET"));
    let params: Vec<_> = get
        .params
        .iter()
        .map(|p| (p.name.as_str(), p.value.as_str()))
        .collect();
    assert_eq!(params, [("id", "42"), ("page", "{{page}}"), ("off", "1")]);
    assert_eq!(
        get.params.iter().map(|p| p.off).collect::<Vec<_>>(),
        [false, false, true]
    );
    let headers: Vec<_> = get
        .headers
        .iter()
        .map(|h| (h.name.as_str(), h.value.as_str()))
        .collect();
    assert_eq!(
        headers,
        [
            ("X-Api-Key", "{{X-Api-Key}}"),
            ("X-Off", "1"),
            ("X-Id", "{{$guid}}")
        ]
    );
    assert!(get.headers[1].off, "a row that is off stays off");
    let pay = named(&items, "Pay");
    assert!(pay.headers.is_empty(), "the type is the body's");
    assert_eq!(pay.body.unwrap().media_type, "application/json");
    assert!(!format!("{:?}", all(&items)).contains("auth-secret"));
}

#[test]
fn a_file_field_with_several_files_keeps_them_all() {
    let collection = json!({
        "info": { "name": "p", "schema": "…/v2.1.0/collection.json" },
        "item": [{ "name": "Up", "request": { "method": "POST", "url": "{{baseUrl}}/files",
            "body": { "mode": "formdata", "formdata": [
                { "key": "docs", "type": "file", "src": ["/tmp/a.pdf", "/tmp/b.pdf"] },
                { "key": "one", "type": "file", "src": "/tmp/c.pdf" },
                { "key": "note", "value": "x" }] } } }],
    });
    let (items, applied) = import(read_postman(&collection.to_string(), None, None).unwrap());
    assert_eq!(applied.output.dropped.files, 3);
    let form = named(&items, "Up").body.unwrap().form;
    let rows: Vec<_> = form
        .iter()
        .map(|f| {
            (
                f.name.as_str(),
                f.file.as_ref().map(|f| f.file_name.as_str()),
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            ("docs", Some("a.pdf")),
            ("docs", Some("b.pdf")),
            ("one", Some("c.pdf")),
            ("note", None)
        ]
    );
}

/// A row that is off is kept, so its token must go to the secret store as any other does.
#[test]
fn a_token_in_a_row_that_is_off_is_no_plain_text() {
    let collection = json!({
        "info": { "name": "p", "schema": "…/v2.1.0/collection.json" },
        "item": [{ "name": "Get", "request": { "method": "GET", "url": "{{baseUrl}}/users/1",
            "header": [{ "key": "Authorization", "value": format!("Bearer {JWT}"), "disabled": true }] } }],
    });
    let (items, applied) = import(read_postman(&collection.to_string(), None, None).unwrap());
    assert_eq!(secret(&applied, "Authorization").as_deref(), Some(JWT));
    let get = named(&items, "Get");
    assert!(get.headers[0].off);
    assert_eq!(get.headers[0].value, "Bearer {{Authorization}}");
}

#[test]
fn a_har_keeps_no_session_or_token_in_plain_text() {
    let request = |url: &str| {
        json!({ "method": "GET", "url": url, "headers": [
            { "name": ":authority", "value": "dev.example" },
            { "name": "sec-ch-ua", "value": "x" },
            { "name": "Accept-Encoding", "value": "br" },
            { "name": "Cookie", "value": "session=s3cr3t" },
            { "name": "Authorization", "value": format!("Bearer {JWT}") }] })
    };
    let har = json!({ "log": { "entries": [
        { "_resourceType": "xhr", "request": request("https://dev.example/v1/users/7") },
        { "_resourceType": "fetch", "request": request("https://dev.example/v1/users/8") },
        { "_resourceType": "image", "request": request("https://dev.example/v1/a.png") },
        { "request": { "method": "GET", "url": "data:text/plain,x", "headers": [] } }] } });
    let (items, applied) = import(read(&har.to_string()).unwrap());
    assert_eq!(
        (applied.output.requests, applied.output.dropped.entries),
        (2, 2)
    );
    assert_eq!(applied.output.matched, 2);
    // One value, one variable, whichever request it came in.
    assert_eq!(applied.secrets.len(), 2);
    assert_eq!(
        secret(&applied, "Cookie").as_deref(),
        Some("session=s3cr3t")
    );
    assert_eq!(secret(&applied, "Authorization").as_deref(), Some(JWT));
    for item in all(&items) {
        let headers: Vec<_> = item.headers.iter().map(|h| h.value.as_str()).collect();
        assert_eq!(headers, ["{{Cookie}}", "Bearer {{Authorization}}"]);
        assert!(detect::scan(&item).is_empty());
    }
}

#[test]
fn insomnia_v4_and_v5() {
    let v4 = json!({ "_type": "export", "__export_format": 4, "resources": [
        { "_id": "wrk", "_type": "workspace", "parentId": null, "name": "w" },
        { "_id": "env", "_type": "environment", "parentId": "wrk", "data": { "base_url": "x" } },
        { "_id": "sub", "_type": "environment", "parentId": "env", "name": "Staging",
          "data": { "n": 3 } },
        { "_id": "req", "_type": "request", "parentId": "grp", "name": "Get", "method": "GET",
          "url": "{{ _.base_url }}/users/{{ _.id }}", "preRequestScript": "x",
          "authentication": { "type": "bearer", "token": "auth-secret" },
          "parameters": [{ "name": "q", "value": "1" }, { "name": "off", "disabled": true }] },
        { "_id": "grp", "_type": "request_group", "parentId": "wrk", "name": "Users" },
        { "_id": "jar", "_type": "cookie_jar", "parentId": "grp" }] });
    let (items, applied) = import(read(&v4.to_string()).unwrap());
    let out = &applied.output;
    assert_eq!((out.requests, out.folders, out.matched), (1, 1, 1));
    assert_eq!(
        (out.dropped.auth, out.dropped.scripts, out.dropped.entries),
        (1, 1, 1)
    );
    assert_eq!(applied.variables["*"].values["base_url"], "x");
    assert_eq!(applied.variables["stg"].values["n"], 3, "its type stays");
    let get = named(&items, "Get");
    assert_eq!(get.params[0].value, "{{id}}");
    assert!(!get.params[1].off && get.params[2].off);
    assert!(get.parent.is_some());

    let v5 = "type: collection.insomnia.rest/5.0\nname: w\ncollection:\n  - name: Users\n    \
              children:\n      - name: Pay\n        method: POST\n        url: '{{ _.base }}/payments'\n        \
              body:\n          mimeType: application/json\n          text: '{}'\nenvironments:\n  \
              data:\n    base: y\n  subEnvironments:\n    - name: Nowhere\n      data:\n        a: b\n";
    let (items, applied) = import(read(v5).unwrap());
    let out = &applied.output;
    assert_eq!((out.requests, out.folders, out.matched), (1, 1, 1));
    assert_eq!(applied.variables["*"].values["base"], "y");
    assert_eq!(out.variables_left_out, 1, "no environment of that name");
    assert_eq!(named(&items, "Pay").body.unwrap().text, "{}");
}

#[test]
fn a_bruno_collection() {
    let bruno = json!({ "name": "b", "version": "1", "items": [
        { "type": "folder", "name": "Users", "items": [
            { "type": "http-request", "name": "Get", "request": {
                "method": "GET", "url": "{{baseUrl}}/users/:id?q=1",
                "params": [{ "name": "q", "value": "1", "type": "query", "enabled": true },
                           { "name": "id", "value": "9", "type": "path" }],
                "headers": [{ "name": "X-A", "value": "1", "enabled": false }],
                "auth": { "mode": "basic" }, "assertions": [{ "name": "res.status" }],
                "body": { "mode": "none" } } }] },
        { "type": "js", "name": "lib" }],
        "environments": [{ "name": "Staging", "variables": [
            { "name": "region2", "value": "eu", "enabled": true },
            { "name": "token", "value": "", "secret": true }] }] });
    let (items, applied) = import(read(&bruno.to_string()).unwrap());
    let out = &applied.output;
    assert_eq!((out.requests, out.folders, out.matched), (1, 1, 1));
    assert_eq!(
        (out.dropped.auth, out.dropped.tests, out.dropped.entries),
        (1, 1, 1)
    );
    assert_eq!(out.secrets_to_set, ["token"]);
    assert_eq!(applied.variables["stg"].values["region2"], "eu");
    let get = named(&items, "Get");
    assert_eq!(get.params.len(), 2);
    assert!(get.headers[0].off);
}

#[test]
fn what_is_not_a_known_file_is_refused() {
    for file in [
        "hello",
        "{}",
        "[1]",
        r#"{"info":{},"item":[]}"#,
        r#"{"format":"mightyconsole.api-requests","version":2,"requests":[]}"#,
        r#"{"__export_format":2,"resources":[]}"#,
        "type: spec.insomnia.rest/5.0",
    ] {
        assert!(read(file).is_err(), "{file}");
    }
    assert!(read_postman("{}", None, None).is_err());
}

#[test]
fn names_stay_unique_and_deep_folders_become_names() {
    let mut deep = json!({ "name": "r", "request": { "method": "GET", "url": "/health" } });
    for n in (0..6).rev() {
        deep = json!({ "name": format!("f{n}"), "item": [deep] });
    }
    let collection = json!({ "info": {}, "item": [deep] }).to_string();
    let read = |c: &str| read_postman(c, None, None).unwrap();
    let (mut items, first) = import(read(&collection));
    assert_eq!((first.output.folders, first.output.requests), (4, 1));
    assert_eq!(named(&items, "f4 / f5 / r").endpoint, None);
    let again = import_over(&mut items, read(&collection), &Prefs::default());
    assert_eq!(again.output.folders, 4);
    assert!(all(&items).iter().any(|i| i.name == "f0 (2)"));
}

#[test]
fn my_variables_are_not_replaced_and_too_many_secrets_import_nothing() {
    let mut prefs = Prefs::default();
    let mine = prefs.variables.entry("stg".into()).or_default();
    mine.insert("tenant".into(), "mine".into());
    let file = json!({ "format": "mightyconsole.api-requests", "version": 1, "requests": [],
        "variables": { "Staging": { "tenant": "theirs" } } });
    let mut items = Items::new();
    let applied = import_over(&mut items, read(&file.to_string()).unwrap(), &prefs);
    assert_eq!((applied.output.variables, applied.output.kept_mine), (0, 1));
    assert!(applied.variables.is_empty());

    let rows: Vec<_> = (0..=MAX_PER_PERSON)
        .map(|n| json!({ "key": format!("s{n}"), "value": "v", "type": "secret" }))
        .collect();
    let collection = json!({ "info": {}, "item": [], "variable": rows }).to_string();
    let read = read_postman(&collection, None, None).unwrap();
    let to = Destination {
        environments: environments(),
        environment: Some("stg".into()),
        shared: environments()[1].variables.clone(),
        spec: None,
        prefs: &prefs,
        secrets: BTreeSet::new(),
    };
    assert!(matches!(
        apply(&mut items, read, &to, 1),
        Err(MineError::Full(_))
    ));
}

/// My requests as an export gathers them.
fn exported<'a>(
    items: &Items,
    environments: &'a [ApiEnvironmentTarget],
    variables: &'a BTreeMap<String, Values>,
) -> Export<'a> {
    Export {
        api: "Pay/ments",
        environments,
        environment: Some("stg"),
        shared: environments[1].variables.clone(),
        items: requests::decode_all(items).unwrap(),
        variables,
        as_is: BTreeMap::from([("stg".to_owned(), BTreeSet::from(["q".to_owned()]))]),
        secrets: vec![("stg".into(), "token".into())],
    }
}

/// What an import keeps of a request, to compare one with another.
fn essence(items: &Items) -> Vec<Value> {
    let by_id = requests::decode_all(items).unwrap();
    all(items)
        .into_iter()
        .map(|i| {
            let parent = i.parent.and_then(|p| by_id.get(&p).map(|f| f.name.clone()));
            let mut params: Vec<_> = i.params.iter().map(|p| json!(p)).collect();
            params.sort_by_key(Value::to_string);
            json!([
                i.name, parent, i.method, i.endpoint, i.path, params, i.headers, i.body, i.scripts
            ])
        })
        .collect()
}

#[test]
fn an_export_imports_back_the_same() {
    let mut items = Items::new();
    let save = |items: &mut Items, draft| requests::save(items, draft, None, 1, None).unwrap();
    let users = save(&mut items, folder("Users"));
    let mut get = blank("Get");
    get.parent = Some(users.id);
    get.endpoint = Some("GET /users/{}".into());
    get.path = Some("/users/{id}".into());
    get.params = vec![
        param(ApiParamIn::Path, "id", "a b".into()),
        param(ApiParamIn::Query, "q", "{{q}}".into()),
    ];
    get.params[1].off = true;
    get.headers = vec![
        header("Authorization", "Bearer {{token}}".into()),
        header("X-Off", "1".into()),
    ];
    get.headers[1].off = true;
    get.notes = Some("Run Pay first.".into());
    get.tags = Some(vec![" smoke ".into(), "Smoke".into()]);
    save(&mut items, get);
    let mut pay = blank("Pay");
    pay.method = Some("POST".into());
    pay.endpoint = Some("POST /payments".into());
    pay.path = Some("/payments".into());
    let mut json_body = body("application/json");
    json_body.text = "{\"amount\": 1}".into();
    pay.body = Some(json_body);
    save(&mut items, pay);
    let mut form = blank("Form");
    form.method = Some("PUT".into());
    form.path = Some("/health".into());
    let mut rows = body("application/x-www-form-urlencoded");
    rows.form = vec![field("a", "1 & 2".into())];
    form.body = Some(rows);
    save(&mut items, form);

    let order = ["Pay", "Users", "Form"].map(|name| named(&items, name).id);
    super::super::arrange::shift(&mut items, &[], None, Some(&order)).unwrap();
    let names = |items: &Items| -> Vec<String> {
        let all = requests::decode_all(items).unwrap();
        let top = requests::in_order(&all).into_iter();
        top.filter(|i| i.parent.is_none())
            .map(|i| i.name.clone())
            .collect()
    };

    let environments = environments();
    let variables = BTreeMap::from([(
        "stg".to_owned(),
        BTreeMap::from([("q".to_owned(), json!("x"))]),
    )]);
    let export = exported(&items, &environments, &variables);
    assert_eq!(export.findings(ApiExportFormat::Postman), []);

    let files = export.files(ApiExportFormat::Mightyconsole);
    assert_eq!(files[0].0, "Pay-ments.api-requests.json");
    let (again, applied) = import(read(&files[0].1.to_string()).unwrap());
    assert_eq!(essence(&again), essence(&items));
    assert_eq!(applied.variables["stg"].values["q"], "x");
    assert!(applied.variables["stg"].as_is.contains("q"));
    assert_eq!(applied.output.secrets_to_set, ["token (Staging)"]);
    assert_eq!(names(&again), ["Pay", "Users", "Form"]);
    let get = named(&again, "Get");
    assert_eq!(get.notes.as_deref(), Some("Run Pay first."));
    assert_eq!(get.tags, ["smoke"]);

    let files = export.files(ApiExportFormat::Postman);
    let (collection, environment) = (files[0].1.to_string(), files[1].1.to_string());
    let read = read_postman(&collection, Some(&environment), None).unwrap();
    let (again, applied) = import(read);
    assert_eq!(essence(&again), essence(&items));
    assert_eq!(names(&again), ["Pay", "Users", "Form"]);
    assert_eq!(applied.variables["stg"].values["q"], "x");
    assert_eq!(applied.variables["stg"].values["region"], "eu");
    // The secret variable travels by name, without a value.
    assert!(applied.secrets.is_empty());
    assert!(environment.contains(r#""key":"token""#));
}

#[test]
fn an_export_lists_what_looks_like_a_secret() {
    let mut items = Items::new();
    let mut get = blank("Get");
    get.path = Some("/x".into());
    get.params = vec![param(ApiParamIn::Cookie, "session", "typed".into())];
    get.headers = vec![header("Authorization", "Bearer typed".into())];
    get.after = Some(vec![super::super::rules::ApiAfterRule::Assert {
        expression: ".body.token".into(),
        op: super::super::rules::ApiAssertOp::Equals,
        value: JWT.into(),
    }]);
    let saved = requests::save(&mut items, get, None, 1, None).unwrap();
    let mut environments = environments();
    environments[1].variables.insert("k".into(), JWT.into());
    let variables = BTreeMap::from([(
        "stg".to_owned(),
        BTreeMap::from([("jwt".to_owned(), json!(JWT))]),
    )]);
    let export = exported(&items, &environments, &variables);
    let keys =
        |format| -> Vec<String> { export.findings(format).into_iter().map(|f| f.key).collect() };
    let id = saved.id;
    let mut want = vec![
        format!("{id}:params.0"),
        format!("{id}:headers.0"),
        format!("{id}:after.0"),
        "variables:Staging.jwt".to_owned(),
    ];
    assert_eq!(keys(ApiExportFormat::Mightyconsole), want);
    want.push("shared:Staging.k".to_owned());
    assert_eq!(keys(ApiExportFormat::Postman), want);
}

#[test]
fn a_pasted_command_is_resolved() {
    let spec = spec();
    let draft = pasted(
        "curl https://stg.example/v1/users/5 -H 'Host: x' -H 'Accept: */*'",
        environments(),
        Some("stg".into()),
        Some(&spec),
    )
    .unwrap();
    assert_eq!(draft.endpoint.as_deref(), Some("GET /users/{}"));
    assert_eq!(draft.name, "GET /users/{id}");
    assert_eq!(draft.headers.len(), 1);
}

#[test]
fn a_name_never_carries_the_query_of_a_url() {
    let (items, _) = import(read(&format!("curl 'https://x.example/a?token={JWT}'")).unwrap());
    assert_eq!(all(&items)[0].name, "GET /a");
    let collection = json!({ "info": {}, "item": [{
        "name": "https://x.example/b?key=typed",
        "request": { "method": "GET", "url": "https://x.example/b" } }] });
    let (items, _) = import(read_postman(&collection.to_string(), None, None).unwrap());
    assert_eq!(all(&items)[0].name, "https://x.example/b");
}

#[test]
fn the_environment_wins_over_the_collection_and_globals() {
    let variable = |value: &str, secret: &str| {
        json!([{ "key": "a", "value": value },
               { "key": "s", "value": secret, "type": "secret" }])
    };
    let collection = json!({ "info": {}, "item": [], "variable": variable("c", "cs") });
    let environment = json!({ "values": variable("e", "es") });
    let globals = json!({ "values": variable("g", "gs") });
    let read = read_postman(
        &collection.to_string(),
        Some(&environment.to_string()),
        Some(&globals.to_string()),
    )
    .unwrap();
    let (_, applied) = import(read);
    assert_eq!(secret(&applied, "s").as_deref(), Some("es"));
    assert_eq!(applied.variables["stg"].values["a"], "e");
    assert_eq!(applied.variables["*"].values["a"], "c");
}

#[test]
fn a_form_row_that_is_off_stays_off_both_ways() {
    let rows = json!([{ "key": "a", "value": "1", "type": "text" },
                      { "key": "b", "value": "2", "type": "text", "disabled": true }]);
    let collection = json!({
        "info": { "name": "p", "schema": "…/v2.1.0/collection.json" },
        "item": [{ "name": "Pay", "request": { "method": "POST", "url": "{{baseUrl}}/payments",
            "body": { "mode": "urlencoded", "urlencoded": rows } } }],
    });
    let (items, _) = import(read_postman(&collection.to_string(), None, None).unwrap());
    let pay = named(&items, "Pay");
    let body = pay.body.as_ref().unwrap();
    assert_eq!(
        body.form.iter().map(|f| f.off).collect::<Vec<_>>(),
        [false, true]
    );
    assert_eq!(super::export::postman_body(body).0["urlencoded"], rows);
}

#[test]
fn scripts_go_to_postman_and_back() {
    let scripts = |on: bool| json!({ "before": "a();\n\nb();", "after": "t()", "on": on });
    let file = json!({ "format": native::FORMAT, "version": 1, "variables": {}, "requests": [
        { "id": "f", "kind": "folder", "name": "Users", "params": [], "headers": [],
          "auth": { "kind": "inherit" }, "variables": {}, "scripts": scripts(true) },
        { "kind": "request", "name": "Get", "parent": "f", "method": "GET", "path": "/users/1",
          "params": [], "headers": [], "auth": { "kind": "inherit" }, "variables": {},
          "scripts": scripts(true) }] });
    let (items, applied) = import(read(&file.to_string()).unwrap());
    assert_eq!(applied.output.scripts.len(), 2);
    assert_eq!(json!(named(&items, "Get").scripts), scripts(false));

    let (environments, variables) = (environments(), BTreeMap::new());
    let mut export = exported(&items, &environments, &variables);
    export.items.values_mut().for_each(|i| {
        if i.kind == ApiItemKind::Request {
            i.scripts.as_mut().unwrap().on = true;
        }
    });
    let collection = export.files(ApiExportFormat::Postman).remove(0).1;
    let folder = &collection["item"][0];
    assert_eq!(folder["event"][0]["disabled"], true);
    assert_eq!(folder["event"][0]["listen"], "prerequest");
    let get = &folder["item"][0]["event"];
    assert_eq!(get[0]["script"]["exec"], json!(["a();", "", "b();"]));
    assert_eq!(
        (&get[1]["listen"], &get[1]["disabled"]),
        (&json!("test"), &json!(false))
    );
    let (again, _) = import(read_postman(&collection.to_string(), None, None).unwrap());
    for name in ["Users", "Get"] {
        assert_eq!(json!(named(&again, name).scripts), scripts(false), "{name}");
    }
}

#[test]
fn scripts_that_cannot_be_kept_are_counted() {
    let event = |code: &str| json!([{ "listen": "test", "script": { "exec": [code] } }]);
    let mut node = json!({ "name": "Get", "event": event(&"x".repeat(256 * 1024 + 1)),
        "request": { "method": "GET", "url": "{{baseUrl}}/users/1" } });
    // Folders deeper than we keep: theirs would run for requests that are no longer in them.
    for n in 0..=MAX_DEPTH {
        node = json!({ "name": format!("d{n}"), "event": event("t()"), "item": [node] });
    }
    let file = json!({ "info": { "name": "p" }, "item": [node] });
    let (_, applied) = import(read_postman(&file.to_string(), None, None).unwrap());
    let out = applied.output;
    assert_eq!(
        (out.requests, out.scripts.len(), out.dropped.tests),
        (1, MAX_DEPTH, 2)
    );
}
