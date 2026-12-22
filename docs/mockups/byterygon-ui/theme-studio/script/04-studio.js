<script>
"use strict";
/* The proposed Studio: one class per frame, all of them live. */
/* The ready colours have names: a code says nothing to a person who cannot see it. */
const HUES = ["pink red", "orange", "amber", "olive", "green", "emerald", "teal", "sky blue", "blue", "violet", "purple", "pink"];
const STRENGTHS = ["Soft", "Medium", "Strong"];
const QUICK_NAMES = ["Blue", "Violet", "Purple", "Pink", "Red", "Orange", "Green", "Teal"];
/* Eight ready colours, as the engine shows them, so the code beside the swatch is the colour seen. */
const QUICK = ["#2b69e4", "#6d5bd0", "#a13fb0", "#c22f6b", "#c8372d", "#b45309", "#1f8a4c", "#0e7c86"].map((c, i) => (i ? Read.main(Edit.main(BASES.default, c)) : c));
const GREEN_HEX = QUICK[6];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const MIN_SAMPLE = 760;
const focusable = (n) => [...n.querySelectorAll("button, input, textarea, [tabindex='0']")].filter((x) => !x.disabled && x.getClientRects().length);

class Studio {
  constructor(el, init = {}) {
    this.el = el;
    this.w = init.w; this.h = init.h;
    const base = init.base ?? "default";
    this.s = {
      screen: "edit", base, doc: clone(BASES[base]), typed: null, name: `${BY.PRESET_LABELS[base]} copy`,
      past: [], future: [], sample: "table", cmp: "one", mode: null, adv: false, advTab: "colours", open: null, token: null, query: "", tier: "semantic", edited: false, checkMode: "light", passing: false,
      pop: null, dlg: null, use: "app", format: "css", toast: null, mine: [], id: null, keep: false, hexBad: null, bad: null, storage: true, long: false, rules: false, mark: null, lang: "en", chrome: "light", ...init.state,
    };
    if (init.edit) this.s.doc = init.edit(this.s.doc, BASES[base]);
    this.s.mode ??= Read.opens(this.s.doc);
    this.s.keep ||= !!this.s.baseName || !!init.state?.name;
    this.ids = 0;
    for (const m of this.s.mine) m.id = ++this.ids;
    this.was = { dlg: this.s.dlg, pop: this.s.pop };
    this.timed = this.s.toast; // a frame that starts with a message keeps it
    el.tabIndex = -1;
    el.addEventListener("click", (e) => this.click(e));
    el.addEventListener("input", (e) => this.input(e));
    el.addEventListener("change", (e) => this.change(e));
    el.addEventListener("keydown", (e) => this.key(e));
    el.addEventListener("pointerdown", (e) => { this.down = true; this.plane(e); });
    /* Leaving a field by pressing a button: the button must still be there for its click. */
    addEventListener("pointerup", () => { this.down = false; setTimeout(() => { if (this.later) this.render(); }); });
    this.watchRules();
    this.render();
  }
  get base() { return this.s.baseDoc ?? BASES[this.s.base]; }
  baseName() { return this.s.baseName ?? lookName(this.s.base); }

  /* ---------- Edits and history ---------- */
  commit(doc, what, typed = this.s.typed) {
    const s = this.s;
    if (same(doc, s.doc) && typed === s.typed) return;
    s.past.push({ doc: s.doc, typed: s.typed, mode: s.mode, what });
    if (Read.opens(doc) !== Read.opens(s.doc)) s.mode = Read.opens(doc);
    s.future = []; s.doc = doc; s.typed = typed; s.toast = null;
  }
  step(from, to) {
    const s = this.s, last = s[from].pop();
    if (!last) return;
    s[to].push({ doc: s.doc, typed: s.typed, mode: s.mode, what: last.what });
    if (Read.opens(last.doc) !== Read.opens(s.doc)) s.mode = last.mode ?? Read.opens(last.doc);
    s.doc = last.doc; s.typed = last.typed; s.toast = s.hexBad = s.bad = null;
  }
  setMain(text, exact = false) {
    const p = BY.parseColor(text);
    if (!p) return false;
    const hex = BY.oklchToHex(p), follow = Read.tone(this.s.doc, this.base) === "main";
    let doc = exact ? Edit.main(this.s.doc, hex, true) : pickMain(this.s.doc, hex);
    if (follow) doc = Edit.tone(doc, "main", this.base);
    this.commit(doc, t("Main colour"), hex);
    this.s.hexBad = null;
    return true;
  }
  /** Something worth keeping: a new name, a theme that was opened, or a difference from what is kept or started from. */
  get dirty() { const { s } = this, kept = s.mine.find((m) => m.id === s.id); return s.keep || !same(s.doc, kept?.doc ?? this.base); }
  /** "Byterygon copy", then "Byterygon copy 2": a new theme never takes a name in use. */
  freshName(name, id = null) {
    const plain = (x) => x.trim().toLocaleLowerCase(), taken = new Set(this.s.mine.filter((m) => m.id !== id).map((m) => plain(m.name)));
    /* After "Shop green 2" comes "Shop green 3". */
    const [, stem, at] = /^(.*\S) ([2-9])$/.exec(name) ?? [0, name, 1];
    let out = name;
    for (let n = Number(at) + 1; taken.has(plain(out)); n += 1) out = `${stem} ${n}`;
    return out;
  }

