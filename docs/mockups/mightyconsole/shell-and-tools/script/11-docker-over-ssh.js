  // ---------- Docker over SSH (DOC-21 §10, TSK-81) ----------
  const DK_TABS = ["Containers", "shop-api-1", "Images", "Volumes", "build-host"];
  const tabsDocker = (selTitle) => DK_TABS.map((t) => ({ tool: "docker", title: t, sel: t === selTitle, live: t === "shop-api-1" }));
  const dockerTree = (sel) =>
    [
      row(0, "build-host", { chev: "open", mark: "docker", status: "connected" }),
      row(1, "Containers", { chev: "open", icon: "box-multiple", meta: "11 · 7 up", sel: sel === "containers" }),
      row(2, "shop", { chev: "open", icon: "stack", meta: "5" }),
      row(3, "web", { icon: "cube" }),
      row(3, "api", { icon: "cube", sel: sel === "container", meta: "2" }),
      row(3, "db", { icon: "cube" }),
      row(3, "worker", { icon: "cube", meta: '<span class="stg restart"></span>' }),
      row(2, "monitoring", { chev: "closed", icon: "stack", meta: "2" }),
      row(2, "registry-cache", { icon: "cube" }),
      row(2, "nightly-backup", { icon: "cube", meta: '<span class="stg"></span>' }),
      row(1, "Images", { icon: "image", meta: "14", sel: sel === "images" }),
      row(1, "Volumes", { icon: "hard-drive", meta: "6", sel: sel === "volumes" }),
      row(1, "Networks", { icon: "globe", meta: "5" }),
      row(1, "Host", { icon: "server", sel: sel === "host" }),
      row(0, "edge-01", { chev: "closed", mark: "docker", status: "failed", err: true, meta: "Failed" }),
    ].join("");
  const dockerFrame = (selTab, treeSel, body, overlay = "", rail = false) =>
    frame("", tabsDocker(selTab), (rail ? railA("docker") : drawerA("docker") + connPane("docker", dockerTree(treeSel))) + content(body), "docker", "build-host", overlay);
  const stg = (s) => { const c = { running: "run", restarting: "restart", dead: "dead", created: "created" }[s] ?? ""; return `<span class="stg ${c}">${s[0].toUpperCase() + s.slice(1)}</span>`; };
  const dangerBtn = (label) => `<button class="b" style="background: var(--by-color-status-danger-solid); color: var(--by-color-status-danger-solid-fg); border-color: transparent">${label}</button>`;
  const eyeb = (shown) => `<span class="cp" role="button" aria-label="${shown ? "Hide value" : "Show value"}" title="${shown ? "Hide value" : "Show value"}">${ic(shown ? "eye-off" : "eye")}</span>`;
  const cb = (on) => `<span class="box${on ? " on" : ""}">${on ? ic("checkmark") : ""}</span>`;

  // name, image, state, status, created, ports, project, service
  const CT = [
    ["shop-web-1", "nginx:1.27-alpine", "running", "Up 3 hours (healthy)", "18 Nov, 07:12", "127.0.0.1:8080→80/tcp", "shop", "web"],
    ["shop-api-1", "ghcr.io/acme/shop-api:2.4.1", "running", "Up 3 hours (healthy)", "18 Nov, 07:12", "8000/tcp", "shop", "api"],
    ["shop-api-2", "ghcr.io/acme/shop-api:2.4.1", "running", "Up 3 hours (unhealthy)", "18 Nov, 07:12", "8000/tcp", "shop", "api"],
    ["shop-db-1", "postgres:17.2", "running", "Up 3 hours (healthy)", "18 Nov, 07:11", "5432/tcp", "shop", "db"],
    ["shop-worker-1", "ghcr.io/acme/shop-api:2.4.1", "restarting", "Restarting (1) 12 seconds ago", "18 Nov, 07:12", "", "shop", "worker"],
    ["monitoring-prometheus-1", "prom/prometheus:v3.1.0", "running", "Up 6 days", "12 Nov, 16:40", "127.0.0.1:9090→9090/tcp", "monitoring", "prometheus"],
    ["monitoring-grafana-1", "grafana/grafana:11.4.0", "running", "Up 6 days", "12 Nov, 16:40", "127.0.0.1:3000→3000/tcp", "monitoring", "grafana"],
    ["registry-cache", "registry:2.8.3", "running", "Up 6 days", "12 Nov, 09:02", "127.0.0.1:5000→5000/tcp", "", ""],
    ["nightly-backup", "alpine:3.21", "exited", "Exited (0) 7 hours ago", "17 Nov, 02:00", "", "", ""],
    ["tty-debug", "busybox:1.37", "exited", "Exited (137) 2 days ago", "16 Nov, 14:25", "", "", ""],
    ["migrate-7f3a", "ghcr.io/acme/shop-api:2.4.1", "created", "Created", "18 Nov, 07:10", "", "", ""],
  ];
  function dockerContainers({ picked = ["nightly-backup", "tty-debug"] } = {}) {
    const ctRow = (c) => `<tr${picked.includes(c[0]) ? ' class="sel"' : ""}><td style="width: 36px">${cb(picked.includes(c[0]))}</td><td><span class="idcell">${c[0]}${c[0] === "shop-api-1" ? cp("Copy container name", true) : ""}</span></td><td class="mono muted trunc" style="max-width: 220px">${c[1]}</td><td>${stg(c[2])}</td><td class="muted">${c[3].replace("(unhealthy)", `<span style="color: var(--by-color-status-danger-fg)">(unhealthy)</span>`)}</td><td class="muted">${c[4]}</td><td class="mono muted">${c[5] || "—"}</td><td class="muted">${c[7] || ""}</td></tr>`;
    const grp = (name, list, extra) => `<tr class="grp"><td>${ic("chevron-down", "sm")}</td><td colspan="7"><span style="display: inline-flex; align-items: center; gap: var(--by-space-inline-md)">${ic("stack", "sm")}${name}<span class="muted" style="font-weight: var(--by-font-weight-regular)">${extra}</span></span></td></tr>${list.map(ctRow).join("")}`;
    const by = (p) => CT.filter((c) => c[6] === p);
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Containers ${bdg("ok", "Live")}</h2><p class="pg-sub">build-host · Docker 27.4.1 over SSH · 11 containers · 7 running · 1 restarting</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b ib" aria-label="More: Columns, Copy as JSON">${ic("more-horizontal")}</button></div>
      </div>
      <div class="pg-bar" style="flex-wrap: wrap; row-gap: var(--by-space-stack-sm)">
        <div class="in" style="width: 240px">${ic("search")}<span class="t">Filter by name, image or label</span></div>
        <span class="chips"><span class="chip sel">All <span class="n">11</span></span><span class="chip">Running <span class="n">7</span></span><span class="chip">Stopped <span class="n">3</span></span><span class="chip">Problems <span class="n">2</span></span></span>
        <span class="check" style="white-space: nowrap">${cb(true)}Group by project</span>
        <span class="flex"></span>
        ${picked.length ? `<span class="muted" style="white-space: nowrap">${picked.length} selected</span>
        <button class="b">${ic("play")}Start</button><button class="b" disabled>${ic("stop")}Stop</button><button class="b" disabled>${ic("arrow-clockwise")}Restart</button><button class="b">${ic("delete")}Remove…</button>` : ""}
      </div>
      <div class="pg-region">
        <div class="tbl-wrap"><table class="tbl dense" aria-label="Containers"><thead><tr><th>${cb(false)}</th><th>Name</th><th>Image</th><th>State</th><th>Status</th><th>Created</th><th>Ports</th><th>Service</th></tr></thead><tbody>
          ${grp("shop", by("shop"), "5 containers · 4 running · 1 restarting · <span class=\"mono\">/srv/shop/compose.yaml</span>")}
          ${grp("monitoring", by("monitoring"), "2 containers · 2 running")}
          ${grp("No project", by(""), "4 containers")}
        </tbody></table></div>
        <div class="pg-foot"><span><span class="dot"></span> Updated from <span class="mono">docker.events</span> · last event 4 s ago (shop-worker-1 restart)</span><span class="flex"></span><span>Start, Stop and Restart act on the selection; a project's row menu acts on all its containers</span></div>
      </div>
    </div>`;
  }
  function removeContainersDialog() {
    return `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-label="Remove 2 containers">
      <h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">Remove 2 containers?</h2>
      <p class="pg-sub" style="white-space: normal"><span class="mono">nightly-backup</span>, <span class="mono">tty-debug</span> on build-host. Their logs and writable layers go with them; named volumes stay.</p>
      <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm)">
        <span class="check">${cb(true)}Remove their anonymous volumes (1, 24 MiB)</span>
        <span class="check" style="color: var(--by-color-fg-disabled)">${cb(false)}Force: stop running containers first <span class="muted">· none are running</span></span>
      </div>
      <div style="display: flex; gap: var(--by-space-inline-md); justify-content: flex-end"><button class="b">Cancel</button>${dangerBtn("Remove 2 containers")}</div>
    </div>`;
  }
  const ctHead = (tab, badge = bdg("ok", "Running")) => `<div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">shop-api-1 ${cp("Copy container ID")} ${badge} ${bdg("ok", "healthy")}</h2><p class="pg-sub">build-host · <span class="mono">4f9a2c1e7b03</span> · project <b>shop</b>, service <b>api</b> · <span class="mono">ghcr.io/acme/shop-api:2.4.1</span> · up 3 hours</p></div>
        <div class="pg-actions"><button class="b">${ic("stop")}Stop</button><button class="b">${ic("arrow-clockwise")}Restart</button><button class="b subtle">${ic("window-console")}Terminal</button><button class="b ib" aria-label="More: Pause, Remove, Copy ID, Copy inspect JSON">${ic("more-horizontal")}</button></div>
      </div>
      ${tabRow([["Overview"], ["Logs"], ["Stats"], ["Terminal"], ["Inspect"], ["Files", "", true]], tab)}`;
  function dockerOverview() {
    const env = [["DATABASE_URL", "postgres://shop:•••@db:5432/shop", true], ["REDIS_URL", null], ["LOG_LEVEL", "info", true], ["STRIPE_API_KEY", null], ["WORKERS", "4", true]];
    return `<div class="pg">${ctHead("Overview")}
      <div class="split">
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-lg); overflow: hidden">
          <dl class="facts" style="padding: 0">
            <div><dt>Created</dt><dd>18 Nov, 07:12</dd></div><div><dt>Started</dt><dd>07:12:09 · 0 restarts</dd></div><div><dt>Restart policy</dt><dd>unless-stopped</dd></div><div><dt>Health</dt><dd>healthy · every 10 s</dd></div><div><dt>Limits</dt><dd>2 CPUs · 1 GiB</dd></div><div><dt>User</dt><dd class="mono">app (1000)</dd></div>
          </dl>
          <div style="display: flex; gap: var(--by-space-inline-xl)">
            <dl class="kv" style="flex: 1"><dt>Command</dt><dd class="mono">gunicorn shop.wsgi -b 0.0.0.0:8000 -w 4</dd><dt>Entrypoint</dt><dd class="mono">/docker-entrypoint.sh</dd><dt>Working dir</dt><dd class="mono">/app</dd></dl>
            <dl class="kv" style="flex: 1"><dt>Networks</dt><dd><span class="mono">shop_default</span> · 172.20.0.4 ${cp("Copy IP address")}</dd><dt>Ports</dt><dd class="mono">8000/tcp (not published)</dd><dt>Mounts</dt><dd><span class="mono">shop_media</span> → <span class="mono">/app/media</span> <span class="muted">volume, rw</span></dd></dl>
          </div>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm)">
            <span class="sec-t">Environment <span class="muted" style="font-weight: var(--by-font-weight-regular)">5 variables · values hidden until shown</span><span class="flex"></span><button class="b subtle sm">${ic("eye", "sm")}Show all</button></span>
            <table class="tbl dense" aria-label="Environment"><tbody>${env.map(([k, v, shown]) => `<tr><td class="mono" style="width: 220px">${k}</td><td class="mono${shown ? "" : " muted"}">${shown ? v : "••••••••••••"}</td><td class="r" style="width: 80px"><span class="rowacts">${eyeb(shown)}${cp("Copy value")}</span></td></tr>`).join("")}</tbody></table>
          </div>
          ${fsec("Labels", false, "12 · com.docker.compose.project=shop, com.docker.compose.service=api, org.opencontainers.image.version=2.4.1 …")}
        </div>
        <aside class="side" style="width: 340px">
          <div class="side-head"><h3 class="sec-t">Health check</h3><p class="pg-sub mono" style="white-space: normal">curl -fs http://localhost:8000/healthz</p></div>
          <dl class="kv">${["10:44:02", "10:43:52", "10:43:42", "10:43:32"].map((t) => `<dt class="mono">${t}</dt><dd>${ic("checkmark-circle", "ev-ic ok")}exit 0 · 18 ms</dd>`).join("")}<dt class="mono">10:43:22</dt><dd>${ic("error-circle", "ev-ic bad")}exit 1 · timeout</dd></dl>
          <div class="side-head"><h3 class="sec-t">Recent events</h3><p class="pg-sub">from <span class="mono">docker.events</span></p></div>
          <dl class="kv"><dt class="mono">07:12:09</dt><dd>start</dd><dt class="mono">07:12:08</dt><dd>create</dd><dt class="mono">07:12:08</dt><dd>network connect shop_default</dd></dl>
        </aside>
      </div>
    </div>`;
  }
  // [time, stream, text, service]
  const LOGS = [
    ["10:43:58.214", "stdout", '<span class="lg-ok">INFO</span>  [gunicorn] 172.20.0.2 "GET /api/orders/48231 HTTP/1.1" 200 1.2KB 14ms', "api-1"],
    ["10:43:58.390", "stdout", '<span class="lg-ok">INFO</span>  [gunicorn] 172.20.0.2 "POST /api/cart HTTP/1.1" 201 312B 22ms', "api-2"],
    ["10:43:59.011", "stderr", '<span class="lg-warn">WARN</span>  [shop.payments] retrying <mark>timeout</mark> to payments-gw (attempt 2 of 3)', "api-1"],
    ["10:43:59.102", "stdout", '<span class="lg-ok">INFO</span>  [gunicorn] 172.20.0.2 "GET /healthz HTTP/1.1" 200 2B 1ms', "api-2"],
    ["10:44:00.540", "stderr", '<span class="lg-err">ERROR</span> [shop.payments] payments-gw <mark>timeout</mark> after 5000 ms, order 48230', "api-1", true],
    ["10:44:00.541", "stderr", "Traceback (most recent call last):", "api-1"],
    ["10:44:00.541", "stderr", '  File "/app/shop/payments/client.py", line 88, in charge', "api-1"],
    ["10:44:00.541", "stderr", "    resp = self._session.post(url, json=body, timeout=5)", "api-1"],
    ["10:44:00.542", "stderr", "requests.exceptions.ReadTimeout: HTTPSConnectionPool(host='payments-gw', port=443): Read timed out.", "api-1"],
    ["10:44:01.003", "stdout", '<span class="lg-ok">INFO</span>  [shop.orders] order 48230 moved to payment_retry', "worker-1"],
    ["10:44:01.877", "stdout", '<span class="lg-ok">INFO</span>  [gunicorn] 172.20.0.2 "GET /api/orders?page=2 HTTP/1.1" 200 8.4KB 31ms', "api-2"],
    ["10:44:02.120", "stdout", '<span class="lg-ok">INFO</span>  [gunicorn] 172.20.0.2 "GET /healthz HTTP/1.1" 200 2B 1ms', "api-1"],
    ["10:44:02.906", "stdout", '<span class="lg-dbg">DEBUG</span> [shop.cache] hit ratio 0.94 over 60 s', "web-1"],
    ["10:44:03.415", "stderr", '<span class="lg-warn">WARN</span>  [shop.payments] retrying <mark>timeout</mark> to payments-gw (attempt 1 of 3)', "api-2"],
    ["10:44:04.002", "stdout", '<span class="lg-ok">INFO</span>  [gunicorn] 172.20.0.2 "GET /api/orders/48213 HTTP/1.1" 200 1.1KB 12ms', "api-1"],
    ["10:44:05.230", "stdout", '<span class="lg-ok">INFO</span>  [shop.orders] order 48231 created, total 89.00 EUR', "worker-1"],
    ["10:44:06.118", "stdout", '<span class="lg-ok">INFO</span>  [gunicorn] 172.20.0.2 "POST /api/checkout HTTP/1.1" 200 640B 118ms', "api-1"],
  ];
  const svcCol = { "api-1": "var(--by-chart-cat-1)", "api-2": "var(--by-chart-cat-2)", "worker-1": "var(--by-chart-cat-3)", "web-1": "var(--by-chart-cat-4)" };
  const logLines = (rows, { service = false } = {}) => `<div class="logv" role="log">${rows.map(([t, s, txt, svc, cur]) => `<div class="ln${s === "stderr" ? " err" : ""}${cur ? " hit" : ""}"><span class="ts">${t}</span>${service ? `<span class="sv"><span class="sw" style="background: ${svcCol[svc]}"></span>${svc}</span>` : ""}<span class="tx">${txt}</span></div>`).join("")}</div>`;
  const logBar = (extra = "") => `<div class="sub-bar" style="flex-wrap: wrap; row-gap: var(--by-space-stack-sm)">
        <span class="segb"><span class="sel">All</span><span>stdout</span><span>stderr</span></span>
        ${small(sel("Tail 1,000", 120), 120)}${small(sel("Since: any time", 150), 150)}
        <span class="check">${cb(true)}Timestamps</span><span class="check">${cb(false)}Wrap</span>${extra}
        <span class="flex"></span>
        <div class="in val focus" style="width: 260px; height: var(--by-size-control-sm)">${ic("search", "sm")}<span class="t">timeout<span class="caret"></span></span><span class="muted" style="margin-inline-start: auto">2 of 3</span></div>
        <button class="b ib" aria-label="Previous match">${ic("chevron-up", "sm")}</button><button class="b ib" aria-label="Next match">${ic("chevron-down", "sm")}</button>
      </div>`;
  function dockerLogs() {
    return `<div class="pg">${ctHead("Logs")}
      ${logBar(`<span class="check">${cb(true)}Follow</span>`)}
      <div class="pg-region" style="margin-top: 0; position: relative">
        ${logLines(LOGS.filter((l) => l[3] === "api-1"))}
        <div class="pg-foot"><span><span class="dot"></span> Following · 2,418 lines · stderr marked on the left</span><span class="vsep"></span><span>matches 3 · Enter for next</span><span class="flex"></span><button class="b subtle sm">${ic("arrow-download", "sm")}Download</button></div>
      </div>
    </div>`;
  }
  function dockerProjectLogs() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">shop ${bdg("neu", "Compose project")} ${bdg("info", "New")}</h2><p class="pg-sub">build-host · logs of 5 containers merged by time · <span class="mono">/srv/shop/compose.yaml</span></p></div>
        <div class="pg-actions"><button class="b">${ic("stop")}Stop project…</button><button class="b">${ic("arrow-clockwise")}Restart project</button></div>
      </div>
      ${tabRow([["Containers", "5"], ["Logs", "", true]], "Logs")}
      ${logBar(`<span class="check">${cb(true)}Follow</span>${small(sel("Services: all 4", 140), 140)}`)}
      <div class="pg-region" style="margin-top: 0">
        ${logLines(LOGS, { service: true })}
        <div class="pg-foot"><span><span class="dot"></span> Following 5 streams · ordered by Docker's timestamps</span><span class="flex"></span><span>A container that starts later joins the view; one that stops leaves a line</span></div>
      </div>
    </div>`;
  }

  // Stats: deterministic series, 150 samples over 5 minutes
  const series = (n, base, amp, seed, spikes = []) => Array.from({ length: n }, (_, i) => {
    let v = base + amp * Math.sin(i / 9 + seed) * 0.6 + amp * 0.4 * Math.sin(i * 1.3 + seed * 5) * Math.sin(i / 3);
    for (const [at, h] of spikes) v += h * Math.exp(-((i - at) ** 2) / 18);
    return Math.max(0, v);
  });
  function chart(title, value, sets, { max, ticks, fmt, cross = -1, tip = "", legend = false }) {
    const W = 460, H = 148, L = 40, R = 8, T = 8, B = 20, n = sets[0].pts.length;
    const x = (i) => L + (i * (W - L - R)) / (n - 1), y = (v) => T + (H - T - B) * (1 - v / max);
    const grid = ticks.map((t) => `<line x1="${L}" x2="${W - R}" y1="${y(t)}" y2="${y(t)}" class="gl"/><text x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join("");
    const xl = ["−5 min", "−4", "−3", "−2", "−1", "now"].map((t, i) => `<text x="${L + (i * (W - L - R)) / 5}" y="${H - 4}" text-anchor="${i === 0 ? "start" : i === 5 ? "end" : "middle"}">${t}</text>`).join("");
    const lines = sets.map((s) => `<path d="${s.pts.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("")}" style="fill: none; stroke: ${s.color}; stroke-width: 2; stroke-linejoin: round"/>`).join("");
    const end = sets.map((s) => `<circle cx="${x(n - 1)}" cy="${y(s.pts[n - 1])}" r="3" style="fill: ${s.color}"/>`).join("");
    const cr = cross >= 0 ? `<line x1="${x(cross)}" x2="${x(cross)}" y1="${T}" y2="${H - B}" class="xh"/>${sets.map((s) => `<circle cx="${x(cross)}" cy="${y(s.pts[cross])}" r="4" class="ring" style="fill: ${s.color}"/>`).join("")}` : "";
    return `<div class="chart-card">
      <div class="chart-h"><span class="sec-t">${title}</span><span class="muted">${value}</span>${legend ? `<span class="flex"></span>${sets.map((s) => `<span class="lgd"><span class="sw" style="background: ${s.color}"></span>${s.label}</span>`).join("")}` : ""}</div>
      <div style="position: relative"><svg class="chart" viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${title}, last 5 minutes">${grid}${xl}${lines}${end}${cr}</svg>${tip ? `<div class="ctip" style="left: ${(x(cross) / W) * 100}%">${tip}</div>` : ""}</div>
    </div>`;
  }
  function dockerStats() {
    const cpu = series(150, 34, 14, 1, [[96, 38]]), mem = series(150, 330, 18, 2).map((v, i) => v + i * 0.6);
    const rx = series(150, 1.1, 0.5, 3, [[96, 1.4]]), tx = series(150, 0.35, 0.18, 4, [[96, 0.4]]);
    const tile = (label, value, sub, pct) => `<div class="tile"><span class="muted">${label}</span><span class="tv">${value}</span>${pct != null ? `<span class="tb"><span style="width: ${pct}%"></span></span>` : ""}<span class="muted">${sub}</span></div>`;
    const procs = [["1", "app", "0.0", "/usr/local/bin/python /usr/local/bin/gunicorn shop.wsgi"], ["14", "app", "11.2", "gunicorn: worker [shop.wsgi]"], ["15", "app", "9.8", "gunicorn: worker [shop.wsgi]"], ["16", "app", "8.4", "gunicorn: worker [shop.wsgi]"], ["17", "app", "7.9", "gunicorn: worker [shop.wsgi]"], ["212", "app", "0.1", "/bin/sh -c curl -fs http://localhost:8000/healthz"]];
    return `<div class="pg">${ctHead("Stats")}
      <div class="split">
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-md); overflow: hidden">
          <div class="tiles">
            ${tile("CPU", "38.2 %", "of 2 CPUs (limit)", 19)}${tile("Memory", "418 MiB", "of 1 GiB · 41 %", 41)}${tile("Network in", "1.2 MB/s", "out 340 kB/s · eth0")}${tile("Block I/O", "12 MB read", "3 MB written, since start")}${tile("PIDs", "23", "limit none")}
          </div>
          <div class="charts">
            ${chart("CPU", "% of the 2-CPU limit", [{ pts: cpu, color: "var(--by-chart-cat-1)", label: "CPU" }], { max: 100, ticks: [0, 50, 100], fmt: (t) => t + "%", cross: 96, tip: "<b>10:42:16</b> · CPU 71.4 %" })}
            ${chart("Memory", "MiB used, of 1 GiB", [{ pts: mem, color: "var(--by-chart-cat-1)", label: "Memory" }], { max: 1024, ticks: [0, 512, 1024], fmt: (t) => String(t) })}
            ${chart("Network", "MB/s", [{ pts: rx, color: "var(--by-chart-cat-1)", label: "Received" }, { pts: tx, color: "var(--by-chart-cat-2)", label: "Sent" }], { max: 3, ticks: [0, 1.5, 3], fmt: (t) => String(t), legend: true })}
            ${chart("Block I/O", "MB/s", [{ pts: series(150, 0.08, 0.06, 5, [[40, 0.9]]), color: "var(--by-chart-cat-1)", label: "Read" }, { pts: series(150, 0.05, 0.04, 6), color: "var(--by-chart-cat-2)", label: "Written" }], { max: 1, ticks: [0, 0.5, 1], fmt: (t) => String(t), legend: true })}
          </div>
          <p class="pg-sub" style="white-space: normal">One sample a second from <span class="mono">docker.containers.stats</span>; the last 5 minutes stay in the tab. Hover a chart for the values at a time; Table view lists the samples.</p>
        </div>
        <aside class="side" style="width: 380px">
          <div class="side-head"><h3 class="sec-t">Processes ${bdg("info", "New")}</h3><p class="pg-sub" style="white-space: normal"><span class="mono">/containers/{id}/top</span> · every 5 s while this tab is open</p></div>
          <table class="tbl dense" aria-label="Processes"><thead><tr><th class="r">PID</th><th>User</th><th class="r">CPU</th><th>Command</th></tr></thead><tbody>${procs.map((p) => `<tr><td class="r mono">${p[0]}</td><td>${p[1]}</td><td class="r">${p[2]}</td><td class="mono muted trunc" style="max-width: 170px">${p[3]}</td></tr>`).join("")}</tbody></table>
        </aside>
      </div>
    </div>`;
  }
  function dockerTerminal() {
    const P = '<span class="tp">app@4f9a2c1e7b03</span>:<span class="tpath">/app</span>$ ';
    const lines = [
      `${P}python -m shop.manage check`,
      "System check identified no issues (0 silenced).",
      `${P}curl -s localhost:8000/healthz`,
      "ok",
      `${P}ls -la media/ | head -5`,
      "total 24",
      'drwxr-xr-x 1 app app 4096 Nov 18 07:12 <span class="tdir">.</span>',
      'drwxr-xr-x 1 app app 4096 Nov 18 07:12 <span class="tdir">..</span>',
      'drwxr-xr-x 2 app app 4096 Nov 18 09:40 <span class="tdir">invoices</span>',
      "-rw-r--r-- 1 app app 1822 Nov 18 08:02 logo.png",
      `${P}env | grep -c STRIPE`,
      "1",
      `${P}<span class="cursor"></span>`,
    ];
    return `<div class="pg">${ctHead("Terminal")}
      <div class="sub-bar">
        <div class="in val mono" style="flex: 1; height: var(--by-size-control-sm)">${ic("window-console", "sm")}<span class="t">/bin/sh -c 'command -v bash &gt;/dev/null &amp;&amp; exec bash || exec sh'</span></div>
        <div class="in val" style="width: 120px; height: var(--by-size-control-sm)">${ic("lock-closed", "sm")}<span class="t">app</span></div>
        <div class="in val mono" style="width: 120px; height: var(--by-size-control-sm)">${ic("folder", "sm")}<span class="t">/app</span></div>
        <button class="b sm">${ic("dismiss", "sm")}Disconnect</button>
        <button class="b subtle sm">${ic("add", "sm")}New session</button>
      </div>
      <div class="pg-region" style="margin-top: 0">
        <div class="term" role="application" aria-label="Terminal, bash in shop-api-1">${lines.map((l) => `<div>${l}</div>`).join("")}</div>
        <div class="pg-foot"><span><span class="dot"></span> bash · TTY 132×34 · resized with the window</span><span class="vsep"></span><span>Ctrl+Shift+C / V copy and paste</span><span class="flex"></span><span>Earlier session: <span class="mono">sh</span> exited with code 0 at 10:31</span></div>
      </div>
    </div>`;
  }
  function dockerFiles() {
    const rows = [["invoices", "folder", "—", "drwxr-xr-x", "18 Nov, 09:40", true], ["logo.png", "file", "1.8 KB", "-rw-r--r--", "18 Nov, 08:02"], ["robots.txt", "file", "68 B", "-rw-r--r--", "18 Nov, 07:12", false, true], ["exports", "→ /data/exports", "—", "lrwxrwxrwx", "18 Nov, 07:12"]];
    return `<div class="pg">${ctHead("Files")}
      <div class="sub-bar">
        <span class="chain"><span class="lnk">/</span>›<span class="lnk">app</span>›<b>media</b></span>
        <span class="flex"></span><span class="muted">read only</span>
        <button class="b sm">${ic("arrow-download", "sm")}Download folder (.tar)</button>
      </div>
      <div class="split">
        <div class="main">
          <div class="tbl-wrap"><table class="tbl dense" aria-label="Files"><thead><tr><th>Name</th><th class="r">Size</th><th>Mode</th><th>Modified</th><th></th></tr></thead><tbody>
            ${rows.map((r) => `<tr${r[6] ? ' class="sel"' : ""}><td><span class="idcell">${ic(r[1] === "folder" ? "folder" : "document", "ev-ic")}${r[0]}${r[1].startsWith("→") ? ` <span class="muted mono">${r[1]}</span>` : ""}</span></td><td class="r">${r[2]}</td><td class="mono muted">${r[3]}</td><td class="muted">${r[4]}</td><td class="r"><span class="rowacts">${r[1] === "folder" ? "" : `<span class="cp" role="button" aria-label="Download" title="Download">${ic("arrow-download")}</span>`}</span></td></tr>`).join("")}
          </tbody></table></div>
          <div class="pg-foot"><span>4 entries · listed from the folder's tar headers (<span class="mono">GET /containers/{id}/archive</span>), no shell needed, stopped containers too</span></div>
        </div>
        <aside class="side" style="width: 420px">
          <div class="side-head"><h3 class="sec-t">robots.txt</h3><p class="pg-sub">68 B · text · first 1 MiB shown</p></div>
          ${monaco(["User-agent: *", "Disallow: /api/", "Disallow: /admin/", "Sitemap: https://shop.example/sitemap.xml"], { tag: "Text" })}
          <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b sm">${ic("arrow-download", "sm")}Download</button><button class="b subtle sm">${ic("copy", "sm")}Copy</button></div>
        </aside>
      </div>
    </div>`;
  }
  const IMG = [
    ["ghcr.io/acme/shop-api", "2.4.1", "sha256:9c1e04b7a2d3", "412 MB", "3 days ago", "shop-api-1, shop-api-2, shop-worker-1, migrate-7f3a", 3],
    ["postgres", "17.2", "sha256:4b8a71c0e9f2", "438 MB", "2 weeks ago", "shop-db-1", 1],
    ["nginx", "1.27-alpine", "sha256:1f2e3d4c5b6a", "48 MB", "3 weeks ago", "shop-web-1", 1],
    ["prom/prometheus", "v3.1.0", "sha256:7a6b5c4d3e2f", "295 MB", "1 month ago", "monitoring-prometheus-1", 1],
    ["grafana/grafana", "11.4.0", "sha256:0e9d8c7b6a5f", "476 MB", "1 month ago", "monitoring-grafana-1", 1],
    ["registry", "2.8.3", "sha256:aa01bb02cc03", "25 MB", "2 months ago", "registry-cache", 1],
    ["ghcr.io/acme/shop-api", "2.3.9", "sha256:5d4c3b2a1f0e", "409 MB", "2 weeks ago", "", 0],
    ["alpine", "3.21", "sha256:c0ffee12ab34", "7.8 MB", "1 month ago", "nightly-backup", 0],
    ["busybox", "1.37", "sha256:bead5678cd90", "4.3 MB", "2 months ago", "tty-debug", 0],
  ];
  function dockerImages() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Images</h2><p class="pg-sub">build-host · 14 images · 3.1 GB · 3 dangling (412 MB) hidden</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button></div></div>
      <div class="pg-bar">
        <div class="in" style="width: 320px">${ic("search")}<span class="t">Filter by repository, tag or ID</span></div>
        <span class="check">${cb(false)}Show dangling (3)</span><span class="check">${cb(false)}Only unused</span>
      </div>
      <div class="pg-region">
        <div class="tbl-wrap" style="overflow: visible"><table class="tbl" aria-label="Images"><thead><tr><th>Repository</th><th>Tag</th><th>ID</th><th class="r">Size</th><th>Created</th><th>Used by</th><th></th></tr></thead><tbody>
          ${IMG.map((r, i) => `<tr${i === 0 ? ' class="hov"' : ""}><td class="mono">${r[0]}</td><td class="mono">${r[1]}</td><td><span class="idcell mono muted">${r[2].slice(7, 19)}${i === 0 ? cp("Copy image ID", true) : ""}</span></td><td class="r">${r[3]}</td><td class="muted">${r[4]}</td><td class="trunc" style="max-width: 300px">${r[5] ? `${r[6] ? `<span class="stg run"></span>` : `<span class="stg"></span>`} ${r[5]}` : '<span class="muted">—</span>'}</td><td class="r">${i === 0 ? `<span class="anchor">${ic("more-horizontal")}
            <div class="menu" style="inset-inline-end: 0; top: 24px; text-align: start"><div class="mi">${ic("code")}Inspect</div><div class="mi">${ic("copy")}Copy ID</div><div class="mi">${ic("copy")}Copy <span class="mono">docker pull</span> name</div><div class="ms"></div><div class="mi" style="color: var(--by-color-fg-disabled)">${ic("delete")}Remove…</div><div class="help">Used by 3 running containers. Stop and remove them first; Docker refuses to remove an image a running container uses.</div></div></span>` : ic("more-horizontal")}</td></tr>`).join("")}
        </tbody></table></div>
        <div class="pg-foot"><span>Pull, build and prune are later (DOC-20)</span><span class="flex"></span><span>Remove of an unused image asks once; Force also removes it when other tags point at it</span></div>
      </div>
    </div>`;
  }
  const VOL = [
    ["shop_pgdata", "local", "/var/lib/docker/volumes/shop_pgdata/_data", "shop-db-1", "1.9 GB"],
    ["shop_media", "local", "/var/lib/docker/volumes/shop_media/_data", "shop-api-1, shop-api-2", "212 MB"],
    ["monitoring_prom", "local", "/var/lib/docker/volumes/monitoring_prom/_data", "monitoring-prometheus-1", "3.4 GB"],
    ["monitoring_grafana", "local", "/var/lib/docker/volumes/monitoring_grafana/_data", "monitoring-grafana-1", "18 MB"],
    ["registry_data", "local", "/var/lib/docker/volumes/registry_data/_data", "registry-cache", "6.2 GB"],
    ["old-cache", "local", "/var/lib/docker/volumes/old-cache/_data", "", "740 MB"],
  ];
  function dockerVolumes() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Volumes</h2><p class="pg-sub">build-host · 6 volumes · 12.5 GB · 1 unused</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button></div></div>
      <div class="pg-bar"><div class="in" style="width: 320px">${ic("search")}<span class="t">Filter by name or label</span></div><span class="chips"><span class="chip sel">All <span class="n">6</span></span><span class="chip">Unused <span class="n">1</span></span></span></div>
      <div class="pg-region">
        <div class="tbl-wrap"><table class="tbl" aria-label="Volumes"><thead><tr><th>Name</th><th>Driver</th><th>Mountpoint</th><th class="r">Size</th><th>Used by</th><th class="r">Actions</th></tr></thead><tbody>
          ${VOL.map((v) => `<tr${v[0] === "old-cache" ? ' class="sel"' : ""}><td class="mono">${v[0]}</td><td>${v[1]}</td><td class="mono muted trunc" style="max-width: 300px">${v[2]}</td><td class="r">${v[4]}</td><td>${v[3] || '<span class="muted">—</span>'}</td><td class="r"><span class="rowacts"><button class="b subtle sm">${ic("code", "sm")}Inspect</button><button class="b subtle sm"${v[3] ? ` disabled title="In use by ${v[3]}"` : ""}>${ic("delete", "sm")}Remove</button></span></td></tr>`).join("")}
        </tbody></table></div>
        <div class="pg-foot"><span>Remove is off while a container, running or stopped, uses the volume; hover it for which one</span><span class="flex"></span><span>Size from <span class="mono">/system/df</span></span></div>
      </div>
    </div>`;
  }
  function removeVolumeDialog() {
    return `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-label="Remove volume old-cache">
      <h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">Remove volume old-cache?</h2>
      <p class="pg-sub" style="white-space: normal">Its 740 MB of data on build-host are deleted and cannot be brought back. No container uses it.</p>
      ${fld("Type old-cache to remove it", `<div class="in val mono focus"><span class="t">old-ca<span class="caret"></span></span></div>`)}
      <div style="display: flex; gap: var(--by-space-inline-md); justify-content: flex-end"><button class="b">Cancel</button><button class="b" disabled>Remove volume</button></div>
    </div>`;
  }
  function dockerHost() {
    const ev = [["10:44:01", "container", "restart", "shop-worker-1"], ["10:43:49", "container", "die", "shop-worker-1 · exit 1"], ["10:31:12", "container", "exec_die", "shop-api-1 · exit 0"], ["10:30:40", "container", "exec_start", "shop-api-1 · sh"], ["07:12:09", "network", "connect", "shop_default"], ["07:12:08", "volume", "mount", "shop_pgdata"]];
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">build-host ${cp("Copy host name")} ${bdg("ok", "Connected")}</h2><p class="pg-sub">deploy@build-host.lan:22 · ED25519 key trusted 12 Nov · socket <span class="mono">/var/run/docker.sock</span> · RTT 3 ms</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b">${ic("plug-disconnected")}Disconnect</button></div>
      </div>
      <div class="split">
        <div class="main" style="padding: var(--by-space-inset-md) var(--by-space-inset-lg); gap: var(--by-space-stack-lg); overflow: hidden">
          <dl class="facts" style="padding: 0"><div><dt>Containers</dt><dd>11 · 7 running · 3 stopped</dd></div><div><dt>Images</dt><dd>14</dd></div><div><dt>CPUs</dt><dd>8</dd></div><div><dt>Memory</dt><dd>31.3 GiB</dd></div></dl>
          <div style="display: flex; gap: calc(2 * var(--by-space-inline-xl)); flex-wrap: wrap">
            <dl class="kv"><dt>Name</dt><dd>build-host</dd><dt>OS</dt><dd>Debian GNU/Linux 12 (bookworm)</dd><dt>Kernel</dt><dd class="mono">6.1.0-28-amd64</dd><dt>Architecture</dt><dd>x86_64</dd><dt>Cgroups</dt><dd>v2, systemd</dd><dt>Security</dt><dd>apparmor, seccomp</dd></dl>
            <dl class="kv"><dt>Docker</dt><dd>27.4.1 · containerd 1.7.24</dd><dt>API</dt><dd>1.47 (negotiated, minimum 1.41)</dd><dt>Storage driver</dt><dd>overlay2 on extfs</dd><dt>Logging driver</dt><dd>json-file</dd><dt>Root dir</dt><dd class="mono">/var/lib/docker</dd><dt>Rootless</dt><dd>no</dd></dl>
          </div>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm); max-width: 640px">
            <span class="sec-t">Disk usage ${bdg("info", "New")}<span class="muted" style="font-weight: var(--by-font-weight-regular)">from /system/df · reclaimable in brackets</span></span>
            ${[["Images", "3.1 GB (1.2 GB)", 25], ["Containers", "184 MB (31 MB)", 2], ["Volumes", "12.5 GB (740 MB)", 100], ["Build cache", "2.2 GB (2.2 GB)", 18]].map(([l, s, p]) => sizeBar(l, s, p).replace("grid-template-columns: 96px 1fr 104px", "grid-template-columns: 110px 1fr 140px")).join("")}
          </div>
        </div>
        <aside class="side" style="width: 440px">
          <div class="side-head"><h3 class="sec-t">Events ${bdg("info", "New")}</h3><p class="pg-sub">live from <span class="mono">docker.events</span>, kept for this tab</p></div>
          <table class="tbl dense" aria-label="Events" style="table-layout: fixed"><colgroup><col style="width: 104px"><col style="width: 150px"><col></colgroup><tbody>${ev.map((e) => `<tr><td class="mono muted">${e[0]}</td><td>${e[1]} <b>${e[2]}</b></td><td class="trunc muted" style="max-width: none">${e[3]}</td></tr>`).join("")}</tbody></table>
        </aside>
      </div>
    </div>`;
  }
  function dockerProfileSheet() {
    return sheet("New Docker host", "Docker over SSH · nothing is installed on the host", `
      <div class="fgrid">
        ${fld("Name", inp("edge-01"), { req: true })}${fld("Colour", dd("Teal"))}
        ${fld("Host", inp("10.40.2.17", { mono: true }), { req: true })}${fld("Port", inp("22", { mono: true }))}
        ${fld("Username", inp("deploy", { mono: true }), { req: true })}
        ${fld("Authentication", `<span class="segb" style="height: var(--by-size-control-md)"><span class="sel">Private key</span><span>Password</span><span>ssh-agent</span></span>`)}
        ${fld("Private key", inp("id_ed25519 · ED25519 · encrypted", { icon: "key", after: `<button class="b subtle sm" style="margin-inline-start: auto">Replace</button>` }), { full: true, hint: "Drop the key file or paste OpenSSH or PEM text. A profile secret: never logged." })}
        ${fld("Passphrase", inp("••••••••••••", { after: ic("eye", "sm") }), { full: true })}
      </div>
      ${fsec("Docker", false, "socket /var/run/docker.sock · keepalive 30 s")}
      ${fsec("Host key", false, "not trusted yet: the first connection shows its fingerprint")}
      <div class="alert" style="border-color: var(--by-color-status-danger-border); background: var(--by-color-status-danger-bg)">${ic("error-circle")}<div class="body"><span><b>SSH works, Docker's socket does not.</b> deploy@10.40.2.17 logged in, then the host refused to forward <span class="mono">/var/run/docker.sock</span> (channel open failed: administratively prohibited).</span><span class="muted">Set <span class="mono">AllowStreamLocalForwarding yes</span> (or <span class="mono">local</span>) in the host's sshd_config and reload sshd. If that is fine, check that <b>deploy</b> can read the socket (member of the <span class="mono">docker</span> group).</span></div></div>`,
      `${ic("save")}Save and connect`, `<button class="b">${ic("plug-connected")}Test connection</button>`);
  }
  function hostKeyDialog(changed = false) {
    const fp = "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E";
    return `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-label="${changed ? "Host key changed" : "Trust this host"}" style="width: 560px">
      <h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${changed ? `${ic("warning")} The identity of build-host changed` : "Trust build-host?"}</h2>
      ${changed
        ? `<div class="alert" style="border-color: var(--by-color-status-danger-border); background: var(--by-color-status-danger-bg)">${ic("error-circle")}<div class="body"><span>The key build-host.lan:22 presented is not the one you trusted on 12 Nov. The host may have been reinstalled, or someone may be in the middle of the connection. Nothing was sent to it.</span></div></div>
           <dl class="kv"><dt>Trusted</dt><dd class="mono">ED25519 · SHA256:8vKd2Lq…Rz0Tn4</dd><dt>Presented</dt><dd class="mono" style="color: var(--by-color-status-danger-fg)">ECDSA-P256 · ${fp}</dd></dl>
           <p class="pg-sub" style="white-space: normal">Replace it only after checking the new fingerprint with the host's owner, for example <span class="mono">ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub</span> on the host.</p>`
        : `<p class="pg-sub" style="white-space: normal">This is the first connection to <b>build-host.lan:22</b>. Compare the fingerprint with the one the host's owner gives you (<span class="mono">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</span>). Nothing has been sent to the host yet.</p>
           <dl class="kv"><dt>Algorithm</dt><dd>ED25519</dd><dt>Fingerprint</dt><dd><span class="idcell"><span class="mono">${fp}</span>${cp("Copy fingerprint")}</span></dd></dl>
           <p class="pg-sub" style="white-space: normal">Trusting stores the key in the profile; a different key later stops the connection.</p>`}
      <div style="display: flex; gap: var(--by-space-inline-md); justify-content: flex-end"><button class="b">Cancel</button>${changed ? dangerBtn("Replace the trusted key") : `<button class="b primary">${ic("lock-closed")}Trust and connect</button>`}</div>
    </div>`;
  }

