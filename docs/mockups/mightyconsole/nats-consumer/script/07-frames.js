  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  const info = (name, o = {}) => frame({ tab: name, page: infoPage(name, o) });

  // 1 Reading a consumer
  add("read", "c-healthy", "search-index, keeping up · the health line, the bar of its messages with its numbers, the last hour",
    () => info("search-index"),
    [["Top to bottom", "<p>Layout A, chosen by Uy Son on 2026-12-09 (the first draft, with tiles, a flow and two lists, was too busy). One short <b>health line</b> under the title says whether something is wrong, with the rules behind it. The <b>bar</b> is the centre: its messages as acknowledged, awaiting ack and not delivered yet, and the numbers under it are its legend, each under its colour. One line under them: the readers (Pull requests open, or Client listening), the last delivery and the ack floor. The <b>chart</b> of the last hour sits beside the bar. Settings and sequences are one table of two columns below. Each number is shown once.</p>"],
     ["One word per number", "<p>Each number has one plain name used everywhere (the bar's numbers, the stream's list, hints) and the NATS term under it in small mono: <i>Not delivered yet</i> (Pending), <i>Awaiting ack</i> (Ack pending), <i>of them delivered more than once</i> (Redelivered), <i>Pull requests open</i> (Waiting pulls). Today the same number is <i>Pending</i> in the tiles and <i>not delivered yet</i> in the legend, and in Vietnamese Pending and Waiting pulls are both <i>đang chờ</i>.</p>"],
     ["Data", "<p><code>numPending</code>, <code>numAckPending</code>, <code>config.maxAckPending</code>, <code>numRedelivered</code>, <code>numWaiting</code>, <code>delivered</code>, <code>ackFloor</code> from <code>nats.js.consumers.info</code> every 2 s, as today; the stream's <code>state.messages</code> and sequences from <code>nats.js.streams.info</code>. Health, ack rate, time to clear and the chart from the Monitor's row of this consumer (Open question 137).</p>"]]);
  add("read", "c-floor", "The ack floor hint open · what it is, with this consumer's numbers",
    () => info("search-index", { tip: "floor" }),
    [["Hints", "<p>Every number and NATS term has the InfoHint (TSK-163): one short line stays, the rest is behind the icon. A hint gives the meaning and, where it helps, an example with this consumer's own numbers. Ack floor is the one Uy Son asked about: everything up to it is acknowledged; above it readers may have acknowledged some out of order.</p>"],
     ["No sequence ruler", "<p>Sequences have gaps after deletes and purges, so the screen never draws a distance between sequences as an amount (Open question 112). The ack floor and the last delivered sequence are words under the bar, not marks on it.</p>"]]);
  add("read", "c-lagging", "shipping, falling behind · the Backlog grows rule in words, the number rising under the bar and in the chart",
    () => info("shipping"),
    [["Health line", "<p>The Monitor's <i>Backlog grows</i> finding (warning: pending rose over 6 samples; critical: time to drain over 30 min), written as what it means: falling behind, from how many to how many, and how long it would take at the current rate.</p>"],
     ["Where it is", "<p>Against 1,284,507 messages, 9,424 left is a sliver of the bar (each part keeps at least 3 px); the numbers under it say how much: 210 awaiting ack, 9,214 not delivered yet, with an arrow while it rises. All are counts of messages, never sequences.</p>"]]);
  add("read", "c-stuck", "billing, delivery has stopped · Awaiting ack at its maximum, in red",
    () => info("billing"),
    [["Stuck", "<p><i>Ack pending saturated</i> at 100% is critical: the server delivers nothing new until one is acknowledged. Awaiting ack reads 10 / 10 in red, and the health line says why nothing moves. The second rule that fired (Backlog grows) is named at the end of the line.</p>"]]);
  add("read", "c-redelivered", "fraud-check, readers fail some messages · the Redelivered hint open, with what the lab showed",
    () => info("fraud-check", { tip: "redel" }),
    [["Redelivered", "<p>It sits inside Awaiting ack, because it is a part of it: of the messages delivered and not acknowledged, those delivered more than once. It falls when they are acknowledged; it is not a total. Checked on NATS 2.12.15 in the lab (the lab's pinned image): a message given up on after Max deliver leaves Awaiting ack (and the ack floor passes it) but <b>stays counted in Redelivered</b>, even across a server restart, until the message is deleted from the stream. So 19 here can include messages that will never be delivered again; the hint says so, and Dead letters → Delete originals clears them.</p>"],
     ["Totals", "<p>The totals of a window (41 redeliveries in 5 min, 7 dead letters in the hour) come from the Monitor's rules and advisories, on the health line; the Dead letters tab next to Info holds them.</p>"]]);
  add("read", "c-noreader", "returns, no reader · messages wait, nothing delivered for 2 h, no pull request open",
    () => info("returns"),
    [["No reader", "<p>Not <i>Waiting pulls = 0</i> alone: pull readers fetch in bursts, so a healthy consumer is at 0 between two fetches. The Monitor's <i>Idle with work</i> rule (messages wait and nothing delivered for over 5 min) is what says that no reader is there; the line under the bar shows 0 open requests and when the last delivery was.</p>"]]);
  add("read", "c-push", "invoice-mailer, push, no client listens · the line under the bar says whether a client subscribes",
    () => info("invoice-mailer"),
    [["Push", "<p>A push consumer has no pull requests: the line under the bar says <i>Client listening</i> (<code>pushBound</code>) with the deliver subject. Without a listener nothing is delivered; the health line comes from <i>Idle with work</i> and names the subject.</p>"]]);
  add("read", "c-paused", "analytics, paused on the server · a neutral line, not a warning",
    () => info("analytics"),
    [["Paused", "<p>Paused until 18:00 (<code>paused</code>, <code>pauseUntil</code>): a grey line, because the profile's Paused rule is off (DOC-28 §3.5: shown, no warning). With the rule on, it is a warning in the same place.</p>"]]);
  add("read", "c-filtered", "eu-orders, filtered on orders.eu.> · the bar counts the messages its filter takes",
    () => info("eu-orders"),
    [["Filtered, correct", "<p>Today a filtered consumer gets no bar (Open question 112 (b)): nothing said how many of the stream's messages its filter takes. <code>streams.info</code> with <code>subjectsFilter</code> set to the consumer's filter does: the sum of the subject counts is that number (checked in the lab: <code>t.b</code> 5 messages = 1 acknowledged + 1 awaiting ack + 3 not delivered yet). So the bar is drawn for the messages it takes, out of the stream's (Open question 136, which amends 112 (b)).</p>"],
     ["Consumer sequence", "<p>A filtered consumer's consumer sequence counts only its deliveries (310,680), while its stream sequence is the stream's (2,324,511): the hint on Last delivered says so.</p>"]]);
  add("read", "c-filtered-nocount", "eu-orders when the subject counts are not read · no share of the stream, the work left still exact",
    () => info("eu-orders", { nocount: true }),
    [["Fallback", "<p>When the server pages the stream&#39;s subject counts (the app reads one page today), or the read fails, the share of the stream is not drawn and a line says why. The work left is the consumer's own counts, exact for any filter, so it stays.</p>"]]);
  add("read", "c-latestart", "reports, created with deliver new · no share of the stream, the work left exact",
    () => info("reports"),
    [["Only for deliver all on a limits stream", "<p>The share of the stream counts as acknowledged whatever is neither pending nor awaiting ack. That holds only when the consumer starts at the stream's first message and acknowledged messages stay. Checked in the lab: a consumer created with <i>deliver new</i> after 10 messages reads Pending 0, so the 10 would show as acknowledged; on a work-queue stream, 3 acknowledged of 10 leave the stream (7 messages = 6 pending + 1 awaiting ack), so it would read 0% acknowledged; an interest stream drops a message once every consumer acknowledged it. So the share and the Acknowledged count are drawn only for <i>deliver all</i> on a limits stream; otherwise a line says why, the bar becomes the work left (exact), and Acknowledged shows the rate (Open question 135).</p>"]]);
  add("read", "c-acknone", "audit-tap, push with ack policy none · no Awaiting ack, Done instead of Acknowledged",
    () => info("audit-tap"),
    [["Ack none", "<p>With ack policy <i>none</i> a message is done when it is delivered: Awaiting ack, Redelivered, Max deliver and Max ack pending say so instead of showing zeros that look like a healthy number, and the hints do not speak of work in progress.</p>"]]);

  // 2 The stream's consumers
  add("list", "l-consumers", "ORDERS → Consumers · the same words, a health column and a small bar per consumer",
    () => frame({ tab: "ORDERS", tree: false, page: listPage() }),
    [["Columns", "<p>Today: Name, Kind, Filter, Pending, Ack pending, Redelivered, Last delivered. Now: Name, <b>Health</b> (the Monitor's worst rule in a few words), Filter, <b>Where it is</b> (the bar of the Info view, small), then the numbers with the same names as the Info view and the NATS term under each header, Awaiting ack against its maximum, <b>Pull requests</b> (or the push listener), Last delivery. The kind moves into the readers column (push) and the Info view's badge.</p>"],
     ["Hints", "<p>Each header that names a number has the same hint as its number in the Info view. A number that a rule flags takes the rule's colour (rising, at its maximum).</p>"]]);
  add("list", "l-tooltip", "Hover on billing's health · every rule that fired, with its numbers",
    () => frame({ tab: "ORDERS", tree: false, page: listPage({ tip: "billing" }) }),
    [["Tooltip", "<p>As the Monitor's status tooltip (DOC-28 OQ 13): each rule that fired and the numbers that set it, and where the thresholds come from.</p>"]]);

  // 3 States
  add("states", "s-nomonitor", "shipping while the Monitor has no samples yet · the health of one read, the chart collecting",
    () => info("shipping", { nomon: true }),
    [["Without samples", "<p>The Consumer tab opens the Monitor's watch for its stream (Open question 137). Until the first samples, the line says what one read can tell: Awaiting ack at its maximum (critical), a push consumer without a listener (warning), paused (neutral); otherwise <i>No problem in this read</i>, and that trends need the samples. The ack rate and the time to clear wait for them too.</p>"]]);
  add("states", "s-loading", "Loading · the layout in skeletons, no numbers",
    () => info("shipping", { loading: true }),
    [["Loading", "<p>The first read only. Auto refresh never shows a skeleton again (apps/mightyconsole/AGENTS.md).</p>"]]);
  add("states", "s-refresh-error", "A refresh failed · the old numbers stay, and say how old they are",
    () => info("shipping", { err: true }),
    [["Error on refresh", "<p>As every screen with auto refresh: the data stays, an alert says the refresh failed and since when the numbers are, and the header's time turns red. Nothing is greyed out, so the last good numbers stay readable.</p>"]]);
  add("states", "s-gone", "The consumer no longer exists · the error with what to do",
    () => info("billing", { gone: true }),
    [["Error", "<p>ErrorState as today (NotFound), with Try again and a way back to the stream's consumers.</p>"],
     ["Light, dark, Vietnamese", "<p>Every frame follows the Theme and Language controls at the top; frame links take <code>&amp;theme=dark&amp;lang=vi</code>.</p>"]]);

  const PARTS = [
    ["read", "1 · Reading a consumer", "Its numbers in the order a message goes through them, each named once and explained where it stands"],
    ["list", "2 · The stream's consumers", "The same words and colours in the list, with health and a small bar"],
    ["states", "3 · States", "Before the Monitor's samples, loading, a failed refresh, a consumer that is gone"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk226nc-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk226nc-" + k, v); } catch { /* storage off */ } };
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
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#lab">Lab</a><a href="#questions">Open questions</a>';
    // Self-check for the translation: every string a frame drew in Vietnamese has an entry.
    if (LANG === "vi" && MISSING.size) console.warn("nats-consumer mockup: no Vietnamese for", JSON.stringify([...MISSING]));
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
