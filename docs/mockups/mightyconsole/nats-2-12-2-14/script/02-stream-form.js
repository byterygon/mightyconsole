  // ---------- 1 · The stream form: the four switches of NATS 2.12 and 2.14 (Open questions 156 to 158, 161) ----------
  // o.create: Create stream PAGEVIEWS on 2.14 (a counter stream); otherwise Edit stream ORDERS on 2.12.15, turning schedules on.
  function pubSection(o = {}) {
    const v214 = LEVEL() >= 4;
    const need214 = t("Needs NATS 2.14; edge-nats runs {v}.", { v: SRV });
    const rows = o.create
      ? [
          nSw(t("Counter stream"), true, "", { badge: lvl("2.12"), extra: `<span class="hint">${t("Each message adds its Nats-Incr to its subject's total; the payload stays empty.")}</span><span class="hint nw-why">${ic("warning", "sm")}<span>${t("Only when creating: NATS cannot turn counters on or off later.")}</span></span><span class="hint">${ic("info", "sm")} ${t("To keep only each total, set Max messages per subject to 1. Kept as it is, every change stays as a message.")}</span>` }),
          nSw(t("Message schedules"), false, "", { badge: lvl("2.12"), dis: true, why: t("Not on a counter stream: NATS refuses both together.") }),
          nSw(t("Atomic batch publish"), true, t("Publish up to 1,000 messages that are all stored, or none. Can be turned off later."), { badge: lvl("2.12") }),
          nSw(t("Batch publish (fast ingest)"), false, t("For programs that publish at volume, stored as they arrive. Mightyconsole shows it; it does not publish with it."), { badge: lvl("2.14") }),
        ]
      : [
          `<div class="field nw-sw"><label>${opSw(t("Counter stream"), false, true)}${lvl("2.12")}${ic("lock-closed", "sm")}</label><span class="hint nw-why">${ic("lock-closed", "sm")}<span>${t("Only when creating: NATS cannot turn counters on or off later.")}</span></span></div>`,
          nSw(t("Message schedules"), true, "", { badge: `${lvl("2.12")}<span class="op-new">${t("changed")}</span>`, extra: al("warn", "warning", t("Once on, schedules cannot be turned off"), t("NATS refuses to turn message schedules off again (checked in the lab). It also turns on rollup, which a schedule uses to replace the one before it on its subject.")) }),
          nSw(t("Atomic batch publish"), false, t("Publish up to 1,000 messages that are all stored, or none. Can be turned off later."), { badge: lvl("2.12") }),
          nSw(t("Batch publish (fast ingest)"), false, "", { badge: lvl("2.14"), dis: !v214, why: v214 ? "" : need214, whyIcon: "info" }),
        ];
    return `<div class="fsec"><h3 class="fsec-t">${t("Publishing")} <span class="op-new">${t("new")}</span><span class="d">${t("What publishers may do on this stream")}</span></h3>${rows.join("")}</div>`;
  }
  function streamFormSheet(o = {}) {
    const name = o.create ? "PAGEVIEWS" : "ORDERS";
    const ident = o.create
      ? `<div class="fsec"><h3 class="fsec-t">${t("Name and subjects")}</h3><div class="fgrid">${field(t("Name"), input("PAGEVIEWS", "mono"))}${field(t("Subjects"), `<div class="tagset in val"><span class="tag mono">pageviews.&gt;${ic("dismiss")}</span></div>`)}</div></div>
         <div class="fsec"><h3 class="fsec-t">${t("Storage and limits")}</h3><div class="fgrid">
           ${field(t("Storage"), tg([t("File"), t("Memory")], t("File")))}
           ${roField(t("Retention"), t("Limits"), t("A counter stream keeps limits retention: NATS refuses interest and work queue."), false, t("Set by Counter stream: NATS allows only limits."))}
           ${roField(t("Discard"), t("Old"), t("A counter stream cannot discard new messages."), false, t("Set by Counter stream."))}
           ${field(t("Max messages per subject"), input("1", "mono"), t("1 keeps only each subject's total."))}
         </div></div>`
      : `<p class="op-lockline">${ic("info", "sm")}${t("Scrolled past Name, Storage and limits, Message TTL.")}</p>`;
    const ttl = o.create ? `<div class="fsec"><h3 class="fsec-t">${t("Message TTL")}</h3>${nSw(t("Allow a TTL on each message (Nats-TTL)"), false, "", { dis: true, why: t("Not on a counter stream: NATS refuses both together.") })}</div>` : "";
    const changes = o.create ? "" : `<span class="muted">${t("1 change")}</span>`;
    return `<div class="scrim"></div><aside class="drw op-drw" role="dialog" aria-label="${at(o.create ? t("Create stream") : t("Edit stream {s}", { s: name }))}">
      <div class="sheet-h"><div style="flex: 1"><h2>${o.create ? t("Create stream") : t("Edit stream {s}", { s: name })}</h2><p>${t("on {p} · NATS {v}", { p: "edge-nats", v: SRV })}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${ident}${pubSection(o)}${ttl}</div>
      <div class="sheet-f">${changes}<span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary">${o.create ? t("Create stream") : t("Save changes")}</button></div></aside>`;
  }
