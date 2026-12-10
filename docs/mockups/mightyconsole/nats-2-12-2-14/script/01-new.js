  // ---------- NATS 2.12 and 2.14 (TSK-260): the shell with the server's version, two more streams in the tree, the stream tab's head ----------
  // SRV is the server a frame is drawn against: 2.14.10 unless the frame says 2.12.15 (the lab's image today).
  let SRV = "2.14.10";
  const LEVEL = () => (SRV.startsWith("2.14") ? 4 : 3);
  function statusBar(state = "Connected") {
    return `<footer class="m-status">
      <span class="it fg">${mk("nats", "sm")}NATS · edge-nats</span><span class="it"><span class="dot${state === "Connected" ? "" : " off"}"></span>${t(state)}</span>
      <span class="it" title="${at(t("JetStream API level {l}", { l: LEVEL() }))}">NATS ${SRV} · JetStream</span>
      <span class="flex"></span>
      <span class="it">${ic("person")}${P[WHO].n} · ${ROLE[WHO]}</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0</span>
    </footer>`;
  }
  // The tree of the consumer mockup with PAGEVIEWS (a counter stream) and REMINDERS (schedules on) under Streams.
  function pane(sel) {
    const s = (name, meta) => prow(2, name, { chev: name === sel ? "open" : "closed", icon: "database", sel: sel === name, meta });
    const tree = [
      prow(0, "edge-nats", { chev: "open", mark: true }),
      prow(1, t("Monitor"), { icon: "board", dot: "crit" }),
      prow(1, t("Server"), { icon: "server" }),
      prow(1, t("Subjects"), { chev: "closed", icon: "tag" }),
      prow(1, t("Streams"), { chev: "open", icon: "database", meta: "12" }),
      prow(2, "ORDERS", { chev: "open", icon: "database", sel: sel === "ORDERS" }),
      ...CONSUMERS.slice(0, 6).map((c) => prow(3, c.name, { icon: "people-queue", sel: sel === c.name, dot: c.mon && c.mon.level !== "ok" ? c.mon.level : "" })),
      prow(3, "…", { icon: "more-horizontal" }),
      s("PAGEVIEWS"), s("REMINDERS"), s("PAYMENTS"),
      prow(2, "…", { icon: "more-horizontal" }),
      prow(1, t("Key-Value"), { chev: "closed", icon: "braces", meta: "1" }),
      prow(1, t("Object Store"), { chev: "closed", icon: "box", meta: "1" }),
      prow(1, t("Services"), { icon: "plug-connected" }),
    ].join("");
    return `<aside class="m-pane layer anchor" aria-label="${t("NATS connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">NATS</div><div class="s">${t("{n} connections · {c} connected", { n: 2, c: 1 })}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">${t("Filter")}</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>
    </aside>`;
  }
  // A stream tab: its name, a badge per kind, the auto-refresh control (Off for the new views, AGENTS.md), its sub-tabs.
  // tabs: [key, label] pairs; the new views sit before Messages.
  function nHead(name, sub, kinds, tabs, selTab, o = {}) {
    const refresh = `<span class="cx-ar">${t("Updated {time}", { time: NOW })}</span><button class="b">${ic("arrow-clockwise")}${o.every || t("Off")}${ic("chevron-down", "sm")}</button>`;
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${name}<span class="cp" title="${t("Copy stream name")}">${ic("copy")}</span>${kinds.map((k) => bdg(k[1] || "neu", k[0])).join("")}</h2><p class="pg-sub">${sub}</p></div>
      <div class="pg-actions">${refresh}${o.actions || ""}<button class="b">${ic("edit")}${t("Edit")}</button><button class="b ib" aria-label="${t("More actions")}">${ic("more-horizontal")}</button></div></div>
      <div class="stabs" role="tablist">${tabs.map(([k, l]) => `<span class="stab${k === selTab ? " sel" : ""}" role="tab">${l}</span>`).join("")}</div>`;
  }
  const nFrame = (tabTitle, page, overlay = "", sel = tabTitle) => frameTabs({ tabs: [{ title: "ORDERS" }, { title: tabTitle, sel: true }], page, overlay, sel });
  // A switch with its own line of explanation and, when off for a reason, the reason in place of the hint.
  const nSw = (label, on, hint, o = {}) => `<div class="field nw-sw${o.dis ? " dis" : ""}"><label>${opSw(label, on, o.dis)}${o.badge || ""}${o.lock ? ic("lock-closed", "sm") : ""}</label>${o.why ? `<span class="hint nw-why">${ic(o.whyIcon || "lock-closed", "sm")}<span>${o.why}</span></span>` : `<span class="hint">${hint}</span>`}${o.extra || ""}</div>`;
  const lvl = (v) => `<span class="nw-lvl" title="${at(t("Needs NATS {v} or later", { v }))}">${v}</span>`;
  const big = (s) => s.replace(/\B(?=(\d{3})+(?!\d))/g, LANG === "vi" ? "." : ",");
