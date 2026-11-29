  // ---------- Shell parts ----------
  function titleArea(tabs) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="Navigation">${ic("navigation")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((t) => `<div class="m-tab${t.sel ? " sel" : ""}" role="tab">${mk(t.tool, "sm")}<span>${t.title}</span>${t.live ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">Search commands</span>${kbd("Ctrl+K")}</button>
      <button class="b ib" aria-label="Settings">${ic("settings")}</button>
      <button class="b ib" aria-label="Help">${ic("question-circle")}</button>
    </header>`;
  }
  function statusBar(tool, profile) {
    return `<footer class="m-status">
      <span class="it fg">${mk(tool, "sm")}${byId(tool).label} · ${profile}</span>
      <span class="it"><span class="dot"></span>Connected</span>
      <span class="flex"></span>
      <span class="it">${ic("server")}127.0.0.1:7443</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0-alpha.3</span>
    </footer>`;
  }
  function navItem(t, { sel = false, pinned = false, rail = false, key = "", tip = "" } = {}) {
    const n = nConnected(t), bad = failed(t);
    const pd = rail && (n || bad) ? `<span class="pd${bad ? " bad" : ""}"></span>` : "";
    const meta = rail ? "" : `<span class="meta">${bad ? '<span class="dot bad"></span>' : ""}${n ? `<span class="dot"></span>${n}` : ""}${pinned ? ic("pin", "pin", true) : ""}</span>`;
    return `<div class="m-nav-item${sel ? " sel" : ""}" role="treeitem" aria-selected="${sel}" title="${t.label}${key}"><span class="markbox">${mk(t.id)}${pd}</span>${rail ? "" : `<span>${t.label}</span>`}${meta}${tip ? `<div class="tip" style="left: calc(100% + 8px); top: 50%; translate: 0 -50%">${tip}</div>` : ""}</div>`;
  }
  function drawerFooter(rail) {
    const it = (icon, label) => `<div class="m-nav-item hint">${ic(icon)}${rail ? "" : `<span>${label}</span>`}</div>`;
    return `<div class="m-nav-sep"></div>${it("settings", "Settings")}${it("info", "About")}`;
  }
  function drawerA(sel) {
    let h = "";
    for (const c of CATS6) {
      h += `<div class="m-nav-head">${c}</div>`;
      for (const t of TOOLS6.filter((x) => x.cat === c)) h += navItem(t, { sel: t.id === sel });
    }
    return `<nav class="m-drawer" aria-label="Tools"><div class="scroll" role="tree">${h}</div>${drawerFooter(false)}</nav>`;
  }
  function drawerAMany(sel) {
    const pinned = ["temporal", "kafka", "k8s"];
    let h = `<div class="in">${ic("search")}<span class="t">Find a tool</span>${kbd("Alt+Shift+T")}</div>`;
    h += `<div class="m-nav-head">Pinned</div>`;
    for (const id of pinned) h += navItem(byId(id), { sel: id === sel, pinned: true });
    const open = { "Workflows and agents": true, Messaging: true };
    for (const c of ["Messaging", "Data stores", "Infrastructure", "Observability", "Workflows and agents"]) {
      const list = TOOLS22.filter((x) => x.cat === c && !pinned.includes(x.id));
      h += `<div class="m-nav-head">${ic(open[c] ? "chevron-down" : "chevron-right")}${c}<span class="n">${list.length}</span></div>`;
      if (open[c]) for (const t of list) h += navItem(t, { sel: t.id === sel });
    }
    return `<nav class="m-drawer" aria-label="Tools"><div class="scroll" role="tree">${h}</div>${drawerFooter(false)}</nav>`;
  }
  function railA(sel, showTip = false) {
    let h = "";
    CATS6.forEach((c, i) => {
      if (i) h += `<div class="m-nav-sep"></div>`;
      for (const t of TOOLS6.filter((x) => x.cat === c)) h += navItem(t, { sel: t.id === sel, rail: true, tip: showTip && t.id === "temporal" ? `Temporal · 1 connected ${kbd("Alt+Shift+5")}` : "" });
    });
    return `<nav class="m-rail" aria-label="Tools" role="tree">${h}<span class="flex"></span>${drawerFooter(true)}</nav>`;
  }
  function railC(sel) {
    let h = TOOLS6.map((t) => navItem(t, { sel: t.id === sel, rail: true })).join("");
    return `<nav class="m-rail" aria-label="Tools" role="tree">${h}<div class="m-nav-sep"></div><div class="m-nav-item sel" title="More tools">${ic("apps")}</div><span class="flex"></span>${drawerFooter(true)}</nav>`;
  }
  function flyoutC() {
    let h = "";
    for (const c of ["Messaging", "Data stores", "Infrastructure", "Observability", "Workflows and agents"]) {
      const list = TOOLS22.filter((x) => x.cat === c);
      h += `<div><div class="m-nav-head">${c}</div>${list.map((t) => navItem(t, { pinned: TOOLS6.includes(t) })).join("")}</div>`;
    }
    return `<div class="flyout" role="dialog" aria-label="More tools" style="left: 52px; top: 8px">
      <div class="in">${ic("search")}<span class="t">Find a tool</span></div>
      <div class="grid">${h}</div>
      <div class="foot">Pinned tools stay on the rail in this order; Alt+Shift+1…9 follow it. Drag to reorder, or use the pin.</div>
    </div>`;
  }
  // A tree row: [depth, label, {icon|mark, chev, sel, meta, status, group}]
  function row(depth, label, o = {}) {
    const pad = `padding-inline-start: calc(var(--by-space-inline-sm) + ${depth} * var(--by-space-4))`;
    const chev = o.chev === "open" ? ic("chevron-down", "chev") : o.chev === "closed" ? ic("chevron-right", "chev") : '<span class="sp"></span>';
    let lead = "";
    if (o.mark) lead = `<span class="markbox">${mk(o.mark, "sm")}${o.status ? `<span class="pd${o.status === "failed" ? " bad" : o.status === "off" ? " off" : ""}"></span>` : ""}</span>`;
    else if (o.icon) lead = ic(o.icon, "ri");
    return `<div class="m-row${o.sel ? " sel" : ""}${o.group ? " group" : ""}${o.err ? " err" : ""}" role="treeitem" style="${pad}">${chev}${lead}<span>${label}</span>${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div>`;
  }
  function connPane(toolId, tree) {
    const t = byId(toolId);
    const n = t.conns.length, c = nConnected(t);
    return `<aside class="m-pane layer" aria-label="${t.label} connections">
      <div class="m-pane-head"><div class="tt"><div class="t">${t.label}</div><div class="s">${n} connection${n === 1 ? "" : "s"} · ${c} connected</div></div>
        <button class="b ib" aria-label="Import profiles">${ic("arrow-import")}</button><button class="b ib" aria-label="Add connection">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">Filter</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>
    </aside>`;
  }
  const TREE = {
    temporal: (sel) => [
      row(0, "prod-cluster", { chev: "open", mark: "temporal", status: "connected" }),
      row(1, "Namespaces", { icon: "list", meta: "3", sel: sel === "namespaces" }),
      row(1, "orders", { chev: "open", icon: "folder" }),
      row(2, "Workflows", { chev: "open", icon: "flow", sel: sel === "workflows" }),
      row(3, "Failed today", { icon: "filter" }),
      row(2, "Activities", { icon: "flash", sel: sel === "activities" }),
      row(2, "Schedules", { icon: "calendar-clock", meta: "6", sel: sel === "schedules" }),
      row(2, "Task queues", { chev: "closed", icon: "people-queue" }),
      row(2, "Workers", { icon: "server", meta: "7", sel: sel === "workers" }),
      row(1, "payments", { chev: "closed", icon: "folder" }),
      row(1, "default", { chev: "closed", icon: "folder" }),
      row(0, "local-dev", { chev: "closed", mark: "temporal", status: "off" }),
    ].join(""),
    langgraph: (sel) => [
      row(0, "agents-dev", { chev: "open", mark: "langgraph", status: "connected" }),
      row(1, "Assistants", { icon: "board", meta: "4" }),
      row(1, "Threads", { icon: "chat", sel: sel === "threads", meta: "312" }),
      row(1, "Store", { icon: "database" }),
      row(0, "staging-agents", { chev: "closed", mark: "langgraph", status: "off" }),
    ].join(""),
  };
  function treeB() {
    const g = (t, open, children) => row(0, t.label, { chev: open ? "open" : "closed", mark: t.id, group: true, meta: `${nConnected(t)} of ${t.conns.length}` }) + (open ? children : "");
    const prof = (t, i, extra = "") => { const [name, st] = t.conns[i]; return row(1, name, { chev: st === "connected" ? "open" : "closed", mark: t.id, status: st, err: st === "failed" }) + extra; };
    const T = (id) => byId(id);
    return [
      g(T("langgraph"), true, prof(T("langgraph"), 0, row(2, "Assistants", { icon: "board", meta: "4" }) + row(2, "Threads", { icon: "chat", meta: "312", sel: true }) + row(2, "Store", { icon: "database" })) + prof(T("langgraph"), 1)),
      g(T("temporal"), true, prof(T("temporal"), 0, row(2, "orders", { chev: "closed", icon: "folder" }) + row(2, "payments", { chev: "closed", icon: "folder" })) + prof(T("temporal"), 1)),
      g(T("kafka"), true, row(1, "orders-dev", { chev: "closed", mark: "kafka", status: "connected" }) + prof(T("kafka"), 1)),
      g(T("nats"), false), g(T("k8s"), false),
      g(T("docker"), true, row(1, "build-host", { chev: "closed", mark: "docker", status: "connected" }) + row(1, "edge-01", { chev: "closed", mark: "docker", status: "failed", err: true, meta: "Failed" })),
    ].join("");
  }
  function paneB() {
    return `<aside class="m-pane layer" aria-label="Connections" style="width: 320px">
      <div class="m-pane-head"><div class="tt"><div class="t">Connections</div><div class="s">12 in 6 tools · 6 connected</div></div>
        <button class="b ib" aria-label="Import profiles">${ic("arrow-import")}</button><button class="b sm" style="height: var(--by-size-control-md)">${ic("add")}New${ic("chevron-down", "sm")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">Filter connections and resources</span></div></div>
      <div class="m-tree" role="tree">${treeB()}</div>
    </aside>`;
  }

