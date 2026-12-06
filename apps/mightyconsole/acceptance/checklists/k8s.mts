// TSK-82, Kubernetes (Mightyconsole spec section 18, against the lab). Each batch wires the checks of
// its items (cargo tests with the lab-tests feature, UI tests, a browser walk with screenshots: see
// foundation.mts); batch 1 (connect and browse) wires kubeconfig, discovery and secrets with
// tests/k8s_lab.rs, the unit tests of tools/k8s and a browser walk against the lab's k3s; batch 2
// wires logs-exec the same way. Before the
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

/** Clicks the visible view tab (Overview, Events, Logs, Terminal) whose text starts with `label`. */
const viewTab = (label: string) => `__mc.click([...document.querySelectorAll("[role=tab]")].find((t) => t.checkVisibility() && (t.textContent || "").trim().startsWith(${JSON.stringify(label)})))`;

/** Whether the selected view tab's text starts with `label` (k8s places have no path of their own). */
const onView = (label: string) => `[...document.querySelectorAll("[role=tab][aria-selected=true]")].some((t) => t.checkVisibility() && (t.textContent || "").trim().startsWith(${JSON.stringify(label)}))`;

/** The pods of `lab`, listed. */
async function labPods({ run, until }: Pick<BrowserContext, "until" | "run">): Promise<void> {
  await run(`__mc.open("Pod")`);
  await until(`[...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].some((c) => c.checkVisibility())`, "the pods list");
  await pickNamespace("lab", { run, until });
  await until(`${visible("crashloop")} && ${visible("colourful")}`, "the lab namespace's pods");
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
          await until(`__mc.has("Conditions") && __mc.has("ContainersNotReady") && __mc.has("Containers")`, "the object: metadata, containers and conditions", 30_000);
          await shot("object");
          await run(viewTab("Events"));
          await until(`${onView("Events")} && (__mc.has("BackOff") || __mc.has("Started"))`, "its events", 30_000);
          await shot("events");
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
      checks: [
        cargo("log_lines_lose_their_timestamp_and_long_ones_are_cut"),
        cargo("lines_are_bounded_whatever_the_reads"),
        cargo("waiting_and_no_previous_container_have_their_own_errors"),
        cargo("commands_sizes_and_exit_codes"),
        lab("logs_with_tail_previous_and_follow"),
        lab("exec_gives_a_shell_that_resizes_and_reports_its_exit_code"),
        vitest("src/tools/k8s/model.test.ts"),
        vitest("test/docker-containers.test.tsx", "stats and the terminal"),
        browser("colourful's live logs, crashloop's previous container, then a shell in web to its exit code", async ({ page, origin, until, run, shot }) => {
          const lines = `([...document.querySelectorAll("[role=log]")].filter((l) => l.checkVisibility()).map((l) => l.textContent).join("\\n"))`;
          const rows = `([...document.querySelectorAll(".xterm-rows")].filter((r) => r.checkVisibility()).map((r) => r.textContent).join("\\n"))`;
          /** Types a line into xterm.js as a keyboard does (its hidden text area, then Enter). */
          const typeLine = async (text: string) => {
            await run(`[...document.querySelectorAll(".xterm")].find((x) => x.checkVisibility()).querySelector(".xterm-helper-textarea").focus()`);
            await page.send("Input.insertText", { text });
            for (const type of ["keyDown", "keyUp"]) await page.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) });
          };
          await page.navigate(`${origin}/`);
          await labTree({ page, until, run, shot });
          await labPods({ run, until });

          // colourful writes three coloured lines a second: followed, the colours kept.
          await run(`__mc.click(${visible("colourful")})`);
          await until(`__mc.has("Containers") && __mc.has("logger")`, "colourful's overview");
          await run(viewTab("Logs"));
          await until(`${onView("Logs")} && ${lines}.includes("request") && [...document.querySelectorAll("[role=log] .text-terminal-ansi-green")].some((e) => e.checkVisibility())`, "colourful's lines with their ANSI colours", 30_000);
          // The viewer renders only the rows in view, and follow keeps the newest there.
          const count = `Math.max(0, ...[...${lines}.matchAll(/request (\\d+) served/g)].map((m) => Number(m[1])))`;
          const before = await run<number>(count);
          await until(`${count} > ${before}`, "a followed line (one a second)", 10_000);
          await shot("logs, following");

          // crashloop's previous container, with what it wrote to stderr before it exited.
          await page.navigate(`${origin}/`);
          await labTree({ page, until, run, shot });
          await labPods({ run, until });
          await run(`__mc.click(${visible("crashloop")})`);
          await until(`__mc.has("Containers") && __mc.has("crash")`, "crashloop's overview");
          await run(viewTab("Logs"));
          const previous = `[...document.querySelectorAll("label")].find((l) => l.checkVisibility() && (l.textContent || "").trim() === "Previous")`;
          await until(`${onView("Logs")} && ${previous}`, "the Logs view");
          await run(`__mc.click(${previous}.querySelector("[role=checkbox]"))`);
          await until(`${previous}.querySelector("[role=checkbox]").getAttribute("aria-checked") === "true" && ${lines}.includes("fatal: config missing")`, "Previous ticked, the previous container's stderr", 30_000);
          await shot("logs, previous");

          // A shell in web (busybox has no bash, so sh) to its exit code.
          await page.navigate(`${origin}/`);
          await labTree({ page, until, run, shot });
          await labPods({ run, until });
          const web = `[...document.querySelectorAll("table a, table button")].find((b) => b.checkVisibility() && (b.textContent || "").startsWith("web-"))`;
          await until(web, "a web pod");
          await run(`__mc.click(${web})`);
          await until(`__mc.has("Containers")`, "the web pod's overview");
          await run(viewTab("Terminal"));
          await until(`${onView("Terminal")} && ${visible("Connect")}`, "the terminal's Connect");
          await run(`__mc.click(${visible("Connect")})`);
          await until(`${visible("Disconnect")} && ${rows}.includes("#")`, "sh's prompt");
          await typeLine("echo hi-$((1+2))");
          await until(`${rows}.includes("hi-3")`, "the command's output");
          await typeLine("stty size");
          await until(`/\\d+ \\d+/.test(${rows}.split("stty size")[1] ?? "")`, "the TTY's size");
          await shot("terminal");
          await typeLine("exit 3");
          await until(`__mc.has("Exited with code 3") && ${rows}.includes("[exited with code 3]")`, "the exit code");
          await shot("terminal, exited");
        }),
      ],
    },
    {
      id: "components",
      text: "LogViewer and Terminal (and the terminal.* tokens) are in packages/ui if this task lands first; CI green.",
      checks: [],
    },
  ],
} satisfies Checklist;
