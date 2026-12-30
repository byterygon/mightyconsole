use prost_types::field_descriptor_proto::{Label, Type};
use prost_types::{MethodDescriptorProto, descriptor_proto::ReservedRange};

use super::*;

fn file(path: &str, text: &str) -> (String, String) {
    (path.into(), format!("syntax = \"proto3\";\n{text}"))
}

fn names(schema: &Schema) -> Vec<String> {
    schema.pool.files().map(|f| f.name().to_owned()).collect()
}

fn why(result: Result<Schema, Refused>) -> String {
    match result {
        Err(Refused::Bad {
            file,
            line,
            message,
        }) => {
            format!(
                "{}:{}: {message}",
                file.unwrap_or_default(),
                line.unwrap_or(0)
            )
        }
        other => panic!("{other:?}"),
    }
}

#[test]
fn imports_are_found_beside_the_file_then_in_the_paths_in_order() {
    let files = || {
        vec![
            file(
                "shop/v1/shop.proto",
                "package shop.v1; import \"item.proto\"; import \"common/money.proto\"; import \"google/protobuf/timestamp.proto\";
                 message Get { Item item = 1; common.Money price = 2; google.protobuf.Timestamp at = 3; }
                 service Shop { rpc Buy(Get) returns (Get); }",
            ),
            file("shop/v1/item.proto", "package shop.v1; message Item { string near = 1; }"),
            file("item.proto", "package shop.v1; message Item { string far = 1; }"),
            file("a/common/money.proto", "package common; message Money { int64 a = 1; }"),
            file("b/common/money.proto", "package common; message Money { int64 b = 1; }"),
        ]
    };
    let field = |schema: &Schema, message: &str| {
        let m = schema.pool.get_message_by_name(message).unwrap();
        m.fields().next().unwrap().name().to_owned()
    };
    // Two files of one name cannot be in one schema: only the ones imported by nobody clash here.
    let with = |leave: &str, paths: &[&str]| {
        let paths: Vec<String> = paths.iter().map(|p| (*p).to_owned()).collect();
        let files = files()
            .into_iter()
            .filter(|(p, _)| p != leave && p != "item.proto");
        compile(files.collect(), &paths)
    };
    let schema = with("b/common/money.proto", &["b", "./a/"]).unwrap();
    assert_eq!(field(&schema, "common.Money"), "a");
    assert_eq!(field(&schema, "shop.v1.Item"), "near");
    assert_eq!(
        names(&schema),
        [
            "a/common/money.proto",
            "google/protobuf/timestamp.proto",
            "shop/v1/item.proto",
            "shop/v1/shop.proto",
        ],
        "an import before its importer, else by name"
    );
    let missing = with("", &[]).unwrap_err();
    let by = "shop/v1/shop.proto".to_owned();
    assert_eq!(
        missing,
        Refused::Missing(vec![("common/money.proto".into(), by)])
    );

    // The same files in another order give the same bytes, and those read back.
    let mut turned: Vec<_> = files()
        .into_iter()
        .filter(|(p, _)| p != "b/common/money.proto" && p != "item.proto")
        .collect();
    turned.reverse();
    let again = compile(turned, &["a".into()]).unwrap();
    assert_eq!(again.bytes, schema.bytes);
    assert_eq!(from_set(&schema.bytes).unwrap().bytes, schema.bytes);
}

#[test]
fn an_import_reads_no_file_and_leaves_the_folders_given_for_nothing() {
    let with = |import: &str| {
        let text = format!("import \"{import}\"; message A {{}}");
        compile(vec![file("a/b.proto", &text)], &[])
    };
    let missing = vec![("etc/passwd".to_owned(), "a/b.proto".to_owned())];
    assert_eq!(with("etc/passwd").unwrap_err(), Refused::Missing(missing));
    for import in [
        "/etc/passwd",
        "../../../etc/passwd",
        "https://a.example/x.proto",
    ] {
        let refused = why(with(import));
        assert!(refused.contains("imports may not contain"), "{refused}");
    }
}

