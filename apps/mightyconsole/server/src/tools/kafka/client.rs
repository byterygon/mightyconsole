//! The thin Kafka client (Mightyconsole spec §7.6): `kafka-protocol`'s request and response
//! types over our own connections, so that every broker is reached as every other system is
//! (the outbound policy or the profile's route, [`crate::core::tls`]).
//!
//! One connection per broker, one request at a time on it. API versions are the newest both
//! sides know. There is no retry: a failed connection is dropped and the next call opens another.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bytes::{Buf as _, Bytes, BytesMut};
use kafka_protocol::ResponseError;
use kafka_protocol::messages::{
    ApiKey, ApiVersionsRequest, BrokerId, MetadataRequest, MetadataResponse, RequestHeader,
    ResponseHeader, SaslAuthenticateRequest, SaslHandshakeRequest,
};
use kafka_protocol::protocol::{Decodable, Encodable, HeaderVersion, Request, StrBytes};
use rustls::pki_types::ServerName;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio_rustls::TlsConnector;

use super::TOOL;
use super::sasl::{self, Hash, Scram};
use crate::core::route::Via;
use crate::core::{RemoteError, ToolError, ToolErrorKind, outbound};

/// A larger response is refused: above Kafka's default fetch limit (50 MiB).
const MAX_RESPONSE: usize = 100 << 20;
/// Brokers close idle connections after 10 minutes; one this old is replaced before use.
const IDLE: Duration = Duration::from_secs(5 * 60);
/// The key of the connection to a bootstrap server, whose broker id is not known.
const BOOTSTRAP: i32 = -1;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mechanism {
    Plain,
    ScramSha256,
    ScramSha512,
}

impl Mechanism {
    fn name(self) -> &'static str {
        match self {
            Mechanism::Plain => "PLAIN",
            Mechanism::ScramSha256 => "SCRAM-SHA-256",
            Mechanism::ScramSha512 => "SCRAM-SHA-512",
        }
    }
}

#[derive(Clone)]
pub struct Sasl {
    pub mechanism: Mechanism,
    pub username: String,
    pub password: String,
}

impl fmt::Debug for Sasl {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Sasl")
            .field("mechanism", &self.mechanism)
            .field("username", &self.username)
            .field("password", &"<redacted>")
            .finish()
    }
}

/// TLS to the brokers: the configuration of [`crate::core::tls::client_config`], and the name
/// every certificate must carry when it is not the broker's host.
#[derive(Debug, Clone)]
pub struct Tls {
    pub config: Arc<rustls::ClientConfig>,
    pub server_name: Option<String>,
}

#[derive(Debug, Clone)]
pub struct Options {
    /// `host:port`.
    pub bootstrap: Vec<String>,
    pub client_id: String,
    pub tls: Option<Tls>,
    pub sasl: Option<Sasl>,
    /// An advertised `host:port` and the address to dial instead (brokers behind a route or a
    /// port mapping advertise addresses this server cannot reach).
    pub address_map: BTreeMap<String, String>,
    pub via: Via,
    /// For one connection attempt, and for one request.
    pub timeout: Duration,
}

/// A request's error code as a [`ToolError`] about `what`.
pub fn check(code: i16, what: &str, message: Option<&str>) -> Result<(), ToolError> {
    match ResponseError::try_from_code(code) {
        None => Ok(()),
        Some(error) => Err(kafka_error(error, what, message)),
    }
}

