  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  const O = RUNS.order, R = RUNS.refund, L = RUNS.long, D = RUNS.dense, C = RUNS.clean;
  const fit = { t0: 0, t1: 740, zoom: "Fit", zoomSpan: "12m 20s" };
  const rfit = { t0: 0, t1: 105, zoom: "Fit", zoomSpan: "1m 45s" };
  const tl = (run, o) => frame({ run, page: timeline(run, o) });

  // 1 Reading failures
  add("read", "r-overview", "order-48213, running · every failure marked on its bar, a summary line under it, the count in the toolbar",
    () => tl(O, { ...fit, aside: PANES.none(O) }),
    [["Marks", "<p>A red dot with a cross sits on the bar where the history says the failure happened: SendReceipt's last attempt (exact), ShipLabel's time-out (amber, as its bar). A <b>red ring</b> marks a failure whose time the history does not keep: ChargePayment failed on attempt 2 and completed on attempt 3, so its bar is green with a ring where attempt 3 started (task limit 1). NotifyWarehouse is retrying: its dot is when attempt 3 ended, from the pending activity.</p>"],
     ["Summary line", "<p>A lane with a failure is taller: under the bars, one line with the latest failure's type and message, and what happened next (completed on attempt 3, non-retryable, retrying). Two marks closer than 12 px merge into a pill with their number (SendReceipt's <b>2</b>).</p>"],
     ["Count", "<p>The toolbar says <b>5 failures</b>, with previous and next and <i>Only failures</i>, before the lane chips. The overview strip has a red tick per failure, so the whole run shows where they are.</p>"],
     ["Nothing selected", "<p>The pane keeps today's hint and adds how many failures there are and how to reach them.</p>"]]);
  add("read", "r-hover", "Hover on ChargePayment's ring · the failure, its time and how the time is known",
    () => tl(O, { ...fit, hover: "f1", card: { lane: "a12", at: 21.61, up: true, html: card(O, F(O, "f1")) }, aside: PANES.none(O) }),
    [["Hover", "<p>A rich tooltip on the mark: type, message, the item, the attempt and what came of it, the time (<i>before</i> it when it is the next attempt's start: the failure came at least one retry interval earlier), and why. It opens on hover and on keyboard focus of the mark (each mark is a button in the lane, after the bar).</p>"]]);
  add("read", "r-cluster", "Hover on a pill · SendReceipt's two failures 5.5 s apart at this zoom",
    () => tl(O, { ...fit, hover: "f2", card: { lane: "a18", at: 96.41, html: clusterCard(O, [F(O, "f2"), F(O, "f3")]) }, aside: PANES.none(O) }),
    [["Close together", "<p>The component drops an instant drawn closer than its gap to the one before; failure marks must not vanish that way, so they merge into a pill with their number. Its card lists them; a click selects the item and zooms in until the marks part (next frame).</p>"]]);
  add("read", "r-detail", "SendReceipt selected (a click on its pill) · zoomed to 2 min, the pane lists both failures, the last one open with its chain and Copy",
    () => tl(O, { t0: 60, t1: 180, zoom: "2 min", sel: "a18", fsel: "f3", aside: PANES.a18(O) }),
    [["Pane", "<p>Today's pane shows one <i>Failure</i>. It becomes <b>Failures</b>, one row per failure known: attempt, type and message, the time (or <i>before</i> the next attempt's start, and why). The selected one is open with its cause chain and stack; Copy copies the open chain (Copy in the header copies all of them).</p>"],
     ["What is not there", "<p>Attempt 1's failure is not in a Temporal history (only the attempt before the last one is, in <code>ActivityTaskStarted.lastFailure</code>): the list says so instead of leaving a gap.</p>"],
     ["Counter", "<p>With a failure selected the count reads <b>Failure 3 of 5</b> (in time order).</p>"]]);
  add("read", "r-next", "Next failure (F8) · the chart pans to ShipLabel's time-out and the pane shows it",
    () => tl(O, { t0: 120, t1: 240, zoom: "2 min", sel: "a24", fsel: "f4", pressed: "next", aside: PANES.a24(O) }),
    [["Previous and next", "<p>In time order, whatever the lane order (newest first by default): next is the next failure to the right. The zoom stays; the chart pans so the mark is in view, the lane scrolls into view, the item is selected and the pane opens that failure. Keys F8 and Shift+F8, in the tooltips and the palette; History keeps J and K for events.</p>"],
     ["Time-out", "<p>A time-out is a failure too: the mark and the summary are amber as its bar, and the pane says which time-out (start to close, schedule to start, schedule to close, heartbeat) with the last heartbeat when there is one.</p>"]]);
  add("read", "r-only", "Only failures · the lanes without a failure hidden, the workflow kept on top",
    () => tl(O, { ...fit, only: true, aside: PANES.none(O) }),
    [["Filter", "<p><i>Only failures</i> hides every lane without a failure; the workflow lane stays pinned on top as the run's frame. It combines with the lane chips (a lane must pass both) and lasts while the tab is open, as the chips do.</p>"]]);

  // 2 Every kind of failure
  add("kinds", "k-retrying", "Retrying now · NotifyWarehouse, attempt 4 of 10: the last failure, when it happened, the next attempt",
    () => tl(O, { t0: 620, t1: 740, zoom: "2 min", sel: "a30", fsel: "f5", aside: PANES.a30(O) }),
    [["Open activity", "<p>Nothing of a retrying activity is in the history after its scheduled event. The pending activity has its attempt, the last failure and <code>lastAttemptCompleteTime</code>: the mark is a dot at that time, the hatched bar goes on, and the pane gives the next attempt. Earlier attempts' failures are kept by nobody; the list says so.</p>"]]);
  add("kinds", "k-recovered", "Failed, then succeeded · ChargePayment completed on attempt 3; the pane shows the failure before",
    () => tl(O, { t0: 0, t1: 120, zoom: "2 min", sel: "a12", fsel: "f1", aside: PANES.a12(O) }),
    [["Recovered", "<p>Today the bar is only green. The history has attempt 2's failure in <code>ActivityTaskStarted.lastFailure</code> (history.ts reads its attempt and drops this). The bar stays green, with a ring, a summary that ends <i>completed on attempt 3</i>, and a section <b>Failed before it completed</b> in the pane.</p>"]]);
  add("kinds", "k-child", "order-48190, failed · a child workflow failed, another timed out; the child's chain and Open",
    () => tl(R, { ...rfit, sel: "c26", fsel: "g4", aside: PANES.c26(R) }),
    [["Children", "<p><code>ChildWorkflowExecutionFailed</code> carries the child's failure: its chain shows to the activity where it began, and Open goes to the child's own tab. A child that timed out (audit-48190) is amber, as an activity's time-out. <i>Failed to start</i> (a child ID already running) counts too; a child canceled or terminated by someone does not (OQ).</p>"]]);
  add("kinds", "k-wftask", "A workflow task failed · a panic in the workflow code, its stack and the worker",
    () => tl(R, { ...rfit, sel: "wft", fsel: "g1", aside: PANES.wft(R) }),
    [["Workflow tasks", "<p>Failed and timed-out workflow tasks are ticks on the Workflow tasks lane, red or amber, with marks and a summary as every lane. <code>WorkflowTaskFailed</code> gives the cause and the failure with the stack; the pane adds the worker identity.</p>"],
     ["Only the first", "<p>A workflow task that keeps failing is written once; later attempts are not in the history (Temporal's transient workflow tasks). The pane says so and names the attempt that completed.</p>"]]);
  add("kinds", "k-workflow", "The workflow failed · its mark at the end of its bar, the summary on the workflow lane",
    () => tl(R, { ...rfit, sel: "wf", fsel: "g5", aside: PANES.wf(R) }),
    [["Workflow", "<p><code>WorkflowExecutionFailed</code> and <code>WorkflowExecutionTimedOut</code> mark the end of the workflow bar; the summary sits under it on the pinned lane, so it is the first thing read. Its chain usually repeats a child's or an activity's: the note points to the earlier failure. Terminated and canceled runs are not failures (OQ).</p>"]]);

  // 3 Long and dense histories
  add("long", "l-partial", "A long history, partly loaded · 7 failures in the 1,000 newest events; Previous at the earliest says Load older",
    () => tl(L, { t0: 0, t1: 5000, zoom: "Fit", zoomSpan: "1h 23m", sel: "p1188", fsel: "h1", index: 1, pressed: "prev",
      alert: al("", "info", t("No earlier failure in the loaded part."), t("1,000 of 48,213 events are loaded, back to {time}. Load older to look further back.", { time: "09:31:10" }), `<button class="b sm">${t("Load older")}</button>`),
      aside: PANES.p1188(L) }),
    [["Loaded part", "<p>History loads newest first, a page at a time (TSK-109). The count says <b>in the loaded part</b>; the overview strip hatches what is not loaded. Shift+F8 on the earliest loaded failure does not load on its own: an alert offers Load older, and the counter grows as pages arrive.</p>"],
     ["Scrolled", "<p>Six newer SyncPage lanes are above, scrolled out; the workflow and its tasks stay pinned.</p>"]]);
  add("long", "l-dense", "Many failures close together · 18 imports failed within 1.8 s; the overview's pill and its card",
    () => tl(D, { t0: 0, t1: 70, zoom: "Fit", zoomSpan: "1m 10s", overviewFails: Array.from({ length: 18 }, (_, i) => 31.2 + i * 0.1),
      ovCard: { at: 32, html: `<div class="h">${ic("error-circle")}${t("{n} failures", { n: 18 })} · ${clk(D.origin, 31.2)} – ${clk(D.origin, 33.0)}</div><div class="row"><span class="t">18 ×</span><span><b>DbPoolExhausted</b>: no connection in 30 s (pool pg-main, 20 of 20 in use)</span></div><div class="ft">${t("In 18 ImportBatch activities. A click zooms to them; Only failures keeps their lanes.")}</div>` },
      more: t("14 more lanes below"), aside: PANES.none(D) }),
    [["Dense", "<p>Each activity has its lane, so marks in different lanes never cover each other; what piles up is the overview, where the 18 ticks merge into a pill. Its card groups them by type and message (the same failure 18 times reads as one line).</p>"]]);
  add("long", "l-dense-zoom", "The same, zoomed to 4 s with Only failures · the 18 marks apart, one selected",
    () => tl(D, { t0: 30, t1: 34, zoom: "4 s", only: true, sel: "b23", fsel: "d23", index: 17, overviewFails: Array.from({ length: 18 }, (_, i) => 31.2 + i * 0.1), more: t("11 more lanes below"), aside: PANES.d23(D) }),
    [["Zoomed", "<p>After a click on the pill: zoomed to the failures, with Only failures on. F8 walks through them one by one; the counter reads 17 of 18.</p>"]]);

  // 4 States
  add("states", "st-none", "A run with no failure · No failures, previous, next and Only failures off",
    () => tl(C, { t0: 0, t1: 40, zoom: "Fit", zoomSpan: "40 s", aside: PANES.clean() }),
    [["None", "<p>The counter says <i>No failures</i>; previous, next and Only failures are disabled, with nothing else changed. Lanes keep their normal height.</p>"],
     ["Light, dark, Vietnamese", "<p>Every frame follows the Theme and Language controls at the top; frame links take <code>&amp;theme=dark&amp;lang=vi</code>.</p>"]]);

  const PARTS = [
    ["read", "1 · Reading failures", "When each failure happened and what it was, on the Timeline itself"],
    ["kinds", "2 · Every kind of failure", "Activities retrying and recovered, children, workflow tasks, the workflow"],
    ["long", "3 · Long and dense histories", "A history partly loaded, and many failures close together"],
    ["states", "4 · States", "A run with no failure"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk221tl-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk221tl-" + k, v); } catch { /* storage off */ } };
  const state = { theme: params.get("theme") ?? read("theme", "auto"), density: params.get("density") ?? read("density", "comfortable"), lang: params.get("lang") ?? read("lang", "en") };
  const solo = params.get("solo");

  function render() {
    LANG = state.lang === "vi" ? "vi" : "en";
    MISSING.clear();
    const host = document.getElementById("parts");
    host.innerHTML = PARTS.map(([k, eyebrow, lead]) => {
      const items = SCREENS.filter((s) => s.part === k && (!solo || s.id === solo));
      if (solo && !items.length) return "";
      return `<section class="part${solo ? " solo-host" : ""}" id="part-${k}">${solo ? "" : `<div class="part-head"><p class="eyebrow">${eyebrow}</p><h2 class="s">${lead}</h2></div>`}
        ${items.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}<div class="frame-wrap"><div class="frame-scale">${s.html()}</div></div>${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#questions">Open questions</a>';
    // Self-check for the translation: every string a frame drew in Vietnamese has an entry.
    if (LANG === "vi" && MISSING.size) console.warn("temporal-timeline-errors mockup: no Vietnamese for", JSON.stringify([...MISSING]));
    document.documentElement.dataset.missing = String(MISSING.size);
    apply();
  }
  const mq = matchMedia("(prefers-color-scheme: dark)");
  function resolvedTheme() {
    if (state.theme !== "auto") return state.theme;
    const root = document.documentElement.getAttribute("data-theme");
    return root === "dark" || root === "light" ? root : mq.matches ? "dark" : "light";
  }
  function apply() {
    const theme = resolvedTheme();
    document.querySelectorAll("[data-frame]").forEach((f) => {
      f.setAttribute("data-theme", theme);
      f.setAttribute("data-density", state.density);
      f.querySelectorAll("[data-theme-label]").forEach((e) => (e.textContent = t(theme === "dark" ? "Dark" : "Light")));
      f.querySelectorAll("[data-density-label]").forEach((e) => (e.textContent = t(state.density === "compact" ? "Compact" : "Comfortable")));
    });
    document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(state[seg.dataset.ctl] === b.dataset.v))));
    fitFrames();
  }
  function fitFrames() {
    document.querySelectorAll(".frame-wrap").forEach((w) => {
      const s = solo ? 1 : Math.min(1, w.clientWidth / 1440);
      w.firstElementChild.style.transform = `scale(${s})`;
      w.style.height = 900 * s + "px";
    });
  }
  document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state[seg.dataset.ctl] = b.dataset.v;
    write(seg.dataset.ctl, b.dataset.v);
    if (seg.dataset.ctl === "lang") render(); else apply();
  }));

  if (solo) document.body.classList.add("solo");
  mq.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", fitFrames);
  render();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
