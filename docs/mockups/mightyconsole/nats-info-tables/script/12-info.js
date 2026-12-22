
  // ---------- 1 · A stream's Info and Configuration tabs (StreamTab.tsx) ----------
  // ORDERS on edge-nats, the numbers of the approved NATS mockups; bytes 840 MiB of 1 GiB.
  const ST = {
    ORDERS: { name: "ORDERS", badge: "file · limits", subjects: "orders.>", rep: 3, cluster: "nats-eu", msgs: 1284507, deleted: 4117, bytes: num(840, "MiB"), subj: 6214, cons: 10, first: "12 days", last: "0 s", fs: 1038001, ls: 2326624,
      limits: () => [meter(t("Bytes"), num(840, "MiB"), num(1, "GiB"), 82), meter(t("Messages"), nf(1284507), null), meter(t("Age"), du2("12 days"), du2("30 days"), 40)],
      line: "Discard old: at a limit the oldest messages go first.",
      top: [["orders.created", 512340], ["orders.paid", 401220], ["orders.shipped", 288104], ["orders.eu.created", 61877], ["orders.refund.requested", 14209]],
      peers: [["nats-1", "leader"], ["nats-2", "current", 0], ["nats-3", "current", 0]] },
    INVENTORY: { name: "INVENTORY", badge: "file · limits", subjects: "stock.>", rep: 3, cluster: "nats-eu", msgs: 5000000, deleted: 0, bytes: num(1.9, "GiB", 1), subj: 18402, cons: 3, first: "30 days", last: "1 s", fs: 1, ls: 5000000,
      limits: () => [meter(t("Bytes"), num(1.9, "GiB", 1), null), meter(t("Messages"), nf(5000000), nf(5000000), 100, { discardNew: true }), meter(t("Age"), du2("30 days"), du2("30 days"), 100, { aging: true })],
      line: "Discard new: at a limit new messages are refused.",
      top: [["stock.adjusted", 2904112], ["stock.reserved", 1502008], ["stock.released", 588213], ["stock.counted", 5667]],
      peers: [["nats-2", "leader"], ["nats-1", "current", 0], ["nats-3", "current", 0]] },
    ORDERS_V2: { name: "ORDERS_V2", badge: "file · limits", subjects: "orders.v2.>", rep: 1, cluster: "", msgs: 0, deleted: 0, bytes: num(0, "B"), subj: 0, cons: 0, first: "", last: "",
      limits: () => [meter(t("Bytes"), num(0, "B"), num(1, "GiB"), 0), meter(t("Messages"), "0", null), meter(t("Age"), "—", du2("30 days"), 0)],
      line: "Discard old: at a limit the oldest messages go first.", top: [], peers: [] },
    AUDIT_MIRROR: { name: "AUDIT_MIRROR", badge: "file · limits", mirror: "AUDIT", subjects: "", rep: 3, cluster: "nats-eu", msgs: 2210380, deleted: 0, bytes: num(1.2, "GiB", 1), subj: 88, cons: 0, first: "61 days", last: "0 s", fs: 118204, ls: 2328583,
      limits: () => [meter(t("Bytes"), num(1.2, "GiB", 1), num(5, "GiB"), 24), meter(t("Messages"), nf(2210380), null), meter(t("Age"), du2("61 days"), null)],
      line: "Discard old: at a limit the oldest messages go first.",
      top: [["audit.login", 1804113], ["audit.role.changed", 311020], ["audit.export", 95247]],
      peers: [["nats-3", "leader"], ["nats-1", "current", 0], ["nats-2", "catching up", 4210]], sources: [["AUDIT", 4210, "audit.>"]] },
    LONG: { name: LONG, badge: "file · work queue", subjects: "orders.eu-west-1.production.replica.reporting.>, orders.eu-west-1.production.replica.archive.>, orders.eu-central-1.>", rep: 5, cluster: "nats-eu-west-1-production-cluster-blue", msgs: 98412004507, deleted: 1204551, bytes: num(1204.8, "GiB", 1), subj: 1204551, cons: 128, first: "412 days", last: "14 min", fs: 104221038001, ls: 202634247059,
      limits: () => [meter(t("Bytes"), num(1204.8, "GiB", 1), num(1536, "GiB"), 78), meter(t("Messages"), nf(98412004507), nf(120000000000), 82), meter(t("Age"), du2("412 days"), null)],
      line: "Work queue: a message goes once a consumer acknowledges it.",
      top: [["orders.eu-west-1.production.replica.reporting.customer.address.changed", 51204118220], ["orders.eu-west-1.production.replica.reporting.customer.created", 30118204551], ["orders.eu-west-1.production.replica.archive.partition-01.closed", 17089681736]],
      peers: [["nats-eu-west-1-production-blue-01.internal.example", "leader"], ["nats-eu-west-1-production-blue-02.internal.example", "current", 0], ["nats-eu-west-1-production-blue-03.internal.example", "catching up", 1204551]] },
  };
  function du2(s) { return LANG === "vi" ? s.replace(/ days?$/, " ngày") : s; }

  function streamHead(s, o = {}) {
    const title = `${bdg("neu", t(s.badge))}${s.mirror ? bdg("info", t("mirror of {n}", { n: s.mirror })) : ""}`;
    const place = ["edge-nats", s.subjects ? t("subjects {s}", { s: `<span class="mono">${s.subjects.replace(/>/g, "&gt;")}</span>` }) : "", s.cluster ? t("{r} replicas on cluster {c}", { r: s.rep, c: s.cluster }) : t("{r} replica", { r: s.rep })].filter(Boolean).join(" · ");
    return `${phead({ title: s.name, copy: t("Copy stream name"), badges: title, sub: place, actions: `${auto(o.bad ? { bad: o.bad, every: true } : {})}${refresh()}${btn("edit", t("Edit"), s.mirror ? "dis" : "", s.mirror ? " disabled" : "")}${more(s.name)}` })}
      ${s.mirror ? `<p class="nt-ro">${t("A mirror of {n}, whose settings follow the origin.", { n: s.mirror })}</p>` : ""}`;
  }
  const streamTabs = (s, on) => tabs([["info", "Info"], ["messages", "Messages"], ["consumers", "Consumers", s.cons], ["config", "Configuration"]], on);

  const infoCards = (s) => cards([
    [t("Messages"), s.msgs >= 1e10 ? short(s.msgs) : nf(s.msgs), s.deleted ? t("{n} deleted inside", { n: s.deleted >= 1e6 ? short(s.deleted) : nf(s.deleted) }) : "", { go: "Messages", full: nf(s.msgs), tip: s.deleted ? t("{n} deleted inside", { n: nf(s.deleted) }) : "" }],
    [t("Bytes"), s.bytes, ""],
    [t("Subjects"), nf(s.subj), ""],
    [t("Consumers"), nf(s.cons), "", { go: "Consumers" }],
    [t("First message"), s.first ? agoD(s.first) : "—", s.first ? `seq ${nf(s.fs)}` : "", { tip: "10 Dec 2026, 09:14:02" }],
    [t("Last message"), s.last ? agoD(s.last) : "—", s.last ? `seq ${nf(s.ls)}` : "", { tip: "22 Dec 2026, 10:52:14" }],
  ], "nt-facts");
  function subjectsSec(s) {
    const max = s.top[0]?.[1] ?? 1;
    return `<section class="nt-sec"><div class="nt-sh"><h3>${t("Busiest subjects")}</h3></div>${s.top.length ? `<div class="nt-rows">${s.top.map(([n, c]) => `<div class="nt-row"><span class="nm mono cx-link" style="font-size: var(--by-text-code-size)" title="${at(t("Messages on {s}", { s: n }))}">${n}</span><span class="sb" aria-hidden="true"><span style="width: ${(c / max) * 100}%"></span></span><span class="n">${short(c)}</span></div>`).join("")}</div>` : emptyIn("chat", t("No messages in {n}", { n: s.name }), `<button class="b nsm">${t("Publish message…")}</button>`)}</section>`;
  }
  const short = (n) => (n >= 1e9 ? `${nf(n / 1e9, 1)}B` : n >= 1e6 ? `${nf(n / 1e6, 1)}M` : n >= 1e4 ? `${nf(n / 1e3, 0)}k` : nf(n));
  function clusterSec(s) {
    if (!s.peers.length) return `<section class="nt-sec"><div class="nt-sh"><h3>${t("Cluster")}</h3></div>${emptyIn("server", t("A single server"))}</section>`;
    const row = ([n, st, lag]) => `<div class="nt-row"><span class="nm" title="${n}">${n}</span><span class="v">${st === "leader" ? bdg("ok", t("leader")) : `<span class="${st === "current" ? "muted" : ""}"${st === "current" ? "" : ' style="color: var(--by-color-status-warning-fg)"'}>${t(st)} · ${t("lag {n}", { n: nf(lag) })}</span>`}</span><button class="b ib" aria-label="${at(t("Actions for {n}", { n }))}">${ic("more-horizontal")}</button></div>`;
    return `<section class="nt-sec"><div class="nt-sh"><h3>${t("Cluster")}</h3><span class="muted" title="${s.cluster}">${s.cluster}</span><span class="flex"></span><button class="b nsm">${t("Step down leader…")}</button></div><div class="nt-rows">${s.peers.map(row).join("")}</div>
      ${s.sources ? `<div class="nt-sh" style="margin-top: var(--by-space-stack-sm)"><h3>${t("Mirror of")}</h3></div><div class="nt-rows">${s.sources.map(([n, lag, f]) => `<div class="nt-row"><span class="nm mono">${n}</span><span class="v mono muted">${f.replace(">", "&gt;")}</span><span class="v" style="color: var(--by-color-status-warning-fg)">${t("lag {n}", { n: nf(lag) })}</span></div>`).join("")}</div>` : ""}</section>`;
  }
  function infoTab(key, o = {}) {
    const s = o.offline ? { ...ST[key], peers: [["nats-1", "leader"], ["nats-2", "current", 0], ["nats-3", "offline", 18220]] } : ST[key];
    return `<div class="pg">${streamHead(s, o)}${streamTabs(s, "info")}<div class="nt-read"><div>${infoCards(s)}
      <section class="nt-sec"><div class="nt-sh"><h3>${t("Limits")}</h3><span class="muted">${t(s.line)}</span></div><div class="nt-cards" style="--n: 3; gap: var(--by-space-inline-xl)">${s.limits().join("")}</div></section>
      <div class="nt-2">${subjectsSec(s)}${clusterSec(s)}</div></div></div></div>`;
  }

  // Configuration: every setting has its row, so a person learns where it is; "—" when it is not set. At most 8 facts a group.
  const none = "—";
  const CONF = {
    ORDERS: { limits: [none, "1 GiB", "30d", none, "1 MiB", none, none, none], storage: ["file, s2 compression", "limits", "old", "3", "cluster nats-eu · ssd, eu-west-1", none, "2 Mar 2026, 08:12:40"], pub: ["orders.>", "Message schedules", "2m window", "message TTL on · marker 10m", "allowed", none, "orders.> → audit.orders.> · headers only"], read: ["allowed", "no", "yes"], labels: ["owner=payments", "region=eu-west-1", "tier=1"] },
    ORDERS_V2: { limits: [none, "1 GiB", "30d", none, none, none, none, none], storage: ["file", "limits", "old", "1", none, none, "22 Dec 2026, 10:50:03"], pub: ["orders.v2.>", none, "2m window", "message TTL off", "off", none, none], read: ["off", "no", "no"], labels: [] },
    LONG: { limits: ["120,000,000,000", "1.5 TiB", none, "1,000,000", "8 MiB", "512", "100,000", "30d"], storage: ["file, s2 compression", "work queue", "new, per subject too", "5", "cluster nats-eu-west-1-production-cluster-blue · nvme, compliance-pci, eu-west-1", "104,221,038,001", "5 Nov 2025, 23:59:59"], pub: [ST.LONG.subjects, "Atomic batch publish · Batch publish (fast ingest) · Message schedules", "10m window", "message TTL on · marker 24h", "allowed", "orders.eu-west-1.production.*.> → orders.eu-west-1.archive.{{wildcard(1)}}.>", "orders.eu-west-1.production.replica.> → audit.compliance.orders.eu-west-1.production.>"], read: ["allowed", "yes", "yes"], labels: ["owner=team-order-fulfilment-eu-west-1-platform-engineering", "compliance-retention-policy=pci-dss-4.0-seven-years-immutable", "cost-centre=eu-west-1-production-0042"] },
  };
  const CONF_T = {
    limits: ["Max messages", "Max bytes", "Max age", "Per subject", "Max message size", "Max consumers", "Consumer max ack pending", "Consumer inactive threshold"],
    storage: ["Storage", "Retention", "Discard", "Replicas", "Placement", "First sequence", "Created"],
    pub: ["Subjects", "Publishing", "Duplicates", "Message TTL", "Rollup", "Subject transform", "Republish"],
    read: ["Direct get", "Deny delete", "Deny purge"],
  };
  const MONO = new Set(["Subjects", "Subject transform", "Republish"]);
  function confTab(key, o = {}) {
    const s = ST[key], c = CONF[key];
    const dl = (k) => `<dl class="nt-dl">${CONF_T[k].map((term, i) => { const v = c[k][i]; const shown = MONO.has(term) || v === none ? v : t(v); const e = shown.replace(/>/g, "&gt;"); return `<dt title="${at(t(term))}">${t(term)}</dt><dd title="${at(shown)}"><span class="x${MONO.has(term) && v !== none ? " mono" : ""}${v === none ? " muted" : ""}">${e}</span>${shown.length > 48 ? ic("copy", "sm") : ""}</dd>`; }).join("")}</dl>`;
    const sec = (title, k) => `<section class="nt-sec"><h3>${t(title)}</h3>${dl(k)}</section>`;
    const labels = `<section class="nt-sec"><h3>${t("Metadata")}</h3>${c.labels.length ? `<dl class="nt-dl">${c.labels.map((l) => { const [k, v] = l.split("="); return `<dt class="mono" title="${k}">${k}</dt><dd title="${v}"><span class="x mono">${v}</span>${v.length > 30 ? ic("copy", "sm") : ""}</dd>`; }).join("")}</dl>` : emptyIn("tag", t("No metadata"))}</section>`;
    return `<div class="pg">${streamHead(s, o)}${streamTabs(s, "config")}<div class="nt-read"><div><div class="nt-2" style="row-gap: var(--by-space-stack-md)">${sec("Limits", "limits")}${sec("Storage", "storage")}${sec("Publishing", "pub")}<div class="nt-sec" style="gap: var(--by-space-stack-md)">${sec("Reading and deleting", "read")}${labels}</div></div></div></div></div>`;
  }
  // The first read failed: no numbers, so no tabs either.
  const infoFailed = () => `<div class="pg">${phead({ title: "ORDERS", sub: "edge-nats", copy: t("Copy stream name"), actions: `${auto()}${refresh()}${btn("edit", t("Edit"), "dis", " disabled")}<button class="b ib dis" disabled aria-label="${at(t("More for {n}", { n: "ORDERS" }))}">${ic("more-horizontal")}</button>` })}<div class="pg-region">${failed(t("Unable to read {n}", { n: "ORDERS" }), "nats: timeout after 5s on $JS.API.STREAM.INFO.ORDERS", "DeadlineExceeded")}</div></div>`;
