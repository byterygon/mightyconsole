//! `api.wsdl.read` (DOC-41 §6): reads a WSDL 1.1 with its XML schemas and gives the requests to
//! create, one per operation; the page saves the chosen ones as ordinary requests.
//!
//! - The files come from the person's uploads, or one from an address below the base URL of the
//!   environment. **Nothing is ever fetched because a file says so** (§1 question 8): an import
//!   that is not among the files is listed by name.
//! - The address in the WSDL is shown and never used: requests get its path only.
//! - A file with a document type declaration is refused, and so are files past the limits.
//! - Each request keeps where it came from ([`ApiWsdlOrigin`]), so that a second import knows
//!   what is there and what changed, and the audit of a send names the operation (§10.3).

mod sample;
mod xml;

use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;
use std::rc::Rc;
use std::sync::Arc;

use ambidex::{Ctx, rpc};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use ts_rs::TS;
use url::Url;

use self::sample::{Schemas, Writer, escape, is_name};
use self::xml::{MAX_NODES, Name, Node, XML, XSD};
use super::client::SpecClient;
use super::requests::{
    ApiBody, ApiHeaderValue, ApiItem, ApiItemDraft, ApiItemKind, ApiParamIn, MAX_NAME, check_draft,
    decode_all, mine_error,
};
use super::uploads::Uploads;
use super::{ConnectApiProfile, TOOL, blocking, build, conn, store_of, transfer};
use crate::core::{Hub, ToolError, ToolErrorKind, ToolResult};

/// The limits of DOC-41 §6.
pub const MAX_FILES: usize = 50;
pub const MAX_BYTES: usize = 32 * 1024 * 1024;
/// Operations of all the files.
const MAX_OPERATIONS: usize = 1000;
/// Addresses of the services, of all the files: each binding is looked for among them.
const MAX_PORTS: usize = 1000;
/// One sample is cut past this, an optional part past half of it: the envelopes of 500 operations
/// then fit in [`MAX_ANSWER`], what closes a cut one included.
const MAX_SAMPLE: usize = 15 * 1024;
/// One envelope, and all of them: an answer has to fit a frame.
const MAX_ENVELOPE: usize = 256 * 1024;
const MAX_ANSWER: usize = 8 * 1024 * 1024;
/// Missing files listed, and a name shown from a file.
const MAX_MISSING: usize = 200;
const MAX_SHOWN: usize = 300;
/// Files are held in memory while they are read: two people at once.
static READING: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

const WSDL: &str = "http://schemas.xmlsoap.org/wsdl/";
const WSDL_2: &str = "http://www.w3.org/ns/wsdl";
const SOAP_11: &str = "http://schemas.xmlsoap.org/wsdl/soap/";
const SOAP_12: &str = "http://schemas.xmlsoap.org/wsdl/soap12/";
/// The types of encoded messages, which are not supported anyway: nobody has to look for them.
const ENCODINGS: [&str; 2] = [
    "http://schemas.xmlsoap.org/soap/encoding/",
    "http://www.w3.org/2003/05/soap-encoding",
];

/// Where a request made from a WSDL came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlOrigin {
    /// `{namespace}name`.
    pub binding: String,
    pub operation: String,
    /// Of the request as it was made: another one says that the WSDL changed.
    pub digest: String,
}

