  // ---------- Containers, Images, Volumes, Networks: the lists (§4.3) ----------
  const W = (a, b) => (narrow() ? a : b);
  const listPage = ({ title, sub, actions = "", bar = "", region, footer = "", live = true }) => `<div class="pg">${phead({ title, badges: live ? liveBdg() : "", sub, actions: actions || refresh() })}${bar ? `<div class="pg-bar">${bar}</div>` : ""}<div class="pg-region">${region}${footer}</div></div>`;
  const matched = (n, all, kind) => t(`{n} of {all} ${kind}`, { n: nf(n), all: nf(all) });

  // ---------- Containers ----------
  const CCOLS = (o) => [[box(o.all ?? false, t("Select every container shown")), 48], [t("Name"), 0], [t("Image"), W(196, 400)], [t("State"), W(288, 320)], [t("Ports"), W(104, 240)], [t("Created"), W(134, 170)]];
  const cRow = (c, on) => `<tr class="${on ? "sel" : ""}">${td(box(on, t("Select {n}", { n: c.name })))}${td(lnk(c.name))}${td(imageRef(c.image, "muted"))}${td(stateCell(c))}${td(c.ports ? cut(c.ports, "mono muted") : '<span class="muted">—</span>')}${td(ago(c.created), "muted")}</tr>`;
  const words = (list) => [nContainers(list.length), ...[["running", "{n} running"], ["restarting", "{n} restarting"], ["paused", "{n} paused"]].map(([s, w]) => [list.filter((c) => c.state === s).length, w]).filter(([n]) => n > 0).map(([n, w]) => t(w, { n: nf(n) }))].join(" · ");
  function gRow(project, list, picked, link = true) {
    const on = list.every((c) => picked.has(c.name)) ? true : list.some((c) => picked.has(c.name)) ? "some" : false;
    const dir = DIRS[project];
    return `<tr class="grp">${td(box(on, t(project ? "Select the containers of {p}" : "Select the containers of no project", { p: project })))}<td colspan="${project ? 4 : 5}"><span class="dg-g">${ic("chevron-down", "sm")}${project ? ic("stack", "sm") : ""}${project ? (link ? lnk(project, "gn") : cut(project, "gn")) : `<span class="gn">${t("No project")}</span>`}<span class="dg-cut muted" title="${at(words(list) + (dir ? ` · ${dir}` : ""))}">${words(list)}${dir ? ` · <span class="mono">${dir}</span>` : ""}</span></span></td>${project ? `<td class="r act">${more(project)}</td>` : ""}</tr>`;
  }
  const groupsOf = (list) => [...new Set(list.map((c) => c.project))].sort((a, b) => (a === "") - (b === "") || a.localeCompare(b));
  // Running first, then restarting, then the rest, each by name (byStateThenName).
  const rank = (c) => ({ running: 0, restarting: 1, paused: 1 })[c.state] ?? 2;
  const order = (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name);
  function cTable(list, o = {}) {
    const picked = new Set(o.picked ?? []);
    const body = o.flat ? list.map((c) => cRow(c, picked.has(c.name))) : groupsOf(list).flatMap((p) => { const g = list.filter((c) => c.project === p); return [gRow(p, g, picked, !o.project), ...[...g].sort(order).map((c) => cRow(c, picked.has(c.name)))]; });
    return `<div class="nt-fill">${tbl(t("Containers"), CCOLS(o), body, "dg-c5")}</div>`;
  }
  // Bulk actions stand in the page's header, once rows are selected (§4.3).
  // Start is off when nothing selected is stopped.
  const bulk = (n, off = "", start = true) => `<span class="muted dg-nw">${t("{n} selected", { n: nf(n) })}</span>${[["play", "Start"], ["stop", "Stop"], ["arrow-clockwise", "Restart"], ["delete", "Remove…"]].map(([i, l]) => (off ? offBtn(`${ic(i)}${t(l)}`, off) : l === "Start" && !start ? btn(i, t(l), "dis", " disabled") : btn(i, t(l)))).join("")}`;
  const find = (ph, q) => search(ph, q, 320).replace("<div ", `<div title="${at(q || ph)}" `);
  const cBar = (o = {}) => `${find(t("Filter by name, image or label"), o.q)}${chips(o.counts ?? [["All", 11], ["Running", 7], ["Stopped", 3], ["Problems", 3]], o.chip ?? "All")}${o.project ? "" : check(t("Group by project"), !o.flat)}`;
  const lastEvent = (n = "shop-worker-1", e = "die") => t("Last event {a} ({n} {e})", { a: ago([12, "second"]), n, e });
  function containersPage(o = {}) {
    const host = o.host ?? "build-host";
    const list = o.states ? [...STATE_CONTAINERS].sort(order) : o.long ? LONG_CONTAINERS : CONTAINERS;
    const title = t("Containers");
    if (o.fail) return listPage({ title, sub: host, live: false, region: failedRead(t("Unable to read the containers")) });
    if (o.none) return listPage({ title, sub: `${host} · ${nContainers(0)}`, region: empty("box-multiple", t("No containers on this host.")) });
    if (o.noMatch) return listPage({ title, sub: `${host} · ${words(list)}`, bar: cBar({ q: "payments-api" }), region: noMatch(t("No containers match “{f}”", { f: "payments-api" })), footer: foot(lastEvent(), matched(0, 11, "containers")) });
    const picked = o.picked ?? [];
    const counts = o.long ? [["All", 3], ["Running", 2], ["Stopped", 0], ["Problems", 2]] : o.states ? [["All", 11], ["Running", 4], ["Stopped", 4], ["Problems", 4]] : undefined;
    return listPage({
      title, live: !o.stale, sub: `${host} · ${words(list)}`,
      actions: `${refresh()}${picked.length ? bulk(picked.length, "", list.some((c) => picked.includes(c.name) && rank(c) === 2)) : ""}`,
      bar: cBar({ counts, flat: o.states }),
      region: `${o.stale ? failedAgain() : ""}${o.partly ? `<div class="dg-stale">${al("bad", "error-circle", t("Unable to stop {n}", { n: "shop-db-1" }), `<span lang="en">cannot stop container: tried to kill container, but did not receive an exit event</span>`).replace(/<\/div>$/, `<button class="b ib subtle dg-x" aria-label="${at(t("Dismiss"))}">${ic("dismiss")}</button></div>`)}</div>` : ""}${cTable(list, { picked, flat: o.states, all: picked.length ? "some" : false })}`,
      footer: foot(o.stale ? t("Live updates stopped: {e}. Trying again…", { e: '<span lang="en">the connection was closed</span>' }) : o.states ? lastEvent("ledger-worker-1") : o.long ? lastEvent("web", "start") : lastEvent()),
    });
  }
  // 2,418 containers on a CI host: only the rows in view exist (TableVirtualBody, as the NATS Monitor's grid).
  const JOBS = Array.from({ length: 40 }, (_, i) => C(`runner-job-${48213 + i * 7}-${["build", "test", "lint", "e2e"][i % 4]}`, "", "", `registry.example:5000/ci/${["node:22.12", "rust:1.83", "node:22.12", "browser:131"][i % 4]}`, i % 7 === 5 ? "exited" : "running", "", i % 7 === 5 ? 1 : null, [i % 7 === 5 ? 9 : 2 + i, "minute"], [2 + i, "minute"]));
  function manyContainers(o = {}) {
    const list = o.q ? JOBS.map((j) => ({ ...j, name: j.name.replace(/\w+$/, o.q) })) : JOBS;
    const counts = [["All", 2418], ["Running", 1906], ["Stopped", 497], ["Problems", 164]];
    const why = t("Actions take at most {n} containers at once.", { n: 200 });
    return listPage({
      title: t("Containers"), sub: `ci-runner · ${nContainers(2418)} · ${t("{n} running", { n: nf(1906) })}`,
      actions: `${refresh()}${o.q ? bulk(312, why) : ""}`,
      bar: cBar({ counts, q: o.q, flat: false }),
      region: `${o.q ? `<p class="nt-ro">${why} ${t("Narrow the filter or clear some rows.")}</p>` : ""}<div class="dg-scroll"><span class="dg-thumb" style="top: 41%"></span>${cTable(list, { flat: true, picked: o.q ? list.map((j) => j.name) : [], all: !!o.q })}</div>`,
      footer: foot(t("Last event {a} ({n} {e})", { a: ago([2, "second"]), n: "runner-job-48213-build", e: "start" }), o.q ? matched(312, 2418, "containers") : ""),
    });
  }
  // The Remove dialog names what goes; with many names the list scrolls inside it.
  function removeMany() {
    const names = JOBS.slice(0, 24).map((j) => j.name);
    const title = t("Remove {w}?", { w: nContainers(48) });
    return `<div class="scrim"></div><div class="dlg dg-dlg" role="alertdialog" aria-label="${at(title)}"><h2 class="dt">${title}</h2><p class="dd">${t("On {h}. Their logs and writable layers go with them. Named volumes stay.", { h: "ci-runner" })}</p>
      <div class="dg-names mono" tabindex="0" aria-label="${at(nContainers(48))}">${names.map((n) => `<span>${n}</span>`).join("")}</div>
      ${check(t("Remove their anonymous volumes"), true)}${check(`${t("Force: stop running containers first")} <span class="muted">· ${t("{n} running", { n: 41 })}</span>`, false)}<span class="muted dg-cap">${t("Without Force, Docker refuses to remove a running container. The others are removed.")}</span>
      <div class="df"><button class="b">${t("Cancel")}</button>${dangerBtn(t("Remove {n} containers", { n: 48 }))}</div></div>`;
  }

  // ---------- Images ----------
  const ICOLS = () => [[t("Repository"), 0], [t("Tag"), W(116, 200)], [t("ID"), W(134, 170)], [t("Size"), W(80, 110), "r"], [t("Created"), W(112, 170)], [t("Used by"), W(240, 400)], ["", 52]];
  const iRow = (i) => `<tr>${td(i.repo === "<none>" ? `<span class="lnk mono" title="sha256:${i.id}…">&lt;none&gt;</span>` : imageRef(i.repo, "lnk"))}${td(i.tag === "<none>" ? '<span class="mono muted">&lt;none&gt;</span>' : cut(i.tag, "mono"))}${td(`<span class="idcell mono muted"><span title="sha256:${i.id}…">${i.id}</span><span class="cp" title="${at(t("Copy {w}", { w: t("image ID") }))}">${ic("copy")}</span></span>`)}${td(size(i.size), "r")}${td(ago(i.created), "muted")}${td(usedBy(i.by, narrow() ? 1 : 2))}<td class="r act">${more(`${i.repo}:${i.tag}`)}</td></tr>`;
  const iBar = (o = {}) => `${find(t("Filter by repository, tag or ID"), o.q)}${check(t("Show dangling ({n})", { n: nf(o.dangling ?? 1) }), false)}${check(t("Only unused"), !!o.unused)}`;
  function imagesPage(o = {}) {
    const title = t("Images"), host = o.many ? "ci-runner" : "build-host";
    if (o.fail) return listPage({ title, sub: host, live: false, region: failedRead(t("Unable to read the images"), host, "refused") });
    if (o.none) return listPage({ title, sub: `${host} · ${t("{n} images", { n: 0 })}`, region: empty("image", t("No images on this host.")) });
    const list = o.long ? [{ repo: LONG_REPO, tag: "2026.12.24-build.48213-linux-amd64", id: "7d02c5e81fa6", size: 1820, created: [3, "hour"], by: run(`${LONG_PROJECT}-reporting-worker-1`, `${LONG_PROJECT}-reporting-worker-2`, "web") }, ...IMAGES.slice(0, 2)]
      : o.many ? Array.from({ length: 40 }, (_, i) => ({ repo: `registry.example:5000/ci/${["browser", "node", "rust"][Math.floor(i / 10)]}`, tag: `build-${48213 - i * 7}`, id: ((0x4f9a2c1e7b03 + i * 0x1c3a5f97b1) % 0xffffffffffff).toString(16).padStart(12, "0"), size: 212 + ((i * 37) % 600), created: [2 + i, "hour"], by: i % 3 ? [] : run(`runner-job-${48213 + i * 7}-build`) })) : IMAGES;
    const sub = o.many ? `${host} · ${t("{n} images", { n: nf(1248) })} · ${size(412600)} · ${t("{n} dangling ({s}) hidden", { n: 86, s: size(9400) })}` : o.long ? `${host} · ${t("{n} images", { n: 3 })} · ${size(2038)}` : `${host} · ${t("{n} images", { n: 9 })} · ${size(1820)} · ${t("{n} dangling ({s}) hidden", { n: 1, s: size(96.4) })}`;
    if (o.noMatch) return listPage({ title, sub, bar: iBar({ q: "payments" }), region: noMatch(t("No images match “{f}”", { f: "payments" })), footer: foot("", matched(0, 9, "images")) });
    return listPage({ title, sub, live: !o.stale, bar: iBar({ dangling: o.many ? 86 : o.long ? 0 : 1 }), region: `${o.stale ? failedAgain() : ""}<div class="nt-fill${o.many ? " dg-scroll" : ""}">${o.many ? '<span class="dg-thumb" style="top: 12%"></span>' : ""}${tbl(title, ICOLS(), list.map(iRow))}</div>${o.menu ?? ""}` });
  }

  // ---------- Volumes ----------
  const VCOLS = () => [[t("Name"), 0], [t("Driver"), W(110, 160)], [t("Size"), W(96, 130), "r"], [t("Used by"), W(340, 520)], ["", 52]];
  const vRow = (v) => `<tr>${td(lnk(v.name, "mono"))}${td(v.driver ?? "local", "muted")}${td(size(v.size), "r")}${td(usedBy(v.by))}<td class="r act">${more(v.name)}</td></tr>`;
  const vBar = (o = {}) => `${find(t("Filter by name or label"), o.q)}${chips([["All", o.all ?? 6], ["Unused", o.unused ?? 1]], "All")}`;
  function volumesPage(o = {}) {
    const title = t("Volumes"), host = o.many ? "ci-runner" : "build-host";
    if (o.fail) return listPage({ title, sub: host, live: false, region: failedRead(t("Unable to read the volumes")) });
    if (o.none) return listPage({ title, sub: `${host} · ${t("{n} volumes", { n: 0 })}`, region: empty("hard-drive", t("No volumes on this host.")) });
    const sub = (n, s, u) => `${host} · ${t("{n} volumes", { n: nf(n) })} · ${s === null ? "" : `${size(s)} · `}${t("{n} unused", { n: nf(u) })}`;
    if (o.noMatch) return listPage({ title, sub: sub(6, 10180, 1), bar: vBar({ q: "payments" }), region: noMatch(t("No volumes match “{f}”", { f: "payments" })), footer: foot("", matched(0, 6, "volumes")) });
    const list = o.long ? [{ name: `${LONG_PROJECT}_reporting_archive`, size: null, by: run(`${LONG_PROJECT}-reporting-worker-1`, `${LONG_PROJECT}-reporting-worker-2`) }, { name: "4be1f0c2d97a58e36c0b71fd294ea8650c3d7b19fe82a46d5b0c97e1a3f4d268", size: 0, by: [] }, { name: "web_logs", size: 12.4, by: run("web") }]
      : o.many ? Array.from({ length: 40 }, (_, i) => ({ name: `runner-cache-${48213 + i * 7}`, size: 120 + ((i * 71) % 900), by: i % 4 ? run(`runner-job-${48213 + i * 7}-build`) : [] })) : o.sizes ? VOLUMES.map((v) => ({ ...v, size: null })) : VOLUMES;
    return listPage({ title, live: !o.stale, sub: o.many ? sub(1630, 864000, 402) : o.long ? sub(3, 12.4, 1) : sub(6, o.sizes ? null : 10180, 1), bar: vBar(o.many ? { all: 1630, unused: 402 } : o.long ? { all: 3 } : {}), region: `${o.stale ? failedAgain() : ""}<div class="nt-fill${o.many ? " dg-scroll" : ""}">${o.many ? '<span class="dg-thumb" style="top: 30%"></span>' : ""}${tbl(title, VCOLS(), list.map(vRow))}</div>`, footer: o.sizes ? foot(t("Docker could not measure the volumes: {e}", { e: '<span lang="en">context deadline exceeded</span>' })) : "" });
  }

  // ---------- Networks ----------
  const NCOLS = () => [[t("Name"), 0], [t("Driver and scope"), W(138, 200)], [t("Subnet"), W(214, 340)], [t("Used by"), W(286, 480)], ["", 52]];
  // One line: the first subnet, then "+n more", which takes the focus and lists every subnet with its gateway.
  function subnetCell(list, open) {
    if (!list.length) return '<span class="muted">—</span>';
    const text = ([s, g]) => (g ? `${s} · ${g}` : s);
    return `<span class="dg-ub">${cut(text(list[0]), "mono muted", list[0][0])}${list.length > 1 ? `<span class="muted more" tabindex="0" title="${at(list.map(text).join("\n"))}">${t("+{n} more", { n: list.length - 1 })}${open ? `<span class="dg-tip mono" role="tooltip">${list.map((x) => `<span>${text(x)}</span>`).join("")}</span>` : ""}</span>` : ""}</span>`;
  }
  const nBadges = (n) => `${n.builtIn ? bdg("neu sm", t("Predefined")) : ""}${n.internal ? bdg("info sm", t("Internal")) : ""}`;
  const nRow = (n) => `<tr>${td(`<span class="nmc">${lnk(n.name, "mono tx")}${nBadges(n)}</span>`)}${td(`${n.driver} · ${n.scope}`, "muted")}${td(subnetCell(n.subnets, n.open), n.open ? "dg-open" : "")}${td(usedBy(n.by))}<td class="r act">${more(n.name)}</td></tr>`;
  const nBar = (o = {}) => `${find(t("Filter by name, driver or subnet"), o.q)}${chips([["All", o.all ?? 6], ["Unused", o.unused ?? 1]], "All")}`;
  function networksPage(o = {}) {
    const title = t("Networks"), host = o.many ? "ci-runner" : "build-host";
    if (o.fail) return listPage({ title, sub: host, live: false, region: failedRead(t("Unable to read the networks")) });
    const sub = (n, u) => `${host} · ${t("{n} networks", { n: nf(n) })} · ${t("{n} unused", { n: nf(u) })}`;
    if (o.noMatch) return listPage({ title, sub: sub(6, 1), bar: nBar({ q: "10.42." }), region: noMatch(t("No networks match “{f}”", { f: "10.42." })), footer: foot("", matched(0, 6, "networks")) });
    const list = o.none ? NETWORKS.slice(0, 3).map((n) => ({ ...n, by: [] })) : o.long ? [...NETWORKS.slice(0, 3).map((n) => ({ ...n, by: [] })), { name: `${LONG_PROJECT}_reporting_private`, driver: "bridge", scope: "local", internal: true, subnets: [["2001:db8:18:4a00:9c00::/72", "2001:db8:18:4a00:9c00::1"], ["172.28.0.0/16", "172.28.0.1"]], by: run(`${LONG_PROJECT}-reporting-worker-1`, `${LONG_PROJECT}-reporting-worker-2`, "web") }]
      : o.many ? [...NETWORKS.slice(0, 3).map((n) => ({ ...n, by: [] })), ...Array.from({ length: 37 }, (_, i) => ({ name: `runner-net-${48213 + i * 7}`, driver: "bridge", scope: "local", subnets: [[`10.${100 + Math.floor(i / 16)}.${(i * 16) % 256}.0/20`, `10.${100 + Math.floor(i / 16)}.${(i * 16) % 256}.1`]], by: run(`runner-job-${48213 + i * 7}-build`) }))] : [...NETWORKS];
    if (o.tip) list[5] = { ...list[5], open: true };
    return listPage({ title, live: !o.stale, sub: o.many ? sub(512, 38) : o.none ? sub(3, 0) : o.long ? sub(4, 0) : sub(6, 1), bar: nBar(o.many ? { all: 512, unused: 38 } : o.none ? { all: 3, unused: 0 } : o.long ? { all: 4, unused: 0 } : {}), region: `${o.stale ? failedAgain() : ""}<div class="nt-fill${o.many ? " dg-scroll" : ""}">${o.many ? '<span class="dg-thumb" style="top: 1%"></span>' : ""}${tbl(title, NCOLS(), list.map(nRow))}</div>` });
  }
