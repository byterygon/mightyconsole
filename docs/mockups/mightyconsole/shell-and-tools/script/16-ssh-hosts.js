  // ---------- SSH hosts (the layer under routes and Docker's SSH profile) ----------
  function rtHostsList({ hover = -1 } = {}) {
    const rows = RT_HOSTS.map((h, i) => `<tr${i === hover ? ' class="hov"' : ""}><td><b>${h.name}</b></td><td class="mono">${h.addr}</td><td class="mono">${h.user}</td><td>${h.auth}</td><td><span class="mono">${h.key}</span></td><td class="muted">${h.use}</td>
      <td class="r"><span class="rowacts"><button class="b subtle sm ib" aria-label="Edit ${h.name}" title="Edit">${ic("code", "sm")}</button><button class="b subtle sm ib" aria-label="Delete ${h.name}" title="Delete the host"${h.use ? ' disabled aria-disabled="true"' : ""}>${ic("delete", "sm")}</button></span></td></tr>`).join("");
    return `<div class="pg-head"><div class="pg-titles"><h2 class="pg-title">SSH hosts</h2><p class="pg-sub">4 hosts · a saved login to one machine, chosen by a route's SSH hops and by Docker's SSH profiles</p></div>
        <div class="pg-actions"><button class="b primary">${ic("add")}New SSH host</button></div></div>
      <div class="pg-bar"><div class="in" style="width: 320px">${ic("filter")}<span class="t">Filter by name, address or user</span></div></div>
      <div class="pg-region"><div class="tbl-wrap"><table class="tbl" aria-label="SSH hosts"><colgroup><col style="width: 150px"><col style="width: 200px"><col style="width: 90px"><col style="width: 160px"><col style="width: 220px"><col><col style="width: 100px"></colgroup>
        <thead><tr><th>Name</th><th>Address</th><th>User</th><th>Authentication</th><th>Host key</th><th>Used by</th><th class="r"><span class="rt-vh">Actions</span></th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="pg-foot"><span>Keys and passphrases are write-only. Delete is off while a route or a Docker host uses the host; hover it for who.</span><span class="flex"></span><span>The host key is trusted once, here, for everything that uses the host</span></div></div>`;
  }
  const rtHostsFrame = (overlay = "", opts = {}) => rtSettingsFrame(rtHostsList(opts), overlay, "SSH hosts");
  function rtHostSheet() {
    return rtSheet("Edit SSH host", "bastion-prod · used by 2 hops", `${rtFormHost()}
      <div class="fsec"><h4 class="fsec-t">Used by<span class="d">a change applies to all of these at their next connect</span></h4>
        <div style="margin-inline: calc(-1 * var(--by-space-inset-lg))"><table class="tbl dense" aria-label="Used by"><tbody>
          <tr><td>${ic("flow", "sm")} Route <b>prod</b></td><td>hop 2 · SSH</td><td class="r"><button class="b subtle sm">${ic("open", "sm")}Open</button></td></tr>
          <tr><td>${ic("flow", "sm")} Route <b>restricted</b></td><td>hop 2 · SSH command</td><td class="r"><button class="b subtle sm">${ic("open", "sm")}Open</button></td></tr></tbody></table></div></div>`, `${ic("save")}Save host`, "", 700);
  }
  function rtHostInUse() {
    return `<div class="scrim"></div><div class="dlg" role="alertdialog" aria-label="bastion-prod is in use" style="width: 600px">
      <h2 class="pg-title" style="font-size: var(--by-text-subtitle-2-size)">bastion-prod is in use</h2>
      <p class="pg-sub" style="white-space: normal">It cannot be deleted while a route or a Docker host uses it, because they would lose their login. Choose another host in each of them first.</p>
      <div style="border: 1px solid var(--by-color-border-subtle); border-radius: var(--by-radius-lg); overflow: hidden"><table class="tbl dense" aria-label="Used by"><tbody>
        <tr><td>${ic("flow", "sm")} Route <b>prod</b></td><td>hop 2 · SSH</td><td class="r"><button class="b subtle sm">${ic("open", "sm")}Open</button></td></tr>
        <tr><td>${ic("flow", "sm")} Route <b>restricted</b></td><td>hop 2 · SSH command</td><td class="r"><button class="b subtle sm">${ic("open", "sm")}Open</button></td></tr></tbody></table></div>
      <div style="display: flex; gap: var(--by-space-inline-md); justify-content: flex-end"><button class="b primary">Close</button></div></div>`;
  }
  const RT_RESTRICTED = [{ k: "socks", label: "proxy.corp:1080" }, { k: "exec", label: "bastion.prod:22 · nc", host: "bastion-prod", cmd: "nc {host} {port}", open: true, body: rtFormExec(), badge: bdg("warn", "Not confirmed") }];

  const RT_LONG = [{ k: "http", label: "https://proxy.corp:3128" }, { k: "ssh", label: "bastion.prod:22", host: "bastion-prod" }, { k: "ssh", label: "jump2.prod.internal:22", host: "jump2-prod" }, { k: "ssh", label: "lab-gw.internal:22", host: "lab-gw" }, { k: "exec", label: "bastion.prod:22 · nc", host: "bastion-prod", cmd: "nc {host} {port}" }, { k: "ssh", label: "docker1.prod.internal:22", host: "docker1-prod" }];
  SCREENS.push(
    { id: "routes-editor-long", group: "routes", title: "Routes · The path of a long route, with every kind of hop",
      html: () => rtEditorFrame(rtEditor({ title: "Edit route", sub: "dc-chain · 6 hops · not used yet", name: "dc-chain", used: "Not used yet", scrolled: true, hops: RT_LONG.map((h) => ({ ...h })), caption: "Past five nodes the path wraps to a second row; the arrow between rows is the same stream. Dashed outline on the left: what runs on the server's own machine." })),
      notes: [
        ["Reading the path", "<p>Left to right: this server, each hop in order, the target. The label on an arrow says how the hop before it opened the stream (a SOCKS5 or HTTP CONNECT request, an SSH channel, the stdio of a command). The first arrow is the only connection that leaves the server, so it is the only address the server resolves with its own resolver.</p>"],
        ["Names and TLS", "<p>Under the last hop: it resolves the target's name, so a name that only exists inside the network works. The bracket under the path is the tool's TLS: it starts at the server and ends at the target, and no hop opens it.</p>"],
        ["Same figure, three places", "<p>Above the hop list in the editor (colours show the last Test), in the error state (the failing arrow in red) and, small, under Connect through in a profile. Clicking a node opens that hop's form.</p>"],
      ] },
    { id: "routes-hosts", group: "routes", rec: true, title: "Routes · Settings → SSH hosts",
      html: () => rtHostsFrame("", { hover: 0 }),
      notes: [
        ["A layer of its own", "<p>A machine you log into over SSH is declared once here: address, user, key or agent, passphrase, keepalive and the trusted host key. A route's SSH hop and a Docker host over SSH both choose from this list, so \"machine A\" is never typed twice and its key is changed in one place.</p>"],
        ["Used by", "<p>The last column says which hop or Docker host uses each host. Delete is off while it is used (next frame lists them); the host key is trusted here once for everything that uses the host.</p>"],
        ["Migration", "<p>Existing Docker SSH profiles each become one SSH host (same address, user, key and trusted host key; identical logins merge), and the profile keeps only the host and the socket path.</p>"],
      ] },
    { id: "routes-host-editor", group: "routes", title: "Routes · Edit an SSH host",
      html: () => rtHostsFrame(rtHostSheet(), { hover: 0 }),
      notes: [
        ["The form (§4.3)", "<p>The SSH form that Docker's profile and the first route frames had, in one place: name, host and port, user, authentication (key with passphrase, password, ssh-agent), keepalive and the trusted host key with Forget. Secrets are write-only.</p>"],
        ["Used by", "<p>Lists the hops and Docker hosts that follow a change, each with Open. A changed key or user applies at their next connect; open sessions of the old settings end.</p>"],
      ] },
    { id: "routes-host-in-use", group: "routes", title: "Routes · A host in use cannot be deleted",
      html: () => rtHostsFrame(rtHostInUse(), { hover: 0 }),
      notes: [
        ["Refusal", "<p>Says why and who, with Open to go to each. Nothing is deleted, and nothing silently falls back to another host. A host nobody uses deletes with one confirmation.</p>"],
      ] },
    { id: "routes-hop-pick", group: "routes", title: "Routes · Hop form: choosing an SSH host",
      html: () => rtEditorFrame(rtEditor({ hops: [{ ...RT_PROD[0], status: rtOkStatus(4) }, { ...RT_PROD[1], open: true, body: rtFormSshRef({ menu: true }), status: rtOkStatus(38) }, { ...RT_PROD[2] }] })),
      notes: [
        ["The picker", "<p>Lists the saved SSH hosts with how many hops and Docker hosts use each, and New SSH host…, which opens the host editor over this sheet and returns here with it chosen. It is the same list the Docker SSH profile uses.</p>"],
        ["Pointing at machine A", "<p>To reach B through A, add an SSH hop that chooses A, then an SSH hop that chooses B. Nothing is retyped, and A's key and trusted host key are the ones already saved.</p>"],
      ] },
    { id: "routes-hop-exec", group: "routes", title: "Routes · Hop form: SSH command on a host",
      html: () => rtEditorFrame(rtEditor({ title: "Edit route", sub: "restricted · 2 hops · not used yet", name: "restricted", hops: RT_RESTRICTED, used: "Not used yet" })),
      notes: [
        ["SSH command (new kind)", "<p>Logs into a saved SSH host and runs a command there, using its stdin and stdout as the stream to the next address (<span class=\"mono\">nc {host} {port}</span>). It is the answer when the host forbids port forwarding but allows commands, or when the next machine is reached only through a tool installed on the host.</p>"],
        ["Safety", "<p>The command runs on another machine as that host's user, so it is confirmed after an import or a change like a local command hop. {host} and {port} are replaced only by a valid name or address and digits. The preview shows the line that will run and where.</p>"],
      ] },
  );
