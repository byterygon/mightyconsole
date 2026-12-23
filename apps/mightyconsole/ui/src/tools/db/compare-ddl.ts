// The DDL that turns a comparison's `from` into its `to` (DOC-19 §3.3, DOC-33 OQ 43): text to read
// and copy, never run by Mightyconsole. Types, defaults, constraints and indexes are the
// definitions the server's catalogue printed; only the statements around them are written here.
//
// The catalogue prints names of the compared schema bare, so the text sets `search_path` to From's
// schema. The order: links to parents, foreign keys, constraints and indexes, tables, columns go;
// then sequences, tables, columns, constraints and indexes, foreign keys, links come. A partition or an inheriting
// table takes its parent's column changes and drops with the parent's (parents first), and gets
// its constraints and indexes before the parent, which then adopts them with their own names.
import type { DbColumnModel, DbComparison, DbConstraintModel, DbIndexModel, DbSchemaModel, DbTableModel, DbTableRef } from "@/gen/api";
import { quoteIdent as q } from "./sql";

export interface Ddl {
  text: string;
  /** Statements that remove something, or convert values in a way that can lose some. */
  destructive: number;
  /** Their 1-based lines. */
  destructiveLines: number[];
  /** Differences the text only names, in a comment. */
  notGenerated: number;
}

/** The model has one schema, so such a table is not seen. ONLY leaves it the column. */
const OTHER_SCHEMAS = "tables of other schemas that inherit from this one lose the column too";

/** A line break in a name would end the comment and become SQL. */
const word = (text: string) => text.replace(/[\r\n]+/g, " ");

type OwnTable = DbTableModel & { kind: "table" | "partitioned table" };
const isTable = (t: DbTableModel | undefined): t is OwnTable => t?.kind === "table" || t?.kind === "partitioned table";

interface Clause {
  collate: string;
  kind: "none" | "default" | "identity" | "generated";
  text: string;
}

/** What follows a column's type, in its parts. */
function clauseOf(c: DbColumnModel): Clause {
  const [, collate = "", text = ""] = /^(COLLATE (?:"(?:[^"]|"")*"|[^".\s]+)\.(?:"(?:[^"]|"")*"|[^"\s]+))? ?([^]*)$/.exec(c.clause ?? "") ?? [];
  return { collate, text, kind: text === "" ? "none" : text.startsWith("DEFAULT ") ? "default" : /^GENERATED (ALWAYS|BY DEFAULT) AS IDENTITY$/.test(text) ? "identity" : "generated" };
}

const typeOf = (c: DbColumnModel) => `${c.typeName}${clauseOf(c).collate ? ` ${clauseOf(c).collate}` : ""}`;

