  // ---------- Shell (as the running app draws it; the API client mockup's, with Databases selected) ----------
  function titleArea(tabs, acct) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="${t("Expand the tool list")}">${ic("panel-left-contract")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((x) => `<div class="m-tab${x.sel ? " sel" : ""}${x.preview ? " pv" : ""}" role="tab">${x.icon ? ic(x.icon, "sm") : mk("db", "sm")}<span>${x.title}</span>${x.dirty ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">${t("Search commands")}</span>${kbd("Ctrl+K")}</button>
      <button class="b ib" aria-label="${t("Settings")}">${ic("settings")}</button>
      <button class="b ib" aria-label="${t("Help")}">${ic("question-circle")}</button>
      <button class="acct" aria-label="Account: ${P[acct].n}">${P[acct].i}</button>
    </header>`;
  }
  function statusBar(user, state, c) {
    const on = state === "Connected";
    return `<footer class="m-status">
      <span class="it fg">${mk("db", "sm")}<span class="tr">${t("Databases")}${c.name ? ` · ${c.name}` : ""}</span></span>${c.name ? `<span class="it"><span class="dot${on ? "" : " off"}"></span>${t(state)}</span>` : ""}
      ${on && c.name ? `<span class="it">${c.ver} · ${c.db} · ${c.user}${user === "bob" ? ` · <b>${t("read only")}</b>` : ""}</span>` : ""}
      <span class="flex"></span>
      <span class="it">${ic("person")}${P[user].n} · ${t(ROLE[user])} ${t("in {w}", { w: WS })}</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.2.0</span>
    </footer>`;
  }
  const rail = () => `<nav class="m-rail" aria-label="Tools">${CATS.map((c) => TOOLS.filter((x) => x.cat === c).map((x) => `<div class="m-nav-item${x.id === "db" ? " sel" : ""}" title="${x.label}"><span class="markbox">${mk(x.id)}</span></div>`).join("")).join('<div class="m-nav-sep"></div>')}</nav>`;

  // ---------- The pane: each connection a profile; under an open one, the schema browser ----------
  const prow = (d, label, o = {}) => `<div class="m-row${o.sel ? " sel" : ""}${o.err ? " err" : ""}${o.cls ? " " + o.cls : ""}" role="treeitem" style="padding-inline-start: calc(var(--by-space-inline-sm) + ${d} * var(--by-space-4))"${o.title ? ` title="${at(o.title)}"` : ""}>${o.chev ? ic(o.chev === "open" ? "chevron-down" : "chevron-right", "chev") : '<span class="sp"></span>'}${o.mark ? `<span class="markbox">${mk("db", "sm")}${o.mark === "on" ? '<span class="pd"></span>' : o.mark === "err" ? '<span class="pd off" style="background: var(--by-color-status-danger-fg)"></span>' : '<span class="pd off"></span>'}</span>` : o.icon ? ic(o.icon, `ri${o.icls ? " " + o.icls : ""}`, o.filled) : ""}<span class="rl${o.mono ? " mono" : ""}">${label}</span>${o.tag ?? ""}${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div>`;
  const unenc = () => `<span title="${at(t("Unencrypted"))}">${ic("lock-closed", "sm warnc")}</span>`;
  const ownerMeta = (o) => (o === "Personal" ? `<span class="who">${ic("person", "sm")}</span>` : o === "Shared" ? `<span class="who">${ic("globe", "sm")}</span>` : `<span class="who">${wsIcon()}${o}</span>`);
  const closedConn = (c, o = {}) => prow(0, c.name, { chev: "closed", mark: o.mark ?? "off", tag: c.tls ? "" : unenc(), meta: ownerMeta(c.owner), title: c.name, sel: o.sel, err: o.err });
  // The schema's refresh row: when it was read, the auto refresh interval (Off by default), Refresh (Open question 5).
  const refreshRow = (o = {}) => `<div class="m-row refresh" role="presentation" style="padding-inline-start: calc(var(--by-space-inline-sm) + 1 * var(--by-space-4))"><span class="sp"></span>${o.failed ? ic("warning", "ri warnc") : ""}<span class="rl">${o.failed ? t("Unable to update, showing {time}", { time: "10:38" }) : t("Updated {time}", { time: o.at ?? t("2 min ago") })}</span><span class="ar-sel" title="${at(t("Refresh every"))}">${t(o.every ?? "Off")}${ic("chevron-down", "sm")}</span><button class="b ib xs" aria-label="${t("Refresh")}" title="${t("Refresh")}">${ic("arrow-clockwise", "sm")}</button></div>`;
  // sel: the selected row; open: the schemas and tables shown open.
  function tree({ sel = "", open = ["public", "public/tables", "orders"], connected = true, empty = false, loading = false, refresh = {}, conns = CONNS, first = "orders-prod", firstErr = false, long = false } = {}) {
    const c0 = conn(first) ?? { name: first, owner: WS, tls: "x" };
    const others = conns.filter((c) => c.name !== first);
    if (!connected) return [closedConn(c0, { mark: firstErr ? "err" : "off", sel: sel === "conn", err: firstErr }), ...others.map((c) => closedConn(c))].join("");
    const rows = [prow(0, c0.name, { chev: "open", mark: "on", meta: ownerMeta(c0.owner), title: c0.name, tag: c0.tls ? "" : unenc() }), refreshRow(refresh)];
    if (loading) {
      rows.push(...[0, 1, 2].map((i) => `<div class="m-row" style="padding-inline-start: calc(var(--by-space-inline-sm) + 1 * var(--by-space-4))"><span class="sp"></span><span class="skr" style="width: ${[120, 96, 140][i]}px"></span></div>`));
    } else if (empty) {
      rows.push(prow(1, "public", { chev: "open", icon: "folder", meta: '<span class="muted">0</span>' }), prow(2, t("No tables in {s}", { s: "public" }), { cls: "none" }));
    } else {
      for (const [s, tables, views] of SCHEMAS) {
        const so = open.includes(s);
        rows.push(prow(1, s, { chev: so ? "open" : "closed", icon: "folder", meta: `<span class="muted">${tables.length + views.length}</span>`, sel: sel === s }));
        if (!so) continue;
        const to = open.includes(`${s}/tables`);
        rows.push(prow(2, t("Tables"), { chev: to ? "open" : "closed", icon: "column-triple", meta: `<span class="muted">${tables.length}</span>` }));
        if (to) for (const [tn, n, cols] of tables) {
          const name = long && tn === "orders" ? LONG.replace(/-/g, "_") : tn;
          const isOpen = open.includes(tn) && cols;
          rows.push(prow(3, name, { chev: cols ? (isOpen ? "open" : "closed") : "closed", icon: "list", sel: sel === tn, title: `${s}.${name}`, meta: `<span class="muted" title="${at(t("About {n} rows", { n: nf(n) }))}">${n >= 1e6 ? nf(n / 1e6, 1) + " M" : n >= 1e3 ? nf(Math.round(n / 1e3)) + " k" : nf(n)}</span>` }));
          if (isOpen) for (const [cn, ty, key] of cols) rows.push(prow(4, cn, { icon: key === "pk" ? "key" : "subtract", icls: key === "pk" ? "pkey" : "", mono: false, tag: `<span class="ty">${ty}</span>`, title: key === "pk" ? t("Primary key") : key === "fk" ? t("References {t}", { t: "public.customers" }) : "" }));
        }
        if (views.length) rows.push(prow(2, t("Views"), { chev: "closed", icon: "eye", meta: `<span class="muted">${views.length}</span>` }));
      }
    }
    rows.push(...others.map((c) => closedConn(c)));
    return rows.join("");
  }
  function pane(o = {}) {
    const n = (o.conns ?? CONNS).length;
    return `<aside class="m-pane layer anchor" aria-label="${t("Databases connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">${t("Databases")}</div><div class="s">${n ? t("{n} connections · {c} connected", { n, c: o.connected === false ? 0 : 1 }) : t("No connections")}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      ${n ? `<div class="m-pane-search"><div class="in${o.q ? " val focus" : ""}">${ic("search")}<span class="t">${o.q ?? t("Filter connections and tables")}</span>${o.q ? "" : kbd("Ctrl+P")}</div></div>` : ""}
      <div class="m-tree" role="tree">${o.html ?? (n ? tree(o) : "")}</div>
    </aside>`;
  }
  const content = (inner) => `<main class="m-content layer">${inner}</main>`;
  // One frame: the title area with its tabs, rail, pane, the page, the status bar, and overlays.
  const frame = ({ user = "carol", page, overlay = "", state = "Connected", paneOpts = {}, tabs = [{ title: t("Query 1 · {c}", { c: "orders-prod" }), sel: true }, { title: t("Query 2 · {c}", { c: "analytics-replica" }) }], c = "orders-prod" }) =>
    `<div class="mc" data-frame lang="${LANG}">${titleArea(tabs, user)}<div class="m-body">${rail()}${pane(paneOpts)}${content(page)}</div>${statusBar(user, state, conn(c) ?? { ...CONNS[0], name: c })}${overlay}</div>`;
