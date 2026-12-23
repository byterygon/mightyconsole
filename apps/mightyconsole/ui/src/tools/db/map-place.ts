// The place of a table map's tab: the table, and which of its geometry columns.
import { i18n } from "@/i18n/i18n";
import type { TabPlace } from "../types";

export interface TableMapParams {
  schema: string;
  table: string;
  /** The table's first one when absent. */
  column?: string;
}

export function readTableMap(p: Record<string, unknown>): TableMapParams {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  return { schema: text(p["schema"]) || "public", table: text(p["table"]), ...(text(p["column"]) ? { column: text(p["column"]) } : {}) };
}

export const tableMapTitle = (params: Record<string, unknown>): string => i18n.t(($) => $.tableMap.tab, { ns: "db", name: readTableMap(params).table });

export const tableMapPlace = (params: TableMapParams): TabPlace => ({ kind: "db.map", params: { ...params }, title: tableMapTitle({ ...params }) });
