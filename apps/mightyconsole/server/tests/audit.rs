//! The audit log through the real server (DOC-25 §3.5, TSK-137): what a session leaves in
//! `DATA/audit`, that it verifies, that it holds digests and no values, that a sensitive read
//! and a Write fail closed when the log cannot be written while an ordinary read does not, that
//! a tampered log refuses the start, and that the sensitive reads are the ones the spec names.

use std::sync::Arc;

use crate::support::{config, log_settled, start_durable_configured, start_with_durable_audit};
use ambidex::Code;
use audit_jsonl::{UnavailableAuditSink, read_records, verify};
use mightyconsole_server::audit::{audit_dir, log_path};
use mightyconsole_server::{Server, StartError, StartOptions, codegen_router};
use security_types::{AuditDecision, AuditRecord, AuditSink, Outcome, Risk};
use serde_json::json;

const SECRET: &str = "hunter2-do-not-log";
const PAYLOAD: &str = "a message body that must stay out of the log";

fn actions(records: &[AuditRecord]) -> Vec<(String, Outcome)> {
    records
        .iter()
        .map(|r| (r.entry.action.name.clone(), r.entry.outcome.clone()))
        .collect()
}

#[tokio::test]
async fn a_session_leaves_the_calls_the_spec_lists_and_never_a_value() {
    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;

    // An ordinary read: not recorded.
    tab.call(1, "app.info", json!({})).await;
    tab.result(1).await;
    // A sensitive read (stored credentials are used) and a Write.
    tab.call(
        2,
        "echo.connect",
        json!({ "profile": { "name": "lab", "token": SECRET } }),
    )
    .await;
    let conn = tab.result(2).await["connId"].as_str().unwrap().to_owned();
    tab.call(
        3,
        "echo.messages.produce",
        json!({ "connId": conn, "value": { "codec": "utf8", "text": PAYLOAD } }),
    )
    .await;
    tab.result(3).await;
    // An ordinary read of the message topic: not recorded.
    tab.call(4, "echo.ping", json!({ "connId": conn, "text": "hi" }))
        .await;
    tab.result(4).await;
    tab.disconnect().await;
    log_settled(&path).await;
    t.server.shutdown().await.unwrap();

    let report = verify(&path).expect("the log verifies");
    let records = read_records(&path).unwrap();
    assert_eq!(report.records, records.len());
    assert!(report.unfinished.is_empty(), "{:?}", report.unfinished);
    let seen = actions(&records);
    let names: Vec<&str> = seen.iter().map(|(n, _)| n.as_str()).collect();
    assert_eq!(names.first(), Some(&"server.start"));
    assert_eq!(names.last(), Some(&"server.stop"));
    // Each recorded call has its admission, then its completion, under one correlation id. Only
    // the admission is written before the call runs (DOC-25 §3.5.2); the completion is written
    // once the answer frame is sent (Ambidex §8, Open question 26 item 11), so the next call's
    // admission may come before it: the test compares each call's own pair, not the interleaving.
    let calls: Vec<(usize, &AuditRecord)> = records
        .iter()
        .enumerate()
        .filter(|(_, r)| r.entry.action.name.starts_with("echo."))
        .collect();
    let mut recorded: Vec<&str> = Vec::new();
    for (i, started) in calls
        .iter()
        .filter(|(_, r)| r.entry.outcome == Outcome::Started)
    {
        let name = started.entry.action.name.as_str();
        let done: Vec<usize> = calls
            .iter()
            .filter(|(_, r)| {
                r.entry.correlation_id == started.entry.correlation_id
                    && r.entry.outcome != Outcome::Started
            })
            .map(|(j, _)| *j)
            .collect();
        assert_eq!(done.len(), 1, "{name} has one completion");
        assert!(done[0] > *i, "{name}: Started before its completion");
        assert_eq!(records[done[0]].entry.outcome, Outcome::Success, "{name}");
        assert_eq!(records[done[0]].entry.action.name, name);
        recorded.push(name);
    }
    assert_eq!(
        calls.len(),
        2 * recorded.len(),
        "every entry belongs to a pair"
    );
    // Admissions are written in the order the calls arrive: produce was sent after connect answered.
    assert_eq!(
        recorded,
        ["echo.connect", "echo.messages.produce"],
        "only the sensitive read and the Write are recorded, not echo.ping"
    );
    assert!(
        !names.contains(&"app.info"),
        "an ordinary read is not recorded"
    );

    // The principal chain, tenant, session, correlation id, risk, decision, duration.
    let connect_done = &records
        .iter()
        .find(|r| r.entry.action.name == "echo.connect" && r.entry.outcome == Outcome::Success)
        .unwrap()
        .entry;
    assert_eq!(connect_done.risk, Risk::Read);
    assert_eq!(connect_done.decision, AuditDecision::Allow);
    assert!(connect_done.duration_ms.is_some());
    assert!(!connect_done.correlation_id.is_empty());
    assert_eq!(
        connect_done.principal_chain[0].kind,
        security_types::PrincipalKind::Human
    );
    assert!(!connect_done.principal_chain[0].session.as_str().is_empty());
    assert_eq!(
        connect_done.tenant.as_str(),
        "default",
        "the server's auth.tenant"
    );
    let detail = serde_json::to_value(&connect_done.detail).unwrap();
    assert_eq!(detail, json!({ "tool": "echo" }));
    let produce = records
        .iter()
        .find(|r| r.entry.action.name == "echo.messages.produce")
        .unwrap();
    assert_eq!(produce.entry.risk, Risk::Write);

    // Digests, never values: neither the secret nor the message appears anywhere in the file,
    // and two connects that differ only in the secret share a digest (it covers the redacted input).
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains(SECRET), "a secret reached the log");
    assert!(!text.contains(PAYLOAD), "a message body reached the log");
}

