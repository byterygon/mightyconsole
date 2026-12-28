<script>
"use strict";
/* One frame: Mightyconsole with Settings > Appearance, live. A theme of one's own is drawn by the
   real token engine (derive() of ../byterygon-ui/theme-studio/script/01-core.js). The layer above
   the page (.over) has no [data-t], so what asks "Keep this theme?" keeps the built-in look. */
const I = (n, cls = "", filled = false) => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${n}${filled ? "-f" : ""}"/></svg>`;
const mark = (id) => `<svg class="mk" aria-hidden="true"><use href="#${id}"/></svg>`;
const LOOK_NAMES = [["default", "Byterygon (default)"], ["aurora", "Aurora"], ["classic", "Classic"], ["high-contrast", "High contrast"], ["midnight", "Midnight"], ["paper", "Paper"], ["slate", "Slate"], ["terminal", "Terminal"]];
const GREEN_DOC = Edit.size(Edit.corners(Edit.main(BASES.default, "#15803d"), 12), 15);
const DOCS = { green: GREEN_DOC, night: Edit.corners(Edit.main(BASES.midnight, "#0e7c86"), 2), finance: Edit.main(BASES.paper, "#7a3e9d"), blue: Edit.corners(Edit.main(BASES.slate, "#1d4ed8"), 6) };
const LONG_64 = "warehouse-and-logistics-operations-theme-for-large-wall-screens1";
const LONG_64_VI = "Chủ đề ca đêm cho kho và giao nhận khu vực miền Trung, bản số 02";
const FILES = {
  good: "shop-blue.theme.json", left: "shop-blue.theme.json", css: "old-intranet.css", json: "shop-blue.theme.json", big: "all-design-tokens.json", values: "shop-blue.theme.json", read: "taxi.theme.json",
  taken: "shop-green.theme.json", ten: "shop-blue.theme.json", server: "shop-blue.theme.json",
};
const SIZES = { big: "214 KB", css: "18 KB", json: "0.6 KB" };
const FAILS = {
  css: ["This is not a theme file. In Theme Studio, download the theme file and add that."],
  json: ["The file is damaged or incomplete. Download it again."],
  big: ["This file is larger than 128 KB. Choose a theme file from Theme Studio."],
  values: ["This theme has values Mightyconsole cannot use. Open it in Theme Studio to fix them.", () => [["color.accent.bg", T("{value} is not a colour", { value: "#zz9900" })], ["radius.window", T("Not a known setting")]]],
  read: ["Some text would be hard to read with this theme. Open it in Theme Studio and fix the checks.", () => [["", T("Text on buttons while pressed, in light")], ["", T("Outline of the selected field, in light")]]],
};
const LEFT_OUT = () => [["space.inset.md", T("Spacing")], ["z.dialog", T("Stacking order")], ["seeds.motion", T("From a newer Theme Studio")]];
const fileOf = (name) => `${slug(name)}.theme.json`;
const middle = (s, n = 34) => (s.length <= n ? s : `${s.slice(0, Math.ceil(n * 0.6))}…${s.slice(-Math.floor(n * 0.3))}`);
const SECONDS = 20;

