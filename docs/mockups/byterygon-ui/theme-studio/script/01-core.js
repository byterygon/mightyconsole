<script>
"use strict";
/* The theme under edit: every value, check and fix is the engine's (00-engine.js). */
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const ic = (name, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
const clone = (v) => structuredClone(v);

/* Words. English is the source; Vietnamese is drawn for the start, the basic panel and the table
   sample only (an illustration: whether the Studio has both languages is an open point). */
let LANG = "en";
const t = (en, vars = {}) => ((LANG === "vi" && VI[en]) || en).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");

const LOOKS = {
  default: "Blue on plain grey",
  aurora: "Violet with a soft glow",
  classic: "Teal on cool grey",
  slate: "Quiet grey-blue",
  paper: "Warm cream, larger text",
  midnight: "Dark, deep blue",
  terminal: "Dark, green, code-style text",
  "high-contrast": "Strongest text, thick outlines",
};
const lookName = (id) => t(BY.PRESET_LABELS[id]);

/* ---------- Derived: tokens, checks and the stylesheet of one theme, kept by content ---------- */
const derivedCache = new Map();
let derivedCount = 0;
function derive(doc) {
  const key = JSON.stringify([doc.seeds, doc.overrides]);
  const hit = derivedCache.get(key);
  if (hit) return hit;
  const generated = BY.generateTokens(doc);
  const checked = BY.validate(generated.set);
  const d = { id: `t${++derivedCount}`, set: generated.set, seeds: generated.seeds, diagnostics: [...generated.diagnostics, ...checked.diagnostics], contrast: checked.contrast };
  // The scoped sheet, without the rules that would let the Studio's own light or dark reach in.
  const scope = `[data-t="${d.id}"]`;
  const css = BY.renderTokensCss(generated.set, "Theme Studio", { scope }).replace(/,\n[^{,\n]+ \[data-t="[^"]+"\](?=,|\s*\{)/g, "");
  const style = document.createElement("style");
  style.dataset.for = d.id;
  style.textContent = css;
  document.head.append(style);
  d.style = style;
  derivedCache.set(key, d);
  if (derivedCache.size > 60) {
    for (const [k, old] of derivedCache) {
      if (derivedCache.size <= 40) break;
      if (old === d || document.querySelector(`[data-t="${old.id}"]`)) continue;
      old.style.remove();
      derivedCache.delete(k);
    }
  }
  return d;
}
const tokenHex = (d, path, theme = "light") => {
  const r = BY.resolve(d.set, path, { theme, density: "comfortable" });
  return r.ok ? r.value.hex : "#000000";
};

/* ---------- Edits ---------- */
const FONTS = {
  system: undefined,
  inter: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
  code: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
};
const seedsOf = (doc) => (doc.seeds ??= {});
function setOverride(doc, path, value) {
  doc.overrides ??= {};
  if (value === undefined) delete doc.overrides[path];
  else doc.overrides[path] = value;
}
/** A preset that pins some of its own colours lets go of them, with the engine's own fix. */
function followSeeds(doc) {
  for (let n = 0; n < 4; n += 1) {
    const g = BY.generateTokens(doc);
    const pin = [...g.diagnostics, ...BY.validate(g.set).diagnostics].find((x) => x.rule === BY.PIN_RULE && x.fix);
    if (!pin) return doc;
    doc = BY.applyFix(doc, pin.fix, g.set);
  }
  return doc;
}
const tidyColour = (h, c) => ({ hue: Math.round((((h % 360) + 360) % 360) * 10) / 10, chroma: Number(Math.min(0.32, c).toFixed(3)) });
const Edit = {
  main(doc, hex, exact = false) {
    const p = BY.parseColor(hex);
    if (!p) return doc;
    const next = clone(doc);
    seedsOf(next).colors ??= {};
    const chroma = p.c < 0.004 ? 0 : p.c;
    next.seeds.colors.brand = { ...(exact ? { hue: Number(p.h.toFixed(2)), chroma: Number(chroma.toFixed(4)) } : tidyColour(p.h, chroma)), ...(exact ? { solid: { light: Number(p.l.toFixed(4)), dark: Number(p.l.toFixed(4)) } } : {}) };
    return followSeeds(next);
  },
  tone(doc, id, base) {
    const next = clone(doc);
    seedsOf(next).colors ??= {};
    const hue = derive(doc).seeds.colors.brand.hue;
    const tones = { grey: { hue: 262, chroma: 0, tint: 0 }, cool: { hue: 250, chroma: 0.02, tint: 0.012 }, warm: { hue: 75, chroma: 0.02, tint: 0.014 }, main: { hue, chroma: 0.025, tint: 0.018 } };
    const own = base.seeds?.colors?.neutral;
    if (id === "own") own ? (next.seeds.colors.neutral = clone(own)) : delete next.seeds.colors.neutral;
    else next.seeds.colors.neutral = tones[id];
    return followSeeds(next);
  },
  corners(doc, px) {
    const next = clone(doc);
    seedsOf(next).radius = px;
    for (const k of Object.keys(next.overrides ?? {})) if (k.startsWith("radius.")) delete next.overrides[k];
    return next;
  },
  size(doc, px) { const next = clone(doc); seedsOf(next).fontSize = px; return next; },
  font(doc, id) { const next = clone(doc); setOverride(next, "font.sans", FONTS[id]); return next; },
  spacing(doc, v) { const next = clone(doc); seedsOf(next).density = v; return next; },
  opens(doc, v) { const next = clone(doc); seedsOf(next).colorScheme = v; return next; },
};
const Read = {
  main: (doc) => tokenHex(derive(doc), "color.brand.9"),
  tone(doc, base) {
    const now = JSON.stringify(doc.seeds?.colors?.neutral ?? null);
    if (now === JSON.stringify(base.seeds?.colors?.neutral ?? null)) return "own";
    for (const id of ["grey", "cool", "warm", "main"]) if (now === JSON.stringify(Edit.tone(doc, id, base).seeds.colors.neutral)) return id;
    return "";
  },
  corners: (doc) => derive(doc).seeds.radius,
  size: (doc) => derive(doc).seeds.fontSize,
  font(doc) {
    const f = doc.overrides?.["font.sans"];
    return f === undefined ? "system" : f[0] === "Inter" ? "inter" : f[0] === "JetBrains Mono" ? "code" : "";
  },
  spacing: (doc) => derive(doc).seeds.density,
  opens: (doc) => derive(doc).seeds.colorScheme,
};

/* ---------- The one readable check ---------- */
const PART = [
  [/^color\.(fg\.on-accent|accent\.fg|accent\.compound-fg)$/, "Text on buttons"],
  [/^color\.(border\.focus|ring)/, "Outline of the selected field"],
  [/^color\.(accent\.(compound|bg)|interactive)/, "Mark on the selected item"],
  [/^grid\.selection/, "Outline of the selected cell"],
  [/^color\.fg\.default$/, "Main text"],
  [/^color\.fg\.(muted|subtle)$/, "Secondary text"],
  [/^color\.(fg\.link|accent\.subtle-fg)$/, "Links"],
  [/^color\.status\./, "Status labels"],
  [/^(syntax|editor)\./, "Code"],
  [/^(data|grid)\./, "Values in tables"],
  [/^terminal\./, "Terminal text"],
  [/^chart\./, "Chart lines"],
  [/^color\.border\./, "Outlines"],
];
const partName = (path) => (PART.find(([re]) => re.test(path)) ?? [0, "Other parts"])[1];
/** Where the worst case is, when that is not how the part looks at rest. */
const partState = (m) => (/active/.test(m.bg) ? ", while pressed" : /hover/.test(m.bg) ? ", under the pointer" : /selected/.test(m.bg) ? ", on a selected row" : "");
function hardToRead(d) {
  const groups = new Map();
  for (const m of d.contrast) {
    if (m.pass) continue;
    const name = partName(m.fg);
    const key = `${name}/${m.mode.theme}`;
    const g = groups.get(key);
    if (!g || m.ratio / m.required < g.worst.ratio / g.worst.required) groups.set(key, { name, theme: m.mode.theme, worst: m, text: m.kind === "text" });
  }
  return [...groups.values()].sort((a, b) => Number(b.text) - Number(a.text));
}
function checkLine(groups) {
  if (groups.length === 0) return t("Text is easy to read");
  const n = groups.length;
  if (groups.every((g) => g.text)) return n === 1 ? t("1 text is hard to read") : t("{n} texts are hard to read", { n });
  return n === 1 ? t("1 part is hard to see") : t("{n} parts are hard to see", { n });
}
/** The readable theme: an exact main colour that fails gives way to the closest one that reads, the rest is fixAll. */
function madeReadable(doc) {
  const next = clone(doc);
  const brand = next.seeds?.colors?.brand;
  if (brand?.solid?.dark !== undefined && hardToRead(derive(doc)).some((g) => /^color\.(accent|border\.focus|fg\.on-accent)/.test(g.worst.fg))) delete brand.solid;
  const { theme } = BY.fixAll(next);
  return theme;
}

const slug = (name) =>
  name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "my-theme";
/** What a download or a link carries: the theme file, named after the name's letters and digits. */
const themeFile = (doc, name) => {
  const { seeds, overrides } = doc;
  return { schemaVersion: 1, name: slug(name), ...(seeds ? { seeds } : {}), ...(overrides && Object.keys(overrides).length ? { overrides } : {}) };
};
const BASES = Object.fromEntries(Object.keys(BY.THEMES).map((id) => [id, { seeds: clone(BY.THEMES[id].seeds ?? {}), overrides: clone(BY.THEMES[id].overrides ?? {}) }]));
</script>
