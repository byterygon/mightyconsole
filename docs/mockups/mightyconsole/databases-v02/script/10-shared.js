  // ---------- v0.2 (TSK-65): shared pieces. The v0.1 parts above are used as they are (approved in #506) ----------
  // Deterministic noise for the made-up series, so every build draws the same frame.
  const rnd = (i, s = 1) => { const x = Math.sin(i * 12.9898 + s * 78.233) * 43758.5453; return x - Math.floor(x); };
  // A row of the pane: the schema of orders-prod with the v0.2 entries (DOC-33 §2). Tables with a geometry column carry the globe.
  const TABLES2 = [["customers", 48210], ["delivery_zones", 2418, "geo"], ["order_items", 3911020], ["orders", 1204551], ["payments", 1198003], ["products", 18220], ["refunds", 21877], ["stores", 412, "geo"]];
  const MAP_SOURCES = [{ name: "tiles-internal", owner: "Shared", via: "jump-prod" }];
  const geoTag = () => `<span class="geo" title="${at(t("Has a geometry column"))}">${ic("globe", "sm")}</span>`;
  function tree2({ sel = "", long = false, mapSources = MAP_SOURCES, failed = false, every } = {}) {
    const c0 = conn("orders-prod");
    const rows = [prow(0, c0.name, { chev: "open", mark: "on", meta: ownerMeta(c0.owner), title: c0.name }), refreshRow({ failed, every })];
    rows.push(prow(1, t("Performance"), { icon: "flash", sel: sel === "perf" }));
    rows.push(prow(1, "public", { chev: "open", icon: "folder", meta: `<span class="muted">${TABLES2.length + 2}</span>`, sel: sel === "public" }));
    rows.push(prow(2, t("Tables"), { chev: "open", icon: "column-triple", meta: `<span class="muted">${TABLES2.length}</span>` }));
    for (const [tn, n, geo] of TABLES2) {
      const name = long && tn === "delivery_zones" ? "delivery_zones_eu_west_1_production_replica_reporting_readonly_2026_archive" : tn;
      rows.push(prow(3, name, { chev: "closed", icon: "list", sel: sel === tn, title: `public.${name}`, tag: geo ? geoTag() : "", meta: `<span class="muted" title="${at(t("About {n} rows", { n: nf(n) }))}">${n >= 1e6 ? nf(n / 1e6, 1) + " M" : n >= 1e3 ? nf(Math.round(n / 1e3)) + " k" : nf(n)}</span>` }));
    }
    rows.push(prow(2, t("Views"), { chev: "closed", icon: "eye", meta: '<span class="muted">2</span>' }));
    rows.push(prow(1, "billing", { chev: "closed", icon: "folder", meta: '<span class="muted">4</span>' }), prow(1, "audit", { chev: "closed", icon: "folder", meta: `<span class="muted">${nf(412)}</span>`, sel: sel === "audit" }));
    rows.push(...CONNS.filter((c) => c.name !== "orders-prod").map((c) => closedConn(c)));
    if (mapSources.length) {
      rows.push(`<div class="xgrp" role="presentation">${t("Map sources")}<span class="n">${mapSources.length}</span></div>`);
      rows.push(...mapSources.map((m) => prow(0, m.name, { icon: "globe", meta: ownerMeta(m.owner), title: m.name, sel: sel === m.name })));
    }
    return rows.join("");
  }
  const pane2 = (o = {}) => ({ html: tree2(o), ...(o.pane ?? {}) });

  // The header's auto refresh (apps/mightyconsole/AGENTS.md): when it was read, the interval, Refresh; a failure keeps the data.
  const arCtl = ({ when = "10:42:05", every = "Off", failed = false } = {}) => `<span class="xar${failed ? " bad" : ""}" role="status">${failed ? ic("warning", "sm") : ""}${failed ? t("Unable to update, showing {time}", { time: when }) : t("Updated {time}", { time: when })}</span><span class="ar-sel" title="${at(t("Refresh every"))}">${t(every)}${ic("chevron-down", "sm")}</span><button class="b ib" aria-label="${t("Refresh")}" title="${t("Refresh")}">${ic("arrow-clockwise")}</button>`;
  const head2 = (title, sub, actions = "", badge = "") => `<div class="pg-head"><div class="pg-titles" style="min-width: 0"><h1 class="pg-title" style="display: flex; align-items: center; gap: var(--by-space-inline-sm); min-width: 0"><span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${title}</span>${badge}</h1><p class="pg-sub" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis">${sub}</p></div><div class="pg-actions" style="display: flex; align-items: center; gap: var(--by-space-inline-sm); flex-shrink: 0">${actions}</div></div>`;
  const stabs2 = (items, sel) => `<div class="stabs" role="tablist">${items.map(([k, label, n]) => `<div class="stab${k === sel ? " sel" : ""}" role="tab" aria-selected="${k === sel}">${label}${n !== undefined ? ` <span class="n">${n}</span>` : ""}</div>`).join("")}</div>`;
  // A menu placed in frame coordinates. items: [icon, label, { kbd, danger, dis, why, sep, hi }]
  const menu2 = (x, y, items, w = 260) => `<div class="menu" role="menu" style="left: ${x}px; top: ${y}px; min-width: ${w}px">${items.map((it) => (it === "-" ? '<div class="ms" role="separator"></div>' : typeof it === "string" ? `<div class="mh">${it}</div>` : `<div class="mi${it[2]?.danger ? " danger" : ""}${it[2]?.hi ? " hi" : ""}" role="menuitem"${it[2]?.dis ? ` aria-disabled="true" style="opacity: 0.5" title="${at(it[2].why ?? "")}"` : ""}>${it[0] ? ic(it[0]) : '<span style="width: 20px"></span>'}<span>${it[1]}</span>${it[2]?.kbd ? `<span class="d">${it[2].kbd}</span>` : it[2]?.d ? `<span class="d">${it[2].d}</span>` : ""}</div>`)).join("")}</div>`;
  const tblH = (cols) => `<colgroup>${cols.map((c) => `<col${c[1] ? ` style="width: ${c[1]}px"` : ""}>`).join("")}</colgroup><thead><tr>${cols.map((c) => `<th${c[2] ? ` class="${c[2]}"` : ""}>${c[0]}</th>`).join("")}</tr></thead>`;
  const rowMore = () => `<td class="ra"><button class="b ib sm" aria-label="${t("More")}">${ic("more-horizontal")}</button></td>`;
  const bigState = (icon, head, text, acts = "") => `<div class="empty-state">${icon.startsWith("<") ? icon : ic(icon, "es-ic")}<b>${head}</b>${text ? `<span class="muted" style="max-width: 560px; text-align: center">${text}</span>` : ""}${acts ? `<div style="display: flex; gap: var(--by-space-inline-md)">${acts}</div>` : ""}</div>`;
  const skel = (w, h = 12) => `<span class="skr" style="display: block; width: ${w}${typeof w === "number" ? "px" : ""}; height: ${h}px"></span>`;
  // A tab whose page is the Databases tool's: the mark and the title.
  const tabsOf = (title, more = []) => [{ title: t("Query 1 · {c}", { c: "orders-prod" }) }, ...more, { title, sel: true }];

  // ---------- Charts: the Byterygon Chart (SVG), chart colours, a dash and a marker per series ----------
  const DASH = ["", "6 3", "2 3", "8 3 2 3"];
  const marker = (k, x, y, cls) => (k === 0 ? `<circle class="${cls}" cx="${x}" cy="${y}" r="3"/>` : k === 1 ? `<rect class="${cls}" x="${x - 3}" y="${y - 3}" width="6" height="6"/>` : k === 2 ? `<path class="${cls}" d="M${x} ${y - 3.5}L${x + 3.5} ${y + 3}L${x - 3.5} ${y + 3}Z"/>` : `<path class="${cls}" d="M${x} ${y - 4}L${x + 4} ${y}L${x} ${y + 4}L${x - 4} ${y}Z"/>`);
  const legend = (names) => `<div class="xleg">${names.map((n, i) => `<span><svg aria-hidden="true"><path class="s${i + 1}" d="M0 5H24" stroke-dasharray="${DASH[i]}"/>${marker(i, 12, 5, `m m${i + 1}`)}</svg>${n}</span>`).join("")}</div>`;
  // series: arrays of values; kind line | area | bar. ymax and yfmt name the axis; xl the labels under it.
  function chart({ w = 480, h = 200, series, ymax, yfmt = (v) => nf(v), xl = [], kind = "line", every = 4, unit = "", cursor = -1 }) {
    const L = 52, R = 8, T = 8, B = 22, iw = w - L - R, ih = h - T - B, n = series[0].length;
    const X = (i) => L + (kind === "bar" ? (i + 0.5) * (iw / n) : (i * iw) / (n - 1)), Y = (v) => T + ih - (v / ymax) * ih;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ymax * f);
    let g = `<g class="ax">${ticks.map((v, i) => `<line ${i ? "" : 'class="base" '}x1="${L}" x2="${w - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end">${yfmt(v)}</text>`).join("")}${xl.map(([i, s]) => `<text x="${X(i)}" y="${h - 6}" text-anchor="middle">${s}</text>`).join("")}${unit ? `<text x="${L}" y="${T - 0}" dy="-2" text-anchor="start">${unit}</text>` : ""}</g>`;
    series.forEach((s, k) => {
      if (kind === "bar") {
        const bw = iw / n / series.length - 2;
        g += s.map((v, i) => `<rect class="f${k + 1}" x="${L + i * (iw / n) + 1 + k * (bw + 1)}" y="${Y(v)}" width="${bw}" height="${T + ih - Y(v)}" ${k ? `fill-opacity="${1 - k * 0.3}"` : ""}/>`).join("");
        return;
      }
      const d = s.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join("");
      if (kind === "area") g += `<path class="ar f${k + 1}" d="${d}L${X(n - 1)} ${T + ih}L${X(0)} ${T + ih}Z"/>`;
      g += `<path class="s s${k + 1}" d="${d}" stroke-dasharray="${DASH[k]}"/>`;
      g += s.map((v, i) => (i % every === 0 || i === n - 1 ? marker(k, X(i), Y(v), `f${k + 1}`) : "")).join("");
    });
    if (cursor >= 0) g += `<line class="cur" x1="${X(cursor)}" x2="${X(cursor)}" y1="${T}" y2="${T + ih}"/>`;
    return `<svg class="xch" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${t("Chart")}">${g}</svg>`;
  }
  const series = (n, base, amp, s, trend = 0) => Array.from({ length: n }, (_, i) => Math.max(0, base + trend * i + amp * (rnd(i, s) - 0.5) + amp * 0.4 * Math.sin(i / 3 + s)));
