  // ---------- Decoding message values: schemas, mappings, registries, codecs (DOC-21 §5.2, §5.3) ----------
  const tabsCodec = (selTitle) => ["Subscribe orders.>", "ORDERS", "Schemas · edge-nats"].map((t) => ({ tool: "nats", title: t, sel: t === selTitle, live: t === "Subscribe orders.>" }));
  const codecFrame = (selTab, body, overlay = "") => frame("", tabsCodec(selTab), railA("nats") + content(body), "nats", "edge-nats", overlay);
  const kindBadge = (k) => bdg(k === "protobuf" ? "info" : k === "avro" ? "warn" : k === "cbor" ? "ok" : "neu", k);

  const SCHEMAS = [
    ["orders", "protobuf", "3 files", "orders.v1.OrderEvent, orders.v1.Refund +4", "ok", "2"],
    ["payments-desc", "protobuf", "descriptor set (buf image)", "payments.v2.Capture +11", "ok", "1"],
    ["audit", "avro", "audit.avsc", "com.acme.AuditEvent", "ok", "1"],
    ["quote", "jsonschema", "quote.request.json", "—", "ok", "1"],
    ["legacy-orders", "protobuf", "2 files", "—", "2 issues", "0"],
  ];
  const MAPS = [
    ["subject", "orders.>", "value", "protobuf", "orders · orders.v1.OrderEvent", "none", "18,204 · 0 failed"],
    ["subject", "orders.refund.*", "value", "protobuf", "orders · orders.v1.Refund", "none", "212 · 0 failed"],
    ["stream", "PAYMENTS", "value", "protobuf", "payments-desc · payments.v2.Capture", "confluent", "4,880 · 2 failed"],
    ["subject", "audit.>", "value", "avro", "audit · com.acme.AuditEvent", "none", "990 · 0 failed"],
    ["KV bucket", "sessions", "value", "cbor", "— (self-describing)", "none", "312 · 0 failed"],
    ["subject", "svc.pricing.quote", "value", "jsonschema", "quote", "none", "6 · 0 failed"],
  ];
  function schemasLibrary() {
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Schemas and codecs</h2><p class="pg-sub">edge-nats · 5 schemas · 6 mappings · no registry · kept in the profile (exported with it)</p></div>
        <div class="pg-actions"><button class="b">${ic("plug-connected")}Add registry…</button><button class="b">${ic("tag")}Add mapping</button><button class="b primary">${ic("add")}Add schema${ic("chevron-down", "sm")}</button>
        <div class="menu" style="right: var(--by-space-inset-lg); top: 64px; min-width: 300px">
          <div class="mi hi">${ic("code", "sm")}<span>Protobuf (.proto files)</span><span class="d">compiled here</span></div>
          <div class="mi">${ic("box", "sm")}<span>Protobuf descriptor set</span><span class="d">.binpb, .desc, buf image</span></div>
          <div class="mi">${ic("braces", "sm")}<span>Avro (.avsc)</span></div>
          <div class="mi">${ic("braces", "sm")}<span>JSON Schema</span></div>
          <div class="ms"></div>
          <div class="help">CBOR, MessagePack and JSON need no schema: map a subject to the codec.</div>
        </div></div>
      </div>
      <div class="pg-region" style="overflow: hidden">
        <div class="sub-bar" style="border-bottom: 0"><span class="sec-t">Schemas</span><span class="muted">compiled on the server when the profile connects or a schema changes</span></div>
        <div class="tbl-wrap" style="flex: none"><table class="tbl dense" aria-label="Schemas"><thead><tr><th>Name</th><th>Kind</th><th>Source</th><th>Message types</th><th>Status</th><th class="r">Mappings</th></tr></thead><tbody>
          ${SCHEMAS.map(([n, k, src, t, st, m]) => `<tr${st !== "ok" ? ' class="fail"' : ""}><td><b>${n}</b></td><td>${kindBadge(k)}</td><td class="muted">${src}</td><td class="mono muted trunc" style="max-width: 300px">${t}</td><td>${st === "ok" ? bdg("ok", "compiled") : bdg("bad", st)}</td><td class="r">${m}</td></tr>`).join("")}
        </tbody></table></div>
        <div class="sub-bar" style="border-bottom: 0; border-top: 1px solid var(--by-color-border-subtle); margin-top: var(--by-space-stack-md)"><span class="sec-t">Mappings</span><span class="muted">the first that matches wins; drag to reorder · counts from this session</span></div>
        <div class="tbl-wrap" style="flex: none"><table class="tbl dense" aria-label="Mappings"><thead><tr><th style="width: 32px"></th><th>Where</th><th>Pattern</th><th>Part</th><th>Codec</th><th>Schema · type</th><th>Wire format</th><th>Decoded</th></tr></thead><tbody>
          ${MAPS.map(([w, p, part, c, s, wf, n], i) => `<tr><td class="muted">⋮⋮</td><td class="muted">${w}</td><td class="mono">${p}</td><td>${part}</td><td>${kindBadge(c)}${c === "cbor" ? ` ${bdg("info", "New")}` : ""}</td><td class="mono muted trunc" style="max-width: 280px">${s}</td><td class="mono muted">${wf}</td><td class="${n.includes("2 failed") ? "" : "muted"}">${n.includes("2 failed") ? `<span style="color: var(--by-color-status-danger-fg)">${n}</span>` : n}</td></tr>`).join("")}
        </tbody></table></div>
        <div class="pg-foot"><span>Detection order when nothing is mapped (§5.2): Confluent wire format with a registry, a mapping, JSON, CBOR, MessagePack, UTF-8, hex.</span></div>
      </div>
    </div>`;
  }
  function protoSheet() {
    const files = [["orders/v1/order.proto", "ok", true], ["orders/v1/refund.proto", "ok"], ["common/money.proto", "ok"], ["google/…/timestamp.proto", "built in"]];
    return sheet("Add a Protobuf schema", "edge-nats · .proto files compiled here, no protoc", `
      <div class="fgrid">${fld("Name", inp("orders"), { req: true, hint: "How mappings and the viewer call it." })}${fld("Import root", inp("/", { mono: true }), { hint: "Paths in import statements start here." })}</div>
      <div class="drop" style="height: 56px">${ic("arrow-upload")}<span><b>Drop .proto files or a folder</b> · or a .zip · or paste</span></div>
      <div style="display: flex; gap: var(--by-space-inline-lg); min-height: 0">
        <div style="width: 230px; flex-shrink: 0; display: flex; flex-direction: column">
          ${files.map(([f, st, s]) => `<div class="m-row${s ? " sel" : ""}" style="padding-inline: var(--by-space-inline-sm)">${ic("document", "ri")}<span class="mono trunc" style="max-width: 150px">${f}</span><span class="meta">${st === "built in" ? "built in" : ic("checkmark-circle", "sm")}</span></div>`).join("")}
        </div>
        <div style="flex: 1; min-width: 0; display: flex; flex-direction: column; gap: var(--by-space-stack-xs)">
          ${monaco([
            '<span class="c">syntax</span> = <span class="s">"proto3"</span>;',
            '<span class="c">package</span> orders.v1;',
            '<span class="c">import</span> <span class="s">"common/money.proto"</span>;',
            '<span class="c">import</span> <span class="s">"google/protobuf/timestamp.proto"</span>;',
            "",
            '<span class="c">message</span> OrderEvent {',
            '  <span class="c">string</span> order_id = <span class="n">1</span>;',
            '  common.Money total = <span class="n">2</span>;',
            '  <span class="squig">Status</span> status = <span class="n">3</span>;',
            '  google.protobuf.Timestamp at = <span class="n">4</span>;',
            "}",
          ], { cur: 8, tag: "orders/v1/order.proto", style: "min-height: 230px" })}
          <span class="hint" style="color: var(--by-color-status-danger-fg)">order.proto:9:3 · "Status" is not defined. Did you mean orders.v1.OrderStatus (refund.proto)?</span>
        </div>
      </div>
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}Message types<span class="d">6 found · choose which the viewer offers</span></h4>
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: var(--by-space-stack-xs) var(--by-space-inline-xl)">${["orders.v1.OrderEvent", "orders.v1.Refund", "orders.v1.OrderStatus (enum)", "orders.v1.LineItem", "common.Money", "common.Address"].map((t, i) => chk(`<span class="mono">${t}</span>`, i < 2 || i === 3)).join("")}</div>
      </div>`,
      `${ic("save")}Save schema`, `<button class="b subtle">${ic("checkmark", "sm")}Compile</button>`);
  }
  function mappingSheet() {
    const rows = [["orders.created", "ok", '{"orderId": "48231", "total": {"currency": "EUR", "units": 89}, "status": "CREATED"}'], ["orders.paid", "ok", '{"orderId": "48230", "total": {"currency": "EUR", "units": 42, "nanos": 500000000}, "status": "PAID"}'], ["orders.shipped", "ok", '{"orderId": "48213", "status": "SHIPPED", "at": "2026-11-19T10:44:05.990Z"}'], ["orders.legacy", "fail", "not protobuf: field 1 has wire type 7 · shown as hex"]];
    return sheet("Map messages to a schema", "edge-nats · the first mapping that matches wins", `
      <div class="fgrid">
        ${fld("Where", dd("NATS subject (core and JetStream)"))}
        ${fld("Pattern", inp("orders.>", { mono: true }), { req: true, hint: "Wildcards * and >. For a stream or a KV bucket, its name." })}
        ${fld("Codec", dd("Protobuf"))}
        ${fld("Schema", dd("orders"))}
        ${fld("Message type", inp("orders.v1.OrderEvent", { mono: true, after: ic("chevron-down", "sm") }), { full: true, hint: "Searchable list of the schema's types." })}
        ${fld("Wire format", `<span class="segb" style="height: var(--by-size-control-md)"><span class="sel">None (raw bytes)</span><span>Confluent (magic byte + id)</span></span>`, { full: true })}
      </div>
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}Test on the last 20 messages of orders.&gt;<span class="d">18 decoded · 2 failed</span></h4>
        <table class="tbl dense" style="margin: 0"><tbody>${rows.map(([s, st, v]) => `<tr${st === "fail" ? ' class="fail"' : ""}><td class="mono" style="padding-inline-start: var(--by-space-inline-md); width: 150px">${s}</td><td style="width: 28px">${st === "ok" ? ic("checkmark-circle", "sm") : ic("error-circle", "sm")}</td><td class="mono muted trunc" style="max-width: 340px">${esc(v)}</td></tr>`).join("")}</tbody></table>
        <span class="hint">The failures are on <span class="mono">orders.legacy</span>: add a narrower mapping above this one, or leave them as hex.</span>
      </div>`,
      `${ic("save")}Save mapping`);
  }
  function registrySheet() {
    return sheet("Add a schema registry", "edge-nats · called by mightyconsole-server only", `
      <div class="fgrid">
        ${fld("Kind", dd("Confluent-compatible (Confluent, Apicurio, Redpanda)"), { full: true })}
        ${fld("URL", inp("https://registry.internal:8081", { mono: true }), { req: true, full: true })}
        ${fld("Authentication", dd("Basic: user and password"))}
        ${fld("User", inp("mightyconsole"))}
        ${fld("Password", inp("••••••••••", { after: bdg("ok", "Set") }), { hint: "A secret of this profile." })}
        ${fld("CA certificate", inp("registry-ca.pem · SHA-256 7A:…:E1", { mono: true }), { hint: "No system roots (Open question 31)." })}
      </div>
      <div class="fsec"><h4 class="fsec-t">${ic("chevron-down", "sm")}For NATS messages<span class="d">new</span></h4>
        <p class="pg-sub" style="white-space: normal">Kafka finds the schema from the id in each message. NATS messages carry it only when the producer wrote the Confluent wire format; otherwise map a subject to a registry subject and version.</p>
        ${fld("Detect the wire format on", inp("orders.> , payments.>", { mono: true }))}
      </div>
      <div class="alert" style="border-color: var(--by-color-status-success-border); background: var(--by-color-status-success-bg)">${ic("checkmark-circle")}<div class="body"><span><b>Registry answered.</b> 42 subjects · mode READWRITE · compatibility BACKWARD.</span></div></div>`,
      `${ic("save")}Save registry`, `<button class="b">${ic("plug-connected")}Test</button>`);
  }
  function viewerDecode() {
    const cols = [
      { t: "Received", get: (r) => r[0], cls: "mono" },
      { t: "Subject", get: (r) => r[1], cls: "mono" },
      { t: "Codec", get: (r) => r[2] },
      { t: "Value", get: (r) => r[3], cls: "trunc" },
    ];
    const rows = [
      ["10:44:06.118", "orders.created", kindBadge("protobuf"), '<span class="mono muted">{"orderId": "48231", "total": {"currency": "EUR", "units": 89}…</span>'],
      ["10:44:06.102", "orders.paid", kindBadge("protobuf"), '<span class="mono muted">{"orderId": "48230", "status": "PAID"…</span>'],
      ["10:44:05.990", "sessions.u-2207", kindBadge("cbor"), '<span class="mono muted">{"user": "c-2207", "cart": [1009, 1010], "exp": 1795060000}</span>'],
      ["10:44:05.801", "orders.legacy", bdg("neu", "hex"), '<span style="color: var(--by-color-status-danger-fg)">⚠ protobuf failed: wire type 7 · 0a 05 34 38 32 33 31 12 …</span>'],
      ["10:44:05.760", "orders.created", kindBadge("protobuf"), '<span class="mono muted">{"orderId": "48227", "total": {"currency": "EUR", "units": 64}…</span>'],
    ];
    return `<div class="pg">
      <div class="pg-head">
        <div class="pg-titles"><h2 class="pg-title">Subscribe ${bdg("ok", "Live · 1,240 msg/s")}</h2><p class="pg-sub">edge-nats · <span class="mono">orders.&gt;</span>, <span class="mono">sessions.&gt;</span> · values decoded by 3 mappings</p></div>
        <div class="pg-actions"><button class="b">${ic("pause")}Pause</button><button class="b">${ic("stop")}Stop</button></div>
      </div>
      <div class="pg-region">
        <div class="sub-bar anchor" style="position: relative">
          <div class="in val focus" style="width: 220px; height: var(--by-size-control-sm)"><span class="t">Value: Auto (mappings)</span>${ic("chevron-up", "sm")}</div>
          <div class="in" style="flex: 1; height: var(--by-size-control-sm)">${ic("search", "sm")}<span class="t">Text in payload</span></div>
          <div class="menu" style="left: var(--by-space-inset-lg); top: calc(100% - 4px); min-width: 330px">
            <div class="mi hi">${ic("checkmark", "sm")}<span>Auto</span><span class="d">mappings, then detection</span></div>
            <div class="ms"></div>
            <div class="mh">No schema</div>
            <div class="mi"><span class="sp" style="width: 16px"></span><span>JSON</span></div>
            <div class="mi"><span class="sp" style="width: 16px"></span><span>CBOR</span><span class="d">${bdg("info", "New")}</span></div>
            <div class="mi"><span class="sp" style="width: 16px"></span><span>MessagePack</span></div>
            <div class="mi"><span class="sp" style="width: 16px"></span><span>UTF-8 text · Hex · Base64</span></div>
            <div class="ms"></div>
            <div class="mh">With a schema</div>
            <div class="mi"><span class="sp" style="width: 16px"></span><span>Protobuf</span><span class="d">orders, payments-desc ${ic("chevron-right", "sm")}</span></div>
            <div class="mi"><span class="sp" style="width: 16px"></span><span>Avro</span><span class="d">audit ${ic("chevron-right", "sm")}</span></div>
            <div class="mi"><span class="sp" style="width: 16px"></span><span>JSON Schema</span><span class="d">quote ${ic("chevron-right", "sm")}</span></div>
            <div class="ms"></div>
            <div class="mi">${ic("settings", "sm")}<span>Manage schemas and mappings…</span></div>
          </div>
        </div>
        <div class="vsplit">${msgGrid(cols, rows, 3)}
          <div class="detail">
            <div class="sub-bar" style="border-bottom: 0"><span class="sec-t">orders.legacy</span><span class="muted">10:44:05.801 · 48 B · <span style="color: var(--by-color-status-danger-fg)">mapping orders.&gt; (protobuf orders.v1.OrderEvent) failed: field 1 has wire type 7</span></span><span class="flex"></span><button class="b sm primary">${ic("tag", "sm")}Decode as…</button></div>
            ${tabRow([["Value"], ["Raw"], ["Metadata"]], "Raw").replace('class="stabs"', 'class="stabs" style="padding-top: 0"')}
            <div style="display: flex; gap: var(--by-space-inset-lg); padding: var(--by-space-inset-sm) var(--by-space-inset-lg)">
<pre class="code" style="flex: 1">00000000  0a 05 34 38 32 33 31 12  0a 0a 03 45 55 52 10 59  |..48231....EUR.Y|
00000010  1f 08 01 22 0b 08 c4 b4  e6 c9 06 10 c0 84 3d 3f  |...".........=?|
00000020  a3 61 72 b0 00 00 00 00  00 00 00 00 00 00 00 00  |.ar.............|</pre>
              <div style="width: 320px; display: flex; flex-direction: column; gap: var(--by-space-stack-sm)"><span class="sec-t">Decode as…</span><span class="pg-sub" style="white-space: normal">Try a codec and a type on this message; keep it as a new mapping for <span class="mono">orders.legacy</span> placed above <span class="mono">orders.&gt;</span>.</span><div class="in val" style="height: var(--by-size-control-sm)"><span class="t">Protobuf · legacy-orders · LegacyOrder</span>${ic("chevron-down", "sm")}</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>`;
  }

