  // ---------- TSK-410: parts for sign-in methods, variables, vaults and certificates ----------
  const A2 = (page, o) => G(page, o);
  const big = (html) => html.replace('class="qs', 'class="qs big');
  const vt = (s) => at(s).replace(/\{\{[^}]+\}\}/g, (m) => `<span class="vtok">${m}</span>`);
  const BE = "bearerAuth", OA = "corporate-login", HK = "partner-hawk", IDP = "login.example.org";
  const VREF = "{{vault:corp/secret/data/payments#password}}";
  const section = (title, sum = "", body = "") => `<div class="sec2"><div class="h">${ic(body ? "chevron-down" : "chevron-right", "sm")}<span>${title}</span>${!body && sum ? `<span class="v">${sum}</span>` : ""}</div>${body}</div>`;
  const two = (...x) => `<div class="au-2">${x.join("")}</div>`;
  const secretIn = (set = true) => input(set ? "••••••••••••" : "", "mono", t("Not set"));
  const src = (icon, text, cls = "") => `<span class="src ${cls}">${ic(icon)}${text}</span>`;
  const notSet = () => `<span class="src danger-t">${ic("error-circle")}${t("Not set")}</span>`;
  const more = () => ibt("more-horizontal", t("More"));

  // The Auth tab: the method, whose value a send uses, then its secret parts. Settings are in a sheet.
  const method = (label, whose, pop = "") => `<div class="au-top"><div class="field"><label>${t("Method")}</label><div class="anchor">${sel(label, pop ? "focus" : "")}${pop}</div></div><div class="au-line">${whose}</div></div>`;
  const parts2 = (rows) => `<table class="tsm au-t" aria-label="${t("Secrets of this method")}"><colgroup><col style="width: 24%"><col style="width: 38%"><col><col style="width: 176px"></colgroup><thead><tr><th>${t("Secret")}</th><th>${t("Mine")}</th><th>${t("The API's")}</th><th></th></tr></thead><tbody>${rows.map(([n, m, a, set]) => `<tr><td>${n}</td><td>${m}</td><td class="muted">${a}</td><td class="a">${btn("", set ? t("Replace…") : t("Set my own…"), "sm")}${set ? more() : ""}</td></tr>`).join("")}</tbody></table>`;
  const certRow = (mine = false) => `<div class="au-line"><b>${t("Client certificate")}</b><span class="x muted">${mine ? t("Mine: CN=carol.diaz, ends {d}", { d: "2027-06-30" }) : t("The API's, for api.staging.example.org")}</span>${btn("", mine ? t("Replace…") : t("Use my own…"), "sm")}${mine ? more() : ""}</div>`;
  const usesMine = () => src("person", t("Uses my value in {e}", { e: t("staging") }), "over");
  const usesApi = () => src("box", t("Uses the API's value in {e}", { e: t("staging") }));
  const auth = (inner, res = resNone(), o = {}) => A2(big(screen({}, o.b ?? {}, req2("Auth", inner), res)), o);
  const drw = (title, body, foot, sub) => drawer(title, body, foot, sub).replace("drw md", "drw");
  const formFoot = (go = t("Save"), left = "") => `${left}<span class="flex"></span>${btn("", t("Cancel"))}${btn("", go, "primary")}`;
  const notSent = (inner) => res2("Body", inner, { code: t("Not sent"), tone: "bad", ms: "", size: "", tests: "", lines: 0 });
  const grpT = (l) => `<div class="mh">${l}</div>`;
  const tok = (rows, one = false) => `<dl class="au-tok${one ? " one" : ""}">${rows.map(([k, v]) => `<dt>${k}</dt><dd title="${at(v.replace(/<[^>]+>/g, ""))}">${v}</dd>`).join("")}</dl>`;
  const oaMethod = (whose) => method(`${OA} · OAuth 2`, whose);

  // Variables: one table of all that a request can use, whoever set it.
  const FROMS = { sec: ["lock-closed", "My secret"], mine: ["person", "Mine"], minee: ["person", "Mine, every environment"], base: ["branch-fork", "Shared, from dev"], req: ["document", "This request"], fold: ["folder", "Folder Checkout flow"], sh: ["box", "Shared"], api: ["book-open", "Shared, every environment"], all: ["apps", "Mine, all my APIs"], over: ["person", "Mine, over shared"] };
  const vrow = (n, v, ty, from, o = {}) => `<tr><td class="nm" title="${at(n)}">${n}</td><td class="v"><div class="cell${o.focus ? " focus" : ""}${o.bad ? " bad" : ""}" title="${at(v)}">${vt(v)}${o.focus ? '<span class="caret"></span>' : ""}</div>${o.bad ? `<div class="err">${o.bad}</div>` : ""}</td><td>${o.new ? sel(t(ty)) : t(ty)}</td><td${o.menu ? ' class="anchor" style="overflow: visible"' : ""}>${o.menu ?? ""}${from === "no" ? notSet() : o.new ? sel(t(FROMS[from][1])) : src(FROMS[from][0], t(FROMS[from][1]), from === "over" ? "over" : "")}</td><td class="a" style="width: 42px">${more()}</td></tr>`;
  const vtab = (rows, { q = "", from = "All" } = {}) => `<div class="tbar"><div class="in" style="flex: 1; min-width: 0">${ic("search")}<span class="t">${q || t("Search names and values")}</span></div>${sel(`${t("From")}: ${t(from)}`)}${btn("arrow-import", t("Import…"), "subtle")}${btn("add", t("Add"))}</div><table class="kvt au-v" aria-label="${t("Variables")}" style="table-layout: fixed"><colgroup><col style="width: 20%"><col style="width: 34%"><col style="width: 110px"><col><col style="width: 42px"></colgroup><thead><tr><th>${t("Name")}</th><th>${t("Value")}</th><th>${t("Type")}</th><th>${t("From")}</th><th></th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
  const V = () => [vrow("accountId", "acc_31F9", "Text", "over"), vrow("cardToken", "•••", "Text", "sec"), vrow("dbPassword", VREF, "Text", "sec"), vrow("limits", '{"max":500,"currency":"EUR"}', "JSON", "req"), vrow("currency", "EUR", "Text", "fold"), vrow("tenant", "acme-test", "Text", "base"), vrow("retries", "3", "Number", "api"), vrow("me", "carol.diaz@example.org", "Text", "all")];
  const vars = (inner, res = resNone(), o = {}) => A2(big(screen({}, o.b ?? {}, req2("Variables", inner), res)), o);

  // Settings is a page in a tab of its own (§4.1): the list of sections, then the section.
  const settings = (on, inner, overlay = "") => `<div class="mc" data-frame lang="${LANG}">${titleArea([{ title: "Card payment, 10 EUR", env: "staging" }, { title: t("Settings"), icon: "settings", sel: true }], "carol")}<div class="m-body">${rail()}${content(`<div class="ste"><nav aria-label="${t("Settings sections")}">${[["options", "Appearance"], ["flash", "Live views"], ["person", "Profiles"], ["globe", "Network"], ["database", "Databases"], ["key", "Vaults"], ["window", "This browser"]].map(([i, l]) => `<span class="${l === on ? "on" : ""}">${ic(i)}${t(l)}</span>`).join("")}</nav><div class="pg"><h2>${t(on)}</h2>${inner}</div></div>`)}</div>${statusBar("carol")}${overlay}</div>`;