#[test]
fn googles_types_are_the_built_in_ones() {
    let own = |path: &str| {
        file(
            path,
            "package google.protobuf; message Any { int32 mine = 1; }",
        )
    };
    let user = file(
        "a.proto",
        "import \"google/protobuf/any.proto\"; message A { google.protobuf.Any any = 1; }",
    );
    for path in [
        "google/protobuf/any.proto",
        "third/google/protobuf/any.proto",
    ] {
        let schema = compile(vec![own(path), user.clone()], &["third".into()]).unwrap();
        let any = schema
            .pool
            .get_message_by_name("google.protobuf.Any")
            .unwrap();
        assert!(any.get_field_by_name("type_url").is_some(), "{path}");
    }
    let bad = why(compile(vec![own("mine.proto")], &[]));
    assert!(
        bad.starts_with("mine.proto:0: it declares google.protobuf"),
        "{bad}"
    );
}

#[test]
fn an_error_names_its_file_and_line() {
    let broken = why(compile(
        vec![file("a.proto", "message A {\n  int32 x = \n}")],
        &[],
    ));
    assert!(broken.starts_with("a.proto:4: "), "{broken}");
    let unknown = why(compile(
        vec![file("a.proto", "\nmessage A { Nope x = 1; }")],
        &[],
    ));
    assert!(
        unknown.starts_with("a.proto:3: ") && unknown.contains("Nope"),
        "{unknown}"
    );
    let circle = [
        file("a.proto", "import \"b.proto\"; message A {}"),
        file("b.proto", "import \"a.proto\"; message B {}"),
    ];
    let circle = why(compile(circle.to_vec(), &[]));
    assert!(circle.contains("a circle"), "{circle}");
    let twice = why(compile(
        vec![file("a.proto", ""), file("./a.proto", "")],
        &[],
    ));
    assert!(twice.contains("given twice"), "{twice}");
}

#[test]
fn options_of_extensions_are_left_out_and_plain_ones_stay() {
    let deep = format!("{}{}", "{ a: ".repeat(200_000), "}".repeat(200_000));
    let text = format!(
        "package p; import \"google/protobuf/descriptor.proto\";
         message A {{ int32 x = 1 [deprecated = true, (own) = {{ a: 1 }}]; }}
         service S {{ rpc Get(A) returns (A) {{ option (http) = {deep}; option deprecated = true; }} }}"
    );
    let schema = compile(vec![file("a.proto", &text)], &[]).unwrap();
    let service = schema.pool.get_service_by_name("p.S").unwrap();
    let method = service.methods().next().unwrap();
    assert!(
        method
            .method_descriptor_proto()
            .options
            .as_ref()
            .unwrap()
            .deprecated()
    );
}

#[test]
fn very_deep_and_very_many_messages_are_refused() {
    let deep = format!("{}{}", "message A {".repeat(100_000), "}".repeat(100_000));
    why(compile(vec![file("a.proto", &deep)], &[]));
    let many = "message A{}".repeat(MAX_BYTES / 11 - 10);
    let many = why(compile(vec![file("a.proto", &many)], &[]));
    assert!(!many.is_empty());
    let marks = why(compile(
        vec![file("a.proto", &";".repeat(MAX_MARKS + 1))],
        &[],
    ));
    assert!(marks.contains("too much"), "{marks}");
    let long = why(compile(vec![file("a.proto", &" ".repeat(MAX_BYTES))], &[]));
    assert!(long.contains("16 MiB"), "{long}");
}

fn set(files: Vec<FileDescriptorProto>) -> Vec<u8> {
    FileDescriptorSet { file: files }.encode_to_vec()
}

fn named(name: &str) -> FileDescriptorProto {
    FileDescriptorProto {
        name: Some(name.into()),
        ..FileDescriptorProto::default()
    }
}

#[test]
fn a_broken_descriptor_set_is_refused_at_every_cut() {
    let schema = compile(
        vec![file("a.proto", "package p; message A { B b = 1; } message B { map<string, int32> m = 1; } service S { rpc G(A) returns (B); }")],
        &[],
    )
    .unwrap();
    for cut in 0..schema.bytes.len() {
        assert!(from_set(&schema.bytes[..cut]).is_err(), "{cut}");
    }
    for bytes in [
        &b"not one"[..],
        b"\x0a\x02\xff\xff",
        b"\x12\x00",
        &[0x0a, 0x80],
    ] {
        assert!(from_set(bytes).is_err(), "{bytes:?}");
    }
    assert!(from_set(&vec![0; MAX_BYTES + 1]).is_err());
}

