  // ---------- TSK-403: parts for scripts, tests, the console and runs ----------
  // JavaScript drawn with the editor's roles; ~~x~~ marks a call that Mightyconsole does not have.
  const js = (line) => `<span class="js">${at(line)
    .replace(/(\/\/.*)$/, "\u0001$1\u0002")
    .replace(/(&quot;.*?&quot;|`[^`]*`)/g, '<span class="st">$1</span>')
    .replace(/\b(const|let|function|return|if|else|new|await|async|for|of)\b(?![^<]*>)/g, '<span class="kw">$1</span>')
    .replace(/~~(.+?)~~/g, '<span class="und">$1</span>')
    .replace("\u0001", '<span class="cm">').replace("\u0002", "</span>")}</span>`;
  const code = (lines, o = {}) => monaco(lines.map(js), { tag: "", ...o });
  const QT2 = ["Params", "Body", "Auth", "Headers", "Variables", "Scripts", "Docs", "Settings"];
  const RT2 = ["Body", "Headers", "Cookies", "Tests", "Console", "Timeline", "History"];
  const req2 = (on, inner, n = {}) => `<div class="rq2x"><div class="qt">${tabsOf(QT2, on, { Params: 3, Headers: 2, Scripts: 3, ...n })}</div><div class="qp anchor">${inner}</div></div>`;
  const res2 = (on, inner, { code: c = "201 Created", tone = "ok", ms = "184 ms", size = "412 B", none = false, tests = "7/8", lines = 5 } = {}) => `<div class="rs2"><div class="qt">${tabsOf(RT2, on, { ...(tests ? { Tests: tests } : {}), ...(lines ? { Console: lines } : {}) })}<span class="flex"></span>${none ? "" : `<span class="st ${tone}">${c}</span><span class="fx">${ms}</span>${side() ? "" : `<span class="fx">${size}</span>`}`}${ibt(side() ? "panel-left-contract" : "column-triple", side() ? t("Response below") : t("Response beside"))}</div><div class="qp anchor">${inner}</div></div>`;
  const resBody = (o) => res2("Body", `${fmt()}${monaco(RESP.map(jl), { tag: "" })}`, o);
  const resNone = () => res2("Body", nothing("send", t("No response yet")), { none: true, tests: "", lines: 0 });

  // The Scripts part: three things run around a send, in this order. A dot says which of them holds something.
  const SCB = ["Before", "Rules", "After"];
  const scBar = (on, { full = ["Before", "Rules", "After"], right = "" } = {}) => `<div class="tbar"><span class="tg" role="group" aria-label="${t("Scripts")}">${SCB.map((x) => `<span class="${x === on ? "sel" : ""}">${t(x)}${full.includes(x) ? " •" : ""}</span>`).join("")}</span>${inf(t("Before and After are JavaScript, written as in Postman. Rules set variables and check values without code. They run in this order around the send."))}<span class="flex"></span>${right || `${btn("braces", t("Snippets"), "subtle sm")}${swt(t("Run scripts"), true)}`}</div>`;
  const BEFORE = ["// Sign the request with my own secret", 'const secret = pm.environment.get("signingKey");', "const body = pm.request.body.raw;", "const sign = CryptoJS.HmacSHA256(body, secret).toString();", 'pm.request.headers.upsert({ key: "X-Signature", value: sign });', 'console.log("Signed", body.length, "bytes");'];
  const AFTER = ['pm.test("The payment is created", () => {', "  pm.response.to.have.status(201);", "});", 'pm.test("The amount is unchanged", () => {', '  pm.expect(pm.response.json().amount).to.eql("10.00");', "});", 'pm.collectionVariables.set("lastPayment", pm.response.json().id);'];

  // One list for every check, whoever wrote it: the scripts, the rules, the spec.
  const TI = { ok: ["checkmark-circle", "ok", "Passed"], no: ["dismiss-circle", "no", "Failed"], sk: ["subtract", "sk", "Skipped"] };
  const atLine = (s) => s.replace(/(After|Before),? (?:line )?(\d+)$/, (_, w, n) => t("{w}, line {n}", { w: t(w), n }));
  const tst = (st, name, err = "") => `<div class="r1"><span role="img" aria-label="${t(TI[st][2])}">${ic(TI[st][0], TI[st][1])}</span><span class="x" title="${at(name)}">${name}${err ? `<span class="er">${atLine(err)}</span>` : ""}</span></div>`;
  const T_SCRIPT = [["ok", "The payment is created"], ["no", "The amount is unchanged", "expected '10.0' to deeply equal '10.00' · Card payment, 10 EUR · After, line 5"], ["sk", "The card is charged once"]];
  const T_RULE = () => [["ok", ".body.status " + t("is one of pending, authorised")], ["ok", ".headers.location " + t("exists")], ["ok", t("lastPayment set from {p}", { p: ".body.id" })]];
  const T_SPEC = () => [["ok", t("{c} is in the spec", { c: "201" })], ["ok", t("The body matches {s}", { s: "Payment" })]];
  const testList = (groups) => `<div class="tst">${groups.map(([g, l]) => (l.length ? `<div class="g">${t(g)}</div>${l.map((x) => tst(...x)).join("")}` : "")).join("")}</div>`;
  const testBar = (on, n) => `<div class="tbar">${tg(["All", "Passed", "Failed", "Skipped"].map((x, i) => `${t(x)} ${n[i]}`), `${t(on)} ${n[["All", "Passed", "Failed", "Skipped"].indexOf(on)]}`)}</div>`;

  // The console: time, kind, message, where it was written.
  const LV = { log: ["neu", "Log"], send: ["info", "Sent"], warn: ["warn", "Warning"], err: ["bad", "Error"] };
  const cl = (tm, lv, text, from = "") => `<div class="c1"><span class="tm">${tm}</span><span>${bdg(LV[lv][0] + " sm", t(LV[lv][1]))}</span><span>${text}</span><span class="fr">${atLine(from)}</span></div>`;
  const conBar = (scope = "This request", lv = "All kinds") => `<div class="tbar">${tg([t("This request"), t("All requests")], t(scope))}<div class="in" style="flex: 1; min-width: 0">${ic("search")}<span class="t">${t("Search the console")}</span></div>${sel(t(lv))}${ibt("copy", t("Copy"))}${ibt("delete", t("Clear the console"))}</div>`;
  const CON = () => [["09:14:07.412", "log", "Lookup 200 OK", "After 9"], ["09:14:07.398", "send", "GET /payments/pay_9Lm4rT · 200 OK · 41 ms", "After 8"], ["09:14:07.341", "send", "POST /payments · 201 Created · 184 ms", ""], ["09:14:07.152", "log", "Signed 214 bytes with •••", "Before 6"], ["09:14:07.120", "warn", "Deprecated key •••", "Before 2"]];
  const con = (rows) => `<div class="con" role="log">${rows.map((r) => cl(...r)).join("")}</div>`;

  // ---------- The tree and the frame ----------
  const FLOW = "Checkout flow";
  const tree2 = ({ sel = "card", long = false } = {}) => [prow(0, API, { chev: "open", mark: "on", sel: sel === "api" }), prow(1, t("Folders"), { chev: "open", icon: "folder" }), prow(2, long ? LONGN : t(FLOW), { chev: "open", icon: "folder", sel: sel === "folder" }),
    prow(3, "Open an account", { m: "POST" }), prow(3, "Card payment, 10 EUR", { m: "POST", sel: sel === "card" }), prow(3, "Last payment", { m: "GET", sel: sel === "last" }), prow(3, "Refund half", { m: "POST" }), prow(2, t("Refunds"), { chev: "closed", icon: "folder", meta: '<span class="muted">6</span>' })]
    .concat(TAGS.map(([n, e]) => prow(1, n, { chev: "closed", icon: "tag", meta: `<span class="muted">${e.length}</span>` }))).join("");
  const pane2 = (o = {}, pop = "") => `<aside class="m-pane layer anchor" aria-label="${t("API client connections")}"><div class="m-pane-head"><div class="tt"><div class="t">${t("API client")}</div><div class="s">${t("{n} APIs · {c} connected", { n: 3, c: 1 })}</div></div>${ibt("add", t("New"), "")}${ibt("more-horizontal", t("More"), "")}</div><div class="m-pane-search"><div class="in">${ic("search")}<span class="t">${t("Search names, URLs and bodies")}</span></div></div><div class="m-tree" role="tree">${tree2(o)}</div>${pop}</aside>`;
  const G = (page, { tree = {}, pop = "", overlay = "", title = "Card payment, 10 EUR", icon = "", e = "staging", dirty = false, user = "carol", state = "Connected" } = {}) => `<div class="mc" data-frame lang="${LANG}">${titleArea([{ title, ...(icon ? { icon } : { env: e }), sel: true, dirty }, { title: "GET /payments/{paymentId}", env: "staging" }], user)}<div class="m-body">${rail()}${pane2(tree, pop)}${content(page)}</div>${statusBar(user, state, e)}${overlay}</div>`;
  const drawer = (title, body, foot, sub = "") => `<div class="scrim"></div><aside class="drw md" role="dialog" aria-label="${at(title)}"><div class="sheet-h"><div class="tt" style="flex: 1; min-width: 0"><h2 class="dt" style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap" title="${at(title)}">${title}</h2>${sub ? `<p>${sub}</p>` : ""}</div>${ibt("dismiss", t("Close"))}</div><div class="sheet-b sc">${body}</div><div class="sheet-f">${foot}</div></aside>`;

  const SCREENS = [];
  const add = (part, id, title, html, ...notes) => SCREENS.push({ part, id, title, html, notes: notes.map(([h, b]) => [h, `<p>${b}</p>`]) });