#[tokio::test]
async fn the_digest_does_not_depend_on_the_secret() {
    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    // Test connection's draft secrets are redacted before the digest (connect takes none).
    for (id, token) in [(1, "one"), (2, "two")] {
        tab.call(
            id,
            "echo.test",
            json!({ "draft": { "name": "lab", "fields": {}, "secrets": { "token": token } } }),
        )
        .await;
        tab.result(id).await;
    }
    tab.disconnect().await;
    log_settled(&path).await;
    t.server.shutdown().await.unwrap();
    let digests: Vec<String> = read_records(&path)
        .unwrap()
        .iter()
        .filter(|r| r.entry.action.name == "echo.test" && r.entry.outcome == Outcome::Success)
        .map(|r| r.entry.input_digest.to_string())
        .collect();
    assert_eq!(digests.len(), 2);
    assert_eq!(digests[0], digests[1]);
}

#[tokio::test]
async fn without_a_writable_log_writes_and_sensitive_reads_are_refused_and_other_reads_run() {
    let options = StartOptions {
        audit_sink: Some(Arc::new(UnavailableAuditSink("disk full".into())) as Arc<dyn AuditSink>),
        ..StartOptions::default()
    };
    let t = start_with_durable_audit(options).await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    // A sensitive read (Test connection of the caller's own draft): refused, nothing ran.
    tab.call(
        1,
        "echo.test",
        json!({ "draft": { "fields": {}, "secrets": {} } }),
    )
    .await;
    let err = tab.error(1, Code::Unavailable).await;
    assert!(err.retryable);
    // An ordinary read still works.
    tab.call(2, "app.info", json!({})).await;
    tab.result(2).await;
    tab.disconnect().await;
    t.server.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_tampered_log_refuses_the_start_and_names_the_file() {
    let t = start_with_durable_audit(StartOptions::default()).await;
    let dir = t._dir.path().to_path_buf();
    let path = log_path(&dir);
    t.server.shutdown().await.unwrap();
    assert!(verify(&path).is_ok());
    let text = std::fs::read_to_string(&path).unwrap();
    std::fs::write(&path, text.replacen("server.start", "server.stopx", 1)).unwrap();
    let Err(err) = Server::start_with(config(&dir, None), StartOptions::default()).await else {
        panic!("a tampered log must not start");
    };
    // Found by the checks made before anything is opened (DOC-25 §3.6.2), with the others.
    assert!(matches!(err, StartError::Preflight(_)), "{err}");
    let message = err.to_string();
    assert!(message.contains("audit log"), "{message}");
    assert!(message.contains("audit-000000000001.jsonl"), "{message}");
    // A server with no data directory has nowhere to write: also refused.
    let mut no_data = config(&dir, None);
    no_data.data = None;
    let Err(err) = Server::start_with(no_data, StartOptions::default()).await else {
        panic!("no data directory, no log, no start");
    };
    assert!(matches!(err, StartError::Preflight(_)), "{err}");
    assert!(err.to_string().contains("no data directory"), "{err}");
}

/// The sensitive reads are the ones DOC-25 §3.5.2 names (and §3.4.7's `<tool>.test`, Test
/// connection with a draft): the classification is on the procedure, and this is the one place a
/// change to the list shows up.
#[test]
fn the_sensitive_reads_are_the_ones_the_spec_names() {
    let router = codegen_router();
    let mut marked: Vec<String> = router
        .procedures()
        .iter()
        .filter(|m| m.audit == ambidex::AuditMode::Always)
        .map(|m| m.name.clone())
        .collect();
    marked.sort();
    assert_eq!(
        marked,
        [
            // Reading the log is itself recorded (DOC-25 §3.5.7, TSK-140).
            "api.connect",
            // An open connection, also one that only reads (DOC-41 §3, TSK-422).
            "api.live.openRead",
            // An export that keeps a finding on purpose is audited (DOC-30 §3.17.7, TSK-267).
            "api.requests.export",
            // A run's results leave as a file; a run that only reads is recorded as its sends are
            // (DOC-39 §9.1, TSK-407).
            "api.runs.export",
            "api.runs.startRead",
            // A schema is asked for with the API's stored credential (DOC-41 §8.1, TSK-428).
            "api.schema.sync",
            // A send that reads is recorded too (DOC-30 §3.9.4, TSK-266); one that writes is by
            // its risk.
            "api.send.read",
            "api.signIn.cancel",
            "api.signIn.start",
            "api.spec.sync",
            "api.test",
            "api.tokens.clear",
            "api.tokens.fetch",
            "audit.get",
            "audit.list",
            // Databases (DOC-33): opening a connection, a query tab's session (it releases the
            // password and decides the access mode, Open question 33) and Test connection.
            "db.connect",
            // A download (DOC-33 §6).
            "db.export",
            // A map source is opened with its stored headers (DOC-33 §8).
            "db.map.openSource",
            "db.map.openTable",
            "db.sessions.open",
            "db.test",
            // It runs commands on the host as the login (DOC-21 Open question 116, TSK-246).
            "docker.compose.upCheck",
            "docker.connect",
            "docker.containers.files.download",
            "docker.containers.files.read",
            "docker.test",
            "echo.connect",
            "echo.test",
            "k8s.connect",
            // A Secret's values (DOC-21 Open question 76).
            "k8s.secrets.reveal",
            "k8s.test",
            "kafka.connect",
            "kafka.test",
            "langgraph.connect",
            "langgraph.test",
            "langgraph.values.download",
            "messaging.registry.test",
            "nats.connect",
            "nats.obj.get",
            "nats.test",
            // RabbitMQ (DOC-36 §8): opening a connection and Test connection.
            "rabbitmq.connect",
            "rabbitmq.test",
            // The SSH host form's Test, as Test connection (TSK-144).
            "sshHosts.test",
            "temporal.connect",
            "temporal.payload.download",
            "temporal.test",
            "temporal.workflows.downloadHistory",
            // Whether a reference to a vault can be read (DOC-40 §9.1).
            "vaults.check",
            // A workspace's directory search (DOC-27 OQ 11).
            "workspaces.directory",
        ]
    );
    // Nothing that writes is marked (a Write is recorded by its risk), and every marked
    // procedure is a Read.
    for meta in router.procedures() {
        if meta.audit == ambidex::AuditMode::Always {
            assert_eq!(meta.risk, Risk::Read, "{}", meta.name);
        }
    }
    // Every `<tool>.connect` is marked: stored credentials are used.
    for meta in router.procedures() {
        if meta.name.ends_with(".connect") {
            assert_eq!(meta.audit, ambidex::AuditMode::Always, "{}", meta.name);
        }
    }
}

// ---- audit verify and rotation through the real binary and server -----------------------------

/// A session that makes many audited writes with 1 KiB segments, so the log has many files.
async fn a_log_of_many_segments() -> (tempfile::TempDir, std::path::PathBuf) {
    let t = start_durable_configured(StartOptions::default(), |config| {
        config.audit.policy.segment_bytes = 3_000;
    })
    .await;
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let conn = tab.connect(1).await;
    for i in 0..30u32 {
        let id = 10 + i;
        tab.call(
            id,
            "echo.messages.produce",
            json!({ "connId": conn, "value": { "codec": "utf8", "text": format!("m{i}") } }),
        )
        .await;
        tab.result(id).await;
    }
    tab.disconnect().await;
    let dir = audit_dir(t._dir.path());
    // The directory outlives the server: copy it, as an operator copies a log to check it.
    t.server.shutdown().await.unwrap();
    let copy = tempfile::tempdir().unwrap();
    let target = copy.path().join("audit");
    std::fs::create_dir_all(&target).unwrap();
    for file in std::fs::read_dir(&dir).unwrap() {
        let file = file.unwrap();
        std::fs::copy(file.path(), target.join(file.file_name())).unwrap();
    }
    (copy, target)
}

fn run_verify(args: &[&std::ffi::OsStr]) -> (i32, String, String) {
    let out = std::process::Command::new(env!("CARGO_BIN_EXE_mightyconsole-server"))
        .arg("audit")
        .arg("verify")
        .args(args)
        .env_remove("MIGHTYCONSOLE_DATA")
        .output()
        .unwrap();
    (
        out.status.code().unwrap(),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

#[tokio::test]
async fn audit_verify_passes_on_a_log_of_many_segments_and_names_each_kind_of_break() {
    let (copy, audit) = a_log_of_many_segments().await;
    let files = audit_jsonl::segment_files(&audit).unwrap();
    assert!(files.len() >= 4, "many segments: {files:?}");
    let data = copy.path();
    let ok = run_verify(&["--data".as_ref(), data.as_os_str()]);
    assert_eq!(ok.0, 0, "{ok:?}");
    assert!(ok.1.contains("audit log intact"), "{}", ok.1);
    assert!(ok.1.contains("checkpoint: not checked"), "{}", ok.1);
    // The files themselves, given by name.
    let by_name: Vec<&std::ffi::OsStr> = files.iter().map(|f| f.as_os_str()).collect();
    assert_eq!(run_verify(&by_name).0, 0);

    // An unfinished last line is reported, not a break (DOC-25 OQ 37).
    let newest = files.last().unwrap();
    let whole = std::fs::read_to_string(newest).unwrap();
    std::fs::write(newest, format!("{whole}{{\"seq\":")).unwrap();
    let torn = run_verify(&["--data".as_ref(), data.as_os_str()]);
    assert_eq!(torn.0, 0, "{torn:?}");
    assert!(
        torn.1.contains("the last line is unfinished (7 byte(s)"),
        "{}",
        torn.1
    );
    std::fs::write(newest, &whole).unwrap();

    // An edited line: exit 1, naming the file, line and seq. Which record a segment starts with
    // depends on the sizes of those before it, so the edited line is looked up, not assumed.
    let second = &files[1];
    let original = std::fs::read_to_string(second).unwrap();
    let (index, line) = original
        .lines()
        .enumerate()
        .find(|(_, l)| l.contains("\"risk\":\"Write\""))
        .expect("a write in the second segment");
    let record: serde_json::Value = serde_json::from_str(line).unwrap();
    let place = format!("line {}, seq {}: edited", index + 1, record["seq"]);
    std::fs::write(
        second,
        original.replacen("\"risk\":\"Write\"", "\"risk\":\"Read\"", 1),
    )
    .unwrap();
    let edited = run_verify(&["--data".as_ref(), data.as_os_str()]);
    assert_eq!(edited.0, 1, "{edited:?}");
    assert!(edited.2.contains("BROKEN"), "{}", edited.2);
    assert!(
        edited
            .2
            .contains(second.file_name().unwrap().to_str().unwrap()),
        "{}",
        edited.2
    );
    assert!(edited.2.contains(&place), "{place}: {}", edited.2);
    std::fs::write(second, &original).unwrap();

    // A deleted line.
    let kept: Vec<&str> = original
        .lines()
        .enumerate()
        .filter(|(i, _)| *i != 1)
        .map(|(_, l)| l)
        .collect();
    std::fs::write(second, kept.join("\n") + "\n").unwrap();
    let deleted = run_verify(&["--data".as_ref(), data.as_os_str()]);
    assert_eq!(deleted.0, 1);
    assert!(deleted.2.contains("deleted"), "{}", deleted.2);
    std::fs::write(second, &original).unwrap();

    // A missing segment: a gap across a file boundary.
    std::fs::remove_file(&files[2]).unwrap();
    let gap = run_verify(&["--data".as_ref(), data.as_os_str()]);
    assert_eq!(gap.0, 1);
    assert!(
        gap.2.contains("gap") && gap.2.contains("segment is missing"),
        "{}",
        gap.2
    );

    // Nothing to verify at all is a usage error. (A log cut at its end is a valid shorter chain:
    // verify says the end is not checked; the crate's tests pin that.)
    let empty = tempfile::tempdir().unwrap();
    assert_eq!(
        run_verify(&["--data".as_ref(), empty.path().as_os_str()]).0,
        2
    );
}

#[tokio::test]
async fn the_server_rotates_its_log_and_a_new_chain_follows_a_broken_one() {
    let t = start_durable_configured(StartOptions::default(), |config| {
        config.audit.policy.segment_bytes = 3_000;
    })
    .await;
    let dir = t._dir.path().to_path_buf();
    let browser = t.browser().await;
    let mut tab = t.tab(&browser).await;
    let conn = tab.connect(1).await;
    for i in 0..20u32 {
        tab.call(
            10 + i,
            "echo.messages.produce",
            json!({ "connId": conn, "value": { "codec": "utf8", "text": "x" } }),
        )
        .await;
        tab.result(10 + i).await;
    }
    tab.disconnect().await;
    t.server.shutdown().await.unwrap();
    let segments = audit_jsonl::segment_files(&audit_dir(&dir)).unwrap();
    assert!(segments.len() >= 3, "rotated: {segments:?}");
    assert!(
        audit_jsonl::check_files(&segments).is_ok(),
        "across segments"
    );

    // Break it; the server refuses to start, naming the file; with the flag it starts a new chain.
    let last = segments.last().unwrap();
    let text = std::fs::read_to_string(last).unwrap();
    std::fs::write(
        last,
        text.replacen("server.stop", "server.stopx", 1).replacen(
            "\"risk\":\"Write\"",
            "\"risk\":\"Read\"",
            1,
        ),
    )
    .unwrap();
    let broken_text = std::fs::read_to_string(last).unwrap();
    assert_ne!(text, broken_text);
    let Err(err) = Server::start_with(config(&dir, None), StartOptions::default()).await else {
        panic!("a broken log must not start");
    };
    assert!(matches!(err, StartError::Preflight(_)), "{err}");
    assert!(err.to_string().contains("audit log"), "{err}");
    // The way past is named, with what it costs (DOC-25 OQ 37 (i)).
    assert!(err.to_string().contains("--audit-new-chain"), "{err}");
    assert!(err.to_string().contains("no longer checks"), "{err}");

    let mut again = config(&dir, None);
    again.audit.new_chain = true;
    let server = Server::start_with(again, StartOptions::default())
        .await
        .expect("starts on a new chain");
    server.shutdown().await.unwrap();
    let moved: Vec<_> = std::fs::read_dir(audit_dir(&dir))
        .unwrap()
        .filter_map(Result::ok)
        .filter(|e| e.file_name().to_string_lossy().starts_with("broken-"))
        .collect();
    assert_eq!(moved.len(), 1, "the old log moved to broken-<utc>/");
    let now = audit_jsonl::segment_files(&audit_dir(&dir)).unwrap();
    let records: Vec<AuditRecord> = now
        .iter()
        .flat_map(|f| {
            std::fs::read_to_string(f)
                .unwrap()
                .lines()
                .map(|l| serde_json::from_str::<AuditRecord>(l).unwrap())
                .collect::<Vec<_>>()
        })
        .collect();
    assert_eq!(records[0].seq, 0);
    assert_eq!(records[0].entry.action.name, "audit.new_chain");
    let detail = serde_json::to_value(&records[0].entry.detail).unwrap();
    assert_eq!(
        detail["moved_to"],
        moved[0].file_name().to_string_lossy().as_ref()
    );
    // The test's account (`human:account:test-<n>`) has no account record, so this start also
    // removes what it owned (auth.account.leftovers) before server.start.
    let after: Vec<&str> = records[1..]
        .iter()
        .map(|r| r.entry.action.name.as_str())
        .filter(|name| *name != "auth.account.leftovers")
        .collect();
    assert_eq!(after[0], "server.start");
    assert!(audit_jsonl::check_files(&now).is_ok());
}

/// DOC-33 OQ 71: a stop closes the open connections and waits for the completions of the calls it
/// ended, so none is lost with the process; `server.stop` and the checkpoint come after them.
#[tokio::test]
async fn a_stop_keeps_the_completion_of_a_call_in_progress() {
    let t = start_with_durable_audit(StartOptions::default()).await;
    let path = log_path(t._dir.path());
    let mut tab = t.tab(&t.browser().await).await;
    let conn = tab.connect(1).await;
    tab.call(
        2,
        "echo.shell",
        json!({ "connId": conn, "terminalId": "term-1" }),
    )
    .await;
    tab.chunk(2).await;
    let started = std::time::Instant::now();
    t.server.shutdown().await.unwrap();
    assert!(started.elapsed() < std::time::Duration::from_secs(5));

    // Read at once: what is written later would be lost with the process.
    let records = read_records(&path).unwrap();
    let shell: Vec<&Outcome> = records
        .iter()
        .filter(|r| r.entry.action.name == "echo.shell")
        .map(|r| &r.entry.outcome)
        .collect();
    assert!(
        matches!(shell[..], [Outcome::Started, Outcome::Error { code }] if code == "Cancelled"),
        "{shell:?}"
    );
    assert!(verify(&path).unwrap().unfinished.is_empty());
    let last = records.last().unwrap();
    assert_eq!(last.entry.action.name, "server.stop");
    let checkpoint = audit_jsonl::checkpoint::read(&audit_dir(t._dir.path()))
        .unwrap()
        .expect("a checkpoint");
    assert_eq!(checkpoint.seq, last.seq);
}

/// A log whose completions take a while to write.
struct SlowCompletions(security_types::MemoryAuditLog);

impl AuditSink for SlowCompletions {
    fn append(
        &self,
        entry: security_types::AuditEntry,
    ) -> security_types::BoxFuture<'_, Result<(), security_types::AuditError>> {
        Box::pin(async move {
            if entry.is_completion() && entry.action.name == "db.connect" {
                tokio::time::sleep(std::time::Duration::from_millis(400)).await;
            }
            self.0.append(entry).await
        })
    }
}

/// Calls that do not stop within their grace are dropped, and only then start to write their
/// completions, on other threads: the stop waits for those too.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stop_keeps_the_completions_of_calls_it_had_to_drop() {
    let log = Arc::new(SlowCompletions(security_types::MemoryAuditLog::new()));
    let t = crate::support::start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    // A database that accepts connections and never answers: db.connect does not heed its cancel.
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = silent.local_addr().unwrap().port();
    let mut tab = t.tab(&t.browser().await).await;
    let profile = tab
        .store_profile(
            "db",
            "silent",
            json!({ "engine": "postgresql", "host": "127.0.0.1", "port": port,
                    "database": "postgres", "user": "app", "tls": { "enabled": false } }),
            json!({ "password": SECRET }),
        )
        .await;
    const CALLS: usize = 10;
    let mut held = Vec::new();
    for id in 1..=CALLS as u32 {
        tab.call(id, "db.connect", json!({ "profileId": profile }))
            .await;
        held.push(silent.accept().await.unwrap());
    }
    t.server.shutdown().await.unwrap();

    let entries = log.0.entries();
    let stop = entries
        .iter()
        .position(|e| e.action.name == "server.stop")
        .expect("server.stop");
    let completed = entries[..stop]
        .iter()
        .filter(|e| e.action.name == "db.connect" && e.is_completion())
        .count();
    assert_eq!(completed, CALLS, "completions before server.stop");
}

/// A clean stop returns once the store is closed, so the same directory can be started again at
/// once: work already on a blocking thread (the health check's, here a slow one) cannot be
/// aborted, and holds the store until it ends.
#[tokio::test]
async fn a_stopped_server_has_let_go_of_its_store() {
    let t = start_durable_configured(StartOptions::default(), |_| {}).await;
    let dir = t._dir.path().to_path_buf();
    let store = Arc::clone(t.server.store());
    let slow = tokio::task::spawn_blocking(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        drop(store);
    });
    t.server.shutdown().await.unwrap();
    let server = Server::start_with(config(&dir, None), StartOptions::default())
        .await
        .expect("starts again at once");
    server.shutdown().await.unwrap();
    slow.await.unwrap();
}

