<script>
"use strict";
/* Popups, dialogs, taking a theme away, and the Mightyconsole step (a proposal). */
const FORMATS = [
  ["css", "CSS file", "For any web app", (n) => `${n}.css`, "Add the file to the app and load it before the app's own styles."],
  ["tailwind", "Tailwind theme", "For apps with Tailwind 4", (n) => `${n}.tailwind.css`, "Load it after Tailwind and after the CSS file."],
  ["shadcn", "shadcn/ui colours", "For apps with shadcn/ui parts", (n) => `${n}.shadcn.css`, "Load it after the CSS file."],
  ["figma", "Figma variables", "For a design in Figma", (n) => `${n}.figma.json`, "Figma reads it with a plugin that imports variables."],
  ["theme", "Theme file", "To change the theme again later", (n) => `${n}.theme.json`, "Open it here with Themes, Open a theme file or link."],
];
const EXPERT_FORMATS = [
  ["dtcg", "DTCG JSON", "Design token tools", (n) => `${n}.tokens.json`, "Every token with its type, value per mode and aliases."],
  ["ts", "TypeScript constants", "Canvas, charts, tests", (n) => `${n}.tokens.ts`, "Typed names and resolved values per mode."],
  ["monaco", "Monaco theme", "Code editors", (n) => `${n}.monaco.ts`, "Call monaco.editor.defineTheme before creating an editor."],
  ["registry", "shadcn registry item", "Self-hosted registry", (n) => `theme-${n}.json`, "Run shadcn add with the path of this file."],
];
const HEAD_FILE = { css: "tokens.css", tailwind: "tailwind-theme.css", shadcn: "shadcn-alias.css", figma: "figma-variables.json", dtcg: "tokens.dtcg.json", ts: "tokens.ts", monaco: "monaco-theme.ts", registry: "registry-theme.json" };

