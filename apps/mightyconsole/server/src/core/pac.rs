//! PAC files (DOC-23 §4.7, DOC-40 §6.4, TSK-416): JavaScript that names the proxy for an address.
//!
//! The file runs in the script sandbox ([`super::script`]), in places of its own, so a script that
//! waits for a request never waits for the PAC file that request needs. It can look up names and
//! reach nothing else. Whatever goes wrong refuses the connection: it is never Direct on its own.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, UdpSocket};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::{BodyExt as _, Empty, Limited};
use hyper::Request;
use hyper::header::USER_AGENT;
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use net_route::{
    BasicAuth, ChooseHop, ChooseHopFuture, Hop, HttpConnectHop, RouteError, RouteErrorKind,
    Socks5Auth, Socks5Hop, format_address,
};
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use url::Url;

use super::outbound::{Connector, resolve};
use super::script::{Ask, Script, ScriptErrorKind, ScriptWorkers, Tally};
use super::tls::{TlsOptions, client_config, plain_config};
use super::{ToolError, ToolErrorKind};

/// One file.
pub const MAX_BYTES: usize = 1024 * 1024;
/// How long the answer for a host is kept.
const KEPT: Duration = Duration::from_secs(5 * 60);
/// Answers kept at a time, over all files.
const MAX_KEPT: usize = 1000;
/// One question, with the names it looks up.
// The tests run in an unoptimised build beside hundreds of others.
const ANSWER_TIME: Duration = Duration::from_secs(if cfg!(test) { 60 } else { 10 });
const LOOKUP_TIME: Duration = Duration::from_secs(5);
/// Names one question may look up.
const MAX_LOOKUPS: usize = 50;
/// Proxies tried for one connection.
const MAX_ENTRIES: usize = 10;
const FETCH_TIME: Duration = Duration::from_secs(20);

/// A proxy a file named, without a login.
#[derive(Debug, Clone, PartialEq, Eq)]
enum Entry {
    Direct,
    Http(HttpConnectHop),
    Socks5(String, u16),
}

/// The file's digest, the host and the port.
type Asked = ([u8; 32], String, u16);
/// When the file answered, and what.
type Kept = (Instant, Vec<Entry>);

static WORKERS: LazyLock<ScriptWorkers> = LazyLock::new(ScriptWorkers::new);
static ANSWERS: LazyLock<Mutex<HashMap<Asked, Kept>>> = LazyLock::new(Mutex::default);

/// A line's PAC file with the login its proxies get.
#[derive(Clone)]
pub struct Pac {
    text: Arc<str>,
    digest: [u8; 32],
    login: Option<BasicAuth>,
}

impl std::fmt::Debug for Pac {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Pac({} bytes)", self.text.len())
    }
}

fn refused(kind: RouteErrorKind, message: impl Into<String>) -> RouteError {
    RouteError::new(None, kind, message)
}

impl Pac {
    pub fn new(text: &str, login: Option<BasicAuth>) -> Pac {
        Pac {
            text: text.into(),
            digest: Sha256::digest(text.as_bytes()).into(),
            login,
        }
    }

    /// What the file answers for `host:port`, kept for [`KEPT`].
    async fn entries(&self, host: &str, port: u16) -> Result<Vec<Entry>, RouteError> {
        let host = host.trim_matches(['[', ']']).to_ascii_lowercase();
        let key = (self.digest, host.clone(), port);
        let kept = ANSWERS
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .get(&key)
            .filter(|(at, _)| at.elapsed() < KEPT)
            .map(|(_, entries)| entries.clone());
        if let Some(entries) = kept {
            return Ok(entries);
        }
        let entries = parse(self.ask(&host, port).await?.as_deref().unwrap_or_default())?;
        let mut answers = ANSWERS.lock().unwrap_or_else(PoisonError::into_inner);
        if answers.len() >= MAX_KEPT {
            answers.retain(|_, (at, _)| at.elapsed() < KEPT);
        }
        if answers.len() >= MAX_KEPT {
            answers.clear();
        }
        answers.insert(key, (Instant::now(), entries.clone()));
        Ok(entries)
    }

