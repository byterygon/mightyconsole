# CI

Moved from the repository's CLAUDE.md (TSK-126), unchanged. CLAUDE.md points here.

CI (`.github/workflows/ci.yml`) runs all of the above (the `rpc-gen --check` as the drift test in
`crates/ambidex-conformance/tests/codegen.rs`) plus a gitleaks scan of the full history. The Rust
job builds the affected crates' tests once and runs them once, offline, inside a network namespace
with only loopback (TSK-124; spec §12: the conformance suite must pass network-disconnected; `sudo`
clears the environment, so the cargo settings the step needs are passed in). Protocol behaviour that must hold
on every transport goes in `crates/ambidex-conformance/src/cases.rs`, not in one transport's tests.
CI builds and tests `dbee-desktop` on Linux only, in the Rust job: no Windows or macOS build, no
performance budget and no cold-start measurement (TSK-240; DBee desktop is cancelled in this phase).
The Rust toolchain is pinned in `rust-toolchain.toml`; pnpm is pinned via `packageManager`.

On pull requests CI runs only what the change affects (TSK-89): `node scripts/affected.mjs --pretty`
prints it for your working tree against `origin/main` (crates, packages, jobs, `cargo -p` and
`pnpm --filter` arguments); `node --test scripts/affected.test.mjs` tests it. A new cross-language
dependency (Rust reading or embedding a JS package's files, or the reverse) needs a line in
`scripts/affected-rules.mjs`. Test files (TSK-235, `TEST_ONLY`: `test/`, `tests/`, `*.test.ts(x)`)
run only their own package's or crate's jobs: not its dependents', not the crate that embeds a UI,
not the lab (`tests_only` in the output lists what only tests reached). A test file that another
project's tests read by path needs a `tests: true` edge; a test in `affected.test.mjs` finds such
reads and fails until the edge is there, and another fails when a lab test (`*_lab.rs`, the
`lab-tests` feature) would need no lab. The lab's own workflows (`mightyconsole-lab.yml`,
`lab-cache.yml`) run no ci.yml job, only the lab with every tool. Pushes to main run everything, and
so does the merge queue unless the same tree already passed (below); "CI result" sums up the run. The
Linux Rust jobs run in the CI image (`.github/ci-image/`, see its README).

The long jobs run as steps side by side (TSK-234): Rust as "Rust (fmt, clippy, test)" (the tests
build and run; the name stays because the protect-main ruleset requires it), "Rust (clippy, docs)"
and "Mightyconsole in Chrome"; TypeScript as "TypeScript (typecheck)" (typecheck, build, lint; a
required name too), "TypeScript tests", "TypeScript tests (Mightyconsole, Theme Studio)" and
"TypeScript (offline and in Chrome)". Each job sets up on its own (about 1 min of runner time each).
The tests are two jobs (TSK-243): a recursive `pnpm run test` goes in dependency order, so
Mightyconsole's UI (3 to 4 min of vitest) and the Theme Studio (its by-tokens parity test, one
file of 3.5 to 5 min that `vitest --shard` cannot split) started about 2.5 min in, behind the
packages they depend on, and made "TypeScript tests" the longest job (6 to 10 min). They now run
side by side in their own job, which starts only when one of them is affected; "TypeScript tests"
runs every other package's tests (`--filter '!...'` for the two). `pre-pr` still runs every test
in one `pnpm run test`. Their rust-cache keys: the tests job's (`rust`), which
"Mightyconsole in Chrome" restores without saving; clippy's own (`rust-lint`, check builds share
nothing with test builds); the conformance server's in "TypeScript tests" (`typescript`). The
repository's caches are near GitHub's 10 GB limit, so a new job that saves a cache evicts others:
give it an existing key with `save-if: false` where it can. "CI result" lists every job in `needs`:
a new job must be added there, since only CI result and the required names gate a merge.
`scripts/pre-pr.mjs` runs the same steps one after another.

Before a push (TSK-128): `node scripts/pre-pr.mjs` runs on your machine the steps CI will run for
the change, with the same `cargo -p` and `pnpm --filter` arguments (`--dry-run` lists them,
`--keep-going` runs past a failure), and names what only CI runs: the network namespace, the
browser checks, the lab. `node --test scripts/pre-pr.test.mjs` tests
its plan; CI's Affected job runs that test.

The Mightyconsole lab on pull requests (TSK-129) runs only with a label, read by
`scripts/lab-labels.mjs`: `lab` (the scope `scripts/affected.mjs` gives as `lab_tools`),
`lab:<tool>` (several add up; `lab:all` for every tool; each tool also brings the tools its checklists
need, from their `lab: [...]` fields: `lab:idp` brings `idp nats temporal`, TSK-154 and TSK-168; `lab` gets the same) or `lab:none` (no run). Adding the label
starts it; later pushes run it again while the label stays, and a newer push cancels the run in
progress (job-level concurrency, so a label that is not a lab label never cancels one). The "Lab
decision" workflow (`lab-decision.yml`, seconds, separate from ci.yml so a label change does not
re-run CI) fails a pull request whose change needs the lab and that has no lab label. Pushes to
main, the weekly run and manual runs bring up every tool.

