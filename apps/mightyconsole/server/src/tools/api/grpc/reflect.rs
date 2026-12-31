//! What a gRPC API says about itself (DOC-41 §8.1): its services and their files by server
//! reflection, `grpc.reflection.v1` first and `v1alpha` when the API has only that.
//!
//! The API answers what it likes, for as long as it likes: the questions, the files, their bytes
//! and the time are counted, and only files that a listed service needs are kept.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::time::Duration;

use base64::Engine as _;
use hyper::header::{AUTHORIZATION, HeaderMap, HeaderName, HeaderValue};
use prost::Message as _;
use prost_types::FileDescriptorProto;
use protox::file::{FileResolver as _, GoogleFileResolver};
use url::Url;

use super::super::client::{connector, tls_config};
use super::super::http::where_;
use super::super::schema::proto::{MAX_BYTES, MAX_FILES, Reader, Refused, shown};
use super::super::{ApiCredential, ApiSchemaCredential, ConnectApiProfile, TOOL, blocking};
use super::{Call, Failure, Next, Opening, Status, connect};
use crate::core::route::Via;
use crate::core::{ToolError, ToolErrorKind, mask};

/// All of it, connecting included.
const DEADLINE: Duration = Duration::from_secs(60);
const MAX_NAME: usize = 512;
const UNIMPLEMENTED: u32 = 12;
/// The packages, in the order they are asked for.
const VERSIONS: [&str; 2] = ["v1", "v1alpha"];

/// `ServerReflectionRequest`, of what is asked here.
#[derive(Clone, PartialEq, prost::Message)]
pub struct Ask {
    #[prost(string, tag = "1")]
    pub host: String,
    #[prost(oneof = "Question", tags = "3, 4, 7")]
    pub question: Option<Question>,
}

#[derive(Clone, PartialEq, prost::Oneof)]
pub enum Question {
    #[prost(string, tag = "3")]
    File(String),
    #[prost(string, tag = "4")]
    Symbol(String),
    #[prost(string, tag = "7")]
    Services(String),
}

/// `ServerReflectionResponse`.
#[derive(Clone, PartialEq, prost::Message)]
pub struct Reply {
    #[prost(oneof = "Said", tags = "4, 6, 7")]
    pub said: Option<Said>,
}

