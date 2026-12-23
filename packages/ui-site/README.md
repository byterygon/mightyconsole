# @byterygon/ui-site

The Byterygon UI site: a page for every component with live examples, the Theme Studio, the blocks
and the design rules, with one search and one chosen theme.

A folder that comes with each Mightyconsole release (`byterygon-ui-site-<version>.zip`), with the
licence notices of what it bundles. Open `dist/index.html` with a double click, or put `dist/` on
any web server. It makes no network requests.

```sh
pnpm --filter @byterygon/design-tokens build
pnpm --filter @byterygon/ui-site build      # writes dist/
pnpm --filter @byterygon/ui-site dev        # development server
```

See `AGENTS.md` for how the pages are generated.

License: MIT OR Apache-2.0.
