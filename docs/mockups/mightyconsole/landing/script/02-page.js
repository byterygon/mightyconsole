const REPO = "https://github.com/byterygon/mightyconsole";
const TAGS = { NATS: "NATS", Kafka: "KAF", Kubernetes: "K8S", Temporal: "TMP", Docker: "DKR", LangGraph: "LG" };

// The drawn app window: made-up data only.
const appWindow = () => `
<div class="app" aria-hidden="true">
  <div class="bar"><span class="tab on">ORDERS · messages</span><span class="tab">orders.created</span><span class="tab">checkout-7f3a</span><span class="tab">web-1 · logs</span></div>
  <div class="body">
    <div class="rail">${Object.values(TAGS).map((t, i) => `<b class="${i === 0 ? "on" : ""}">${t}</b>`).join("")}</div>
    <div class="tree"><div>edge-nats.example</div><div class="d1">Streams</div><div class="d2 on">ORDERS</div><div class="d2">PAYMENTS</div><div class="d1">Consumers</div><div class="d1">Key-Value</div><div>prod-kafka.corp</div><div>build-host.example</div></div>
    <div class="main"><div class="crumb">edge-nats.example › Streams › ORDERS › Messages</div>
      <table><thead><tr><th>Seq</th><th>Subject</th><th class="wide">Time</th><th class="wide">Size</th></tr></thead><tbody>
      ${[["1042", "orders.created", "10:24:07", "412 B"], ["1043", "orders.paid", "10:24:09", "388 B"], ["1044", "orders.created", "10:24:12", "405 B"], ["1045", "orders.shipped", "10:24:15", "297 B"], ["1046", "orders.created", "10:24:18", "419 B"], ["1047", "orders.paid", "10:24:21", "391 B"]]
        .map(([s, j, t, z], i) => `<tr class="${i === 2 ? "on" : ""}"><td>${s}</td><td>${j}</td><td class="wide">${t}</td><td class="wide">${z}</td></tr>`).join("")}
      </tbody></table></div>
    <div class="detail"><div class="h">Message 1044</div>{
  <span class="k">"order"</span>: "A-20931",
  <span class="k">"customer"</span>: "c-118",
  <span class="k">"items"</span>: 3,
  <span class="k">"total"</span>: 74.5,
  <span class="k">"currency"</span>: "EUR"
}</div>
  </div>
</div>`;

const list = (items) => `<ul class="checks">${items.map(([b, s]) => `<li><div><b>${b}</b><span>${s}</span></div></li>`).join("")}</ul>`;

function landing(c) {
  return `
<div class="aurora">
  <div class="wrap">
    <nav><a class="logo" href="#"><i>M</i>Mightyconsole</a>
      <div class="links">${c.nav.map((n, i) => `<a href="#lp-${["tools", "team", "offline", "start"][i]}">${n}</a>`).join("")}</div>
      <a class="btn secondary small" href="${REPO}">GitHub</a></nav>
    <div class="hero"><div>
      <span class="pill">${c.pill}</span>
      <h1>${c.h1}</h1>
      <p class="sub">${c.sub}</p>
      <div class="ctas"><a class="btn primary" href="${REPO}">${c.github}</a><a class="btn secondary" href="#lp-start">${c.quick}</a></div>
      <p class="note">${c.note}</p></div>
      ${appWindow()}
    </div>
  </div>
</div>
<section class="s" id="lp-tools"><div class="wrap">
  <div class="s-head"><p class="kicker">${c.toolsKicker}</p><h2>${c.toolsH}</h2><p>${c.toolsP}</p></div>
  <div class="grid">${c.tools.map(([n, d]) => `<div class="card"><h3><span class="tag">${TAGS[n]}</span>${n}</h3><p>${d}</p></div>`).join("")}</div>
  <div class="s-head" style="margin-top:64px"><h2>${c.sharedH}</h2></div>
  <div class="grid four">${c.shared.map(([n, d]) => `<div class="card"><h3>${n}</h3><p>${d}</p></div>`).join("")}</div>
</div></section>
<section class="s alt" id="lp-team"><div class="wrap two">
  <div class="s-head"><p class="kicker">${c.teamKicker}</p><h2>${c.teamH}</h2><p>${c.teamP}</p></div>
  ${list(c.team)}
</div></section>
<section class="s" id="lp-offline"><div class="wrap two">
  <div class="s-head"><p class="kicker">${c.offKicker}</p><h2>${c.offH}</h2><p>${c.offP}</p></div>
  ${list(c.off)}
</div></section>
<section class="s alt" id="lp-start"><div class="wrap">
  <div class="s-head"><p class="kicker">${c.qsKicker}</p><h2>${c.qsH}</h2></div>
<pre class="code">git clone ${REPO}.git
cd mightyconsole
pnpm install
pnpm --filter @byterygon/mightyconsole build
cargo run --release -p mightyconsole-server -- --ui apps/mightyconsole/ui/dist
<span class="c">${c.qsComment}</span></pre>
  <p class="needs">${c.qsNeeds}</p>
</div></section>
<div class="cta-band"><div class="wrap"><h2>${c.bandH}</h2>
  <div class="ctas"><a class="btn primary" href="${REPO}">${c.github}</a><a class="btn secondary" href="#lp-start">${c.quick}</a></div></div></div>
<footer><div class="wrap"><span>${c.footer}</span>
  <span class="r">${c.footerLinks.map((l, i) => `<a href="${REPO}${["", "/blob/main/apps/mightyconsole/LICENSE", "/issues"][i]}">${l}</a>`).join("")}</span></div></footer>`;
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
  for (const f of document.querySelectorAll(".frame")) f.innerHTML = `<div class="lp" data-theme="${state.theme}">${landing(COPY[state.lang])}</div>`;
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
