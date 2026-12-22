<script>
"use strict";
/* The frames: a starting state each. All stay live, so any frame can be played with. */
const GREEN = (doc) => Edit.size(Edit.corners(Edit.main(doc, GREEN_HEX), 10), 15);
const step = (what, doc) => ({ what, doc, typed: null });
const greenPast = [step("Main colour", BASES.default), step("Corners", Edit.main(BASES.default, GREEN_HEX)), step("Text size", Edit.corners(Edit.main(BASES.default, GREEN_HEX), 10))];
const changed = { name: "Shop green", past: greenPast, typed: GREEN_HEX };
const FAINT = (doc) => { const next = clone(doc); next.overrides["color.fg.muted"] = { light: "{color.neutral.8}" }; next.overrides["color.fg.link"] = { light: "{color.brand.7}" }; next.overrides["color.status.warning.fg"] = { light: "{color.orange.8}" }; return next; };
const MINE = [
  { name: "Shop green", base: "default", when: "Changed 5 min ago", doc: GREEN(BASES.default) },
  { name: "Night shift", base: "midnight", when: "Changed yesterday", doc: Edit.corners(Edit.main(BASES.midnight, "#0e7c86"), 2) },
  { name: "Finance", base: "paper", when: "Changed 3 weeks ago", doc: Edit.main(BASES.paper, "#7a3e9d") },
];
const LONG_NAME = "warehouse-and-logistics-operations-theme-for-the-european-region-large-screens-02";
const MINE_LONG = [{ ...MINE[0], name: LONG_NAME }, { ...MINE[1], name: "Chủ đề ca đêm của bộ phận vận hành kho và giao nhận khu vực miền Trung" }, MINE[2]];
const HUGE = (doc) => { const next = GREEN(doc); for (const r of ["brand", "neutral", "red", "green", "blue", "violet", "teal", "pink", "orange", "amber"]) for (let i = 1; i <= 12; i += 1) next.overrides[`color.${r}-dark.a${i}`] = `oklch(${(0.3 + i * 0.037).toFixed(4)} ${(0.01 + (r.length * i) / 1000).toFixed(4)} ${((r.charCodeAt(0) * i * 7.3) % 360).toFixed(1)} / ${(0.05 + i * 0.071).toFixed(3)})`; return next; };

