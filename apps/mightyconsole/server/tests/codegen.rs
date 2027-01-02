//! The committed `apps/mightyconsole/ui/src/gen/{api.ts,api.manifest.json}` are current
//! (Ambidex spec §2: CI fails on drift), and the procedures have the kinds, risks, timeouts and
//! agent exposure of Mightyconsole spec §2.4 and §2.7.

use std::time::Duration;

use ambidex::codegen;
use ambidex::{Agent, ProcedureKind};
use mightyconsole_server::{SCHEMA_HASH, api_info, codegen_router, generated_dir};
use security_types::Risk;
use serde_json::{Value, json};

#[test]
fn committed_artifacts_match_the_router() {
    let output =
        codegen::generate(&codegen_router(), &api_info()).unwrap_or_else(|e| panic!("{e}"));
    let stale = codegen::check(&output, &generated_dir()).unwrap_or_else(|e| panic!("{e}"));
    assert!(
        stale.is_empty(),
        "stale generated files {stale:?}; regenerate with `cargo run -p mightyconsole-rpc-gen`"
    );
    assert_eq!(output.schema_hash, *SCHEMA_HASH);
}

/// Every procedure is protected (DOC-25 §3.3.8): its permission is in the catalogue and a role,
/// follows the risk rule, and a procedure that acts on a connection checks its target.
#[test]
fn every_procedure_is_protected() {
    let output =
        codegen::generate(&codegen_router(), &api_info()).unwrap_or_else(|e| panic!("{e}"));
    let manifest: serde_json::Value = serde_json::from_str(&output.manifest_json).unwrap();
    let problems = mightyconsole_server::authz::completeness::problems(&manifest);
    assert!(problems.is_empty(), "{problems:#?}");
}

const LG_READ: &str = "langgraph.read";
const LG_WRITE: &str = "langgraph.write";
const LG_DESTROY: &str = "langgraph.destroy";

