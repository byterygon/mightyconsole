  // ---------- Protected environments (3.17.2): a click, not typed text; the server checks it ----------
  const protectedDlg = () => `<div class="scrim"></div><div class="dlg sx" role="alertdialog" aria-label="${t("Send DELETE /users/42 to production?")}">
      <div class="dhd"><h2 class="dt">${t("Send DELETE /users/42 to production?")}</h2></div>
      <div class="dbd"><dl class="dl"><dt>${t("Environment")}</dt><dd>${envChip("prod")}</dd><dt>URL</dt><dd class="mono" style="word-break: break-all">https://payments.example.org/api/users/42</dd><dt>${t("Credential")}</dt><dd>${t("your token")}</dd></dl>
        <p class="note">${ic("shield")}${t("production is protected by the API's editors: every POST, PUT, PATCH and DELETE asks first.")}</p></div>
      <div class="df"><span class="note l">${ic("history")}${t("Recorded as {u}", { u: P.carol.n })}</span><button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("send")}${t("Send to production")}`)}</div></div>`;
  // The first time, a protected environment is never picked by itself.
  const pickEnvMenu = () => `<div class="menu" role="listbox" style="left: 96px; top: 154px; min-width: 260px">
      <div class="mh">${t("Pick an environment for {a}", { a: API })}</div>
      ${ENVS.map((e) => `<div class="mi${e.id === "dev" ? " hi" : ""}" role="option">${envDot(e.id)}<span>${t(e.name)}</span><span class="d mono">${e.base.replace("https://", "")}</span>${e.prot ? ic("shield", "sm") : ""}</div>`).join("")}
      <div class="help">${t("Your choice is kept for next time. Protected environments are never picked for you.")}</div></div>`;

  // ---------- Login requests (3.17.1): the token is fetched and refreshed by the server ----------
  function loginSheet() {
    return sheet(t("bearerAuth for staging"), t("How the server gets the token it adds to each request."), `
      ${field(t("The token comes from"), `<div class="opts">${opt("src", t("A stored token"), t("Set once, write-only."))}${opt("src", t("A login request"), t("The server logs in when the token is missing or about to expire, and once again after a 401."), { sel: true })}</div>`)}
      ${field(t("Login request"), `<div class="in val">${mth("POST")}<span class="t mono">/auth/login · Service login</span>${ic("chevron-down", "sm")}</div>`, t("A request of the API, kept by its editors. Its body uses {u} and {p}.", { u: varTok("username"), p: varTok("password") }))}
      <div class="fgrid">${field(t("Token (jq)"), input(".access_token // .token", "mono"))}${field(t("Expires in seconds (jq)"), input(".expires_in", "mono"), t("Else the JWT's exp, else 15 minutes."))}</div>
      ${field(t("Who logs in"), `<span class="segb" style="height: var(--by-size-control-md)"><span class="sel">${t("Each person, with their own username and password")}</span><span>${t("One service account")}</span></span>`)}
      <div class="card"><div class="ch">${ic("flash", "sm")}<b>${t("Token from login, refreshed 2 min ago")}</b><span class="flex"></span><button class="b subtle sm">${t("Log in again")}</button></div><span class="cd">${t("Yours, in memory on the server, for staging · expires in 13 min · never stored, never sent to the browser.")}</span></div>`,
      `<button class="b">${ic("play")}${t("Try the login")}</button><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary">${t("Save")}</button>`);
  }

  // ---------- Folders (3.16): auth, headers, variables and rules that requests inherit ----------
  function folderPage() {
    const r = (m, n) => `<tr><td>${mth(m)}</td><td>${n}</td></tr>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${ic("folder")} ${t("Checkout flow")}</h2><p class="pg-sub">${t("Your folder · 3 requests · request → folder → API")}</p></div><div class="pg-actions"><button class="b subtle">${ic("add")}${t("Add a request")}</button><button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button></div></div>
      <div class="stabs" role="tablist">${["Requests", "Auth", "Headers", "Variables", "After response"].map((x, i) => `<span class="stab${i === 1 ? " sel" : ""}">${t(x)}</span>`).join("")}</div>
      <div class="split"><div class="main"><div class="tp">
        ${field(t("Type"), sel(t("Bearer token")))}
        ${field(t("Token"), `<div class="in val"><span class="t">${t("Token from a login request")} · ${mth("POST")} <span class="mono">/auth/login</span></span>${ic("chevron-down", "sm")}</div>`, t("Requests in this folder whose auth is Inherit use it."))}
        <div class="stack"><b>${t("Inherited by")}</b><span>${t("3 requests in this folder; 1 sets its own auth and is not affected.")}</span></div></div></div>
        <div class="side" style="width: 360px"><b>${t("In this folder")}</b><table class="kvt"><tbody>${r("POST", "Log in as Carol")}${r("POST", "Create a payment")}${r("POST", "Capture it")}</tbody></table><span class="lcap">${t("Folders hold the flows you build and the requests that are not in the spec; a request of the spec also stays under its endpoint.")}</span></div></div></div>`;
  }

  // ---------- History (3.16) ----------
  function historyPage() {
    const r = (tm, m, p, e, st, tone, ms, n) => `<tr><td class="muted">${tm}</td><td>${mth(m)} <span class="mono" style="font-size: 12px">${p}</span></td><td>${envDot(e)} ${t(env(e).name)}</td><td><span class="st ${tone}" style="color: var(--by-color-status-${tone === "ok" ? "success" : tone === "warn" ? "warning" : "danger"}-fg)">${st}</span></td><td class="r">${ms}</td><td>${n}</td><td class="r"><span class="ra show"><button class="b ib" aria-label="${t("Open")}">${ic("open")}</button><button class="b ib" aria-label="${t("Send again")}">${ic("send")}</button></span></td></tr>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("History")} · ${API}</h2><p class="pg-sub">${t("Your last 200 sends, kept 30 days. Only you see them.")}</p></div><div class="pg-actions">${swt(t("Keep response bodies (7 days)"), false)}<button class="b subtle">${ic("delete")}${t("Clear")}</button></div></div>
      <div class="pg-bar"><div class="in" style="width: 280px">${ic("search")}<span class="t">${t("Search by path or status")}</span></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="mg"><thead><tr><th class="sorted">${t("When")}</th><th>${t("Request")}</th><th>${t("Environment")}</th><th>${t("Status")}</th><th class="r">${t("Time")}</th><th>${t("Saved as")}</th><th></th></tr></thead><tbody>
      ${r("10:42:07", "POST", "/payments", "staging", "201", "ok", "184 ms", "Card payment, 10 EUR")}
      ${r("10:41:55", "POST", "/payments", "staging", "400", "warn", "77 ms", "Card payment, 10 EUR")}
      ${r("10:38:12", "GET", "/payments/pay_7Hc1zP", "staging", "200", "ok", "61 ms", `<span class="muted">${t("not saved")}</span>`)}
      ${r("10:30:40", "POST", "/auth/login", "staging", "200", "ok", "142 ms", `<span class="muted">${t("login, automatic")}</span>`)}
      ${r("09:58:03", "GET", "/users/usr_2041", "dev", "200", "ok", "33 ms", "Bob's user")}
      ${r("09:57:41", "DELETE", "/accounts/acc_TEST9", "dev", "204", "ok", "48 ms", "Close test account")}
      ${r("Yesterday", "POST", "/refunds", "staging", "502", "bad", "30.0 s", "Refund half")}
      </tbody></table></div><div class="pg-foot"><span>${t("Credentials are masked in what was sent. Response bodies are not kept unless you turn it on.")}</span></div></div></div>`;
  }

  // ---------- Code snippets (3.16): made in the browser from what it shows; secrets as placeholders ----------
  function snippetsDlg() {
    const curl = ["curl -X POST 'https://payments.staging.example/api/payments' \\", "  -H 'Authorization: Bearer <token>' \\", "  -H 'Content-Type: application/json' \\", "  -H 'X-Request-Id: {{$uuid}}' \\", "  --data-raw '{", '    "amount": "10.00",', '    "currency": "EUR",', '    "accountId": "acc_31F9",', '    "method": { "type": "card", "token": "{{cardToken}}" },', '    "reference": "{{$uuid}}"', "  }'"];
    return `<div class="scrim"></div><div class="dlg wide sx" role="dialog" aria-label="${t("Code")}" style="width: 760px">
      <div class="dhd"><h2 class="dt">${t("Code")}</h2><p class="dd">${t("This request in another language. Secret variables and credentials stay as placeholders: the browser never has their values.")}</p></div>
      <div class="dbd"><span class="segb" style="height: var(--by-size-control-md); align-self: flex-start">${["curl", "HTTP", "fetch", "Python", "Go", "Java", "C#"].map((x, i) => `<span class="${i === 0 ? "sel" : ""}">${x}</span>`).join("")}</span>${monaco(curl.map(at).map((l) => l.replace(/&lt;token&gt;|\{\{[$\w]+\}\}/g, (m) => `<span class="vtok">${m}</span>`)))}</div>
      <div class="df"><button class="b">${t("Close")}</button><button class="b primary">${ic("copy")}${t("Copy")}</button></div></div>`;
  }

  // ---------- Import and export (3.13, 3.16) ----------
  function importDlg({ result = false } = {}) {
    const kinds = [["Postman", t("collection v2.1, environment, globals")], ["Insomnia", t("export file")], ["Bruno", t("collection, JSON export")], ["cURL", t("a command; also pasted into the URL")], ["HAR", t("from the browser's network tab")], ["OpenAPI", t("a spec file: adds an API")], ["Mightyconsole", t("your requests, exported")]];
    const body = result
      ? `${al("ok", "checkmark-circle", t("Imported 23 requests into {a}", { a: API }), t("18 matched an endpoint of the spec; 5 kept as requests not in the spec."))}
         <dl class="dl"><dt>${t("Folders")}</dt><dd>${t("3, kept as folders")}</dd><dt>${t("Variables")}</dt><dd>${t("9 into your variables for staging; 2 marked secret in Postman went to your secret store")}</dd><dt>${t("Dropped")}</dt><dd>${t("4 pre-request scripts, 6 tests, 1 auth helper (scripts come in milestone 2)")}</dd><dt>${t("Secrets found")}</dt><dd>${t("1 header value moved to a secret variable: X-Api-Key → {v}", { v: varTok("apiKey") })}</dd></dl>`
      : `<div class="opts" style="display: grid; grid-template-columns: 1fr 1fr; gap: 8px">${kinds.map(([k, d], i) => opt("kind", k, d, { sel: i === 0 })).join("")}</div>
         <div class="drop" style="padding: 18px; border: 1px dashed var(--by-color-border-strong); border-radius: var(--by-radius-lg); text-align: center">${ic("arrow-upload")} ${t("Drop the collection and environment files here, or choose them")}</div>
         ${field(t("Into"), sel(`${API} · ${t("your requests")}`), t("Requests are matched to endpoints by method and path; the rest are kept as not in the spec."))}`;
    return `<div class="scrim"></div><div class="dlg wide sx" role="dialog" aria-label="${t("Import")}" style="width: 680px">
      <div class="dhd"><h2 class="dt">${result ? t("Import done") : t("Import")}</h2></div><div class="dbd">${body}</div>
      <div class="df">${result ? `<button class="b primary">${t("Close")}</button>` : `<button class="b">${t("Cancel")}</button><button class="b primary">${t("Import")}</button>`}</div></div>`;
  }
  function exportDlg() {
    return `<div class="scrim"></div><div class="dlg sx" role="dialog" aria-label="${t("Export")}">
      <div class="dhd"><h2 class="dt">${t("Export your requests")}</h2></div>
      <div class="dbd"><div class="opts">${opt("f", "Postman v2.1", t("A collection and an environment file"), { sel: true })}${opt("f", "Mightyconsole", t("For another Mightyconsole server"))}</div>
        ${check(t("Include the samples of {a}", { a: API }), false)}
        <p class="note">${ic("lock-closed")}${t("Never in an export: secret values, credentials. Secret variables travel as their names.")}</p></div>
      <div class="df"><button class="b">${t("Cancel")}</button><button class="b primary">${ic("arrow-export")}${t("Export")}</button></div></div>`;
  }

  // ---------- The drift report (3.17.9): counts only, no values, no names ----------
  function driftPage() {
    const r = (m, p, st, path, kind, n, first, last) => `<tr><td>${mth(m)} <span class="mono" style="font-size: 12px">${p}</span></td><td>${st}</td><td class="mono" style="font-size: 12px">${path}</td><td>${kind}</td><td class="r">${n}</td><td class="muted">${first}</td><td class="muted">${last}</td></tr>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Drift report")} · ${API}</h2><p class="pg-sub">${t("Where responses differed from spec v7, from everyone's sends. Counts only: never a value, never who sent it.")}</p></div><div class="pg-actions"><button class="b subtle">${ic("copy")}${t("Copy report")}</button></div></div>
      ${`<div style="padding: var(--by-space-stack-md) var(--by-space-inset-lg) 0">${al("warn", "warning", t("12 responses had {x} where the spec does not allow null", { x: '<span class="mono">email: null</span>' }), t("GET /users/{id}, status 200, since 2 Dec."))}</div>`}
      <div class="pg-region"><div class="tbl-wrap"><table class="mg"><thead><tr><th>${t("Endpoint")}</th><th>${t("Status")}</th><th>${t("JSON path")}</th><th>${t("Difference")}</th><th class="r sorted">${t("Count")}</th><th>${t("First seen")}</th><th>${t("Last seen")}</th></tr></thead><tbody>
      ${r("GET", "/users/{id}", "200", "$.email", t("null not allowed"), 12, t("2 Dec"), t("{a} ago", { a: "8 min" }))}
      ${r("GET", "/users/{id}", "200", "$.role", t("not in the enum"), 3, t("8 Dec"), t("{a} ago", { a: "8 min" }))}
      ${r("POST", "/refunds", "502", "—", t("status not declared"), 2, t("8 Dec"), t("yesterday"))}
      ${r("GET", "/payments", "200", "$.items[].fee", t("property not allowed"), 41, t("1 Dec"), t("{a} ago", { a: "1 h" }))}
      </tbody></table></div><div class="pg-foot"><span>${t("A new spec version starts a new count. Editors of the API can clear it.")}</span></div></div></div>`;
  }

  // ---------- Checks before sending, and dynamic values (3.16, 3.17.3) ----------
  function checksBody() {
    const lines = ["{", '  "amount": 10,', '  "currency": "EURO",', '  "accountId": "{{accountId}}",', '  "method": {', '    "type": "card"', "  }", "}"].map(jl);
    const lens = (x) => `<span class="lens">${x}</span>`;
    return `<div class="tp">${bodyBar({})}${monaco(lines, { cls: { 1: "wavy", 2: "wavy", 5: "wavy" }, after: { 1: lens(t("expected string · decimal")), 2: lens(t("not one of EUR, USD, VND")), 5: lens(t("token is required")) }, tag: "JSON" })}
      <div class="tbar">${bodyStatus("bad")}<span class="lcap">${t("Sending is still allowed: the spec may be wrong, and the drift report helps find out.")}</span></div></div>`;
  }
  function suggestBody() {
    const lines = BODY.slice(0, 8).map(jl).concat(['  "reference": "{{$r|"'.replace("|", '<span class="caret"></span>')], ["}"]);
    const sug = `<div class="menu" role="listbox" style="left: 220px; top: 200px; min-width: 330px">${[["$randomString", t("16 letters and digits")], ["$randomInt", t("0 to 1,000")], ["$randomEmail", "a@b.example"], ["$randomName", t("a made-up name")]].map(([n, d], i) => `<div class="mi${i === 0 ? " hi" : ""}" role="option"><span class="vtok">{{${n}}}</span><span class="d">${d}</span></div>`).join("")}<div class="help">${t("Made on the server at send time; the values sent show in the timeline.")}</div></div>`;
    return `<div class="tp">${bodyBar({})}<div class="anchor" style="flex: 1; display: flex; min-height: 0">${monaco(lines, { cur: 8, tag: "JSON" })}${sug}</div></div>`;
  }

  // ---------- States ----------
  function statePage(kind) {
    const center = (inner) => `<div class="pg"><div class="pg-region" style="display: grid; place-items: center; border: 0">${inner}</div></div>`;
    if (kind === "loading") return `<div class="rp"><div class="rp-head"><span class="skel" style="width: 220px; height: 14px"></span></div><div class="ubar"><span class="skel" style="flex: 1; height: 32px"></span></div><div class="rsplit"><section class="rq"><div class="tp">${[80, 60, 90, 70].map((w) => `<span class="skel" style="width: ${w}%; height: 12px"></span>`).join("")}</div></section><section class="rs">${responsePane("none")}</section></div></div>`;
    if (kind === "firstsync") return center(`<div class="empty-state"><span class="es-ic">${ic("arrow-clockwise")}</span><b>${t("Reading the spec…")}</b><span class="muted">${t("First sync of {a} from {u}", { a: API, u: '<span class="mono">/v3/api-docs</span>' })}</span><span class="skel" style="width: 220px; height: 6px"></span></div>`);
    if (kind === "noaccess") return center(`<div class="empty-state" style="max-width: 520px">${ic("lock-closed")}<b>${t("You don't have access to {t} on {p}", { t: t("API client"), p: API })}</b><span class="muted">${t("Nothing assigned to you in {w} covers this.", { w: WS })} ${t("A workspace admin of {w} can grant it.", { w: WS })}</span><button class="b">${ic("copy")}${t("Copy access request")}</button></div>`);
    return "";
  }
  // An endpoint with nothing saved yet: a new request, filled from the spec, not saved until you save it.
  function newRequestPage() {
    return requestPage({ name: t("New request"), m: "GET", path: "/payments/{paymentId}", tag: "payments", saved: false, tab: "Params", resp: "none", vals: { paymentId: "" }, fresh: true });
  }
