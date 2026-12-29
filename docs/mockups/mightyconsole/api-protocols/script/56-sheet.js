  // ---------- The review sheet (as the api-request mockup draws it) ----------
  const PARTS = [["new", "A · Starting one", "The kinds of request, and where they are"], ["live", "B · Answers that arrive over time", "One list for every message"], ["gql", "C · GraphQL", "The document, its schema, and what changed"], ["soap", "D · SOAP", "Requests made from a WSDL"], ["ws", "E · WebSocket and Socket.IO", "Connect, then send"], ["grpc", "F · gRPC", "A method in place of a path"]];
  const params_ = new URLSearchParams(location.search);
  const view = Object.fromEntries([["theme", "light"], ["density", "comfortable"], ["lang", "en"], ["size", "1280"]].map(([k, d]) => [k, params_.get(k) ?? d]));
  const solo = params_.get("solo");
  function render() {
    LANG = view.lang === "vi" ? "vi" : "en";
    MISSING.clear();
    WIN = view.size === "1920" ? [1920, 1080] : [1280, 720];
    const draw = (s) => `<div class="frame-wrap" data-w="${WIN[0]}" data-h="${WIN[1]}" style="max-width: ${WIN[0]}px"><div class="frame-scale" style="--frame-w: ${WIN[0]}; --frame-h: ${WIN[1]}">${s.html()}</div></div>`;
    document.getElementById("parts").innerHTML = PARTS.map(([k, eyebrow, lead]) => {
      const items = SCREENS.filter((s) => s.part === k && (!solo || s.id === solo));
      if (!items.length) return "";
      return `<section class="part${solo ? " solo-host" : ""}" id="part-${k}">${solo ? "" : `<div class="part-head"><p class="eyebrow">${eyebrow}</p><h2 class="s">${lead}</h2></div>`}${items.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}${draw(s)}${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host, #parts > section").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, e]) => `<a href="#part-${k}">${e}</a>`).join("") + '<a href="#questions">Decisions</a>';
    window.MISSING_WORDS = JSON.stringify([...MISSING]);
    apply();
  }
  function apply() {
    document.querySelectorAll("[data-frame]").forEach((f) => {
      f.setAttribute("data-theme", view.theme); f.setAttribute("data-density", view.density);
      f.querySelectorAll("[data-theme-label]").forEach((e) => (e.textContent = t(view.theme === "dark" ? "Dark" : "Light")));
      f.querySelectorAll("[data-density-label]").forEach((e) => (e.textContent = t(view.density === "compact" ? "Compact" : "Comfortable")));
    });
    document.querySelectorAll(".seg").forEach((s) => s.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(view[s.dataset.ctl] === b.dataset.v))));
    fit();
  }
  const fit = () => document.querySelectorAll(".frame-wrap").forEach((w) => { const s = solo ? 1 : Math.min(1, w.clientWidth / Number(w.dataset.w)); w.firstElementChild.style.transform = `scale(${s})`; w.style.height = Number(w.dataset.h) * s + "px"; });
  document.querySelectorAll(".seg").forEach((s) => s.addEventListener("click", (e) => { const b = e.target.closest("button"); if (b) { view[s.dataset.ctl] = b.dataset.v; render(); } }));
  if (solo) document.body.classList.add("solo");
  addEventListener("resize", fit);
  window.SCREEN_IDS = SCREENS.map((s) => s.id);
  render();
})();
