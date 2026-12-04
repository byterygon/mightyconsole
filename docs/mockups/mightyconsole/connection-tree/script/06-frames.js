
  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  const page = (inner = "") => `<div class="pg"><div class="pg-head"><div class="pg-titles"><h2 class="pg-title">Streams</h2><p class="pg-sub">orders-nats · via host-c</p></div></div>${inner}</div>`;
  const scr = (overlay = "", o = {}) => shell({ user: "bob", tabs: [{ tool: "nats", title: "Streams · orders-nats", sel: true, live: !o.state }], page: o.page ?? page(), status: ["nats", "orders-nats"], state: o.state, gearOn: o.gear, overlay });
  const net = (o, over = "") => scr(network(o) + over, { gear: true });
  const dlg = (inner, top = "18%") => `<div class="scrim" style="z-index: 11"></div><div class="dlg" role="dialog" style="z-index: 12; top: ${top}; width: 620px">${inner}</div>`;

  const nodeSide = ({ unconfirmed = false, test = false } = {}) => `${back}<h3>${ic("window-console")}host-c</h3>
    <p class="small">ops@host-c.internal:22 · private key · ED25519 SHA256:Zk2b…a81Q</p>
    ${reached("jump-b", { method: "SSH command", methods: ["SSH channel", "SSH command"] })}${cmdField()}
    ${unconfirmed ? al("warn", "warning", "Not confirmed", "Nothing behind host-c can be tested or connected until someone reads this command.", '<button class="b sm primary">Read and confirm…</button>') : '<p class="cap">Confirmed by Bob Nguyen, 4 Dec 2026.</p>'}
    ${path(PATH_C.map((s, i) => (unconfirmed && i === 1 ? [s[0], s[1], "later"] : s)))}
    <p class="small"><b>Below it:</b> orders-nats, orders-kafka, c-docker${test ? " · Test passed in 550 ms" : ""}</p>
    <div class="bar"><button class="b sm${unconfirmed ? " dis" : ""}">${ic("play", "sm")}Test</button><button class="b sm">${ic("edit", "sm")}Edit SSH host</button><button class="b sm danger" aria-label="Delete" title="Delete">${ic("delete", "sm")}</button></div>`;

  // 1 The map
  add("map", "net-tree", "Network · every thing has one line into it", () => net({ map: mapView({ chip: true }) }), [
    ["The tree", "<p>This server is the root. Each SSH host, proxy and connection has exactly one line into it, labelled with how it is opened. A path is read by walking the lines back to the server.</p>"],
    ["What went", "<p>The Routes list, the route editor, Connect through, targets kept in the browser and the choice between two ways in.</p>"],
    ["Many connections", "<p>A host's connections can be folded into one chip (bastion-eu · 12 connections).</p>"]]);
  add("map", "net-node", "Network · a host selected: how it is reached, edited in place", () => net({ map: mapView({ cls: { c: "sel" }, lcls: { b: "hi", c: "hi" } }), side: nodeSide({ test: true }) }), [
    ["Panel", "<p>Reached from, the method and its fields, the path, what hangs below, Test, Edit and Delete. The path to the selected thing lights up on the map.</p>"],
    ["Test", "<p>Follows the same lines a connection would, including host-c's login.</p>"]]);
  add("map", "net-drag", "Network · dragging a new line replaces the old one", () => net({
    map: mapView({ handle: "b", cls: { lab: "ok", temporal: "ok", px: "ok", dock: "ok", nats: "ok", kafka: "ok", srv: "no", c: "no" }, ghost: '<path class="ghost" d="M415 174 C 520 174, 200 464, 259 464"/>' }),
    status: "Release on lab-nats to reach it from jump-b (SSH channel). Its line from This server is replaced." }), [
    ["One way in", "<p>A drop never adds a second line: it moves the thing. Because lab-nats is a connection, releasing opens the question about its password (frame <code>net-drop</code>).</p>"],
    ["What can take the drop", "<p>Dimmed while dragging; hovering says why. Here: This server (nothing reaches it) and host-c (already reached from jump-b). Also off: a loop, another owner, a socket dragged to from a proxy.</p>"]]);
  add("map", "net-drop", "Network · dropping a line onto a connection asks about its password", () => net({ map: mapView({ cls: { lab: "sel" } }) }, dlg(
    `<h2 class="dt">Reach lab-nats from jump-b?</h2><p class="dd">Now: from This server, over TCP.</p>${path([["jump-b", "TCP"], ["lab-nats", "SSH channel"]])}
     ${al("warn", "warning", "Its saved password is removed", "Set it again here, or later in the connection's form.")}${field("Password", secret("Set a password"), "Write-only.")}
     <div class="df"><button class="b">Cancel</button><button class="b primary">Move lab-nats</button></div>`)), [
    ["A drop is a save", "<p>The same rule as the form: changing a connection's own Reached from removes its secrets unless they are set in the same step.</p>"]]);
  add("map", "net-unconfirmed", "Network · a command nobody has confirmed", () => net({ map: mapView({ cls: { c: "sel" }, lcls: { c: "wait" }, flags: { nats: bdg("warn", "Waiting"), kafka: bdg("warn", "Waiting"), dock: bdg("warn", "Waiting") } }), side: nodeSide({ unconfirmed: true }) }), [
    ["Blocked below", "<p>Everything behind an unconfirmed line is marked and cannot be tested or connected. It never falls back to Direct.</p>"]]);

  // 2 Forms
  add("forms", "form-host", "SSH host · Reached from, with Test through the path", () => scr(hostSheet({ test: true })), [
    ["Same edit, no map", "<p>The form and the map change the same line. Test now logs in through jump-b; today it dials host-c from the server and fails.</p>"]]);
  add("forms", "form-pick", "Reached from · the picker", () => scr(hostSheet({ menu: true })), [
    ["What is listed", "<p>This server, then SSH hosts and proxies of the same owner. A choice that would make a loop is off, with the reason.</p>"]]);
  add("forms", "form-local", "Reached from this server · a local command (ProxyCommand)", () => scr(localSheet()), [
    ["This server", "<p>Three ways: TCP, a local command (cloudflared, tsh, ssh -W) and the system proxy. A Docker connection may also be a unix socket on this server's own machine.</p>"],
    ["Confirmation", "<p>As today: not confirmed until read, then Test works.</p>"]]);
  add("forms", "form-local-no", "Reached from this server · without profiles.hostAccess", () => scr(localSheet({ allowed: false })), [
    ["Off, with the reason", "<p>Only TCP can be chosen. The rule is unchanged (DOC-23 (bn)).</p>"]]);
  add("forms", "form-proxy", "Proxy · reached from an SSH host", () => scr(proxySheet()), [
    ["Proxies", "<p>The same field. A thing reached from a proxy has one method, CONNECT, so no How is shown.</p>"]]);
  add("forms", "form-nats", "Connection · reached from host-c", () => scr(natsSheet()), [
    ["Address", "<p>Seen from the thing it is reached from. The path under the fields ends at the connection.</p>"]]);
  add("forms", "form-docker", "Docker · a unix socket on host-c", () => scr(dockerSheet()), [
    ["Transports", "<p>Unix socket and TCP. Today's SSH transport is a socket reached from an SSH host, so host-c is declared once and shared with NATS and Kafka.</p>"]]);
  add("forms", "form-docker-no", "Docker · a socket cannot sit behind a proxy", () => scr(dockerSheet({ refused: true })), [
    ["Refusal", "<p>Said at the field, with what to do instead; Test and Save are off.</p>"]]);

  // 3 Safety
  add("safe", "safe-impact", "Saving a change that others hang below", () => net({ map: mapView({ cls: { c: "sel" } }), side: nodeSide() }, dlg(
    `<h2 class="dt">Change how host-c is reached?</h2><p class="dd">3 connections go through it.</p>
     <div class="sr">${mk("nats", "sm")}<div class="sr-t"><span class="lb">orders-nats</span></div></div><div class="sr">${mk("kafka", "sm")}<div class="sr-t"><span class="lb">orders-kafka</span></div></div><div class="sr">${mk("docker", "sm")}<div class="sr-t"><span class="lb">c-docker</span></div></div>
     <span class="small">Now</span>${path(PATH_C)}<span class="small">After</span>${path([["corp-proxy", "TCP"], ["host-c", "HTTP CONNECT"]])}
     ${al("warn", "warning", "Their passwords are kept", "They will be sent along the new path.")}
     <div class="df"><button class="b">Cancel</button><button class="b primary">Change for all</button></div>`, "10%")), [
    ["When", "<p>Any change to a line, or to the address of a thing that has others below it. With nothing below, Save saves. On a shared or workspace tree the dialog also counts the connections you cannot see.</p>"],
    ["Decided", "<p>Secrets below are kept (DOC-29 Open question 1).</p>"]]);
  add("safe", "safe-secret", "A connection's own Reached from changes: its password goes", () => scr(natsSheet({ changed: true })), [
    ["Same rule as today", "<p>Changing a profile's route removes its secrets unless the same save sets them. Reached from takes that rule.</p>"]]);
  add("safe", "safe-confirm", "Reading and confirming a command", () => net({ map: mapView({ cls: { c: "sel" }, lcls: { c: "wait" } }), side: nodeSide({ unconfirmed: true }) }, dlg(
    `<h2 class="dt">Confirm the command into host-c</h2><p class="dd">It runs on jump-b as deploy, each time something behind host-c connects.</p>
     <pre class="code">ssh -o BatchMode=yes -W localhost:22 host-c</pre>
     <p class="small">Written: <code>${CMD}</code>. Used by orders-nats, orders-kafka and c-docker.</p>
     <div class="df"><button class="b">Cancel</button><button class="b primary">Confirm</button></div>`, "22%")), [
    ["Unchanged", "<p>The rule of DOC-23 (bm): a new or changed command starts not confirmed. Confirmed once here, it serves everything below.</p>"]]);
  add("safe", "safe-delete", "Delete refused while something hangs below", () => net({ map: mapView({ cls: { c: "sel" } }), side: nodeSide() }, dlg(
    `<h2 class="dt">host-c cannot be deleted</h2><p class="dd">3 connections are reached from it. Give them another Reached from, or delete them first.</p>
     <div class="sr">${mk("nats", "sm")}<div class="sr-t"><span class="lb">orders-nats</span></div><button class="b sm">Open</button></div><div class="sr">${mk("kafka", "sm")}<div class="sr-t"><span class="lb">orders-kafka</span></div><button class="b sm">Open</button></div><div class="sr">${mk("docker", "sm")}<div class="sr-t"><span class="lb">c-docker</span></div><button class="b sm">Open</button></div>
     <div class="df"><button class="b primary">Close</button></div>`)), [
    ["No broken chains", "<p>Deleting never leaves something reached from nothing, and never makes it Direct.</p>"]]);
  add("safe", "safe-move", "Moving to another owner", () => net({ map: mapView({ cls: { c: "sel" } }), side: nodeSide() }, dlg(
    `<h2 class="dt">Move host-c to payments</h2><p class="dd">A thing and everything on its path have one owner.</p>
     ${al("bad", "error-circle", "3 personal connections hang below it", "Move or re-point orders-nats, orders-kafka and c-docker first.")}
     ${field("Reached from, in payments", sel("Pick a host of payments"), "jump-b is yours; payments cannot go through it.")}
     <div class="df"><button class="b">Cancel</button><button class="b primary dis" disabled>Move to payments</button></div>`)), [
    ["Owners", "<p>Unchanged from today: each owner has its own tree (DOC-29 Open question 2). Both reasons show at once; Move stays off until both are cleared.</p>"]]);

  // 4 States
  add("state", "state-unreached", "A connection reached from nothing", () => scr("", { state: "Not connected", page: page(`<div class="pg-region" style="padding: var(--by-space-inset-lg)">${al("warn", "warning", "orders-nats is not reached from anything yet", "Its route was missing when Mightyconsole moved to the connection tree. It has not been connected directly.", '<button class="b sm primary">Choose Reached from…</button>')}</div>`) }), [
    ["Never Direct", "<p>An explicit state, distinct from This server. It replaces today's Route missing.</p>"]]);
  add("state", "state-failed", "A hop on the path fails", () => scr("", { state: "Failed", page: page(`<div class="pg-region" style="padding: var(--by-space-inset-lg); gap: var(--by-space-stack-md)">${al("bad", "error-circle", "Through host-c: Hop 1, jump-b ran the command and it ended", "ssh: connect to host host-c port 22: No route to host", '<button class="b sm">Retry</button><button class="b sm">Show on the map</button><button class="b sm">Edit host-c</button>')}${path([["jump-b", "TCP"], ["host-c", "SSH command", "bad"], ["orders-nats", "SSH channel", "later"]])}</div>`) }), [
    ["Naming", "<p>Messages name the machine on the path, not a route: “Through host-c”.</p>"]]);

  // 5 Migration
  const migratedList = () => `<h3>SSH hosts</h3>${row("window-console", "jump-b", "deploy · from This server · 3 below")}${row("window-console", "host-c", "ops · from This server · 1 below")}${row("window-console", "host-c-2", "ops · from jump-b · 2 below", bdg("info", "Copy"))}<h3>Proxies</h3>${row("globe", "corp-proxy", "HTTP CONNECT · from This server · 1 below")}`;
  add("migrate", "migrate", "After the update: the same paths, one host copied", () => net({
    side: migratedList(),
    notice: al("info", "info", "Routes are now lines on this map", "Every connection takes the same hops as before. host-c was reached two ways (directly by c-docker, through jump-b by the others), so there are two: host-c and host-c-2. To merge them, reach c-docker from host-c-2 and delete host-c.", '<button class="b sm">Show both</button><button class="b sm subtle">Dismiss</button>'),
    map: mapView({ cls: { c: "sel", c2: "sel" }, move: { c: [0, 290], dock: [0, 240] }, lines: [["srv", "b", "TCP"], ["b", "c2", "SSH channel"], ["srv", "c", "TCP"], ["c2", "nats", "SSH channel"], ["c2", "kafka", "SSH channel"], ["c", "dock", "SSH socket"], ["srv", "px", "TCP"], ["px", "temporal", "HTTP CONNECT"], ["srv", "lab", "TCP"]] }) }), [
    ["No behaviour change", "<p>Where today's data reaches one machine two ways, it is copied with its key and trusted host key.</p>"],
    ["Old routes", "<p>Kept in a backup table, as the SSH host migration kept profiles.</p>"]]);
