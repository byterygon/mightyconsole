//! `.env` and `netrc` files a person drops on their variables or sign-in methods (DOC-40 §4.7,
//! §1 question 10). Read and shown, never kept: the person picks what to save. The server's own
//! environment and home directory are not read.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::variables::MAX_VARIABLE_BYTES;
use crate::profiles::api_tool::is_variable;

/// A file, at most, and the lines of it listed.
const MAX_FILE: usize = 1024 * 1024;
const MAX_LISTED: usize = 1000;

#[derive(Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiDroppedFileInput {
    pub conn_id: String,
    /// What the file holds, at most 1 MiB.
    pub text: String,
}

/// One name of a `.env` file. The last of a name counts, as it does for the programs that read
/// these files.
#[derive(Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiEnvVariable {
    pub name: String,
    pub value: String,
    /// The line it is on, from 1.
    pub line: u32,
    /// It looks like a secret: proposed as a secret variable.
    pub secret: bool,
    /// It holds `$OTHER`, which is kept as text.
    pub refers: bool,
    /// Why it cannot be a variable here.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiEnvFile {
    pub variables: Vec<ApiEnvVariable>,
    /// Lines that are neither a value nor a comment.
    pub unread: Vec<u32>,
}

/// One login of a `netrc` file, for a Basic method.
#[derive(Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiNetrcLogin {
    /// None for the file's `default`, which is for every other host.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub machine: Option<String>,
    pub login: String,
    pub password: String,
    /// The environments of the API on that host.
    pub environments: Vec<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiNetrcFile {
    pub logins: Vec<ApiNetrcLogin>,
}

fn small(text: &str) -> Result<&str, String> {
    if text.len() > MAX_FILE {
        return Err(format!("at most {} MiB", MAX_FILE / (1024 * 1024)));
    }
    Ok(text.trim_start_matches('\u{feff}'))
}

/// Whether `$NAME` or `${NAME}` stands in `value`.
fn refers(value: &str) -> bool {
    value.match_indices('$').any(|(at, _)| {
        let next = value[at + 1..].chars().next();
        next.is_some_and(|c| c == '{' || c == '_' || c.is_ascii_alphabetic())
    })
}

/// The value in the quotes that open `text`, and how many bytes it takes; `None` when they are
/// not closed. In `"` a `\` writes a line end, a tab or the next character.
fn quoted(text: &str) -> Option<(String, usize)> {
    let quote = text.chars().next()?;
    let mut out = String::new();
    let mut chars = text.char_indices().skip(1);
    while let Some((at, c)) = chars.next() {
        match c {
            c if c == quote => return Some((out, at + 1)),
            '\\' if quote == '"' => match chars.next()?.1 {
                'n' => out.push('\n'),
                'r' => out.push('\r'),
                't' => out.push('\t'),
                c @ ('"' | '\\' | '$') => out.push(c),
                c => out.extend(['\\', c]),
            },
            c => out.push(c),
        }
    }
    None
}

pub fn read_env(text: &str) -> Result<ApiEnvFile, String> {
    let text = small(text)?.replace("\r\n", "\n");
    let mut out = ApiEnvFile {
        variables: Vec::new(),
        unread: Vec::new(),
    };
    let (mut rest, mut line) = (text.as_str(), 1u32);
    while !rest.is_empty() {
        let end = rest.find('\n').unwrap_or(rest.len());
        let whole = rest[..end].trim();
        let mut taken = end;
        let plain = whole.is_empty() || whole.starts_with('#');
        let named = rest[..end].split_once('=').map(|(name, _)| {
            let after = name.len() + 1;
            let name = name.trim();
            let bare = name
                .strip_prefix("export")
                .filter(|n| n.starts_with([' ', '\t']));
            (bare.unwrap_or(name).trim(), after)
        });
        match named.filter(|(name, _)| !plain && !name.is_empty()) {
            Some((name, after)) => {
                let from = after + (rest[after..end].len() - rest[after..end].trim_start().len());
                let value = &rest[from..];
                let in_quotes = value
                    .starts_with(['"', '\'', '`'])
                    .then(|| quoted(value))
                    .flatten();
                let (value, refers) = match in_quotes {
                    Some((read, len)) => {
                        // What follows the quotes on that line is a comment.
                        let last = from + len;
                        taken = rest[last..].find('\n').map_or(rest.len(), |n| last + n);
                        let refers = !value.starts_with('\'') && refers(&read);
                        (read, refers)
                    }
                    None => {
                        let value = &rest[from.min(end)..end];
                        let comment = value.find(" #").or_else(|| value.find("\t#"));
                        let value = match value.starts_with('#') {
                            true => "",
                            false => value[..comment.unwrap_or(value.len())].trim(),
                        };
                        (value.to_owned(), refers(value))
                    }
                };
                let problem = if !is_variable(name) {
                    Some("a name is a letter or _ and up to 63 letters, digits, _ . -")
                } else if value.len() > MAX_VARIABLE_BYTES {
                    Some("a value is at most 64 KiB")
                } else {
                    None
                };
                out.variables.retain(|v| v.name != name);
                out.variables.push(ApiEnvVariable {
                    secret: super::detect::is_secret_name(name)
                        || super::detect::why(&value).is_some(),
                    name: name.to_owned(),
                    value,
                    line,
                    refers,
                    problem: problem.map(str::to_owned),
                });
            }
            None if plain => {}
            None => out.unread.push(line),
        }
        if out.variables.len() + out.unread.len() > MAX_LISTED {
            return Err(format!("more than {MAX_LISTED} lines"));
        }
        line += u32::try_from(rest[..taken].matches('\n').count()).unwrap_or(0) + 1;
        rest = rest.get(taken + 1..).unwrap_or_default();
    }
    Ok(out)
}

