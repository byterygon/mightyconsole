use prost_types::field_descriptor_proto::{Label, Type};
use prost_types::{
    EnumValueDescriptorProto, MethodDescriptorProto, descriptor_proto::ReservedRange,
};
use std::time::{Duration, Instant};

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
        Err(missing) => panic!("{missing:?}"),
        Ok(schema) => panic!("{} bytes were taken", schema.bytes.len()),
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
    // Two bytes for each empty message and field.
    for tags in [&[4][..], &[4, 2], &[4, 3, 3]] {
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

/// Runs `work`, which took minutes or gigabytes without its limit, within what a slow machine and
/// a debug build need.
fn soon<T>(what: &str, work: impl FnOnce() -> T) -> T {
    let started = Instant::now();
    let out = work();
    let took = started.elapsed();
    assert!(took < Duration::from_secs(60), "{what}: {took:?}");
    out
}

fn message(name: &str, field: Vec<FieldDescriptorProto>) -> DescriptorProto {
    DescriptorProto {
        name: Some(name.into()),
        field,
        ..DescriptorProto::default()
    }
}

fn int(n: i32) -> FieldDescriptorProto {
    FieldDescriptorProto {
        name: Some(format!("f{n}")),
        number: Some(if n < 19_000 { n } else { n + 1_000 }),
        label: Some(Label::Optional.into()),
        r#type: Some(Type::Int32.into()),
        ..FieldDescriptorProto::default()
    }
}

fn enumeration(values: impl Iterator<Item = i32>) -> EnumDescriptorProto {
    let value = |n| EnumValueDescriptorProto {
        name: Some(format!("V{n}")),
        number: Some(n),
        options: None,
    };
    EnumDescriptorProto {
        name: Some("E".into()),
        value: values.map(value).collect(),
        ..EnumDescriptorProto::default()
    }
}

#[test]
fn long_file_names_and_very_many_imports_are_refused() {
    let long = "n".repeat(MAX_NAME + 1);
    let of_set = why(from_set(&set(vec![named(&long)])));
    assert!(of_set.contains("too long a name"), "{of_set}");
    let of_text = why(compile(vec![file(&long, "message A {}")], &[]));
    assert!(of_text.contains("too long a name"), "{of_text}");

    let mut many = named("a.proto");
    many.dependency = vec![String::new(); MAX_FILES + 1];
    let of_set = why(from_set(&set(vec![many])));
    assert!(of_set.contains("too many imports"), "{of_set}");
    let imports = "import \"b.proto\";".repeat(MAX_FILES + 1);
    let of_text = why(compile(vec![file("a.proto", &imports)], &[]));
    assert!(of_text.contains("too many imports"), "{of_text}");

    // Each import is looked for in every import path.
    let paths: Vec<String> = (0..1_000).map(|n| n.to_string()).collect();
    let imports: String = (0..1_500)
        .map(|n| format!("import \"{n}.proto\";"))
        .collect();
    let refused = why(compile(vec![file("a.proto", &imports)], &paths));
    assert!(refused.contains("import too much"), "{refused}");
    // As many missing ones as there are places for.
    let missing = compile(vec![file("a.proto", &imports)], &[]).unwrap_err();
    assert!(
        matches!(&missing, Refused::Missing(names) if names.len() == MAX_MISSING),
        "{missing:?}"
    );
}

#[test]
fn many_options_in_text_are_read_soon_and_an_error_there_still_has_its_line() {
    let fields = |of: &str| -> String {
        let field = |n| format!("{of} f{n} = {n} [deprecated = true];\n");
        (0..400)
            .map(|m| {
                let all: String = (1..=100).map(field).collect();
                format!("message M{m} {{\n{all}}}\n")
            })
            .collect()
    };
    let good = soon("options", || {
        compile(vec![file("a.proto", &fields("bool"))], &[])
    });
    assert_eq!(good.unwrap().pool.all_messages().count(), 400);
    let bad = soon("options of unknown types", || {
        why(compile(vec![file("a.proto", &fields("Nope"))], &[]))
    });
    assert!(
        bad.starts_with("a.proto:3: ") && bad.contains("Nope"),
        "{bad}"
    );
    // One behind options that are left out: the line of what it belongs to, not another's.
    let fields = "message A {
  int32 a = 1 [(x) = 1,
    (y) = 2];
  int32 b = 2 [(x) = 1, nonsense = true];
}
enum E { option (x) = 1; ZERO = 0; }";
    let bad = why(compile(vec![file("a.proto", fields)], &[]));
    assert!(bad.starts_with("a.proto:5: "), "{bad}");
    let own = "message A {
  message B {
    option (x) = 1;
    option (y) = 1;
    option nonsense = true;
  }
}";
    let bad = why(compile(vec![file("a.proto", own)], &[]));
    assert!(bad.starts_with("a.proto:3: "), "{bad}");
}