  /* ---------- Drawing ---------- */
  render() {
    this.later = false;
    LANG = this.s.lang;
    const active = document.activeElement?.closest?.("[data-k]");
    const k = active && this.el.contains(active) ? active.dataset.k : null;
    const inside = this.el.contains(document.activeElement);
    const tops = [...this.el.querySelectorAll("[data-scroll]")].map((n) => [n.dataset.scroll, n.scrollTop]);
    const { s } = this;
    this.el.innerHTML = `<div class="win ${this.w >= 1600 ? "big" : ""}" data-theme="${s.chrome}" data-density="${s.density ?? "comfortable"}">${s.screen === "start" ? this.start() : s.screen === "mc" ? this.mightyconsole() : this.edit()}${this.overlay()}</div>`;
    for (const [n, top] of tops) { const x = this.el.querySelector(`[data-scroll="${n}"]`); if (x) x.scrollTop = top; }
    if (k) this.el.querySelector(`[data-k="${CSS.escape(k)}"]`)?.focus({ preventScroll: true });
    /* The control is gone or cannot be used now: the frame keeps the keyboard. */
    this.focusLayer(inside);
    if (inside && !this.el.contains(document.activeElement)) this.el.focus({ preventScroll: true });
    this.hideToast();
    this.paintPlane();
    this.fitThumbs();
    this.fitStage();
    this.placeHint();
    this.placeMarks();
  }
  /** A dialog or a popup takes the keyboard when it opens and gives it back when it closes. */
  focusLayer(inside) {
    const { s } = this, layer = this.el.querySelector(".dlg[aria-modal], .colpop, .look .menu");
    if (s.dlg) for (const n of this.el.firstElementChild.children) n.inert = !n.matches(".scrim, .toast");
    const opened = (s.dlg && s.dlg !== this.was.dlg) || (s.pop && s.pop !== this.was.pop), closed = (this.was.dlg && !s.dlg) || (this.was.pop && !s.pop);
    this.was = { dlg: s.dlg, pop: s.pop };
    const first = layer && (layer.querySelector(".body :is(button, input, textarea):not(:disabled)") ?? focusable(layer)[0]);
    if (layer && (opened || (inside && s.dlg && !layer.contains(document.activeElement)))) first?.focus({ preventScroll: true });
    else if (closed && inside && this.trigger && (document.activeElement === document.body || document.activeElement === this.el)) this.el.querySelector(`[data-k="${CSS.escape(this.trigger)}"]`)?.focus({ preventScroll: true });
  }
  /** A message goes after 10 seconds, unless the keyboard is on it. */
  hideToast() {
    const { toast } = this.s;
    if (!toast || toast === this.timed) return;
    this.timed = toast;
    const go = () => {
      const n = this.el.querySelector(".toast");
      if (this.s.toast !== toast) return;
      if (n?.contains(document.activeElement)) return void setTimeout(go, 2000);
      this.s.toast = null; n?.remove();
    };
    setTimeout(go, 10000);
  }
  seg(action, value, options, { label, small = false, full = false } = {}) {
    return `<div class="tg ${small ? "sm" : ""}" role="group" aria-label="${esc(label)}" ${full ? 'style="display:flex"' : ""}>${options.map(([v, l]) => `<button type="button" data-a="${action}" data-v="${v}" data-k="${action}-${v}" aria-pressed="${v === value}">${esc(l)}</button>`).join("")}</div>`;
  }

