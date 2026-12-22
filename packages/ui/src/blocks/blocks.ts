// The list of the blocks, as data: what each one is, the guidelines it follows, what it is built from
// and where the design rules point in it. No component is imported here, so the registry build (plain
// Node) reads it too; `index.ts` adds the components.

export type BlockId = "block-table" | "block-detail" | "block-sql" | "block-logs" | "block-settings" | "block-form" | "block-delete" | "block-states";

/** Where one design rule points: every element the selector finds, or their one area, or the first of that area. */
export interface BlockPlace {
  /** The rule, by the id the Theme Studio mockup gives it (TSK-339). */
  rule: string;
  /** A CSS selector inside the block's root (popups too, when the block is `contained`). */
  selector: string;
  mark?: "all" | "first";
}

export interface BlockInfo {
  /** The registry item's name, and the file's. */
  id: BlockId;
  title: string;
  description: string;
  /** The sections of docs/design/guidelines.md the block follows. */
  guidelines: readonly string[];
  /** Every packages/ui component the block uses, its shell and the page behind it included. */
  components: readonly string[];
  places: readonly BlockPlace[];
}

const part = (...names: string[]) => names.map((name) => `[data-part="${name}"]`).join(", ");

export const blockList: readonly BlockInfo[] = [
  {
    id: "block-table",
    title: "Table",
    description: "A page of many things of one kind in an app shell: sidebar, open tabs, search and filters, a table with statuses and right-aligned numbers, and what no match shows.",
    guidelines: ["4.3", "4.10"],
    components: ["badge", "button", "dropdown-menu", "empty-state", "icon", "icon-button", "relative-time", "search-input", "select", "sidebar", "status-bar", "table", "tabs"],
    places: [
      { rule: "main-colour", selector: part("nav-active", "main-action", "name-link") },
      { rule: "three-sizes", selector: part("title") },
      { rule: "one-main", selector: part("main-action") },
      { rule: "numbers-right", selector: part("number"), mark: "first" },
      { rule: "six-columns", selector: part("header-row") },
      { rule: "name-opens", selector: part("name-link") },
      { rule: "status-colour", selector: part("status") },
    ],
  },
  {
    id: "block-detail",
    title: "Detail page",
    description: "One thing in depth: its name and status, actions with the destructive one in a menu, summary cards, its parts as tabs, a line chart and its events.",
    guidelines: ["4.4", "4.11"],
    components: ["badge", "button", "card", "chart", "dropdown-menu", "icon", "icon-button", "relative-time", "sidebar", "stat", "status-bar", "table", "tabs"],
    places: [
      { rule: "status-by-name", selector: part("status") },
      { rule: "one-main", selector: part("main-action") },
      { rule: "danger-in-menu", selector: part("more-actions") },
      { rule: "summary-cards", selector: part("summary") },
      { rule: "short-tabs", selector: `${part("tabs")} [role="tab"]`, mark: "all" },
      { rule: "chart-colour", selector: `${part("chart")} [data-slot="chart-legend"] > li` },
    ],
  },
  {
    id: "block-sql",
    title: "SQL editor",
    description: "An editor on top and its result below, with a divider to drag between them: one main button, typed column heads, right-aligned numbers and NULL in its own style.",
    guidelines: ["4.6"],
    components: ["badge", "button", "icon", "resizable", "sidebar", "sql-editor", "status-bar", "table", "tabs", "tooltip", "type-badge"],
    places: [
      { rule: "run-main", selector: part("main-action") },
      { rule: "result-below", selector: part("result-bar") },
      { rule: "numbers-right", selector: part("number"), mark: "first" },
      { rule: "no-value", selector: part("null") },
    ],
  },
  {
    id: "block-logs",
    title: "Logs and terminal",
    description: "Log entries read from the newest, with a search, a level filter and a Live badge, above a terminal.",
    guidelines: ["4.5"],
    components: ["badge", "empty-state", "icon", "search-input", "sidebar", "status-bar", "table", "tabs", "terminal", "toggle-group"],
    places: [
      { rule: "short-choices", selector: part("level-filter") },
      { rule: "live-says-so", selector: part("live") },
      { rule: "newest-first", selector: part("newest") },
      { rule: "short-kind", selector: part("level") },
    ],
  },
  {
    id: "block-settings",
    title: "Settings",
    description: "A settings page whose changes apply at once: sections on the left, one card per setting with its control on the right, and a disabled setting that says why.",
    guidelines: ["4.1"],
    components: ["badge", "breadcrumb", "button", "icon", "select", "settings-card", "settings-group", "sidebar", "status-bar", "switch", "tabs", "toggle-group"],
    places: [
      { rule: "bar-not-box", selector: part("section-active") },
      { rule: "at-once", selector: part("title") },
      { rule: "one-card", selector: part("setting") },
      { rule: "one-line", selector: part("help", "reason") },
      { rule: "says-why", selector: part("reason") },
    ],
  },
  {
    id: "block-form",
    title: "Form",
    description: "A sheet over a table page to add one thing: labels above the fields, the error at its field, closed sections for what has a default, and the main button last.",
    guidelines: ["4.2"],
    components: ["badge", "button", "checkbox", "collapsible", "dropdown-menu", "empty-state", "field", "form", "icon", "icon-button", "input", "radio-group", "relative-time", "search-input", "select", "sheet", "sidebar", "status-bar", "table", "tabs"],
    places: [
      { rule: "labels-above", selector: part("label") },
      { rule: "error-at-field", selector: part("field-error") },
      { rule: "named-sections", selector: part("section"), mark: "all" },
      { rule: "main-last", selector: `[data-slot="sheet-content"] ${part("main-action")}` },
    ],
  },
  {
    id: "block-delete",
    title: "Delete dialog",
    description: "A question before something is lost, over a table page: the title asks, the text says what goes, the name is typed first and the button names the action.",
    guidelines: ["4.8"],
    components: ["alert-dialog", "badge", "button", "dropdown-menu", "empty-state", "field", "form", "icon", "icon-button", "input", "relative-time", "search-input", "select", "sidebar", "status-bar", "table", "tabs"],
    places: [
      { rule: "title-asks", selector: `[data-slot="alert-dialog-content"] ${part("title")}` },
      { rule: "what-is-lost", selector: part("what-is-lost") },
      { rule: "enter-safe", selector: part("confirm-name") },
      { rule: "red-danger", selector: `[data-slot="alert-dialog-content"] ${part("main-action")}` },
    ],
  },
  {
    id: "block-states",
    title: "Empty and failed",
    description: "What a region shows instead of its content: nothing added yet with the next step, and a failure with what to check, Try again and the system's message.",
    guidelines: ["4.10"],
    components: ["alert", "badge", "button", "code", "collapsible", "empty-state", "icon", "sidebar", "status-bar", "tabs"],
    places: [
      { rule: "empty-says-what", selector: part("empty"), mark: "all" },
      { rule: "next-step", selector: part("next-step") },
      { rule: "what-failed", selector: part("failed"), mark: "all" },
      { rule: "system-message", selector: part("system-message") },
    ],
  },
];
