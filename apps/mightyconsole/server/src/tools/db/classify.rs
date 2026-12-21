//! Fail-closed SQL classifier (DOC-33; moved from DBee's `classify.rs`, Ambidex spec §8, the rules
//! of DOC-33 Open question 29).
//!
//! The classifier reads PostgreSQL's lexical structure only (strings, `E''` strings, dollar
//! quotes, quoted identifiers, `--` and nested `/* */` comments, numbers, parentheses, `;`), with
//! `standard_conforming_strings = on` (the server refuses to run statements otherwise), and with
//! PostgreSQL's own character classes (`scan.l`): only `[ \t\n\r\f\v]` is space, every
//! non-ASCII character is an identifier character (in a dollar-quote tag too), and a line comment
//! ends at `\n` or `\r`. It does
//! not parse statements; within that, when it cannot tell, it goes up a level: unparseable or not
//! provably read-only is `Write`, and unsure between `Write` and `Destructive` is `Destructive`.
//!
//! - **Destructive:** `DROP`, `TRUNCATE`, `ALTER … DROP`; `DELETE` and `UPDATE` without a
//!   top-level `WHERE` (a `WHERE` inside a subquery does not count); a `MERGE` that deletes or
//!   updates; `EXPLAIN ANALYZE` of a destructive statement; a `WITH` whose CTE list does not read
//!   as one; any text naming a function that signals other sessions ([`SIGNAL_FUNCTIONS`]); a call
//!   through a quoted name in a read; a `U&"…"` name or a `UESCAPE` anywhere (they could spell
//!   one).
//! - **WITH:** the statement after the CTE list is judged as itself (`WITH … DELETE` is a
//!   `DELETE`), and so is every statement in parentheses (a CTE's `DELETE … RETURNING`).
//! - **Read:** a statement whose first keyword is `SELECT`, `VALUES`, `TABLE`, `SHOW` or
//!   `EXPLAIN` and that contains no word that can modify data or state ([`WRITE_WORDS`]), no row
//!   lock (`FOR UPDATE`…) and no function call except the known-pure ones ([`PURE_FUNCTIONS`],
//!   unqualified): `SELECT purge_orders()` is `Write`. A `(` that follows anything but a known
//!   word, another `(`, a comma or an operator (a literal, `)`) counts as a call.
//! - The `kind` comes from fixed keyword lists only, never a name the person typed: an unknown
//!   first word is `OTHER`, `TRUNCATE payroll` is `TRUNCATE`.
//! - Everything else is `Write`.
//!
//! The UI classifies to shape the screen; the server classifies again before running (the dialog
//! is UX, this is the policy input). The database's own grants stay the last word: a function the
//! classifier cannot see into (a user function, dynamic SQL) runs with the login's rights, and a
//! reader's session is READ ONLY.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// How risky a statement is, as the procedure that may run it needs.
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize, TS, JsonSchema,
)]
pub enum SqlRisk {
    Read,
    Write,
    Destructive,
}

impl From<SqlRisk> for security_types::Risk {
    fn from(risk: SqlRisk) -> Self {
        match risk {
            SqlRisk::Read => security_types::Risk::Read,
            SqlRisk::Write => security_types::Risk::Write,
            SqlRisk::Destructive => security_types::Risk::Destructive,
        }
    }
}

/// What [`classify`] says of a text.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Classification {
    pub risk: SqlRisk,
    /// Statements in the text; the server runs one per call.
    pub statements: u32,
    /// The leading keyword(s) of the first statement, e.g. `SELECT`, `DROP TABLE`, or
    /// `unparseable`.
    pub kind: String,
}

/// Words that begin a read-only statement.
const READ_STARTS: &[&str] = &["SELECT", "VALUES", "TABLE", "SHOW", "EXPLAIN"];

/// Words that modify data, schema, session or transaction state. Any of them anywhere in a
/// statement that starts read-only makes it `Write`.
pub const WRITE_WORDS: &[&str] = &[
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "CREATE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "GRANT",
    "REVOKE",
    "CALL",
    "DO",
    "COPY",
    "SET",
    "RESET",
    "LOCK",
    "VACUUM",
    "ANALYZE",
    "ANALYSE",
    "REINDEX",
    "CLUSTER",
    "REFRESH",
    "DISCARD",
    "LISTEN",
    "NOTIFY",
    "UNLISTEN",
    "LOAD",
    "SECURITY",
    "COMMENT",
    "IMPORT",
    "PREPARE",
    "EXECUTE",
    "DEALLOCATE",
    "DECLARE",
    "FETCH",
    "MOVE",
    "CLOSE",
    "BEGIN",
    "START",
    "COMMIT",
    "END",
    "ROLLBACK",
    "ABORT",
    "SAVEPOINT",
    "RELEASE",
    "INTO",
    "NEXTVAL",
    "SETVAL",
];

