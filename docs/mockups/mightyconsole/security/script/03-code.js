(() => {
"use strict";
const svg = (name, opts = {}) => {
  const set = MARKS[name] || ICONS[name];
  if (!set) return "";
  const box = MARKS[name] ? 24 : 20;
  const paths = opts.filled && set.filled ? set.filled : set.regular;
  return `<svg viewBox="0 0 ${box} ${box}" class="${opts.cls || "i sm"}" aria-hidden="true" focusable="false">${paths.map((d) => `<path d="${d}"/>`).join("")}</svg>`;
};
const ic = (n, cls, filled) => svg(n, { cls: cls || "i sm", filled });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---- Example world: one server, one identity provider, five tools -------------------------------
const IDP = "Keycloak";
const IDP_HOST = "sso.corp.example";
const HOST = "mc.platform.corp.example";
const ADMINS = "Uy Son or Minh Le";
const TOOLS = {
  nats: { label: "NATS", mark: "NatsMark" },
  k8s: { label: "Kubernetes", mark: "KubernetesMark" },
  docker: { label: "Docker", icon: "BoxMultiple" },
  temporal: { label: "Temporal", mark: "TemporalMark" },
  langgraph: { label: "LangGraph", mark: "LangGraphMark" },
};
const NAV = [["Messaging", ["nats"]], ["Infrastructure", ["k8s", "docker"]], ["Workflows and agents", ["temporal", "langgraph"]]];
const COUNTS = { nats: 3, k8s: 2, docker: 1, temporal: 1, langgraph: 1 };
const sign = (t, cls) => svg(TOOLS[t].mark || TOOLS[t].icon, { cls: cls || "mk sm" });

// ---- The shell ------------------------------------------------------------------------------------
// o.sel: the selected nav item (a tool, "users" or "audit"); o.locked: { tool: true }; o.hidden: [tool];
// o.admin: show the Administration group; o.tabs: [{ tool|icon, title, sel }]; o.pane: html or null;
// o.content: html; o.top: html above the body (bars); o.over: html over everything; o.user: "open" | true.
function shell(o) {
  const tabs = (o.tabs || []).map((t) => `<div class="m-tab${t.sel ? " sel" : ""}" role="tab" aria-selected="${!!t.sel}">${t.tool ? sign(t.tool) : ic(t.icon)}<span class="tt">${esc(t.title)}</span><span class="x">${ic("Dismiss")}</span></div>`).join("");
  const navItem = (t) => {
    if ((o.hidden || []).includes(t)) return "";
    const locked = (o.locked || {})[t];
    const sel = o.sel === t;
    return `<div class="m-nav-item${sel ? " sel" : ""}${locked ? " locked" : ""}${o.navFocus === t ? " focus" : ""}" data-nav="${t}" role="link" tabindex="0"${locked ? ' aria-disabled="true"' : ""}><span class="markbox">${sign(t, "mk")}${!locked && COUNTS[t] ? '<span class="pd"></span>' : ""}</span><span>${TOOLS[t].label}</span>${locked ? ic("LockClosed", "lock") : `<span class="meta">${COUNTS[t]}</span>`}</div>`;
  };
  const nav = NAV.map(([cat, tools]) => {
    const items = tools.map(navItem).join("");
    return items ? `<div class="m-nav-head">${esc(cat)}</div>${items}` : "";
  }).join("");
  const admin = o.admin === false ? "" : `<div class="m-nav-sep"></div><div class="m-nav-head">Administration</div>
    <div class="m-nav-item${o.sel === "users" ? " sel" : ""}" role="link" tabindex="0">${ic("Person", "i")}<span>Users and roles</span>${o.noRoleCount ? `<span class="meta"><span class="bdg warn">${o.noRoleCount}</span></span>` : ""}</div>
    <div class="m-nav-item${o.sel === "audit" ? " sel" : ""}" role="link" tabindex="0">${ic("History", "i")}<span>Audit log</span></div>`;
  const me = o.me || ["US", "Uy Son", "admin"];
  const user = o.user === false ? "" : `<button class="avbtn${o.user === "open" ? " open" : ""}" type="button" aria-haspopup="menu" aria-expanded="${o.user === "open"}" aria-label="${me[1]}, account menu" data-avatar><span class="av">${me[0]}</span>${ic("ChevronDown")}</button>`;
  return `<div class="mc" data-mc>
    <header class="m-title"><button class="b ib" type="button" aria-label="Toggle sidebar">${ic("PanelLeft")}</button><span class="m-app">${ic("Server", "i", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs}</div><span class="flex"></span>
      <button class="b m-search" type="button">${ic("Search")}<span class="t">Search commands</span><span class="kbd">Ctrl+K</span></button><button class="b ib" type="button" aria-label="Settings">${ic("Settings")}</button><button class="b ib" type="button" aria-label="Keyboard shortcuts">${ic("QuestionCircle")}</button>${user}</header>
    ${o.top || ""}
    <div class="m-body">
      <nav class="m-drawer" aria-label="Tools"><div class="scroll">${nav}${admin}</div></nav>
      ${o.pane ? `<aside class="m-pane layer">${o.pane}</aside>` : ""}
      <main class="m-content layer">${o.content || ""}</main>
    </div>
    <footer class="m-status">${o.status || `<span class="it fg">${sign("nats")}NATS · nats-prod</span><span class="it">3 tabs</span>`}<span class="flex"></span>${o.user === false ? "" : `<span class="it">${ic("Person")}${me[1]} · ${me[2]}</span>`}<span class="it">${esc(HOST)}</span></footer>
    ${o.over || ""}
  </div>`;
}

// The NATS pane: profiles, with nats-prod open on Streams › ORDERS.
function natsPane(opts = {}) {
  const row = (lbl, icon, depth, extra = "") => `<div class="m-row${extra.includes("sel") ? " sel" : ""}" style="padding-inline-start:${4 + depth * 16}px">${extra.includes("open") ? `<span class="chev">${ic("ChevronDown")}</span>` : extra.includes("closed") ? `<span class="chev">${ic("ChevronRight")}</span>` : '<span class="sp"></span>'}${icon}<span class="lbl">${esc(lbl)}</span>${extra.includes("own") ? `<span class="own" title="Personal: only you">${ic("Person")}</span>` : ""}</div>`;
  const prof = (name, status, extra) => row(name, `<span class="markbox">${sign("nats")}<span class="pd${status === "off" ? " off" : ""}"></span></span>`, 0, extra);
  let tree;
  if (opts.sections) {
    tree = `<div class="paneSec">Shared<span class="n">2</span></div>${prof("nats-prod", "on", "closed")}${prof("nats-staging", "off", "closed")}
      <div class="paneSec">Personal<span class="n">1</span></div>${prof("nats-dev", "on", "closed own")}`;
  } else {
    tree = `${prof("nats-dev", "on", "closed")}${prof("nats-prod", "on", "open")}
      ${row("Server", ic("Server", "ri"), 1)}${row("Subjects", ic("NumberSymbol", "ri"), 1, "closed")}${row("Streams", ic("Database", "ri"), 1, "open")}
      ${row("ORDERS", ic("Database", "ri"), 2, "sel")}${row("PAYMENTS", ic("Database", "ri"), 2)}${row("AUDIT", ic("Database", "ri"), 2)}
      ${row("Key-Value", ic("Key", "ri"), 1, "closed")}${row("Object Store", ic("Folder", "ri"), 1, "closed")}${prof("nats-staging", "off", "closed")}`;
  }
  return `<div class="m-pane-head"><div class="tt"><span class="t">NATS</span><span class="s">3 connections · 2 connected</span></div><button class="b ib" type="button" aria-label="Add connection">${ic("Add")}</button></div>
    <div class="m-pane-search"><div class="in">${ic("Search")}<span class="t">Filter</span></div></div>
    <div class="m-tree" role="tree">${tree}</div>`;
}

// The ORDERS stream tab on nats-prod. acts: html of the header actions.
function ordersTab(acts) {
  const rows = [["1,204,118", "orders.created", "10:42:07", "412 B", '{"orderId":"o-48213","total":129.9}'], ["1,204,117", "orders.paid", "10:42:07", "388 B", '{"orderId":"o-48212","method":"card"}'], ["1,204,116", "orders.created", "10:42:06", "409 B", '{"orderId":"o-48212","total":42.0}'], ["1,204,115", "orders.shipped", "10:42:04", "301 B", '{"orderId":"o-48190","carrier":"vnpost"}'], ["1,204,114", "orders.created", "10:42:01", "415 B", '{"orderId":"o-48211","total":310.5}'], ["1,204,113", "orders.paid", "10:41:58", "390 B", '{"orderId":"o-48209","method":"transfer"}']];
  return `<div class="navrow">${ic("ArrowLeft")}<span><span>nats-prod</span> <span class="sepc">›</span> <span>Streams</span> <span class="sepc">›</span> <span class="crumb">ORDERS</span></span><span class="link">/nats/nats-prod/streams/ORDERS</span>${ic("Copy")}</div>
    <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">ORDERS ${ic("Copy")}</h2><p class="pg-sub">NATS · <b>nats-prod</b> · Stream · orders.&gt;</p></div><div class="pg-actions">${acts}</div></div>
    <dl class="facts"><div><dt>Messages</dt><dd>1,204,118</dd></div><div><dt>Size</dt><dd>2.1 GB</dd></div><div><dt>Replicas</dt><dd>3</dd></div><div><dt>Consumers</dt><dd>2</dd></div><div><dt>Retention</dt><dd>limits · 30 days</dd></div></dl>
    <div class="stabs"><span class="stab sel">Messages</span><span class="stab">Consumers <span class="n">2</span></span><span class="stab">Info</span></div>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Seq</th><th>Subject</th><th>Time</th><th>Size</th><th>Payload</th></tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i === 1 ? "" : "mono"}${i === 4 ? " trunc" : ""}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}
const BT_LOCK = { k8s: true, langgraph: true };
const natsTabs = [{ tool: "nats", title: "ORDERS", sel: true }, { tool: "nats", title: "Subscribe orders.>" }, { tool: "docker", title: "shop-api-1" }];
const ordersActs = (o = {}) => `<button class="b" type="button">${ic("Play")}Live tail</button><button class="b" type="button"${o.edit ? ` aria-disabled="true"` : ""}>${ic("Edit")}Edit</button><button class="b" type="button"${o.purge ? ` aria-disabled="true" data-a="purge"` : ""}>Purge…</button><button class="b danger" type="button" data-a="delete"${o.del ? ' aria-disabled="true"' : ""}>${ic("Delete")}Delete…</button>`;

// Small parts
const mbar = (kind, icon, title, body, acts, ref) => `<div class="mbar ${kind}" role="${kind === "bad" ? "alert" : "status"}">${ic(icon, "i", true)}<div class="body"><b>${title}</b>${body ? `<p>${body}</p>` : ""}${acts ? `<div class="acts">${acts}</div>` : ""}${ref ? `<span class="ref">${ref}</span>` : ""}</div></div>`;
const brand = (sub) => `<div class="brand"><span class="logo">${ic("Server", "", true)}</span><span class="nm"><b>Mightyconsole</b><span class="cap">${esc(sub || HOST)}</span></span></div>`;
const authPage = (card, foot) => `<div class="mc" data-mc><div class="auth"><div class="auth-card layer${card.wide ? " wide" : ""}">${card.html}</div><div class="auth-foot">${foot || `<span>Mightyconsole 0.2.0</span><span>${esc(HOST)}</span>`}</div></div></div>`;
const dlg = (o) => `<div class="scrim"></div><div class="dlg${o.wide ? " wide" : ""}" role="${o.alert ? "alertdialog" : "dialog"}" aria-modal="true" aria-labelledby="dt"><div class="dlg-h">${o.icon || ""}<h3 id="dt">${o.title}</h3><button class="b ib" type="button" aria-label="Close">${ic("Dismiss")}</button></div><div class="dlg-b">${o.body}</div><div class="dlg-f">${o.note ? `<span class="note">${o.note}</span>` : o.footStart || '<span class="flex"></span>'}${o.foot}</div></div>`;
const tip = (at, side, html, cls = "wrapit") => `<div class="tip ${cls}" role="tooltip" data-pop data-at="${esc(at)}" data-side="${side}">${html}</div>`;
const pin = (n, at, side) => `<span class="pin" data-pop data-at="${esc(at)}" data-side="${side}" aria-hidden="true">${n}</span>`;
const chk = (on, dis) => `<span class="chk${on === "mixed" ? " mixed" : on ? " on" : ""}${dis ? " dis" : ""}" role="checkbox" aria-checked="${on === "mixed" ? "mixed" : !!on}"${dis ? ' aria-disabled="true"' : ""}>${on && on !== "mixed" ? ic("Checkmark") : ""}</span>`;
const rad = (on) => `<span class="rad${on ? " on" : ""}" role="radio" aria-checked="${!!on}"></span>`;
const pgHead = (title, sub, acts) => `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${title}</h2><p class="pg-sub">${sub}</p></div><div class="pg-actions">${acts || ""}</div></div>`;

// ---- Frames ---------------------------------------------------------------------------------------
const F = {};
const BT = ["BT", "Bao Tran", "operator"];

// 1. Sign in and its errors (DOC-25 3.2.2: errors come back as login_error=<code>, never the IdP's reason)
F.signin = { states: [["ready", "Ready"], ["redirect", "Redirecting"], ["unreachable", "unreachable"], ["denied", "denied"], ["invalid", "invalid"], ["disabled", "disabled"], ["norole", "No role yet"], ["expired", "Session expired"], ["ended", "Session ended"], ["local", "Local mode"]], render(s) {
  const go = (label = `Continue with ${IDP}`, icon = "Person") => `<button class="b primary big" type="button" data-focus1>${ic(icon)}${label}</button>`;
  const lead = `<p class="muted">You sign in with your company account at <b>${IDP_HOST}</b>, then come back here.</p>`;
  const when = (t) => `${t} · recorded in the audit log`;
  let body;
  switch (s) {
    case "redirect": body = `<h2>Sign in</h2><div class="row" role="status"><span class="spin lg"></span><div class="stack sm"><b>Taking you to ${IDP}…</b><span class="cap">If nothing happens in a few seconds, <a class="lnk" href="#">open ${IDP_HOST} yourself</a>.</span></div></div><button class="b big" type="button">Cancel</button>`; break;
    case "unreachable": body = `<h2>Sign in</h2>${mbar("bad", "ErrorCircle", `Mightyconsole can't reach ${IDP}`, `The server got no answer from ${IDP_HOST}. Your account is fine; the server keeps trying. If this goes on, ask whoever runs Mightyconsole to check its connection to ${IDP}.`, "", when("10:42:07"))}${go("Try again", "ArrowClockwise")}`; break;
    case "denied": body = `<h2>Sign in</h2>${mbar("bad", "ErrorCircle", `${IDP} didn't sign you in`, `It refused the sign-in. If you should have access, ask your identity administrator to let you use Mightyconsole in ${IDP}.`, "", when("10:43:15"))}${go("Try again", "ArrowClockwise")}`; break;
    case "invalid": body = `<h2>Sign in</h2>${mbar("bad", "ErrorCircle", "The sign-in couldn't be checked", "Start again from this page, in this browser. If it fails again, tell an administrator the time below; the reason is in the audit log.", "", when("10:43:40"))}${go("Start again", "ArrowClockwise")}`; break;
    case "disabled": body = `<h2>Sign in</h2>${mbar("bad", "DismissCircle", "Your Mightyconsole account is turned off", `An administrator turned it off here; ${IDP} still knows you. Ask ${ADMINS} if you think this is a mistake.`, "", when("10:44:02"))}`; break;
    case "norole": body = `<h2>You're signed in, but you have no role here yet</h2>
      <div class="row"><span class="av lg neu">LP</span><div class="stack sm"><b>Lan Pham</b><span class="cap">lan.pham@corp.example · groups: eng, eng-frontend</span></div></div>
      ${mbar("warn", "Warning", "None of your groups gives a Mightyconsole role", `An administrator can give you one in Users and roles: ${ADMINS}. The request below has your name, email and groups.`, `<button class="b sm" type="button" data-focus1>${ic("Copy")}Copy access request</button>`)}
      <button class="b big" type="button">${ic("SignOut")}Sign out</button>`; break;
    case "expired": body = `<h2>Your session ended</h2>${mbar("info", "Clock", "Signed out after 60 minutes without activity", "Sign in again to go on. Your tabs come back where you left them; live views wait for you to press Start.")}${go("Sign in again")}`; break;
    case "ended": body = `<h2>You were signed out</h2>${mbar("info", "SignOut", "Your session was ended on the server", "You signed out from another browser, an administrator ended it, your access changed, or the server restarted. Sign in again to go on with the access you have now.")}${go("Sign in again")}`; break;
    case "local": body = `<h2>Open the launch link</h2><p class="muted">This server runs in local mode: one person, no sign-in. It printed a launch link when it started and wrote it to <span class="mono">launch-url</span> in its data directory.</p>${mbar("info", "Info", "Local mode: one user, no login", "Only someone who can read the server's output or its data directory can open it. Every browser of that person can use the same link until the server stops.")}`; break;
    default: body = `<h2>Sign in</h2>${lead}${go()}`;
  }
  return authPage({ html: `${brand(s === "local" ? "127.0.0.1:7443" : HOST)}${body}` });
} };

F.bootstrap = { render() {
  return authPage({ wide: true, html: `${brand()}<div class="steps"><span class="st done"><span class="n">${ic("Checkmark")}</span>Sign in</span><span class="st cur"><span class="n">2</span>Bootstrap code</span><span class="st"><span class="n">3</span>Map groups</span></div>
    <h2>Set up Mightyconsole</h2>
    <p class="muted">This server has no administrator yet. You're signed in as <b>Uy Son</b> (uy.son@corp.example). Enter the bootstrap code to become its first administrator.</p>
    <div class="fld"><label for="sc">Bootstrap code</label><input class="txt mono" id="sc" value="7KQM2-WXD4P-" autocomplete="off" spellcheck="false" data-focus1><span class="desc">In the file <span class="mono">bootstrap-code</span> in the server's data directory; the server printed that path when it started, never the code. It works once. Five wrong tries delete it; restarting the server makes a new one.</span></div>
    <div class="row"><span class="flex"></span><button class="b" type="button">${ic("SignOut")}Sign out</button><button class="b primary" type="button">Become administrator</button></div>` });
} };

F.breakglass = { states: [["active", "Signed in"], ["used", "Link used or expired"]], render(s) {
  if (s === "used") return authPage({ html: `${brand()}<h2>Break-glass</h2>${mbar("bad", "ErrorCircle", "This break-glass link was used or has expired", "Each link works once, for 15 minutes. Run the command again on the server's machine for a new one.")}<div class="box mono cap">$ mightyconsole-server breakglass --ttl 15m</div><a class="lnk cap" href="#">${ic("ArrowLeft")} Back to sign-in</a>` });
  const top = `<div class="gbar" role="status">${ic("Warning", "i", true)}<span>Break-glass session · <span class="mono">ops</span> on mc-host · administrator · ends at 11:02, cannot be extended · every action is recorded</span><span class="flex"></span><button class="b sm" type="button">${ic("SignOut")}Sign out</button></div>`;
  return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), top, user: false, status: `<span class="it fg">${sign("nats")}NATS · nats-prod</span><span class="it">Signed in without ${IDP}</span>` });
} };

// 2. Who you are
const userMenu = `<div class="menu" role="menu" aria-label="Account" data-pop data-at="[data-avatar]" data-side="below-end" style="width:330px">
  <div class="row" style="padding:var(--by-space-2)"><span class="av lg">US</span><div class="stack sm" style="gap:2px"><b>Uy Son</b><span class="cap">uy.son@corp.example</span></div></div>
  <div class="row wrap" style="padding:0 var(--by-space-2) var(--by-space-2);gap:var(--by-space-1)"><span class="bdg info">admin</span><span class="cap">everywhere · from group platform-admins</span></div>
  <div class="cap" style="padding:0 var(--by-space-2) var(--by-space-2)">Signed in with ${IDP} at 08:14 · this session ends by 20:14</div>
  <div class="ms"></div>
  <button class="mi" role="menuitem" type="button">${ic("Globe")}Sessions<span class="k">3 active</span></button>
  <button class="mi" role="menuitem" type="button">${ic("Shield")}My access</button>
  <button class="mi" role="menuitem" type="button">${ic("Settings")}Settings<span class="k">Ctrl+,</span></button>
  <div class="ms"></div>
  <button class="mi" role="menuitem" type="button">${ic("SignOut")}Sign out</button></div>`;
F.usermenu = { render() { return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), user: "open", over: userMenu }); } };

F.sessions = { render() {
  const rows = [["Chrome on macOS", "10.0.4.21", "08:14 today", "Now", true], ["Firefox on Ubuntu", "10.0.7.3", "Nov 22, 21:02", "09:58 today", false], ["Edge on Windows", "10.20.1.8", "Today 07:40", "08:02 today", false]];
  const body = `<p class="muted">Each browser you're signed in with. Signing one out ends it at once: its live views stop and its tabs show the sign-in page.</p>
    <table class="tbl" style="margin-inline:calc(-1 * var(--by-space-inset-xl))"><thead><tr><th style="padding-inline-start:var(--by-space-inset-xl)">Browser</th><th>From</th><th>Signed in</th><th>Last active</th><th></th></tr></thead><tbody>${rows.map((r) => `<tr><td style="padding-inline-start:var(--by-space-inset-xl)">${esc(r[0])}${r[4] ? ' <span class="bdg ok">This browser</span>' : ""}</td><td class="mono">${esc(r[1])}</td><td>${esc(r[2])}</td><td>${esc(r[3])}</td><td class="r" style="padding-inline-end:var(--by-space-inset-xl)">${r[4] ? "" : `<button class="b sm" type="button">Sign out</button>`}</td></tr>`).join("")}</tbody></table>`;
  return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), over: dlg({ wide: true, title: "Your sessions", body, note: `${ic("Info")}A session ends after 60 minutes without activity or 12 hours after sign-in, and when the server restarts.`, foot: `<button class="b danger" type="button">Sign out of other sessions</button><button class="b primary" type="button" data-focus1>Close</button>` }) });
} };

F.expiry = { states: [["idle", "60-minute idle limit"], ["absolute", "12-hour limit"]], render(s) {
  const top = s === "idle"
    ? `<div class="gbar info" role="alert">${ic("Clock", "i", true)}<span><b>You'll be signed out at 10:47</b> (in 4 minutes) because nothing happened here for 55 minutes. Live views alone don't count.</span><span class="flex"></span><button class="b sm" type="button" data-focus1>Stay signed in</button></div>`
    : `<div class="gbar info" role="alert">${ic("Clock", "i", true)}<span><b>Your session ends at 20:14</b> (in 5 minutes), 12 hours after you signed in. Sign in again now: your tabs come back, live views wait for Start.</span><span class="flex"></span><button class="b sm" type="button" data-focus1>Sign in again</button><button class="b sm subtle" type="button">Later</button></div>`;
  return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), top });
} };

// 3. When you can't (seen as Bao Tran: operator on nats-prod, nats-staging, build-host, and orders-temporal namespaces orders-*)
const k8sTip = `<b>Kubernetes</b><span>You can't open this tool: none of your roles covers a Kubernetes profile (it needs <span class="mono">k8s.read</span> on one).</span><span class="muted">Who can grant it: ${ADMINS}.</span><span class="tl"><a href="#">Copy access request</a><a href="#">My access</a></span>`;
F.navlocked = { states: [["shown", "Shown, locked"], ["hidden", "Hidden"]], render(s) {
  const hidden = s === "hidden";
  return shell({ me: BT, sel: "nats", admin: false, tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs({ del: true, purge: true })), locked: hidden ? {} : BT_LOCK, hidden: hidden ? Object.keys(BT_LOCK) : [], navFocus: hidden ? null : "k8s", over: hidden ? "" : tip('[data-nav="k8s"]', "right", k8sTip) });
} };

F.disabled = { render() {
  const t = `<b>Deleting a stream needs nats.destroy on nats-prod</b><span>Your role there, operator, reads and writes but doesn't delete. Only admin holds destroy.</span><span class="muted">Who can grant it: ${ADMINS}.</span><span class="tl"><a href="#">Copy access request</a><a href="#">My access</a></span>`;
  return shell({ me: BT, locked: BT_LOCK, sel: "nats", admin: false, tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs({ del: true, purge: true })).replace('data-a="delete" aria-disabled="true"', 'data-a="delete" aria-disabled="true" style="outline:2px solid var(--by-color-border-focus);outline-offset:2px"'), over: tip('[data-a="delete"]', "below-end", t) });
} };

function temporalTab() {
  const rows = [["order-48213", "OrderWorkflow", "Running", "10:41:02"], ["order-48212", "OrderWorkflow", "Completed", "10:40:47"], ["order-48190", "OrderWorkflow", "Failed", "10:36:10"], ["refund-2201", "RefundWorkflow", "Running", "10:31:55"], ["order-48177", "OrderWorkflow", "Completed", "10:29:13"]];
  const st = (v) => v === "Running" ? '<span class="bdg info">Running</span>' : v === "Failed" ? '<span class="bdg bad">Failed</span>' : '<span class="bdg ok">Completed</span>';
  return `<div class="navrow">${ic("ArrowLeft")}<span><span>orders-temporal</span> <span class="sepc">›</span> <span>orders-eu</span> <span class="sepc">›</span> <span class="crumb">Workflows</span></span><span class="link">/temporal/orders-temporal/ns/orders-eu/workflows</span>${ic("Copy")}</div>
    ${pgHead("Workflows", "Temporal · <b>orders-temporal</b> · namespace orders-eu", `<button class="b primary" type="button">${ic("Play")}Start workflow</button>`)}
    <div class="pg-bar"><div class="in" style="width:420px">${ic("Search")}<span class="t">ExecutionStatus = "Running"</span></div></div>
    <div class="pg-region"><table class="tbl"><thead><tr><th>Workflow id</th><th>Type</th><th>Status</th><th>Started</th></tr></thead><tbody>${rows.map((r) => `<tr><td class="mono">${r[0]}</td><td>${r[1]}</td><td>${st(r[2])}</td><td class="mono">${r[3]}</td></tr>`).join("")}</tbody></table></div>`;
}
const temporalPane = () => `<div class="m-pane-head"><div class="tt"><span class="t">Temporal</span><span class="s">1 connection · 1 connected</span></div></div><div class="m-pane-search"><div class="in">${ic("Search")}<span class="t">Filter</span></div></div>
  <div class="m-tree" role="tree"><div class="m-row" style="padding-inline-start:4px"><span class="chev">${ic("ChevronDown")}</span><span class="markbox">${sign("temporal")}<span class="pd"></span></span><span class="lbl">orders-temporal</span></div>
  <div class="m-row" style="padding-inline-start:20px"><span class="chev">${ic("ChevronDown")}</span>${ic("Folder", "ri")}<span class="lbl">orders-eu</span></div><div class="m-row sel" style="padding-inline-start:36px"><span class="sp"></span>${ic("Flash", "ri")}<span class="lbl">Workflows</span></div><div class="m-row" style="padding-inline-start:36px"><span class="sp"></span>${ic("Clock", "ri")}<span class="lbl">Schedules</span></div>
  <div class="m-row" style="padding-inline-start:20px"><span class="chev">${ic("ChevronRight")}</span>${ic("Folder", "ri")}<span class="lbl">orders-us</span></div></div>`;
F.refused = { render() {
  const body = `<div class="fld"><label>Namespace</label><input class="txt mono" value="payments"></div>
    <div class="row"><div class="fld" style="flex:1"><label>Workflow type</label><input class="txt mono" value="RefundWorkflow"></div><div class="fld" style="flex:1"><label>Task queue</label><input class="txt mono" value="payments"></div></div>
    <div class="fld"><label>Workflow id</label><input class="txt mono" value="refund-2202"></div>
    ${mbar("bad", "ErrorCircle", "Refused: starting a workflow in payments needs temporal.write there", `Your role on orders-temporal, operator, covers the namespaces orders-* only. Nothing was started. Ask ${ADMINS} if you need payments too.`, `<button class="b sm" type="button">${ic("Copy")}Copy access request</button><button class="b sm subtle" type="button">My access</button>`, "10:44:02 · recorded in the audit log as refused")}`;
  return shell({ me: BT, locked: BT_LOCK, sel: "temporal", admin: false, tabs: [{ tool: "nats", title: "ORDERS" }, { tool: "temporal", title: "Workflows · orders-eu", sel: true }], pane: temporalPane(), content: temporalTab(), over: dlg({ title: "Start workflow on orders-temporal", body, foot: `<button class="b" type="button" data-focus1>Close</button><button class="b primary" type="button">Start</button>` }), status: `<span class="it fg">${sign("temporal")}Temporal · orders-temporal</span>` });
} };

F.page403 = { render() {
  const content = `<div class="navrow">${ic("ArrowLeft")}<span><span>agents-dev</span> <span class="sepc">›</span> <span>Threads</span> <span class="sepc">›</span> <span class="crumb">3f9c…a21</span></span><span class="link">/langgraph/agents-dev/threads/3f9c…a21</span>${ic("Copy")}</div>
    <div class="empty"><span class="ic">${ic("Shield", "", true)}</span><h3>You don't have access to LangGraph on agents-dev</h3>
      <p>Someone sent you a link to a thread on the profile <b>agents-dev</b>. None of your roles covers it: you're an operator on nats-prod, nats-staging, build-host and orders-temporal (orders-*).</p>
      <dl class="dl box"><dt>Missing</dt><dd><span class="mono">langgraph.read</span> on the profile agents-dev</dd><dt>Who can grant it</dt><dd>${ADMINS} (administrators)</dd><dt>When</dt><dd>10:44:02 · recorded in the audit log as refused</dd></dl>
      <div class="row"><button class="b" type="button">${ic("ArrowLeft")}Go back</button><button class="b primary" type="button" data-focus1>${ic("Copy")}Copy access request</button></div></div>`;
  return shell({ me: BT, locked: BT_LOCK, sel: "langgraph", admin: false, tabs: [{ tool: "nats", title: "ORDERS" }, { tool: "langgraph", title: "Thread 3f9c…a21", sel: true }], pane: null, content, status: `<span class="it fg">${sign("langgraph")}LangGraph · agents-dev</span>` });
} };

// 4. Destroy (DOC-25 3.3.6: a server challenge, 120 s, phrase = the resource name)
F.destroy = { states: [["empty", "Asked"], ["typed", "Name typed"], ["expired", "Expired"], ["reauth", "Sign in again (when on)"]], render(s) {
  if (s === "reauth") {
    const body = `<div class="row"><span class="av lg">US</span><div class="stack sm" style="gap:2px"><b>Sign in again to delete ORDERS</b><span class="cap">This server asks for a fresh sign-in before anything is deleted. Your last one was at 08:14, more than 5 minutes ago.</span></div></div>
      <p>You go to ${IDP} and come back to this tab. Then press Delete stream again and type the name once more. Your tabs stay; live views wait for Start.</p>
      <dl class="dl"><dt>Deletes</dt><dd>Stream <b>ORDERS</b> on nats-prod, 1,204,118 messages</dd></dl>`;
    return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), over: dlg({ alert: true, title: "Confirm it's you", body, foot: `<button class="b" type="button">Cancel</button><button class="b primary" type="button" data-focus1>${ic("Person")}Sign in again with ${IDP}</button>` }) });
  }
  const typed = s === "empty" ? "" : "ORDERS";
  const ok = s === "typed";
  const body = `<dl class="dl tight box"><dt>Tool</dt><dd>${sign("nats")} NATS</dd><dt>Profile</dt><dd><b>nats-prod</b> <span class="bdg neu">shared</span></dd><dt>Server</dt><dd class="mono">nats://nats-prod-1.corp.example:4222</dd><dt>Account</dt><dd><span class="mono">ORDERS_ACCT</span> as user <span class="mono">orders-svc</span></dd><dt>Stream</dt><dd><b>ORDERS</b> · subjects orders.&gt;</dd></dl>
    <div class="stack sm"><b>What happens</b><p>The stream and its <b>1,204,118 messages (2.1 GB)</b> are deleted on all 3 replicas. Its 2 consumers, <span class="mono">billing</span> and <span class="mono">shipping</span>, go with it. Publishers to orders.&gt; get “no responders” until a stream takes the subjects again. This can't be undone.</p></div>
    <div class="fld"><label for="ty">Type <span class="mono">ORDERS</span> to confirm</label><input class="txt mono" id="ty" value="${typed}" placeholder="ORDERS" autocomplete="off" spellcheck="false"${s === "empty" ? " data-focus1" : ""}>
      ${s === "expired" ? `<span class="err">${ic("ErrorCircle")}This confirmation expired after 2 minutes. Nothing was deleted. Press Ask again to get a new one.</span>` : `<span class="desc">Exactly as shown, capitals included. The server checks it too.</span>`}</div>`;
  const foot = s === "expired" ? `<button class="b" type="button">Cancel</button><button class="b primary" type="button" data-focus1>Ask again</button>` : `<button class="b" type="button">Cancel</button><button class="b dangerSolid" type="button"${ok ? "" : ' aria-disabled="true"'}>${ic("Delete")}Delete stream</button>`;
  return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), over: dlg({ alert: true, title: "Delete stream ORDERS on nats-prod?", body, note: `${ic("History")}Recorded as Uy Son · expires at 10:44:30`, foot }) });
} };

