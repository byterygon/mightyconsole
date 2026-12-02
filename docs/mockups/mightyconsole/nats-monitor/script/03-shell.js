
  // ---------- Shell (as the running app draws it; the workspaces mockup's, with the tool list collapsed to a rail) ----------
  function titleArea(tabs, acct) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="${t("Expand the tool list")}">${ic("panel-left-contract")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((x) => `<div class="m-tab${x.sel ? " sel" : ""}" role="tab">${x.tool ? mk(x.tool, "sm") : ic(x.icon, "sm")}<span>${x.title}</span>${x.live ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">${t("Search commands")}</span>${kbd("Ctrl+K")}</button>
      <button class="b ib" aria-label="${t("Settings")}">${ic("settings")}</button>
      <button class="b ib" aria-label="${t("Help")}">${ic("question-circle")}</button>
      <button class="acct" aria-label="Account: ${P[acct].n}">${P[acct].i}</button>
    </header>`;
  }
  const ROLE = { alice: "admin", bob: "operator", dan: "viewer", finn: "no role on edge-nats" };
  function statusBar(user, state = "Connected") {
    return `<footer class="m-status">
      <span class="it fg">${mk("nats", "sm")}NATS · edge-nats</span><span class="it"><span class="dot${state === "Connected" ? "" : " off"}"></span>${t(state)}</span>
      <span class="flex"></span>
      <span class="it">${ic("person")}${P[user].n} · ${ROLE[user]}</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0</span>
    </footer>`;
  }
  const rail = () => `<nav class="m-rail" aria-label="Tools">${CATS.map((c) => TOOLS.filter((x) => x.cat === c).map((x) => `<div class="m-nav-item${x.id === "nats" ? " sel" : ""}" title="${x.label}"><span class="markbox">${mk(x.id)}</span></div>`).join("")).join('<div class="m-nav-sep"></div>')}</nav>`;
  // The NATS pane: edge-nats open, the Monitor node selected (or the consumer, for the Consumer tab's frames).
  const prow = (d, label, o = {}) => `<div class="m-row${o.sel ? " sel" : ""}" role="treeitem" style="padding-inline-start: calc(var(--by-space-inline-sm) + ${d} * var(--by-space-4))">${o.chev ? ic(o.chev === "open" ? "chevron-down" : "chevron-right", "chev") : '<span class="sp"></span>'}${o.mark ? `<span class="markbox">${mk("nats", "sm")}<span class="pd${o.off ? " off" : ""}"></span></span>` : ic(o.icon, "ri")}<span>${label}</span>${o.meta ? `<span class="meta">${o.meta}</span>` : ""}${o.dot ? `<span class="tdot ${o.dot}" aria-label="${t(o.dot === "crit" ? "Critical" : "Warning")}"></span>` : ""}</div>`;
  function pane(sel = "monitor") {
    const tree = [
      prow(0, "edge-nats", { chev: "open", mark: true }),
      prow(1, t("Monitor"), { icon: "board", sel: sel === "monitor", dot: "crit" }),
      prow(1, t("Server"), { icon: "server" }),
      prow(1, t("Subjects"), { chev: "closed", icon: "tag" }),
      prow(1, t("Streams"), { chev: "open", icon: "database", meta: "10" }),
      prow(2, "ORDERS", { chev: "open", icon: "database" }),
      prow(3, "billing", { icon: "people-queue" }),
      prow(3, "fraud-check", { icon: "people-queue", sel: sel === "fraud-check" }),
      prow(3, "shipping", { icon: "people-queue" }),
      prow(3, "analytics", { icon: "people-queue" }),
      prow(2, "PAYMENTS", { chev: "closed", icon: "database" }),
      prow(2, "INVENTORY", { chev: "closed", icon: "database" }),
      prow(2, "AUDIT_MIRROR", { chev: "closed", icon: "database" }),
      prow(2, "…", { icon: "more-horizontal" }),
      prow(1, t("Key-Value"), { chev: "closed", icon: "braces", meta: "1" }),
      prow(1, t("Object Store"), { chev: "closed", icon: "box", meta: "1" }),
      prow(1, t("Services"), { icon: "plug-connected" }),
      prow(0, "lab-nats", { chev: "closed", mark: true, off: true }),
    ].join("");
    return `<aside class="m-pane layer anchor" aria-label="${t("NATS connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">NATS</div><div class="s">${t("{n} connections · {c} connected", { n: 2, c: 1 })}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">${t("Filter")}</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>
    </aside>`;
  }
  const content = (inner) => `<main class="m-content layer">${inner}</main>`;
  // One frame: the title area with its tabs, rail, pane, the page, the status bar, and overlays.
  const frame = ({ user = "alice", tab = "monitor", page, overlay = "", state, sel, tree = tab !== "monitor" }) => {
    const tabs = [
      { tool: "nats", title: t("Monitor · {c}", { c: "edge-nats" }), sel: tab === "monitor", live: tab === "monitor" },
      { tool: "nats", title: "ORDERS" },
      { tool: "nats", title: "fraud-check", sel: tab === "fraud-check" },
      { tool: "nats", title: "Subscribe orders.>", live: true },
    ];
    return `<div class="mc" data-frame lang="${LANG}">${titleArea(tabs, user)}<div class="m-body">${rail()}${tree ? pane(sel ?? tab) : ""}${content(page)}</div>${statusBar(user, state)}${overlay}</div>`;
  };
