// Tests for scripts/lab-labels.mjs (TSK-129): `node --test scripts/lab-labels.test.mjs`.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { GROUPS, SWITCHES, checklistLabs, labDecision, labGroups, labNeeds, labScope } from "./lab-labels.mjs";

const tools = ["nats", "kafka", "k8s", "temporal", "docker", "langgraph", "idp", "routes", "db", "rabbitmq"];
const needs = labNeeds();
const scope = (labels, affected, event = "pull_request") => labScope({ event, labels, affected, tools, needs });

test("pushes, the weekly run and manual runs bring up every tool", () => {
  for (const event of ["push", "schedule", "workflow_dispatch"]) assert.deepEqual(scope([], "none", event).tools, "all", event);
});

test("a pull request without a lab label runs no lab", () => {
  assert.equal(scope([], ["langgraph"]).tools, "none");
  assert.equal(scope(["bug", "labrador"], "all").tools, "none");
});

test("lab takes affected's scope; lab:<tool> adds tools; lab:all wins; lab:none alone runs nothing", () => {
  assert.deepEqual(scope(["lab"], ["langgraph"]).tools, ["langgraph"]);
  assert.equal(scope(["lab"], "all").tools, "all");
  assert.equal(scope(["lab"], "none").tools, "none");
  assert.deepEqual(scope(["lab:temporal", "lab:langgraph"], "all").tools, ["langgraph", "temporal"]);
  assert.deepEqual(scope(["lab", "lab:nats"], ["langgraph"]).tools, ["langgraph", "nats"]);
  assert.equal(scope(["lab:nats", "lab:all"], "none").tools, "all");
  assert.equal(scope(["lab:none"], "all").tools, "none");
});

test("an unknown lab:<name> is reported and ignored", () => {
  const s = scope(["lab:postgres", "lab:docker"], "all");
  assert.deepEqual(s.tools, ["docker"]);
  assert.deepEqual(s.unknown, ["lab:postgres"]);
});

test("a tool brings the tools its checklists need (TSK-154)", () => {
  assert.deepEqual(scope(["lab:idp"], "none").tools, ["idp", "nats", "temporal"]);
  assert.deepEqual(scope(["lab:temporal"], "none").tools, ["temporal"]);
  assert.deepEqual(scope(["lab:kafka"], "none").tools, ["kafka"]);
  assert.deepEqual(scope(["lab"], ["idp"]).tools, ["idp", "nats", "temporal"]);
  assert.deepEqual(scope(["lab:idp", "lab:kafka"], "none").tools, ["idp", "kafka", "nats", "temporal"]);
});

test("the table matches the checklists and the workflow", () => {
  const labs = checklistLabs();
  assert.deepEqual(labs.security, ["idp", "nats", "temporal"]);
  for (const [tool, lists] of Object.entries(SWITCHES)) {
    assert.ok(tools.includes(tool), tool);
    for (const id of lists) assert.ok(id in labs, `${tool}: no checklist ${id}`);
  }
  // TSK-234: every checklist a tool switches on runs in one lab job, and the workflow's
  // "Checklists to run" step knows each of them.
  const grouped = GROUPS.flatMap((g) => g.checklists);
  assert.deepEqual([...grouped].sort(), [...new Set(["foundation", ...Object.values(SWITCHES).flat()])].sort());
  const yml = readFileSync(fileURLToPath(new URL("../.github/workflows/mightyconsole-lab.yml", import.meta.url)), "utf8");
  const step = yml.slice(yml.indexOf("name: Checklists to run"), yml.indexOf("name: Install toolchain"));
  for (const id of grouped) assert.match(step, new RegExp(`[ |]${id}[|)]`), `workflow: ${id}`);
});

test("NATS runs beside its group's other checklists, which use no NATS (TSK-250)", () => {
  // The Acceptance step starts the NATS checklist in the background: it counts the server's
  // STREAM.LIST requests and lists its streams, so nothing else may use NATS meanwhile. A checklist
  // with every tool (foundation, no lab field) has no place beside it either.
  const labs = checklistLabs();
  const yml = readFileSync(fileURLToPath(new URL("../.github/workflows/mightyconsole-lab.yml", import.meta.url)), "utf8");
  const step = yml.slice(yml.indexOf("- name: Acceptance"), yml.indexOf("- name: net-route through"));
  assert.match(step, /acceptance\.mts nats --only "\$NATS_ONLY" > "\$nats_log" 2>&1 &/);
  assert.match(step, /wait "\$nats_pid"/);
  for (const group of GROUPS.filter((g) => g.checklists.includes("nats"))) {
    for (const id of group.checklists.filter((c) => c !== "nats")) {
      assert.ok(labs[id], `${group.id}: ${id} has no lab field (every tool), so it cannot run beside NATS`);
      assert.ok(!labs[id].includes("nats"), `${group.id}: ${id} uses NATS and cannot run beside the NATS checklist`);
    }
  }
});

