const REPO = "https://github.com/byterygon/mightyconsole";
// A tool shows its own mark when its owner's guidelines do not forbid that (MARKS), else this
// Fluent icon. The tilted, fading window uses Fluent icons only: marks take no effects.
const TOOL_ICON = { NATS: "stream", Kafka: "stack", Kubernetes: "cube", Temporal: "history", Docker: "box-multiple", LangGraph: "flash" };
const toolArt = (n) => MARKS[n] ?? ICONS[TOOL_ICON[n]];
const toolTile = (n) => `<span class="tool${MARKS[n] ? " mark" : ""}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${toolArt(n)}</svg></span>`;
const SHARED_ICON = ["link", "document", "filter", "globe"];
const TEAM_ICON = ["person", "shield", "checkmark-circle", "key", "folder"];
const OFF_ICON = ["plug-disconnected", "server", "lock-closed", "hard-drive"];

// The drawn app window: made-up data only.
const appWindow = (c) => `
<div class="stage">
  ${c.floats.map(([ic, b, s], i) => `<div class="float f${i + 1}"><span class="tile">${icon(ic)}</span><span>${b}<small>${s}</small></span></div>`).join("")}
  <div class="app" aria-hidden="true">
    <div class="bar"><span class="tab on">${icon("stream")}ORDERS · messages</span><span class="tab">${icon("stack")}orders.created</span><span class="tab">${icon("history")}checkout-7f3a</span><span class="tab">${icon("box-multiple")}web-1 · logs</span></div>
    <div class="body">
      <div class="rail">${Object.values(TOOL_ICON).map((n, i) => `<b class="${i === 0 ? "on" : ""}">${icon(n)}</b>`).join("")}</div>
      <div class="tree"><div>edge-nats.example</div><div class="d1">Streams</div><div class="d2 on">ORDERS</div><div class="d2">PAYMENTS</div><div class="d1">Consumers</div><div class="d1">Key-Value</div><div>prod-kafka.corp</div><div>build-host.example</div></div>
      <div class="main"><div class="crumb">edge-nats.example › Streams › ORDERS › Messages<span class="live"><span class="pulse"></span>Live</span></div>
        <table><thead><tr><th>Seq</th><th>Subject</th><th class="wide">Time</th><th class="wide">Size</th></tr></thead><tbody>
        ${[["1048", "orders.created", "10:24:24", "402 B"], ["1047", "orders.paid", "10:24:21", "391 B"], ["1046", "orders.created", "10:24:18", "419 B"], ["1045", "orders.shipped", "10:24:15", "297 B"], ["1044", "orders.created", "10:24:12", "405 B"], ["1043", "orders.paid", "10:24:09", "388 B"]]
          .map(([s, j, t, z], i) => `<tr class="${i === 0 ? "new" : i === 4 ? "on" : ""}"><td>${s}</td><td>${j}</td><td class="wide">${t}</td><td class="wide">${z}</td></tr>`).join("")}
        </tbody></table></div>
      <div class="detail"><div class="h">Message 1044</div>{
  <span class="k">"order"</span>: "A-20931",
  <span class="k">"customer"</span>: "c-118",
  <span class="k">"items"</span>: 3,
  <span class="k">"total"</span>: 74.5,
  <span class="k">"currency"</span>: "EUR"
}</div>
    </div>
  </div>
</div>`;

