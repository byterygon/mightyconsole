  // ---------- Dialogs: down and clean up are Destructive (DOC-25's destroy confirmation, typed name, server-checked); up runs a command ----------
  const toast = (text, tone = "ok") => `<div class="toast" role="status">${ic(tone === "ok" ? "checkmark-circle" : "warning", "", true)}<span>${text}</span></div>`;
  const facts = (rows) => `<dl class="dl">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  const typed = (name) => field(t("Type {s} to confirm", { s: `<span class="mono">${name}</span>` }), `<div class="in val mono focus"><span class="t">${name}<span class="caret"></span></span></div>`, t("The server checks it too."));
  const whoFacts = (p) => facts([[t("Tool"), `${mk("docker", "sm")} Docker`], [t("Connection"), `<b>build-host</b> · <span class="mono">deploy@build-host.lan:22</span>`], [t("Project"), `<b>${p}</b> · ${t("by the label com.docker.compose.project")}`]]);

  // Down (proposal 2): the project's containers and the networks Compose made for it, through the Docker API; nothing else.
  function downDlg() {
    const title = t("Down shop on build-host?");
    return `<div class="scrim"></div><div class="dlg wide sx" role="alertdialog" aria-label="${at(title)}">
      <div class="dhd"><h2 class="dt">${title}</h2></div>
      <div class="dbd">${whoFacts("shop")}
        <div class="stack"><b>${t("What goes")}</b><span>${t("Stops and removes the 5 containers of shop: {n}. Each gets 10 seconds to stop before Docker kills it.", { n: '<span class="mono">shop-web-1, shop-api-1, shop-api-2, shop-db-1, shop-worker-1</span>' })}</span><span>${t("Removes the network Compose made for it: {n}.", { n: '<span class="mono">shop_default</span>' })}</span></div>
        <div class="stack"><b>${t("What stays")}</b><span>${t("The volumes {v}, the images, and the compose files on the host. Clean up… removes volumes and images.", { v: '<span class="mono">shop_pgdata, shop_uploads</span>' })}</span><span>${t("Mightyconsole saves the working dir and files first, so Up… can bring shop back.")}</span></div>
        ${typed("shop")}</div>
      <div class="df"><span class="note l">${ic("history")}${t("Recorded as {u}", { u: P.alice.n })}</span><button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("arrow-download")}${t("Down shop")}`)}</div></div>`;
  }

  // Clean up (proposal 2): what the project leaves that no running container uses; a preview first, each item can be left out.
  function cleanDlg({ running = false } = {}) {
    const title = running ? t("Clean up what shop no longer uses?") : t("Clean up shop on build-host?");
    const item = (on, name, size, note = "", dis = false) => `<div class="ci${dis ? " dis" : ""}">${check("", on, dis)}<span class="mono">${name}</span><span class="muted">${note}</span><span class="flex"></span><span class="mono muted">${size}</span></div>`;
    const sec = (label, n, items) => `<div class="cs"><div class="ch"><b>${label}</b><span class="muted">${n}</span></div>${items.join("")}</div>`;
    const list = running
      ? [sec(t("Stopped containers"), "1", [item(true, "shop-api-run-3f2a", "12 MB", t("a one-off of compose run, exited 2 days ago"))]),
         sec(t("Images"), "2", [item(true, "ghcr.io/acme/shop-api:2.3.0", "405 MB", t("the version before; no container uses it")), item(true, "&lt;none&gt; · sha256:9c1f…", "188 MB", t("a dangling build layer of shop"))]),
         sec(t("Volumes"), "1", [item(true, "3f9c2e…a71b", "24 MB", t("anonymous, no container"))]),
         `<p class="note">${ic("info")}${t("Not listed: what the running containers use (2 volumes, 3 images, 1 network). Down… first to remove those too.")}</p>`]
      : [sec(t("Volumes"), "2", [item(true, "shop_pgdata", "1.1 GB", t("data of db: lost for good")), item(true, "shop_uploads", "240 MB", t("data of api: lost for good"))]),
         sec(t("Images"), "3", [item(true, "postgres:17.2", "438 MB"), item(true, "nginx:1.27-alpine", "48 MB"), item(false, "ghcr.io/acme/shop-api:2.4.1", "412 MB", t("kept: migrate-7f3a uses it"), true)]),
         sec(t("Networks"), "1", [item(false, "shop_default", "", t("kept: registry-cache is attached to it"), true)])];
    return `<div class="scrim"></div><div class="dlg wide sx" role="alertdialog" aria-label="${at(title)}">
      <div class="dhd"><h2 class="dt">${title}</h2><p class="dd">${running ? t("shop keeps running. Only what carries its label and nothing running uses.") : t("shop is down. Everything left that carries its label.")} ${inf(t("Found by the label com.docker.compose.project=shop on containers, volumes, networks and built images, plus the images its containers used. Never a prune of the whole host."))}</p></div>
      <div class="dbd"><div class="cl">${list.join("")}</div>
        <div class="stack"><b>${t("Frees {s}", { s: running ? "629 MB" : "1.8 GB" })}</b><span>${t("The compose files on the host stay; Mightyconsole keeps their path.")}</span></div>
        ${typed("shop")}</div>
      <div class="df"><span class="note l">${ic("history")}${t("Recorded as {u}", { u: P.alice.n })}</span><button class="b">${t("Cancel")}</button>${dangerBtn(`${ic("delete")}${t("Remove 4 items")}`)}</div></div>`;
  }

  // Up (proposal 3): docker compose run on the host over SSH, with values read from labels and checked before anything runs.
  // fail: "noexec" | "nocli" | "nofile" | "label"
  function upDlg({ fail = "", p = "shop" } = {}) {
    const P_ = PROJECT[p];
    const host = P_.host;
    const login = host === "legacy-01" ? "ops@legacy-01.corp" : "deploy@build-host.lan";
    const order = ["label", "noexec", "nocli", "nofile"];
    const failAt = fail ? order.indexOf(fail) : 9;
    const st = (i) => (i < failAt ? "ok" : i === failAt ? "bad" : "neu");
    const row = (i, okText, badText, detail = "") => {
      const s = st(i);
      const icon = s === "ok" ? ic("checkmark-circle", "ok", true) : s === "bad" ? ic("error-circle", "bad", true) : ic("subtract", "neu");
      return `<div>${icon}<span class="${s === "neu" ? "muted" : ""}">${s === "bad" ? badText : okText}</span><span class="flex"></span><span class="muted">${s === "neu" ? t("not checked") : detail}</span></div>`;
    };
    const dirVal = `<span class="mono">${fail === "label" ? "/srv/reports" : P_.dir}</span>`;
    const filesVal = fail === "label" ? `<span class="mono">/srv/reports/compose.yaml<span class="ph-bad">⏎</span>/tmp/x.yaml</span>` : `<span class="mono">${P_.files}</span>`;
    const files = P_.files.split(", ").map((f) => `${P_.dir}/${f}`);
    const checks = `<div class="resl chk" aria-label="${t("Checks before Up")}">
      ${row(0, t("The labels give a valid project name, working dir and files"), t("A label holds a line break: config_files of reports is refused"), t("read from the containers' labels, not typed"))}
      ${row(1, t("{l} may run a command", { l: `<span class="mono">${login}</span>` }), t("{l} may not run commands: the SSH server refused the exec request", { l: `<span class="mono">${login}</span>` }), fail === "noexec" ? t("ForceCommand or restrict in authorized_keys; the socket still works") : t("ran docker compose version"))}
      ${row(2, st(2) === "ok" ? t("Docker Compose {v} is on {h}", { v: "v2.32.1", h: host }) : t("Docker Compose is on {h}", { h: host }), t("docker compose is not on {h}", { h: host }), fail === "nocli" ? t("'compose' is not a docker command (exit 125)") : "")}
      ${row(3, t("The files are on {h}", { h: host }), t("{f} is not on {h}", { f: `<span class="mono">${files[0]}</span>`, h: host }), fail === "nofile" ? t("the labels name a folder on the machine that ran Compose") : `<span class="mono">compose.yaml</span> · 2.1 kB · ${t("changed {a}", { a: "18 Nov, 07:09" })}`)}</div>`;
    const ok = !fail;
    const why = {
      nocli: t("Up needs the Compose plugin on the host, as docker compose. Install it there (docker-compose-plugin), or start the project where it was made."),
      noexec: t("Docker works through the socket channel only. Up needs a login that may run commands; Mightyconsole does not try another way."),
      nofile: t("This project was started from another machine (DOCKER_HOST or a CI runner), so its compose files are not on build-host. Up it from there."),
      label: t("Mightyconsole passes label values to the host's shell only when each is a plain absolute path with no line break, and the name is a valid Compose project name. Nothing was run."),
    }[fail];
    const title = t("Up {p} on {h}?", { p, h: host });
    return `<div class="scrim"></div><div class="dlg wide sx" role="dialog" aria-label="${at(title)}">
      <div class="dhd"><h2 class="dt">${title}</h2><p class="dd">${t("Runs docker compose on {h} over SSH, as {l}.", { h: host, l: `<span class="mono">${login}</span>` })} ${inf(t("Up runs a command on the host, so it needs docker.compose.up. Anyone who can start containers on the host can set these labels, so Mightyconsole checks them and shows the exact command."))}</p></div>
      <div class="dbd">${facts([[t("Project"), `<b>${p}</b>`], [t("Working dir"), dirVal], [t("Files"), filesVal]])}
        ${checks}
        ${ok ? `<div class="field"><label>${t("Command run on {h}", { h: host })}</label><div class="cmdbox mono">${CMD.replace(/(unix:\/\/\/var\/run\/docker\.sock|shop|\/srv\/shop\/compose\.yaml|\/srv\/shop)(?=\s|$)/g, '<span class="lv">$1</span>')}</div><span class="hint">${t("Highlighted values come from the labels and the connection's socket path; each is passed single-quoted.")}</span></div>
          <div class="stack">${check(t("Pull images first"), false)}${check(t("Remove containers of services no longer in the files"), false)}</div>` : al("bad", "error-circle", t("Up is not offered for {p}", { p }), why)}</div>
      <div class="df"><span class="note l">${ic("history")}${t("Recorded as {u}", { u: P.alice.n })}</span><button class="b">${ok ? t("Cancel") : t("Close")}</button>${ok ? `<button class="b primary">${ic("arrow-upload")}${t("Up shop")}</button>` : offBtn(`${ic("arrow-upload")}${t("Up {p}", { p })}`, t("A check failed"))}</div></div>`;
  }
