// SQL the Databases screens write themselves. Never run by itself: it goes into a query tab.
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
  /** The column type has no `=` with a literal (`json`): compare its text. */
  asText?: boolean;
}

const literal = (value: string) => `'${value.replace(/'/g, "''")}'`;

/** The GROUP BY of the whole result, around the statement that gave it (DOC-33 OQ 45). */
export function pivotSql({ statement, rows, columns, values, agg, value, asText }: PivotSql): string {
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
          const match = v === null ? `${quoteIdent(columns)} IS NULL` : `${quoteIdent(columns)}${asText ? "::text" : ""} = ${literal(v)}`;
          // PostgreSQL has no empty identifier.
          return `${of} FILTER (WHERE ${match}) AS ${quoteIdent(v === null ? "NULL" : v === "" ? "(empty)" : v)}`;
        });
  const list = [quoteIdent(rows), ...each, `${of} AS ${quoteIdent(columns === null ? agg : "total")}`];
  // The statement on its own lines: a `--` comment at its end must not take the parenthesis with it.
  return `${comment}${only}\nSELECT ${list.join(",\n       ")}\nFROM (\n${statement}\n) AS q\nGROUP BY ${quoteIdent(rows)};`;
}
