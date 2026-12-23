# @byterygon/theme-studio

Byterygon Theme Studio: pick a look, change the main colour, corners, text size, font and spacing in
everyday words, and see it at once on realistic screens in light and dark. It says when a text is hard
to read and fixes it. Advanced has every seed and token. Take the theme away as files for an app or as
a link; `by-tokens` builds the same files.

A static app: build it once, then open `dist/index.html` from a folder or serve `dist/` from any
web server. It makes no network requests.

```sh
pnpm --filter @byterygon/design-tokens build
pnpm --filter @byterygon/theme-studio build      # writes dist/
pnpm --filter @byterygon/theme-studio dev        # development server
```

See `AGENTS.md` for how it works and the headless equivalent of every action.

License: MIT OR Apache-2.0.
