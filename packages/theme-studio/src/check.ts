// The engine's contrast measurements in everyday words: which parts of a screen are hard to read, and
// where. Nothing is measured here; a part is only a name for the roles the engine paired.
import type { ContrastMeasurement } from "@byterygon/design-tokens";
import type { Derived } from "./engine.ts";

/** The role behind a part, its name, and its short name for the line in the panel. The first match counts. */
const PARTS: readonly (readonly [RegExp, string, string])[] = [
  [/^color\.(fg\.on-accent|accent\.fg|accent\.compound-fg)$/, "Text on buttons", "buttons"],
  [/^color\.(border\.focus|ring)/, "Outline of the selected field", "selected fields"],
  [/^color\.(accent\.(compound|bg)|interactive)/, "Mark on the selected item", "selected items"],
  [/^grid\.selection/, "Outline of the selected cell", "selected cells"],
  [/^color\.fg\.default$/, "Main text", "main text"],
  [/^color\.fg\.(muted|subtle)$/, "Secondary text", "secondary text"],
  [/^color\.(fg\.link|accent\.subtle-fg)$/, "Links", "links"],
  [/^color\.status\./, "Status labels", "status labels"],
  [/^(syntax|editor)\./, "Code", "code"],
  [/^(data|grid)\./, "Values in tables", "values in tables"],
  [/^terminal\./, "Terminal text", "terminal text"],
  [/^chart\./, "Chart lines", "chart lines"],
  [/^color\.border\./, "Outlines", "outlines"],
];

/** What no name above fits; said last. */
const OTHER = "Other parts";

const stateOf = ({ bg }: ContrastMeasurement) => (/active/.test(bg) ? "while pressed" : /hover/.test(bg) ? "under the pointer" : /selected/.test(bg) ? "on a selected row" : "");
const themeOf = ({ mode }: ContrastMeasurement) => (mode["theme"] === "dark" ? "dark" : "light");

export interface HardPart {
  readonly name: string;
  readonly short: string;
  /** Text, or something to see such as an outline. */
  readonly text: boolean;
  /** "in light", "in dark" or both. */
  readonly themes: ReadonlySet<"light" | "dark">;
  /** When it happens, if only then: "while pressed". */
  readonly state: string;
  /** The worst pair as people first meet it: at rest before pressed. */
  readonly worst: ContrastMeasurement;
}

/** One entry per part of a screen the engine finds hard to read or to see; texts first, "Other parts" last of its kind. */
export function hardParts({ contrast }: Pick<Derived, "contrast">): HardPart[] {
  const rank = (m: ContrastMeasurement) => (stateOf(m) ? 10 : 0) + m.ratio / m.required;
  const groups = new Map<string, { name: string; short: string; pairs: ContrastMeasurement[] }>();
  for (const m of contrast) {
    if (m.pass) continue;
    const [, name, short] = PARTS.find(([role]) => role.test(m.fg)) ?? [undefined, OTHER, "other parts"];
    const group = groups.get(name) ?? { name, short, pairs: [] };
    group.pairs.push(m);
    groups.set(name, group);
  }
  return [...groups.values()]
    .map(({ name, short, pairs }) => {
      const states = new Set(pairs.map(stateOf));
      return { name, short, text: pairs[0]!.kind === "text", themes: new Set(pairs.map(themeOf)), state: states.size === 1 ? [...states][0]! : "", worst: pairs.reduce((a, b) => (rank(b) < rank(a) ? b : a)) };
    })
    .sort((a, b) => Number(b.text) - Number(a.text) || Number(a.name === OTHER) - Number(b.name === OTHER));
}

export interface Check {
  readonly parts: readonly HardPart[];
  /** Errors that are not about contrast: a value the engine cannot use. */
  readonly broken: number;
  readonly ok: boolean;
  /** "Text is easy to read", "2 texts are hard to read". */
  readonly title: string;
  /** "Buttons while pressed, selected fields, in light". */
  readonly where: string;
}

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/** The one check of the Studio, from the engine's validation: can people read this theme? */
export function checkOf(derived: Pick<Derived, "contrast" | "errors" | "diagnostics">): Check {
  const parts = hardParts(derived);
  const broken = derived.diagnostics.filter((d) => d.severity === "error" && d.rule !== "contrast").length;
  if (parts.length === 0) {
    if (broken === 0) return { parts, broken, ok: true, title: "Text is easy to read", where: "Checked in light and dark" };
    return { parts, broken, ok: false, title: count(broken, "value cannot be used", "values cannot be used"), where: "Advanced, Checks says which and why" };
  }
  const title = parts.every((part) => part.text) ? count(parts.length, "text is hard to read", "texts are hard to read") : count(parts.length, "part is hard to see", "parts are hard to see");
  const themes = new Set(parts.flatMap((part) => [...part.themes]));
  const list = [...parts.map((part) => (part.state ? `${part.short} ${part.state}` : part.short)), ...(themes.size === 1 ? [themes.has("dark") ? "in dark" : "in light"] : [])].join(", ");
  return { parts, broken, ok: false, title, where: list.charAt(0).toUpperCase() + list.slice(1) };
}
