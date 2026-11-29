  // ---------- NATS (DOC-21 §6, TSK-85) on the messaging core (§5) ----------
  const NATS_TABS = ["Server", "Subscribe orders.>", "Publish", "ORDERS", "KV config", "Services"];
  const tabsNats = (selTitle) => NATS_TABS.map((t) => ({ tool: "nats", title: t, sel: t === selTitle, live: t === "Subscribe orders.>" }));
  const natsTree = (sel) =>
    [
      row(0, "edge-nats", { chev: "open", mark: "nats", status: "connected" }),
      row(1, "Server", { icon: "server", sel: sel === "server" }),
      row(1, "Subjects", { chev: "open", icon: "tag" }),
      row(2, "orders.>", { icon: "flash", sel: sel === "subscribe", meta: "live" }),
      row(2, "payments.*", { icon: "flash" }),
      row(2, "Subscribe to…", { icon: "add" }),
      row(1, "Streams", { chev: "open", icon: "database", meta: "3" }),
      row(2, "ORDERS", { chev: "open", icon: "database", sel: sel === "stream" }),
      row(3, "billing", { icon: "people-queue", sel: sel === "consumer" }),
      row(3, "shipping", { icon: "people-queue" }),
      row(2, "PAYMENTS", { chev: "closed", icon: "database" }),
      row(2, "AUDIT", { chev: "closed", icon: "database" }),
      row(1, "Key-Value", { chev: "open", icon: "braces", meta: "2" }),
      row(2, "config", { icon: "braces", sel: sel === "kv" }),
      row(2, "sessions", { icon: "braces" }),
      row(1, "Object Store", { chev: "closed", icon: "box", sel: sel === "obj" }),
      row(1, "Services", { icon: "plug-connected", sel: sel === "services", meta: "3" }),
      row(0, "lab-nats", { chev: "closed", mark: "nats", status: "off" }),
    ].join("");
  const natsFrame = (selTab, treeSel, body, overlay = "", rail = false) =>
    frame("", tabsNats(selTab), (rail ? railA("nats") : drawerA("nats") + connPane("nats", natsTree(treeSel))) + content(body), "nats", "edge-nats", overlay);
  const small = (html, w) => html.replace('class="in val"', `class="in val" style="height: var(--by-size-control-sm); width: ${w}px"`);
  const usage = (label, used, limit, pct, tone = "accent-bg") => sizeBar(label, `${used} / ${limit}`, pct, tone);

  const MSGS = [
    ["10:44:06.118", "orders.created", "", "214 B", '{"orderId": "48231", "total": 89.00, "currency": "EUR", "items": 3}'],
    ["10:44:06.102", "orders.paid", "", "188 B", '{"orderId": "48230", "paymentId": "pay_9fA2", "amount": 42.50}'],
    ["10:44:06.071", "orders.created", "", "209 B", '{"orderId": "48230", "total": 42.50, "currency": "EUR", "items": 1}'],
    ["10:44:05.990", "orders.shipped", "", "176 B", '{"orderId": "48213", "carrier": "DHL", "tracking": "JD0142…"}'],
    ["10:44:05.954", "orders.refund.requested", "_INBOX.k3Lx9", "251 B", '{"orderId": "48213", "amount": 129.90, "reason": "duplicate"}', true],
    ["10:44:05.913", "orders.created", "", "212 B", '{"orderId": "48229", "total": 15.00, "currency": "EUR", "items": 1}'],
    ["10:44:05.880", "orders.paid", "", "190 B", '{"orderId": "48228", "paymentId": "pay_7c1Q", "amount": 260.00}'],
    ["10:44:05.861", "orders.created", "", "1.2 MiB", "first 1 MiB · Load full payload"],
    ["10:44:05.801", "orders.paid", "", "96 B", "⚠ decode failed: not JSON (shown as hex)"],
    ["10:44:05.760", "orders.created", "", "211 B", '{"orderId": "48227", "total": 64.90, "currency": "EUR", "items": 2}'],
  ];
  const msgGrid = (cols, rows, selIdx = 4) => `<div class="tbl-wrap"><table class="tbl dense" aria-label="Messages"><thead><tr>${cols.map((c) => `<th${c.r ? ' class="r"' : ""}>${c.t}</th>`).join("")}</tr></thead><tbody>${rows
    .map((r, i) => `<tr${i === selIdx ? ' class="sel"' : ""}>${cols.map((c) => `<td class="${c.cls ?? ""}${c.r ? " r" : ""}">${c.get(r, i)}</td>`).join("")}</tr>`)
    .join("")}</tbody></table></div>`;
  const detailPane = (title, sub, tabSel = "Value") => `<div class="detail">
      <div class="sub-bar" style="border-bottom: 0"><span class="sec-t">${title}</span><span class="muted">${sub}</span><span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}Copy value</button><button class="b subtle sm">${ic("send", "sm")}Publish again…</button></div>
      ${tabRow([["Value"], ["Headers", "2"], ["Raw"], ["Metadata"]], tabSel).replace('class="stabs"', 'class="stabs" style="padding-top: 0"')}
      <div style="display: flex; gap: var(--by-space-inset-lg); padding: var(--by-space-inset-sm) var(--by-space-inset-lg); min-height: 0">
<pre class="code" style="flex: 1">{
  <span class="k">"orderId"</span>: <span class="s">"48213"</span>,
  <span class="k">"amount"</span>: <span class="n">129.90</span>,
  <span class="k">"reason"</span>: <span class="s">"duplicate"</span>,
  <span class="k">"requestedBy"</span>: <span class="s">"support-agent"</span>
}</pre>
        <dl class="kv" style="align-self: flex-start; min-width: 280px"><dt>Codec</dt><dd>json · auto</dd><dt>Reply to</dt><dd><span class="idcell"><span class="mono">_INBOX.k3Lx9</span>${cp("Copy reply subject")}</span></dd><dt>Headers</dt><dd class="mono">Nats-Msg-Id, traceparent</dd><dt>Size</dt><dd>251 B</dd></dl>
      </div>
    </div>`;
  const filterBar = (open = false) => `<div class="sub-bar" style="flex-wrap: wrap; row-gap: var(--by-space-stack-sm)">
      ${small(sel("Value: Auto · json", 180), 180)}
      <div class="in" style="width: 220px; height: var(--by-size-control-sm)">${ic("search", "sm")}<span class="t">Text in payload</span></div>
      <div class="in mono${open ? " val focus" : ""}" style="flex: 1; height: var(--by-size-control-sm); background: var(--by-editor-bg)">${ic("code-text", "sm")}<span class="t">${open ? '<span class="q-attr">.value.amount</span> <span class="q-op">&gt;</span> <span class="n" style="color: var(--by-syntax-number)">100</span>' : "jq, e.g. .value.amount > 100"}</span></div>
      <button class="b subtle sm">${ic("filter", "sm")}More filters${ic("chevron-down", "sm")}</button>
    </div>`;

  function natsSubscribe() {
    const cols = [
      { t: "Received", get: (r) => r[0], cls: "mono" },
      { t: "Subject", get: (r) => r[1], cls: "mono" },
      { t: "Reply", get: (r) => (r[2] ? `<span class="mono muted">${r[2]}</span>` : '<span class="muted">—</span>') },
      { t: "Size", get: (r) => r[3], r: true },
      { t: "Value", get: (r) => (r[4].startsWith("⚠") ? `<span style="color: var(--by-color-status-danger-fg)">${r[4]}</span>` : r[4].startsWith("first") ? `${bdg("warn", "truncated")} <span class="muted">${r[4]}</span>` : `<span class="mono muted">${esc(r[4])}</span>`), cls: "trunc" },
    ];
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Subscribe ${bdg("ok", "Live · 1,240 msg/s")}</h2><p class="pg-sub">edge-nats · <span class="mono">orders.&gt;</span>, <span class="mono">payments.*</span> · no queue group · 8,412 received · 3 dropped while paused</p></div>
        <div class="pg-actions"><button class="b">${ic("pause")}Pause</button><button class="b">${ic("stop")}Stop</button><button class="b subtle">${ic("dismiss")}Clear</button><button class="b ib" aria-label="More: Export, Copy selected">${ic("more-horizontal")}</button></div>
      </div>
      <div class="pg-bar">
        <div class="in val mono" style="flex: 1">${ic("tag")}<span class="t"><span class="chip">orders.&gt; ${ic("dismiss", "sm")}</span> <span class="chip">payments.* ${ic("dismiss", "sm")}</span> <span class="muted">Add a subject or pattern</span></span></div>
        <div class="in" style="width: 200px">${ic("people-queue")}<span class="t">Queue group (optional)</span></div>
      </div>
      <div class="pg-region">
        ${filterBar()}
        <div class="vsplit">
          <div style="position: relative; flex: 1; min-height: 0; display: flex; flex-direction: column">${msgGrid(cols, MSGS)}
            <span class="pill">${ic("arrow-down", "sm")}12 new messages</span></div>
          ${detailPane("orders.refund.requested", "10:44:05.954 · received")}
        </div>
        <div class="pg-foot"><span><span class="dot"></span> Showing the latest 10,000 of 8,412</span><span class="vsep"></span><span>scanned 8,412 · matched 8,412 · decode errors 1</span><span class="flex"></span><span>Core NATS cannot replay: messages before Start are not shown</span></div>
      </div>
    </div>`;
  }
  function natsPublish() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Publish</h2><p class="pg-sub">edge-nats · core NATS · max payload 1 MiB</p></div>
        <div class="pg-actions"><span class="segb" style="height: var(--by-size-control-md)"><span>Publish</span><span class="sel">Request</span></span><button class="b primary">${ic("send")}Send request</button></div>
      </div>
      <div class="split" style="margin-top: var(--by-space-stack-md); border-top: 1px solid var(--by-color-border-subtle)">
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-md); overflow: hidden">
          <div class="fgrid">
            ${fld("Subject", inp("svc.pricing.quote", { mono: true, after: ic("chevron-down", "sm") }), { req: true, hint: "Suggested from bookmarks and services; wildcards are not allowed here." })}
            ${fld("Timeout", inp("5 s", { mono: true }), { hint: "Request mode: waits for the first reply." })}
          </div>
          <div class="field"><label>Headers</label>
            <table class="tbl dense" style="margin: 0"><tbody>
              <tr><td class="mono" style="padding-inline-start: var(--by-space-inline-md)">Nats-Msg-Id</td><td class="mono">quote-48231-1</td><td class="r">${ic("dismiss", "sm")}</td></tr>
              <tr><td class="mono" style="padding-inline-start: var(--by-space-inline-md)">traceparent</td><td class="mono muted">00-4bf9…-01</td><td class="r">${ic("dismiss", "sm")}</td></tr>
              <tr><td colspan="3" class="muted" style="padding-inline-start: var(--by-space-inline-md)">${ic("add", "sm")} Add header</td></tr>
            </tbody></table></div>
          <div class="field"><label style="display: flex; gap: var(--by-space-inline-md); align-items: center">Payload <span class="flex"></span>${small(sel("Encode: json", 150), 150)}${small(sel("Template: quote request", 200), 200)}</label>
          ${monaco(['{', '  <span class="k">"sku"</span>: <span class="s">"A-1009"</span>,', '  <span class="k">"qty"</span>: <span class="n">3</span>,', '  <span class="k">"currency"</span>: <span class="s">"EUR"</span><span class="cursor"></span>', '}'], { cur: 3, tag: "JSON · local schema quote.Request", style: "min-height: 120px" })}</div>
        </div>
        <aside class="side" style="width: 440px" aria-label="Reply">
          <div class="side-head"><h3 class="sec-t">Reply ${bdg("ok", "12 ms")}</h3><p class="pg-sub">from <span class="mono">_INBOX.mc.7Hq2</span> · 10:44:07.330 · 164 B · json</p></div>
<pre class="code">{
  <span class="k">"sku"</span>: <span class="s">"A-1009"</span>,
  <span class="k">"unit"</span>: <span class="n">29.90</span>,
  <span class="k">"total"</span>: <span class="n">89.70</span>,
  <span class="k">"validUntil"</span>: <span class="s">"2026-11-19T11:00:00Z"</span>
}</pre>
          <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b subtle sm">${ic("copy", "sm")}Copy reply</button><button class="b subtle sm">${ic("history", "sm")}History (6)</button></div>
          <div class="side-head"><h3 class="sec-t">When nobody answers</h3><p class="pg-sub" style="white-space: normal">"No responders on svc.pricing.quote" right away (the server says so), or "No reply within 5 s". Both keep the form as it is.</p></div>
        </aside>
      </div>
    </div>`;
  }
  const streamHead = (tab) => `<div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">ORDERS ${cp("Copy stream name")} ${bdg("neu", "file · limits")}</h2><p class="pg-sub">edge-nats · subjects <span class="mono">orders.&gt;</span> · 3 replicas on cluster eu · 1,284,507 messages · 812 MiB</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b">${ic("code")}Edit</button><button class="b">${ic("delete")}Purge…</button><button class="b ib" aria-label="More: Delete stream, Copy config as JSON">${ic("more-horizontal")}</button></div>
      </div>
      ${tabRow([["Info"], ["Messages"], ["Consumers", "2"]], tab)}`;
  function natsStreamInfo() {
    return `<div class="pg">${streamHead("Info")}
      <div class="split">
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-lg); overflow: hidden">
          <dl class="facts" style="padding: 0">
            <div><dt>Messages</dt><dd>1,284,507</dd></div><div><dt>Bytes</dt><dd>812 MiB</dd></div><div><dt>First</dt><dd>seq 1,002,113 · 18 Nov, 02:00</dd></div><div><dt>Last</dt><dd>seq 2,286,619 · 10:44:06</dd></div><div><dt>Subjects</dt><dd>14</dd></div><div><dt>Consumers</dt><dd>2</dd></div>
          </dl>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm); max-width: 640px">
            <span class="sec-t">Limits</span>
            ${usage("Bytes", "812 MiB", "1 GiB", 79, "status-warning-solid")}
            ${usage("Messages", "1.28 M", "5 M", 26)}
            ${usage("Age", "8h 44m", "24h", 36)}
            <p class="pg-sub" style="white-space: normal">Discard old: at the byte limit the oldest messages go first.</p>
          </div>
          <div style="display: flex; gap: var(--by-space-inline-xl); flex-wrap: wrap">
            <dl class="kv"><dt>Storage</dt><dd>file, s2 compression</dd><dt>Retention</dt><dd>limits</dd><dt>Discard</dt><dd>old</dd><dt>Max message</dt><dd>1 MiB</dd><dt>Per subject</dt><dd>no limit</dd></dl>
            <dl class="kv"><dt>Replicas</dt><dd>3 · leader nats-2</dd><dt>Duplicates</dt><dd>2 min window</dd><dt>Direct get</dt><dd>allowed</dd><dt>Deny delete</dt><dd>no</dd><dt>Deny purge</dt><dd>no</dd></dl>
          </div>
        </div>
        <aside class="side" style="width: 360px">
          <div class="side-head"><h3 class="sec-t">Cluster</h3><p class="pg-sub">eu · 3 peers</p></div>
          <dl class="kv"><dt>nats-2</dt><dd>${bdg("ok", "leader")}</dd><dt>nats-1</dt><dd>current · lag 0</dd><dt>nats-3</dt><dd>current · lag 12 msgs</dd></dl>
          <div class="side-head"><h3 class="sec-t">Subjects</h3><p class="pg-sub">messages per subject</p></div>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm)">${sizeBar("orders.created", "512 k", 40)}${sizeBar("orders.paid", "498 k", 39)}${sizeBar("orders.shipped", "270 k", 21)}</div>
        </aside>
      </div>
    </div>`;
  }
  function natsStreamMessages() {
    const rows = MSGS.map((m, i) => [String(2286619 - i), ...m]);
    const cols = [
      { t: "Seq", get: (r) => r[0], r: true, cls: "mono" },
      { t: "Subject", get: (r) => r[2], cls: "mono" },
      { t: "Stored", get: (r) => r[1], cls: "mono" },
      { t: "Size", get: (r) => r[4], r: true },
      { t: "Value", get: (r) => (r[5].startsWith("⚠") ? `<span style="color: var(--by-color-status-danger-fg)">${r[5]}</span>` : r[5].startsWith("first") ? `${bdg("warn", "truncated")} <span class="muted">${r[5]}</span>` : `<span class="mono muted">${esc(r[5])}</span>`), cls: "trunc" },
    ];
    return `<div class="pg">${streamHead("Messages")}
      <div class="sub-bar" style="flex-wrap: wrap; row-gap: var(--by-space-stack-sm)">
        <span class="segb"><span>First</span><span class="sel">Last 1,000</span><span>Sequence</span><span>Time</span></span>
        <div class="in mono" style="width: 200px; height: var(--by-size-control-sm)">${ic("tag", "sm")}<span class="t">Subject filter, e.g. orders.paid</span></div>
        <span class="check"><span class="box on">${ic("checkmark")}</span>Follow</span>
        <span class="flex"></span>
        <button class="b sm">${ic("play", "sm")}Browse</button>
      </div>
      <div class="pg-region" style="margin-top: 0">
        ${filterBar(true)}
        <div class="vsplit">${msgGrid(cols, rows)}${detailPane("seq 2,286,615 · orders.refund.requested", "stored 10:44:05.954")}</div>
        <div class="pg-foot"><span>Ordered consumer, no acks; it stops at seq 2,286,619 unless Follow is on.</span><span class="flex"></span><span>scanned 1,000 · matched 214 (jq)</span></div>
      </div>
    </div>`;
  }
  function purgeDialog() {
    return `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-label="Purge ORDERS">
      <h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">Purge messages from ORDERS?</h2>
      <p class="pg-sub" style="white-space: normal">Purged messages are gone from every replica. Consumers keep their positions.</p>
      <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm)">
        <span class="check"><span class="box" style="border-radius: var(--by-radius-full)"></span>All messages (1,284,507)</span>
        <span class="check"><span class="box" style="border-radius: var(--by-radius-full); border: 5px solid var(--by-color-accent-bg)"></span>Only subject <span class="in val mono" style="height: var(--by-size-control-sm); width: 200px"><span class="t">orders.created</span></span></span>
        <span class="check"><span class="box" style="border-radius: var(--by-radius-full)"></span>Keep the newest <span class="in mono" style="height: var(--by-size-control-sm); width: 90px"><span class="t">n</span></span></span>
        <span class="check"><span class="box" style="border-radius: var(--by-radius-full)"></span>Up to sequence <span class="in mono" style="height: var(--by-size-control-sm); width: 120px"><span class="t">sequence</span></span></span>
      </div>
      ${fld("Type ORDERS to purge all", inp("ORDERS", { mono: true, ph: true }), { hint: "Asked only for \"All messages\"." })}
      <div style="display: flex; gap: var(--by-space-inline-md); justify-content: flex-end"><button class="b">Cancel</button><button class="b" style="background: var(--by-color-status-danger-solid); color: var(--by-color-status-danger-solid-fg); border-color: transparent">Purge 512,004 messages</button></div>
    </div>`;
  }
  function streamFormSheet() {
    return sheet("Edit stream ORDERS", "edge-nats · fields the server cannot change are read only", `
      <div class="fgrid">
        ${fld("Name", inp("ORDERS ", { mono: true, after: ic("lock-closed", "sm") }), { hint: "Fixed after creation." })}
        ${fld("Subjects", `<div class="in val mono"><span class="t"><span class="chip">orders.&gt; ${ic("dismiss", "sm")}</span> <span class="muted">Add</span></span></div>`, { req: true })}
        ${fld("Storage", `<span class="segb" style="height: var(--by-size-control-md)"><span class="sel">File ${ic("lock-closed", "sm")}</span><span>Memory</span></span>`, { hint: "Fixed after creation." })}
        ${fld("Retention", `<span class="segb" style="height: var(--by-size-control-md)"><span class="sel">Limits ${ic("lock-closed", "sm")}</span><span>Interest</span><span>Work queue</span></span>`)}
      </div>
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}Limits<span class="d">empty means no limit</span></h4>
        <div class="fgrid" style="grid-template-columns: 1fr 1fr 1fr">
          ${fld("Max bytes", inp("1 GiB", { mono: true }))}${fld("Max messages", inp("5,000,000", { mono: true }))}${fld("Max age", inp("24h", { mono: true }))}
          ${fld("Max message size", inp("1 MiB", { mono: true }))}${fld("Per subject", inp("", { mono: true, ph: true }))}${fld("Discard", dd("Old"))}
        </div>
      </div>
      ${fsec("Replication", false, "3 replicas · duplicate window 2 min")}
      ${fsec("Options", false, "direct get on · deny delete off · deny purge off · s2 compression")}
      <div class="alert" style="border-color: var(--by-color-status-danger-border); background: var(--by-color-status-danger-bg)">${ic("error-circle")}<div class="body"><span><b>max_bytes</b>: the server said "insufficient storage resources available" for 4 GiB.</span><span class="muted">The field the server names is marked; the rest of the form is kept.</span></div></div>`,
      `${ic("save")}Update stream`, `<button class="b subtle">${ic("code")}Show as JSON</button>`);
  }
  function natsConsumer() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">billing ${cp("Copy consumer name")} ${bdg("neu", "pull · durable")}</h2><p class="pg-sub">Consumer of <b>ORDERS</b> · filter <span class="mono">orders.paid</span> · ack explicit · ack wait 30 s · max deliver 5</p></div>
        <div class="pg-actions">${bdg("info", "Refreshing every 2 s")}<button class="b subtle">${ic("pause")}Pause refresh</button><button class="b">${ic("delete")}Delete…</button></div>
      </div>
      <div class="pg-region" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-lg)">
        <dl class="facts" style="padding: 0"><div><dt>Pending</dt><dd style="font-size: var(--by-text-subtitle-1-size)">4,812</dd></div><div><dt>Ack pending</dt><dd style="font-size: var(--by-text-subtitle-1-size)">37</dd></div><div><dt>Redelivered</dt><dd style="font-size: var(--by-text-subtitle-1-size)">5</dd></div><div><dt>Waiting pulls</dt><dd style="font-size: var(--by-text-subtitle-1-size)">2</dd></div></dl>
        <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm); max-width: 760px">
          <span class="sec-t">Where it is in the stream</span>
          <div class="seqbar"><span class="acked" style="width: 72%"></span><span class="delivered" style="width: 3%"></span><span class="rest"></span></div>
          <div style="display: flex; justify-content: space-between; font-size: var(--by-text-caption-1-size)" class="muted"><span>first 1,002,113</span><span>ack floor 2,281,770 · delivered 2,281,807</span><span>last 2,286,619</span></div>
        </div>
        <div style="display: flex; gap: var(--by-space-inline-xl); flex-wrap: wrap">
          <dl class="kv"><dt>Deliver</dt><dd>all</dd><dt>Ack</dt><dd>explicit, wait 30 s</dd><dt>Max deliver</dt><dd>5</dd><dt>Max ack pending</dt><dd>1,000</dd></dl>
          <dl class="kv"><dt>Last delivered</dt><dd>stream 2,281,807 · consumer 1,279,700</dd><dt>Ack floor</dt><dd>stream 2,281,770 · consumer 1,279,663</dd><dt>Created</dt><dd>3 days ago</dd><dt>Replicas</dt><dd>3</dd></dl>
        </div>
      </div>
    </div>`;
  }
  const KEYS = [
    ["feature.checkout.v2", "42", "put", "2 min ago", '{"enabled": true, "rollout": 25}', true],
    ["feature.search.fuzzy", "17", "put", "1 hour ago", '{"enabled": false}'],
    ["limits.api.rps", "9", "put", "yesterday", "250"],
    ["maintenance.window", "4", "delete", "3 days ago", ""],
    ["pricing.vat.de", "3", "put", "a week ago", "0.19"],
  ];
  function natsKv() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">config ${cp("Copy bucket name")} ${bdg("neu", "KV")}</h2><p class="pg-sub">edge-nats · 5 keys · history 10 · no TTL · file, 3 replicas</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b primary">${ic("add")}Put key</button><button class="b ib" aria-label="More: Delete bucket">${ic("more-horizontal")}</button></div>
      </div>
      <div class="pg-bar"><div class="in" style="flex: 1">${ic("search")}<span class="t">Filter keys, e.g. feature.&gt;</span></div><span class="check"><span class="box on">${ic("checkmark")}</span>Show deleted</span></div>
      <div class="split" style="margin-top: var(--by-space-stack-md); border-top: 1px solid var(--by-color-border-subtle)">
        <div class="main"><div class="tbl-wrap"><table class="tbl dense" aria-label="Keys"><thead><tr><th>Key</th><th class="r">Revision</th><th>Op</th><th>Updated</th><th>Value</th></tr></thead><tbody>
          ${KEYS.map(([k, r, op, t, v, s]) => `<tr${s ? ' class="sel"' : ""}><td class="mono"${op === "delete" ? ' style="text-decoration: line-through; color: var(--by-color-fg-muted)"' : ""}>${k}</td><td class="r">${r}</td><td>${op === "delete" ? bdg("bad", "delete") : bdg("neu", "put")}</td><td>${t}</td><td class="mono muted trunc">${esc(v)}</td></tr>`).join("")}
        </tbody></table></div></div>
        <aside class="side" style="width: 460px">
          <div class="side-head"><h3 class="sec-t">feature.checkout.v2 ${cp("Copy key")}</h3><p class="pg-sub">revision 42 · put 2 minutes ago · json</p></div>
          ${tabRow([["Entry"], ["History", "10"], ["Watch"]], "History").replace('class="stabs"', 'class="stabs" style="padding: 0"')}
          <table class="tbl dense" style="margin-inline: calc(-1 * var(--by-space-inset-lg)); width: calc(100% + 2 * var(--by-space-inset-lg))"><thead><tr><th class="r">Rev</th><th>When</th><th>Value</th></tr></thead><tbody>
            <tr class="sel"><td class="r">42</td><td>2 min ago</td><td class="mono">{"enabled": true, "rollout": 25}</td></tr>
            <tr><td class="r">38</td><td>yesterday</td><td class="mono muted">{"enabled": true, "rollout": 10}</td></tr>
            <tr><td class="r">31</td><td>3 days ago</td><td class="mono muted">{"enabled": false}</td></tr>
          </tbody></table>
          <div class="side-head"><h3 class="sec-t">38 → 42</h3></div>
          ${diffLines([["eq", '"enabled": true,'], ["del", '"rollout": 10'], ["add", '"rollout": 25']])}
          <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b sm">${ic("arrow-reset", "sm")}Put revision 38 back…</button><button class="b subtle sm">${ic("delete", "sm")}Delete key…</button></div>
        </aside>
      </div>
    </div>`;
  }
  function natsObjects() {
    const OBJ = [["reports/2026-11-18.csv", "48.2 MiB", "today, 02:05", "385", "SHA-256 9f2c…"], ["reports/2026-11-17.csv", "47.9 MiB", "yesterday", "383", "SHA-256 41ab…"], ["exports/customers.parquet", "212 MiB", "3 days ago", "1,696", "SHA-256 c07e…"]];
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">reports ${cp("Copy bucket name")} ${bdg("neu", "Object Store")}</h2><p class="pg-sub">edge-nats · 3 objects · 308 MiB · chunks of 128 KiB</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b primary">${ic("arrow-upload")}Upload…</button></div>
      </div>
      <div class="pg-region">
        <div class="tbl-wrap" style="flex: none"><table class="tbl" aria-label="Objects"><thead><tr><th>Name</th><th class="r">Size</th><th>Modified</th><th class="r">Chunks</th><th>Digest</th><th></th></tr></thead><tbody>
          ${OBJ.map(([n, sz, t, c, d], i) => `<tr${i === 0 ? ' class="hov"' : ""}><td><span class="idcell"><span class="mono">${n}</span>${i === 0 ? cp("Copy name", true) : ""}</span></td><td class="r">${sz}</td><td>${t}</td><td class="r">${c}</td><td class="mono muted">${d}</td><td>${i === 0 ? `<span class="rowacts"><button class="b subtle sm">${ic("arrow-download", "sm")}Download</button></span>` : ""}</td></tr>`).join("")}
        </tbody></table></div>
        <div style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); display: flex; flex-direction: column; gap: var(--by-space-stack-md)">
          <div class="drop">${ic("arrow-upload")}<span><b>Drop files here</b> or choose them · up to 1 GiB each</span></div>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-xs); max-width: 720px">
            <div style="display: flex; gap: var(--by-space-inline-md); align-items: center"><span class="mono">exports/orders-2026-11.parquet</span><span class="muted">389 MiB</span><span class="flex"></span><span class="muted">part 61 of 98 · 14 MiB/s · about 26 s left</span><button class="b subtle sm">Cancel</button></div>
            ${sizeBar("Uploading", "244 / 389 MiB", 62)}
          </div>
        </div>
      </div>
    </div>`;
  }
  function natsServices() {
    const SV = [["pricing", "1.4.0", "3", "svc.pricing.quote, svc.pricing.vat", "18,402", "12", "4.1 ms", "0.8 ms"], ["inventory", "2.0.1", "2", "svc.inventory.reserve", "9,118", "0", "11 ms", "1.2 ms"], ["mailer", "0.9.3", "1", "svc.mail.send", "1,207", "41", "220 ms", "2.6 ms", true]];
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Services</h2><p class="pg-sub">edge-nats · 3 services, 6 instances answered within 2 s</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Discover again</button></div>
      </div>
      <div class="pg-region">
        <div class="tbl-wrap" style="flex: none"><table class="tbl" aria-label="Services"><thead><tr><th>Service</th><th>Version</th><th class="r">Instances</th><th>Endpoints</th><th class="r">Requests</th><th class="r">Errors</th><th class="r">Avg time</th><th class="r">Ping</th></tr></thead><tbody>
          ${SV.map(([n, v, i, e, rq, er, at, p, warn], k) => `<tr${k === 0 ? ' class="sel"' : ""}><td><b>${n}</b></td><td class="mono">${v}</td><td class="r">${i}</td><td class="mono muted trunc">${e}</td><td class="r">${rq}</td><td class="r">${warn ? `<span style="color: var(--by-color-status-danger-fg)">${er}</span>` : er}</td><td class="r">${at}</td><td class="r">${p}</td></tr>`).join("")}
        </tbody></table></div>
        <div class="sub-bar" style="border-top: 1px solid var(--by-color-border-subtle); margin-top: var(--by-space-stack-lg)"><span class="sec-t">pricing · endpoints</span><span class="muted">3 instances: pricing-7f9c, pricing-2b11, pricing-a03e</span><span class="flex"></span><button class="b sm">${ic("send", "sm")}Request…</button></div>
        <div class="tbl-wrap" style="flex: none"><table class="tbl dense" aria-label="Endpoints"><thead><tr><th>Endpoint</th><th>Subject</th><th>Queue group</th><th class="r">Requests</th><th class="r">Errors</th><th class="r">Processing</th><th>Last error</th></tr></thead><tbody>
          <tr><td>quote</td><td class="mono">svc.pricing.quote</td><td class="mono muted">q</td><td class="r">15,880</td><td class="r">12</td><td class="r">4.3 ms</td><td class="muted trunc">sku not found: B-0099</td></tr>
          <tr><td>vat</td><td class="mono">svc.pricing.vat</td><td class="mono muted">q</td><td class="r">2,522</td><td class="r">0</td><td class="r">1.1 ms</td><td class="muted">—</td></tr>
        </tbody></table></div>
      </div>
    </div>`;
  }
  function natsServer() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">nats-2 ${cp("Copy server ID")} ${bdg("ok", "JetStream on")}</h2><p class="pg-sub">edge-nats · NATS 2.12.1 · cluster eu (3) · TLS 1.3 · RTT 0.6 ms</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button></div>
      </div>
      <div class="pg-region" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-lg)">
        <div style="display: flex; gap: calc(2 * var(--by-space-inline-xl)); flex-wrap: wrap">
          <dl class="kv"><dt>Server ID</dt><dd class="mono">NCQ4…7XKZ</dd><dt>Version</dt><dd>2.12.1 · go1.24</dd><dt>Max payload</dt><dd>1 MiB</dd><dt>Headers</dt><dd>supported</dd><dt>Connect URLs</dt><dd class="mono">nats-1:4222, nats-3:4222</dd><dt>Client</dt><dd class="mono">mightyconsole · id 1182</dd></dl>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm); min-width: 420px">
            <span class="sec-t">JetStream account</span>
            ${usage("Storage", "1.9 GiB", "10 GiB", 19)}
            ${usage("Memory", "120 MiB", "1 GiB", 12)}
            ${usage("Streams", "3", "50", 6)}
            ${usage("Consumers", "7", "500", 2)}
            <p class="pg-sub">API: 18,204 calls · 2 errors since start · domain none</p>
          </div>
        </div>
      </div>
    </div>`;
  }

