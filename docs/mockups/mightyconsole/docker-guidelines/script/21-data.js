  // ---------- Docker within the guidelines (TSK-371): data and the shared pieces. Hosts, projects and names are made up ----------
  HOSTS["build-host"].docker = "Docker 27.4.1";
  HOSTS["lab-box"] = { how: "tcp", sub: "tcp://lab-box.example:2375", docker: "Docker 26.1.4", cpus: 4, mem: "7.7 GiB" };
  ROLE.alice = "administrator";
  const LONG_HOST = "build-host-eu-west-1-production-replica-reporting-readonly-2026-archive-node-01";
  const LONG_REPO = "registry.example:5000/platform/reporting/orders-eu-west-1-production-replica-reporting-readonly";
  const LONG_PROJECT = "orders-eu-west-1-production-replica-reporting-readonly-2026";

  // Times are relative on the screen and absolute in the tooltip, as the app's When: [n, unit] before now.
  const NOW = Date.UTC(2026, 11, 24, 3, 52, 14);
  const SEC = { second: 1, minute: 60, hour: 3600, day: 86400, month: 2592000 };
  const UNIT_VI = { second: "giây", minute: "phút", hour: "giờ", day: "ngày", month: "tháng" };
  const span = ([n, u]) => (LANG === "vi" ? `${n} ${UNIT_VI[u]}` : `${n} ${u}${n === 1 ? "" : "s"}`);
  const absolute = ([n, u]) => new Intl.DateTimeFormat(LANG === "vi" ? "vi-VN" : "en-US", { dateStyle: "medium", timeStyle: "long", timeZone: "Asia/Ho_Chi_Minh" }).format(NOW - n * SEC[u] * 1000);
  const ago = (w) => (w ? `<span title="${at(absolute(w))}">${t("{a} ago", { a: span(w) })}</span>` : "—");
  const size = (mb) => (mb === null ? "—" : mb >= 1000 ? `${nf(mb / 1000, 1)} GB` : mb >= 100 || mb === 0 ? `${nf(mb)} ${mb === 0 ? "B" : "MB"}` : `${nf(mb, 1)} MB`);
  const plural = (n, one, many) => t(n === 1 ? one : many, { n: nf(n) });
  // "Created" is a column (Tạo lúc) and a state (Đã tạo): the state's key says so and the word is cut from it in English.
  const stateWord = (s) => t({ running: "Running", restarting: "Restarting", exited: "Exited", created: "Created (state)", paused: "Paused", dead: "Dead", removing: "Removing" }[s]).replace(" (state)", "");
  const nContainers = (n) => plural(n, "{n} container", "{n} containers");

  // [name, project, service, image, state, health, exit code, since, created, ports]
  const C = (name, project, service, image, state, health, exit, since, created, ports = "") => ({ name, project, service, image, state, health, exit, since, created, ports });
  const CONTAINERS = [
    C("shop-api-1", "shop", "api", "ghcr.io/acme/shop-api:2.4.1", "running", "healthy", null, [3, "hour"], [3, "hour"], "8000/tcp"),
    C("shop-api-2", "shop", "api", "ghcr.io/acme/shop-api:2.4.1", "running", "unhealthy", null, [3, "hour"], [3, "hour"], "8000/tcp"),
    C("shop-db-1", "shop", "db", "postgres:17.2", "running", "healthy", null, [3, "hour"], [6, "day"], "5432/tcp"),
    C("shop-web-1", "shop", "web", "nginx:1.27-alpine", "running", "", null, [3, "hour"], [6, "day"], "8080→80/tcp"),
    C("shop-worker-1", "shop", "worker", "ghcr.io/acme/shop-api:2.4.1", "restarting", "", 1, [12, "second"], [3, "hour"]),
    C("monitoring-grafana-1", "monitoring", "grafana", "grafana/grafana:11.4.0", "running", "", null, [9, "day"], [9, "day"], "3000→3000/tcp"),
    C("monitoring-prometheus-1", "monitoring", "prometheus", "prom/prometheus:v3.0.1", "running", "", null, [9, "day"], [9, "day"], "127.0.0.1:9090→9090/tcp"),
    C("registry-cache", "", "", "registry:2.8.3", "running", "", null, [9, "day"], [2, "month"], "5000→5000/tcp"),
    C("migrate-7f3a", "", "", "ghcr.io/acme/shop-api:2.4.1", "exited", "", 137, [2, "day"], [2, "day"]),
    C("nightly-backup", "", "", "postgres:17.2", "exited", "", 0, [8, "hour"], [2, "month"]),
    C("tty-debug", "", "", "busybox:1.37", "created", "", null, null, [4, "hour"]),
  ];
  const LONG_CONTAINERS = [
    C(`${LONG_PROJECT}-reporting-worker-1`, LONG_PROJECT, "reporting-worker", `${LONG_REPO}:2026.12.24-build.48213`, "running", "unhealthy", null, [3, "hour"], [3, "hour"], "127.0.0.1:18080→8080/tcp, 127.0.0.1:18443→8443/tcp, 9102/tcp"),
    C(`${LONG_PROJECT}-reporting-worker-2`, LONG_PROJECT, "reporting-worker", `${LONG_REPO}:2026.12.24-build.48213`, "restarting", "", 137, [12, "second"], [3, "hour"], "9102/tcp"),
    C("web", "", "", "nginx:1.27-alpine", "running", "", null, [3, "hour"], [6, "day"], "80→80/tcp"),
  ];
  // Every state Docker has, on one host: running with each health, paused, restarting, exited, created, dead, removing.
  const STATE_CONTAINERS = [
    C("ledger-api-1", "ledger", "api", "ghcr.io/acme/ledger:3.0.2", "running", "starting", null, [9, "second"], [9, "second"], "8000/tcp"),
    C("ledger-db-1", "ledger", "db", "postgres:17.2", "running", "healthy", null, [3, "hour"], [6, "day"], "5432/tcp"),
    C("ledger-import-1", "ledger", "import", "ghcr.io/acme/ledger:3.0.2", "running", "unhealthy", null, [3, "hour"], [6, "day"], "8000/tcp"),
    C("ledger-web-1", "ledger", "web", "nginx:1.27-alpine", "running", "", null, [3, "hour"], [6, "day"], "8443→443/tcp"),
    C("ledger-mailer-1", "ledger", "mailer", "ghcr.io/acme/ledger:3.0.2", "paused", "", null, [3, "hour"], [6, "day"]),
    C("ledger-worker-1", "ledger", "worker", "ghcr.io/acme/ledger:3.0.2", "restarting", "", 137, [12, "second"], [3, "hour"]),
    C("export-2025", "", "", "ghcr.io/acme/ledger:2.9.0", "dead", "", null, null, [2, "month"]),
    C("export-2026", "", "", "ghcr.io/acme/ledger:3.0.2", "removing", "", null, null, [2, "day"]),
    C("migrate-51c2", "", "", "ghcr.io/acme/ledger:3.0.2", "exited", "", 137, [2, "day"], [2, "day"]),
    C("nightly-dump", "", "", "postgres:17.2", "exited", "", 0, [8, "hour"], [2, "month"]),
    C("tty-check", "", "", "busybox:1.37", "created", "", null, null, [4, "hour"]),
  ];
  const DIRS = { shop: "/srv/shop", monitoring: "/srv/monitoring", [LONG_PROJECT]: "/srv/platform/reporting/orders-eu-west-1-production-replica-reporting-readonly-2026" };

  // Who uses a thing: [container, state]
  const run = (...names) => names.map((n) => [n, "running"]);
  const SHOP = [...run("shop-api-1", "shop-api-2", "shop-db-1", "shop-web-1"), ["shop-worker-1", "restarting"]];
  const IMAGES = [
    { repo: "busybox", tag: "1.37", id: "a7db1c40e2f9", size: 4.3, created: [2, "month"], by: [["tty-debug", "created"]] },
    { repo: "ghcr.io/acme/shop-api", tag: "2.4.0", id: "0c5e77b1d9a3", size: 214, created: [9, "day"], by: [] },
    { repo: "ghcr.io/acme/shop-api", tag: "2.4.1", id: "4f9a2c1e7b03", size: 216, created: [1, "day"], by: [...run("shop-api-1", "shop-api-2"), ["shop-worker-1", "restarting"], ["migrate-7f3a", "exited"]] },
    { repo: "grafana/grafana", tag: "11.4.0", id: "d1c0b6e8a524", size: 486, created: [19, "day"], by: run("monitoring-grafana-1") },
    { repo: "nginx", tag: "1.27-alpine", id: "91b8f3a07c6d", size: 48.2, created: [28, "day"], by: run("shop-web-1") },
    { repo: "postgres", tag: "17", id: "e3f7d20c9b18", size: 438, created: [33, "day"], by: [["shop-db-1", "running"], ["nightly-backup", "exited"]] },
    { repo: "postgres", tag: "17.2", id: "e3f7d20c9b18", size: 438, created: [33, "day"], by: [["shop-db-1", "running"], ["nightly-backup", "exited"]] },
    { repo: "prom/prometheus", tag: "v3.0.1", id: "6a2e9d4c0f75", size: 296, created: [26, "day"], by: run("monitoring-prometheus-1") },
    { repo: "registry", tag: "2.8.3", id: "b84c1fe06d29", size: 25.4, created: [2, "month"], by: run("registry-cache") },
  ];
  const VOLUMES = [
    { name: "monitoring_grafana", size: 38.6, by: run("monitoring-grafana-1") },
    { name: "monitoring_prometheus", size: 2140, by: run("monitoring-prometheus-1") },
    { name: "registry_data", size: 6320, by: run("registry-cache") },
    { name: "shop_pgdata", size: 1290, by: [["shop-db-1", "running"], ["nightly-backup", "exited"]] },
    { name: "shop_uploads", size: 312, by: run("shop-api-1", "shop-api-2", "shop-web-1") },
    { name: "old_reports", size: 84.1, by: [] },
  ];
  const NETWORKS = [
    { name: "bridge", driver: "bridge", scope: "local", builtIn: true, subnets: [["172.17.0.0/16", "172.17.0.1"]], by: [["registry-cache", "running"], ["migrate-7f3a", "exited"], ["nightly-backup", "exited"], ["tty-debug", "created"]] },
    { name: "host", driver: "host", scope: "local", builtIn: true, subnets: [], by: [] },
    { name: "none", driver: "null", scope: "local", builtIn: true, subnets: [], by: [] },
    { name: "backup_private", driver: "bridge", scope: "local", internal: true, subnets: [["172.20.0.0/16", "172.20.0.1"]], by: [] },
    { name: "monitoring_default", driver: "bridge", scope: "local", subnets: [["172.19.0.0/16", "172.19.0.1"]], by: run("monitoring-grafana-1", "monitoring-prometheus-1") },
    { name: "shop_default", driver: "bridge", scope: "local", subnets: [["172.18.0.0/16", "172.18.0.1"], ["172.28.0.0/16", "172.28.0.1"], ["fd00:18::/64", "fd00:18::1"]], by: SHOP },
  ];

  // ---------- Shell: the Docker pane with the row that is open, and one frame ----------
  function dkPane(sel, o = {}) {
    const host = o.host ?? "build-host";
    const S = (d, key, label, icon, x = {}) => prow(d, label, { icon, sel: sel === key, ...x });
    const group = (name, n, kids) => [S(2, name, name, "stack", { chev: kids ? "open" : "closed", meta: n }), ...(kids ?? [])];
    const body = o.none ? [] : o.long
      ? [...group(LONG_PROJECT, "1/2", [S(3, "reporting-worker-1", `${LONG_PROJECT}-reporting-worker-1`, "cube"), S(3, "reporting-worker-2", `${LONG_PROJECT}-reporting-worker-2`, "cube", { meta: t("Restarting") })]), S(2, "web", "web", "cube")]
      : o.states ? STATE_CONTAINERS.filter((c) => !c.project).reduce((rows, c) => [...rows, S(2, c.name, c.name, "cube", { meta: stateWord(c.state) })], group("ledger", "4/6", STATE_CONTAINERS.filter((c) => c.project).map((c) => S(3, c.name, c.service, "cube", c.state === "running" ? {} : { meta: stateWord(c.state) }))))
      : o.many ? [...group("ci-tools", "6"), ...group("shared-cache", "3"), ...["runner-job-47001", "runner-job-47008", "runner-job-47015", "runner-job-47022", "runner-job-47029"].map((n) => S(2, n, n, "cube"))]
      : host !== "build-host" ? [S(2, "portainer-agent", "agent", "cube"), S(2, "watchtower", "sensor-gateway", "cube")]
      : [...group("monitoring", "2"), ...group("shop", "4/5", [S(3, "shop-api-1", "shop-api-1", "cube"), S(3, "shop-api-2", "shop-api-2", "cube"), S(3, "shop-db-1", "db", "cube"), S(3, "shop-web-1", "web", "cube"), S(3, "shop-worker-1", "worker", "cube", { meta: t("Restarting") })]), S(2, "registry-cache", "registry-cache", "cube"), S(2, "migrate-7f3a", "migrate-7f3a", "cube", { meta: t("Exited") }), S(2, "nightly-backup", "nightly-backup", "cube", { meta: t("Exited") }), S(2, "tty-debug", "tty-debug", "cube", { meta: stateWord("created") })];
    const n = o.none ? [0, 0, 0, 0, 3] : o.many ? [2418, 1906, 1248, 1630, 512] : o.long ? [3, 2, 3, 3, 4] : o.states ? [11, 4, 5, 2, 4] : host !== "build-host" ? [2, 2, 4, 1, 3] : [11, 7, 9, 6, 6];
    const meta = (i) => (o.fail ? {} : { meta: nf(n[i]) });
    const tree = [
      prow(0, host, { chev: "open", mark: "on" }),
      S(1, "stats", t("Stats"), "board"),
      S(1, "containers", t("Containers"), "box-multiple", { chev: o.fail || o.none ? "" : "open", ...(o.fail ? {} : { meta: t("{n} · {up} up", { n: nf(n[0]), up: nf(n[1]) }) }) }),
      ...(o.fail ? [] : body),
      S(1, "images", t("Images"), "image", meta(2)), S(1, "volumes", t("Volumes"), "hard-drive", meta(3)), S(1, "networks", t("Networks"), "globe", meta(4)), S(1, "host", t("Host"), "server"),
      prow(0, "media-nas", { chev: "closed", mark: "off" }),
    ].join("");
    return `<aside class="m-pane layer anchor" aria-label="${t("Docker connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">Docker</div><div class="s">${t("{n} connections · {c} connected", { n: 2, c: 1 })}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">${t("Filter")}</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>
    </aside>`;
  }
  // sel: the pane's row; title: the open tab's; o: { host, long, many, none, fail, overlay }
  const dk = (sel, title, page, o = {}) => {
    const host = o.host ?? "build-host";
    const tabs = [...(sel === "containers" ? [] : [{ tool: "docker", title: t("Containers") }]), { tool: "docker", title, sel: true }];
    const plain = host === "lab-box";
    const bar = statusBar("alice", plain ? "lab-box" : "build-host").replace("TCP · TLS", "TCP").replace(/Docker · build-host/, () => `Docker · ${cut(host, "dg-sh")}`);
    // A cut tab, tree row or host in the status bar has its whole name in a tooltip.
    const tip = (html) => html.replace(/<span>([^<]+)<\/span>/g, (_, x) => `<span title="${at(x)}">${x}</span>`);
    return `<div class="mc nt dg" data-frame lang="${LANG}">${tip(titleArea(tabs, "alice"))}<div class="m-body">${rail()}${tip(dkPane(sel, o))}${content(page)}</div>${bar}${o.overlay ?? ""}</div>`;
  };

  // ---------- Pieces ----------
  // A cut text keeps its whole text in a tooltip, on hover and on focus (FullText).
  const cut = (text, cls = "", show = text) => `<span class="dg-cut ${cls}" title="${at(text)}">${show}</span>`;
  // An image is cut in its registry and path first, then in its name. The tag is never cut.
  const imageRef = (ref, cls = "") => {
    const i = ref.lastIndexOf("/") + 1, c = ref.lastIndexOf(":"), tag = c > i ? c : ref.length;
    return `<span class="dg-img mono ${cls}" title="${at(ref)}">${i ? `<span class="p">${ref.slice(0, i)}</span>` : ""}<span class="n">${ref.slice(i, tag)}</span>${c > i ? `<span class="dg-tag">${ref.slice(tag)}</span>` : ""}</span>`;
  };
  const lnk = (text, cls = "") => cut(text, `lnk ${cls}`);
  const STATE_CLS = { running: "run", restarting: "restart", created: "created", dead: "dead", paused: "paused" };
  // Docker's own sentence, whole in the tooltip.
  const sentence = (c) => (c.state === "running" ? `Up ${en(c.since)}${c.health ? ` (${c.health === "starting" ? "health: starting" : c.health})` : ""}` : c.state === "paused" ? `Up ${en(c.since)} (Paused)` : c.state === "dead" ? "Dead" : c.state === "removing" ? "Removal In Progress" : c.state === "restarting" ? `Restarting (${c.exit}) ${en(c.since)} ago` : c.state === "exited" ? `Exited (${c.exit}) ${en(c.since)} ago` : "Created");
  const en = ([n, u]) => `${n} ${u}${n === 1 ? "" : "s"}`;
  // State and Status in one cell: the word with its exit code, the health, then for how long.
  function stateCell(c) {
    const cls = c.health === "unhealthy" || (c.state === "exited" && c.exit) ? "dead" : STATE_CLS[c.state] ?? "";
    const code = c.exit === null || c.exit === undefined ? "" : ` <span class="${c.state === "exited" && c.exit ? "crit" : "muted"}">(${c.exit})</span>`;
    const bits = [`<span>${stateWord(c.state)}${code}</span>`];
    if (c.health) bits.push(`<span class="${c.health === "unhealthy" ? "crit" : "muted"}">${t(c.health)}</span>`);
    if (c.since) bits.push(`<span class="muted">${c.state === "running" || c.state === "paused" ? span(c.since) : t("{a} ago", { a: span(c.since) })}</span>`);
    return `<span class="dg-st" title="${at(sentence(c))}"><span class="stg ${cls}"></span><span class="tx">${bits.join('<span class="muted"> · </span>')}</span></span>`;
  }
  const dotOf = (s) => (s === "running" ? "run" : "");
  // "Used by": two names (one in the narrow Images table when there are more), then "+n more", which takes the focus and lists every name.
  function usedBy(list, room = 2) {
    const shown = list.length > 2 ? room : 2;
    if (!list.length) return '<span class="muted">—</span>';
    const every = list.map(([n, s]) => `${n} (${s})`).join(", ");
    return `<span class="dg-ub">${list.slice(0, shown).map(([n, s]) => `<span class="u"><span class="stg ${dotOf(s)}"></span>${lnk(n)}</span>`).join("")}${list.length > shown ? `<span class="muted more" tabindex="0" title="${at(every)}">${t("+{n} more", { n: list.length - shown })}</span>` : ""}</span>`;
  }
  const box = (on, label) => `<span class="box${on ? " on" : ""}" role="checkbox" aria-checked="${on === "some" ? "mixed" : !!on}" aria-label="${at(label)}">${on ? ic(on === "some" ? "subtract" : "checkmark") : ""}</span>`;
  const chips = (items, on) => `<span class="chips">${items.map(([k, n]) => `<span class="chip${k === on ? " sel" : ""}" role="button" aria-pressed="${k === on}">${t(k)} <span class="n">${nf(n)}</span></span>`).join("")}</span>`;
  const liveBdg = () => bdg("ok", t("Live"));
  const foot = (left, right = "") => `<div class="pg-foot"><span class="dg-cut" title="${at(left.replace(/<[^>]+>/g, ""))}">${left}</span><span class="flex"></span>${right ? `<span class="dg-nw">${right}</span>` : ""}</div>`;
  // The first read failed: what failed, what to do for this cause, the server's message behind Details.
  const CAUSE = {
    unreachable: ["Check that Docker is running on {h}.", "Unavailable · Docker did not answer /info: connection closed before message completed"],
    refused: ["The account this connection signs in with is not allowed to use Docker on {h}.", "PermissionDenied · SSH works, Docker's socket does not: /var/run/docker.sock is there, but deploy cannot read and write it. Add deploy to the docker group (sudo usermod -aG docker deploy) and connect again."],
    slow: ["Docker on {h} is slow to answer. Try again in a moment.", "Unavailable · Docker did not answer /system/df within 30 s"],
  };
  const failedRead = (what, host = "build-host", cause = "unreachable") => `<div class="nt-err">${al("bad", "error-circle", what, t(CAUSE[cause][0], { h: host }), "").replace(/<\/div><\/div>$/, `<details open class="dg-det"><summary>${t("Details")}</summary><span class="mono" lang="en">${CAUSE[cause][1]}</span></details><div class="aa"><button class="b primary nsm">${t("Retry")}</button></div></div></div>`)}</div>`;
  // A later read failed: the data stays and the alert says from when it is.
  const failedAgain = () => `<div class="dg-stale">${al("bad", "error-circle", t("Unable to update, showing {time}", { time: "10:52:14" }), `<span lang="en">the connection was closed</span>`, `<button class="b nsm">${t("Retry")}</button>`)}</div>`;
  const sec = (title, body, extra = "") => `<section class="nt-sec"><div class="nt-sh"><h3>${title}</h3>${extra}</div>${body}</section>`;
  // DescriptionList: [term, value, { tip, copy, html }]
  const dl = (label, rows, cls = "") => `<dl class="nt-dl ${cls}" aria-label="${at(label)}">${rows.map(([k, v, o = {}]) => `<dt title="${at(k)}">${k}</dt><dd>${o.html ? v : `<span class="x ${o.mono ? "mono" : ""}" title="${at(o.tip ?? String(v).replace(/<[^>]+>/g, ""))}">${v}</span>`}${o.copy ? `<span class="cp" title="${at(t("Copy {w}", { w: t(o.copy) }))}">${ic("copy")}</span>` : ""}</dd>`).join("")}</dl>`;
  const closedSec = (title, n) => `<div class="nt-sh dg-fold" role="button" aria-expanded="false">${ic("chevron-right", "sm")}<h3>${title}</h3><span class="muted">${n}</span></div>`;
  // Names with their values hidden until shown (a container's environment, a volume's driver options): [name, value], value null while hidden, so it is nowhere in the page.
  const hiddenSec = (title, label, count, rows) => sec(title, tbl(label, [["", W(200, 340)], ["", 0], ["", 76]], rows.map(([n, v = null]) => `<tr>${td(cut(n, "mono"))}<td class="mono dg-val${v === null ? " muted" : ""}">${v ?? "••••••••••••"}</td><td class="r act"><button class="b ib" title="${at(t(v === null ? "Show {n}" : "Hide {n}", { n }))}" aria-pressed="${v !== null}">${ic(v === null ? "eye" : "eye-off")}</button><button class="b ib" title="${at(t("Copy {w}", { w: t("the value of {n}", { n }) }))}">${ic("copy")}</button></td></tr>`), "sm dg-in dg-nohead"), `<span class="muted dg-cut">${count}</span><span class="flex"></span>${btn("eye", t("Show all"), "subtle nsm")}`);
  const inspectBtn = () => btn("code", t("Inspect"));
  const item = (icon, label, cls = "", why = "") => `<div class="mi ${cls}${why ? " dis dg-why" : ""}" role="menuitem"${why ? ' aria-disabled="true"' : ""}>${ic(icon, "sm")}<span>${label}${why ? `<small>${why}</small>` : ""}</span></div>`;
  const skeleton = (rows = 3) => `<div class="dg-skel" aria-busy="true">${"<span class='skel'></span>".repeat(rows)}</div>`;
