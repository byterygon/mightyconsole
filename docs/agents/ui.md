# UI: Base UI, the data grid and the editors

Moved from the repository's CLAUDE.md (TSK-126), unchanged. CLAUDE.md points here.

**Layout and words: `docs/design/guidelines.md` (TSK-301, draft in review).** Which pattern
fits which content, which component for which need (the component table), the words, the stress
content every screen is checked with, and how a build is kept the same as its mockup. It is the
repo's own rule: do not apply another design system's rules where it is silent, ask instead (its
§8). Read it before designing or building a screen, a dialog or a form.

**Base UI only (Uy Son, 2026-11-14).** Every Byterygon UI component, example, fixture and app
(`packages/ui`, `packages/theme-studio`, DBee screens) is built on Base UI (`@base-ui/react`).
Never Radix (`radix-ui`, `@radix-ui/*`) or another primitive library. When a stock shadcn/ui item
is needed as a reference or a test fixture, take it from a Base UI style
(`https://ui.shadcn.com/r/styles/base-nova/<name>.json`), never `new-york` (Radix). Two libraries
fill the gaps, also Uy Son's decision: dates and times (Calendar, DatePicker, TimePicker) use
`react-day-picker` with `date-fns`, as shadcn's Calendar does, styled with token roles; form state,
fields and validation (Field/Form and the inputs wired to it) use TanStack Form
(`@tanstack/react-form`), with Base UI's Field parts for labels, descriptions and errors. Anything
else Base UI lacks is built on `useRender` and its parts; record the choice in the spec's Open
questions.

**Dialog sections, a Byterygon rule beyond Fluent 2 (Uy Son, 2026-12-04; DOC-17 OQ 129).** Dialogs,
alert dialogs and sheets set the header and footer apart from the body: a `color.border.subtle`
divider above the body, which alone scrolls, and the footer on `color.bg.canvas` behind its own
divider. `dialogClasses` in `packages/ui/src/components/dialog/dialog.tsx` carries it, so build every
popup from the shared Header/Body/Footer parts as direct children of the popup (a `<form>` around
them takes `className="contents"`), never from plain divs.

Data grid (TSK-39): `pnpm --filter @byterygon/data-grid test` (jsdom: buffers decoded by the real
`decodeArrow`, streaming with credits, keyboard, axe, conventions) and `check:browser` (Chromium over CDP:
1M x 10 rows streamed from a Worker while scrolling, frame intervals and work, JS heap without per-row
objects; CI runs it in the network namespace as a smoke test, the Decision 17 gate is reported, not
enforced). `pnpm --filter @byterygon/data-grid demo` serves the demo.

Editors (TSK-46): SqlEditor is Monaco through `packages/ui/src/lib/monaco.ts` (lazy ESM, the
worker via Vite `?worker`, never a CDN or the AMD loader; theme built from the tokens at the
editor; CodeEditor (TSK-80) the same for JSON with a JSON Schema, YAML and Protobuf, the JSON
worker loaded with the language); CodeInput is CodeMirror 6 themed by the token CSS variables (its DOM sits in a
`data-foreign-dom` element the conventions suite skips). jsdom tests use `test/fakes/monaco.ts`; `pnpm --filter @byterygon/ui check:browser` runs
the real editor in Chromium over CDP and reports bundle size and time to first keystroke (CI: the
runner's Chrome, network namespace, `BYTERYGON_REQUIRE_BROWSER=1`; locally it skips without a
browser, `BYTERYGON_BROWSER` names one).

Translations (TSK-171, DOC-26): Mightyconsole's UI speaks English and Vietnamese through i18next in
`apps/mightyconsole/ui/src/i18n/` (never in `packages/ui` or `packages/data-grid`, which take
words through the `ui-strings` lib and the grid's `labels`/`locale` props). Catalogues are
`src/locales/{en,vi}/<area>.json`, one i18next namespace per area; keys are selector calls
(`t(($) => $.ping.send)`), literal, one per meaning; a sentence with a value is one message with a
placeholder, never joined text; plurals are `_one`/`_other` keys with `count`; no translated text
at module level (call `i18n.t` inside the function, or take `t`). Numbers and dates go through
`useFormat()` (en-GB for English, vi-VN for Vietnamese); ids, offsets and revisions are printed
raw. Vietnamese words follow `src/i18n/glossary.md`. A converted area gets a Vietnamese test and a
pseudo-language test (`useLanguage("vi" | "pseudo")` from `test/support/render.tsx`, as
`test/i18n-echo.test.tsx`) and its line removed from `lint.ignore` in `i18next.config.ts`. The
browser walks start in English (`openPage` sets `mightyconsole.locale`, Chrome gets `--lang=en-GB`);
a walk in another language passes `{ locale: "vi" }` to `browser(...)`, and `signedOutPage()` gives a
page without the run's session (the sign-in page). The language is the account's (`Me.locale`,
written by Settings → Language through `app.preferences.set`), else this browser's, else the
browser's own (`src/i18n/account.ts`, `language.ts`). A tab kind gives `renderTitle(params,
profile)` so its open tabs re-title on a language change; the strip shows the profile only where
two tabs would read the same.
