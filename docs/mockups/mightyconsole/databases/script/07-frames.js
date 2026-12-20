  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  const q = (o = {}, f = {}) => frame({ user: o.user ?? "carol", page: queryPage(o), ...f });
  const C = (list) => `<p>${list}</p>`;
  // Components named as in the guideline's component table (§4.12); new ones are marked.
  const SHEET_C = C("<code>Sheet</code>, <code>Field</code>, <code>Input</code>, <code>Textarea</code>, <code>Select</code>, <code>NumberInput</code>, <code>PasswordInput</code> (write-only), <code>Checkbox</code>, <code>Collapsible</code>, <code>Alert</code>, <code>InfoHint</code>, <code>Badge</code>, <code>Button</code>; the shell's Reached from select (DOC-29).");
  const QUERY_C = C("<code>SqlEditor</code>, <code>Toolbar</code>, <code>Button</code> (Run is the primary), <code>Badge</code> (the risk), <code>InfoHint</code>, <code>NumberInput</code>, <code>Resizable</code>, <b>DataGrid</b> (<code>packages/data-grid</code>, not in the table yet: Open question 9), <code>Badge</code> (Snapshot) with its <code>Tooltip</code>, <code>DropdownMenu</code> (Copy with headers).");
  const TREE_C = C("<code>Tree</code>, <code>Icon</code>, <code>TypeBadge</code> as a muted type after the column, <code>Tooltip</code>, <code>Skeleton</code>, <b>AutoRefreshControl</b> (the app's, not in the table yet: Open question 9).");

  // 1 Connections
  add("conn", "c-empty", "No Databases connections added", () => frame({ page: statePage("empty"), paneOpts: { conns: [] }, tabs: [{ title: t("New tab"), icon: "add", sel: true }], c: "" }),
    [["Pattern", "<p>State, not set up yet (§4.10): the tool's mark, one line, two actions, the docs link. The pane says <i>No connections</i> and keeps its Add and Import buttons.</p>"], ["Components", C("<code>EmptyState</code>, <code>Button</code>, a link.")]]);
  add("conn", "c-add", "Add Databases connection · the basics first, the rest in closed sections",
    () => frame({ page: queryPage({ res: "notrun" }), overlay: connSheet("add") }),
    [["Pattern", "<p>Form sheet (§4.2). DOC-33's fields: name, description, owner, engine, host and port on one row (one value in two parts), database and user (required), the password (a secret). TLS, the session and Reached from are closed sections that show their value; they hold defaults here: TLS on with the system's CAs (Open question 3), application name <code>Mightyconsole</code>, no row limit, this server.</p>"], ["Components", SHEET_C]]);
  add("conn", "c-required", "Save with the database and the user empty · every empty required field is marked",
    () => frame({ page: queryPage({ res: "notrun" }), overlay: connSheet("required") }),
    [["When", "<p>§4.2: Save is always enabled. Pressing it marks the empty required fields, one line under each, and moves focus to the first. Never while typing.</p>"]]);
  add("conn", "c-tls", "Edit orders-prod · Security (TLS) open: its own CA, a client certificate and its key",
    () => frame({ page: queryPage({}), overlay: connSheet("tls") }),
    [["TLS", "<p>The tool's usual TLS: Use TLS, the CA, the server name, the client certificate, the client key. Verification is never skipped. The section opens by itself because it holds a CA (§4.2).</p>"], ["Secrets", "<p>The password and the client key are write-only: <i>Set</i>, who set it and when, Replace… and Remove. A stored value is never shown.</p>"]]);
  add("conn", "c-plain", "Add local-dev with TLS off · Unencrypted, said in the section and on the tree",
    () => frame({ page: queryPage({ res: "notrun", c: "local-dev" }), overlay: connSheet("plain"), c: "local-dev", paneOpts: { first: "local-dev" } }),
    [["Unencrypted", "<p>TLS off is not the default, so the section opens itself and says what it means, as the other tools do. The tree marks the connection with the lock and the word in its tooltip.</p>"]]);
  add("conn", "c-lost", "Edit orders-prod · a new host removes the stored password and client key on save",
    () => frame({ page: queryPage({}), overlay: connSheet("lost") }),
    [["Secrets follow the target", "<p>DOC-33: changing the host, the port, TLS on or off, the CA, the server name or Reached from without setting the secrets again removes them. The form says so at the top before Save (<code>dialogs.json</code> profile.lostTitle), and each secret asks for a new value.</p>"]]);
  add("conn", "c-dbonly", "Edit orders-prod · another database: the secrets stay",
    () => frame({ page: queryPage({}), overlay: connSheet("dbonly") }),
    [["Not a target field", "<p>DOC-33: database and user are not target fields, so changing them keeps the password. No warning is shown. The contrast with the previous frame is deliberate.</p>"]]);
  add("conn", "c-testok", "Test connection · it works", () => frame({ page: queryPage({}), overlay: connSheet("testok") }),
    [["Test", "<p>Runs on the draft, through Reached from, and disconnects. The answer sits above the footer.</p>"]]);
  add("conn", "c-testfail", "Test connection · TLS failed, with what to check", () => frame({ page: queryPage({}), overlay: connSheet("testfail") }),
    [["Failing", "<p>The <code>errors.json</code> kind (<i>TLS failed</i>), the reason in the person's terms, and the section to fix, already open.</p>"]]);
  add("conn", "c-long", "Long names · an 80-character name, a long host, database and user",
    () => frame({ page: queryPage({ res: "notrun" }), overlay: connSheet("long") }),
    [["Stress", "<p>§6: long values scroll inside their input; the title truncates with an ellipsis and keeps the close button. Session opens because it holds a row limit.</p>"]]);

  // 2 The schema browser
  add("tree", "s-tree", "The tree · orders-prod open: schemas, tables and views, the columns of orders",
    () => q({ res: "notrun" }, { paneOpts: { sel: "orders" } }),
    [["Pattern", "<p>Tree in the pane, as every tool lists its connections (§1.4). Under an open connection: its schemas, then Tables and Views with their counts, then a table's columns with type and key. The row count is PostgreSQL's estimate, in a tooltip as <i>About n rows</i>.</p>"], ["Auto refresh", "<p>The first row under the connection says when the schema was read, with the interval (Off by default, as for every new screen) and Refresh (Open question 5).</p>"], ["Components", TREE_C]]);
  add("tree", "s-notables", "Empty · no tables in public", () => q({ res: "notrun", c: "local-dev" }, { c: "local-dev", paneOpts: { empty: true, first: "local-dev" } }),
    [["Empty", "<p>The schema stays with <i>No tables in public</i> in its place. The query tab works as usual.</p>"]]);
  add("tree", "s-long", "Long names · an 80-character connection and table name", () => q({ res: "notrun", c: LONG }, { c: LONG, tabs: [{ title: t("Query 1 · {c}", { c: LONG }), sel: true }], paneOpts: { first: LONG, long: true, conns: CONNS } }),
    [["Stress", "<p>Names truncate with an ellipsis and keep their full name in the tooltip; counts and types stay on the row.</p>"]]);
  add("tree", "s-failed", "Failing · the schema could not be read again: the old tree stays", () => q({}, { paneOpts: { refresh: { failed: true, every: "30 s" } } }),
    [["Failing", "<p>An auto refresh that fails keeps the last tree and says when it was read (<code>common.json</code> autoRefresh.failed).</p>"]]);
  add("tree", "s-loading", "Loading · connecting to orders-prod", () => frame({ page: statePage("loading"), paneOpts: { loading: true } }),
    [["Loading", "<p>Skeleton rows in the tree's shape and the tab's, after 300 ms (§4.10).</p>"]]);

  // 3 The query tab
  add("query", "q-notrun", "The query tab before a run · No result yet", () => q({ res: "notrun" }),
    [["Pattern", "<p>Editor with result (§4.6): Monaco on top, the result below, a divider between them. Run is the toolbar's primary with its shortcut. The server's classification of the statement is beside it: <i>Read · SELECT</i>.</p>"], ["One statement, autocommit", "<p>DOC-33: one statement per run, each commits when it ends. The toolbar says <i>Autocommit</i>, with the meaning in its tooltip.</p>"], ["Components", QUERY_C]]);
  add("query", "q-read", "1,000 rows · a snapshot, a cell selected", () => q({ selCell: [7, 6] }),
    [["Snapshot", "<p>The result is a snapshot: re-run, never refreshed. The status line says when it was taken, with the meaning in its tooltip. Editors and their results do not auto refresh (apps/mightyconsole/AGENTS.md).</p>"], ["Grid", "<p>Row numbers, a header with the name and type, numbers right-aligned, NULL in italics, a line break as ↵. Enter or a double click opens the cell viewer.</p>"]]);
  add("query", "q-running", "Running · rows arrive, Cancel", () => q({ res: "running" }),
    [["Running", "<p>Run is off and Cancel takes its place. The status counts the rows that arrived and the time. Export waits for the end.</p>"]]);
  add("query", "q-norows", "Empty · 0 rows", () => q({ sql: ["SELECT id, status FROM public.orders", "WHERE status = 'disputed';"], res: "norows" }),
    [["Empty", "<p>The columns stay so the person sees what was asked; <i>0 rows</i> in the grid (§4.6).</p>"]]);
  add("query", "q-cursor", "Several statements in the editor · Run takes the one at the cursor, and the risk is that one's",
    () => q({ sql: ["-- Tidy up the test orders before the demo", "SELECT count(*) FROM public.orders WHERE notes = 'test';", "", "UPDATE public.orders SET status = 'cancelled' WHERE notes = 'test';", "", "SELECT id, status FROM public.orders WHERE notes = 'test';"], cur: 3, cls: { 3: "stmt" }, risk: "write", kind: "UPDATE", res: "html", resHtml: resultBar(`${took(1, "3 ms")} ${snap("10:40:12")}`) + grid([["count", "int8", 120, "num"]], [["37"]]) }),
    [["One per run", "<p>The server runs one statement per call. With several in the editor, Run takes the one at the cursor and marks it; a selection wins over the cursor (Open question 4). The risk shown is that statement's.</p>"]]);
  add("query", "q-million", "Many · 1,000,000 rows of 41 columns, a long statement, long column names", () => q({ edH: 200, cur: 2, risk: "read", kind: "WITH", lines: sqlLines(["WITH recent AS (", "  SELECT e.*, c.customer_billing_address_line_2_normalised_for_tax_reporting", "  FROM audit.events e JOIN public.customers c ON c.id = e.customer_id", "  WHERE e.occurred_at >= DATE '2026-12-01'", "), ranked AS (", "  SELECT r.*, row_number() OVER (PARTITION BY r.customer_id ORDER BY r.occurred_at DESC) AS rn", "  FROM recent r", ")", "SELECT event_id, occurred_at, event_type, customer_billing_address_line_2_normalised_for_tax_reporting,", "       amount_cents, currency, payload, source_ip, is_test, attr_01, attr_02, attr_03, attr_04, attr_05"]), nums: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], res: "million" }),
    [["Stress", "<p>§6 Many: the grid reads the stream as the person scrolls and holds at most 256 MiB of rows at once (the grid's memory budget); row numbers stay exact. Columns scroll sideways inside the result, never the page. A long header truncates, full in its tooltip.</p>"]]);
  add("query", "q-write", "A Write statement ran · 1 row changed, committed", () => q({ sql: SQL_WRITE, risk: "write", kind: "UPDATE", res: "written" }),
    [["Write", "<p>A change has no rows to show: the statement, the rows changed, the time and the commit. Export stays, and its dialog explains why it cannot export this (Open question 7).</p>"]]);
  add("query", "q-unparseable", "Unparseable text · treated as Write", () => q({ sql: ["SELECT * FROM public.orders WHERE notes = 'it''s late;"], risk: "write", kind: t("unparseable"), riskNote: t("This text is not readable as SQL, so it counts as Write."), res: "notrun" }),
    [["Fail-closed", "<p>DOC-33: what the server cannot read counts as Write. The badge says Write and the kind <i>unparseable</i>; a viewer is refused.</p>"]]);

  // 4 Risk, confirmation and rights
  add("risk", "r-destructive", "A Destructive statement · Run… opens the confirmation", () => q({ user: "alice", sql: SQL_DELETE, risk: "destructive", kind: "DELETE", res: "notrun" }, { user: "alice" }),
    [["Risk", "<p>DOC-33: DROP, TRUNCATE, ALTER … DROP, DELETE without WHERE and UPDATE without WHERE are Destructive. Run reads <i>Run…</i> because it asks first (§5.1).</p>"], ["Colours", "<p>Read is neutral, Write a warning, Destructive danger, each with its word (Open question 2).</p>"]]);
  add("risk", "r-confirm", "Run DELETE on orders-prod? · type the connection's name", () => q({ user: "alice", sql: SQL_DELETE, risk: "destructive", kind: "DELETE", res: "notrun" }, { user: "alice", overlay: confirmDlg() }),
    [["Pattern", "<p>Dialog (§4.8) with DOC-25's typed confirmation; DOC-33 makes the phrase the connection's name. The facts say where it runs, the statement is shown as it runs, and one line says what happens. The danger button names the action.</p>"], ["Audit", "<p><i>Recorded as</i>: the audit log keeps the kind, the statement's SHA-256 and the row count, never its text (DOC-33), said in the tooltip.</p>"], ["Components", C("<code>AlertDialog</code>, <code>DescriptionList</code>, <code>CodeBlock</code>, <code>Badge</code>, <code>Field</code>, <code>Input</code>, <code>Button</code> (danger).")]]);
  add("risk", "r-deleted", "After the confirmation · 48,211 rows deleted, committed", () => q({ user: "alice", sql: SQL_DELETE, risk: "destructive", kind: "DELETE", res: "deleted" }, { user: "alice" }),
    [["Result", "<p>The rows deleted, the time, the commit and who confirmed.</p>"]]);
  add("risk", "r-confirm-long", "Long names · DROP TABLE on an 80-character connection", () => q({ user: "alice", sql: SQL_DROP, risk: "destructive", kind: "DROP TABLE", res: "notrun", c: LONG }, { user: "alice", c: LONG, tabs: [{ title: t("Query 1 · {c}", { c: LONG }), sel: true }], overlay: confirmDlg({ kind: "DROP TABLE", sql: SQL_DROP, c: LONG, typed: LONG.slice(0, 51), what: "DROP TABLE removes the table, its rows and its indexes. It commits at once and cannot be undone." }), paneOpts: { first: LONG, long: true } }),
    [["Stress", "<p>§4.8: the title truncates in the middle; the full name is in the facts and in the phrase, which wraps. The phrase is the whole name (Open question 8).</p>"]]);
  add("risk", "r-operator", "Carol, operator · a Destructive statement is refused: no db.destroy", () => q({ sql: SQL_DROP, risk: "destructive", kind: "DROP TABLE", res: "refusedDestroy" }),
    [["Rights", "<p>DOC-33: the risk picks the procedure (db.query.read, write, destroy). The operator role destroys nothing, so the server refuses before any confirmation, naming the missing right (<code>shell.json</code> access.because).</p>"]]);
  add("risk", "r-readonly", "Bob, viewer · a READ ONLY session; a Write statement is refused, naming db.write", () => q({ user: "bob", sql: SQL_WRITE, risk: "write", kind: "UPDATE", res: "refused" }, { user: "bob" }),
    [["Read only", "<p>DOC-33: someone with <code>db.read</code> and not <code>db.write</code> gets READ ONLY sessions. The tab says so in its title and in a banner, the status bar too. A Write statement is refused by the server with the missing right; PostgreSQL would refuse it again in the READ ONLY session.</p>"], ["Run stays on", "<p>Run is not turned off for Bob: the server's answer is the rule (Open question 6).</p>"]]);

  // 5 Errors
  add("errors", "e-syntax", "Syntax error · the position marked in the editor", () => q({ lines: [sq("SELECT id, email, status"), `<span class="squig">FORM</span> ${sq("public.orders")}`, sq("WHERE status = 'pending';")], cur: 1, cls: { 1: "errl" }, gut: { 1: "errg" }, after: { 1: `<span class="hover" style="inset-inline-start: 64px; top: 68px">${t("Syntax error at or near {w}", { w: "<code>FORM</code>" })} · SQLSTATE 42601</span>` }, risk: "read", kind: "SELECT", res: "syntax" }),
    [["Position", "<p>§4.6: the error with its position, marked in the editor with a wavy line, the gutter and the message on hover; <i>Show in the editor</i> moves the cursor there.</p>"]]);
  add("errors", "e-db", "PostgreSQL reported an error · SQLSTATE, detail, table, constraint", () => q({ sql: ["INSERT INTO public.refunds (payment_id, amount_cents)", "VALUES ('pay_8Kd2mQ', 1000);"], risk: "write", kind: "INSERT", res: "dberror" }),
    [["Database error", "<p>The server's message as PostgreSQL wrote it, then its SQLSTATE with the condition name, the detail, the table and the constraint when given, and what changed: nothing.</p>"]]);
  add("errors", "e-conn", "Unable to connect · the failing hop named", () => q({ res: "connerror" }, { state: "Disconnected", paneOpts: { connected: false, firstErr: true } }),
    [["Hop", "<p>DOC-29: the error names the hop that failed (<code>errors.json</code> through) and draws the path. The statement was not sent and stays in the editor.</p>"]]);
  add("errors", "e-cancel", "Cancelled · the rows that arrived are kept", () => q({ res: "cancelled" }),
    [["Cancelled", "<p>Cancel asks PostgreSQL to cancel the statement. A read keeps the rows that arrived, said in the status line. A cancelled write is rolled back.</p>"]]);

  // 6 The cell viewer
  add("cell", "v-json", "Cell viewer · a jsonb value as a tree", () => q({ selCell: [7, 6] }, { overlay: cellSheet("json") }),
    [["Pattern", "<p>A sheet from the right over the result (Open question 10), titled with the column, its type, the row and the size. The value's own viewer: JSON as a tree or text, with Find and Copy.</p>"], ["Components", C("<code>Sheet</code>, <code>JsonViewer</code>, <code>CodeBlock</code>, <code>HexView</code>, <code>ToggleGroup</code>, <code>Checkbox</code>, <code>Button</code>.")]]);
  add("cell", "v-text", "Cell viewer · 2.1 KiB of text, wrapped", () => q({}, { overlay: cellSheet("text") }),
    [["Long text", "<p>§6: long text wraps inside the viewer and scrolls there. NULL and the empty string are told apart in the subtitle.</p>"]]);
  add("cell", "v-null", "Empty · a NULL cell", () => q({ selCell: [4, 6] }, { overlay: cellSheet("null") }),
    [["NULL", "<p>NULL is said as NULL and set apart from the empty string, as DBee does.</p>"]]);
  add("cell", "v-bytes", "Cell viewer · 1.2 MiB of bytea as hex", () => q({}, { overlay: cellSheet("bytes") }),
    [["Bytes", "<p>Offsets, hex and the characters they read as; Base64 as the other view. Scrolls inside the viewer, never the page.</p>"]]);

  // 7 Export
  add("export", "x-form", "Export the result · CSV, TSV or JSON Lines, at most 256 MiB", () => q({}, { overlay: exportDlg("form") }),
    [["Pattern", "<p>Dialog (§4.8). The formats of DBee's export (CSV, TSV, JSON Lines). Format and Row limit first; the CSV options (header row, delimiter, quote, null text, line ending) in a closed section with their values. The cap is said under the title.</p>"], ["Read only", "<p>DOC-33: export runs the statement again, so only a statement classified Read can be exported. The result is a browser download.</p>"], ["Components", C("<code>Dialog</code>, <code>RadioGroup</code>, <code>NumberInput</code>, <code>Collapsible</code>, <code>CodeBlock</code>, <code>Progress</code>, <code>Alert</code>, <code>Toast</code>.")]]);
  add("export", "x-running", "Exporting · how far, against the cap", () => q({}, { overlay: exportDlg("running") }),
    [["Progress", "<p>MiB written against the 256 MiB cap, and the rows. Cancel stops the server's run.</p>"]]);
  add("export", "x-cap", "Failing · stopped at 256 MiB, nothing saved", () => q({}, { overlay: exportDlg("cap") }),
    [["Cap", "<p>The download stops at the cap and saves nothing; the row limit is where to act.</p>"]]);
  add("export", "x-notread", "A Write statement · the dialog says to run it in the query tab", () => q({ sql: SQL_WRITE, risk: "write", kind: "UPDATE", res: "written" }, { overlay: exportDlg("notread") }),
    [["Not Read", "<p>DOC-33: for any statement not classified Read the dialog explains and offers only Close (Open question 7).</p>"]]);
  add("export", "x-done", "Exported · a toast once the browser has the file", () => q({}, { overlay: toast(t("Exported {n} rows to {f}", { n: nf(1000), f: "result.csv" })) }),
    [["Toast", "<p>§4.9: the download goes to the browser, which shows it; the toast confirms it in one line.</p>"]]);

  // 8 States
  add("states", "st-noaccess", "Finn · no permission on orders-prod", () => frame({ user: "finn", page: statePage("noaccess"), state: "Disconnected", paneOpts: { connected: false }, tabs: [{ title: "orders-prod", sel: true }] }),
    [["No permission", "<p>§4.10 with the shell's access words: the right, why, who grants it, and Copy access request.</p>"]]);

  // ---------- Review sheet ----------
  const PARTS = [
    ["conn", "1 · Connections", "The connection sheet: basics, TLS, secrets that follow the target, Test"],
    ["tree", "2 · The schema browser", "Schemas, tables and views, columns, kept current with auto refresh"],
    ["query", "3 · The query tab", "One statement per run, autocommit, the risk shown, a snapshot result"],
    ["risk", "4 · Risk, confirmation and rights", "Destructive statements, the typed name, and who may run what"],
    ["errors", "5 · Errors", "Syntax with its position, PostgreSQL's SQLSTATE, the failing hop, cancelled"],
    ["cell", "6 · The cell viewer", "JSON, long text and bytes"],
    ["export", "7 · Export", "Read statements only, as a browser download of at most 256 MiB"],
    ["states", "8 · States", "No permission"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk314db-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk314db-" + k, v); } catch { /* storage off */ } };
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
        ${items.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}<div class="frame-wrap"><div class="frame-scale">${s.html()}</div></div>${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#components">Components</a><a href="#questions">Open questions</a>';
    // Self-check for the translation: every string a frame drew in Vietnamese has an entry.
    if (LANG === "vi" && MISSING.size) console.warn("databases mockup: no Vietnamese for", JSON.stringify([...MISSING]));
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
      const s = solo ? 1 : Math.min(1, w.clientWidth / 1440);
      w.firstElementChild.style.transform = `scale(${s})`;
      w.style.height = 900 * s + "px";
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
