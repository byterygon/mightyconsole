# Byterygon UI guidelines: which layout for which content

**TSK-301, 2026-12-18.** Written by Claude from Uy Son's points; its open calls were decided by a
review he delegated (§9).

**This file is the rule.** It is Byterygon's own: the patterns, the component table and the words
are written here in full, and nothing else needs to be read to apply them. Byterygon takes ideas
from many design systems and products; where an idea came from is recorded in
`docs/design/sources.md`, never in a rule. When this file is silent, do not borrow a rule
from elsewhere: write an Open question (§8). How a component is built (anatomy, tokens, states) is
in `packages/ui/AGENTS.md`; when to use it is here.

What Uy Son asked for (2026-12-18), which the rest of this file serves:

- A clean, calm UI, with one set of rules owned by this repo.
- A blue default that is easy on the eyes, no gradient behind content in dark mode, and no name or
  look copied one to one from another product.
- Layouts that hold when real content is longer or shorter than in the mockup, and builds that
  match their mockups.
- Words that do not read as machine-written.

Read this file before you design or build a screen, a dialog, a form or a mockup. The order is:

1. Name the **content** you are showing (§3, the table).
2. Take its **pattern** and nothing else (§4).
3. Check the pattern with **stress content**: empty, one item, very long, many, failing (§6).
4. Write the **words** by §5.
5. Before the PR, compare the **build with the mockup** using the same stress content (§7).

## 1. Principles

1. **Calm.** A flat canvas, solid surfaces, colour only where it means something. Nothing moves,
   glows or tints for decoration.
2. **One primary action per view.** One accent button per page, dialog or sheet. Everything else is
   secondary or subtle.
3. **Show the answer, not the explanation.** A label and a value. The explanation goes behind an
   info icon or into the docs. Never in a paragraph on the screen.
4. **The same content always looks the same.** A list of connections is laid out the same way in
   every tool. A person learns a pattern once.
5. **Design for real content, not for the mockup's.** Names are long, lists are empty, errors
   happen. A layout that only works with "orders" and three rows is not finished.

## 2. Foundations

### 2.1 Theme

- The default preset is **Byterygon**: blue `#2b69e4` (Uy Son 2026-12-18),
  pure grey neutrals, a flat canvas (no backdrop glows) in light and dark. Aurora (violet, glows)
  and the other presets remain choices in Settings. Build and review on the default.
- Never paint a gradient, glow or image behind content. `gradient.backdrop` stays on the app root
  only. In the default preset it is the flat canvas colour.
- **Colour has a meaning or it is grey.**

  | Colour | Only for |
  | --- | --- |
  | Accent (`accent.*`) | The one primary button, the selected item, links, focus, progress |
  | Danger, warning, success, info (`danger-*`, `warning-*`, `success-*`, `info-*`) | A status that has that meaning. Never decoration, never a category |
  | Chart colours (`chart-1..8`, `chart-seq-*`, `chart-div-*`) | Charts, a person's own colour labels, and the source of each line in a merged log, where the source's name stands beside its colour |
  | Everything else | Neutral roles (`fg`, `fg-muted`, `bg-*`, `border-*`) |

  A theme's main colour may be close to the red of Delete. Save and Delete then look alike, so the
  Theme Studio says so in one grey line and blocks nothing (Uy Son, 2026-12-22).

### 2.2 Surfaces and depth

Three levels: **canvas** (the window), **layer** (panes and cards on it), **controls**.

- Cards sit on the canvas or on a pane, never inside another card. At most two surfaces are nested
  (pane → card). A third level means the structure is wrong: use a group header or an expander
  instead.
- Separate with a hairline (`border-subtle`) or with space. Shadows come only from the elevation
  tokens the items already use (`shadow-layer` on free-standing layers, `shadow-flyout`,
  `shadow-dialog`); never a shadow of a screen's own.
- A list of cards is a **group**: the cards almost touch (`gap-stack-xs`), the group has a small
  header above it, and groups are spaced apart (`gap-stack-xl`).

### 2.3 Type

Per view, use at most three sizes: the title, the body and the caption. A full page's title is the
one exception that adds a fourth.

| Role | Class | Where |
| --- | --- | --- |
| Page title in a tab | `text-subtitle-1` | `PageHeader` (`apps/mightyconsole/ui/src/app/page.tsx`), once per tab, top left |
| Title of a full page | `text-title-3` | A full page: a tab with its own section list (Settings). Optional breadcrumb in the same line (`Settings › Network`) |
| Dialog and sheet title | `text-subtitle-1` | As the Dialog item sets it |
| Section or group header | `text-body-1-strong` | Above a group of cards or a form section |
| Card or field label | `text-body-1` | The name of a setting, a field label |
| Body text, values | `text-body-1` | Values, table cells |
| Secondary line | `text-caption-1` in `fg-muted` | One line under a label, counts, times |

Never set a size with a raw value. Never use bold for emphasis inside a sentence. Use a value or a
link instead.

### 2.4 Space and width

- 4 px grid, token roles only (`inset-*`, `stack-*`, `inline-*`, `gap-*`). The page gutter is
  `inset-lg`.
- **Reading content has a maximum width:** settings, forms, detail pages and empty states stop at
  1000 px: the `size.reading` token, `max-w-reading` in Tailwind, which `ReadingFrame` sets. Wider
  windows get space on the right, not wider rows. Tables, logs, editors, maps and diagrams use the full width.
- Controls on the right of a card align to the card's right edge. Do not size them to their content
  one by one: one card group uses one control width (`w-field` or `w-panel-xs`).

### 2.5 Icons

- Icons from `@/lib/icons` only, regular style. 20 px in a card or a nav row, 16 px
  inline.
