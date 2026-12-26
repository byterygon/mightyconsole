//! A run's results as a file (DOC-39 §5.3): JSON, JUnit XML, or one page of HTML with no script
//! and no link. The results are masked already.

use std::fmt::Write as _;

use serde_json::json;

use super::{ApiRun, ApiRunFormat, ApiRunOutcome, ApiRunRow, Results};
use crate::core::script::TestOutcome;

/// The name and the bytes of `run` in `format`.
pub fn file(run: &ApiRun, results: &Results, format: ApiRunFormat) -> (String, Vec<u8>) {
    let safe: String = run
        .settings
        .name
        .chars()
        .map(|c| if c.is_alphanumeric() { c } else { '-' })
        .collect();
    let safe = match safe.trim_matches('-') {
        "" => "run",
        name => name,
    };
    let (end, text) = match format {
        ApiRunFormat::Json => (
            "json",
            serde_json::to_string_pretty(
                &json!({ "run": run, "rows": results.rows, "details": results.details }),
            )
            .unwrap_or_default(),
        ),
        ApiRunFormat::Junit => ("xml", junit(run, &results.rows)),
        ApiRunFormat::Html => ("html", html(run, &results.rows)),
    };
    (format!("{safe}.{end}"), text.into_bytes())
}

/// `text` for XML and HTML, in an element or a quoted attribute. XML 1.0 has no place for most
/// control characters: they become U+FFFD.
fn escaped(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '\n' | '\t' => out.push(c),
            c if c.is_control() || matches!(c, '\u{fffe}' | '\u{ffff}') => out.push('\u{fffd}'),
            c => out.push(c),
        }
    }
    out
}

/// What was checked on one request: a name, how it went and why.
fn checks(row: &ApiRunRow) -> Vec<(String, TestOutcome, String)> {
    let said = |e: &Option<String>| e.clone().unwrap_or_default();
    let tests = row
        .tests
        .iter()
        .map(|t| (t.name.clone(), t.outcome, said(&t.error)));
    let rules = row.rules.iter().map(|r| {
        let failed = r.passed == Some(false) || r.error.is_some();
        let name = match &r.variable {
            Some(name) => format!("rule {}: set {name}", r.index + 1),
            None => format!("rule {}", r.index + 1),
        };
        let why = r.error.clone().unwrap_or_else(|| r.actual.clone());
        match failed {
            true => (name, TestOutcome::Failed, why),
            false => (name, TestOutcome::Passed, String::new()),
        }
    });
    let spec = row.mismatches.iter().map(|m| {
        let name = format!("the spec: {}", m.path);
        (name, TestOutcome::Failed, m.message.clone())
    });
    let unchecked = row.unchecked.iter();
    let unchecked = unchecked.map(|why| ("the spec".to_owned(), TestOutcome::Skipped, why.clone()));
    let mut out: Vec<_> = tests.chain(rules).chain(spec).chain(unchecked).collect();
    // The request itself: a failure of its own, or nothing was checked on it.
    if row.error.is_some() || out.is_empty() {
        let outcome = match row.outcome {
            ApiRunOutcome::Passed => TestOutcome::Passed,
            ApiRunOutcome::Failed => TestOutcome::Failed,
            ApiRunOutcome::Skipped => TestOutcome::Skipped,
        };
        out.insert(0, ("the request".to_owned(), outcome, said(&row.error)));
    }
    out
}

