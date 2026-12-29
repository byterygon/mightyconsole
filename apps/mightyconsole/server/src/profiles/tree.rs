//! The connection tree (DOC-29, TSK-211): every SSH host, proxy and connection has exactly one
//! incoming **line** that says where it is reached from and how. The lines form a tree rooted at
//! this server, and the path of a thing is the walk up to it.
//!
//! - **Storage.** A line is a row of the profile shape in its own table (`lines`, `tool` =
//!   `line`), keyed by the thing it goes into (`sshHost/<id>`, `proxy/<id>`, `connection/<id>`),
//!   so a thing cannot have two. Its owner is the thing's. A command's secret variables are
//!   secrets of the owner kind `line` under the same key. The record is a link's
//!   (`{ from, method, settings, confirmed }`, [`super::routes::LinkFields`]) with the thing it
//!   goes into as `to`.
//! - **Reached from nothing** is a stored line with no `from`: the thing cannot be tested or
//!   connected and says so. It is never read as Direct, and neither is a thing above another
//!   whose own line is missing. (A connection with no line of its own still follows its route
//!   until the migration gives every thing a line, TSK-213.)
//! - **Methods** follow the source (DOC-29's table): from this server TCP, a local command or the
//!   system proxy; from a proxy its CONNECT; from an SSH host an SSH channel or an SSH command.
//!   A local command and the system proxy need `profiles.hostAccess` (the caller checks it).
//! - **The path.** No loop; at most [`MAX_HOPS`] net-route hops from this server to the thing
//!   (what a route allowed: a TCP line adds none, and Docker's own login to its host is the
//!   tool's), checked on every change for the thing and everything below it. net-route does not change: the path
//!   becomes the hops a route resolved into ([`Tree::resolve`]), the system proxy only when it is
//!   the whole path.
//! - **Owners** as DOC-23 (ae): a thing and everything above it have one owner.

use std::collections::{BTreeMap, BTreeSet};

use net_route::{Hop, MAX_HOPS, SshCommandHop};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::routes::{
    EnvInput, LinkConfirmation, LinkFields, Method, Node, ProxyFields, Resolution, command_hop,
    command_link, proxy_hop, ssh_command_line, ssh_hop,
};
use super::table::{
    self, LINES, Ownership, PROFILES, PROXIES, SSH_HOSTS, StoredProfile, WriteError,
};
use super::{ProfileError, invalid};
use crate::core::pac;
use crate::core::route::{HopHost, RoutePlan};
use crate::secrets::{Owner as SecretOwner, Secret};

/// The `tool` of a line row.
pub const LINE_TOOL: &str = "line";
/// The most lines a walk up follows before it gives up (a guard against rows written by hand:
/// a path that net-route can take is never near it).
pub const MAX_WALK: usize = 64;

/// A thing a line goes into.
#[derive(
    Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS, JsonSchema,
)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Thing {
    SshHost {
        id: String,
    },
    Proxy {
        id: String,
    },
    /// A profile (the leaves of the tree).
    Connection {
        id: String,
    },
}

impl Thing {
    /// The line's row key (and the id of its secrets' owner).
    pub fn key(&self) -> String {
        match self {
            Thing::SshHost { id } => format!("sshHost/{id}"),
            Thing::Proxy { id } => format!("proxy/{id}"),
            Thing::Connection { id } => format!("connection/{id}"),
        }
    }

    /// What a line out of this thing names as its `from`: an SSH host or a proxy.
    pub fn as_parent(&self) -> Option<Parent> {
        match self {
            Thing::SshHost { id } => Some(Parent::SshHost { id: id.clone() }),
            Thing::Proxy { id } => Some(Parent::Proxy { id: id.clone() }),
            Thing::Connection { .. } => None,
        }
    }

    fn what(&self) -> &'static str {
        match self {
            Thing::SshHost { .. } => "SSH host",
            Thing::Proxy { .. } => "proxy",
            Thing::Connection { .. } => "connection",
        }
    }
}

/// Where a line starts.
#[derive(
    Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, TS, JsonSchema,
)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Parent {
    /// The machine running this server (the root).
    Server,
    SshHost {
        id: String,
    },
    Proxy {
        id: String,
    },
}

impl Parent {
    /// The thing this parent is, unless it is this server.
    pub fn thing(&self) -> Option<Thing> {
        match self {
            Parent::Server => None,
            Parent::SshHost { id } => Some(Thing::SshHost { id: id.clone() }),
            Parent::Proxy { id } => Some(Thing::Proxy { id: id.clone() }),
        }
    }

    fn node(&self) -> Node {
        match self {
            Parent::Server => Node::Server,
            Parent::SshHost { id } => Node::SshHost { id: id.clone() },
            Parent::Proxy { id } => Node::Proxy { id: id.clone() },
        }
    }
}

/// How a line's source reaches the thing (DOC-29's table).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum LineMethod {
    /// From this server: a TCP connection (Direct).
    Tcp,
    /// From this server: a local program whose stdio is the stream (DOC-23 4.4).
    Command,
    /// From this server: the proxy variables of the server's environment (DOC-23 4.6).
    SystemProxy,
    /// From this server: the proxy a PAC file names for the address (DOC-23 4.7).
    Pac,
    /// From a proxy: its CONNECT (HTTP) or CONNECT command (SOCKS5).
    Connect,
    /// From an SSH host: a channel the host opens (DOC-23 4.3).
    SshChannel,
    /// From an SSH host: a command run there, its stdio the stream (DOC-23 4.3b).
    SshCommand,
}

