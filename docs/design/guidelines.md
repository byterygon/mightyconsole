# Byterygon UI guidelines: which layout for which content

**Draft by Claude for TSK-301, in review (2026-12-18).** Uy Son's own points are marked with their
name. Everything else is Claude's proposal, listed in §9 so it can be kept or changed one by one.

These rules sit on top of Fluent 2 and the component rules in `packages/ui/AGENTS.md`. Where Fluent
2 says something these rules do not, follow Fluent 2. Where they disagree, follow these rules: they
are the Byterygon rules beyond Fluent 2 (DOC-17 §6).

What Uy Son said (2026-12-18), which the rest of this file serves:

- **Windows 11 Settings is the reference** for settings and forms, and **JetBrains IDEs
  (IntelliJ IDEA, WebStorm)** for the workbench: panes, tabs, tables, logs, editors. When a rule here
  leaves a choice open, choose what those would do. Take their patterns, never their names or
  looks one to one.
- The blue default is easier on the eyes than Aurora; the blue leans to IntelliJ's, and the preset's
  name is not Fluent's (it would read as a copy). Dark mode has no gradient: where it overlaps
  components it confuses the eye.
- Layouts get messy when real content is longer or shorter than in the mockup, and builds drift
  from their mockups.
- The wording reads as machine-written.

