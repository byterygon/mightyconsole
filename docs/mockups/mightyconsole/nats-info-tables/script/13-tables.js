
  // ---------- 2 · Tables: Streams and Key-Value buckets at 6 columns, the Monitor grid and a stream's Consumers at up to 9 ----------
  // [name, subjects, storage, messages, bytes, consumers, badge]
  const STREAM_ROWS = [
    ["AUDIT_MIRROR", "", "file · limits", 2210380, ["1.2", "GiB"], 0, "mirror"], ["DEAD_LETTERS", "$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.>", "file · limits", 64, ["41", "KiB"], 0, ""],
    ["EVENTS", "events.>", "file · limits", 9120044, ["3.1", "GiB"], 2, ""], ["INVENTORY", "stock.>", "file · limits", 5000000, ["1.9", "GiB"], 3, ""], ["NOTIFY", "notify.>", "file · work queue", 18220, ["9.1", "MiB"], 1, ""],
    ["ORDERS", "orders.>", "file · limits", 1284507, ["840", "MiB"], 10, ""], ["PAYMENTS", "pay.>", "file · limits", 611004, ["880", "MiB"], 2, ""], ["SESSIONS_LOG", "sessions.>", "file · limits", 77310, ["38", "MiB"], 1, ""],
    ["SHIPMENTS", "ship.>, carrier.*.status", "file · interest", 425003, ["212", "MiB"], 1, ""], ["TELEMETRY", "telemetry.>", "memory · limits", 330912, ["120", "MiB"], 0, "sealed"],
  ];
  const LONG_STREAMS = [
    [LONG, "orders.eu-west-1.production.replica.reporting.>, orders.eu-west-1.production.replica.archive.>, orders.eu-central-1.>", "file · work queue", 98412004507, ["1,204.8", "GiB"], 128, ""],
    [LONG.replace("partitioned-01", "partitioned-02"), "orders.eu-west-1.production.replica.reporting.partition-02.>", "file · interest", 120000000000, ["1,536", "GiB"], 1204, "sealed"],
    [LONG.replace("orders", "payments"), "payments.eu-west-1.production.replica.reporting.settlement.confirmed.>", "file · limits", 1204551, ["2.1", "GiB"], 3, "mirror"],
  ];
  const bytesOf = ([v, u]) => (LANG === "vi" ? `${v.replace(/[.,]/g, (c) => (c === "." ? "," : "."))} ${u}` : `${v} ${u}`);
  const streamBadge = (b) => (b === "sealed" ? bdg("warn sm", t("sealed")) : b === "mirror" ? bdg("info sm", t("mirror")) : "");
  const listHead = (title, n, noun, create, o = {}) => phead({ title: t(title), sub: ["edge-nats", n === null ? "" : t(noun, { n: nf(n) })].filter(Boolean).join(" · "), actions: `${o.auto === false ? "" : auto(o)}${refresh()}${create ? btn("add", t(create), "primary") : ""}` });

  function streamsPage(o = {}) {
    const rows = o.long ? LONG_STREAMS : o.none || o.fail || o.noMatch ? [] : STREAM_ROWS;
    const w = narrow() ? [0, 190, 140, 118, 92, 100] : [0, 420, 180, 160, 130, 130];
    const first = o.none || o.fail;
    const bar = first ? "" : `<div class="pg-bar">${search(t("Streams that take a subject"), o.noMatch ? "refunds.eu.created" : "")}<span class="flex"></span>${sw(t("Show the {n} streams behind KV and Object Store", { n: 6 }))}</div>`;
    const body = o.fail ? failed(t("Unable to read the streams of {p}", { p: "edge-nats" }), "nats: timeout after 5s on $JS.API.STREAM.LIST", "DeadlineExceeded")
      : o.none ? empty("database", t("No streams on {p}", { p: "edge-nats" }), "", btn("add", t("New stream"), "primary"))
      : o.noMatch ? noMatch(t("No streams match {f}", { f: "refunds.eu.created" }))
      : `<div class="nt-fill">${tbl(t("Streams"), [[t("Name"), w[0], "", { sorted: "up" }], [t("Subjects"), w[1]], [t("Storage"), w[2]], [t("Messages"), w[3], "r"], [t("Bytes"), w[4], "r"], [t("Consumers"), w[5], "r"]], rows.map(([n, s, st, m, b, c, bd]) => `<tr>${nameCell(n, streamBadge(bd))}${td(s ? `<span class="mono">${s.replace(/>/g, "&gt;")}</span>` : `<span class="muted">—</span>`, "", s)}${td(t(st))}${td(nf(m), "r")}${td(bytesOf(b), "r")}${td(nf(c), "r")}</tr>`))}</div>`;
    return `<div class="pg">${listHead("Streams", o.fail ? null : rows.length, rows.length === 1 ? "{n} stream" : "{n} streams", o.none || o.fail ? "" : "New stream")}${bar}<div class="pg-region">${body}</div></div>`;
  }

  // [bucket, values, bytes, ttl, storage, created]
  const KV_ROWS = [["config", 42, ["12", "KiB"], "none", "file, 3 replicas", "61 days"], ["flags", 118, ["48", "KiB"], "none", "file, 3 replicas", "12 days"], ["rate-limits", 20418, ["3.4", "MiB"], "1 min", "memory, 1 replica", "12 days"], ["sessions", 8204, ["21", "MiB"], "30 min", "file, 3 replicas", "3 days"]];
  const KV_LONG = [[LONG, 98412004, ["1,204.8", "GiB"], "365 days", "file, 5 replicas", "412 days"], [LONG.replace("orders", "feature-flags"), 1204551, ["2.1", "GiB"], "none", "memory, 1 replica", "0 s"]];
  function kvsPage(o = {}) {
    const rows = o.long ? KV_LONG : o.none || o.fail ? [] : KV_ROWS;
    const w = narrow() ? [0, 110, 100, 100, 160, 130] : [0, 170, 150, 170, 240, 190];
    const body = o.fail ? failed(t("Unable to read the buckets of {p}", { p: "edge-nats" }), "nats: timeout after 5s on $JS.API.STREAM.LIST", "DeadlineExceeded")
      : o.none ? empty("braces", t("No KV buckets on {p}", { p: "edge-nats" }), "", btn("add", t("New bucket"), "primary"))
      : `<div class="nt-fill">${tbl(t("Buckets"), [[t("Bucket"), w[0], "", { sorted: "up" }], [t("Values"), w[1], "r"], [t("Bytes"), w[2], "r"], ["TTL", w[3]], [t("Storage"), w[4]], [t("Created"), w[5]]], rows.map(([n, v, b, ttl, st, c]) => `<tr>${nameCell(n)}${td(nf(v), "r")}${td(bytesOf(b), "r")}${td(ttl === "none" ? `<span class="muted">${t("none")}</span>` : agoU(ttl))}${td(t(st))}${td(agoD(c), "", "10 Dec 2026, 09:14:02")}</tr>`))}</div>`;
    return `<div class="pg">${listHead("Key-Value", o.fail ? null : rows.length, "{n} buckets", o.none || o.fail ? "" : "New bucket", { auto: false })}<div class="pg-region">${body}</div></div>`;
  }
  const agoU = (s) => (LANG === "vi" ? du(s).replace(/ days?$/, " ngày") : s);
  const objectsNone = () => `<div class="pg">${listHead("Object Store", 0, "{n} object stores", "", { auto: false })}<div class="pg-region">${empty("box", t("No object stores on {p}", { p: "edge-nats" }), "", btn("add", t("New object store"), "primary"))}</div></div>`;

  // The Monitor: streams and, under an open one, its consumers. A stream uses 8 columns, a consumer 9.
  // Narrow (the grid under 64 rem) drops Bytes and Replicas of a stream, Redelivered, Waiting pulls and Last active of a consumer.
  const wave = (b, s, w, k) => Array.from({ length: 24 }, (_, i) => Math.max(0, b + s * i + w * Math.sin(i * 1.7 + k) + (w / 2) * Math.cos(i * 0.6 + k * 2)));
  const MON = [
    { n: "ORDERS", pin: 1, open: 1, sev: "warn", worst: "crit", msgs: 1284507, b: ["840", "MiB"], inflow: 412.6, sp: wave(380, 2, 40, 1), lim: [82, "bytes", 0], last: "0 s", rep: 3, cons: [
      { n: "billing", sev: "crit", ack: [10, 10], redel: 5, pend: 4812, sp: wave(2600, 95, 60, 2), rate: 0, drain: "never at this rate", wait: 2, act: "2 s" },
      { n: "fraud-check", sev: "warn", dead: 7, ack: [12, 1000], redel: 41, pend: 38, sp: wave(40, 0, 18, 3), rate: 35.2, drain: "1 s", wait: 1, act: "0 s" },
      { n: "shipping", sev: "warn", ack: [210, 1000], redel: 0, pend: 9214, sp: wave(6200, 130, 120, 4), rate: 38.4, drain: "4 min", wait: 4, act: "1 s" },
      { n: "analytics", sev: "ok", ack: [0, 1000], redel: 0, pend: 120400, sp: wave(98000, 950, 200, 5), rate: 0, drain: "paused", wait: 0, act: "38 min" }] },
    { n: "PAYMENTS", pin: 1, has: 1, sev: "ok", msgs: 611004, b: ["880", "MiB"], inflow: 96.3, sp: wave(95, 0, 9, 6), lim: [44, "age", 0], last: "0 s", rep: 3 },
    { n: "INVENTORY", has: 1, sev: "crit", worst: "warn", msgs: 4802113, b: ["1.9", "GiB"], inflow: 58.1, sp: wave(54, 0.3, 8, 7), lim: [96, "messages", 1], last: "1 s", rep: 3 },
    { n: "AUDIT_MIRROR", sev: "warn", msgs: 2210380, b: ["1.2", "GiB"], inflow: 121.9, sp: wave(118, 0, 14, 8), lim: [24, "bytes", 0], last: "0 s", rep: 3, badge: "mirror" },
    { n: "SHIPMENTS", has: 1, sev: "warn", msgs: 425003, b: ["212", "MiB"], inflow: 14.8, sp: wave(14, 0.05, 3, 10), lim: [85, "messages", 1], last: "0 s", rep: 3 },
    { n: "DEAD_LETTERS", sev: "ok", msgs: 64, b: ["41", "KiB"], inflow: 0.1, sp: wave(0.1, 0, 0.08, 11), lim: [1, "bytes", 0], last: "3 min", rep: 3, badge: "dead-letter stream" },
    { n: "EVENTS", has: 1, sev: "ok", msgs: 9120044, b: ["3.1", "GiB"], inflow: 1240.2, sp: wave(1200, 0, 110, 12), lim: [61, "age", 0], last: "0 s", rep: 3 },
    { n: "SESSIONS_LOG", has: 1, sev: "ok", msgs: 77310, b: ["38", "MiB"], inflow: 6.2, sp: wave(6, 0, 1.5, 13), lim: [12, "bytes", 0], last: "0 s", rep: 1 },
    { n: "TELEMETRY", sev: "ok", msgs: 330912, b: ["120", "MiB"], inflow: 220.4, sp: wave(210, 0, 30, 14), lim: null, last: "0 s", rep: 1 },
  ];
  const MON_LONG = [
    { n: LONG, pin: 1, open: 1, sev: "crit", worst: "crit", msgs: 98412004507, b: ["1,204.8", "GiB"], inflow: 148204.6, sp: wave(148000, 20, 900, 1), lim: [82, "messages", 1], last: "14 min", rep: 5, badge: "mirror", cons: [
      { n: "billing-eu-west-1-production-replica-reporting-readonly-2026-archive-consumer-01", sev: "crit", dead: 12045, ack: [120000, 120000], redel: 98412, pend: 98412004507, sp: wave(2600, 95, 60, 2), rate: 0, drain: "never at this rate", wait: 12045, act: "38 min" },
      { n: "shipping-eu-west-1-production-replica-reporting-readonly-2026-archive-consumer-02", sev: "warn", ack: [98412, 120000], redel: 0, pend: 1204551, sp: wave(6200, 130, 120, 4), rate: 38204.4, drain: "14 days", wait: 4, act: "1 s" }] },
    ...MON.slice(1, 4),
  ];
  function monitorPage(o = {}) {
    const wide = !narrow();
    const list = (o.long ? MON_LONG : o.none ? [] : MON);
    const W = wide ? [160, 0, 150, 110, 170, 220, 185, 120, 120] : [142, 0, 130, null, 134, 152, 140, null, null];
    const show = (cells) => cells.filter((_, i) => W[i] !== null).join("");
    const lim = (l) => (l ? `<span class="hl"><span class="nt-track sm ${toneOf(l[0], l[2])}" role="meter" aria-valuenow="${l[0]}"><span style="width: ${l[0]}%"></span></span><span class="p">${nf(l[0])}%</span><span class="u">${t(l[1])}</span>${l[2] && wide ? bdg("neu sm", t("discard new")) : ""}</span>` : `<span class="muted">${t("no limit")}</span>`);
    const srow = (s) => `<tr>${show([td(stat(s.sev, t({ ok: "OK", warn: "Warning", crit: "Critical" }[s.sev]), s.worst)),
      `<td title="${at(s.n)}"><span class="nmc">${s.cons || s.has ? ic(s.open ? "chevron-down" : "chevron-right") : '<span class="sp"></span>'}${s.pin ? ic("pin", "pin", true) : ""}<b class="tx">${s.n}</b>${s.badge ? bdg(s.badge === "mirror" ? "neu sm" : "info sm", t(s.badge)) : ""}</span></td>`,
      td(nf(s.msgs), "r"), td(bytesOf(s.b), "r"), td(`<span class="num">${nf(s.inflow, 1)}${spark(s.sp, s.sev === "ok" ? "" : s.sev)}</span>`, "r"), td(lim(s.lim)), td(agoD(s.last)), td(s.rep, "r"), td("")])}</tr>`;
    const crow = (c) => `<tr class="c">${show([td(stat(c.sev, t({ ok: "OK", warn: "Warning", crit: "Critical" }[c.sev]))),
      `<td title="${at(c.n)}"><span class="nmc" style="padding-inline-start: 26px"><span class="tx">${c.n}</span>${c.dead ? bdg("warn sm", t("{n} dead letters", { n: nf(c.dead) })) : ""}</span></td>`,
      td(`${nf(c.ack[0])} <span class="muted">/ ${nf(c.ack[1])}</span>`, `r ${c.ack[0] >= c.ack[1] ? "crit" : ""}`, `${nf(c.ack[0])} / ${nf(c.ack[1])}`), td(nf(c.redel), "r"), td(`<span class="num">${o.long && !wide ? short(c.pend) : nf(c.pend)}${spark(c.sp, c.sev === "ok" ? "" : c.sev)}</span>`, "r", nf(c.pend)), td(nf(c.rate, 1)), td(t(c.drain) === c.drain && LANG === "vi" ? agoU(c.drain) : t(c.drain), "", t(c.drain)), td(nf(c.wait), "r"), td(agoD(c.act))])}</tr>`;
    const sub = `<tr class="sub">${show([td(""), td(`<span style="padding-inline-start: 26px">${t("Consumer")}</span>`), td(t("Ack pending"), "r"), td(t("Redelivered"), "r"), td(t("Pending"), "r"), td(t("Ack rate msg/s")), td(t("Time to drain")), td(t("Waiting pulls"), "r"), td(t("Last active"))])}</tr>`;
    const cols = [[t("Status"), W[0]], [t("Stream"), W[1]], [t("Messages"), W[2], "r"], [t("Bytes"), W[3], "r"], [t("Inflow msg/s"), W[4], "r"], [t("Highest limit"), W[5]], [t("Last message"), W[6]], [t("Replicas"), W[7], "r"], ["", W[8]]].filter((c) => c[1] !== null);
    const rows = list.flatMap((s) => [srow(s), ...(s.open && s.cons ? [sub, ...s.cons.map(crow)] : [])]);
    const badge = o.fail ? bdg("warn", t("Not current")) : bdg("ok", t("Live · every {s}", { s: du("10 s") }));
    const head = phead({ title: t("Monitor"), badges: badge, sub: t("{p} · updated {time}", { p: "edge-nats", time: "10:52:14" }), actions: `<span class="srcl">${t("Source")} <b>JetStream API</b>${inf(t("Where the numbers come from: the JetStream API, or JSZ through a system account."))}</span>${btn("clock", `${t("Every {s}", { s: du("10 s") })}${ic("chevron-down", "sm")}`)}${btn("pause", t("Pause"))}` });
    const kp = o.none ? [[t("Messages"), "0"], [t("Storage"), num(0, "B"), t("of {x}", { x: num(10, "GiB") }), { meter: 0 }], [t("Memory"), num(0, "B"), t("no limit")], [t("Warnings"), "0", t("rows"), { icon: "warning", btn: 1 }], [t("Critical"), "0", t("rows"), { icon: "error-circle", btn: 1 }]]
      : [[t("Messages"), nf(o.long ? 98419627628 : 23964697)], [t("Storage"), num(8.4, "GiB", 1), t("{p} of {x}", { p: `${nf(84)}%`, x: num(10, "GiB") }), { meter: 84, tone: "warn" }], [t("Memory"), num(120, "MiB"), t("no limit")], [t("Warnings"), nf(6), t("rows"), { icon: "warning", cls: "warn", btn: 1 }], [t("Critical"), nf(2), t("rows"), { icon: "error-circle", cls: "crit", btn: 1, on: o.noMatch }]];
    const bar = o.none ? "" : `<div class="pg-bar">${search(t("Filter streams and consumers"), o.noMatch ? "refund" : "", 280)}<span class="check" role="checkbox" aria-checked="${!!o.noMatch}"><span class="box${o.noMatch ? " on" : ""}">${o.noMatch ? ic("checkmark") : ""}</span>${t("Problems only")}</span>${sw(t("Show KV and Object Store streams"))}</div>`;
    const body = o.none ? empty("database", t("No streams on {p}", { p: "edge-nats" }), t("Streams and their consumers appear here as soon as one exists."), btn("add", t("New stream"), "primary"))
      : o.noMatch ? noMatch(t("No streams or consumers match {f}", { f: "refund" }))
      : `<div class="nt-fill">${tbl(t("Streams and consumers"), cols, rows, "sm")}</div>`;
    const foot = o.none ? "" : `<div class="pg-foot"><span>${o.noMatch ? t("{n} streams · {c} consumers", { n: 0, c: 0 }) : t("{n} streams · {c} consumers · {h} KV and Object Store streams hidden", { n: list.length, c: o.long ? 9 : 21, h: 6 })}</span><span class="flex"></span><span>${t("Pinned first, then by status, then by name")}</span></div>`;
    return `<div class="pg">${head}${cards(kp, "nt-kpis")}${o.fail ? `<p class="nt-warnline" role="status">${t("These numbers are from {time}, not current. The last tick failed: {e}", { time: "10:52:14", e: '<span lang="en">nats: timeout</span>' })}</p>` : ""}${tabs([["streams", "Streams", list.length], ["events", "Events", o.none ? 0 : 128]], "streams")}${bar}<div class="pg-region"${o.none ? ' style="margin-top: 0; border-top: 0"' : ""}>${body}</div>${foot}</div>`;
  }

  // A stream's Consumers (ConsumersList.tsx), the columns of the approved TSK-226 list.
  // Narrow drops Filter, Redelivered and Pull requests: Health already says it in words when one of them is the problem.
  const CONS_LONG = [
    { ...CON("billing"), name: "billing-eu-west-1-production-replica-reporting-readonly-2026-archive-consumer-01", filter: ["orders.eu-west-1.production.replica.reporting.customer.>", "orders.eu-west-1.production.replica.archive.>"], inFilter: 98412004507, pending: 81204551204, ackPending: 120000, maxAckPending: 120000, redelivered: 98412, waiting: 12045, short: "billing" },
    { ...CON("invoice-mailer"), name: "invoice-mailer-eu-west-1-production-replica-reporting-2026-archive-consumer-02", pending: 1204551, short: "invoice-mailer" },
    { ...CON("analytics"), name: "analytics-eu-west-1-production-replica-reporting-readonly-2026-archive-consumer-03", short: "analytics" },
  ];
  function consumersTab(o = {}) {
    const wide = !narrow();
    const s = o.none ? { ...ST.ORDERS_V2 } : o.long ? { ...ST.LONG, cons: 3 } : ST.ORDERS;
    const list = o.long ? CONS_LONG : CONSUMERS;
    const W = wide ? [0, 250, 160, 170, 140, 150, 110, 160, 130, 56] : [0, 212, null, 126, 122, 128, null, null, 106, 56];
    const show = (cells) => cells.filter((_, i) => W[i] !== null).join("");
    const mini = (c) => {
      const total = c.deliver !== "all" ? null : c.filter.length ? c.inFilter : STREAM.messages;
      if (total === null) return `<span class="muted" title="${at(t("Its share is not drawn: it starts later than the first message."))}">—</span>`;
      const left = c.pending + c.ackPending, seg = (cls, n, min) => (n > 0 ? `<span class="${cls}" style="flex: ${n / total} 0 ${min}px"></span>` : "");
      return `<span class="mini" role="img" aria-label="${at(t("{a} acknowledged, {w} awaiting ack, {n} not delivered yet, of {t}", { a: nf(total - left), w: nf(c.ackPending), n: nf(c.pending), t: nf(total) }))}">${seg("k-acked", total - left, 0)}${seg("k-wait", c.ackPending, 3)}${seg("k-todo", c.pending, 3)}</span>`;
    };
    const rows = list.map((c) => {
      const key = c.short ?? c.name, lvl = c.paused ? "neu" : c.mon.level, full = c.maxAckPending > 0 && c.ackPending >= c.maxAckPending && c.ack !== "none";
      const read = o.fail ? ["ok", "No problem in this read"] : [lvl, SHORT[key]];
      return `<tr>${show([nameCell(c.name), td(stat(read[0], t(read[1])), "", t(read[1])), td(c.filter.length ? `<span class="mono">${c.filter.join(", ").replace(/>/g, "&gt;")}</span>` : `<span class="muted">${t("all")}</span>`, "", c.filter.join(", ")), td(mini(c)),
        td(`${nf(c.pending)}${c.mon.rose && !o.fail ? " ↑" : ""}`, `r${c.mon.rose && !o.fail ? " warn" : ""}`), td(c.ack === "none" ? '<span class="muted">—</span>' : `${nf(c.ackPending)} <span class="${full ? "" : "muted"}">/ ${nf(c.maxAckPending)}</span>`, `r${full ? " crit" : ""}`),
        td(c.ack === "none" ? '<span class="muted">—</span>' : nf(c.redelivered), `r${c.redelivered ? " warn" : ""}`), td(c.kind === "push" ? (c.pushBound ? t("push · a client listens") : `<span class="warn">${t("push · no client")}</span>`) : t("{n} open", { n: nf(c.waiting) })), td(agoU2(c.delivered.ago)), td(`<button class="b ib" aria-label="${at(t("Edit consumer {c}", { c: c.name }))}">${ic("edit")}</button>`, "r act")])}</tr>`;
    });
    const cols = [[t("Name"), W[0], "", {}], [t("Health"), W[1], "", { sorted: "up", hint: "The worst of the Monitor's rules for this consumer, in a few words; the tooltip has every rule that fired and its numbers." }], [t("Filter"), W[2]], [t("Where it is"), W[3], "", { hint: "Its messages: acknowledged, awaiting ack, not delivered yet. With a filter, the messages the filter takes." }], [t("Not delivered yet"), W[4], "r", { term: "Pending" }], [t("Awaiting ack"), W[5], "r", { term: "Ack pending / max" }], [t("Redelivered"), W[6], "r"], [t("Pull requests"), W[7]], [t("Last delivery"), W[8]], [`<span style="position: absolute; opacity: 0">${t("Actions")}</span>`, W[9]]].filter((c) => c[1] !== null);
    const legend = `<span class="cx-legend"><span><i class="k-acked"></i>${t("Acknowledged")}</span><span><i class="k-wait"></i>${t("Awaiting ack")}</span><span><i class="k-todo"></i>${t("Not delivered yet")}</span></span>`;
    const bar = o.none ? "" : `<div class="pg-bar">${legend}<span class="flex"></span>${btn("add", t("New consumer…"), "primary")}</div>`;
    const body = o.none ? empty("people-queue", t("No consumers on {s}", { s: s.name }), "", btn("add", t("New consumer…"), "primary")) : `<div class="nt-fill">${tbl(t("Consumers"), cols, rows, "two")}</div>`;
    return `<div class="pg">${streamHead(s, o)}${streamTabs(s, "consumers")}${o.fail ? `<p class="nt-warnline" role="status">${t("Unable to read the Monitor. Health shows this read only.")}</p>` : ""}${bar}<div class="pg-region"${o.none ? ' style="margin-top: 0; border-top: 0"' : ""}>${body}</div></div>`;
  }
  const agoU2 = (s) => t("{a} ago", { a: agoU(s) });
