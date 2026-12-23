// Reads everything the pages show from the files that already say it: each component's manifest and
// example, the registry, and docs/design/guidelines.md. Nothing is written a second time. What does
// not fit (a component without a group, an example that is not there) stops the build with its name.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { marked } from "marked";
import { parseSync } from "vite";
import type { ComponentDoc, RuleChapter, SiteData } from "../src/data.ts";
import { AGAINST, GROUPS, NOT_IN_TABLE } from "./groups.ts";

const ROOT = join(import.meta.dirname, "../../..");
const UI = join(ROOT, "packages/ui");
export const GUIDELINES = join(ROOT, "docs/design/guidelines.md");

interface Source {
  readonly manifest: string;
  readonly example: string;
  /** The registry item; null for a package of its own. */
  readonly item: string | null;
}

/** The components of packages/ui, and the data grid, which is a package of its own. */
export function sources(): Source[] {
  const folder = join(UI, "src/components");
  return [
    ...readdirSync(folder)
      .sort()
      .map((name) => ({ manifest: join(folder, name, `${name}.manifest.json`), example: join(folder, name, `${name}.example.tsx`), item: join(UI, "registry", `${name}.json`) })),
    { manifest: join(ROOT, "packages/data-grid/data-grid.manifest.json"), example: join(ROOT, "packages/data-grid/example/data-grid.example.tsx"), item: null },
  ];
}

interface Manifest extends Pick<ComponentDoc, "name" | "title" | "description" | "base" | "variants" | "states" | "props"> {
  readonly usage: string;
  readonly dependencies: readonly string[];
  readonly parts?: ComponentDoc["parts"];
  readonly slots: readonly { readonly name: string }[];
  readonly examples: { readonly minimal: string; readonly realistic: string };
  readonly accessibility: readonly string[];
}

interface Item {
  readonly registryDependencies?: readonly string[];
  readonly files: readonly { readonly content: string }[];
}

const fail = (why: string): never => {
  throw new Error(`ui-site: ${why}`);
};
const read = (path: string) => readFileSync(path, "utf8");
const json = <T>(path: string) => JSON.parse(read(path)) as T;

// ---------------------------------------------------------------------------------------------
// The guidelines' tables

const cells = (line: string) =>
  line
    .replace(/\\\|/g, "\u0001")
    .split("|")
    .slice(1, -1)
    .map((cell) => cell.trim().replaceAll("\u0001", "|"));

function rowsAfter(guidelines: string, heading: string): string[][] {
  const lines = (guidelines.split(heading)[1] ?? fail(`the guidelines have no ${heading}`)).split("\n");
  const start = lines.findIndex((line) => line.startsWith("|"));
  const rows: string[][] = [];
  for (let i = start + 2; lines[i]?.startsWith("|"); i += 1) rows.push(cells(lines[i]!));
  return rows;
}

const names = (cell: string) => [...cell.matchAll(/`(\w+)`/g)].map((m) => m[1]!);

interface Row {
  readonly use: string | null;
  readonly rules: string | null;
  readonly group: string;
  readonly order: number;
}

/** The component table (§4.12): order, use and rules of each item. The table has no headings; groups.ts names them. */
function componentTable(guidelines: string): Map<string, Row> {
  const table = new Map<string, Row>();
  let group = "";
  for (const [items = "", use = "", rules = ""] of rowsAfter(guidelines, "**The table**")) {
    for (const item of names(items.replace(/\(.*\)/, ""))) {
      group = GROUPS.find(([first]) => first === item)?.[1] ?? group;
      table.set(item, { use, rules, group, order: table.size });
    }
  }
  return table;
}

// ---------------------------------------------------------------------------------------------
// The texts of a manifest