Object.assign(Studio.prototype, {
  overlay() {
    const { s } = this;
    let out = "";
    if (s.pop === "colour" && !s.adv) out += this.colourPop();
    if (s.dlg) out += `<div class="scrim" data-theme="${s.chrome}">${{ use: () => this.useDialog(), open: () => this.openDialog(), checks: () => this.checksDialog() }[s.dlg]()}</div>`;
    if (s.toast) out += `<div class="toast" role="status">${ic("checkmark-circle-f", "c-ok")}<span class="ell">${esc(s.toast.text)}</span>${s.toast.undo ? `<button class="btn sub sm" data-a="toastundo" data-k="toastundo">${t("Undo")}</button>` : s.toast.back ? `<button class="btn sub sm" data-a="unmine">${t("Undo")}</button>` : ""}<button class="ib sm" data-a="toast" aria-label="Close">${ic("dismiss")}</button></div>`;
    return out;
  },
  dialog(title, body, footer, width, sub = "") {
    return `<div class="dlg" role="dialog" aria-modal="true" aria-label="${esc(title)}" style="width:${width}px"><header><div class="col grow"><span class="sub1 ell" title="${esc(title)}">${esc(title)}</span>${sub ? `<span class="cap mut">${sub}</span>` : ""}</div><button class="ib" data-a="dlg" data-v="" data-k="close" aria-label="Close">${ic("dismiss", "lg")}</button></header><div class="body" data-scroll="dlg">${body}</div>${footer ? `<footer>${footer}</footer>` : ""}</div>`;
  },
  colourPop() {
    const { s } = this, main = Read.main(s.doc), moved = this.moved(main), shade = moved ? null : shadeOf(s.doc);
    const rows = [0.07, 0.12, 0.17].flatMap((c) => Array.from({ length: 12 }, (_, i) => BY.oklchToHex({ l: 0.55, c: Math.min(c, BY.maxChroma(0.55, i * 30 + 15)), h: i * 30 + 15 })));
    return `<div class="pop colpop" role="dialog" aria-label="${t("Main colour")}"><div class="row"><span class="sub2">${t("Main colour")}</span><button class="ib sm sp" data-a="pop" data-v="colour" data-k="popclose" aria-label="Close">${ic("dismiss")}</button></div>
      <div class="pal" role="group" aria-label="Colours">${rows.map((c, i) => `<button data-a="main" data-v="${c}" data-k="p${c}" style="background:${c}" aria-label="${STRENGTHS[Math.floor(i / 12)]} ${HUES[i % 12]}" title="${STRENGTHS[Math.floor(i / 12)]} ${HUES[i % 12]}" aria-pressed="${(s.typed ?? main) === c}"></button>`).join("")}</div>
      <canvas class="plane" width="342" height="108" role="slider" tabindex="0" data-k="plane" aria-label="Any colour, stronger towards the top" aria-valuemin="0" aria-valuemax="360" aria-valuenow="${Math.round(BY.parseColor(main).h)}" aria-valuetext="${main}"></canvas>
      <div class="fld"><span>Colour code</span><div class="row"><i class="swt" data-bg style="background:${main}"></i><input class="inp mono" data-c="hex" data-k="hex2" value="${esc(s.hexBad ?? s.typed ?? main)}" aria-label="Colour code" ${s.hexBad === null ? "" : 'aria-invalid="true" aria-describedby="hexerr2"'} spellcheck="false"></div>${s.hexBad === null ? "" : this.hexError("hexerr2")}</div>
      ${s.hexBad === null && shade ? `<div class="col" style="gap:8px"><div class="row two"><span class="col"><i style="background:${main}"></i><span class="cap mut">Buttons</span></span><span class="col"><i style="background:${shade}"></i><span class="cap mut">Outlines and switches, in light</span></span></div>${this.shownAs(main)}</div>` : ""}${s.hexBad !== null || !moved ? "" : `<div class="col" style="gap:8px"><div class="row two"><span class="col"><i style="background:${s.typed}"></i><span class="cap mut">Entered</span></span>${ic("chevron-right", "mut")}<span class="col"><i style="background:${main}"></i><span class="cap mut">Shown</span></span></div>${this.shownAs(main)}${this.canBeExact() ? `<button class="lnk cap" data-a="exact" data-k="exact" style="align-self:start">Use ${s.typed} exactly</button>` : ""}</div>`}</div>`;
  },
  checksDialog() {
    const { s } = this, d = derive(s.doc), groups = hardToRead(d);
    if (!groups.length) return this.dialog(checkLine(groups), `<p>Every text and outline is easy to see in light and dark.</p>`, `<button class="btn pri" data-a="dlg" data-v="">Close</button>`, 480);
    const fixedDoc = madeReadable(s.doc), f = derive(fixedDoc), a = Read.main(s.doc), b = Read.main(fixedDoc);
    const varOf = (p) => `var(--by-${p.replace(/\./g, "-")})`;
    const demo = (dd, g) => { const m = g.worst, under = m.over ? varOf("color.bg.canvas") : "transparent";
      return `<div class="demo" data-t="${dd.id}" data-theme="${g.theme}" data-density="comfortable" style="background:linear-gradient(${varOf(m.bg)},${varOf(m.bg)}),${under === "transparent" ? varOf("color.bg.canvas") : under}">${g.text ? `<span style="color:${varOf(m.fg)}">${g.name === "Text on buttons" ? "Save" : "Late orders"}</span>` : `<span style="width:88px;height:22px;border:2px solid ${varOf(m.fg)};border-radius:4px"></span>`}</div>`; };
    return this.dialog(checkLine(groups), `<div class="chk"><span></span><span class="cap mut">Now</span><span></span><span class="cap mut">After the fix</span>
      ${groups.map((g) => `<div class="col"><span>${g.name}</span><span class="cap mut">${g.themes.size > 1 ? "Light and dark" : g.theme === "dark" ? "Dark" : "Light"}${g.state ? `, ${g.state}` : ""}</span></div>${demo(d, g)}${ic("chevron-right", "mut")}${demo(f, g)}`).join("")}</div>
      ${a !== b ? `<p class="row" style="margin-top:14px;flex-wrap:wrap">The main colour changes from <i class="dot" style="background:${a}"></i><span class="mono">${a}</span> to <i class="dot" style="background:${b}"></i><span class="mono">${b}</span></p>` : ""}`,
      `<button class="btn sec" data-a="dlg" data-v="">Cancel</button><button class="btn pri" data-a="readable" data-k="fix">${t("Make readable")}</button>`, 560);
  },
  useDialog() {
    const { s } = this, groups = hardToRead(derive(s.doc)), bad = groups.length > 0, n = slug(s.name);
    const all = [...FORMATS, ...(s.adv ? EXPERT_FORMATS : [])], f = all.find(([id]) => id === s.format) ?? all[0];
    const dis = bad ? "disabled" : "";
    const stop = bad ? `<div class="alert bad" style="margin-bottom:14px">${ic("error-circle-f", "c-bad")}<div class="grow"><b class="strong">${checkLine(groups)}.</b> ${checkWhere(groups)}. Fix this before taking the theme away.</div><button class="btn sec sm" data-a="readable" data-k="fix2">${t("Make readable")}</button></div>` : "";
    const app = () => `<div class="fmt"><div class="col" role="group" aria-label="File">${all.map(([id, l, w]) => `<button class="opt" data-a="format" data-v="${id}" data-k="f-${id}" aria-pressed="${id === f[0]}"><span>${l}</span><span class="cap mut">${w}</span></button>`).join("")}${s.adv ? "" : `<span class="cap mut" style="padding:8px 10px">4 more formats in Advanced</span>`}</div>
        <div class="col" style="gap:12px"><div class="col"><span class="sub2">${f[1]}</span><span class="mono cap mut ell" title="${esc(f[3](n))}">${esc(f[3](n))}</span></div><p>${f[4]}</p>
          <div class="row"><button class="btn pri" data-a="download" data-v="${f[0]}" data-k="dl" ${dis}>${ic("arrow-download")}Download</button><button class="btn sec" data-a="copyfile" data-k="cp" ${dis}>${ic("copy")}Copy</button></div>
          ${s.adv && !bad ? `<pre class="cb-box" style="height:176px">${esc(this.fileText(f[0]).split("\n").slice(0, 40).join("\n"))}</pre><span class="mono cap mut" style="overflow-wrap:anywhere">by-tokens export ${f[0]} --theme ./${esc(n)}.theme.json</span>` : ""}</div></div>`;
    const mc = () => `<div class="col" style="gap:14px"><span class="prop">Mockup note: a proposal. Mightyconsole cannot use a theme from here today.</span>
        <ol class="steps"><li><b>1</b><div class="col" style="gap:8px;align-items:flex-start"><span>Download the theme file</span><button class="btn pri" data-a="download" data-v="theme" data-k="dlmc" ${dis}>${ic("arrow-download")}Download</button></div></li>
        <li><b>2</b><span>In Mightyconsole, open Settings › Appearance</span></li><li><b>3</b><span>Under Theme, choose Add theme… and pick the file</span></li></ol></div>`;
    const share = () => { const len = s.link?.length ?? 0; if (len > 32000 && !bad) return `<div class="alert bad">${ic("error-circle-f", "c-bad")}<div class="grow">This theme is too large for a link. Send the theme file instead.</div><button class="btn sec sm" data-a="download" data-v="theme">Download theme file</button></div>`; return `<div class="col" style="gap:14px"><div class="fld"><span>Link to this theme</span><div class="row"><input class="inp mono" readonly data-k="link" aria-label="Link to this theme" value="${bad ? "" : esc(s.link ?? "")}" ${dis}><button class="btn pri" data-a="copylink" data-k="cplink" ${dis}>${ic("copy")}Copy link</button></div><span class="cap mut">The link holds the whole theme. Nothing is uploaded.</span></div>
        ${len > 2000 && !bad ? `<div class="alert warn">${ic("warning-f", "c-warn")}<div class="grow">This link has ${len.toLocaleString("en")} characters. Some mail and chat tools cut it. Send the theme file instead.</div><button class="btn sec sm" data-a="download" data-v="theme" data-k="dllong">Download theme file</button></div>` : ""}</div>`; };
    return this.dialog(`Use ${s.name}`, `${this.seg("usetab", s.use, [["app", "In an app"], ["mc", "In Mightyconsole"], ["share", "Share a link"]], { label: "Where to use it" })}<div style="height:16px"></div>${stop}<div style="min-height:300px">${{ app, mc, share }[s.use]()}</div>`, "", 760);
  },
  openDialog() {
    const { s } = this;
    return this.dialog("Open a theme", `<div class="col" style="gap:14px"><div class="fld"><span>File</span><div class="inp file"><input type="file" accept=".json,.css" data-c="openfile" data-k="openfile2" aria-label="Choose file"><span class="btn sec sm" aria-hidden="true">Choose file</span><span class="${s.openFile ? "" : "mut"} ell">${esc(s.openFile ?? "No file chosen")}</span></div><span class="cap mut">A theme file, or a CSS file with colours</span></div>
        <div class="fld"><span>Or paste a link or the text of a file</span><textarea class="inp mono" rows="6" data-c="opentext" data-k="opentext" aria-label="Link or text" spellcheck="false">${esc(s.openText ?? "")}</textarea>${s.openError ? `<span class="cap err">${ic("error-circle-f")}${esc(s.openError)}</span>` : ""}</div>
        ${s.adv ? `<div class="fld"><span>Format</span><span class="inp" style="width:260px"><span class="grow">Detect</span>${ic("chevron-down")}</span></div>` : ""}</div>`,
      `<button class="btn sec" data-a="dlg" data-v="">Cancel</button><button class="btn pri" data-a="openok" data-k="openok">Open theme</button>`, 600);
  },
  async openText() {
    const { s } = this, pasted = (this.el.querySelector('[data-c="opentext"]')?.value ?? "").trim(), text = pasted || (s.openFileText ?? "");
    s.openText = pasted;
    let theme = null, view = null;
    try {
      if (/[#&]by=/.test(text)) { const r = await BY.decodeState(text); if (r.ok) { theme = r.state.theme; view = r.state.mode; } }
      else if (text) { const r = BY.importTheme(text); theme = r.theme ?? (r.text ? JSON.parse(r.text) : null); }
    } catch { theme = null; }
    if (!theme) s.openError = text ? "Unable to read a theme from this text. Check that the whole link or file was copied." : "Choose a file or paste a link";
    else {
      const doc = { seeds: theme.seeds ?? {}, overrides: theme.overrides ?? {} }, name = this.freshName(theme.name ?? "Opened theme");
      Object.assign(s, { dlg: null, openError: null, screen: "edit", openText: "", openFile: null, openFileText: null, id: null, hexBad: null, bad: null, baseDoc: clone(doc), baseName: name, doc, name, typed: null, past: [], future: [], sample: "table", cmp: "one", mode: view ?? Read.opens(doc), keep: true });
      /* As today: a theme that breaks a rule opens on the checks. Outside Advanced the line in the panel says it. */
      if (s.adv && hardToRead(derive(doc)).length) s.advTab = "checks";
    }
    this.render();
  },
  keep() {
    const { s } = this, at = s.mine.findIndex((m) => m.id === s.id);
    s.id ??= ++this.ids;
    if (at >= 0) s.mine.splice(at, 1);
    /* What it started from goes with it, so Reset still works after it is opened again. */
    s.mine.unshift({ id: s.id, name: s.name, doc: clone(s.doc), typed: s.typed, base: s.base, baseDoc: clone(s.baseDoc ?? null), baseName: s.baseName ?? null, when: t("Changed now") });
    s.keep = false;
  },
  async makeLink() {
    const { s } = this;
    const hash = await BY.encodeState({ theme: themeFile(s.doc, s.name), mode: s.mode, density: Read.spacing(s.doc) });
    s.link = `https://studio.example/theme-studio/${hash}`;
    if (s.dlg === "use") this.render();
  },
  fileText(format, item = this.s) {
    const doc = item.doc, n = slug(item.name);
    if (format === "theme") return `${JSON.stringify(themeFile(doc, item.name), null, 2)}\n`;
    if (format === "css") return BY.renderTokensCss(BY.generateTokens(themeFile(doc, item.name)).set, `${n}.theme.json`);
    return `${BY.HEADS[HEAD_FILE[format]].replaceAll("themes/default.theme.json", `${n}.theme.json`).replaceAll('"default"', `"${n}"`)}\n`;
  },
  /* The CSS and theme files are the real ones; the mockup has only the first lines of the others and does not save them. */
  download(format, item) {
    const all = [...FORMATS, ...EXPERT_FORMATS], file = all.find(([id]) => id === format)[3](slug((item ?? this.s).name));
    if (format === "css" || format === "theme") {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([this.fileText(format, item)], { type: "text/plain" }));
      a.download = file; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      this.s.toast = { text: t("{name} downloaded", { name: file }) };
    } else this.s.toast = { text: `Mockup: ${file} is not made here` };
  },
  copy(text, done) {
    const ok = () => { this.s.toast = { text: done }; this.render(); }, no = () => { this.s.toast = { text: "Unable to copy. Select the text and press Ctrl+C." }; this.render(); };
    navigator.clipboard ? navigator.clipboard.writeText(text ?? "").then(ok, no) : no();
  },
  /* Mightyconsole, Settings › Appearance, with a theme a person added: a proposal, not built. */
  mightyconsole() {
    const { s } = this, d = derive(s.doc), long = s.long;
    const nav = [["window-console", "Docker"], ["cube", "Kubernetes"], ["stream", "NATS"], ["database", "Databases"], ["history", "Temporal"]];
    const card = (i, l, c, end) => `<div class="card set">${ic(i, "lg mut")}<div class="col"><span>${l}</span>${c ? `<span class="cap mut">${c}</span>` : ""}</div><div class="end" style="width:300px;gap:8px">${end}</div></div>`;
    const list = Object.keys(BY.PRESET_LABELS).map((id) => `<span>${id === "default" ? "Byterygon (default)" : BY.PRESET_LABELS[id]}</span>`).join("");
    const none = s.mc === "none", failed = s.mc === "failed", now = none || failed ? "Byterygon (default)" : s.name;
    return `<div class="smp" data-t="${d.id}" data-theme="${s.mode}" data-density="${d.seeds.density}" style="width:100%;height:100%">
      <div class="side" style="width:208px"><div class="brand"><i class="logo"></i><span class="strong">Mightyconsole</span></div>${nav.map(([i, l]) => `<div class="nav">${ic(i, "lg")}<span>${l}</span></div>`).join("")}<div class="nav on" style="margin-top:auto">${ic("settings", "lg")}<span>Settings</span></div></div>
      <div class="main"><div class="strip"><span class="on"><span>Settings</span>${ic("dismiss")}</span><span>Databases</span></div>
        <div class="page" style="flex-direction:row;gap:28px;padding:20px 24px"><div class="col" style="width:170px;flex:none;gap:2px">${["Appearance", "Live views", "Profiles", "Network", "This browser"].map((l, i) => `<div class="nav ${i ? "" : "on"}" style="background:none">${l}</div>`).join("")}</div>
          <div class="col grow" style="gap:16px;max-width:1000px"><span class="sub1">Settings › Appearance</span><span class="prop" style="align-self:start">Mockup note: a proposal. Mightyconsole has only the 8 built-in themes today.</span>
            <div class="grp" style="position:relative">${card("star", "Theme", "", `<span class="inp focus"><i class="dot" style="background:var(--by-color-accent-bg)"></i><span class="ell grow" title="${esc(now)}">${esc(now)}</span>${ic(failed ? "chevron-down" : "chevron-up")}</span>`)}
              ${failed ? `<div class="alert bad">${ic("error-circle-f", "c-bad")}<div class="grow"><b class="strong">Unable to add old-intranet.css.</b> This is not a theme file. In Theme Studio, choose Use this theme…, then In Mightyconsole.</div><span class="btn sec sm">Choose another file</span></div>` : ""}
              ${failed ? "" : `<div class="pop menu" style="position:absolute;right:16px;top:50px;width:300px;z-index:2"><span class="cap mut" style="height:24px">My themes</span>${none ? '<span class="mut">No themes added</span>' : `<span style="background:var(--by-color-interactive-selected)">${ic("checkmark")}<span class="ell" title="${esc(s.name)}">${esc(s.name)}</span></span>`}<span class="lnk" style="text-decoration:none">${ic("add")}Add theme…</span><hr><span class="cap mut" style="height:24px">Built in</span>${list}</div>`}
              ${card("window", "Colour scheme", "", `<span class="tg"><span>System</span><span class="${s.mode === "light" ? "on" : ""}">Light</span><span class="${s.mode === "dark" ? "on" : ""}">Dark</span></span>`)}${card("list", "Density", "Compact fits more rows", `<span class="tg"><span class="on">Comfortable</span><span>Compact</span></span>`)}${card("text-t", "Editor font size", "", `<span class="inp">13</span>`)}${card("globe", "Language", "Kept on the account, for every browser", `<span class="inp"><span class="grow">English</span>${ic("chevron-down")}</span>`)}</div></div></div></div></div>`;
  },
});
</script>