- One icon per card or row, on the left, in `fg-muted`. A button gets an icon only when the icon is
  what a person looks for (Add, Delete, Refresh, Copy). Never an icon on every button of a footer.

## 3. Content → pattern

Find the row that matches what the screen shows. When a screen shows two kinds, it is two regions,
each with its own pattern (a detail page with a table of events is §4.4 plus §4.3).

| The content is… | Pattern | Example |
| --- | --- | --- |
| Choices that change how the app or a thing behaves, each applied at once: switches, selects, numbers | **Settings page** §4.1 | Settings → Appearance, Settings → Live views |
| What it takes to create or edit one thing: a connection, a stream, a role | **Form sheet** §4.2 | Add connection, New stream, a stream's settings, a consumer's limits, Edit role |
| Many things of one kind, to scan, sort, filter and open | **Table** §4.3 | Pods, streams, messages, workflows, users |
| One thing in depth: its facts, its parts, its history | **Detail page** §4.4 | A pod, a stream, a workflow, a container |
| A stream of entries in time, read from the newest | **Log or timeline** §4.5 | Logs, events, audit, a workflow's history |
| Text a person writes and runs | **Editor with result** §4.6 | SQL, jq, a request, a message to publish |
| Things joined by relations | **Map or diagram** §4.7 | The connection tree, a LangGraph graph, an ER diagram |
| A question that must be answered before going on | **Dialog** §4.8 | Delete, trust a host key, unsaved changes |
| A short fact after an action | **Toast** §4.9 | Copied, Saved |
| A state of the whole view: nothing yet, nothing found, no rights, failed | **State** §4.10 | No connections, no results, no permission, offline |
| A few numbers that summarise a thing | **Summary cards** §4.11 | A cluster's nodes and pods, a stream's size and messages |

Decisions that come before the pattern:

- **Page, sheet or dialog?** A place someone comes back to, links to, or works in for a while is a
  **page** (a tab). A page with its own section list on the left is a **full page** (Settings is
  one). Creating or editing one thing and returning is a **sheet** from the right. A question with
  two or three answers is a **dialog**. Never put a page's content into a dialog because it is
  "small": Settings is a full page, not a dialog.
- **Settings page or form sheet?** A settings page applies each change at once. A stream's settings
  and a consumer's limits are form sheets, saved with Save, because some NATS settings cannot be
  turned off once on.
- **Table or cards?** Many things of one kind that a person compares → table. Fewer than about 12
  things that are each different (settings, tools, sections) → cards.
- **Expand in place or open?** A sub-setting of one card expands under it (expander). A thing with
  its own facts and actions opens (a detail page or a sheet).

## 4. The patterns

Every pattern lists its parts, its rules, and how it behaves with the stress content of §6.

### 4.1 Settings page

```
Title › Section                                        (text-title-3)
Group header                                           (text-body-1-strong)
┌──────────────────────────────────────────────────────────────────┐
│ ⚙  Name of the setting                       [ control      ▾ ] │
│    One short line, only when the name is not enough              │
├──────────────────────────────────────────────────────────────────┤
│ ⚙  Another setting                                      [ ○  ]  │
├──────────────────────────────────────────────────────────────────┤
│ ⚙  A setting with parts                                     ⌄    │  ← expander
└──────────────────────────────────────────────────────────────────┘
```

- One card per setting: icon, name, at most one caption line, control on the right. The card
  holds no buttons other than its control.
- A setting whose control does not fit on the right (a list, a text area, several fields) is an
  **expander**: the card shows its name and current value. Open, the fields sit inside the card,
  indented under the name.
- Changes apply at once. A settings page has **no Save and no Close button**. When a change needs
  confirmation (it is destructive or restarts something), the control asks with a dialog.
- Navigation between sections: a list on the left (wide windows) or a breadcrumb back to the
  section list (narrow). The selected section has the accent bar, not a box.
- Stress: long name → wraps to two lines, the control stays on the first line's height; long value
  in a Select → ellipsis inside the control, full value in its tooltip; a disabled setting says why
  in its caption line ("Managed by your administrator").

### 4.2 Form sheet

```
Add NATS connection                                      ✕
─────────────────────────────────────────────────────────
Name
[                                    ]
Servers
[ nats://…                           ]
Authentication
[ None                             ▾ ]

▸ Security (TLS)                       ← sections closed when on their defaults
▸ Timeouts and inboxes
▸ Reached from: This server
─────────────────────────────────────────────────────────
[Test connection]                     [Cancel] [ Save ]
```

- A sheet from the right, `panel-sheet` wide, one column of fields. Two fields share a row only
  when they are one value in two parts (host and port; from and to).
- **Basics first, the rest in sections.** The fields a person must fill in to make it work come
  first (usually three to five). Everything with a working default goes into a collapsed section
  named after what it holds (Security, Timeouts, Network). Never a generic name: General, Options
  and Advanced say nothing. A section that holds a
  non-default value opens by itself and shows the value in its header.
- Labels are left-aligned. A control that depends on another (a field under a checkbox) is
  indented to the parent's label. Two or three short checkboxes (one to three words each) share a
  line; a radio group is never split into columns.
- Labels above fields. Help text under a field only when the field cannot be filled in without
  it (a format: "One per line"). Everything else goes behind an info icon next to the label
  (`InfoHint`, in Mightyconsole `HintLabel`). One line of help at most.
- Footer: secondary actions on the left (Test connection), Cancel and the one primary (Save,
  Create) on the right, primary last. Enter presses the primary, Escape is Cancel. A dangerous
  action is never the one Enter presses, with one exception: in a typed-name confirmation, Enter may
  press it once the typed name matches.
