//! The variables of a send (DOC-30 §3.7, DOC-40 §4): where a `{{name}}` is looked up and in what
//! order, values with a type, values that name others, and questions asked at send.
//!
//! What is filled in further (DOC-40 §1, question 9):
//!
//! - A value a person typed may name others, up to ten deep; a circle is refused.
//! - A value from outside (an answer, a script, a data file, the answer to a question) and a
//!   secret are text: a `{{…}}` in one stays as it is.
//! - A value the API's editors share may not reach a secret variable of the person's, not even
//!   through one of the person's own variables: the send is refused.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use schemars::JsonSchema;
use serde::Deserialize;
use serde_json::Value;
use ts_rs::TS;

use super::ApiEnvironmentTarget;
use super::build::Refused;
use super::dynamic;
use crate::profiles::api_tool::is_variable;

/// Variables of one place, by name: a string is text, any other value keeps its type.
pub type Values = BTreeMap<String, Value>;

/// How the name of a value kept in a vault begins (DOC-40 §5).
pub const VAULT: &str = "vault:";

/// Why `name` is refused as a reference to a vault.
pub fn not_a_reference(name: &str) -> String {
    format!(
        "{name} is not a reference to a vault: vault:<name>/<path>#<key>, with the path of a \
         key-value secret"
    )
}

/// Variables of one place at most, and the longest value (DOC-40 §8).
pub const MAX_VARIABLES: usize = 200;
pub const MAX_VARIABLE_BYTES: usize = 64 * 1024;
/// How many values may name each other in a row.
const MAX_NAMED: usize = 10;
/// A name with a path into a JSON value, at most.
const MAX_EXPRESSION: usize = 256;
/// A question, at most, in characters; and the questions of one send or run.
const MAX_QUESTION: usize = 200;
const MAX_ANSWERS: usize = 100;
/// What one send may fill in, in bytes; each name costs [`NAME_COST`] too, so that short values
/// naming each other do not run on.
const MAX_FILLED: usize = 16 * 1024 * 1024;
const NAME_COST: usize = 64;

/// A value as it stands in a request: text as it is, nothing for null, anything else as compact
/// JSON.
pub fn text(value: &Value) -> String {
    match value {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// The rules of the variables of one place.
pub fn check(values: &Values) -> Result<(), String> {
    let bad = |(name, value): (&String, &Value)| {
        !is_variable(name) || text(value).len() > MAX_VARIABLE_BYTES
    };
    if values.len() > MAX_VARIABLES || values.iter().any(bad) {
        return Err(format!(
            "at most {MAX_VARIABLES}; a name is a letter or _ and up to 63 letters, digits, _ . -; \
             a value at most 64 KiB"
        ));
    }
    Ok(())
}

/// My variables of one place, with the names whose value came from outside.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Own {
    pub values: Values,
    pub as_is: BTreeSet<String>,
}

impl Own {
    /// A value from outside.
    pub fn put(&mut self, name: &str, value: Value) {
        self.as_is.insert(name.to_owned());
        self.values.insert(name.to_owned(), value);
    }

    /// Adds what `below` has and this has not.
    pub fn under(&mut self, below: Own) {
        for (name, value) in below.values {
            if !self.values.contains_key(&name) {
                if below.as_is.contains(&name) {
                    self.as_is.insert(name.clone());
                }
                self.values.insert(name, value);
            }
        }
    }

    pub fn remove(&mut self, name: &str) {
        self.as_is.remove(name);
        self.values.remove(name);
    }
}

/// My variables as a send, its scripts and the run it is of hand them on.
#[derive(Debug, Clone, Default)]
pub struct MyVariables {
    /// Secret, for the environment.
    pub secret: BTreeMap<String, String>,
    /// For the environment.
    pub environment: Own,
    /// For every environment of the API.
    pub every: Own,
    /// For all my APIs.
    pub all_apis: Own,
}

/// The answer to a question of a send (DOC-40 §4.5); never kept.
#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiAnswer {
    /// Empty: sent as empty text.
    pub value: String,
    /// Masked in the timeline and the history.
    pub hide: bool,
}

