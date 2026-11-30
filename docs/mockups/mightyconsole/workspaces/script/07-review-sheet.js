  // ---------- Review sheet ----------
  const PARTS = [
    ["sidebar", "1 · Sidebar", "Personal, each workspace, Shared, and each person's own folders"],
    ["ws", "2 · Workspace settings", "A dialog built like Settings: General, Access, Connections, SSH hosts, Routes"],
    ["settings", "3 · Settings → SSH hosts and Routes", "Still in Settings, with an owner filter"],
    ["add", "4 · Adding a connection", "The owner choice, and why a workspace connection sees only its workspace's routes"],
    ["admin", "5 · Users and roles", "Tenant administrators: Workspaces, Groups of people, Users"],
    ["move", "6 · Moving between owners", "Personal → workspace, workspace → Shared, workspace → personal refused"],
    ["me", "7 · Your workspaces", "Account menu and the no-role page"],
    ["ended", "8 · Access lost", "The session ends; the tab says why"],
  ];
  const params = new URLSearchParams(location.search);
  const read = (k, d) => { try { return localStorage.getItem("tsk168ws-" + k) ?? d; } catch { return d; } };
  const write = (k, v) => { try { localStorage.setItem("tsk168ws-" + k, v); } catch { /* storage off */ } };
  const state = { theme: params.get("theme") ?? read("theme", "auto"), density: params.get("density") ?? read("density", "comfortable") };
  const solo = params.get("solo");

  function render() {
    const host = document.getElementById("parts");
    host.innerHTML = PARTS.map(([k, eyebrow, lead]) => {
      const list = SCREENS.filter((s) => s.part === k && (!solo || s.id === solo));
      if (solo && !list.length) return "";
      return `<section class="part${solo ? " solo-host" : ""}" id="part-${k}">${solo ? "" : `<div class="part-head"><p class="eyebrow">${eyebrow}</p><h2 class="s">${lead}</h2></div>`}
        ${list.map((s) => `<figure class="screen${solo ? " solo-host" : ""}" id="${s.id}">${solo ? "" : `<figcaption class="screen-head"><h3 class="s">${s.title}</h3><code>?solo=${s.id}</code></figcaption>`}<div class="frame-wrap"><div class="frame-scale">${s.html()}</div></div>${solo ? "" : `<div class="notes">${s.notes.map(([h, b]) => `<div><h4>${h}</h4>${b}</div>`).join("")}</div>`}</figure>`).join("")}</section>`;
    }).join("");
    if (solo) document.querySelectorAll(".sheet > section.part.solo-host").forEach((e) => (e.style.display = "block"));
    document.getElementById("toc").innerHTML = PARTS.map(([k, eyebrow]) => `<a href="#part-${k}">${eyebrow}</a>`).join("") + '<a href="#choices">Decisions</a>';
    apply();
  }
  const mq = matchMedia("(prefers-color-scheme: dark)");
  function resolvedTheme() {
    if (state.theme !== "auto") return state.theme;
    const root = document.documentElement.getAttribute("data-theme");
    return root === "dark" || root === "light" ? root : mq.matches ? "dark" : "light";
  }
  function apply() {
    const theme = resolvedTheme();
    document.querySelectorAll("[data-frame]").forEach((f) => {
      f.setAttribute("data-theme", theme);
      f.setAttribute("data-density", state.density);
      f.querySelectorAll("[data-theme-label]").forEach((e) => (e.textContent = theme === "dark" ? "Dark" : "Light"));
      f.querySelectorAll("[data-density-label]").forEach((e) => (e.textContent = state.density === "compact" ? "Compact" : "Comfortable"));
    });
    document.querySelectorAll(".seg").forEach((seg) => seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(state[seg.dataset.ctl] === b.dataset.v))));
    fit();
  }
  function fit() {
    document.querySelectorAll(".frame-wrap").forEach((w) => {
      const s = solo ? 1 : Math.min(1, w.clientWidth / 1440);
      w.firstElementChild.style.transform = `scale(${s})`;
      w.style.height = 900 * s + "px";
    });
  }
  document.querySelectorAll(".seg").forEach((seg) => seg.addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    state[seg.dataset.ctl] = b.dataset.v;
    write(seg.dataset.ctl, b.dataset.v);
    apply();
  }));

