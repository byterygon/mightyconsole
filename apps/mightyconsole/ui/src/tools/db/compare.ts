// What the comparison's list and diagram show of `db.compare`'s answer (DOC-19 §3.3).
import type { DbChange, DbComparison, DbConstraintModel, DbDifference, DbSchemaModel, DbTableModel } from "@/gen/api";
import { buildEr, type ErModel, type ErPart, partOf, tableId } from "./er";
import { MAX_TABLES } from "./diagram-place";

/** What a table is, beside its columns: `PARTITION OF log FOR VALUES …`. */
function tableWords(m: DbSchemaModel, t: DbTableModel): string {
  const name = (r: { schema: string; name: string }) => (r.schema === m.schema ? r.name : `${r.schema}.${r.name}`);
  return [
    t.kind,
    t.partitionOf ? `PARTITION OF ${name(t.partitionOf)} ${t.partitionBound ?? ""}`.trim() : "",
    t.partitionKey ? `PARTITION BY ${t.partitionKey}` : "",
    t.inherits.length > 0 ? `INHERITS (${t.inherits.map(name).join(", ")})` : "",
  ]
    .filter((x) => x !== "")
    .join(" · ");
}

/** The thing that differs as one side has it, in PostgreSQL's words; `null` when it has none. */
export function definitionOf(m: DbSchemaModel, d: DbDifference): string | null {
  const t = m.tables.find((x) => x.name === d.table);
  if (!t) return null;
  if (d.kind === "table") return tableWords(m, t);
  if (d.kind === "constraint") return t.constraints.find((x) => x.name === d.name)?.definition ?? null;
  if (d.kind === "index") {
    const i = t.indexes.find((x) => x.name === d.name);
    return i ? `${i.unique ? "UNIQUE " : ""}${i.definition}` : null;
  }
  const c = t.columns.find((x) => x.name === d.name);
  return c ? [c.typeName, c.clause, c.nullable ? "" : "NOT NULL"].filter(Boolean).join(" ") : null;
}

export interface CompareDiagram {
  model: ErModel;
  part: ErPart;
  /** By table id. */
  tables: Map<string, DbChange>;
  /** By table id, then column. */
  columns: Map<string, Map<string, DbChange>>;
  /** By relation id. */
  relations: Map<string, DbChange>;
  /** Only the tables that differ are drawn: all of them are more than a diagram shows. */
  onlyChanged: boolean;
  /** Differences of tables the diagram has not (views, partitions). */
  notDrawn: number;
}

/** Both sides on one diagram: To's tables, with what only From has beside them. */
export function compareDiagram(c: DbComparison): CompareDiagram {
  const schema = c.to.schema;
  // The same table of the other schema is the same card.
  const moved = (k: DbConstraintModel): DbConstraintModel => (k.references?.schema === c.from.schema ? { ...k, references: { ...k.references, schema } } : k);
  const from = new Map(c.from.tables.map((t) => [t.name, { ...t, constraints: t.constraints.map(moved) }]));
  const both = c.to.tables.map((t): DbTableModel => {
    const old = from.get(t.name);
    if (!old) return t;
    from.delete(t.name);
    return {
      ...t,
      columns: [...t.columns, ...old.columns.filter((x) => !t.columns.some((y) => y.name === x.name))],
      constraints: [...t.constraints, ...old.constraints.filter((x) => x.kind === "foreignKey" && !t.constraints.some((y) => y.name === x.name))],
    };
  });
  const model = buildEr({ schema, tables: [...both, ...from.values()], referencedBy: [] });

  const tables = new Map<string, DbChange>();
  const columns = new Map<string, Map<string, DbChange>>();
  const relations = new Map<string, DbChange>();
  for (const d of c.differences) {
    const id = tableId(schema, d.table);
    if (d.kind === "table") tables.set(id, d.change);
    else if (!tables.has(id)) tables.set(id, "changed");
    if (d.kind === "column") columns.set(id, (columns.get(id) ?? new Map<string, DbChange>()).set(d.name, d.change));
    if (d.kind === "constraint") relations.set(JSON.stringify([id, d.name]), d.change);
  }
  for (const r of model.relations) {
    const own = tables.get(r.source);
    if (own === "added" || own === "removed") relations.set(r.id, own);
  }
  const onlyChanged = model.tables.filter((t) => !t.outside).length > MAX_TABLES;
  const part = partOf(model, { depth: 1, tables: onlyChanged ? model.tables.filter((t) => !t.outside && tables.has(t.id)).map((t) => t.name) : undefined });
  const drawn = new Set(model.tables.map((t) => t.id));
  return { model, part, tables, columns, relations, onlyChanged, notDrawn: c.differences.filter((d) => !drawn.has(tableId(schema, d.table))).length };
}
