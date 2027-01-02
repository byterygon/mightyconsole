use serde_json::json;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _, DuplexStream};

use super::*;
use crate::tools::api::variables::{Own, Source};

/// A frame of the API, unmasked, at most 125 bytes; `first`: its flags and opcode.
fn frame(first: u8, data: &[u8]) -> Vec<u8> {
    let mut out = vec![first, u8::try_from(data.len()).unwrap()];
    out.extend(data);
    out
}

/// The next short frame of the client: its opcode and its bytes, unmasked.
async fn heard(io: &mut DuplexStream) -> (u8, Vec<u8>) {
    let mut head = [0u8; 6];
    io.read_exact(&mut head).await.unwrap();
    assert!(head[1] & 0x80 != 0, "a client's frame is masked");
    let mut data = vec![0; usize::from(head[1] & 0x7f)];
    io.read_exact(&mut data).await.unwrap();
    let mask = head[2..].iter().cycle();
    let data = data.iter().zip(mask).map(|(b, m)| b ^ m);
    (head[0] & 0x0f, data.collect())
}

fn closing(code: u16, reason: &str) -> Vec<u8> {
    [&code.to_be_bytes()[..], reason.as_bytes()].concat()
}

/// What `said`, cut in pieces of `cut` bytes, gives until it ends.
async fn given(said: &[u8], cut: usize) -> (Vec<live::Message>, (Option<u16>, String, End)) {
    let (near, mut far) = tokio::io::duplex(1 << 16);
    let mut socket = Socket::open(Box::new(near), None).await;
    let said = said.to_vec();
    let far = tokio::spawn(async move {
        for piece in said.chunks(cut) {
            far.write_all(piece).await.unwrap();
            tokio::task::yield_now().await;
        }
        // Gone without another word.
        let _ = far.shutdown().await;
        far
    });
    let mut out = Vec::new();
    let end = loop {
        match socket.next().await {
            Ok(message) => out.push(message),
            Err(end) => break end,
        }
    };
    drop(far.await.unwrap());
    (out, end)
}

#[tokio::test]
async fn messages_are_whole_wherever_the_bytes_are_cut() {
    let said = [
        frame(0x81, "xin chào".as_bytes()),
        frame(0x89, b"ping"),
        // One text in three frames, a ping between them.
        frame(0x01, b"a"),
        frame(0x89, b""),
        frame(0x00, b"b"),
        frame(0x80, b"c"),
        frame(0x82, &[0, 0xff, b'x']),
        frame(0x88, &closing(4401, "bye")),
    ]
    .concat();
    let text = |t: &str| live::Message {
        text: t.to_owned(),
        ..live::Message::default()
    };
    let bytes = live::Message {
        binary: Some(vec![0, 0xff, b'x']),
        ..live::Message::default()
    };
    let want = [text("xin chào"), text("abc"), bytes];
    for cut in 1..=said.len() {
        let (got, end) = given(&said, cut).await;
        assert_eq!(got, want, "cut at {cut}");
        let why = Some("4401 bye".to_owned());
        assert_eq!(
            end,
            (Some(4401), "bye".to_owned(), (LiveEnd::Ended, why)),
            "cut at {cut}"
        );
    }
}

#[tokio::test]
async fn it_says_how_the_api_ended() {
    for (said, code, end) in [
        (frame(0x88, b""), Some(1005), LiveEnd::Ended),
        (frame(0x88, &closing(1000, "")), Some(1000), LiveEnd::Ended),
        (Vec::new(), Some(1006), LiveEnd::Lost),
        // A frame cut short, one that is compressed, one that is masked.
        (vec![0x81, 5, b'a'], Some(1006), LiveEnd::Lost),
        (frame(0xc1, b"a"), Some(1006), LiveEnd::Lost),
        (
            vec![0x81, 0x81, 0, 0, 0, 0, b'a'],
            Some(1006),
            LiveEnd::Lost,
        ),
        (frame(0x81, &[0xff]), None, LiveEnd::Unreadable),
        // 5 MiB said, before a byte of them came.
        (
            [&[0x82, 127][..], &(5u64 << 20).to_be_bytes()].concat(),
            None,
            LiveEnd::TooLarge,
        ),
    ] {
        let (got, (came, _, (how, _))) = given(&said, 64).await;
        assert!(got.is_empty());
        assert_eq!((came, how), (code, end), "{said:?}");
    }
}