impl ApiWsdlOrigin {
    pub(super) fn check(&self) -> Result<(), crate::store::api_mine::MineError> {
        for text in [&self.binding, &self.operation, &self.digest] {
            super::requests::check_text("request.wsdl", text, 1024)?;
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlReadInput {
    pub conn_id: String,
    /// The environment whose base URL the address is below and the requests' paths start from.
    pub environment: String,
    /// The WSDL and its XML schemas, from `api.uploads.finish`.
    pub upload_ids: Vec<String>,
    /// Where the WSDL is, below the base URL: `/services/invoices?wsdl`, or the whole address.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub address: Option<String>,
}

/// Why a file is not read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiWsdlWhy {
    /// It has a document type declaration (DTD).
    Dtd,
    NotXml,
    NotUtf8,
    /// Elements more than 64 deep.
    TooDeep,
    /// Too many elements or operations.
    TooLarge,
    /// XML, but neither a WSDL nor an XML schema.
    Neither,
    /// Schemas only.
    NoWsdl,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlRefused {
    pub file: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub line: Option<u32>,
    pub why: ApiWsdlWhy,
}

/// A file that another one names and that was not given.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlMissing {
    /// As the other file writes it: a path, an address, or a namespace.
    pub name: String,
    pub needed_by: String,
}

/// Why an operation cannot be made.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiWsdlUnable {
    /// RPC/encoded style.
    Encoded,
    Wsdl2,
    /// Not SOAP over HTTP.
    NotSoap,
    /// The API starts it: there is nothing to send.
    NoInput,
    /// Its message or port type is in none of the files.
    NotFound,
    /// A document-style message whose part names a type in place of an element.
    TypePart,
    /// A name or an action no request can carry.
    BadName,
    /// Its name, action, path or query is more than a saved request may hold.
    Limits,
    TooLarge,
    /// Those before it filled the answer.
    TooLargeTogether,
}

/// A request of mine that was made from the same operation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlExisting {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub folder: Option<String>,
    /// The WSDL says something else now than when it was made.
    pub changed: bool,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlOperation {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub unable: Option<ApiWsdlUnable>,
    /// The request to save; none when it cannot be made.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub request: Option<ApiItemDraft>,
    pub existing: Vec<ApiWsdlExisting>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlBinding {
    pub name: String,
    /// `1.1` or `1.2`; none when it is not SOAP.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub soap: Option<String>,
    /// A name for its folder.
    pub folder: String,
    /// The server the WSDL names: shown, never used.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub address: Option<String>,
    pub operations: Vec<ApiWsdlOperation>,
}

#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiWsdlReadOutput {
    /// A file that is not read; there is then nothing else.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub refused: Option<ApiWsdlRefused>,
    pub missing: Vec<ApiWsdlMissing>,
    pub bindings: Vec<ApiWsdlBinding>,
}

/// A file as given.
struct File {
    name: String,
    bytes: Vec<u8>,
}

fn shown(text: &str) -> String {
    let clean = text.chars().map(|c| if c.is_control() { ' ' } else { c });
    clean.take(MAX_SHOWN).collect()
}

/// The last part of a path or an address, without its query.
fn base_name(path: &str) -> &str {
    let path = path.split(['?', '#']).next().unwrap_or_default();
    path.rsplit(['/', '\\']).next().unwrap_or(path)
}

/// `location` beside `from`, without `.` and `..`.
fn beside(from: &str, location: &str) -> String {
    let folder = from.rsplit_once('/').map_or("", |(folder, _)| folder);
    let mut parts: Vec<&str> = Vec::new();
    for part in folder.split('/').chain(location.split(['/', '\\'])) {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            part => parts.push(part),
        }
    }
    parts.join("/")
}

/// The file `location` means in the file `from`: by its path, else the only one of that name. Only
/// those that `fits` count: uploads lose their folder, and two folders may have a `types.xsd`.
fn find_file(
    files: &[(String, Node)],
    from: &str,
    location: &str,
    fits: impl Fn(&Node) -> bool,
) -> Option<usize> {
    let only = |same: &dyn Fn(&str) -> bool| {
        let files = files.iter().enumerate();
        let mut same = files.filter(|(_, (name, root))| same(name) && fits(root));
        let (at, _) = same.next()?;
        same.next().is_none().then_some(at)
    };
    let (path, name) = (beside(from, location), base_name(location));
    only(&|n| beside("", n) == path).or_else(|| only(&|n| !name.is_empty() && base_name(n) == name))
}

fn is_schema(node: &Node) -> bool {
    node.is(XSD, "schema")
}

/// The schemas of a file: itself, or those in its `types`.
fn schemas_in(root: &Node) -> Vec<&Node> {
    if is_schema(root) {
        return vec![root];
    }
    let types = root.all(WSDL, "types");
    types.flat_map(|t| t.all(XSD, "schema")).collect()
}

fn target(node: &Node) -> Rc<str> {
    Rc::from(target_of(node))
}

fn target_of(node: &Node) -> &str {
    node.attr("targetNamespace").unwrap_or_default()
}

/// What the files declare, by qualified name.
struct Files<'a> {
    schemas: Schemas<'a>,
    messages: HashMap<Name, &'a Node>,
    /// The operations of the port types, by the port type's name and their own.
    operations: HashMap<Name, HashMap<&'a str, Vec<&'a Node>>>,
}

