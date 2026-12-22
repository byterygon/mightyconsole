// Where the ER diagram's cards and edges go (DOC-19 §3.1): dagre lays out each group of joined
// tables, referenced tables first; the groups, and the tables without relations, are then packed
// in rows, because dagre alone puts everything unrelated in one endless column. Runs in a Worker.
import dagre from "@dagrejs/dagre";

export interface LayoutNode {
  id: string;
  width: number;
  height: number;
}

export interface LayoutEdge {
  id: string;
  source: string;
  target: string;
  /** Where the edge meets each card, from its top. */
  sourceY: number;
  targetY: number;
}

export interface LayoutInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  direction: "LR" | "TB";
}

export interface Point {
  x: number;
  y: number;
}

export interface LayoutResult {
  /** Each card's top left corner, in reading order. */
  nodes: { id: string; x: number; y: number }[];
  /** Each edge's points, from its source. */
  edges: { id: string; points: Point[] }[];
}

/** A group whose ranks are this many times longer than all of them are deep is folded. */
const LONG = 1.5;

const GAP = { margin: 24, node: 28, rank: 88, group: 48, stub: 22 } as const;

interface Group {
  nodes: { id: string; x: number; y: number }[];
  bends: Map<string, Point[]>;
  width: number;
  height: number;
}

/**
 * Every table that references a hub is on one rank, an endless column (or row) in a large schema.
 * Such a group keeps dagre's ranks and their order, but a long rank is broken into several; its
 * edges then run straight, behind the cards between.
 */
function fold(g: Group, size: ReadonlyMap<string, LayoutNode>, direction: LayoutInput["direction"]): Group {
  const down = direction === "LR";
  if ((down ? g.height / g.width : g.width / g.height) <= LONG) return g;
  // `along`: in a rank's direction; `deep`: from rank to rank.
  const cards = g.nodes.map(({ id, x, y }) => {
    const { width, height } = size.get(id)!;
    return down ? { id, along: height, deep: width, rank: Math.round(x + width / 2), at: y } : { id, along: width, deep: height, rank: Math.round(y + height / 2), at: x };
  });
  cards.sort((a, b) => a.rank - b.rank || a.at - b.at);
  const area = cards.reduce((sum, c) => sum + (c.along + GAP.node) * (c.deep + GAP.rank), 0);
  const most = Math.max(Math.sqrt(down ? area / LONG : area * LONG), ...cards.map((c) => c.along));
  const lines: { cards: typeof cards; along: number; deep: number }[] = [];
  for (const c of cards) {
    const line = lines.at(-1);
    if (line && line.cards[0]!.rank === c.rank && line.along + GAP.node + c.along <= most) {
      line.cards.push(c);
      line.along += GAP.node + c.along;
      line.deep = Math.max(line.deep, c.deep);
    } else lines.push({ cards: [c], along: c.along, deep: c.deep });
  }
  const longest = Math.max(...lines.map((l) => l.along));
  let deep = 0;
  const nodes = lines.flatMap((l) => {
    let along = (longest - l.along) / 2;
    const placed = l.cards.map((c) => {
      const p = { id: c.id, x: down ? deep : along, y: down ? along : deep };
      along += c.along + GAP.node;
      return p;
    });
    deep += l.deep + GAP.rank;
    return placed;
  });
  deep -= GAP.rank;
  return { nodes, bends: new Map(), width: down ? deep : longest, height: down ? longest : deep };
}