impl LineMethod {
    /// Whether a line out of `from` may use this method.
    pub fn fits(self, from: &Parent) -> bool {
        match from {
            Parent::Server => matches!(
                self,
                LineMethod::Tcp | LineMethod::Command | LineMethod::SystemProxy | LineMethod::Pac
            ),
            Parent::Proxy { .. } => self == LineMethod::Connect,
            Parent::SshHost { .. } => {
                matches!(self, LineMethod::SshChannel | LineMethod::SshCommand)
            }
        }
    }

    /// A line that runs something a person must have read first.
    pub fn needs_confirmation(self) -> bool {
        matches!(self, LineMethod::Command | LineMethod::SshCommand)
    }

    /// A line that runs or reads something on the server's own machine (`profiles.hostAccess`).
    pub fn needs_host_access(self) -> bool {
        matches!(
            self,
            LineMethod::Command | LineMethod::SystemProxy | LineMethod::Pac
        )
    }

    fn link_method(self) -> Method {
        match self {
            LineMethod::Tcp | LineMethod::SystemProxy | LineMethod::Pac => Method::Tcp,
            LineMethod::Command => Method::Command,
            LineMethod::Connect => Method::Connect,
            LineMethod::SshChannel => Method::Ssh,
            LineMethod::SshCommand => Method::SshCommand,
        }
    }
}

/// A PAC file as its line keeps it; the proxies' password is a secret of the line
/// ([`PAC_PASSWORD`]).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PacFields {
    // shortcut: the file is in the line's own row, which every read of the tree loads; give it a
    // table of its own if people keep many large files.
    pub text: String,
    /// Where it was fetched from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// The user its proxies get.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub user: Option<String>,
}

/// The secret field of a line with a PAC file.
pub const PAC_PASSWORD: &str = "pac.password";

/// A PAC file as a save sends it.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PacInput {
    /// The file, up to 1 MiB; `null` keeps the stored one.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub text: Option<String>,
    /// The link it was fetched from, to show; the server does not read it again.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub url: Option<String>,
    /// The user the proxies it names get, with `password`.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub user: Option<String>,
    /// Write-only; `null` keeps the stored one while the file, the link and the user stay.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub password: Option<String>,
}

/// A line's fields.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineFields {
    pub to: Thing,
    /// `None`: reached from nothing.
    #[serde(default)]
    pub from: Option<Parent>,
    pub method: LineMethod,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub args: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub env: Vec<super::routes::EnvVar>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pac: Option<PacFields>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub confirmed: Option<LinkConfirmation>,
}

/// What a line does, as a save sends it.
#[derive(Clone, PartialEq, Eq)]
pub struct LineSpec {
    /// `None`: reached from nothing.
    pub from: Option<Parent>,
    pub method: LineMethod,
    /// `command`: the program, its arguments, variables and working directory.
    pub program: Option<String>,
    pub args: Vec<String>,
    pub env: Vec<EnvInput>,
    pub cwd: Option<String>,
    /// `sshCommand`: the line run on the host.
    pub command: Option<String>,
    /// `pac`: the file and its login.
    pub pac: Option<PacInput>,
}

impl std::fmt::Debug for LineSpec {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("LineSpec")
            .field("from", &self.from)
            .field("method", &self.method)
            .finish_non_exhaustive()
    }
}

impl LineSpec {
    /// This server over TCP: the default of a new thing (today's Direct).
    pub fn direct() -> LineSpec {
        LineSpec {
            from: Some(Parent::Server),
            method: LineMethod::Tcp,
            program: None,
            args: Vec::new(),
            env: Vec::new(),
            cwd: None,
            command: None,
            pac: None,
        }
    }

    /// Reached from nothing.
    pub fn nothing() -> LineSpec {
        LineSpec {
            from: None,
            ..LineSpec::direct()
        }
    }
}

/// `hops.0.<field>` of the route editor's checks as the line's own `line.<field>`.
fn line_error(e: ProfileError) -> ProfileError {
    match e {
        ProfileError::Invalid { field, message } => ProfileError::Invalid {
            field: field.replacen("hops.0.", "line.", 1),
            message,
        },
        other => other,
    }
}

/// A PAC file's fields, checked, and the password given with them.
fn pac_fields(given: Option<&PacInput>) -> Result<(PacFields, Option<String>), ProfileError> {
    let text = given.and_then(|p| p.text.as_deref()).unwrap_or_default();
    if text.trim().is_empty() {
        return Err(invalid("line.pac.text", "a PAC file is needed"));
    }
    if text.len() > pac::MAX_BYTES || text.contains('\0') {
        return Err(invalid(
            "line.pac.text",
            format!(
                "a PAC file is at most {} KiB of text",
                pac::MAX_BYTES / 1024
            ),
        ));
    }
    let filled = |v: Option<&String>| v.filter(|v| !v.is_empty()).cloned();
    let url = filled(given.and_then(|p| p.url.as_ref()));
    if let Some(url) = &url {
        pac::link(url).map_err(|e| invalid("line.pac.url", e))?;
    }
    let user = filled(given.and_then(|p| p.user.as_ref()));
    if let Some(user) = &user
        && (user.len() > 255 || user.contains(':') || user.chars().any(char::is_control))
    {
        return Err(invalid(
            "line.pac.user",
            "a proxy user is up to 255 bytes, without a colon or a control character",
        ));
    }
    let password = filled(given.and_then(|p| p.password.as_ref()));
    if password.is_some() && user.is_none() {
        return Err(invalid("line.pac.user", "a password needs a user"));
    }
    if password.as_ref().is_some_and(|p| p.len() > 255) {
        return Err(invalid(
            "line.pac.password",
            "a proxy password is up to 255 bytes",
        ));
    }
    let text = text.to_owned();
    Ok((PacFields { text, url, user }, password))
}