impl<'a> Files<'a> {
    fn new(files: &'a [(String, Node)]) -> Result<Files<'a>, ApiWsdlWhy> {
        let mut out = Files {
            schemas: Schemas::new(),
            messages: HashMap::new(),
            operations: HashMap::new(),
        };
        // A schema without a namespace takes that of each schema that includes it.
        let mut wait: Vec<(usize, &Node, Rc<str>)> = Vec::new();
        for (at, (_, root)) in files.iter().enumerate() {
            wait.extend(schemas_in(root).into_iter().map(|s| (at, s, target(s))));
        }
        let mut seen: HashSet<(*const Node, Rc<str>)> = HashSet::new();
        while let Some((at, schema, ns)) = wait.pop() {
            if !seen.insert((std::ptr::from_ref(schema), Rc::clone(&ns))) {
                continue;
            }
            out.schemas.add(schema, &ns);
            for child in &schema.children {
                if !child.is(XSD, "include") && !child.is(XSD, "redefine") {
                    continue;
                }
                out.schemas.spend(child.weight() + files.len());
                if out.schemas.spent() {
                    return Err(ApiWsdlWhy::TooLarge);
                }
                let location = child.attr("schemaLocation").unwrap_or_default();
                let fits = |root: &Node| is_schema(root) && target_of(root).is_empty();
                if let Some(other) = find_file(files, &files[at].0, location, fits) {
                    wait.push((other, &files[other].1, Rc::clone(&ns)));
                }
            }
        }
        for (_, root) in files {
            let ns = target(root);
            for message in root.all(WSDL, "message") {
                let name = message.attr("name").unwrap_or_default().to_owned();
                out.messages
                    .entry((Rc::clone(&ns), name))
                    .or_insert(message);
            }
            for port in root.all(WSDL, "portType") {
                let name = port.attr("name").unwrap_or_default().to_owned();
                let own = out.operations.entry((Rc::clone(&ns), name)).or_default();
                for operation in port.all(WSDL, "operation") {
                    let name = operation.attr("name").unwrap_or_default();
                    own.entry(name).or_default().push(operation);
                }
            }
        }
        match out.schemas.spent() {
            true => Err(ApiWsdlWhy::TooLarge),
            false => Ok(out),
        }
    }
}

/// The files that others name and that are not there.
fn missing(files: &[(String, Node)], schemas: &Schemas<'_>) -> Vec<ApiWsdlMissing> {
    let mut known: HashSet<Rc<str>> = HashSet::new();
    known.extend([XSD, XML, ENCODINGS[0], ENCODINGS[1]].map(Rc::from));
    let all = files.iter().flat_map(|(_, root)| schemas_in(root));
    known.extend(all.map(target));
    let mut out: Vec<ApiWsdlMissing> = Vec::new();
    let mut said = HashSet::new();
    for (at, (file, root)) in files.iter().enumerate() {
        let of_wsdl = root.all(WSDL, "import").map(|i| (i, "location", None));
        let of_schemas = schemas_in(root).into_iter().flat_map(|s| {
            let names = ["import", "include", "redefine"];
            let named = s
                .children
                .iter()
                .filter(move |c| *c.ns == *XSD && names.contains(&c.name.as_str()));
            let own = target(s);
            named.map(move |i| (i, "schemaLocation", Some(Rc::clone(&own))))
        });
        for (import, attribute, own) in of_wsdl.chain(of_schemas) {
            schemas.spend(import.weight() + files.len());
            if schemas.spent() {
                return out;
            }
            let location = import.attr(attribute).map(str::trim);
            let location = location.filter(|l| !l.is_empty());
            let namespace = import.attr("namespace");
            let by_name = |fits: &dyn Fn(&Node) -> bool| {
                location.is_some_and(|l| find_file(files, file, l, fits).is_some())
            };
            // Compared with each file's, or hashed.
            let compared = |ns: &str| schemas.spend(files.len() * ns.len() / 64);
            compared(namespace.unwrap_or_default());
            compared(own.as_deref().unwrap_or_default());
            let mut others = files.iter().enumerate().filter(|(n, _)| *n != at);
            let found = match (namespace, &own) {
                // A file is known by its namespace, whatever it is called: another one of the
                // same name is not what is imported.
                (Some(ns), Some(_)) if import.name == "import" => known.contains(ns),
                (Some(ns), None) => others.any(|(_, (_, root))| target_of(root) == ns),
                (_, None) => by_name(&|_| true),
                (_, Some(own)) => by_name(&|root| {
                    let of = target_of(root);
                    is_schema(root) && (of.is_empty() || (import.name != "import" && *of == **own))
                }),
            };
            let Some(name) = location.or(namespace).filter(|_| !found) else {
                continue;
            };
            if out.len() < MAX_MISSING && said.insert(name.to_owned()) {
                out.push(ApiWsdlMissing {
                    name: shown(name),
                    needed_by: shown(file),
                });
            }
        }
    }
    out
}

/// The binding's SOAP element and version.
fn soap_of(binding: &Node) -> Option<(&Node, &'static str, &'static str)> {
    let one = |ns: &'static str, version| Some((binding.first(ns, "binding")?, ns, version));
    let found = one(SOAP_11, "1.1").or_else(|| one(SOAP_12, "1.2"))?;
    let transport = found.0.attr("transport").unwrap_or_default();
    let http = transport.trim_end_matches('/').to_ascii_lowercase();
    (http.is_empty() || http.ends_with("/http")).then_some(found)
}

/// The path and query of the WSDL's address as a request below `base` has them, and its server.
fn place(location: &str, base: &Url) -> (String, Vec<(String, String)>, Option<String>) {
    let Some(url) = Url::parse(location.trim()).ok().filter(Url::has_host) else {
        return ("/".to_owned(), Vec::new(), None);
    };
    let of_base = base.path().trim_end_matches('/');
    let path = url.path().strip_prefix(of_base);
    let path = path.filter(|p| p.is_empty() || p.starts_with('/'));
    let path = path.unwrap_or(url.path());
    // One a send would refuse is left for the person to write.
    let path = match build::check_path("path", path) {
        Ok(()) => path,
        Err(_) => "/",
    };
    let pairs = url
        .query_pairs()
        .filter(|(name, value)| !name.is_empty() && !name.contains("{{") && !value.contains("{{"));
    let query = pairs
        .map(|(n, v)| (n.into_owned(), v.into_owned()))
        .collect();
    let server = shown(&url.origin().ascii_serialization());
    (path.to_owned(), query, Some(server))
}

/// One operation of a binding.
struct Operation<'a> {
    binding: &'a Node,
    /// `soap:binding`, the namespace of its kind and the version.
    soap: (&'a Node, &'static str, &'static str),
    bound: &'a Node,
    abstracted: &'a Node,
}

impl<'a> Operation<'a> {
    /// The action and the envelope.
    fn message(&self, files: &Files<'a>) -> Result<(String, String), ApiWsdlUnable> {
        let (soap, ns, version) = self.soap;
        let own = self.bound.first(ns, "operation");
        let style = own.and_then(|o| o.attr("style")).or(soap.attr("style"));
        let action = own.and_then(|o| o.attr("soapAction")).unwrap_or_default();
        let bad = |c: char| c.is_control() || c == '"' || c == '\\' || !c.is_ascii();
        if action.contains("{{") || action.contains(bad) || action.len() > 1024 {
            return Err(ApiWsdlUnable::BadName);
        }
        let work = |node: &Node| files.schemas.spend(node.weight());
        work(self.abstracted);
        work(self.bound);
        let input = self.abstracted.first(WSDL, "input");
        let input = input.ok_or(ApiWsdlUnable::NoInput)?;
        // The API's own notifications answer before they are asked.
        let first = self.abstracted.children.iter();
        let mut first = first.filter(|c| c.is(WSDL, "input") || c.is(WSDL, "output"));
        if first.next().is_some_and(|c| c.name == "output") {
            return Err(ApiWsdlUnable::NoInput);
        }
        let bound = self.bound.first(WSDL, "input");
        bound.into_iter().for_each(work);
        let body = bound.and_then(|i| i.first(ns, "body"));
        if body.and_then(|b| b.attr("use")) == Some("encoded") {
            return Err(ApiWsdlUnable::Encoded);
        }
        let message = |name: Name| files.messages.get(&name).copied();
        let sent = input.named("message").and_then(message);
        let sent = sent.ok_or(ApiWsdlUnable::NotFound)?;
        work(sent);

        let mut writer = Writer::new(&files.schemas, self.binding, 2);
        // Each is compared or hashed again for every operation of the message.
        let name_of = |part: &'a Node| {
            let name = part.attr("name").unwrap_or_default();
            files.schemas.spend(name.len() / 64);
            name
        };
        let headers = bound.into_iter().flat_map(|i| i.all(ns, "header"));
        for header in headers {
            if !writer.step() {
                break;
            }
            let part = header.attr("part").unwrap_or_default();
            let of = header.named("message").and_then(message);
            of.into_iter().for_each(work);
            let part = of.and_then(|m| m.all(WSDL, "part").find(|p| name_of(p) == part));
            match part.and_then(|p| p.named("element")) {
                Some(name) if writer.global(&name) => {}
                _ => writer.note("a header of this operation is in none of the files"),
            }
        }
        let header = std::mem::take(&mut writer.out);
        (writer.said_cut, writer.said_short) = (false, false);

