use base64::Engine as _;
use eventsource_stream::Eventsource as _;
use futures_util::StreamExt as _;

use super::*;

fn parsed(protocol: ApiLiveProtocol, pieces: &[&[u8]]) -> (Vec<live::Message>, Parser) {
    let mut parser = Parser::new(protocol);
    for piece in pieces {
        parser.feed(piece).unwrap();
    }
    parser.end();
    (parser.out.drain(..).collect(), parser)
}

fn event(kind: &str, id: Option<&str>, text: &str) -> live::Message {
    live::Message {
        kind: Some(kind.to_owned()),
        id: id.map(str::to_owned),
        text: text.to_owned(),
    }
}

/// The examples of the WHATWG HTML standard, "Interpreting an event stream", and its rules for
/// fields; each cut at every byte.
#[tokio::test]
async fn event_streams_are_read_as_the_standard_says_however_they_are_cut() {
    let cases: [(&str, Vec<live::Message>); 15] = [
        (
            "data: YHOO\ndata: +2\ndata: 10\n\n",
            vec![event("message", None, "YHOO\n+2\n10")],
        ),
        (
            ": test stream\n\ndata: first event\nid: 1\n\ndata:second event\nid\n\ndata:  third event\n\n",
            vec![
                event("message", Some("1"), "first event"),
                event("message", None, "second event"),
                event("message", None, " third event"),
            ],
        ),
        (
            "data\n\ndata\ndata\n\ndata:",
            vec![event("message", None, ""), event("message", None, "\n")],
        ),
        (
            "data:test\n\ndata: test\n\n",
            vec![
                event("message", None, "test"),
                event("message", None, "test"),
            ],
        ),
        (
            "event: add\ndata: 73857293\n\nevent: remove\ndata: 2153\n\n",
            vec![
                event("add", None, "73857293"),
                event("remove", None, "2153"),
            ],
        ),
        // CR, LF and CRLF end a line, mixed too.
        (
            "data: a\r\ndata: b\r\n\r\ndata: c\r\rdata: d\n\r\n",
            vec![
                event("message", None, "a\nb"),
                event("message", None, "c"),
                event("message", None, "d"),
            ],
        ),
        ("\u{feff}data: bom\n\n", vec![event("message", None, "bom")]),
        // An event without data is none, and its type does not stay.
        ("event: x\n\ndata: y\n\n", vec![event("message", None, "y")]),
        // An id stays until the next, also one that came alone.
        (
            "id: 7\n\ndata: a\n\ndata: b\n\n",
            vec![
                event("message", Some("7"), "a"),
                event("message", Some("7"), "b"),
            ],
        ),
        ("id: a\0b\ndata: x\n\n", vec![event("message", None, "x")]),
        (
            "foo: bar\ndata: x\nData: y\n\n",
            vec![event("message", None, "x")],
        ),
        ("data: a:b: c\n\n", vec![event("message", None, "a:b: c")]),
        (
            "data: tiếng Việt 🚀\n\n",
            vec![event("message", None, "tiếng Việt 🚀")],
        ),
        (
            "retry: 10\n\nretry: 1x\ndata: x\n\n",
            vec![event("message", None, "x")],
        ),
        // The end of the stream drops an event that is not finished.
        ("data: a\n\ndata: b\n", vec![event("message", None, "a")]),
    ];
    for (text, want) in cases {
        let bytes = text.as_bytes();
        for cut in 0..=bytes.len() {
            let (got, _) = parsed(ApiLiveProtocol::Sse, &[&bytes[..cut], &bytes[cut..]]);
            assert_eq!(got, want, "{text:?} cut at {cut}");
        }
        let single: Vec<&[u8]> = bytes.chunks(1).collect();
        assert_eq!(parsed(ApiLiveProtocol::Sse, &single).0, want, "{text:?}");
        // `eventsource-stream` agrees; it panics on a byte order mark.
        if text.starts_with('\u{feff}') {
            continue;
        }
        let whole = futures_util::stream::iter([Ok::<_, std::io::Error>(bytes)]);
        let theirs: Vec<live::Message> = whole
            .eventsource()
            .map(|e| {
                let e = e.unwrap();
                event(
                    &e.event,
                    Some(e.id.as_str()).filter(|i| !i.is_empty()),
                    &e.data,
                )
            })
            .collect()
            .await;
        assert_eq!(theirs, want, "{text:?}");
    }
}

#[test]
fn a_retry_and_an_id_count_without_data() {
    let (out, parser) = parsed(ApiLiveProtocol::Sse, &[b"retry: 1500\nid: 9\n\n"]);
    assert!(out.is_empty());
    assert_eq!(parser.retry, Some(Duration::from_millis(1500)));
    assert_eq!(parser.last_id.as_deref(), Some("9"));
    // An id of a block that never ended is not the last one.
    let (_, parser) = parsed(
        ApiLiveProtocol::Sse,
        &[b"id: 1\ndata: x\n\nid: 2\ndata: y\n"],
    );
    assert_eq!(parser.last_id.as_deref(), Some("1"));
    // Broken text is shown, not an end.
    let (out, _) = parsed(ApiLiveProtocol::Sse, &[b"data: \xff\n\n"]);
    assert_eq!(out[0].text, "\u{fffd}");
}

