<script>
"use strict";
/* The site: one header, one search, one chosen theme, four parts. Addresses are #/part/name/section,
   so every page has a link that also works from a folder. */
const COMP = new Map(DATA.components.map((c) => [c.name, c]));
const BY_TITLE = new Map(DATA.components.map((c) => [c.title, c]));
/* The blocks: the Theme Studio's sample screens (theme-studio/script/03-samples.js), not a copy. */
const BLOCKS = [
  { id: "table", title: "Table with sidebar and tabs", rules: ["4.3"], uses: ["sidebar", "tabs", "button", "search-input", "select", "table", "badge", "relative-time", "empty-state", "icon", "status-bar"] },
  { id: "detail", title: "Detail page", rules: ["4.4", "4.11"], uses: ["sidebar", "tabs", "button", "icon-button", "badge", "stat", "chart", "table", "relative-time"] },
  { id: "sql", title: "SQL editor with its result", rules: ["4.6"], uses: ["sidebar", "tabs", "toolbar", "button", "sql-editor", "resizable", "table", "type-badge"] },
  { id: "logs", title: "Logs and a terminal", rules: ["4.5"], uses: ["sidebar", "tabs", "search-input", "toggle-group", "badge", "log-viewer", "resizable", "terminal"] },
  { id: "settings", title: "Settings page", rules: ["4.1"], uses: ["sidebar", "tabs", "reading-frame", "settings-group", "settings-card", "select", "toggle-group", "switch"] },
  { id: "form", title: "Form sheet", rules: ["4.2"], uses: ["sheet", "form", "field", "input", "select", "radio-group", "checkbox", "collapsible", "button"] },
  { id: "delete", title: "Delete dialog", rules: ["4.8"], uses: ["alert-dialog", "field", "input", "button"] },
  { id: "states", title: "Empty and failed", rules: ["4.10"], uses: ["empty-state", "alert", "button", "icon"] },
];
for (const b of BLOCKS) { for (const u of b.uses) if (!COMP.has(u)) throw new Error(`block ${b.id}: no component ${u}`); b.about = DATA.patterns[b.rules[0]]?.content ?? DATA.rules.flatMap((s) => s.subs).find((s) => s.id === b.rules[0]).title; }
const BLOCK = new Map(BLOCKS.map((b) => [b.id, b]));
const RULE = new Map(DATA.rules.flatMap((s) => s.subs.map((x) => [x.id, { ...x, section: s }])));
/* These three load an editor or a terminal of several megabytes: drawn here, real on the built site. */
const HEAVY = { "code-input": "CodeMirror", "code-editor": "Monaco", "sql-editor": "Monaco", terminal: "xterm" };

const SITE_VI = {
  "Components": "Thành phần", "Themes": "Chủ đề", "Blocks": "Khối giao diện", "Rules": "Quy tắc", "Search": "Tìm kiếm", "Theme": "Chủ đề", "Light": "Sáng", "Dark": "Tối",
  "Everything to build a Byterygon screen, in one place": "Mọi thứ để dựng một màn hình Byterygon, ở cùng một nơi", "Works without internet": "Dùng được khi không có internet",
  "{n} parts, grouped by what they are for": "{n} thành phần, nhóm theo việc cần làm", "Change the look and see it on whole screens": "Đổi giao diện và xem ngay trên cả màn hình",
  "{n} whole screens to look at and copy": "{n} màn hình hoàn chỉnh để xem và sao chép", "Which layout and which part, with right and wrong drawn": "Chọn bố cục và thành phần nào, có hình đúng và sai",
  "Example": "Ví dụ", "In use": "Khi dùng thật", "Smallest": "Ngắn nhất", "Comfortable": "Thoáng", "Compact": "Gọn", "When to use it": "Khi nào nên dùng", "Use something else": "Khi nên dùng thứ khác",
  "Right and wrong": "Đúng và sai", "Variants": "Các kiểu", "States": "Trạng thái", "Properties": "Thuộc tính", "Parts": "Các phần", "Keyboard and accessibility": "Bàn phím và trợ năng", "Install": "Cài đặt", "Related": "Liên quan",
  "Copy": "Sao chép", "Copy install command": "Sao chép lệnh cài", "Code": "Mã", "Show all {n} lines": "Hiện cả {n} dòng", "Notes for developers": "Ghi chú cho lập trình viên",
  "Do something": "Thực hiện một việc", "Type something in": "Nhập nội dung", "Choose something": "Lựa chọn", "Dates, files and forms": "Ngày, tệp và biểu mẫu", "Explain something": "Giải thích", "Menus": "Menu",
  "Ask, tell, confirm": "Hỏi, báo, xác nhận", "Waiting and progress": "Chờ và tiến độ", "Get around": "Di chuyển", "Arrange a page": "Sắp xếp trang", "Show facts and lists": "Hiện thông tin và danh sách",
  "Show code, logs and charts": "Hiện mã, nhật ký, biểu đồ", "People and icons": "Người và biểu tượng", "On this page": "Trên trang này", "Blocks that use it": "Khối giao diện có dùng", "The first time in a project": "Lần đầu dùng trong dự án",
};
const w = (en, vars = {}) => ((site.lang === "vi" && SITE_VI[en]) || en).replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");

