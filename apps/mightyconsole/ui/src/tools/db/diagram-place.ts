// The place of an ER diagram's tab: which tables, and how they are shown.
import { i18n } from "@/i18n/i18n";
import type { TabPlace } from "../types";

/** The most tables one diagram draws (DOC-19 OQ 10); above, the person picks some. */
export const MAX_TABLES = 150;

export interface DiagramParams {
  schema: string;
  /** One table and those up to `depth` keys away. */
  table?: string;
  depth?: 1 | 2;
  /** Only these tables. */
  tables?: string[];
  direction?: "LR" | "TB";
  columns?: "all" | "keys";
  view?: "diagram" | "list";
}

export function readParams(p: Record<string, unknown>): DiagramParams {
  const text = (v: unknown) => (typeof v === "string" ? v : undefined);
  const tables = Array.isArray(p["tables"]) ? p["tables"].filter((x): x is string => typeof x === "string") : [];
  const table = text(p["table"]);
  return {
    schema: text(p["schema"]) ?? "public",
    ...(tables.length > 0 ? { tables: tables.slice(0, MAX_TABLES) } : table !== undefined ? { table, depth: p["depth"] === 2 ? 2 : 1 } : {}),
    direction: p["direction"] === "TB" ? "TB" : "LR",
    columns: p["columns"] === "keys" ? "keys" : "all",
    view: p["view"] === "list" ? "list" : "diagram",
  };
}

export function diagramTitle(params: Record<string, unknown>): string {
  const p = readParams(params);
  return i18n.t(($) => $.diagram.tab, { ns: "db", name: p.table ?? p.schema });
}

/** The diagram's tab of a schema, or of a table and its neighbours. */
export function diagramPlace(params: DiagramParams): TabPlace {
  return { kind: "db.diagram", params: { ...params }, title: diagramTitle({ ...params }) };
}
