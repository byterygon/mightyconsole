  // ---------- Frames (TSK-65) ----------
  const SCREENS = [];
  // size: [width, height] for the narrow frames (guidelines §6, 1280 × 720); 1440 × 900 otherwise.
  const add = (part, id, title, html, notes, size) => SCREENS.push({ part, id, title, html, notes, size });
  const C = (list) => `<p>${list}</p>`;
  const F = (o) => frame({ user: o.user ?? "carol", page: o.page, overlay: o.overlay ?? "", paneOpts: pane2(o.pane ?? {}), tabs: o.tabs ?? [{ title: t("Query 1 · {c}", { c: "orders-prod" }), sel: true }], c: "orders-prod", state: o.state });
  const Q = (qo, fo = {}) => F({ ...fo, user: qo.user ?? fo.user, page: queryPage(qo) });
  const withSplit = (html, open) => html.replace(/<button class="b primary" title="[^"]*">[^]*?<\/button>/, runSplit(open));
  const tabMap = (n) => [{ title: t("Query 1 · {c}", { c: "orders-prod" }) }, { title: t("Map · {t}", { t: n }), icon: "globe", sel: true }];
  const DIAG_C = C("<b>DiagramCanvas</b> (new, Byterygon UI, DOC-33 §8; Open question 39: <code>GraphView</code> grown), <code>Toolbar</code> floating at the top left, <code>ToggleGroup</code> (Diagram, List), <code>DropdownMenu</code> (layout, columns), <code>Badge</code>, <code>Tooltip</code>, <code>Table</code> (the list), the app's <b>AutoRefreshControl</b>, the ER card (app code).");
  const PLAN_C = C("<code>SplitButton</code> (Run, with Explain and Explain analyze), <b>DiagramCanvas</b> with the plan node (app code), <code>ToggleGroup</code> (Tree, Table, JSON), <code>Table</code>, <code>CodeEditor</code> read only, <code>DescriptionList</code>, <code>Badge</code>, <code>Alert</code>.");
  const AN_C = C("<code>ToggleButton</code> (Chart, Profile, Pivot, Map), <code>Chart</code>, <code>ToggleGroup</code>, <code>Select</code>, <code>Tag</code> (the Y columns), <code>DescriptionList</code>, <code>Table</code> (the pivot), <code>InfoHint</code>; the panel is the result's side region, like the cell viewer's sheet but kept open beside the grid.");
  const MAP_C = C("<b>MapView</b> (new, app code: MapLibre CSP build, Open question 46), <code>Toolbar</code> floating, <code>Popover</code> (basemap), <code>RadioGroup</code>, <code>FileInput</code> (PMTiles), <code>Select</code>, <code>DescriptionList</code> in the feature's popup, <code>Alert</code>, <code>EmptyState</code>.");
  const PERF_C = C("<code>Tabs</code>, <code>Stat</code> cards (§4.11, no chart inside), <code>Chart</code> in its own region, <code>Table</code>, <code>ToggleGroup</code>, <code>SearchInput</code>, <code>DropdownMenu</code> (row ⋯), <code>Meter</code>, <code>Badge</code>, the app's <b>AutoRefreshControl</b>.");

  // 1 Entries under an open connection
  const MENU_STORES = () => menu2(236, 572, [["play", t("Query this table")], ["flow", t("Show diagram")], ["globe", t("Open map"), { d: "geom" }], "-", ["copy", t("Copy name")]]);
  add("entries", "e-table", "A table with a geometry column · its menu: Show diagram, Open map", () => Q({ res: "notrun" }, { pane: { sel: "stores" }, overlay: MENU_STORES() }),
    [["Entries", "<p>DOC-33 §2: under an open connection, Performance is a row of its own; Show diagram is on every schema and table; Open map only on a table with a geometry or geography column, marked with the globe (Open question 40). The same commands are in the palette.</p>"], ["Components", C("<code>Tree</code>, <code>DropdownMenu</code> (row ⋯ and right click), <code>Icon</code>, <code>Tooltip</code>.")]]);
  add("entries", "e-schema", "A schema's menu · Show diagram, Compare schemas, Save snapshot", () => Q({ res: "notrun" }, { pane: { sel: "public" }, overlay: menu2(236, 284, [["flow", t("Show diagram")], ["stack", t("Compare schemas…")], ["save", t("Save snapshot")], "-", ["copy", t("Copy name")]]) }),
    [["Schema", "<p>A schema opens its ER diagram (up to 150 tables), its comparison, or saves a snapshot of itself to the server.</p>"]]);
  add("entries", "e-conn", "The connection's menu · Performance, Compare schemas", () => Q({ res: "notrun" }, { overlay: menu2(236, 188, [["flash", t("Performance"), { kbd: "Ctrl+Shift+M" }], ["stack", t("Compare schemas…")], "-", ["edit", t("Edit connection…")], ["plug-disconnected", t("Disconnect")]]) }),
    [["Connection", "<p>Performance is both a row under the open connection and in its menu, with DOC-19's shortcut.</p>"]]);

  // 2 The ER diagram
  const tabD = (n) => [{ title: t("Query 1 · {c}", { c: "orders-prod" }) }, { title: t("Diagram · {s}", { s: n }), icon: "flow", sel: true }];
  add("er", "d-er", "ER diagram of public · orders selected, its details in the pane", () => F({ page: erPage({}), tabs: tabD("public"), pane: { sel: "public" } }),
    [["Pattern", "<p>Map or diagram (§4.7): the full region, the toolbar floating at the top left (fit, zoom, layout, columns, Diagram or List, Export), the selected table's details in a pane on the right. Cards show the columns with key glyphs, the type and <i>null</i> where allowed; an edge runs from the foreign key (many) to the key (one). Layout by dagre in a Worker.</p>"], ["Current", "<p>The diagram is read from the database, so the header has auto refresh, Off by default (AGENTS.md).</p>"], ["Keyboard", "<p>Tab moves between tables, the arrow keys follow the edges, Enter opens the table's query. List is the text alternative.</p>"], ["Components", DIAG_C]]);
  add("er", "d-er-neighbours", "A table and its neighbours · orders at depth 1", () => F({ page: erPage({ title: t("Diagram of {s}", { s: "orders" }), sub: `<b>orders-prod</b> · ${t("orders and its neighbours, depth {d}", { d: 1 })}`, focus: ["orders", "customers", "stores", "order_items", "payments"] }), tabs: tabD("orders"), pane: { sel: "orders" } }),
    [["Neighbours", "<p>From a table: the table and the tables one or two foreign keys away (Depth 1 or 2 in the ⋯ menu). Here drawn on the schema's layout with the rest dimmed, to show which are neighbours.</p>"]]);
  add("er", "d-er-list", "The text alternative · tables and relations as a list", () => F({ page: erPage({ view: "list" }), tabs: tabD("public"), pane: { sel: "public" } }),
    [["Text alternative", "<p>§4.7: every diagram has a list one click away; the same ToggleGroup returns to the diagram.</p>"]]);
  add("er", "d-er-one", "One table · centred, not in a corner", () => F({ page: erPage({ title: t("Diagram of {s}", { s: "refunds" }), sel: "refunds", z: 100, tables: { refunds: [0, 0, 21877, ER.refunds[3]] }, ox: 276, oy: 260, sub: `<b>orders-prod</b> · ${t("{n} tables · {r} relations", { n: 1, r: 0 })}`, mini: false, sideHtml: erSide("refunds") }), tabs: tabD("refunds"), pane: { sel: "refunds" } }),
    [["One", "<p>§4.7 stress: one node is centred. Its references still list in the pane.</p>"]]);
  const LONGT = "orders_eu_west_1_production_replica_reporting_readonly_2026_archive_partitioned";
  add("er", "d-er-long", "Long names · an 80-character table name", () => F({ page: erPage({ labels: { orders: LONGT }, sideHtml: erSide("orders").replace("public.orders", "public." + LONGT) }), tabs: tabD("public"), pane: { sel: "public" } }),
    [["Stress", "<p>A long name truncates in the card and in the pane's title, full in the tooltip; the card keeps its width so the layout does not move.</p>"]]);
  add("er", "d-er-limit", "Many · 412 tables, more than one diagram shows", () => F({ page: `<div class="dq">${head2(t("Diagram of {s}", { s: "audit" }), `<b>orders-prod</b> · ${t("{n} tables", { n: 412 })}`)}<div class="xreg">${bigState("flow", t("{n} tables are more than one diagram shows", { n: 412 }), t("A diagram shows up to 150 tables. Pick the tables, or start from one table and its neighbours."), `<button class="b primary">${t("Pick tables…")}</button><button class="b">${t("Start from a table…")}</button>`)}</div></div>`, tabs: tabD("audit"), pane: { sel: "audit" } }),
    [["Many", "<p>DOC-19 Open question 10's default: 150 tables per diagram; above, the person picks a subset. The list view still shows every table.</p>"]]);
  add("er", "d-er-loading", "Loading · reading keys and relations", () => F({ page: `<div class="dq">${head2(t("Diagram of {s}", { s: "public" }), `<b>orders-prod</b> · ${t("Reading tables and relations…")}`)}<div class="xreg"><div class="xcanvas">${[[40, 60], [320, 120], [600, 40], [600, 250], [40, 280]].map(([x, y]) => `<div class="skr" style="position: absolute; left: ${x}px; top: ${y}px; width: 180px; height: 150px; border-radius: var(--by-radius-md)"></div>`).join("")}</div></div></div>`, tabs: tabD("public"), pane: { sel: "public" } }),
    [["Loading", "<p>Skeleton cards in the diagram's shape after 300 ms (§4.10).</p>"]]);
  add("er", "d-er-fail", "Failing · an auto refresh failed: the diagram stays, the header says so", () => F({ page: erPage({ fail: true }), tabs: tabD("public"), pane: { sel: "public", failed: true, every: "30 s" } }),
    [["Failing", "<p>AGENTS.md: an error keeps the old data and says when it was read.</p>"]]);
  add("er", "d-er-export", "Export the diagram · SVG or PNG, a browser download", () => F({ page: erPage({}), tabs: tabD("public"), pane: { sel: "public" }, overlay: `<div class="scrim"></div><div class="dlg sx" role="dialog" aria-label="${t("Export the diagram")}"><div class="dhd"><h2 class="dt">${t("Export the diagram")}</h2></div><div class="dbd">${field(t("Format"), radios(["SVG", "PNG"], "SVG"))}${field(t("What to export"), radios([t("The whole diagram"), t("What is in view")], t("The whole diagram")))}</div><div class="df"><button class="b">${t("Cancel")}</button><button class="b primary">${ic("arrow-download")}${t("Export")}</button></div></div>` }),
    [["Export", "<p>DOC-33 §7: a browser download, no save dialog of the server. The diagram's colours are the theme's.</p>"]]);

  // 3 EXPLAIN
  add("plan", "p-menu", "Run's menu · Explain and Explain analyze", () => F({ page: withSplit(queryPage({ res: "notrun" }), true), overlay: menu2(376, 176, [["branch-fork", t("Explain"), { kbd: "Ctrl+E" }], ["timer", t("Explain analyze"), { kbd: "Ctrl+Shift+E" }]], 300) }),
    [["SplitButton", "<p>§4.12: Run stays the main action; the menu holds the two other ways to run, never Run again. Explain only plans. Explain analyze runs the statement.</p>"], ["Rights", "<p>DOC-33 §4: <code>db.explain</code> is authorised as its statement: Read with <code>db.read</code>, Write with <code>db.write</code>, Destructive with <code>db.destroy</code> and the typed name (Open question 41).</p>"]]);
  const planQ = (o, fo = {}) => F({ ...fo, page: queryPage({ edH: 96, res: "html", resHtml: planResult(o), ...(fo.q ?? {}) }) });
  add("plan", "p-tree", "Explain analyze · the plan as a tree, the slowest node and the worst estimate marked", () => planQ({}),
    [["Plan", "<p>DOC-19 §3.2: node, relation, rows got against estimated, time, the share of time as a bar. The slowest node and the worst estimate carry a badge with a word. The selected node's facts are in the pane on the right.</p>"], ["Snapshot", "<p>A plan is a result: a snapshot, run again to update.</p>"], ["Components", PLAN_C]]);
  add("plan", "p-table", "The plan as a table", () => planQ({ view: "table" }), [["Table", "<p>The same nodes indented, for reading and sorting by time. Also the text alternative of the tree.</p>"]]);
  add("plan", "p-json", "The plan's JSON", () => planQ({ view: "json" }), [["JSON", "<p>EXPLAIN (FORMAT JSON) as PostgreSQL wrote it, read only, with Copy. Never written to the audit log (DOC-33 §6).</p>"]]);
  add("plan", "p-write", "Explain analyze of an UPDATE · it runs, then it is rolled back", () => Q({ sql: SQL_WRITE, risk: "write", kind: "UPDATE", res: "notrun" }, { overlay: explainConfirm() }),
    [["Write", "<p>Explain analyze runs the statement. For a Write it asks first and runs inside BEGIN … ROLLBACK (DOC-19 Open question 5; Open question 42). Carol holds <code>db.write</code>. A Destructive statement gets the typed connection name instead, as for Run.</p>"]]);
  add("plan", "p-viewer", "Bob, viewer · Explain of an UPDATE is refused: it needs db.write", () => Q({ user: "bob", sql: SQL_WRITE, risk: "write", kind: "UPDATE", res: "html", resHtml: resultBar(`${ic("error-circle", "sm badc")}${t("Not allowed")}`, { rows: false }) + `<div class="dq-msg">${al("bad", "lock-closed", t("Not allowed: Explain of {k} needs {p}", { k: "UPDATE", p: "<code>db.write</code>" }), needLine("db.write", "bob"), `<button class="b sm">${t("Copy access request")}</button>`)}<dl class="facts"><dt>${t("Statement")}</dt><dd>${t("Not run. Nothing changed.")}</dd></dl></div>` }, { user: "bob" }),
    [["As its statement", "<p>DOC-33 §4 authorises <code>db.explain</code> as its statement, so even a plain Explain of an UPDATE needs <code>db.write</code>. Drawn as the spec says; Open question 41 asks whether a plain Explain should count as Read.</p>"]]);
  add("plan", "p-generic", "A top statement explained · a generic plan, nothing run", () => F({ tabs: [{ title: t("Performance · {c}", { c: "orders-prod" }), icon: "flash" }, { title: t("Plan · {c}", { c: "orders-prod" }), icon: "branch-fork", sel: true }], page: queryPage({ edH: 76, sql: ["EXPLAIN (GENERIC_PLAN)", "UPDATE public.orders SET status = $1 WHERE id = $2;"], risk: "write", kind: "UPDATE", res: "html", resHtml: planResult({ generic: true, analyze: false }), name: t("Plan") }) }),
    [["Generic plan", "<p>DOC-19 §3.2: a top statement's plan with <code>EXPLAIN (GENERIC_PLAN)</code>, PostgreSQL 16 and later; on 15 the item is off with the version in its reason. Its risk is the statement's (Open question 41).</p>"]]);
  add("plan", "p-narrow", "Narrow · the plan at 1280 × 720", () => planQ({ narrow: true }, { q: { edH: 60 } }), [["Narrow", "<p>The pane keeps its width; the tree zooms out to fit.</p>"]], [1280, 720]);

  // 4 Schema compare
  const tabK = () => [{ title: t("Query 1 · {c}", { c: "orders-prod" }) }, { title: t("Compare · {s}", { s: "public" }), icon: "stack", sel: true }];
  const K = (o, fo = {}) => F({ tabs: tabK(), pane: { sel: "public" }, page: comparePage(o), ...fo });
  add("compare", "k-list", "Compare a snapshot with the live schema · the differences", () => K({}),
    [["Pattern", "<p>A page (a tab): From and To, Compare as its primary, then Differences, Diagram and DDL as tabs (§4.4). The list is a Table (§4.3): change, kind, object, From, To. Each change has a word and a glyph, never colour alone.</p>"], ["Sources", "<p>DOC-19 §3.3: two connections, two schemas, or a snapshot against live. Snapshots are on the server, per person, at most 50 (DOC-33 Open question 10).</p>"], ["Components", C("<code>Select</code> (grouped: connections, snapshots), <code>Button</code>, <code>Tabs</code>, <code>ToggleGroup</code>, <code>Table</code>, <code>Badge</code>, <code>Popover</code>, <b>DiagramCanvas</b>, <code>CodeEditor</code> read only.")]]);
  add("compare", "k-pick", "Picking From · a connection's schema or a snapshot", () => K({}, { overlay: menu2(400, 206, [t("Connections"), ["database", "orders-prod · public"], ["database", "orders-staging · public"], ["database", "analytics-replica · public"], ["database", t("Another schema…")], t("Snapshots"), ["stack", "before 0.2 release", { d: "18 Dec", hi: true }], ["stack", "after the coupon cleanup", { d: "12 Dec" }], ["stack", "staging baseline", { d: "2 Dec" }]], 380) }),
    [["Select", "<p>One Select with two groups. The schema is picked with the connection; a snapshot already holds its schema.</p>"]]);
  add("compare", "k-diagram", "The differences on the ER diagram", () => K({ view: "diagram" }),
    [["Diagram", "<p>The schema's diagram with the changes marked: added green and solid, removed red and dashed, changed amber; a + − ~ glyph on each column and the word on each card.</p>"]]);
  add("compare", "k-ddl", "The DDL that turns From into To · read only, never run", () => K({ view: "ddl" }),
    [["DDL", "<p>DOC-19 §3.3: generated to read and copy; Mightyconsole does not apply it. Lines that remove something are marked in the gutter. Copy and a .sql download, no Run (Open question 43).</p>"]]);
  add("compare", "k-snapshots", "Snapshots · kept on the server for this person", () => K({}, { overlay: snapsPop() }),
    [["Snapshots", "<p>A Popover under Snapshots: the person's own, newest first, each with Rename and Delete in ⋯. Save snapshot names it from the schema and the time, renamed later (Open question 44).</p>"]]);
  add("compare", "k-full", "Snapshots · 50 of 50, Save is off with the reason", () => K({}, { overlay: snapsPop({ full: true }) }),
    [["Cap", "<p>DOC-33 Open question 10: at most 50. Save is off and says why.</p>"]]);
  add("compare", "k-same", "Empty · no differences", () => K({ state: "same", bar: { from: "orders-staging · public", to: "orders-prod · public", fromIcon: "database" } }), [["Empty", "<p>§4.10: what was compared and that it matched.</p>"]]);
  add("compare", "k-loading", "Loading · reading both schemas", () => K({ state: "loading" }), [["Loading", "<p>Skeleton rows after 300 ms.</p>"]]);
  add("compare", "k-fail", "Failing · one side could not be read", () => K({ state: "fail", bar: { from: "orders-staging · public", to: "orders-prod · public", fromIcon: "database" } }),
    [["Failing", "<p>The failing side and its hop, as every connection error (DOC-29), with Try again.</p>"]]);
  add("compare", "k-long", "Long names · an 80-character snapshot and connection", () => K({ bar: { from: t("Snapshot “{n}” · {w}", { n: "before-the-orders-eu-west-1-production-replica-reporting-readonly-2026-migration", w: "18 Dec 16:05" }), to: `${LONG} · public · live` } }),
    [["Stress", "<p>Both Selects truncate with the full value in the tooltip; Compare stays on the row.</p>"]]);

  // 5 Analytics on a result
  const AQ = (kind, o = {}, fo = {}) => Q({ sql: kind === "chart" ? SQL_DAILY : SQL_READ, cur: 0, edH: 120, res: "html", resHtml: resWithPanel(kind, o), ...(fo.q ?? {}) }, fo);
  add("analytics", "a-chart", "Chart · revenue per day by currency, over the loaded rows", () => AQ("chart"),
    [["Pattern", "<p>DOC-19 §4.1: Chart in the result's toolbar opens a panel beside the grid: type, X, series, Y, aggregation. Drawn from the loaded rows in the Worker, decimated per pixel. Each series has a chart colour, a dash and a marker.</p>"], ["Kept", "<p>The chart's settings stay with the tab, in the browser like the tab's SQL (DOC-33 Open question 6).</p>"], ["Components", AN_C]]);
  add("analytics", "a-chart-bar", "Chart · bars, 10 days", () => AQ("chart", { type: "Bar" }), [["Bar", "<p>Grouped bars; the second and third series are lighter and keep their order.</p>"]]);
  add("analytics", "a-chart-none", "Empty · nothing to chart", () => Q({ cur: 0, edH: 120, res: "html", resHtml: resultBar2(`${took(1000, "61 ms")} ${snap()}`, { panel: "chart" }) + `<div class="xrsplit"><div class="g">${grid([COLS[1], COLS[2], COLS[4]], ROWS.map((r) => [r[1], r[2], r[4]]))}</div>${chartPanel({ none: true })}</div>` }),
    [["Empty", "<p>A result without numbers: the panel says why, the grid stays.</p>"]]);
  add("analytics", "a-profile", "Column profile · total_cents", () => AQ("profile", { selCell: [3, 3] }),
    [["Profile", "<p>DOC-19 §4.2: count, NULL, distinct (approximate above 100,000), min, max, mean, a histogram and the most common values. Opened from the column's header menu or here.</p>"]]);
  add("analytics", "a-profile-partial", "Column profile of text · over the rows loaded so far", () => AQ("profile", { partial: true, text: true }),
    [["Partial", "<p>A paused or limited stream: the footer says the profile covers the loaded rows only.</p>"]]);
  add("analytics", "a-pivot", "Pivot · status by currency, sum of total_cents", () => AQ("pivot"),
    [["Pivot", "<p>Over the loaded rows, inside the grid's 256 MiB budget. <i>Run on the server</i> writes the GROUP BY into a new tab (Open question 45 for the table it uses).</p>"]]);
  add("analytics", "a-pivot-sql", "Run on the server · the GROUP BY in a new tab, not run", () => F({ tabs: [{ title: t("Query 1 · {c}", { c: "orders-prod" }) }, { title: t("Query 3 · {c}", { c: "orders-prod" }), sel: true, dirty: true }], page: queryPage({ name: t("Query 3"), sql: ["-- Pivot of Query 1: status by currency, sum of total_cents", "SELECT status,", "       sum(total_cents) FILTER (WHERE currency = 'EUR') AS \"EUR\",", "       sum(total_cents) FILTER (WHERE currency = 'GBP') AS \"GBP\",", "       sum(total_cents) FILTER (WHERE currency = 'VND') AS \"VND\",", "       sum(total_cents) AS total", "FROM (", "  SELECT o.id, c.email, o.status, o.total_cents, o.currency, o.placed_at, o.metadata", "  FROM public.orders o JOIN public.customers c ON c.id = o.customer_id", "  WHERE o.placed_at >= now() - INTERVAL '7 days'", ") AS q", "GROUP BY status;"], edH: 260, cur: 11, res: "notrun" }) }),
    [["New tab", "<p>The statement is written, never run by itself: the person reads it and presses Run. It wraps the original statement, so the risk is classified as usual.</p>"]]);
  const ROWS2 = () => resultBar2(`${took(1000, "84 ms")} ${snap()}`) + grid(COLS, ROWS, { vs: [0, "36px"] });
  add("analytics", "a-export", "Export · Parquet and Arrow join CSV, TSV and JSON Lines", () => Q({ res: "html", resHtml: ROWS2() }, { overlay: exportDlg2({ open: true }) }),
    [["Formats", "<p>DOC-33 §8: Parquet and Arrow IPC through <code>db.export</code>: Read statements only, 256 MiB, a browser download. Five formats make the RadioGroup a Select (§4.12).</p>"]]);
  add("analytics", "a-openin", "Open in · the person's BI tools", () => Q({ res: "html", resHtml: ROWS2() }, { overlay: openInMenu(1060, 392) }),
    [["Links", "<p>DOC-33 §7: an ordinary link from the person's URL template, opened in a new tab with <code>rel=noopener</code>. The server makes no request. The statement goes into the link, said in the menu (Open question 47).</p>"]]);
  add("analytics", "a-bi-settings", "Settings › Databases · BI tools, one open", () => F({ tabs: [{ title: t("Query 1 · {c}", { c: "orders-prod" }) }, { title: t("Settings"), icon: "settings", sel: true }], page: settingsBi({ open: true }) }),
    [["Settings", "<p>A full page (§4.1): each BI tool an expander with its name and URL template. Saved at once, in the person's preferences, no Save button.</p>"]]);
  add("analytics", "a-bi-empty", "Empty · no BI tools yet", () => F({ tabs: [{ title: t("Settings"), icon: "settings", sel: true }], page: settingsBi({ empty: true }) }), [["Empty", "<p>One line and one action.</p>"]]);

  // 6 Maps
  const MQ = (o = {}, fo = {}) => Q({ sql: SQL_STORES, cur: 0, edH: 80, res: "html", resHtml: resMap(o) }, fo);
  add("map", "m-results", "Results on a map · a store selected in the map and in the grid", () => MQ(),
    [["Pattern", "<p>DOC-19 §5.2: Map appears in the result's toolbar when a column is geometry or geography. The grid stays on the left; a selected shape selects its row and the reverse; a popup shows the row.</p>"], ["Offline", "<p>MapLibre's CSP build, its worker bundled; tiles reach it through <code>mc-map://</code> over Ambidex (DOC-33 §7). The page connects nowhere new.</p>"], ["Components", MAP_C]]);
  add("map", "m-basemap", "Basemap · a PMTiles file, an MBTiles file on the server, a map source, none", () => MQ({ bmOpen: true, popup: false }, { overlay: basemapPop(746, 368) }),
    [["Basemap", "<p>DOC-33 Open question 8: a PMTiles file is read in the browser and never uploaded; MBTiles files come from the server's <code>basemaps/</code> folder, placed by an operator; a map source is a profile. Offline files draw without place names (DOC-19 Open question 13).</p>"]]);
  add("map", "m-none", "No basemap · the shapes over a WGS 84 grid", () => MQ({ basemap: "none" }), [["None", "<p>Without a basemap the map draws the data over the canvas colour with a grid.</p>"]]);
  add("map", "m-transform", "Another SRID · Transform to WGS 84", () => MQ({ mapHtml: mapView({ feats: "", popup: false, note: al("warn", "warning", t("These shapes use EPSG:{s}", { s: "25832" }), t("The map draws EPSG:4326 and 3857."), `<button class="b sm">${t("Transform to WGS 84")}</button>`) }) }),
    [["SRID", "<p>DOC-19 §5.2: Transform opens a new tab with the statement wrapped in <code>ST_Transform(…, 4326)</code>; nothing runs by itself.</p>"]]);
  add("map", "m-cap", "Many · more than 200,000 shapes", () => MQ({ rows: 1204551, ms: "9.4 s", feats: "points", popup: false, note: al("info", "info", t("Showing the first {n} of {m} shapes", { n: nf(200000), m: nf(1204551) }), t("Open the table as tiles to see all of it."), `<button class="b sm">${ic("globe", "sm")}${t("Open map of {t}", { t: "stores" })}</button>`) }),
    [["Cap", "<p>DOC-19 Open question 9: 200,000 features or 64 MiB decoded; above, the table map.</p>"]]);
  add("map", "m-nowebgl", "No WebGL 2 · the map says so, the grid stays", () => MQ({ state: "nowebgl", popup: false }), [["No WebGL", "<p>DOC-33 §8: WebGL 2 is needed; without it the map region says so and nothing else changes.</p>"]]);
  add("map", "m-narrow", "Narrow · the results map at 1280 × 720", () => MQ({ gw: 380, compact: true }), [["Narrow", "<p>The grid narrows first; the map keeps the rest.</p>"]], [1280, 720]);
  const TM = (o = {}, fo = {}) => F({ tabs: tabMap(o.long ? "delivery_zones_eu_…" : "delivery_zones"), pane: { sel: "delivery_zones", long: o.long }, page: tableMapPage(o), ...fo });
  add("map", "m-table", "A whole table on a map · vector tiles from PostGIS", () => TM(),
    [["Table map", "<p>DOC-19 §5.3: Open map on a table with a geometry column. Tiles come from <code>ST_AsMVT</code> in a read-only transaction; only the shape and the key travel, the other columns load on click.</p>"], ["Current", "<p>The table's data: auto refresh in the header, Off by default.</p>"]]);
  add("map", "m-table-loaded", "A zone's other columns, loaded on click", () => TM({ loaded: true }), [["Load", "<p>One read by key; the popup becomes the row's facts.</p>"]]);
  add("map", "m-table-tiles", "Failing · basemap tiles from the map source did not load", () => TM({ basemap: "source", note: al("warn", "warning", t("{n} basemap tiles did not load from {s}", { n: 12, s: "tiles-internal" }), t("{h} answered 502. The data still draws.", { h: '<span class="mono">tiles.corp.example</span>' }), `<button class="b sm">${t("Try again")}</button>`) }),
    [["Failing", "<p>DOC-19 §5.4: a resource that fails is reported once on the map; the database's shapes do not depend on the basemap.</p>"]]);
  add("map", "m-table-long", "Long names · an 80-character table", () => TM({ long: true }), [["Stress", "<p>The title truncates; the tab names the start.</p>"]]);
  add("map", "m-viewer", "Bob, viewer · a map source he has no right to use", () => MQ({ bmOpen: true, popup: false }, { user: "bob", overlay: basemapPop(746, 368, { viewer: true }) }),
    [["Rights", "<p>Using a map source reads tiles through it, so it needs <code>db.read</code> on that profile (Open question 48). The option stays and says why.</p>"]]);

  // 7 The map source
  const MS = (v, fo = {}) => F({ user: "alice", page: queryPage({ user: "alice", res: "notrun" }), overlay: mapSheet(v), ...fo, pane: { sel: v === "add" || v === "xyz" ? "" : "tiles-internal", ...(fo.pane ?? {}) } });
  add("source", "ms-add", "Add map source · a style URL, a header whose value is a secret", () => MS("add"),
    [["Pattern", "<p>Form sheet (§4.2). DOC-33 §8: a map source is a profile of the Databases tool's map kind, with an owner and a line in the connection tree. Saving it is the approval (Open question 9): no separate dialog.</p>"], ["Rules", "<p>The server fetches with GET only, from the listed origins, no redirect to another origin, 4 MiB per response, a small cache in memory. <code>mapbox://</code> is refused.</p>"], ["Components", C("<code>Sheet</code>, <code>Field</code>, <code>Input</code>, <code>RadioGroup</code>, <code>Select</code>, <code>Collapsible</code>, <code>KeyValueEditor</code> with <code>PasswordInput</code> values, <code>Alert</code>, <code>InfoHint</code>, <code>Button</code>; the shell's Reached from.")]]);
  add("source", "ms-xyz", "Add map source · an XYZ template, vector, 512 px tiles", () => MS("xyz"), [["XYZ", "<p>DOC-19 §5.4: for an XYZ template or TileJSON, Mightyconsole builds the style from the tokens.</p>"]]);
  add("source", "ms-tree", "Its line in the tree · tiles-internal reached through jump-prod", () => MS("secret"),
    [["Line", "<p>The pane lists map sources under the connections (Open question 40). Reached from is the connection tree's line (DOC-29); the outbound policy applies as for every profile.</p>"], ["Secrets", "<p>Header values are write-only: Set, who and when, Replace…</p>"]]);
  add("source", "ms-testok", "Test map source · it works", () => MS("testok"), [["Test", "<p>Fetches the style, one tile and the fonts through the line, on the draft.</p>"]]);
  add("source", "ms-testfail", "Test map source · the style uses a host that is not listed", () => MS("testfail"), [["Failing", "<p>The host named, what to do, and the section already open.</p>"]]);
  add("source", "ms-mapbox", "A mapbox:// address · refused on save", () => MS("mapbox"), [["Refused", "<p>DOC-19 §5.4. The error under the field, on Save (§4.2).</p>"]]);
  add("source", "ms-lost", "Another server · saving removes the stored header values", () => MS("lost"),
    [["Secrets follow the target", "<p>As a connection's password (DOC-33 §3.1): a new origin or line without entering the values again removes them.</p>"]]);
  add("source", "ms-long", "Long names · an 80-character map source", () => MS("long", { pane: { mapSources: [{ name: "tiles-internal-eu-west-1-production-vector-basemap-with-hillshading-and-labels", owner: "Shared" }] } }), [["Stress", "<p>The sheet's title truncates and keeps the close button.</p>"]]);

  // 8 Performance
  const tabP = () => [{ title: t("Query 1 · {c}", { c: "orders-prod" }) }, { title: t("Performance · {c}", { c: "orders-prod" }), icon: "flash", sel: true }];
  const PF = (tab, o = {}, fo = {}) => F({ tabs: tabP(), pane: { sel: "perf" }, page: perfPage(tab, o), ...fo });
  add("perf", "f-overview", "Performance · Overview: summary cards, then 15 minutes of charts", () => PF("over"),
    [["Pattern", "<p>Detail page (§4.4): summary cards (§4.11, no chart inside), then the charts in their own region, then the parts as tabs. Read on the connection's browser session, never a query tab's.</p>"], ["Current", "<p>Auto refresh in the header (AGENTS.md): Every 5 s chosen here, remembered for this kind of screen; it pauses while the tab is hidden. Kept 15 minutes in memory (DOC-19 Open question 8).</p>"], ["Components", PERF_C]]);
  add("perf", "f-off", "First open · auto refresh Off, the charts wait", () => PF("over", { every: "Off", off: true }),
    [["Off", "<p>AGENTS.md: a new screen starts Off. The cards show one reading; the charts say how to start (Open question 49).</p>"]]);
  add("perf", "f-loading", "Loading", () => PF("over", { loading: true }), [["Loading", "<p>Skeleton cards and charts in their shape.</p>"]]);
  add("perf", "f-failed", "Failing · a refresh failed, the old numbers stay", () => PF("over", { failed: true }), [["Failing", "<p>The header says when the numbers are from (AGENTS.md).</p>"]]);
  add("perf", "f-activity", "Activity · sessions, six columns", () => PF("act"),
    [["Table", "<p>§4.3: six columns by default (PID, user and application, state, wait, duration, query); client, backend type and query start are in Columns. Row actions in ⋯.</p>"]]);
  add("perf", "f-menu", "Alice, admin · a session's ⋯ menu: Cancel query, Terminate session", () => PF("act", {}, { user: "alice", overlay: sessMenu(1136, 282) }),
    [["Menu", "<p>The two signals are last, between separators (§4.12). Both are Destructive: <code>db.destroy</code>, the typed PID (DOC-33 §5.4).</p>"]]);
  add("perf", "f-cancel", "Cancel the query of session 48211? · type the PID", () => PF("act", {}, { user: "alice", overlay: signalDlg({ typed: "4821" }) }),
    [["Pattern", "<p>Dialog (§4.8) with DOC-25's typed confirmation; DOC-33 §5.4 makes the phrase the PID. The facts name the session; its query is shown and never recorded.</p>"], ["Words", "<p>The dismiss button reads <i>Keep it running</i>, so Cancel does not sit beside Cancel query.</p>"], ["Audit", "<p>Admission and completion with profile, PID, database user and application (DOC-33 §6).</p>"]]);
  add("perf", "f-terminate", "Terminate session 48211? · the PID typed, the button on", () => PF("act", {}, { user: "alice", overlay: signalDlg({ kind: "terminate" }) }), [["Terminate", "<p>Same dialog; the danger button names the action.</p>"]]);
  add("perf", "f-done", "Cancelled · a toast, the session idle in the list", () => PF("act", { cancelled: true }, { user: "alice", overlay: toast(t("Cancelled the query of session {p}", { p: "48211" })) }), [["Done", "<p>§4.9: the list shows the result too; the toast confirms it.</p>"]]);
  add("perf", "f-refused", "PostgreSQL refused · a superuser's session, the database's message", () => PF("act", {}, { user: "alice", overlay: signalDlg({ refused: true }) }),
    [["Refused", "<p>DOC-19 §6: the database's own privileges still decide; its message is shown with what it means.</p>"]]);
  add("perf", "f-operator", "Carol, operator · Cancel and Terminate off, with the reason", () => PF("act", {}, { overlay: sessMenu(1136, 282, "carol") }),
    [["Rights", "<p>No <code>db.destroy</code>: the items stay, off, with the right and who grants it (Open question 50).</p>"]]);
  add("perf", "f-viewer", "Bob, viewer · a connection user without pg_read_all_stats: other roles' queries hidden", () => PF("act", { viewer: true, hov: -1 }, { user: "bob" }),
    [["Viewer", "<p><code>db.read</code> opens the view for Bob; Cancel and Terminate are off for him as for Carol.</p>"], ["The database decides", "<p>Every person sees what the connection's database user may see. Here <code>app_rw</code> is not in <code>pg_read_all_stats</code> (the other frames assume it is, through <code>pg_monitor</code>), so PostgreSQL hides the query text of other roles; the cell says so in its tooltip.</p>"]]);
  add("perf", "f-blocking", "Activity · the blocking tree", () => PF("act", { view: "blocking" }), [["Blocking", "<p>DOC-19 §6: from <code>pg_blocking_pids</code>, the holder first and its waiters under it.</p>"]]);
  add("perf", "f-locks", "Activity · locks", () => PF("act", { view: "locks" }), [["Locks", "<p><code>pg_locks</code> joined to the relation, waiting locks marked.</p>"]]);
  add("perf", "f-top", "Top statements · by total time", () => PF("top"),
    [["Top", "<p><code>pg_stat_statements</code>: six columns, sorted by total time. ⋯ holds Copy, Explain with a generic plan (PostgreSQL 16+) and Open in a query tab.</p>"]]);
  add("perf", "f-nostat", "Empty · pg_stat_statements is not installed", () => PF("top", { nostat: true }),
    [["Missing", "<p>DOC-19 Open question 7: how a DBA enables it; Mightyconsole never runs CREATE EXTENSION.</p>"]]);
  add("perf", "f-tables", "Tables and indexes · size, reads, dead rows, bloat as an estimate", () => PF("tab"), [["Health", "<p>Bloat is labelled an estimate; a table mostly read by sequential scans is named under the list.</p>"]]);
  add("perf", "f-rep", "Replication and progress", () => PF("rep"), [["Replication", "<p><code>pg_stat_replication</code> with the lag; <code>pg_stat_progress_*</code> with a bar.</p>"]]);
  add("perf", "f-long", "Long names · an 80-character application", () => PF("act", { long: true, hov: 5 }, { user: "alice", overlay: "" }), [["Stress", "<p>The user and application cell truncates, full in the tooltip.</p>"]]);
  add("perf", "f-narrow", "Narrow · Activity at 1280 × 720", () => PF("act", { narrow: true }), [["Narrow", "<p>The query column takes what is left; the others keep their widths.</p>"]], [1280, 720]);

  // ---------- Review sheet ----------
  const PARTS = [
    ["entries", "1 · Entries", "Performance, Show diagram and Open map under an open connection"],
    ["er", "2 · The ER diagram", "Tables, keys and relations, its list, its limits"],
    ["plan", "3 · EXPLAIN", "The plan as a tree, a table and JSON; Explain analyze of a write"],
    ["compare", "4 · Schema compare", "Two schemas or a snapshot, the differences, the diagram and the DDL"],
    ["analytics", "5 · Analytics and BI", "Chart, profile and pivot over the loaded rows; Parquet, Arrow and Open in"],
    ["map", "6 · Maps", "Results and whole tables over an offline basemap"],
    ["source", "7 · The map source", "A profile of the map kind, its line and its secrets"],
    ["perf", "8 · Performance", "Overview, activity, top statements, health, replication; cancel and terminate"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk65db-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk65db-" + k, v); } catch { /* storage off */ } };
  const state = { theme: params.get("theme") ?? read("theme", "auto"), density: params.get("density") ?? read("density", "comfortable"), lang: params.get("lang") ?? read("lang", "en") };
  const solo = params.get("solo");

  function render() {
    LANG = state.lang === "vi" ? "vi" : "en";
    MISSING.clear();
    const host = document.getElementById("parts");
    host.innerHTML = PARTS.map(([k, eyebrow, lead]) => {
      const items = SCREENS.filter((s) => s.part === k && (!solo || s.id === solo));
      if (solo && !items.length) return "";
      return `<section class="part${solo ? " solo-host" : ""}" id="part-${k}">${solo ? "" : `<div class="part-head"><p class="eyebrow">${eyebrow}</p><h2 class="s">${lead}</h2></div>`}
        ${items.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}<div class="frame-wrap" data-w="${s.size?.[0] ?? 1440}" data-h="${s.size?.[1] ?? 900}"${s.size ? ` style="max-width: ${s.size[0]}px"` : ""}><div class="frame-scale"${s.size ? ` style="--frame-w: ${s.size[0]}; --frame-h: ${s.size[1]}"` : ""}>${s.html()}</div></div>${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#components">Components</a><a href="#questions">Open questions</a>';
    // Self-check for the translation: every string a frame drew in Vietnamese has an entry.
    if (LANG === "vi" && MISSING.size) console.warn("databases v0.2 mockup: no Vietnamese for", JSON.stringify([...MISSING]));
    apply();
  }
  const mq = matchMedia("(prefers-color-scheme: dark)");
  function resolvedTheme() {
    if (state.theme !== "auto") return state.theme;
    const root = document.documentElement.getAttribute("data-theme");
    return root === "dark" || root === "light" ? root : mq.matches ? "dark" : "light";
  }
  function apply() {
    const theme = resolvedTheme();
    document.querySelectorAll("[data-frame]").forEach((f) => {
      f.setAttribute("data-theme", theme);
      f.setAttribute("data-density", state.density);
      f.querySelectorAll("[data-theme-label]").forEach((e) => (e.textContent = t(theme === "dark" ? "Dark" : "Light")));
      f.querySelectorAll("[data-density-label]").forEach((e) => (e.textContent = t(state.density === "compact" ? "Compact" : "Comfortable")));
    });
    document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(state[seg.dataset.ctl] === b.dataset.v))));
    fit();
  }
  function fit() {
    document.querySelectorAll(".frame-wrap").forEach((w) => {
      const fw = Number(w.dataset.w), fh = Number(w.dataset.h);
      const s = solo ? 1 : Math.min(1, w.clientWidth / fw);
      w.firstElementChild.style.transform = `scale(${s})`;
      w.style.height = fh * s + "px";
    });
  }
  document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state[seg.dataset.ctl] = b.dataset.v;
    write(seg.dataset.ctl, b.dataset.v);
    if (seg.dataset.ctl === "lang") render(); else apply();
  }));

  if (solo) document.body.classList.add("solo");
  mq.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", fit);
  render();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