function layGroup(ids: readonly string[], own: readonly LayoutEdge[], size: ReadonlyMap<string, LayoutNode>, direction: LayoutInput["direction"]): Group {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: direction, nodesep: GAP.node, ranksep: GAP.rank, edgesep: 12 });
  for (const id of ids) g.setNode(id, { width: size.get(id)!.width, height: size.get(id)!.height });
  for (const e of own) g.setEdge(e.target, e.source, {}, e.id);
  dagre.layout(g);
  const placed = ids.map((id) => {
    const v = g.node(id) as { x: number; y: number };
    const n = size.get(id)!;
    return { id, x: v.x - n.width / 2, y: v.y - n.height / 2 };
  });
  placed.sort((a, b) => a.x - b.x || a.y - b.y);
  const graph = g.graph() as { width?: number; height?: number };
  // dagre's first and last points are on the cards' borders and the next to them where two
  // neighbouring ranks meet; only an edge past a rank has others, which lead it around the cards.
  const bends = new Map(own.map((e) => [e.id, (((g.edge(e.target, e.source, e.id) as { points?: Point[] }).points ?? []).slice(1, -1) as Point[]).reverse()]));
  return { nodes: placed, bends, width: graph.width ?? 0, height: graph.height ?? 0 };
}

export function layoutEr({ nodes, edges, direction }: LayoutInput): LayoutResult {
  const size = new Map(nodes.map((n) => [n.id, n]));
  const whole = new dagre.graphlib.Graph({ multigraph: true });
  for (const n of nodes) whole.setNode(n.id, {});
  // A key of a table to itself does not place it; its loop is drawn below.
  const placing = edges.filter((e) => e.source !== e.target && size.has(e.source) && size.has(e.target));
  for (const e of placing) whole.setEdge(e.target, e.source, {}, e.id);

  const groups = dagre.graphlib.alg.components(whole).map((ids): Group => {
    if (ids.length === 1) {
      const n = size.get(ids[0]!)!;
      return { nodes: [{ id: n.id, x: 0, y: 0 }], bends: new Map(), width: n.width, height: n.height };
    }
    const inside = new Set(ids);
    return fold(layGroup(ids, placing.filter((e) => inside.has(e.source)), size, direction), size, direction);
  });

  const alone = (g: Group) => (g.nodes.length === 1 ? 1 : 0);
  groups.sort((a, b) => alone(a) - alone(b) || (alone(a) ? 0 : b.height - a.height));
  const area = groups.reduce((sum, g) => sum + (g.width + GAP.group) * (g.height + GAP.group), 0);
  const limit = Math.max(Math.sqrt(area * 1.8), ...groups.map((g) => g.width));
  const at = new Map<string, Point>();
  const bends = new Map<string, Point[]>();
  const order: LayoutResult["nodes"] = [];
  let x = 0;
  let y = 0;
  let tallest = 0;
  for (const g of groups) {
    if (x > 0 && x + g.width > limit) {
      x = 0;
      y += tallest + GAP.group;
      tallest = 0;
    }
    const dx = GAP.margin + x;
    const dy = GAP.margin + y;
    for (const n of g.nodes) {
      at.set(n.id, { x: n.x + dx, y: n.y + dy });
      order.push({ id: n.id, x: n.x + dx, y: n.y + dy });
    }
    for (const [id, points] of g.bends) bends.set(id, points.map((p) => ({ x: p.x + dx, y: p.y + dy })));
    x += g.width + GAP.group;
    tallest = Math.max(tallest, g.height);
  }

  return {
    nodes: order,
    edges: edges.flatMap((e) => {
      const from = at.get(e.source);
      const to = at.get(e.target);
      if (!from || !to) return [];
      const a = size.get(e.source)!;
      const b = size.get(e.target)!;
      // Facing sides; cards over one another (and a table to itself) both use their right side.
      const toRight = to.x >= from.x + a.width;
      const toLeft = to.x + b.width <= from.x;
      const side = (left: boolean, p: Point, n: LayoutNode, dy: number): [Point, Point] => {
        const px = left ? p.x : p.x + n.width;
        return [{ x: px, y: p.y + dy }, { x: px + (left ? -GAP.stub : GAP.stub), y: p.y + dy }];
      };
      const [start, startStub] = side(toLeft, from, a, e.sourceY);
      const [end, endStub] = side(toRight, to, b, e.targetY);
      const middle = bends.get(e.id) ?? [];
      return [{ id: e.id, points: [start, startStub, ...(middle.length > 1 ? middle : []), endStub, end] }];
    }),
  };
}