#[tokio::test]
async fn it_answers_pings_and_says_goodbye_after_what_was_sent() {
    let (near, mut far) = tokio::io::duplex(1 << 16);
    let mut socket = Socket::open(Box::new(near), None).await;
    far.write_all(&frame(0x89, b"are you there")).await.unwrap();
    far.write_all(&frame(0x81, b"hi")).await.unwrap();
    assert_eq!(socket.next().await.unwrap().text, "hi");
    socket.to.send(Out::Message("one".into())).await.unwrap();
    assert_eq!(heard(&mut far).await, (10, b"are you there".to_vec()));
    assert_eq!(heard(&mut far).await, (1, b"one".to_vec()));
    // One waits when it is closed: it was recorded as sent.
    socket.to.try_send(Out::Encoded(vec![0, 1])).unwrap();
    drop(socket);
    assert_eq!(heard(&mut far).await, (2, vec![0, 1]));
    assert_eq!(heard(&mut far).await, (8, 1000u16.to_be_bytes().to_vec()));
    far.write_all(&frame(0x88, &closing(1000, "")))
        .await
        .unwrap();
    assert_eq!(far.read(&mut [0; 8]).await.unwrap(), 0);
}

/// A WebSocket whose API sent three times the pings whose answers may wait, and read none of them.
async fn flooded() -> (Socket, DuplexStream) {
    let (near, mut far) = tokio::io::duplex(1 << 16);
    let mut socket = Socket::open(Box::new(near), None).await;
    let pings = frame(0x89, &[7; 125]).repeat(3 * MAX_UNSENT / 127);
    tokio::select! {
        end = socket.next() => panic!("{end:?}"),
        sent = far.write_all(&pings) => sent.unwrap(),
    }
    (socket, far)
}

#[tokio::test]
async fn an_api_that_pings_and_reads_nothing_fills_no_memory() {
    let (mut socket, mut far) = flooded().await;
    far.write_all(&frame(0x88, &closing(4000, "")))
        .await
        .unwrap();
    far.shutdown().await.unwrap();
    assert_eq!(socket.next().await.unwrap_err().0, Some(4000));
    drop(socket);
    // What had waited for it comes now, and no more than that.
    let mut back = Vec::new();
    far.read_to_end(&mut back).await.unwrap();
    assert!(back.len() <= MAX_UNSENT + (1 << 17), "{}", back.len());
}

#[tokio::test]
async fn a_message_that_finds_no_room_ends_it_with_the_reason() {
    let (mut socket, far) = flooded().await;
    socket
        .to
        .send(Out::Message("hi".repeat(100)))
        .await
        .unwrap();
    let end = tokio::time::timeout(Duration::from_secs(5), socket.next());
    let (code, _, (end, why)) = end.await.expect("it ends").unwrap_err();
    assert_eq!((code, end), (None, LiveEnd::Lost));
    assert!(why.unwrap().contains("does not read"));
    // No message is recorded as sent after that.
    socket.to.closed().await;
    drop(far);
}

