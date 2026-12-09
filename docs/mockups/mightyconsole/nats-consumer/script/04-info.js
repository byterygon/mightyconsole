  // ---------- The consumer tab's Info view (ConsumerTab.tsx), redrawn: the health line, the bar of its messages with its numbers, the last hour, settings ----------
  const SEV_IC = { ok: "checkmark-circle", warn: "warning", crit: "error-circle", neu: "pause" };

  // Every hint, one per number, the same words in the list's headers (InfoHint: the short line stays, the rest is here).
  const HINT = {
    todo: "Messages this consumer has not delivered to any reader yet. NATS calls it Pending. With a filter, only the messages the filter takes are counted.",
    wait: "Delivered to a reader, not acknowledged yet. NATS calls it Ack pending. At Max ack pending the server delivers nothing new until one is acknowledged; one not acknowledged within the ack wait is delivered again.",
    redel: "Messages awaiting ack that were delivered more than once. NATS calls it Redelivered. Not a total: it falls when they are acknowledged. A message given up on after Max deliver leaves Awaiting ack but stays counted here until it is deleted from the stream, so this number can be larger than Awaiting ack.",
    acked: "Acknowledged messages are done for this consumer. The rate is acknowledgements per second between the Monitor's last two samples; the time to clear is what is left at that rate.",
    pulls: "Pull requests from readers that wait for messages now. NATS calls them Waiting pulls. 0 is normal between two fetches; it matters when messages wait and nothing is delivered for a while.",
    listen: "A push consumer sends to its deliver subject; nothing is delivered while no client subscribes to it.",
    floor: "Every message up to this stream sequence is acknowledged. Above it some are and some are not: readers may acknowledge out of order. NATS calls it the ack floor.",
    delivered: "The last message delivered: its stream sequence, and the consumer sequence, which counts every delivery, redeliveries included.",
    seqs: "Sequences number the stream's messages. Deleted and purged messages leave gaps, so the distance between two sequences is not a number of messages.",
    maxDeliver: "How many times a message is delivered before the server gives up on it (a dead letter).",
    maxAckPending: "How many messages may await ack at once; at the limit, delivery stops.",
    ackWait: "How long the server waits for an ack before it delivers the message again.",
  };
  // Hints that depend on the consumer's settings, as the frames show them.
  const hint = (k, c) => {
    if (k === "wait" && c.ack === "none") return t("Ack policy none: a message is done when it is delivered, so nothing awaits ack.");
    return t(HINT[k]);
  };


  // The health line: the Monitor's findings for this consumer (DOC-28 §3.5), worst first, in one short line under the title.
  const HEALTH = {
    billing: ["crit", "Delivery has stopped", "every message it may deliver awaits ack, so nothing new is delivered until a reader acknowledges one."],
    shipping: ["warn", "Falling behind", "not delivered yet rose from 8,430 to 9,214 over 6 samples; at this rate it clears in about 4 min."],
    "fraud-check": ["warn", "Readers fail some messages", "41 delivered again in the last 5 min, 7 given up on after Max deliver in the last hour."],
    returns: ["warn", "No reader takes messages", "messages wait, nothing was delivered for 2 h and no pull request is open."],
    "invoice-mailer": ["warn", "No client listens", "messages wait and no client subscribes to its deliver subject."],
    analytics: ["neu", "Paused on the server until 18:00", "nothing is delivered while it is paused; the Monitor's Paused rule is off for edge-nats."],
    "search-index": ["ok", "Keeping up", "nothing waits to be delivered."],
    "eu-orders": ["ok", "Keeping up", "the work left clears in about 3 min at this rate and is not rising."],
    reports: ["ok", "Keeping up", "the work left clears in about 1 min at this rate."],
    "audit-tap": ["ok", "Keeping up", "every message is delivered; with ack policy none a message is done when it is sent."],
  };
  // Without the Monitor's samples (Open question 137): only what one read shows.
  const HEALTH_NOW = { shipping: ["ok", "No problem in this read", "trends need the Monitor's samples; the first comes within a minute."] };

  function healthLine(c, o) {
    const [sev, head, text] = o.nomon ? HEALTH_NOW[c.name] : HEALTH[c.name];
    const src = o.nomon ? t("this read only") : t("Monitor, {time}", { time: "10:52:10" });
    const more = c.mon && c.mon.findings.length > 1 && !o.nomon ? ` <span class="muted">· ${t("also {r}", { r: c.mon.findings.slice(1).map((f) => t(f[1])).join(", ") })}</span>` : "";
    return `<div class="cx-status ${sev}" role="status">${ic(SEV_IC[sev], "sm", sev !== "ok")}<span class="cx-msg"><b>${t(head)}</b>: ${t(text)}${more}</span><span class="src">${src}</span><a class="cx-link" href="#">${t("Health rules")} ›</a></div>`;
  }

  // An open InfoHint (Base UI popover): the sentence, and an example from this consumer.
  const tipBox = (k, c, ex, style) => `<div class="cx-tip" role="dialog" style="${style}"><b>${t(TIP_HEAD[k])}</b><span>${hint(k, c)}</span>${ex ? `<span class="ex">${ex}</span>` : ""}</div>`;
  const TIP_HEAD = { redel: "Delivered more than once", floor: "Ack floor", wait: "Awaiting ack", todo: "Not delivered yet" };
  const infOn = (k, c, on) => (on ? `<span class="inf on" tabindex="0" aria-expanded="true" aria-label="${at(hint(k, c))}">${ic("info", "sm", true)}</span>` : inf(hint(k, c)));

  // The total its share is drawn against, or why there is none (Open question 135, checked in the lab): messages before
  // a later start were never its work, and acknowledged messages leave a work-queue or interest stream.
  function shareOf(c, o) {
    if (c.deliver !== "all") return { total: null, why: t("It starts at stream sequence {s} (deliver {d}): the messages before it were never its work, so its share of ORDERS is not drawn. The work left below is exact.", { s: nf(c.startSeq), d: c.deliver }) };
    if (STREAM.retention !== "limits") return { total: null, why: t("Acknowledged messages leave a work-queue or interest stream, so its share is not drawn. The work left below is exact.") };
    if (c.filter.length && o.nocount) return { total: null, why: t("Its share of ORDERS is not drawn: counting the messages {f} takes needs the stream's subject counts, and the server pages them for ORDERS. The work left below is exact.", { f: `<span class="mono">${c.filter.join(", ")}</span>` }) };
    return { total: c.filter.length ? c.inFilter : STREAM.messages, why: "" };
  }

  // Where it is: one big bar of its messages; the numbers under it are its legend, each shown once (layout A, 2026-12-09).
  function position(c, o) {
    const filtered = c.filter.length > 0;
    const { total, why } = shareOf(c, o);
    const m = c.mon && !o.nomon ? c.mon : null;
    const none = c.ack === "none";
    const full = !none && c.maxAckPending > 0 && c.ackPending >= c.maxAckPending;
    const left = c.pending + c.ackPending;
    const acked = total === null ? null : total - left;
    const seg = (cls, n, of, min) => (n > 0 ? `<span class="${cls}" style="flex: ${n / of} 0 ${min}px"></span>` : "");
    let top, bar;
    if (total === null) {
      top = `<p class="cx-why">${why}</p><div class="bl"><span>${t("Work left: {n} messages", { n: `<b>${nf(left)}</b>` })}</span></div>`;
      bar = `<div class="cx-bar" role="img" aria-label="${at(t("Work left: {w} awaiting ack, {n} not delivered yet", { w: nf(c.ackPending), n: nf(c.pending) }))}">${seg("k-wait", c.ackPending, left || 1, 3)}${seg("k-todo", c.pending, left || 1, 3)}</div>`;
    } else {
      const pct = (acked / total) * 100;
      top = `<div class="bl"><span>${filtered ? t("All {n} messages its filter takes", { n: `<b>${nf(total)}</b>` }) + ` <span class="muted">${t("(of {m} in ORDERS)", { m: nf(STREAM.messages) })}</span>` : t("All {n} messages in ORDERS", { n: `<b>${nf(total)}</b>` })}</span><span>${t(none ? "{p}% done" : "{p}% acknowledged", { p: pct > 99 && pct < 100 ? nf(Math.floor(pct * 10) / 10, 1) : nf(pct) })}</span></div>`;
      bar = `<div class="cx-bar" role="img" aria-label="${at(t("{a} acknowledged, {w} awaiting ack, {n} not delivered yet, of {t}", { a: nf(acked), w: nf(c.ackPending), n: nf(c.pending), t: nf(total) }))}">${seg("k-acked", acked, total, 0)}${seg("k-wait", c.ackPending, total, 3)}${seg("k-todo", c.pending, total, 3)}</div>`;
    }
    const num = (k, label, h, val, term, sub, cls = "") => `<div class="cx-num${cls}"><span class="nl"><i class="${k}"></i>${label}${h}</span><span class="nv">${val}</span>${term ? `<span class="cx-t">${term}</span>` : ""}${sub ? `<span class="ns">${sub}</span>` : ""}</div>`;
    const rate = m ? (m.ackRate ? `<span>${t("{r} a second", { r: `<b>${nf(m.ackRate, 1)}</b>` })}</span>` : c.paused ? t("none while paused") : t("none in the last minute")) : t("rate: needs the Monitor's samples");
    const ackedNum = none
      ? num("k-acked", t("Done"), "", nf(total), "", t("delivered once, no ack needed"))
      : acked === null
        ? num("k-acked", t("Acknowledged"), infOn("acked", c), m ? `${nf(m.ackRate, 1)} <small>${t("a second")}</small>` : "—", "", m && m.drain !== "never" && m.drain !== "0 s" ? t("clears in about {d}", { d: du(m.drain) }) : "")
        : num("k-acked", t("Acknowledged"), infOn("acked", c), nf(acked), "", rate);
    const given = c.redelivered > c.ackPending ? `<span class="warn">${t("at least {n} of them were given up on and stay counted", { n: nf(c.redelivered - c.ackPending) })}</span>` : "";
    const redelTip = o.tip === "redel" ? tipBox("redel", c, t("Here: {r} against {w} awaiting ack, so at least {g} were given up on after their {md}th delivery. They stay in this number until they are deleted from ORDERS (Dead letters → Delete originals).", { r: nf(c.redelivered), w: nf(c.ackPending), g: nf(c.redelivered - c.ackPending), md: c.maxDeliver }), "top: calc(100% + 6px); inset-inline-start: 0") : "";
    const waitNum = none
      ? num("k-wait", t("Awaiting ack"), infOn("wait", c), `<small>${t("no acks")}</small>`, "", t("ack policy none"))
      : num("k-wait", t("Awaiting ack"), infOn("wait", c, o.tip === "wait"), `<span title="${at(t("{n} of {max} at most", { n: nf(c.ackPending), max: nf(c.maxAckPending) }))}">${nf(c.ackPending)} <small>/ ${nf(c.maxAckPending)}</small></span>`, "Ack pending",
          `<span class="sl${c.redelivered ? " warn" : ""}"><b>${nf(c.redelivered)}</b> ${t("delivered more than once")}${infOn("redel", c, o.tip === "redel")}</span>${given}${redelTip}`, full ? " crit" : "");
    const rising = m && m.rose;
    const todoNum = num("k-todo", t("Not delivered yet"), infOn("todo", c, o.tip === "todo"), `${nf(c.pending)}${rising ? `<span class="up" title="${at(t("rose from {a} over the last 6 samples", { a: nf(m.rose[0]) }))}">${ic("chevron-up", "sm")}</span>` : ""}`, "Pending", "", rising ? " warn" : "");
    const readers = c.kind === "push"
      ? `<span${c.pushBound ? "" : ' class="warn"'}>${t("Client listening")}${inf(hint("listen", c))} <b>${c.pushBound ? t("Yes") : t("No")}</b> ${t("on {s}", { s: `<span class="mono">${c.deliverSubject}</span>` })}</span>`
      : `<span>${t("Pull requests open")}${inf(hint("pulls", c))} <b>${nf(c.waiting)}</b></span>`;
    const floorTip = o.tip === "floor" ? tipBox("floor", c, t("Here: everything up to {f} is acknowledged. Between {f} and {d}, the last delivered, {w} messages await ack; the others there are already acknowledged.", { f: nf(c.floor.s), d: nf(c.delivered.s), w: nf(c.ackPending) }), "top: calc(100% + 6px); inset-inline-end: 0") : "";
    const facts = `<div class="cx-facts">${readers}<span>${t("Last delivered {a} ago, stream sequence {s}", { a: du(c.delivered.ago), s: `<b>${nf(c.delivered.s)}</b>` })}${inf(hint("delivered", c))}</span><span style="position: relative">${t("Ack floor")}${infOn("floor", c, o.tip === "floor")} <b>${nf(c.floor.s)}</b>${floorTip}</span></div>`;
    return `<section class="cx-pos" aria-label="${t("Where it is")}">${top}${bar}<div class="cx-nums">${total === null ? "" : ackedNum}${waitNum}${todoNum}${total === null ? ackedNum : ""}</div>${facts}</section>`;
  }

  // The last hour of Not delivered yet, from the Monitor's samples of this consumer (ConsumerRow.series).
  function chart(c, o) {
    const head = `<h3>${t("Not delivered yet · last hour")}</h3>`;
    if (o.nomon || !c.mon) return `<section class="cx-chart">${head}<div class="empty">${t("Collecting: the Monitor started watching ORDERS at {time}. Its samples appear here as they come, up to one hour.", { time: "10:52:08" })}</div></section>`;
    const v = c.mon.series, max = Math.max(...v, 1);
    const step = Math.pow(10, Math.floor(Math.log10(max)));
    const top = Math.ceil(max / step) * step;
    const W = 400, H = 100, X = (i) => (i / (v.length - 1)) * W, Y = (x) => H - (x / top) * H;
    const line = v.map((x, i) => `${i ? "L" : "M"}${X(i).toFixed(1)} ${Y(x).toFixed(1)}`).join(" ");
    const ticks = [0, top / 2, top].map((y) => `<line class="grid" x1="0" x2="${W}" y1="${Y(y)}" y2="${Y(y)}"/><text x="-6" y="${Y(y) + 4}" text-anchor="end">${nf(y)}</text>`).join("");
    const xl = [[0, t("{m} min ago", { m: 60 }), "start"], [W / 2, t("{m} min ago", { m: 30 }), "middle"], [W, t("now"), "end"]].map(([x, s, a]) => `<text x="${x}" y="${H + 16}" text-anchor="${a}">${s}</text>`).join("");
    const last = v[v.length - 1];
    return `<section class="cx-chart">${head}<svg viewBox="-44 -6 ${W + 50} ${H + 24}" role="img" aria-label="${at(t("Not delivered yet over the last hour, from {a} to {b}", { a: nf(v[0]), b: nf(last) }))}">${ticks}<path class="area" d="${line} L${W} ${H} L0 ${H} Z"/><path class="line" d="${line}"/><circle class="now" cx="${W}" cy="${Y(last)}" r="4"/>${xl}</svg>
      <span class="cap">${t("The Monitor's samples of {c}: every 10 s while its stream is open there or here, once a minute otherwise.", { c: c.name })}</span></section>`;
  }

  // Settings and sequences in one table of two columns; a number already shown above is not repeated here.
  function lists(c) {
    const row = (dt, dd, h) => `<dt>${dt}${h ? inf(h) : ""}</dt><dd>${dd}</dd>`;
    const rows = [
      row(t("Filter"), c.filter.length ? `<span class="mono">${c.filter.join(", ")}</span>` : t("every subject")),
      row(t("Deliver"), c.deliver === "all" ? t("all") : t("new messages, from stream sequence {s}", { s: nf(c.startSeq) })),
      row(t("Ack"), c.ack === "none" ? "none" : t("{p}, wait {w}", { p: c.ack, w: du(c.ackWait) }), t(HINT.ackWait)),
      row(t("Max deliver"), c.ack === "none" ? "—" : nf(c.maxDeliver), t(HINT.maxDeliver)),
      c.kind === "push" ? "" : row(t("Replay"), "instant"),
      row(t("Consumer sequence"), t("{d} delivered · {f} ack floor", { d: nf(c.delivered.c), f: nf(c.floor.c) }), hint("delivered", c)),
      row(t("Stream ORDERS"), t("sequences {f} to {l}", { f: nf(STREAM.first), l: nf(STREAM.last) }), hint("seqs", c)),
      row(t("Created"), t("{a} ago", { a: c.created.replace(" days", "") + (LANG === "vi" ? " ngày" : " days") })),
      row(t("Replicas"), t("as the stream (3)")),
    ].join("");
    return `<section class="cx-set"><h3>${t("Settings and sequences")}</h3><dl class="cx-dl">${rows}</dl></section>`;
  }

  const kindLabel = (c) => `${c.kind} · ${c.durable ? "durable" : "ephemeral"}`;
  function head(c, o) {
    const ar = o.err
      ? `<span class="cx-ar bad">${ic("error-circle", "sm")}${t("Not updated since {time}", { time: NOW })}</span>`
      : `<span class="cx-ar">${o.loading ? "" : t("Updated {time}", { time: NOW })}</span>`;
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${c.name}<span class="cp" title="${t("Copy consumer name")}">${ic("copy")}</span>${bdg("neu", kindLabel(c))}${c.paused ? bdg("warn", t("paused on the server")) : ""}</h2><p class="pg-sub">${t("Consumer of {s}", { s: "<b>ORDERS</b>" })}</p></div>
      <div class="pg-actions">${ar}<button class="b">${ic("arrow-clockwise")}${t("Every 2 s")}${ic("chevron-down", "sm")}</button><button class="b">${ic("delete")}${t("Delete")}</button></div></div>
      <div class="stabs" role="tablist"><span class="stab sel" role="tab">${t("Info")}</span><span class="stab" role="tab">${t("Dead letters")} <span class="n">${c.mon ? c.mon.dead : 0}</span></span></div>`;
  }

  function infoPage(name, o = {}) {
    const c = CON(name);
    if (o.loading) {
      const sk = (w, cls = "", h = "") => `<span class="skel ${cls}" style="width: ${w}${h ? `; height: ${h}; border-radius: var(--by-radius-md)` : ""}"></span>`;
      const n = `<div class="cx-num">${sk("90px")}${sk("70px", "big")}${sk("120px")}</div>`;
      return `<div class="pg">${head(c, o)}<div class="cx" aria-busy="true"><span class="sr-only">${t("Loading the consumer")}</span><div class="cx-status neu">${sk("16px")}${sk("420px")}</div><div class="cx-hero"><div class="cx-pos">${sk("220px")}${sk("100%", "", "24px")}<div class="cx-nums">${n}${n}${n}</div>${sk("380px")}</div><div class="cx-chart">${sk("160px")}${sk("100%", "", "120px")}</div></div><section class="cx-set">${sk("160px")}${sk("100%", "", "110px")}</section></div></div>`;
    }
    if (o.gone) {
      return `<div class="pg">${head(c, { err: true })}<div class="cx"><div class="empty-state">${ic("error-circle", "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${t("Consumer {c} was not found on ORDERS", { c: c.name })}</h2><p class="pg-sub">${t("Someone deleted it, or its inactive threshold passed. NotFound from edge-nats at {time}.", { time: NOW })}</p><div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">${ic("arrow-clockwise")}${t("Try again")}</button><button class="b">${ic("database")}${t("Open the stream's consumers")}</button></div></div></div></div>`;
    }
    const errAlert = o.err ? al("bad", "error-circle", t("Could not refresh: edge-nats did not answer within 5 s"), t("These are the numbers of {time}. Mightyconsole tries again every 2 s; the health line and the chart wait for the next answer.", { time: NOW }), `<button class="b sm">${ic("arrow-clockwise", "sm")}${t("Try again")}</button>`) : "";
    return `<div class="pg">${head(c, o)}<div class="cx">${errAlert}${healthLine(c, o)}<div class="cx-hero">${position(c, o)}${chart(c, o)}</div>${lists(c)}</div></div>`;
  }
