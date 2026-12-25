# Generated files and their drift tests

Moved from the repository's CLAUDE.md (TSK-126), unchanged. CLAUDE.md points here.

Codegen (spec §2, TSK-7): `#[rpc::router]` attaches ts-rs and schemars types to every procedure;
`ambidex::codegen` turns a `Router` into `api.ts` and `api.manifest.json` (with the schema hash the
server puts in `ServerConfig`) and fails if ts-rs and schemars disagree. Procedure input/output
types therefore derive `TS` and `JsonSchema`. Inputs are checked as serde reads them, outputs as
it writes them: `#[serde(default)]` fields need `#[ts(optional = nullable)]` (clients may omit
them), `skip_serializing_if` fields `#[ts(optional)]` (the server may leave them out). The fixture
API's generated files live in `packages/ambidex/test/conformance/` and are committed; CI fails
when they are stale.

Design tokens (TSK-40, TSK-41): `packages/design-tokens/generated/<theme>/` is generated from
`themes/<theme>.theme.json` and committed (all eight files for `default`, the three CSS files for the other
presets); its drift test fails when any is stale. Regenerate with
`pnpm --filter @byterygon/design-tokens build && pnpm --filter @byterygon/design-tokens tokens build --theme <name>`
(`default` when omitted). `scripts/check-licenses.mjs` also checks the vendored fonts' licences and checksums.

Byterygon UI (TSK-42): `packages/ui/registry/` is generated from the components and the token
presets and committed; its drift test fails when stale (`pnpm --filter @byterygon/ui registry`
rewrites it, so rerun it after changing tokens too). `pnpm ui:new <name>` scaffolds a component;
`pnpm --filter @byterygon/ui verify:install` installs the registry with the real shadcn CLI into a
blank Vite app, offline (CI runs it in the network namespace).

Theme Studio rules (TSK-340): `packages/theme-studio/src/rules.generated.ts` is written from the table
"Short rules" (§10) of `docs/design/guidelines.md` by `pnpm --filter @byterygon/theme-studio rules` and
committed. The package's `test` runs `rules --check` first and fails when the two differ.

Mightyconsole UI translations (TSK-171, DOC-26 §3.3, §3.11): the key types
`apps/mightyconsole/ui/src/i18n/@types/{i18next,resources}.d.ts` are generated from the English
catalogues (`src/locales/en/*.json`) by `pnpm --filter @byterygon/mightyconsole i18n:types` and
committed. The package's `test` runs `i18n:check` (`i18next-cli types --ci`, `extract --ci
--dry-run`, `status vi`, `lint`), which fails when the types are stale, when a key the code uses is
not in English or one in English is used by no code, when Vietnamese misses, empties or copies a
message, when a placeholder or tag differs, and on hard-coded text in a converted area. Keys are
selector calls (`t(($) => $.ping.send)`, OQ 21); a value that goes through untranslated in
Vietnamese goes into `status.ignoreKeys` with the glossary term (`src/i18n/glossary.md`). After
changing `packages/ui`, also run `pnpm --filter @byterygon/mightyconsole sync:ui`.

The script engine (TSK-404): `apps/mightyconsole/server/script-engine/engine.wasm` is built from the
C sources beside it by `build.sh` with wasi-sdk 35 and committed; the CI job "Script engine" builds it
again and compares the bytes. Its README says how to change it.

The libraries a script may use (TSK-405): `apps/mightyconsole/server/script-engine/library.js` is
bundled from `apps/mightyconsole/script-lib` (`pm` and the npm packages) by
`pnpm --filter @byterygon/mightyconsole-script-lib bundle` and committed; the package's `test` bundles it
again and fails when the two differ. The server's `build.rs` runs the engine once with it and keeps the
memory it leaves in `$OUT_DIR/script.img`, which is not committed.