fn kafka_error(error: ResponseError, what: &str, message: Option<&str>) -> ToolError {
    use ResponseError as E;
    let kind = match error {
        E::SaslAuthenticationFailed => ToolErrorKind::Auth,
        E::TopicAuthorizationFailed
        | E::ClusterAuthorizationFailed
        | E::GroupAuthorizationFailed
        | E::TopicDeletionDisabled => ToolErrorKind::Forbidden,
        E::UnknownTopicOrPartition => ToolErrorKind::NotFound,
        E::TopicAlreadyExists => ToolErrorKind::Conflict,
        E::InvalidTopicException
        | E::InvalidPartitions
        | E::InvalidReplicationFactor
        | E::InvalidReplicaAssignment
        | E::InvalidConfig
        | E::InvalidRequest
        | E::PolicyViolation
        | E::UnsupportedSaslMechanism => ToolErrorKind::Invalid,
        _ => ToolErrorKind::Remote,
    };
    let name = format!("{error:?}");
    let detail = message.filter(|m| !m.is_empty()).map(str::to_owned);
    let text = detail.clone().unwrap_or_else(|| error.to_string());
    let mut out = ToolError::new(kind, TOOL, format!("{what}: {text}"))
        .retryable(error.is_retriable())
        .with_remote(RemoteError {
            code: error.code().to_string(),
            name: Some(name),
            detail,
        });
    if kind == ToolErrorKind::NotFound {
        out.resource = Some("topic".into());
    }
    out
}

fn failed(address: &str, why: impl fmt::Display) -> ToolError {
    ToolError::new(ToolErrorKind::Connect, TOOL, format!("{address}: {why}"))
}

fn split(address: &str) -> Result<(&str, u16), ToolError> {
    address
        .rsplit_once(':')
        .and_then(|(host, port)| Some((host.trim_matches(['[', ']']), port.parse().ok()?)))
        .filter(|(host, _)| !host.is_empty())
        .ok_or_else(|| {
            ToolError::invalid(
                TOOL,
                "bootstrapServers",
                format!("{address}: use host:port"),
            )
        })
}

/// ApiVersions refuses a client that does not name itself.
fn hello() -> ApiVersionsRequest {
    ApiVersionsRequest::default()
        .with_client_software_name(StrBytes::from_static_str("mightyconsole"))
        .with_client_software_version(StrBytes::from_static_str(env!("CARGO_PKG_VERSION")))
}

struct Connection {
    io: net_route::BoxStream,
    /// The advertised `host:port`, for messages.
    address: String,
    /// Per API key, the broker's oldest and newest version.
    versions: HashMap<i16, (i16, i16)>,
    correlation: i32,
    used: Instant,
}

impl Connection {
    /// Connects, learns the broker's API versions and authenticates.
    async fn open(options: &Options, address: &str) -> Result<Connection, ToolError> {
        let dial = options
            .address_map
            .get(address)
            .map(String::as_str)
            .unwrap_or(address);
        let (host, port) = split(dial)?;
        let timeout = Some(options.timeout);
        let stream: net_route::BoxStream = match options.via.routed() {
            None => Box::new(outbound::connect_tcp(TOOL, host, port, timeout).await?),
            Some(routed) => routed.dial(host, port, timeout).await?,
        };
        let io: net_route::BoxStream = match &options.tls {
            None => stream,
            Some(tls) => {
                // The advertised name, not the mapped one: that is what the broker's
                // certificate carries.
                let name = match &tls.server_name {
                    Some(name) => name.clone(),
                    None => split(address)?.0.to_owned(),
                };
                let name = ServerName::try_from(name.clone()).map_err(|_| {
                    ToolError::invalid(TOOL, "tls.serverName", format!("{name}: not a server name"))
                })?;
                let handshake = TlsConnector::from(Arc::clone(&tls.config)).connect(name, stream);
                let stream = tokio::time::timeout(options.timeout, handshake)
                    .await
                    .map_err(|_| {
                        failed(address, "no TLS answer in time (is this a plaintext port?)")
                    })?
                    .map_err(|e| {
                        ToolError::new(ToolErrorKind::Tls, TOOL, format!("{address}: {e}"))
                    })?;
                Box::new(stream)
            }
        };
        let mut connection = Connection {
            io,
            address: address.to_owned(),
            versions: HashMap::new(),
            correlation: 0,
            used: Instant::now(),
        };
        // Version 3 is what every broker since Kafka 2.4 understands.
        let versions = connection.send(options, &hello(), 3).await?;
        check(versions.error_code, "ApiVersions", None)?;
        connection.versions = versions
            .api_keys
            .iter()
            .map(|a| (a.api_key, (a.min_version, a.max_version)))
            .collect();
        if let Some(sasl) = &options.sasl {
            connection.authenticate(options, sasl).await?;
        }
        Ok(connection)
    }

