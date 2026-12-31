use std::time::Instant;

use super::*;

const SHOP: &str = r#"
"""
The "root".
"""
type Query { "One order" order(id: ID!, first: Int = 10, by: [Sort!] = [{ up: true }]): Order old: Int @deprecated }
type Mutation { drop(id: ID!): Boolean! @auth(role: "x") }
interface Node { id: ID! }
type Order implements Node @key(fields: "id") { total: Money! id: ID! state: State other: Thing }
scalar Money @specifiedBy(url: "https://example.com/money")
enum State { NEW OLD @deprecated(reason: "gone \"soon\"") }
union Thing = Order | Item
type Item { name: String }
input Sort @oneOf { up: Boolean down: Boolean }
extend type Item implements Node { id: ID! }
directive @auth(role: String = "a") repeatable on FIELD_DEFINITION | FIELD
scalar ID
"#;

fn sdl(text: &str) -> Schema {
    from_sdl(text).unwrap()
}

fn why(text: &str) -> (Option<u32>, String) {
    let e = read(text).unwrap_err();
    (e.line, e.message)
}

#[test]
fn a_schema_is_kept_in_one_order_and_reads_the_same_again() {
    let found = read(&format!("\u{feff}{SHOP}")).unwrap();
    let text = found.sdl();
    assert_eq!(sdl(&text).sdl(), text);
    for has in [
        "schema {\n  query: Query\n  mutation: Mutation\n}\n",
        "\"The \\\"root\\\".\"\ntype Query {\n",
        "  \"One order\"\n  order(by: [Sort!] = [{up: true}], first: Int = 10, id: ID!): Order\n",
        "  old: Int @deprecated(reason: \"No longer supported\")\n",
        "type Item implements Node {\n  id: ID!\n  name: String\n}\n",
        "union Thing = Item | Order\n",
        "scalar Money @specifiedBy(url: \"https://example.com/money\")\n",
        "input Sort @oneOf {\n",
        "  OLD @deprecated(reason: \"gone \\\"soon\\\"\")\n",
        "directive @auth(role: String = \"a\") repeatable on FIELD | FIELD_DEFINITION\n",
        "  drop(id: ID!): Boolean!\n",
    ] {
        assert!(text.contains(has), "{has}\n{text}");
    }
    assert!(!text.contains("scalar ID") && !text.contains("@key"));
    assert_eq!(found.operations(), 3);
    // Another order of the same is the same.
    let other = "type A { b: Int a(y: Int, x: Int): Int } type Query { a: A }";
    let same = "type Query { a: A } type A { a(x: Int, y: Int): Int b: Int }";
    assert_eq!(sdl(other).sdl(), sdl(same).sdl());
}

#[test]
fn what_is_no_schema_says_where() {
    for (text, line, says) in [
        ("type Query {\n a: Int\n b Int }", Some(3), "line 3"),
        (
            "type Query { a: Int }\ntype A { b: B }",
            Some(2),
            "no type is called B",
        ),
        (
            "type Query { a: Int\n a: Int }",
            Some(2),
            "a is declared twice",
        ),
        (
            "type Query { a(b: Int, b: Int): Int }",
            Some(1),
            "b is declared twice",
        ),
        (
            "type Query { a: Int }\ntype Query { b: Int }",
            Some(2),
            "Query is declared twice",
        ),
        (
            "type Query { a: Int }\nextend input Query { b: Int }",
            Some(2),
            "is a type and a input",
        ),
        ("type A { a: Int }", None, "no query type"),
        ("schema { query: A } scalar A", None, "not an object type"),
        (
            "schema { query: A } schema { query: A } type A { a: Int }",
            Some(1),
            "twice",
        ),
        (
            "type Query {\n \"\"\"\n about\n \"\"\"\n b(\n\"x\"\n c: Int): Gone }",
            Some(5),
            "no type is called Gone",
        ),
        (
            "type Query { a: Int }\n\"x\"\nenum E {\n A\n\"x\"\n A }",
            Some(6),
            "A is declared twice",
        ),
        (
            "type Query { a: Int }\n\"x\"\nscalar A\n\"x\"\nscalar A",
            Some(5),
            "A is declared twice",
        ),
        (
            "union U = X type Query { a: Int }",
            Some(1),
            "no type is called X",
        ),
        ("", None, "not a GraphQL schema"),
        ("{ a }", Some(1), "not valid JSON"),
        ("{}", None, "holds no schema"),
        (
            "{\"data\":{\"__schema\":{\"types\":3}}}",
            Some(1),
            "no introspection",
        ),
        (
            "{\"errors\":[{\"message\":\"no\"}],\"data\":null}",
            None,
            "no",
        ),
    ] {
        let (at, message) = why(text);
        assert!(message.contains(says), "{text}: {message}");
        if says != "not a GraphQL schema" {
            assert_eq!(at, line, "{text}");
        }
    }
}

