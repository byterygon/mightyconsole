// The hand-kept part of scripts/affected.mjs (TSK-89): what the two dependency graphs do not
// show. The graphs themselves come from the workspace (package.json files for pnpm, Cargo.lock
// and the members' Cargo.toml for Cargo); this file only adds the edges between them and the
// files that belong to no package or crate. Keep it short, and when in doubt run everything.
//
// Patterns are repository-relative globs: `*` within one path segment, `**` across segments.

/** Changing one of these runs everything: CI itself, the toolchains, workspace-wide config. */
export const RUN_ALL = [
  ".github/**",
  "rust-toolchain.toml",
  "package.json",
  "pnpm-workspace.yaml",
  "tsconfig.base.json",
  ".gitattributes",
  ".npmrc",
  ".cargo/**",
  "scripts/affected.mjs",
  "scripts/affected-rules.mjs",
  "scripts/affected/**",
];

/**
 * TSK-235: the lab's own workflows. They need no job of ci.yml (which never reads them), only the
 * lab with every tool (LAB_ALL_FILES); before, as part of `.github/**`, they ran all of ci.yml.
 */
export const LAB_WORKFLOWS = [".github/workflows/mightyconsole-lab.yml", ".github/workflows/lab-cache.yml"];

/**
 * TSK-235: files that only their own package's or crate's tests and checks read. They run that
 * package's or crate's jobs, but not its dependents', not the crate that embeds a UI, and not the
 * lab (the vitest files the checklists name are pure: the lab runs them again with fakes, the same
 * run as the TypeScript job's). An edge they trigger is followed the same way: another project's
 * tests that import them (scripts/affected.test.mjs finds such imports). A lab test (`*_lab.rs`,
 * the `lab-tests` feature) still needs its tool: LAB_TOOL_FILES, LAB_TOOL_EXTRA, LAB_ALL_FILES.
 */
export const TEST_ONLY = [
  "**/test/**",
  "**/tests/**",
  "**/*.test.ts",
  "**/*.test.tsx",
  // The i18next CLI's settings and the types it writes: `pnpm run i18n:check` and typecheck only.
  "apps/mightyconsole/ui/i18next.config.ts",
  "apps/mightyconsole/ui/src/i18n/@types/**",
];

/**
 * Changing one of these affects every Rust crate (workspace dependencies, lints, profiles), but no
 * JS package (Cargo.lock is diffed precisely instead).
 */
export const ALL_RUST = ["Cargo.toml"];

/**
 * The JS-Rust edges and other files read across package boundaries. `files` (globs) or a `crate`
 * or `package` on the left; what it affects on the right.
 */
export const EDGES = [
  // dbee-desktop embeds the built UI (apps/dbee/ui/dist, build.rs); the Rust job needs it first.
  { package: "@byterygon/dbee", affects: { crates: ["dbee-desktop"] } },
  // mightyconsole-server embeds its built UI (build.rs, static_ui.rs) and the Rust job runs the UI
  // against the real server in Chrome.
  { package: "@byterygon/mightyconsole", affects: { crates: ["mightyconsole-server"] } },
  // rpc-gen outputs, committed in the UI packages and drift-checked by the Rust tests.
  { files: ["apps/dbee/ui/src/gen/**"], affects: { crates: ["dbee-core"] } },
  { files: ["apps/mightyconsole/ui/src/gen/**"], affects: { crates: ["mightyconsole-server"] } },
  { files: ["packages/ambidex/test/conformance/**"], affects: { crates: ["ambidex-conformance"] } },
  { files: ["packages/ambidex/bench/generated/**"], affects: { crates: ["ambidex-bench"] } },
  // The TypeScript runtime's integration tests run against the Rust conformance server.
  { crate: "ambidex-conformance", affects: { packages: ["@byterygon/ambidex"] } },
  // The Mightyconsole UI package's tests read the lab, the acceptance harness and the release notes
  // (TSK-235: its tests only, `tests: true`; the lab and the harness need the lab, LAB_ALL_FILES).
  { files: ["apps/mightyconsole/lab/**", "apps/mightyconsole/acceptance/**", "apps/mightyconsole/release/**"], affects: { packages: ["@byterygon/mightyconsole"] }, tests: true },
  // TSK-235: test files other projects' tests read by path (scripts/affected.test.mjs finds them):
  // Byterygon UI's stand-ins for Monaco and xterm.js (the vite configs alias them for tests), the
  // data grid's IPC chunks, the codecs' schema fixtures, DBee core's PostgreSQL cluster.
  { files: ["packages/ui/test/fakes/**"], affects: { packages: ["@byterygon/mightyconsole", "@byterygon/dbee", "@byterygon/theme-studio"] }, tests: true },
  { files: ["packages/data-grid/test/support.ts"], affects: { packages: ["@byterygon/mightyconsole"] }, tests: true },
  { files: ["crates/message-codecs/tests/fixtures/**"], affects: { crates: ["mightyconsole-server"] }, tests: true },
  { files: ["apps/dbee/core/tests/support/**"], affects: { crates: ["dbee-server"] }, tests: true },
];

