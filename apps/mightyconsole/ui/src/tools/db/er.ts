// The ER diagram's model (DOC-19 §3.1): `db.relations`' answer as tables and the foreign keys
// between them, the part of it a tab shows, and each table's card in px. Tables only: views have
// no keys, and a partition repeats its parent's.
import type { DbRelations } from "@/gen/api";
import { shortType } from "./tree";

/** The most tables drawn that only a key leads to (other schemas'). */
export const MAX_OUTSIDE = 50;
/** The most columns on a card; keys stay past it. */
export const MAX_ROWS = 40;

export interface ErColumn {
  name: string;
  /** PostgreSQL's short name of the type. */
  type: string;
  nullable: boolean;
  pk: boolean;
  /** What a foreign key's column references: `customers.id`. */
  references: string[];
}

export interface ErTable {
  id: string;
  schema: string;
  name: string;
  /** Not one of the schema's tables that were read: a key leads to it, its columns are not known. */
  outside: boolean;
  columns: ErColumn[];
  primaryKey: string[];
}

/** A foreign key, from the table that has it to the table it references. */
export interface ErRelation {
  id: string;
  source: string;
  target: string;
  columns: string[];
  toColumns: string[];
  /** The foreign key's columns are unique: at most one row each. */
  one: boolean;
}

export interface ErModel {
  schema: string;
  /** The schema's tables by name, then the ones outside. */
  tables: ErTable[];
  relations: ErRelation[];
}

/** Any name can hold a dot, so the id is not `schema.name`. */
export const tableId = (schema: string, name: string): string => JSON.stringify([schema, name]);

/** As the diagram names a table: with its schema when it is not the diagram's. */
export const tableLabel = (t: ErTable, schema: string): string => (t.schema === schema ? t.name : `${t.schema}.${t.name}`);

export function buildEr(r: DbRelations): ErModel {
  const tables = new Map<string, ErTable>();
  const relations: ErRelation[] = [];
  const drawn = r.tables.filter((t) => (t.kind === "table" || t.kind === "partitioned table") && !t.partitionOf);
  for (const t of drawn) {
    const primaryKey = t.constraints.find((c) => c.kind === "primaryKey")?.columns ?? [];
    tables.set(tableId(r.schema, t.name), {
      id: tableId(r.schema, t.name),
      schema: r.schema,
      name: t.name,
      outside: false,
      primaryKey,
      columns: t.columns.map((c) => ({ name: c.name, type: shortType(c.typeName), nullable: c.nullable, pk: primaryKey.includes(c.name), references: [] })),
    });
  }
  const outside = (schema: string, name: string): string => {
    const id = tableId(schema, name);
    if (!tables.has(id)) tables.set(id, { id, schema, name, outside: true, primaryKey: [], columns: [] });
    return id;
  };
  for (const t of drawn) {
    const from = tables.get(tableId(r.schema, t.name))!;
    const unique = [
      ...t.constraints.filter((c) => c.kind === "primaryKey" || c.kind === "unique").map((c) => c.columns),
      // A unique index over plain columns says the same; one with a WHERE or an expression does not.
      ...t.indexes.flatMap((i) => {
        const list = i.unique ? /^btree \(([^()]*)\)$/.exec(i.definition)?.[1] : undefined;
        return list === undefined ? [] : [list.split(", ").map((x) => x.replace(/^"(.*)"$/, "$1").replace(/""/g, '"'))];
      }),
    ];
    for (const c of t.constraints) {
      if (c.kind !== "foreignKey" || !c.references) continue;
      const to = c.references;
      const target = outside(to.schema, to.table);
      relations.push({ id: JSON.stringify([from.id, c.name]), source: from.id, target, columns: c.columns, toColumns: to.columns, one: unique.some((u) => u.length > 0 && u.every((x) => c.columns.includes(x))) });
      const label = tableLabel(tables.get(target)!, r.schema);
      c.columns.forEach((name, i) => from.columns.find((x) => x.name === name)?.references.push(`${label}.${to.columns[i] ?? ""}`));
    }
  }
  for (const k of r.referencedBy) {
    const target = tableId(r.schema, k.toTable);
    if (!tables.has(target)) continue;
    const source = outside(k.schema, k.table);
    // The answer has no unique constraints of that table: many, as a foreign key is unless it is unique.
    relations.push({ id: JSON.stringify([source, k.name]), source, target, columns: k.columns, toColumns: k.toColumns, one: false });
  }
  return { schema: r.schema, tables: [...tables.values()], relations };
}

