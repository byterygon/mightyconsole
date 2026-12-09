  // ---------- The stream tab's Consumers view (StreamTab.tsx ConsumersView), redrawn with the same words and colours ----------
  const SHORT = { billing: "Delivery has stopped", shipping: "Falling behind", "fraud-check": "Readers fail some messages", returns: "No reader takes messages", "invoice-mailer": "No client listens", analytics: "Paused until 18:00", "search-index": "Keeping up", "eu-orders": "Keeping up", reports: "Keeping up", "audit-tap": "Keeping up" };

  function listPage(o = {}) {
    const th = (label, term, h, cls = "") => `<th class="${cls}"><span class="h">${t(label)}${h ? inf(t(h)) : ""}</span>${term ? `<span class="cx-t">${term}</span>` : ""}</th>`;
    const mini = (c) => {
      const { total, why } = shareOf(c, {});
      if (total === null) return `<span class="muted" title="${at(why.replace(/<[^>]+>/g, ""))}">—</span>`;
      const left = c.pending + c.ackPending;
      const seg = (cls, n, min) => (n > 0 ? `<span class="${cls}" style="flex: ${n / total} 0 ${min}px"></span>` : "");
      return `<span class="mini" role="img" aria-label="${at(t("{a} acknowledged, {w} awaiting ack, {n} not delivered yet, of {t}", { a: nf(total - left), w: nf(c.ackPending), n: nf(c.pending), t: nf(total) }))}">${seg("k-acked", total - left, 0)}${seg("k-wait", c.ackPending, 3)}${seg("k-todo", c.pending, 3)}</span>`;
    };
    const rows = CONSUMERS.map((c) => {
      const lvl = c.mon.level;
      const sev = c.paused ? "neu" : lvl;
      const st = `<span class="st ${sev === "neu" ? "" : sev}">${ic(SEV_IC[sev], "", sev !== "ok")}${t(SHORT[c.name])}</span>`;
      const full = c.maxAckPending > 0 && c.ackPending >= c.maxAckPending;
      const readers = c.kind === "push" ? (c.pushBound ? t("push · a client listens") : `<span class="st warn">${t("push · no client")}</span>`) : t("{n} open", { n: nf(c.waiting) });
      const tip = o.tip === c.name ? `<div class="tipbox" style="left: 150px; top: 30px; width: 340px; max-width: 340px"><b>${t(SHORT[c.name])}</b>${c.mon.findings.map((f) => `<span>${ic(SEV_IC[f[0]], "sm", true)} <b>${t(f[1])}</b>: ${t(f[2])}</span>`).join("")}<span class="muted">${t("Monitor rules of edge-nats · checked {time}", { time: "10:52:10" })}</span></div>` : "";
      return `<tr class="${o.tip === c.name ? "hov" : ""}">
        <td><span class="lnk">${c.name}</span></td>
        <td class="${sev === "crit" ? "crit" : ""}" style="position: relative">${st}${tip}</td>
        <td>${c.filter.length ? `<span class="mono">${c.filter.join(", ")}</span>` : `<span class="muted">${t("all")}</span>`}</td>
        <td>${mini(c)}</td>
        <td class="r${c.mon.rose ? " warn" : ""}">${nf(c.pending)}${c.mon.rose ? ` ${ic("chevron-up", "sm")}` : ""}</td>
        <td class="r${full ? " crit" : ""}">${c.ack === "none" ? '<span class="muted">—</span>' : `${nf(c.ackPending)} <span class="ofmax">/ ${nf(c.maxAckPending)}</span>`}</td>
        <td class="r${c.redelivered ? " warn" : ""}">${c.ack === "none" ? '<span class="muted">—</span>' : nf(c.redelivered)}</td>
        <td>${readers}</td>
        <td>${t("{a} ago", { a: du(c.delivered.ago) })}</td>
      </tr>`;
    }).join("");
    const legend = `<span class="cx-legend"><span><i class="k-acked"></i>${t("Acknowledged")}</span><span><i class="k-wait"></i>${t("Awaiting ack")}</span><span><i class="k-todo"></i>${t("Not delivered yet")}</span></span>`;
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">ORDERS<span class="cp" title="${t("Copy stream name")}">${ic("copy")}</span>${bdg("neu", "limits · file · R3")}</h2><p class="pg-sub">${t("{n} messages · 812 MiB · subjects {s}", { n: nf(STREAM.messages), s: '<span class="mono">orders.&gt;</span>' })}</p></div>
        <div class="pg-actions"><span class="cx-ar">${t("Updated {time}", { time: NOW })}</span><button class="b">${ic("arrow-clockwise")}${t("Every 10 s")}${ic("chevron-down", "sm")}</button><button class="b">${ic("edit")}${t("Edit")}</button><button class="b ib" aria-label="${t("More actions")}">${ic("more-horizontal")}</button></div></div>
      <div class="stabs" role="tablist"><span class="stab" role="tab">${t("Info")}</span><span class="stab" role="tab">${t("Messages")}</span><span class="stab sel" role="tab">${t("Consumers")} <span class="n">${CONSUMERS.length}</span></span></div>
      <div class="pg-bar"><span class="muted">${t("{n} consumers", { n: CONSUMERS.length })}</span>${legend}<span class="flex"></span><span class="srcl">${ic("board", "sm")}${t("Health: Monitor rules of edge-nats")}</span><button class="b primary">${ic("add")}${t("New consumer")}</button></div>
      <div class="pg-region" style="overflow: auto; margin-top: var(--by-space-stack-sm)"><table class="cx-list" aria-label="${t("Consumers")}"><thead><tr>
        ${th("Name")}${th("Health", "", "The worst of the Monitor's rules for this consumer, in a few words; the tooltip has every rule that fired and its numbers.")}${th("Filter")}${th("Where it is", "", "Its messages: acknowledged, awaiting ack, not delivered yet. With a filter, the messages the filter takes.")}
        ${th("Not delivered yet", "Pending", HINT.todo, "r")}${th("Awaiting ack", "Ack pending / max", HINT.wait, "r")}${th("Delivered more than once", "Redelivered", HINT.redel, "r")}${th("Pull requests", "Waiting pulls", HINT.pulls)}${th("Last delivery")}
      </tr></thead><tbody>${rows}</tbody></table></div></div>`;
  }