#[test]
fn the_procedures_of_the_spec() {
    let defaults = (
        Some(Duration::from_secs(30)),
        Some(Duration::from_secs(300)),
    );
    let live = (
        Some(Duration::from_secs(30)),
        Some(Duration::from_secs(12 * 3600)),
    );
    let open = (
        Some(Duration::from_secs(12 * 3600)),
        Some(Duration::from_secs(12 * 3600)),
    );
    let statements = (
        Some(Duration::from_secs(300)),
        Some(Duration::from_secs(3600)),
    );
    use ProcedureKind::{Mutation, Query, Stream, Subscription};
    let expected = [
        // The management procedures (DOC-25 §3.3.7, TSK-138).
        (
            "admin.backup.snapshot",
            Mutation,
            "admin.secrets.manage",
            Risk::Write,
            defaults,
        ),
        (
            "admin.groups.addMembers",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.groups.create",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.groups.delete",
            Mutation,
            "admin.roles.write",
            Risk::Destructive,
            defaults,
        ),
        (
            "admin.groups.list",
            Query,
            "admin.users.read",
            Risk::Read,
            defaults,
        ),
        (
            "admin.groups.removeMembers",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.groups.set",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.groups.update",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.profiles.personal",
            Query,
            "admin.users.write",
            Risk::Read,
            defaults,
        ),
        (
            "admin.profiles.transfer",
            Mutation,
            "admin.users.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.roles.create",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.roles.delete",
            Mutation,
            "admin.roles.write",
            Risk::Destructive,
            defaults,
        ),
        (
            "admin.roles.get",
            Query,
            "admin.users.read",
            Risk::Read,
            defaults,
        ),
        (
            "admin.roles.list",
            Query,
            "admin.users.read",
            Risk::Read,
            defaults,
        ),
        (
            "admin.roles.update",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.secrets.status",
            Query,
            "admin.secrets.manage",
            Risk::Read,
            defaults,
        ),
        (
            "admin.sessions.list",
            Query,
            "admin.users.read",
            Risk::Read,
            defaults,
        ),
        (
            "admin.sessions.revoke",
            Mutation,
            "admin.sessions.revoke",
            Risk::Write,
            defaults,
        ),
        (
            "admin.users.create",
            Mutation,
            "admin.users.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.users.delete",
            Mutation,
            "admin.users.write",
            Risk::Destructive,
            defaults,
        ),
        (
            "admin.users.disable",
            Mutation,
            "admin.users.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.users.enable",
            Mutation,
            "admin.users.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.users.get",
            Query,
            "admin.users.read",
            Risk::Read,
            defaults,
        ),
        (
            "admin.users.list",
            Query,
            "admin.users.read",
            Risk::Read,
            defaults,
        ),
        (
            "admin.users.resetPassword",
            Mutation,
            "admin.users.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.users.setRoles",
            Mutation,
            "admin.users.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.users.unlock",
            Mutation,
            "admin.users.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.workspaces.create",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        (
            "admin.workspaces.delete",
            Mutation,
            "admin.roles.write",
            Risk::Destructive,
            defaults,
        ),
        (
            "admin.workspaces.list",
            Query,
            "admin.users.read",
            Risk::Read,
            defaults,
        ),
        (
            "admin.workspaces.update",
            Mutation,
            "admin.roles.write",
            Risk::Write,
            defaults,
        ),
        // The API client (DOC-30 §3.11, TSK-264). Test runs a whole discovery (up to 16 fetches).
        ("api.connect", Mutation, "api.read", Risk::Read, defaults),
        // My cookie jar (TSK-266, DOC-30 OQ 24): mine, in memory.
        (
            "api.cookies.delete",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        ("api.cookies.list", Query, "api.read", Risk::Read, defaults),
        (
            "api.cookies.set",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        ("api.disconnect", Mutation, "api.read", Risk::Read, defaults),
        (
            "api.drift.clear",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        ("api.drift.list", Query, "api.read", Risk::Read, defaults),
        // My history (TSK-266, DOC-30 OQ 23).
        (
            "api.history.delete",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        ("api.history.get", Query, "api.read", Risk::Read, defaults),
        ("api.history.list", Query, "api.read", Risk::Read, defaults),
        // Open connections (TSK-422, DOC-41 §3).
        ("api.live.close", Mutation, "api.read", Risk::Read, defaults),
        (
            "api.live.endSending",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        (
            "api.live.message",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        ("api.live.openRead", Stream, "api.read", Risk::Read, open),
        ("api.live.openWrite", Stream, "api.write", Risk::Write, open),
        // My requests, settings and credentials (TSK-265): Write calls on my own rows and
        // secrets, with api.read.
        (
            "api.mine.certificate.set",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.mine.certificate.status",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.mine.secrets.remove",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.mine.secrets.set",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.mine.secrets.status",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        // Editors only, checked in the procedure (DOC-30 OQ 51, 61).
        ("api.people", Query, "api.read", Risk::Read, defaults),
        ("api.prefs.get", Query, "api.read", Risk::Read, defaults),
        ("api.prefs.set", Mutation, "api.read", Risk::Write, defaults),
        (
            "api.requests.attach",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.requests.delete",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.requests.duplicate",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.requests.export",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        ("api.requests.get", Query, "api.read", Risk::Read, defaults),
        (
            "api.requests.import",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.requests.importPostman",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        ("api.requests.list", Query, "api.read", Risk::Read, defaults),
        (
            "api.requests.move",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.requests.parseCurl",
            Mutation,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.requests.replace",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.requests.replacePreview",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.requests.save",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.requests.search",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        // A large response body in parts (TSK-266).
        ("api.response.read", Query, "api.read", Risk::Read, defaults),
        // My runs (TSK-407, DOC-39 §5).
        (
            "api.runs.cancel",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.runs.contractPlan",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.runs.delete",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        ("api.runs.detail", Query, "api.read", Risk::Read, defaults),
        ("api.runs.export", Query, "api.read", Risk::Read, defaults),
        ("api.runs.get", Query, "api.read", Risk::Read, defaults),
        ("api.runs.list", Query, "api.read", Risk::Read, defaults),
        ("api.runs.readData", Query, "api.read", Risk::Read, defaults),
        (
            "api.runs.startRead",
            Mutation,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.runs.startWrite",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        (
            "api.runs.watch",
            Subscription,
            "api.read",
            Risk::Read,
            (None, None),
        ),
        // Samples: publishing and deleting write what every reader sees (api.write); a copy
        // is a request of mine (api.read).
        (
            "api.samples.copy",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.samples.delete",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        ("api.samples.get", Query, "api.read", Risk::Read, defaults),
        ("api.samples.list", Query, "api.read", Risk::Read, defaults),
        (
            "api.samples.publish",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        (
            "api.schema.changes",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        ("api.schema.get", Query, "api.read", Risk::Read, defaults),
        (
            "api.schema.misfits",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.schema.sync",
            Mutation,
            "api.read",
            Risk::Read,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "api.schema.upload",
            Mutation,
            "api.write",
            Risk::Write,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "api.schema.versions",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.schemes.mine.delete",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        (
            "api.schemes.mine.importNetrc",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.schemes.mine.save",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        ("api.send.preview", Query, "api.read", Risk::Read, defaults),
        // Sending (TSK-266): one procedure per risk, by method (DOC-30 §3.9.3).
        (
            "api.send.read",
            Mutation,
            "api.read",
            Risk::Read,
            (
                Some(Duration::from_secs(300)),
                Some(Duration::from_secs(360)),
            ),
        ),
        (
            "api.send.write",
            Mutation,
            "api.write",
            Risk::Write,
            (
                Some(Duration::from_secs(300)),
                Some(Duration::from_secs(360)),
            ),
        ),
        // Signing in at a provider and the tokens held (TSK-412).
        (
            "api.signIn.cancel",
            Mutation,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.signIn.start",
            Mutation,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.signIn.watch",
            Subscription,
            "api.read",
            Risk::Read,
            (None, None),
        ),
        ("api.spec.changes", Query, "api.read", Risk::Read, defaults),
        ("api.spec.endpoint", Query, "api.read", Risk::Read, defaults),
        ("api.spec.index", Query, "api.read", Risk::Read, defaults),
        ("api.spec.schema", Query, "api.read", Risk::Read, defaults),
        (
            "api.spec.sync",
            Mutation,
            "api.read",
            Risk::Read,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        ("api.spec.versions", Query, "api.read", Risk::Read, defaults),
        (
            "api.test",
            Mutation,
            "api.read",
            Risk::Read,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "api.tokens.clear",
            Mutation,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.tokens.fetch",
            Mutation,
            "api.read",
            Risk::Read,
            defaults,
        ),
        ("api.tokens.status", Query, "api.read", Risk::Read, defaults),
        // My trash: my own deleted requests (TSK-395).
        (
            "api.trash.delete",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        ("api.trash.list", Query, "api.read", Risk::Read, defaults),
        (
            "api.trash.restore",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        // Files for request bodies: write only (DOC-30 OQ 68).
        (
            "api.uploads.abort",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        (
            "api.uploads.finish",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        (
            "api.uploads.part",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        (
            "api.uploads.start",
            Mutation,
            "api.write",
            Risk::Write,
            defaults,
        ),
        // My variables for all my APIs, and a dropped .env file (TSK-415).
        (
            "api.variables.importEnv",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.variables.mine.get",
            Query,
            "api.read",
            Risk::Read,
            defaults,
        ),
        (
            "api.variables.mine.set",
            Mutation,
            "api.read",
            Risk::Write,
            defaults,
        ),
        // A WSDL read into requests: it may fetch the file, so a Write call that is audited (DOC-41 §6).
        (
            "api.wsdl.read",
            Mutation,
            "api.write",
            Risk::Write,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        // A built-in account's own password and second factor (DOC-25 §3.2.6, TSK-142).
        (
            "app.account.changePassword",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        (
            "app.account.totp.begin",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        (
            "app.account.totp.confirm",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        (
            "app.account.totp.remove",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        // The destroy confirmation (DOC-25 §3.3.6, TSK-138).
        (
            "app.confirmations.confirm",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        (
            "app.confirmations.get",
            Query,
            "app.self",
            Risk::Read,
            defaults,
        ),
        (
            "app.events",
            Subscription,
            "app.read",
            Risk::Read,
            (None, None),
        ),
        ("app.info", Query, "app.read", Risk::Read, defaults),
        ("app.me", Query, "app.self", Risk::Read, defaults),
        // A person's own language (DOC-26 §3.6.1, TSK-171).
        (
            "app.preferences.set",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        ("app.sessions.list", Query, "app.self", Risk::Read, defaults),
        (
            "app.sessions.revoke",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        // Reading the audit log (DOC-25 §3.5.7, TSK-140): all under audit.read.
        ("audit.get", Query, "audit.read", Risk::Read, defaults),
        ("audit.list", Query, "audit.read", Risk::Read, defaults),
        ("audit.status", Query, "audit.read", Risk::Read, defaults),
        (
            "audit.verify",
            Query,
            "audit.read",
            Risk::Read,
            (
                Some(Duration::from_secs(300)),
                Some(Duration::from_secs(600)),
            ),
        ),
        // Databases (DOC-33, TSK-315): connect and test are audited reads. What the catalogue
        // says and my snapshots of it are reads (TSK-66).
        ("db.compare", Query, "db.read", Risk::Read, defaults),
        ("db.connect", Mutation, "db.read", Risk::Read, defaults),
        ("db.disconnect", Mutation, "db.read", Risk::Read, defaults),
        // DOC-33 §4: a plan is authorised as its statement.
        (
            "db.explain.destroy",
            Stream,
            "db.destroy",
            Risk::Destructive,
            statements,
        ),
        ("db.explain.read", Stream, "db.read", Risk::Read, statements),
        (
            "db.explain.write",
            Stream,
            "db.write",
            Risk::Write,
            statements,
        ),
        // DOC-33 §4: Read statements only, streamed as a download.
        ("db.export", Stream, "db.read", Risk::Read, statements),
        ("db.map.basemap", Query, "db.read", Risk::Read, defaults),
        // DOC-33 OQ 8: one tile of a file the operator placed, as bytes.
        (
            "db.map.basemapTile",
            Stream,
            "db.read",
            Risk::Read,
            defaults,
        ),
        ("db.map.basemaps", Query, "db.read", Risk::Read, defaults),
        // DOC-19 §5.3: a table's shapes as tiles, on sessions of their own.
        (
            "db.map.closeTable",
            Mutation,
            "db.read",
            Risk::Read,
            defaults,
        ),
        ("db.map.detect", Query, "db.read", Risk::Read, defaults),
        // DOC-33 §8: a map source, and what the server fetches of it.
        (
            "db.map.openSource",
            Mutation,
            "db.read",
            Risk::Read,
            defaults,
        ),
        (
            "db.map.openTable",
            Mutation,
            "db.read",
            Risk::Read,
            defaults,
        ),
        ("db.map.row", Query, "db.read", Risk::Read, defaults),
        ("db.map.sourceFile", Stream, "db.read", Risk::Read, defaults),
        ("db.map.tile", Stream, "db.read", Risk::Read, defaults),
        ("db.perf.activity", Query, "db.read", Risk::Read, defaults),
        (
            "db.perf.cancelBackend",
            Mutation,
            "db.destroy",
            Risk::Destructive,
            defaults,
        ),
        ("db.perf.indexes", Query, "db.read", Risk::Read, defaults),
        ("db.perf.locks", Query, "db.read", Risk::Read, defaults),
        ("db.perf.progress", Query, "db.read", Risk::Read, defaults),
        (
            "db.perf.replication",
            Query,
            "db.read",
            Risk::Read,
            defaults,
        ),
        // DOC-19 §6: until the view closes, as `app.events`.
        (
            "db.perf.sample",
            Subscription,
            "db.read",
            Risk::Read,
            (None, None),
        ),
        ("db.perf.statements", Query, "db.read", Risk::Read, defaults),
        ("db.perf.tables", Query, "db.read", Risk::Read, defaults),
        (
            "db.perf.terminateBackend",
            Mutation,
            "db.destroy",
            Risk::Destructive,
            defaults,
        ),
        ("db.query.classify", Query, "db.read", Risk::Read, defaults),
        // DOC-33 §5.2: the statement's risk selects the procedure.
        (
            "db.query.destroy",
            Stream,
            "db.destroy",
            Risk::Destructive,
            statements,
        ),
        ("db.query.read", Stream, "db.read", Risk::Read, statements),
        (
            "db.query.write",
            Stream,
            "db.write",
            Risk::Write,
            statements,
        ),
        ("db.relations", Query, "db.read", Risk::Read, defaults),
        ("db.schema.columns", Query, "db.read", Risk::Read, defaults),
        ("db.schema.schemas", Query, "db.read", Risk::Read, defaults),
        ("db.schema.tables", Query, "db.read", Risk::Read, defaults),
        (
            "db.sessions.close",
            Mutation,
            "db.read",
            Risk::Read,
            defaults,
        ),
        (
            "db.sessions.open",
            Mutation,
            "db.read",
            Risk::Read,
            defaults,
        ),
        ("db.snapshot", Mutation, "db.read", Risk::Read, defaults),
        (
            "db.snapshots.delete",
            Mutation,
            "db.read",
            Risk::Write,
            defaults,
        ),
        ("db.snapshots.list", Query, "db.read", Risk::Read, defaults),
        (
            "db.snapshots.rename",
            Mutation,
            "db.read",
            Risk::Write,
            defaults,
        ),
        ("db.test", Mutation, "db.read", Risk::Read, defaults),
        // Docker over SSH (TSK-81, spec §10.6): connect waits for SSH, the login and the ping.
        // Compose Down and Clean up (TSK-245, DOC-21 OQ 115, 116): Destructive, docker.destroy;
        // the preview is a Read of its own; Forget is a Write.
        (
            "docker.compose.cleanup",
            Mutation,
            "docker.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(300)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.compose.cleanupPreview",
            Query,
            "docker.read",
            Risk::Read,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.compose.down",
            Mutation,
            "docker.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(300)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.compose.forget",
            Mutation,
            "docker.write",
            Risk::Write,
            defaults,
        ),
        (
            "docker.compose.projects",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        // Compose Up (TSK-246, DOC-21 OQ 116, 117, 119): docker.compose.up for the checks and the
        // run; the run streams Compose's output for up to the server's 30-minute wait.
        (
            "docker.compose.up",
            Stream,
            "docker.compose.up",
            Risk::Write,
            (
                Some(Duration::from_secs(31 * 60)),
                Some(Duration::from_secs(31 * 60)),
            ),
        ),
        (
            "docker.compose.upCheck",
            Query,
            "docker.compose.up",
            Risk::Read,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.connect",
            Mutation,
            "docker.read",
            Risk::Read,
            (
                Some(Duration::from_secs(60)),
                Some(Duration::from_secs(300)),
            ),
        ),
        // Containers and events (TSK-81 batch 2b): stop and restart wait out the grace period.
        (
            "docker.containers.exec",
            Stream,
            "docker.exec",
            Risk::Write,
            live,
        ),
        (
            "docker.containers.files.download",
            Stream,
            "docker.files.read",
            Risk::Read,
            live,
        ),
        (
            "docker.containers.files.list",
            Query,
            "docker.read",
            Risk::Read,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.containers.files.read",
            Query,
            "docker.files.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.containers.inspect",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.containers.list",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.containers.logs",
            Stream,
            "docker.read",
            Risk::Read,
            live,
        ),
        (
            "docker.containers.remove",
            Mutation,
            "docker.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.containers.restart",
            Mutation,
            "docker.write",
            Risk::Write,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(720)),
            ),
        ),
        (
            "docker.containers.start",
            Mutation,
            "docker.write",
            Risk::Write,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.containers.stats",
            Stream,
            "docker.read",
            Risk::Read,
            live,
        ),
        (
            "docker.containers.stop",
            Mutation,
            "docker.write",
            Risk::Write,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(720)),
            ),
        ),
        (
            "docker.containers.top",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.disconnect",
            Mutation,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        ("docker.events", Stream, "docker.read", Risk::Read, live),
        (
            "docker.host.counts",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        ("docker.host.df", Query, "docker.read", Risk::Read, defaults),
        (
            "docker.host.info",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        // Images, volumes and networks (TSK-81 batch 3): remove is Destructive.
        (
            "docker.images.inspect",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.images.list",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.images.remove",
            Mutation,
            "docker.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.networks.inspect",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.networks.list",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.networks.remove",
            Mutation,
            "docker.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "docker.stats.watch",
            Stream,
            "docker.read",
            Risk::Read,
            live,
        ),
        ("docker.test", Mutation, "docker.read", Risk::Read, defaults),
        (
            "docker.volumes.inspect",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.volumes.list",
            Query,
            "docker.read",
            Risk::Read,
            defaults,
        ),
        (
            "docker.volumes.remove",
            Mutation,
            "docker.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        ("echo.connect", Mutation, "echo.read", Risk::Read, defaults),
        (
            "echo.disconnect",
            Mutation,
            "echo.read",
            Risk::Read,
            defaults,
        ),
        // The messaging core on the test backend (TSK-80, spec §5.8).
        (
            "echo.messages.get",
            Query,
            "echo.read",
            Risk::Read,
            defaults,
        ),
        (
            "echo.messages.produce",
            Mutation,
            "echo.write",
            Risk::Write,
            defaults,
        ),
        ("echo.messages.tail", Stream, "echo.read", Risk::Read, live),
        ("echo.ping", Query, "echo.read", Risk::Read, defaults),
        ("echo.shell", Stream, "echo.write", Risk::Write, live),
        ("echo.test", Mutation, "echo.read", Risk::Read, defaults),
        ("echo.ticks", Stream, "echo.read", Risk::Read, live),
        // Kubernetes, spec §8.5 (TSK-82 batch 1: connect and browse).
        ("k8s.connect", Mutation, "k8s.read", Risk::Read, defaults),
        ("k8s.disconnect", Mutation, "k8s.read", Risk::Read, defaults),
        ("k8s.discovery", Query, "k8s.read", Risk::Read, defaults),
        (
            "k8s.events.forObject",
            Query,
            "k8s.read",
            Risk::Read,
            defaults,
        ),
        (
            "k8s.kubeconfig.inspect",
            Query,
            "k8s.read",
            Risk::Read,
            defaults,
        ),
        ("k8s.metrics.top", Query, "k8s.read", Risk::Read, defaults),
        ("k8s.pods.exec", Stream, "k8s.exec", Risk::Write, live),
        ("k8s.pods.logs", Stream, "k8s.read", Risk::Read, live),
        (
            "k8s.resources.apply",
            Mutation,
            "k8s.write",
            Risk::Write,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "k8s.resources.delete",
            Mutation,
            "k8s.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        ("k8s.resources.get", Query, "k8s.read", Risk::Read, defaults),
        (
            "k8s.resources.list",
            Query,
            "k8s.read",
            Risk::Read,
            defaults,
        ),
        ("k8s.resources.watch", Stream, "k8s.read", Risk::Read, live),
        (
            "k8s.secrets.reveal",
            Query,
            "k8s.secrets.read",
            Risk::Read,
            defaults,
        ),
        ("k8s.test", Mutation, "k8s.read", Risk::Read, defaults),
        // TSK-82 batch 3: scale and restart (§8.4).
        (
            "k8s.workloads.restart",
            Mutation,
            "k8s.write",
            Risk::Write,
            defaults,
        ),
        (
            "k8s.workloads.scale",
            Mutation,
            "k8s.write",
            Risk::Write,
            defaults,
        ),
        // Kafka, spec §7.5 (TSK-86 batches 1 and 2).
        (
            "kafka.brokers.configs",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.cluster.describe",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.connect",
            Mutation,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        ("kafka.consume", Stream, "kafka.read", Risk::Read, live),
        (
            "kafka.disconnect",
            Mutation,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.groups.describe",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.groups.list",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.groups.previewReset",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.groups.resetOffsets",
            Mutation,
            "kafka.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "kafka.messages.get",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.produce",
            Mutation,
            "kafka.write",
            Risk::Write,
            defaults,
        ),
        (
            "kafka.registry.check",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.registry.info",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.registry.register",
            Mutation,
            "kafka.write",
            Risk::Write,
            defaults,
        ),
        (
            "kafka.registry.schema",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.registry.setCompatibility",
            Mutation,
            "kafka.write",
            Risk::Write,
            defaults,
        ),
        (
            "kafka.registry.subjects",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.registry.topicsForSubject",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.registry.versions",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.schemas.test",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        ("kafka.test", Mutation, "kafka.read", Risk::Read, defaults),
        (
            "kafka.topics.create",
            Mutation,
            "kafka.write",
            Risk::Write,
            defaults,
        ),
        (
            "kafka.topics.delete",
            Mutation,
            "kafka.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "kafka.topics.describe",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.topics.list",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        (
            "kafka.topics.offsets",
            Query,
            "kafka.read",
            Risk::Read,
            defaults,
        ),
        // LangGraph, spec §11.4.
        (
            "langgraph.assistants.get",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.assistants.graph",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        // Node statistics read many runs' checkpoints (TSK-96): a minute by default.
        (
            "langgraph.assistants.nodeStats",
            Query,
            LG_READ,
            Risk::Read,
            (
                Some(Duration::from_secs(60)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "langgraph.assistants.schemas",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.assistants.search",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        // An assistant's versions, a page of bytes (TSK-96).
        (
            "langgraph.assistants.versions",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        ("langgraph.connect", Mutation, LG_READ, Risk::Read, defaults),
        (
            "langgraph.disconnect",
            Mutation,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.runs.cancel",
            Mutation,
            LG_WRITE,
            Risk::Write,
            defaults,
        ),
        // Replies stay under the frame (TSK-108): `get` loads one run's metadata whole.
        ("langgraph.runs.get", Query, LG_READ, Risk::Read, defaults),
        ("langgraph.runs.join", Stream, LG_READ, Risk::Read, live),
        ("langgraph.runs.list", Query, LG_READ, Risk::Read, defaults),
        (
            "langgraph.runs.rollback",
            Mutation,
            LG_DESTROY,
            Risk::Destructive,
            defaults,
        ),
        ("langgraph.runs.stream", Stream, LG_WRITE, Risk::Write, live),
        (
            "langgraph.store.delete",
            Mutation,
            LG_DESTROY,
            Risk::Destructive,
            defaults,
        ),
        ("langgraph.store.get", Query, LG_READ, Risk::Read, defaults),
        (
            "langgraph.store.namespaces",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.store.put",
            Mutation,
            LG_WRITE,
            Risk::Write,
            defaults,
        ),
        (
            "langgraph.store.search",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        ("langgraph.test", Mutation, LG_READ, Risk::Read, defaults),
        (
            "langgraph.threads.create",
            Mutation,
            LG_WRITE,
            Risk::Write,
            defaults,
        ),
        (
            "langgraph.threads.delete",
            Mutation,
            LG_DESTROY,
            Risk::Destructive,
            defaults,
        ),
        (
            "langgraph.threads.get",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.threads.history",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        // One value of a checkpoint or a run as a stream, for what is over one reply (TSK-108).
        (
            "langgraph.threads.readValue",
            Stream,
            LG_READ,
            Risk::Read,
            (
                Some(Duration::from_secs(600)),
                Some(Duration::from_secs(3600)),
            ),
        ),
        (
            "langgraph.threads.search",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.threads.state",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.threads.updateState",
            Mutation,
            LG_WRITE,
            Risk::Write,
            defaults,
        ),
        // The large-state tree (TSK-96): a value kept on the server, as Temporal's payloads.
        (
            "langgraph.values.download",
            Stream,
            LG_READ,
            Risk::Read,
            (
                Some(Duration::from_secs(3600)),
                Some(Duration::from_secs(3600)),
            ),
        ),
        (
            "langgraph.values.node",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        (
            "langgraph.values.open",
            Query,
            LG_READ,
            Risk::Read,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "langgraph.values.query",
            Query,
            LG_READ,
            Risk::Read,
            defaults,
        ),
        // The messaging core, spec §5.8.
        // The lines of the connection tree (DOC-29, TSK-211).
        (
            "lines.adopt",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "lines.confirm",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "lines.fetchPac",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "lines.impact",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "lines.importRoutes",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "lines.pac",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.codecs.list",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.decode",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.encode",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.filter.check",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        // jq on a value in a worker (TSK-113, spec §5.4.1): its own deadline is at most 30 s.
        (
            "messaging.query",
            Query,
            "messaging.read",
            Risk::Read,
            (Some(Duration::from_secs(35)), Some(Duration::from_secs(35))),
        ),
        (
            "messaging.registry.set",
            Mutation,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.registry.subjects",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.registry.test",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.registry.versions",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.schemas.inspect",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.schemas.status",
            Query,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        (
            "messaging.schemas.update",
            Mutation,
            "messaging.read",
            Risk::Read,
            defaults,
        ),
        // NATS, spec §6.5 (TSK-85).
        ("nats.connect", Mutation, "nats.read", Risk::Read, defaults),
        (
            "nats.core.publish",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.core.request",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        ("nats.core.subscribe", Stream, "nats.read", Risk::Read, live),
        // Dead letters, DOC-28 §3.7, §3.8 (TSK-190).
        (
            "nats.deadLetters.deleteOriginals",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.deadLetters.list",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.deadLetters.redeliver",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.disconnect",
            Mutation,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.consumers.create",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.consumers.delete",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.js.consumers.info",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.consumers.list",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.consumers.pause",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.consumers.reset",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.js.consumers.resume",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.consumers.stepDown",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.consumers.unpin",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.consumers.update",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.counters.add",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.counters.list",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.publish",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.publishBatch",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.schedules.cancel",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.schedules.create",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.schedules.list",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.streams.browse",
            Stream,
            "nats.read",
            Risk::Read,
            live,
        ),
        (
            "nats.js.streams.create",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.streams.delete",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.js.streams.deleteMessage",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.js.streams.getMessage",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.streams.info",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.streams.list",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.js.streams.purge",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.js.streams.removePeer",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.js.streams.stepDown",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.js.streams.update",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.kv.buckets.create",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.kv.buckets.delete",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.kv.buckets.info",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.kv.buckets.list",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.kv.buckets.update",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.kv.delete",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        ("nats.kv.get", Query, "nats.read", Risk::Read, defaults),
        ("nats.kv.history", Query, "nats.read", Risk::Read, defaults),
        ("nats.kv.keys", Query, "nats.read", Risk::Read, defaults),
        (
            "nats.kv.purge",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        ("nats.kv.put", Mutation, "nats.write", Risk::Write, defaults),
        ("nats.kv.watch", Stream, "nats.read", Risk::Read, live),
        // The Monitor, DOC-28 (TSK-189).
        (
            "nats.monitor.control",
            Mutation,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        ("nats.monitor.watch", Stream, "nats.read", Risk::Read, live),
        (
            "nats.obj.addLink",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.obj.buckets.create",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.obj.buckets.delete",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.obj.buckets.info",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.obj.buckets.list",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.obj.buckets.seal",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.obj.buckets.update",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.obj.delete",
            Mutation,
            "nats.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "nats.obj.get",
            Stream,
            "nats.read",
            Risk::Read,
            (
                Some(Duration::from_secs(3600)),
                Some(Duration::from_secs(3600)),
            ),
        ),
        ("nats.obj.info", Query, "nats.read", Risk::Read, defaults),
        ("nats.obj.list", Query, "nats.read", Risk::Read, defaults),
        (
            "nats.obj.updateMetadata",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.obj.uploadAbort",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.obj.uploadFinish",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.obj.uploadPart",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        (
            "nats.obj.uploadStart",
            Mutation,
            "nats.write",
            Risk::Write,
            defaults,
        ),
        ("nats.obj.watch", Stream, "nats.read", Risk::Read, live),
        (
            "nats.schemas.test",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        ("nats.server.info", Query, "nats.read", Risk::Read, defaults),
        (
            "nats.services.discover",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.services.ping",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        (
            "nats.services.stats",
            Query,
            "nats.read",
            Risk::Read,
            defaults,
        ),
        ("nats.test", Mutation, "nats.read", Risk::Read, defaults),
        // Profiles on the server and their write-only secrets (DOC-25 §3.4.7, TSK-139).
        (
            "profiles.certificate",
            Mutation,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "profiles.create",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "profiles.delete",
            Mutation,
            "profiles.personal",
            Risk::Destructive,
            defaults,
        ),
        (
            "profiles.duplicate",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "profiles.get",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "profiles.import",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "profiles.list",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "profiles.move",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "profiles.update",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        // Proxies (DOC-23 §8.1, §9, TSK-117).
        (
            "proxies.create",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "proxies.delete",
            Mutation,
            "profiles.personal",
            Risk::Destructive,
            defaults,
        ),
        (
            "proxies.get",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "proxies.import",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "proxies.list",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "proxies.update",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        // RabbitMQ (DOC-36 §9, TSK-347, TSK-348, TSK-350): connect and test are audited reads;
        // a look at messages takes them for a moment, so it is a write; what can lose a message is
        // Destructive, and a Return, which refuses to, a write.
        (
            "rabbitmq.bindings.create",
            Mutation,
            "rabbitmq.write",
            Risk::Write,
            defaults,
        ),
        (
            "rabbitmq.bindings.delete",
            Mutation,
            "rabbitmq.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "rabbitmq.bindings.list",
            Query,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.connect",
            Mutation,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.deadLetters.queues",
            Query,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.disconnect",
            Mutation,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.exchanges.create",
            Mutation,
            "rabbitmq.write",
            Risk::Write,
            defaults,
        ),
        (
            "rabbitmq.exchanges.delete",
            Mutation,
            "rabbitmq.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "rabbitmq.exchanges.get",
            Query,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.exchanges.list",
            Query,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.messages.destinations",
            Query,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.messages.discard",
            Mutation,
            "rabbitmq.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "rabbitmq.messages.get",
            Stream,
            "rabbitmq.write",
            Risk::Write,
            statements,
        ),
        (
            "rabbitmq.messages.move",
            Mutation,
            "rabbitmq.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "rabbitmq.messages.moveAll",
            Stream,
            "rabbitmq.destroy",
            Risk::Destructive,
            (
                Some(Duration::from_secs(3600)),
                Some(Duration::from_secs(12 * 3600)),
            ),
        ),
        (
            "rabbitmq.messages.publish",
            Mutation,
            "rabbitmq.write",
            Risk::Write,
            (
                Some(Duration::from_secs(60)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "rabbitmq.messages.return",
            Mutation,
            "rabbitmq.write",
            Risk::Write,
            (
                Some(Duration::from_secs(120)),
                Some(Duration::from_secs(300)),
            ),
        ),
        (
            "rabbitmq.messages.returnAll",
            Stream,
            "rabbitmq.write",
            Risk::Write,
            (
                Some(Duration::from_secs(3600)),
                Some(Duration::from_secs(12 * 3600)),
            ),
        ),
        (
            "rabbitmq.queues.create",
            Mutation,
            "rabbitmq.write",
            Risk::Write,
            defaults,
        ),
        (
            "rabbitmq.queues.delete",
            Mutation,
            "rabbitmq.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "rabbitmq.queues.get",
            Query,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.queues.list",
            Query,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "rabbitmq.queues.purge",
            Mutation,
            "rabbitmq.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "rabbitmq.test",
            Mutation,
            "rabbitmq.read",
            Risk::Read,
            defaults,
        ),
        (
            "secrets.remove",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "secrets.set",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "secrets.status",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        // SSH hosts (DOC-23 §4.3, TSK-144).
        (
            "sshHosts.create",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "sshHosts.delete",
            Mutation,
            "profiles.personal",
            Risk::Destructive,
            defaults,
        ),
        (
            "sshHosts.get",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "sshHosts.import",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "sshHosts.list",
            Query,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "sshHosts.move",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "sshHosts.test",
            Mutation,
            "profiles.personal",
            Risk::Read,
            defaults,
        ),
        (
            "sshHosts.update",
            Mutation,
            "profiles.personal",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.activities.cancel",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.activities.count",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.activities.describe",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.activities.list",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.activities.start",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.activities.terminate",
            Mutation,
            "temporal.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "temporal.connect",
            Mutation,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.disconnect",
            Mutation,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.info",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.namespaces.describe",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.namespaces.list",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.namespaces.searchAttributes",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        // Large payloads kept on the server (TSK-92): the download streams for up to an hour.
        (
            "temporal.payload.download",
            Stream,
            "temporal.read",
            Risk::Read,
            (
                Some(Duration::from_secs(3600)),
                Some(Duration::from_secs(3600)),
            ),
        ),
        (
            "temporal.payload.node",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.payload.query",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.schedules.backfill",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.schedules.create",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.schedules.delete",
            Mutation,
            "temporal.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "temporal.schedules.describe",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.schedules.list",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.schedules.matchingTimes",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.schedules.pause",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.schedules.runs",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.schedules.trigger",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.schedules.unpause",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.schedules.update",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.taskQueues.describe",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.test",
            Mutation,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.testCodec",
            Mutation,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workers.list",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.cancel",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.workflows.count",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.describe",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.downloadHistory",
            Stream,
            "temporal.read",
            Risk::Read,
            (
                Some(Duration::from_secs(3600)),
                Some(Duration::from_secs(3600)),
            ),
        ),
        (
            "temporal.workflows.followHistory",
            Stream,
            "temporal.read",
            Risk::Read,
            live,
        ),
        (
            "temporal.workflows.history",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.list",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.query",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.rawEvent",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.relations",
            Query,
            "temporal.read",
            Risk::Read,
            defaults,
        ),
        (
            "temporal.workflows.reset",
            Mutation,
            "temporal.destroy",
            Risk::Destructive,
            defaults,
        ),
        (
            "temporal.workflows.signal",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.workflows.start",
            Mutation,
            "temporal.write",
            Risk::Write,
            defaults,
        ),
        (
            "temporal.workflows.terminate",
            Mutation,
            "temporal.destroy",
            Risk::Destructive,
            defaults,
        ),
        ("term.resize", Mutation, "term.write", Risk::Write, defaults),
        ("term.signal", Mutation, "term.write", Risk::Write, defaults),
        ("term.write", Mutation, "term.write", Risk::Write, defaults),
        // Vaults (DOC-40 §9.1, TSK-417): their names, my own logins, and a check that says only
        // whether a reference can be read.
        ("vaults.check", Mutation, "api.read", Risk::Read, defaults),
        ("vaults.forget", Mutation, "app.self", Risk::Read, defaults),
        ("vaults.list", Query, "app.self", Risk::Read, defaults),
        (
            "vaults.login.remove",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        (
            "vaults.login.set",
            Mutation,
            "app.self",
            Risk::Write,
            defaults,
        ),
        (
            "vaults.login.status",
            Query,
            "app.self",
            Risk::Read,
            defaults,
        ),
        // Workspaces (DOC-27 §3.5, TSK-168): workspaces.manage on the workspace, held by its
        // admins and tenant administrators through the Authorizer's hook.
        (
            "workspaces.assignments.set",
            Mutation,
            "workspaces.manage",
            Risk::Write,
            defaults,
        ),
        (
            "workspaces.directory",
            Query,
            "workspaces.manage",
            Risk::Read,
            defaults,
        ),
        ("workspaces.get", Query, "app.read", Risk::Read, defaults),
        ("workspaces.mine", Query, "app.read", Risk::Read, defaults),
        (
            "workspaces.setAdmins",
            Mutation,
            "workspaces.manage",
            Risk::Write,
            defaults,
        ),
        (
            "workspaces.update",
            Mutation,
            "workspaces.manage",
            Risk::Write,
            defaults,
        ),
    ];
    let mut procedures = codegen_router().procedures();
    procedures.sort_by(|a, b| a.name.cmp(&b.name));
    let names: Vec<&str> = procedures.iter().map(|m| m.name.as_str()).collect();
    assert_eq!(names, expected.map(|row| row.0));
    for (meta, (name, kind, perm, risk, timeouts)) in procedures.iter().zip(expected) {
        assert_eq!(meta.kind, kind, "{name}");
        assert_eq!(meta.perm.as_str(), perm, "{name}");
        assert_eq!(meta.risk, risk, "{name}");
        assert_eq!(
            meta.agent,
            Agent::Hidden,
            "{name}: every procedure is hidden"
        );
        assert_eq!((meta.timeout_default, meta.timeout_max), timeouts, "{name}");
        assert!(!meta.log_input, "{name}: inputs are never logged");
    }
    let redact = |name: &str| {
        procedures
            .iter()
            .find(|m| m.name == name)
            .unwrap()
            .redact
            .clone()
    };
    assert_eq!(redact("term.write"), ["data"]);
    // Passwords and codes never reach the audit digest or a log.
    assert_eq!(redact("app.account.changePassword"), ["current", "new"]);
    assert_eq!(redact("app.account.totp.confirm"), ["code"]);
    assert_eq!(redact("app.account.totp.remove"), ["current"]);
    // My credentials for an API (DOC-30 §3.11).
    assert_eq!(redact("api.mine.secrets.set"), ["value"]);
    // A message sent into an open connection (DOC-41 §3).
    assert_eq!(redact("api.live.message"), ["text", "answers"]);
    assert_eq!(redact("vaults.login.set"), ["token", "roleId", "secretId"]);
    assert_eq!(
        redact("api.mine.certificate.set"),
        ["files.keyPem", "files.pfx", "files.passphrase"]
    );
    assert_eq!(
        redact("profiles.certificate"),
        ["keyPem", "pfx", "passphrase"]
    );
    // A send's header values, cookie values and body; method, environment, path and query stay
    // (DOC-30 §3.9.4, OQ 5).
    for send in ["api.send.read", "api.send.write"] {
        assert_eq!(
            redact(send),
            [
                "answers",
                "request.variables",
                "request.headers.value",
                "request.params[in=header|cookie].value",
                "request.body.text",
                "request.body.form.value",
                "request.body.graphql.query",
                "request.body.graphql.variables",
                "request.body.graphql.initPayload",
                "request.websocket.messages.text",
                "request.scripts.before",
                "request.scripts.after",
            ]
        );
    }
    // The rows of a run's data file (DOC-39 §5), and the answers to its questions (DOC-40 §4.5).
    assert_eq!(redact("api.runs.readData"), ["data.text"]);
    for run in ["startRead", "startWrite"] {
        assert_eq!(redact(&format!("api.runs.{run}")), ["data.text", "answers"]);
    }
    // Dropped files may hold passwords.
    for read in ["api.variables.importEnv", "api.schemes.mine.importNetrc"] {
        assert_eq!(redact(read), ["text"]);
    }
    // No connect takes a secret (DOC-25 §3.4.7): the server opens the stored profile's.
    for tool in [
        "echo",
        "nats",
        "temporal",
        "docker",
        "langgraph",
        "db",
        "rabbitmq",
    ] {
        assert!(redact(&format!("{tool}.connect")).is_empty(), "{tool}");
    }
    // Secret values given to the profile procedures never reach the digest or a log.
    // So do a Reached from's secret command variables (DOC-29) and its PAC file's password.
    assert_eq!(
        redact("profiles.create"),
        ["secrets", "line.env.value", "line.pac.password"]
    );
    assert_eq!(
        redact("profiles.update"),
        ["secrets", "line.env.value", "line.pac.password"]
    );
    assert_eq!(
        redact("profiles.import"),
        ["secrets", "line.env.value", "line.pac.password"]
    );
    for name in [
        "sshHosts.create",
        "sshHosts.update",
        "sshHosts.test",
        "sshHosts.import",
    ] {
        assert_eq!(
            redact(name),
            ["secrets", "line.env.value", "line.pac.password"],
            "{name}"
        );
    }
    for name in ["proxies.create", "proxies.update", "proxies.import"] {
        assert_eq!(
            redact(name),
            ["password", "line.env.value", "line.pac.password"],
            "{name}"
        );
    }
    for name in ["profiles.move", "sshHosts.move"] {
        assert_eq!(
            redact(name),
            ["line.env.value", "line.pac.password"],
            "{name}"
        );
    }
    assert_eq!(redact("secrets.set"), ["value"]);
    // Test codec takes the form's draft, as Test connection does.
    assert_eq!(
        redact("temporal.testCodec"),
        [
            "draft.secrets",
            "draft.line.env.value",
            "draft.line.pac.password"
        ]
    );
    // Test connection's draft secrets are used for the call only (DOC-25 §3.4.7).
    for tool in [
        "echo",
        "nats",
        "temporal",
        "docker",
        "langgraph",
        "rabbitmq",
    ] {
        assert_eq!(
            redact(&format!("{tool}.test")),
            [
                "draft.secrets",
                "draft.line.env.value",
                "draft.line.pac.password"
            ],
            "{tool}"
        );
    }
    // A registry's secrets: typed in the form's draft for a test, else opened on the server.
    assert_eq!(
        redact("messaging.registry.test"),
        [
            "draft.secrets",
            "draft.line.env.value",
            "draft.line.pac.password"
        ]
    );
    assert!(redact("messaging.registry.set").is_empty());
}

/// The secret-field rule (DOC-25 §3.4.7, TSK-139): a connect takes only the stored profile's id,
/// never a secret; every secret field of a tool's profile is one the secret store knows
/// (`profiles::spec`), and the connect profile the server builds sends each of them to the tool
/// (`profiles::connect`) under the authentication that uses it. A secret field that is not routed
/// through the store fails here. Docker's TCP client key waits for Docker over TCP (DOC-23).
#[test]
fn every_secret_field_goes_through_the_secret_store() {
    use mightyconsole_server::profiles::connect::{View, connect_profile};
    use mightyconsole_server::profiles::spec::SPECS;
    use mightyconsole_server::secrets::Secret;
    let output =
        codegen::generate(&codegen_router(), &api_info()).unwrap_or_else(|e| panic!("{e}"));
    let manifest: Value = serde_json::from_str(&output.manifest_json).unwrap();
    // The settings under which each secret is used (one authentication at a time).
    let presets = |tool: &str| -> Vec<Value> {
        match tool {
            "nats" => vec![
                json!({ "auth": "userPassword", "tls": { "enabled": true }, "schemaRegistry": { "url": "https://r", "auth": "basic" } }),
                json!({ "auth": "token", "schemaRegistry": { "url": "https://r", "auth": "bearer" } }),
                json!({ "auth": "nkey" }),
                json!({ "auth": "creds" }),
            ],
            "temporal" => vec![json!({
                "tls": { "enabled": true },
                "codec": { "enabled": true, "endpoint": "https://c" },
                "externalStorage": { "enabled": true, "bucket": "b" },
            })],
            "kafka" => vec![
                json!({ "security": "SASL_SSL", "schemaRegistry": { "url": "https://r", "auth": "basic" } }),
                json!({ "schemaRegistry": { "url": "https://r", "auth": "bearer" } }),
            ],
            "docker" => vec![
                json!({ "auth": "privateKey" }),
                json!({ "auth": "password" }),
            ],
            "api" => vec![
                json!({ "spec": { "link": "https://a/docs", "credential": "basic" }, "schema": { "credential": "basic" } }),
            ],
            "db" => vec![
                json!({ "tls": { "enabled": true } }),
                json!({ "kind": "map" }),
            ],
            "rabbitmq" => vec![json!({ "managementUrl": "https://mq" })],
            _ => vec![json!({})],
        }
    };
    for spec in &SPECS {
        let name = format!("{}.connect", spec.tool);
        let connect = manifest["procedures"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == json!(name))
            .unwrap_or_else(|| panic!("{name}"));
        // Kubernetes also names the context of the kubeconfig to open (DOC-21 §8.5).
        let wanted: &[&str] = if spec.tool == "k8s" {
            &["context", "profileId"]
        } else {
            &["profileId"]
        };
        assert_eq!(
            input_fields_of(&manifest, connect),
            wanted,
            "{}.connect takes the stored profile's id only",
            spec.tool
        );
        let secrets: std::collections::BTreeMap<String, Secret> = spec
            .secrets
            .iter()
            .map(|f| {
                let value = match *f {
                    "headerValues" => format!("X-Secret: {f}"),
                    _ => format!("secret:{f}"),
                };
                ((*f).to_owned(), Secret::new(value.into_bytes()))
            })
            .collect();
        let mut sent = std::collections::BTreeSet::new();
        for fields in presets(spec.tool) {
            let view = View {
                id: Some("P1"),
                name: "n",
                fields: &fields,
                extras: &json!({}),
                secrets: &secrets,
            };
            let text = connect_profile(spec.tool, &view).unwrap().to_string();
            for f in spec.secrets {
                if text.contains(&format!("secret:{f}"))
                    || text.contains(&format!("\"value\":\"{f}\""))
                {
                    sent.insert(*f);
                }
            }
        }
        let wanted: std::collections::BTreeSet<&str> = spec
            .secrets
            .iter()
            .copied()
            .filter(|f| !(spec.tool == "docker" && *f == "tls.clientKeyPem"))
            .collect();
        assert_eq!(
            sent, wanted,
            "{}: the secrets its connect profile sends",
            spec.tool
        );
    }
}

/// Every call that carries a secret from the browser has a budget (TSK-141): Test connection's
/// draft tests the smaller one, and only `term.write` (keystrokes) is left out.
#[test]
fn every_procedure_that_carries_a_secret_has_a_budget() {
    use mightyconsole_server::authz::limits::{Budget, UNCOUNTED};
    let procedures = codegen_router().procedures();
    let mut tests: Vec<&str> = procedures
        .iter()
        .filter(|m| Budget::of(m) == Some(Budget::Test))
        .map(|m| m.name.as_str())
        .collect();
    tests.sort_unstable();
    assert_eq!(
        tests,
        [
            "api.test",
            "db.test",
            "docker.test",
            "echo.test",
            "k8s.test",
            "kafka.test",
            "langgraph.test",
            "messaging.registry.test",
            "nats.test",
            "rabbitmq.test",
            "sshHosts.test",
            "temporal.test",
            "temporal.testCodec",
        ]
    );
    for meta in &procedures {
        if !meta.redact.is_empty() {
            assert!(
                Budget::of(meta).is_some() || UNCOUNTED.contains(&meta.name.as_str()),
                "{} carries a secret and has no budget",
                meta.name
            );
        }
    }
    assert_eq!(UNCOUNTED, ["term.write"]);
    let mut sends: Vec<&str> = procedures
        .iter()
        .filter(|m| Budget::of(m) == Some(Budget::Send))
        .map(|m| m.name.as_str())
        .collect();
    sends.sort_unstable();
    assert_eq!(
        sends,
        ["api.live.message", "api.send.read", "api.send.write"]
    );
}

/// The top-level input fields of a procedure in the manifest.
fn input_fields_of(manifest: &Value, procedure: &Value) -> Vec<String> {
    let input = &procedure["input"];
    let schema = match input["$ref"].as_str() {
        Some(r) => &manifest["$defs"][r.rsplit('/').next().unwrap()],
        None => input,
    };
    let mut out: Vec<String> = schema["properties"]
        .as_object()
        .map(|p| p.keys().cloned().collect())
        .unwrap_or_default();
    out.sort();
    out
}