// 5. Users and roles (DOC-25 3.3)
const adminTabs = (sel) => `<div class="stabs">${[["users", "Users", "5"], ["roles", "Roles", "4"], ["groups", "Group mapping", "4"]].map(([k, l, n]) => `<span class="stab${sel === k ? " sel" : ""}">${l} <span class="n">${n}</span></span>`).join("")}</div>`;
const adminHead = (acts) => pgHead("Users and roles", `Who can use this server and what each role allows · people come from ${IDP}`, acts);
F.users = { render() {
  const U = [["US", "Uy Son", "uy.son@corp.example", '<span class="bdg info">admin</span>', "platform-admins, pinned", "Today 08:14", "3"], ["ML", "Minh Le", "minh.le@corp.example", '<span class="bdg info">admin</span>', "direct", "Today 09:30", "1"], ["BT", "Bao Tran", "bao.tran@corp.example", '<span class="bdg neu">operator · 4 limits</span>', "platform-oncall, direct", "Today 10:02", "2", true], ["QV", "Quynh Vo", "quynh.vo@corp.example", '<span class="bdg neu">viewer</span>', "eng-sre", "Nov 21", "0"], ["LP", "Lan Pham", "lan.pham@corp.example", '<span class="bdg warn">No role</span>', "eng, eng-frontend", "Today 10:31", "1"]];
  const rows = U.map((u) => `<tr class="${u[7] ? "sel" : ""}"><td><span class="who2"><span class="av sm${u[1] === "Lan Pham" ? " neu" : ""}">${u[0]}</span><span class="stack sm" style="gap:0"><span>${esc(u[1])}</span><span class="cap">${esc(u[2])}</span></span></span></td><td>${u[3]}</td><td class="cap">${esc(u[4])}</td><td>${u[5]}</td><td class="r">${u[6]}</td></tr>`).join("");
  const asg = (role, where, via, rm) => `<div class="sec" style="padding-inline:var(--by-space-inset-sm)"><span class="bdg neu">${role}</span><span class="who"><b style="color:var(--by-color-fg-default);font-weight:var(--by-font-weight-semibold)">${where}</b> · ${via}</span>${rm ? '<button class="b sm subtle" type="button">Remove</button>' : ""}</div>`;
  const detail = `<div class="row"><span class="av lg">BT</span><div class="stack sm" style="gap:2px"><b>Bao Tran</b><span class="cap">bao.tran@corp.example · signed in first on Nov 3</span></div></div>
    <div class="stack sm"><h4>Roles and where they apply</h4>
      ${asg("operator", "nats-prod, nats-staging", "from group platform-oncall")}
      ${asg("operator", "build-host", "direct, by Uy Son on Nov 12", true)}
      ${asg("operator", "orders-temporal › namespaces orders-*", "direct, by Minh Le on Nov 20", true)}
      <div><button class="b sm" type="button">${ic("Add")}Add role…</button></div>
      <span class="cap">A role from a group changes in ${IDP} or in Group mapping. Taking a role away signs the person out of every session.</span></div>
    <div class="stack sm"><h4>Sessions</h4>
      <div class="sec" style="padding-inline:var(--by-space-inset-sm)"><span class="who">Chrome on macOS · 10.0.4.30 · active now</span><button class="b sm" type="button">Sign out</button></div>
      <div class="sec" style="padding-inline:var(--by-space-inset-sm)"><span class="who">Firefox on Ubuntu · 10.0.7.9 · 09:12</span><button class="b sm" type="button">Sign out</button></div></div>
    <div class="row"><button class="b sm danger" type="button">Turn off account</button><a class="lnk cap" href="#">412 audit entries this week</a></div>`;
  const content = `${adminHead(`<button class="b" type="button">${ic("ArrowClockwise")}Refresh</button>`)}${adminTabs("users")}
    <div class="pg-bar"><div class="in" style="width:280px">${ic("Search")}<span class="t">Find a person or email</span></div><span class="fchip"><span class="k">Role</span> Any ${ic("ChevronDown")}</span><span class="fchip"><span class="k">Group</span> Any ${ic("ChevronDown")}</span><span class="fchip"><span class="k">Status</span> On ${ic("ChevronDown")}</span><span class="flex"></span><span class="cap">People appear after their first sign-in.</span></div>
    <div class="two" style="margin-top:var(--by-space-stack-md);border-top:1px solid var(--by-color-border-subtle)"><div class="l"><table class="tbl"><thead><tr><th>Person</th><th>Roles</th><th>From</th><th>Last sign-in</th><th class="r">Sessions</th></tr></thead><tbody>${rows}</tbody></table></div><div class="r">${detail}</div></div>`;
  return shell({ sel: "users", tabs: [{ tool: "nats", title: "ORDERS" }, { icon: "Person", title: "Users and roles", sel: true }], pane: null, content, noRoleCount: 1, status: `<span class="it fg">${ic("Person")}Users and roles</span><span class="it">5 people · 7 sessions</span>` });
} };