#[test]
fn valid_schemas_the_parser_refuses_are_read() {
    let query = "type Query { a: Int }";
    for (text, same) in [
        ("\"\"\"About\nit é\"\"\"\nschema { query: Query }", ""),
        ("\"schema\" schema @a(b: nullable) { query: Query }", ""),
        (
            "enum E @a(b: nullable) { nullable \"x\" trueish @deprecated falsePositive @nullable }",
            "enum E { falsePositive \"x\" trueish @deprecated nullable }",
        ),
        (
            "input I { a: [ [ Int ! ]\n! ] ! = [[1]] @a, b: Int ! }",
            "input I { b: Int! a: [[Int!]!]! = [[1]] }",
        ),
        (
            "type T { a(b: [ # x\n Int ]): Int ! }",
            "type T { a(b: [Int]): Int! }",
        ),
        (
            "interface A { a: Int } interface B { a: Int } interface C { a: Int } \
             extend interface A implements & B & C extend interface B implements C scalar S",
            "interface A implements B & C { a: Int } interface B implements C { a: Int } \
             interface C { a: Int } scalar S",
        ),
        (
            "extend interface A implements B @a interface B { a: Int } interface A { a: Int }",
            "interface A implements B { a: Int } interface B { a: Int }",
        ),
        // Names that are words of the language.
        (
            "type enum { nullable: Int trueish(falseF: nullType): Int } scalar nullType",
            "scalar nullType type enum { trueish(falseF: nullType): Int nullable: Int }",
        ),
        (
            "enum type type implements implements enum { a: Int } interface enum { a: Int } \
             enum schema { nullable } union nullU = implements",
            "enum schema { nullable } enum type interface enum { a: Int } union nullU = implements \
             type implements implements enum { a: Int }",
        ),
    ] {
        let found = read(&format!("{text} {query}")).unwrap_or_else(|e| panic!("{text}: {e:?}"));
        assert_eq!(found.sdl(), sdl(&format!("{same} {query}")).sdl(), "{text}");
        assert!(!found.sdl().contains("nULl"), "{text}");
    }
    let found = sdl(
        "enum O { asc nulls_last } input I { o: O = nulls_last l: [O] = [asc, nulls_last] \
         d: I = {o: nulls_last} } directive @d(o: O = nulls_last) on FIELD type Query { a: O }",
    );
    let text = found.sdl();
    for has in [
        "  nulls_last\n",
        "  o: O = nulls_last\n",
        "  l: [O] = [asc, nulls_last]\n",
        "  d: I = {o: nulls_last}\n",
        "@d(o: O = nulls_last)",
    ] {
        assert!(text.contains(has), "{has}\n{text}");
    }
    assert!(find(&found.types["O"].values, "nulls_last").is_some());
    assert!(
        why("enum E { nULla } type Query { a: E }")
            .1
            .contains("a name starts with")
    );
}