impl std::fmt::Debug for ApiAnswer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("ApiAnswer")
    }
}

/// The answers of a send, by question.
pub type Answers = BTreeMap<String, ApiAnswer>;

/// Whether the answer is masked: the person hides it, or the question is of a secret.
fn is_hidden(question: &str, answer: &ApiAnswer) -> bool {
    answer.hide || super::detect::is_secret_name(question)
}

/// The answers that are masked.
pub fn hidden(answers: &Answers) -> impl Iterator<Item = String> + '_ {
    let hidden = answers.iter().filter(|(q, a)| is_hidden(q, a));
    hidden.map(|(_, a)| a.value.clone())
}

pub fn check_answers(answers: &Answers) -> Result<(), Refused> {
    let fits = |a: &ApiAnswer| a.value.len() <= MAX_VARIABLE_BYTES;
    if answers.len() > MAX_ANSWERS || !answers.values().all(fits) {
        return Err(Refused {
            field: "answers".into(),
            message: format!("at most {MAX_ANSWERS} answers, each at most 64 KiB"),
            names: Vec::new(),
        });
    }
    Ok(())
}

/// Refuses what still asks the questions `open`.
pub fn none_open(open: &[String]) -> Result<(), Refused> {
    match open {
        [] => Ok(()),
        open => Err(Refused {
            field: "answers".into(),
            message: format!("not answered: {}", open.join(", ")),
            names: open.to_vec(),
        }),
    }
}

/// Where a variable's value comes from, for what may be done with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// My secret variables: masked wherever they appear in the timeline.
    Secret,
    /// Mine, a folder's or the request's.
    Plain,
    /// The API's editors wrote it.
    Shared,
    /// From outside: a script's own values, the row of a data file.
    Given,
}

/// What is looked up besides my own variables (DOC-40 §4.1, §4.2).
#[derive(Debug, Clone, Default)]
pub struct Around {
    /// Mine for the environments this one builds on, the nearest first.
    pub inherited: Own,
    /// The request's own over its folders'.
    pub folders: Values,
    /// The environment's shared ones over those of the environments it builds on.
    pub shared: Values,
    /// The API's, for every environment.
    pub api: Values,
}

/// An environment may build on three others: chains are four long.
pub const MAX_CHAIN: usize = 4;

/// The environment `id`, then those it builds on.
pub fn chain<'a>(all: &'a [ApiEnvironmentTarget], id: &str) -> Vec<&'a ApiEnvironmentTarget> {
    let mut out: Vec<&ApiEnvironmentTarget> = Vec::new();
    let mut next = Some(id);
    while let Some(env) = next.and_then(|id| all.iter().find(|e| e.id == id))
        && out.len() < MAX_CHAIN
        && !out.iter().any(|e| e.id == env.id)
    {
        out.push(env);
        next = env.base.as_deref();
    }
    out
}

/// The shared variables of the environment `id` over those of the ones it builds on.
pub fn shared(all: &[ApiEnvironmentTarget], id: &str) -> Values {
    let mut out = Values::new();
    for env in chain(all, id).into_iter().rev() {
        out.extend(env.variables.clone());
    }
    out
}

/// Every variable of a send, in the order of DOC-40 §4.1. `given`: the values the scripts set for
/// this send, and the row of a run's data file.
pub fn ordered(given: Values, mine: &MyVariables, around: &Around) -> Variables {
    let of = |values: Values| Own {
        values,
        as_is: BTreeSet::new(),
    };
    let secret = mine.secret.iter();
    let secret = secret.map(|(k, v)| (k.clone(), Value::String(v.clone())));
    Variables::new([
        (Source::Given, of(given)),
        (Source::Secret, of(secret.collect())),
        (Source::Plain, mine.environment.clone()),
        (Source::Plain, around.inherited.clone()),
        (Source::Plain, mine.every.clone()),
        (Source::Plain, of(around.folders.clone())),
        (Source::Shared, of(around.shared.clone())),
        (Source::Shared, of(around.api.clone())),
        (Source::Plain, mine.all_apis.clone()),
    ])
}

