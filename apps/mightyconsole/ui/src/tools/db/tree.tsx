// The schema browser under an open Databases connection (DOC-33 §2; mockup s-tree): a first row
// with when the schema was read, its auto refresh (Off by default, OQ 18) and Refresh; then the
// schemas, each with Tables and Views and their counts, and a table's columns with their type,
// read when the table opens. Enter on a table opens a query tab with a SELECT of it, as DBee did.
import { useTranslation } from "react-i18next";
import { AutoRefreshControl } from "@/app/auto-refresh";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import type { DbColumnInfo, DbTableInfo } from "@/gen/api";
import { formatFor } from "@/i18n/format";
import { formatLocaleOf, i18n } from "@/i18n/i18n";
import { ArrowClockwise, ColumnTriple, ErrorCircle, Eye, Flash, Folder, Key, Link, List, Subtract } from "@/lib/icons";
import type { ProfileRecord } from "@/profiles/record";
import type { ResourceAction, ResourceNode } from "../types";
import { comparePlace, type CompareSide } from "./compare-place";
import { diagramPlace } from "./diagram-place";
import { tableMapPlace } from "./map-place";
import { perfPlace, perfTitle } from "./perf";
import { quoteIdent } from "./sql";
import { autoOf, columnsKey, loadColumns, refresh, snapshotOf, treeOf } from "./state";

const t = i18n.t;

const showDiagram = (schema: string, table?: string): ResourceAction => ({
  label: t(($) => $.diagram.showDiagram, { ns: "db" }),
  run: ({ openTab }) => openTab(diagramPlace({ schema, ...(table !== undefined ? { table } : {}) })),
});

/** A schema's Compare schemas… and Save snapshot; a saved one is shown as From, against the schema now. */
const compareActions = (profileId: string, connId: string, schema: string): ResourceAction[] => {
  const to: CompareSide = { kind: "live", profileId, schema };
  return [
    { label: t(($) => $.compare.open, { ns: "db" }), run: ({ openTab }) => openTab(comparePlace({ schema, to })) },
    {
      label: t(($) => $.snapshots.save, { ns: "db" }),
      run: async ({ openTab }) => {
        const saved = await snapshotOf(connId, schema);
        if (saved) openTab(comparePlace({ schema, from: { kind: "snapshot", id: saved.id }, to }));
      },
    },
  ];
};

/** The node ids under a profile; the tabs map back to them (`nodeOfTab`). */
export const node = {
  refresh: (p: string) => `${p}/refresh`,
  performance: (p: string) => `${p}/performance`,
  schema: (p: string, s: string) => `${p}/s/${s}`,
  tables: (p: string, s: string) => `${p}/s/${s}/tables`,
  views: (p: string, s: string) => `${p}/s/${s}/views`,
  table: (p: string, s: string, name: string) => `${p}/t/${s}/${name}`,
};

/** The statement a table opens with. */
export const tableSelect = (schema: string, table: string) => `SELECT * FROM ${quoteIdent(schema)}.${quoteIdent(table)} LIMIT 1000;`;

/** A query tab with a SELECT of a table or view (DBee's Enter on a table). */
export function openTable(schema: string, table: string): NonNullable<ResourceNode["open"]> {
  return { kind: "db.query", params: { table: `${schema}.${table}`, fromSchema: schema, sql: tableSelect(schema, table) }, title: table };
}

const count = (n: number) => <span className="text-caption-1 text-fg-muted">{n}</span>;

/** PostgreSQL's estimate of a table's rows, rounded ("1.2M"), with "About n rows" as its title (OQ 26). */
const estimate = (n: number) => {
  const f = formatFor(formatLocaleOf(i18n.resolvedLanguage));
  return (
    <span className="text-caption-1 text-fg-muted" title={t(($) => $.tree.about, { ns: "db", count: n, n: f.count(n) })}>
      {f.number(n, { notation: "compact", maximumFractionDigits: 1 })}
    </span>
  );
};

/** What a column's key marks say: its icon is only drawn. */
const keysOf = (c: DbColumnInfo): string[] => [
  ...(c.primaryKey ? [t(($) => $.tree.primaryKey, { ns: "db" })] : []),
  ...(c.references ? [t(($) => $.tree.references, { ns: "db", table: `${c.references.schema}.${c.references.name}` })] : []),
];