    async fn authenticate(&mut self, options: &Options, sasl: &Sasl) -> Result<(), ToolError> {
        let handshake = self
            .call(
                options,
                &SaslHandshakeRequest::default()
                    .with_mechanism(StrBytes::from_static_str(sasl.mechanism.name())),
            )
            .await?;
        check(handshake.error_code, "SASL", None)?;
        let hash = match sasl.mechanism {
            Mechanism::Plain => {
                self.sasl_step(options, sasl::plain(&sasl.username, &sasl.password))
                    .await?;
                return Ok(());
            }
            Mechanism::ScramSha256 => Hash::Sha256,
            Mechanism::ScramSha512 => Hash::Sha512,
        };
        let mut nonce = [0u8; 18];
        getrandom::fill(&mut nonce)
            .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, format!("no entropy: {e}")))?;
        let nonce = nonce.iter().map(|b| format!("{b:02x}")).collect();
        let (scram, first) = Scram::start(hash, &sasl.username, nonce);
        let challenge = self.sasl_step(options, first).await?;
        let auth = |message: String| ToolError::new(ToolErrorKind::Auth, TOOL, message);
        let (last, expected) = scram.prove(&sasl.password, &challenge).map_err(auth)?;
        let answer = self.sasl_step(options, last).await?;
        if !sasl::server_proved(&answer, &expected) {
            return Err(auth(format!(
                "{}: the broker could not prove it knows the password",
                self.address
            )));
        }
        Ok(())
    }

    async fn sasl_step(&mut self, options: &Options, bytes: Vec<u8>) -> Result<Bytes, ToolError> {
        let response = self
            .call(
                options,
                &SaslAuthenticateRequest::default().with_auth_bytes(Bytes::from(bytes)),
            )
            .await?;
        check(
            response.error_code,
            "SASL",
            response.error_message.as_ref().map(|m| m.as_str()),
        )?;
        Ok(response.auth_bytes)
    }

    /// The newest version of `R` both sides know.
    fn version<R: Request>(&self) -> Result<i16, ToolError> {
        let ours = R::VERSIONS;
        self.versions
            .get(&R::KEY)
            .map(|&(min, max)| (min.max(ours.min), max.min(ours.max)))
            .filter(|(min, max)| min <= max)
            .map(|(_, max)| max)
            .ok_or_else(|| {
                let api = ApiKey::try_from(R::KEY)
                    .map(|k| format!("{k:?}"))
                    .unwrap_or_else(|_| R::KEY.to_string());
                ToolError::new(
                    ToolErrorKind::Remote,
                    TOOL,
                    format!(
                        "{}: the broker has no version of {api} we speak",
                        self.address
                    ),
                )
            })
    }

    async fn call<R: Request>(
        &mut self,
        options: &Options,
        request: &R,
    ) -> Result<R::Response, ToolError> {
        let version = self.version::<R>()?;
        self.send(options, request, version).await
    }

    async fn send<R: Request>(
        &mut self,
        options: &Options,
        request: &R,
        version: i16,
    ) -> Result<R::Response, ToolError> {
        self.correlation = self.correlation.wrapping_add(1);
        let header = RequestHeader::default()
            .with_request_api_key(R::KEY)
            .with_request_api_version(version)
            .with_correlation_id(self.correlation)
            .with_client_id(Some(StrBytes::from_string(options.client_id.clone())));
        let mut frame = BytesMut::from(&[0u8; 4][..]);
        header
            .encode(&mut frame, R::header_version(version))
            .and_then(|()| request.encode(&mut frame, version))
            .map_err(|e| {
                ToolError::new(
                    ToolErrorKind::Invalid,
                    TOOL,
                    format!("cannot encode the request: {e}"),
                )
            })?;
        let length = i32::try_from(frame.len() - 4).map_err(|_| {
            ToolError::new(ToolErrorKind::Invalid, TOOL, "the request is too large")
        })?;
        frame[..4].copy_from_slice(&length.to_be_bytes());

        let address = &self.address;
        let io = &mut self.io;
        let exchange = async {
            io.write_all(&frame).await?;
            io.flush().await?;
            let length = usize::try_from(io.read_i32().await?).unwrap_or(usize::MAX);
            if length > MAX_RESPONSE {
                return Err(std::io::Error::other("the response is too large"));
            }
            let mut body = vec![0; length];
            io.read_exact(&mut body).await?;
            Ok(Bytes::from(body))
        };
        let mut body = tokio::time::timeout(options.timeout, exchange)
            .await
            .map_err(|_| failed(address, "no answer in time"))?
            .map_err(|e| match e.kind() {
                std::io::ErrorKind::UnexpectedEof => failed(
                    address,
                    "the broker closed the connection (check the security protocol)",
                ),
                _ => failed(address, e),
            })?;
        let garbled = |e: String| failed(address, format!("an unreadable response: {e}"));
        let header = ResponseHeader::decode(&mut body, R::Response::header_version(version))
            .map_err(|e| garbled(e.to_string()))?;
        if header.correlation_id != self.correlation {
            return Err(garbled("it answers another request".into()));
        }
        let response =
            R::Response::decode(&mut body, version).map_err(|e| garbled(e.to_string()))?;
        if body.has_remaining() {
            return Err(garbled("bytes left over".into()));
        }
        self.used = Instant::now();
        Ok(response)
    }
}

