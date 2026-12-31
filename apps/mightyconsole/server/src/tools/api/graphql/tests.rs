use std::time::{Duration, Instant};

use super::super::build::Piece;
use super::*;

fn kind(document: &str, picked: Option<&str>) -> Option<ApiGraphqlOperation> {
    operation(document, picked).ok().map(|o| o.kind)
}

/// Of its operations `Q` reads, and drops for a server from before block strings.
const OLDER: &str =
    r##"query A{f(x:[""" "])} mutation Q{drop} query B{f(x:["""])} query Q{a(x:["])} #"])}"##;

#[test]
fn the_operation_that_runs_decides() {
    use ApiGraphqlOperation::{Mutation, Query, Subscription};
    for (document, picked, found) in [
        ("{ a }", None, Some(Query)),
        ("query Q { a }", None, Some(Query)),
        ("query Q { a }", Some("Q"), Some(Query)),
        ("mutation { a }", None, Some(Mutation)),
        ("subscription S { a }", None, Some(Subscription)),
        (
            "# mutation {a}\n{ a(b: \"mutation { c }\") }",
            None,
            Some(Query),
        ),
        // What the two generations write differently is refused: `\u{…}`, a number before a name,
        // a description, and what only a schema has.
        ("{ a(b: \"\\u{41}\") }", None, None),
        ("{ a(b: [1x]) }", None, None),
        ("\"about\" query { a }", None, None),
        ("query { a } type A implements B & C { a: Int }", None, None),
        ("directive @a repeatable on FIELD query { a }", None, None),
        ("query A { a } mutation B { b }", Some("A"), Some(Query)),
        ("query A { a } mutation B { b }", Some("B"), Some(Mutation)),
        ("fragment F on T { a } query A { ...F }", None, Some(Query)),
        // Nobody can say which runs.
        ("query A { a } mutation B { b }", None, None),
        ("query A { a } mutation B { b }", Some("C"), None),
        ("{ a }", Some("A"), None),
        ("query A { a }", Some("a"), None),
        ("query A { a } query A { b }", Some("A"), None),
        ("{ a } mutation B { b }", None, None),
        ("fragment F on T { a }", None, None),
        ("", None, None),
        ("  \n", None, None),
        ("[{ a }]", None, None),
        ("{ a", None, None),
        ("{ a } }", None, None),
        ("query { a(b: \"c) }", None, None),
        ("queryA { a }", None, None),
        ("QUERY { a }", None, None),
        ("type A { a: Int }", None, None),
        // A line's end for some readers: what follows is a comment for others.
        ("{ a } #\u{2028}mutation { b }", None, None),
        ("{ a } #\u{85}mutation { b }", None, None),
        ("{ a } #\0mutation { b }", None, None),
        ("\u{feff}{ a }", None, None),
    ] {
        assert_eq!(kind(document, picked), found, "{document:?} {picked:?}");
    }
    // For a server from before block strings a `"` in one ends it: what is text here is a mutation
    // there. Not for the permission to read, and still a query for who may write.
    for (document, two_ways) in [
        (OLDER, true),
        ("{ a(b: \"\"\"} mutation { c \\\"\"\" \"\"\") }", true),
        ("{ a(b: \"\"\"\"\" x\"\"\") }", true),
        (
            "{ a(b: \"\"\"x # y\nz\"\"\", c: \"\"\"\"\"\", d: \"\\\"\") }",
            false,
        ),
        ("{ a } # \"\"\" \" \"\"\"", false),
    ] {
        let found = operation(document, (document == OLDER).then_some("Q")).unwrap();
        assert_eq!(found.kind, Query, "{document}");
        assert_eq!(found.two_ways, two_ways, "{document}");
    }
    // A CR ends a comment, so this holds a mutation.
    assert_eq!(kind("query A { a } #\rmutation B { b }", None), None);
    assert_eq!(
        operation("query A { a }", None).unwrap().name.as_deref(),
        Some("A")
    );
}

