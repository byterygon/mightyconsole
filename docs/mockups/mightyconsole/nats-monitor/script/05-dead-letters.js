
  // ---------- Consumer tab: Dead letters (§3.7) ----------
  function consumerPage(o = {}) {
    const rows = o.none ? [] : DEAD;
    const selN = o.none ? 0 : rows.filter((r) => r[6]).length;
    const ro = o.user === "dan";
    const roTip = ro ? ` title="${at(t("Needs nats.write on edge-nats. Your role there, viewer, only reads."))}"` : "";
    const reason = (r) => (r === "max" ? t("max deliveries") : t("terminated"));
    const where = (r) => (r[5] === "gone" ? `<span class="evk neu">${ic("dismiss-circle")}${t("no longer in the stream")}</span>` : r[5] === "delivered" ? `<span class="evk info">${ic("checkmark-circle")}${t("delivered again as {n}", { n: nf(r[7]) })}</span>` : `<span class="evk">${ic("database")}${t("still in the stream")}</span>`);
    const tr = rows.map((r) => `<tr class="${r[6] ? "sel" : ""}${r[5] === "gone" ? " gone" : ""}"><td>${check("", !!r[6], r[5] === "gone")}</td><td class="r mono">${nf(r[0])}</td><td class="mono">${r[1]}</td><td class="mono">${r[2]}</td><td class="r">${nf(r[3])}</td><td>${reason(r[4])}</td><td>${where(r)}</td></tr>`).join("");
    const source = o.none
      ? `<div style="padding: var(--by-space-stack-md) var(--by-space-inset-lg) 0">${al("info", "info", t("Only advisories seen in the last hour"), t("Without a dead-letter stream, the list holds only what the Monitor saw while it was open, for one hour. A dead-letter stream keeps them whether Mightyconsole is open or not."), `<button class="b sm${ro ? " dis" : ""}"${roTip}>${ic("add", "sm")}${t("Create a dead-letter stream…")}</button>`)}</div>`
      : "";
    const bar = `<div class="pg-bar">${o.none ? "" : `<span class="srcl">${ic("database", "sm")}${t("From {s} (dead-letter stream) and the advisories the Monitor saw in the last hour", { s: "<b>DEAD_LETTERS</b>" })}</span>`}<span class="flex"></span>${selN ? `<span class="muted">${t("{n} selected", { n: selN })}</span>` : ""}<button class="b${selN ? "" : " dis"}" title="${at(t("Dismissing hides a row in this browser; the dead-letter stream is not changed."))}">${ic("eye-off")}${t("Dismiss")}</button><span style="position: relative; display: inline-flex"><button class="b primary${selN && !ro ? "" : " dis"}"${roTip}>${ic("send")}${t("Deliver again…")}</button>${o.roTip && ro ? `<div class="tipbox" style="right: 0; top: calc(100% + 4px); width: 300px"><b>${t("Deliver again…")}</b><span>${t("Needs nats.write on edge-nats. Your role there, viewer, only reads.")}</span></div>` : ""}</span></div>`;
    const table = o.none
      ? `<div class="empty-state">${ic("checkmark-circle", "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${t("No dead letters in the last hour")}</h2><p class="pg-sub">${t("fraud-check gave up on no message that is known here.")}</p></div>`
      : `<div class="vsplit"><div class="tbl-wrap"><table class="mg" aria-label="${t("Dead letters")}"><thead><tr><th style="width: 40px">${check("", false)}</th><th class="r">${t("Sequence")}</th><th>${t("Subject")}</th><th class="sorted">${t("Advisory at")}</th><th class="r">${t("Deliveries")}</th><th>${t("Reason")}</th><th>${t("In the stream")}</th></tr></thead><tbody>${tr}</tbody></table></div>${detail()}</div>`;
    return `<div class="pg">
      <div class="pg-head" style="flex-wrap: wrap; justify-content: flex-end; row-gap: var(--by-space-stack-sm)"><div class="pg-titles" style="min-width: var(--by-size-panel-xs)"><h2 class="pg-title">fraud-check ${bdg("neu", "pull · durable")}</h2><p class="pg-sub">${t("Consumer of {s} · filter {f} · ack explicit · ack wait 30 s · max deliver 5", { s: "<b>ORDERS</b>", f: '<span class="mono">orders.&gt;</span>' })}</p></div>
        <div class="pg-actions"><span class="muted">${t("Updated {t}", { t: "10:44:06" })}</span><button class="b subtle">${ic("clock")}${t("Every {s}", { s: t("2 s") })}${ic("chevron-down", "sm")}</button><button class="b ib" aria-label="${t("Pause")}">${ic("pause")}</button><button class="b">${ic("pause")}${t("Pause…")}</button><button class="b">${ic("edit")}${t("Edit…")}</button><button class="b">${ic("arrow-reset")}${t("Reset position…")}</button><button class="b">${ic("delete")}${t("Delete…")}</button></div></div>
      <div class="stabs" role="tablist"><span class="stab" role="tab">${t("Info")}</span><span class="stab sel" role="tab">${t("Dead letters")} <span class="n">${o.none ? 0 : nf(DEAD.length)}</span></span></div>
      ${source}${bar}<div class="pg-region">${table}</div></div>`;
  }
  const detail = () => `<div class="detail">
      <div class="sub-bar" style="border-bottom: 0"><span class="sec-t">seq ${nf(2286412)} · orders.paid</span><span class="muted">${t("stored {t} · json", { t: "2 Dec 2026, 10:43:31" })}</span><span class="flex"></span><button class="b subtle sm">${ic("copy", "sm")}${t("Copy value")}</button></div>
      <div class="stabs" style="padding-top: 0"><span class="stab sel">${t("Value")}</span><span class="stab">${t("Headers")} <span class="n">2</span></span><span class="stab">${t("Raw")}</span><span class="stab">${t("Schema")}</span><span class="stab">${t("Metadata")}</span></div>
      <div style="display: flex; gap: var(--by-space-inset-lg); padding: var(--by-space-inset-sm) var(--by-space-inset-lg); min-height: 0">
<pre class="code" style="flex: 1">{
  <span class="k">"orderId"</span>: <span class="s">"48230"</span>,
  <span class="k">"paymentId"</span>: <span class="s">"pay_9fA2"</span>,
  <span class="k">"amount"</span>: <span class="n">42.50</span>,
  <span class="k">"country"</span>: <span class="s">"XQ"</span>
}</pre>
        <dl class="kv" style="align-self: flex-start; min-width: 300px"><dt>${t("Headers")}</dt><dd class="mono">Nats-Msg-Id, traceparent</dd><dt>${t("Deliveries")}</dt><dd>5 · ${t("max deliveries")} 2 Dec 2026, 10:44:02</dd></dl>
      </div></div>`;

  // Create a dead-letter stream (§3.7 b): through nats.streams.create.
  const createDlg = () => `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${t("Create a dead-letter stream")}">
      <h2 class="dt">${t("Create a dead-letter stream")}</h2><p class="dd">${t("Keeps the advisories of messages that consumers gave up on, so the list lasts when nobody has the Monitor open.")}</p>
      ${field(t("Name"), `<div class="in val focus mono"><span class="t">ORDERS_DLQ<span class="caret"></span></span></div>`)}
      <div class="field"><label>${t("Subjects")}</label><span class="hint">${t("Each advisory names only a stream and a consumer. Prefilled for this stream; narrow it to one consumer or add others.")}</span><div class="stack" style="display: flex; flex-direction: column; gap: var(--by-space-stack-xs)">
        <div style="display: flex; gap: var(--by-space-inline-xs); align-items: center">${input("$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.ORDERS.&gt;", "mono")}<button class="b subtle ib" aria-label="${at(t("Remove subject {n}", { n: 1 }))}">${ic("dismiss")}</button></div>
        <div style="display: flex; gap: var(--by-space-inline-xs); align-items: center">${input("$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED.ORDERS.&gt;", "mono")}<button class="b subtle ib" aria-label="${at(t("Remove subject {n}", { n: 2 }))}">${ic("dismiss")}</button></div>
        <div style="display: flex; gap: var(--by-space-inline-sm)"><button class="b sm">${t("Only {c}", { c: "fraud-check" })}</button><button class="b subtle sm">${ic("add")}${t("Add a subject")}</button></div></div></div>
      <div class="fgrid">
        ${field(t("Storage"), `<span class="segb" style="height: var(--by-size-control-md)"><span class="sel">${t("File")}</span><span>${t("Memory")}</span></span>`)}
        ${field(t("Retention"), `<span class="segb" style="height: var(--by-size-control-md)"><span class="sel">${t("Limits")}</span></span>`)}
        ${field(t("Max age"), input("7d", "mono"))}
        ${field(t("Max size"), input("256 MiB", "mono"))}
        ${field(t("Replicas"), input("3", "mono"), t("3: as ORDERS, the largest stream it serves"))}
      </div>
      <p class="note">${ic("info")}${t("A consumer's dead letters are read from every stream that takes its advisories, whatever its name.")}</p>
      <div class="df"><button class="b">${t("Cancel")}</button><button class="b primary">${t("Create stream")}</button></div></div>`;

  // Deliver again (§3.8). del: delete originals ticked; nodestroy: the person lacks nats.destroy.
  function againDlg({ del = true, nodestroy = false } = {}) {
    const delCheck = nodestroy
      ? `${check(t("Delete the originals after delivery"), false, true)}<span class="hint2">${ic("lock-closed", "sm")} ${t("Needs nats.destroy on edge-nats. Your role there, operator, reads and writes but does not delete.")}</span>`
      : `${check(t("Delete the originals after delivery"), del)}<span class="hint2">${t("Each original is deleted after its copy's ack. Asks you to confirm.")}</span>`;
    return `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${t("Deliver {n} messages again", { n: 2 })}">
      <h2 class="dt">${t("Deliver {n} messages again", { n: 2 })}</h2><p class="dd">${t("Mightyconsole publishes a copy of each message: NATS cannot deliver a given sequence again.")}</p>
      <dl class="dl"><dt>Stream</dt><dd><b>ORDERS</b> · edge-nats</dd><dt>${t("Sequence")}</dt><dd class="mono">${nf(2286412)}, ${nf(2286355)}</dd></dl>
      <div class="field"><label>${t("Subject")}</label><div class="stack">
        <span class="radio on" role="radio" aria-checked="true"><span class="rd"></span>${t("Original subject")} <span class="mono muted">orders.paid</span></span>
        <span class="radio" role="radio" aria-checked="false"><span class="rd"></span>${t("Another subject")}</span>
        <div class="in mono" style="margin-inline-start: 24px; width: 360px"><span class="t">${t("e.g. a retry subject only the failing consumer reads")}</span></div></div></div>
      ${al("warn", "warning", t("billing and analytics also match orders.paid: they will receive these messages too."), "")}
      <div class="field"><label>${t("Headers")}</label><div class="stack">${check(t("Keep Nats-Msg-Id"), false)}<span class="hint2">${t("Off: inside the 2 min duplicate window the copy would be ignored.")}</span>
        <span class="hint2" style="padding-inline-start: 0">${t("Added to each copy: Mightyconsole-Redelivered-From, Mightyconsole-Redelivered-At. Every other Nats-* header is dropped.")}</span></div></div>
      <p class="note">${ic("arrow-down")}${t("Copies are published in sequence order and get new sequences at the end of ORDERS.")}</p>
      <div class="stack">${delCheck}</div>
      <div class="df"><span class="note l">${ic("history")}${t("Recorded in the audit log: stream, sequences, subject; never the payloads.")}</span><button class="b">${t("Cancel")}</button><button class="b primary">${ic("send")}${t(del && !nodestroy ? "Deliver and delete…" : "Deliver 2 messages")}</button></div></div>`;
  }
  // Delete originals: the destroy confirmation of the security mockup (DOC-25), one for the batch (DOC-28 OQ 2's default).
  const confirmDlg = () => `<div class="scrim"></div><div class="dlg wide" role="alertdialog" aria-label="${t("Delete 2 original messages from ORDERS on edge-nats?")}">
      <h2 class="dt">${t("Delete 2 original messages from ORDERS on edge-nats?")}</h2>
      <dl class="dl"><dt>${t("Tool")}</dt><dd>${mk("nats", "sm")} NATS</dd><dt>${t("Profile")}</dt><dd><b>edge-nats</b> ${bdg("neu sm", "shared")}</dd><dt>Server</dt><dd class="mono">nats://nats-2.edge.example:4222</dd><dt>${t("Account")}</dt><dd><span class="mono">ORDERS_ACCT</span> · user <span class="mono">console-svc</span></dd><dt>${t("Deletes")}</dt><dd><b>ORDERS</b> · seq <span class="mono">${nf(2286412)}, ${nf(2286355)}</span></dd></dl>
      <div class="stack"><b>${t("What happens")}</b><span>${t("After each copy is acked, the original is deleted from ORDERS on all 3 replicas: sequences 2,286,412 and 2,286,355. A copy that fails keeps its original. This cannot be undone.")}</span></div>
      ${field(t("Type {s} to confirm", { s: '<span class="mono">ORDERS</span>' }), `<div class="in val mono focus"><span class="t">ORDERS<span class="caret"></span></span></div>`, t("Exactly as shown, capitals included. The server checks it too."))}
      <div class="df"><span class="note l">${ic("history")}${t("Recorded as {u} · expires at 10:46:30", { u: "Alice Martin" })}</span><button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("delete")}${t("Deliver and delete 2")}`)}</div></div>`;
  const resultDlg = () => `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${t("Delivered 2 of 4 messages again")}">
      <h2 class="dt">${t("Delivered 2 of 4 messages again")}</h2>
      <div class="rlist">
        <div class="ok">${ic("checkmark-circle", "", true)}<span class="mono">${nf(2286412)}</span><span>${t("delivered as {n}", { n: `<span class="mono">${nf(2286903)}</span>` })}</span></div>
        <div class="ok">${ic("checkmark-circle", "", true)}<span class="mono">${nf(2286355)}</span><span>${t("delivered as {n}", { n: `<span class="mono">${nf(2286904)}</span>` })}</span></div>
        <div>${ic("dismiss-circle", "warn")}<span class="mono">${nf(2281774)}</span><span class="muted">${t("skipped: no longer in the stream")}</span></div>
        <div>${ic("error-circle", "bad", true)}<span class="mono">${nf(2285112)}</span><span><b>${t("failed")}</b>: ${t("no JetStream ack within 5 s; the original is kept")}</span></div>
      </div>
      <p class="note">${ic("info")}${t("Copies went to orders.paid on ORDERS. The Dead letters view marks the delivered rows.")}</p>
      <div class="df"><button class="b l">${ic("arrow-reset")}${t("Try the failed one again")}</button><button class="b primary">${t("Close")}</button></div></div>`;

  // ---------- Health rules sheet (§3.5) ----------
  function rulesSheet({ ro = false } = {}) {
    const inp = (v, chg) => `<span class="in val${chg && !ro ? " chg" : ""}${ro ? " ro" : ""}"><span class="t">${du(v).replace(/^1,000$/, nf(1000))}</span></span>`;
    const tog = (on) => swt("", on, ro);
    const reset = (show) => (show && !ro ? `<button class="b ib subtle" title="${t("Reset to the default")}" aria-label="${t("Reset to the default")}">${ic("arrow-reset")}</button>` : "");
    const row = (rule, on, warn, crit, chg = false) => `<tr class="${on ? "" : "offr"}"><td>${tog(on)}</td><td class="rl">${t(rule)}${chg && !ro ? ` ${bdg("info sm", t("changed"))}` : ""}</td><td><span class="cell">${warn}</span></td><td><span class="cell">${crit}</span></td><td class="r">${reset(chg)}</td></tr>`;
    const dash = '<span class="dash">—</span>';
    const head = `<thead><tr><th style="width: 56px">${t("On")}</th><th style="width: 32%">${t("Rule")}</th><th>${t("Warning at")}</th><th style="width: 27%">${t("Critical at")}</th><th style="width: 40px"></th></tr></thead>`;
    const streamRules = [
      row("Near a limit", true, `${inp("85 %", true)}`, `${inp("95 %")} · ${inp("90 %")} ${t("with discard new")}`, true),
      row("No new message for a while", true, `${t("quiet after")} ${inp("15 min", true)}`, dash, true),
      row("Replicas behind", true, t("a replica behind or not current"), t("a replica offline, or no leader")),
      row("Mirror or source behind", true, `${t("lag over")} ${inp("1,000")} ${t("or active over")} ${inp("1 min")}`, dash),
    ].join("");
    const consRules = [
      row("Backlog grows", true, `${t("pending rose over")} ${inp("6")} ${t("samples")}`, `${t("time to drain over")} ${inp("30 min")}`),
      row("Ack pending saturated", true, `${inp("80 %")} ${t("of max ack pending")}`, t("= max ack pending")),
      row("Redeliveries", true, `${t("any in the last")} ${inp("5 min")}`, `${t("rate rising over")} ${inp("6")} ${t("samples")}`),
      row("Dead letters", true, t("any in the last hour"), dash),
      row("Idle with work", false, `${t("pending above 0 and last active over")} ${inp("5 min")}`, dash, true),
      `<tr><td>${tog(false)}</td><td class="rl">${t("Paused")}</td><td><span class="cell">${t("shown, no warning")} · ${t("Warn when paused")}</span></td><td>${dash}</td><td></td></tr>`,
    ].join("");
    const note = ro ? al("info", "lock-closed", t("Read only: changing thresholds needs the right to edit the profile {p}.", { p: "edge-nats" }), t("Who may change thresholds is DOC-28 OQ 3. Drawn: whoever may edit the profile.")) : "";
    const orphans = ro ? "" : `<div class="hsec">${t("Kept for streams that no longer exist")}</div><div class="rlist"><div><span class="mono">LEGACY_ORDERS</span><span class="muted">${t("{n} changed rules", { n: 2 })}</span><span class="flex"></span><button class="b sm">${ic("delete", "sm")}${t("Delete")}</button></div></div>`;
    const foot = ro ? `<span class="flex"></span><button class="b primary">${t("Close")}</button>` : `<button class="b subtle">${ic("arrow-reset")}${t("Reset {s} to the defaults", { s: "ORDERS" })}</button><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary">${t("Save")}</button>`;
    return `<div class="scrim"></div><aside class="drw" role="dialog" style="width: 820px" aria-label="${t("Health rules · {s}", { s: "ORDERS" })}">
      <div class="sheet-h"><div style="flex: 1"><h2>${t("Health rules · {s}", { s: "ORDERS" })}</h2><p>${t("Kept on the profile {p}, shared by everyone who uses it. An empty field uses the profile default.", { p: "edge-nats" })}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${note}
        <div class="hsec">${t("Rules for the stream")}</div><table class="hr">${head}<tbody>${streamRules}</tbody></table>
        <div class="hsec">${t("Rules for its consumers")} <span class="muted">billing, fraud-check, shipping, analytics</span></div><table class="hr">${head}<tbody>${consRules}</tbody></table>
        ${orphans}
        ${ro ? "" : `<p class="cap note">${ic("info", "sm")}${t("Saving changes the profile {p}, as editing it does.", { p: "edge-nats" })}</p>`}
      </div>
      <div class="sheet-f">${foot}</div></aside>`;
  }

  // ---------- States (loading, empty, error, no permission) ----------
  function statePage(kind) {
    const o = { skeleton: kind === "loading" };
    const head = kind === "noperm" ? "" : monHead({ stopped: kind === "error", loading: o.skeleton }) + kpis(o) + viewTabs("streams", false, o.skeleton);
    let body;
    if (kind === "loading") {
      const sk = (w) => `<span class="skel" style="width: ${w}px"></span>`;
      body = `<div class="tbl-wrap"><table class="mg"><thead><tr><th>${t("Status")}</th><th>${t("Stream")}</th><th class="r">${t("Messages")}</th><th class="r">${t("Bytes")}</th><th class="r">${t("Inflow")}</th><th>${t("Highest limit")}</th><th>${t("Last message")}</th><th class="r">${t("Replicas")}</th></tr></thead><tbody>${[90, 70, 110, 80, 60, 100].map((w) => `<tr><td>${sk(56)}</td><td>${sk(w)}</td><td class="r">${sk(64)}</td><td class="r">${sk(48)}</td><td class="r">${sk(110)}</td><td>${sk(90)}</td><td>${sk(40)}</td><td class="r">${sk(16)}</td></tr>`).join("")}</tbody></table></div>
        <div class="pg-foot"><span>${t("Asking edge-nats for its streams and consumers. Rates and sparklines start after the second tick.")}</span></div>`;
    } else if (kind === "empty") {
      body = `<div class="empty-state">${ic("database", "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${t("No streams on edge-nats yet")}</h2><p class="pg-sub">${t("Streams and their consumers appear here as soon as one exists.")}</p><button class="b primary">${ic("add")}${t("New stream…")}</button></div>`;
    } else if (kind === "error") {
      body = `<div class="empty-state">${ic("plug-disconnected", "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${t("The Monitor stopped")}</h2><p class="pg-sub" style="white-space: normal; max-width: 520px; text-align: center">${t("edge-nats is disconnected: the connection to nats-2.edge.example:4222 was closed by the server.")} ${t("History restarts from nothing when the Monitor starts again.")}</p><div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">${ic("arrow-clockwise")}${t("Retry")}</button><button class="b">${ic("copy")}${t("Copy details")}</button></div></div>`;
    } else {
      body = `<div class="empty-state">${ic("lock-closed", "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${t("You may not read edge-nats")}</h2><p class="pg-sub">${t("The Monitor needs nats.read on this connection. Nobody gave you a role on it.")}</p><button class="b">${ic("copy")}${t("Copy access request")}</button></div>`;
    }
    if (kind === "empty") return `<div class="pg">${monHead({})}${viewTabs("streams")}<div class="pg-region">${body}</div></div>`;
    return `<div class="pg">${head}<div class="pg-region"${kind === "noperm" ? ' style="border-top: 0"' : ""}>${body}</div></div>`;
  }
