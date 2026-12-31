//! After-response rules (DOC-30 §3.16, "Chaining without code"): on a request or a folder, a rule
//! **sets one of my variables** from the answer (a secret one goes to my secret store) or
//! **asserts** something of it. A rule is a jq expression over
//! `{status, headers, cookies, body}`; every rule of a send runs in one program in the jq worker
//! (no network, no files), within 2 s and 1 MiB of output, on the answer the person already sees.
//!
//! Each expression is wrapped in `try`, so one that fails does not stop the others. A program
//! that does not compile is run again rule by rule, so each says what is wrong with it.
//! `matches` is jq's `test` (a regex without backtracking); the other operators are here.

use std::time::Duration;

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use ts_rs::TS;

use crate::profiles::api_tool::is_variable;
use crate::store::api_mine::MineError;

/// Rules on one request or folder, at most.
pub const MAX_RULES: usize = 50;
/// One expression or value, at most.
pub const MAX_RULE_TEXT: usize = 4096;
/// The run of a send's rules, at most (§3.16).
pub const RUN_TIMEOUT: Duration = Duration::from_secs(2);
/// What `actual` shows of a value, at most.
const MAX_ACTUAL: usize = 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiAssertOp {
    Equals,
    NotEquals,
    /// A string holds the text, an array holds the value, an object has the key.
    Contains,
    /// The value as text matches the regex.
    Matches,
    /// The expression gave a value other than null.
    Exists,
    /// `null`, `boolean`, `number`, `string`, `array` or `object`.
    IsType,
    LessThan,
    GreaterThan,
}

/// A rule run after the answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum ApiAfterRule {
    /// Sets my variable `name` for the environment: the expression's first value, a string as
    /// it is, anything else with its type. A secret one goes to my secret store.
    #[serde(rename_all = "camelCase")]
    SetVariable {
        name: String,
        expression: String,
        secret: bool,
    },
    /// Checks the expression's first value against `value` (JSON, else text).
    #[serde(rename_all = "camelCase")]
    Assert {
        expression: String,
        op: ApiAssertOp,
        value: String,
    },
    /// Checks that a GraphQL answer has no `errors`, which come with the status 200 too.
    NoGraphqlErrors,
}

/// Null when it passes.
const GRAPHQL_ERRORS: &str = r#"if (.body | type) != "object" then "not a GraphQL answer"
elif (.body.errors // [] | length) > 0 then .body.errors else null end"#;

impl ApiAfterRule {
    fn expression(&self) -> &str {
        match self {
            ApiAfterRule::SetVariable { expression, .. }
            | ApiAfterRule::Assert { expression, .. } => expression,
            ApiAfterRule::NoGraphqlErrors => GRAPHQL_ERRORS,
        }
    }
}

/// Where a rule is: on the API (editors set it), a folder or the request; run in that order.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ApiRuleOn {
    Api,
    Folder,
    Request,
}

/// A rule with where it is: `(on, folder, index, rule)`.
pub type Placed = (ApiRuleOn, Option<String>, u32, ApiAfterRule);

/// What a rule gave.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiRuleResult {
    pub on: ApiRuleOn,
    /// The folder the rule is on.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub folder: Option<String>,
    /// Its place in that list.
    pub index: u32,
    /// For an assertion.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub passed: Option<bool>,
    /// The variable set.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub variable: Option<String>,
    /// What the expression gave, as JSON text (cut at 1 KiB); `•••` for a secret variable.
    pub actual: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}

/// A variable a send sets.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Set {
    pub name: String,
    /// As the answer has it: text, a number, true or false, or JSON.
    pub value: Value,
    pub secret: bool,
}

/// Checks the rules of a draft when it is saved.
pub fn check(rules: &[ApiAfterRule]) -> Result<(), MineError> {
    let invalid = |field: String, message: &str| MineError::Invalid {
        field,
        message: message.to_owned(),
    };
    if rules.len() > MAX_RULES {
        return Err(invalid(
            "request.after".into(),
            &format!("at most {MAX_RULES} rules"),
        ));
    }
    for (n, rule) in rules.iter().enumerate() {
        let at = format!("request.after.{n}");
        if rule.expression().trim().is_empty() || rule.expression().len() > MAX_RULE_TEXT {
            return Err(invalid(
                format!("{at}.expression"),
                "a jq expression of at most 4 KiB",
            ));
        }
        match rule {
            ApiAfterRule::SetVariable { name, .. } if !is_variable(name) => {
                return Err(invalid(
                    format!("{at}.name"),
                    "a letter or _, then letters, digits, _ or -",
                ));
            }
            ApiAfterRule::Assert { value, .. } if value.len() > MAX_RULE_TEXT => {
                return Err(invalid(format!("{at}.value"), "at most 4 KiB"));
            }
            _ => {}
        }
    }
    Ok(())
}

