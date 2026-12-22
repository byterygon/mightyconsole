<script>
"use strict";
/* The sample screens. Each returns the inside of .smp; `long` swaps in the stress names. */
const SAMPLES = [
  ["table", "Table"], ["detail", "Detail page"], ["sql", "SQL editor"], ["logs", "Logs and terminal"],
  ["settings", "Settings"], ["form", "Form"], ["delete", "Delete dialog"], ["states", "Empty and failed"],
];
const LONG = "orders-eu-west-1-production-replica-with-a-name-that-is-eighty-characters-long-01";
const shell = (active, tabs, page, bar = "") => `
  <div class="side">
    <div class="brand"><i class="logo"></i><span class="strong txt ell">${t("Sample app")}</span></div>
    ${[["cube", "Services"], ["table", "Orders"], ["database", "Databases"], ["window-console", "Logs"], ["document", "Reports"], ["settings", "Settings"]]
      .map(([i, l]) => `<div class="nav ${l === active ? "on" : ""}">${ic(i, "lg")}<span class="txt ell">${t(l)}</span></div>`).join("")}
  </div>
  <div class="main">
    <div class="strip">${tabs.map((l, i) => `<span class="${i === 0 ? "on" : ""}"><span class="ell">${esc(l)}</span>${i === 0 ? ic("dismiss") : ""}</span>`).join("")}</div>
    ${page}
    <div class="sbar cap"><span class="row" style="gap:6px"><i class="dotx" style="width:8px;height:8px;border-radius:50%;background:var(--by-color-status-success-solid)"></i>${t("Connected")}</span><span>eu-west-1</span>${bar}</div>
  </div>`;

const STATE = { Running: "ok", Degraded: "warn", Failed: "bad", Stopped: "" };
const SERVICES = [
  ["payments-api", "Running", "2.14.0", "12,840", "612 MB", 2], ["orders-api", "Running", "5.3.1", "9,412", "498 MB", 4],
  ["orders-worker", "Degraded", "5.3.1", "3,076", "1,204 MB", 4], ["search-index", "Running", "1.9.7", "2,655", "2,310 MB", 11],
  ["mail-sender", "Failed", "0.8.2", "0", "0 MB", 13], ["catalog-api", "Running", "3.0.4", "7,318", "540 MB", 18],
  ["image-resizer", "Stopped", "1.2.0", "0", "0 MB", 26], ["sessions", "Running", "4.1.0", "15,027", "388 MB", 31],
  ["billing-export", "Running", "2.2.5", "42", "120 MB", 37], ["stock-sync", "Running", "1.0.9", "318", "256 MB", 41],
  ["reports-api", "Degraded", "0.9.9", "87", "730 MB", 44], ["geo-lookup", "Running", "6.0.0", "4,190", "412 MB", 52],
  ["webhooks", "Running", "2.0.1", "1,733", "301 MB", 55], ["audit-writer", "Running", "1.1.3", "912", "198 MB", 58],
  ["feature-flags", "Running", "3.4.2", "6,204", "144 MB", 59],
];
const badge = (s) => `<span class="bdg ${STATE[s]}">${t(s)}</span>`;
const serviceTable = (long, rows = SERVICES.length) => `
  <div class="region grow fit ${LANG}"><table class="tbl"><colgroup><col><col class="c1"><col class="c2"><col class="c3"><col class="c4"><col class="c5"></colgroup>
    <thead><tr><th>${t("Name")}</th><th>${t("Status")}</th><th class="c2">${t("Version")}</th><th class="r c3">${t("Requests/min")}</th><th class="r c4">${t("Memory")}</th><th class="c5">${t("Updated")}</th></tr></thead>
    <tbody>${SERVICES.slice(0, rows).map(([n, s, v, r, m, u], i) => `<tr class="${i === 1 ? "sel" : ""}"><td><span class="lnk" style="text-decoration:none">${long && i % 2 === 0 ? LONG : n}</span></td><td>${badge(s)}</td><td class="c2 mono">${v}</td><td class="r c3">${r}</td><td class="r c4">${m}</td><td class="c5 mut">${t("{n} min ago", { n: u })}</td></tr>`).join("")}</tbody></table></div>`;
