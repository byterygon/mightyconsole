
  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  const bobTabs = [{ tool: "nats", title: "Streams · nats-prod", sel: true, live: true }, { tool: "kafka", title: "kafka-eu", sel: false }];
  const bob = ({ pane: po = {}, ...o } = {}) => shell({ user: "bob", tabs: bobTabs, pane: bobPane(po), page: natsStreams(), ...o });
  const alice = (overlay) => shell({ user: "alice", tabs: [{ tool: "nats", title: "Streams · nats-staging", sel: true, live: true }], pane: pane("nats", "2 connections · 1 connected", sec("Personal", { icon: "person", n: 1 }, conn(0, "alice-sandbox")) + sec("Shared", { icon: "globe", n: 1 }, conn(0, "nats-staging", { status: "connected", sel: true }))), page: natsStreams({ conn: "nats-staging", owner: "Shared", role: "admin" }), status: ["nats", "nats-staging"], overlay, acctOn: false });
  const carol = (o = {}) => shell({ user: "carol", tabs: [{ tool: "nats", title: "Streams · nats-prod", sel: true, live: true }], pane: pane("nats", "3 connections · 1 connected", carolTree(o.tree ?? {}), o.extra ?? ""), page: natsStreams({ role: "viewer", ro: true }), ...o });

  // 1 Sidebar
  add("sidebar", "sb-sections", "Sidebar · Personal, each workspace, Shared (Bob)",
    () => bob(),
    [["What you see", "<p>The NATS pane in sections: <b>Personal</b>, each workspace Bob can see (<b>payments</b>, which he runs; <b>support</b>, where he is viewer), then <b>Shared</b>. The gear on payments opens its settings (section 2). On support he gets an info button instead: the read-only view.</p>"],
     ["Folders", "<p>Experiments and On call are Bob's own folders. They sort his sidebar and give no access. Click a section header to collapse it, or drag a connection onto a folder.</p>"],
     ["Who is missing", "<p>Dan has viewer everywhere in the tenant, but he sees only Shared: tenant-wide roles never reach a workspace.</p>"]]);
  add("sidebar", "sb-folder-menu", "Sidebar · A section's menu",
    () => bob({ pane: { hovPay: true, extra: `<div class="menu" role="menu" style="left: 150px; top: 238px; min-width: 260px"><div class="mi hi" role="menuitem">${ic("folder", "sm")}<span>New folder</span></div><div class="mi" role="menuitem">${ic("settings", "sm")}<span>Workspace settings</span></div><div class="mi" role="menuitem">${ic("add", "sm")}<span>Add connection to payments…</span></div><div class="ms"></div><div class="mi" role="menuitem">${ic("chevron-up", "sm")}<span>Collapse section</span></div><div class="help">Folders are yours alone and give no access.</div></div>` } }),
    [["Menu", "<p>New folder, Workspace settings (read-only for people with only an assignment), Add connection to payments (workspace admins), Collapse.</p>"],
     ["Where folders live", "<p>On the server with the account (a <code>folders</code> field of <code>app.preferences</code>), so they follow Bob to another browser.</p>"]]);
  add("sidebar", "sb-folder-drag", "Sidebar · Dragging a connection into a folder",
    () => bob({ pane: { dragging: true, extra: `<div class="m-row lifted" style="position: absolute; left: 70px; top: 344px; width: 200px"><span class="sp"></span><span class="markbox">${mk("nats", "sm")}<span class="pd off"></span></span><span>nats-replay</span></div>` } }),
    [["Drag", "<p>Dropping files nats-replay under On call; nothing else changes. A folder sorts one section only: dropping on another section's folder is refused with a toast, since owner changes go through Move to…</p>"]]);
  add("sidebar", "sb-viewer", "Sidebar · Someone with only an assignment (Carol, viewer via payments-dev)",
    () => carol({ tree: { hov: true }, extra: `<div class="tipbox" style="left: 200px; top: 214px; width: 290px"><b>payments · workspace</b><span>viewer on the whole workspace, from payments-dev; operator on kafka-eu.</span></div>` }),
    [["What changes", "<p>No gear and no Add. Hovering the section names her assignments there (<code>workspaces.get</code> gives assigned people the name and their own assignments only). Purge and New stream are off, with the reason on hover.</p>"]]);

  // 2 Workspace settings
  const bobWs = (tab, extra = "") => bob({ overlay: wsDialog("payments", { view: "admin", tab }) + extra });
  add("ws", "ws-general", "Workspace settings · General (Bob, workspace admin)",
    () => bobWs("general"),
    [["Built like Settings", "<p>The same Dialog as Settings (<code>SettingsDialog.tsx</code>): size xl with no width cap, full height, vertical tabs, one <code>SettingRow</code> per setting (icon, label, one short line, control at the end), Close in the footer.</p>"],
     ["Opened from", "<p>The gear on the workspace's sidebar header, the section menu, and the account menu's Your workspaces.</p>"],
     ["Rename and delete", "<p>Tenant administrators only (section 5); Bob sees the name as text.</p>"]]);
  add("ws", "ws-access", "Workspace settings · Access: assignments and workspace admins",
    () => bobWs("access"),
    [["Assignments", "<p>Who (a person or a group of people), role, where (the whole workspace or one connection). Whole-workspace ones also cover connections added later.</p>"],
     ["Workspace admins", "<p>Full rights here and they give access; they cannot give an admin role or change who is in a group.</p>"]]);
  add("ws", "ws-assign", "Workspace settings · Add assignment",
    () => bobWs("access", assignDlg()),
    [["Who", "<p>One search over people and groups, sectioned. People show display names only; groups show their kind and size.</p>"],
     ["Role", "<p>viewer, operator, and custom roles without an administration permission. Default viewer.</p>"],
     ["Where", "<p>Whole workspace, or one connection picked below.</p>"]]);
  add("ws", "ws-conns", "Workspace settings · Connections",
    () => bobWs("connections"),
    [["What you see", "<p>Every connection payments holds, across tools, with its route and secret state; Edit, Move to…, Delete. Add offers Connection, SSH host and Route, each owned by payments.</p>"]]);
  add("ws", "ws-hosts", "Workspace settings · SSH hosts (as Settings → SSH hosts)",
    () => bobWs("sshHosts"),
    [["Same section", "<p>The columns, sub-text and caption of <code>ssh-hosts/HostsSection.tsx</code>, filtered to payments.</p>"]]);
  add("ws", "ws-routes", "Workspace settings · Routes (as Settings → Routes)",
    () => bobWs("routes"),
    [["Same section", "<p>The columns, sub-text and caption of <code>routes/RoutesSection.tsx</code>, filtered to payments.</p>"]]);
  add("ws", "ws-readonly", "Workspace settings · Read-only for someone with an assignment (Carol)",
    () => carol({ overlay: wsDialog("payments", { view: "member", tab: "general" }) }),
    [["What changes", "<p>Two tabs: General (the name and <b>Your access</b>, what <code>workspaces.get</code> gives an assigned person) and Connections (her role on each). No description, admins, other people's assignments, SSH hosts or routes.</p>"]]);

  // 3 Settings → SSH hosts, Routes
  const bobSet = (tab, o = {}, extra = "") => bob({ gearOn: true, overlay: settingsDlg(tab, o) + extra });
  add("settings", "set-hosts", "Settings → SSH hosts · the owner filter",
    () => bobSet("sshHosts", { owner: "all", open: true }),
    [["Where", "<p>SSH hosts and Routes stay inside Settings, as today. They gain an Owner column and an Owner filter: all, Personal, each workspace Bob sees, Shared.</p>"]]);
  add("settings", "set-routes", "Settings → Routes · filtered to one workspace",
    () => bobSet("routes", { owner: "payments" }),
    [["Filter", "<p>Owner: payments shows payments' routes; the same list as the workspace's own Routes tab.</p>"]]);
  add("settings", "set-host-new", "Settings → SSH hosts · New SSH host with its owner",
    () => bobSet("sshHosts", {}, hostSheet()),
    [["Owner", "<p>Personal or a workspace Bob runs (Shared with <code>profiles.manage</code>). A host serves only its owner's connections and routes.</p>"]]);

  // 4 Add connection
  add("add", "add-conn", "Add connection · Owner choice",
    () => bob({ overlay: addConnSheet() }),
    [["Owner", "<p>Personal, each workspace where Bob is a workspace admin, Shared with <code>profiles.manage</code> (not Bob, so not listed). Click an owner: the route hint follows.</p>"]]);
  add("add", "add-route", "Add connection · A workspace connection picks only its workspace's routes",
    () => bob({ overlay: addConnSheet({ routeMenu: true }) }),
    [["Why greyed rather than hidden", "<p>So a workspace admin who expects the tenant's <b>prod</b> route learns why it is not offered.</p>"]]);

  // 5 Users and roles
  add("admin", "adm-workspaces", "Users and roles → Workspaces (Alice, tenant administrator)",
    () => alice(adminDlg("Workspaces", workspacesTab())),
    [["Same dialog", "<p>The Users and roles Dialog as today (<code>AdminDialog.tsx</code>: xl, horizontal tabs); <b>Group mapping</b> becomes <b>Groups</b>, and <b>Workspaces</b> is new.</p>"],
     ["Actions", "<p>New workspace, Workspace settings (section 2, tenant view), Rename, Delete.</p>"]]);
  add("admin", "adm-ws-new", "Users and roles → Workspaces · New workspace",
    () => alice(adminDlg("Workspaces", workspacesTab()) + smallDlg(`<h2 class="dt">New workspace</h2><p class="dd">A container for one team's connections.</p>
      ${field("Name", `<div class="in val focus"><span class="t">data-lab<span class="caret"></span></span></div>`, "Unique on this server.")}
      ${field("Description (optional)", input("Notebooks' Kafka and the lab's Docker hosts."))}
      ${field(`Workspace admins ${inf("They add connections and give access inside it. You can appoint more later.")}`, `<div class="in val"><span class="tagset"><span class="tag">${av("hana")} Hana Sato ${ic("dismiss")}</span></span><span class="t"></span></div>`)}
      <div class="df"><button class="b">Cancel</button><button class="b primary">Create workspace</button></div>`, "top: 14%")),
    [["Fields", "<p>Name, description, workspace admins (people only).</p>"]]);
  add("admin", "adm-ws-tenant", "Workspace settings · The tenant administrator's view",
    () => alice(wsDialog("payments", { view: "tenant", tab: "connections" })),
    [["Metadata only", "<p>Alice sees where payments' connections go, moves or deletes them, and runs Access like a workspace admin. She cannot connect unless she gives herself an assignment, which is audited.</p>"],
     ["General", "<p>Her General tab adds Rename and Delete the workspace (typed name; refused while it holds connections).</p>"]]);
  add("admin", "adm-ws-delete", "Workspace settings · Delete, as a tenant administrator",
    () => alice(wsDialog("payments", { view: "tenant", tab: "general" })),
    [["Delete", "<p>The row is built like Settings → Advanced → Forget everything: type the name, then Delete. It stays off while payments holds anything, and the line says what.</p>"]]);
  add("admin", "adm-groups", "Users and roles → Groups · groups of people",
    () => alice(adminDlg("Groups", groupsTab())),
    [["Groups only list people", "<p>Members and the roles they map to (tenant-wide). A group owns no connection. The last column shows where workspaces gave it access, read-only.</p>"]]);
  add("admin", "adm-group-edit", "Users and roles → Groups · editing a local group",
    () => alice(adminDlg("Groups", groupsTab()) + smallDlg(`<h2 class="dt">payments-dev</h2><p class="dd">Local group. Only tenant administrators change its members.</p>
      ${field("Description", input("Payments developers."))}
      ${field("Members", `<div class="in val"><span class="tagset"><span class="tag">${av("carol")} Carol Diaz ${ic("dismiss")}</span><span class="tag">${av("erin")} Erin Chu ${ic("dismiss")}</span></span><span class="t muted">Add a person</span></div>`)}
      ${field(`Roles ${inf("Mappings: they apply where they say, to everyone in the group. They never reach a workspace.")}`, `<span class="muted">No role.</span> <button class="b sm">${ic("add", "sm")}Map a role</button>`)}
      ${al("info", "box", "Used in workspaces", "payments: viewer on the whole workspace. Adding someone here gives them that too.")}
      <div class="df"><button class="b">Cancel</button><button class="b primary">Save</button></div>`, "top: 14%")),
    [["Why say it", "<p>Adding a person to payments-dev gives them payments' access, so the dialog names where the group has access.</p>"]]);
  add("admin", "adm-users", "Users and roles → Users · a person's groups and workspaces",
    () => alice(adminDlg("Users", usersTab())),
    [["Groups", "<p>Local groups: Add to a group, Remove. IdP groups: read-only.</p>"],
     ["Workspaces", "<p>Her access per workspace, with where it comes from. Read-only here: the workspace's settings change it.</p>"]]);

  // 6 Move
  const ctx = `<div class="menu" role="menu" style="left: 150px; top: 200px; min-width: 250px"><div class="mi" role="menuitem">${ic("plug-connected", "sm")}<span>Connect</span></div><div class="mi" role="menuitem">${ic("edit", "sm")}<span>Edit</span></div><div class="mi" role="menuitem">${ic("copy", "sm")}<span>Duplicate</span></div><div class="mi" role="menuitem">${ic("folder", "sm")}<span>Move to folder</span><span class="d">${ic("chevron-right", "sm")}</span></div><div class="mi hi" role="menuitem">${ic("arrow-export", "sm")}<span>Move to…</span><span class="d">Owner</span></div><div class="ms"></div><div class="mi danger" role="menuitem">${ic("delete", "sm")}<span>Delete</span></div></div>`;
  add("move", "move-menu", "Move · From the connection's context menu",
    () => bob({ pane: { hovDev: true, extra: ctx } }),
    [["Two moves", "<p><b>Move to folder</b> sorts your sidebar. <b>Move to…</b> changes the owner.</p>"]]);
  add("move", "move-to-ws", "Move · Personal → a workspace Bob runs",
    () => bob({ overlay: moveDlg("to-ws") }),
    [["Rules", "<p>Only the owner, only into a workspace where they are a workspace admin. The route must be the new owner's.</p>"]]);
  add("move", "move-refused", "Move · Workspace → personal is refused",
    () => bob({ overlay: moveDlg("refused") }),
    [["Why", "<p>Team credentials stay with the team. Duplicate as personal copies the settings without the secrets.</p>"]]);
  add("move", "move-shared", "Move · Workspace → Shared by a tenant administrator",
    () => alice(wsDialog("payments", { view: "tenant", tab: "connections" }) + `<div class="scrim" style="z-index: 12"></div>` + moveDlg("shared")),
    [["What you see", "<p>Who loses access, that their sessions end, that assignments scoped to it are removed, and a shared route to pick before Move turns on (DOC-27 §3.4).</p>"]]);

  // 7 Your workspaces
  add("me", "me-menu", "Account menu · Your workspaces",
    () => bob({ acctOn: true, overlay: accountMenu() }),
    [["What you see", "<p>Each workspace from <code>app.me.workspaces</code>, marked Workspace admin or Assigned; a click opens its settings.</p>"]]);
  add("me", "me-norole", "No-role page · lists the person's groups and workspaces",
    () => `<div class="mc" data-frame><div class="auth"><div class="authcard">
      <div class="authbrand">${ic("server", "", true)}Mightyconsole</div>
      <h2>You're signed in, but you have no role here yet</h2>
      <div class="who"><span class="av lg">FN</span><span style="display: flex; flex-direction: column"><b>Finn Nolan</b><span class="small">finn.nolan@example.org</span></span></div>
      ${al("warn", "warning", "Nothing here gives you a Mightyconsole role", "An administrator can give you one in Users and roles.", `<button class="b sm">${ic("copy", "sm")}Copy access request</button><button class="b subtle sm">Check again</button>`)}
      <div class="dsec"><div class="dsec-h"><h4>Your groups <span class="n">1</span></h4></div><div class="tagset"><span class="tag lock">${ic("people-queue")}<b>finance</b>&nbsp;${kind("idp")}</span></div></div>
      <div class="dsec"><div class="dsec-h"><h4>Your workspaces <span class="n">1</span> ${inf("An assignment in a workspace alone does not open Mightyconsole: it needs a role here first.")}</h4></div><div class="tagset"><span class="tag lock">${wsIcon()}<b>payments</b>&nbsp;<span class="muted">assigned</span></span></div></div>
      <button class="b" style="height: var(--by-size-control-lg)">${ic("sign-out")}Sign out</button>
    </div></div></div>`,
    [["What you see", "<p>The person's groups and workspaces (DOC-27 §3.7), so an administrator knows what to fix. A workspace assignment alone does not pass the gate. The copied request lists them too.</p>"]]);

  // 8 Access lost
  const carolGone = (overlay = "", tree) => shell({ user: "carol", tabs: [{ tool: "nats", title: "Streams · nats-prod", sel: true }], pane: pane("nats", tree ? "3 connections · 1 connected" : "2 connections · 0 connected", tree ?? sec("Personal", { icon: "person", n: 1 }, conn(0, "carol-dev")) + sec("Shared", { icon: "globe", n: 1 }, conn(0, "nats-staging"))), page: overlay ? natsStreams({ role: "viewer", ro: true }) : `<div class="pg"><div class="empty-state">${ic("box", "es-ic")}<h2 class="pg-title">nats-prod is no longer yours to use</h2><p class="pg-sub" style="white-space: normal; max-text-align: center">It is in the workspace payments, and you have no access there now.</p><div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">Close tab</button><button class="b">${ic("copy")}Copy access request</button></div></div></div>`, state: overlay ? "Disconnected" : "Not available", overlay });
  add("ended", "end-dialog", "Access lost · The session ends (Carol)",
    () => carolGone(`<div class="scrim"></div><div class="dlg" role="alertdialog"><h2 class="dt">Your session ended</h2><p class="dd">Your tabs, drafts and unsent text stay on this page as they are. Sign in again, and it goes on.</p>${al("info", "info", "Your session was ended on the server", "You signed out from another browser, an administrator ended it, your access changed, or the server restarted.")}<div class="df"><button class="b">Reload this page</button><button class="b primary">Sign in again</button></div></div>`, carolTree()),
    [["What happens", "<p>Alice removed Carol from payments-dev (or Bob removed her assignment). The server ends her sessions; this is today's dialog, unchanged.</p>"]]);
  add("ended", "end-after", "Access lost · After signing in again",
    () => carolGone(),
    [["What you see", "<p>The payments section is gone. The tab keeps its place and says why, from the owner it remembered.</p>"]]);