F.roles = { render() {
  const Y = (on) => chk(on, true);
  const na = '<span class="na">—</span>';
  // tool, read, write, destroy, exec, files, secrets
  const R = [["nats", "NATS", 1, 1, 0, na, na, na], ["k8s", "Kubernetes", 1, 1, 0, Y(1), na, Y(0)], ["docker", "Docker", 1, 1, 0, Y(1), Y(1), na], ["temporal", "Temporal", 1, 1, 0, na, na, na], ["langgraph", "LangGraph", 1, 1, 0, na, na, na]];
  const rows = R.map((r) => `<tr><td><span class="tool">${sign(r[0])}${r[1]}</span></td><td>${Y(r[2])}</td><td>${Y(r[3])}</td><td>${Y(r[4])}</td><td>${r[5]}</td><td>${r[6]}</td><td>${r[7]}</td></tr>`).join("");
  const G = [["app.read, messaging.read", "See the app and decode messages", 1], ["profiles.personal", "Own personal profiles", 1], ["term.write", "Type into a terminal it opened", 1], ["profiles.manage", "Shared profiles and their secrets", 0], ["profiles.hostAccess", "Profiles that reach the server's machine", 0], ["admin.users.*, admin.roles.write", "People, roles, group mappings", 0], ["admin.sessions.revoke", "End other people's sessions", 0], ["audit.read", "Read the audit log", 0]];
  const content = `${adminHead(`<button class="b primary" type="button">${ic("Copy")}Copy as a new role</button>`)}${adminTabs("roles")}
    <div class="two"><div class="rolelist"><div class="hd">Built in</div><div class="ri2">viewer<span class="n">1</span></div><div class="ri2 sel">operator<span class="n">1</span></div><div class="ri2">admin<span class="n">2</span></div><div class="hd">Made here</div><div class="ri2">release-manager<span class="n">0</span></div><div style="padding:var(--by-space-2)"><button class="b sm" type="button">${ic("Add")}New role</button></div></div>
    <div class="l" style="padding-top:var(--by-space-stack-md)"><div style="padding:0 var(--by-space-inset-lg) var(--by-space-stack-md)" class="row"><b style="font-size:var(--by-text-subtitle-2-size)">operator</b><span class="bdg neu">built in, read-only</span><span class="cap">Reads, changes and opens terminals; never deletes. Where it applies is set when it is given, on a person or a group.</span></div>
      <table class="mx"><thead><tr><th>Tool</th><th>Read<span class="pn">&lt;tool&gt;.read</span></th><th>Write<span class="pn">&lt;tool&gt;.write</span></th><th>Destroy<span class="pn">&lt;tool&gt;.destroy</span></th><th>Exec<span class="pn">&lt;tool&gt;.exec</span></th><th>Container files<span class="pn">docker.files.read</span></th><th>Reveal Secrets<span class="pn">k8s.secrets.read</span></th></tr></thead><tbody>${rows}</tbody></table>
      <div class="stack sm" style="padding:var(--by-space-stack-lg) var(--by-space-inset-lg)"><b>Everywhere</b>
        <div class="grid2">${G.map((g) => `<div class="row cap">${Y(g[2])}<span><span class="mono" style="color:var(--by-color-fg-default)">${g[0]}</span> · ${g[1]}</span></div>`).join("")}</div></div></div></div>`;
  return shell({ sel: "users", tabs: [{ icon: "Person", title: "Users and roles", sel: true }], pane: null, content, status: `<span class="it fg">${ic("Person")}Users and roles</span><span class="it">operator · 1 person, 1 group</span>` });
} };

