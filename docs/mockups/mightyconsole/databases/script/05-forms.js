  // ---------- The connection sheet (DOC-33): the app's profile sheet with the Databases fields; pattern Form sheet, guidelines §4.2 ----------
  // A collapsed section names what it holds and shows its value; open when it holds a non-default value.
  const fsx = (title, value, open, body = "") => `<div class="fsx"><div class="fsx-h">${ic(open ? "chevron-down" : "chevron-right", "sm")}<b>${title}</b>${value ? `<span class="v">· ${value}</span>` : ""}</div>${open ? `<div class="fsx-b">${body}</div>` : ""}</div>`;
  const area = (val, ph = "", mono = true) => `<div class="in ta3${val ? " val" : ""}"><span class="t${mono ? " mono" : ""}" style="white-space: pre-wrap">${val || ph}</span></div>`;
  // A write-only secret (dialogs.json secret.*): Set, who set it, Replace… and Remove; or Not set since the target changed.
  const secret = (noun, st, who = P.alice.n, when = "4 Dec") => {
    if (st === "typed") return `<div class="in val"><span class="t">••••••••••••</span>${ic("eye", "sm")}</div>`;
    if (st === "lost") return `<div class="lostf"><div class="in focus"><span class="t">${t("New {n}", { n: t(noun) })}</span></div><span class="hint">${ic("warning", "sm")} ${t("Not set since the target changed. Enter it again.")}</span></div>`;
    if (st === "none") return `<div class="in"><span class="t">${t("Not set")}</span></div>`;
    return `<div class="wo">${ic("lock-closed")}<span><b>${t("Set")}</b> · ${t("Set by {who} on {when}", { who, when })}</span><span class="flex"></span><button class="b sm">${t("Replace…")}</button><button class="b subtle sm">${t("Remove")}</button></div>`;
  };
  const errField = (label, control, msg) => `<div class="field"><label>${label}</label>${control.replace('class="in"', 'class="in" style="border-color: var(--by-color-status-danger-border)"')}<span class="hint badc">${msg}</span></div>`;
  // v: add | required | tls | plain | lost | dbonly | testok | testfail | long
  function connSheet(v = "add") {
    const edit = !["add", "required", "plain", "long"].includes(v);
    const c = v === "long" ? { name: LONG, owner: WS, host: "pg-reporting-ro-a.eu-west-1.rds.corp.example", port: 5432, db: "orders_reporting_2026_archive", user: "reporting_readonly_service_account" } : v === "plain" ? conn("local-dev") : v === "add" || v === "required" ? conn("analytics-replica") : conn("orders-prod");
    const host = v === "lost" ? "db-orders-new.prod.corp.example" : c.host;
    const title = edit ? t("Edit {n}", { n: c.name }) : t("Add {tool} connection", { tool: t("Databases") });
    const pw = v === "add" || v === "plain" || v === "long" ? "typed" : v === "required" ? "none" : v === "lost" ? "lost" : "set";
    const name = field(t("Name"), input(v === "required" ? "analytics-replica" : c.name));
    const basics = `${name}
      ${field(t("Description"), area(v === "long" ? "Read-only replica of the orders database for the reporting team in eu-west-1; refreshed nightly from production." : edit ? "Production orders database of the payments team." : "", t("Optional"), false))}
      ${field(t("Owner"), sel(c.owner === "Personal" ? t("Personal") : c.owner === "Shared" ? t("Shared") : `${wsIcon()} ${t("Workspace {w}", { w: c.owner })}`))}
      ${field(`${t("Engine")} ${inf(t("PostgreSQL is the first engine. Others come later."))}`, `<div class="in val"><span class="t"><svg class="mk sm" aria-hidden="true"><use href="#m-postgresql"/></svg> PostgreSQL</span>${ic("chevron-down", "sm")}</div>`)}
      <div class="hp">${field(t("Host"), input(host, v === "lost" ? "focus" : ""))}${field(t("Port"), input(String(c.port)))}</div>
      ${v === "required" ? errField(t("Database"), `<div class="in"><span class="t"></span></div>`, t("A database is required.")) : field(t("Database"), input(v === "dbonly" ? "payments_reporting" : c.db, v === "dbonly" ? "focus" : ""))}
      ${v === "required" ? errField(t("User"), `<div class="in"><span class="t"></span></div>`, t("A user is required.")) : field(t("User"), input(c.user))}
      ${field(`${t("Password")} ${bdg("neu sm", t("secret"))}`, secret("password", pw))}`;
    const tlsOpen = ["tls", "plain", "lost", "testfail"].includes(v);
    const tlsVal = v === "plain" ? t("Off · Unencrypted") : c.tls === "system CAs" || !edit ? t("On · system CAs") : t("On · CA {ca}", { ca: c.tls });
    const tlsBody = v === "plain"
      ? `${check(t("Use TLS"), false)}${al("warn", "warning", t("Unencrypted"), t("The password, every statement and every row cross the network in clear text."))}`
      : `${check(t("Use TLS"), true)}${field(`${t("CA certificate")} ${inf(t("When empty, Mightyconsole trusts the system's CAs."))}`, area("-----BEGIN CERTIFICATE-----\n••• (Payments Internal CA)", "PEM"))}
        ${field(`${t("Server name")} ${inf(t("Checked against the server's certificate. When empty, the host is checked."))}`, input("", "", t("The host")))}
        ${field(`${t("Client certificate")} ${inf(t("PEM, for mutual TLS. Needs the client key."))}`, area(edit ? "-----BEGIN CERTIFICATE-----\n••• (app_rw)" : "", t("Optional")))}
        ${field(`${t("Client key")} ${bdg("neu sm", t("secret"))}`, secret("client key", v === "lost" ? "lost" : edit ? "set" : "none"))}`;
    const sessVal = v === "long" ? t("{app} · at most {n} rows", { app: "Mightyconsole", n: nf(5000) }) : t("{app} · no row limit", { app: "Mightyconsole" });
    const sessBody = `${field(`${t("Application name")} ${inf(t("Shown to the database, in pg_stat_activity."))}`, input("Mightyconsole"))}${field(`${t("Default row limit")} ${inf(t("A new query tab starts with it. Empty means no limit."))}`, input(v === "long" ? nf(5000) : "", "", t("None")))}`;
    const via = c.via ?? "This server";
    const viaBody = field(t("Reached from"), sel(via === "This server" ? t("This server") : `${ic("window-console", "sm")} ${via} · ${t("SSH host")}`));
    const sections = `${fsx(t("Security (TLS)"), tlsVal, tlsOpen, tlsBody)}${fsx(t("Session"), sessVal, v === "long", sessBody)}${fsx(t("Reached from"), via === "This server" ? t("This server") : t("{h}, SSH host", { h: via }), via !== "This server" && v !== "lost", viaBody)}`;
    const lost = v === "lost" ? al("warn", "warning", t("Saving removes the stored {keys}", { keys: t("password and client key") }), t("This profile now connects somewhere else. Enter the secret again before saving to keep it.")) : "";
    const test = v === "testok" ? al("ok", "checkmark-circle", t("The connection works"), t("Connected to {n} and disconnected again. {v}, TLS 1.3.", { n: c.name, v: c.ver }))
      : v === "testfail" ? al("bad", "error-circle", t("TLS failed"), t("The server's certificate is not signed by {ca}. Check the CA certificate under Security (TLS).", { ca: "Payments Internal CA" })) : "";
    // The test result sits above the footer, so the person sees it where they pressed Test.
    const body = v === "tls" || v === "testfail" ? `${test}${fsx(t("Security (TLS)"), tlsVal, true, tlsBody)}${fsx(t("Session"), sessVal, false)}${fsx(t("Reached from"), t("{h}, SSH host", { h: via }), false)}` : `${lost}${basics}${sections}${test}`;
    return `<div class="scrim"></div><aside class="drw" role="dialog" aria-label="${at(title)}"><div class="sheet-h"><div class="tt" style="flex: 1; min-width: 0"><h2 style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis">${mk("db", "sm")} ${title}</h2></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${body}</div>
      <div class="sheet-f"><button class="b" style="margin-inline-end: auto">${ic("plug-connected")}${t("Test connection")}</button><button class="b">${t("Cancel")}</button><button class="b primary">${t("Save")}</button></div></aside>`;
  }

  // ---------- The destructive confirmation (DOC-25's typed confirmation; the phrase is the connection's name, DOC-33) ----------
  function confirmDlg({ kind = "DELETE", sql = SQL_DELETE, c = "orders-prod", typed = "orders-prod", what = "A DELETE without WHERE removes every row of its table. It commits at once and cannot be undone." } = {}) {
    const cc = conn(c) ?? { name: c, host: "pg-reporting-ro-a.eu-west-1.rds.corp.example", port: 5432, db: "orders_reporting_2026_archive", user: "reporting_admin" };
    const short = c.length > 40 ? `${c.slice(0, 18)}…${c.slice(-12)}` : c;
    const title = t("Run {k} on {c}?", { k: kind, c: short });
    return `<div class="scrim"></div><div class="dlg wide sx" role="alertdialog" aria-label="${at(t("Run {k} on {c}?", { k: kind, c }))}">
      <div class="dhd"><h2 class="dt">${title}</h2></div>
      <div class="dbd">
        <dl class="dl"><dt>${t("Tool")}</dt><dd>${mk("db", "sm")} ${t("Databases")}</dd><dt>${t("Profile")}</dt><dd style="overflow-wrap: anywhere"><b>${c}</b></dd><dt>${t("Server")}</dt><dd class="mono">${cc.host}:${cc.port} · ${cc.db}</dd><dt>${t("User")}</dt><dd class="mono">${cc.user}</dd><dt>${t("Risk")}</dt><dd>${riskBdg("destructive")} <span class="mono">${kind}</span></dd></dl>
        <div class="stmtb">${sql.map(sq).join("\n")}</div>
        <div class="stack"><b>${t("What happens")}</b><span>${t(what)}</span></div>
        <div class="field confirm-f"><label>${t("Type {s} to confirm", { s: `<span class="mono" style="overflow-wrap: anywhere">${c}</span>` })}</label><div class="in val mono focus"><span class="t">${typed}<span class="caret"></span></span></div><span class="hint">${t("Exactly as shown, capitals included. The server checks it too.")}</span></div>
      </div>
      <div class="df"><span class="note l" title="${at(t("The audit log keeps the statement's kind, its SHA-256 and the row count, never its text."))}">${ic("history")}${t("Recorded as {u}", { u: P.alice.n })}</span><button class="b">${t("Cancel")}</button>${dangerBtn(t("Run {k}", { k: kind }), typed !== c)}</div></div>`;
  }

  // ---------- Export (DBee's export.run in the server: CSV, TSV, JSON Lines; a browser download of at most 256 MiB) ----------
  // v: form | running | cap | notread
  function exportDlg(v = "form") {
    const sqlBox = (lines) => `<div class="stmtb">${lines.map(sq).join("\n")}</div>`;
    const sub = t("Runs the statement again and downloads the result. At most 256 MiB.");
    let body;
    let foot = `<button class="b">${t("Cancel")}</button><button class="b primary">${ic("arrow-download")}${t("Export")}</button>`;
    if (v === "notread") {
      body = `<div class="stack"><span>${riskBdg("write")} <span class="mono">UPDATE</span></span>${sqlBox(SQL_WRITE)}</div>${al("info", "info", t("Only a statement that reads can be exported"), t("Export runs the statement again, and this one changes data. Run it in the query tab instead."))}`;
      foot = `<button class="b">${t("Close")}</button>`;
    } else if (v === "running") {
      body = `<div class="stack"><b>${t("Exporting…")}</b><div class="prog" style="--p: 33%"></div><span class="dhint">${t("{a} MiB of at most 256 MiB · {r} rows", { a: 84, r: nf(412000) })}</span></div>`;
      foot = `<button class="b">${t("Cancel")}</button>`;
    } else {
      body = `${sqlBox(SQL_READ.slice(0, 3).concat(["…"]))}
        ${v === "cap" ? al("bad", "error-circle", t("Stopped at 256 MiB"), t("The result is larger than one download holds. Nothing was saved. Set a row limit and export again.")) : ""}
        <div class="field"><label>${t("Format")}</label>${radios(["CSV", "TSV", "JSON Lines"], "CSV")}</div>
        ${field(`${t("Row limit")} ${inf(t("Empty means every row, up to 256 MiB."))}`, input(v === "cap" ? "" : "", v === "cap" ? "focus" : "", t("None")))}
        ${fsx(t("CSV options"), t("header row · comma · double quote · LF"), false)}`;
    }
    return `<div class="scrim"></div><div class="dlg sx" role="dialog" aria-label="${t("Export the result")}">
      <div class="dhd"><h2 class="dt">${t("Export the result")}</h2>${v === "notread" ? "" : `<p class="dd">${sub}</p>`}</div>
      <div class="dbd">${body}</div><div class="df">${foot}</div></div>`;
  }
  const toast = (text) => `<div class="toast" role="status">${ic("checkmark-circle")}<span>${text}</span></div>`;

  // ---------- Whole-view states (guidelines §4.10) ----------
  function statePage(kind) {
    if (kind === "empty") return `<div class="empty-state">${mk("db", "es-ic")}<b>${t("No Databases connections added")}</b><span class="muted">${t("Add a PostgreSQL database to browse its tables and run SQL.")}</span><div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">${ic("add")}${t("Add connection")}</button><button class="b">${t("Import profiles…")}</button></div><a class="lnk" href="#">${t("Databases in the docs")}</a></div>`;
    if (kind === "noaccess") return `<div class="empty-state">${ic("lock-closed", "es-ic")}<b>${t("No permission to use {c}", { c: "orders-prod" })}</b><span class="muted" style="max-width: 560px; text-align: center">${t("Needs {p} on {c}. Nothing assigned to you in {w} covers this. A workspace admin of {w} can grant it.", { p: "<code>db.read</code>", c: "<b>orders-prod</b>", w: WS })}</span><button class="b">${t("Copy access request")}</button></div>`;
    if (kind === "loading") return `<div class="dq"><div class="pg-head"><div class="pg-titles"><h1 class="pg-title">${t("Query 1")}</h1><p class="pg-sub">${t("Connecting to {name}…", { name: "<b>orders-prod</b>" })}</p></div></div><div class="dq-bar"><span class="skr" style="width: 96px; height: 32px"></span><span class="skr" style="width: 120px"></span></div><div class="dq-ed"><div class="skr" style="height: 236px"></div></div><div class="dq-div"></div><div class="dq-res"></div></div>`;
    return "";
  }