/// Words that begin a statement: a parenthesised group that starts with one is judged as a
/// statement of its own.
const STATEMENT_STARTS: &[&str] = &[
    "SELECT", "VALUES", "TABLE", "WITH", "INSERT", "UPDATE", "DELETE", "MERGE",
];

/// Functions that signal other sessions (DOC-33 §5.4): their name anywhere in the text, in any
/// case, makes it `Destructive`.
pub const SIGNAL_FUNCTIONS: &[&str] = &["pg_terminate_backend", "pg_cancel_backend"];

/// Known-pure functions: called by their bare name, they keep a read a read. Any other call in a
/// read (`SELECT purge_orders()`, `lo_unlink(1)`, a schema-qualified name) makes it `Write`.
pub const PURE_FUNCTIONS: &[&str] = &[
    "COUNT",
    "SUM",
    "AVG",
    "MIN",
    "MAX",
    "LOWER",
    "UPPER",
    "LENGTH",
    "COALESCE",
    "NULLIF",
    "GREATEST",
    "LEAST",
    "ABS",
    "ROUND",
    "FLOOR",
    "CEIL",
    "TRIM",
    "SUBSTRING",
    "SUBSTR",
    "CONCAT",
    "REPLACE",
    "POSITION",
    "EXTRACT",
    "DATE_TRUNC",
    "TO_CHAR",
    "NOW",
    "ROW_NUMBER",
    "RANK",
    "STRING_AGG",
    "ARRAY_AGG",
    "JSON_AGG",
    "JSONB_AGG",
    "GENERATE_SERIES",
];

/// Words that a `(` may follow as syntax, not as a call.
const SYNTAX_BEFORE_PAREN: &[&str] = &[
    "IN",
    "EXISTS",
    "ANY",
    "ALL",
    "SOME",
    "AS",
    "FROM",
    "JOIN",
    "ON",
    "USING",
    "WHERE",
    "AND",
    "OR",
    "NOT",
    "OVER",
    "FILTER",
    "GROUP",
    "LATERAL",
    "ROW",
    "ARRAY",
    "CAST",
    "VALUES",
    "SELECT",
    "BY",
    "HAVING",
    "WHEN",
    "THEN",
    "ELSE",
    "CASE",
    "BETWEEN",
    "IS",
    "LIKE",
    "ILIKE",
    "UNION",
    "INTERSECT",
    "EXCEPT",
    "DISTINCT",
    "LIMIT",
    "OFFSET",
    "MATERIALIZED",
    "EXPLAIN",
    "WITH",
];

#[derive(Debug, Clone, PartialEq, Eq)]
enum Token {
    /// A bare word, upper-cased (keywords and unquoted identifiers look alike).
    Word(String),
    /// A string, number or dollar-quoted literal (contents dropped).
    Literal,
    /// A quoted identifier (contents dropped).
    Quoted,
    /// Any other single character.
    Punct(char),
}

// PostgreSQL's character classes (`src/backend/parser/scan.l`). Every byte from 0x80 up is an
// identifier character there, so every non-ASCII character is one here: Unicode's own classes
// (`char::is_whitespace`, `is_alphanumeric`) would read `x\u{a0}WHERE` or `$✓$` differently.

/// `space`: `[ \t\n\r\f\v]`.
fn is_space(c: char) -> bool {
    matches!(c, ' ' | '\t' | '\n' | '\r' | '\x0c' | '\x0b')
}

/// `ident_start` and `dolq_start`: `[A-Za-z\200-\377_]`.
fn is_ident_start(c: char) -> bool {
    c.is_ascii_alphabetic() || c == '_' || !c.is_ascii()
}

/// `dolq_cont`: `[A-Za-z\200-\377_0-9]`.
fn is_dolq_cont(c: char) -> bool {
    is_ident_start(c) || c.is_ascii_digit()
}

/// `ident_cont`: `dolq_cont` and `$`.
fn is_ident_cont(c: char) -> bool {
    is_dolq_cont(c) || c == '$'
}

/// The end of the digits (and `_` separators) from `i`.
fn digits_end(chars: &[char], mut i: usize, digit: fn(&char) -> bool) -> usize {
    while chars.get(i).is_some_and(|c| digit(c) || *c == '_') {
        i += 1;
    }
    i
}