        let named = body.and_then(|b| b.attr("parts"));
        let named = named.map(|all| all.split_whitespace().collect::<HashSet<_>>());
        let parts = sent.all(WSDL, "part").filter(|p| {
            let name = name_of(p);
            named.as_ref().is_none_or(|all| all.contains(name))
        });
        if style == Some("rpc") {
            let name = self.bound.attr("name").unwrap_or_default();
            let of = body.and_then(|b| b.attr("namespace")).unwrap_or_default();
            let tag = writer.tag(of, name);
            writer.line(&format!("<{tag}>"));
            writer.level += 1;
            for part in parts {
                if !writer.step() {
                    break;
                }
                let name = part.attr("name").filter(|n| is_name(n));
                let of = part.named("type").ok_or(ApiWsdlUnable::TypePart)?;
                writer.of_type(name.ok_or(ApiWsdlUnable::BadName)?, &of);
            }
            writer.level -= 1;
            writer.line(&format!("</{tag}>"));
        } else {
            for part in parts {
                if !writer.step() {
                    break;
                }
                let name = part.named("element").ok_or(ApiWsdlUnable::TypePart)?;
                if !writer.global(&name) {
                    writer.missing(&name);
                }
            }
        }

        let of = match version {
            "1.1" => "http://schemas.xmlsoap.org/soap/envelope/",
            _ => "http://www.w3.org/2003/05/soap-envelope",
        };
        let mut out = format!("<soap:Envelope xmlns:soap=\"{of}\"");
        for (ns, prefix) in &writer.prefixes {
            let _ = write!(out, "\n    xmlns:{prefix}=\"{}\"", escape(ns));
        }
        out.push_str(">\n");
        if !header.is_empty() {
            let _ = writeln!(out, "  <soap:Header>\n{header}  </soap:Header>");
        }
        let _ = write!(
            out,
            "  <soap:Body>\n{}  </soap:Body>\n</soap:Envelope>",
            writer.out
        );
        files.schemas.spend(out.len() / 64);
        if out.len() > MAX_ENVELOPE {
            return Err(ApiWsdlUnable::TooLarge);
        }
        Ok((action.to_owned(), out))
    }
}

