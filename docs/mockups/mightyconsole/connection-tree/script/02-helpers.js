  // ---------- Helpers ----------
  const ic = (n, cls = "", filled = false) => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${n}${filled ? "-f" : ""}"/></svg>`;
  const mk = (id, cls = "") => { const t = byId(id); if (t.fl) return `<svg class="mk ${cls}" role="img" aria-label="${t.label}"><use href="#i-${t.fl}"/></svg>`; return `<svg class="mk ${cls}" data-hex="${t.hex}" role="img" aria-label="${t.label}"><use href="#m-${t.slug}"/></svg>`; };
  const kbd = (k) => `<span class="kbd">${k}</span>`;
  const at = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const bdg = (cls, txt, title = "") => `<span class="bdg ${cls}"${title ? ` title="${at(title)}"` : ""}>${txt}</span>`;
  // InfoHint: one short line stays; the rest is behind the icon (TSK-163).
  const inf = (t) => `<span class="inf" title="${at(t)}" tabindex="0" aria-label="${at(t)}">${ic("info", "sm")}</span>`;
  const kind = (k) => (k === "idp" ? bdg("info", "IdP", "Identity-provider group: members come from the sign-in") : bdg("neu", "Local", "Local group: tenant administrators keep its members"));
  const av = (p, cls = "") => `<span class="av ${cls}" aria-hidden="true">${P[p].i}</span>`;
  const who = (p, you = "") => `<span class="who">${av(p)}<span>${P[p].n}${you === p ? ' <span class="muted">(you)</span>' : ""}</span></span>`;
  const grp = (name, k, sub = "") => `<span class="who"><span class="av" aria-hidden="true">${ic("people-queue", "sm")}</span><span>${name}</span>${k ? kind(k) : ""}${sub ? `<span class="muted">${sub}</span>` : ""}</span>`;
  const dangerBtn = (label, dis = false) => `<button class="b${dis ? " dis" : ""}" style="background: var(--by-color-status-danger-solid); color: var(--by-color-status-danger-solid-fg); border-color: transparent"${dis ? " disabled" : ""}>${label}</button>`;
  const al = (cls, icon, head, text, acts = "") => `<div class="al ${cls}" role="${cls === "bad" ? "alert" : "status"}">${ic(icon)}<div class="at"><span class="ah">${head}</span>${text ? `<span class="ad">${text}</span>` : ""}${acts ? `<div class="aa">${acts}</div>` : ""}</div></div>`;
  const opt = (name, head, desc, { sel = false, dis = false, extra = "", hint = "" } = {}) =>
    `<div class="opt${sel ? " sel" : ""}${dis ? " dis" : ""}" role="radio" aria-checked="${sel}" aria-disabled="${dis}" data-radio="${name}"${hint ? ` data-hint="${at(hint)}"` : ""}><span class="rd"></span><span class="ot"><span class="oh">${head}${extra}</span><span class="od">${desc}</span></span></div>`;
  const field = (label, control, hint = "") => `<div class="field"><label>${label}</label>${control}${hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
  const sel = (val, cls = "") => `<div class="in val ${cls}"><span class="t">${val}</span>${ic("chevron-down", "sm")}</div>`;
  const input = (val, cls = "", ph = "") => `<div class="in${val ? " val" : ""} ${cls}"><span class="t">${val || ph}</span></div>`;
  const tg = (items, on) => `<span class="tg" role="group">${items.map((x) => `<span class="${x === on ? "sel" : ""}">${x}</span>`).join("")}</span>`;
  const wsIcon = (cls = "sm") => ic("box", `${cls} ws-ic`);
  // SettingRow (SettingsDialog.tsx): icon, label, one short line, the control at the end.
  const srow = (icon, label, desc, control = "", { danger = false, hint = "" } = {}) =>
    `<div class="sr">${ic(icon, danger ? "danger" : "")}<div class="sr-t"><span class="lb">${label}</span>${desc ? `<span class="ds">${desc}${hint ? inf(hint) : ""}</span>` : ""}</div>${control}</div>`;
  // A section inside a tab, as HostsSection and RoutesSection draw theirs.
  const shead = (title, sub, action = "") => `<div class="sh"><div class="tt"><h3>${title}</h3><p>${sub}</p></div>${action}</div>`;
  const tsm = (head, rows, label) => `<table class="tsm" aria-label="${at(label)}"><thead><tr>${head.map((h) => `<th${h === "" ? ' class="r"' : ""}>${h}</th>`).join("")}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const acts = (...pairs) => `<span class="acts">${pairs.map(([icon, title, dis]) => `<button class="b${dis ? " dis" : ""}" title="${at(title)}" aria-label="${at(title)}"${dis ? " disabled" : ""}>${ic(icon)}</button>`).join("")}</span>`;
  const ownerCell = (o) => (o === "Personal" ? `<span class="who">${ic("person", "sm")}Personal</span>` : o === "Shared" ? `<span class="who">${ic("globe", "sm")}Shared</span>` : `<span class="who">${wsIcon()}${o}</span>`);