    /// Runs the file: what `FindProxyForURL` returned, `None` for null.
    async fn ask(&self, host: &str, port: u16) -> Result<Option<String>, RouteError> {
        // Always https: every tool goes through the proxy as a tunnel, as browsers do for https.
        let url = match port {
            443 => format!("https://{}/", bracketed(host)),
            _ => format!("https://{}/", format_address(host, port)),
        };
        let failed = |e: super::script::ScriptError| {
            let at = e.line.map(|l| format!(" (line {l})")).unwrap_or_default();
            let kind = match e.kind {
                ScriptErrorKind::Busy | ScriptErrorKind::Worker => RouteErrorKind::Connect,
                _ => RouteErrorKind::Invalid,
            };
            let why = match e.kind {
                ScriptErrorKind::TimedOut => "it took too long and was stopped",
                _ => &e.message,
            };
            refused(kind, format!("the PAC file failed: {why}{at}"))
        };
        let mut tally = Tally::within(ANSWER_TIME, MAX_BYTES);
        // One file takes two of the places at most, so another file still gets an answer.
        let whose: String = self.digest.iter().map(|b| format!("{b:02x}")).collect();
        let mut worker = WORKERS.start(&whose, &mut tally).await.map_err(failed)?;
        let mut lookups = 0;
        let script = Script {
            source: self.text.to_string(),
            input:
                json!({ "pac": { "url": url, "host": host, "myIp": own_address().to_string() } })
                    .to_string(),
        };
        let answer = worker
            .run(script, &mut tally, |asked| {
                lookups += 1;
                let many = lookups > MAX_LOOKUPS;
                async move {
                    match asked {
                        Ask::Resolve(_) if many => {
                            Err(format!("it looked up more than {MAX_LOOKUPS} names"))
                        }
                        Ask::Resolve(name) => Ok(look_up(&name).await),
                        _ => Err("a PAC file may only look up names".to_owned()),
                    }
                }
            })
            .await
            .map_err(failed)?;
        match answer {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(text)) => Ok(Some(text)),
            Some(_) => Err(refused(
                RouteErrorKind::Invalid,
                "the PAC file answered with something that is not text",
            )),
        }
    }

    fn hop(&self, entry: Entry) -> Option<Hop> {
        match entry {
            Entry::Direct => None,
            Entry::Http(hop) => Some(Hop::HttpConnect(HttpConnectHop {
                auth: self.login.clone(),
                ..hop
            })),
            Entry::Socks5(host, port) => Some(Hop::Socks5(Socks5Hop {
                host,
                port,
                auth: match &self.login {
                    None => Socks5Auth::None,
                    Some(login) => Socks5Auth::UserPassword {
                        user: login.user.clone(),
                        password: login.password.clone(),
                    },
                },
            })),
        }
    }
}

impl ChooseHop for Pac {
    fn choose<'a>(&'a self, host: &'a str, port: u16) -> ChooseHopFuture<'a> {
        Box::pin(async move {
            let entries = self.entries(host, port).await?;
            Ok(entries.into_iter().map(|e| self.hop(e)).collect())
        })
    }
}

fn bracketed(host: &str) -> String {
    if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_owned()
    }
}

/// The IPv4 address of a name, or null: not found, or refused by the outbound policy.
async fn look_up(name: &str) -> Value {
    let found = tokio::time::timeout(LOOKUP_TIME, resolve("pac", name, 0)).await;
    let ip = match found {
        Ok(Ok(all)) => all.into_iter().find(|a| a.is_ipv4()),
        _ => None,
    };
    ip.map(|a| a.ip().to_string()).into()
}

