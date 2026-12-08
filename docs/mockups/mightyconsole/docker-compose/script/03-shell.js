  // ---------- Shell (as the running app draws it; the NATS monitor mockup's, with Docker selected) ----------
  function titleArea(tabs, acct) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="${t("Expand the tool list")}">${ic("panel-left-contract")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((x) => `<div class="m-tab${x.sel ? " sel" : ""}" role="tab">${x.tool ? mk(x.tool, "sm") : ic(x.icon, "sm")}<span>${x.title}</span>${x.live ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">${t("Search commands")}</span>${kbd("Ctrl+K")}</button>
      <button class="b ib" aria-label="${t("Settings")}">${ic("settings")}</button>
      <button class="b ib" aria-label="${t("Help")}">${ic("question-circle")}</button>
      <button class="acct" aria-label="Account: ${P[acct].n}">${P[acct].i}</button>
    </header>`;
  }
  function statusBar(user, host, state = "Connected") {
    const h = HOSTS[host];
    return `<footer class="m-status">
      <span class="it fg">${mk("docker", "sm")}Docker · ${host}</span><span class="it"><span class="dot${state === "Connected" ? "" : " off"}"></span>${t(state)}</span>
      ${state === "Connected" ? `<span class="it">${h.docker} · ${h.how === "ssh" ? t("over SSH") : "TCP · TLS"}</span>` : ""}
      <span class="flex"></span>
      <span class="it">${ic("person")}${P[user].n} · ${t(ROLE[user])}</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0</span>
    </footer>`;
  }
  const rail = () => `<nav class="m-rail" aria-label="Tools">${CATS.map((c) => TOOLS.filter((x) => x.cat === c).map((x) => `<div class="m-nav-item${x.id === "docker" ? " sel" : ""}" title="${x.label}"><span class="markbox">${mk(x.id)}</span></div>`).join("")).join('<div class="m-nav-sep"></div>')}</nav>`;

  // The Docker pane (§10.4): the open host's Stats (new), Containers grouped by Compose project, Images, Volumes, Networks, Host.
  const prow = (d, label, o = {}) => `<div class="m-row${o.sel ? " sel" : ""}${o.err ? " err" : ""}${o.dim ? " dim" : ""}" role="treeitem" style="padding-inline-start: calc(var(--by-space-inline-sm) + ${d} * var(--by-space-4))">${o.chev ? ic(o.chev === "open" ? "chevron-down" : "chevron-right", "chev") : '<span class="sp"></span>'}${o.mark ? `<span class="markbox">${mk("docker", "sm")}<span class="pd${o.mark === "off" ? " off" : ""}"></span></span>` : ic(o.icon, "ri")}<span>${label}</span>${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div>`;
  // What each host's Containers folder holds: [project or "", running count, total, services or containers]
  const TREE = {
    "build-host": { counts: "11 · 7 up", groups: [["shop", ["web", "api", "db", "worker"], "5"], ["monitoring", null, "2"]], loose: ["registry-cache", "nightly-backup", "tty-debug", "migrate-7f3a"], other: { images: 14, volumes: 6, networks: 5 } },
    "media-nas": { counts: "6 · 6 up", groups: [["media", ["jellyfin", "sonarr", "radarr", "qbittorrent"], "4"]], loose: ["portainer-agent", "watchtower"], other: { images: 9, volumes: 7, networks: 3 } },
    "legacy-01": { counts: "4 · 4 up", groups: [["billing", ["app", "cron", "redis"], "3"]], loose: ["node-exporter"], other: { images: 6, volumes: 2, networks: 3 } },
    "ci-runner": { counts: "9 · 6 up", groups: [], loose: ["runner-1", "runner-2", "runner-3", "runner-4", "buildkitd", "registry-mirror"], other: { images: 41, volumes: 12, networks: 2 } },
  };
  function pane({ host = "build-host", sel = "stats", down = false, also = [] } = {}) {
    const T = TREE[host];
    const kids = [];
    for (const [p, svcs, n] of T.groups) {
      const isDown = down && p === "shop";
      kids.push(prow(2, p, { chev: svcs && !isDown ? "open" : "closed", icon: "stack", meta: isDown ? t("Down") : n, sel: sel === p, dim: isDown }));
      if (svcs && !isDown) for (const s of svcs) kids.push(prow(3, s, { icon: "cube", meta: s === "api" ? "2" : s === "worker" ? '<span class="stg restart"></span>' : "" }));
    }
    // Another running project, for the frames about reports (started from a CI runner through DOCKER_HOST).
    for (const p of also) kids.push(prow(2, p, { chev: "closed", icon: "stack", meta: "2", sel: sel === p }));
    for (const c of T.loose) kids.push(prow(2, c, { icon: "cube", meta: STOPPED.includes(c) ? '<span class="stg"></span>' : "" }));
    const counts = down && host === "build-host" ? "6 · 2 up" : also.length ? "13 · 9 up" : T.counts;
    const tree = [
      prow(0, host, { chev: "open", mark: "on" }),
      prow(1, t("Stats"), { icon: "board", sel: sel === "stats" }),
      prow(1, t("Containers"), { chev: "open", icon: "box-multiple", meta: counts, sel: sel === "containers" }),
      ...kids,
      prow(1, t("Images"), { icon: "image", meta: String(T.other.images) }),
      prow(1, t("Volumes"), { icon: "hard-drive", meta: String(T.other.volumes) }),
      prow(1, t("Networks"), { icon: "globe", meta: String(T.other.networks) }),
      prow(1, t("Host"), { icon: "server", sel: sel === "host" }),
      ...Object.keys(HOSTS).filter((h) => h !== host).map((h) => prow(0, h, { chev: "closed", mark: "off" })),
    ].join("");
    return `<aside class="m-pane layer anchor" aria-label="${t("Docker connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">Docker</div><div class="s">${t("{n} connections · {c} connected", { n: 4, c: 1 })}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">${t("Filter")}</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>
    </aside>`;
  }
  const content = (inner) => `<main class="m-content layer">${inner}</main>`;
  // One frame: the title area with its tabs, rail, pane, the page, the status bar, and overlays.
  const TABS = () => ({
    stats: { tool: "docker", title: t("Stats · {h}", { h: "build-host" }), live: true },
    containers: { tool: "docker", title: t("Containers") },
    shop: { tool: "docker", title: "shop" },
    api: { tool: "docker", title: "shop-api-1" },
    media: { tool: "docker", title: "media" },
    billing: { tool: "docker", title: "billing" },
    reports: { tool: "docker", title: "reports" },
    cistats: { tool: "docker", title: t("Stats · {h}", { h: "ci-runner" }), live: true },
  });
  const frame = ({ user = "alice", host = "build-host", tab = "stats", page, overlay = "", state = "Connected", paneOpts = {}, tabs = ["containers", "stats", "shop"] }) => {
    const list = [...new Set([...tabs, tab])].map((k) => ({ ...TABS()[k], sel: k === tab }));
    return `<div class="mc" data-frame lang="${LANG}">${titleArea(list, user)}<div class="m-body">${rail()}${pane({ host, ...paneOpts })}${content(page)}</div>${statusBar(user, host, state)}${overlay}</div>`;
  };
