  // ---------- Live bits inside frames ----------
  function toast(frameEl, text) {
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.innerHTML = `${ic("info")}<span>${text}</span>`;
    t.querySelector(".i").style.color = "var(--by-color-status-warning-fg)";
    frameEl.appendChild(t);
    setTimeout(() => t.remove(), 3200);
  }
  document.addEventListener("click", (e) => {
    const head = e.target.closest("[data-collapse]");
    if (head && !e.target.closest(".acts")) { const box = head.parentElement; box.classList.toggle("closed"); head.setAttribute("aria-expanded", String(!box.classList.contains("closed"))); return; }
    const vt = e.target.closest("[data-vtab], [data-goto]");
    if (vt) {
      const box = vt.closest("[data-vt]") ?? vt.closest(".sd")?.querySelector("[data-vt]");
      const k = vt.dataset.vtab ?? vt.dataset.goto;
      if (box) {
        box.querySelectorAll(":scope > .vt-l > [data-vtab]").forEach((x) => x.classList.toggle("sel", x.dataset.vtab === k));
        box.querySelectorAll(":scope > [data-vpane]").forEach((x) => (x.hidden = x.dataset.vpane !== k));
      }
      return;
    }
    const tab = e.target.closest("[data-tab]");
    if (tab) {
      const pg = tab.closest("[data-tabs]");
      pg.querySelectorAll("[data-tab]").forEach((t) => t.classList.toggle("sel", t === tab));
      pg.querySelectorAll("[data-pane]").forEach((p) => (p.hidden = p.dataset.pane !== tab.dataset.tab));
      return;
    }
    const o = e.target.closest(".opt[data-radio]");
    if (o && !o.classList.contains("dis")) {
      const group = o.parentElement;
      group.querySelectorAll(".opt").forEach((x) => { x.classList.toggle("sel", x === o); x.setAttribute("aria-checked", String(x === o)); });
      const hint = o.dataset.hint;
      const fr = o.closest("[data-frame]");
      if (hint && fr) fr.querySelectorAll("[data-owner-hint]").forEach((h) => (h.textContent = hint));
    }
  });
  document.addEventListener("input", (e) => {
    const inp = e.target.closest("[data-confirm]");
    if (!inp) return;
    const slot = (inp.closest(".dlg") ?? inp.closest(".sr"))?.querySelector("[data-confirm-btn]");
    if (slot) slot.innerHTML = dangerBtn("Delete workspace", inp.value !== inp.dataset.confirm);
  });
  let dragEl = null;
  document.addEventListener("dragstart", (e) => {
    const r = e.target.closest?.(".m-row[data-conn]");
    if (!r) return;
    dragEl = r;
    r.classList.add("ghosted");
    try { e.dataTransfer.setData("text/plain", r.dataset.conn); e.dataTransfer.effectAllowed = "move"; } catch { /* ignore */ }
  });
  document.addEventListener("dragend", () => { dragEl?.classList.remove("ghosted"); document.querySelectorAll(".m-row.drop, .m-row.nodrop").forEach((x) => x.classList.remove("drop", "nodrop")); dragEl = null; });
  document.addEventListener("dragover", (e) => {
    const f = e.target.closest?.(".m-row[data-fold]");
    if (!f || !dragEl) return;
    e.preventDefault();
    const same = f.closest(".secbox") === dragEl.closest(".secbox");
    document.querySelectorAll(".m-row.drop, .m-row.nodrop").forEach((x) => x !== f && x.classList.remove("drop", "nodrop"));
    f.classList.add(same ? "drop" : "nodrop");
  });
  document.addEventListener("drop", (e) => {
    const f = e.target.closest?.(".m-row[data-fold]");
    if (!f || !dragEl) return;
    e.preventDefault();
    const fr = f.closest("[data-frame]");
    if (f.closest(".secbox") !== dragEl.closest(".secbox")) { toast(fr, "A folder sorts one section. To change the owner, use Move to…"); return; }
    const body = f.parentElement.querySelector(".foldbody");
    const depth = (f.getAttribute("style").match(/\+ (\d+) \*/) || [0, "0"])[1];
    dragEl.setAttribute("style", rowPad(Number(depth) + 1));
    body.appendChild(dragEl);
  });

  if (solo) document.body.classList.add("solo");
  mq.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", fit);
  render();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
