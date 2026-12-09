  // ---------- The aside (TimelinePane.tsx) and the hover card ----------
  const cpb = (what) => `<span class="cp" title="${at(t("Copy {what}", { what: t(what) }))}">${ic("copy")}</span>`;
  const fxIcon = (f) => `<span class="fx${f.tone === "warning" ? " warning" : ""}${f.how === "approx" ? " approx" : ""}">${ic("dismiss")}</span>`;
  // How a failure's time is known, in one line (the mark's ring or dot says the same).
  function whenText(run, f) {
    const time = clk(run.origin, f.at);
    if (f.how === "approx") return t("before {time}, when attempt {n} started", { time, n: f.attempt + 1 });
    if (f.how === "pending") return t("{time}, from the pending activity", { time });
    return time;
  }
  const evRow = (id, time, type, icon, tone = "") => `<div class="ev"><div class="ev-h">${ic("chevron-right", "sm")}<span class="mono muted">${id}</span>${ic(icon, "ev-ic " + tone)}<span>${type}</span><span class="flex"></span><span class="mono muted">${time}</span></div></div>`;
  const events = (rows) => `<div class="side-head"><h3 class="sec-t">${t("Events")} <span class="muted" style="font-weight: var(--by-font-weight-regular)">${rows.length}</span></h3></div><div class="evs">${rows.map((r) => evRow(...r)).join("")}</div>`;

  // The Failures section (new): one row per failure the history or the pending activity gives, the selected one open with its chain and Copy;
  // the attempts whose failure Temporal did not keep are said, not hidden.
  function failures(run, rows, { title = "Failures", open, gone = "" } = {}) {
    const body = rows.map((f) => {
      const isOpen = f.id === open;
      const head = f.attempt ? t("Attempt {n}", { n: f.attempt }) : f.wft ? t("Workflow task {n}", { n: f.wft }) : "";
      return `<div class="${isOpen ? "sel" : ""}"><div class="fh">${ic(isOpen ? "chevron-down" : "chevron-right", "sm")}${fxIcon(f)}<span class="w"><span>${head ? `${head} · ` : ""}<b>${ftype(f)}</b>: ${f.msg}</span><span class="s">${whenText(run, f)}${f.nonRetryable ? ` · ${t("non-retryable")}` : ""}</span></span></div>
        ${isOpen ? `<div class="fb"><pre class="code">${CHAIN[f.id]}</pre></div>` : ""}</div>`;
    }).join("");
    return `<div class="side-head"><h3 class="sec-t">${t(title)} <span class="muted" style="font-weight: var(--by-font-weight-regular)">${rows.length}</span><span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy")}</button></h3></div>
      <div class="fl">${body}${gone ? `<div><div class="fh">${ic("chevron-right", "sm")}<span class="gone">${gone}</span></div></div>` : ""}</div>`;
  }
  const note = (text) => `<p class="tl-note">${ic("info")}<span>${text}</span></p>`;
  function head(icon, cls, title, copyWhat, badge, ctx) {
    return `<div class="side-head"><h3 class="sec-t">${ic(icon, cls)}${title}${copyWhat ? cpb(copyWhat) : ""}${bdg(badge[0], t(badge[1]))}</h3><p class="ctx">${ctx}</p></div>`;
  }
  const kv = (rows) => `<dl class="kv">${rows.map(([k, v, mono]) => `<dt>${t(k)}</dt><dd${mono ? ' class="mono"' : ""}>${v}</dd>`).join("")}</dl>`;

  // The failure chains as the pane's CodeBlock shows them (fields of the history's failure, made up).
  const CHAIN = {
    f1: `ActivityFailure: ChargePayment (12), attempt 2 of 5
caused by: ApplicationError: PaymentGatewayError
  issuer unavailable (code 91)
  at chargeCard (payments/gateway.ts:118:17)
  at ChargePayment (payments/activities.ts:42:9)`,
    f2: `ApplicationError: SmtpTemporaryError
  421 4.7.0 too many connections from 10.20.4.17
  at sendMail (notify/smtp.ts:47:11)`,
    f3: `ActivityFailure: SendReceipt (18), attempt 3 of 3
caused by: ApplicationError: SmtpUnavailable (non-retryable)
  relay smtp-1.corp:587 refused the connection
  at sendMail (notify/smtp.ts:52:13)
  at SendReceipt (notify/activities.ts:88:5)`,
    f4: `ActivityFailure: ShipLabel (24), attempt 1 of 1
caused by: TimeoutFailure: START_TO_CLOSE
  the activity did not finish within 30 s
  last heartbeat: none`,
    f5: `ApplicationError: ConnectionError
  warehouse-api.corp:443: connection reset by peer
  at post (warehouse/client.ts:73:15)
  at NotifyWarehouse (warehouse/activities.ts:29:7)`,
    g1: `PanicError: runtime error: invalid memory address or nil pointer dereference
  refunds.RefundWorkflow
    refunds/workflow.go:64
  go.temporal.io/sdk/internal.(*workflowEnvironmentInterceptor).ExecuteWorkflow
    internal_workflow.go:612`,
    g2: `TimeoutFailure: START_TO_CLOSE
  workflow task 33 was not completed within 10 s
  worker refund-worker-7d9f@host-3`,
    g3: `TimeoutFailure: workflow run timeout 30 s
  audit-48190 (AuditWorkflow) did not close in time`,
    g4: `ChildWorkflowFailure: refund-48190 (RefundWorkflow) failed
caused by: ActivityFailure: IssueRefund (11), attempt 1 of 1
caused by: ApplicationError: RefundRejected (non-retryable)
  amount 129.00 EUR exceeds the captured 119.00 EUR
  at issueRefund (refunds/activities.ts:41:11)`,
    g5: `ChildWorkflowFailure: refund-48190 (RefundWorkflow) failed
caused by: ActivityFailure: IssueRefund (11), attempt 1 of 1
caused by: ApplicationError: RefundRejected (non-retryable)
  amount 129.00 EUR exceeds the captured 119.00 EUR
  at issueRefund (refunds/activities.ts:41:11)`,
    h1: `ApplicationError: RateLimited
  catalog-api.corp answered 429, retry after 30 s
  at fetchPage (catalog/client.ts:51:9)`,
    d23: `ActivityFailure: ImportBatch 23 (95), attempt 1 of 1
caused by: ApplicationError: DbPoolExhausted
  no connection in 30 s (pool pg-main, 20 of 20 in use)
  at withConnection (imports/db.ts:22:13)`,
  };
  const F = (run, id) => failsOf(run).find((f) => f.id === id);

  // What the aside shows for each selection.
  const PANES = {
    none: (run) => `<p class="hint">${t("Click a bar, diamond or pin, or select one and press Enter: its times, worker, failure and events show here.")}</p>
      ${note(t("{n} failures in this run. F8 goes to the next one, Shift+F8 to the one before; a click on a red mark opens it here.", { n: run.failures ?? failsOf(run).length }))}`,
    a18: (run, open = "f3") => {
      const o = RUNS.order;
      return `${head("error-circle", "bad", "SendReceipt · activity 18", "activity ID", ["bad", "Failed"], t("task queue {q} · attempt {a} of {m} · non-retryable", { q: "notifications", a: 3, m: 3 }))}
      ${kv([["Scheduled", clk(o.origin, 90.072), true], ["Started", `${clk(o.origin, 96.41)} · ${t("attempt {n}, waited {s}", { n: 3, s: "6.3 s" })}`, true], ["Failed", `${clk(o.origin, 101.902)} · ${t("ran {s}", { s: "5.5 s" })}`, true], ["Worker", `<span class="idcell"><span class="mono">notify-6c2a@host-2</span>${cpb("worker identity")}</span>`], ["Retry policy", t("{n} attempts · backoff 2 × from {s}", { n: 3, s: "1 s" })]])}
      ${failures(run, [F(o, "f2"), F(o, "f3")], { open, gone: t("Attempt 1 · its failure is not in the history") })}
      ${events([["18", clk(o.origin, 90.072), "ActivityTaskScheduled", "flash"], ["19", clk(o.origin, 96.41), "ActivityTaskStarted", "play"], ["20", clk(o.origin, 101.902), "ActivityTaskFailed", "error-circle", "bad"]])}`;
    },
    a24: (run) => {
      const o = RUNS.order;
      return `${head("warning", "warn", "ShipLabel · activity 24", "activity ID", ["warn", "Timed out"], t("task queue {q} · attempt {a} of {m} · start-to-close time-out", { q: "shipping", a: 1, m: 1 }))}
      ${kv([["Scheduled", clk(o.origin, 160.3), true], ["Started", `${clk(o.origin, 160.31)} · ${t("waited {s}", { s: "10 ms" })}`, true], ["Timed out", `${clk(o.origin, 190.31)} · ${t("ran {s}", { s: "30 s" })}`, true], ["Worker", `<span class="idcell"><span class="mono">ship-2b7e@host-4</span>${cpb("worker identity")}</span>`], ["Timeouts", t("start to close {s} · no heartbeat", { s: "30 s" })], ["Retry policy", t("{n} attempt", { n: 1 })]])}
      ${failures(run, [F(o, "f4")], { open: "f4" })}
      ${events([["24", clk(o.origin, 160.3), "ActivityTaskScheduled", "flash"], ["25", clk(o.origin, 160.31), "ActivityTaskStarted", "play"], ["26", clk(o.origin, 190.31), "ActivityTaskTimedOut", "warning"]])}`;
    },
    a30: (run) => {
      const o = RUNS.order;
      return `${head("flash", "", "NotifyWarehouse · activity 30", "activity ID", ["warn", "Retrying"], t("task queue {q} · attempt {a} of {m} · next attempt {time}", { q: "warehouse", a: 4, m: 10, time: clk(o.origin, 741.3, false) }))}
      ${kv([["Scheduled", clk(o.origin, 312.6), true], ["Last started", `${clk(o.origin, 696.2)} · ${t("attempt {n}", { n: 3 })}`, true], ["Attempt 3 ended", `${clk(o.origin, 701.3)} · ${t("ran {s}", { s: "5.1 s" })}`, true], ["Next attempt", `${clk(o.origin, 741.3)} · ${t("in {s}", { s: "10 s" })}`, true], ["Last worker", `<span class="idcell"><span class="mono">wh-91c0@host-1</span>${cpb("worker identity")}</span>`], ["Retry policy", t("{n} attempts · backoff 2 × from {s}", { n: 10, s: "5 s" })]])}
      ${failures(run, [F(o, "f5")], { title: "Last failure", open: "f5", gone: t("Attempts 1 and 2 · Temporal keeps only the last failure of an open activity") })}
      ${note(t("An activity that is retrying has nothing in the history yet: its attempt, last failure and the time that attempt ended come from the pending activity, refreshed with it."))}
      ${events([["30", clk(o.origin, 312.6), "ActivityTaskScheduled", "flash"]])}`;
    },
    a12: (run) => {
      const o = RUNS.order;
      return `${head("checkmark-circle", "ok", "ChargePayment · activity 12", "activity ID", ["ok", "Completed"], t("task queue {q} · completed on attempt {a} of {m}", { q: "payments", a: 3, m: 5 }))}
      ${kv([["Scheduled", clk(o.origin, 8.951), true], ["Started", `${clk(o.origin, 21.61)} · ${t("attempt {n}, waited {s}", { n: 3, s: "12.7 s" })}`, true], ["Completed", `${clk(o.origin, 24.02)} · ${t("ran {s}", { s: "2.4 s" })}`, true], ["Worker", `<span class="idcell"><span class="mono">pay-4f1d@host-2</span>${cpb("worker identity")}</span>`], ["Retry policy", t("{n} attempts · backoff 2 × from {s}", { n: 5, s: "2 s" })]])}
      ${failures(run, [F(o, "f1")], { title: "Failed before it completed", open: "f1", gone: t("Attempt 1 · its failure is not in the history") })}
      ${note(t("The history keeps the failure of the attempt before the last one, in ActivityTaskStarted, without a time of its own: the ring marks when the next attempt started."))}
      ${events([["12", clk(o.origin, 8.951), "ActivityTaskScheduled", "flash"], ["14", clk(o.origin, 21.61), "ActivityTaskStarted", "play"], ["15", clk(o.origin, 24.02), "ActivityTaskCompleted", "checkmark-circle", "ok"]])}`;
    },
    c26: (run) => {
      const r = RUNS.refund;
      return `${head("error-circle", "bad", "refund-48190 · child workflow 26", "workflow ID", ["bad", "Failed"], t("{type} · task queue {q}", { type: "RefundWorkflow", q: "refunds" }))}
      <button class="b sm" style="align-self: flex-start">${ic("window")}${t("Open {w}", { w: "refund-48190" })}</button>
      ${kv([["Initiated", clk(r.origin, 59.1), true], ["Started", `${clk(r.origin, 59.2)} · ${t("waited {s}", { s: "100 ms" })}`, true], ["Failed", `${clk(r.origin, 99.9)} · ${t("ran {s}", { s: "40.7 s" })}`, true], ["Run ID", '<span class="mono">3f0c7d2e-…-a1b9</span>']])}
      ${failures(run, [F(r, "g4")], { open: "g4" })}
      ${note(t("The chain is the one the child closed with; its own Timeline shows the activity where it began."))}
      ${events([["26", clk(r.origin, 59.1), "StartChildWorkflowExecutionInitiated", "branch-fork"], ["28", clk(r.origin, 59.2), "ChildWorkflowExecutionStarted", "play"], ["58", clk(r.origin, 99.9), "ChildWorkflowExecutionFailed", "error-circle", "bad"]])}`;
    },
    wft: (run) => {
      const r = RUNS.refund;
      return `${head("error-circle", "bad", t("Workflow task {n}", { n: 21 }), "", ["bad", "Failed"], t("task queue {q} · attempt {a}", { q: "orders", a: 1 }))}
      ${kv([["Scheduled", clk(r.origin, 31.2), true], ["Started", `${clk(r.origin, 31.21)} · ${t("waited {s}", { s: "10 ms" })}`, true], ["Failed", `${clk(r.origin, 31.38)} · ${t("ran {s}", { s: "170 ms" })}`, true], ["Cause", '<span class="mono">WorkflowWorkerUnhandledFailure</span>'], ["Worker", `<span class="idcell"><span class="mono">refund-worker-7d9f@host-3</span>${cpb("worker identity")}</span>`]])}
      ${failures(run, [F(r, "g1")], { open: "g1" })}
      ${note(t("Temporal writes only the first failure of a workflow task that keeps failing; the next attempts are counted in Pending until one completes. Here attempt 3 completed at {time}.", { time: clk(r.origin, 41.4, false) }))}
      ${events([["21", clk(r.origin, 31.2), "WorkflowTaskScheduled", "list"], ["22", clk(r.origin, 31.21), "WorkflowTaskStarted", "play"], ["23", clk(r.origin, 31.38), "WorkflowTaskFailed", "error-circle", "bad"]])}`;
    },
    wf: (run) => {
      const r = RUNS.refund;
      return `${head("error-circle", "bad", "order-48190 · workflow", "workflow ID", ["bad", "Failed"], t("{type} · task queue {q} · no retry policy", { type: "OrderWorkflow", q: "orders" }))}
      ${kv([["Started", clk(r.origin, 5.0), true], ["Failed", `${clk(r.origin, 100.2)} · ${t("ran {s}", { s: "1m 35s" })}`, true], ["Failures in the run", t("{n}, this one last", { n: 5 })]])}
      ${failures(run, [F(r, "g5")], { open: "g5" })}
      ${note(t("The workflow failed because refund-48190 failed 0.3 s earlier: Previous failure (Shift+F8) goes to it."))}
      ${events([["1", clk(r.origin, 5.0), "WorkflowExecutionStarted", "play"], ["61", clk(r.origin, 100.2), "WorkflowExecutionFailed", "error-circle", "bad"]])}`;
    },
    p1188: (run) => {
      const l = RUNS.long;
      return `${head("checkmark-circle", "ok", "SyncPage · activity 47 668", "activity ID", ["ok", "Completed"], t("task queue {q} · completed on attempt {a} of {m}", { q: "catalog", a: 2, m: 5 }))}
      ${kv([["Scheduled", clk(l.origin, 120), true], ["Started", `${clk(l.origin, 192)} · ${t("attempt {n}, waited {s}", { n: 2, s: "1m 12s" })}`, true], ["Completed", `${clk(l.origin, 236)} · ${t("ran {s}", { s: "44 s" })}`, true]])}
      ${failures(run, [F(l, "h1")], { title: "Failed before it completed", open: "h1" })}`;
    },
    d23: (run) => {
      const d = RUNS.dense;
      return `${head("error-circle", "bad", "ImportBatch 23 · activity 95", "activity ID", ["bad", "Failed"], t("task queue {q} · attempt {a} of {m}", { q: "imports", a: 1, m: 1 }))}
      ${kv([["Scheduled", clk(d.origin, 1.2), true], ["Failed", `${clk(d.origin, 32.98)} · ${t("ran {s}", { s: "31.7 s" })}`, true], ["Worker", '<span class="mono">import-5a3c@host-6</span>']])}
      ${failures(run, [F(d, "d23")], { open: "d23" })}`;
    },
    clean: () => `<p class="hint">${t("Click a bar, diamond or pin, or select one and press Enter: its times, worker, failure and events show here.")}</p>`,
  };

  // Hover cards: a Tooltip with rich content on a mark (the summary, its time, how the time is known, what a click does).
  function card(run, f) {
    const known = f.how === "approx"
      ? t("The history keeps no time of its own for this failure: it happened at least one retry interval before attempt {n} started, where the ring is.", { n: f.attempt + 1 })
      : f.how === "pending" ? t("From the pending activity: when attempt {n} ended.", { n: f.attempt }) : t("The time of the event that closed it.");
    const outcome = f.recovered ? t("Attempt {n} of {m} failed; attempt {k} completed.", { n: f.attempt, m: 5, k: f.attempt + 1 }) : f.retrying ? t("Attempt {n} of {m} failed; retrying.", { n: f.attempt, m: 10 }) : "";
    return `<div class="h">${ic(f.tone === "warning" ? "warning" : "error-circle")}${ftype(f)}</div><div class="msg">${f.msg}</div>
      <dl class="kv"><dt>${t("Item")}</dt><dd>${f.lane.label} · ${laneDetail(f.lane)}</dd>${outcome ? `<dt>${t("Attempt")}</dt><dd>${outcome}</dd>` : ""}<dt>${t("When")}</dt><dd class="mono">${f.how === "approx" ? `${t("before")} ` : ""}${clk(run.origin, f.at)}</dd></dl>
      <div class="ft">${known} ${t("Click for the chain and Copy.")}</div>`;
  }
  function clusterCard(run, fs) {
    return `<div class="h">${ic("error-circle")}${t("{n} failures", { n: fs.length })} · ${fs[0].lane.label}</div>
      ${fs.map((f) => `<div class="row"><span class="t">${f.how === "approx" ? `${t("before")} ` : ""}${clk(run.origin, f.at)}</span><span>${t("Attempt {n}", { n: f.attempt })} · <b>${ftype(f)}</b>: ${f.msg}</span></div>`).join("")}
      <div class="ft">${t("Too close to draw apart at this zoom. A click selects {item} and zooms in until its marks part.", { item: fs[0].lane.label })}</div>`;
  }
