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
        n("ns/orders/workflows", "Workflows", "Flash", { open: "temporal.workflows", children: [n("ns/orders/workflows/q/failed", "Failed today", "Search", { open: "temporal.workflows" }), n("ns/orders/workflows/order-48213", "order-48213", "Flash", { open: "temporal.workflow", hidden: true }), n("ns/orders/workflows/order-48190", "order-48190", "Flash", { open: "temporal.workflow", hidden: true })] }),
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

// ---- State ----------------------------------------------------------------------------------------
let uid = 0;
const tabOf = (full, opts = {}) => { const node = NODE[full]; return { id: `t${++uid}`, tool: node.tool, profile: node.profile, node: full, kind: node.open, title: titleOf(node), preview: !!opts.preview, keep: opts.keep || null }; };
const TEN = () => [
  tabOf("nats-dev/subjects/orders.>", { keep: "live" }),
  tabOf("orders-temporal/ns/orders/workflows/order-48213", { keep: "live" }),
  tabOf("nats-dev/streams/ORDERS"),
  tabOf("build-host/c/shop-api-1", { keep: "live" }),
  tabOf("orders-temporal/ns/orders/workflows"),
  tabOf("nats-dev/kv/config"),
  tabOf("agents-dev/threads"),
  tabOf("build-host/images"),
  tabOf("orders-temporal/ns/orders/schedules"),
  tabOf("nats-prod/streams/AUDIT"),
];
function preset(name) {
  const tabs = TEN();
  const byNode = (full) => tabs.find((t) => t.node === full);
  const s = { tabs, groups: [], active: null, last: {}, navTool: null, byHand: false, selected: null, expanded: new Set(), menu: null, tip: null, toast: null, flat: false, pins: [], reveal: null };
  // Groups in order of each tool's first tab (the v2 → v3 migration).
  for (const t of tabs) if (!s.groups.includes(t.tool)) s.groups.push(t.tool);
  s.last = { temporal: byNode("orders-temporal/ns/orders/workflows/order-48213").id, docker: byNode("build-host/c/shop-api-1").id, langgraph: byNode("agents-dev/threads").id, nats: byNode("nats-dev/streams/ORDERS").id };
  let focus = byNode("nats-dev/streams/ORDERS");
  if (name === "today") { s.flat = true; s.navTool = "temporal"; s.selected = "orders-temporal/ns/orders/schedules"; for (const x of ["p:orders-temporal", "orders-temporal/ns/orders"]) s.expanded.add(x); }
  if (name === "collapsed" || name === "follow") focus = byNode("orders-temporal/ns/orders/workflows/order-48213");
  if (name === "preview") {
    const pv = tabOf("nats-dev/streams/ORDERS/billing", { preview: true });
    tabs.splice(tabs.indexOf(byNode("nats-dev/kv/config")) + 1, 0, pv);
    focus = pv;
  }
  if (name === "overflow") {
    const at = tabs.indexOf(byNode("nats-prod/streams/AUDIT"));
    tabs.splice(at, 0, tabOf("nats-dev/streams/PAYMENTS"), tabOf("nats-dev/streams/AUDIT"), tabOf("nats-dev/streams/EVENTS"), tabOf("nats-dev/kv/sessions"), tabOf("nats-dev/streams/ORDERS/shipping", { preview: true }));
    focus = byNode("nats-dev/streams/ORDERS");
  }
  activate(s, focus.id, { initial: true });
  if (name === "preview") s.menu = { type: "tab", id: focus.id };
  if (name === "overflow") s.menu = { type: "overflow" };
  if (name === "collapsed") s.tip = { type: "chip", tool: "nats" };
  if (name === "follow2") s.pins = [["strip", 1], ["nav", 2], ["row", 3]];
  if (name === "follow") s.pins = [];
  return s;
}

