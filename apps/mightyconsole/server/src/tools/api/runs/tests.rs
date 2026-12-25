use serde_json::{Value, json};

use super::*;

fn run() -> ApiRun {
    ApiRun {
        id: "1".into(),
        settings: ApiRunSettings {
            environment: "dev".into(),
            name: "Checkout <flow>".into(),
            folder: None,
            requests: vec!["r1".into()],
            iterations: 1,
            data: None,
            delay_ms: 0,
            stop_on_failure: false,
            keep_bodies: false,
            keep_variables: false,
        },
        contract: None,
        state: ApiRunState::Running,
        why: None,
        started_at: 1_000,
        ended_at: Some(3_500),
        passed: 0,
        failed: 0,
        skipped: 0,
        sends: 0,
        details_dropped: 0,
        without_results: false,
        not_kept: None,
    }
}

fn row(n: u32, outcome: ApiRunOutcome) -> ApiRunRow {
    let failed = outcome == ApiRunOutcome::Failed;
    serde_json::from_value(json!({
        "n": n, "iteration": 0, "request": "r1", "name": "Pay & \"go\"", "method": "GET",
        "url": "https://x/a?b=<c>", "outcome": outcome, "status": 200, "totalMs": 1234,
        "checksPassed": u32::from(!failed), "checks": 1,
        "tests": [{ "script": { "on": "request", "event": "after" }, "name": "ok\u{1b}",
                    "outcome": if failed { "failed" } else { "passed" },
                    "error": failed.then_some("1 < 2") }],
        "rules": [], "mismatches": [],
    }))
    .unwrap()
}

fn detail(bytes: usize) -> ApiRunDetail {
    ApiRunDetail {
        data: None,
        request_line: "x".repeat(bytes),
        request_headers: Vec::new(),
        response_headers: Vec::new(),
        body_base64: None,
        console: Vec::new(),
        errors: Vec::new(),
    }
}

#[test]
fn a_large_run_drops_the_details_of_passed_requests_first() {
    use ApiRunOutcome::{Failed, Passed};
    let mut book = Book::new(run());
    for (n, outcome) in [Failed, Passed, Passed, Failed].into_iter().enumerate() {
        book.add(row(n as u32, outcome), Some(detail(1000)), 3700);
    }
    let left: Vec<u32> = book.results.details.keys().copied().collect();
    assert_eq!(left, [0, 3]);
    assert_eq!(book.run.details_dropped, 2);
    assert_eq!((book.run.passed, book.run.failed), (2, 2));

    // Then the others, then what was checked; every row stays with its counts.
    book.fit(1200);
    assert!(book.results.details.is_empty());
    assert_eq!(book.results.rows.len(), 4);
    assert!(book.results.rows.iter().all(|r| r.checks == 1));
    assert!(book.results.rows[0].tests.is_empty());
    let has = serde_json::to_vec(&book.results).unwrap().len();
    assert!(has <= 1200, "{has}");
}

#[tokio::test(start_paused = true)]
async fn a_run_waits_for_its_pace_and_ends_at_its_total() {
    let budget = Budget::new(2, 5);
    let start = Instant::now();
    let mut at = Vec::new();
    for _ in 0..5 {
        budget.take().await.unwrap();
        at.push(start.elapsed().as_secs());
    }
    assert_eq!(at, [0, 0, 60, 60, 120]);
    assert!(budget.take().await.unwrap_err().contains("at most 5"));
    assert_eq!(budget.sends(), 5);
}

#[test]
fn a_run_the_server_stopped_under_is_interrupted() {
    let run = settled(run());
    assert_eq!(run.state, ApiRunState::Interrupted);
    assert!(run.without_results);
}

#[test]
fn an_export_escapes_what_an_api_said() {
    let mut run = run();
    (run.passed, run.failed, run.state) = (1, 1, ApiRunState::Done);
    let results = Results {
        rows: vec![row(0, ApiRunOutcome::Passed), row(1, ApiRunOutcome::Failed)],
        details: [(1, detail(3))].into(),
    };
    let text = |format| {
        let (name, bytes) = export::file(&run, &results, format);
        (name, String::from_utf8(bytes).unwrap())
    };
    let (name, xml) = text(ApiRunFormat::Junit);
    assert_eq!(name, "Checkout--flow.xml");
    assert_eq!(
        xml,
        r#"<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="Checkout &lt;flow&gt;" tests="2" failures="1" skipped="0" time="2.500">
  <testsuite name="Pay &amp; &quot;go&quot; #1" tests="1" failures="0" skipped="0" errors="0" time="1.234">
    <testcase classname="Pay &amp; &quot;go&quot; #1" name="ok�" time="1.234"/>
  </testsuite>
  <testsuite name="Pay &amp; &quot;go&quot; #1" tests="1" failures="1" skipped="0" errors="0" time="1.234">
    <testcase classname="Pay &amp; &quot;go&quot; #1" name="ok�" time="1.234"><failure message="1 &lt; 2"/></testcase>
  </testsuite>
</testsuites>
"#
    );
    let (_, html) = text(ApiRunFormat::Html);
    assert!(html.contains("https://x/a?b=&lt;c&gt;") && html.contains("1 passed, 1 failed"));
    assert!(!html.contains("<script") && !html.contains("href") && !html.contains("src="));
    let (_, json) = text(ApiRunFormat::Json);
    let json: Value = serde_json::from_str(&json).unwrap();
    assert_eq!(json["rows"][1]["tests"][0]["error"], "1 < 2");
    assert_eq!(json["details"]["1"]["requestLine"], "xxx");

    // A contract run's endpoint, whose answer was not checked.
    run.contract = Some(ApiRunContract {
        version: 7,
        endpoints: 1,
        statuses: 1,
        statuses_seen: 1,
    });
    let mut one = row(0, ApiRunOutcome::Passed);
    (one.tests, one.unchecked) = (Vec::new(), Some("the body was cut".into()));
    let results = Results {
        rows: vec![one],
        ..Results::default()
    };
    let xml = String::from_utf8(export::file(&run, &results, ApiRunFormat::Junit).1).unwrap();
    assert!(
        xml.contains("name=\"GET Pay") && xml.contains("the body was cut"),
        "{xml}"
    );
}

#[test]
fn the_row_of_data_a_request_keeps_is_masked() {
    let row: Row = serde_json::from_value(json!({
        "card": "4242", "pin": "x-s3cret", "n": 7, "list": ["s3cret"]
    }))
    .unwrap();
    let kept = serde_json::to_value(masked(&row, &["s3cret".to_owned()])).unwrap();
    assert_eq!(
        kept,
        json!({ "card": "4242", "pin": "x-•••", "n": 7, "list": "[\"•••\"]" })
    );
}
