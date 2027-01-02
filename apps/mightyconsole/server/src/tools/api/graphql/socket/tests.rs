use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _, DuplexStream};

use super::*;

/// A frame of the API, unmasked, its text at most 65535 bytes.
fn frame(opcode: u8, text: &str) -> Vec<u8> {
    let mut out = vec![0x80 | opcode];
    match u8::try_from(text.len()).ok().filter(|n| *n < 126) {
        Some(n) => out.push(n),
        None => {
            out.push(126);
            out.extend(u16::try_from(text.len()).unwrap().to_be_bytes());
        }
    }
    out.extend(text.as_bytes());
    out
}

/// The next frame of the client: its opcode and its text, unmasked.
async fn heard(io: &mut DuplexStream) -> (u8, String) {
    let mut head = [0u8; 2];
    io.read_exact(&mut head).await.unwrap();
    assert!(head[1] & 0x80 != 0, "a client's frame is masked");
    let mut length = usize::from(head[1] & 0x7f);
    if length == 126 {
        let mut long = [0u8; 2];
        io.read_exact(&mut long).await.unwrap();
        length = usize::from(u16::from_be_bytes(long));
    }
    let mut mask = [0u8; 4];
    io.read_exact(&mut mask).await.unwrap();
    let mut data = vec![0; length];
    io.read_exact(&mut data).await.unwrap();
    let text = data.iter().zip(mask.iter().cycle()).map(|(b, m)| b ^ m);
    (head[0] & 0x0f, String::from_utf8(text.collect()).unwrap())
}

fn asks() -> Subscribe {
    Subscribe {
        init: Some(json!({ "token": "t" })),
        payload: json!({ "query": "subscription { a }" }),
    }
}

/// Opens against an API that says `said`, cut in pieces of `cut` bytes.
async fn opened(said: Vec<u8>, cut: usize) -> (Result<Socket, String>, DuplexStream) {
    let (near, far) = tokio::io::duplex(1 << 20);
    let (mut read, mut write) = tokio::io::split(far);
    let writes = tokio::spawn(async move {
        for piece in said.chunks(cut) {
            write.write_all(piece).await.unwrap();
            write.flush().await.unwrap();
            tokio::task::yield_now().await;
        }
        write
    });
    let ask = asks();
    let socket = tokio::time::timeout(Duration::from_secs(5), Socket::open(Box::new(near), &ask));
    let socket = socket.await.expect("it answers");
    let write = writes.await.unwrap();
    let _ = &mut read;
    (socket, read.unsplit(write))
}