/// The end of a number that starts at `i` (a digit): `0x…`, `0o…`, `0b…`, or digits with an
/// optional fraction and exponent. What follows (`1abc`) is scanned as its own token, as
/// PostgreSQL 15 and older do (16 and later refuse it).
fn number_end(chars: &[char], i: usize) -> usize {
    let radix = |c: Option<&char>| c.map(char::to_ascii_lowercase);
    if chars[i] == '0' {
        let digit: Option<fn(&char) -> bool> = match radix(chars.get(i + 1)) {
            Some('x') => Some(char::is_ascii_hexdigit),
            Some('o') => Some(|c| ('0'..='7').contains(c)),
            Some('b') => Some(|c| matches!(c, '0' | '1')),
            _ => None,
        };
        if let Some(digit) = digit {
            return digits_end(chars, i + 2, digit);
        }
    }
    let mut j = digits_end(chars, i, char::is_ascii_digit);
    if chars.get(j) == Some(&'.') && chars.get(j + 1) != Some(&'.') {
        j = digits_end(chars, j + 1, char::is_ascii_digit);
    }
    if matches!(chars.get(j), Some('e' | 'E')) {
        let sign = usize::from(matches!(chars.get(j + 1), Some('+' | '-')));
        if chars.get(j + 1 + sign).is_some_and(char::is_ascii_digit) {
            j = digits_end(chars, j + 1 + sign, char::is_ascii_digit);
        }
    }
    j
}

