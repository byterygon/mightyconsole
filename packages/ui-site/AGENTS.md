# @byterygon/ui-site: notes for agents

One offline site with four parts (TSK-357): Components, Themes, Blocks, Rules. The approved drawing is
`docs/mockups/byterygon-ui/site` (TSK-356); its decisions are the spec.

```
generate/data.ts      reads the pages' texts at build time (vite.config.ts serves them as src/data.ts)
generate/groups.ts    the group names, and the few exceptions the guidelines do not cover yet
src/app.tsx           address, chosen theme, search, back from the Studio
src/theme.ts          how the chosen theme reaches examples and popups, and the default look the frame
src/stage.tsx         what stands in the chosen theme: live examples, variants, blocks, small pictures
src/pages/            home, list, one component, blocks, rules
src/drawn-rules.tsx   eight rules drawn right and wrong with the real components
src/search.ts         the search: words, weights, "one of 7"
src/studio-adapter.tsx  the only file that touches packages/theme-studio
```

## Where a text comes from

Nothing is written here a second time. To change a page, change its source:

| On the page | Source |
| --- | --- |
| Name, variants, states, properties, parts, keyboard, notes | `packages/ui/src/components/<name>/<name>.manifest.json` |
| Example and its code | `<name>.example.tsx`; the code is cut to what one example needs |
| Line under the title, rules, order, "Use something else" | `docs/design/guidelines.md` §4.12, then "for X use Y" of the manifest's `usage` |
| What an install brings, a block's code | `packages/ui/registry/<name>.json` |
| A block's line, rules and components | `packages/ui/src/blocks/blocks.ts` |
| Rules | `docs/design/guidelines.md`, section by section |
| DataGrid | `packages/data-grid/data-grid.manifest.json` and `example/` |

- **A new component** gets its page by itself once it has a row in the guidelines' component table; the
  build stops with its name when it has none. `test/data.test.ts` compares the pages with the folders.
- **Variants and states** are the minimal example with one property changed. That works when the
  example returns the component itself (`vary`); otherwise the values are listed by name.
- **A drawn rule** quotes the guidelines; a test fails when the sentence is gone.

## Themes

- The frame has `data-site-frame` and always keeps the default look. A `Stage` (`data-stage`) takes the
  chosen theme, by its own `data-theme` and `data-density` alone. The page itself (`:root`) has the
  chosen theme too, because the popups of an example are drawn at the end of `<body>`.
- The site's own popups stay in `.s-layer` (`PopupContainer`), inside the frame's look.
- The chosen theme is kept in browser storage. `#by=` links of the Studio open it here.
- The Studio is `<Studio embedded theme view onThemeChange>` inside the frame's look: it fills its
  parent, leaves `<html>`, the address and the title alone, and only its samples take the edited
  theme. Its themes are kept by itself, in the storage key both share. Import from the Studio only
  through `studio-adapter.tsx`.

## Commands

```sh
pnpm --filter @byterygon/ui-site dev
pnpm --filter @byterygon/ui-site build       # dist/: index.html, site.js, site.css, THIRD-PARTY-NOTICES.txt
pnpm --filter @byterygon/ui-site test        # every page in jsdom; dist/ when it is built
pnpm --filter @byterygon/ui-site typecheck
pnpm --filter @byterygon/ui-site lint
```

`packages/ui/gallery` stays: `pnpm ui:new` and the tests of `packages/ui` use its list, and it shows
every example in light, dark, comfortable and compact side by side, which the site does not.
