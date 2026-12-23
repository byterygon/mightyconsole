// The place of a schema comparison's tab: its two sides, and how the result is shown.
import type { DbCompareSource } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import type { TabPlace } from "../types";
import { handleOf } from "./state";

/** A side as the tab keeps it: by profile, because a live handle ends with its connection. */
export type CompareSide = { kind: "live"; profileId: string; schema: string } | { kind: "snapshot"; id: string };
export type CompareView = "list" | "diagram" | "ddl";

export interface CompareParams {
  /** The schema it was opened from: the one Save snapshot saves. */
  schema: string;
  from?: CompareSide;
  to?: CompareSide;
  view?: CompareView;
}

function readSide(v: unknown): CompareSide | undefined {
  const s = (v ?? {}) as Record<string, unknown>;
  if (s["kind"] === "live" && typeof s["profileId"] === "string" && typeof s["schema"] === "string") return { kind: "live", profileId: s["profileId"], schema: s["schema"] };
  if (s["kind"] === "snapshot" && typeof s["id"] === "string") return { kind: "snapshot", id: s["id"] };
  return undefined;
}

export function readCompare(p: Record<string, unknown>): CompareParams {
  const [from, to] = [readSide(p["from"]), readSide(p["to"])];
  return {
    schema: typeof p["schema"] === "string" ? p["schema"] : "public",
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    view: p["view"] === "diagram" || p["view"] === "ddl" ? p["view"] : "list",
  };
}

export const compareTitle = (params: Record<string, unknown>): string => i18n.t(($) => $.compare.tab, { ns: "db", name: readCompare(params).schema });

export function comparePlace(params: CompareParams): TabPlace {
  return { kind: "db.compare", params: { ...params }, title: compareTitle({ ...params }) };
}

/** A side as a value of the Select. */
export const sideKey = (s: CompareSide): string => JSON.stringify(s.kind === "live" ? [s.profileId, s.schema] : [s.id]);
export function sideOf(key: string): CompareSide {
  const [id, schema] = JSON.parse(key) as [string, string?];
  return schema === undefined ? { kind: "snapshot", id } : { kind: "live", profileId: id, schema };
}

/** What the server is asked for; `null` while the side's connection is closed. */
export function sourceOf(s: CompareSide): DbCompareSource | null {
  if (s.kind === "snapshot") return s;
  const connId = handleOf(s.profileId);
  return connId === undefined ? null : { kind: "live", connId, schema: s.schema };
}
