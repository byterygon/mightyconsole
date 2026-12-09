  // ---------- What changed after a sync (DOC-30 3.4, 3.5, 3.17.6) ----------
  // The banner each person sees until they open the change list; with the impact on their own requests.
  const syncBanner = () => `<div style="padding: var(--by-space-inset-sm) var(--by-space-inset-lg) 0">${al("info", "arrow-clockwise", t("Spec updated: 3 endpoints added, 1 removed, 2 changed"), `${t("v8, {a} ago.", { a: "12 min" })} <b>${t("2 of your requests now miss a required field")}</b>; ${t("1 is not in the spec any more.")}`, `<button class="b sm">${t("See what changed")}</button><button class="b subtle sm">${t("Dismiss")}</button>`)}</div>`;
  const CHANGES = [
    ["brk", "delete", "DELETE", "/accounts/{accountId}", "Endpoint removed", ""],
    ["brk", "warning", "POST", "/payments", "Required header Idempotency-Key added", "touches 2 of your requests, 3 samples"],
    ["brk", "warning", "POST", "/payments", "Body: amount was string · decimal, now integer · minor units", "touches 2 of your requests"],
    ["brk", "warning", "POST", "/payments", "Body: required property customerEmail added", "touches 2 of your requests"],
    ["brk", "warning", "GET", "/payments", "Query limit was string, now integer", ""],
    ["doc", "arrow-right", "GET", "/users/{id}", "Moved: was GET /v1/users/{userId} (same operationId getUser)", "touches 1 of your requests"],
    ["doc", "subtract", "POST", "/payments", "Query dryRun removed", ""],
    ["add", "add-circle", "GET", "/payments/{paymentId}/events", "Endpoint added", ""],
    ["add", "add-circle", "GET", "/payouts", "Endpoint added", ""],
    ["add", "add-circle", "POST", "/payouts", "Endpoint added", ""],
  ];
  function changesPage({ compare = false } = {}) {
    const vers = [["v8", t("today 10:30"), "system:api-sync", 5, true], ["v7", t("2 Dec 14:05"), P.alice.n, 0], ["v6", t("28 Nov 09:40"), P.carol.n, 1], ["v5", t("21 Nov 16:12"), "system:api-sync", 0]];
    const vlist = `<div class="side" style="width: 260px; border-inline-start: 0; border-inline-end: 1px solid var(--by-color-border-subtle); order: -1"><b>${t("Versions")}</b>${vers.map(([v, w, by, b, s]) => `<div class="card${s ? " sel" : ""}"><div class="ch"><b>${v}</b><span class="muted">${w}</span>${b ? bdg("bad sm", t("{n} breaking", { n: b })) : ""}</div><span class="cd">${t("by {u}", { u: by })}</span></div>`).join("")}<span class="lcap">${t("The last 20 versions are kept.")}</span></div>`;
    const sev = { brk: t("Breaking"), doc: t("Other changes"), add: t("Added") };
    const groups = ["brk", "doc", "add"].map((g) => `<div class="tbar"><span class="lb2">${sev[g]}</span><span class="muted">${CHANGES.filter((c) => c[0] === g).length}</span></div>${CHANGES.filter((c) => c[0] === g).map(([k, i, m, p, d, imp]) => `<div class="chg2 ${k}">${ic(i)}<span>${mth(m)} <span class="mono">${p}</span></span>${imp ? `<span class="bdg warn sm">${t(imp)}</span>` : "<span></span>"}<span class="d">${t(d)}</span></div>`).join("")}`).join("");
    const cmp = () => {
      const l = ["CreatePayment", "  amount*      string · decimal", "  currency*    enum EUR, USD, VND", "  accountId*   string", "  method*      PaymentMethod", "  reference    string", "", "Query", "  dryRun       boolean", "Header", "  X-Request-Id string · uuid"];
      const r = ["CreatePayment", "  amount*      integer · minor units", "  currency*    enum EUR, USD, VND", "  accountId*   string", "  method*      PaymentMethod", "  reference    string", "  customerEmail*  string · email", "Query", "", "Header", "  X-Request-Id string · uuid", "  Idempotency-Key*  string"];
      return `<div class="tbar">${mth("POST")}<b class="mono">/payments</b><span class="flex"></span>${sel("v7")}<span class="muted">→</span>${sel("v8")}</div><div class="ed two" style="display: flex; flex: 1; min-height: 0">${monaco(l.map(at), { cls: { 1: "del", 8: "del" } })}${monaco(r.map(at), { cls: { 1: "add", 6: "add", 11: "add" } })}</div>`;
    };
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Change log")} · ${API}</h2><p class="pg-sub">${t("v8 compared with v7 · found by the background check at 10:30")}</p></div><div class="pg-actions"><button class="b subtle">${ic("copy")}${t("Copy as Markdown")}</button></div></div>
      <div class="split" style="margin-top: var(--by-space-stack-md); border-top: 1px solid var(--by-color-border-subtle)">${vlist}<div class="main"><div class="tp">${compare ? cmp() : `<div class="impact"><b>${t("Your requests")}</b><span>${t("2 of your requests now miss a required field")}: <span class="lnk">Card payment, 10 EUR</span>, <span class="lnk">Bank transfer, 250 EUR</span></span><span>${t("1 is not in the spec any more")}: <span class="lnk">Close test account</span> · ${t("1 moved")}: <span class="lnk">Bob's user</span></span></div>${groups}`}</div></div></div></div>`;
  }

  // The notification of a breaking version (3.17.6): a badge on the API and a toast; not by email.
  const specToast = () => `<div class="toast" role="status" style="bottom: 40px; max-width: 460px">${ic("warning")}<div class="stack" style="gap: 2px"><b>${t("{a}: spec v8 has 5 breaking changes", { a: API })}</b><span class="muted">${t("2 of your requests now miss a required field")}</span></div><button class="b sm">${t("See what changed")}</button><button class="b ib" aria-label="${t("Dismiss")}">${ic("dismiss")}</button></div>`;

  // A request whose endpoint is gone (3.5 step 3), or moved (step 2) with a renamed path param.
  function notInSpecPage({ menu = false } = {}) {
    const attach = menu ? `<div class="menu" role="menu" style="left: 0; top: calc(100% + 2px); min-width: 320px"><div class="mh">${t("Attach to an endpoint of the spec")}</div><div class="mi hi">${mth("PATCH")}<span class="mono">/accounts/{accountId}</span><span class="d">${t("values move by field name")}</span></div><div class="mi">${mth("POST")}<span class="mono">/accounts/{accountId}/close</span><span class="d">${t("new in v8")}</span></div><div class="mi">${mth("GET")}<span class="mono">/accounts/{accountId}</span></div></div>` : "";
    const banner = `<div style="padding: var(--by-space-inset-sm) var(--by-space-inset-lg) 0">${al("warn", "warning", t("Not in the spec any more"), t("DELETE /accounts/{accountId} was removed in v8. Your request is kept as you typed it and can still be sent, outside the spec."), `<span class="anchor"><button class="b sm">${ic("link", "sm")}${t("Attach to another endpoint…")}</button>${attach}</span><button class="b subtle sm">${ic("delete", "sm")}${t("Delete")}</button>`)}</div>`;
    return requestPage({ name: "Close test account", m: "DELETE", path: "/accounts/{accountId}", tag: t("Not in the spec"), tab: "Params", banner, resp: "none", vals: { accountId: "acc_TEST9" }, oos: true });
  }
  function movedPage() {
    const banner = `<div style="padding: var(--by-space-inset-sm) var(--by-space-inset-lg) 0">${al("info", "arrow-right", t("Moved: was GET /v1/users/{userId}"), t("Found again by its operationId, getUser. The path param was renamed: copy the old value across in one click."))}</div>`;
    return requestPage({ name: "Bob's user", m: "GET", path: "/users/{id}", tag: "users", tab: "Params", banner, resp: "mismatch", moved: true, vals: { id: "" } });
  }

  // ---------- Samples (3.6) and deep links (3.17.5) ----------
  const SAMPLES = [["Card payment, 3-D Secure", P.alice.n, t("2 Dec"), t("A card that asks for 3-D Secure; the response has a redirect link."), true], ["Wallet payment", P.carol.n, t("4 Dec"), t("Pays from the account's wallet; no card token.")], ["Payment in VND", "Dan Okafor", t("7 Dec"), t("VND has no minor unit: amount 250000.")]];
  function samplesPage({ user = "carol", copied = false, empty = false } = {}) {
    if (empty) return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Samples")} · ${mth("POST")} <span class="mono">/refunds</span></h2><p class="pg-sub">${t("Requests people published for everyone who sees {a}", { a: API })}</p></div></div><div class="pg-region" style="display: grid; place-items: center"><div class="empty-state"><span class="es-ic">${ic("people-queue")}</span><b>${t("No samples yet")}</b><span class="muted">${t("Publish one of your requests from Share › Publish as sample. Secrets never go into a sample.")}</span></div></div></div>`;
    const card = ([n, by, w, d, s], i) => {
      const own = by === P[user].n || user === "alice";
      const del = own ? `<button class="b subtle sm">${ic("delete", "sm")}${t("Delete")}</button>` : "";
      return `<div class="card${s ? " sel" : ""}"><div class="ch"><b>${n}</b>${i === 0 && copied ? bdg("ok sm", t("copied")) : ""}<span class="flex"></span><span class="muted">${by} · ${w}</span></div><span class="cd">${d}</span><div class="ca"><button class="b sm">${ic("copy", "sm")}${t("Copy to my requests")}</button><button class="b subtle sm">${ic("link", "sm")}${t("Copy link")}</button>${del}</div></div>`;
    };
    const preview = `<div class="side" style="width: 520px"><div class="tbar"><b>Card payment, 3-D Secure</b><span class="flex"></span><span class="muted">${t("read-only")}</span></div>${monaco(["{", '  "amount": "49.90",', '  "currency": "EUR",', '  "accountId": "{{accountId}}",', '  "method": { "type": "card", "token": "{{cardToken3ds}}" },', '  "reference": "{{$uuid}}"', "}"].map(jl), { tag: "JSON" })}<span class="lcap">${t("Matched to the current spec like your requests: 2 marks after v8.")}</span></div>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Samples")} · ${mth("POST")} <span class="mono">/payments</span></h2><p class="pg-sub">${t("Requests people published for everyone who sees {a}", { a: API })}</p></div></div>
      <div class="split" style="margin-top: var(--by-space-stack-md); border-top: 1px solid var(--by-color-border-subtle)"><div class="main"><div class="tp"><div class="cards">${SAMPLES.map(card).join("")}</div></div></div>${preview}</div>${copied ? `<div class="toast" role="status">${ic("checkmark-circle")}<span>${t("Copied to your requests as {n}", { n: "<b>Card payment, 3-D Secure (copy)</b>" })}</span><button class="b sm">${t("Open")}</button></div>` : ""}</div>`;
  }
  function publishDlg({ refused = false } = {}) {
    return `<div class="scrim"></div><div class="dlg wide sx" role="dialog" aria-label="${t("Publish as sample")}">
      <div class="dhd"><h2 class="dt">${t("Publish as sample")}</h2><p class="dd">${t("A copy of this request, for everyone who sees {a}. Later edits to your request do not change it.", { a: API })}</p></div>
      <div class="dbd">${field(t("Name"), input("Card payment, 10 EUR"))}${field(t("Description"), `<div class="in val" style="height: 64px; align-items: flex-start; padding-top: 6px"><span class="t">${t("The smallest card payment that the sandbox accepts.")}</span></div>`, t("At most 500 characters."))}
        ${refused ? al("bad", "key", t("1 value looks like a secret"), t("Headers › X-Api-Key holds a value starting with sk-. Move it to a secret variable, or say it is not a secret, before publishing."), `<button class="b sm">${ic("lock-closed", "sm")}${t("Move to a secret variable")}</button><button class="b subtle sm">${t("This is not a secret")}</button>`) : ""}
        <div class="stack"><b>${t("What goes in")}</b><span>${t("Params, headers, body and rules as they are now. Secret variables travel as their names, such as {v}.", { v: varTok("cardToken") })}</span></div>
        <div class="stack"><b>${t("Left out")}</b><span>${t("Your credentials, and the header {h}: headers like Authorization, Cookie and X-API-Key never go into a sample.", { h: '<span class="mono">Authorization</span>' })}</span></div></div>
      <div class="df"><span class="note l">${ic("history")}${t("Recorded as {u}", { u: P.carol.n })}</span><button class="b">${t("Cancel")}</button><button class="b primary${refused ? " dis" : ""}"${refused ? " disabled" : ""}>${ic("people-queue")}${t("Publish")}</button></div></div>`;
  }
  const shareMenu = (user = "carol") => `<div class="menu" role="menu" style="right: 150px; top: 100px; min-width: 300px">
      ${user === "bob" ? `<div class="mi" role="menuitem" aria-disabled="true" style="color: var(--by-color-fg-disabled)" title="${at(need("api.write", "viewer"))}">${ic("people-queue", "sm")}<span>${t("Publish as sample…")}</span><span class="d">api.write</span></div>` : `<div class="mi" role="menuitem">${ic("people-queue", "sm")}<span>${t("Publish as sample…")}</span></div>`}
      <div class="ms"></div>
      <div class="mi hi" role="menuitem">${ic("link", "sm")}<span>${t("Copy link to this request")}</span><span class="d">${t("read-only for others")}</span></div>
      <div class="mi" role="menuitem">${ic("link", "sm")}<span>${t("Copy link to the endpoint")}</span></div>
      <div class="ms"></div>
      <div class="mi" role="menuitem">${ic("arrow-export", "sm")}<span>${t("Export…")}</span></div></div>`;
  // A deep link to someone else's request opens it read-only, with Copy to my requests (OQ 37).
  function linkedPage() {
    const banner = `<div style="padding: var(--by-space-inset-sm) var(--by-space-inset-lg) 0">${al("info", "link", t("{u}'s request, opened from a link", { u: P.carol.n }), t("Read-only. It holds no secret: secret variables show as their names, and the sender's credentials are not part of it."))}</div>`;
    return requestPage({ name: "Card payment, 10 EUR", readOnly: true, owner: P.carol.n, banner, tab: "Body", ro: true, resp: "none", user: "bob" });
  }

  // ---------- Order without effort (3.17.4): clean-up, and Save as that finds a twin ----------
  function cleanupPage() {
    const r = (on, n, k, why, used) => `<tr><td style="width: 40px">${check("", on)}</td><td>${n}</td><td class="mono" style="font-size: 12px">${k}</td><td>${why}</td><td class="muted">${used}</td></tr>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Clean up")} · ${API}</h2><p class="pg-sub">${t("Your requests that are not in the spec any more, or not opened for 90 days")}</p></div><div class="pg-actions"><button class="b">${ic("delete")}${t("Delete 3")}</button></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="mg"><thead><tr><th></th><th>${t("Name")}</th><th>${t("Endpoint")}</th><th>${t("Why")}</th><th>${t("Last opened")}</th></tr></thead><tbody>
      ${r(true, "Close test account", "DELETE /accounts/{}", bdg("warn", t("not in the spec any more")), t("{a} ago", { a: "3 days" }))}
      ${r(true, "Old charge", "POST /v1/charges", bdg("warn", t("not in the spec any more")), t("{a} ago", { a: "4 months" }))}
      ${r(true, "Refund, wrong amount", "POST /refunds", bdg("neu", t("not opened for 90 days")), t("{a} ago", { a: "5 months" }))}
      ${r(false, "Health check", "GET /internal/health", bdg("warn", t("not in the spec any more")), t("{a} ago", { a: "2 days" }))}
      ${r(false, "Pending payments", "GET /payments", bdg("neu", t("not opened for 90 days")), t("{a} ago", { a: "4 months" }))}
      </tbody></table></div><div class="pg-foot"><span>${t("Only your own requests. Samples and other people's requests are never listed here.")}</span></div></div></div>`;
  }
  const twinDlg = () => `<div class="scrim"></div><div class="dlg sx" role="dialog" aria-label="${t("You already have this request")}">
      <div class="dhd"><h2 class="dt">${t("You already have this request")}</h2></div>
      <div class="dbd"><p style="margin: 0">${t("{n} on POST /payments has the same params, headers and body.", { n: "<b>Card payment, 10 EUR</b>" })}</p></div>
      <div class="df"><button class="b">${t("Save a copy anyway")}</button><button class="b primary">${t("Open it")}</button></div></div>`;
