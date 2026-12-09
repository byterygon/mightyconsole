  // ---------- The stream tab (StreamTab.tsx) with its new actions: TSK-255 delete one message, TSK-256 message TTL, TSK-257 the hidden settings, TSK-259 cluster ----------
  // ORDERS is R3 on cluster edge (leader nats-2); AUDIT is R1 on nats-1. SESSIONS allows per-message TTL.
  const PEERS = [["nats-2", "leader", "—"], ["nats-1", "current", "0"], ["nats-3", "current", "0"]];
  const stabs = (sel, n = 10) => `<div class="stabs" role="tablist">${[["info", t("Info")], ["messages", t("Messages")], ["consumers", `${t("Consumers")} <span class="n">${n}</span>`]].map(([k, l]) => `<span class="stab${k === sel ? " sel" : ""}" role="tab">${l}</span>`).join("")}</div>`;
  function streamHead(name, sub, sel, o = {}) {
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${name}<span class="cp" title="${t("Copy stream name")}">${ic("copy")}</span>${bdg("neu", o.badge || "file · limits")}</h2><p class="pg-sub">${sub}</p></div>
      <div class="pg-actions"><span class="cx-ar">${t("Updated {time}", { time: NOW })}</span><button class="b">${ic("arrow-clockwise")}${t("Every 2 s")}${ic("chevron-down", "sm")}</button><button class="b">${ic("edit")}${t("Edit")}</button><button class="b">${ic("delete")}${t("Purge…")}</button><button class="b ib" aria-label="${t("More actions")}">${ic("more-horizontal")}</button></div></div>${stabs(sel, o.n)}`;
  }
  const ordersSub = () => t("{m} messages · {s} · sequences {f} to {l}", { m: nf(STREAM.messages), s: "1.9 GiB", f: nf(STREAM.first), l: nf(STREAM.last) });
  const sTabs = (sel = "ORDERS") => [{ title: "ORDERS", sel: sel === "ORDERS" }, { title: "billing" }, ...(sel === "ORDERS" ? [] : [{ title: sel, sel: true }])];

  // Messages (StreamMessages.tsx): the last ones, a row's menu with Delete message… (Open question 143).
  const MSGS = [[2326624, "10:52:13", "orders.paid", "412 B", '{"id":"o-58817","total":42.10}'], [2326623, "10:52:13", "orders.created", "398 B", '{"id":"o-58818","items":3}'], [2326622, "10:52:12", "orders.eu.paid", "431 B", '{"id":"o-58811","total":17.00}'], [2326621, "10:52:12", "orders.paid", "409 B", '{"id":"o-58816","total":8.99}'], [2326620, "10:52:11", "orders.created", "402 B", '{"id":"o-58817","items":1}'], [2326619, "10:52:11", "orders.refunded", "377 B", '{"id":"o-58702","amount":12.50}'], [2326618, "10:52:10", "orders.paid", "415 B", '{"id":"o-58815","total":64.00}'], [2326617, "10:52:10", "orders.created", "396 B", '{"id":"o-58816","items":2}']];
  function messagesPage(o = {}) {
    const sel = 2326619;
    const menu = o.menu ? `<div class="menu" role="menu" style="inset-inline-end: 56px; top: ${152 + 6 * 40}px; min-width: 260px"><div class="mi">${ic("copy")}${t("Copy as JSON")}</div><div class="mi">${ic("send")}${t("Publish a copy…")}</div><div class="ms"></div>${o.locked ? `<div class="mi dis" aria-disabled="true" title="${at(t(ROLE_LOCK.destroy))}">${ic("lock-closed")}${t("Delete message…")}<span class="d">${t("needs nats.destroy")}</span></div>` : `<div class="mi danger hi">${ic("delete")}${t("Delete message…")}</div>`}</div>` : "";
    const rows = MSGS.map(([s, tm, sub, sz, v]) => `<tr class="${s === sel ? "sel" : ""}"><td class="mono">${nf(s)}</td><td>${tm}</td><td class="mono">${sub}</td><td class="r">${sz}</td><td class="mono op-val">${v}</td><td class="r">${s === sel ? `<span class="acts"><button class="b" aria-label="${t("Message actions")}">${ic("more-horizontal")}</button></span>` : ""}</td></tr>`).join("");
    return `<div class="pg" style="position: relative">${streamHead("ORDERS", ordersSub(), "messages")}
      <div class="pg-bar"><span class="fchip"><span class="k">${t("From")}</span> ${t("Last {n}", { n: nf(1000) })} ${ic("chevron-down")}</span><div class="in" style="width: 260px">${ic("filter")}<span class="t">${t("Subject, e.g. orders.eu.>")}</span></div>${opSw(t("Follow"), false)}</div>
      <div class="op-tbl">${tsm([t("Sequence"), t("Time"), t("Subject"), "", t("Value"), ""], [rows], t("Messages"))}</div>${menu}</div>`;
  }
  // Delete one message: the destroy confirmation, no typed name (one message), as Open question 143 proposes.
  const deleteMsgDlg = () => `<div class="scrim"></div><div class="dlg wide" role="alertdialog" aria-label="${at(t("Delete message {s} from ORDERS on edge-nats?", { s: nf(2326619) }))}">
      <h2 class="dt">${t("Delete message {s} from ORDERS on edge-nats?", { s: nf(2326619) })}</h2>
      ${destroyBlock(`<b>ORDERS</b> · ${t("sequence {s}", { s: `<span class="mono">${nf(2326619)}</span>` })} · <span class="mono">orders.refunded</span>`)}
      <div class="stack"><b>${t("What happens")}</b><ul class="op-ul"><li>${t("The message is removed from all 3 replicas. Its sequence stays a gap: the next messages keep theirs.")}</li><li>${t("A consumer that has not delivered it skips it. If one awaits its ack, it leaves Awaiting ack (refunds-sync).")}</li><li>${t("This cannot be undone. The bytes are not overwritten (a secure erase is not offered).")}</li></ul></div>
      <div class="df">${auditNote(P.alice.n)}<button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("delete")}${t("Delete message")}`)}</div></div>`;

  // Publish to stream (Open question 142): a third mode that waits for the ack. o.result: ok | dup | refused; o.ttl: a subject of SESSIONS, which allows TTL.
  function publishPage(o = {}) {
    const subj = o.ttl ? "sessions.u-1042" : "orders.paid";
    const stream = o.ttl ? "SESSIONS" : "ORDERS";
    const hdr = (k, v, note = "") => `<div class="in val mono"><span class="t">${k}</span></div><div class="in val mono"><span class="t">${v}</span></div><button class="b ib sm" aria-label="${t("Remove")}">${ic("dismiss", "sm")}</button>${note}`;
    const headers = o.result === "refused" ? hdr("Nats-Msg-Id", "order-58819") + hdr("Nats-Expected-Last-Sequence", nf(2326600).replace(/[,.]/g, "")) : o.ttl ? hdr("Nats-Msg-Id", "s-77120") : hdr("Nats-Msg-Id", "order-58819");
    const ttl = o.ttl
      ? field(`${t("Delete after (TTL)")} <span class="op-new">${t("new")}</span>`, `<div class="op-ttl">${input("30m", "mono")}${tg([t("A time"), t("Never")], t("A time"))}</div>`, t("Sent as Nats-TTL: at least 1 s, or Never. Shown only because SESSIONS allows per-message TTL."))
      : `<p class="op-lockline">${ic("info", "sm")}${t("ORDERS does not allow per-message TTL, so there is no TTL field.")}</p>`;
    const form = `<div class="op-pub-form">
        ${field(t("Mode"), tg([t("Publish"), t("Request"), t("Publish to stream")], t("Publish to stream")), t("Waits for the stream's ack: where it was stored, or why not."))}
        ${field(t("Subject"), `<div class="in val mono focus"><span class="t">${subj}</span></div>`, `${ic("database", "sm")} ${t("Taken by {s} ({p})", { s: `<b>${stream}</b>`, p: o.ttl ? "sessions.*" : "orders.&gt;" })}`)}
        <div class="field"><label>${t("Headers")}</label><div class="op-meta">${headers}</div><button class="b sm subtle" style="align-self: flex-start">${ic("add", "sm")}${t("Add a header")}</button></div>
        ${ttl}
        <div class="field"><label>${t("Payload")} <span class="muted" style="font-weight: 400">JSON · ${t("template {n}", { n: "order.paid" })}</span></label><pre class="op-code">{
  "id": "o-58819",
  "customer": "c-2210",
  "total": 42.10,
  "currency": "EUR"
}</pre></div>
        <div class="op-send"><button class="b primary">${ic("send")}${t("Publish to stream")}</button><span class="muted">${kbd("Ctrl+Enter")}</span></div></div>`;
    const facts = (rows) => `<dl class="kv">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
    let res;
    if (o.result === "dup") res = `<div class="op-ack warn">${ic("warning")}<div><b>${t("Duplicate: nothing new was stored")}</b><span>${t("ORDERS already has Nats-Msg-Id {id} in its 2 min duplicate window. The server answered with the first copy's sequence.", { id: '<span class="mono">order-58819</span>' })}</span></div></div>${facts([[t("Stream"), "ORDERS"], [t("Sequence"), `<span class="mono">${nf(2326625)}</span> ${t("(the first copy)")}`], [t("Duplicate"), t("yes")], [t("Answered in"), "3 ms"]])}`;
    else if (o.result === "refused") res = `<div class="op-ack bad">${ic("error-circle")}<div><b>${t("Refused by ORDERS: nothing was stored")}</b><span>${t("Nats-Expected-Last-Sequence asked for {a}, but the stream's last sequence is {b}. Someone published in between.", { a: nf(2326600), b: nf(2326625) })}</span><span class="mono muted">wrong last sequence: 2326625 (10071)</span></div></div>
        <p class="op-lockline">${ic("info", "sm")}${t("The other refusals read the same way: Nats-Expected-Stream does not match (10060), TTL off or not valid (10166, 10165), and no stream takes the subject.")}</p>`;
    else res = `<div class="op-ack ok">${ic("checkmark-circle")}<div><b>${t("Stored in {s} at sequence {n}", { s: o.ttl ? "SESSIONS" : "ORDERS", n: nf(o.ttl ? 88412 : 2326625) })}</b><span>${o.ttl ? t("It is deleted at 11:22:14, 30 min from now.") : t("Every consumer of ORDERS whose filter takes orders.paid will get it.")}</span></div></div>${facts([[t("Stream"), o.ttl ? "SESSIONS" : "ORDERS"], [t("Sequence"), `<span class="mono">${nf(o.ttl ? 88412 : 2326625)}</span>`], [t("Duplicate"), t("no")], [t("Answered in"), "4 ms"]])}`;
    const hist = `<div class="hsec" style="margin-top: var(--by-space-stack-md)">${t("History ({n})", { n: 3 })}</div><div class="rlist">${[["10:52:14", o.ttl ? "sessions.u-1042" : "orders.paid", o.result === "refused" ? t("refused") : o.result === "dup" ? t("duplicate") : `seq ${nf(o.ttl ? 88412 : 2326625)}`], ["10:49:02", "orders.paid", `seq ${nf(2326488)}`], ["10:41:37", "orders.created", t("published (core)")]].map(([tm, s, r]) => `<div><span class="muted mono">${tm}</span><span class="mono">${s}</span><span class="flex"></span><span class="muted">${r}</span></div>`).join("")}</div>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Publish")}</h2><p class="pg-sub">${t("edge-nats · to a stream, with its ack")}</p></div></div><div class="op-pub">${form}<aside class="op-pub-res"><h3>${t("Ack")}</h3>${res}${hist}</aside></div></div>`;
  }

  // Info with the hidden settings (Open question 148) and the cluster part (Open question 145). o.r1: AUDIT, one replica.
  function streamInfoPage(o = {}) {
    const dl = (rows) => `<dl class="cx-dl op-dl">${rows.map(([k, v, h]) => `<dt>${k}${h ? inf(h) : ""}</dt><dd>${v}</dd>`).join("")}</dl>`;
    const left = `<section class="op-col"><h3>${t("Storage and limits")}</h3>${dl([[t("Storage"), "file"], [t("Retention"), "limits"], [t("Max age"), "30 d"], [t("Max bytes"), "4 GiB"], [t("Discard"), "old"], [t("Duplicate window"), "2 min"]])}
        <h3>${t("Settings")} <span class="op-new">${t("new")}</span></h3>${o.r1 ? dl([[t("Metadata"), `<span class="mono">team=security</span>`], [t("Message TTL"), t("off")]]) : dl([[t("Metadata"), `<span class="mono">team=orders · tier=gold</span>`], [t("Subject transform"), `<span class="mono">orders.v1.&gt; → orders.&gt;</span>`, t("Messages are stored under the destination subject.")], [t("Republish"), `<span class="mono">orders.&gt; → mirror.orders.&gt;</span> · ${t("headers only")}`, t("Each stored message is also published on the destination, for readers outside JetStream.")], [t("Placement"), `${t("cluster {c}", { c: "edge" })} · <span class="mono">ssd</span>`], [t("Consumer limits"), t("inactive {i} · max ack pending {m}", { i: "1 h", m: nf(1000) }), t("Defaults and upper bounds for every consumer of this stream.")], [t("Message TTL"), t("off")]])}${o.r1 ? `<p class="op-lockline">${ic("info", "sm")}${t("Settings that are not set are not listed.")}</p>` : ""}</section>`;
    const peers = o.r1 ? [["nats-1", "leader", "—"]] : PEERS;
    const peerRows = peers.map(([n, st, lag]) => `<div class="op-peer"><span class="mono">${n}</span>${st === "leader" ? bdg("info sm", t("leader")) : `<span class="muted">${t("current")}</span>`}<span class="flex"></span><span class="muted">${lag === "—" ? "" : t("{n} behind", { n: lag })}</span>${o.r1 ? `<button class="b ib sm dis" aria-disabled="true" title="${at(t("Removing its only peer loses every message: the lab's R1 stream came back empty on another server."))}">${ic("more-horizontal", "sm")}</button>` : `<button class="b ib sm" aria-label="${t("Peer actions")}">${ic("more-horizontal", "sm")}</button>`}</div>`).join("");
    const stepBtn = o.r1 ? `<button class="b sm dis" aria-disabled="true" title="${at(t("One replica: there is no other server to lead it."))}">${ic("arrow-right", "sm")}${t("Step down leader…")}</button>` : `<button class="b sm">${ic("arrow-right", "sm")}${t("Step down leader…")}</button>`;
    const r1tip = o.r1 ? `<div class="tipbox" role="tooltip" style="inset-inline-end: 24px; top: 150px"><b>${t("Remove peer is off for one replica")}</b><span>${t("Removing its only peer loses every message: in the lab an R1 stream came back empty on another server (5 messages to 0). Raise the replicas first.")}</span></div>` : "";
    const menu = o.menu ? `<div class="menu" role="menu" style="inset-inline-end: 24px; top: 168px; min-width: 230px"><div class="mi">${ic("copy")}${t("Copy peer name")}</div><div class="ms"></div>${o.locked ? `<div class="mi dis" title="${at(t(ROLE_LOCK.destroy))}">${ic("lock-closed")}${t("Remove from the stream…")}<span class="d">${t("needs nats.destroy")}</span></div>` : `<div class="mi danger hi">${ic("delete")}${t("Remove from the stream…")}</div>`}</div>` : "";
    const aside = `<aside class="op-cluster" style="position: relative"><h3>${t("Cluster")}</h3><p class="muted">${o.r1 ? t("{n} replica on cluster {c}", { n: 1, c: "edge" }) : t("{n} replicas on cluster {c}", { n: 3, c: "edge" })}</p><div class="op-peers">${peerRows}</div>${stepBtn}
        <h3 style="margin-top: var(--by-space-stack-md)">${t("Subjects")}</h3><p class="mono">${o.r1 ? "audit.&gt;" : "orders.&gt;"}</p>${menu}${r1tip}</aside>`;
    return `<div class="pg">${streamHead(o.r1 ? "AUDIT" : "ORDERS", o.r1 ? t("{m} messages · {s}", { m: nf(48210), s: "62 MiB" }) : ordersSub(), "info", o.r1 ? { badge: "file · limits", n: 1 } : {})}<div class="op-info">${left}${aside}</div></div>`;
  }
  // Leader stepdown: Write, a confirmation (Open question 145).
  const stepdownDlg = () => `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${at(t("Move the leader of ORDERS away from nats-2?"))}">
      <h2 class="dt">${t("Move the leader of ORDERS away from nats-2?")}</h2>
      <p class="dd">${t("The replicas elect a new leader among nats-1 and nats-3. Publishes and acks wait a moment during the election; clients retry on their own.")}</p>
      ${field(t("Prefer"), sel(t("Any current replica")), t("Or name one: nats-1, nats-3."))}
      <p class="op-lockline">${ic("info", "sm")}${t("Consumers have a leader of their own: Step down leader is also in a consumer tab's More menu.")}</p>
      <div class="df">${auditNote()}<button class="b">${t("Cancel")}</button><button class="b primary">${ic("arrow-right")}${t("Step down")}</button></div></div>`;
  // Peer remove: Destructive, typed stream name; a warning when no server can take the peer's place (lab: 10075 and the peer still removed).
  const peerRemoveDlg = () => `<div class="scrim"></div><div class="dlg wide" role="alertdialog" aria-label="${at(t("Remove nats-3 from ORDERS on edge-nats?"))}">
      <h2 class="dt">${t("Remove nats-3 from ORDERS on edge-nats?")}</h2>
      ${destroyBlock(`<b>ORDERS</b> · ${t("peer {p}", { p: '<span class="mono">nats-3</span>' })}`)}
      ${al("warn", "warning", t("No server can take its place"), t("Cluster edge has 3 servers and ORDERS keeps 3 replicas. ORDERS will run on 2 of 3 until a server is added. In the lab the server answered \"peer remap failed\" and still removed the peer: the tab reads the stream again whatever the answer."))}
      <div class="stack"><b>${t("What happens")}</b><span>${t("nats-3 drops its copy of ORDERS. The messages stay on nats-2 and nats-1. This cannot be undone; adding the peer back copies the stream again.")}</span></div>
      ${field(t("Type {s} to confirm", { s: '<span class="mono">ORDERS</span>' }), `<div class="in val mono focus"><span class="t">ORDERS<span class="caret"></span></span></div>`, t("Exactly as shown, capitals included."))}
      <div class="df">${auditNote(P.alice.n)}<button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("delete")}${t("Remove nats-3")}`)}</div></div>`;

  // The stream form (StreamSheet.tsx) scrolled to message TTL and the new Advanced section (Open questions 144, 148).
  function streamSheet(o = {}) {
    const ttl = `<div class="fsec"><h3 class="fsec-t">${t("Message TTL")} <span class="op-new">${t("new")}</span></h3>
        <div class="field"><label>${opSw(t("Allow a TTL on each message (Nats-TTL)"), true)}</label>${al("warn", "warning", t("Once on, it cannot be turned off"), t("NATS refuses to turn message TTL off again (checked in the lab)."))}</div>
        <div class="fgrid">${o.badMarker ? errField(t("Subject delete marker TTL"), "500ms", t("At least 1 s.")) : field(t("Subject delete marker TTL"), input("10m", "mono"), t("When a TTL removes a subject's last message, a delete marker stays this long, so watchers see the delete. Empty: no marker."))}${field(t("Max age"), input("30d", "mono"), t("The stream's own limit, for every message."))}</div></div>`;
    const adv = `<div class="fsec"><h3 class="fsec-t">${ic("chevron-down", "sm")}${t("Advanced")} <span class="op-new">${t("new")}</span><span class="d">${t("Shown in Info when set")}</span></h3>
        <div class="field"><label>${t("Metadata")}</label><div class="op-meta">${[["team", "orders", false], ["tier", "gold", false], ["_nats.ver", "2.12.15", true]].map(([k, v, lock]) => `<div class="in val mono${lock ? " op-ro" : ""}"><span class="t">${k}</span>${lock ? ic("lock-closed", "sm") : ""}</div><div class="in val mono${lock ? " op-ro" : ""}"><span class="t">${v}</span></div>${lock ? `<span class="op-why">${t("set by the server")}</span>` : `<button class="b ib sm" aria-label="${t("Remove")}">${ic("dismiss", "sm")}</button>`}`).join("")}</div></div>
        <div class="fgrid">
          ${field(t("Subject transform"), `<div class="op-pair">${input("orders.v1.>", "mono")}<span>→</span>${input("orders.>", "mono")}</div>`, t("Messages are stored under the destination subject."))}
          ${field(t("Republish"), `<div class="op-pair">${input("orders.>", "mono")}<span>→</span>${input("mirror.orders.>", "mono")}</div>`, opChk(t("Headers only"), true))}
          ${field(t("Placement"), `<div class="op-pair">${sel("edge")}${`<div class="tagset in val" style="flex: 1"><span class="tag mono">ssd${ic("dismiss")}</span></div>`}</div>`, t("Cluster and server tags."))}
          ${roField(t("First sequence"), nf(1), t("Only when creating: NATS accepts a change and ignores it (checked in the lab)."), true, t("Only when creating the stream."))}
          ${field(t("Consumer inactive threshold"), input("1h", "mono"), t("Default for consumers that set none."))}
          ${field(t("Consumer max ack pending"), input(nf(1000), "mono"), t("A consumer above it is refused."))}
        </div></div>`;
    return `<div class="scrim"></div><aside class="drw op-drw" role="dialog" aria-label="${at(t("Edit stream {s}", { s: "ORDERS" }))}">
      <div class="sheet-h"><div style="flex: 1"><h2>${t("Edit stream {s}", { s: "ORDERS" })}</h2><p>${t("on {p} · scrolled past Storage and limits", { p: "edge-nats" })}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${ttl}${adv}</div>
      <div class="sheet-f"><span class="muted">${t("{n} changes", { n: 2 })}</span><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary${o.badMarker ? " dis" : ""}">${t("Save changes")}</button></div></aside>`;
  }
