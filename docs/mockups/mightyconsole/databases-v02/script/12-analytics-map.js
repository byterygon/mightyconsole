  // ---------- Analytics on a result (DOC-19 §4): Chart, Profile and Pivot as a panel beside the grid, over the loaded rows ----------
  const SQL_DAILY = ["SELECT date_trunc('day', placed_at)::date AS day, currency,", "       count(*) AS orders, sum(total_cents) AS revenue_cents", "FROM public.orders", "WHERE placed_at >= DATE '2026-11-21'", "GROUP BY 1, 2", "ORDER BY 1, 2;"];
  const DAILY_COLS = [["day", "date", 120], ["currency", "bpchar", 96], ["orders", "int8", 96, "num"], ["revenue_cents", "numeric", 140, "num"]];
  const CUR3 = ["EUR", "GBP", "VND"];
  const REV = CUR3.map((_, k) => series(30, [5.2e6, 2.1e6, 3.4e6][k], [1.6e6, 0.9e6, 1.2e6][k], k + 3, [3e4, 1e4, 4e4][k]));
  const DAILY_ROWS = Array.from({ length: 20 }, (_, i) => { const d = Math.floor(i / 3), k = i % 3; return [`2026-11-${21 + d}`, CUR3[k], String(Math.round(REV[k][d] / 3100)), String(Math.round(REV[k][d]))]; });
  // The result toolbar of v0.2: the status first, then Chart and Map (toggles), Open in, then Copy and Export as in v0.1.
  // compact (a narrow window): the toggles keep their icon, the word moves to the tooltip.
  const tgb = (icon, label, on, dis, why, compact) => `<button class="b subtle sm${on ? " pressed" : ""}${dis ? " dis" : ""}" aria-pressed="${!!on}"${dis ? ` disabled title="${at(why)}"` : compact ? ` title="${at(label)}" aria-label="${at(label)}"` : ""}${on ? ' style="background: var(--by-color-interactive-selected)"' : ""}>${ic(icon, "sm")}${compact ? "" : label}</button>`;
  const resultBar2 = (status, { panel = "", map = false, mapWhy = "", compact = false } = {}) => `<div class="dq-rbar" role="toolbar" aria-label="${t("Result")}"><span class="st" role="status">${status}</span>
    ${tgb("board", t("Chart"), panel === "chart", false, "", compact)}${tgb("column-triple", t("Column profile"), panel === "profile", false, "", compact)}${tgb("table", t("Pivot"), panel === "pivot", false, "", compact)}${tgb("globe", t("Map"), panel === "map", !map, mapWhy || t("No geometry or geography column in this result"), compact)}<span class="vsep"></span>
    <button class="b subtle sm">${ic("open", "sm")}${t("Open in")}${ic("chevron-down", "sm")}</button><button class="b subtle sm">${ic("copy", "sm")}${t("Copy")}</button><button class="b subtle sm">${ic("arrow-download", "sm")}${t("Export…")}</button></div>`;
  const panel = (title, body, foot, w) => `<section class="xpanel" style="${w ? `--xp-w: ${w}px` : ""}" aria-label="${at(title)}"><div class="ph"><b>${title}</b><span class="flex"></span><button class="b ib sm" aria-label="${t("More")}">${ic("more-horizontal")}</button><button class="b ib sm" aria-label="${t("Close")}">${ic("dismiss")}</button></div><div class="pb">${body}</div>${foot ? `<div class="pf">${foot}</div>` : ""}</section>`;
  const loadedNote = (n, partial) => (partial ? `${ic("warning", "sm warnc")}${t("Over the {n} loaded rows. The statement returned more.", { n: nf(n) })}` : t("Over the {n} loaded rows", { n: nf(n) }));
  const opts = (items) => `<div class="xopts">${items.join("")}</div>`;
  const ofield = (label, ctl, full) => `<div class="field${full ? " full" : ""}"><label>${label}</label>${ctl}</div>`;
  function chartPanel({ type = "Line", none = false, w = 560 } = {}) {
    if (none) return panel(t("Chart"), bigState("board", t("Nothing to chart"), t("A chart needs a column of numbers. This result has text and dates only.")), loadedNote(1000), w);
    const body = `${opts([ofield(t("Type"), tg([t("Line"), t("Area"), t("Bar"), t("Scatter")], t(type)), true), ofield(t("X axis"), sel("day")), ofield(t("Series"), sel("currency")), ofield(t("Y axis"), `<span class="chips"><span class="chip">revenue_cents${ic("dismiss")}</span><button class="b subtle sm">${ic("add", "sm")}</button></span>`), ofield(t("Aggregation"), sel(t("Sum")))])}
      ${chart({ w: w - 40, h: 206, series: type === "Bar" ? REV.map((s) => s.slice(0, 10)) : REV, ymax: 8e6, yfmt: (v) => (v ? nf(v / 1e6, 0) + " M" : "0"), xl: type === "Bar" ? [[0, "21 Nov"], [4, "25 Nov"], [9, "30 Nov"]] : [[0, "21 Nov"], [9, "30 Nov"], [19, "10 Dec"], [29, "20 Dec"]], kind: type === "Bar" ? "bar" : "line", every: 5, unit: "revenue_cents" })}
      ${legend(CUR3)}`;
    return panel(t("Chart"), body, `${loadedNote(90)}<span class="flex"></span>${t("Kept with this tab")}`, w);
  }
  function profilePanel({ partial = false, text = false, w = 440 } = {}) {
    const col = text ? "status" : "total_cents";
    const facts = text
      ? [["Rows", nf(partial ? 48000 : 1000)], ["NULL", "0"], ["Distinct", "6"], ["Empty strings", "0"], ["Shortest", "4"], ["Longest", "9"]]
      : [["Rows", nf(partial ? 48000 : 1000)], ["NULL", "0"], ["Distinct", nf(412)], ["Min", "0"], ["Max", nf(980000)], ["Mean", nf(31402)]];
    const top = text ? [["paid", 642], ["pending", 181], ["cancelled", 74], ["refunded", 61], ["failed", 38], ["disputed", 4]] : [["4500", 61], ["9300", 44], ["12900", 40], ["1999", 37], ["7400", 31], ["15800", 30], ["250000", 22], ["980000", 9], ["0", 6], ["31250", 5]];
    const hist = Array.from({ length: 28 }, (_, i) => Math.min(100, Math.round(100 * Math.exp(-i / 5) * (0.7 + 0.3 * rnd(i, 9)))));
    const body = `<div style="display: flex; align-items: center; gap: var(--by-space-inline-sm)">${bdg("neu", text ? "text" : "int8")}<span class="muted">${t("Column {c}", { c: `<span class="mono">${col}</span>` })}</span></div>
      <dl class="xfacts" style="grid-template-columns: max-content 1fr max-content 1fr">${facts.map(([k, v]) => `<dt>${t(k)}</dt><dd class="mono">${v}</dd>`).join("")}</dl>
      ${text ? "" : `<div class="field"><label style="font-weight: var(--by-font-weight-regular); color: var(--by-color-fg-muted)">${t("Histogram")}</label><div class="xhist" role="img" aria-label="${t("Histogram")}">${hist.map((v) => `<span style="height: ${v}%"></span>`).join("")}</div><div class="xhx"><span>0</span><span>490 000</span><span>980 000</span></div></div>`}
      <div class="field"><label style="font-weight: var(--by-font-weight-regular); color: var(--by-color-fg-muted)">${t("Most common values")}</label><div class="xtop">${top.map(([v, n]) => `<span class="v">${v}</span><span><span class="bar" style="display: block; width: ${(n / top[0][1]) * 100}%"></span></span><span class="n">${nf(n)}</span>`).join("")}</div></div>`;
    return panel(t("Profile of {c}", { c: col }), body, loadedNote(partial ? 48000 : 1000, partial), w);
  }
  const PIV = [["paid", [4120, 1802, 2260]], ["pending", [1311, 402, 590]], ["refunded", [380, 122, 40]], ["cancelled", [212, 88, 120]], ["failed", [0, 0, 0]]];
  function pivotPanel({ w = 520 } = {}) {
    const body = `${opts([ofield(t("Rows"), sel("status")), ofield(t("Columns"), sel("currency")), ofield(t("Values"), sel(t("Sum of {c}", { c: "total_cents" })), true)])}
      <table class="xtbl" aria-label="${t("Pivot")}" style="margin-inline: calc(-1 * var(--by-space-inset-md)); width: calc(100% + 2 * var(--by-space-inset-md))">${tblH([["status", 0], ["EUR", 90, "r"], ["GBP", 90, "r"], ["VND", 90, "r"], [t("Total"), 100, "r"]])}<tbody>${PIV.map(([s, v]) => `<tr><td>${s}</td>${v.map((x) => `<td class="r mono">${nf(x * 100)}</td>`).join("")}<td class="r mono"><b>${nf(v.reduce((a, b) => a + b, 0) * 100)}</b></td></tr>`).join("")}</tbody></table>
      <div style="display: flex; align-items: center; gap: var(--by-space-inline-md)"><button class="b">${ic("play", "sm")}${t("Run on the server")}</button>${inf(t("The pivot covers the loaded rows only. Run on the server writes the same GROUP BY into a new query tab, so it covers the whole table."))}</div>`;
    return panel(t("Pivot"), body, loadedNote(1000), w);
  }
  // A result with its panel: the grid keeps its place on the left.
  function resWithPanel(kind, o = {}) {
    const daily = kind === "chart";
    const status = daily ? `${took(90, "212 ms")} ${snap("10:46:20")}` : o.partial ? `${ic("pause", "sm")}${t("Paused at {n} rows", { n: nf(48000) })} ${snap("10:49:15")}` : `${took(1000, "84 ms")} ${snap()}`;
    const p = kind === "chart" ? chartPanel(o) : kind === "profile" ? profilePanel(o) : kind === "pivot" ? pivotPanel(o) : o.panelHtml;
    const g = daily ? grid(DAILY_COLS, DAILY_ROWS, { vs: [0, "60px"] }) : grid(COLS, ROWS, { vs: [0, "36px"], hs: [0, 40], selCell: o.selCell });
    return resultBar2(status, { panel: kind, map: false, mapWhy: o.mapWhy }) + `<div class="xrsplit"><div class="g">${g}</div>${p}</div>`;
  }

  // ---------- Export with Parquet and Arrow (DOC-33 §8: through db.export, Read statements only, 256 MiB) ----------
  function exportDlg2({ fmt = "Parquet", open = false } = {}) {
    const body = `<div class="stmtb">${SQL_READ.slice(0, 3).concat(["…"]).map(sq).join("\n")}</div>
      ${field(t("Format"), sel(fmt))}
      ${open ? `<div class="menu" role="listbox" style="position: relative; min-width: 0; margin-top: calc(-1 * var(--by-space-stack-md))">${["CSV", "TSV", "JSON Lines", "Parquet", "Arrow IPC"].map((f) => `<div class="mi${f === fmt ? " hi" : ""}" role="option">${f === fmt ? ic("checkmark") : '<span style="width: 20px"></span>'}<span>${f}</span><span class="d">${{ CSV: ".csv", TSV: ".tsv", "JSON Lines": ".jsonl", Parquet: t(".parquet · for BI tools"), "Arrow IPC": t(".arrow · for BI tools") }[f]}</span></div>`).join("")}</div>` : ""}
      ${field(`${t("Row limit")} ${inf(t("Empty means every row, up to 256 MiB."))}`, input("", "", t("None")))}
      ${fmt === "Parquet" ? fsx(t("Parquet options"), t("zstd · one file · column types from PostgreSQL"), false) : fmt === "Arrow IPC" ? fsx(t("Arrow options"), t("file format · no compression"), false) : ""}`;
    return `<div class="scrim"></div><div class="dlg sx" role="dialog" aria-label="${t("Export the result")}"><div class="dhd"><h2 class="dt">${t("Export the result")}</h2><p class="dd">${t("Runs the statement again and downloads the result. At most 256 MiB.")}</p></div><div class="dbd">${body}</div><div class="df"><button class="b">${t("Cancel")}</button><button class="b primary">${ic("arrow-download")}${t("Export")}</button></div></div>`;
  }
  // Open in: links built from the person's URL templates (target=_blank, rel=noopener); the server makes no request.
  const openInMenu = (x, y, { none = false } = {}) => `<div class="menu" role="menu" style="left: ${x}px; top: ${y}px; min-width: 320px">${none ? `<div class="help">${t("No BI tools yet. Add a Superset or Metabase link in Settings.")}</div>` : `<div class="mi hi" role="menuitem">${ic("open")}<span>Superset · SQL Lab</span><span class="d">bi.corp.example</span></div><div class="mi" role="menuitem">${ic("open")}<span>Metabase · ${t("New question")}</span><span class="d">metabase.corp.example</span></div><div class="help">${t("Opens a new browser tab. The statement goes in the link, so the BI tool's logs keep it.")}</div>`}<div class="ms"></div><div class="mi" role="menuitem">${ic("settings")}<span>${t("BI tools in Settings…")}</span></div></div>`;
  // Settings › Databases: the BI tools, the person's own preferences (DOC-33 §8). A full page, §4.1.
  function settingsBi({ empty = false, open = false } = {}) {
    const nav = [["settings", "General"], ["window", "Appearance"], ["globe", "Language"], ["plug-connected", "Network"], ["database", "Databases"], ["shield", "Security"], ["info", "About"]];
    const tools = [["Superset · SQL Lab", "https://bi.corp.example/sqllab/?sql={sql}"], ["Metabase · New question", "https://metabase.corp.example/question#{native_query}"]];
    const rows = empty ? `<div class="sr" style="justify-content: center; flex-direction: column; gap: var(--by-space-stack-sm); padding: var(--by-space-inset-xl)"><b>${t("No BI tools added")}</b><span class="muted">${t("Add a BI tool's link to open a result there.")}</span><button class="b">${ic("add")}${t("Add BI tool…")}</button></div>` : tools.map(([n, u], i) => (open && i === 1 ? `<div class="sr col"><div class="row">${ic("open")}<div class="sr-t" style="display: flex; flex-direction: column"><span class="lb">${n}</span></div>${ic("chevron-up")}</div><div style="display: flex; flex-direction: column; gap: var(--by-space-stack-md); padding-inline-start: 36px">${field(t("Name"), input(n))}${field(`${t("URL template")} ${inf(t("Placeholders: {sql}, {database}, {schema}, {table}, each URL-encoded. Only http and https."))}`, input(u, "focus"))}<div style="display: flex; gap: var(--by-space-inline-md)"><button class="b sm">${t("Remove")}</button></div></div></div>` : `<div class="sr">${ic("open")}<div class="sr-t" style="display: flex; flex-direction: column"><span class="lb">${n}</span><span class="val" title="${at(u)}">${u}</span></div>${ic("chevron-down")}</div>`)).join("");
    return `<div class="xset"><nav aria-label="${t("Settings")}">${nav.map(([i, n]) => `<a class="${n === "Databases" ? "sel" : ""}" href="#">${ic(i)}${t(n)}</a>`).join("")}</nav><div class="rf"><h1>${t("Databases")}</h1>
      <div class="grp2"><b>${t("BI tools")}</b>${rows}${empty ? "" : `<div style="margin-top: var(--by-space-stack-sm)"><button class="b">${ic("add")}${t("Add BI tool…")}</button></div>`}</div>
      <p class="xcap">${t("Private to this account. Open in uses them on every result.")}</p></div></div>`;
  }

  // ---------- The map (DOC-19 §5, DOC-33 §8): MapLibre over an offline basemap, the features in chart colours ----------
  const LAND = ["M-20 40 L120 20 L210 60 L260 40 L330 70 L360 140 L300 200 L330 260 L250 300 L200 380 L120 420 L40 380 L-20 300 Z", "M380 -10 L520 10 L640 40 L700 120 L680 220 L720 300 L660 380 L560 420 L470 400 L420 330 L440 250 L380 190 L400 110 Z", "M200 440 L280 420 L330 470 L260 520 L190 500 Z"];
  const ROADS = ["M60 120 C160 150 260 130 420 180 S620 260 700 250", "M150 60 C170 160 210 260 260 380", "M420 40 C450 140 470 240 520 400"];
  const PTS = [[180, 150], [220, 210], [470, 170], [520, 240], [560, 300], [300, 280], [120, 300], [610, 140], [440, 330], [250, 110], [500, 120], [600, 250], [160, 240], [380, 260]];
  // More stores, and the delivery zones as a jittered grid of quads (made up, shaped like a city's zones).
  for (let i = 0; i < 26; i++) PTS.push([Math.round(90 + rnd(i, 21) * 560), Math.round(70 + rnd(i, 22) * 340)]);
  const ZV = Array.from({ length: 7 }, (_, j) => Array.from({ length: 10 }, (_, i) => [180 + i * 64 + (i && i < 9 ? (rnd(i * 7 + j, 31) - 0.5) * 26 : 0), 40 + j * 62 + (j && j < 6 ? (rnd(i * 5 + j, 32) - 0.5) * 22 : 0)]));
  const ZONES = [];
  for (let j = 0; j < 6; j++) for (let i = 0; i < 9; i++) if (rnd(i + j * 9, 33) > 0.12) { const q = [ZV[j][i], ZV[j][i + 1], ZV[j + 1][i + 1], ZV[j + 1][i]]; ZONES.push([`M${q.map((p) => p.map((v) => v.toFixed(0)).join(" ")).join("L")}Z`, (i + 2 * j) % 3, i === 5 && j === 2]); }
  function mapView(o = {}) {
    const { basemap = "pmtiles", feats = "points", sel = 0, popup = true, note = "", state = "", z = "11", tool = true, bmOpen = false, layer = "", vb = "0 0 720 480", popXY = [160, 64] } = o;
    const bmName = { pmtiles: "europe-2026.pmtiles", mbtiles: "osm-eu.mbtiles", source: "tiles-internal", none: t("No basemap") }[basemap];
    const base = basemap === "none"
      ? `<rect width="100%" height="100%" fill="var(--by-color-bg-canvas)"/>${Array.from({ length: 9 }, (_, i) => `<path class="grat" d="M${i * 90} -20 V520"/><path class="grat" d="M-20 ${i * 70} H760"/>`).join("")}`
      : `<rect class="water" width="100%" height="100%"/>${LAND.map((d) => `<path class="land" d="${d}"/>`).join("")}${ROADS.map((d, i) => `<path class="road${i === 0 ? " mj" : ""}" d="${d}"/>`).join("")}`;
    const fx = feats === "points" ? PTS.map(([x, y], i) => `<circle class="pt${i === sel ? " sel" : ""}" cx="${x}" cy="${y}" r="${i === sel ? 7 : 5.5}"/>`).join("") : feats === "zones" ? ZONES.map(([d, k, on]) => `<path class="pg${k ? " k" + k : ""}${on ? " sel" : ""}" d="${d}"/>`).join("") : "";
    const tb = tool ? zoomTool(z, `<button class="b subtle sm${bmOpen ? " pressed" : ""}">${ic("globe", "sm")}${bmName}${ic("chevron-down", "sm")}</button>${layer}`).replace(/<span class="z">([^<]*) %<\/span>/, `<span class="z">${t("Zoom {z}", { z })}</span>`) : "";
    const pop = popup ? (o.popHtml ?? `<div class="xpop" style="left: ${popXY[0]}px; top: ${popXY[1]}px" role="dialog" aria-label="BER-01"><span class="ph2">${ic("list", "sm")}<b>BER-01</b><span class="muted">${t("row {r}", { r: 1 })}</span><span class="flex"></span><button class="b ib sm" aria-label="${t("Close")}">${ic("dismiss")}</button></span><dl class="xfacts"><dt>id</dt><dd>1</dd><dt>code</dt><dd>BER-01</dd><dt>name</dt><dd>Berlin Kreuzberg</dd><dt>opened_at</dt><dd>2021-05-12</dd></dl></div>`) : "";
    const st = state === "nowebgl" ? `<div class="xmapstate">${bigState("globe", t("The map needs WebGL 2"), t("This browser has WebGL turned off or does not support it. The rows stay in the grid."), `<a class="lnk" href="#">${t("Maps in the docs")}</a>`)}</div>`
      : state === "loading" ? `<div class="xmapnote" style="top: auto; bottom: var(--by-space-inset-xl); inset-inline: auto var(--by-space-inset-sm)"><span class="bdg neu"><span class="spin" aria-hidden="true">${ic("arrow-clockwise", "sm")}</span>${t("Loading tiles…")}</span></div>` : "";
    return `<div class="xmap" role="application" aria-label="${t("Map")}"><svg class="base" viewBox="${vb}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${base}${fx}</svg>${tb}${note ? `<div class="xmapnote">${note}</div>` : ""}${pop}<div class="xscale"><span></span>2 km</div><div class="xattr">${basemap === "none" ? t("No basemap · WGS 84 grid") : basemap === "source" ? "© Payments GIS · tiles-internal" : `${bmName} · © OpenStreetMap contributors`}</div>${st}</div>`;
  }
  const SQL_STORES = ["SELECT id, code, name, opened_at, geom", "FROM public.stores", "WHERE country = 'DE';"];
  const STORE_COLS = [["id", "int4", 64, "num"], ["code", "text", 90], ["name", "text", 150], ["opened_at", "date", 110], ["geom", "geometry", 240]];
  const STORE_ROWS = [["1", "BER-01", "Berlin Kreuzberg", "2021-05-12"], ["2", "HAM-01", "Hamburg Altona", "2022-01-20"], ["3", "BER-02", "Berlin Mitte", "2024-03-01"], ["4", "MUC-01", "München Schwabing", "2022-09-14"], ["5", "CGN-01", "Köln Ehrenfeld", "2023-02-02"], ["6", "FRA-01", "Frankfurt Nordend", "2023-06-30"], ["7", "LEI-01", "Leipzig Plagwitz", "2024-11-08"], ["8", "DUS-01", "Düsseldorf Bilk", "2025-04-17"], ["9", "STR-01", "Stuttgart West", "2025-07-01"], ["10", "DRE-01", "Dresden Neustadt", "2026-01-15"]].map((r, i) => [...r, `0101000020E6100000${(4.1e15 + i * 7.3e13).toString(16).toUpperCase()}`]);
  function resMap(o = {}) {
    const status = o.status ?? `${took(o.rows ?? 412, o.ms ?? "38 ms")} ${snap("10:51:02")}`;
    const g = grid(STORE_COLS, STORE_ROWS, { selCell: [0, 0], vs: [0, "40px"] }).replace('<tr><td class="rn">1</td>', '<tr class="hov"><td class="rn">1</td>');
    return resultBar2(status, { panel: "map", map: true, compact: o.compact }) + `<div class="xrsplit"><div class="g" style="flex: 0 0 ${o.gw ?? 520}px">${g}</div>${o.mapHtml ?? mapView(o)}</div>`;
  }
  // The basemap choice: a Popover under the map's basemap button (DOC-33 Open question 8).
  function basemapPop(x, y, { pick = "pmtiles", viewer = false } = {}) {
    const o = (k, head, desc, ctl = "", dis = false) => `<div class="o${pick === k ? " on" : ""}${dis ? " dis" : ""}" role="radio" aria-checked="${pick === k}"><span class="rd"></span><span class="ob"><span>${head}</span>${desc ? `<span class="d">${desc}</span>` : ""}${ctl}</span></div>`;
    return `<div class="xpopover" style="left: ${x}px; top: ${y}px" role="dialog" aria-label="${t("Basemap")}"><b>${t("Basemap")}</b><div class="xbm" role="radiogroup">
      ${o("none", t("None"), t("A plain background with a WGS 84 grid"))}
      ${o("pmtiles", t("A PMTiles file on this computer"), t("Read in this browser. Nothing is uploaded."), `<span style="display: flex; gap: var(--by-space-inline-sm); align-items: center"><span class="in val" style="flex: 1"><span class="t">europe-2026.pmtiles · 3.8 GB</span></span><button class="b sm">${t("Choose file…")}</button></span>`)}
      ${o("mbtiles", t("An MBTiles file on the server"), t("From the basemaps folder of the server's data directory"), `<span class="in val"><span class="t">osm-eu.mbtiles · 2.1 GB</span>${ic("chevron-down", "sm")}</span>`)}
      ${o("source", t("A map source"), viewer ? t("Needs {p} on {c}", { p: "<code>db.read</code>", c: "<b>tiles-internal</b>" }) : t("The organisation's tile server, added as a map source"), `<span class="in val"><span class="t">tiles-internal</span>${ic("chevron-down", "sm")}</span>`, viewer)}
    </div><span class="xcap">${t("Offline files draw without place names.")} ${inf(t("PMTiles and MBTiles files bring tiles but no fonts, so labels are not drawn. A map source with its own fonts shows them."))}</span></div>`;
  }
  function tableMapPage(o = {}) {
    const actions = arCtl({ every: "Off", failed: o.failed, when: o.failed ? "10:38" : "10:42:05" }) + `<button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button>`;
    const name = o.long ? "delivery_zones_eu_west_1_production_replica_reporting_readonly_2026_archive" : "delivery_zones";
    const pop = o.loaded
      ? `<div class="xpop" style="left: 620px; top: 190px" role="dialog" aria-label="1182"><span class="ph2">${ic("list", "sm")}<b>id 1182</b><span class="flex"></span><button class="b ib sm" aria-label="${t("Close")}">${ic("dismiss")}</button></span><dl class="xfacts"><dt>id</dt><dd>1182</dd><dt>zone_code</dt><dd>BER-MITTE-3</dd><dt>store_id</dt><dd>3</dd><dt>fee_cents</dt><dd>290</dd><dt>active</dt><dd>true</dd><dt>updated_at</dt><dd>2026-12-02 08:14+00</dd></dl><span style="display: flex; gap: var(--by-space-inline-sm)"><button class="b sm">${ic("play", "sm")}${t("Query this row")}</button></span></div>`
      : `<div class="xpop" style="left: 620px; top: 190px" role="dialog" aria-label="1182"><span class="ph2">${ic("list", "sm")}<b>id 1182</b><span class="flex"></span><button class="b ib sm" aria-label="${t("Close")}">${ic("dismiss")}</button></span><span class="muted">${t("Only the key and the shape travel with the tiles.")}</span><span><button class="b sm">${t("Load the other columns")}</button></span></div>`;
    const map = mapView({ feats: "zones", vb: "-40 -40 1060 640", basemap: o.basemap ?? "mbtiles", popHtml: pop, popup: !o.noPop, note: o.note, state: o.state, z: "12", layer: `<span class="vsep"></span>${tg([t("Map"), t("List")], t("Map"))}`, bmOpen: o.bmOpen });
    return `<div class="dq">${head2(t("Map of {t}", { t: name }), `<b>orders-prod</b> · <span class="mono">public.${name}.geom</span> · MultiPolygon · EPSG:4326 · ${t("{n} rows", { n: nf(2418) })}`, actions)}<div class="xreg">${map}</div></div>`;
  }

  // ---------- The map source (DOC-33 §8): a profile of the Databases tool's map kind, with a line in the connection tree ----------
  function mapSheet(v = "add") {
    const edit = !["add", "xyz", "mapbox", "long"].includes(v);
    const name = v === "long" ? "tiles-internal-eu-west-1-production-vector-basemap-with-hillshading-and-labels" : "tiles-internal";
    const title = edit ? t("Edit {n}", { n: name }) : t("Add map source");
    const urlVal = v === "mapbox" ? "mapbox://styles/payments/basic" : v === "lost" ? "https://tiles-new.corp.example/styles/basic/style.json" : "https://tiles.corp.example/styles/basic/style.json";
    const kind = v === "xyz" ? t("XYZ template") : t("Style URL");
    const addr = v === "xyz"
      ? `${field(t("XYZ template"), input("https://tiles.corp.example/data/osm/{z}/{x}/{y}.pbf"))}<div class="hp" style="grid-template-columns: 1fr 1fr 1fr">${field(t("Tiles"), tg([t("Vector"), t("Raster")], t("Vector")))}${field(t("Tile size"), sel("512"))}${field(t("Zoom"), input("0 – 14"))}</div>`
      : v === "mapbox" ? errField(t("Style URL"), `<div class="in val"><span class="t mono">${urlVal}</span></div>`, t("mapbox:// addresses are not supported. Use the tile server's http or https address.")) : field(`${t("Style URL")} ${inf(t("A MapLibre style JSON. Tile servers such as tileserver-gl and Martin serve one."))}`, input(urlVal, v === "lost" ? "focus" : ""));
    const hdr = (st) => `<div class="xkv"><span class="hd">${t("Header")}</span><span class="hd">${t("Value")} ${bdg("neu sm", t("secret"))}</span><span></span><div class="in val"><span class="t mono">Authorization</span></div>${st === "lost" ? `<div class="lostf"><div class="in"><span class="t">${t("New value")}</span></div></div>` : st === "typed" ? '<div class="in val"><span class="t">••••••••••••••••</span></div>' : `<div class="wo">${ic("lock-closed")}<span><b>${t("Set")}</b> · ${t("Set by {who} on {when}", { who: P.alice.n, when: "4 Dec" })}</span><span class="flex"></span><button class="b sm">${t("Replace…")}</button></div>`}<button class="b ib sm" aria-label="${t("Remove")}">${ic("delete")}</button><div class="in"><span class="t">${t("Header")}</span></div><div class="in"><span class="t">${t("Value")}</span></div><span></span></div>`;
    const hdrOpen = ["add", "secret", "lost"].includes(v);
    const originsOpen = v === "testfail";
    const via = v === "add" || v === "long" ? "This server" : "jump-prod";
    const sections = `${fsx(t("Additional origins"), originsOpen ? "fonts.corp.example" : t("None"), originsOpen, `${field(`${t("Origins")} ${inf(t("Only when the style loads fonts, sprites or tiles from another host. Each is fetched by the server under the same rules."))}`, area("https://fonts.corp.example", "", true))}`)}
      ${fsx(t("Request headers"), t("{n} secret", { n: 1 }), hdrOpen, hdr(v === "add" ? "typed" : v === "lost" ? "lost" : "set"))}
      ${fsx(t("Security (TLS)"), t("On · system CAs"), false)}
      ${fsx(t("Reached from"), via === "This server" ? t("This server") : t("{h}, SSH host", { h: via }), via !== "This server" && v !== "lost", `${field(t("Reached from"), sel(`${ic("window-console", "sm")} ${via} · ${t("SSH host")}`))}<div class="xpath">${t("This server")} → <b>jump-prod</b> → <span class="mono">tiles.corp.example:443</span></div>`)}
      ${fsx(t("Display"), t("Attribution from the style · centre 52.52, 13.40 · zoom 11"), false)}`;
    const lost = v === "lost" ? al("warn", "warning", t("Saving removes the stored {keys}", { keys: t("header values") }), t("This source now points at another server. Enter the values again before saving to keep them.")) : "";
    const test = v === "testok" ? al("ok", "checkmark-circle", t("The map source works"), t("Fetched the style, 1 tile and the fonts. Every address in the style is allowed."))
      : v === "testfail" ? al("bad", "error-circle", t("The style uses a host that is not allowed"), t("{h} serves the fonts. Add it to Additional origins, or the map draws without labels.", { h: '<span class="mono">fonts.corp.example</span>' })) : "";
    const body = `${lost}${test}${field(t("Name"), input(name))}${field(t("Owner"), sel(`${ic("globe", "sm")} ${t("Shared")}`))}
      ${field(t("Address"), radios([t("Style URL"), t("TileJSON URL"), t("XYZ template")], kind))}${addr}${sections}`;
    return `<div class="scrim"></div><aside class="drw" role="dialog" aria-label="${at(title)}"><div class="sheet-h"><div class="tt" style="flex: 1; min-width: 0"><h2 style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis">${ic("globe", "sm")} ${title}</h2><p>${t("Tiles are fetched by the server. Only GET, at most 4 MiB each.")}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${body}</div>
      <div class="sheet-f"><button class="b" style="margin-inline-end: auto">${ic("plug-connected")}${t("Test map source")}</button><button class="b">${t("Cancel")}</button><button class="b primary">${t("Save")}</button></div></aside>`;
  }
