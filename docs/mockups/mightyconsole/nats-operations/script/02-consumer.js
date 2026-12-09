  // ---------- TSK-252 Pause and Resume, TSK-253 Edit: the consumer tab's head gets the actions (this replaces 04-info.js's head) ----------
  // o.viewer: Vera, who only reads; o.pausedNow: billing just paused for 1 h (the frame after the dialog).
  function head(c, o) {
    const paused = c.paused || o.pausedNow;
    const until = o.pausedNow ? "11:52" : c.pauseUntil;
    const left = o.pausedNow ? t("1 h left") : t("7 h 7 min left");
    if (o.viewer) WHO = "vera";
    const ar = o.err
      ? `<span class="cx-ar bad">${ic("error-circle", "sm")}${t("Not updated since {time}", { time: NOW })}</span>`
      : `<span class="cx-ar">${o.loading ? "" : t("Updated {time}", { time: NOW })}</span>`;
    const w = (icon, label, cls = "") => (o.viewer ? lockBtn(icon, label, t(ROLE_LOCK.write)) : `<button class="b${cls}">${ic(icon)}${label}</button>`);
    const pause = paused ? `${w("play", t("Resume"), " primary")}${w("clock", t("Change the end…"))}` : w("pause", t("Pause…"));
    // The end is on the health line (Paused until 18:00); the head adds the time left, from pause_remaining.
    const left2 = paused ? ` · <span class="op-paused" title="${at(t("pause_until {u}, as the server reports it", { u: until }))}">${ic("pause", "sm")}${t("paused")}, ${left}</span>` : "";
    const tip = o.viewer ? `<span class="tip" role="tooltip" style="top: 52px; inset-inline-end: 120px">${ic("lock-closed", "sm")}${t(ROLE_LOCK.write)}</span>` : "";
    return `<div class="pg-head" style="position: relative"><div class="pg-titles"><h2 class="pg-title">${c.name}<span class="cp" title="${t("Copy consumer name")}">${ic("copy")}</span>${bdg("neu", kindLabel(c))}</h2><p class="pg-sub">${t("Consumer of {s}", { s: "<b>ORDERS</b>" })}${left2}</p></div>
      <div class="pg-actions">${ar}<button class="b">${ic("arrow-clockwise")}${t("Every 2 s")}${ic("chevron-down", "sm")}</button>${pause}${w("edit", t("Edit…"))}<button class="b ib" aria-label="${t("More actions")}">${ic("more-horizontal")}</button></div>${tip}</div>
      <div class="stabs" role="tablist"><span class="stab sel" role="tab">${t("Info")}</span><span class="stab" role="tab">${t("Dead letters")} <span class="n">${c.mon ? c.mon.dead : 0}</span></span></div>`;
  }

  // Pause (Open question 140): NATS always pauses until a time. o.custom: "A time" chosen; o.past: a time already gone.
  function pauseDlg(c, o = {}) {
    const choice = o.custom ? "A time" : "1 hour";
    const pick = o.custom
      ? `<div class="fgrid">${field(t("Date"), `<div class="in val"><span class="t">${t("Today, 9 Dec 2026")}</span>${ic("calendar-clock", "sm")}</div>`)}${o.past ? errField(t("Time"), "09:30", t("Pick a time after now ({n}). A time already gone does not pause: the server takes it as not paused.", { n: "10:52" })) : field(t("Time"), input("18:00", "mono"))}</div>`
      : `<p class="op-until">${ic("clock", "sm")}${t("Until {u} today, {d} from now", { u: "<b>11:52</b>", d: t("1 h") })}</p>`;
    const push = c.kind === "push"
      ? `<li>${t("A push consumer stops sending. After Resume, the waiting messages go out when the next message arrives on ORDERS; when the pause ends by itself they go out at once.")}</li>`
      : `<li>${t("A reader's fetch ends with 408 Request Timeout and gets nothing. Its next fetch after the end gets messages; a fetch left open during the pause does not.")}</li>`;
    return `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${at(t("Pause {c}", { c: c.name }))}">
      <h2 class="dt">${t("Pause {c}", { c: c.name })}</h2>
      <p class="dd">${t("Nothing is delivered until the end you pick. Messages keep arriving on ORDERS and wait; they are delivered once it is resumed.")}</p>
      ${field(t("Until"), tg([t("15 min"), t("1 hour"), t("24 hours"), t("A time")], t(choice)))}
      ${pick}
      <div class="stack"><b>${t("While it is paused")}</b><ul class="op-ul">${push}<li>${t("Its place, its settings and the messages awaiting ack stay. An edit keeps the pause.")}</li></ul></div>
      <div class="df">${auditNote()}<button class="b">${t("Cancel")}</button><button class="b primary${o.past ? " dis" : ""}"${o.past ? " disabled" : ""}>${ic("pause")}${o.custom ? t("Pause until {u}", { u: o.past ? "09:30" : "18:00" }) : t("Pause until {u}", { u: "11:52" })}</button></div></div>`;
  }
  const toast = (text, icon = "checkmark-circle") => `<div class="toast" role="status">${ic(icon)}<span>${text}</span></div>`;

  // Edit (Open question 141, checked in the lab): what NATS cannot change is read only with the reason; the rest is the create form's.
  const CANT = "NATS cannot change this on an existing consumer.";
  function editSheet(c, o = {}) {
    const top = `<div class="op-keep">${ic("checkmark-circle", "sm")}<span>${t("Keeps its place: delivered up to {d} and acknowledged up to {f} stay as they are.", { d: nf(c.delivered.s), f: nf(c.floor.s) })}</span></div><p class="op-lockline">${ic("lock-closed", "sm")}${t("NATS cannot change the fields with a lock on an existing consumer.")}</p>`;
    const refused = o.refused ? al("bad", "error-circle", t("edge-nats refused the change"), t("{e} (10116). The field is marked below; nothing was changed.", { e: "<span class=\"mono\">max deliver is required to be &gt; length of backoff values</span>" })) : "";
    const ident = `<div class="fsec"><h3 class="fsec-t">${t("Name and description")}</h3><div class="fgrid">${roField(t("Name"), c.name, t(CANT), true)}${field(t("Description"), input("", "", t("What reads it, e.g. the billing service")))}</div></div>`;
    const deliv = `<div class="fsec"><h3 class="fsec-t">${t("Delivery")}</h3><div class="fgrid">
        ${roField(t("Pull or push"), t("Pull"), t("NATS cannot turn a pull consumer into a push one."), false, t("A pull consumer cannot become a push one."))}
        ${roField(t("Deliver"), t("All: from the first message"), t(CANT))}
        ${field(t("Filter subjects"), `<div class="in"><span class="t muted">${t("All the stream's subjects")}</span></div>`)}
        ${roField(t("Max waiting pulls"), "512", t(CANT), true)}
      </div></div>`;
    const steps = o.refused || o.bad ? ["1 s", "10 s", "1 min", "5 min", "15 min"] : ["1 s", "10 s", "1 min"];
    const backoff = `<div class="field full"><label>${t("Backoff")} <span class="op-new">${t("new")}</span>${inf(t("The wait before each redelivery, in order; the last one repeats. NATS uses it in place of the ack wait for redeliveries."))}</label>
        <div class="op-steps${o.bad || o.refused ? " bad" : ""}">${steps.map((s, i) => `<span class="op-step"><span class="n">${i + 1}</span><span class="mono">${s}</span>${ic("dismiss", "sm")}</span>`).join(`<span class="op-arr">${ic("chevron-right", "sm")}</span>`)}<button class="b sm subtle">${ic("add", "sm")}${t("Add a wait")}</button></div>
        ${o.bad || o.refused ? `<span class="err">${ic("error-circle", "sm")}<span>${t("{n} waits need Max deliver of {m} or more: a message is delivered once, then once after each wait.", { n: 5, m: 6 })}</span></span>` : `<span class="hint">${t("3 waits: 1 s, 10 s, then 1 min for every later one. Max deliver {m} allows it.", { m: c.maxDeliver })}</span>`}</div>`;
    const acks = `<div class="fsec"><h3 class="fsec-t">${t("Acknowledgements")}</h3><div class="fgrid">
        ${roField(t("Ack policy"), t("Explicit: each message"), t(CANT))}
        ${chgField(t("Ack wait"), "60 s", "30 s", t("Unacknowledged after it, a message is delivered again."))}
        ${o.bad || o.refused ? errField(t("Max deliver"), "5", t("Must be more than the 5 waits of the backoff.")) : field(t("Max deliver"), input(String(c.maxDeliver), "mono"), t("Deliveries of one message, the first included."))}
        ${chgField(t("Max ack pending"), "50", "10", t("Delivered and not acknowledged at once."))}
        ${backoff}
        ${roField(t("Replay"), t("Instant"), t(CANT))}
      </div></div>`;
    const meta = `<div class="fsec"><h3 class="fsec-t">${t("Metadata")} <span class="op-new">${t("new")}</span><span class="d">${t("Labels for people and tools; NATS does not read them.")}</span></h3>
        <div class="op-meta">${[["team", "payments", false], ["owner", "billing-svc", false], ["_nats.ver", "2.12.15", true], ["_nats.level", "1", true]].map(([k, v, lock]) => `<div class="in val mono${lock ? " op-ro" : ""}"><span class="t">${k}</span>${lock ? ic("lock-closed", "sm") : ""}</div><div class="in val mono${lock ? " op-ro" : ""}"><span class="t">${v}</span></div>${lock ? `<span class="op-why">${t("set by the server")}</span>` : `<button class="b ib sm" aria-label="${t("Remove")}">${ic("dismiss", "sm")}</button>`}`).join("")}</div>
        <button class="b sm subtle" style="align-self: flex-start">${ic("add", "sm")}${t("Add a label")}</button></div>`;
    const store = `<div class="fsec"><h3 class="fsec-t">${t("Storage")}</h3><div class="fgrid">${field(t("Kept in"), tg([t("As the stream"), t("Memory")], t("As the stream")), t("Memory is faster and is lost when the server restarts."))}${field(t("Replicas"), input(t("As the stream (3)")))}</div></div>`;
    const changes = o.bad || o.refused ? 3 : 2;
    const body = o.scrolled ? `${refused}${acks}${meta}${store}` : `${top}${ident}${deliv}${acks}`;
    return `<div class="scrim"></div><aside class="drw op-drw" role="dialog" aria-label="${at(t("Edit consumer {c}", { c: c.name }))}">
      <div class="sheet-h"><div style="flex: 1"><h2>${t("Edit consumer {c}", { c: c.name })}</h2><p>${t("of {s} on {p}", { s: "<b>ORDERS</b>", p: "edge-nats" })}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${body}</div>
      <div class="sheet-f"><span class="muted">${t("{n} changes", { n: changes })}</span><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary${o.bad ? " dis" : ""}"${o.bad ? " disabled" : ""}>${t("Save changes")}</button></div></aside>`;
  }