/// DOC-25 OQ 37: a last line that a full disk or a power cut left unfinished no longer stops the
/// start. The start cuts it and records the cut, and the log verifies.
#[tokio::test]
async fn an_unfinished_last_line_is_cut_at_the_start_and_recorded() {
    let t = start_durable_configured(StartOptions::default(), |_| {}).await;
    let dir = t._dir.path().to_path_buf();
    t.server.shutdown().await.unwrap();
    let last = audit_jsonl::segment_files(&audit_dir(&dir))
        .unwrap()
        .pop()
        .unwrap();
    let mut text = std::fs::read_to_string(&last).unwrap();
    text.push_str("{\"seq\":99,\"prev_hash\":\"00");
    std::fs::write(&last, &text).unwrap();

    let server = Server::start_with(config(&dir, None), StartOptions::default())
        .await
        .expect("starts after cutting the unfinished line");
    server.shutdown().await.unwrap();
    let files = audit_jsonl::segment_files(&audit_dir(&dir)).unwrap();
    assert!(audit_jsonl::check_files(&files).is_ok());
    let records: Vec<AuditRecord> = files
        .iter()
        .flat_map(|f| read_records(f).unwrap())
        .collect();
    let cut: Vec<&AuditRecord> = records
        .iter()
        .filter(|r| r.entry.action.name == "audit.torn_tail")
        .collect();
    assert_eq!(cut.len(), 1);
    let detail = serde_json::to_value(&cut[0].entry.detail).unwrap();
    assert_eq!(detail["bytes"], "25");
}

