  const check = (label, on, dis) => `<span class="check${dis ? " dis" : ""}" role="checkbox" aria-checked="${on}"><span class="box${on ? " on" : ""}">${on ? ic("checkmark") : ""}</span>${label}</span>`;
  const swt = (label, on, dis) => `<span class="swt${on ? " on" : ""}${dis ? " dis" : ""}" role="switch" aria-checked="${on}"><span class="k"></span>${label}</span>`;
  // A button that a role does not allow: off, with the reason on hover (DOC-25 §4, the shell's access words).
  const offBtn = (label, why, cls = "") => `<button class="b dis ${cls}" disabled title="${at(why)}">${label}</button>`;
  const need = (perm, role) => t("Needs {p} on {a}. Your role in {w}, {r}, does not include {p}.", { p: perm, a: API, w: WS, r: t(role) });
  // Methods as the tree and the URL bar colour them; the colour is never the only cue (the word is always there).
  const mth = (m, cls = "") => `<span class="mth ${m.toLowerCase()} ${cls}">${m === "DELETE" ? "DEL" : m === "OPTIONS" ? "OPT" : m}</span>`;
  const envDot = (id) => `<span class="edot ${env(id).tone}" aria-hidden="true"></span>`;
  const envChip = (id) => `<span class="echip ${env(id).tone}">${envDot(id)}${t(env(id).name)}${env(id).prot ? ic("shield", "sm") : ""}</span>`;
  const varTok = (n) => `<span class="vtok">{{${n}}}</span>`;
  // JSON drawn with the editor's token roles; {{name}} shows as a variable.
  const jl = (line) => at(line)
    .replace(/^(\s*)(&quot;|")([^"]+?)("):/, '$1<span class="k">"$3"</span>:')
    .replace(/: "([^"]*)"/g, (_, v) => `: <span class="s">"${v}"</span>`)
    .replace(/: (-?\d+(\.\d+)?|true|false|null)(,?)$/, ': <span class="n">$1</span>$3')
    .replace(/\{\{(\$?[\w.-]+)\}\}/g, '<span class="vtok">{{$1}}</span>');
  const monaco = (lines, { cur = -1, cls = {}, tag = "", extra = "", nums, after = {} } = {}) =>
    `<div class="mon"><div class="mon-g">${(nums ?? lines.map((_, i) => i + 1)).map((n) => `<span>${n}</span>`).join("")}</div><div class="mon-c">${lines.map((l, i) => `<div class="mon-l${i === cur ? " cur" : ""}${cls[i] ? " " + cls[i] : ""}">${l || " "}${after[i] ?? ""}</div>`).join("")}</div>${tag ? `<span class="mon-tag">${tag}</span>` : ""}${extra}</div>`;

  // ---------- Shell (as the running app draws it; the NATS monitor mockup's, with API client selected) ----------
  function titleArea(tabs, acct) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="${t("Expand the tool list")}">${ic("panel-left-contract")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((x) => `<div class="m-tab${x.sel ? " sel" : ""}${x.env ? " eband " + env(x.env).tone : ""}${x.preview ? " pv" : ""}" role="tab">${x.icon ? ic(x.icon, "sm") : mk("api", "sm")}<span>${x.title}</span>${x.env ? `<span class="tenv">· ${t(env(x.env).name)}</span>` : ""}${x.dirty ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">${t("Search commands")}</span>${kbd("Ctrl+K")}</button>
      <button class="b ib" aria-label="${t("Settings")}">${ic("settings")}</button>
      <button class="b ib" aria-label="${t("Help")}">${ic("question-circle")}</button>
      <button class="acct" aria-label="Account: ${P[acct].n}">${P[acct].i}</button>
    </header>`;
  }
  function statusBar(user, state = "Connected", e = "staging", v = 7) {
    return `<footer class="m-status">
      <span class="it fg">${mk("api", "sm")}${t("API client")} · ${API}${state === "Connected" ? ` · ${t(env(e).name)}` : ""}</span><span class="it"><span class="dot${state === "Connected" ? "" : " off"}"></span>${t(state)}</span>
      ${state === "Connected" ? `<span class="it">Payments API 2.4.0 · ${t("spec v{n}", { n: v })}</span>` : ""}
      <span class="flex"></span>
      <span class="it">${ic("person")}${P[user].n} · ${t(ROLE[user])} ${t("in {w}", { w: WS })}</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0</span>
    </footer>`;
  }
  const rail = () => `<nav class="m-rail" aria-label="Tools">${CATS.map((c) => TOOLS.filter((x) => x.cat === c).map((x) => `<div class="m-nav-item${x.id === "api" ? " sel" : ""}" title="${x.label}"><span class="markbox">${mk(x.id)}</span></div>`).join("")).join('<div class="m-nav-sep"></div>')}</nav>`;

  // ---------- The API client's pane: each API a connection; under an open one, its environment, its spec, and the endpoint tree ----------
  const prow = (d, label, o = {}) => `<div class="m-row${o.sel ? " sel" : ""}${o.err ? " err" : ""}${o.dim ? " dimr" : ""}" role="treeitem" style="padding-inline-start: calc(var(--by-space-inline-sm) + ${d} * var(--by-space-4))">${o.chev ? ic(o.chev === "open" ? "chevron-down" : "chevron-right", "chev") : '<span class="sp"></span>'}${o.mark ? `<span class="markbox">${mk("api", "sm")}${o.mark === "on" ? '<span class="pd"></span>' : o.mark === "off" ? '<span class="pd off"></span>' : ""}</span>` : o.m ? mth(o.m) : o.icon ? ic(o.icon, "ri", o.filled) : ""}<span class="rl${o.mono ? " mono" : ""}">${label}</span>${o.tag ?? ""}${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div>`;
  const ep = (d, m, p, o = {}) => prow(d, p.replace(/\{(\w+)\}/g, '<span class="pp">{$1}</span>'), { m, mono: true, ...o });
  const req = (d, name, o = {}) => prow(d, name, { icon: o.icon ?? "document", ...o });
  // sel: the selected row's id; open: the tags shown open; mark: v8 marks on rows (after a sync)
  function tree({ sel = "card", open = ["payments"], e = "staging", synced = false, marks = false, connected = true, badge = false, first = false } = {}) {
    if (!connected) return [prow(0, API, { chev: "closed", mark: "off", tag: badge ? `<span class="nbadge" title="${at(t("The spec changed: 5 breaking changes"))}">5</span>` : "" }), prow(0, "users-service", { chev: "closed", mark: "off" }), prow(0, "legacy-billing", { chev: "closed", mark: "off", tag: `<span title="${at(t("Unencrypted"))}">${ic("lock-closed", "sm warnc")}</span>` })].join("");
    const flag = (f) => (marks && f === "n" ? bdg("info sm", t("new")) : marks && f === "c" ? bdg("warn sm", t("changed")) : marks && f === "m" ? bdg("neu sm", t("moved")) : f === "d" ? `<span class="dep">${t("deprecated")}</span>` : "");
    const rows = [
      prow(0, API, { chev: "open", mark: "on", meta: `<span class="who">${wsIcon()}${WS}</span>` }),
      `<div class="m-row envrow" role="treeitem" style="padding-inline-start: calc(var(--by-space-inline-sm) + 1 * var(--by-space-4))"><span class="sp"></span><span class="nssel esel ${env(e).tone}" role="combobox" aria-label="${t("Environment")}">${envDot(e)}<span class="t">${t(env(e).name)}</span>${env(e).prot ? ic("shield", "sm") : ""}${ic("chevron-down", "sm")}</span></div>`,
      prow(1, synced ? t("Spec v{n} · {a} ago", { n: 8, a: "12 min" }) : t("Spec v{n} · {a} ago", { n: 7, a: "4 min" }), { icon: "book-open", sel: sel === "overview", meta: `<button class="b ib xs" aria-label="${t("Sync now")}" title="${t("Sync now")}">${ic("arrow-clockwise", "sm")}</button>` }),
      prow(1, t("Favourites"), { chev: "open", icon: "star" }),
      ep(2, "POST", "/payments", { sel: false, meta: '<span class="muted">2</span>' }),
      prow(1, t("Recent"), { chev: "closed", icon: "history" }),
    ];
    if (first) {
      rows.splice(2, 4, prow(1, t("Reading the spec…"), { icon: "arrow-clockwise", sel: true }));
      rows.push(prow(0, "users-service", { chev: "closed", mark: "off" }), prow(0, "legacy-billing", { chev: "closed", mark: "off", tag: `<span title="${at(t("Unencrypted"))}">${ic("lock-closed", "sm warnc")}</span>` }));
      return rows.join("");
    }
    for (const [tag, eps] of TAGS) {
      if (!marks && eps.every((x) => x[4] === "n")) continue;
      const isOpen = open.includes(tag);
      rows.push(prow(1, tag, { chev: isOpen ? "open" : "closed", icon: "folder", meta: `<span class="muted">${eps.filter((x) => marks || x[4] !== "n").length}</span>` }));
      if (!isOpen) continue;
      for (const [m, p, , , f] of eps) {
        if (!marks && f === "n") continue;
        if (marks && f === "g") continue;
        const p2 = !marks && f === "m" ? "/v1/users/{userId}" : p;
        const key = `${m} ${p.replace(/\{\w+\}/g, "{}")}`;
        const mine = MINE[key] ?? [];
        const id = key === "POST /payments" ? "ep-payments" : key === "GET /payments/{}" ? "ep-get" : key;
        rows.push(ep(2, m, p2, { chev: mine.length ? (id === "ep-payments" ? "open" : "closed") : null, sel: sel === id, tag: flag(f), dim: f === "d" }));
        if (id === "ep-payments") {
          mine.forEach((n, i) => rows.push(req(3, n, { sel: (i === 0 && sel === "card") || (i === 1 && sel === "bank"), tag: marks && i === 0 ? `<span class="mk2 warn" title="${at(t("2 fields no longer fit the spec"))}">${ic("warning", "sm")}</span>` : "" })));
          rows.push(prow(3, t("Samples"), { icon: "people-queue", sel: sel === "samples", meta: '<span class="muted">3</span>' }));
        }
      }
    }
    rows.push(prow(1, t("Folders"), { chev: "open", icon: "folder" }), prow(2, t("Checkout flow"), { chev: "closed", icon: "folder", meta: '<span class="muted">3</span>' }));
    rows.push(prow(1, t("Not in the spec"), { chev: sel === "notin" ? "open" : "closed", icon: "warning", meta: `<span class="muted">${marks ? 3 : 2}</span>` }));
    if (sel === "notin") NOT_IN_SPEC.concat(marks ? [["DELETE", "/accounts/{accountId}", "Close test account"]] : []).forEach(([m, p, n], i) => rows.push(prow(2, n, { m, sel: i === 2 })));
    rows.push(prow(0, "users-service", { chev: "closed", mark: "off" }), prow(0, "legacy-billing", { chev: "closed", mark: "off", tag: `<span title="${at(t("Unencrypted"))}">${ic("lock-closed", "sm warnc")}</span>` }));
    return rows.join("");
  }
  function pane(o = {}) {
    return `<aside class="m-pane layer anchor" aria-label="${t("API client connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">${t("API client")}</div><div class="s">${t("{n} APIs · {c} connected", { n: 3, c: o.connected === false ? 0 : 1 })}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in${o.q ? " val focus" : ""}">${ic("search")}<span class="t">${o.q ?? t("Search endpoints and requests")}</span>${o.q ? "" : kbd("Ctrl+P")}</div></div>
      <div class="m-tree" role="tree">${o.html ?? tree(o)}</div>
    </aside>`;
  }
  const content = (inner) => `<main class="m-content layer">${inner}</main>`;
  const TABS = () => ({
    card: { title: "Card payment, 10 EUR", env: "staging" },
    cardp: { title: "Card payment, 10 EUR", env: "prod" },
    bank: { title: "Bank transfer, 250 EUR", env: "staging" },
    get: { title: "GET /payments/{paymentId}", env: "staging", preview: true },
    user: { title: "Bob's user", env: "staging" },
    overview: { title: API, icon: "book-open" },
    docs: { title: t("Docs · {a}", { a: API }), icon: "book-open" },
    changes: { title: t("Changes · {a}", { a: API }), icon: "history" },
    drift: { title: t("Drift · {a}", { a: API }), icon: "flash" },
    samples: { title: t("Samples · POST /payments"), icon: "people-queue" },
    history: { title: t("History · {a}", { a: API }), icon: "history" },
    cleanup: { title: t("Clean up · {a}", { a: API }), icon: "delete" },
    folder: { title: t("Checkout flow"), icon: "folder" },
    old: { title: "Old charge", env: "staging" },
    close: { title: "Close test account", env: "staging" },
    del: { title: "Delete test user", env: "prod" },
    other: { title: "Receipt", env: "staging" },
    shared: { title: "Refund half", env: "staging" },
  });
  // One frame: the title area with its tabs, rail, pane, the page, the status bar, and overlays.
  const frame = ({ user = "carol", tab = "card", page, overlay = "", state = "Connected", paneOpts = {}, tabs = ["card", "get"], e = "staging", dirty = false, tabTitle = "" }) => {
    const all = TABS();
    const list = [...new Set([...tabs, tab])].map((k) => ({ ...all[k], ...(all[k].env ? { env: k === tab ? e : all[k].env } : {}), sel: k === tab, dirty: k === tab && dirty, ...(k === tab && tabTitle ? { title: tabTitle, preview: false } : {}) }));
    return `<div class="mc" data-frame lang="${LANG}">${titleArea(list, user)}<div class="m-body">${rail()}${pane({ e, ...paneOpts })}${content(page)}</div>${statusBar(user, state, e, paneOpts.synced ? 8 : 7)}${overlay}</div>`;
  };