  /* The start: every look drawn by its own theme, in the scheme it opens in. */
  start() {
    const { s } = this;
    const card = (doc, mode, title, line, action, extra = "") => `<article class="look"><div class="shot" data-thumb data-mode="${mode}">${sample("table", doc, mode, { w: MIN_SAMPLE, h: 420, k: 0.38 })}</div>
      <div class="meta"><div class="col grow"><span class="strong ell" title="${esc(title)}">${esc(title)}</span><span class="cap mut ell" title="${esc(t(line))}">${esc(t(line))}</span></div>${extra}${action}</div></article>`;
    const mine = s.mine.length
      ? `<section class="col" style="gap:10px"><span class="strong">${t("My themes")}</span><div class="grid">${s.mine.map((m, i) => card(m.doc, Read.opens(m.doc), m.name, m.when, `<button class="btn sec sm" data-a="openmine" data-v="${i}" data-k="om${i}">${t("Open")}</button>`, `<button class="ib sm" data-a="menu" data-v="${i}" data-k="mm${i}" aria-label="More actions for ${esc(m.name)}">${ic("more-horizontal")}</button>${s.pop === `menu${i}` ? `<div class="pop menu" style="position:absolute;right:8px;bottom:42px;z-index:5"><button data-a="dup" data-v="${i}">${ic("copy")}Duplicate</button><button data-a="downmine" data-v="${i}">${ic("arrow-download")}Download theme file</button><hr><button data-a="del" data-v="${i}" class="c-bad">${ic("delete")}Delete</button></div>` : ""}`)).join("")}</div></section>`
      : "";
    return `<div class="top"><span class="sub1">Theme Studio</span><button class="btn sec sp" data-a="dlg" data-v="open" data-k="openfile">${t("Open a theme file or link…")}</button></div>
      ${s.storage ? "" : this.noStorage()}
      <div class="start" data-scroll="start"><div class="col"><h1 class="sub1">${t("Choose a look to start from")}</h1><span class="mut">${t("Everything can be changed later")}</span></div>
      ${mine}<section class="col" style="gap:10px">${mine ? `<span class="strong">${t("Built-in looks")}</span>` : ""}<div class="grid">${Object.keys(BY.PRESET_LABELS).map((id) => card(BASES[id], Read.opens(BASES[id]), lookName(id), t(LOOKS[id]), `<button class="btn sec sm" data-a="use" data-v="${id}" data-k="use-${id}" aria-label="${t("Use this one")}: ${lookName(id)}">${t("Use this one")}</button>`)).join("")}</div></section></div>`;
  }
  noStorage() {
    return `<div class="alert warn" style="margin:12px 16px 0">${ic("warning-f", "c-warn")}<div class="grow"><b class="strong">This browser cannot keep themes.</b> ${this.s.screen === "edit" ? "Download the theme file before closing the page." : "A theme made here is lost when the page closes, unless its file is downloaded."}</div>${this.s.screen === "edit" ? `<button class="btn sec sm" data-a="download" data-v="theme">Download theme file</button>` : ""}</div>`;
  }
  fitThumbs() {
    for (const shot of this.el.querySelectorAll("[data-thumb]")) {
      const smp = shot.querySelector(".smp"), k = shot.clientWidth / MIN_SAMPLE;
      smp.style.transform = `scale(${k})`;
      smp.style.height = `${Math.ceil(shot.clientHeight / k)}px`;
    }
  }

  /** The samples take their size from the box they are in, never from a guess. */
  fitStage() {
    let scale = 1;
    for (const box of this.el.querySelectorAll(".box")) {
      const smp = box.querySelector(".smp"), w = box.clientWidth, h = box.clientHeight, wide = Math.max(w, MIN_SAMPLE);
      scale = w / wide;
      smp.style.cssText = `width:${wide}px;height:${h / scale}px;transform:scale(${scale})`;
    }
    const note = this.el.querySelector("[data-scale]");
    if (note) note.textContent = scale < 0.995 ? t("Shown at {n} %", { n: Math.round(scale * 100) }) : "";
  }

  edit() {
    const { s } = this;
    const undo = s.past.at(-1), redo = s.future.at(-1);
    return `<div class="top"><button class="btn sub" data-a="start" data-k="start" style="padding-inline:8px">${ic("chevron-left")}${t("Themes")}</button>
        <input class="inp name" data-c="name" data-k="name" aria-label="${t("Theme name")}" value="${esc(s.name)}" title="${esc(s.name)}">
        <span class="cap mut row" style="gap:4px;flex:none">${!s.storage ? `${ic("warning-f", "c-warn")}${t("Not kept")}` : this.dirty || s.id ? `${ic("checkmark")}${t("Kept in this browser")}` : ""}</span>
        <button class="ib sp" data-a="undo" data-k="undo" ${undo ? "" : "disabled"} aria-label="${t("Undo")}" title="${t("Undo")}${undo ? `: ${esc(t(undo.what))}` : ""} (Ctrl+Z)">${ic("arrow-undo", "lg")}</button>
        <button class="ib" data-a="redo" data-k="redo" ${redo ? "" : "disabled"} aria-label="${t("Redo")}" title="${t("Redo")}${redo ? `: ${esc(t(redo.what))}` : ""} (Ctrl+Shift+Z)">${ic("arrow-redo", "lg")}</button>
        <span class="row" style="gap:8px;margin-inline:6px;flex:none"><span id="adv-l">${t("Advanced")}</span><button class="sw" role="switch" data-a="adv" data-k="adv" aria-checked="${s.adv}" aria-label="${t("Advanced")}"></button></span>
        <button class="btn pri" data-a="dlg" data-v="use" data-k="usebtn">${t("Use this theme…")}</button></div>
      ${s.storage ? "" : this.noStorage()}
      <div class="body2"><aside class="panel ${s.adv ? "adv" : ""}" aria-label="Theme settings">${s.adv ? this.advanced() : this.basic()}<div class="foot" data-foot>${this.foot()}</div></aside><section class="view" aria-label="${t("Preview")}">${this.preview()}</section></div>`;
  }

