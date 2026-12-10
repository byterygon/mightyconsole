  // ---------- 3 · Message schedules (Open questions 158, 159): REMINDERS takes reminders.>; schedules live on reminders.sched.*, they send to reminders.due.* ----------
  const RM_TABS = () => [["info", t("Info")], ["schedules", `${t("Schedules")} <span class="n">${LEVEL() >= 4 ? 5 : 3}</span> <span class="op-new">${t("new")}</span>`], ["messages", t("Messages")], ["consumers", `${t("Consumers")} <span class="n">1</span>`]];
  // subject, when (kind, text, UTC), target, size, last run
  const SCHEDULES = [
    ["reminders.sched.invoice-58817", "at", "Today 14:00", "2026-12-10T07:00:00Z", "reminders.due.invoice", "212 B", ""],
    ["reminders.sched.trial-c2210", "at", "Sat 12 Dec 09:00", "2026-12-12T02:00:00Z", "reminders.due.trial", "180 B", ""],
    ["reminders.sched.renewal-c1977", "at", "1 Jan 2027 00:00", "2026-12-31T17:00:00Z", "reminders.due.renewal", "244 B", ""],
    ["reminders.sched.daily-digest", "cron", "Every day at 09:00 (Asia/Ho_Chi_Minh)", "0 0 9 * * *", "reminders.due.digest", "96 B", "Today 09:00"],
    ["reminders.sched.heartbeat", "every", "Every 30 s", "@every 30s", "reminders.due.heartbeat", "0 B", "10:52:01"],
  ];
  function schedulesPage(o = {}) {
    const v214 = LEVEL() >= 4;
    const list = SCHEDULES.filter((s) => v214 || s[1] === "at");
    const rows = list.map(([s, k, when, raw, target, size, last], i) => `<tr class="${o.menu && i === 0 ? "sel" : ""}"><td class="mono">${s}</td><td><span class="nw-when">${ic(k === "at" ? "calendar-clock" : "arrow-reset", "sm")}<span title="${at(raw)}">${t(when)}</span></span></td><td class="mono">${target}</td><td class="r">${size}</td><td>${last ? t(last) : '<span class="muted">—</span>'}</td><td class="r"><span class="acts"><button class="b" aria-label="${t("Edit…")}" title="${t("Replace…")}">${ic("edit")}</button><button class="b" aria-label="${t("More")}">${ic("more-horizontal")}</button></span></td></tr>`).join("");
    const menu = o.menu ? `<div class="menu" role="menu" style="inset-inline-end: 28px; top: 248px; min-width: 240px"><div class="mi">${ic("code")}${t("Show payload and headers")}</div><div class="mi">${ic("copy")}${t("Copy as a new schedule")}</div><div class="ms"></div><div class="mi danger hi">${ic("dismiss-circle")}${t("Cancel schedule…")}</div></div>` : "";
    const sub = t("{n} messages · schedules on, since {d}", { n: nf(18440), d: "3 Dec" });
    const note = `<span class="muted nw-note">${ic("info", "sm")}${t("Times in your zone (Asia/Ho_Chi_Minh); UTC on hover. They fire on the server's clock.")}</span>`;
    const warn = al("info", "info", t("The consumer due-sender takes reminders.>, so it also receives the schedules"), t("A schedule is a stored message until it fires. Filter the consumer to reminders.due.> to get only what the schedules send."));
    return `<div class="pg" style="position: relative">${nHead("REMINDERS", sub, [[t("schedules"), "info"], ["file · limits"]], RM_TABS(), "schedules", { actions: `<button class="b primary">${ic("add")}${t("New schedule…")}</button>` })}
      <div class="pg-bar"><span class="fchip"><span class="k">${t("Schedule subjects")}</span> <span class="mono">reminders.sched.&gt;</span> ${ic("chevron-down")}</span><span class="muted">${t("{n} waiting", { n: list.length })}</span><span class="flex"></span>${note}</div>
      <div class="op-tbl">${o.warn ? warn : ""}${tsm([t("Schedule"), t("When"), t("Sends to"), t("Payload"), t("Last run"), ""], [rows], t("Schedules"))}</div>${menu}</div>`;
  }
  // New schedule… (Write). o.cron: on 2.14, every day at 09:00 in a zone, with the next runs; otherwise at a time (all 2.12 offers).
  function scheduleSheet(o = {}) {
    const v214 = LEVEL() >= 4;
    const kinds = [t("At a time"), t("Every"), t("Cron")];
    const kindCtl = v214 ? tg(kinds, o.cron ? t("Cron") : t("At a time")) : `<span class="tg" role="group"><span class="sel">${t("At a time")}</span><span class="dis" title="${at(t("Needs NATS 2.14; edge-nats runs {v}.", { v: SRV }))}">${t("Every")}</span><span class="dis" title="${at(t("Needs NATS 2.14; edge-nats runs {v}.", { v: SRV }))}">${t("Cron")}</span></span>`;
    const when = o.cron
      ? `<div class="fgrid">${field(t("Cron (6 fields, seconds first)"), input("0 0 9 * * *", "mono"), t("Every day at 09:00:00."))}${field(t("Time zone"), sel("Asia/Ho_Chi_Minh"))}</div>
         <div class="nw-next"><b>${t("Next runs")}</b><span>${t("Fri 11 Dec 09:00")}</span><span>${t("Sat 12 Dec 09:00")}</span><span>${t("Sun 13 Dec 09:00")}</span></div>
         ${field(`${t("Send the last message of")} ${lvl("2.14")}`, input("reports.daily.summary", "mono"), t("Optional: each run sends that subject's last message in place of the payload below."))}`
      : `<div class="fgrid">${field(t("Date"), `<div class="in val"><span class="t">${t("Sat 12 Dec 2026")}</span>${ic("calendar-clock", "sm")}</div>`)}${field(t("Time"), input("09:30:00", "mono"), t("Your zone, Asia/Ho_Chi_Minh: sent as 2026-12-12T02:30:00Z."))}</div>
         ${v214 ? "" : `<p class="op-lockline">${ic("info", "sm")}${t("Every and Cron need NATS 2.14; edge-nats runs {v}.", { v: SRV })}</p>`}`;
    const subj = o.cron ? "reminders.sched.daily-digest" : "reminders.sched.trial-c2210";
    const replace = o.cron ? "" : al("warn", "warning", t("A schedule already waits on this subject"), t("Sat 12 Dec 09:00 to reminders.due.trial. Saving replaces it: a subject holds one schedule."));
    const payload = o.cron ? `<p class="op-lockline">${ic("info", "sm")}${t("Payload: the last message of reports.daily.summary at each run.")}</p>` : `<div class="field"><label>${t("Payload")} <span class="muted" style="font-weight: 400">JSON</span></label><pre class="op-code">{
  "customer": "c-2210",
  "kind": "trial-ends",
  "days": 3
}</pre></div>`;
    return `<div class="scrim"></div><aside class="drw op-drw" role="dialog" aria-label="${at(t("New schedule"))}">
      <div class="sheet-h"><div style="flex: 1"><h2>${t("New schedule")}</h2><p>${t("on {s} · NATS {v}", { s: "<b>REMINDERS</b>", v: SRV })}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">
        <div class="fsec"><h3 class="fsec-t">${t("Where")}</h3><div class="fgrid">${field(t("Schedule subject"), input(subj, "mono"), t("Holds the schedule until it fires. One schedule per subject."))}${field(t("Sends to"), input(o.cron ? "reminders.due.digest" : "reminders.due.trial", "mono"), t("A subject of REMINDERS, not a wildcard, not the schedule subject."))}</div>${replace}</div>
        <div class="fsec"><h3 class="fsec-t">${t("When")}</h3>${field("", kindCtl)}${when}</div>
        <div class="fsec"><h3 class="fsec-t">${t("What it sends")}</h3>
          <div class="field"><label>${t("Headers")}</label><div class="op-meta"><div class="in val mono"><span class="t">Reminder-Kind</span></div><div class="in val mono"><span class="t">${o.cron ? "digest" : "trial"}</span></div><button class="b ib sm" aria-label="${t("Remove")}">${ic("dismiss", "sm")}</button></div><span class="hint">${t("Nats-Schedule headers are the form's to set.")}</span></div>
          ${payload}
          ${nSw(t("Delete the sent message after"), false, "", { dis: true, why: t("REMINDERS does not allow per-message TTL (Nats-Schedule-TTL needs it)."), whyIcon: "info" })}</div>
      </div>
      <div class="sheet-f"><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary">${ic("calendar-clock")}${o.cron ? t("Create schedule") : t("Replace schedule")}</button></div></aside>`;
  }
  // Cancel (Open question 159): purge the schedule's subject after checking it still holds a schedule.
  const cancelDlg = () => `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${at(t("Cancel the schedule on reminders.sched.invoice-58817?"))}">
      <h2 class="dt">${t("Cancel the schedule on reminders.sched.invoice-58817?")}</h2>
      <p class="dd">${t("It would send 212 B to reminders.due.invoice today at 14:00. Cancelling removes the schedule's message; nothing is sent.")}</p>
      <ul class="op-ul"><li>${t("Mightyconsole checks first that the subject still holds a schedule: if it has fired already, nothing is removed and you are told.")}</li><li>${t("Works on a stream that denies deletes: the subject is purged, not one message deleted.")}</li></ul>
      <div class="df">${auditNote()}<button class="b">${t("Keep it")}</button><button class="b primary">${ic("dismiss-circle")}${t("Cancel schedule")}</button></div></div>`;
