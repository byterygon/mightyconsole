
  // ---------- Sidebar: Personal, each workspace, Shared; each person's own folders ----------
  function rowPad(d) { return `padding-inline-start: calc(var(--by-space-inline-sm) + ${d} * var(--by-space-4))`; }
  function conn(d, name, o = {}) {
    const st = o.status ?? "off";
    const pd = `<span class="pd${st === "failed" ? " bad" : st === "off" ? " off" : ""}"></span>`;
    return `<div class="m-row${o.sel ? " sel" : ""}${o.lifted ? " lifted" : ""}${o.ghosted ? " ghosted" : ""}${o.hov ? " hov" : ""}" role="treeitem" draggable="true" data-conn="${name}" style="${rowPad(d)}${o.style ?? ""}">${o.open ? ic("chevron-down", "chev") : '<span class="sp"></span>'}<span class="markbox">${mk(o.tool ?? "nats", "sm")}${pd}</span><span>${name}</span>${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div>`;
  }
  const res = (d, label, icon, meta = "", s = false) => `<div class="m-row${s ? " sel" : ""}" role="treeitem" style="${rowPad(d)}"><span class="sp"></span>${ic(icon, "ri")}<span>${label}</span>${meta ? `<span class="meta">${meta}</span>` : ""}</div>`;
  function fold(d, name, inner, o = {}) {
    const label = o.ren ? `<span class="ren">${o.ren}<span class="caret"></span></span>` : `<span>${name}</span>`;
    return `<div class="foldbox"><div class="m-row fold${o.drop ? " drop" : ""}" role="treeitem" data-fold="${name}" style="${rowPad(d)}">${ic("chevron-down", "chev")}${ic("folder-open", "ri")}${label}${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div><div class="foldbody">${inner}</div></div>`;
  }
  function sec(name, o, body) {
    const a = [];
    if (o.manage) a.push(`<button class="b ib" aria-label="${name} settings" title="Workspace settings">${ic("settings", "sm")}</button>`);
    if (o.view) a.push(`<button class="b ib ghost" aria-label="About ${name}" title="Workspace settings (read-only)">${ic("info", "sm")}</button>`);
    a.push(`<button class="b ib ghost" aria-label="New folder in ${name}" title="New folder (yours only)">${ic("folder", "sm")}</button>`);
    return `<div class="secbox" data-sec="${name}"><div class="sec${o.hov ? " hov" : ""}" data-collapse role="button" aria-expanded="true">${ic("chevron-down", "chev")}${o.ws ? wsIcon() : ic(o.icon, "sm")}<span class="nm">${name}</span><span class="n">${o.n}</span><span class="acts">${a.join("")}</span></div><div class="secbody">${body}</div></div>`;
  }
  function pane(tool, sub, tree, extra = "") {
    return `<aside class="m-pane layer anchor" aria-label="${byId(tool).label} connections">
      <div class="m-pane-head"><div class="tt"><div class="t">${byId(tool).label}</div><div class="s">${sub}</div></div>
        <button class="b ib" aria-label="Import">${ic("arrow-import")}</button><button class="b ib" aria-label="Add connection">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">Filter</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>${extra}
    </aside>`;
  }
  const natsRes = (d, s = true) => res(d, "Streams", "stream", "4", s) + res(d, "Consumers", "people-queue", "9") + res(d, "KV buckets", "database", "2") + res(d, "Subjects", "list");
  function bobTree(o = {}) {
    const personal = sec("Personal", { icon: "person", n: 2 }, fold(0, "Experiments", conn(1, "dev-nats", { hov: o.hovDev })) + conn(0, "lab-nats", { status: "connected" }));
    const payBody = o.dragging
      ? fold(0, "On call", conn(1, "nats-prod", { status: "connected" }), { drop: true, meta: "Drop to add" }) + conn(0, "nats-replay", { ghosted: true })
      : o.renaming
        ? fold(0, "On call", conn(1, "nats-prod", { status: "connected" }), { ren: "On call (EU)" }) + conn(0, "nats-replay")
        : fold(0, "On call", conn(1, "nats-prod", { status: "connected", open: true }) + natsRes(2, o.selRes !== false)) + conn(0, "nats-replay");
    const payments = sec("payments", { ws: true, n: 2, manage: true, hov: o.hovPay }, payBody);
    const support = sec("support", { ws: true, n: 1, view: true }, conn(0, "support-nats"));
    const shared = sec("Shared", { icon: "globe", n: 1 }, conn(0, "nats-staging", { status: "connected" }));
    return personal + payments + support + shared;
  }
  const bobPane = (o = {}) => pane("nats", "6 connections · 2 connected", bobTree(o), o.extra ?? "");
  const carolTree = (o = {}) => sec("Personal", { icon: "person", n: 1 }, conn(0, "carol-dev")) +
    sec("payments", { ws: true, n: 2, view: true, hov: o.hov }, conn(0, "nats-prod", { status: "connected", open: true }) + natsRes(1) + conn(0, "nats-replay")) +
    sec("Shared", { icon: "globe", n: 1 }, conn(0, "nats-staging"));
