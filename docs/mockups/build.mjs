#!/usr/bin/env node
// Builds the mockups in docs/mockups into single pages (TSK-185).
//
//   node docs/mockups/build.mjs           write docs/mockups/dist/<product>/<id>/index.html
//                                         and docs/mockups/dist/<product>/index.html (all in one)
//   node docs/mockups/build.mjs --check   rebuild in memory and compare with the sha256 in each
//                                         mockup.json and combined.json; exit 1 on a mismatch
//
// A mockup is a folder with a mockup.json whose `parts` are concatenated in order. A part holds
// whole lines of the original page, so an untouched mockup rebuilds byte for byte. `fonts` says how
// the page gets Inter and JetBrains Mono, both taken from packages/design-tokens/fonts:
//   "inline"  @@FONT:<name>@@ in a part becomes the font's base64 (the page carries its fonts)
//   "files"   the fonts are copied next to the page as fonts/<file>
//   "none"    the page relies on installed fonts
// Changing a mockup changes its hash: update `sha256` in its mockup.json in the same commit.

import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const dist = join(here, "dist");
const check = process.argv.includes("--check");

const FONTS = {
  inter: "packages/design-tokens/fonts/inter/InterVariable.woff2",
  "jetbrains-mono-regular": "packages/design-tokens/fonts/jetbrains-mono/JetBrainsMono-Regular.woff2",
};
const fontPath = (name) => join(repo, FONTS[name]);
const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");

function buildMockup(dir) {
  const manifest = JSON.parse(readFileSync(join(dir, "mockup.json"), "utf8"));
  let page = manifest.parts.map((p) => readFileSync(join(dir, p), "utf8")).join("");
  page = page.replace(/@@FONT:([a-z-]+)@@/g, (_, name) => {
    if (!FONTS[name]) throw new Error(`${manifest.id}: unknown font ${name}`);
    return readFileSync(fontPath(name)).toString("base64");
  });
  return { manifest, page };
}

function copyFonts(to) {
  mkdirSync(join(to, "fonts"), { recursive: true });
  for (const rel of Object.values(FONTS)) copyFileSync(join(repo, rel), join(to, "fonts", rel.split("/").pop()));
}

function verify(label, page, expected) {
  const got = sha256(page);
  if (got === expected) return true;
  console.error(`${label}: sha256 ${got} differs from the recorded ${expected}`);
  return false;
}

// Python's html.escape(s, quote=True), which made the first all-in-one page (artifact v21).
const escapeAttr = (s) =>
  s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#x27;");

function replaceOnce(text, old, replacement, where) {
  const n = text.split(old).length - 1;
  if (n !== 1) throw new Error(`${where}: expected one ${JSON.stringify(old.slice(0, 60))}, found ${n}`);
  return text.replace(old, () => replacement);
}

const reporter = (key) => `<script>(() => {
  const post = () => parent.postMessage({ mcEmbed: "${key}", h: Math.ceil(Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0)) }, "*");
  new ResizeObserver(post).observe(document.documentElement);
  if (document.body) new ResizeObserver(post).observe(document.body);
  addEventListener("load", post);
  post();
})();</script>`;

