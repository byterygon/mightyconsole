  // ---------- 2 · Counters (Open question 157): PAGEVIEWS is a counter stream that also sources the regional counters PV_EU and PV_US ----------
  const PV_TABS = () => [["info", t("Info")], ["counters", `${t("Counters")} <span class="op-new">${t("new")}</span>`], ["messages", t("Messages")], ["consumers", `${t("Consumers")} <span class="n">2</span>`]];
  const PV_SUB = () => t("{n} subjects · one message per subject · sources {a} and {b}", { n: nf(214), a: "PV_EU", b: "PV_US" });
  // subject, total, last change, time, sequence, the sources' totals
  const COUNTERS = [
    ["pageviews.home", "1284507", "+1", "10:52:13", 88412, [["PV_EU", "812004"], ["PV_US", "472503"]]],
    ["pageviews.pricing", "48112", "+1", "10:52:12", 88411, [["PV_EU", "30020"], ["PV_US", "18092"]]],
    ["pageviews.docs.install", "9870", "+3", "10:52:02", 88409, []],
    ["pageviews.blog.nats-2-12", "2417", "+1", "10:51:47", 88401, []],
    ["pageviews.signup", "1002", "-1", "10:49:30", 88377, []],
    ["pageviews.bytes", "18446744073709551616", "+65536", "10:52:13", 88413, []],
  ];
  function countersPage(o = {}) {
    const rows = COUNTERS.map(([s, v, inc, tm, seq, src], i) => `<tr class="${o.menu && i === 4 ? "sel" : ""}"><td class="mono">${s}</td><td class="r mono nw-total">${big(v)}</td><td class="r mono ${inc.startsWith("-") ? "nw-neg" : "nw-pos"}">${big(inc)}</td><td>${tm}</td><td class="r mono">${nf(seq)}</td><td class="nw-src">${src.length ? src.map(([n, x]) => `<span><span class="muted">${n}</span> <span class="mono">${big(x)}</span></span>`).join("") : '<span class="muted">—</span>'}</td><td class="r"><span class="acts"><button class="b" aria-label="${t("Add…")}" title="${t("Add…")}">${ic("add")}</button><button class="b" aria-label="${t("Its messages")}" title="${t("Its messages")}">${ic("history")}</button><button class="b" aria-label="${t("More")}">${ic("more-horizontal")}</button></span></td></tr>`).join("");
    const menu = o.menu ? `<div class="menu" role="menu" style="inset-inline-end: 28px; top: ${208 + 4 * 40}px; min-width: 250px"><div class="mi">${ic("copy")}${t("Copy subject")}</div><div class="mi">${ic("history")}${t("Its messages")}</div><div class="ms"></div>${WHO === "alice" ? `<div class="mi danger hi">${ic("arrow-reset")}${t("Start again from 0…")}</div>` : `<div class="mi dis" aria-disabled="true" title="${at(t(ROLE_LOCK.destroy))}">${ic("lock-closed")}${t("Start again from 0…")}<span class="d">${t("needs nats.destroy")}</span></div>`}</div>` : "";
    return `<div class="pg" style="position: relative">${nHead("PAGEVIEWS", PV_SUB(), [[t("counter stream"), "info"], ["file · limits"]], PV_TABS(), "counters", { actions: `<button class="b primary">${ic("add")}${t("Add…")}</button>` })}
      <div class="pg-bar"><div class="in" style="width: 300px">${ic("filter")}<span class="t">${t("Subjects, e.g. pageviews.docs.>")}</span></div><span class="muted">${t("{n} of {m} subjects", { n: 6, m: nf(214) })}</span><span class="flex"></span><span class="muted nw-note">${ic("info", "sm")}${t("A total is the subject's last message; it includes what the sources added.")}</span></div>
      <div class="op-tbl">${tsm([t("Subject"), t("Total"), t("Last change"), t("Time"), t("Sequence"), t("From the sources"), ""], [rows], t("Counters"))}</div>${menu}</div>`;
  }
  // Add… (Write): the server answers the new total, which may include other publishers' increments.
  const addDlg = () => `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${at(t("Add to a counter"))}">
      <h2 class="dt">${t("Add to a counter")}</h2>
      <p class="dd">${t("Publishes an empty message with Nats-Incr to PAGEVIEWS. The server adds it to the subject's total and answers the new total.")}</p>
      <div class="fgrid">${field(t("Subject"), sel("pageviews.pricing", "mono"))}${field(t("Increment"), input("+25", "mono"), t("A whole number of any size; negative takes away."))}</div>
      <div class="op-ack ok">${ic("checkmark-circle")}<div><b>${t("pageviews.pricing is now {v}", { v: big("48137") })}</b><span>${t("It was {a}; others may add at the same time, so this is the total the server answered. Stored at sequence {s}.", { a: big("48112"), s: nf(88414) })}</span></div></div>
      <p class="op-lockline">${ic("info", "sm")}${t("Each Add carries its own Nats-Msg-Id: if the answer is lost and you press again, the server does not count it twice.")}</p>
      <div class="df">${auditNote()}<button class="b">${t("Close")}</button><button class="b primary">${ic("add")}${t("Add again")}</button></div></div>`;
  // Start again from 0… = purge of the subject (Destructive, as every purge).
  const zeroDlg = () => `<div class="scrim"></div><div class="dlg wide" role="alertdialog" aria-label="${at(t("Start pageviews.signup again from 0?"))}">
      <h2 class="dt">${t("Start pageviews.signup again from 0?")}</h2>
      ${destroyBlock(`<b>PAGEVIEWS</b> · ${t("subject {s}", { s: '<span class="mono">pageviews.signup</span>' })}`)}
      <div class="stack"><b>${t("What happens")}</b><ul class="op-ul"><li>${t("The subject's messages are purged, so its total of {v} goes. The next increment starts from 0.", { v: big("1002") })}</li><li>${t("Other subjects keep their totals. This cannot be undone.")}</li></ul></div>
      <div class="df">${auditNote(P.alice.n)}<button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("arrow-reset")}${t("Start again from 0")}`)}</div></div>`;
  // Publish to stream on a counter subject: an Increment in place of the payload.
  function counterPublishPage() {
    const form = `<div class="op-pub-form">
        ${field(t("Mode"), tg([t("Publish"), t("Request"), t("Publish to stream")], t("Publish to stream")))}
        ${field(t("Subject"), `<div class="in val mono"><span class="t">pageviews.home</span></div>`, `${ic("database", "sm")} ${t("Taken by {s} ({p})", { s: "<b>PAGEVIEWS</b>", p: "pageviews.&gt;" })} · ${bdg("info sm", t("counter stream"))}`)}
        ${field(`${t("Increment")} <span class="op-new">${t("new")}</span>`, input("+1", "mono focus"), t("Sent as Nats-Incr. A counter stream takes no payload, so the payload box is not shown."))}
        <div class="field"><label>${t("Headers")}</label><div class="op-meta"><div class="in val mono"><span class="t">Trace-Id</span></div><div class="in val mono"><span class="t">7f3a91</span></div><button class="b ib sm" aria-label="${t("Remove")}">${ic("dismiss", "sm")}</button></div><button class="b sm subtle" style="align-self: flex-start">${ic("add", "sm")}${t("Add a header")}</button></div>
        <div class="op-send"><button class="b primary">${ic("send")}${t("Publish to stream")}</button><span class="muted">${kbd("Ctrl+Enter")}</span></div></div>`;
    const res = `<div class="op-ack ok">${ic("checkmark-circle")}<div><b>${t("Stored in {s} at sequence {n}", { s: "PAGEVIEWS", n: nf(88415) })}</b><span>${t("pageviews.home is now {v}", { v: big("1284508") })}</span></div></div><dl class="kv"><dt>${t("Total")}</dt><dd class="mono">${big("1284508")}</dd><dt>${t("Duplicate")}</dt><dd>${t("no")}</dd><dt>${t("Answered in")}</dt><dd>3 ms</dd></dl>
        <p class="op-lockline">${ic("info", "sm")}${t("Refused before sending: a payload, an increment that is not a whole number, Nats-Expected-Last-Subject-Sequence (NATS refuses them on a counter, 10170 and 10171).")}</p>`;
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${t("Publish")}</h2><p class="pg-sub">${t("edge-nats · to a stream, with its ack")}</p></div></div><div class="op-pub">${form}<aside class="op-pub-res"><h3>${t("Ack")}</h3>${res}</aside></div></div>`;
  }
