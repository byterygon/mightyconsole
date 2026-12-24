// What a new spec version changed, read for a person (DOC-30 §3.5, §3.17.6; mockup c-banner,
// c-log, c-compare): the server's `api.spec.changes` is sorted into the change log's three groups
// (breaking, other, added), each row with how many of my requests and the samples it touches, and
// an endpoint is written as an outline so two versions can be set side by side.
import type { ApiBreak, ApiChanges, ApiEndpoint, ApiEndpointDetail, ApiItemSummary, ApiParam, ApiParamRetyped, ApiSampleSummary } from "@/gen/api";
import { deref, obj, paramsOf, typeOf } from "./operation";

/** What one row of the change log says; the words are the screen's. */
export type Detail =
  | { kind: "removed" }
  | { kind: "added" }
  | { kind: "break"; brk: ApiBreak; retyped?: ApiParamRetyped }
  | { kind: "moved"; from: string; operationId: string }
  | { kind: "paramAdded"; param: ApiParam }
  | { kind: "paramRemoved"; param: ApiParam }
  | { kind: "paramRetyped"; retyped: ApiParamRetyped }
  | { kind: "body" }
  | { kind: "responses"; statuses: string[] }
  | { kind: "security" };

export interface LogRow {
  /** Unique within the log. */
  id: string;
  method: string;
  path: string;
  /** The endpoint key in the newer version (the older one for a removed endpoint). */
  key: string;
  detail: Detail;
  /** My requests and the samples saved against this endpoint. */
  requests: number;
  samples: number;
}

export interface Log {
  breaking: LogRow[];
  other: LogRow[];
  added: LogRow[];
}

const split = (key: string): [string, string] => {
  const at = key.indexOf(" ");
  return at < 0 ? ["", key] : [key.slice(0, at), key.slice(at + 1)];
};

/** The breaking changes of a version: a removed endpoint and each break of a changed one is one. */
export const breakingCount = (c: ApiChanges): number => c.removed.length + c.changed.reduce((n, e) => n + e.breaking.length, 0);

/** The change log of one version, each row with what it touches of mine. */
export function logOf(changes: ApiChanges, items: readonly ApiItemSummary[], samples: readonly ApiSampleSummary[]): Log {
  const touches = (...keys: string[]) => ({
    requests: items.filter((i) => i.kind === "request" && i.endpoint !== undefined && keys.includes(i.endpoint)).length,
    samples: samples.filter((s) => s.endpoint !== undefined && keys.includes(s.endpoint)).length,
  });
  const row = (key: string, detail: Detail, id: string, more: string[] = []): LogRow => {
    const [method, path] = split(key);
    return { id, method, path, key, detail, ...touches(key, ...more) };
  };
  const log: Log = { breaking: [], other: [], added: [] };
  for (const e of changes.removed) log.breaking.push(row(e.key, { kind: "removed" }, `removed ${e.key}`));
  for (const c of changes.changed) {
    c.breaking.forEach((brk, n) => {
      const retyped = brk.kind === "typeChanged" ? c.paramsRetyped.find((r) => `${r.in} ${r.name}` === brk.at) : undefined;
      log.breaking.push(row(c.key, { kind: "break", brk, ...(retyped ? { retyped } : {}) }, `break ${c.key} ${n}`));
    });
    const quiet = (a: string, name: string) => !c.breaking.some((b) => b.at === `${a} ${name}`);
    c.paramsAdded.filter((p) => quiet(p.in, p.name)).forEach((param) => log.other.push(row(c.key, { kind: "paramAdded", param }, `add ${c.key} ${param.in} ${param.name}`)));
    c.paramsRemoved.forEach((param) => log.other.push(row(c.key, { kind: "paramRemoved", param }, `drop ${c.key} ${param.in} ${param.name}`)));
    c.paramsRetyped.filter((r) => quiet(r.in, r.name)).forEach((retyped) => log.other.push(row(c.key, { kind: "paramRetyped", retyped }, `retype ${c.key} ${retyped.in} ${retyped.name}`)));
    if (c.body && !c.breaking.some((b) => b.kind === "requiredProperty" || b.kind === "typeChanged" || b.kind === "mediaTypeRemoved")) log.other.push(row(c.key, { kind: "body" }, `body ${c.key}`));
    if (c.responses.length > 0) log.other.push(row(c.key, { kind: "responses", statuses: c.responses }, `responses ${c.key}`));
    if (c.security && !c.breaking.some((b) => b.kind === "securityAdded")) log.other.push(row(c.key, { kind: "security" }, `security ${c.key}`));
  }
  for (const m of changes.moved) log.other.push(row(m.to.key, { kind: "moved", from: m.from, operationId: m.operationId }, `moved ${m.to.key}`, [m.from]));
  for (const e of changes.added) log.added.push(row(e.key, { kind: "added" }, `added ${e.key}`));
  return log;
}

