<script>
"use strict";
/* The design rules in the Studio: a hint beside a control, and marks on the sample screens.
   Rules are advice. They never look like the check at the foot of the panel and never stop a download. */
/* Where each rule points: [rule, selector in the sample, "all" when its places are one area,
   "first" when they are one area and the mark belongs at the first of them]. */
const TABLE_RULES = [["main-colour", ".side .nav.on"], ["one-main", ".page .btn.pri"], ["numbers-right", "th.c3, td.c3", "first"], ["six-columns", "thead tr"], ["name-opens", "tbody tr:first-child .lnk"], ["status-colour", "tbody .bdg"]];
const PLACES = {
  table: TABLE_RULES,
  detail: [["status-by-name", ".page .bdg"], ["one-main", ".page .btn.pri"], ["danger-in-menu", ".page .ib"], ["summary-cards", ".stats"], ["short-tabs", ".page .tabs"], ["chart-colour", ".chart .key"]],
  sql: [["run-main", ".btn.pri"], ["result-below", ".resbar"], ["numbers-right", "th:nth-child(3), td:nth-child(3)", "first"], ["no-value", ".nul"]],
  logs: [["short-choices", ".tg"], ["live-says-so", ".bdg.sp"], ["newest-first", ".log:first-child"], ["status-colour", ".log .bdg"]],
  settings: [["bar-not-box", ".page .nav.on"], ["at-once", ".page .sub1"], ["one-card", ".grp .card:nth-of-type(1)"], ["one-line", ".grp:first-of-type .cap"], ["says-why", ".grp:last-child .card:last-child .cap"]],
  form: [["labels-above", ".sheetp .fld:first-child > span:first-child"], ["error-at-field", ".sheetp .err"], ["named-sections", ".sheetp .more", "all"], ["main-last", ".sheetp footer .btn.pri"]],
  delete: [["title-asks", ".dlg header .sub1"], ["what-is-lost", ".dlg .body p"], ["enter-safe", ".dlg .inp"], ["red-danger", ".dlg .btn.dan"]],
  states: [["empty-says-what", ".empty:first-child > .ic, .empty:first-child > .strong", "all"], ["next-step", ".empty:first-child .btn"], ["what-failed", ".empty:last-child > .strong, .empty:last-child > .strong + .mut", "all"], ["system-message", ".empty:last-child .alert"]],
  components: [["one-main", ".btn.pri"], ["red-danger", ".btn.dan"], ["error-at-field", ".cmp .err"], ["switch-box", ".sw"], ["one-word", ".cmp .bdg"], ["short-tabs", ".cmp .tabs"], ["name-progress", ".prog"], ["delete-last", ".menu .c-bad"], ["chart-colour", ".cats"], ["three-sizes", ".sizes .sub1"]],
};
const MARK = 20;
const ruleTitle = (r) => (LANG === "vi" ? r.viTitle : r.title), ruleText = (r) => (LANG === "vi" ? r.viText : r.text);
const hit = (a, b) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const around = (list) => { const x = Math.min(...list.map((r) => r.x)), y = Math.min(...list.map((r) => r.y)); return { x, y, w: Math.max(...list.map((r) => r.x + r.w)) - x, h: Math.max(...list.map((r) => r.y + r.h)) - y }; };