/** The tree's first row: when it was read, the auto refresh and Refresh. */
function SchemaRefresh({ connId }: { connId: string }) {
  const { t: td } = useTranslation("db");
  const auto = autoOf(connId);
  return (
    <span className="flex items-center gap-inline-xs" data-testid="db-schema-refresh">
      <AutoRefreshControl auto={auto} compact />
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

/**
 * PostgreSQL's short names for the long SQL names its catalogue gives (as the mockup draws them:
 * timestamptz, char(3)); the whole name stays in the title. A long one is cut before the column's name (OQ 70).
 */
export function shortType(name: string): string {
  return name
    .replace(/^timestamp(\(\d+\))? with time zone$/, "timestamptz$1")
    .replace(/^timestamp(\(\d+\))? without time zone$/, "timestamp$1")
    .replace(/^time(\(\d+\))? with time zone$/, "timetz$1")
    .replace(/^time(\(\d+\))? without time zone$/, "time$1")
    .replace(/^character varying\b/, "varchar")
    .replace(/^bit varying\b/, "varbit")
    .replace(/^character\b/, "char")
    .replace(/^double precision\b/, "float8");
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
    retry: () => loadColumns(connId, schema, info.name, true),
  };
  // Views have no keys to draw.
  const drawn = info.kind === "table" || info.kind === "partitioned table";
  const actions: ResourceAction[] = [
    ...(drawn ? [showDiagram(schema, info.name)] : []),
    ...(treeOf(connId).shapes?.has(key) ? [{ label: t(($) => $.tableMap.open, { ns: "db" }), run: ({ openTab }) => openTab(tableMapPlace({ schema, table: info.name })) } satisfies ResourceAction] : []),
  ];
  if (actions.length > 0) out.actions = actions;
  if (info.rows !== undefined) out.meta = estimate(info.rows);
  if (cols?.loading) out.loading = true;
  if (cols?.error) out.error = cols.error;
  if (cols?.items) {
    out.children = cols.items.map((c) => {
      const keys = keysOf(c);
      return {
        id: `${out.id}/${c.name}`,
        label: c.name,
        icon: <Icon icon={c.primaryKey ? Key : c.references ? Link : Subtract} />,
        metaShrinks: true,
        meta: (
          <span className="font-mono text-caption-1 text-fg-subtle" title={[c.nullable ? t(($) => $.tree.nullable, { ns: "db", type: c.typeName }) : t(($) => $.tree.notNull, { ns: "db", type: c.typeName }), ...keys].join(" · ")}>
            {shortType(c.typeName)}
            {keys.length > 0 ? <span className="sr-only"> {keys.join(", ")}</span> : null}
          </span>
        ),
      };
    });
  }
  return out;
}

export function dbTree(p: ProfileRecord, connId: string): readonly ResourceNode[] {
  const tree = treeOf(connId);
  // Once read, the row is its control (when, the interval, Refresh), which needs the pane's width; "Schema" is kept for the filter.
  const refreshRow: ResourceNode = { id: node.refresh(p.id), label: "", keywords: t(($) => $.tree.schema, { ns: "db" }), meta: <SchemaRefresh connId={connId} /> };
  if (!tree.schemas) {
    const reading: ResourceNode = { ...refreshRow, label: t(($) => $.tree.schema, { ns: "db" }), icon: <Icon icon={ArrowClockwise} />, hasChildren: true, retry: () => void refresh(connId) };
    return [tree.error ? { ...reading, error: tree.error } : { ...reading, loading: true, expanded: true }];
  }
  return [
    refreshRow,
    { id: node.performance(p.id), label: perfTitle(), icon: <Icon icon={Flash} />, open: perfPlace() },
    ...tree.schemas.map((s): ResourceNode => {
      const failed = tree.tables.get(s);
      if (failed?.error && !failed.items) return { id: node.schema(p.id, s), label: s, icon: <Icon icon={Folder} />, hasChildren: true, error: failed.error, retry: () => void refresh(connId) };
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
        meta: failed?.error ? (
          <span className="flex items-center gap-inline-xs" title={failed.error}>
            <Icon icon={ErrorCircle} size="xs" tone="danger" /> {count(all.length)}
          </span>
        ) : (
          count(all.length)
        ),
        actions: [showDiagram(s), ...compareActions(p.id, connId, s)],
        children: [
          // The tables of an earlier read stay, under the word that they are.
          ...(failed?.error ? [{ id: `${node.schema(p.id, s)}/stale`, label: t(($) => $.tree.stale, { ns: "db", error: failed.error }), icon: <Icon icon={ErrorCircle} tone="danger" />, actions: [{ label: t(($) => $.tree.refresh, { ns: "db" }), run: () => refresh(connId) }] }] : []),
          group(node.tables(p.id, s), t(($) => $.tree.tables, { ns: "db" }), ColumnTriple, tables, t(($) => $.tree.noTables, { ns: "db", schema: s })), ...(views.length > 0 ? [group(node.views(p.id, s), t(($) => $.tree.views, { ns: "db" }), Eye, views, "")] : []),
        ],
      };
    }),
  ];
}

/** The tree node a tab names: a query tab's table, a map's, a diagram's schema or table. */
export function lineageOf(p: ProfileRecord, params: Record<string, unknown>): readonly string[] {
  const schema = params["schema"];
  if (typeof schema === "string") return [node.schema(p.id, schema), ...(typeof params["table"] === "string" ? [node.tables(p.id, schema), node.table(p.id, schema, params["table"])] : [])];
  const table = typeof params["table"] === "string" ? params["table"] : null;
  if (!table) return [];
  const dot = table.indexOf(".");
  const s = table.slice(0, dot);
  const name = table.slice(dot + 1);
  return [node.schema(p.id, s), node.tables(p.id, s), node.table(p.id, s, name)];
}