const SECTIONS = [
  { id: "start", title: "1. The start: choose a look", lead: "Pattern: a page of cards (guidelines §3, fewer than about 12 things that are each different). Every look is the table sample drawn by the real theme, in the light or dark it opens in. The first visit starts here; a later visit reopens the last theme.", frames: [
    ["start", "First visit", "Empty", "No themes of one's own yet: only the built-in looks.", { state: { screen: "start" } }],
    ["start-mine", "With my themes", "Typical", "Themes a person made come first. The ⋯ menu holds Duplicate, Download and Delete, and Delete has Undo.", { state: { screen: "start", mine: MINE } }],
    ["start-long", "Long names", "Long names", "Names cut with an ellipsis, the full name in the tooltip.", { state: { screen: "start", mine: MINE_LONG } }],
    ["start-nostorage", "The browser cannot keep themes", "Failing", "A private window, or storage turned off. The page still works and says what to do.", { state: { screen: "start", storage: false } }],
    ["open", "Open a theme file or link", "Typical", "One place for today's Import: a file, a share link or pasted text. The format is detected.", { state: { screen: "start", dlg: "open", openFile: "shop-green.theme.json", openFileText: JSON.stringify(themeFile(GREEN(BASES.default), "Shop green"), null, 2) } }],
    ["open-failed", "Text that cannot be read", "Failing", "The error stays at the field with what to do.", { state: { screen: "start", dlg: "open", openText: "#by=1&theme=lVPLjtsw", openError: "Unable to read a theme from this text. Check that the whole link or file was copied." } }],
  ] },
  { id: "basic", title: "2. The basic panel", lead: "Seven controls in everyday words beside the preview. Changes show at once. An arrow beside a changed value puts that one back.", frames: [
    ["edit", "Just started", "Typical", "A copy of Byterygon, nothing changed yet. Undo, Redo and Reset are off until there is something to undo.", {}],
    ["changed", "Green, rounder, larger text", "Typical", "Three changes. Undo steps back one at a time.", { edit: GREEN, state: changed }],
    ["colour", "More colours", "Typical", "36 ready colours, a field for any colour, and the colour code. The code entered, #22c55e, stays on buttons with dark text. Outlines take a darker shade of it.", { edit: (d) => pickMain(d, "#22c55e"), state: { name: "Shop green", typed: "#22c55e", pop: "colour", past: [step("Main colour", BASES.default)] } }],
    ["colour-dark", "A dark colour, kept", "Typical", "#1e3a8a is readable, so it is used exactly as entered.", { edit: (d) => pickMain(d, "#1e3a8a"), state: { name: "Navy", typed: "#1e3a8a", pop: "colour", past: [step("Main colour", BASES.default)] } }],
    ["colour-yellow", "A light yellow, kept on buttons", "Typical", "#ffeb3b stays on buttons. The parts that are hard to see with it get a darker shade: a button while pressed, and the outlines of selected fields, items and cells in light. Decided by Uy Son.", { edit: (d) => pickMain(d, "#ffeb3b"), state: { name: "Sunny", typed: "#ffeb3b", pop: "colour", past: [step("Main colour", BASES.default)] } }],
    ["colour-moved", "A colour that cannot stay", "Failing", "On #808080 neither white nor dark text is readable in every state, so the closest readable colour is shown, and Use exactly is offered.", { edit: (d) => pickMain(d, "#808080"), state: { name: "Plain grey", typed: "#808080", pop: "colour", past: [step("Main colour", BASES.default)] } }],
    ["colour-wrong", "A code that is not a colour", "Failing", "What was typed stays in the field until it is corrected. The theme does not change.", { edit: GREEN, state: { ...changed, hexBad: "#12zz99" } }],
    ["reset", "After Reset", "Typical", "Reset goes back to the look the theme came from, here Midnight, and can be undone.", { base: "midnight", state: { name: "Night shift", past: [step("Reset", Edit.main(BASES.midnight, "#0e7c86"))], toast: { text: "Reset to Midnight", undo: true } } }],
    ["long", "Long names", "Long names", "An 80-character theme name, and the sample screen with 80-character names.", { edit: GREEN, state: { ...changed, name: LONG_NAME, long: true, sample: "detail" } }],
    ["edit-nostorage", "The browser cannot keep themes", "Failing", "The banner carries the way out.", { edit: GREEN, state: { ...changed, storage: false } }],
  ] },
  { id: "preview", title: "3. The preview: whole sample screens", lead: "Eight screens, one per kind of content in guidelines §3, and the component list last. One screen is shown at real size; two side by side are scaled to fit, and the scale is written above them.", frames: [
    ["p-table", "Table with sidebar and tabs", "Typical", "Table §4.3.", { edit: GREEN, state: { ...changed, sample: "table" } }],
    ["p-detail", "Detail page with status and chart", "Typical", "Detail page §4.4 with summary cards §4.11.", { edit: GREEN, state: { ...changed, sample: "detail" } }],
    ["p-sql", "SQL editor with its result", "Typical", "Editor with result §4.6.", { edit: GREEN, state: { ...changed, sample: "sql" } }],
    ["p-logs", "Logs and a terminal", "Typical", "Log §4.5.", { base: "terminal", state: { sample: "logs", name: "Terminal copy" } }],
    ["p-settings", "Settings page", "Typical", "Settings page §4.1.", { edit: GREEN, state: { ...changed, sample: "settings" } }],
    ["p-form", "Form sheet", "Typical", "Form sheet §4.2, with a field error.", { edit: GREEN, state: { ...changed, sample: "form" } }],
    ["p-delete", "Delete dialog over a page", "Typical", "Dialog §4.8.", { edit: GREEN, state: { ...changed, sample: "delete" } }],
    ["p-states", "Empty and failed", "Empty", "States §4.10, both in one screen.", { edit: GREEN, state: { ...changed, sample: "states" } }],
    ["p-components", "All components", "Typical", "The list of parts, last.", { edit: GREEN, state: { ...changed, sample: "components" } }],
    ["both", "Light and dark", "Typical", "The same screen twice. Every theme has both.", { edit: GREEN, state: { ...changed, cmp: "schemes" } }],
    ["before", "Before and after", "Typical", "The look it started from, and the theme now.", { edit: GREEN, state: { ...changed, cmp: "changes", sample: "detail" } }],
    ["p-long", "A sample with long names", "Long names", "Every sample has its long version. The build decides whether a person can switch it on.", { edit: GREEN, state: { ...changed, sample: "sql", long: true } }],
  ] },
  { id: "rules", title: "4. The design rules", lead: "Asked for by Uy Son. A rule is advice: a grey round mark or an info icon, one or a few short sentences, and the section of the guidelines it comes from. It never blocks a download. Only what the engine measures is a warning, at the foot of the panel. Show rules stays on from one sample screen to the next. A mark opens under the pointer, on focus or on a press. Escape, Enter or a second press closes it.", frames: [
    ["rule-hint", "Beside a control", "Typical", "The main colour has its rule in the panel, as it matters most. Background tone and Spacing have theirs behind the info icon. Corners, Text size, Font and Opens in have none, because no guideline helps to choose them.", { edit: GREEN, state: { ...changed, pop: "hint-dense" } }],
    ["colour-red", "A main colour close to the red of Delete", "Typical", "Grey advice in place of the line at Main colour. It blocks nothing. Decided by Uy Son. The guidelines have no sentence for it yet.", { edit: (d) => pickMain(d, QUICK[4]), state: { name: "Shop red", typed: QUICK[4], sample: "components", past: [step("Main colour", BASES.default)] } }],
    ["rules-table", "Show rules: table", "Typical", "Table §4.3. The open rule outlines every place it applies to.", { edit: GREEN, state: { ...changed, rules: true, mark: "status-colour" } }],
    ["rules-detail", "Show rules: detail page", "Typical", "Detail page §4.4.", { edit: GREEN, state: { ...changed, rules: true, sample: "detail", mark: "danger-in-menu" } }],
    ["rules-sql", "Show rules: SQL editor", "Typical", "Editor with result §4.6.", { edit: GREEN, state: { ...changed, rules: true, sample: "sql", mark: "run-main" } }],
    ["rules-logs", "Show rules: logs and terminal", "Typical", "Log §4.5.", { base: "terminal", state: { sample: "logs", name: "Terminal copy", rules: true, mark: "newest-first" } }],
    ["rules-settings", "Show rules: settings", "Typical", "Settings page §4.1 and the words of §5.", { edit: GREEN, state: { ...changed, rules: true, sample: "settings", mark: "one-line" } }],
    ["rules-form", "Show rules: form", "Typical", "Form sheet §4.2.", { edit: GREEN, state: { ...changed, rules: true, sample: "form", mark: "error-at-field" } }],
    ["rules-delete", "Show rules: delete dialog", "Typical", "Dialog §4.8.", { edit: GREEN, state: { ...changed, rules: true, sample: "delete", mark: "red-danger" } }],
    ["rules-states", "Show rules: empty and failed", "Empty", "States §4.10.", { edit: GREEN, state: { ...changed, rules: true, sample: "states", mark: "next-step" } }],
    ["rules-components", "Show rules: all components", "Typical", "The component table §4.12. The marks move with the page and keep their numbers.", { edit: GREEN, state: { ...changed, rules: true, sample: "components", mark: "switch-box" } }],
    ["rules-both", "Show rules with light and dark", "Typical", "Marks on both screens, a little smaller, with a line to their place when they stand apart. The keyboard stops once per rule, on the first screen.", { edit: GREEN, state: { ...changed, rules: true, cmp: "schemes", mark: "one-main" } }],
    ["rules-before", "Show rules with before and after", "Typical", "The same rules hold for both: a theme changes the look, not the layout.", { edit: GREEN, state: { ...changed, rules: true, cmp: "changes", sample: "settings", mark: "one-line" } }],
    ["rules-long", "Show rules with long names and large text", "Long names", "18 px text and 80-character names. A mark moves to a free place beside what it explains.", { edit: (d) => Edit.size(GREEN(d), 18), state: { ...changed, rules: true, long: true, mark: "name-opens" } }],
    ["rules-warning", "A rule and a warning together", "Failing", "The warning is measured, red and at the foot of the panel. The rule is advice, grey and on the screen.", { edit: (d) => Edit.main(d, "#facc15", true), state: { name: "Taxi", typed: "#facc15", rules: true, mark: "one-main", past: [step("Main colour", BASES.default)] } }],
    ["rules-vi", "Show rules in Vietnamese", "Typical", "The rule texts are drawn in both languages. Of the samples only the table is in Vietnamese; the others stay in English.", { edit: GREEN, state: { name: "Xanh cửa hàng", lang: "vi", rules: true, mark: "numbers-right", past: greenPast } }],
    ["hint-vi", "Beside a control, in Vietnamese", "Typical", "", { edit: GREEN, state: { name: "Xanh cửa hàng", lang: "vi", pop: "hint-background", past: greenPast } }],
    ["adv-rules", "In Advanced", "Typical", "The same texts beside the colours and sizes that have a rule. The four status colours share one. Tokens and Checks have none, so advice and measurements never mix.", { edit: GREEN, state: { ...changed, adv: true, open: "red", rules: true, pop: "hint-status-colour" } }],
  ] },
  { id: "check", title: "5. One readable check", lead: "Always at the foot of the panel. It passes, or it says which parts are hard to read and when, with the fix beside it. The numbers and rules stay in Advanced › Checks. The passing state is in every frame of section 2.", frames: [
    ["check-fail", "Hard to read", "Failing", "An opened theme file that uses #facc15 for every part: the text on a button does not read while the button is pressed, and three outlines are too faint in light. A colour picked in the Studio gets here only with Use exactly.", { edit: (d) => Edit.main(d, "#facc15", true), state: { name: "Taxi", typed: "#facc15", past: [step("Main colour", BASES.default)] } }],
    ["checks", "What is hard to read", "Failing", "Each place, now and after the fix. Nothing changes before Make readable.", { edit: (d) => Edit.main(d, "#facc15", true), state: { name: "Taxi", typed: "#facc15", dlg: "checks", past: [step("Main colour", BASES.default)] } }],
    ["checks-texts", "Three texts", "Failing", "An opened theme whose secondary text, links and warning labels are too faint.", { edit: FAINT, state: { name: "From the old intranet", baseName: "From the old intranet", dlg: "checks" } }],
  ] },
  { id: "advanced", title: "6. Advanced", lead: "One switch in the header. The panel then has four tabs with everything the Studio has today, in the engine's own words. The preview gains Swatches. The table under the frames says where each thing of today went.", frames: [
    ["adv-colours", "Colours", "Typical", "Every colour, with exact hue, chroma and tint.", { edit: GREEN, state: { ...changed, adv: true } }],
    ["adv-sizes", "Sizes and fonts", "Typical", "The full ranges, font lists, defaults and the contrast level.", { edit: GREEN, state: { ...changed, adv: true, advTab: "sizes" } }],
    ["adv-tokens", "Tokens", "Typical", "The same list, search and filters as today.", { edit: GREEN, state: { ...changed, adv: true, advTab: "tokens", group: "color.fg" } }],
    ["adv-none", "No token found", "Empty", "The filters stay, with a way back.", { state: { adv: true, advTab: "tokens", query: "sidebar glow" } }],
    ["adv-token", "One token", "Typical", "Values per mode, the alias chain, the value in the file, the contrast pairs.", { edit: FAINT, state: { name: "From the old intranet", baseName: "From the old intranet", adv: true, advTab: "tokens", token: "color.fg.muted" } }],
    ["adv-checks", "Checks", "Failing", "Today's Contrast and Problems tabs in one place.", { edit: FAINT, state: { name: "From the old intranet", baseName: "From the old intranet", adv: true, advTab: "checks" } }],
    ["adv-long", "Long names in Advanced", "Long names", "An 80-character theme name, a long starting name, a long list of fonts and a long path. Text is cut with the whole of it in the tooltip, or wraps.", { edit: HUGE, state: { ...changed, name: LONG_NAME, baseName: LONG_NAME, long: true, adv: true, advTab: "tokens", token: "color.border.control-bottom-subtle" } }],
    ["adv-refused", "A value that cannot be read", "Failing", "The text stays in its field with the reason. The theme does not change.", { edit: FAINT, state: { name: "From the old intranet", baseName: "From the old intranet", adv: true, advTab: "tokens", token: "color.fg.muted", bad: { k: "ov-light", text: '{"a":', why: "Should be complete JSON, or an alias such as {color.brand.9}" } } }],
    ["adv-swatches", "Swatches", "Typical", "Today's Swatches tab, as a view of the preview.", { edit: GREEN, state: { ...changed, adv: true, sample: "swatches" } }],
  ] },
  { id: "use", title: "7. Keep it, take it away", lead: "A theme is kept in the browser by itself. Use this theme… asks where: in an app a person builds, in Mightyconsole, or for someone else.", frames: [
    ["use-app", "In an app", "Typical", "For people building with Byterygon UI. Files are named after the theme.", { edit: GREEN, state: { ...changed, dlg: "use" } }],
    ["use-app-adv", "In an app, with Advanced on", "Typical", "All nine formats, the contents and the command.", { edit: GREEN, state: { ...changed, adv: true, dlg: "use" } }],
    ["use-mc", "In Mightyconsole (proposal, does not exist today)", "Typical", "For people using Mightyconsole. Mightyconsole offers only the eight built-in themes today; loading a person's theme needs its own decision and task.", { edit: GREEN, state: { ...changed, dlg: "use", use: "mc" } }],
    ["mc-settings", "Mightyconsole, Settings › Appearance (proposal, does not exist today)", "Typical", "Where the step would belong: the Theme list gains My themes and Add theme….", { edit: GREEN, state: { ...changed, screen: "mc" } }],
    ["mc-none", "Mightyconsole, no theme added yet (proposal)", "Empty", "The list still offers Add theme….", { state: { screen: "mc", mc: "none" } }],
    ["mc-failed", "Mightyconsole, a file that is not a theme (proposal)", "Failing", "Nothing changes, and the message says where the right file comes from.", { edit: null, state: { screen: "mc", mc: "failed" } }],
    ["share", "Share a link", "Typical", "The link holds the theme.", { edit: GREEN, state: { ...changed, dlg: "use", use: "share" } }],
    ["share-long", "A long link and a long name", "Long names", "A theme with many exact values. The banner offers the file.", { edit: HUGE, state: { ...changed, name: LONG_NAME, dlg: "use", use: "share" } }],
    ["use-blocked", "Hard to read, so not yet", "Failing", "As today, a theme that fails the check is not given out. The fix is in the same place.", { edit: (d) => Edit.main(d, "#facc15", true), state: { name: "Taxi", typed: "#facc15", dlg: "use" } }],
  ] },
  { id: "vi", title: "8. In Vietnamese (illustration)", lead: "Two frames here and two in section 4, to judge the look and the length of the words. Dialogs, Advanced and every sample but the table stay in English here. Whether the Studio has both languages is an open point.", frames: [
    ["start-vi", "Start", "Typical", "", { state: { screen: "start", lang: "vi" } }],
    ["edit-vi", "Basic panel", "Typical", "", { edit: (d) => Edit.tone(GREEN(d), "warm", BASES.default), base: "paper", state: { name: "Xanh cửa hàng", lang: "vi", past: [step("Main colour", BASES.paper)] } }],
  ] },
];

