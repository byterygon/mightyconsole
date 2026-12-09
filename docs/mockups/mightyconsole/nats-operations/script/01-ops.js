  // ---------- Operations: who acts, and the small controls the forms share (the consumer mockup's data, shell and Info view are used in place) ----------
  // Bob is operator on edge-nats (nats.read, nats.write); Vera is viewer (nats.read). Destroy actions need nats.destroy: Alice, admin.
  P.vera = { n: "Vera Ito", i: "VI" };
  P.alice = { n: "Alice Martin", i: "AM" };
  // Who the frame is drawn for: the title area's avatar and the status bar follow it (03-shell.js draws Bob; these replace its two).
  let WHO = "bob";
  const ROLE = { bob: "operator", vera: "viewer", alice: "admin" };
  function titleArea(tabs) {
    return `<header class="m-title" aria-label="Title area">
      <button class="b ib" aria-label="${t("Expand the tool list")}">${ic("panel-left-contract")}</button>
      <span class="m-app">${ic("server", "", true)}Mightyconsole</span>
      <div class="m-tabs" role="tablist">${tabs.map((x) => `<div class="m-tab${x.sel ? " sel" : ""}" role="tab">${mk("nats", "sm")}<span>${x.title}</span>${x.live ? '<span class="dot"></span>' : ""}${ic("dismiss", "x")}</div>`).join("")}</div>
      <span class="flex"></span>
      <button class="b m-search">${ic("search")}<span class="t">${t("Search commands")}</span>${kbd("Ctrl+K")}</button>
      <button class="b ib" aria-label="${t("Settings")}">${ic("settings")}</button>
      <button class="b ib" aria-label="${t("Help")}">${ic("question-circle")}</button>
      <button class="acct" aria-label="Account: ${P[WHO].n}">${P[WHO].i}</button>
    </header>`;
  }
  function statusBar(state = "Connected") {
    return `<footer class="m-status">
      <span class="it fg">${mk("nats", "sm")}NATS · edge-nats</span><span class="it"><span class="dot${state === "Connected" ? "" : " off"}"></span>${t(state)}</span>
      <span class="it">NATS 2.12.15 · JetStream</span>
      <span class="flex"></span>
      <span class="it">${ic("person")}${P[WHO].n} · ${ROLE[WHO]}</span>
      <span class="it">${ic("server")}https://console.example.org</span>
      <span class="it">${ic("options")}<span data-density-label></span></span>
      <span class="it">${ic("window")}<span data-theme-label></span></span>
      <span class="it">Mightyconsole 0.1.0</span>
    </footer>`;
  }
  const ROLE_LOCK = {
    write: "Needs nats.write on edge-nats. Your role there, viewer, only reads.",
    destroy: "Needs nats.destroy on edge-nats. Your role there, operator, reads and writes but does not delete.",
  };
  const opChk = (label, on, dis) => `<span class="check${dis ? " dis" : ""}" role="checkbox" aria-checked="${on}"><span class="box${on ? " on" : ""}">${on ? ic("checkmark") : ""}</span>${label}</span>`;
  const opSw = (label, on, dis) => `<span class="swt${on ? " on" : ""}${dis ? " dis" : ""}" role="switch" aria-checked="${on}"><span class="k"></span>${label}</span>`;
  // A field NATS cannot change on an existing object. The reason is on the lock (one line at the top of the form says what the locks mean); a reason of its own shows under the field.
  const roField = (label, val, why, mono = false, own = "") => field(label, `<div class="in val op-ro${mono ? " mono" : ""}" aria-readonly="true" title="${at(why)}"><span class="t">${val}</span>${ic("lock-closed", "sm")}</div>`, own);
  // A field the person changed: the new value, and what it was.
  const chgField = (label, val, was, hint = "", mono = true) => field(label, `<div class="in val op-chg${mono ? " mono" : ""}"><span class="t">${val}</span><span class="was">${t("was {v}", { v: was })}</span></div>`, hint);
  const errField = (label, val, err, mono = true) => `<div class="field"><label>${label}</label><div class="in val bad${mono ? " mono" : ""}"><span class="t">${val}</span></div><span class="err">${ic("error-circle", "sm")}<span>${err}</span></span></div>`;
  const lockBtn = (icon, label, why) => `<button class="b dis" aria-disabled="true" title="${at(why)}">${ic(icon)}${label}</button>`;
  const auditNote = (who = P.bob.n) => `<span class="note l">${ic("history")}${t("Recorded in the audit log as {u}", { u: who })}</span>`;
  // The destroy confirmation of the security mockup (DOC-25): where it acts, what happens, the typed name when the spec asks for it.
  const destroyBlock = (deletes) => `<dl class="dl"><dt>${t("Tool")}</dt><dd>${mk("nats", "sm")} NATS</dd><dt>${t("Profile")}</dt><dd><b>edge-nats</b> ${bdg("neu sm", t("shared"))}</dd><dt>${t("Server")}</dt><dd class="mono">nats://nats-2.edge.example:4222</dd><dt>${t("Account")}</dt><dd><span class="mono">ORDERS_ACCT</span> · user <span class="mono">console-svc</span></dd><dt>${t("Acts on")}</dt><dd>${deletes}</dd></dl>`;
  // Frames whose tabs are not a consumer's: the same shell with other tabs open.
  const frameTabs = ({ tabs, page, overlay = "", tree = true, sel }) =>
    `<div class="mc" data-frame lang="${LANG}">${titleArea(tabs)}<div class="m-body">${rail()}${tree ? pane(sel) : ""}${content(page)}</div>${statusBar()}${overlay}</div>`;