/// The address this machine has on its way out. Connecting a UDP socket sends nothing.
fn own_address() -> Ipv4Addr {
    UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        .and_then(|s| {
            s.connect((Ipv4Addr::new(192, 0, 2, 1), 9))?;
            s.local_addr()
        })
        .ok()
        .and_then(|a| match a.ip() {
            IpAddr::V4(ip) if !ip.is_unspecified() => Some(ip),
            _ => None,
        })
        .unwrap_or(Ipv4Addr::LOCALHOST)
}

/// `PROXY a:3128; SOCKS5 b; DIRECT`. An empty answer is Direct, as in browsers; a kind this server
/// does not speak is passed over, and an answer with nothing else is refused.
fn parse(answer: &str) -> Result<Vec<Entry>, RouteError> {
    let mut entries = Vec::new();
    let mut passed = None;
    for text in answer.split(';').map(str::trim).filter(|t| !t.is_empty()) {
        let (kind, address) = text.split_once(char::is_whitespace).unwrap_or((text, ""));
        let address = address.trim();
        let http = |scheme: &str| {
            HttpConnectHop::from_url(&format!("{scheme}://{address}"))
                .ok()
                .filter(|h| h.port != 0 && net_route::is_valid_host(&h.host))
        };
        let entry = match kind.to_ascii_uppercase().as_str() {
            "DIRECT" if address.is_empty() => Some(Entry::Direct),
            "PROXY" | "HTTP" => http("http").map(Entry::Http),
            "HTTPS" => http("https").map(Entry::Http),
            "SOCKS5" => {
                let port = address
                    .rsplit_once(':')
                    .is_some_and(|(_, p)| p.bytes().all(|b| b.is_ascii_digit()));
                http("http").map(|h| Entry::Socks5(h.host, if port { h.port } else { 1080 }))
            }
            _ => {
                passed.get_or_insert(kind.chars().take(20).collect::<String>());
                continue;
            }
        };
        entries.push(entry.ok_or_else(|| {
            refused(
                RouteErrorKind::Invalid,
                format!(
                    "the PAC file answered {:?}, which does not read as a proxy",
                    text.chars().take(200).collect::<String>()
                ),
            )
        })?);
    }
    if entries.is_empty() {
        return match passed {
            None => Ok(vec![Entry::Direct]),
            Some(kind) => Err(refused(
                RouteErrorKind::Invalid,
                format!(
                    "the PAC file answered only {kind:?}, which this server does not speak \
                     (DIRECT, PROXY, HTTP, HTTPS, SOCKS5)"
                ),
            )),
        };
    }
    entries.truncate(MAX_ENTRIES);
    Ok(entries)
}

/// A link a file may come from: http or https, without a login in it (the link is shown).
pub fn link(text: &str) -> Result<Url, &'static str> {
    Url::parse(text.trim())
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https") && u.has_host())
        .filter(|u| u.username().is_empty() && u.password().is_none())
        .ok_or("an http:// or https:// address without a login in it")
}

