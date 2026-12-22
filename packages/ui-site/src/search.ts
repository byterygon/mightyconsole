// The one search: every component, theme, block and rule, by its name and by what it is for.
import { blocks } from "@/blocks";
import { DATA, type ComponentDoc, RULES } from "./data.ts";
import { DRAWN_RULES } from "./drawn-rules.tsx";
import { PRESETS } from "./studio-adapter.tsx";
import { blockPath } from "./blocks.ts";

export const KINDS = ["Components", "Themes", "Blocks", "Rules"] as const;
export type Kind = (typeof KINDS)[number];

export interface Entry {
  readonly kind: Kind;
  readonly title: string;
  readonly sub: string;
  /** Where it goes; a theme is chosen instead. */
  readonly href?: string;
  readonly preset?: string;
  /** The words of its name, of what it is for, and of the rest of its page. */
  readonly words: readonly [name: readonly string[], use: readonly string[], page: readonly string[]];
}

/* Words people use for a thing that its own page does not. A short list, by title. */
const CHOICE = "choose pick option dropdown";
const ALSO: Readonly<Record<string, string>> = {
  Select: CHOICE,
  Combobox: `${CHOICE} autocomplete`,
  MultiSelect: CHOICE,
  RadioGroup: "choose pick option",
  ToggleGroup: "choose option segmented",
  Checkbox: "tick option",
  Switch: "toggle",
  Dialog: "modal popup window",
  AlertDialog: "modal confirm delete remove",
  Sheet: "drawer panel",
  Toast: "notification message",
  Alert: "banner message error warning",
  Tooltip: "hint",
  Popover: "popup",
  Spinner: "loading busy",
  Skeleton: "loading placeholder",
  Progress: "loading",
  EmptyState: "blank",
  Table: "list rows",
  DataGrid: "virtual scroll large table rows",
  Sidebar: "navigation menu",
  Badge: "label pill",
  Tag: "label chip pill",
  FileInput: "upload",
  Accordion: "expand",
  Collapsible: "expand",
  Separator: "divider line",
  Resizable: "splitter",
  Input: "textbox",
  Meter: "gauge",
  Stat: "metric number",
  Chart: "graph",
  GraphView: "diagram",
  Stepper: "wizard",
  Pagination: "paging",
  Icon: "symbol",
  Settings: "preferences options",
  Form: "create add edit",
  "Delete dialog": "confirm remove",
  "Empty and failed": "error loading",
  "Logs and terminal": "console",
  "Colour has a meaning": "color red green orange blue grey status",
  "Errors help": "message wording",
  "A button says what it does": "label wording",
  Words: "text wording writing",
  Type: "font text size",
  "Space and width": "spacing margin padding",
};

const SMALL = new Set("a an and are as at be by can do does for from how i in is it my of on one or please show that the this to use want what when where which with".split(" "));

export const wordsOf = (text: string): string[] =>
  text
    .replace(/<[^>]+>/g, " ")
    .replace(/&\w+;/g, " ")
    // "AlertDialog" is found as one word and as two.
    .replace(/([a-z])([A-Z])/g, "$& $1 $2")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu) ?? [];

