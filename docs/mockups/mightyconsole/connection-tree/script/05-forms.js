
  // ---------- Forms: Reached from, in every form of a thing ----------
  const secret = (ph) => `<div class="in"><span class="t">${ph}</span>${ic("key", "sm")}</div>`;
  const reached = (from, { method = "", methods = [], menu = "", hint = "", err = "" } = {}) =>
    `${field(`Reached from ${inf("The machine or proxy that opens the connection to this one. This server means Mightyconsole opens it itself: over TCP, with a local command or through the system proxy. Only things of the same owner are listed.")}`, `<div class="anchor">${sel(from, menu ? "focus" : "")}${menu}</div>`, hint)}${methods.length ? field("How", tg(methods, method)) : ""}${err ? al("bad", "error-circle", err[0], err[1]) : ""}`;
  const mi = (icon, name, desc, { on = false, dis = false } = {}) => `<div class="mi${on ? " hi" : ""}" role="option" aria-selected="${on}" aria-disabled="${dis}"${dis ? ' style="color: var(--by-color-fg-disabled)"' : ""}>${on ? ic("checkmark", "sm") : ic(icon, "sm")}<span>${name}</span><span class="d">${desc}</span></div>`;
  const fromMenu = `<div class="menu" role="listbox" style="left: 0; top: calc(100% + 2px); width: 100%">
    ${mi("server", "This server", "TCP, command, system proxy")}<div class="ms"></div><div class="mh">SSH hosts</div>
    ${mi("window-console", "jump-b", "from This server", { on: true })}${mi("window-console", "db-gate", "from corp-proxy")}${mi("lock-closed", "host-c-edge", "reached through host-c: a loop", { dis: true })}
    <div class="mh">Proxies</div>${mi("globe", "corp-proxy", "HTTP CONNECT")}
    <div class="help">Your personal hosts and proxies. Shared and workspace ones serve their own owner only.</div></div>`;
  const sheet = (title, sub, body, foot = `<button class="b">${ic("plug-connected")}Test</button><span class="flex"></span><button class="b">Cancel</button><button class="b primary">Save</button>`) =>
    `<div class="scrim"></div><aside class="drw md" role="dialog" aria-label="${at(title)}"><div class="sheet-h"><div class="pg-titles"><h2 class="pg-title">${title}</h2><p class="pg-sub">${sub}</p></div><button class="b ib" aria-label="Close">${ic("dismiss")}</button></div><div class="sheet-b">${body}</div><div class="sheet-f">${foot}</div></aside>`;
  const cmdField = (v = CMD) => field("Command run on jump-b", input(v, "mono"), "{host} and {port} are host-c's address and port.");
  function hostSheet({ menu = false, test = false } = {}) {
    return sheet("host-c", "SSH host · personal",
      `${field("Address", input("host-c.internal:22", "mono"))}${field("User", input("ops", "mono"))}${field("Private key", secret("Set · replace"), "Write-only.")}
       ${reached("jump-b", { method: "SSH command", methods: ["SSH channel", "SSH command"], menu: menu ? fromMenu : "" })}${cmdField()}${menu ? "" : path(PATH_C)}
       ${test ? result([[true, "jump-b: logged in, ran the command", "310 ms"], [true, "host-c: host key trusted, logged in", "240 ms"]]) : ""}`);
  }
  const proxySheet = () => sheet("New proxy", "A proxy is reached like any other thing.",
    `${field("Name", input("dmz-proxy"))}${field("Kind", tg(["HTTP CONNECT", "SOCKS5"], "SOCKS5"))}${field("Address", input("socks.dmz.example:1080", "mono"))}${field("User", input("", "mono", "Optional"))}
     ${reached("jump-b", { method: "SSH channel", methods: ["SSH channel", "SSH command"] })}${path([["jump-b", "TCP"], ["dmz-proxy", "SSH channel"]])}`);
  const natsSheet = ({ changed = false } = {}) => sheet(`${mk("nats")}orders-nats`, "NATS connection · personal",
    `${field("Name", input("orders-nats"))}${field("Servers", input("nats://10.0.0.5:4222", "mono"), "As seen from where it is reached from.")}${field("User", input("orders", "mono"))}
     ${reached(changed ? "db-gate" : "host-c", { method: "SSH channel", methods: ["SSH channel", "SSH command"] })}
     ${changed ? al("warn", "warning", "Set the password again", "Changing where a connection is reached from removes its saved password, so it is never sent along a new path unasked.") : ""}
     ${field("Password", secret(changed ? "Set a password" : "Set · replace"), "Write-only.")}
     ${path(changed ? [["corp-proxy", "TCP"], ["db-gate", "HTTP CONNECT"], ["orders-nats", "SSH channel"]] : [...PATH_C, ["orders-nats", "SSH channel"]])}`);
  const dockerSheet = ({ refused = false } = {}) => sheet(`${mk("docker")}c-docker`, "Docker connection · personal",
    `${field("Name", input("c-docker"))}${field("Transport", tg(["Unix socket", "TCP"], "Unix socket"), "Over SSH is now: a unix socket reached from an SSH host.")}
     ${field("Socket path", input("/var/run/docker.sock", "mono"), refused ? "" : "On host-c.")}
     ${refused
       ? reached("corp-proxy", { err: ["A proxy cannot open a unix socket", "Choose an SSH host, or This server for a socket on this server's own machine. For an Engine behind a proxy, use TCP."] })
       : reached("host-c", { hint: "An SSH channel opens the socket on host-c." }) + path([...PATH_C, ["docker.sock", "SSH channel"]])}`,
    refused ? `<button class="b dis" disabled>${ic("plug-connected")}Test</button><span class="flex"></span><button class="b">Cancel</button><button class="b primary dis" disabled>Save</button>` : undefined);
  // A line out of this server: TCP, a local command (OpenSSH's ProxyCommand) or the system proxy.
  const serverHow = (allowed) => `<span class="tg" role="group"><span class="${allowed ? "" : "sel"}">TCP</span>${["Local command", "System proxy"].map((x) => `<span class="${allowed && x === "Local command" ? "sel" : ""}"${allowed ? "" : ' aria-disabled="true" style="color: var(--by-color-fg-disabled)"'}>${x}</span>`).join("")}</span>`;
  const localSheet = ({ allowed = true } = {}) => sheet("jump-b", "SSH host · personal",
    `${field("Address", input("jump-b.example:22", "mono"))}${field("User", input("deploy", "mono"))}${field("Private key", secret("Set · replace"), "Write-only.")}
     ${reached("This server")}${field("How", serverHow(allowed), allowed ? "" : "A local command and the system proxy run or read something on this server's machine: they need profiles.hostAccess.")}
     ${allowed
       ? `${field("Program", input("cloudflared", "mono"))}${field("Arguments", input("access ssh --hostname {host}", "mono"), "No shell. {host} and {port} are jump-b's address and port.")}
          ${al("warn", "warning", "Not confirmed", "It runs on this server's machine. Nothing behind jump-b can be tested or connected until someone reads it.", '<button class="b sm primary">Read and confirm…</button>')}
          ${path([["jump-b", "Local command", "later"]])}`
       : path([["jump-b", "TCP"]])}`,
    allowed ? `<button class="b dis" disabled>${ic("plug-connected")}Test</button><span class="flex"></span><button class="b">Cancel</button><button class="b primary">Save</button>` : undefined);