/** Whether an expression or a definition names the column (more often than it really does, never less). */
function mentions(sql: string, column: string): boolean {
  const name = column.replace(/"/g, '""').replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(^|[^\\w$])${name}($|[^\\w$])`).test(sql);
}

const literal = (text: string) => `'${text.replace(/'/g, "''")}'`;

// ---- Types, by the names format_type prints ----
const BUILT_IN =
  /^(smallint|integer|bigint|numeric|real|double precision|money|boolean|text|character( varying)?|"char"|name|bit( varying)?|bytea|date|time(stamp)? with(out)? time zone|interval( .*)?|uuid|jsonb?|xml|inet|cidr|macaddr8?|point|line|lseg|box|path|polygon|circle|tsvector|tsquery|pg_lsn|oid|reg[a-z]+|(int4|int8|num|ts|tstz|date)(multi)?range)$/;
/** Without its length and array brackets. */
const bareType = (type: string) => type.replace(/(\[\])+$/, "").replace(/ ?\([\d,-]+\)/, "");
/** An enum, a domain, an extension's type: the model does not say which. */
const isOwnType = (type: string) => !BUILT_IN.test(bareType(type));
const isString = (type: string) => /^(text|character( varying)?|"char"|name)$/.test(bareType(type));

/** Whether each value either stays what it is or stops the statement; a type not known here may lose some. */
function keepsValues(from: string, to: string): boolean {
  const array = /(\[\])+$/;
  if (array.test(from) && array.test(to)) return keepsValues(from.replace(array, ""), to.replace(array, ""));
  if (from === to || to === "text" || to === "character varying") return true;
  // Without USING a value that is too long is an error.
  if (/^(character|bit)\b.*\(/.test(to)) return true;
  const numbers = ["smallint", "integer", "bigint"];
  if (numbers.includes(from)) return numbers.indexOf(to) > numbers.indexOf(from) || /^numeric\b/.test(to) || (to === "double precision" && from !== "bigint");
  if (from === "real") return to === "double precision";
  const digits = (type: string) => /^numeric(?:\((\d+),(-?\d+)\))?$/.exec(type);
  const [a, b] = [digits(from), digits(to)];
  if (a && b) return b[2] === undefined || (a[2] !== undefined && Number(b[2]) >= Number(a[2]));
  const time = (type: string) => /^(time(?:stamp)?)(?:\((\d)\))?( with.*)$/.exec(type);
  const [x, y] = [time(from), time(to)];
  if (x && y) return x[1] === y[1] && x[3] === y[3] && Number(y[2] ?? 6) >= Number(x[2] ?? 6);
  return from === "date" && to === "timestamp without time zone";
}

/** The sequences a default takes its values from, as the catalogue printed them. */
const sequencesOf = (c: DbColumnModel): string[] =>
  [...(c.clause ?? "").matchAll(/nextval\('((?:[^']|'')+)'::regclass\)/g)].map((m) => m[1]!.replace(/''/g, "'")).filter((name) => /^(?:"(?:[^"]|"")+"|[a-z_][a-z0-9_]*)(?:\.(?:"(?:[^"]|"")+"|[a-z_][a-z0-9_]*))?$/.test(name));

/** `from` and `to`: what was compared, in words, for the comments. */
export function compareDdl(c: DbComparison, names: { from: string; to: string }): Ddl {
  const from = new Map(c.from.tables.map((t) => [t.name, t]));
  const to = new Map(c.to.tables.map((t) => [t.name, t]));
  const own = (name: string) => `${q(c.from.schema)}.${q(name)}`;
  const differs = new Set(c.differences.map((d) => JSON.stringify([d.kind, d.table, d.name])));
  const lines: string[] = [];
  const destructiveLines: number[] = [];
  let destructive = 0;
  const emit = (sql: string, note?: string) => {
    lines.push(...`${sql};${note ? ` -- ${note}` : ""}`.split("\n"));
  };
  const drop = (sql: string, why?: string) => {
    const first = lines.length + 1;
    emit(sql, why ? `DESTRUCTIVE: ${why}` : "DESTRUCTIVE");
    destructive += 1;
    for (let n = first; n <= lines.length; n += 1) destructiveLines.push(n);
  };
  const notes: string[] = [];
  const leave = (what: string) => notes.push(`-- NOT GENERATED: ${word(what)}`);

  // ---- Which tables ----
  const kept: string[] = [];
  const added = c.to.tables.filter((t) => isTable(t) && !from.has(t.name));
  const removed = c.from.tables.filter((t) => isTable(t) && !to.has(t.name));
  const other = new Map<string, string>();
  for (const name of new Set(c.differences.map((d) => d.table))) {
    const [a, b] = [from.get(name), to.get(name)];
    const kind = [a, b].find((t) => t !== undefined && !isTable(t))?.kind;
    if (kind !== undefined) other.set(name, kind);
  }
  for (const [name, kind] of other) leave(`${kind} ${q(name)} ${!to.has(name) ? "is only in From" : !from.has(name) ? "is only in To" : "differs"}`);
  const column = (t: DbTableModel | undefined, name: string) => t?.columns.find((x) => x.name === name);
  const again = new Set<string>();
  for (const [name, a] of from) {
    const b = to.get(name);
    if (!isTable(a) || !isTable(b)) continue;
    if (a.kind !== b.kind || a.partitionKey !== b.partitionKey) leave(`${own(name)} is partitioned another way: it has to be created again and its rows moved; none of its changes are here`);
    else if (a.columns.some((x) => mentions(a.partitionKey ?? "", x.name) && typeOf(column(b, x.name) ?? x) !== typeOf(x))) leave(`${own(name)} has another type for a column of its partition key: it has to be created again and its rows moved; none of its changes are here`);
    else {
      kept.push(name);
      continue;
    }
    again.add(name);
  }
  // A partition takes its columns from its parent, so it waits with it.
  const waits = (name: string): boolean => {
    const parent = from.get(name)?.partitionOf;
    return again.has(name) || (parent?.schema === c.from.schema && to.get(name)?.partitionOf?.name === parent.name && waits(parent.name));
  };
  for (const name of kept.filter(waits)) {
    kept.splice(kept.indexOf(name), 1);
    if (c.differences.some((d) => d.table === name)) leave(`${own(name)} is a partition of such a table: none of its changes are here`);
  }

  // ---- Parents: of a partition, or by INHERITS ----
  const parentKey = (m: DbSchemaModel, r: DbTableRef) => JSON.stringify([r.schema === m.schema ? null : r.schema, r.name]);
  const parentName = (m: DbSchemaModel, r: DbTableRef) => (r.schema === m.schema ? own(r.name) : `${q(r.schema)}.${q(r.name)}`);
  const parentsOf = (t: DbTableModel) => (t.partitionOf ? [t.partitionOf] : t.inherits);
  /** A parent link both sides have: the parent's changes reach the table by it. */
  const sameLink = (name: string, m: DbSchemaModel, r: DbTableRef): boolean => {
    const [a, b] = [from.get(name), to.get(name)];
    const has = (side: DbSchemaModel, t: DbTableModel | undefined) => t !== undefined && parentsOf(t).some((p) => parentKey(side, p) === parentKey(m, r));
    return has(c.from, a) && has(c.to, b) && !a!.partitionOf === !b!.partitionOf && a!.partitionBound === b!.partitionBound;
  };
  const keptSet = new Set(kept);
  const linkedParents = (name: string): string[] => parentsOf(to.get(name)!).filter((r) => r.schema === c.to.schema && keptSet.has(r.name) && sameLink(name, c.to, r)).map((r) => r.name);
  const depths = (m: DbSchemaModel, tables: Map<string, DbTableModel>) => {
    const known = new Map<string, number>();
    const depth = (name: string): number => {
      const now = known.get(name);
      if (now !== undefined) return now;
      known.set(name, 0);
      const t = tables.get(name);
      const above = t ? parentsOf(t).filter((r) => r.schema === m.schema).map((r) => depth(r.name) + 1) : [];
      const out = Math.max(0, ...above);
      known.set(name, out);
      return out;
    };
    return depth;
  };
  const fromDepth = depths(c.from, from);
  const toDepth = depths(c.to, to);
  const parentsFirst = (list: readonly string[], depth: (n: string) => number) => [...list].sort((a, b) => depth(a) - depth(b));
  const childrenFirst = (list: readonly string[], depth: (n: string) => number) => [...list].sort((a, b) => depth(b) - depth(a));

  // ---- Columns: what stays, what has to be dropped and added again ----
  const retyped = (table: string): Set<string> => {
    const both = keptSet.has(table) ? from.get(table)!.columns.map((a) => [a, column(to.get(table), a.name)] as const) : [];
    return new Set(both.filter(([a, b]) => b && typeOf(a) !== typeOf(b)).map(([a]) => a.name));
  };
  const replaced = new Map(
    kept.map((table) => {
      const types = retyped(table);
      const list = from.get(table)!.columns.filter((a) => {
        const b = column(to.get(table), a.name);
        if (!b) return false;
        const [x, y] = [clauseOf(a), clauseOf(b)];
        if (y.kind === "generated") return x.text !== y.text || types.has(a.name) || [...types].some((name) => mentions(y.text, name));
        return x.kind === "generated" && !x.text.endsWith(" STORED");
      });
      return [table, new Set(list.map((a) => a.name))] as const;
    }),
  );

  // ---- Constraints and indexes: what goes, what comes, what only has another name ----
  interface Part {
    table: string;
    name: string;
    constraint?: DbConstraintModel;
    index?: DbIndexModel;
  }
  const partsOf = (t: DbTableModel): Part[] => [...t.constraints.map((x) => ({ table: t.name, name: x.name, constraint: x })), ...t.indexes.map((x) => ({ table: t.name, name: x.name, index: x }))];
  const isFk = (p: Part) => p.constraint?.kind === "foreignKey";
  const kindOf = (p: Part) => (p.constraint ? "constraint" : "index");
  const idOf = (p: Part) => JSON.stringify([kindOf(p), p.table, p.name]);
  const sameButName = (a: Part, b: Part) => (a.constraint ? b.constraint?.kind === a.constraint.kind && b.constraint.definition === a.constraint.definition : b.index?.unique === a.index!.unique && b.index.definition === a.index!.definition);
  const going = new Map<string, Part>();
  const coming = new Map<string, Part>();
  const renames: [Part, Part][] = [];
  const putBack = (table: string, p: Part) => {
    going.set(idOf(p), p);
    const b = partsOf(to.get(table)!).find((x) => idOf(x) === idOf(p));
    if (b) coming.set(idOf(b), b);
  };
  const lostKey = new Set(removed.map((t) => t.name));
  const usesReplaced = (p: Part) => [...(replaced.get(p.table) ?? [])].some((name) => p.constraint?.columns.includes(name) || mentions((p.constraint ?? p.index)!.definition, name));
  const touchedFk = (p: Part): boolean => {
    const ref = p.constraint!.references;
    const target = ref && ref.schema === c.from.schema ? ref.table : null;
    const types = retyped(p.table);
    return p.constraint!.columns.some((x) => types.has(x)) || (target !== null && (lostKey.has(target) || ref!.columns.some((x) => retyped(target).has(x))));
  };
  for (const table of kept) {
    const before = partsOf(from.get(table)!);
    const after = partsOf(to.get(table)!);
    const news = after.filter((p) => differs.has(idOf(p)));
    for (const p of before) {
      if (!differs.has(idOf(p))) {
        if (usesReplaced(p)) putBack(table, p);
        continue;
      }
      // Its parent's rename reaches a CHECK of an inheriting table: those are dropped and added.
      const renamed = after.some((x) => idOf(x) === idOf(p)) || usesReplaced(p) || p.constraint?.kind === "check" ? undefined : news.find((x) => !before.some((y) => idOf(y) === idOf(x)) && sameButName(p, x) && !renames.some(([, y]) => y === x));
      if (renamed) renames.push([p, renamed]);
      else going.set(idOf(p), p);
    }
    for (const p of news) if (!renames.some(([, x]) => x === p)) coming.set(idOf(p), p);
  }
  for (const p of going.values()) if (p.constraint?.kind === "primaryKey" || p.constraint?.kind === "unique" || p.index?.unique) lostKey.add(p.table);
  for (const table of kept)
    for (const p of partsOf(from.get(table)!)) {
      if (!isFk(p) || !touchedFk(p)) continue;
      const i = renames.findIndex(([a]) => a === p);
      if (i >= 0) {
        going.set(idOf(p), p);
        coming.set(idOf(renames[i]![1]), renames[i]![1]);
        renames.splice(i, 1);
      } else if (!going.has(idOf(p))) putBack(table, p);
    }
  for (const t of removed) for (const p of partsOf(t)) if (isFk(p) && p.constraint!.references!.table !== t.name && touchedFk(p)) going.set(idOf(p), p);
  for (const t of added) for (const p of partsOf(t)) coming.set(idOf(p), p);

  /** Whether a table below this one, by links that stay, keeps what this one loses: ONLY leaves it there. */
  const keptBelow = (name: string, keeps: (child: string) => boolean): boolean => kept.some((k) => linkedParents(k).includes(name) && (keeps(k) || keptBelow(k, keeps)));
  const only = (name: string, keeps: (child: string) => boolean) => (keptSet.has(name) && !from.get(name)!.partitionKey && keptBelow(name, keeps) ? "ONLY " : "");
  const dropPart = (p: Part) => {
    // It may have gone with the parent's.
    const maybe = parentsOf(from.get(p.table)!).length > 0 ? "IF EXISTS " : "";
    const alone = p.constraint?.kind === "check" ? only(p.table, (k) => [from, to].every((m) => m.get(k)!.constraints.some((x) => x.name === p.name)) && !going.has(idOf({ ...p, table: k }))) : "";
    drop(p.constraint ? `ALTER TABLE ${alone}${own(p.table)} DROP CONSTRAINT ${maybe}${q(p.name)}` : `DROP INDEX ${maybe}${own(p.name)}`);
  };
  const addPart = (p: Part) => {
    if (p.constraint) emit(`ALTER TABLE ${own(p.table)} ADD CONSTRAINT ${q(p.name)} ${p.constraint.definition}`);
    // The server takes the head off; one it could not names the other schema.
    else if (p.index!.definition.startsWith("CREATE ")) leave(`index ${q(p.name)} on ${own(p.table)}`);
    else emit(`CREATE ${p.index!.unique ? "UNIQUE " : ""}INDEX ${q(p.name)} ON ${own(p.table)} USING ${p.index!.definition}`);
  };
  const byTable = (parts: Iterable<Part>, order: (list: readonly string[], depth: (n: string) => number) => string[], depth: (n: string) => number): Part[] => {
    const list = [...parts];
    return order([...new Set(list.map((p) => p.table))], depth).flatMap((table) => list.filter((p) => p.table === table));
  };

  // ---- What goes ----
  /** The columns a kept table loses; a generated one before what it is made of. */
  const leaving = (name: string) => {
    const generatedFirst = (x: DbColumnModel) => (clauseOf(x).kind === "generated" ? 0 : 1);
    return from
      .get(name)!
      .columns.filter((x) => replaced.get(name)!.has(x.name) || !column(to.get(name), x.name))
      .sort((x, y) => generatedFirst(x) - generatedFirst(y));
  };
  const existing = new Set(c.from.tables.flatMap((t) => t.columns.flatMap(sequencesOf)));
  const wanted = new Set(c.to.tables.filter((t) => isTable(t) && (!from.has(t.name) || keptSet.has(t.name))).flatMap((t) => t.columns.flatMap(sequencesOf)));
  // A serial column's sequence would go with the column; and next to a new identity it would hide that one's.
  const freed = new Set([
    ...[...removed.flatMap((t) => t.columns), ...kept.flatMap(leaving)].flatMap(sequencesOf).filter((s) => wanted.has(s)),
    ...kept.flatMap((name) => from.get(name)!.columns.filter((x) => clauseOf(column(to.get(name), x.name) ?? x).kind === "identity").flatMap(sequencesOf)),
  ]);
  for (const s of freed) emit(`ALTER SEQUENCE ${s} OWNED BY NONE`, "keeps it when its column goes");
  for (const name of kept) {
    const a = from.get(name)!;
    for (const r of parentsOf(a)) if (!sameLink(name, c.from, r)) emit(a.partitionOf ? `ALTER TABLE ${parentName(c.from, r)} DETACH PARTITION ${own(name)}` : `ALTER TABLE ${own(name)} NO INHERIT ${parentName(c.from, r)}`);
  }
  const goes = byTable(going.values(), parentsFirst, fromDepth);
  goes.filter(isFk).forEach(dropPart);
  goes.filter((p) => !isFk(p)).forEach(dropPart);
  for (const name of childrenFirst(removed.map((t) => t.name), fromDepth)) drop(`DROP TABLE ${own(name)}`);

  // A new name can be another one's old name: that one is renamed first, and a ring goes through a spare name.
  const rename = (p: Part, name: string, next: string) => emit(p.constraint ? `ALTER TABLE ${own(p.table)} RENAME CONSTRAINT ${q(name)} TO ${q(next)}` : `ALTER INDEX ${own(name)} RENAME TO ${q(next)}`);
  const hasIndex = (p: Part) => p.constraint === undefined || ["primaryKey", "unique", "exclusion"].includes(p.constraint.kind);
  const taken = new Set([...from.values(), ...to.values()].flatMap((t) => [t.name, ...partsOf(t).map((p) => p.name)]));
  const pending = renames.map(([part, next]) => ({ part, name: part.name, next: next.name }));
  while (pending.length > 0) {
    const free = pending.findIndex((x) => !pending.some((y) => y !== x && y.name === x.next && (y.part.table === x.part.table || (hasIndex(x.part) && hasIndex(y.part)))));
    if (free >= 0) {
      const [x] = pending.splice(free, 1);
      rename(x!.part, x!.name, x!.next);
      continue;
    }
    let spare = "renamed_1";
    for (let n = 2; taken.has(spare); n += 1) spare = `renamed_${n}`;
    taken.add(spare);
    rename(pending[0]!.part, pending[0]!.name, spare);
    pending[0]!.name = spare;
  }

  // Every column goes before one comes: a parent's new column would reach the child's old one.
  for (const name of parentsFirst(kept, fromDepth)) {
    const [a, b] = [from.get(name)!, to.get(name)!];
    for (const x of leaving(name)) {
      const withParent = linkedParents(name).some((p) => column(from.get(p), x.name));
      const alone = replaced.get(name)!.has(x.name) ? "" : only(name, (k) => [from, to].every((m) => column(m.get(k), x.name)) && !replaced.get(k)!.has(x.name));
      drop(`ALTER TABLE ${alone}${own(name)} DROP COLUMN ${withParent ? "IF EXISTS " : ""}${q(x.name)}`, a.partitionOf || alone ? undefined : OTHER_SCHEMAS);
    }
    // Its sequence goes with it, and a default may want one of that name. A partition has its parent's.
    for (const x of a.columns) {
      const y = column(b, x.name);
      if (y && !a.partitionOf && !replaced.get(name)!.has(x.name) && clauseOf(x).kind === "identity" && (b.partitionOf || clauseOf(y).kind !== "identity")) emit(`ALTER TABLE ${own(name)} ALTER COLUMN ${q(x.name)} DROP IDENTITY`);
    }
  }

  // ---- What comes ----
  for (const s of wanted) if (!existing.has(s)) emit(`CREATE SEQUENCE IF NOT EXISTS ${s}`, "sequences are not compared: check its options");
  /** Moves the sequence behind a column past the values the rows have, in its own direction, never back. */
  const catchUp = (table: string, y: DbColumnModel) => {
    const { kind } = clauseOf(y);
    const sequence = kind === "identity" ? `pg_get_serial_sequence(${literal(own(table))}, ${literal(y.name)})` : sequencesOf(y).map(literal)[0];
    if (sequence === undefined || !/^(smallint|integer|bigint)$/.test(y.typeName)) return;
    const [most, least, now] = [`max(t.${q(y.name)})`, `min(t.${q(y.name)})`, "coalesce(pg_sequence_last_value(s.seqrelid), s.seqstart)"];
    emit(
      `SELECT setval(s.seqrelid, CASE WHEN s.seqincrement > 0 THEN ${most} ELSE ${least} END) FROM ${own(table)} AS t, pg_sequence AS s WHERE s.seqrelid = ${sequence}::regclass GROUP BY s.seqrelid, s.seqincrement, s.seqstart HAVING CASE WHEN s.seqincrement > 0 THEN ${most} >= ${now} ELSE ${least} <= ${now} END`, "the next value comes after the ones in use",
    );
  };
  const definition = (x: DbColumnModel, partition = false) => {
    const { collate, kind, text } = clauseOf(x);
    // A partition gets its identity from the parent when it is attached.
    return [q(x.name), x.typeName, collate, partition && kind === "identity" ? "" : text, x.nullable ? "" : "NOT NULL"].filter((s) => s !== "").join(" ");
  };
  for (const t of added) {
    const columns = t.columns.map((x) => `\n  ${definition(x, t.partitionOf !== undefined)}`).join(",");
    emit(`CREATE TABLE ${own(t.name)} (${columns}\n)${t.partitionKey ? ` PARTITION BY ${t.partitionKey}` : ""}`);
  }
  for (const name of parentsFirst(kept, toDepth)) {
    const [a, b] = [from.get(name)!, to.get(name)!];
    const parents = linkedParents(name);
    const dropped = replaced.get(name)!;
    const alter = `ALTER TABLE ${own(name)}`;
    const generatedFirst = (x: DbColumnModel) => (clauseOf(x).kind === "generated" ? 0 : 1);
    const change = (x: DbColumnModel, y: DbColumnModel, ofParent: boolean) => {
      const [old, next] = [clauseOf(x), clauseOf(y)];
      const col = `${alter} ALTER COLUMN ${q(y.name)}`;
      let hasDefault = old.kind === "default";
      if (!ofParent && old.kind === "generated" && next.kind !== "generated") emit(`${col} DROP EXPRESSION`);
      const type = !ofParent && typeOf(x) !== typeOf(y);
      // The old default may not cast to the new type.
      if (hasDefault && (type || next.kind !== "default")) {
        emit(`${col} DROP DEFAULT`);
        hasDefault = false;
      }
      if (type) {
        const ofOwn = isOwnType(y.typeName) && (isString(x.typeName) || isOwnType(x.typeName));
        const cast = `${q(y.name)}${ofOwn ? "::text" : ""}::${y.typeName}`;
        // A domain can be over a type with a length, and the cast an enum needs would cut to it in silence.
        if (ofOwn && x.typeName !== y.typeName) {
          emit(`LOCK TABLE ${own(name)} IN ACCESS EXCLUSIVE MODE`, "no row can change between the check and the new type");
          emit(`DO ${literal(`BEGIN IF EXISTS (SELECT FROM ${own(name)} WHERE ${cast}::text IS DISTINCT FROM ${q(y.name)}::text) THEN RAISE EXCEPTION 'a value does not stay the same in the new type'; END IF; END`)}`, "reads the whole table, and stops when a value would change");
        }
        // An explicit cast to a string with a length cuts the text off without an error; without USING it fails.
        const bare = /^(character|bit)\b.*\(/.test(y.typeName) || /^("char"|name)(\[\])*$/.test(y.typeName) || x.typeName === y.typeName;
        const sql = `${col} TYPE ${typeOf(y)}${bare ? "" : ` USING ${cast}`}`;
        if (ofOwn || keepsValues(x.typeName, y.typeName)) emit(sql, "converts every row: check the values first");
        else drop(sql, "may lose data, converts every row");
      }
      if (x.nullable !== y.nullable) emit(`${col} ${y.nullable ? "DROP" : "SET"} NOT NULL`, y.nullable ? undefined : "fails while a row has NULL");
      if (next.kind === "default" && (!hasDefault || old.text !== next.text)) emit(`${col} SET ${next.text}`);
      if (!b.partitionOf && next.kind === "identity" && old.text !== next.text) emit(old.kind === "identity" ? `${col} SET ${next.text.replace(/ AS IDENTITY$/, "")}` : `${col} ADD ${next.text}`);
      if (next.text !== old.text && (next.kind === "identity" ? old.kind !== "identity" && !b.partitionOf : sequencesOf(y).some((s) => !sequencesOf(x).includes(s)))) catchUp(name, y);
    };
    for (const y of b.columns) {
      const x = dropped.has(y.name) ? undefined : column(a, y.name);
      const parent = parents.map((p) => column(to.get(p), y.name)).find((p) => p !== undefined);
      if (parent && [parent, y].some((v) => clauseOf(v).kind === "generated") && clauseOf(parent).text !== clauseOf(y).text) leave(`the expression of ${own(name)}.${q(y.name)}, which is not its parent's`);
      if (x) change(x, y, parent !== undefined);
      // The parent's own ADD COLUMN gave it this column already.
      else if (parent) change(parent, y, true);
    }
    const coming = b.columns.filter((y) => (dropped.has(y.name) || !column(a, y.name)) && !parents.some((p) => column(to.get(p), y.name)));
    for (const y of coming.sort((x, z) => generatedFirst(z) - generatedFirst(x))) emit(`${alter} ADD COLUMN ${definition(y)}`, !y.nullable && clauseOf(y).kind === "none" ? "fails while the table has rows" : undefined);
  }
  const comes = byTable(coming.values(), childrenFirst, toDepth);
  comes.filter((p) => !isFk(p)).forEach(addPart);
  comes.filter(isFk).forEach(addPart);
  for (const name of childrenFirst([...added.map((t) => t.name), ...kept], toDepth)) {
    const t = to.get(name)!;
    for (const r of parentsOf(t)) {
      if (from.has(name) && sameLink(name, c.to, r)) continue;
      if (r.schema === c.to.schema && !keptSet.has(r.name) && from.has(r.name)) leave(`${own(name)} under its parent ${own(r.name)}`);
      else emit(t.partitionOf ? `ALTER TABLE ${parentName(c.to, r)} ATTACH PARTITION ${own(name)} ${t.partitionBound ?? "DEFAULT"}` : `ALTER TABLE ${own(name)} INHERIT ${parentName(c.to, r)}`);
      // The rows it brings count for the parent's sequence.
      if (t.partitionOf && from.has(name) && r.schema === c.to.schema && to.has(r.name) && !again.has(r.name)) for (const y of to.get(r.name)!.columns) catchUp(r.name, y);
    }
  }

  const typesOf = (m: DbSchemaModel) => new Set(m.tables.filter(isTable).flatMap((t) => t.columns.map((x) => bareType(x.typeName))));
  const newTypes = [...typesOf(c.to)].filter((type) => isOwnType(type) && !typesOf(c.from).has(type));
  const hints = [
    ...(newTypes.length > 0 ? [`-- NOTE: types are not created here; these have to be there first: ${word(newTypes.join(", "))}`] : []),
    ...(lines.length > 0 && c.from.tables.some((t) => t.kind === "view" || t.kind === "materialized view") ? ["-- NOTE: a view that uses a column or a table changed here stops this: drop the view first, then create it again."] : []),
  ];

  const head = [
    "-- Generated by Mightyconsole to read. It was not applied.",
    `-- It turns From into To: it is for the schema ${word(q(c.from.schema))} of From, never for To.`,
    `-- From: ${word(names.from)}`,
    `-- To:   ${word(names.to)}`,
    "-- Not compared: view definitions, triggers, functions, types, sequences, rights, row security, comments, UNLOGGED, storage options, the order of columns.",
    ...hints,
    ...notes,
    "",
    ...(lines.length > 0 ? ["BEGIN;", `SET LOCAL search_path TO ${q(c.from.schema)};`] : []),
  ];
  // A schema's name can hold a line break too.
  const offset = head.join("\n").split("\n").length;
  return {
    text: [...head, ...lines, ...(lines.length > 0 ? ["COMMIT;"] : []), ""].join("\n"),
    destructive,
    destructiveLines: destructiveLines.map((n) => n + offset),
    notGenerated: notes.length,
  };
}
