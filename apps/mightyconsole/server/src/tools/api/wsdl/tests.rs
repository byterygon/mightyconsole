use super::*;

/// The lab's WSDL, as its stand-in serves it.
const INVOICES: &str = include_str!("../../../../../lab/tools/labtools/api_pages/invoices.wsdl");

fn file(name: &str, text: &str) -> File {
    File {
        name: name.to_owned(),
        bytes: text.as_bytes().to_vec(),
    }
}

fn base() -> Url {
    Url::parse("https://shop.example/v1/").unwrap()
}

fn read_all(files: &[(&str, &str)]) -> ApiWsdlReadOutput {
    let files = files.iter().map(|(n, t)| file(n, t)).collect();
    read(files, &base(), std::iter::empty())
}

fn why(files: &[(&str, &str)]) -> ApiWsdlRefused {
    let out = read_all(files);
    assert!(out.bindings.is_empty() && out.missing.is_empty());
    out.refused.expect("refused")
}

/// A document/literal WSDL with one operation, `Do`, whose message is the element `m:Do` of
/// `schemas`.
fn wsdl(schemas: &str) -> String {
    wsdl_of(
        schemas,
        r#"<w:part name="p" element="m:Do"/>"#,
        r#"<s:body use="literal"/>"#,
        "",
    )
}

fn wsdl_of(schemas: &str, parts: &str, body: &str, style: &str) -> String {
    format!(
        r#"<w:definitions xmlns:w="{WSDL}" xmlns:s="{SOAP_11}" xmlns:x="{XSD}" xmlns:m="urn:m" targetNamespace="urn:m">
<w:types>{schemas}</w:types>
<w:message name="In">{parts}</w:message>
<w:portType name="P"><w:operation name="Do"><w:input message="m:In"/></w:operation></w:portType>
<w:binding name="B" type="m:P"><s:binding {style} transport="http://schemas.xmlsoap.org/soap/http"/>
<w:operation name="Do"><s:operation soapAction=""/><w:input>{body}</w:input></w:operation></w:binding>
</w:definitions>"#
    )
}

fn schema(content: &str) -> String {
    format!(
        r#"<x:schema targetNamespace="urn:m" elementFormDefault="qualified">{content}</x:schema>"#
    )
}

/// The envelope of the only operation.
fn envelope(files: &[(&str, &str)]) -> String {
    let out = read_all(files);
    assert_eq!(out.refused, None);
    let operation = &out.bindings[0].operations[0];
    assert_eq!(operation.unable, None);
    let text = operation.request.clone().unwrap().body.unwrap().text;
    // Whatever the schema says, the sample is XML, and no variable is filled in from it.
    let left = &mut 100_000;
    xml::read(text.as_bytes(), left).unwrap_or_else(|e| panic!("{e:?}: {text}"));
    assert!(!text.contains("{{"), "{text}");
    // The reader above does not mind two hyphens in a comment, a server may.
    for comment in text.split("<!--").skip(1) {
        let (inside, _) = comment.split_once("-->").unwrap();
        assert!(!inside.contains("--") && !inside.ends_with('-'), "{text}");
    }
    text
}

fn sample(content: &str) -> String {
    envelope(&[("a.wsdl", &wsdl(&schema(content)))])
}

/// `Do` as an element with these parts.
fn sequence(parts: &str) -> String {
    format!(
        r#"<x:element name="Do"><x:complexType><x:sequence>{parts}</x:sequence></x:complexType></x:element>"#
    )
}

#[test]
fn a_wsdl_gives_a_request_for_each_operation() {
    let out = read_all(&[("invoices.wsdl", INVOICES)]);
    assert_eq!((out.refused, out.missing.len()), (None, 0));
    let names: Vec<_> = out
        .bindings
        .iter()
        .map(|b| (b.name.as_str(), b.soap.as_deref(), b.folder.as_str()))
        .collect();
    // Two bindings of one service: each folder has its own name.
    assert_eq!(
        names,
        [
            ("InvoiceSoap", Some("1.1"), "InvoiceSoap"),
            ("InvoiceSoap12", Some("1.2"), "InvoiceSoap12")
        ]
    );
    let binding = &out.bindings[0];
    // Shown, and in no request: only its path is, below the environment's base URL.
    assert_eq!(
        binding.address.as_deref(),
        Some("http://erp.internal.example:8080")
    );
    assert_eq!(binding.operations.len(), 5);
    assert_eq!(binding.operations[4].unable, Some(ApiWsdlUnable::Encoded));
    let made: Vec<_> = binding
        .operations
        .iter()
        .filter_map(|o| o.request.clone())
        .collect();
    assert_eq!(made.len(), 4);
    assert!(
        !serde_json::to_string(&made)
            .unwrap()
            .contains("erp.internal")
    );
    let get = &made[0];
    assert_eq!(get.method.as_deref(), Some("POST"));
    assert_eq!(get.path.as_deref(), Some("/services/invoices"));
    assert_eq!(get.headers[0].name, "SOAPAction");
    assert_eq!(get.headers[0].value, "\"urn:example:invoices/GetInvoice\"");
    let body = get.body.clone().unwrap();
    assert_eq!(body.media_type, "text/xml; charset=utf-8");
    assert_eq!(
        body.text,
        r#"<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"
    xmlns:inv="urn:example:invoices">
  <soap:Body>
    <inv:GetInvoice>
      <inv:number>string</inv:number>
      <!-- optional: <inv:language>en</inv:language> -->
    </inv:GetInvoice>
  </soap:Body>
</soap:Envelope>"#
    );
    let create = made[1].body.clone().unwrap().text;
    for part in [
        "<inv:currency>EUR</inv:currency>",
        "<!-- optional: <inv:due>2026-01-01</inv:due> -->",
        "<inv:line position=\"1\">",
        "<inv:email>string</inv:email>\n      <!-- or instead: inv:postalAddress -->",
    ] {
        assert!(create.contains(part), "{part} in {create}");
    }
    // SOAP 1.2: the action is part of the media type.
    let twelve = out.bindings[1].operations[0].request.clone().unwrap();
    assert!(twelve.headers.is_empty());
    let body = twelve.body.unwrap();
    assert_eq!(
        body.media_type,
        "application/soap+xml; charset=utf-8; action=\"urn:example:invoices/GetInvoice\""
    );
    assert!(
        body.text
            .contains("http://www.w3.org/2003/05/soap-envelope")
    );
    // Each can be saved as it is.
    for draft in made {
        super::super::requests::check_draft(&draft).unwrap();
    }
}