/// Reads a file from its link, once: within the outbound policy, no redirect followed.
pub async fn fetch(url: &Url) -> Result<String, ToolError> {
    let at = format!("{}{}", url.origin().ascii_serialization(), url.path());
    let failed = |message: String| ToolError::new(ToolErrorKind::Connect, "pac", message);
    let tls = match url.scheme() {
        "https" => client_config(&TlsOptions::default())
            .map_err(|e| ToolError::invalid("pac", "url", e.message))?,
        _ => plain_config(),
    };
    let connector = hyper_rustls::HttpsConnectorBuilder::new()
        .with_tls_config(tls)
        .https_or_http()
        .enable_http1()
        .wrap_connector(Connector::new("pac", Some(Duration::from_secs(10))));
    let request = Request::get(url.as_str())
        .header(
            USER_AGENT,
            concat!("Mightyconsole/", env!("CARGO_PKG_VERSION")),
        )
        .body(Empty::<Bytes>::new())
        .map_err(|e| failed(format!("{at}: {e}")))?;
    let read = async {
        let response = Client::builder(TokioExecutor::new())
            .build(connector)
            .request(request)
            .await
            .map_err(|e| {
                let why = std::error::Error::source(&e).map_or(e.to_string(), |s| s.to_string());
                failed(format!("cannot read {at}: {why}"))
            })?;
        if response.status() != hyper::StatusCode::OK {
            return Err(failed(format!(
                "{at} answered {} and not the file",
                response.status().as_u16()
            )));
        }
        let body = Limited::new(response.into_body(), MAX_BYTES)
            .collect()
            .await
            .map_err(|e| {
                failed(if e.is::<http_body_util::LengthLimitError>() {
                    format!("{at} is larger than {} KiB", MAX_BYTES / 1024)
                } else {
                    format!("reading {at} failed: {e}")
                })
            })?
            .to_bytes();
        // Old files are Latin-1; the parts that matter are ASCII.
        Ok(String::from_utf8_lossy(&body).into_owned())
    };
    tokio::time::timeout(FETCH_TIME, read)
        .await
        .map_err(|_| failed(format!("{at} did not answer in time")))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pac(body: &str) -> Pac {
        Pac::new(
            &format!("function FindProxyForURL(url, host) {{\n{body}\n}}"),
            None,
        )
    }

    async fn says(body: &str, host: &str, port: u16) -> String {
        let file = pac(&format!("return String((() => {{ {body} }})());"));
        file.ask(host, port).await.unwrap().unwrap()
    }

    fn http(url: &str) -> Entry {
        Entry::Http(HttpConnectHop::from_url(url).unwrap())
    }

    #[test]
    fn answers_are_read_in_order_and_never_fall_back_to_direct() {
        assert_eq!(
            parse("PROXY a.corp:3128; HTTPS b.corp; socks5 c.corp; SOCKS5 [fd00::1]:9; DIRECT")
                .unwrap(),
            [
                http("http://a.corp:3128"),
                http("https://b.corp"),
                Entry::Socks5("c.corp".into(), 1080),
                Entry::Socks5("fd00::1".into(), 9),
                Entry::Direct
            ]
        );
        assert_eq!(parse("").unwrap(), [Entry::Direct]);
        assert_eq!(parse("SOCKS old:1; DIRECT;").unwrap(), [Entry::Direct]);
        for refused in [
            "SOCKS4 old:1080",
            "PROXY",
            "PROXY a b",
            "PROXY a:0",
            "PROXY http://a:1",
        ] {
            assert!(parse(refused).is_err(), "{refused}");
        }
    }

    #[tokio::test]
    async fn the_file_is_asked_with_https_and_the_browser_functions() {
        assert_eq!(
            says("return url + ' ' + host", "db.corp", 5432).await,
            "https://db.corp:5432/ db.corp"
        );
        assert_eq!(
            says("return url", "api.corp", 443).await,
            "https://api.corp/"
        );
        let checks = r#"
            const wrong = [];
            const all = {
              plain: isPlainHostName("db") && !isPlainHostName("db.corp"),
              domain: dnsDomainIs("a.corp.example", ".corp.example") && !dnsDomainIs("a.other", ".corp.example"),
              local: localHostOrDomainIs("www", "www.corp.example") && !localHostOrDomainIs("home.corp.example", "www.corp.example"),
              levels: dnsDomainLevels("a.b.c") === 2,
              net: isInNet("10.1.2.3", "10.0.0.0", "255.0.0.0") && !isInNet("11.1.2.3", "10.0.0.0", "255.0.0.0"),
              high: isInNet("192.168.1.5", "192.168.0.0", "255.255.0.0"),
              glob: shExpMatch("https://a.corp/x", "*.corp/*") && !shExpMatch("a-corp", "a.corp") && shExpMatch("ab", "a?"),
              addr: convert_addr("104.16.41.2") === 1745889538,
              name: isResolvable("localhost") && dnsResolve("localhost") === "127.0.0.1",
              gone: dnsResolve("no-such-name.invalid") === null && !isInNet("no-such-name.invalid", "0.0.0.0", "0.0.0.0"),
              mine: /^\d+\.\d+\.\d+\.\d+$/.test(myIpAddress()),
              week: weekdayRange("SUN", "SAT") && weekdayRange("MON", "SUN", "GMT"),
              date: dateRange(1, 31) && dateRange("JAN", "DEC", "GMT") && dateRange(2020, 2999) && !dateRange(1990) && dateRange(1, "JAN", 2020, 31, "DEC", 2999),
              time: timeRange(0, 23) && timeRange(0, 0, 23, 59) && timeRange(0, 0, 0, 23, 59, 59) && timeRange(new Date().getUTCHours()) && !timeRange((new Date().getUTCHours() + 2) % 24),
              nothing: typeof pm === "undefined" && typeof fetch === "undefined",
            };
            for (const [name, right] of Object.entries(all)) if (!right) wrong.push(name);
            return wrong.join(" ") || "right";
        "#;
        assert_eq!(says(checks, "x", 1).await, "right");
        // Its own copy of a function goes before ours.
        let own = Pac::new(
            "function isPlainHostName() { return 'own' }\nconst FindProxyForURL = () => isPlainHostName()",
            None,
        );
        assert_eq!(own.ask("x", 1).await.unwrap().unwrap(), "own");
    }

    #[tokio::test]
    async fn a_file_that_fails_is_an_error_that_names_the_line() {
        let cases = [
            (pac("nothing.here"), "(line 2)"),
            (pac("throw new Error('no')"), "no"),
            (Pac::new("var x = 1", None), "FindProxyForURL"),
            (Pac::new("function (", None), "SyntaxError"),
            (pac("return 5"), "not text"),
            (pac("return 'SOCKS4 a:1'"), "SOCKS4"),
            (
                pac("for (let i = 0; i < 60; i++) dnsResolve('n' + i + '.invalid')"),
                "50 names",
            ),
        ];
        for (file, says) in cases {
            let e = file.entries("x", 1).await.unwrap_err();
            assert!(e.message.contains(says), "{says}: {}", e.message);
        }
    }

    #[tokio::test]
    async fn an_answer_is_kept_for_its_host_and_file() {
        let file = pac("return 'PROXY p' + Math.floor(Math.random() * 1e9) + ':1'");
        let first = file.entries("kept.corp", 1).await.unwrap();
        assert_eq!(file.entries("KEPT.corp", 1).await.unwrap(), first);
        assert_ne!(file.entries("kept.corp", 2).await.unwrap(), first);
        let changed = Pac::new(&format!("{} ", file.text), None);
        assert_ne!(changed.entries("kept.corp", 1).await.unwrap(), first);
    }

    /// The 5 s of a send's script do not hold for a PAC file, which has [`ANSWER_TIME`].
    #[tokio::test]
    async fn a_file_may_compute_longer_than_a_script_of_a_send() {
        let file =
            pac("const end = Date.now() + 5500; while (Date.now() < end) {} return 'DIRECT'");
        assert_eq!(file.entries("x.corp", 1).await.unwrap(), [Entry::Direct]);
    }

    #[tokio::test]
    async fn a_file_of_the_largest_size_answers_in_time() {
        let mut text = String::from("function FindProxyForURL(url, host) {\n");
        while text.len() < MAX_BYTES - 200 {
            text.push_str("if (dnsDomainIs(host, '.some-domain-name.example')) return 'DIRECT';\n");
        }
        text.push_str("return 'PROXY last:1';\n}");
        let file = Pac::new(&text, None);
        assert_eq!(
            file.entries("x.corp", 1).await.unwrap(),
            [http("http://last:1")]
        );
    }

    #[test]
    fn a_link_has_no_login() {
        assert!(link(" http://wpad.corp/wpad.dat ").is_ok());
        for bad in [
            "ftp://a/b",
            "http://u:p@a/b",
            "file:///etc/passwd",
            "wpad.dat",
        ] {
            assert!(link(bad).is_err(), "{bad}");
        }
    }
}