impl LineFields {
    pub fn of(row: &StoredProfile) -> Result<LineFields, ProfileError> {
        serde_json::from_value(row.fields.clone())
            .map_err(|_| ProfileError::Store(format!("line {} does not read", row.id)))
    }

    /// The line `spec` makes into `to`, checked by itself (the method fits the source, a
    /// command's fields), with the values of its secret variables (`env.<NAME>`).
    pub fn of_spec(
        to: &Thing,
        spec: &LineSpec,
    ) -> Result<(LineFields, Vec<(String, String)>), ProfileError> {
        let mut line = LineFields {
            to: to.clone(),
            from: spec.from.clone(),
            method: spec.method,
            program: None,
            args: Vec::new(),
            env: Vec::new(),
            cwd: None,
            command: None,
            pac: None,
            confirmed: None,
        };
        let Some(from) = &spec.from else {
            line.method = LineMethod::Tcp;
            return Ok((line, Vec::new()));
        };
        if from.thing().as_ref() == Some(to) {
            return Err(invalid("line.from", "a thing is not reached from itself"));
        }
        if !spec.method.fits(from) {
            return Err(invalid(
                "line.method",
                match from {
                    Parent::Server => {
                        "from this server a thing is reached over TCP, by a local command, through \
                         the system proxy or by a PAC file"
                    }
                    Parent::Proxy { .. } => "from a proxy a thing is reached by its CONNECT",
                    Parent::SshHost { .. } => {
                        "from an SSH host a thing is reached over an SSH channel or by an SSH \
                         command"
                    }
                },
            ));
        }
        let mut secrets = Vec::new();
        match spec.method {
            LineMethod::Command => {
                let (link, given) = command_link(
                    0,
                    spec.program.as_deref().unwrap_or(""),
                    &spec.args,
                    &spec.env,
                    spec.cwd.as_ref(),
                )
                .map_err(line_error)?;
                line.program = link.program;
                line.args = link.args;
                line.env = link.env;
                line.cwd = link.cwd;
                secrets = given;
            }
            LineMethod::SshCommand => {
                line.command = Some(
                    ssh_command_line(0, spec.command.as_deref().unwrap_or(""))
                        .map_err(line_error)?,
                );
            }
            LineMethod::Pac => {
                let (fields, password) = pac_fields(spec.pac.as_ref())?;
                line.pac = Some(fields);
                secrets.extend(password.map(|p| (PAC_PASSWORD.to_owned(), p)));
            }
            _ => {}
        }
        Ok((line, secrets))
    }

    /// Whether two lines do the same thing (everything but the confirmation).
    pub fn same_as(&self, other: &LineFields) -> bool {
        LineFields {
            confirmed: None,
            ..self.clone()
        } == LineFields {
            confirmed: None,
            ..other.clone()
        }
    }

    pub fn is_confirmed(&self) -> bool {
        !self.method.needs_confirmation() || self.confirmed.is_some()
    }

    /// The line as a link, for the hop builders routes already have.
    fn as_link(&self) -> LinkFields {
        LinkFields {
            program: self.program.clone(),
            args: self.args.clone(),
            env: self.env.clone(),
            cwd: self.cwd.clone(),
            command: self.command.clone(),
            confirmed: self.confirmed.clone(),
            ..LinkFields::new(
                self.from.as_ref().map_or(Node::Server, Parent::node),
                Node::Target,
                self.method.link_method(),
            )
        }
    }
}

/// Why a thing has no path to this server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PathError {
    /// `thing` (the thing itself or one above it) is reached from nothing, or has no line.
    Unreached(Thing),
    /// The lines above `thing` come back to it.
    Loop(Thing),
    /// More than [`MAX_WALK`] lines up (rows written by hand).
    TooLong,
    /// The line into `thing` names a source that is gone.
    Gone(Thing),
}

/// A saved secret's opener: the secrets of one owner, by field.
pub type Open<'a> = dyn Fn(&SecretOwner) -> Result<BTreeMap<String, Secret>, ProfileError> + 'a;

/// The lines with the things they join, read together for a check or a connection.
pub struct Tree {
    pub lines: BTreeMap<Thing, StoredProfile>,
    pub hosts: BTreeMap<String, StoredProfile>,
    pub proxies: BTreeMap<String, StoredProfile>,
    pub profiles: BTreeMap<String, StoredProfile>,
}

fn by_id(rows: Vec<StoredProfile>) -> BTreeMap<String, StoredProfile> {
    rows.into_iter().map(|r| (r.id.clone(), r)).collect()
}

impl Tree {
    /// From the rows of the four tables; a line that does not read is left out (the thing is
    /// then unreached, never Direct).
    pub fn of(
        lines: Vec<StoredProfile>,
        hosts: Vec<StoredProfile>,
        proxies: Vec<StoredProfile>,
        profiles: Vec<StoredProfile>,
    ) -> Tree {
        Tree {
            lines: lines
                .into_iter()
                .filter_map(|row| LineFields::of(&row).ok().map(|l| (l.to, row)))
                .collect(),
            hosts: by_id(hosts),
            proxies: by_id(proxies),
            profiles: by_id(profiles),
        }
    }

    /// Read in one write transaction (a check that must hold when the write commits).
    pub fn in_write(write: &redb::WriteTransaction) -> Result<Tree, WriteError> {
        Ok(Tree::of(
            table::rows_in(write, LINES)?,
            table::rows_in(write, SSH_HOSTS)?,
            table::rows_in(write, PROXIES)?,
            table::rows_in(write, PROFILES)?,
        ))
    }

