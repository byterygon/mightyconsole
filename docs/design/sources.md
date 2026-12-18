# Where Byterygon UI's ideas come from

This file records the design systems and products that Byterygon UI takes ideas from, and what
was taken from each. It is a record, not a rule. The rules are in `docs/design/guidelines.md`. They
are written in Byterygon's own words, and they do not point here.

When an idea from elsewhere becomes a rule, do two things:

1. Write the rule into the guideline in full.
2. Add a line here that names the source, what was taken, and what was left out.

## Fluent 2 (Microsoft)

https://fluent2.microsoft.design

- **Taken:**
  - The base of `packages/ui`: component anatomy, appearances and sizes, states, the type ramp, the
    motion and the depth scale.
  - The double focus ring.
  - The icon set (`@/lib/icons`).
  - The ellipsis on truncated text.
  - Sentence case.
- **When:** TSK-52, TSK-53, TSK-57 (2026-11-16 onwards).
- **Not taken:**
  - The name for Byterygon's default look (Uy Son, 2026-12-18): naming it after the system it is
    built on reads as a copy.
  - Fluent's communication blue `#0f6cbd` as the default.

## Windows 11 Settings (Microsoft)

- **Taken (guideline §4.1, §2.2):**
  - The settings page: one card per setting, with an icon, a name, one line of caption and the
    control on the right.
  - Groups of cards with a small header.
  - Expanders for settings with parts.
  - Changes that apply at once, with no Save.
  - Section navigation on the left, and a title with a breadcrumb.
  - Calm, flat surfaces.
- **Why:** Uy Son, 2026-12-18: the settings experience they find best.
- **Not taken:** its look one to one. Byterygon keeps its own tokens and colours.

## JetBrains IDEs: IntelliJ IDEA, WebStorm

The IntelliJ Platform UI Guidelines, https://plugins.jetbrains.com/docs/intellij/ui-guidelines-welcome.html.
Pages read on 2026-12-18:

- Layout, validation errors, buttons, tooltip, empty state, table, notification types.
- Capitalization, punctuation, writing short and clear, platform theme colours.
- Tool window, toolbar, toolbar drop-down, built-in button, split button, Got It tooltip.
- Progress indicators, loader, progress bar, banner, balloon, tabs, group header.
- Inline help text, context help, search field, combo box, drop-down, checkbox, radio button,
  input field, text area, link.

- **Taken:**
  - **Validation timing (§4.2):**
    - A character that is not allowed is checked while typing.
    - A value that is wrong as a whole is checked when the field loses focus or the primary is
      pressed.
    - An empty required field is never checked while typing.
    - A form's primary stays enabled and marks every wrong field when it is pressed. (JetBrains
      disables it in short forms; the review of 2026-12-18 chose one rule for every form.)
  - **Tables (§4.3):**
    - Numbers are right-aligned.
    - No vertical lines between cells.
    - The header stays in place while the rows scroll.
    - A minimum column width.
    - Hierarchies go in a tree, and a thing with many settings of its own goes in a master-detail.
  - **Empty states (§4.10):** the form "No … added", one or two actions and a help link. Never
    "Nothing to show".
  - **Toast, banner or dialog by urgency (§4.9).** Banner limits: two sentences, two short actions,
    and a Hide action. Toasts auto-hide after about 10 s. (JetBrains allows two actions and error
    toasts with a fix; Byterygon keeps toasts to one action and puts errors in place or in a
    banner.)
  - **Component choice (§4.12):**
    - Radio for 2–4 options, a drop-down list from 5, a combo box only when custom values are
      allowed.
    - The search field has no label and uses its scope as the placeholder.
    - Split button rules.
    - Toolbar rules: five icons without separators, never two stacked.
    - Tabs: at most 8, labels of at most 3 words, no generic words.
    - Progress: nothing under 1 s, and time left rounded.
    - Help explains behaviour, not controls.
    - The first-use hint (JetBrains calls it a Got It tooltip) and the menu link (their drop-down
      link).
  - **Words (§5):**
    - Specific verbs on buttons, at most five words.
    - "…" when an action opens more input.
    - "Unable to", "Incorrect" and "should be".
    - Present tense, active voice, no "you", and no obvious verbs ("Specify", "Enable").
    - No generic section names (General, Options, Advanced).
    - A tooltip shows an action's name and its shortcut.
- **Why:** Uy Son, 2026-12-18: Mightyconsole is a tool for engineers, and its workbench (panes,
  tabs, tables, logs, editors) is close to an IDE's.
- **Not taken:**
  - Title case on buttons and headers. Byterygon keeps sentence case everywhere.
  - Truncation without an ellipsis.
  - The IDE's own look and names.

## IntelliJ's accent blue

- **Taken (guideline §2.1):** the hue and chroma of `#3574F0` (hue 262, chroma 0.1981) for the
  Byterygon default.
- **Not taken:** its lightness. The default is `#2b69e4`, at lightness 0.555, for two reasons:
  - White text on `#3574F0` is about 4.2:1, below WCAG AA's 4.5:1.
  - A lighter blue breaks contrast in a copied theme that has another brand hue.
- **When:** Uy Son, 2026-12-18 (TSK-301).

## Aurora (Byterygon's own, 2026-11-16)

The violet `#6b4eff` with backdrop glows. It was the default from TSK-57 to TSK-301 and is now the
`aurora` preset. It was dropped as the default because, in Uy Son's words, it tires the eye over
time, and in dark mode the glows behind components are confusing.