Where the rules come from: Fluent 2 for components, Windows 11 Settings for §4.1 and §4.2, and
JetBrains' published IntelliJ Platform UI Guidelines
(https://plugins.jetbrains.com/docs/intellij/ui-guidelines-welcome.html) for tables, empty states,
validation, buttons, tooltips and words. Where they differ, the
difference is named where it applies.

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

- The default preset is **Byterygon**: a blue close to IntelliJ's (`#2b69e4`, Uy Son 2026-12-18),
  pure grey neutrals, a flat canvas (no backdrop glows) in light and dark. Aurora (violet, glows)
  and the other presets remain choices in Settings. Build and review on the default.
- Never paint a gradient, glow or image behind content. `gradient.backdrop` stays on the app root
  only. In the default preset it is the flat canvas colour.
- **Colour has a meaning or it is grey.**

  | Colour | Only for |
  | --- | --- |
  | Accent (`accent.*`) | The one primary button, the selected item, links, focus, progress |
  | Danger, warning, success, info (`danger-*`, `warning-*`, `success-*`, `info-*`) | A status that has that meaning. Never decoration, never a category |
  | Chart colours (`chart-1..8`, `chart-seq-*`, `chart-div-*`) | Charts and a person's own colour labels |
  | Everything else | Neutral roles (`fg`, `fg-muted`, `bg-*`, `border-*`) |

### 2.2 Surfaces and depth

Three levels, like Settings: **canvas** (the window), **layer** (panes and cards on it), **controls**.

- Cards sit on the canvas or on a pane, never inside another card. At most two surfaces are nested
  (pane → card). A third level means the structure is wrong: use a group header or an expander
  instead.
- Separate with a hairline (`border-subtle`) or with space. Shadows belong to flyouts, menus and
  dialogs only, as Fluent's elevation says.
- A list of cards is a **group**: the cards almost touch (`gap-stack-xs`), the group has a small
  header above it, and groups are spaced apart (`gap-stack-xl`). This is what makes Settings read
  as calm.

### 2.3 Type

Per view, use at most three sizes: the title, the body and the caption. A full page's title is the
one exception that adds a fourth.

| Role | Class | Where |
| --- | --- | --- |
| Page title in a tab | `text-subtitle-1` | `PageHeader` (`apps/mightyconsole/ui/src/app/page.tsx`), once per tab, top left |
| Title of a full page | `text-title-3` | A page with its own navigation, like Settings. Optional breadcrumb in the same line (`Settings › Network`) |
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
  about 1000 px. The token for that width comes with the pattern-components task; until it exists,
  keep a screen's current width rather than write a raw value. Wider windows get space on the
  right, not wider rows. Tables, logs, editors, maps and diagrams use the full width.
- Controls on the right of a card align to the card's right edge. Do not size them to their content
  one by one: one card group uses one control width (`w-field` or `w-panel-xs`).

### 2.5 Icons

- Fluent System Icons only (`@/lib/icons`), regular style. 20 px in a card or a nav row, 16 px
  inline.
- One icon per card or row, on the left, in `fg-muted`. A button gets an icon only when the icon is
  what a person looks for (Add, Delete, Refresh, Copy). Never an icon on every button of a footer.

## 3. Content → pattern

Find the row that matches what the screen shows. When a screen shows two kinds, it is two regions,
each with its own pattern (a detail page with a table of events is §4.4 plus §4.3).

| The content is… | Pattern | Example |
| --- | --- | --- |
| Choices that change how the app or a thing behaves: switches, selects, numbers | **Settings page** §4.1 | Settings, a stream's settings, a consumer's limits |
| What it takes to create or edit one thing: a connection, a stream, a role | **Form sheet** §4.2 | Add connection, New stream, Edit role |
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
  **page** (a tab). Creating or editing one thing and returning is a **sheet** from the right. A
  question with two or three answers is a **dialog**. Never put a page's content into a dialog
  because it is "small": Settings is a page, not a dialog.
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
  section list (narrow), as Settings does. The selected section has the accent bar, not a box.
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
  and Advanced say nothing (JetBrains' "Writing short and clear"). A section that holds a
  non-default value opens by itself and shows the value in its header.
- Labels are left-aligned. A control that depends on another (a field under a checkbox) is
  indented to the parent's label. Two or three short checkboxes (one to three words each) share a
  line; a radio group is never split into columns.
- Labels above fields. Help text under a field only when the field cannot be filled in without
  it (a format: "One per line"). Everything else goes behind an info icon next to the label
  (`InfoHint`, in Mightyconsole `HintLabel`). One line of help at most.
- Footer: secondary actions on the left (Test connection), Cancel and the one primary (Save,
  Create) on the right, primary last. Enter presses the primary, Escape is Cancel. A dangerous
  action is never the one Enter presses.
- **When to check a field** (JetBrains' validation rules):
  - A character that is not allowed, or a number that is too big: at once, while typing.
  - A value that is wrong as a whole (a name that is taken, a bad URL): when the field loses focus,
    or when the primary is pressed. Never while typing.
  - An empty required field: never while typing or on leaving the field. In a short form (three
    fields or fewer, no table) the primary stays disabled until they are filled, and focus starts in
    the first one. In a longer form the primary stays enabled; pressing it marks every wrong field
    and moves focus to the first.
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
- Columns: at most 6 visible by default, none narrower than about 64 px. Numbers are
  right-aligned, everything else left-aligned. No vertical lines between cells. The header stays
  in place while the rows scroll. A cell truncates with an ellipsis and a tooltip (JetBrains cuts
  without one; Byterygon keeps Fluent's ellipsis). The name column takes the free space. Never wrap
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
  there are more than two. The Settings tab is a §4.1 page.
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
  sentences: what happens and what cannot be undone. Buttons name the action ("Delete stream",
  not "OK") and Cancel. A destructive primary uses the danger appearance and, for Destructive calls,
  the typed confirmation of DOC-25.
- Header, body and footer are set apart (the Byterygon dialog rule, `docs/agents/ui.md`).
- Stress: a long name in the title truncates in the middle (`ORDERS-…-2026`), the full name is in
  the body.

### 4.9 Toast, banner, dialog

Which one depends on what the person must do (JetBrains' notification rules):

| The person must… | Use |
| --- | --- |
| Act now, before anything else | A dialog (§4.8) |
| Act, but not now | A banner at the top of the region it is about, with its action |
| Do nothing | A toast |

- A toast comes after an action that worked and whose result is not visible where the person is looking:
  Copied, Saved in the background, Exported. One line, past tense, at most one action (Open,
  Undo). Never for errors that need action: those go where the action is (the field, the region).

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

- Two to six cards in one row (they wrap on narrow windows), each a label (`caption-1`, muted) and
  a value (`text-title-3`), optionally a short trend or a status dot. A card that can be opened is a
  link to the matching tab. Never a chart in a summary card bigger than a sparkline.

### 4.12 Choosing a component

Most of these come from JetBrains' component pages
(https://plugins.jetbrains.com/docs/intellij/components.html), mapped to the Byterygon UI items.

**A choice of values**

| The choice is… | Use |
| --- | --- |
| Yes or no, applied at once | `Switch` (as Windows Settings) |
| Yes or no inside a form with Save | `Checkbox`. Its label says what it turns on, with no negation and no "Enable" |
| One of 2–4 options | `RadioGroup`, with a group label. Never split into columns |
| One of 2–5 options with short labels, in a toolbar or a card | `ToggleGroup` (segmented) |
| One of 5 or more | `Select`. Its default is the most likely or the safest value, never empty. Over 10 items: the common ones first, then a separator |
| One value, or one the person types | `Combobox`. With no values yet, it is a plain `Input` |
| Several of a group | `Checkbox` list or `MultiSelect` |

Items in a list are sentence case and do not repeat a word: the label "Sort by" with "Name" and
"Size", not items "Sort by name" and "Sort by size".

**Fields**

- A placeholder only says what is optional, a default, or a search's scope. It is never an example
  and never a label.
- An action on the field's value goes inside the field (`InputGroup`): browse, pick, reveal,
  generate. Never a Copy, Paste or Help button in a field.
- `Textarea`: at least 3 lines high, at most about 80 characters wide. It does not grow while
  typing; it scrolls.
- `SearchInput`: no label (the magnifier is the label), the scope as placeholder ("Search
  streams"), a clear button once there is text, Ctrl/Cmd+F to focus it. A tree or a list also
  finds by typing (the `Tree` item does).

**Actions**

- A link goes somewhere; a button does something. A link is the shortest useful phrase, never "click
  here" or "Learn more".
- `SplitButton` only when there are more than two related actions in little space, or when the
  second action is rare and dangerous. Its menu never repeats the main action. A dangerous item sits
  between separators.
- `Toolbar`: up to five icons without separators; more are grouped by separators. Rare actions go
  right or under the overflow (⋯). Never two toolbars stacked. A filter in a toolbar is an
  unlabelled single choice.
- `Tabs`: at most 8 visible, labels of at most 3 words, never General or Advanced. A tab whose
  content is not available stays, and says why inside.
- A group header is for more than three controls, in at most four words. A rarely used group may
  start closed.

**Help**

- Explain behaviour, formats, limits and the system's own terms. Never explain a control or a
  common action. If every field needs help, the labels are wrong.
- A rarely changed setting: one line under the control (§5 rule 2). A frequently used screen: an
  `InfoHint` (or a tooltip on an icon without a label).
- A Got It tooltip (to build, see the pattern-components task) points once at a new or changed
  behaviour: at most 5 lines, never for marketing, never shown again after it is closed.

**Feedback**

- `Toast`: a result auto-hides after about 10 s. One that needs a decision stays until answered.
  At most two actions. A warning or error toast carries the action that fixes it, or says how. An
  information toast that can repeat has "Don't show again".
- Banner (`Alert layout="banner"`): at the top of the region it is about. It has information,
  warning or error, at most two sentences, at most two actions of two or three words, and a Hide
  action.
- Progress: nothing for work under 1 second. A `Spinner` in place for local work (a field, a list,
  a refresh). A `Progress` bar for long or background work, with its name above ("Exporting…") and
  one line of detail below, and time left rounded ("About 10 minutes left"). Cancel when stopping
  is safe; Stop when it does not undo what was done.

## 5. Words

Short, plain, specific. Write as Settings does: the name says what it is, and anything else must
earn its place.

**Rules**

1. **Labels are nouns, buttons are verbs.** "Request timeout", "Add connection". A button never
   says OK, Yes, Submit or Confirm. It names what happens, specifically ("Check for updates", not
   "Check now"), in at most five words. A button or menu item that opens more input ends with "…"
   ("Import profiles…"); one that acts at once does not.
2. **One line of help, or none.** A sub-text is one sentence within the limits of TSK-163, which
   `apps/mightyconsole/ui/test/sub-texts.test.tsx` checks: 64 characters under a field, 80 under a
   dialog or sheet title, 120 in a confirmation. If it needs more, it goes behind the info icon (at
   most three sentences) or into the docs.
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
6. **Sentence case** everywhere, buttons and headers too (Fluent and Windows; JetBrains uses
   title case there, Byterygon does not). No full stop on labels, buttons, titles and single-line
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
   screen at the same size and in the same preset (the default), side by side, for the Typical and
   Long names frames at least. A difference is either fixed or listed in the PR with its reason.
4. **Review on the default preset, light and dark, at 1280 × 720 and 1920 × 1080.**

## 8. When these rules do not fit

A screen that needs something these rules do not cover: build the closest pattern, write what is
missing in the task's spec as an Open question ("pattern needed for …"), and add the answer here
once it is decided. Do not invent a one-off layout silently.

## 9. Claude's calls in this draft

These are proposals, not decisions. Each can be kept, changed or dropped on its own:

1. Settings becomes a page (a tab), not a dialog, and has no Save or Close button (§4.1).
2. Reading content (settings, forms, details, empty states) stops at about 1000 px (§2.4).
3. Form sheets: basics first, the rest in collapsed sections that open by themselves when they
   hold a non-default value (§4.2).
4. When fields are checked and when the primary is disabled follow JetBrains' validation rules
   (§4.2): disabled in a short form until its required fields are filled, enabled in a longer one.
5. Data screens stay dense (Task Manager's Processes tab rather than Settings' cards); at most six
   columns by default, no wrapped cells (§4.3).
6. Destructive actions of a detail page live in its ⋯ menu, not as a red header button (§4.4).
7. The empty state's primary action appears once on the screen (§4.10).
8. The words table of §5 ("Do not write") and the stress cases of §6.
9. A build PR shows mockup and build side by side for the Typical and Long names frames (§7).
10. From JetBrains' guidelines, taken as they are: tables (§4.3), toast, banner or dialog (§4.9),
    empty states (§4.10), choosing a component (§4.12) and the words rules 1, 5, 7 and 8. Not taken: title case (Byterygon keeps
    sentence case) and truncation without an ellipsis.