/* ---------- State ---------- */
const site = { el: null, path: "/", chrome: "light", mode: "light", density: "comfortable", siteDensity: "comfortable", lang: "en", theme: null, example: "realistic", block: { w: 0, long: false }, group: "", query: "", lines: "rules", overlay: null, studio: null, back: null, fail: {}, long: false };
const lookTheme = (id) => ({ key: id, name: BY.PRESET_LABELS[id], doc: BASES[id] });
const OWN_LOOK = derive(BASES.default).id; // the site itself always keeps the default look
derivedCache.get(JSON.stringify([BASES.default.seeds, BASES.default.overrides])).style.id = "own-look";

/** What carries the chosen theme: examples, blocks and drawn rules. */
const stage = () => `data-stage data-t="${derive(site.theme.doc).id}" data-theme="${site.mode}" data-density="${site.density}"`;
const block = (id, wpx, hpx, k = 1, long = site.block.long) => sample(id, site.theme.doc, site.mode, { w: wpx, h: hpx, k, long, role: "now" }).replace("<div ", "<div data-stage ");
/* Popups of a live example are added to the end of the page, outside its stage. The page itself
   therefore takes the chosen theme too, and the site's own frame keeps the default. */
const pageTheme = document.createElement("style");
function applyTheme() {
  const d = derive(site.theme.doc), studio = site.path.startsWith("/themes");
  pageTheme.textContent = studio ? "" : BY.renderTokensCss(d.set, "site");
  if (!pageTheme.isConnected) document.head.append(pageTheme);
  for (const n of site.el.querySelectorAll("[data-stage]")) { n.dataset.t = d.id; n.dataset.theme = site.mode; n.dataset.density = site.density; }
  drawTop();
}
function choose(theme) {
  const other = theme.key !== site.theme?.key || Read.opens(theme.doc) !== Read.opens(site.theme.doc);
  site.theme = theme;
  if (other) { site.mode = Read.opens(theme.doc) === "dark" ? "dark" : site.chrome; site.density = Read.spacing(theme.doc); }
}
/** The Studio with the site around it: the theme being changed there is the site's chosen theme. */
class SiteStudio extends Studio {
  render() {
    super.render();
    const { s } = this;
    if (s.screen === "edit") choose(this.dirty || s.id ? { key: "own", name: s.name, doc: s.doc } : lookTheme(s.base)), (site.mode = s.mode);
    // Its own controls keep the default look, whatever theme the page has.
    this.el.firstElementChild.dataset.t = OWN_LOOK;
    if (site.el?.contains(this.el)) { drawTop(); site.top.inert = !!s.dlg; site.top.classList.toggle("s-off", !!s.dlg); }
  }
}
/** Presses a control of the Studio by its action, as a person would. */
const press = (studio, a, v) => { const b = document.createElement("button"); b.dataset.a = a; b.dataset.v = v; studio.click({ target: b }); };

/* ---------- The header ---------- */
const PARTS = [["components", "Components"], ["themes", "Themes"], ["blocks", "Blocks"], ["rules", "Rules"]];
const seg = (key, value, options, label) => `<div class="tg sm" role="group" aria-label="${esc(label)}">${options.map(([v, l]) => `<button type="button" data-do="${key}" data-v="${v}" data-k="${key}-${v}" aria-pressed="${String(v) === String(value)}">${esc(w(l))}</button>`).join("")}</div>`;
function drawTop() {
  const at = site.path.split("/")[1], k = document.activeElement?.closest?.(".s-top [data-k]")?.dataset.k;
  site.top.innerHTML = `<a class="s-brand" href="#/" data-k="brand" ${at ? "" : 'aria-current="page"'}><i></i>Byterygon UI</a>
    <nav class="s-main-nav" aria-label="Site">${PARTS.map(([id, l]) => `<a href="#/${id}" data-k="nav-${id}" ${at === id ? 'aria-current="page"' : ""}>${w(l)}</a>`).join("")}</nav>
    <button type="button" class="inp s-find" data-do="search" data-k="search" aria-haspopup="dialog" aria-keyshortcuts="Control+K">${ic("search")}<span class="grow">${w("Search")}</span><span class="kbd">Ctrl K</span></button>
    <button type="button" class="btn sec s-thbtn" data-do="menu" data-k="theme" aria-haspopup="menu" aria-expanded="${site.overlay === "menu"}" title="${esc(site.theme.name)}" aria-label="${w("Theme")}: ${esc(site.theme.name)}"><i class="dot" style="background:${Read.main(site.theme.doc)}"></i><span class="ell">${esc(site.theme.name)}</span>${ic("chevron-down")}</button>
    ${seg("chrome", site.chrome, [["light", "Light"], ["dark", "Dark"]], "Light or dark")}`;
  if (k) site.top.querySelector(`[data-k="${k}"]`)?.focus({ preventScroll: true });
}

