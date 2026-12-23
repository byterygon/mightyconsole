import { useEffect, useId, useMemo, useRef, type KeyboardEvent, type PointerEvent, type ReactNode, type Ref } from "react";
import { Icon } from "@/components/icon/icon";
import { IconButton } from "@/components/icon-button/icon-button";
import { cn } from "@/lib/cn";
import { focusRing } from "@/lib/control";
import { Add, ArrowReset, Subtract } from "@/lib/icons";
import { usePanZoom, type PanZoomBox } from "@/lib/pan-zoom";
import { useUiStrings } from "@/lib/ui-strings";

// A diagram whose nodes the caller has placed and draws itself (an ER diagram's tables, a query
// plan's steps); GraphView lays out and draws small labelled nodes on its own. Both pan and zoom
// with @/lib/pan-zoom. Base UI has no diagram primitive: the edges are SVG, the nodes are buttons.

/** Classes per variant prop. The manifest's `variants` lists the same keys; a test compares them. */
export const diagramCanvasVariants = {} as const;

/** How an edge meets its node: a bar for one, a crow's foot for many. */
export type DiagramEnd = "one" | "many";

/** The ends as SVG paths in a 12 x 12 box whose right edge touches the node (for an export). */
export const DIAGRAM_ENDS: Record<DiagramEnd, string> = { one: "M6 1V11", many: "M0 6L12 1M0 6L12 11" };

/** A node, placed (px at zoom 1). */
export interface DiagramCanvasNode extends PanZoomBox {
  id: string;
  /** Its accessible name. */
  label: string;
  /** A dashed border: a node that is not itself part of what the diagram shows. */
  dashed?: boolean;
  /** A coloured border: a node that came, goes or differs. Say it in `label` too. */
  tone?: "success" | "warning" | "danger";
}

export interface DiagramCanvasEdge {
  id: string;
  source: string;
  target: string;
  /** The SVG path from the source to the target. */
  path: string;
  sourceEnd?: DiagramEnd;
  targetEnd?: DiagramEnd;
  /** A coloured line: an edge that came, goes or differs. Say it in `label` too. */
  tone?: "success" | "warning" | "danger";
  /** A dashed line: an edge that is not itself part of what the diagram shows. */
  dashed?: boolean;
  /** The edge in words, for the text list; "source to target" when missing. */
  label?: string;
}

export interface DiagramCanvasProps<N extends DiagramCanvasNode = DiagramCanvasNode> {
  nodes?: readonly N[];
  edges?: readonly DiagramCanvasEdge[];
  /** Draws a node's content (its label when missing); keep the function between renders. No control inside: the node is a button. */
  renderNode?: (node: N) => ReactNode;
  /** The selected node: its edges are drawn in the accent. */
  selectedId?: string | null;
  /** A click or Space on a node; `null` for Escape. */
  onNodeSelect?: (id: string | null) => void;
  /** Enter or a double-click on a node. */
  onNodeOpen?: (id: string) => void;
  /** The map of the whole diagram at the bottom right. */
  minimap?: boolean;
  /** More controls after the zoom buttons. */
  tools?: ReactNode;
  /** A view the person moved stays when the nodes change; when this changes, the diagram is fitted in view again. */
  fitKey?: string;
  /** The part of the diagram in view, each time it changes (px at zoom 1). */
  onViewChange?: (view: PanZoomBox) => void;
  /** The diagram's accessible name. */
  "aria-label"?: string;
  /** Extra classes on the root; give it a height. */
  className?: string;
  ref?: Ref<HTMLDivElement>;
}

/** Exported for tests. */
export const DIAGRAM = { margin: 24, underTools: 8, minZoom: 0.05, maxZoom: 2, mapWidth: 168, mapHeight: 104 } as const;