#[derive(Clone, PartialEq, prost::Oneof)]
pub enum Said {
    #[prost(message, tag = "4")]
    Files(Files),
    #[prost(message, tag = "6")]
    Services(Services),
    #[prost(message, tag = "7")]
    Error(Error),
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct Files {
    #[prost(bytes = "vec", repeated, tag = "1")]
    pub file: Vec<Vec<u8>>,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct Services {
    #[prost(message, repeated, tag = "1")]
    pub service: Vec<Service>,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct Service {
    #[prost(string, tag = "1")]
    pub name: String,
}

#[derive(Clone, PartialEq, prost::Message)]
pub struct Error {
    #[prost(int32, tag = "1")]
    pub code: i32,
    #[prost(string, tag = "2")]
    pub message: String,
}

/// What reflection gave.
#[derive(Debug)]
pub struct Reflected {
    /// Every file the services need, without Google's own.
    pub files: Vec<FileDescriptorProto>,
    /// Services the API lists and does not describe.
    pub undescribed: Vec<String>,
    /// The credential's texts, for [`said`].
    pub hide: Vec<String>,
}

/// Asks the API at `url` for its services, with its own schema credential only.
pub async fn fetch(
    profile: &ConnectApiProfile,
    via: Via,
    url: &Url,
) -> Result<Reflected, ToolError> {
    let metadata = credential(profile.schema.as_ref())?;
    let work = async {
        for version in VERSIONS {
            let mut talk = Talk::open(profile, via.clone(), url, version, &metadata).await?;
            match talk.all().await {
                Err(Ended::Unimplemented) => continue,
                Err(Ended::Failed(e)) => return Err(*e),
                Ok(out) => return Ok(out),
            }
        }
        Err(ToolError::new(
            ToolErrorKind::NotFound,
            TOOL,
            format!(
                "{} does not list its services: reflection is off there. Upload its .proto files \
                 instead",
                where_(url)
            ),
        ))
    };
    tokio::time::timeout(DEADLINE, work).await.map_err(|_| {
        let s = DEADLINE.as_secs();
        remote(
            url,
            &format!("did not finish listing its services within {s} s"),
        )
    })?
}

fn remote(url: &Url, what: &str) -> ToolError {
    let text = format!("{} {what}", where_(url));
    ToolError::new(ToolErrorKind::Remote, TOOL, text)
}

/// A text of the API's for a message, the credential masked before it is cut.
pub fn said(text: &str, hide: &[String]) -> String {
    shown(&mask(text, hide))
}

/// The credential as metadata; the value never shows in a debug text.
pub fn credential(of: Option<&ApiSchemaCredential>) -> Result<HeaderMap, ToolError> {
    let mut out = HeaderMap::new();
    let Some(of) = of else {
        return Ok(out);
    };
    let secret = of.secret.as_deref().unwrap_or_default();
    if secret.is_empty() {
        return Ok(out);
    }
    let bad = |field: &str, why: &str| ToolError::invalid(TOOL, field, why);
    let (name, text) = match of.credential {
        ApiCredential::None => return Ok(out),
        ApiCredential::Basic => {
            let user = of.username.as_deref().unwrap_or_default();
            let pair = super::BASE64.encode(format!("{user}:{secret}"));
            (AUTHORIZATION, format!("Basic {pair}"))
        }
        ApiCredential::Header => {
            let name = of.header_name.as_deref().unwrap_or_default().trim();
            let name = HeaderName::from_bytes(name.as_bytes())
                .map_err(|_| bad("schema.headerName", "not a header name"))?;
            (name, secret.to_owned())
        }
    };
    let mut value = HeaderValue::from_str(&text)
        .map_err(|_| bad("schema.secret", "has characters a header cannot carry"))?;
    value.set_sensitive(true);
    out.insert(name, value);
    Ok(out)
}

enum Ended {
    /// The API has no such service.
    Unimplemented,
    Failed(Box<ToolError>),
}

impl From<ToolError> for Ended {
    fn from(e: ToolError) -> Ended {
        Ended::Failed(Box::new(e))
    }
}

/// The one stream of questions and answers.
struct Talk<'a> {
    url: &'a Url,
    /// The credential's texts: what the API says may repeat one.
    hide: Vec<String>,
    call: Call,
    reader: Reader,
    bytes: usize,
    files: BTreeMap<String, FileDescriptorProto>,
    /// The services the API lists, and the file of each that it sent.
    listed: BTreeSet<String>,
    declared: HashMap<String, String>,
}

impl<'a> Talk<'a> {
    async fn open(
        profile: &ConnectApiProfile,
        via: Via,
        url: &'a Url,
        version: &str,
        metadata: &HeaderMap,
    ) -> Result<Talk<'a>, ToolError> {
        let tls = match url.scheme() {
            "https" => Some(std::sync::Arc::new(tls_config(profile, url, None)?)),
            _ => None,
        };
        let link = connect(&mut connector(profile, via), tls, url).await?;
        let path = format!("/grpc.reflection.{version}.ServerReflection/ServerReflectionInfo");
        let opening = Opening {
            path: &path,
            metadata: metadata.clone(),
            gzip: false,
            timeout: Some(DEADLINE),
            max: MAX_BYTES,
        };
        Ok(Talk {
            url,
            hide: metadata
                .values()
                .filter_map(|v| v.to_str().ok())
                .flat_map(|v| [v, v.strip_prefix("Basic ").unwrap_or(v)])
                .chain(profile.schema.iter().filter_map(|s| s.secret.as_deref()))
                .map(str::to_owned)
                .collect(),
            call: Call::start(link, url, opening).await?,
            reader: Reader::default(),
            bytes: 0,
            files: BTreeMap::new(),
            listed: BTreeSet::new(),
            declared: HashMap::new(),
        })
    }

    async fn all(&mut self) -> Result<Reflected, Ended> {
        let listed = match self.ask(Question::Services(String::new())).await? {
            Said::Services(all) => all.service,
            Said::Error(e) => return Err(self.said_no("its services", &e).into()),
            Said::Files(_) => return Err(self.nonsense().into()),
        };
        let listed: BTreeSet<String> = listed
            .into_iter()
            .map(|s| s.name)
            .filter(|name| !name.starts_with("grpc.reflection."))
            .collect();
        if listed.len() > MAX_FILES || listed.iter().any(|name| name.len() > MAX_NAME) {
            return Err(remote(self.url, "lists too many services").into());
        }
        self.listed.clone_from(&listed);
        let mut roots = Vec::new();
        let mut undescribed = Vec::new();
        for service in listed {
            if let Some(file) = self.declared.get(&service) {
                roots.push(file.clone());
                continue;
            }
            match self.ask(Question::Symbol(service.clone())).await? {
                Said::Files(files) => self.keep(files).await?,
                Said::Error(_) => {}
                Said::Services(_) => return Err(self.nonsense().into()),
            }
            match self.declared.get(&service) {
                Some(file) => roots.push(file.clone()),
                None => undescribed.push(self.said(&service)),
            }
        }
        if roots.is_empty() {
            return Err(remote(self.url, "describes none of its services").into());
        }
        let files = self.needed(roots).await?;
        Ok(Reflected {
            files,
            undescribed,
            hide: self.hide.clone(),
        })
    }

    /// `roots` and everything they import, asked for by name when the API did not send it along.
    async fn needed(&mut self, roots: Vec<String>) -> Result<Vec<FileDescriptorProto>, Ended> {
        let google = GoogleFileResolver::new();
        let mut done: BTreeSet<String> = BTreeSet::new();
        let mut wait = roots;
        let mut out = Vec::new();
        while let Some(name) = wait.pop() {
            if google.open_file(&name).is_ok() || !done.insert(name.clone()) {
                continue;
            }
            if name.len() > MAX_NAME || done.len() > MAX_FILES {
                return Err(remote(self.url, "names too many files").into());
            }
            if !self.files.contains_key(&name) {
                match self.ask(Question::File(name.clone())).await? {
                    Said::Files(files) => self.keep(files).await?,
                    Said::Error(e) => return Err(self.said_no(&self.said(&name), &e).into()),
                    Said::Services(_) => return Err(self.nonsense().into()),
                }
            }
            let Some(file) = self.files.get(&name) else {
                let what = format!("was asked for {} and sent another file", self.said(&name));
                return Err(remote(self.url, &what).into());
            };
            wait.extend(file.dependency.iter().cloned());
            out.push(file.clone());
        }
        Ok(out)
    }

    async fn keep(&mut self, files: Files) -> Result<(), ToolError> {
        let mut reader = std::mem::take(&mut self.reader);
        let read = blocking(move || {
            let all = files.file.iter().map(|bytes| reader.file(bytes));
            let all: Result<Vec<_>, Refused> = all.collect();
            Ok((reader, all))
        });
        let (reader, files) = read.await?;
        self.reader = reader;
        let files = files.map_err(|e| match e {
            Refused::Bad { message, .. } => {
                remote(self.url, &format!("sent {}", self.said(&message)))
            }
            Refused::Missing(_) => self.nonsense(),
        })?;
        for file in files {
            let name = file.name().to_owned();
            if self.files.get(&name).is_some_and(|had| *had != file) {
                let what = format!("sent two files named {}", self.said(&name));
                return Err(remote(self.url, &what));
            }
            if file.package().len() > MAX_NAME {
                return Err(remote(self.url, "names a package too long to keep"));
            }
            for service in &file.service {
                let dot = if file.package().is_empty() { "" } else { "." };
                let full = format!("{}{dot}{}", file.package(), service.name());
                if self.listed.contains(&full) {
                    self.declared.insert(full, name.clone());
                }
            }
            self.files.insert(name, file);
        }
        Ok(())
    }

    /// One question and its answer.
    async fn ask(&mut self, question: Question) -> Result<Said, Ended> {
        let ask = Ask {
            host: String::new(),
            question: Some(question),
        };
        // A call that is over says why when it is read.
        let _ = self.call.send(&ask.encode_to_vec()).await;
        match self.call.next().await {
            Ok(Next::Message(message)) => {
                self.bytes += message.len();
                if self.bytes > MAX_BYTES {
                    return Err(remote(self.url, "describes itself in more than 16 MiB").into());
                }
                // Up to 16 MiB of small parts.
                let reply = blocking(move || Ok(Reply::decode(message).ok()));
                let reply = reply.await?.and_then(|r| r.said);
                reply.ok_or_else(|| self.nonsense().into())
            }
            Ok(Next::End { status, .. }) => Err(self.ended(status).await),
            Err(Failure::Lost(e)) => Err(Ended::Failed(e)),
            Err(Failure::TooLarge) => {
                Err(remote(self.url, "describes itself in more than 16 MiB").into())
            }
            Err(Failure::Unreadable(why)) => {
                Err(remote(self.url, &format!("cannot be read: {why}")).into())
            }
        }
    }

    async fn ended(&mut self, status: Option<Status>) -> Ended {
        match status {
            Some(s) if s.code == UNIMPLEMENTED => Ended::Unimplemented,
            Some(s) => {
                let mut what = format!("answered {}", self.said(&s.text()));
                if matches!(s.code, 7 | 16) {
                    what.push_str(
                        ". The schema is asked for with the API's schema credential only, which \
                         its editors set",
                    );
                }
                remote(self.url, &what).into()
            }
            None => {
                let http = self.call.head().await.map_or(0, |h| h.status);
                remote(
                    self.url,
                    &format!("did not answer as gRPC does: HTTP {http}"),
                )
                .into()
            }
        }
    }

    fn said_no(&self, what: &str, e: &Error) -> ToolError {
        let status = Status {
            code: e.code.unsigned_abs(),
            message: self.said(&e.message),
            details: Vec::new(),
        };
        remote(
            self.url,
            &format!("does not give {what}: {}", status.text()),
        )
    }

    fn said(&self, text: &str) -> String {
        said(text, &self.hide)
    }

    fn nonsense(&self) -> ToolError {
        remote(self.url, "gave an answer that reflection does not have")
    }
}
