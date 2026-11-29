  // ---------- Sidebar ----------
  function rowPad(d) { return `padding-inline-start: calc(var(--by-space-inline-sm) + ${d} * var(--by-space-4))`; }
  function conn(d, name, o = {}) {
    const st = o.status ?? "off";
    const pd = `<span class="pd${st === "failed" ? " bad" : st === "off" ? " off" : ""}"></span>`;
    return `<div class="m-row${o.sel ? " sel" : ""}${o.lifted ? " lifted" : ""}${o.ghosted ? " ghosted" : ""}" role="treeitem" draggable="true" data-conn="${name}" style="${rowPad(d)}${o.style ?? ""}">${o.open ? ic("chevron-down", "chev") : o.closed ? ic("chevron-right", "chev") : '<span class="sp"></span>'}<span class="markbox">${mk(o.tool ?? "nats", "sm")}${pd}</span><span>${name}</span>${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div>`;
  }
  const res = (d, label, icon, meta = "", s = false) => `<div class="m-row${s ? " sel" : ""}" role="treeitem" style="${rowPad(d)}"><span class="sp"></span>${ic(icon, "ri")}<span>${label}</span>${meta ? `<span class="meta">${meta}</span>` : ""}</div>`;
  function fold(d, name, inner, o = {}) {
    const label = o.ren ? `<span class="ren">${o.ren}<span class="caret"></span></span>` : `<span>${name}</span>`;
    return `<div class="foldbox${o.open === false ? " closed" : ""}"><div class="m-row fold${o.drop ? " drop" : ""}${o.nodrop ? " nodrop" : ""}" role="treeitem" data-fold="${name}" style="${rowPad(d)}">${ic(o.open === false ? "chevron-right" : "chevron-down", "chev")}${ic(o.open === false ? "folder" : "folder-open", "ri")}${label}${o.meta ? `<span class="meta">${o.meta}</span>` : ""}</div><div class="foldbody">${inner}</div></div>`;
  }
  function sec(name, o, body) {
    const acts = [];
    if (o.manage) acts.push(`<button class="b ib" aria-label="Manage ${name}" title="Manage ${name}">${ic("settings", "sm")}</button>`);
    if (o.view) acts.push(`<button class="b ib ghost" aria-label="Open ${name}" title="Open the group's page">${ic("open", "sm")}</button>`);
    acts.push(`<button class="b ib ghost" aria-label="New folder in ${name}" title="New folder (yours only)">${ic("folder", "sm")}</button>`);
    return `<div class="secbox${o.closed ? " closed" : ""}" data-sec="${name}"><div class="sec${o.hov ? " hov" : ""}" data-collapse role="button" aria-expanded="${!o.closed}">${ic("chevron-down", "chev")}${o.icon ? ic(o.icon, "sm") : ""}<span class="nm">${name}</span>${o.kind ? kind(o.kind) : ""}<span class="n">${o.n}</span><span class="acts">${acts.join("")}</span></div><div class="secbody">${body}</div>${o.tip ?? ""}</div>`;
  }
  function pane(tool, sub, tree, extra = "") {
    return `<aside class="m-pane layer anchor" aria-label="${byId(tool).label} connections">
      <div class="m-pane-head"><div class="tt"><div class="t">${byId(tool).label}</div><div class="s">${sub}</div></div>
        <button class="b ib" aria-label="Import">${ic("arrow-import")}</button><button class="b ib" aria-label="Add connection">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">Filter</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>${extra}
    </aside>`;
  }
  const supportRes = (d) => res(d, "Streams", "stream", "4", true) + res(d, "Consumers", "people-queue", "9") + res(d, "KV buckets", "database", "2") + res(d, "Subjects", "list");
  function bobTree(o = {}) {
    const personal = sec("Personal", { icon: "person", n: 2 }, fold(0, "Experiments", conn(1, "dev-nats", {}), {}) + conn(0, "lab-nats", { status: "connected" }));
    const supBody = o.dragging
      ? fold(0, "On call", conn(1, "support-nats", { status: "connected" }) + conn(1, "support-nats-dr"), { drop: true, meta: "Drop to add" }) + conn(0, "orders-replay", { ghosted: true })
      : o.renaming
        ? fold(0, "On call", conn(1, "support-nats", { status: "connected" }) + conn(1, "support-nats-dr"), { ren: "On call (EU)" }) + conn(0, "orders-replay")
        : fold(0, "On call", conn(1, "support-nats", { status: "connected", open: true }) + (o.selConn === false ? supportRes(2).replace(" sel\"", "\"") : supportRes(2)) + conn(1, "support-nats-dr"), {}) + conn(0, "orders-replay");
    const support = sec("support", { icon: "people-queue", kind: "local", n: 3, manage: true, hov: o.hovSupport, tip: o.supportTip ?? "" }, supBody);
    const ops = sec("platform-ops", { icon: "people-queue", kind: "idp", n: 1, view: true }, conn(0, "edge-nats-ops"));
    const shared = sec("Shared", { icon: "globe", n: 2 }, conn(0, "edge-nats", { status: "connected" }) + conn(0, "prod-nats"));
    return personal + support + ops + shared;
  }