const tablePage = (long) => `<div class="page">
    <div class="row"><div class="col"><span class="sub1">${t("Services")}</span><span class="cap mut">${t("24 services in 3 regions")}</span></div>
      <button class="btn sec sp" tabindex="-1">${ic("arrow-clockwise")}${t("Refresh")}</button><button class="btn pri" tabindex="-1">${t("Add service")}</button></div>
    <div class="row"><span class="inp" style="width:220px">${ic("search")}<span class="ph">${t("Search services")}</span></span><button class="btn sec" tabindex="-1">${t("Status")}${ic("chevron-down")}</button><button class="btn sec wide" tabindex="-1">${t("Region")}${ic("chevron-down")}</button><span class="cap mut sp">${t("{a} of {b}", { a: 15, b: 24 })}</span></div>
    ${serviceTable(long)}</div>`;

/* Requests by result, one hour, drawn with the theme's chart colours. */
function lineChart() {
  const series = [["Completed", 1, [62, 66, 64, 71, 75, 73, 80, 84, 82, 88, 86, 91]], ["Retried", 2, [18, 20, 24, 22, 27, 25, 31, 28, 33, 30, 34, 32]], ["Refused", 3, [6, 5, 8, 7, 9, 12, 10, 14, 11, 13, 12, 15]]];
  const W = 600, H = 136, x = (i) => (i * W) / 11, y = (v) => H - (v / 100) * H;
  return `<div class="chart region"><div class="row"><span class="strong">Requests per second</span><span class="row sp cap mut" style="gap:14px">${series.map(([n, c]) => `<span class="key"><i style="background:var(--by-chart-cat-${c})"></i>${n}</span>`).join("")}</span></div>
    <div class="plot"><div class="ys" aria-hidden="true">${[100, 75, 50, 25, 0].map((v) => `<span>${v}</span>`).join("")}</div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Requests per second by result over one hour">
      ${[0, 25, 50, 75, 100].map((v) => `<line x1="0" x2="${W}" y1="${y(v)}" y2="${y(v)}" stroke="var(--by-color-border-muted)" vector-effect="non-scaling-stroke"/>`).join("")}
      ${series.map(([, c, v]) => `<polyline fill="none" stroke="var(--by-chart-cat-${c})" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke" points="${v.map((p, i) => `${x(i).toFixed(1)},${y(p).toFixed(1)}`).join(" ")}"/>`).join("")}
    </svg><div class="xs" aria-hidden="true">${["10:00", "10:15", "10:30", "10:45", "11:00"].map((l) => `<span>${l}</span>`).join("")}</div></div></div>`;
}
const S = {
  table: (o) => shell("Services", [t("Services"), t("Orders"), "payments-api"], tablePage(o.long)),
  detail: (o) => shell("Services", ["payments-api", t("Services")], `<div class="page">
    <div class="row"><div class="col"><span class="row"><span class="sub1 ell">${o.long ? LONG : "payments-api"}</span>${badge("Running")}</span><span class="cap mut ell">Service in eu-west-1, version 2.14.0</span></div>
      <button class="btn sec sp" tabindex="-1">Restart</button><button class="btn pri" tabindex="-1">Scale…</button><button class="ib" tabindex="-1" aria-label="More actions">${ic("more-horizontal")}</button></div>
    <div class="stats">${[["Requests/min", "12,840"], ["Failed", "0.4 %"], ["Memory", "612 MB"], ["Replicas", "4 of 4"]].map(([l, v]) => `<div class="card col"><span class="cap mut">${l}</span><span class="sub1 num">${v}</span></div>`).join("")}</div>
    <div class="tabs">${["Overview", "Events", "Replicas", "Settings"].map((l, i) => `<span class="tab ${i ? "" : "on"}">${l}</span>`).join("")}</div>
    ${lineChart()}
    <div class="region" style="flex:1"><table class="tbl"><colgroup><col style="width:calc(6.2em + 26px)"><col style="width:calc(4.9em + 42px)"><col></colgroup><tbody>
      ${[["2 min ago", "Running", "Replica 4 is ready"], ["3 min ago", "Degraded", "Replica 4 is slow to start"], ["9 min ago", "Failed", "Replica 4 stopped with code 137"], ["9 min ago", "Running", "Scaled from 3 to 4 replicas"], ["41 min ago", "Running", "Version 2.14.0 is live"]].map(([a, s, m]) => `<tr><td class="mut">${a}</td><td>${badge(s)}</td><td>${m}</td></tr>`).join("")}
    </tbody></table></div></div>`),
  sql: (o) => shell("Databases", ["Late orders.sql", "orders"], `<div class="row" style="padding:8px 12px;border-bottom:1px solid var(--by-color-border-subtle)"><button class="btn pri" tabindex="-1">${ic("play")}Run</button><button class="btn sub" tabindex="-1">Format</button><button class="btn sub" tabindex="-1">Explain</button><span class="sp cap mut ell">${o.long ? LONG : "orders on db.shop.example"}</span></div>
    <div class="code" style="padding:10px 0;flex:none;overflow:hidden">${[
      `<span class="c">-- Orders that left late, by customer</span>`, `<span class="k">SELECT</span> c.name, <span class="f">count</span>(*) <span class="k">AS</span> late,`, `  <span class="f">max</span>(o.shipped_at) <span class="k">AS</span> last_shipped`,
      `<span class="k">FROM</span> orders o`, `<span class="k">JOIN</span> customers c <span class="k">ON</span> c.id = o.customer_id`, `<span class="k">WHERE</span> o.status = <span class="s">'late'</span> <span class="k">AND</span> o.total &gt; <span class="n">100</span>`, `<span class="k">GROUP BY</span> c.name <span class="k">ORDER BY</span> late <span class="k">DESC</span>;`,
    ].map((l, i) => `<div${i === 5 ? ' style="background:var(--by-editor-line-highlight)"' : ""}><span class="ln">${i + 1}</span>${l}</div>`).join("")}</div>
    <div class="row cap resbar" style="padding:6px 12px;border-block:1px solid var(--by-color-border-default);background:var(--by-color-bg-inset)"><span class="strong">Result</span><span class="mut">8 rows in 42 ms</span><span class="sp mut">Read only</span></div>
    <div style="flex:1;overflow:hidden;background:var(--by-grid-row-bg)"><table class="tbl"><colgroup><col style="width:44px"><col><col style="width:calc(4.2em + 26px)"><col style="width:calc(9.6em + 26px)"><col style="width:16%"></colgroup>
      <thead><tr><th class="r"></th><th>name <span class="cap" style="color:var(--by-data-type-text);font-weight:400">text</span></th><th class="r">late <span class="cap" style="color:var(--by-data-type-integer);font-weight:400">int</span></th><th>last_shipped <span class="cap" style="color:var(--by-data-type-datetime);font-weight:400">time</span></th><th>note</th></tr></thead>
      <tbody>${[["Bao Tran", 9, "2026-12-21 16:04", ""], ["Lena Fischer", 7, "2026-12-21 09:40", "vip"], ["Omar Haddad", 6, "2026-12-20 18:22", ""], ["Mia Rossi", 4, "2026-12-20 11:15", ""], ["Jun Sato", 3, "2026-12-19 08:51", "gift"], ["Ana Costa", 2, "2026-12-18 14:30", ""], ["Piotr Nowak", 1, "2026-12-18 07:12", ""], ["Ines Moreau", 1, "2026-12-17 19:05", ""]].map((r, i) => `<tr class="${i === 1 ? "sel" : ""}"><td class="r mut cap">${i + 1}</td><td>${o.long && i === 0 ? LONG : r[0]}</td><td class="r">${r[1]}</td><td class="num">${r[2]}</td><td>${r[3] || '<span class="nul">NULL</span>'}</td></tr>`).join("")}</tbody></table></div>`),
  logs: (o) => shell("Logs", ["orders-worker", "Terminal"], `<div class="row" style="padding:8px 12px"><span class="inp" style="width:240px">${ic("search")}<span class="ph">Search lines</span></span><span class="tg"><span class="on">All</span><span>Warnings</span><span>Errors</span></span><span class="bdg ok sp">Live</span></div>
    <div style="flex:1.2;overflow:hidden;border-top:1px solid var(--by-color-border-subtle);background:var(--by-color-bg-surface)">${[["10:42:18.204", "Info", "Order 88213 sent to the warehouse in 38 ms"], ["10:42:18.117", "Warning", "Queue is 80 % full, 4,012 messages wait"], ["10:42:17.960", "Error", o.long ? `Unable to reach ${LONG}.example:5432 after 3 tries, the next try is in 10 s` : "Unable to reach db.shop.example:5432, the next try is in 10 s"], ["10:42:17.402", "Info", "Order 88212 sent to the warehouse in 41 ms"], ["10:42:16.988", "Info", "Order 88211 sent to the warehouse in 36 ms"], ["10:42:16.310", "Debug", "Cache hit for customer 5521"], ["10:42:15.874", "Info", "Order 88210 sent to the warehouse in 44 ms"], ["10:42:15.120", "Warning", "Order 88209 took 1,204 ms"], ["10:42:14.733", "Info", "Order 88208 sent to the warehouse in 39 ms"]].map(([a, l, m]) => `<div class="log"><span class="mut">${a}</span><span class="bdg ${{ Warning: "warn", Error: "bad", Info: "inf" }[l] ?? ""}" style="font-family:var(--by-font-sans);padding:0 6px;justify-self:start">${l}</span><span>${m}</span></div>`).join("")}</div>
    <div class="row cap" style="padding:6px 12px;border-block:1px solid var(--by-color-border-default);background:var(--by-color-bg-inset)">${ic("window-console")}<span class="strong">Terminal</span></div>
    <div class="term" style="flex:1"><span class="t-g">worker@orders</span>:<span class="t-b">/app</span>$ ls
<span class="t-b">config</span>  <span class="t-b">logs</span>  <span class="t-g">start.sh</span>  <span class="t-m">current</span>  readme.txt
<span class="t-g">worker@orders</span>:<span class="t-b">/app</span>$ ./start.sh --check
<span class="t-g">ok</span>    queue    <span class="t-c">4,012 waiting</span>
<span class="t-y">slow</span>  storage  1,204 ms
<span class="t-r">fail</span>  database db.shop.example:5432
<span class="t-g">worker@orders</span>:<span class="t-b">/app</span>$ <i class="cur"></i></div>`),
  settings: (o) => {
    const card = (i, l, c, end) => `<div class="card set">${ic(i, "lg mut")}<div class="col"><span>${l}</span>${c ? `<span class="cap mut">${c}</span>` : ""}</div><div class="end">${end}</div></div>`;
    const seg = (a, on) => `<span class="tg">${a.map((x) => `<span class="${x === on ? "on" : ""}">${x}</span>`).join("")}</span>`;
    const sel = (v) => `<span class="inp"><span class="ell grow">${v}</span>${ic("chevron-down")}</span>`;
    return shell("Settings", [t("Settings"), t("Services")], `<div class="page" style="flex-direction:row;gap:20px"><div class="col wide" style="width:10.5em;flex:none;gap:2px">${["Appearance", "Notifications", "Network", "This browser"].map((l, i) => `<div class="nav ${i ? "" : "on"}" style="background:none">${l}</div>`).join("")}</div>
      <div class="col grow" style="gap:20px"><span class="sub1 title3">Settings › Appearance</span>
        <div class="grp"><span class="strong">Look</span>${card("star", "Theme", "", sel(o.long ? LONG : "Byterygon"))}${card("window", "Colour scheme", "", seg(["System", "Light", "Dark"], "Light"))}${card("list", "Density", "Compact fits more rows", seg(["Comfortable", "Compact"], "Comfortable"))}</div>
        <div class="grp"><span class="strong">Notifications</span>${card("flash", "Sound on failure", "", '<i class="sw on"></i>')}${card("history", "Daily summary", "Sent at 08:00", '<i class="sw"></i>')}${card("lock-closed", "Send to email", "Managed by the administrator", '<i class="sw" style="opacity:.45"></i>')}</div></div></div>`);
  },
  form: (o) => `${S.table({ long: false })}<div class="scrim" style="display:block"><div class="sheetp"><header class="row" style="padding:14px 20px;border-bottom:1px solid var(--by-color-border-subtle)"><span class="sub1">Add service</span><button class="ib sp" tabindex="-1" aria-label="Close">${ic("dismiss")}</button></header>
    <div class="col grow" style="padding:16px 20px;gap:14px;overflow:hidden">
      <div class="fld"><span>Name</span><span class="inp"><span class="ell">${o.long ? LONG : "invoice-api"}</span></span></div>
      <div class="fld"><span>Address</span><span class="inp bad">invoices.shop.example:99999</span><span class="cap err">${ic("error-circle-f")}The port should be between 1 and 65535</span></div>
      <div class="fld"><span>Region</span><span class="inp"><span class="grow">eu-west-1</span>${ic("chevron-down")}</span></div>
      <div class="fld"><span>Sign-in</span><span class="row"><i class="rd on"></i>None<i class="rd" style="margin-inline-start:14px"></i>Password<i class="rd" style="margin-inline-start:14px"></i>Certificate</span></div>
      <span class="row"><i class="cb on">${ic("checkmark")}</i>Restart after a failure</span>
      <span class="row more">${ic("chevron-right")}Security</span><span class="row more">${ic("chevron-right")}Timeouts</span></div>
    <footer class="row" style="padding:12px 20px;border-top:1px solid var(--by-color-border-subtle);background:var(--by-color-bg-canvas)"><button class="btn sub" tabindex="-1">Test address</button><button class="btn sec sp" tabindex="-1">Cancel</button><button class="btn pri" tabindex="-1">Save</button></footer></div></div>`,
  delete: (o) => `${S.table({ long: false })}<div class="scrim"><div class="dlg" style="width:460px"><header><span class="sub1">Delete service ${o.long ? "orders-eu-…-long-01" : "mail-sender"}?</span></header><div class="body col" style="gap:12px"><p>${o.long ? `<span style="overflow-wrap:anywhere">${LONG}</span> stops` : "The service stops"} and its 3 saved versions are deleted. This cannot be undone.</p><div class="fld"><span>Type the name to confirm</span><span class="inp focus">mail-sender</span></div></div><footer><button class="btn sec" tabindex="-1">Cancel</button><button class="btn dan" tabindex="-1">Delete service</button></footer></div></div>`,
  states: (o) => shell("Databases", [t("Databases"), t("Orders")], `<div style="flex:1;display:flex;min-height:0">
    <div class="empty" style="border-inline-end:1px solid var(--by-color-border-subtle)">${ic("database")}<span class="strong">No databases added</span><button class="btn pri" tabindex="-1">Add database</button><button class="btn sec" tabindex="-1">Import list…</button></div>
    <div class="empty">${ic("plug-disconnected")}<span class="strong" style="overflow-wrap:anywhere">Unable to reach ${o.long ? LONG : "db.shop.example"}</span><span class="mut">Check that the server is running.</span><button class="btn sec" tabindex="-1">Try again</button><span class="row cap mut" style="gap:4px">${ic("chevron-down")}Details</span>
      <div class="alert bad cap" style="text-align:start;max-width:320px">${ic("error-circle-f", "c-bad")}<span class="mono" style="overflow-wrap:anywhere">connect ETIMEDOUT 10.0.0.5:5432</span></div></div></div>`),
  components: () => `<div class="page" style="overflow:auto;display:block"><div class="cmp">
    <section class="region"><span class="strong">Buttons</span><div class="row"><button class="btn pri">Save</button><button class="btn sec">Cancel</button><button class="btn sub">Reset</button><button class="btn dan">Delete</button></div><div class="row"><button class="btn sec" disabled>Not available</button><button class="ib" aria-label="Copy">${ic("copy")}</button><button class="ib" aria-label="Edit">${ic("edit")}</button><span class="lnk">Open report</span></div></section>
    <section class="region"><span class="strong">Fields</span><span class="inp">Bao Tran</span><span class="inp"><span class="ph grow">Region</span>${ic("chevron-down")}</span><span class="inp bad">99999</span><span class="cap err">${ic("error-circle-f")}The port should be between 1 and 65535</span></section>
    <section class="region"><span class="strong">Choices</span><div class="row"><i class="cb on">${ic("checkmark")}</i>Restart<i class="cb"></i>Notify</div><div class="row"><i class="rd on"></i>Daily<i class="rd"></i>Weekly</div><div class="row"><i class="sw on"></i>Sound<i class="sw"></i>Email</div><span class="tg" style="align-self:start"><span class="on">Day</span><span>Week</span><span>Month</span></span></section>
    <section class="region"><span class="strong">Status</span><div class="row">${Object.keys(STATE).map(badge).join("")}<span class="bdg inf">New</span><span class="bdg acc">12</span></div><div class="alert ok cap">${ic("checkmark-circle-f", "c-ok")}Report exported</div><div class="alert warn cap">${ic("warning-f", "c-warn")}The disk is 80 % full</div><div class="alert bad cap">${ic("error-circle-f", "c-bad")}Unable to send the report</div></section>
    <section class="region"><span class="strong">Tabs and progress</span><div class="tabs"><span class="tab on">Overview</span><span class="tab">Events</span><span class="tab">Settings</span></div><span>Exporting…</span><div class="prog"><i style="width:62%"></i></div><span class="cap mut">About 2 minutes left</span></section>
    <section class="region"><span class="strong">Menu</span><div class="pop menu" style="align-self:start"><span>${ic("open")}Open</span><span>${ic("copy")}Duplicate<span class="kbd sp">Ctrl D</span></span><hr><span class="c-bad">${ic("delete")}Delete</span></div></section>
    <section class="region"><span class="strong">Chart colours</span><div class="row cats" style="align-items:flex-end;gap:8px;flex-wrap:nowrap">${[70, 52, 61, 38, 45, 30, 24, 18].map((h, i) => `<i style="flex:1;height:${h}px;border-radius:var(--by-radius-sm) var(--by-radius-sm) 0 0;background:var(--by-chart-cat-${i + 1})"></i>`).join("")}</div></section>
    <section class="region sizes"><span class="strong">Text sizes</span><span class="sub1">Title</span><span class="sub2">Section title</span><span>Text in a paragraph</span><span class="cap mut">Secondary line</span><span class="mono">code 0123456789</span></section>
    <section class="region"><span class="strong">Code</span><div class="code" style="padding:8px 10px;border-radius:var(--by-radius-md);overflow:hidden">{ <span class="f">"name"</span>: <span class="s">"orders"</span>,\n  <span class="f">"replicas"</span>: <span class="n">4</span>,\n  <span class="f">"live"</span>: <span class="k">true</span> }</div></section>
  </div></div>`,
};
/** A sample drawn in a theme: `w` x `h` is its own size, `k` the scale it is shown at. */
const sample = (id, doc, mode, { w, h, k = 1, long = false, role = "" }) => {
  const d = derive(doc);
  return `<div class="smp" ${id === "components" ? "" : "inert"} data-role="${role}" data-t="${d.id}" data-theme="${mode}" data-density="${d.seeds.density}" style="width:${Math.round(w)}px;height:${Math.round(h)}px;transform:scale(${k})">${S[id]({ long })}</div>`;
};
</script>
