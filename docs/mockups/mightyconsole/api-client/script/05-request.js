  // ---------- The request editor (DOC-30 3.14): title row, URL bar, the request on the left, the response on the right ----------
  const RTABS = ["Params", "Body", "Auth", "Headers", "Variables", "After response", "Docs"];
  const cell = (v, cls = "") => `<div class="cell ${cls}">${v}</div>`;
  const fmark = (cls, icon, text, actions = "") => `<div class="fmark ${cls}">${ic(icon)}<span>${text}</span>${actions}</div>`;
  // The URL as the server will build it: the environment's base URL (read-only, set by the API's editors) + the path with values.
  function urlBar({ m = "POST", path = "/payments", e = "staging", q = "", send = "ready", user = "carol", unenc = false, vals = {} } = {}) {
    const E = env(e);
    const shown = path.replace(/\{(\w+)\}/g, (_, n) => (vals[n] ? `<span class="pv">${vals[n]}</span>` : `<span class="pv">{${n}}</span>`));
    const write = !["GET", "HEAD", "OPTIONS"].includes(m);
    const base = unenc ? "http://billing.corp.example:8080" : E.base;
    let btn;
    if (send === "sending") btn = `<button class="send stop">${ic("dismiss")}${t("Cancel")}</button>`;
    else if (write && user === "bob") btn = `<button class="send dis" disabled title="${at(need("api.write", "viewer"))}">${ic("send")}${t("Send")}</button>`;
    else if (send === "blocked") btn = `<button class="send dis" disabled title="${at(t("Set the missing variables first"))}">${ic("send")}${t("Send")}</button>`;
    else btn = `<button class="send${E.prot ? " prod" : ""}" title="${at(t("Send to {e} (Ctrl+Enter)", { e: t(E.name) }))}">${E.prot ? "" : `<span class="ebar ${E.tone}"></span>`}${ic("send")}${t("Send")}<span class="esub">${t(E.name)}</span>${E.prot ? ic("shield", "sm") : ""}</button>`;
    return `<div class="ubar">
      <div class="msel" role="combobox" aria-label="${t("Method")}">${mth(m)}${ic("chevron-down", "sm")}</div>
      <div class="url" role="textbox" aria-label="${t("URL")}"><span class="base" title="${at(t("The base URL of {e}, set by the API's editors. Requests reach only this address and below it."))}">${unenc ? ic("warning", "sm warnc") : ic("lock-closed", "sm")}${base}</span>${shown}${q ? `<span class="q">${q}</span>` : ""}</div>
      ${btn}</div>${write && user === "bob" ? `<div class="ureason">${ic("lock-closed", "sm")}${need("api.write", "viewer")}</div>` : ""}`;
  }
  function rqHead({ name = "Card payment, 10 EUR", m = "POST", path = "/payments", tag = "payments", saved = true, user = "carol", extra = "", readOnly = false, owner = "" } = {}) {
    const actions = readOnly
      ? `<button class="b primary">${ic("copy")}${t("Copy to my requests")}</button>`
      : `<button class="b subtle" title="${t("Save (Ctrl+S)")}">${ic("save")}${t("Save")}</button><button class="b subtle">${ic("people-queue")}${t("Share")}${ic("chevron-down", "sm")}</button><button class="b subtle">${ic("code")}${t("Code")}</button><button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button>`;
    return `<div class="rp-head"><span class="nm">${name}</span>${saved ? "" : `<span class="muted">· ${t("not saved")}</span>`}${owner ? bdg("neu", owner) : ""}<span class="crumb">${tag} › ${mth(m)} <span class="mono">${path}</span></span>${extra}<span class="flex"></span>${actions}</div>`;
  }
  const rtabs = (sel, n = {}) => `<div class="stabs" role="tablist">${RTABS.map((x) => `<span class="stab${x === sel ? " sel" : ""}" role="tab">${t(x)}${n[x] !== undefined ? ` <span class="n">${n[x]}</span>` : ""}</span>`).join("")}</div>`;

  // Params: path, query, header and cookie params of the endpoint, with the marks of DOC-30 3.5.
  function paramsTab({ marks = false, ro = false, moved = false, oos = false, fresh = false, path = "/payments", m = "POST", vals = {} } = {}) {
    const row = (name, req, val, ty, o = {}) => `<tr class="${o.gone ? "gone" : ""}${o.mark ? " hasmark" : ""}"><td style="width: 24px">${check("", o.on !== false, ro)}</td><td class="nm">${name}${req ? '<span class="rq2" title="required">*</span>' : ""}</td><td class="v">${cell(val || t("empty"), val ? (o.focus ? "focus" : "") : "ph")}</td><td class="ty${o.newTy ? " new" : ""}">${ty}</td></tr>${o.mark ? `<tr class="markrow"><td></td><td colspan="3">${o.mark}</td></tr>` : ""}`;
    const grp = (l) => `<tr class="grp"><td colspan="4">${l}</td></tr>`;
    if (fresh) {
      const sug = `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); min-width: 300px"><div class="mh">${t("From your last responses")}</div>${[["pay_8Kd2mQ", "POST /payments · 10:42"], ["pay_7Hc1zP", "GET /payments · 10:38"], ["pay_6Tq9aB", "GET /payments · 10:38"]].map(([v, d], i) => `<div class="mi${i === 0 ? " hi" : ""}"><span class="mono">${v}</span><span class="d">${d}</span></div>`).join("")}</div>`;
      return `<div class="tp"><table class="kvt" aria-label="${t("Params")}"><thead><tr><th></th><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("Type")}</th></tr></thead><tbody>
        <tr class="grp"><td colspan="4">${t("Path")}</td></tr><tr><td style="width: 24px">${check("", true)}</td><td class="nm">paymentId<span class="rq2">*</span></td><td class="v"><div class="anchor"><div class="cell focus">pay_<span class="caret"></span></div>${sug}</div></td><td class="ty">string</td></tr>
        <tr class="grp"><td colspan="4">${t("Query")}</td></tr>${row("expand", false, "", "enum events, refunds")}</tbody></table>
        <span class="lcap" style="margin-top: 120px">${t("Nothing saved for this endpoint yet: this request is filled from the spec, and kept once you save it.")}</span></div>`;
    }
    if (!marks && !moved && !oos && path !== "/payments") {
      const ps = [...path.matchAll(/\{(\w+)\}/g)].map((x) => x[1]);
      const rows3 = [...(ps.length ? [grp(t("Path")), ...ps.map((n) => row(n, true, vals[n] ?? "", "string"))] : []), grp(t("Query")), row(m === "GET" ? "expand" : "dryRun", false, "", m === "GET" ? "enum" : "boolean", { on: false })];
      return `<div class="tp"><table class="kvt" aria-label="${t("Params")}"><thead><tr><th></th><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("Type")}</th></tr></thead><tbody>${rows3.join("")}</tbody></table></div>`;
    }
    if (moved || oos) {
      const rows2 = moved ? [grp(t("Path")),
        row("id", true, "", "string", { focus: true, mark: fmark("info", "info", t("New in the spec, required: the new name of userId."), ` <button class="b sm">${t("Copy {v} from userId", { v: "usr_2041" })}</button>`) }),
        row("userId", false, "usr_2041", "string", { gone: true, on: false, mark: fmark("", "warning", t("Not in the spec any more.")) }),
        grp(t("Query")), row("expand", false, "accounts", "string")]
        : [grp(t("Path")), row("accountId", false, "acc_TEST9", "—"), grp(t("Header")), row("X-Request-Id", false, varTok("$uuid"), "—")];
      return `<div class="tp"><table class="kvt" aria-label="${t("Params")}"><thead><tr><th></th><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("Type")}</th></tr></thead><tbody>${rows2.join("")}</tbody></table>${oos ? `<span class="lcap">${t("Outside the spec: sent as typed, not checked. The path stays under the environment's base URL.")}</span>` : ""}</div>`;
    }
    const rows = [
      grp(t("Query")),
      marks ? row("dryRun", false, "false", "boolean", { gone: true, on: false, mark: fmark("", "warning", t("Not in the spec any more."), ` ${check(t("Send anyway"), false)}`) }) : row("dryRun", false, "false", "boolean"),
      grp(t("Header")),
      row("X-Request-Id", false, varTok("$uuid"), "string · uuid"),
      ...(marks ? [row("Idempotency-Key", true, "", "string", { mark: fmark("info", "info", t("New in the spec, required. Nothing is sent until you fill it."), ` <button class="b subtle sm">${t("Use {v}", { v: "{{$uuid}}" })}</button>`), focus: true })] : []),
    ];
    return `<div class="tp"><table class="kvt" aria-label="${t("Params")}"><thead><tr><th></th><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("Type")}</th></tr></thead><tbody>${rows.join("")}</tbody></table>
      <span class="lcap">${t("Path, query, header and cookie params come from the spec. Extra headers are on Headers.")}</span></div>`;
  }

  // Body: Monaco with the schema; the media type, the kind of body, Fill from the spec, and a form view (3.17.3).
  function bodyBar({ kind = "JSON", view = "Text", fill = false } = {}) {
    return `<div class="tbar">${sel(kind === "JSON" ? "Raw · application/json" : kind === "Form" ? "Form · x-www-form-urlencoded" : kind === "Multipart" ? "Multipart · form-data" : kind === "Binary" ? t("Binary file") : "GraphQL")}${kind === "JSON" ? tg([t("Text"), t("Form")], t(view)) : ""}<span class="flex"></span>${kind === "JSON" ? `<span class="anchor"><button class="b subtle sm">${ic("braces", "sm")}${t("Fill from the spec")}${ic("chevron-down", "sm")}</button>${fill ? fillMenu() : ""}</span>` : ""}</div>`;
  }
  const bodyStatus = (ck = "ok") => (ck === "ok" ? `<span class="chk ok">${ic("checkmark-circle")}${t("Matches the schema")}</span>` : ck === "marks" ? `<span class="chk warn">${ic("warning")}${t("3 parts no longer fit the spec")}</span>` : `<span class="chk warn">${ic("warning")}${t("{n} problems", { n: 3 })}</span>`);
  const fillMenu = () => `<div class="menu" role="menu" style="right: 0; top: calc(100% + 2px); min-width: 280px">
      <div class="mh">${t("From the spec's examples")}</div>
      <div class="mi hi" role="menuitem">${ic("document", "sm")}<span>card-payment</span><span class="d">${t("example")}</span></div>
      <div class="mi" role="menuitem">${ic("document", "sm")}<span>bank-transfer</span><span class="d">${t("example")}</span></div>
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("flash", "sm")}<span>${t("Made from the schema")}</span><span class="d">${t("required fields only")}</span></div>
      <div class="mi" role="menuitem">${ic("flash", "sm")}<span>${t("Made from the schema")}</span><span class="d">${t("every field")}</span></div>
      <div class="help">${t("Replaces the body. Undo with Ctrl+Z.")}</div></div>`;
  function bodyTab({ marks = false, view = "Text", kind = "JSON", fill = false, ro = false } = {}) {
    if (kind === "Multipart") {
      const r = (n, ty, v, o = "") => `<tr><td style="width: 24px">${check("", true)}</td><td class="nm">${n}</td><td style="width: 70px" class="ty">${ty}</td><td class="v">${v}</td><td style="width: 30px">${o}</td></tr>`;
      return `<div class="tp">${bodyBar({ kind })}<table class="kvt" aria-label="${t("Parts")}"><thead><tr><th></th><th>${t("Name")}</th><th>${t("Kind")}</th><th>${t("Value")}</th><th></th></tr></thead><tbody>
        ${r("description", t("text"), cell("Statement for November"))}
        ${r("file", t("file"), `<div class="cell">${ic("document", "sm")}&nbsp;statement-2026-11.pdf · 1.8 MB · ${t("uploaded")}</div>`, `<button class="b ib" aria-label="${t("Remove")}">${ic("dismiss", "sm")}</button>`)}
        ${r("attachments[]", t("file"), `<div class="cell ph">${ic("arrow-upload", "sm")}&nbsp;${t("Choose a file…")}</div>`)}
        </tbody></table>
        ${al("info", "info", t("Files stay on the server only while this tab is open"), t("A file part is uploaded to the server in parts and kept 1 hour after its last use. It is never saved with the request: Save keeps the part's name, and the file is chosen again next time."))}</div>`;
    }
    const lens = (txt, cls = "") => `<span class="lens ${cls}">${txt}</span>`;
    if (view === "Form") {
      const fr = (n, ty, v, req = false, mark = "") => `<div class="fr"><span class="nm2">${n}${req ? '<span style="color: var(--by-color-status-danger-fg)">*</span>' : ""}</span>${v}<span class="ty">${ty}</span></div>${mark}`;
      return `<div class="tp">${bodyBar({ view })}<div class="form2">
        ${fr("amount", "string · decimal", input('"10.00"', "mono"), true)}
        ${fr("currency", "enum", sel("EUR"), true)}
        ${fr("accountId", "string", input("{{accountId}}", "mono"), true)}
        ${fr("method", "object", `<span class="muted">type: card</span>`, true)}
        <div class="nest">${fr("type", "enum", tg(["card", "bank", "wallet"], "card"), true)}${fr("token", "string", input("{{cardToken}}", "mono"), true)}</div>
        ${fr("reference", "string", input("{{$uuid}}", "mono"))}
        ${fr("metadata", "object", `<button class="b subtle sm">${ic("add", "sm")}${t("Add a key")}</button>`)}
        ${fr("tags", "array", `<button class="b subtle sm">${ic("add", "sm")}${t("Add an item")}</button>`)}
        </div><span class="lcap">${t("The form and the text edit the same body; switch at any time.")}</span></div>`;
    }
    const lines = marks
      ? ["{", '  "amount": "10.00",', '  "currency": "EUR",', '  "accountId": "{{accountId}}",', '  "method": {', '    "type": "card",', '    "token": "{{cardToken}}"', "  },", '  "reference": "{{$uuid}}"', "}"].map(jl)
      : BODY.map(jl);
    const after = marks ? { 1: lens(t("the spec now expects integer")), 8: lens(t("not in the spec any more")), 9: lens(`${t("new in the spec: customerEmail (required)")} <button class="b subtle sm" style="height: 20px">${t("Insert")}</button>`, "info") } : {};
    const cls = marks ? { 1: "wavy", 8: "gone" } : {};
    return `<div class="tp">${bodyBar({ view, fill })}${monaco(lines, { cur: ro ? -1 : marks ? 9 : 3, cls, after, tag: "JSON" })}
      <div class="tbar">${bodyStatus(marks ? "marks" : "ok")}<span class="flex"></span>${ro ? "" : `<span class="lcap">${t("Type {v} for a variable; {d} for a value made at send time.", { v: "{{", d: "{{$" })}</span>`}</div></div>`;
  }

  // Auth (3.8.4, 3.16): the type, where the value comes from, and my own value, write-only.
  function authTab({ mode = "inherit", e = "staging", login = false, menu = false, mine = false } = {}) {
    const types = () => `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); min-width: 320px">
      <div class="mi hi" role="option">${ic("arrow-enter-left", "sm")}<span>${t("Inherit from the API")}</span><span class="d">Bearer · bearerAuth</span></div><div class="ms"></div>
      ${["No auth", "Basic", "Bearer token", "API key", "Digest", "OAuth 2 · client credentials", "OAuth 2 · password", "JWT bearer", "AWS Signature v4"].map((x) => `<div class="mi" role="option">${ic("key", "sm")}<span>${t(x)}</span></div>`).join("")}
      <div class="ms"></div><div class="mi" role="option">${ic("flash", "sm")}<span>${t("Token from a login request")}</span></div></div>`;
    const used = mine ? `<span class="src over">${ic("person")}${t("Your token")}</span>` : login ? `<span class="src over">${ic("flash")}${t("Token from login, refreshed 2 min ago")}</span>` : `<span class="src">${ic("box")}${t("The API's token")}</span>`;
    const wo = (state, who) => `<div class="wo">${ic("lock-closed")}<span><b>${state}</b> · ${who}</span><span class="flex"></span>${state === t("Set") ? `<button class="b sm">${t("Replace…")}</button><button class="b subtle sm">${ic("delete", "sm")}${t("Remove")}</button>` : `<button class="b sm">${ic("add", "sm")}${t("Set my own…")}</button>`}</div>`;
    return `<div class="tp">
      ${field(t("Type"), `<div class="anchor">${sel(mode === "inherit" ? t("Inherit from the API") + " · Bearer (bearerAuth)" : t("Bearer token"), menu ? "focus" : "")}${menu ? types() : ""}</div>`, t("Inherit is the default: request → folder → API."))}
      <div class="field"><label>${t("Used when you send to {e}", { e: t(env(e).name) })}</label><div class="tbar">${used}${inf(t("At send: your own value if you set one, else the API's, else none. The value is added by the server; it never comes back to the browser."))}</div></div>
      ${login ? field(t("Your login for {e}", { e: t(env(e).name) }), `<div class="wo">${ic("lock-closed")}<span><b>${t("Set")}</b> · ${t("your username and password, by you on 2 Dec")}</span><span class="flex"></span><button class="b sm">${t("Replace…")}</button></div>`, t("Write-only: only you set it, and nobody can read it back, you included."))
        : field(t("Your token for {e}", { e: t(env(e).name) }), mine ? wo(t("Set"), t("by you on 9 Dec")) : wo(t("Not set"), t("the API's token is used")), t("Write-only: only you set it, and nobody can read it back, you included."))}
      ${login ? field(t("The API's token for {e}", { e: t(env(e).name) }), `<div class="wo">${ic("flash")}<span>${t("From a login request")} · ${mth("POST")} <span class="mono">/auth/login</span></span></div>`)
        : field(t("The API's token for {e}", { e: t(env(e).name) }), `<div class="wo">${ic("lock-closed")}<span><b>${t("Set")}</b> · ${t("by {u}, an editor of the API", { u: P.alice.n })}</span></div>`)}
    </div>`;
  }

  // Headers (3.8.3): extra headers; refused ones are refused inline; inherited ones listed.
  function headersTab({ refused = false, secret = false } = {}) {
    const r = (n, v, o = {}) => `<tr${o.mark ? ' class="hasmark"' : ""}><td style="width: 24px">${check("", true)}</td><td class="nm">${n}</td><td class="v">${cell(v, o.focus ? "focus" : "")}</td><td class="ty">${o.from ?? ""}</td></tr>${o.mark ? `<tr class="markrow"><td></td><td colspan="3">${o.mark}</td></tr>` : ""}`;
    return `<div class="tp"><table class="kvt" aria-label="${t("Headers")}"><thead><tr><th></th><th>${t("Name")}</th><th>${t("Value")}</th><th></th></tr></thead><tbody>
      <tr class="grp"><td colspan="4">${t("Inherited")}</td></tr>
      ${r("X-Client", "mightyconsole", { from: t("from the API") })}
      ${r("X-Tenant", "{{tenant}}", { from: t("from Checkout flow") })}
      <tr class="grp"><td colspan="4">${t("This request")}</td></tr>
      ${r("Accept", "application/json")}
      ${secret ? r("X-Api-Key", "sk-test-7d2••••••••••••3f9a", { focus: true, mark: fmark("bad", "key", t("This looks like a secret: it would be stored in plain text and shown to you as typed."), ` <button class="b sm">${ic("lock-closed", "sm")}${t("Move to a secret variable")}</button> <button class="b subtle sm">${t("This is not a secret")}</button>`) }) : ""}
      ${refused ? r("Host", "payments.internal", { focus: true, mark: fmark("bad", "error-circle", t("Mightyconsole sets Host itself; it cannot be set here. Not sent.")) }) : ""}
      <tr><td></td><td class="nm">${cell(t("Add a header"), "ph")}</td><td class="v">${cell(t("Value"), "ph")}</td><td></td></tr>
      </tbody></table>
      <span class="lcap">${t("Set by the server, never here: Host, Content-Length, Transfer-Encoding, Connection, Upgrade, TE, Trailer, Keep-Alive, Proxy-Connection, Proxy-Authorization.")}</span></div>`;
  }

  // The set-up list (3.17.8): what the API's editors ask each person to set for an environment.
  const setupBox = (e) => `<div class="setup"><div class="tbar"><b>${t("Set up {e}", { e: t(env(e).name) })}</b><span class="muted">${t("{n} of {m} done", { n: 1, m: 3 })}</span>${inf(t("The API's editors list what each person sets for an environment. Sending says which item blocks it."))}</div>
        <div class="si2">${ic("checkmark-circle", "done")}<span>accountId <span class="muted">· ${t("your test account")}</span></span>${input("acc_31F9", "mono")}</div>
        <div class="si2">${ic("error-circle")}<span>cardToken <span class="muted">· ${t("a secret, from the sandbox card list")}</span></span><button class="b sm">${ic("lock-closed", "sm")}${t("Set secret…")}</button></div>
        <div class="si2">${ic("error-circle")}<span>${t("Your token")} <span class="muted">· bearerAuth</span></span><button class="b sm">${ic("key", "sm")}${t("Set my own…")}</button></div></div>`;
  // Variables (3.7, 3.17.8): each name, its value for the active environment, and where it comes from.
  function varsTab({ e = "staging", setup = false, missing = false } = {}) {
    const r = (n, v, src, o = {}) => `<tr><td class="nm">${n}</td><td class="v">${cell(v, v ? "" : "ph")}</td><td>${src}</td><td class="r" style="text-align: end">${o.reset ? `<button class="b subtle sm">${ic("arrow-reset", "sm")}${t("Reset to shared")}</button>` : ""}</td></tr>`;
    const shared = `<span class="src">${ic("box")}${t("shared")}</span>`, mine = `<span class="src over">${ic("person")}${t("mine, over shared")}</span>`, mineOnly = `<span class="src">${ic("person")}${t("mine")}</span>`, secret = `<span class="src">${ic("lock-closed")}${t("my secret")}</span>`;
    return `<div class="tp">${setup ? setupBox(e) : ""}<div class="tbar"><span class="lb2">${t("Values for {e}", { e: t(env(e).name) })}</span><span class="flex"></span><button class="b subtle sm">${ic("add", "sm")}${t("Add a variable")}</button></div>
      <table class="kvt" aria-label="${t("Variables")}"><thead><tr><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("From")}</th><th></th></tr></thead><tbody>
      ${r("accountId", missing ? "" : "acc_31F9", missing ? `<span class="src" style="color: var(--by-color-status-danger-fg)">${ic("error-circle")}${t("not set")}</span>` : mine, { reset: !missing })}
      ${r("cardToken", missing ? "" : "•••", missing ? `<span class="src" style="color: var(--by-color-status-danger-fg)">${ic("error-circle")}${t("not set")}</span>` : secret)}
      ${r("currency", "EUR", shared)}
      ${r("tenant", "acme-test", shared)}
      ${r("paymentId", "pay_8Kd2mQ", mineOnly)}
      </tbody></table>
      <span class="lcap">${t("Order: my secret, mine for {e}, mine for every environment, shared. Values that are not secret are stored in plain text on the server.", { e: t(env(e).name) })}</span></div>`;
  }

  // After response (3.16): set variables and assertions, no code; results beside the response.
  function afterTab({ results = true } = {}) {
    const rr = (kind, expr, op, val, res) => `<div class="chainr">${sel(t(kind))}${input(expr, "mono")}${sel(t(op))}${val === null ? `<span class="muted">—</span>` : input(val, "mono")}${results ? res : ""}</div>`;
    const ok = `<span class="res ok" title="${t("Passed")}">${ic("checkmark-circle")}</span>`, bad = `<span class="res bad" title="${t("Failed")}">${ic("error-circle")}</span>`;
    return `<div class="tp"><div class="tbar"><span class="lb2">${t("After the response")}</span>${inf(t("jq over status, headers, cookies and body. They run on the server in the jq worker, on the response you see."))}<span class="flex"></span><button class="b subtle sm">${ic("add", "sm")}${t("Add a rule")}</button></div>
      ${rr("Set variable", "paymentId", "from", ".body.id", ok)}
      ${rr("Assert", ".status", "equals", "201", ok)}
      ${rr("Assert", ".body.status", "is one of", '"pending", "authorised"', ok)}
      ${rr("Assert", '.headers["x-request-id"]', "exists", null, ok)}
      ${rr("Assert", ".body.amount", "is a type", "number", bad)}
      <span class="lcap">${t("Inherited: 1 rule from the API (Assert .status less than 500).")}</span></div>`;
  }

  // Docs (3.16): the endpoint read like Swagger UI, plain text, linked to Try it.
  function docsTab({ marks = false } = {}) {
    return `<div class="tp"><div class="docs">
      <div><h3>${mth("POST")} <span class="mono">/payments</span></h3><span class="muted mono">createPayment · payments</span></div>
      <p>${t("Creates a payment and returns it in status pending.\nCard payments need a card token from the sandbox; see https://docs.payments.example/cards.")}</p>
      <div><h4>${t("Body")} <span class="muted mono">application/json · CreatePayment</span></h4><div class="sch">
        <span>amount<span class="rq2">*</span> <span class="ty">${marks ? "integer · minor units" : "string · decimal"}</span></span><span>currency<span class="rq2">*</span> <span class="ty">enum EUR, USD, VND</span></span><span>accountId<span class="rq2">*</span> <span class="ty">string</span></span><span>method<span class="rq2">*</span> <span class="ty">PaymentMethod ›</span></span><span>reference <span class="ty">string</span></span></div></div>
      <div><h4>${t("Responses")}</h4><div class="sch"><span>201 <span class="ty">Payment ›</span></span><span>400 <span class="ty">Problem ›</span></span><span>409 <span class="ty">Problem · ${t("duplicate idempotency key")}</span></span></div></div>
      <span class="lcap">${t("Text from the spec is shown as written: links are not active.")}</span></div></div>`;
  }

  function requestPage(o = {}) {
    const tab = o.tab ?? "Body";
    const counts = o.fresh || o.oos ? {} : { Params: o.marks ? 3 : 2, Headers: 3, "After response": 5 };
    const marked = o.marks ? { Params: 1, Body: 1 } : {};
    const tabs = `<div class="stabs" role="tablist">${RTABS.map((x) => `<span class="stab${x === tab ? " sel" : ""}" role="tab">${t(x)}${counts[x] !== undefined ? ` <span class="n">${counts[x]}</span>` : ""}${marked[x] ? `<span class="mk2">${ic("warning")}</span>` : ""}</span>`).join("")}</div>`;
    const body = o.tabHtml ?? {
      Params: () => paramsTab(o), Body: () => bodyTab(o), Auth: () => authTab(o), Headers: () => headersTab(o),
      Variables: () => varsTab(o), "After response": () => afterTab(o), Docs: () => docsTab(o),
    }[tab]();
    const banner = o.banner ?? "";
    return `<div class="rp">${banner}${rqHead(o)}${urlBar(o)}${o.under ?? ""}<div class="rsplit${o.wide ? " wide" : ""}"><section class="rq" aria-label="${t("Request")}">${tabs}${body}</section><section class="rs" aria-label="${t("Response")}">${responsePane(o.resp ?? "json", o)}</section></div></div>`;
  }
