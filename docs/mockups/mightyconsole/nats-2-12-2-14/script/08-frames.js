  // ---------- Frames ----------
  const SCREENS = [];
  // Every frame starts as Bob on NATS 2.14.10; a frame for Alice or on 2.12.15 sets WHO or SRV before the shell is drawn.
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html: () => { WHO = "bob"; SRV = "2.14.10"; return html(); }, notes });
  const on212 = (f) => () => { SRV = "2.12.15"; return f(); };
  const asAlice = (f) => () => { WHO = "alice"; return f(); };
  const pv = (overlay = "", o = {}) => nFrame("PAGEVIEWS", countersPage(o), overlay);
  const rm = (overlay = "", o = {}) => nFrame("REMINDERS", schedulesPage(o), overlay);
  const pubF = (page) => frameTabs({ tabs: [{ title: "ORDERS" }, { title: t("Publish"), sel: true }], page, sel: "" });
  const billing = (overlay) => frame({ tab: "billing", page: infoPage("billing", {}), overlay });

  // 1 The stream form (Open questions 156 to 158, 161)
  add("stream", "f-create", "Create stream PAGEVIEWS on NATS 2.14 · Publishing: a counter stream, and what it rules out",
    () => nFrame("PAGEVIEWS", countersPage(), streamFormSheet({ create: true })),
    [["A new section", "<p><i>Publishing</i> holds the four switches of NATS 2.12 and 2.14, each with the version it needs. The levels come from <code>$JS.API.INFO</code> (<code>api.level</code> 3 on 2.12, 4 on 2.14), read once per connection (Open question 156).</p>"],
     ["Counter stream", "<p>Lab: only at create; turning it on later, even on an empty stream, or off is refused (10052). It needs limits retention and discard old and rules out message TTL and schedules (10052), so those fields are set or off with the reason. The hint suggests Max messages per subject 1 to keep only the totals (Open question 157).</p>"],
     ["Batch publish", "<p>The 2.14 fast-ingest flag is shown and kept; Mightyconsole does not publish with it (Open question 161).</p>"]]);
  add("stream", "f-edit-212", "Edit stream ORDERS on NATS 2.12.15 · counters locked, schedules one way, batch publish needs 2.14",
    on212(() => frameTabs({ tabs: sTabs("ORDERS"), page: streamInfoPage(), overlay: streamFormSheet(), sel: "ORDERS" })),
    [["One way", "<p>Lab: schedules can be turned on later, also on a stream with messages, and never off (10052): the warning shows before Save, as for message TTL. The server turns rollup on with it.</p>"],
     ["Older server", "<p>NATS 2.12 refuses a stream config that names <code>allow_batched</code> (10025, unknown field), so the switch is off with the version, and the form never sends it. The stream update keeps every flag the form does not show (§6.8.2).</p>"]]);

  // 2 Counters (Open question 157)
  add("counters", "n-view", "PAGEVIEWS, Counters · each subject's total, its last change, what the sources added",
    on212(() => pv()),
    [["Where", "<p>A <i>Counters</i> tab before Messages, only on counter streams. A total is the subject's last message (<code>{\"val\":\"…\"}</code>), read by direct get; up to 1,000 subjects, then narrow with the filter. Auto refresh, Off by default as every new screen.</p>"],
     ["Exact", "<p>Totals are decimal strings of any size (lab: 10<sup>24</sup> and more); the screen never turns them into JavaScript numbers. <i>From the sources</i> reads <code>Nats-Counter-Sources</code>.</p>"],
     ["Dead letters", "<p>Deliver again drops every <code>Nats-*</code> header, so a copy would have no increment and a payload, which the server refuses (10169): it is off on counter streams, with that reason.</p>"]]);
  add("counters", "n-add", "Add… · an increment, and the total the server answers",
    on212(() => pv(addDlg())),
    [["Add", "<p><code>nats.write</code>, Write, audited with subject, increment and total. Lab: <code>+1</code>, <code>-2</code>, <code>0</code> and 25 digits are taken; text is 10171. A fresh <code>Nats-Msg-Id</code> per press makes a retry safe (lab: a repeat answers <code>duplicate</code> and counts nothing).</p>"]]);
  add("counters", "n-publish", "Publish to stream on a counter subject · Increment in place of the payload",
    on212(() => pubF(counterPublishPage())),
    [["Composer", "<p>A subject of a counter stream turns the payload box into <i>Increment</i>; the ack shows the total. Lab: a payload is 10170, no increment 10169, <code>Nats-Expected-Last-Subject-Sequence</code> 10171.</p>"]]);
  add("counters", "n-zero", "Start again from 0… · a purge of the subject, Destructive",
    on212(asAlice(() => pv(zeroDlg()))),
    [["Start again", "<p>Lab: after the subject is purged the next increment answers 1. It is the stream purge by subject, so it keeps the purge's risk: <code>nats.destroy</code>, Destructive, no typed name (one subject).</p>"]]);

  // 3 Message schedules (Open questions 158, 159)
  add("schedules", "sc-view", "REMINDERS on NATS 2.12 · Schedules: what waits to be sent, and when",
    on212(() => rm("", { warn: true })),
    [["The list", "<p>The last message of each subject under the filter that carries <code>Nats-Schedule</code> (the server has no list of schedules). When, in your zone with UTC on hover; where it sends; the payload size. On 2.12 every schedule is <code>@at</code>.</p>"],
     ["Seen as messages", "<p>Lab: a consumer whose filter takes the schedule subjects counts a schedule as pending until it fires. The view says so when a consumer of the stream overlaps them.</p>"]]);
  add("schedules", "sc-new", "New schedule… on NATS 2.12 · at a time, replacing the one already on that subject",
    on212(() => rm(scheduleSheet())),
    [["At a time", "<p>The only kind 2.12 takes (lab: every other pattern is 10189). Sent as UTC to the second; a time already gone fires at once in the lab, so the form refuses it.</p>"],
     ["One per subject", "<p>Lab: publishing again to a schedule subject replaces the schedule (rollup); the form names the one it replaces. Target: a literal subject of the same stream, not the schedule subject (10190).</p>"],
     ["TTL", "<p><code>Nats-Schedule-TTL</code> needs message TTL on the stream (10166), so the switch is off here with the reason.</p>"]]);
  add("schedules", "sc-new-cron", "New schedule… on NATS 2.14 · every day at 09:00 in a time zone, sending a subject's last message",
    () => rm(scheduleSheet({ cron: true })),
    [["2.14", "<p>Lab: <code>@every</code> (at least 1 s), six-field cron, <code>@hourly</code> and <code>@daily</code>, a time zone with cron, and <code>Nats-Schedule-Source</code>. The next three runs are worked out in the browser from the pattern and the zone.</p>"],
     ["After a run", "<p>The sent message has <code>Nats-Scheduler</code> and <code>Nats-Schedule-Next</code>; a repeating schedule stays, an <code>@at</code> one is removed.</p>"]]);
  add("schedules", "sc-cancel", "Cancel schedule… · its subject is purged if it still holds a schedule",
    () => rm(cancelDlg()),
    [["Cancel", "<p>Lab: removing the schedule's message cancels it; on a deny-delete stream the delete is refused (10057) and a purge of the subject works, so Cancel is a purge of that one subject after checking it still holds a schedule. Drawn as <code>nats.write</code>, Write, with a confirmation (Open question 159, Needs human).</p>"]]);

  // 4 Atomic batch publish (Open question 161)
  add("batch", "b-list", "Publish to stream, Batch · twelve messages, all stored or none",
    () => pubF(batchPage()),
    [["Batch", "<p>A second choice under <i>Publish to stream</i>. The Mightyconsole server sends the messages with <code>Nats-Batch-Id</code> and <code>-Sequence</code> and commits the last, so the server's 10 s window (lab: 5 s fine, 12 s gone) is not the browser's. Lab: up to 1,000 (10199); the ack has the batch id and the count, on 2.12 too.</p>"],
     ["Permission", "<p><code>nats.write</code>, Write, as publishing; the audit entry has the stream, the count and the sequences, never payloads.</p>"]]);
  add("batch", "b-refused", "Batch refused · an id already stored, nothing stored",
    () => pubF(batchPage({ refused: true })),
    [["All or none", "<p>Lab: a repeated <code>Nats-Msg-Id</code> (10201), a failed <code>Nats-Expected-*</code> check (10071, 10164) or a gap refuse the whole batch. The server does not name the message; the screen points at the ones that could be it. What can be checked before sending is checked.</p>"]]);

  // 5 Consumer reset (Open question 160)
  add("reset", "r-old", "billing on NATS 2.12 · More: Reset position off, needing 2.14",
    on212(() => billing(moreMenu())),
    [["Version", "<p>Lab: NATS 2.12 does not answer <code>CONSUMER.RESET</code> (the request times out), so the item is off with the version and the server refuses the call before sending (Open question 156).</p>"]]);
  add("reset", "r-dialog", "Reset position of billing · deliver again what is not acknowledged",
    asAlice(() => billing(resetDlg())),
    [["Choices", "<p>Lab on 2.14.10: no sequence goes back to the ack floor; a sequence makes it the next delivered (also past the end); deliver new, last and last per subject refuse any sequence, and none below the start sequence (10204), so those choices are off with the reason on such consumers. A pause stays; consumer sequences restart.</p>"],
     ["Risk", "<p>Drawn as <code>nats.destroy</code>, Destructive, a confirmation with the counts and no typed name (Open question 160, Needs human). <i>Reset consumer here…</i> on a message row of Messages opens the same dialog with that sequence.</p>"]]);
  add("reset", "r-skip", "Reset position of billing · skip to the end: 4,822 messages never delivered",
    asAlice(() => billing(resetDlg({ skip: true }))),
    [["Skip", "<p>The count is what billing has not finished: not delivered yet plus awaiting ack. The messages stay in ORDERS for other consumers.</p>"]]);

  const PARTS = [
    ["stream", "1 · The stream form", "Counters, schedules, atomic and batch publish as switches, each with the NATS version it needs"],
    ["counters", "2 · Counters", "A counter stream's totals, Add, Publish with an increment, start a subject again from 0"],
    ["schedules", "3 · Message schedules", "What waits to be sent, a new schedule at a time (2.12) or repeating (2.14), cancel"],
    ["batch", "4 · Atomic batch publish", "Up to 1,000 messages stored together or not at all"],
    ["reset", "5 · Consumer reset (NATS 2.14)", "Deliver again, from a sequence, or skip to the end; off on older servers"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk260n-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk260n-" + k, v); } catch { /* storage off */ } };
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
    if (LANG === "vi" && MISSING.size) console.warn("nats-2-12-2-14 mockup: no Vietnamese for", JSON.stringify([...MISSING]));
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
