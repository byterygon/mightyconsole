# Mightyconsole

Monorepo of Mightyconsole and Byterygon's open-source libraries: tools for engineers, built for
**air-gapped and self-hosted** environments. Assume nothing may reach the internet at runtime.

The source of truth is the Byterygon Notion workspace (connected through `.mcp.json`). This file
summarises what a session needs when Notion is unavailable.

## One product: Mightyconsole (Uy Son, 2026-12-08)

- DBee merges into Mightyconsole: there is no separate DBee app any more. Database work happens
  in Mightyconsole, not in a new DBee release.
- Mightyconsole has a web build and a desktop build; the web build comes first.
- The DBee tasks are paused (Dropped) and re-worded for Mightyconsole (TSK-227).
  `apps/dbee` is removed (TSK-317); its code is in git history.
- Not decided yet: which database features the web build needs
  first. The merge itself (permissions, audit, secrets, the shell, the order of the move) needs
  its own spec. These are open questions in DOC-20 §11; don't decide them in a task.

## Working rules (Notion: Agent Guide, section 9)

- Take only tasks in the Notion **Tasks** database whose Owner is you (Claude Code = `Claude`,
  Codex = `ChatGPT`), whose Status is `Todo`, and whose **Blocked by** tasks are all `Done`.
  Set the task to `In progress` before writing code.
- One task = one worktree = one branch = one PR. Branch name: `tsk-<number>-<short-slug>`.
  Never commit to `main`. Several PRs may be open at once (other tasks, other agents, independent
  batches); one stacked on an unmerged PR waits for that one to merge (Uy Son, 2026-11-26).
- The task's **Related docs** are the spec. If a spec is silent or wrong, don't invent the
  decision: add it to the spec's Open questions, tick **Needs human**, and continue with the rest.
- Security work (auth, grants, secrets, TLS, audit) follows the spec exactly, or stops and asks.
- Before every push to a PR branch, run `node scripts/pre-pr.mjs` (what CI will run for your
  change: fmt, clippy, docs, tests, typecheck, build, lint, licences) and fix what fails; it lists
  what only CI can check.
- A PR whose change needs the Mightyconsole lab gets a lab label once `pre-pr` passes: `lab`
  (the scope `node scripts/affected.mjs` prints as `lab_tools`), `lab:<tool>` (a scope you choose;
  `lab:all` for every tool) or `lab:none` (say why in the description). The lab runs on a PR only
  with a label, and the "Lab decision" check fails a PR that needs it and has none.
- Rebase on `main` before opening the PR; after that, only on a conflict. Merging is
  `gh pr merge <n>`, which adds the PR to the merge queue (TSK-150; never `--admin`), and only
  when the human allowed that merge: never rebase only because the branch is behind `main`. How
  the queue works for an agent: `docs/agents/ci.md`, "The merge queue". Keep edits to shared files (`Cargo.toml`, lockfiles,
  CI) minimal and list them in the PR description.
- Put the task link in the PR, the PR link in the task, and add a **Work Log** entry when done.
- Clean the disk regularly (Uy Son, 2026-12-23): a worktree's `target/` alone reaches 40 to 75 GB.
  Once the PR has merged, take down the task's lab (`lab down`, with its `COMPOSE_PROJECT_NAME`) and
  remove its worktree. Before that, run `cargo clean` in it when `target/` passes about 40 GB or the
  task will wait for long, and no build is running there. First look for uncommitted files and
  unpushed commits. Remove only what your own task made: never another session's worktree,
  containers or volumes, and never `docker system prune` or `docker volume prune`.

## Layout (ADR "Repository layout and licensing")

| Path | What | License |
| --- | --- | --- |
| `crates/*` | Rust libraries: security-types, Ambidex (engine, macros, axum, tauri, conformance), plugin-host, db-driver(-postgres), message-codecs, audit-jsonl, net-route | MIT OR Apache-2.0 |
| `packages/*` | TypeScript: ambidex, design-tokens, ui, lint, mcp, data-grid, theme-studio, ui-site | MIT OR Apache-2.0 |
| `apps/mightyconsole` | Mightyconsole, the one product: server, rpc-gen, ui, lab, release, acceptance | AGPL-3.0-only |

- Every `Cargo.toml` and `package.json` declares `license` explicitly. New crates/packages in
  `crates/` or `packages/` use `MIT OR Apache-2.0`; products in `apps/` use `AGPL-3.0-only` and
  carry their own `LICENSE`.
- Permissive code must **never** depend on AGPL code. `scripts/check-licenses.mjs` and
  `cargo-deny` (`deny.toml`) enforce this in CI.
- Crate names are provisional (`security-types` in particular is "name TBD" in Notion); rename in
  the task that fills the crate.
- What each path holds in detail: `docs/agents/layout.md`; package notes in `packages/*/AGENTS.md`.

## UI: Base UI only (Uy Son, 2026-11-14)

Every UI component, example and app is built on `@base-ui/react`, never Radix. Dates use
`react-day-picker` + `date-fns`, forms TanStack Form. Read `docs/agents/ui.md` before UI work, and `docs/design/guidelines.md`
(the repo's own rules: which layout for which content, the component table, words, stress content)
before designing or building a screen.

## Commands

```sh
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked
pnpm install --frozen-lockfile && pnpm typecheck && pnpm build && pnpm lint && pnpm test
node scripts/check-licenses.mjs
cargo deny check licenses bans sources
cargo run -p ambidex-conformance --bin rpc-gen -- --check   # drop --check to regenerate
```

The PostgreSQL driver tests start a throwaway server from `initdb`/`postgres` and need a
non-root user; without them they skip, unless `BYTERYGON_REQUIRE_POSTGRES=1` (set in CI).

- Pull requests run only what is affected: `node scripts/affected.mjs --pretty`. A new JS-Rust
  dependency needs a line in `scripts/affected-rules.mjs`.
- Generated files are committed and drift-checked: read `docs/agents/generated-files.md` before
  changing a router, the tokens or `packages/ui`.
- What CI runs and where (network namespace, CI image, where protocol tests go): `docs/agents/ci.md`.
- Offline builds (vendoring, pnpm store): `docs/agents/offline-builds.md`.

## Notion links

- Agent Guide: https://app.notion.com/p/4037c4201bbd814ab233fe141cb19ad5
- ADR Repository layout and licensing: https://app.notion.com/p/4037c4201bbd8165af4ec2eeeb4aca3c
- Setup guide (parallel Claude Code + Codex): https://app.notion.com/p/4037c4201bbd81df90edc4152dd001c7
