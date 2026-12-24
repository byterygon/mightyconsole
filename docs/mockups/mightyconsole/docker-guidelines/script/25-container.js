  // ---------- A container's Overview: health and Terminal in one place each ----------
  const CVIEWS = [["overview", "Overview"], ["logs", "Logs"], ["stats", "Stats"], ["terminal", "Terminal"], ["files", "Files"], ["inspect", "Inspect"]];
  function containerPage(o = {}) {
    const L = o.long, S = o.stopped;
    const name = L ? `${LONG_PROJECT}-reporting-worker-1` : S ? "migrate-7f3a" : o.bad ? "shop-api-2" : "shop-api-1";
    if (o.gone) return goneP(name, t("Back to Containers"));
    if (o.fail) return `<div class="pg">${phead({ title: name, sub: "build-host" })}<div class="pg-region">${failedRead(t("Unable to read the container {n}", { n: name }))}</div></div>`;
    const image = L ? `${LONG_REPO}:2026.12.24-build.48213` : "ghcr.io/acme/shop-api:2.4.1";
    const project = L ? LONG_PROJECT : S ? "" : "shop";
    const health = S ? "" : L || o.bad ? "unhealthy" : "healthy";
    const badges = `${S ? `<span class="stg dead">${t("Exited")}</span>` : `<span class="stg ${health === "unhealthy" ? "dead" : "run"}">${t("Running")}</span>`}${health ? bdg(health === "unhealthy" ? "bad" : "ok", t(health)) : ""}`;
    const sub = `${S ? t("exited ({c}) {a} ago", { c: 137, a: span([2, "day"]) }) : t("up {a}", { a: span([3, "hour"]) })} · build-host · <span class="mono">5b1e0c97fa34</span>${project ? ` · ${t("project {p}, service {s}", { p: `<b>${project}</b>`, s: `<b>${L ? "reporting-worker" : "api"}</b>` })}` : ""} · <span class="lnk mono">${image}</span>`;
    const acts = `${S ? btn("play", t("Start")) : btn("stop", t("Stop"))}${btn("arrow-clockwise", t("Restart"))}${more(name)}`;
    const fact = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    const facts = `<dl class="facts dg-facts" aria-label="${t("Facts")}">${fact(t("Created"), ago(S ? [2, "day"] : [3, "hour"]))}${fact(t("Started"), `${ago(S ? [2, "day"] : [3, "hour"])} · ${t("{n} restarts", { n: 0 })}`)}${fact(t("Restart policy"), S ? "no" : "unless-stopped")}${fact(t("Limits"), S ? t("none") : "0.5 CPU · 512 MiB".replace(".", LANG === "vi" ? "," : "."))}${fact(t("User"), S ? t("image default") : '<span class="mono">node</span>')}</dl>`;
    const link = (n, rest) => `<span class="dg-line">${lnk(n, "mono")}<span class="dg-nw muted">${rest}</span></span>`;
    const net = L ? `${LONG_PROJECT}_reporting_private` : S ? "bridge" : "shop_default";
    const process = dl(t("Process"), [[t("Command"), L ? "worker --queue orders-eu-west-1-production --concurrency 32 --report-to https://reports.example/ingest/orders" : S ? "node migrate.js --to latest" : "node server.js", { mono: true }], ["Entrypoint", S ? t("none") : L ? "/usr/local/bin/reporting-entrypoint" : "docker-entrypoint.sh", { mono: !S }], [t("Working dir"), "/app", { mono: true }], ["TTY", t("no")]]);
    const conns = dl(t("Connections"), [
      [t("Networks"), S ? link("bridge", "") : link(net, `· 172.18.0.2 <span class="cp" title="${at(t("Copy {w}", { w: t("IP address") }))}">${ic("copy")}</span>`), { html: true }],
      [t("Ports"), S ? t("none") : L ? `<span class="dg-stack mono">${cut("127.0.0.1:18080 → 8080/tcp")}${cut("127.0.0.1:18443 → 8443/tcp")}${cut(t("{p} (not published)", { p: "9102/tcp" }))}</span>` : cut(t("{p} (not published)", { p: "8000/tcp" }), "mono"), { html: true }],
      [t("Mounts"), S ? t("none") : L ? `<span class="dg-stack">${link(`${LONG_PROJECT}_reporting_archive`, "→ <span class='mono'>/archive</span> · volume, ro")}<span class="dg-line">${cut("/etc/platform/reporting/orders-eu-west-1-production.yaml", "mono")}<span class="dg-nw muted">→ <span class="mono">/config</span> · bind, ro</span></span></span>` : link("shop_uploads", "→ <span class='mono'>/data/uploads</span> · volume, rw"), { html: true }],
    ]);
    const env = S ? [] : L ? ["DATABASE_URL", "ORDERS_EU_WEST_1_PRODUCTION_REPLICA_REPORTING_READONLY_ARCHIVE_PARTITION_BATCH_SIZE", "REPORT_FORMAT"] : ["DATABASE_URL", "LOG_LEVEL", "NODE_ENV", "PORT", "UPLOAD_DIR"];
    const envSec = sec(t("Environment"), env.length ? tbl(t("Environment variables"), [["", W(200, 340)], ["", 0], ["", 76]], env.map((e) => `<tr>${td(cut(e, "mono"))}${td("••••••••••••", "mono muted")}<td class="r act"><button class="b ib" title="${at(t("Show {n}", { n: e }))}">${ic("eye")}</button><button class="b ib" title="${at(t("Copy {w}", { w: t("the value of {n}", { n: e }) }))}">${ic("copy")}</button></td></tr>`), "sm dg-in dg-nohead") : emptyIn("list", t("No environment variables.")), env.length ? `<span class="muted dg-cut">${t("{n} variables · values hidden until shown", { n: env.length })}</span><span class="flex"></span>${btn("eye", t("Show all"), "subtle nsm")}` : "");
    const res = (ok, ts, text) => `<div class="dg-res">${ic(ok ? "checkmark-circle" : "error-circle", `sm ${ok ? "ok" : "bad"}`)}<span class="mono">${ts}</span>${cut(text, "muted")}</div>`;
    const good = `${t("exit {code}", { code: 0 })} · {"status":"ok"}`, bad = `${t("exit {code}", { code: 22 })} · curl: (22) The requested URL returned error: 503`;
    const healthSec = `<section class="nt-sec"><div class="nt-sh"><h3>${t("Health check")}</h3>${health ? `<span class="muted">${t("every {n} s", { n: 30 })}</span>` : ""}</div>${health ? `<p class="mono muted dg-cmd">${L ? "/usr/local/bin/reporting-healthcheck --queue orders-eu-west-1-production --timeout 30s" : "curl -f http://localhost:8000/health"}</p><div>${["10:52:01", "10:51:31", "10:51:01", "10:50:31", "10:50:01"].map((x, i) => (health === "unhealthy" && i < 4 ? res(false, x, bad) : res(true, x, good))).join("")}</div>` : emptyIn("checkmark-circle", t("The container has no health check."))}</section>`;
    const evs = S ? "" : [["10:51:36", health === "unhealthy" ? "health_status: unhealthy" : "exec_die"], ["10:50:58", "exec_start: sh"], ["10:50:58", "exec_create: sh"]].map(([a, b]) => `<div class="dg-res"><span class="mono">${a}</span>${cut(b)}</div>`).join("");
    const evSec = `<section class="nt-sec"><h3>${t("Recent events")}</h3>${evs ? `<div>${evs}</div>` : emptyIn("history", t("No events since this tab opened"))}</section>`;
    const killed = S ? `<p class="dg-crit">${t("Killed for running out of memory.")}</p>` : "";
    return `<div class="pg">${phead({ title: name, badges, sub, copy: t("Copy {w}", { w: t("container ID") }), actions: acts })}${tabs(CVIEWS, "overview")}<div class="pg-region dg-tabbed">${o.stale ? failedAgain() : ""}<div class="nt-split"><div class="nt-read"><div>${facts}${killed}<div class="nt-2 dg-pc${narrow() ? " one" : ""}">${process}${conns}</div>${envSec}${closedSec("Labels", S ? 0 : 11)}</div></div><aside class="nt-pane dg-aside" aria-label="${t("Health and events")}">${healthSec}${evSec}</aside></div></div></div>`;
  }

  // ---------- A Compose project: its merged logs, and its containers with rows selected ----------
  const composeBtn = () => `<button class="b" aria-haspopup="menu">${ic("stack")}Compose${ic("chevron-down", "sm")}</button>`;
  const projectHead = (p, list, extra = "") => phead({ title: p, badges: bdg("neu", t("Compose project")), sub: `build-host · ${words(list)} · ${DIRS[p]}`, actions: `${extra}${composeBtn()}` });
  const ptabs = (n, on) => tabs([["containers", "Containers", n], ["logs", "Logs"], ["stats", "Stats"]], on);
  const shopRows = () => CONTAINERS.filter((c) => c.project === "shop");
  function projectContainers() {
    const list = shopRows(), picked = ["shop-api-1", "shop-api-2"];
    return `<div class="pg">${projectHead("shop", list, bulk(2))}${ptabs(5, "containers")}<div class="pg-bar">${cBar({ project: true, counts: [["All", 5], ["Running", 4], ["Stopped", 0], ["Problems", 2]] })}</div><div class="pg-region">${cTable(list, { picked, all: "some", project: true })}${foot(lastEvent())}</div></div>`;
  }
  // A source is its service, with its number when the service has more than one container. The project is the page's title.
  const LOG = [
    ["api-1", "GET /orders 200 14 ms"], ["api-2", "GET /health 503 2 ms"], ["db", "LOG:  checkpoint starting: time"], ["web", '172.18.0.1 "GET /orders HTTP/1.1" 200 1843'], ["api-1", "POST /orders 201 38 ms"],
    ["worker", "Error: connect ECONNREFUSED queue.example:5672"], ["worker", "    at TCPConnectWrap.afterConnect [as oncomplete] (node:net:1611:16)"], ["worker", "[shop-worker-1 stopped, exit code 1]"], ["api-2", "warn upstream timed out after 2000 ms"], ["api-1", "GET /orders/48213 200 9 ms"],
    ["web", '172.18.0.1 "GET /assets/app.css HTTP/1.1" 304 0'], ["db", "LOG:  checkpoint complete: wrote 214 buffers (1.3%)"], ["api-1", "GET /health 200 1 ms"], ["api-2", "GET /health 503 2 ms"], ["web", '172.18.0.1 "POST /orders HTTP/1.1" 201 512'],
  ];
  function projectLogs(o = {}) {
    const p = o.long ? LONG_PROJECT : "shop";
    const SVC = ["auth", "billing", "cart", "catalog", "gateway", "mailer", "orders", "queue", "search", "web"];
    const list = o.long ? LONG_CONTAINERS.slice(0, 2) : o.many ? SVC.map((n) => C(`shop-${n}-1`, "shop", n, "", "running", "", null, [3, "hour"], [3, "hour"])) : shopRows();
    const lines = o.long ? LOG.slice(0, 9).map(([, x], i) => [`reporting-worker-${1 + (i % 2)}`, i === 3 ? `${x} ${"orders-eu-west-1-production-replica ".repeat(8)}` : x]) : o.many ? LOG.map(([, x], i) => [SVC[(i * 7) % 10], x]) : LOG;
    const names = [...new Set(lines.map((l) => l[0]))].sort((a, b) => a.localeCompare(b));
    const bar = `<div class="pg-bar dg-logbar"><span class="chips dg-svc">${names.map((n) => `<span class="chip sel" role="button" aria-pressed="true">${cut(n)}</span>`).join("")}</span><span class="in val dg-sel"><span class="t">${t("Last 100 lines each")}</span>${ic("chevron-down", "sm")}</span>${check(t("Timestamps"), true)}${check(t("Wrap"), !!o.long)}<span class="dg-end">${bdg("ok", o.quiet ? t("Live") : t("Live · {n} lines/s", { n: 6 }))}${btn("stop", t("Stop"), "subtle nsm")}</span></div>`;
    const log = `<div class="logv dg-log${o.long ? " wrap" : ""}" role="log">${o.quiet ? `<p class="dg-wait">${t("Waiting for the first line…")}</p>` : lines.map(([s, x], i) => `<div class="ln" style="border-inline-start-color: var(--by-chart-cat-${(names.indexOf(s) % 8) + 1})"><span class="ts">10:52:${String(i + 1).padStart(2, "0")}</span><span class="dg-src"><span class="sw" style="background: var(--by-chart-cat-${(names.indexOf(s) % 8) + 1})"></span>${cut(s)}</span><span class="tx" title="${at(x)}">${x.replace(/</g, "&lt;")}</span></div>`).join("")}</div>`;
    return `<div class="pg">${projectHead(p, list)}${ptabs(list.length, "logs")}${bar}<div class="pg-region">${log}${foot(t("Following {a} of {n} containers", { a: o.long ? 2 : o.many ? 10 : 4, n: list.length }))}</div></div>`;
  }
