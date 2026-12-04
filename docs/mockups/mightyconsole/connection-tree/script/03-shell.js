
  // ---------- Shell (as the running app draws it) ----------
  function titleArea(tabs, acct, acctOn = false, gearOn = false) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="Collapse the tool list">${ic("panel-left-contract")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((t) => `<div class="m-tab${t.sel ? " sel" : ""}" role="tab">${t.tool ? mk(t.tool, "sm") : ic(t.icon, "sm")}<span>${t.title}</span>${t.live ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">Search commands</span>${kbd("Ctrl+K")}</button>
      <button class="b ib${gearOn ? " pressed" : ""}" aria-label="Settings">${ic("settings")}</button>
      <button class="b ib" aria-label="Help">${ic("question-circle")}</button>
      <button class="acct${acctOn ? " on" : ""}" aria-label="Account: ${P[acct].n}">${P[acct].i}</button>
    </header>`;
  }
  function statusBar(user, role, tool, profile, state = "Connected") {
    return `<footer class="m-status">
      ${tool ? `<span class="it fg">${mk(tool, "sm")}${byId(tool).label}${profile ? ` · ${profile}` : ""}</span>${profile ? `<span class="it"><span class="dot${state === "Connected" ? "" : " off"}"></span>${state}</span>` : ""}` : ""}
      <span class="flex"></span>
      <span class="it">${ic("person")}${P[user].n} · ${role}</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0</span>
    </footer>`;
  }
  function drawer(selTool) {
    let h = "";
    for (const c of CATS) {
      h += `<div class="m-nav-head">${c}</div>`;
      for (const t of TOOLS.filter((x) => x.cat === c)) h += `<div class="m-nav-item${t.id === selTool ? " sel" : ""}" role="treeitem"><span class="markbox">${mk(t.id)}</span><span>${t.label}</span><span class="meta">${t.n ? `<span class="dot"></span>${t.n}` : ""}</span></div>`;
    }
    return `<nav class="m-drawer" aria-label="Tools"><div class="scroll" role="tree">${h}</div><div class="m-nav-sep"></div><div class="m-nav-item hint">${ic("chevron-left")}<span>Collapse the tool list</span></div><div class="m-nav-item hint">${ic("info")}<span>About Mightyconsole</span></div></nav>`;
  }
  const content = (inner) => `<main class="m-content layer">${inner}</main>`;
  const ROLE = { alice: "admin", bob: "operator", carol: "member", dan: "viewer", erin: "member", eve: "operator", hana: "member" };
  const frame = ({ tabs = [], body, overlay = "", user, status = ["nats", "nats-prod"], acctOn = false, gearOn = false, state }) =>
    `<div class="mc" data-frame>${titleArea(tabs, user, acctOn, gearOn)}<div class="m-body">${body}</div>${statusBar(user, ROLE[user], status?.[0], status?.[1], state)}${overlay}</div>`;
  const shell = (o) => frame({ ...o, body: drawer(o.tool ?? "nats") + (o.pane ?? "") + content(o.page) });
