  // ---------- Adding an API (DOC-30 3.2, 3.14): the profile sheet of the app with the API's fields ----------
  const sheet = (title, sub, body, foot) =>
    `<div class="scrim"></div><aside class="drw" role="dialog" aria-label="${at(title)}"><div class="sheet-h"><div class="tt" style="flex: 1"><h2 class="dt" style="margin: 0; font-size: var(--by-text-subtitle-1-size)">${mk("api", "sm")} ${title}</h2><p class="dd" style="margin: var(--by-space-stack-xs) 0 0; color: var(--by-color-fg-muted)">${sub}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${body}</div><div class="sheet-f">${foot}</div></aside>`;
  const sheetFoot = (save = true) => `<button class="b">${ic("plug-connected")}${t("Test")}</button><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary${save ? "" : " dis"}">${t("Save")}</button>`;
  const found = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  const linkField = (v, hint) => field(`${t("Swagger UI or spec link")} ${inf(t("The page where your team reads the API, or the OpenAPI file itself. The server finds the spec behind the page by reading its text; no script of the page runs."))}`, input(v, "mono"), hint);
  const credField = (v = "None") => field(t("The link's credential"), `<span class="segb" style="height: var(--by-size-control-md)">${["None", "Basic", "One header"].map((x) => `<span class="${x === v ? "sel" : ""}">${t(x)}</span>`).join("")}</span>`, t("Sent only to the link's own origin."));
  const envTable = ({ edit = false, proposed = false } = {}) => `<table class="kvt" aria-label="${t("Environments")}"><thead><tr><th>${t("Name")}</th><th>${t("Base URL")}</th><th>${t("Colour")}</th><th>${t("Protected")}</th><th></th></tr></thead><tbody>
      ${ENVS.map((e) => `<tr><td>${proposed ? check("", true) : ""} ${t(e.name)}</td><td class="v">${cell(e.base)}</td><td>${envDot(e.id)}</td><td>${swt("", !!e.prot)}</td><td style="text-align: end">${edit ? acts(["edit", t("Edit")], ["delete", t("Remove")]) : ""}</td></tr>`).join("")}</tbody></table>`;

  function addSheet(step = "found") {
    const name = field(t("Name"), input(API));
    const owner = field(t("Owner"), sel(`${WS} · ${t("workspace")}`));
    if (step === "nothing") {
      const tried = [["https://billing.corp.example/docs", t("HTML, no spec named in the page or its scripts")], ["…/docs/openapi.json", "404"], ["…/swagger.json", "404"], ["/v3/api-docs", "404"], ["/openapi.json", "404"], ["/swagger/v1/swagger.json", "404"], ["/api-docs", t("HTML, not a spec")], ["/v2/api-docs", "404"]];
      return sheet(t("Add API"), t("An API: a spec link, its environments and their credentials."), `<div class="fgrid">${field(t("Name"), input("billing"))}${owner}</div>${linkField("https://billing.corp.example/docs")}${credField()}
        ${al("bad", "error-circle", t("No spec found behind this page"), t("Tried 8 addresses in 2.1 s. Paste the link of the spec itself (JSON or YAML), or add the API without a spec."))}
        <table class="kvt"><tbody>${tried.map(([u, r]) => `<tr><td class="nm">${u}</td><td class="muted">${r}</td></tr>`).join("")}</tbody></table>
        ${field(t("Spec link"), input("", "focus", "https://billing.corp.example/…/openapi.yaml"))}<button class="b subtle sm" style="align-self: flex-start">${t("Add it without a spec (plain HTTP)")}</button>`, sheetFoot(false));
    }
    if (step === "defs") {
      const d = [["payments-public", "/v3/api-docs/payments-public", true], ["payments-admin", "/v3/api-docs/payments-admin"], ["actuator", "/v3/api-docs/actuator"]];
      return sheet(t("Add API"), t("An API: a spec link, its environments and their credentials."), `<div class="fgrid">${name}${owner}</div>${linkField(LINK)}${credField()}
        ${al("info", "info", t("This page lists 3 definitions"), t("Pick one. A sync follows the same definition by its name."))}
        <div class="opts">${d.map(([n, u, s]) => opt("def", n, `<span class="mono">${u}</span>`, { sel: !!s })).join("")}</div>`, sheetFoot(false));
    }
    if (step === "plain") {
      return sheet(t("Add API"), t("An API: a spec link, its environments and their credentials."), `<div class="fgrid">${field(t("Name"), input("legacy-billing"))}${field(t("Owner"), sel(t("Personal")))}</div>${linkField("", t("Empty: a plain HTTP API. Every request is one you type."))}
        ${field(t("Environments"), `<table class="kvt"><thead><tr><th>${t("Name")}</th><th>${t("Base URL")}</th><th>${t("Colour")}</th><th>${t("Protected")}</th></tr></thead><tbody><tr><td>${t("default")}</td><td class="v">${cell("http://billing.corp.example:8080", "focus")}</td><td><span class="edot ok"></span></td><td>${swt("", false)}</td></tr></tbody></table>`)}
        ${al("warn", "warning", t("Unencrypted"), t("http:// sends requests, and any credential, in clear text. Every request to this API is marked Unencrypted."))}`, sheetFoot());
    }
    if (step === "envs") {
      return sheet(t("Add API"), t("An API: a spec link, its environments and their credentials."), `
        ${field(`${t("Environments")} ${inf(t("Proposed from the spec's servers when the API was added; owned by the API's editors after that. A sync never changes them."))}`, envTable({ proposed: true }) + `<button class="b subtle sm" style="align-self: flex-start">${ic("add", "sm")}${t("Add an environment")}</button>`)}
        ${field(t("Each person sets, per environment"), `<div class="tagset">${["accountId", "cardToken · " + t("secret"), t("Your token")].map((x) => `<span class="tag">${x}</span>`).join("")}<button class="b subtle sm">${ic("add", "sm")}${t("Add")}</button></div>`, t("Newcomers get these as a set-up list."))}
        ${field(t("The API's credentials"), `<table class="kvt"><thead><tr><th>${t("Scheme")}</th><th>dev</th><th>staging</th><th>${t("production")}</th></tr></thead><tbody><tr><td class="nm">bearerAuth</td><td><button class="b sm">${t("Set…")}</button></td><td><button class="b sm">${t("Set…")}</button></td><td>${bdg("neu", t("none: each person's own"))}</td></tr></tbody></table>`, t("Write-only. People who use the API never see them; they may set their own."))}
        <div class="fgrid">${field(t("Reached from"), sel("jump-stg"))}${field(`TLS ${inf(t("Always verified. Pin a CA for internal certificates; there is no way to skip verification."))}`, sel(t("Pinned CA · Payments Internal CA")))}</div>
        ${srow("server", t("On this server's machine"), t("Allows a base URL on 127.0.0.1 or ::1."), swt("", false, true), { hint: t("Saving it needs profiles.hostAccess. Your roles do not include it.") })}`, sheetFoot());
    }
    // found
    return sheet(t("Add API"), t("An API: a spec link, its environments and their credentials."), `<div class="fgrid">${name}${owner}</div>${linkField(LINK)}${credField()}
      ${al("ok", "checkmark-circle", t("Found the spec behind the page"), t("Through springdoc's swagger-config, 3 fetches, 640 ms."))}
      ${found([[t("Spec"), `<span class="mono">${SPEC_URL}</span>`], [t("Title"), "Payments API · 2.4.0 · OpenAPI 3.0.3"], [t("Endpoints"), t("{n} in {m} tags", { n: 21, m: 5 })], [t("Servers in the spec"), t("3, proposed below as environments")]])}
      ${field(t("Environments"), envTable({ proposed: true }))}
      <span class="lcap">${t("Next: the credentials, Reached from and TLS (scroll).")}</span>`, sheetFoot());
  }

  // Editing an environment's base URL removes the secrets bound to it (3.9.2): the form says so before saving.
  function editEnvDlg() {
    return `<div class="scrim"></div><div class="dlg wide sx" role="alertdialog" aria-label="${t("Change the base URL of staging?")}">
      <div class="dhd"><h2 class="dt">${t("Change the base URL of staging?")}</h2></div>
      <div class="dbd"><dl class="dl"><dt>${t("From")}</dt><dd class="mono">https://payments.staging.example/api</dd><dt>${t("To")}</dt><dd class="mono">https://payments-v2.staging.example/api</dd></dl>
        <div class="stack"><b>${t("Removed when you save")}</b><span>${t("The API's token for staging, and the own secrets for staging of {n} people (their tokens and secret variables). They set them again for the new address.", { n: 4 })}</span></div>
        <p class="note">${ic("info")}${t("A secret is bound to where it is sent, so nobody's token follows a changed address.")}</p></div>
      <div class="df"><button class="b">${t("Cancel")}</button><button class="b primary">${t("Change and remove 5 secrets")}</button></div></div>`;
  }

  // ---------- The API's own page (3.4, 3.14): source, version, environments, and the ways in ----------
  function overviewPage({ banner = "", user = "carol", failed = false, servers = false, setup = "" } = {}) {
    const actions = `<button class="b subtle">${ic("arrow-clockwise")}${t("Sync now")}</button><button class="b subtle">${ic("link")}${t("Copy link")}</button><button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button>`;
    const fail = failed ? al("warn", "warning", t("The last sync failed · {a} ago", { a: "3 min" }), t("payments.staging.example answered 503. The copy from 09:12 (v7) is kept and used."), `<button class="b subtle sm">${t("Retry")}</button>`) : "";
    const srv = servers ? al("info", "server", t("The spec lists new servers"), t("{u} is not one of this API's environments. Servers in the spec are never used by themselves.", { u: '<span class="mono">https://payments.eu.example/api</span>' }), user === "alice" ? `<button class="b sm">${ic("add", "sm")}${t("Add as an environment…")}</button>` : `<span class="muted">${t("An editor of the API can add it.")}</span>`) : "";
    const links = [["history", t("Change log"), t("7 versions kept")], ["flash", t("Drift report"), t("4 differences on 3 endpoints")], ["people-queue", t("Samples"), t("12 on 7 endpoints")], ["history", t("History"), t("your last 200 sends")], ["delete", t("Clean up"), t("5 of your requests")], ["arrow-import", t("Import and export"), "Postman, Insomnia, Bruno, cURL, HAR"]];
    return `<div class="pg">${banner}<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${mk("api", "sm")} ${API} ${bdg("neu", "Payments API 2.4.0")}</h2><p class="pg-sub">${t("Workspace {w} · edited by {u}", { w: `<b>${WS}</b>`, u: P.alice.n })}</p></div><div class="pg-actions">${actions}</div></div>
      <div class="pg-region top" style="gap: var(--by-space-stack-lg); overflow: hidden">${fail}${srv}${setup ? setupBox(setup) : ""}
        <div class="two2"><div class="field"><label>${t("Spec")}</label>${found([[t("Link"), `<span class="mono">${LINK}</span>`], [t("Spec found"), `<span class="mono">${SPEC_URL}</span>`], [t("Stored copy"), failed ? t("v7 · taken 09:12 · last try failed") : t("v7 · checked {a} ago, unchanged", { a: "4 min" })], [t("Background check"), t("every 15 minutes while someone uses it")]])}</div>
        <div class="field"><label>${t("Environments")}</label><table class="kvt"><tbody>${ENVS.map((e) => `<tr><td>${envChip(e.id)}</td><td class="mono" style="font-size: 12px">${e.base}</td><td class="muted">${e.prot ? t("protected") : ""}</td></tr>`).join("")}</tbody></table></div></div>
        <div class="cards" style="display: grid; grid-template-columns: repeat(3, 1fr)">${links.map(([i, h, d]) => `<div class="card"><div class="ch">${ic(i, "sm")}<b>${h}</b></div><span class="cd">${d}</span></div>`).join("")}</div>
      </div></div>`;
  }

  // The Docs view (3.16): the whole spec, read like Swagger UI, plain text, each endpoint with Try it.
  function docsPage() {
    const ep2 = (m, p, s, d, extra = "") => `<div class="card"><div class="ch">${mth(m)}<b class="mono">${p}</b><span class="muted">${s}</span><span class="flex"></span><button class="b sm">${ic("send", "sm")}${t("Try it")}</button></div>${d ? `<span class="cd" style="white-space: pre-line">${d}</span>` : ""}${extra}</div>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Docs")} · Payments API 2.4.0</h2><p class="pg-sub">${t("Spec v7 · OpenAPI 3.0.3 · {n} endpoints", { n: 21 })}</p></div><div class="pg-actions"><div class="in" style="width: 240px">${ic("search")}<span class="t">${t("Search the docs")}</span></div></div></div>
      <div class="split" style="margin-top: var(--by-space-stack-md); border-top: 1px solid var(--by-color-border-subtle)"><div class="main"><div class="tp"><div class="docs">
        <p class="muted">${t("Payments for the checkout. All amounts are in the account's currency.\nSandbox cards: see the wiki page Payments/Sandbox.")}</p>
        <h3>payments</h3>
        ${ep2("GET", "/payments", t("List payments"), "")}
        ${ep2("POST", "/payments", t("Create a payment"), t("Creates a payment and returns it in status pending.\nCard payments need a card token from the sandbox; see https://docs.payments.example/cards."), `<div class="sch"><span>amount<span class="rq2">*</span> <span class="ty">string · decimal · ${t("example")} "10.00"</span></span><span>currency<span class="rq2">*</span> <span class="ty">enum EUR, USD, VND</span></span><span>accountId<span class="rq2">*</span> <span class="ty">string</span></span><span>method<span class="rq2">*</span> <span class="ty">PaymentMethod › type, token</span></span><span>reference <span class="ty">string</span></span><span class="ty">201 Payment · 400 Problem · 409 Problem</span></div>`)}
        ${ep2("GET", "/payments/{paymentId}", t("Get a payment"), "")}
        ${ep2("POST", "/payments/{paymentId}/cancel", t("Cancel a payment"), t("Deprecated: use POST /refunds."))}
      </div></div></div>
      <div class="side" style="width: 300px"><b>${t("Schemas")}</b>${["CreatePayment", "Payment", "PaymentMethod", "Problem", "Refund", "User"].map((x) => `<span class="lnk mono">${x}</span>`).join("")}<span class="lcap">${t("Text from the spec is shown as written: links are not active, nothing is rendered.")}</span></div></div></div>`;
  }

  // One search over endpoints, my requests, samples and folders (3.17.4).
  function searchTree() {
    const h = (x) => `<div class="mh" style="padding: 8px 8px 2px">${x}</div>`;
    return [h(t("Endpoints")), ep(0, "POST", "/refunds", { sel: true, meta: '<span class="muted">refunds</span>' }), ep(0, "GET", "/refunds/{refundId}"), ep(0, "POST", "/payments/{paymentId}/cancel", { tag: `<span class="dep">${t("deprecated")}</span>`, dim: true }),
      h(t("My requests")), req(0, "Refund half", { meta: '<span class="mono muted">POST /refunds</span>' }), req(0, "Refund, wrong amount", { meta: '<span class="mono muted">POST /refunds</span>' }),
      h(t("Samples")), prow(0, "Full refund", { icon: "people-queue", meta: `<span class="muted">${P.alice.n}</span>` }),
      h(t("Folders")), prow(0, t("Checkout flow") + " › Refund", { icon: "folder" })].join("");
  }