/**
 * Mightyconsole lab (TSK-89, batch 3): the files that belong to one tool's lab profile. `<tool>`
 * stands for each tool of apps/mightyconsole/lab/lab.mts's TOOLS. Any other change that affects
 * Mightyconsole (the shell, the server core, packages/ui, the lockfiles, ...) brings up every
 * tool, as do pushes and the weekly run.
 */
export const LAB_TOOL_FILES = [
  "apps/mightyconsole/ui/src/tools/<tool>/**",
  "apps/mightyconsole/server/src/tools/<tool>/**",
  "apps/mightyconsole/lab/<tool>/**",
  "apps/mightyconsole/acceptance/checklists/<tool>.mts",
  // TSK-124: a tool's further checklists (temporal-more, temporal-detail) and server tests.
  "apps/mightyconsole/acceptance/checklists/<tool>-*.mts",
  "apps/mightyconsole/server/tests/<tool>.rs",
  "apps/mightyconsole/server/tests/<tool>_*.rs",
  // TSK-235: the tool's words (DOC-26). Its UI tests are TEST_ONLY: they need no lab.
  "apps/mightyconsole/ui/src/locales/*/<tool>.json",
];
/**
 * TSK-124: files that change along with any tool's procedures or checklists and say nothing of
 * their own about which tools a change needs: the generated API (written by rpc-gen from the
 * server's routes), its drift test and the test that every checklist name still exists; TSK-155:
 * the root of the server's test binary, which gains a `mod` line with a tool's new test file. They
 * do not bring up every tool when they come with a tool's own files; alone, they still do.
 */
export const LAB_NEUTRAL_FILES = [
  "apps/mightyconsole/ui/src/gen/**",
  "apps/mightyconsole/server/tests/codegen.rs",
  "apps/mightyconsole/server/tests/integration.rs",
  "apps/mightyconsole/ui/test/acceptance.test.ts",
  // TSK-235: each language's list of namespaces, which gains a line with a tool's words.
  "apps/mightyconsole/ui/src/locales/*/index.ts",
];
/**
 * Lab folders named after something other than their tool. Checked before LAB_TOOL_FILES;
 * `tool: "all"` needs every tool.
 */
export const LAB_TOOL_EXTRA = [
  { files: ["apps/mightyconsole/lab/docker-host/**"], tool: "docker" },
  { files: ["apps/mightyconsole/lab/schemas/**"], tool: "kafka" },
  // TSK-315: the database driver the db tool runs against the lab's PostgreSQL.
  { files: ["crates/db-driver/**", "crates/db-driver-postgres/**"], tool: "db" },
  // TSK-115: the crate whose lab tests run against the routes profile.
  { files: ["crates/net-route/**"], tool: "routes" },
  // TSK-235: run by the checklists those tools switch on (security: sign_in_lab; messaging: the
  // codecs and registry_lab tests against the kafka profile's Schema Registry).
  { files: ["apps/mightyconsole/server/tests/sign_in_lab.rs"], tool: "idp" },
  // The codecs' fixtures are also read by nats_lab.rs (the NATS registry): kafka and nats.
  { files: ["crates/message-codecs/tests/fixtures/**"], tool: "all" },
  { files: ["crates/message-codecs/tests/**"], tool: "kafka" },
  // TSK-235: the tools through routes: its lab step runs only with every tool (TSK-117).
  { files: ["apps/mightyconsole/server/tests/routes_lab.rs"], tool: "all" },
  // TSK-264: the API client's lab test and its stand-in, in the routes profile.
  { files: ["apps/mightyconsole/server/tests/api_lab.rs", "apps/mightyconsole/lab/tools/labtools/api_standin.py"], tool: "routes" },
];
/**
 * TSK-235: files that need every tool, checked after a tool's own files: the lab's workflows, the
 * lab and its harness (TSK-89 brought every tool up for them through the UI package), and the
 * server tests' support module, which the lab tests share.
 */
export const LAB_ALL_FILES = [...LAB_WORKFLOWS, "apps/mightyconsole/lab/**", "apps/mightyconsole/acceptance/**", "apps/mightyconsole/server/tests/support/**"];

/**
 * Files that need none of the conditional jobs (the License policy and Secret scan jobs always
 * run). Markdown is documentation unless an edge above lists it.
 */
export const NO_TARGETS = [
  "**/*.md",
  // TSK-185: design mockups and their build; node docs/mockups/build.mjs --check runs by hand.
  "docs/mockups/**",
  // TSK-238: the root README's screenshots; no job reads them.
  "docs/images/**",
  // TSK-240: DBee's acceptance and budget scripts, run by hand; no job reads them.
  "apps/dbee/acceptance/**",
  "LICENSE-*",
  "apps/*/LICENSE",
  ".gitignore",
  "**/.gitignore",
  ".mcp.json",
  ".claude/**",
  "deny.toml",
  "scripts/check-licenses.mjs",
  "scripts/third-party-notices.mjs",
  "scripts/ci-measure.mjs",
  // Runs in the Affected job on every pull request.
  "scripts/affected.test.mjs",
  // TSK-128: runs on a developer's machine; its tests run in the Affected job.
  "scripts/pre-pr.mjs",
  "scripts/pre-pr.test.mjs",
  // TSK-129: read by the lab workflows (a change to them runs the lab on main); tested in Affected.
  "scripts/lab-labels.mjs",
  "scripts/lab-labels.test.mjs",
];
