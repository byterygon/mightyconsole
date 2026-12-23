// TSK-82, Kubernetes (Mightyconsole spec section 18, against the lab). Each batch wires the checks of
// its items (cargo tests with the lab-tests feature, UI tests, a browser walk with screenshots: see
// foundation.mts); batch 1 (connect and browse) wires kubeconfig, discovery and secrets with
// tests/k8s_lab.rs, the unit tests of tools/k8s and a browser walk against the lab's k3s; batch 2
// wires logs-exec the same way; batch 3 wires yaml and actions, each walk in a namespace of its own
// (created and deleted by the walk, so a run leaves the lab as it found it); batch 4 wires top
// (metrics-server, which the lab's k3s runs). Before the
// task closes: `pnpm --filter @byterygon/mightyconsole acceptance k8s --lab-up --strict`.
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { browser, type BrowserContext, cargo, type Checklist, command, confirmDestroy, manual, vitest, sortAndResize } from "../checklist.mts";
import { editorArea, typeInEditor } from "../editors.mts";

const lab = (filter: string) => cargo(filter, { features: ["lab-tests"] });
const LAB = resolve(dirname(fileURLToPath(import.meta.url)), "../../lab");

/** `kubectl` in the lab's k3s (the compose project from COMPOSE_PROJECT_NAME, as lab.mts). */
function kubectl(...args: string[]): void {
  spawnSync("docker", ["compose", "-f", join(LAB, "compose.yaml"), "exec", "-T", "k3s", "kubectl", ...args], { stdio: "ignore" });
}

/** The visible button whose text is `label` (a hidden tool's pane may have one of the same name). */
const visible = (label: string) => `[...document.querySelectorAll("button, a[data-place]")].find((b) => b.checkVisibility() && (b.textContent || "").trim() === ${JSON.stringify(label)})`;

/** A visible button by its text or its aria-label. */
const shown = (label: string) => `[...document.querySelectorAll("button")].find((b) => b.checkVisibility() && ((b.textContent || "").trim() === ${JSON.stringify(label)} || b.getAttribute("aria-label") === ${JSON.stringify(label)}))`;

/** The image the lab's pods run (pinned, already in k3s: no pull from the internet). */
const BUSYBOX = "busybox:1.37@sha256:a7dbc319b1438115a207e11930dc4bb3e643dcb3ec0bdd694bb36cd8fad289ec";

/** A namespace no earlier run left behind (a deleted namespace stays Terminating a while). */
const walkNamespace = (what: string) => `walk-${what}-${Date.now().toString(36)}`;

/** The lines the drawn Monaco editor named `label` shows. */
const editorText = (label: string) => `((${editorArea(label)})?.closest(".monaco-editor")?.querySelector(".view-lines")?.textContent ?? "")`;

/**
 * The Deployment `walk-web`, as the YAML walk applies and edits it: one line of JSON (YAML takes it),
 * because Monaco indents every line typed after an indented one.
 */
const walkWeb = (replicas: number, namespace?: string) =>
  JSON.stringify({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "walk-web", ...(namespace ? { namespace } : {}) },
    spec: {
      replicas,
      selector: { matchLabels: { app: "walk-web" } },
      template: { metadata: { labels: { app: "walk-web" } }, spec: { containers: [{ name: "web", image: BUSYBOX, command: ["sleep", "3600"] }] } },
    },
  });

/** The list of `kind` in `namespace`, from a fresh page. */
async function openList(kind: string, namespace: string, ctx: Pick<BrowserContext, "page" | "origin" | "until" | "run" | "shot">): Promise<void> {
  const { page, origin, run, until } = ctx;
  await page.navigate(`${origin}/`);
  await labTree(ctx);
  await run(`__mc.open(${JSON.stringify(kind)})`);
  await until(`[...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].some((c) => c.checkVisibility())`, `the ${kind} list`);
  await pickNamespace(namespace, { run, until });
}

