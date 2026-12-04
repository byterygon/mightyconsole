
  // ---------- The map: one tree per owner, rooted at this server ----------
  // id: [name, address, icon or tool, x, y]
  const NODES = {
    srv: ["This server", "mightyconsole", "server", 12, 250],
    b: ["jump-b", "jump-b.example:22", "window-console", 259, 150],
    c: ["host-c", "host-c.internal:22", "window-console", 506, 150],
    px: ["corp-proxy", "proxy.corp:3128", "globe", 259, 350],
    nats: ["orders-nats", "10.0.0.5:4222", "tool:nats", 753, 60],
    kafka: ["orders-kafka", "10.0.0.9:9092", "tool:kafka", 753, 130],
    dock: ["c-docker", "/var/run/docker.sock", "tool:docker", 753, 200],
    temporal: ["temporal-prod", "temporal.corp:7233", "tool:temporal", 506, 350],
    lab: ["lab-nats", "nats.lab.example:4222", "tool:nats", 259, 440],
    c2: ["host-c-2", "host-c.internal:22", "window-console", 506, 270],
  };
  // [from, to, method]
  const LINES = [["srv", "b", "TCP"], ["b", "c", "SSH command"], ["c", "nats", "SSH channel"], ["c", "kafka", "SSH channel"], ["c", "dock", "SSH socket"], ["srv", "px", "TCP"], ["px", "temporal", "HTTP CONNECT"], ["srv", "lab", "TCP"]];
  const nodeIcon = (i) => (i.startsWith("tool:") ? mk(i.slice(5), "sm") : ic(i, "sm"));
  function mapView({ lines = LINES, cls = {}, lcls = {}, flags = {}, hide = [], extra = "", ghost = "", handle = "", chip = false, move = {} } = {}) {
    const shown = Object.keys(NODES).filter((k) => !hide.includes(k) && (k !== "c2" || "c2" in cls));
    const pos = (k) => [NODES[k][3] + (move[k]?.[0] ?? 0), NODES[k][4] + (move[k]?.[1] ?? 0)];
    let paths = "", labels = "";
    for (const [f, t, m] of lines) {
      if (!shown.includes(f) || !shown.includes(t)) continue;
      const [fx, fy] = pos(f), [tx, ty] = pos(t);
      const x1 = fx + 156, y1 = fy + 24, x2 = tx, y2 = ty + 24, mx = x1 + (x2 - x1) / 2;
      const c = lcls[t] ?? "";
      paths += `<path class="${c}" d="M${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}"/>`;
      // The label sits near the destination: one line into each thing, so it never meets another.
      labels += `<span class="lbl ${c}" style="left: ${x2 - Math.min(46, (x2 - x1) / 2)}px; top: ${y2 - (y2 === y1 ? 0 : (y2 > y1 ? 6 : -6))}px">${c === "wait" ? "Not confirmed" : m}</span>`;
    }
    const boxes = shown.map((k) => {
      const [n, a, i] = NODES[k], [x, y] = pos(k);
      return `<div class="node${k === "srv" ? " root" : ""} ${cls[k] ?? ""}" style="left: ${x}px; top: ${y}px">${nodeIcon(i)}<span class="nt"><b>${n}</b><span>${a}</span></span>${flags[k] ? `<span class="flag">${flags[k]}</span>` : ""}${handle === k ? '<span class="hdl"></span>' : ""}</div>`;
    }).join("");
    return `<div class="map" role="group" aria-label="Network map: how each thing is reached from this server"><svg class="lines">${paths}${ghost}</svg>${labels}${boxes}${chip ? `<div class="node chip" style="left: 259px; top: 530px">${ic("chevron-right", "sm")}<span>bastion-eu · 12 connections</span></div>` : ""}${extra}</div>`;
  }

  // ---------- The path figure: the walk from this server to one thing ----------
  // steps: [name, method into it, state?]
  const path = (steps) => `<div class="path" role="img" aria-label="Path: This server, ${steps.map((s) => `${s[1]} to ${s[0]}`).join(", ")}"><span class="pn">${ic("server", "sm")}This server</span>${steps.map(([n, m, st]) => `<span class="pa"><span>${m}</span>${ic("arrow-right", "sm")}</span><span class="pn ${st ?? ""}">${n}</span>`).join("")}</div>`;
  const result = (rows) => `<div class="res" role="status">${rows.map(([ok, text, ms]) => `<div>${ic(ok === null ? "subtract" : ok ? "checkmark-circle" : "error-circle", `sm ${ok === null ? "" : ok ? "good" : "bad"}`)}<span>${text}</span><span class="ms">${ms}</span></div>`).join("")}</div>`;

  // ---------- Settings → Network ----------
  const SET_TABS = [["appearance", "Appearance"], ["live", "Live views"], ["profiles", "Profiles"], ["network", "Network"], ["advanced", "Advanced"]];
  function vtabs(tabs, on, panes) {
    return `<div class="vt" data-vt><div class="vt-l" role="tablist" aria-orientation="vertical">${tabs.map(([k, l]) => `<div class="vt-i${k === on ? " sel" : ""}" role="tab">${l}</div>`).join("")}</div><div class="vt-p">${panes[on]}</div></div>`;
  }
  const sdlg = (title, desc, body) => `<div class="scrim"></div><div class="sd" role="dialog" aria-label="${title}"><button class="b ib x" aria-label="Close">${ic("dismiss")}</button><div class="sd-h"><h2 class="sd-t">${title}</h2><p class="sd-d">${desc}</p></div><div class="sd-b">${body}</div><div class="sd-f"><button class="b primary">Close</button></div></div>`;
  const row = (icon, name, sub, flag = "") => `<div class="sr">${ic(icon)}<div class="sr-t"><span class="lb">${name} ${flag}</span><span class="ds">${sub}</span></div></div>`;
  const listPanel = () => `<div class="in">${ic("filter", "sm")}<span class="t">Filter by name or address</span></div>
    <h3>SSH hosts</h3>${row("window-console", "jump-b", "deploy · from This server · 4 below")}${row("window-console", "host-c", "ops · from jump-b · 3 below")}
    <h3>Proxies</h3>${row("globe", "corp-proxy", "HTTP CONNECT · from This server · 1 below")}
    <p class="cap">Connections are edited in their own forms.${inf("Each connection has Reached from too; dragging a line to it here edits the same thing.")}</p>`;
  function network({ map, side = listPanel(), notice = "", status = "Drag from the dot on a node to the thing it should reach. Click a thing to see how it is reached." }) {
    const bar = `<div class="net-bar">${sel("Owner: Personal")}<button class="b sm">${ic("add", "sm")}SSH host</button><button class="b sm">${ic("add", "sm")}Proxy</button><button class="b sm">${ic("add", "sm")}Connection${ic("chevron-down", "sm")}</button><span class="flex"></span><span class="small">${status}</span></div>`;
    return sdlg("Settings", "Changes apply at once.", vtabs(SET_TABS, "network", { network: `${notice}${bar}<div class="net-body">${map}<aside class="side" aria-label="Details">${side}</aside></div>` }));
  }
  const back = `<button class="b subtle sm" style="align-self: flex-start">${ic("arrow-left", "sm")}SSH hosts and proxies</button>`;
  const CMD = "ssh -o BatchMode=yes -W localhost:{port} host-c";
  const PATH_C = [["jump-b", "TCP"], ["host-c", "SSH command"]];
