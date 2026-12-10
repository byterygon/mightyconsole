  // ---------- 4 · Atomic batch publish (Open question 161) ----------
  const BATCH = [
    ["orders.created", 1, '{"id":"o-58830","items":2}'], ["orders.paid", 1, '{"id":"o-58830","total":64.00}'], ["orders.created", 1, '{"id":"o-58831","items":1}'], ["orders.paid", 1, '{"id":"o-58831","total":8.99}'], ["orders.eu.paid", 2, '{"id":"o-58832","total":17.00}'],
  ];
  function batchPage(o = {}) {
    const rows = BATCH.map(([s, h, v], i) => `<div class="nw-bt-row${o.refused && i === 3 ? " bad" : ""}"><span class="n">${i + 1}</span><span class="mono">${s}</span><span class="muted">${h === 1 ? t("1 header") : t("{n} headers", { n: h })}</span><span class="mono op-val">${v}</span><span class="acts"><button class="b" aria-label="${t("Duplicate")}">${ic("copy")}</button><button class="b" aria-label="${t("Remove")}">${ic("dismiss")}</button></span></div>`).join("");
    const form = `<div class="op-pub-form">
        ${field(t("Mode"), tg([t("Publish"), t("Request"), t("Publish to stream")], t("Publish to stream")))}
        ${field("", tg([t("One message"), t("Batch")], t("Batch")), t("All the messages are stored, or none. Up to {n}.", { n: nf(1000) }))}
        <div class="field"><label>${t("Messages")} <span class="muted" style="font-weight: 400">${t("{n} in ORDERS, which allows atomic batches", { n: 12 })}</span></label><div class="nw-bt">${rows}<div class="nw-bt-more muted">${t("… and {n} more", { n: 7 })}</div></div>
          <div style="display: flex; gap: var(--by-space-inline-sm)"><button class="b sm subtle">${ic("add", "sm")}${t("Add a message")}</button><button class="b sm subtle">${ic("arrow-import", "sm")}${t("Paste JSON lines…")}</button></div></div>
        <div class="op-send"><button class="b primary">${ic("send")}${t("Publish all or none")}</button><span class="muted">${kbd("Ctrl+Enter")}</span></div></div>`;
    const res = o.refused
      ? `<div class="op-ack bad">${ic("error-circle")}<div><b>${t("Refused by ORDERS: nothing was stored")}</b><span>${t("A message's Nats-Msg-Id is one ORDERS already stored in its 2 min window. The server does not say which: message 4 has order-58831-paid, published at 10:51:20.")}</span><span class="mono muted">atomic publish batch contains duplicate message id (10201)</span></div></div>
         <p class="op-lockline">${ic("info", "sm")}${t("Checked before sending: an id used twice in the list, Nats-Expected-Last-Msg-Id (NATS refuses it in a batch), more than {n} messages, a subject of another stream.", { n: nf(1000) })}</p>`
      : `<div class="op-ack ok">${ic("checkmark-circle")}<div><b>${t("Stored {n} messages in {s}", { n: 12, s: "ORDERS" })}</b><span>${t("Sequences {a} to {b}, in the list's order.", { a: nf(2326626), b: nf(2326637) })}</span></div></div><dl class="kv"><dt>${t("Batch id")}</dt><dd class="mono">mc-7Hq2xQ</dd><dt>${t("Count")}</dt><dd>12</dd><dt>${t("Answered in")}</dt><dd>18 ms</dd></dl>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Publish")}</h2><p class="pg-sub">${t("edge-nats · to a stream, with its ack")}</p></div></div><div class="op-pub">${form}<aside class="op-pub-res"><h3>${t("Ack")}</h3>${res}</aside></div></div>`;
  }

  // ---------- 5 · Consumer reset (Open question 160), NATS 2.14: billing's numbers are the consumer mockup's ----------
  const moreMenu = () => {
    const v214 = LEVEL() >= 4;
    const reset = v214 ? `<div class="mi hi">${ic("arrow-reset")}${t("Reset position…")}</div>` : `<div class="mi dis" aria-disabled="true" title="${at(t("Needs NATS 2.14; edge-nats runs {v}.", { v: SRV }))}">${ic("arrow-reset")}${t("Reset position…")}<span class="d">${t("needs NATS 2.14")}</span></div>`;
    return `<div class="menu" role="menu" style="inset-inline-end: 24px; top: 98px; min-width: 260px"><div class="mi">${ic("copy")}${t("Copy as JSON")}</div><div class="mi">${ic("arrow-right")}${t("Step down leader…")}</div>${reset}<div class="ms"></div><div class="mi danger">${ic("delete")}${t("Delete consumer…")}</div></div>${v214 ? "" : `<div class="tipbox" role="tooltip" style="inset-inline-end: 292px; top: 166px"><b>${t("Reset needs NATS 2.14")}</b><span>${t("edge-nats runs {v}. NATS 2.12 does not answer a reset at all, so Mightyconsole does not send one.", { v: SRV })}</span></div>`}`;
  };
  // o.skip: Skip to the end chosen.
  function resetDlg(o = {}) {
    const c = CON("billing");
    const next = c.floor.s + 1;
    const effect = o.skip
      ? al("bad", "warning", t("{n} messages are skipped: billing never delivers them", { n: nf(4822) }), t("{a} not delivered yet and {b} awaiting ack. They stay in ORDERS; other consumers are not affected. The next message billing delivers is the next one published, {s}.", { a: nf(4812), b: nf(10), s: nf(STREAM.last + 1) }))
      : al("warn", "warning", t("{n} messages are delivered again", { n: nf(11) }), t("Messages {a} to {b} were delivered already, {c} of them awaiting ack now: billing's readers get them again and must cope with a second time.", { a: nf(next), b: nf(c.delivered.s), c: nf(10) }));
    return `<div class="scrim"></div><div class="dlg wide" role="alertdialog" aria-label="${at(t("Reset the position of billing?"))}">
      <h2 class="dt">${t("Reset the position of billing?")}</h2>
      ${destroyBlock(`<b>ORDERS</b> · ${t("consumer {c}", { c: '<span class="mono">billing</span>' })} · ${t("acknowledged up to {f}, delivered up to {d}", { f: nf(c.floor.s), d: nf(c.delivered.s) })}`)}
      <div class="opts" role="radiogroup" aria-label="${at(t("Start from"))}">
        ${opt("rs", t("Deliver again what is not acknowledged"), t("Back to the ack floor: the next message delivered is {n}.", { n: nf(next) }), { sel: !o.skip })}
        ${opt("rs", t("From a sequence…"), t("The next message delivered is the one you name, {a} or later (billing delivers all).", { a: nf(STREAM.first) }))}
        ${opt("rs", t("Skip to the end"), t("The next message delivered is the next one published."), { sel: !!o.skip })}
      </div>
      ${effect}
      <ul class="op-ul"><li>${t("Awaiting ack and Redelivered go to 0; consumer sequences start again from 1, so the Monitor's chart shows a jump.")}</li><li>${t("A pause stays. The audit entry keeps the old position: another reset can go back to it while ORDERS still holds those messages.")}</li></ul>
      <div class="df">${auditNote(P.alice.n)}<button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("arrow-reset")}${t("Reset position")}`)}</div></div>`;
  }