- **When to check a field:**
  - A character that is not allowed, or a number that is too big: at once, while typing.
  - A value that is wrong as a whole (a name that is taken, a bad URL): when the field loses focus,
    or when the primary is pressed. Never while typing.
  - An empty required field: never while typing or on leaving the field.
  - The primary is always enabled. Pressing it marks every empty or wrong field and moves focus to
    the first.
  - Never on open, never in a message box, never a shaking form. The message sits at the field.
- The sheet title is the action and the kind: "Add NATS connection", "Edit stream ORDERS". No
  subtitle unless there is something the person must know before typing.
- Stress: a field error is one line under the field; a long value scrolls inside its input; 30+
  fields means the thing should be split into sections or steps.

### 4.3 Table

```
Streams                                    [Refresh ↻ 10 s] [ New stream ]
[ Search…          ] (Subject ▾) (State ▾)                     4 of 128
──────────────────────────────────────────────────────────────────────────
Name ▲            Subjects          Messages     Size      Last message
ORDERS            orders.>          1,204,551    2.1 GB    2 min ago
…
──────────────────────────────────────────────────────────────────────────
1–50 of 128                                                   ‹  1  ›
```

- The page frame of `apps/mightyconsole/ui/src/app/page.tsx`: header (title, one muted line of
  context, actions with the primary last), one row of filters, the table on the layer, the footer
  with the range.
- Data screens are **dense**: rows at the table's own height (`h-table-row`), `text-body-1`, numbers
  right-aligned and formatted, times relative with the absolute time in a tooltip. Being calm
  comes from alignment and grey, not from height.
- The first column is the thing's name and opens it (a link). Row actions are in a menu at the row's
  end (⋯), shown on hover and focus. A bulk action appears in the header only once rows are
  selected.
- Select all takes every row that matches the filter, in view or not, and a row the filter hides
  leaves the selection. When an action has a limit, its buttons are off above it and one line over
  the table says the limit and what to do.