const hasState = (t) => !!t.keep;
const groupTabs = (s, tool) => s.tabs.filter((t) => t.tool === tool);
const ambiguousIn = (s, t) => groupTabs(s, t.tool).some((o) => o !== t && o.title === t.title && o.profile !== t.profile);
function reveal(s, tab) {
  if (s.flat) return; // today: the tree stays where it was
  const node = NODE[tab.node];
  // nodeOfTab may name a node the tree does not draw (a workflow): its nearest drawn ancestor is selected.
  const shown = node.hidden ? node.parents[node.parents.length - 1] : tab.node;
  s.navTool = tab.tool; s.byHand = false; s.selected = shown;
  s.expanded.add(`p:${node.profile}`);
  for (const p of node.parents) s.expanded.add(p);
  s.reveal = shown;
}
function activate(s, id, opts = {}) {
  const tab = s.tabs.find((t) => t.id === id);
  if (!tab) return;
  s.active = id; s.last[tab.tool] = id;
  reveal(s, tab);
  if (opts.initial) s.reveal = null;
}
function openNode(s, full, permanent) {
  const node = NODE[full];
  const existing = s.tabs.find((t) => t.node === full);
  if (existing) { if (permanent) existing.preview = false; activate(s, existing.id); return; }
  const pv = s.tabs.find((t) => t.tool === node.tool && t.preview);
  if (!permanent && pv && !hasState(pv)) {
    const next = tabOf(full, { preview: true });
    next.id = pv.id; Object.assign(pv, next);
    activate(s, pv.id);
    return;
  }
  const tab = tabOf(full, { preview: !permanent });
  const mine = groupTabs(s, node.tool);
  if (mine.length === 0) { s.groups.push(node.tool); s.tabs.push(tab); }
  else s.tabs.splice(s.tabs.indexOf(mine[mine.length - 1]) + 1, 0, tab);
  activate(s, tab.id);
}
function closeTabs(s, ids) {
  const activeTab = s.tabs.find((t) => t.id === s.active);
  let next = null;
  if (activeTab && ids.includes(activeTab.id)) {
    const mine = groupTabs(s, activeTab.tool); const i = mine.indexOf(activeTab);
    const left = mine.filter((t) => !ids.includes(t.id));
    next = mine.slice(i + 1).find((t) => !ids.includes(t.id)) || [...mine.slice(0, i)].reverse().find((t) => !ids.includes(t.id)) || null;
    if (!next || !left.length) {
      const gi = s.groups.indexOf(activeTab.tool);
      const order = [...s.groups.slice(gi + 1), ...s.groups.slice(0, gi).reverse()];
      for (const g of order) { const cand = s.tabs.find((t) => t.id === s.last[g]) || groupTabs(s, g)[0]; if (cand && !ids.includes(cand.id)) { next = cand; break; } }
    }
  }
  s.tabs = s.tabs.filter((t) => !ids.includes(t.id));
  s.groups = s.groups.filter((g) => groupTabs(s, g).length);
  for (const g of Object.keys(s.last)) if (!s.tabs.some((t) => t.id === s.last[g])) s.last[g] = groupTabs(s, g)[0]?.id;
  if (next) activate(s, next.id); else if (!s.tabs.some((t) => t.id === s.active)) s.active = s.tabs[0]?.id ?? null;
}

