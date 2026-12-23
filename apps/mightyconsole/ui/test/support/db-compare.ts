// What `db.compare` answers for two models, as server/src/tools/db/compare.rs works it out.
import type { DbChange, DbComparison, DbDifference, DbObjectKind, DbSchemaModel, DbTableModel } from "@/gen/api";

export function comparison(from: DbSchemaModel, to: DbSchemaModel): DbComparison {
  const differences: DbDifference[] = [];
  const names = (a: readonly { name: string }[], b: readonly { name: string }[]) => [...new Set([...a, ...b].map((x) => x.name))].sort();
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const own = (m: DbSchemaModel, t: DbTableModel) => {
    const ref = (r: { schema: string; name: string }) => JSON.stringify([r.schema === m.schema ? null : r.schema, r.name]);
    return [t.kind, t.partitionOf && ref(t.partitionOf), t.partitionBound, t.partitionKey, t.inherits.map(ref).sort()];
  };
  for (const table of names(from.tables, to.tables)) {
    const [a, b] = [from, to].map((m) => m.tables.find((t) => t.name === table));
    const add = (change: DbChange, kind: DbObjectKind, name: string) => differences.push({ change, kind, table, name });
    if (!a || !b) {
      add(a ? "removed" : "added", "table", table);
      continue;
    }
    if (!same(own(from, a), own(to, b))) add("changed", "table", table);
    const each = <T extends { name: string }>(kind: DbObjectKind, x: readonly T[], y: readonly T[], value: (v: T) => unknown) => {
      for (const name of names(x, y)) {
        const [p, r] = [x, y].map((list) => list.find((v) => v.name === name));
        if (!p || !r) add(p ? "removed" : "added", kind, name);
        else if (!same(value(p), value(r))) add("changed", kind, name);
      }
    };
    each("column", a.columns, b.columns, (c) => [c.typeName, c.nullable, c.clause]);
    each("constraint", a.constraints, b.constraints, (c) => [c.kind, c.definition]);
    each("index", a.indexes, b.indexes, (i) => [i.unique, i.definition]);
  }
  return { from, to, differences };
}