    /// The row of a thing, if it exists.
    pub fn row(&self, thing: &Thing) -> Option<&StoredProfile> {
        match thing {
            Thing::SshHost { id } => self.hosts.get(id),
            Thing::Proxy { id } => self.proxies.get(id),
            Thing::Connection { id } => self.profiles.get(id),
        }
    }

    /// A thing's name, for messages.
    pub fn name(&self, thing: &Thing) -> String {
        self.row(thing)
            .map_or_else(|| format!("a {}", thing.what()), |r| r.name.clone())
    }

    /// The line into a thing.
    pub fn line(&self, thing: &Thing) -> Option<LineFields> {
        self.lines.get(thing).and_then(|r| LineFields::of(r).ok())
    }

    /// The things whose line starts at `parent`.
    pub fn children(&self, parent: &Parent) -> Vec<Thing> {
        self.lines
            .iter()
            .filter(|(_, row)| LineFields::of(row).is_ok_and(|l| l.from.as_ref() == Some(parent)))
            .map(|(thing, _)| thing.clone())
            .collect()
    }

    /// Everything below a thing (its children, theirs, …), each once.
    pub fn below(&self, thing: &Thing) -> Vec<Thing> {
        let mut out = Vec::new();
        let mut seen = BTreeSet::from([thing.clone()]);
        let mut stack: Vec<Thing> = thing
            .as_parent()
            .map(|p| self.children(&p))
            .unwrap_or_default();
        while let Some(at) = stack.pop() {
            if !seen.insert(at.clone()) {
                continue;
            }
            if let Some(parent) = at.as_parent() {
                stack.extend(self.children(&parent));
            }
            out.push(at);
        }
        out
    }

    /// The lines from this server to `thing`, root first.
    pub fn path(&self, thing: &Thing) -> Result<Vec<LineFields>, PathError> {
        let mut out = Vec::new();
        let mut seen = BTreeSet::new();
        let mut at = thing.clone();
        loop {
            if !seen.insert(at.clone()) {
                return Err(PathError::Loop(thing.clone()));
            }
            let line = self
                .line(&at)
                .ok_or_else(|| PathError::Unreached(at.clone()))?;
            let Some(from) = line.from.clone() else {
                return Err(PathError::Unreached(at));
            };
            out.push(line);
            if out.len() > MAX_WALK {
                return Err(PathError::TooLong);
            }
            match from.thing() {
                None => break,
                Some(parent) => {
                    if self.row(&parent).is_none() {
                        return Err(PathError::Gone(at));
                    }
                    at = parent;
                }
            }
        }
        out.reverse();
        Ok(out)
    }

    /// The tree with `line` saved (a check before the write).
    pub fn with(&self, row: StoredProfile) -> Result<Tree, ProfileError> {
        let line = LineFields::of(&row)?;
        let mut lines = self.lines.clone();
        lines.insert(line.to, row);
        Ok(Tree {
            lines,
            hosts: self.hosts.clone(),
            proxies: self.proxies.clone(),
            profiles: self.profiles.clone(),
        })
    }

    /// Checks a line of `owner` before it is saved (the tree is read in the write, with the
    /// thing's row in it): the thing and its source exist and have `owner`, and the thing and
    /// everything below it keep a path without a loop, within [`MAX_HOPS`] hops, that net-route can
    /// take. Being reached from nothing higher up does not stop a save.
    pub fn check_line(&self, owner: &Ownership, line: &LineFields) -> Result<(), ProfileError> {
        let thing_row = self
            .row(&line.to)
            .ok_or_else(|| invalid("line.to", format!("no such {}", line.to.what())))?;
        if thing_row.owner != *owner {
            return Err(invalid(
                "line.to",
                "the line has the owner of the thing it goes into",
            ));
        }
        if let Some(from) = &line.from {
            if !line.method.fits(from) {
                return Err(invalid("line.method", "the method does not fit the source"));
            }
            if let Some(parent) = from.thing() {
                let row = self
                    .row(&parent)
                    .ok_or_else(|| invalid("line.from", format!("no such {}", parent.what())))?;
                if row.owner != *owner {
                    return Err(invalid(
                        "line.from",
                        same_owner_message(owner, parent.what()),
                    ));
                }
            }
        }
        let row = StoredProfile {
            fields: serde_json::to_value(line).unwrap_or_default(),
            ..thing_row.clone()
        };
        let after = self.with(row)?;
        let mut affected = vec![line.to.clone()];
        affected.extend(after.below(&line.to));
        for thing in &affected {
            match after.path(thing) {
                Ok(path) => after.check_shape(thing, &path)?,
                Err(PathError::Loop(_)) => {
                    return Err(invalid(
                        "line.from",
                        format!(
                            "{} is below {}: that would make a loop",
                            self.name(
                                line.from
                                    .as_ref()
                                    .and_then(Parent::thing)
                                    .as_ref()
                                    .unwrap_or(&line.to)
                            ),
                            self.name(&line.to)
                        ),
                    ));
                }
                Err(PathError::TooLong) => {
                    return Err(invalid(
                        "line.from",
                        format!(
                            "{} would be more than {MAX_WALK} lines from this server",
                            after.name(thing)
                        ),
                    ));
                }
                Err(PathError::Unreached(_) | PathError::Gone(_)) => {}
            }
        }
        Ok(())
    }

