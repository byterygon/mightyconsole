use serde_json::json;

use super::*;

fn values(v: Value) -> Values {
    serde_json::from_value(v).unwrap()
}

fn own(v: Value) -> Own {
    Own {
        values: values(v),
        as_is: BTreeSet::new(),
    }
}

/// What `template` becomes, or why it is not sent.
fn filled(mut vars: Variables, template: &str) -> Result<String, String> {
    let out = vars.resolve(template);
    vars.all_found().map(|()| out).map_err(|e| e.message)
}

fn plain(v: Value) -> Variables {
    Variables::new([(Source::Plain, own(v))])
}

#[test]
fn the_first_place_that_has_a_name_wins() {
    // Each place in the order of DOC-40 §4.1, with the names it has.
    let places = [
        "given",
        "secret",
        "environment",
        "inherited",
        "every",
        "folders",
        "shared",
        "api",
        "all",
    ];
    for (first, winner) in places.iter().enumerate() {
        let of = |place: &str| {
            let at = places.iter().position(|p| *p == place).unwrap();
            match at >= first {
                true => values(json!({ "x": place })),
                false => Values::new(),
            }
        };
        let own = |place: &str| Own {
            values: of(place),
            as_is: BTreeSet::new(),
        };
        let mine = MyVariables {
            secret: of("secret")
                .into_iter()
                .map(|(k, v)| (k, text(&v)))
                .collect(),
            environment: own("environment"),
            every: own("every"),
            all_apis: own("all"),
        };
        let around = Around {
            inherited: own("inherited"),
            folders: of("folders"),
            shared: of("shared"),
            api: of("api"),
        };
        let vars = ordered(of("given"), &mine, &around);
        assert_eq!(filled(vars, "{{x}}").as_deref(), Ok(*winner));
    }
}

#[test]
fn an_environment_takes_over_the_shared_values_of_those_it_builds_on() {
    let env = |id: &str, base: Option<&str>, variables: Value| -> ApiEnvironmentTarget {
        serde_json::from_value(json!({
            "id": id, "name": id, "baseUrl": "https://a.example", "base": base,
            "variables": variables,
        }))
        .unwrap()
    };
    let all = [
        env("dev", None, json!({ "a": "dev", "b": "dev", "c": "dev" })),
        env("test", Some("dev"), json!({ "b": "test", "c": "test" })),
        env("mine", Some("test"), json!({ "c": "mine" })),
        env("loop", Some("loop"), json!({ "a": 1 })),
    ];
    let got = shared(&all, "mine");
    assert_eq!(got, values(json!({ "a": "dev", "b": "test", "c": "mine" })));
    let ids = |id| {
        chain(&all, id)
            .iter()
            .map(|e| e.id.clone())
            .collect::<Vec<_>>()
    };
    assert_eq!(ids("mine"), ["mine", "test", "dev"]);
    assert_eq!(ids("loop"), ["loop"], "an old record's circle ends");
    assert!(ids("gone").is_empty());
}

#[test]
fn a_value_keeps_its_type_and_a_path_reads_into_json() {
    let vars = || {
        plain(json!({
            "n": 1.5, "yes": true, "none": null, "list": [{ "id": 7 }, "b"],
            "user": { "address": { "city": "Huế" }, "name": "{{n}}" },
            "user.name": "whole name", "text": "{\"a\":1}",
        }))
    };
    for (template, want) in [
        ("{{n}}/{{yes}}/{{none}}", "1.5/true/"),
        ("{{user.address.city}}", "Huế"),
        ("{{user.name}}", "whole name"),
        ("{{list[0].id}}{{list[1]}}", "7b"),
        ("{{list}}", "[{\"id\":7},\"b\"]"),
        ("{{ user.address }}", "{\"city\":\"Huế\"}"),
        // Not a name: text.
        (
            "{{no name}} {{list[+1]}} {{a[}} {{",
            "{{no name}} {{list[+1]}} {{a[}} {{",
        ),
    ] {
        assert_eq!(filled(vars(), template).as_deref(), Ok(want), "{template}");
    }
    // Text is not read as JSON, and a place that is not there is a missing name.
    for missing in ["{{text.a}}", "{{user.age}}", "{{list[9]}}"] {
        assert!(filled(vars(), missing).is_err(), "{missing}");
    }
}