#[test]
fn valid_documents_the_parser_refuses_are_read_and_stay_the_same_tokens() {
    use ApiGraphqlOperation::{Mutation, Query};
    let docs = [
        (
            "{ a(by: nulls_last, c: [trueish, falsePositive, true, null]) }",
            None,
            Query,
        ),
        (
            "{ a(b: {c: nullable, nullable: {null_: true1}}) @d(e: nullable) }",
            None,
            Query,
        ),
        (
            "query A($a: [ E ! ] ! @d(e: nullx) = [nullable], $b: E ! # c\n) { a }",
            None,
            Query,
        ),
        (
            "query A($a: [ # é\n nullType,\n]\n!) { nullable: trueish ...falseF }\n\
          fragment falseF on nullT { a(b: [$nullable]) }",
            None,
            Query,
        ),
        (
            "query nullQ { a(b: nullQ) } mutation trueM { a(b: \"nullable\") }",
            Some("trueM"),
            Mutation,
        ),
        (
            "query nullQ { a(b: nullQ) } mutation trueM { a }",
            Some("nullQ"),
            Query,
        ),
    ];
    for (document, picked, kind) in docs {
        let found = operation(document, picked).unwrap_or_else(|e| panic!("{document}: {e}"));
        assert_eq!(found.kind, kind, "{document}");
        assert!(
            picked.is_none() || found.name.as_deref() == picked,
            "{document}"
        );
        let of = |text: &str| -> Vec<String> {
            let words = tokens(text).flatten().map(|(a, b)| text[a..b].to_owned());
            words.filter(|w| !w.starts_with('#')).collect()
        };
        let read = legible(document, false).unwrap();
        assert_eq!(read.len(), document.len());
        assert_ne!(read, document);
        let back: Vec<_> = of(&read).iter().map(|w| plain(w).into_owned()).collect();
        assert_eq!(back, of(document));
    }
    // What stands for such a name is no name of a document's own.
    for (document, picked) in [
        ("{ a(b: nULlx) }", None),
        ("query nullQ { a } mutation nULlQ { a }", Some("nullQ")),
        ("query nullQ { a } mutation M { a }", Some("nULlQ")),
        ("query A($a: Int !!) { a }", None),
        ("query A($a: [Int) { a }", None),
        ("query A($a: Int]) { a }", None),
    ] {
        assert!(operation(document, picked).is_err(), "{document}");
    }
}

#[test]
fn deep_and_large_documents_are_refused_before_the_parser() {
    for (open, close) in [
        ("{a", "}"),
        ("{a(b:[", "])}"),
        ("{a(b:{c:", "})}"),
        ("{...", "}"),
    ] {
        for deep in [MAX_DEPTH + 1, 100_000 / open.len()] {
            let text = format!("{}{}", open.repeat(deep), close.repeat(deep));
            assert!(operation(&text, None).is_err(), "{open} {deep}");
            assert!(operation(&open.repeat(deep), None).is_err());
        }
    }
    let list = format!("query($a: {}A{}) {{ a }}", "[".repeat(63), "]".repeat(63));
    assert_eq!(kind(&list, None), Some(ApiGraphqlOperation::Query));
    let wide = format!("{{ {} }}", "a ".repeat(MAX_DOCUMENT / 2));
    assert!(operation(&wide, None).unwrap_err().contains("KiB"));
    // The parser's words would repeat the line.
    let secret = operation("{ a(b: s3cret-value }", None).unwrap_err();
    assert!(!secret.contains("s3cret"), "{secret}");
    let secret = operation("{ a }", Some("s3cret")).unwrap_err();
    assert!(!secret.contains("s3cret"), "{secret}");
}

/// Nothing within the limits takes more than its size: eight times the text takes about eight times
/// as long, not sixty-four. Compared with itself, since a busy or sleeping machine has no speed.
#[test]
fn hostile_documents_are_read_in_linear_time() {
    let took = |text: &str| {
        let from = Instant::now();
        let _ = operation(text, None);
        from.elapsed()
    };
    for (small, large) in hostile(MAX_DOCUMENT / 8).iter().zip(&hostile(MAX_DOCUMENT)) {
        let linear = || took(large) < took(small) * 24 + Duration::from_millis(50);
        // Again when something else had the processor.
        assert!((0..4).any(|_| linear()), "{}", &large[..30]);
    }
}