fn digest(parts: &[&str]) -> String {
    let mut sha = Sha256::new();
    for part in parts {
        sha.update((part.len() as u64).to_be_bytes());
        sha.update(part.as_bytes());
    }
    let sum = sha.finalize();
    sum.iter().take(16).fold(String::new(), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

/// The request of an operation: a `POST` with the envelope as its body.
fn request(
    name: &str,
    (path, query, _): &(String, Vec<(String, String)>, Option<String>),
    version: &str,
    (action, envelope): (String, String),
    wsdl: ApiWsdlOrigin,
) -> ApiItemDraft {
    let mut draft = transfer::blank(name);
    draft.method = Some("POST".to_owned());
    draft.path = Some(path.clone());
    let params = query.iter();
    draft.params = params
        .map(|(n, v)| transfer::param(ApiParamIn::Query, n, v.clone()))
        .collect();
    // SOAP 1.1 wants the header even when it says nothing; 1.2 has it in the media type.
    let media = match (version, action.as_str()) {
        ("1.1", _) => {
            let value = format!("\"{action}\"");
            draft.headers = vec![ApiHeaderValue {
                name: "SOAPAction".to_owned(),
                value,
                off: false,
            }];
            "text/xml; charset=utf-8".to_owned()
        }
        (_, "") => "application/soap+xml; charset=utf-8".to_owned(),
        (_, action) => format!("application/soap+xml; charset=utf-8; action=\"{action}\""),
    };
    draft.body = Some(ApiBody {
        text: envelope,
        ..transfer::body(&media)
    });
    draft.wsdl = Some(wsdl);
    draft
}

/// The operations of a WSDL 2.0, which only says that it is one.
fn of_wsdl_2(root: &Node) -> Vec<ApiWsdlBinding> {
    let interfaces = root.all(WSDL_2, "interface");
    interfaces
        .map(|interface| {
            let name = shown(interface.attr("name").unwrap_or_default());
            let operations = interface.all(WSDL_2, "operation");
            ApiWsdlBinding {
                folder: name.clone(),
                name,
                soap: None,
                address: None,
                operations: operations
                    .map(|o| ApiWsdlOperation {
                        name: shown(o.attr("name").unwrap_or_default()),
                        unable: Some(ApiWsdlUnable::Wsdl2),
                        request: None,
                        existing: Vec::new(),
                    })
                    .collect(),
            }
        })
        .collect()
}

/// Reads `given` for an environment at `base`; `mine` are the person's requests.
fn read<'m>(
    mut given: Vec<File>,
    base: &Url,
    mine: impl Iterator<Item = &'m ApiItem>,
) -> ApiWsdlReadOutput {
    let refused = |file: &str, line, why| ApiWsdlReadOutput {
        refused: Some(ApiWsdlRefused {
            file: shown(file),
            line,
            why,
        }),
        ..ApiWsdlReadOutput::default()
    };
    // The same file chosen twice is one.
    let mut seen = HashSet::new();
    given.retain(|f| seen.insert((f.name.clone(), Sha256::digest(&f.bytes))));
    let mut left = MAX_NODES;
    let mut files: Vec<(String, Node)> = Vec::new();
    for File { name, bytes } in given {
        match xml::read(&bytes, &mut left) {
            Err(e) => return refused(&name, e.line, e.why),
            Ok(root)
                if is_schema(&root)
                    || root.is(WSDL, "definitions")
                    || root.is(WSDL_2, "description") =>
            {
                files.push((name, root));
            }
            Ok(_) => return refused(&name, None, ApiWsdlWhy::Neither),
        }
    }
    let first = files.first().map(|(name, _)| name.clone());
    let first = first.unwrap_or_default();
    if files.iter().all(|(_, root)| is_schema(root)) {
        return refused(&first, None, ApiWsdlWhy::NoWsdl);
    }
    let count: usize = files
        .iter()
        .flat_map(|(_, root)| &root.children)
        .filter(|c| c.name == "binding" || c.name == "interface")
        .map(|b| 1 + b.children.len())
        .sum();
    let all = match Files::new(&files) {
        Ok(all) if count <= MAX_OPERATIONS => all,
        _ => return refused(&first, None, ApiWsdlWhy::TooLarge),
    };
    let mut mine_by: HashMap<(&str, &str), Vec<(&ApiItem, &str)>> = HashMap::new();
    for item in mine {
        if let Some(w) = &item.wsdl {
            let key = (w.binding.as_str(), w.operation.as_str());
            mine_by.entry(key).or_default().push((item, &w.digest));
        }
    }

    // The ports of the services: the binding of each, its address and its service.
    let mut ports: Vec<(Name, &str, &str)> = Vec::new();
    for (_, root) in &files {
        for service in root.all(WSDL, "service") {
            for port in service.all(WSDL, "port") {
                let address = [SOAP_11, SOAP_12].iter();
                let address = address.filter_map(|ns| port.first(ns, "address")).next();
                if let (Some(binding), Some(address)) = (port.named("binding"), address) {
                    if ports.len() == MAX_PORTS {
                        return refused(&first, None, ApiWsdlWhy::TooLarge);
                    }
                    let service = service.attr("name").unwrap_or_default();
                    ports.push((
                        binding,
                        address.attr("location").unwrap_or_default(),
                        service,
                    ));
                }
            }
        }
    }
    let mut out = ApiWsdlReadOutput {
        missing: missing(&files, &all.schemas),
        ..ApiWsdlReadOutput::default()
    };
    let mut answer = 0;
    for (_, root) in &files {
        out.bindings.extend(of_wsdl_2(root));
        let ns = target(root);
        for binding in root.all(WSDL, "binding") {
            let name = binding.attr("name").unwrap_or_default();
            let key = (Rc::clone(&ns), name.to_owned());
            let port = ports.iter().find(|(b, _, _)| *b == key);
            let place = place(port.map_or("", |(_, location, _)| location), base);
            let soap = soap_of(binding);
            let id = shown(&format!("{{{ns}}}{name}"));
            // A service with one SOAP binding gives the folder its name, else the binding does.
            let service = port.map(|(_, _, service)| *service);
            let alone = ports.iter().filter(|(_, _, s)| Some(*s) == service).count() == 1;
            let folder = service.filter(|s| alone && !s.trim().is_empty());
            let mut operations = Vec::new();
            for bound in binding.all(WSDL, "operation") {
                let own = bound.attr("name").unwrap_or_default();
                let port_type = binding.named("type").unwrap_or_else(|| key.clone());
                let same = all.operations.get(&port_type).and_then(|o| o.get(own));
                let same = same.map(Vec::as_slice).unwrap_or_default();
                all.schemas.spend(same.iter().map(|o| o.weight()).sum());
                let input = bound.first(WSDL, "input").and_then(|i| i.attr("name"));
                // Two operations of one name are told apart by their input's.
                let by_input = |o: &&&Node| {
                    let of = o.first(WSDL, "input").and_then(|i| i.attr("name"));
                    of.is_some() && of == input
                };
                let abstracted = same.iter().find(by_input).or(same.first()).copied();
                let shown_name = match input {
                    Some(input) if same.len() > 1 => shown(&format!("{own} ({input})")),
                    _ => shown(own),
                };
                let made = match (soap, abstracted) {
                    _ if !is_name(own) => Err(ApiWsdlUnable::BadName),
                    (None, _) => Err(ApiWsdlUnable::NotSoap),
                    (_, None) => Err(ApiWsdlUnable::NotFound),
                    _ if answer > MAX_ANSWER => Err(ApiWsdlUnable::TooLargeTogether),
                    (Some(soap), Some(abstracted)) => Operation {
                        binding,
                        soap,
                        bound,
                        abstracted,
                    }
                    .message(&all),
                };
                // Said of the whole import: which of its operations came before the end is chance.
                if all.schemas.spent() {
                    return refused(&first, None, ApiWsdlWhy::TooLarge);
                }
                let version = soap.map_or("", |(_, _, version)| version);
                let made = made.and_then(|(action, envelope)| {
                    let location = port.map_or("", |(_, location, _)| location);
                    answer += envelope.len() + action.len() + location.len();
                    let digest = digest(&[location, version, &action, &envelope]);
                    let origin = ApiWsdlOrigin {
                        binding: id.clone(),
                        operation: shown_name.clone(),
                        digest,
                    };
                    let made = request(&shown_name, &place, version, (action, envelope), origin);
                    // One that cannot be saved would stop the import half way.
                    let fits = check_draft(&made).map_err(|_| ApiWsdlUnable::Limits);
                    fits.map(|()| made)
                });
                let digest = made.as_ref().ok().and_then(|r| r.wsdl.as_ref());
                let digest = digest.map(|w| w.digest.clone());
                let there = mine_by.get(&(id.as_str(), shown_name.as_str()));
                let existing = there.into_iter().flatten().map(|(item, then)| {
                    let changed = digest.as_deref().is_some_and(|now| now != *then);
                    ApiWsdlExisting {
                        folder: item.parent.clone(),
                        changed,
                    }
                });
                operations.push(ApiWsdlOperation {
                    name: shown_name.clone(),
                    unable: made.as_ref().err().copied(),
                    existing: existing.collect(),
                    request: made.ok(),
                });
            }
            out.bindings.push(ApiWsdlBinding {
                name: shown(name),
                soap: soap.map(|(_, _, version)| version.to_owned()),
                folder: shown(folder.unwrap_or(name))
                    .chars()
                    .take(MAX_NAME)
                    .collect(),
                address: place.2,
                operations,
            });
        }
    }
    out
}

/// Does `work` with the turn in its own hands: a call that is cancelled leaves it running, and the
/// next one waits until it has ended.
async fn in_turn<T: Send + 'static>(
    turn: tokio::sync::SemaphorePermit<'static>,
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    blocking(move || {
        let _turn = turn;
        work()
    })
    .await
}

