#!/usr/bin/env node
// The Mightyconsole lab on pull requests, decided by labels (TSK-129). On every push the lab ran
// whenever a pull request touched its files (110 runs, about 2,250 min, a quarter of them failing,
// in the week to 2026-11-22). Now the agent labels the pull request once its local checks pass
// (scripts/pre-pr.mjs):
//
//   lab          the scope scripts/affected.mjs gives (its lab_tools)
//   lab:<tool>   that tool's profile and checklists (several labels add up); lab:all every tool.
//                Each tool also brings what its checklists need (TSK-154: lab:idp -> idp nats temporal)
//   lab:none     no lab run (say why in the pull request)
//
// Pushes to main, the weekly run and manual runs still bring up every tool.
//
//   node scripts/lab-labels.mjs scope  --event E --labels '["lab"]' --affected affected.json [--github-output]
//   node scripts/lab-labels.mjs decide --labels '["lab"]' --affected affected.json
//   node scripts/lab-labels.mjs groups --tools "all"
//
// `scope` prints the tools to bring up ("all", "none" or names separated by spaces); `decide`
// exits 1 when the change needs the lab (affected's lab_tools is not "none") and the pull request
// has no lab label, so no pull request skips the lab without saying so; `groups` prints, as JSON,
// the lab jobs that run side by side for those tools (TSK-234), each with its own tools and
// checklists.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const CHECKLISTS = new URL("../apps/mightyconsole/acceptance/checklists/", import.meta.url);

/**
 * The checklists a lab tool switches on: the one place that says it, which the lab workflow's
 * "Checklists to run" step repeats case by case (a test compares them). What each checklist needs
 * is its own `lab: [...]` field (apps/mightyconsole/acceptance/checklists/*.mts), read by
 * `labNeeds`, so the two cannot drift. (nats runs only its wired items, but needs its profile.)
 */
export const SWITCHES = {
  langgraph: ["langgraph"],
  idp: ["security"],
  kafka: ["messaging", "kafka"],
  temporal: ["temporal", "temporal-more", "temporal-detail"],
  nats: ["nats"],
  k8s: ["k8s"],
  // TSK-61: the Databases tool's walk.
  db: ["db"],
  // TSK-270: the API client's stand-in lives in the routes profile; its walk also needs the idp.
  routes: ["api"],
};

/** Each checklist's `lab` tools, read from its file: id -> tools (checklists with LAB_ALL are left out). */
export function checklistLabs(dir = CHECKLISTS) {
  const labs = {};
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".mts"))) {
    const text = readFileSync(new URL(file, dir), "utf8");
    const id = text.match(/^  id: "([^"]+)"/m)?.[1];
    const lab = text.match(/^  lab: \[([^\]]*)\]/m)?.[1];
    if (id && lab !== undefined) labs[id] = [...lab.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  }
  return labs;
}

/** For each tool the tools to bring up with it: itself plus what the checklists it switches on need. */
export function labNeeds(labs = checklistLabs()) {
  const needs = {};
  for (const [tool, lists] of Object.entries(SWITCHES)) {
    needs[tool] = [...new Set([tool, ...lists.flatMap((id) => labs[id] ?? [])])].sort();
  }
  return needs;
}

/**
 * The lab's jobs, side by side (TSK-234, the split TSK-157 measured and Uy Son approved on
 * 2026-12-08). Each brings up its own lab on its own runner. The foundation checklist needs every
 * service, so its job brings up every tool on a full run, and runs net-route's lab tests (`routes`).
 */
export const GROUPS = [
  { id: "foundation", name: "foundation, security, API, Databases, routes", checklists: ["foundation", "security", "api", "db"], routes: true },
  { id: "messaging", name: "NATS, messaging, Kafka, Kubernetes", checklists: ["nats", "messaging", "kafka", "k8s"] },
  { id: "temporal", name: "Temporal, LangGraph", checklists: ["temporal", "temporal-more", "temporal-detail", "langgraph"] },
];

/**
 * The jobs a lab run starts for `tools` (labScope's answer), for the workflow's matrix. Each job:
 * `tools` to bring up ("all" or names separated by spaces: what its checklists need), `lists` the
 * checklists it runs, `routes` "all" (net-route's lab test and the tools through routes, every
 * tool up), "net" (net-route's lab test only) or "". A job with nothing to bring up is left out;
 * a tool no job's checklists need (lab:docker, lab:routes) goes to the foundation job, so it is
 * still brought up, checked and seeded, as before the split.
 * @returns {{ id: string, name: string, tools: string, lists: string, routes: string }[]}
 */