#[tokio::test]
async fn the_apis_close_is_answered_and_a_broken_protocol_is_told() {
    for (said, answer) in [
        (frame(0x88, &closing(4401, "bye")), closing(4401, "bye")),
        // A frame that is compressed; a close frame with half a code.
        (frame(0xc1, b"a"), closing(1002, "")),
        (frame(0x88, &[3]), closing(1002, "")),
        (frame(0x81, &[0xff]), closing(1007, "")),
    ] {
        let (near, mut far) = tokio::io::duplex(1 << 16);
        let mut socket = Socket::open(Box::new(near), None).await;
        far.write_all(&said).await.unwrap();
        socket.next().await.unwrap_err();
        // One that was on its way does not keep the answer back.
        let _ = socket.to.try_send(Out::Message("late".into()));
        drop(socket);
        let mut got = heard(&mut far).await;
        if got.0 == 1 {
            got = heard(&mut far).await;
        }
        assert_eq!(got, (8, answer), "{said:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn an_api_that_does_not_say_goodbye_or_reads_nothing_is_left() {
    for reads in [true, false] {
        let (near, mut far) = tokio::io::duplex(16);
        let socket = Socket::open(Box::new(near), None).await;
        let to = socket.to.clone();
        to.send(Out::Encoded(vec![0; 1000])).await.unwrap();
        tokio::task::yield_now().await;
        drop(socket);
        if reads {
            let mut all = Vec::new();
            far.read_to_end(&mut all).await.unwrap();
            assert!(all.len() > 1000);
        } else {
            to.closed().await;
        }
    }
}

#[test]
fn only_an_answer_to_this_request_opens_it() {
    use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
    let offered = ["chat.v2".to_owned(), "chat.v1".to_owned()];
    let mut asked = HeaderMap::new();
    let key = ask(&mut asked, &offered);
    assert_eq!(asked["sec-websocket-protocol"], "chat.v2, chat.v1");
    assert!(!asked.contains_key(SEC_WEBSOCKET_EXTENSIONS));
    let mut none = HeaderMap::new();
    ask(&mut none, &[]);
    assert!(!none.contains_key(SEC_WEBSOCKET_PROTOCOL));

    let answers = |rows: &[(&'static str, &str)]| {
        let mut out = HeaderMap::new();
        for (name, value) in rows {
            out.append(*name, HeaderValue::from_str(value).unwrap());
        }
        agreed(&out, &key, &offered)
    };
    let accept = ("sec-websocket-accept", &*derive_accept_key(key.as_bytes()));
    let picks = |p| ("sec-websocket-protocol", p);
    assert_eq!(answers(&[accept]), Ok(None));
    let picked = Ok(Some("chat.v1".to_owned()));
    assert_eq!(answers(&[accept, picks("chat.v1")]), picked);
    for bad in [
        &[picks("chat.v1")][..],
        &[("sec-websocket-accept", "x"), picks("chat.v1")],
        &[accept, picks("other")],
        &[accept, picks("chat.v1, chat.v2")],
        &[accept, picks("chat.v1"), picks("chat.v2")],
        &[accept, ("sec-websocket-extensions", "permessage-deflate")],
    ] {
        assert!(answers(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn bytes_are_written_as_hex_or_base64() {
    use ApiMessageFormat::*;
    for (format, text, want) in [
        (Hex, "00 fF\n0a", Some(vec![0, 255, 10])),
        (Hex, "", Some(vec![])),
        (Hex, "0", None),
        (Hex, "0g", None),
        (Hex, "+1", None),
        (Hex, "é0", None),
        (Base64, "AP8K\nAA==", Some(vec![0, 255, 10, 0])),
        (Base64, "AP8K\nAA", None),
        (Base64, " AP8K ", Some(vec![0, 255, 10])),
        (Base64, "-_-_", None),
        (Text, "00", None),
    ] {
        assert_eq!(format.bytes(text), want, "{text:?}");
    }
}

fn draft(more: serde_json::Value) -> ApiItemDraft {
    let mut draft = json!({ "kind": "request", "name": "r", "protocol": "websocket",
        "method": "GET", "path": "/live", "params": [], "headers": [],
        "auth": { "kind": "inherit" }, "variables": {} });
    for (key, value) in more.as_object().unwrap() {
        draft[key] = value.clone();
    }
    serde_json::from_value(draft).unwrap()
}

#[test]
fn what_a_websocket_request_may_hold() {
    let message = |text: &str| json!({ "name": "m", "format": "text", "text": text });
    let holds = |subprotocols: serde_json::Value, messages: Vec<serde_json::Value>| json!({ "websocket": { "subprotocols": subprotocols, "messages": messages } });
    for good in [
        json!({}),
        holds(json!(["chat.v2", "chat"]), vec![message("{{name}}")]),
        holds(json!([]), vec![message(""); 200]),
    ] {
        assert_eq!(
            check(&draft(good.clone())).err().map(|e| format!("{e:?}")),
            None,
            "{good}"
        );
    }
    let many: Vec<String> = (0..17).map(|n| format!("p{n}")).collect();
    let no_name = json!({ "name": " ", "format": "text", "text": "" });
    let bad_group = json!({ "name": "m", "group": "", "format": "text", "text": "" });
    for (bad, field) in [
        (json!({ "method": "POST" }), "request.method"),
        (json!({ "endpoint": "GET /live" }), "request.endpoint"),
        (
            json!({ "body": { "mediaType": "text/plain", "text": "", "form": [] } }),
            "request.body",
        ),
        (
            holds(json!(["a b"]), vec![]),
            "request.websocket.subprotocols",
        ),
        (holds(json!([""]), vec![]), "request.websocket.subprotocols"),
        (
            holds(json!(["{{p}}"]), vec![]),
            "request.websocket.subprotocols",
        ),
        (
            holds(json!(["a", "a"]), vec![]),
            "request.websocket.subprotocols",
        ),
        (holds(json!(many), vec![]), "request.websocket.subprotocols"),
        (
            holds(json!([]), vec![message(""); 201]),
            "request.websocket.messages",
        ),
        (
            holds(json!([]), vec![message(&"x".repeat(600 * 1024)); 2]),
            "request.websocket.messages",
        ),
        (
            holds(json!([]), vec![no_name]),
            "request.websocket.messages.0.name",
        ),
        (
            holds(json!([]), vec![bad_group]),
            "request.websocket.messages.0.group",
        ),
    ] {
        match check(&draft(bad)) {
            Err(MineError::Invalid { field: at, .. }) => assert_eq!(at, field),
            other => panic!("{field}: {other:?}"),
        }
    }
}

/// What a message becomes on a connection opened with the variables of this test.
async fn encoded(text: &str, with: Option<With>) -> Result<(Out, Vec<String>), ToolError> {
    let own = |values: serde_json::Value| Own {
        values: serde_json::from_value(values).unwrap(),
        ..Own::default()
    };
    let vault = [(
        "vault:corp/kv/pay#key".to_owned(),
        "from-a-vault".to_owned(),
    )];
    let opening = [(
        "who?".to_owned(),
        serde_json::from_value(json!({ "value": "opening", "hide": false })).unwrap(),
    )];
    let vars = Variables::new([
        (Source::Secret, own(json!({ "pin": "s3cr3t-1" }))),
        (
            Source::Plain,
            own(json!({ "name": "mia", "hex": "ff", "long": "x".repeat(600 * 1024) })),
        ),
    ])
    .with_vaults(std::sync::Arc::new(vault.into()))
    .answered(std::sync::Arc::new(opening.into()));
    let (near, _far) = tokio::io::duplex(64);
    let socket = Socket::open(Box::new(near), None).await;
    let open = Open { socket, vars };
    let with = with.map(|w| Box::new(w) as Box<dyn std::any::Any + Send>);
    open.encoder()(Written {
        text: text.to_owned(),
        with,
    })
}

fn with(format: ApiMessageFormat) -> Option<With> {
    Some(With {
        format,
        file: None,
        answers: Answers::default(),
    })
}

#[tokio::test]
async fn a_message_is_filled_in_when_it_is_sent() {
    use ApiMessageFormat::*;
    let (out, hidden) = encoded("{{name}} {{pin}} {{vault:corp/kv/pay#key}}", None)
        .await
        .unwrap();
    assert_eq!(out, Out::Message("mia s3cr3t-1 from-a-vault".into()));
    assert!(hidden.contains(&"s3cr3t-1".to_owned()) && hidden.contains(&"from-a-vault".to_owned()));
    let (out, _) = encoded("00 {{hex}}", with(Hex)).await.unwrap();
    assert_eq!(out, Out::Encoded(vec![0, 255]));
    // The answers are this message's, not those of the opening.
    let e = encoded("{{?who?}}", with(Text)).await.unwrap_err();
    assert_eq!(e.field.as_deref(), Some("answers"));
    let mut asked = with(Text).unwrap();
    let answer = json!({ "value": "me-myself", "hide": true });
    asked
        .answers
        .insert("who?".into(), serde_json::from_value(answer).unwrap());
    let (out, hidden) = encoded("{{?who?}}", Some(asked)).await.unwrap();
    assert_eq!(out, Out::Message("me-myself".into()));
    assert!(hidden.contains(&"me-myself".to_owned()));
    // A file goes as it is.
    let file = With {
        file: Some(b"{{name}}".to_vec()),
        ..with(Text).unwrap()
    };
    let (out, _) = encoded("", Some(file)).await.unwrap();
    assert_eq!(out, Out::Encoded(b"{{name}}".to_vec()));

    let large = With {
        file: Some(vec![0; MAX_SENT + 1]),
        ..with(Text).unwrap()
    };
    for (text, said, field) in [
        ("{{nobody}}", None, "variables"),
        ("{{vault:corp/kv/other#key}}", None, "vaults"),
        ("{{long}}{{long}}", None, "text"),
        ("0", with(Hex), "text"),
        ("%", with(Base64), "text"),
        ("", Some(large), "text"),
    ] {
        let e = encoded(text, said).await.unwrap_err();
        assert_eq!(e.field.as_deref(), Some(field), "{text}: {}", e.message);
        assert!(!e.message.contains("s3cr3t-1"));
    }
}