#[test]
fn what_the_pool_does_more_than_once_for_each_thing_is_limited() {
    // A default is looked for among all values of its enumeration, and nothing here reads it.
    let mut defaults = named("a.proto");
    defaults.enum_type.push(enumeration(0..30_000));
    let field = |n| FieldDescriptorProto {
        r#type: Some(Type::Enum.into()),
        type_name: Some(".E".into()),
        default_value: Some("V29999".into()),
        ..int(n)
    };
    let fields = (1..30_000).map(field).collect();
    defaults.message_type.push(message("A", fields));
    let read = soon("defaults", || from_set(&set(vec![defaults])).unwrap());
    let a = read.pool.get_message_by_name("A").unwrap();
    let kept = a.get_field_by_name("f1").unwrap();
    assert_eq!(kept.field_descriptor_proto().default_value, None);

    // Numbers that do not ascend are moved for each value.
    let mut turned = named("a.proto");
    turned.enum_type.push(enumeration((0..100_000).rev()));
    // A name without a leading dot is tried below each part of its scope.
    let mut dotted = named("a.proto");
    let relative = |n| FieldDescriptorProto {
        r#type: Some(Type::Message.into()),
        type_name: Some("no.where".into()),
        ..int(n)
    };
    let scope = vec!["a"; 2_000].join(".");
    let fields = (1..1_000).map(relative).collect();
    dotted.message_type.push(message(&scope, fields));
    // A clash for every field and reserved range.
    let mut clashes = message("A", (1..=900).map(int).collect());
    clashes.reserved_range = vec![
        ReservedRange {
            start: Some(1),
            end: Some(1_000),
        };
        900
    ];
    let mut reserved = named("a.proto");
    reserved.message_type.push(clashes);
    let mut weak = named("a.proto");
    weak.weak_dependency = vec![9; MAX_FILES + 1];
    for (what, bad) in [
        ("values", turned),
        ("scopes", dotted),
        ("clashes", reserved),
        ("weak imports", weak),
    ] {
        let refused = soon(what, || why(from_set(&set(vec![bad]))));
        assert!(refused.contains("too much"), "{what}: {refused}");
    }
    // Every import of a file looks through the public ones of the same file.
    let mut files: Vec<_> = (0..1_900).map(|n| named(&format!("{n}.proto"))).collect();
    for n in 0..90 {
        let mut all = named(&format!("all{n}.proto"));
        all.dependency = (0..1_900).map(|n| format!("{n}.proto")).collect();
        all.public_dependency = (0..1_900).collect();
        files.push(all);
    }
    let refused = why(from_set(&set(files)));
    assert!(refused.contains("too much"), "{refused}");
}

#[test]
fn what_lies_in_or_after_a_group_counts() {
    let nested = |tag: u8, inner: &[u8]| {
        let mut out = vec![(tag << 3) | 2];
        prost::encoding::encode_varint(inner.len() as u64, &mut out);
        out.extend(inner);
        out
    };
    let options = nested(8, &[0xba, 0x3e, 0x00].repeat(MAX_ELEMENTS + 1));
    let group = |tag: u8| [(tag << 3) | 3, (tag << 3) | 4];
    let after = [&group(15)[..], &options].concat();
    let refused = why(from_set(&nested(1, &nested(4, &nested(2, &after)))));
    assert!(refused.contains("too much"), "{refused}");
    // An empty group alone does no harm.
    let mut one = named("a.proto").encode_to_vec();
    one.extend(group(15));
    assert_eq!(names(&from_set(&nested(1, &one)).unwrap()), ["a.proto"]);
    // The parts of an option's name.
    let named = |parts: usize| {
        let name = vec!["a"; parts].join(".");
        file(
            "a.proto",
            &format!("message A {{ int32 x = 1 [({name}).{name} = 1]; }}"),
        )
    };
    let refused = why(compile(vec![named(MAX_PARTS)], &[]));
    assert!(refused.contains("too many parts"), "{refused}");
    compile(vec![named(MAX_PARTS - 1)], &[]).unwrap();
    // The same in a set, which has them as they are.
    let parts = [0x12, 0x00].repeat(MAX_ELEMENTS + 1);
    let option = nested(8, &{
        let mut one = vec![0xba, 0x3e];
        prost::encoding::encode_varint(parts.len() as u64, &mut one);
        one.extend(parts);
        one
    });
    let refused = why(from_set(&nested(1, &nested(4, &nested(2, &option)))));
    assert!(refused.contains("too much"), "{refused}");
}

