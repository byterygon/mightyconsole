//! Imports and exports (DOC-30 §3.13, §3.16). A parser per format reads a file into folders,
//! requests and variables ([`Imported`]); [`apply`] makes them mine: URLs become endpoints,
//! variables go to my settings, and what looks like a secret goes to my secret store. Every
//! request is saved by [`requests::save`], so the limits and checks of a save hold.
//!
//! Nothing a file says is fetched or run: Postman's scripts are kept switched off (DOC-39 §9.4),
//! other scripts, tests and auth helpers are dropped and counted.

pub mod address;
mod bruno;
mod curl;
pub mod export;
mod har;
mod insomnia;
mod native;
mod postman;
pub mod procedures;

use std::collections::{BTreeMap, BTreeSet, HashMap};

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::ApiEnvironmentTarget;
use super::build;
use super::detect::{self, ApiFindingWhy};
use super::mine_secrets::MAX_PER_PERSON;
use super::prefs::{EVERY_ENVIRONMENT, Prefs};
use super::requests::{
    self, ApiAuthChoice, ApiBody, ApiFileRef, ApiFormField, ApiHeaderValue, ApiItem, ApiItemDraft,
    ApiItemKind, ApiParamIn, ApiParamValue, MAX_DEPTH,
};
use super::scripts::{self, ApiScripts};
use super::variables::{MAX_VARIABLES, Own, Values};
use crate::profiles::api_tool::is_variable;
use crate::store::api_mine::{Items, MAX_ITEMS, MAX_ROW, MineError};

pub use super::variables::text;
pub use postman::read as read_postman;

/// One imported file, at most: a call stays under the frame limit.
pub const MAX_FILE: usize = 8 * 1024 * 1024;
const MAX_NAME: usize = 200;
const MAX_SECRET: usize = 64 * 1024;
/// Findings and problems listed in an answer.
const MAX_LISTED: usize = 100;

/// Where a file's variable belongs.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    /// The environment the import goes into.
    Active,
    /// Every environment.
    Every,
    /// The API's environment of this name; left out when it has none.
    Named(String),
}

#[derive(Debug, Clone)]
pub struct Variable {
    pub scope: Scope,
    pub name: String,
    /// Text, or a value with its type.
    pub value: Value,
    pub secret: bool,
    /// Our own export says the value came from an answer or a script.
    pub as_is: bool,
}

/// What was in a file and is not imported.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiImportDropped {
    /// Pre-request scripts.
    pub scripts: u32,
    /// Tests and assertions.
    pub tests: u32,
    /// Auth helpers: set the credential on the Auth tab.
    pub auth: u32,
    /// File parts and bodies: choose the file again before sending.
    pub files: u32,
    /// Entries that are not requests this client sends.
    pub entries: u32,
}

impl ApiImportDropped {
    fn add_scripts(&mut self, scripts: &ApiScripts) {
        self.scripts += u32::from(!scripts.before.trim().is_empty());
        self.tests += u32::from(!scripts.after.trim().is_empty());
    }
}

/// An imported request or folder with scripts, and what they use that is not here (DOC-39 §4.2, §4.3).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiImportScript {
    /// The saved request or folder.
    pub id: String,
    pub name: String,
    /// `pm.vault`, `require('postman-collection')`.
    pub uses: Vec<String>,
}

/// What a parser read.
#[derive(Debug, Default)]
pub struct Imported {
    /// Folders and requests, a folder before what it holds; `id` and `parent` are the file's.
    /// Unless `native`, a request's `path` is its URL as written.
    pub items: Vec<ApiItemDraft>,
    pub variables: Vec<Variable>,
    pub dropped: ApiImportDropped,
    /// Our own format: paths are already ours, and nothing is moved to a secret.
    pub native: bool,
    /// Secret variables the file names without a value.
    pub to_set: Vec<String>,
}

/// A request with nothing in it yet.
pub fn blank(name: &str) -> ApiItemDraft {
    ApiItemDraft {
        id: None,
        kind: ApiItemKind::Request,
        name: name.to_owned(),
        parent: None,
        endpoint: None,
        method: Some("GET".to_owned()),
        path: None,
        params: Vec::new(),
        headers: Vec::new(),
        body: None,
        auth: ApiAuthChoice::Inherit,
        variables: BTreeMap::new(),
        timeout_ms: None,
        settings: None,
        after: None,
        scripts: None,
        notes: None,
        tags: None,
        from_sample: None,
        wsdl: None,
        websocket: None,
        protocol: None,
    }
}

