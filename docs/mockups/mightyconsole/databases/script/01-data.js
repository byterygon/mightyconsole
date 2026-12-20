  // ---------- Data (made-up examples: *.example hosts, no real database, person or secret) ----------
  // The rail: the tools of the app, and Databases (DOC-33: tool id db) in a group of its own (Open question 1).
  const TOOLS = [
    { id: "nats", label: "NATS", slug: "natsdotio", hex: "27AAE1", cat: "Messaging" },
    { id: "kafka", label: "Kafka", fl: "stream", cat: "Messaging" },
    { id: "db", label: "Databases", fl: "database", cat: "Databases" },
    { id: "k8s", label: "Kubernetes", slug: "kubernetes", hex: "326CE5", cat: "Infrastructure" },
    { id: "docker", label: "Docker", fl: "box-multiple", cat: "Infrastructure" },
    { id: "temporal", label: "Temporal", slug: "temporal", hex: "000000", cat: "Workflows and agents" },
    { id: "langgraph", label: "LangGraph", slug: "langgraph", hex: "7FC8FF", cat: "Workflows and agents" },
    { id: "api", label: "API client", fl: "send", cat: "APIs" },
  ];
  const CATS = ["Messaging", "Databases", "Infrastructure", "Workflows and agents", "APIs"];
  const byId = (id) => TOOLS.find((x) => x.id === id);
  // Roles in workspace Payments (DOC-27): Alice admin (db.read, db.write, db.destroy), Carol operator (db.read, db.write),
  // Bob viewer (db.read: READ ONLY sessions), Finn nothing there.
  const P = {
    alice: { n: "Alice Martin", i: "AM", e: "alice.martin@example.org" },
    carol: { n: "Carol Diaz", i: "CD", e: "carol.diaz@example.org" },
    bob: { n: "Bob Nguyen", i: "BN", e: "bob.nguyen@example.org" },
    finn: { n: "Finn Nolan", i: "FN", e: "finn.nolan@example.org" },
  };
  const ROLE = { alice: "admin", carol: "operator", bob: "viewer", finn: "no role" };

  // ---------- Language: frames are written in English; t() gives Vietnamese when the sheet asks for it ----------
  let LANG = "en";
  const MISSING = new Set();
  const t = (s, vars) => {
    let out = s;
    if (LANG === "vi") { if (VI[s] !== undefined) out = VI[s]; else MISSING.add(s); }
    return vars ? out.replace(/\{(\w+)\}/g, (_, k) => vars[k]) : out;
  };
  const nf = (x, d = 0) => new Intl.NumberFormat(LANG === "vi" ? "vi-VN" : "en-GB", { minimumFractionDigits: d, maximumFractionDigits: d }).format(x);

  // ---------- The connections: profiles of tool db (DOC-33) ----------
  const WS = "Payments";
  const LONG = "orders-eu-west-1-production-replica-reporting-readonly-2026-archive-cluster-a";
  const CONNS = [
    { name: "orders-prod", owner: WS, host: "db-orders.prod.corp.example", port: 5432, db: "payments", user: "app_rw", tls: "Payments Internal CA", via: "jump-prod", ver: "PostgreSQL 16.4" },
    { name: "orders-staging", owner: WS, host: "db-orders.staging.corp.example", port: 5432, db: "payments", user: "app_rw", tls: "Payments Internal CA", via: "jump-stg", ver: "PostgreSQL 16.4" },
    { name: "analytics-replica", owner: "Shared", host: "pg-analytics.corp.example", port: 6432, db: "analytics", user: "reporting", tls: "system CAs", via: "This server", ver: "PostgreSQL 15.8" },
    { name: "local-dev", owner: "Personal", host: "10.0.4.17", port: 5432, db: "dev", user: "postgres", tls: null, via: "This server", ver: "PostgreSQL 17.2" },
  ];
  const conn = (n) => CONNS.find((c) => c.name === n);

  // The schema of orders-prod, database payments: [schema, tables, views]; a table is [name, rows, columns].
  const ORDERS_COLS = [["id", "bigint", "pk"], ["customer_id", "bigint", "fk"], ["status", "text"], ["total_cents", "bigint"], ["currency", "char(3)"], ["placed_at", "timestamptz"], ["metadata", "jsonb"], ["notes", "text"]];
  const SCHEMAS = [
    ["public", [["customers", 48210], ["orders", 1204551, ORDERS_COLS], ["order_items", 3911020], ["payments", 1198003], ["refunds", 21877]], ["order_totals", "open_orders"]],
    ["billing", [["invoices", 902144], ["invoices_archive", 48211], ["ledger_entries", 7340012]], ["monthly_revenue"]],
    ["audit", [["events", 18233990]], []],
  ];

  // ---------- Statements ----------
  // A line of SQL drawn with the editor's token roles: keywords, strings, numbers, comments.
  const KW = new Set("SELECT|FROM|JOIN|LEFT|ON|WHERE|AND|OR|ORDER|BY|DESC|ASC|LIMIT|GROUP|HAVING|AS|INTERVAL|UPDATE|SET|DELETE|DROP|TABLE|TRUNCATE|ALTER|INSERT|INTO|VALUES|WITH|NOT|NULL|IS|IN|CASE|WHEN|THEN|ELSE|END|COUNT|SUM|COALESCE|DISTINCT|FOR|RETURNING".split("|"));
  const sq = (line) => {
    const esc = at(line);
    const ci = esc.indexOf("--");
    const code = ci >= 0 ? esc.slice(0, ci) : esc;
    const cm = ci >= 0 ? `<span class="cm">${esc.slice(ci)}</span>` : "";
    return code.replace(/('[^']*')|(\b\d+\b)|([A-Za-z_]+(?=\())|\b([A-Z]{2,})\b/g, (m, s, n, f, k) => (s ? `<span class="s">${s}</span>` : n ? `<span class="n">${n}</span>` : f ? `<span class="fn">${f}</span>` : KW.has(k) ? `<span class="kw">${k}</span>` : k)) + cm;
  };
  const SQL_READ = [
    "SELECT o.id, c.email, o.status, o.total_cents, o.currency, o.placed_at, o.metadata",
    "FROM public.orders o",
    "JOIN public.customers c ON c.id = o.customer_id",
    "WHERE o.placed_at >= now() - INTERVAL '7 days'",
    "ORDER BY o.placed_at DESC",
    "LIMIT 1000;",
  ];
  const SQL_WRITE = ["UPDATE public.orders", "SET status = 'cancelled', notes = 'Customer asked by phone'", "WHERE id = 8812044;"];
  const SQL_DELETE = ["DELETE FROM billing.invoices_archive;"];
  const SQL_DROP = ["DROP TABLE billing.invoices_archive;"];

  // The result most frames show: 1,000 rows of the read statement.
  const COLS = [["id", "int8", 92, "num"], ["email", "text", 236], ["status", "text", 104], ["total_cents", "int8", 112, "num"], ["currency", "bpchar", 88], ["placed_at", "timestamptz", 212], ["metadata", "jsonb", 300]];
  const ROWS = [
    ["8812051", "maria.lopez@example.com", "paid", "12900", "EUR", "2026-12-20 10:41:58+00", '{"channel":"web","coupon":null,"items":3}'],
    ["8812050", "j.tanaka@example.net", "pending", "4500", "EUR", "2026-12-20 10:41:12+00", '{"channel":"app","items":1}'],
    ["8812049", "ngoc.anh.tran@example.vn", "paid", "250000", "VND", "2026-12-20 10:40:47+00", '{"channel":"web","items":2,"gift":true}'],
    ["8812048", "peter.schmidt@example.de", "refunded", "8990", "EUR", "2026-12-20 10:39:30+00", '{"channel":"pos","store":"BER-02"}'],
    ["8812047", "a.okafor@example.org", "paid", "31250", "GBP", "2026-12-20 10:38:02+00", null],
    ["8812046", "lena.berg@example.se", "cancelled", "1999", "SEK", "2026-12-20 10:37:44+00", '{"channel":"app","reason":"duplicate"}'],
    ["8812045", "sam.reed@example.com", "paid", "7400", "USD", "2026-12-20 10:36:19+00", '{"channel":"web","items":1}'],
    ["8812044", "chloe.martin@example.fr", "pending", "15800", "EUR", "2026-12-20 10:35:51+00", '{"channel":"web","items":4,"note":"Leave at\\nthe back door"}'],
    ["8812043", "d.kowalski@example.pl", "paid", "6200", "PLN", "2026-12-20 10:34:05+00", '{"channel":"app","items":2}'],
    ["8812042", "hana.sato@example.jp", "paid", "980000", "JPY", "2026-12-20 10:33:40+00", '{"channel":"web","items":6}'],
    ["8812041", "omar.haddad@example.com", "pending", "2350", "EUR", "2026-12-20 10:32:58+00", '{"channel":"web","coupon":"WINTER10"}'],
    ["8812040", "ines.costa@example.pt", "paid", "11000", "EUR", "2026-12-20 10:31:27+00", '{"channel":"app","items":3}'],
    ["8812039", "tom.becker@example.at", "paid", "5600", "EUR", "2026-12-20 10:30:11+00", '{"channel":"pos","store":"VIE-01"}'],
    ["8812038", "", "failed", "0", "EUR", "2026-12-20 10:29:49+00", '{"channel":"web","error":"card_declined"}'],
    ["8812037", "lucas.silva@example.br", "paid", "18990", "BRL", "2026-12-20 10:28:03+00", '{"channel":"web","items":2}'],
    ["8812036", "emma.wilson@example.co.uk", "paid", "4200", "GBP", "2026-12-20 10:27:36+00", '{"channel":"app","items":1}'],
    ["8812035", "k.nguyen@example.vn", "pending", "125000", "VND", "2026-12-20 10:26:59+00", '{"channel":"web","items":1}'],
    ["8812034", "felix.mueller@example.ch", "paid", "21000", "CHF", "2026-12-20 10:25:22+00", '{"channel":"web","items":5}'],
    ["8812033", "sofia.rossi@example.it", "paid", "9300", "EUR", "2026-12-20 10:24:48+00", '{"channel":"app","items":2}'],
    ["8812032", "noah.jensen@example.dk", "paid", "15500", "DKK", "2026-12-20 10:23:10+00", '{"channel":"pos","store":"CPH-04"}'],
  ];

  // ---------- Small controls the frames share (as the API client mockup draws them) ----------
  const check = (label, on, dis) => `<span class="check${dis ? " dis" : ""}" role="checkbox" aria-checked="${on}"><span class="box${on ? " on" : ""}">${on ? ic("checkmark") : ""}</span>${label}</span>`;
  const swt = (label, on, dis) => `<span class="swt${on ? " on" : ""}${dis ? " dis" : ""}" role="switch" aria-checked="${on}"><span class="k"></span>${label}</span>`;
  const radios = (items, on) => `<div class="rgrp" role="radiogroup">${items.map((x) => `<span class="ro${x === on ? " on" : ""}" role="radio" aria-checked="${x === on}"><span class="rd"></span>${x}</span>`).join("")}</div>`;
  // A button that a role does not allow: off, with the reason on hover (DOC-25 §4, the shell's access words).
  const offBtn = (label, why, cls = "") => `<button class="b dis ${cls}" disabled title="${at(why)}">${label}</button>`;
  const monaco = (lines, { cur = -1, cls = {}, tag = "", extra = "", nums, after = {}, gut = {} } = {}) =>
    `<div class="mon"><div class="mon-g">${(nums ?? lines.map((_, i) => i + 1)).map((n, i) => `<span${gut[i] ? ` class="${gut[i]}"` : ""}>${n}</span>`).join("")}</div><div class="mon-c">${lines.map((l, i) => `<div class="mon-l${i === cur ? " cur" : ""}${cls[i] ? " " + cls[i] : ""}">${l || " "}${after[i] ?? ""}</div>`).join("")}</div>${tag ? `<span class="mon-tag">${tag}</span>` : ""}${extra}</div>`;
  // The statement's risk (DOC-33): the server's classification, a Badge with its word (Open question 2).
  const RISK = { read: ["neu", "Read"], write: ["warn", "Write"], destructive: ["bad", "Destructive"] };
  const riskBdg = (r, title = "") => bdg(RISK[r][0], t(RISK[r][1]), title);
  // The access words of the shell (shell.json access.because, granters).
  const needLine = (perm, user, where = "orders-prod") => t("Needs {p} on {c}. Your role in {w}, {r}, does not include {p}. A workspace admin of {w} can grant it.", { p: `<code>${perm}</code>`, c: `<b>${where}</b>`, w: WS, r: t(ROLE[user]) });