F.groups = { render() {
  const G = [["platform-admins", '<span class="bdg info">admin</span>', "Everywhere", "1", true], ["platform-oncall", '<span class="bdg neu">operator</span>', "nats-prod, nats-staging", "1", false], ["eng-sre", '<span class="bdg neu">viewer</span>', "Everywhere", "1", false], ["release-managers", '<span class="bdg neu">release-manager</span>', "orders-temporal › orders-*", "0", false]];
  const content = `${adminHead(`<button class="b primary" type="button">${ic("Add")}Add mapping</button>`)}${adminTabs("groups")}
    <div class="pg-bar"><span class="cap">A person gets every role their ${IDP} groups map to, plus roles given to them directly. Groups are read at sign-in from the claim <span class="mono">groups</span> (set in the server's configuration). Someone whose groups map to nothing signs in with no role. A change applies to the next call; people who lose access are signed out.</span></div>
    <div class="pg-region"><table class="tbl"><thead><tr><th>${IDP} group</th><th>Role</th><th>Where</th><th class="r">People</th><th>Set in</th><th></th></tr></thead><tbody>${G.map((g) => `<tr><td class="mono">${g[0]}</td><td>${g[1]}</td><td>${g[2]}</td><td class="r">${g[3]}</td><td>${g[4] ? `<span class="row" style="gap:4px">${ic("LockClosed")}Configuration (pinned)</span>` : "Here"}</td><td class="r">${g[4] ? "" : ic("MoreHorizontal")}</td></tr>`).join("")}</tbody></table>
    <div class="stack sm" style="padding:var(--by-space-stack-xl) var(--by-space-inset-lg);max-width:760px"><span class="cap">Pinned mappings come from <span class="mono">[[auth.group_roles]]</span> in the configuration file. They can't be changed or removed here, and they keep an administrator in place if everything else is removed.</span></div></div>`;
  return shell({ sel: "users", tabs: [{ icon: "Person", title: "Users and roles", sel: true }], pane: null, content, status: `<span class="it fg">${ic("Person")}Users and roles</span><span class="it">4 group mappings, 1 pinned</span>` });
} };

