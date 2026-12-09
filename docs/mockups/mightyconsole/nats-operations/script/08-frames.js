  // ---------- Frames ----------
  const SCREENS = [];
  // Every frame starts as Bob; a frame for Vera or Alice sets WHO before the shell is drawn.
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html: () => { WHO = "bob"; return html(); }, notes });
  const info = (name, o = {}, overlay = "") => frame({ tab: name, page: infoPage(name, o), overlay });

  // 1 Pause and Resume (TSK-252), Edit (TSK-253)
  add("consumer", "c-pause", "billing: Pause… · until a preset end, with what pausing does",
    () => info("billing", {}, pauseDlg(CON("billing"))),
    [["Where", "<p>Pause sits in the consumer tab's head, beside Edit. NATS always pauses until a time (<code>pause_until</code>): there is no pause without an end, so the dialog asks for one. Presets 15 min, 1 hour, 24 hours, or a time (Open question 140).</p>"],
     ["What the lab showed", "<p>On NATS 2.12.15: while paused, a pull reader's fetch ends with 408 Request Timeout and gets nothing; the next fetch after Resume gets messages at once, a fetch left open during the pause does not. Messages awaiting ack and the place stay. An edit that does not mention <code>pause_until</code> keeps the pause.</p>"],
     ["Permission", "<p><code>nats.write</code>, risk Write, recorded in the audit log like every write. No typed confirmation: pausing loses nothing.</p>"]]);
  add("consumer", "c-pause-time", "invoice-mailer (push): Pause… · a time of its own, refused when it has already passed",
    () => info("invoice-mailer", {}, pauseDlg(CON("invoice-mailer"), { custom: true, past: true })),
    [["A time already gone", "<p>The server accepts a <code>pause_until</code> in the past and answers <i>not paused</i>: the dialog refuses it before sending, and says why.</p>"],
     ["Push", "<p>Checked in the lab: a push consumer stops sending while paused. After Resume it sent the waiting messages only when the next message arrived on the stream (nothing for 20 s otherwise); a pause that ended by itself sent them at its end. The dialog says so for push consumers.</p>"]]);
  add("consumer", "c-paused", "analytics, paused · the end and the time left in the head, Resume and Change the end",
    () => info("analytics"),
    [["Paused", "<p>The head shows <i>Paused until 18:00 · 7 h 7 min left</i> from <code>pause_until</code> and <code>pause_remaining</code> (NatsConsumerInfo gains both). Resume is the primary action and asks nothing; <i>Change the end…</i> opens the same dialog. The health line stays the Monitor's (neutral while its Paused rule is off).</p>"]]);
  add("consumer", "c-viewer", "billing for a viewer · Pause and Edit off, with the reason",
    () => info("billing", { viewer: true }),
    [["No permission", "<p>Vera is viewer on edge-nats: Pause, Edit and the More menu's write actions stay visible and off, with the reason on hover, as every write in Mightyconsole (DOC-25).</p>"]]);
  add("consumer", "c-edit", "billing: Edit… · the consumer form, keeping its place; what NATS cannot change is read only",
    () => info("billing", {}, editSheet(CON("billing"))),
    [["Keeps its place", "<p>Today a change means delete and create, and the consumer starts over. <i>Edit</i> sends the whole config with <code>action: update</code>: the lab showed delivered and the ack floor stay. A line at the top says so.</p>"],
     ["Read only, checked in the lab", "<p>NATS 2.12.15 refused, with 10012 <i>can not be updated</i>: deliver policy and its start, ack policy, replay policy, <b>max waiting pulls</b>, and pull to push. Those fields are read only with the reason. It accepted ack wait, max deliver, max ack pending, filter subjects, backoff, metadata, description, headers only, max batch and expires, inactive threshold, storage and replicas (Open question 141, amended).</p>"],
     ["Changed fields", "<p>A changed field shows what it was; the footer counts the changes.</p>"]]);
  add("consumer", "c-edit-invalid", "billing: Edit… scrolled · backoff, metadata, storage; a backoff longer than Max deliver allows",
    () => info("billing", {}, editSheet(CON("billing"), { scrolled: true, bad: true })),
    [["Backoff", "<p>New in the form (also when creating): the waits before each redelivery, in order, the last one repeating. The server needs Max deliver greater than the number of waits (10116): the form checks it and marks both fields. If the server still refuses something, the alert names its words and marks the field it names.</p>"],
     ["Metadata", "<p>Labels as key and value. The server adds its own <code>_nats.*</code> keys (version, API level): they are shown read only, never sent back changed.</p>"]]);
  add("consumer", "c-edit-saved", "billing after Save · the Info view with its place kept",
    () => info("billing", {}, toast(t("Updated billing: ack wait 60 s, max ack pending 50. Its place is kept."))),
    [["Result", "<p>The tab reads the consumer again; the toast lists what changed. The audit entry has the old and new values of each changed field.</p>"]]);

  const PARTS = [
    ["consumer", "1 · Pause, Resume and Edit a consumer", "TSK-252 and TSK-253: pause until a time, resume, and change a consumer without losing its place"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk263ops-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk263ops-" + k, v); } catch { /* storage off */ } };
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
    if (LANG === "vi" && MISSING.size) console.warn("nats-operations mockup: no Vietnamese for", JSON.stringify([...MISSING]));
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
