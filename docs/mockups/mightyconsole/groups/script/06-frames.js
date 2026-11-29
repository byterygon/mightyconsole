  // ---------- Frames ----------
  const bobPane = (o = {}) => pane("nats", "8 connections · 3 connected", bobTree(o), o.extra ?? "");
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });

  // 1 Sidebar
  add("sidebar", "sb-sections", "Sidebar · Personal, each group, Shared (Bob, group admin of support)",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane(), page: natsStreams() }),
    [["What you see", "<p>The NATS pane in four sections: <b>Personal</b>, one per group Bob is in (<b>support</b>, local; <b>platform-ops</b>, IdP), <b>Shared</b>. The gear on support opens its page; Bob is its group admin. On platform-ops he is a member, so the section offers Open instead.</p>"],
     ["Folders", "<p>Experiments and On call are Bob's own folders. Hover a section for New folder. Click a section header to collapse it (live here).</p>"],
     ["Order", "<p>Personal, groups by name, Shared. A section with no connection for this tool is left out. The page header names the owner and the member role.</p>"]]);
  add("sidebar", "sb-folder-menu", "Sidebar · Section menu and what a folder is",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane({ hovSupport: true, extra: `<div class="menu" role="menu" style="left: 150px; top: 330px; min-width: 250px"><div class="mi hi" role="menuitem">${ic("folder", "sm")}<span>New folder</span></div><div class="mi" role="menuitem">${ic("settings", "sm")}<span>Manage support…</span></div><div class="mi" role="menuitem">${ic("add", "sm")}<span>Add connection to support…</span></div><div class="ms"></div><div class="mi" role="menuitem">${ic("chevron-up", "sm")}<span>Collapse section</span></div><div class="help">Folders are yours alone: nobody else sees them, and they give no access.</div></div>` }), page: natsStreams() }),
    [["Context menu", "<p>Right-click (or <kbd>Shift+F10</kbd>) on a section: New folder, Manage (group admins), Add connection to that owner, Collapse. A member sees Open group instead of Manage.</p>"],
     ["Folders grant nothing", "<p>Said once in the menu's help line and in the New folder tooltip. Kept on the server with the account (<code>app.prefs</code>), so they follow Bob to another browser.</p>"]]);
  add("sidebar", "sb-folder-drag", "Sidebar · Dragging a connection into a folder, renaming a folder",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane({ dragging: true, extra: `<div class="m-row lifted" style="position: absolute; left: 70px; top: 336px; width: 210px"><span class="sp"></span><span class="markbox">${mk("nats", "sm")}<span class="pd off"></span></span><span>orders-replay</span></div>` }), page: natsStreams() }),
    [["Drag", "<p>orders-replay is lifted over On call, which lights up as the drop target. Dropping files it there; nothing else changes. Try it live in the first frame: drag a connection onto a folder in the same section.</p>"],
     ["Only within a section", "<p>A drop on another section's folder is refused with a toast: a folder sorts, it never changes the owner. Owner changes go through Move to… (section 7).</p>"],
     ["Rename", "<p>F2 or the context menu renames in place. Delete folder puts its connections back at the section's top level.</p>"]]);
  add("sidebar", "sb-member", "Sidebar · A member's view (Carol, viewer in support)",
    () => shell({ user: "carol", tabs: [{ tool: "nats", title: "Streams · support-nats", sel: true, live: true }], pane: pane("nats", "5 connections · 1 connected",
      sec("Personal", { icon: "person", n: 1 }, conn(0, "carol-dev")) +
      sec("support", { icon: "people-queue", kind: "local", n: 3, view: true, hov: true }, conn(0, "support-nats", { status: "connected", open: true }) + supportRes(1) + conn(0, "support-nats-dr") + conn(0, "orders-replay")) +
      sec("platform-ops", { icon: "people-queue", kind: "idp", n: 1, view: true }, conn(0, "edge-nats-ops")) +
      sec("Shared", { icon: "globe", n: 1 }, conn(0, "edge-nats")), `<div class="tipbox" style="left: 200px; top: 186px; width: 280px"><b>support · local group</b><span>You use its 3 NATS connections as <b>viewer</b>.</span><span class="muted">Group admins: Bob Nguyen</span></div>`), page: natsStreams({ role: "viewer", ro: true }), status: ["nats", "support-nats"] }),
    [["What changes", "<p>No gear: Carol is not a group admin. Hovering the section names her member role and the group admins. Purge and New stream are off, with the reason on hover.</p>"],
     ["Her own folders", "<p>Carol can still make folders in support's section. They are hers; Bob never sees them.</p>"]]);

  // 2 Add
  add("add", "add-conn", "Add connection · Owner choice for a group admin",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane(), page: natsStreams(), overlay: addConnDrawer() }),
    [["Owner", "<p>Personal, then each group where Bob is a group admin (support only), then Shared for people with <code>profiles.manage</code>. Bob has no <code>profiles.manage</code>, so Shared is not listed; one line says why.</p>"],
     ["Replaces", "<p>The old \"Personal or shared is chosen once\" alert. The hidden info icon lists the moves that are allowed later.</p>"],
     ["Live", "<p>Click Personal or support: the route hint follows the owner.</p>"]]);
  add("add", "add-route", "Add connection · A group profile picks only its group's routes",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane(), page: natsStreams(), overlay: addConnDrawer({ routeMenu: true }) }),
    [["What you see", "<p>The route picker lists support's routes and Direct. Shared and personal routes show greyed under \"Not for support connections\", with the reason in the help line.</p>"],
     ["Why shown at all", "<p>So a group admin who expects the tenant's <b>prod</b> route learns why it is missing, instead of thinking it was deleted.</p>"]]);
  add("add", "add-host", "Add SSH host · Settings → SSH hosts with an owner",
    () => frame({ user: "bob", tabs: bobTabs(), body: drawer("nats") + content(`<div class="split">${settingsNav("SSH hosts")}<div class="main">${hostsPage()}</div></div>`), overlay: hostDrawer() }),
    [["List", "<p>SSH hosts (and Routes, the same way) gain an Owner column and owner chips. Bob sees his own, support's, platform-ops' (as a member, read-only) and the shared ones he can use.</p>"],
     ["Form", "<p>The same owner choice as connections. A host owned by support is usable only by support's routes and connections.</p>"]]);

  // 3 Group page
  add("group", "grp-members", "Group page · Members, adding a person (Bob)",
    () => shell({ user: "bob", tabs: bobTabs("group"), pane: bobPane({ selConn: false }), page: groupPage("support", { search: true }), status: null }),
    [["Where", "<p>Opened from the section gear, the account menu's Your groups, or the palette. It opens as a tab, like a tool's page.</p>"],
     ["People search", "<p>Display names only, 2+ letters, up to 20, people who signed in before. Each search is audited as a read.</p>"],
     ["Members", "<p>Make group admin, Remove as group admin, Remove. Removing someone signs them out (section 10). Tabs are live: try Connections and Settings.</p>"]]);
  add("group", "grp-settings", "Group page · Settings: description, member role, group admins",
    () => shell({ user: "bob", tabs: bobTabs("group"), pane: bobPane({ selConn: false }), page: groupPage("support", { tab: "settings", roleMenu: true }), status: null }),
    [["Member role", "<p>Roles without <code>admin.*</code> only; default viewer. <b>member</b> is listed as \"opens nothing\" because it holds no tool permission.</p>"],
     ["Also from tenant administrators", "<p>The roles support is mapped to, read-only, because adding a person hands them these too (Uy Son accepted that with decision 3).</p>"],
     ["Group admins", "<p>Appoint a member picks among current members only.</p>"]]);
  add("group", "grp-conns", "Group page · The group's connections, SSH hosts and routes",
    () => shell({ user: "bob", tabs: bobTabs("group"), pane: bobPane({ selConn: false }), page: groupPage("support", { tab: "connections" }), status: null }),
    [["What you see", "<p>Every connection support owns, across tools, with its route and secret state. Edit, Move to…, Delete per row. The Add menu offers Connection, SSH host, Route, each with support preselected as owner.</p>"]]);
  add("group", "grp-member-view", "Group page · A member's read-only view (Carol)",
    () => shell({ user: "carol", tabs: [{ tool: "nats", title: "Streams · support-nats", sel: false, live: true }, { icon: "people-queue", title: "support", sel: true }], pane: pane("nats", "5 connections · 1 connected", sec("Personal", { icon: "person", n: 1 }, conn(0, "carol-dev")) + sec("support", { icon: "people-queue", kind: "local", n: 3, view: true }, conn(0, "support-nats", { status: "connected" }) + conn(0, "support-nats-dr") + conn(0, "orders-replay")) + sec("Shared", { icon: "globe", n: 1 }, conn(0, "edge-nats"))), page: groupPage("support", { you: "carol", ro: true }), status: null }),
    [["What changes", "<p>No search, no row actions, no Settings tab. The alert names the member role and the group admins. Connections opens each one instead of editing it.</p>"]]);
  add("group", "grp-idp", "Group page · An IdP group (Dan, group admin of platform-ops)",
    () => shell({ user: "dan", tabs: [{ icon: "people-queue", title: "platform-ops", sel: true }], pane: pane("nats", "3 connections · 0 connected", sec("platform-ops", { icon: "people-queue", kind: "idp", n: 1, manage: true }, conn(0, "edge-nats-ops")) + sec("Shared", { icon: "globe", n: 2 }, conn(0, "edge-nats") + conn(0, "prod-nats"))), page: groupPage("ops", { you: "dan" }), status: null }),
    [["Members from the IdP", "<p>No Add and no Remove: membership comes from the sign-in. Dan can still appoint group admins among them, set the member role and run the connections.</p>"],
     ["Frozen until sign-in", "<p>The info icon says it: removed in the IdP means access until the next sign-in or the session's time limit (OQ 13).</p>"]]);

  // 4 Administration block
  add("block", "blk-group", "Administration block · A group whose roles hold admin.*",
    () => aliceBg(adminDlg("Groups", `<div class="split" style="border-top: 1px solid var(--by-color-border-subtle); margin-top: var(--by-space-stack-md)"><div style="width: 300px; border-inline-end: 1px solid var(--by-color-border-subtle); flex-shrink: 0">${groupsTable("oncall", true)}</div><div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-md)">
      <div class="dsec-h"><h3 class="pg-title">${ic("people-queue")}oncall ${kind("local")}</h3></div>
      ${al("warn", "warning", "Group admins have no effect here", "A role of oncall holds administration permissions (admin, set in the configuration). A group that hands out administration is run by tenant administrators only.", `<button class="b sm">Remove the group admins</button>`)}
      <div class="grid2" style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--by-space-8)">
      <div class="dsec"><div class="dsec-h"><h4>Roles <span class="n">1</span></h4></div><table class="tbl tight"><tbody><tr><td><b>${ic("lock-closed", "sm")} admin</b></td><td class="muted">everywhere · Set in the configuration</td></tr></tbody></table></div>
      <div class="dsec"><div class="dsec-h"><h4>Group admins <span class="n">1</span></h4><span class="r"><button class="b sm dis" disabled title="Not while a role of oncall holds admin.*">${ic("add", "sm")}Appoint</button></span></div><div class="ppl"><div class="p">${who("eve")}${bdg("warn", "No effect")}<span class="sp2"></span><button class="b subtle sm">Remove</button></div></div></div></div>
      </div></div>`)),
    [["When", "<p>Any mapping of the group, editable or pinned, resolves to a role with <code>admin.*</code>. Here a pinned <code>local:oncall → admin</code> was added to the configuration after Eve Larsen became its group admin; the live check catches it.</p>"],
     ["Eve's side", "<p>Her section shows no gear and her group page says the same alert, read-only.</p>"]]);
  add("block", "blk-map", "Administration block · Mapping an admin role to a group with group admins is refused",
    () => aliceBg(groupsList(`${smallDlg(`<h2 class="dt">Map a role to support</h2><p class="dd">Everyone in support gets the role, where you say.</p>
      ${field("Role", sel("admin", "bad"))}${field("Where", sel("Everywhere"))}
      ${al("bad", "error-circle", "support has a group admin (Bob Nguyen)", "A group with group admins cannot get a role with administration permissions. Remove its group admins first, or pick another role.", `<button class="b sm">Open support's group admins</button>`)}
      <div class="df"><button class="b">Cancel</button><button class="b primary dis" disabled>Map role</button></div>`, "width: 560px; top: 18%; z-index: 12")}`)),
    [["Refusal, not a warning", "<p>DOC-27 §3.2 and §3.4: the server refuses it, so the dialog shows the reason before Save and keeps Save off. The same refusal covers adding <code>admin.*</code> to a role already mapped to such a group (Roles tab).</p>"]]);

  // 5 Tenant admin Groups tab
  add("admin", "adm-groups", "Users and roles → Groups · Every group (Alice, tenant administrator)",
    () => aliceBg(groupsList()),
    [["Replaces Group mapping", "<p>One row per group, local and IdP: kind, members, group admins, roles (locked = set in the configuration), connections.</p>"],
     ["Edge rows", "<p><b>oncall</b>: its group admin has no effect. <b>ops</b>: a pinned mapping names <code>local:ops</code>, but no such group exists. <b>sre</b>: seen at a sign-in, no record yet.</p>"]]);
  add("admin", "adm-detail", "Users and roles → Groups · A group's detail",
    () => aliceBg(adminDlg("Groups", groupDetail())),
    [["Sections", "<p>Roles (mappings; the pinned one is locked), Members with group admin toggles and the member role, Connections as metadata with Move… and Delete.</p>"],
     ["Two kinds of role", "<p>Mappings apply where they say, to everyone in the group. The member role applies only on the group's own connections. The info icon tells them apart.</p>"]]);
  add("admin", "adm-conn", "Users and roles → Groups · A tenant administrator opens a group connection",
    () => aliceBg(adminDlg("Groups", groupDetail({ connHi: "orders-support" })) + `<div class="scrim" style="z-index: 11"></div>${connMetaDrawer()}`),
    [["Metadata only", "<p>Where it connects, owner, route, secret state, who made it. Connect is off. Move… and Delete work. Group connections never appear in Alice's sidebar.</p>"],
     ["To use it", "<p>Add me to support makes Alice a member, which is audited like any member change (OQ 15).</p>"]]);
  add("admin", "adm-create", "Users and roles → Groups · New group",
    () => aliceBg(groupsList(`${smallDlg(`<h2 class="dt">New group</h2><p class="dd">A local group. IdP groups come from the sign-in.</p>
      ${field("Name", `<div class="in val focus"><span class="muted mono">local:</span><span class="t">billing<span class="caret"></span></span></div>`, "Case-sensitive. local:billing and idp:billing are different groups.")}
      ${field("Description (optional)", `<div class="in ta">Billing team: invoices and payment streams.</div>`)}
      ${field("Members (optional)", `<div class="in val"><span class="tagset"><span class="tag">${av("carol")} Carol Diaz ${ic("dismiss")}</span><span class="tag">${av("dan")} Dan Okafor ${ic("dismiss")}</span></span><span class="t"></span></div>`)}
      ${field("Group admin (optional)", sel("Carol Diaz"), "One of the members. More later on the group's page.")}
      <div class="df"><button class="b">Cancel</button><button class="b primary">Create group</button></div>`, "width: 560px; top: 10%; z-index: 12")}`)),
    [["Fields", "<p>Name, description, members, a first group admin. Roles are mapped afterwards in the detail, so the administration block can be checked against the group admins.</p>"]]);
  add("admin", "adm-rename", "Users and roles → Groups · Rename and its refusals",
    () => aliceBg(adminDlg("Groups", groupDetail(), `<div class="scrim" style="z-index: 11"></div>
      <span class="stcap" style="left: 24px; top: 132px">Allowed</span>${smallDlg(`<h2 class="dt">Rename support</h2>${field("New name", `<div class="in val"><span class="muted mono">local:</span><span class="t">customer-support</span></div>`)}${al("info", "info", "These follow the new name", "2 role mappings and 7 connections, hosts and routes. Members stay.")}<div class="df"><button class="b">Cancel</button><button class="b primary">Rename</button></div>`, "width: 384px; left: 24px; translate: 0 0; top: 160px; z-index: 12")}
      <span class="stcap" style="left: 428px; top: 132px">Old name pinned</span>${smallDlg(`<h2 class="dt">Rename oncall</h2>${field("New name", `<div class="in val"><span class="muted mono">local:</span><span class="t">on-call</span></div>`)}${al("bad", "lock-closed", "Set in the configuration", "A pinned mapping names local:oncall. Change the configuration file first.")}<div class="df"><button class="b">Cancel</button><button class="b primary dis" disabled>Rename</button></div>`, "width: 384px; left: 428px; translate: 0 0; top: 160px; z-index: 12")}
      <span class="stcap" style="left: 832px; top: 132px">New name taken</span>${smallDlg(`<h2 class="dt">Rename support</h2>${field("New name", `<div class="in val bad"><span class="muted mono">local:</span><span class="t">ops</span></div><span class="err">${ic("error-circle", "sm")}<span>A mapping already names local:ops (admin, pinned). Its members would get that role.</span></span>`)}<span class="small">Also refused when a group called ops already exists.</span><div class="df"><button class="b">Cancel</button><button class="b primary dis" disabled>Rename</button></div>`, "width: 384px; left: 832px; translate: 0 0; top: 160px; z-index: 12")}`)),
    [["Three states", "<p>Allowed: says what follows the name. Refused while a pinned mapping names the old name. Refused when the new name exists or any mapping already names <code>local:&lt;new&gt;</code>.</p>"],
     ["Local only", "<p>IdP groups have no Rename: their name comes from the claim.</p>"]]);
  add("admin", "adm-delete", "Users and roles → Groups · Delete, and refused while it owns connections",
    () => aliceBg(adminDlg("Groups", groupDetail(), `<div class="scrim" style="z-index: 11"></div>
      <span class="stcap" style="left: 120px; top: 92px">Refused</span>${smallDlg(`<h2 class="dt">support still owns connections</h2><p class="dd">Move or delete its 5 connections, 1 SSH host and 1 route first.</p><table class="tbl tight"><tbody>${G.support.conns.slice(0, 3).map((c) => `<tr><td>${mk(c[0], "sm")} ${c[1]}</td><td class="r"><button class="b subtle sm">Move…</button></td></tr>`).join("")}<tr><td class="muted">and 4 more</td><td></td></tr></tbody></table><div class="df"><button class="b primary">Close</button></div>`, "width: 500px; left: 120px; translate: 0 0; top: 120px; z-index: 12")}
      <span class="stcap" style="left: 700px; top: 92px">Allowed</span>${smallDlg(`<h2 class="dt">Delete billing?</h2><p class="dd">Its 2 members leave it; their sessions end if they lose access. These mappings are deleted with it:</p><table class="tbl tight"><tbody><tr><td><b>viewer</b></td><td class="muted">on invoices-prod (Kafka)</td></tr><tr><td><b>operator</b></td><td class="muted">on payments (NATS)</td></tr></tbody></table>${field("Type <span class=\"mono\">billing</span> to confirm", `<input class="in" id="del-confirm" data-confirm="billing" placeholder="billing" autocomplete="off">`)}<div class="df"><button class="b">Cancel</button><span data-confirm-btn>${dangerBtn("Delete group", true)}</span></div>`, "width: 520px; left: 700px; translate: 0 0; top: 120px; z-index: 12")}`)),
    [["Allowed", "<p>Lists the editable mappings that go with it (OQ 2), then the typed name (live: type billing). Also refused while a pinned mapping names it.</p>"],
     ["Refused", "<p>While it owns connections, hosts or routes, with Move… on each.</p>"]]);

  // 6 Users pane
  const usersList = (selU, only = ["alice", "bob", "carol", "dan"]) => `<table class="tbl"><thead><tr><th>Person</th><th>Roles</th><th>From</th></tr></thead><tbody>${only.map((u) => `<tr${u === selU ? ' class="sel"' : ""}><td>${who(u)}</td><td>${u === "alice" ? bdg("info", "admin") : bdg("neu", u === "bob" || u === "carol" || u === "dan" ? "operator" : "viewer")}</td><td class="muted">Dex</td></tr>`).join("")}</tbody></table>`;
  add("users", "users-groups", "Users and roles → Users · A person's groups and the group filter",
    () => aliceBg(adminDlg("Users", `<div class="pg-bar" style="padding-top: var(--by-space-stack-md)"><div class="in" style="width: 260px">${ic("search")}<span class="t">Find a person or email</span></div>${sel("Role: any")}<div class="anchor">${sel("Group: support", "focus")}</div>${sel("Status: on")}<span class="flex"></span><button class="b primary">${ic("add")}New account</button></div>
      <div class="split" style="border-top: 1px solid var(--by-color-border-subtle); margin-top: var(--by-space-stack-md)"><div style="width: 420px; border-inline-end: 1px solid var(--by-color-border-subtle); flex-shrink: 0">${usersList("carol", ["bob", "carol"])}</div>
      <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-md)">
        <div class="who">${av("carol", "lg")}<span style="display: flex; flex-direction: column"><b>Carol Diaz</b><span class="small">carol.diaz@example.org · signs in with Dex</span></span></div>
        <div class="dsec"><div class="dsec-h"><h4>Groups <span class="n">2</span></h4><span class="r"><button class="b sm">${ic("add", "sm")}Add to a group${ic("chevron-down", "sm")}</button></span></div>
          <table class="tbl tight"><tbody>
            <tr><td><b>support</b> ${kind("local")}</td><td class="muted">Member · viewer on its connections</td><td class="r"><button class="b subtle sm">Remove</button></td></tr>
            <tr><td><b>platform-ops</b> ${kind("idp")}</td><td class="muted">Member · from her last sign-in</td><td class="r"><span class="small">${ic("lock-closed", "sm")} Identity provider</span></td></tr>
          </tbody></table></div>
        <div class="dsec"><div class="dsec-h"><h4>Roles and where they apply</h4></div>
          <table class="tbl tight"><tbody><tr><td><b>operator</b></td><td class="muted">everywhere · from group platform-ops</td></tr><tr><td><b>viewer</b></td><td class="muted">on orders-prod (Kafka) · from group support</td></tr></tbody></table>
          <span class="small">A role from a group changes in Groups or in the identity provider. Roles given directly say "given directly".</span></div>
      </div></div>`)),
    [["Groups", "<p>Local groups: Add to a group and Remove. IdP groups: read-only, locked, \"from her last sign-in\".</p>"],
     ["Filter", "<p>Group: any / each group (local and IdP) beside Role and Status.</p>"],
     ["Wording", "<p>Another person's direct role reads \"given directly\", not \"assigned to you\".</p>"]]);
  add("users", "users-new", "Users and roles → Users · Groups in the New account form",
    () => aliceBg(adminDlg("Users", `<div class="pg-region" style="margin-top: var(--by-space-stack-md)">${usersList("")}</div>`, `<div class="scrim" style="z-index: 11"></div>${smallDlg(`<h2 class="dt">New account</h2><p class="dd">A built-in account with a password. You get a setup link to hand over.</p>
      ${field("User name", `<div class="in val"><span class="t">erin.chu</span></div>`)}${field("Name (optional)", `<div class="in val"><span class="t">Erin Chu</span></div>`)}${field("Role (optional, everywhere)", sel("No role yet"))}
      ${field("Groups (optional)", `<div class="anchor"><div class="in val focus"><span class="tagset"><span class="tag">support ${ic("dismiss")}</span></span><span class="t"></span>${ic("chevron-down", "sm")}</div><div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); width: 100%"><div class="mi hi" role="option">${ic("checkmark", "sm")}<span>support</span><span class="d">2 members</span></div><div class="mi" role="option"><span style="width: 16px"></span><span>billing</span><span class="d">2 members</span></div><div class="mi" role="option"><span style="width: 16px"></span><span>oncall</span><span class="d">Gives admin</span></div><div class="help">Local groups only. IdP groups come from the sign-in.</div></div></div>`)}
      <div class="df"><button class="b">Cancel</button><button class="b primary">Create account</button></div>`, "width: 520px; top: 8%; z-index: 12")}`)),
    [["Groups field", "<p>A multi-select of local groups. A group whose roles give administration says so in the list.</p>"]]);

  // 7 Move
  const bobCtx = `<div class="menu" role="menu" style="left: 150px; top: 196px; min-width: 250px"><div class="mi" role="menuitem">${ic("plug-connected", "sm")}<span>Connect</span></div><div class="mi" role="menuitem">${ic("edit", "sm")}<span>Edit</span></div><div class="mi" role="menuitem">${ic("copy", "sm")}<span>Duplicate</span></div><div class="mi" role="menuitem">${ic("folder", "sm")}<span>Move to folder</span><span class="d">${ic("chevron-right", "sm")}</span></div><div class="mi hi" role="menuitem">${ic("arrow-export", "sm")}<span>Move to…</span><span class="d">Owner</span></div><div class="ms"></div><div class="mi danger" role="menuitem">${ic("delete", "sm")}<span>Delete</span></div></div>`;
  add("move", "move-menu", "Move · Where it starts: the connection's context menu",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane({ extra: bobCtx }), page: natsStreams() }),
    [["Two moves, two words", "<p><b>Move to folder</b> sorts your own sidebar and changes nothing else. <b>Move to…</b> changes the owner and opens the dialog below. Both also exist on the group page's Connections tab.</p>"]]);
  add("move", "move-to-group", "Move · Personal → a group Bob runs",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane(), page: natsStreams(), overlay: moveDlg("to-group") }),
    [["Entry", "<p>A connection's context menu: <b>Move to folder</b> (sorting, yours) and <b>Move to…</b> (owner). The second opens this dialog; the existing \"Move my profiles to the server\" dialog stays as it is.</p>"],
     ["Rules", "<p>Only the owner, only to a group where they are a group admin. Shared needs <code>profiles.manage</code>.</p>"]]);
  add("move", "move-refused", "Move · Group → personal is refused",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane(), page: natsStreams(), overlay: moveDlg("refused") }),
    [["Why", "<p>Team credentials stay with the team (OQ 11). Duplicate as personal copies the settings without the secrets.</p>"]]);
  add("move", "move-shared", "Move · Group → shared by a tenant administrator",
    () => aliceBg(adminDlg("Groups", groupDetail({ connHi: "orders-support" })) + `<div class="scrim" style="z-index: 12"></div>${moveDlg("shared")}`),
    [["What you see", "<p>Alice moves orders-support to Shared. The dialog names who loses access and that their sessions end. support's route cannot follow, so she picks a shared route before Move turns on.</p>"]]);

  // 8 Your groups
  add("me", "me-menu", "Account menu · Your groups",
    () => shell({ user: "bob", tabs: bobTabs(), pane: bobPane(), page: natsStreams(), acctOn: true, overlay: accountMenu() }),
    [["What you see", "<p>Your groups lists each group with its kind and whether you are a group admin. Clicking one opens its page. It reads <code>app.me.groups</code>.</p>"]]);
  add("me", "me-norole", "No-role page · Lists the person's groups",
    () => `<div class="mc" data-frame><div class="auth"><div class="authcard">
      <div class="authbrand">${ic("server", "", true)}Mightyconsole</div>
      <h2>You're signed in, but you have no role here yet</h2>
      <div class="who"><span class="av lg">EC</span><span style="display: flex; flex-direction: column"><b>Erin Chu</b><span class="small">erin.chu@example.org</span></span></div>
      ${al("warn", "warning", "Nothing here gives you a Mightyconsole role", "An administrator can give you one in Users and roles, or map one of your groups to a role. The request below has your name, user id, groups and the time.", `<button class="b sm">${ic("copy", "sm")}Copy access request</button><button class="b subtle sm">Check again</button>`)}
      <div class="dsec"><div class="dsec-h"><h4>Your groups <span class="n">2</span></h4></div>
        <div class="tagset"><span class="tag lock">${ic("people-queue")}<b>billing</b>&nbsp;${kind("local")}</span><span class="tag lock">${ic("people-queue")}<b>finance</b>&nbsp;${kind("idp")}</span></div>
        <span class="small">Neither is mapped to a role yet.</span></div>
      <button class="b" style="height: var(--by-size-control-lg)">${ic("sign-out")}Sign out</button>
    </div></div></div>`,
    [["What you see", "<p>The person's groups, so an administrator knows which one to map. The copied request lists them too.</p>"]]);

  // 9 Session ended
  const carolTabs = [{ tool: "nats", title: "Streams · support-nats", sel: true, live: false }, { tool: "nats", title: "carol-dev", sel: false }];
  add("ended", "end-dialog", "Removed from a group · The session ends (Carol)",
    () => shell({ user: "carol", tabs: carolTabs, pane: pane("nats", "5 connections · 1 connected", sec("Personal", { icon: "person", n: 1 }, conn(0, "carol-dev")) + sec("support", { icon: "people-queue", kind: "local", n: 3, view: true }, conn(0, "support-nats", { status: "connected", sel: true }) + conn(0, "support-nats-dr") + conn(0, "orders-replay")) + sec("Shared", { icon: "globe", n: 1 }, conn(0, "edge-nats"))), page: natsStreams({ role: "viewer", ro: true }), state: "Disconnected",
      overlay: `<div class="scrim"></div>${smallDlg(`<h2 class="dt">Your session ended</h2><p class="dd">Your tabs, drafts and unsent text stay on this page as they are. Sign in again, and it goes on.</p>${al("info", "info", "Your session was ended on the server", "You signed out from another browser, an administrator ended it, your access changed, or the server restarted. Sign in again to go on with the access you have now.")}<div class="df"><button class="b">Reload this page</button><button class="b primary">Sign in again</button></div>`, "width: 560px")}` }),
    [["What happens", "<p>Bob removed Carol from support. The server ends every session of hers (DOC-27 §3.5), so this is today's dialog, unchanged.</p>"]]);
  add("ended", "end-after", "Removed from a group · After signing in again, the tab of a group connection",
    () => shell({ user: "carol", tabs: carolTabs, pane: pane("nats", "2 connections · 0 connected", sec("Personal", { icon: "person", n: 1 }, conn(0, "carol-dev")) + sec("Shared", { icon: "globe", n: 1 }, conn(0, "edge-nats"))), state: "Not available",
      page: `<div class="pg"><div class="empty-state">${ic("people-queue", "es-ic")}<h2 class="pg-title">support-nats is no longer yours to use</h2><p class="pg-sub" style="white-space: normal; max-width: 520px; text-align: center">It belongs to the group support, and you are not a member any more. Its group admins can add you back.</p><div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">Close tab</button><button class="b">${ic("copy")}Copy access request</button></div><dl class="kv" style="margin-top: var(--by-space-stack-lg)"><dt>Connection</dt><dd class="mono">support-nats</dd><dt>Owner</dt><dd>support ${kind("local")}</dd><dt>Group admins</dt><dd>Ask a member of support</dd></dl></div></div>` }),
    [["What you see", "<p>The support section is gone. The tab keeps its place and says why, from the owner it remembered when it opened.</p>"],
     ["Group admins' names", "<p>Not shown: Carol can no longer read the group, so the page points to its members instead.</p>"]]);

