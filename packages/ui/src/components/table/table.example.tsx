import { useMemo, useState } from "react";
import {
  sortRows,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableNull,
  TableRow,
  tableSortProps,
  TableVirtualBody,
  type TableSort,
} from "@/components/table/table";

/** The smallest useful Table: a header and two rows. */
export function TableMinimal() {
  return (
    <Table aria-label="Connections" className="max-w-panel-md">
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Host</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>orders-prod</TableCell>
          <TableCell>db.internal:5432</TableCell>
        </TableRow>
        <TableRow>
          <TableCell>analytics</TableCell>
          <TableCell>wh.internal:5432</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
}

interface Column {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
  position: number;
}

const columns: Column[] = [
  { name: "id", type: "bigint", nullable: false, default: "nextval('orders_id_seq')", position: 1 },
  { name: "customer_id", type: "bigint", nullable: false, default: null, position: 2 },
  { name: "status", type: "text", nullable: false, default: "'open'", position: 3 },
  { name: "total", type: "numeric(12,2)", nullable: true, default: null, position: 4 },
  { name: "shipping_address_line_2_for_international_orders", type: "text", nullable: true, default: "''", position: 5 },
  { name: "created_at", type: "timestamptz", nullable: false, default: "now()", position: 6 },
];

/**
 * A table's columns (sortable with NULLs last, resizable with the widths kept, striped, a selected
 * row, a long name, a footer), then 100,000 query rows virtualized and resizable.
 */
export function TableRealistic() {
  const [sort, setSort] = useState<TableSort<"position" | "name" | "default">>();
  const sorted = useMemo(() => (sort ? sortRows(columns, (column) => column[sort.column], sort.direction, "en") : columns), [sort]);
  // An app keeps these (in localStorage, say) and passes them back as columnWidths next time.
  const [widths, setWidths] = useState<number[]>();

  return (
    <div className="flex w-full min-w-0 max-w-panel-xl flex-col gap-stack-lg">
      <Table variant="striped" aria-labelledby="orders-columns-caption" resizable columnWidths={widths} onColumnWidthsChange={setWidths}>
        <TableCaption id="orders-columns-caption">6 columns of public.orders</TableCaption>
        <TableHeader>
          <TableRow>
            <TableHead align="end" {...tableSortProps(sort, "position", setSort)}>
              #
            </TableHead>
            <TableHead {...tableSortProps(sort, "name", setSort)}>Column</TableHead>
            <TableHead>Type</TableHead>
            <TableHead align="center" resizable={false}>
              Nullable
            </TableHead>
            <TableHead {...tableSortProps(sort, "default", setSort)}>Default</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((column) => (
            <TableRow key={column.name} selected={column.name === "status"}>
              <TableCell align="end">{column.position}</TableCell>
              <TableCell title={column.name}>{column.name}</TableCell>
              <TableCell className="font-mono text-code">{column.type}</TableCell>
              <TableCell align="center">{column.nullable ? "yes" : "no"}</TableCell>
              <TableCell className="font-mono text-code">{column.default ?? <TableNull />}</TableCell>
            </TableRow>
          ))}
        </TableBody>
        <TableFooter>
          <TableRow>
            <TableCell colSpan={5}>Primary key: id</TableCell>
          </TableRow>
        </TableFooter>
      </Table>
      <Table variant="bordered" aria-label="Query result, 100,000 rows" className="h-panel-md" resizable>
        <TableHeader>
          <TableRow>
            <TableHead align="end">id</TableHead>
            <TableHead>status</TableHead>
            <TableHead align="end">total</TableHead>
            <TableHead>note</TableHead>
          </TableRow>
        </TableHeader>
        <TableVirtualBody
          count={100_000}
          renderRow={(i) => (
            <TableRow key={i}>
              <TableCell align="end">{i + 1}</TableCell>
              <TableCell>{["open", "paid", "shipped"][i % 3]}</TableCell>
              <TableCell align="end">{((i * 7919) % 100_000) / 100}</TableCell>
              <TableCell>{i % 5 === 0 ? <TableNull /> : `order ${i + 1}`}</TableCell>
            </TableRow>
          )}
        />
      </Table>
    </div>
  );
}
