  // ---------- The Timeline (packages/ui Timeline + the Temporal toolbar of WorkflowTab.tsx), with the proposed failure marks ----------
  const KIND_ICON = { workflow: "link", workflowTask: "list", activity: "flash", timer: "clock", child: "branch-fork", signal: "play", update: "arrow-import", marker: "pin" };
  const TRACK_PX = 640; // the track's width in a 1440 px frame with the aside open: marks closer than 12 px merge
  const GAP_PX = 12;
  // What the run's overview spans: the whole run, or the loaded part of a long one.
  const EXTENT = { "order-48213": [0, 740], "order-48190": [0, 105], "catalog-sync-2026-12": [-560, 5000], "price-import-1207": [0, 70], "order-48214": [0, 40] };

  // A time-out's "type" is the app's word, the others are the worker's failure type.
  const ftype = (f) => (f.type === "Timed out" ? t("Timed out") : f.type);
  const pct = (s, t0, t1) => ((s - t0) / (t1 - t0)) * 100;
  const clamp = (v) => Math.min(100, Math.max(0, v));
  function axisTicks(run, t0, t1) {
    const span = t1 - t0;
    const step = span <= 8 ? 1 : span <= 45 ? 5 : span <= 130 ? 20 : span <= 300 ? 30 : span <= 900 ? 120 : 600;
    const out = [];
    for (let s = Math.ceil(t0 / step) * step; s < t1; s += step) out.push([s, clk(run.origin, s, false).slice(0, step >= 60 ? 5 : 8)]);
    return out;
  }
  // Marks of one lane, merged when closer than GAP_PX on the track.
  function groups(fails, t0, t1) {
    const out = [];
    for (const f of [...fails].sort((a, b) => a.at - b.at)) {
      const px = (pct(f.at, t0, t1) / 100) * TRACK_PX;
      const last = out[out.length - 1];
      if (last && px - last.end < GAP_PX) { last.items.push(f); last.end = px; }
      else out.push({ px, end: px, at: f.at, items: [f] });
    }
    return out;
  }
  // The one line under the bars: the latest failure's type and message, and what kind it was.
  function summary(lane) {
    const fs = lane.fails;
    const f = fs[fs.length - 1];
    const what = `<b>${ftype(f)}</b>: ${f.msg}`;
    let head = "", tail = "";
    if (f.retrying) head = t("Attempt {n} failed, retrying:", { n: f.attempt });
    else if (f.recovered) { head = t("Attempt {n} failed:", { n: f.attempt }); tail = t("completed on attempt {n}", { n: f.attempt + 1 }); }
    else if (fs.length > 1) head = t("{n} failures, last:", { n: fs.length });
    else if (f.wft) tail = t("workflow task {n}", { n: f.wft });
    if (f.nonRetryable) tail = t("non-retryable");
    return { html: `${head ? `${head} ` : ""}${what}`, tail, tone: f.tone ?? "danger" };
  }

  function laneRow(run, lane, o) {
    const { t0, t1 } = o;
    const x = (s) => pct(s, t0, t1);
    const fails = lane.fails ?? [];
    const sel = o.sel === lane.id;
    let h = "";
    for (const [s] of axisTicks(run, t0, t1)) h += `<span class="gl" style="left:${x(s)}%"></span>`;
    for (const it of lane.items ?? []) {
      const end = it.e ?? run.now;
      const rl = x(it.s), rr = x(end);
      if (rl > 100 || rr < 0) continue;
      const left = clamp(rl), right = clamp(rr), w = right - left;
      const text = capText(it.cap);
      const inside = (w / 100) * TRACK_PX >= text.length * 6.6 + 12;
      h += `<span class="tl-it ${it.st}${sel ? " sel" : ""}" style="left:${left}%;width:${w}%">${inside ? `<span>${text}</span>` : ""}</span>`;
      const goesOn = it.e === null || rr > 100;
      if (goesOn) h += `<span class="tl-edge" style="${right >= 99 ? "right:0" : `left:${right}%`}">▸</span>`;
      if (rl < 0) h += `<span class="tl-edge" style="left:0">◂</span>`;
      const markAtEnd = fails.some((f) => Math.abs(x(f.at) - right) < 2.5); // keep the caption clear of a mark at the bar's end
      if (!inside) h += `<span class="tl-cap" style="left:calc(${right}% + ${(goesOn ? 10 : 0) + (markAtEnd ? 12 : 0)}px)">${text}</span>`;
    }
    for (const s of lane.ticks ?? []) if (x(s) >= 0 && x(s) <= 100) h += `<span class="tl-tick ${lane.tickSt?.[s] ?? ""}" style="left:${x(s)}%"></span>`;
    if (lane.pin !== undefined) h += `<span class="tl-pin" style="left:${x(lane.pin)}%"></span><span class="tl-cap" style="left:calc(${x(lane.pin)}% + 6px)">SideEffect</span>`;
    if (lane.dia !== undefined) h += `<span class="tl-dia" style="left:${x(lane.dia)}%"></span><span class="tl-cap" style="left:calc(${x(lane.dia)}% + 8px)">${clk(run.origin, lane.dia)} · ${t("1 payload")}</span>`;
    if (run.live && x(run.now) >= 0 && x(run.now) <= 100) h += `<span class="nowline" style="left:${x(run.now)}%"></span>`;
    for (const g of groups(fails, t0, t1)) {
      const xp = x(g.at);
      if (xp < 0 || xp > 100) continue;
      const on = g.items.some((f) => f.id === o.fsel), hov = g.items.some((f) => f.id === o.hover);
      const tone = g.items.every((f) => f.tone === "warning") ? " warning" : "";
      const label = g.items.length > 1 ? t("{n} failures", { n: g.items.length }) : `${ftype(g.items[0])}: ${g.items[0].msg}`;
      h += g.items.length > 1
        ? `<span class="fx cl${tone}${on ? " on" : ""}${hov ? " hov" : ""}" style="left:${xp}%" role="button" aria-label="${at(label)}">${g.items.length}</span>`
        : `<span class="fx${tone}${g.items[0].how === "approx" ? " approx" : ""}${on ? " on" : ""}${hov ? " hov" : ""}" style="left:${xp}%" role="button" aria-label="${at(label)}">${ic("dismiss")}</span>`;
    }
    if (fails.length) {
      const first = (lane.items ?? [])[0];
      const sx = clamp(x(first ? first.s : fails[0].at));
      const sm = summary(lane);
      h += `<span class="tl-sum${sm.tone === "warning" ? " warning" : ""}" style="left:${sx}%;right:0">${ic(sm.tone === "warning" ? "warning" : "error-circle")}<span class="tx">${sm.html}</span>${sm.tail ? `<span class="ex">· ${sm.tail}</span>` : ""}</span>`;
    }
    if (o.card && o.card.lane === lane.id) {
      const xp = x(o.card.at);
      h += `<div class="fcard" style="${xp > 55 ? `right:${100 - xp}%` : `left:calc(${xp}% - 20px)`};${o.card.up ? "bottom:30px" : "top:34px"}">${o.card.html}</div>`;
    }
    const tall = fails.length > 0;
    return `<div class="tl-row tl-lane${tall ? " tall" : ""}${sel ? " sel" : ""}" role="row"><div class="tl-gut">${ic(KIND_ICON[lane.kind])}<span class="nm${lane.kind === "workflow" ? " wf" : ""}">${lane.kind === "workflowTask" ? t("Workflow tasks") : lane.label}</span><span class="dt">${laneDetail(lane)}</span></div><div class="tl-trk">${h}</div></div>`;
  }
  // The app's words in captions and lane details, through t().
  function capText(c) {
    let m;
    if ((m = c.match(/^Running · (.+) so far$/))) return t("Running · {span} so far", { span: m[1] });
    if ((m = c.match(/^Retrying · attempt (\d+) of (\d+) · (.+) so far$/))) return t("Retrying · attempt {a} of {m} · {span} so far", { a: m[1], m: m[2], span: m[3] });
    if ((m = c.match(/^Completed · attempt (\d+) · (.+)$/))) return t("Completed · attempt {a} · {span}", { a: m[1], span: m[2] });
    if ((m = c.match(/^Failed · attempt (\d+) of (\d+) · (.+)$/))) return t("Failed · attempt {a} of {m} · {span}", { a: m[1], m: m[2], span: m[3] });
    if ((m = c.match(/^(Failed|Timed out|Completed) · (.+)$/))) return t("{state} · {span}", { state: t(m[1]), span: m[2] });
    if ((m = c.match(/^(.+) · fires (.+)$/))) return t("{span} · fires {time}", { span: m[1], time: m[2] });
    return c;
  }
  function laneDetail(l) {
    let m;
    if ((m = l.detail.match(/^(activity|child workflow|marker|signal|timer) (.+)$/))) return t(`${m[1]} {id}`, { id: m[2] });
    if ((m = l.detail.match(/^(\d+) tasks$/))) return t("{n} tasks", { n: m[1] });
    return t(l.detail);
  }

  function overview(run, o) {
    const [e0, e1] = EXTENT[run.id];
    const x = (s) => clamp(pct(s, e0, e1));
    const wf = run.lanes[0].items[0];
    let h = run.partial ? `<span class="unl" style="width:${run.partial}%">${t("not loaded")}</span>` : "";
    h += `<span class="band" style="left:${Math.max(x(wf.s), run.partial ?? 0)}%;width:${x(wf.e ?? run.now) - Math.max(x(wf.s), run.partial ?? 0)}%"></span>`;
    for (const l of run.lanes.slice(2)) for (const it of l.items ?? []) h += `<span class="om" style="left:${x(it.s)}%"></span>`;
    // Failure ticks, merged as in the lanes when closer than 8 px.
    const all = o.overviewFails ?? failsOf(run).map((f) => f.at);
    const merged = [];
    for (const a of all) { const px = (x(a) / 100) * TRACK_PX; const l = merged[merged.length - 1]; if (l && px - l.end < 8) { l.n += 1; l.end = px; } else merged.push({ end: px, a, n: 1 }); }
    for (const m of merged) h += m.n > 1 ? `<span class="ofc" style="left:${x(m.a)}%">${m.n}</span>` : `<span class="of" style="left:${x(m.a)}%"></span>`;
    h += `<span class="win" style="left:${x(o.t0)}%;width:${Math.max(x(o.t1) - x(o.t0), 0.6)}%"></span>`;
    if (run.live) h += `<span class="nowl">${t("now {time}", { time: clk(run.origin, run.now, false) })}</span>`;
    const span = run.id === "catalog-sync-2026-12" ? t("Loaded part · {span}", { span: "1h 23m" }) : t("Whole run · {span}", { span: run.lanes[0].items[0].cap.split(" · ")[1].replace(" so far", "") });
    return `<div class="tl-row tl-ov"><div class="tl-gut">${span}</div><div class="tl-trk" aria-hidden="true">${h}${o.ovCard ? `<div class="fcard" style="left:calc(${x(o.ovCard.at)}% - 190px);top:30px">${o.ovCard.html}</div>` : ""}</div></div>`;
  }

  // The toolbar: the component's zoom and axis, then the Temporal part: failures (new), the kind chips, order, loaded, following.
  function toolbar(run, o) {
    const n = run.failures ?? failsOf(run).length;
    const fl = failsOf(run);
    const idx = o.fsel ? (o.index ?? fl.findIndex((f) => f.id === o.fsel) + 1) : 0;
    const c = run.counts;
    const chips = [["Activities", c.activities], ["Timers", c.timers], ["Signals", c.signals], ["Markers", c.markers], ["Child workflows", c.children], ["Updates", c.updates], ["Workflow tasks", c.tasks]];
    const count = n === 0
      ? `<span class="fcount none">${ic("checkmark-circle")}${t("No failures")}</span>`
      : `<span class="fcount" title="${at(run.partial ? t("Failures in the loaded events only") : t("Failures in this run"))}">${ic("error-circle", "", true)}${idx ? t("Failure {i} of {n}", { i: idx, n }) : t("{n} failures", { n })}${run.partial ? `<span class="muted">· ${t("in the loaded part")}</span>` : ""}</span>`;
    return `<div class="tl-bar">
      <span class="segb" role="group" aria-label="${t("Zoom")}"><span>${t("Fit")}</span><span>−</span><span class="sel">${o.zoom === "Fit" ? t("{span}", { span: o.zoomSpan }) : o.zoom}</span><span>+</span></span>
      <span class="segb" role="group" aria-label="${t("Time")}"><span class="sel">${t("Clock")}</span><span>${t("Since start")}</span></span>
      <span class="div"></span>
      <span class="grp" role="group" aria-label="${t("Failures")}">${count}
        <button class="b ib sm${o.pressed === "prev" ? " focus" : ""}"${n ? "" : " disabled"} title="${at(t("Previous failure (Shift+F8)"))}" aria-label="${at(t("Previous failure"))}" aria-keyshortcuts="Shift+F8">${ic("chevron-left")}</button>
        <button class="b ib sm${o.pressed === "next" ? " focus" : ""}"${n ? "" : " disabled"} title="${at(t("Next failure (F8)"))}" aria-label="${at(t("Next failure"))}" aria-keyshortcuts="F8">${ic("chevron-right")}</button>
        <span class="chip${o.only ? " sel" : ""}${n ? "" : " dis"}" role="button" aria-pressed="${!!o.only}">${o.only ? ic("checkmark") : ""}${t("Only failures")}</span></span>
      <span class="div"></span>
      <span class="chips" role="group" aria-label="${t("Lanes shown")}">${chips.map(([k, v]) => `<span class="chip${v ? " sel" : " dis"}">${v ? ic("checkmark") : ""}${t(k)} <span class="n">${nf(v)}</span></span>`).join("")}</span>
      <span class="grp end"><span class="chip">${t("Oldest first")}</span><span>${t("{shown} of {total} events", { shown: nf(run.events), total: nf(run.total) })}</span>${run.events < run.total ? `<button class="b subtle sm">${t("Load older")}</button>` : ""}
        ${run.live ? `<span class="chip sel"><span class="dot"></span>${t("Following")}</span>` : ""}</span>
    </div>`;
  }

  // The whole Timeline tab: toolbar, an optional alert, chart (overview, axis, lanes), aside.
  function timeline(run, o) {
    const lanes = run.lanes.filter((l, i) => !o.only || i === 0 || (l.fails ?? []).length);
    return `<div class="tl">${toolbar(run, o)}${o.alert ? `<div class="tl-alert">${o.alert}</div>` : ""}
      <div class="tl-body"><div class="tl-chart">${overview(run, o)}
        <div class="tl-row tl-axis"><div class="tl-gut"></div><div class="tl-trk">${axisTicks(run, o.t0, o.t1).map(([s, l]) => `<span class="tk" style="left:${pct(s, o.t0, o.t1)}%">${l}</span>`).join("")}</div></div>
        <div class="tl-lanes" role="grid" aria-label="${at(t("Timeline of the history of {w}", { w: run.id }))}">${lanes.map((l) => laneRow(run, l, o)).join("")}${o.more ? `<div class="tl-row" style="height:32px"><div class="tl-gut">${o.more}</div></div>` : ""}</div>
      </div><aside class="tl-aside" aria-label="${t("Selected item")}">${o.aside}</aside></div></div>`;
  }