const wordBoxes = (n) => { const range = document.createRange(); range.selectNodeContents(n); return [...range.getClientRects()]; };
/** A line of words is as wide as its words, a button or a card as wide as its box. */
function placeOf(n) {
  if (!n.matches("span.sub1, span.cap, .err, p, .fld > span")) return n.getBoundingClientRect();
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
    const smp = box.querySelector(".smp"), rect = this.boxIn(box), W = box.clientWidth, H = box.clientHeight, top = smp.querySelector(":scope > .scrim > *") ?? smp;
    const inside = (r) => r.w > 0 && r.h > 0 && r.x < W - 4 && r.y < H - 4 && r.x + r.w > 4 && r.y + r.h > 4;
    const clip = (r) => { const x = Math.max(1, r.x), y = Math.max(1, r.y); return { x, y, w: Math.min(W - 1, r.x + r.w) - x, h: Math.min(H - 1, r.y + r.h) - y }; };
    /* Everything a mark could cover: words, icons, fields and buttons. */
    const solid = [], walk = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let n; (n = walk.nextNode()); ) {
      if (!n.data.trim()) continue;
      for (const c of wordBoxes(n)) { const r = rect(seen(n.parentElement, c, smp)); if (inside(r)) solid.push(r); }
    }
    for (const n of top.querySelectorAll(".ic, .btn, .inp, .bdg, .tg, .sw, .rd, .cb, .logo, .prog")) { const r = rect(seen(n, n.getBoundingClientRect(), smp)); if (inside(r)) solid.push(r); }
    const list = [], taken = [];
    for (const [id, sel, all] of PLACES[this.s.sample]) {
      const found = [...smp.querySelectorAll(sel)].map((n) => { const whole = placeOf(n), part = seen(n, whole, smp); return part.height < (whole.bottom - whole.top) * 0.6 ? null : rect(part); }).filter((r) => r && inside(r) && r.y + r.h * 0.6 < H).map(clip);
      if (!found.length) continue;
      const places = all ? [around(found)] : found, p = all === "first" ? found[0] : places[0], m = MARK, g = 3, cx = p.x + p.w / 2 - m / 2, cy = p.y + p.h / 2 - m / 2;
      const spots = [
        [p.x + p.w + g, cy], [p.x - m - g, cy], [p.x + p.w - m, p.y - m - g], [p.x, p.y - m - g], [cx, p.y - m - g], [p.x + p.w - m, p.y + p.h + g], [p.x, p.y + p.h + g], [cx, p.y + p.h + g],
        [p.x + p.w - m / 2, p.y - m / 2], [p.x - m / 2, p.y - m / 2], [p.x + p.w - m / 2, p.y + p.h - m / 2], [p.x - m / 2, p.y + p.h - m / 2], [p.x + p.w - m - g, cy], [p.x + p.w + g, p.y], [p.x - m - g, p.y], [p.x + p.w + g, cy + 4], [p.x - m - g, cy + 4], [p.x + p.w + g, cy - 4], [p.x - m - g, cy - 4],
      ];
      for (let dx = 8; dx <= 120; dx += 8) spots.push([p.x + p.w + g + dx, cy], [p.x - m - g - dx, cy]);
      let best = null;
      const weigh = (x, y, i) => {
        const r = { x, y, w: m, h: m }, off = x < 2 || y < 2 || x + m > W - 2 || y + m > H - 2;
        const cost = (off ? 1e6 : 0) + solid.reduce((n, o) => n + hit(r, o), 0) * 100 + taken.reduce((n, o) => n + hit({ x: x - 3, y: y - 3, w: m + 6, h: m + 6 }, o), 0) * 400 + i;
        if (!best || cost < best.cost) best = { x, y, cost };
      };
      spots.forEach(([x, y], i) => weigh(x, y, i));
      /* No free place close by: the nearest free one around it. */
      if (best.cost > spots.length) for (let dy = -72; dy <= p.h + 72; dy += 3) for (let dx = -72; dx <= Math.min(p.w, 240) + 72; dx += 3) weigh(p.x + dx - m / 2, p.y + dy - m / 2, spots.length + Math.hypot(Math.max(0, -dx, dx - p.w), Math.max(0, -dy, dy - p.h)));
      if (best.cost >= 1e6) continue;
      taken.push({ x: best.x, y: best.y, w: m, h: m });
      list.push({ id, x: best.x, y: best.y, places });
    }
    /* Read as a page is: down, then across. */
    list.sort((a, b) => Math.round(a.y / 24) - Math.round(b.y / 24) || a.x - b.x);
    const layer = document.createElement("div");
    layer.className = "marks";
    layer.innerHTML = list.map(({ id, x, y, places }, i) => `<span class="spot" data-for="${id}" hidden>${places.map((p) => `<i style="left:${p.x - 3}px;top:${p.y - 3}px;width:${p.w + 6}px;height:${p.h + 6}px"></i>`).join("")}</span><button class="mark" data-rule="${id}" data-k="mark-${pane}-${id}" style="left:${x}px;top:${y}px" ${pane ? 'tabindex="-1"' : ""} aria-label="${esc(t("Design rule"))} ${i + 1}: ${esc(ruleTitle(RULES.get(id)))}" aria-description="${esc(ruleText(RULES.get(id)))}">${i + 1}</button>`).join("");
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
    const spot = [...mark.closest(".marks").querySelectorAll(`.spot[data-for="${id}"] i`)].slice(0, 1).map((n) => rect(n.getBoundingClientRect())), others = marks.filter((n) => n !== mark && n.closest(".marks") === mark.closest(".marks")).map((n) => rect(n.getBoundingClientRect()));
    const w = card.offsetWidth, h = card.offsetHeight, view = rect(win.querySelector(".stage").getBoundingClientRect()), p = around([m, ...spot]), g = 8;
    const tries = [[m.x + m.w + g, m.y - 6], [m.x, m.y + m.h + g], [m.x - w - g, m.y - 6], [m.x, m.y - h - g], [m.x + m.w - w, m.y + m.h + g], [m.x + m.w - w, m.y - h - g], [p.x, p.y + p.h + g], [p.x + p.w - w, p.y + p.h + g], [p.x, p.y - h - g], [p.x + p.w - w, p.y - h - g], [p.x + p.w + g, p.y], [p.x - w - g, p.y]];
    let best = null;
    tries.forEach(([x0, y0], i) => {
      const x = Math.min(view.x + view.w - w - 4, Math.max(view.x + 4, x0)), y = Math.min(view.y + view.h - h - 4, Math.max(view.y + 4, y0)), r = { x, y, w, h };
      const cost = hit(r, m) * 100 + spot.reduce((n, o) => n + hit(r, o), 0) * 5 + others.reduce((n, o) => n + hit(r, o), 0) + i;
      if (!best || cost < best.cost) best = { x, y, cost };
    });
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
    /* A second press on the open mark closes it. */
    this.el.addEventListener("pointerdown", (e) => { const m = mark(e); this.wasOpen = m && this.s.mark === m.dataset.rule && m === document.activeElement; if (!m && this.s.mark && !e.target.closest(".rulecard")) this.openMark(null); });
    this.el.addEventListener("scroll", (e) => { if (e.target.matches?.(".smp .page") && this.s.rules) { this.s.mark = null; this.placeMarks(); } }, true);
    /* A mark lies over the page, not in it: the wheel goes through. */
    this.el.addEventListener("wheel", (e) => { mark(e)?.closest(".box").querySelector(".smp .page")?.scrollBy(0, e.deltaY); }, { passive: true });
    document.fonts.addEventListener("loadingdone", () => { if (this.s.rules && this.el.isConnected) this.placeMarks(); });
  },
});
</script>
