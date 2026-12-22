<script>
"use strict";
/* Rules: the text is docs/design/guidelines.md. Each drawn pair hangs on a sentence of it (`quote`). */
const dlgSmall = (title, body, buttons) => `<div class="dlg s-dlg"><header><span class="strong">${title}</span></header><div class="body">${body}</div><footer>${buttons}</footer></div>`;
/* Every "right" side keeps all the rules that apply to it, not only the one it is about; the
   "wrong" side breaks that one alone. */
const formFoot = (a, b, c) => `<div class="s-foot"><button class="btn ${a}">Test connection</button><span class="sp"></span><button class="btn ${b}">Cancel</button><button class="btn ${c}">Save</button></div>`;
const statusRow = (name, kind, status) => `<tr><td><span class="lnk">${name}</span></td><td>${kind}</td><td>${status}</td></tr>`;
const statusTable = (kind) => `<table class="tbl"><thead><tr><th>Name</th><th>Team</th><th>Status</th></tr></thead><tbody>${statusRow("payments-api", kind("Billing", "ok"), '<span class="bdg bad">Failed</span>')}${statusRow("orders-api", kind("Shop", "warn"), '<span class="bdg ok">Running</span>')}</tbody></table>`;
const fact = (label, value) => `<div class="card s-fact"><span class="cap mut">${label}</span><span class="sub1 num">${value}</span></div>`;
const setting = (control) => `<div class="card s-set">${ic("flash", "lg mut")}<span class="grow">Sound on failure</span>${control}</div>`;
const nameTable = (style) => `<table class="tbl"><colgroup><col><col style="width:104px"></colgroup><thead><tr><th>Name</th><th class="r">Messages</th></tr></thead><tbody><tr><td ${style} title="${LONG}"><span class="lnk">${LONG}</span></td><td class="r">12,840</td></tr><tr><td><span class="lnk">search-index</span></td><td class="r">2,655</td></tr></tbody></table>`;
const DRAWN = [
  { rule: "1", title: "One main button", comps: ["button", "dialog", "sheet"], quote: "One accent button per page, dialog or sheet.",
    good: [formFoot("sec", "sec", "pri"), "The eye lands on Save"],
    bad: [formFoot("pri", "pri", "pri"), "Three buttons ask for the same attention"] },
  { rule: "2.1", title: "Colour has a meaning", comps: ["badge"], quote: "Colour has a meaning or it is grey.",
    good: [statusTable((k) => k), "Only the status has a colour"],
    bad: [statusTable((k, c) => `<span class="bdg ${c}">${k}</span>`), "A team is not a status, so its colour says nothing"] },
  { rule: "2.2", title: "No card inside a card", comps: ["card", "settings-card"], quote: "Cards sit on the canvas or on a pane, never inside another card.",
    good: [`<div class="s-facts">${fact("Storage", "12 GB")}${fact("Memory", "612 MB")}</div>`, "Two cards, side by side"],
    bad: [`<div class="card s-fact"><span class="cap mut">Usage</span><div class="s-facts">${fact("Storage", "12 GB")}${fact("Memory", "612 MB")}</div></div>`, "A frame around frames adds nothing"] },
  { rule: "4.12", title: "Switch or checkbox", comps: ["switch", "checkbox"], quote: "Yes or no, applied at once",
    good: [setting('<i class="sw on"></i>'), "The change applies at once, so it is a switch"],
    bad: [setting(`<i class="cb on">${ic("checkmark")}</i>`), "A checkbox waits for a Save button, and there is none"] },
  { rule: "4.3", title: "Long names in a table", comps: ["table"], quote: "A cell truncates with an ellipsis and a tooltip.",
    good: [nameTable(""), "Every row keeps its height"],
    bad: [nameTable('style="white-space:normal;overflow-wrap:anywhere;padding-block:6px"'), "One name pushes every row below it"] },
  { rule: "4.8", title: "A button says what it does", comps: ["alert-dialog", "dialog", "button"], quote: "Buttons name the action",
    good: [dlgSmall("Delete stream ORDERS?", 'Its 1,204 messages are deleted. This cannot be undone.<div class="fld"><span>Type the name to confirm</span><span class="inp">ORDERS</span></div>', '<button class="btn sec">Cancel</button><button class="btn dan">Delete stream</button>'), "The button alone tells what happens"],
    bad: [dlgSmall("Are you sure?", 'Do you want to continue?<div class="fld"><span>Type the name to confirm</span><span class="inp">ORDERS</span></div>', '<button class="btn sec">No</button><button class="btn dan">Yes</button>'), "Nobody knows what Yes deletes"] },
  { rule: "4.10", title: "Nothing found", comps: ["empty-state", "search-input"], quote: "Clear filters",
    good: [`<div class="s-empty"><span class="strong">No streams match ordrs</span><button class="btn sec">Clear filters</button></div>`, "Says why it is empty, and the way back"],
    bad: [`<div class="s-empty"><span class="strong">Nothing to show</span></div>`, "Looks broken, with no next step"] },
  { rule: "5", title: "Errors help", comps: ["field", "input", "alert"], quote: "Errors: what happened, then what to do,",
    good: [`<div class="fld"><span>Server</span><span class="inp bad">nats://10.0.0.5:4222</span><span class="cap err">${ic("error-circle-f")}Unable to reach nats://10.0.0.5:4222. Check that the server is running.</span></div>`, "The real address, and the next step"],
    bad: [`<div class="fld"><span>Server</span><span class="inp bad">nats://10.0.0.5:4222</span><span class="cap err">${ic("error-circle-f")}Something went wrong</span></div>`, "Nothing to act on"] },
];
/** Drawn by hand, so a label says it is a picture: nothing in it can be pressed. */
const side = (d, good) => { const [html, why] = good ? d.good : d.bad; return `<figure class="${good ? "" : "s-bad"}"><div class="stage2" ${stage()} inert>${html}</div><figcaption>${good ? ic("checkmark-circle-f", "c-ok") : ic("error-circle-f", "c-bad")}<span><span class="strong">${good ? "Right" : "Wrong"}.</span> ${why}</span></figcaption></figure>`; };
const drawnRule = (d) => `<div class="s-sec" style="gap:8px"><div class="row"><h3 class="s-h3">${d.title}</h3><a class="cap" href="#/rules/${d.rule}">Rule ${d.rule}</a></div><div class="s-rw">${side(d, true)}${side(d, false)}</div></div>`;

