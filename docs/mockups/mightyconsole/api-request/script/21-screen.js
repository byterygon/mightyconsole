
  // ---------- TSK-385: the request screen ----------
  let WIN = [1280, 720];
  const side = () => WIN[0] >= 1600;
  const LONGN = "refund-settlement-eu-west-1-production-replica-reporting-readonly-2026-archive-partition-01";
  const btn = (icon, label, cls = "") => `<button class="b ${cls}">${icon ? ic(icon) : ""}${label}</button>`;
  const ibt = (icon, label, cls = "subtle") => `<button class="b ib ${cls}" aria-label="${at(label)}" title="${at(label)}">${ic(icon)}</button>`;
  const mi = (icon, label, d = "", cls = "") => `<div class="mi ${cls}" role="menuitem">${icon ? ic(icon, "sm") : ""}<span>${label}</span>${d ? `<span class="d">${d}</span>` : ""}</div>`;
  const menu = (style, ...items) => `<div class="menu" role="menu" style="position: absolute; z-index: 9; ${style}">${items.join("")}</div>`;
  const SEP = '<div class="ms"></div>';
  const tabsOf = (items, on, n = {}) => `<div class="stabs" role="tablist">${items.map((x) => `<span class="stab${x === on ? " sel" : ""}" role="tab" aria-selected="${x === on}">${t(x)}${n[x] !== undefined ? ` <span class="n">${n[x]}</span>` : ""}</span>`).join("")}</div>`;
  const dlg = (title, body, foot, w = 460) => `<div class="scrim"></div><div class="dlg sx" role="dialog" aria-label="${at(title)}" style="width: ${w}px"><div class="dhd"><div class="dt">${title}</div></div><div class="dbd">${body}</div><div class="df"><span class="l"></span>${foot}</div></div>`;
  const toast = (text, act) => `<div class="toast" role="status" style="bottom: 40px">${ic("checkmark-circle")}<span>${text}</span>${act ? `<button class="b sm">${act}</button>` : ""}</div>`;
  const nothing = (icon, title, ...acts) => `<div class="q-empty">${ic(icon)}<b>${title}</b>${acts.length ? `<div class="row">${acts.join("")}</div>` : ""}</div>`;

  // Row 1: the name, what is not saved, and what is done to the whole request. Row 2: method, environment, URL, Send.
  const row1 = ({ name = "Card payment, 10 EUR", sub = "", ro = false } = {}) => `<div class="q1"><h2 title="${at(name)}">${name}</h2>${sub ? `<span class="sub">${sub}</span>` : ""}<span class="flex"></span>${btn("save", t("Save"))}${btn("code", t("Code"), "subtle")}${ibt("more-horizontal", t("More"))}</div>`;
  const row2 = ({ m = "POST", e = "staging", path = "/payments?expand=method&trace=1", focus = false, sending = false, pop = "" } = {}) => {
    const E = env(e);
    return `<div class="q2 anchor"><div class="url${focus ? " focus" : ""}" role="group" aria-label="${t("URL")}"><span class="m" role="combobox" aria-label="${t("Method")}">${mth(m)}${ic("chevron-down", "sm")}</span><span class="e ${E.tone}" role="combobox" aria-label="${t("Environment")}" title="${at(E.base)}">${envDot(e)}${t(E.name)}${E.prot ? ic("shield", "sm") : ""}${ic("chevron-down", "sm")}</span><span class="p" title="${at(path)}">${path.replace(/\{\{(\$?\w+)\}\}/g, '<span class="vtok">{{$1}}</span>').replace(/(^|[^{>])\{(\w+)\}(?!\})/g, '$1<span class="pv">{$2}</span>')}${focus ? '<span class="caret"></span>' : ""}</span></div>
      ${sending ? `<button class="send stop"><span>${ic("dismiss")}${t("Cancel")}</span></button>` : `<div class="send" title="${at(t("Send to {e} (Ctrl+Enter)", { e: t(E.name) }))}"><span role="button">${ic("send")}${t("Send")}</span><span class="c" role="button" aria-label="${t("More ways to send")}">${ic("chevron-down", "sm")}</span></div>`}${pop}</div>`;
  };
  const QT = ["Params", "Body", "Auth", "Headers", "Variables", "After response", "Docs", "Settings"];
  const RT = ["Body", "Headers", "Cookies", "Checks", "Timeline", "History"];
  const rq = (on, inner, n = {}) => `<div class="rq2x"><div class="qt">${tabsOf(QT, on, { Params: 3, Headers: 2, ...n })}</div><div class="qp anchor">${inner}</div></div>`;
  const rsBar = (on, { code = "201 Created", tone = "ok", ms = "184 ms", size = "412 B", none = false } = {}) => `<div class="qt">${tabsOf(RT, on, none ? {} : { Checks: tone === "bad" ? "1/5" : "4/5" })}<span class="flex"></span>${none ? "" : `<span class="st ${tone}">${code}</span><span class="fx">${ms}</span><span class="fx">${size}</span>`}${ibt(side() ? "panel-left-contract" : "column-triple", side() ? t("Response below") : t("Response beside"))}</div>`;
  // One toolbar for the body: format, how it is drawn, a filter, and what is done with it.
  const fmt = (f = "JSON", view = "Text", q = "") => `<div class="tbar"><div class="in val" style="flex: 0 0 auto; min-width: 110px" role="combobox" aria-label="${t("Format")}"><span class="t">${f}</span>${ic("chevron-down", "sm")}</div>${f === "JSON" ? tg([t("Tree"), t("Text")], t(view)) : f === "HTML" ? tg([t("Preview"), t("Source")], t(view)) : ""}${f === "JSON" ? `<div class="in" style="flex: 1; min-width: 0">${ic("filter")}<span class="t">${q || t("Filter with jq")}</span></div>` : '<span class="flex"></span>'}${ibt("search", t("Find"))}${ibt("copy", t("Copy"))}${ibt("save", t("Save to a file"))}${ibt("more-horizontal", t("More"))}</div>`;
  const rsJson = (extra = "") => `<div class="rs2">${rsBar("Body")}<div class="qp anchor">${fmt()}${monaco(RESP.map(jl), { tag: "" })}${extra}</div></div>`;
  const rsNone = () => `<div class="rs2">${rsBar("Body", { none: true })}<div class="qp">${nothing("send", t("No response yet"))}</div></div>`;
  const rsWrap = (on, inner, o) => `<div class="rs2">${rsBar(on, o)}<div class="qp anchor">${inner}</div></div>`;
  const screen = (a, b, req, res) => `<div class="rp">${row1(a)}${row2(b)}<div class="qs${side() ? " side" : ""}">${req}${res}</div></div>`;

  // Rows a person can turn off: a tick at the start, the value, what the spec says, a menu at the end.
  const kvHead = (last) => `<thead><tr><th></th><th>${t("Name")}</th><th>${t("Value")}</th><th>${last}</th><th></th></tr></thead>`;
  const kv = (n, v, d = "", o = {}) => `<tr class="${o.off ? "offr" : ""}"><td style="width: 24px">${check("", !o.off)}</td><td class="nm">${n}${o.req ? '<span class="rq2">*</span>' : ""}</td><td class="v"><div class="cell${v ? "" : " ph"}${o.bad ? " bad" : ""}${o.focus ? " focus" : ""}" title="${at(v)}">${v.replace(/\{\{(\$?\w+)\}\}/g, '<span class="vtok">{{$1}}</span>') || t("empty")}${o.focus ? '<span class="caret"></span>' : ""}</div>${o.bad ? `<div class="err">${o.bad}</div>` : ""}</td><td class="ds" title="${at(d)}">${d}</td><td style="width: 30px">${o.gen ? "" : ibt("more-horizontal", t("More"))}</td></tr>`;
  const grp2 = (l, r = "") => `<tr class="grp"><td colspan="5"><span style="display: flex; align-items: center">${l}<span class="flex"></span>${r}</span></td></tr>`;
  const bulkLink = () => `<span class="tbar"><span class="flex"></span>${btn("list", t("Edit as text"), "subtle sm")}</span>`;
  const params = ({ long = false, bad = false } = {}) => `<table class="kvt" aria-label="${t("Params")}">${kvHead(t("Description"))}<tbody>
    ${grp2(t("Query"), btn("list", t("Edit as text"), "subtle sm"))}${kv("dryRun", "false", t("Check only, nothing is paid"), { off: true })}${kv("expand", long ? LONGN + "," + LONGN : "method", "")}
    ${kv("trace", "1", t("Not in the spec"))}${grp2(t("Header"))}${kv("Idempotency-Key", bad ? "" : "{{$uuid}}", t("Same key, same payment"), { req: true, bad: bad ? t("Enter a value. The spec requires it.") : "" })}</tbody></table><span>${btn("add", t("Add a param"), "subtle sm")}</span>`;
