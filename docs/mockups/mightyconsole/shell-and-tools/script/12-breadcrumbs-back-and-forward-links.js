  // ---------- Breadcrumbs, back and forward, links (routing) ----------
  // A segment: [label, {icon, menu (has siblings), cur, hov, more (overflow)}]
  function crumbBar(segs, { back = true, fwd = false, backOpen = false, link = "", menu = "" } = {}) {
    const seg = ([label, o = {}], i) => `${i ? `<span class="crumb-sep">${ic("chevron-right", "sm")}</span>` : ""}<span class="crumb${o.cur ? " cur" : ""}${o.hov ? " hov" : ""}${o.more ? " more" : ""}"${o.cur ? ' aria-current="page"' : ""}>${o.icon ? ic(o.icon, "sm") : ""}${o.more ? ic("more-horizontal", "sm") : `<span>${label}</span>`}${o.menu ? ic("chevron-down", "sm") : ""}</span>`;
    return `<nav class="crumbs anchor" aria-label="Location">
        <button class="b ib nb${backOpen ? " on" : ""}" aria-label="Back" title="Back (Alt+Left)"${back ? "" : " disabled"}>${ic("arrow-left")}</button>
        <button class="b ib nb" aria-label="Forward" title="Forward (Alt+Right)"${fwd ? "" : " disabled"}>${ic("arrow-right")}</button>
        <span class="crumb-list">${segs.map(seg).join("")}</span>
        <span class="flex"></span>
        ${link ? `<span class="mono muted crumb-url" title="${link}">${link}</span>` : ""}
        <button class="b ib nb" aria-label="Copy link" title="Copy link">${ic("link")}</button>
        ${menu}
      </nav>`;
  }
  const withCrumbs = (html, bar) => html.replace('<div class="pg">', '<div class="pg">' + bar);
  function backMenu() {
    const e = (icon, label, sub, cur = false) => `<div class="mi${cur ? " hi" : ""}" role="menuitem">${ic(cur ? "checkmark" : icon, "sm")}<span>${label}</span><span class="d">${sub}</span></div>`;
    return `<div class="menu" role="menu" aria-label="Back history of this tab" style="left: var(--by-space-inset-md); top: calc(100% + 2px); min-width: 380px">
      <div class="mh">This tab</div>
      ${e("history", "History · order-48213", "now", true)}
      ${e("timer", "Timeline · order-48213", "1 min ago")}
      ${e("flow", "Workflows · orders", "ExecutionStatus = 'Running'")}
      ${e("flow", "Workflows · orders", "all")}
      ${e("folder", "Namespaces · prod-cluster", "4 min ago")}
      <div class="ms"></div>
      <div class="help">Back and Forward move inside this tab, as in a browser tab: Alt+Left and Alt+Right, the mouse's back and forward buttons, and the browser's own buttons. Right-click or hold Back for this list.</div>
    </div>`;
  }
  function crumbMenu() {
    const e = (label, sub, cur = false) => `<div class="mi${cur ? " hi" : ""}" role="menuitem">${cur ? ic("checkmark", "sm") : ic("folder", "sm")}<span>${label}</span><span class="d">${sub}</span></div>`;
    return `<div class="menu" role="menu" aria-label="Namespaces of prod-cluster" style="left: 232px; top: calc(100% + 2px)">
      <div class="mh">Namespaces of prod-cluster</div>
      ${e("orders", "6 schedules", true)}${e("payments", "3 schedules")}${e("default", "")}
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("list", "sm")}<span>All namespaces…</span></div>
      <div class="help">Switching keeps the view: Workflows in orders becomes Workflows in payments, with the same query.</div>
    </div>`;
  }
  function overflowMenu() {
    return `<div class="menu" role="menu" aria-label="Hidden path" style="left: 104px; top: calc(100% + 2px)">
      <div class="mi" role="menuitem">${ic("server", "sm")}<span>build-host</span></div>
      <div class="mi" role="menuitem">${ic("box-multiple", "sm")}<span>Containers</span></div>
      <div class="mi hi" role="menuitem">${ic("stack", "sm")}<span>shop</span><span class="d">Compose project</span></div>
    </div>`;
  }
  function missingProfile() {
    return `<div class="pg">${crumbBar([["prod-eu", { icon: "server" }], ["orders"], ["Workflows"], ["order-77120", { cur: true }]], { back: false, link: "/temporal/prod-eu/orders/workflows/order-77120/history" })}
      <div class="empty-state">
        ${ic("plug-disconnected", "es-ic")}
        <h2 class="pg-title">This link needs a Temporal profile named prod-eu</h2>
        <p class="pg-sub" style="white-space: normal; max-width: 560px; text-align: center">Profiles live in each browser, so a link opens only where a profile with that name exists. Nothing was sent anywhere. Create the profile, or import the colleague's export, and the link opens where it points.</p>
        <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">${ic("add")}Create profile prod-eu</button><button class="b">${ic("arrow-import")}Import profiles…</button><button class="b subtle">Open with another profile…</button></div>
        <dl class="kv" style="margin-top: var(--by-space-stack-lg)"><dt>Tool</dt><dd>Temporal</dd><dt>Profile</dt><dd class="mono">prod-eu</dd><dt>Where</dt><dd class="mono">orders › Workflows › order-77120 › History</dd></dl>
      </div>
    </div>`;
  }

