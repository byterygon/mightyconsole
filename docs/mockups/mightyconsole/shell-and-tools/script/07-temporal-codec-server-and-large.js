  // ---------- Temporal: codec server and large payloads ----------
  function codecSheet() {
    const radio = (label, on) => `<span class="check"><span class="box" style="border-radius: var(--by-radius-full)${on ? "; border: 5px solid var(--by-color-accent-bg)" : ""}"></span>${label}</span>`;
    return sheet("Edit connection", "prod-cluster · Temporal", `
      ${fsec("Connection", false, "prod.temporal.internal:7233 · TLS, pinned CA · namespace orders")}
      ${fsec("Authentication", false, "mTLS client certificate · set")}
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}Payload codec<span class="d">decrypt and decompress payloads for display</span></h4>
        <div style="display: flex; gap: var(--by-space-inline-xl)">${radio("None, show payloads as stored", false)}${radio("Codec server", true)}</div>
        <div class="fgrid">
          ${fld("Endpoint", inp("https://codec.internal:8888", { mono: true }), { req: true, full: true, hint: "Mightyconsole calls <span class='mono'>POST /decode</span> and <span class='mono'>/encode</span> on it, in Temporal's codec server format." })}
          ${fld("Authorization header", inp("Bearer ••••••••••••", { mono: true, after: bdg("ok", "Set") }), { hint: "Stored as a secret of this profile." })}
          ${fld("CA certificate", inp("codec-ca.pem · SHA-256 4F:9A:…:C2", { mono: true, after: ic("dismiss", "sm") }), { hint: "No system roots, as for registries (OQ 31)." })}
          ${fld("Per namespace", `<div class="in val mono"><span class="t">payments → https://codec-payments.internal:8888</span>${ic("add", "sm")}</div>`, { full: true, hint: "Other namespaces use the endpoint above." })}
        </div>
        <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm)">${chk("Send the namespace as X-Namespace", true)}${chk("Encode inputs I send (start, signal, schedule, query) with /encode", true)}${chk("If the codec fails, show the stored payload and say why", true)}</div>
        <div class="alert" style="border-color: var(--by-color-status-success-border); background: var(--by-color-status-success-bg)">${ic("checkmark-circle")}<div class="body"><span><b>Codec answered.</b> Decoded 3 of 3 sample payloads from orders in 42 ms: <span class="mono">binary/encrypted</span> → <span class="mono">json/plain</span>.</span><span class="muted">mightyconsole-server makes the call, never the browser: the token stays on the server.</span></div></div>
      </div>
      ${fsec("Limits", false, "timeout 10 s · 100 payloads per call")}`,
      `${ic("save")}Save`, `<button class="b">${ic("plug-connected")}Test codec</button>`);
  }
  function sizeBar(label, size, pct, tone = "accent-bg") {
    return `<div style="display: grid; grid-template-columns: 96px 1fr 104px; gap: var(--by-space-inline-md); align-items: center">
      <span class="mono" style="overflow: hidden; text-overflow: ellipsis">${label}</span>
      <span style="height: 8px; border-radius: var(--by-radius-full); background: var(--by-color-bg-inset); overflow: hidden"><span style="display: block; height: 100%; width: ${pct}%; background: var(--by-color-${tone}); border-radius: var(--by-radius-full)"></span></span>
      <span class="r muted" style="text-align: end">${size}</span></div>`;
  }
  function treeRow(depth, open, key, type, size, extra = "", sel = false) {
    return `<div class="m-row${sel ? " sel" : ""}" style="padding-inline-start: calc(var(--by-space-inline-sm) + ${depth} * var(--by-space-5)); height: var(--by-size-control-sm)">${open === null ? '<span class="sp"></span>' : ic(open ? "chevron-down" : "chevron-right", "chev")}<span class="mono" style="color: var(--by-syntax-identifier)">${key}</span><span class="mono muted">${type}</span>${extra}<span class="meta mono">${size}</span></div>`;
  }
  function temporalPayload() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">inventory-sync ${cp("Copy workflow ID")} ${bdg("info", "Running")}</h2><p class="pg-sub">InventorySync · task queue <b>inventory</b> · started 18 Nov 2026, 10:30:00 · running for 24m 11s</p></div>
        <div class="pg-actions"><button class="b">${ic("send")}Signal</button><button class="b">${ic("code")}Query</button><button class="b ib" aria-label="More actions">${ic("more-horizontal")}</button></div>
      </div>
      <dl class="facts">
        <div><dt>Run ID</dt><dd><span class="idcell"><span class="mono">9c1f7d40-2b6e-4f1a-8d03-b7e5c2a9f164</span>${cp("Copy run ID")}</span></dd></div>
        <div><dt>History</dt><dd>1,402 events</dd></div>
        <div><dt>History size</dt><dd>18.4 MiB of 50 MiB ${bdg("warn", "Over 10 MiB")}</dd></div>
        <div><dt>Payload codec</dt><dd>${bdg("ok", "codec.internal")}</dd></div>
      </dl>
      ${`<div class="stabs" role="tablist">${[["Timeline"], ["History", "1,402"], ["Input and result"], ["Pending", "0"], ["Queries"], ["Stack trace"]].map(([t, n]) => `<span class="stab${t === "Input and result" ? " sel" : ""}">${t}${n ? ` <span class="n">${n}</span>` : ""}</span>`).join("")}</div>`}
      <div class="split">
        <div class="main">
          <div class="sub-bar" style="flex-wrap: wrap; row-gap: var(--by-space-stack-sm)">
            <span class="sec-t">Input · argument 1 of 1</span>
            ${bdg("warn", "1.62 MiB, near the 2 MiB limit")}
            <span class="chain"><span class="mono muted">binary/encrypted</span>${ic("arrow-right", "sm")}<span>codec, 38 ms</span>${ic("arrow-right", "sm")}<span class="mono">json/plain</span></span>
            <span class="flex"></span>
            <span class="segb" role="group" aria-label="View"><span class="sel">Tree</span><span>Text</span><span>Stored bytes</span></span>
          </div>
          <div class="sub-bar">
            <div class="in val mono focus" style="flex: 1; height: var(--by-size-control-sm)">${ic("code-text", "sm")}<span class="t"><span class="q-attr">.items</span> <span class="q-op">|</span> map(select(<span class="q-attr">.qty</span> <span class="q-op">==</span> <span class="n" style="color: var(--by-syntax-number)">0</span>)) <span class="q-op">|</span> length</span></div>
            <button class="b sm primary">${ic("play", "sm")}Run jq</button>
            <span class="mono">→ <b>312</b></span><span class="muted" style="font-size: var(--by-text-caption-1-size)">on the server, 64 ms</span>
            <span class="vsep"></span>
            <button class="b subtle sm">${ic("arrow-download", "sm")}Decoded JSON</button>
            <button class="b subtle sm">${ic("arrow-download", "sm")}Stored bytes</button>
          </div>
          <div class="m-tree" style="padding: var(--by-space-stack-sm) var(--by-space-inset-sm); gap: 0">
            ${treeRow(0, true, "input[0]", "object · 4 keys", "1.62 MiB")}
            ${treeRow(1, false, "warehouseIds", "array[2]", "34 B")}
            ${treeRow(1, true, "items", "array[12,480]", "1.58 MiB", ` <span class="muted" style="font-size: var(--by-text-caption-1-size)">showing 1–5, each about 132 B</span>`)}
            ${treeRow(2, false, "[0]", '{ "sku": "A-1009", "qty": 4, "bin": "BER-1/14/3", … }', "131 B")}
            ${treeRow(2, false, "[1]", '{ "sku": "A-1010", "qty": 0, "bin": "BER-1/14/4", … }', "131 B", "", true)}
            ${treeRow(2, false, "[2]", '{ "sku": "A-1011", "qty": 17, "bin": "HAM-2/02/1", … }', "133 B")}
            ${treeRow(2, false, "[3]", '{ "sku": "B-0042", "qty": 0, "bin": "HAM-2/07/9", … }', "131 B")}
            ${treeRow(2, false, "[4]", '{ "sku": "B-0043", "qty": 2, "bin": "HAM-2/07/10", … }', "134 B")}
            <div class="m-row" style="padding-inline-start: calc(var(--by-space-inline-sm) + 2 * var(--by-space-5) + var(--by-size-icon-md)); height: var(--by-size-control-sm)"><span class="lnk" style="color: var(--by-color-fg-link)">Load 50 more</span><span class="muted">· Go to index</span></div>
            ${treeRow(1, null, "snapshotAt", '"2026-11-18T10:29:58Z"', "22 B")}
            ${treeRow(1, false, "debug", "object · 3 keys", "41.2 KiB")}
            ${treeRow(0, false, "result", "not yet, the workflow is running", "")}
          </div>
          <div class="pg-foot"><span>Selected</span><span class="mono" style="color: var(--by-color-fg-default)">.items[1]</span>${cp("Copy path", true)}<span class="vsep"></span><span>Nodes load from the server as you expand them; the browser holds only what is open.</span></div>
        </div>
        <aside class="side" style="width: 400px" aria-label="Payload size">
          <div class="side-head"><h3 class="sec-t">What makes it big</h3><p class="pg-sub">Top-level keys of input[0], by encoded size</p></div>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm)">
            ${sizeBar("items", "1.58 MiB", 97)}
            ${sizeBar("debug", "41.2 KiB", 2.5)}
            ${sizeBar("warehouseIds", "34 B", 0.5)}
            ${sizeBar("snapshotAt", "22 B", 0.5)}
          </div>
          <p class="pg-sub" style="white-space: normal">items: 12,480 entries, about 132 B each. In items, <span class="mono">history</span> takes 61% of each entry.</p>
          <div class="side-head"><h3 class="sec-t">Temporal's limits</h3><p class="pg-sub">Defaults; a cluster can change them</p></div>
          <div style="display: flex; flex-direction: column; gap: var(--by-space-stack-sm)">
            ${sizeBar("Payload", "1.62 / 2 MiB", 81, "status-warning-solid")}
            ${sizeBar("History", "18.4 / 50 MiB", 37, "status-warning-solid")}
            ${sizeBar("Events", "1,402 / 51,200", 3, "status-success-solid")}
          </div>
          <p class="pg-sub" style="white-space: normal">A payload over 2 MiB fails the workflow task. Over 512 KiB the server logs a warning.</p>
          <div class="side-head"><h3 class="sec-t">Largest payloads in this run</h3></div>
          <dl class="kv"><dt class="mono">event 1</dt><dd>input · 1.62 MiB</dd><dt class="mono">event 1,388</dt><dd>activity result · 980 KiB</dd><dt class="mono">event 1,240</dt><dd>signal · 412 KiB</dd></dl>
        </aside>
      </div>
    </div>`;
  }

