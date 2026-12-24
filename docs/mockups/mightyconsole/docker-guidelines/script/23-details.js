  // ---------- An image, a volume, a network: a detail page each (§4.4). Inspect opens today's sheet ----------
  const detail = ({ title, badges = "", sub, body, stale, menu = "" }) => `<div class="pg">${phead({ title: title, badges: `${stale ? "" : liveBdg()}${badges}`, sub, copy: t("Copy {w}", { w: title }), actions: `${inspectBtn()}<span class="anchor">${more(title)}${menu}</span>` })}<div class="pg-region">${stale ? failedAgain() : ""}<div class="nt-read"><div>${body}</div></div></div></div>`;
  const detailFailed = (title, sub, what) => `<div class="pg">${phead({ title, sub })}<div class="pg-region">${failedRead(what)}</div></div>`;
  const goneP = (name, back, host = "build-host") => `<div class="pg">${phead({ title: name, sub: host })}<div class="pg-region">${empty("", t("{n} no longer exists", { n: `<span class="mono">${name}</span>` }), "", `<button class="b primary">${back}</button>`)}</div></div>`;
  const useWord = (s) => `<span class="dg-st"><span class="stg ${STATE_CLS[s] ?? ""}"></span><span class="tx">${stateWord(s)}</span></span>`;
  // "Used by": the container opens; extra holds more columns by container name.
  function usersSec(list, none, cols = [], cell = () => "") {
    const shown = list.slice(0, 200);
    return sec(t("Used by"), list.length ? tbl(t("Used by"), [[t("Container"), 0], [t("State"), W(220, 240)], ...cols], shown.map(([n, s], i) => `<tr>${td(lnk(n))}${td(useWord(s))}${cell(n, s, i)}</tr>`), "sm dg-in") : emptyIn("box-multiple", none), list.length ? `<span class="muted">${nf(list.length)}</span>` : "");
  }
  const dash = "—";
  const two = (a, b, wide = "") => `<div><div class="nt-2 dg-top">${a}${b}</div>${wide}</div>`;
  const SHA = (id) => `sha256:${id}…`;

  // ---------- Image ----------
  // An image without a name has its short ID as title.
  function imagePage(o = {}) {
    const ref = o.untagged ? "5d0a7be81f46" : o.long ? `${LONG_REPO}:2026.12.24-build.48213-linux-amd64` : o.none ? "ghcr.io/acme/shop-api:2.4.0" : "postgres:17.2";
    if (o.fail) return detailFailed(ref, "build-host", t("Unable to read the image {n}", { n: ref }));
    const id = o.untagged ? ref : o.long ? "7d02c5e81fa6" : o.none ? "0c5e77b1d9a3" : "e3f7d20c9b18";
    const by = o.long ? [...run(`${LONG_PROJECT}-reporting-worker-1`), [`${LONG_PROJECT}-reporting-worker-2`, "restarting"]] : o.none || o.untagged ? [] : o.many ? JOBS.slice(0, 30).map((j) => [j.name, j.state]) : [["shop-db-1", "running"], ["nightly-backup", "exited"]];
    const tags = o.untagged ? [] : o.long ? [ref, `${LONG_REPO}:latest`] : o.none ? [ref] : ["postgres:17", "postgres:17.2"];
    const facts = two(
      dl(t("Facts"), [[t("Image ID"), SHA(id), { mono: true, copy: "image ID" }], [t("Platform"), "linux/amd64"], [t("Layers"), o.long ? "31" : o.none || o.untagged ? "9" : "14"]]),
      dl(t("Facts"), [[t("Size"), size(o.long ? 1820 : o.untagged ? 96.4 : o.none ? 214 : 438)], [t("Created"), ago(o.long ? [3, "hour"] : o.none || o.untagged ? [9, "day"] : [33, "day"]), { tip: absolute(o.long ? [3, "hour"] : o.none || o.untagged ? [9, "day"] : [33, "day"]) }]]),
      dl(t("Digest"), [[t("Digest"), o.none || o.untagged ? dash : `${ref.split(":")[0] === "registry.example" ? LONG_REPO : ref.split(":")[0]}@${SHA("3267c505060a")}`, { mono: !(o.none || o.untagged), ...(o.none || o.untagged ? {} : { copy: "digest" }) }]]));
    const tagRows = sec(t("Tags"), !tags.length ? emptyIn("tag", t("This image has no tag.")) : `<div class="nt-rows">${tags.map((x) => `<div class="nt-row">${cut(x, "mono nm")}<span class="cp" title="${at(t("Copy {w}", { w: t("docker pull name") }))}">${ic("copy")}</span></div>`).join("")}</div>`, tags.length ? `<span class="muted">${tags.length}</span>` : "");
    if (o.untagged) o = { ...o, none: true };
    const defaults = sec(t("What its containers run by default"), two(
      dl(t("Process"), [[t("Entrypoint"), o.none ? t("none") : o.long ? "/usr/local/bin/reporting-entrypoint --config /etc/platform/reporting/orders-eu-west-1.yaml --log-format json" : "docker-entrypoint.sh", { mono: !o.none }], [t("Command"), o.none ? "node server.js" : o.long ? "worker --queue orders-eu-west-1-production" : "postgres", { mono: true }], [t("Working dir"), o.none ? "/app" : "/", { mono: true }]]),
      dl(t("Connections"), [[t("User"), o.none ? "node" : dash, { mono: !!o.none }], [t("Ports"), o.none ? "8000/tcp" : o.long ? "8080/tcp, 8443/tcp, 9102/tcp" : "5432/tcp", { mono: true }], [t("Health check"), o.none || o.long ? "curl -f http://localhost:8000/health" : t("none"), { mono: !!(o.none || o.long) }]])));
    return detail({
      title: ref, stale: o.stale, menu: o.menu,
      badges: by.length ? "" : bdg("neu", t("Unused")),
      sub: `${t("Image")} · build-host`,
      body: `${facts}${usersSec(by, t("No container uses it."))}${o.many ? "" : `${tagRows}${defaults}${closedSec(t("Labels"), o.none ? 4 : o.long ? 12 : 0)}`}`,
    });
  }
  // The ⋯ menu is the list row's, with Refresh in front.
  const imageMenu = () => `<div class="menu dg-menu" role="menu" aria-label="${at(t("Actions for {n}", { n: "postgres:17.2" }))}">${item("arrow-clockwise", t("Refresh"))}${item("copy", t("Copy ID"))}${item("copy", t("Copy <code>docker pull</code> name").replace("<code>", '<span class="mono">').replace("</code>", "</span>"))}<div class="ms"></div>${item("delete", t("Remove…"), "danger", t("Used by 1 running container ({n}). Stop and remove it first. Docker refuses to remove an image a running container uses.", { n: "shop-db-1" }))}</div>`;
  function inspectSheet(what, name) {
    const J = [["{", 0], ['"Id": "sha256:e3f7d20c9b18…",', 1], ['"RepoTags": [', 1], ['"postgres:17",', 2], ['"postgres:17.2"', 2], ["],", 1], ['"Created": "2026-11-21T09:14:02Z",', 1], ['"Architecture": "amd64",', 1], ['"Os": "linux",', 1], ['"Size": 438214656,', 1], ['"Config": { … },', 1], ['"RootFS": { … }', 1], ["}", 0]];
    return `<div class="scrim"></div><div class="drw" role="dialog" aria-label="${at(name)}"><div class="sheet-h"><div style="flex: 1; min-width: 0"><h2 class="mono">${name}</h2><p>${t("{c} on {h}", { c: `<span class="mono">docker ${what} inspect ${name}</span>`, h: "build-host" })}</p></div><button class="b ib" aria-label="${t("Close")}">${ic("dismiss")}</button></div><div class="sheet-b"><pre class="nt-code" lang="en">${J.map(([s, d]) => "  ".repeat(d) + s.replace(/</g, "&lt;")).join("\n")}</pre></div></div>`;
  }

  // ---------- Volume ----------
  function volumePage(o = {}) {
    const name = o.secret ? "shop_reports" : o.long ? `${LONG_PROJECT}_reporting_archive` : o.none ? "4be1f0c2d97a58e36c0b71fd294ea8650c3d7b19fe82a46d5b0c97e1a3f4d268" : "shop_pgdata";
    if (o.fail) return detailFailed(name, "build-host", t("Unable to read the volume {n}", { n: name }));
    const by = o.long ? [...run(`${LONG_PROJECT}-reporting-worker-1`), [`${LONG_PROJECT}-reporting-worker-2`, "restarting"]] : o.none ? [] : o.secret ? [["shop-worker-1", "restarting"]] : [["shop-db-1", "running"], ["nightly-backup", "exited"]];
    const project = o.long ? LONG_PROJECT : o.none ? "" : "shop";
    const facts = two(
      dl(t("Facts"), [[t("Driver"), "local"], [t("Scope"), "local"]]),
      dl(t("Facts"), [[t("Size"), o.none || o.long || o.secret ? dash : size(1290)], [t("Created"), ago(o.none ? [9, "day"] : [6, "day"]), { tip: absolute(o.none ? [9, "day"] : [6, "day"]) }], [t("Project"), project ? lnk(project) : dash, project ? { html: true } : {}]]),
      dl(t("Mountpoint"), [[t("Mountpoint"), `/var/lib/docker/volumes/${name}/_data`, { mono: true, copy: "mountpoint" }]]));
    // Any value can hold a password, so none is in the page until it is shown.
    const options = o.secret ? [["device"], ["o", "username=reports,password=example-only,vers=3.0,uid=1000,gid=1000,file_mode=0640,dir_mode=0750,iocharset=utf8,noserverino"], ["type"]] : o.long ? [["device"], ["o"], ["type"]] : [];
    return detail({
      title: name, stale: o.stale, badges: by.length ? "" : bdg("neu", t("Unused")), sub: `${t("Volume")} · build-host`,
      body: `${facts}${usersSec(by, t("No container uses it."))}${options.length ? hiddenSec(t("Driver options"), t("Driver options"), t("{n} options · values hidden until shown", { n: options.length }), options) : ""}${closedSec(t("Labels"), o.none ? 1 : 3)}`,
    });
  }

  // ---------- Network ----------
  function networkPage(o = {}) {
    const name = o.long ? `${LONG_PROJECT}_reporting_private` : o.none ? "backup_private" : "shop_default";
    if (o.fail) return detailFailed(name, "build-host", t("Unable to read the network {n}", { n: name }));
    const by = o.long ? [...run(`${LONG_PROJECT}-reporting-worker-1`), [`${LONG_PROJECT}-reporting-worker-2`, "restarting"]] : o.none ? [] : SHOP;
    const project = o.long ? LONG_PROJECT : o.none ? "" : "shop";
    const yes = (v) => t(v ? "yes" : "no");
    const facts = two(
      dl(t("Facts"), [[t("Driver"), "bridge"], [t("Scope"), "local"], [t("Network ID"), "8c1f4e07ab52…", { mono: true, copy: "network ID" }], [t("Created"), ago([6, "day"]), { tip: absolute([6, "day"]) }]]),
      dl(t("Facts"), [[t("Project"), project ? lnk(project) : dash, project ? { html: true } : {}], [t("Internal"), yes(o.long || o.none)], [t("Attachable"), yes(false)], ["IPv6", yes(!o.none)]]));
    const nets = o.long ? [["2001:db8:18:4a00:9c00::/72", "2001:db8:18:4a00:9c00::1"], ["172.28.0.0/16", "172.28.0.1"]] : o.none ? [["172.20.0.0/16", "172.20.0.1"]] : NETWORKS[5].subnets;
    const subnets = sec(t("Subnets"), tbl(t("Subnets"), [[t("Subnet"), 0], [t("Gateway"), W(420, 480)]], nets.map(([s, g]) => `<tr>${td(cut(s, "mono"))}${td(cut(g, "mono"))}</tr>`), "sm dg-in"), `<span class="muted">${nets.length}</span>`);
    // Docker's inspect holds an address for a running container only.
    const ip = (n, s, i) => (s === "running" ? `${td(cut(`172.${o.long ? 28 : 18}.0.${i + 2}`, "mono"))}${td(cut(o.long ? `2001:db8:18:4a00:9c00::${i + 2}` : `fd00:18::${i + 2}`, "mono"))}` : `${td(dash, "muted")}${td(dash, "muted")}`);
    return detail({
      title: name, stale: o.stale, badges: `${o.long || o.none ? bdg("info", t("Internal")) : ""}${by.length ? "" : bdg("neu", t("Unused"))}`, sub: `${t("Network")} · build-host`,
      body: `${facts}${subnets}${usersSec(by, t("No container is attached to it."), [[t("IPv4 address"), 150], [t("IPv6 address"), W(210, 250)]], ip)}${closedSec(t("Labels"), o.none ? 0 : 3)}`,
    });
  }