#[test]
fn a_file_with_a_dtd_is_refused() {
    let dtd = r#"<?xml version="1.0"?>
<!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>
<x>&e;</x>"#;
    let refused = why(&[("invoices.wsdl", INVOICES), ("types.xsd", dtd)]);
    assert_eq!(
        (refused.file.as_str(), refused.line, refused.why),
        ("types.xsd", Some(2), ApiWsdlWhy::Dtd)
    );
    // Wherever it stands and however it is written.
    for text in [
        "<!DOCTYPE x SYSTEM \"http://127.0.0.1/x.dtd\"><x/>",
        "<!doctype x><x/>",
        "<x><!DOCTYPE x></x>",
        "<x/>\n<!DOCTYPE x>",
    ] {
        assert_eq!(why(&[("a.wsdl", text)]).why, ApiWsdlWhy::Dtd, "{text}");
    }
    // An entity without one is not known.
    assert_eq!(why(&[("a.wsdl", "<x a='&e;'/>")]).why, ApiWsdlWhy::NotXml);
}

#[test]
fn files_that_are_not_these_are_refused() {
    let deep = |n: usize| format!("{}{}", "<a>".repeat(n), "</a>".repeat(n));
    for (text, expected) in [
        ("", ApiWsdlWhy::NotXml),
        ("not xml", ApiWsdlWhy::NotXml),
        ("<a><b></a>", ApiWsdlWhy::NotXml),
        ("<a>", ApiWsdlWhy::NotXml),
        ("<a/><b/>", ApiWsdlWhy::NotXml),
        ("<p:a/>", ApiWsdlWhy::NotXml),
        ("<html/>", ApiWsdlWhy::Neither),
        (&deep(64), ApiWsdlWhy::Neither),
        (&deep(65), ApiWsdlWhy::TooDeep),
    ] {
        assert_eq!(why(&[("a.wsdl", text)]).why, expected, "{text}");
    }
    let only = format!("<x:schema xmlns:x='{XSD}'/>");
    assert_eq!(why(&[("a.xsd", &only)]).why, ApiWsdlWhy::NoWsdl);
    let utf16 = File {
        name: "a.wsdl".into(),
        bytes: vec![0xff, 0xfe, b'<', 0],
    };
    let out = read(vec![utf16], &base(), std::iter::empty());
    assert_eq!(out.refused.unwrap().why, ApiWsdlWhy::NotUtf8);
    // The parts of all files are counted together, and one element's attributes.
    let half = format!(
        "<x:schema xmlns:x='{XSD}'>{}</x:schema>",
        "<a/>".repeat(260_000)
    );
    let refused = why(&[("a.xsd", &half), ("b.xsd", &half)]);
    assert_eq!(
        (refused.file.as_str(), refused.why),
        ("b.xsd", ApiWsdlWhy::TooLarge)
    );
    let many: String = (0..300).map(|n| format!(" a{n}=''")).collect();
    assert_eq!(
        why(&[("a", &format!("<a{many}/>"))]).why,
        ApiWsdlWhy::TooLarge
    );
    let operations = "<w:operation name='o'/>".repeat(1001);
    let text = format!(
        "<w:definitions xmlns:w='{WSDL}'><w:binding name='b'>{operations}</w:binding></w:definitions>"
    );
    assert_eq!(why(&[("a", &text)]).why, ApiWsdlWhy::TooLarge);
}

