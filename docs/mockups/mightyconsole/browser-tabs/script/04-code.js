(() => {
"use strict";
const svg = (name, opts = {}) => {
  const set = MARKS[name] ? MARKS[name] : ICONS[name];
  if (!set) return "";
  const box = MARKS[name] ? 24 : 20;
  const paths = (opts.filled && set.filled) ? set.filled : set.regular;
  return `<svg viewBox="0 0 ${box} ${box}" class="${opts.cls || "i sm"}" aria-hidden="true" focusable="false">${paths.map((d) => `<path d="${d}"/>`).join("")}</svg>`;
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// TSK-194 browser-style tabs mockup. The data below is the tab-groups mockup's (TSK-111), with two more workflows.
// ---- The tools, their profiles and trees (example data) -----------------------------------------
const TOOLS = {
  nats: { label: "NATS", mark: "NatsMark", cat: "Messaging" },
  docker: { label: "Docker", icon: "BoxMultiple", cat: "Infrastructure" },
  temporal: { label: "Temporal", mark: "TemporalMark", cat: "Workflows and agents" },
  langgraph: { label: "LangGraph", mark: "LangGraphMark", cat: "Workflows and agents" },
};
const NAV = [["Messaging", ["nats"]], ["Infrastructure", ["docker"]], ["Workflows and agents", ["temporal", "langgraph"]]];
const toolSign = (t, cls) => svg(TOOLS[t].mark || TOOLS[t].icon, { cls: cls || "mk sm" });
const n = (id, label, icon, extra = {}) => ({ id, label, icon, ...extra });
const PROFILES = {
  nats: [
    { id: "nats-dev", name: "nats-dev", status: "connected", tree: [
      n("server", "Server", "Server", { open: "nats.server" }),
      n("subjects", "Subjects", "NumberSymbol", { meta: "2", children: [n("subjects/new", "Subscribe to…", "Flash", { open: "nats.subscribe" }), n("subjects/orders.>", "orders.>", "NumberSymbol", { open: "nats.subscribe" }), n("subjects/payments.*", "payments.*", "NumberSymbol", { open: "nats.subscribe" })] }),
      n("streams", "Streams", "Database", { meta: "4", children: [
        n("streams/ORDERS", "ORDERS", "Database", { open: "nats.stream", meta: "1.2M", children: [n("streams/ORDERS/billing", "billing", "Flash", { open: "nats.consumer" }), n("streams/ORDERS/shipping", "shipping", "Flash", { open: "nats.consumer" })] }),
        n("streams/PAYMENTS", "PAYMENTS", "Database", { open: "nats.stream", meta: "88k" }),
        n("streams/AUDIT", "AUDIT", "Database", { open: "nats.stream", meta: "2.4M" }),
        n("streams/EVENTS", "EVENTS", "Database", { open: "nats.stream", meta: "310k" })] }),
      n("kv", "Key-Value", "Key", { meta: "2", children: [n("kv/config", "config", "Key", { open: "nats.kv" }), n("kv/sessions", "sessions", "Key", { open: "nats.kv" })] }),
      n("obj", "Object Store", "Folder", { meta: "1", children: [n("obj/artifacts", "artifacts", "Folder", { open: "nats.object" })] }),
      n("services", "Services", "PlugConnected", { open: "nats.services" }),
      n("schemas", "Schemas", "Code", { open: "nats.schemas" }),
      n("publish", "Publish", "ArrowUp", { open: "nats.publish" })] },
    { id: "nats-prod", name: "nats-prod", status: "connected", tree: [
      n("server", "Server", "Server", { open: "nats.server" }),
      n("streams", "Streams", "Database", { meta: "2", children: [n("streams/ORDERS", "ORDERS", "Database", { open: "nats.stream", meta: "48M" }), n("streams/AUDIT", "AUDIT", "Database", { open: "nats.stream", meta: "91M" })] }),
      n("publish", "Publish", "ArrowUp", { open: "nats.publish" })] },
  ],
  temporal: [
    { id: "orders-temporal", name: "orders-temporal", status: "connected", tree: [
      n("ns/orders", "orders", "Folder", { children: [
        n("ns/orders/workflows", "Workflows", "Flash", { open: "temporal.workflows", children: [n("ns/orders/workflows/q/failed", "Failed today", "Search", { open: "temporal.workflows" }), n("ns/orders/workflows/order-48213", "order-48213", "Flash", { open: "temporal.workflow", hidden: true }), n("ns/orders/workflows/order-48190", "order-48190", "Flash", { open: "temporal.workflow", hidden: true }), n("ns/orders/workflows/order-48212", "order-48212", "Flash", { open: "temporal.workflow", hidden: true }), n("ns/orders/workflows/refund-2201", "refund-2201", "Flash", { open: "temporal.workflow", hidden: true })] }),
        n("ns/orders/activities", "Activities", "Flash", { open: "temporal.activities" }),
        n("ns/orders/schedules", "Schedules", "CalendarClock", { open: "temporal.schedules", meta: "6" }),
        n("ns/orders/queues", "Task queues", "List", { open: "temporal.queues" }),
        n("ns/orders/workers", "Workers", "Server", { open: "temporal.workers", meta: "3" })] }),
      n("namespaces", "Namespaces", "List", { open: "temporal.namespaces", meta: "4" })] },
  ],
  docker: [
    { id: "build-host", name: "build-host", status: "connected", tree: [
      n("containers", "Containers", "BoxMultiple", { open: "docker.containers", meta: "7", children: [n("project/shop", "shop", "Stack", { open: "docker.project", children: [n("c/shop-api-1", "shop-api-1", "Cube", { open: "docker.container" }), n("c/shop-db-1", "shop-db-1", "Cube", { open: "docker.container" }), n("c/shop-web-1", "shop-web-1", "Cube", { open: "docker.container" })] }), n("c/registry", "registry", "Cube", { open: "docker.container" })] }),
      n("images", "Images", "Image", { open: "docker.images", meta: "23" }),
      n("volumes", "Volumes", "HardDrive", { open: "docker.volumes", meta: "9" }),
      n("networks", "Networks", "Globe", { open: "docker.networks", meta: "4" }),
      n("host", "Host", "Server", { open: "docker.host" })] },
  ],
  langgraph: [
    { id: "agents-dev", name: "agents-dev", status: "connected", tree: [
      n("assistants", "Assistants", "Braces", { open: "langgraph.assistants" }),
      n("threads", "Threads", "History", { open: "langgraph.threads" }),
      n("store", "Store", "DatabaseMultiple", { open: "langgraph.store" })] },
  ],
};
// Lookups: a node by its full id (profile/node) and its ancestors.
const NODE = {};
for (const [tool, profiles] of Object.entries(PROFILES)) for (const p of profiles) {
  const walk = (nodes, parents) => { for (const x of nodes) { const full = `${p.id}/${x.id}`; NODE[full] = { ...x, tool, profile: p.id, full, parents }; if (x.children) walk(x.children, [...parents, full]); } };
  walk(p.tree, []);
}
// What a tab shows, by kind: the stateful control (state to lose) and a few example rows.
const KIND = {
  "nats.subscribe": { verb: "Subscribe", keep: ["Start", "live", "Play"], cols: ["Received", "Subject", "Size", "Payload"], rows: () => [["10:42:07.118", "orders.created", "412 B", '{"orderId":"o-48213","total":129.9}'], ["10:42:07.096", "orders.paid", "388 B", '{"orderId":"o-48212","method":"card"}'], ["10:42:06.954", "orders.created", "409 B", '{"orderId":"o-48212","total":42.5}'], ["10:42:06.801", "orders.shipped", "355 B", '{"orderId":"o-48190","carrier":"ups"}']] },
  "nats.stream": { verb: "Stream", keep: ["Live tail", "live", "Play"], cols: ["Seq", "Subject", "Time", "Size"], rows: () => [["1,204,118", "orders.created", "10:42:07", "412 B"], ["1,204,117", "orders.paid", "10:42:07", "388 B"], ["1,204,116", "orders.created", "10:42:06", "409 B"], ["1,204,115", "orders.shipped", "10:42:06", "355 B"], ["1,204,114", "orders.created", "10:42:05", "418 B"]] },
  "nats.consumer": { verb: "Consumer", keep: ["Pin filter", "filter", "Pin"], cols: ["Fact", "Value"], rows: () => [["Ack policy", "explicit"], ["Pending", "1,284"], ["Ack pending", "12"], ["Redelivered", "3"], ["Last delivered", "1,202,834 · 10:41:58"]] },
  "nats.kv": { verb: "Key-Value", keep: ["Watch", "live", "Eye"], cols: ["Key", "Revision", "Updated", "Value"], rows: () => [["feature.checkout_v2", "18", "09:12:40", "true"], ["limits.orders_per_min", "7", "yesterday", "1200"], ["region.default", "3", "Nov 19", '"eu-west-1"']] },
  "nats.server": { verb: "Server", cols: ["Fact", "Value"], rows: () => [["Version", "2.11.4"], ["Connections", "38"], ["JetStream", "on · 4 streams"]] },
  "nats.publish": { verb: "Publish", keep: ["Edit draft", "draft", "Edit"], cols: ["Field", "Value"], rows: () => [["Subject", "orders.created"], ["Codec", "JSON"]] },
  "nats.services": { verb: "Services", cols: ["Name", "Version", "Instances"], rows: () => [["echo", "1.0.0", "2"]] },
  "nats.schemas": { verb: "Schemas", cols: ["Schema", "Kind"], rows: () => [["orders.v1", "JSON Schema"]] },
  "nats.object": { verb: "Object Store", cols: ["Name", "Size", "Modified"], rows: () => [["build-1182.tar.gz", "48 MB", "09:01"]] },
  "temporal.workflows": { verb: "Workflows", cols: ["Workflow id", "Type", "Status", "Started"], rows: () => [["order-48213", "OrderWorkflow", "Running", "10:41:02"], ["order-48212", "OrderWorkflow", "Completed", "10:40:47"], ["order-48190", "OrderWorkflow", "Failed", "10:36:10"], ["refund-2201", "RefundWorkflow", "Running", "10:22:31"]] },
  "temporal.workflow": { verb: "Workflow", keep: ["Follow", "live", "Play"], cols: ["Event", "Type", "Time"], rows: () => [["14", "ActivityTaskScheduled · ChargeCard", "10:41:09"], ["13", "WorkflowTaskCompleted", "10:41:09"], ["12", "TimerFired", "10:41:08"], ["11", "WorkflowTaskStarted", "10:41:08"]] },
  "temporal.schedules": { verb: "Schedules", cols: ["Schedule", "Spec", "Next run"], rows: () => [["nightly-reconcile", "0 2 * * *", "02:00"], ["hourly-report", "every 1h", "11:00"]] },
  "temporal.activities": { verb: "Activities", cols: ["Activity", "Status"], rows: () => [["ChargeCard", "Running"]] },
  "temporal.queues": { verb: "Task queues", cols: ["Queue", "Pollers"], rows: () => [["orders", "3"]] },
  "temporal.workers": { verb: "Workers", cols: ["Identity", "Queue"], rows: () => [["worker-1@build", "orders"]] },
  "temporal.namespaces": { verb: "Namespaces", cols: ["Namespace", "Retention"], rows: () => [["orders", "7 days"], ["payments", "30 days"]] },
  "docker.container": { verb: "Container", keep: ["Follow logs", "live", "Play"], cols: ["Time", "Stream", "Line"], rows: () => [["10:42:07.211", "stdout", "POST /orders 201 18ms"], ["10:42:07.009", "stdout", "GET /health 200 1ms"], ["10:42:06.884", "stderr", "warn: slow query 412ms (orders_by_user)"]] },
  "docker.containers": { verb: "Containers", cols: ["Name", "Image", "State"], rows: () => [["shop-api-1", "shop/api:1.8.2", "running"], ["shop-db-1", "postgres:17", "running"], ["registry", "registry:2", "running"]] },
  "docker.project": { verb: "Compose project", keep: ["Follow logs", "live", "Play"], cols: ["Service", "State"], rows: () => [["api", "running"], ["db", "running"], ["web", "running"]] },
  "docker.images": { verb: "Images", cols: ["Repository", "Tag", "Size"], rows: () => [["shop/api", "1.8.2", "212 MB"], ["postgres", "17", "438 MB"], ["registry", "2", "26 MB"]] },
  "docker.volumes": { verb: "Volumes", cols: ["Name", "Used by"], rows: () => [["shop_db", "shop-db-1"]] },
  "docker.networks": { verb: "Networks", cols: ["Name", "Driver"], rows: () => [["shop_default", "bridge"]] },
  "docker.host": { verb: "Host", cols: ["Fact", "Value"], rows: () => [["Engine", "28.4.0"], ["Containers", "7 running"]] },
  "langgraph.threads": { verb: "Threads", cols: ["Thread", "Status", "Updated"], rows: () => [["3f9c…a21", "idle", "10:39"], ["8b02…f7e", "interrupted", "10:12"], ["c41d…09b", "busy", "10:42"]] },
  "langgraph.assistants": { verb: "Assistants", cols: ["Assistant", "Graph"], rows: () => [["support-bot", "support"]] },
  "langgraph.store": { verb: "Store", cols: ["Namespace", "Keys"], rows: () => [["memories/user-42", "12"]] },
};
const titleOf = (node) => {
  const k = node.open;
  if (k === "nats.subscribe") return node.label === "Subscribe to…" ? "Subscribe" : `Subscribe ${node.label}`;
  if (k === "nats.consumer") return `${node.parents.length ? NODE[node.parents[node.parents.length - 1]].label : ""} › ${node.label}`;
  if (k === "temporal.workflows" && node.label !== "Workflows") return `${node.label} · orders`;
  if (k === "temporal.workflows") return "Workflows · orders";
  return node.label;
};


// ---- Places inside pages: the rows whose first cell is a link -------------------------------------
const ROW_LINKS = {
  "temporal.workflows": ["orders-temporal/ns/orders/workflows/order-48213", "orders-temporal/ns/orders/workflows/order-48212", "orders-temporal/ns/orders/workflows/order-48190", "orders-temporal/ns/orders/workflows/refund-2201"],
  "docker.containers": ["build-host/c/shop-api-1", "build-host/c/shop-db-1", "build-host/c/registry"],
};
const ORIGIN = "https://mightyconsole.corp.example";
const hrefOf = (full) => { if (!full) return "/"; const x = NODE[full]; return `/${x.tool}/${x.profile}/${x.id}`; };
const KEYS = { newTab: "Alt+Shift+N", close: "Alt+Shift+W", mod: "Ctrl" };

// ---- State: a window's tabs, each with its own Back and Forward history ---------------------------
let uid = 0;
const entry = (full) => (full ? { node: full, title: titleOf(NODE[full]) } : { node: null, title: "New tab" });
const mkTab = (full, o = {}) => ({ id: `t${++uid}`, hist: (o.hist || [full]).map(entry), hi: (o.hist || [full]).length - 1, keep: o.keep || null, pinned: !!o.pinned });
const cur = (t) => t.hist[t.hi];
const nodeOf = (t) => cur(t).node;
const toolOf = (t) => (nodeOf(t) ? NODE[nodeOf(t)].tool : null);
const profOf = (t) => (nodeOf(t) ? NODE[nodeOf(t)].profile : null);
const holdsState = (t) => !!t.keep;
const byNode = (s, full) => s.tabs.find((t) => nodeOf(t) === full);
const W = "orders-temporal/ns/orders/workflows";
const BASE = () => [
  mkTab("nats-dev/subjects/orders.>", { keep: "live", pinned: true }),
  mkTab("nats-dev/streams/ORDERS"),
  mkTab("nats-dev/streams/AUDIT"),
  mkTab("nats-prod/streams/AUDIT"),
  mkTab(W),
  mkTab(`${W}/order-48213`, { keep: "live" }),
  mkTab("build-host/c/shop-api-1", { keep: "live" }),
  mkTab("agents-dev/threads"),
  mkTab("nats-dev/kv/config"),
];
const UNHELD = () => ({ id: "w-55d0", saved: "2 days ago", tabs: [mkTab("nats-prod/streams/ORDERS"), mkTab("orders-temporal/ns/orders/schedules"), mkTab("build-host/images"), mkTab("agents-dev/assistants")] });

function blank(tabs) {
  return { tabs, active: null, navTool: null, selected: null, expanded: new Set(), menu: null, toast: null, closed: [], hoverRow: null, pins: [], palette: false, reveal: null, unheld: [UNHELD()] };
}
function preset(name) {
  const s = blank(BASE());
  let focus = byNode(s, "nats-dev/streams/ORDERS");
  if (name === "strip" || name === "light" || name === "dark") s.pins = [["pinned", 1], ["mark", 2], ["same", 3], ["add", 4]];
  if (name === "tree") {
    focus = byNode(s, W);
    focus.hist = [entry(W), entry(`${W}/q/failed`)]; focus.hi = 1;
    s.pins = [["tree-sel", 1], ["back", 2]];
    s.toast = "<b>A step, not a new tab.</b> The focused tab showed orders-temporal's Workflows and held no state, so the click on Failed today moved it there. Back returns.";
  }
  if (name === "link") { focus = byNode(s, W); s.hoverRow = 2; }
  if (name === "dup") {
    s.tabs = s.tabs.filter((t) => !nodeOf(t).endsWith("/AUDIT"));
    const orig = byNode(s, W);
    orig.hist = [entry(W), entry(`${W}/q/failed`)]; orig.hi = 1;
    const copy = { ...orig, id: `t${++uid}`, hist: [entry(W), entry(`${W}/q/failed`), entry(`${W}/order-48190`)], hi: 2, keep: null, pinned: false };
    s.tabs.splice(s.tabs.indexOf(orig) + 1, 0, copy);
    focus = copy; s.pins = [["tab:" + orig.id, 1], ["tab:" + copy.id, 2], ["back", 3]];
  }
  if (name === "newtab") {
    const nt = { id: `t${++uid}`, hist: [entry(null)], hi: 0, keep: null, pinned: false };
    s.tabs.splice(s.tabs.indexOf(focus) + 1, 0, nt);
    s.closed = [mkTab("orders-temporal/ns/orders/schedules"), mkTab("build-host/images")].map((t, i) => ({ tab: t, at: 3 + i }));
    focus = nt;
  }
  if (name === "win2") { s.tabs = [mkTab(`${W}/order-48190`), mkTab("build-host/images")]; focus = s.tabs[0]; s.unheld = []; }
  if (name === "win1") { s.tabs = [s.tabs[0], s.tabs[1], s.tabs[4], s.tabs[5], s.tabs[6]]; }
  activate(s, focus.id, { initial: true });
  if (name === "link") s.menu = { type: "place", full: `${W}/order-48213`, from: "link" };
  if (name === "node") { s.navTool = "nats"; s.expanded.add("nats-dev/streams"); s.menu = { type: "place", full: "nats-dev/streams/PAYMENTS", from: "node" }; }
  if (name === "tabmenu") s.menu = { type: "tab", id: focus.id };
  if (name === "palette") s.palette = true;
  return s;
}

function reveal(s, tab) {
  const full = nodeOf(tab);
  if (!full) return; // the New tab page has no tool: the tree stays where it is
  const node = NODE[full];
  const shown = node.hidden ? node.parents[node.parents.length - 1] : full;
  s.navTool = node.tool; s.selected = shown;
  s.expanded.add(`p:${node.profile}`);
  for (const p of node.parents) s.expanded.add(p);
  s.reveal = shown;
}
function activate(s, id, opts = {}) {
  const tab = s.tabs.find((t) => t.id === id);
  if (!tab) return;
  s.active = id; reveal(s, tab);
  if (opts.initial) s.reveal = null;
}
const activeTab = (s) => s.tabs.find((t) => t.id === s.active);
// A new tab goes right of the tab it came from, after the pinned ones (Open question 68 (q)).
function insertRight(s, tab, of) {
  const from = s.tabs.findIndex((t) => t.id === (of || s.active));
  const firstFree = s.tabs.filter((t) => t.pinned).length;
  s.tabs.splice(Math.max(from + 1, firstFree), 0, tab);
}
function step(t, full) { t.hist = [...t.hist.slice(0, t.hi + 1), entry(full)]; t.hi = t.hist.length - 1; t.keep = null; }
// how: "tree" (a click or Enter in the tree, the palette's Go to, the New tab page), "link" (a link
// inside the page or a breadcrumb segment), "new" (background), "newfg", "browser".
function openPlace(s, full, how, say) {
  const node = NODE[full]; const act = activeTab(s);
  if (how === "browser") { say(`<b>Open in new browser tab.</b> ${ORIGIN}${hrefOf(full)} opens in a new browser window or tab, which starts with that one tab (68 (k)). This window's tabs stay as they are.`); return; }
  if (how === "new" || how === "newfg") {
    const t = mkTab(full); insertRight(s, t);
    if (how === "newfg") activate(s, t.id); else say(`Opened <b>${esc(cur(t).title)}</b> in a new tab, right of this one. Ctrl+Shift+click opens it in front.`);
    return;
  }
  if (how === "link") { if (act) { step(act, full); activate(s, act.id); } return; }
  const there = byNode(s, full);
  if (there) {
    // Switching away from a New tab page closes it, as a browser's does (68 (z)).
    if (act && act !== there && !nodeOf(act)) { s.tabs = s.tabs.filter((t) => t !== act); }
    activate(s, there.id); if (there !== act) say(`<b>Switched to the tab</b> that already shows ${esc(cur(there).title)}${act && !nodeOf(act) ? "; the empty New tab closed" : ""}. Ctrl+click opens a second one.`); return;
  }
  if (act && (!nodeOf(act) || (toolOf(act) === node.tool && profOf(act) === node.profile && !holdsState(act)))) { step(act, full); activate(s, act.id); return; }
  const t = mkTab(full); insertRight(s, t); activate(s, t.id);
  if (act && holdsState(act)) say(`<b>New tab.</b> ${esc(cur(act).title)} ${act.keep === "live" ? "has a live stream" : "holds " + (act.keep === "filter" ? "an applied filter" : "a draft")}, so the click did not replace it (68 (e)).`);
  else if (act) say(`<b>New tab.</b> The focused tab shows another ${toolOf(act) === node.tool ? "connection" : "tool"}, so the click opened a tab right of it (68 (e)).`);
}
function closeTabs(s, ids, say) {
  const losing = s.tabs.filter((t) => ids.includes(t.id) && holdsState(t));
  if (losing.length && say) say(`${losing.map((t) => esc(cur(t).title)).join(", ")} ${losing.length > 1 ? "hold" : "holds"} state: the app asks once before closing (§3.2). Closed here for the demo.`);
  const act = activeTab(s); let next = null;
  if (act && ids.includes(act.id)) {
    const i = s.tabs.indexOf(act);
    next = s.tabs.slice(i + 1).find((t) => !ids.includes(t.id)) || [...s.tabs.slice(0, i)].reverse().find((t) => !ids.includes(t.id)) || null;
  }
  s.tabs.forEach((t, i) => { if (ids.includes(t.id)) s.closed.unshift({ tab: t, at: i }); });
  s.closed = s.closed.slice(0, 10);
  s.tabs = s.tabs.filter((t) => !ids.includes(t.id));
  if (next) activate(s, next.id); else if (!activeTab(s)) s.active = s.tabs[0]?.id ?? null;
}
function reopen(s, k = 0) {
  const c = s.closed.splice(k, 1)[0]; if (!c) return;
  c.tab.keep = null; s.tabs.splice(Math.min(c.at, s.tabs.length), 0, c.tab); activate(s, c.tab.id);
}
function duplicate(s, id, say) {
  const t = s.tabs.find((x) => x.id === id); if (!t) return;
  const copy = { ...t, id: `t${++uid}`, hist: t.hist.map((e) => ({ ...e })), keep: null, pinned: false };
  insertRight(s, copy, t.id); activate(s, copy.id);
  say(`<b>Duplicated.</b> The copy has the tab's place and its Back history${t.keep === "live" ? "; its stream starts stopped (68 (g))" : ""}. Navigate on from here; the original stays where it was.`);
}
function togglePin(s, id) {
  const t = s.tabs.find((x) => x.id === id); if (!t) return;
  s.tabs.splice(s.tabs.indexOf(t), 1); t.pinned = !t.pinned;
  const n = s.tabs.filter((x) => x.pinned).length;
  s.tabs.splice(n, 0, t);
}
function newTab(s) {
  const t = { id: `t${++uid}`, hist: [entry(null)], hi: 0, keep: null, pinned: false };
  s.tabs.push(t); activate(s, t.id);
}
const sameTitle = (s, t) => s.tabs.some((o) => o !== t && cur(o).title === cur(t).title && profOf(o) !== profOf(t));

// ---- Rendering -------------------------------------------------------------------------------------
const frames = new Map();
const rowOpen = (full, label) => `<button class="rowopen" type="button" tabindex="-1" data-newtab="${full}" aria-label="Open ${esc(label)} in new tab" title="Open in new tab (${KEYS.mod}+click)">${svg("Open")}</button>`;
function tabHtml(s, t) {
  const sel = t.id === s.active; const e = cur(t); const isNew = !e.node;
  const pf = !t.pinned && sameTitle(s, t) ? `<span class="pf"> · ${esc(profOf(t))}</span>` : "";
  const live = t.keep === "live" ? `<span class="dot" role="img" aria-label="${sel ? "live" : "live, paused in the background"}"></span>` : "";
  const sign = isNew ? svg("TabDesktop") : toolSign(toolOf(t));
  const name = `${e.title}${pf ? " · " + profOf(t) : ""}${t.pinned ? ", pinned" : ""}${t.keep === "live" ? ", live" : ""}`;
  return `<div class="m-tab${sel ? " sel" : ""}${t.pinned ? " pin" : ""}${isNew ? " newt" : ""}" role="tab" tabindex="-1" draggable="true" data-tab="${t.id}" aria-selected="${sel}" aria-label="${esc(name)}" title="${esc(e.title)}${e.node ? " · " + esc(TOOLS[toolOf(t)].label) + " · " + esc(profOf(t)) : ""}">${sign}${t.pinned ? "" : `<span class="tt">${esc(e.title)}${pf}</span>`}${live}${t.pinned ? "" : `<span class="x" role="button" aria-label="Close ${esc(e.title)}" data-close="${t.id}">${svg("Dismiss")}</span>`}</div>`;
}
function treeHtml(s, navTool) {
  const rows = [];
  const walk = (nodes, profile, depth) => { for (const x of nodes) {
    if (x.hidden) continue;
    const full = `${profile}/${x.id}`; const kids = (x.children || []).filter((c) => !c.hidden);
    const open = s.expanded.has(full); const sel = s.selected === full;
    const menuOn = s.menu?.type === "place" && s.menu.full === full && s.menu.from === "node";
    rows.push(`<div class="m-row${sel ? " sel" : ""}${menuOn ? " hov" : ""}${s.reveal === full ? " revealed" : ""}" role="treeitem" tabindex="${sel ? 0 : -1}" aria-level="${depth + 1}" ${kids.length ? `aria-expanded="${open}"` : ""} aria-selected="${sel}" data-node="${full}" style="padding-inline-start:${8 + depth * 16}px">${kids.length ? `<span class="chev" data-chev="${full}">${svg(open ? "ChevronDown" : "ChevronRight")}</span>` : '<span class="sp"></span>'}<span class="ri">${svg(x.icon)}</span><span class="lbl">${esc(x.label)}</span>${x.meta ? `<span class="meta">${esc(x.meta)}</span>` : '<span class="meta"></span>'}${x.open ? rowOpen(full, x.label) : ""}</div>`);
    if (kids.length && open) walk(kids, profile, depth + 1);
  } };
  for (const p of PROFILES[navTool] || []) {
    const pid = `p:${p.id}`; const open = s.expanded.has(pid);
    rows.push(`<div class="m-row group${s.selected === pid ? " sel" : ""}" role="treeitem" tabindex="-1" aria-level="1" aria-expanded="${open}" data-node="${pid}" style="padding-inline-start:4px"><span class="chev" data-chev="${pid}">${svg(open ? "ChevronDown" : "ChevronRight")}</span><span class="markbox">${toolSign(navTool)}<span class="pd"></span></span><span class="lbl">${esc(p.name)}</span></div>`);
    if (open) walk(p.tree, p.id, 1);
  }
  return rows.join("");
}
function pageHtml(s, act) {
  if (!nodeOf(act)) return newTabHtml(s);
  const k = KIND[cur(act).node && NODE[nodeOf(act)].open] || { verb: "", cols: [], rows: () => [] };
  const node = NODE[nodeOf(act)];
  const segs = [{ label: node.profile, icon: true }, ...node.parents.map((p) => ({ label: NODE[p].label, full: NODE[p].open ? p : null })), { label: node.label, last: true }];
  const crumbs = segs.map((c) => c.last ? `<span class="crumb" aria-current="page">${esc(c.label)}</span>` : c.full ? `<a class="crumb-link" href="${hrefOf(c.full)}" data-link="${c.full}">${esc(c.label)}</a>` : `<span>${c.icon ? svg("Server") : ""}${esc(c.label)}</span>`).join(' <span class="sepc">›</span> ');
  const links = ROW_LINKS[node.open];
  const keepBtn = k.keep ? `<button class="b${act.keep === k.keep[1] ? " primary" : ""}" type="button" data-keepact="${k.keep[1]}">${svg(act.keep === k.keep[1] ? "Stop" : k.keep[2])}${act.keep === k.keep[1] ? (k.keep[1] === "live" ? "Stop" : k.keep[1] === "filter" ? "Clear filter" : "Discard draft") : k.keep[0]}</button>` : "";
  const filterNote = node.id.endsWith("q/failed") ? `<div class="pg-bar"><span class="in val"><span class="t mono">ExecutionStatus = "Failed" AND StartTime &gt; "today"</span></span><span class="bdg info">Applied filter</span></div>` : "";
  const rows = k.rows().map((r, i) => {
    const full = links && links[i];
    const cells = r.map((c, j) => `<td class="${j === 0 ? "" : "mono"}">${j === 0 && full ? `<a class="lnk" href="${hrefOf(full)}" data-link="${full}">${esc(c)}</a>` : esc(c)}</td>`).join("");
    return `<tr class="${s.hoverRow === i ? "hov" : ""}">${cells}${links ? `<td class="r">${full ? rowOpen(full, r[0]) : ""}</td>` : ""}</tr>`;
  }).join("");
  return `<div class="navrow" role="toolbar" aria-label="Location"><button class="nb" type="button" data-back aria-label="Back (Alt+Left)" ${act.hi > 0 ? "" : "disabled"}>${svg("ArrowLeft")}</button><button class="nb" type="button" data-fwd aria-label="Forward (Alt+Right)" ${act.hi < act.hist.length - 1 ? "" : "disabled"}>${svg("ArrowRight")}</button><span class="crumbs">${crumbs}</span><span class="link">${hrefOf(nodeOf(act))}</span>${svg("Copy")}</div>
    <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${esc(cur(act).title)}${act.keep === "live" ? ' <span class="bdg ok">Live</span>' : ""}</h2><p class="pg-sub">${esc(TOOLS[node.tool].label)} · <b>${esc(node.profile)}</b> · ${esc(k.verb)}${act.hist.length > 1 ? ` · step ${act.hi + 1} of ${act.hist.length} in this tab` : ""}</p></div><div class="pg-actions">${keepBtn}<button class="b" type="button">${svg("ArrowClockwise")}Refresh</button></div></div>
    ${filterNote}
    <div class="pg-region"><div class="tbl-wrap"><table class="tbl"><thead><tr>${k.cols.map((c) => `<th>${esc(c)}</th>`).join("")}${links ? '<th class="r"><span class="sr">Open in new tab</span></th>' : ""}</tr></thead><tbody>${rows}</tbody></table></div></div>`;
}
function newTabHtml(s) {
  const seen = new Set(); const recent = [];
  for (const t of s.tabs) for (const e of [...t.hist].reverse()) if (e.node && !seen.has(e.node) && recent.length < 6) { seen.add(e.node); recent.push(e); }
  const place = (e) => { const x = NODE[e.node]; return `<button class="ntp-item" type="button" data-ntp-open="${e.node}">${toolSign(x.tool)}<span class="tt">${esc(e.title)}</span><span class="muted">${esc(TOOLS[x.tool].label)} · ${esc(x.profile)}</span>${byNode(s, e.node) ? '<span class="k">Switch to tab</span>' : ""}</button>`; };
  const conns = Object.keys(TOOLS).map((tool) => `<div class="ntp-tool">${toolSign(tool)}<span class="tt">${TOOLS[tool].label}</span>${PROFILES[tool].map((p) => `<button class="ntp-chip" type="button" data-ntp-conn="${p.id}" data-tool="${tool}"><span class="dot"></span>${esc(p.name)}</button>`).join("")}</div>`).join("");
  const closed = s.closed.length ? s.closed.slice(0, 5).map((c, i) => `<button class="ntp-item" type="button" data-reopen="${i}">${toolSign(toolOf(c.tab))}<span class="tt">${esc(cur(c.tab).title)}</span><span class="muted">${esc(profOf(c.tab))}</span><span class="k">${i === 0 ? "Reopen" : ""}</span></button>`).join("") : `<p class="muted">Nothing closed in this window yet.</p>`;
  const sets = s.unheld.length ? s.unheld.map((u, i) => `<div class="ntp-set"><div class="ntp-set-marks">${[...new Set(u.tabs.map(toolOf))].map((t) => toolSign(t)).join("")}</div><div class="tt"><span><b>${u.tabs.length} tabs</b> · saved ${esc(u.saved)}</span><span class="muted">${u.tabs.map((t) => esc(cur(t).title)).join(", ")}</span></div><button class="b sm" type="button" data-restore="${i}">${svg("WindowMultiple")}Restore here</button><button class="b sm subtle" type="button" data-forget="${i}">Forget</button></div>`).join("") : `<p class="muted">Every saved window is open.</p>`;
  return `<div class="ntp"><div class="ntp-inner">
    <h2 class="pg-title">New tab</h2>
    <div class="in ntp-search">${svg("Search")}<span class="t">Go to a place, a connection or a command</span><span class="kbd">${KEYS.mod}+K</span></div>
    <div class="ntp-grid">
      <section aria-labelledby="ntp-r"><h3 id="ntp-r">Recent places</h3>${recent.map((e) => place(e)).join("")}</section>
      <section aria-labelledby="ntp-c"><h3 id="ntp-c">Connections</h3>${conns}</section>
      <section aria-labelledby="ntp-x"><h3 id="ntp-x">Recently closed in this window</h3>${closed}</section>
      <section aria-labelledby="ntp-w"><h3 id="ntp-w">Windows closed earlier</h3>${sets}<p class="hint">Tab sets no open window holds, newest first; dropped after 30 days unused.</p></section>
    </div></div></div>`;
}
function paletteHtml(s) {
  const there = byNode(s, "nats-dev/streams/ORDERS");
  const item = (icon, label, sub, right, attrs, sel) => `<div class="pal-item${sel ? " sel" : ""}" role="option" aria-selected="${!!sel}" ${attrs}>${icon}<span class="tt">${label}</span><span class="muted">${sub}</span>${right}</div>`;
  return `<div class="scrim" data-palclose></div><div class="palette" role="dialog" aria-label="Command palette">
    <div class="in val">${svg("Search")}<span class="t">ORD</span></div>
    <div class="pal-list" role="listbox">
      <div class="pal-h">Go to</div>
      ${item(toolSign("nats"), "<b>ORD</b>ERS", "Stream · nats-dev", there ? `<span class="bdg neu">Switch to tab</span>` : "", `data-pal="nats-dev/streams/ORDERS"`, true)}
      ${item(toolSign("nats"), "<b>ORD</b>ERS", "Stream · nats-prod", "", `data-pal="nats-prod/streams/ORDERS"`)}
      ${item(toolSign("nats"), "<b>ord</b>ers.&gt;", "Subject · nats-dev", `<span class="bdg neu">Switch to tab</span>`, `data-pal="nats-dev/subjects/orders.>"`)}
      ${item(toolSign("temporal"), "<b>ord</b>ers", "Namespace · orders-temporal", "", `data-pal="${W}"`)}
      <div class="pal-h">Tabs</div>
      ${item(svg("TabAdd"), "New tab", "", `<span class="kbd">${KEYS.newTab}</span>`, `data-palact="new"`)}
      ${item(svg("TabDesktopCopy"), "Duplicate tab", "", "", `data-palact="dup"`)}
      ${item(svg("ArrowCounterclockwise"), "Reopen closed tab", "", "", `data-palact="reopen"`)}
    </div>
    <div class="pal-foot"><span><span class="kbd">Enter</span> open or switch</span><span><span class="kbd">${KEYS.mod}+Enter</span> new tab</span><span><span class="kbd">Shift+Enter</span> new browser tab</span></div></div>`;
}
function frameHtml(s) {
  const act = activeTab(s);
  const strip = s.tabs.map((t) => tabHtml(s, t)).join("");
  const navTool = s.navTool || (act && toolOf(act)) || "nats";
  const nav = NAV.map(([cat, tools]) => `<div class="m-nav-head">${esc(cat)}</div>` + tools.map((t) => `<div class="m-nav-item${t === navTool ? " sel" : ""}" data-nav="${t}" role="button" tabindex="0"><span class="markbox">${toolSign(t, "mk")}<span class="pd"></span></span><span>${TOOLS[t].label}</span><span class="meta">${(PROFILES[t] || []).length}</span></div>`).join("")).join("");
  const ps = PROFILES[navTool] || [];
  const live = s.tabs.filter((t) => t.keep === "live").length;
  return `<div class="mc" data-mc>
    <header class="m-title" aria-label="Title area"><button class="b ib" type="button" aria-label="Toggle sidebar">${svg("PanelLeft")}</button><span class="m-app">${svg("Server", { cls: "i", filled: true })}Mightyconsole</span>
      <div class="m-tabs" role="tablist" aria-label="Tabs" data-strip>${strip}</div>
      <button class="ovf" type="button" data-ovf hidden aria-haspopup="menu" aria-label="More tabs">${svg("ChevronDown")}<span data-ovf-n></span></button>
      <button class="b ib addtab" type="button" data-add aria-label="New tab (${KEYS.newTab})" title="New tab (${KEYS.newTab})">${svg("Add")}</button><span class="flex"></span>
      <button class="b m-search" type="button" data-palopen>${svg("Search")}<span class="t">Search commands</span><span class="kbd">${KEYS.mod}+K</span></button><button class="b ib" type="button" aria-label="Settings">${svg("Settings")}</button><button class="b ib" type="button" aria-label="Keyboard shortcuts">${svg("QuestionCircle")}</button></header>
    <div class="m-body">
      <nav class="m-drawer" aria-label="Tools"><div class="scroll">${nav}</div></nav>
      <aside class="m-pane layer" aria-label="${TOOLS[navTool].label} connections">
        <div class="m-pane-head"><div class="tt"><span class="t">${TOOLS[navTool].label}</span><span class="s">${ps.length} connection${ps.length === 1 ? "" : "s"} · ${ps.length} connected</span></div><button class="b ib" type="button" aria-label="Add connection">${svg("Add")}</button></div>
        <div class="m-pane-search"><div class="in">${svg("Search")}<span class="t">Filter</span></div></div>
        <div class="m-tree" role="tree" aria-label="${TOOLS[navTool].label} connections" data-tree>${treeHtml(s, navTool)}</div>
      </aside>
      <main class="m-content layer" aria-label="${act ? esc(cur(act).title) : "Start"}">${act ? pageHtml(s, act) : ""}</main>
    </div>
    <footer class="m-status"><span class="it fg">${act && nodeOf(act) ? toolSign(toolOf(act)) + esc(TOOLS[toolOf(act)].label) + " · " + esc(profOf(act)) : "New tab"}</span><span class="it">${s.tabs.length} tabs${s.tabs.some((t) => t.pinned) ? ` · ${s.tabs.filter((t) => t.pinned).length} pinned` : ""}</span><span class="it">${live} live</span><span class="flex"></span><span class="it">mightyconsole.corp.example</span></footer>
    ${s.palette ? paletteHtml(s) : ""}
    ${s.toast ? `<div class="toast" role="status">${s.toast}</div>` : ""}
  </div>`;
}
function menuHtml(s, mc) {
  const m = s.menu; if (!m) return "";
  const mi = (key, icon, label, k = "", dis = false) => `<button class="mi" role="menuitem" type="button" data-m="${key}" aria-disabled="${dis}">${icon ? svg(icon) : '<span class="sp"></span>'}${label}${k ? `<span class="k">${k}</span>` : ""}</button>`;
  if (m.type === "tab") {
    const t = s.tabs.find((x) => x.id === m.id); if (!t) return "";
    const i = s.tabs.indexOf(t); const isNew = !nodeOf(t);
    const right = s.tabs.slice(i + 1).filter((x) => !x.pinned); const others = s.tabs.filter((x) => x !== t && !x.pinned);
    const conn = isNew ? [] : s.tabs.filter((x) => profOf(x) === profOf(t) && toolOf(x) === toolOf(t) && !x.pinned);
    return `<div class="menu" role="menu" aria-label="${esc(cur(t).title)}" data-menu>
      ${mi("dup", "TabDesktopCopy", "Duplicate", "", isNew)}
      ${mi("pin", t.pinned ? "PinOff" : "Pin", t.pinned ? "Unpin" : "Pin")}
      ${mi("reload", "ArrowClockwise", "Reload")}
      ${mi("link", "Link", "Copy link", "", isNew)}
      ${mi("browser", "WindowNew", "Open in new browser tab", "", isNew)}
      <div class="ms"></div>
      ${mi("close", "Dismiss", "Close", KEYS.close)}
      ${mi("others", "", "Close others", "", others.length === 0)}
      ${mi("right", "", "Close tabs to the right", "", right.length === 0)}
      ${mi("conn", "", isNew ? "Close tabs of this connection" : `Close tabs of ${esc(profOf(t))} (${conn.length})`, "", conn.length === 0)}
      <div class="ms"></div>
      ${mi("reopen", "ArrowCounterclockwise", "Reopen closed tab", "", s.closed.length === 0)}</div>`;
  }
  if (m.type === "place") {
    const x = NODE[m.full];
    return `<div class="menu" role="menu" aria-label="${esc(x.label)}" data-menu>
      ${mi("open", "", "Open", m.from === "node" ? "Click" : "Click")}
      ${mi("newtab", "Open", "Open in new tab", `${KEYS.mod}+click`)}
      ${mi("pbrowser", "WindowNew", "Open in new browser tab", "Shift+click")}
      ${mi("plink", "Link", "Copy link")}
      ${m.from === "node" ? `<div class="ms"></div>${mi("prefresh", "ArrowClockwise", "Refresh", "Alt+Shift+R")}${mi("pcopy", "Copy", "Copy name")}` : ""}</div>`;
  }
  if (m.type === "overflow") {
    const hidden = [...mc.querySelectorAll(".m-tab[hidden]")].map((el) => s.tabs.find((t) => t.id === el.dataset.tab)).filter(Boolean);
    return `<div class="menu" role="menu" data-menu><div class="mh">${hidden.length} more tabs</div>${hidden.map((t) => `<button class="mi" role="menuitem" type="button" data-m="goto" data-id="${t.id}">${nodeOf(t) ? toolSign(toolOf(t)) : svg("TabDesktop")}${esc(cur(t).title)}${sameTitle(s, t) ? `<span class="k">${esc(profOf(t))}</span>` : ""}</button>`).join("")}
      <div class="ms"></div><div class="mh">Recently closed</div>${s.closed.length ? s.closed.slice(0, 5).map((c, i) => `<button class="mi" role="menuitem" type="button" data-m="reopenk" data-k="${i}">${toolSign(toolOf(c.tab))}${esc(cur(c.tab).title)}</button>`).join("") : '<div class="mh muted">None yet</div>'}</div>`;
  }
  return "";
}
function place(mc, el, anchor) {
  const r = mc.getBoundingClientRect(), a = anchor.getBoundingClientRect(); const sc = r.width / mc.offsetWidth;
  el.style.left = `${Math.max(8, Math.min((a.left - r.left) / sc, mc.offsetWidth - el.offsetWidth - 8))}px`;
  let top = (a.bottom - r.top) / sc + 4;
  if (top + el.offsetHeight > mc.offsetHeight - 8) top = (a.top - r.top) / sc - el.offsetHeight - 4;
  el.style.top = `${top}px`;
}
function pinTarget(mc, s, where) {
  if (where === "pinned") return mc.querySelector(".m-tab.pin");
  if (where === "mark") return mc.querySelector(".m-tab.sel svg");
  if (where === "same") return mc.querySelector(".m-tab .pf")?.closest(".m-tab");
  if (where === "add") return mc.querySelector("[data-add]");
  if (where === "tree-sel") return mc.querySelector(".m-row.sel");
  if (where === "back") return mc.querySelector("[data-back]");
  if (where.startsWith("tab:")) return mc.querySelector(`[data-tab="${where.slice(4)}"]`);
  return null;
}
function render(key) {
  const f = frames.get(key); if (!f) return; const s = f.state; const host = f.host;
  if (s.closedWindow) { host.innerHTML = `<div class="mc closedwin" data-mc><p>${s.closedWindow}</p></div>`; host.querySelector("[data-mc]").setAttribute("data-theme", f.theme()); f.onRender?.(); return; }
  const focusedKey = host.contains(document.activeElement) ? (document.activeElement.dataset.tab || null) : null;
  host.innerHTML = frameHtml(s);
  const mc = host.querySelector("[data-mc]");
  mc.setAttribute("data-theme", f.theme()); mc.setAttribute("data-density", f.density());
  // Overflow: tabs shrink to their floor first; then the unpinned ones that do not fit go into More tabs, from the end, never the selected one.
  const strip = mc.querySelector("[data-strip]"); const ovf = mc.querySelector("[data-ovf]");
  const room = () => strip.scrollWidth <= strip.clientWidth + 1;
  if (!room()) {
    ovf.hidden = false; let k = 0;
    for (const el of [...strip.querySelectorAll(".m-tab:not(.sel):not(.pin)")].reverse()) { if (room()) break; el.hidden = true; k++; mc.querySelector("[data-ovf-n]").textContent = `${k}`; }
  } else if (s.closed.length) { ovf.hidden = false; mc.querySelector("[data-ovf-n]").textContent = ""; }
  const stops = [...strip.querySelectorAll('[role="tab"]:not([hidden])')];
  (stops.find((e) => e.getAttribute("aria-selected") === "true") || stops[0])?.setAttribute("tabindex", "0");
  if (focusedKey) strip.querySelector(`[data-tab="${focusedKey}"]`)?.focus({ preventScroll: true });
  const menu = menuHtml(s, mc);
  if (menu) {
    mc.insertAdjacentHTML("beforeend", menu);
    const m = mc.querySelector("[data-menu]");
    const anchor = s.menu.type === "tab" ? strip.querySelector(`[data-tab="${s.menu.id}"]`) : s.menu.type === "place" ? (s.menu.from === "node" ? mc.querySelector(`[data-node="${s.menu.full}"] .lbl`) : mc.querySelector(`[data-link="${s.menu.full}"]`)) : ovf;
    if (anchor) place(mc, m, anchor);
    if (s.menu.focus) m.querySelector('.mi:not([aria-disabled="true"])')?.focus();
  }
  for (const [where, num] of s.pins) {
    const target = pinTarget(mc, s, where); if (!target) continue;
    const r = mc.getBoundingClientRect(), a = target.getBoundingClientRect(), sc = r.width / mc.offsetWidth;
    const x = where.startsWith("tab:") ? a.left - r.left + 4 : a.right - r.left - 10;
    mc.insertAdjacentHTML("beforeend", `<span class="note-pin" style="left:${x / sc}px;top:${(a.top - r.top) / sc - 12}px">${num}</span>`);
  }
  const tree = mc.querySelector("[data-tree]"); const sel = tree.querySelector(".m-row.sel");
  if (sel && s.reveal) { const top = sel.offsetTop - tree.offsetTop; if (top < tree.scrollTop || top + sel.offsetHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = top - tree.clientHeight / 3; }
  s.reveal = null;
  f.onRender?.();
}

// ---- Events ------------------------------------------------------------------------------------------
const mod = (e) => e.ctrlKey || e.metaKey;
// The one decision every place uses (batch 2's openIntent): the event says how to open.
const intent = (e, plain) => (e.shiftKey && !mod(e) ? "browser" : mod(e) && e.shiftKey ? "newfg" : mod(e) || e.button === 1 ? "new" : plain);
function bind(key) {
  const f = frames.get(key); const host = f.host; const s = () => f.state;
  const re = () => render(key);
  const say = (text) => { s().toast = text; clearTimeout(f.tt); f.tt = setTimeout(() => { s().toast = null; re(); }, 5200); };
  host.addEventListener("click", (e) => {
    const st = s(); if (st.closedWindow) return;
    const t = e.target.closest("[data-close],[data-tab],[data-ovf],[data-add],[data-m],[data-newtab],[data-link],[data-node],[data-nav],[data-keepact],[data-back],[data-fwd],[data-ntp-open],[data-ntp-conn],[data-reopen],[data-restore],[data-forget],[data-palopen],[data-palclose],[data-pal],[data-palact]");
    if (e.target.closest("a[href]")) e.preventDefault();
    if (st.menu && !e.target.closest("[data-menu]") && !(t && t.matches("[data-ovf]"))) { st.menu = null; if (!t) return re(); }
    if (!t) return;
    if (t.dataset.close) { closeTabs(st, [t.dataset.close], say); return re(); }
    if (t.dataset.tab) { activate(st, t.dataset.tab); return re(); }
    if (t.matches("[data-ovf]")) { st.menu = st.menu?.type === "overflow" ? null : { type: "overflow", focus: e.detail === 0 }; return re(); }
    if (t.matches("[data-add]")) { newTab(st); return re(); }
    if (t.matches("[data-palopen]")) { st.palette = true; return re(); }
    if (t.matches("[data-palclose]")) { st.palette = false; return re(); }
    if (t.dataset.pal) { st.palette = false; openPlace(st, t.dataset.pal, intent(e, "tree"), say); return re(); }
    if (t.dataset.palact) { st.palette = false; const a = t.dataset.palact; if (a === "new") newTab(st); if (a === "dup") duplicate(st, st.active, say); if (a === "reopen") reopen(st); return re(); }
    if (t.dataset.m) {
      const m = t.dataset.m; if (t.getAttribute("aria-disabled") === "true") return;
      const menu = st.menu; st.menu = null;
      if (menu.type === "tab") { const tab = st.tabs.find((x) => x.id === menu.id); const i = st.tabs.indexOf(tab);
        if (m === "dup") duplicate(st, tab.id, say);
        if (m === "pin") togglePin(st, tab.id);
        if (m === "reload") { if (tab.keep === "live") tab.keep = null; say(`<b>Reloaded.</b> ${esc(cur(tab).title)} remounted at its place${tab.keep ? "" : "; a stream it ran is stopped until you press Start"}.`); }
        if (m === "link") say(`Copied ${ORIGIN}${hrefOf(nodeOf(tab))}`);
        if (m === "browser") openPlace(st, nodeOf(tab), "browser", say);
        if (m === "close") closeTabs(st, [tab.id], say);
        if (m === "others") closeTabs(st, st.tabs.filter((x) => x !== tab && !x.pinned).map((x) => x.id), say);
        if (m === "right") closeTabs(st, st.tabs.slice(i + 1).filter((x) => !x.pinned).map((x) => x.id), say);
        if (m === "conn") closeTabs(st, st.tabs.filter((x) => profOf(x) === profOf(tab) && toolOf(x) === toolOf(tab) && !x.pinned).map((x) => x.id), say);
        if (m === "reopen") reopen(st); }
      if (menu.type === "place") { const full = menu.full;
        if (m === "open") openPlace(st, full, menu.from === "node" ? "tree" : "link", say);
        if (m === "newtab") openPlace(st, full, "new", say);
        if (m === "pbrowser") openPlace(st, full, "browser", say);
        if (m === "plink") say(`Copied ${ORIGIN}${hrefOf(full)}`);
        if (m === "prefresh") say(`Refreshed ${esc(NODE[full].label)}.`);
        if (m === "pcopy") say(`Copied ${esc(NODE[full].label)}`); }
      if (m === "goto") activate(st, t.dataset.id);
      if (m === "reopenk") reopen(st, Number(t.dataset.k));
      return re();
    }
    if (t.dataset.newtab) { e.stopPropagation(); openPlace(st, t.dataset.newtab, e.shiftKey ? "newfg" : "new", say); return re(); }
    if (t.dataset.link) { openPlace(st, t.dataset.link, intent(e, "link"), say); return re(); }
    if (t.matches("[data-back]")) { const a = activeTab(st); if (a.hi > 0) { a.hi--; activate(st, a.id); } return re(); }
    if (t.matches("[data-fwd]")) { const a = activeTab(st); if (a.hi < a.hist.length - 1) { a.hi++; activate(st, a.id); } return re(); }
    if (t.dataset.keepact) { const tab = activeTab(st); const k = t.dataset.keepact; tab.keep = tab.keep === k ? null : k;
      if (tab.keep) say(`<b>This tab now holds state.</b> A click in the tree opens a new tab instead of moving this one (68 (e)).`); return re(); }
    if (t.dataset.ntpOpen) { openPlace(st, t.dataset.ntpOpen, intent(e, "tree"), say); return re(); }
    if (t.dataset.ntpConn) { st.navTool = t.dataset.tool; st.expanded.add(`p:${t.dataset.ntpConn}`); st.selected = `p:${t.dataset.ntpConn}`; return re(); }
    if (t.dataset.reopen) { reopen(st, Number(t.dataset.reopen)); return re(); }
    if (t.dataset.restore) { const u = st.unheld.splice(Number(t.dataset.restore), 1)[0]; const at = activeTab(st); const i = st.tabs.indexOf(at); st.tabs.splice(i, 1, ...u.tabs); activate(st, u.tabs[0].id); say(`<b>Restored ${u.tabs.length} tabs</b> from window ${u.id} into this window; that set is now this window's.`); f.onChange?.(); return re(); }
    if (t.dataset.forget) { st.unheld.splice(Number(t.dataset.forget), 1); f.onChange?.(); return re(); }
    if (t.dataset.nav) { st.navTool = t.dataset.nav; return re(); }
    if (t.dataset.node) {
      const full = t.dataset.node;
      if (e.target.closest("[data-chev]") || full.startsWith("p:") || !NODE[full]?.open) { st.selected = full; st.expanded.has(full) ? st.expanded.delete(full) : st.expanded.add(full); return re(); }
      st.selected = full; openPlace(st, full, intent(e, "tree"), say); st.reveal = null; return re();
    }
  });
  host.addEventListener("mousedown", (e) => { if (e.button === 1) e.preventDefault(); });
  host.addEventListener("auxclick", (e) => {
    if (e.button !== 1) return; const st = s();
    const tab = e.target.closest("[data-tab]"); if (tab) { closeTabs(st, [tab.dataset.tab], say); return re(); }
    const p = e.target.closest("[data-link],[data-node]"); const full = p && (p.dataset.link || p.dataset.node);
    if (full && NODE[full]?.open) { e.preventDefault(); openPlace(st, full, "new", say); re(); }
  });
  host.addEventListener("contextmenu", (e) => {
    const st = s(); const tab = e.target.closest("[data-tab]"); const link = e.target.closest("[data-link]"); const node = e.target.closest("[data-node]");
    if (tab) { e.preventDefault(); st.menu = { type: "tab", id: tab.dataset.tab, focus: e.button !== 2 }; return re(); }
    if (link) { e.preventDefault(); st.menu = { type: "place", full: link.dataset.link, from: "link", focus: e.button !== 2 }; return re(); }
    if (node && NODE[node.dataset.node]?.open) { e.preventDefault(); st.menu = { type: "place", full: node.dataset.node, from: "node", focus: e.button !== 2 }; return re(); }
  });
  host.addEventListener("keydown", (e) => {
    const st = s(); const mc = host.querySelector("[data-mc]"); if (!mc || st.closedWindow) return; const strip = mc.querySelector("[data-strip]");
    if (e.key === "Escape" && (st.menu || st.palette)) { st.menu = null; st.palette = false; re(); return; }
    const inMenu = e.target.closest("[data-menu]");
    if (inMenu && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); const items = [...inMenu.querySelectorAll('.mi:not([aria-disabled="true"])')]; const i = items.indexOf(document.activeElement); items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); return; }
    if (e.altKey && e.shiftKey && e.code === "KeyN") { e.preventDefault(); newTab(st); re(); return; }
    if (e.altKey && e.shiftKey && e.code === "KeyW") { e.preventDefault(); closeTabs(st, [st.active], say); re(); return; }
    if (e.altKey && e.shiftKey && (e.code === "BracketRight" || e.code === "BracketLeft")) { e.preventDefault(); const i = st.tabs.findIndex((t) => t.id === st.active); const next = st.tabs[(i + (e.code === "BracketRight" ? 1 : -1) + st.tabs.length) % st.tabs.length]; if (next) { activate(st, next.id); re(); } return; }
    const stop = e.target.closest('[role="tab"]');
    if (stop) {
      const stops = [...strip.querySelectorAll('[role="tab"]:not([hidden])')]; const i = stops.indexOf(stop);
      if (e.altKey && e.shiftKey && (e.key === "ArrowRight" || e.key === "ArrowLeft")) { e.preventDefault(); const t = st.tabs.find((x) => x.id === stop.dataset.tab); const j = st.tabs.indexOf(t); const k = j + (e.key === "ArrowRight" ? 1 : -1); const other = st.tabs[k]; if (other && other.pinned === t.pinned) { st.tabs.splice(j, 1); st.tabs.splice(k, 0, t); re(); host.querySelector(`[data-tab="${t.id}"]`)?.focus(); } return; }
      if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "Home" || e.key === "End") { e.preventDefault(); const j = e.key === "Home" ? 0 : e.key === "End" ? stops.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + stops.length) % stops.length; stops.forEach((x) => x.setAttribute("tabindex", "-1")); stops[j].setAttribute("tabindex", "0"); stops[j].focus(); return; }
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); stop.click(); return; }
      if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") { e.preventDefault(); st.menu = { type: "tab", id: stop.dataset.tab, focus: true }; re(); }
      return;
    }
    const row = e.target.closest("[data-node]");
    if (row && NODE[row.dataset.node]?.open) {
      if (e.key === "Enter") { e.preventDefault(); openPlace(st, row.dataset.node, mod(e) ? (e.shiftKey ? "newfg" : "new") : e.shiftKey ? "browser" : "tree", say); re(); }
      if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") { e.preventDefault(); st.menu = { type: "place", full: row.dataset.node, from: "node", focus: true }; re(); }
    }
  });
  host.addEventListener("dragstart", (e) => { const el = e.target.closest("[data-tab]"); if (!el) return; f.drag = el.dataset.tab; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", "x"); });
  host.addEventListener("dragover", (e) => {
    const st = s(); if (!f.drag) return; host.querySelectorAll(".drop-before").forEach((x) => x.classList.remove("drop-before"));
    const over = e.target.closest("[data-tab]"); const from = st.tabs.find((t) => t.id === f.drag); const to = over && st.tabs.find((t) => t.id === over.dataset.tab);
    if (to && to !== from && to.pinned === from.pinned) { e.preventDefault(); over.classList.add("drop-before"); }
  });
  host.addEventListener("drop", (e) => {
    const st = s(); if (!f.drag) return; e.preventDefault();
    const over = e.target.closest("[data-tab]"); const from = st.tabs.find((t) => t.id === f.drag); const to = over && st.tabs.find((t) => t.id === over.dataset.tab);
    if (to && to !== from && to.pinned === from.pinned) { st.tabs.splice(st.tabs.indexOf(from), 1); st.tabs.splice(st.tabs.indexOf(to), 0, from); }
    f.drag = null; re();
  });
  host.addEventListener("dragend", () => { f.drag = null; host.querySelectorAll(".drop-before").forEach((x) => x.classList.remove("drop-before")); });
}

// ---- Two browser windows: each keeps its own set (Open question 68 (h) to (k), (u), (v)) ------------
const SETS = [UNHELD()];
const SCEN = {
  start: { right: "w-91c2", say: "Two browser windows on the same app. Each holds its own window id (sessionStorage, guarded by a Web Lock) and writes only its own tab set.", sets: [["w-7f3a", "window 1", "just now"], ["w-91c2", "window 2", "just now"], ["w-55d0", null, "2 days ago"]] },
  reload: { right: "w-91c2", say: "<b>Reload of window 2.</b> sessionStorage survives a reload, the old page's lock is gone with it, so the window keeps id w-91c2 and its own two tabs.", sets: [["w-7f3a", "window 1", "just now"], ["w-91c2", "window 2", "just now"], ["w-55d0", null, "2 days ago"]] },
  dup: { right: "w-c4e8", say: "<b>The browser's own Duplicate tab on window 1.</b> The copy arrives with window 1's sessionStorage, so it claims w-7f3a, but window 1 holds that lock. It takes a fresh id, w-c4e8, and a copy of window 1's tabs: what a browser duplicate means.", sets: [["w-7f3a", "window 1", "just now"], ["w-c4e8", "window 3", "just now"], ["w-91c2", "window 2 (not drawn)", "just now"], ["w-55d0", null, "2 days ago"]] },
  root: { right: "w-55d0", say: "<b>A new window at the app's address (/).</b> No id in sessionStorage and no place in the URL, so it takes the most recently saved set that no open window holds: w-55d0, four tabs from two days ago.", sets: [["w-7f3a", "window 1", "just now"], ["w-55d0", "window 3", "just now"], ["w-91c2", "window 2 (not drawn)", "just now"]] },
  link: { right: "w-0b17", say: "<b>A link pasted in a new window</b> (or Shift+click, or Open in new browser tab). The URL names a place, so the window starts with that one tab, not with another window's set (68 (k), (u)). w-55d0 stays on the New tab page under Windows closed earlier.", sets: [["w-7f3a", "window 1", "just now"], ["w-0b17", "window 3", "just now"], ["w-91c2", "window 2 (not drawn)", "just now"], ["w-55d0", null, "2 days ago"]] },
  close: { right: null, say: "<b>Window 2 closed.</b> Its set stays in IndexedDB, held by no window. Window 1's New tab page now lists it under Windows closed earlier, with Restore; a new window at / would take it. Unused sets are dropped after 30 days.", sets: [["w-7f3a", "window 1", "just now"], ["w-91c2", null, "just now"], ["w-55d0", null, "2 days ago"]] },
};
let scen = "start";
function setScenario(name) {
  scen = name; const sc = SCEN[name];
  const w1 = frames.get("win1"); const w2 = frames.get("win2"); if (!w1 || !w2) return;
  SETS.length = 0;
  if (name === "close") SETS.push({ id: "w-91c2", saved: "just now", tabs: preset("win2").tabs });
  if (name !== "root") SETS.push(UNHELD());
  w1.state.unheld = SETS;
  let s2;
  if (name === "dup") { s2 = blank(w1.state.tabs.map((t) => ({ ...t, id: `t${++uid}`, hist: t.hist.map((e) => ({ ...e })), keep: null }))); activate(s2, s2.tabs[w1.state.tabs.findIndex((t) => t.id === w1.state.active)].id, { initial: true }); }
  else if (name === "root") { s2 = blank(UNHELD().tabs); activate(s2, s2.tabs[0].id, { initial: true }); }
  else if (name === "link") { s2 = blank([mkTab(`${W}/order-48190`)]); activate(s2, s2.tabs[0].id, { initial: true }); }
  else if (name === "close") { s2 = blank([]); s2.closedWindow = "Window 2 is closed. Its set w-91c2 is kept for 30 days."; }
  else { s2 = preset("win2"); }
  s2.unheld = SETS; w2.state = s2; w2.winId = sc.right;
  for (const b of document.querySelectorAll("[data-scen]")) b.setAttribute("aria-pressed", String(b.dataset.scen === name));
  const out = document.querySelector("[data-scen-say]"); if (out) out.innerHTML = sc.say;
  render("win1"); render("win2"); renderStore();
}
function renderStore() {
  const el = document.querySelector("[data-store]"); if (!el) return;
  const counts = { "w-7f3a": frames.get("win1")?.state.tabs.length, [frames.get("win2")?.winId]: frames.get("win2")?.state.tabs.length, "w-91c2": scen === "close" || scen === "dup" || scen === "root" || scen === "link" ? 2 : frames.get("win2")?.state.tabs.length, "w-55d0": 4 };
  const rows = SCEN[scen].sets.map(([id, holder, saved]) => `<tr><td class="mono">tabs:${id}</td><td>${counts[id] ?? "?"} tabs</td><td>${holder ? `<span class="hb on">${esc(holder)}</span>` : '<span class="hb">no open window</span>'}</td><td>${esc(saved)}</td></tr>`).join("");
  el.innerHTML = `<table class="cmp store-t"><caption>IndexedDB <code>workspace</code> store, as the two windows leave it</caption><thead><tr><th>Key</th><th>Holds</th><th>Lock held by</th><th>Saved</th></tr></thead><tbody>${rows}
    <tr><td class="mono">tree</td><td colspan="3">Expanded nodes per profile, shared; a window writes only the profiles it changed (68 (w))</td></tr>
    <tr><td class="mono">layout</td><td colspan="3">Sizes, sidebar, navigation, pinned tools: shared, the last change wins; the selected tool lives in each window's set</td></tr></tbody></table>`;
}
function chrome(key) {
  const f = frames.get(key); const bar = f.host.closest(".bwin")?.querySelector(".bbar"); if (!bar) return;
  const act = activeTab(f.state);
  bar.querySelector("[data-burl]").textContent = f.state.closedWindow ? "" : `${ORIGIN}${act ? hrefOf(nodeOf(act)) : "/"}`;
  bar.querySelector("[data-bid]").textContent = f.winId ? `id ${f.winId}` : "closed";
  bar.querySelector("[data-btab]").textContent = f.state.closedWindow ? "—" : `${act ? cur(act).title : "Mightyconsole"} · Mightyconsole`;
}

// ---- Sheet controls ---------------------------------------------------------------------------------
let theme = "viewer", density = "comfortable";
const viewerTheme = () => { const r = document.documentElement.getAttribute("data-theme"); if (r === "dark" || r === "light") return r; return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; };
const sheetTheme = () => document.body.setAttribute("data-theme", viewerTheme());
for (const host of document.querySelectorAll("[data-frame]")) {
  const key = host.dataset.frame; const forced = host.dataset.force;
  const presetName = host.dataset.preset || key;
  frames.set(key, { host, presetName, state: preset(presetName), theme: () => forced || (theme === "viewer" ? viewerTheme() : theme), density: () => density });
  bind(key);
}
for (const k of ["win1", "win2"]) if (frames.get(k)) { frames.get(k).onRender = () => chrome(k); }
if (frames.get("win1")) { frames.get("win1").winId = "w-7f3a"; frames.get("win2").winId = "w-91c2"; frames.get("win1").state.unheld = SETS; frames.get("win2").state.unheld = SETS; frames.get("win1").onChange = renderStore; }
const fit = () => { for (const { host } of frames.values()) { const w = host.parentElement.clientWidth; const sc = w / 1440; host.style.transform = `scale(${sc})`; host.parentElement.style.height = `${900 * sc}px`; } };
const renderAll = () => { sheetTheme(); for (const k of frames.keys()) render(k); renderStore(); };
for (const seg of document.querySelectorAll("[data-ctl]")) seg.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  if (seg.dataset.ctl === "theme") theme = b.dataset.v; else density = b.dataset.v;
  renderAll();
});
for (const b of document.querySelectorAll("[data-reset]")) b.addEventListener("click", () => { const f = frames.get(b.dataset.reset); f.state = preset(f.presetName); if (b.dataset.reset.startsWith("win")) setScenario("start"); else render(b.dataset.reset); });
for (const b of document.querySelectorAll("[data-scen]")) b.addEventListener("click", () => setScenario(b.dataset.scen));
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => theme === "viewer" && renderAll());
new MutationObserver(() => theme === "viewer" && renderAll()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
addEventListener("resize", () => { fit(); renderAll(); });
fit(); renderAll(); if (frames.get("win1")) setScenario("start");
document.fonts?.ready.then(renderAll);
})();