fn junit(run: &ApiRun, rows: &[ApiRunRow]) -> String {
    let count = |all: &[(String, TestOutcome, String)], o| {
        all.iter().filter(|(_, outcome, _)| *outcome == o).count()
    };
    let seconds = |ms: u64| format!("{}.{:03}", ms / 1000, ms % 1000);
    let (mut suites, mut total) = (String::new(), [0; 3]);
    for row in rows {
        let all = checks(row);
        let counts = [
            all.len(),
            count(&all, TestOutcome::Failed),
            count(&all, TestOutcome::Skipped),
        ];
        total.iter_mut().zip(counts).for_each(|(t, n)| *t += n);
        // An endpoint's path alone can stand for several.
        let name = match run.contract {
            Some(_) => format!("{} {}", row.method, row.name),
            None => format!("{} #{}", row.name, row.iteration + 1),
        };
        let name = escaped(&name);
        let time = seconds(row.total_ms.unwrap_or(0));
        let _ = writeln!(
            suites,
            "  <testsuite name=\"{name}\" tests=\"{}\" failures=\"{}\" skipped=\"{}\" errors=\"0\" \
             time=\"{time}\">",
            counts[0], counts[1], counts[2]
        );
        for (n, (check, outcome, why)) in all.iter().enumerate() {
            // The time is the request's: one of its cases has it.
            let time = if n == 0 { &time } else { "0.000" };
            let _ = write!(
                suites,
                "    <testcase classname=\"{name}\" name=\"{}\" time=\"{time}\"",
                escaped(check)
            );
            let why = escaped(why);
            let _ = match outcome {
                TestOutcome::Passed => writeln!(suites, "/>"),
                TestOutcome::Failed => {
                    writeln!(suites, "><failure message=\"{why}\"/></testcase>")
                }
                TestOutcome::Skipped => {
                    writeln!(suites, "><skipped message=\"{why}\"/></testcase>")
                }
            };
        }
        suites.push_str("  </testsuite>\n");
    }
    format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<testsuites name=\"{}\" tests=\"{}\" \
         failures=\"{}\" skipped=\"{}\" time=\"{}\">\n{suites}</testsuites>\n",
        escaped(&run.settings.name),
        total[0],
        total[1],
        total[2],
        seconds(run.ended_at.unwrap_or(run.started_at) - run.started_at),
    )
}

fn html(run: &ApiRun, rows: &[ApiRunRow]) -> String {
    let mut body = String::new();
    for row in rows {
        let outcome = match row.outcome {
            ApiRunOutcome::Passed => "Passed",
            ApiRunOutcome::Failed => "Failed",
            ApiRunOutcome::Skipped => "Skipped",
        };
        let status = row.status.map_or(String::new(), |s| s.to_string());
        let time = row.total_ms.map_or(String::new(), |ms| format!("{ms} ms"));
        let mut failed = String::new();
        for (check, _, why) in checks(row)
            .iter()
            .filter(|(_, o, _)| *o == TestOutcome::Failed)
        {
            let _ = write!(failed, "<div>{}: {}</div>", escaped(check), escaped(why));
        }
        let _ = writeln!(
            body,
            "<tr class=\"{outcome}\"><td>{}</td><td>{} {}<div class=\"u\">{}</div>{failed}</td>\
             <td>{outcome}</td><td>{status}</td><td>{time}</td></tr>",
            row.iteration + 1,
            escaped(&row.method),
            escaped(&row.name),
            escaped(&row.url),
        );
    }
    format!(
        "<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\
         <meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'\">\
         <title>{name}</title><style>\
         body{{font:14px/1.5 system-ui,sans-serif;margin:2rem;color-scheme:light dark}}\
         table{{border-collapse:collapse;width:100%}}\
         td,th{{text-align:left;vertical-align:top;padding:.4rem .8rem;border-bottom:1px solid #8884}}\
         .u{{opacity:.7;word-break:break-all}}.Failed td:nth-child(3){{color:#c50f1f;font-weight:600}}\
         </style></head><body><h1>{name}</h1><p>{} passed, {} failed, {} skipped</p>\n\
         <table><thead><tr><th>Iteration</th><th>Request</th><th>Result</th><th>Status</th>\
         <th>Time</th></tr></thead><tbody>\n{body}</tbody></table></body></html>\n",
        run.passed,
        run.failed,
        run.skipped,
        name = escaped(&run.settings.name),
    )
}