#[test]
fn a_default_reads_the_same_again() {
    for text in ["\\f", "\\u000b\\u0000", "\\u0085", "\\\"\\\\\\n", "\\u2028"] {
        let found = sdl(&format!("type Query {{ a(b: String = \"{text}\"): Int }}"));
        let default = found.types["Query"].fields[0].args[0]
            .default
            .clone()
            .unwrap();
        let said: String = serde_json::from_str(&default).unwrap();
        let meant: String = serde_json::from_str(&format!("\"{text}\"")).unwrap();
        assert_eq!(said, meant, "{default}");
        assert_eq!(sdl(&found.sdl()).sdl(), found.sdl());
    }
}

/// What is kept can be larger than what was given: it is what the limits are for.
#[test]
fn a_schema_whose_kept_text_could_not_be_read_again_is_refused() {
    let control = format!(
        "\"\"\"{}\"\"\" type Query {{ a: Int }}",
        "\u{1}".repeat(6 << 20)
    );
    assert!(why(&control).1.contains("over 32 MiB"));
    let fields: String = (0..190_000)
        .map(|n| format!("f{n}:ID@deprecated "))
        .collect();
    let (line, why) = why(&format!("type Query {{ {fields} }}"));
    assert_eq!((line, &*why), (None, "the schema declares too much"));
}

/// `kind` with `more`, as an introspection writes a type.
fn told(kind: &str, name: &str, more: &str) -> String {
    format!("{{\"kind\":\"{kind}\",\"name\":\"{name}\"{more}}}")
}

fn introspection(types: &str) -> String {
    format!(
        "{{\"data\":{{\"__schema\":{{\"queryType\":{{\"name\":\"Query\"}},\"types\":[{types}],\
         \"directives\":[{{\"name\":\"skip\",\"locations\":[\"FIELD\"],\"args\":[]}},\
         {{\"name\":\"own\",\"locations\":[\"FIELD\",\"LATER\"],\"args\":[]}}]}}}}}}"
    )
}

