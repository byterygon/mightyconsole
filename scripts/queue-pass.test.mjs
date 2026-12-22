// Tests for scripts/queue-pass.mjs (TSK-325): `node --test scripts/queue-pass.test.mjs`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { queuePass } from "./queue-pass.mjs";

const REPO = "byterygon/mightyconsole";
const TREE = "a".repeat(40);
const HEAD = "b".repeat(40);
const REF = `refs/heads/gh-readonly-queue/main/pr-7-${"c".repeat(40)}`;

/** A pull request that may skip; each test changes one thing. */
function world() {
  return {
    pr: { changed_files: 1, base: { ref: "main" }, head: { sha: HEAD, ref: "tsk-7", repo: { full_name: REPO } } },
    files: [{ filename: "apps/mightyconsole/ui/src/main.tsx" }],
    run: { id: 1, event: "pull_request", conclusion: "success", path: ".github/workflows/ci.yml", head_sha: HEAD, head_branch: "tsk-7", head_repository: { full_name: REPO } },
    artifact: { name: `ci-pass-${TREE}`, expired: false },
  };
}

function decide(change = () => {}, { ref = REF, tree = TREE, fail } = {}) {
  const w = world();
  change(w);
  const api = async (path) => {
    if (fail && path.includes(fail)) throw new Error("HTTP 502");
    if (path === "pulls/7") return w.pr;
    if (path.startsWith("pulls/7/files")) {
      const page = Number(new URLSearchParams(path.split("?")[1]).get("page"));
      return w.files.slice((page - 1) * 100, page * 100);
    }
    if (path.startsWith("actions/workflows/ci.yml/runs?")) return { workflow_runs: [w.run] };
    if (path.startsWith("actions/runs/1/artifacts?")) return { artifacts: [w.artifact] };
    throw new Error(`unexpected ${path}`);
  };
  return queuePass({ api, repo: REPO, ref, tree });
}

test("the pull request passed on this tree: skip", async () => {
  assert.equal((await decide()).skip, true);
});

test("a marker counts only from a green ci.yml pull_request run of this pull request's head, in this repository", async () => {
  const changes = {
    "another tree": (w) => (w.artifact.name = `ci-pass-${"d".repeat(40)}`),
    "an expired marker": (w) => (w.artifact.expired = true),
    "a failed run": (w) => (w.run.conclusion = "failure"),
    "a run in progress": (w) => (w.run.conclusion = null),
    "another event": (w) => (w.run.event = "push"),
    "another workflow": (w) => (w.run.path = ".github/workflows/evil.yml"),
    "another commit": (w) => (w.run.head_sha = "e".repeat(40)),
    "another branch": (w) => (w.run.head_branch = "other"),
    "a fork's run": (w) => (w.run.head_repository = { full_name: "someone/mightyconsole" }),
    "a fork's pull request": (w) => (w.pr.head.repo = { full_name: "someone/mightyconsole" }),
    "a deleted fork": (w) => (w.pr.head.repo = null),
    "another base": (w) => (w.pr.base.ref = "tsk-6"),
  };
  for (const [name, change] of Object.entries(changes)) assert.equal((await decide(change)).skip, false, name);
});

test("CI, scripts and the toolchain always get the full run", async () => {
  for (const file of [".github/workflows/ci.yml", ".github/ci-image/Dockerfile", "scripts/queue-pass.mjs", "scripts/check-licenses.mjs", "rust-toolchain.toml", "package.json"]) {
    assert.equal((await decide((w) => (w.files = [{ filename: file }]))).skip, false, file);
    assert.equal((await decide((w) => (w.files = [{ filename: "docs/moved", previous_filename: file }]))).skip, false, `${file} renamed`);
  }
  // On the second page of the list.
  const many = (w) => {
    w.files = Array.from({ length: 101 }, (_, i) => ({ filename: i === 100 ? "scripts/x.mjs" : `docs/${i}.md` }));
    w.pr.changed_files = 101;
  };
  assert.equal((await decide(many)).skip, false);
});

test("any doubt is a full run", async () => {
  for (const fail of ["pulls/7", "files", "runs?", "artifacts"]) assert.equal((await decide(undefined, { fail })).skip, false, fail);
  assert.equal((await decide((w) => (w.pr.changed_files = 2))).skip, false, "a file list cut short");
  for (const count of [undefined, null, 0]) {
    const change = (w) => {
      w.files = [{ filename: ".github/workflows/ci.yml" }];
      w.pr.changed_files = count;
    };
    assert.equal((await decide(change)).skip, false, `changed_files ${count}`);
  }
  assert.equal((await decide((w) => (w.pr = {}))).skip, false, "an unexpected answer");
  assert.equal((await decide(undefined, { ref: "refs/heads/main" })).skip, false);
  assert.equal((await decide(undefined, { ref: null })).skip, false);
  assert.equal((await decide(undefined, { tree: "" })).skip, false);
});

test("ci.yml: only a green pull_request run for main leaves the marker, and only the queue reads it", () => {
  const yaml = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
  const marker = "github.event_name == 'pull_request' && github.event.pull_request.base.ref == 'main' && github.event.pull_request.head.repo.full_name == github.repository";
  assert.equal(yaml.split(`if: \${{ ${marker} }}`).length - 1, 2);
  assert.ok(yaml.indexOf("name: Every job passed or was not needed") < yaml.indexOf(marker));
  assert.match(yaml, /if: \$\{\{ github\.event_name == 'merge_group' \}\}\n\s+env:[\s\S]{0,400}node scripts\/queue-pass\.mjs/);
  for (const job of ["rust", "typescript", "dbee_desktop", "mightyconsole"]) {
    assert.ok(yaml.includes(`${job}: \${{ steps.queue.outputs.skip == 'true' && 'false' || steps.affected.outputs.${job} }}`), job);
  }
});