pub fn folder(name: &str) -> ApiItemDraft {
    ApiItemDraft {
        kind: ApiItemKind::Folder,
        method: None,
        ..blank(name)
    }
}

pub fn body(media_type: &str) -> ApiBody {
    ApiBody {
        media_type: media_type.to_owned(),
        text: String::new(),
        form: Vec::new(),
        file: None,
        graphql: None,
    }
}

pub fn field(name: &str, value: String) -> ApiFormField {
    ApiFormField {
        name: name.to_owned(),
        value,
        file: None,
        off: false,
    }
}

pub fn header(name: &str, value: String) -> ApiHeaderValue {
    ApiHeaderValue {
        name: name.to_owned(),
        value,
        off: false,
    }
}

pub fn param(location: ApiParamIn, name: &str, value: String) -> ApiParamValue {
    ApiParamValue {
        location,
        name: name.to_owned(),
        value,
        send_anyway: false,
        off: false,
    }
}

/// A part or body that was a file: the name stays, the bytes were never in the export.
pub fn file_ref(path: &str) -> ApiFileRef {
    ApiFileRef {
        upload_id: None,
        file_name: path.rsplit(['/', '\\']).next().unwrap_or(path).to_owned(),
        size: 0,
    }
}

/// A file field of a form: one part per file the export names (`from`: a path or a list of them).
pub fn file_fields(field: ApiFormField, from: &Value) -> Vec<ApiFormField> {
    let paths = match from {
        Value::Array(many) if !many.is_empty() => many.iter().map(text).collect(),
        Value::Array(_) => vec![String::new()],
        one => vec![text(one)],
    };
    let one = |path: String| ApiFormField {
        value: String::new(),
        file: Some(file_ref(&path)),
        ..field.clone()
    };
    paths.into_iter().map(one).collect()
}

/// The rows of a list.
pub fn rows(value: &Value) -> impl Iterator<Item = &Value> {
    value.as_array().into_iter().flatten()
}

/// Why a file is not read.
fn unreadable(why: impl Into<String>) -> MineError {
    MineError::Invalid {
        field: "file".into(),
        message: why.into(),
    }
}

/// `text` as JSON, else as YAML.
fn structured(text: &str) -> Result<Value, MineError> {
    if let Ok(value) = serde_json::from_str(text) {
        return Ok(value);
    }
    // A request's `y` or `on` is a word, not a boolean.
    super::document::read_yaml(text, true).map_err(|_| unreadable("neither JSON nor YAML"))
}

/// Insomnia writes `{{ _.name }}` where we write `{{name}}`.
fn plain_variables(file: &str) -> String {
    let mut parts = file.split("{{");
    let mut out = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        out.push_str("{{");
        match part.split_once("}}") {
            Some((inner, rest)) => {
                let inner = inner.trim();
                out.push_str(inner.strip_prefix("_.").unwrap_or(inner));
                out.push_str("}}");
                out.push_str(rest);
            }
            None => out.push_str(part),
        }
    }
    out
}

/// A file of any format but Postman's, told apart by what it holds.
pub fn read(file: &str) -> Result<Imported, MineError> {
    let file = file.trim_start_matches('\u{feff}').trim();
    if file.starts_with("curl ") || file.starts_with("curl.exe ") {
        return curl::read(file);
    }
    let value = structured(file)?;
    if value["format"] == native::FORMAT {
        return native::read(value);
    }
    if value["log"]["entries"].is_array() {
        return Ok(har::read(&value));
    }
    let v5 = value["type"].as_str().unwrap_or_default();
    if value["__export_format"].is_number() || v5.contains(".insomnia.rest/") {
        return insomnia::read(&structured(&plain_variables(file))?);
    }
    if value["items"].is_array() && value["version"] == "1" {
        return Ok(bruno::read(&value));
    }
    if value["info"].is_object() && value["item"].is_array() {
        return Err(unreadable("a Postman collection: import it as Postman"));
    }
    Err(unreadable(
        "not a file this imports: a Mightyconsole, Insomnia, Bruno or HAR export, or a cURL \
         command",
    ))
}