/** The object `name` of `kind` in `namespace`, its overview open. */
async function openObject(kind: string, namespace: string, name: string, ctx: Pick<BrowserContext, "page" | "origin" | "until" | "run" | "shot">): Promise<void> {
  const { run, until } = ctx;
  await openList(kind, namespace, ctx);
  await until(visible(name), `${name} in ${namespace}`, 30_000);
  await run(`__mc.click(${visible(name)})`);
  await until(`${onView("Overview")}`, `${name}'s overview`);
}

/** Clicks the button of the open alert dialog whose text is `label` (or starts with it, when `prefix`). */
const dialogButton = (label: string, prefix = false) =>
  `[...document.querySelectorAll("[role=alertdialog] button")].find((b) => { const s = (b.textContent || "").trim(); return ${prefix ? `s.startsWith(${JSON.stringify(label)})` : `s === ${JSON.stringify(label)}`}; })`;

/** The profile `lab` from the lab's kubeconfig (Upload file…), connected, its tree shown. */
async function labTree({ page, until, run, shot }: Pick<BrowserContext, "page" | "until" | "run" | "shot">): Promise<void> {
  await until(`__mc.button("Kubernetes")`, "the tool rail");
  await run(`__mc.click(__mc.button("Kubernetes"))`);
  await until(`__mc.has("No Kubernetes connections added") || __mc.item("lab")`, "the Kubernetes connection list");
  if (!(await run<boolean>(`Boolean(__mc.item("lab"))`))) {
    await run(`__mc.click(${visible("Add connection")})`);
    await until(`__mc.field("Name") && document.querySelector('[role=dialog] input[type="file"]')`, "the profile sheet with Upload file…");
    await run(`__mc.type(__mc.field("Name"), "lab")`);
    const input = (await page.send("Runtime.evaluate", { expression: `document.querySelector('[role=dialog] input[type="file"]')` })) as { result: { objectId: string } };
    await page.send("DOM.setFileInputFiles", { objectId: input.result.objectId, files: [join(LAB, ".generated", "kubeconfig")] });
    await until(`__mc.has("Client certificate") && __mc.has("https://127.0.0.1:6443")`, "the kubeconfig's contexts, read on the server");
    // OQ 95: the certificate and the key are drawn as "•••• <size>", their text taking no room, until Show credentials.
    await until(`[...document.querySelectorAll("[role=dialog] .by-concealed-label")].length >= 2 && [...document.querySelectorAll("[role=dialog] .by-concealed")].every((e) => e.getBoundingClientRect().width < 1)`, "the credentials masked in the editor");
    await shot("profile sheet");
    await run(`__mc.click(__mc.button("Show credentials"))`);
    await until(`!document.querySelector("[role=dialog] .by-concealed-label")`, "the credentials shown");
    await shot("profile sheet, credentials shown");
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
          const restore = await sortAndResize({ run, until }, "Pod", "Age");
          await shot("pods sorted by age, a column resized");
          await restore();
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
      checks: [
        cargo("tools::k8s::write"),
        lab("apply_scale_restart_and_delete_in_a_namespace_of_its_own"),
        vitest("src/tools/k8s/yaml.test.ts", "YAML documents"),
        browser("two documents from the Apply tab, then walk-web's YAML: managed fields on request, edit, dry run and diff, apply, a conflict and Force", async (ctx) => {
          const { run, until, shot } = ctx;
          const ns = walkNamespace("yaml");
          kubectl("create", "namespace", ns);
          try {
            // The Apply tab from the Deployments list of the new namespace: documents without a
            // namespace go to it.
            await openList("Deployment", ns, ctx);
            await run(`__mc.click(${visible("Apply YAML…")})`);
            await until(`Boolean(${editorArea("YAML to apply")})`, "the Apply tab");
            const settings = JSON.stringify({ apiVersion: "v1", kind: "ConfigMap", metadata: { name: "walk-settings" }, data: { colour: "violet" } });
            await typeInEditor(ctx, "YAML to apply", `${settings}\n---\n${walkWeb(1)}`);
            await until(`__mc.has("2 documents") && ${visible("Apply")}?.disabled === true`, "two documents parsed, Apply off before a dry run");
            await run(`__mc.click(${visible("Dry run")})`);
            await until(`__mc.has("Dry run at") && __mc.has("2 of 2 documents") && __mc.has(${JSON.stringify(`ConfigMap ${ns}/walk-settings`)})`, "the dry run's results");
            await shot("apply, dry run");
            await run(`__mc.click(${visible("Apply")})`);
            await until(`__mc.has("Applied at") && document.querySelector('[aria-label="Result per document"]').textContent.split("created").length === 3`, "both created");
            await shot("apply, created");

            // walk-web's YAML view: no managedFields unless the switch shows them.
            await openObject("Deployment", ns, "walk-web", ctx);
            await run(viewTab("YAML"));
            const view = "YAML of walk-web";
            await until(`${onView("YAML")} && ${editorText(view)}.includes("walk-web") && !${editorText(view)}.includes("managedFields")`, "the YAML without managed fields");
            await shot("yaml, read only");
            const managed = `[...document.querySelectorAll("label")].find((l) => l.checkVisibility() && (l.textContent || "").trim() === "Managed fields")`;
            await run(`__mc.click(${managed}.querySelector("[role=switch]"))`);
            await until(`/manager:\\s+mightyconsole/.test(${editorText(view)})`, "the managed fields, mightyconsole's among them");
            await run(`__mc.click(${managed}.querySelector("[role=switch]"))`);

            // Edit to two replicas: dry run, the diff, Apply.
            const edit = "Editing the YAML of walk-web";
            await run(`__mc.click(${visible("Edit")})`);
            await typeInEditor(ctx, edit, ""); // empty first: typed over a selection, Monaco wraps it in the brackets
            await typeInEditor(ctx, edit, walkWeb(2, ns));
            await run(`__mc.click(${visible("Dry run and review…")})`);
            await until(`__mc.has("The dry run passed") && [...document.querySelectorAll(".monaco-diff-editor")].some((d) => d.checkVisibility())`, "the dry run's diff");
            await shot("yaml, diff");
            await run(`__mc.click(${visible("Apply")})`);
            await until(`__mc.has("walk-web: configured") && __mc.has("Read only · the live object")`, "applied, back to the live object");

            // kubectl takes .spec.replicas over; an apply of one replica conflicts, Force takes it back.
            kubectl("scale", "deployment/walk-web", "-n", ns, "--replicas=3");
            await run(`__mc.click(${visible("Edit")})`);
            await typeInEditor(ctx, edit, ""); // empty first: typed over a selection, Monaco wraps it in the brackets
            await typeInEditor(ctx, edit, walkWeb(1, ns));
            await run(`__mc.click(${visible("Dry run and review…")})`);
            await until(`__mc.has("Apply conflicts with another field manager") && __mc.has("owns .spec.replicas")`, "the field-manager conflict", 30_000);
            await shot("yaml, conflict");
            await run(`__mc.click([...document.querySelectorAll("button")].find((b) => b.checkVisibility() && (b.textContent || "").trim().startsWith("Force: take over")))`);
            await until(`__mc.has("The dry run passed")`, "the dry run again, with Force");
            await run(`__mc.click(${visible("Apply")})`);
            await until(`__mc.has("Read only · the live object") && /replicas:\\s+1(?!\\d)/.test(${editorText(view)})`, "forced: one replica");
          } finally {
            kubectl("delete", "namespace", ns, "--wait=false");
          }
        }),
      ],
    },
    {
      id: "actions",
      text: "Delete with propagation and the typed name for namespaces; scale; restart; events for an object.",
      lab: true,
      checks: [
        cargo("tools::k8s::write"),
        lab("apply_scale_restart_and_delete_in_a_namespace_of_its_own"),
        vitest("src/tools/k8s/yaml.test.ts", "actions"),
        browser("walk-web scaled to 2 and restarted, its events, deleted with Foreground; then its namespace, with the typed name", async (ctx) => {
          const { page, run, until, shot } = ctx;
          const ns = walkNamespace("actions");
          kubectl("create", "namespace", ns);
          kubectl("create", "deployment", "walk-web", "-n", ns, `--image=${BUSYBOX}`, "--", "sleep", "3600");
          try {
            await openObject("Deployment", ns, "walk-web", ctx);
            await until(`${visible("Scale…")} && ${visible("Restart…")} && ${visible("Delete…")}`, "the Deployment's actions");

            // Scale, through the scale subresource.
            await run(`__mc.click(${visible("Scale…")})`);
            const replicas = `document.querySelector('[aria-label="Scale walk-web"] input')`;
            await until(replicas, "the Scale popover");
            await run(`(${replicas}.focus(), ${replicas}.select(), true)`);
            await page.send("Input.insertText", { text: "2" });
            await shot("scale");
            await run(`__mc.click(document.querySelector('[aria-label="Scale walk-web"] button[type=submit]'))`);
            await until(`__mc.has("Scaled walk-web to 2 replicas")`, "scaled");

            // Restart, as kubectl rollout restart.
            await run(`__mc.click(${visible("Restart…")})`);
            await until(dialogButton("Restart"), "the Restart dialog");
            await shot("restart");
            await run(`__mc.click(${dialogButton("Restart")})`);
            await until(`__mc.has("Restarting walk-web") && !document.querySelector("[role=alertdialog]")`, "restarting");

            // The Deployment's events: the scale and the restart's new replica set.
            await run(viewTab("Events"));
            await until(`${onView("Events")} && __mc.has("ScalingReplicaSet")`, "the Deployment's events", 30_000);
            await shot("events");

            // Delete with Foreground, after the server's confirmation; back to the list.
            await run(`__mc.click(${visible("Delete…")})`);
            await until(dialogButton("Foreground"), "the Delete dialog");
            await run(`__mc.click(${dialogButton("Foreground")})`);
            await until(`${dialogButton("Foreground")}.getAttribute("aria-pressed") === "true"`, "Foreground chosen");
            await shot("delete, foreground");
            await run(`__mc.click(${dialogButton("Delete walk-web")})`);
            await confirmDestroy({ run, until }, "walk-web's deletion");
            await until(`__mc.has("Deleted walk-web") && [...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].some((c) => c.checkVisibility())`, "deleted, the Deployments list");
            await until(`!${visible("walk-web")}`, "walk-web gone from the list", 60_000);

            // The namespace, picked in the Namespaces list: everything in it goes, so the dialog says so.
            await run(`__mc.click(__mc.item("Cluster").querySelector('[data-slot="tree-chevron"]'))`);
            await until(`__mc.item("Namespace")`, "the Cluster group");
            await run(`__mc.open("Namespace")`);
            const pick = `[...document.querySelectorAll('[role=checkbox][aria-label="Select ${ns}"]')].find((c) => c.checkVisibility())`;
            await until(pick, `${ns} in the Namespaces list`);
            await run(`__mc.click(${pick})`);
            await until(`__mc.has("1 selected") && !${visible("Delete…")}.disabled`, "one namespace selected");
            await run(`__mc.click(${visible("Delete…")})`);
            await until(`__mc.has("Everything a Namespace holds goes with it.")`, "the namespace's Delete dialog");
            await shot("delete namespace");
            await run(`__mc.click(${dialogButton(`Delete ${ns}`)})`);
            await confirmDestroy({ run, until }, "the namespace's deletion");
            await until(`__mc.has(${JSON.stringify(`Deleted ${ns}`)})`, "the namespace deleted");
            await shot("namespace deleted");
          } finally {
            kubectl("delete", "namespace", ns, "--wait=false");
          }
        }),
      ],
    },
    {
      id: "top",
      text: "(DOC-21 OQ 88) Top: CPU and memory of nodes and pods from metrics.k8s.io, polled every 15 s, meters against allocatable and limits; one namespace leaves the nodes out.",
      lab: true,
      checks: [
        cargo("quantities_in_base_units"),
        cargo("pods_join_their_samples_and_limits_and_nodes_count_their_pods"),
        cargo("a_missing_metrics_api_is_named"),
        lab("top_has_the_nodes_and_the_pods_once_metrics_server_samples_them"),
        vitest("src/tools/k8s/top.test.ts"),
        browser("Top of the lab: nodes and pods with their usage, then the lab namespace without nodes", async (ctx) => {
          const { page, origin, run, until, shot } = ctx;
          await page.navigate(`${origin}/`);
          await labTree(ctx);
          await run(`__mc.open("Top")`);
          const region = `[...document.querySelectorAll('section[aria-label="Pods"]')].find((s) => s.checkVisibility())`;
          // metrics-server samples a minute or so after the lab starts.
          await until(`__mc.has("Updated ") && [...document.querySelectorAll('section[aria-label="Nodes"] [role=meter]')].some((m) => m.checkVisibility()) && /db-0\\s*lab\\s*\\d+m/.test(${region}?.innerText ?? "")`, "the nodes and db-0 with a sample", 150_000);
          await shot("top");
          await run(`__mc.click(${shown("Pause auto refresh")})`);
          await until(`${shown("Resume auto refresh")} && __mc.has("Paused")`, "paused");
          await pickNamespace("lab", { run, until });
          await until(`__mc.has("Nodes need a grant on the whole context") && ![...document.querySelectorAll('section[aria-label="Nodes"]')].some((s) => s.checkVisibility()) && /crashloop/.test(${region}?.innerText ?? "")`, "the lab namespace's pods, no nodes", 30_000);
          await shot("top, lab namespace");
        }),
      ],
    },
    {
      id: "map",
      text: "(DOC-21 OQ 84, OQ 106) The namespace map: Ingresses → Services → workloads with their pods → Nodes, from the lists the tab watches (view map: projections, no values); a selection lights its path and the side pane traces it; ConfigMaps, Secrets, PVCs, HPAs and NetworkPolicies are layers, and a selected policy draws who it lets through and whom it blocks.",
      lab: true,
      checks: [
        cargo("a_pod_keeps_its_links_and_never_an_env_value"),
        cargo("a_secret_and_a_config_map_keep_their_metadata_only"),
        cargo("a_kind_the_map_does_not_draw_is_refused"),
        lab("the_maps_view_carries_the_links_and_no_values"),
        vitest("src/tools/k8s/map.test.ts"),
        vitest("src/tools/k8s/policy.test.ts"),
        browser("the map of lab: the Ingress, Services, workloads and the node; Service web selected lights its path", async (ctx) => {
          const { page, origin, run, until, shot } = ctx;
          await page.navigate(`${origin}/`);
          await labTree(ctx);
          await run(`__mc.open("Map")`);
          await until(`[...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].some((c) => c.checkVisibility())`, "the map's namespace Select");
          await pickNamespace("lab", { run, until });
          const box = (id: string) => `[...document.querySelectorAll('[data-map-id="${id}"]')].find((b) => b.checkVisibility())`;
          await until(`${box("ing/web")} && ${box("svc/web")} && ${box("svc/db")} && ${box("wl/Deployment/web")} && document.querySelectorAll('[data-map-id^="pod/web-"]').length >= 3 && document.querySelector('[data-map-id^="node/"]')`, "the lab namespace on the map", 30_000);
          await shot("map");
          await run(`__mc.click(${box("svc/web")})`);
          const pane = `[...document.querySelectorAll('aside[aria-label="Selected on the map"]')].find((a) => a.checkVisibility())`;
          await until(`/Ingress/.test(${pane}?.innerText ?? "") && /Deployment/.test(${pane}?.innerText ?? "") && /Node/.test(${pane}?.innerText ?? "") && document.querySelectorAll("path[data-lit]").length >= 7`, "Service web's path lit and traced");
          await shot("map, Service web selected");
        }),
        browser("config, storage and policies on the map; NetworkPolicy db-from-web lets web in and blocks the rest; web-egress lets out to DNS", async (ctx) => {
          const { page, origin, run, until, shot } = ctx;
          await page.navigate(`${origin}/`);
          await labTree(ctx);
          await run(`__mc.open("Map")`);
          await until(`[...document.querySelectorAll('[role=combobox][aria-label="Namespace"]')].some((c) => c.checkVisibility())`, "the map's namespace Select");
          await pickNamespace("lab", { run, until });
          const box = (id: string) => `[...document.querySelectorAll('[data-map-id="${id}"]')].find((b) => b.checkVisibility())`;
          await until(`${box("cm/shop-config")} && ${box("secret/shop-db")} && ${box("pvc/db-backup")} && ${box("pol/db-from-web")} && ${box("pol/web-egress")}`, "config, storage and policies on the map", 30_000);
          await until(`/HPA 3–5/.test(${box("wl/Deployment/web")}?.innerText ?? "") && document.querySelectorAll('path[data-kind="uses"]').length >= 4`, "web's HPA chip and the uses edges");
          await run(`__mc.click(${box("pol/db-from-web")})`);
          // Fit, so the arcs right of the workloads show beside the pane.
          await run(`__mc.click([...document.querySelectorAll('button[aria-label="Fit"]')].find((b) => b.checkVisibility()))`);
          const pane = `([...document.querySelectorAll('aside[aria-label="Selected on the map"]')].find((a) => a.checkVisibility())?.innerText ?? "")`;
          await until(`/Applies to/.test(${pane}) && /Lets in/.test(${pane}) && /TCP pg/.test(${pane}) && /Blocked/.test(${pane}) && document.querySelector('g[data-kind="allow"]') && document.querySelector('g[data-kind="block"]')`, "db-from-web: web let in on pg, the others blocked");
          await shot("map, NetworkPolicy db-from-web selected");
          await run(`__mc.click(${box("pol/web-egress")})`);
          await until(`/Lets out/.test(${pane}) && /kube-system/.test(${pane}) && document.querySelector('[data-map-id^="out/kube-system"]') && document.querySelectorAll('g[data-kind="allow"]').length >= 2`, "web-egress: db and DNS outside lab");
          await shot("map, NetworkPolicy web-egress selected");
        }),
      ],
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
          // In a crash loop the kubelet can remove the dead container just as it is asked for its
          // logs ("unable to retrieve container logs for containerd://…"): ask again, as a person would.
          const gone = `${lines}.includes("unable to retrieve container logs")`;
          for (let attempt = 1; ; attempt++) {
            await until(`${previous}.querySelector("[role=checkbox]").getAttribute("aria-checked") === "true" && (${lines}.includes("fatal: config missing") || ${gone})`, "Previous ticked, the previous container's stderr", 30_000);
            if (!(await run(gone)) || attempt === 8) break;
            // The next dead container is there after the next crash, not at once.
            await new Promise((r) => setTimeout(r, 3_000));
            await run(`__mc.click(${previous}.querySelector("[role=checkbox]"))`);
            await until(`${previous}.querySelector("[role=checkbox]").getAttribute("aria-checked") === "false"`, "Previous unticked");
            await run(`__mc.click(${previous}.querySelector("[role=checkbox]"))`);
          }
          await until(`${lines}.includes("fatal: config missing")`, "the previous container's stderr");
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
      checks: [
        // Docker (TSK-81) landed first and built them; the pod Logs view and Terminal reuse them.
        command("packages/ui: the LogViewer and Terminal tests", ["pnpm", "--filter", "@byterygon/ui", "exec", "vitest", "run", "src/components/log-viewer", "src/components/terminal"]),
        vitest("test/docker-containers.test.tsx", "stats and the terminal"),
        manual("CI green on every TSK-82 PR (#346, #347, #348, #352, #354 and the map's)"),
      ],
    },
  ],
} satisfies Checklist;