// 6. Audit (DOC-25 3.5)
F.audit = { states: [["verified", "Chain verified"], ["verifying", "Verifying"], ["broken", "Chain broken"]], render(s) {
  const chain = s === "verified" ? `<span class="bdg ok">${ic("CheckmarkCircle", "", true)}Chain verified · 48,213 entries · 10:40</span>` : s === "verifying" ? `<span class="bdg info"><span class="spin" style="width:12px;height:12px;border-width:2px"></span>Verifying · 31,400 of 48,213</span>` : `<span class="bdg bad">${ic("ErrorCircle", "", true)}Chain broken at entry 41,002</span>`;
  const E = [["10:44:02", "BT", "Bao Tran", "temporal.workflows.start", "orders-temporal › payments", "Write", "Refused", ""], ["10:43:51", "US", "Uy Son", "k8s.secrets.reveal", "k8s-prod › payments › stripe-keys", "Read", "Allowed", "sens"], ["10:42:30", "US", "Uy Son", "nats.streams.delete", "nats-prod › ORDERS_OLD", "Destructive", "Allowed", ""], ["10:42:21", "US", "Uy Son", "app.confirmations.confirm", "nats-prod › ORDERS_OLD", "Write", "Allowed", ""], ["10:41:12", "BT", "Bao Tran", "nats.connect", "nats-prod", "Read", "Allowed", "sens"], ["10:40:05", "ML", "Minh Le", "admin.users.setRoles", "Bao Tran", "Write", "Allowed", ""], ["10:31:09", "LP", "Lan Pham", "auth.login", `${IDP} · no role`, "Read", "Allowed", ""], ["10:12:47", "QV", "Quynh Vo", "docker.containers.exec", "build-host › shop-db-1", "Write", "Refused", ""], ["10:02:13", "OP", "ops (break-glass)", "auth.login", "breakglass", "Read", "Allowed", ""]];
  const risk = (r, sens) => sens ? `<span class="bdg warn">${ic("Eye")}Read · sensitive</span>` : r === "Destructive" ? '<span class="bdg bad">Destructive</span>' : r === "Write" ? '<span class="bdg warn">Write</span>' : '<span class="bdg neu">Read</span>';
  const out = (o) => o === "Allowed" ? `<span class="row" style="gap:4px">${ic("CheckmarkCircle")}Allowed</span>` : o === "Refused" ? `<span class="row" style="gap:4px;color:var(--by-color-status-danger-fg)">${ic("DismissCircle")}Refused</span>` : `<span class="row" style="gap:4px;color:var(--by-color-status-warning-fg)">${ic("Warning")}Failed</span>`;
  const rows = E.map((e, i) => `<tr class="${e[7] ? "sens " : ""}${i === 1 ? "sel" : ""}"><td class="mono">${e[0]}</td><td><span class="who2"><span class="av sm${e[3] === "auth.login" && e[4] === "breakglass" ? " bad" : ""}">${e[1]}</span>${esc(e[2])}</span></td><td class="mono">${e[3]}</td><td class="trunc" style="max-width:320px">${esc(e[4])}</td><td>${risk(e[5], e[7])}</td><td>${out(e[6])}</td></tr>`).join("");
  const detail = `<div class="dcol"><div class="row"><h4 style="flex:1">Entry 48,207</h4></div>
    <dl class="dl tight"><dt>When</dt><dd>Nov 23, 2026 10:43:51.204 +07</dd><dt>Who</dt><dd>Uy Son · <span class="mono">human:oidc:5f1c…a91e</span> · roles in force: admin</dd><dt>Session</dt><dd class="mono">ls_8HQ2…  · 10.0.4.21</dd><dt>Action</dt><dd><span class="mono">k8s.secrets.reveal</span> · permission <span class="mono">k8s.secrets.read</span></dd><dt>Risk</dt><dd>Read · <span class="bdg warn">${ic("Eye")}sensitive read</span></dd><dt>Target</dt><dd class="mono">k8s-prod/ctx:prod/ns:payments</dd></dl></div>
    <div class="dcol"><div class="row"><span class="flex"></span><button class="b sm" type="button">${ic("Copy")}Copy as JSON</button></div><dl class="dl tight"><dt>Decision</dt><dd>Allowed · completed in 38 ms</dd><dt>Detail</dt><dd>profile k8s-prod · tool kubernetes · resource stripe-keys</dd><dt>Input digest</dt><dd class="hash">sha256:9f2c41d0e7…b3a7 (over the redacted input)</dd></dl>
    <div class="cap">No inputs, values or secrets are ever stored. Reading this log is itself recorded.</div>
    <dl class="dl tight"><dt>Previous hash</dt><dd class="hash">3b1e…c09f</dd><dt>This entry</dt><dd class="hash">a7d4…5e21</dd><dt>File</dt><dd class="mono">audit-000000048001.jsonl:207</dd></dl></div>`;
  const content = `${pgHead("Audit log", "Writes, destroys, sensitive reads, sign-ins and refusals · since Nov 1 · kept 400 days", `${chain}<button class="b" type="button"${s === "verifying" ? ' aria-disabled="true"' : ""}>${ic("Shield")}Verify chain</button><button class="b" type="button">${ic("ArrowUpload")}Export</button>`)}
    ${s === "broken" ? `<div style="padding:var(--by-space-stack-md) var(--by-space-inset-lg) 0">${mbar("bad", "ErrorCircle", "The chain breaks at entry 41,002 (Nov 18, 03:12): edited", "Its hash no longer matches what it holds, so someone changed this line after it was written. Entries before it check out; nothing after it can prove that what it says is complete. Keep a copy of the audit directory and tell whoever runs the server.", `<button class="b sm" type="button">Show entry 41,002</button><button class="b sm subtle" type="button">${ic("Copy")}Copy report</button>`, "audit-000000040001.jsonl, line 1,002 · checked by Uy Son at 10:46")}</div>` : ""}
    <div class="pg-bar"><span class="fchip"><span class="k">Who</span> Anyone ${ic("ChevronDown")}</span><span class="fchip"><span class="k">Tool</span> All ${ic("ChevronDown")}</span><span class="fchip"><span class="k">Action</span> Any ${ic("ChevronDown")}</span><span class="fchip"><span class="k">Risk</span> Any ${ic("ChevronDown")}</span><span class="fchip on"><span class="k">Outcome</span> Allowed, Refused ${ic("Dismiss")}</span><span class="fchip"><span class="k">Time</span> Today ${ic("ChevronDown")}</span><span class="flex"></span><span class="cap">Newest first</span></div>
    <div class="two col" style="margin-top:var(--by-space-stack-md);border-top:1px solid var(--by-color-border-subtle)"><div class="l"><table class="tbl"><thead><tr><th>Time</th><th>Who</th><th>Action</th><th>Target</th><th>Risk</th><th>Outcome</th></tr></thead><tbody>${rows}</tbody></table></div><div class="r bottom">${detail}</div></div>`;
  return shell({ sel: "audit", tabs: [{ icon: "History", title: "Audit log", sel: true }], pane: null, content, status: `<span class="it fg">${ic("History")}Audit log</span><span class="it">31 MB of 10 GiB · checkpoint 4 s ago</span>` });
} };

