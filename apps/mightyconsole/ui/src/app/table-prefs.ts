// What a list table keeps for a person (TSK-218): the column widths, in this browser, and the sort,
// in the tab's params under `sort`, per table, so a reload and Back and Forward keep it.
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { type TableSort, type TableSortValue, sortRows, tableSortProps } from "@/components/ui/table";
import type { TabProps } from "@/tools/types";
import { readOwn, writeOwn } from "./browser-data";

const widthsKey = (id: string) => `columns.${id}`;

function keptWidths(id: string): number[] | undefined {
  try {
    const value: unknown = JSON.parse(readOwn(widthsKey(id)) ?? "null");
    return Array.isArray(value) && value.every((w) => typeof w === "number" && w > 0) ? (value as number[]) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A Table's resize props. `id` names the table and its column set: a table whose columns change
 * also takes the id as its `key`.
 */
export function columnWidths(id: string) {
  return {
    resizable: true,
    columnWidths: keptWidths(id),
    onColumnWidthsChange: (widths: readonly number[]) => writeOwn(widthsKey(id), JSON.stringify(widths)),
  };
}

const sortsOf = (params: Record<string, unknown>) => (typeof params["sort"] === "object" && params["sort"] !== null ? (params["sort"] as Record<string, Partial<TableSort>>) : {});

/** The kept sort, unless its column is gone: `values` has none for it. A table with no values at all is sorted by its server. */
function sortOf(params: Record<string, unknown>, table: string, values: object): TableSort | undefined {
  const kept = sortsOf(params)[table];
  if (typeof kept?.column === "string" && Object.keys(values).length > 0 && !Object.hasOwn(values, kept.column)) return undefined;
  return typeof kept?.column === "string" && (kept.direction === "ascending" || kept.direction === "descending") ? { column: kept.column, direction: kept.direction } : undefined;
}

/** The tab a sort is kept in: a screen's props, or what it hands a panel of its own. */
export interface SortTab {
  tab: TabProps["tab"];
  navigate?: TabProps["navigate"] | undefined;
}

const NO_PARAMS: Record<string, unknown> = {};

/**
 * The sort of the tab's table `table`, by what `values` reads from a row: `head(column)` goes on a
 * TableHead, `rows(list)` is the list in that order (or as it came). A group or a tree level is
 * sorted by calling `rows` on its own rows.
 */
export function useTableSort<R>(place: SortTab | null, table: string, values: Record<string, (row: R) => TableSortValue>) {
  const { i18n } = useTranslation();
  // A table in a dialog has no tab (null): its sort lasts while the table is shown.
  const params = place?.tab.params ?? NO_PARAMS;
  const fromTab = sortOf(params, table, values);
  const [sort, setSort] = useState(fromTab);
  // The tab moved (Back, Forward): its kept sort. Without a shell (a screen in a test) it stays here.
  useEffect(() => setSort(fromTab), [fromTab?.column, fromTab?.direction]);
  const change = (next: TableSort | undefined) => {
    setSort(next);
    if (!place) return;
    const { tab, navigate } = place;
    const { sort: _, ...rest } = params;
    const { [table]: __, ...others } = sortsOf(params);
    const all = next ? { ...others, [table]: next } : others;
    navigate?.({ kind: tab.kind, params: Object.keys(all).length > 0 ? { ...rest, sort: all } : rest, title: tab.title }, { replace: true });
  };
  const by = sort ? values[sort.column] : undefined;
  return {
    /** What the person chose, for a table its server sorts. */
    sort,
    /** Sorts from outside the heads (a server-sorted table's own controls). */
    set: change,
    /** Rows are in the person's order, not their own. */
    active: by !== undefined,
    /** Changes when `rows` would order differently, for a memo over them. */
    order: by ? `${sort!.column} ${sort!.direction} ${i18n.language}` : "",
    head: (column: string) => tableSortProps(sort, column, change),
    rows: <T extends R>(list: T[]): T[] => (sort && by ? sortRows(list, by, sort.direction, i18n.language) : list),
  };
}