/* ---------- Pages ---------- */
/** Draws the page of site.path. `moved`: the person went there, so the keyboard goes with them. */
function draw(moved = false) {
  site.el.dataset.t = OWN_LOOK; site.el.dataset.theme = site.chrome; site.el.dataset.density = site.siteDensity;
  document.documentElement.dataset.theme = site.chrome;
  LANG = site.lang; document.documentElement.lang = site.lang;
  const [, part, name, section] = site.path.split("/");
  site.top.inert = false; site.top.classList.remove("s-off");
  site.main.replaceChildren(); UI.sweep();
  site.main.classList.toggle("s-col", part === "themes");
  if (part === "themes") studioPage();
  else site.main.innerHTML = part === undefined || part === "" ? homePage() : part === "components" ? (name ? componentPage(name) : listPage()) : part === "blocks" ? (name ? blockPage(name, section) : blocksPage()) : part === "rules" ? rulesPage(name) : missing(site.path);
  applyTheme();
  site.top.inert = section === "full" && part === "blocks"; // the block covers the header
  live(site.main);
  document.title = `${site.main.querySelector("h1")?.textContent ?? "Themes"} · Byterygon UI`;
  const anchor = section && part === "components" ? `s-${section}` : part === "rules" && name?.includes(".") ? `r-${name}` : null;
  const target = anchor && document.getElementById(anchor);
  if (target) target.scrollIntoView();
  if (moved) { const h = target?.querySelector("h1, h2, h3") ?? target ?? site.main.querySelector("h1"); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } else site.studio?.el.focus({ preventScroll: true }); }
  site.main.querySelector(".s-side [aria-current]")?.scrollIntoView({ block: "nearest" });
}
/** Mounts the real components where the page has room for them, when they come into view. */
let seenLive = null;
function live(root) {
  seenLive?.disconnect();
  const mount = (n) => {
    if (n.dataset.done) return;
    n.dataset.done = "1";
    const c = COMP.get(n.dataset.live), which = n.dataset.example;
    n.replaceChildren();
    const broken = () => { n.innerHTML = `<div class="alert bad" role="alert">${ic("error-circle-f", "c-bad")}<div class="grow">Unable to draw this example. The rest of the page is not affected.</div></div>`; };
    if (site.fail.example && n.dataset.main) return broken();
    UI.mount(n, c.name, c.title, c.examples[which].id, n.dataset.props ? JSON.parse(n.dataset.props) : undefined, broken, () => settle(n));
  };
  seenLive = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting) mount(e.target); }, { root: site.main.querySelector("[data-scroll]"), rootMargin: "300px" });
  for (const n of root.querySelectorAll("[data-live]")) seenLive.observe(n);
  for (const n of root.querySelectorAll(".s-shot > [data-pic]")) settle(n);
  for (const shot of root.querySelectorAll(".s-shot > .smp:not(.s-drawn)")) { const box = shot.parentElement, full = box.clientWidth > 460 ? 1280 : 960, k = box.clientWidth / full; shot.style.cssText = `width:${full}px;height:${Math.ceil(box.clientHeight / k)}px;transform:scale(${k})`; }
}
/** A picture in a list is scaled to fit; a variant that is a block takes a wide cell. */
function settle(n) {
  const first = n.firstElementChild;
  if (!first) return;
  if (n.closest(".s-spec")) n.closest("figure").classList.toggle("wide", !getComputedStyle(first).display.startsWith("inline"));
  if (!n.closest(".s-shot")) return;
  const box = n.parentElement;
  n.style.width = `${n.dataset.pic || Math.min(300, box.clientWidth - 24)}px`;
  const fit = () => {
    const k = Math.min(1, (box.clientWidth - 24) / Math.max(1, n.scrollWidth)), tall = (box.clientHeight - 20) / Math.max(1, n.offsetHeight);
    // A tall one keeps a readable size and shows its top.
    n.style.transform = tall < 0.66 ? `translateY(${12 - box.clientHeight / 2}px) scale(${Math.min(k, 0.72)}) translateX(-50%)` : `scale(${Math.min(k, tall)}) translate(-50%, -50%)`;
  };
  fit();
  const watch = new ResizeObserver(() => (n.isConnected ? fit() : watch.disconnect()));
  watch.observe(n);
}
function studioPage() {
  const { mode } = site; // the Studio draws itself, and sets it, as soon as it is made
  site.studio ??= new SiteStudio(Object.assign(document.createElement("div"), { className: "s-studio" }), { state: { screen: "start", ...site.studioInit } });
  const { studio } = site;
  studio.s.chrome = site.chrome; studio.s.density = site.siteDensity; studio.s.lang = site.lang;
  if (studio.s.screen === "edit") studio.s.mode = mode;
  if (site.back) site.main.insertAdjacentHTML("beforeend", `<div class="s-back"><a class="btn sub sm" href="${site.back.href}" data-k="back">${ic("chevron-left")}Back to ${esc(site.back.label)}</a><span class="cap mut ell">Components and Blocks show this theme while it is changed</span></div>`);
  site.main.append(studio.el);
  studio.w = innerWidth; studio.h = innerHeight - 52 - (site.back ? 40 : 0);
  studio.render();
}
const missing = (path) => `<div class="s-scroll" data-scroll tabindex="-1"><div class="s-none" style="min-height:70%">${ic("question-circle")}<h1 class="s-h2">No page at ${esc(path.slice(1))}</h1><span class="s-mute">The name may have changed. Search finds it by what it does.</span><div class="row"><button class="btn sec" data-do="search" data-k="search2">Search</button><a class="btn sub" href="#/components">All components</a></div></div></div>`;