// The host page with each embed in its own srcdoc iframe, as sections after the host's own.
function buildCombined(productDir, pages) {
  const cfg = JSON.parse(readFileSync(join(productDir, "combined.json"), "utf8"));
  const where = `${cfg.host} (combined)`;
  let page = pages.get(cfg.host);
  const sections = cfg.embeds.map(({ id, app, label, eyebrow, heading, lead }) => {
    const doc = replaceOnce(pages.get(id), "</body></html>", `${reporter(app)}\n</body></html>`, id);
    return `
  <section class="part embed-part" id="mockup-${app}" data-app="${app}" aria-labelledby="h-${app}-embed">
    <div class="part-head">
      <p class="eyebrow">${eyebrow}</p>
      <h2 class="s" id="h-${app}-embed">${heading}</h2>
      <p class="lead">${lead}</p>
    </div>
    <iframe class="embed" data-embed="${app}" title="${escapeAttr(label)} mockup" loading="eager" scrolling="no" srcdoc="${escapeAttr(doc)}"></iframe>
  </section>`;
  });
  const apps = cfg.embeds.map((e) => [e.app, e.label]);
  for (const [old, replacement] of [
    ["    </ol>\n  </section>\n</div>\n\n<script>", `    </ol>\n  </section>\n${sections.join("")}\n</div>\n\n<script>`],
    [
      'data-v="routes">Routes</button></div></div>',
      `data-v="routes">Routes</button>${apps.map(([k, l]) => `<button type="button" data-v="${k}">${l}</button>`).join("")}</div></div>`,
    ],
    [
      '["docker", "Docker"], ["routes", "Routes"]];',
      `["docker", "Docker"], ["routes", "Routes"]${apps.map(([k, l]) => `, ["${k}", "${l}"]`).join("")}];\n  const EMBED = new Set([${apps.map(([k]) => `"${k}"`).join(", ")}]);`,
    ],
    [
      '        const n = SCREENS.filter((s) => appOf(s.id) === a).length;\n        return `<button type="button" class="toc-app" data-app="${a}">${label} <span class="n">${n}</span></button>`;',
      '        if (EMBED.has(a)) return `<button type="button" class="toc-app" data-app="${a}">${label} <span class="n">mockup</span></button>`;\n        const n = SCREENS.filter((s) => appOf(s.id) === a).length;\n        return `<button type="button" class="toc-app" data-app="${a}">${label} <span class="n">${n}</span></button>`;',
    ],
    [
      "    } else {\n      const list = SCREENS.filter((s) => appOf(s.id) === state.app);",
      '    } else if (EMBED.has(state.app)) {\n      toc.innerHTML = `<span class="toc-l">${APPS.find(([a]) => a === state.app)[1]} · its own mockup, with its own controls</span>`;\n    } else {\n      const list = SCREENS.filter((s) => appOf(s.id) === state.app);',
    ],
    [
      '    document.querySelectorAll("section.part[data-app]").forEach((sec) => (sec.hidden = state.app !== "all" && !sec.dataset.app.split(" ").includes(state.app)));',
      '    document.querySelectorAll("section.part[data-app]").forEach((sec) => (sec.hidden = state.app !== "all" && !sec.dataset.app.split(" ").includes(state.app)));\n    const qs = document.getElementById("questions");\n    if (qs) qs.hidden = EMBED.has(state.app);',
    ],
    ["  const appOf = (id) =>", '  if (state.app !== "all" && !APPS.some(([a]) => a === state.app)) state.app = "all";\n  const appOf = (id) =>'],
    [
      '  if (solo) document.body.classList.add("solo");',
      '  addEventListener("message", (e) => {\n    const d = e.data;\n    if (!d || typeof d.mcEmbed !== "string" || typeof d.h !== "number") return;\n    const f = document.querySelector(`iframe.embed[data-embed="${CSS.escape(d.mcEmbed)}"]`);\n    if (f && e.source === f.contentWindow) f.style.height = Math.max(200, d.h) + "px";\n  });\n  if (solo) document.body.classList.add("solo");',
    ],
    [
      "</style>\n\n<svg",
      ".embed-part .embed { display: block; width: 100%; height: 900px; border: 1px solid var(--by-color-border-default); border-radius: var(--by-radius-lg); background: var(--by-color-bg-canvas); }\nbody.solo .embed-part { display: none; }\n</style>\n\n<svg",
    ],
    [cfg.title.from, cfg.title.to],
    [cfg.eyebrow.from, cfg.eyebrow.to],
  ])
    page = replaceOnce(page, old, replacement, where);
  return { cfg, page };
}

let ok = true;
for (const product of readdirSync(here, { withFileTypes: true })) {
  if (!product.isDirectory() || product.name === "dist") continue;
  const productDir = join(here, product.name);
  const pages = new Map();
  for (const entry of readdirSync(productDir, { withFileTypes: true })) {
    const dir = join(productDir, entry.name);
    if (!entry.isDirectory() || !existsSync(join(dir, "mockup.json"))) continue;
    const { manifest, page } = buildMockup(dir);
    pages.set(manifest.id, page);
    ok = verify(`${product.name}/${manifest.id}`, page, manifest.sha256) && ok;
    if (check) continue;
    const out = join(dist, product.name, manifest.id);
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, "index.html"), page);
    if (manifest.fonts === "files") copyFonts(out);
    console.log(`wrote ${join("docs/mockups/dist", product.name, manifest.id, "index.html")}`);
  }
  if (existsSync(join(productDir, "combined.json"))) {
    const { cfg, page } = buildCombined(productDir, pages);
    ok = verify(`${product.name} (combined)`, page, cfg.sha256) && ok;
    if (!check) {
      const out = join(dist, product.name);
      writeFileSync(join(out, "index.html"), page);
      copyFonts(out);
      console.log(`wrote ${join("docs/mockups/dist", product.name, "index.html")}`);
    }
  }
}
if (!ok) process.exit(1);
if (check) console.log("mockups: every page rebuilds to its recorded sha256");