class App {
  constructor(el, init, env) {
    this.el = el;
    this.env = env; // { lang, theme, density, solo, onHeard }
    this.s = { page: "settings", themes: [], used: "default", open: false, exp: false, menu: null, sheet: null, dlg: null, toast: null, banner: null, details: false, scroll: 0, ...structuredClone(init) };
    this.heard = [];
    this.fresh = true;
    el.addEventListener("click", (e) => this.click(e));
    el.addEventListener("keydown", (e) => this.key(e));
    const over = (e, on) => { const z = e.target.closest?.("[data-drop]"); if (e.type !== "dragleave") e.preventDefault(); z?.toggleAttribute("data-over", on); return z; };
    el.addEventListener("dragover", (e) => over(e, true));
    el.addEventListener("dragleave", (e) => over(e, false));
    el.addEventListener("drop", (e) => over(e, false)?.closest(".fd").querySelector('[data-a="pick"]').click());
    el.addEventListener("input", (e) => { const d = this.s.dlg ?? this.s.sheet; if (e.target.dataset.k === "name" && d) { d.name = e.target.value; const err = [...d.name].length > 64 ? "Use at most 64 characters" : null; if (err !== (d.err ?? null)) { d.err = err; this.render(); } } });
    if (this.s.dlg?.type === "keep") this.say(this.opening());
    this.render();
  }
  get w() { return this.el.offsetWidth; }
  look(id) { const own = this.s.themes.find((x) => x.id === id); return own ? own.name : T(LOOK_NAMES.find(([x]) => x === id)[1]); }
  docOf(id) { const own = this.s.themes.find((x) => x.id === id); return own ? DOCS[own.doc] : id === "default" ? null : BASES[id]; }
  say(text) { this.heard.push(text); this.env.onHeard?.(this.heard); }