/* ---------- Going around ---------- */
function go(path, replace = false) {
  const hash = `#${path}`;
  if (location.hash !== hash) history[replace ? "replaceState" : "pushState"](null, "", hash);
  const from = site.path;
  if (!path.startsWith("/themes")) site.back = null;
  site.path = path; site.overlay = null;
  closeOverlay(false);
  draw(from !== path);
}
addEventListener("popstate", () => { if (site.el) go(location.hash.slice(1) || "/", true); });
function openStudio() {
  const { theme } = site;
  site.back = site.path.startsWith("/themes") ? site.back : { href: `#${site.path}`, label: site.main.querySelector("h1")?.textContent ?? "the page" };
  go("/themes");
  const { studio } = site;
  if (theme.key !== "own" && (studio.s.screen !== "edit" || studio.dirty || studio.s.base !== theme.key)) { if (studio.s.screen === "edit" && studio.dirty) studio.keep(); press(studio, "use", theme.key); }
  else if (theme.key === "own" && studio.s.screen !== "edit") { const i = studio.s.mine.findIndex((m) => m.name === theme.name); if (i >= 0) press(studio, "openmine", i); }
  studio.el.focus({ preventScroll: true });
}

/* ---------- Copy ---------- */
async function copyText(button) {
  const box = button.closest("[data-copybox]"), pre = box.querySelector("pre"), text = pre.dataset.text ?? pre.textContent;
  let ok = false;
  if (!site.fail.copy) {
    try { await navigator.clipboard.writeText(text); ok = true; } catch { /* refused, or no clipboard here: the older way */ }
    if (!ok) { const area = Object.assign(document.createElement("textarea"), { value: text }); area.style.cssText = "position:fixed;opacity:0"; box.append(area); area.select(); try { ok = document.execCommand("copy"); } catch { ok = false; } area.remove(); button.focus({ preventScroll: true }); }
  }
  box.querySelector(".s-err")?.remove();
  if (ok) return toast(button.dataset.toastText ?? "Copied");
  box.classList.remove("s-cut"); box.querySelector(".s-more")?.remove();
  box.insertAdjacentHTML("beforeend", `<div class="s-err row cap" role="alert">${ic("error-circle-f", "c-bad")}Unable to copy. The text is selected, press Ctrl+C.</div>`);
  const range = document.createRange(); range.selectNodeContents(pre); getSelection().removeAllRanges(); getSelection().addRange(range); pre.focus({ preventScroll: true });
}
let toastTimer = 0;
function toast(text) {
  site.toast.innerHTML = `<div class="toast">${ic("checkmark-circle-f", "c-ok")}<span>${esc(text)}</span></div>`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { site.toast.innerHTML = ""; }, 10000);
}

