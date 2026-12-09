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

  // 2 Publish to a stream (TSK-254) and per-message TTL (TSK-256)
  const pub = (o, overlay = "") => frameTabs({ tabs: [{ title: "ORDERS" }, { title: t("Publish"), sel: true }], page: publishPage(o), overlay, sel: "" });
  add("publish", "p-ack", "Publish to stream · the ack: stream and sequence",
    () => pub({}),
    [["A third mode", "<p>Publish and Request go through core NATS and show no ack. <i>Publish to stream</i> waits for the stream's PubAck and shows where the message was stored (Open question 142). The subject says which stream takes it before sending.</p>"],
     ["Headers stay headers", "<p><code>Nats-Msg-Id</code> and <code>Nats-Expected-*</code> are plain header rows, no fields of their own; the result explains what they did.</p>"],
     ["Permission", "<p>As Publish today: <code>nats.write</code>, recorded with subject, stream and sequence, never the payload.</p>"]]);
  add("publish", "p-dup", "Publish to stream · a duplicate inside the window",
    () => pub({ result: "dup" }),
    [["Duplicate", "<p>Lab: publishing the same Nats-Msg-Id again inside the duplicate window answers the first copy's sequence with <code>duplicate: true</code> and stores nothing. The result says that in words, in amber, not as an error.</p>"]]);
  add("publish", "p-refused", "Publish to stream · refused by the stream, with the reason",
    () => pub({ result: "refused" }),
    [["Refusals", "<p>From the lab: 10071 wrong last sequence (the text names the stream's last sequence, also for the per-subject check, so the screen does not call it the subject's), 10060 expected stream, 10166 TTL off, 10165 TTL not valid; a subject no stream takes is <i>no responders</i> and reads <i>No stream takes this subject</i>. The form stays as it was.</p>"]]);
  add("publish", "p-ttl", "Publish to stream on SESSIONS · the TTL field, shown only where the stream allows it",
    () => pub({ ttl: true }),
    [["TTL", "<p>The field appears only for a subject of a stream with message TTL on (Open question 144); it sends <code>Nats-TTL</code>. Lab: at least 1 s (500ms and text refused, 10165), <code>never</code> valid. The ack says when the message goes.</p>"]]);

  // 3 The stream: delete one message (TSK-255), settings and TTL (TSK-256, TSK-257), cluster (TSK-259)
  const st = (page, overlay = "", sel = "ORDERS") => frameTabs({ tabs: sTabs(sel), page, overlay, sel });
  add("stream", "s-msg-menu", "ORDERS, Messages · a message's menu: Delete message…",
    () => { WHO = "alice"; return st(messagesPage({ menu: true })); },
    [["Where", "<p>Each message row of the Messages view gets a menu; <i>Delete message…</i> is at its end, in red (Open question 143). Alice is admin: she has <code>nats.destroy</code>.</p>"]]);
  add("stream", "s-msg-delete", "Delete message… · the destroy confirmation, naming stream and sequence",
    () => { WHO = "alice"; return st(messagesPage(), deleteMsgDlg()); },
    [["Confirmation", "<p>The destroy confirmation of DOC-25, without a typed name: it is one message. It says what happens to consumers: lab, a message awaiting ack that is deleted leaves Awaiting ack. A plain delete (<code>no_erase</code>); secure erase is not offered.</p>"],
     ["After", "<p>The row goes; a sequence already deleted (10043) or past the end (10057 <i>stream store EOF</i>) reads <i>No message at sequence N</i>.</p>"]]);
  add("stream", "s-msg-locked", "The same menu for an operator · Delete off, needing nats.destroy",
    () => st(messagesPage({ menu: true, locked: true })),
    [["Off, with the reason", "<p>Bob reads and writes but does not delete. On a stream with deny-delete or a sealed one the item is off for everyone, with that reason (lab: 10057, 10109). A mirror accepts deletes, but the item stays off there by default: the mirror would no longer match its source (Open question 143).</p>"]]);
  add("stream", "s-edit-ttl", "Edit stream ORDERS · Message TTL, one way, and the new Advanced section",
    () => st(streamInfoPage(), streamSheet()),
    [["Message TTL", "<p>Lab: once on it cannot be turned off (10052), so a warning shows as soon as it is switched on, before Save. Subject delete marker TTL is at least 1 s.</p>"],
     ["Advanced", "<p>Metadata, subject transform, republish, placement and consumer limits, kept today on update but never shown (Open question 148). First sequence is read only after create: the server accepts a change and ignores it. Storage and retention to or from work-queue stay read only, as now.</p>"]]);
  add("stream", "s-info", "ORDERS, Info · the settings now shown, and the cluster with Step down",
    () => st(streamInfoPage()),
    [["Info", "<p>The settings that are set show under <i>Settings</i>, each with a hint. The cluster part lists the peers; <i>Step down leader…</i> is under them and each peer has a menu with <i>Remove from the stream…</i> (Open question 145).</p>"]]);
  add("stream", "s-stepdown", "Step down leader… · a Write with a confirmation",
    () => st(streamInfoPage(), stepdownDlg()),
    [["Stepdown", "<p>Lab: the leader moves to another current replica; for a consumer too (in its tab's More menu). <code>nats.write</code>, Write, audited. On one server every cluster call answers 10010, so the actions do not show there.</p>"]]);
  add("stream", "s-peer-remove", "Remove nats-3 from ORDERS · Destructive, typed name, and no server to take its place",
    () => { WHO = "alice"; return st(streamInfoPage(), peerRemoveDlg()); },
    [["Peer remove", "<p><code>nats.destroy</code>, Destructive, the typed stream name (Open question 145). Lab: with 3 servers and R3 the server answered 10075 <i>peer remap failed</i> and still removed the peer, leaving 2 of 3; the dialog warns before, and the tab reads the stream again after any answer.</p>"]]);
  add("stream", "s-r1", "AUDIT, one replica · Step down and Remove off, because the messages would be lost",
    () => st(streamInfoPage({ r1: true }), "", "AUDIT"),
    [["R1", "<p>Lab: on an R1 stream peer remove answered success and the stream came back on another server <b>empty</b> (5 messages to 0); stepdown answered success and did nothing. Both stay off with the reason.</p>"]]);

  // 4 Priority groups (TSK-258)
  add("groups", "g-info", "workers · its priority groups, who holds the pin, Unpin",
    () => frame({ tab: "workers", page: workersPage() }),
    [["Groups", "<p>Under the bar of layout A: one line per group, the pinned client and since when, from <code>priority_groups</code> of the consumer info. Lab: the first pull of a group is pinned (Nats-Pin-Id); other clients get 408 until the pin times out (Open question 149).</p>"]]);
  add("groups", "g-unpin", "Unpin… · a short confirmation",
    () => frame({ tab: "workers", page: workersPage(), overlay: unpinDlg() }),
    [["Unpin", "<p><code>nats.write</code>, Write, audited. Lab: after Unpin nobody is pinned until the next pull; an unknown group is 10160.</p>"]]);
  add("groups", "g-form", "Edit consumer workers · Priority groups (pull only)",
    () => frame({ tab: "workers", page: workersPage(), overlay: groupsSheet() }),
    [["Form", "<p>Policy none, overflow or pinned client, the groups and the pin timeout, in the consumer form (create and edit). Lab: push consumers are refused (10178), so the section is off for them; policy and groups change on edit.</p>"]]);

  // 5 Key-Value and Object Store (TSK-256 KV TTL, TSK-261)
  add("buckets", "k-put-ttl", "sessions, Put key · a TTL for the key",
    () => frameB("sessions", kvPage("sessions"), putSheet("sessions")),
    [["Per-key TTL", "<p>Only on a bucket with per-key TTL (limit markers). Lab: the key expired on time and left a delete marker, so watchers see it. The keys list shows when each expires.</p>"]]);
  add("buckets", "k-put-nottl", "flags, Put key · TTL off, with the reason and the way to turn it on",
    () => frameB("flags", kvPage("flags"), putSheet("flags")),
    [["Off", "<p>Lab: a TTL on a bucket without it is refused (10166). The field shows off with the reason and a link to Edit bucket.</p>"]]);
  add("buckets", "k-edit", "Edit bucket flags · what NATS can change; per-key TTL is one way",
    () => frameB("flags", kvPage("flags"), bucketSheet()),
    [["Edit bucket", "<p>Lab: description, history, TTL, max bytes, max value size and replicas update; storage is refused, so it is read only. Per-key TTL can be turned on for an existing bucket, never off (Open question 150).</p>"]]);
  add("buckets", "o-object", "docs · an object's metadata now editable, links in the list",
    () => frameB("docs", objPage()),
    [["Metadata and links", "<p>Name, description and headers are edited in the object pane (TSK-261). Links show in the list with an arrow to what they point at; <i>Add a link to it…</i> starts one. Seal and Delete store are in More.</p>"]]);
  add("buckets", "o-link", "Add a link · to an object or a whole bucket",
    () => frameB("docs", objPage(), linkDlg()),
    [["Links", "<p>A link is an entry that points; Get follows it. Links are a client convention of the Object Store, not a server feature: not checked in the lab.</p>"]]);
  add("buckets", "o-watch", "docs, Watch · puts and deletes as they happen",
    () => frameB("docs", objPage({ watch: true })),
    [["Watch", "<p>A live list of the bucket's changes while the tab is open (lab: a put and a delete each arrive, the delete marked deleted). Stop watching ends it.</p>"]]);
  add("buckets", "o-seal", "Seal docs · Destructive and one way, typed name",
    () => { WHO = "alice"; return frameB("docs", objPage(), sealDlg()); },
    [["Seal", "<p>Lab: a sealed store still reads; put and delete are refused (10109); unseal is refused (10052); its TTL can still change and objects still age out; the store can still be deleted. So <code>nats.destroy</code>, Destructive, typed name (Open question 150).</p>"]]);
  add("buckets", "o-sealed", "docs once sealed · read only, said once at the top",
    () => frameB("docs", objPage({ sealed: true })),
    [["Sealed", "<p>The badge, one alert with what still happens, and the change actions off with the reason.</p>"]]);

  const PARTS = [
    ["consumer", "1 · Pause, Resume and Edit a consumer", "TSK-252 and TSK-253: pause until a time, resume, and change a consumer without losing its place"],
    ["publish", "2 · Publish to a stream", "TSK-254 and the TTL of TSK-256: the stream's ack, a duplicate, a refusal, a message that expires"],
    ["stream", "3 · The stream", "TSK-255 delete one message, TSK-256 and TSK-257 the stream form, TSK-259 stepdown and peer remove"],
    ["groups", "4 · Priority groups", "TSK-258: which client holds the pin, Unpin, the form"],
    ["buckets", "5 · Key-Value and Object Store", "TSK-256 per-key TTL and TSK-261: edit a bucket, metadata, links, watch, seal"],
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
