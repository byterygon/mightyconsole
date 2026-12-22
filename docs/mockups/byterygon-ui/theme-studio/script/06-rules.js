<script>
"use strict";
/* The design rules in the Studio: a hint beside a control, and marks on the sample screens.
   Rules are advice. They never look like the check at the foot of the panel and never stop a download. */
/* Where each rule points: [rule, selector in the sample, "all" when its places are one area,
   "first" when they are one area and the mark belongs at the first of them]. */
const PLACES = {
  table: [["main-colour", ".side .nav.on, .page .btn.pri, tbody .lnk"], ["three-sizes", ".page .sub1"], ["one-main", ".page .btn.pri"], ["numbers-right", "th.r, td.r", "first"], ["six-columns", "thead tr"], ["name-opens", "tbody .lnk"], ["status-colour", "tbody .bdg"]],
  detail: [["status-by-name", ".page > .row:first-child .bdg"], ["one-main", ".page > .row:first-child .btn.pri"], ["danger-in-menu", ".page > .row:first-child .ib"], ["summary-cards", ".stats"], ["short-tabs", ".page > .tabs .tab", "all"], ["chart-colour", ".chart .key"]],
  sql: [["run-main", ".btn.pri"], ["result-below", ".resbar"], ["numbers-right", "th:nth-child(3), td:nth-child(3)", "first"], ["no-value", ".nul"]],
  logs: [["short-choices", ".tg"], ["live-says-so", ".bdg.sp"], ["newest-first", ".log:first-child"], ["short-kind", ".log .bdg"]],
  settings: [["bar-not-box", ".page .nav.on"], ["at-once", ".page .title3"], ["one-card", ".grp > .card"], ["one-line", ".grp .cap"], ["says-why", ".grp:last-child .card:last-child .cap"]],
  form: [["labels-above", ".sheetp .fld > span:first-child"], ["error-at-field", ".sheetp .err"], ["named-sections", ".sheetp .more", "all"], ["main-last", ".sheetp footer .btn.pri"]],
  delete: [["title-asks", ".dlg header .sub1"], ["what-is-lost", ".dlg .body p"], ["enter-safe", ".dlg .inp"], ["red-danger", ".dlg .btn.dan"]],
  states: [["empty-says-what", ".empty:first-child > .ic, .empty:first-child > .strong", "all"], ["next-step", ".empty:first-child .btn"], ["what-failed", ".empty:last-child > .strong, .empty:last-child > .strong + .mut", "all"], ["system-message", ".empty:last-child .alert"]],
  components: [["red-danger", ".btn.dan"], ["error-at-field", ".cmp .err"], ["switch-box", ".cb, .sw"], ["one-word", ".cmp .bdg:not(.acc)"], ["short-tabs", ".cmp .tabs .tab", "all"], ["name-progress", ".cmp :has(+ .prog), .prog, .prog + .cap", "all"], ["delete-last", ".menu .c-bad"], ["chart-colour", ".cats i"]],
};
/** How far apart two colours look, 0 to 1. A main colour this near the red of Delete is easy to mistake for it.
    Chosen by eye, not from a guideline: dark reds such as #8b0000 stay outside it. */
const TOO_RED = 0.065;
const apart = (a, b) => { const lab = (hex) => { const p = BY.parseColor(hex), h = (p.h * Math.PI) / 180; return [p.l, p.c * Math.cos(h), p.c * Math.sin(h)]; }, x = lab(a), y = lab(b); return Math.hypot(...x.map((v, i) => v - y[i])); };
const nearRed = (doc) => { const d = derive(doc); return ["light", "dark"].some((m) => apart(tokenHex(d, "color.accent.bg", m), tokenHex(d, "color.status.danger.solid", m)) < TOO_RED); };
/** The line under Main colour: what it is for, or grey advice when it is nearly the red of Delete. */
const mainLine = (doc) => (nearRed(doc) ? `<span class="cap mut row" data-advice style="gap:4px">${ic("info")}${t(RED_ADVICE)}</span>` : `<span class="cap mut">${t("For the main button, the selected item, links and focus")}</span>`);
const ruleTitle = (r) => (LANG === "vi" ? r.viTitle : r.title), ruleText = (r) => (LANG === "vi" ? r.viText : r.text);
/** From the edge of a mark to the nearest point of its place. */
const tie = (r, p) => { const cx = r.x + r.w / 2, cy = r.y + r.h / 2, x = Math.min(p.x + p.w, Math.max(p.x, cx)), y = Math.min(p.y + p.h, Math.max(p.y, cy)), d = Math.hypot(x - cx, y - cy) || 1, k = Math.min(1, r.w / 2 / d); return [cx + (x - cx) * k, cy + (y - cy) * k, x, y]; };
const lineOf = ([x1, y1, x2, y2]) => { const w = Math.hypot(x2 - x1, y2 - y1); return w > 6 ? `<i class="tie" style="left:${x1}px;top:${y1}px;width:${w}px;transform:rotate(${Math.atan2(y2 - y1, x2 - x1)}rad)"></i>` : ""; };
const hit = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const around = (list) => { const x = Math.min(...list.map((r) => r.x)), y = Math.min(...list.map((r) => r.y)); return { x, y, w: Math.max(...list.map((r) => r.x + r.w)) - x, h: Math.max(...list.map((r) => r.y + r.h)) - y }; };

