// A request's rows as text, both ways (TSK-396; mockup api-request p-params, p-bulk): the URL and the
// query params are one thing, and params and headers can be edited as lines of `name: value`.
import type { ApiItemDraft, ApiParamValue } from "@/gen/api";
import type { SpecParam } from "./operation";

export interface Row {
  name: string;
  value: string;
  off?: boolean;
}

type Spec = readonly Pick<SpecParam, "in" | "name">[] | null;
type Params = Pick<ApiItemDraft, "params">;

const knows = (spec: Spec, p: Pick<ApiParamValue, "in" | "name">) => spec?.some((s) => s.in === p.in && s.name === p.name) ?? false;

/** Whether a send takes this param, as the server decides it (send.rs `build_request`). */
export const isSent = (p: ApiParamValue, spec: Spec) => !p.off && (spec === null || p.sendAnyway || knows(spec, p));

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    // A lone % is text.
    return s;
  }
};
// Only what would end the part is written encoded: the rest stays readable, `{{variables}}` too.
const inPath = (s: string) => s.replace(/[%/?#]/g, encodeURIComponent);
const inQuery = (s: string) => s.replace(/[%&#+]/g, encodeURIComponent);

/** The path and query as the URL field shows them; an empty path param stays `{name}`. */
export function urlOf(path: string, d: Params, spec: Spec): string {
  const filled = spec === null ? path : path.replace(/\{([^}]+)\}/g, (all, name: string) => inPath(d.params.find((p) => p.in === "path" && p.name === name)?.value ?? "") || all);
  const query = d.params.filter((p) => p.in === "query" && p.name !== "" && isSent(p, spec));
  return `${filled}${query.length > 0 ? `?${query.map((p) => `${inQuery(p.name).replace(/=/g, "%3D")}=${inQuery(p.value)}`).join("&")}` : ""}`;
}

/** The path params `head` gives an endpoint's `template`; null when it is not that path. */
function pathValues(template: string, head: string): Row[] | null {
  const names: string[] = [];
  const pattern = template
    .split(/(\{[^}]+\})/)
    .map((part) => (/^\{.+\}$/.test(part) ? (names.push(part.slice(1, -1)), "([^/]*)") : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))
    .join("");
  const found = new RegExp(`^${pattern}$`).exec(head);
  return found && names.map((name, i) => ({ name, value: found[i + 1] === `{${name}}` ? "" : decode(found[i + 1]!) }));
}

/**
 * The draft after its URL was typed. Rows that are off, and those the URL does not show, stay. The
 * path of an endpoint is the spec's (`template`): only its params change, and another path is null.
 */
export function withUrl<D extends ApiItemDraft>(d: D, text: string, template: string, spec: Spec): D | null {
  const at = text.indexOf("?");
  const head = at < 0 ? text : text.slice(0, at);
  let params = d.params;
  if (spec !== null) {
    const values = pathValues(template, head);
    if (!values) return null;
    params = [...values.filter((v) => v.value !== "").map((v) => ({ in: "path" as const, ...v, sendAnyway: false })), ...params.filter((p) => p.in !== "path" || !values.some((v) => v.name === p.name))];
  }
  const typed = at < 0 ? [] : text.slice(at + 1).split("&").filter(Boolean);
  const taken = new Set<string>();
  const row = (pair: string, was?: ApiParamValue): ApiParamValue => {
    const eq = pair.indexOf("=");
    const read = (s: string) => decode(s.replace(/\+/g, " "));
    const name = read(eq < 0 ? pair : pair.slice(0, eq));
    // The spec's row holds one value: a second of its name is a row of my own.
    const mine = spec !== null && (!knows(spec, { in: "query", name }) || taken.has(name) || (was?.name === name && was.sendAnyway));
    if (!mine) taken.add(name);
    return { in: "query", name, value: eq < 0 ? "" : read(pair.slice(eq + 1)), sendAnyway: mine };
  };
  const next: ApiParamValue[] = [];
  for (const p of params) {
    if (p.in !== "query" || p.name === "" || !isSent(p, spec)) next.push(p);
    else if (typed.length > 0) next.push(row(typed.shift()!, p));
  }
  next.push(...typed.map((pair) => row(pair)));
  return { ...d, ...(spec === null ? { path: head } : {}), params: spec === null ? next : next.filter((p) => !(p.in === "query" && p.off && !p.sendAnyway && taken.has(p.name))) };
}

/** Rows as lines, `name: value`; one that is off starts with `#`. */
export const linesOf = (rows: readonly Row[]): string =>
  rows
    .filter((r) => r.name !== "" || r.value !== "")
    // shortcut: a value of several lines (only an import has one) becomes one line; quote it when that is needed.
    .map((r) => `${r.off ? "# " : ""}${r.name}: ${r.value.replace(/\r?\n/g, " ")}`)
    .join("\n");

/** The rows of a text: a name ends at the first `: `, else at the first `:`. */
export const rowsOf = (text: string): Row[] =>
  text
    .split(/\r?\n/)
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const off = /^\s*#/.test(line);
      const rest = off ? line.replace(/^\s*#\s*/, "") : line.trimStart();
      const spaced = rest.indexOf(": ");
      const at = spaced >= 0 ? spaced : rest.indexOf(":");
      return { name: (at < 0 ? rest : rest.slice(0, at)).trim(), value: at < 0 ? "" : rest.slice(at + 1).replace(/^ /, ""), ...(off ? { off } : {}) };
    });

/** The params of an endpoint's request from its text: a name keeps its place, else takes the spec's, else is a query param of my own. */
export function paramsOfRows(rows: readonly Row[], d: Params, spec: NonNullable<Spec>): ApiParamValue[] {
  const left = [...d.params];
  const free = [...spec];
  return rows.map(({ name, value, off }) => {
    const was = left.findIndex((p) => p.name === name);
    const old = was >= 0 ? left.splice(was, 1)[0] : undefined;
    const known = free.findIndex((s) => s.name === name && (!old || s.in === old.in));
    const from = known >= 0 ? free.splice(known, 1)[0] : undefined;
    const at = old?.in ?? from?.in ?? "query";
    const sendAnyway = from ? (old?.sendAnyway ?? false) : !off || (old?.sendAnyway ?? true);
    // A path param is always sent: the URL needs it.
    return { in: at, name, value, sendAnyway, ...(off && at !== "path" ? { off } : {}) };
  });
}

/** Without the rows nothing was typed in: a send and a save take only named ones. */
export const withoutBlank = <D extends ApiItemDraft>(d: D): D => {
  const typed = (r: Row) => r.name !== "" || r.value !== "";
  return { ...d, params: d.params.filter(typed), headers: d.headers.filter(typed) };
};
