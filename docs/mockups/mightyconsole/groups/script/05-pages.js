  // ---------- Pages ----------
  function natsStreams({ owner = "support", role = "group admin", ro = false } = {}) {
    const rows = [["ORDERS", "orders.>", "1,284,911", "2.1 GiB", "File · 3 replicas"], ["SUPPORT_TICKETS", "tickets.>", "48,207", "96 MiB", "File · 3 replicas"], ["ESCALATIONS", "tickets.escalated.>", "1,930", "4.2 MiB", "File · 1 replica"], ["AUDIT_MIRROR", "audit.>", "611,004", "880 MiB", "File · 3 replicas"]];
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Streams</h2><p class="pg-sub">support-nats · owned by <b>${owner}</b> · you use it as <b>${role}</b></p></div>
      <div class="pg-actions"><button class="b${ro ? " dis" : ""}"${ro ? ' title="viewer can read only. A group admin of support can change your member role."' : ""}>${ic("delete")}Purge</button><button class="b primary${ro ? " dis" : ""}">${ic("add")}New stream</button></div></div>
      <div class="pg-bar"><div class="in" style="width: 320px">${ic("filter")}<span class="t">Filter streams</span></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Stream</th><th>Subjects</th><th class="r">Messages</th><th class="r">Size</th><th>Storage</th></tr></thead><tbody>${rows.map((r, i) => `<tr${i === 0 ? ' class="sel"' : ""}><td><b>${r[0]}</b></td><td class="mono">${r[1]}</td><td class="r">${r[2]}</td><td class="r">${r[3]}</td><td class="muted">${r[4]}</td></tr>`).join("")}</tbody></table></div></div></div>`;
  }
  const bobTabs = (selT = "streams") => [
    { tool: "nats", title: "Streams · support-nats", sel: selT === "streams", live: true },
    { icon: "people-queue", title: "support", sel: selT === "group" },
    { tool: "kafka", title: "orders-support", sel: false },
  ];

  // Group page
  function groupPage(gk, { you = "bob", tab = "members", search = false, roleMenu = false, ro = false } = {}) {
    const g = G[gk];
    const isAdmin = g.admins.includes(you) && !ro;
    const tabs = [["members", "Members", g.members.length], ["connections", "Connections", g.conns.length + g.hosts.length + g.routes.length]];
    if (isAdmin) tabs.push(["settings", "Settings", ""]);
    const head = `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${ic("people-queue")}${g.name} ${kind(g.kind)}${isAdmin ? bdg("ok", "You are a group admin") : bdg("neu", `You are a member · ${g.role}`)}</h2><p class="pg-sub">${g.desc}</p></div>
      <div class="pg-actions">${isAdmin ? `<button class="b">${ic("edit")}Edit description</button><button class="b primary">${ic("add")}Add${ic("chevron-down", "sm")}</button>` : ""}</div></div>
      <dl class="facts"><div><dt>Member role ${inf("What members can do on this group's connections, and only there. It is not a role anywhere else.")}</dt><dd><b>${g.role}</b></dd></div><div><dt>Group admins</dt><dd>${g.admins.map((a) => P[a].n).join(", ")}</dd></div><div><dt>Members</dt><dd>${g.members.length}${g.kind === "idp" ? " at their last sign-in" : ""}</dd></div><div><dt>Connections</dt><dd>${g.conns.length} · ${g.hosts.length} SSH host · ${g.routes.length} route${g.routes.length === 1 ? "" : "s"}</dd></div></dl>
      <div class="stabs" role="tablist">${tabs.map(([k, l, n]) => `<div class="stab${k === tab ? " sel" : ""}" role="tab" data-tab="${k}">${l}${n !== "" ? ` <span class="n">${n}</span>` : ""}</div>`).join("")}</div>`;
    // Members
    let mem = "";
    if (isAdmin && g.kind === "local") mem += `<div class="pg-bar anchor"><div class="in${search ? " val focus" : ""}" style="width: 360px">${ic("person")}<span class="t">${search ? 'da<span class="caret"></span>' : "Add a person by name"}</span></div><span class="small">Changes apply at their next call; a removed person is signed out.</span>
      ${search ? `<div class="menu" role="listbox" style="left: var(--by-space-inset-lg); top: calc(100% + 2px); width: 360px"><div class="mi hi" role="option">${av("dan")}<span>Dan Okafor</span><span class="d">Add</span></div><div class="mi" role="option"><span class="av">DK</span><span>Dana Kim</span><span class="d">Add</span></div><div class="mi" role="option"><span class="av">DW</span><span>David Weiss</span><span class="d">Add</span></div><div class="help">Display names of people who signed in here at least once. Type 2 or more letters; up to 20 shown.</div></div>` : ""}</div>`;
    if (g.kind === "idp") mem += `<div class="pg-bar"><span class="small" style="display: inline-flex; gap: var(--by-space-inline-sm); align-items: center">${ic("lock-closed", "sm")}Members come from the identity provider and change at their next sign-in. ${inf("Someone removed in the identity provider keeps access until they sign in again or their session reaches its time limit. A tenant administrator can end their sessions at once.")}</span></div>`;
    const rowsM = g.members.map((m) => {
      const adm = g.admins.includes(m);
      const acts = !isAdmin ? "" : `<span class="rowacts">${adm ? `<button class="b subtle sm">Remove as group admin</button>` : `<button class="b subtle sm">Make group admin</button>`}${g.kind === "local" ? `<button class="b subtle sm ib" aria-label="Remove ${P[m].n}" title="Remove from ${g.name}">${ic("delete", "sm")}</button>` : ""}</span>`;
      return `<tr><td>${who(m, you)}</td><td>${adm ? bdg("ok", "Group admin") : `Member · <span class="muted">${g.role}</span>`}</td><td class="muted">${m === "bob" ? "12 Nov 2026" : m === "carol" ? "14 Nov 2026" : "27 Nov 2026"}${g.kind === "idp" ? " · sign-in" : ""}</td><td class="r">${acts}</td></tr>`;
    }).join("");
    if (!isAdmin) mem += `<div style="padding: var(--by-space-stack-md) var(--by-space-inset-lg) 0">${al("info", "info", `You use ${g.name}'s connections as ${g.role}`, `Only its group admins (${g.admins.map((a) => P[a].n).join(", ")}) change members, the member role and the connections.`)}</div>`;
    mem += `<div class="pg-region"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Person</th><th>In ${g.name}</th><th>${g.kind === "idp" ? "Seen" : "Added"}</th><th class="r"><span class="sr-only">Actions</span></th></tr></thead><tbody>${rowsM}</tbody></table></div>
      </div>`;
    // Connections
    const cAct = (n) => isAdmin ? `<span class="rowacts"><button class="b subtle sm ib" title="Edit" aria-label="Edit ${n}">${ic("edit", "sm")}</button><button class="b subtle sm ib" title="Move to…" aria-label="Move ${n}">${ic("arrow-export", "sm")}</button><button class="b subtle sm ib" title="Delete" aria-label="Delete ${n}">${ic("delete", "sm")}</button></span>` : `<button class="b subtle sm">${ic("open", "sm")}Open</button>`;
    const conns = `<div class="pg-region" style="overflow: hidden"><div class="tbl-wrap"><table class="tbl tight"><thead><tr><th>Connection</th><th>Tool</th><th>Connects to</th><th>Route</th><th>Secrets</th><th class="r"></th></tr></thead><tbody>${g.conns.map((c) => `<tr><td><b>${c[1]}</b></td><td><span class="who">${mk(c[0], "sm")}${byId(c[0]).label}</span></td><td class="mono">${c[2]}</td><td>${c[3]}</td><td class="muted">${c[5] === "—" ? "—" : `${c[5]} · write-only`}</td><td class="r">${cAct(c[1])}</td></tr>`).join("")}</tbody></table>
      <div class="dsec" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg) 0"><div class="dsec-h"><h4>SSH hosts <span class="n">${g.hosts.length}</span></h4><h4 style="margin-inline-start: var(--by-space-8)">Routes <span class="n">${g.routes.length}</span></h4></div>
      <div class="tagset">${g.hosts.map((h) => `<span class="tag lock">${ic("server")}<b>${h[0]}</b>&nbsp;<span class="mono muted">${h[2]}@${h[1]}</span></span>`).join("")}${g.routes.map((r) => `<span class="tag lock">${ic("flow")}<b>${r[0]}</b>&nbsp;<span class="muted">${r[1]}</span></span>`).join("")}</div>
      <p class="rt-note">${ic("info", "sm")}<span>${g.name}'s connections can use only ${g.name}'s SSH hosts and routes.</span></p></div></div></div>`;
    // Settings
    const roleOpts = `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); width: 100%"><div class="mi" role="option">${ic("subtract", "sm")}<span>member</span><span class="d">Sees the connections, opens nothing</span></div><div class="mi hi" role="option">${ic("checkmark", "sm")}<span>viewer</span><span class="d">Read · default</span></div><div class="mi" role="option"><span class="sp" style="width: 16px"></span><span>operator</span><span class="d">Read and write, exec</span></div><div class="mi" role="option"><span class="sp" style="width: 16px"></span><span>support-triage</span><span class="d">Custom</span></div><div class="help">Roles with an administration permission are not offered.</div></div>`;
    const settings = `<div class="pg-region" style="padding: var(--by-space-inset-lg); display: grid; grid-template-columns: 1fr 1fr; gap: var(--by-space-6); align-content: start">
      <div class="fsec">${field("Description", `<div class="in ta">${g.desc}</div><span class="cnt">${g.desc.length} / 500</span>`, "Shown to members and in Users and roles.")}
        ${field(`Member role ${inf("Applies to support's connections only, never elsewhere. Lowering it signs out the members it affects.")}`, `<div class="anchor">${sel(g.role, roleMenu ? "focus" : "")}${roleMenu ? roleOpts : ""}</div>`, "What members can do on this group's connections.")}</div>
      <div class="fsec">
        <div class="dsec"><div class="dsec-h"><h4>Group admins <span class="n">${g.admins.length}</span></h4><span class="r"><button class="b sm">${ic("add", "sm")}Appoint a member</button></span></div>
          <div class="ppl">${g.admins.map((a) => `<div class="p">${who(a, you)}<span class="sp2"></span><button class="b subtle sm">Remove</button></div>`).join("")}</div>
          <span class="small">Group admins manage members and connections. Only current members can be group admins.</span></div>
        <div class="dsec"><div class="dsec-h"><h4>Also from tenant administrators ${inf("Mappings set in Users and roles. Everyone you add to support gets these roles too, beyond support's own connections.")}</h4></div>
          ${g.maps.map((m) => `<div class="tagset"><span class="tag lock">${ic("shield")}<b>${m[0]}</b>&nbsp;<span class="muted">on ${m[1]}</span></span></div>`).join("")}
          <span class="small">Adding someone to support hands them these roles.</span></div>
      </div></div>`;
    const panes = `<div class="tabpane" data-pane="members"${tab === "members" ? "" : " hidden"}>${mem}</div><div class="tabpane" data-pane="connections"${tab === "connections" ? "" : " hidden"}>${conns}</div>${isAdmin ? `<div class="tabpane" data-pane="settings"${tab === "settings" ? "" : " hidden"}>${settings}</div>` : ""}`;
    return `<div class="pg" data-tabs>${head}<div style="flex: 1; min-height: 0; display: flex; flex-direction: column">${panes}</div></div>`.replace(/class="tabpane"/g, 'class="tabpane" style="flex: 1; min-height: 0; display: flex; flex-direction: column"');
  }

  // Drawers (Add connection, SSH host)
  function addConnDrawer({ routeMenu = false, you = "bob" } = {}) {
    const routeList = `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); width: 100%">
      <div class="mh">support's routes</div>
      <div class="mi hi" role="option">${ic("checkmark", "sm")}<span>via-support-bastion</span><span class="d">SSH · support-bastion</span></div>
      <div class="mi" role="option"><span style="width: 16px"></span><span>Direct</span><span class="d">No route</span></div>
      <div class="ms"></div>
      <div class="mh">Not for support connections</div>
      <div class="mi" role="option" aria-disabled="true" style="color: var(--by-color-fg-disabled)">${ic("lock-closed", "sm")}<span>prod</span><span class="d">Shared</span></div>
      <div class="mi" role="option" aria-disabled="true" style="color: var(--by-color-fg-disabled)">${ic("lock-closed", "sm")}<span>lab-jump</span><span class="d">Your personal</span></div>
      <div class="help">A support connection uses only support's SSH hosts and routes. A shared jump host and its key stay with the tenant; ask a tenant administrator for one of support's own.</div></div>`;
    return `<div class="scrim"></div><aside class="drw" role="dialog" aria-label="Add NATS connection">
      <div class="sheet-h"><div class="pg-titles"><h2 class="pg-title">${mk("nats")}Add NATS connection</h2><p class="pg-sub">Kept on the server. Secrets are write-only.</p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="sheet-b">
        <div class="fgrid">${field("Name", `<div class="in val"><span class="t">support-nats-eu</span></div>`)}${field("Servers", `<div class="in val"><span class="t mono">nats://nats-eu.support.internal:4222</span></div>`)}</div>
        <div class="fsec"><h3 class="fsec-t">Owner <span class="d">who uses and manages it</span></h3>
          <div class="opts" role="radiogroup" aria-label="Owner" data-owner-group>
            ${opt("own", `${ic("person", "sm")}Personal`, "Only you.", { hint: "Your personal SSH hosts and routes." })}
            ${opt("own", `${ic("people-queue", "sm")}support ${kind("local")}`, "Members use it as viewer. Group admins manage it.", { sel: true, hint: "support's SSH hosts and routes only." })}
          </div>
          <span class="hint" style="font-size: var(--by-text-caption-1-size); color: var(--by-color-fg-muted)">Groups appear where you are a group admin. Shared needs profiles.manage. ${inf("Later moves: personal → a group you run, group → shared. A group connection never becomes personal.")}</span>
        </div>
        <div class="fsec"><h3 class="fsec-t">Connect through</h3>
          ${field(`Route ${inf("A group connection can name only its group's SSH hosts and routes.")}`, `<div class="anchor">${sel("via-support-bastion", routeMenu ? "focus" : "")}${routeMenu ? routeList : ""}</div>`, `<span data-owner-hint>support's SSH hosts and routes only.</span>`)}
        </div>
        <div class="fsec"><h3 class="fsec-t">Secrets <span class="d">write-only</span></h3>
          <div class="fgrid">${field("User", `<div class="in val"><span class="t">support-ro</span></div>`)}${field("Password", `<div class="in"><span class="t">Set a password</span>${ic("key", "sm")}</div>`, "Group admins set it; members connect and never see it.")}</div>
        </div>
      </div>
      <div class="sheet-f"><button class="b">${ic("plug-connected")}Test</button><span class="flex"></span><button class="b">Cancel</button><button class="b primary">Add to support</button></div>
    </aside>`;
  }

  function settingsNav(selN) {
    return `<nav class="set-nav" aria-label="Settings sections">${[["options", "General"], ["flow", "Routes"], ["server", "SSH hosts"], ["branch-fork", "Network map"], ["window", "Appearance"]].map(([i, l]) => `<div class="si${l === selN ? " sel" : ""}">${ic(i)}<span>${l}</span></div>`).join("")}</nav>`;
  }
  function hostsPage() {
    const rows = [["lab-jump", "jump.lab.internal:22", "bob", "Personal", "Key"], ["support-bastion", "bastion.support.internal:22", "support-ops", "support", "Key"], ["ops-jump", "jump.ops.internal:22", "deploy", "platform-ops", "Key"], ["bastion-prod", "bastion.prod.internal:22", "relay", "Shared", "Key"]];
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">SSH hosts</h2><p class="pg-sub">The machines routes and Docker connections go through, by owner</p></div><div class="pg-actions"><button class="b primary">${ic("add")}New SSH host</button></div></div>
      <div class="pg-bar"><div class="chips"><span class="chip sel">All <span class="n">4</span></span><span class="chip">Personal <span class="n">1</span></span><span class="chip">support <span class="n">1</span></span><span class="chip">platform-ops <span class="n">1</span></span><span class="chip">Shared <span class="n">1</span></span></div></div>
      <div class="pg-region"><table class="tbl"><thead><tr><th>Host</th><th>Address</th><th>User</th><th>Owner</th></tr></thead><tbody>${rows.map((r) => `<tr><td><b>${r[0]}</b></td><td class="mono">${r[1]}</td><td class="mono">${r[2]}</td><td>${r[3] === "Personal" ? `<span class="who">${ic("person", "sm")}Personal</span>` : r[3] === "Shared" ? `<span class="who">${ic("globe", "sm")}Shared</span>` : `<span class="who">${ic("people-queue", "sm")}${r[3]}</span>`}</td></tr>`).join("")}</tbody></table></div></div>`;
  }
  function hostDrawer() {
    return `<div class="scrim"></div><aside class="drw" role="dialog" aria-label="New SSH host">
      <div class="sheet-h"><div class="pg-titles"><h2 class="pg-title">${ic("server")}New SSH host</h2><p class="pg-sub">Saved once; routes and Docker connections pick it.</p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="sheet-b">
        <div class="fgrid">${field("Name", `<div class="in val"><span class="t">support-bastion-eu</span></div>`)}${field("Address", `<div class="in val"><span class="t mono">bastion-eu.support.internal:22</span></div>`)}${field("User", `<div class="in val"><span class="t mono">support-ops</span></div>`)}${field("Key", `<div class="in"><span class="t">Paste a private key</span>${ic("key", "sm")}</div>`, "Write-only.")}</div>
        <div class="fsec"><h3 class="fsec-t">Owner</h3>
          <div class="opts" role="radiogroup" aria-label="Owner">
            ${opt("own-h", `${ic("person", "sm")}Personal`, "Only your connections and routes can use it.")}
            ${opt("own-h", `${ic("people-queue", "sm")}support ${kind("local")}`, "Only support's connections and routes can use it. Members never see the key.", { sel: true })}
          </div>
          <span class="hint" style="font-size: var(--by-text-caption-1-size); color: var(--by-color-fg-muted)">You are a group admin of support only. ${inf("platform-ops is not listed: you are a member there, not a group admin. Shared needs profiles.manage.")}</span>
        </div>
        ${al("info", "info", "Trust the host key on first connect", "Its fingerprint is checked when you test it or a route first uses it.")}
      </div>
      <div class="sheet-f"><button class="b">${ic("plug-connected")}Test</button><span class="flex"></span><button class="b">Cancel</button><button class="b primary">Add to support</button></div></aside>`;
  }

  // Users and roles dialog
  function adminDlg(tab, inner, extra = "") {
    return `<div class="scrim"></div><div class="dlgxl" role="dialog" aria-label="Users and roles">
      <div class="dh"><div class="tt"><h2 class="dt">Users and roles</h2><p class="dd">Who can use this server, what each role allows, and the groups people work in. Changes apply to the next call.</p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="stabs" role="tablist">${["Users", "Roles", "Groups"].map((t) => `<div class="stab${t === tab ? " sel" : ""}" role="tab">${t}</div>`).join("")}</div>
      <div class="db">${inner}</div>${extra}</div>`;
  }
  const aliceTree = () => sec("Personal", { icon: "person", n: 1 }, conn(0, "alice-sandbox")) + sec("Shared", { icon: "globe", n: 2 }, conn(0, "edge-nats", { status: "connected", sel: true }) + conn(0, "prod-nats"));
  const aliceBg = (overlay) => shell({ user: "alice", tabs: [{ tool: "nats", title: "Streams · edge-nats", sel: true, live: true }], pane: pane("nats", "3 connections · 1 connected", aliceTree()), page: natsStreams({ owner: "Shared", role: "admin" }).replace("support-nats", "edge-nats"), status: ["nats", "edge-nats"], overlay });

  const GROUPS_ROWS = [
    { k: "support", kind: "local", mem: "2", adm: "Bob Nguyen", roles: [["viewer", "orders-prod"], ["operator", "tickets-dev"]], conns: "5 · 1 host · 1 route" },
    { k: "platform-ops", kind: "idp", mem: "3 at sign-in", adm: "Dan Okafor", roles: [["operator", "everywhere"]], conns: "2 · 1 host" },
    { k: "oncall", kind: "local", mem: "2", adm: '<span class="strike">Eve Larsen</span> ' + bdg("warn", "No effect", "Its roles hold admin.*"), roles: [["admin", "everywhere", true]], conns: "0" },
    { k: "ops", kind: "local", mem: bdg("warn", "Not created", "A pinned mapping names local:ops, but the group does not exist. Its members would get admin."), adm: "—", roles: [["admin", "everywhere", true]], conns: "—" },
    { k: "sre", kind: "idp", mem: "1 at sign-in", adm: '<span class="muted">—</span>', roles: [], conns: "0", seen: true },
  ];
  const roleTag = ([r, w, pin]) => `<span class="tag${pin ? " lock" : ""}" title="${pin ? "Set in the configuration" : ""}">${pin ? ic("lock-closed") : ""}<b>${r}</b>&nbsp;<span class="muted">${w}</span></span>`;
  function groupsTable(selK = "", narrow = false) {
    const rows = GROUPS_ROWS.map((g) => narrow
      ? `<tr${g.k === selK ? ' class="sel"' : ""}><td><b>${g.k}</b> ${kind(g.kind)}</td><td class="r muted">${g.mem.replace(" at sign-in", "")}</td></tr>`
      : `<tr${g.k === selK ? ' class="sel"' : ""}><td><b>${g.k}</b>${g.seen ? ` <span class="small">seen at sign-in</span>` : ""}</td><td>${kind(g.kind)}</td><td>${g.mem}</td><td>${g.adm}</td><td><span class="tagset">${g.roles.length ? g.roles.map(roleTag).join("") : '<span class="muted">No role</span>'}</span></td><td class="muted">${g.conns}</td></tr>`).join("");
    const head = narrow ? `<tr><th>Group</th><th class="r">Members</th></tr>` : `<tr><th>Group</th><th>Kind</th><th>Members</th><th>Group admins</th><th>Roles</th><th>Connections</th></tr>`;
    return `<table class="tbl" aria-label="Groups"><thead>${head}</thead><tbody>${rows}</tbody></table>`;
  }
  function groupsList(extraDlg = "") {
    return adminDlg("Groups", `<div class="pg-bar" style="padding-top: var(--by-space-stack-md)"><div class="in" style="width: 300px">${ic("filter")}<span class="t">Find a group</span></div>${sel("Kind: any")}<span class="flex"></span><button class="b primary">${ic("add")}New group</button></div>
      <div class="pg-region">${groupsTable("", false)}
      <div class="pg-foot" style="border-top: 0">${ic("info", "sm")}<span>IdP groups are listed once someone signs in with them. Locked roles are set in the configuration file and change only there.</span></div></div>`, extraDlg);
  }
  function groupDetail(o = {}) {
    const g = G.support;
    const meta = g.conns.map((c) => `<tr${o.connHi === c[1] ? ' class="sel"' : ""}><td><b>${c[1]}</b></td><td><span class="who">${mk(c[0], "sm")}${byId(c[0]).label}</span></td><td class="mono">${c[2]}</td><td class="muted">${P[c[4]].n}</td><td class="r"><span class="rowacts"><button class="b subtle sm">Move…</button><button class="b subtle sm ib" aria-label="Delete ${c[1]}" title="Delete">${ic("delete", "sm")}</button></span></td></tr>`).join("");
    return `<div class="split" style="border-top: 1px solid var(--by-color-border-subtle); margin-top: var(--by-space-stack-md)"><div style="width: 300px; border-inline-end: 1px solid var(--by-color-border-subtle); flex-shrink: 0">${groupsTable("support", true)}</div>
      <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-md); overflow: hidden">
        <div class="dsec-h"><h3 class="pg-title">${ic("people-queue")}support ${kind("local")}</h3><span class="r"><button class="b sm">${ic("edit", "sm")}Rename</button><button class="b sm danger">${ic("delete", "sm")}Delete</button></span></div>
        <p class="pg-sub" style="margin: 0; white-space: normal">${g.desc}</p>
        <div class="grid2" style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--by-space-stack-md) var(--by-space-8)">
          <div class="dsec"><div class="dsec-h"><h4>Roles <span class="n">2</span> ${inf("Mappings: everyone in support gets these roles, where they say. Separate from the member role.")}</h4><span class="r"><button class="b sm">${ic("add", "sm")}Map a role</button></span></div>
            <table class="tbl tight"><tbody><tr><td><b>viewer</b></td><td class="muted">on orders-prod (Kafka)</td><td class="r"><button class="b subtle sm ib" aria-label="Remove">${ic("delete", "sm")}</button></td></tr><tr><td><b>operator</b></td><td class="muted">on tickets-dev (NATS)</td><td class="r"><button class="b subtle sm ib" aria-label="Remove">${ic("delete", "sm")}</button></td></tr></tbody></table></div>
          <div class="dsec"><div class="dsec-h"><h4>Members <span class="n">2</span></h4><span class="r"><button class="b sm">${ic("add", "sm")}Add</button></span></div>
            <div class="ppl"><div class="p">${who("bob")}${bdg("ok", "Group admin")}<span class="sp2"></span><button class="b subtle sm">Remove as group admin</button><button class="b subtle sm ib" aria-label="Remove Bob">${ic("delete", "sm")}</button></div><div class="p">${who("carol")}<span class="sp2"></span><button class="b subtle sm">Make group admin</button><button class="b subtle sm ib" aria-label="Remove Carol">${ic("delete", "sm")}</button></div></div>
            <span class="small">Member role: <b>viewer</b> on support's connections. <a class="lnk" style="color: var(--by-color-fg-link)">Change</a></span></div>
        </div>
        <div class="dsec"><div class="dsec-h"><h4>Connections <span class="n">5</span> ${inf("You see where they connect and who made them. To connect with one, add yourself to support: that is audited.")}</h4><span class="r small">${ic("eye", "sm")} Metadata only</span></div>
          <table class="tbl tight"><thead><tr><th>Connection</th><th>Tool</th><th>Connects to</th><th>Created by</th><th class="r"></th></tr></thead><tbody>${meta}</tbody></table></div>
      </div></div>`;
  }
  function connMetaDrawer() {
    return `<aside class="drw" role="dialog" aria-label="orders-support" style="z-index: 12; width: 520px">
      <div class="sheet-h"><div class="pg-titles"><h2 class="pg-title">${mk("kafka")}orders-support</h2><p class="pg-sub">Kafka · owned by <b>support</b></p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="sheet-b">
        ${al("info", "eye", "Metadata only", "You see where it connects. You cannot connect with it or read its secrets. To use it, add yourself to support (audited).", `<button class="b sm">${ic("add", "sm")}Add me to support</button>`)}
        <dl class="kv"><dt>Owner</dt><dd><span class="who">${ic("people-queue", "sm")}support ${kind("local")}</span></dd><dt>Bootstrap</dt><dd class="mono">kafka-1.support.internal:9093</dd><dt>Route</dt><dd>via-support-bastion <span class="muted">(support)</span></dd><dt>Secrets</dt><dd>2 set · write-only</dd><dt>Created</dt><dd>Bob Nguyen · 18 Nov 2026</dd><dt>Changed</dt><dd>Bob Nguyen · 26 Nov 2026</dd><dt>Id</dt><dd class="mono">prf_7c41e2a9</dd></dl>
      </div>
      <div class="sheet-f"><button class="b danger">${ic("delete")}Delete</button><span class="flex"></span><button class="b dis" disabled title="Only support's members connect">${ic("plug-connected")}Connect</button><button class="b primary">${ic("arrow-export")}Move…</button></div></aside>`;
  }
  const smallDlg = (inner, style = "") => `<div class="dlg" role="dialog" style="${style}">${inner}</div>`;

  // Move dialog
  function moveDlg(kindM) {
    if (kindM === "to-group") return `<div class="scrim"></div>${smallDlg(`<h2 class="dt">Move dev-nats</h2><p class="dd">From your personal connections to</p>
      <div class="opts" role="radiogroup">${opt("mv", `${ic("people-queue", "sm")}support ${kind("local")}`, "Members use it as viewer. You keep full rights as its group admin.", { sel: true })}${opt("mv", `${ic("people-queue", "sm")}platform-ops ${kind("idp")}`, "You are not its group admin.", { dis: true })}${opt("mv", `${ic("globe", "sm")}Shared`, "Needs profiles.manage.", { dis: true })}</div>
      ${al("warn", "warning", "No way back to Personal", "A group's connection stays with the group. Its password moves with it and stays write-only.")}
      <div class="df"><button class="b">Cancel</button><button class="b primary">Move to support</button></div>`, "width: 560px; top: 16%")}`;
    if (kindM === "refused") return `<div class="scrim"></div>${smallDlg(`<h2 class="dt">Move support-nats</h2><p class="dd">From support to</p>
      <div class="opts" role="radiogroup">${opt("mv2", `${ic("person", "sm")}Personal`, "Team credentials stay with the team.", { dis: true, extra: inf("A group connection never becomes one person's. Duplicate it to start a personal one with the same settings and no secrets.") })}${opt("mv2", `${ic("people-queue", "sm")}platform-ops ${kind("idp")}`, "You are not its group admin.", { dis: true })}${opt("mv2", `${ic("globe", "sm")}Shared`, "Needs profiles.manage.", { dis: true })}</div>
      ${al("info", "info", "Nowhere you can move it", "Want your own copy? Duplicate it as personal: the settings come along, the secrets do not.")}
      <div class="df"><button class="b l">${ic("copy")}Duplicate as personal</button><button class="b primary">Close</button></div>`, "width: 560px; top: 16%")}`;
    return `${smallDlg(`<h2 class="dt">Move orders-support</h2><p class="dd">From support to</p>
      <div class="opts" role="radiogroup">${opt("mv3", `${ic("globe", "sm")}Shared`, "Everyone whose role covers it. Administrators manage it.", { sel: true })}${opt("mv3", `${ic("people-queue", "sm")}platform-ops ${kind("idp")}`, "Needs group admin rights in support and platform-ops.", { dis: true })}</div>
      ${al("warn", "warning", "support's members lose it unless a role covers it", "Bob Nguyen and Carol Diaz lose access unless a role covers it. Their sessions end. Its route via-support-bastion stays with support, so pick a shared route.")}
      ${field("Route after the move", sel("Pick a shared route"), "A shared connection names only shared SSH hosts and routes.")}
      <div class="df"><button class="b">Cancel</button><button class="b primary dis" disabled>Move to Shared</button></div>`, "width: 600px; top: 10%; z-index: 13")}`;
  }

  // Account menu
  function accountMenu() {
    return `<div class="menu" role="menu" aria-label="Account" style="inset-inline-end: var(--by-space-inset-sm); top: 44px; width: 340px">
      <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm); padding: var(--by-space-inset-xs) var(--by-space-inline-md)">
        <div style="display: flex; flex-direction: column"><b>Bob Nguyen</b><span class="small">bob.nguyen@example.org</span></div>
        <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-xs)"><span class="who">${bdg("neu", "operator")}<span class="small">everywhere · from platform-ops</span></span><span class="who">${bdg("neu", "member")}<span class="small">everywhere · default</span></span></div>
        <span class="small">Signed in with Dex at 08:12 · this session ends by 20:12 at the latest</span></div>
      <div class="ms"></div>
      <div class="mh">Your groups</div>
      <div class="mi hi" role="menuitem">${ic("people-queue", "sm")}<span>support</span>${kind("local")}<span class="d">Group admin</span></div>
      <div class="mi" role="menuitem">${ic("people-queue", "sm")}<span>platform-ops</span>${kind("idp")}<span class="d">Member</span></div>
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("shield", "sm")}<span>My access</span></div>
      <div class="mi" role="menuitem">${ic("globe", "sm")}<span>Sessions</span></div>
      <div class="mi" role="menuitem">${ic("settings", "sm")}<span>Settings</span><span class="d">Ctrl+,</span></div>
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("sign-out", "sm")}<span>Sign out</span></div></div>`;
  }

