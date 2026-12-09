  // ---------- The consumer tab's Info view (ConsumerTab.tsx), redrawn: health line, flow, where it is, the last hour, settings ----------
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

  // The health line: the Monitor's findings for this consumer (DOC-28 §3.5) in one sentence, worst first.
  const HEALTH = {
    billing: ["crit", "Delivery has stopped", "10 of 10 messages are delivered and not acknowledged (Max ack pending 10). The server delivers nothing new until a reader acknowledges one; each is delivered again after the ack wait (30 s), up to Max deliver (5)."],
    shipping: ["warn", "Falling behind", "Not delivered yet rose from 8,430 to 9,214 over the last 6 samples. Acknowledging 38.4 a second, it would clear in about 4 min if nothing new came."],
    "fraud-check": ["warn", "Readers fail some messages", "41 messages were delivered again in the last 5 min, and 7 were given up on after Max deliver (5) in the last hour: readers did not acknowledge them in time, or asked for them again."],
    returns: ["warn", "No reader takes messages", "1,240 messages wait, nothing was delivered for 2 h and no pull request is open. Start a reader for returns, or delete the consumer if nothing uses it."],
    "invoice-mailer": ["warn", "No client listens", "3,310 messages wait. This push consumer delivers to mail.invoices and no client subscribes to it; nothing was delivered for 47 min."],
    analytics: ["neu", "Paused on the server until 18:00", "Nothing is delivered while it is paused; 120,400 messages wait. The Monitor's Paused rule is off for edge-nats, so this is not a warning."],
    "search-index": ["ok", "Keeping up", "Nothing waits to be delivered; 3 messages await ack, acknowledged at 52.1 a second."],
    "eu-orders": ["ok", "Keeping up", "1,830 messages not delivered yet would clear in about 3 min at 11.8 acks a second, and the number is not rising."],
    reports: ["ok", "Keeping up", "412 messages not delivered yet would clear in about 1 min at 6.2 acks a second."],
    "audit-tap": ["ok", "Keeping up", "Every message is delivered; ack policy none, so a message is done when it is sent."],
  };
  // Without the Monitor's samples (Open question 137): only what one read shows.
  const HEALTH_NOW = { shipping: ["ok", "No problem in this read", "Trends (a growing backlog, redeliveries, dead letters) need the Monitor's samples; the first comes within a minute."] };

  function healthLine(c, o) {
    const [sev, head, text] = o.nomon ? HEALTH_NOW[c.name] : HEALTH[c.name];
    const src = o.nomon
      ? t("From this read only · the Monitor started watching ORDERS at {time}", { time: "10:52:08" })
      : t("Monitor rules of edge-nats · checked {time}", { time: "10:52:10" });
    const extra = c.mon && c.mon.findings.length > 1 && !o.nomon ? `<span>${t("{n} rules fired", { n: c.mon.findings.length })}: ${c.mon.findings.map((f) => t(f[1])).join(" · ")}</span>` : "";
    const acts = [
      c.name === "fraud-check" ? `<button class="b sm">${ic("dismiss-circle", "sm")}${t("Dead letters")} <span class="muted">7</span></button>` : "",
      `<button class="b sm subtle">${ic("options", "sm")}${t("Health rules")}</button>`,
      `<button class="b sm subtle">${ic("board", "sm")}${t("Open in Monitor")}</button>`,
    ].join("");
    return `<div class="cx-health ${sev}" role="status">${ic(SEV_IC[sev], "", sev !== "ok")}<div class="cx-ht"><span class="hh">${t(head)}</span><span class="hd">${t(text)}</span><span class="cx-src"><span>${src}</span>${extra}</span></div><div class="ha">${acts}</div></div>`;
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

  // The flow: not delivered yet → awaiting ack → acknowledged; the readers beside it.
  function flow(c, o) {
    const total = shareOf(c, o).total;
    const acked = total === null ? null : total - c.pending - c.ackPending;
    const m = c.mon && !o.nomon ? c.mon : null;
    const full = c.maxAckPending > 0 && c.ackPending >= c.maxAckPending;
    const rising = m && m.rose ? `<span class="ts">${t("rose from {a} over the last 6 samples", { a: nf(m.rose[0]) })}</span>` : "";
    const todo = `<div class="cx-tile${m && m.rose ? " warn" : ""}"><span class="tl"><span class="sw k-todo"></span>${t("Not delivered yet")}${infOn("todo", c, o.tip === "todo")}</span><span class="tv">${nf(c.pending)}</span><span class="cx-t">Pending</span>${rising}</div>`;
    const waitTile = c.ack === "none"
      ? `<div class="cx-tile"><span class="tl"><span class="sw k-wait"></span>${t("Awaiting ack")}${infOn("wait", c)}</span><span class="tv"><small>${t("no acks")}</small></span><span class="cx-t">Ack pending</span><span class="ts">${t("ack policy none")}</span></div>`
      : `<div class="cx-tile${full ? " crit" : ""}"><span class="tl"><span class="sw k-wait"></span>${t("Awaiting ack")}${infOn("wait", c, o.tip === "wait")}</span><span class="tv">${nf(c.ackPending)} <small>${t("of {max} at most", { max: nf(c.maxAckPending) })}</small></span>
          <span class="cx-meter${full ? " crit" : ""}" role="img" aria-label="${at(t("{n} of {max} at most", { n: nf(c.ackPending), max: nf(c.maxAckPending) }))}"><span style="width: ${Math.max(c.ackPending ? 2 : 0, (c.ackPending / c.maxAckPending) * 100)}%"></span></span>
          <span class="cx-t">Ack pending · Max ack pending</span>
          <span class="cx-sub${c.redelivered ? " warn" : ""}" style="position: relative"><span class="sl"><b>${nf(c.redelivered)}</b> ${t("delivered more than once")}${infOn("redel", c, o.tip === "redel")}</span><span class="cx-t">Redelivered</span>${c.redelivered > c.ackPending ? `<span>${t("at least {n} of them were given up on and stay counted", { n: nf(c.redelivered - c.ackPending) })}</span>` : ""}${o.tip === "redel" ? tipBox("redel", c, t("Here: {r} against {w} awaiting ack, so at least {g} were given up on after their {md}th delivery. They stay in this number until they are deleted from ORDERS (Dead letters → Delete originals).", { r: nf(c.redelivered), w: nf(c.ackPending), g: nf(c.redelivered - c.ackPending), md: c.maxDeliver }), "top: calc(100% + 6px); inset-inline-end: -40px") : ""}</span></div>`;
    const ackTile = c.ack === "none"
      ? `<div class="cx-tile"><span class="tl"><span class="sw k-acked"></span>${t("Done")}</span><span class="tv">${nf(total)}</span><span class="ts">${t("delivered once, no ack needed")}</span></div>`
      : `<div class="cx-tile"><span class="tl"><span class="sw k-acked"></span>${t("Acknowledged")}${infOn("acked", c)}</span><span class="tv">${acked === null ? `${m ? nf(m.ackRate, 1) : "—"} <small>${t("a second")}</small>` : nf(acked)}</span>
          <span class="ts">${m ? (m.ackRate ? `${acked === null ? "" : `<b>${nf(m.ackRate, 1)}</b> ${t("a second")} · `}${m.drain === "never" ? t("not clearing") : m.drain === "0 s" ? t("nothing waiting") : t("clears in about {d}", { d: du(m.drain) })}` : c.paused ? t("none while paused") : t("none in the last minute")) : t("rate: needs the Monitor's samples")}</span></div>`;
    const side = c.kind === "push"
      ? `<div class="cx-tile side${c.pushBound ? "" : " warn"}"><span class="tl">${t("Client listening")}${inf(hint("listen", c))}</span><span class="tv">${c.pushBound ? t("Yes") : t("No")}</span><span class="cx-t">push bound</span><span class="ts">${t("on {s}", { s: `<span class="mono">${c.deliverSubject}</span>` })}</span></div>`
      : `<div class="cx-tile side"><span class="tl">${t("Pull requests open")}${inf(hint("pulls", c))}</span><span class="tv">${nf(c.waiting)}</span><span class="cx-t">Waiting pulls</span><span class="ts">${t("last delivery {a} ago", { a: du(c.delivered.ago) })}</span></div>`;
    const arrow = `<span class="cx-arrow" aria-hidden="true">${ic("arrow-right")}</span>`;
    return `<section class="cx-flow" aria-label="${t("Messages of this consumer")}">${todo}${arrow}${waitTile}${arrow}${ackTile}${side}</section>`;
  }

  // Where it is: its messages as one bar (acknowledged, awaiting ack, not delivered yet), then the work left magnified.
  function position(c, o) {
    const filtered = c.filter.length > 0;
    const { total, why } = shareOf(c, o);
    const left = c.pending + c.ackPending;
    const seg = (cls, n, of, min) => (n > 0 ? `<span class="${cls}" style="flex: ${n / of} 0 ${min}px"></span>` : "");
    let whole;
    if (total === null) {
      whole = `<div class="cx-nobar">${why}</div>`;
    } else {
      const acked = total - left;
      const ackedPct = (acked / total) * 100;
      whole = `<div class="cx-barrow"><div class="bl"><span>${filtered ? t("All {n} messages its filter takes", { n: `<b>${nf(total)}</b>` }) + ` <span class="muted">${t("(of {m} in ORDERS)", { m: nf(STREAM.messages) })}</span>` : t("All {n} messages in ORDERS", { n: `<b>${nf(total)}</b>` })}</span><span>${t("{p}% acknowledged", { p: ackedPct > 99 && ackedPct < 100 ? nf(Math.floor(ackedPct * 10) / 10, 1) : nf(ackedPct) })}</span></div>
        <div class="cx-bar" role="img" aria-label="${at(t("{a} acknowledged, {w} awaiting ack, {n} not delivered yet, of {t}", { a: nf(acked), w: nf(c.ackPending), n: nf(c.pending), t: nf(total) }))}">${seg("k-acked", acked, total, 0)}${seg("k-wait", c.ackPending, total, 3)}${seg("k-todo", c.pending, total, 3)}</div></div>
        ${left ? `<div class="cx-zoom" aria-hidden="true"><svg viewBox="0 0 100 12" preserveAspectRatio="none"><path d="M${Math.min(ackedPct, 97).toFixed(2)} 0 L100 0 L100 12 L0 12 Z" vector-effect="non-scaling-stroke"/></svg></div>` : ""}`;
    }
    const work = left
      ? `<div class="cx-barrow"><div class="bl"><span>${t("Work left: {n} messages", { n: `<b>${nf(left)}</b>` })}</span><span>${c.ack === "none" ? "" : t("{w} awaiting ack · {n} not delivered yet", { w: nf(c.ackPending), n: nf(c.pending) })}</span></div>
          <div class="cx-bar" role="img" aria-label="${at(t("Work left: {w} awaiting ack, {n} not delivered yet", { w: nf(c.ackPending), n: nf(c.pending) }))}">${seg("k-wait", c.ackPending, left, 3)}${seg("k-todo", c.pending, left, 3)}</div></div>`
      : `<div class="cx-seq">${ic("checkmark-circle", "sm")}${t("Nothing left: every message is delivered and acknowledged.")}</div>`;
    const legend = `<div class="cx-legend"><span><i class="k-acked"></i>${t(c.ack === "none" ? "Done" : "Acknowledged")}</span><span><i class="k-wait"></i>${t("Awaiting ack")}</span><span><i class="k-todo"></i>${t("Not delivered yet")}</span></div>`;
    const seq = `<div class="cx-seq" style="position: relative">${t("Ack floor")}${infOn("floor", c, o.tip === "floor")}: ${t("acknowledged with no gap up to stream sequence {f}", { f: `<b>${nf(c.floor.s)}</b>` })}
        ${o.tip === "floor" ? tipBox("floor", c, t("Here: everything up to {f} is acknowledged. Between {f} and {d}, the last delivered, {w} messages await ack; the others there are already acknowledged.", { f: nf(c.floor.s), d: nf(c.delivered.s), w: nf(c.ackPending) }), "top: calc(100% + 6px); inset-inline-start: 0") : ""}</div>
      <div class="cx-seq">${t("Last delivered: stream sequence {d}", { d: `<b>${nf(c.delivered.s)}</b>` })} · ${t("ORDERS ends at {l}", { l: `<b>${nf(STREAM.last)}</b>` })}${inf(hint("seqs", c))}</div>`;
    return `<section class="cx-pos" aria-label="${t("Where it is")}"><h3>${t("Where it is")}</h3>${whole}${work}${legend}${seq}</section>`;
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

  // Settings and sequences, with a hint on every NATS term.
  function lists(c) {
    const row = (dt, dd, h) => `<dt>${dt}${h ? inf(h) : ""}</dt><dd>${dd}</dd>`;
    const settings = [
      row(t("Filter"), c.filter.length ? `<span class="mono">${c.filter.join(", ")}</span>` : t("every subject")),
      row(t("Deliver"), c.deliver === "all" ? t("all") : t("new messages, from stream sequence {s}", { s: nf(c.startSeq) })),
      row(t("Ack"), c.ack === "none" ? "none" : t("{p}, wait {w}", { p: c.ack, w: du(c.ackWait) }), t(HINT.ackWait)),
      row(t("Max deliver"), c.ack === "none" ? "—" : nf(c.maxDeliver), t(HINT.maxDeliver)),
      row(t("Max ack pending"), c.ack === "none" ? "—" : nf(c.maxAckPending), t(HINT.maxAckPending)),
      c.kind === "push" ? row(t("Deliver subject"), `<span class="mono">${c.deliverSubject}</span> · ${c.pushBound ? t("a client listens") : t("no client listens")}`) : "",
      row(t("Replay"), "instant"),
    ].join("");
    const seqs = [
      row(t("Last delivered"), t("stream {s} · consumer {c} · {a} ago", { s: nf(c.delivered.s), c: nf(c.delivered.c), a: du(c.delivered.ago) }), hint("delivered", c)),
      row(t("Ack floor"), t("stream {s} · consumer {c} · {a} ago", { s: nf(c.floor.s), c: nf(c.floor.c), a: du(c.floor.ago) }), hint("floor", c)),
      row(t("Stream ORDERS"), t("{n} messages, sequences {f} to {l}", { n: nf(STREAM.messages), f: nf(STREAM.first), l: nf(STREAM.last) }), hint("seqs", c)),
      row(t("Created"), t("{a} ago", { a: c.created.replace(" days", "") + (LANG === "vi" ? " ngày" : " days") })),
      row(t("Replicas"), t("as the stream (3)")),
    ].join("");
    return `<div class="cx-dls"><section><h3 style="margin-bottom: var(--by-space-stack-sm)">${t("Settings")}</h3><dl class="cx-dl">${settings}</dl></section><section><h3 style="margin-bottom: var(--by-space-stack-sm)">${t("Sequences")}</h3><dl class="cx-dl">${seqs}</dl></section></div>`;
  }

  const kindLabel = (c) => `${c.kind} · ${c.durable ? "durable" : "ephemeral"}`;
  function head(c, o) {
    const sub = [t("Consumer of {s}", { s: "<b>ORDERS</b>" }), c.filter.length ? t("filter {f}", { f: `<span class="mono">${c.filter.join(", ")}</span>` }) : "", c.ack === "none" ? t("no acks") : t("ack {p}, wait {w}", { p: c.ack, w: du(c.ackWait) }), c.ack === "none" ? "" : t("max deliver {m}", { m: c.maxDeliver })].filter(Boolean).join(" · ");
    const ar = o.err
      ? `<span class="cx-ar bad">${ic("error-circle", "sm")}${t("Not updated since {time}", { time: NOW })}</span>`
      : `<span class="cx-ar">${o.loading ? "" : t("Updated {time}", { time: NOW })}</span>`;
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${c.name}<span class="cp" title="${t("Copy consumer name")}">${ic("copy")}</span>${bdg("neu", kindLabel(c))}${c.paused ? bdg("warn", t("paused on the server")) : ""}</h2><p class="pg-sub">${sub}</p></div>
      <div class="pg-actions">${ar}<button class="b">${ic("arrow-clockwise")}${t("Every 2 s")}${ic("chevron-down", "sm")}</button><button class="b">${ic("delete")}${t("Delete")}</button></div></div>
      <div class="stabs" role="tablist"><span class="stab sel" role="tab">${t("Info")}</span><span class="stab" role="tab">${t("Dead letters")} <span class="n">${c.mon ? c.mon.dead : 0}</span></span></div>`;
  }

  function infoPage(name, o = {}) {
    const c = CON(name);
    if (o.loading) {
      const sk = (w, cls = "") => `<span class="skel ${cls}" style="width: ${w}px"></span>`;
      const tile = `<div class="cx-tile">${sk(90)}${sk(70, "big")}${sk(120)}</div>`;
      return `<div class="pg">${head(c, o)}<div class="cx" aria-busy="true"><span class="sr-only">${t("Loading the consumer")}</span><div class="cx-health neu">${sk(18)}<div class="cx-ht">${sk(160)}${sk(520)}</div></div><div class="cx-flow">${tile}<span></span>${tile}<span></span>${tile}${tile}</div><div class="cx-two"><div class="cx-pos">${sk(120)}<span class="skel" style="width: 100%; height: 14px"></span><span class="skel" style="width: 100%; height: 14px"></span></div><div class="cx-chart">${sk(160)}<span class="skel" style="width: 100%; height: 120px; border-radius: var(--by-radius-md)"></span></div></div></div></div>`;
    }
    if (o.gone) {
      return `<div class="pg">${head(c, { err: true })}<div class="cx"><div class="empty-state">${ic("error-circle", "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${t("Consumer {c} was not found on ORDERS", { c: c.name })}</h2><p class="pg-sub">${t("Someone deleted it, or its inactive threshold passed. NotFound from edge-nats at {time}.", { time: NOW })}</p><div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">${ic("arrow-clockwise")}${t("Try again")}</button><button class="b">${ic("database")}${t("Open the stream's consumers")}</button></div></div></div></div>`;
    }
    const errAlert = o.err ? al("bad", "error-circle", t("Could not refresh: edge-nats did not answer within 5 s"), t("These are the numbers of {time}. Mightyconsole tries again every 2 s; the health line and the chart wait for the next answer.", { time: NOW }), `<button class="b sm">${ic("arrow-clockwise", "sm")}${t("Try again")}</button>`) : "";
    return `<div class="pg">${head(c, o)}<div class="cx">${errAlert}${healthLine(c, o)}${flow(c, o)}<div class="cx-two">${position(c, o)}${chart(c, o)}</div>${lists(c)}</div></div>`;
  }