  /* The basic panel. */
  basic() {
    const { s, base } = this, { doc } = s;
    const main = Read.main(doc), tone = Read.tone(doc, base), font = Read.font(doc);
    const own = base.seeds?.colors?.neutral, plain = own && !own.chroma && !own.tint;
    const changed = {
      main: !same(doc.seeds?.colors?.brand, base.seeds?.colors?.brand), tone: tone !== "own", corners: Read.corners(doc) !== Read.corners(base),
      size: Read.size(doc) !== Read.size(base), font: font !== Read.font(base), spacing: Read.spacing(doc) !== Read.spacing(base), opens: Read.opens(doc) !== Read.opens(base),
    };
    /* The guidelines have no rule that helps to choose corners, text size, font or light and dark: those have no hint. */
    const hints = { main: "main-colour", tone: "background", spacing: "dense" };
    const hd = (key, label, value = "") => `<div class="hd"><span id="l-${key}">${t(label)}</span>${value !== "" ? `<span class="mut num" data-out="${key}">${value}</span>` : ""}${hints[key] ? this.hint(hints[key], t(label)) : ""}${changed[key] ? `<button class="ib sm sp" data-a="reset1" data-v="${key}" data-k="r-${key}" aria-label="${t("Reset")}: ${t(label)}" title="${t("Reset")}: ${t(label)}">${ic("arrow-counterclockwise")}</button>` : ""}</div>`;
    const range = (key, min, max, value) => `<input class="rng" type="range" min="${min}" max="${max}" step="1" value="${value}" data-r="${key}" data-k="rng-${key}" aria-labelledby="l-${key}" style="--p:${((value - min) / (max - min)) * 100}%">`;
    const swatch = (id) => { const d = derive(id === "own" ? { ...doc, seeds: { ...doc.seeds, colors: { ...doc.seeds.colors, neutral: own } } } : Edit.tone(doc, id, base)); const m = s.mode; return `linear-gradient(90deg, ${tokenHex(d, "color.bg.canvas", m)} 0 34%, ${tokenHex(d, "color.bg.inset", m)} 34% 67%, ${tokenHex(d, "color.neutral.9", m)} 67%)`; };
    const tones = [...(plain ? [] : [["own", t("Original")]]), ["grey", t("Grey")], ["cool", t("Cool")], ["warm", t("Warm")], ["main", t("Tinted")]];
    return `<div class="scroll" data-scroll="panel">
      <div class="from"><i class="dot" style="background:${Read.main(base)}"></i><div class="col grow"><span class="cap mut">${t("Started from")}</span><span class="strong ell" title="${esc(this.baseName())}">${esc(this.baseName())}</span></div><button class="btn sec sm" data-a="reset" data-k="reset" ${same(doc, base) ? "disabled" : ""}>${t("Reset")}</button></div>
      <div class="ctlx">${hd("main", "Main colour")}<div class="row"><button class="swt" data-a="pop" data-v="colour" data-k="swatch" data-bg style="background:${main}" aria-label="${t("More colours…")}"></button><input class="inp mono" style="width:104px" data-c="hex" data-k="hex" value="${esc(s.hexBad ?? s.typed ?? main)}" aria-labelledby="l-main" ${s.hexBad === null ? "" : 'aria-invalid="true" aria-describedby="hexerr"'} spellcheck="false"><button class="btn sub sm" data-a="pop" data-v="colour" data-k="more">${t("More colours…")}</button></div>
        ${s.hexBad !== null ? this.hexError("hexerr") : `${this.shownAs(main)}${!this.shownAs(main) || nearRed(doc) ? mainLine(doc) : ""}`}
        <div class="sws" role="group" aria-label="${t("Main colour")}">${QUICK.map((c, i) => `<button data-a="main" data-v="${c}" data-k="q${c}" aria-label="${t(QUICK_NAMES[i])}" title="${t(QUICK_NAMES[i])}" aria-pressed="${(s.typed ?? main) === c}" style="background:${c}"></button>`).join("")}</div></div>
      <div class="ctlx">${hd("tone", "Background tone")}<div class="tiles" role="group" aria-labelledby="l-tone">${tones.map(([id, l]) => `<button class="tile" data-a="tone" data-v="${id}" data-k="tone-${id}" aria-pressed="${id === tone || (plain && tone === "own" && id === "grey")}"><i style="background:${swatch(id)}"></i><span class="cap">${l}</span></button>`).join("")}</div></div>
      <div class="ctlx">${hd("corners", "Corners", `${Read.corners(doc)} px`)}${range("corners", 0, 16, Read.corners(doc))}</div>
      <div class="ctlx">${hd("size", "Text size", `${Read.size(doc)} px`)}${range("size", 11, 18, Read.size(doc))}</div>
      <div class="ctlx">${hd("font", "Font")}${this.seg("font", font, [["system", t("System")], ["inter", "Inter"], ["code", t("Code style")]], { label: t("Font"), full: true })}</div>
      <div class="ctlx inl">${hd("spacing", "Spacing")}${this.seg("spacing", Read.spacing(doc), [["comfortable", t("Comfortable")], ["compact", t("Compact")]], { label: t("Spacing"), full: true })}</div>
      <div class="ctlx inl">${hd("opens", "Opens in")}${this.seg("opens", Read.opens(doc), [["light", t("Light")], ["dark", t("Dark")]], { label: t("Opens in"), full: true })}</div>
    </div>`;
  }
  hexError(id) { return `<span class="cap err" id="${id}" role="alert">${ic("error-circle-f")}${t("Should be a colour code such as #2b69e4")}</span>`; }
  /** The entered colour is not the one shown: what is shown, and why. */
  moved(main) { const { typed } = this.s; return !!typed && !hexClose(typed, main); }
  shownAs(main) {
    const shade = this.moved(main) ? null : shadeOf(this.s.doc);
    if (shade) return `<span class="cap mut row" style="gap:6px"><i class="dot" style="background:${shade}"></i>${t("Kept on buttons. In light, outlines use {c}", { c: shade })}</span>`;
    if (!this.moved(main)) return "";
    return `<span class="cap mut row" style="gap:6px"><i class="dot" style="background:${main}"></i>${t(this.isClosest(main) ? "Shown as {c}, the closest a theme can have" : "Shown as {c} so text on it is readable", { c: main })}</span>`;
  }
  /** A few colours the engine cannot give exactly (near black, white, #000080): then there is nothing to offer. */
  isClosest(main) { const { typed, doc } = this.s; return !this.canBeExact() && hexClose(main, Read.main(Edit.main(doc, typed, true))); }
  canBeExact() { const { typed, doc } = this.s; return !!typed && hexClose(typed, Read.main(Edit.main(doc, typed, true))); }
  foot() {
    const { s } = this, groups = hardToRead(derive(s.doc));
    if (groups.length === 0) return `<div class="row" role="status">${ic("checkmark-circle-f", "lg c-ok")}<div class="col"><span class="strong">${checkLine(groups)}</span><span class="cap mut">${t("Checked in light and dark")}</span></div></div>`;
    return `<div class="row" role="status" style="align-items:flex-start">${ic("error-circle-f", "lg c-bad")}<div class="col"><span class="strong">${checkLine(groups)}</span><span class="cap mut">${checkWhere(groups)}</span></div></div><div class="row"><button class="btn sec sm" data-a="readable" data-k="readable">${t("Make readable")}</button><button class="btn sub sm" data-a="dlg" data-v="checks" data-k="showchecks">${t("Show")}</button></div>`;
  }