- Columns: at most 6 visible by default, none narrower than about 64 px. A monitoring table (live
  numbers compared across rows: the NATS Monitor grid, a stream's Consumers) may have up to 9, not
  counting the row actions, and its mockup names the columns that go when it is narrow. Numbers are
  right-aligned, everything else left-aligned. No vertical lines between cells. The header stays
  in place while the rows scroll. A cell truncates with an ellipsis and a tooltip. The name column takes the free space. Never wrap
  a cell to two lines.
- A table holds one kind of flat data. Things inside things are a tree; a thing with more than four
  settings of its own is a master-detail (a table with a detail pane).
- Stress: 0 rows → the State pattern inside the table region (§4.10), with the filters kept;
  filtered to 0 → "No streams match" and a Clear filters button; 10,000 rows → paging or
  virtualisation, never all at once; a long name → ellipsis, full name in a tooltip and on its page.

### 4.4 Detail page

- Header: the thing's name (title), its kind and where it lives in one muted line, status badge
  beside the name, actions on the right (primary last, destructive actions in the ⋯ menu, never as
  a red button in the header).
- Under the header: **summary cards** (§4.11) or a fact list (`DescriptionList`, two columns, at
  most 8 facts). Then the thing's parts as **tabs** (Overview, Messages, Consumers, Settings) when
  there are more than two. A Settings tab is a §4.1 page only when its changes apply at once;
  settings saved together are edited in a form sheet (§3).
- Stress: a missing fact shows "—", not an empty gap; a fact longer than its column truncates with a
  copy button; a thing that disappeared while open shows the State pattern ("ORDERS no longer
  exists") with a way back.

### 4.5 Log or timeline

- Newest first unless the content has a natural order (a workflow's history, oldest first with a
  jump to the end). One entry per row: time (monospace, fixed width), level or kind as a short badge,
  the message. Details expand under the entry. They never open a dialog.
- Live content says so (`AutoRefreshControl` or a Live badge, `apps/mightyconsole/AGENTS.md`),
  pauses when the person scrolls away from the newest entry, and shows "n new" to return.
- Stress: a 5,000-character line wraps inside its own entry, monospace; a burst of 10,000 entries is
  virtualised; no entries → the State pattern with the time range named.

### 4.6 Editor with result

- Editor on top, result below, a resizable divider between them. The run button is the primary
  action of the editor's toolbar, with its shortcut in the tooltip. The result region has its own
  states: not run yet, running (with Cancel), rows, error (the message with the position in the
  editor marked), empty result ("0 rows").
- Stress: a result wider than the window scrolls sideways inside the result, never the page; an
  error longer than three lines collapses with Show more.

### 4.7 Map or diagram

- Full width and height of the region, a toolbar floating at the top left (fit, zoom, layout,
  legend). Selecting a node opens its details in a side pane on the right (`panel-pane`), not a
  dialog. Every diagram also has a text alternative (a list or a table) one click away.
- Stress: one node → centred, not stuck in a corner; 500 nodes → the map draws a limit and says
  which filter reduces it.

### 4.8 Dialog

- A question, not a page. Title is the question ("Delete stream ORDERS?"). Body is at most two
  sentences: what happens and what cannot be undone. A destructive confirmation may add up to three
  bullets saying what is lost. Buttons name the action ("Delete stream", not "OK") and Cancel. A
  destructive primary uses the danger appearance and, for Destructive calls, the typed confirmation
  of DOC-25.
- Header, body and footer are set apart (the Byterygon dialog rule, `docs/agents/ui.md`).
- Stress: a long name in the title truncates in the middle (`ORDERS-…-2026`), the full name is in
  the body.

### 4.9 Toast, banner, dialog

Which one depends on what the person must do:

| The person must… | Use |
| --- | --- |
| Act now, before anything else | A dialog (§4.8) |
| Act, but not now | A banner at the top of the region it is about, with its action |
| Do nothing | A toast |

- A toast comes after an action that worked and whose result is not visible where the person is looking:
  Copied, Saved in the background, Exported. One line, past tense, at most one action (Open,
  Undo), gone after about 10 s. Never for errors that need action: those go where the action is
  (the field, the region, or a banner).

### 4.10 States

Every region has these states, designed before the region's normal content:

| State | Shows | Action |
| --- | --- | --- |
| Not set up yet | The tool's icon and the reason, in one form for every tool: "No NATS connections added" | One or two actions (Add connection, Import profiles…), never three, and a help link when the docs have a page. Only here, not twice on the screen |
| Nothing found | "No streams match {{filter}}". Never "Nothing to show" | Clear filters |
| Loading | Skeleton rows in the region's own shape, after 300 ms. Never a spinner over the whole page | — |
| No permission | "No permission to see streams on ORDERS" and who can grant it | — |
| Failed | What failed in one line, the system's message in a collapsible detail | Try again, and the step to fix it when known |
| Gone | "ORDERS no longer exists" | Back to the list |

### 4.11 Summary cards

- Two to six cards in one row (they wrap on narrow windows), each a label (`text-caption-1`, muted)
  and a value (`text-subtitle-1`), optionally a short trend, a status dot or one caption line ("84% of
  10 GiB"). A card that can be opened is a link to the matching tab. Never a chart in a summary card
  bigger than a sparkline.

### 4.12 The component table

Every Byterygon UI item, when to use it, and its rules of use. A screen uses only these; a need
none of them meets is an Open question (§8), not a one-off component. Names are the items of
`packages/ui` (the copies in `apps/*/ui/src/components/ui` are the same items).

**Choosing among close ones**

| The need is… | Use | Not |
| --- | --- | --- |
| Yes or no, applied at once | `Switch` | `Checkbox` |
| Yes or no inside a form with Save | `Checkbox` | `Switch` |
| One of 2–4 options | `RadioGroup` | `Select` |
| One of 2–5 short options in a toolbar or a card | `ToggleGroup` | `RadioGroup` |
| One of 5 or more | `Select` | `RadioGroup` |
| A value from a list that also accepts a typed value | `Combobox` | `Select` |
| Several of a group | `Checkbox` list, or `MultiSelect` past 6 | toggles |
| A number in a range, set by feel | `Slider` | `NumberInput` |
| An exact number | `NumberInput` | `Slider` |
| A measurement against a known limit (memory, quota) | `Meter` | `Progress` |
| Work going on | `Progress` (long, background), `Spinner` (in place) | `Meter` |
| A status or a count | `Badge` | `Tag` |
| A label the person added and can remove | `Tag` | `Badge` |
| Go somewhere | a link | `Button` |
| Do something | `Button` | a link |

**The table**

| Item | Use for | Rules |
| --- | --- | --- |
| `Button` | An action with a label | One primary per view, last in its row. A specific verb, at most five words, sentence case. "…" when it opens more input. A dangerous action is never the one Enter presses, except in a typed-name confirmation (§4.2) |
| `IconButton` | A frequent action whose icon is enough | Its tooltip is its name and shortcut. Never the only way to a destructive action |
| `SplitButton` | More than two related actions in little space, or a second action that is rare and dangerous | The menu never repeats the main action. A dangerous item sits between separators |
| `ToggleButton`, `ToggleGroup` | A state on a toolbar (wrap lines, follow); 2–5 short options | Labels of one or two words |
| `Input` | Free text | Label above. Placeholder only for optional, default or scope, never an example or a label |
| `InputGroup` | A field with a scheme, unit or an action on its value | Actions inside: browse, pick, reveal, generate. Never Copy, Paste or Help |
| `NumberInput` | An exact number | Unit in the label or as a suffix. Width `w-field` |
| `PasswordInput` | A secret | Write-only once stored: empty means keep |
| `SearchInput` | Finding in many items | No label. The scope as placeholder ("Search streams"). Clear button. Ctrl/Cmd+F focuses it |
| `Textarea` | Long or multi-line text | At least 3 lines high, at most about 80 characters wide. Scrolls, does not grow |
| `CodeInput` | A short query or expression (jq, SQL, JSON) | One line submits with Enter |
| `CodeEditor`, `SqlEditor` | Code a person writes and runs | §4.6. The run action and its shortcut on its toolbar |
| `KeyValueEditor` | Headers, labels, environment variables | An empty row ready at the end. Duplicate keys marked |
| `Select` | One of 5 or more | Default is the most likely or safest value, never empty. Common items first; a separator past 10. Items do not repeat a word the label has |
| `Combobox` | A value from a list or typed | With no values yet, a plain `Input` |
| `MultiSelect` | Several of more than 6 | Chosen items as removable chips |
| `Checkbox` | Yes or no in a form; several of a group | Label says what it turns on, no negation, no "Enable" |
| `RadioGroup` | One of 2–4 | A group label. Never split into columns |
| `Switch` | A setting applied at once | Label is the setting, not "On"/"Off" |
| `Slider` | A value by feel | Shows the value |
| `DatePicker`, `TimePicker`, `Calendar` | Dates and times | Times shown in the person's zone, with the zone named |
| `FileInput` | A file from the person's machine | Says the accepted types and size limit |
| `Field`, `Form` | Every labelled control | Error under the field, one line. §4.2 for when to check |
| `InfoHint` | Help a frequent screen needs once | At most three sentences. Never repeats the label |
| `FirstUseHint` | Pointing once at a new or changed behaviour | At most 5 lines, an optional title, one dismiss button. Never for marketing. Once closed it never shows again (per browser, by its id). One at a time |
| `Tooltip` | The name and shortcut of an icon or a truncated value | Never the only place of needed information |
| `Popover` | A small editor or detail that stays open while used | Closes on Escape and outside click |
| `HoverCard` | A preview of what a link points to | Never the only way to the content |
| `DropdownMenu` | Actions of one thing (the ⋯ menu) | Destructive item last, between separators |
| `MenuLink` | A few rare, related actions in a tight place ("Import or export ▾" beside a list's count) | Link text names what the actions are about. Never the only way to a frequent action |
| `ContextMenu` | The same actions on right click | Never the only way to an action |
| `CommandPalette` | Every action by name | Each command shows its shortcut |
| `Menubar`, `NavigationMenu` | App-level menus and site navigation | Not inside a tab's content |
| `Dialog` | A short task or question that blocks | §4.8. Header, body and footer set apart |
| `AlertDialog` | Confirming a destructive action | The button names the action ("Delete stream"). Typed confirmation for destructive calls (DOC-25) |
| `Sheet` | Create or edit one thing and return | §4.2. `panel-sheet` wide |
| `Toast` | A result the person may not see otherwise | One line, past tense, at most one action (Open, Undo). Auto-hides after about 10 s. Never an error that needs action (§4.9) |
| `Alert` | A message that belongs to a place | Inline in the flow, or `layout="banner"` at the top of its region: at most two sentences, at most two actions of two or three words, a Hide action |
| `EmptyState` | A region with nothing in it | §4.10: "No NATS connections added", one or two actions, a help link |
| `Skeleton` | Loading, after 300 ms | In the region's own shape. Never over a whole page |
| `Spinner` | Local work over 1 s (a field, a list, a refresh) | In place, never a page overlay |
| `Progress` | Long or background work | Name above ("Exporting…"), one line of detail below, time left rounded ("About 10 minutes left"). Cancel if stopping is safe, Stop if not |
| `Meter` | A measurement against a known limit | The value as text too |
| `Tabs` | Parts of one thing | At most 8, labels of at most 3 words, never General or Advanced. An unavailable tab stays and says why |
| `Toolbar` | Actions of a region | Up to five icons without separators; then groups. Rare actions right or in ⋯. Never two stacked |
| `Breadcrumb` | Where a section of a full page sits | Only on a full page (§3) |
| `Pagination` | Pages of a long list | The range ("1–50 of 128") beside it |
| `Stepper` | A task done in order | Only for three steps or more |
| `Sidebar` | The app's tool list | Collapses to icons; labels in tooltips |
| `StatusBar` | Facts about the whole app | One line each, truncating. Never an action only found here |
| `Resizable` | Panes the person sizes | A minimum size per pane. The size is remembered |
| `ScrollArea` | A region that scrolls on its own | Only the region scrolls, never the page behind it |
| `Card` | One subject on a page (settings, summary) | Never a card inside a card |
| `SettingsCard` | One setting applied at once on a settings page (§4.1) | Icon, name, at most one caption line, the control on the right; no other button. A disabled setting says why (`disabledReason`) |
| `SettingsGroup` | The settings cards of one subject | A small header above cards that almost touch. Never inside a card |
| `SettingsExpander` | A setting whose control does not fit on the right: a list, several fields | The header shows the current value. Open, the fields sit inside the card, under the name. Opens by itself when it holds a non-default value |
| `ReadingFrame` | The frame of a settings page, a form page, a detail page or an empty state | Stops at `max-w-reading` (§2.4); its blocks `gap-stack-xl` apart. Never around tables, logs, editors, maps or diagrams |
| `Accordion`, `Collapsible` | Sections a person opens when needed | Opens by itself when it holds a non-default value (§4.2) |
| `Separator` | Between groups | Not between every item |
| `Table` | Many things of one kind | §4.3 |
| `DataGrid` (`packages/data-grid`) | The rows of a query result: any number, streamed | Row numbers, name and type in the header, NULL in italics; Enter opens the cell's value. Never for a list of things, which is `Table` (DOC-33 OQ 22) |
| `AutoRefreshControl` (the app's, `ui/src/app/auto-refresh.tsx`) | How often a screen reads its data again | Off for a new screen. In the header, or in a tree's first row (DOC-33 OQ 22) |
| `Tree` | Things inside things | Finds by typing. A table holds flat data only |
| `DescriptionList` | Facts of one thing | At most 8; "—" for a missing one |
| `Stat` | One number that matters | §4.11 |
| `Badge` | A status or a count | One word. Colour only when it has a meaning (§2.1) |
| `Tag` | A label the person added | Removable |
| `TypeBadge` | A data type | Only beside a value or a column |
| `Kbd` | A shortcut | As the platform writes it (⌘ on macOS, Ctrl elsewhere) |
| `RelativeTime` | Any time | Relative, absolute in its tooltip |
| `JsonViewer`, `CodeBlock`, `HexView` | Values to read and copy | Copy button. Long values scroll inside |
| `LogViewer` | Lines as they arrive | §4.5 |
| `Timeline` | Spans and events over time | §4.5 |
| `GraphView` | Nodes and edges | §4.7, with a text alternative |
| `DiagramCanvas` | Placed nodes with content of their own (an ER diagram's tables, a plan's steps) | §4.7, with a text alternative |
| `Terminal` | An interactive shell | Fills its region |
| `Chart` | Values over time or across categories | Chart colours only (§2.1). Axis labels and units |
| `Avatar` | A person | With their name beside it |
| `Icon` | Meaning at a glance | From `@/lib/icons`. One per row or card |

## 5. Words

Short, plain, specific. The name says what it is; anything else must earn its place.

**Rules**

1. **Labels are nouns, buttons are verbs.** "Request timeout", "Add connection". A button never
   says OK, Yes, Submit or Confirm. It names what happens, specifically ("Check for updates", not
   "Check now"), in at most five words. A button or menu item that opens more input ends with "…"
   ("Import profiles…"); one that acts at once does not.
2. **One line of help, or none.** A sub-text is one sentence within the limits of TSK-163, which
   `apps/mightyconsole/ui/test/sub-texts.test.tsx` checks: 64 characters under a field, 80 under a
   dialog or sheet title, 120 in a confirmation. If it needs more, it goes behind the info icon (at
   most three sentences) or into the docs.
   Help explains behaviour, formats, limits and the system's own terms, never a control or a
   common action. If every field needs help, the labels are wrong.
3. **Say what it is for the person, not how the system works.** "Messages read but not
   acknowledged", not "Delivered to a reader, not acknowledged yet. NATS calls it Ack pending. At
   Max ack pending the server delivers nothing new…". The protocol name may follow in the info
   tooltip.
4. **No narration of the obvious.** Do not say that a list is a list, that a button opens
   something, that changes apply when they visibly do, or where data is stored unless the person
   must act on it.
5. **Errors: what happened, then what to do,** in the person's terms and with the real name or
   value: "Unable to reach nats://10.0.0.5:4222. Check that the server is running." Say "Unable
   to", not "Failed to"; "Incorrect", not "Invalid" or "Illegal"; "should be", not "must be". Never
   "Something went wrong", never a stack trace in the main text.
6. **Sentence case** everywhere, buttons and headers too. No full stop on labels, buttons, titles and single-line
   captions; a full stop after each sentence when there are two. No "!", and "?" only in a
   confirmation. No contractions. Numbers as digits. Times relative, absolute in the tooltip.
7. **Present tense, active voice, one idea per sentence, no "you".** "Uses a secure connection",
   not "The use of a secure connection is required". Drop the verbs a control already says: no
   "Specify" on a field, "Allow" or "Enable" on a checkbox, "Prefer" on a radio button.
8. **Tooltips.** An action's tooltip is its name, then its shortcut when it has one. Help behind an
   info icon is at most about 250 px wide and 10 lines, and never repeats the setting's name.
9. **Same thing, same word.** Use the terms of `apps/mightyconsole/ui/src/i18n/glossary.md` and the
   system's own names (stream, consumer, pod). Never two words for one thing on one screen.
10. **Vietnamese** follows the same rules and the glossary. Translate the meaning, not the English
   sentence's structure. A Vietnamese caption is as short as the English one.

**Do not write** (the patterns that read as machine-written):

| Avoid | Write instead |
| --- | --- |
| A sentence joined with a colon or semicolon to a second sentence: "Kept on the server; your own are only yours." | Two short sentences, or only the one that matters |
| Explaining a term with "X calls it Y" in the main text | The person's word in the label, the system's word in the tooltip |
| Lists of three in running text: "Subjects, request-reply and the server of a NATS system." | Nothing, or one concrete line |
| "This lets you…", "Here you can…", "Easily…", "Simply…", "Note that…", "Please…" | The instruction itself |
| Repeating the title in the caption | No caption |
| Restating a rule from the spec ("A stored secret is only ever sent to the target it was entered for…") | The consequence for the person: "Enter the password again to save" |
| Parentheses for an aside | Drop the aside |

## 6. Stress content

Design and review every pattern with these, in the mockup and in the build:

| Case | Example data |
| --- | --- |
| Empty | No items, no connections, no permission |
| One | One item, one node, one row |
| Typical | What the lab seeds |
| Long names | 80-character names with no spaces (`orders-eu-west-1-production-replica-…`), a 2,000-character value, Vietnamese labels (often 30 % longer) |
| Many | 10,000 rows, 500 nodes, 40 tabs |
| Narrow | 1280 × 720 window, the sidebar open |
| Failing | The system unreachable, a permission refused, a timeout half way |

A pattern is done when every case looks intended: nothing overlaps, nothing pushes a control off
its row, nothing leaves the person without a next step.

## 7. Mockup and build stay the same

Mockups (`docs/mockups`) drift from builds when they are drawn with ideal content. So:

1. **A mockup draws the stress frames.** Every screen in a mockup has at least the Typical, Empty,
   Long names and Failing frames of §6, with the real words (from the catalogue when they exist).
2. **A mockup names its pattern** for each region (§3) and uses only the parts of that pattern. A
   new part is a proposal in the mockup's Decisions section.
3. **The build PR shows pairs.** For each screen a mockup drew: the mockup frame and the built
   screen at the same size and in the same preset (the default), side by side, for the Typical,
   Empty and Long names frames at least. A difference is either fixed or listed in the PR with its reason.
   A mockup approved before TSK-301 keeps its `tokens.snapshot.css` (`docs/mockups/README.md`), so
   its frame in the pair shows that snapshot's look, not the current default.
4. **Review on the default preset, light and dark, at 1280 × 720 and 1920 × 1080.**

## 8. When these rules do not fit

A screen that needs something these rules do not cover: build the closest pattern, write what is
missing in the task's spec as an Open question ("pattern needed for …"), and add the answer here
once it is decided. Do not invent a one-off layout silently.

## 9. Decisions

The draft's open calls were decided on 2026-12-18 by an agent review that Uy Son delegated the
decision to. They are now rules, written into the sections named:

1. Settings is a full page, not a dialog, with no Save or Close button (§3, §4.1).
2. Reading content stops at 1000 px, one size token (§2.4).
3. Form sheets: basics first, the rest in collapsed sections that open by themselves when they hold
   a non-default value (§4.2).
4. The primary of a form is always enabled; pressing it marks every empty or wrong field (§4.2).
5. Data screens stay dense: rows, not cards; at most six columns by default; no wrapped cells (§4.3).
6. Destructive actions of a detail page live in its ⋯ menu (§4.4).
7. The empty state's primary action appears once on the screen (§4.10).
8. The words table of §5 and the stress cases of §6.
9. A build PR shows mockup and build side by side for the Typical, Empty and Long names frames
   (§7).
10. The component table (§4.12), the toast, banner or dialog choice (§4.9), the empty-state form
    (§4.10), sentence case everywhere, and the words rules.

11. Two rows of the component table: `DataGrid` and `AutoRefreshControl` (DOC-33 OQ 22, Uy Son,
    2026-12-20).

Recommended by Claude from the NATS review; Uy Son delegated their adoption on 2026-12-22
(TSK-342):

12. A stream's settings and a consumer's limits are form sheets, not settings pages (§3, §4.4).
13. A monitoring table may have up to nine columns; all other tables keep six, which changes 5
    (§4.3).
14. In a typed-name confirmation, Enter may press the dangerous action once the name matches
    (§4.2, §4.12).
15. A destructive confirmation may add up to three bullets saying what is lost (§4.8).

Decided by Uy Son on 2026-12-22 with the NATS Info and tables mockup (TSK-345):

16. A summary card may carry one caption line (§4.11).

Decided on 2026-12-24 by an agent review that Uy Son delegated, with the Docker mockup (TSK-371, PR #563):

17. The source of each line in a merged log takes a chart colour, beside its name (§2.1).
18. Select all takes every row that matches the filter, a hidden row leaves the selection, and an
    action's limit is said over the table (§4.3).

A later change to any of these is a change to this file, in a PR that says why.

## 10. Short rules

The rules above in everyday words, for people who are not designers. The Theme Studio shows them
beside its controls and on its sample screens, as advice that never blocks a download. Change a row
in the same PR as its rule, then run `pnpm --filter @byterygon/theme-studio rules`, which writes
the Studio's texts from this table; its tests fail when the two differ.

| Id | Rule | Title | Text | Title in Vietnamese | Text in Vietnamese |
| --- | --- | --- | --- | --- | --- |
| `main-colour` | §2.1 | Where the main colour goes | On the one main button, the selected item, links, focus and progress. | Màu chính dùng ở đâu | Trên một nút chính, mục đang chọn, liên kết, viền chọn và tiến độ. |
| `main-colour-red` | §2.1 | Close to the red of Delete | Close to red, so Save and Delete look alike | Gần màu đỏ của nút Xoá | Gần màu đỏ, nút Lưu và Xoá trông giống nhau |
| `background` | §2.1 | Keep the background quiet | A soft glow, as in Aurora, belongs to the whole window only. Nothing else gets a gradient or a picture. | Giữ nền yên tĩnh | Vệt sáng nhẹ, như ở Aurora, chỉ dùng cho nền của cả cửa sổ. Không đặt màu chuyển sắc hay hình ảnh ở chỗ khác. |
| `dense` | §4.3 | Compact suits tables | A table looks calm because of alignment and grey, not because of tall rows. | Gọn hợp với bảng | Bảng dễ nhìn nhờ căn thẳng và màu xám, không nhờ hàng cao. |
| `one-main` | §1 | One main button | One per page, dialog or side sheet. Every other button is quieter. | Một nút chính | Mỗi trang, hộp thoại hoặc bảng bên chỉ có một. Mọi nút khác đều nhạt hơn. |
| `three-sizes` | §2.3 | Three text sizes | One screen uses three at most: title, text and small text. A full page such as Settings may have a larger title. | Ba cỡ chữ | Mỗi màn hình có nhiều nhất ba cỡ: tiêu đề, chữ thường và chữ nhỏ. Trang đầy đủ như Cài đặt có thể dùng tiêu đề lớn hơn. |
| `status-colour` | §2.1 | Label colours have a meaning | Status colours on labels only show a status. Never decoration, never a category. | Màu nhãn có nghĩa | Trên nhãn, màu trạng thái chỉ để báo trạng thái. Không để trang trí hay phân loại. |
| `chart-colour` | §2.1 | Charts have their own colours | Lines and bars take their colours from a set made for charts, not from the status colours. | Biểu đồ có bộ màu riêng | Đường và cột lấy màu từ bộ màu dành cho biểu đồ, không lấy màu trạng thái. |
| `numbers-right` | §4.3 | Numbers on the right | Numbers line up on the right, everything else on the left. | Số căn phải | Số căn bên phải, mọi thứ khác căn bên trái. |
| `six-columns` | §4.3 | Six columns at most | A table shows no more than six at first. A table of live numbers may have up to nine. | Nhiều nhất sáu cột | Lúc đầu bảng có nhiều nhất sáu cột. Bảng số liệu trực tiếp được có đến chín cột. |
| `name-opens` | §4.3 | The name opens the thing | The first column is the name, and the name is a link. | Tên mở ra chi tiết | Cột đầu tiên là tên, và tên là một liên kết. |
| `status-by-name` | §4.4 | Status beside the name | Its kind and where it lives are in one quiet line below. | Trạng thái cạnh tên | Loại và nơi đặt nằm trong một dòng nhạt ở dưới. |
| `danger-in-menu` | §4.4 | Delete stays in this menu | The header of a page has no button for it. | Xoá nằm trong menu này | Đầu trang không có nút xoá. |
| `summary-cards` | §4.11 | Two to six numbers | Each card has a label and a value. | Hai đến sáu con số | Mỗi thẻ có một nhãn và một giá trị. |
| `short-tabs` | §4.12 | Short tabs | Eight tabs at most, three words each at most. | Tab ngắn gọn | Nhiều nhất tám tab, mỗi tab nhiều nhất ba từ. |
| `run-main` | §4.6 | Run is the main button | It is on the bar above the text it runs. | Chạy là nút chính | Nút nằm trên thanh phía trên phần chữ mà nó chạy. |
| `result-below` | §4.6 | Result under the text | The line between them can be moved to size each part. | Kết quả nằm dưới | Đường ngăn ở giữa kéo được để đổi độ cao mỗi phần. |
| `no-value` | §4.12 | A missing value looks different | In the result of a query, NULL is in italics. | Ô không có giá trị hiện khác đi | Trong kết quả truy vấn, NULL được viết nghiêng. |
| `newest-first` | §4.5 | Newest first | Unless the entries have an order of their own. One per row: the time, its kind, the message. | Mới nhất ở trên | Trừ khi các mục có thứ tự riêng. Mỗi hàng một mục: thời gian, loại, nội dung. |
| `short-kind` | §4.5 | Each entry shows its kind | A short label, such as Warning, between the time and the message. | Mỗi mục có ghi loại | Một nhãn ngắn, như Warning, nằm giữa thời gian và nội dung. |
| `live-says-so` | §4.5 | Live says so | A label shows that new entries keep coming. | Nội dung trực tiếp được ghi rõ | Một nhãn cho biết các mục mới vẫn đang đến. |
| `short-choices` | §4.12 | Short choices | Two to five choices side by side, one or two words each. | Lựa chọn ngắn | Hai đến năm lựa chọn cạnh nhau, mỗi lựa chọn một hoặc hai từ. |
| `one-card` | §4.1 | One card per setting | An icon, a name and its control on the right. | Mỗi cài đặt một thẻ | Một biểu tượng, một tên và phần điều khiển ở bên phải. |
| `at-once` | §4.1 | Changes apply at once | So a settings page has no Save button and no Close button. | Thay đổi có hiệu lực ngay | Vì vậy trang cài đặt không có nút Lưu hay nút Đóng. |
| `one-line` | §5 | One line of help, or none | A line stands under the name only when the name is not enough. | Một dòng trợ giúp, hoặc không có | Dưới tên chỉ có thêm một dòng khi tên chưa đủ rõ. |
| `says-why` | §4.1 | Off limits, with the reason | A setting that cannot be changed says why under its name. | Bị khoá thì ghi rõ lý do | Cài đặt bị khoá có ghi lý do ngay dưới tên. |
| `bar-not-box` | §4.1 | A bar, not a box | In the section list of a settings page, a small bar marks the open section. | Một vạch, không phải khung | Trong danh sách mục của trang cài đặt, một vạch nhỏ đánh dấu mục đang mở. |
| `labels-above` | §4.2 | Labels above fields | The fields stand in one column, with their labels above them. | Nhãn nằm trên trường | Các trường xếp thành một cột, nhãn nằm phía trên. |
| `error-at-field` | §4.2 | The error sits at the field | One line under the field says what it should be. Never a message box. | Lỗi nằm ngay tại trường | Một dòng dưới trường cho biết giá trị đúng. Không dùng hộp thông báo. |
| `named-sections` | §4.2 | The rest is folded away | What already works stays closed, under the name of what it holds. | Phần còn lại được gập lại | Những gì đã dùng được thì gập lại, dưới tên của nội dung bên trong. |
| `main-last` | §4.2 | The main button is last | Cancel and the main button are on the right. Other actions are on the left. | Nút chính nằm cuối | Huỷ và nút chính ở bên phải. Các thao tác khác ở bên trái. |
| `title-asks` | §4.8 | The title is the question | It names the action and the thing. | Tiêu đề là câu hỏi | Tiêu đề nêu thao tác và tên của thứ bị tác động. |
| `what-is-lost` | §4.8 | Two sentences at most | What happens, and what cannot be undone. Up to three short points may say what is lost. | Nhiều nhất hai câu | Điều gì xảy ra, và điều gì không thể hoàn tác. Có thể thêm tối đa ba ý ngắn về những gì sẽ mất. |
| `enter-safe` | §4.2 | Enter deletes only when the name matches | Until the typed name matches, Enter must not press the red button. | Enter chỉ xoá khi tên khớp | Khi tên gõ vào chưa khớp, Enter không được bấm nút đỏ. |
| `red-danger` | §4.8 | A button that deletes is red | It names what it does, never OK. | Nút xoá có màu đỏ | Nút nêu rõ việc nó làm, không ghi OK. |
| `empty-says-what` | §4.10 | Empty says what is missing | An icon and one line, the same way everywhere. | Khi trống, cho biết còn thiếu gì | Một biểu tượng và một dòng, ở đâu cũng giống nhau. |
| `next-step` | §4.10 | A way to begin | A place with nothing in it yet has one or two buttons, never three. | Có cách để bắt đầu | Nơi chưa có gì thì có một hoặc hai nút, không bao giờ ba. |
| `what-failed` | §4.10 | What failed, then what to do | One line with the real name in it, then the step that may fix it. | Lỗi gì, rồi cần làm gì | Một dòng có tên thật, rồi đến bước có thể sửa được. |
| `system-message` | §4.10 | The system's words come last | They are under Details, which can be closed. | Thông báo gốc của hệ thống nằm cuối | Thông báo nằm trong phần Details, có thể gập lại. |
| `switch-box` | §4.12 | A switch or a box | A switch works at once. A box waits for Save. | Công tắc hay ô chọn | Công tắc có hiệu lực ngay. Ô chọn chờ đến khi lưu. |
| `one-word` | §4.12 | One word per status | Grey when the colour would mean nothing. | Mỗi trạng thái một nhãn ngắn | Dùng màu xám khi màu không mang nghĩa gì. |
| `name-progress` | §4.12 | Progress has a name | The name above, one line of detail below, the time left rounded. | Tiến độ có tên | Tên ở trên, một dòng chi tiết ở dưới, thời gian còn lại làm tròn. |
| `delete-last` | §4.12 | Delete comes last | A line keeps it apart from the rest of the menu. | Xoá nằm cuối | Một đường kẻ tách mục này khỏi phần còn lại của menu. |