#[test]
fn an_introspection_gives_the_same_as_its_sdl() {
    let int = r#"{"kind":"SCALAR","name":"Int"}"#;
    let list = format!(
        r#"{{"kind":"NON_NULL","ofType":{{"kind":"LIST","ofType":{{"kind":"NON_NULL","ofType":{int}}}}}}}"#
    );
    let arg = |default: &str| {
        let default = serde_json::to_string(default).unwrap();
        format!(r#"{{"name":"n","type":{int},"defaultValue":{default}}}"#)
    };
    let query = |default: &str| {
        let more = format!(
            r#","description":"line\nsep\u2028 \"q\"","interfaces":[],"fields":[{{"name":"a","args":[{}],"type":{list},"isDeprecated":true,"deprecationReason":null}}]"#,
            arg(default)
        );
        introspection(&[told("OBJECT", "Query", &more), told("SCALAR", "Int", "")].join(","))
    };
    let text = read(&query("5")).unwrap().sdl();
    let same = "\"line\\nsep\u{2028} \\\"q\\\"\" type Query { a(n: Int = 5): [Int!]! @deprecated } \
                directive @own on FIELD";
    assert_eq!(text, sdl(same).sdl());
    // What is no value stays as text and declares nothing.
    for odd in [
        "<object>",
        "1 b: Int",
        "1} type X {a: Int",
        "# x",
        "\"",
        "(",
        "",
    ] {
        let found = read(&query(odd)).unwrap();
        let a = find(&found.types["Query"].fields, "a").unwrap();
        assert_eq!(a.args.len(), 1);
        assert_eq!(a.args[0].default.as_deref(), Some(&*quoted(odd)), "{odd}");
        assert_eq!(found.types.len(), 1);
    }
    let found = read(&query("[nullable, {trueish: falseF}]")).unwrap().sdl();
    assert!(
        found.contains("n: Int = [nullable, {trueish: falseF}]"),
        "{found}"
    );
    // Defaults are read one by one and counted together.
    let list = format!("[{}]", "1,".repeat(100_000));
    let args: Vec<String> = (0..20)
        .map(|n| arg(&list).replace("\"n\"", &format!("\"n{n}\"")))
        .collect();
    let more = format!(
        r#","fields":[{{"name":"a","args":[{}],"type":{int}}}]"#,
        args.join(",")
    );
    let many = why(&introspection(&told("OBJECT", "Query", &more)));
    assert!(many.1.contains("declares too much"));
    // A name that is no name does not get through.
    let more = format!(r#","fields":[{{"name":"a: Int }} type X {{ b","type":{int}}}]"#);
    let named = introspection(&told("OBJECT", "Query", &more));
    assert!(why(&named).1.contains("no introspection"));
}

#[test]
fn the_questions_are_valid_and_a_deep_or_large_answer_is_refused() {
    // Only the last leaves out what would hide a deprecated argument.
    let [all, before, older, last] = questions();
    assert_eq!(before, all.replace(" isOneOf", ""));
    assert_ne!(before, all);
    let newer = [" specifiedByURL", " isRepeatable"];
    assert!(newer.iter().all(|part| before.contains(part)));
    assert_eq!(older, before.replace(newer[0], "").replace(newer[1], ""));
    assert!(older.contains("args(includeDeprecated: true)"));
    assert!(older.contains("inputFields(includeDeprecated: true)"));
    assert!(!last.contains("args(") && !last.contains("inputFields("));
    for ask in questions() {
        let found = super::super::operation(&ask, None).unwrap();
        assert_eq!(found.name.as_deref(), Some("IntrospectionQuery"));
    }
    let deep = format!(
        "type Query {{ a: {}Int{} }}",
        "[".repeat(5_000),
        "]".repeat(5_000)
    );
    assert!(why(&deep).1.contains("nested over"));
    let deep = "{\"a\":".repeat(100_000);
    assert!(why(&deep).1.contains("not valid JSON"));
    let many = format!("type Query {{ {} }}", "a:A ".repeat(500_000));
    assert!(why(&many).1.contains("declares too much"));
    let many = format!("{{\"a\":[{}{{}}]}}", "{},".repeat(MAX_OBJECTS));
    assert!(why(&many).1.contains("declares too much"));
}

/// Texts made to be slow, each near its limit: one pass each, whatever the machine.
#[test]
fn hostile_schemas_are_read_in_time() {
    let long = "x".repeat(500);
    let nest = |open: &str, close: &str, n: usize| open.repeat(n) + "1" + &close.repeat(n);
    let one = format!("input I{{a:Int={}}}", nest("[", "]", 60));
    let object = format!("input O{{a:Int={}}}", nest("{a:", "}", 60));
    let cases = [
        (
            "long names",
            (0..4_000)
                .map(|n| format!("type T{n}{long} implements T{n}{long} {{ a: T{n}{long} }}\n"))
                .collect::<String>(),
        ),
        (
            "many fields",
            format!(
                "type T {{ {} }}",
                (0..330_000).map(|n| format!("f{n}:T ")).collect::<String>()
            ),
        ),
        (
            "extensions of one type",
            (0..60_000)
                .map(|n| format!("extend type T {{ f{n}: T }} "))
                .collect(),
        ),
        (
            "nested defaults",
            format!("{one}\n{object}\n").repeat(1_000),
        ),
        (
            "directives",
            format!("type T {}", "@deprecated ".repeat(300_000)),
        ),
        ("descriptions", "\"\"\"\n a\n\"\"\" ".repeat(200_000)),
        (
            "one description",
            format!("\"\"\"{}\"\"\" type T", "\n a".repeat(1_000_000)),
        ),
        ("comments", "#\n".repeat(400_000)),
    ];
    for (what, text) in cases {
        let text = format!("type Query {{ a: Int }} {text}");
        let from = Instant::now();
        let found = from_sdl(&text).map(|s| s.sdl());
        let took = from.elapsed();
        println!(
            "{what}: {} KiB in {took:?}, {:?}",
            text.len() >> 10,
            found.err()
        );
        assert!(took.as_secs() < 20, "{what}: {took:?}");
    }
}