/// Documents of about `size` bytes that are made to be slow.
fn hostile(size: usize) -> Vec<String> {
    let full = |piece: &str| piece.repeat((size - 200) / piece.len());
    let nest = |piece: &str| piece.repeat(MAX_DEPTH - 2);
    vec![
        format!("{{ {} }}", full("a ")),
        format!("{{ {} }}", full("...on A{a} ")),
        format!("{{ {} }}", full("...on A ")),
        format!("{{ {} ", full("a:a(b:[[[[[1]]]]])@c(d:1) ")),
        format!("{{ a(b: [{}", full("1.5e3 ")),
        format!("{{ a(b: \"{}\") }}", full("\\u0041")),
        full("#a\n"),
        full(" "),
        full("fragment F on T{a} "),
        format!("query({}) {{a}}", full("$a:[[[[A]]]]=[[[1]]]")),
        format!("query({}) {{a}}", full("$a:[ [ A # b\n ] ] ! ")),
        format!("{{ a(b: [{}]) }}", full("nullable ")),
        format!("query($a: {}", full("[ ")),
        format!("{}{}", nest("{...@a(b:1)"), full("a ")),
        format!("{{a(b:{}{}", nest("["), full("a ")),
    ]
}

#[test]
fn a_read_leaves_only_as_it_was_read() {
    let filled = Filled {
        query: "{ a }".into(),
        variables: object("v", r#"{"a":1,"a":2}"#).unwrap(),
        operation_name: None,
        init: None,
    };
    let sent = filled.body().to_string().into_bytes();
    assert_eq!(sent, br#"{"query":"{ a }","variables":{"a":2}}"#);
    let (at, socket) = address("https://a.example/graphql").unwrap();
    assert!(!socket);
    let target = |to: &str| {
        let url = Url::parse(to).unwrap();
        let query = url.query().map_or(String::new(), |q| format!("?{q}"));
        Target {
            path_query: format!("{}{query}", url.path()),
            base: url,
        }
    };
    let json = || vec![("Content-Type".to_owned(), "application/json".to_owned())];
    let check = |to: &str, headers: &[(String, String)], body: &[u8]| {
        let body = [Piece::Bytes(body.to_vec())];
        only_reads(&target(to), headers, &body, &at, &["key"], &sent)
    };
    assert_eq!(check("https://a.example/graphql", &json(), &sent), Ok(()));
    assert_eq!(
        check("https://a.example/graphql?key=1", &json(), &sent),
        Ok(())
    );
    for to in [
        "https://a.example/other",
        "https://a.example/graphql/",
        "https://a.example/graphql/x",
        "https://a.example:8443/graphql",
        "https://b.example/graphql",
        "http://a.example/graphql",
        "https://a.example/graphql?query=mutation%7Ba%7D",
        "https://a.example/graphql?key=1&other=1",
        "https://a.example/graphql?%71uery=1",
        "https://a.example/graphql?s3cret=1",
    ] {
        let why = check(to, &json(), &sent).unwrap_err();
        assert!(!why.contains("s3cret"), "{to}: {why}");
    }
    // A GET holds its document, once, and nothing servers read before it.
    let own = [("query".to_owned(), "{ a }".to_owned())];
    let asks = |query: &str, headers: &[(String, String)]| {
        let to = target(&format!("https://a.example/graphql?{query}"));
        only_asks(&to, headers, &own)
    };
    assert_eq!(asks("x=1&query=%7B+a+%7D", &json()), Ok(()));
    for query in [
        "query=%7B+a+%7D&query=1",
        "query=1",
        "query=%7B+a+%7D&extensions=1",
        "ID=1&query=%7B+a+%7D",
        "query=%7B+a+%7D&_method=POST",
    ] {
        assert!(asks(query, &[]).is_err(), "{query}");
    }
    for (name, value) in [
        ("X-HTTP-Method-Override", "DELETE"),
        ("x_http_method_override", "DELETE"),
        ("Content-Encoding", "gzip"),
        ("X-Original-URL", "/admin"),
        ("content_type", "text/plain"),
        ("Content-Type", "application/json"),
    ] {
        let mut headers = json();
        headers.push((name.to_owned(), value.to_owned()));
        assert!(
            check("https://a.example/graphql", &headers, &sent).is_err(),
            "{name}"
        );
    }
    assert!(check("https://a.example/graphql", &[], &sent).is_err());
    let other = br#"{"query":"mutation { a }"}"#;
    assert!(check("https://a.example/graphql", &json(), other).is_err());
    assert_eq!(
        address("wss://a.example/s").map(|(u, s)| (u.to_string(), s)),
        Some(("https://a.example/s".to_owned(), true))
    );
}
