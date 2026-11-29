  // ---------- Helpers ----------
  const ic = (n, cls = "", filled = false) => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${n}${filled ? "-f" : ""}"/></svg>`;
  const mk = (id, cls = "") => { const t = byId(id); if (t.fl) return `<svg class="mk ${cls}" role="img" aria-label="${t.label}"><use href="#i-${t.fl}"/></svg>`; return `<svg class="mk ${cls}" data-hex="${t.hex}" role="img" aria-label="${t.label}"><use href="#m-${t.slug}"/></svg>`; };
  const kbd = (k) => `<span class="kbd">${k}</span>`;
  const bdg = (cls, txt, title = "") => `<span class="bdg ${cls}"${title ? ` title="${at(title)}"` : ""}>${txt}</span>`;
  const at = (s) => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const inf = (t) => `<span class="inf" title="${at(t)}" tabindex="0" aria-label="${at(t)}">${ic("info", "sm")}</span>`;
  const kind = (k) => (k === "idp" ? bdg("info", "IdP", "Identity-provider group: members come from the sign-in") : bdg("neu", "Local", "Local group: members are kept by Mightyconsole"));
  const av = (p, cls = "") => `<span class="av ${cls}" aria-hidden="true">${P[p].i}</span>`;
  const who = (p, you = "") => `<span class="who">${av(p)}<span>${P[p].n}${you === p ? ' <span class="muted">(you)</span>' : ""}</span></span>`;
  const dangerBtn = (label, dis = false) => `<button class="b${dis ? " dis" : ""}" style="background: var(--by-color-status-danger-solid); color: var(--by-color-status-danger-solid-fg); border-color: transparent"${dis ? " disabled" : ""}>${label}</button>`;
  const al = (cls, icon, head, text, acts = "") => `<div class="al ${cls}" role="${cls === "bad" ? "alert" : "status"}">${ic(icon)}<div class="at"><span class="ah">${head}</span>${text ? `<span class="ad">${text}</span>` : ""}${acts ? `<div class="aa">${acts}</div>` : ""}</div></div>`;
  const opt = (name, head, desc, { sel = false, dis = false, extra = "", hint = "" } = {}) =>
    `<div class="opt${sel ? " sel" : ""}${dis ? " dis" : ""}" role="radio" aria-checked="${sel}" aria-disabled="${dis}" data-radio="${name}"${hint ? ` data-hint="${at(hint)}"` : ""}><span class="rd"></span><span class="ot"><span class="oh">${head}${extra}</span><span class="od">${desc}</span></span></div>`;
  const field = (label, control, hint = "") => `<div class="field"><label>${label}</label>${control}${hint ? `<span class="hint">${hint}</span>` : ""}</div>`;
  const sel = (val, cls = "") => `<div class="in val ${cls}"><span class="t">${val}</span>${ic("chevron-down", "sm")}</div>`;

