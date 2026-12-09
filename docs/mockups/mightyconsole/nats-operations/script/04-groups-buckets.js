  // ---------- TSK-258 priority groups and Unpin; TSK-256 (KV TTL) and TSK-261 Key-Value and Object Store buckets ----------
  // workers: a pull consumer with the pinned-client policy, so one reader takes the group's messages at a time.
  CONSUMERS.push({ ...CON("search-index"), name: "workers", kind: "pull", pending: 640, ackPending: 22, waiting: 1, filter: ["orders.jobs.>"], inFilter: 58210, created: "5 days",
    delivered: { s: 2326580, c: 57540, ago: "1 s" }, floor: { s: 2326561, c: 57518, ago: "1 s" },
    mon: { level: "ok", ackRate: 21.4, drain: "30 s", dead: 0, series: series(600, 0, 50, 12), findings: [] } });
  HEALTH.workers = ["ok", "Keeping up", "the work left clears in about 30 s at this rate."];

  // The groups under the bar: who holds the pin of each group, since when, and Unpin (Open question 149).
  function groupsBlock(o = {}) {
    const row = (g, pinned, since) => `<div class="op-grp"><span class="mono"><b>${g}</b></span>${pinned ? `<span>${t("pinned to client {id}", { id: `<span class="mono">${pinned}</span>` })}</span><span class="muted">${t("since {t}", { t: since })}</span><span class="flex"></span>${o.viewer ? lockBtn("dismiss-circle", t("Unpin…"), t(ROLE_LOCK.write)) : `<button class="b sm">${ic("dismiss-circle", "sm")}${t("Unpin…")}</button>`}` : `<span class="muted">${t("nobody pinned: the next pull of the group gets the pin")}</span><span class="flex"></span>`}</div>`;
    return `<section class="op-groups"><h3>${t("Priority groups")} <span class="op-new">${t("new")}</span><span class="muted">${t("pinned client · pin timeout {t}", { t: "2 min" })}</span>${inf(t("One client of each group gets its messages; the others wait. A pinned client that stops pulling for the pin timeout loses the pin, and the next pull takes it."))}</h3>
      ${row("jobs", "wUF7y346yOywktgABKPSWI", "10:41:03")}${row("batch", "", "")}</section>`;
  }
  const workersPage = (o = {}) => infoPage("workers", o).replace('<section class="cx-set">', `${groupsBlock(o)}<section class="cx-set">`);
  const unpinDlg = () => `<div class="scrim"></div><div class="dlg" role="dialog" aria-label="${at(t("Unpin group jobs of workers?"))}">
      <h2 class="dt">${t("Unpin group jobs of workers?")}</h2>
      <p class="dd">${t("Client {id} loses the pin. Nobody is pinned until the next pull of the group, which takes it: possibly the same client.", { id: '<span class="mono">wUF7y346…</span>' })}</p>
      <div class="df">${auditNote()}<button class="b">${t("Cancel")}</button><button class="b primary">${t("Unpin")}</button></div></div>`;
  // The consumer form's Priority groups section (pull only; the server refuses it on push with 10178).
  const groupsSheet = (o = {}) => `<div class="scrim"></div><aside class="drw op-drw" role="dialog" aria-label="${at(t("Edit consumer {c}", { c: "workers" }))}">
      <div class="sheet-h"><div style="flex: 1"><h2>${t("Edit consumer {c}", { c: "workers" })}</h2><p>${t("of {s} on {p}", { s: "<b>ORDERS</b>", p: "edge-nats" })} · ${t("scrolled to Priority groups")}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b"><div class="fsec"><h3 class="fsec-t">${t("Priority groups")} <span class="op-new">${t("new")}</span><span class="d">${t("Pull consumers only")}</span></h3>
        <div class="stack">${opt("pp", t("None"), t("Every pull gets messages as today."))}${opt("pp", t("Overflow"), t("A pull can ask to get messages only when many wait (min pending, min ack pending): extra readers help only under load."))}${opt("pp", t("Pinned client"), t("One client of each group gets the messages; the others wait until it stops pulling for the pin timeout."), { sel: true })}</div>
        <div class="fgrid">${field(t("Groups"), `<div class="tagset in val" style="height: auto; min-height: var(--by-size-control-md)"><span class="tag mono">jobs${ic("dismiss")}</span><span class="tag mono">batch${ic("dismiss")}</span><span class="muted">${t("Add a group")}</span></div>`, t("Readers name their group in each pull."))}${field(t("Pin timeout"), input("2m", "mono"), t("A pinned client silent this long loses the pin."))}</div>
        <p class="op-lockline">${ic("info", "sm")}${t("Policy and groups can change on an existing consumer (checked in the lab). For a push consumer this section is off: NATS refuses priority groups on push (10178).")}</p></div></div>
      <div class="sheet-f"><span class="muted">${t("1 change")}</span><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary">${t("Save changes")}</button></div></aside>`;

  // ---------- Buckets: the pane opened on Key-Value and Object Store ----------
  function paneB(sel) {
    const tree = [
      prow(0, "edge-nats", { chev: "open", mark: true }),
      prow(1, t("Monitor"), { icon: "board", dot: "crit" }),
      prow(1, t("Server"), { icon: "server" }),
      prow(1, t("Subjects"), { chev: "closed", icon: "tag" }),
      prow(1, t("Streams"), { chev: "closed", icon: "database", meta: "10" }),
      prow(1, t("Key-Value"), { chev: "open", icon: "braces", meta: "2" }),
      prow(2, "flags", { icon: "braces", sel: sel === "flags" }),
      prow(2, "sessions", { icon: "braces", sel: sel === "sessions" }),
      prow(1, t("Object Store"), { chev: "open", icon: "box", meta: "2" }),
      prow(2, "docs", { icon: "box", sel: sel === "docs" }),
      prow(2, "assets", { icon: "box", sel: sel === "assets" }),
      prow(1, t("Services"), { icon: "plug-connected" }),
    ].join("");
    return `<aside class="m-pane layer anchor" aria-label="${t("NATS connections")}">
      <div class="m-pane-head"><div class="tt"><div class="t">NATS</div><div class="s">${t("{n} connections · {c} connected", { n: 2, c: 1 })}</div></div>
        <button class="b ib" aria-label="${t("Import")}">${ic("arrow-import")}</button><button class="b ib" aria-label="${t("Add connection")}">${ic("add")}</button></div>
      <div class="m-pane-search"><div class="in">${ic("filter")}<span class="t">${t("Filter")}</span></div></div>
      <div class="m-tree" role="tree">${tree}</div>
    </aside>`;
  }
  const frameB = (sel, page, overlay = "") => `<div class="mc" data-frame lang="${LANG}">${titleArea([{ title: "ORDERS" }, { title: sel, sel: true }])}<div class="m-body">${rail()}${paneB(sel)}${content(page)}</div>${statusBar()}${overlay}</div>`;

  // A KV bucket's tab: its keys, the selected key's revisions.
  function kvPage(b) {
    const ttlOn = b === "sessions";
    const keys = ttlOn ? [["u-1042", 3, "put", "0 s", "29 min"], ["u-1039", 1, "put", "4 min", "26 min"], ["u-1001", 2, "put", "12 min", "18 min"]] : [["checkout.v2", 4, "put", "2 h", ""], ["search.beta", 2, "put", "1 d", ""], ["banner", 7, "put", "3 d", ""]];
    const rows = keys.map(([k, r, op, ago, left], i) => `<tr class="${i === 0 ? "sel" : ""}"><td class="mono">${k}</td><td class="r">${r}</td><td>${op}</td><td>${t("{a} ago", { a: du(ago.replace(" d", " days")) })}</td>${ttlOn ? `<td>${t("in {d}", { d: du(left) })}</td>` : ""}</tr>`).join("");
    const head = [t("Key"), t("Revision"), t("Operation"), t("Updated"), ...(ttlOn ? [t("Expires")] : [])];
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">${b}${bdg("neu", ttlOn ? t("history {n} · per-key TTL", { n: 1 }) : t("history {n}", { n: 5 }))}</h2><p class="pg-sub">${t("Key-Value bucket · {k} keys · {s}", { k: ttlOn ? 3 : 3, s: ttlOn ? "4 KiB" : "2 KiB" })}</p></div>
      <div class="pg-actions"><button class="b primary">${ic("add")}${t("Put key")}</button><button class="b">${ic("edit")}${t("Edit bucket…")}</button><button class="b ib" aria-label="${t("More actions")}">${ic("more-horizontal")}</button></div></div>
      <div class="op-tbl">${tsm(head, [rows], t("Keys"))}</div></div>`;
  }
  // Put with a TTL (Open question 144): only on a bucket with per-key TTL; elsewhere the field is off with the reason.
  const putSheet = (b) => {
    const ttlOn = b === "sessions";
    const ttl = ttlOn
      ? field(`${t("Delete after (TTL)")} <span class="op-new">${t("new")}</span>`, `<div class="op-ttl">${input("30m", "mono")}${tg([t("A time"), t("Never")], t("A time"))}</div>`, t("At least 1 s. When it passes, the key reads as deleted and a delete marker stays for {m}.", { m: "10 min" }))
      : `<div class="field"><label>${t("Delete after (TTL)")} <span class="op-new">${t("new")}</span></label><div class="in op-ro"><span class="t muted">${t("Off for this bucket")}</span>${ic("lock-closed", "sm")}</div><span class="hint">${t("{b} does not allow a TTL per key: NATS would refuse it. Edit bucket can turn it on, and it cannot be turned off again.", { b: "flags" })} <a class="cx-link" href="#">${t("Edit bucket…")}</a></span></div>`;
    return `<div class="scrim"></div><aside class="drw" role="dialog" style="width: 640px" aria-label="${at(t("Put a key in {b}", { b }))}">
      <div class="sheet-h"><div style="flex: 1"><h2>${t("Put a key in {b}", { b })}</h2><p>${t("edge-nats · a new revision of the key")}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b">${field(t("Key"), `<div class="in val mono focus"><span class="t">${ttlOn ? "u-1050" : "checkout.v3"}</span></div>`)}
        <div class="field"><label>${t("Value")} <span class="muted" style="font-weight: 400">JSON</span></label><pre class="op-code">${ttlOn ? '{\n  "user": "u-1050",\n  "cart": ["sku-221", "sku-907"]\n}' : '{\n  "enabled": true,\n  "percent": 10\n}'}</pre></div>
        ${ttl}
        ${field(t("Only if at revision"), tg([t("Any"), t("Only if at revision")], t("Any")))}</div>
      <div class="sheet-f"><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary">${t("Put")}</button></div></aside>`;
  };
  // Edit a bucket (Open question 150): what the server can change; storage read only; per-key TTL one way.
  const bucketSheet = () => `<div class="scrim"></div><aside class="drw op-drw" role="dialog" aria-label="${at(t("Edit bucket {b}", { b: "flags" }))}">
      <div class="sheet-h"><div style="flex: 1"><h2>${t("Edit bucket {b}", { b: "flags" })}</h2><p>${t("Key-Value on {p}", { p: "edge-nats" })}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div>
      <div class="sheet-b"><p class="op-lockline">${ic("lock-closed", "sm")}${t("NATS cannot change the fields with a lock on an existing bucket.")}</p>
        <div class="fgrid">${field(t("Description"), input(t("Feature flags of the web shop")))}${roField(t("Storage"), "file", t("NATS refuses to change the storage of a bucket."))}
          ${chgField(t("History"), "10", "5", t("Revisions kept per key, 1 to 64."))}${field(t("TTL"), input("", "mono", t("None")), t("Keys older than this go, such as 24h."))}
          ${field(t("Max bytes"), input("64 MiB", "mono"))}${field(t("Max value size"), input("1 MiB", "mono"))}
          ${field(t("Replicas"), input("3", "mono"), t("1 to the cluster's size; the data is copied in the background."))}</div>
        <div class="fsec"><h3 class="fsec-t">${t("Per-key TTL")} <span class="op-new">${t("new")}</span></h3>
          <div class="field"><label>${opSw(t("Allow a TTL on each key"), true)}</label>${al("warn", "warning", t("Once on, it cannot be turned off"), t("Put then offers a TTL. When a key expires a delete marker stays, so watchers see the delete."))}</div>
          <div class="fgrid">${field(t("Delete marker kept for"), input("10m", "mono"), t("At least 1 s."))}</div></div></div>
      <div class="sheet-f"><span class="muted">${t("{n} changes", { n: 3 })}</span><span class="flex"></span><button class="b">${t("Cancel")}</button><button class="b primary">${t("Save changes")}</button></div></aside>`;

  // The Object Store tab: objects, links, the selected object's metadata, Watch. o.watch: the live list; o.sealed.
  function objPage(o = {}) {
    const objs = [["report-2026-q4.pdf", "2.4 MiB", "20 chunks", "3 h", ""], ["latest.pdf", "", "", "1 h", "report-2026-q4.pdf"], ["logo.png", "38 KiB", "1 chunk", "2 d", ""], ["assets", "", "", "5 d", t("bucket {b}", { b: "assets" })]];
    const rows = objs.map(([n, sz, ch, ago, link], i) => `<tr class="${i === 0 ? "sel" : ""}"><td class="mono">${link ? `${ic("link", "sm")} ` : ""}${n}</td><td>${link ? `<span class="muted">→</span> <span class="mono">${link}</span>` : sz}</td><td class="muted">${ch}</td><td>${t("{a} ago", { a: du(ago.replace(" d", " days")) })}</td></tr>`).join("");
    const w = (icon, label, cls = "") => (o.sealed ? `<button class="b dis" title="${at(t("docs is sealed: nothing in it can change."))}">${ic(icon)}${label}</button>` : `<button class="b${cls}">${ic(icon)}${label}</button>`);
    const pane = o.watch
      ? `<aside class="op-obj-pane"><h3>${ic("eye", "sm")}${t("Watching docs")} <span class="op-live">${t("live")}</span></h3><p class="muted">${t("Every put and delete in the bucket as it happens, newest first. Kept while the tab is open.")}</p>
          <div class="rlist">${[["10:52:11", "put", "report-2026-q4.pdf", "2.4 MiB"], ["10:51:40", "delete", "draft.txt", ""], ["10:49:02", "put", "latest.pdf", t("link")], ["10:47:55", "meta", "logo.png", t("description")]].map(([tm, op, n, x]) => `<div><span class="muted mono">${tm}</span>${bdg(op === "delete" ? "warn sm" : "neu sm", t(op))}<span class="mono">${n}</span><span class="flex"></span><span class="muted">${x}</span></div>`).join("")}</div>
          <button class="b sm" style="align-self: flex-start">${ic("stop", "sm")}${t("Stop watching")}</button></aside>`
      : `<aside class="op-obj-pane"><h3>report-2026-q4.pdf</h3><p class="muted">${t("{s} · {c} · modified {a} ago", { s: "2.4 MiB", c: t("20 chunks"), a: du("3 h") })}</p>
          <div class="fsec"><h3 class="fsec-t">${t("Metadata")} <span class="op-new">${t("new: editable")}</span></h3>
            ${field(t("Name"), o.sealed ? `<div class="in val op-ro mono"><span class="t">report-2026-q4.pdf</span>${ic("lock-closed", "sm")}</div>` : input("report-2026-q4.pdf", "mono"), t("Renaming keeps the data; a name already used is refused."))}
            ${field(t("Description"), input(t("Quarterly report, final")))}
            <div class="field"><label>${t("Headers")}</label><div class="op-meta">${[["Content-Type", "application/pdf"], ["X-Owner", "finance"]].map(([k, v]) => `<div class="in val mono"><span class="t">${k}</span></div><div class="in val mono"><span class="t">${v}</span></div><button class="b ib sm" aria-label="${t("Remove")}">${ic("dismiss", "sm")}</button>`).join("")}</div></div>
            <div style="display: flex; gap: var(--by-space-inline-sm)">${w("save", t("Save metadata"), " primary")}${w("link", t("Add a link to it…"))}</div></div></aside>`;
    const badge = o.sealed ? bdg("warn", t("sealed")) : "";
    return `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">docs${bdg("neu", t("Object Store"))}${badge}</h2><p class="pg-sub">${t("{n} objects and {l} links · {s} · TTL {t}", { n: 2, l: 2, s: "2.5 MiB", t: "90 d" })}</p></div>
      <div class="pg-actions">${w("arrow-upload", t("Upload"), " primary")}${o.sealed ? "" : `<button class="b${o.watch ? " on" : ""}">${ic("eye")}${t("Watch")}</button>`}${w("edit", t("Edit bucket…"))}<button class="b ib" aria-label="${t("More actions")}">${ic("more-horizontal")}</button></div></div>
      ${o.sealed ? `<div style="padding: 0 var(--by-space-inset-lg)">${al("warn", "lock-closed", t("Sealed: objects can be read and downloaded, nothing can change"), t("Put, delete and metadata are refused. The bucket's TTL of 90 d still applies, so objects still age out; the store can still be deleted."))}</div>` : ""}
      <div class="op-obj"><div class="op-tbl">${tsm([t("Name"), t("Size"), t("Chunks"), t("Modified")], [rows], t("Objects"))}</div>${pane}</div></div>`;
  }
  // Add a link: to an object, or to a whole bucket; a link is an entry that points, Get follows it.
  const linkDlg = () => `<div class="scrim"></div><div class="dlg wide" role="dialog" aria-label="${at(t("Add a link in docs"))}">
      <h2 class="dt">${t("Add a link in docs")}</h2><p class="dd">${t("A link is an entry that points to an object or a bucket; Get and Download follow it. Nothing is copied.")}</p>
      ${field(t("Link name"), `<div class="in val mono focus"><span class="t">latest.pdf<span class="caret"></span></span></div>`)}
      <div class="field"><label>${t("Points to")}</label><div class="stack">
        <span class="radio on" role="radio" aria-checked="true"><span class="rd"></span>${t("An object")}</span><div class="op-pair" style="margin-inline-start: 24px">${sel("docs")}${sel("report-2026-q4.pdf", "mono")}</div>
        <span class="radio" role="radio" aria-checked="false"><span class="rd"></span>${t("A whole bucket")}</span></div></div>
      <div class="df">${auditNote()}<button class="b">${t("Cancel")}</button><button class="b primary">${ic("link")}${t("Add link")}</button></div></div>`;
  // Seal: Destructive and one way (Open question 150), the typed bucket name.
  const sealDlg = () => `<div class="scrim"></div><div class="dlg wide" role="alertdialog" aria-label="${at(t("Seal object store docs on edge-nats?"))}">
      <h2 class="dt">${t("Seal object store docs on edge-nats?")}</h2>
      ${destroyBlock(`<b>docs</b> · ${t("{n} objects", { n: 2 })} · <span class="mono">OBJ_docs</span>`)}
      <div class="stack"><b>${t("What happens")}</b><ul class="op-ul"><li>${t("Objects can still be read and downloaded. Upload, delete, rename and metadata are refused.")}</li><li>${t("It cannot be undone: NATS refuses to unseal (checked in the lab).")}</li><li>${t("The bucket's TTL of 90 d still applies: objects older than that still go. The store can still be deleted.")}</li></ul></div>
      ${field(t("Type {s} to confirm", { s: '<span class="mono">docs</span>' }), `<div class="in val mono focus"><span class="t">docs<span class="caret"></span></span></div>`, t("Exactly as shown."))}
      <div class="df">${auditNote(P.alice.n)}<button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("lock-closed")}${t("Seal docs")}`)}</div></div>`;
