  // ---------- Performance (DOC-19 §6): one page per connection, read on the connection's browser session ----------
  // Sessions: [pid, user, application, client, state, wait, duration, query, blockedBy]
  const LONGAPP = "payments-reconciliation-worker-eu-west-1-production-nightly-batch-2026";
  const SESS = [
    ["48211", "app_rw", "orders-api", "10.0.8.14", "active", "Lock · transactionid", "11 min", "UPDATE public.orders SET status = $1 WHERE id = $2", ""],
    ["48302", "app_rw", "orders-api", "10.0.8.15", "active", "Lock · tuple", "2 min 14 s", "UPDATE public.orders SET status = $1 WHERE id = $2", "48211"],
    ["48377", "app_rw", "checkout", "10.0.8.21", "active", "Lock · tuple", "1 min 02 s", "SELECT … FROM public.orders WHERE id = $1 FOR UPDATE", "48302"],
    ["51002", "reporting", "Mightyconsole", "10.0.4.9", "active", "IO · DataFileRead", "38 s", "SELECT date_trunc('day', placed_at), sum(total_cents) FROM public.orders GROUP BY 1", ""],
    ["49120", "app_rw", "orders-api", "10.0.8.14", "idle in transaction", "Client · ClientRead", "6 min", "BEGIN; SELECT … FROM public.payments WHERE order_id = $1", ""],
    ["50411", "etl", "payments-reconciliation", "10.0.9.3", "active", "—", "4 s", "INSERT INTO billing.ledger_entries SELECT … FROM staging.ledger_import", ""],
    ["47001", "postgres", "psql", "10.0.4.2", "idle", "Client · ClientRead", "—", "SHOW work_mem;", ""],
    ["52211", "app_ro", "grafana", "10.0.7.30", "idle", "Client · ClientRead", "—", "SELECT count(*) FROM public.orders WHERE status = 'pending'", ""],
    ["46610", "replicator", "walreceiver", "10.0.2.11", "streaming", "—", "—", "START_REPLICATION SLOT replica_a", ""],
  ];
  const stDot = (s) => `<span class="st-dot${s === "active" ? " ok" : s === "idle in transaction" ? " warn" : ""}"></span>`;
  const PERF_TABS = (sel) => stabs2([["over", t("Overview")], ["act", t("Activity"), 38], ["top", t("Top statements")], ["tab", t("Tables and indexes")], ["rep", t("Replication and progress")]], sel);
  function perfPage(tab, o = {}) {
    const c = o.c ?? "orders-prod";
    const actions = arCtl({ every: o.every ?? "5 s", failed: o.failed, when: o.failed ? "10:41:50" : "10:42:05" }) + `<button class="b ib" aria-label="${t("Pause")}" title="${t("Pause")}">${ic("pause")}</button>`;
    const head = head2(t("Performance"), `<b>${c}</b> · PostgreSQL 16.4 · ${t("database {d}", { d: '<span class="mono">payments</span>' })} · ${t("up {d}", { d: t("41 days") })}`, actions);
    const banner = o.banner ? `<div style="padding: var(--by-space-stack-md) var(--by-space-inset-lg) 0">${o.banner}</div>` : "";
    const body = { over: perfOverview, act: perfActivity, top: perfTop, tab: perfTables, rep: perfRep }[tab](o);
    return `<div class="dq">${head}${banner}${PERF_TABS(tab)}${body}</div>`;
  }
  function perfOverview(o) {
    if (o.loading) return `<div class="xstats">${Array.from({ length: 6 }, () => `<div class="tile">${skel(80)}${skel(60, 20)}</div>`).join("")}</div><div class="xcharts">${Array.from({ length: 4 }, () => `<div class="xcbox">${skel(140)}<div class="skr" style="flex: 1; margin-top: var(--by-space-stack-sm)"></div></div>`).join("")}</div>`;
    const tiles = [["Database size", "48.2 GB", "+120 MB today"], ["Connections", `38 <span class="of">/ 200</span>`, "6 active · 1 idle in transaction"], ["Transactions per second", nf(1240), "commits 99.8 %"], ["Cache hit ratio", "99.2 %", "shared buffers 8 GB"], ["Deadlocks", "2", "since stats reset 3 Dec", "warn"], ["Temp files", "1.4 GB", "today · 31 files"]];
    const stats = `<div class="xstats">${tiles.map(([l, v, s, cls]) => `<div class="tile${cls ? " " + cls : ""}"><span class="l">${t(l)}</span><span class="v">${v}</span><span class="s2">${t(s)}</span></div>`).join("")}</div>`;
    const n = 180, W = 470, H = 170;
    const xl = [[0, "10:27"], [59, "10:32"], [119, "10:37"], [179, "10:42"]];
    const box = (title, unit, chartHtml, leg = "") => `<div class="xcbox"><span class="ct"><b>${title}</b><span class="muted">${unit}</span></span>${o.off ? `<div class="cnone">${t("Auto refresh is off. Pick an interval to draw the last 15 minutes.")}</div>` : chartHtml + leg}</div>`;
    const charts = `<div class="xcharts">
      ${box(t("Transactions per second"), t("last 15 min"), chart({ w: W, h: H, series: [series(n, 1200, 300, 1)], ymax: 2000, xl, every: 30 }))}
      ${box(t("Connections by state"), t("last 15 min"), chart({ w: W, h: H - 16, series: [series(n, 6, 4, 2), series(n, 30, 4, 3), series(n, 1.5, 2, 4)], ymax: 40, xl, every: 30 }), legend([t("active"), t("idle"), t("idle in transaction")]))}
      ${box(t("Cache hit ratio"), "%", chart({ w: W, h: H, series: [series(n, 99.1, 0.6, 5).map((v) => Math.min(100, v))], ymax: 100, yfmt: (v) => nf(v) + " %", xl, every: 30 }))}
      ${box(t("Rows read and returned"), t("rows per second"), chart({ w: W, h: H - 16, series: [series(n, 82000, 30000, 6), series(n, 21000, 9000, 7)], ymax: 140000, yfmt: (v) => (v ? nf(v / 1000) + " k" : "0"), xl, every: 30, kind: "area" }), legend([t("read"), t("returned")]))}
    </div>`;
    return stats + charts + `<div class="pg-foot">${t("Kept 15 minutes in this tab, nothing stored")}<span class="flex"></span>${t("Sampled every 5 s while the tab is visible")}</div>`;
  }
  // The row menu of a session: the destructive items last, between separators (§4.12). A role without db.destroy sees them off with the reason.
  function sessMenu(x, y, user = "alice") {
    const may = user === "alice";
    const why = needLine("db.destroy", user).replace(/<[^>]+>/g, "");
    return menu2(x, y, [["copy", t("Copy query")], ["eye", t("Show details")], "-", ["stop", t("Cancel query…"), { dis: !may, why, d: may ? "" : t("Needs db.destroy") }], ["dismiss-circle", t("Terminate session…"), { danger: may, dis: !may, why, d: may ? "" : t("Needs db.destroy") }]], 280);
  }
  function perfActivity(o) {
    const view = o.view ?? "sessions";
    const bar = `<div class="sub-bar">${tg([t("Sessions"), t("Blocking"), t("Locks")], t({ sessions: "Sessions", blocking: "Blocking", locks: "Locks" }[view]))}<div class="in" style="width: ${o.narrow ? 180 : 260}px; height: var(--by-size-control-sm)">${ic("search", "sm")}<span class="t">${t("Search sessions")}</span></div><button class="b subtle sm">${t("State: {s}", { s: t("any") })}${ic("chevron-down", "sm")}</button><span class="flex"></span><span class="muted" style="white-space: nowrap">${t("{n} sessions · {a} active", { n: 38, a: 6 })}</span><button class="b subtle sm">${ic("column-triple", "sm")}${t("Columns")}</button></div>`;
    const qcell = (s, i) => (o.viewer && s[1] !== "app_rw" ? `<td class="priv" title="${at(t("PostgreSQL shows the query of another database role only to members of pg_read_all_stats. This connection's user, app_rw, is not one."))}">&lt;insufficient privilege&gt;</td>` : `<td class="mono" title="${at(s[7])}">${s[7]}</td>`);
    const appName = (s, i) => (o.long && i === 5 ? LONGAPP : s[2]);
    if (view === "blocking") {
      const tree = [[SESS[0], 0, t("blocks {n}", { n: 2 })], [SESS[1], 1, t("waits 2 min 14 s · blocks 1")], [SESS[2], 2, t("waits 1 min 02 s")], [SESS[4], 0, t("holds a transaction open 6 min, blocks none")]];
      return bar + `<div class="xscroll"><table class="xtbl" aria-label="${t("Blocking")}">${tblH([[t("Session"), 300], [t("User · application"), 220], [t("Wait"), 180], [t("Waiting"), 250], [t("Query"), 0], ["", 52]])}<tbody>${tree.map(([s, d, w], i) => `<tr${i === 0 ? ' class="hov"' : ""}><td><span class="tree" style="--d: ${d}"></span>${d ? "└ " : ""}${stDot(s[4])}<span class="xpid">${s[0]}</span>${i === 0 ? " " + bdg("bad sm", t("Blocking")) : ""}</td><td>${s[1]} · ${s[2]}</td><td class="muted">${s[5]}</td><td>${w}</td>${qcell(s, i)}${rowMore()}</tr>`).join("")}</tbody></table>
        <p class="xcap" style="padding: var(--by-space-stack-md) var(--by-space-inset-lg)">${t("From pg_blocking_pids. A session that holds a lock comes first, the sessions that wait on it under it.")}</p></div>`;
    }
    if (view === "locks") {
      const L = [["48211", "transactionid", "—", "ExclusiveLock", "yes", "—"], ["48302", "tuple", "public.orders", "ExclusiveLock", "no", "48211"], ["48302", "relation", "public.orders", "RowExclusiveLock", "yes", "—"], ["48377", "tuple", "public.orders", "ExclusiveLock", "no", "48302"], ["49120", "relation", "public.payments", "AccessShareLock", "yes", "—"], ["51002", "relation", "public.orders", "AccessShareLock", "yes", "—"]];
      return bar + `<div class="xscroll"><table class="xtbl" aria-label="${t("Locks")}">${tblH([[t("Session"), 120], [t("Lock"), 160], [t("Object"), 0], [t("Mode"), 220], [t("Granted"), 110], [t("Waiting for"), 140]])}<tbody>${L.map((r) => `<tr><td class="xpid">${r[0]}</td><td>${r[1]}</td><td class="mono">${r[2]}</td><td class="mono">${r[3]}</td><td>${r[4] === "yes" ? t("Yes") : bdg("warn sm", t("Waiting"))}</td><td class="xpid">${r[5]}</td></tr>`).join("")}</tbody></table></div>`;
    }
    const hov = o.hov ?? 0;
    const rows = SESS.map((s, i) => `<tr${i === hov ? ' class="hov"' : ""}${o.gone && i === 0 ? ' style="opacity: 0.5"' : ""}><td class="xpid">${s[0]}</td><td title="${at(s[1] + " · " + appName(s, i))}">${s[1]} · ${appName(s, i)}</td><td>${stDot(s[4])}${t(o.cancelled && i === 0 ? "idle" : s[4])}</td><td class="muted">${o.cancelled && i === 0 ? "Client · ClientRead" : s[5]}</td><td class="r">${o.cancelled && i === 0 ? "—" : s[6]}</td>${qcell(s, i)}${rowMore()}</tr>`).join("");
    return bar + `<div class="xscroll"><table class="xtbl" aria-label="${t("Sessions")}">${tblH([[t("PID"), 84], [t("User · application"), o.narrow ? 190 : 250], [t("State"), o.narrow ? 140 : 170], [t("Wait"), o.narrow ? 140 : 180], [t("Duration"), 104, "r sorted"], [t("Query"), 0], ["", 52]])}<tbody>${rows}</tbody></table></div>`;
  }
  function perfTop(o) {
    if (o.nostat) return bigState("list", t("pg_stat_statements is not installed on {d}", { d: "payments" }), t("A database administrator can add it: put pg_stat_statements in shared_preload_libraries, restart PostgreSQL, then run CREATE EXTENSION pg_stat_statements. Mightyconsole does not install extensions."), `<button class="b">${ic("copy")}${t("Copy the steps")}</button><a class="lnk" href="#" style="align-self: center">${t("Top statements in the docs")}</a>`);
    const S2 = [["SELECT o.id, c.email, o.status, … FROM public.orders o JOIN public.customers c …", 412003, "6 h 12 min", "54.2 ms", "1 204 551", "98.1 %"], ["UPDATE public.orders SET status = $1 WHERE id = $2", 1820441, "1 h 41 min", "3.3 ms", "1 820 441", "99.9 %"], ["INSERT INTO billing.ledger_entries SELECT … FROM staging.ledger_import", 96, "52 min", "32.5 s", "7 340 012", "71.4 %"], ["SELECT date_trunc($1, placed_at), sum(total_cents) FROM public.orders GROUP BY 1", 2210, "31 min", "842 ms", "66 300", "88.0 %"], ["SELECT … FROM public.payments WHERE order_id = $1", 3104220, "22 min", "0.4 ms", "3 104 220", "100 %"], ["DELETE FROM public.sessions_cache WHERE expires_at < now()", 8640, "9 min", "62.5 ms", "412 880", "99.5 %"]];
    return `<div class="sub-bar"><div class="in" style="width: 320px; height: var(--by-size-control-sm)">${ic("search", "sm")}<span class="t">${t("Search statements")}</span></div><button class="b subtle sm">${t("Sort: {s}", { s: t("Total time") })}${ic("chevron-down", "sm")}</button><span class="flex"></span><span class="muted">${t("Since the statistics were reset, 3 Dec 02:00")}</span></div>
      <div class="xscroll"><table class="xtbl" aria-label="${t("Top statements")}">${tblH([[t("Statement"), 0], [t("Calls"), 110, "r"], [t("Total time"), 120, "r sorted"], [t("Mean time"), 110, "r"], [t("Rows"), 120, "r"], [t("Cache hits"), 104, "r"], ["", 52]])}<tbody>${S2.map((r, i) => `<tr${i === 0 ? ' class="hov"' : ""}><td class="mono" title="${at(r[0])}">${r[0]}</td><td class="r">${nf(r[1])}</td><td class="r">${r[2]}</td><td class="r">${r[3]}</td><td class="r">${r[4]}</td><td class="r">${r[5]}</td>${rowMore()}</tr>`).join("")}</tbody></table></div>`;
  }
  function perfTables(o) {
    const T = [["public.audit_events", "18.4 GB", "2 % index", "4 120 400", "3 days ago", "21 %"], ["public.order_items", "6.1 GB", "99 % index", "88 200", "2 h ago", "4 %"], ["public.orders", "4.9 GB", "61 % index", "612 004", "18 h ago", "12 %"], ["billing.ledger_entries", "3.2 GB", "97 % index", "1 020", "5 h ago", "2 %"], ["public.payments", "2.7 GB", "100 % index", "40 310", "6 h ago", "3 %"], ["public.customers", "96 MB", "100 % index", "212", "1 day ago", "1 %"]];
    return `<div class="sub-bar">${tg([t("Tables"), t("Indexes")], t("Tables"))}<span class="flex"></span><span class="muted">${t("Bloat is an estimate from the statistics")}</span></div>
      <div class="xscroll"><table class="xtbl" aria-label="${t("Tables")}">${tblH([[t("Table"), 0], [t("Size"), 110, "r sorted"], [t("Reads"), 130, "r"], [t("Dead rows"), 130, "r"], [t("Last vacuum"), 140], [t("Bloat, estimate"), 140, "r"], ["", 52]])}<tbody>${T.map((r, i) => `<tr><td class="mono">${r[0]}</td><td class="r">${r[1]}</td><td class="r"${i === 0 ? ' style="color: var(--by-color-status-warning-fg)"' : ""} title="${at(t("Share of reads that used an index"))}">${r[2]}</td><td class="r">${r[3]}</td><td>${t(r[4])}</td><td class="r">${r[5]}</td>${rowMore()}</tr>`).join("")}</tbody></table>
      <div class="pg-foot" style="border-top: 0">${ic("warning", "sm warnc")}${t("{t} is read by sequential scans 98 % of the time.", { t: "public.audit_events" })}<span class="flex"></span></div></div>`;
  }
  function perfRep() {
    const R = [["replica_a", "10.0.2.11", "streaming", "0 B", "12 ms", "async"], ["replica_b", "10.0.2.12", "catchup", "184 MB", "41 s", "async"]];
    const G = [["52990", "VACUUM", "public.audit_events", "scanning heap", 62], ["53004", "CREATE INDEX CONCURRENTLY", "public.orders", "building index: loading tuples in tree", 18]];
    return `<div class="xscroll" style="display: flex; flex-direction: column; gap: var(--by-space-stack-lg); padding-top: var(--by-space-stack-md)">
      <div><div class="pg-titles" style="padding: 0 var(--by-space-inset-lg) var(--by-space-stack-sm)"><b>${t("Replicas")}</b></div><table class="xtbl" aria-label="${t("Replicas")}">${tblH([[t("Application"), 0], [t("Client"), 140], [t("State"), 140], [t("Not yet sent"), 140, "r"], [t("Replay lag"), 120, "r"], [t("Mode"), 100]])}<tbody>${R.map((r, i) => `<tr><td>${r[0]}</td><td class="mono">${r[1]}</td><td>${stDot(i ? "idle in transaction" : "active")}${r[2]}</td><td class="r">${r[3]}</td><td class="r"${i ? ' style="color: var(--by-color-status-warning-fg)"' : ""}>${r[4]}</td><td>${r[5]}</td></tr>`).join("")}</tbody></table></div>
      <div><div class="pg-titles" style="padding: 0 var(--by-space-inset-lg) var(--by-space-stack-sm)"><b>${t("In progress")}</b></div><table class="xtbl" aria-label="${t("In progress")}">${tblH([[t("PID"), 84], [t("Command"), 240], [t("Object"), 220], [t("Phase"), 0], [t("Progress"), 220]])}<tbody>${G.map((r) => `<tr><td class="xpid">${r[0]}</td><td class="mono">${r[1]}</td><td class="mono">${r[2]}</td><td>${r[3]}</td><td><span class="xbarc"><span class="b2"><i style="width: ${r[4]}%"></i></span><span class="p">${r[4]} %</span></span></td></tr>`).join("")}</tbody></table></div></div>`;
  }
  // Cancel or terminate another session: db.destroy, the typed pid (DOC-33 §5.4); audit keeps profile, pid, db_user, application.
  function signalDlg({ kind = "cancel", typed, refused = false, long = false } = {}) {
    const s = SESS[refused ? 6 : 0];
    typed ??= s[0];
    const term = kind === "terminate";
    const title = term ? t("Terminate session {p}?", { p: s[0] }) : t("Cancel the query of session {p}?", { p: s[0] });
    const what = term ? t("PostgreSQL ends the session. Its open transaction is rolled back and the application has to reconnect.") : t("PostgreSQL stops the statement. Its transaction is rolled back and the session stays connected.");
    return `<div class="scrim"></div><div class="dlg wide sx" role="alertdialog" aria-label="${at(title)}">
      <div class="dhd"><h2 class="dt">${title}</h2></div>
      <div class="dbd"><dl class="dl"><dt>${t("Profile")}</dt><dd><b>orders-prod</b></dd><dt>${t("PID")}</dt><dd class="xpid">${s[0]}</dd><dt>${t("User")}</dt><dd class="mono">${s[1]}</dd><dt>${t("Application")}</dt><dd style="overflow-wrap: anywhere">${long ? LONGAPP : s[2]} · <span class="mono">${s[3]}</span></dd><dt>${t("Query start")}</dt><dd>${refused ? `10:02:40 · ${t("40 min ago")}` : `10:31:02 · ${t("11 min ago")}`}</dd></dl>
        <div class="stmtb">${sq(s[7])}</div>
        <div class="stack"><b>${t("What happens")}</b><span>${what}</span></div>
        ${refused ? al("bad", "error-circle", t("PostgreSQL refused"), `<span class="mono">permission denied to ${term ? "terminate process" : "cancel query"}</span><br>${t("Only a superuser can signal a superuser's session. The connection's user, {u}, is not one.", { u: '<span class="mono">app_rw</span>' })}`) : ""}
        <div class="field confirm-f"><label>${t("Type {s} to confirm", { s: `<span class="mono">${s[0]}</span>` })}</label><div class="in val mono${refused ? "" : " focus"}"><span class="t">${typed}${refused ? "" : '<span class="caret"></span>'}</span></div><span class="hint">${t("The session's PID. The server checks it too.")}</span></div></div>
      <div class="df"><span class="note l" title="${at(t("The audit log keeps the profile, the PID, the database user and the application, never the query."))}">${ic("history")}${t("Recorded as {u}", { u: P.alice.n })}</span><button class="b">${refused ? t("Close") : t("Keep it running")}</button>${refused ? "" : dangerBtn(term ? t("Terminate session") : t("Cancel query"), typed !== s[0])}</div></div>`;
  }
