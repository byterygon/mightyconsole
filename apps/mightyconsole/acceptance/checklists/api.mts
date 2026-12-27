// TSK-270 and DOC-30 section 8, TSK-409 and DOC-39 section 11 (scripts and runs): the API client's acceptance checklist, against the lab's routes
// profile (the `api` stand-in: Swagger UI pages of every framework, a Payments spec that moves
// between three versions, an echo, and the Payments API itself) and the idp profile (Dex: Alice,
// Bob and Carol). Each item of section 8 is proved by the server tests that pin its rule
// (tests/api_*.rs and the unit tests of src/tools/api), the UI's jsdom tests, and the lab walk
// (`acceptance/api-walk.mts`: three Chromes through Dex, section 3.15's walk and the rest of the
// section's items, with screenshots api-*). What the walk shows in a real browser and jsdom could
// not: Monaco's schema checks and `{{` suggestions, the layout in Vietnamese and in the dark, the
// toast of a breaking version arriving on app.events.
//
// Not built (DOC-30 OQ 71, TSK-269): login requests (the Auth tab's "token from a login request"),
// "Use in a request" and the spec's `links`, and suggestions from the bodies of my history. Their
// items below say so; they are not checked.
//
// Run `pnpm --filter @byterygon/mightyconsole acceptance api --lab-up --strict`.
import { type Checklist, cargo, command, manual, vitest } from "../checklist.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });

export default {
  id: "api",
  task: "TSK-270",
  title: "API client: OpenAPI that follows a Swagger link, each person's own requests, sent from the server",
  builtWhen: "apps/mightyconsole/server/src/tools/api/send.rs",
  lab: ["idp", "routes"],
  items: [
    {
      id: "add",
      text: "An API is added from a Swagger UI page of each framework of 3.2, from a spec link, and as plain HTTP; a page with several definitions asks which; a page with nothing says what was tried and asks for the spec link.",
      lab: true,
      checks: [
        cargo("the_static_dist_page"),
        cargo("fastapi"),
        cargo("springdoc_single_and_groups"),
        cargo("swashbuckle_one_and_several"),
        cargo("nestjs_by_its_sibling_or_the_document_in_its_script"),
        cargo("the_link_is_the_spec_in_json_or_yaml"),
        cargo("nothing_found_says_what_was_tried"),
        cargo("a_page_cannot_make_it_fetch_without_end"),
        lab("each_captured_page_leads_to_its_spec"),
        vitest("test/api-form.test.tsx", "several definitions"),
        vitest("test/api-form.test.tsx", "nothing found"),
        vitest("test/api-form.test.tsx", "a plain HTTP API"),
      ],
    },
    {
      id: "spec-copy",
      text: "The spec copy is shared by everyone who sees the API, synced on open after 10 minutes and on Sync now, never edited by hand; a failed sync keeps the copy; servers in a new version are never adopted.",
      lab: true,
      checks: [
        cargo("the_spec_copy_is_synced_kept_by_version_and_forgotten_with_the_api"),
        cargo("the_background_check_syncs_what_was_opened_lately_reached_directly_only"),
        lab("a_spec_behind_a_jump_host_syncs_to_its_second_version"),
        vitest("test/api-form.test.tsx", "a failed sync keeps the old copy"),
      ],
    },
    {
      id: "mine",
      text: "My requests, settings and credentials are mine on the server, from any browser; nobody else sees them.",
      checks: [
        cargo("my_requests_and_settings_are_mine_and_go_with_the_api"),
        cargo("my_credentials_are_write_only_and_follow_the_api"),
        cargo("only_editors_count_the_people_with_their_own_data_on_an_api"),
        vitest("test/api-request-parts.test.tsx", "whose credential a send uses"),
      ],
    },
    {
      id: "marks",
      text: "After a sync every row of the table of 3.5 behaves as written; nothing I typed is lost.",
      lab: true,
      checks: [
        cargo("row_1_in_the_spec_and_in_my_request_shows_as_typed"),
        cargo("row_2_new_in_the_spec_is_an_empty_row_marked_new_and_required_when_it_is"),
        cargo("a_field_i_left_empty_is_new_only_when_the_spec_added_it_after_i_saved"),
        cargo("row_3_removed_from_the_spec_is_kept_and_marked"),
        cargo("row_4_type_changed_is_kept_and_says_what_the_spec_expects"),
        cargo("row_5_a_renamed_path_parameter_is_removed_and_new_with_the_old_name"),
        cargo("an_endpoint_is_found_by_key_then_by_operation_id_else_not_in_the_spec"),
        cargo("my_requests_are_matched_again_after_each_sync_and_attached_by_hand"),
        vitest("test/api-changes.test.tsx", "a removed param is kept"),
        vitest("test/api-changes.test.tsx", "a body part the spec wants"),
        vitest("test/api-changes.test.tsx", "a moved request says where it was"),
      ],
    },
    {
      id: "samples",
      text: "A sample holds no secret and no Authorization-like header; copying makes a request of my own.",
      checks: [
        cargo("a_sample_holds_no_token_header_and_only_its_author_publishes_it_again"),
        cargo("samples_hold_no_token_and_only_their_author_or_an_editor_deletes_them"),
        vitest("test/api-samples.test.tsx", "Copy to my requests"),
        vitest("test/api-samples.test.tsx", "a finding refuses the publish"),
      ],
    },
    {
      id: "reach",
      text: "Requests reach only the environment's base URL and below; every escape of 3.8.1 is refused; refused headers and methods are refused.",
      checks: [
        cargo("every_escape_from_the_base_url_is_refused"),
        cargo("a_path_value_is_one_segment_under_the_base_path"),
        cargo("refused_headers_and_control_characters_are_refused"),
        cargo("methods_go_to_the_procedure_of_their_risk"),
        cargo("refused_headers_are_refused_wherever_they_are_typed"),
        cargo("a_send_goes_under_the_base_url_with_the_right_credential_and_is_audited"),
      ],
    },
    {
      id: "connection",
      text: "Every connection goes through the Reached from line, the outbound policy and verified TLS; loopback needs profiles.hostAccess.",
      lab: true,
      checks: [
        cargo("marking_an_api_on_this_machine_needs_host_access"),
        cargo("an_api_moved_another_way_loses_its_secrets"),
        cargo("every_tool_connects_through_the_outbound_policy"),
        lab("a_spec_behind_a_jump_host_syncs_to_its_second_version"),
        vitest("test/api-form.test.tsx", "a plain HTTP API"),
      ],
    },
    {
      id: "roles",
      text: "A viewer sends GET but not POST or DELETE; an operator sends both, with no typed confirmation.",
      lab: true,
      checks: [
        cargo("methods_go_to_the_procedure_of_their_risk"),
        vitest("test/api-send.test.tsx", "a viewer: POST is off with the reason"),
        vitest("test/api-send.test.tsx", "GET, HEAD and OPTIONS read"),
      ],
    },
    {
      id: "base-url",
      text: "Changing a base URL removes that environment's secrets, the API's and every person's.",
      lab: true,
      checks: [
        cargo("an_api_s_secrets_stay_with_their_environment"),
        cargo("a_changed_extra_scheme_loses_its_own_secrets_only"),
        vitest("test/api-form.test.tsx", "editing a base URL says how many people keep their own data"),
      ],
    },
    {
      id: "audit",
      text: "Every send, sync, connect and Test is audited with the 3.9.4 detail and nothing more; the redaction test passes for the send inputs.",
      checks: [
        cargo("a_send_goes_under_the_base_url_with_the_right_credential_and_is_audited"),
        cargo("no_seeded_secret_leaves_the_server_anywhere"),
        cargo("debug_formats_hold_no_secret"),
        cargo("a_secret_is_masked_as_it_goes_on_the_request_line_too"),
        cargo("a_kept_body_has_the_sends_secrets_masked"),
      ],
    },
    {
      id: "limits",
      text: "Limits of 3.8 and 3.9.5 hold; responses are shown as data and checked against the spec.",
      lab: true,
      checks: [
        cargo("a_person_runs_at_most_four_sends_on_one_api"),
        cargo("gzip_and_deflate_are_undone_and_garbage_is_kept"),
        cargo("status_and_media_type_are_matched_as_the_spec_declares_them"),
        cargo("a_json_body_is_checked_and_the_report_keeps_no_value_of_it"),
        cargo("nesting_stops_at_the_limit_in_both_formats"),
        cargo("a_billion_laughs_is_refused"),
        lab("a_spec_behind_a_jump_host_syncs_to_its_second_version"),
      ],
    },
    {
      id: "import",
      text: "Postman collection and environment import; my requests export and import.",
      checks: [
        cargo("a_postman_collection_with_its_environment"),
        cargo("an_export_imports_back_the_same"),
        cargo("a_viewer_imports_into_their_own_requests_and_exports_without_secrets"),
        vitest("test/api-transfer.test.tsx", "a Postman collection with its environment"),
      ],
    },
    {
      id: "pain-points",
      text: "Each pain point of 2.1 is answered as its section says (3.17.1 to 3.17.9 one check each).",
      lab: true,
      checks: [
        // 3.17.1 Login requests: the server keeps and refreshes a token; the Auth tab's own
        // "token from a login request" (OQ 71) is not built, so nothing here walks it.
        cargo("a_token_is_kept_refreshed_and_asked_again_after_a_401"),
        manual("3.17.1 not built: login requests as a request in the UI (DOC-30 OQ 71); OAuth 2 client credentials and password grants are server-side and tested above"),
        // 3.17.2 Environments that say where you are.
        cargo("a_protected_environment_is_never_picked_for_me"),
        vitest("test/api-send.test.tsx", "a write to a protected environment asks once"),
        // 3.17.3 Filling requests quickly.
        vitest("test/api-editor.test.tsx", "Fill from the spec"),
        vitest("test/api-editor.test.tsx", "the form view edits the same body"),
        // 3.17.4 Order without effort.
        vitest("test/api-lists.test.tsx", "Add to favourites"),
        vitest("test/api-lists.test.tsx", "pinned and recent places"),
        vitest("test/api-lists.test.tsx", "not in the spec, or not changed for 90 days"),
        // 3.17.5 Sharing on an air-gapped site.
        vitest("test/api-samples.test.tsx", "the places that have a link"),
        manual("3.17.5 not built: \"Use in a request\" and the spec's links (TSK-269)"),
        // 3.17.6 Knowing when the spec changed.
        cargo("a_breaking_version_is_told_to_who_opened_the_api_lately"),
        cargo("each_breaking_change_is_named_and_others_are_not"),
        vitest("test/api-changes.test.tsx", "a breaking version announced on app.events"),
        // 3.17.7 A secret detector.
        cargo("what_looks_like_a_secret_and_what_does_not"),
        vitest("test/api-samples.test.tsx", "Move to a secret variable"),
        // 3.17.8 One truth for environments.
        vitest("test/api-vars.test.tsx", "what is done and what is missing"),
        vitest("test/api-vars.test.tsx", "each name with where its value comes from"),
        // 3.17.9 A drift report.
        vitest("test/api-lists.test.tsx", "the most frequent difference on top"),
      ],
    },
    {
      id: "m1-rows",
      text: "The M1 rows of 3.16: folders with inherited auth, each auth and body type, files, cookies, history, timeline, chaining and assertions, checks before sending, fill from the spec, the docs view, code snippets, every import and export.",
      checks: [
        cargo("what_a_request_takes_from_its_folders"),
        cargo("the_choice_goes_request_then_folder_then_the_endpoints_security"),
        cargo("each_scheme_puts_its_value_in_its_place"),
        cargo("extra_schemes_are_signed_on_the_server_and_masked_in_the_timeline"),
        cargo("a_digest_challenge_is_answered_on_the_server_and_masked"),
        cargo("bodies_carry_their_media_type"),
        cargo("a_file_goes_up_in_parts_and_is_sent_from_disk_by_its_uploader_only"),
        cargo("the_cookie_jar_and_history_are_the_senders_own"),
        cargo("after_rules_set_my_variables_and_assert_and_the_next_send_uses_them"),
        cargo("a_json_body_is_checked_property_by_property"),
        vitest("test/api-after.test.tsx", "a variable from the response and an assertion"),
        vitest("test/api-after.test.tsx", "every language makes its own call"),
        vitest("test/api-history.test.tsx", "my sends, newest first"),
        vitest("test/api-send.test.tsx", "cookies"),
        vitest("test/api-editor.test.tsx", "a required param with no value is marked at its field once Send is pressed, not on open; the send still goes"),
        vitest("test/api-editor.test.tsx", "the Docs tab shows the endpoint's description"),
        vitest("test/api-transfer.test.tsx", "a cURL command is pasted"),
        cargo("a_har_keeps_no_session_or_token_in_plain_text"),
        cargo("insomnia_v4_and_v5"),
        cargo("a_bruno_collection"),
      ],
    },
    {
      id: "scripts",
      text: "Scripts run on the server in a sandbox: they change the request, test the answer, reach only the base URL and never see the API's credentials; an import's scripts come switched off (DOC-39 sections 1, 3 and 4).",
      lab: true,
      checks: [
        cargo("runaway_scripts_end_with_a_named_error_and_the_worker_goes_on"),
        cargo("a_script_finds_nothing_but_the_language"),
        cargo("a_script_cannot_change_the_next_one"),
        cargo("tests_pass_and_fail_as_in_postman"),
        cargo("what_is_not_supported_says_so"),
        cargo("every_library_works"),
        cargo("an_address_stays_under_the_base_url"),
        cargo("scripts_run_in_order_change_the_request_and_never_show_a_secret"),
        cargo("a_script_stops_a_send_and_keeps_what_it_set"),
        cargo("a_read_with_scripts_goes_through_write_and_code_from_outside_is_off"),
        vitest("test/api-scripts.test.tsx", "off: says so and turns on"),
        vitest("test/api-scripts.test.tsx", "the API's scripts: an editor saves them, anyone else reads them"),
        vitest("test/api-tests-console.test.tsx", "scripts, rules and the spec in one list"),
        vitest("test/api-tests-console.test.tsx", "newest first; this request or all"),
      ],
    },
    {
      id: "runs",
      text: "A folder or an API runs in order with a data file, within its budget, and goes on without its page; the results are the person's own, masked, and exported (DOC-39 section 5).",
      lab: true,
      checks: [
        cargo("a_run_sends_in_order_with_its_data_and_keeps_its_variables_to_itself"),
        cargo("a_script_names_the_next_request_and_a_run_stops_as_asked"),
        cargo("a_viewers_run_only_reads_and_a_protected_environment_gets_reads_only"),
        cargo("a_run_outlives_its_page_and_ends_when_access_goes"),
        cargo("a_run_waits_for_its_pace_and_ends_at_its_total"),
        cargo("a_run_the_server_stopped_under_is_interrupted"),
        cargo("a_large_run_drops_the_details_of_passed_requests_first"),
        cargo("an_export_escapes_what_an_api_said"),
        cargo("a_csv_with_quotes_blank_lines_and_a_byte_order_mark"),
        vitest("test/api-runs.test.tsx", "a data file shows its first row"),
        vitest("test/api-runs.test.tsx", "a row opens beside the table with its data and tests"),
        vitest("test/api-runs.test.tsx", "the menu exports in three forms"),
      ],
    },
    {
      id: "contract-run",
      text: "A contract run sends each chosen endpoint once and says what differs from the spec, what was not sent and why, and how much was covered (DOC-39 section 6).",
      lab: true,
      checks: [
        cargo("a_contract_run_says_what_differs_and_how_much_was_covered"),
        cargo("a_request_comes_from_the_spec_when_nothing_else_has_one"),
        cargo("my_request_goes_first_then_a_sample_and_each_fills_what_is_empty"),
        vitest("test/api-runs.test.tsx", "only what reads is ticked"),
        vitest("test/api-runs.test.tsx", "the result opens on what differs"),
        vitest("test/api-runs.test.tsx", "is never good news"),
      ],
    },
    {
      id: "mockup",
      text: "The UI follows the approved mockup; English and Vietnamese; light and dark.",
      lab: true,
      checks: [
        vitest("test/api-form.test.tsx", "pseudo: every word of the form is translated"),
        vitest("test/api-vars.test.tsx", "Vietnamese and pseudo-language"),
        vitest("test/api-editor.test.tsx", "Vietnamese and pseudo-language"),
        vitest("test/api-changes.test.tsx", "Vietnamese and pseudo-language"),
        vitest("test/api-samples.test.tsx", "Vietnamese and pseudo-language"),
        manual("compare the walk's screenshots api-* (Vietnamese and dark ones api-vi-dark-*, api-en-dark-*) with the frames of docs/mockups/mightyconsole/api-client: node docs/mockups/build.mjs, then dist/mightyconsole/api-client/index.html?solo=<id>&theme=&lang="),
      ],
    },
    {
      id: "walk",
      text: "pre-pr and CI green; the lab walk passes (section 3.15: Alice, Bob and Carol in workspace Payments).",
      lab: true,
      checks: [
        command("in three Chromes through Dex: Alice adds the API, Bob sends and cannot POST, Carol publishes a sample, imports scripts, runs a folder with a data file and does a contract run, the spec moves to versions 2 and 3, a base URL changes (screenshots api-*)", ["node", "apps/mightyconsole/acceptance/api-walk.mts", "{server}", "{evidence}"], { requires: ["node"] }),
        manual("pre-pr and CI green on the PR"),
      ],
    },
  ],
} satisfies Checklist;