/// The words of a `netrc` file: split at white space, `"…"` one word, `#` to the line's end a
/// comment when it begins a word. The text of a `macdef` is left out.
fn words(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut rest = text.trim_start();
    while let Some(first) = rest.chars().next() {
        let len = match first {
            '#' => rest.find('\n').unwrap_or(rest.len()),
            '"' if quoted(rest).is_some() => {
                let (word, len) = quoted(rest).unwrap_or_default();
                out.push(word);
                len
            }
            _ => {
                let len = rest.find(char::is_whitespace).unwrap_or(rest.len());
                if &rest[..len] == "macdef" {
                    // To the first empty line.
                    rest.find("\n\n").unwrap_or(rest.len())
                } else {
                    out.push(rest[..len].to_owned());
                    len
                }
            }
        };
        rest = rest[len..].trim_start();
    }
    out
}

/// `hosts`: the environments with the host of their base URL.
pub fn read_netrc(text: &str, hosts: &[(String, String)]) -> Result<ApiNetrcFile, String> {
    let text = small(text)?.replace("\r\n", "\n");
    let mut logins: Vec<ApiNetrcLogin> = Vec::new();
    let mut words = words(&text).into_iter();
    while let Some(word) = words.next() {
        match word.as_str() {
            "machine" | "default" => {
                let machine = match word.as_str() {
                    "machine" => Some(words.next().ok_or("a machine without its name")?),
                    _ => None,
                };
                let on = |(_, host): &&(String, String)| {
                    machine
                        .as_ref()
                        .is_some_and(|m| m.eq_ignore_ascii_case(host))
                };
                logins.push(ApiNetrcLogin {
                    environments: hosts.iter().filter(on).map(|(id, _)| id.clone()).collect(),
                    machine,
                    login: String::new(),
                    password: String::new(),
                });
                if logins.len() > MAX_LISTED {
                    return Err(format!("more than {MAX_LISTED} logins"));
                }
            }
            "login" | "password" | "account" => {
                let value = words.next().unwrap_or_default();
                let last = logins.last_mut().ok_or("not a netrc file")?;
                match word.as_str() {
                    "login" => last.login = value,
                    "password" => last.password = value,
                    _ => {}
                }
            }
            // The word itself may be a password out of place: it is not said back.
            _ => return Err("not a netrc file".to_owned()),
        }
    }
    logins.retain(|l| !l.login.is_empty() || !l.password.is_empty());
    Ok(ApiNetrcFile { logins })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_env_file_is_read_with_its_quotes_and_comments() {
        let file = "\u{feff}# a comment\r\nHOST=api.example # where\nexport USER = 'a # b'\n\n\
            DB_PASSWORD=\"p\\\"w\\n2\" # it\nKEY=\"-----BEGIN X-----\nabc\n\"\nURL=$HOST/v1\n\
            RAW='$HOST'\nnonsense\nEMPTY=\nHASH=a#b\n1BAD=x\nHOST=second";
        let read = read_env(file).unwrap();
        let of = |name: &str| read.variables.iter().find(|v| v.name == name).unwrap();
        assert_eq!((of("HOST").value.as_str(), of("HOST").line), ("second", 15));
        assert_eq!(of("USER").value, "a # b");
        assert_eq!(of("DB_PASSWORD").value, "p\"w\n2");
        assert!(of("DB_PASSWORD").secret && of("KEY").secret && !of("USER").secret);
        assert_eq!(of("KEY").value, "-----BEGIN X-----\nabc\n");
        assert_eq!((of("URL").line, of("URL").value.as_str()), (9, "$HOST/v1"));
        assert!(of("URL").refers && !of("RAW").refers);
        assert_eq!(
            (of("EMPTY").value.as_str(), of("HASH").value.as_str()),
            ("", "a#b")
        );
        assert!(of("1BAD").problem.is_some() && of("HASH").problem.is_none());
        assert_eq!(read.unread, [11]);
        // A quote that is not closed is part of the value of its line.
        let open = read_env("A=\"x\nB=2").unwrap();
        assert_eq!(open.variables[0].value, "\"x");
        assert_eq!(open.variables[1].value, "2");
        assert!(read_env(&"x".repeat(MAX_FILE + 1)).is_err());
    }

    #[test]
    fn a_netrc_file_gives_the_logins_of_the_apis_hosts() {
        let hosts = [("dev".to_owned(), "api.example".to_owned())];
        let file = "# mine\nmachine API.example login me password \"p w\"\n\
            macdef init\nlogin not password this\n\n\
            machine other.example\n  login you\n  account a\n  password q#1\ndefault login any password z\n";
        let read = read_netrc(file, &hosts).unwrap().logins;
        let got: Vec<_> = read
            .iter()
            .map(|l| (l.machine.as_deref(), l.login.as_str(), l.password.as_str()))
            .collect();
        assert_eq!(
            got,
            [
                (Some("API.example"), "me", "p w"),
                (Some("other.example"), "you", "q#1"),
                (None, "any", "z"),
            ]
        );
        assert_eq!(read[0].environments, ["dev"]);
        assert!(read[1].environments.is_empty() && read[2].environments.is_empty());
        let wrong = read_netrc("hunter2 is my password", &hosts).err().unwrap();
        assert!(!wrong.contains("hunter2"));
    }
}
