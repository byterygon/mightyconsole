// TSK-61 and DOC-33 §9: the Databases tool's acceptance checklist, DOC-18 §14 re-worded for
// Mightyconsole (web build, server-side connections, roles and audit of DOC-25), against the lab's
// `db` profile (PostgreSQL 17 with TLS from the lab's CA, 1,000,000 rows) and `routes` (the SSH
// host). Each item is proved by the server tests that pin its rule, the UI's jsdom tests, the data
// grid's own tests, and the lab walk (`acceptance/db-walk.mts`: an administrator's and a viewer's
// Chrome, directly and behind the SSH host). The walk writes the web performance budget's numbers
// to `db-perf.json` in the evidence; no wall-clock threshold fails a run.
//
// Not carried over from §14, with no counterpart in Mightyconsole (DOC-33): the desktop rows, the
// OS keychain, Plugin Host grants and their approval dialog, grant expiry, a pinned certificate
// (a connection pins a CA only), and the §9 keys Mightyconsole does not have (row limit, Export,
// Connect/disconnect, its own New query tab key; F5 is Alt+Shift+R).
//
// Part of §14 and not checked here: the other rows of the §9 key table one by one in a browser; axe
// in a real browser on every screen in light, dark, compact and comfortable; a correlation id on the
// tree's schema and column errors (a tree row is one line, shared by every tool).
//
// The server tests that need PostgreSQL run with BYTERYGON_REQUIRE_POSTGRES: without initdb (or
// BYTERYGON_PG_EXTERNAL) they fail instead of passing without a database.
//
// Run `pnpm --filter @byterygon/mightyconsole acceptance db --lab-up --strict`.
import { type Checklist, cargo, command, manual, vitest } from "../checklist.mts";

const walk = command("the lab walk: an administrator and a viewer, directly and behind the SSH host", ["node", "apps/mightyconsole/acceptance/db-walk.mts", "{server}", "{evidence}"], { requires: ["node"] });

/** A server test that returns early without PostgreSQL: here that is a failure, never a pass. */
const pg = (filter: string) => cargo(filter, { env: { BYTERYGON_REQUIRE_POSTGRES: "1" } });

/** A server test against the lab's database (the `lab-tests` feature): it has PostGIS. */
const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });

export default {
  id: "db",
  task: "TSK-61",
  title: "Databases: PostgreSQL through the server, with roles, confirmation and audit",
  builtWhen: "apps/mightyconsole/server/src/tools/db",
  lab: ["db", "routes"],
  items: [
    {
      id: "layout",
      text: "The database crates stay permissive and no permissive crate or package depends on the product: the licence checks pass.",
      checks: [
        command("check-licenses", ["node", "scripts/check-licenses.mjs"]),
        command("cargo deny: licences, bans, sources", ["cargo", "deny", "check", "licenses", "bans", "sources"], { requires: ["cargo-deny"] }),
      ],
    },
    {
      id: "procedures",
      text: "Every db procedure of DOC-33 has the stated kind, permission, risk and exposure; the generated TypeScript and manifest are current.",
      checks: [cargo("the_procedures_of_the_spec"), cargo("committed_artifacts_match_the_router"), cargo("every_procedure_is_protected")],
    },
    {
      id: "web",
      text: "The server serves the UI and /rpc/ws over TLS with its Host allowlist, origin check, session and CSP; a signed-in browser runs a query and receives Arrow chunks over the WebSocket, and asks no other host.",
      lab: true,
      checks: [
        cargo("the_page_signed_out_and_signed_in_with_its_headers"),
        cargo("every_answer_carries_the_browser_rules"),
        cargo("the_upgrade_needs_the_host_the_origin_the_cookie_and_the_token"),
        pg("statements_run_by_their_risk_in_the_caller_s_access_mode_and_are_audited"),
        walk,
      ],
    },
    {
      id: "connect",
      text: "A PostgreSQL connection is added to the connection tree and tested, connects directly and behind an SSH host, lists schemas, tables and columns, and runs a query whose rows arrive as an Arrow stream; a refused way is refused before anything is sent and names its hop.",
      lab: true,
      checks: [walk, vitest("test/db.test.tsx", "connect reads the schemas"), vitest("test/db.test.tsx", "Test connection"), cargo("a_refused_line_is_refused_before_anything_is_sent_and_names_its_hop"), cargo("only_its_target_and_purposes_are_opened")],
    },
    {
      id: "profile",
      text: "A profile is checked when it is saved; its secrets stay with their server, go when its way or target changes, and are removed with it; a viewer uses a shared profile whose password they never see.",
      checks: [
        cargo("a_record_is_checked_when_it_is_saved"),
        cargo("db_secrets_stay_with_their_server"),
        cargo("a_viewer_uses_a_shared_profile_whose_password_they_never_see"),
        vitest("test/network.test.tsx", "a connection's own way takes its password"),
      ],
    },
    {
      id: "password",
      text: "The password is stored only in the server's secret store: not in a profile, the audit log, the server's output or any procedure's answer.",
      lab: true,
      checks: [
        cargo("no_seeded_secret_leaves_the_server_anywhere"),
        cargo("connect_and_test_are_audited_with_the_profile_and_never_the_password"),
        cargo("the_login_is_handed_out_once_and_only_for_its_profile"),
        walk,
      ],
    },
    {
      id: "tls",
      text: "TLS is on for a new connection and checked against the profile's CA, with no fallback to plaintext; turning it off warns, and the connection is marked Unencrypted.",
      lab: true,
      checks: [
        pg("tls_is_checked_against_the_profile_and_a_wrong_password_is_auth"),
        cargo("with_tls_on_nothing_but_the_ssl_request_goes_in_the_clear"),
        vitest("test/db.test.tsx", "a new connection uses TLS"),
        walk,
      ],
    },
    {
      id: "audit",
      text: "Connections, sessions, writes, destructive statements, exports and refusals are audited with their kind, the statement's SHA-256 and row counts, never the SQL text, the password or rows; the chain verifies; with no writable log a write is refused.",
      lab: true,
      checks: [
        pg("statements_run_by_their_risk_in_the_caller_s_access_mode_and_are_audited"),
        cargo("connect_and_test_are_audited_with_the_profile_and_never_the_password"),
        pg("export_large_rows_and_a_role_change"),
        cargo("without_a_writable_log_writes_and_sensitive_reads_are_refused_and_other_reads_run"),
        cargo("audit_verify_passes_on_a_log_of_many_segments_and_names_each_kind_of_break"),
        walk,
      ],
    },
    {
      id: "statements",
      text: "A statement is classified fail-closed and run by the procedure of its risk; rows go out on credit; a Destructive statement needs the connection's name typed; Cancel ends it in PostgreSQL.",
      lab: true,
      checks: [
        cargo("writes_and_anything_not_provably_read_only"),
        cargo("tools::db::classify::tests::destructive"),
        cargo("each_risk_names_its_procedure_and_the_digest_is_hex"),
        pg("a_query_sends_rows_only_on_credit"),
        vitest("test/db.test.tsx", "a Destructive statement"),
        walk,
      ],
    },
    {
      id: "read-only",
      text: "A person without db.write gets a READ ONLY session: PostgreSQL itself refuses a write the classifier would let through, and the screen says what right is missing.",
      lab: true,
      checks: [
        pg("a_read_only_session_refuses_a_write_and_a_writer_s_session_writes"),
        pg("a_viewer_s_connection_is_read_only_and_an_operator_s_is_not"),
        cargo("only_a_writer_gets_read_write_sessions"),
        vitest("test/db.test.tsx", "read only: the title's badge"),
        vitest("test/db.test.tsx", "a refusal names the missing right"),
        walk,
      ],
    },
    {
      id: "errors",
      text: "A database error shows PostgreSQL's message and SQLSTATE, a syntax error marks its place in the editor, and a failed statement or export shows a correlation id under Details.",
      lab: true,
      checks: [
        cargo("the_broker_s_own_error_wins_and_driver_errors_keep_their_sqlstate"),
        vitest("test/db.test.tsx", "a syntax error is marked"),
        vitest("test/db.test.tsx", "a database error shows its correlation id"),
        walk,
      ],
    },
    {
      id: "catalogue",
      text: "The relations of a schema, my snapshots, the comparison of two schemas, the PostGIS columns and the names of a result's types are read from the catalogue, read only; a snapshot is its person's alone, 50 at most, and goes with the account and the connection (TSK-66).",
      lab: true,
      checks: [
        pg("relations_read_every_shape_of_key_and_name"),
        pg("the_catalogue_is_read_only_whole_or_not_at_all_and_alike_for_every_login"),
        pg("an_answer_over_its_limit_is_refused_and_the_connection_goes_on"),
        pg("a_result_s_type_names_are_the_connection_s_own_and_kept_a_while"),
        pg("without_the_extension_nothing_is_a_map_column"),
        pg("snapshots_are_their_person_s_alone_and_compare_finds_what_changed"),
        pg("compare_does_not_depend_on_the_login_s_settings"),
        pg("compare_finds_another_partitioning_and_another_parent"),
        pg("another_session_s_lock_holds_up_neither_the_schema_tree_nor_a_query"),
        lab("lab_postgis_columns_and_their_types_are_found"),
        lab("lab_postgis_in_an_oddly_named_schema"),
        cargo("names_are_quoted_so_they_cannot_leave_their_literal"),
        cargo("each_difference_is_found_once_with_its_direction"),
        cargo("a_snapshot_is_kept_within_the_limits_and_only_while_its_connection_exists"),
        cargo("a_row_that_does_not_read_stops_no_delete"),
        cargo("deleting_an_account_and_the_next_start_forget_what_it_owned_alone"),
      ],
    },
    {
      id: "export",
      text: "Export to CSV, TSV and JSON Lines downloads in the browser, read only, with null text, header and delimiter options, progress and cancel; a statement that is not Read is not exported.",
      lab: true,
      checks: [
        cargo("csv_quotes_only_what_needs_it_and_tells_null_from_empty"),
        cargo("tsv_escapes_and_jsonl_types"),
        pg("export_large_rows_and_a_role_change"),
        vitest("test/db.test.tsx", "Export sends the options, shows its progress and Cancel ends it"),
        vitest("test/db.test.tsx", "Export of a statement that is not Read"),
        walk,
      ],
    },
    {
      id: "map",
      text: "PostGIS shapes draw on a map beside the grid with an offline basemap: a PMTiles file read in the browser or an MBTiles file of the data directory's basemaps folder; hostile bytes and files are bounded, and nothing is asked of another host.",
      lab: true,
      checks: [
        cargo("a_name_reaches_only_a_regular_file_of_the_folder"),
        cargo("a_view_may_join_and_do_nothing_else"),
        cargo("a_long_read_and_a_large_tile_are_refused"),
        pg("basemap_tiles_come_through_an_open_connection_only"),
        vitest("test/db-map.test.tsx"),
        walk,
      ],
    },
    {
      id: "table-map",
      text: "Open map on a table with a geometry or geography column draws it from PostGIS's own tiles, read only and as the login: a tile that cannot hold every shape says so, one that nobody wants is cancelled, a row's other columns are read when its shape is picked, and nothing the database's owner puts before pg_catalog runs.",
      lab: true,
      checks: [
        cargo("no_statement_has_a_bare_operator_function_or_type"),
        cargo("a_message_of_the_database_is_not_passed_on"),
        lab("lab_a_tables_shapes_come_as_tiles"),
        vitest("test/db-table-map.test.tsx"),
        walk,
      ],
    },
    {
      id: "map-source",
      text: "A map source (style, TileJSON or XYZ) is a profile: the server fetches its files with GET from the approved origins only, bounded, its header values are secrets, and the browser asks the tile server nothing.",
      lab: true,
      checks: [
        cargo("only_an_approved_origin_is_asked_however_it_is_written"),
        cargo("a_hostile_style_leaves_only_what_the_server_may_ask_for"),
        cargo("answers_that_are_not_a_tile_are_refused_and_not_repeated"),
        cargo("a_map_source_is_bound_to_its_profile"),
        cargo("a_certificate_that_is_not_trusted_ends_the_request"),
        cargo("a_change_while_a_source_opens_ends_the_opening"),
        cargo("a_layer_that_would_stop_the_page_is_left_out"),
        cargo("what_a_source_keeps_is_bounded"),
        vitest("test/db-map-source.test.tsx"),
        walk,
      ],
    },
    {
      id: "persistence",
      text: "Query tabs with their SQL, column widths, the sidebar's width and the theme survive a reload of the page.",
      lab: true,
      checks: [vitest("test/db.test.tsx", "a column width stays"), walk],
    },
    {
      id: "keyboard",
      text: "Run (Ctrl or Cmd+Enter), Cancel (Shift+Escape), the grid's arrows, Enter and Escape, F6 between panes and the command palette, which lists every action with its binding, work from the keyboard; axe reports no violation on the query tab and its dialogs.",
      lab: true,
      checks: [vitest("test/db.test.tsx", "Run takes the statement at the cursor"), vitest("test/db.test.tsx", "Stop has something to end"), vitest("test/db.test.tsx", "a text cell opens in the viewer"), vitest("test/db.test.tsx", "a Destructive statement"), vitest("test/db.test.tsx", "Export sends the options"), vitest("test/shell.test.tsx", "F6 moves between panes"), vitest("test/shell.test.tsx", "the palette lists every action with its binding"), walk],
    },
    {
      id: "grid",
      text: "The data grid renders a streamed 1,000,000-row result from Arrow buffers with live row counts, types, selection, copy, value viewer and keyboard column resize.",
      checks: [command("the data grid's tests", ["pnpm", "--filter", "@byterygon/data-grid", "test"], { requires: ["pnpm"] })],
    },
    {
      id: "budget",
      text: "The web performance budget of DOC-18 section 1 is measured on the 1,000,000-row table: time to first rows, frame intervals while scrolling during the stream, and Cancel; db-perf.json holds the numbers, each target and whether it was met. A missed target is noted, it does not fail the run.",
      lab: true,
      checks: [{ ...walk, notes: true }],
    },
    {
      id: "screen-reader",
      text: "A screen reader reads the grid, the tree and the connection sheet: one tab stop, row and column, the announcement when the stream ends.",
      checks: [manual("a VoiceOver or NVDA pass over the grid, the tree and the connection sheet")],
    },
    {
      id: "vi",
      text: "The screens are in English and Vietnamese with no text outside a message.",
      lab: true,
      checks: [vitest("test/db.test.tsx", "Vietnamese"), vitest("test/db.test.tsx", "pseudo-language"), walk],
    },
  ],
} satisfies Checklist;
