  // ---------- The response (DOC-30 3.8.5, 3.16): shown as data, never rendered; checked against the spec ----------
  const STABS_R = ["Body", "Headers", "Cookies", "Timeline", "Checks"];
  const rtabsR = (sel, n = {}) => `<div class="stabs" role="tablist">${STABS_R.map((x) => `<span class="stab${x === sel ? " sel" : ""}" role="tab">${t(x)}${n[x] !== undefined ? ` <span class="n">${n[x]}</span>` : ""}</span>`).join("")}</div>`;
  const specChk = (s) => (s === "ok" ? `<span class="chk ok" title="${at(t("Status and body match the spec of POST /payments for 201"))}">${ic("checkmark-circle")}${t("Matches the spec")}</span>` : s === "none" ? `<span class="chk" style="color: var(--by-color-fg-muted)">${ic("info")}${t("Not in the spec: not checked")}</span>` : `<span class="chk warn">${ic("warning")}${t("{n} differences from the spec", { n: s })}</span>`);
  const rsHead = ({ code = "201 Created", tone = "ok", ms = "184 ms", size = "412 B", spec = "ok", cred = "api", e = "staging", extra = "" } = {}) =>
    `<div class="rsh"><span class="st ${tone}">${code}</span><span class="fx">${ms}</span><span class="fx">${size}</span><span class="vsep"></span>${specChk(spec)}${extra}<span class="flex"></span><span class="src" title="${at(t("Which credential and environment the server used"))}">${envDot(e)}${t(env(e).name)} · ${cred === "mine" ? t("your token") : cred === "login" ? t("token from login") : cred === "none" ? t("no credential") : t("the API's token")}</span></div>`;
  const jvBar = (q = "") => `<div class="jvbar"><div class="in" style="flex: 1">${ic("filter")}<span class="t${q ? " mono" : ""}">${q || t("jq, e.g. .items[] | .id")}</span></div><button class="b subtle sm">${ic("search", "sm")}${t("Find")}</button>${tg([t("Tree"), t("Text")], t("Text"))}<button class="b ib" aria-label="${t("Copy")}">${ic("copy")}</button><button class="b ib" aria-label="${t("Save to a file")}">${ic("arrow-download")}</button></div>`;
  const jsonLines = (lines, o = {}) => monaco(lines.map(jl), { tag: "JSON", ...o });

  function responsePane(kind, o = {}) {
    const e = o.e ?? "staging";
    const body = (inner, sel = "Body", n = { Headers: 9, Cookies: 1, Checks: "4/5" }) => `${rtabsR(sel, n)}<div class="tp">${inner}</div>`;
    switch (kind) {
      case "none":
        return `<div class="es-wrap" style="flex: 1; display: grid; place-items: center"><div class="empty-state"><span class="es-ic">${ic("send")}</span><b>${t("No response yet")}</b><span class="muted">${t("Send the request to see its response here.")} ${kbd("Ctrl+Enter")}</span></div></div>`;
      case "sending":
        return `<div class="rsh"><span class="st">${t("Sending…")}</span><span class="fx">1.2 s</span><span class="flex"></span><span class="src">${envDot(e)}${t(env(e).name)}</span></div><div style="flex: 1; display: grid; place-items: center"><div class="empty-state"><span class="skel" style="width: 180px; height: 8px; border-radius: 4px"></span><span class="muted">${t("Waiting for the first byte · times out after 30 s")}</span><button class="b sm">${ic("dismiss", "sm")}${t("Cancel")}</button></div></div>`;
      case "json":
        return rsHead({ e, cred: o.cred }) + body(`${jvBar()}${jsonLines(RESP)}`);
      case "use": {
        const lines = RESP.map(jl);
        lines[1] = lines[1].replace('"pay_8Kd2mQ"', '<span class="hlv">"pay_8Kd2mQ"</span>');
        const menu = `<div class="menu usemenu" role="menu" style="left: 210px; top: 130px; min-width: 300px">
          <div class="mh mono">.id = "pay_8Kd2mQ"</div>
          <div class="mi hi" role="menuitem">${ic("braces", "sm")}<span>${t("Use as variable")}</span><span class="d mono">paymentId</span></div>
          <div class="mi" role="menuitem">${ic("arrow-right", "sm")}<span>${t("Use in a request…")}</span></div>
          <div class="ms"></div><div class="mh">${t("Links in the spec")}</div>
          <div class="mi" role="menuitem">${mth("GET")}<span>${t("Open {e} with this id", { e: "GET /payments/{paymentId}" })}</span></div>
          <div class="mi" role="menuitem">${mth("POST")}<span>${t("Open {e} with this id", { e: "POST /payments/{paymentId}/capture" })}</span></div>
          <div class="ms"></div><div class="mi" role="menuitem">${ic("copy", "sm")}<span>${t("Copy value")}</span></div><div class="mi" role="menuitem">${ic("copy", "sm")}<span>${t("Copy path")}</span><span class="d mono">.id</span></div></div>`;
        return rsHead({ e }) + body(`${jvBar()}<div class="anchor" style="flex: 1; display: flex; min-height: 0">${monaco(lines, { tag: "JSON", cur: 1 })}${menu}</div>`);
      }
      case "mismatch": {
        const list = `<div class="cards">${[["$.email", t("null is not allowed: the spec says string · email")], ["$.role", t("\"auditor\" is not one of admin, member, viewer")]].map(([p, d]) => `<div class="card"><div class="ch">${ic("warning", "sm warnc")}<b class="mono">${p}</b></div><span class="cd">${d}</span></div>`).join("")}</div>`;
        return rsHead({ code: "200 OK", ms: "92 ms", size: "164 B", spec: 2, e }) + body(`${jsonLines(["{", '  "id": "usr_2041",', '  "name": "Bob Nguyen",', '  "email": null,', '  "role": "auditor",', '  "createdAt": "2026-10-02T08:15:00Z"', "}"], { cls: { 3: "wavy", 4: "wavy" } })}${list}<span class="lcap">${t("Checked against GET /users/{id}, status 200, application/json, spec v7. Each difference also counts in the drift report, without the value.")}</span>`);
      }
      case "headers": {
        const H = [["content-type", "application/json"], ["content-length", "412"], ["location", "/payments/pay_8Kd2mQ"], ["x-request-id", "5f0c2b1e-9a4d-4c6b-8e21-7d3a0f9b6c44"], ["set-cookie", "pay_session=•••; Path=/api; Secure; HttpOnly"], ["cache-control", "no-store"], ["date", "Wed, 09 Dec 2026 10:42:07 GMT"], ["server", "envoy"], ["x-envoy-upstream-service-time", "171"]];
        return rsHead({ e }) + body(`<table class="kvt" aria-label="${t("Headers")}"><thead><tr><th>${t("Name")}</th><th>${t("Value")}</th></tr></thead><tbody>${H.map(([n, v]) => `<tr><td class="nm">${n}</td><td class="mono" style="font-size: 12px">${v}</td></tr>`).join("")}</tbody></table>`, "Headers");
      }
      case "cookies": {
        return rsHead({ e }) + body(`<div class="tbar"><span class="lb2">${t("Set by this response")}</span></div>
          <table class="kvt"><thead><tr><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("Domain and path")}</th><th>${t("Expires")}</th></tr></thead><tbody><tr><td class="nm">pay_session</td><td class="mono">•••</td><td class="mono">payments.staging.example /api</td><td class="muted">${t("session")}</td></tr></tbody></table>
          <div class="tbar"><span class="lb2">${t("Cookie jar · staging")}</span>${inf(t("Your cookies for this API and environment, kept in memory while the API is open and sent back by domain and path. Gone at disconnect."))}<span class="flex"></span><button class="b subtle sm">${ic("delete", "sm")}${t("Clear all")}</button></div>
          <table class="kvt"><thead><tr><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("Domain and path")}</th><th></th></tr></thead><tbody>
          ${[["pay_session", "•••", "payments.staging.example /api"], ["locale", "en-GB", "payments.staging.example /"], ["ab_bucket", "b", "payments.staging.example /"]].map(([n, v, d]) => `<tr><td class="nm">${n}</td><td class="mono">${v}</td><td class="mono">${d}</td><td style="text-align: end">${acts(["edit", t("Edit")], ["delete", t("Delete")])}</td></tr>`).join("")}
          </tbody></table><span class="lcap">${t("Session cookies are credentials: their values stay hidden, like secrets.")}</span>`, "Cookies");
      }
      case "timeline": {
        const wf = [["DNS", 0, 4, "4 ms"], [t("Connect"), 4, 22, "18 ms"], ["TLS", 22, 61, "39 ms"], [t("Waiting (first byte)"), 61, 178, "117 ms"], [t("Download"), 178, 184, "6 ms"]];
        return rsHead({ e }) + body(`<div class="tbar"><span class="lb2">${t("Path")}</span><div class="hops"><span class="hop">${ic("server")}${t("This server")}</span>${ic("arrow-right")}<span class="hop">${ic("window-console")}jump-stg</span>${ic("arrow-right")}<span class="hop">${ic("globe")}payments.staging.example:443</span></div></div>
          <div class="wf">${wf.map(([n, a, b, d]) => `<span>${n}</span><span class="bar2"><span style="left: ${(a / 184) * 100}%; width: ${Math.max(1, ((b - a) / 184) * 100)}%"></span></span><span class="r">${d}</span>`).join("")}</div>
          <div class="facts2"><span>TLS <b>1.3</b> · TLS_AES_128_GCM_SHA256</span><span>${t("Certificate")} <b>*.staging.example</b> · ${t("issued by {i}", { i: "Payments Internal CA" })} · ${t("pinned CA")}</span></div>
          <div class="tl"><span class="o">POST /api/payments HTTP/1.1</span><span class="h">host: payments.staging.example</span><span class="h">authorization: Bearer •••</span><span class="h">content-type: application/json</span><span class="h">x-request-id: 5f0c2b1e-9a4d-4c6b-8e21-7d3a0f9b6c44 <span class="c">← {{$uuid}}</span></span><span class="h">user-agent: Mightyconsole/0.1.0</span><span class="c">${t("body 118 B · cardToken from your secret variables (•••)")}</span><span>&nbsp;</span><span class="in2">HTTP/1.1 201 Created</span><span class="h">content-type: application/json</span><span class="h">set-cookie: pay_session=•••</span></div>`, "Timeline");
      }
      case "checks": {
        const r = (ok, txt) => `<div class="tbar"><span class="res ${ok ? "ok" : "bad"}">${ic(ok ? "checkmark-circle" : "error-circle")}</span><span class="mono" style="font-size: 12px">${txt}</span></div>`;
        return rsHead({ e }) + body(`<div class="tbar"><span class="lb2">${t("Assertions")}</span><span class="muted">${t("{n} of {m} passed", { n: 4, m: 5 })}</span></div>
          ${r(true, ".status equals 201")}${r(true, '.body.status is one of "pending", "authorised"')}${r(true, '.headers["x-request-id"] exists')}${r(false, `.body.amount is a type number · ${t("got string")}`)}${r(true, `.status less than 500 · <span class="muted">${t("from the API")}</span>`)}
          <div class="tbar"><span class="lb2">${t("Variables set")}</span></div><div class="tbar"><span class="mono" style="font-size: 12px">paymentId = "pay_8Kd2mQ"</span><span class="src">${ic("person")}${t("mine · staging")}</span></div>
          <div class="tbar"><span class="lb2">${t("The spec")}</span></div>${specChk("ok")}`, "Checks");
      }
      case "redirect": {
        return rsHead({ code: "302 Found", tone: "info", ms: "41 ms", size: "0 B", spec: "ok", e }) + body(`${al("info", "arrow-right", t("Not followed"), t("Redirects are shown, not followed. Follow sends a new GET, checked like any send, and only to this environment's base URL and below."), `<button class="b sm">${ic("arrow-right", "sm")}${t("Follow")}</button>`)}
          <dl class="kv"><dt>Location</dt><dd class="mono">/api/payments/pay_8Kd2mQ/receipt</dd><dt>${t("Resolves to")}</dt><dd class="mono">https://payments.staging.example/api/payments/pay_8Kd2mQ/receipt</dd></dl>
          <div class="card"><div class="ch">${ic("warning", "sm warnc")}<b>${t("Another origin is never followed")}</b></div><span class="cd">${t("A Location such as https://sso.example.org/login is shown with Copy, without Follow.")}</span></div>`);
      }
      case "cut": {
        return rsHead({ code: "200 OK", ms: "6.8 s", size: "32 MiB", spec: "ok", e, extra: `${bdg("warn", t("Cut at 32 MiB"))}${bdg("warn", t("Unencrypted"))}` }) + body(`${al("warn", "warning", t("The body was cut at 32 MiB"), t("The server stopped reading at the limit. What arrived is shown; Save keeps the same part. The full body was 118 MiB."))}${jvBar()}${jsonLines(["{", '  "items": [', '    { "id": "inv_000001", "total": "12.40" },', '    { "id": "inv_000002", "total": "7.10" },', "    …"])}`);
      }
      case "hex": {
        const hx = ["00000000  25 50 44 46 2d 31 2e 37  0a 25 e2 e3 cf d3 0a 31  |%PDF-1.7.%.....1|", "00000010  20 30 20 6f 62 6a 0a 3c  3c 2f 54 79 70 65 2f 43  | 0 obj.<</Type/C|", "00000020  61 74 61 6c 6f 67 2f 50  61 67 65 73 20 32 20 30  |atalog/Pages 2 0|", "00000030  20 52 3e 3e 0a 65 6e 64  6f 62 6a 0a 32 20 30 20  | R>>.endobj.2 0 |"];
        return rsHead({ code: "200 OK", ms: "212 ms", size: "1.8 MB", spec: "ok", e }) + body(`<div class="tbar"><span class="muted">application/pdf · ${t("shown as hex: Mightyconsole does not render responses")}</span><span class="flex"></span><button class="b sm">${ic("arrow-download", "sm")}${t("Save to a file")}</button></div>${monaco(hx.map(at))}`);
      }
      default:
        return errorPane(kind, o);
    }
  }

  // Errors of a send: each says what failed and where, keeps the request, and offers the next step.
  function errorPane(kind, o = {}) {
    const e = o.e ?? "staging";
    const head = `<div class="rsh"><span class="st bad">${t("Not sent")}</span><span class="flex"></span><span class="src">${envDot(e)}${t(env(e).name)}</span></div>`;
    const wrap = (alert, extra = "") => `${head}<div class="tp">${alert}${extra}</div>`;
    switch (kind) {
      case "unknownvar":
        return wrap(al("bad", "error-circle", t("Unknown variables"), t("{v} have no value for {e}. Nothing was sent: a variable is never sent empty.", { v: '<span class="mono">accountId, cardToken</span>', e: t(env(e).name) }), `<button class="b sm">${t("Open Variables")}</button>`));
      case "unreachable":
        return wrap(al("bad", "plug-disconnected", t("payments.staging.example did not answer"), t("Connecting to 10.20.4.17:443 from jump-stg timed out after 10 s.")), `<div class="hops"><span class="hop">${ic("server")}${t("This server")}</span>${ic("arrow-right")}<span class="hop">${ic("window-console")}jump-stg</span>${ic("arrow-right")}<span class="hop bad">${ic("globe")}payments.staging.example:443</span></div>`);
      case "hop":
        return wrap(al("bad", "plug-disconnected", t("The path failed at jump-stg"), t("SSH to jump-stg.corp.example:22: authentication refused. The request did not leave this server.")), `<div class="hops"><span class="hop">${ic("server")}${t("This server")}</span>${ic("arrow-right")}<span class="hop bad">${ic("window-console")}jump-stg</span>${ic("arrow-right")}<span class="hop">${ic("globe")}payments.staging.example:443</span></div>`);
      case "policy":
        return wrap(al("bad", "shield", t("Refused by the outbound policy"), t("10.20.4.17 is in the deny rule internal-payments-db set by the operator. Nothing was sent.")), `<span class="lcap">${t("Link-local and cloud metadata addresses are always refused; the operator's allow and deny rules apply to every address connected to.")}</span>`);
      case "tls":
        return wrap(al("bad", "lock-closed", t("The certificate is not trusted"), t("payments.staging.example presented a certificate issued by Payments Internal CA, which is not in the system's roots. Mightyconsole always verifies TLS."), `<button class="b sm">${t("Edit the API's TLS…")}</button>`), `<span class="lcap">${t("Pin the issuing CA in the API's TLS options. There is no way to skip verification.")}</span>`);
      case "loopback":
        return wrap(al("bad", "shield", t("This server's own machine"), t("The base URL reaches 127.0.0.1. Only an API marked On this server's machine may, and saving that mark needs profiles.hostAccess.")));
      case "limit":
        return wrap(al("warn", "timer", t("Too many sends"), t("120 sends a minute per person, all APIs. Try again in 14 s."), `<button class="b sm">${t("Retry")}</button>`));
      default:
        return wrap("");
    }
  }
