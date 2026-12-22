#!/usr/bin/env node
// Whether a merge queue run may skip ci.yml's test jobs (TSK-325): only when the pull request in
// the queue already passed ci.yml on this very tree. CI result leaves a `ci-pass-<tree>` artifact
// on a green pull_request run; this looks for it on the runs of the pull request's current head.
// Anything missing, unexpected or failing means the full run.
//
//   node scripts/queue-pass.mjs --ref <merge_group.head_ref> --tree <tree>
//
// Prints the reason and appends `skip=true|false` to $GITHUB_OUTPUT. Needs GH_TOKEN and
// GITHUB_REPOSITORY. Plain ESM, no dependencies.
import { appendFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { matches } from "./affected.mjs";
import { RUN_ALL } from "./affected-rules.mjs";

/** A pull request that changes one of these always gets the full queue run: it could change what a marker means. */
export const ALWAYS_FULL = [...RUN_ALL, "scripts/**"];

const WORKFLOW = ".github/workflows/ci.yml";
const PER_PAGE = 100;

/** `{ skip, reason }`. `api(path)` answers the JSON of `repos/<repo>/<path>` or throws. */
export async function queuePass({ api, repo, ref, tree }) {
  const full = (reason) => ({ skip: false, reason });
  const number = ref?.match(/^(?:refs\/heads\/)?gh-readonly-queue\/main\/pr-(\d+)-[0-9a-f]{40}$/)?.[1];
  if (!number) return full(`not a queue ref of main: ${ref}`);
  if (!/^[0-9a-f]{40}$/.test(tree ?? "")) return full(`not a tree: ${tree}`);
  try {
    const pr = await api(`pulls/${number}`);
    if (pr.head.repo?.full_name !== repo) return full(`#${number} comes from another repository`);
    if (pr.base.ref !== "main") return full(`#${number} is not for main`);
    if (!(pr.changed_files > 0)) return full(`#${number}: GitHub gives no number of changed files`);

    const files = [];
    for (let page = 1; files.length < pr.changed_files; page++) {
      const part = await api(`pulls/${number}/files?per_page=${PER_PAGE}&page=${page}`);
      if (part.length === 0) return full(`#${number}: GitHub lists ${files.length} of ${pr.changed_files} changed files`);
      files.push(...part);
    }
    const special = files.flatMap((f) => [f.filename, f.previous_filename ?? f.filename]).find((f) => matches(f, ALWAYS_FULL));
    if (special) return full(`#${number} changes ${special}`);

    const { workflow_runs: runs } = await api(`actions/workflows/ci.yml/runs?event=pull_request&status=success&head_sha=${pr.head.sha}&per_page=${PER_PAGE}`);
    for (const run of runs) {
      // The query filters too; a wrong skip is worse than checking twice.
      const ours =
        run.event === "pull_request" &&
        run.conclusion === "success" &&
        run.path === WORKFLOW &&
        run.head_sha === pr.head.sha &&
        run.head_branch === pr.head.ref &&
        run.head_repository?.full_name === repo;
      if (!ours) continue;
      const name = `ci-pass-${tree}`;
      const { artifacts } = await api(`actions/runs/${run.id}/artifacts?name=${name}&per_page=${PER_PAGE}`);
      if (artifacts.some((a) => a.name === name && a.expired === false)) return { skip: true, reason: `#${number} passed CI on this tree (${tree}): run ${run.id}` };
    }
    return full(`#${number} has no green run on this tree (${tree})`);
  } catch (error) {
    return full(`could not tell: ${error instanceof Error ? error.message : error}`);
  }
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { ref: { type: "string" }, tree: { type: "string" } } });
  const repo = process.env.GITHUB_REPOSITORY;
  const api = async (path) => {
    const response = await fetch(`${process.env.GITHUB_API_URL ?? "https://api.github.com"}/repos/${repo}/${path}`, {
      headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${process.env.GH_TOKEN}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    return response.json();
  };
  const { skip, reason } = await queuePass({ api, repo, ref: values.ref, tree: values.tree });
  console.log(`${skip ? "Test jobs skipped" : "Full run"}: ${reason}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `skip=${skip}\n`);
}
