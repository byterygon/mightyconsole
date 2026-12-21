// The schema browser under an open Databases connection (DOC-33 §2; mockup s-tree): a first row
// with when the schema was read, its auto refresh (Off by default, OQ 18) and Refresh; then the
// schemas, each with Tables and Views and their counts, and a table's columns with their type,
// read when the table opens. Enter on a table opens a query tab with a SELECT of it, as DBee did.
import { useTranslation } from "react-i18next";
import { AutoRefreshControl, useAutoRefresh } from "@/app/auto-refresh";
import { describeError } from "@/app/messages";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import type { DbTableInfo } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { ArrowClockwise, ColumnTriple, Eye, Folder, List, Subtract } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ResourceNode } from "../types";
import { columnsKey, loadColumns, refresh, treeOf } from "./state";

const t = i18n.t;

/** The node ids under a profile; the tabs map back to them (`nodeOfTab`). */
export const node = {
  refresh: (p: string) => `${p}/refresh`,
  schema: (p: string, s: string) => `${p}/s/${s}`,
  tables: (p: string, s: string) => `${p}/s/${s}/tables`,
  views: (p: string, s: string) => `${p}/s/${s}/views`,
  table: (p: string, s: string, name: string) => `${p}/t/${s}/${name}`,
};

/** `"name"`, quoted as PostgreSQL reads an identifier. */
export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

/** A query tab with a SELECT of a table or view (DBee's Enter on a table). */
export function openTable(schema: string, table: string): NonNullable<ResourceNode["open"]> {
  return { kind: "db.query", params: { table: `${schema}.${table}`, sql: `SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(table)} LIMIT 1000;` }, title: table };
}

const count = (n: number) => <span className="text-caption-1 text-fg-muted">{n}</span>;

/** The tree's first row: when it was read, the auto refresh and Refresh. */
function SchemaRefresh({ connId }: { connId: string }) {
  const { t: td } = useTranslation("db");
  const tree = treeOf(connId);
  const auto = useAutoRefresh({ kind: "db.schema", defaultMs: 0, active: true, enabled: tree.schemas !== undefined, data: tree.readAt, run: () => refresh(connId, true), note: describeError });
  return (
    <span className="flex items-center gap-inline-xs" data-testid="db-schema-refresh">
      <AutoRefreshControl auto={auto} />
      <IconButton
        tabIndex={-1}
        size="small"
        appearance="subtle"
        aria-label={td(($) => $.tree.refresh)}
        title={td(($) => $.tree.refresh)}
        onClick={(e) => {
          e.stopPropagation();
          void refresh(connId);
        }}
      >
        <Icon icon={ArrowClockwise} />
      </IconButton>
    </span>
  );
}

function tableNode(p: string, connId: string, info: DbTableInfo, schema: string): ResourceNode {
  const key = columnsKey(schema, info.name);
  const cols = treeOf(connId).columns.get(key);
  const out: ResourceNode = {
    id: node.table(p, schema, info.name),
    label: info.name,
    keywords: `${schema}.${info.name}`,
    icon: <Icon icon={info.kind === "table" ? List : Eye} />,
    open: openTable(schema, info.name),
    hasChildren: true,
    load: () => loadColumns(connId, schema, info.name),
  };
  if (cols?.loading) out.loading = true;
  if (cols?.error) out.error = cols.error;
  if (cols?.items) {
    out.children = cols.items.map((c) => ({
      id: `${out.id}/${c.name}`,
      label: c.name,
      icon: <Icon icon={Subtract} />,
      meta: (
        <span className="max-w-1/2 truncate font-mono text-caption-1 text-fg-subtle" title={c.nullable ? t(($) => $.tree.nullable, { ns: "db", type: c.typeName }) : t(($) => $.tree.notNull, { ns: "db", type: c.typeName })}>
          {c.typeName}
        </span>
      ),
    }));
  }
  return out;
}

export function dbTree(p: ProfileRecord, connId: string): readonly ResourceNode[] {
  const tree = treeOf(connId);
  // Once read, the row is its control (when, the interval, Refresh), which needs the pane's width; "Schema" is kept for the filter.
  const refreshRow: ResourceNode = { id: node.refresh(p.id), label: "", keywords: t(($) => $.tree.schema, { ns: "db" }), meta: <SchemaRefresh connId={connId} /> };
  if (!tree.schemas) {
    const reading: ResourceNode = { ...refreshRow, label: t(($) => $.tree.schema, { ns: "db" }), icon: <Icon icon={ArrowClockwise} />, hasChildren: true };
    return [tree.error ? { ...reading, error: tree.error } : { ...reading, loading: true, expanded: true }];
  }
  return [
    refreshRow,
    ...tree.schemas.map((s): ResourceNode => {
      const all = tree.tables.get(s)?.items ?? [];
      const tables = all.filter((x) => x.kind === "table" || x.kind === "partitioned table");
      const views = all.filter((x) => !tables.includes(x));
      const group = (id: string, label: string, icon: typeof Folder, items: DbTableInfo[], none: string): ResourceNode => ({
        id,
        label,
        icon: <Icon icon={icon} />,
        meta: count(items.length),
        children: items.length > 0 ? items.map((x) => tableNode(p.id, connId, x, s)) : [{ id: `${id}/none`, label: none }],
      });
      return {
        id: node.schema(p.id, s),
        label: s,
        icon: <Icon icon={Folder} />,
        meta: count(all.length),
        children: [group(node.tables(p.id, s), t(($) => $.tree.tables, { ns: "db" }), ColumnTriple, tables, t(($) => $.tree.noTables, { ns: "db", schema: s })), ...(views.length > 0 ? [group(node.views(p.id, s), t(($) => $.tree.views, { ns: "db" }), Eye, views, "")] : [])],
      };
    }),
  ];
}

/** The tree node a tab opened from a table names. */
export function lineageOf(p: ProfileRecord, params: Record<string, unknown>): readonly string[] {
  const table = typeof params["table"] === "string" ? params["table"] : null;
  if (!table) return [];
  const dot = table.indexOf(".");
  const s = table.slice(0, dot);
  const name = table.slice(dot + 1);
  return [node.schema(p.id, s), node.tables(p.id, s), node.table(p.id, s, name)];
}
