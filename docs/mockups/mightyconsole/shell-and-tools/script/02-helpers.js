  // ---------- Helpers ----------
  const ic = (n, cls = "", filled = false) => `<svg class="i ${cls}" aria-hidden="true"><use href="#i-${n}${filled ? "-f" : ""}"/></svg>`;
  // Docker and Kafka keep Fluent icons until their owners approve a logo (Open question 45 e).
  const mk = (id, cls = "") => { const t = byId(id); if (t.fl) return `<svg class="mk ${cls}" role="img" aria-label="${t.label}"><use href="#i-${t.fl}"/></svg>`; return `<svg class="mk ${cls}" data-hex="${t.hex}" role="img" aria-label="${t.label}"><use href="#m-${t.slug}"/></svg>`; };
  const kbd = (k) => `<span class="kbd">${k}</span>`;
  const bdg = (cls, txt) => `<span class="bdg ${cls}">${txt}</span>`;
  const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