function rulesPage(id) {
  const hit = id ? RULE.get(id) : null;
  const s = hit?.section, link = (href, label, on, deep = false) => `<a href="${href}" ${on ? 'aria-current="page"' : ""} ${deep ? 'style="padding-inline-start:24px"' : ""}>${esc(label)}</a>`;
  const nav = (list) => list.map((x) => link(`#/rules/${x.id}`, x.title, s === x && (id === x.id)) + (s === x ? x.subs.slice(1).map((y) => link(`#/rules/${y.id}`, `${y.id} ${y.title}`, id === y.id, true)).join("") : "")).join("");
  const aside = `<nav class="s-side" aria-label="${w("Rules")}"><section>${link("#/rules", "Right and wrong", !id)}</section><section><h2>Choosing and drawing</h2>${nav(DATA.rules.slice(0, 6))}</section><section><h2>Keeping the rules</h2>${nav(DATA.rules.slice(6))}</section></nav>`;
  if (id && !hit) return pageBox(`<div class="s-none">${ic("question-circle")}<h1 class="s-h2">No rule ${esc(id)}</h1><span class="s-mute">Its number may have changed. The list on the left has every rule.</span><div class="row"><button class="btn sec" data-do="search" data-k="search2">Search</button><a class="btn sub" href="#/rules">All rules</a></div></div>`, { side: aside });
  if (!id) return pageBox(`<div class="col" style="gap:4px"><h1 class="s-h1">${w("Rules")}</h1><span class="s-mute">Eight rules in pictures. The list on the left has all of them.</span></div>${DRAWN.map(drawnRule).join("")}`, { side: aside });
  const sub = (x, i) => {
    const drawn = DRAWN.filter((d) => d.rule === x.id), seen = BLOCKS.find((b) => b.rules.includes(x.id));
    // The sketch in letters gives way to the block that follows the pattern.
    const html = seen ? x.html.replace(/<pre>[\s\S]*?<\/pre>/, "") : x.html;
    const picture = seen ? `<a class="s-card" href="#/blocks/${seen.id}" style="max-width:480px">${blockShot(seen.id).replace('class="s-shot"', 'class="s-shot" style="height:240px"')}<div class="s-meta"><span class="strong">See it at real size: ${seen.title}</span></div></a>` : "";
    return `<section class="s-sec" id="r-${x.id}">${i ? `<h2 class="s-h2">${x.id} ${esc(x.title)}</h2>` : ""}${picture}${drawn.map(drawnRule).join("")}<div class="s-md">${html}</div></section>`;
  };
  return pageBox(`<h1 class="s-h1">${esc(s.title)}</h1>${s.subs.map(sub).join("")}`, { side: aside });
}
</script>