const classes = {
  root: "relative isolate min-h-panel-xs w-full overflow-clip bg-canvas font-sans text-body-1 text-fg select-none",
  // Clipped, not hidden: a hidden box scrolls when a node outside it takes the focus.
  viewport: "absolute inset-0 cursor-grab touch-none overflow-clip data-panning:cursor-grabbing",
  canvas: "absolute top-0 left-0 origin-top-left",
  svg: "pointer-events-none absolute top-0 left-0 overflow-visible",
  edge: "fill-none stroke-border-strong data-[tone=success]:stroke-success-border data-[tone=warning]:stroke-warning-border data-[tone=danger]:stroke-danger-border data-active:stroke-accent-compound",
  end: "fill-none stroke-fg-muted",
  endOn: "fill-none stroke-accent-compound",
  node: [
    "absolute block cursor-pointer overflow-hidden rounded-md border border-border bg-surface text-start text-caption-1 text-fg shadow-layer",
    "data-dashed:border-dashed data-dashed:bg-canvas data-dashed:shadow-none",
    "data-[tone=success]:border-success-border data-[tone=warning]:border-warning-border data-[tone=danger]:border-danger-border",
    "data-selected:border-accent-compound data-selected:shadow-flyout",
    focusRing,
  ],
  tools: "absolute top-0 left-0 m-inset-sm flex max-w-full flex-wrap items-center gap-inline-xs rounded-lg border border-border-subtle bg-surface p-inset-xs shadow-flyout",
  zoom: "min-w-control-lg text-center text-caption-1 text-fg-muted tabular-nums",
  map: "absolute right-0 bottom-0 m-inset-sm cursor-pointer overflow-hidden rounded-md border border-border-subtle bg-surface shadow-layer",
  mapNode: "fill-border-strong data-selected:fill-accent-compound",
  mapView: "fill-none stroke-accent-compound",
  empty: "flex h-full min-h-panel-xs items-center justify-center p-inset-md text-body-1 text-fg-muted",
  hidden: "sr-only",
} as const;

const ARROWS: Record<string, readonly [number, number]> = { ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] };
const NONE: readonly never[] = [];
const labelOf = (n: DiagramCanvasNode): ReactNode => n.label;

/** The node an arrow key goes to: of those joined to `id`, the nearest one on that side. Exported for tests. */
export function nodeTowards(nodes: readonly DiagramCanvasNode[], edges: readonly DiagramCanvasEdge[], id: string, key: string): string | undefined {
  const way = ARROWS[key];
  const from = nodes.find((n) => n.id === id);
  if (!way || !from) return undefined;
  const joined = new Set(edges.flatMap((e) => (e.source === id ? [e.target] : e.target === id ? [e.source] : [])));
  let best: { id: string; cost: number } | undefined;
  for (const n of nodes) {
    if (n.id === id || !joined.has(n.id)) continue;
    const dx = n.x + n.width / 2 - from.x - from.width / 2;
    const dy = n.y + n.height / 2 - from.y - from.height / 2;
    const along = dx * way[0] + dy * way[1];
    if (along <= 0) continue;
    const cost = along + 2 * Math.abs(dx * way[1] + dy * way[0]);
    if (!best || cost < best.cost) best = { id: n.id, cost };
  }
  return best?.id;
}