/** The endpoints a person sees marked in the tree after a version: new, changed, moved. */
export function treeMarks(changes: ApiChanges | null): Map<string, "new" | "changed" | "moved"> {
  const marks = new Map<string, "new" | "changed" | "moved">();
  if (!changes) return marks;
  for (const e of changes.added) marks.set(e.key, "new");
  for (const c of changes.changed) marks.set(c.key, "changed");
  for (const m of changes.moved) marks.set(m.to.key, "moved");
  return marks;
}

export const endpointsOf = (changes: ApiChanges): ApiEndpoint[] => [...changes.added, ...changes.removed, ...changes.moved.map((m) => m.to)];

/** My requests that no longer fit as they did: the people read this on the log's first card. */
export function impactOf(items: readonly ApiItemSummary[]) {
  const requests = items.filter((i) => i.kind === "request");
  return {
    missing: requests.filter((i) => i.fit.marks.some((m) => m.kind === "new" && m.required)),
    notInSpec: requests.filter((i) => i.fit.match.state === "notInSpec"),
    moved: requests.filter((i) => i.fit.match.state === "moved"),
  };
}

// ---- An endpoint as an outline, for two versions side by side (mockup c-compare) -----------------

/** The properties of a schema as `name*  type` lines, nested ones indented; at most a few levels. */
function properties(schema: Record<string, unknown>, refs: Record<string, unknown>, depth: number, seen: string[]): string[] {
  const own = deref(schema, refs);
  const merged = Array.isArray(own["allOf"]) ? (own["allOf"] as unknown[]).map((s) => deref(s, refs)) : [own];
  const lines: string[] = [];
  for (const part of merged) {
    const required = Array.isArray(part["required"]) ? (part["required"] as unknown[]).map(String) : [];
    for (const [name, raw] of Object.entries(obj(part["properties"]))) {
      const ref = typeof obj(raw)["$ref"] === "string" ? String(obj(raw)["$ref"]) : "";
      const prop = deref(raw, refs);
      const items = prop["type"] === "array" ? deref(prop["items"], refs) : null;
      const nested = items ?? prop;
      const label = typeOf(prop["type"] === "array" && items ? { ...prop, type: `${typeOf(items)}[]`, format: undefined } : prop);
      const indent = "  ".repeat(depth);
      lines.push(`${indent}${name}${required.includes(name) ? "*" : ""}\t${ref ? ref.split("/").at(-1)! : label}`);
      if (depth < 2 && obj(nested)["properties"] !== undefined && !seen.includes(ref)) lines.push(...properties(nested, refs, depth + 1, [...seen, ref]));
    }
  }
  return lines;
}

/** An endpoint's inputs and answers as lines: the body's properties, then each kind of parameter, then the statuses. */
export function outlineOf(detail: Pick<ApiEndpointDetail, "operation" | "pathParameters" | "refs">): string[] {
  const out: string[] = [];
  const op = obj(detail.operation);
  const body = deref(op["requestBody"], detail.refs);
  for (const [media, content] of Object.entries(obj(body["content"]))) {
    const schema = obj(obj(content)["schema"]);
    const ref = typeof schema["$ref"] === "string" ? String(schema["$ref"]).split("/").at(-1)! : media;
    const lines = properties(schema, detail.refs, 1, []);
    if (lines.length > 0 || media) out.push(ref === media ? media : ref, ...lines, "");
  }
  for (const place of ["path", "query", "header", "cookie"] as const) {
    const params = paramsOf(detail).filter((p) => p.in === place);
    if (params.length > 0) out.push(place[0]!.toUpperCase() + place.slice(1), ...params.map((p) => `  ${p.name}${p.required ? "*" : ""}\t${p.type}`), "");
  }
  const responses = Object.entries(obj(op["responses"])).map(([status, r]) => `  ${status}\t${Object.keys(obj(deref(r, detail.refs)["content"])).join(", ")}`);
  if (responses.length > 0) out.push("Responses", ...responses);
  while (out.at(-1) === "") out.pop();
  return out;
}

// ---- Clean up (§3.17.4) ----

/** Not changed for this long. */
export const STALE_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;

export type Why = "notInSpec" | "stale";

/** My requests worth a look, and why; not in the spec wins over age. */
export function candidates(items: readonly ApiItemSummary[], now: number): { item: ApiItemSummary; why: Why }[] {
  return items.flatMap((item): { item: ApiItemSummary; why: Why }[] => {
    if (item.kind !== "request") return [];
    if (item.endpoint && item.fit.match.state === "notInSpec") return [{ item, why: "notInSpec" }];
    return now - item.updatedAt > STALE_DAYS * DAY ? [{ item, why: "stale" }] : [];
  });
}