struct Layer {
    source: Source,
    own: Own,
}

/// The variables of a send in the order they are looked up (DOC-40 §4.1).
#[derive(Default)]
pub struct Variables {
    layers: Arc<Vec<Layer>>,
    answers: Arc<Answers>,
    /// What was read from the vaults, by reference.
    vaults: Arc<BTreeMap<String, String>>,
    /// References that were not read, and whether a value the API's editors share names them.
    pub wanted: BTreeMap<String, bool>,
    /// Secret values used, masked in the timeline.
    pub secrets_used: Vec<String>,
    /// The dynamic values made for this send, `($uuid, value)`, shown in the timeline.
    pub dynamic: Vec<(String, String)>,
    /// Names found nowhere: the send is refused and lists them.
    pub missing: Vec<String>,
    /// Questions without an answer: the send is refused and lists them.
    pub asks: Vec<String>,
    /// The first value that may not be filled in, and why.
    wrong: Option<Refused>,
    /// The names being filled in, the outer one first.
    inside: Vec<String>,
    /// The shared variable being filled in.
    shared: Option<String>,
    filled: usize,
}

impl Variables {
    pub fn new(layers: impl IntoIterator<Item = (Source, Own)>) -> Variables {
        let layers = layers.into_iter().filter(|(_, own)| !own.values.is_empty());
        Variables {
            layers: Arc::new(layers.map(|(source, own)| Layer { source, own }).collect()),
            ..Variables::default()
        }
    }

    pub fn answered(mut self, answers: Arc<Answers>) -> Variables {
        self.answers = answers;
        self
    }

    pub fn with_vaults(mut self, vaults: Arc<BTreeMap<String, String>>) -> Variables {
        self.vaults = vaults;
        self
    }

    /// The same variables with nothing used yet.
    pub fn probe(&self) -> Variables {
        Variables {
            layers: Arc::clone(&self.layers),
            answers: Arc::clone(&self.answers),
            vaults: Arc::clone(&self.vaults),
            ..Variables::default()
        }
    }

    /// Why what was resolved so far cannot be sent.
    pub fn all_found(&self) -> Result<(), Refused> {
        let refused = |field: &str, message: String| {
            Err(Refused {
                field: field.into(),
                message,
                names: Vec::new(),
            })
        };
        if let Some(why) = &self.wrong {
            return Err(why.clone());
        }
        none_open(&self.asks)?;
        if let Some(name) = self.wanted.keys().next() {
            return refused("vaults", format!("{name} was not read from its vault"));
        }
        if !self.missing.is_empty() {
            let names = self.missing.join(", ");
            return refused(
                "variables",
                format!("no value for {names}: set them in your variables or the environment's"),
            );
        }
        Ok(())
    }

    fn hide(&mut self, value: &str) {
        if !value.is_empty() && !self.secrets_used.iter().any(|s| s == value) {
            self.secrets_used.push(value.to_owned());
        }
    }

    /// `names`: what it is about, for the screen.
    fn refuse(&mut self, field: &str, names: Vec<String>, message: String) {
        let field = field.to_owned();
        self.wrong.get_or_insert(Refused {
            field,
            message,
            names,
        });
    }

    /// The first place that has `name`.
    fn find(&self, name: &str) -> Option<(Source, Value)> {
        let layer = self
            .layers
            .iter()
            .find(|l| l.own.values.contains_key(name))?;
        let source = match layer.own.as_is.contains(name) {
            true if layer.source == Source::Plain => Source::Given,
            _ => layer.source,
        };
        Some((source, layer.own.values[name].clone()))
    }