// 7. Secrets (DOC-25 3.4.7, 3.4.8)
F.secrets = { states: [["set", "Set"], ["replace", "Replacing"], ["unset", "Not set"], ["target", "Server changed"], ["ok", "Test: connected"], ["fail", "Test: refused"]], render(s) {
  let pw;
  if (s === "replace") pw = `<div class="stack sm"><input class="txt" type="password" placeholder="New password" data-focus1 aria-label="New password"><div class="row"><span class="cap flex">Stored encrypted on the server when you save. Nobody can read it back, you included.</span><button class="b sm subtle" type="button">Cancel</button></div></div>`;
  else if (s === "unset") pw = `<div class="sec unset"><span class="state">${ic("LockClosed")}Not set</span><span class="who">Removed by Minh Le on Nov 22, 17:40</span><button class="b sm" type="button" data-focus1>Set…</button></div>`;
  else if (s === "target") pw = `<div class="sec"><span class="state">${ic("LockClosed", "i sm", true)}Set</span><span class="who">Set by Uy Son on Nov 12, 14:02</span><button class="b sm" type="button" data-focus1>Enter again…</button></div>`;
  else pw = `<div class="sec"><span class="state">${ic("LockClosed", "i sm", true)}Set</span><span class="who">Set by Uy Son on Nov 12, 14:02</span><button class="b sm" type="button"${s === "set" ? " data-focus1" : ""}>Replace…</button><button class="b sm subtle" type="button">Remove</button></div>`;
  const servers = s === "target" ? "nats://nats-prod-4.corp.example:4222" : "nats://nats-prod-1.corp.example:4222, nats://nats-prod-2…";
  const warn = s === "target" ? mbar("warn", "Warning", "Saving removes the stored password", "You changed Servers. A stored secret is only ever sent to the server it was entered for, so the password goes unless you enter it again before saving. The TLS client key is not set, so nothing else changes.") : "";
  const test = s === "ok" ? mbar("ok", "CheckmarkCircle", "Connected to nats-prod", "NATS 2.11.4 on 3 servers, as orders-svc, with the stored password. JetStream is on (4 streams).") : s === "fail" ? mbar("bad", "ErrorCircle", "nats-prod refused orders-svc", "“Authorization Violation” from nats-prod-1:4222. The stored password may be out of date: replace it, then test again.", `<button class="b sm" type="button">Replace password…</button>`) : "";
  const body = `<div class="fld"><label>Name</label><input class="txt" value="nats-prod"></div>
    <div class="fld"><label>Servers</label><input class="txt mono" value="${servers}"></div>
    <div class="fld"><span class="lbl">Authentication</span><span class="dd" style="width:260px">Username and password ${ic("ChevronDown")}</span></div>
    <div class="fld"><label>Username</label><input class="txt" value="orders-svc"></div>
    <div class="fld"><span class="lbl">Password</span>${pw}<span class="desc">Write-only. The server keeps it encrypted and connects with it; it never comes back to a browser.</span></div>
    <div class="fld"><span class="lbl">TLS client key</span><div class="sec unset"><span class="state">${ic("Key")}Not set</span><span class="who">Optional, for mutual TLS</span><button class="b sm" type="button">Set…</button></div></div>
    ${warn}${test}`;
  const over = `<div class="scrim"></div><div class="sheet-p" role="dialog" aria-modal="true" aria-labelledby="sh"><div class="dlg-h">${sign("nats", "mk")}<h3 id="sh">Edit nats-prod <span class="bdg neu" style="vertical-align:middle">shared</span></h3><button class="b ib" type="button" aria-label="Close">${ic("Dismiss")}</button></div><div class="dlg-b">${body}</div>
    <div class="dlg-f"><button class="b" type="button"${s === "ok" || s === "fail" ? " data-focus1" : ""}>${ic("PlugConnected")}Test connection</button><span class="flex"></span><button class="b" type="button">Cancel</button><button class="b primary" type="button">Save</button></div></div>`;
  return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), over });
} };

