<script>
"use strict";
/* The pages. Everything about a component comes from DATA (its manifest, example and the guidelines). */
const pageBox = (inner, { side = "", wide = false, toc = "" } = {}) => `${side}<div class="s-scroll" data-scroll tabindex="-1" style="outline:none"><div class="s-cols"><div class="s-page ${wide ? "s-wide" : ""}">${inner}</div>${toc}</div></div>`;
/** `code` and **bold** of a one-line text; a component's name becomes a link. */
const md = (s, link = true) => esc(s ?? "").replace(/`([^`]+)`/g, (_, c) => (link && BY_TITLE.has(c) ? `<a href="#/components/${BY_TITLE.get(c).name}">${c}</a>` : `<code>${c}</code>`)).replace(/\*\*(.+?)\*\*/g, "$1").replace(/§(\d+(?:\.\d+)?)/g, (all, n) => (link ? `<a href="#/rules/${n}">${all}</a>` : all));
const compLink = (title) => (BY_TITLE.has(title) ? `<a href="#/components/${BY_TITLE.get(title).name}">${title}</a>` : `<span>${title}</span>`);
const chip = (href, label) => `<a class="s-chip" href="${href}">${esc(label)}</a>`;
const mockNote = (text) => `<span class="prop s-note">Mockup note: ${text}</span>`;
const blockShot = (id) => `<div class="s-shot" aria-hidden="true">${block(id, 960, 640, 1, false)}</div>`;
const sec = (id, title, body) => `<section class="s-sec" id="s-${id}"><h2 class="s-h2">${title}</h2>${body}</section>`;

/** Code with colours, a name and Copy. Long code starts cut. */
function codeBox(name, code, cut = 12) {
  const text = code.trimEnd(), n = text.split("\n").length, long = n > cut + 2;
  const html = esc(text).replace(/(\/\*[\s\S]*?\*\/|(?:^|(?<=\s))\/\/[^\n]*)|(&quot;[^\n]*?&quot;|`[^`]*`)|\b(import|from|export|function|return|const|let|type|interface|if|else|new|as|typeof|extends)\b/g, (all, c, s, k) => (c ? `<span class="c">${c}</span>` : s ? `<span class="s">${s}</span>` : `<span class="k">${k}</span>`));
  return `<div class="s-code ${long ? "s-cut" : ""}" data-copybox><header><span class="mono ell grow">${esc(name)}</span><button class="btn sub sm" data-do="copy" data-k="copy-${esc(name)}">${ic("copy")}${w("Copy")}</button></header><pre tabindex="0" aria-label="${esc(name)}"><code>${html}</code></pre>${long ? `<button class="s-more cap" data-do="more" data-k="more-${esc(name)}">${w("Show all {n} lines", { n })}</button>` : ""}</div>`;
}

/* ---------- Home ---------- */
function homePage() {
  const fake = `<div class="s-mix stage2" ${stage()}><span class="row"><button class="btn pri">Save</button><button class="btn sec">Cancel</button></span><span class="row"><i class="sw on"></i>Sound on failure</span><span class="inp">${ic("search")}<span class="ph">Search services</span></span><span class="row"><span class="bdg ok">Running</span><span class="bdg warn">Degraded</span><span class="bdg bad">Failed</span></span></div>`;
  const looks = `<div class="s-looks">${["default", "paper", "midnight", "terminal"].map((id) => `<div class="stage2" data-t="${derive(BASES[id]).id}" data-theme="${Read.opens(BASES[id])}" data-density="comfortable"><span class="strong ell">${BY.PRESET_LABELS[id]}</span><span class="btn pri sm">Save</span><span class="cap mut">12 min ago</span></div>`).join("")}</div>`;
  const rule = DRAWN[0];
  const card = (id, title, line, shot) => `<a class="s-card" href="#/${id}"><div class="s-shot" aria-hidden="true" inert>${shot}</div><div class="s-meta"><span class="s-h2">${w(title)}</span><span class="s-mute">${line}</span></div></a>`;
  return pageBox(`<div class="col" style="gap:6px"><h1 class="s-h1">${w("Everything to build a Byterygon screen, in one place")}</h1><span class="s-mute">${w("Works without internet")}</span></div>
    <div class="s-home">
      ${card("components", "Components", w("{n} parts, grouped by what they are for", { n: DATA.components.length }), fake)}
      ${card("themes", "Themes", w("Change the look and see it on whole screens"), looks)}
      ${card("blocks", "Blocks", w("{n} whole screens to look at and copy", { n: BLOCKS.length }), block("table", 960, 640, 1, false))}
      ${card("rules", "Rules", w("Which layout and which part, with right and wrong drawn"), `<div class="s-rw" style="position:absolute;inset:0;gap:0;pointer-events:none">${side(rule, true)}${side(rule, false)}</div>`)}
    </div>`, { wide: true });
}