const plain = (text: string) => text.replace(/`|\*\*/g, "");

const componentEntry = (c: ComponentDoc): Entry => {
  const sub = plain(c.use ?? c.description);
  return { kind: "Components", title: c.title, sub, href: `/components/${c.name}`, words: [wordsOf(c.title), wordsOf(`${sub} ${ALSO[c.title] ?? ""}`), wordsOf(`${c.name} ${c.group} ${c.description} ${c.usage.join(" ")}`)] };
};

let index: readonly Entry[] | undefined;
/** Everything the search knows. */
export const entries = (): readonly Entry[] =>
  (index ??= [
    ...DATA.components.map(componentEntry),
    ...PRESETS.map((p): Entry => ({ kind: "Themes", title: p.label, sub: p.description, preset: p.name, words: [wordsOf(p.label), wordsOf(`${p.description} theme look colour mode`), []] })),
    ...blocks.map((b): Entry => ({ kind: "Blocks", title: b.title, sub: b.description, href: blockPath(b.id), words: [wordsOf(b.title), wordsOf(`${b.description} ${ALSO[b.title] ?? ""} screen page layout`), wordsOf(b.components.join(" "))] })),
    ...DRAWN_RULES.map((d): Entry => ({ kind: "Rules", title: d.title, sub: `Rule ${d.rule}, right and wrong`, href: `/rules/${d.rule}`, words: [wordsOf(d.title), wordsOf(ALSO[d.title] ?? ""), wordsOf(d.quote)] })),
    ...[...RULES.values()].map((r): Entry => ({ kind: "Rules", title: r.title, sub: `Section ${r.id}`, href: `/rules/${r.id}`, words: [wordsOf(r.title), wordsOf(`${ALSO[r.title] ?? ""} ${blocks.some((b) => b.guidelines.includes(r.id)) ? "screen layout" : ""}`), wordsOf(r.html)] })),
  ]);

/** The components alone, by name, use and group: the filter of the list page. */
let list: readonly Entry[] | undefined;
export const componentEntries = (): readonly Entry[] => (list ??= DATA.components.map((c) => ({ ...componentEntry(c), words: [wordsOf(c.title), wordsOf(`${plain(c.use ?? c.description)} ${ALSO[c.title] ?? ""}`), wordsOf(c.group)] as const })));

/** From the start of a word; three letters or fewer only as a whole word outside the name; "options" finds "option". */
const starts = (words: readonly string[], x: string, short = false) => words.some((word) => word === x || ((x.length > 3 || short) && word.startsWith(x)) || (x.length > 4 && x.endsWith("s") && word.startsWith(x.slice(0, -1))));

/** Every word asked for must be found, or one of them in the name. Name first, then what it is for, then the rest of its page. */
export function find(query: string, among: readonly Entry[] = entries()): Entry[] {
  const all = wordsOf(query);
  const some = all.filter((x) => !SMALL.has(x) && !/^\d+$/.test(x));
  const words = some.length > 0 ? some : all;
  if (words.length === 0) return [];
  // "one of 7 options": the guidelines say for how many a choice is meant ("One of 2–4", "One of 5 or more").
  const count = /(?:^|\s)(\d{1,3})(?=\s|$)/.exec(query)?.[1];
  const onlyCount = some.length === 0 && /\bof \d{1,3}\s*$/i.test(query);
  const fits = (entry: Entry) => {
    const span = count !== undefined && entry.kind === "Components" ? (/(\d+)–(\d+)/.exec(entry.sub) ?? /(\d+) or more/.exec(entry.sub)) : null;
    if (!span) return 0;
    return Number(count) >= Number(span[1]) && Number(count) <= Number(span[2] ?? Number.POSITIVE_INFINITY) ? 10 : -20;
  };
  const score = (entry: Entry) => {
    if (onlyCount) return Math.max(0, fits(entry));
    const [name, use, page] = entry.words;
    let sum = 0;
    let missed = false;
    let named = false;
    for (const x of words) {
      const n = name[0] === x && entry.title.toLowerCase() === x ? 120 : name[0]?.startsWith(x) ? 90 : starts(name, x, true) ? 60 : starts(use, x) ? 40 : starts(page, x) ? 5 : 0;
      if (n === 0) missed = true;
      if (n >= 60) named = true;
      sum += n;
    }
    // A page that lacks one of the words still counts when another is in its name: "save button" finds Button.
    return sum > 0 && (!missed || named) ? Math.max(1, sum / words.length + fits(entry)) : 0;
  };
  return among
    .map((entry) => ({ entry, n: score(entry) }))
    .filter(({ n }) => n > 0)
    .sort((a, b) => b.n - a.n)
    .map(({ entry }) => entry);
}

/** The results by kind, the kind of the best one first. */
export function grouped(found: readonly Entry[]): { kind: Kind; found: Entry[] }[] {
  return [...new Set(found.map((entry) => entry.kind))].map((kind) => ({ kind, found: found.filter((entry) => entry.kind === kind) }));
}
