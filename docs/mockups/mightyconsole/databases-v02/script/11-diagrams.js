  // ---------- The ER diagram (DOC-19 §3.1): pattern Map or diagram, guidelines §4.7 ----------
  // A table: [x, y, rows, columns]; a column: [name, type, key, nullable, change]. key: pk | fk; change: add | del | chg.
  const ER = {
    customers: [0, 40, 48210, [["id", "bigint", "pk"], ["email", "text"], ["name", "text"], ["country", "char(2)", "", true], ["created_at", "timestamptz"]]],
    stores: [0, 250, 412, [["id", "integer", "pk"], ["code", "text"], ["name", "text"], ["geom", "geometry(Point)", "", true]]],
    orders: [240, 96, 1204551, [["id", "bigint", "pk"], ["customer_id", "bigint", "fk"], ["store_id", "integer", "fk", true], ["status", "text"], ["total_cents", "bigint"], ["currency", "char(3)"], ["placed_at", "timestamptz"], ["metadata", "jsonb", "", true]]],
    order_items: [480, 24, 3911020, [["id", "bigint", "pk"], ["order_id", "bigint", "fk"], ["product_id", "bigint", "fk"], ["quantity", "integer"], ["price_cents", "bigint"]]],
    payments: [480, 216, 1198003, [["id", "bigint", "pk"], ["order_id", "bigint", "fk"], ["provider", "text"], ["amount_cents", "bigint"], ["paid_at", "timestamptz", "", true]]],
    products: [720, 24, 18220, [["id", "bigint", "pk"], ["sku", "text"], ["name", "text"], ["price_cents", "bigint"]]],
    refunds: [720, 236, 21877, [["id", "bigint", "pk"], ["payment_id", "bigint", "fk"], ["amount_cents", "bigint"], ["reason", "text", "", true]]],
  };
  // Foreign keys: [table, column, referenced table] (the referenced column is the primary key, row 0).
  const FKS = [["orders", "customer_id", "customers"], ["orders", "store_id", "stores"], ["order_items", "order_id", "orders"], ["order_items", "product_id", "products"], ["payments", "order_id", "orders"], ["refunds", "payment_id", "payments"]];
  const CW = 200;
  const rowsShort = (n) => (n >= 1e6 ? nf(n / 1e6, 1) + " M" : n >= 1e3 ? nf(Math.round(n / 1e3)) + " k" : nf(n));
  function erCard(name, [x, y, n, cols], o = {}) {
    const ch = o.change ?? "";
    const glyph = { add: "+", del: "−", chg: "~" };
    return `<div class="xcard${o.sel ? " sel" : ""}${o.dim ? " dim" : ""}${ch ? " " + ch : ""}" style="left: ${x}px; top: ${y}px" role="button" tabindex="0" aria-label="${at(name)}"><div class="h">${ic("list", "sm")}<b title="${at(name)}">${o.label ?? name}</b>${ch ? bdg({ add: "ok sm", del: "bad sm", chg: "warn sm" }[ch], t({ add: "Added", del: "Removed", chg: "Changed" }[ch])) : `<span class="n" title="${at(t("About {n} rows", { n: nf(n) }))}">${rowsShort(n)}</span>`}</div>${cols.map(([cn, ty, key, nul, c]) => `<div class="c${c ? " " + c : ""}"${key === "fk" ? ` title="${at(t("References {t}", { t: FKS.find((f) => f[0] === name && f[1] === cn)?.[2] ?? "" }))}"` : ""}>${c ? `<span class="g">${glyph[c]}</span>` : ""}<span class="k${key === "pk" ? " pk" : ""}">${key === "pk" ? ic("key") : key === "fk" ? ic("link") : ""}</span><span class="nm">${cn}</span><span class="ty">${ty}${nul ? ' <span class="nl">null</span>' : ""}</span></div>`).join("")}</div>`;
  }
  // An edge from the foreign key's row to the referenced key: many at the foreign key's end, one at the key's.
  function erEdges(tables, fks, o = {}) {
    const anchor = (tn, ci, side) => { const [x, y] = tables[tn]; return [side === "r" ? x + CW : x, y + 30 + ci * 22 + 11]; };
    const paths = fks.filter(([a, , b]) => tables[a] && tables[b]).map(([a, col, b, cls]) => {
      const ci = tables[a][3].findIndex((c) => c[0] === col);
      const right = tables[b][0] > tables[a][0];
      const [x1, y1] = anchor(a, ci, right ? "r" : "l");
      const [x2, y2] = anchor(b, 0, right ? "l" : "r");
      const dx = Math.max(40, Math.abs(x2 - x1) / 2) * (right ? 1 : -1);
      const on = o.hi && (a === o.hi || b === o.hi);
      return `<path class="e${on ? " hi" : o.hi ? " dim" : ""}${cls ? " " + cls : ""}" d="M${x1} ${y1}C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}" marker-start="url(#xm-many)" marker-end="url(#xm-one)"/>`;
    });
    return `<svg class="xedges" width="1100" height="520" aria-hidden="true"><defs><marker id="xm-many" viewBox="0 0 12 12" refX="1" refY="6" markerWidth="12" markerHeight="12" orient="auto-start-reverse"><path class="mk" d="M12 6H0M0 1L10 6L0 11"/></marker><marker id="xm-one" viewBox="0 0 12 12" refX="11" refY="6" markerWidth="12" markerHeight="12" orient="auto"><path class="mk" d="M0 6H12M7 1V11"/></marker></defs>${paths.join("")}</svg>`;
  }
  const zoomTool = (z, extra = "") => `<div class="xtool" role="toolbar" aria-label="${t("Diagram")}"><button class="b ib sm" aria-label="${t("Fit")}" title="${t("Fit")} · 0">${ic("arrow-reset")}</button><button class="b ib sm" aria-label="${t("Zoom out")}" title="${t("Zoom out")} · −">${ic("subtract")}</button><span class="z">${z} %</span><button class="b ib sm" aria-label="${t("Zoom in")}" title="${t("Zoom in")} · +">${ic("add")}</button><span class="vsep"></span>${extra}</div>`;
  const miniMap = (boxes, vw) => `<div class="xmini" aria-hidden="true">${boxes.map(([x, y, w, h]) => `<i style="left: ${x}px; top: ${y}px; width: ${w}px; height: ${h}px"></i>`).join("")}<span class="vw" style="left: ${vw[0]}px; top: ${vw[1]}px; width: ${vw[2]}px; height: ${vw[3]}px"></span></div>`;
  const ER_MINI = miniMap([[8, 14, 26, 16], [8, 52, 26, 14], [52, 24, 26, 28], [96, 8, 26, 18], [96, 44, 26, 18], [140, 8, 26, 14], [140, 48, 26, 14]], [4, 4, 160, 96]);
  const erTool = (z, view = "Diagram") => zoomTool(z, `<button class="b subtle sm">${t("Left to right")}${ic("chevron-down", "sm")}</button><button class="b subtle sm">${t("All columns")}${ic("chevron-down", "sm")}</button><span class="vsep"></span>${tg([t("Diagram"), t("List")], t(view))}<span class="vsep"></span><button class="b subtle sm">${ic("arrow-download", "sm")}${t("Export…")}</button>`);
  // The side pane of the selected table (§4.7: details in a pane on the right, never a dialog).
  function erSide(name) {
    const [, , n, cols] = ER[name];
    const out = FKS.filter((f) => f[0] === name), inn = FKS.filter((f) => f[2] === name);
    return `<aside class="xside" aria-label="${at(name)}"><h3>${ic("list")}<span class="t">public.${name}</span></h3>
      <dl class="facts"><dt>${t("Rows")}</dt><dd title="${at(t("About {n} rows", { n: nf(n) }))}">${t("About {n}", { n: nf(n) })}</dd><dt>${t("Columns")}</dt><dd>${cols.length}</dd><dt>${t("Primary key")}</dt><dd class="mono">id</dd><dt>${t("Size")}</dt><dd>412 MB</dd></dl>
      <div class="xsec"><b>${t("References")}</b>${out.map(([, c, b]) => `<span class="li">${ic("arrow-right", "sm")}<span class="t"><span class="mono">${c}</span> → ${b}</span></span>`).join("") || '<span class="muted">—</span>'}</div>
      <div class="xsec"><b>${t("Referenced by")}</b>${inn.map(([a, c]) => `<span class="li">${ic("arrow-left", "sm")}<span class="t">${a}.<span class="mono">${c}</span></span></span>`).join("") || '<span class="muted">—</span>'}</div>
      <div class="acts2"><button class="b sm">${ic("play", "sm")}${t("Query this table")}</button><button class="b sm">${t("Show neighbours")}</button></div></aside>`;
  }
  function erPage(o = {}) {
    const { sel = "orders", z = 76, side = true, view = "diagram", fail = false, scope = "public" } = o;
    const tables = o.tables ?? ER;
    const actions = arCtl({ every: "Off", failed: fail, when: fail ? "10:38" : "10:42:05" }) + `<button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button>`;
    const sub = o.sub ?? `<b>orders-prod</b> · ${t("{n} tables · {r} relations", { n: Object.keys(tables).length, r: FKS.filter(([a, , b]) => tables[a] && tables[b]).length })}`;
    const head = head2(o.title ?? t("Diagram of {s}", { s: scope }), sub, actions);
    let body;
    if (view === "list") {
      body = `<div class="xcanvas" style="background: transparent">${erTool(100, "List").replace('class="xtool"', 'class="xtool" style="position: static; margin: var(--by-space-inset-sm) var(--by-space-inset-lg); width: max-content"')}
        <table class="xtbl" aria-label="${t("Tables and relations")}">${tblH([[t("Table"), 220], [t("Columns"), 100, "r"], [t("Rows"), 120, "r"], [t("References"), 0], [t("Referenced by"), 0]])}<tbody>${Object.entries(ER).map(([tn, [, , n, cols]]) => `<tr${tn === sel ? ' class="sel"' : ""}><td class="lnk">${tn}</td><td class="r">${cols.length}</td><td class="r">${rowsShort(n)}</td><td>${FKS.filter((f) => f[0] === tn).map(([, c, b]) => `<span class="mono">${c}</span> → ${b}`).join(", ") || "—"}</td><td>${FKS.filter((f) => f[2] === tn).map(([a, c]) => `${a}.<span class="mono">${c}</span>`).join(", ") || "—"}</td></tr>`).join("")}</tbody></table>
        <p class="xcap" style="padding: var(--by-space-stack-md) var(--by-space-inset-lg)">${t("The diagram as a list, for screen readers and keyboard use. Tab moves between tables in the diagram too.")}</p></div>`;
    } else {
      const cards = Object.entries(tables).map(([tn, v]) => erCard(tn, v, { sel: tn === sel, dim: o.focus && !o.focus.includes(tn), change: o.changes?.[tn], label: o.labels?.[tn] })).join("");
      body = `<div class="xcanvas" role="application" aria-label="${at(t("Diagram of {s}", { s: scope }))}">${erTool(z)}<div class="xworld" style="transform: translate(${o.ox ?? 24}px, ${o.oy ?? 64}px) scale(${z / 100})">${erEdges(tables, o.fks ?? FKS, { hi: o.focus ? sel : sel })}${cards}</div>${o.mini === false ? "" : ER_MINI}${o.note ?? ""}</div>`;
    }
    const region = `<div class="xreg"${o.flush ? ' style="margin-top: 0; border-top: 0"' : ""}>${body}${side && view !== "list" ? (o.sideHtml ?? erSide(sel)) : ""}</div>`;
    return o.flush ? region : `<div class="dq">${head}${region}</div>`;
  }
  // The region alone, for the compare page's Diagram tab.
  const erRegion = (o) => erPage({ ...o, flush: true });

  // ---------- EXPLAIN (DOC-19 §3.2): the plan as a tree, a table and its JSON, in the query tab's result region ----------
  // A node: [id, parent, type, relation, est, actual, ms, share, loops, x, y, tags]
  const PLAN = [
    ["n1", null, "Limit", "", 1000, 1000, 412.6, 0.1, 1, 300, 12],
    ["n2", "n1", "Sort", "top-N heapsort · Memory 412 kB", 14204, 1000, 412.4, 2, 1, 300, 112],
    ["n3", "n2", "Hash Join", "o.customer_id = c.id", 118, 14204, 404.1, 21, 1, 300, 212, ["est"]],
    ["n4", "n3", "Seq Scan", "public.orders o", 121, 14204, 296.0, 72, 1, 80, 322, ["slow"]],
    ["n5", "n3", "Hash", "Buckets 65536 · 2.9 MB", 48210, 48210, 21.7, 1, 1, 520, 322],
    ["n6", "n5", "Seq Scan", "public.customers c", 48210, 48210, 18.2, 4, 1, 520, 422],
  ];
  // A generic plan (EXPLAIN (GENERIC_PLAN)): estimates only, nothing ran.
  const PLAN_G = [["g1", null, "Update", "public.orders", 1, null, 8.45, 0, 1, 300, 12], ["g2", "g1", "Index Scan", "orders_pkey on public.orders", 1, null, 8.45, 0, 1, 300, 112]];
  const planNode = ([id, , type, rel, est, act, ms, share, loops, x, y, tags = []], sel) => act === null ? `<div class="xnode${id === sel ? " sel" : ""}" style="left: ${x}px; top: ${y}px" role="treeitem" tabindex="0"><span class="nt"><span class="t">${type}</span></span><span class="rel" title="${at(rel)}">${rel}</span><span class="nums"><span>${t("estimated")} <b>${nf(est)}</b></span><span>${t("cost")} <b>${nf(ms, 2)}</b></span></span></div>` : `<div class="xnode${tags.includes("slow") ? " slow" : ""}${id === sel ? " sel" : ""}" style="left: ${x}px; top: ${y}px" role="treeitem" tabindex="0"><span class="nt"><span class="t">${type}</span>${tags.includes("slow") ? bdg("warn sm", t("Slowest")) : ""}${tags.includes("est") ? bdg("warn sm", t("Estimate ×{n}", { n: nf(Math.round(act / est)) }), t("Estimated {e} rows, got {a}", { e: nf(est), a: nf(act) })) : ""}</span><span class="rel" title="${at(rel)}">${rel || "—"}</span><span class="nums"><span>${t("rows")} <b>${nf(act)}</b> / ${nf(est)}</span><span><b>${nf(ms, 1)}</b> ms</span>${loops > 1 ? `<span>×${loops}</span>` : ""}</span><span class="bar" title="${at(t("{p} % of the time", { p: share }))}"><span style="width: ${Math.max(1, share)}%"></span></span></div>`;
  function planTree(sel = "n4", z = 80, nodes = PLAN) {
    const P2 = Object.fromEntries(nodes.map((n) => [n[0], n]));
    const edges = nodes.filter((n) => n[1]).map((n) => { const p = P2[n[1]]; const x1 = p[9] + 116, y1 = p[10] + 84, x2 = n[9] + 116, y2 = n[10]; return `<path class="e${n[0] === sel || n[1] === sel ? " hi" : ""}" d="M${x1} ${y1}C${x1} ${y1 + 14} ${x2} ${y2 - 14} ${x2} ${y2}"/>`; });
    return `<div class="xcanvas" role="tree" aria-label="${t("Plan")}">${zoomTool(z, `${tg([t("Tree"), t("Table"), "JSON"], t("Tree"))}`)}<div class="xworld" style="transform: translate(16px, 52px) scale(${z / 100})"><svg class="xedges" width="800" height="520" aria-hidden="true">${edges.join("")}</svg>${nodes.map((n) => planNode(n, sel)).join("")}</div></div>`;
  }
  function planSide(id = "n4") {
    if (id === "g2") return `<aside class="xside" aria-label="Index Scan"><h3>${ic("branch-fork")}<span class="t">Index Scan · orders_pkey</span></h3><dl class="facts"><dt>${t("Rows")}</dt><dd>${t("{e} estimated", { e: 1 })}</dd><dt>${t("Cost")}</dt><dd class="mono">0.43..8.45</dd><dt>${t("Index condition")}</dt><dd class="mono">(id = $2)</dd></dl>${al("info", "info", t("A generic plan"), t("Planned without the values, so the estimates are the planner's guesses for any value."))}</aside>`;
    const n = PLAN.find((x) => x[0] === id);
    return `<aside class="xside" aria-label="${at(n[2])}"><h3>${ic("branch-fork")}<span class="t">${n[2]} · ${n[3]}</span></h3>
      <dl class="facts"><dt>${t("Rows")}</dt><dd>${t("{a} of {e} estimated", { a: nf(n[5]), e: nf(n[4]) })}</dd><dt>${t("Time")}</dt><dd>${nf(n[6], 1)} ms · ${n[7]} %</dd><dt>${t("Loops")}</dt><dd>${n[8]}</dd><dt>${t("Cost")}</dt><dd class="mono">0.00..41 288.14</dd><dt>${t("Buffers")}</dt><dd>${t("{h} hit · {r} read", { h: nf(9120), r: nf(31744) })}</dd><dt>${t("Filter")}</dt><dd class="mono" title="placed_at >= (now() - '7 days'::interval)">placed_at &gt;= (now() - '7 days'::interval)</dd><dt>${t("Rows removed")}</dt><dd>${nf(1190347)}</dd><dt>${t("Workers")}</dt><dd>—</dd></dl>
      ${al("info", "info", t("Reads every row of orders"), t("An index on {c} would let PostgreSQL read only the last 7 days.", { c: '<code>placed_at</code>' }))}</aside>`;
  }
  function planTable(sel = "n4") {
    const depth = { n1: 0, n2: 1, n3: 2, n4: 3, n5: 3, n6: 4 };
    return `<div class="xscroll">${zoomTool(100, tg([t("Tree"), t("Table"), "JSON"], t("Table"))).replace('class="xtool"', 'class="xtool" style="position: static; margin: var(--by-space-inset-sm) var(--by-space-inset-lg); width: max-content"').replace(/<button class="b ib sm"[^]*?<span class="vsep"><\/span>/, "")}<table class="xtbl" aria-label="${t("Plan")}">${tblH([[t("Node"), 0], [t("Rows"), 130, "r"], [t("Estimated"), 120, "r"], [t("Time"), 110, "r"], [t("Share"), 170], [t("Loops"), 80, "r"]])}<tbody>${PLAN.map((n) => `<tr${n[0] === sel ? ' class="sel"' : ""}><td><span class="tree" style="--d: ${depth[n[0]]}"></span>${depth[n[0]] ? "└ " : ""}<b style="font-weight: 600">${n[2]}</b> <span class="muted mono">${n[3]}</span> ${n[11]?.includes("slow") ? bdg("warn sm", t("Slowest")) : ""}${n[11]?.includes("est") ? bdg("warn sm", t("Estimate ×{n}", { n: nf(Math.round(n[5] / n[4])) })) : ""}</td><td class="r">${nf(n[5])}</td><td class="r">${nf(n[4])}</td><td class="r">${nf(n[6], 1)} ms</td><td><span class="xbarc"><span class="b2"><i style="width: ${n[7]}%"></i></span><span class="p">${n[7]} %</span></span></td><td class="r">${n[8]}</td></tr>`).join("")}</tbody></table></div>`;
  }
  function planJson() {
    const L = ['[', '  {', '    "Plan": {', '      "Node Type": "Limit",', '      "Startup Cost": 41921.33,', '      "Total Cost": 41923.83,', '      "Plan Rows": 1000,', '      "Actual Total Time": 412.613,', '      "Actual Rows": 1000,', '      "Plans": [', '        {', '          "Node Type": "Sort",', '          "Sort Key": ["o.placed_at DESC"],', '          "Sort Method": "top-N heapsort",', '          "Sort Space Used": 412,', '          "Plans": [ … ]', '        }', '      ]', '    },', '    "Planning Time": 0.418,', '    "Execution Time": 412.902', '  }', ']'];
    return `<div class="xddl"><div style="display: flex; align-items: center; gap: var(--by-space-inline-md)">${tg([t("Tree"), t("Table"), "JSON"], "JSON")}<span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy")}</button></div>${monaco(L.map((l) => at(l).replace(/(&quot;|")([^"]*?)("\s*:)/g, '<span class="kw">"$2"</span>:').replace(/: ("[^"]*")/g, ': <span class="s">$1</span>')), { tag: "JSON" })}</div>`;
  }
  // The result region holding a plan: the status, then the tree with the node's pane, or the table, or the JSON.
  function planResult({ view = "tree", sel = "n4", analyze = true, rolled = false, generic = false, narrow = false } = {}) {
    const status = generic ? `${bdg("neu", "GENERIC_PLAN")} ${t("Generic plan: no values, nothing run")}` : analyze ? `${t("Explain analyze · ran in {ms}", { ms: "412.9 ms" })}${rolled ? ` ${bdg("info", `${ic("arrow-reset", "sm")}${t("Rolled back")}`, t("The statement ran inside a transaction that was rolled back. Nothing changed."))}` : ""} ${snap("10:44:02")}` : `${t("Explain · estimates only, not run")} ${snap("10:43:40")}`;
    const bar = `<div class="dq-rbar" role="toolbar" aria-label="${t("Result")}"><span class="st" role="status">${ic("branch-fork", "sm")}${status}</span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy plan")}</button></div>`;
    const body = view === "table" ? planTable(sel) : view === "json" ? planJson() : generic ? `<div class="xrsplit">${planTree("g2", 80, PLAN_G)}${planSide("g2")}</div>` : `<div class="xrsplit">${planTree(sel, narrow ? 56 : 80)}${planSide(sel)}</div>`;
    return bar + body;
  }
  // Run as a SplitButton: the menu holds Explain and Explain analyze (DOC-19 §3.2), never Run again.
  const runSplit = (open) => `<span style="display: inline-flex"><button class="b primary" style="border-start-end-radius: 0; border-end-end-radius: 0">${ic("play", "", true)}${t("Run")}${kbd("Ctrl+Enter")}</button><button class="b primary${open ? " pressed" : ""}" style="border-start-start-radius: 0; border-end-start-radius: 0; border-inline-start: 1px solid var(--by-color-fg-on-accent); padding-inline: var(--by-space-1)" aria-label="${t("More ways to run")}">${ic("chevron-down", "sm")}</button></span>`;

  // The Explain analyze confirmation for a statement that changes data: it runs, then it is rolled back (DOC-19 Open question 5).
  function explainConfirm({ kind = "UPDATE", sql = SQL_WRITE } = {}) {
    const cc = conn("orders-prod");
    return `<div class="scrim"></div><div class="dlg wide sx" role="alertdialog" aria-label="${at(t("Explain analyze {k} on {c}?", { k: kind, c: "orders-prod" }))}">
      <div class="dhd"><h2 class="dt">${t("Explain analyze {k} on {c}?", { k: kind, c: "orders-prod" })}</h2></div>
      <div class="dbd"><dl class="dl"><dt>${t("Profile")}</dt><dd><b>orders-prod</b></dd><dt>${t("Server")}</dt><dd class="mono">${cc.host}:${cc.port} · ${cc.db}</dd><dt>${t("Risk")}</dt><dd>${riskBdg("write")} <span class="mono">${kind}</span></dd></dl>
        <div class="stmtb">${sql.map(sq).join("\n")}</div>
        <div class="stack"><b>${t("What happens")}</b><span>${t("The statement runs to be measured, then it is rolled back. Its locks are held while it runs.")}</span></div></div>
      <div class="df"><span class="note l" title="${at(t("The audit log keeps the statement's kind, its SHA-256 and the row count, never its text."))}">${ic("history")}${t("Recorded as {u}", { u: P.carol.n })}</span><button class="b">${t("Cancel")}</button><button class="b primary">${t("Explain analyze")}</button></div></div>`;
  }

  // ---------- Schema compare (DOC-19 §3.3) with snapshots on the server (DOC-33 §8, at most 50 per person) ----------
  const DIFFS = [
    ["add", "Table", "public.stores", "—", "4 columns"],
    ["add", "Column", "public.orders.store_id", "—", "integer, null"],
    ["add", "Constraint", "orders_store_id_fkey", "—", "FOREIGN KEY (store_id) → stores (id)"],
    ["chg", "Column", "public.customers.country", "char(2)", "text"],
    ["chg", "Index", "orders_placed_at_idx", "btree (placed_at)", "btree (placed_at DESC)"],
    ["del", "Column", "public.orders.notes", "text, null", "—"],
    ["del", "Index", "refunds_reason_idx", "btree (reason)", "—"],
    ["del", "Table", "public.coupons", "3 columns", "—"],
  ];
  const chBadge = (c) => bdg({ add: "ok", del: "bad", chg: "warn" }[c], `${{ add: "+", del: "−", chg: "~" }[c]} ${t({ add: "Added", del: "Removed", chg: "Changed" }[c])}`);
  const SNAPS = [["before 0.2 release", "orders-prod · public", "18 Dec 16:05", "84 KB"], ["after the coupon cleanup", "orders-prod · public", "12 Dec 09:12", "86 KB"], ["staging baseline", "orders-staging · public", "2 Dec 14:40", "81 KB"], ["billing before invoices v2", "orders-prod · billing", "28 Nov 11:03", "40 KB"]];
  const srcSel = (label, val, icon) => `<span class="field" style="flex: 1; min-width: 0"><label style="font-weight: var(--by-font-weight-regular); color: var(--by-color-fg-muted); font-size: var(--by-text-caption-1-size)">${label}</label><span class="in val" style="height: var(--by-size-control-md)">${ic(icon, "sm")}<span class="t">${val}</span>${ic("chevron-down", "sm")}</span></span>`;
  function compareBar({ from = t("Snapshot “{n}” · {w}", { n: "before 0.2 release", w: "18 Dec 16:05" }), to = t("{c} · {s} · live", { c: "orders-prod", s: "public" }), fromIcon = "stack", toIcon = "database" } = {}) {
    return `<div class="pg-bar" style="align-items: flex-end">${srcSel(t("From"), from, fromIcon)}<button class="b ib" aria-label="${t("Swap")}" title="${t("Swap")}">${ic("arrow-right")}</button>${srcSel(t("To"), to, toIcon)}<button class="b">${ic("stack")}${t("Snapshots")}${ic("chevron-down", "sm")}</button><button class="b primary">${t("Compare")}</button></div>`;
  }
  function comparePage(o = {}) {
    const { view = "list", state = "" } = o;
    const head = head2(t("Compare schemas"), o.sub ?? t("Shows what turns From into To. Mightyconsole does not apply it."), `<button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button>`);
    const counts = { add: 3, chg: 2, del: 3 };
    const tabs = stabs2([["list", t("Differences"), 8], ["diagram", t("Diagram")], ["ddl", "DDL"]], view);
    let body = "";
    if (state === "same") body = bigState("checkmark-circle", t("No differences"), t("{a} and {b} have the same tables, columns, constraints and indexes.", { a: "orders-staging · public", b: "orders-prod · public" }));
    else if (state === "loading") body = `<div style="padding: var(--by-space-inset-lg); display: flex; flex-direction: column; gap: var(--by-space-stack-md)">${[300, 420, 360, 280, 400].map((w) => skel(w)).join("")}</div>`;
    else if (state === "fail") body = `<div class="dq-msg">${al("bad", "plug-disconnected", t("Unable to read {c}", { c: "orders-staging" }), t("Through {n}: hop 1, SSH host {h}, failed. Connection timed out after 10 s.", { n: "<b>jump-stg</b>", h: '<span class="mono">jump-stg.corp.example:22</span>' }), `<button class="b sm">${t("Try again")}</button><button class="b subtle sm">${t("Open in Settings › Network")}</button>`)}</div>`;
    else if (view === "list") body = `<div class="sub-bar">${tg([t("All"), `${t("Added")} ${counts.add}`, `${t("Changed")} ${counts.chg}`, `${t("Removed")} ${counts.del}`], t("All"))}<span class="flex"></span><span class="muted">${t("{n} differences", { n: 8 })}</span></div>
        <div class="xscroll"><table class="xtbl" aria-label="${t("Differences")}">${tblH([[t("Change"), 140], [t("Kind"), 120], [t("Object"), 300], [t("From"), 0], [t("To"), 0]])}<tbody>${DIFFS.map(([c, k, obj, a, b], i) => `<tr${i === 4 ? ' class="sel"' : ""}><td>${chBadge(c)}</td><td>${t(k)}</td><td class="mono" title="${at(obj)}">${obj}</td><td class="mono" title="${at(a)}">${a}</td><td class="mono" title="${at(b)}">${b}</td></tr>`).join("")}</tbody></table></div>`;
    else if (view === "ddl") {
      const L = ["-- From: snapshot \"before 0.2 release\" (orders-prod · public, 18 Dec 2026 16:05)", "-- To: orders-prod · public, read 21 Dec 2026 10:42", "CREATE TABLE public.stores (", "  id integer PRIMARY KEY,", "  code text NOT NULL,", "  name text NOT NULL,", "  geom geometry(Point, 4326)", ");", "ALTER TABLE public.orders ADD COLUMN store_id integer;", "ALTER TABLE public.orders ADD CONSTRAINT orders_store_id_fkey", "  FOREIGN KEY (store_id) REFERENCES public.stores (id);", "ALTER TABLE public.customers ALTER COLUMN country TYPE text;", "DROP INDEX public.orders_placed_at_idx;", "CREATE INDEX orders_placed_at_idx ON public.orders (placed_at DESC);", "ALTER TABLE public.orders DROP COLUMN notes;", "DROP INDEX public.refunds_reason_idx;", "DROP TABLE public.coupons;"];
      const dz = { 12: 1, 14: 1, 15: 1, 16: 1 };
      body = `<div class="xddl"><div style="display: flex; align-items: center; gap: var(--by-space-inline-md)"><span class="muted">${t("Read only. {n} statements remove something.", { n: 4 })}</span>${inf(t("Mightyconsole shows this DDL to read and copy. It does not run it. Pasted into a query tab, each statement is classified and confirmed like any other."))}<span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy")}</button><button class="b subtle sm">${ic("arrow-download", "sm")}${t("Download .sql")}</button></div>${monaco(L.map(sq), { gut: dz, tag: "PostgreSQL" }).replace(/(<div class="mon-g">)([^]*?)(<\/div>)/, (m, a, b, c) => a + b.replace(/<span class="dz">(\d+)<\/span>/g, '<span class="dz" title="Destructive">$1</span>') + c)}</div>`;
    } else body = erRegion({ side: false, sel: "orders", z: 76, changes: { stores: "add", coupons: "del" }, tables: { ...ER, orders: [ER.orders[0], ER.orders[1], ER.orders[2], [...ER.orders[3].slice(0, 2), [...ER.orders[3][2], "add"], ...ER.orders[3].slice(3), ["notes", "text", "", true, "del"]]], customers: [ER.customers[0], ER.customers[1], ER.customers[2], [...ER.customers[3].slice(0, 3), ["country", "text", "", true, "chg"], ER.customers[3][4]]], coupons: [0, 420, 0, [["id", "bigint", "pk", false, "del"], ["code", "text", "", false, "del"], ["percent", "integer", "", false, "del"]]] }, fks: [...FKS.filter((f) => f[1] !== "store_id"), ["orders", "store_id", "stores", "add"]], mini: false, note: `<div class="xtool" style="top: auto; bottom: var(--by-space-inset-sm)">${chBadge("add")}${chBadge("chg")}${chBadge("del")}<span class="xcap">${t("Glyphs and borders too, not colour alone")}</span></div>` });
    return `<div class="dq">${head}${compareBar(o.bar)}${state ? "" : tabs}${state ? `<div class="xreg" style="flex-direction: column">${body}</div>` : `<div style="flex: 1; min-height: 0; display: flex; flex-direction: column">${body}</div>`}</div>`;
  }
  // The snapshots, a Popover under the Snapshots button: kept on the server for this person, 50 at most.
  function snapsPop({ full = false } = {}) {
    const n = full ? 50 : 4;
    return `<div class="xpopover" style="left: 820px; top: 190px; width: 520px" role="dialog" aria-label="${t("Snapshots")}"><b>${t("Snapshots")}</b>
      <table class="xtbl" style="margin-inline: calc(-1 * var(--by-space-inset-md)); width: calc(100% + 2 * var(--by-space-inset-md))">${tblH([[t("Name"), 0], [t("Schema"), 170], [t("Taken"), 104], ["", 40]])}<tbody>${SNAPS.map(([nm, sc, w], i) => `<tr${i === 0 ? ' class="hov"' : ""}><td title="${at(nm)}">${nm}</td><td class="muted">${sc}</td><td class="muted">${w}</td>${rowMore()}</tr>`).join("")}${full ? `<tr><td colspan="4" class="muted">${t("and {n} more", { n: 46 })}</td></tr>` : ""}</tbody></table>
      ${full ? al("warn", "warning", t("50 snapshots kept, the most"), t("Delete one to save another.")) : ""}
      <div style="display: flex; align-items: center; gap: var(--by-space-inline-md)"><span class="xcap">${t("{n} of 50 · private to this account", { n })}</span><span class="flex"></span>${full ? offBtn(t("Save snapshot of {s}", { s: "public" }), t("50 snapshots kept, the most. Delete one to save another.")) : `<button class="b">${ic("save")}${t("Save snapshot of {s}", { s: "public" })}</button>`}</div></div>`;
  }