#[test]
fn values_name_others_up_to_ten_deep_and_never_in_a_circle() {
    let line = |n: usize| {
        let mut all = Values::new();
        for i in 0..n {
            all.insert(format!("v{i}"), json!(format!("{{{{v{}}}}}", i + 1)));
        }
        all.insert(format!("v{n}"), json!("end"));
        Variables::new([(
            Source::Plain,
            Own {
                values: all,
                as_is: BTreeSet::new(),
            },
        )])
    };
    assert_eq!(filled(line(MAX_NAMED), "{{v0}}").as_deref(), Ok("end"));
    let e = filled(line(MAX_NAMED + 1), "{{v0}}").unwrap_err();
    assert!(e.contains("10 deep"), "{e}");
    let e = filled(
        plain(json!({ "a": "{{b}}", "b": { "x": "{{a}}" } })),
        "{{a}}",
    )
    .unwrap_err();
    assert!(e.contains("a → b → a"), "{e}");
    // Values that double at every step stop at the size limit.
    let mut wide = Values::from([("v9".to_owned(), json!("x".repeat(60_000)))]);
    for i in 0..9 {
        let next = format!("{{{{v{}}}}}", i + 1);
        wide.insert(format!("v{i}"), json!(next.repeat(100)));
    }
    let wide = Own {
        values: wide,
        as_is: BTreeSet::new(),
    };
    assert!(filled(Variables::new([(Source::Plain, wide)]), "{{v0}}").is_err());
}

#[test]
fn a_value_from_outside_and_a_secret_are_text() {
    let mut marked = own(json!({ "taken": "{{token}}", "typed": "{{n}}", "n": 1 }));
    marked.as_is.insert("taken".into());
    let mine = MyVariables {
        secret: [("token".to_owned(), "a{{n}}".to_owned())].into(),
        environment: marked,
        ..MyVariables::default()
    };
    let given = values(json!({ "script": "{{token}}" }));
    let mut vars = ordered(given, &mine, &Around::default());
    let out = vars.resolve("{{taken}} {{script}} {{typed}}");
    assert_eq!(out, "{{token}} {{token}} 1");
    assert!(vars.all_found().is_ok() && vars.secrets_used.is_empty());
    assert_eq!(vars.resolve("{{token}}"), "a{{n}}");
    assert_eq!(vars.secrets_used, ["a{{n}}"]);
}

#[test]
fn a_shared_value_never_reaches_my_secret() {
    let mine = MyVariables {
        secret: [("token".to_owned(), "s3cret".to_owned())].into(),
        environment: own(json!({ "header": "Bearer {{token}}" })),
        ..MyVariables::default()
    };
    let around = Around {
        shared: values(
            json!({ "direct": "{{token}}", "through": "x {{header}}", "ok": "{{api}}" }),
        ),
        api: values(json!({ "api": "fine", "deep": { "a": ["{{token}}"] } })),
        ..Around::default()
    };
    let vars = || ordered(Values::new(), &mine, &around);
    assert_eq!(filled(vars(), "{{header}}").as_deref(), Ok("Bearer s3cret"));
    assert_eq!(filled(vars(), "{{ok}}").as_deref(), Ok("fine"));
    for name in ["direct", "through", "deep"] {
        let mut vars = vars();
        let out = vars.resolve(&format!("{{{{{name}}}}}"));
        assert!(!out.contains("s3cret"), "{out}");
        let e = vars.all_found().unwrap_err().message;
        assert!(e.contains(name) && e.contains("token"), "{e}");
        assert!(vars.reaches_secret(name));
    }
    assert!(vars().reaches_secret("header") && !vars().reaches_secret("ok"));
}

#[test]
fn a_question_is_answered_once_and_masked_when_it_is_a_secret() {
    let answer = |value: &str, hide| ApiAnswer {
        value: value.to_owned(),
        hide,
    };
    let vars = plain(json!({ "a": "{{?Order number}}" }));
    let e = filled(vars.probe(), "{{a}} {{? Order number }} {{?PIN code}}").unwrap_err();
    assert_eq!(e, "not answered: Order number, PIN code");
    let answers = Answers::from([
        ("Order number".to_owned(), answer("{{a}}", false)),
        ("Password".to_owned(), answer("hunter2", false)),
        ("Name".to_owned(), answer("me", true)),
        ("Empty".to_owned(), answer("", false)),
    ]);
    let mut vars = vars.answered(Arc::new(answers));
    let out = vars.resolve("{{a}}|{{?Password}}|{{?Name}}|{{?Empty}}|");
    assert_eq!(out, "{{a}}|hunter2|me||");
    assert!(vars.all_found().is_ok());
    assert_eq!(vars.secrets_used, ["hunter2", "me"]);
}

#[test]
fn the_servers_environment_is_never_read() {
    let e = filled(plain(json!({ "a": 1 })), "{{process.env.PATH}}").unwrap_err();
    assert!(e.contains("not read") && e.contains("{{PATH}}"), "{e}");
}

#[test]
fn the_variables_of_a_place_have_limits() {
    let named = |n: usize| {
        (0..n)
            .map(|i| (format!("v{i}"), json!(i)))
            .collect::<Values>()
    };
    assert!(check(&named(MAX_VARIABLES)).is_ok());
    assert!(check(&named(MAX_VARIABLES + 1)).is_err());
    assert!(check(&values(json!({ "1a": 1 }))).is_err());
    assert!(check(&values(json!({ "a": "x".repeat(MAX_VARIABLE_BYTES + 1) }))).is_err());
}
