// TSK-82, Kubernetes (Mightyconsole spec section 18, against the lab). Each batch wires the checks of
// its items (cargo tests with the lab-tests feature, UI tests, a browser walk with screenshots: see
// foundation.mts); batch 1's server (connect and browse) wires kubeconfig, discovery and secrets with
// tests/k8s_lab.rs and the unit tests of tools/k8s. Before the task closes:
// `pnpm --filter @byterygon/mightyconsole acceptance k8s --lab-up --strict`.
import { cargo, type Checklist } from "../checklist.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });

export default {
  id: "k8s",
  task: "TSK-82",
  title: "Kubernetes",
  builtWhen: "apps/mightyconsole/server/src/tools/k8s",
  lab: ["k8s"],
  items: [
    {
      id: "kubeconfig",
      text: "A pasted kubeconfig lists its contexts; an exec plugin is refused with the program named while the profile switch is off.",
      checks: [
        cargo("what_reaches_the_servers_machine_or_skips_tls_is_refused"),
        cargo("an_exec_plugin_never_runs_in_v0_1"),
        cargo("an_exec_plugin_never_runs_from_a_draft"),
        cargo("a_kubeconfig_that_reads_the_servers_files_is_refused"),
        cargo("a_parse_error_does_not_quote_the_text"),
        lab("the_kubeconfig_lists_its_contexts_without_connecting"),
      ],
    },
    {
      id: "discovery",
      text: "Discovery includes the lab CRD; built-in and custom resources list with the server's printer columns and update live through the watch; a forced 410 leads to a RESYNC.",
      lab: true,
      checks: [
        cargo("discovery_documents"),
        cargo("a_table_becomes_columns_and_rows"),
        cargo("watch_events"),
        lab("discovery_lists_and_a_secret"),
        lab("the_watch_sends_rows_and_ends_with_the_connection"),
      ],
    },
    {
      id: "yaml",
      text: "YAML view without managed fields; edit with dry run and diff, apply, a field-manager conflict and Force; multi-document apply from the Apply tab.",
      lab: true,
      checks: [],
    },
    {
      id: "actions",
      text: "Delete with propagation and the typed name for namespaces; scale; restart; events for an object.",
      lab: true,
      checks: [],
    },
    {
      id: "secrets",
      text: "Secrets are redacted in list and get and shown only after Reveal.",
      lab: true,
      checks: [cargo("a_secret_loses_its_values_and_its_last_applied_copy"), lab("discovery_lists_and_a_secret")],
    },
    {
      id: "logs-exec",
      text: "Pod logs follow, previous (the crash-looping pod), tail and timestamps, with ANSI colours in the LogViewer; exec gives an interactive shell in the Terminal that resizes and reports the exit code.",
      lab: true,
      checks: [],
    },
    {
      id: "components",
      text: "LogViewer and Terminal (and the terminal.* tokens) are in packages/ui if this task lands first; CI green.",
      checks: [],
    },
  ],
} satisfies Checklist;
