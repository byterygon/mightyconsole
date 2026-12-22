#!/usr/bin/env node
// Writes the generated parts of the Byterygon UI site mockup (TSK-356):
//   node docs/mockups/byterygon-ui/site/generate/generate.mjs [--guidelines <file>]
//
//   script/00-data.js  the 86 components' names, uses and descriptions, and a picture of each: its
//                      smallest example rendered to HTML by the real component; for the components
//                      with a whole page (PAGES) also props, states, texts and code; the groups and
//                      the rules pages, from docs/design/guidelines.md (or the file given)
//   script/01-ui.js    the components that are live (LIVE) with their examples, bundled as one
//                      classic script `UI`
//   ui.css             the Tailwind utilities of packages/ui
//
// These files stay in git, so they hold only what the frames show. --all writes the whole page of
// every component instead, to check that the page can be generated for all of them; do not commit it.
//
// Nothing in these files is typed by hand. A component without a manifest text, an example or a
// group stops the script. Needs `pnpm install`. After running it, rebuild and record the sha256.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const mockup = join(here, "..");
const repo = join(here, "../../../../..");
const ui = join(repo, "packages/ui");
const store = join(repo, "node_modules/.pnpm");
const at = process.argv.indexOf("--guidelines");
const guidelines = readFileSync(at > 0 ? process.argv[at + 1] : join(repo, "docs/design/guidelines.md"), "utf8");
/** Live in the mockup: also the folders named in ui.tsx. */
const LIVE = ["button", "table", "dialog"];
/** Drawn by hand: they need Monaco or xterm, several megabytes each, or draw only in a browser. */
const DRAWN = ["code-input", "code-editor", "sql-editor", "terminal"];
/** The components whose page is a frame. */
const PAGES = [...LIVE, "sql-editor"];
const whole = (name) => process.argv.includes("--all") || PAGES.includes(name);
// The pictures hold dates and times: the same clock, zone and language give the same bytes every run.
if (process.env.TZ !== "UTC" || process.env.LC_ALL !== "en_US.UTF-8")
  process.exit(spawnSync(process.execPath, process.argv.slice(1), { stdio: "inherit", env: { ...process.env, TZ: "UTC", LC_ALL: "en_US.UTF-8" } }).status ?? 1);
const NOW = Date.UTC(2026, 11, 22, 9, 0);
const fail = (why) => { throw new Error(why); };
const uiRequire = createRequire(join(ui, "package.json"));
const load = (path) => import(pathToFileURL(path));
const vite = await load(join(ui, "node_modules/vite/dist/node/index.js"));

/* ---------- The component table of the guidelines: order, use, rules ---------- */
// The table has an order but no headings. A group starts at the item named here, in table order.
const GROUPS = [
  ["Button", "Do something"], ["Input", "Type something in"], ["Select", "Choose something"], ["DatePicker", "Dates, files and forms"],
  ["InfoHint", "Explain something"], ["DropdownMenu", "Menus"], ["Dialog", "Ask, tell, confirm"], ["Skeleton", "Waiting and progress"],
  ["Tabs", "Get around"], ["Resizable", "Arrange a page"], ["Table", "Show facts and lists"], ["JsonViewer", "Show code, logs and charts"], ["Avatar", "People and icons"],
];
// Items the table does not have yet, and the item they follow. An empty list is the goal.
const NOT_IN_TABLE = { Code: "CodeBlock" };
const cells = (line) => line.replace(/\\\|/g, "\u0001").split("|").slice(1, -1).map((c) => c.trim().replaceAll("\u0001", "|"));
const rowsAfter = (heading) => {
  const lines = guidelines.split(heading)[1]?.split("\n") ?? fail(`guidelines: no ${heading}`);
  const start = lines.findIndex((l) => l.startsWith("|"));
  const out = [];
  for (let i = start + 2; lines[i]?.startsWith("|"); i += 1) out.push(cells(lines[i]));
  return out;
};
const names = (cell) => [...cell.matchAll(/`(\w+)`/g)].map((m) => m[1]);
const table = new Map();
let group = "";
for (const [items, use, rules] of rowsAfter("**The table**"))
  for (const item of names(items.replace(/\(.*\)/, ""))) {
    group = GROUPS.find(([first]) => first === item)?.[1] ?? group;
    table.set(item, { use, rules, group, order: table.size, with: names(items.replace(/\(.*\)/, "")).filter((n) => n !== item) });
  }
