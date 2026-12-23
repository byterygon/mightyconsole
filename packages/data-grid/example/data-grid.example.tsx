import type { ArrowBatch, ArrowData, ArrowField, ArrowStream } from "@byterygon/ambidex/arrow";
import { DataGrid, type ResultProgress } from "@byterygon/data-grid";
import { useMemo, useState } from "react";

// An application gets its fields and batches from `decodeArrow` (@byterygon/ambidex/arrow). These few
// helpers build the same buffers by hand, so that the example needs no server.
const field = (name: string, type: string, typeId: number): ArrowField => ({ name, type, typeId, nullable: true, children: [], metadata: {} });

const numbers = (type: string, typeId: number, values: BigInt64Array | Int32Array | Float64Array): ArrowData => ({ type, typeId, length: values.length, nullCount: 0, offset: 0, values, children: [] });

function texts(rows: readonly (string | null)[]): ArrowData {
  const parts = rows.map((text) => new TextEncoder().encode(text ?? ""));
  const offsets = new Int32Array(parts.length + 1);
  parts.forEach((part, i) => (offsets[i + 1] = offsets[i]! + part.length));
  const values = new Uint8Array(offsets[parts.length]!);
  parts.forEach((part, i) => values.set(part, offsets[i]!));
  const validity = new Uint8Array(Math.ceil(rows.length / 8));
  rows.forEach((text, i) => text !== null && (validity[i >> 3]! |= 1 << (i & 7)));
  return { type: "Utf8", typeId: 5, length: rows.length, nullCount: rows.filter((text) => text === null).length, offset: 0, offsets, values, validity, children: [] };
}

const FIELDS = [field("id", "Int64", 2), field("customer", "Utf8", 5), field("items", "Int32", 2), field("total", "Float64", 3), field("note", "Utf8", 5)];
const CUSTOMERS = ["Northwind Traders", "Hoàng Gia Coffee", "Müller & Söhne", "Blue Harbour Shipping"];
const NOTES = [null, "Leave at the front desk", "", "Call before delivery"];

/** Orders `start` to `start + rows` as one record batch. */
function orders(start: number, rows: number): ArrowBatch {
  const ids = Array.from({ length: rows }, (_, i) => start + i);
  return {
    numRows: rows,
    columns: [
      numbers("Int64", 2, BigInt64Array.from(ids, (id) => 90_210_000n + BigInt(id))),
      texts(ids.map((id) => CUSTOMERS[id % CUSTOMERS.length]!)),
      numbers("Int32", 2, Int32Array.from(ids, (id) => ((id * 7) % 12) + 1)),
      numbers("Float64", 3, Float64Array.from(ids, (id) => Math.round(((id * 1337) % 90_000) + 995) / 100)),
      texts(ids.map((id) => NOTES[id % NOTES.length]!)),
    ],
  };
}

/** The smallest useful DataGrid: a complete result, its fields and one batch. */
export function DataGridMinimal() {
  const batches = useMemo(() => [orders(1, 40)], []);
  return (
    <div className="h-panel-sm w-full">
      <DataGrid fields={FIELDS} batches={batches} aria-label="Orders" />
    </div>
  );
}

/** A result of 200,000 rows that arrives in batches, each built only when the grid asks for it. */
function orderStream(total: number, batchRows = 5_000): ArrowStream<{ rows: number }> {
  let cancelled = false;
  return {
    schema: Promise.resolve(FIELDS),
    result: Promise.resolve({ rows: total }),
    cancel: () => {
      cancelled = true;
    },
    batches: () => ({
      async *[Symbol.asyncIterator]() {
        for (let start = 1; start <= total && !cancelled; start += batchRows) {
          await new Promise((resolve) => setTimeout(resolve, 10));
          yield orders(start, Math.min(batchRows, total - start + 1));
        }
      },
    }),
  };
}

/** A streamed query result with its row count, and the cell that Enter or a double click opens. */
export function DataGridRealistic() {
  const stream = useMemo(() => orderStream(200_000), []);
  const [progress, setProgress] = useState<ResultProgress | null>(null);
  const [opened, setOpened] = useState<string>();
  return (
    <div className="flex w-full flex-col gap-stack-sm">
      <div className="h-panel-sm">
        <DataGrid stream={stream} aria-label="Orders by customer" onProgress={setProgress} onOpenCell={({ row, column }) => setOpened(`row ${(row + 1).toLocaleString("en-US")}, ${FIELDS[column]?.name ?? ""}`)} />
      </div>
      <span role="status" className="text-caption-1 text-fg-muted">
        {(progress?.rows ?? 0).toLocaleString("en-US")} rows{opened ? `. Opened ${opened}` : ""}
      </span>
    </div>
  );
}