/** Sentences, without breaking at "e.g." or inside a name such as Dialog.Popup. */
const sentences = (text: string) =>
  text
    .split(/(?<=[.!?)])\s+(?=[A-Z<"])/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);

/** "for X use Y" in a usage text: when to take another component. */
function others(manifest: Manifest, titles: ReadonlySet<string>) {
  const out: { need: string; use: string }[] = [];
  for (const sentence of sentences(manifest.usage)) {
    for (const clause of sentence.split(/;\s+|,\s+(?=(?:and |or )?for )/)) {
      const hit = /^(?:and |or )?((?:For|When|To)\s+.+?),?\s+use\s+(?:the |an? )?([A-Z]\w+)/i.exec(clause.replace(/^.*?\binstead;?\s+/, ""));
      const use = hit?.[2];
      if (!hit || use === undefined || use === manifest.title || !titles.has(use) || AGAINST[manifest.title]?.includes(use)) continue;
      const need = hit[1]!.replace(/\s*\([^)]*\)/g, "").trim();
      out.push({ need: need.replace(/^./, (letter) => letter.toUpperCase()), use });
    }
  }
  return out;
}

const KEYS = /\b(Tab|Enter|Space|Escape|Arrow\w*|arrows?|arrow keys?|Home|End|Delete|Backspace|Shift|Alt|Ctrl|keyboard|PageUp|PageDown|focus\w*)\b/;

// ---------------------------------------------------------------------------------------------
// The examples

/** Import paths as an installed project has them (`@/components/ui/button`). */
const installed = (code: string) => code.replace(/@\/components\/([\w-]+)\/\1"/g, '@/components/ui/$1"');

// The few fields read from the syntax tree of an example.
interface Node {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly [key: string]: unknown;
}

function program(code: string, what: string): Node[] {
  const { program: tree, errors } = parseSync("example.tsx", code);
  if (errors.length > 0) fail(`${what}: ${errors[0]!.message}`);
  return tree.body as unknown as Node[];
}

const declared = (node: Node, code: string): string[] => {
  const declaration = (node["declaration"] as Node | null | undefined) ?? node;
  const list = declaration["declarations"] as Node[] | undefined;
  if (list) {
    return list.flatMap((item) => {
      const id = item["id"] as Node;
      return typeof id["name"] === "string" ? [id["name"]] : (code.slice(id.start, id.end).match(/\w+/g) ?? []);
    });
  }
  const id = declaration["id"] as Node | null | undefined;
  return typeof id?.["name"] === "string" ? [id["name"]] : [];
};

const mentions = (text: string, name: string) => new RegExp(`\\b${name.replaceAll("$", "\\$")}\\b`).test(text);

/** One example with only the imports and helpers it needs. */
export function exampleCode(file: string, wanted: string): string {
  const code = installed(file);
  const body = program(code, wanted);
  // A statement keeps the comment above it.
  const parts = body.map((node, i) => ({ text: code.slice(body[i - 1]?.end ?? 0, node.end).trim(), isImport: node.type === "ImportDeclaration", names: declared(node, code) }));
  const keep = new Set([parts.find((part) => part.names.includes(wanted)) ?? fail(`there is no example ${wanted}`)]);
  for (let grew = true; grew; ) {
    grew = false;
    const used = [...keep].map((part) => part.text).join("\n");
    for (const part of parts) {
      if (part.isImport || keep.has(part) || !part.names.some((name) => mentions(used, name))) continue;
      keep.add(part);
      grew = true;
    }
  }
  const kept = parts.filter((part) => keep.has(part)).map((part) => part.text);
  const text = kept.join("\n\n");
  const imports = parts
    .filter((part) => part.isImport)
    .map((part) => {
      const statement = /^import (type )?(?:(\w+)(?:, )?)?(?:\{([\s\S]*?)\})? from (".*?");?$/.exec(part.text);
      if (!statement) return part.text;
      const [, type = "", standard, list = "", from] = statement;
      const local = (name: string) => name.replace(/^type /, "").split(" as ").at(-1)!;
      const needed = list
        .split(",")
        .map((name) => name.trim())
        .filter((name) => name && mentions(text, local(name)));
      const main = standard && mentions(text, standard) ? standard : "";
      if (needed.length === 0 && !main) return "";
      return `import ${type}${[main, needed.length > 0 ? `{ ${needed.join(", ")} }` : ""].filter(Boolean).join(", ")} from ${from};`;
    })
    .filter(Boolean);
  return `${imports.join("\n")}\n\n${text}\n`;
}

/** Whether an example returns the component itself at its root: then its variants can be drawn from it. */
export function returnsBare(file: string, wanted: string, title: string): boolean {
  const node = program(file, wanted).find((statement) => declared(statement, file).includes(wanted)) ?? fail(`there is no example ${wanted}`);
  const statements = (((node["declaration"] as Node | undefined) ?? node)["body"] as Node | undefined)?.["body"] as Node[] | undefined;
  let value = statements?.find((statement) => statement.type === "ReturnStatement")?.["argument"] as Node | undefined;
  while (value?.type === "ParenthesizedExpression") value = value["expression"] as Node;
  if (value?.type !== "JSXElement") return false;
  return ((value["openingElement"] as Node)["name"] as Node)["name"] === title;
}

// ---------------------------------------------------------------------------------------------
// The rules pages

function ruleChapters(guidelines: string, components: readonly ComponentDoc[]): RuleChapter[] {
  const byTitle = new Map(components.map((c) => [c.title, c.name]));
  /** Names of components and § references become links; a wide table scrolls on its own. */
  const linked = (html: string) =>
    html
      .replace(/<code>(\w+)<\/code>/g, (all, name: string) => (byTitle.has(name) ? `<a href="#/components/${byTitle.get(name)}">${name}</a>` : all))
      .replace(/§(\d+(?:\.\d+)?)/g, (all, id: string) => `<a href="#/rules/${id}">${all}</a>`)
      .replace(/<table>/g, '<div class="s-scrollx"><table>')
      .replace(/<\/table>/g, "</table></div>");
  const html = (markdown: string) => linked(marked.parse(markdown, { async: false }));
  return guidelines
    .split(/^## (?=\d+\. )/m)
    .slice(1)
    .map((text) => {
      const [, id, title] = /^(\d+)\. (.*)$/m.exec(text) ?? fail("a chapter of the guidelines has no number");
      const subs = text
        .slice(text.indexOf("\n") + 1)
        .split(/^### (?=\d+\.\d+ )/m)
        .map((sub, i) => {
          if (i === 0) return { id: id!, title: title!, html: html(sub) };
          const [, subId, subTitle] = /^(\d+\.\d+) (.*)$/m.exec(sub)!;
          return { id: subId!, title: subTitle!, html: html(sub.slice(sub.indexOf("\n") + 1)) };
        });
      return { id: id!, title: title!, subs };
    });
}

// ---------------------------------------------------------------------------------------------

export function siteData(): SiteData {
  const guidelines = read(GUIDELINES);
  const table = componentTable(guidelines);
  for (const [first] of GROUPS) if (!table.has(first)) fail(`the group that starts at ${first} has no such row in the component table`);
  const choices = rowsAfter(guidelines, "**Choosing among close ones**").map(([need = "", use = "", not = ""]) => ({ need, use, not }));
  const all = sources().map((source) => ({ ...source, manifest: json<Manifest>(source.manifest) }));
  const titles = new Set(all.map(({ manifest }) => manifest.title));

  const components = all
    .map(({ manifest: m, example, item }): ComponentDoc => {
      const after = NOT_IN_TABLE[m.title];
      const neighbour = after === undefined ? undefined : table.get(after);
      const row = table.get(m.title) ?? (neighbour ? { use: null, rules: null, group: neighbour.group, order: neighbour.order + 0.5 } : fail(`${m.title} is not in the component table of docs/design/guidelines.md (§4.12)`));
      const file = read(example);
      const usage = sentences(m.usage);
      return {
        name: m.name,
        title: m.title,
        ...row,
        description: m.description,
        usage,
        others: others(m, titles),
        choices: choices.flatMap((c, i) => (names(c.use).includes(m.title) || names(c.not).includes(m.title) ? [i] : [])),
        base: m.base,
        deps: m.dependencies,
        items: item === null ? null : (json<Item>(item).registryDependencies ?? []).map((name) => name.replace("@byterygon/", "")),
        variants: m.variants,
        states: m.states.map(({ name, props, description }) => ({ name, description, ...(props ? { props } : {}) })),
        props: m.props.map(({ name, type, description, default: value, deprecated }) => ({ name, type, description, ...(value === undefined ? {} : { default: value }), ...(deprecated === undefined ? {} : { deprecated }) })),
        parts: (m.parts ?? []).map(({ name, description }) => ({ name, description })),
        popup: m.slots.some((slot) => /backdrop|positioner/.test(slot.name)),
        keyboard: m.accessibility.filter((text) => KEYS.test(text)),
        access: m.accessibility.filter((text) => !KEYS.test(text)),
        examples: {
          minimal: { id: m.examples.minimal, code: exampleCode(file, m.examples.minimal) },
          realistic: { id: m.examples.realistic, code: exampleCode(file, m.examples.realistic) },
        },
        vary: returnsBare(file, m.examples.minimal, m.title),
      };
    })
    .sort((a, b) => a.order - b.order);

  const patterns = Object.fromEntries(
    rowsAfter(guidelines, "## 3. Content").flatMap(([content = "", pattern = ""]) => {
      const hit = /\*\*(.+?)\*\* §([\d.]+)/.exec(pattern);
      return hit ? [[hit[2]!, { name: hit[1]!, content }]] : [];
    }),
  );
  const registry = join(UI, "registry");
  const blockCode = Object.fromEntries(
    readdirSync(registry)
      .filter((file) => /^block-[\w-]+\.json$/.test(file))
      .map((file) => [file.replace(".json", ""), json<Item>(join(registry, file)).files[0]!.content]),
  );
  return { components, groups: GROUPS.map(([, title]) => title), choices, rules: ruleChapters(guidelines, components), patterns, blockCode };
}