const choices = rowsAfter("**Choosing among close ones**").map(([need, use, not]) => ({ need, use, not, useNames: names(use), notNames: names(not) }));

/* ---------- The real components ---------- */
const tailwind = (await load(uiRequire.resolve("@tailwindcss/vite"))).default;
const blank = "\0blank";
const bundle = (build, more = {}) => vite.build({
  configFile: false, root: here, logLevel: "error", define: { "process.env.NODE_ENV": '"production"' },
  plugins: [
    tailwind(),
    { name: "heavy", enforce: "pre", resolveId: (id) => (/^(monaco-editor|@xterm)\//.test(id) ? blank : null), load: (id) => (id === blank ? "export default {}" : null) },
    // The bundle lives outside packages/ui, so its bare imports are found from there.
    { name: "from-ui", enforce: "pre", resolveId(id, from) { return from?.startsWith(here) && /^react/.test(id) ? this.resolve(id, join(ui, "package.json"), { skipSelf: true }) : null; } },
  ],
  resolve: { alias: [{ find: "@ui", replacement: join(ui, "src") }, { find: /^@\//, replacement: `${join(ui, "src")}/` }], dedupe: ["react", "react-dom"] },
  build, ...more,
});
const temp = mkdtempSync(join(tmpdir(), "site-pictures-"));
await bundle({ outDir: temp, ssr: join(here, "pictures.tsx"), minify: false, rolldownOptions: { onwarn() {}, output: { entryFileNames: "pictures.mjs", codeSplitting: false } } }, { ssr: { noExternal: true } });
const RealDate = Date;
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [NOW])); } static now() { return NOW; } };
const pictures = await load(join(temp, "pictures.mjs"));

/* ---------- Components ---------- */
const manifests = readdirSync(join(ui, "src/components")).sort().map((name) => JSON.parse(readFileSync(join(ui, "src/components", name, `${name}.manifest.json`), "utf8")));
const titles = new Set(manifests.map((m) => m.title));
/** Sentences, without breaking at "e.g." or inside a name such as Dialog.Popup. */
const sentences = (text) => text.split(/(?<=[.!?)])\s+(?=[A-Z<"])/).map((s) => s.trim()).filter(Boolean);
/** Sentences of a manifest that the guidelines contradict: left out until the manifest is corrected. */
const AGAINST = { StatusBar: ["Toast"] }; // "For messages that need attention": §4.9 says a toast never does that
/** "for X use Y" in a usage text: when to take another component. */
function others(m) {
  const out = [];
  for (const s of sentences(m.usage))
    for (const clause of s.split(/;\s+|,\s+(?=(?:and |or )?for )/)) {
      const hit = /^(?:and |or )?((?:For|When|To)\s+.+?),?\s+use\s+(?:the |an? )?([A-Z]\w+)/i.exec(clause.replace(/^.*?\binstead;?\s+/, ""));
      if (hit && hit[2] !== m.title && (titles.has(hit[2]) || hit[2] === "DataGrid")) out.push({ need: hit[1].replace(/\s*\([^)]*\)/g, "").replace(/^./, (x) => x.toUpperCase()).trim(), use: hit[2] });
    }
  return out;
}
/** The top-level statements of an example file, so that one example can be shown with only what it needs. */
function exampleCode(file, wanted) {
  const text = file.replace(/@\/components\/([\w-]+)\/\1"/g, '@/components/ui/$1"');
  const { program, errors } = vite.parseSync("example.tsx", text);
  if (errors.length) fail(`${wanted}: ${errors[0].message}`);
  // A statement keeps the comment above it.
  const parts = program.body.map((n, i) => {
    const d = n.declaration ?? n, t = text.slice(program.body[i - 1]?.end ?? 0, n.end).trim();
    return { t, imp: n.type === "ImportDeclaration", names: d.declarations ? d.declarations.flatMap((x) => (x.id.name ? [x.id.name] : [...text.slice(x.id.start, x.id.end).matchAll(/\w+/g)].map((m) => m[0]))) : d.id ? [d.id.name] : [] };
  });
  const main = parts.find((p) => p.names.includes(wanted)) ?? fail(`no example ${wanted}`);
  const keep = new Set([main]);
  for (let grew = true; grew; ) {
    grew = false;
    const used = [...keep].map((p) => p.t).join("\n");
    for (const p of parts) if (!p.imp && !keep.has(p) && p.names.some((n) => new RegExp(`\\b${n}\\b`).test(used))) { keep.add(p); grew = true; }
  }
  const body = parts.filter((p) => keep.has(p)).map((p) => p.t).join("\n\n");
  const imports = parts.filter((p) => p.imp).map(({ t }) => {
    const m = /^import (type )?(?:(\w+)(?:, )?)?(?:\{([\s\S]*?)\})? from (".*?");?$/.exec(t);
    if (!m) return t;
    const has = (n) => new RegExp(`\\b${n.replace(/^type /, "").split(" as ").at(-1)}\\b`).test(body);
    const list = (m[3] ?? "").split(",").map((n) => n.trim()).filter((n) => n && has(n)), def = m[2] && has(m[2]) ? m[2] : "";
    if (!list.length && !def) return "";
    return `import ${m[1] ?? ""}${[def, list.length ? `{ ${list.join(", ")} }` : ""].filter(Boolean).join(", ")} from ${m[4]};`;
  }).filter(Boolean);
  return `${imports.join("\n")}\n\n${body}\n`;
}
const KEYS = /\b(Tab|Enter|Space|Escape|Arrow\w*|arrows?|arrow keys?|Home|End|Delete|Backspace|Shift|Alt|Ctrl|keyboard|PageUp|PageDown|focus\w*)\b/;
const components = manifests.map((m) => {
  const row = table.get(m.title) ?? { ...(table.get(NOT_IN_TABLE[m.title]) ?? fail(`${m.title} is not in the component table`)), use: null, rules: null, with: [] };
  const example = readFileSync(join(ui, "src/components", m.name, `${m.name}.example.tsx`), "utf8");
  const item = JSON.parse(readFileSync(join(ui, "registry", `${m.name}.json`), "utf8"));
  const code = (which) => ({ id: m.examples[which], code: exampleCode(example, m.examples[which]) });
  const usage = sentences(m.usage);
  if (!m.description || !usage.length || !m.accessibility.length) fail(`${m.title}: a text is missing`);
  return {
    name: m.name, title: m.title, group: row.group, order: row.order + (table.has(m.title) ? 0 : 0.5), use: row.use, rules: row.rules, description: m.description,
    others: others(m).filter((o) => !AGAINST[m.title]?.includes(o.use)), choices: choices.map((c, i) => (c.useNames.includes(m.title) || c.notNames.includes(m.title) ? i : -1)).filter((i) => i >= 0),
    base: m.base, deps: m.dependencies, items: (item.registryDependencies ?? []).map((d) => d.replace("@byterygon/", "")),
    ...(DRAWN.includes(m.name) ? {} : { picture: pictures.picture(m.name, m.examples.minimal) }),
    // The words of a text that is left out, so that the search still finds the component by them.
    ...(!whole(m.name) && { words: [...new Set(m.usage.toLowerCase().match(/[a-z]{4,}/g))].filter((x) => !m.description.toLowerCase().includes(x)).join(" ") }),
    ...(whole(m.name) && { usage, variants: m.variants, states: m.states.map(({ name, props, description }) => ({ name, props, description })), props: m.props, parts: (m.parts ?? []).map(({ name, description }) => ({ name, description })), popup: m.slots.some((x) => /backdrop|positioner/.test(x.name)),
    keyboard: m.accessibility.filter((a) => KEYS.test(a)), access: m.accessibility.filter((a) => !KEYS.test(a)),
    examples: { minimal: code("minimal"), realistic: code("realistic") } }),
  };
}).sort((a, b) => a.order - b.order);
for (const c of components) if (!c.group) fail(`${c.title} has no group`);

/* ---------- The rules pages ---------- */
const { marked } = await load(join(store, readdirSync(store).find((d) => /^marked@\d/.test(d)), "node_modules/marked/lib/marked.esm.js"));
/** Names of components and § references become links. */
const linked = (html) => html
  .replace(/<code>(\w+)<\/code>/g, (all, n) => { const c = components.find((x) => x.title === n); return c ? `<a class="cl" href="#/components/${c.name}">${n}</a>` : all; })
  .replace(/§(\d+(?:\.\d+)?)/g, (all, n) => `<a href="#/rules/${n}">${all}</a>`)
  .replace(/<table>/g, '<div class="scrollx"><table>').replace(/<\/table>/g, "</table></div>");
const sections = guidelines.split(/^## (?=\d+\. )/m).slice(1).map((text) => {
  const [head, ...rest] = text.split("\n"), [, id, title] = /^(\d+)\. (.*)$/.exec(head);
  const subs = rest.join("\n").split(/^### (?=\d+\.\d+ )/m).map((sub, i) => {
    if (i === 0) return { id, title, md: sub };
    const [h, ...body] = sub.split("\n"), [, sid, st] = /^(\d+\.\d+) (.*)$/.exec(h);
    return { id: sid, title: st, md: body.join("\n") };
  }).filter((s, i) => i === 0 || s.md.trim());
  return { id, title, subs: subs.map(({ md, ...s }) => { return { ...s, html: linked(marked.parse(md)) }; }) };
});

/* ---------- The code of the blocks that are written out ---------- */
const blocks = Object.fromEntries(readdirSync(join(here, "blocks")).map((f) => [f.replace(".tsx", ""), readFileSync(join(here, "blocks", f), "utf8").replace(/@\/components\/([\w-]+)\/\1"/g, '@/components/ui/$1"')]));

// What each pattern is for: the content column of the table in section 3.
const patterns = Object.fromEntries(rowsAfter("## 3. Content").flatMap(([content, pattern]) => { const m = /\*\*(.+?)\*\* §([\d.]+)/.exec(pattern); return m ? [[m[2], { name: m[1], content }]] : []; }));

// The icons are drawn in the pictures and in the bundle.
const iconFile = readFileSync(join(ui, "src/lib/icons.ts"), "utf8");
const ICONS = `${/Fluent UI System Icons [\d.]+/.exec(iconFile)[0]}: ${/Copyright \(c\).*/.exec(iconFile)[0]}`;
const data = { patterns, components, groups: GROUPS.map(([, g]) => g), choices: choices.map(({ need, use, not }) => ({ need, use, not })), rules: sections, blockCode: blocks };
const safe = (js) => js.replaceAll("</script", "<\\/script").replaceAll("<!--", "<\\!--").replaceAll("<script", "<\\script");
writeFileSync(join(mockup, "script/00-data.js"), `<script>\n// Generated by generate/generate.mjs from the manifests, the examples and the guidelines. Do not edit.\n// The icons in the pictures: ${ICONS}, MIT License (its text is in 01-ui.js).\nconst DATA = ${safe(JSON.stringify(data, null, 1).replaceAll("<script", "\\u003cscript").replaceAll("<!--", "\\u003c!--"))};\n</script>\n`);

/* ---------- The live components and the styles ---------- */
globalThis.Date = RealDate;
rmSync(temp, { recursive: true });
const result = await bundle({ write: false, minify: true, cssMinify: true, lib: { entry: join(here, "ui.tsx"), formats: ["iife"], name: "UI" }, rolldownOptions: { onwarn() {}, output: { codeSplitting: false } } });
const files = [result].flat().flatMap((r) => r.output);
const js = files.find((f) => f.type === "chunk"), css = files.find((f) => f.fileName.endsWith(".css"));
// The notice of every package in the bundle, read from its own files.
const packages = new Map();
for (const id of Object.keys(js.modules)) {
  const dir = /^\0?(.*\/node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(id)?.[1];
  if (!dir || packages.has(dir)) continue;
  const { name, version, license } = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  if (license !== "MIT") fail(`${name} is ${license}: its notice needs a place of its own`);
  const file = readdirSync(dir).find((f) => /^licen[cs]e/i.test(f));
  packages.set(dir, `${name} ${version}: ${(file && /^.*copyright (?:\(c\)|©).*$/im.exec(readFileSync(join(dir, file), "utf8"))?.[0].trim()) || fail(`${name}: no copyright line`)}`);
}
packages.set("icons", ICONS);
const MIT = readFileSync(join(ui, "node_modules/react/LICENSE"), "utf8").split(/\n\n/).slice(2).join("\n\n").trim();
writeFileSync(join(mockup, "script/01-ui.js"), `<script>\n/* Generated by generate/generate.mjs: ${LIVE.join(", ")} of packages/ui with the packages below, minified. Do not edit.\n\n${[...packages.values()].sort().join("\n")}\n\nAll under the MIT License:\n\n${MIT}\n*/\n${safe(js.code.trim())}\n</script>\n`);
writeFileSync(join(mockup, "ui.css"), `<style>\n/* Generated by generate/generate.mjs. Do not edit. */\n${String(css.source).trim()}\n</style>\n`);
console.log(`${components.length} components, ${sections.length} rule sections, ui.js ${js.code.length}, ui.css ${css.source.length}`);