/// DOC-25 OQ 37 (h): while writes are refused (here a log over its size), `healthz` answers 503
/// without the reason, and administrators read the reason in `audit.status`.
#[tokio::test]
async fn healthz_says_when_writes_are_refused_and_nothing_more() {
    let t = start_durable_configured(StartOptions::default(), |config| {
        config.audit.policy.max_bytes = 1;
    })
    .await;
    let mut health = t.http("/healthz", crate::support::HOST, None).await;
    // The watcher looks every 5 s.
    for _ in 0..150 {
        if health.status == 503 {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        health = t.http("/healthz", crate::support::HOST, None).await;
    }
    assert_eq!((health.status, health.body.trim()), (503, "writes refused"));
}

/// Opening a table's map is recorded with the names of the schema and the table, and no value of a
/// row; what the map then reads is not recorded.
#[tokio::test]
async fn an_opened_table_map_is_recorded_by_its_table() {
    use crate::db_catalogue::{ask, connected, done, my_profile, on};
    let Some(c) = crate::db::cluster() else {
        return;
    };
    let own = crate::db_table_map::gis(
        c,
        "mc_map_audit",
        &[
            "CREATE TABLE plots (id text PRIMARY KEY, g geometry(Point, 4326))",
            "INSERT INTO plots VALUES ('hidden-value', 'SRID=4326;POINT(1 1)')",
        ],
    )
    .await;
    if own.is_none() {
        return;
    }
    let log = Arc::new(security_types::MemoryAuditLog::new());
    let t = crate::support::start_with(
        None,
        StartOptions {
            audit_sink: Some(Arc::clone(&log) as Arc<dyn AuditSink>),
            ..StartOptions::default()
        },
    )
    .await;
    let mut tab = t.tab(&t.browser().await).await;
    let profile = my_profile(&mut tab, "maps", on(c, "mc_map_audit")).await;
    let conn = connected(&mut tab, &profile).await;
    let input = json!({ "connId": conn, "schema": "public", "table": "plots" });
    let map = done(&mut tab, "db.map.openTable", input).await["mapId"].clone();
    let input = json!({ "connId": conn, "mapId": map, "key": ["hidden-value"] });
    done(&mut tab, "db.map.row", input).await;
    let input = json!({ "connId": conn, "schema": "public", "table": "gone" });
    ask(&mut tab, "db.map.openTable", input).await;

    crate::support::completions_written(|| Some(log.entries())).await;
    let entries = log.entries();
    let named: Vec<Vec<_>> = entries
        .iter()
        .filter(|e| e.action.name == "db.map.openTable" && e.is_completion())
        .map(|e| {
            let detail = e.detail.iter().flat_map(|d| d.iter());
            detail
                .filter(|(k, _)| matches!(*k, "schema" | "table"))
                .collect()
        })
        .collect();
    let of = |table| vec![("schema", "public"), ("table", table)];
    assert_eq!(named, [of("plots"), of("gone")]);
    assert!(!format!("{entries:?}").contains("hidden-value"));
}
