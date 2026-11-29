  // ---------- Screens ----------
  // A copy button (Fluent subtle icon button). `on` shows the hover state.
  const cp = (label, on = false) => `<span class="cp${on ? " on" : ""}" role="button" aria-label="${label}" title="${label}">${ic("copy")}</span>`;
  const sel = (txt, w) => `<div class="in val" style="width: ${w}px"><span class="t">${txt}</span>${ic("chevron-down", "sm")}</div>`;
  // Token pager (Temporal visibility: next-page tokens, no jump to page n).
  const tokenPager = (range, total, page) => `<div class="pager"><span>Rows per page</span><div class="in val">50 ${ic("chevron-down", "sm")}</div><span class="vsep"></span><span><b style="color: var(--by-color-fg-default)">${range}</b> of ${total}</span></div>
    <span class="flex"></span><div class="pager"><span>Page ${page}</span><button class="b ib" aria-label="First page" disabled>${ic("chevron-double-left", "sm")}</button><button class="b ib" aria-label="Previous page" disabled>${ic("chevron-left", "sm")}</button><button class="b ib" aria-label="Next page">${ic("chevron-right", "sm")}</button></div>`;
  // Numbered pager (offset APIs such as LangGraph threads.search with a count).
  const numPager = (range, total, pages, cur) => `<div class="pager"><span>Rows per page</span><div class="in val">50 ${ic("chevron-down", "sm")}</div><span class="vsep"></span><span><b style="color: var(--by-color-fg-default)">${range}</b> of ${total}</span></div>
    <span class="flex"></span><div class="pager"><button class="b ib" aria-label="Previous page">${ic("chevron-left", "sm")}</button>${pages.map((p) => (p === "…" ? '<span class="muted">…</span>' : `<span class="pg-n${p === cur ? " sel" : ""}">${p}</span>`)).join("")}<button class="b ib" aria-label="Next page">${ic("chevron-right", "sm")}</button></div>`;

  const WF = [
    ["order-48213", "4f9a2c1e", "OrderWorkflow", "Running", "10:42:07", "", "12m 4s", "orders", "214"],
    ["order-48212", "b71c09aa", "OrderWorkflow", "Completed", "10:41:55", "10:43:12", "1m 17s", "orders", "96"],
    ["payment-retry-9921", "0d3e5f21", "PaymentRetry", "Failed", "10:39:30", "10:40:02", "32s", "payments", "41"],
    ["order-48211", "e2a4b8c3", "OrderWorkflow", "Completed", "10:38:12", "10:39:40", "1m 28s", "orders", "102"],
    ["inventory-sync", "9c1f7d40", "InventorySync", "Running", "10:30:00", "", "24m 11s", "inventory", "1,402"],
    ["order-48210", "57de0b19", "OrderWorkflow", "Timed out", "10:12:44", "10:27:44", "15m 0s", "orders", "77"],
    ["shipment-7731", "aa09c3e7", "ShipmentWorkflow", "Completed", "10:05:19", "10:06:01", "42s", "shipping", "58"],
    ["order-48209", "3b8e2f60", "OrderWorkflow", "Canceled", "09:58:02", "10:01:30", "3m 28s", "orders", "64"],
    ["payment-retry-9920", "71fa4c0d", "PaymentRetry", "Completed", "09:51:47", "09:52:20", "33s", "payments", "39"],
    ["order-48208", "c45d1e92", "OrderWorkflow", "Terminated", "09:44:10", "09:50:00", "5m 50s", "orders", "121"],
    ["shipment-7730", "08b7a6f3", "ShipmentWorkflow", "Completed", "09:40:33", "09:41:19", "46s", "shipping", "61"],
    ["order-48207", "6e2c9b54", "OrderWorkflow", "Completed", "09:36:58", "09:38:21", "1m 23s", "orders", "99"],
    ["inventory-sync-0917", "d90a3e1b", "InventorySync", "Completed", "09:30:00", "09:47:12", "17m 12s", "inventory", "1,388"],
    ["order-48206", "2f7b5d08", "OrderWorkflow", "Completed", "09:29:14", "09:30:40", "1m 26s", "orders", "97"],
    ["payment-retry-9919", "a3c8e6f2", "PaymentRetry", "Failed", "09:22:05", "09:22:41", "36s", "payments", "44"],
  ];
  const WF_BADGE = { Running: "info", Completed: "ok", Failed: "bad", "Timed out": "warn", Canceled: "neu", Terminated: "bad" };
  // A Monaco editor (line numbers, current line, cursor) drawn with the editor token roles.
  const monaco = (lines, { cur = -1, tag = "", style = "", extra = "" } = {}) =>
    `<div class="mon" style="${style}"><div class="mon-g">${lines.map((_, i) => `<span>${i + 1}</span>`).join("")}</div><div class="mon-c">${lines.map((l, i) => `<div class="mon-l${i === cur ? " cur" : ""}">${l}</div>`).join("")}</div>${tag ? `<span class="mon-tag">${tag}</span>` : ""}${extra}</div>`;
  // Monaco's suggest widget with its details panel (here on the left, as Monaco flips it when the right has no room).
  function querySuggest() {
    const r = (icon, color, label, type, hi = false) => `<div class="r${hi ? " hi" : ""}" role="option"${hi ? ' aria-selected="true"' : ""}><span style="color: var(--by-syntax-${color})">${ic(icon)}</span><span>${label}</span><span class="t">${type}</span></div>`;
    return `<div class="msug" role="listbox" aria-label="Query suggestions" style="left: calc(var(--by-space-inset-lg) + 40px); top: calc(100% + 2px)">
      <div class="doc"><span><b class="mono">ExecutionStatus</b> · Keyword · built-in</span><span>The run's state. Values: <span class="mono">Running</span>, <span class="mono">Completed</span>, <span class="mono">Failed</span>, <span class="mono">Canceled</span>, <span class="mono">Terminated</span>, <span class="mono">ContinuedAsNew</span>, <span class="mono">TimedOut</span>.</span><span class="muted">Example: <span class="mono">ExecutionStatus = "Running"</span></span><span class="muted">From the namespace's search attributes. ${kbd("Ctrl+Space")} toggles details.</span></div>
      <div class="lst">
        ${r("tag", "identifier", "<b>Ex</b>ecutionStatus", "Keyword", true)}
        ${r("clock", "identifier", "<b>Ex</b>ecutionTime", "Datetime")}
        ${r("timer", "identifier", "<b>Ex</b>ecutionDuration", "Int")}
        ${r("tag", "type", "<b>Ex</b>ternalOrderId", "Keyword · custom")}
        ${r("history", "comment", "<b>Ex</b>ecutionStatus = \"Failed\" AND St…", "recent")}
        ${r("star", "keyword", "Slow orders", "saved")}
      </div>
    </div>`;
  }
  function temporalWorkflows(rows = 15, { suggest = false } = {}) {
    const q = suggest
      ? `<span class="q-attr">WorkflowType</span> <span class="q-op">=</span> <span class="q-str">"OrderWorkflow"</span> <span class="q-kw">AND</span> <span class="q-attr">Ex</span><span class="caret"></span>`
      : `<span class="q-attr">WorkflowType</span> <span class="q-op">=</span> <span class="q-str">"OrderWorkflow"</span> <span class="q-kw">AND</span> <span class="q-attr">StartTime</span> <span class="q-op">&gt;</span> <span class="q-str">"2026-11-18T00:00:00Z"</span>`;
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Workflows</h2><p class="pg-sub">prod-cluster · namespace <b>orders</b> · 1,284 workflows · 2 running</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b">${ic("star")}Save query</button></div>
      </div>
      <div class="pg-bar anchor">
        <div class="in val" style="width: 168px">${ic("folder")}<span class="t">orders</span>${ic("chevron-down", "sm")}</div>
        ${sel("Status: Any", 176)}
        <div class="in val mono${suggest ? " focus" : ""}" style="flex: 1; background: var(--by-editor-bg)">${ic("code-text")}<span class="t">${q}</span>${suggest ? '<span class="muted" style="font-family: var(--by-font-sans); font-size: var(--by-text-caption-1-size)">Monaco</span>' : ""}</div>
        <button class="b ib" aria-label="Columns" title="Columns">${ic("column-triple")}</button>
        <button class="b primary">${ic("play")}Run</button>
        ${suggest ? querySuggest() : ""}
      </div>
      <div class="pg-region">
        <div class="tbl-wrap"><table class="tbl" aria-label="Workflows"><thead><tr><th>Workflow ID</th><th>Status</th><th>Type</th><th>Start, today</th><th>Close</th><th class="r">Duration</th><th>Task queue</th><th class="r">History</th><th>Run ID</th></tr></thead>
        <tbody>${WF.slice(0, rows).map((w, i) => `<tr${i === 0 ? ' class="hov"' : ""}><td><span class="idcell"><span class="lnk">${w[0]}</span>${i === 0 ? cp("Copy workflow ID", true) : ""}</span></td><td>${bdg(WF_BADGE[w[3]], w[3])}</td><td>${w[2]}</td><td>${w[4]}</td><td>${w[5] ? w[5] : '<span class="muted">—</span>'}</td><td class="r">${w[6]}</td><td class="lnk">${w[7]}</td><td class="r">${w[8]}</td><td><span class="idcell"><span class="mono muted">${w[1]}</span>${i === 0 ? cp("Copy run ID") : ""}</span></td></tr>`).join("")}</tbody></table></div>
        <div class="pg-foot">${tokenPager("1–50", "1,284", 1)}</div>
      </div>
    </div>`;
  }
  function wfHeader() {
    return `<div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">order-48213 ${cp("Copy workflow ID")} ${bdg("info", "Running")}</h2><p class="pg-sub">OrderWorkflow · task queue <b>orders</b> · started 18 Nov 2026, 10:42:07 · running for 12m 4s</p></div>
        <div class="pg-actions"><button class="b">${ic("send")}Signal</button><button class="b">${ic("code")}Query</button><button class="b">${ic("dismiss")}Request cancellation</button><button class="b ib" aria-label="More actions: Reset, Terminate, Copy as JSON">${ic("more-horizontal")}</button></div>
      </div>
      <dl class="facts">
        <div><dt>Run ID</dt><dd><span class="idcell"><span class="mono">4f9a2c1e-77b0-4d3a-9e51-0c8a1f6b2d94</span>${cp("Copy run ID", true)}</span></dd></div>
        <div><dt>Namespace</dt><dd>orders</dd></div>
        <div><dt>History</dt><dd>214 events</dd></div>
        <div><dt>Pending</dt><dd>1 activity</dd></div>
        <div><dt>Parent</dt><dd><span class="lnk mono">checkout-9912</span></dd></div>
      </dl>`;
  }
  const wfTabs = (selTab) => `<div class="stabs" role="tablist">${[["Timeline"], ["History", "214"], ["Relations", "4"], ["Input and result"], ["Pending", "1"], ["Queries"], ["Stack trace"]].map(([t, n]) => `<span class="stab${t === selTab ? " sel" : ""}">${t}${n ? ` <span class="n">${n}</span>` : ""}</span>`).join("")}</div>`;
  function temporalWorkflow() {
    return `<div class="pg">${wfHeader()}${wfTabs("Pending")}
      <div class="split">
        <div class="main">
          <div class="sub-bar"><span class="sec-t">Activities</span><span class="muted">1 pending</span><span class="flex"></span><button class="b subtle sm">${ic("arrow-clockwise", "sm")}Refresh</button></div>
          <div class="tbl-wrap" style="flex: none"><table class="tbl" aria-label="Pending activities"><thead><tr><th>Activity</th><th>Type</th><th>State</th><th class="r">Attempt</th><th>Last failure</th><th>Next attempt</th></tr></thead>
          <tbody><tr class="sel"><td><span class="idcell"><span class="mono">12</span>${cp("Copy activity ID")}</span></td><td>ChargePayment</td><td>${bdg("warn", "Retrying")}</td><td class="r">3 of 5</td><td class="trunc">CardDeclined: issuer did not answer in 10s</td><td>in 4 s</td></tr></tbody></table></div>
          <div class="sub-bar" style="border-top: 0; margin-top: var(--by-space-stack-lg)"><span class="sec-t">Child workflows</span><span class="muted">None pending</span></div>
          <div class="sub-bar" style="border-top: 0"><span class="sec-t">Signals and updates</span><span class="muted">None pending</span></div>
        </div>
        <aside class="side" style="width: 440px" aria-label="Activity 12">
          <div class="side-head"><h3 class="sec-t">ChargePayment · activity 12 ${cp("Copy activity ID")}</h3><p class="pg-sub">Scheduled 10:42:08 · last started 10:46:40 · task queue payments</p></div>
          <dl class="kv"><dt>Attempt</dt><dd>3 of 5 · backoff 2 × from 1 s</dd><dt>Heartbeat</dt><dd class="muted">No heartbeat details</dd><dt>Last worker</dt><dd><span class="idcell"><span class="mono">payments-5d8b@host-7</span>${cp("Copy worker identity")}</span></dd></dl>
          <div class="side-head"><h3 class="sec-t">Last failure</h3><p class="pg-sub">CardDeclined: issuer did not answer in 10s</p></div>
<pre class="code">ApplicationError: CardDeclined
  at chargeCard (payments/card.ts:88:11)
  at ChargePayment (payments/activities.ts:41:5)
caused by: TimeoutError: issuer 10s
  at Issuer.authorize (lib/issuer.ts:120:9)</pre>
          <button class="b subtle sm" style="align-self: flex-start">${ic("copy", "sm")}Copy failure</button>
        </aside>
      </div>
      <div class="toast" role="status">${ic("checkmark-circle", "", true)}<span>Copied run ID <span class="mono">4f9a2c1e…</span></span></div>
    </div>`;
  }
  // History: [id, time, sinceStart, category, type, summary, extra]
  const HIST = [
    ["1", "10:42:07.112", "+0 ms", "wf", "WorkflowExecutionStarted", "OrderWorkflow · task queue orders · input 1 payload", ""],
    ["fold", "2–4", "", "", "Workflow task", "3 events · 76 ms · worker orders-7f9c@host-3", ""],
    ["5", "10:42:07.189", "+77 ms", "act", "ActivityTaskScheduled", "ReserveInventory", "→ 7"],
    ["7", "10:42:08.874", "+1.76 s", "ok", "ActivityTaskCompleted", "ReserveInventory · 1.67 s · result 1 payload", "← 5"],
    ["foldopen", "8–10", "", "", "Workflow task", "3 events · 75 ms · worker orders-7f9c@host-3", ""],
    ["8", "10:42:08.876", "+1.76 s", "wft", "WorkflowTaskScheduled", "task queue orders", "", 1],
    ["9", "10:42:08.902", "+1.79 s", "wft", "WorkflowTaskStarted", "orders-7f9c@host-3 · request 6e1d…", "", 1],
    ["10", "10:42:08.951", "+1.84 s", "wft", "WorkflowTaskCompleted", "49 ms · 2 commands", "", 1],
    ["11", "10:42:08.951", "+1.84 s", "timer", "TimerStarted", "payment-window · 30m · fires 11:12:08", ""],
    ["12", "10:42:08.951", "+1.84 s", "act", "ActivityTaskScheduled", "ChargePayment · pending, attempt 3 of 5", ""],
    ["13", "10:43:30.004", "+1m 22 s", "sig", "WorkflowExecutionSignaled", "customerConfirmed · 1 payload", ""],
    ["fold", "14–16", "", "", "Workflow task", "3 events · 61 ms", ""],
    ["18", "10:43:30.072", "+1m 23 s", "act", "ActivityTaskScheduled", "SendReceipt", "→ 20"],
    ["19", "10:43:30.088", "+1m 23 s", "act", "ActivityTaskStarted", "SendReceipt · attempt 2", "→ 20"],
    ["20", "10:43:41.902", "+1m 35 s", "bad", "ActivityTaskFailed", "SendReceipt · SmtpUnavailable · non-retryable", "← 18"],
  ];
  const EV_IC = { wft: ["flow", ""], wf: ["flow", ""], act: ["flash", ""], ok: ["checkmark-circle", "ok"], bad: ["error-circle", "bad"], timer: ["timer", ""], sig: ["send", "info"], marker: ["tag", ""] };
  function temporalHistory() {
    const chips = [["All", "214", true], ["Workflow", "9"], ["Activities", "182"], ["Timers", "4"], ["Signals", "3"], ["Markers", "16"], ["Child workflows", "0"], ["Updates", "0"]];
    return `<div class="pg">${wfHeader()}${wfTabs("History")}
      <div class="sub-bar">
        <div class="chips" role="group" aria-label="Category">${chips.map(([t, n, s]) => `<span class="chip${s ? " sel" : ""}${n === "0" ? " dis" : ""}">${t} <span class="n">${n}</span></span>`).join("")}</div>
        <span class="flex"></span>
        <div class="in" style="width: 200px; height: var(--by-size-control-sm)">${ic("search", "sm")}<span class="t">Find in events</span>${kbd("Ctrl+F")}</div>
        <div class="in" style="width: 112px; height: var(--by-size-control-sm)">${ic("number-symbol", "sm")}<span class="t">Go to</span></div>
        <span class="segb" role="group" aria-label="View"><span class="sel">Table</span><span>JSON</span></span>
        <button class="b ib" aria-label="Download history as JSON" title="Download history as JSON" style="width: var(--by-size-control-sm); height: var(--by-size-control-sm)">${ic("arrow-download", "sm")}</button>
      </div>
      <div class="split">
        <div class="main">
          <div class="tbl-wrap"><table class="tbl" aria-label="History events"><thead><tr><th class="r" style="width: 64px">ID</th><th>Time</th><th class="r">Since start</th><th>Event</th><th>Summary</th><th style="width: 64px">Pair</th></tr></thead>
          <tbody>${HIST.map((e) => {
            if (e[0] === "foldopen") return `<tr class="fold open"><td class="r">${ic("chevron-down", "sm")}</td><td colspan="2">Events ${e[1]}</td><td>${ic("flow", "ev-ic")}${e[4]}</td><td>${e[5]}</td><td></td></tr>`;
            if (e[0] === "fold") return `<tr class="fold"><td class="r">${ic("chevron-right", "sm")}</td><td colspan="2">Events ${e[1]}</td><td>${ic("flow", "ev-ic")}${e[4]}</td><td>${e[5]}</td><td></td></tr>`;
            const [icon, tone] = EV_IC[e[3]];
            return `<tr${e[0] === "20" ? ' class="fail"' : ""}${e[0] === "12" ? ' class="sel"' : ""}${e[7] ? ' class="kid"' : ""}><td class="r muted">${e[0]}</td><td class="mono">${e[1]}</td><td class="r muted">${e[2]}</td><td${e[7] ? ' class="ind"' : ""}>${ic(icon, "ev-ic " + tone)}${e[4]}</td><td class="muted trunc" style="max-width: 300px">${e[5]}</td><td class="lnk">${e[6]}</td></tr>`;
          }).join("")}</tbody></table></div>
          <div class="pg-foot"><span><span class="dot"></span> Following new events</span><span class="vsep"></span><span>Events 1–20 of 214, more load as you scroll</span><span class="flex"></span><span>Workflow tasks folded</span><button class="b subtle sm">${ic("eye-off", "sm")}Show all</button></div>
        </div>
        <aside class="side" style="width: 420px" aria-label="Event 12">
          <div class="side-head"><h3 class="sec-t">Event 12 · ActivityTaskScheduled ${cp("Copy event as JSON", true)}</h3><p class="pg-sub">18 Nov 2026, 10:42:08.951 · +1.84 s</p></div>
          <div class="chain"><span class="muted">Activity ChargePayment:</span><span class="lnk">Scheduled 12</span>${ic("arrow-right", "sm")}<span>Pending, attempt 3 of 5</span><span class="lnk">Open Pending</span></div>
          <div style="display: flex; align-items: center; gap: var(--by-space-inline-md)"><span class="segb" role="group" aria-label="Payloads"><span class="sel">Decoded</span><span>Raw</span></span><span class="flex"></span><span class="muted" style="font-size: var(--by-text-caption-1-size)">json/plain · 1 payload</span></div>
<pre class="code">{
  <span class="k">"activityId"</span>: <span class="s">"12"</span>,
  <span class="k">"activityType"</span>: { <span class="k">"name"</span>: <span class="s">"ChargePayment"</span> },
  <span class="k">"taskQueue"</span>: { <span class="k">"name"</span>: <span class="s">"payments"</span> },
  <span class="k">"input"</span>: [
    { <span class="k">"orderId"</span>: <span class="s">"48213"</span>,
      <span class="k">"amount"</span>: <span class="n">129.90</span>,
      <span class="k">"currency"</span>: <span class="s">"EUR"</span> }
  ],
  <span class="k">"startToCloseTimeout"</span>: <span class="s">"30s"</span>,
  <span class="k">"retryPolicy"</span>: {
    <span class="k">"backoffCoefficient"</span>: <span class="n">2</span>,
    <span class="k">"maximumAttempts"</span>: <span class="n">5</span>
  }
}</pre>
          <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b subtle sm">${ic("copy", "sm")}Copy input</button><button class="b subtle sm">${ic("copy", "sm")}Copy event</button></div>
        </aside>
      </div>
    </div>`;
  }
  const TH = [
    ["3f2a9c1e-5b7d-4e08-a1c2-9d6e4b8f7a10", "interrupted", "10:31", "10:44", '{"user": "ana", "channel": "email"}'],
    ["8c41d2f7-0e3a-4b95-b6d1-2a7f9c3e5d48", "busy", "10:40", "10:45", '{"user": "minh", "channel": "chat"}'],
    ["b9e07a35-6c1f-48d2-9a4b-e3f58c1d7206", "idle", "10:12", "10:20", '{"user": "lars", "channel": "chat"}'],
    ["14d6f8a2-93bc-4e71-8f05-c7a2d9e3b6f1", "idle", "09:58", "10:03", '{"user": "ana", "channel": "chat"}'],
    ["e7c3b915-2d8a-4f60-b4e9-61a0f7d2c835", "error", "09:41", "09:42", '{"user": "sofia", "channel": "email"}'],
    ["5a0f2c8d-71e4-4b39-9d62-b8c5e1a7f403", "idle", "09:30", "09:36", '{"user": "minh", "channel": "email"}'],
    ["c2b8e6d1-4f97-4a05-83c1-d9e2a6b7f058", "idle", "09:12", "09:15", '{"user": "kenji", "channel": "chat"}'],
    ["9d3a7f60-b215-4c8e-a7d4-03e9f1c6b582", "interrupted", "08:57", "09:05", '{"user": "lars", "channel": "email"}'],
    ["71e5c4b0-8a3d-4f26-9b17-e6d2a0f8c349", "idle", "08:40", "08:44", '{"user": "ana", "channel": "chat"}'],
    ["f04b9d2e-6c71-4a83-b5e0-2d8c7a1f9e63", "idle", "08:22", "08:29", '{"user": "sofia", "channel": "chat"}'],
    ["2e8d1c6a-9f04-4b73-a2e5-c1b7d9f3e840", "idle", "08:05", "08:11", '{"user": "kenji", "channel": "email"}'],
    ["a6f3e0b7-5d28-4c91-8e4a-7b2c0d9f1e56", "idle", "07:48", "07:50", '{"user": "minh", "channel": "chat"}'],
    ["6b1d7e93-0a4c-4f58-b2d6-e8c3a5f0d917", "idle", "07:31", "07:39", '{"user": "lars", "channel": "chat"}'],
  ];
  const TH_BADGE = { idle: ["neu", "Idle"], busy: ["info", "Busy"], interrupted: ["warn", "Interrupted"], error: ["bad", "Error"] };
  function rowMenu() {
    return `<div class="menu" role="menu" aria-label="Thread actions" style="right: var(--by-space-inset-lg); top: calc(100% - 4px)">
      <div class="mi hi" role="menuitem">${ic("copy", "sm")}<span>Copy thread ID</span><span class="d">Ctrl+C</span></div>
      <div class="mi" role="menuitem">${ic("braces", "sm")}<span>Copy metadata</span></div>
      <div class="mi" role="menuitem">${ic("code", "sm")}<span>Copy as JSON</span></div>
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("open", "sm")}<span>Open</span><span class="d">Enter</span></div>
      <div class="ms"></div>
      <div class="mi danger" role="menuitem">${ic("delete", "sm")}<span>Delete thread…</span><span class="d">Del</span></div>
    </div>`;
  }
  function langgraphThreads(rows = 13, { menu = false } = {}) {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Threads</h2><p class="pg-sub">agents-dev · 312 threads · 2 interrupted · 1 busy</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b primary">${ic("add")}New thread</button></div>
      </div>
      <div class="pg-bar">
        ${sel("Status: Any", 176)}
        <div class="in mono" style="flex: 1">${ic("braces")}<span class="t">Metadata, e.g. {"user": "ana"} · keys suggested from loaded threads</span></div>
        <button class="b">${ic("search")}Search</button>
        <button class="b subtle">${ic("options")}Advanced${ic("chevron-down", "sm")}</button>
      </div>
      <div class="pg-region">
        <div class="tbl-wrap"><table class="tbl" aria-label="Threads"><thead><tr><th>Thread ID</th><th>Status</th><th>Created</th><th>Updated</th><th>Metadata</th><th style="width: 48px"><span style="position:absolute;clip:rect(0 0 0 0)">Actions</span></th></tr></thead>
        <tbody>${TH.slice(0, rows).map((t, i) => `<tr${i === 0 ? ' class="hov"' : ""}><td><span class="idcell"><span class="lnk mono">${t[0]}</span>${i === 0 ? cp("Copy thread ID", true) : ""}</span></td><td>${bdg(...TH_BADGE[t[1]])}</td><td>18 Nov, ${t[2]}</td><td>18 Nov, ${t[3]}</td><td class="mono muted trunc">${esc(t[4])}</td><td class="anchor">${i === 0 ? `<button class="b ib" aria-label="Thread actions" style="${menu ? "background: var(--by-color-interactive-active)" : ""}">${ic("more-horizontal")}</button>${menu ? rowMenu() : ""}` : ""}</td></tr>`).join("")}</tbody></table></div>
        <div class="pg-foot">${numPager("1–50", "312", [1, 2, 3, "…", 7], 1)}</div>
      </div>
    </div>`;
  }
  function graph() {
    const nodes = [["__start__", 0], ["classify", 1], ["retrieve", 2], ["draft_reply", 3], ["human_review", 4], ["__end__", 5]];
    const w = 104, gap = 22, y = 18, h = 30;
    let s = "";
    nodes.forEach(([n, i]) => {
      const x = 4 + i * (w + gap);
      if (i) s += `<line x1="${x - gap}" y1="${y + h / 2}" x2="${x - 4}" y2="${y + h / 2}" stroke="var(--by-color-border-strong)" stroke-width="1.5"/><path d="M${x - 4} ${y + h / 2 - 4} L${x} ${y + h / 2} L${x - 4} ${y + h / 2 + 4} z" fill="var(--by-color-border-strong)"/>`;
      const active = n === "human_review", visited = i > 0 && i < 4, term = n.startsWith("__");
      s += `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${term ? 15 : 4}" fill="${active ? "var(--by-color-status-warning-bg)" : visited ? "var(--by-color-accent-subtle-bg)" : "var(--by-color-bg-surface)"}" stroke="${active ? "var(--by-color-status-warning-border)" : visited ? "var(--by-color-accent-bg)" : "var(--by-color-border-default)"}" stroke-width="${active ? 2 : 1}"/>`;
      s += `<text x="${x + w / 2}" y="${y + h / 2 + 4}" text-anchor="middle" fill="${term ? "var(--by-color-fg-muted)" : "var(--by-color-fg-default)"}">${n}</text>`;
    });
    // conditional edge back from human_review to draft_reply
    const xa = 4 + 4 * (w + gap) + w / 2, xb = 4 + 3 * (w + gap) + w / 2;
    s += `<path d="M${xa} ${y + h} C ${xa} ${y + h + 22}, ${xb} ${y + h + 22}, ${xb} ${y + h + 4}" fill="none" stroke="var(--by-color-border-strong)" stroke-dasharray="4 3" stroke-width="1.5"/>`;
    return `<svg class="graph" viewBox="0 0 ${6 * w + 5 * gap + 8} 80" width="100%" height="80" role="img" aria-label="Run graph: human_review is waiting">${s}</svg>`;
  }
  function langgraphThread() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title"><span class="mono" style="font-size: inherit">3f2a9c1e</span> ${cp("Copy thread ID")} ${bdg("warn", "Interrupted")}</h2><p class="pg-sub">Assistant <b>support-agent</b> · checkpoint <span class="mono">1ef7a0c2</span> ${cp("Copy checkpoint ID")} · 14 checkpoints · updated 2 minutes ago</p></div>
        <div class="pg-actions"><button class="b" disabled>${ic("stop")}Stop</button><button class="b ib" aria-label="More actions: Roll back, Delete thread">${ic("more-horizontal")}</button><button class="b primary">${ic("play")}Run</button></div>
      </div>
      <div class="stabs" role="tablist"><span class="stab sel">Run</span><span class="stab">State</span><span class="stab">History <span class="n">14</span></span></div>
      <div class="split">
        <div class="side" style="width: 440px; order: 0; border-inline-start: 0; border-inline-end: 1px solid var(--by-color-border-subtle)">
          <div class="field"><label>Assistant</label><div class="in val">${ic("board")}<span class="t">support-agent · graph support</span>${ic("chevron-down", "sm")}</div></div>
          <div class="field"><label>Input</label>
          ${monaco([
            "{",
            '  <span class="k">"messages"</span>: [',
            '    { <span class="k">"role"</span>: <span class="s">"human"</span>,',
            '      <span class="k">"content"</span>: <span class="s">"Charged twice"</span> }',
            "  ],",
            '  <span class="squig">"<span class="cursor"></span>"</span>',
            "}",
          ], { cur: 5, tag: "JSON · input schema", style: "min-height: 156px", extra: `<div class="msug" role="listbox" aria-label="Schema suggestions" style="left: 56px; top: 132px"><div class="lst" style="width: 300px">
            <div class="r hi"><span style="color: var(--by-syntax-identifier)">${ic("braces")}</span><span>customer_id</span><span class="t">string · required</span></div>
            <div class="r"><span style="color: var(--by-syntax-identifier)">${ic("braces")}</span><span>channel</span><span class="t">"email" | "chat"</span></div>
            <div class="r"><span style="color: var(--by-syntax-identifier)">${ic("braces")}</span><span>priority</span><span class="t">integer 1–5</span></div>
            <div class="r"><span style="color: var(--by-syntax-identifier)">${ic("braces")}</span><span>context</span><span class="t">object</span></div>
          </div></div>` })}
          <span class="hint" style="color: var(--by-color-status-danger-fg)">1 problem: missing property "customer_id" (required by support-agent's input schema)</span></div>
          <div class="collapsed-row">${ic("chevron-right")}<span><b style="color: var(--by-color-fg-default)">Advanced</b> · values, updates, messages · subgraphs off · no interrupts</span></div>
        </div>
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-lg); overflow: hidden">
          <div class="alert">${ic("warning")}<div class="body"><span><b>Waiting at human_review.</b> The graph asks: "Refund 129.90 EUR to the card ending 4417?"</span><span class="muted">Resume with a value, update the state and continue, or go to another node.</span></div><button class="b">Resume…</button></div>
          ${graph()}
          <div class="stabs" role="tablist" style="padding: 0; margin-top: calc(-1 * var(--by-space-stack-sm))"><span class="stab sel">Messages <span class="n">4</span></span><span class="stab">Events <span class="n">148</span></span></div>
          <div class="msgs">
            <div class="msg me"><span class="who">Human · 10:44:02</span><div class="txt">My order 48213 was charged twice.</div></div>
            <div class="msg"><span class="who">AI · classify · 10:44:03</span><div class="txt">Category: billing, duplicate charge. Looking up the payments for order 48213.</div></div>
            <div class="msg"><span class="who">Tool · lookup_payments · 10:44:04</span><div class="txt mono">2 captures of 129.90 EUR, 10:42:08 and 10:42:11, card •••• 4417</div></div>
            <div class="msg"><span class="who">AI · draft_reply · 10:44:06</span><div class="txt">I can see two charges of 129.90 EUR for order 48213. I've asked a colleague to approve a refund of the second charge.</div></div>
          </div>
        </div>
      </div>
    </div>`;
  }

