  // ---------- Shell (as the running app draws it; the Docker Compose mockup's, with Temporal selected) ----------
  // The connections pane is hidden (Mod+B), as the approved Temporal frames draw a long history.
  function titleArea(tabs) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="${t("Expand the tool list")}">${ic("panel-left-contract")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((x) => `<div class="m-tab${x.sel ? " sel" : ""}" role="tab">${mk("temporal", "sm")}<span>${x.title}</span>${x.live ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">${t("Search commands")}</span>${kbd("Ctrl+K")}</button>
      <button class="b ib" aria-label="${t("Settings")}">${ic("settings")}</button>
      <button class="b ib" aria-label="${t("Help")}">${ic("question-circle")}</button>
      <button class="acct" aria-label="Account: ${P.bob.n}">${P.bob.i}</button>
    </header>`;
  }
  function statusBar() {
    return `<footer class="m-status">
      <span class="it fg">${mk("temporal", "sm")}Temporal · prod-cluster</span><span class="it"><span class="dot"></span>${t("Connected")}</span>
      <span class="it">Temporal 1.26.2 · namespace orders</span>
      <span class="flex"></span>
      <span class="it">${ic("person")}${P.bob.n} · operator</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0</span>
    </footer>`;
  }
  const rail = () => `<nav class="m-rail" aria-label="Tools">${CATS.map((c) => TOOLS.filter((x) => x.cat === c).map((x) => `<div class="m-nav-item${x.id === "temporal" ? " sel" : ""}" title="${x.label}"><span class="markbox">${mk(x.id)}</span></div>`).join("")).join('<div class="m-nav-sep"></div>')}</nav>`;

  // The workflow tab's head (WorkflowTab.tsx): title, state, actions, the facts row and the views.
  const STATE_BADGE = { running: ["info", "Running"], danger: ["bad", "Failed"], success: ["ok", "Completed"] };
  function wfHead(run) {
    const wf = run.lanes[0].items[0];
    const [cls, word] = STATE_BADGE[wf.st];
    const started = clk(run.origin, Math.max(wf.s, 0), false);
    const sub = run.id === "catalog-sync-2026-12"
      ? t("{type} · task queue {q} · started 6 Dec 07:58:12", { type: run.type, q: run.queue })
      : wf.e === null ? t("{type} · task queue {q} · started {time}", { type: run.type, q: run.queue, time: started }) : t("{type} · task queue {q} · closed {time}", { type: run.type, q: run.queue, time: clk(run.origin, wf.e, false) });
    const evs = run.total;
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${run.id}<span class="cp" title="${t("Copy workflow ID")}">${ic("copy")}</span>${bdg(cls, t(word))}</h2><p class="pg-sub">${sub}</p></div>
        <div class="pg-actions">${wf.e === null ? `<button class="b">${ic("send")}${t("Signal")}</button><button class="b">${ic("search")}${t("Query")}</button><button class="b">${ic("dismiss-circle")}${t("Request cancellation")}</button>` : `<button class="b">${ic("search")}${t("Query")}</button>`}<button class="b ib" aria-label="${t("More actions")}">${ic("more-horizontal")}</button></div></div>
      <dl class="facts"><div><dt>${t("Run ID")}</dt><dd class="mono">${run.id === "order-48213" ? "7c1e9a52-3b0d-4f6e-9c21-58d4b0e1a7f3" : "2b8f40c1-91de-4a7a-b3c5-0e6f9d72a114"}</dd></div><div><dt>${t("Namespace")}</dt><dd>orders</dd></div>
        <div><dt>${t("History")}</dt><dd>${t("{n} events", { n: nf(evs) })}</dd></div><div><dt>${t("Pending")}</dt><dd>${run.id === "order-48213" ? t("1 activity, 1 timer") : wf.e === null ? t("1 activity") : t("none")}</dd></div><div><dt>${t("Parent")}</dt><dd>${t("none")}</dd></div></dl>
      <div class="stabs" role="tablist"><span class="stab sel">${t("Timeline")}</span><span class="stab">${t("History")} <span class="n">${nf(evs)}</span></span><span class="stab">${t("Relations")}${run.id === "order-48190" ? ' <span class="n">2</span>' : ""}</span><span class="stab">${t("Input and result")}</span><span class="stab">${t("Pending")}${run.id === "order-48213" ? ' <span class="n">2</span>' : ""}</span><span class="stab">${t("Queries")}</span><span class="stab">${t("Stack trace")}</span></div>`;
  }
  const content = (inner) => `<main class="m-content layer">${inner}</main>`;
  // One frame: title area with the open tabs, rail, the workflow tab, the status bar, and overlays.
  const frame = ({ run, page, overlay = "", tabs }) => {
    const list = (tabs ?? ["Workflows", "order-48190", "order-48213"]).map((x) => ({ title: x === "Workflows" ? t("Workflows") : x, sel: x === run.id, live: x === "order-48213" || (x === run.id && run.live) }));
    return `<div class="mc" data-frame lang="${LANG}">${titleArea(list)}<div class="m-body">${rail()}${content(`<div class="pg">${wfHead(run)}${page}</div>`)}</div>${statusBar()}${overlay}</div>`;
  };