    /// What `expression` names: a variable of that whole name, else a place inside a JSON one.
    fn read(&self, expression: &str) -> Option<(Source, Value, String)> {
        if is_variable(expression)
            && let Some((source, value)) = self.find(expression)
        {
            return Some((source, value, expression.to_owned()));
        }
        // The longest name first: `a.b` before `a`.
        for (at, _) in expression.rmatch_indices(['.', '[']) {
            let name = &expression[..at];
            if !is_variable(name) {
                continue;
            }
            if let Some((source, value)) = self.find(name)
                && (value.is_object() || value.is_array())
            {
                let inner = steps(&expression[at..])?
                    .into_iter()
                    .try_fold(&value, |v, step| match step {
                        Step::Key(key) => v.get(key),
                        Step::Item(n) => v.get(n),
                    })?;
                return Some((source, inner.clone(), name.to_owned()));
            }
        }
        None
    }

    fn lookup(&mut self, name: &str) -> Option<String> {
        self.filled += NAME_COST;
        if self.filled > MAX_FILLED {
            self.refuse(
                "variables",
                Vec::new(),
                "the variables make the request too large".into(),
            );
        }
        if self.wrong.is_some() {
            return None;
        }
        if let Some(question) = name.strip_prefix('?').map(str::trim) {
            let Some(answer) = self.answers.get(question).cloned() else {
                if !self.asks.iter().any(|a| a == question) {
                    self.asks.push(question.to_owned());
                }
                return None;
            };
            self.filled += answer.value.len();
            if is_hidden(question, &answer) {
                self.hide(&answer.value);
            }
            return Some(answer.value);
        }
        if name.starts_with(VAULT) {
            if crate::vaults::Reference::parse(name).is_none() {
                self.refuse("variables", Vec::new(), not_a_reference(name));
                return None;
            }
            let Some(value) = self.vaults.get(name).cloned() else {
                *self.wanted.entry(name.to_owned()).or_default() |= self.shared.is_some();
                return None;
            };
            self.filled += value.len();
            self.hide(&value);
            return Some(value);
        }
        if let Some(made) = dynamic::make(name) {
            self.dynamic.push((name.to_owned(), made.clone()));
            return Some(made);
        }
        let Some((source, value, variable)) = self.read(name) else {
            if let Some(theirs) = name.strip_prefix("process.env.") {
                self.refuse("variables", Vec::new(), format!(
                    "{{{{{name}}}}}: the server's own environment is not read; import a .env file \
                     and use {{{{{theirs}}}}}"
                ));
                return None;
            }
            if !self.missing.iter().any(|m| m == name) {
                self.missing.push(name.to_owned());
            }
            return None;
        };
        let out = match source {
            Source::Secret => {
                if let Some(shared) = &self.shared {
                    let names = vec![shared.clone(), variable.clone()];
                    self.refuse("variables.shared", names, format!(
                        "the shared variable {shared} names {{{{{variable}}}}}, a secret variable of \
                         yours: it is not sent"
                    ));
                    return None;
                }
                let value = text(&value);
                self.hide(&value);
                value
            }
            Source::Given => text(&value),
            Source::Plain | Source::Shared => {
                if let Some(at) = self.inside.iter().position(|n| n == name) {
                    let circle = self.inside[at..].join(" → ");
                    let mut names = self.inside[at..].to_vec();
                    names.push(name.to_owned());
                    self.refuse(
                        "variables.circle",
                        names,
                        format!("variables name each other: {circle} → {name}"),
                    );
                    return None;
                }
                if self.inside.len() > MAX_NAMED {
                    self.refuse(
                        "variables",
                        Vec::new(),
                        format!(
                            "variables name each other more than {MAX_NAMED} deep: {}",
                            self.inside.join(" → ")
                        ),
                    );
                    return None;
                }
                let outer = self.shared.clone();
                if source == Source::Shared && outer.is_none() {
                    self.shared = Some(variable);
                }
                self.inside.push(name.to_owned());
                let value = self.fill(value);
                self.inside.pop();
                self.shared = outer;
                text(&value)
            }
        };
        self.filled += out.len();
        Some(out)
    }