/** What of the schema a tab shows: all of it, one table and those up to `depth` keys away, or picked tables. */
export interface ErScope {
  table?: string | undefined;
  depth: 1 | 2;
  tables?: readonly string[] | undefined;
}

export interface ErPart {
  tables: ErTable[];
  relations: ErRelation[];
  /** Tables of other schemas left out over `MAX_OUTSIDE`. */
  left: number;
}

export function partOf(model: ErModel, scope: ErScope): ErPart {
  let ids: Set<string>;
  if (scope.tables) ids = new Set(scope.tables.map((n) => tableId(model.schema, n)));
  else if (scope.table !== undefined) {
    ids = new Set([tableId(model.schema, scope.table)]);
    for (let d = 0; d < scope.depth; d++) {
      const reached = new Set(ids);
      for (const r of model.relations) {
        if (ids.has(r.source)) reached.add(r.target);
        if (ids.has(r.target)) reached.add(r.source);
      }
      ids = reached;
    }
  } else ids = new Set(model.tables.map((t) => t.id));
  const chosen = model.tables.filter((t) => ids.has(t.id));
  const others = chosen.filter((t) => t.outside);
  const tables = [...chosen.filter((t) => !t.outside), ...others.slice(0, MAX_OUTSIDE)];
  const shown = new Set(tables.map((t) => t.id));
  return { tables, relations: model.relations.filter((r) => shown.has(r.source) && shown.has(r.target)), left: Math.max(0, others.length - MAX_OUTSIDE) };
}

/** A card's measures, px at zoom 1. */
export const CARD = { minWidth: 180, maxWidth: 320, head: 30, row: 22, border: 1 } as const;

export interface ErCard {
  table: ErTable;
  /** The table's name, with its schema when it is another one. */
  title: string;
  rows: ErColumn[];
  /** Columns not on the card. */
  more: number;
  width: number;
  height: number;
}

/** Sized from the names' lengths, not measured: the layout runs before anything is drawn. `marked` (a comparison's changed columns) are always on the card, which leaves room for the mark. */
export function cardOf(table: ErTable, schema: string, columns: "all" | "keys", marked?: ReadonlySet<string>): ErCard {
  const isKey = (c: ErColumn) => c.pk || c.references.length > 0;
  const rows = table.columns.filter((c, i) => isKey(c) || marked?.has(c.name) || (columns === "all" && i < MAX_ROWS));
  const more = table.columns.length - rows.length;
  const title = tableLabel(table, schema);
  const widest = Math.max(title.length * 7.6 + 48, ...rows.map((c) => c.name.length * 6.4 + c.type.length * 7.2 + (c.nullable ? 34 : 0) + 56));
  const width = Math.round(Math.min(CARD.maxWidth, Math.max(CARD.minWidth, widest + (marked ? 72 : 0))));
  return { table, title, rows, more, width, height: CARD.head + (rows.length + (more > 0 ? 1 : 0)) * CARD.row + 2 * CARD.border };
}

/** The middle of the row a key's edge meets: the key's first column, the last row when the card does not show it, the header without rows. */
export function rowY(card: ErCard, column: string | undefined): number {
  const i = card.rows.findIndex((c) => c.name === column);
  if (i >= 0) return CARD.border + CARD.head + (i + 0.5) * CARD.row;
  return card.more > 0 ? card.height - CARD.row / 2 : CARD.head / 2;
}