/** The outline stands off its place, but a line of help sits right under the name it helps. */
const pad = (id) => (id === "one-line" ? 0 : 3);
const wordBoxes = (n) => { const range = document.createRange(); range.selectNodeContents(n); return [...range.getClientRects()]; };
/** A line of words is as wide as its words, a button or a card as wide as its box. */
function placeOf(n) {
  if (!n.matches("span.sub1, span.cap, .err, p, .fld > span:first-child, .more, th, td")) return n.getBoundingClientRect();
  const all = wordBoxes(n), left = Math.min(...all.map((r) => r.left)), top = Math.min(...all.map((r) => r.top));
  return { left, top, right: Math.max(...all.map((r) => r.right)), bottom: Math.max(...all.map((r) => r.bottom)) };
}
/** The part of a box that shows: cut by every parent that hides what runs over. */
function seen(n, r, root) {
  let { left, top, right, bottom } = r;
  for (let p = n; p && p !== root; p = p.parentElement) {
    if (getComputedStyle(p).overflowX === "visible") continue;
    const o = p.getBoundingClientRect();
    left = Math.max(left, o.left); top = Math.max(top, o.top); right = Math.min(right, o.right); bottom = Math.min(bottom, o.bottom);
  }
  return { left, top, width: right - left, height: bottom - top };
}