/* ---------- The list ---------- */
const oneLine = (c) => (site.lines === "manifest" || !c.use ? esc(c.description) : md(c.use, false).replace(/<\/?code>/g, ""));
const HEAVY_SHOT = (c) => (c.name === "code-input"
  ? `<div class="stage2" ${stage()} style="position:absolute;inset:0;display:grid;place-items:center"><span class="inp mono" style="width:min(260px,100% - 24px)">length(name) &gt; 47</span></div>`
  : c.name === "terminal"
  ? `<div class="smp stage2 s-drawn" ${stage()} style="position:absolute;inset:0"><div class="term" style="flex:1"><span class="t-g">worker@orders</span>:<span class="t-b">/app</span>$ ./start.sh --check\n<span class="t-g">ok</span>    queue    <span class="t-c">4,012 waiting</span>\n<span class="t-y">slow</span>  storage  1,204 ms\n<span class="t-g">worker@orders</span>:<span class="t-b">/app</span>$ <i class="cur"></i></div></div>`
  : `<div class="smp stage2 s-drawn" ${stage()} style="position:absolute;inset:0"><div class="code" style="flex:1;padding:12px 0">${c.name === "sql-editor" ? sqlLines(sqlOf(c, "minimal")) : ["{", '  <span class="f">"name"</span>: <span class="s">"orders"</span>,', '  <span class="f">"replicas"</span>: <span class="n">4</span>', "}"].map((l, i) => `<div><span class="ln">${i + 1}</span>${l}</div>`).join("")}</div></div>`);