/// A value the secret detector found, and where it went.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiImportFinding {
    /// The saved request or folder.
    pub id: String,
    pub name: String,
    pub place: String,
    pub why: ApiFindingWhy,
    /// The secret variable it was moved to; none when it stays as typed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub variable: Option<String>,
}

/// What an import did.
#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiImportOutput {
    pub requests: u32,
    pub folders: u32,
    /// Requests whose endpoint the spec has.
    pub matched: u32,
    /// Requests kept as not in the spec.
    pub not_in_spec: u32,
    /// The environment the variables and secrets went into.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub environment: Option<String>,
    pub variables: u32,
    pub secret_variables: u32,
    /// Variables I had already: mine stay.
    pub kept_mine: u32,
    /// Variables left out: a name or value we do not keep, or no such environment.
    pub variables_left_out: u32,
    pub findings: Vec<ApiImportFinding>,
    pub dropped: ApiImportDropped,
    /// Requests and folders that came with scripts, kept switched off.
    pub scripts: Vec<ApiImportScript>,
    /// Requests not imported.
    pub skipped: u32,
    pub problems: Vec<String>,
    /// Secret variables the file names without a value: set them yourself.
    pub secrets_to_set: Vec<String>,
}

/// The API and the person an import goes into, as they are now.
pub struct Destination<'a> {
    pub environments: Vec<ApiEnvironmentTarget>,
    /// The shared variables of `environment`: the API's, its own and its bases'.
    pub shared: Values,
    /// The environment variables and secrets go into: asked for, else my active one.
    pub environment: Option<String>,
    pub spec: Option<&'a Value>,
    pub prefs: &'a Prefs,
    /// The fields of my secrets already set.
    pub secrets: BTreeSet<String>,
}

/// What [`apply`] leaves for the settings and the secret store.
#[derive(Debug, Default)]
pub struct Applied {
    pub output: ApiImportOutput,
    /// By environment id or `*`.
    pub variables: BTreeMap<String, Own>,
    /// `(field, value)` of my secrets.
    pub secrets: Vec<(String, String)>,
}

/// The variables of one import: what goes where, and the names taken.
struct Keep<'a> {
    to: &'a Destination<'a>,
    out: Applied,
}

fn secret_field(environment: &str, name: &str) -> String {
    format!("environments.{environment}.variables.{name}")
}

