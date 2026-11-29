  // ---------- Connection routes (DOC-23 §10, TSK-114) ----------
  // Kinds of hop: icon and name. Example hosts only; no real system, no real secret.
  const RT_KIND = { http: ["globe", "HTTP CONNECT"], socks: ["flow", "SOCKS5"], ssh: ["lock-closed", "SSH"], cmd: ["window-console", "Command"], exec: ["code", "SSH command"], sys: ["settings", "System proxy"] };
  const RT_ROUTES = [
    { name: "prod", hops: [["socks", "proxy.corp:1080"], ["ssh", "bastion.prod:22"], ["ssh", "jump2.prod.internal:22"]], used: [["temporal", "prod-cluster"], ["docker", "build-host"], ["docker", "edge-01"]] },
    { name: "corp-proxy", hops: [["http", "https://proxy.corp:3128"]], used: [["langgraph", "agents-dev"], ["temporal", "local-dev"]] },
    { name: "teleport-lab", hops: [["cmd", "tsh proxy ssh"], ["ssh", "lab-gw.internal:22"]], used: [["docker", "lab-01"]], unconfirmed: true },
    { name: "staging-ssm", hops: [["cmd", "aws ssm start-session"]], used: [["nats", "edge-nats"]] },
    { name: "system", hops: [["sys", "HTTPS_PROXY, NO_PROXY"]], used: [["langgraph", "staging-agents"]] },
    { name: "restricted", hops: [["socks", "proxy.corp:1080"], ["exec", "bastion.prod:22 nc"]], used: [] },
  ];
  // SSH hosts: one saved login per machine, chosen by SSH hops and by Docker SSH profiles.
  const RT_HOSTS = [
    { name: "bastion-prod", addr: "bastion.prod:22", user: "deploy", auth: "Private key · id_prod", key: "ED25519 · SHA256:q7Lw3G…YoV0E", since: "12 Nov", use: "Route prod · hop 2, route restricted · hop 2", short: "2 hops" },
    { name: "jump2-prod", addr: "jump2.prod.internal:22", user: "deploy", auth: "Private key · id_prod", key: "ED25519 · SHA256:Zk4u1P…e7Hs", since: "12 Nov", use: "Route prod · hop 3", short: "1 hop" },
    { name: "docker1-prod", addr: "docker1.prod.internal:22", user: "deploy", auth: "Private key · id_prod", key: "ED25519 · SHA256:Vb8nQ2…c1Dm", since: "12 Nov", use: "Docker build-host, edge-01", short: "2 Docker hosts" },
    { name: "lab-gw", addr: "lab-gw.internal:22", user: "ops", auth: "ssh-agent", key: "ED25519 · SHA256:Hn2cX8…Lw5Q", since: "3 Nov", use: "Route teleport-lab · hop 2", short: "1 hop" },
  ];
  const rtChip = (k, label) => `<span class="chip rt-chip">${ic(RT_KIND[k][0], "sm")}<b>${RT_KIND[k][1]}</b><span class="mono">${label}</span></span>`;
  const rtChain = (hops) => `<span class="rt-chain">${hops.map(([k, l]) => rtChip(k, l)).join(`<span class="rt-arrow">${ic("chevron-right", "sm")}</span>`)}</span>`;
  const rtGrip = `<svg class="rt-grip" viewBox="0 0 16 16" aria-hidden="true"><g fill="currentColor"><circle cx="6" cy="3.5" r="1.2"/><circle cx="10" cy="3.5" r="1.2"/><circle cx="6" cy="8" r="1.2"/><circle cx="10" cy="8" r="1.2"/><circle cx="6" cy="12.5" r="1.2"/><circle cx="10" cy="12.5" r="1.2"/></g></svg>`;
  const rtRes = (cls, txt) => `<span class="rt-res ${cls}">${ic({ ok: "checkmark-circle", bad: "error-circle", warn: "warning", neu: "dismiss", run: "clock" }[cls], "sm")}${txt}</span>`;
  const rtNote = (html) => `<p class="rt-note">${ic("info", "sm")}<span>${html}</span></p>`;
  const rtTabs = [{ tool: "temporal", title: "Workflows · orders" }, { tool: "langgraph", title: "Threads" }, { tool: "docker", title: "Containers" }];
  const rtSheet = (title, sub, body, primary, extra = "", w = 760) => sheet(title, sub, body, primary, extra).replace('class="drw"', `class="drw" style="width: ${w}px"`);
  const rtUsed = (used) => used.length ? `${used.map(([t, n]) => `<span class="rt-use" title="${byId(t).label} · ${n}">${mk(t, "sm")}</span>`).join("")}<span>${used.length} profile${used.length === 1 ? "" : "s"}</span>` : '<span class="muted">Not used yet</span>';

