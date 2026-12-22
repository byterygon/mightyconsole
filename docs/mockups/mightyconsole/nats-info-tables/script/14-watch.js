
  // ---------- 4 · Key-Value and Object Store: the contents and Watch are two tabs in both (KvTab.tsx, ObjectTab.tsx) ----------
  function bucketHead(k, name, o = {}) {
    const kv = k === "kv";
    const sub = o.fail && !o.stale ? "edge-nats" : ["edge-nats", ...(kv ? [t("{n} entries", { n: o.none ? 0 : o.long ? nf(98412004) : 118 }), t("history {n}", { n: 5 }), t("no TTL"), t("file, 3 replicas"), o.none ? "0 B" : "48 KiB"] : [t("{n} objects ({s})", { n: o.none ? 0 : 4, s: o.none ? "0 B" : num(2.5, "MiB", 1) }), t("TTL {d}", { d: agoU("90 days") }), t("file, 3 replicas")])].join(" · ");
    const primary = (o.none || o.fail) && !o.watch ? "" : kv ? btn("add", t("Put key"), "primary") : btn("arrow-upload", t("Upload"), "primary");
    return phead({ title: name, copy: t(kv ? "Copy bucket name" : "Copy object store name"), badges: bdg("neu", kv ? "KV" : t("Object Store")), sub, actions: `${kv ? "" : auto()}${refresh()}${btn("edit", t(kv ? "Edit bucket…" : "Edit object store…"))}${more(name)}${primary}` });
  }
  const bucketTabs = (k, on, n) => tabs([k === "kv" ? ["list", "Keys"] : ["list", "Objects", n], ["watch", "Watch"]], on);

  // One Watch for both: the source row (what to watch, what first, the codec, the run button), the filter row, the entries.
  const KV_LOG = [["checkout.v2", 412, "put", "json", '{"enabled":true,"percent":25}'], ["banner", 411, "delete", "none", ""], ["search.beta", 410, "put", "json", '{"enabled":true,"percent":10}'], ["checkout.v2", 409, "put", "json", '{"enabled":true,"percent":10}'], ["checkout.v1", 408, "purge", "none", ""], ["limits.api", 407, "put", "text", "1200"]];
  const OBJ_LOG = [["report-2026-q4.pdf", 88, "put", "json", '{"size":2516582,"chunks":20,"digest":"SHA-256=9f2c…"}'], ["draft.txt", 87, "delete", "json", '{"deleted":true}'], ["latest.pdf", 86, "put", "json", '{"link":{"bucket":"docs","name":"report-2026-q4.pdf"}}'], ["logo.png", 85, "put", "json", '{"size":38912,"chunks":1,"description":"Web shop logo"}']];
  function watchTab(k, o = {}) {
    const kv = k === "kv", name = o.long ? LONG : kv ? "flags" : "docs";
    const log = o.idle ? [] : o.long ? [[`${LONG}/reports/2026/q4/eu-west-1/final-signed-version.pdf`, 98412004507, "put", "json", `{"size":1293942095872,"chunks":9874231,"description":"${"Quarterly report for the eu-west-1 production replica, signed. ".repeat(3)}"}`], ...OBJ_LOG] : kv ? KV_LOG : OBJ_LOG;
    const live = !o.idle && !o.fail;
    const src = `<div class="nt-src">${kv ? `<div class="field"><label>${t("Keys")}</label><div class="in val mono${live ? " dis" : ""}" style="width: 180px"><span class="t">&gt;</span></div></div>` : ""}${sw(t(kv ? "History first" : "Current objects first"), !kv && !o.idle)}<div class="field"><label>${t("Value codec")}</label><div class="in val" style="width: 150px"><span class="t">${t("Auto")}</span>${ic("chevron-down", "sm")}</div></div><span class="flex"></span>${live ? `<button class="b nsm">${ic("pause")}${t("Pause")}</button><button class="b nsm">${ic("stop")}${t("Stop")}</button>` : `<button class="b nsm${o.idle ? "" : ""}">${ic("play")}${t("Watch")}</button>`}</div>`;
    const flt = `<div class="nt-flt"><div class="in" style="flex: 1"><span class="t">${t("Text in payload")}</span></div><div class="in mono" style="flex: 1"><span class="t">${t("jq, such as .value.total > 100").replace(">", "&gt;")}</span></div><button class="b nsm subtle">${t("More filters")}${ic("chevron-down", "sm")}</button></div>`;
    const wk = narrow() ? [260, 110, 80, 80, 0] : [420, 160, 110, 110, 0];
    const op = (x) => bdg(x === "put" ? "neu sm" : "bad sm", x);
    const table = tbl(t("entries"), [[kv ? t("Key") : t("Name"), wk[0]], [t("Revision"), wk[1], "r"], ["Op", wk[2]], [t("Codec"), wk[3]], [t("Value"), wk[4]]], log.map(([key, rev, o2, codec, v], i) => `<tr class="${i === 0 && o.sel ? "sel" : ""}">${td(`<span class="mono">${key}</span>`, "", key)}${td(nf(rev), "r")}${td(op(o2))}${td(codec === "none" ? '<span class="muted">—</span>' : codec)}${td(`<span class="mono">${v}</span>`, "", v)}</tr>`), "sm");
    const body = o.idle ? empty("eye", t("No entries yet"), t("Press Watch to see each put and delete as it happens.")) : `<div class="nt-fill">${o.fail ? `<div class="nt-err" style="padding-block: var(--by-space-inset-sm)">${al("bad", "error-circle", t("The watch stopped"), `<span class="mono" lang="en">nats: connection closed</span> · ${t("The {n} entries below stay.", { n: log.length })}`, `<button class="b primary nsm">${t("Try again")}</button>`)}</div>` : ""}${table}</div>`;
    const foot = o.idle ? "" : `<div class="pg-foot"><span>${o.fail ? t("Ended ({r}): scanned {s}, matched {m}", { r: t("stopped"), s: nf(log.length), m: nf(log.length) }) : `${bdg("ok sm", t("Live"))} ${t("scanned {s} · matched {m} · dropped {d}", { s: nf(log.length), m: nf(log.length), d: 0 })}`}</span></div>`;
    return `<div class="pg">${bucketHead(k, name, { ...o, watch: true, none: false })}${bucketTabs(k, "watch", 4)}${src}${flt}<div class="pg-region" style="margin-top: 0; border-top: 0">${body}</div>${foot}</div>`;
  }

  // The contents tab: the list and its detail pane, as today.
  const OBJ_ROWS = [["latest.pdf", "", "", "1 h", "", 1], ["logo.png", "38 KiB", 1, "2 days", "Web shop logo"], ["report-2026-q4.pdf", "2.4 MiB", 20, "3 h", "Quarterly report, final"], ["terms.html", "18 KiB", 1, "12 days", ""]];
  function objectsTab(o = {}) {
    const rows = o.none || o.noMatch ? [] : OBJ_ROWS;
    const bar = o.none ? "" : `<div class="pg-bar">${search(t("Filter by name"), o.noMatch ? "invoice" : "")}</div>`;
    const w = narrow() ? [0, 80, 72, 136] : [0, 130, 110, 150, 170, 300];
    const cols = [[t("Name"), w[0], "", { sorted: "up" }], [t("Size"), w[1], "r"], [t("Chunks"), w[2], "r"], [t("Modified"), w[3]], ...(narrow() ? [] : [[t("Digest"), w[4]], [t("Description"), w[5]]])];
    const list = tbl(t("Objects"), cols, rows.map(([n, sz, ch, ago, d, link]) => `<tr class="${n === "report-2026-q4.pdf" ? "sel" : ""}">${nameCell(n, link ? bdg("info sm", t("link")) : "")}${td(sz || "—", "r")}${td(ch || "—", "r")}${td(agoU2(ago))}${narrow() ? "" : `${td(link ? "—" : `<span class="mono muted">9f2c41d0…</span>`)}${td(d || "—", "muted")}`}</tr>`), "sm");
    const pane = `<aside class="nt-pane"><div class="nt-sh"><h3 class="mono">report-2026-q4.pdf</h3></div><dl class="nt-dl">${[["Size", "2.4 MiB"], ["Chunks", "20"], ["Modified", agoU2("3 h")], ["Digest", "SHA-256=9f2c41d0…"], ["Description", t("Quarterly report, final")]].map(([a, b]) => `<dt>${t(a)}</dt><dd><span class="x">${b}</span></dd>`).join("")}</dl><section class="nt-sec"><h3>${t("Headers")}</h3>${emptyIn("list", t("No headers"))}</section><div>${btn("arrow-download", t("Download"))}</div></aside>`;
    const body = o.none ? empty("box", t("No objects in {b}", { b: "docs" }), "", btn("arrow-upload", t("Upload"), "primary")) : o.noMatch ? noMatch(t("No objects match {f}", { f: "invoice" })) : `<div class="nt-split"><div class="nt-fill">${list}</div>${pane}</div>`;
    return `<div class="pg">${bucketHead("obj", "docs", o)}${bucketTabs("obj", "list", o.none ? 0 : 4)}${bar}<div class="pg-region"${o.none ? ' style="margin-top: 0; border-top: 0"' : ""}>${body}</div></div>`;
  }
  function keysTab(o = {}) {
    const bar = o.none ? "" : `<div class="pg-bar">${search(t("Key or pattern"), o.noMatch ? "payments.>".replace(">", "&gt;") : "")}${sw(t("Show deleted"))}</div>`;
    const body = o.fail ? failed(t("Unable to read {n}", { n: "flags" }), "nats: timeout after 5s on $JS.API.STREAM.INFO.KV_flags", "DeadlineExceeded") : o.none ? empty("key", t("No keys in {b}", { b: "flags" }), "", btn("add", t("Put key"), "primary")) : noMatch(t("No keys match {f}", { f: "payments.&gt;" }));
    return `<div class="pg">${bucketHead("kv", "flags", o)}${o.fail ? "" : bucketTabs("kv", "list")}${o.fail ? "" : bar}<div class="pg-region"${o.none ? ' style="margin-top: 0; border-top: 0"' : ""}>${body}</div></div>`;
  }