/// The value the rules run on.
pub fn input(
    status: u16,
    headers: &[(String, String)],
    cookies: &[(String, String)],
    body: &[u8],
) -> Vec<u8> {
    let mut by_name = Map::new();
    for (name, value) in headers {
        let name = name.to_ascii_lowercase();
        let joined = match by_name.get(&name).and_then(Value::as_str) {
            Some(before) => format!("{before}, {value}"),
            None => value.clone(),
        };
        by_name.insert(name, Value::String(joined));
    }
    let cookies: Map<String, Value> = cookies
        .iter()
        .map(|(n, v)| (n.clone(), Value::String(v.clone())))
        .collect();
    let body = serde_json::from_slice(body)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(body).into_owned()));
    serde_json::to_vec(
        &json!({ "status": status, "headers": by_name, "cookies": cookies, "body": body }),
    )
    .unwrap_or_default()
}

/// One rule as a jq expression giving `{ok, n, v}` (and `m` for `matches`), or `{ok: false, e}`.
fn piece(rule: &ApiAfterRule) -> String {
    // The line end keeps a `#` comment in the expression from hiding what follows.
    let e = rule.expression();
    let matched = match rule {
        ApiAfterRule::Assert {
            op: ApiAssertOp::Matches,
            value,
            ..
        } => format!(
            ", m: (if length > 0 then (.[0] | if type == \"string\" then . else tojson end | test({})) else false end)",
            serde_json::to_string(value).unwrap_or_default()
        ),
        _ => String::new(),
    };
    format!(
        "(try ([({e}\n)] | {{ok: true, n: length, v: .[0]{matched}}}) catch {{ok: false, e: tostring}})"
    )
}

/// The program that runs `rules` together.
pub fn program<'a>(rules: impl IntoIterator<Item = &'a ApiAfterRule>) -> String {
    let pieces: Vec<String> = rules.into_iter().map(piece).collect();
    format!("[{}]", pieces.join(",\n"))
}

/// The program of one rule (run alone when the whole did not compile).
pub fn program_of(rule: &ApiAfterRule) -> String {
    program([rule])
}

fn shown(v: &Value) -> String {
    let mut text = match v {
        Value::String(s) => s.clone(),
        v => v.to_string(),
    };
    if text.len() > MAX_ACTUAL {
        let mut end = MAX_ACTUAL;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
        text.push('…');
    }
    text
}

fn json_type(v: &Value) -> &'static str {
    match v {
        Value::Null => "null",
        Value::Bool(_) => "boolean",
        Value::Number(_) => "number",
        Value::String(_) => "string",
        Value::Array(_) => "array",
        Value::Object(_) => "object",
    }
}

/// Whether `actual` passes `op` against `want` (`m`: `matches`' answer from jq).
fn passes(op: ApiAssertOp, actual: &Value, present: bool, want: &str, m: Option<bool>) -> bool {
    let wanted = serde_json::from_str::<Value>(want).unwrap_or_else(|_| Value::String(want.into()));
    let order = |a: &Value, b: &Value| match (a, b) {
        (Value::Number(a), Value::Number(b)) => a
            .as_f64()
            .zip(b.as_f64())
            .and_then(|(a, b)| a.partial_cmp(&b)),
        (Value::String(a), Value::String(b)) => Some(a.cmp(b)),
        _ => None,
    };
    match op {
        ApiAssertOp::Equals => actual == &wanted,
        ApiAssertOp::NotEquals => actual != &wanted,
        ApiAssertOp::Contains => match actual {
            Value::String(s) => s.contains(want),
            Value::Array(items) => items.contains(&wanted),
            Value::Object(map) => map.contains_key(want),
            _ => false,
        },
        ApiAssertOp::Matches => m.unwrap_or(false),
        ApiAssertOp::Exists => present && !actual.is_null(),
        ApiAssertOp::IsType => json_type(actual) == want.trim(),
        ApiAssertOp::LessThan => order(actual, &wanted) == Some(std::cmp::Ordering::Less),
        ApiAssertOp::GreaterThan => order(actual, &wanted) == Some(std::cmp::Ordering::Greater),
    }
}