export function labGroups(tools, labs = checklistLabs()) {
  if (tools === "none") return [];
  const all = tools === "all";
  const on = new Set(all ? ["foundation", ...Object.values(SWITCHES).flat()] : tools.flatMap((t) => SWITCHES[t] ?? []));
  const routes = all ? "all" : tools.includes("routes") ? "net" : "";
  const jobs = GROUPS.map((g) => {
    const lists = g.checklists.filter((id) => on.has(id));
    const up = new Set(lists.flatMap((id) => labs[id] ?? []));
    if (g.routes && routes) up.add("routes");
    return { group: g, lists, up };
  });
  if (!all) {
    const covered = new Set(jobs.flatMap((j) => [...j.up]));
    for (const t of tools) if (!covered.has(t)) jobs[0].up.add(t);
  }
  return jobs
    .filter((j) => j.up.size || (all && j.group.id === "foundation"))
    .map(({ group, lists, up }) => ({
      id: group.id,
      name: group.name,
      tools: all && group.id === "foundation" ? "all" : [...up].sort().join(" "),
      lists: lists.join(" "),
      routes: group.routes ? routes : "",
    }));
}

const isLab = (label) => label === "lab" || label.startsWith("lab:");

/**
 * The tools a lab run brings up. `affected` is scripts/affected.mjs's lab_tools ("all", "none" or
 * names); `tools` the lab's tools (apps/mightyconsole/lab/lab.mts's TOOLS); `needs` what `labNeeds`
 * gives: each chosen tool brings the tools its checklists need (lab:idp -> idp nats temporal).
 * @returns {{ tools: "all" | "none" | string[], unknown: string[] }}
 */
export function labScope({ event, labels, affected, tools, needs = {} }) {
  if (event !== "pull_request") return { tools: "all", unknown: [] };
  const chosen = new Set();
  const unknown = [];
  for (const label of (labels ?? []).filter(isLab)) {
    if (label === "lab") {
      if (affected === "all") return { tools: "all", unknown };
      if (Array.isArray(affected)) for (const t of affected) chosen.add(t);
      continue;
    }
    const tool = label.slice("lab:".length);
    if (tool === "all") return { tools: "all", unknown };
    if (tool === "none") continue;
    if (tools.includes(tool)) chosen.add(tool);
    else unknown.push(label);
  }
  for (const tool of [...chosen]) for (const more of needs[tool] ?? []) chosen.add(more);
  return { tools: chosen.size ? [...chosen].sort() : "none", unknown };
}

/** Whether a pull request has said what it does about the lab. */
export function labDecision({ labels, affected }) {
  const needs = affected !== "none";
  const mine = (labels ?? []).filter(isLab);
  if (!needs) return { ok: true, message: "the change needs no lab run" };
  if (mine.length) return { ok: true, message: `lab decided: ${mine.join(", ")}` };
  const scope = Array.isArray(affected) ? affected.join(" ") : affected;
  return {
    ok: false,
    message:
      `this change needs the lab (scripts/affected.mjs: ${scope}). Once scripts/pre-pr.mjs passes, label the pull request ` +
      `"lab" (runs ${scope}), "lab:<tool>" (a scope you choose; lab:all for every tool) or "lab:none" (say why in the description).`,
  };
}

const words = (text) => text.split(/\s+/).filter(Boolean);
const show = (tools) => (Array.isArray(tools) ? tools.join(" ") : tools);
const parseLabels = (text) => {
  const value = JSON.parse(text || "null");
  return Array.isArray(value) ? value.filter((l) => typeof l === "string") : [];
};

function main() {
  const { values: opt, positionals } = parseArgs({
    allowPositionals: true,
    options: { event: { type: "string", default: "pull_request" }, labels: { type: "string", default: "[]" }, affected: { type: "string" }, tools: { type: "string", default: "none" }, "github-output": { type: "boolean", default: false } },
  });
  if (positionals[0] !== "groups" && !opt.affected) throw new Error("--affected <scripts/affected.mjs JSON file> is required");
  const affected = opt.affected ? JSON.parse(readFileSync(opt.affected, "utf8")).lab_tools : "none";
  const labels = parseLabels(opt.labels);
  if (positionals[0] === "groups") {
    console.log(JSON.stringify(labGroups(opt.tools === "all" || opt.tools === "none" ? opt.tools : words(opt.tools))));
    return 0;
  }
  if (positionals[0] === "decide") {
    const { ok, message } = labDecision({ labels, affected });
    console[ok ? "log" : "error"](`lab decision: ${message}`);
    return ok ? 0 : 1;
  }
  if (positionals[0] === "scope") {
    const lab = readFileSync(fileURLToPath(new URL("../apps/mightyconsole/lab/lab.mts", import.meta.url)), "utf8");
    const tools = [...(lab.match(/export const TOOLS = \[([^\]]*)\]/)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    const scope = labScope({ event: opt.event, labels, affected, tools, needs: labNeeds() });
    for (const label of scope.unknown) console.error(`lab scope: ${label} names no lab tool (${tools.join(", ")}); ignored`);
    console.log(show(scope.tools));
    if (opt["github-output"]) appendFileSync(process.env.GITHUB_OUTPUT ?? "", `lab_tools=${show(scope.tools)}\n`);
    return 0;
  }
  throw new Error("usage: lab-labels.mjs scope|decide --affected FILE [--labels JSON] [--event NAME] | groups --tools TOOLS");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exit(main());