    /// What net-route cannot take: the system proxy or a PAC file followed by anything else (it is read at
    /// each dial and becomes the whole route), except Docker's own SSH login to its host.
    fn check_shape(&self, thing: &Thing, path: &[LineFields]) -> Result<(), ProfileError> {
        let lines = self.hop_lines(thing, path);
        if lines.len() > MAX_HOPS {
            return Err(invalid(
                "line.from",
                format!(
                    "{} would be more than {MAX_HOPS} hops from this server",
                    self.name(thing)
                ),
            ));
        }
        for (method, what) in [
            (LineMethod::SystemProxy, "the system proxy"),
            (LineMethod::Pac, "a PAC file"),
        ] {
            if lines.iter().any(|l| l.method == method) && lines.len() > 1 {
                return Err(invalid(
                    "line.method",
                    format!(
                        "{} would be behind {what} and another line: {what} is only the whole \
                         path of a thing",
                        self.name(thing)
                    ),
                ));
            }
        }
        Ok(())
    }

    /// The lines of a path that become net-route hops: all but a TCP line, and, for a Docker
    /// connection over SSH or a Docker socket on an SSH host, all but its own line (the tool logs
    /// into that host itself; the connect hands it that host's login, never the local socket).
    fn hop_lines<'a>(&self, thing: &Thing, path: &'a [LineFields]) -> Vec<&'a LineFields> {
        let own = path.last();
        let docker_ssh = matches!(thing, Thing::Connection { id } if self
            .profiles
            .get(id)
            .is_some_and(|p| p.tool == "docker" && (super::docker::is_ssh(&p.fields)
                || own.is_some_and(|l| super::docker::socket_on_host(
                    &p.fields, l.from.as_ref(), l.method).is_some()))));
        let end = if docker_ssh {
            path.len().saturating_sub(1)
        } else {
            path.len()
        };
        path[..end]
            .iter()
            .filter(|l| l.method != LineMethod::Tcp)
            .collect()
    }

    /// The path of `thing` resolved into the hops net-route takes, with their secrets (`open`
    /// reads them), named after the thing for messages. `None` is this server over TCP: Direct,
    /// declared. Refused: a thing unreached (also higher up), a command nobody confirmed, a
    /// source of another owner.
    pub fn resolve(
        &self,
        thing: &Thing,
        open: &Open<'_>,
    ) -> Result<Option<Resolution>, ProfileError> {
        let owner = &self
            .row(thing)
            .ok_or_else(|| invalid("line.to", format!("no such {}", thing.what())))?
            .owner;
        let path = self.path(thing).map_err(|e| self.path_error(thing, e))?;
        self.check_shape(thing, &path)?;
        for line in &path {
            if line.to != *thing && self.row(&line.to).is_some_and(|r| r.owner != *owner) {
                return Err(invalid(
                    "line.from",
                    format!(
                        "{} is reached through {}, which has another owner",
                        self.name(thing),
                        self.name(&line.to)
                    ),
                ));
            }
            if !line.is_confirmed() {
                return Err(invalid(
                    "line",
                    format!(
                        "{} is reached by a command nobody confirmed yet: confirm it first",
                        self.name(&line.to)
                    ),
                ));
            }
        }
        let lines = self.hop_lines(thing, &path);
        if lines.is_empty() {
            return Ok(None);
        }
        let name = self.via_name(thing, &path);
        if lines[0].method == LineMethod::SystemProxy {
            return Ok(Some(Resolution {
                id: thing.key(),
                name,
                plan: RoutePlan::System,
            }));
        }
        if let (LineMethod::Pac, Some(file)) = (lines[0].method, &lines[0].pac) {
            let secrets = open(&SecretOwner::line(lines[0].to.key()))?;
            let login = match &file.user {
                None => None,
                Some(user) => Some(net_route::BasicAuth {
                    user: user.clone(),
                    password: secrets
                        .get(PAC_PASSWORD)
                        .and_then(Secret::as_str)
                        .ok_or_else(|| invalid("line.pac.password", "enter the proxy's password"))?
                        .into(),
                }),
            };
            return Ok(Some(Resolution {
                id: thing.key(),
                name,
                plan: RoutePlan::Pac(pac::Pac::new(&file.text, login)),
            }));
        }
        let mut hops = Vec::new();
        let mut hosts = Vec::new();
        for line in lines {
            match (&line.from, line.method) {
                (_, LineMethod::Command) => {
                    let secrets = open(&SecretOwner::line(line.to.key()))?;
                    hops.push(Hop::Command(command_hop(&line.as_link(), &secrets)));
                    hosts.push(None);
                }
                (Some(Parent::Proxy { id }), _) => {
                    let row = self
                        .proxies
                        .get(id)
                        .ok_or_else(|| invalid("line.from", "a proxy of the path is gone"))?;
                    let secrets = open(&SecretOwner::proxy(id))?;
                    hops.push(proxy_hop(&ProxyFields::of(row)?, secrets.get("password")));
                    hosts.push(None);
                }
                (Some(Parent::SshHost { id }), method) => {
                    let row = self
                        .hosts
                        .get(id)
                        .ok_or_else(|| invalid("line.from", "an SSH host of the path is gone"))?;
                    let ssh = ssh_hop(row, &open(&SecretOwner::ssh_host(id))?);
                    hops.push(if method == LineMethod::SshCommand {
                        Hop::SshCommand(SshCommandHop {
                            ssh,
                            command: line.command.clone().unwrap_or_default(),
                        })
                    } else {
                        Hop::Ssh(ssh)
                    });
                    hosts.push(Some(HopHost {
                        id: id.clone(),
                        name: row.name.clone(),
                    }));
                }
                _ => {}
            }
        }
        Ok(Some(Resolution {
            id: thing.key(),
            name: name.clone(),
            plan: RoutePlan::Hops {
                route: net_route::Route::new(name, hops),
                hosts,
            },
        }))
    }

    /// The name a resolved path goes by ("via c"): the thing the target hangs under, or this
    /// server when it hangs under the root.
    fn via_name(&self, thing: &Thing, path: &[LineFields]) -> String {
        let docker_ssh = self.hop_lines(thing, path).len()
            < path.iter().filter(|l| l.method != LineMethod::Tcp).count();
        // Docker over SSH is reached through its host's own path: name what that host hangs
        // under.
        let last = if docker_ssh && path.len() > 1 {
            &path[path.len() - 2]
        } else {
            &path[path.len() - 1]
        };
        match last.from.as_ref().and_then(Parent::thing) {
            Some(parent) => self.name(&parent),
            None => "this server".into(),
        }
    }

    /// A path error as the profile error a test or a connect answers, naming the thing that
    /// breaks it. Never Direct.
    pub fn path_error(&self, thing: &Thing, e: PathError) -> ProfileError {
        let message = match e {
            PathError::Unreached(at) if at == *thing => format!(
                "Reached from nothing: choose where {} is reached from. It never connects \
                 Direct on its own",
                self.name(thing)
            ),
            PathError::Unreached(at) => format!(
                "{} is reached through {}, which is reached from nothing: choose where it is \
                 reached from. Nothing connects Direct on its own",
                self.name(thing),
                self.name(&at)
            ),
            PathError::Loop(_) => format!(
                "the lines above {} come back to it: change one of them",
                self.name(thing)
            ),
            PathError::TooLong => format!(
                "{} is more than {MAX_WALK} lines from this server",
                self.name(thing)
            ),
            PathError::Gone(at) => format!(
                "{} is reached from something that was deleted: choose where it is reached from",
                self.name(&at)
            ),
        };
        invalid("line", message)
    }
}