const groups = (tools) => labGroups(tools).map(({ id, tools, lists, routes }) => [id, tools, lists, routes].join(" / "));

test("a full run is three jobs: foundation brings up every tool and runs the routes tests (TSK-234)", () => {
  assert.deepEqual(groups("all"), [
    "foundation / all / foundation security api db / all",
    "messaging / k8s kafka nats / nats messaging kafka k8s / ",
    "temporal / langgraph temporal / temporal temporal-more temporal-detail langgraph / ",
  ]);
  assert.deepEqual(labGroups("none"), []);
  assert.deepEqual(labGroups([]), []);
});

test("a scoped run starts only the jobs whose checklists it switches on, each with what they need", () => {
  assert.deepEqual(groups(["nats"]), ["messaging / nats / nats / "]);
  assert.deepEqual(groups(["kafka"]), ["messaging / kafka / messaging kafka / "]);
  assert.deepEqual(groups(scope(["lab:idp"], "none").tools), [
    "foundation / idp nats temporal / security / ",
    "messaging / nats / nats / ",
    "temporal / temporal / temporal temporal-more temporal-detail / ",
  ]);
});

test("a tool with no checklist in CI is still brought up, by the foundation job", () => {
  assert.deepEqual(groups(["docker"]), ["foundation / docker /  / "]);
  // TSK-347: its lab tests are a step of that job until it has a checklist.
  assert.deepEqual(groups(["rabbitmq"]), ["foundation / rabbitmq /  / "]);
  // TSK-270: the routes profile holds the API client's stand-in, so its checklist (which needs the idp) runs too.
  assert.deepEqual(groups(["routes"]), ["foundation / idp routes / api / net"]);
  assert.deepEqual(groups(["docker", "langgraph"]), ["foundation / docker /  / ", "temporal / langgraph / langgraph / "]);
});

test("the decision: a change that needs the lab must carry a lab label", () => {
  assert.equal(labDecision({ labels: [], affected: "none" }).ok, true);
  assert.equal(labDecision({ labels: [], affected: ["langgraph"] }).ok, false);
  assert.match(labDecision({ labels: [], affected: ["langgraph"] }).message, /"lab" \(runs langgraph\)/);
  for (const labels of [["lab"], ["lab:none"], ["lab:temporal"]]) assert.equal(labDecision({ labels, affected: "all" }).ok, true, labels.join());
});

test("the command line reads affected's JSON and the labels as JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "lab-labels-"));
  const file = join(dir, "affected.json");
  writeFileSync(file, JSON.stringify({ lab_tools: ["langgraph"] }));
  const cli = fileURLToPath(new URL("./lab-labels.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], { encoding: "utf8" }).trim();
  assert.equal(run("scope", "--affected", file, "--labels", '["lab","lab:temporal"]'), "langgraph temporal");
  assert.equal(run("scope", "--affected", file, "--labels", "null"), "none");
  assert.equal(run("scope", "--event", "push", "--affected", file), "all");
  assert.throws(() => execFileSync(process.execPath, [cli, "decide", "--affected", file, "--labels", "[]"], { stdio: "pipe" }));
  assert.match(run("decide", "--affected", file, "--labels", '["lab:none"]'), /lab decided: lab:none/);
  assert.deepEqual(JSON.parse(run("groups", "--tools", "langgraph temporal")).map((g) => g.id), ["temporal"]);
  assert.deepEqual(JSON.parse(run("groups", "--tools", "none")), []);
});

// TSK-199: `run: echo "a: b"` is not YAML, and GitHub then drops the whole workflow in silence: no check on any pull request.
test('no workflow has a one-line run: with ": " in it, unquoted', () => {
  const dir = new URL("../.github/workflows/", import.meta.url);
  for (const file of readdirSync(dir))
    assert.doesNotMatch(readFileSync(new URL(file, dir), "utf8"), /^ *(- )?run: +(?![|>'" ]).*: /m, file);
});