type Slot = Arc<tokio::sync::Mutex<Option<Connection>>>;

/// A connected cluster: its brokers' addresses, and a connection to each one used so far.
pub struct Cluster {
    options: Options,
    /// The brokers of the last Metadata answer: id to advertised `host:port`.
    brokers: Mutex<BTreeMap<i32, String>>,
    slots: Mutex<HashMap<i32, Slot>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl Cluster {
    /// Tries each bootstrap server until one answers, and reads the brokers.
    pub async fn connect(options: Options) -> Result<(Cluster, MetadataResponse), ToolError> {
        let mut last = ToolError::invalid(TOOL, "bootstrapServers", "give at least one host:port");
        for address in &options.bootstrap {
            match Connection::open(&options, address).await {
                Ok(connection) => {
                    let cluster = Cluster {
                        options: options.clone(),
                        brokers: Mutex::default(),
                        slots: Mutex::default(),
                    };
                    *cluster.slot(BOOTSTRAP).lock().await = Some(connection);
                    let metadata = cluster.metadata(Some(Vec::new())).await?;
                    return Ok((cluster, metadata));
                }
                // Another server would not accept them either.
                Err(e) if e.kind == ToolErrorKind::Auth => return Err(e),
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    /// The same cluster with connections of its own, opened as needed: a consume's long Fetches
    /// then never hold a connection the other screens wait for.
    pub fn fork(&self) -> Cluster {
        Cluster {
            options: self.options.clone(),
            brokers: Mutex::new(lock(&self.brokers).clone()),
            slots: Mutex::default(),
        }
    }

    /// The request timeout: a Fetch must be told to answer well within it.
    pub fn timeout(&self) -> Duration {
        self.options.timeout
    }

    fn slot(&self, id: i32) -> Slot {
        Arc::clone(lock(&self.slots).entry(id).or_default())
    }

    /// Metadata of `topics` (every topic when `None`), refreshing the broker list. It never
    /// creates a topic.
    pub async fn metadata(
        &self,
        topics: Option<Vec<String>>,
    ) -> Result<MetadataResponse, ToolError> {
        use kafka_protocol::messages::TopicName;
        use kafka_protocol::messages::metadata_request::MetadataRequestTopic;
        let topics = topics.map(|names| {
            names
                .into_iter()
                .map(|n| {
                    MetadataRequestTopic::default()
                        .with_name(Some(TopicName(StrBytes::from_string(n))))
                })
                .collect()
        });
        let request = MetadataRequest::default()
            .with_topics(topics)
            .with_allow_auto_topic_creation(false);
        let metadata = self.any(&request).await?;
        let brokers = metadata
            .brokers
            .iter()
            .map(|b| (b.node_id.0, format!("{}:{}", b.host.as_str(), b.port)))
            .collect();
        *lock(&self.brokers) = brokers;
        Ok(metadata)
    }

    /// Sends to a broker that is already connected, or to the first that can be.
    pub async fn any<R: Request + Clone>(&self, request: &R) -> Result<R::Response, ToolError> {
        let ids: Vec<i32> = lock(&self.brokers).keys().copied().collect();
        let open = |id: &i32| {
            lock(&self.slots)
                .get(id)
                .is_some_and(|s| s.try_lock().map_or(true, |c| c.is_some()))
        };
        let mut order: Vec<i32> = std::iter::once(BOOTSTRAP).chain(ids).collect();
        order.sort_by_key(|id| !open(id));
        let mut last = ToolError::new(ToolErrorKind::Connect, TOOL, "no broker answers");
        for id in order {
            match self.at(id, request).await {
                Err(e) if e.kind == ToolErrorKind::Connect => last = e,
                answer => return answer,
            }
        }
        Err(last)
    }

    /// Sends to broker `id`.
    pub async fn at<R: Request + Clone>(
        &self,
        id: i32,
        request: &R,
    ) -> Result<R::Response, ToolError> {
        self.at_version(id, |_| request.clone()).await
    }

    /// Sends to broker `id` the request `make` builds for the negotiated version, for the
    /// requests that name things differently from one version to another.
    pub async fn at_version<R: Request>(
        &self,
        id: i32,
        make: impl FnOnce(i16) -> R,
    ) -> Result<R::Response, ToolError> {
        let slot = self.slot(id);
        let mut slot = slot.lock().await;
        let mut connection = match slot.take().filter(|c| c.used.elapsed() < IDLE) {
            Some(connection) => connection,
            None if id == BOOTSTRAP => {
                return Err(ToolError::new(
                    ToolErrorKind::Connect,
                    TOOL,
                    "the bootstrap connection is closed",
                ));
            }
            None => {
                let address = lock(&self.brokers).get(&id).cloned().ok_or_else(|| {
                    ToolError::not_found(TOOL, "broker", format!("no broker {id}"))
                })?;
                Connection::open(&self.options, &address).await?
            }
        };
        // Taken out above and put back only on success: after a failure, or a cancelled call,
        // the stream may hold half a response.
        let request = make(connection.version::<R>()?);
        let response = connection.call(&self.options, &request).await?;
        *slot = Some(connection);
        Ok(response)
    }

    /// The broker CreateTopics and DeleteTopics go to.
    pub async fn controller(&self) -> Result<i32, ToolError> {
        let BrokerId(id) = self.metadata(Some(Vec::new())).await?.controller_id;
        Ok(id)
    }

    /// The API versions broker `id` offers: key to oldest and newest.
    pub async fn api_versions(&self, id: i32) -> Result<BTreeMap<i16, (i16, i16)>, ToolError> {
        let answer = self.at(id, &hello()).await?;
        check(answer.error_code, "ApiVersions", None)?;
        Ok(answer
            .api_keys
            .iter()
            .map(|a| (a.api_key, (a.min_version, a.max_version)))
            .collect())
    }
}

impl fmt::Debug for Cluster {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Cluster")
            .field("options", &self.options)
            .finish_non_exhaustive()
    }
}