#[tokio::test]
async fn it_says_hello_subscribes_and_answers_pings_wherever_the_bytes_are_cut() {
    let result = r#"{"data": {"n": 12345678901234567890123, "name": "Trần"}}"#;
    let mut said = Vec::new();
    for (opcode, text) in [
        (1, r#"{"type":"ping","payload":{"early":1}}"#.to_owned()),
        (1, r#"{"type":"connection_ack","payload":{}}"#.to_owned()),
        (9, "wire".to_owned()),
        (1, r#"{"type":"ping","payload":{"n":1}}"#.to_owned()),
        (1, r#"{"type":"next","id":"other","payload":{}}"#.to_owned()),
        (
            1,
            format!(r#"{{"payload": {result}, "id":"1","type":"next"}}"#),
        ),
        (1, r#"{"id":"1","type":"complete"}"#.to_owned()),
    ] {
        said.extend(frame(opcode, &text));
    }
    for cut in 1..=said.len() {
        let (socket, mut far) = opened(said.clone(), cut).await;
        let mut socket = socket.unwrap();
        let first = socket.next().await.unwrap();
        // As the API wrote it: its number and its spaces.
        assert_eq!(
            (first.kind.as_deref(), &*first.text),
            (Some("next"), result)
        );
        assert_eq!(socket.next().await, Err((LiveEnd::Ended, None)));
        assert_eq!(socket.next().await, Err((LiveEnd::Ended, None)));
        let mut texts = Vec::new();
        let mut pongs = 0;
        while texts.len() < 4 {
            match heard(&mut far).await {
                (1, text) => texts.push(serde_json::from_str::<Value>(&text).unwrap()),
                (10, text) => {
                    assert_eq!(text, "wire");
                    pongs += 1;
                }
                other => panic!("{other:?}"),
            }
        }
        assert_eq!(
            texts,
            [
                json!({ "type": "connection_init", "payload": { "token": "t" } }),
                json!({ "type": "pong", "payload": { "early": 1 } }),
                json!({ "id": "1", "type": "subscribe", "payload": { "query": "subscription { a }" } }),
                json!({ "type": "pong", "payload": { "n": 1 } }),
            ],
            "cut at {cut}"
        );
        assert!(pongs <= 1);
    }
}

#[tokio::test]
async fn what_the_protocol_does_not_have_ends_it() {
    let ack = || frame(1, r#"{"type":"connection_ack"}"#);
    let after = |more: Vec<u8>| [ack(), more].concat();
    let closed = |code: u16, reason: &str| {
        let mut out = vec![0x88, u8::try_from(2 + reason.len()).unwrap()];
        out.extend(code.to_be_bytes());
        out.extend(reason.as_bytes());
        out
    };
    for (said, end, words) in [
        (after(frame(1, "{")), LiveEnd::Unreadable, "not one of"),
        (
            after(frame(1, r#"{"type":"data","id":"1"}"#)),
            LiveEnd::Unreadable,
            "not one of",
        ),
        (after(frame(2, "ab")), LiveEnd::Unreadable, "bytes"),
        (after(closed(1000, "")), LiveEnd::Ended, ""),
        (
            after(closed(4400, "bad query")),
            LiveEnd::Ended,
            "4400 bad query",
        ),
        // A frame of 4 GiB, said before any of it comes.
        (
            after(vec![0x81, 127, 0, 0, 0, 1, 0, 0, 0, 0]),
            LiveEnd::TooLarge,
            "4 MiB",
        ),
        // A masked frame, which only a client sends.
        (after(vec![0x81, 0x81, 0, 0, 0, 0, b'a']), LiveEnd::Lost, ""),
    ] {
        let (socket, far) = opened(said, 4096).await;
        let (ended, why) = socket.unwrap().next().await.unwrap_err();
        let why = why.unwrap_or_default();
        assert!(ended == end && why.contains(words), "{ended:?} {why}");
        drop(far);
    }
    // An error is given, and is the last.
    let error = r#"{"type":"error","id":"1","payload":[{"message":"no"}]}"#;
    let (socket, _far) = opened(after(frame(1, error)), 4096).await;
    let mut socket = socket.unwrap();
    let got = socket.next().await.unwrap();
    assert_eq!(got.kind.as_deref(), Some("error"));
    assert_eq!(got.text, r#"[{"message":"no"}]"#);
    assert_eq!(socket.next().await, Err((LiveEnd::Ended, None)));
    // Refused at hello.
    let (refused, _far) = opened(closed(4403, "Forbidden"), 4096).await;
    assert!(refused.unwrap_err().contains("4403 Forbidden"));
    let (early, _far) = opened(frame(1, r#"{"type":"next","id":"1"}"#), 4096).await;
    assert!(early.unwrap_err().contains("connection_init"));
}

#[test]
fn only_the_new_protocol_is_agreed_to() {
    let mut asked = HeaderMap::new();
    let key = ask(&mut asked);
    let answer = |accept: &str, protocol: Option<&str>| {
        let mut headers = HeaderMap::new();
        headers.insert(SEC_WEBSOCKET_ACCEPT, accept.parse().unwrap());
        if let Some(protocol) = protocol {
            headers.insert(SEC_WEBSOCKET_PROTOCOL, protocol.parse().unwrap());
        }
        agreed(&headers, &key)
    };
    let accept = derive_accept_key(key.as_bytes());
    assert_eq!(answer(&accept, Some(PROTOCOL)), Ok(()));
    for old in [None, Some("graphql-ws")] {
        let why = answer(&accept, old).unwrap_err();
        assert!(why.contains("old protocol graphql-ws"), "{why}");
    }
    assert!(answer("x", Some(PROTOCOL)).is_err());
    assert_eq!(asked["sec-websocket-protocol"], PROTOCOL);
}

#[tokio::test]
async fn an_api_that_pings_and_reads_nothing_fills_no_memory() {
    let (socket, mut far) = opened(frame(1, r#"{"type":"connection_ack"}"#), 4096).await;
    let mut socket = socket.unwrap();
    let pings = frame(9, &"p".repeat(125)).repeat(3 * MAX_UNSENT / 127);
    tokio::select! {
        end = socket.next() => panic!("{end:?}"),
        sent = far.write_all(&pings) => sent.unwrap(),
    }
    // What had waited for it comes now, and no more than that.
    let bye = frame(8, "");
    let (mut read, mut write) = tokio::io::split(far);
    write.write_all(&bye).await.unwrap();
    let back = tokio::spawn(async move {
        let mut back = Vec::new();
        read.read_to_end(&mut back).await.unwrap();
        back.len()
    });
    let _ = socket.stream.flush().await;
    while socket.next().await.is_ok() {}
    let _ = socket.stream.flush().await;
    drop(socket);
    let back = back.await.unwrap();
    // A MiB is on its way in each direction; without a limit it is all three times as much.
    assert!(back < 2 * MAX_UNSENT, "{back}");
}
