// Reading an endpoint's operation (api.spec.endpoint): its parameters, with the path item's own
// merged in and internal references resolved from `refs` (DOC-30 §3.5). The spec's text is shown,
// never run.
import type { ApiEndpointDetail, ApiParamIn } from "@/gen/api";

export interface SpecParam {
  in: ApiParamIn;
  name: string;
  required: boolean;
  /** `string`, `integer · int64`, `enum a, b`: what the Type column shows. */
  type: string;
  description: string;
  deprecated: boolean;
}

const IN: readonly string[] = ["path", "query", "header", "cookie"];
export const obj = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export function deref(v: unknown, refs: Record<string, unknown>): Record<string, unknown> {
  let o = obj(v);
  // A chain of references, at most a few deep; a loop or a missing one gives what is there.
  for (let i = 0; i < 8 && typeof o["$ref"] === "string" && o["$ref"] in refs; i++) o = obj(refs[o["$ref"] as string]);
  return o;
}

export function typeOf(schema: Record<string, unknown>): string {
  if (Array.isArray(schema["enum"])) return `enum ${(schema["enum"] as unknown[]).map(String).join(", ")}`;
  const type = typeof schema["type"] === "string" ? (schema["type"] as string) : "";
  const format = typeof schema["format"] === "string" ? (schema["format"] as string) : "";
  return [type, format].filter(Boolean).join(" · ") || "—";
}

/** The parameters of an operation: the operation's own win over the path item's of the same name and place. */
export function paramsOf(detail: Pick<ApiEndpointDetail, "operation" | "pathParameters" | "refs">): SpecParam[] {
  const list = (v: unknown) => (Array.isArray(v) ? v.map((p) => deref(p, detail.refs)) : []);
  const byKey = new Map<string, Record<string, unknown>>();
  for (const p of [...list(detail.pathParameters), ...list(obj(detail.operation)["parameters"])]) {
    if (typeof p["name"] !== "string" || !IN.includes(String(p["in"]))) continue;
    byKey.set(`${String(p["in"])} ${p["name"]}`, p);
  }
  return [...byKey.values()]
    .map((p) => ({
      in: p["in"] as ApiParamIn,
      name: p["name"] as string,
      required: p["in"] === "path" || p["required"] === true,
      type: typeOf(deref(p["schema"], detail.refs)),
      description: typeof p["description"] === "string" ? p["description"] : "",
      deprecated: p["deprecated"] === true,
    }))
    .sort((a, b) => IN.indexOf(a.in) - IN.indexOf(b.in));
}

/** The operation's summary, or nothing. */
export const summaryOf = (detail: Pick<ApiEndpointDetail, "operation">): string => {
  const s = obj(detail.operation)["summary"];
  return typeof s === "string" ? s : "";
};

/** The media types the operation's request body takes, as the spec lists them. */
export const bodyTypesOf = (detail: Pick<ApiEndpointDetail, "operation" | "refs">): string[] => Object.keys(obj(deref(obj(detail.operation)["requestBody"], detail.refs)["content"]));