  /* The preview. */
  preview() {
    const { s } = this;
    const board = s.sample === "swatches";
    const tabs = `<div class="tabs" role="tablist" aria-label="${t("Sample screens")}">${SAMPLES.map(([id, l]) => `<button class="tab" role="tab" data-a="sample" data-v="${id}" data-k="s-${id}" aria-selected="${s.sample === id}">${t(l)}</button>`).join("")}</div>`;
    const pane = (doc, mode, label, role) => `<div class="pane">${label ? `<span class="cap strong ell">${esc(label)}</span>` : ""}<div class="box">${sample(s.sample, doc, mode, { w: MIN_SAMPLE, h: 400, long: s.long, role })}</div></div>`;
    const panes = board ? "" : s.cmp === "schemes" ? pane(s.doc, "light", t("Light"), "now") + pane(s.doc, "dark", t("Dark"), "now")
      : s.cmp === "changes" ? pane(this.base, s.mode, t("Before, {name}", { name: this.baseName() }), "") + pane(s.doc, s.mode, t("After"), "now") : pane(s.doc, s.mode, "", "now");
    return `${tabs}<div class="bar">${this.seg("cmp", s.cmp, [["one", t("One screen")], ["schemes", t("Light and dark")], ["changes", t("Before and after")]], { label: t("Preview"), small: true })}
      ${s.cmp === "schemes" && !board ? "" : this.seg("mode", s.mode, [["light", t("Light")], ["dark", t("Dark")]], { label: t("Light and dark"), small: true })}
      ${board ? "" : this.rulesSwitch()}<span class="cap mut" data-scale></span>
      <span class="sp row">${s.adv ? `<button class="btn sub sm" data-a="sample" data-v="swatches" data-k="s-swatches" aria-pressed="${board}">Swatches</button>` : ""}<button class="btn sub sm" data-a="sample" data-v="components" data-k="s-components" aria-pressed="${s.sample === "components"}">${t("All components")}</button></span></div>${board ? "" : this.rulesNote()}
      ${board ? `<div class="stage scrolly" data-scroll="board">${this.swatches()}</div>` : `<div class="stage">${panes}</div>`}`;
  }

