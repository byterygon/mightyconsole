<script>
"use strict";
/* Advanced: everything the Studio of today has, in its new place. Here the engine's words are right. */
const RAMPS = { brand: "Brand", neutral: "Neutral", red: "Red (danger)", amber: "Amber (warning)", green: "Green (success)", blue: "Blue (info)", violet: "Violet", orange: "Orange", teal: "Teal", pink: "Pink" };
/* The rule of a colour, as in the basic panel. The other colours have none of their own. */
const ADVICE = { brand: ["main-colour", "For the main button, the selected item, links and focus"], neutral: ["background", "For backgrounds, lines and text"], ...Object.fromEntries(["red", "amber", "green", "blue"].map((r) => [r, ["status-colour", "Only for a status with this meaning"]])) };
const cssVarOf = (path) => `var(--by-${path.replace(/\./g, "-")})`;
Object.assign(Studio.prototype, {
  advanced() {
    const { s } = this, d = derive(s.doc), fails = d.contrast.filter((m) => !m.pass).length;
    const tabs = [["colours", "Colours"], ["sizes", "Sizes and fonts"], ["tokens", "Tokens"], ["checks", "Checks"]];
    return `<div class="tabs" role="tablist" aria-label="Advanced" style="padding:0 8px">${tabs.map(([id, l]) => `<button class="tab" role="tab" data-a="advtab" data-v="${id}" data-k="at-${id}" aria-selected="${s.advTab === id}">${l}${id === "checks" && fails ? `<span class="bdg bad">${fails}</span>` : ""}</button>`).join("")}</div>
      <div class="scroll" data-scroll="panel">${{ colours: () => this.advColours(d), sizes: () => this.advSizes(d), tokens: () => (s.token ? this.advToken(d) : this.advTokens(d)), checks: () => this.advChecks(d) }[s.advTab]()}</div>`;
  },
  /* A value that cannot be read stays in its field, with the reason, until it is corrected. */
  badText(k) { return this.s.bad?.k === k ? esc(this.s.bad.text) : ""; },
  badNote(k) { return this.s.bad?.k === k ? `<span class="cap err" role="alert">${ic("error-circle-f")}${esc(this.s.bad.why)}</span>` : ""; },
  from() {
    const { s } = this;
    return `<div class="from"><i class="dot" style="background:${Read.main(this.base)}"></i><div class="col grow"><span class="cap mut">Started from</span><span class="strong ell">${esc(this.baseName())}</span></div><button class="btn sec sm" data-a="reset" data-k="reset" ${same(s.doc, this.base) ? "disabled" : ""}>Reset</button></div>`;
  },
  advColours(d) {
    const { s } = this, open = s.open ?? "brand";
    const num = (ramp, key, label, value, step, max) => `<label class="fld cap">${label}<input class="inp sm mono" type="number" min="0" max="${max}" step="${step}" value="${value}" data-c="seed" data-ramp="${ramp}" data-key="${key}" data-k="${ramp}-${key}"></label>`;
    return `${this.from()}<div class="col" style="gap:2px">${Object.entries(RAMPS).filter(([r]) => d.seeds.colors[r]).map(([r, l]) => {
      const v = d.seeds.colors[r], hue = v.hue ?? d.seeds.colors.brand.hue, edited = !same(s.doc.seeds?.colors?.[r], this.base.seeds?.colors?.[r]), warn = d.diagnostics.find((x) => x.rule === "gamut" && x.token?.includes(`.${r}`));
      return `<div class="col"><button class="rowb" data-a="ramp" data-v="${r}" data-k="ramp-${r}" aria-expanded="${open === r}">${ic(open === r ? "chevron-down" : "chevron-right")}<i class="dot" style="background:${tokenHex(d, `color.${r}.9`)}"></i><span class="grow">${l}</span>${edited ? '<span class="bdg acc">edited</span>' : ""}<span class="mono cap mut">${tokenHex(d, `color.${r}.9`)}</span></button>
        ${open === r ? `<div class="col" style="gap:8px;padding:4px 4px 12px 26px">${ADVICE[r] ? `<span class="row cap mut" style="gap:2px">${r === "brand" && nearRed(s.doc) ? t(RED_ADVICE) : ADVICE[r][1]}${this.hint(ADVICE[r][0], l)}</span>` : ""}<div class="exact" ${r === "neutral" ? "" : 'style="grid-template-columns:1fr 1fr"'}>${num(r, "hue", "Hue", Math.round(hue * 10) / 10, 1, 360)}${num(r, "chroma", "Chroma", Number(v.chroma.toFixed(3)), 0.005, 0.4)}${r === "neutral" ? num(r, "tint", "Tint", Number((v.tint ?? v.chroma).toFixed(3)), 0.001, 0.1) : ""}</div><label class="fld cap">Paste a colour<input class="inp sm mono" data-c="paste" data-ramp="${r}" data-k="paste-${r}" value="${this.badText(`paste-${r}`)}" spellcheck="false"></label>${this.badNote(`paste-${r}`) || `<span class="cap mut">Accepts #rrggbb and oklch()</span>`}${warn ? `<span class="cap c-warn">${esc(warn.message)}</span>` : ""}<button class="btn sec sm" style="align-self:start" data-a="rampreset" data-v="${r}" ${edited ? "" : "disabled"}>Reset ${l}</button></div>` : ""}</div>`; }).join("")}</div>`;
  },
  advSizes(d) {
    const { s } = this, font = (path, label) => `<label class="fld">${label}<input class="inp mono cap" data-c="font" data-path="${path}" data-k="${path}" value="${esc((s.doc.overrides?.[path] ?? d.set.tokens.get(path).value ?? Object.values(d.set.tokens.get(path).values ?? {})[0] ?? []).toString().replace(/,/g, ", ").replace(/ +/g, " "))}"></label>`;
    const num = (key, label, value, min, max) => `<div class="ctlx inl"><label for="n-${key}">${label}</label><input class="inp" id="n-${key}" style="width:120px" type="number" min="${min}" max="${max}" value="${value}" data-c="exactnum" data-key="${key}" data-k="n-${key}"></div>`;
    return `${this.from()}${num("radius", "Radius in px", d.seeds.radius, 0, 32)}${num("fontSize", "Body font size in px", d.seeds.fontSize, 11, 18)}${font("font.sans", "Interface font")}${font("font.mono", "Code font")}<span class="cap mut">Families in order, separated by commas</span>
      <div class="ctlx"><span>Default colour scheme</span>${this.seg("opens", d.seeds.colorScheme, [["light", "Light"], ["dark", "Dark"]], { label: "Default colour scheme", full: true })}</div><div class="ctlx"><span class="row" style="gap:2px">Default density${this.hint("dense", "Default density")}</span>${this.seg("spacing", d.seeds.density, [["comfortable", "Comfortable"], ["compact", "Compact"]], { label: "Default density", full: true })}</div>
      <div class="ctlx"><span>Contrast level</span>${this.seg("level", d.seeds.contrast.level, [["AA", "AA (4.5:1, 3:1)"], ["AAA", "AAA (7:1, 4.5:1)"]], { label: "Contrast level", full: true })}</div>`;
  },
  advTokens(d) {
    const { s } = this, words = s.query.toLowerCase().split(/\s+/).filter(Boolean), groups = new Map();
    let count = 0;
    for (const k of d.set.tokens.values()) {
      if ((s.tier !== "all" && k.tier !== s.tier) || (s.edited && s.doc.overrides?.[k.path] === undefined)) continue;
      if (!words.every((w) => `${k.path} ${k.description}`.toLowerCase().includes(w))) continue;
      const g = k.path.slice(0, Math.max(0, k.path.lastIndexOf(".")));
      groups.set(g, [...(groups.get(g) ?? []), k]); count += 1;
    }
    const all = s.query || s.edited;
    const list = [...groups].map(([g, ks]) => { const on = all || s.group === g; return `<button data-a="group" data-v="${g}" data-k="g-${g}" aria-expanded="${!!on}">${ic(on ? "chevron-down" : "chevron-right")}<span class="mono ell">${g || "(root)"}</span><span class="cap mut">${ks.length}</span></button>${on ? ks.slice(0, 40).map((k) => `<button data-a="token" data-v="${k.path}" data-k="tk-${k.path}" style="padding-inline-start:30px">${k.type === "color" ? `<i class="dot" data-t="${d.id}" data-theme="${s.mode}" style="background:${cssVarOf(k.path)}"></i>` : ""}<span class="mono ell">${k.path.slice(g.length + 1) || k.path}</span>${s.doc.overrides?.[k.path] !== undefined ? '<span class="bdg acc sp">edited</span>' : ""}</button>`).join("") : ""}`; }).join("");
    return `<div class="inp">${ic("search")}<input data-c="query" data-k="query" placeholder="Search tokens" aria-label="Search tokens" value="${esc(s.query)}"></div>${this.seg("tier", s.tier, [["semantic", "Semantic"], ["component", "Component"], ["primitive", "Primitive"], ["all", "All"]], { label: "Tier", small: true, full: true })}
      <div class="row"><button class="sw" role="switch" data-a="edited" data-k="edited" aria-checked="${s.edited}" aria-label="Edited only"></button>Edited only<span class="cap mut sp">${count} tokens</span></div>
      ${count ? `<div class="tl">${list}</div>` : `<div class="col" style="align-items:center;gap:10px;padding:32px 0;text-align:center"><span class="strong" style="overflow-wrap:anywhere">No tokens match${s.query ? ` ${esc(s.query)}` : ""}</span><button class="btn sec sm" data-a="clearq">Clear filters</button></div>`}`;
  },
  advToken(d) {
    const { s } = this, k = d.set.tokens.get(s.token), own = s.doc.overrides?.[k.path];
    const modes = k.axis ? d.set.axes.find((a) => a.name === k.axis).modes : [null];
    const ctx = (m) => ({ theme: "light", density: "comfortable", ...(m ? { [k.axis]: m } : {}) });
    const pairs = d.contrast.filter((m) => m.fg === k.path || m.bg === k.path);
    return `<button class="btn sub sm" style="align-self:start;padding-inline:4px" data-a="token" data-v="">${ic("chevron-left")}Tokens</button>
      <div class="col" style="gap:6px"><span class="mono strong" style="overflow-wrap:anywhere">${k.path}</span><span class="row"><span class="bdg">${k.tier}</span><span class="bdg">${k.type}</span>${own !== undefined ? '<span class="bdg acc">edited</span>' : ""}</span><span class="cap mut">${esc(k.description)}</span><span class="mono cap mut" style="overflow-wrap:anywhere">--by-${k.path.replace(/\./g, "-")}</span></div>
      ${modes.map((m) => { const r = BY.resolve(d.set, k.path, ctx(m)), raw = own !== null && typeof own === "object" && !Array.isArray(own) ? own[m] : own; return `<div class="meas"><div class="row">${k.type === "color" ? `<i class="dot" style="background:${r.ok ? r.value.hex : "none"}"></i>` : ""}<span class="strong">${m ?? "Every mode"}</span><span class="mono cap mut sp">${r.ok ? esc(k.type === "color" ? r.value.hex : BY.cssValue(k.type, r.value)).slice(0, 40) : "Unable to resolve"}</span></div><span class="mono cap mut">${esc((r.chain ?? []).slice(1).join(" → ") || "literal")}</span><label class="fld cap">Value in the theme file<input class="inp sm mono" data-c="override" data-mode="${m ?? ""}" data-k="ov-${m}" value="${this.badText(`ov-${m}`) || esc(raw === undefined ? "" : typeof raw === "string" ? raw : JSON.stringify(raw))}" placeholder="${esc(r.chain?.[1] ? `{${r.chain[1]}}` : "")}" spellcheck="false"></label>${this.badNote(`ov-${m}`)}</div>`; }).join("")}
      <button class="btn sec sm" style="align-self:start" data-a="tokenreset" ${same(own, this.base.overrides?.[k.path]) ? "disabled" : ""}>Reset token</button>
      ${pairs.length ? `<span class="strong">Contrast pairs</span><div class="col">${pairs.slice(0, 12).map((m) => `<div class="row cap" style="height:26px"><span class="mono ell grow" title="${m.fg} on ${m.bg}">${m.fg === k.path ? `on ${m.bg}` : m.fg}</span><span class="mut">${m.mode.theme}</span><span class="num">${m.ratio.toFixed(2)}</span><span class="bdg ${m.pass ? "ok" : "bad"}">${m.pass ? "pass" : "fail"}</span></div>`).join("")}</div>` : ""}`;
  },
  advChecks(d) {
    const { s } = this, inMode = d.contrast.filter((m) => (m.mode.theme ?? "light") === s.checkMode), bad = inMode.filter((m) => !m.pass), groups = new Map();
    for (const m of s.passing ? inMode : bad) groups.set(m.fg, [...(groups.get(m.fg) ?? []), m]);
    const n = (mode) => d.contrast.filter((m) => !m.pass && (m.mode.theme ?? "light") === mode).length;
    const others = d.diagnostics.filter((x) => x.rule !== "contrast");
    return `<div class="row"><span class="grow">${d.contrast.length} pairs measured, WCAG 2.2 ${d.seeds.contrast.level}</span>${bad.length || n("light") || n("dark") ? `<button class="btn sec sm" data-a="readable">Fix all</button>` : ""}</div>
      ${this.seg("checkmode", s.checkMode, ["light", "dark"].map((m) => [m, `${m === "light" ? "Light" : "Dark"}, ${n(m)} fail`]), { label: "Colour scheme", small: true, full: true })}<div class="row"><button class="sw" role="switch" data-a="passing" data-k="passing" aria-checked="${s.passing}" aria-label="Show passing pairs"></button>Show passing pairs</div>
      ${groups.size ? [...groups].slice(0, 14).map(([fg, ms]) => { const w = [...ms].sort((a, b) => a.ratio / a.required - b.ratio / b.required)[0]; return `<div class="meas"><div class="row"><span data-t="${d.id}" data-theme="${s.checkMode}" class="cap" style="padding:2px 8px;border-radius:4px;color:${cssVarOf(w.fg)};background:${cssVarOf(w.bg)};border:1px solid var(--by-color-border-default)">Aa</span><button class="lnk mono cap ell" data-a="token" data-v="${fg}">${fg}</button><span class="bdg ${w.pass ? "ok" : "bad"} sp">${w.ratio.toFixed(2)} of ${w.required}</span></div><span class="cap mut">Worst on ${w.bg}, ${ms.length} ${ms.length === 1 ? "pair" : "pairs"}, APCA Lc ${Math.abs(w.apca).toFixed(1)}</span>${w.fix ? `<span class="cap">${esc(w.fix.summary)}</span><div class="row"><button class="btn sec sm" data-a="fix1" data-v="${fg}">Apply fix</button></div>${(w.fix.alternatives ?? []).map((a, i) => `<div class="row"><span class="cap mut grow">Or: ${esc(a.summary)}</span><button class="btn sub sm" data-a="fixalt" data-v="${fg}|${i}">Apply</button></div>`).join("")}` : ""}</div>`; }).join("") : `<div class="row mut">${ic("checkmark-circle-f", "c-ok")}No pair fails in ${s.checkMode}</div>`}
      <span class="strong">Other rules</span>${others.length ? others.map((x) => `<div class="meas"><span class="row"><span class="bdg ${x.severity === "error" ? "bad" : "warn"}">${x.rule}</span><span class="mono cap ell">${x.token ?? ""}</span></span><span class="cap">${esc(x.message)}</span>${x.fix ? `<span class="cap mut">Fix: ${esc(x.fix.summary)}</span>` : ""}</div>`).join("") : `<span class="mut">Every token resolves</span>`}`;
  },
  swatches() {
    const d = derive(this.s.doc), density = d.seeds.density;
    const roles = (mode) => { const by = new Map(); for (const k of d.set.tokens.values()) if (k.type === "color" && k.tier !== "primitive") { const g = k.path.slice(0, k.path.lastIndexOf(".")); by.set(g, [...(by.get(g) ?? []), k]); }
      return `<div class="grow card" data-t="${d.id}" data-theme="${mode}" data-density="${density}" style="background:var(--by-color-bg-canvas);color:var(--by-color-fg-default);padding:14px"><span class="strong">${mode === "light" ? "Light" : "Dark"}</span>${[...by].map(([g, ks]) => `<div style="margin-top:8px"><span class="mono cap mut">${g}</span><div class="row" style="flex-wrap:wrap;gap:4px 10px">${ks.map((k) => `<span class="row cap mono" style="gap:4px"><i class="dot" style="background:${cssVarOf(k.path)}"></i>${k.path.slice(g.length + 1)}</span>`).join("")}</div></div>`).join("")}</div>`; };
    return `<div class="col" style="gap:14px"><span class="sub2">Ramps</span><span class="mut">Steps 1 to 5 are backgrounds, 6 to 8 borders, 9 and 10 solids, 11 and 12 text</span><div class="col" style="gap:4px">${Object.keys(RAMPS).filter((r) => d.seeds.colors[r]).map((r) => ["light", "dark"].map((m) => { const g = m === "light" ? r : `${r}-dark`; return `<div class="ramp" data-t="${d.id}" data-theme="${m}" data-density="${density}"><span class="mono cap ell">${g}</span>${Array.from({ length: 12 }, (_, i) => `<i style="background:${cssVarOf(`color.${g}.${i + 1}`)};color:${cssVarOf(i >= 8 ? (i >= 10 ? `color.${g}.1` : `color.${g}.contrast`) : `color.${g}.12`)}">${i + 1}</i>`).join("")}</div>`; }).join("")).join("")}</div>
      <span class="sub2">Colour roles</span><div class="row" style="align-items:stretch;gap:12px">${roles("light")}${roles("dark")}</div></div>`;
  },
  advancedActions(v) {
    const { s } = this;
    const fixOf = (fg) => { const d = derive(s.doc), ms = d.contrast.filter((m) => m.fg === fg && !m.pass && (m.mode.theme ?? "light") === s.checkMode); return [d, ms.sort((a, b) => a.ratio / a.required - b.ratio / b.required)[0]?.fix]; };
    return {
      advtab: () => { s.advTab = v; s.token = null; s.bad = null; }, ramp: () => { s.open = s.open === v ? "" : v; },
      rampreset: () => { const next = clone(s.doc), own = this.base.seeds?.colors?.[v]; own ? (next.seeds.colors[v] = clone(own)) : delete next.seeds.colors[v]; this.commit(next, `Reset ${RAMPS[v]}`, null); },
      level: () => { const next = clone(s.doc); next.seeds.contrast = { level: v }; this.commit(next, "Contrast level"); },
      tier: () => { s.tier = v; }, edited: () => { s.edited = !s.edited; }, clearq: () => { s.query = ""; s.edited = false; }, group: () => { s.group = s.group === v ? null : v; },
      token: () => { s.token = v || null; s.bad = null; if (v) s.advTab = "tokens"; },
      tokenreset: () => { const next = clone(s.doc); setOverride(next, s.token, clone(this.base.overrides?.[s.token])); this.commit(next, "Reset token"); },
      checkmode: () => { s.checkMode = v; }, passing: () => { s.passing = !s.passing; },
      fix1: () => { const [d, fix] = fixOf(v); if (fix) this.commit(BY.applyFix(s.doc, fix, d.set), "Contrast fix"); },
      fixalt: () => { const [fg, i] = v.split("|"), [d, fix] = fixOf(fg); if (fix) this.commit(BY.applyFix(s.doc, fix.alternatives[i], d.set), "Contrast fix"); },
    };
  },
  advancedChange(el) {
    const { s } = this, { c, ramp, key, path, mode } = el.dataset, next = c === "seed" || c === "paste" ? (el.dataset.ramp === "brand" ? dropShades(s.doc) : clone(s.doc)) : clone(s.doc), refuse = (why) => { s.bad = { k: el.dataset.k, text: el.value, why }; return true; };
    s.bad = null;
    if (c === "seed" || c === "paste") {
      next.seeds.colors ??= {};
      if (c === "paste") { const p = BY.parseColor(el.value.trim()); if (!el.value.trim()) return true; if (!p) return refuse("Should be a colour such as #0e7490 or oklch(0.55 0.11 230)"); next.seeds.colors[ramp] = { ...next.seeds.colors[ramp], ...tidyColour(p.h, p.c) }; }
      else next.seeds.colors[ramp] = { ...derive(s.doc).seeds.colors[ramp], ...next.seeds.colors[ramp], [key]: Math.min(Number(el.max), Math.max(0, Number(el.value))) };
      if (ramp === "brand") delete next.seeds.colors.brand.solid;
      this.commit(followSeeds(next), RAMPS[ramp], ramp === "brand" ? null : s.typed);
    } else if (c === "exactnum") { if (key === "radius") this.commit(Edit.corners(s.doc, Math.min(32, Math.max(0, Number(el.value)))), "Radius"); else this.commit(Edit.size(s.doc, Math.min(18, Math.max(11, Number(el.value)))), "Font size"); }
    else if (c === "font") { const list = el.value.split(",").map((f) => f.trim().replace(/^["']|["']$/g, "")).filter(Boolean); setOverride(next, path, list.length ? list : undefined); this.commit(next, "Font"); }
    else if (c === "override") {
      const k = derive(s.doc).set.tokens.get(s.token), text = el.value.trim();
      let json;
      if (/^[[{]"?/.test(text) && !/^\{[a-z]/.test(text)) { try { json = JSON.parse(text); } catch { return refuse("Should be complete JSON, or an alias such as {color.brand.9}"); } }
      const value = text === "" ? undefined : /^-?\d+(\.\d+)?$/.test(text) && /number|fontWeight/.test(k.type) ? Number(text) : /^[[{]"?/.test(text) && !/^\{[a-z]/.test(text) ? json : text;
      if (!mode) setOverride(next, s.token, value);
      else { const own = next.overrides?.[s.token], per = own && typeof own === "object" && !Array.isArray(own) ? { ...own } : own === undefined ? {} : Object.fromEntries(derive(s.doc).set.axes.find((a) => a.name === k.axis).modes.map((m) => [m, own])); if (value === undefined) delete per[mode]; else per[mode] = value; setOverride(next, s.token, Object.keys(per).length ? per : undefined); }
      try { derive(next); } catch { return refuse("The engine cannot read this value"); }
      this.commit(next, s.token);
    } else return false;
    return true;
  },
});
</script>
