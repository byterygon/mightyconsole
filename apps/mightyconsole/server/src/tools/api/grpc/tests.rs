use super::*;

fn frames(max: usize, gzip: bool) -> Frames {
    Frames {
        held: BytesMut::new(),
        max,
        gzip,
    }
}

#[test]
fn frames_are_read_when_cut_at_every_byte() {
    let bytes = [
        framed(b"one", false),
        framed(b"", false),
        framed(b"three", true),
    ]
    .concat();
    for cut in 0..=bytes.len() {
        let mut read = frames(100, true);
        let mut out = Vec::new();
        for part in [&bytes[..cut], &bytes[cut..]] {
            read.push(part);
            while let Some(message) = read.next().unwrap() {
                out.push(message);
            }
        }
        assert_eq!(out, [&b"one"[..], b"", b"three"], "{cut}");
        assert!(read.held.is_empty());
    }
}

#[test]
fn a_frame_is_refused_by_its_head_and_a_bomb_by_its_limit() {
    // The length alone, before any of the message.
    let mut read = frames(1024, true);
    read.push(&[0, 0, 0, 4, 1]);
    assert!(matches!(read.next(), Err(Failure::TooLarge)));
    let mut read = frames(1024, true);
    read.push(&[2, 0, 0, 0, 0]);
    assert!(matches!(read.next(), Err(Failure::Unreadable(_))));
    // 50 MiB of zeros in some 50 KiB.
    let bomb = framed(&vec![0; 50 << 20], true);
    let mut read = frames(MAX_MESSAGE, true);
    assert!(bomb.len() < 100_000);
    read.push(&bomb);
    assert!(matches!(read.next(), Err(Failure::TooLarge)));
    // Compressed, but the headers did not say how; and what is not gzip.
    let mut read = frames(1024, false);
    read.push(&framed(b"x", true));
    assert!(matches!(read.next(), Err(Failure::Unreadable(_))));
    let mut read = frames(1024, true);
    read.push(&[1, 0, 0, 0, 3, 1, 2, 3]);
    assert!(matches!(read.next(), Err(Failure::Unreadable(_))));
}

#[test]
fn a_status_is_read_from_its_headers() {
    let headers = |pairs: &[(&'static str, &str)]| {
        let mut out = HeaderMap::new();
        for (name, value) in pairs {
            out.insert(*name, HeaderValue::from_str(value).unwrap());
        }
        out
    };
    let of = |pairs: &[(&'static str, &str)]| Status::of(&headers(pairs));
    assert_eq!(of(&[]), None);
    for bad in ["", "x", "-1", "99999999999"] {
        assert_eq!(of(&[("grpc-status", bad)]), None, "{bad}");
    }
    let status = of(&[
        ("grpc-status", "5"),
        ("grpc-message", "kh%C3%B4ng th%E1%BA%A5y %ZZ"),
    ]);
    assert_eq!(status.unwrap().text(), "5 NOT_FOUND: không thấy %ZZ");
    assert_eq!(of(&[("grpc-status", "42")]).unwrap().text(), "42");
    // google.rpc.Status with one detail, its Base64 without padding.
    let detail = [&b"\x1a\x08\x0a\x03t/A\x12\x01\x07"[..]].concat();
    let text = BASE64.encode(&detail);
    for text in [text.trim_end_matches('='), &text] {
        let status = of(&[("grpc-status", "9"), ("grpc-status-details-bin", text)]).unwrap();
        assert_eq!(status.details.len(), 1);
        assert_eq!(
            (&*status.details[0].type_url, &*status.details[0].value),
            ("t/A", &[7][..])
        );
    }
    let broken = of(&[("grpc-status", "9"), ("grpc-status-details-bin", "!")]).unwrap();
    assert!(broken.details.is_empty());
}

#[test]
fn names_of_the_protocol_are_reserved() {
    for name in [
        "grpc-timeout",
        " GRPC-Anything",
        "te",
        "Content-Type",
        "host",
    ] {
        assert!(reserved(name), "{name}");
    }
    for name in ["x-grpc-a", "authorization", "trace-bin", "user-agent"] {
        assert!(!reserved(name), "{name}");
    }
}

async fn call_to(stream: tokio::io::DuplexStream) -> Call {
    let link = Link {
        stream: Box::new(stream),
        http2: true,
        connect_ms: 0,
        tls_ms: None,
        tls: None,
    };
    let opening = Opening {
        path: "/a.B/C",
        metadata: HeaderMap::new(),
        gzip: false,
        timeout: None,
        max: MAX_MESSAGE,
    };
    let url = Url::parse("http://api.example.com").unwrap();
    Call::start(link, &url, opening).await.unwrap()
}

#[tokio::test]
async fn an_api_that_vanishes_ends_the_call_at_once() {
    use tokio::io::AsyncReadExt as _;
    // Gone after any number of bytes of what the call sends first.
    for after in [0, 1, 24, 60] {
        let (near, mut far) = tokio::io::duplex(64 * 1024);
        let mut call = call_to(near).await;
        call.send(b"one").await;
        far.read_exact(&mut vec![0; after]).await.unwrap();
        drop(far);
        let next = tokio::time::timeout(Duration::from_secs(5), call.next()).await;
        let next = next.unwrap_or_else(|_| panic!("it waits, gone after {after}"));
        assert!(matches!(next, Err(Failure::Lost(_))), "{next:?}");
    }
}

#[tokio::test]
async fn a_dropped_call_closes_its_connection_though_the_api_reads_nothing() {
    use tokio::io::AsyncReadExt as _;
    let (near, mut far) = tokio::io::duplex(8);
    let call = {
        let started = tokio::spawn(call_to(near));
        // The first bytes only: the rest never fits.
        far.read_exact(&mut [0; 60]).await.unwrap();
        started.await.unwrap()
    };
    drop(call);
    let mut rest = Vec::new();
    let end = tokio::time::timeout(Duration::from_secs(5), async {
        // Nothing is read until it is closed: then what lay in the pipe, and its end.
        tokio::time::sleep(Duration::from_millis(200)).await;
        far.read_to_end(&mut rest).await
    });
    end.await.expect("the connection is closed").unwrap();
    assert!(rest.len() <= 8, "it wrote on: {} bytes", rest.len());
}