  /* ---------- Parts ---------- */
  shell(inner) {
    const { s, env } = this, settings = s.page === "settings";
    const tools = ["m-natsdotio", "i-stream", "", "i-database", "", "m-kubernetes", "i-box-multiple", "", "m-temporal", "m-langgraph", "", "i-send"];
    const tab = (icon, l, on) => `<div class="m-tab${on ? " sel" : ""}">${icon}<span>${l}</span>${I("dismiss", "x")}</div>`;
    const conns = [["orders-prod", 1], ["orders-staging", 1], ["payments-eu", 0], ["local-dev", 0]];
    return `<header class="m-title"><span class="b ib">${I("panel-left-contract")}</span><span class="m-app">${I("server", "", true)}Mightyconsole</span>
      <div class="m-tabs">${tab(mark("m-natsdotio").replace("mk", "mk sm"), `${T("Streams")} · orders-prod`, !settings)}${tab(I("settings", "sm"), T("Settings"), settings)}</div><span class="flex"></span>
      <span class="b m-search">${I("search")}<span class="t">${T("Search commands")}</span><span class="kbd">Ctrl+K</span></span><span class="b ib">${I("settings")}</span><span class="b ib">${I("question-circle")}</span><span class="acct" style="display:grid;place-items:center">CD</span></header>
      <div class="m-body"><nav class="m-rail" aria-hidden="true">${tools.map((x, i) => (x ? `<div class="m-nav-item${i === 0 ? " sel" : ""}">${mark(x)}</div>` : '<div class="m-nav-sep"></div>')).join("")}</nav>
      <aside class="m-pane layer"><div class="m-pane-head"><div class="tt"><div class="t">NATS</div><div class="s">${T("{n} connections", { n: 4 })}</div></div><span class="b ib">${I("add")}</span></div>
        <div class="m-pane-search"><div class="in">${I("search")}<span class="t">${T("Filter connections")}</span></div></div>
        <div class="m-tree">${conns.map(([n, on]) => `<div class="m-row" style="padding-inline-start:6px">${I("chevron-right", "chev")}<span class="markbox">${mark("m-natsdotio").replace("mk", "mk sm")}<span class="pd${on ? "" : " off"}"></span></span><span>${n}</span></div>`).join("")}</div></aside>
      <main class="m-content layer">${inner}</main></div>
      <footer class="m-status"><span class="it fg">${mark("m-natsdotio").replace("mk", "mk sm")}NATS · orders-prod</span><span class="flex"></span><span class="it">${I("options")}${T(env.density === "compact" ? "Compact" : "Comfortable")}</span><span class="it">${I("window")}${T(env.theme === "dark" ? "Dark" : "Light")}</span><span class="it">Mightyconsole 0.3.0</span></footer>`;
  }
  streams() {
    const rows = [["ORDERS", "orders.>", "1,204,551", "2.1 GB", 2], ["PAYMENTS", "payments.*", "88,102", "164 MB", 4], ["REFUNDS", "refunds.>", "9,418", "22 MB", 11], ["SHIPPING", "shipping.eu.>", "412,006", "780 MB", 1], ["AUDIT", "audit.>", "3,911,274", "6.4 GB", 3]];
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${T("Streams")}</h2><p class="pg-sub">orders-prod</p></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>${T("Name")}</th><th>${T("Subjects")}</th><th class="r">${T("Messages")}</th><th class="r">${T("Size")}</th><th>${T("Last message")}</th></tr></thead><tbody>${rows.map((r) => `<tr><td><span class="lnk">${r[0]}</span></td><td>${r[1]}</td><td class="r">${L === "vi" ? r[2].replaceAll(",", ".") : r[2]}</td><td class="r">${L === "vi" ? r[3].replace(".", ",") : r[3]}</td><td>${T("{n} min ago", { n: r[4] })}</td></tr>`).join("")}</tbody></table></div></div></div>`;
  }
  card(icon, label, cap, control) {
    return `<div class="crd"><div class="crd-r">${I(icon)}<div class="crd-t"><span>${label}</span>${cap ? `<span class="cap">${cap}</span>` : ""}</div><div class="crd-c">${control}</div></div></div>`;
  }
  settings() {
    const { s, env } = this, wide = this.w >= 1500, tg = (items, on) => `<div class="ot-tg">${items.map((x) => `<span class="${x === on ? "on" : ""}">${T(x)}</span>`).join("")}</div>`;
    const field = (v) => `<div class="ot-sel" style="cursor:default"><span class="ell">${v}</span>${I("chevron-down", "sm")}</div>`;
    const name = esc(this.look(s.used));
    const list = wide ? `<nav class="set-list">${["Appearance", "Live views", "Profiles", "Network", "Databases", "This browser"].map((x, i) => `<span class="${i ? "" : "on"}">${T(x)}</span>`).join("")}</nav>` : "";
    return `<div class="set">${list}<div class="set-main" data-scroll><div class="crumbt"><span class="p">${T("Settings")}</span>${I("chevron-right", "sm")}<span>${T("Appearance")}</span></div><div class="cards">
      ${this.card("globe", T("Language"), T("Kept on the account, for every browser"), field(L === "vi" ? "Tiếng Việt" : "English"))}
      ${this.card("star", T("Theme"), "", `<button class="ot-sel" data-a="open" data-k="theme" role="combobox" aria-haspopup="listbox" aria-expanded="${s.open}" aria-label="${T("Theme")}: ${name}" title="${name}"><span class="ell">${name}</span>${I("chevron-down", "sm")}</button>`)}
      ${s.themes.length ? this.mine() : ""}
      ${this.card("window", T("Colour scheme"), "", tg(["System", "Light", "Dark"], env.theme === "dark" ? "Dark" : "Light"))}
      ${this.card("list", T("Density"), T("Compact fits more rows"), tg(["Comfortable", "Compact"], env.density === "compact" ? "Compact" : "Comfortable"))}
      ${this.card("text-t", T("Editor font size"), "", `<div class="ot-sel" style="cursor:default"><span class="ell">13</span></div>`)}
    </div></div></div>`;
  }
  /* My themes: rename, replace, download and remove, one row per theme. */
  mine() {
    const { s } = this;
    const row = (x) => `<div class="own-r"><div class="own-n"><span class="wrap">${esc(x.name)}</span>${x.fix ? `<span class="cap">${T("Some text would be hard to read. Download the file and fix it in Theme Studio.")}</span>` : ""}</div>${x.fix ? `<span class="bdg warn">${T("Needs a fix")}</span>` : s.used === x.id ? `<span class="bdg neu">${T("In use")}</span>` : ""}<button class="b ib" data-a="menu" data-v="${x.id}" data-k="m-${x.id}" aria-haspopup="menu" aria-expanded="${s.menu === x.id}" aria-label="${esc(T("Actions for {name}", { name: x.name }))}">${I("more-horizontal")}</button></div>`;
    return `<div class="crd"><button class="crd-r ot-exp" data-a="exp" data-k="exp" aria-expanded="${s.exp}">${I("folder")}<span class="crd-t"><span>${T("My themes")}</span></span><span class="crd-v">${T("{n} of {m}", { n: s.themes.length, m: 10 })}${I(s.exp ? "chevron-up" : "chevron-down", "sm")}</span></button>
      ${s.exp ? `<div class="own">${s.themes.map(row).join("")}<span class="cap own-f">${T("Page hard to use after a theme change? Open it with {address}", { address: '<code class="mono cap">?look=default</code>' })}</span></div>` : ""}</div>`;
  }
  list() {
    const { s } = this, full = s.themes.length >= 10;
    const opt = (id, name, x) => `<button class="ot-opt" role="option" data-a="${x?.fix ? "" : "use"}" data-v="${id}" data-k="o-${id}" aria-selected="${s.used === id}" ${x?.fix ? 'aria-disabled="true"' : ""} title="${esc(name)}"><span class="ell">${esc(name)}</span>${x?.fix ? `<span class="bdg warn">${T("Needs a fix")}</span>` : ""}${s.used === id ? I("checkmark", "sm") : ""}</button>`;
    return `<div class="ot-pop" data-pop role="listbox" aria-label="${T("Theme")}"><div class="ot-g">${T("My themes")}</div>
      ${s.themes.length ? s.themes.map((x) => opt(x.id, x.name, x)).join("") : `<div class="ot-no">${T("No themes added")}</div>`}
      <button class="ot-opt" role="option" aria-selected="false" data-a="${full ? "" : "add"}" data-k="add" ${full ? 'aria-disabled="true" aria-describedby="why"' : ""}>${I("add", "sm")}<span>${T("Add theme…")}</span></button>${full ? `<div class="ot-no cap" id="why">${T("You can keep 10 themes. Remove one first.")}</div>` : ""}
      <div class="ot-hr"></div><div class="ot-g">${T("Built in")}</div>${LOOK_NAMES.map(([id, n]) => opt(id, T(n))).join("")}</div>`;
  }
  menu() {
    const it = (a, icon, l, cls = "") => `<button class="mi ${cls}" role="menuitem" data-a="${a}" data-v="${this.s.menu}" data-k="i-${a}">${I(icon)}<span>${T(l)}</span></button>`;
    return `<div class="menu ot-menu" data-menu role="menu">${it("rename", "edit", "Rename…")}${it("replace", "arrow-upload", "Replace file…")}${it("download", "arrow-download", "Download")}<div class="ms"></div>${it("remove", "delete", "Remove…", "danger")}</div>`;
  }
  msg(cls, icon, title, text, details) {
    return `<div class="ot-msg ${cls}" role="${cls === "bad" ? "alert" : "status"}">${I(icon, "", true)}<div class="mt"><b>${title}</b>${text ? `<span>${text}</span>` : ""}${details ? `<details ${this.s.details ? "open" : ""}><summary data-k="details">${T("Details")}</summary><ul>${details.map(([code, l]) => `<li>${l}${code ? ` · <code>${code}</code>` : ""}</li>`).join("")}</ul></details>` : ""}</div></div>`;
  }
  nameField(d) {
    return `<div class="fd"><label>${T("Name")}</label><input class="ot-in${d.err ? " bad" : ""}" data-k="name" value="${esc(d.name)}" title="${esc(d.name)}" aria-label="${T("Name")}" ${d.err ? 'aria-invalid="true" aria-describedby="nerr"' : ""} spellcheck="false">${d.err ? `<span class="cap er" id="nerr">${I("error-circle")}${T(d.err)}</span>` : ""}</div>`;
  }
  // Empty: one large target that also takes a dropped file. Chosen: a quiet card with the file's name, size and Change.
  fileField(d, file, fail) {
    const bad = fail || d.need ? " bad" : "";
    const box = file
      ? `<div class="ot-card${bad}" data-drop><span class="fic">${I("document")}</span><span class="ft"><b class="ell" title="${file}">${file}</b><span class="cap">${SIZES[d.kind] ?? "1.2 KB"}</span></span><button class="b sm" data-a="pick" data-k="file" aria-label="${T("Change file, {file} is chosen", { file })}">${T("Change")}</button></div>`
      : `<button class="ot-drop${bad}" data-a="pick" data-k="file" data-drop><span class="fic">${I("arrow-upload")}</span><span class="dt">${T("Drop a theme file here, or {choose}", { choose: `<u>${T("choose a file")}</u>` })}</span><span class="cap">${T("A .json file from Theme Studio, up to 128 KB")}</span></button>`;
    return `<div class="fd"><span class="lb">${T("Theme file")}</span>${box}${d.need ? `<span class="cap er">${I("error-circle")}${T("Choose a theme file")}</span>` : ""}</div>`;
  }
  addSheet() {
    const d = this.s.sheet, kind = d.kind, file = kind ? FILES[kind] : null, fail = FAILS[kind], title = d.id ? T("Replace the file of {name}", { name: esc(middle(d.old)) }) : T("Add theme");
    const body = [this.fileField(d, file, fail)];
    if (fail) body.push(this.msg("bad", "error-circle", T("Unable to add {file}", { file }), T(fail[0]), fail[1]?.()));
    if (file && !fail && !d.id) body.push(this.nameField(d));
    if (kind === "left") body.push(this.msg("info", "info", T("Some parts will be left out"), T("Mightyconsole cannot use them. The rest of the theme is kept."), LEFT_OUT()));
    if (kind === "server") body.push(this.msg("bad", "error-circle", T("Unable to save the theme"), T("Try again.")));
    if (kind === "ten") body.push(this.msg("bad", "error-circle", T("Unable to add {file}", { file }), T("You can keep 10 themes. Remove one first.")));
    return `<div class="scrim" data-a="shut"></div><div class="drw" role="dialog" aria-modal="true" aria-label="${title}"><header><h2>${title}</h2><button class="b ib" data-a="shut" data-k="x" aria-label="${T("Close")}">${I("dismiss")}</button></header><div class="bd">${body.join("")}</div><footer><button class="b" data-a="shut" data-k="cancel">${T("Cancel")}</button><button class="b primary" data-a="save" data-k="save">${T(d.id ? "Replace file" : "Add theme")}</button></footer></div>`;
  }
  goesBack() { const { left, prev } = this.s.dlg; return left === 1 ? T("Goes back to {name} in 1 second", { name: esc(this.look(prev)) }) : T("Goes back to {name} in {n} seconds", { name: esc(this.look(prev)), n: left }); }
  opening() { return `${T("Keep this theme?")} ${T("{name} is on this page now.", { name: this.look(this.s.used) })} ${T("Goes back to {name} in {n} seconds", { name: this.look(this.s.dlg.prev), n: this.s.dlg.left })}. [${T("Go back")}]`; }
  dialog() {
    const { s } = this, d = s.dlg, foc = (this.fresh && !this.env.solo) ? " foc" : "";
    const box = (role, title, body, footer, clear) => `<div class="scrim${clear ? " clear" : ""}"></div><div class="ot-dlg" role="${role}" aria-modal="true" aria-labelledby="dt" aria-describedby="dd"><header><h2 id="dt">${title}</h2></header><div class="bd" id="dd">${body}</div><footer>${footer}</footer></div>`;
    if (d.type === "keep") return box("alertdialog", T("Keep this theme?"), `<p>${T("{name} is on this page now.", { name: esc(this.look(s.used)) })}</p><div class="left"><span data-left>${this.goesBack()}</span><span class="bar"><i data-bar style="width:${(d.left / SECONDS) * 100}%"></i></span></div>`, `<button class="b${foc}" data-a="back" data-k="back">${T("Go back")}</button><button class="b primary" data-a="keep" data-k="keep">${T("Keep theme")}</button>`, true);
    const x = s.themes.find((y) => y.id === d.id);
    if (d.type === "rename") return box("dialog", T("Rename theme"), this.nameField(d), `<button class="b" data-a="shut" data-k="cancel">${T("Cancel")}</button><button class="b primary" data-a="dorename" data-k="ok">${T("Rename")}</button>`);
    const vars = { name: esc(x.name), look: T("Byterygon (default)") };
    return box("alertdialog", T("Remove theme {name}?", { name: esc(middle(x.name)) }), `<p>${T(s.used === x.id ? "The page goes back to {look}, and {name} is deleted from the account. Download it first to keep the file." : "{name} is deleted from the account. Download it first to keep the file.", vars)}</p>`, `<button class="b${foc}" data-a="shut" data-k="cancel">${T("Cancel")}</button><button class="b dang" data-a="doremove" data-k="ok">${T("Remove theme")}</button>`);
  }
  topBanner() {
    const { banner, themes } = this.s, look = T("Byterygon (default)"), x = themes.find((y) => y.fix);
    const [cls, icon, title, text] = banner === "fix" ? ["warn", "warning", T("{name} needs a fix", { name: esc(x.name) }), T("Some text would be hard to read with it. {look} is used instead.", { look })] : ["info", "info", T("The theme you used was removed"), T("{look} is used instead.", { look })];
    return `<div class="ot-msg top ${cls}" role="${cls === "warn" ? "alert" : "status"}">${I(icon, "", true)}<div class="mt"><b>${title}</b><span>${text}</span></div><button class="b sm" data-a="tosettings" data-k="tosettings">${T("Open Settings")}</button><button class="b ib sm" data-a="unbanner" aria-label="${T("Close")}">${I("dismiss", "sm")}</button></div>`;
  }

  /* ---------- Drawing ---------- */
  render() {
    const { s, el, env } = this;
    L = env.lang;
    const had = el.contains(document.activeElement) ? document.activeElement : null, k = this.focus ?? had?.dataset.k, at = had?.selectionStart;
    s.scroll = el.querySelector("[data-scroll]")?.scrollTop ?? s.scroll;
    const doc = this.docOf(s.used), d = doc ? derive(doc) : null, attrs = `data-theme="${env.theme}" data-density="${env.density}" lang="${L}"`;
    el.innerHTML = `<div class="mc" ${attrs} ${d ? `data-t="${d.id}"` : ""} ${s.dlg || s.sheet ? "inert" : ""}>${s.banner ? this.topBanner() : ""}${this.shell(s.page === "settings" ? this.settings() : this.streams())}${s.open ? this.list() : ""}${s.menu ? this.menu() : ""}</div>
      <div class="mc over" ${attrs} ${d && s.dlg?.type !== "keep" ? `data-t="${d.id}"` : ""}>${s.sheet ? this.addSheet() : ""}${s.dlg ? this.dialog() : ""}${s.toast ? `<div class="toast" role="status">${I("checkmark-circle", "", true)}<span>${s.toast.text}</span>${s.toast.use ? `<button class="b sm" data-a="use" data-v="${s.toast.use}" data-k="tuse">${T("Use theme")}</button>` : ""}<button class="b ib sm" data-a="untoast" aria-label="${T("Close")}">${I("dismiss", "sm")}</button></div>` : ""}</div>`;
    const sc = el.querySelector("[data-scroll]");
    if (sc) sc.scrollTop = s.scroll;
    this.place();
    if (k && (had || this.focus) && (!this.fresh || env.solo)) {
      const n = el.querySelector(`[data-k="${CSS.escape(k)}"]`);
      n?.focus({ preventScroll: true });
      if (n?.setSelectionRange) { const to = had === null || at == null ? n.value.length : at; n.setSelectionRange(to, to); }
      if (s.open) n?.scrollIntoView?.({ block: "nearest" });
    }
    this.focus = null;
    clearInterval(this.timer);
    if (s.dlg?.type === "keep" && s.dlg.run) this.timer = setInterval(() => this.tick(), 1000);
    env.onDraw?.(this);
  }
  /* The list opens under its field and the menu under its button; both stop at the window's edge. */
  place() {
    const { el, s } = this, box = el.getBoundingClientRect(), k = box.width / el.offsetWidth || 1;
    const rect = (n) => { const r = n.getBoundingClientRect(); return { r: (r.right - box.left) / k, t: (r.top - box.top) / k, b: (r.bottom - box.top) / k }; };
    const pop = el.querySelector("[data-pop]"), menu = el.querySelector("[data-menu]");
    if (pop) { const r = rect(el.querySelector('[data-k="theme"]')); pop.style.cssText = `left:${r.r - pop.offsetWidth}px;top:${r.b + 4}px;max-height:${el.offsetHeight - r.b - 12}px`; }
    if (menu) { const r = rect(el.querySelector(`[data-k="${CSS.escape(`m-${s.menu}`)}"]`)), up = r.b + menu.offsetHeight + 12 > el.offsetHeight; menu.style.cssText = `left:${r.r - menu.offsetWidth}px;top:${up ? r.t - menu.offsetHeight - 4 : r.b + 4}px`; }
  }

  /* ---------- What happens ---------- */
  tick() {
    const d = this.s.dlg;
    L = this.env.lang;
    d.left -= 1;
    if (d.left <= 0) return this.back();
    if (d.left === 10 || d.left === 5) this.say(T("{n} seconds left", { n: d.left }));
    this.el.querySelector("[data-left]").innerHTML = this.goesBack();
    this.el.querySelector("[data-bar]").style.width = `${(d.left / SECONDS) * 100}%`;
    this.env.onDraw?.(this);
  }
  back() {
    const { s } = this, prev = s.dlg.prev;
    Object.assign(s, { used: prev, dlg: null, toast: { text: T("Back to {name}", { name: esc(this.look(prev)) }) } });
    this.say(T("Back to {name}", { name: this.look(prev) }));
    this.go("theme");
  }
  go(k) { this.focus = k; this.fresh = false; this.render(); }
  use(id) {
    const { s } = this, own = s.themes.some((x) => x.id === id);
    Object.assign(s, { open: false, toast: null, page: "settings" });
    if (own && id !== s.used) { s.dlg = { type: "keep", prev: s.used, left: SECONDS, run: true }; s.used = id; this.heard = []; this.say(this.opening()); return this.go("back"); }
    s.used = id;
    this.go("theme");
  }
  check(d, id) {
    const name = d.name.trim();
    d.err = !name ? "Enter a name" : [...name].length > 64 ? "Use at most 64 characters" : this.s.themes.some((x) => x.id !== id && x.name.toLowerCase() === name.toLowerCase()) ? "You already have a theme with this name" : null;
    return !d.err;
  }
  pick(kind) { const d = this.s.sheet; d.kind = kind; d.need = false; d.err = null; d.name = kind === "taken" ? "Shop green" : "Shop blue"; if (kind === "taken") this.check(d); }
  click(e) {
    const n = e.target.closest("[data-a]"), { s } = this;
    L = this.env.lang;
    if (!n || !n.dataset.a) { if ((s.open || s.menu) && !e.target.closest("[data-pop],[data-menu]")) { const k = s.open ? "theme" : `m-${s.menu}`; s.open = false; s.menu = null; this.go(k); } return; }
    const { a, v } = n.dataset, own = s.themes.find((x) => x.id === v);
    this.fresh = false;
    if (a !== "untoast" && a !== "use") s.toast = null;
    ({
      open: () => { s.open = !s.open; s.menu = null; this.go(s.open ? `o-${s.used}` : "theme"); },
      exp: () => { s.exp = !s.exp; s.open = false; this.go("exp"); },
      menu: () => { s.menu = s.menu === v ? null : v; s.open = false; this.go(s.menu ? "i-rename" : `m-${v}`); },
      use: () => this.use(v),
      add: () => { s.open = false; s.sheet = { kind: null, name: "" }; this.go("file"); },
      pick: () => { this.pick(s.sheet.kind && !FAILS[s.sheet.kind] ? s.sheet.kind : "good"); this.go(s.sheet.id ? "save" : "name"); },
      shut: () => { const back = s.sheet?.id ?? s.dlg?.id; s.sheet = s.dlg = null; this.go(back ? `m-${back}` : "theme"); },
      save: () => {
        const d = s.sheet;
        if (!d.kind || FAILS[d.kind]) { d.need = !d.kind; return this.go("file"); }
        if (d.id) { const x = s.themes.find((y) => y.id === d.id); x.fix = false; s.sheet = null; s.toast = { text: T("File replaced"), use: s.used === x.id ? null : x.id }; return this.go(`m-${x.id}`); }
        if (d.kind === "server" || d.kind === "ten") return this.go("save");
        if (!this.check(d)) return this.go("name");
        const id = `n${s.themes.length}`;
        s.themes.push({ id, name: d.name.trim(), doc: "blue" });
        s.sheet = null;
        s.toast = { text: T(d.kind === "left" ? "Theme added. Some parts were left out." : "Theme added"), use: id };
        this.go("theme");
      },
      back: () => this.back(),
      keep: () => { s.dlg = null; this.go("theme"); },
      rename: () => { s.menu = null; s.dlg = { type: "rename", id: v, name: own.name }; this.go("name"); },
      replace: () => { s.menu = null; s.sheet = { kind: null, name: "", id: v, old: own.name }; this.go("file"); },
      download: () => { s.menu = null; s.toast = { text: T("Downloaded {file}", { file: esc(middle(fileOf(own.name), 44)) }) }; this.go(`m-${v}`); },
      remove: () => { s.menu = null; s.dlg = { type: "remove", id: v }; this.go("cancel"); },
      dorename: () => { const d = s.dlg; if (!this.check(d, d.id)) return this.go("name"); s.themes.find((x) => x.id === d.id).name = d.name.trim(); s.dlg = null; this.go(`m-${d.id}`); },
      doremove: () => { const { id } = s.dlg; s.themes = s.themes.filter((x) => x.id !== id); if (s.used === id) s.used = "default"; s.dlg = null; this.go(s.themes.length ? "exp" : "theme"); },
      tosettings: () => { Object.assign(s, { page: "settings", exp: s.themes.length > 0, banner: null }); this.go(s.themes.length ? "exp" : "theme"); },
      unbanner: () => { s.banner = null; this.render(); },
      untoast: () => { s.toast = null; this.go("theme"); },
    })[a]?.();
  }
  key(e) {
    const { s, el } = this, modal = s.dlg || s.sheet;
    L = this.env.lang;
    if (e.key === "Escape" && (modal || s.open || s.menu)) {
      e.preventDefault();
      if (s.dlg?.type === "keep") return this.back();
      const k = s.open ? "theme" : s.menu ? `m-${s.menu}` : (s.dlg?.id ?? s.sheet?.id) ? `m-${s.dlg?.id ?? s.sheet.id}` : "theme";
      Object.assign(s, { open: false, menu: null, dlg: null, sheet: null });
      return this.go(k);
    }
    if (e.key === "Enter" && e.target.dataset.k === "name") { e.preventDefault(); return el.querySelector(s.dlg ? '[data-a="dorename"]' : '[data-a="save"]').click(); }
    if (modal && e.key === "Tab") {
      const all = [...el.querySelectorAll(".over :is(button, input, summary)")], i = all.indexOf(document.activeElement);
      if (e.shiftKey ? i <= 0 : i === all.length - 1) { e.preventDefault(); all.at(e.shiftKey ? -1 : 0).focus(); }
    }
    if ((s.open || s.menu) && ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      const all = [...el.querySelectorAll("[data-pop] .ot-opt, [data-menu] .mi")], i = all.indexOf(document.activeElement);
      all.at(e.key === "Home" ? 0 : e.key === "End" ? -1 : (i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length).focus();
    }
    if ((s.open || s.menu) && e.key === "Tab") { s.open = false; s.menu = null; this.go("theme"); }
  }
}
</script>
