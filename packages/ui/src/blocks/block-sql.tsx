import { useState } from "react";
import { BlockFrame, BlockHeading, BlockShell, LONG_NAME, useRegionLabel, type BlockProps } from "@/blocks/block-shell";
import { Button } from "@/components/button/button";
import { Icon } from "@/components/icon/icon";
import { Resizable, ResizableHandle, ResizablePanel } from "@/components/resizable/resizable";
import { SqlEditor } from "@/components/sql-editor/sql-editor";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableNull, TableRow } from "@/components/table/table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/tooltip/tooltip";
import { TypeBadge, type TypeBadgeProps } from "@/components/type-badge/type-badge";
import { Play } from "@/lib/icons";

export interface ResultColumn {
  name: string;
  type: TypeBadgeProps["type"];
  /** The database's own name of the type. */
  typeName: string;
}

export interface QueryResult {
  columns: readonly ResultColumn[];
  /** One value per column; null is the database's NULL. */
  rows: readonly (readonly (string | number | null)[])[];
  milliseconds: number;
}

/** The sample statement. */
export const sampleSql = `-- Orders that left late, by customer
SELECT c.name, count(*) AS late,
  max(o.shipped_at) AS last_shipped
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.status = 'late' AND o.total > 100
GROUP BY c.name ORDER BY late DESC;`;

/** The sample result. */
export const sampleResult: QueryResult = {
  columns: [
    { name: "name", type: "text", typeName: "text" },
    { name: "late", type: "integer", typeName: "int" },
    { name: "last_shipped", type: "datetime", typeName: "timestamp" },
    { name: "note", type: "text", typeName: "text" },
  ],
  rows: [
    ["Bao Tran", 9, "2026-12-21 16:04", null],
    ["Lena Fischer", 7, "2026-12-21 09:40", "vip"],
    ["Omar Haddad", 6, "2026-12-20 18:22", null],
    ["Mia Rossi", 4, "2026-12-20 11:15", null],
    ["Jun Sato", 3, "2026-12-19 08:51", "gift"],
    ["Ana Costa", 2, "2026-12-18 14:30", null],
    ["Piotr Nowak", 1, "2026-12-18 07:12", null],
    ["Ines Moreau", 1, "2026-12-17 19:05", null],
  ],
  milliseconds: 42,
};

const longResult: QueryResult = { ...sampleResult, rows: sampleResult.rows.map((row, index) => (index === 0 ? [LONG_NAME, ...row.slice(1)] : row)) };

export interface BlockSqlProps extends BlockProps {
  /** The statement the editor starts with. */
  defaultSql?: string | undefined;
  result?: QueryResult | undefined;
  /** Where the statement runs. */
  target?: string | undefined;
  /** Called with the whole text, or with the statement under the cursor on Ctrl+Enter. */
  onRun?: ((sql: string) => void) | undefined;
  onFormat?: (() => void) | undefined;
  onExplain?: (() => void) | undefined;
}

/** An editor with its result below (guidelines 4.6): one main button, a divider to drag, numbers on the right, NULL in its own style. */
export function BlockSql({ long = false, contained, className, defaultSql = sampleSql, result = long ? longResult : sampleResult, target = long ? LONG_NAME : "orders on db.shop.example", onRun, onFormat, onExplain }: BlockSqlProps) {
  const [sql, setSql] = useState(defaultSql);
  return (
    <BlockFrame name="SQL editor" contained={contained} className={className}>
      <BlockShell page="databases" tabs={["Late orders.sql", "orders"]}>
        <BlockHeading className="sr-only">Late orders.sql</BlockHeading>
        <div className="flex items-center gap-inline-sm border-b border-border-subtle px-inset-md py-inset-sm">
          <Tooltip>
            <TooltipTrigger render={<Button appearance="primary" data-part="main-action" onClick={() => onRun?.(sql)} />}>
              <Icon icon={Play} />
              Run
            </TooltipTrigger>
            <TooltipContent>Run (Ctrl+Enter)</TooltipContent>
          </Tooltip>
          <Button appearance="subtle" onClick={onFormat}>
            Format
          </Button>
          <Button appearance="subtle" onClick={onExplain}>
            Explain
          </Button>
          <span title={target} className="ms-auto min-w-0 truncate text-caption-1 text-fg-muted">
            {target}
          </span>
        </div>
        <Resizable orientation="vertical" aria-label="Statement and result" className="min-h-0 flex-1">
          <ResizablePanel defaultSize={42} minSize={20}>
            <SqlEditor variant="ghost" aria-label="SQL statement" value={sql} onValueChange={setSql} onRun={(run) => onRun?.(run.text)} className="h-full" />
          </ResizablePanel>
          <ResizableHandle withGrip aria-label="Resize the result" />
          <ResizablePanel minSize={20}>
            <div className="flex h-full min-h-0 flex-col">
              <div data-part="result-bar" className="flex items-center gap-inline-sm border-b border-border-subtle bg-inset px-inset-md py-inset-xs text-caption-1">
                <BlockHeading level={2} className="text-caption-1-strong">
                  Result
                </BlockHeading>
                <span className="text-fg-muted">
                  {result.rows.length} rows in {result.milliseconds} ms
                </span>
                <span className="ms-auto text-fg-muted">Read only</span>
              </div>
              <ResultTable result={result} />
            </div>
          </ResizablePanel>
        </Resizable>
      </BlockShell>
    </BlockFrame>
  );
}

function ResultTable({ result }: { result: QueryResult }) {
  const label = useRegionLabel();
  return (
    <Table aria-label={label("Result")} size="small" className="min-h-0 flex-1">
      <TableHeader>
        <TableRow>
          <TableHead align="end" aria-label="Row" />
          {result.columns.map((column) => (
            <TableHead key={column.name} align={isNumber(column) ? "end" : "start"} data-part={isNumber(column) ? "number" : undefined}>
              <span className="inline-flex items-center gap-inline-xs">
                {column.name}
                <TypeBadge type={column.type} label={column.typeName} />
              </span>
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {result.rows.map((row, index) => (
          <TableRow key={index}>
            <TableCell align="end" className="text-caption-1 text-fg-muted">
              {index + 1}
            </TableCell>
            {result.columns.map((column, at) => {
              const value = row[at] ?? null;
              return (
                <TableCell key={column.name} align={isNumber(column) ? "end" : "start"} data-part={isNumber(column) ? "number" : undefined} title={value === null ? undefined : String(value)}>
                  {value === null ? <TableNull data-part="null" /> : typeof value === "number" ? value.toLocaleString() : value}
                </TableCell>
              );
            })}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const isNumber = (column: ResultColumn) => column.type === "integer" || column.type === "decimal";
