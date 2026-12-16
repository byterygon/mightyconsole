# @byterygon/ui

Byterygon UI components: Base UI primitives styled with the roles of `@byterygon/design-tokens`,
shipped as a self-hostable shadcn registry (`registry/`). Works offline end to end.

- Components: Button, IconButton, ToggleButton, ToggleGroup, Input, Textarea, NumberInput, PasswordInput, SearchInput, InputGroup, Checkbox, RadioGroup, Switch, Slider, FileInput, Select, Combobox, MultiSelect, Calendar, DatePicker, TimePicker (react-day-picker and date-fns), Field, Form (TanStack Form), Kbd, Meter, SqlEditor (Monaco, loaded lazily and offline, themed from the tokens), CodeInput (CodeMirror 6) (more in waves 1 to 3 of the spec).
- Theme items: `theme-default`, `theme-slate`, `theme-paper`, `theme-midnight`, `theme-terminal`,
  `theme-high-contrast`. Installed into a shadcn project, they theme stock shadcn components too.
- `pnpm ui:new <name>` scaffolds a component that passes every convention test.

## Adding a component

`pnpm ui:new <name> [--part <base-ui-part>]`, then edit the classes (token roles only), fill in the
manifest, test, `pnpm --filter @byterygon/ui registry`, add the item to `verify:install`, and
`pnpm --filter @byterygon/ui lint` (build `@byterygon/design-tokens` first). A compound Base UI part
(`meter`, `tabs`) needs its `.Root` in the scaffold. Every step with its command, the roles to use and
the errors you will meet are in the Notion guide "Byterygon UI authoring guide" (https://app.notion.com/p/4387c4201bbd81b59cb9c87e371765aa, Docs, Guide);
the rules it relies on are in [AGENTS.md](AGENTS.md).

See [AGENTS.md](AGENTS.md) for the layout, commands, styling rules and how to install from the
registry. Licence: MIT OR Apache-2.0. `test/fixtures/shadcn-base-nova/` holds unmodified stock
shadcn/ui items (MIT, see its LICENSE.md) used only by `verify:install`.