/** The text of an example's query, taken from its code, so that the drawing and the code agree. */
const sqlOf = (c, which) => { const { code } = c.examples[which]; return (which === "minimal" ? JSON.parse(/defaultValue=\{("(?:[^"\\]|\\.)*")\}/.exec(code)[1]) : /const QUERY = `([\s\S]*?)`/.exec(code)[1]).trimEnd(); };
const sqlLines = (sql) => sql.split("\n").map((l, i) => `<div><span class="ln">${i + 1}</span>${esc(l).replace(/^(--.*)$|(&#39;[^&]*&#39;|'[^']*')|(\$1)|\b(select|from|where|group by|order by|desc|and|as|interval)\b|\b(count|sum|now|date_trunc)(?=\()/g, (all, com, str, bad, key, fn) => (com ? `<span class="c">${com}</span>` : str ? `<span class="s">${str}</span>` : bad ? `<span class="s-wavy">${bad}</span>` : key ? `<span class="k">${key}</span>` : `<span class="f">${fn}</span>`)) || " "}</div>`).join("");
const sqlExample = (c) => `<div class="smp stage2 s-drawn-sql" ${stage()} role="img" aria-label="A drawing of the SQL editor with the query of the code below"><div class="code">${sqlLines(sqlOf(c, site.example))}</div>${site.example === "realistic" ? `<span class="cap mut">Press Ctrl+Enter in the editor to run the statement under the cursor.</span><div class="code"><div style="padding-inline-start:12px"><span class="k">select</span> <span class="n">1</span>;</div></div>` : ""}</div>`;
/* Drawn wider and scaled down, so that no label is cut. */
const PIC_WIDTH = { stepper: 460, timeline: 460, tabs: 400, sidebar: 420, breadcrumb: 300, pagination: 300 };
const thumb = (c) => `<div class="s-shot stage2" ${stage()} aria-hidden="true" inert>${HEAVY[c.name] ? HEAVY_SHOT(c) : `<div class="live" data-pic="${PIC_WIDTH[c.name] ?? ""}">${c.picture}</div>`}</div>`;
function listed() {
  // By name, use and group; the header's search also reads the rest of a page.
  const hits = site.query.trim() ? new Set(find(site.query, INDEX().filter((e) => e.kind === "Components").map((e) => ({ ...e, m: wordsOf(BY_TITLE.get(e.title).group) }))).map((e) => e.title)) : null;
  return DATA.components.filter((c) => (!site.group || c.group === site.group) && (!hits || hits.has(c.title)));
}
function listBody() {
  const list = listed();
  if (!list.length) return `<div class="s-none">${ic("search")}<span class="strong">No components match ${esc(site.query)}</span><button class="btn sec" data-do="clearlist" data-k="clearlist">Clear filters</button></div>`;
  return DATA.groups.filter((g) => list.some((c) => c.group === g)).map((g) => `<section class="s-sec"><h2 class="s-h3">${w(g)}</h2><div class="s-cards">${list.filter((c) => c.group === g).map((c) => `<a class="s-card" href="#/components/${c.name}" data-k="c-${c.name}">${thumb(c)}<div class="s-meta"><span class="strong">${c.title}</span><span class="cap s-mute s-two" title="${plainMd(site.lines === "manifest" ? c.description : c.use ?? c.description)}">${oneLine(c)}</span></div></a>`).join("")}</div></section>`).join("");
}
function listPage() {
  const all = DATA.components;
  const aside = `<nav class="s-side" aria-label="Groups" data-group><section>${[["", "All"], ...DATA.groups.map((g) => [g, g])].map(([v, l]) => `<button type="button" data-do="group" data-v="${v}" data-k="g-${v}" aria-pressed="${site.group === v}"><span>${w(l)}</span><span class="s-n">${v ? all.filter((c) => c.group === v).length : all.length}</span></button>`).join("")}</section></nav>`;
  return pageBox(`<div class="row" style="gap:16px"><h1 class="s-h1">${w("Components")}</h1><span class="inp sp" style="width:280px">${ic("search")}<input data-q data-k="q" type="search" aria-label="Search components" placeholder="Search components" value="${esc(site.query)}"></span><span class="s-mute num" data-n role="status" style="min-width:64px;text-align:end">${listed().length} of ${all.length}</span></div><div data-list style="display:flex;flex-direction:column;gap:28px">${listBody()}</div>`, { side: aside, wide: true });
}
function relist() {
  site.main.querySelector("[data-list]").innerHTML = listBody();
  site.main.querySelector("[data-n]").textContent = `${listed().length} of ${DATA.components.length}`;
  for (const b of site.main.querySelectorAll("[data-group] button")) b.setAttribute("aria-pressed", String(b.dataset.v === site.group));
  const q = site.main.querySelector("[data-q]"); if (q.value !== site.query) q.value = site.query;
  UI.sweep(); live(site.main);
}

/* ---------- One component ---------- */
/** The 82 components whose page is not a frame: enough to follow a link to them. */
const shortPage = (c, rows) => [
  ["example", "Example", `<div class="s-ex">${HEAVY[c.name] ? `<div class="stage2" ${stage()} aria-hidden="true" inert style="height:200px;position:relative;overflow:hidden">${HEAVY_SHOT(c)}</div>` : `<div class="live stage2 s-pic" ${stage()} aria-hidden="true" inert>${c.picture}</div>`}</div>${mockNote(`a short page. The example is a picture of the real component. ${WHOLE.map((x) => `<a href="#/components/${x.name}">${x.title}</a>`).join(", ")} have the whole page: live example, code, variants, states, properties and keyboard. In the built site all ${DATA.components.length} do.`)}`],
  ...(c.rules || rows.length ? [["when", "When to use it", whenBody(c, rows)]] : []),
];
const technical = (c) => ["dev", "Notes for developers", `<h3 class="s-h3">What it is made of</h3><p class="s-read s-mute" style="margin:0">${esc(c.description)}</p>`];
const installSection = (c) => { const { name } = c; return ["install", "Install", `${codeBox("Terminal", `shadcn add @byterygon/${name}`)}<span class="s-mute">${c.items.length ? `Brings ${c.items.map((i) => (COMP.has(i) ? compLink(COMP.get(i).title) : `<span class="s-code1">${i}</span>`)).join(", ")}. ` : ""}${c.deps.length ? `Needs ${c.deps.map((d) => `<span class="s-code1">${esc(d)}</span>`).join(", ")} from npm or a mirror.` : "Needs no other package."}</span>
      <details class="s-det"><summary>${ic("chevron-right")}${w("The first time in a project")}</summary><div>${codeBox("components.json", '"registries": { "@byterygon": "<registry folder or address>/{name}.json" }')}${codeBox("Terminal, theme", `shadcn add <registry folder>/theme-${site.theme.key in BY.PRESET_LABELS ? site.theme.key : "default"}.json`)}<span class="s-mute">Both read the registry from a folder or a server of your own. Nothing is fetched from the internet.</span></div></details>`]; };
const usedCards = (used) => (used.length ? `<h3 class="s-h3">${w("Blocks that use it")}</h3><div class="s-cards">${used.map((b) => `<a class="s-card" href="#/blocks/${b.id}">${blockShot(b.id)}<div class="s-meta"><span class="strong">${b.title}</span></div></a>`).join("")}</div>` : "");
const WHOLE = DATA.components.filter((c) => c.props);
const whenBody = (c, rows) => `<ul class="s-list s-inline">${(c.rules ? c.rules.split(/(?<=[.)])\s+(?=[A-Z"“])/) : []).map((r) => { const only = /^§([\d.]+?)\.?$/.exec(r.trim()); return `<li>${only ? `Follow the rules for <a href="#/rules/${only[1]}">${esc(patternName(only[1]))} (${only[1]})</a>` : md(r)}</li>`; }).join("")}${c.usage ? `<li>${esc(c.usage[0])}</li>` : ""}</ul>${rows.length ? `<h3 class="s-h3" style="margin-top:4px">${w("Use something else")}</h3><div class="s-swap">${rows.map(([n, u]) => `<div>${n}</div><div>${u}</div>`).join("")}</div>` : ""}`;
const nearChips = (near) => (near.length ? `<h3 class="s-h3">${w("Components")}</h3><div class="s-chips">${near.map((t) => chip(`#/components/${BY_TITLE.get(t).name}`, t)).join("")}</div>` : "");
function exampleBox(c) {
  const e = c.examples[site.example];
  const body = HEAVY[c.name] ? sqlExample(c) : `<div class="live stage2" ${stage()} data-live="${c.name}" data-example="${site.example}" data-main="1"></div>`;
  return `<div class="s-exbox"><div class="s-ex"><div class="s-bar">${seg("example", site.example, [["realistic", "In use"], ["minimal", "Smallest"]], "Example")}<span class="sp"></span>${seg("mode", site.mode, [["light", "Light"], ["dark", "Dark"]], "Example in light or dark")}${seg("density", site.density, [["comfortable", "Comfortable"], ["compact", "Compact"]], "Spacing of the example")}</div>${body}${codeBox(`${c.name}.example.tsx`, e.code)}</div>${HEAVY[c.name] ? mockNote(`a drawing. The real editor needs ${HEAVY[c.name]}, which is several megabytes, so it is left out here. The built site has it, as the Theme Studio does today.`) : ""}</div>`;
}
const STATE_WORDS = { hover: ["Pointer over it", "Point at it"], active: ["Pressed", "Press and hold it"], "focus-visible": ["Keyboard focus", "Press Tab until it is reached"], disabled: ["Disabled"], loading: ["Loading"], open: ["Open", "Open it in the example"], closing: ["Closing"], invalid: ["Invalid"], selected: ["Selected"], checked: ["Checked"], empty: ["Empty"], highlighted: ["Highlighted"] };
const sentence = (s) => s.replace(/^./, (x) => x.toUpperCase()).replace(/-/g, " ");
function componentPage(name) {
  const c = COMP.get(name);
  if (!c) return missing(`/components/${name}`);
  const aside = `<nav class="s-side" aria-label="${w("Components")}">${DATA.groups.map((g) => `<section><h2>${w(g)}</h2>${DATA.components.filter((x) => x.group === g).map((x) => `<a href="#/components/${x.name}" ${x === c ? 'aria-current="page"' : ""}>${x.title}</a>`).join("")}</section>`).join("")}</nav>`;
  // The guidelines first, each row with its own words; the manifest only adds what they do not say.
  const rows = [], named = new Set([c.title]);
  for (const x of c.choices.map((i) => DATA.choices[i])) if (x.not.includes(`\`${c.title}\``)) { rows.push([md(x.need, false), md(x.use)]); for (const [, use] of x.use.matchAll(/`(\w+)`/g)) named.add(use); }
  for (const o of c.others) if (!named.has(o.use)) { rows.push([esc(o.need), compLink(o.use)]); named.add(o.use); }
  const used = BLOCKS.filter((b) => b.uses.includes(name)), drawn = DRAWN.filter((d) => d.comps.includes(name));
  const near = [...new Set([...[...named].slice(1), ...c.items.filter((i) => COMP.has(i)).map((i) => COMP.get(i).title), ...DATA.components.filter((x) => x.items.includes(name)).map((x) => x.title)])].filter((x) => BY_TITLE.has(x));
  if (c.props) return componentFrame(c, aside, wholePage(c, rows, used, drawn, near));
  const related = `${usedCards(used)}${nearChips(near)}`;
  return componentFrame(c, aside, [...shortPage(c, rows), ...(drawn.length ? [["rules", "Right and wrong", drawn.map(drawnRule).join("")]] : []), installSection(c), ...(related ? [["related", "Related", related]] : []), technical(c)]);
}
function wholePage(c, rows, used, drawn, near) {
  const { name } = c, vary = !HEAVY[name] && UI.canVary(c.name, c.title, c.examples.minimal.id);
  // "(320, 448, 576, 768 px)" in a property's text: one width for each of its values.
  const size = (p, values, v) => { const px = /\(([\d, ]+) px\)/.exec(c.props.find((x) => x.name === p)?.description ?? "")?.[1].split(", "); return px?.length === values.length ? `, ${px[values.indexOf(v)]} px wide` : ""; };
  const spec = (props) => `<div class="live stage2" ${stage()} data-live="${c.name}" data-example="minimal" data-props="${esc(JSON.stringify(props))}"></div>`;
  const props = c.props.filter((p) => !p.deprecated), old = c.props.filter((p) => p.deprecated);
  const propRow = (p) => `<div><span class="mono strong">${esc(p.name)}</span>${p.default !== undefined ? `<div class="cap s-mute">Default ${esc(String(p.default))}</div>` : ""}</div><div>${esc(p.description)}<div class="s-type">${esc(p.type)}</div></div>`;
  return [
    ["example", "Example", exampleBox(c)],
    ["when", "When to use it", whenBody(c, rows)],
    ...(drawn.length ? [["rules", "Right and wrong", drawn.map(drawnRule).join("")]] : []),
    ...(Object.keys(c.variants).length ? [["variants", "Variants", Object.entries(c.variants).map(([p, values]) => `<h3 class="s-h3 mono">${p}</h3>${vary ? `<div class="s-spec stage2" ${stage()}>${values.map((v) => `<figure>${spec({ [p]: v })}<figcaption>${esc(v)}${size(p, values, v)}</figcaption></figure>`).join("")}</div>${c.popup ? `<span class="cap s-mute">Open each one to see the difference</span>` : ""}` : `<div class="s-chips">${values.map((v) => `<span class="s-chip mono cap">${esc(v)}</span>`).join("")}</div>`}`).join("")]] : []),
    ["states", "States", `<div class="s-rows">${c.states.map((s) => { const [label, hint] = STATE_WORDS[s.name] ?? [sentence(s.name)], opens = Object.keys(s.props ?? {}).some((k) => /open/i.test(k)); const show = vary && !opens && (s.props || ["hover", "active", "focus-visible"].includes(s.name)); return `<div><span class="strong">${label}</span>${hint && !s.props ? `<div class="cap s-mute">${hint}</div>` : ""}</div><div>${esc(s.description)}${show ? spec(s.props ?? {}) : ""}</div>`; }).join("")}</div>`],
    ["props", "Properties", `<div class="s-rows">${props.map(propRow).join("")}</div>${old.length ? `<details class="s-det"><summary>${ic("chevron-right")}${old.length} old ${old.length === 1 ? "name" : "names"}, kept for one release</summary><div><div class="s-rows">${old.map(propRow).join("")}</div></div></details>` : ""}`],
    ...(c.parts.length ? [["parts", "Parts", `<div class="s-rows">${c.parts.map((p) => `<div class="mono">${p.name}</div><div>${esc(p.description)}</div>`).join("")}</div>`]] : []),
    ["access", "Keyboard and accessibility", `${c.keyboard.length ? `<ul class="s-list">${c.keyboard.map((a) => `<li>${esc(a)}</li>`).join("")}</ul>` : ""}${c.access.length ? `<details class="s-det" ${c.keyboard.length ? "" : "open"}><summary>${ic("chevron-right")}For screen readers and contrast</summary><div><ul class="s-list">${c.access.map((a) => `<li>${esc(a)}</li>`).join("")}</ul></div></details>` : ""}`],
    installSection(c),
    ["related", "Related", `${usedCards(used)}${nearChips(near)}`],
    ["dev", "Notes for developers", `<details class="s-det"><summary>${ic("chevron-right")}The whole text of the manifest</summary><div><p class="s-read" style="margin:0">${esc(c.description)}</p>${c.usage.map((u) => `<p class="s-read" style="margin:0">${esc(u)}</p>`).join("")}${c.base ? `<span class="s-mute">Built on <span class="s-code1">${esc(c.base)}</span></span>` : ""}</div></details>`],
  ].filter(([, , body]) => body);
}
function componentFrame(c, aside, sections) {
  const { name } = c;
  return pageBox(`<div class="row" style="gap:16px;align-items:flex-start"><div class="col grow" style="gap:4px"><h1 class="s-h1">${c.title}</h1><span class="s-mute s-inline" style="font-size:var(--by-text-body-2-size)">${c.use ? md(c.use) : esc(c.description)}</span></div><span data-copybox><button class="btn pri" data-do="copy" data-k="copyinstall">${ic("copy")}${w("Copy install command")}</button><pre class="sr-only" tabindex="-1">shadcn add @byterygon/${name}</pre></span></div>
    ${sections.map(([id, title, body]) => sec(id, w(title), body)).join("")}`, { side: aside, toc: `<nav class="s-toc" aria-label="${w("On this page")}"><span class="strong">${w("On this page")}</span>${sections.map(([id, title]) => `<a href="#/components/${name}/${id}">${w(title)}</a>`).join("")}</nav>` });
}

/* ---------- Blocks ---------- */
const patternName = (id) => DATA.patterns[id]?.name ?? RULE.get(id).title;
function blocksPage() {
  return pageBox(`<h1 class="s-h1">${w("Blocks")}</h1><div class="s-cards s-blocks">${BLOCKS.map((b) => `<a class="s-card" href="#/blocks/${b.id}">${blockShot(b.id)}<div class="s-meta"><span class="strong">${b.title}</span><span class="cap s-mute s-two" title="${plainMd(b.about)}">${plainMd(b.about)}</span></div></a>`).join("")}</div>`, { wide: true });
}
/** A block at real size: as wide as the page has room for, or at a width chosen, never scaled. */
const viewBox = (b) => {
  const room = Math.min(1560, site.main.clientWidth - 12) - 66, wide = site.block.w || room, h = Math.max(420, Math.min(720, innerHeight - 240));
  return `<div class="s-view" data-view tabindex="0" role="region" aria-label="${esc(b.title)}, ${wide} pixels wide" style="height:${h + 2}px">${block(b.id, wide, h - (room < wide ? 12 : 0))}</div>`;
};
function blockPage(id, full) {
  const b = BLOCK.get(id);
  if (!b) return missing(`/blocks/${id}`);
  if (full === "full") return `<div class="s-full">${block(id, 1000, 600)}<div class="s-bar2"><a class="btn sec sm" href="#/blocks/${id}" data-k="unfull">${ic("chevron-left")}Back to the block</a><h1 class="cap strong ell" style="margin:0">${b.title}</h1><span class="sp"></span>${seg("content", site.block.long ? "long" : "typical", [["typical", "Typical"], ["long", "Long names"]], "Content")}${seg("mode", site.mode, [["light", "Light"], ["dark", "Dark"]], "Block in light or dark")}</div></div>`;
  const code = DATA.blockCode[id];
  return pageBox(`<div class="row" style="gap:16px;align-items:flex-start"><div class="col grow" style="gap:4px"><a class="cap" href="#/blocks">All blocks</a><h1 class="s-h1">${b.title}</h1><span class="s-mute">${plainMd(b.about)}</span>${mockNote("no block can be installed yet, so the command does not work before TSK-358.")}</div><a class="btn sec" href="#/blocks/${id}/full" data-k="full">${ic("open")}Fill the window</a><span data-copybox><button class="btn pri" data-do="copy" data-k="copyinstall" data-toast-text="Copied. The command does not work yet">${ic("copy")}${w("Copy install command")}</button><pre class="sr-only" tabindex="-1">shadcn add @byterygon/block-${id}</pre></span></div>
    <div class="s-sec"><div class="row" style="flex-wrap:wrap;gap:8px 12px"><span class="cap s-mute">Width</span>${seg("width", site.block.w, [[0, "Window"], [1280, "1280"], [1024, "1024"], [768, "768"]], "Width in pixels")}${seg("content", site.block.long ? "long" : "typical", [["typical", "Typical"], ["long", "Long names"]], "Content")}<span class="sp"></span>${seg("mode", site.mode, [["light", "Light"], ["dark", "Dark"]], "Block in light or dark")}${seg("density", site.density, [["comfortable", "Comfortable"], ["compact", "Compact"]], "Spacing of the block")}</div>${viewBox(b)}</div>
    ${sec("pattern", "Rule it follows", `<div class="s-chips">${b.rules.map((r) => chip(`#/rules/${r}`, `${r} ${patternName(r)}`)).join("")}</div>`)}
    ${sec("uses", "Components in it", `<div class="s-chips">${b.uses.map((u) => chip(`#/components/${u}`, COMP.get(u).title)).join("")}</div>`)}
    ${sec("install", "Install", `${codeBox("Terminal", `shadcn add @byterygon/block-${id}`)}${mockNote("a proposal. No block can be installed until TSK-358.")}`)}
    ${sec("code", "Code", code ? `${codeBox(`${id}.tsx`, code, 20)}${mockNote(id === "table" ? "written for this mockup from the real components. It is the page inside the frame: Sidebar, Tabs and StatusBar around it are not in it. TSK-358 adds them." : "written for this mockup from the real components. It is the dialog; the page behind it is the Table block.")}` : mockNote("Table and Delete dialog have code here. The other six get theirs in TSK-358."))}`, { wide: true });
}
</script>