const q = new URLSearchParams(location.search);
const system = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
const view = { theme: ["light", "dark"].includes(q.get("theme")) ? q.get("theme") : system, density: q.get("density") === "compact" ? "compact" : "comfortable", size: q.get("size") === "1920" ? 1920 : 1280 };
document.documentElement.dataset.theme = view.theme;
const FRAMES = new Map(SECTIONS.flatMap((x) => x.frames).map((f) => [f[0], f]));
/** A dark frame shows the dark Studio with the theme's dark side; a theme that opens dark keeps that. */
function mount(el, id, w, h) {
  const init = clone({ ...FRAMES.get(id)[4], edit: null });
  init.edit = FRAMES.get(id)[4].edit;
  const opensDark = Read.opens(BASES[init.base ?? "default"]) === "dark";
  init.state = { ...init.state, chrome: view.theme, density: view.density, mode: view.theme === "dark" || opensDark ? "dark" : "light" };
  if (init.state.baseName) init.state.baseDoc = id === "adv-long" ? clone(BASES.default) : FAINT(BASES.default);
  init.w = w; init.h = h;
  const studio = new Studio(el, init);
  if (init.state.dlg === "use") studio.makeLink();
  return studio;
}

const solo = q.get("solo");
if (solo && FRAMES.has(solo)) {
  document.body.classList.add("solo");
  document.title = `${FRAMES.get(solo)[1]} · Theme Studio mockup`;
  const el = document.createElement("div");
  el.className = "fr";
  document.body.append(el);
  const studio = mount(el, solo, innerWidth, innerHeight);
  /* A frame that starts with a dialog or a popup open starts with the keyboard in it. */
  if (studio.s.dlg || studio.s.pop) { studio.was = {}; studio.trigger = { use: "usebtn", open: "openfile", checks: "showchecks" }[studio.s.dlg] ?? "more"; studio.focusLayer(true); }
  addEventListener("resize", () => { studio.w = innerWidth; studio.h = innerHeight; studio.render(); });
} else {
  const parts = document.getElementById("parts"), toc = document.getElementById("toc");
  toc.innerHTML = [...SECTIONS.map((x) => [x.id, x.title]), ["map", "Where today's features went"], ["patterns", "Patterns"], ["decisions", "Decisions and open points"]].map(([id, l]) => `<a href="#${id}">${l}</a>`).join("");
  const link = (id) => `?solo=${id}&theme=${view.theme}&density=${view.density}`;
  parts.innerHTML = SECTIONS.map((x) => `<section class="part" id="${x.id}"><div class="part-head"><h2 class="s">${x.title}</h2><p class="lead">${x.lead}</p></div>
    ${x.frames.map(([id, title, stress, note]) => `<figure class="screen" id="f-${id}"><div class="screen-head"><h3 class="s">${title}</h3><span class="stress">${stress}</span><a href="${link(id)}" data-link="${id}"><code>?solo=${id}</code></a></div>${note ? `<p class="lead">${note}</p>` : ""}<div class="holder" data-frame="${id}"></div></figure>`).join("")}</section>`).join("");
  document.getElementById("map-slot").append(document.getElementById("map"));
  const live = new Map();
  const size = () => {
    const w = view.size, h = w === 1920 ? 1080 : 720;
    for (const n of document.querySelectorAll(".holder")) {
      const k = Math.min(1, n.clientWidth / w);
      n.style.height = `${h * k + 2}px`;
      n.style.maxWidth = `${w + 2}px`;
      const fr = n.firstElementChild;
      if (fr) fr.style.cssText = `width:${w}px;height:${h}px;transform:scale(${k})`;
    }
  };
  const draw = (n) => {
    const fr = document.createElement("div");
    fr.className = "fr";
    n.replaceChildren(fr);
    size();
    live.set(n, mount(fr, n.dataset.frame, view.size, view.size === 1920 ? 1080 : 720));
  };
  /* Frames far from the screen are not drawn, so the sheet stays quick. */
  const seen = new IntersectionObserver((list) => { for (const e of list) if (e.isIntersecting && !live.has(e.target)) draw(e.target); }, { rootMargin: "400px" });
  document.querySelectorAll(".holder").forEach((n) => seen.observe(n));
  size();
  addEventListener("resize", size);
  const press = () => { for (const g of document.querySelectorAll("[data-ctl]")) for (const b of g.children) b.setAttribute("aria-pressed", String(view[g.dataset.ctl]) === b.dataset.v); };
  document.querySelector(".controls").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (!b) return;
    const key = b.parentElement.dataset.ctl;
    view[key] = key === "size" ? Number(b.dataset.v) : b.dataset.v;
    document.documentElement.dataset.theme = view.theme;
    for (const a of document.querySelectorAll("[data-link]")) a.href = link(a.dataset.link);
    press();
    const drawn = [...live.keys()];
    live.clear();
    for (const n of drawn) { n.replaceChildren(); seen.unobserve(n); seen.observe(n); }
    size();
  });
  press();
}
</script>