impl Keep<'_> {
    fn has_secret(&self, field: &str) -> bool {
        self.to.secrets.contains(field) || self.out.secrets.iter().any(|(f, _)| f == field)
    }

    /// Whether `name` means something already in the environment secrets go into.
    fn taken(&self, name: &str) -> bool {
        let env = self.to.environment.as_deref().unwrap_or_default();
        self.has_secret(&secret_field(env, name))
            || [env, EVERY_ENVIRONMENT].iter().any(|at| {
                let mine = self.to.prefs.variables.get(*at);
                let new = self.out.variables.get(*at);
                mine.is_some_and(|v| v.contains_key(name))
                    || new.is_some_and(|v| v.values.contains_key(name))
            })
            || self.to.shared.contains_key(name)
    }

    fn environment(&self) -> Result<String, MineError> {
        self.to
            .environment
            .clone()
            .ok_or_else(|| MineError::Invalid {
                field: "into".into(),
                message: "choose an environment: secrets are kept per environment".into(),
            })
    }

    /// One of the file's variables: mine stay as they are.
    fn variable(&mut self, v: Variable) -> Result<(), MineError> {
        let written = text(&v.value);
        if written.is_empty() {
            return Ok(());
        }
        let at = match &v.scope {
            Scope::Every => Some(EVERY_ENVIRONMENT.to_owned()),
            Scope::Active => self.to.environment.clone(),
            Scope::Named(name) => self
                .to
                .environments
                .iter()
                .find(|e| e.name.eq_ignore_ascii_case(name) || e.id == *name)
                .map(|e| e.id.clone()),
        };
        let fits = is_variable(&v.name) && written.len() <= MAX_SECRET;
        let Some(at) = at.filter(|_| fits) else {
            self.out.output.variables_left_out += 1;
            return Ok(());
        };
        if v.secret || detect::why(&written).is_some() {
            // Secrets are kept per environment: one for every environment goes to the active one.
            let env = match at.as_str() {
                EVERY_ENVIRONMENT => self.environment()?,
                _ => at,
            };
            let field = secret_field(&env, &v.name);
            if self.has_secret(&field) {
                self.out.output.kept_mine += 1;
            } else {
                self.out.secrets.push((field, written));
                self.out.output.secret_variables += 1;
            }
            return Ok(());
        }
        let mine = self.to.prefs.variables.get(&at);
        let new = self.out.variables.get(&at);
        let count = mine.map_or(0, BTreeMap::len) + new.map_or(0, |n| n.values.len());
        if mine.is_some_and(|m| m.contains_key(&v.name)) {
            self.out.output.kept_mine += 1;
        } else if new.is_some_and(|m| m.values.contains_key(&v.name)) {
            // Said twice in the file: the first one counts.
        } else if count >= MAX_VARIABLES {
            self.out.output.variables_left_out += 1;
        } else {
            let vars = self.out.variables.entry(at).or_default();
            if v.as_is {
                vars.as_is.insert(v.name.clone());
            }
            vars.values.insert(v.name, v.value);
            self.out.output.variables += 1;
        }
        Ok(())
    }

    /// A variable name made of `from` that nothing of mine or the environment has.
    fn free(&self, from: &str) -> String {
        let mut base: String = from
            .chars()
            .map(|c| match c {
                c if c.is_ascii_alphanumeric() || "_.-".contains(c) => c,
                _ => '_',
            })
            .take(60)
            .collect();
        if !is_variable(&base) {
            base = "secret".to_owned();
        }
        let mut name = base.clone();
        let mut n = 1;
        while self.taken(&name) {
            n += 1;
            name = format!("{base}{n}");
        }
        name
    }

    /// Moves what the detector found in `item` to secret variables, where a whole value can be
    /// one; what stays is only listed. `moved` gives one value one name.
    fn move_secrets(
        &mut self,
        item: &mut ApiItem,
        moved: &mut HashMap<String, String>,
    ) -> Result<(), MineError> {
        for found in detect::scan(item) {
            let variable = self.move_one(item, &found.place, moved)?;
            self.found(item, found, variable);
        }
        Ok(())
    }

    fn move_one(
        &mut self,
        item: &mut ApiItem,
        place: &str,
        moved: &mut HashMap<String, String>,
    ) -> Result<Option<String>, MineError> {
        let (kind, at) = place.rsplit_once('.').unwrap_or_default();
        let n = at.parse::<usize>().unwrap_or(usize::MAX);
        let target = match kind {
            "params" => item.params.get_mut(n).map(|p| (&p.name, &mut p.value)),
            "headers" => item.headers.get_mut(n).map(|h| (&h.name, &mut h.value)),
            "body.form" => item
                .body
                .as_mut()
                .and_then(|b| b.form.get_mut(n))
                .map(|f| (&f.name, &mut f.value)),
            _ => None,
        };
        let Some((name, value)) = target else {
            return Ok(None);
        };
        // `Bearer x`: the scheme's word stays, the secret behind it moves.
        let split = value
            .split_once(' ')
            .filter(|(word, _)| {
                ["bearer", "basic", "token"]
                    .iter()
                    .any(|w| word.eq_ignore_ascii_case(w))
            })
            .map_or(0, |(word, _)| word.len() + 1);
        let secret = value[split..].to_owned();
        if secret.is_empty() || secret.contains("{{") || secret.len() > MAX_SECRET {
            return Ok(None);
        }
        let variable = match moved.get(&secret) {
            Some(variable) => variable.clone(),
            None => {
                let env = self.environment()?;
                let variable = self.free(name);
                let field = secret_field(&env, &variable);
                self.out.secrets.push((field, secret.clone()));
                self.out.output.secret_variables += 1;
                moved.insert(secret, variable.clone());
                variable
            }
        };
        value.replace_range(split.., &format!("{{{{{variable}}}}}"));
        Ok(Some(variable))
    }

    fn found(&mut self, item: &ApiItem, found: detect::ApiFinding, variable: Option<String>) {
        if self.out.output.findings.len() < MAX_LISTED {
            self.out.output.findings.push(ApiImportFinding {
                id: item.id.clone(),
                name: item.name.clone(),
                place: found.place,
                why: found.why,
                variable,
            });
        }
    }

    fn skip(&mut self, why: String) {
        self.out.output.skipped += 1;
        if self.out.output.problems.len() < MAX_LISTED {
            self.out.output.problems.push(why);
        }
    }
}

