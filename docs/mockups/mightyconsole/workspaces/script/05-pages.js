
  // ---------- Pages ----------
  function natsStreams({ conn = "nats-prod", owner = "payments", role = "workspace admin", ro = false } = {}) {
    const rows = [["PAYMENTS", "pay.>", "1,284,911", "2.1 GiB", "File · 3 replicas"], ["REFUNDS", "refunds.>", "48,207", "96 MiB", "File · 3 replicas"], ["SETTLEMENTS", "settle.>", "1,930", "4.2 MiB", "File · 1 replica"], ["AUDIT_MIRROR", "audit.>", "611,004", "880 MiB", "File · 3 replicas"]];
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Streams</h2><p class="pg-sub">${conn} · in <b>${owner}</b> · you are <b>${role}</b></p></div>
      <div class="pg-actions"><button class="b${ro ? " dis" : ""}"${ro ? ' title="viewer reads only. A workspace admin of payments gives other roles."' : ""}>${ic("delete")}Purge</button><button class="b primary${ro ? " dis" : ""}">${ic("add")}New stream</button></div></div>
      <div class="pg-bar"><div class="in" style="width: 320px">${ic("filter")}<span class="t">Filter streams</span></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Stream</th><th>Subjects</th><th class="r">Messages</th><th class="r">Size</th><th>Storage</th></tr></thead><tbody>${rows.map((r, i) => `<tr${i === 0 ? ' class="sel"' : ""}><td><b>${r[0]}</b></td><td class="mono">${r[1]}</td><td class="r">${r[2]}</td><td class="r">${r[3]}</td><td class="muted">${r[4]}</td></tr>`).join("")}</tbody></table></div></div></div>`;
  }

  // ---------- A dialog built like Settings (SettingsDialog.tsx): xl, full height, vertical tabs ----------
  function vtabs(tabs, sel, panes) {
    return `<div class="vt" data-vt><div class="vt-l" role="tablist" aria-orientation="vertical">${tabs.map(([k, l]) => `<div class="vt-i${k === sel ? " sel" : ""}" role="tab" data-vtab="${k}">${l}</div>`).join("")}</div>${tabs.map(([k]) => `<div class="vt-p" data-vpane="${k}"${k === sel ? "" : " hidden"}>${panes[k] ?? ""}</div>`).join("")}</div>`;
  }
  const sdlg = (title, desc, body, foot = `<button class="b primary">Close</button>`, cls = "") =>
    `<div class="scrim"></div><div class="sd ${cls}" role="dialog" aria-label="${at(title.replace(/<[^>]+>/g, ""))}"><button class="b ib x" aria-label="Close">${ic("dismiss")}</button><div class="sd-h"><h2 class="sd-t">${title}</h2><p class="sd-d">${desc}</p></div><div class="sd-b">${body}</div><div class="sd-f">${foot}</div></div>`;

  // Workspace settings. view: "admin" (Bob), "tenant" (Alice), "member" (Carol).
  function wsDialog(key, { view = "admin", tab = "general", del = false } = {}) {
    const w = WS[key];
    const admin = view === "admin", tenant = view === "tenant", member = view === "member";
    const nameCtl = tenant ? `<span class="who"><b>${w.name}</b><button class="b sm">${ic("edit", "sm")}Rename…</button></span>` : `<b>${w.name}</b>`;
    const general = [
      srow("box", "Name", tenant ? "Unique on this server." : "Only tenant administrators rename it.", nameCtl),
      member ? "" : srow("document", "Description", "Shown to the workspace's admins and in Users and roles.", `<div class="in val" style="width: 420px"><span class="t">${w.desc}</span></div>`),
      member ? "" : srow("shield", "Workspace admins", "People with full rights here; they give access.", `<span class="tagset">${w.admins.map((a) => `<span class="tag lock">${av(a)}&nbsp;${P[a].n}</span>`).join("")}</span><button class="b sm" data-goto="access">Change…</button>`),
      member ? srow("person", "Your access", "From your assignments and your groups.", `<span class="tagset"><span class="tag lock"><b>viewer</b>&nbsp;whole workspace · from payments-dev</span><span class="tag lock"><b>operator</b>&nbsp;kafka-eu</span></span>`) : "",
      member ? "" : srow("clock", "Created", `By ${w.by}, ${w.created}.`, ""),
      tenant ? `<div class="sr col"><div class="row">${ic("delete", "danger")}<div class="sr-t"><span class="lb">Delete the workspace</span><span class="ds">Refused while it holds connections, SSH hosts or routes.${inf("Move or delete them first (Connections, SSH hosts, Routes). Its assignments go with it; the audit log keeps them.")}</span></div></div><div class="bar"><input class="in" id="ws-del-confirm" data-confirm="payments" placeholder="Type payments" autocomplete="off" style="width: 240px"><span data-confirm-btn>${dangerBtn("Delete workspace", true)}</span><span class="cap">${ic("warning", "sm")}payments still holds 4 connections, 1 SSH host, 1 route.</span></div></div>` : "",
    ].join("");
    const accessRows = w.access.map((a) => `<tr><td>${a.who === "group" ? grp(a.name, a.kind, a.sub) : who(a.who)}</td><td><b>${a.role}</b>${a.custom ? ' <span class="muted">custom</span>' : ""}</td><td>${a.where === "Whole workspace" ? `<span class="who">${wsIcon()}Whole workspace</span>` : `<span class="who">${mk(a.tool, "sm")}${a.where}</span>`}</td><td class="muted">${a.by}</td><td class="r">${acts(["edit", "Change the role"], ["delete", "Remove the assignment"])}</td></tr>`);
    const access = shead("Access", `${w.access.length} assignments · whole-workspace ones also cover connections added later`, `<button class="b primary">${ic("add")}Add assignment</button>`) +
      `<div class="bar"><div class="in w-xs">${ic("filter")}<span class="t">Filter by person, group or connection</span></div></div>` +
      tsm(["Who", "Role", "Where", "Given by", ""], accessRows, "Assignments") +
      `<p class="cap">Roles that apply everywhere never reach a workspace.${inf("A tenant role such as viewer everywhere reaches Shared connections only. Only the assignments here and the workspace admins reach payments' connections. Losing an assignment ends the person's sessions.")}</p>` +
      `<div style="height: var(--by-space-stack-md)"></div>` +
      shead("Workspace admins", "Full rights on every connection here; they give access but never an admin role.", `<button class="b">${ic("add")}Appoint…</button>`) +
      tsm(["Person", "Since", ""], w.admins.map((a) => `<tr><td>${who(a, admin ? "bob" : "")}</td><td class="muted">28 Nov 2026 · by Alice Martin</td><td class="r">${acts(["delete", "Remove as workspace admin"])}</td></tr>`), "Workspace admins");
    const connRows = w.conns.map((c) => `<tr><td><b>${c[1]}</b></td><td><span class="who">${mk(c[0], "sm")}${byId(c[0]).label}</span></td><td class="mono">${c[2]}</td><td>${c[3]}</td><td class="muted">${c[4] === "—" ? "—" : `${c[4]} · write-only`}</td><td class="r">${tenant ? acts(["arrow-export", "Move…"], ["delete", "Delete"]) : member ? (c[1] === "kafka-eu" ? '<span class="muted">operator</span>' : c[1] === "pay-host" ? '<span class="muted">viewer</span>' : '<span class="muted">viewer</span>') : acts(["edit", "Edit"], ["arrow-export", "Move…"], ["delete", "Delete"])}</td></tr>`);
    const connections = shead("Connections", `${w.conns.length} connections · ${member ? "the role you have on each" : "reached through the assignments in Access"}`, admin ? `<button class="b primary">${ic("add")}Add${ic("chevron-down", "sm")}</button>` : "") +
      (tenant ? al("info", "eye", "Metadata only", "You see where they connect. To use one, add an assignment for yourself: that is audited.") : "") +
      `<div class="bar"><div class="in w-xs">${ic("filter")}<span class="t">Filter by name, tool or address</span></div></div>` +
      tsm(["Name", "Tool", "Connects to", "Route", "Secrets", member ? "Your role" : ""], connRows, "Connections") +
      `<p class="cap">Secrets are write-only.${inf("Workspace admins set them; nobody reads them back, tenant administrators included.")}</p>`;
    const hosts = shead("SSH hosts", `${w.hosts.length} host · a saved login to one machine, for payments' routes and Docker`, admin ? `<button class="b primary">${ic("add")}New SSH host</button>` : "") +
      `<div class="bar"><div class="in w-xs"><span class="t">Filter by name, address or user</span></div></div>` +
      tsm(["Name", "Address", "User", "Authentication", "Host key", "Used by", ""], w.hosts.map((h) => `<tr><td><b>${h[0]}</b></td><td class="mono">${h[1]}</td><td class="mono">${h[2]}</td><td>${h[3]}</td><td class="mono">${h[4]}</td><td class="muted">${h[5]}</td><td class="r">${tenant ? acts(["arrow-export", "Move…"], ["delete", "Delete"]) : acts(["edit", "Edit"], ["delete", "In use: see who"])}</td></tr>`), "SSH hosts") +
      `<p class="cap">Keys and passphrases are write-only.${inf("payments' connections and routes use only payments' own SSH hosts. The host key is trusted once, here.")}</p>`;
    const routes = shead("Routes", `${w.routes.length} route · 2 profiles use one; the others connect Direct.`, admin ? `<button class="b primary">${ic("add")}New route${ic("chevron-down", "sm")}</button>` : "") +
      `<div class="bar"><div class="in w-xs"><span class="t">Filter by name or hop</span></div></div>` +
      tsm(["Name", "Hops", "Used by", ""], w.routes.map((r) => `<tr><td><b>${r[0]}</b></td><td>${r[1].map((h) => `<span class="bdg neu">${h}</span>`).join(" ")}</td><td class="muted">${r[2]}</td><td class="r">${tenant ? acts(["arrow-export", "Move…"], ["delete", "Delete"]) : acts(["edit", "Edit"], ["copy", "Duplicate (the same hops, with their secrets)"], ["delete", "Delete"])}</td></tr>`), "Routes") +
      `<p class="cap">Routes here go only through payments' SSH hosts.${inf("A shared route or jump host cannot be named by a workspace connection, so a workspace admin cannot point the tenant's jump host and its key at a target.")}</p>`;
    const tabs = member ? [["general", "General"], ["connections", "Connections"]] : [["general", "General"], ["access", "Access"], ["connections", "Connections"], ["sshHosts", "SSH hosts"], ["routes", "Routes"]];
    const desc = member ? `Workspace · you use its connections with the roles given to you.${inf("Only payments' workspace admins change what is here.")}` : tenant ? `Workspace · you see metadata and the access; its admins run the rest.${inf("Tenant administrators rename, delete, appoint workspace admins and give access; they do not connect unless they give themselves access.")}` : `Workspace · its connections, SSH hosts, routes and who uses them.${inf("Changes apply to the next call. Someone who loses access is signed out.")}`;
    return sdlg(`${wsIcon("")}payments`, desc, vtabs(tabs, tab, { general, access, connections, sshHosts: hosts, routes }));
  }

  // Add assignment (Dialog md over the workspace settings)
  function assignDlg() {
    const pick = `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); width: 100%">
      <div class="mh">People</div>
      <div class="mi" role="option">${av("hana")}<span>Hana Sato</span><span class="d">has maintainer here</span></div>
      <div class="mh">Groups</div>
      <div class="mi hi" role="option"><span class="av">${ic("people-queue", "sm")}</span><span>payments-ops</span>${kind("local")}<span class="d">4 people</span></div>
      <div class="mi" role="option"><span class="av">${ic("people-queue", "sm")}</span><span>payroll</span>${kind("idp")}<span class="d">12 at sign-in</span></div>
      <div class="help">Display names and group names; 2 or more letters, up to 20.</div></div>`;
    return `<div class="scrim" style="z-index: 11"></div><div class="dlg" role="dialog" aria-label="Add assignment" style="top: 12%; z-index: 12">
      <h2 class="dt">Add assignment</h2><p class="dd">Who, which role, and where in payments.</p>
      ${field("Who", `<div class="anchor"><div class="in val focus">${ic("search", "sm")}<span class="t">pay<span class="caret"></span></span></div>${pick}</div>`)}
      <div style="height: 178px"></div>
      ${field(`Role ${inf("Roles with an administration permission are not offered. A custom role is offered when it has none.")}`, sel("viewer"), "viewer reads; operator also writes and runs exec.")}
      <div class="field"><label>Where</label><div class="opts" role="radiogroup">${opt("where", `${wsIcon()}Whole workspace`, "Also covers connections added later.", { sel: true })}${opt("where", `${ic("plug-connected", "sm")}One connection`, "Pick it below.")}</div></div>
      <div class="df"><button class="b">Cancel</button><button class="b primary">Add assignment</button></div></div>`;
  }

  // ---------- Settings (SettingsDialog.tsx), with the owner filter in SSH hosts and Routes ----------
  const SET_TABS = [["appearance", "Appearance"], ["live", "Live views"], ["profiles", "Profiles"], ["routes", "Routes"], ["networkMap", "Network map"], ["sshHosts", "SSH hosts"], ["advanced", "Advanced"]];
  const HOSTS = [["lab-jump", "jump.lab.example:22", "bob", "Key", "ED25519 · SHA256:Zk2b…a81Q", "Route lab", "Personal"], ["bastion-pay", "bastion.pay.example:22", "deploy", "Key", "ED25519 · SHA256:q3Hv…T9kc", "Route via-bastion-pay, Docker pay-host", "payments"], ["bastion-prod", "bastion.prod.example:22", "relay", "Key", "RSA · SHA256:8LpQ…0xRe", "Route prod, 2 you do not see", "Shared"]];
  function ownerSelect(val, open = false) {
    const items = [["All owners", ""], ["Personal", "person"], ["payments", "ws"], ["support", "ws"], ["Shared", "globe"]];
    return `<div class="anchor">${sel(`Owner: ${val}`, open ? "focus" : "")}${open ? `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); width: 240px">${items.map(([l, i]) => { const on = l === val || (val === "all" && l === "All owners"); return `<div class="mi${on ? " hi" : ""}" role="option">${on ? ic("checkmark", "sm") : '<span style="width: 16px"></span>'}${i === "ws" ? wsIcon() : i ? ic(i, "sm") : ""}<span>${l}</span></div>`; }).join("")}<div class="help">Workspaces you can see. support's hosts are listed read-only.</div></div>` : ""}</div>`;
  }
  function settingsDlg(tab, { owner = "all", open = false } = {}) {
    const hostsShown = owner === "all" ? HOSTS : HOSTS.filter((h) => h[6] === owner);
    const hosts = shead("SSH hosts", `${HOSTS.length} hosts · a saved login to one machine, chosen by Docker's SSH profiles`, `<button class="b primary">${ic("add")}New SSH host</button>`) +
      `<div class="bar"><div class="in w-xs"><span class="t">Filter by name, address or user</span></div>${ownerSelect(owner === "all" ? "all" : owner, open)}</div>` +
      tsm(["Name", "Owner", "Address", "User", "Authentication", "Host key", "Used by", ""], hostsShown.map((h) => `<tr><td><b>${h[0]}</b></td><td>${ownerCell(h[6])}</td><td class="mono">${h[1]}</td><td class="mono">${h[2]}</td><td>${h[3]}</td><td class="mono">${h[4]}</td><td class="muted">${h[5]}</td><td class="r">${acts(["edit", "Edit", h[6] === "Shared"], ["delete", "Delete", h[6] === "Shared"])}</td></tr>`), "SSH hosts") +
      `<p class="cap">Keys and passphrases are write-only.${inf("The host key is trusted once, here, for everything that uses the host; a host in use cannot be deleted. A host belongs to one owner, and only that owner's connections and routes use it.")}</p>`;
    const RT = [["lab", ["SSH lab-jump"], "dev-nats (NATS)", "Personal"], ["via-bastion-pay", ["SSH bastion-pay"], "nats-prod (NATS), kafka-eu (Kafka)", "payments"], ["prod", ["HTTP proxy proxy.example:3128", "SSH bastion-prod"], "nats-staging (NATS) and 2 you do not see", "Shared"]];
    const rShown = owner === "all" ? RT : RT.filter((r) => r[3] === owner);
    const routes = shead("Routes", `${RT.length} routes · 3 profiles use one; the others connect Direct.`, `<button class="b primary">${ic("add")}New route${ic("chevron-down", "sm")}</button>`) +
      `<div class="bar"><div class="in w-xs"><span class="t">Filter by name or hop</span></div>${ownerSelect(owner, open)}</div>` +
      tsm(["Name", "Owner", "Hops", "Used by", ""], rShown.map((r) => `<tr><td><b>${r[0]}</b></td><td>${ownerCell(r[3])}</td><td>${r[1].map((h) => `<span class="bdg neu">${h}</span>`).join(" ")}</td><td class="muted">${r[2]}</td><td class="r">${acts(["edit", "Edit"], ["copy", "Duplicate (the same hops, with their secrets)"], ["delete", "Delete"])}</td></tr>`), "Routes") +
      `<p class="cap">Export carries routes but never a secret.${inf("A route names only SSH hosts of its own owner: a payments route goes through payments' hosts.")}</p>`;
    const appearance = srow("globe", "Language", "Kept on your account, so every browser you sign in from speaks it.", sel("English", "w-xs")) + srow("star", "Theme", "The token preset; Aurora is the Fluent 2 look.", sel("Aurora (default)", "w-xs"));
    return sdlg("Settings", "Changes apply at once and are kept in this browser.", vtabs(SET_TABS, tab, { routes, sshHosts: hosts, appearance }));
  }
  function hostSheet() {
    return `<div class="scrim" style="z-index: 11"></div><aside class="drw md" role="dialog" aria-label="New SSH host" style="z-index: 12">
      <div class="sheet-h"><div class="pg-titles"><h2 class="pg-title">New SSH host</h2><p class="pg-sub">A saved login to one machine.</p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="sheet-b">
        ${field("Name", input("bastion-pay-eu"))}${field("Address", input("bastion-eu.pay.example:22", "mono"))}${field("User", input("deploy", "mono"))}${field("Private key", `<div class="in"><span class="t">Paste a private key</span>${ic("key", "sm")}</div>`, "Write-only.")}
        <div class="field"><label>Owner ${inf("A host serves only its owner's connections and routes. Workspaces appear where you are a workspace admin; Shared needs profiles.manage.")}</label>
          <div class="opts" role="radiogroup" aria-label="Owner">${opt("own-h", `${ic("person", "sm")}Personal`, "Only your connections and routes.")}${opt("own-h", `${wsIcon()}payments`, "payments' connections and routes.", { sel: true })}</div></div>
      </div>
      <div class="sheet-f"><button class="b">${ic("plug-connected")}Test</button><span class="flex"></span><button class="b">Cancel</button><button class="b primary">Save</button></div></aside>`;
  }
  // Add connection (the profile Sheet)
  function addConnSheet({ routeMenu = false } = {}) {
    const routeList = `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); width: 100%">
      <div class="mh">payments' routes</div>
      <div class="mi hi" role="option">${ic("checkmark", "sm")}<span>via-bastion-pay</span><span class="d">SSH · bastion-pay</span></div>
      <div class="mi" role="option"><span style="width: 16px"></span><span>Direct</span><span class="d">No route</span></div>
      <div class="ms"></div><div class="mh">Not for payments connections</div>
      <div class="mi" role="option" aria-disabled="true" style="color: var(--by-color-fg-disabled)">${ic("lock-closed", "sm")}<span>prod</span><span class="d">Shared</span></div>
      <div class="mi" role="option" aria-disabled="true" style="color: var(--by-color-fg-disabled)">${ic("lock-closed", "sm")}<span>lab</span><span class="d">Personal</span></div>
      <div class="help">A payments connection goes only through payments' routes.</div></div>`;
    return `<div class="scrim"></div><aside class="drw md" role="dialog" aria-label="Add NATS connection">
      <div class="sheet-h"><div class="pg-titles"><h2 class="pg-title">${mk("nats")}Add NATS connection</h2><p class="pg-sub">Kept on the server; secrets are write-only.</p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="sheet-b">
        ${field("Name", input("nats-eu"))}${field("Servers", input("nats://nats-eu.pay.example:4222", "mono"))}
        <div class="field"><label>Owner ${inf("Workspaces appear where you are a workspace admin. Shared needs profiles.manage. Later: personal → a workspace you run, workspace → Shared; never back to Personal.")}</label>
          <div class="opts" role="radiogroup" aria-label="Owner">${opt("own", `${ic("person", "sm")}Personal`, "Only you.", { hint: "Your personal routes only." })}${opt("own", `${wsIcon()}payments`, "Its assignments decide who uses it.", { sel: true, hint: "payments' routes only." })}</div></div>
        ${field(`Route ${inf("A workspace connection names only its workspace's routes and SSH hosts.")}`, `<div class="anchor">${sel("via-bastion-pay", routeMenu ? "focus" : "")}${routeMenu ? routeList : ""}</div>`, `<span data-owner-hint>payments' routes only.</span>`)}
        ${field("User", input("pay-ro"))}${field("Password", `<div class="in"><span class="t">Set a password</span>${ic("key", "sm")}</div>`, "Write-only.")}
      </div>
      <div class="sheet-f"><button class="b">${ic("plug-connected")}Test</button><span class="flex"></span><button class="b">Cancel</button><button class="b primary">Save</button></div></aside>`;
  }

  // ---------- Users and roles (AdminDialog.tsx): Dialog xl, horizontal tabs ----------
  function adminDlg(tab, inner, extra = "") {
    const tabs = ["Users", "Roles", "Groups", "Workspaces"];
    return `<div class="scrim"></div><div class="sd xl" role="dialog" aria-label="Users and roles"><button class="b ib x" aria-label="Close">${ic("dismiss")}</button>
      <div class="sd-h"><h2 class="sd-t">Users and roles</h2><p class="sd-d">Who can use this server and what each role allows.${inf("People come from the identity provider or are built-in accounts; a change applies to the next call.")}</p></div>
      <div class="sd-b"><div class="ht" role="tablist">${tabs.map((t) => `<div class="vt-i${t === tab ? " sel" : ""}" role="tab">${t}</div>`).join("")}</div>${inner}</div></div>${extra}`;
  }
  function groupsTab() {
    return `<div class="bar"><p class="cap" style="flex: 1">A group is a list of people. Its roles apply where they say.${inf("Local groups: you keep the members. IdP groups: read at sign-in. A group owns no connection; workspace admins give groups access, never members. A group named by a workspace assignment is not deleted until that assignment goes.")}</p><button class="b primary">${ic("add")}New group</button></div>` +
      tsm(["Group", "Members", "Roles", "Access in workspaces", ""], GROUPS.map((g) => `<tr><td>${grp(g.k, g.kind)}</td><td>${g.members ? g.members.length + (g.kind === "idp" ? " at sign-in" : "") : bdg("warn", "Not created", "A pinned mapping names local:ops; no such group exists.")}</td><td><span class="tagset">${g.roles.length ? g.roles.map(([r, w, pin]) => `<span class="tag${pin ? " lock" : ""}" title="${pin ? "Set in the configuration" : ""}">${pin ? ic("lock-closed") : ""}<b>${r}</b>&nbsp;<span class="muted">${w}</span></span>`).join("") : '<span class="muted">No role</span>'}</span></td><td class="muted">${g.ws}</td><td class="r">${acts(["edit", "Edit"], ["delete", g.k === "payments-dev" ? "Named by an assignment in payments: remove it first" : "Delete", !g.members || g.k === "payments-dev"])}</td></tr>`), "Groups") +
      `<p class="cap">${ic("lock-closed", "sm")}Set in the configuration: changes only there.</p>`;
  }
  function workspacesTab(hi = "") {
    const rows = [["payments", "Bob Nguyen", "4 · 1 host · 1 route", "3"], ["support", "Eve Larsen", "1", "1"], ["data-lab", '<span class="muted">None yet</span>', "0", "0"]];
    return `<div class="bar"><p class="cap" style="flex: 1">A workspace holds one team's connections.${inf("Its workspace admins add connections and give access inside it. You create, rename and delete workspaces and appoint their admins; you see their connections' metadata only.")}</p><button class="b primary">${ic("add")}New workspace</button></div>` +
      tsm(["Workspace", "Workspace admins", "Connections", "Assignments", ""], rows.map((r) => `<tr${r[0] === hi ? ' class="sel"' : ""}><td><span class="who">${wsIcon()}<b>${r[0]}</b></span></td><td>${r[1]}</td><td class="muted">${r[2]}</td><td class="muted">${r[3]}</td><td class="r">${acts(["settings", "Workspace settings"], ["edit", "Rename"], ["delete", "Delete"])}</td></tr>`), "Workspaces") +
      `<p class="cap">Settings opens the workspace's own dialog: access, admins, metadata.</p>`;
  }
  function usersTab() {
    const list = tsm(["Person", "Roles"], ["carol", "erin"].map((u) => `<tr${u === "carol" ? ' class="sel"' : ""}><td>${who(u)}</td><td>${bdg(u === "alice" ? "info" : "neu", ROLE[u])}</td></tr>`), "People");
    const detail = `<div style="display: flex; flex-direction: column; gap: var(--by-space-stack-md)">
      <div class="who">${av("carol", "lg")}<span style="display: flex; flex-direction: column"><b>Carol Diaz</b><span class="small">carol.diaz@example.org · Dex</span></span></div>
      <div class="dsec"><div class="dsec-h"><h4>Groups <span class="n">1</span></h4><span class="r"><button class="b sm">${ic("add", "sm")}Add to a group</button></span></div>
        <div class="sr">${ic("people-queue")}<div class="sr-t"><span class="lb">payments-dev ${kind("local")}</span></div><button class="b subtle sm">Remove</button></div></div>
      <div class="dsec"><div class="dsec-h"><h4>Workspaces <span class="n">1</span> ${inf("What her assignments give her, directly and through her groups. Workspace admins change these in the workspace's settings.")}</h4></div>
        <div class="sr">${wsIcon("")}<div class="sr-t"><span class="lb">payments</span><span class="ds">viewer, whole workspace · from payments-dev</span><span class="ds">operator on kafka-eu · given directly</span></div></div></div>
      <div class="dsec"><div class="dsec-h"><h4>Roles and where they apply</h4></div><span class="small">member · everywhere · everyone gets it</span></div></div>`;
    return `<div class="bar"><div class="in w-xs">${ic("search")}<span class="t">Find a person or email</span></div>${sel("Group: payments-dev")}<span class="flex"></span><button class="b primary">${ic("add")}New account</button></div>
      <div style="display: flex; gap: var(--by-space-inline-lg); min-height: 0; flex: 1"><div style="width: 300px; flex-shrink: 0">${list}</div><div style="flex: 1; min-width: 0; border-inline-start: 1px solid var(--by-color-border-subtle); padding-inline-start: var(--by-space-inset-lg)">${detail}</div></div>`;
  }
  const smallDlg = (inner, style = "") => `<div class="scrim" style="z-index: 11"></div><div class="dlg" role="dialog" style="z-index: 12; ${style}">${inner}</div>`;

  // ---------- Move to… ----------
  function moveDlg(kindM) {
    if (kindM === "to-ws") return `<div class="scrim"></div><div class="dlg" role="dialog" style="top: 16%"><h2 class="dt">Move dev-nats</h2><p class="dd">From your personal connections to</p>
      <div class="opts" role="radiogroup">${opt("mv", `${wsIcon()}payments`, "You run it; its assignments decide who uses it.", { sel: true })}${opt("mv", `${wsIcon()}support`, "You are not its workspace admin.", { dis: true })}${opt("mv", `${ic("globe", "sm")}Shared`, "Needs profiles.manage.", { dis: true })}</div>
      ${field(`Route after the move ${inf("Its route lab is yours; a payments connection names only payments' routes.")}`, sel("via-bastion-pay"))}
      ${al("warn", "warning", "No way back to Personal", "Its password moves with it and stays write-only.")}
      <div class="df"><button class="b">Cancel</button><button class="b primary">Move to payments</button></div></div>`;
    if (kindM === "refused") return `<div class="scrim"></div><div class="dlg" role="dialog" style="top: 16%"><h2 class="dt">Move nats-prod</h2><p class="dd">From payments to</p>
      <div class="opts" role="radiogroup">${opt("mv2", `${ic("person", "sm")}Personal`, "Team credentials stay with the team.", { dis: true, extra: inf("A workspace connection never becomes one person's. Duplicate it to start a personal one with the same settings and no secrets.") })}${opt("mv2", `${wsIcon()}support`, "You are not its workspace admin.", { dis: true })}${opt("mv2", `${ic("globe", "sm")}Shared`, "Needs profiles.manage.", { dis: true })}</div>
      ${al("info", "info", "Nowhere you can move it", "Duplicate it as personal: the settings come along, the secrets do not.")}
      <div class="df"><button class="b l">${ic("copy")}Duplicate as personal</button><button class="b primary">Close</button></div></div>`;
    return `<div class="dlg" role="dialog" style="top: 10%; z-index: 13"><h2 class="dt">Move kafka-eu</h2><p class="dd">From payments to</p>
      <div class="opts" role="radiogroup">${opt("mv3", `${ic("globe", "sm")}Shared`, "Everyone whose role covers it.", { sel: true })}${opt("mv3", `${wsIcon()}support`, "Needs workspace admin rights in both.", { dis: true })}</div>
      ${al("warn", "warning", "Its assignments are removed", "Carol Diaz's assignment on kafka-eu goes with the move; she and payments-dev lose it unless a tenant role covers it, and their sessions end.")}
      ${field(`Route after the move ${inf("via-bastion-pay stays with payments; a shared connection names only shared routes.")}`, sel("Pick a shared route"))}
      <div class="df"><button class="b">Cancel</button><button class="b primary dis" disabled>Move to Shared</button></div></div>`;
  }

  // ---------- Account menu ----------
  function accountMenu() {
    return `<div class="menu" role="menu" aria-label="Account" style="inset-inline-end: var(--by-space-inset-sm); top: 44px; width: 340px">
      <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm); padding: var(--by-space-inset-xs) var(--by-space-inline-md)">
        <b>Bob Nguyen</b>
        <span class="who">${bdg("neu", "operator")}<span class="small">on Shared · nats-staging · from sre-oncall</span></span>
        <span class="small">Signed in with Dex at 08:12 · this session ends by 20:12 at the latest</span></div>
      <div class="ms"></div>
      <div class="mh">Your workspaces</div>
      <div class="mi hi" role="menuitem">${wsIcon()}<span>payments</span><span class="d">Workspace admin</span></div>
      <div class="mi" role="menuitem">${wsIcon()}<span>support</span><span class="d">Assigned</span></div>
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("shield", "sm")}<span>My access</span></div>
      <div class="mi" role="menuitem">${ic("globe", "sm")}<span>Sessions</span></div>
      <div class="mi" role="menuitem">${ic("settings", "sm")}<span>Settings</span><span class="d">Ctrl+,</span></div>
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("sign-out", "sm")}<span>Sign out</span></div></div>`;
  }