// ---- Rendering --------------------------------------------------------------------------------------
const frames = new Map();
function frameHtml(s) {
  const act = s.tabs.find((t) => t.id === s.active);
  // The profile shows only where two tabs of a group would read the same (as an editor does for two files of one name).
  const ambiguous = (t) => ambiguousIn(s, t);
  const tabHtml = (t, withMark) => {
    const pf = ambiguous(t) ? `<span class="pf"> · ${esc(t.profile)}</span>` : "";
    const live = t.keep === "live" ? `<span class="dot" role="img" aria-label="${t.id === s.active ? "live" : "live, paused in the background"}"></span>` : "";
    return `<div class="m-tab${t.id === s.active ? " sel" : ""}${t.preview ? " pv" : ""}" role="tab" tabindex="-1" draggable="true" data-tab="${t.id}" aria-selected="${t.id === s.active}" aria-label="${esc(t.title)}${t.preview ? ", preview" : ""}${t.keep === "live" ? ", live" : ""}">${withMark ? toolSign(t.tool) : ""}<span class="tt">${esc(t.title)}${pf}</span>${live}<span class="x" role="button" aria-label="Close ${esc(t.title)}" data-close="${t.id}">${svg("Dismiss")}</span></div>`;
  };
  let strip;
  if (s.flat) strip = s.tabs.map((t) => tabHtml(t, true)).join("");
  else strip = s.groups.map((g) => {
    const tabs = groupTabs(s, g); const live = tabs.some((t) => t.keep === "live");
    if (act && g === act.tool) return `<div class="grp open" data-group="${g}"><span class="chip" data-chip="${g}" draggable="true" title="${TOOLS[g].label} · ${tabs.length} tabs">${toolSign(g)}<span>${TOOLS[g].label}</span><span class="cnt">${tabs.length}</span></span>${tabs.map((t) => tabHtml(t, false)).join("")}<button class="ovf" type="button" data-ovf hidden aria-haspopup="menu">${svg("ChevronDown")}<span data-ovf-n></span></button></div>`;
    return `<div class="grp" data-group="${g}"><span class="chip" role="tab" tabindex="-1" aria-selected="false" draggable="true" data-chip="${g}" aria-label="${TOOLS[g].label}, ${tabs.length} tabs, folded">${toolSign(g)}<span class="cnt">${tabs.length}</span>${live ? '<span class="ld" aria-hidden="true"></span>' : ""}</span></div>`;
  }).join("");
  if (s.flat) strip += `<button class="ovf" type="button" data-ovf hidden aria-haspopup="menu">${svg("ChevronDown")}<span data-ovf-n></span></button>`;

  const navTool = s.navTool || (act ? act.tool : "nats");
  const nav = NAV.map(([cat, tools]) => `<div class="m-nav-head">${esc(cat)}</div>` + tools.map((t) => {
    const ps = PROFILES[t] || [];
    return `<div class="m-nav-item${t === navTool ? " sel" : ""}" data-nav="${t}" role="button" tabindex="0"><span class="markbox">${toolSign(t, "mk")}<span class="pd"></span></span><span>${TOOLS[t].label}</span><span class="meta">${ps.length}</span></div>`;
  }).join("")).join("");

  const rows = [];
  const walk = (nodes, profile, depth) => { for (const x of nodes) {
    if (x.hidden) continue;
    const full = `${profile}/${x.id}`; const kids = (x.children || []).filter((c) => !c.hidden);
    const open = s.expanded.has(full);
    rows.push(`<div class="m-row${s.selected === full ? " sel" : ""}${s.reveal === full ? " revealed" : ""}" role="treeitem" aria-level="${depth + 1}" ${kids.length ? `aria-expanded="${open}"` : ""} aria-selected="${s.selected === full}" data-node="${full}" style="padding-inline-start:${8 + depth * 16}px">${kids.length ? `<span class="chev" data-chev="${full}">${svg(open ? "ChevronDown" : "ChevronRight")}</span>` : '<span class="sp"></span>'}<span class="ri">${svg(x.icon)}</span><span class="lbl">${esc(x.label)}</span>${x.meta ? `<span class="meta">${esc(x.meta)}</span>` : ""}</div>`);
    if (kids.length && open) walk(kids, profile, depth + 1);
  } };
  for (const p of PROFILES[navTool] || []) {
    const pid = `p:${p.id}`; const open = s.expanded.has(pid);
    rows.push(`<div class="m-row group${s.selected === pid ? " sel" : ""}" role="treeitem" aria-level="1" aria-expanded="${open}" data-node="${pid}" style="padding-inline-start:4px"><span class="chev" data-chev="${pid}">${svg(open ? "ChevronDown" : "ChevronRight")}</span><span class="markbox">${toolSign(navTool)}<span class="pd"></span></span><span class="lbl">${esc(p.name)}</span></div>`);
    if (open) walk(p.tree, p.id, 1);
  }
  const ps = PROFILES[navTool] || [];

  let content = "";
  if (act) {
    const k = KIND[act.kind] || { verb: act.kind, cols: [], rows: () => [] };
    const node = NODE[act.node];
    const crumbs = [node.profile, ...node.parents.filter((p) => !p.startsWith("p:")).map((p) => NODE[p].label), node.label];
    const keepBtn = k.keep ? `<button class="b${act.keep === k.keep[1] ? " primary" : ""}" type="button" data-keepact="${k.keep[1]}">${svg(k.keep[2])}${act.keep === k.keep[1] ? (k.keep[1] === "live" ? "Live" : k.keep[1] === "filter" ? "Filter pinned" : "Draft open") : k.keep[0]}</button>` : "";
    content = `<div class="navrow" role="toolbar" aria-label="Location">${svg("ArrowLeft")}${svg("ArrowRight")}<span>${crumbs.map((c, i) => `<span class="${i === crumbs.length - 1 ? "crumb" : ""}">${esc(c)}</span>`).join(' <span class="sepc">›</span> ')}</span><span class="link">/${act.tool}/${esc(node.profile)}/…</span>${svg("Copy")}</div>
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${esc(act.title)}${act.keep === "live" ? ' <span class="bdg ok">Live</span>' : ""}</h2><p class="pg-sub">${esc(TOOLS[act.tool].label)} · <b>${esc(node.profile)}</b> · ${esc(k.verb)}</p></div><div class="pg-actions">${keepBtn}<button class="b" type="button">${svg("ArrowImport")}Refresh</button></div></div>
      ${act.preview ? `<div class="pvbar" role="note">${svg("Eye")}<span class="flex"><b>Preview tab.</b> The next resource you open from the ${esc(TOOLS[act.tool].label)} tree replaces it. Double-click the tab or the node to keep it.</span><button class="b sm" type="button" data-keep-open="${act.id}">${svg("Pin")}Keep open</button></div>` : ""}
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl"><thead><tr>${k.cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${k.rows().map((r) => `<tr>${r.map((c, i) => `<td class="${i === 0 ? "" : "mono"}">${esc(c)}</td>`).join("")}</tr>`).join("")}</tbody></table></div></div>`;
  }
  const liveCount = s.tabs.filter((t) => t.keep === "live").length;
  return `<div class="mc" data-mc>
    <header class="m-title" aria-label="Title area"><button class="b ib" type="button" aria-label="Toggle sidebar">${svg("PanelLeft")}</button><span class="m-app">${svg("Server", { cls: "i", filled: true })}Mightyconsole</span>
      <div class="m-tabs" role="tablist" aria-label="Tabs" data-strip>${strip}</div><span class="flex"></span>
      <button class="b m-search" type="button">${svg("Search")}<span class="t">Search commands</span><span class="kbd">Ctrl+K</span></button><button class="b ib" type="button" aria-label="Settings">${svg("Settings")}</button><button class="b ib" type="button" aria-label="Keyboard shortcuts">${svg("QuestionCircle")}</button></header>
    <div class="m-body">
      <nav class="m-drawer" aria-label="Tools"><div class="scroll">${nav}</div></nav>
      <aside class="m-pane layer" aria-label="${TOOLS[navTool].label} connections">
        <div class="m-pane-head"><div class="tt"><span class="t">${TOOLS[navTool].label}</span><span class="s">${ps.length} connection${ps.length === 1 ? "" : "s"} · ${ps.length} connected</span></div><button class="b ib" type="button" aria-label="Add connection">${svg("Add")}</button></div>
        ${s.byHand ? `<div class="byhand" role="status">Picked by hand. The tree returns to the focused tab's tool on the next tab focus.</div>` : ""}
        <div class="m-pane-search"><div class="in">${svg("Search")}<span class="t">Filter</span></div></div>
        <div class="m-tree" role="tree" aria-label="${TOOLS[navTool].label} connections" data-tree>${rows.join("")}</div>
      </aside>
      <main class="m-content layer" aria-label="${act ? esc(act.title) : "Start"}">${content}</main>
    </div>
    <footer class="m-status"><span class="it fg">${act ? toolSign(act.tool) + esc(TOOLS[act.tool].label) + " · " + esc(act.profile) : ""}</span><span class="it">${s.tabs.length} tabs · ${s.groups.length} groups${s.tabs.some((t) => t.preview) ? " · 1 preview" : ""}</span><span class="it">${liveCount} live</span><span class="flex"></span><span class="it">127.0.0.1:7443</span></footer>
    ${s.toast ? `<div class="toast" role="status">${s.toast}</div>` : ""}
  </div>`;
}

function menuHtml(s, mc) {
  if (!s.menu) return "";
  if (s.menu.type === "tab") {
    const t = s.tabs.find((x) => x.id === s.menu.id); if (!t) return "";
    const mine = groupTabs(s, t.tool); const right = mine.slice(mine.indexOf(t) + 1);
    return `<div class="menu" role="menu" aria-label="${esc(t.title)}" data-menu>
      ${t.preview ? `<button class="mi" role="menuitem" type="button" data-m="keep">${svg("Pin")}Keep open<span class="k">Double-click</span></button><div class="ms"></div>` : ""}
      <button class="mi" role="menuitem" type="button" data-m="close">${svg("Dismiss")}Close<span class="k">Alt+Shift+W</span></button>
      <button class="mi" role="menuitem" type="button" data-m="others" aria-disabled="${mine.length < 2}"><span class="sp"></span>Close others in group</button>
      <button class="mi" role="menuitem" type="button" data-m="right" aria-disabled="${right.length === 0}"><span class="sp"></span>Close tabs to the right</button>
      <button class="mi" role="menuitem" type="button" data-m="group"><span class="sp"></span>Close group (${mine.length} tabs)</button>
      <div class="ms"></div><button class="mi" role="menuitem" type="button" data-m="link">${svg("Link")}Copy link</button></div>`;
  }
  if (s.menu.type === "chip") {
    const g = s.menu.tool; const i = s.groups.indexOf(g);
    return `<div class="menu" role="menu" data-menu><div class="mh">${TOOLS[g].label} · ${groupTabs(s, g).length} tabs</div>
      <button class="mi" role="menuitem" type="button" data-m="gopen"><span class="sp"></span>Open group</button>
      <button class="mi" role="menuitem" type="button" data-m="gleft" aria-disabled="${i === 0}">${svg("ChevronLeft")}Move left</button>
      <button class="mi" role="menuitem" type="button" data-m="gright" aria-disabled="${i === s.groups.length - 1}">${svg("ChevronRight")}Move right</button>
      <div class="ms"></div><button class="mi" role="menuitem" type="button" data-m="gclose">${svg("Dismiss")}Close group</button></div>`;
  }
  if (s.menu.type === "overflow") {
    const hidden = [...mc.querySelectorAll(".m-tab[hidden]")].map((el) => s.tabs.find((t) => t.id === el.dataset.tab)).filter(Boolean);
    return `<div class="menu" role="menu" data-menu><div class="mh">${hidden.length} more ${s.flat ? "tabs" : "in " + TOOLS[hidden[0]?.tool || "nats"].label}</div>${hidden.map((t) => `<button class="mi${t.preview ? " pv" : ""}" role="menuitem" type="button" data-m="goto" data-id="${t.id}">${s.flat ? toolSign(t.tool) : '<span class="sp"></span>'}${esc(t.title)}${ambiguousIn(s, t) ? `<span class="muted">&nbsp;· ${esc(t.profile)}</span>` : ""}${t.keep === "live" ? '<span class="k"><span class="dot"></span></span>' : ""}</button>`).join("")}</div>`;
  }
  return "";
}

function place(mc, el, anchor, below = true) {
  const r = mc.getBoundingClientRect(), a = anchor.getBoundingClientRect(); const sc = r.width / mc.offsetWidth;
  el.style.left = `${Math.min((a.left - r.left) / sc, mc.offsetWidth - el.offsetWidth - 8)}px`;
  el.style.top = `${(below ? a.bottom - r.top + 4 : a.top - r.top) / sc}px`;
}

function render(key) {
  const f = frames.get(key); const s = f.state; const host = f.host;
  const focusedKey = host.contains(document.activeElement) ? (document.activeElement.dataset.tab || document.activeElement.dataset.chip || null) : null;
  host.innerHTML = frameHtml(s);
  const mc = host.querySelector("[data-mc]");
  mc.setAttribute("data-theme", f.theme()); mc.setAttribute("data-density", f.density());
  // Overflow: hide the open group's (or the flat list's) tabs from the end, never the selected one.
  const strip = mc.querySelector("[data-strip]");
  const room = () => strip.scrollWidth <= strip.clientWidth + 1;
  const ovf = mc.querySelector("[data-ovf]");
  if (ovf && !room()) {
    ovf.hidden = false;
    const scope = s.flat ? strip : strip.querySelector(".grp.open");
    const cands = [...scope.querySelectorAll(".m-tab:not(.sel)")].reverse();
    let k = 0;
    for (const el of cands) { if (room()) break; el.hidden = true; k++; mc.querySelector("[data-ovf-n]").textContent = `${k} more`; }
  }
  // Roving tabindex: the selected tab is the strip's one stop.
  const stops = [...strip.querySelectorAll('[role="tab"]:not([hidden])')];
  (stops.find((e) => e.getAttribute("aria-selected") === "true") || stops[0])?.setAttribute("tabindex", "0");
  if (focusedKey) (strip.querySelector(`[data-tab="${focusedKey}"]`) || strip.querySelector(`[data-chip="${focusedKey}"]`))?.focus({ preventScroll: true });
  // Menus and the hover tip.
  const menu = menuHtml(s, mc);
  if (menu) {
    mc.insertAdjacentHTML("beforeend", menu);
    const m = mc.querySelector("[data-menu]");
    const anchor = s.menu.type === "tab" ? strip.querySelector(`[data-tab="${s.menu.id}"]`) : s.menu.type === "chip" ? strip.querySelector(`[data-chip="${s.menu.tool}"]`) : ovf;
    if (anchor) place(mc, m, anchor);
    if (s.menu.focus) m.querySelector('.mi:not([aria-disabled="true"])')?.focus();
  }
  if (s.tip) {
    const g = s.tip.tool; const tabs = groupTabs(s, g); const live = tabs.filter((t) => t.keep === "live").length;
    mc.insertAdjacentHTML("beforeend", `<div class="tipx" role="tooltip"><b>${TOOLS[g].label}</b> · ${tabs.length} tabs${live ? ` · ${live} live` : ""}<span class="muted">${tabs.map((t) => esc(t.title)).join(", ")}</span></div>`);
    const chip = strip.querySelector(`[data-chip="${g}"]`); const tip = mc.querySelector(".tipx");
    if (chip) place(mc, tip, chip);
  }
  // Number pins for the "after" frame.
  for (const [where, num] of s.pins) {
    const target = where === "strip" ? strip.querySelector(".grp.open .chip") : where === "nav" ? mc.querySelector(".m-nav-item.sel") : mc.querySelector(".m-row.sel");
    if (!target) continue;
    const r = mc.getBoundingClientRect(), a = target.getBoundingClientRect(), sc = r.width / mc.offsetWidth;
    mc.insertAdjacentHTML("beforeend", `<span class="note-pin" style="left:${(a.right - r.left) / sc - 10}px;top:${(a.top - r.top) / sc - 10}px">${num}</span>`);
  }
  // Reveal: scroll the selected row into view inside the tree, without focus.
  const tree = mc.querySelector("[data-tree]"); const sel = tree.querySelector(".m-row.sel");
  if (sel && s.reveal) { const top = sel.offsetTop - tree.offsetTop; if (top < tree.scrollTop || top + sel.offsetHeight > tree.scrollTop + tree.clientHeight) tree.scrollTop = top - tree.clientHeight / 3; }
  s.reveal = null;
}

function bind(key) {
  const f = frames.get(key); const host = f.host; const s = () => f.state;
  const re = () => render(key);
  const toast = (text) => { s().toast = text; clearTimeout(f.tt); f.tt = setTimeout(() => { s().toast = null; re(); }, 3200); };
  host.addEventListener("click", (e) => {
    const st = s(); const t = e.target.closest("[data-close],[data-tab],[data-chip],[data-ovf],[data-m],[data-node],[data-nav],[data-keep-open],[data-keepact]");
    if (st.menu && !e.target.closest("[data-menu]") && !(t && t.matches("[data-ovf]"))) { st.menu = null; if (!t) return re(); }
    if (st.tip) st.tip = null;
    if (!t) return re();
    if (t.dataset.close) { const tab = st.tabs.find((x) => x.id === t.dataset.close); if (tab && tab.keep) toast(`${esc(tab.title)} was ${tab.keep === "live" ? "live" : "holding a " + tab.keep}: the app asks before closing it (§3.2). Closed here for the demo.`); closeTabs(st, [t.dataset.close]); return re(); }
    if (t.dataset.tab) { activate(st, t.dataset.tab); return re(); }
    if (t.dataset.chip) { const g = t.dataset.chip; const act = st.tabs.find((x) => x.id === st.active); if (!act || act.tool !== g) activate(st, st.last[g] || groupTabs(st, g)[0].id); return re(); }
    if (t.matches("[data-ovf]")) { st.menu = st.menu?.type === "overflow" ? null : { type: "overflow", focus: e.detail === 0 }; return re(); }
    if (t.dataset.m) {
      const m = t.dataset.m; if (t.getAttribute("aria-disabled") === "true") return;
      const menu = st.menu; st.menu = null;
      if (menu.type === "tab") { const tab = st.tabs.find((x) => x.id === menu.id); const mine = groupTabs(st, tab.tool);
        if (m === "keep") tab.preview = false;
        if (m === "close") closeTabs(st, [tab.id]);
        if (m === "others") closeTabs(st, mine.filter((x) => x !== tab).map((x) => x.id));
        if (m === "right") closeTabs(st, mine.slice(mine.indexOf(tab) + 1).map((x) => x.id));
        if (m === "group") closeTabs(st, mine.map((x) => x.id));
        if (m === "link") toast(`Copied https://127.0.0.1:7443/${tab.tool}/${esc(tab.profile)}/…`); }
      if (menu.type === "chip") { const g = menu.tool; const i = st.groups.indexOf(g);
        if (m === "gopen") activate(st, st.last[g] || groupTabs(st, g)[0].id);
        if (m === "gleft" && i > 0) { st.groups.splice(i, 1); st.groups.splice(i - 1, 0, g); }
        if (m === "gright" && i < st.groups.length - 1) { st.groups.splice(i, 1); st.groups.splice(i + 1, 0, g); }
        if (m === "gclose") closeTabs(st, groupTabs(st, g).map((x) => x.id)); }
      if (menu.type === "overflow" && m === "goto") activate(st, t.dataset.id);
      return re();
    }
    if (t.dataset.keepOpen) { const tab = st.tabs.find((x) => x.id === t.dataset.keepOpen); tab.preview = false; return re(); }
    if (t.dataset.keepact) { const tab = st.tabs.find((x) => x.id === st.active); const k = t.dataset.keepact;
      if (tab.keep === k) { tab.keep = null; return re(); }
      const was = tab.preview; tab.keep = k; tab.preview = false;
      if (was) toast(`<b>Kept open.</b> ${k === "live" ? "A running stream" : k === "filter" ? "A pinned filter" : "An unsaved draft"} is state to lose, so this tab is no longer a preview.`);
      return re(); }
    if (t.dataset.nav) { st.navTool = t.dataset.nav; const act = st.tabs.find((x) => x.id === st.active); st.byHand = !act || act.tool !== st.navTool; return re(); }
    if (t.dataset.node) {
      const full = t.dataset.node;
      if (e.target.closest("[data-chev]") || full.startsWith("p:") || !NODE[full]?.open) { st.selected = full; st.expanded.has(full) ? st.expanded.delete(full) : st.expanded.add(full); return re(); }
      if (e.detail > 1) return; // the dblclick handler keeps it
      st.selected = full; openNode(st, full, e.ctrlKey || e.metaKey); st.reveal = null; return re();
    }
  });
  host.addEventListener("dblclick", (e) => {
    const st = s();
    const row = e.target.closest("[data-node]"); const tab = e.target.closest("[data-tab]");
    if (row && NODE[row.dataset.node]?.open && !e.target.closest("[data-chev]")) { openNode(st, row.dataset.node, true); st.reveal = null; re(); }
    else if (tab) { const t = st.tabs.find((x) => x.id === tab.dataset.tab); if (t) t.preview = false; re(); }
  });
  host.addEventListener("auxclick", (e) => { const tab = e.target.closest("[data-tab]"); if (tab && e.button === 1) { closeTabs(s(), [tab.dataset.tab]); re(); } });
  host.addEventListener("contextmenu", (e) => {
    const tab = e.target.closest("[data-tab]"); const chip = e.target.closest("[data-chip]");
    if (!tab && !chip) return;
    e.preventDefault(); s().tip = null;
    s().menu = tab ? { type: "tab", id: tab.dataset.tab, focus: e.button !== 2 } : { type: "chip", tool: chip.dataset.chip, focus: e.button !== 2 };
    re();
  });
  host.addEventListener("mouseover", (e) => {
    const chip = e.target.closest('.grp:not(.open) [data-chip]'); const st = s();
    if (chip && !st.menu && (!st.tip || st.tip.tool !== chip.dataset.chip)) { st.tip = { type: "chip", tool: chip.dataset.chip }; re(); }
    else if (!chip && st.tip && !e.target.closest(".tipx") && f.tipFromHover) { st.tip = null; re(); }
    f.tipFromHover = true;
  });
  host.addEventListener("keydown", (e) => {
    const st = s(); const mc = host.querySelector("[data-mc]"); const strip = mc.querySelector("[data-strip]");
    if (e.key === "Escape" && st.menu) { st.menu = null; re(); return; }
    const inMenu = e.target.closest("[data-menu]");
    if (inMenu && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); const items = [...inMenu.querySelectorAll('.mi:not([aria-disabled="true"])')]; const i = items.indexOf(document.activeElement); items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus(); return; }
    if (e.altKey && e.shiftKey && (e.key === "]" || e.key === "[" || e.code === "BracketRight" || e.code === "BracketLeft")) {
      e.preventDefault(); const order = st.flat ? st.tabs : st.groups.flatMap((g) => groupTabs(st, g)); const i = order.findIndex((t) => t.id === st.active);
      const fwd = e.key === "]" || e.code === "BracketRight"; const next = order[(i + (fwd ? 1 : -1) + order.length) % order.length]; if (next) { activate(st, next.id); re(); } return;
    }
    const stop = e.target.closest('[role="tab"]');
    if (!stop) return;
    const stops = [...strip.querySelectorAll('[role="tab"]:not([hidden])')]; const i = stops.indexOf(stop);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft" || e.key === "Home" || e.key === "End") {
      e.preventDefault(); const j = e.key === "Home" ? 0 : e.key === "End" ? stops.length - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + stops.length) % stops.length;
      stops.forEach((x) => x.setAttribute("tabindex", "-1")); stops[j].setAttribute("tabindex", "0"); stops[j].focus(); return;
    }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); stop.click(); return; }
    if ((e.shiftKey && e.key === "F10") || e.key === "ContextMenu") { e.preventDefault(); st.menu = stop.dataset.tab ? { type: "tab", id: stop.dataset.tab, focus: true } : { type: "chip", tool: stop.dataset.chip, focus: true }; re(); }
  });
  // Drag: a tab inside its group, a chip between chips.
  host.addEventListener("dragstart", (e) => { const el = e.target.closest("[data-tab],[data-chip]"); if (!el) return; f.drag = el.dataset.tab ? { tab: el.dataset.tab } : { chip: el.dataset.chip }; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", "x"); });
  host.addEventListener("dragover", (e) => {
    const st = s(); if (!f.drag) return;
    host.querySelectorAll(".drop-before").forEach((x) => x.classList.remove("drop-before"));
    if (f.drag.tab) { const over = e.target.closest("[data-tab]"); const from = st.tabs.find((t) => t.id === f.drag.tab); const to = over && st.tabs.find((t) => t.id === over.dataset.tab); if (to && to.tool === from.tool) { e.preventDefault(); over.classList.add("drop-before"); } }
    else { const over = e.target.closest("[data-chip]"); if (over && over.dataset.chip !== f.drag.chip) { e.preventDefault(); over.classList.add("drop-before"); } }
  });
  host.addEventListener("drop", (e) => {
    const st = s(); if (!f.drag) return; e.preventDefault();
    if (f.drag.tab) { const over = e.target.closest("[data-tab]"); const from = st.tabs.find((t) => t.id === f.drag.tab); const to = over && st.tabs.find((t) => t.id === over.dataset.tab); if (to && to.tool === from.tool && to !== from) { st.tabs.splice(st.tabs.indexOf(from), 1); st.tabs.splice(st.tabs.indexOf(to), 0, from); } }
    else { const over = e.target.closest("[data-chip]"); const g = f.drag.chip; if (over && over.dataset.chip !== g) { st.groups.splice(st.groups.indexOf(g), 1); st.groups.splice(st.groups.indexOf(over.dataset.chip), 0, g); } }
    f.drag = null; re();
  });
  host.addEventListener("dragend", () => { f.drag = null; host.querySelectorAll(".drop-before").forEach((x) => x.classList.remove("drop-before")); });
}

// ---- Sheet controls ---------------------------------------------------------------------------------
let theme = "viewer", density = "comfortable";
const viewerTheme = () => { const r = document.documentElement.getAttribute("data-theme"); if (r === "dark" || r === "light") return r; return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"; };
for (const host of document.querySelectorAll("[data-frame]")) {
  const key = host.dataset.frame;
  frames.set(key, { host, state: preset(key), theme: () => (theme === "viewer" ? viewerTheme() : theme), density: () => density });
  bind(key);
}
const fit = () => { for (const { host } of frames.values()) { const w = host.parentElement.clientWidth; const sc = w / 1440; host.style.transform = `scale(${sc})`; host.parentElement.style.height = `${900 * sc}px`; } };
const renderAll = () => { for (const k of frames.keys()) render(k); };
for (const seg of document.querySelectorAll("[data-ctl]")) seg.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return;
  seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  if (seg.dataset.ctl === "theme") theme = b.dataset.v; else density = b.dataset.v;
  renderAll();
});
for (const b of document.querySelectorAll("[data-reset]")) b.addEventListener("click", () => { const f = frames.get(b.dataset.reset); f.state = preset(b.dataset.reset); render(b.dataset.reset); });
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => theme === "viewer" && renderAll());
new MutationObserver(() => theme === "viewer" && renderAll()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
addEventListener("resize", fit);
fit(); renderAll();
document.fonts?.ready.then(renderAll);
})();
