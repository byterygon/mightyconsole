  // ---------- Data (the hosts and containers of the approved Docker frames, shell-and-tools section 8; made up) ----------
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging", n: 2 },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging", n: 0 },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure", n: 2 },
    { id: "docker", label: "Docker", slug: "docker", hex: "2496ED", cat: "Infrastructure", n: 4 },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents", n: 0 },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents", n: 0 },
  ];
  const CATS = ["Messaging", "Infrastructure", "Workflows and agents"];
  const byId = (id) => TOOLS.find((x) => x.id === id);
  // Roles from the catalogue (authz/catalogue.rs): viewer docker.read; operator + docker.write, docker.exec; admin + docker.destroy.
  // docker.compose.up is proposed here (Open question 116), held by admin only.
  const P = {
    alice: { n: "Alice Martin", i: "AM", e: "alice.martin@example.org" },
    bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" },
    dan: { n: "Dan Okafor", i: "DO", e: "dan.okafor@example.org" },
    finn: { n: "Finn Nolan", i: "FN", e: "finn.nolan@example.org" },
  };
  const ROLE = { alice: "admin", bob: "operator", dan: "viewer", finn: "no role" };

  // ---------- Language: frames are written in English; t() gives Vietnamese when the sheet asks for it ----------
  let LANG = "en";
  const MISSING = new Set();
  const t = (s, vars) => {
    let out = s;
    if (LANG === "vi") { if (VI[s] !== undefined) out = VI[s]; else MISSING.add(s); }
    return vars ? out.replace(/\{(\w+)\}/g, (_, k) => vars[k]) : out;
  };
  const nf = (x, d = 0) => new Intl.NumberFormat(LANG === "vi" ? "vi-VN" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);

  // The hosts. build-host is the approved frames' SSH host; the other three show where Compose's actions differ.
  const HOSTS = {
    "build-host": { how: "ssh", sub: "deploy@build-host.lan:22 · ED25519", docker: "Docker 27.4.1", cpus: 8, mem: "31.3 GiB" },
    "media-nas": { how: "tcp", sub: "tcp://media-nas.lan:2376 · TLS", docker: "Docker 26.1.4", cpus: 4, mem: "15.5 GiB" },
    "legacy-01": { how: "ssh", sub: "ops@legacy-01.corp:22 · RSA", docker: "Docker 24.0.9", cpus: 4, mem: "7.7 GiB" },
    "ci-runner": { how: "ssh", sub: "runner@ci-runner.corp:22 · ED25519", docker: "Docker 27.3.1", cpus: 16, mem: "62.8 GiB" },
  };

  // Running containers on build-host, one stats sample (2 s): CPU % where 100 is one CPU, as docker stats.
  // [name, project, service, cpu %, mem MiB, mem limit MiB | null, net in kB/s, out kB/s, block read kB/s, write kB/s, pids, state]
  const ST = [
    ["shop-web-1", "shop", "web", 1.8, 24.6, null, 38, 41, 0, 4, 9, "running"],
    ["shop-api-1", "shop", "api", 24.3, 412, 512, 120, 96, 0, 12, 31, "running"],
    ["shop-api-2", "shop", "api", 21.7, 398, 512, 112, 88, 0, 8, 30, "running"],
    ["shop-db-1", "shop", "db", 8.9, 1147, null, 64, 210, 1200, 3400, 22, "running"],
    ["shop-worker-1", "shop", "worker", null, null, 256, null, null, null, null, null, "restarting"],
    ["monitoring-prometheus-1", "monitoring", "prometheus", 3.6, 318, null, 24, 6, 0, 140, 14, "running"],
    ["monitoring-grafana-1", "monitoring", "grafana", 0.7, 96, null, 2, 1, 0, 0, 17, "running"],
    ["registry-cache", "", "", 0.4, 41, null, 0, 0, 0, 0, 8, "running"],
  ];
  // Not running, so not sampled: the footer counts them.
  const STOPPED = ["nightly-backup", "tty-debug", "migrate-7f3a"];
  const sum = (rows, i) => rows.reduce((a, r) => a + (r[i] ?? 0), 0);

  const check = (label, on, dis) => `<span class="check${dis ? " dis" : ""}" role="checkbox" aria-checked="${on}"><span class="box${on ? " on" : ""}">${on ? ic("checkmark") : ""}</span>${label}</span>`;
  // A button or menu item that a role does not allow: off, with the reason on hover (DOC-25 §4).
  const offBtn = (label, why, cls = "") => `<button class="b dis ${cls}" disabled title="${at(why)}">${label}</button>`;
  const need = (perm, role, host = "build-host") => t("Needs {p} on {h}. Your role there, {r}, does not include it.", { p: perm, h: host, r: t(role) });