fn same_owner_message(owner: &Ownership, what: &str) -> String {
    match owner {
        Ownership::Personal { .. } => {
            format!("a personal thing is reached from its owner's own {what}s")
        }
        Ownership::Shared => format!("a shared thing is reached from shared {what}s"),
        Ownership::Workspace { .. } => {
            format!("a workspace's thing is reached from {what}s of the same workspace")
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    fn row(id: &str, tool: &str, owner: &Ownership, fields: Value) -> StoredProfile {
        StoredProfile {
            id: id.into(),
            tool: tool.into(),
            version: 1,
            name: id.into(),
            color: None,
            fields,
            extras: json!({}),
            owner: owner.clone(),
            etag: 1,
            created_at: String::new(),
            updated_at: String::new(),
            created_by: String::new(),
            updated_by: String::new(),
        }
    }

    fn me() -> Ownership {
        Ownership::Personal { user: "u1".into() }
    }

    fn host(id: &str) -> StoredProfile {
        row(
            id,
            "sshHost",
            &me(),
            json!({ "host": format!("{id}.lan"), "port": 22, "username": "ops", "auth": "agent" }),
        )
    }

    fn line(to: Thing, from: Option<Parent>, method: LineMethod) -> LineFields {
        let mut spec = LineSpec::direct();
        spec.from = from;
        spec.method = method;
        if method == LineMethod::SshCommand {
            spec.command = Some("ssh c -W {host}:{port}".into());
        }
        if method == LineMethod::Command {
            spec.program = Some("tsh".into());
            spec.args = vec!["proxy".into(), "{host}:{port}".into()];
        }
        LineFields::of_spec(&to, &spec).unwrap().0
    }

    fn line_row(l: &LineFields) -> StoredProfile {
        row(
            &l.to.key(),
            LINE_TOOL,
            &me(),
            serde_json::to_value(l).unwrap(),
        )
    }

    fn sh(id: &str) -> Thing {
        Thing::SshHost { id: id.into() }
    }

    fn from_sh(id: &str) -> Option<Parent> {
        Some(Parent::SshHost { id: id.into() })
    }

    /// The DOC-29 example: server → b (TCP) → c (SSH command on b) → NATS (SSH channel on c).
    fn example() -> Tree {
        let nats = row(
            "N",
            "nats",
            &me(),
            json!({ "servers": ["nats://10.0.0.5:4222"] }),
        );
        let lines = [
            line(sh("b"), Some(Parent::Server), LineMethod::Tcp),
            line(sh("c"), from_sh("b"), LineMethod::SshCommand),
            line(
                Thing::Connection { id: "N".into() },
                from_sh("c"),
                LineMethod::SshChannel,
            ),
        ];
        Tree::of(
            lines.iter().map(line_row).collect(),
            vec![host("b"), host("c")],
            Vec::new(),
            vec![nats],
        )
    }

    fn no_secrets(_: &SecretOwner) -> Result<BTreeMap<String, Secret>, ProfileError> {
        Ok(BTreeMap::new())
    }

    fn message(e: ProfileError) -> String {
        match e {
            ProfileError::Invalid { message, .. } => message,
            other => format!("{other:?}"),
        }
    }

    #[test]
    fn the_path_is_the_walk_up_to_this_server() {
        let tree = example();
        let nats = Thing::Connection { id: "N".into() };
        let path = tree.path(&nats).unwrap();
        let shape: Vec<(Option<Parent>, Thing)> = path
            .iter()
            .map(|l| (l.from.clone(), l.to.clone()))
            .collect();
        assert_eq!(
            shape,
            vec![
                (Some(Parent::Server), sh("b")),
                (from_sh("b"), sh("c")),
                (from_sh("c"), nats.clone()),
            ]
        );
        assert_eq!(tree.below(&sh("b")).len(), 2);
        assert_eq!(tree.children(&Parent::Server), vec![sh("b")]);
    }

    #[test]
    fn a_path_resolves_into_the_hops_a_route_took() {
        let tree = example();
        let nats = Thing::Connection { id: "N".into() };
        // The command is not confirmed yet: nothing below it connects.
        let e = tree.resolve(&nats, &no_secrets).unwrap_err();
        assert!(message(e).contains("nobody confirmed"));
        let mut lines = tree.lines.clone();
        let c = lines.get_mut(&sh("c")).unwrap();
        c.fields["confirmed"] = json!({ "by": "u1", "at": "t" });
        let tree = Tree { lines, ..tree };
        let resolved = tree.resolve(&nats, &no_secrets).unwrap().unwrap();
        assert_eq!(resolved.name, "c");
        match resolved.plan {
            RoutePlan::Hops { route, hosts } => {
                let kinds: Vec<&str> = route.hops.iter().map(Hop::kind).collect();
                assert_eq!(kinds, vec!["sshCommand", "ssh"]);
                let names: Vec<_> = hosts
                    .iter()
                    .map(|h| h.as_ref().map(|h| h.id.as_str()))
                    .collect();
                assert_eq!(names, vec![Some("b"), Some("c")]);
            }
            RoutePlan::System | RoutePlan::Pac(_) => panic!("not the system proxy"),
        }
        // b itself is this server over TCP: Direct, declared.
        assert!(tree.resolve(&sh("b"), &no_secrets).unwrap().is_none());
    }

    #[test]
    fn reached_from_nothing_is_never_direct() {
        let mut tree = example();
        let b = line(sh("b"), None, LineMethod::Tcp);
        tree.lines.insert(sh("b"), line_row(&b));
        let nats = Thing::Connection { id: "N".into() };
        assert_eq!(tree.path(&sh("b")), Err(PathError::Unreached(sh("b"))));
        assert_eq!(tree.path(&nats), Err(PathError::Unreached(sh("b"))));
        assert!(
            message(tree.resolve(&nats, &no_secrets).unwrap_err()).contains("reached from nothing")
        );
        // A thing above with no line at all is unreached too.
        tree.lines.remove(&sh("b"));
        assert_eq!(tree.path(&nats), Err(PathError::Unreached(sh("b"))));
        assert!(tree.resolve(&sh("b"), &no_secrets).is_err());
    }

    #[test]
    fn a_loop_or_a_ninth_hop_is_refused_for_the_thing_and_everything_below() {
        let tree = example();
        // b under c: c is below b.
        let back = line(sh("b"), from_sh("c"), LineMethod::SshChannel);
        assert!(message(tree.check_line(&me(), &back).unwrap_err()).contains("loop"));
        assert!(
            LineFields::of_spec(
                &sh("b"),
                &LineSpec {
                    from: from_sh("b"),
                    method: LineMethod::SshChannel,
                    ..LineSpec::direct()
                }
            )
            .is_err()
        );
        // h0 over TCP (no hop), then h1..h8 each over an SSH channel of the one before: h8 is 8
        // hops from this server, as an 8-hop route was. A thing below h8 would be 9.
        let mut hosts = Vec::new();
        let mut lines = Vec::new();
        for i in 0..9 {
            let id = format!("h{i}");
            hosts.push(host(&id));
            let from = if i == 0 {
                Some(Parent::Server)
            } else {
                from_sh(&format!("h{}", i - 1))
            };
            let method = if i == 0 {
                LineMethod::Tcp
            } else {
                LineMethod::SshChannel
            };
            lines.push(line_row(&line(sh(&id), from, method)));
        }
        hosts.push(host("x"));
        let tree = Tree::of(lines, hosts, Vec::new(), Vec::new());
        assert_eq!(tree.path(&sh("h8")).unwrap().len(), 9);
        tree.check_shape(&sh("h8"), &tree.path(&sh("h8")).unwrap())
            .unwrap();
        let ninth = line(sh("x"), from_sh("h8"), LineMethod::SshChannel);
        assert!(message(tree.check_line(&me(), &ninth).unwrap_err()).contains("more than 8 hops"));
        // h1 (seven below it) moves under x, reached over TCP: h8 stays at 8 hops.
        let mut tree = tree;
        tree.lines.insert(
            sh("x"),
            line_row(&line(sh("x"), Some(Parent::Server), LineMethod::Tcp)),
        );
        let moved = line(sh("h1"), from_sh("x"), LineMethod::SshChannel);
        tree.check_line(&me(), &moved).unwrap();
        tree.lines.insert(sh("h1"), line_row(&moved));
        // x one hop deeper would put h8 at 9: refused for what is below x.
        tree.hosts.insert("y".into(), host("y"));
        tree.lines.insert(
            sh("y"),
            line_row(&line(sh("y"), Some(Parent::Server), LineMethod::Tcp)),
        );
        let deeper = line(sh("x"), from_sh("y"), LineMethod::SshChannel);
        let e = message(tree.check_line(&me(), &deeper).unwrap_err());
        assert!(e.contains("h8 would be more than 8 hops"), "{e}");
    }

    #[test]
    fn a_line_joins_things_of_one_owner_with_a_method_that_fits() {
        let mut tree = example();
        let mut shared = host("s");
        shared.owner = Ownership::Shared;
        tree.hosts.insert("s".into(), shared);
        let under_shared = line(sh("c"), from_sh("s"), LineMethod::SshChannel);
        assert!(tree.check_line(&me(), &under_shared).is_err());
        for (from, method) in [
            (Parent::Server, LineMethod::Connect),
            (Parent::SshHost { id: "b".into() }, LineMethod::Tcp),
            (Parent::Proxy { id: "p".into() }, LineMethod::SshChannel),
        ] {
            let spec = LineSpec {
                from: Some(from),
                method,
                ..LineSpec::direct()
            };
            assert!(LineFields::of_spec(&sh("c"), &spec).is_err(), "{spec:?}");
        }
        // A command checks its fields the way net-route will run it, and keeps secrets out.
        let spec = LineSpec {
            from: Some(Parent::Server),
            method: LineMethod::Command,
            program: Some("cloudflared".into()),
            env: vec![EnvInput {
                name: "TOKEN".into(),
                secret: true,
                value: Some("s3cret".into()),
            }],
            ..LineSpec::direct()
        };
        let (fields, secrets) = LineFields::of_spec(&sh("c"), &spec).unwrap();
        assert!(!serde_json::to_string(&fields).unwrap().contains("s3cret"));
        assert_eq!(secrets, vec![("env.TOKEN".into(), "s3cret".into())]);
        assert!(!fields.is_confirmed());
        let bad = LineSpec {
            program: Some(String::new()),
            ..spec
        };
        match LineFields::of_spec(&sh("c"), &bad).unwrap_err() {
            ProfileError::Invalid { field, .. } => assert_eq!(field, "line.program"),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn the_system_proxy_is_the_whole_path_or_docker_s_own_login() {
        let mut tree = example();
        let c = line(sh("c"), Some(Parent::Server), LineMethod::SystemProxy);
        // NATS below c would need the system proxy and an SSH hop.
        assert!(message(tree.check_line(&me(), &c).unwrap_err()).contains("system proxy"));
        let docker = row(
            "D",
            "docker",
            &me(),
            json!({ "transport": "ssh", "sshHostId": "c" }),
        );
        tree.profiles.insert("D".into(), docker);
        tree.lines.remove(&Thing::Connection { id: "N".into() });
        let d = Thing::Connection { id: "D".into() };
        tree.lines.insert(
            d.clone(),
            line_row(&line(d.clone(), from_sh("c"), LineMethod::SshChannel)),
        );
        tree.check_line(&me(), &c).unwrap();
        tree.lines.insert(sh("c"), line_row(&c));
        let resolved = tree.resolve(&d, &no_secrets).unwrap().unwrap();
        assert!(matches!(resolved.plan, RoutePlan::System));
    }

    #[test]
    fn a_docker_socket_on_an_ssh_host_takes_the_host_s_path_as_docker_over_ssh_did() {
        let mut tree = example();
        let mut c = tree.line(&sh("c")).unwrap();
        c.confirmed = Some(LinkConfirmation {
            by: "u1".into(),
            at: "t".into(),
        });
        tree.lines.insert(sh("c"), line_row(&c));
        let socket = json!({ "transport": "socket", "socketPath": "/var/run/docker.sock" });
        tree.profiles
            .insert("S".into(), row("S", "docker", &me(), socket.clone()));
        let s = Thing::Connection { id: "S".into() };
        tree.lines.insert(
            s.clone(),
            line_row(&line(s.clone(), from_sh("c"), LineMethod::SshChannel)),
        );
        let resolved = tree.resolve(&s, &no_secrets).unwrap().unwrap();
        assert_eq!(resolved.name, "b");
        match resolved.plan {
            RoutePlan::Hops { route, .. } => {
                let kinds: Vec<&str> = route.hops.iter().map(Hop::kind).collect();
                assert_eq!(kinds, vec!["sshCommand"]);
            }
            RoutePlan::System | RoutePlan::Pac(_) => panic!("not the system proxy"),
        }
        // On a host reached Direct the path is Direct: the connect logs into that host (its
        // record becomes the SSH shape), never the local socket.
        tree.lines.insert(
            s.clone(),
            line_row(&line(s.clone(), from_sh("b"), LineMethod::SshChannel)),
        );
        assert!(tree.resolve(&s, &no_secrets).unwrap().is_none());
        let from = Parent::SshHost { id: "b".into() };
        assert_eq!(
            super::super::docker::socket_on_host(&socket, Some(&from), LineMethod::SshChannel),
            Some("b")
        );
        let login = super::super::docker::as_ssh_login(&socket, "b");
        assert_eq!(login["transport"], "ssh");
        assert_eq!(login["sshHostId"], "b");
        // A local socket keeps its own line: it is not anyone's login.
        assert_eq!(
            super::super::docker::socket_on_host(&socket, Some(&Parent::Server), LineMethod::Tcp),
            None
        );
    }

    #[test]
    fn docker_over_ssh_is_reached_through_its_host_s_own_path() {
        let mut tree = example();
        let docker = row(
            "D",
            "docker",
            &me(),
            json!({ "transport": "ssh", "sshHostId": "c" }),
        );
        tree.profiles.insert("D".into(), docker);
        let d = Thing::Connection { id: "D".into() };
        tree.lines.insert(
            d.clone(),
            line_row(&line(d.clone(), from_sh("c"), LineMethod::SshChannel)),
        );
        let mut c = tree.line(&sh("c")).unwrap();
        c.confirmed = Some(LinkConfirmation {
            by: "u1".into(),
            at: "t".into(),
        });
        tree.lines.insert(sh("c"), line_row(&c));
        let resolved = tree.resolve(&d, &no_secrets).unwrap().unwrap();
        assert_eq!(resolved.name, "b");
        match resolved.plan {
            RoutePlan::Hops { route, .. } => {
                let kinds: Vec<&str> = route.hops.iter().map(Hop::kind).collect();
                // The tool logs into c itself, over the hop that reaches it.
                assert_eq!(kinds, vec!["sshCommand"]);
            }
            RoutePlan::System | RoutePlan::Pac(_) => panic!("not the system proxy"),
        }
    }
}