/// Statements as token lists, or `None` when the text does not tokenize.
fn tokenize(sql: &str) -> Option<Vec<Vec<Token>>> {
    let chars: Vec<char> = sql.chars().collect();
    let mut statements = vec![Vec::new()];
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if is_space(c) {
            i += 1;
            continue;
        }
        // Line comment: up to a newline or a carriage return (`non_newline` is `[^\n\r]`).
        if c == '-' && chars.get(i + 1) == Some(&'-') {
            while i < chars.len() && !matches!(chars[i], '\n' | '\r') {
                i += 1;
            }
            continue;
        }
        // Block comment, nested as in PostgreSQL.
        if c == '/' && chars.get(i + 1) == Some(&'*') {
            let mut depth = 1;
            i += 2;
            while depth > 0 {
                if i >= chars.len() {
                    return None;
                }
                if chars[i] == '/' && chars.get(i + 1) == Some(&'*') {
                    depth += 1;
                    i += 2;
                } else if chars[i] == '*' && chars.get(i + 1) == Some(&'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        if c == ';' {
            statements.push(Vec::new());
            i += 1;
            continue;
        }
        let current = statements.last_mut().expect("one statement always open");
        // Standard string, with '' as the escape (also the body of N'', U&'', B'' and X'').
        if c == '\'' {
            i = string_end(&chars, i + 1, false)?;
            current.push(Token::Literal);
            continue;
        }
        // E'...' strings also escape with a backslash.
        if (c == 'E' || c == 'e') && chars.get(i + 1) == Some(&'\'') {
            i = string_end(&chars, i + 2, true)?;
            current.push(Token::Literal);
            continue;
        }
        // Quoted identifier, with "" as the escape.
        if c == '"' {
            i += 1;
            loop {
                match chars.get(i) {
                    None => return None,
                    Some('"') if chars.get(i + 1) == Some(&'"') => i += 2,
                    Some('"') => {
                        i += 1;
                        break;
                    }
                    Some(_) => i += 1,
                }
            }
            current.push(Token::Quoted);
            continue;
        }
        // Dollar quote: $tag$ ... $tag$; the tag (`dolq_start dolq_cont*`) may be empty.
        if c == '$' {
            let mut j = i + 1;
            if chars.get(j).is_some_and(|c| is_ident_start(*c)) {
                while chars.get(j).is_some_and(|c| is_dolq_cont(*c)) {
                    j += 1;
                }
            }
            if chars.get(j) == Some(&'$') {
                let tag: String = chars[i..=j].iter().collect();
                let body_start = j + 1;
                let text: String = chars[body_start..].iter().collect();
                let end = text.find(&tag)?;
                let consumed = text[..end].chars().count() + tag.chars().count();
                i = body_start + consumed;
                current.push(Token::Literal);
                continue;
            }
            // A positional parameter ($1) or a stray dollar: punctuation, then rescanned.
            current.push(Token::Punct('$'));
            i += 1;
            continue;
        }
        if is_ident_start(c) {
            let mut j = i;
            while chars.get(j).is_some_and(|c| is_ident_cont(*c)) {
                j += 1;
            }
            let word: String = chars[i..j].iter().collect::<String>().to_ascii_uppercase();
            current.push(Token::Word(word));
            i = j;
            continue;
        }
        if c.is_ascii_digit() {
            i = number_end(&chars, i);
            current.push(Token::Literal);
            continue;
        }
        current.push(Token::Punct(c));
        i += 1;
    }
    statements.retain(|s| !s.is_empty());
    Some(statements)
}

/// Index just past the closing quote of a string that starts at `start` (after the opening
/// quote), or `None` if it never closes.
fn string_end(chars: &[char], mut i: usize, backslash: bool) -> Option<usize> {
    loop {
        match chars.get(i) {
            None => return None,
            Some('\\') if backslash => i += 2,
            Some('\'') if chars.get(i + 1) == Some(&'\'') => i += 2,
            Some('\'') => return Some(i + 1),
            Some(_) => i += 1,
        }
    }
}

fn word(token: &Token) -> Option<&str> {
    match token {
        Token::Word(w) => Some(w.as_str()),
        _ => None,
    }
}

/// Statement kinds the audit log may name: a first word outside this list is `OTHER`, so the
/// `kind` field never holds text the person typed (DOC-33 §6).
const KINDS: &[&str] = &[
    "SELECT",
    "VALUES",
    "TABLE",
    "SHOW",
    "EXPLAIN",
    "WITH",
    "INSERT",
    "UPDATE",
    "DELETE",
    "MERGE",
    "CREATE",
    "ALTER",
    "DROP",
    "TRUNCATE",
    "GRANT",
    "REVOKE",
    "CALL",
    "DO",
    "COPY",
    "SET",
    "RESET",
    "LOCK",
    "VACUUM",
    "ANALYZE",
    "ANALYSE",
    "REINDEX",
    "CLUSTER",
    "REFRESH",
    "DISCARD",
    "LISTEN",
    "NOTIFY",
    "UNLISTEN",
    "LOAD",
    "SECURITY",
    "COMMENT",
    "IMPORT",
    "PREPARE",
    "EXECUTE",
    "DEALLOCATE",
    "DECLARE",
    "FETCH",
    "MOVE",
    "CLOSE",
    "BEGIN",
    "START",
    "COMMIT",
    "END",
    "ROLLBACK",
    "ABORT",
    "SAVEPOINT",
    "RELEASE",
    "CHECKPOINT",
    "REASSIGN",
];

/// Object types named after `CREATE`, `ALTER` and `DROP` in a kind (`DROP TABLE`); any other
/// second word (a name) is left out.
const OBJECT_KINDS: &[&str] = &[
    "ACCESS",
    "AGGREGATE",
    "CAST",
    "COLLATION",
    "CONVERSION",
    "DATABASE",
    "DEFAULT",
    "DOMAIN",
    "EVENT",
    "EXTENSION",
    "FOREIGN",
    "FUNCTION",
    "GROUP",
    "INDEX",
    "LANGUAGE",
    "LARGE",
    "MATERIALIZED",
    "OPERATOR",
    "OR",
    "OWNED",
    "POLICY",
    "PROCEDURE",
    "PUBLICATION",
    "ROLE",
    "ROUTINE",
    "RULE",
    "SCHEMA",
    "SEQUENCE",
    "SERVER",
    "STATISTICS",
    "SUBSCRIPTION",
    "SYSTEM",
    "TABLE",
    "TABLESPACE",
    "TEMP",
    "TEMPORARY",
    "TEXT",
    "TRANSFORM",
    "TRIGGER",
    "TYPE",
    "UNIQUE",
    "UNLOGGED",
    "USER",
    "VIEW",
];

/// The kind of a statement from its first two words, from fixed lists only.
fn kind_of(first: &str, second: Option<&str>) -> String {
    if !KINDS.contains(&first) {
        return "OTHER".into();
    }
    let named = match first {
        "CREATE" | "ALTER" | "DROP" => second.filter(|w| OBJECT_KINDS.contains(w)),
        "TRUNCATE" => second.filter(|w| *w == "TABLE"),
        _ => None,
    };
    match named {
        Some(second) => format!("{first} {second}"),
        None => first.to_owned(),
    }
}

/// The index of the `)` that closes the `(` at `open`.
fn close(s: &[Token], open: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (i, t) in s.iter().enumerate().skip(open) {
        match t {
            Token::Punct('(') => depth += 1,
            Token::Punct(')') => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return Some(i);
                }
            }
            _ => {}
        }
    }
    None
}

/// `s` without the parentheses around all of it (`(SELECT 1)`).
fn unwrap(mut s: &[Token]) -> &[Token] {
    while s.first() == Some(&Token::Punct('(')) && close(s, 0) == Some(s.len() - 1) {
        s = &s[1..s.len() - 1];
    }
    s
}