/* ---------- Search and the theme menu ---------- */
/* Words people use for a thing that its own page does not. A short list, by name. */
const CHOICE = "choose pick option dropdown";
const ALSO = {
  Select: CHOICE, Combobox: `${CHOICE} autocomplete`, MultiSelect: CHOICE, RadioGroup: "choose pick option", ToggleGroup: "choose option segmented", Checkbox: "tick option", Switch: "toggle",
  Dialog: "modal popup window", AlertDialog: "modal confirm delete remove", Sheet: "drawer panel", Toast: "notification message", Alert: "banner message error warning", Tooltip: "hint", Popover: "popup",
  Spinner: "loading busy", Skeleton: "loading placeholder", Progress: "loading", EmptyState: "blank", Table: "list rows", Sidebar: "navigation menu", Badge: "label pill", Tag: "label chip pill", FileInput: "upload",
  Accordion: "expand", Collapsible: "expand", Separator: "divider line", Resizable: "splitter", Input: "textbox", Meter: "gauge", Stat: "metric number", Chart: "graph", GraphView: "diagram", Stepper: "wizard", Pagination: "paging", Icon: "symbol",
  "Settings page": "preferences options", "Form sheet": "create add edit", "Delete dialog": "confirm remove", "Empty and failed": "error loading", "Logs and a terminal": "console",
  "Colour has a meaning": "color red green orange blue grey status", "Errors help": "message wording", "A button says what it does": "label wording", Words: "text wording writing", Type: "font text size", "Space and width": "spacing margin padding",
};
const SMALL = new Set("a an and are as at be by can do does for from how i in is it my of on one or please show that the this to use want what when where which with".split(" "));
const wordsOf = (text) => text.replace(/<[^>]+>/g, " ").replace(/&\w+;/g, " ").replace(/([a-z])([A-Z])/g, "$& $1 $2").toLowerCase().match(/[\p{L}\p{N}]+(?:[.-][\p{L}\p{N}]+)*/gu) ?? [];
let index = null;
/** Everything the search knows, in three weights: its name, what it is for, the rest of its page. */
const INDEX = () => (index ??= [
  ...DATA.components.map((c) => ({ kind: "Components", title: c.title, sub: c.use ?? c.description, href: `/components/${c.name}`, more: `${c.name} ${c.group} ${c.description} ${c.usage?.join(" ") ?? c.words}` })),
  ...Object.keys(BY.PRESET_LABELS).map((id) => ({ kind: "Themes", title: BY.PRESET_LABELS[id], sub: LOOKS[id], look: id, also: "theme look colour mode", more: "" })),
  ...BLOCKS.map((b) => ({ kind: "Blocks", title: b.title, sub: b.about, href: `/blocks/${b.id}`, also: "screen page layout", more: b.uses.map((u) => COMP.get(u).title).join(" ") })),
  ...DRAWN.map((d) => ({ kind: "Rules", title: d.title, sub: `Rule ${d.rule}, right and wrong`, href: `/rules/${d.rule}`, more: d.quote })),
  ...[...RULE.values()].map((r) => ({ kind: "Rules", title: r.title, sub: `Section ${r.id}`, href: `/rules/${r.id}`, also: BLOCKS.some((b) => b.rules.includes(r.id)) ? "screen layout" : "", more: r.html })),
].map((e) => ({ ...e, t: wordsOf(e.title), s: wordsOf(`${e.sub} ${e.also ?? ""} ${ALSO[e.title] ?? ""}`), m: wordsOf(e.more) })));
/** The words that count: small words and a bare number go, unless nothing else was typed. */
const asked = (query) => { const all = wordsOf(query), some = all.filter((x) => !SMALL.has(x) && !/^\d+$/.test(x)); return some.length ? some : all; };
/** From the start of a word; three letters or fewer only as a whole word outside the name; "options" finds "option". */
const starts = (list, x, short) => list.some((y) => y === x || (x.length > 3 || short ? y.startsWith(x) : false) || (x.length > 4 && x.endsWith("s") && y.startsWith(x.slice(0, -1))));
/** Every word asked for must be found, or one of them in the name. Name first, then what it is for, then the rest of its page. */
function find(query, list = INDEX()) {
  const words = asked(query);
  if (!words.length) return [];
  const number = /\bof (\d{1,3})\s*$/i.test(query) && wordsOf(query).every((x) => SMALL.has(x) || /^\d+$/.test(x)); // only "one of 7"
  // "one of 7 options": the guidelines say for how many a choice is meant ("One of 2–4", "One of 5 or more").
  const n = /(?:^|\s)(\d{1,3})(?=\s|$)/.exec(query)?.[1];
  const fits = (e) => {
    const span = n && e.kind === "Components" && (/(\d+)–(\d+)/.exec(e.sub) ?? /(\d+) or more/.exec(e.sub));
    return span ? (Number(n) >= span[1] && Number(n) <= (span[2] ?? Infinity) ? 10 : -20) : 0;
  };
  const score = (e) => {
    if (number) return Math.max(0, fits(e));
    let sum = 0, missed = false, named = false;
    for (const x of words) { const n = e.t[0] === x && e.title.toLowerCase() === x ? 120 : e.t[0].startsWith(x) ? 90 : starts(e.t, x, true) ? 60 : starts(e.s, x) ? 40 : starts(e.m, x) ? 5 : 0; if (!n) missed = true; if (n >= 60) named = true; sum += n; }
    // A page that lacks one of the words still counts when another word is in its name: "save button" finds Button.
    return sum && (!missed || named) ? Math.max(1, sum / words.length + fits(e)) : 0;
  };
  return list.map((e) => ({ e, n: score(e) })).filter((x) => x.n).sort((a, b) => b.n - a.n).map((x) => x.e);
}
const plainMd = (s) => esc(String(s).replace(/`|\*\*/g, ""));
function drawResults(query) {
  const all = find(query), box = site.over.querySelector(".s-res"), input = site.over.querySelector("input");
  const kinds = ["Components", "Themes", "Blocks", "Rules"].map((k) => [k, all.filter((e) => e.kind === k)]).filter(([, l]) => l.length);
  kinds.sort((a, b) => all.indexOf(a[1][0]) - all.indexOf(b[1][0]));
  site.hits = kinds.flatMap(([, l]) => l.slice(0, 6));
  site.hit = 0;
  let i = 0;
  if (!query.trim()) box.innerHTML = `<div class="s-none" style="padding:32px"><span class="s-mute">A name or a need: “button”, “delete”, “long names”</span></div>`;
  else if (!all.length) box.innerHTML = `<div class="s-none" style="padding:32px"><span class="strong">No pages match ${esc(query)}</span><button class="btn sec" data-do="clearsearch" data-k="clearsearch">Clear search</button></div>`;
  else box.innerHTML = `<div role="listbox" id="s-list" aria-label="Results">${kinds.map(([k, l]) => `<div role="group" aria-label="${w(k)}"><h3 aria-hidden="true">${w(k)}${l.length > 6 ? `, 6 of ${l.length}` : ""}</h3>${l.slice(0, 6).map((e) => `<div class="s-opt" role="option" id="s-o${i}" data-do="hit" data-v="${i}" aria-selected="${i++ === 0}"><span class="ell">${esc(e.title)}</span><span class="cap mut ell">${plainMd(e.sub)}</span></div>`).join("")}</div>`).join("")}</div>`;
  input.setAttribute("aria-expanded", String(all.length > 0));
  markHit();
  site.over.querySelector("[data-count]").textContent = query.trim() ? `${all.length} ${all.length === 1 ? "result" : "results"}` : "";
}
function markHit() {
  const input = site.over.querySelector("input"), options = [...site.over.querySelectorAll(".s-opt")];
  options.forEach((o, i) => o.setAttribute("aria-selected", String(i === site.hit)));
  if (options[site.hit]) { input.setAttribute("aria-activedescendant", `s-o${site.hit}`); options[site.hit].scrollIntoView({ block: "nearest" }); } else input.removeAttribute("aria-activedescendant");
}
function takeHit(i) {
  const e = site.hits[i];
  if (!e) return;
  if (e.look) { const page = site.path; choose(lookTheme(e.look)); closeOverlay(true); if (page.startsWith("/themes")) { press(site.studio, "use", e.look); } applyTheme(); toast(`${e.title} is the theme now`); } else { closeOverlay(false); go(e.href); }
}
function openSearch(query = "") {
  site.opener = document.activeElement?.closest?.("[data-k]")?.dataset.k ?? "search";
  site.overlay = "search";
  site.over.innerHTML = `<div class="s-ov" data-do="away"><div class="s-search" role="dialog" aria-modal="true" aria-label="Search the site"><div class="s-in">${ic("search", "lg")}<input type="text" role="combobox" aria-expanded="false" aria-controls="s-list" aria-autocomplete="list" aria-label="Search the site" placeholder="Components, themes, blocks and rules" value="${esc(query)}" autocomplete="off" spellcheck="false"><button class="ib sm" data-do="close" aria-label="Close" title="Close (Esc)">${ic("dismiss")}</button></div><div class="s-res"></div><footer><span><span class="kbd">↑</span> <span class="kbd">↓</span> Choose</span><span><span class="kbd">Enter</span> Open</span><span><span class="kbd">Esc</span> Close</span><span class="sp" data-count role="status"></span></footer></div></div>`;
  setInert(true);
  drawResults(query);
  const input = site.over.querySelector("input"); input.focus(); input.select();
}
const setInert = (on) => { site.top.inert = on; site.main.inert = on; };
function openMenu() {
  site.overlay = "menu"; site.opener = "theme";
  const own = site.studio?.s.mine ?? [], cur = site.theme, item = (k, name, doc, on, sub = "") => `<button type="button" role="menuitemradio" aria-checked="${on}" tabindex="-1" data-do="theme" data-v="${esc(k)}" title="${esc(name)}"><i class="dot" style="background:${Read.main(doc)}"></i><span class="ell grow">${esc(name)}</span>${sub ? `<span class="cap mut">${sub}</span>` : ""}${on ? ic("checkmark") : ""}</button>`;
  const kept = own.map((m, i) => item(`mine:${i}`, m.name, m.doc, cur.key === "own" && cur.name === m.name)).join("");
  const now = cur.key === "own" && !own.some((m) => m.name === cur.name) ? item("now", cur.name, cur.doc, true) : "";
  site.over.innerHTML = `<div class="pop menu s-menu" role="menu" aria-label="${w("Theme")}"><span class="cap mut" style="height:auto;display:block;white-space:normal">Used on every example and block</span>${now || kept ? `${now}${kept}<hr>` : ""}${Object.keys(BY.PRESET_LABELS).map((id) => item(id, BY.PRESET_LABELS[id], BASES[id], cur.key === id, Read.opens(BASES[id]) === "dark" ? "dark" : "")).join("")}<hr><button type="button" role="menuitem" tabindex="-1" data-do="edit">${ic("edit")}Change this theme…</button></div>`;
  const m = site.over.firstElementChild, b = site.top.querySelector('[data-k="theme"]').getBoundingClientRect();
  m.style.right = `${Math.max(8, innerWidth - b.right)}px`;
  drawTop();
  (m.querySelector('[aria-checked="true"]') ?? m.querySelector("button")).focus();
}
function closeOverlay(back) {
  if (!site.over.firstChild) return;
  site.over.innerHTML = ""; site.overlay = null; setInert(false);
  drawTop();
  if (back) site.el.querySelector(`[data-k="${CSS.escape(site.opener ?? "")}"]`)?.focus({ preventScroll: true });
}

/* ---------- Events ---------- */
const ACT = {
  search: () => openSearch(), close: () => closeOverlay(true), clearsearch: () => { const i = site.over.querySelector("input"); i.value = ""; i.focus(); drawResults(""); },
  hit: (v) => takeHit(Number(v)), menu: () => (site.overlay === "menu" ? closeOverlay(true) : openMenu()),
  theme: (v) => { const mine = v.startsWith("mine:") ? site.studio.s.mine[Number(v.slice(5))] : null; if (v !== "now") choose(mine ? { key: "own", name: mine.name, doc: mine.doc } : lookTheme(v)); const onStudio = site.path.startsWith("/themes"); closeOverlay(true); if (onStudio && v !== "now") mine ? press(site.studio, "openmine", v.slice(5)) : press(site.studio, "use", v); applyTheme(); syncSegs(); },
  edit: () => { closeOverlay(false); openStudio(); },
  chrome: (v) => { site.chrome = v; site.mode = v; site.el.dataset.theme = v; document.documentElement.dataset.theme = v; if (site.path.startsWith("/themes")) { site.studio.s.chrome = v; site.studio.render(); } applyTheme(); syncSegs(); },
  mode: (v) => { site.mode = v; applyTheme(); syncSegs(); }, density: (v) => { site.density = v; applyTheme(); syncSegs(); },
  example: (v) => { site.example = v; redraw(".s-exbox", exampleBox(COMP.get(site.path.split("/")[2]))); },
  width: (v) => { site.block.w = Number(v); redraw("[data-view]", viewBox(BLOCK.get(site.path.split("/")[2]))); syncSegs(); }, content: (v) => { site.block.long = v === "long"; redraw("[data-view]", viewBox(BLOCK.get(site.path.split("/")[2]))); syncSegs(); },
  copy: (_, b) => void copyText(b), more: (_, b) => { const box = b.closest(".s-code"); box.classList.remove("s-cut"); box.querySelector("pre").focus(); b.remove(); },
  group: (v) => { site.group = v; relist(); }, clearlist: () => { site.query = ""; site.group = ""; relist(); site.main.querySelector("[data-q]").focus(); },
  jump: (v) => document.getElementById(v)?.scrollIntoView(),
};
/** Replaces one part of the page and keeps the keyboard where it was. */
function redraw(selector, html) {
  const k = document.activeElement?.dataset?.k, scroll = site.main.querySelector("[data-scroll]"), top = scroll.scrollTop;
  site.main.querySelector(selector).outerHTML = html;
  UI.sweep(); live(site.main); scroll.scrollTop = top;
  if (k) site.main.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
}
function syncSegs() {
  const now = { mode: site.mode, density: site.density, width: site.block.w, content: site.block.long ? "long" : "typical" };
  for (const b of site.main.querySelectorAll("[data-do][data-v][aria-pressed]")) if (b.dataset.do in now) b.setAttribute("aria-pressed", String(now[b.dataset.do]) === b.dataset.v);
}
function onClick(e) {
  if (site.studio?.el.contains(e.target)) return;
  const b = e.target.closest("[data-do]");
  if (site.overlay === "menu" && !e.target.closest(".s-menu, [data-do=menu]")) closeOverlay(false);
  if (b?.dataset.do === "away") { if (e.target === b) closeOverlay(true); return; }
  if (b && !b.closest("[data-live]")) return void ACT[b.dataset.do]?.(b.dataset.v, b);
  const a = e.target.closest('a[href^="#/"]');
  if (a && !e.ctrlKey && !e.metaKey && !e.shiftKey) { e.preventDefault(); go(a.getAttribute("href").slice(1)); }
  // The links inside a live example lead nowhere.
  else if (e.target.closest("[data-live] a")) e.preventDefault();
}
function onKey(e) {
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
    if (document.querySelector('[data-slot$="-viewport"] [role*="dialog"]') || site.studio?.s.dlg) return;
    e.preventDefault(); if (site.overlay === "menu") closeOverlay(true); if (site.overlay !== "search") openSearch(); return;
  }
  if (site.overlay === "search") {
    const n = site.hits.length;
    if (e.key === "Escape") { e.preventDefault(); return closeOverlay(true); }
    if (e.target.matches("input")) {
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); if (n) { site.hit = (site.hit + (e.key === "ArrowDown" ? 1 : n - 1)) % n; markHit(); } return; }
      if (e.key === "Enter") { e.preventDefault(); return takeHit(site.hit); }
    }
    if (e.key === "Tab") { const all = focusable(site.over), i = all.indexOf(document.activeElement); e.preventDefault(); all[(i + (e.shiftKey ? all.length - 1 : 1)) % all.length]?.focus(); }
  } else if (site.overlay === "menu") {
    const all = [...site.over.querySelectorAll("button")], i = all.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeOverlay(true); }
    else if (e.key === "Tab") closeOverlay(true);
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) { e.preventDefault(); all[e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : (i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length].focus(); }
    else if (e.key.length === 1 && /\w/.test(e.key)) { const order = [...all.slice(i + 1), ...all.slice(0, i + 1)]; order.find((b) => b.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus(); }
  } else if (e.key === "Escape" && /^\/blocks\/\w+\/full$/.test(site.path)) go(site.path.replace("/full", ""));
}
function onInput(e) {
  if (e.target.closest(".s-search")) drawResults(e.target.value);
  else if (e.target.matches("[data-q]")) { site.query = e.target.value; relist(); }
}
/** Starts the site in the whole window. `init` is a frame's starting state. */
function start(init = {}) {
  const el = document.createElement("div");
  el.className = "site fr";
  el.innerHTML = `<a class="s-skip" href="#main" data-skip>Skip to the page</a><header class="s-top"></header><main class="s-body" id="main" tabindex="-1" style="outline:none"></main><div data-over></div><div data-toast role="status"></div>`;
  document.body.append(el);
  Object.assign(site, { el, top: el.querySelector(".s-top"), main: el.querySelector("main"), over: el.querySelector("[data-over]"), toast: el.querySelector("[data-toast]") });
  const { theme, search, menu, scroll, click, ...rest } = init;
  Object.assign(site, rest);
  choose(theme ?? lookTheme("default"));
  site.mode = Read.opens(site.theme.doc) === "dark" ? "dark" : site.chrome;
  if (init.density) site.density = init.density;
  el.addEventListener("click", onClick); el.addEventListener("input", onInput); addEventListener("keydown", onKey, true);
  el.querySelector("[data-skip]").addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); const to = site.main.querySelector("h1") ?? site.main; to.tabIndex = -1; to.focus(); });
  addEventListener("resize", () => { if (site.path.startsWith("/themes")) { site.studio.w = innerWidth; site.studio.h = innerHeight - 52; site.studio.render(); } });
  history.replaceState(null, "", `#${site.path}`);
  draw();
  if (search !== undefined) openSearch(search);
  if (menu) openMenu();
  if (click) { const wait = setInterval(() => { const b = site.main.querySelector(click); if (b) { clearInterval(wait); b.focus(); b.click(); } }, 60); setTimeout(() => clearInterval(wait), 5000); }
  if (scroll) document.getElementById(scroll)?.scrollIntoView();
}
</script>