/** Placed nodes joined by edges, with pan, zoom, a minimap and keyboard navigation between the nodes. */
export function DiagramCanvas<N extends DiagramCanvasNode = DiagramCanvasNode>({ nodes = NONE, edges = NONE, renderNode = labelOf, selectedId = null, onNodeSelect, onNodeOpen, minimap = false, tools, fitKey, onViewChange, "aria-label": ariaLabelProp, className, ref }: DiagramCanvasProps<N>) {
  const { s } = useUiStrings();
  const ariaLabel = ariaLabelProp ?? s.diagram;
  const markerId = useId().replace(/:/g, "");
  const nodeRefs = useRef(new Map<string, HTMLButtonElement>());
  const width = Math.max(0, ...nodes.map((n) => n.x + n.width)) + DIAGRAM.margin;
  const height = Math.max(0, ...nodes.map((n) => n.y + n.height)) + DIAGRAM.margin;
  const toolsRef = useRef<HTMLDivElement>(null);
  const coveredTop = () => (toolsRef.current ? toolsRef.current.offsetTop + toolsRef.current.offsetHeight + DIAGRAM.underTools : 0);
  const { viewportRef, view, size, panning, fit, zoomBy, centreOn, reveal, drag } = usePanZoom({ width, height, minZoom: DIAGRAM.minZoom, maxZoom: DIAGRAM.maxZoom, drawing: nodes, keepMoved: true, fitKey, coveredTop });

  const inView = useMemo<PanZoomBox>(() => ({ x: -view.x / view.k, y: -view.y / view.k, width: size.width / view.k, height: size.height / view.k }), [view, size]);
  const latest = useRef({ onViewChange, onNodeSelect, onNodeOpen });
  latest.current = { onViewChange, onNodeSelect, onNodeOpen };
  useEffect(() => {
    latest.current.onViewChange?.(inView);
  }, [inView]);

  const pressable = onNodeSelect !== undefined;
  // Panning and zooming only move the canvas: hundreds of nodes are not rendered again for it.
  const drawing = useMemo(() => {
    const names = new Map(nodes.map((n) => [n.id, n.label]));
    const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
      if (event.key === "Enter" && latest.current.onNodeOpen) latest.current.onNodeOpen(id);
      else if (event.key === "Escape" && latest.current.onNodeSelect) latest.current.onNodeSelect(null);
      else if (event.key in ARROWS) {
        const next = nodeTowards(nodes, edges, id, event.key);
        if (next !== undefined) nodeRefs.current.get(next)?.focus({ preventScroll: true });
      } else return;
      event.preventDefault();
    };
    const marker = (end: DiagramEnd, on: boolean) => (
      <marker key={`${end}${on}`} id={`${markerId}-${end}${on ? "-on" : ""}`} viewBox="0 0 12 12" refX="12" refY="6" markerWidth="12" markerHeight="12" markerUnits="userSpaceOnUse" orient="auto-start-reverse">
        <path d={DIAGRAM_ENDS[end]} strokeWidth={1.5} className={on ? classes.endOn : classes.end} />
      </marker>
    );
    const end = (kind: DiagramEnd | undefined, on: boolean) => (kind ? `url(#${markerId}-${kind}${on ? "-on" : ""})` : undefined);
    return {
      canvas: (
        <>
          <svg className={classes.svg} width={width} height={height} aria-hidden="true" focusable="false">
            <defs>{(["one", "many"] as const).flatMap((kind) => [marker(kind, false), marker(kind, true)])}</defs>
            {edges.map((e) => {
              const on = selectedId !== null && (e.source === selectedId || e.target === selectedId);
              return <path key={e.id} data-slot="diagram-canvas-edge" d={e.path} data-active={on ? "" : undefined} data-tone={on ? undefined : e.tone} strokeWidth={on ? 2 : e.tone ? 1.75 : 1.25} strokeDasharray={e.dashed ? "4 3" : undefined} markerStart={end(e.sourceEnd, on)} markerEnd={end(e.targetEnd, on)} className={classes.edge} />;
            })}
          </svg>
          {nodes.map((n) => (
            <button
              key={n.id}
              type="button"
              ref={(el) => {
                if (el) nodeRefs.current.set(n.id, el);
                else nodeRefs.current.delete(n.id);
              }}
              data-slot="diagram-canvas-node"
              data-node={n.id}
              data-selected={selectedId === n.id ? "" : undefined}
              data-dashed={n.dashed ? "" : undefined}
              data-tone={selectedId === n.id ? undefined : n.tone}
              aria-pressed={pressable ? selectedId === n.id : undefined}
              aria-label={n.label}
              className={cn(classes.node)}
              style={{ left: n.x, top: n.y, width: n.width, height: n.height }}
              onFocus={(event) => event.currentTarget.matches(":focus-visible") && reveal(n)}
              onClick={() => latest.current.onNodeSelect?.(n.id)}
              onDoubleClick={() => latest.current.onNodeOpen?.(n.id)}
              onKeyDown={(event) => onKeyDown(event, n.id)}
            >
              {renderNode(n)}
            </button>
          ))}
        </>
      ),
      list: (
        <ul className={classes.hidden} aria-label={s.graphEdges(ariaLabel)}>
          {edges.map((e) => (
            <li key={e.id}>{e.label ?? s.graphEdge(names.get(e.source) ?? e.source, names.get(e.target) ?? e.target)}</li>
          ))}
        </ul>
      ),
    };
  }, [nodes, edges, renderNode, selectedId, pressable, width, height, markerId, reveal, s, ariaLabel]);

  const onViewportKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "+" || event.key === "=") zoomBy(1.2);
    else if (event.key === "-" || event.key === "_") zoomBy(1 / 1.2);
    else if (event.key === "0") fit();
    else return;
    event.preventDefault();
  };

  const scale = Math.min(DIAGRAM.mapWidth / width, DIAGRAM.mapHeight / height);
  const onMap = (event: PointerEvent<SVGSVGElement>) => {
    if (event.type === "pointermove" && event.buttons !== 1) return;
    const box = event.currentTarget.getBoundingClientRect();
    centreOn((event.clientX - box.left) / scale, (event.clientY - box.top) / scale);
  };

  if (nodes.length === 0) {
    return (
      <div ref={ref} data-slot="diagram-canvas" data-empty="" className={cn(classes.root, className)} role="group" aria-label={ariaLabel}>
        <p className={classes.empty}>{s.noNodes}</p>
      </div>
    );
  }

  return (
    <div ref={ref} data-slot="diagram-canvas" className={cn(classes.root, className)} role="group" aria-roledescription={s.diagramRole} aria-label={ariaLabel}>
      {/* Before the nodes, so that Tab reaches the tools first. */}
      <div ref={toolsRef} data-slot="diagram-canvas-tools" role="group" aria-label={s.diagramTools} className={cn(classes.tools, "z-10")}>
        <IconButton aria-label={s.fit} title={`${s.fit} · 0`} size="small" onClick={fit}>
          <Icon icon={ArrowReset} />
        </IconButton>
        <IconButton aria-label={s.zoomOut} title={`${s.zoomOut} · −`} size="small" onClick={() => zoomBy(1 / 1.2)}>
          <Icon icon={Subtract} />
        </IconButton>
        <span data-slot="diagram-canvas-zoom" className={classes.zoom}>
          {Math.round(view.k * 100)} %
        </span>
        <IconButton aria-label={s.zoomIn} title={`${s.zoomIn} · +`} size="small" onClick={() => zoomBy(1.2)}>
          <Icon icon={Add} />
        </IconButton>
        {tools}
      </div>
      <div ref={viewportRef} data-slot="diagram-canvas-viewport" data-panning={panning ? "" : undefined} className={cn(classes.viewport)} {...drag} onKeyDown={onViewportKeyDown}>
        <div data-slot="diagram-canvas-canvas" className={classes.canvas} style={{ width, height, transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})` }}>
          {drawing.canvas}
        </div>
      </div>
      {drawing.list}
      {minimap ? (
        <svg data-slot="diagram-canvas-map" aria-hidden="true" focusable="false" width={width * scale} height={height * scale} viewBox={`0 0 ${width} ${height}`} className={classes.map} onPointerDown={onMap} onPointerMove={onMap}>
          {nodes.map((n) => (
            <rect key={n.id} x={n.x} y={n.y} width={n.width} height={n.height} rx={2 / scale} data-selected={selectedId === n.id ? "" : undefined} className={classes.mapNode} />
          ))}
          <rect data-slot="diagram-canvas-map-view" x={inView.x} y={inView.y} width={inView.width} height={inView.height} strokeWidth={2 / scale} className={classes.mapView} />
        </svg>
      ) : null}
    </div>
  );
}