/// The words of `s` outside every parenthesis.
fn top_words(s: &[Token]) -> Vec<&str> {
    let mut depth = 0usize;
    let mut words = Vec::new();
    for t in s {
        match t {
            Token::Punct('(') => depth += 1,
            Token::Punct(')') => depth = depth.saturating_sub(1),
            Token::Word(w) if depth == 0 => words.push(w.as_str()),
            _ => {}
        }
    }
    words
}

fn starts_statement(s: &[Token]) -> bool {
    match s.first() {
        Some(Token::Word(w)) => STATEMENT_STARTS.contains(&w.as_str()),
        Some(Token::Punct('(')) => true,
        _ => false,
    }
}

/// The highest risk of the statements in parentheses in `s`, at any depth.
fn nested(s: &[Token]) -> Option<SqlRisk> {
    let mut risk = SqlRisk::Read;
    let mut i = 0;
    while i < s.len() {
        if s[i] == Token::Punct('(') {
            let end = close(s, i)?;
            let inner = &s[i + 1..end];
            risk = risk.max(if starts_statement(inner) {
                judge(inner).0
            } else {
                nested(inner)?
            });
            i = end;
        }
        i += 1;
    }
    Some(risk)
}

/// Where the statement after a `WITH` list starts, if the list reads as one:
/// `WITH [RECURSIVE] name [(cols)] AS [NOT] [MATERIALIZED] (body) [, …]`.
fn after_with(s: &[Token]) -> Option<usize> {
    let mut i = 1;
    if s.get(i).and_then(word) == Some("RECURSIVE") {
        i += 1;
    }
    loop {
        match s.get(i)? {
            Token::Word(_) | Token::Quoted => i += 1,
            _ => return None,
        }
        if s.get(i)? == &Token::Punct('(') {
            i = close(s, i)? + 1;
        }
        if s.get(i).and_then(word) != Some("AS") {
            return None;
        }
        i += 1;
        if s.get(i).and_then(word) == Some("NOT") {
            i += 1;
        }
        if s.get(i).and_then(word) == Some("MATERIALIZED") {
            i += 1;
        }
        if s.get(i)? != &Token::Punct('(') {
            return None;
        }
        i = close(s, i)? + 1;
        if s.get(i)? == &Token::Punct(',') {
            i += 1;
            continue;
        }
        return Some(i);
    }
}

/// A `U&"…"` name or a `UESCAPE` clause: their escapes could spell any function, so the
/// classifier cannot read the name.
fn unicode_name(s: &[Token]) -> bool {
    s.iter().any(|t| word(t) == Some("UESCAPE"))
        || s.windows(3).any(|w| {
            matches!(&w[0], Token::Word(u) if u == "U")
                && w[1] == Token::Punct('&')
                && w[2] == Token::Quoted
        })
}

/// Punctuation a `(` may follow without being a call: another `(`, a comma, an operator.
fn opens_group(c: char) -> bool {
    matches!(
        c,
        '(' | ','
            | '+'
            | '-'
            | '*'
            | '/'
            | '<'
            | '>'
            | '='
            | '~'
            | '!'
            | '@'
            | '#'
            | '%'
            | '^'
            | '&'
            | '|'
            | '`'
            | '?'
    )
}

/// The risk of a statement that starts as a read: `Write` for a word that writes, a row lock or
/// a call that is not known to be pure; `Destructive` for a call through a quoted name.
fn read_risk(s: &[Token]) -> SqlRisk {
    let words: Vec<&str> = s.iter().filter_map(word).collect();
    let mut risk = SqlRisk::Read;
    if words.iter().any(|w| WRITE_WORDS.contains(w))
        // SELECT … FOR UPDATE / SHARE / NO KEY UPDATE / KEY SHARE takes row locks.
        || words
            .windows(2)
            .any(|w| w[0] == "FOR" && matches!(w[1], "UPDATE" | "SHARE" | "NO" | "KEY"))
    {
        risk = SqlRisk::Write;
    }
    for i in 0..s.len().saturating_sub(1) {
        if s[i + 1] != Token::Punct('(') {
            continue;
        }
        let before = i.checked_sub(1).map(|j| &s[j]);
        // A type's modifiers (`::numeric(10,2)`), or an alias's columns (`AS t(a, b)`).
        let after_cast = i >= 2 && s[i - 1] == Token::Punct(':') && s[i - 2] == Token::Punct(':');
        if after_cast || before.and_then(word) == Some("AS") {
            continue;
        }
        match &s[i] {
            Token::Quoted => return SqlRisk::Destructive,
            Token::Punct(c) if opens_group(*c) => {}
            // A `(` after a literal, `)`, `]`, `.` or `$`: not syntax the classifier knows, so
            // possibly a call.
            Token::Literal | Token::Punct(_) => risk = SqlRisk::Write,
            Token::Word(w) => {
                let qualified = before == Some(&Token::Punct('.'));
                if !qualified
                    && (SYNTAX_BEFORE_PAREN.contains(&w.as_str())
                        || PURE_FUNCTIONS.contains(&w.as_str()))
                {
                    continue;
                }
                risk = SqlRisk::Write;
            }
        }
    }
    risk
}

