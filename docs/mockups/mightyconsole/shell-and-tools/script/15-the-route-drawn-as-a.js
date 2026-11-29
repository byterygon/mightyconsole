  // ---------- The route drawn as a path (one figure, one claim) ----------
  // What a hop does to open the stream to the next address: the label on the arrow after it.
  const RT_DG_EDGE = { socks: "SOCKS5", http: "CONNECT", ssh: "channel", exec: "stdio", cmd: "stdio", sys: "CONNECT" };
  const RT_DG_LONG = { socks: "SOCKS5 connect", http: "HTTP CONNECT", ssh: "SSH channel", exec: "exec, stdio", cmd: "child process, stdio", sys: "proxy connect" };
  const RT_DG_KIND = { socks: "SOCKS5", http: "HTTP", ssh: "SSH", exec: "SSH exec", cmd: "Command", sys: "System" };
  const RT_DG_ICON = { socks: "flow", http: "globe", ssh: "lock-closed", exec: "code", cmd: "window-console", sys: "settings" };
  const rtDgTrunc = (s, n) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
  const rtDgLabel = (h, compact) => (h.k === "ssh" || h.k === "exec" ? h.host || h.label : h.k === "cmd" ? h.label.split(" ")[0] : h.label.replace(/^https?:\/\//, "").replace(/:\d+$/, ""));
  // res: one [status, time] per hop and then the target ("ok" | "bad" | "warn" | "neu"); omitted = not tested.
  function rtDiagram(hops, { res = null, compact = false, maxW = 712, caption = "", target = { host: "temporal.prod.internal", port: "7233" }, server = "ops-gw-01" } = {}) {
    const W = compact ? 84 : 88, T = compact ? 84 : 136, G = compact ? 26 : 54, H = compact ? 40 : 52;
    const lead = hops.findIndex((h) => h.k !== "cmd");
    const nLocal = lead < 0 ? hops.length : lead; // command hops run on the server's own machine
    const nodes = [{ t: "server" }, ...hops.map((h) => ({ t: "hop", h })), { t: "target" }];
    const wOf = (n) => (n.t === "target" ? T : W);
    const pos = []; let x = 0, r = 0;
    nodes.forEach((n, i) => { const w = wOf(n); if (i > 0 && x + w > maxW) { r++; x = 0; } pos.push({ x, r, w }); x += w + G; });
    const rows = r + 1, single = rows === 1;
    const hasCmd = hops.some((h) => h.cmd), top = nLocal > 0 && !compact ? 18 : 2, rowGap = 40, annot = compact ? 0 : hasCmd ? 44 : 30, tlsH = !compact && single ? 24 : 0;
    const rowY = (k) => top + k * (H + rowGap);
    const Wd = Math.max(...pos.map((p) => p.x + p.w)), Ht = rowY(rows - 1) + H + annot + tlsH + 4;
    const st = (k) => (res ? res[k - 1]?.[0] || "neu" : "idle"); // status of node k (k >= 1) and of the arrow into it
    const tm = (k) => (res ? res[k - 1]?.[1] || "" : "");
    const nst = (k) => (res ? (res[k - 1]?.[2] === "edge" ? "neu" : res[k - 1]?.[0] || "neu") : "idle"); // "edge": the arrow failed, the node itself was not reached
    let o = "";
    if (nLocal > 0 && !compact) {
      const last = pos[nLocal];
      o += `<rect class="dg-region" x="-5" y="${rowY(0) - 6}" width="${last.x + last.w + 10}" height="${H + 12}" rx="11"/><text class="m" x="2" y="${rowY(0) - 11}">on this machine</text>`;
    }
    // arrows
    for (let k = 1; k < nodes.length; k++) {
      const a = pos[k - 1], b = pos[k], s = st(k), from = nodes[k - 1];
      const toCmd = nodes[k].t === "hop" && nodes[k].h.k === "cmd";
      const m = from.t === "server" ? (toCmd ? "spawn" : "TCP") : RT_DG_EDGE[from.h.k];
      const label = from.t === "server" ? (toCmd ? "spawn" : "TCP") : RT_DG_LONG[from.h.k];
      if (a.r === b.r) {
        const y = rowY(a.r) + H / 2, x1 = a.x + a.w, x2 = b.x;
        o += `<line class="dg-e ${s}" x1="${x1}" y1="${y}" x2="${x2 - 6}" y2="${y}"/><polygon class="dg-h ${s}" points="${x2},${y} ${x2 - 7},${y - 4} ${x2 - 7},${y + 4}"/>`;
        if (!compact) {
          o += `<text class="m dg-l" x="${(x1 + x2) / 2}" y="${y - 7}">${m}</text>`;
          if (tm(k)) o += `<text class="dg-t ${s}" x="${(x1 + x2) / 2}" y="${y + 17}">${tm(k)}</text>`;
        }
      } else {
        const x1 = a.x + a.w / 2, x2 = b.x + b.w / 2, y1 = rowY(a.r) + H, y2 = rowY(b.r), ym = y1 + rowGap / 2;
        o += `<path class="dg-e ${s}" d="M${x1} ${y1} V${ym} H${x2} V${y2 - 6}"/><polygon class="dg-h ${s}" points="${x2},${y2} ${x2 - 4},${y2 - 7} ${x2 + 4},${y2 - 7}"/>`;
        o += `<text class="m dg-l" x="${(x1 + x2) / 2}" y="${ym - 4}">${label}${tm(k) ? " · " + tm(k) : ""}</text>`;
      }
    }
    // nodes
    nodes.forEach((n, k) => {
      const p = pos[k], y = rowY(p.r);
      let kind, lab, icon, cls;
      if (n.t === "server") { kind = "Server"; lab = server; icon = "server"; cls = "srv"; }
      else if (n.t === "target") { kind = "Target"; lab = compact ? ":" + target.port : target.host; icon = "plug-connected"; cls = nst(k); }
      else { kind = RT_DG_KIND[n.h.k]; lab = rtDgTrunc(rtDgLabel(n.h, compact), compact ? 13 : 16); icon = RT_DG_ICON[n.h.k]; cls = nst(k); }
      const kx = compact ? 24 : 26, ky = compact ? 17 : 19, ly = compact ? 33 : 38;
      o += `<rect class="dg-n ${cls}" x="${p.x}" y="${y}" width="${p.w}" height="${H}" rx="8"/><use class="i dg-ic" href="#i-${icon}" x="${p.x + 7}" y="${y + (compact ? 6 : 7)}" width="14" height="14"/>
        <text class="dg-k" x="${p.x + kx}" y="${y + ky}">${kind}${n.t === "target" && !compact ? `<tspan class="m" font-weight="400"> :${target.port}</tspan>` : ""}</text><text class="m dg-lab" x="${p.x + 8}" y="${y + ly}">${lab}</text>`;
    });
    if (!compact) {
      // what each machine does with a name, and where the stream is a command
      const a0 = pos[0], first = hops[0];
      if (first && first.k !== "cmd" && first.k !== "sys") o += `<text class="m dg-an" x="${a0.x + a0.w / 2}" y="${rowY(0) + H + 15}">looks up ${rtDgTrunc(first.label.replace(/^https?:\/\//, "").replace(/:\d+$/, ""), 14)}</text>`;
      const lastHop = hops[hops.length - 1], pl = pos[hops.length];
      if (lastHop && lastHop.k !== "cmd") o += `<text class="m dg-an" x="${pl.x + pl.w / 2}" y="${rowY(pl.r) + H + 15}">resolves the target name</text>`;
      hops.forEach((h, i) => { if (h.cmd) { const p = pos[i + 1]; o += `<text class="m dg-cmd" x="${p.x + p.w / 2}" y="${rowY(p.r) + H + 30}">${h.cmd.replace(/\{(host|port)\}/g, "{$1}")}</text>`; } });
    }
    if (tlsH) {
      const y = rowY(0) + H + annot + 6, xs = pos[0].x + pos[0].w / 2, xt = pos[nodes.length - 1].x + pos[nodes.length - 1].w / 2, txt = `TLS, end to end · checked against ${target.host}`, tw = txt.length * 5.6 + 18;
      o += `<path class="dg-tls" d="M${xs} ${y - 7} V${y} H${xt} V${y - 7}"/><rect class="dg-tlsbg" x="${(xs + xt) / 2 - tw / 2}" y="${y - 9}" width="${tw}" height="18" rx="9"/><text class="dg-tlst" x="${(xs + xt) / 2}" y="${y + 4}">${txt}</text>`;
    }
    const names = hops.map((h) => `${RT_DG_KIND[h.k]} ${rtDgLabel(h, false)}`);
    const bad = res ? res.findIndex((q) => q && (q[0] === "bad" || q[0] === "warn")) : -1;
    const aria = `Path from the server to ${target.host}:${target.port}: ${names.join(", then ")}. ${compact ? "" : "TLS runs end to end. "}${bad >= 0 ? `The test stopped at ${bad < hops.length ? "hop " + (bad + 1) : "the target"}.` : res ? "The test reached the target." : ""}`;
    return `<figure class="rt-fig"><svg class="rt-dg" viewBox="${-6} ${-2} ${Wd + 12} ${Ht + 2}" width="${Wd + 12}" height="${Ht + 2}" role="img" aria-label="${aria}">${o}</svg>${caption ? `<figcaption>${caption}</figcaption>` : ""}</figure>`;
  }

  // Settings: the section list and the Routes page.
  const rtSettingsNav = (selected = "Routes") => `<nav class="set-nav" aria-label="Settings sections">${[["options", "General"], ["window", "Appearance"], ["database", "Profiles"], ["server", "SSH hosts"], ["branch-fork", "Network map"], ["flow", "Routes"], ["info", "About"]].map(([i, l]) => `<div class="si${l === selected ? " sel" : ""}">${ic(i)}<span>${l}</span></div>`).join("")}</nav>`;
  const rtSettingsFrame = (inner, overlay = "", nav = "Routes") =>
    frame("", rtTabs, railA("temporal") + content(`<div class="split">${rtSettingsNav(nav)}<div class="main"><div class="pg">${inner}</div></div></div>`), "temporal", "prod-cluster", overlay)
      .replace('class="b ib" aria-label="Settings"', 'class="b ib pressed" aria-label="Settings"');
  function rtList({ menu = false, hover = -1 } = {}) {
    const rows = RT_ROUTES.map((r, i) => `<tr${i === hover ? ' class="hov"' : ""}>
      <td><b>${r.name}</b>${r.unconfirmed ? ` ${bdg("warn", "Not confirmed")}` : ""}</td>
      <td>${rtChain(r.hops)}</td>
      <td><span class="rt-uses">${rtUsed(r.used)}</span></td>
      <td class="r"><span class="rowacts"><button class="b subtle sm ib" aria-label="Edit ${r.name}" title="Edit">${ic("code", "sm")}</button><button class="b subtle sm ib" aria-label="Duplicate ${r.name}" title="Duplicate">${ic("copy", "sm")}</button><button class="b subtle sm ib" aria-label="Delete ${r.name}" title="Delete">${ic("delete", "sm")}</button></span></td></tr>`).join("");
    const newMenu = `<div class="menu" role="menu" style="inset-inline-end: var(--by-space-inset-lg); top: 74px; min-width: 300px">
        <div class="mi hi" role="menuitem">${ic("flow")}<span>Hops: proxy, SSH, command…</span></div>
        <div class="mi" role="menuitem">${ic("settings")}<span>System proxy of the server</span></div>
        <div class="ms"></div>
        <div class="mi" role="menuitem">${ic("arrow-import")}<span>Import routes…</span></div>
        <div class="help">A System proxy route reads HTTPS_PROXY, ALL_PROXY and NO_PROXY of the server once, when a profile connects. Nothing else ever uses them.</div>
      </div>`;
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Routes</h2><p class="pg-sub">5 routes · used by 8 profiles in 4 tools · a profile connects <b>Direct</b> unless it names a route</p></div>
        <div class="pg-actions"><button class="b">${ic("branch-fork")}Network map</button><button class="b">${ic("arrow-import")}Import</button><button class="b primary">${ic("add")}New route${ic("chevron-down", "sm")}</button></div></div>
      <div class="pg-bar"><div class="in" style="width: 320px">${ic("filter")}<span class="t">Filter by name, hop or profile</span></div></div>
      <div class="pg-region">
        <div class="tbl-wrap"><table class="tbl" aria-label="Routes"><colgroup><col style="width: 210px"><col><col style="width: 130px"><col style="width: 120px"></colgroup>
          <thead><tr><th>Name</th><th>Hops, in order</th><th>Used by</th><th class="r"><span class="rt-vh">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="pg-foot"><span>Proxy passwords and secret variables of a route, and the keys of an SSH host, are write-only: shown as Set, never read back or logged</span><span class="flex"></span><span>A route has 1 to 8 hops</span></div>
      </div>${menu ? newMenu : ""}`;
  }

  // The route editor.
  function rtHops(list, { dropBefore = -1 } = {}) {
    const n = list.length;
    return `<div class="rt-hops" role="list" aria-label="Hops, in order">${list.map((h, i) => `${dropBefore === i ? '<div class="rt-drop" aria-hidden="true"></div>' : ""}
      <div class="rt-hop${h.open ? " open" : ""}${h.lifted ? " lifted" : ""}${h.err ? (h.err === "warn" ? " errw" : " err") : ""}" role="listitem">
        <div class="rt-hop-h">
          <button class="b ib sm rt-gripb" aria-label="Reorder hop ${i + 1}: Space lifts it, arrows move it">${rtGrip}</button>
          <span class="rt-n">${i + 1}</span>
          <span class="rt-k">${ic(RT_KIND[h.k][0])}${RT_KIND[h.k][1]}</span>${h.host ? `<b class="rt-hn">${h.host}</b>` : ""}<span class="mono rt-l">${h.label}</span>${h.badge || ""}
          <span class="flex"></span>${h.status || ""}
          <button class="b ib sm" aria-label="Move hop ${i + 1} up"${i === 0 ? " disabled" : ""}>${ic("chevron-up", "sm")}</button>
          <button class="b ib sm" aria-label="Move hop ${i + 1} down"${i === n - 1 ? " disabled" : ""}>${ic("chevron-down", "sm")}</button>
          <button class="b ib sm" aria-label="Remove hop ${i + 1}">${ic("delete", "sm")}</button>
          <button class="b ib sm" aria-label="${h.open ? "Collapse" : "Edit"} hop ${i + 1}" aria-expanded="${!!h.open}">${ic(h.open ? "chevron-down" : "chevron-right", "sm")}</button>
        </div>
        ${h.open ? `<div class="rt-hop-b">${h.body}</div>` : ""}
      </div>`).join("")}</div>`;
  }
  const rtSecret = (label, hint) => fld(label, inp("••••••••••••", { after: bdg("ok", "Set") }), { hint });
  const rtSeg = (items, sel) => `<span class="segb" style="height: var(--by-size-control-md)">${items.map((t) => `<span${t === sel ? ' class="sel"' : ""}>${t}</span>`).join("")}</span>`;
  const rtFormHttp = () => `<div class="fgrid">
      ${fld("Proxy URL", inp("https://proxy.corp:3128", { mono: true, icon: "globe" }), { req: true, full: true, hint: "http:// or https://. An https:// proxy is checked against its own name, with its own pinned CA when you give one." })}
      ${fld("Username", inp("svc-mightyconsole", { mono: true }), { hint: "Basic authentication only (NTLM and Negotiate: later)." })}${rtSecret("Password", "A route secret: stored on the server, never shown again, never logged.")}
      ${fld("Proxy CA certificate", inp("proxy-ca.pem · SHA-256 9B:41:…:E0", { mono: true, after: ic("dismiss", "sm") }), { full: true, hint: "Pinned for this proxy only. Empty: the system roots, as everywhere else." })}
    </div>${rtNote("Always <span class='mono'>CONNECT host:port</span>, also for HTTP tools: the tool's TLS runs end to end to the target and the proxy never sees the request. The target's name goes to the proxy, which resolves it.")}`;
  const rtFormSocks = () => `<div class="fgrid">
      ${fld("Host", inp("proxy.corp", { mono: true }), { req: true })}${fld("Port", inp("1080", { mono: true }), { req: true })}
      ${fld("Authentication", rtSeg(["None", "Username and password"], "Username and password"), { full: true })}
      ${fld("Username", inp("svc-mightyconsole", { mono: true }))}${rtSecret("Password", "RFC 1929. A route secret, write-only.")}
    </div>${rtNote("A domain name target is sent as a name (the <span class='mono'>socks5h</span> behaviour): the proxy resolves it, so split-horizon names work. SOCKS4 and GSSAPI are not supported.")}`;
  // The host editor keeps the full SSH form; a hop only chooses a host.
  const rtFormHost = (host = "bastion.prod") => `<div class="fgrid">
      ${fld("Name", inp("bastion-prod"), { req: true, hint: "How routes and Docker hosts list it." })}${fld("Keepalive", inp("30 s", { mono: true }))}
      ${fld("Host", inp(host, { mono: true }), { req: true })}${fld("Port", inp("22", { mono: true }))}
      ${fld("Username", inp("deploy", { mono: true }), { req: true })}${fld("Authentication", rtSeg(["Private key", "Password", "ssh-agent"], "Private key"))}
      ${fld("Private key", inp("id_prod · ED25519 · encrypted", { icon: "key", after: `<button class="b subtle sm" style="margin-inline-start: auto">Replace</button>` }), { full: true, hint: "Drop the key file or paste OpenSSH or PEM text. A secret of this host: write-only, and every route and Docker host that uses the host shares it." })}
      ${rtSecret("Passphrase", "Write-only.")}
      ${fld("Host key", `<div class="in val"><span class="t mono">ED25519 · SHA256:q7Lw3Gm0…YoV0E</span>${bdg("ok", "Trusted 12 Nov")}<button class="b subtle sm">Forget</button></div>`, { full: true, hint: "Checked every time anything connects to this host. A different key stops the connection; there is no option to skip the check." })}
    </div>`;
  const rtHostSel = (h, focus = false) => `<div class="in val${focus ? " focus" : ""}">${ic("server")}<span class="t"><b>${h.name}</b> <span class="mono muted">${h.addr}</span></span>${ic("chevron-down", "sm")}</div>`;
  const rtHostSum = (h) => `<dl class="kv rt-hostsum"><dt>Address</dt><dd class="mono">${h.addr}</dd><dt>User</dt><dd class="mono">${h.user}</dd><dt>Authentication</dt><dd>${h.auth}</dd><dt>Host key</dt><dd><span class="mono">${h.key}</span> ${bdg("ok", `Trusted ${h.since}`)}</dd><dt>Also used by</dt><dd>${h.use}</dd></dl>`;
  const rtHostMenu = () => `<div class="menu" role="listbox" aria-label="SSH hosts" style="inset-inline-start: 0; top: 74px; width: 100%; min-width: 0">
      <div class="mh">SSH hosts</div>
      ${RT_HOSTS.map((h, i) => `<div class="mi${i === 0 ? " hi" : ""}" role="option"${i === 0 ? ' aria-selected="true"' : ""}>${ic(i === 0 ? "checkmark" : "server")}<span><b>${h.name}</b> <span class="mono muted">${h.addr}</span></span><span class="d">${h.short}</span></div>`).join("")}
      <div class="ms"></div><div class="mi" role="option">${ic("add")}<span>New SSH host…</span><span class="d">opens the host editor over this sheet</span></div>
      <div class="help">The Docker hosts that use SSH pick from the same list.</div></div>`;
  const rtFormSshRef = ({ menu = false, host = RT_HOSTS[0] } = {}) => `<div class="fgrid" style="position: relative">
      ${fld("SSH host", rtHostSel(host, menu), { req: true, full: true, hint: menu ? "&nbsp;" : "Saved in Settings → SSH hosts. This hop only says which host, and where it sits in the chain." })}</div>
      ${menu ? rtHostMenu() : `${rtHostSum(host)}
      <div class="rt-acts"><button class="b sm">${ic("code", "sm")}Edit host…</button><button class="b sm">${ic("add", "sm")}New SSH host…</button></div>
      ${rtNote("Changing the host's user, key or trusted host key changes every route and Docker host that uses it. A jump chain is just two SSH hops in a row, each choosing a host.")}`}`;
  const rtFormExec = () => `<div class="fgrid">
      ${fld("SSH host", rtHostSel(RT_HOSTS[0]), { req: true, full: true, hint: "The server logs into this host (through the hops before this one) and runs the command there." })}
      ${fld("Command on the host", inp(rtPh("nc {host} {port}"), { mono: true, icon: "code" }), { req: true, full: true, hint: "Its stdin and stdout are the stream to the next address. Only <span class='mono ph'>{host}</span> and <span class='mono ph'>{port}</span> are replaced, and only with a host name or address and digits; nothing else is expanded. The host's own login shell reads the line." })}
    </div>
    <div class="rt-run"><span class="sec-t">What will run ${bdg("neu", "next address temporal.prod.internal:7233")}</span>
      <pre class="code">nc temporal.prod.internal 7233        # on bastion.prod, as deploy</pre></div>
    ${rtNote("For a host that forbids port forwarding (<span class='mono'>AllowTcpForwarding no</span>) but lets you run commands, or whose next machine is reached only by a tool installed there (nc, socat). It is a command that runs on another machine as that host's user, so it is confirmed after an import or a change, like a local command hop.")}`;
  const rtPh = (s) => s.replace(/\{(host|port)\}/g, '<span class="ph">{$1}</span>');
  const rtFormCmd = () => `<div class="fgrid">
      ${fld("Program", inp("tsh", { mono: true, icon: "window-console" }), { req: true, hint: "An absolute path, or a name on the PATH of the server's machine. Not a shell line." })}${fld("Working directory", inp("Optional", { ph: true, mono: true }))}
      <div class="field full"><label>Arguments <span class="muted" style="font-weight: var(--by-font-weight-regular)">one token each, no shell, no splitting</span></label>
        <div class="rt-argchips">${["proxy", "ssh", "--cluster=lab", "ops@{host}:{port}"].map((a) => `<span class="chip rt-arg-chip"><span class="mono">${rtPh(a)}</span>${ic("dismiss", "sm")}</span>`).join("")}<span class="chip rt-arg-chip add">${ic("add", "sm")}Add argument</span></div>
        <span class="hint">Only <span class="mono ph">{host}</span> and <span class="mono ph">{port}</span> are replaced, by the next address (the next hop, or the target). No $VAR, no ~, no globs.</span></div>
      <div class="field full"><label>Environment variables</label>
        <table class="tbl dense rt-env" aria-label="Environment variables"><thead><tr><th>Name</th><th>Value</th><th>Secret</th></tr></thead><tbody>
          <tr><td class="mono">TELEPORT_PROXY</td><td class="mono">tele.corp:443</td><td>${cb(false)}</td></tr>
          <tr><td class="mono">TELEPORT_IDENTITY_FILE</td><td class="mono">••••••••••••</td><td>${cb(true)}</td></tr>
        </tbody></table></div>
    </div>
    <div class="rt-run"><span class="sec-t">What will run ${bdg("neu", "next address lab-gw.internal:22")}</span>
      <pre class="code">tsh proxy ssh --cluster=lab ops@lab-gw.internal:22</pre>
      <span class="hint" style="font-size: var(--by-text-caption-1-size); color: var(--by-color-fg-muted)">As the user running mightyconsole-server, without a shell. The child sees only PATH, HOME, USER, LANG, TMPDIR and the variables above.</span></div>`;

  // The Test section of the editor.
  function rtTest(rows, { alertHtml = "", trust = "", total = "", running = false } = {}) {
    const body = rows.map(([n, k, label, res, ms], i) => `<tr${res.includes("rt-res bad") ? ' class="fail"' : ""}><td class="mono muted">${n}</td><td>${k ? `<span class="rt-hopcell">${ic(RT_KIND[k][0], "sm")}<b>${RT_KIND[k][1]}</b></span> ` : ""}<span class="mono">${label}</span></td><td>${res}</td><td class="r mono">${ms}</td></tr>${i === 1 && trust ? `<tr class="rt-trustrow"><td colspan="4">${trust}</td></tr>` : ""}`).join("");
    return `<div class="fsec"><h4 class="fsec-t">Test<span class="d">each hop in order, then the target's port (not the tool's protocol)</span></h4>
      <div style="display: flex; gap: var(--by-space-inline-md); align-items: flex-end">
        <div class="field" style="flex: 1"><label>Target host</label>${inp("temporal.prod.internal", { mono: true })}</div>
        <div class="field" style="width: 96px"><label>Port</label>${inp("7233", { mono: true })}</div>
        <button class="b primary" style="height: var(--by-size-control-md)">${ic(running ? "arrow-clockwise" : "play", "sm")}${running ? "Testing…" : "Test"}</button></div>
      <div style="margin-inline: calc(-1 * var(--by-space-inset-lg))"><table class="tbl dense rt-test" aria-label="Test results"><colgroup><col style="width: 44px"><col><col style="width: 250px"><col style="width: 84px"></colgroup>
        <thead><tr><th>#</th><th>Step</th><th>Result</th><th class="r">Time</th></tr></thead><tbody>${body}</tbody>
        ${total ? `<tfoot><tr><td colspan="3" class="muted">Total, as a profile would connect</td><td class="r mono"><b>${total}</b></td></tr></tfoot>` : ""}</table></div>
      ${alertHtml}</div>`;
  }
  function rtEditor({ title = "Edit route", sub = "prod · 3 hops · used by 3 profiles", name = "prod", hops, below = "", foot = "", dropBefore = -1, note = "", used = "3 profiles in 2 tools", res = null, scrolled = false, caption } = {}) {
    return rtSheet(title, sub, `
      ${scrolled ? "" : `<div class="fgrid">${fld("Name", inp(name), { req: true })}${fld("Used by", `<div class="in"><span class="t">${used}</span>${used.startsWith("Not") ? "" : '<button class="b subtle sm">Show</button>'}</div>`)}</div>`}
      ${rtDiagram(hops, { res, caption: caption || (res ? "The last Test. Only the first connection leaves this server." : "Only the first connection leaves this server; each next hop is reached through the one before. A hop never opens TLS.") })}
      <div class="fsec"><h4 class="fsec-t">Hops<span class="d">${hops.length} of 8 · drag, or Space and the arrows, to reorder</span><span class="flex"></span><button class="b sm">${ic("add", "sm")}Add hop${ic("chevron-down", "sm")}</button></h4>
        ${rtHops(hops, { dropBefore })}${note}</div>
      ${below}`, "Save route", foot);
  }
  const rtSummary = (hops, extra = "") => hops.map((h, i) => ({ ...h, ...(extra[i] || {}) }));
  const RT_PROD = [{ k: "socks", label: "proxy.corp:1080" }, { k: "ssh", label: "bastion.prod:22", host: "bastion-prod" }, { k: "ssh", label: "jump2.prod.internal:22", host: "jump2-prod" }];
  const rtOkStatus = (ms) => bdg("ok", `${ms} ms`);
  const RT_OK_ROWS = [
    [1, "socks", "proxy.corp:1080", rtRes("ok", "Connected, no authentication needed"), "4 ms"],
    [2, "ssh", "bastion.prod:22", rtRes("ok", "Signed in as deploy · key ED25519 trusted"), "38 ms"],
    [3, "ssh", "jump2.prod.internal:22", rtRes("ok", "Signed in as deploy · key ED25519 trusted"), "61 ms"],
    [4, "", "temporal.prod.internal:7233", rtRes("ok", "Port reached through hop 3"), "12 ms"],
  ];

  // Trust and error panels.
  const RT_FP = "SHA256:q7Lw3Gm0bX9yT2vR8cKpN5sUe1JhAa4FzQ6dWiYoV0E";
  const rtTrust = (changed) => changed
    ? `<div class="rt-trust bad">${ic("error-circle")}<div class="body"><b>Hop 2, SSH host bastion-prod (bastion.prod:22): the host key changed.</b>
        <span>It is not the key trusted on 12 Nov. The host may have been reinstalled, or someone may be in the middle of the connection. Nothing was sent to it, and hop 3 was not tried.</span>
        <dl class="kv"><dt>Trusted</dt><dd class="mono">ED25519 · SHA256:8vKd2Lq…Rz0Tn4</dd><dt>Presented</dt><dd class="mono" style="color: var(--by-color-status-danger-fg)">ECDSA-P256 · ${RT_FP}</dd></dl>
        <span>Replacing it changes the key for everything that uses the SSH host bastion-prod (2 hops).</span>
        <span class="muted">Check the new fingerprint with the host's owner before replacing the key, for example <span class="mono">ssh-keygen -lf /etc/ssh/ssh_host_ecdsa_key.pub</span> on that host.</span>
        <div class="rt-acts">${dangerBtn("Replace the trusted key")}<button class="b">Keep the old key</button></div></div></div>`
    : `<div class="rt-trust">${ic("warning")}<div class="body"><b>Hop 2, SSH host bastion-prod (bastion.prod:22): trust it?</b>
        <span>First connection to this host. Compare the fingerprint with the one its owner gives you. Nothing has been sent to it yet.</span>
        <dl class="kv"><dt>Algorithm</dt><dd>ED25519</dd><dt>Fingerprint</dt><dd><span class="idcell"><span class="mono">${RT_FP}</span>${cp("Copy fingerprint")}</span></dd></dl>
        <div class="rt-acts"><button class="b primary">${ic("lock-closed", "sm")}Trust and continue</button><button class="b">Not now</button><span class="muted">Trusting saves the key in the SSH host bastion-prod, so every route and Docker host that uses it is trusted at once; the test then goes on to hop 3.</span></div></div></div>`;

  // Frames of the editor.
  const rtEditorFrame = (overlay) => rtSettingsFrame(rtList({ hover: 0 }), overlay);
  const rtBare = RT_PROD.map((h) => ({ ...h }));
  const rtErrAlert = (title, body, tone = "danger") => `<div class="alert" style="border-color: var(--by-color-status-${tone}-border); background: var(--by-color-status-${tone}-bg)">${ic(tone === "danger" ? "error-circle" : "warning")}<div class="body"><span><b>${title}</b></span><span>${body}</span></div></div>`;

  // The profile sheets: Temporal with Connect through.
  const rtHopLine = (hops, name = "prod", target = { host: "temporal.prod.internal", port: "7233" }) => `<div class="rt-hopline">${rtDiagram(hops, { compact: true, target })}<button class="b subtle sm">${ic("code", "sm")}Edit route ${name}</button></div>`;
  const rtThrough = (menu) => `<div class="field full" style="position: relative"><label>Connect through</label>${`<div class="in val${menu ? " focus" : ""}">${ic("flow")}<span class="t">${menu ? "Choose a route" : "prod · 3 hops"}</span>${ic("chevron-down", "sm")}</div>`}
      ${menu ? `<div class="menu" role="listbox" aria-label="Connect through" style="inset-inline-start: 0; top: calc(100% - 2px); width: 100%; min-width: 0">
        <div class="mi" role="option">${ic("plug-connected")}<span><b>Direct</b></span><span class="d">no route: today's behaviour</span></div>
        <div class="ms"></div><div class="mh">Routes</div>
        <div class="mi hi" role="option" aria-selected="true">${ic("checkmark")}<span><b>prod</b></span><span class="d">SOCKS5 → SSH → SSH</span></div>
        <div class="mi" role="option">${ic("flow")}<span>corp-proxy</span><span class="d">HTTP CONNECT</span></div>
        <div class="mi" role="option">${ic("flow")}<span>teleport-lab</span><span class="d">Command → SSH ${bdg("warn", "not confirmed")}</span></div>
        <div class="mi" role="option">${ic("flow")}<span>staging-ssm</span><span class="d">Command</span></div>
        <div class="mi" role="option">${ic("flow")}<span>system</span><span class="d">System proxy</span></div>
        <div class="ms"></div>
        <div class="mi" role="option">${ic("add")}<span>New route…</span><span class="d">opens the route editor over this sheet</span></div></div>`
      : rtHopLine(RT_PROD)}
      <span class="hint">${menu ? "&nbsp;" : "The server contacts only the first hop; this profile's address is reached through the others. TLS to temporal.prod.internal still runs end to end."}</span></div>`;
  function rtTemporalSheet({ menu = false, tested = false } = {}) {
    return rtSheet("Edit connection", "prod-cluster · Temporal", `
      <div class="fgrid">
        ${fld("Name", inp("prod-cluster"), { req: true })}${fld("Namespace", dd("orders"))}
        ${fld("Address", inp("temporal.prod.internal:7233", { mono: true }), { req: true, full: true })}
        ${rtThrough(menu)}
      </div>
      ${menu ? "" : `${fsec("TLS", false, "pinned CA · server name temporal.prod.internal")}${fsec("Authentication", false, "mTLS client certificate · set")}`}
      ${tested ? `<div class="alert" style="border-color: var(--by-color-status-success-border); background: var(--by-color-status-success-bg)">${ic("checkmark-circle")}<div class="body"><span><b>Route and Temporal both answered.</b></span>
        <dl class="kv"><dt>Route prod</dt><dd>3 hops, then temporal.prod.internal:7233 reached · <span class="mono">74 ms</span></dd><dt>Temporal</dt><dd>1.27.2 · <span class="mono">GetSystemInfo</span> answered · namespace <b>orders</b> found · <span class="mono">31 ms</span></dd></dl></div></div>` : ""}`,
      `${ic("save")}Save`, `<button class="b">${ic("plug-connected")}Test connection</button>`, 640);
  }
  const rtTemporalFrame = (overlay, profile = "prod-cluster") => frame("", tabsTemporal("list"), drawerA("temporal") + connPane("temporal", TREE.temporal("workflows")) + content(temporalWorkflows(14)), "temporal", profile, overlay);

  // Error states that name the hop.
  const RT_HOPS_ERR = (bad, rest) => [["Hop 1 · SOCKS5 proxy.corp:1080", rtRes("ok", "Connected"), "4 ms"], ...bad, ...rest];
  function rtErrorPage({ tool, profile, title, lead, diagram, advice, primary = "Edit route prod", extra = [] }) {
    return `<div class="pg"><div class="empty-state" style="gap: var(--by-space-stack-md)">
        ${ic("plug-disconnected", "es-ic")}
        <h2 class="pg-title">${title}</h2>
        <p class="pg-sub" style="white-space: normal; max-width: 640px; text-align: center">${lead}</p>
        ${diagram}
        <div class="alert" style="width: 720px; box-sizing: border-box; border-color: var(--by-color-status-danger-border); background: var(--by-color-status-danger-bg)">${ic("error-circle")}<div class="body">${advice}</div></div>
        <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">${ic("code")}${primary}</button><button class="b">${ic("arrow-clockwise")}Retry</button>${extra.join("")}<button class="b subtle">${ic("copy")}Copy details</button></div>
      </div></div>`;
  }
  const rtFailBar = (html) => html.replace('<span class="dot"></span>Connected', '<span class="dot bad"></span>Failed');
  const rtFailTree = (tool, name, other) => connPane(tool, [row(0, name, { chev: "closed", mark: tool, status: "failed", err: true, meta: "Failed" }), row(0, other, { chev: "closed", mark: tool, status: "off" })].join(""));

  // Docker: Transport.
  const rtDockerSheet = (transport, { menu = false, ack = true } = {}) => {
    const through = (name) => name
      ? `<div class="field full"><label>Connect through</label><div class="in val">${ic("flow")}<span class="t">${name}</span>${ic("chevron-down", "sm")}</div>${rtHopLine(RT_PROD, "prod", transport === "ssh" ? { host: "docker1.prod.internal", port: "22" } : { host: "docker2.prod.internal", port: "2376" })}</div>`
      : `<div class="field full"><label>Connect through</label><div class="in val">${ic("plug-connected")}<span class="t">Direct</span>${ic("chevron-down", "sm")}</div></div>`;
    const seg = `<div class="field full"><label>Transport</label><span class="segb rt-trans" role="tablist" aria-label="Transport">${[["SSH", "lock-closed"], ["Local socket", "hard-drive"], ["TCP", "globe"]].map(([t, i]) => `<span role="tab"${(transport === "ssh" && t === "SSH") || (transport === "socket" && t === "Local socket") || (transport.startsWith("tcp") && t === "TCP") ? ' class="sel" aria-selected="true"' : ""}>${ic(i, "sm")}${t}</span>`).join("")}</span></div>`;
    let body = "", sub = "", primary = `${ic("save")}Save and connect`, extra = `<button class="b">${ic("plug-connected")}Test connection</button>`;
    if (transport === "ssh") {
      sub = "build-host · Docker over SSH · nothing is installed on the host";
      body = `<div class="fgrid">${fld("Name", inp("build-host"), { req: true })}${fld("Colour", dd("Teal"))}${seg}
        ${fld("SSH host", rtHostSel(RT_HOSTS[2]), { req: true, full: true, hint: "Saved in Settings → SSH hosts: the same host a route's SSH hop can choose. Address, user, key and host key live there, not here." })}
        <div class="field full">${rtHostSum(RT_HOSTS[2]).replace("<dt>Also used by</dt><dd>Docker build-host, edge-01</dd>", "<dt>Also used by</dt><dd>Docker edge-01</dd>")}</div>
        ${fld("Docker socket on the host", inp("/var/run/docker.sock", { mono: true }), { full: true, hint: "The only field that is Docker's own in an SSH profile." })}
        ${through("prod · 3 hops")}</div>`;
    } else if (transport === "socket") {
      sub = "lab-01 · Docker on this machine";
      body = `<div class="fgrid">${fld("Name", inp("local-colima"), { req: true })}${fld("Colour", dd("Blue"))}${seg}
        <div class="field full" style="position: relative"><label>Socket <span class="req">*</span></label><div class="in val mono focus"><span class="t">~/.colima/default/docker.sock</span>${ic("chevron-down", "sm")}</div>
          ${menu ? `<div class="menu" role="listbox" aria-label="Usual sockets" style="inset-inline-start: 0; top: calc(100% - 2px); width: 100%; min-width: 0">
            <div class="mh">Usual places on this machine</div>
            <div class="mi" role="option"><span class="mono">/var/run/docker.sock</span><span class="d">Linux, Docker Engine</span></div>
            <div class="mi" role="option"><span class="mono">~/.docker/run/docker.sock</span><span class="d">Docker Desktop on macOS</span></div>
            <div class="mi hi" role="option" aria-selected="true"><span class="mono">~/.colima/default/docker.sock</span><span class="d">Colima</span></div>
            <div class="mi" role="option"><span class="mono">~/.orbstack/run/docker.sock</span><span class="d">OrbStack</span></div>
            <div class="mi" role="option"><span class="mono">/run/user/1000/docker.sock</span><span class="d">Rootless Docker</span></div>
            <div class="mi" role="option"><span class="mono">/run/user/1000/podman/podman.sock</span><span class="d">Podman</span></div>
            <div class="mi" role="option"><span class="mono">//./pipe/docker_engine</span><span class="d">Windows named pipe</span></div>
            <div class="help">~ is the home of the user running mightyconsole-server, and only here.</div></div>` : `<span class="hint">A Unix socket, or on Windows a named pipe. ~ is expanded on the server, in this field only.</span>`}</div>
        <div class="field full"><div class="alert" style="border-color: var(--by-color-status-warning-border)">${ic("warning")}<div class="body"><span><b>Whoever can open this page is root on this machine.</b></span><span class="muted">Docker's socket gives full control of the host. That is acceptable while the server listens on 127.0.0.1 and nobody else can reach it; with a login, adding it needs the <span class="mono">profiles.hostAccess</span> permission.</span></div></div></div>
        <div class="field full"><span class="rt-note">${ic("info", "sm")}<span><b>Connect through</b> is not offered for a local socket: the socket is on the machine that runs Mightyconsole, so there is nothing to route.</span></span></div></div>`;
    } else if (transport === "tcp-tls") {
      sub = "edge-02 · Docker API over TCP with TLS";
      body = `<div class="fgrid">${fld("Name", inp("edge-02"), { req: true })}${fld("Colour", dd("Purple"))}${seg}
        ${fld("Host", inp("docker2.prod.internal", { mono: true }), { req: true })}${fld("Port", inp("2376", { mono: true }), { hint: "2376 with TLS, 2375 without." })}
        <div class="field full"><span class="check">${cb(true)}Use TLS<span class="muted">verify the daemon and sign in with a client certificate</span></span></div>
        ${fld("CA certificate", inp("docker-ca.pem · SHA-256 4F:9A:…:C2", { mono: true, after: ic("dismiss", "sm") }), { full: true, req: true, hint: "Pinned for this host." })}
        ${fld("Client certificate", inp("client-cert.pem · expires 3 Mar 2027", { mono: true, after: ic("dismiss", "sm") }), { req: true })}${rtSecret("Client key", "PEM. A profile secret, write-only.")}
        ${fld("Server name", inp("docker2.prod.internal", { mono: true }), { full: true, hint: "Verified against the certificate; defaults to the host. There is no option to skip verification." })}
        ${through("prod · 3 hops")}</div>`;
    } else {
      sub = "edge-02 · Docker API over TCP, no TLS";
      body = `<div class="fgrid">${fld("Name", inp("edge-02"), { req: true })}${fld("Colour", dd("Purple"))}${seg}
        ${fld("Host", inp("10.40.3.8", { mono: true }), { req: true })}${fld("Port", inp("2375", { mono: true }))}
        <div class="field full"><span class="check">${cb(false)}Use TLS<span class="muted">off: everything below travels in clear text</span></span></div>
        <div class="field full"><div class="alert" style="border-color: var(--by-color-status-danger-border); background: var(--by-color-status-danger-bg)">${ic("error-circle")}<div class="body"><span><b>Unencrypted: anyone on the network who reaches this port is root on that host.</b></span><span>Nothing is encrypted or authenticated. Use it only for a host on a network you fully control, or put a route with an SSH hop in front of it.</span>
          <span class="check" style="margin-top: var(--by-space-stack-sm)">${cb(ack)}<b>I understand, and I accept this for edge-02</b></span></div></div></div>
        ${through("")}</div>`;
      primary = `${ic("save")}Save and connect`;
    }
    return rtSheet("Edit Docker host", sub, body, primary, extra, 640);
  };
  const rtWarnTree = () => dockerTree("containers") + row(0, "lab-01", { chev: "closed", mark: "docker", status: "connected" }) + row(0, "edge-02", { chev: "closed", mark: "docker", status: "connected", meta: bdg("warn", "Unencrypted") });
  const rtDockerFrame = (overlay, tree = null) => tree
    ? frame("", tabsDocker("Containers"), drawerA("docker") + connPane("docker", tree) + content(dockerContainers()), "docker", "edge-02", overlay)
    : dockerFrame("Containers", "containers", dockerContainers(), overlay);
  function rtDockerHostPlain() {
    return `<div class="pg">
      <div class="pg-head"><div class="pg-titles"><h2 class="pg-title">edge-02 ${cp("Copy host name")} ${bdg("ok", "Connected")} ${bdg("warn", `${ic("warning", "sm")}Unencrypted`)}</h2><p class="pg-sub">tcp://10.40.3.8:2375 · no TLS · Direct · API 1.47 · RTT 2 ms</p></div>
        <div class="pg-actions"><button class="b subtle">${ic("arrow-clockwise")}Refresh</button><button class="b">${ic("code")}Edit</button><button class="b">${ic("plug-disconnected")}Disconnect</button></div></div>
      <div style="padding: var(--by-space-stack-md) var(--by-space-inset-lg) 0"><div class="alert" style="border-color: var(--by-color-status-warning-border)">${ic("warning")}<div class="body"><span><b>This connection is not encrypted.</b> Anyone on the network between here and 10.40.3.8:2375 can read it and act as root on the host.</span><span class="muted">You accepted this on 24 Nov. Switch to TCP with TLS, or put a route with an SSH hop in front of it, to remove the warning.</span></div></div></div>
      <dl class="facts"><div><dt>Containers</dt><dd>4 · 4 running</dd></div><div><dt>Images</dt><dd>9</dd></div><div><dt>CPUs</dt><dd>4</dd></div><div><dt>Memory</dt><dd>15.6 GiB</dd></div></dl>
    </div>`;
  }

  // Command confirmation (DOC-23 §11.3).
  function rtCommandConfirm(changed) {
    return `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-label="Confirm command" style="width: 680px; top: 12%">
      <h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">${ic("warning")}${changed ? "Hop 1 of teleport-lab changed. Run it?" : "Run this command for teleport-lab?"}</h2>
      <p class="pg-sub" style="white-space: normal">${changed ? "Its arguments changed since you last confirmed it (Priya Nair, 12 Nov). It will not run until you have read what it does now." : "This route came from an import (lab-routes.json). A command hop starts a program on the machine running mightyconsole-server, so it will not run until you have read it."}</p>
      <dl class="kv"><dt>Program</dt><dd class="mono">tsh <span class="muted">(found on the server's PATH: /usr/local/bin/tsh)</span></dd><dt>Runs as</dt><dd>the user that runs mightyconsole-server, on <b>ops-gw-01</b>, without a shell</dd><dt>Environment</dt><dd class="mono">TELEPORT_PROXY=tele.corp:443 · TELEPORT_IDENTITY_FILE=<span class="muted">(secret, not shown)</span></dd></dl>
      <div class="field"><label>Arguments, as they will be passed</label>
        ${changed ? diffLines([["ctx", "proxy"], ["ctx", "ssh"], ["del", "--cluster=lab"], ["add", "--cluster=lab-prod"], ["ctx", rtPh("ops@{host}:{port}").replace(/<[^>]+>/g, "")], ["add", "--insecure"]]) : `<pre class="code">1  proxy\n2  ssh\n3  --cluster=lab\n4  ops@{host}:{port}</pre>`}</div>
      ${changed ? `<div class="alert" style="border-color: var(--by-color-status-danger-border); background: var(--by-color-status-danger-bg)">${ic("error-circle")}<div class="body"><span><b>--insecure</b> was added: tsh stops checking the proxy's certificate.</span></div></div>` : `<p class="rt-note">${ic("info", "sm")}<span>The confirmation is stored with the route. Confirming it again is asked only when the program, its arguments or its environment names change.</span></p>`}
      <div style="display: flex; gap: var(--by-space-inline-md); justify-content: flex-end"><button class="b">Cancel</button><button class="b primary">${ic("checkmark")}${changed ? "Confirm and allow it to run" : "Confirm: this command may run"}</button></div>
    </div>`;
  }
  function rtDelete() {
    return `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-label="Delete route prod" style="width: 600px">
      <h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">Delete route prod?</h2>
      <p class="pg-sub" style="white-space: normal">3 profiles connect through it. They keep their settings and show <b>Route missing</b> until you choose another route. A profile never falls back to Direct on its own.</p>
      <div style="border: 1px solid var(--by-color-border-subtle); border-radius: var(--by-radius-lg); overflow: hidden"><table class="tbl dense" aria-label="Profiles using prod"><tbody>${RT_ROUTES[0].used.map(([t, n]) => `<tr><td>${mk(t, "sm")} ${byId(t).label}</td><td class="mono">${n}</td></tr>`).join("")}</tbody></table></div>
      <p class="rt-note">${ic("info", "sm")}<span>The SSH hosts it uses stay as they are. The route's own secrets (proxy passwords, secret command variables) are deleted with it and are not exported.</span></p>
      <div style="display: flex; gap: var(--by-space-inline-md); justify-content: flex-end"><button class="b">Cancel</button>${dangerBtn("Delete route")}</div>
    </div>`;
  }

  SCREENS.push(
    { id: "routes-list", group: "routes", rec: true, title: "Routes · Settings → Routes, the list",
      html: () => rtSettingsFrame(rtList({ menu: true, hover: 0 })),
      notes: [
        ["What you see (DOC-23 §10)", "<p>Settings gains a section list; Routes is one of them. One row per route: name, its hops as chips in order, the profiles that use it, and Edit, Duplicate, Delete. The page header says how many profiles depend on routes and that Direct is the default.</p>"],
        ["New route", "<p>A menu: a route of <b>hops</b>, or a <b>System proxy</b> route (reads the server's environment; chosen by hand only, decision 3). Import carries routes with their profiles; a route with a command hop arrives <b>not confirmed</b> and says so here.</p>"],
        ["Components", "<p>Byterygon UI Table, Chip, Menu, Badge as in the other lists. No new primitive. The only new piece is the settings section list (a vertical tab list); see choice (t).</p>"],
      ] },
    { id: "routes-editor", group: "routes", title: "Routes · The editor, reordering the hops",
      html: () => rtEditorFrame(rtEditor({ hops: [{ ...RT_PROD[0] }, { ...RT_PROD[2], lifted: true, status: bdg("info", "Moves to position 2") }, { ...RT_PROD[1] }], dropBefore: 1,
        note: `<p class="rt-note">${ic("info", "sm")}<span>Drag the grip, or focus it and press ${kbd("Space")} to lift the hop, ${kbd("↑")} ${kbd("↓")} to move it and ${kbd("Space")} to drop it (${kbd("Esc")} cancels). The arrow buttons do the same in one step. Moving a hop clears the test result.</span></p>`,
        below: rtTest([[1, "socks", "proxy.corp:1080", rtRes("neu", "Not tested since the last change"), "–"], [2, "ssh", "bastion.prod:22", rtRes("neu", "Not tested since the last change"), "–"], [3, "ssh", "jump2.prod.internal:22", rtRes("neu", "Not tested since the last change"), "–"], [4, "", "temporal.prod.internal:7233", rtRes("neu", "Not tested since the last change"), "–"]]),
        foot: `<button class="b subtle">${ic("copy")}Duplicate</button>` })),
      notes: [
        ["Hops (§10)", "<p>An ordered list of 1 to 8 rows. The first is the one the server contacts; every next hop is reached through the one before. Each row: grip, number, kind, address, and Move up, Move down, Remove and open/close. At 8 hops Add hop is off and says why.</p>"],
        ["Reordering", "<p>Drag, or the keyboard pattern of a sortable list (Space to lift, arrows, Space to drop, Esc to cancel), with the new place announced. The arrow buttons are the plain alternative for people who do not drag. A moved hop keeps its settings and its trusted host key, because the key belongs to the address.</p>"],
        ["Sheet width", "<p>760 px, wider than the 600 px sheets of the tools: a hop form is two columns of fields. Below 1024 px it takes the full width (choice (u)).</p>"],
      ] },
    { id: "routes-hop-http", group: "routes", title: "Routes · Hop form: HTTP CONNECT",
      html: () => rtEditorFrame(rtEditor({ title: "New route", sub: "corp-proxy · 1 hop", name: "corp-proxy", used: "Not used yet", hops: [{ k: "http", label: "https://proxy.corp:3128", open: true, body: rtFormHttp() }],
        below: `<p class="rt-note">${ic("info", "sm")}<span>Add another hop to chain through this proxy, or save and use it as it is.</span></p>`, foot: "" })),
      notes: [
        ["Fields (§4.1)", "<p>Proxy URL (http or https), an optional username and password (Basic, a secret), and for https an optional pinned CA. The proxy's TLS name is its host. No field for a system-wide proxy: that is the System proxy route.</p>"],
        ["What the note says", "<p>Always CONNECT, also for the HTTP tools (LangGraph, codec server, S3, Schema Registry), so TLS is end to end and the proxy never sees the request; the name goes to the proxy, no local DNS.</p>"],
      ] },
    { id: "routes-hop-socks", group: "routes", title: "Routes · Hop form: SOCKS5",
      html: () => rtEditorFrame(rtEditor({ res: [["ok", "4 ms"], ["ok", "38 ms"], ["ok", "61 ms"], ["ok", "12 ms"]], scrolled: true, title: "Edit route", sub: "prod · 3 hops · used by 3 profiles", hops: [{ ...RT_PROD[0], open: true, body: rtFormSocks(), status: rtOkStatus(4) }, { ...RT_PROD[1] }, { ...RT_PROD[2] }],
        below: rtTest(RT_OK_ROWS, { total: "74 ms" }) })),
      notes: [
        ["Fields (§4.2)", "<p>Host and port, authentication None or Username and password (RFC 1929, the password a secret). A hop's last test result stays in its header as a badge until something changes.</p>"],
        ["Name resolution", "<p>A domain target is sent as a name, so the proxy resolves it (socks5h). SOCKS4 and GSSAPI are not offered; the segmented control lists only what works.</p>"],
      ] },
    { id: "routes-hop-ssh", group: "routes", title: "Routes · Hop form: SSH jump host",
      html: () => rtEditorFrame(rtEditor({ res: [["ok", "4 ms"], ["ok", "38 ms"], ["ok", "61 ms"], ["ok", "12 ms"]], scrolled: true, hops: [{ ...RT_PROD[0], status: rtOkStatus(4) }, { ...RT_PROD[1], open: true, body: rtFormSshRef(), status: rtOkStatus(38) }, { ...RT_PROD[2] }],
        below: rtTest(RT_OK_ROWS, { total: "74 ms" }) })),
      notes: [
        ["A hop chooses a host (§4.3, revised)", "<p>The hop holds only which SSH host to use. Address, user, key and the trusted host key live in the SSH host (Settings \u2192 SSH hosts, next frames), so a machine declared once serves every route and every Docker SSH profile. The summary shows what the hop will use, and says what else uses the same host.</p>"],
        ["Jump chains", "<p>Two SSH hops in a row are a multi-hop jump (<span class=\"mono\">ssh -J a,b</span>): each one chooses a host, and the second session runs over the first one's channel.</p>"],
      ] },
    { id: "routes-hop-command", group: "routes", title: "Routes · Hop form: local command",
      html: () => rtEditorFrame(rtEditor({ title: "Edit route", sub: "teleport-lab · 2 hops · used by 1 profile", name: "teleport-lab", used: "1 profile in 1 tool", hops: [{ k: "cmd", label: "tsh proxy ssh", open: true, body: rtFormCmd(), badge: bdg("warn", "Not confirmed") }, { k: "ssh", label: "lab-gw.internal:22", host: "lab-gw" }], foot: `<button class="b subtle">${ic("copy")}Duplicate</button>` })),
      notes: [
        ["Fields (§4.4)", "<p>Program, arguments one per row (no shell, no splitting), environment variables with a Secret tick, and a working directory. {host} and {port} are the only placeholders and are drawn as such.</p>"],
        ["What will run", "<p>A preview with the next address filled in, and the rules in one sentence: no shell, clean environment, secrets stay out of errors. Recipes (Teleport, Cloudflare Access, AWS SSM, GCP IAP) live in the guide and are marked unverified until someone runs them; the form links them from Program.</p>"],
        ["Not confirmed", "<p>The badge stays until the confirmation of §11.3 (next frames). A route that is not confirmed cannot be tested or used.</p>"],
      ] },
    { id: "routes-test-ok", group: "routes", title: "Routes · Test target, every hop answered",
      html: () => rtEditorFrame(rtEditor({ res: [["ok", "4 ms"], ["ok", "38 ms"], ["ok", "61 ms"], ["ok", "12 ms"]], scrolled: true, hops: rtSummary(RT_PROD, [{ status: rtOkStatus(4) }, { status: rtOkStatus(38) }, { status: rtOkStatus(61) }]),
        below: rtTest(RT_OK_ROWS, { total: "74 ms", alertHtml: rtNote("Reached the port, not the tool: Temporal's own answer is checked by Test connection in the profile.") }) })),
      notes: [
        ["Test (§9: routes.test)", "<p>A target host and port, and Test. One line per hop in order, then the target: what happened, and the time of that step. The last line means TCP reached, nothing more. The call has a 60 s limit.</p>"],
        ["Time", "<p>Per step; the total is the time a profile would take to connect now. No secret, key or argument appears in a result.</p>"],
      ] },
    { id: "routes-test-fail", group: "routes", title: "Routes · Test target, hop 2 fails",
      html: () => rtEditorFrame(rtEditor({ res: [["ok", "4 ms"], ["bad", "1.2 s"], ["neu"], ["neu"]], scrolled: true, hops: [{ ...RT_PROD[0], status: rtOkStatus(4) }, { ...RT_PROD[1], err: true, status: bdg("bad", "Authentication failed") }, { ...RT_PROD[2], status: bdg("neu", "Not tried") }],
        below: rtTest([[1, "socks", "proxy.corp:1080", rtRes("ok", "Connected"), "4 ms"], [2, "ssh", "bastion.prod:22", rtRes("bad", "Authentication failed"), "1.2 s"], [3, "ssh", "jump2.prod.internal:22", rtRes("neu", "Not tried"), "–"], [4, "", "temporal.prod.internal:7233", rtRes("neu", "Not tried"), "–"]],
          { alertHtml: rtErrAlert("Hop 2, SSH bastion.prod:22: authentication failed.", `bastion.prod accepted the connection but no key for <span class="mono">deploy</span> (offered ED25519 id_prod). Check the user name and that the key is in that user's <span class="mono">authorized_keys</span>. <button class="b subtle sm">${ic("code", "sm")}Open hop 2</button>`) }) })),
      notes: [
        ["Where it stops", "<p>The first failing hop ends the test; later hops say Not tried, so the line that matters is the only red one. The error names the hop, its kind and address, then says what to check. Kinds of failure: Auth, Connect, Forbidden (names the sshd setting), Timeout, HostKey.</p>"],
        ["Open hop 2", "<p>Opens that hop's form in place, so the fix is one click away.</p>"],
      ] },
    { id: "routes-trust", group: "routes", title: "Routes · Trust an SSH hop's host key, inline",
      html: () => rtEditorFrame(rtEditor({ res: [["ok", "4 ms"], ["warn", "31 ms"], ["neu"], ["neu"]], scrolled: true, hops: [{ ...RT_PROD[0], status: rtOkStatus(4) }, { ...RT_PROD[1], err: "warn", status: bdg("warn", "Host key not trusted") }, { ...RT_PROD[2], status: bdg("neu", "Not tried") }],
        below: rtTest([[1, "socks", "proxy.corp:1080", rtRes("ok", "Connected"), "4 ms"], [2, "ssh", "bastion.prod:22", rtRes("warn", "Host key not trusted yet"), "31 ms"], [3, "ssh", "jump2.prod.internal:22", rtRes("neu", "Not tried"), "–"], [4, "", "temporal.prod.internal:7233", rtRes("neu", "Not tried"), "–"]], { trust: rtTrust(false) }) })),
      notes: [
        ["Trust flow (§4.3, §10)", "<p>The first time an SSH hop is met, the test pauses under that hop's line with the algorithm and fingerprint, how to check it, and Trust and continue. Trusting saves the key in the SSH host (bastion-prod), not in this route or a profile, so every route and Docker host that uses it is trusted at once, and the test goes on. Nothing was sent to the host before this.</p>"],
        ["From a profile", "<p>When the unknown key shows up while a profile connects, the shell's host key dialog opens instead and says \"Jump host 2 (bastion.prod:22)\"; Trust saves into the SSH host all the same (§9, <span class=\"mono\">ToolError.hostKey.hop</span> names the hop, and the host it belongs to).</p>"],
      ] },
    { id: "routes-trust-changed", group: "routes", title: "Routes · A changed host key stops the test",
      html: () => rtEditorFrame(rtEditor({ res: [["ok", "4 ms"], ["bad", "29 ms"], ["neu"], ["neu"]], scrolled: true, hops: [{ ...RT_PROD[0], status: rtOkStatus(4) }, { ...RT_PROD[1], err: true, status: bdg("bad", "Host key changed") }, { ...RT_PROD[2], status: bdg("neu", "Not tried") }],
        below: rtTest([[1, "socks", "proxy.corp:1080", rtRes("ok", "Connected"), "4 ms"], [2, "ssh", "bastion.prod:22", rtRes("bad", "Host key changed"), "29 ms"], [3, "ssh", "jump2.prod.internal:22", rtRes("neu", "Not tried"), "–"], [4, "", "temporal.prod.internal:7233", rtRes("neu", "Not tried"), "–"]], { trust: rtTrust(true) }) })),
      notes: [
        ["Changed, not new", "<p>Danger colour, both fingerprints, and the sentence \"Nothing was sent to it\". The safe button (Keep the old key) is the default; replacing it is the red one and names what it does, including how many hops and Docker hosts use that SSH host.</p>"],
      ] },
    { id: "routes-command-confirm", group: "routes", title: "Routes · Confirm a command hop after an import",
      html: () => rtSettingsFrame(rtList({ hover: 2 }), rtCommandConfirm(false)),
      notes: [
        ["Confirmation (§11.3, choice j)", "<p>A command hop that arrived by import cannot run until a person has read it: the program (and where it was found), who it runs as and on which machine, the environment with secrets hidden, and every argument exactly as passed. The confirmation is stored with the route.</p>"],
        ["Wording", "<p>The button says what it allows, not \"OK\". Cancel leaves the route saved and unusable, marked Not confirmed in the list and in Connect through.</p>"],
      ] },
    { id: "routes-command-changed", group: "routes", title: "Routes · Confirm again when a command changed",
      html: () => rtSettingsFrame(rtList({ hover: 2 }), rtCommandConfirm(true)),
      notes: [
        ["After a change", "<p>Changing the program, an argument or an environment name asks again, and shows what changed as a diff of the arguments, with a line that says what the change does when it is a known risky flag. Editing a secret's value does not ask.</p>"],
        ["Later", "<p>With permissions (DOC-25), creating and confirming a command hop becomes <span class=\"mono\">profiles.hostAccess</span>, admin only by default; this dialog is where that refusal would show.</p>"],
      ] },
    { id: "routes-delete", group: "routes", title: "Routes · Delete a route that profiles use",
      html: () => rtSettingsFrame(rtList({ hover: 0 }), rtDelete()),
      notes: [
        ["Deleting (§8.1)", "<p>Asks first and lists the profiles. Afterwards they show <b>Route missing</b> (see Errors) and wait for a choice; none is silently turned into Direct, which would send a production connection around its proxy.</p>"],
        ["Secrets", "<p>Only the route's own secrets (proxy passwords, secret command variables) go with it. The SSH hosts it used stay, so deleting a route never loses a key. Export carries routes but never secrets.</p>"],
      ] },
    { id: "routes-connect-menu", group: "routes", title: "Routes · Connect through, in a profile (Temporal)",
      html: () => rtTemporalFrame(rtTemporalSheet({ menu: true })),
      notes: [
        ["The field (§10)", "<p>A select in the profile sheet of every tool: Direct (the default), the routes with their kinds, and New route…, which opens the editor over this sheet and returns here with the new route chosen. A route whose command is not confirmed shows the badge and cannot be picked until it is.</p>"],
        ["One route per profile", "<p>Also for tools with several servers (NATS seed servers, Kafka bootstrap): decision (g).</p>"],
      ] },
    { id: "routes-connect-test", group: "routes", title: "Routes · Connect through, hop line and Test connection",
      html: () => rtTemporalFrame(rtTemporalSheet({ tested: true }), "prod-cluster · via route <b>prod</b>"),
      notes: [
        ["Hop line", "<p>Under the select: the hops as chips and Edit route. It answers \"what does this profile go through\" without opening Settings.</p>"],
        ["Test connection", "<p>Runs the route to the profile's address, then the tool's own check, and reports both with their times. A failure names the hop (next frames).</p>"],
      ] },
    { id: "routes-error-hop", group: "routes", title: "Routes · Error: hop 2 refused the login",
      html: () => rtFailBar(frame("", tabsTemporal("list"), drawerA("temporal") + rtFailTree("temporal", "prod-cluster", "local-dev") + content(rtErrorPage({ title: "Cannot connect to prod-cluster", lead: "Temporal at temporal.prod.internal:7233, through the route <b>prod</b>. Nothing reached the tool.",
        diagram: rtDiagram(RT_PROD, { res: [["ok", "4 ms"], ["bad", "1.2 s"], ["neu"], ["neu"]], caption: "Hop 2 answered but refused the login; the hops after it were not tried." }),
        advice: `<span><b>Hop 2, SSH bastion.prod:22: authentication failed.</b></span><span class="muted">bastion.prod accepted the connection but no key for deploy. Check the user and the key of the SSH host bastion-prod. 2 more profiles use the route prod and will fail the same way.</span>` })), "temporal", "prod-cluster via prod"))
        .replace("Temporal · prod-cluster via prod", "Temporal · prod-cluster · via route <b>prod</b>"),
      notes: [
        ["Error state (§10)", "<p>The title says what failed, the lead names the target and the route, and the table shows each hop with its result so the failing one is obvious. The red box says what to check. The status bar names the route beside the connection (\"via route prod\").</p>"],
        ["Edit route", "<p>The primary action opens the route editor with the failing hop open; Retry runs it again. A profile that uses a route never hides the route from its own error.</p>"],
      ] },
    { id: "routes-error-forbidden", group: "routes", title: "Routes · Error: a jump host forbids forwarding",
      html: () => rtFailBar(frame("", tabsDocker("Containers"), drawerA("docker") + rtFailTree("docker", "build-host", "edge-01") + content(rtErrorPage({ title: "Cannot connect to build-host", lead: "Docker over SSH at docker1.prod.internal:22, through the route <b>prod</b>.",
        diagram: rtDiagram(RT_PROD, { target: { host: "docker1.prod.internal", port: "22" }, res: [["ok", "4 ms"], ["ok", "38 ms"], ["ok", "44 ms"], ["bad", "8 ms", "edge"]], caption: "The logins of hops 2 and 3 worked; hop 3 then refused to open a channel to the target." }),
        advice: `<span><b>Hop 3, SSH jump2.prod.internal:22: forwarding refused.</b> The server answered "administratively prohibited".</span><span class="muted">Set <span class="mono">AllowTcpForwarding yes</span> in that host's sshd_config, and make sure <span class="mono">PermitOpen</span> lists docker1.prod.internal:22. Reload sshd, then retry.</span>` })), "docker", "build-host via prod"))
        .replace("Docker · build-host via prod", "Docker · build-host · via route <b>prod</b>"),
      notes: [
        ["Forbidden (§4.3)", "<p>sshd's refusal to open a forwarding channel is its own kind of error, so the advice names the setting that caused it (AllowTcpForwarding, PermitOpen) instead of \"connection failed\".</p>"],
      ] },
    { id: "routes-error-missing", group: "routes", title: "Routes · Error: the route was deleted",
      html: () => rtFailBar(frame("", tabsTemporal("list"), drawerA("temporal") + rtFailTree("temporal", "prod-cluster", "local-dev") + content(`<div class="pg"><div class="empty-state">
          ${ic("flow", "es-ic")}<h2 class="pg-title">prod-cluster connects through a route that no longer exists</h2>
          <p class="pg-sub" style="white-space: normal; max-width: 600px; text-align: center">The route <b>prod</b> was deleted on 24 Nov. The profile still names it. Nothing was sent anywhere, and the profile will not connect Direct unless you choose that.</p>
          <div style="display: flex; gap: var(--by-space-inline-md)"><button class="b primary">${ic("flow")}Choose a route…</button><button class="b">${ic("add")}New route…</button><button class="b">${ic("plug-connected")}Connect Direct…</button></div>
          <dl class="kv" style="margin-top: var(--by-space-stack-lg)"><dt>Profile</dt><dd>prod-cluster · Temporal</dd><dt>Address</dt><dd class="mono">temporal.prod.internal:7233</dd><dt>Route</dt><dd class="mono">prod ${bdg("bad", "missing")}</dd></dl>
        </div></div>`), "temporal", "prod-cluster")),
      notes: [
        ["Route missing (§8.1)", "<p>Reached by deleting a route or importing a profile whose route is not in this workspace. \"Connect Direct…\" is a choice with its own confirmation; it never happens by default.</p>"],
      ] },
    { id: "routes-docker-ssh", group: "routes", title: "Routes · Docker: Transport SSH, through a route",
      html: () => rtDockerFrame(rtDockerSheet("ssh")),
      notes: [
        ["Transport (§6, §10)", "<p>A segmented control at the top of the Docker host sheet: SSH (where every existing profile opens), Local socket, TCP. For SSH the sheet no longer holds the login: it chooses an SSH host and says where Docker's socket is on it, plus Connect through. Existing profiles migrate to one SSH host each.</p>"],
        ["Through a route (§6.4)", "<p>The route reaches the Docker host's sshd; Docker's own SSH login then runs over that stream, with its own host key.</p>"],
      ] },
    { id: "routes-docker-socket", group: "routes", title: "Routes · Docker: Transport Local socket",
      html: () => rtDockerFrame(rtDockerSheet("socket", { menu: true })),
      notes: [
        ["Socket (§6.2)", "<p>A path field with the usual places: Docker Engine, Docker Desktop, Colima, OrbStack, rootless, Podman, and the Windows named pipe. ~ expands on the server only in this field.</p>"],
        ["Say it plainly (§11.4)", "<p>The warning is not behind a link: whoever can open this page is root on the machine. There is no Connect through here; the note says why instead of leaving a disabled field (choice y).</p>"],
      ] },
    { id: "routes-docker-tcp-tls", group: "routes", title: "Routes · Docker: Transport TCP with TLS",
      html: () => rtDockerFrame(rtDockerSheet("tcp-tls")),
      notes: [
        ["TCP with TLS (§6.3)", "<p>Host, port (2376), a pinned CA, a client certificate and its key (a secret), and an optional server name for verification. There is no \"skip verification\" and no field that would add one.</p>"],
        ["Through a route", "<p>Yes: the route reaches the API port, and TLS runs end to end to the daemon.</p>"],
      ] },
    { id: "routes-docker-tcp-plain", group: "routes", title: "Routes · Docker: plain TCP and its warning",
      html: () => rtDockerFrame(rtDockerSheet("tcp-plain"), rtWarnTree()),
      notes: [
        ["Allowed with a warning (decision 4)", "<p>Turning TLS off shows what it means in red, and Save stays off until the person ticks that they accept it for this profile. The tick is recorded with the profile (who, when).</p>"],
        ["Afterwards", "<p>The profile carries an <b>Unencrypted</b> badge in the tree (behind the sheet), in the profile list and on the Host page (next frame).</p>"],
      ] },
    { id: "routes-docker-host-plain", group: "routes", title: "Routes · Docker: the Host page of an unencrypted profile",
      html: () => frame("", tabsDocker("edge-02").map((t) => (t.title === "build-host" ? { ...t, title: "edge-02", sel: true } : t)), railA("docker") + content(rtDockerHostPlain()), "docker", "edge-02"),
      notes: [
        ["Host page (§6.3)", "<p>The header badge, the connection line (tcp://… · no TLS · Direct) and a banner that says what it means and how to remove it: TLS, or a route with an SSH hop. The banner stays; it cannot be dismissed while the profile is unencrypted.</p>"],
      ] },
  );


