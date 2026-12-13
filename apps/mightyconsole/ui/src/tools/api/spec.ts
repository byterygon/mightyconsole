// What an endpoint's body looks like in the spec (DOC-30 §3.17.3; mockup r-fill, r-form, r-checks):
// its schema for a media type, the examples the spec gives, an example made from the schema, and
// the schema as a self-contained document for the editor's checks. The spec's text is read as data.
import type { ApiEndpointDetail } from "@/gen/api";
import { deref, obj } from "./operation";

type Detail = Pick<ApiEndpointDetail, "operation" | "refs">;
type Schema = Record<string, unknown>;

/** The request body's content for one media type. */
function content(detail: Detail, mediaType: string): Record<string, unknown> {
  const body = deref(obj(detail.operation)["requestBody"], detail.refs);
  return obj(obj(body["content"])[mediaType]);
}

/** The schema of the body for `mediaType`, as the spec has it (a reference stays one). */
export function bodySchema(detail: Detail, mediaType: string): Schema | null {
  const schema = obj(content(detail, mediaType)["schema"]);
  return Object.keys(schema).length > 0 ? schema : null;
}

/** The schema and every reference it can reach as one document: `components` is filled from `refs`, so `#/components/...` resolves. */
export function schemaRoot(schema: Schema, refs: Record<string, unknown>): Schema {
  const components: Record<string, Record<string, unknown>> = {};
  for (const [ref, value] of Object.entries(refs)) {
    const parts = ref.replace(/^#\//, "").split("/");
    if (parts[0] !== "components" || parts.length < 3) continue;
    const kind = parts[1]!;
    (components[kind] ??= {})[parts.slice(2).join("/")] = value;
  }
  return { ...schema, components };
}

export interface Example {
  name: string;
  value: unknown;
}

/** The examples the spec gives for a body: `examples` by name, else `example`, else the schema's own. */
export function examplesOf(detail: Detail, mediaType: string): Example[] {
  const c = content(detail, mediaType);
  const named = Object.entries(obj(c["examples"])).flatMap(([name, e]): Example[] => {
    const v = deref(e, detail.refs);
    return "value" in v ? [{ name, value: v["value"] }] : [];
  });
  if (named.length > 0) return named;
  if (c["example"] !== undefined) return [{ name: "example", value: c["example"] }];
  const own = deref(c["schema"], detail.refs)["example"];
  return own !== undefined ? [{ name: "example", value: own }] : [];
}

const FORMATS: Record<string, string> = {
  uuid: "00000000-0000-4000-8000-000000000000",
  "date-time": "2026-01-01T00:00:00Z",
  date: "2026-01-01",
  email: "user@example.com",
  uri: "https://example.com",
  hostname: "example.com",
  ipv4: "192.0.2.1",
};

/** An example made from a schema: the schema's own `example` or `default`, the first enum value, else a plain value of the type. `mode` `required` leaves out the properties that are not required. */
export function exampleFromSchema(schema: unknown, refs: Record<string, unknown>, mode: "required" | "all", depth = 0, seen: string[] = []): unknown {
  const raw = obj(schema);
  const ref = typeof raw["$ref"] === "string" ? String(raw["$ref"]) : "";
  if (ref && seen.includes(ref)) return null;
  const s = deref(raw, refs);
  if (s["example"] !== undefined) return s["example"];
  if (s["default"] !== undefined) return s["default"];
  if (Array.isArray(s["enum"]) && s["enum"].length > 0) return s["enum"][0];
  if (depth > 6) return null;
  const next = ref ? [...seen, ref] : seen;
  const parts = Array.isArray(s["allOf"]) ? (s["allOf"] as unknown[]) : null;
  if (parts) {
    const merged: Record<string, unknown> = {};
    for (const p of parts) {
      const v = exampleFromSchema(p, refs, mode, depth + 1, next);
      if (typeof v === "object" && v !== null && !Array.isArray(v)) Object.assign(merged, v);
    }
    return merged;
  }
  const alternatives = (s["oneOf"] ?? s["anyOf"]) as unknown;
  if (Array.isArray(alternatives) && alternatives.length > 0) return exampleFromSchema(alternatives[0], refs, mode, depth + 1, next);
  const type = typeof s["type"] === "string" ? s["type"] : obj(s["properties"]) && Object.keys(obj(s["properties"])).length > 0 ? "object" : "";
  switch (type) {
    case "object": {
      const required = Array.isArray(s["required"]) ? (s["required"] as unknown[]).map(String) : [];
      const out: Record<string, unknown> = {};
      for (const [name, prop] of Object.entries(obj(s["properties"]))) if (mode === "all" || required.includes(name)) out[name] = exampleFromSchema(prop, refs, mode, depth + 1, next);
      return out;
    }
    case "array":
      return [exampleFromSchema(s["items"], refs, mode, depth + 1, next)];
    case "integer":
    case "number":
      return typeof s["minimum"] === "number" ? s["minimum"] : 0;
    case "boolean":
      return false;
    case "string":
      return FORMATS[typeof s["format"] === "string" ? s["format"] : ""] ?? "string";
    default:
      return null;
  }
}

/** The text of an example, as the editor shows it. */
export const textOf = (value: unknown): string => JSON.stringify(value, null, 2);

/** The operation's description and summary as plain text (§3.3: never rendered). */
export function describeOperation(detail: Pick<ApiEndpointDetail, "operation">): { summary: string; description: string } {
  const op = obj(detail.operation);
  return { summary: typeof op["summary"] === "string" ? op["summary"] : "", description: typeof op["description"] === "string" ? op["description"] : "" };
}

/** The statuses an operation answers with, each with its media types. */
export function responsesOf(detail: Detail): { status: string; description: string; mediaTypes: string[] }[] {
  return Object.entries(obj(obj(detail.operation)["responses"])).map(([status, r]) => {
    const resp = deref(r, detail.refs);
    return { status, description: typeof resp["description"] === "string" ? resp["description"] : "", mediaTypes: Object.keys(obj(resp["content"])) };
  });
}