#[test]
fn a_small_file_that_asks_for_much_work_is_refused() {
    // A type with many parts that say nothing, looked through by each element that has it.
    let uses = r#"<x:element name="e" type="m:Big"/>"#.repeat(3000);
    let big = |parts: usize| {
        let foreign = "<a/>".repeat(parts);
        let big = format!(r#"<x:complexType name="Big">{foreign}</x:complexType>"#);
        wsdl(&schema(&format!("{}{big}", sequence(&uses))))
    };
    assert_eq!(read_all(&[("a", &big(10))]).refused, None);
    assert_eq!(why(&[("a", &big(400_000))]).why, ApiWsdlWhy::TooLarge);
    // A namespace is looked at again with each name in it.
    let long = |ns: usize, parts: usize| {
        let ns = format!("urn:{}", "n".repeat(ns));
        let parts = r#"<x:element name="e"/>"#.repeat(parts);
        wsdl(&format!(
            r#"<x:schema targetNamespace="{ns}">{parts}</x:schema>"#
        ))
    };
    assert_eq!(read_all(&[("a", &long(8000, 10))]).refused, None);
    assert_eq!(why(&[("a", &long(9000, 1))]).why, ApiWsdlWhy::TooLarge);
    assert_eq!(
        why(&[("a", &long(8000, 160_000))]).why,
        ApiWsdlWhy::TooLarge
    );
    // Each binding is looked for among the ports, and is counted without an operation too.
    let services = |bindings: usize, ports: usize| {
        let port = r#"<w:port name="p" binding="m:X"><s:address location=""/></w:port>"#;
        let more = format!(
            "{}<w:service name='S'>{}</w:service></w:definitions>",
            "<w:binding name='x'/>".repeat(bindings),
            port.repeat(ports)
        );
        wsdl("").replace("</w:definitions>", &more)
    };
    assert_eq!(read_all(&[("a", &services(990, 1000))]).refused, None);
    assert_eq!(why(&[("a", &services(1000, 1))]).why, ApiWsdlWhy::TooLarge);
    assert_eq!(why(&[("a", &services(1, 1001))]).why, ApiWsdlWhy::TooLarge);
    // Many operations of one name are told apart by looking at each.
    let same = r#"<w:operation name="Do"><w:input message="m:In"/></w:operation>"#;
    let bound = r#"<w:operation name="Do"/>"#.repeat(900);
    let text = wsdl("")
        .replace(same, &same.repeat(30_000))
        .replace("</w:binding>", &format!("{bound}</w:binding>"));
    assert_eq!(why(&[("a", &text)]).why, ApiWsdlWhy::TooLarge);
}

#[test]
fn the_parts_of_a_message_are_steps_too() {
    let part = r#"<w:part name="p" type="x:int"/>"#.repeat(5000);
    let body = r#"<s:body use="literal" namespace="urn:n" parts="q p"/>"#;
    let text = envelope(&[("a", &wsdl_of("", &part, body, "style='rpc'"))]);
    assert!(text.len() < MAX_SAMPLE + 1000, "{}", text.len());
    assert!(text.contains("too large for a sample"));
    let part = r#"<w:part name="p" element="m:None"/>"#.repeat(5000);
    let text = envelope(&[("a", &wsdl_of("", &part, r#"<s:body use="literal"/>"#, ""))]);
    assert!(text.len() < MAX_SAMPLE + 1000, "{}", text.len());
    // Their names are looked at again for each operation.
    let part = format!(r#"<w:part name="{}"/>"#, "p".repeat(8000)).repeat(600);
    let one = r#"<w:operation name="Do"><s:operation soapAction=""/><w:input><s:body use="literal" parts="q"/></w:input></w:operation>"#;
    let text = wsdl_of("", &part, r#"<s:body use="literal"/>"#, "")
        .replace("</w:binding>", &format!("{}</w:binding>", one.repeat(900)));
    assert_eq!(why(&[("a", &text)]).why, ApiWsdlWhy::TooLarge);
}

#[test]
fn many_large_operations_are_all_made() {
    let one = |nested: usize| {
        let mut types = String::new();
        let mut elements = String::new();
        for t in 0..1000 {
            let fields: String = (0..12)
                .map(|f| match f < nested {
                    true => format!(
                        r#"<x:element name="nested{f}" type="m:Type{}"/>"#,
                        (t * 7 + f + 1) % 1000
                    ),
                    false => format!(r#"<x:element name="someField{f}" type="x:string"/>"#),
                })
                .collect();
            let _ = write!(
                types,
                r#"<x:complexType name="Type{t}"><x:sequence>{fields}</x:sequence></x:complexType>"#
            );
        }
        let (mut messages, mut port, mut bound) = (String::new(), String::new(), String::new());
        for n in 0..500 {
            let _ = write!(elements, r#"<x:element name="Op{n}" type="m:Type{n}"/>"#);
            let _ = write!(
                messages,
                r#"<w:message name="In{n}"><w:part name="p" element="m:Op{n}"/></w:message>"#
            );
            let _ = write!(
                port,
                r#"<w:operation name="Op{n}"><w:input message="m:In{n}"/></w:operation>"#
            );
            let _ = write!(
                bound,
                r#"<w:operation name="Op{n}"><w:input><s:body use="literal"/></w:input></w:operation>"#
            );
        }
        wsdl(&schema(&format!("{types}{elements}")))
            .replace(
                "<w:portType name=\"P\">",
                &format!("{messages}<w:portType name=\"P\">{port}"),
            )
            .replace("</w:binding>", &format!("{bound}</w:binding>"))
    };
    for nested in 0..=3 {
        let out = read_all(&[("a", &one(nested))]);
        assert_eq!(out.refused, None, "{nested}");
        let operations = &out.bindings[0].operations;
        // The first is that of `wsdl`, whose element is not there.
        assert_eq!(operations.len(), 501);
        for operation in operations {
            assert_eq!(operation.unable, None, "{nested} {}", operation.name);
            let text = operation.request.clone().unwrap().body.unwrap().text;
            xml::read(text.as_bytes(), &mut 100_000).unwrap();
            assert!(text.len() < MAX_SAMPLE + 1000, "{}", text.len());
            assert!(text.len() < MAX_SAMPLE || text.contains("too large for a sample"));
        }
    }
}

#[test]
fn what_has_to_be_there_goes_before_what_may_be() {
    let optional = r#"<x:element name="may" type="x:string" minOccurs="0"/>"#.repeat(400);
    let large = r#"<x:element name="in" type="x:string"/>"#.repeat(2000);
    let required = r#"<x:element name="must" type="x:string"/>"#.repeat(150);
    let one = format!(r#"<x:sequence minOccurs="0">{large}</x:sequence>"#);
    // Of a part that is begun its own rest is left out, and what is left out after it is said too.
    for (optional, rest, more) in [
        (optional.clone(), 0, 1),
        (one.clone(), 1, 0),
        (one + &optional, 1, 1),
    ] {
        let text = sample(&sequence(&format!("{optional}{required}")));
        assert_eq!(text.matches("<m:must>").count(), 150, "{text}");
        let said = |note: &str| text.matches(note).count();
        assert_eq!(said("above: the rest of it is left out"), rest);
        assert_eq!(said("<!-- more optional parts are left out"), more);
        assert!(!text.contains("too large for a sample"));
    }
    // The header has its own sample, and so its own notes.
    let both = r#"<s:header message="m:In" part="p" use="literal"/><s:body use="literal"/>"#;
    let part = r#"<w:part name="p" element="m:Do"/>"#;
    let text = envelope(&[("a", &wsdl_of(&schema(&sequence(&optional)), part, both, ""))]);
    assert_eq!(text.matches("more optional parts are left out").count(), 2);
}

#[test]
fn an_answer_that_is_full_says_so() {
    let content = sequence(&r#"<x:element name="e" type="x:string"/>"#.repeat(1000));
    let one = r#"<w:operation name="Do"><s:operation soapAction=""/><w:input><s:body use="literal"/></w:input></w:operation>"#;
    let text = wsdl(&schema(&content))
        .replace("</w:binding>", &format!("{}</w:binding>", one.repeat(900)));
    let out = read_all(&[("a", &text)]);
    let operations = &out.bindings[0].operations;
    let made = operations.iter().filter(|o| o.request.is_some()).count();
    assert!((500..600).contains(&made), "{made}");
    let full = Some(ApiWsdlUnable::TooLargeTogether);
    assert!(operations[made..].iter().all(|o| o.unable == full));
}

#[test]
fn an_envelope_that_cannot_be_cut_is_refused() {
    // One element with a kilobyte of attributes, a thousand times.
    let value = "&quot;".repeat(200);
    let attributes: String = (0..1000)
        .map(|n| format!(r#"<x:attribute name="a{n}" use="required" fixed="{value}"/>"#))
        .collect();
    let text = wsdl(&schema(&format!(
        r#"<x:element name="Do"><x:complexType>{attributes}</x:complexType></x:element>"#
    )));
    let out = read_all(&[("a", &text)]);
    let operation = &out.bindings[0].operations[0];
    assert_eq!(operation.unable, Some(ApiWsdlUnable::TooLarge));
}

#[tokio::test]
async fn a_cancelled_import_keeps_its_turn_until_its_work_ends() {
    static TURNS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    let (started, has_started) = tokio::sync::oneshot::channel();
    let (end, ends) = std::sync::mpsc::channel::<()>();
    let turn = TURNS.acquire().await.unwrap();
    let call = tokio::spawn(in_turn(turn, move || {
        let _ = started.send(());
        let _ = ends.recv();
        Ok(())
    }));
    has_started.await.unwrap();
    call.abort();
    assert!(call.await.unwrap_err().is_cancelled());
    assert_eq!(TURNS.available_permits(), 0);
    end.send(()).unwrap();
    let _next = TURNS.acquire().await.unwrap();
}

#[test]
fn an_import_that_is_not_there_is_listed_by_name() {
    let types = r#"<x:schema><x:import namespace="urn:t" schemaLocation="types/invoice-types.xsd"/></x:schema>"#;
    let main = wsdl(types)
        .replace("m:Do\"", "t:Do\"")
        .replace("xmlns:m=", "xmlns:t=\"urn:t\" xmlns:m=");
    let other = format!(
        r#"<x:schema xmlns:x="{XSD}" xmlns:t="urn:t" targetNamespace="urn:t">
<x:include schemaLocation="../common/money.xsd"/>
<x:import namespace="{XML}" schemaLocation="http://www.w3.org/2001/xml.xsd"/>
<x:element name="Do" type="t:Money"/></x:schema>"#
    );
    let missing = |files: &[(&str, &str)]| -> Vec<(String, String)> {
        let out = read_all(files);
        assert_eq!(out.refused, None);
        out.missing
            .into_iter()
            .map(|m| (m.name, m.needed_by))
            .collect()
    };
    assert_eq!(
        missing(&[("a.wsdl", &main)]),
        [("types/invoice-types.xsd".into(), "a.wsdl".into())]
    );
    // Uploads lose their folder: a file is found by its own name.
    assert_eq!(
        missing(&[("a.wsdl", &main), ("invoice-types.xsd", &other)]),
        [("../common/money.xsd".into(), "invoice-types.xsd".into())]
    );
    // What is known of the operation is made, and the sample says what it lacks.
    let text = envelope(&[("a.wsdl", &main), ("invoice-types.xsd", &other)]);
    assert!(
        text.contains("Money of urn:t is in none of the files"),
        "{text}"
    );
    // Included without a namespace of its own, it takes the other's.
    let money = format!(
        r#"<x:schema xmlns:x="{XSD}" elementFormDefault="qualified"><x:complexType name="Money"><x:sequence>
<x:element name="amount" type="Amount"/></x:sequence></x:complexType>
<x:simpleType name="Amount"><x:restriction base="x:decimal"><x:minInclusive value="1.5"/></x:restriction></x:simpleType></x:schema>"#
    );
    let all = [
        ("a.wsdl", main.as_str()),
        ("invoice-types.xsd", &other),
        ("money.xsd", &money),
    ];
    assert_eq!(missing(&all), []);
    let text = envelope(&all);
    assert!(text.contains("<t:amount>1.5</t:amount>"), "{text}");
    // Saved under another name, an import is known by its namespace.
    assert_eq!(
        missing(&[("a.wsdl", &main), ("x.xsd", &other), ("money.xsd", &money)]),
        []
    );
    // Two folders have a file of one name: the namespace says which one is here.
    let two = main.replace(
        "</w:types>",
        r#"<x:schema><x:import namespace="urn:u" schemaLocation="other/invoice-types.xsd"/></x:schema></w:types>"#,
    );
    assert_eq!(
        missing(&[
            ("a.wsdl", &two),
            ("invoice-types.xsd", &other),
            ("money.xsd", &money)
        ]),
        [("other/invoice-types.xsd".into(), "a.wsdl".into())]
    );
    let second = other.replace("urn:t", "urn:u");
    let both = [
        ("a.wsdl", two.as_str()),
        ("invoice-types.xsd", &other),
        ("invoice-types.xsd", &second),
        ("money.xsd", &money),
        // Chosen twice.
        ("money.xsd", &money),
    ];
    assert_eq!(missing(&both), []);
    assert!(envelope(&both).contains("<t:amount>1.5</t:amount>"));
    // An include finds its own among files of one name: without a namespace, or with the same.
    let stranger = second.replace("../common/money.xsd", "invoice-types.xsd");
    let of_name = [
        ("a.wsdl", main.as_str()),
        ("x.xsd", &other),
        ("money.xsd", &stranger),
    ];
    assert_eq!(
        missing(&of_name)[0],
        ("../common/money.xsd".into(), "x.xsd".into())
    );
    let with_stranger = [of_name[0], of_name[1], of_name[2], ("money.xsd", &money)];
    assert!(envelope(&with_stranger).contains("<t:amount>1.5</t:amount>"));
    // A WSDL in the same namespace as the one that imports it is another file.
    let parts = main.replace(
        "<w:types>",
        r#"<w:import namespace="urn:m" location="parts.wsdl"/><w:types>"#,
    );
    let others = [
        ("a.wsdl", parts.as_str()),
        ("x.xsd", &other),
        ("money.xsd", &money),
    ];
    assert_eq!(missing(&others), [("parts.wsdl".into(), "a.wsdl".into())]);
    // Two files of one name are not guessed between.
    let twice = missing(&[
        ("a.wsdl", &main),
        ("invoice-types.xsd", &other),
        ("1/money.xsd", &money),
        ("2/money.xsd", &format!("{money} ")),
    ]);
    assert_eq!(twice.len(), 1);
}

#[test]
fn what_cannot_be_made_is_listed_with_the_reason() {
    let reason = |text: &str| {
        let out = read_all(&[("a.wsdl", text)]);
        assert_eq!(out.refused, None, "{text}");
        let operation = &out.bindings[0].operations[0];
        assert!(operation.request.is_none());
        assert_eq!(operation.name, "Do");
        operation.unable.unwrap()
    };
    let part = r#"<w:part name="p" type="x:string"/>"#;
    let encoded = wsdl_of("", part, r#"<s:body use="encoded"/>"#, "style='rpc'");
    assert_eq!(reason(&encoded), ApiWsdlUnable::Encoded);
    let literal = r#"<s:body use="literal" namespace="urn:n"/>"#;
    assert_eq!(
        reason(&wsdl_of("", part, literal, "")),
        ApiWsdlUnable::TypePart
    );
    let good = wsdl("");
    assert_eq!(
        reason(&good.replace("m:In", "m:Other")),
        ApiWsdlUnable::NotFound
    );
    assert_eq!(
        reason(&good.replace("m:P", "m:Other")),
        ApiWsdlUnable::NotFound
    );
    let bad = ["a\\b", "{{token}}", "é"];
    for action in bad {
        let text = good.replace("soapAction=\"\"", &format!("soapAction=\"{action}\""));
        assert_eq!(reason(&text), ApiWsdlUnable::BadName, "{action}");
    }
    let jms = good.replace(
        "http://schemas.xmlsoap.org/soap/http",
        "http://www.w3.org/2010/soapjms/",
    );
    assert_eq!(reason(&jms), ApiWsdlUnable::NotSoap);
    let output = r#"<w:output message="m:In"/>"#;
    let input = r#"<w:input message="m:In"/>"#;
    assert_eq!(reason(&good.replace(input, output)), ApiWsdlUnable::NoInput);
    let asks = good.replace(input, &format!("{output}{input}"));
    assert_eq!(reason(&asks), ApiWsdlUnable::NoInput);
    let two = format!(
        r#"<d:description xmlns:d="{WSDL_2}"><d:interface name="I"><d:operation name="Do"/></d:interface></d:description>"#
    );
    assert_eq!(reason(&two), ApiWsdlUnable::Wsdl2);
}

#[test]
fn what_a_saved_request_cannot_hold_is_listed_and_not_made() {
    let made = |name: usize, address: &str| {
        let service = format!(
            r#"<w:service name="{}"><w:port name="p" binding="m:B"><s:address location="{address}"/></w:port></w:service></w:definitions>"#,
            "s".repeat(250)
        );
        let text = wsdl("")
            .replace("\"Do\"", &format!("\"{}\"", "o".repeat(name)))
            .replace("</w:definitions>", &service);
        let out = read_all(&[("a.wsdl", &text)]);
        assert_eq!(out.bindings[0].folder.len(), 200);
        let operation = &out.bindings[0].operations[0];
        assert_eq!(operation.request.is_none(), operation.unable.is_some());
        operation.unable
    };
    let long = |n: usize| format!("http://h.example/{}", "a".repeat(n));
    assert_eq!(made(200, &long(2047)), None);
    assert_eq!(made(201, "http://h.example/"), Some(ApiWsdlUnable::Limits));
    assert_eq!(made(200, &long(2048)), Some(ApiWsdlUnable::Limits));
    let name = format!("http://h.example/?{}=1", "q".repeat(257));
    assert_eq!(made(2, &name), Some(ApiWsdlUnable::Limits));
    let many = format!("http://h.example/?{}", "a=1&amp;".repeat(501));
    assert_eq!(made(2, &many), Some(ApiWsdlUnable::Limits));
}

#[test]
fn rpc_literal_wraps_the_parts_in_the_operation() {
    let parts = r#"<w:part name="a" type="x:int"/><w:part name="b" type="m:T"/>"#;
    let types = schema(
        r#"<x:complexType name="T"><x:sequence><x:element name="c" type="x:boolean"/></x:sequence></x:complexType>"#,
    );
    let body = r#"<s:body use="literal" namespace="urn:n"/>"#;
    let text = envelope(&[("a.wsdl", &wsdl_of(&types, parts, body, "style='rpc'"))]);
    let expected = "    <ns1:Do>\n      <a>0</a>\n      <b>\n        <m:c>false</m:c>\n      </b>\n    </ns1:Do>\n";
    assert!(text.contains(expected), "{text}");
}

#[test]
fn a_schema_that_names_itself_ends() {
    let tree = r#"<x:complexType name="Node"><x:sequence><x:element name="value" type="x:string"/>
<x:element name="left" type="m:Node" minOccurs="0"/><x:element name="right" type="m:Node"/></x:sequence></x:complexType>"#;
    let text = sample(&format!(r#"<x:element name="Do" type="m:Node"/>{tree}"#));
    assert!(
        text.contains("optional: m:left, which holds the same again"),
        "{text}"
    );
    assert!(text.contains("<m:right></m:right>"), "{text}");
    // Types, groups, simple types and elements that go round.
    let round = [
        r#"<x:element name="Do" type="m:A"/><x:complexType name="A"><x:complexContent><x:extension base="m:A"><x:sequence><x:element name="e" type="x:int"/></x:sequence></x:extension></x:complexContent></x:complexType>"#,
        r#"<x:element name="Do"><x:complexType><x:group ref="m:G"/></x:complexType></x:element><x:group name="G"><x:sequence><x:group ref="m:G"/></x:sequence></x:group>"#,
        r#"<x:element name="Do" type="m:S"/><x:simpleType name="S"><x:restriction base="m:S"/></x:simpleType>"#,
        r#"<x:element name="Do"><x:complexType><x:attributeGroup ref="m:H"/></x:complexType></x:element><x:attributeGroup name="H"><x:attributeGroup ref="m:H"/></x:attributeGroup>"#,
        r#"<x:element name="Do"><x:complexType><x:sequence><x:element ref="m:Do"/></x:sequence></x:complexType></x:element>"#,
    ];
    for content in round {
        sample(content);
    }
}

#[test]
fn a_schema_that_grows_with_every_step_is_cut() {
    // Each type holds two of the next: 2^40 elements when written out.
    let mut content = r#"<x:element name="Do" type="m:T0"/>"#.to_owned();
    for n in 0..40 {
        let next = n + 1;
        let _ = write!(
            content,
            r#"<x:complexType name="T{n}"><x:sequence><x:element name="a" type="m:T{next}"/><x:element name="b" type="m:T{next}"/></x:sequence></x:complexType>"#
        );
    }
    content.push_str(r#"<x:simpleType name="T40"><x:restriction base="x:int"/></x:simpleType>"#);
    let text = sample(&content);
    assert!(text.contains("too large for a sample"));
    assert!(text.len() < MAX_ENVELOPE);
    // A long chain of types is cut, and none of them is called its own.
    let mut content = r#"<x:element name="Do" type="m:T0"/>"#.to_owned();
    for n in 0..100 {
        let next = n + 1;
        let _ = write!(
            content,
            r#"<x:complexType name="T{n}"><x:sequence><x:element name="a" type="m:T{next}"/></x:sequence></x:complexType>"#
        );
    }
    let text = sample(&content);
    // Its attributes are looked at before it, what stands in it after: said once each.
    assert_eq!(text.matches("deeper parts are left out here").count(), 2);
    assert!(!text.contains("holds its own type"), "{text}");
    // What follows it is cut for its size, and that is said too.
    let own = r#"<x:element name="Do" type="m:T0"/>"#;
    let more = r#"<x:element name="must" type="x:string"/>"#.repeat(1000);
    let text = sample(&content.replace(
        own,
        &sequence(&format!(r#"<x:element name="deep" type="m:T0"/>{more}"#)),
    ));
    let deep = text.find("deeper parts are left out here").unwrap();
    assert!(
        text.find("too large for a sample").unwrap() > deep,
        "{text}"
    );
    // As deep as files allow in every type, and types in one another: the stack holds.
    let mut content = r#"<x:element name="Do" type="m:T0"/>"#.to_owned();
    for n in 0..64 {
        let next = n + 1;
        let (open, close) = ("<x:sequence>".repeat(55), "</x:sequence>".repeat(55));
        let _ = write!(
            content,
            r#"<x:complexType name="T{n}">{open}<x:element name="a" type="m:T{next}"/>{close}</x:complexType>"#
        );
    }
    assert!(sample(&content).contains("deeper parts are left out here"));
}

#[test]
fn what_a_schema_gives_is_text_in_the_sample() {
    let text = sample(&sequence(
        r#"<x:element name="a" type="x:string" default="{{token}} &lt;b&gt; &amp; --&gt;"/>
<x:element name="o" type="x:string" default="a --&gt; {{{b}}}" minOccurs="0"/>
<x:element name="x--y" type="x:string" minOccurs="0"/>
<x:choice><x:element name="z" type="x:string"/><x:element name="a---b-" type="x:string"/></x:choice>
<x:element name="not a name" type="x:string"/>
<x:element name="d" type="x:gDay" minOccurs="0"/>"#,
    ));
    assert!(
        text.contains("<m:a>{&#123;token}} &lt;b&gt; &amp; -&#45;&gt;</m:a>"),
        "{text}"
    );
    assert!(!text.contains("not a name"));
    assert!(text.contains("<!-- or instead: m:a- - -b- -->"), "{text}");
}

#[test]
fn content_models_follow_their_types() {
    let text = sample(&format!(
        r#"{}<x:complexType name="Base"><x:sequence><x:element name="first" type="x:int"/></x:sequence><x:attribute name="lang" type="x:language"/></x:complexType>
<x:complexType name="More"><x:complexContent><x:extension base="m:Base"><x:sequence><x:element name="second" type="x:dateTime"/></x:sequence>
<x:attribute name="id" use="required" type="x:ID" form="qualified"/></x:extension></x:complexContent></x:complexType>
<x:complexType name="Price"><x:simpleContent><x:extension base="x:decimal"><x:attribute name="unit" use="required" fixed="EUR"/></x:extension></x:simpleContent></x:complexType>
<x:simpleType name="Either"><x:union memberTypes="x:boolean x:int"/></x:simpleType>
<x:element name="Head" abstract="true"/>"#,
        sequence(
            r#"<x:element name="more" type="m:More"/><x:element name="price" type="m:Price"/><x:element name="either" type="m:Either" form="unqualified"/>
<x:element ref="m:Head"/><x:element name="none" type="x:int" maxOccurs="0"/><x:any/>
<x:element name="group" minOccurs="0"><x:complexType><x:sequence><x:element name="in" type="x:int" minOccurs="0"/></x:sequence></x:complexType></x:element>
<x:choice><x:sequence><x:element name="p" type="x:int"/><x:element name="q" type="x:int"/></x:sequence><x:sequence><x:element name="r" type="x:int"/><x:element name="s" type="x:int"/></x:sequence></x:choice>"#
        )
    ));
    for part in [
        "<!-- optional attributes of m:more: lang -->\n      <m:more m:id=\"string\">\n        <m:first>0</m:first>\n        <m:second>2026-01-01T00:00:00Z</m:second>\n      </m:more>",
        "<m:price unit=\"EUR\">0</m:price>",
        "<either>false</either>",
        "<!-- m:Head is abstract: write an element that stands for it -->",
        "<!-- any element may stand here -->",
        "<!-- optional:\n      <m:group>\n        <m:in>0</m:in>\n      </m:group>\n      -->",
        "<m:q>0</m:q>\n      <!-- or instead: m:r + m:s -->",
    ] {
        assert!(text.contains(part), "{part}\nin\n{text}");
    }
    assert!(!text.contains("none"), "{text}");
}

#[test]
fn an_optional_part_has_its_notes_after_it() {
    let text = sample(&sequence(
        r#"<x:element name="group" minOccurs="0"><x:complexType><x:sequence>
<x:element name="lost" type="m:Gone"/><x:choice><x:element name="a" type="x:int"/><x:element name="b" type="x:int"/></x:choice>
<x:element name="own" minOccurs="0"><x:complexType><x:attribute name="lang"/></x:complexType></x:element><x:any/><x:any/>
</x:sequence></x:complexType></x:element>
<x:element ref="m:None" minOccurs="0"/><x:any minOccurs="0"/>"#,
    ));
    let expected = "      <!-- optional:
      <m:group>
        <m:lost></m:lost>
        <m:a>0</m:a>
        <m:own></m:own>
      </m:group>
      -->
      <!-- in the optional part above: Gone of urn:m is in none of the files -->
      <!-- in the optional part above: m:a, or instead: m:b -->
      <!-- in the optional part above: optional attributes of m:own: lang -->
      <!-- in the optional part above: any element may stand here -->
      <!-- optional: None of urn:m is in none of the files -->
      <!-- optional: any element may stand here -->
    </m:Do>";
    assert!(text.contains(expected), "{text}");
    // Cut inside of a comment, and more notes than anybody reads.
    let many: String = (0..5000)
        .map(|n| format!(r#"<x:element name="e{n}" type="m:Gone{n}"/>"#))
        .collect();
    let text = sample(&sequence(&format!(
        r#"<x:sequence minOccurs="0">{many}</x:sequence><x:element name="last" type="x:int"/>"#
    )));
    assert_eq!(text.matches("is in none of the files").count(), 20);
    assert!(text.contains("above: there is more to know about it"));
    assert!(text.contains("above: the rest of it is left out"), "{text}");
    assert!(text.contains("<m:last>0</m:last>"), "{text}");
}

#[test]
fn importing_again_compares_by_operation() {
    let first = read_all(&[("a.wsdl", INVOICES)]);
    let made = |n: usize, id: &str, folder: &str| {
        let mut draft = first.bindings[0].operations[n].request.clone().unwrap();
        // The person's own edits do not count as a change of the WSDL.
        draft.body.as_mut().unwrap().text = "mine".into();
        draft.name = "renamed".into();
        let mut items = crate::store::api_mine::Items::new();
        let mut item = super::super::requests::save(&mut items, draft, None, 1, None).unwrap();
        item.id = id.into();
        item.parent = Some(folder.into());
        item
    };
    let mine = [made(0, "1", "f"), made(1, "2", "f"), made(1, "3", "g")];
    let now = INVOICES.replace("name=\"customer\"", "name=\"client\"");
    let out = read(vec![file("a.wsdl", &now)], &base(), mine.iter());
    let existing = |binding: usize, n: usize| -> Vec<(Option<&str>, bool)> {
        let of = &out.bindings[binding].operations[n].existing;
        of.iter()
            .map(|e| (e.folder.as_deref(), e.changed))
            .collect()
    };
    assert_eq!(existing(0, 0), [(Some("f"), false)]);
    assert_eq!(existing(0, 1), [(Some("f"), true), (Some("g"), true)]);
    assert_eq!(existing(0, 2), []);
    // The same operation of another binding is another request.
    assert_eq!(existing(1, 0), []);
}

#[test]
fn the_address_in_a_wsdl_gives_a_path_and_nothing_else() {
    let of = |location: &str| {
        let (path, query, server) = place(location, &base());
        let query: Vec<String> = query.iter().map(|(n, v)| format!("{n}={v}")).collect();
        (path, query.join("&"), server.unwrap_or_default())
    };
    let own = |path: &str, query: &str, server: &str| (path.into(), query.into(), server.into());
    assert_eq!(
        of("http://u:pw@h.example:81/v1/a?x=1"),
        own("/a", "x=1", "http://h.example:81")
    );
    assert_eq!(
        of("https://h.example/v10/a"),
        own("/v10/a", "", "https://h.example")
    );
    assert_eq!(
        of("https://h.example/a?k={{token}}"),
        own("/a", "", "https://h.example")
    );
    assert_eq!(
        of("https://h.example/a%2f..%2fb"),
        own("/", "", "https://h.example")
    );
    for none in ["", "REPLACE_WITH_ACTUAL_URL", "file:///etc/passwd"] {
        assert_eq!(of(none), own("/", "", ""));
    }
}

#[test]
fn a_wsdl_is_fetched_only_from_below_the_base_url() {
    let url = |address: &str| below(&base(), address).map(String::from);
    for (address, expected) in [
        ("/a.asmx?wsdl", "https://shop.example/v1/a.asmx?wsdl"),
        ("a?xsd=1&b", "https://shop.example/v1/a?xsd=1&b"),
        (
            "https://shop.example/v1/a?wsdl",
            "https://shop.example/v1/a?wsdl",
        ),
    ] {
        assert_eq!(url(address).unwrap(), expected);
    }
    for refused in [
        "https://shop.example/v2/a",
        "https://shop.example/v10",
        "https://other.example/v1/a",
        "http://shop.example/v1/a",
        "http://169.254.169.254/latest",
        "/../admin",
        "/%2e%2e/admin",
        "//other.example/a",
        "/a@b",
        "/{{token}}",
        "/a?k={{token}}",
        "file:///etc/passwd",
    ] {
        assert!(url(refused).is_err(), "{refused}: {:?}", url(refused));
    }
}