// 8. Personal and shared profiles, and moving profiles out of the browser (DOC-25 3.4.2, 3.4.9)
F.sharing = { render() {
  const body = `<div class="fld"><label>Name</label><input class="txt" value="nats-loadtest"></div>
    <div class="fld"><label>Servers</label><input class="txt mono" value="nats://nats-lt.corp.example:4222"></div>
    <div class="stack sm"><b>Who can use it</b>
      <label class="opt">${rad(false)}<span class="t"><span>Only me (personal)</span><span class="cap">Nobody else sees it or connects with it. Administrators see its name and server, and can delete it or hand it to someone else.</span></span></label>
      <label class="opt">${rad(true)}<span class="t"><span>Everyone whose role covers it (shared)</span><span class="cap">Today that is 3 people whose roles apply everywhere; others once an administrator adds nats-loadtest to where their role applies. Administrators edit it and set its secrets; the others connect with them and never see them.</span></span></label></div>
    ${mbar("info", "LockClosed", "Personal or shared is chosen once", "The spec has no way to turn a personal profile into a shared one later; an administrator can hand a personal one to another person.")}`;
  const over = `<div class="scrim"></div><div class="sheet-p" role="dialog" aria-modal="true" aria-labelledby="sh2"><div class="dlg-h">${sign("nats", "mk")}<h3 id="sh2">New NATS connection</h3><button class="b ib" type="button" aria-label="Close">${ic("Dismiss")}</button></div><div class="dlg-b">${body}</div>
    <div class="dlg-f"><button class="b" type="button">${ic("PlugConnected")}Test connection</button><span class="flex"></span><button class="b" type="button">Cancel</button><button class="b primary" type="button" data-focus1>Create</button></div></div>`;
  return shell({ sel: "nats", tabs: natsTabs, pane: natsPane({ sections: true }), content: ordersTab(ordersActs()), over });
} };