#[test]
fn json_comes_line_by_line() {
    let text = b"{\"n\":1}\r\n\n  \n{\"n\":2}\n{\"n\":3}";
    for cut in 0..=text.len() {
        let (out, _) = parsed(ApiLiveProtocol::Ndjson, &[&text[..cut], &text[cut..]]);
        let texts: Vec<_> = out.iter().map(|m| m.text.as_str()).collect();
        assert_eq!(texts, ["{\"n\":1}", "{\"n\":2}", "{\"n\":3}"], "{cut}");
        assert_eq!((&out[0].kind, &out[0].id), (&None, &None));
    }
}

#[test]
fn one_message_has_a_limit_and_a_stream_has_none() {
    let mib = vec![b'x'; 1024 * 1024];
    for (protocol, before, after) in [
        (ApiLiveProtocol::Sse, &b"data: "[..], &b"\n\n"[..]),
        (ApiLiveProtocol::Ndjson, b"", b"\n"),
    ] {
        // 6 MiB of messages, and comments without an end.
        let mut parser = Parser::new(protocol);
        for _ in 0..6 {
            for part in [before, &mib, after] {
                parser.feed(part).unwrap();
            }
        }
        assert_eq!(parser.out.len(), 6);
        if protocol == ApiLiveProtocol::Sse {
            for _ in 0..6 {
                for part in [&b": "[..], &mib, b"\n"] {
                    parser.feed(part).unwrap();
                }
            }
        }
        // One of over 4 MiB, in one line or in many.
        let feeds = (0..5).map(|_| {
            parser.feed(before)?;
            parser.feed(&mib)?;
            match protocol {
                ApiLiveProtocol::Sse => parser.feed(b"\n"),
                ApiLiveProtocol::Ndjson => Ok(()),
            }
        });
        let ends: Vec<_> = feeds.filter_map(Result::err).collect();
        assert_eq!(ends[0].0, LiveEnd::TooLarge, "{protocol:?}");
    }
}

#[test]
fn a_compressed_stream_is_read_as_it_comes() {
    fn pushes(encoding: &str, parts: &[Vec<u8>]) -> Vec<String> {
        let mut inflate = Inflate::of(encoding).unwrap();
        let undone = parts.iter().map(|p| inflate.push(p).unwrap());
        undone.map(|p| String::from_utf8(p).unwrap()).collect()
    }
    /// Two flushed parts, as a server sends them.
    macro_rules! parts {
        ($encoder:expr) => {{
            let mut to = $encoder;
            let mut parts = Vec::new();
            for text in ["one\n", "two\n"] {
                to.write_all(text.as_bytes()).unwrap();
                to.flush().unwrap();
                parts.push(std::mem::take(to.get_mut()));
            }
            parts
        }};
    }
    use flate2::Compression;
    use flate2::write::{DeflateEncoder, GzEncoder, ZlibEncoder};
    let level = Compression::default();
    let one_two = ["one\n", "two\n"];
    assert_eq!(
        pushes("gzip", &parts!(GzEncoder::new(Vec::new(), level))),
        one_two
    );
    assert_eq!(
        pushes("deflate", &parts!(ZlibEncoder::new(Vec::new(), level))),
        one_two
    );
    assert_eq!(
        pushes("deflate", &parts!(DeflateEncoder::new(Vec::new(), level))),
        one_two
    );
    let zstd = zstd::stream::write::Encoder::new(Vec::new(), 3).unwrap();
    assert_eq!(pushes("zstd", &parts!(zstd)), one_two);
    let br = base64::engine::general_purpose::STANDARD.decode("iwaAeyJzbWFsbCI6dHJ1ZX0D");
    assert_eq!(pushes("br", &[br.unwrap()]).concat(), r#"{"small":true}"#);
    assert!(Inflate::of("identity").is_none());
    assert!(
        Inflate::of("gzip")
            .unwrap()
            .push(b"not gzip at all")
            .is_err()
    );

    // A few bytes that become 40 MiB end at one message's size.
    let bomb = "y///P/gnAOKxQCD3/o///3/wTwDEYRGA7v0f////4J8AiMMCAN37P/7//8E/ARCHBQC693/5//+HfwIgDgsAdO//AA==";
    let bomb = base64::engine::general_purpose::STANDARD
        .decode(bomb)
        .unwrap();
    let e = Inflate::of("br").unwrap().push(&bomb).unwrap_err();
    assert_eq!(e.kind(), std::io::ErrorKind::FileTooLarge);
}