The lab runs as up to three jobs side by side (TSK-234, approved by Uy Son 2026-12-08): "Lab plan"
reads the labels and the scope, `scripts/lab-labels.mjs groups` turns the tools into the jobs of the
matrix (GROUPS: foundation + security + net-route's routes tests, which bring up every tool on a
full run; NATS + messaging + Kafka + Kubernetes; Temporal + LangGraph), each with only the tools its
checklists need; a scoped run starts only the jobs it needs, and a tool no checklist needs
(`lab:docker`, `lab:routes`) goes to the foundation job. "Mightyconsole lab" sums them up and leaves
the lab-pass marker only when every tool ran and all three passed. Each job uploads its evidence as
`mightyconsole-acceptance-evidence-<group>`. A new checklist goes into one group of GROUPS and into
the "Checklists to run" step (a test checks both). In the NATS, messaging, Kafka and Kubernetes
job the NATS checklist runs beside the other three rather than before them (TSK-250: it was half of
the job's Acceptance on a half-idle runner); its output follows theirs in the log and is kept as
`nats-console.log` in the evidence. That holds only while no other checklist of its group uses NATS
(their `lab: [...]` fields; a test in `scripts/lab-labels.test.mjs` checks it).

The lab's Rust cache (TSK-148) is saved by the "Lab cache" workflow (`lab-cache.yml`), not by the
lab job: on main (pushes that change Rust, Cargo or crate files), daily and by hand it runs
`apps/mightyconsole/acceptance/prebuild.sh`, which builds the cargo targets of the acceptance
checklists and net-route's lab test without bringing the lab up; the lab job restores it and
saves nothing. Since TSK-249 the cache is the whole `target/` (the workspace's own crates too,
not only rust-cache's dependencies), one `lab-target-v1-…` entry for the newest such main commit
(each save deletes the older ones), with `target/lab-sources`, the record of the sources it was
built from. Before the prebuild, `apps/mightyconsole/acceptance/source-mtimes.mjs restore` gives
the files that did not change since an old fixed time and leaves the others at their checkout
time, so cargo (which compares times, not contents) rebuilds only the crates whose sources
changed. A change to the manifests or the toolchain starts main's entry from nothing. The lab job also runs `prebuild.sh` for its run's checklists in the background
while the lab comes up (TSK-149, under `nice`), and waits for it before the checklists start, so
their `cargo` calls find everything built. A checklist that calls cargo with another package or
feature set gets a line in `prebuild.sh`.

## The merge queue

Merging goes through GitHub's merge queue (TSK-150): the protect-main ruleset requires it instead
of branches being up to date (squash, up to 2 queue entries tested at once, 1 to 5 merged
together, 30 min for the checks). The queue tests a pull request's change on top of main and the
pull requests ahead of it (`merge_group`: ci.yml runs there, in full or without its test jobs, see
below; the lab does not run, the pull request's own lab result stands; "Lab decision" passes), then squashes
it into main. So several pull requests can be open at once (other tasks, Claude and Codex): none
of them is rebased or re-run because another merged first.

The queue skips the test jobs when the same tree already passed (TSK-325). A green ci.yml run on a
pull request for main leaves a `ci-pass-<tree>` artifact (kept 7 days), named after the Git tree it
tested. The queue's Affected job (`scripts/queue-pass.mjs`) looks for that artifact on the green
runs of the queued pull request's current head and, when the queue's tree is the same, switches the
test jobs off; the licence policy and the secret scan still run. Everything runs when main or a pull
request ahead changed the tree, when the pull request comes from a fork or changes `.github/`,
`scripts/` or the toolchain and workspace files (`ALWAYS_FULL`), and on any API error or doubt. The
Affected job's summary says which and why. After a skip, only the pull request's affected jobs have
run before the merge: the push to main, which always runs everything, is what catches a mistake in
the affected analysis (or a break already on main that the queue no longer stops at), so look at it
when it is red. A later merge cancels an unfinished run on main; the next run covers both.
To see what the queue decided for a pull request and why (`Test jobs skipped: …` or `Full run: …`):

```sh
run=$(gh run list --workflow ci.yml --event merge_group --limit 20 --json databaseId,headBranch --jq '[.[] | select(.headBranch | contains("/pr-<n>-"))][0].databaseId')
job=$(gh run view "$run" --json jobs --jq '.jobs[] | select(.name == "Affected").databaseId')
gh run view --job "$job" --log | grep -E 'Test jobs skipped:|Full run:'
```

For an agent, with the human's go-ahead for that merge (enqueuing is merging):

1. Before: `pre-pr` passed, CI is green or running, the lab label is set and its run green if it
   runs (the lab is not a required check, so the queue does not wait for it).
2. `gh pr merge <n>` adds the pull request to the queue; before its required checks pass it turns
   on auto-merge instead, which enqueues it once they do. Never `--admin` (it bypasses the queue).
3. Where it is: `gh api graphql -f query='query($n:Int!){repository(owner:"byterygon",name:"mightyconsole"){pullRequest(number:$n){state mergeQueueEntry{position state}}}}' -F n=<n>`;
   the queue's own CI run: `gh run list --workflow ci.yml --event merge_group`.
4. Merged when `gh pr view <n> --json state -q .state` prints `MERGED`. Only then delete the head
   branch (deleting it earlier closes the pull request and takes it out of the queue).
5. A failing queue run takes the pull request out of the queue: fix it on the branch (or, for a
   known flaky test, nothing) and run `gh pr merge <n>` again. A conflict with a pull request
   merged ahead also takes it out: rebase on main, push, enqueue again.
6. To take it out yourself: `gh api graphql -f query='mutation($id:ID!){dequeuePullRequest(input:{id:$id}){clientMutationId}}' -f id=$(gh pr view <n> --json id -q .id)`.

A pull request behind main is not rebased for that reason, only for a conflict. A pull request
built on top of another unmerged one (stacked) waits for that one to merge: the squash leaves the
stack to rebase with `git rebase --onto origin/main <old base>`.
