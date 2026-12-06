// TSK-82, Kubernetes (Mightyconsole spec section 18, against the lab). Each batch wires the checks of
// its items (cargo tests with the lab-tests feature, UI tests, a browser walk with screenshots: see
// foundation.mts); batch 1 (connect and browse) wires kubeconfig, discovery and secrets with
// tests/k8s_lab.rs, the unit tests of tools/k8s and a browser walk against the lab's k3s. Before the
// task closes: `pnpm --filter @byterygon/mightyconsole acceptance k8s --lab-up --strict`.
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, type BrowserContext, cargo, type Checklist, vitest } from "../checklist.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });
const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "../../lab");

/** `kubectl` in the lab's k3s (the compose project from COMPOSE_PROJECT_NAME, as lab.mts). */
function kubectl(...args: string[]): void {
  spawnSync("docker", ["compose", "-f", join(LAB, "compose.yaml"), "exec", "-T", "k3s", "kubectl", ...args], { stdio: "ignore" });
}

/** The visible button whose text is `label` (a hidden tool's pane may have one of the same name). */
const visible = (label: string) => `[...document.querySelectorAll("button, a[data-place]")].find((b) => b.checkVisibility() && (b.textContent || "").trim() === ${JSON.stringify(label)})`;

/** The profile `lab` from the lab's kubeconfig (Upload file…), connected, its tree shown. */
async function labTree({ page, until, run, shot }: Pick<BrowserContext, "page" | "until" | "run" | "shot">): Promise<void> {
  await until(`__mc.button("Kubernetes")`, "the tool rail");
  await run(`__mc.click(__mc.button("Kubernetes"))`);
  await until(`__mc.has("No Kubernetes connections yet") || __mc.item("lab")`, "the Kubernetes connection list");
  if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
    await run(`__mc.click(${visible("Add connection")})`);
    await until(`__mc.field("Name") && document.querySelector('[role=dialog] input[type="file"]')`, "the profile sheet with Upload file…");
    await run(`__mc.type(__mc.field("Name"), "lab")`);
    const input = (await page.send("Runtime.evaluate", { expression: `document.querySelector('[role=dialog] input[type="file"]')` })) as { result: { objectId: string } };
    await page.send("DOM.setFileInputFiles", { objectId: input.result.objectId, files: [join(LAB, ".generated", "kubeconfig")] });
    await until(`__mc.has("Client certificate") && __mc.has("https://127.0.0.1:6443")`, "the kubeconfig's contexts, read on the server");
    await shot("profile sheet");
    await run(`__mc.click(__mc.button("Save"))`);
    await until(`__mc.item("lab")`, "the saved profile");
  }
  if (!(await run<boolean>(`Boolean(__mc.item("Workloads"))`))) await run(`__mc.dblclick(__mc.item("lab"))`);
  await until(`__mc.item("Workloads") && __mc.item("Custom resources")`, "the contexts, the groups and discovery's custom resources", 30_000);
}

/** Picks `namespace` in the open list's Namespace Select. */
async function pickNamespace(namespace: string, { run, until }: Pick<BrowserContext, "until" | "run">): Promise<void> {
  const option = `[...document.querySelectorAll("[role=option]")].find((o) => (o.textContent || "").trim() === ${JSON.stringify(namespace)})`;
  await run(`__mc.click([...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].find((c) => c.checkVisibility()))`);
  await until(option, `${namespace} in the Namespace Select`);
  await run(`__mc.click(${option})`);
}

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
        vitest("src/tools/k8s/model.test.ts"),
        browser("a profile from the lab's kubeconfig, its tree, a live list, an object and its events", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ page, until, run, shot });
          await shot("tree");
          await run(`__mc.open("Pod")`);
          await until(`[...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].some((c) => c.checkVisibility())`, "the pods list");
          await pickNamespace("lab", { run, until });
          await until(`${visible("crashloop")} && __mc.has("Ready") && __mc.has("Restarts")`, "the lab namespace's pods with the Table API's columns");
          const webPods = `[...document.querySelectorAll("[role=tabpanel]:not([hidden]) table a, [role=tabpanel]:not([hidden]) table button")].filter((b) => (b.textContent || "").startsWith("web-")).length`;
          await until(`${webPods} === 3`, "three web pods");
          kubectl("-n", "lab", "scale", "deployment/web", "--replicas=4");
          try {
            await until(`${webPods} === 4`, "the watch adds the fourth web pod", 60_000);
            await shot("pods, live");
          } finally {
            kubectl("-n", "lab", "scale", "deployment/web", "--replicas=3");
          }
          await run(`__mc.click(${visible("crashloop")})`);
          await until(`__mc.has("Conditions") && __mc.has("ContainersNotReady") && (__mc.has("BackOff") || __mc.has("Started"))`, "the object: metadata, conditions and its events", 30_000);
          await shot("object");
        }),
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
      checks: [
        cargo("a_secret_loses_its_values_and_its_last_applied_copy"),
        lab("discovery_lists_and_a_secret"),
        browser("a Secret's values hidden until Reveal, then gone on Hide", async ({ page, origin, until, run, shot }) => {
          await page.navigate(`${origin}/`);
          await labTree({ page, until, run, shot });
          await run(`__mc.click(__mc.item("Config").querySelector('[data-slot="tree-chevron"]'))`);
          await until(`__mc.item("Secret")`, "the Config group");
          await run(`__mc.open("Secret")`);
          await until(`[...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].some((c) => c.checkVisibility())`, "the Secrets list");
          await pickNamespace("lab", { run, until });
          await until(`${visible("shop-db")}`, "the lab's Secret");
          await run(`__mc.click(${visible("shop-db")})`);
          await until(`${visible("Reveal values")} && __mc.has("The values are hidden") && !__mc.has("lab-only-not-a-secret")`, "the values hidden");
          await shot("secret hidden");
          await run(`__mc.click(${visible("Reveal values")})`);
          await until(`__mc.has("username") && __mc.has("lab-only-not-a-secret")`, "Reveal shows the values");
          await shot("secret revealed");
          await run(`__mc.click(${visible("Hide")})`);
          await until(`!__mc.has("lab-only-not-a-secret")`, "Hide forgets them");
        }),
      ],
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