/// `count` fields as a large API writes them: over many files, each with options of its own.
fn annotated(count: usize) -> Vec<(String, String)> {
    let file = |n: usize| {
        let field = |f: usize| {
            format!(
                "string display_name_{f} = {f} [(google.api.field_behavior) = OUTPUT_ONLY, \
                 (google.api.resource_reference).type = \"a.example/Thing\", deprecated = true];\n"
            )
        };
        let messages: String = (0..10)
            .map(|m| {
                let fields: String = (1..=50).map(field).collect();
                format!("message Thing{m} {{\n{fields}}}\n")
            })
            .collect();
        let text = format!(
            "package acme.v1.m{n};\n{messages}service S {{ rpc Get(Thing0) returns (Thing1) {{
             option (google.api.http) = {{ get: \"/v1/{{name=things/*}}\" }}; }} }}"
        );
        super::tests::file(&format!("acme/v1/m{n}.proto"), &text)
    };
    (0..count / 500).map(file).collect()
}

#[test]
fn a_large_api_with_annotations_is_taken_from_text_and_from_a_set() {
    let files = annotated(50_000);
    let schema = compile(files.clone(), &[]).unwrap();
    assert_eq!(schema.pool.files().count(), 100);
    // As `protoc` writes it: JSON names, and the options of extensions as fields it does not know.
    let of_protoc = |(path, text): &(String, String)| {
        let parsed = File::from_source(path, text).unwrap();
        let mut file = parsed.file_descriptor_proto().clone();
        only_what_is_read(&mut file);
        let mut bytes = Vec::new();
        for m in &mut file.message_type {
            for f in &mut m.field {
                f.json_name = Some(format!("displayName{}", f.number()));
                f.options = Some(prost_types::FieldOptions {
                    deprecated: Some(true),
                    ..prost_types::FieldOptions::default()
                });
            }
        }
        prost::encoding::message::encode(1, &file, &mut bytes);
        bytes
    };
    let set: Vec<u8> = files.iter().flat_map(of_protoc).collect();
    assert_eq!(from_set(&set).unwrap().pool.files().count(), 100);
}

#[test]
fn what_is_taken_just_below_a_limit_reads_back_from_where_it_is_kept() {
    // Elements: 100 files, each with a package, a message and its fields.
    let each = MAX_ELEMENTS / 100 - 10;
    let fields = |n: usize| {
        let field = |f| format!("string display_name_{f} = {f};");
        let all: String = (1..=each).map(field).collect();
        file(
            &format!("{n}.proto"),
            &format!("package p{n}; message A {{ {all} }}"),
        )
    };
    let many: Vec<_> = (0..100).map(fields).collect();
    // Names: those below a long one, and types that are kept with it.
    let long = "A".repeat(50_000);
    let fields: String = (1..=100).map(|f| format!("B x{f} = {f};")).collect();
    let nested: String = (0..1_650).map(|n| format!("message M{n} {{}}")).collect();
    let long = vec![file(
        "a.proto",
        &format!("message {long} {{ message B {{}} {fields} {nested} }}"),
    )];
    for (what, files) in [("elements", many), ("names", long)] {
        let files = files.into_iter();
        let descriptors = files.map(|(path, text)| {
            let parsed = File::from_source(&path, &text).unwrap();
            (parsed.file_descriptor_proto().clone(), (path, text))
        });
        let (descriptors, files): (Vec<_>, Vec<_>) = descriptors.unzip();
        for (how, taken) in [
            ("text", compile(files, &[])),
            ("set", from_set(&set(descriptors.clone()))),
            ("reflection", {
                let mut reader = Reader::default();
                let read = descriptors.iter().map(|f| reader.file(&f.encode_to_vec()));
                assemble(read.collect::<Result<_, _>>().unwrap())
            }),
        ] {
            let taken = taken.unwrap_or_else(|e| panic!("{what} from {how}: {e:?}"));
            let back = kept(&taken.bytes).unwrap_or_else(|e| panic!("{what} from {how}: {e}"));
            let all = |pool: &DescriptorPool| pool.all_messages().map(|m| m.fields().len()).sum();
            let counts: [usize; 2] = [all(&taken.pool), all(&back)];
            assert_eq!(counts[0], counts[1], "{what} from {how}");
            // The kept form is over a limit that the given one is within.
            if what == "names" {
                assert!(why(from_set(&taken.bytes)).contains("too much"), "{how}");
            }
        }
    }
    let schema = compile(vec![file("a.proto", "message A {}")], &[]).unwrap();
    assert!(kept(&schema.bytes[..schema.bytes.len() - 1]).is_err());
}

#[test]
fn names_and_extensions_are_taken_up_to_their_limits() {
    // One name of 1,000 for each message, with its file's.
    let weight = |messages: usize| {
        let name = |n| format!("{n:0>1000}");
        let mut one = named("a.proto");
        one.message_type = (0..messages)
            .map(|n| message(&name(n), Vec::new()))
            .collect();
        let mut w = Weight {
            file: "a.proto".len(),
            ..Weight::default()
        };
        let scope = Scope::default().with("");
        one.message_type.iter().for_each(|m| w.message(scope, m));
        w
    };
    let one = weight(1).names;
    let most = MAX_NAMES / one;
    assert!(!weight(most).too_much());
    assert!(weight(most + 1).too_much());

    let extended = |extensions: i32, ranges: usize| {
        let range = |n: usize| prost_types::descriptor_proto::ExtensionRange {
            start: Some(100_000 + n as i32),
            end: Some(100_001 + n as i32),
            options: None,
        };
        let mut a = message("A", Vec::new());
        a.extension_range = (0..ranges).map(range).collect();
        let mut one = named("a.proto");
        one.message_type.push(a);
        one.extension = (0..extensions)
            .map(|n| FieldDescriptorProto {
                extendee: Some(".A".into()),
                number: Some(100_000 + n),
                ..int(n)
            })
            .collect();
        from_set(&set(vec![one]))
    };
    let ranges = 1_000;
    let most = i32::try_from(MAX_EXTENDED / ranges).unwrap();
    extended(most, ranges).unwrap();
    let refused = why(extended(most + 1, ranges));
    assert!(refused.contains("too much"), "{refused}");
}

#[test]
fn text_that_the_parser_multiplies_is_refused_before_it_is_parsed() {
    let ranges: Vec<String> = (1..5_000).map(|n| format!("{n} to {n}")).collect();
    let options = vec!["(a) = 1"; 1_000].join(",");
    let text = |before: &str| {
        format!(
            "{before} message A {{ extensions {} [{options}]; }}",
            ranges.join(",")
        )
    };
    for before in [
        "",
        "// extensions 1;\n",
        "option a = \"/*\";",
        "option a = '\\'/*';",
        "/* \" */",
    ] {
        let refused = why(compile(vec![file("a.proto", &text(before))], &[]));
        assert!(refused.contains("too much"), "{before}: {refused}");
    }
    let few = "message A { extensions 100 to 200, 300 to 400 [(a) = 1, (b) = 2]; }";
    let few = vec![("a.proto".to_owned(), format!("syntax = \"proto2\"; {few}"))];
    compile(few, &[]).unwrap();

    // Each wrong character is an error that the parser keeps, also behind a string that only
    // looks as if it had ended before a comment.
    for before in ["", "option a = \"\\x\" /*\n"] {
        let junk = format!("{before}{}", "@".repeat(MAX_MARKS + 1));
        let refused = why(compile(vec![file("a.proto", &junk)], &[]));
        assert!(refused.contains("too much"), "{refused}");
    }
    // Comments cost nothing.
    let comments = "// a, b; (c).\n/* d, e. */".repeat(300_000);
    compile(
        vec![file("a.proto", &format!("{comments}message A {{}}"))],
        &[],
    )
    .unwrap();
}
