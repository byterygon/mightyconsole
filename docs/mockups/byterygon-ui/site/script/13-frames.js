<script>
"use strict";
/* The frames: a page and a starting state each. All stay live. */
const SHOP = (() => { const doc = Edit.size(Edit.corners(Edit.main(BASES.default, GREEN_HEX), 10), 15); return { key: "own", name: "Shop green", doc }; })();
const LONG_THEME = { ...SHOP, name: "warehouse-and-logistics-operations-theme-for-the-european-region-large-screens-02" };
const MINE_SHOP = { screen: "start", mine: [{ name: "Shop green", base: "default", when: "Changed 5 min ago", doc: SHOP.doc }] };
const SECTIONS = [
  { id: "home", title: "1. Home", lead: "What the site is and the way into its four parts. The pictures are drawn live in the chosen theme. The header stays on every page: parts, search, theme, light or dark. Empty and Failing cannot happen here: the page is a fixed text inside one file, with nothing to load and no list.", frames: [
    ["home", "Home", "Typical", "", { path: "/" }],
    ["home-vi", "Home in Vietnamese", "Typical", "An illustration, to judge the look. See open point 3.", { path: "/", lang: "vi" }],
    ["home-long", "Home with a long theme name", "Long names", "The one text on this page that a person writes: 80 characters in the header.", { path: "/", theme: LONG_THEME }],
  ] },
  { id: "components", title: "2. The component list", lead: "Pattern: cards grouped by need, in the order of the guidelines' component table (§4.12). All 86, each a picture made by the real component. The names come from the manifests, the line under each name from the guidelines. The group names are a proposal.", frames: [
    ["components", "All components", "Typical", "Search and the groups on the left filter the list.", { path: "/components" }],
    ["components-group", "One group", "Typical", "", { path: "/components", group: "Ask, tell, confirm" }],
    ["components-manifest", "The same list with the manifests' own text", "Typical", "For comparison: the first line of each manifest as it is today, written for coding agents. See open point 5.", { path: "/components", lines: "manifest" }],
    ["components-none", "Nothing found", "Empty", "State pattern §4.10: what was searched, and the way back.", { path: "/components", query: "kanban board" }],
  ] },
  { id: "component", title: "3. A component's page", lead: "Generated, the same for every component: a live example with its code, when to use it and what to use instead, variants, states, properties, keyboard, install, related components and blocks. Button is a simple one; Table and Dialog are complex ones. The mockup has the whole page for these and SqlEditor; the other 82 have a short one, to keep it small.", frames: [
    ["button", "Button", "Typical", "Two examples: In use, and Smallest. Both are the real component and answer to the pointer and the keyboard.", { path: "/components/button" }],
    ["button-when", "Button, when to use it", "Typical", "The rules come from the guidelines, the rows under Use something else from the manifest and the guidelines, the pictures from the rules page.", { path: "/components/button", scroll: "s-when" }],
    ["button-variants", "Button, variants and states", "Typical", "Drawn by changing one property of the smallest example, so nobody draws them by hand.", { path: "/components/button", scroll: "s-variants" }],
    ["button-props", "Button, properties", "Typical", "Old names are folded away.", { path: "/components/button", scroll: "s-props" }],
    ["button-vi", "Button in Vietnamese", "Typical", "An illustration. The site's own words are translated; the manifest and the guidelines stay in English, so the page is mixed.", { path: "/components/button", lang: "vi" }],
    ["table", "Table", "Typical", "Sort a column, drag a column's edge, scroll 100,000 rows.", { path: "/components/table" }],
    ["dialog", "Dialog", "Typical", "Open one: it takes the chosen theme, holds the keyboard, and gives it back when closed.", { path: "/components/dialog" }],
    ["dialog-open", "Dialog, opened", "Typical", "The real dialog in the chosen theme, over the page.", { path: "/components/dialog", theme: SHOP, click: '[data-main] [data-slot="dialog-trigger"]:nth-of-type(2)' }],
    ["button-related", "Button, install and related", "Typical", "The command, what comes with it, the blocks that use it and its neighbours.", { path: "/components/button", scroll: "s-install" }],
    ["sql-editor", "SqlEditor", "Typical", "The mockup leaves out the three largest editors and says so.", { path: "/components/sql-editor" }],
    ["component-long", "Long names", "Long names", "An 80-character theme name in the header, and a column name of 47 characters in the example.", { path: "/components/table", theme: LONG_THEME }],
    ["component-failed", "An example that cannot be drawn", "Failing", "The page stays, with its code and texts.", { path: "/components/button", fail: { example: true } }],
    ["copy-failed", "Copy is refused", "Failing", "Press Copy. A browser may refuse it: the text is selected instead.", { path: "/components/button", scroll: "s-install", fail: { copy: true } }],
    ["missing", "An address with no page", "Failing", "An old link, or a typing mistake.", { path: "/components/buton" }],
  ] },
  { id: "themes", title: "4. Themes, and the way there and back", lead: "The Theme Studio of TSK-339, inside the site. The theme changed there is at once the site's chosen theme, so Components and Blocks show it. The site's own frame keeps the default look, as the Studio's does.", frames: [
    ["theme-menu", "The theme menu", "Typical", "On every page. Eight looks, a person's own themes, and Change this theme….", { path: "/components/button", menu: true }],
    ["themes", "The Studio's start", "Typical", "The Themes part.", { path: "/themes", studioInit: MINE_SHOP }],
    ["studio", "Changing a theme, with the way back", "Typical", "Reached from Button with Change this theme…. Change the colour, then go back.", { path: "/themes", theme: SHOP, back: { href: "#/components/button", label: "Button" }, studioInit: { ...MINE_SHOP, screen: "edit", name: "Shop green", doc: SHOP.doc, id: 1, typed: GREEN_HEX } }],
    ["button-green", "Button with that theme", "Typical", "Back on the page: examples in green with round corners, the site itself unchanged.", { path: "/components/button", theme: SHOP }],
    ["button-midnight", "Button in Midnight", "Typical", "A dark look opens the examples in dark.", { path: "/components/button", theme: lookTheme("midnight") }],
  ] },
  { id: "blocks", title: "5. Blocks", lead: "Whole screens to look at first and copy after. The first eight are the Theme Studio's sample screens, used in place. Each follows one pattern of the guidelines. The install command and the names of the blocks are proposals: nothing can be installed yet (TSK-358).", frames: [
    ["blocks", "All blocks", "Typical", "", { path: "/blocks" }],
    ["block", "One block at real size", "Typical", "Three widths, two contents, light and dark. Below it: the rule it follows, its components, the command and the code.", { path: "/blocks/table" }],
    ["block-code", "One block, code and command", "Typical", "", { path: "/blocks/table", scroll: "s-pattern" }],
    ["block-narrow", "The same block, 768 wide, in Midnight", "Typical", "The sidebar folds and the least important columns go.", { path: "/blocks/table", block: { w: 768, long: false }, theme: lookTheme("midnight") }],
    ["block-long", "The same block with long names", "Long names", "", { path: "/blocks/table", block: { w: 1024, long: true } }],
    ["block-full", "A block that fills the window", "Typical", "Escape goes back.", { path: "/blocks/detail/full" }],
    ["block-states", "The empty and failed block", "Empty", "", { path: "/blocks/states" }],
  ] },
  { id: "rules", title: "6. Rules", lead: "docs/design/guidelines.md, readable by a person. It opens on eight rules in pictures; the list has the whole text, generated. Names of components are links, and a component's page shows the pictures that concern it. Empty cannot happen: the build stops when the file has no rules.", frames: [
    ["rules", "Right and wrong", "Typical", "The pictures are hand-made, each tied to a sentence of the guidelines.", { path: "/rules" }],
    ["rules-table", "A pattern: Table", "Typical", "The sketch in letters of the file gives way to the block.", { path: "/rules/4.3" }],
    ["rules-choose", "The component table", "Typical", "", { path: "/rules/4.12" }],
    ["rules-words", "Words", "Typical", "", { path: "/rules/5" }],
    ["rules-long", "The rules with a long theme name", "Long names", "The pictures take the theme; its 80-character name stays in the header.", { path: "/rules", theme: LONG_THEME }],
    ["rules-missing", "A rule that is gone", "Failing", "An old link, after a section of the guidelines was renumbered. The list of the rules stays.", { path: "/rules/4.99" }],
  ] },
  { id: "search", title: "7. Search", lead: "Ctrl K on every page, over all four parts. A name comes first, then what a thing is for, then the rest of its page. Arrows choose, Enter opens, Escape closes and gives the keyboard back.", frames: [
    ["search", "“delete”", "Typical", "", { path: "/components", search: "delete" }],
    ["search-none", "Nothing found", "Empty", "", { path: "/", search: "kanban" }],
    ["search-long", "A long text", "Long names", "80 characters without a space.", { path: "/", search: LONG }],
  ] },
];
const q = new URLSearchParams(location.search);
const view = { theme: ["light", "dark"].includes(q.get("theme")) ? q.get("theme") : matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light", density: q.get("density") === "compact" ? "compact" : "comfortable", size: q.get("size") === "1920" ? 1920 : 1280 };
document.documentElement.dataset.theme = view.theme;
const FRAMES = new Map(SECTIONS.flatMap((x) => x.frames).map((f) => [f[0], f]));
const solo = q.get("solo");
if (solo && FRAMES.has(solo)) {
  document.body.classList.add("solo");
  document.querySelector(".sheet").remove();
  const kept = location.hash.startsWith("#/") ? { path: location.hash.slice(1) } : {};
  start({ chrome: view.theme, density: view.density, siteDensity: view.density, ...FRAMES.get(solo)[4], ...kept });
} else {
  const parts = document.getElementById("parts"), toc = document.getElementById("toc");
  toc.innerHTML = [...SECTIONS.map((x) => [x.id, x.title]), ["decisions", "Decisions and open points"], ["texts", "What the manifests need"], ["patterns", "Patterns"], ["builds", "For the builds"]].map(([id, l]) => `<a href="#p-${id}">${l}</a>`).join("");
  const link = (id) => `?solo=${id}&theme=${view.theme}&density=${view.density}`;
  parts.innerHTML = SECTIONS.map((x) => `<section class="part" id="p-${x.id}"><div class="part-head"><h2 class="s">${x.title}</h2><p class="lead">${x.lead}</p></div>
    ${x.frames.map(([id, title, stress, note]) => `<figure class="screen" id="f-${id}"><div class="screen-head"><h3 class="s">${title}</h3><span class="stress">${stress}</span><a href="${link(id)}" data-link="${id}"><code>?solo=${id}</code></a></div>${note ? `<p class="lead">${note}</p>` : ""}<div class="holder" data-frame="${id}"><span class="s-wait">Loading</span></div></figure>`).join("")}</section>`).join("");
  /* Each frame is this page again in an iframe, so its dialogs, keys and widths are its own. Far
     from the screen it is taken away, so the sheet stays light. */
  const size = () => {
    const wide = view.size, h = wide === 1920 ? 1080 : 720;
    for (const n of document.querySelectorAll(".holder")) {
      n.style.maxWidth = `${wide + 2}px`;
      const k = Math.min(1, n.clientWidth / wide);
      n.style.height = `${h * k + 2}px`;
      const f = n.querySelector("iframe");
      if (f) f.style.cssText = `width:${wide}px;height:${h}px;transform:scale(${k})`;
    }
  };
  const seen = new IntersectionObserver((list) => {
    for (const { isIntersecting, target: n } of list) {
      const f = n.querySelector("iframe");
      if (isIntersecting && !f) { n.append(Object.assign(document.createElement("iframe"), { src: `${location.pathname}${link(n.dataset.frame)}`, title: FRAMES.get(n.dataset.frame)[1], allow: "clipboard-write" })); size(); }
      else if (!isIntersecting && f) f.remove();
    }
  }, { rootMargin: "900px" });
  document.querySelectorAll(".holder").forEach((n) => seen.observe(n));
  size();
  addEventListener("resize", size);
  const show = () => { for (const g of document.querySelectorAll("[data-ctl]")) for (const b of g.children) b.setAttribute("aria-pressed", String(String(view[g.dataset.ctl]) === b.dataset.v)); };
  document.querySelector(".controls").addEventListener("click", (e) => {
    const b = e.target.closest("[data-v]");
    if (!b) return;
    const key = b.parentElement.dataset.ctl;
    view[key] = key === "size" ? Number(b.dataset.v) : b.dataset.v;
    document.documentElement.dataset.theme = view.theme;
    for (const a of document.querySelectorAll("[data-link]")) a.href = link(a.dataset.link);
    show();
    for (const n of document.querySelectorAll(".holder")) { n.querySelector("iframe")?.remove(); seen.unobserve(n); seen.observe(n); }
    size();
  });
  show();
}
</script>
