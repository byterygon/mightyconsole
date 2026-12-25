//! The data file of a run (DOC-39 §5.1): CSV with a header row, or a JSON array of objects. A
//! CSV's values are text; JSON's keep their type.

use std::collections::BTreeMap;

use serde_json::Value;

pub type Row = BTreeMap<String, Value>;

pub const MAX_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_ROWS: usize = 1000;

/// The rows of `text`; `json`: by the file's name.
pub fn rows(text: &str, json: bool) -> Result<Vec<Row>, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let rows = match json {
        true => serde_json::from_str::<Vec<Row>>(text)
            .map_err(|e| format!("the file is not a JSON array of objects: {e}"))?,
        false => csv(text)?,
    };
    match rows.len() {
        0 => Err("the file has no rows".to_owned()),
        n if n > MAX_ROWS => Err(format!("the file has {n} rows, at most {MAX_ROWS}")),
        _ => Ok(rows),
    }
}

/// RFC 4180, with `\n` line ends too; blank lines are left out.
fn csv(text: &str) -> Result<Vec<Row>, String> {
    let mut lines: Vec<Vec<String>> = Vec::new();
    let (mut line, mut field) = (Vec::new(), String::new());
    let (mut quoted, mut was_quoted) = (false, false);
    let mut chars = text.chars().peekable();
    loop {
        let c = chars.next();
        if quoted {
            match c {
                Some('"') if chars.peek() == Some(&'"') => {
                    chars.next();
                    field.push('"');
                }
                Some('"') => quoted = false,
                Some(c) => field.push(c),
                None => return Err(format!("row {}: a quote is not closed", lines.len())),
            }
            continue;
        }
        match c {
            Some('"') if field.is_empty() && !was_quoted => (quoted, was_quoted) = (true, true),
            Some('\r') if matches!(chars.peek(), Some('\n') | None) => {}
            Some(',') => {
                line.push(std::mem::take(&mut field));
                was_quoted = false;
            }
            Some('\n') | None => {
                if !line.is_empty() || !field.is_empty() || was_quoted {
                    line.push(std::mem::take(&mut field));
                    lines.push(std::mem::take(&mut line));
                }
                was_quoted = false;
                if c.is_none() {
                    break;
                }
                if lines.len() > MAX_ROWS + 1 {
                    return Err(format!("the file has more than {MAX_ROWS} rows"));
                }
            }
            Some(c) => field.push(c),
        }
    }
    let mut lines = lines.into_iter();
    let header: Vec<String> = lines
        .next()
        .unwrap_or_default()
        .iter()
        .map(|h| h.trim().to_owned())
        .collect();
    if let Some(n) = header.iter().position(String::is_empty) {
        return Err(format!("column {} has no name", n + 1));
    }
    if let Some(name) = (1..header.len()).find(|n| header[..*n].contains(&header[*n])) {
        return Err(format!("two columns are named {}", header[name]));
    }
    lines
        .enumerate()
        .map(|(n, line)| match line.len() == header.len() {
            true => Ok(header
                .iter()
                .cloned()
                .zip(line.into_iter().map(Value::String))
                .collect()),
            false => Err(format!(
                "row {} has {} columns, the header has {}",
                n + 1,
                line.len(),
                header.len()
            )),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn csv_rows(text: &str) -> Value {
        json!(rows(text, false).unwrap())
    }

    #[test]
    fn a_csv_with_quotes_blank_lines_and_a_byte_order_mark() {
        let text = "\u{feff}card, amount \r\n4242,\"1,50\"\r\n\r\n\"a \"\"b\"\"\nc\",\n\"\",x";
        assert_eq!(
            csv_rows(text),
            json!([{ "card": "4242", "amount": "1,50" },
                   { "card": "a \"b\"\nc", "amount": "" },
                   { "card": "", "amount": "x" }])
        );
        assert_eq!(csv_rows("a\n\"\"\n"), json!([{ "a": "" }]));
    }

    #[test]
    fn a_csv_that_cannot_be_read_says_where() {
        let wrong = |text: &str| rows(text, false).unwrap_err();
        assert_eq!(
            wrong("a,b\n1,2\n3"),
            "row 2 has 1 columns, the header has 2"
        );
        assert_eq!(wrong("a,\"b\n1,2"), "row 0: a quote is not closed");
        assert_eq!(wrong("a,a\n1,2"), "two columns are named a");
        assert_eq!(wrong("a,\n1,2"), "column 2 has no name");
        assert_eq!(wrong("a,b\n"), "the file has no rows");
        assert_eq!(wrong(""), "the file has no rows");
        assert!(wrong(&format!("a\n{}", "1\n".repeat(1001))).contains("1000"));
    }

    #[test]
    fn json_keeps_its_types() {
        let got = rows(r#"[{"n": 1, "on": true, "o": {"a": null}}]"#, true).unwrap();
        assert_eq!(
            json!(got),
            json!([{ "n": 1, "on": true, "o": { "a": null } }])
        );
        assert!(rows(r#"{"n": 1}"#, true).unwrap_err().contains("array"));
        assert!(rows("[1]", true).is_err());
        assert!(rows("[]", true).unwrap_err().contains("no rows"));
    }
}
