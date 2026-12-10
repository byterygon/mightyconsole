  // ---------- Frames ----------
  const SCREENS = [];
  const add = (part, id, title, html, notes) => SCREENS.push({ part, id, title, html, notes });
  const menuOn = (reasons, tip) => composeMenu(reasons, tip);
  const DESTROY = (role) => need("docker.destroy", role);
  const UPPERM = (role, host) => need("docker.compose.up", role, host);

  // 1 Stats
  add("stats", "s-host", "Stats of build-host · grouped by Compose project, each group with its sums, the total at the bottom",
    () => frame({ page: hostStats({ group: true }), paneOpts: { sel: "stats" } }),
    [["Where", "<p>A new tree node <b>Stats</b> under the host opens a <code>docker.stats</code> tab (proposal 1). It is the host's counterpart of a container's Stats view, which keeps its charts.</p>"],
     ["Numbers now", "<p>No charts and no history (proposal 1, OQ 114): one sample of every running container every 2 s, from one merged stream (<code>docker.stats.watch</code>). CPU is read as <code>docker stats</code> reads it, 100 % per CPU, so the sums add up; the total row also gives the share of the host's 8 CPUs and 31.3 GiB.</p>"],
     ["Groups", "<p><i>Group by project</i> is on when the host has Compose projects: a group row per project carries its sums, as the Containers list groups (approved TSK-81 frame). Containers without a project come last.</p>"],
     ["Memory", "<p><i>Of its limit</i> is a meter only for a container with a memory limit (shop's api: 512 MiB); the others say no limit. A restarting container has no sample yet.</p>"]]);
  add("stats", "s-flat", "Stats of build-host · Group by project off, sorted by memory, the Project column",
    () => frame({ page: hostStats({ group: false, sort: "mem" }), paneOpts: { sel: "stats" } }),
    [["Flat", "<p>With the groups off, a Project column names each container's project. Any number column sorts (CPU by default).</p>"]]);
  add("stats", "s-project", "The shop project tab · Stats, a third view beside Containers and Logs",
    () => frame({ tab: "shop", page: projectStats(), paneOpts: { sel: "shop" } }),
    [["Project", "<p>The same table kept to one project (<code>docker.stats.watch { project }</code>), with a Service column instead of Project. Its tiles are the project's sums and its share of the host.</p>"],
     ["Head", "<p>The project tab gets a <b>Compose</b> menu in its head (next section). Today's tab has no actions in its head; Start, Stop and Restart all live in the Containers list's project row menu, and stay there too.</p>"]]);

  // 2 Compose actions
  add("compose", "c-menu", "The Compose menu of a project · the containers' actions, then Up, Down and Clean up",
    () => frame({ tab: "shop", page: projectContainers({ menu: menuOn({}) }), paneOpts: { sel: "shop" } }),
    [["Shown only for Compose", "<p>The menu exists only on a Compose project's tab and on a project's node in the tree and the Containers list: a project is a <code>com.docker.compose.project</code> label (§10.4). A host without that label shows no Compose anywhere (section 3, u-none).</p>"],
     ["Three actions", "<p><b>Down</b> stops and removes the project's containers and its networks, and keeps its data. <b>Clean up</b> removes what the project leaves that nothing running uses: volumes, images, stopped containers. <b>Up</b> runs <code>docker compose up</code> on the host. They differ by what they remove, so they do not overlap (OQ 115).</p>"],
     ["Who", "<p>Down and Clean up are Destructive (<code>docker.destroy</code>, admin). Up is a new permission, <code>docker.compose.up</code>, admin only (OQ 116). The containers' actions stay <code>docker.write</code>.</p>"]]);
  add("compose", "c-down", "Down · the destroy confirmation lists what goes and what stays, typed name",
    () => frame({ tab: "shop", page: projectContainers(), paneOpts: { sel: "shop" }, overlay: downDlg() }),
    [["Through the API", "<p>Down uses the Docker API by labels, as <code>docker compose down</code> does, on any connection kind (SSH, socket, TCP): stop and remove every container labelled <code>shop</code>, then the networks labelled <code>shop</code>. No command runs on the host.</p>"],
     ["Remembered first", "<p>Once its containers are gone, nothing on the host names the project any more. So before removing anything, Mightyconsole saves the project's name, working dir and files from the labels (proposal 4, OQ 118).</p>"],
     ["Confirmation", "<p>DOC-25's destroy confirmation with the typed name, checked by the server too (as Kubernetes deletes, OQ 98).</p>"]]);
  add("compose", "c-down-done", "After Down · the project stays in the tree as Down, with what happened and Up…",
    () => frame({ tab: "shop", page: downPage({ toast: toast(t("Down shop: removed 5 containers; 1 network kept")) }), paneOpts: { sel: "shop", down: true } }),
    [["Down, not gone", "<p>The tree keeps <b>shop</b> under Containers, dimmed with <i>Down</i>; its tab says where it came from and offers Up…, Clean up… and Forget (which drops the saved entry and the tree node).</p>"],
     ["Partial result", "<p>One line per kind. Docker refused to remove <code>shop_default</code> because <code>registry-cache</code> (no project) was attached to it by hand: the line says so and the rest went ahead.</p>"]]);
  add("compose", "c-clean", "Clean up after Down · volumes and images the project leaves, each one can be left out",
    () => frame({ tab: "shop", page: downPage(), paneOpts: { sel: "shop", down: true }, overlay: cleanDlg() }),
    [["Scope", "<p>Only what carries the project's label, plus the images its containers used. Never <code>docker system prune</code> on the host (proposal 2). An image another container uses is listed as kept, with the reason.</p>"],
     ["Data", "<p>Named volumes hold the project's data, so each says <i>lost for good</i>. Ticks start on; the typed name is asked on every clean up.</p>"]]);
  add("compose", "c-clean-running", "Clean up a running project · only what nothing running uses",
    () => frame({ tab: "shop", page: projectContainers({ menu: "" }), paneOpts: { sel: "shop" }, overlay: cleanDlg({ running: true }) }),
    [["Running", "<p>On a running project Clean up removes a <code>compose run</code> one-off that exited, an older image built for the project, a dangling build layer and an anonymous volume nothing mounts. What the running containers use is counted, not listed.</p>"]]);
  add("compose", "c-clean-done", "After Clean up · what was freed and what was kept, and why",
    () => frame({ tab: "shop", page: downPage({ cleaned: true, toast: toast(t("Clean up shop: freed {s}", { s: "1.8 GB" })) }), paneOpts: { sel: "shop", down: true } }),
    [["Result", "<p>One line per kind, as Down's. The saved entry stays, so Up… still works: Compose makes the volumes again, empty, and pulls the images again.</p>"]]);
  add("compose", "c-up", "Up · the checks, then the exact command run on the host over SSH",
    () => frame({ tab: "shop", page: downPage(), paneOpts: { sel: "shop", down: true }, overlay: upDlg() }),
    [["Checks first", "<p>In order, stopping at the first that fails: the label values are acceptable (no command needed); the SSH login may run a command; <code>docker compose version</code> answers; the files exist on the host. Only then is Up offered.</p>"],
     ["Untrusted values", "<p>The project name, working dir and files come from labels that anyone who can start a container on the host can set. They are never typed; each is checked and passed single-quoted, and the command is shown as it will run, with those values marked.</p>"],
     ["Options", "<p>Two, off by default: <i>Pull images first</i> (<code>--pull always</code>) and <i>Remove containers of services no longer in the files</i> (<code>--remove-orphans</code>). Env files named by the labels are passed as they are; profiles are not offered, and <code>--no-build</code> is always there: a service whose image is not on the host is not built (OQ 117, 154).</p>"],
     ["Audit", "<p>Start and end of the command, with host, login, project and the command line, as Kubernetes exec (OQ 80).</p>"]]);
  add("compose", "c-up-run", "Up running · Compose's own output, streamed",
    () => frame({ tab: "shop", page: upPage(), paneOpts: { sel: "shop", down: true } }),
    [["Output", "<p><code>docker compose</code>'s lines as the host prints them, in the LogViewer. When the command ends with 0, a Toast says so and the tab shows Containers again.</p>"],
     ["Closing the tab", "<p>The command goes on: it runs on the host, and the server waits for it and writes its end to the audit log. <i>Stop waiting</i> only stops showing it.</p>"]]);

  // 3 When Up is not offered
  add("noup", "u-socket", "A connection over TCP · Up is off and says why; Down and Clean up work",
    () => frame({ host: "media-nas", tab: "media", tabs: ["containers", "media"], page: otherProject("media", [["media-jellyfin-1", "jellyfin/jellyfin:10.10.3", "Up 9 days", "jellyfin"], ["media-sonarr-1", "linuxserver/sonarr:4.0.11", "Up 9 days", "sonarr"], ["media-radarr-1", "linuxserver/radarr:5.16.3", "Up 9 days", "radarr"], ["media-qbittorrent-1", "linuxserver/qbittorrent:5.0.2", "Up 9 days", "qbittorrent"]], { menu: menuOn({ up: t("Up runs docker compose on the host through an SSH login; media-nas is reached over TCP.") }, [t("Up…"), t("Up runs docker compose on the host through an SSH login; media-nas is reached over TCP.")]) }), paneOpts: { host: "media-nas", sel: "media" } }),
    [["Only over SSH", "<p>Up needs to run a command on the host (proposal 3). A socket or TCP connection reaches only the Docker API, so Up is off with the reason; Down and Clean up use the API and stay on.</p>"]]);
  add("noup", "u-noexec", "Up · the SSH login may not run commands (exec refused)",
    () => frame({ host: "legacy-01", tab: "billing", tabs: ["containers", "billing"], page: otherProject("billing", [["billing-app-1", "registry.corp/billing:7.2", "Up 2 days", "app"], ["billing-cron-1", "registry.corp/billing:7.2", "Up 2 days", "cron"], ["billing-redis-1", "redis:7.4", "Up 2 days", "redis"]]), paneOpts: { host: "legacy-01", sel: "billing" }, overlay: upDlg({ p: "billing", fail: "noexec" }) }),
    [["Login without a shell", "<p>A login kept to the Docker socket (<code>ForceCommand</code>, or <code>restrict</code> in <code>authorized_keys</code>) gets streamlocal but no exec. The check says so and Up stays off; nothing else is tried.</p>"]]);
  add("noup", "u-nocli", "Up · Docker Compose is not on the host",
    () => frame({ host: "legacy-01", tab: "billing", tabs: ["containers", "billing"], page: otherProject("billing", [["billing-app-1", "registry.corp/billing:7.2", "Up 2 days", "app"], ["billing-cron-1", "registry.corp/billing:7.2", "Up 2 days", "cron"], ["billing-redis-1", "redis:7.4", "Up 2 days", "redis"]]), paneOpts: { host: "legacy-01", sel: "billing" }, overlay: upDlg({ p: "billing", fail: "nocli" }) }),
    [["Compose v2 only", "<p>Mightyconsole runs <code>docker compose</code> (the v2 plugin). The old standalone <code>docker-compose</code> 1.x is not tried (OQ 117).</p>"]]);
  add("noup", "u-nofile", "Up · the labels name files that are not on this host",
    () => frame({ tab: "reports", tabs: ["containers", "stats", "reports"], page: otherProject("reports", [["reports-render-1", "ghcr.io/acme/reports:1.9", "Up 5 hours", "render"], ["reports-queue-1", "redis:7.4", "Up 5 hours", "queue"]]), paneOpts: { sel: "reports", also: ["reports"] }, overlay: upDlg({ p: "reports", fail: "nofile" }) }),
    [["Started elsewhere", "<p>The labels hold paths on the machine that ran Compose. A project started from a laptop or a CI runner through <code>DOCKER_HOST</code> names a folder that is not on the host, so Up cannot run there.</p>"]]);
  add("noup", "u-label", "Up · a label value is refused before anything runs",
    () => frame({ tab: "reports", tabs: ["containers", "stats", "reports"], page: otherProject("reports", [["reports-render-1", "ghcr.io/acme/reports:1.9", "Up 5 hours", "render"], ["reports-queue-1", "redis:7.4", "Up 5 hours", "queue"]]), paneOpts: { sel: "reports", also: ["reports"] }, overlay: upDlg({ p: "reports", fail: "label" }) }),
    [["Refused values", "<p>A name that is not a valid Compose project name, a path that is not absolute, has a <code>..</code> step or a line break, or a list of files with one outside the working dir: refused before any command, and the dialog says which label.</p>"]]);
  add("noup", "u-none", "A host without Compose · no Project column, no groups, no Compose menu; over the container cap",
    () => frame({ host: "ci-runner", tab: "cistats", tabs: ["containers", "cistats"], page: ciStats(), paneOpts: { host: "ci-runner", sel: "stats" } }),
    [["Not detected", "<p>No container on ci-runner carries a Compose label, so Compose does not show: no project groups in the tree or the Containers list, no Project column or Group by project in Stats, no Compose menu.</p>"],
     ["The cap", "<p>Stats sample at most 50 containers at a time (proposal 1, OQ 114), the busiest at the last full listing; a banner says how many are left out and the name filter picks others.</p>"]]);

  // 4 Roles
  add("roles", "r-operator", "An operator · Stats and the containers' actions, but not Up, Down or Clean up",
    () => frame({ user: "bob", tab: "shop", page: projectStats({ menu: menuOn({ up: UPPERM("operator", "build-host"), down: DESTROY("operator"), clean: DESTROY("operator") }, [t("Down…"), DESTROY("operator")]) }), paneOpts: { sel: "shop" } }),
    [["Operator", "<p>Bob reads Stats and may start, stop and restart all (<code>docker.write</code>). Down and Clean up need <code>docker.destroy</code>, Up <code>docker.compose.up</code>: off, with the reason on hover (DOC-25 §4).</p>"],
     ["Viewer", "<p>Dan (viewer) sees the same Stats; every item of the menu is off.</p>"]]);
  add("roles", "r-none", "No role on build-host · the Stats tab refuses",
    () => frame({ user: "finn", page: statsState("noperm"), paneOpts: { sel: "stats" } }),
    [["No role", "<p>Finn has no role on build-host: the tab says what it needs and offers the access request (DOC-25 §4).</p>"]]);

  // 5 States
  add("states", "st-loading", "Stats loading · the rows are known, the first sample is not",
    () => frame({ page: hostStats({ group: true, loading: true }), paneOpts: { sel: "stats" } }),
    [["Loading", "<p>The container list comes first; numbers wait for each container's first sample (CPU needs two). The bar says how many are awaited.</p>"]]);
  add("states", "st-empty", "Stats with no running container",
    () => frame({ page: statsState("empty"), paneOpts: { sel: "stats" } }),
    [["Empty", "<p>Stats sample running containers only; the page says how many are stopped and links to Containers.</p>"]]);
  add("states", "st-error", "Stats stopped · the SSH connection dropped, the last numbers stay greyed",
    () => frame({ page: hostStats({ group: true, stale: true }), state: "Disconnected", paneOpts: { sel: "stats" } }),
    [["Error", "<p>The stream ended; the last sample stays, greyed, with its time, while the connection retries (§3.5). Retry now skips the wait.</p>"]]);
  add("states", "st-up-fail", "Up failed · the host could not pull the images Clean up removed",
    () => frame({ tab: "shop", page: upPage({ fail: true }), paneOpts: { sel: "shop", down: true } }),
    [["Failure", "<p>The command's exit code and its last lines; the alert reads Compose's error in plain words. On an air-gapped host, Clean up's removed images cannot come back by pull: the alert says how to load them.</p>"]]);

  const PARTS = [
    ["stats", "1 · Stats", "Every running container's numbers now, for the host and for one Compose project"],
    ["compose", "2 · Compose: up, down, clean up", "Down and Clean up through the Docker API; Up as docker compose on the host"],
    ["noup", "3 · When Up is not offered", "Up runs a command on the host, so it shows why it cannot"],
    ["roles", "4 · Roles", "What an operator and a person without a role see"],
    ["states", "5 · States", "Loading, empty, disconnected, a failed Up"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk216compose-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk216compose-" + k, v); } catch { /* storage off */ } };
  const state = { theme: params.get("theme") ?? read("theme", "auto"), density: params.get("density") ?? read("density", "comfortable"), lang: params.get("lang") ?? read("lang", "en") };
  const solo = params.get("solo");

  function render() {
    LANG = state.lang === "vi" ? "vi" : "en";
    MISSING.clear();
    const host = document.getElementById("parts");
    host.innerHTML = PARTS.map(([k, eyebrow, lead]) => {
      const items = SCREENS.filter((s) => s.part === k && (!solo || s.id === solo));
      if (solo && !items.length) return "";
      return `<section class="part${solo ? " solo-host" : ""}" id="part-${k}">${solo ? "" : `<div class="part-head"><p class="eyebrow">${eyebrow}</p><h2 class="s">${lead}</h2></div>`}
        ${items.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}<div class="frame-wrap"><div class="frame-scale">${s.html()}</div></div>${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#questions">Open questions</a>';
    // Self-check for the translation: every string a frame drew in Vietnamese has an entry.
    if (LANG === "vi" && MISSING.size) console.warn("docker-compose mockup: no Vietnamese for", JSON.stringify([...MISSING]));
    document.documentElement.dataset.missing = String(MISSING.size);
    apply();
  }
  const mq = matchMedia("(prefers-color-scheme: dark)");
  function resolvedTheme() {
    if (state.theme !== "auto") return state.theme;
    const root = document.documentElement.getAttribute("data-theme");
    return root === "dark" || root === "light" ? root : mq.matches ? "dark" : "light";
  }
  function apply() {
    const theme = resolvedTheme();
    document.querySelectorAll("[data-frame]").forEach((f) => {
      f.setAttribute("data-theme", theme);
      f.setAttribute("data-density", state.density);
      f.querySelectorAll("[data-theme-label]").forEach((e) => (e.textContent = t(theme === "dark" ? "Dark" : "Light")));
      f.querySelectorAll("[data-density-label]").forEach((e) => (e.textContent = t(state.density === "compact" ? "Compact" : "Comfortable")));
    });
    document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(state[seg.dataset.ctl] === b.dataset.v))));
    fit();
  }
  function fit() {
    document.querySelectorAll(".frame-wrap").forEach((w) => {
      const s = solo ? 1 : Math.min(1, w.clientWidth / 1440);
      w.firstElementChild.style.transform = `scale(${s})`;
      w.style.height = 900 * s + "px";
    });
  }
  document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state[seg.dataset.ctl] = b.dataset.v;
    write(seg.dataset.ctl, b.dataset.v);
    if (seg.dataset.ctl === "lang") render(); else apply();
  }));

  if (solo) document.body.classList.add("solo");
  mq.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", fit);
  render();
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
