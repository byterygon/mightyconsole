  // ---------- Data (examples, not anyone's real systems: the run of the approved temporal-timeline frame and four more) ----------
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging", n: 2 },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging", n: 0 },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure", n: 2 },
    { id: "docker", label: "Docker", slug: "docker", hex: "2496ED", cat: "Infrastructure", n: 4 },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents", n: 2 },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents", n: 0 },
  ];
  const CATS = ["Messaging", "Infrastructure", "Workflows and agents"];
  const byId = (id) => TOOLS.find((x) => x.id === id);
  const P = { bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" } };

  // ---------- Language: frames are written in English; t() gives Vietnamese when the sheet asks for it ----------
  let LANG = "en";
  const MISSING = new Set();
  const t = (s, vars) => {
    let out = s;
    if (LANG === "vi") { if (VI[s] !== undefined) out = VI[s]; else MISSING.add(s); }
    return vars ? out.replace(/\{(\w+)\}/g, (_, k) => vars[k]) : out;
  };
  const nf = (x, d = 0) => new Intl.NumberFormat(LANG === "vi" ? "vi-VN" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);

  // A clock time from a run's origin ("10:42:00") and seconds after it; ms adds the milliseconds.
  const clk = (origin, s, ms = true) => {
    const [h, m, sec] = origin.split(":").map(Number);
    const total = h * 3600 + m * 60 + sec + s;
    const p = (n, w = 2) => String(Math.floor(n)).padStart(w, "0");
    const base = `${p((total / 3600) % 24)}:${p((total % 3600) / 60)}:${p(total % 60)}`;
    return ms ? `${base}.${p(Math.round((total % 1) * 1000), 3)}` : base;
  };

  // A failure: where its mark goes (at, seconds), whether that time is the history's own (exact) or the
  // start of the next attempt (approx), its tone (danger, or warning for a time-out, as the bar), the
  // attempt, the one-line summary (type and message) and the chain the pane shows.
  // Item kinds and shapes follow history.ts: success / danger / warning / running bars, hatched retrying, dashed timers.
  const RUNS = {
    // order-48213: running, every activity failure kind. Seconds after 10:42:00; now is 10:54:11.
    order: {
      id: "order-48213", type: "OrderWorkflow", queue: "orders", origin: "10:42:00", now: 731, events: 214, total: 214, live: true,
      lanes: [
        { id: "wf", kind: "workflow", label: "order-48213", detail: "workflow", items: [{ s: 7.112, e: null, st: "running", cap: "Running · 12m 4s so far" }] },
        { id: "wft", kind: "workflowTask", label: "Workflow tasks", detail: "9 tasks", ticks: [7.11, 8.88, 24.05, 90.0, 101.95, 160.2, 190.4, 312.5, 701.4] },
        { id: "a30", kind: "activity", label: "NotifyWarehouse", detail: "activity 30", items: [{ s: 312.6, e: null, st: "hatched", cap: "Retrying · attempt 4 of 10 · 6m 59s so far" }],
          fails: [{ id: "f5", at: 701.3, how: "pending", attempt: 3, type: "ConnectionError", msg: "warehouse-api.corp:443: connection reset by peer", retrying: true }] },
        { id: "a24", kind: "activity", label: "ShipLabel", detail: "activity 24", items: [{ s: 160.3, e: 190.31, st: "warning", cap: "Timed out · 30 s" }],
          fails: [{ id: "f4", at: 190.31, how: "exact", tone: "warning", attempt: 1, type: "Timed out", msg: "start-to-close 30 s" }] },
        { id: "a18", kind: "activity", label: "SendReceipt", detail: "activity 18", items: [{ s: 90.072, e: 101.902, st: "danger", cap: "Failed · attempt 3 of 3 · 11.8 s" }],
          fails: [
            { id: "f2", at: 96.41, how: "approx", attempt: 2, type: "SmtpTemporaryError", msg: "421 4.7.0 too many connections from 10.20.4.17" },
            { id: "f3", at: 101.902, how: "exact", attempt: 3, type: "SmtpUnavailable", msg: "relay smtp-1.corp:587 refused the connection", nonRetryable: true },
          ] },
        { id: "m17", kind: "marker", label: "fraud-score", detail: "marker 17", pin: 90.071 },
        { id: "s13", kind: "signal", label: "customerConfirmed", detail: "signal 13", dia: 90.004 },
        { id: "t11", kind: "timer", label: "payment-window", detail: "timer 11", items: [{ s: 8.951, e: null, st: "dashed", cap: "30m · fires 11:12:08" }] },
        { id: "a12", kind: "activity", label: "ChargePayment", detail: "activity 12", items: [{ s: 8.951, e: 24.02, st: "success", cap: "Completed · attempt 3 · 15.1 s" }],
          fails: [{ id: "f1", at: 21.61, how: "approx", attempt: 2, type: "PaymentGatewayError", msg: "issuer unavailable (code 91)", recovered: true }] },
        { id: "a5", kind: "activity", label: "ReserveInventory", detail: "activity 5", items: [{ s: 7.189, e: 8.874, st: "success", cap: "1.67 s" }] },
      ],
      counts: { activities: 4, timers: 1, signals: 1, markers: 1, children: 0, updates: 0, tasks: 9 },
    },
    // order-48190: failed. A workflow task panicked, another timed out, one child failed, one timed out, then the workflow failed.
    refund: {
      id: "order-48190", type: "OrderWorkflow", queue: "orders", origin: "10:20:00", now: 105, events: 61, total: 61, live: false,
      lanes: [
        { id: "wf", kind: "workflow", label: "order-48190", detail: "workflow", items: [{ s: 5.0, e: 100.2, st: "danger", cap: "Failed · 1m 35s" }],
          fails: [{ id: "g5", at: 100.2, how: "exact", type: "ChildWorkflowFailure", msg: "refund-48190 (RefundWorkflow) failed" }] },
        { id: "wft", kind: "workflowTask", label: "Workflow tasks", detail: "8 tasks", ticks: [5.01, 5.9, 31.38, 41.4, 42.1, 58.0, 68.3, 99.95], tickSt: { 31.38: "danger", 58.0: "warning" },
          fails: [
            { id: "g1", at: 31.38, how: "exact", attempt: 1, type: "PanicError", msg: "runtime error: invalid memory address or nil pointer dereference", wft: 21 },
            { id: "g2", at: 58.0, how: "exact", tone: "warning", attempt: 1, type: "Timed out", msg: "start-to-close 10 s", wft: 33 },
          ] },
        { id: "c27", kind: "child", label: "audit-48190", detail: "child workflow 27", items: [{ s: 59.3, e: 89.3, st: "warning", cap: "Timed out · 30 s" }],
          fails: [{ id: "g3", at: 89.3, how: "exact", tone: "warning", type: "Timed out", msg: "workflow run timeout 30 s" }] },
        { id: "c26", kind: "child", label: "refund-48190", detail: "child workflow 26", items: [{ s: 59.1, e: 99.9, st: "danger", cap: "Failed · 40.8 s" }],
          fails: [{ id: "g4", at: 99.9, how: "exact", type: "RefundRejected", msg: "amount 129.00 EUR exceeds the captured 119.00 EUR", nonRetryable: true }] },
        { id: "a15", kind: "activity", label: "LookupCapture", detail: "activity 15", items: [{ s: 42.2, e: 43.0, st: "success", cap: "0.8 s" }] },
        { id: "a7", kind: "activity", label: "ValidateRefund", detail: "activity 7", items: [{ s: 6.0, e: 6.9, st: "success", cap: "0.9 s" }] },
      ],
      counts: { activities: 2, timers: 0, signals: 0, markers: 0, children: 2, updates: 0, tasks: 8 },
    },
    // catalog-sync-2026-12: running since 6 December; the newest 1,000 of 48,213 events are loaded (09:31:10 to now, 10:54:11).
    long: {
      id: "catalog-sync-2026-12", type: "CatalogSyncWorkflow", queue: "catalog", origin: "09:31:00", now: 4991, events: 1000, total: 48213, live: true, partial: 10,
      lanes: [
        { id: "wf", kind: "workflow", label: "catalog-sync-2026-12", detail: "workflow", items: [{ s: -100, e: null, st: "running", cap: "Running · 3d 1h so far" }] },
        { id: "wft", kind: "workflowTask", label: "Workflow tasks", detail: "212 tasks", ticks: [80, 240, 610, 980, 1400, 1850, 2300, 2810, 3300, 3720, 4150, 4600, 4980] },
        { id: "p1192", kind: "activity", label: "SyncPage", detail: "activity 47 851", items: [{ s: 520, e: 610, st: "success", cap: "1m 30s" }] },
        { id: "p1191", kind: "activity", label: "SyncPage", detail: "activity 47 803", items: [{ s: 420, e: 515, st: "success", cap: "1m 35s" }] },
        { id: "p1190", kind: "activity", label: "SyncPage", detail: "activity 47 760", items: [{ s: 330, e: 418, st: "success", cap: "1m 28s" }],
          fails: [{ id: "h2", at: 371, how: "approx", attempt: 1, type: "RateLimited", msg: "catalog-api.corp answered 429, retry after 30 s", recovered: true }] },
        { id: "p1189", kind: "activity", label: "SyncPage", detail: "activity 47 712", items: [{ s: 240, e: 326, st: "success", cap: "1m 26s" }] },
        { id: "p1188", kind: "activity", label: "SyncPage", detail: "activity 47 668", items: [{ s: 120, e: 236, st: "success", cap: "1m 56s" }],
          fails: [{ id: "h1", at: 192, how: "approx", attempt: 1, type: "RateLimited", msg: "catalog-api.corp answered 429, retry after 30 s", recovered: true }] },
        { id: "p1187", kind: "activity", label: "SyncPage", detail: "activity 47 621", items: [{ s: 20, e: 116, st: "success", cap: "1m 36s" }] },
      ],
      // Lanes above these (newer) are scrolled out of view; the counter knows all 7 loaded failures.
      above: 6, failures: 7,
      counts: { activities: 196, timers: 0, signals: 0, markers: 0, children: 0, updates: 0, tasks: 212 },
    },
    // price-import-1207: a fan-out of 24 imports; 18 failed within 1.8 s when the database pool ran out.
    dense: {
      id: "price-import-1207", type: "PriceImportWorkflow", queue: "imports", origin: "10:05:00", now: 70, events: 131, total: 131, live: true,
      lanes: [
        { id: "wf", kind: "workflow", label: "price-import-1207", detail: "workflow", items: [{ s: 0.2, e: null, st: "running", cap: "Running · 1m 10s so far" }] },
        { id: "wft", kind: "workflowTask", label: "Workflow tasks", detail: "21 tasks", ticks: [0.2, 1.3, 31.4, 31.9, 32.4, 33.1, 34.0, 41.2, 52.8] },
        ...[["24", 1.25, null], ["23", 1.2, 32.98], ["22", 1.15, 32.91], ["21", 1.1, null], ["20", 1.05, 32.7], ["19", 1.0, 32.66], ["18", 0.95, 32.4], ["17", 0.9, 32.31], ["16", 0.85, null], ["15", 0.8, 32.05]].map(([n, s, f]) => ({
          id: `b${n}`, kind: "activity", label: `ImportBatch ${n}`, detail: `activity ${Number(n) * 4 + 3}`,
          items: [f ? { s, e: f, st: "danger", cap: "Failed · 31 s" } : { s, e: 52.6 - Number(n) * 0.3, st: "success", cap: "45 s" }],
          ...(f ? { fails: [{ id: `d${n}`, at: f, how: "exact", attempt: 1, type: "DbPoolExhausted", msg: "no connection in 30 s (pool pg-main, 20 of 20 in use)" }] } : {}),
        })),
      ],
      below: 14, failures: 18, firstFail: 31.2, lastFail: 33.0,
      counts: { activities: 24, timers: 0, signals: 0, markers: 0, children: 0, updates: 0, tasks: 21 },
    },
    // order-48214: completed with no failure.
    clean: {
      id: "order-48214", type: "OrderWorkflow", queue: "orders", origin: "10:44:00", now: 40, events: 38, total: 38, live: false,
      lanes: [
        { id: "wf", kind: "workflow", label: "order-48214", detail: "workflow", items: [{ s: 2.0, e: 33.4, st: "success", cap: "Completed · 31.4 s" }] },
        { id: "wft", kind: "workflowTask", label: "Workflow tasks", detail: "5 tasks", ticks: [2.0, 3.1, 9.8, 21.7, 33.3] },
        { id: "a18", kind: "activity", label: "SendReceipt", detail: "activity 18", items: [{ s: 21.75, e: 33.2, st: "success", cap: "11.5 s" }] },
        { id: "a12", kind: "activity", label: "ChargePayment", detail: "activity 12", items: [{ s: 9.85, e: 21.6, st: "success", cap: "11.8 s" }] },
        { id: "a5", kind: "activity", label: "ReserveInventory", detail: "activity 5", items: [{ s: 3.15, e: 9.7, st: "success", cap: "6.6 s" }] },
      ],
      counts: { activities: 3, timers: 0, signals: 0, markers: 0, children: 0, updates: 0, tasks: 5 },
    },
  };
  // Every failure of a run in time order: the counter and previous/next go by time, left to right on the axis.
  const failsOf = (run) => run.lanes.flatMap((l) => (l.fails ?? []).map((f) => ({ ...f, lane: l }))).sort((a, b) => a.at - b.at);
