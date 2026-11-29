  // ---------- Rendering and settings ----------
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk91." + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk91." + k, v); } catch { /* storage off */ } };
  const state = {
    theme: params.get("theme") ?? read("theme", "auto"),
    density: params.get("density") ?? read("density", "comfortable"),
    marks: params.get("marks") ?? read("marks", "mono"),
    app: params.get("app") ?? read("app", "all"),
  };
  const APPS = [["shell", "Shell"], ["temporal", "Temporal"], ["langgraph", "LangGraph"], ["nats", "NATS"], ["docker", "Docker"], ["routes", "Routes"]];
  const appOf = (id) => (/^(nav|routing)-/.test(id) ? "shell" : id.startsWith("codecs-") ? "nats" : id.split("-")[0]);
  const shortTitle = (s) => s.title.replace(/^(Temporal|LangGraph|NATS|Docker|Routes) · /, "");
  function renderToc() {
    const toc = document.getElementById("toc");
    if (!toc) return;
    if (state.app === "all") {
      toc.innerHTML = '<span class="toc-l">Apps</span>' + APPS.map(([a, label]) => {
        const n = SCREENS.filter((s) => appOf(s.id) === a).length;
        return `<button type="button" class="toc-app" data-app="${a}">${label} <span class="n">${n}</span></button>`;
      }).join("") + '<a href="#questions">Choices</a>';
    } else {
      const list = SCREENS.filter((s) => appOf(s.id) === state.app);
      toc.innerHTML = `<span class="toc-l">${APPS.find(([a]) => a === state.app)[1]} · ${list.length} screens</span>` + list.map((s) => `<a href="#${s.id}">${shortTitle(s)}</a>`).join("") + '<a href="#questions">Choices</a>';
    }
  }
  const solo = params.get("solo");

  function render() {
    for (const [group, host] of [["nav", "frames-nav"], ["layout", "frames-layout"], ["temporal", "frames-temporal"], ["langgraph", "frames-langgraph"], ["nats", "frames-nats"], ["codecs", "frames-codecs"], ["docker", "frames-docker"], ["routing", "frames-routing"], ["routes", "frames-routes"]]) {
      const el = document.getElementById(host);
      el.innerHTML = SCREENS.filter((s) => s.group === group && (solo ? s.id === solo : state.app === "all" || appOf(s.id) === state.app)).map((s) => `
        <figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">
          ${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3>${s.rec ? '<span class="rec">Recommended</span>' : ""}<code>?solo=${s.id}</code></figcaption>`}
          <div class="frame-wrap"><div class="frame-scale">${s.html()}</div></div>
          ${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}
        </figure>`).join("");
      if (solo && el.innerHTML.trim()) el.classList.add("solo-host"), (el.style.display = "block");
    }
    document.querySelectorAll("section.part[data-app]").forEach((sec) => (sec.hidden = state.app !== "all" && !sec.dataset.app.split(" ").includes(state.app)));
    renderToc();
    rtInitMaps();
    apply();
  }
  const mq = matchMedia("(prefers-color-scheme: dark)");
  function resolvedTheme() {
    if (state.theme !== "auto") return state.theme;
    const root = document.documentElement.getAttribute("data-theme");
    return root === "dark" || root === "light" ? root : mq.matches ? "dark" : "light";
  }
  function lum(hex) {
    const c = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function apply() {
    const theme = resolvedTheme();
    // Approximate layer luminance for the brand-colour fallback: light ≈ white, dark ≈ the dark layer.
    const bgL = theme === "dark" ? 0.03 : 0.93;
    document.querySelectorAll("[data-frame]").forEach((f) => {
      f.setAttribute("data-theme", theme);
      f.setAttribute("data-density", state.density);
      f.querySelectorAll("[data-density-label]").forEach((e) => (e.textContent = state.density === "compact" ? "Compact" : "Comfortable"));
      f.querySelectorAll("[data-theme-label]").forEach((e) => (e.textContent = theme === "dark" ? "Dark" : "Light"));
      f.querySelectorAll("svg.mk").forEach((m) => {
        const hex = m.dataset.hex;
        if (!hex) return;
        const L = lum(hex), ratio = (Math.max(L, bgL) + 0.05) / (Math.min(L, bgL) + 0.05);
        m.style.fill = state.marks === "brand" && ratio >= 3 ? "#" + hex : "";
      });
    });
    document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(state[seg.dataset.ctl] === b.dataset.v))));
    fit();
  }
  function fit() {
    document.querySelectorAll(".frame-wrap").forEach((w) => {
      const s = solo ? 1 : Math.min(1, w.clientWidth / 1440);
      const inner = w.firstElementChild;
      inner.style.transform = `scale(${s})`;
      w.style.height = 900 * s + "px";
    });
  }
  document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state[seg.dataset.ctl] = b.dataset.v;
    write(seg.dataset.ctl, b.dataset.v);
    if (seg.dataset.ctl === "app") { render(); window.scrollTo({ top: 0 }); } else apply();
  }));
  document.getElementById("toc")?.addEventListener("click", (e) => {
    const b = e.target.closest("[data-app]");
    if (!b) return;
    state.app = b.dataset.app;
    write("app", state.app);
    render();
    document.querySelector(`section.part[data-app~="${state.app}"]`)?.scrollIntoView();
  });
  if (solo) document.body.classList.add("solo");
  mq.addEventListener("change", apply);
  new MutationObserver(apply).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  addEventListener("resize", fit);
  render();
  if (location.hash && !document.getElementById(location.hash.slice(1)) && state.app !== "all") {
    const id = location.hash.slice(1);
    if (SCREENS.some((s) => s.id === id)) { state.app = appOf(id); render(); }
  }
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
})();
