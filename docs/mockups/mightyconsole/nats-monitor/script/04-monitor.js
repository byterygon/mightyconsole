
  // ---------- Monitor tab (DOC-28 §3.2) ----------
  const du = (s) => (LANG === "vi" ? s.replace(/ s$/, " giây").replace(/ min$/, " phút") : s);
  const ago = (a) => (a === "today" ? t("today") : t("{a} ago", { a: du(a) }));
  const SEV_IC = { ok: "checkmark-circle", warn: "warning", crit: "error-circle" };
  const SEV_W = { ok: "OK", warn: "Warning", crit: "Critical" };
  const st = (sev, worst) => `<span class="st ${sev}">${ic(SEV_IC[sev], "", sev !== "ok")}${t(SEV_W[sev])}${worst && worst !== "ok" ? `<span class="wdot ${worst}" title="${at(t("worst consumer: {s}", { s: t(SEV_W[worst]) }))}" aria-label="${at(t("worst consumer: {s}", { s: t(SEV_W[worst]) }))}"></span>` : ""}</span>`;
  function spark(vals, tone = "") {
    const max = Math.max(...vals), min = Math.min(...vals), span = max - min || 1, w = 56, h = 18;
    const pts = vals.map((v, i) => [((i / (vals.length - 1)) * w).toFixed(1), (h - 2 - ((v - min) / span) * (h - 4)).toFixed(1)]);
    const line = "M" + pts.map((p) => p.join(" ")).join(" L");
    return `<svg class="spark ${tone}" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path class="a" d="${line} L${w} ${h} L0 ${h} Z"/><path class="l" d="${line}"/></svg>`;
  }
  const lim = ([pct, what, discard]) => {
    if (!what) return `<span class="muted">${t("no limit")}</span>`;
    const tone = pct >= 95 || (discard === "new" && pct >= 90) ? "crit" : pct >= 80 ? "warn" : "";
    return `<span class="lim ${tone}"><span class="lb"><span style="width: ${pct}%"></span></span><span class="w">${nf(pct)}%</span><span class="u">${t(what)}</span>${discard === "new" ? bdg("neu sm", t("discard new")) : ""}</span>`;
  };
  const rowActs = (s, show) => `<span class="ra${show ? " show" : ""}"><button class="b" title="${t(s.pin ? "Unpin" : "Pin")}" aria-label="${t(s.pin ? "Unpin" : "Pin")} ${s.name}">${ic(s.pin ? "pin-off" : "pin")}</button><button class="b" title="${t("Health rules")}" aria-label="${t("Health rules")} · ${s.name}">${ic("options")}</button><button class="b" title="${t("More")}" aria-label="${t("More")}">${ic("more-horizontal")}</button></span>`;
  // Consumer fields for the rows that are drawn open; closed streams' consumers only feed counts and dots.
  const CONS_MORE = {
    restock: { pending: 1840, pspark: series(1840, 0, 4, 20), ack: [0, 500], redel: 0, wait: 0, rate: 0, drain: "never", active: "12 min", rules: [["warn", "Idle with work", "pending 1,840 and last active 12 min ago (warning after 5 min)"]] },
    "search-index": { pending: 3, pspark: series(4, 0, 2, 21), ack: [3, 1000], redel: 0, wait: 1, rate: 57.9, drain: "0 s", active: "0 s", rules: [] },
    reports: { pending: 0, pspark: series(0.1, 0, 0.1, 22), ack: [0, 1000], redel: 0, wait: 1, rate: 58.1, drain: "0 s", active: "0 s", rules: [] },
  };
  function consRow(s, c, o) {
    c = { ...c, ...(CONS_MORE[c.name] ?? {}) };
    const tone = c.sev === "ok" ? "" : c.sev;
    const drain = c.drain === "never" ? `<span class="${c.sev === "crit" ? "st crit" : ""}">${t("never at this rate")}</span>` : c.drain === "paused" ? `<span class="muted">${t("paused")}</span>` : du(c.drain);
    const tipCell = o.tip === c.name ? tooltip(s, c) : "";
    return `<tr class="c${o.hover === c.name ? " hov" : ""}"><td style="position: relative">${st(c.sev)}${tipCell}</td>
      <td><span class="nm">${ic("people-queue", "chev")}<span>${c.name}</span>${c.paused ? bdg("neu sm", t("paused")) : ""}${c.dead ? bdg("warn sm", t("{n} dead letters", { n: c.dead })) : ""}</span></td>
      <td class="r">${c.ack[0] === c.ack[1] ? `<b class="st crit">${nf(c.ack[0])} / ${nf(c.ack[1])}</b>` : `${nf(c.ack[0])} <span class="u">/ ${nf(c.ack[1])}</span>`}</td>
      <td class="r">${nf(c.redel)}</td>
      <td class="r"><span class="num">${nf(c.pending)}${spark(c.pspark, tone)}</span></td>
      <td class="r">${nf(c.rate, 1)}</td>
      <td>${drain}</td>
      <td class="r">${nf(c.wait)}</td>
      <td>${ago(c.active)}</td>
      <td class="r"><span class="ra${o.hover === c.name ? " show" : ""}"><button class="b" title="${t("Open consumer")}" aria-label="${t("Open consumer")} ${c.name}">${ic("open")}</button><button class="b" title="${t("More")}" aria-label="${t("More")}">${ic("more-horizontal")}</button></span></td></tr>`;
  }
  function streamRow(s, o) {
    const open = o.open?.includes(s.name);
    const tone = s.sev === "ok" ? "" : s.sev;
    const badges = [s.capture ? bdg("info sm", t("dead-letter stream")) : "", s.mirror ? bdg("neu sm", t("mirror")) : "", s.backing ? bdg("neu sm", s.backing) : "", s.mem ? bdg("neu sm", t("memory")) : ""].join("");
    let h = `<tr class="${o.hover === s.name ? "hov" : ""}${o.selRow === s.name ? " sel" : ""}"><td style="position: relative">${st(s.sev, worstCons(s))}${o.tip === s.name ? tooltip(s) : ""}</td>
      <td><span class="nm">${s.cons.length ? ic(open ? "chevron-down" : "chevron-right", "chev") : '<span class="sp"></span>'}${s.pin ? ic("pin", "pin", true) : ""}<b>${s.name}</b>${badges}</span></td>
      <td class="r">${nf(s.msgs)}</td>
      <td class="r">${size(s.bytes[0], s.bytes[1], s.bytes[0] < 10 ? 1 : 0)}</td>
      <td class="r"><span class="num">${nf(s.inflow, 1)}${spark(s.spark, tone)}</span></td>
      <td>${lim(s.limit)}</td>
      <td>${ago(s.last)}</td>
      <td class="r">${s.rep}</td>
      <td></td>
      <td class="r">${rowActs(s, o.hover === s.name)}</td></tr>`;
    if (open && s.cons.length) {
      const list = s.cons.filter((c) => (!o.problems || c.sev !== "ok") && (!o.kpi || c.sev === o.kpi));
      h += `<tr class="subh"><td></td><td>${t("Consumer")}</td><td class="r">${t("Ack pending")}</td><td class="r">${t("Redelivered")}</td><td class="r">${t("Pending")}</td><td class="r">${t("Ack rate")} <span class="u">${t("msg/s")}</span></td><td>${t("Time to drain")}</td><td class="r">${t("Waiting pulls")}</td><td>${t("Last active")}</td><td></td></tr>`;
      h += list.map((c) => consRow(s, c, o)).join("");
      const hidden = s.cons.length - list.length;
      if (hidden) h += `<tr class="more"><td></td><td colspan="9">${t("+{n} hidden by the filter", { n: hidden })}</td></tr>`;
    }
    return h;
  }
  function tooltip(s, c) {
    const x = c ? { ...c, ...(CONS_MORE[c.name] ?? {}) } : s;
    const [first, ...rest] = x.rules;
    return `<div class="tipbox" role="tooltip" style="left: var(--by-space-inset-lg); top: calc(100% + 4px); width: 380px; max-width: 380px">
      <b>${t("Status: {s}", { s: t(SEV_W[x.sev]) })} · ${t(first[1])}</b><span>${t(first[2])}</span>
      ${rest.length ? `<span class="muted">${t("Also")}: ${rest.map((r) => `${t(r[1])} (${t(SEV_W[r[0]]).toLowerCase()}): ${t(r[2])}`).join("; ")}</span>` : ""}
      <span class="muted">${t("Thresholds: profile defaults")} · <span class="lnk">${t("Health rules")}…</span></span></div>`;
  }

  // The head, the KPI strip and the view tabs are the same in both views.
  function monHead(o) {
    const src = o.source === "jsz" ? "JSZ via system account" : "JetStream API";
    const live = o.stopped ? bdg("bad", t("Stopped")) : o.paused ? bdg("neu", `${ic("pause", "sm")}${t("Paused")}`) : bdg("ok", t("Live · every {s}", { s: t(o.every ?? "10 s") }));
    const menu = o.menu === "interval" ? `<div class="menu" role="menu" style="right: 0; top: calc(100% + 4px); min-width: 220px"><div class="mh">${t("Refresh interval")}</div>${["5 s", "10 s", "30 s", "1 min"].map((v) => `<div class="mi${v === "10 s" ? " hi" : ""}" role="menuitemradio" aria-checked="${v === "10 s"}">${v === "10 s" ? ic("checkmark", "sm") : '<span style="width: 16px"></span>'}<span>${t("Every {s}", { s: t(v) })}</span></div>`).join("")}<div class="help">${t("Never under 5 s. A hidden tab stops asking.")}</div></div>` : "";
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Monitor")} ${live}</h2><p class="pg-sub">${o.loading ? `edge-nats · ${t("Collecting the first snapshot")}` : t("{c} · updated {time} · all consumers asked every 6th tick, next in {s}", { c: "edge-nats", time: "10:44:06", s: t("30 s") })}</p></div>
      <div class="pg-actions"><span class="srcl">${t("Source")} <b>${t(src)}</b>${inf(t("Where the numbers come from. JetStream API: account info and stream and consumer lists, asked by Mightyconsole's server. JSZ: one request on $SYS when the profile has a system account."))}</span>
        ${o.slow ? bdg("warn", `${ic("timer", "sm")}${t("Slow server · {n} ticks skipped", { n: o.slow })}`) : ""}
        <span style="position: relative; display: inline-flex"><button class="b${o.menu === "interval" ? " pressed" : ""}" aria-haspopup="menu">${ic("timer")}${t("Every {s}", { s: t("10 s") })}${ic("chevron-down", "sm")}</button>${menu}</span>
        <button class="b">${ic(o.paused ? "play" : "pause")}${t(o.paused ? "Resume" : "Pause")}</button>
        <button class="b ib" aria-label="${t("More")}">${ic("more-horizontal")}</button></div></div>`;
  }
  function kpis(o) {
    const msgs = STREAMS.reduce((n, s) => n + s.msgs, 0);
    const tile = (label, value, sub, extra = "", cls = "") => `<div class="tile ${cls}"${cls.includes("btn") ? ` role="button" aria-pressed="${cls.includes("on")}" title="${t("Show only these")}"` : ""}><span class="tl">${label}</span><span class="tv">${value}</span>${extra}${sub ? `<span class="ts">${sub}</span>` : ""}</div>`;
    const bar = (pct, w) => `<span class="tb"><span${w ? ' class="w"' : ""} style="width: ${pct}%"></span></span>`;
    if (o.skeleton) return `<div class="kpis">${Array.from({ length: 7 }, () => `<div class="tile"><span class="skel" style="width: 60%"></span><span class="skel" style="width: 40%; height: 18px"></span></div>`).join("")}</div>`;
    return `<div class="kpis">
      ${tile(t("Streams"), nf(COUNT.streams + BACKING.length), o.backing ? "" : t("{n} hidden: KV and Object Store", { n: BACKING.length }))}
      ${tile(t("Consumers"), nf(COUNT.consumers), t("in {n} streams", { n: COUNT.streams }))}
      ${tile(t("Messages"), `${nf(msgs / 1e6, 2)} M`, "")}
      ${tile(t("Storage"), size(8.4, "GiB"), t("of {x}", { x: "10 GiB" }), bar(84, true))}
      ${tile(t("Memory"), size(120, "MiB", 0), t("of {x}", { x: "1 GiB" }), bar(12))}
      ${tile(`${ic("warning", "sm", true)}${t("Warnings")}`, nf(COUNT.warn), t("rows"), "", `btn warn${o.kpi === "warn" ? " on" : ""}`)}
      ${tile(`${ic("error-circle", "sm", true)}${t("Critical")}`, nf(COUNT.crit), t("rows"), "", `btn crit${o.kpi === "crit" ? " on" : ""}`)}
    </div>`;
  }
  const viewTabs = (v, backing, loading) => `<div class="stabs" role="tablist"><span class="stab${v === "streams" ? " sel" : ""}" role="tab">${t("Streams")}${loading ? "" : ` <span class="n">${nf(COUNT.streams + (backing ? BACKING.length : 0))}</span>`}</span><span class="stab${v === "events" ? " sel" : ""}" role="tab">${t("Events")}${loading ? "" : ` <span class="n">${nf(128)}</span>`}</span></div>`;
  const check = (label, on, dis) => `<span class="check${dis ? " dis" : ""}" role="checkbox" aria-checked="${on}"><span class="box${on ? " on" : ""}">${on ? ic("checkmark") : ""}</span>${label}</span>`;
  const swt = (label, on, dis) => `<span class="swt${on ? " on" : ""}${dis ? " dis" : ""}" role="switch" aria-checked="${on}"><span class="k"></span>${label}</span>`;

  function streamsGrid(o) {
    let list = [...STREAMS, ...(o.backing ? BACKING : [])];
    if (o.problems) list = list.filter((s) => s.sev !== "ok" || worstCons(s) !== "ok");
    if (o.kpi === "crit") list = list.filter((s) => s.sev === "crit" || worstCons(s) === "crit");
    list.sort((a, b) => (b.pin ? 1 : 0) - (a.pin ? 1 : 0) || RANK[a.sev] - RANK[b.sev] || a.name.localeCompare(b.name));
    const head = `<tr><th>${t("Status")}</th><th class="sorted">${t("Stream")}</th><th class="r">${t("Messages")}</th><th class="r">${t("Bytes")}</th><th class="r">${t("Inflow")} <span class="u">${t("msg/s")}</span></th><th>${t("Highest limit")}</th><th>${t("Last message")}</th><th class="r">${t("Replicas")}</th><th></th><th></th></tr>`;
    const rows = list.map((s) => streamRow(s, o)).join("");
    const all = STREAMS.length + COUNT.consumers;
    const foot = o.problems ? t("{n} of {m} rows have a problem", { n: COUNT.warn + COUNT.crit, m: all }) : o.backing ? t("{n} streams · {c} consumers", { n: COUNT.streams + BACKING.length, c: COUNT.consumers }) : t("{n} streams · {c} consumers · {h} KV and Object Store streams hidden", { n: COUNT.streams, c: COUNT.consumers, h: BACKING.length });
    return `<div class="tbl-wrap"><table class="mg" aria-label="${t("Streams")}"><thead>${head}</thead><tbody>${rows}</tbody></table></div><div class="pg-foot"><span>${foot}</span><span class="flex"></span><span>${t("Pinned first, then by status, then by name")}</span></div>`;
  }
  function monitorPage(o = {}) {
    const v = o.view ?? "streams";
    const bar = v === "streams"
      ? `<div class="pg-bar"><div class="in" style="width: 300px">${ic("filter")}<span class="t">${t("Filter streams and consumers")}</span></div>${check(t("Problems only"), !!o.problems)}${swt(t("Show KV and Object Store streams"), !!o.backing)}</div>`
      : eventsBar(o);
    const body = v === "streams" ? streamsGrid({ open: ["ORDERS"], ...o }) : eventsBody(o);
    return `<div class="pg">${monHead(o)}${kpis(o)}${viewTabs(v, o.backing)}${bar}<div class="pg-region">${body}</div></div>`;
  }

  // ---------- Events view (§3.6) ----------
  function eventsBar(o) {
    return `<div class="pg-bar"><span class="fchip"><span class="k">${t("Kind")}</span> ${t("All kinds")} ${ic("chevron-down")}</span><span class="fchip"><span class="k">${t("Stream")}</span> ${o.evStream ?? t("All streams")} ${ic("chevron-down")}</span><span class="fchip"><span class="k">${t("Consumer")}</span> ${t("All consumers")} ${ic("chevron-down")}</span><div class="in" style="width: 260px">${ic("filter")}<span class="t">${t("Filter events")}</span></div></div>`;
  }
  function eventsBody(o) {
    if (o.evNoPerm) return `<div class="empty-state">${ic("eye-off", "es-ic")}<h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${t("This account may not subscribe to advisories")}</h2><p class="pg-sub" style="white-space: normal; max-width: 560px; text-align: center">${t("The NATS server refused the subscription to $JS.EVENT.ADVISORY.> for the profile's user. Streams and Dead letters from a dead-letter stream still work.")}</p><button class="b">${ic("copy")}${t("Copy the subject")}</button></div>`;
    const LINK = { dead: "Show dead letters", msg: "Show message", stream: "Open stream", consumer: "Open consumer" };
    const rows = EVENTS.map(([time, k, s, c, d, link], i) => {
      const [icon, tone, label] = EV_KIND[k];
      return `<tr${i === 0 ? ' class="hov"' : ""}><td class="mono">${time}</td><td><span class="evk ${tone}">${ic(icon, "", tone === "bad")}${t(label)}</span></td><td><b>${s}</b></td><td>${c || '<span class="muted">—</span>'}</td><td class="muted">${d}</td><td class="r">${link ? `<span class="lnk">${t(LINK[link])}</span>` : ""}</td></tr>`;
    }).join("");
    return `<div class="tbl-wrap"><table class="mg" aria-label="${t("Events")}"><thead><tr><th class="sorted">${t("Time")}</th><th>${t("Kind")}</th><th>${t("Stream")}</th><th>${t("Consumer")}</th><th>${t("Detail")}</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="pg-foot"><span>${t("{n} events in the last hour · kept one hour, at most 10,000 · from $JS.EVENT.ADVISORY.>", { n: 128 })}</span></div>`;
  }