/// A name a save takes: no control characters, 1 to 200 characters.
fn clean_name(name: &str, fallback: &str) -> String {
    let name: String = name
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .take(MAX_NAME)
        .collect();
    match name.trim() {
        "" => fallback.to_owned(),
        name => name.to_owned(),
    }
}

/// Headers a send would refuse are left out, and a body's `Content-Type` becomes its media type.
fn tidy(draft: &mut ApiItemDraft) {
    draft.headers.retain(|h| {
        build::check_header_name("header", &h.name).is_ok()
            && build::check_value("header", &h.value).is_ok()
    });
    let Some(body) = &mut draft.body else { return };
    let content_type = |name: &str| name.eq_ignore_ascii_case("content-type");
    if let Some(h) = draft
        .headers
        .iter()
        .find(|h| !h.off && content_type(&h.name))
    {
        body.media_type.clone_from(&h.value);
    }
    draft.headers.retain(|h| h.off || !content_type(&h.name));
    if body.media_type.trim().is_empty() {
        let json = body.text.trim_start().starts_with(['{', '[']);
        body.media_type = if json {
            "application/json"
        } else {
            "text/plain"
        }
        .to_owned();
    }
}

/// Adds `read` to my requests (`items`) of an API: new ids, names unique where they land, folders
/// at most [`MAX_DEPTH`] deep (a deeper one becomes part of the names in it).
pub fn apply(
    items: &mut Items,
    read: Imported,
    to: &Destination<'_>,
    now: u64,
) -> Result<Applied, MineError> {
    // Said before the work: the store would refuse the whole of it after.
    if items.len() + read.items.len() > MAX_ITEMS {
        return Err(MineError::Full(format!(
            "this file holds {} requests and folders and you may keep {MAX_ITEMS} of this API: \
             nothing was imported",
            read.items.len()
        )));
    }
    let mut keep = Keep {
        to,
        out: Applied::default(),
    };
    // As Postman has it: an environment's value before the collection's, then a global one.
    let mut variables = read.variables;
    variables.sort_by_key(|v| v.scope == Scope::Every);
    for v in variables {
        keep.variable(v)?;
    }
    let bases = bases(&to.environments, to.environment.as_deref());
    let mut names: BTreeSet<(Option<String>, String)> = requests::decode_all(items)?
        .into_values()
        .map(|i| (i.parent, i.name))
        .collect();
    // The file's order holds in the folders it brings, and at the top when I keep nothing there.
    let by_name_at_top = names.iter().any(|(parent, _)| parent.is_none());
    let mut place = 0;
    // The file's folder ids: where their content goes, its name prefix and depth.
    let mut folders: HashMap<String, (Option<String>, String, usize)> = HashMap::new();
    let mut moved = HashMap::new();
    let mut dropped = read.dropped;
    // The folders made here, all a save needs to check a parent: not every row of mine.
    let mut tree = Items::new();
    for mut draft in read.items {
        let theirs = draft.id.take();
        let (parent, prefix, depth) = draft
            .parent
            .take()
            .and_then(|p| folders.get(&p).cloned())
            .unwrap_or_default();
        let is_folder = draft.kind == ApiItemKind::Folder;
        let kind = if is_folder { "Folder" } else { "Request" };
        if is_folder && depth >= MAX_DEPTH {
            // Its requests keep its name, but nothing here would run its scripts for them.
            if let Some(scripts) = &draft.scripts {
                dropped.add_scripts(scripts);
            }
            if let Some(theirs) = theirs {
                let own = clean_name(&format!("{prefix}{}", draft.name), kind);
                folders.insert(theirs, (parent, format!("{own} / "), depth));
            }
            continue;
        }
        draft.parent.clone_from(&parent);
        // Whatever the file says: code from outside runs once the person turned it on (DOC-39 §1).
        draft.scripts = draft.scripts.map(ApiScripts::switched_off);
        if !is_folder {
            draft.method = draft.method.map(|m| m.to_ascii_uppercase());
            if !read.native {
                address::resolve(&mut draft, &bases, to.spec);
            }
        }
        tidy(&mut draft);
        draft.variables.retain(|name, _| is_variable(name));
        let mut given = draft.name.as_str();
        // Postman names a request after its URL when nobody names it.
        if given.contains("://") {
            given = given.split('?').next().unwrap_or_default();
        }
        let fallback = match (&draft.method, &draft.path) {
            (Some(method), Some(path)) => format!("{method} {path}"),
            _ => kind.to_owned(),
        };
        let own = match given.trim() {
            "" => clean_name(&format!("{prefix}{fallback}"), kind),
            given => clean_name(&format!("{prefix}{given}"), kind),
        };
        let mut name = own.clone();
        let mut n = 1;
        while names.contains(&(parent.clone(), name.clone())) {
            n += 1;
            let tag = format!(" ({n})");
            name = own.chars().take(MAX_NAME - tag.len()).collect::<String>() + &tag;
        }
        draft.name.clone_from(&name);
        let mut saved = match requests::save(&mut tree, draft, None, now, to.spec) {
            Ok(saved) => saved,
            Err(MineError::Invalid { field, message }) => {
                keep.skip(format!("{name}: {field}: {message}"));
                continue;
            }
            Err(e) => return Err(e),
        };
        if !is_folder {
            tree.remove(&saved.id);
        }
        // Said before anything moves out of it: a row over the limit would refuse the import.
        if requests::encode(&saved)?.len() > MAX_ROW {
            keep.skip(format!("{name}: larger than 1 MiB"));
            continue;
        }
        if read.native {
            for found in detect::scan(&saved) {
                keep.found(&saved, found, None);
            }
        } else {
            keep.move_secrets(&mut saved, &mut moved)?;
        }
        if parent.is_some() || !by_name_at_top {
            saved.position = Some(place);
            place += 1;
        }
        if let Some(scripts) = saved.scripts.as_ref().filter(|s| !s.is_empty()) {
            let mut uses = scripts::unsupported(&scripts.before);
            uses.extend(scripts::unsupported(&scripts.after));
            keep.out.output.scripts.push(ApiImportScript {
                id: saved.id.clone(),
                name: saved.name.clone(),
                uses: uses.into_iter().collect(),
            });
        }
        items.insert(saved.id.clone(), requests::encode(&saved)?);
        names.insert((parent, name));
        if is_folder {
            keep.out.output.folders += 1;
            if let Some(theirs) = theirs {
                folders.insert(theirs, (Some(saved.id), String::new(), depth + 1));
            }
        } else {
            keep.out.output.requests += 1;
            let known = to.spec.is_some_and(|spec| {
                saved
                    .endpoint
                    .as_ref()
                    .is_some_and(|key| super::document::operations(spec).any(|o| o.key == *key))
            });
            if known {
                keep.out.output.matched += 1;
            } else {
                keep.out.output.not_in_spec += 1;
            }
        }
    }
    let new = keep.out.secrets.len();
    if new > 0 && to.secrets.len() + new > MAX_PER_PERSON {
        return Err(MineError::Full(format!(
            "this import holds {new} secrets and you may keep {MAX_PER_PERSON} for this API: \
             nothing was imported"
        )));
    }
    let mut out = keep.out;
    out.output.environment.clone_from(&to.environment);
    out.output.dropped = dropped;
    out.output.secrets_to_set = read.to_set;
    Ok(out)
}

/// Environments with `active` first: where a URL without a variable most likely points.
fn bases(environments: &[ApiEnvironmentTarget], active: Option<&str>) -> Vec<String> {
    let mut sorted: Vec<&ApiEnvironmentTarget> = environments.iter().collect();
    sorted.sort_by_key(|e| Some(e.id.as_str()) != active);
    sorted.iter().map(|e| e.base_url.clone()).collect()
}

/// The request of a pasted cURL command, resolved against the API.
pub fn pasted(
    command: &str,
    environments: Vec<ApiEnvironmentTarget>,
    active: Option<String>,
    spec: Option<&Value>,
) -> Result<ApiItemDraft, MineError> {
    let (mut draft, _) = curl::parse(command)?;
    address::resolve(&mut draft, &bases(&environments, active.as_deref()), spec);
    tidy(&mut draft);
    let method = draft.method.clone().unwrap_or_default();
    let path = draft.path.clone().unwrap_or_default();
    draft.name = clean_name(&format!("{method} {path}"), "Request");
    Ok(draft)
}

/// A cURL command pasted into the URL field (DOC-30 §3.16): resolved against the API, not saved.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiCurlInput {
    pub conn_id: String,
    pub command: String,
}

#[cfg(test)]
mod tests;