    /// `value` with the variables in its texts filled in, so that JSON stays JSON.
    fn fill(&mut self, value: Value) -> Value {
        match value {
            Value::String(s) if s.contains("{{") => Value::String(self.resolve(&s)),
            Value::Array(all) => all.into_iter().map(|v| self.fill(v)).collect(),
            Value::Object(all) => {
                let filled = all.into_iter().map(|(k, v)| (k, self.fill(v)));
                Value::Object(filled.collect())
            }
            other => other,
        }
    }

    /// The first name in `text` that reaches a secret of the person's, itself or through others.
    pub fn secret_in(&self, text: &str) -> Option<String> {
        names(text)
            .find(|name| self.reaches_secret(name))
            .map(str::to_owned)
    }

    pub fn reaches_secret(&self, name: &str) -> bool {
        let mut probe = self.probe();
        if is_name(name) {
            probe.lookup(name);
        }
        // A shared one that names a secret is refused before the secret is used.
        !probe.secrets_used.is_empty() || !probe.wanted.is_empty() || probe.wrong.is_some()
    }

    /// `text` with each `{{name}}` replaced. A name found nowhere is listed in `missing` and left
    /// as typed (the send is refused before anything goes out). `{{` around text that is not a
    /// variable's name is text.
    pub fn resolve(&mut self, text: &str) -> String {
        let mut out = String::with_capacity(text.len());
        let mut rest = text;
        while let Some(open) = rest.find("{{") {
            out.push_str(&rest[..open]);
            let after = &rest[open + 2..];
            let Some(close) = after.find("}}") else {
                out.push_str(&rest[open..]);
                return out;
            };
            let name = after[..close].trim();
            match is_name(name).then(|| self.lookup(name)).flatten() {
                Some(value) => out.push_str(&value),
                None => out.push_str(&rest[open..open + 2 + close + 2]),
            }
            rest = &after[close + 2..];
        }
        out.push_str(rest);
        out
    }
}

enum Step<'a> {
    Key(&'a str),
    Item(usize),
}

/// `.address.city`, `[0].id`: the way into a JSON value.
fn steps(mut path: &str) -> Option<Vec<Step<'_>>> {
    let mut out = Vec::new();
    while !path.is_empty() {
        if let Some(rest) = path.strip_prefix('[') {
            let (n, rest) = rest.split_once(']')?;
            // `+1` is a number to `parse`.
            let digits = !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit());
            out.push(Step::Item(digits.then(|| n.parse().ok()).flatten()?));
            path = rest;
        } else {
            let rest = path.strip_prefix('.')?;
            let end = rest.find(['.', '[']).unwrap_or(rest.len());
            if end == 0 {
                return None;
            }
            out.push(Step::Key(&rest[..end]));
            path = &rest[end..];
        }
    }
    Some(out)
}

/// Whether `{{name}}` is a variable, a place inside one, a dynamic value, a question or a
/// reference to a vault; anything
/// else between braces is text.
pub fn is_name(name: &str) -> bool {
    if name.starts_with(VAULT) {
        return true;
    }
    if let Some(question) = name.strip_prefix('?') {
        let question = question.trim();
        return !question.is_empty()
            && question.chars().count() <= MAX_QUESTION
            && !question.chars().any(char::is_control);
    }
    if is_variable(name) || dynamic::is_known(name) {
        return true;
    }
    let base = name.find(['.', '[']).unwrap_or(name.len());
    name.len() <= MAX_EXPRESSION
        && is_variable(&name[..base])
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.-[]".contains(&b))
        && steps(&name[base..]).is_some()
}

/// The names of the `{{variables}}` in `text`, as [`Variables::resolve`] reads them.
pub fn names(text: &str) -> impl Iterator<Item = &str> {
    let mut rest = text;
    std::iter::from_fn(move || {
        let after = &rest[rest.find("{{")? + 2..];
        let close = after.find("}}")?;
        rest = &after[close + 2..];
        Some(after[..close].trim())
    })
}

#[cfg(test)]
#[path = "variables/tests.rs"]
mod tests;