/// The risk and kind of one statement (or a statement in parentheses).
fn judge(s: &[Token]) -> (SqlRisk, String) {
    let s = unwrap(s);
    let Some(inner) = nested(s) else {
        // Unbalanced parentheses: the database will not parse it either.
        return (SqlRisk::Write, "unparseable".into());
    };
    let (own, kind) = own_risk(s);
    let unicode = if unicode_name(s) {
        SqlRisk::Destructive
    } else {
        SqlRisk::Read
    };
    (own.max(inner).max(unicode), kind)
}

fn own_risk(s: &[Token]) -> (SqlRisk, String) {
    let first = match s.first() {
        Some(Token::Word(w)) => w.as_str(),
        // `(SELECT …) UNION (SELECT …)`: the groups are judged by `nested`.
        Some(Token::Punct('(')) => return (read_risk(s), "SELECT".into()),
        _ => return (SqlRisk::Write, "unparseable".into()),
    };
    let words: Vec<&str> = s.iter().filter_map(word).collect();
    let kind = kind_of(first, words.get(1).copied());
    let has = |w: &str| words.contains(&w);
    let risk = match first {
        "WITH" => {
            // The statement after the list is judged as itself: `WITH … DELETE` is a DELETE.
            return match after_with(s) {
                Some(main) if starts_statement(&s[main..]) => judge(&s[main..]),
                // SEARCH / CYCLE, or a list that does not read: unsure.
                _ => (SqlRisk::Destructive, kind),
            };
        }
        "DROP" | "TRUNCATE" => SqlRisk::Destructive,
        "ALTER" if has("DROP") => SqlRisk::Destructive,
        // DOC-33: an UPDATE of every row is as destructive as a DELETE of every row. Only the
        // statement's own WHERE counts, not one in a subquery.
        "DELETE" | "UPDATE" if !top_words(s).contains(&"WHERE") => SqlRisk::Destructive,
        // Which rows a MERGE deletes or updates depends on its join: unsure.
        "MERGE" if has("DELETE") || has("UPDATE") => SqlRisk::Destructive,
        // EXPLAIN ANALYZE runs the statement: it is as risky as the statement, and at least Write.
        "EXPLAIN" if has("ANALYZE") || has("ANALYSE") => {
            let top = s
                .iter()
                .enumerate()
                .skip(1)
                .scan(0usize, |depth, (i, t)| {
                    let at = *depth;
                    match t {
                        Token::Punct('(') => *depth += 1,
                        Token::Punct(')') => *depth = depth.saturating_sub(1),
                        _ => {}
                    }
                    Some((i, t, at))
                })
                .find(|(_, t, depth)| {
                    *depth == 0 && word(t).is_some_and(|w| STATEMENT_STARTS.contains(&w))
                });
            match top {
                Some((i, _, _)) => judge(&s[i..]).0.max(SqlRisk::Write),
                None => SqlRisk::Destructive,
            }
        }
        _ if READ_STARTS.contains(&first) => read_risk(s),
        _ => SqlRisk::Write,
    };
    (risk, kind)
}

