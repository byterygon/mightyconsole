  // ---------- Temporal: relations between workflows, schedule detail ----------
  function relationsGraph() {
    const W = 900, H = 430, NW = 236, NH = 58;
    const N = {
      root: { x: 16, y: 170, id: "checkout-9912", type: "CheckoutWorkflow", st: ["info", "Running"] },
      cur: { x: 322, y: 170, id: "order-48213", type: "OrderWorkflow", st: ["info", "Running"], cur: true },
      c1: { x: 640, y: 40, id: "fraud-check-48213", type: "FraudCheck", st: ["ok", "Completed"] },
      c2: { x: 640, y: 170, id: "payment-48213", type: "PaymentWorkflow", st: ["info", "Running"] },
      c3: { x: 640, y: 300, id: "receipt-48213", type: "ReceiptWorkflow", st: ["bad", "Failed"] },
      sig: { x: 322, y: 330, id: "support-ticket-771", type: "SupportTicket", st: ["info", "Running"] },
    };
    const tone = { ok: "status-success-solid", bad: "status-danger-solid", info: "status-info-solid" };
    const node = (n) => `<g><rect x="${n.x}" y="${n.y}" width="${NW}" height="${NH}" rx="6" style="fill: var(--by-color-${n.cur ? "accent-subtle-bg" : "bg-layer-alt"}); stroke: var(--by-color-${n.cur ? "accent-bg" : "border-default"}); stroke-width: ${n.cur ? 2 : 1}"/>
      <text x="${n.x + 12}" y="${n.y + 23}" style="font-family: var(--by-font-mono); fill: var(--by-color-${n.cur ? "accent-subtle-fg" : "fg-link"}); font-weight: 600">${n.id}</text>
      <circle cx="${n.x + 16}" cy="${n.y + 41}" r="4" style="fill: var(--by-color-${tone[n.st[0]]})"/>
      <text x="${n.x + 26}" y="${n.y + 45}" style="fill: var(--by-color-fg-muted)">${n.st[1]} · ${n.type}</text></g>`;
    const edge = (a, b, label, dashed = false) => {
      const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2, mx = (x1 + x2) / 2;
      return `<path d="M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2 - 6} ${y2}" style="fill: none; stroke: var(--by-color-border-strong); stroke-width: 1.5"/><path d="M${x2} ${y2} l-8 -4 v8 z" style="fill: var(--by-color-border-strong)"/>${label ? `<text x="${mx}" y="${(y1 + y2) / 2 - 6}" text-anchor="middle" style="fill: var(--by-color-fg-muted)">${label}</text>` : ""}`;
    };
    const s = N.sig, c = N.cur;
    const sigEdge = `<path d="M${s.x + NW / 2} ${s.y} V${c.y + NH + 6}" style="fill: none; stroke: var(--by-color-status-info-solid); stroke-width: 1.5; stroke-dasharray: 5 4"/><path d="M${s.x + NW / 2} ${c.y + NH} l-4 8 h8 z" style="fill: var(--by-color-status-info-solid)"/><text x="${s.x + NW / 2 - 10}" y="${(s.y + c.y + NH) / 2 + 4}" text-anchor="end" style="fill: var(--by-color-fg-muted)">signal customerConfirmed · 10:43:30</text>`;
    const heads = [["Parent", 16], ["This workflow", 322], ["Children", 640]].map(([t, x]) => `<text x="${x}" y="20" style="fill: var(--by-color-fg-muted); font-weight: 600">${t}</text>`).join("");
    return `<svg class="graph" viewBox="0 0 ${W} ${H}" width="100%" height="${H}" role="img" aria-label="Relations of order-48213: parent checkout-9912, three child workflows, a signal from support-ticket-771">${heads}${edge(N.root, N.cur, "child")}${edge(N.cur, N.c1)}${edge(N.cur, N.c2)}${edge(N.cur, N.c3)}${sigEdge}${Object.values(N).map(node).join("")}</svg>`;
  }
  function temporalRelations() {
    const rel = (id, type, st, extra) => `<div class="rel"><span class="idcell"><span class="lnk mono">${id}</span>${cp("Copy workflow ID")}</span>${bdg(st[0], st[1])}<span class="muted">${type}${extra ? ` · ${extra}` : ""}</span></div>`;
    return `<div class="pg">${wfHeader(true)}${wfTabs("Relations")}
      <div class="sub-bar">
        <span class="segb" role="group" aria-label="Scope"><span class="sel">Whole family</span><span>Direct only</span></span>
        <span class="check">${ic("checkmark", "sm")}Signals and cancels between workflows</span>
        <span class="flex"></span>
        <span class="muted">Root checkout-9912 · 6 workflows in 3 levels</span>
        <button class="b subtle sm">${ic("list", "sm")}List them in Workflows</button>
      </div>
      <div class="split">
        <div class="main" style="padding: var(--by-space-stack-md) var(--by-space-inset-lg); gap: var(--by-space-stack-sm)">
          ${relationsGraph()}
          <p class="pg-sub" style="white-space: normal">Solid arrows: parent to child. Dashed: a signal or cancel sent by another workflow. Click a box to see it on the right; double-click opens it in a tab.</p>
        </div>
        <aside class="side" style="width: 420px" aria-label="Relations">
          <div class="side-head"><h3 class="sec-t">Parent</h3></div>
          ${rel("checkout-9912", "CheckoutWorkflow", ["info", "Running"], "if it closes: Terminate this")}
          <div class="side-head"><h3 class="sec-t">Children <span class="muted" style="font-weight: var(--by-font-weight-regular)">3</span></h3></div>
          ${rel("fraud-check-48213", "FraudCheck", ["ok", "Completed"], "0.8 s")}
          ${rel("payment-48213", "PaymentWorkflow", ["info", "Running"], "12m")}
          ${rel("receipt-48213", "ReceiptWorkflow", ["bad", "Failed"], "SmtpUnavailable")}
          <div class="side-head"><h3 class="sec-t">Signals and cancels</h3></div>
          <dl class="kv"><dt>Received</dt><dd><span class="lnk mono">support-ticket-771</span> · customerConfirmed · event 13</dd><dt>Sent</dt><dd class="muted">None</dd></dl>
          <div class="side-head"><h3 class="sec-t">Runs</h3></div>
          <dl class="kv"><dt>This run</dt><dd>first run · not continued as new</dd><dt>Reset from</dt><dd class="muted">None</dd></dl>
        </aside>
      </div>
    </div>`;
  }
  function temporalScheduleDetail() {
    const runs = [
      ["19 Nov, 02:00", "—", "", "", "", "upcoming"],
      ["18 Nov, 02:00", "02:00:00.412", "nightly-inventory-sync-2026-11-18T01:00:00Z", "Completed", "4m 12s"],
      ["17 Nov, 02:00", "02:00:00.388", "nightly-inventory-sync-2026-11-17T01:00:00Z", "Completed", "4m 31s"],
      ["16 Nov, 02:00", "02:00:00.402", "nightly-inventory-sync-2026-11-16T01:00:00Z", "Failed", "1m 02s"],
      ["15 Nov, 02:00", "02:00:00.397", "nightly-inventory-sync-2026-11-15T01:00:00Z", "Completed", "3m 58s"],
      ["14 Nov, 02:00", "02:00:01.020", "nightly-inventory-sync-2026-11-14T01:00:00Z", "Completed", "4m 05s"],
      ["13 Nov, 02:00", "—", "", "Skipped", "overlap: previous run still running"],
      ["12 Nov, 02:00", "02:00:00.415", "nightly-inventory-sync-2026-11-12T01:00:00Z", "Completed", "9m 47s"],
    ];
    const B = { Completed: "ok", Failed: "bad", Skipped: "neu", Running: "info" };
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">nightly-inventory-sync ${cp("Copy schedule ID")} ${bdg("ok", "Active")}</h2><p class="pg-sub">Schedule · namespace <b>orders</b> · starts <b>InventorySync</b> on task queue <b>inventory</b> · created 2 Oct 2026, updated 12 Nov</p></div>
        <div class="pg-actions"><button class="b">${ic("play")}Trigger now</button><button class="b">${ic("pause")}Pause…</button><button class="b">${ic("code")}Edit</button><button class="b ib" aria-label="More actions: Backfill, Delete, Copy as JSON, Copy as CLI command">${ic("more-horizontal")}</button></div>
      </div>
      <dl class="facts">
        <div><dt>Runs</dt><dd>Every day at 02:00 · Europe/Berlin</dd></div><div><dt>Next run</dt><dd>19 Nov, 02:00 · in 15h 06m</dd></div><div><dt>Overlap</dt><dd>Skip</dd></div><div><dt>Catch-up window</dt><dd>1 hour</dd></div><div><dt>Pause on failure</dt><dd>No</dd></div><div><dt>Actions taken</dt><dd>48 · 1 skipped · 0 missed</dd></div>
      </dl>
      ${tabRow([["Runs", "48"], ["Upcoming"], ["Spec and action"], ["JSON"]], "Runs")}
      <div class="split">
        <div class="main">
          <div class="tbl-wrap"><table class="tbl" aria-label="Runs of the schedule"><thead><tr><th>Scheduled for</th><th>Started</th><th>Workflow ID</th><th>Status</th><th class="r">Duration</th></tr></thead><tbody>
            ${runs.map((r, i) => r[5] === "upcoming"
              ? `<tr class="fold"><td>${r[0]}</td><td colspan="4">${ic("clock", "sm")} Next run, in 15h 06m</td></tr>`
              : `<tr${i === 3 ? ' class="sel"' : ""}><td>${r[0]}</td><td class="mono muted">${r[1]}</td><td>${r[2] ? `<span class="idcell"><span class="lnk mono trunc" style="max-width: 250px; display: inline-block; vertical-align: middle">${r[2]}</span>${i === 1 ? cp("Copy workflow ID", true) : ""}</span>` : `<span class="muted">${r[4]}</span>`}</td><td>${bdg(B[r[3]], r[3])}</td><td class="r">${r[3] === "Skipped" ? "—" : r[4]}</td></tr>`).join("")}
          </tbody></table></div>
          <div class="pg-foot"><span>From the schedule's recent actions and a Workflows query on <span class="mono">TemporalScheduledById = 'nightly-inventory-sync'</span></span><span class="flex"></span><div class="pager"><span>Page 1 of 6</span><button class="b ib" aria-label="Previous page" disabled>${ic("chevron-left", "sm")}</button><button class="b ib" aria-label="Next page">${ic("chevron-right", "sm")}</button></div></div>
        </div>
        <aside class="side" style="width: 420px" aria-label="Spec and action">
          <div class="side-head"><h3 class="sec-t">Upcoming</h3><p class="pg-sub">Computed by the server (ListScheduleMatchingTimes)</p></div>
          <dl class="kv"><dt>Wed 19 Nov</dt><dd class="mono">02:00 CET</dd><dt>Thu 20 Nov</dt><dd class="mono">02:00 CET</dd><dt>Fri 21 Nov</dt><dd class="mono">02:00 CET</dd><dt>Sat 22 Nov</dt><dd class="mono">02:00 CET</dd><dt>Sun 23 Nov</dt><dd class="mono">02:00 CET</dd></dl>
          <div class="side-head"><h3 class="sec-t">Action</h3></div>
          <dl class="kv"><dt>Workflow</dt><dd>InventorySync</dd><dt>Task queue</dt><dd>inventory</dd><dt>Workflow ID</dt><dd class="mono">nightly-inventory-sync-{time}</dd><dt>Run timeout</dt><dd>30 min</dd></dl>
<pre class="code">{
  <span class="k">"warehouses"</span>: [<span class="s">"BER-1"</span>, <span class="s">"HAM-2"</span>],
  <span class="k">"fullScan"</span>: <span class="n">false</span>
}</pre>
          <div class="side-head"><h3 class="sec-t">Note</h3><p class="pg-sub" style="white-space: normal">Resumed after the 12 Nov maintenance.</p></div>
        </aside>
      </div>
    </div>`;
  }
