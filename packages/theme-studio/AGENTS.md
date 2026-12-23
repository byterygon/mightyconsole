# @byterygon/theme-studio

The Theme Studio of Byterygon UI (spec "Byterygon UI: design tokens, Theme Studio and component
set", section 5 and 9a; tasks TSK-48 and TSK-340). A person who is not a designer picks a look,
changes a few things in everyday words, sees them on realistic screens, and takes the theme away as
files or a link. Advanced has every seed, token and measurement. A static React app built with
Byterygon UI itself: no backend, no network, runs from a folder (`file://`) or any static server.
MIT OR Apache-2.0. The approved drawing is `docs/mockups/byterygon-ui/theme-studio`; layout and words
come from it.

```
src/studio.tsx        the Studio as a part of a page: start screen, panel, preview, dialogs, keeping
src/app.tsx           the Studio with a page of its own: address, last state, <html> in the system's light or dark
src/state/session.ts  one theme under edit: now, view, what it started from, the steps back and forward
src/state/controls.ts the basic panel's settings as changes to the theme file
src/state/resume.ts   a session from a link, a file, this browser or the page around the Studio
src/state/library.ts  the kept themes; persist.ts: link and last state; names.ts: typed name and file name
src/engine.ts         generateTokens + validate, cached by content; the scoped CSS of a look
src/check.ts          the one readable check, from the engine's measurements
src/panels/           start, basic-panel, advanced-panel (token-editor, contrast-report), stage and
                      rule-marks (the preview), use-dialog, open-dialog, checks-dialog
src/rules.generated.ts  the design rules' short texts, from docs/design/guidelines.md §10
```

## Embedding

```tsx
<Studio embedded theme={theme} view={view} onThemeChange={({ theme, view }) => …} />
```

- `embedded`: fills its parent (`h-full`) and leaves `<html>`, the address and the title alone. Its
  popups follow the `PopupContainer` around it, its controls the look of the page around it.
- `theme`, `view`: a new value replaces the theme being edited (which is kept first). The echo of what
  `onThemeChange` gave does not, so the steps back stay. Without a `theme` the start screen shows.
- `onThemeChange`: every edit, 150 ms after it is made, and at once when the Studio is taken away.
  Undoing every change gives the page's own value back. A theme the page gives is kept in this browser
  only once it is changed.

`packages/ui-site` is the one user today. Test hooks: `data-theme-studio` on the root, `data-check` on
the check, `data-studio-look` on whatever is drawn in a theme, `data-studio-sample` on a screen.

## Commands

```sh
pnpm --filter @byterygon/design-tokens build     # once: the Studio imports the engine's dist/
pnpm --filter @byterygon/theme-studio dev        # Vite dev server
pnpm --filter @byterygon/theme-studio build      # dist/: index.html, studio.js, studio.css
pnpm --filter @byterygon/theme-studio test       # Vitest (jsdom): state, persistence, the app, dist/
pnpm --filter @byterygon/theme-studio rules      # writes src/rules.generated.ts (test runs --check)
pnpm --filter @byterygon/theme-studio typecheck
pnpm --filter @byterygon/theme-studio lint       # @byterygon/lint: no raw colours, arbitrary values or raw space steps
pnpm --filter @byterygon/theme-studio check:browser   # the built Studio in Chromium: file://, server, every export
```

`check:browser` builds `dist/`, then drives a Chromium-family browser over the DevTools protocol from
`file://` and from a loopback server; the head of `scripts/browser-check.ts` lists what it proves.
Without a browser it skips unless `BYTERYGON_REQUIRE_BROWSER=1` (CI, in a network namespace);
`BYTERYGON_BROWSER` names one; `--presets a,b` and `--screenshot <dir>` help locally.

Open `dist/index.html` directly, or serve `dist/` from any static server. Nothing else is needed.

Typecheck reads `@byterygon/design-tokens` from its TypeScript source (`paths` in `tsconfig.json`),
because CI typechecks before it builds; Vite, the tests and the build use its `dist/`.

## Everything the Studio does, without the Studio (spec 9a.1)

The Studio's whole state is a theme file and a view, so every edit is a change to a file that
`by-tokens` reads, and the same engine answers:

| In the Studio | Headless |
| --- | --- |
| Basic panel, Advanced: Colours, Sizes and fonts, Tokens | edit `<name>.theme.json` (`seeds`, `overrides`), or `by-tokens preset create <name> --set seeds.radius=8 --set overrides.color.fg.link={color.brand.12}` |
| The check at the foot of the panel; Advanced: Checks; a token's contrast pairs | `by-tokens validate --theme <file> --contrast --json` (a failing measurement carries its `fix`) |
| Make readable, Fix all | `by-tokens fix --theme <file>` (`--dry-run` prints the fixed file; the engine's `fixAll`) |
| Checks: Apply fix, Apply (an alternative) | merge the diagnostic's `fix.overrides` / `fix.seeds` into the file (the engine's `applyFix`) |
| Open a theme file or link | `by-tokens import <file> [--format css\|dtcg\|shadcn\|theme] [--name <name>] [--out <file>]` (the engine's `importTheme`: the same file, byte for byte), or `by-tokens hash decode '<link>'` |
| A token's resolved values and alias chain | `by-tokens explain <token> --theme <file>` |
| The address bar, Share a link | `by-tokens hash encode --theme <file> [--mode] [--density]`, appended to the Studio's address |
| Start screen: the looks and their order | `by-tokens preset list` (same order and labels, from `PRESET_LABELS`), `by-tokens preset show <name>` |
| Use this one | `by-tokens preset create <name>-copy --from <preset>` (the engine's `duplicateTheme`: same file) |
| Use this theme: In an app (Download, Copy) | `by-tokens export <css\|tailwind\|shadcn\|dtcg\|figma\|ts\|monaco\|registry\|theme> --theme <name>.theme.json` (`--json` adds the same install note) |

The hash and the theme file are versioned and documented in
`packages/design-tokens/AGENTS.md` ("Studio state"). To open a theme in the Studio, append its
hash to the Studio URL: `file:///opt/theme-studio/index.html#by=1&theme=...`.

## A theme under edit

- **Start.** A look opens as a copy (`Byterygon copy`, file name `byterygon-copy`). Left alone it is
  not kept, and the address and the page around the Studio get the look itself.
- **Undo, redo, Reset.** Every edit is one step, with a name; a drag, or moves of one control within
  800 ms, are one step. Buttons and Ctrl/Cmd+Z, Shift+Ctrl/Cmd+Z, not while a text field has the
  keyboard (it has its own undo). Reset goes back to what the theme started from, as one step, and each
  control has its own. The steps last as long as the page; what the theme started from is kept beside it
  in this browser. A theme opened from a file or a link resets to itself.
- **Kept with no Save**, in `localStorage["byterygon.theme-studio.library"]`:
  `{"version":1,"themes":[{"savedAt","theme","label"?,"start"?}]}`, newest first, one per file name.
  `label` is the name as typed and `start` a preset's name or `{label, theme}`; both are optional, so
  lists written before TSK-340 load, and are not in the theme file or the link. A name in use gets a
  number. Without storage the Studio says so and offers the file.
- **No theme is lost** (`src/state/keep.ts`). The list is read again before every write, and a session
  replaces or removes only the entry it last read or wrote, unchanged; an entry of another tab stays and
  this theme takes a free name. The last state wins over a different theme kept under its name, which
  stays too. A theme the browser refused to keep waits on the start screen, with its steps, as long as the
  page is open. A list that cannot be read whole is copied to `…library.backup` (`.2`, `.3`) before a new
  one is written. An edit is held in `…state.pending` until its hash is made, for a page that closes.
- **The last state** is the versioned hash in the address (`replaceState`) and in
  `localStorage["byterygon.theme-studio.state"]`. On load: the address, else the storage, else the start
  screen. A link's theme is kept; a damaged or newer one opens with a notice.

## The Studio's look and the samples

The Studio keeps its own look and only what stands in a `Look` (`src/parts.tsx`) takes a theme, by
scoped CSS from the engine (`lookCss`), so a theme that is hard to read never hides its own fix and
before and after stand side by side. The samples are the blocks of `packages/ui/src/blocks`
(`<b.component {...b.preview} contained />`), scaled down when there is less room than `sampleWidth`;
a new block appears by itself. Show rules puts a number at every `places` entry of the block. All
components shows the examples of `PREVIEW_GROUPS`. Popups of a sample stay inside it.

## The check

`checkOf` turns the engine's measurements into one line: easy to read, or how many texts or parts are
not and where. Make readable is `fixAll`. Files and links wait until it passes; the theme file of a kept
theme can always be downloaded. A light main colour stays on buttons and the engine shades the parts
that are hard to see (TSK-363); one that cannot stay is moved by the engine's fix, and the panel says to
what. A main colour near the red of Delete (`mainNearDanger`) shows one grey line and blocks nothing.
Advanced lists every pair with its fix, alternatives and gamut warnings.

## Files, links, opening

- The bytes of a download are `exportTheme`'s, as `by-tokens export` prints them. `test/parity.test.ts`
  proves it for every preset, a new theme and an edited one in every format; `check:browser` for the
  real downloads. Never format an export in the Studio: add the format to the token package.
- A link holds the whole theme (`#by=1&theme=…&mode=…&density=…`). Above `SHARE_LINK_WARN` (2,000
  characters) it warns, above `SHARE_LINK_MAX` (32,000) it offers the file instead.
- Open takes a file, a link or pasted text; `importTheme` reads it. What each format gives is in
  `packages/design-tokens/AGENTS.md` ("Import").

## Offline and `file://`

Browsers refuse ES modules, module workers, `fetch` and cross-file fonts on `file://`, so the
build (`vite.config.ts`) is: one IIFE script with every dynamic import inlined, loaded by a classic
`<script defer>`, one stylesheet, every asset (fonts, the codicon font) as a `data:` URL, and
Monaco's editor worker inlined as a blob worker (the `?worker` imports of `@/lib/monaco` become
`?worker&inline`). No `crossorigin` attributes. The page's CSP has `connect-src 'none'`.
`test/dist.test.ts` checks all of it on `dist/`; the bundle is about 7 MB (Monaco, Style
Dictionary for the exports, the engine, React and Base UI) because nothing is loaded later.

## Rules

- Byterygon UI components only, imported from `@/components/<name>/<name>` (the alias points at
  `packages/ui/src`); Base UI only underneath, never Radix or another primitive library. Style with
  the token roles (`bg-surface`, `text-fg-muted`, `p-inset-lg`), as `packages/ui/AGENTS.md` says.
  `pnpm --filter @byterygon/theme-studio lint` checks it; the few intended raw values (viewport
  caps such as `max-h-[50dvh]`) are disabled on their line with the reason.
- A rule's text comes from the table in `docs/design/guidelines.md` §10, in English and Vietnamese:
  change it there and run `pnpm --filter @byterygon/theme-studio rules`. The Studio shows English.
- Every check comes from the engine (`derive` in `src/engine.ts`): never compute a contrast ratio,
  resolve an alias or validate a value in the Studio. If the Studio needs a new answer, add it to
  `@byterygon/design-tokens` and use it from both the Studio and `by-tokens`.
- A ramp's colour is picked by eye (`src/panels/color-picker.tsx`): a palette, a hue x chroma plane
  painted at the ramp's solid lightness, a field for a pasted `#hex`/`rgb()`/`oklch()`, and exact values. It
  writes only `hue` and `chroma`; lightness stays with the ramp so contrast holds. The main colour also
  keeps its exact value (`solid`) where text on it is readable. The colour maths is the engine's
  (`oklchToDisplayRgb`, `maxChroma`, `parseColorInput`). Studio-only: Base UI has no picker.
- A new seed control writes the same key the theme file has (`src/state/theme-edit.ts`), with the
  range `resolveSeeds` accepts (`packages/design-tokens/src/seeds.ts`).
- Never fetch, never load from a CDN, never add a backend. Never depend on anything in `apps/`
  (`scripts/check-licenses.mjs` fails).
- Never hard-code a preset name or label: take `PRESETS` (`src/state/presets.ts`), which comes from
  the engine's `themes/` and `presetOrder`/`presetLabel`.
- A fix is always the engine's: show `measurement.fix` / `diagnostic.fix` and apply it with
  `applyFix`. Never write a fix, a lightness or an alias choice in the Studio.
- Never parse or map an imported format in the Studio: `importTheme` of the token package does it,
  for the Studio and `by-tokens import` alike.