  /* ---------- Events ---------- */
  click(e) {
    const b = e.target.closest("[data-a]"), mark = e.target.closest(".mark");
    const { s } = this;
    if (mark) { /* Enter and Space have no press before the click. */
      const close = e.detail === 0 ? s.mark === mark.dataset.rule : this.wasOpen;
      this.shut = close ? mark : null; this.closed = close;
      return this.openMark(close ? null : mark.dataset.rule, mark);
    }
    if (!b) {
      if (s.pop && !e.target.closest(".pop, .rulecard")) { s.pop = null; this.render(); }
      else if (this.later) this.render();
      return;
    }
    if (b.disabled) return;
    const v = b.dataset.v, a = b.dataset.a;
    const keepPop = ["main", "pop", "menu", "exact"].includes(a);
    if (!keepPop) s.pop = null;
    if ((a === "dlg" && v) || ((a === "pop" || a === "menu") && !s.pop)) this.trigger = b.dataset.k ?? null;
    const acts = {
      use: () => { Object.assign(s, { baseDoc: null, baseName: null, id: null, keep: false, hexBad: null, bad: null, screen: "edit", base: v, doc: clone(BASES[v]), typed: null, name: this.freshName(t("{name} copy", { name: lookName(v) })), past: [], future: [], mode: Read.opens(BASES[v]), sample: "table", cmp: "one" }); },
      start: () => { if (s.storage && this.dirty) this.keep(); s.screen = "start"; s.toast = null; },
      undo: () => this.step("past", "future"), redo: () => this.step("future", "past"),
      reset: () => { this.commit(clone(this.base), t("Reset"), null); s.hexBad = s.bad = null; s.toast = { text: t("Reset to {name}", { name: this.baseName() }), undo: true }; },
      reset1: () => { if (v === "main") s.hexBad = null; this.commit(this.resetOne(v), t("Reset"), v === "main" ? null : s.typed); },
      main: () => this.setMain(v), exact: () => this.setMain(s.typed, true),
      tone: () => this.commit(Edit.tone(s.doc, v, this.base), t("Background tone")),
      font: () => this.commit(Edit.font(s.doc, v), t("Font")), spacing: () => this.commit(Edit.spacing(s.doc, v), t("Spacing")),
      opens: () => { this.commit(Edit.opens(s.doc, v), t("Opens in")); },
      pop: () => { s.pop = s.pop === v ? null : v; }, menu: () => { s.pop = s.pop === `menu${v}` ? null : `menu${v}`; },
      adv: () => { s.adv = !s.adv; if (s.sample === "swatches") s.sample = "table"; },
      rules: () => { s.rules = !s.rules; s.mark = null; }, sample: () => { s.sample = v; s.mark = null; }, cmp: () => { s.cmp = v; if (s.sample === "swatches") s.sample = "table"; }, mode: () => { s.mode = v; },
      dlg: () => { s.dlg = v || null; s.toast = null; if (v === "use") this.makeLink(); },
      readable: () => { const doc = madeReadable(s.doc); this.commit(doc, t("Make readable")); s.dlg = s.dlg === "use" ? "use" : null; s.toast = { text: t("Text is easy to read"), undo: true }; if (s.dlg) this.makeLink(); },
      usetab: () => { s.use = v; }, format: () => { s.format = v; },
      download: () => this.download(v), copylink: () => this.copy(s.link, "Link copied"), copyfile: () => this.copy(this.fileText(s.format), "Copied"),
      openmine: () => { const m = s.mine[v]; Object.assign(s, { baseDoc: m.baseDoc ?? null, baseName: m.baseName ?? null, id: m.id, screen: "edit", base: m.base, doc: clone(m.doc), name: m.name, typed: m.typed ?? null, hexBad: null, bad: null, past: [], future: [], sample: "table", cmp: "one", mode: Read.opens(m.doc), keep: false }); },
      dup: () => { const m = s.mine[v]; s.mine.splice(Number(v) + 1, 0, { ...clone(m), id: ++this.ids, name: this.freshName(t("{name} copy", { name: m.name })), when: t("Changed now") }); },
      downmine: () => this.download("theme", s.mine[v]),
      del: () => { const [m] = s.mine.splice(v, 1); s.toast = { text: t("{name} deleted", { name: m.name }), back: { m, v: Number(v) } }; },
      unmine: () => { const { m, v: at } = s.toast.back; s.mine.splice(at, 0, { ...m, name: this.freshName(m.name) }); s.toast = null; },
      toastundo: () => { this.step("past", "future"); }, toast: () => { s.toast = null; },
      openok: () => this.openText(),
      ...this.advancedActions(v),
    };
    acts[a]?.();
    this.render();
  }
  resetOne(key) {
    const { doc } = this.s, { base } = this, next = key === "main" ? dropShades(doc) : clone(doc);
    const copy = (path) => { const v = base.seeds?.[path]; if (v === undefined) delete next.seeds[path]; else next.seeds[path] = clone(v); };
    const pins = (re) => { for (const k of Object.keys(next.overrides)) if (re.test(k)) delete next.overrides[k]; for (const [k, v] of Object.entries(base.overrides)) if (re.test(k)) next.overrides[k] = clone(v); };
    if (key === "main") { base.seeds?.colors?.brand ? (next.seeds.colors.brand = clone(base.seeds.colors.brand)) : delete next.seeds.colors.brand; pins(/^color\.brand/); }
    if (key === "tone") { next.seeds.colors.neutral = clone(base.seeds.colors.neutral); pins(/^color\.neutral/); }
    if (key === "corners") { copy("radius"); pins(/^radius\./); }
    if (key === "size") copy("fontSize");
    if (key === "font") pins(/^font\.sans$/);
    if (key === "spacing") copy("density");
    if (key === "opens") { copy("colorScheme"); }
    return next;
  }
  /** While a slider or the colour field moves: only the painted theme changes, nothing is redrawn. */
  live(doc) {
    const d = derive(doc);
    for (const n of this.el.querySelectorAll('[data-role="now"]')) { n.dataset.t = d.id; n.dataset.density = d.seeds.density; }
    if (this.s.rules) this.placeMarks();
    const foot = this.el.querySelector("[data-foot]");
    if (foot && !this.s.adv) { const was = this.s.doc; this.s.doc = doc; LANG = this.s.lang; foot.innerHTML = this.foot(); this.s.doc = was; }
  }
  input(e) {
    const r = e.target.dataset.r;
    if (r) {
      const n = Number(e.target.value);
      e.target.style.setProperty("--p", `${((n - e.target.min) / (e.target.max - e.target.min)) * 100}%`);
      const out = this.el.querySelector(`[data-out="${r}"]`);
      if (out) out.textContent = `${n} px`;
      this.live(Edit[r](this.s.doc, n));
    }
    if (e.target.dataset.c === "query") { this.s.query = e.target.value; const at = e.target.selectionStart; this.render(); this.el.querySelector('[data-c="query"]').setSelectionRange(at, at); }
  }
  change(e) {
    const { s } = this, el = e.target, { r, c } = el.dataset;
    if (r) this.commit(Edit[r](s.doc, Number(el.value)), t(r === "corners" ? "Corners" : "Text size"));
    else if (c === "name") { const name = el.value.trim(); if (name && name !== s.name) { s.name = this.freshName(name, s.id); s.keep = true; if (s.name !== name) s.toast = { text: t("{a} is in use, so this theme is {b}", { a: name, b: s.name }) }; } }
    else if (c === "hex") {
      const text = el.value.trim(), code = /^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(text) ? `#${text}` : text;
      s.hexBad = this.setMain(code) ? null : text;
    } else if (c === "opentext") { s.openText = el.value; return; }
    else if (c === "openfile") { const f = el.files[0]; if (f) f.text().then((x) => { Object.assign(s, { openFile: f.name, openFileText: x, openError: null }); this.render(); }); return; }
    else if (!this.advancedChange(el)) return;
    if (this.down) this.later = true; else this.render();
  }
  key(e) {
    const { s } = this;
    if (e.key === "Escape" && s.mark) { e.preventDefault(); this.closed = true; return this.openMark(null); }
    if (e.key === "Escape" && (s.pop || s.dlg)) { s.pop ? (s.pop = null) : (s.dlg = null); e.preventDefault(); return this.render(); }
    const layer = e.key === "Tab" && this.el.querySelector(".dlg[aria-modal], .colpop, .look .menu");
    if (layer) {
      const all = focusable(layer), at = all.indexOf(document.activeElement), last = e.shiftKey ? 0 : all.length - 1;
      if (at === last || at < 0) { e.preventDefault(); all[e.shiftKey ? all.length - 1 : 0]?.focus(); }
    }
    if (e.target.matches("canvas.plane") && /^Arrow/.test(e.key)) this.nudge(e);
    if (e.key === "Enter" && e.target.matches("input.inp")) e.target.blur();
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z" && s.screen === "edit" && !e.target.matches("textarea, input:not([type=range])")) { e.preventDefault(); e.shiftKey ? this.step("future", "past") : this.step("past", "future"); this.render(); }
    if (e.target.role === "tab" && /^Arrow(Left|Right)$/.test(e.key)) { const all = [...e.target.parentElement.children], n = all[(all.indexOf(e.target) + (e.key === "ArrowRight" ? 1 : -1) + all.length) % all.length]; n.focus(); n.click(); }
  }
  /** Arrow keys on the colour field: the next colour, or stronger and weaker. */
  nudge(e) {
    e.preventDefault();
    const p = BY.parseColor(Read.main(this.s.doc)), l = this.planeL(), by = e.shiftKey ? 10 : 2;
    const h = (p.h + (e.key === "ArrowRight" ? by : e.key === "ArrowLeft" ? -by : 0) + 360) % 360, c = Math.max(0.005, p.c + (e.key === "ArrowUp" ? by / 400 : e.key === "ArrowDown" ? -by / 400 : 0));
    this.setMain(BY.oklchToHex({ l, c: Math.min(c, BY.maxChroma(l, h)), h })); this.render();
  }
  /* The colour field: left to right the colours, bottom to top how strong they are. */
  planeL() { return Math.min(0.7, Math.max(0.45, BY.parseColor(Read.main(this.s.doc)).l)); }
  paintPlane() {
    const c = this.el.querySelector("canvas.plane");
    if (!c) return;
    const g = c.getContext("2d"), { width: W, height: H } = c, img = g.createImageData(W, H), l = this.planeL();
    for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
      const h = (x / W) * 360, rgb = BY.oklchToDisplayRgb({ l, c: (1 - y / (H - 1)) * BY.maxChroma(l, h), h }), i = (y * W + x) * 4;
      img.data.set([rgb.r * 255, rgb.g * 255, rgb.b * 255, 255], i);
    }
    g.putImageData(img, 0, 0);
    const p = BY.parseColor(Read.main(this.s.doc)), x = (p.h / 360) * W, y = (1 - Math.min(1, p.c / (BY.maxChroma(l, p.h) || 1))) * H;
    g.lineWidth = 3; g.strokeStyle = "#fff"; g.beginPath(); g.arc(Math.min(W - 9, Math.max(9, x)), Math.min(H - 9, Math.max(9, y)), 7, 0, 7); g.stroke();
    g.lineWidth = 1; g.strokeStyle = "#000"; g.beginPath(); g.arc(Math.min(W - 9, Math.max(9, x)), Math.min(H - 9, Math.max(9, y)), 9, 0, 7); g.stroke();
  }
  plane(e) {
    if (!e.target.matches("canvas.plane")) return;
    const c = e.target, box = c.getBoundingClientRect(), l = this.planeL();
    const at = (ev) => { const x = Math.min(0.999, Math.max(0, (ev.clientX - box.left) / box.width)), y = Math.min(1, Math.max(0, (ev.clientY - box.top) / box.height)), h = x * 360; return BY.oklchToHex({ l, c: (1 - y) * BY.maxChroma(l, h), h }); };
    let hex = at(e);
    c.setPointerCapture(e.pointerId);
    const move = (ev) => { hex = at(ev); this.live(pickMain(this.s.doc, hex)); for (const n of this.el.querySelectorAll("[data-bg]")) n.style.background = hex; };
    move(e);
    c.addEventListener("pointermove", move);
    c.addEventListener("pointerup", () => { this.setMain(hex); this.render(); }, { once: true });
  }
}
</script>