/// Classifies `sql`: the highest risk of its statements, how many there are, and the kind of
/// the first.
pub fn classify(sql: &str) -> Classification {
    let Some(statements) = tokenize(sql) else {
        return Classification {
            risk: SqlRisk::Write,
            statements: sql
                .split(';')
                .filter(|s| !s.trim().is_empty())
                .count()
                .max(1) as u32,
            kind: "unparseable".into(),
        };
    };
    if statements.is_empty() {
        return Classification {
            risk: SqlRisk::Write,
            statements: 0,
            kind: "empty".into(),
        };
    }
    let lower = sql.to_ascii_lowercase();
    let mut risk = if SIGNAL_FUNCTIONS.iter().any(|f| lower.contains(f)) {
        SqlRisk::Destructive
    } else {
        SqlRisk::Read
    };
    let mut kind = None;
    for statement in &statements {
        let (r, k) = judge(statement);
        risk = risk.max(r);
        kind.get_or_insert(k);
    }
    Classification {
        risk,
        statements: statements.len() as u32,
        kind: kind.unwrap_or_else(|| "empty".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn risk(sql: &str) -> SqlRisk {
        classify(sql).risk
    }

    #[test]
    fn reads() {
        for sql in [
            "select 1",
            "SELECT * FROM orders WHERE note = 'drop table x; delete'",
            "select $$delete from t$$",
            "select $q$ insert $q$, \"delete\" from t",
            "with t as (select 1) select * from t",
            "explain select * from t",
            "show server_version",
            "table orders",
            "values (1), (2)",
            "select substring('abc' from 1 for 2)",
            "-- comment\n/* nested /* comment */ */ select 1;",
            "select e'it\\'s; delete' as s",
            // Pure functions, syntax before a parenthesis, casts and alias columns.
            "select count(*), lower(name), coalesce(a, 0) from t where id in (select id from u)",
            "select cast(x as numeric(10, 2)), '1'::numeric(10,2) from t",
            "select * from t where exists (select 1) and (a or b)",
            "select row_number() over (partition by a order by b) from t",
            "select * from generate_series(1, 3) as g(n)",
            "with recursive r(n) as (select 1 union all select n + 1 from r where n < 3) select * from r",
            "(select 1) union (select 2)",
            "explain (format json) select * from t",
        ] {
            assert_eq!(risk(sql), SqlRisk::Read, "{sql}");
        }
    }

    #[test]
    fn writes_and_anything_not_provably_read_only() {
        for sql in [
            "insert into t values (1)",
            "update t set a = 1 where id = 2",
            "delete from t where id = 1",
            "with d as (delete from t where 1=1 returning *) select * from d",
            "select * into t2 from t",
            "explain analyze select * from t",
            "select * from t for update",
            "select nextval('s')",
            "begin",
            "set search_path to x",
            "create table t (a int)",
            "alter table t add column b int",
            "copy t from stdin",
            "frobnicate",
            // DOC-33 OQ 29: any other call in a read writes, as far as the classifier knows.
            "SELECT lo_unlink(1)",
            "SELECT pg_advisory_lock(1)",
            "SELECT purge_orders()",
            "select myschema.lower('x')",
            "select pg_catalog.count(*) from t",
            "select now(), set_config('standard_conforming_strings', 'off', false)",
            // A statement after WITH with its own top-level WHERE.
            "WITH x AS (SELECT 1) DELETE FROM t WHERE id IN (SELECT * FROM x)",
            "with x as (select 1) update t set a = 1 where id = 2",
            "delete from t using u where t.id = u.id",
            "merge into t using u on t.id = u.id when not matched then insert values (u.id)",
            "explain analyze select * from t where id = 1",
            "",
            "   ",
        ] {
            assert_eq!(risk(sql), SqlRisk::Write, "{sql}");
        }
    }

    #[test]
    fn destructive() {
        for sql in [
            "drop table t",
            "DROP SCHEMA s CASCADE",
            "truncate t",
            "alter table t drop column a",
            "delete from t",
            "update t set a = 1",
            "UPDATE ONLY t SET a = a + 1 RETURNING *",
            "select 1; drop table t",
            // DOC-33 OQ 29: the statement after WITH is judged as itself.
            "WITH x AS (SELECT 1) DELETE FROM t",
            "WITH x AS (SELECT 1) UPDATE t SET a = 1",
            "with a as (select 1), b as not materialized (select 2) delete from t",
            // A data-changing CTE without WHERE.
            "with d as (delete from t returning *) select * from d",
            // Only a top-level WHERE counts.
            "UPDATE t SET a = (SELECT b FROM u WHERE u.id = t.id)",
            "delete from t where_not_a_keyword",
            "delete from t using (select id from u where u.x = 1) s",
            // Functions that signal other sessions, anywhere and however written.
            "SELECT pg_terminate_backend(123)",
            "select PG_CANCEL_BACKEND(pid) from pg_stat_activity where usename = 'x'",
            "select \"pg_terminate_backend\"(1)",
            "select pg_catalog.\"pg_cancel_backend\"(1)",
            "SELECT U&\"pg\\005fterminate_backend\"(1)",
            "insert into t select * from U&\"x\"(1)",
            "do $$ begin perform pg_terminate_backend(1); end $$",
            // Unsure between Write and Destructive.
            "merge into t using u on t.id = u.id when matched then delete",
            "merge into t using u on t.id = u.id when matched then update set a = u.a",
            "with recursive r as (select 1) search depth first by a set o select * from r",
            "explain analyze delete from t",
            "explain (analyze, buffers) update t set a = 1",
        ] {
            assert_eq!(risk(sql), SqlRisk::Destructive, "{sql}");
        }
        assert_eq!(classify("drop table t").kind, "DROP TABLE");
        assert_eq!(classify("alter table t drop column a").kind, "ALTER TABLE");
        assert_eq!(classify("update t set a = 1").kind, "UPDATE");
        // The kind of a WITH is its statement's.
        assert_eq!(
            classify("WITH x AS (SELECT 1) DELETE FROM t").kind,
            "DELETE"
        );
        assert_eq!(
            classify("with t as (select 1) select * from t").kind,
            "SELECT"
        );
        // A WHERE in a string or a comment is not one.
        assert_eq!(
            risk("update t set note = 'where' -- where"),
            SqlRisk::Destructive
        );
    }

    /// Text read as PostgreSQL 17's scanner reads it (`scan.l`); each payload ran on postgres:17
    /// and was classed lower before (TSK-315 review of #511).
    #[test]
    fn text_is_read_with_postgresql_s_character_classes() {
        for sql in [
            // A dollar-quote tag of non-ASCII characters hides nothing.
            "SELECT $✓$'$✓$, lo_unlink(1), $✓$'$✓$",
            "SELECT $✓$'$✓$, pg_advisory_lock(7), $✓$'$✓$",
            // Nor does an identifier with one, before `$a$`.
            "SELECT x✓$a$, lo_unlink(1), x✓$a$",
            // A line comment ends at a carriage return too.
            "SELECT 1 -- note\r, lo_unlink(1)",
            // `1INTO` is `1` then INTO on PostgreSQL 15 and older.
            "SELECT 1INTO t2",
            "select 0xff, 1e5, 1.5e-3, 1_000 into t3",
            // A backslash escape in an E'' string.
            "select e'\\'' , lo_unlink(1) --'",
            // A `(` after a literal could be a call.
            "select 'a' (1)",
        ] {
            assert_eq!(risk(sql), SqlRisk::Write, "{sql}");
        }
        for sql in [
            "SELECT U&\"pg!005fterminate!005fbackend\" UESCAPE '!' (12345)",
            "select U&\"x\" from t",
            "select U&'d!0061t' uescape '!'",
            "WITH x AS (SELECT $✓$'$✓$), d AS (DELETE FROM t RETURNING 1), y AS (SELECT $✓$'$✓$) SELECT 1",
            "ALTER TABLE t ADD COLUMN x text DEFAULT $✓$'$✓$, DROP COLUMN y, ADD COLUMN z text DEFAULT $✓$'$✓$",
            // No-break and other Unicode spaces are identifier characters: `x\u{a0}WHERE\u{a0}y`
            // is one alias, and the DELETE has no WHERE.
            "DELETE FROM t AS x\u{a0}WHERE\u{a0}y",
            "UPDATE t AS x\u{3000}WHERE\u{3000}y SET a = 1",
        ] {
            assert_eq!(risk(sql), SqlRisk::Destructive, "{sql}");
        }
        for sql in [
            "select (1), (2)",
            "select a from t where a = (select 1) and b in ((1), (2))",
            "values (1), (2)",
            "select $$it's$$, $a1$x$a1$, a$b from t",
            "select 1 /* a /* nested */ comment */ from t",
        ] {
            assert_eq!(risk(sql), SqlRisk::Read, "{sql}");
        }
        // A whole word with a no-break space is no SELECT.
        assert_eq!(classify("SELECT\u{a0}1").kind, "OTHER");
    }

    #[test]
    fn the_kind_never_holds_a_name() {
        for (sql, kind) in [
            ("TRUNCATE payroll", "TRUNCATE"),
            ("truncate table payroll", "TRUNCATE TABLE"),
            ("drop table payroll", "DROP TABLE"),
            ("create secret_things (a int)", "CREATE"),
            (
                "alter materialized view v rename to w",
                "ALTER MATERIALIZED",
            ),
            ("frobnicate payroll", "OTHER"),
            ("rollback", "ROLLBACK"),
        ] {
            assert_eq!(classify(sql).kind, kind, "{sql}");
        }
    }

    #[test]
    fn unterminated_text_is_write() {
        for sql in ["select 'abc", "select /* x", "select $$abc", "select \"abc"] {
            let c = classify(sql);
            assert_eq!(
                (c.risk, c.kind.as_str()),
                (SqlRisk::Write, "unparseable"),
                "{sql}"
            );
        }
    }

    #[test]
    fn counts_statements() {
        assert_eq!(classify("select 1; select 2;").statements, 2);
        assert_eq!(classify("select ';'; -- x").statements, 1);
        assert_eq!(classify("").statements, 0);
        assert_eq!(classify("select 1").kind, "SELECT");
    }
}