#[test]
fn a_small_set_that_grows_large_is_refused_before_it_is_read() {
    // Two bytes for each empty message, field and option.
    for tags in [&[4][..], &[4, 2], &[4, 3, 3], &[8, 10]] {
        let mut bytes = [0x0a, 0x00].repeat(0);
        let (last, above) = tags.split_last().unwrap();
        for _ in 0..MAX_ELEMENTS + 2 {
            bytes.extend([(last << 3) | 2, 0]);
        }
        for tag in above.iter().rev().chain(&[1]) {
            let mut outer = vec![(tag << 3) | 2];
            prost::encoding::encode_varint(bytes.len() as u64, &mut outer);
            outer.append(&mut bytes);
            bytes = outer;
        }
        let refused = why(from_set(&bytes));
        assert!(refused.contains("too much"), "{tags:?}: {refused}");
    }
    let many = (0..=MAX_FILES)
        .map(|n| named(&format!("{n}.proto")))
        .collect();
    assert!(why(from_set(&set(many))).contains("2000 files"));
}

#[test]
fn what_costs_more_than_its_size_is_refused() {
    // Messages in messages, each with a long name.
    let mut nested = DescriptorProto {
        name: Some("a".repeat(1_000_000)),
        ..DescriptorProto::default()
    };
    nested.nested_type = (0..100)
        .map(|n| DescriptorProto {
            name: Some(format!("m{n}")),
            ..DescriptorProto::default()
        })
        .collect();
    let mut long = named("a.proto");
    long.message_type.push(nested);
    // A package of very many parts.
    let mut parts = named("a.proto");
    parts.package = Some(vec!["p"; 1000].join("."));
    // Every field against every reserved range.
    let mut ranges = DescriptorProto {
        name: Some("A".into()),
        ..DescriptorProto::default()
    };
    for n in 1..2_000 {
        ranges.field.push(FieldDescriptorProto {
            name: Some(format!("f{n}")),
            number: Some(n),
            label: Some(Label::Optional.into()),
            r#type: Some(Type::Int32.into()),
            ..FieldDescriptorProto::default()
        });
        ranges.reserved_range.push(ReservedRange {
            start: Some(1),
            end: Some(5_000),
        });
    }
    let mut stepped = named("a.proto");
    stepped.message_type.push(ranges);
    for bad in [long, parts, stepped] {
        let refused = why(from_set(&set(vec![bad])));
        assert!(refused.contains("too much"), "{refused}");
    }
    // Public imports whose paths double with every second file.
    let mut files = vec![named("0.proto"), named("1.proto")];
    for n in 2..200 {
        let mut next = named(&format!("{n}.proto"));
        next.dependency = vec![format!("{}.proto", n - 1), format!("{}.proto", n - 2)];
        next.public_dependency = vec![0, 1];
        files.push(next);
    }
    assert!(why(from_set(&set(files))).contains("too much"));
}

#[test]
fn comments_are_left_out_and_a_repeated_file_counts_once() {
    let parsed = File::from_source("a.proto", "// a note\nmessage A {}").unwrap();
    let mut one = parsed.file_descriptor_proto().clone();
    assert!(one.source_code_info.is_some());
    let schema = from_set(&set(vec![one.clone(), one.clone()])).unwrap();
    let bytes = String::from_utf8_lossy(&schema.bytes).into_owned();
    assert!(!bytes.contains("a note"));
    one.service.push(ServiceDescriptorProto {
        name: Some("S".into()),
        method: vec![MethodDescriptorProto::default()],
        ..ServiceDescriptorProto::default()
    });
    let two = why(from_set(&set(vec![
        parsed.file_descriptor_proto().clone(),
        one,
    ])));
    assert!(two.contains("two files have this name"), "{two}");
}
