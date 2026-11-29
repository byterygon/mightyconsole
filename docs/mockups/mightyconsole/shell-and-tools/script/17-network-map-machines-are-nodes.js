  // ---------- Network map: machines are nodes, ways of reaching them are links (interactive) ----------
  // A link A -> B says how A opens a stream to B. A route is a path of links from this server. Nothing here is saved.
  const RT_MAP_W = 960, RT_MAP_H = 610;
  const RT_NK = { server: ["server", "This server"], host: ["lock-closed", "SSH host"], socks: ["flow", "SOCKS5 proxy"], http: ["globe", "HTTP proxy"], target: ["plug-connected", "Target"] };
  const RT_LM = { tcp: "Direct TCP", cmd: "Local command", ssh: "SSH channel", exec: "SSH command", connect: "Proxy CONNECT" };
  const rtqe = (s) => esc(String(s)).replace(/"/g, "&quot;");
  const rtMapSeed = () => ({
    n: 20, sel: null, conn: null, hover: null, res: null, msg: "",
    nodes: [
      { id: "srv", k: "server", name: "This server", addr: "ops-gw-01", x: 80, y: 300 },
      { id: "proxy", k: "socks", name: "corp-socks", addr: "proxy.corp:1080", x: 290, y: 120, auth: "Username and password · set" },
      { id: "lab", k: "host", name: "lab-gw", addr: "lab-gw.internal:22", x: 290, y: 300, user: "ops", auth: "ssh-agent", key: "ED25519 · SHA256:Hn2cX8…Lw5Q · trusted 3 Nov", noFwd: true },
      { id: "http", k: "http", name: "corp-http", addr: "proxy.corp:3128", x: 290, y: 480, auth: "Username and password · set" },
      { id: "bast", k: "host", name: "bastion-prod", addr: "bastion.prod:22", x: 500, y: 210, user: "deploy", auth: "Private key · id_prod", key: "ED25519 · SHA256:q7Lw3G…YoV0E · trusted 12 Nov" },
      { id: "nats", k: "target", name: "edge-nats", addr: "nats.staging.internal:4222", x: 500, y: 390, used: "NATS · edge-nats" },
      { id: "lg", k: "target", name: "agents-dev", addr: "langgraph.corp:8123", x: 500, y: 560, used: "LangGraph · agents-dev" },
      { id: "jump", k: "host", name: "jump2-prod", addr: "jump2.prod.internal:22", x: 710, y: 120, user: "deploy", auth: "Private key · id_prod", key: "ED25519 · SHA256:Zk4u1P…e7Hs · trusted 12 Nov" },
      { id: "dock", k: "host", name: "docker1-prod", addr: "docker1.prod.internal:22", x: 710, y: 300, user: "deploy", auth: "Private key · id_prod", key: "ED25519 · SHA256:Vb8nQ2…c1Dm · trusted 12 Nov", used: "Docker · build-host" },
      { id: "temp", k: "target", name: "prod-cluster", addr: "temporal.prod.internal:7233", x: 880, y: 40, used: "Temporal · prod-cluster" },
    ],
    edges: [
      { id: "e1", a: "srv", b: "proxy", m: "tcp", ok: true, routes: ["prod"] },
      { id: "e2", a: "proxy", b: "bast", m: "connect", ok: true, routes: ["prod"] },
      { id: "e3", a: "bast", b: "jump", m: "ssh", ok: true, routes: ["prod"] },
      { id: "e4", a: "jump", b: "temp", m: "ssh", ok: true, routes: ["prod"] },
      { id: "e5", a: "jump", b: "dock", m: "ssh", ok: true, routes: ["prod"] },
      { id: "e6", a: "bast", b: "dock", m: "exec", ok: false, cmd: "nc {host} {port}", routes: [] },
      { id: "e7", a: "srv", b: "lab", m: "cmd", ok: true, prog: "tsh", args: "proxy\nssh\n--cluster=lab\nops@{host}:{port}", routes: ["teleport-lab"] },
      { id: "e8", a: "lab", b: "nats", m: "ssh", ok: true, routes: [] },
      { id: "e9", a: "srv", b: "http", m: "tcp", ok: true, routes: ["corp-proxy"] },
      { id: "e10", a: "http", b: "lg", m: "connect", ok: true, routes: ["corp-proxy"] },
    ],
    via: { proxy: "e1", bast: "e2", jump: "e3", temp: "e4", dock: "e5", lab: "e7", nats: "e8", http: "e9", lg: "e10" },
  });
  const rtMapPreset = (id) => {
    const S = rtMapSeed();
    if (id === "map") S.sel = { t: "n", id: "temp" };
    if (id === "edge") S.sel = { t: "e", id: "e7" };
    if (id === "add") { S.sel = { t: "n", id: "bast" }; S.conn = { from: "bast", x: 505, y: 372 }; S.hover = "nats"; }
    if (id === "test") { S.sel = { t: "n", id: "nats" }; S.res = { e7: { s: "ok", ms: "38 ms" }, e8: { s: "bad", t: "Forwarding refused: AllowTcpForwarding is off on lab-gw", hint: true } }; S.msg = "The test stopped at lab-gw → edge-nats."; }
    return S;
  };
  const rtNode = (S, id) => S.nodes.find((n) => n.id === id);
  const rtEdge = (S, id) => S.edges.find((e) => e.id === id);
  const rtMethods = (n) => (n.k === "server" ? ["tcp", "cmd"] : n.k === "host" ? ["ssh", "exec"] : ["connect"]);
  const rtEdgeLabel = (S, e) => { const A = rtNode(S, e.a); return e.m === "connect" ? (A.k === "socks" ? "SOCKS5" : "HTTP CONNECT") : e.m === "cmd" ? "command" : e.m === "tcp" ? "TCP" : e.m === "ssh" ? "SSH channel" : "SSH command"; };
  const rtHalf = (n) => (n.k === "server" ? [58, 23] : [75, 23]);
  function rtMapPath(S, id) {
    const out = []; const seen = new Set(); let cur = id;
    while (cur !== "srv" && S.via[cur] && !seen.has(cur)) { seen.add(cur); const e = rtEdge(S, S.via[cur]); if (!e) break; out.unshift(e); cur = e.a; }
    return { edges: out, ok: cur === "srv" };
  }
  function rtReach(S, from, to) { const seen = new Set(); const go = (x) => { if (x === to) return true; if (seen.has(x)) return false; seen.add(x); return S.edges.filter((e) => e.a === x).some((e) => go(e.b)); }; return go(from); }
  function rtCanLink(S, a, b) {
    const A = rtNode(S, a), B = rtNode(S, b);
    if (!A || !B || a === b) return "Pick another node.";
    if (A.k === "target") return `${A.name} is a target: nothing is reached through it.`;
    if (B.k === "server") return "Nothing connects into this server.";
    if (S.edges.some((e) => e.a === a && e.b === b)) return `${A.name} already reaches ${B.name}.`;
    if (rtReach(S, b, a)) return "That would make a loop.";
    return "";
  }
  function rtAddEdge(S, a, b) {
    const A = rtNode(S, a), m = rtMethods(A)[0];
    const e = { id: "e" + ++S.n, a, b, m, ok: m === "tcp" || m === "connect", routes: [] };
    S.edges.push(e); if (!S.via[b]) S.via[b] = e.id; return e;
  }
  function rtSetMethod(S, e, m) {
    e.m = m; e.ok = m === "tcp" || m === "ssh" || m === "connect";
    if (m === "cmd" && !e.prog) { e.prog = "cloudflared"; e.args = "access\nssh\n--hostname\n{host}"; }
    if (m === "exec" && !e.cmd) e.cmd = "nc {host} {port}";
    S.res = null;
  }
  function rtDropEdge(S, id) {
    const e = rtEdge(S, id); if (!e) return; S.edges = S.edges.filter((x) => x.id !== id);
    if (S.via[e.b] === id) { const alt = S.edges.find((x) => x.b === e.b); if (alt) S.via[e.b] = alt.id; else delete S.via[e.b]; }
    S.res = null;
  }
  const rtSub = (n) => (n.k === "target" ? rtSplit(n.addr).host : n.k === "host" ? n.addr.replace(/:22$/, "") : n.addr);
  const rtSplit = (addr) => { const m = addr.match(/^(.*?)(?::(\d+))?$/); return { host: m[1], port: m[2] || "22" }; };
  const rtFill = (s, to) => s.replace(/\{host\}/g, rtSplit(to.addr).host).replace(/\{port\}/g, rtSplit(to.addr).port);
  function rtPreview(S, e) {
    const A = rtNode(S, e.a), B = rtNode(S, e.b);
    if (e.m === "cmd") return `${e.prog || "(program)"} ${(e.args || "").split("\n").filter(Boolean).map((t) => rtFill(t, B)).join(" ")}`.trim();
    if (e.m === "exec") return `${rtFill(e.cmd || "", B)}   # on ${A.addr.replace(/:22$/, "")}, as ${A.user}`;
    if (e.m === "ssh") return `direct-tcpip → ${rtSplit(B.addr).host}:${rtSplit(B.addr).port}   # through ${A.name}`;
    if (e.m === "connect") return `CONNECT ${B.addr}   # asked of ${A.name}`;
    return `TCP ${B.addr}   # from this machine`;
  }
  function rtEval(S, e) {
    const A = rtNode(S, e.a);
    if ((e.m === "cmd" || e.m === "exec") && !e.ok) return { s: "bad", t: "The command is not confirmed yet." };
    if (e.m === "ssh" && A.noFwd) return { s: "bad", t: `Forwarding refused: AllowTcpForwarding is off on ${A.name}`, hint: true };
    let h = 0; for (const c of e.id) h = (h * 31 + c.charCodeAt(0)) % 997;
    return { s: "ok", ms: 4 + (h % 58) + " ms" };
  }

  // ----- drawing -----
  function rtMapSvg(S) {
    const sel = S.sel, onPath = new Set(), pathE = new Set();
    let focusId = sel ? (sel.t === "n" ? sel.id : rtEdge(S, sel.id)?.b) : null;
    if (focusId && focusId !== "srv") { const p = rtMapPath(S, focusId); if (p.ok) { p.edges.forEach((e) => { pathE.add(e.id); onPath.add(e.a); onPath.add(e.b); }); } }
    const cand = (id) => (S.conn ? !rtCanLink(S, S.conn.from, id) : false);
    let o = "";
    for (const e of S.edges) {
      const A = rtNode(S, e.a), B = rtNode(S, e.b);
      const dx = B.x - A.x, dy = B.y - A.y, clip = (n, sx, sy) => { const [hw, hh] = rtHalf(n); const t = Math.min(hw / (Math.abs(sx) || 1e-9), hh / (Math.abs(sy) || 1e-9)); return { x: n.x + sx * t, y: n.y + sy * t }; };
      const p1 = clip(A, dx, dy), p2 = clip(B, -dx, -dy), len = Math.hypot(p2.x - p1.x, p2.y - p1.y) || 1, ux = (p2.x - p1.x) / len, uy = (p2.y - p1.y) / len;
      const q2 = { x: p2.x - ux * 9, y: p2.y - uy * 9 };
      const r = S.res?.[e.id], alt = S.via[e.b] !== e.id, cls = [r ? r.s : "", pathE.has(e.id) ? "path" : "", alt ? "alt" : "", sel && sel.t === "e" && sel.id === e.id ? "sel" : ""].filter(Boolean).join(" ");
      let lab = rtEdgeLabel(S, e) + (r?.ms ? " · " + r.ms : ""), lw = lab.length * 6.1 + 16 + (!e.ok ? 12 : 0); const mx = (p1.x + p2.x) / 2, my = (p1.y + p2.y) / 2;
      if (lw > len - 2) { lab = r?.ms || rtDgTrunc(lab, Math.max(4, Math.floor((len - 36) / 6.1))); lw = lab.length * 6.1 + 16 + (!e.ok ? 12 : 0); }
      const ah = `${p2.x},${p2.y} ${p2.x - ux * 9 - uy * 4.5},${p2.y - uy * 9 + ux * 4.5} ${p2.x - ux * 9 + uy * 4.5},${p2.y - uy * 9 - ux * 4.5}`;
      o += `<g class="rt-me ${cls}" data-e="${e.id}" role="button" tabindex="0" aria-label="Link ${rtqe(A.name)} to ${rtqe(B.name)}, ${RT_LM[e.m]}${e.ok ? "" : ", not confirmed"}">
        <line class="hit" x1="${p1.x}" y1="${p1.y}" x2="${p2.x}" y2="${p2.y}"/><line class="ln" x1="${p1.x}" y1="${p1.y}" x2="${q2.x}" y2="${q2.y}"/><polygon class="ah" points="${ah}"/>
        <rect class="chip" x="${mx - lw / 2}" y="${my - 10}" width="${lw}" height="20" rx="10"/><text class="lab" x="${mx + (!e.ok ? 6 : 0)}" y="${my + 4}">${lab}</text>${!e.ok ? `<circle class="warn" cx="${mx - lw / 2 + 11}" cy="${my}" r="3.5"/>` : ""}</g>`;
    }
    if (S.conn) { const A = rtNode(S, S.conn.from); o += `<line class="rt-rb" x1="${A.x}" y1="${A.y}" x2="${S.conn.x}" y2="${S.conn.y}"/>`; }
    for (const n of S.nodes) {
      const [hw, hh] = rtHalf(n), r = n.id === "srv" ? null : S.res && S.via[n.id] && S.res[S.via[n.id]];
      const cls = ["rt-mn", n.k, sel && sel.t === "n" && sel.id === n.id ? "sel" : "", onPath.has(n.id) ? "path" : "", r ? r.s : "", S.conn ? (cand(n.id) ? "cand" : n.id === S.conn.from ? "from" : "dim") : "", S.hover === n.id && S.conn && cand(n.id) ? "hov" : ""].filter(Boolean).join(" ");
      const nm = rtDgTrunc(n.name, 16), sb = rtDgTrunc(rtSub(n), 23);
      o += `<g class="${cls}" data-n="${n.id}" role="button" tabindex="0" aria-label="${rtqe(n.name)}, ${RT_NK[n.k][1]}" transform="translate(${n.x - hw} ${n.y - hh})">
        <rect class="bx" width="${hw * 2}" height="${hh * 2}" rx="9"/><use class="i ic" href="#i-${RT_NK[n.k][0]}" x="8" y="8" width="14" height="14"/>
        <text class="nm" x="28" y="19">${rtqe(nm)}</text><text class="sb" x="9" y="37">${rtqe(sb)}</text>
        ${n.k !== "target" ? `<circle class="hd" data-hd="${n.id}" cx="${hw * 2}" cy="${hh}" r="6.5"/>` : ""}</g>`;
    }
    return o;
  }
  function rtMapPanel(S) {
    const sel = S.sel;
    const head = (icon, title, badge) => `<div class="rt-mp-h">${ic(icon)}<h3>${title}</h3>${badge || ""}</div>`;
    const prim = (cls, act, txt, extra = "") => `<button class="b ${cls}" data-act="${act}" ${extra}>${txt}</button>`;
    if (!sel) {
      return `${head("branch-fork", "Network map")}
        <p class="rt-mp-p">Every machine you reach is a node. A link says how one node opens a stream to the next: an SSH channel, a proxy CONNECT, a command. A route is a path of links from this server.</p>
        <ul class="rt-mp-l"><li><b>Connect</b> two nodes: drag from the dot on the right of a node to another node.</li><li><b>Set a method</b> or a proxy command: click a link.</li><li><b>See a route</b>: click the node you want to reach.</li></ul>
        <div class="rt-mp-k"><span class="k ok"></span>reached <span class="k bad"></span>failed <span class="k path"></span>route to the selected node <span class="k alt"></span>other way in</div>`;
    }
    if (sel.t === "n") {
      const n = rtNode(S, sel.id), inc = S.edges.filter((e) => e.b === n.id), p = rtMapPath(S, n.id), out = S.nodes.filter((x) => x.id !== n.id && !rtCanLink(S, n.id, x.id));
      let h = head(RT_NK[n.k][0], `<input class="rt-inp rt-mp-name" data-f="name" value="${rtqe(n.name)}" aria-label="Name"${n.k === "server" ? " disabled" : ""}>`, bdg("neu", RT_NK[n.k][1]));
      h += `<dl class="kv rt-mp-kv"><dt>Address</dt><dd class="mono">${esc(n.addr)}</dd>`;
      if (n.k === "host") h += `<dt>User</dt><dd class="mono">${esc(n.user)}</dd><dt>Authentication</dt><dd>${esc(n.auth)}</dd><dt>Host key</dt><dd class="mono">${esc(n.key)}</dd>${n.noFwd ? `<dt>Forwarding</dt><dd>${bdg("warn", "AllowTcpForwarding no")}</dd>` : ""}`;
      if (n.k === "socks" || n.k === "http") h += `<dt>Authentication</dt><dd>${esc(n.auth)}</dd>`;
      if (n.used) h += `<dt>Used by</dt><dd>${esc(n.used)}</dd>`;
      h += `</dl>`;
      if (n.k !== "server") {
        h += `<div class="rt-mp-s"><span class="sec-t">Reach it via</span>${inc.length ? inc.map((e) => `<button class="rt-via${S.via[n.id] === e.id ? " on" : ""}" data-act="via" data-e="${e.id}" aria-pressed="${S.via[n.id] === e.id}"><span class="r"></span><span>${esc(rtNode(S, e.a).name)} <span class="muted">· ${rtEdgeLabel(S, e)}</span></span></button>`).join("") : `<span class="muted">No link reaches it yet. Drag a link from another node onto it.</span>`}</div>`;
        h += `<div class="rt-mp-s"><span class="sec-t">Route to here</span>${p.ok ? `<div class="rt-mp-steps">${p.edges.map((e, i) => { const r = S.res?.[e.id]; return `<div class="st ${r ? r.s : ""}"><span class="n">${i + 1}</span><span>${esc(rtNode(S, e.a).name)} → ${esc(rtNode(S, e.b).name)} <span class="muted">· ${rtEdgeLabel(S, e)}</span></span><span class="ms">${r ? (r.s === "run" ? "…" : r.ms || "failed") : ""}</span></div>${r && r.t ? `<div class="rt-mp-err">${esc(r.t)}${r.hint ? ` <button class="b subtle sm" data-act="fix" data-e="${e.id}">Use SSH command instead</button>` : ""}</div>` : ""}`; }).join("")}</div><div class="rt-acts">${prim("primary sm", "test", `${ic("play", "sm")}Test route`)}${prim("sm", "save", "Save as route…")}</div>` : `<span class="muted">${n.id === "srv" ? "This is where every route starts." : "No path from this server."}</span>`}</div>`;
      }
      if (n.k !== "target") h += `<div class="rt-mp-s"><span class="sec-t">Add a link from here</span><select class="rt-sel" data-act="link-to" aria-label="Connect ${rtqe(n.name)} to"><option value="">Connect to…</option>${out.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</select><span class="hint">Or drag from the dot on the node's right edge.</span></div>`;
      if (n.k !== "server") h += `<div class="rt-acts" style="margin-top: auto">${prim("subtle sm danger", "rm-node", `${ic("delete", "sm")}Remove node`)}</div>`;
      return h;
    }
    const e = rtEdge(S, sel.id), A = rtNode(S, e.a), B = rtNode(S, e.b), ms = rtMethods(A), r = S.res?.[e.id];
    let h = head("link", `${esc(A.name)} → ${esc(B.name)}`, e.ok ? "" : bdg("warn", "Not confirmed"));
    h += `<div class="rt-mp-s"><span class="sec-t">How ${A.k === "server" ? "this server" : esc(A.name)} reaches ${esc(B.name)}</span><span class="segb rt-mp-seg" role="radiogroup" aria-label="Method">${ms.map((m) => `<span role="radio" tabindex="0" aria-checked="${m === e.m}" class="${m === e.m ? "sel" : ""}" data-act="method" data-m="${m}">${RT_LM[m]}</span>`).join("")}</span>
      ${ms.length === 1 ? `<span class="hint">A proxy has one way: the CONNECT request. Its login is the proxy's own setting.</span>` : ""}</div>`;
    if (e.m === "cmd") h += `<div class="rt-mp-s"><label class="rt-lb">Program<input class="rt-inp mono" data-f="prog" value="${rtqe(e.prog || "")}" placeholder="tsh"></label>
      <label class="rt-lb">Arguments <span class="muted">one per line, no shell</span><textarea class="rt-ta mono" data-f="args" rows="4" spellcheck="false">${esc(e.args || "")}</textarea></label></div>`;
    if (e.m === "exec") h += `<div class="rt-mp-s"><label class="rt-lb">Command on ${esc(A.name)}<input class="rt-inp mono" data-f="cmd" value="${rtqe(e.cmd || "")}" placeholder="nc {host} {port}"></label><span class="hint">Runs as ${esc(A.user)} on ${esc(A.addr.replace(/:22$/, ""))}; its stdin and stdout are the stream. Use it when forwarding is off.</span></div>`;
    h += `<div class="rt-mp-s"><span class="sec-t">What will run</span><pre class="code rt-mp-pre" data-prev>${esc(rtPreview(S, e))}</pre><span class="hint">{host} and {port} are the next address, ${esc(B.addr)}.</span></div>`;
    if (e.m === "ssh") h += `<p class="rt-mp-p">Needs <span class="mono">AllowTcpForwarding</span> on ${esc(A.name)}. The login, key and host key are ${esc(A.name)}'s.</p>`;
    if (!e.ok) h += `<div class="rt-mp-warn">${ic("warning")}<div><b>This command has not been confirmed.</b> It runs ${e.m === "cmd" ? "on this machine" : "on " + esc(A.name)}, so read it first. It will not run until you do.<div class="rt-acts" style="margin-top: var(--by-space-stack-sm)">${prim("primary sm", "confirm", `${ic("checkmark", "sm")}Confirm it may run`)}</div></div></div>`;
    if (r && r.t) h += `<div class="rt-mp-err">${esc(r.t)}${r.hint ? ` <button class="b subtle sm" data-act="fix" data-e="${e.id}">Use SSH command instead</button>` : ""}</div>`;
    h += `<div class="rt-mp-s"><span class="sec-t">Used by routes</span>${e.routes.length ? `<div style="display: flex; gap: var(--by-space-inline-sm); flex-wrap: wrap">${e.routes.map((x) => bdg("neu", esc(x))).join(" ")}</div>` : `<span class="muted">No saved route yet</span>`}</div>`;
    h += `<div class="rt-acts" style="margin-top: auto">${prim("sm", "test-edge", `${ic("play", "sm")}Test this link`)}${prim("subtle sm danger", "rm-edge", `${ic("delete", "sm")}Remove link`)}</div>`;
    return h;
  }
  function rtMapBar(S) {
    const nn = S.nodes.length, ne = S.edges.length;
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Network map</h2><p class="pg-sub">${nn} nodes · ${ne} links · machines are nodes, the way one reaches the next is the link</p></div>
      <div class="pg-actions"><span class="rt-mb-l muted">Add</span><button class="b sm" data-act="add-host">${ic("add", "sm")}SSH host</button><button class="b sm" data-act="add-proxy">${ic("add", "sm")}Proxy</button><button class="b sm" data-act="add-target">${ic("add", "sm")}Target</button><button class="b sm" data-act="list">${ic("list", "sm")}As routes</button></div></div>
      <div class="rt-mp-msg" role="status">${S.conn ? `${ic("arrow-right", "sm")}<span>Release on a highlighted node to link ${esc(rtNode(S, S.conn.from).name)} to it with ${RT_LM[rtMethods(rtNode(S, S.conn.from))[0]]}.</span>` : S.msg ? `${ic("info", "sm")}<span>${esc(S.msg)}</span>` : `<span class="muted">Drag from the dot on a node to another node to link them. Click a link to set its method.</span>`}</div>`;
  }
  const rtMapHtml = (id) => `<div class="pg"><div class="rt-map" data-map="${id}"><div class="rt-map-top"></div><div class="rt-map-main"><div class="rt-map-cv"><svg class="rt-mapsvg" viewBox="0 0 ${RT_MAP_W} ${RT_MAP_H}" role="group" aria-label="Network map: machines as nodes, links between them"><defs></defs><g class="gm"></g></svg>
    <div class="rt-map-leg"><span><i class="ln"></i>link</span><span><i class="ln pth"></i>route to the selected node</span><span><i class="ln alt"></i>another way in</span><span><i class="dot"></i>drag to link</span></div></div><aside class="rt-map-panel" aria-label="Details"></aside></div></div></div>`;
  const rtMapFrame = (id) => frame("", rtTabs, railA("temporal") + content(rtMapHtml(id)), "temporal", "prod-cluster").replace('class="b ib" aria-label="Settings"', 'class="b ib pressed" aria-label="Settings"');

  // ----- behaviour -----
  function rtInitMaps() {
    document.querySelectorAll(".rt-map[data-map]").forEach((root) => {
      if (root._on) return; root._on = true;
      const S = rtMapPreset(root.dataset.map), svg = root.querySelector(".rt-mapsvg"), gm = root.querySelector(".gm"), top = root.querySelector(".rt-map-top"), panel = root.querySelector(".rt-map-panel");
      let drag = null, timers = [];
      const svgPart = () => { gm.innerHTML = rtMapSvg(S); };
      const draw = () => { top.innerHTML = rtMapBar(S); panel.innerHTML = rtMapPanel(S); svgPart(); };
      const pt = (ev) => { const p = svg.createSVGPoint(); p.x = ev.clientX; p.y = ev.clientY; return p.matrixTransform(svg.getScreenCTM().inverse()); };
      const nodeAt = (p) => S.nodes.find((n) => { const [hw, hh] = rtHalf(n); return Math.abs(p.x - n.x) <= hw + 4 && Math.abs(p.y - n.y) <= hh + 4; });
      const select = (s) => { S.sel = s; S.msg = ""; draw(); };
      const note = (m) => { S.msg = m; };
      const runTest = (edges, after) => {
        timers.forEach(clearTimeout); timers = []; S.res = {}; let i = 0;
        const step = () => {
          if (!root.isConnected) return;
          if (i >= edges.length) { note("The test reached the end of the route."); draw(); return; }
          const e = edges[i]; S.res[e.id] = { s: "run" }; draw();
          timers.push(setTimeout(() => { const r = rtEval(S, e); S.res[e.id] = r; if (r.s === "bad") { note(`The test stopped at ${rtNode(S, e.a).name} → ${rtNode(S, e.b).name}.`); draw(); return; } i++; step(); }, 420));
        };
        step();
      };
      svg.addEventListener("pointerdown", (ev) => {
        const hd = ev.target.closest("[data-hd]"), nd = ev.target.closest("[data-n]"), ed = ev.target.closest("[data-e]"), p = pt(ev);
        if (hd) { ev.preventDefault(); try { svg.setPointerCapture(ev.pointerId); } catch (_) { /* synthetic pointer */ } S.conn = { from: hd.dataset.hd, x: p.x, y: p.y }; S.hover = null; S.msg = ""; draw(); drag = { t: "conn" }; return; }
        if (nd) { try { svg.setPointerCapture(ev.pointerId); } catch (_) { /* synthetic pointer */ } const n = rtNode(S, nd.dataset.n); drag = { t: "node", id: n.id, dx: p.x - n.x, dy: p.y - n.y, sx: ev.clientX, sy: ev.clientY, moved: false }; return; }
        if (ed) { select({ t: "e", id: ed.dataset.e }); return; }
        select(null);
      });
      svg.addEventListener("pointermove", (ev) => {
        if (!drag) return; const p = pt(ev);
        if (drag.t === "conn") { S.conn.x = p.x; S.conn.y = p.y; const n = nodeAt(p); S.hover = n ? n.id : null; svgPart(); return; }
        if (!drag.moved && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < 4) return;
        drag.moved = true; const n = rtNode(S, drag.id); n.x = Math.max(70, Math.min(RT_MAP_W - 70, p.x - drag.dx)); n.y = Math.max(30, Math.min(RT_MAP_H - 30, p.y - drag.dy)); svgPart();
      });
      const end = (ev) => {
        if (!drag) return; const d = drag; drag = null;
        if (d.t === "conn") {
          const n = nodeAt(pt(ev)), from = S.conn.from; S.conn = null; S.hover = null;
          if (n) { const why = rtCanLink(S, from, n.id); if (why) { note(why); draw(); } else { const e = rtAddEdge(S, from, n.id); S.res = null; S.sel = { t: "e", id: e.id }; note(`Linked ${rtNode(S, from).name} to ${n.name}. Pick how below.`); draw(); } } else draw();
          return;
        }
        if (!d.moved) select({ t: "n", id: d.id }); else draw();
      };
      svg.addEventListener("pointerup", end); svg.addEventListener("pointercancel", end);
      svg.addEventListener("keydown", (ev) => {
        const el = ev.target.closest("[data-n],[data-e]"); if (!el) return;
        if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); select(el.dataset.n ? { t: "n", id: el.dataset.n } : { t: "e", id: el.dataset.e }); }
        if ((ev.key === "Delete" || ev.key === "Backspace") && el.dataset.e) { ev.preventDefault(); rtDropEdge(S, el.dataset.e); S.sel = null; note("Link removed."); draw(); }
      });
      root.addEventListener("click", (ev) => {
        const a = ev.target.closest("[data-act]"); if (!a || a.tagName === "SELECT") return; const act = a.dataset.act, sel = S.sel;
        if (act === "method") { const e = rtEdge(S, sel.id); rtSetMethod(S, e, a.dataset.m); draw(); return; }
        if (act === "via") { const e = rtEdge(S, a.dataset.e); S.via[e.b] = e.id; S.res = null; draw(); return; }
        if (act === "confirm") { rtEdge(S, sel.id).ok = true; note("Confirmed. The confirmation is saved with the link."); draw(); return; }
        if (act === "rm-edge") { rtDropEdge(S, sel.id); S.sel = null; note("Link removed. Routes that used it now say so."); draw(); return; }
        if (act === "rm-node") { const id = sel.id; S.edges.filter((e) => e.a === id || e.b === id).forEach((e) => rtDropEdge(S, e.id)); S.nodes = S.nodes.filter((n) => n.id !== id); S.sel = null; note("Node and its links removed."); draw(); return; }
        if (act === "test") { runTest(rtMapPath(S, sel.id).edges); return; }
        if (act === "test-edge") { runTest([rtEdge(S, sel.id)]); return; }
        if (act === "save") { note(`Saved as the route "${rtNode(S, sel.id).name}": ${rtMapPath(S, sel.id).edges.length} links. It appears in Routes.`); draw(); return; }
        if (act === "fix") { const e = rtEdge(S, a.dataset.e); rtSetMethod(S, e, "exec"); S.sel = { t: "e", id: e.id }; note("Switched to SSH command. Confirm it, then test again."); draw(); return; }
        if (act === "list") { note("Routes opens the list of saved paths, in order."); draw(); return; }
        if (act.startsWith("add-")) {
          const k = act === "add-host" ? "host" : act === "add-proxy" ? "socks" : "target", c = ++S.n, free = [[880, 440], [880, 540], [710, 440], [710, 540], [880, 360], [880, 200]].find(([x, y]) => !S.nodes.some((n) => Math.hypot(n.x - x, n.y - y) < 60)) || [880, 300];
          const n = { id: "n" + c, k, name: k === "host" ? "new-host-" + c : k === "socks" ? "new-proxy-" + c : "new-target-" + c, addr: k === "host" ? "new-host.internal:22" : k === "socks" ? "proxy.new:1080" : "service.internal:443", x: free[0], y: free[1], user: "deploy", auth: "Private key · not set", key: "not trusted yet" };
          S.nodes.push(n); S.sel = { t: "n", id: n.id }; note("Node added. Give it a name and an address, then drag a link to it."); draw();
        }
      });
      root.addEventListener("change", (ev) => {
        const t = ev.target; if (t.dataset.act !== "link-to" || !t.value) return;
        const why = rtCanLink(S, S.sel.id, t.value); if (why) { note(why); draw(); return; }
        const e = rtAddEdge(S, S.sel.id, t.value); S.res = null; S.sel = { t: "e", id: e.id }; note(`Linked. Pick how ${rtNode(S, e.a).name} reaches ${rtNode(S, e.b).name}.`); draw();
      });
      root.addEventListener("input", (ev) => {
        const f = ev.target.dataset.f; if (!f) return; const sel = S.sel;
        if (f === "name") { rtNode(S, sel.id).name = ev.target.value || "unnamed"; svgPart(); return; }
        const e = rtEdge(S, sel.id), was = e.ok; e[f] = ev.target.value; e.ok = false;
        if (was) { const pos = ev.target.selectionStart; draw(); const el = panel.querySelector(`[data-f="${f}"]`); if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch (_) { /* not a text field */ } } }
        else { const p = root.querySelector("[data-prev]"); if (p) p.textContent = rtPreview(S, e); svgPart(); }
      });
      draw();
    });
  }

  SCREENS.push(
    { id: "routes-map", group: "routes", rec: true, title: "Routes · The network map (interactive: drag, link, click)",
      html: () => rtMapFrame("map"),
      notes: [
        ["Machines are nodes, ways of reaching them are links", "<p>Every machine you can reach is a node: this server, SSH hosts, proxies, and the targets your profiles use. A link A \u2192 B says how A opens a stream to B: Direct TCP or a local command from this server, an SSH channel or an SSH command from an SSH host, a CONNECT from a proxy. A <b>route</b> is a path of links from this server, so the route editor and this map edit the same thing.</p>"],
        ["Try it", "<ul><li>Click a node: its route lights up, with each link's method and the choice of way in when there are two (<span class=\"mono\">docker1-prod</span> has two).</li><li>Drag a node to tidy; drag from the dot on its right edge onto another node to link them.</li><li>Click a link to set its method, or a proxy command.</li><li>Test route, Add (host, proxy, target), Remove: all work.</li></ul>"],
        ["Why a map", "<p>A machine is declared once and every way of reaching it is visible: the alternative path, the host that forbids forwarding, the proxy several routes share. Saving a path as a route keeps the ordered list of the editor.</p>"],
      ] },
    { id: "routes-map-edge", group: "routes", title: "Routes · A link's method and proxy command",
      html: () => rtMapFrame("edge"),
      notes: [
        ["Methods follow the source node", "<p>From this server: Direct TCP, or a <b>Local command</b> (OpenSSH's ProxyCommand: <span class=\"mono\">tsh proxy ssh</span>, <span class=\"mono\">cloudflared access ssh</span>). From an SSH host: an SSH channel, or an <b>SSH command</b> run on that host (<span class=\"mono\">nc {host} {port}</span>). From a proxy: the CONNECT request. Only the methods that make sense are offered.</p>"],
        ["Proxy command settings", "<p>Program, one argument per line (no shell), and a live line showing what will run with the next address filled in. A command link is <b>not confirmed</b> until a person reads it; editing it clears the confirmation.</p>"],
      ] },
    { id: "routes-map-add", group: "routes", title: "Routes · Linking two nodes by dragging",
      html: () => rtMapFrame("add"),
      notes: [
        ["Drag from the dot", "<p>Pressing the dot on a node's right edge starts a link; the nodes it may reach are outlined and the rest dim. Releasing on one creates the link with the first method that source allows, and opens it so the method can be changed. The list under \"Add a link from here\" does the same without a pointer.</p>"],
        ["Refusals say why", "<p>A target cannot connect onward, nothing connects into this server, no duplicate links, no loops. The message appears above the map, not in a dialog.</p>"],
      ] },
    { id: "routes-map-test", group: "routes", title: "Routes · Testing a route on the map",
      html: () => rtMapFrame("test"),
      notes: [
        ["Where it stopped", "<p>Test route walks the path link by link and colours each as it goes. Here the command link to lab-gw worked, then lab-gw refused to forward. The link and the node it could not reach turn red, and the panel names the sshd setting.</p>"],
        ["A fix on the spot", "<p>\"Use SSH command instead\" switches that link to a command run on lab-gw, which needs no forwarding, and asks to confirm it. Test again after.</p>"],
      ] },
  );
  {
    // Show the SSH hosts frames before the route editor ones.
    const order = ["routes-list", "routes-hosts", "routes-host-editor", "routes-host-in-use", "routes-map", "routes-map-edge", "routes-map-add", "routes-map-test", "routes-editor", "routes-editor-long", "routes-hop-http", "routes-hop-socks", "routes-hop-ssh", "routes-hop-pick", "routes-hop-exec", "routes-hop-command"];
    const rank = (id) => { const i = order.indexOf(id); return i < 0 ? 100 : i; };
    const routesOnly = SCREENS.filter((x) => x.group === "routes");
    routesOnly.sort((a, b) => rank(a.id) - rank(b.id));
    let k = 0;
    for (let i = 0; i < SCREENS.length; i++) if (SCREENS[i].group === "routes") SCREENS[i] = routesOnly[k++];
  }