/// The results of `rules` (each with the folder it is on and its place) from what their program
/// gave (`ran`, one entry per rule), and the variables they set.
pub fn outcome(rules: &[Placed], ran: &[Value]) -> (Vec<ApiRuleResult>, Vec<Set>) {
    let mut results = Vec::new();
    let mut set = Vec::new();
    for (n, (on, folder, index, rule)) in rules.iter().enumerate() {
        let got = ran.get(n).cloned().unwrap_or(Value::Null);
        let mut r = ApiRuleResult {
            on: *on,
            folder: folder.clone(),
            index: *index,
            passed: None,
            variable: None,
            actual: String::new(),
            error: None,
        };
        if got["ok"] != Value::Bool(true) {
            r.error = Some(
                got["e"]
                    .as_str()
                    .map_or_else(|| "the rule did not run".to_owned(), str::to_owned),
            );
            if !matches!(rule, ApiAfterRule::SetVariable { .. }) {
                r.passed = Some(false);
            }
            results.push(r);
            continue;
        }
        let present = got["n"].as_u64().unwrap_or(0) > 0;
        let value = got["v"].clone();
        match rule {
            ApiAfterRule::SetVariable { name, secret, .. } => {
                r.variable = Some(name.clone());
                if present && !value.is_null() {
                    r.actual = if *secret {
                        "•••".into()
                    } else {
                        shown(&value)
                    };
                    set.push(Set {
                        name: name.clone(),
                        value,
                        secret: *secret,
                    });
                } else {
                    r.error =
                        Some("the expression gave no value: the variable is unchanged".into());
                }
            }
            ApiAfterRule::Assert {
                op, value: want, ..
            } => {
                r.actual = if present {
                    shown(&value)
                } else {
                    String::new()
                };
                r.passed = Some(passes(*op, &value, present, want, got["m"].as_bool()));
            }
            ApiAfterRule::NoGraphqlErrors => {
                r.passed = Some(present && value.is_null());
                if !value.is_null() {
                    r.actual = shown(&value);
                }
            }
        }
        results.push(r);
    }
    (results, set)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What the worker gives for `code` on `input`: its results, or why there are none.
    fn run(code: &str, input: &[u8]) -> Result<Vec<Value>, String> {
        let mut request = serde_json::to_vec(code).unwrap();
        request.push(b'\n');
        request.extend_from_slice(input);
        let mut out = Vec::new();
        message_codecs::jq::serve_worker(request.as_slice(), &mut out, 1 << 20).unwrap();
        let mut results = Vec::new();
        for line in String::from_utf8(out).unwrap().lines() {
            if let Some(r) = line.strip_prefix("R ") {
                results.push(serde_json::from_str(r).unwrap());
            } else if line.starts_with("E ") || line.starts_with("F ") {
                return Err(line.to_owned());
            }
        }
        Ok(results)
    }

    fn assert_rule(expression: &str, op: ApiAssertOp, value: &str) -> ApiAfterRule {
        ApiAfterRule::Assert {
            expression: expression.into(),
            op,
            value: value.into(),
        }
    }

    #[test]
    fn no_graphql_errors_reads_the_answer_whatever_its_status() {
        let rule = vec![(ApiRuleOn::Request, None, 0, ApiAfterRule::NoGraphqlErrors)];
        for (body, passed) in [
            (r#"{"data": {"a": 1}}"#, true),
            (r#"{"data": null, "errors": []}"#, true),
            (
                r#"{"data": {"a": null}, "errors": [{"message": "no"}]}"#,
                false,
            ),
            ("<html>", false),
            ("[]", false),
            ("", false),
        ] {
            let answer = input(200, &[], &[], body.as_bytes());
            let ran = run(&program(rule.iter().map(|r| &r.3)), &answer).unwrap();
            let (results, set) = outcome(&rule, ran[0].as_array().unwrap());
            assert_eq!(results[0].passed, Some(passed), "{body}: {results:?}");
            assert!(set.is_empty());
        }
        let kept = serde_json::to_value(ApiAfterRule::NoGraphqlErrors).unwrap();
        assert_eq!(kept, json!({ "kind": "noGraphqlErrors" }));
    }

    #[test]
    fn rules_set_variables_and_assert_in_one_run_and_a_failing_one_stops_none() {
        let answer = input(
            201,
            &[
                ("Content-Type".into(), "application/json".into()),
                ("X-Id".into(), "7".into()),
            ],
            &[("sid".into(), "abc".into())],
            br#"{"token": "t-1", "user": {"id": 7, "tags": ["a", "b"]}, "name": "Ann Lee"}"#,
        );
        let rules: Vec<Placed> = vec![
            (
                ApiRuleOn::Folder,
                Some("f1".into()),
                0,
                ApiAfterRule::SetVariable {
                    name: "token".into(),
                    expression: ".body.token".into(),
                    secret: true,
                },
            ),
            (
                ApiRuleOn::Request,
                None,
                0,
                ApiAfterRule::SetVariable {
                    name: "userId".into(),
                    expression: ".body.user.id # the id".into(),
                    secret: false,
                },
            ),
            (
                ApiRuleOn::Request,
                None,
                1,
                assert_rule(".status", ApiAssertOp::Equals, "201"),
            ),
            (
                ApiRuleOn::Request,
                None,
                2,
                assert_rule(".body.user.tags", ApiAssertOp::Contains, "\"b\""),
            ),
            (
                ApiRuleOn::Request,
                None,
                3,
                assert_rule(".body.name", ApiAssertOp::Matches, "^Ann [A-Z]"),
            ),
            (
                ApiRuleOn::Request,
                None,
                4,
                assert_rule(".headers[\"x-id\"]", ApiAssertOp::Exists, ""),
            ),
            (
                ApiRuleOn::Request,
                None,
                5,
                assert_rule(".body.user", ApiAssertOp::IsType, "object"),
            ),
            (
                ApiRuleOn::Request,
                None,
                6,
                assert_rule(".body.user.id", ApiAssertOp::LessThan, "5"),
            ),
            (
                ApiRuleOn::Request,
                None,
                7,
                assert_rule(".body.missing | error(\"boom\")", ApiAssertOp::Exists, ""),
            ),
            (
                ApiRuleOn::Request,
                None,
                8,
                assert_rule(".cookies.sid", ApiAssertOp::Equals, "abc"),
            ),
            (
                ApiRuleOn::Request,
                None,
                9,
                ApiAfterRule::SetVariable {
                    name: "none".into(),
                    expression: ".body.nothing".into(),
                    secret: false,
                },
            ),
        ];
        let out = run(&program(rules.iter().map(|r| &r.3)), &answer).unwrap();
        let (results, set) = outcome(&rules, out[0].as_array().unwrap());
        let passed: Vec<Option<bool>> = results.iter().map(|r| r.passed).collect();
        assert_eq!(
            passed,
            [
                None,
                None,
                Some(true),
                Some(true),
                Some(true),
                Some(true),
                Some(true),
                Some(false),
                Some(false),
                Some(true),
                None
            ],
            "{results:#?}"
        );
        assert_eq!(results[0].actual, "•••");
        assert_eq!(results[0].folder.as_deref(), Some("f1"));
        assert!(
            results[8].error.as_deref().unwrap().contains("boom"),
            "{results:#?}"
        );
        assert!(results[10].error.is_some());
        assert_eq!(
            set,
            [
                Set {
                    name: "token".into(),
                    value: "t-1".into(),
                    secret: true
                },
                Set {
                    name: "userId".into(),
                    value: 7.into(),
                    secret: false
                },
            ]
        );
    }

    #[test]
    fn a_rule_that_does_not_compile_is_found_alone() {
        let good = assert_rule(".status", ApiAssertOp::Equals, "200");
        let bad = assert_rule(".status ) (", ApiAssertOp::Equals, "200");
        assert!(run(&program([&good, &bad]), b"{\"status\": 200}").is_err());
        assert!(run(&program_of(&good), b"{\"status\": 200}").is_ok());
        assert!(run(&program_of(&bad), b"{\"status\": 200}").is_err());
    }

    #[test]
    fn rules_are_checked_when_saved() {
        let long = ApiAfterRule::SetVariable {
            name: "a".into(),
            expression: "x".repeat(MAX_RULE_TEXT + 1),
            secret: false,
        };
        assert!(check(&[long]).is_err());
        let bad_name = ApiAfterRule::SetVariable {
            name: "1a".into(),
            expression: ".".into(),
            secret: false,
        };
        assert!(check(&[bad_name]).is_err());
        let many = vec![assert_rule(".", ApiAssertOp::Exists, ""); MAX_RULES + 1];
        assert!(check(&many).is_err());
    }
}