Object.assign(Studio.prototype, {
  /* ---------- Beside a control: the info icon of the guidelines, §5 ---------- */
  hint(id, label) {
    const r = RULES.get(id), key = `hint-${id}`;
    return `<button class="ib sm hint" data-a="pop" data-v="${key}" data-k="${key}" aria-expanded="${this.s.pop === key}" aria-label="${esc(t("Design rule"))}: ${esc(label)}" aria-describedby="${key}">${ic("info")}</button><span class="sr" id="${key}">${esc(ruleText(r))}</span>`;
  },
  ruleCard(id) {
    const r = RULES.get(id);
    return `<div class="rulecard" role="note"><b class="strong">${esc(ruleTitle(r))}</b><span>${esc(ruleText(r))}</span><span class="cap mut">${esc(t("Advice from the UI guidelines, {n}", { n: `§${r.section}` }))}</span></div>`;
  },
  rulesSwitch() {
    const { s } = this;
    return `<span class="row" style="gap:8px;flex:none"><button class="sw" role="switch" data-a="rules" data-k="rules" aria-checked="${s.rules}" aria-label="${t("Show rules")}"></button><span class="cap">${t("Show rules")}</span></span>`;
  },
  rulesNote() { return this.s.rules ? `<span class="cap mut rulenote">${t("Point at a number or press it to read its rule")}</span>` : ""; },

  /* ---------- On the samples ---------- */
  /** A box of an element in the coordinates of `root`, whatever the scale of the frame. */
  boxIn(root) {
    const o = root.getBoundingClientRect(), k = o.width / root.offsetWidth || 1;
    return (r) => ({ x: (r.left - o.left) / k, y: (r.top - o.top) / k, w: r.width / k, h: r.height / k });
  },
  /** The marks go where they cover least: never on the words they are about. */
  placeMarks() {
    const { s } = this, held = document.activeElement?.closest?.(".mark"), key = held && this.el.contains(held) ? held.dataset.k : null;
    this.placing = true;
    for (const n of this.el.querySelectorAll(".marks")) n.remove();
    if (s.rules && s.screen === "edit" && PLACES[s.sample]) {
      LANG = s.lang;
      [...this.el.querySelectorAll(".box")].forEach((box, pane) => this.markBox(box, pane));
    }
    if (key) this.el.querySelector(`[data-k="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
    this.placing = false;
    this.openMark(s.mark);
  },
  markBox(box, pane) {
    const smp = box.querySelector(".smp"), rect = this.boxIn(box), W = box.clientWidth, H = box.clientHeight, small = W < smp.offsetWidth * 0.75, m = small ? 16 : 20, top = smp.querySelector(":scope > .scrim > *") ?? smp;
    const inside = (r) => r.w > 0 && r.h > 0 && r.x < W - 4 && r.y < H - 4 && r.x + r.w > 4 && r.y + r.h > 4;
    const clip = (r) => { const x = Math.max(1, r.x), y = Math.max(1, r.y); return { x, y, w: Math.min(W - 1, r.x + r.w) - x, h: Math.min(H - 1, r.y + r.h) - y }; };
    /* Everything a mark could cover: words, icons, fields and buttons. */
    const solid = [], walk = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) {
      if (!n.data.trim()) continue;
      for (const c of wordBoxes(n)) { const r = rect(seen(n.parentElement, c, smp)); if (inside(r)) solid.push(r); }
    }
    for (const n of top.querySelectorAll(".ic, .btn, .inp, .bdg, .tg, .sw, .rd, .cb, .logo, .prog, .key i")) { const r = rect(seen(n, n.getBoundingClientRect(), smp)); if (inside(r)) solid.push(r); }
    /* The numbers follow the whole screen, down and then across, so they stay the same while it scrolls. */
    const start = new Map(PLACES[this.s.sample].map(([id, sel]) => { const n = smp.querySelector(sel); return [id, n && n.getClientRects().length ? rect(n.getBoundingClientRect()) : null]; }).filter(([, r]) => r));
    const order = [...start.keys()].sort((a, b) => Math.round((start.get(a).y - start.get(b).y) / 12) || start.get(a).x - start.get(b).x);
    const list = [], taken = [];
    for (const [id, sel, all] of PLACES[this.s.sample]) {
      const found = [...smp.querySelectorAll(sel)].map((n) => { const whole = placeOf(n), part = seen(n, whole, smp); return part.height < (whole.bottom - whole.top) * 0.6 ? null : rect(part); }).filter((r) => r && inside(r) && r.y + r.h * 0.6 < H).map(clip);
      if (!found.length) continue;
      const places = all ? [around(found)] : found, p = all === "first" ? found[0] : places[0], g = 3, cx = p.x + p.w / 2 - m / 2, cy = p.y + p.h / 2 - m / 2;
      const spots = [
        [p.x + p.w + g, cy], [p.x - m - g, cy], [p.x + p.w - m, p.y - m - g], [p.x, p.y - m - g], [cx, p.y - m - g], [p.x + p.w - m, p.y + p.h + g], [p.x, p.y + p.h + g], [cx, p.y + p.h + g],
        [p.x + p.w - m / 2, p.y - m / 2], [p.x - m / 2, p.y - m / 2], [p.x + p.w - m / 2, p.y + p.h - m / 2], [p.x - m / 2, p.y + p.h - m / 2], [p.x + p.w - m - g, cy], [p.x + p.w + g, p.y], [p.x - m - g, p.y], [p.x + p.w + g, cy + 4], [p.x - m - g, cy + 4], [p.x + p.w + g, cy - 4], [p.x - m - g, cy - 4],
      ];
      for (let dx = 8; dx <= 120; dx += 8) spots.push([p.x + p.w + g + dx, cy], [p.x - m - g - dx, cy]);
      let best = null;
      const weigh = (x, y, i) => {
        /* A mark that stands apart is tied to its place by a line, which should cross no words either. */
        const r = { x, y, w: m, h: m }, line = tie(r, p), long = Math.hypot(line[2] - line[0], line[3] - line[1]);
        let crossed = 0;
        for (let at = 0; long > 4 && at < 1; at += 4 / long) { const px = line[0] + (line[2] - line[0]) * at, py = line[1] + (line[3] - line[1]) * at; if (solid.some((o) => px > o.x && px < o.x + o.w && py > o.y && py < o.y + o.h)) crossed += 1; }
        const off = x < 2 || y < 2 || x + m > W - 2 || y + m > H - 2;
        const cost = (off ? 1e6 : 0) + solid.reduce((n, o) => n + hit(r, o), 0) * 100 + taken.reduce((n, o) => n + hit({ x: x - 3, y: y - 3, w: m + 6, h: m + 6 }, o), 0) * 400 + crossed * 20 + long + i / 4;
        if (!best || cost < best.cost) best = { x, y, cost };
      };
      spots.forEach(([x, y], i) => weigh(x, y, i));
      /* No free place close by: the nearest free one around it. */
      if (best.cost > spots.length) for (let dy = -72; dy <= p.h + 72; dy += 3) for (let dx = -72; dx <= Math.min(p.w, 240) + 72; dx += 3) weigh(p.x + dx - m / 2, p.y + dy - m / 2, spots.length + Math.hypot(Math.max(0, -dx, dx - p.w), Math.max(0, -dy, dy - p.h)));
      if (best.cost >= 1e6) continue;
      taken.push({ x: best.x, y: best.y, w: m, h: m });
      list.push({ id, x: best.x, y: best.y, places, line: tie({ x: best.x, y: best.y, w: m, h: m }, p), n: order.indexOf(id) + 1 });
    }
    list.sort((a, b) => a.n - b.n);
    const layer = document.createElement("div");
    layer.className = `marks${small ? " small" : ""}`;
    layer.innerHTML = list.map(({ id, x, y, places, line, n }) => `<span class="spot" data-for="${id}" hidden>${places.map((p) => `<i style="left:${p.x - 3}px;top:${p.y - pad(id)}px;width:${p.w + 6}px;height:${p.h + 2 * pad(id)}px"></i>`).join("")}</span>${lineOf(line)}<button class="mark" data-rule="${id}" data-k="mark-${pane}-${id}" style="left:${x}px;top:${y}px" ${pane ? 'tabindex="-1"' : ""} aria-label="${esc(t("Design rule"))} ${n}: ${esc(ruleTitle(RULES.get(id)))}" aria-description="${esc(ruleText(RULES.get(id)))}">${n}</button>`).join("");
    box.append(layer);
  },
  /** One rule open at a time: its places are outlined and its text stands beside its mark. */
  openMark(id, from = null) {
    const { s } = this, win = this.el.firstElementChild;
    if (this.placing) return;
    LANG = s.lang;
    win.querySelector(".rulecard.on-mark")?.remove();
    for (const n of win.querySelectorAll(".spot")) n.hidden = n.dataset.for !== id;
    const marks = [...win.querySelectorAll(".mark")], mark = id && (from ?? marks.find((n) => n.dataset.rule === id && n === document.activeElement) ?? marks.find((n) => n.dataset.rule === id));
    for (const n of marks) n.classList.toggle("on", n.dataset.rule === id);
    s.mark = mark ? id : id && s.rules && !marks.length ? id : null;
    if (!mark) return;
    win.insertAdjacentHTML("beforeend", this.ruleCard(id));
    const card = win.lastElementChild, rect = this.boxIn(win), m = rect(mark.getBoundingClientRect());
    card.classList.add("on-mark");
    card.dataset.theme = s.chrome;
    const spot = [...mark.closest(".marks").querySelectorAll(`.spot[data-for="${id}"] i`)].map((n) => rect(n.getBoundingClientRect())), others = marks.filter((n) => n !== mark && n.closest(".marks") === mark.closest(".marks")).map((n) => rect(n.getBoundingClientRect()));
    const w = card.offsetWidth, h = card.offsetHeight, view = rect(win.querySelector(".stage").getBoundingClientRect()), p = around([m, ...spot.slice(0, 1)]), g = 8;
    const tries = [[m.x + m.w + g, m.y - 6], [m.x, m.y + m.h + g], [m.x - w - g, m.y - 6], [m.x, m.y - h - g], [m.x + m.w - w, m.y + m.h + g], [m.x + m.w - w, m.y - h - g], [p.x, p.y + p.h + g], [p.x + p.w - w, p.y + p.h + g], [p.x, p.y - h - g], [p.x + p.w - w, p.y - h - g], [p.x + p.w + g, p.y], [p.x - w - g, p.y]];
    let best = null;
    const lay = ([x0, y0], i) => {
      const x = Math.min(view.x + view.w - w - 4, Math.max(view.x + 4, x0)), y = Math.min(view.y + view.h - h - 4, Math.max(view.y + 4, y0)), r = { x, y, w, h };
      const cost = hit(r, m) * 5000 + spot.reduce((n, o) => n + hit(r, o), 0) * 60 + others.reduce((n, o) => n + hit(r, o), 0) * 50 + i;
      if (!best || cost < best.cost) best = { x, y, cost };
    };
    tries.forEach(lay);
    /* It would hide another number or its own place: the nearest spot that hides less. */
    if (best.cost > 300) for (let dy = -h - 160; dy <= m.h + 160; dy += 8) for (let dx = -w - 160; dx <= m.w + 160; dx += 8) lay([m.x + dx, m.y + dy], 12 + Math.hypot(Math.max(0, dx - m.w, -dx - w), Math.max(0, dy - m.h, -dy - h)) * 20);
    card.style.left = `${best.x}px`; card.style.top = `${best.y}px`;
  },
  /** The hint of a control opens beside the panel, so the control stays in view. */
  placeHint() {
    const { pop, chrome } = this.s;
    if (!pop?.startsWith("hint-")) return;
    const win = this.el.firstElementChild, icon = win.querySelector(`[data-k="${pop}"]`);
    if (!icon) return;
    win.insertAdjacentHTML("beforeend", this.ruleCard(pop.slice(5)));
    const card = win.lastElementChild, rect = this.boxIn(win), m = rect(icon.getBoundingClientRect()), side = rect(win.querySelector(".panel").getBoundingClientRect());
    card.dataset.theme = chrome;
    card.style.left = `${side.x + side.w + 8}px`;
    card.style.top = `${Math.min(win.offsetHeight - card.offsetHeight - 12, Math.max(60, m.y - 10))}px`;
  },
  watchRules() {
    const mark = (e) => e.target.closest?.(".mark");
    this.el.addEventListener("focusin", (e) => { const m = mark(e); if (m && !this.placing) this.openMark(m.dataset.rule, m); });
    this.el.addEventListener("focusout", (e) => { if (mark(e) && !this.placing && !e.relatedTarget?.closest?.(".mark")) this.openMark(null); });
    /* Hover shows it too, as an info icon does. It stays while the pointer is on the mark or on its text. */
    this.el.addEventListener("pointerover", (e) => {
      const m = mark(e);
      if (e.pointerType === "touch") return;
      if (m && this.s.mark !== m.dataset.rule && this.shut !== m) { clearTimeout(this.away); this.openMark(m.dataset.rule, m); }
      else if (m || e.target.closest?.(".rulecard")) clearTimeout(this.away);
      if (!m) this.shut = null;
    });
    this.el.addEventListener("pointerout", (e) => {
      if (!mark(e) && !e.target.closest?.(".rulecard.on-mark")) return;
      clearTimeout(this.away);
      this.away = setTimeout(() => { const held = document.activeElement?.closest?.(".mark"); if (!this.el.isConnected || !this.s.mark || this.el.querySelector(".mark:hover, .rulecard:hover")) return; this.openMark(held && this.el.contains(held) && !this.closed ? held.dataset.rule : null, held && !this.closed ? held : null); }, 200);
    });
    /* A second press on the open mark closes it. */
    this.el.addEventListener("pointerdown", (e) => { const m = mark(e); this.closed = false; this.wasOpen = m && this.s.mark === m.dataset.rule && m === document.activeElement; if (!m && this.s.mark && !e.target.closest(".rulecard")) this.openMark(null); });
    this.el.addEventListener("scroll", (e) => { if (e.target.matches?.(".smp .page") && this.s.rules) { this.s.mark = null; this.placeMarks(); } }, true);
    /* A mark lies over the page, not in it: the wheel goes through. */
    this.el.addEventListener("wheel", (e) => { mark(e)?.closest(".box").querySelector(".smp .page")?.scrollBy(0, e.deltaY); }, { passive: true });
    document.fonts.addEventListener("loadingdone", () => { if (this.s.rules && this.el.isConnected) this.placeMarks(); });
  },
});
</script>
