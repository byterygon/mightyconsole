  // ---------- Data (examples, not anyone's real systems: the NATS monitor mockup's ORDERS stream on edge-nats, with more consumers) ----------
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging", n: 2 },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging", n: 0 },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure", n: 0 },
    { id: "docker", label: "Docker", fl: "box-multiple", cat: "Infrastructure", n: 0 },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents", n: 0 },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents", n: 0 },
  ];
  const CATS = ["Messaging", "Infrastructure", "Workflows and agents"];
  const byId = (id) => TOOLS.find((x) => x.id === id);
  // Bob: operator on edge-nats (read, write). Reading a consumer needs nats.read only.
  const P = { bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" } };

  // ---------- Language: frames are written in English; t() gives Vietnamese when the sheet asks for it ----------
  let LANG = "en";
  const MISSING = new Set();
  const t = (s, vars) => {
    let out = s;
    if (LANG === "vi") { if (VI[s] !== undefined) out = VI[s]; else MISSING.add(s); }
    return vars ? out.replace(/\{(\w+)\}/g, (_, k) => vars[k]) : out;
  };
  const nf = (x, d = 0) => new Intl.NumberFormat(LANG === "vi" ? "vi-VN" : "en-US", { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);
  // "4 min", "2 h": the unit in the frame's language.
  const du = (s) => (LANG === "vi" ? s.replace(/ s$/, " giây").replace(/ min$/, " phút").replace(/ h$/, " giờ") : s);

  // The Monitor's sparkline series: 60 samples of the last hour (DOC-28 §3.3, `series` of a consumer row: pending).
  const series = (base, slope, wobble, seed) => Array.from({ length: 60 }, (_, i) => Math.max(0, Math.round(base + slope * i + wobble * Math.sin(i * 0.9 + seed) + (wobble / 2) * Math.cos(i * 0.37 + seed * 2))));

  // ORDERS: 1,284,507 messages between sequences 1,038,001 and 2,326,624 (4,117 deleted on the way, so sequences are not counts).
  const STREAM = { name: "ORDERS", retention: "limits", messages: 1284507, first: 1038001, last: 2326624, subjects: "orders.>" };
  const NOW = "10:52:14";

  // A consumer as `nats.js.consumers.info` gives it (NatsConsumerInfo), and `mon`, its row of the Monitor's watch
  // (ConsumerRow: level, findings, ack rate, drain, dead letters, the pending series), null when the Monitor is not watching.
  // `inFilter`: the messages its filter takes, the sum of `streams.info` subjectCounts over the filter (Open question 136).
  const base = { kind: "pull", durable: true, deliver: "all", filter: [], ack: "explicit", ackWait: "30 s", maxDeliver: 5, maxAckPending: 1000, waiting: 0, pushBound: false, redelivered: 0, paused: false, created: "12 days" };
  const C = (name, o) => ({ name, ...base, ...o });
  const CONSUMERS = [
    C("billing", { pending: 4812, ackPending: 10, maxAckPending: 10, redelivered: 5, waiting: 2,
      delivered: { s: 2321812, c: 2322104, ago: "31 s" }, floor: { s: 2321801, c: 2322093, ago: "6 min" },
      mon: { level: "crit", ackRate: 0, drain: "never", dead: 0, series: series(2600, 37, 40, 2), rose: [4120, 4812],
        findings: [["crit", "Ack pending saturated", "10 of 10 awaiting ack (max ack pending 10): delivery has stopped"], ["warn", "Backlog grows", "not delivered yet rose over the last 6 samples: 4,120 → 4,812"]] } }),
    C("shipping", { pending: 9214, ackPending: 210, waiting: 4,
      delivered: { s: 2317410, c: 2317655, ago: "1 s" }, floor: { s: 2317190, c: 2317435, ago: "1 s" },
      mon: { level: "warn", ackRate: 38.4, drain: "4 min", dead: 0, series: series(6200, 50, 90, 4), rose: [8430, 9214],
        findings: [["warn", "Backlog grows", "not delivered yet rose over the last 6 samples: 8,430 → 9,214"]] } }),
    C("fraud-check", { pending: 38, ackPending: 12, redelivered: 19, waiting: 1, maxDeliver: 5,
      delivered: { s: 2326586, c: 2327040, ago: "0 s" }, floor: { s: 2326571, c: 2327025, ago: "0 s" },
      mon: { level: "warn", ackRate: 35.2, drain: "1 s", dead: 7, series: series(40, 0, 18, 3),
        findings: [["warn", "Dead letters", "7 in the last hour"], ["warn", "Redeliveries", "41 in the last 5 min"]] } }),
    C("returns", { pending: 1240, ackPending: 0, waiting: 0,
      delivered: { s: 2298230, c: 2298230, ago: "2 h" }, floor: { s: 2298230, c: 2298230, ago: "2 h" },
      mon: { level: "warn", ackRate: 0, drain: "never", dead: 0, series: series(520, 12, 6, 5),
        findings: [["warn", "Idle with work", "1,240 not delivered yet and nothing delivered for 2 h (warning after 5 min)"]] } }),
    C("invoice-mailer", { kind: "push", deliverSubject: "mail.invoices", pending: 3310, ackPending: 0, pushBound: false,
      delivered: { s: 2323314, c: 2323314, ago: "47 min" }, floor: { s: 2323314, c: 2323314, ago: "47 min" },
      mon: { level: "warn", ackRate: 0, drain: "never", dead: 0, series: series(1900, 24, 10, 6),
        findings: [["warn", "Idle with work", "3,310 not delivered yet and nothing delivered for 47 min (warning after 5 min)"]] } }),
    C("analytics", { pending: 120400, ackPending: 0, paused: true, pauseUntil: "18:00",
      delivered: { s: 2206224, c: 2206224, ago: "38 min" }, floor: { s: 2206224, c: 2206224, ago: "38 min" },
      mon: { level: "ok", ackRate: 0, drain: "paused", dead: 0, series: series(98000, 380, 200, 5), findings: [] } }),
    C("search-index", { pending: 0, ackPending: 3, waiting: 2,
      delivered: { s: 2326624, c: 2326890, ago: "0 s" }, floor: { s: 2326621, c: 2326887, ago: "0 s" },
      mon: { level: "ok", ackRate: 52.1, drain: "0 s", dead: 0, series: series(4, 0, 4, 7), findings: [] } }),
    C("eu-orders", { filter: ["orders.eu.>"], pending: 1830, ackPending: 64, waiting: 3, inFilter: 312450,
      delivered: { s: 2324511, c: 310680, ago: "0 s" }, floor: { s: 2324390, c: 310616, ago: "1 s" },
      mon: { level: "ok", ackRate: 11.8, drain: "3 min", dead: 0, series: series(1700, 2, 70, 8), findings: [] } }),
    C("reports", { deliver: "new", startSeq: 2301441, pending: 412, ackPending: 8, waiting: 1, created: "3 days",
      delivered: { s: 2326204, c: 24763, ago: "4 s" }, floor: { s: 2326196, c: 24755, ago: "4 s" },
      mon: { level: "ok", ackRate: 6.2, drain: "1 min", dead: 0, series: series(380, 0, 40, 10), findings: [] } }),
    C("audit-tap", { kind: "push", deliverSubject: "audit.orders", ack: "none", pending: 0, ackPending: 0, pushBound: true,
      delivered: { s: 2326624, c: 1284507, ago: "0 s" }, floor: { s: 2326624, c: 1284507, ago: "0 s" },
      mon: { level: "ok", ackRate: null, drain: "0 s", dead: 0, series: series(2, 0, 2, 9), findings: [] } }),
  ];
  const CON = (name) => CONSUMERS.find((c) => c.name === name);