// Your network as a dashed zone: the console in the middle, wires flowing to the six tools,
// the internet outside and cut off.
function network(c, w) {
  const hub = [250, 200];
  const nodes = Object.keys(TOOL_ICON).map((name, i) => {
    const a = (-60 + i * 60) * (Math.PI / 180);
    return { name, x: hub[0] + Math.cos(a) * 150, y: hub[1] + Math.sin(a) * 140 };
  });
  return `<svg class="net" viewBox="0 0 560 400" role="img" aria-label="${c.zone}">
  <defs><linearGradient id="lp-hub-${w}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" style="stop-color: var(--by-color-brand-9)"/><stop offset="1" style="stop-color: var(--by-color-teal-9)"/></linearGradient></defs>
  <rect class="zone" x="20" y="14" width="460" height="372" rx="28"/>
  <text class="zl" x="44" y="42">${c.zone}</text>
  ${nodes.map((n) => `<line class="wire" x1="${hub[0]}" y1="${hub[1]}" x2="${n.x}" y2="${n.y}"/>`).join("")}
  <circle class="ring" cx="${hub[0]}" cy="${hub[1]}" r="46"/>
  <circle class="hub" style="fill: url(#lp-hub-${w})" cx="${hub[0]}" cy="${hub[1]}" r="46"/>
  <g transform="translate(${hub[0] - 15} ${hub[1] - 15})" color="#fff"><svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor">${ICONS.code}</svg></g>
  <text class="hl" x="${hub[0]}" y="${hub[1] + 68}">Mightyconsole</text>
  ${nodes.map((n) => `<g><circle class="node" cx="${n.x}" cy="${n.y}" r="27"/><g class="ni${MARKS[n.name] ? " mark" : ""}" transform="translate(${n.x - 11} ${n.y - 11})"><svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">${toolArt(n.name)}</svg></g><text class="nl" x="${n.x}" y="${n.y + 42}">${n.name}</text></g>`).join("")}
  <path class="cut" d="M480 200 C 500 200, 505 200, 520 200"/>
  <line class="x" x1="490" y1="190" x2="510" y2="210"/><line class="x" x1="510" y1="190" x2="490" y2="210"/>
  <g class="out" transform="translate(526 186)"><svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor">${ICONS.globe}</svg></g>
  <text class="nl" x="540" y="236">${c.internet}</text>
</svg>`;
}

const feats = (items, icons) =>
  `<ul class="feats">${items.map(([b, s], i) => `<li class="rise" style="--i:${i}"><span class="ib">${icon(icons[i])}</span><div><b>${b}</b><span>${s}</span></div></li>`).join("")}</ul>`;

// `w` (the frame) keeps the ids of the two frames apart.
function landing(c, w) {
  const head = (k, h, p, cls = "") => `<div class="s-head ${cls}"><p class="kicker">${k}</p><h2>${h}</h2>${p ? `<p>${p}</p>` : ""}</div>`;
  return `
<div class="hero-zone">
  <div class="glow a"></div><div class="glow b"></div><div class="glow c"></div><div class="dots"></div>
  <div class="wrap">
    <nav><a class="logo" href="#"><i>${icon("code")}</i>Mightyconsole</a>
      <div class="links">${c.nav.map((n, i) => `<a href="#${w}-${["tools", "team", "offline", "start"][i]}">${n}</a>`).join("")}</div>
      <a class="btn secondary small" href="${REPO}">${icon("star")}GitHub</a></nav>
    <div class="hero">
      <span class="pill rise"><span class="pulse"></span>${c.pill}</span>
      <h1 class="rise" style="--i:1">${c.h1.replace("<em>", '<em class="grad">')}</h1>
      <p class="sub rise" style="--i:2">${c.sub}</p>
      <div class="ctas rise" style="--i:3"><a class="btn primary" href="${REPO}">${c.github}${icon("arrow-right")}</a><a class="btn secondary" href="#${w}-start">${icon("play")}${c.quick}</a></div>
      <p class="note rise" style="--i:4">${c.note}</p>
      ${appWindow(c)}
    </div>
  </div>
</div>
<section class="s" id="${w}-tools"><div class="wrap">
  ${head(c.toolsKicker, c.toolsH, c.toolsP, "c")}
  <div class="grid">${c.tools.map(([n, d]) => `<div class="card">${toolTile(n)}<h3>${n}</h3><p>${d}</p></div>`).join("")}</div>
  <div class="s-head c" style="margin-top:72px;margin-bottom:28px"><h2>${c.sharedH}</h2></div>
  <div class="grid four">${c.shared.map(([n, d], i) => `<div class="mini rise" style="--i:${i}">${icon(SHARED_ICON[i])}<div><b>${n}</b><span>${d}</span></div></div>`).join("")}</div>
</div></section>
<section class="s alt" id="${w}-team"><div class="wrap two">
  ${head(c.teamKicker, c.teamH, c.teamP)}
  ${feats(c.team, TEAM_ICON)}
</div></section>
<section class="s" id="${w}-offline"><div class="wrap two">
  <div>${head(c.offKicker, c.offH, c.offP)}${feats(c.off, OFF_ICON)}</div>
  ${network(c, w)}
</div></section>
<section class="s alt" id="${w}-start"><div class="wrap">
  ${head(c.qsKicker, c.qsH, "")}
  <div class="term"><div class="tb"><i></i><i></i><i></i><span>bash</span><span class="copy">${icon("copy")}${c.copy}</span></div>
<pre class="code"><span class="p">$ </span>git clone ${REPO}.git
<span class="p">$ </span>cd mightyconsole
<span class="p">$ </span>pnpm install
<span class="p">$ </span>pnpm --filter @byterygon/mightyconsole build
<span class="p">$ </span>cargo run --release -p mightyconsole-server -- --ui apps/mightyconsole/ui/dist
<span class="c">${c.qsComment}</span>
<span class="p">$ </span><span class="cur"></span></pre></div>
  <div class="steps">${c.steps.map((s, i) => `<div><b>${i + 1}</b><span>${s}</span></div>`).join("")}</div>
  <p class="needs">${c.qsNeeds}</p>
</div></section>
<div class="cta-band"><div class="wrap"><div class="cta-card"><h2>${c.bandH}</h2><p>${c.bandP}</p>
  <div class="ctas"><a class="btn primary" href="${REPO}">${c.github}${icon("arrow-right")}</a><a class="btn secondary" href="#${w}-start">${icon("play")}${c.quick}</a></div></div></div></div>
<footer><div class="wrap"><a class="logo" href="#"><i>${icon("code")}</i>Mightyconsole</a><span>${c.footer}</span>
  <span class="r">${c.footerLinks.map((l, i) => `<a href="${REPO}${["", "/blob/main/apps/mightyconsole/LICENSE", "/issues"][i]}">${l}</a>`).join("")}</span><p class="tm">${c.trademarks}</p></div></footer>`;
}

const params = new URLSearchParams(location.search);
const solo = params.get("solo");
const state = {
  theme: params.get("theme") === "dark" ? "dark" : "light",
  lang: params.get("lang") === "vi" ? "vi" : "en",
  width: solo === "desktop" || solo === "phone" ? solo : "both",
};
if (solo) document.body.classList.add("solo");

function render() {
  document.documentElement.lang = state.lang;
  for (const f of document.querySelectorAll(".frame")) f.innerHTML = `<div class="lp" data-theme="${state.theme}">${landing(COPY[state.lang], f.dataset.w)}</div>`;
  for (const w of document.querySelectorAll("[data-frame]")) w.hidden = state.width !== "both" && w.dataset.frame !== state.width;
  for (const seg of document.querySelectorAll(".seg"))
    for (const b of seg.querySelectorAll("button")) b.setAttribute("aria-pressed", String(state[seg.dataset.ctl] === b.dataset.v));
}
document.querySelector(".controls").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-v]");
  if (!b) return;
  state[b.closest(".seg").dataset.ctl] = b.dataset.v;
  render();
});
render();