/// The URL of a typed address, which must be below `base`.
fn below(base: &Url, address: &str) -> Result<Url, ToolError> {
    let bad = |why: &str| ToolError::invalid(TOOL, "address", why);
    let address = address.trim();
    // `//host/path` names a host too.
    let path = if address.contains("://") || address.starts_with("//") {
        build::follow_path(base, base, address)
            .ok_or_else(|| bad("not below the environment's base URL"))?
    } else {
        format!("/{}", address.trim_start_matches('/'))
    };
    let (path, query) = match path.split_once('?') {
        Some((path, query)) => (path, Some(query)),
        None => (path.as_str(), None),
    };
    build::check_path("address", path).map_err(super::send::refused)?;
    if path.contains('{') || query.is_some_and(|q| q.contains("{{")) {
        return Err(bad("variables are not filled in here"));
    }
    let mut url = base.clone();
    url.set_path(&format!("{}{path}", base.path().trim_end_matches('/')));
    url.set_query(query);
    url.set_fragment(None);
    Ok(url)
}

/// `api.wsdl.*`.
pub struct ApiWsdlApi {
    hub: Arc<Hub>,
    uploads: Arc<Uploads>,
}

impl ApiWsdlApi {
    pub fn new(hub: Arc<Hub>, uploads: Arc<Uploads>) -> ApiWsdlApi {
        ApiWsdlApi { hub, uploads }
    }
}

