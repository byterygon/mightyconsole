  // ---------- Page parts (the approved Docker frames' page head, bars, tables and footers) ----------
  const head = (title, sub, actions = "") => `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${title}</h2><p class="pg-sub">${sub}</p></div><div class="pg-actions">${actions}</div></div>`;
  const liveTag = (on = true, word = "Paused") => `<span class="live"><span class="dot${on ? "" : " off"}"></span>${t(on ? "Live" : word)}</span>`;
  const stg = (s) => `<span class="stg ${{ running: "run", restarting: "restart" }[s] ?? ""}">${t({ running: "Running", restarting: "Restarting", exited: "Exited" }[s])}</span>`;
  const meter = (p, label) => { const tone = p >= 90 ? "bad" : p >= 75 ? "warn" : "ok"; return `<span class="meter" role="meter" aria-valuenow="${p}" aria-valuemin="0" aria-valuemax="100" aria-label="${at(label)}"><span class="bar"><span class="fill ${tone}" style="width: ${Math.min(p, 100)}%"></span></span><span class="pct${tone === "ok" ? "" : " ph-" + tone}">${p}%</span></span>`; };
  const pc = (v) => (v == null ? "—" : `${nf(v, 1)} %`);
  const mib = (m) => (m == null ? "—" : m >= 1024 ? `${nf(m / 1024, 1)} GiB` : `${m >= 100 ? nf(m) : nf(m, 1)} MiB`);
  const rate = (k) => (k == null ? "—" : k === 0 ? "0 B/s" : k >= 1000 ? `${nf(k / 1000, 1)} MB/s` : `${nf(k)} kB/s`);
  const io = (a, b) => `<span class="nv">${rate(a)}</span> <span class="muted">/</span> <span class="nv">${rate(b)}</span>`;
  const more = `<button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button>`;
  const es = (icon, title, text, actions = "") => `<div class="empty-state">${ic(icon, "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${title}</h2><p class="pg-sub" style="white-space: normal; max-width: 600px; text-align: center">${text}</p><div style="display: flex; gap: var(--by-space-inline-md)">${actions}</div></div>`;
  const sk = (w) => `<span class="skel" style="width: ${w}px"></span>`;

  // ---------- Stats (proposal 1): numbers now, no history; one merged stream for the host or one project ----------
  // mode "host": Project column or project groups; mode "project": Service column. o.group, o.sort ("cpu" | "mem"), o.loading, o.stale.
  function statsTable(rows, o = {}) {
    const proj = o.mode === "host" && o.compose !== false;
    const second = o.mode === "project" ? t("Service") : proj && !o.group ? t("Project") : null;
    const sorted = (k) => (o.sort ?? "cpu") === k ? ` class="sorted"` : "";
    const arrow = (k) => ((o.sort ?? "cpu") === k ? ` ${ic("arrow-down", "sm")}` : "");
    const th = `<tr><th>${t("Container")}</th>${second ? `<th>${second}</th>` : ""}<th${sorted("cpu")}>${t("CPU %")}${arrow("cpu")}</th><th${sorted("mem")}>${t("Memory")}${arrow("mem")}</th><th>${t("Of its limit")}</th><th>${t("Network in / out")}</th><th>${t("Block read / write")}</th><th class="r">PIDs</th></tr>`;
    const cell = (v) => (o.loading ? sk(44) : v);
    const tr = (r) => {
      const [name, p, svc, cpu, mem, lim, rx, tx, br, bw, pids, state] = r;
      const lead = `<td>${o.group ? '<span class="ind"></span>' : ""}<span class="lnk mono">${name}</span>${state !== "running" ? ` ${stg(state)}` : ""}</td>${second ? `<td class="muted">${o.mode === "project" ? svc : p || "—"}</td>` : ""}`;
      if (cpu == null && !o.loading) return `<tr>${lead}<td colspan="6" class="muted">${t("No sample: the container is restarting")}</td></tr>`;
      return `<tr${o.stale ? ' class="stale"' : ""}>${lead}<td class="nv">${cell(pc(cpu))}</td><td class="nv">${cell(mib(mem))}</td><td>${o.loading ? sk(120) : lim ? meter(Math.round((mem / lim) * 100), t("Memory")) : `<span class="muted">${t("no limit")}</span>`}</td><td>${cell(io(rx, tx))}</td><td>${cell(io(br, bw))}</td><td class="r nv">${cell(pids)}</td></tr>`;
    };
    // While the first sample is awaited, a group row has no sums to show.
    const sumRow = (cls, label, list, extra = "") => o.loading ? `<tr class="${cls}"><td>${label}</td>${second ? "<td></td>" : ""}<td colspan="6"></td></tr>` : `<tr class="${cls}"><td>${label}</td>${second ? "<td></td>" : ""}<td class="nv">${pc(sum(list, 3))}</td><td class="nv">${mib(sum(list, 4))}</td><td>${extra}</td><td>${io(sum(list, 6), sum(list, 7))}</td><td>${io(sum(list, 8), sum(list, 9))}</td><td class="r nv">${sum(list, 10)}</td></tr>`;
    let body;
    if (o.group) {
      const groups = [...new Set(rows.map((r) => r[1]))];
      body = groups.map((g) => {
        const list = rows.filter((r) => r[1] === g);
        const name = g ? `${ic("chevron-down", "sm")}${ic("stack", "sm")}<span>${g}</span><span class="muted">${list.length === 1 ? t("1 container") : t("{n} containers", { n: list.length })}</span>` : `${ic("chevron-down", "sm")}<span>${t("No project")}</span><span class="muted">${list.length === 1 ? t("1 container") : t("{n} containers", { n: list.length })}</span>`;
        return sumRow("grp", `<span class="gname">${name}</span>`, list) + list.map(tr).join("");
      }).join("");
    } else {
      const key = (o.sort ?? "cpu") === "mem" ? 4 : 3;
      body = [...rows].sort((a, b) => (b[key] ?? -1) - (a[key] ?? -1)).map(tr).join("");
    }
    const foot = o.loading || o.noTotal ? "" : `<tfoot>${sumRow("tot", `<b>${t("Total")}</b> <span class="muted">${t("{n} sampled", { n: rows.filter((r) => r[3] != null).length })}</span>`, rows)}</tfoot>`;
    return `<div class="tbl-wrap"><table class="tbl tight stats" aria-label="${t("Stats")}"><thead>${th}</thead><tbody>${body}</tbody>${foot}</table></div>`;
  }
  const tile = (label, value, subline) => `<div class="tile"><span class="muted">${label}</span><span class="tv">${value}</span><span class="muted">${subline}</span></div>`;
  function tiles(rows, h, o = {}) {
    const cpu = sum(rows, 3), mem = sum(rows, 4);
    const running = rows.filter((r) => r[11] === "running").length;
    return `<div class="tiles">${tile(t("CPU"), pc(o.loading ? null : cpu), o.loading ? "" : t("{p} of {n} CPUs", { p: pc(cpu / h.cpus), n: h.cpus }))}${tile(t("Memory"), o.loading ? "—" : mib(mem), o.loading ? "" : t("{p} of {m}", { p: pc((mem / 1024 / 31.3) * 100), m: h.mem }))}${tile(t("Network in"), o.loading ? "—" : rate(sum(rows, 6)), o.loading ? "" : t("out {r}", { r: rate(sum(rows, 7)) }))}${tile(t("Block I/O"), o.loading ? "—" : t("{r} read", { r: rate(sum(rows, 8)) }), o.loading ? "" : t("{r} written", { r: rate(sum(rows, 9)) }))}${tile(t("Containers"), t("{n} running", { n: running }), o.project ? t("{n} restarting", { n: rows.length - running }) : t("{a} restarting · {b} not running", { a: rows.length - running, b: STOPPED.length }))}</div>`;
  }
  const statsBar = (o = {}) => `<div class="pg-bar"><div class="in" style="width: 240px">${ic("search")}<span class="t">${t("Filter by name")}</span></div>${o.mode === "host" && o.compose !== false ? check(t("Group by project"), !!o.group) : ""}<span class="flex"></span><span class="muted">${o.stale ? t("Last sample at {a}", { a: "10:52:14" }) : o.loading ? t("Waiting for the first sample of {n} containers…", { n: 8 }) : t("Sampled at {a} · every {n} s", { a: "10:52:14", n: 2 })}</span></div>`;
  function hostStats(o = {}) {
    const h = HOSTS["build-host"];
    const title = `${t("Stats")} ${o.stale ? liveTag(false, "Stopped") : liveTag()}`;
    const sub = `build-host · ${t("usage now, no history")} · ${t("100 % is one CPU, as docker stats")}`;
    const acts = `<button class="b subtle">${ic("pause")}${t("Pause")}</button><button class="b subtle">${ic("arrow-clockwise")}${t("Refresh")}</button>${more}`;
    const err = o.stale ? `<div style="padding: var(--by-space-stack-sm) var(--by-space-inset-lg) 0">${al("bad", "error-circle", t("Stats stopped: the SSH connection to build-host dropped"), t("Connection reset by peer. Trying again in 5 s; the numbers below are from the last sample."), `<button class="b subtle sm">${t("Retry now")}</button>`)}</div>` : "";
    return `<div class="pg">${head(title, sub, acts)}${statsBar({ mode: "host", ...o })}${err}<div class="pg-region top">${tiles(ST, h, o)}${statsTable(ST, { mode: "host", ...o })}</div>
      <div class="pg-foot"><span>${t("{n} running containers sampled · {s} not running: {list}", { n: 8, s: 3, list: STOPPED.join(", ") })}</span><span class="flex"></span><span class="mono muted">docker.stats.watch</span></div></div>`;
  }

  // ---------- The Compose project tab: Containers, Logs and Stats (new), and the Compose menu ----------
  const PROJECT = {
    shop: { host: "build-host", dir: "/srv/shop", files: "compose.yaml", sub: "5 containers · 4 running · 1 restarting" },
    media: { host: "media-nas", dir: "/volume1/docker/media", files: "docker-compose.yml", sub: "4 containers · 4 running" },
    billing: { host: "legacy-01", dir: "/opt/billing", files: "docker-compose.yml, docker-compose.prod.yml", sub: "3 containers · 3 running" },
    reports: { host: "build-host", dir: "/home/ci/builds/reports", files: "compose.yaml", sub: "2 containers · 2 running" },
  };
  const composeBtn = (open) => `<button class="b${open ? " on" : ""}" aria-haspopup="menu" aria-expanded="${!!open}">${ic("stack")}${t("Compose")}${ic("chevron-down", "sm")}</button>`;
  function projectHead(p, o = {}) {
    const P_ = PROJECT[p];
    const sub = o.down ? `${P_.host} · ${t("down: no container left")} · <span class="mono">${P_.dir}/${P_.files}</span>` : `${P_.host} · ${t(P_.sub)} · <span class="mono">${P_.dir}/${P_.files.split(", ")[0]}</span>${P_.files.includes(",") ? ` ${t("and 1 more file")}` : ""}`;
    return head(`${p} ${bdg("neu", t("Compose project"))}${o.down ? ` ${bdg("neu", t("Down"))}` : ""}`, sub, `<span style="position: relative; display: inline-flex">${composeBtn(o.menu)}${o.menu ?? ""}</span>${more}`);
  }
  const ptabs = (view) => `<div class="stabs" role="tablist">${[["Containers", "5"], ["Logs", ""], ["Stats", ""]].map(([v, n]) => `<span class="stab${v === view ? " sel" : ""}" role="tab">${t(v)}${n ? ` <span class="n">${n}</span>` : ""}</span>`).join("")}</div>`;
  // The Compose menu. reasons: { up, down, clean, start } → why the item is off (DOC-25 §4: off, with the reason).
  function composeMenu(reasons = {}, tip) {
    const mi = (icon, label, why, cls = "") => `<div class="mi${why ? " dis" : ""}${cls ? " " + cls : ""}" role="menuitem"${why ? ` aria-disabled="true" title="${at(why)}"` : ""}>${ic(icon, "sm")}<span>${label}</span>${why ? ic("lock-closed", "sm d") : ""}</div>`;
    return `<div class="menu" role="menu" aria-label="${t("Compose actions for {p}", { p: "shop" })}" style="right: 0; top: calc(100% + 4px); min-width: 260px">
      <div class="mh">${t("Containers")}</div>
      ${mi("play", t("Start all"), reasons.start)}${mi("stop", t("Stop all…"), reasons.start)}${mi("arrow-clockwise", t("Restart all…"), reasons.start)}
      <div class="ms"></div><div class="mh">Compose</div>
      ${mi("arrow-upload", t("Up…"), reasons.up, reasons.up ? "" : "hi")}${mi("arrow-download", t("Down…"), reasons.down)}${mi("delete", t("Clean up…"), reasons.clean, reasons.clean ? "" : "danger")}
      ${tip ? `<div class="tipbox" style="position: static; margin: var(--by-space-stack-xs) var(--by-space-inline-md) var(--by-space-stack-sm); width: auto"><b>${tip[0]}</b><span>${tip[1]}</span></div>` : ""}</div>`;
  }
  function projectStats(o = {}) {
    const rows = ST.filter((r) => r[1] === "shop");
    const h = HOSTS["build-host"];
    return `<div class="pg">${projectHead("shop", o)}${ptabs("Stats")}${statsBar({ mode: "project" })}<div class="pg-region top">${tiles(rows, h, { project: true })}${statsTable(rows, { mode: "project" })}</div>
      <div class="pg-foot"><span>${t("Containers of shop by the label com.docker.compose.project; one that starts later joins the table")}</span><span class="flex"></span><span class="mono muted">docker.stats.watch { project: "shop" }</span></div></div>`;
  }
  // The Containers view of the project, as built (ProjectTab), under the new head.
  const CT = [
    ["shop-api-1", "ghcr.io/acme/shop-api:2.4.1", "running", "Up 3 hours (healthy)", "api"],
    ["shop-api-2", "ghcr.io/acme/shop-api:2.4.1", "running", "Up 3 hours (unhealthy)", "api"],
    ["shop-db-1", "postgres:17.2", "running", "Up 3 hours (healthy)", "db"],
    ["shop-web-1", "nginx:1.27-alpine", "running", "Up 3 hours (healthy)", "web"],
    ["shop-worker-1", "ghcr.io/acme/shop-api:2.4.1", "restarting", "Restarting (1) 12 seconds ago", "worker"],
  ];
  function projectContainers(o = {}) {
    const rows = CT.map((c) => `<tr><td><span class="lnk mono">${c[0]}</span></td><td class="mono muted">${c[1]}</td><td>${stg(c[2])}</td><td class="muted">${c[3]}</td><td class="muted">${c[4]}</td></tr>`).join("");
    return `<div class="pg">${projectHead(o.p ?? "shop", o)}${ptabs("Containers")}<div class="pg-region"><div class="tbl-wrap"><table class="tbl tight" aria-label="${t("Containers")}"><thead><tr><th>${t("Name")}</th><th>${t("Image")}</th><th>${t("State")}</th><th>${t("Status")}</th><th>${t("Service")}</th></tr></thead><tbody>${rows}</tbody></table></div></div>${o.toast ?? ""}</div>`;
  }
  // A project on another host, drawn with its own rows (u-socket, u-nocli).
  function otherProject(p, rows, o = {}) {
    const body = rows.map((c) => `<tr><td><span class="lnk mono">${c[0]}</span></td><td class="mono muted">${c[1]}</td><td>${stg("running")}</td><td class="muted">${c[2]}</td><td class="muted">${c[3]}</td></tr>`).join("");
    return `<div class="pg">${projectHead(p, o)}${ptabs("Containers").replace(">5<", `>${rows.length}<`)}<div class="pg-region"><div class="tbl-wrap"><table class="tbl tight" aria-label="${t("Containers")}"><thead><tr><th>${t("Name")}</th><th>${t("Image")}</th><th>${t("State")}</th><th>${t("Status")}</th><th>${t("Service")}</th></tr></thead><tbody>${body}</tbody></table></div></div></div>`;
  }

  // ---------- A project that is down (proposal 4): remembered, with Up… and Clean up… ----------
  const res = (icon, tone, text, right = "") => `<div>${ic(icon, tone, tone !== "neu" && tone !== "info")}<span>${text}</span><span class="flex"></span>${right ? `<span class="muted">${right}</span>` : ""}</div>`;
  function downPage(o = {}) {
    const result = o.cleaned
      ? `<div class="sub-bar" style="border-bottom: 0"><span class="sec-t">${t("Clean up at {a} · by {u}", { a: "11:04:52", u: P.alice.n })}</span><span class="flex"></span><span class="muted">${t("freed {s}", { s: "1.8 GB" })}</span></div><div class="resl" aria-label="${t("Result")}">
        ${res("checkmark-circle", "ok", t("Removed volumes {v}", { v: '<span class="mono">shop_pgdata, shop_uploads</span>' }), "1.3 GB")}
        ${res("checkmark-circle", "ok", t("Removed images {v}", { v: '<span class="mono">nginx:1.27-alpine, postgres:17.2</span>' }), "486 MB")}
        ${res("info", "neu", t("Kept {i}: {c} uses it", { i: '<span class="mono">ghcr.io/acme/shop-api:2.4.1</span>', c: '<span class="mono">migrate-7f3a</span>' }))}
        ${res("info", "neu", t("Kept network {n}: {c} is attached to it", { n: '<span class="mono">shop_default</span>', c: '<span class="mono">registry-cache</span>' }))}</div>`
      : `<div class="sub-bar" style="border-bottom: 0"><span class="sec-t">${t("Down at {a} · by {u}", { a: "11:02:37", u: P.alice.n })}</span><span class="flex"></span><span class="muted">${t("4.1 s")}</span></div><div class="resl" aria-label="${t("Result")}">
        ${res("checkmark-circle", "ok", t("Stopped and removed 5 containers"), '<span class="mono">shop-web-1, shop-api-1, shop-api-2, shop-db-1, shop-worker-1</span>')}
        ${res("warning", "bad", t("Kept network {n}: {c} is attached to it", { n: '<span class="mono">shop_default</span>', c: '<span class="mono">registry-cache</span>' }), t("Docker refused: network has active endpoints"))}
        ${res("info", "neu", t("Kept volumes {v} and the project's images", { v: '<span class="mono">shop_pgdata, shop_uploads</span>' }), t("Clean up… removes them"))}
        ${res("save", "info", t("Saved where shop came from and the images it used, before removing anything"), `<span class="mono">/srv/shop/compose.yaml</span>`)}</div>`;
    const known = `<dl class="kv" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg) 0"><dt>${t("Working dir")}</dt><dd class="mono">/srv/shop</dd><dt>${t("Files")}</dt><dd class="mono">compose.yaml</dd><dt>${t("Last seen")}</dt><dd>${t("{a} with 5 containers, 4 services", { a: "11:02:33" })}</dd><dt>${t("Saved by")}</dt><dd>${t("Mightyconsole, from the labels com.docker.compose.project.working_dir and config_files")}</dd></dl>`;
    return `<div class="pg">${head(`shop ${bdg("neu", t("Compose project"))} ${bdg("neu", t("Down"))}`, `build-host · ${t("down: no container left")} · <span class="mono">/srv/shop/compose.yaml</span>`, `<button class="b primary">${ic("arrow-upload")}${t("Up…")}</button><button class="b">${ic("delete")}${t("Clean up…")}</button><button class="b subtle">${ic("dismiss")}${t("Forget")}</button>`)}
      ${known}<div class="pg-region" style="margin-top: var(--by-space-stack-md)">${result}</div>${o.toast ?? ""}</div>`;
  }

  // ---------- Up's output (proposal 3): docker compose's own lines, streamed from the SSH command ----------
  const UP_LINES = [
    ["11:06:10", "Network shop_default  Creating"], ["11:06:10", "Network shop_default  Created"],
    ["11:06:10", "Volume \"shop_pgdata\"  Creating"], ["11:06:10", "Volume \"shop_pgdata\"  Created"],
    ["11:06:11", "Container shop-db-1  Creating"], ["11:06:11", "Container shop-db-1  Created"],
    ["11:06:11", "Container shop-api-1  Creating"], ["11:06:11", "Container shop-api-2  Creating"],
    ["11:06:12", "Container shop-api-1  Created"], ["11:06:12", "Container shop-api-2  Created"],
    ["11:06:12", "Container shop-db-1  Starting"], ["11:06:12", "Container shop-db-1  Started"],
    ["11:06:12", "Container shop-db-1  Waiting"],
  ];
  const UP_FAIL = [
    ["11:06:10", "Network shop_default  Created"], ["11:06:10", "Volume \"shop_pgdata\"  Created"],
    ["11:06:10", "db Pulling"], ["11:06:10", "web Pulling"],
    ["11:06:15", "db Error Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: no such host", true],
    ["11:06:15", "web Error Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: no such host", true],
    ["11:06:15", "Error response from daemon: Get \"https://registry-1.docker.io/v2/\": dial tcp: lookup registry-1.docker.io: no such host", true],
  ];
  const CMD = `docker --host unix:///var/run/docker.sock compose --project-name shop --project-directory /srv/shop --file /srv/shop/compose.yaml up --detach --no-build`;
  function upPage(o = {}) {
    const lines = o.fail ? UP_FAIL : UP_LINES;
    const log = `<div class="logv" role="log">${lines.map(([ts, tx, err]) => `<div class="ln${err ? " err" : ""}"><span class="ts">${ts}</span><span class="tx">${tx}</span></div>`).join("")}${o.fail ? "" : `<div class="ln"><span class="ts"></span><span class="tx muted">▍</span></div>`}</div>`;
    const status = o.fail
      ? `<span class="ph-bad">${ic("error-circle", "sm", true)}${t("Exited with code {c} after {s}", { c: 1, s: "5.2 s" })}</span>`
      : `<span class="ph-ok"><span class="dot"></span>${t("Running for {s}", { s: "2.4 s" })}</span>`;
    const alert = o.fail ? `<div style="padding: var(--by-space-stack-sm) var(--by-space-inset-lg) 0">${al("bad", "error-circle", t("Up failed: build-host could not pull postgres:17.2 and nginx:1.27-alpine"), t("Clean up removed these images, and the host cannot reach the registry. Load the images on the host (docker load) or point it at a mirror, then Up again. The network and volume Compose created stay."), `<button class="b subtle sm">${ic("arrow-upload", "sm")}${t("Up again…")}</button><button class="b subtle sm">${ic("copy", "sm")}${t("Copy output")}</button>`)}</div>` : "";
    return `<div class="pg">${head(`shop ${bdg("neu", t("Compose project"))} ${o.fail ? bdg("bad", t("Up failed")) : bdg("info", t("Up running"))}`, `build-host · ${t("{u} ran it at {a}", { u: P.alice.n, a: "11:06:09" })}`, o.fail ? `<button class="b primary">${ic("arrow-upload")}${t("Up…")}</button><button class="b">${ic("delete")}${t("Clean up…")}</button>` : `<button class="b">${ic("stop")}${t("Stop waiting")}</button>`)}
      ${alert}<div class="sub-bar"><span class="sec-t">${t("Output")}</span><span class="mono muted trunc" style="max-width: 760px">${CMD}</span><span class="flex"></span>${status}</div>
      <div class="pg-region" style="margin-top: 0">${log}<div class="pg-foot"><span>${o.fail ? t("The SSH command ended; nothing is running on the host") : t("Over SSH as deploy@build-host.lan · the tab can close: the command goes on and its end is in the audit log")}</span><span class="flex"></span><span class="mono muted">docker.compose.up</span></div></div></div>`;
  }

  // ---------- States (§3.5) ----------
  function statsState(kind) {
    const title = head(`${t("Stats")}`, `build-host · ${t("usage now, no history")}`, "");
    const body = {
      empty: es("board", t("No container is running on build-host"), t("Stats sample running containers only. All 11 containers on build-host are stopped."), `<button class="b">${ic("box-multiple")}${t("Open Containers")}</button>`),
      noperm: es("lock-closed", t("You may not read build-host"), t("Docker tabs need docker.read on this connection. Nobody gave you a role on it."), `<button class="b">${ic("copy")}${t("Copy access request")}</button>`),
    }[kind];
    return `<div class="pg">${kind === "noperm" ? "" : title}<div class="pg-region"${kind === "noperm" ? ' style="border-top: 0"' : ""}>${body}</div></div>`;
  }
  // A host without Compose (no container carries com.docker.compose.project) and over the container cap.
  function ciStats() {
    const jobs = Array.from({ length: 14 }, (_, i) => {
      const id = 48213 - i * 7;
      const cpu = [312.4, 288.1, 197.6, 154.2, 121.9, 96.3, 88.7, 61.2, 44.8, 31.5, 22.7, 18.4, 9.6, 4.1][i];
      return [`runner-job-${id}-${["build", "test", "lint", "e2e"][i % 4]}`, "", "", cpu, [2120, 1840, 1410, 960, 1220, 640, 880, 412, 380, 296, 240, 188, 120, 64][i], 4096, [420, 120, 80, 2600, 60, 40, 30, 22, 18, 12, 10, 8, 4, 2][i], [80, 40, 12, 310, 8, 6, 4, 4, 2, 2, 1, 1, 0, 0][i], [900, 120, 40, 2200, 80, 60, 20, 12, 8, 4, 2, 2, 0, 0][i], [4200, 1800, 300, 900, 600, 220, 140, 80, 60, 40, 20, 12, 4, 0][i], [118, 96, 64, 210, 52, 40, 38, 22, 18, 16, 12, 10, 8, 6][i], "running"];
    });
    const banner = `<div style="padding: var(--by-space-stack-sm) var(--by-space-inset-lg) 0">${al("warn", "warning", t("Showing 50 of 73 running containers"), t("Stats sample at most 50 containers at a time, those with the most CPU at the last full listing. Filter by name to pick others."), "")}</div>`;
    return `<div class="pg">${head(`${t("Stats")} ${liveTag()}`, `ci-runner · ${t("usage now, no history")} · ${t("100 % is one CPU, as docker stats")}`, `<button class="b subtle">${ic("pause")}${t("Pause")}</button><button class="b subtle">${ic("arrow-clockwise")}${t("Refresh")}</button>${more}`)}${statsBar({ mode: "host", compose: false })}${banner}
      <div class="pg-region top">${statsTable(jobs, { mode: "host", compose: false, noTotal: true })}</div>
      <div class="pg-foot"><span>${t("Total of the 50 sampled: CPU {c} ({p} of {n} CPUs) · memory {m}", { c: pc(982.6), p: pc(982.6 / 16), n: 16, m: mib(13722) })}</span><span class="flex"></span><span class="mono muted">docker.stats.watch</span></div></div>`;
  }
