
  // ---------- NATS stream Info, tables, Watch and empty states (TSK-345): the frame and the shared pieces ----------
  // The window of the frame being drawn: 1280 × 720 or 1920 × 1080. The app measures the content's own width (NARROW_REM, 64 rem).
  let WIN = [1280, 720];
  const narrow = () => WIN[0] < 1400;
  const LONG = "orders-eu-west-1-production-replica-reporting-readonly-2026-archive-partitioned-01";
  const agoD = (s) => t("{a} ago", { a: LANG === "vi" ? du(s).replace(/ days?$/, " ngày") : s });
  const num = (v, unit, d = 0) => `${nf(v, d)} ${unit}`;

  function navPane(sel, o = {}) {
    const S = (name, icon, extra = {}) => prow(2, name, { icon, sel: sel === name, ...extra });
    const tree = [
      prow(0, "edge-nats", { chev: "open", mark: true }),
      prow(1, t("Monitor"), { icon: "board", sel: sel === "monitor", dot: o.blank ? "" : "crit" }),
      prow(1, t("Server"), { icon: "server" }),
      prow(1, t("Subjects"), { chev: "closed", icon: "tag" }),
      prow(1, t("Streams"), { chev: o.blank ? "" : "open", icon: "database", sel: sel === "streams", meta: o.blank ? "0" : "10" }),
      ...(o.blank ? [] : [...(o.first ?? []).map((n) => S(n, "database")), ...["ORDERS", "PAYMENTS", "INVENTORY"].map((n) => S(n, "database")), prow(2, "…", { icon: "more-horizontal" })]),
      prow(1, t("Key-Value"), { chev: o.blank ? "" : "open", icon: "braces", sel: sel === "kvs", meta: o.blank ? "0" : "4" }),
      ...(o.blank ? [] : [S("flags", "braces"), S("sessions", "braces")]),
      prow(1, t("Object Store"), { chev: o.blank ? "" : "open", icon: "box", sel: sel === "objects", meta: o.blank ? "0" : "2" }),
      ...(o.blank ? [] : [S("docs", "box"), S("assets", "box")]),
      prow(1, t("Services"), { icon: "plug-connected" }),
    ].join("");
    return `<aside class="m-pane layer anchor" aria-label="${t("NATS connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">NATS</div><div class="s">${t("{n} connections · {c} connected", { n: 2, c: 1 })}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">${t("Filter")}</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>
    </aside>`;
  }
  const fr = (sel, title, page, o = {}) => `<div class="mc nt" data-frame lang="${LANG}">${titleArea([{ title: t("Monitor"), sel: sel === "monitor", live: true }, ...(sel === "monitor" ? [] : [{ title, sel: true }])])}<div class="m-body">${rail()}${navPane(sel, o)}${content(page)}</div>${statusBar()}</div>`;

  // ---------- Page header (page.tsx PageHeader): title, badges, one muted line, actions with the primary last ----------
  const btn = (icon, label, cls = "", more = "") => `<button class="b ${cls}"${more}>${icon ? ic(icon) : ""}${label}</button>`;
  const more = (name) => `<button class="b ib subtle" aria-label="${at(t("More for {n}", { n: name }))}">${ic("more-horizontal")}</button>`;
  const refresh = () => btn("arrow-clockwise", t("Refresh"), "subtle");
  // AutoRefreshControl. `bad`: the last read failed and the numbers stay (common.autoRefresh.failed).
  const auto = (o = {}) => `${o.bad ? `<span class="cx-ar bad" title="${at(o.bad)}">${ic("warning", "sm")}${t("Unable to update, showing {time}", { time: "10:52:14" })}</span>` : o.every ? `<span class="cx-ar">${t("Updated {time}", { time: "10:52:14" })}</span>` : ""}<button class="b subtle">${o.every ? t("Every 10 s") : t("Refresh off")}${ic("chevron-down", "sm")}</button>`;
  const phead = ({ title, badges = "", sub, actions = "", copy = "" }) => `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title"><span class="nt-tt" title="${at(title)}">${title}</span>${copy ? `<span class="cp" title="${at(copy)}">${ic("copy")}</span>` : ""}${badges}</h2><p class="pg-sub" title="${at(sub.replace(/<[^>]+>/g, ""))}">${sub}</p></div><div class="pg-actions">${actions}</div></div>`;
  const tabs = (items, on) => `<div class="stabs" role="tablist">${items.map(([k, label, n]) => `<span class="stab${k === on ? " sel" : ""}" role="tab" aria-selected="${k === on}">${t(label)}${n === undefined ? "" : ` <span class="n">${nf(n)}</span>`}</span>`).join("")}</div>`;
  const search = (ph, val = "", w = 340) => `<div class="in${val ? " val mono" : ""}" style="width: ${w}px">${ic("search")}<span class="t">${val || ph}</span>${val ? ic("dismiss", "sm") : ""}</div>`;
  const sw = (label, on = false) => `<span class="swt${on ? " on" : ""}" role="switch" aria-checked="${on}"><span class="k"></span>${label}</span>`;

  // ---------- States (§4.10) ----------
  const empty = (icon, title, desc = "", acts = "") => `<div class="nt-empty">${icon ? `<span class="eic">${ic(icon)}</span>` : ""}<div class="et">${title}</div>${desc ? `<div class="ed">${desc}</div>` : ""}${acts ? `<div class="ea">${acts}</div>` : ""}</div>`;
  const emptyIn = (icon, title, act = "") => `<div class="nt-einl"><span class="eic">${ic(icon, "sm")}</span><span class="et">${title}</span>${act}</div>`;
  const noMatch = (title) => empty("search", title, "", btn("", t("Clear filters")));
  // ErrorState: what failed, what to do, the system's message behind Details.
  const failed = (what, msg, code) => `<div class="nt-err">${al("bad", "error-circle", what, t("Check that the server is running."), `<button class="b primary nsm">${t("Try again")}</button>`).replace("</div></div>", `</div><details open style="font-size: var(--by-text-caption-1-size)"><summary>${t("Details")}</summary><span class="mono" lang="en">${code} · ${msg}</span></details></div>`)}</div>`;

  // ---------- Summary cards (§4.11) and Meter ----------
  // [label, value, caption, {go, cls, icon, on, meter}]; `go`: the card is a link to that tab.
  const cards = (items, cls = "") => `<div class="nt-cards ${cls}" style="--n: ${items.length}">${items.map(([label, value, cap = "", o = {}]) => `<${o.go ? 'a role="link" tabindex="0"' : o.btn ? "button" : "div"} class="nt-card ${o.cls ?? ""}${o.on ? " on" : ""}"${o.go ? ` title="${at(t("Open {t}", { t: t(o.go) }))}"` : ""}><span class="cl">${o.icon ? ic(o.icon, "sm", true) : ""}${label}${o.go ? ic("chevron-right", "go") : ""}</span><span class="cv" title="${at(o.full ?? value)}">${value}</span>${o.meter !== undefined ? `<span class="nt-track sm ${o.tone ?? ""}" role="meter" aria-valuenow="${o.meter}"><span style="width: ${o.meter}%"></span></span>` : ""}${cap ? `<span class="cc" title="${at(o.tip ?? cap)}">${cap}</span>` : ""}</${o.go ? "a" : o.btn ? "button" : "div"}>`).join("")}</div>`;
  // The Monitor's Near a limit rule gives the tone: warning at 80 %, critical at 95 %, or at 90 % with discard new.
  const toneOf = (pct, dn) => (pct >= (dn ? 90 : 95) ? "crit" : pct >= 80 ? "warn" : "");
  function meter(label, used, limit, pct, o = {}) {
    if (limit === null) return `<div class="nt-meter"><div class="ml"><span>${label}</span><span>${t("{u} · no limit", { u: used })}</span></div></div>`;
    const tone = o.aging ? "" : toneOf(pct, o.discardNew);
    const word = pct >= 100 ? (o.aging ? t("Older messages are removed") : t("At the limit")) : tone ? t("Near the limit") : "";
    return `<div class="nt-meter ${tone}" role="meter" aria-label="${at(label)}" aria-valuenow="${pct}" aria-valuetext="${at(`${used} / ${limit}`)}"><div class="ml"><span>${label}</span><span>${used} / ${limit}</span></div><div class="nt-track"><span style="width: ${Math.min(100, pct)}%"></span></div><div class="ms">${tone ? ic(tone === "crit" ? "error-circle" : "warning", "sm", true) : ""}${nf(pct)}%${word ? ` · ${word}` : ""}</div></div>`;
  }

  // ---------- Table: [label, width or 0 for the rest, class, {term, hint}] and rows of cells ----------
  const tbl = (label, cols, rows, cls = "") => `<table class="nt-tbl ${cls}" aria-label="${at(label)}"><colgroup>${cols.map((c) => `<col${c[1] ? ` style="width: ${c[1]}px"` : ""}>`).join("")}</colgroup><thead><tr>${cols.map(([h, , k = "", x = {}]) => `<th class="${k}"><span class="h">${h}${x.sorted ? ic(x.sorted === "up" ? "chevron-up" : "chevron-down", "sm") : ""}${x.hint ? inf(t(x.hint)) : ""}</span>${x.term ? `<span class="cx-t mono">${x.term}</span>` : ""}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const td = (html, cls = "", tip = "") => `<td class="${cls}"${tip ? ` title="${at(tip)}"` : ""}>${html}</td>`;
  const nameCell = (name, badges = "", icon = "") => `<td title="${at(name)}"><span class="nmc">${icon}<span class="tx lnk mono">${name}</span>${badges}</span></td>`;
  const spark = (vals, tone = "") => {
    const max = Math.max(...vals), min = Math.min(...vals), span = max - min || 1, w = 48, h = 18;
    const line = "M" + vals.map((v, i) => `${((i / (vals.length - 1)) * w).toFixed(1)} ${(h - 2 - ((v - min) / span) * (h - 4)).toFixed(1)}`).join(" L");
    return `<svg class="spark ${tone}" style="width: 48px" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path class="a" d="${line} L${w} ${h} L0 ${h} Z"/><path class="l" d="${line}"/></svg>`;
  };
  const stat = (sev, word, dot = "") => `<span class="st ${sev === "neu" ? "" : sev}">${ic(SEV_IC[sev], "", sev !== "ok")}<span class="tx">${word}</span>${dot && dot !== "ok" ? `<span class="wdot ${dot}" title="${at(t(dot === "crit" ? "Worst consumer: Critical" : "Worst consumer: Warning"))}"></span>` : ""}</span>`;