F.migrate = { states: [["banner", "Banner"], ["backup", "Backup first"], ["choose", "Choose"], ["moving", "Moving"], ["done", "Done"]], render(s) {
  if (s === "banner") {
    const top = `<div class="gbar info" role="status">${ic("ArrowUpload", "i", true)}<span><b>9 connection profiles are still saved only in this browser,</b> with their secrets in plain text. Move them to the server: the secrets get encrypted there.</span><span class="flex"></span><button class="b sm" type="button" data-focus1>Move my profiles…</button><button class="b sm subtle" type="button">Later</button></div>`;
    return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), top });
  }
  const P = [["nats", "nats-dev", "nats://localhost:4222", "1 secret", "Personal", ""], ["nats", "nats-prod", "nats://nats-prod-1…", "1 secret", "Personal", `<span class="row" style="gap:4px;color:var(--by-color-status-warning-fg)">${ic("Warning")}<span class="in val" style="width:140px;height:var(--by-size-control-sm)"><span class="t mono">nats-prod-mine</span></span></span>`], ["nats", "nats-staging", "nats://nats-stg…", "none", "Shared", ""], ["docker", "build-host", "ssh ops@build-host", "2 secrets", "Personal", ""], ["temporal", "orders-temporal", "temporal.corp…:7233", "1 secret", "Personal", ""], ["langgraph", "agents-dev", "https://agents-dev…", "1 secret", "Personal", ""], ["langgraph", "agents-local", "http://localhost:2024", "none", "Personal", ""], ["k8s", "k3s-lab", "kubeconfig", "1 secret", "Personal", ""], ["docker", "old-ci", "ssh ci@10.0.9.4", "1 secret", "—", ""]];
  const steps = (cur) => `<div class="steps">${["Backup", "Choose", "Move"].map((l, i) => `<span class="st${i < cur ? " done" : i === cur ? " cur" : ""}"><span class="n">${i < cur ? ic("Checkmark") : i + 1}</span>${l}</span>`).join("")}</div>`;
  let body, foot, footStart;
  if (s === "backup") {
    body = `${steps(0)}<p>Before anything moves, save a backup of these 9 profiles with their secrets. If the move goes wrong, you can import it again.</p>
      ${mbar("warn", "Warning", "The backup file holds your secrets in plain text", "Keep it somewhere only you can read, and delete it once your profiles work from the server.")}`;
    footStart = `<button class="b subtle" type="button">Skip the backup</button><span class="flex"></span>`; foot = `<button class="b" type="button">Cancel</button><button class="b primary" type="button" data-focus1>${ic("ArrowDownload")}Save backup file…</button>`;
  } else if (s === "choose") {
    body = `${steps(1)}<p class="muted">Each becomes your personal profile. As an administrator you may share some instead. Secrets travel once over TLS and are encrypted on arrival.</p>
      <table class="tbl" style="margin-inline:calc(-1 * var(--by-space-inset-xl))"><thead><tr><th style="padding-inline-start:var(--by-space-inset-xl)">${chk("mixed")}</th><th>Profile</th><th>Connects to</th><th>Secrets</th><th>Move as</th><th>Name on the server</th></tr></thead><tbody>${P.map((p, i) => `<tr><td style="padding-inline-start:var(--by-space-inset-xl)">${chk(i !== 8)}</td><td><span class="who2">${sign(p[0])}${esc(p[1])}</span></td><td class="cap mono">${esc(p[2])}</td><td class="cap">${p[3]}</td><td>${p[4] === "—" ? '<span class="na">not moved</span>' : `<span class="dd sm">${p[4]} ${ic("ChevronDown")}</span>`}</td><td>${p[5]}</td></tr>`).join("")}</tbody></table><span class="cap row" style="gap:4px;color:var(--by-color-status-warning-fg)">${ic("Warning")}A shared profile is already called nats-prod, so yours moves as nats-prod-mine. Change the name if you like.</span>`;
    foot = `<button class="b" type="button">Back</button><button class="b primary" type="button" data-focus1>${ic("ArrowUpload")}Move 8 profiles</button>`;
  } else if (s === "moving") {
    body = `${steps(2)}<div class="stack"><div class="row"><span class="spin"></span><b>Moving 5 of 8: orders-temporal</b></div><div class="bar"><i style="width:62%"></i></div><span class="cap">Each profile's secrets leave this browser only after the server confirms they're set. If this stops, the rest stay here untouched; start again to go on where it stopped.</span></div>`;
    foot = `<button class="b" type="button" data-focus1>Stop</button>`;
  } else {
    body = `${mbar("ok", "CheckmarkCircle", "8 profiles moved; 1 left in this browser", "They're on the server with their secrets encrypted, and no longer in this browser. Your copy of nats-prod is now nats-prod-mine.")}
      <dl class="dl"><dt>Left here</dt><dd>old-ci, which you didn't select. Move it later from Settings › Profiles.</dd><dt>Backup</dt><dd>mightyconsole-profiles-2026-11-23.json, with secrets in plain text. Delete it once everything works.</dd><dt>Recorded</dt><dd>8 profile imports in the audit log.</dd></dl>`;
    foot = `<button class="b primary" type="button" data-focus1>Done</button>`;
  }
  return shell({ sel: "nats", tabs: natsTabs, pane: natsPane(), content: ordersTab(ordersActs()), over: dlg({ wide: true, title: "Move my profiles to the server", body, foot, footStart }) });
} };

// ---- Rendering, theme and density ---------------------------------------------------------------
let theme = "viewer", density = "comfortable", variants = "one";
const viewerTheme = () => { const r = document.documentElement.getAttribute("data-theme"); if (r === "dark" || r === "light") return r; return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; };
const STATE = {};
function place(mc) {
  const sc = mc.getBoundingClientRect().width / mc.offsetWidth || 1;
  const r = mc.getBoundingClientRect();
  for (const el of mc.querySelectorAll("[data-pop]")) {
    const a = mc.querySelector(el.dataset.at); if (!a) continue;
    const b = a.getBoundingClientRect();
    const L = (b.left - r.left) / sc, T = (b.top - r.top) / sc, W = b.width / sc, H = b.height / sc;
    const side = el.dataset.side;
    let x, y;
    if (side === "right") { x = L + W + 8; y = T; }
    else if (side === "below-end") { x = L + W - el.offsetWidth; y = T + H + 6; }
    else { x = L; y = T + H + 6; }
    el.style.left = `${Math.max(8, Math.min(x, mc.offsetWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${y}px`;
  }
}
function variantList() {
  if (variants === "one") return [[theme === "viewer" ? viewerTheme() : theme, density, ""]];
  return [["light", "comfortable", "Light · Comfortable"], ["dark", "comfortable", "Dark · Comfortable"], ["light", "compact", "Light · Compact"], ["dark", "compact", "Dark · Compact"]];
}
function renderFig(key) {
  const fig = document.querySelector(`[data-fig="${key}"]`); if (!fig) return;
  const spec = F[key]; const st = STATE[key] || (spec.states ? spec.states[0][0] : "");
  const box = fig.querySelector("[data-frames]");
  const vs = variantList();
  box.className = vs.length > 1 ? "grid4" : "";
  box.innerHTML = vs.map(([t, d, cap]) => `<div>${cap ? `<p class="cap">${cap}</p>` : ""}<div class="frame-wrap"><div class="frame-scale" data-t="${t}" data-d="${d}">${spec.render(st)}</div></div></div>`).join("");
  for (const host of box.querySelectorAll(".frame-scale")) {
    const mc = host.querySelector("[data-mc]");
    mc.setAttribute("data-theme", host.dataset.t); mc.setAttribute("data-density", host.dataset.d);
    for (const el of mc.querySelectorAll("a, button, input, textarea, [tabindex]")) el.setAttribute("tabindex", "-1");
  }
  fit(box);
  for (const host of box.querySelectorAll(".frame-scale")) place(host.querySelector("[data-mc]"));
}
function fit(scope) {
  for (const host of (scope || document).querySelectorAll(".frame-scale")) { const w = host.parentElement.clientWidth; const sc = w / 1440; host.style.transform = `scale(${sc})`; host.parentElement.style.height = `${900 * sc}px`; }
}
const renderAll = () => { for (const k of Object.keys(F)) renderFig(k); };

// State buttons per figure
for (const fig of document.querySelectorAll("[data-fig]")) {
  const key = fig.dataset.fig; const spec = F[key];
  const slot = fig.querySelector("[data-states]");
  if (spec && spec.states && slot) {
    slot.innerHTML = `<span id="st-${key}">State</span><div class="seg wrap" role="group" aria-labelledby="st-${key}">${spec.states.map(([v, l], i) => `<button type="button" data-v="${v}" aria-pressed="${i === 0}">${esc(l)}</button>`).join("")}</div>`;
    slot.addEventListener("click", (e) => { const b = e.target.closest("button[data-v]"); if (!b) return; STATE[key] = b.dataset.v; for (const x of slot.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b)); renderFig(key); });
  }
}
for (const seg of document.querySelectorAll("[data-ctl]")) seg.addEventListener("click", (e) => {
  const b = e.target.closest("button[data-v]"); if (!b) return;
  for (const x of seg.querySelectorAll("button")) x.setAttribute("aria-pressed", String(x === b));
  if (seg.dataset.ctl === "theme") theme = b.dataset.v; else if (seg.dataset.ctl === "density") density = b.dataset.v; else variants = b.dataset.v;
  renderAll();
});
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => theme === "viewer" && renderAll());
new MutationObserver(() => theme === "viewer" && renderAll()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
let rt; addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { fit(); for (const mc of document.querySelectorAll("[data-mc]")) place(mc); }, 80); });
renderAll();
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { for (const mc of document.querySelectorAll("[data-mc]")) place(mc); });
})();
