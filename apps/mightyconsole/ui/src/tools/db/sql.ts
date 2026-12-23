// SQL the Databases screens write themselves. Never run by itself: it goes into a query tab.
import { PG_TYPE_OID } from "@byterygon/data-grid";
import type { Agg } from "./analytics-data";

/** `"name"`, quoted as PostgreSQL reads an identifier. */
export const quoteIdent = (name: string): string => `"${name.replace(/"/g, '""')}"`;

export interface PivotSql {
  /** The statement that gave the result, without its `;`. */
  statement: string;
  rows: string;
  columns: string | null;
  /** The column values that become columns (the ones seen in the loaded rows). */
  values: readonly (string | null)[];
  agg: Agg;
  value: string | null;
  /** The column's type has no equality (`hasNoEquality`): group or compare by its text. */
  rowsAsText?: boolean;
  columnsAsText?: boolean;
}

/**
 * Types PostgreSQL cannot GROUP BY, by OID: json, xml and the geometric ones, and their arrays.
 * shortcut: an extension's or a composite type holding one of them is not known here.
 */
const NO_EQUALITY = new Set(["114", "142", "600", "601", "602", "603", "604", "628", "718", "199", "143", "1017", "1018", "1019", "1020", "1027", "629", "719"]);
export const hasNoEquality = (field: { metadata: Readonly<Record<string, string>> }): boolean => NO_EQUALITY.has(field.metadata[PG_TYPE_OID] ?? "");

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** The GROUP BY of the whole result, around the statement that gave it (DOC-33 OQ 45). */
export function pivotSql({ statement, rows, columns, values, agg, value, rowsAsText, columnsAsText }: PivotSql): string {
  const of = agg === "count" || value === null ? "count(*)" : `${agg}(${quoteIdent(value)})`;
  // A line break in a name would end the comment and become SQL.
  const word = (name: string) => name.replace(/[\r\n]+/g, " ");
  const what = agg === "count" || value === null ? "count" : `${agg} of ${word(value)}`;
  const comment = `-- Pivot: ${word(rows)}${columns === null ? "" : ` by ${word(columns)}`}, ${what}`;
  const only = columns === null ? "" : "\n-- A column for each value seen in the loaded rows; the total covers every value.";
  const each =
    columns === null
      ? []
      : values.map((v) => {
          const match = v === null ? `${quoteIdent(columns)} IS NULL` : `${quoteIdent(columns)}${columnsAsText ? "::text" : ""} = ${literal(v)}`;
          // PostgreSQL has no empty identifier.
          return `${of} FILTER (WHERE ${match}) AS ${quoteIdent(v === null ? "NULL" : v === "" ? "(empty)" : v)}`;
        });
  // By the cast itself: a bare name in GROUP BY would be the column again.
  const group = `${quoteIdent(rows)}${rowsAsText ? "::text" : ""}`;
  const list = [rowsAsText ? `${group} AS ${quoteIdent(rows)}` : group, ...each, `${of} AS ${quoteIdent(columns === null ? agg : "total")}`];
  // The statement on its own lines: a `--` comment at its end must not take the parenthesis with it.
  return `${comment}${only}\nSELECT ${list.join(",\n       ")}\nFROM (\n${statement}\n) AS q\nGROUP BY ${group};`;
}

/** The whole result with one geometry column in WGS 84, around the statement that gave it (DOC-19 §5.2). */
export function transformSql({ statement, columns, geometry, geography }: { statement: string; columns: readonly string[]; geometry: string; geography: boolean }): string {
  const name = quoteIdent(geometry);
  const value = `${name}${geography ? "::geometry" : ""}`;
  const list = columns.map((c) => (c === geometry ? `CASE WHEN ST_SRID(${value}) <> 0 THEN ST_Transform(${value}, 4326) END AS ${name}` : quoteIdent(c)));
  // One shape without an SRID would fail the whole statement.
  return `-- The shapes in WGS 84 (EPSG:4326), for the map. A shape without an SRID becomes NULL.\nSELECT ${list.join(",\n       ")}\nFROM (\n${statement}\n) AS q;`;
}
