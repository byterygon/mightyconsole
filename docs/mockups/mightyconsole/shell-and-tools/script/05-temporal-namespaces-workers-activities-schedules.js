  // ---------- Temporal: namespaces, workers, activities, schedules and the create sheets ----------
  const fld = (label, control, { hint = "", req = false, full = false } = {}) => `<div class="field${full ? " full" : ""}"><label>${label}${req ? ' <span class="req">*</span>' : ""}</label>${control}${hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
  const inp = (val, { mono = false, ph = false, icon = "", after = "" } = {}) => `<div class="in${ph ? "" : " val"}${mono ? " mono" : ""}">${icon ? ic(icon) : ""}<span class="t">${val}</span>${after}</div>`;
  const dd = (val) => inp(val, { after: ic("chevron-down", "sm") });
  const chk = (label, on) => `<span class="check"><span class="box${on ? " on" : ""}">${on ? ic("checkmark") : ""}</span>${label}</span>`;
  const fsec = (title, open, desc, body = "") => `<div class="fsec"><h4 class="fsec-t">${ic(open ? "chevron-down" : "chevron-right", "sm")}${title}<span class="d">${desc}</span></h4>${open ? body : ""}</div>`;
  const sheet = (title, sub, body, primary, extra = "") => `<div class="scrim"></div><div class="drw" role="dialog" aria-modal="true" aria-label="${title}">
      <div class="sheet-h"><div class="pg-titles"><h2 class="pg-title">${title}</h2><p class="pg-sub">${sub}</p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="sheet-b">${body}</div>
      <div class="sheet-f">${extra}<span class="flex"></span><button class="b">Cancel</button><button class="b primary">${primary}</button></div>
    </div>`;
  const code = (s) => monaco(s.split("\n"), { cur: 0, tag: "JSON", style: "min-height: 88px" });

  const NS = [
    ["orders", "Registered", "30 days", "Orders, payments hand-off", "6", true],
    ["payments", "Registered", "90 days", "Card and bank payments", "3"],
    ["default", "Registered", "3 days", "", "0"],
  ];
  function temporalNamespaces() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Namespaces</h2><p class="pg-sub">prod-cluster · 3 namespaces · server 1.28.1</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button></div></div>
      <div class="pg-region">
        <div class="split">
          <div class="main"><div class="tbl-wrap"><table class="tbl" aria-label="Namespaces"><thead><tr><th>Name</th><th>State</th><th>Retention</th><th>Description</th><th class="r">Custom attributes</th></tr></thead>
          <tbody>${NS.map((n) => `<tr${n[5] ? ' class="sel"' : ""}><td><span class="idcell"><span class="lnk">${n[0]}</span>${n[5] ? cp("Copy namespace", true) : ""}</span></td><td>${bdg("ok", n[1])}</td><td>${n[2]}</td><td class="muted">${n[3] || "—"}</td><td class="r">${n[4]}</td></tr>`).join("")}</tbody></table></div></div>
          <aside class="side" style="width: 420px" aria-label="Namespace orders">
            <div class="side-head"><h3 class="sec-t">orders ${cp("Copy namespace")}</h3><p class="pg-sub">ID <span class="mono">6a1f0c3e-…-9b72</span> · active cluster primary</p></div>
            <dl class="kv"><dt>Retention</dt><dd>30 days</dd><dt>History archival</dt><dd class="muted">Disabled</dd><dt>Visibility archival</dt><dd class="muted">Disabled</dd><dt>Owner</dt><dd>orders-team</dd><dt>Global</dt><dd>No, one cluster</dd></dl>
            <div class="side-head"><h3 class="sec-t">Search attributes</h3><p class="pg-sub">What the query bar suggests in this namespace</p></div>
            <table class="tbl" aria-label="Search attributes" style="margin-inline: calc(-1 * var(--by-space-inset-lg)); width: calc(100% + 2 * var(--by-space-inset-lg))"><thead><tr><th>Name</th><th>Type</th><th>Kind</th></tr></thead><tbody>
              ${[["ExternalOrderId", "Keyword", "custom"], ["CustomerTier", "Keyword", "custom"], ["OrderTotal", "Double", "custom"], ["Region", "Keyword", "custom"], ["WorkflowType", "Keyword", "built-in"], ["ExecutionStatus", "Keyword", "built-in"]].map((a) => `<tr><td class="mono">${a[0]}</td><td>${a[1]}</td><td class="muted">${a[2]}</td></tr>`).join("")}
            </tbody></table>
            <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b">${ic("flow")}Workflows</button><button class="b">${ic("server")}Workers</button><button class="b">${ic("calendar-clock")}Schedules</button></div>
          </aside>
        </div>
      </div>
    </div>`;
  }
  const WK = [
    ["orders-7f9c@host-3", "orders", "Workflow, activity", "2.4.0 · build 8c1e2a", "2 s ago", "41 / s", "ok"],
    ["orders-3b2d@host-4", "orders", "Workflow, activity", "2.4.0 · build 8c1e2a", "1 s ago", "38 / s", "ok"],
    ["payments-5d8b@host-7", "payments", "Activity", "1.9.2 · build 04f7d1", "3 s ago", "12 / s", "ok"],
    ["payments-a1e0@host-8", "payments", "Activity", "1.9.1 · build e93b55", "4 min ago", "0 / s", "warn"],
    ["inventory-01@host-2", "inventory", "Workflow, activity", "3.0.0 · build 77a0c4", "2 s ago", "6 / s", "ok"],
    ["shipping-9c4f@host-5", "shipping", "Workflow", "1.2.0 · build 1d2e3f", "5 s ago", "3 / s", "ok"],
    ["shipping-2a7e@host-6", "shipping", "Activity", "1.2.0 · build 1d2e3f", "2 s ago", "2 / s", "ok"],
  ];
  function temporalWorkers() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Workers</h2><p class="pg-sub">prod-cluster · namespace <b>orders</b> · 7 workers polling 4 task queues · 1 idle for 4 min</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button></div></div>
      <div class="pg-bar">${sel("Task queue: All", 200)}${sel("Type: Any", 160)}<div class="in" style="flex: 1">${ic("search")}<span class="t">Filter by identity or build</span></div>${chk("Group by task queue", false)}</div>
      <div class="pg-region">
        <div class="tbl-wrap"><table class="tbl" aria-label="Workers"><thead><tr><th>Identity</th><th>Task queue</th><th>Polls for</th><th>Version</th><th>Last poll</th><th class="r">Tasks</th></tr></thead>
        <tbody>${WK.map((w, i) => `<tr${i === 0 ? ' class="hov"' : ""}><td><span class="idcell"><span class="dot${w[6] === "warn" ? " warn" : ""}"></span><span class="mono">${w[0]}</span>${i === 0 ? cp("Copy identity", true) : ""}</span></td><td class="lnk">${w[1]}</td><td>${w[2]}</td><td class="mono muted">${w[3]}</td><td>${w[4]}</td><td class="r">${w[5]}</td></tr>`).join("")}</tbody></table></div>
        <div class="pg-foot"><span>From the pollers of each task queue (DescribeTaskQueue), refreshed every 10 s while this tab is open. A worker that stops polling for 5 min turns amber, then drops off.</span></div>
      </div>
    </div>`;
  }
  const SCH = [
    ["nightly-inventory-sync", "InventorySync", "Every day at 02:00 Europe/Berlin", false, "19 Nov, 02:00", "18 Nov, 02:00 · Completed"],
    ["hourly-payment-retry", "PaymentRetry", "Every hour at :15", false, "18 Nov, 11:15", "18 Nov, 10:15 · Completed"],
    ["weekly-report", "ReportWorkflow", "Mondays at 07:00 UTC", true, "—", "17 Nov, 07:00 · Failed"],
    ["abandoned-carts", "CartReminder", "Every 30 minutes", false, "18 Nov, 11:00", "18 Nov, 10:30 · Completed"],
  ];
  function temporalSchedules() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Schedules</h2><p class="pg-sub">prod-cluster · namespace <b>orders</b> · 6 schedules · 1 paused</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b primary">${ic("add")}Create schedule</button></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl" aria-label="Schedules"><thead><tr><th>Schedule ID</th><th>Workflow type</th><th>Spec</th><th>State</th><th>Next run</th><th>Last action</th></tr></thead>
        <tbody>${SCH.map((s) => `<tr><td class="lnk">${s[0]}</td><td>${s[1]}</td><td>${s[2]}</td><td>${s[3] ? bdg("warn", "Paused") : bdg("ok", "Active")}</td><td>${s[4]}</td><td class="muted">${s[5]}</td></tr>`).join("")}</tbody></table></div></div>
    </div>`;
  }
  function scheduleSheet() {
    return sheet("Create schedule", "Namespace orders · prod-cluster", `
      <div class="fgrid">
        ${fld("Schedule ID", inp("nightly-inventory-sync"), { req: true, hint: "Unique in the namespace; cannot change later." })}
        ${fld("Workflow type", inp("InventorySync", { after: ic("chevron-down", "sm") }), { req: true, hint: "Suggested from types seen in this namespace." })}
        ${fld("Task queue", inp("inventory", { after: ic("chevron-down", "sm") }), { req: true, hint: "1 worker polling" })}
        ${fld("Workflow ID", inp("inventory-sync-{{scheduledTime}}", { mono: true }), { hint: "Temporal appends the scheduled time." })}
      </div>
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}When</h4>
        <span class="segb" role="group" aria-label="Spec" style="align-self: flex-start"><span class="sel">Calendar</span><span>Interval</span><span>Cron</span></span>
        <div class="fgrid">
          ${fld("Runs", inp("Every day at 02:00"), { hint: "Or cron: <span class='mono'>0 2 * * *</span>" })}
          ${fld("Time zone", dd("Europe/Berlin"))}
        </div>
        <div class="preview"><b style="color: var(--by-color-fg-default)">Next 5 runs</b><span>Wed 19 Nov 2026, 02:00 CET · Thu 20 Nov, 02:00 · Fri 21 Nov, 02:00 · Sat 22 Nov, 02:00 · Sun 23 Nov, 02:00</span></div>
      </div>
      ${fsec("Input", true, "JSON, one payload per argument", code(`[ { <span class="k">"warehouses"</span>: [<span class="s">"BER-1"</span>, <span class="s">"HAM-2"</span>], <span class="k">"full"</span>: <span class="n">false</span> } ]`))}
      ${fsec("Policies", false, "overlap Skip · catch-up 1 min · pause on failure off · jitter none")}
      ${fsec("Workflow options", false, "timeouts, retry policy, memo, search attributes")}
      ${fsec("State", false, "start Active · no start or end time · notes")}`,
      `${ic("calendar-clock")}Create schedule`, `<button class="b subtle">${ic("code")}Show as JSON</button>`);
  }
  function startWorkflowSheet() {
    return sheet("Start workflow", "Namespace orders · prod-cluster", `
      <div class="fgrid">
        ${fld("Workflow type", inp("OrderWorkflow", { after: ic("chevron-down", "sm") }), { req: true, hint: "Suggested from types seen in this namespace; any name is accepted." })}
        ${fld("Task queue", inp("orders", { after: ic("chevron-down", "sm") }), { req: true, hint: `<span class="dot"></span> 2 workers polling` })}
        ${fld("Workflow ID", inp("order-48214", { mono: true, after: `<span class="cp" role="button" aria-label="New random ID" title="New random ID">${ic("arrow-reset")}</span>` }), { req: true, full: true, hint: "If a run with this ID is open: Fail (ID conflict policy). Reuse after close: allowed." })}
      </div>
      ${fsec("Input", true, "JSON, one payload per argument", code(`[
  { <span class="k">"orderId"</span>: <span class="s">"48214"</span>, <span class="k">"items"</span>: [ { <span class="k">"sku"</span>: <span class="s">"A-1009"</span>, <span class="k">"qty"</span>: <span class="n">2</span> } ],
    <span class="k">"customer"</span>: <span class="s">"c-2207"</span> }
]`))}
      ${fsec("Timeouts and retries", false, "execution none · run none · task 10 s · no retry")}
      ${fsec("ID policies", false, "reuse: allow duplicate · conflict: fail")}
      ${fsec("Memo and search attributes", false, "CustomerTier, Region…")}
      ${fsec("Start delay", false, "start now")}
      <div class="alert" style="border-color: var(--by-color-status-info-border); background: var(--by-color-status-info-bg)">${ic("info")}<div class="body"><span>This writes to <b>prod-cluster</b>. After the start: a toast with the new run ID (copy) and "Open workflow".</span></div></div>`,
      `${ic("play")}Start workflow`, `<button class="b subtle">${ic("code")}Copy as CLI command</button>`);
  }
  const ACT = [
    ["reindex-sku-a1009", "ReindexProduct", "Running", "10:44:10", "1 of 3", "search"],
    ["send-receipt-48212", "SendReceipt", "Completed", "10:43:30", "1", "notifications"],
    ["refund-48190", "RefundPayment", "Failed", "10:21:02", "5 of 5", "payments"],
    ["warm-cache-eu", "WarmCache", "Completed", "10:00:00", "1", "edge"],
  ];
  function temporalActivities() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Activities</h2><p class="pg-sub">prod-cluster · namespace <b>orders</b> · standalone activities, run without a workflow · 4 today</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b primary">${ic("flash")}Run activity</button></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl" aria-label="Standalone activities"><thead><tr><th>Activity ID</th><th>Type</th><th>Status</th><th>Started, today</th><th class="r">Attempt</th><th>Task queue</th></tr></thead>
        <tbody>${ACT.map((a) => `<tr><td class="lnk">${a[0]}</td><td>${a[1]}</td><td>${bdg(WF_BADGE[a[2]], a[2])}</td><td>${a[3]}</td><td class="r">${a[4]}</td><td class="lnk">${a[5]}</td></tr>`).join("")}</tbody></table></div></div>
    </div>`;
  }
  function activitySheet() {
    return sheet("Run activity", "Standalone activity · namespace orders · prod-cluster", `
      <div class="fgrid">
        ${fld("Activity type", inp("ReindexProduct", { after: ic("chevron-down", "sm") }), { req: true, hint: "Suggested from activity types seen in histories." })}
        ${fld("Task queue", inp("search", { after: ic("chevron-down", "sm") }), { req: true, hint: `<span class="dot"></span> 1 worker polls for activities` })}
        ${fld("Activity ID", inp("reindex-sku-a1010", { mono: true, after: `<span class="cp" role="button" aria-label="New random ID" title="New random ID">${ic("arrow-reset")}</span>` }), { req: true, full: true })}
      </div>
      ${fsec("Input", true, "JSON, one payload per argument", code(`[ { <span class="k">"sku"</span>: <span class="s">"A-1010"</span>, <span class="k">"locales"</span>: [<span class="s">"de"</span>, <span class="s">"en"</span>] } ]`))}
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}Timeouts<span class="d">at least one of the two</span></h4>
        <div class="fgrid">${fld("Start to close", inp("30s", { mono: true }), { hint: "One attempt" })}${fld("Schedule to close", inp("5m", { mono: true }), { hint: "All attempts" })}</div>
      </div>
      ${fsec("Retry policy", false, "initial 1 s · backoff 2 · max 3 attempts")}
      ${fsec("Heartbeat and ID policy", false, "no heartbeat timeout · reuse: allow duplicate")}
      <div class="alert">${ic("warning")}<div class="body"><span>Standalone activities need a server that supports them. On an older server this button is disabled and says why.</span></div></div>`,
      `${ic("flash")}Run activity`, `<button class="b subtle">${ic("code")}Copy as CLI command</button>`);
  }

  // Timeline (spec §9.3 "Workflow: Timeline"): lanes over time from the history, live while running.
  // Times are seconds after 10:42:00; the view shows 10:42:00 to 10:44:00, the run started at 10:42:07.112 and "now" is 10:54:11.
  function timelineSvg(W = 1332) {
    const labelW = W < 1100 ? 188 : 232, plotX = labelW + 16, plotW = W - plotX - 8, t0 = 0, t1 = 120;
    const x = (t) => plotX + ((Math.min(Math.max(t, t0), t1) - t0) / (t1 - t0)) * plotW;
    const axisH = 28, rowH = 36, top = axisH + 8;
    const rows = [
      { label: "order-48213", sub: "workflow", icon: "flow", kind: "wf", from: 7.112, to: 724, open: true },
      { label: "Workflow tasks", sub: "4 tasks", icon: "flow", kind: "ticks", at: [7.11, 8.88, 90.0, 101.95] },
      { label: "ReserveInventory", sub: "activity 5", icon: "flash", kind: "ok", from: 7.189, to: 8.874, text: "1.67 s" },
      { label: "ChargePayment", sub: "activity 12", icon: "flash", kind: "warn", from: 8.951, to: 724, open: true, text: "Retrying · attempt 3 of 5 · 12m 2s so far" },
      { label: "payment-window", sub: "timer 11", icon: "timer", kind: "timer", from: 8.951, to: 1808, open: true, text: "30m · fires 11:12:08" },
      { label: "customerConfirmed", sub: "signal 13", icon: "send", kind: "point", at: 90.004 },
      { label: "fraud-score", sub: "marker 17", icon: "tag", kind: "mark", at: 90.071 },
      { label: "SendReceipt", sub: "activity 18", icon: "flash", kind: "bad", from: 90.072, to: 101.902, text: "Failed · 11.8 s", sel: true },
    ];
    const H = top + rows.length * rowH + 8;
    let s = "";
    // Grid and axis
    for (let t = 0; t <= 120; t += 10) {
      const gx = x(t);
      s += `<line x1="${gx}" y1="${axisH}" x2="${gx}" y2="${H}" stroke="var(--by-color-border-subtle)"/>`;
      if (t % 20 === 0 && t < 120) s += `<text x="${gx + 4}" y="${axisH - 10}" fill="var(--by-color-fg-muted)">10:4${2 + Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}</text>`;
    }
    s += `<line x1="${plotX}" y1="${axisH}" x2="${plotX + plotW}" y2="${axisH}" stroke="var(--by-color-border-default)"/>`;
    // Rows
    rows.forEach((r, i) => {
      const y = top + i * rowH, cy = y + rowH / 2;
      if (r.sel) s += `<rect x="0" y="${y}" width="${W}" height="${rowH}" fill="var(--by-color-interactive-selected)"/>`;
      s += `<use href="#i-${r.icon}" x="4" y="${cy - 8}" width="16" height="16" fill="var(--by-color-fg-muted)"/>`;
      s += `<text x="28" y="${cy + 4}" fill="var(--by-color-fg-default)" font-weight="${r.kind === "wf" ? 600 : 400}">${r.label}</text>`;
      if (W >= 1100) s += `<text x="${labelW}" y="${cy + 4}" text-anchor="end" fill="var(--by-color-fg-muted)">${r.sub}</text>`;
      const tone = { wf: ["status-info-bg", "status-info-border"], ok: ["status-success-solid", "status-success-solid"], warn: ["status-warning-bg", "status-warning-border"], bad: ["status-danger-solid", "status-danger-solid"], timer: ["bg-inset", "border-strong"] }[r.kind];
      if (tone) {
        const bx = x(r.from), bw = Math.max(3, x(r.to) - bx), bh = r.kind === "wf" ? 20 : 16;
        s += `<rect x="${bx}" y="${cy - bh / 2}" width="${bw}" height="${bh}" rx="3" fill="var(--by-color-${tone[0]})" stroke="var(--by-color-${tone[1]})" ${r.kind === "timer" ? 'stroke-dasharray="4 3"' : ""} ${r.kind === "warn" ? 'style="fill: url(#hatch)"' : ""}/>`;
        if (r.sel) s += `<rect x="${bx - 3}" y="${cy - bh / 2 - 3}" width="${bw + 6}" height="${bh + 6}" rx="5" fill="none" stroke="var(--by-color-border-focus)" stroke-width="2"/>`;
        if (r.open) s += `<path d="M${plotX + plotW - 2} ${cy - 5} l6 5 l-6 5 z" fill="var(--by-color-fg-muted)"/>`;
        const label = r.kind === "wf" ? "Running · 12m 4s" : r.text;
        if (label) {
          const inside = bw > 150;
          s += `<text x="${inside ? bx + 8 : bx + bw + 8}" y="${cy + 4}" fill="${inside ? (r.kind === "bad" || r.kind === "ok" ? "var(--by-color-status-danger-solid-fg)" : "var(--by-color-fg-default)") : "var(--by-color-fg-muted)"}">${label}</text>`;
        }
      }
      if (r.kind === "ticks") r.at.forEach((t) => (s += `<rect x="${x(t) - 1}" y="${cy - 8}" width="3" height="16" rx="1" fill="var(--by-color-fg-subtle)"/>`));
      if (r.kind === "point") s += `<path d="M${x(r.at)} ${cy - 8} l8 8 l-8 8 l-8 -8 z" fill="var(--by-color-status-info-solid)"/><text x="${x(r.at) + 14}" y="${cy + 4}" fill="var(--by-color-fg-muted)">10:43:30.004 · 1 payload</text>`;
      if (r.kind === "mark") s += `<path d="M${x(r.at)} ${cy - 8} v16" stroke="var(--by-color-fg-default)" stroke-width="2"/><circle cx="${x(r.at)}" cy="${cy - 8}" r="3" fill="var(--by-color-fg-default)"/><text x="${x(r.at) + 10}" y="${cy + 4}" fill="var(--by-color-fg-muted)">SideEffect</text>`;
    });
    const defs = `<defs><pattern id="hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="8" height="8" fill="var(--by-color-status-warning-bg)"/><line x1="0" y1="0" x2="0" y2="8" stroke="var(--by-color-status-warning-border)" stroke-width="3"/></pattern></defs>`;
    return `<svg class="graph" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Timeline of order-48213 from 10:42:00 to 10:44:00">${defs}${s}</svg>`;
  }
  function timelineOverview(W = 1332) {
    // The whole run (10:42:07 to now, 12m 4s) with the visible window 10:42:00 to 10:44:00.
    const plotX = (W < 1100 ? 188 : 232) + 16, plotW = W - plotX - 8, span = 724;
    const x = (t) => plotX + (t / span) * plotW;
    let s = `<rect x="${plotX}" y="4" width="${plotW}" height="24" rx="4" fill="var(--by-color-bg-inset)"/>`;
    s += `<rect x="${x(7)}" y="12" width="${x(724) - x(7)}" height="8" rx="2" fill="var(--by-color-status-info-border)" opacity="0.6"/>`;
    [7, 9, 90, 102].forEach((t) => (s += `<rect x="${x(t)}" y="8" width="2" height="16" fill="var(--by-color-fg-subtle)"/>`));
    s += `<rect x="${x(0)}" y="2" width="${x(120) - x(0)}" height="28" rx="4" fill="var(--by-color-interactive-selected)" stroke="var(--by-color-accent-bg)" stroke-width="1.5"/>`;
    s += `<text x="4" y="21" fill="var(--by-color-fg-muted)">Whole run · 12m 4s</text>`;
    s += `<text x="${plotX + plotW - 4}" y="21" text-anchor="end" fill="var(--by-color-fg-muted)">now 10:54:11</text>`;
    return `<svg class="graph" viewBox="0 0 ${W} 32" width="100%" height="32" role="img" aria-label="Overview: visible window 10:42:00 to 10:44:00 of the whole run">${s}</svg>`;
  }
  function temporalTimeline() {
    const lanes = [["Activities", "3", true], ["Timers", "1", true], ["Signals", "1", true], ["Markers", "1", true], ["Child workflows", "3", true], ["Updates", "0"], ["Workflow tasks", "4", true]];
    const evRow = (id, t, type, icon, tone, open = false, body = "") => `<div class="ev${open ? " open" : ""}"><div class="ev-h">${ic(open ? "chevron-down" : "chevron-right", "sm")}<span class="mono muted">${id}</span>${ic(icon, "ev-ic " + tone)}<span>${type}</span><span class="flex"></span><span class="mono muted">${t}</span></div>${open ? `<div class="ev-b">${body}</div>` : ""}</div>`;
    return `<div class="pg">${wfHeader()}${wfTabs("Timeline")}
      <div class="sub-bar" style="flex-wrap: wrap; row-gap: var(--by-space-stack-sm)">
        <span class="segb" role="group" aria-label="Zoom"><span>Fit</span><span>−</span><span class="sel">2 min</span><span>+</span></span>
        <span class="segb" role="group" aria-label="Time"><span class="sel">Clock</span><span>Since start</span></span>
        <div class="chips" role="group" aria-label="Lanes">${lanes.map(([t, n, on]) => `<span class="chip${on ? " sel" : ""}${n === "0" ? " dis" : ""}">${t} <span class="n">${n}</span></span>`).join("")}</div>
        <span class="flex"></span>
        <span class="chip sel"><span class="dot"></span>Following</span>
      </div>
      <div class="split">
        <div class="main" style="padding: var(--by-space-stack-md) var(--by-space-inset-lg) 0; gap: var(--by-space-stack-sm)">
          ${timelineOverview(900)}
          ${timelineSvg(900)}
          <p class="pg-sub" style="white-space: normal">Click a bar, a diamond or a pin: its details open on the right, with its events. Arrow keys move between items.</p>
        </div>
        <aside class="side" style="width: 440px" aria-label="Activity 18, SendReceipt">
          <div class="side-head"><h3 class="sec-t">${ic("error-circle", "ev-ic bad")}SendReceipt · activity 18 ${cp("Copy activity ID")} ${bdg("bad", "Failed")}</h3><p class="pg-sub">task queue notifications · attempt 2 of 3 · non-retryable</p></div>
          <dl class="kv"><dt>Scheduled</dt><dd class="mono">10:43:30.072</dd><dt>Started</dt><dd class="mono">10:43:30.088 · waited 16 ms</dd><dt>Failed</dt><dd class="mono">10:43:41.902 · ran 11.8 s</dd><dt>Worker</dt><dd><span class="idcell"><span class="mono">notify-6c2a@host-2</span>${cp("Copy worker identity")}</span></dd><dt>Retry policy</dt><dd>3 attempts · backoff 2 × from 1 s</dd></dl>
          <div class="side-head"><h3 class="sec-t">Failure<span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}Copy</button></h3></div>
<pre class="code" style="white-space: pre-wrap">ApplicationError: SmtpUnavailable (non-retryable)
  relay smtp-1:587 refused the connection
  at sendMail (notify/smtp.ts:52:13)</pre>
          <div class="side-head"><h3 class="sec-t">Events <span class="muted" style="font-weight: var(--by-font-weight-regular)">3</span></h3></div>
          <div class="evs">
            ${evRow("18", "10:43:30.072", "ActivityTaskScheduled", "flash", "", true, `<dl class="kv"><dt>Input</dt><dd class="mono">{"orderId": "48213", "to": "ana@example.com"}</dd><dt>Timeouts</dt><dd>start-to-close 15 s</dd></dl>`)}
            ${evRow("19", "10:43:30.088", "ActivityTaskStarted", "play", "")}
            ${evRow("20", "10:43:41.902", "ActivityTaskFailed", "error-circle", "bad")}
          </div>
        </aside>
      </div>
    </div>`;
  }
