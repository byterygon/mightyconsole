  // ---------- TSK-421: parts for the other protocols ----------
  const EN2 = { grpc: "https://grpc.payments.staging.example:8443", grpcProd: "https://grpc.payments.example.org:8443" };
  const gq = (line) => `<span class="js">${at(line)
    .replace(/(#.*)$/, "\u0001$1\u0002")
    .replace(/(&quot;.*?&quot;)/g, '<span class="st">$1</span>')
    .replace(/(\$\w+)/g, '<span class="va">$1</span>')
    .replace(/(: ?)([A-Z]\w*)/g, '$1<span class="ty">$2</span>')
    .replace(/\b(query|mutation|subscription|fragment)\b(?![^<]*>)/g, '<span class="kw">$1</span>')
    .replace(/~~(.+?)~~/g, '<span class="und">$1</span>')
    .replace("\u0001", '<span class="cm">').replace("\u0002", "</span>")}</span>`;
  const xm = (line) => `<span class="js">${at(line).replace(/>/g, "&gt;")
    .replace(/(&lt;!--.*?--&gt;)/g, "\u0001$1\u0002")
    .replace(/(&lt;\/?)([\w:]+)/g, '$1<span class="kw">$2</span>')
    .replace(/(&quot;.*?&quot;)/g, '<span class="st">$1</span>')
    .replace(/\{\{(\$?\w+)\}\}/g, '<span class="vtok">{{$1}}</span>')
    .replace("\u0001", '<span class="cm">').replace("\u0002", "</span>")}</span>`;
  const mon = (lines, f = jl, o = {}) => monaco(lines.map(f), { tag: "", ...o });

  // The second row. What a method is to HTTP, the kind is to the others. One primary: Connect here, or Send at the message once open.
  const bar = ({ m = "GET", e = "staging", path = "/", pick = "", act = "Send", icon = "send", stop = false, off = "", pop = "" } = {}) => {
    const E = env(e), http = /^(GET|POST)$/.test(m);
    const go = stop ? `<button class="send stop"><span>${ic(icon)}${t(act)}</span></button>` : off ? `<button class="send dis" disabled title="${at(off)}"><span>${ic(icon)}${t(act)}</span></button>` : `<div class="send"><span role="button">${ic(icon)}${t(act)}</span></div>`;
    return `<div class="q2 anchor"><div class="url" role="group" aria-label="${t("URL")}"><span class="m"${http ? ' role="combobox"' : ""} aria-label="${t(http ? "Method" : "Kind")}">${m === "gRPC" ? '<span class="mth grpc">gRPC</span>' : mth(m)}${http ? ic("chevron-down", "sm") : ""}</span><span class="e ${E.tone}" role="combobox" aria-label="${t("Environment")}">${envDot(e)}${t(E.name)}${E.prot ? ic("shield", "sm") : ""}${ic("chevron-down", "sm")}</span>${pick ? `<span class="pr-pick" role="combobox" aria-label="${t("gRPC method")}" title="${at(pick)}"><span class="t">${pick}</span>${ic("chevron-down", "sm")}</span>` : `<span class="p" title="${at(path)}">${vt(path)}</span>`}</div>${go}${pop}</div>`;
  };
  const QG = ["Query", "Auth", "Headers", "Variables", "Scripts", "Docs", "Settings"];
  const QW = ["Message", "Params", "Auth", "Headers", "Variables", "Docs", "Settings"];
  const QR = ["Message", "Metadata", "Auth", "Variables", "Docs", "Settings"];
  const ask = (tabs, on, inner, n = {}) => `<div class="rq2x"><div class="qt">${tabsOf(tabs, on, n)}</div><div class="qp anchor">${inner}</div></div>`;
  const RL = ["Messages", "Headers", "Timeline", "History"];
  const RR = ["Message", "Metadata", "Timeline", "History"];
  const live = (inner, { st = "Open", tone = "ok", facts = [], tabs = RL, on = tabs[0], n = {} } = {}) => `<div class="rs2"><div class="qt">${tabsOf(tabs, on, n)}<span class="flex"></span>${st ? `<span class="st ${tone}">${/^\d/.test(st) ? st : st === "Open" && LANG === "vi" ? "Đang mở" : t(st)}</span>` : ""}${facts.map((f) => `<span class="fx">${f}</span>`).join("")}${ibt(side() ? "panel-left-contract" : "column-triple", side() ? t("Response below") : t("Response beside"))}</div><div class="qp anchor">${inner}</div></div>`;
  const shape = (html, cls) => html.replace('class="qs', `class="qs ${cls}`);
  const page = (name, b, ask_, res, cls = "rmid", sub = "") => shape(`<div class="rp">${row1({ name, sub })}${b}<div class="qs${side() ? " side" : ""}">${ask_}${res}</div></div>`, cls);

  // The message list: one part for events, frames and messages. Newest first (§4.5). A row opens under itself.
  const msg = (dir, tm, kind, text, sz, o = {}) => dir === "sys"
    ? `<div class="m1 sys">${ic(o.icon ?? "info", o.cls ?? "")}<span class="tm">${tm}</span><span></span><span class="tx">${text}</span><span class="sz"></span></div>`
    : `<div class="m1${o.open ? " sel" : ""}"><span role="img" aria-label="${t(dir === "out" ? "Sent" : "Received")}" title="${t(dir === "out" ? "Sent" : "Received")}">${ic(dir === "out" ? "arrow-upload" : "arrow-download", dir === "out" ? "up" : "")}</span><span class="tm">${tm}</span><span>${kind ? bdg("neu sm", kind) : ""}</span><span class="tx" title="${at(text)}">${at(text)}</span><span class="sz">${sz}</span></div>${o.open ? `<div class="mx">${o.open}</div>` : ""}`;
  const mlist = (rows, label = "Messages") => `<div class="ml" role="log" aria-label="${t(label)}">${rows.join("")}</div>`;
  const newer = (n) => `<button class="b sm new">${t("{n} new", { n })}</button>`;
  const mbar = ({ two = false, types = "", q = "", paused = false } = {}) => `<div class="tbar">${two ? tg([t("All"), t("Received"), t("Sent")], t("All")) : ""}${types ? sel(types) : ""}<div class="in${q ? " val" : ""}" style="flex: 1; min-width: 0">${ic("search")}<span class="t">${q || t("Search messages")}</span></div>${ibt(paused ? "play" : "pause", paused ? t("Follow new messages") : t("Stop following"))}${ibt("save", t("Save to a file"))}${ibt("delete", t("Clear the list"))}</div>`;
  const facts = (d, n) => [d, t("{n} messages", { n })];

  // The tree: one folder for each kind here, so that a frame shows its own request.
  const PTREE = [["events", "Payment events", "GET"], ["gql", "Payments of an account", "GQL"], ["sub", "Payment status, live", "GQL"], ["soap", "GetInvoice", "POST"], ["ws", "Price ticker", "WS"], ["grpc", "Create a payment", "gRPC"], ["sio", "Support chat", "SIO"]];
  const tree3 = (sel_, { long = false, extra = "", name = "" } = {}) => [prow(0, API, { chev: "open", mark: "on" }), prow(1, t("Folders"), { chev: "open", icon: "folder" }), prow(2, long ? LONGN : t("Live and typed"), { chev: "open", icon: "folder" }), ...PTREE.map(([id, n, m]) => prow(3, (id === sel_ && name) || n, { m, sel: id === sel_ })), prow(2, t("Checkout flow"), { chev: "closed", icon: "folder", meta: '<span class="muted">4</span>' }), extra, prow(1, t("GraphQL schema"), { icon: "branch-fork", sel: sel_ === "schema", meta: '<span class="muted">v4</span>' }), prow(1, t("gRPC schema"), { icon: "cube", sel: sel_ === "grpcs", meta: '<span class="muted">v2</span>' }), ...TAGS.slice(0, 5).map(([n, e]) => prow(1, n, { chev: "closed", icon: "tag", meta: `<span class="muted">${e.length}</span>` }))].join("");
  const PG = (sel_, html, { overlay = "", pop = "", e = "staging", user = "carol", long = false, title = "", name = "", icon = "" } = {}) => {
    const row = PTREE.find((x) => x[0] === sel_);
    const side_ = `<aside class="m-pane layer anchor" aria-label="${t("API client connections")}"><div class="m-pane-head"><div class="tt"><div class="t">${t("API client")}</div><div class="s">${t("{n} APIs · {c} connected", { n: 3, c: 1 })}</div></div>${ibt("add", t("New"), "")}${ibt("more-horizontal", t("More"), "")}</div><div class="m-pane-search"><div class="in">${ic("search")}<span class="t">${t("Search names, URLs and bodies")}</span></div></div><div class="m-tree" role="tree">${tree3(sel_, { name, long })}</div>${pop}</aside>`;
    return `<div class="mc" data-frame lang="${LANG}">${titleArea([{ title: title || name || row[1], ...(icon ? { icon } : { env: e }), sel: true }, { title: "Card payment, 10 EUR", env: "staging" }], user)}<div class="m-body">${rail()}${side_}${content(html)}</div>${statusBar(user, "Connected", e)}${overlay}</div>`;
  };
  const pageHead = (title, sub, acts = "") => `<div class="hd"><h2>${title}</h2><span class="muted">${sub}</span><span class="flex"></span>${acts}</div>`;
  const writer = () => t("Needs {p} on {a}. Your role in {w}, {r}, does not include {p}.", { p: "api.write", a: API, w: WS, r: t("viewer") });