#[rpc::router(namespace = "api.wsdl")]
impl ApiWsdlApi {
    /// Reads a WSDL with its schemas from my uploads, or from an address below the environment's
    /// base URL, and gives the requests to create. Saves nothing and fetches no other file.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write, timeout_default = "2m")]
    async fn read(&self, ctx: Ctx, input: ApiWsdlReadInput) -> ToolResult<ApiWsdlReadOutput> {
        let profile_id = conn(&self.hub, &ctx, &input.conn_id)?
            .value
            .profile_id
            .clone();
        let store = store_of(&self.hub)?;
        let (profile, _, via) = self
            .hub
            .connect_profile_via::<ConnectApiProfile>(&ctx, TOOL, profile_id.clone())
            .await?;
        let mut environments = profile.environments.iter();
        let environment = environments.find(|e| e.id == input.environment);
        let base = environment.and_then(|e| Url::parse(e.base_url.trim()).ok());
        let base = base.ok_or_else(|| {
            let why = "this API has no environment of that name with a base URL";
            ToolError::invalid(TOOL, "environment", why)
        })?;
        let address = input.address.as_deref().map(|a| below(&base, a));
        let address = address.transpose()?;
        let mut notes = vec![("profile", profile_id.clone())];
        if let Some(url) = &address {
            // Before it is asked for: a failure's entry names it too. The query may hold a key.
            notes.push(("environment", input.environment.clone()));
            notes.push(("address", super::send::clip(url.path(), MAX_SHOWN)));
        }
        self.hub.audit_notes().add(&ctx, notes);

        let count = input.upload_ids.len() + usize::from(address.is_some());
        if count == 0 || count > MAX_FILES {
            let why = format!("1 to {MAX_FILES} files");
            return Err(ToolError::invalid(TOOL, "uploadIds", why).into());
        }
        let too_much = || {
            let why = format!("{} MiB of files at most", MAX_BYTES >> 20);
            ToolError::invalid(TOOL, "uploadIds", why)
        };
        let mut ready = Vec::new();
        for id in &input.upload_ids {
            ready.push(self.uploads.ready(&ctx, &input.conn_id, id).await?);
        }
        let given: u64 = ready.iter().map(|f| f.size).sum();
        if given > MAX_BYTES as u64 {
            return Err(too_much().into());
        }
        let turn = READING
            .acquire()
            .await
            .map_err(|e| ToolError::new(ToolErrorKind::Remote, TOOL, e.to_string()))?;
        let mut files = Vec::new();
        if let Some(url) = &address {
            let max = MAX_BYTES.saturating_sub(usize::try_from(given).unwrap_or(MAX_BYTES));
            let client = SpecClient::new(&profile, via)?;
            let answer = client.plain(url, max).await.map_err(ToolError::from)?;
            if answer.status != 200 {
                // A redirect is not followed: it may lead away from the base URL.
                let why = format!("{} answered {}", url.path(), answer.status);
                return Err(ToolError::new(ToolErrorKind::Remote, TOOL, why).into());
            }
            files.push(File {
                name: base_name(url.path()).to_owned(),
                bytes: answer.body,
            });
        }
        let user = ctx.principal().id.clone();
        let out = in_turn(turn, move || {
            for file in ready {
                let bytes = std::fs::read(&file.path).map_err(|e| {
                    let why = format!("{} cannot be read: {e}", file.name);
                    ToolError::new(ToolErrorKind::Remote, TOOL, why)
                })?;
                files.push(File {
                    name: file.name,
                    bytes,
                });
            }
            let mine = store.api_items(&profile_id, &user).map_err(mine_error)?;
            let mine = decode_all(&mine).map_err(mine_error)?;
            let requests = mine.values().filter(|i| i.kind == ApiItemKind::Request);
            Ok(read(files, &base, requests))
        })
        .await?;
        let made = out.bindings.iter().flat_map(|b| &b.operations);
        let made = made.filter(|o| o.request.is_some()).count();
        let mut notes = vec![
            ("files", count.to_string()),
            ("operations", made.to_string()),
        ];
        if let Some(refused) = &out.refused {
            notes.push(("refused", format!("{:?}", refused.why).to_lowercase()));
        }
        self.hub.audit_notes().add(&ctx, notes);
        Ok(out)
    }
}

#[cfg(test)]
mod tests;
