  // ---------- The query tab (DOC-33; DBee's QueryTab and ResultsPanel redrawn in the shell): pattern Editor with result, guidelines §4.6 ----------
  const sqlLines = (lines) => lines.map(sq);
  // The data grid (packages/data-grid). cols: [name, type, width, "num"]; rows: arrays, null is NULL; first: the first row number.
  function grid(cols, rows, { first = 1, selCell = null, hov = -1, vs = null, hs = null } = {}) {
    const cell = (v, c, ri, ci) => {
      const cls = [c[3] === "num" ? "dn" : "", v === null ? "null" : "", selCell && selCell[0] === ri && selCell[1] === ci ? "cell-sel" : ""].filter(Boolean).join(" ");
      const txt = v === null ? "NULL" : at(v).replace(/\\n/g, '<span class="nl">↵</span>');
      return `<td${cls ? ` class="${cls}"` : ""}${v !== null && v.length > 30 ? ` title="${at(v)}"` : ""}>${txt}</td>`;
    };
    return `<div class="dg-wrap" role="grid" aria-label="${t("Result rows")}" aria-rowcount="${rows.length}">
      <table class="dg" style="width: ${80 + cols.reduce((a, c) => a + c[2], 0)}px"><colgroup><col style="width: 80px">${cols.map((c) => `<col style="width: ${c[2]}px">`).join("")}</colgroup>
      <thead><tr><th class="rn"></th>${cols.map((c) => `<th title="${at(c[0] + " · " + c[1])}">${c[0]}<span class="ty">${c[1]}</span><span class="rs"></span></th>`).join("")}</tr></thead>
      <tbody>${rows.map((r, ri) => `<tr${ri === hov ? ' class="hov"' : ""}><td class="rn">${nf(first + ri)}</td>${r.map((v, ci) => cell(v, cols[ci], ri, ci)).join("")}</tr>`).join("")}</tbody></table>
      ${vs ? `<span class="dg-vscroll" style="--dg-vs-t: ${vs[0]}%; --dg-vs-h: ${vs[1]}"></span>` : ""}${hs ? `<span class="dg-hscroll" style="--dg-hs-l: ${hs[0]}%; --dg-hs-w: ${hs[1]}%"></span>` : ""}</div>`;
  }
  // The result's toolbar: the status first, the result's commands at the end (Copy, Copy with headers, Export).
  const resultBar = (status, { rows = true, running = false } = {}) => `<div class="dq-rbar" role="toolbar" aria-label="${t("Result")}"><span class="st" role="status">${status}</span>
    <button class="b subtle sm${rows ? "" : " dis"}"${rows ? "" : " disabled"}>${ic("copy", "sm")}${t("Copy")}</button><button class="b subtle sm${rows ? "" : " dis"}"${rows ? "" : " disabled"}>${ic("copy", "sm")}${t("Copy with headers")}${ic("chevron-down", "sm")}</button><span class="vsep"></span>
    <button class="b subtle sm${running ? " dis" : ""}"${running ? " disabled" : ""}>${ic("arrow-download", "sm")}${t("Export…")}</button></div>`;
  const snap = (time = "10:42:07") => `<span class="bdg neu" title="${at(t("Taken when the statement ran. It is not refreshed. Run it again to update it."))}">${ic("clock", "sm")}${t("Snapshot {time}", { time })}</span>`;
  const took = (rows, ms) => (rows === 1 ? t("{n} row in {ms}", { n: 1, ms }) : t("{n} rows in {ms}", { n: nf(rows), ms }));

  // The page. risk: the server's classification of the statement that runs; res: what the result region shows.
  function queryPage(o = {}) {
    const { user = "carol", sql = SQL_READ, risk = "read", kind = "SELECT", res = "rows", cur = sql.length - 1, cls = {}, gut = {}, after = {}, edH, name = t("Query 1"), c = "orders-prod", limit = "" } = o;
    const cc = conn(c) ?? CONNS[0];
    const running = res === "running";
    const ro = user === "bob";
    const head = `<div class="pg-head"><div class="pg-titles"><h1 class="pg-title">${name}${ro ? bdg("info", `${ic("eye", "sm")}${t("Read only")}`, t("This session cannot change data.")) : ""}</h1>
      <p class="pg-sub"><b>${c}</b> · ${t("database {d} as {u}", { d: `<span class="mono">${cc.db}</span>`, u: `<span class="mono">${cc.user}</span>` })} · ${cc.ver}</p></div>
      <div class="pg-actions"><button class="b ib" aria-label="${t("More")}" title="${t("More")}">${ic("more-horizontal")}</button></div></div>`;
    const banner = ro ? `<div style="padding: var(--by-space-stack-md) var(--by-space-inset-lg) 0">${al("info", "eye", t("Read only"), t("Your role in {w}, {r}, does not include {p}. This session cannot change data.", { w: WS, r: t("viewer"), p: "<code>db.write</code>" }), `<button class="b sm">${t("Copy access request")}</button>`)}</div>` : "";
    const runBtn = running
      ? `<button class="b primary dis" disabled>${ic("play", "", true)}${t("Run")}</button><button class="b">${ic("stop", "", true)}${t("Cancel")}</button>`
      : `<button class="b primary" title="${at(t("Run the statement at the cursor") + " · Ctrl+Enter")}">${ic("play", "", true)}${risk === "destructive" ? t("Run…") : t("Run")}${kbd("Ctrl+Enter")}</button>`;
    const riskTitle = { read: t("Reads only. Runs with db.read."), write: t("Changes data or settings. Runs with db.write."), destructive: t("Removes data or objects. Runs with db.destroy after a typed confirmation.") }[risk] + (o.riskNote ? " " + o.riskNote : "");
    const bar = `<div class="dq-bar" role="toolbar" aria-label="${t("Query")}">${runBtn}
      <span class="risk" title="${at(riskTitle)}">${riskBdg(risk)}<span class="kind">${kind}</span>${inf(riskTitle)}</span>
      <span class="flex"></span>
      <span class="lim" title="${at(t("Autocommit") + ": " + t("Each statement commits when it ends. Nothing stays open to roll back."))}">${ic("checkmark-circle", "sm")}${t("Autocommit")}</span><span class="vsep"></span>
      <span class="lim">${t("Row limit")}<span class="in${limit ? " val" : ""}"><span class="t">${limit || t("None")}</span></span></span></div>`;
    const editor = `<div class="dq-ed" style="${edH ? `--dq-ed-h: ${edH}px` : ""}">${monaco(o.lines ?? sqlLines(sql), { cur, cls, gut, after, tag: "PostgreSQL", nums: o.nums })}</div><div class="dq-div" role="separator" aria-label="${t("Resize editor and result")}"></div>`;
    return `<div class="dq">${head}${banner}${bar}${editor}<section class="dq-res" aria-label="${t("Result")}">${result(res, o)}</section></div>`;
  }

  // The result region's states (guidelines §4.6): not run, running with Cancel, rows, 0 rows, a change, errors, refused, cancelled.
  function result(res, o) {
    const user = o.user ?? "carol";
    switch (res) {
      case "notrun":
        return `<div class="empty-state">${ic("play", "es-ic")}<b>${t("No result yet")}</b><span class="muted">${t("Run a statement with {k}.", { k: kbd("Ctrl+Enter") })}</span></div>`;
      case "running":
        return resultBar(`<span class="spin" aria-hidden="true">${ic("arrow-clockwise", "sm")}</span>${t("Running… {s}", { s: "2.4 s" })} <span class="muted">· ${t("{n} rows so far", { n: nf(48000) })}</span>`, { rows: false, running: true }) + grid(COLS, ROWS.slice(0, 12), { vs: [0, "18px"] });
      case "rows":
        return resultBar(`${took(1000, "84 ms")} ${snap()}`) + grid(COLS, ROWS, { selCell: o.selCell, vs: [0, "36px"] }) + `<div class="dg-foot"><span>${t("{n} rows · {c} columns", { n: nf(1000), c: 7 })}</span><span class="flex"></span>${o.selCell ? `<span>${t("Row {r}, {col} · {ty} · Enter opens the value", { r: nf(o.selCell[0] + 1), col: "metadata", ty: "jsonb" })}</span>` : ""}</div>`;
      case "million": {
        const cols = WIDE_COLS.slice(0, 9);
        const rows = Array.from({ length: 20 }, (_, i) => wideRow(731204 + i).slice(0, 9));
        return resultBar(`${took(1000000, "9.8 s")} ${snap("10:51:33")}`) + grid(cols, rows, { first: 731204, vs: [73, "6px"], hs: [0, 22] }) + `<div class="dg-foot"><span>${t("{n} rows · {c} columns", { n: nf(1000000), c: WIDE_COLS.length })}</span><span>${t("Rows {a}–{b} in view", { a: nf(731204), b: nf(731223) })}</span><span class="flex"></span><span>${t("Loaded as you scroll, at most 256 MiB at once")}</span></div>`;
      }
      case "norows":
        return resultBar(`${took(0, "6 ms")} ${snap()}`, { rows: false }) + `<div class="dg-wrap">${grid(COLS, []).replace('<div class="dg-wrap"', '<div')}<div class="empty-state" style="position: absolute; inset: var(--by-size-control-md) 0 0">${ic("list", "es-ic")}<b>${t("0 rows")}</b><span class="muted">${t("The statement ran and returned no rows.")}</span></div></div>`;
      case "written":
        return resultBar(`${ic("checkmark-circle", "sm okc")}${t("UPDATE · {n} row changed in {ms}", { n: 1, ms: "12 ms" })}`, { rows: false }) + `<div class="dq-msg"><dl class="facts"><dt>${t("Statement")}</dt><dd class="mono">UPDATE</dd><dt>${t("Rows changed")}</dt><dd>1</dd><dt>${t("Took")}</dt><dd>12 ms</dd><dt>${t("Committed")}</dt><dd>10:44:31 · ${t("autocommit")}</dd></dl></div>`;
      case "deleted":
        return resultBar(`${ic("checkmark-circle", "sm okc")}${t("DELETE · {n} rows deleted in {ms}", { n: nf(48211), ms: "1.2 s" })}`, { rows: false }) + `<div class="dq-msg"><dl class="facts"><dt>${t("Statement")}</dt><dd class="mono">DELETE</dd><dt>${t("Rows deleted")}</dt><dd>${nf(48211)}</dd><dt>${t("Took")}</dt><dd>1.2 s</dd><dt>${t("Committed")}</dt><dd>10:47:02 · ${t("autocommit")}</dd><dt>${t("Confirmed by")}</dt><dd>${P.alice.n}</dd></dl></div>`;
      case "syntax":
        return resultBar(`${ic("error-circle", "sm badc")}${t("Syntax error")}`, { rows: false }) + `<div class="dq-msg">${al("bad", "error-circle", t("Syntax error at or near {w}", { w: '<code>FORM</code>' }), t("Line {l}, column {c}. SQLSTATE {s}.", { l: 2, c: 1, s: "<code>42601</code>" }), `<button class="b sm">${t("Show in the editor")}</button>`)}</div>`;
      case "dberror":
        return resultBar(`${ic("error-circle", "sm badc")}${t("PostgreSQL reported an error")}`, { rows: false }) + `<div class="dq-msg">${al("bad", "error-circle", t("PostgreSQL reported an error"), `<span class="mono">duplicate key value violates unique constraint "refunds_payment_id_key"</span>`)}
          <dl class="facts"><dt>SQLSTATE</dt><dd class="mono">23505 · unique_violation</dd><dt>${t("Detail")}</dt><dd class="mono">Key (payment_id)=(pay_8Kd2mQ) already exists.</dd><dt>${t("Table")}</dt><dd class="mono">public.refunds</dd><dt>${t("Constraint")}</dt><dd class="mono">refunds_payment_id_key</dd><dt>${t("Changed")}</dt><dd>${t("Nothing. The statement was rolled back.")}</dd></dl></div>`;
      case "connerror":
        return resultBar(`${ic("error-circle", "sm badc")}${t("Unable to connect")}`, { rows: false }) + `<div class="dq-msg">${al("bad", "plug-disconnected", t("Unable to connect to {c}", { c: "orders-prod" }), t("Through {n}: hop 1, SSH host {h}, failed. Connection timed out after 10 s.", { n: "<b>jump-prod</b>", h: '<span class="mono">jump-prod.corp.example:22</span>' }), `<button class="b sm">${t("Try again")}</button><button class="b subtle sm">${t("Open in Settings › Network")}</button>`)}
          <dl class="facts"><dt>${t("Path")}</dt><dd>${t("This server")} → <b class="badc">jump-prod</b> ✕ → <span class="mono">db-orders.prod.corp.example:5432</span></dd><dt>${t("Statement")}</dt><dd>${t("Not sent. The editor keeps it.")}</dd></dl></div>`;
      case "cancelled":
        return resultBar(`${ic("dismiss-circle", "sm")}${t("Cancelled after {s}. The {n} rows that arrived are kept.", { s: "4.1 s", n: nf(12500) })} ${snap("10:49:15")}`) + grid(COLS, ROWS.slice(0, 20), { vs: [0, "8px"] });
      case "refused":
        return resultBar(`${ic("error-circle", "sm badc")}${t("Not allowed")}`, { rows: false }) + `<div class="dq-msg">${al("bad", "lock-closed", t("Not allowed: {k} changes data", { k: "UPDATE" }), needLine("db.write", user), user === "bob" ? "" : `<button class="b sm">${t("Copy access request")}</button>`)}<dl class="facts"><dt>${t("Statement")}</dt><dd>${t("Not run. Nothing changed.")}</dd></dl></div>`;
      case "refusedDestroy":
        return resultBar(`${ic("error-circle", "sm badc")}${t("Not allowed")}`, { rows: false }) + `<div class="dq-msg">${al("bad", "lock-closed", t("Not allowed: {k} is destructive", { k: "DROP TABLE" }), needLine("db.destroy", user), `<button class="b sm">${t("Copy access request")}</button>`)}<dl class="facts"><dt>${t("Statement")}</dt><dd>${t("Not run. Nothing changed.")}</dd></dl></div>`;
      case "html":
        return o.resHtml;
      default:
        return "";
    }
  }

  // Stress: 1,000,000 rows of 41 columns, long column names.
  const WIDE_COLS = [["event_id", "int8", 108, "num"], ["occurred_at", "timestamptz", 212], ["event_type", "text", 150], ["customer_billing_address_line_2_normalised_for_tax_reporting", "text", 220], ["amount_cents", "int8", 120, "num"], ["currency", "bpchar", 88], ["payload", "jsonb", 260], ["source_ip", "inet", 130], ["is_test", "bool", 80]]
    .concat(Array.from({ length: 32 }, (_, i) => [`attr_${String(i + 1).padStart(2, "0")}`, "text", 120]));
  const wideRow = (n) => [String(98000000 + n), `2026-12-${String(1 + (n % 19)).padStart(2, "0")} 0${n % 10}:1${n % 6}:${String(n % 60).padStart(2, "0")}+00`, ["order.created", "order.paid", "refund.requested", "payout.sent"][n % 4], n % 7 === 0 ? null : `Flat ${n % 90} / Block ${String.fromCharCode(65 + (n % 6))}, Industrial Estate Ring Road North`, String((n * 37) % 100000), ["EUR", "USD", "VND"][n % 3], `{"seq":${n},"src":"api","retry":${n % 3}}`, `10.${n % 255}.${(n * 7) % 255}.${(n * 13) % 255}`, n % 11 === 0 ? "true" : "false"];

  // ---------- The cell viewer: a sheet from the right with the value's own viewer (JsonViewer, CodeBlock, HexView) ----------
  function cellSheet(kind) {
    const head = { json: ["metadata", "jsonb", t("row {r}", { r: 8 }), "212 B"], text: ["notes", "text", t("row {r}", { r: 3 }), "2.1 KiB"], bytes: ["receipt_pdf", "bytea", t("row {r}", { r: 1 }), "1.2 MiB"], null: ["metadata", "jsonb", t("row {r}", { r: 5 }), "NULL"] }[kind];
    let body = "";
    if (kind === "null") {
      body = `<div class="empty-state" style="flex: 0; padding: var(--by-space-inset-xl) 0"><b class="mono">NULL</b><span class="muted">${t("No value. Not the same as an empty string.")}</span></div>`;
    } else if (kind === "json") {
      const L = (d, h) => `<div style="padding-inline-start: calc(var(--by-space-inset-sm) + ${d * 16}px)">${h}</div>`;
      const kv = (k, v, cls) => `<span class="tw"></span><span class="k">"${k}"</span>: <span class="${cls}">${v}</span>`;
      body = `<div class="cv-bar">${tg([t("Tree"), t("Text")], t("Tree"))}<button class="b subtle sm">${ic("search", "sm")}${t("Find")}</button><span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy")}</button></div>
        <div class="jv">${[L(0, `<span class="tw">▾</span>{ <span class="c">${t("4 keys")}</span>`), L(1, kv("channel", '"web"', "s")), L(1, kv("items", "4", "n")), L(1, kv("note", '"Leave at\\nthe back door"', "s")), L(1, `<span class="tw">▾</span><span class="k">"delivery"</span>: { <span class="c">${t("3 keys")}</span>`), L(2, kv("window", '"2026-12-21T09:00:00Z/PT2H"', "s")), L(2, kv("signature", "false", "n")), L(2, `<span class="tw">▸</span><span class="k">"address"</span>: { <span class="c">${t("6 keys")}</span> }`), L(1, "}"), L(0, "}")].join("")}</div>`;
    } else if (kind === "text") {
      const long = "Customer called twice about the delivery window. First call 09:12: asked to move the delivery to the afternoon because nobody is home before 14:00. Second call 11:40: the parcel had already left the depot, so the driver was asked to leave it with the neighbour at number 14 (Mrs. Ito), who agreed by phone. The customer also asked whether the gift wrap was included; it was charged but the warehouse note says it was skipped. Refund of the gift wrap (4.50 EUR) promised by the agent, ticket CS-55120. ".repeat(3);
      body = `<div class="cv-bar">${check(t("Wrap lines"), true)}<span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy")}</button></div><div class="cb">${long}</div>`;
    } else {
      const hex = ["25 50 44 46 2d 31 2e 37 0a 25 e2 e3 cf d3 0a 31", "20 30 20 6f 62 6a 0a 3c 3c 2f 54 79 70 65 2f 43", "61 74 61 6c 6f 67 2f 50 61 67 65 73 20 32 20 30", "20 52 3e 3e 0a 65 6e 64 6f 62 6a 0a 32 20 30 20", "6f 62 6a 0a 3c 3c 2f 54 79 70 65 2f 50 61 67 65", "73 2f 4b 69 64 73 5b 33 20 30 20 52 5d 2f 43 6f", "75 6e 74 20 31 3e 3e 0a 65 6e 64 6f 62 6a 0a 33", "20 30 20 6f 62 6a 0a 3c 3c 2f 54 79 70 65 2f 50"];
      const ascii = ["%PDF-1.7.%....1", " 0 obj.<</Type/C", "atalog/Pages 2 0", " R>>.endobj.2 0 ", "obj.<</Type/Page", "s/Kids[3 0 R]/Co", "unt 1>>.endobj.3", " 0 obj.<</Type/P"];
      body = `<div class="cv-bar">${tg(["Hex", "Base64"], "Hex")}<span class="muted">${t("Starts like a PDF file")}</span><span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy")}</button></div>
        <div class="hx">${hex.map((h, i) => `<span class="o">${(i * 16).toString(16).padStart(8, "0")}</span>  ${h}  <span class="a">${at(ascii[i])}</span>`).join("\n")}\n<span class="o">…</span>\n<span class="o">${t("{n} more lines, scroll to read", { n: nf(78636) })}</span></div>`;
    }
    return `<div class="scrim"></div><aside class="drw cv" role="dialog" aria-label="${head[0]}"><div class="sheet-h"><div class="tt" style="flex: 1"><h2>${head[0]}</h2><p class="cv-meta"><span class="mono">${head[1]}</span> · ${head[2]} · ${head[3]}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${body}</div></aside>`;
  }
