import { useState } from "react";
import { Button } from "@/components/button/button";
import { DiagramCanvas, type DiagramCanvasEdge, type DiagramCanvasNode } from "@/components/diagram-canvas/diagram-canvas";

const STEPS: DiagramCanvasNode[] = [
  { id: "scan", label: "Seq Scan", x: 24, y: 24, width: 120, height: 40 },
  { id: "sort", label: "Sort", x: 224, y: 24, width: 120, height: 40 },
];
const STEP_EDGES: DiagramCanvasEdge[] = [{ id: "scan-sort", source: "scan", target: "sort", path: "M144 44L224 44" }];
const stepOf = (n: DiagramCanvasNode) => <span className="flex h-full items-center px-inset-sm">{n.label}</span>;

/** The smallest useful DiagramCanvas: two placed nodes and the edge between them. */
export function DiagramCanvasMinimal() {
  return <DiagramCanvas aria-label="Plan" nodes={STEPS} edges={STEP_EDGES} renderNode={stepOf} className="h-panel-xs" />;
}

interface TableNode extends DiagramCanvasNode {
  columns: readonly string[];
}
const TABLES: TableNode[] = [
  { id: "customers", label: "customers, 2 columns", x: 24, y: 72, width: 160, height: 80, columns: ["id", "email"] },
  { id: "orders", label: "orders, 3 columns", x: 264, y: 72, width: 160, height: 104, columns: ["id", "customer_id", "placed_at"] },
  { id: "audit", label: "log.events, another schema", x: 504, y: 72, width: 160, height: 32, columns: [], dashed: true },
];
const KEYS: DiagramCanvasEdge[] = [
  { id: "orders_customer", source: "orders", target: "customers", path: "M264 140C224 140 224 116 184 116", sourceEnd: "many", targetEnd: "one", label: "orders.customer_id references customers.id" },
  { id: "events_order", source: "audit", target: "orders", path: "M504 88C464 88 464 116 424 116", sourceEnd: "many", targetEnd: "one" },
];
const tableOf = (n: TableNode) => (
  <span className="flex flex-col px-inset-sm">
    <span className="truncate text-body-1-strong">{n.id}</span>
    {n.columns.map((c) => (
      <span key={c} className="truncate">
        {c}
      </span>
    ))}
  </span>
);

/** Tables joined by foreign keys, with a minimap, a tool of the app's own and a selected node. */
export function DiagramCanvasRealistic() {
  const [selected, setSelected] = useState<string | null>("orders");
  return (
    <DiagramCanvas
      aria-label="Diagram of public"
      nodes={TABLES}
      edges={KEYS}
      renderNode={tableOf}
      selectedId={selected}
      onNodeSelect={setSelected}
      minimap
      tools={
        <Button size="small" appearance="subtle">
          Export…
        </Button>
      }
      className="h-panel-sm"
    />
  );
}
