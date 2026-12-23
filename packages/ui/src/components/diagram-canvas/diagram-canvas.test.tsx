import { createRef, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { act, axeViolations, cleanup, render } from "../../../test/render.tsx";
import { DIAGRAM, DiagramCanvas, type DiagramCanvasEdge, type DiagramCanvasNode, nodeTowards } from "./diagram-canvas";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const at = (id: string, x: number, y: number): DiagramCanvasNode => ({ id, label: `table ${id}`, x, y, width: 100, height: 40 });
// b is right of a, c right and far below it, d joined to nothing.
const NODES = [at("a", 0, 0), at("b", 200, 10), at("c", 200, 400), at("d", 0, 400)];
const EDGES: DiagramCanvasEdge[] = [
  { id: "ab", source: "a", target: "b", path: "M100 20L200 30", sourceEnd: "many", targetEnd: "one", label: "a.b_id references b.id" },
  { id: "ac", source: "a", target: "c", path: "M100 20L200 420" },
  { id: "aa", source: "a", target: "a", path: "M100 10L100 30" },
];
const body = (n: DiagramCanvasNode) => <span>{`<b>${n.id}</b>`}</span>;
const node = (id: string) => document.querySelector<HTMLButtonElement>(`[data-node="${id}"]`)!;
const slot = <T extends Element = HTMLElement>(name: string) => document.querySelector<T>(`[data-slot="diagram-canvas-${name}"]`)!;
const keydown = (el: Element, key: string, init: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => void el.dispatchEvent(event));
  return event;
};
const transform = () => {
  const [, x, y, k] = /translate\((.+)px, (.+)px\) scale\((.+)\)/.exec(slot("canvas").style.transform)!;
  return { x: Number(x), y: Number(y), k: Number(k) };
};
const viewportOf = (width: number, height: number) => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(height);
};

describe("DiagramCanvas", () => {
  test("draws the nodes where they were placed, the edges with their ends, and the edges in words", () => {
    render(<DiagramCanvas nodes={NODES} edges={EDGES} renderNode={body} selectedId="b" onNodeSelect={() => {}} />);
    expect(node("c").style.left).toBe("200px");
    expect(node("c").textContent).toBe("<b>c</b>");
    expect(node("c").getAttribute("aria-label")).toBe("table c");
    expect(node("b").getAttribute("aria-pressed")).toBe("true");
    const edges = [...document.querySelectorAll('[data-slot="diagram-canvas-edge"]')];
    expect(edges.map((e) => e.hasAttribute("data-active"))).toEqual([true, false, false]);
    const [start, end] = ["marker-start", "marker-end"].map((m) => edges[0]!.getAttribute(m)!.slice(5, -1));
    expect(document.getElementById(start!)!.querySelector("path")).not.toBeNull();
    expect(document.getElementById(end!)).not.toBeNull();
    expect(start).not.toBe(end);
    expect(edges[1]!.hasAttribute("marker-start")).toBe(false);
    expect([...document.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["a.b_id references b.id", "table a to table c", "table a to table a"]);
  });

  test("an arrow goes to the nearest joined node on that side, never to one that is not joined", () => {
    expect(nodeTowards(NODES, EDGES, "a", "ArrowRight")).toBe("b");
    expect(nodeTowards(NODES, EDGES, "a", "ArrowDown")).toBe("b");
    expect(nodeTowards(NODES, EDGES.slice(1), "a", "ArrowDown")).toBe("c");
    expect(nodeTowards(NODES, EDGES, "a", "ArrowLeft")).toBeUndefined();
    expect(nodeTowards(NODES, EDGES, "d", "ArrowUp")).toBeUndefined();
    expect(nodeTowards(NODES, EDGES, "c", "ArrowLeft")).toBe("a");
  });

  test("keyboard: every node is a tab stop, arrows move the focus, Enter opens, Space selects, Escape clears", () => {
    const onNodeSelect = vi.fn();
    const onNodeOpen = vi.fn();
    render(<DiagramCanvas nodes={NODES} edges={EDGES} renderNode={body} onNodeSelect={onNodeSelect} onNodeOpen={onNodeOpen} />);
    expect(NODES.every((n) => node(n.id).tabIndex === 0)).toBe(true);
    node("a").focus();
    keydown(node("a"), "ArrowRight");
    expect(document.activeElement).toBe(node("b"));
    // Prevented: the browser would click the button as well, which selects.
    expect(keydown(node("b"), "Enter").defaultPrevented).toBe(true);
    expect(onNodeOpen).toHaveBeenCalledWith("b");
    expect(onNodeSelect).not.toHaveBeenCalled();
    expect(keydown(node("b"), " ").defaultPrevented).toBe(false);
    act(() => node("b").click());
    expect(onNodeSelect).toHaveBeenLastCalledWith("b");
    keydown(node("b"), "Escape");
    expect(onNodeSelect).toHaveBeenLastCalledWith(null);
  });

  test("a focused node out of view is brought into view", () => {
    viewportOf(150, 100);
    render(<DiagramCanvas nodes={NODES} edges={EDGES} renderNode={body} />);
    for (let i = 0; i < 12; i++) keydown(node("a"), "+");
    vi.spyOn(HTMLElement.prototype, "matches").mockReturnValue(true);
    act(() => node("c").focus());
    const v = transform();
    expect(v.x + 250 * v.k).toBeCloseTo(75);
    expect(v.y + 420 * v.k).toBeCloseTo((DIAGRAM.underTools + 100) / 2);
  });

  test("fits on first draw; zoom keys and buttons; browser shortcuts are left alone", () => {
    viewportOf(162, 1000);
    render(<DiagramCanvas nodes={NODES} edges={EDGES} renderNode={body} />);
    // 300 px of nodes and the margin in 162 px.
    expect(transform().k).toBeCloseTo(162 / (300 + DIAGRAM.margin));
    expect(slot("zoom").textContent).toBe("50 %");
    keydown(node("a"), "+");
    expect(slot("zoom").textContent).toBe("60 %");
    expect(keydown(node("a"), "+", { ctrlKey: true }).defaultPrevented).toBe(false);
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!.click());
    act(() => document.querySelector<HTMLButtonElement>('[aria-label="Zoom out"]')!.click());
    expect(slot("zoom").textContent).toBe("42 %");
    keydown(node("a"), "0");
    expect(slot("zoom").textContent).toBe("50 %");
  });

  test("nothing is fitted or revealed under the floating tools", () => {
    viewportOf(1000, 300);
    vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(12);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(44);
    const under = 56 + DIAGRAM.underTools;
    render(<DiagramCanvas nodes={NODES} edges={EDGES} renderNode={body} />);
    const fitted = transform();
    expect(fitted.k).toBeCloseTo((300 - under) / (440 + DIAGRAM.margin));
    expect(fitted.y).toBeCloseTo(under);
    // Panned until the first node is under the tools, but in the viewport.
    act(() => void slot("viewport").dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 30 })));
    vi.spyOn(HTMLElement.prototype, "matches").mockReturnValue(true);
    act(() => node("a").focus());
    expect(transform().y).toBeGreaterThanOrEqual(under);
  });

  test("a new fitKey fits a moved view again", () => {
    viewportOf(500, 500);
    let turn: (key: string) => void = () => {};
    function Turning() {
      const [fitKey, set] = useState("LR");
      turn = set;
      return <DiagramCanvas nodes={NODES} renderNode={body} fitKey={fitKey} />;
    }
    render(<Turning />);
    const before = transform();
    keydown(node("a"), "+");
    act(() => turn("TB"));
    expect(transform()).toEqual(before);
  });

  test("a view the person moved stays when the diagram changes; one they did not is fitted again", () => {
    viewportOf(500, 500);
    let show: (nodes: DiagramCanvasNode[]) => void = () => {};
    function Changing() {
      const [nodes, set] = useState(NODES);
      show = set;
      return <DiagramCanvas nodes={nodes} renderNode={body} />;
    }
    render(<Changing />);
    const before = transform();
    act(() => show([...NODES, at("e", 2000, 0)]));
    expect(transform().k).toBeLessThan(before.k);
    keydown(node("a"), "+");
    const moved = transform();
    act(() => show(NODES));
    expect(transform()).toEqual(moved);
  });

  test("the wheel pans, with Ctrl it zooms at the pointer and the page does not", () => {
    viewportOf(1000, 1000);
    const onViewChange = vi.fn();
    render(<DiagramCanvas nodes={NODES} renderNode={body} onViewChange={onViewChange} />);
    const start = transform();
    const wheel = (init: WheelEventInit) => {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
      act(() => void slot("viewport").dispatchEvent(event));
      return event.defaultPrevented;
    };
    wheel({ deltaX: 0, deltaY: 30 });
    expect(transform().y).toBe(start.y - 30);
    expect(wheel({ deltaY: -100, ctrlKey: true, clientX: 10, clientY: 20 })).toBe(true);
    expect(transform().k).toBeCloseTo(1.1);
    expect(onViewChange.mock.lastCall![0].x).toBeCloseTo(-transform().x / 1.1);
  });

  test("a press on the minimap centres that place", () => {
    viewportOf(200, 200);
    render(<DiagramCanvas nodes={NODES} renderNode={body} minimap />);
    const map = slot<SVGSVGElement>("map");
    expect(map.querySelectorAll("rect")).toHaveLength(NODES.length + 1);
    const scale = Math.min(DIAGRAM.mapWidth / 324, DIAGRAM.mapHeight / 464);
    act(() => void map.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: 250 * scale, clientY: 420 * scale })));
    const v = transform();
    expect(v.x + 250 * v.k).toBeCloseTo(100);
    expect(v.y + 420 * v.k).toBeCloseTo(100);
  });

  test("a tone marks a node and an edge until they are selected; a dashed edge has dashes", () => {
    const nodes = NODES.map((n, i) => (i === 0 ? { ...n, tone: "success" as const } : n));
    const edges = EDGES.map((e, i) => (i === 0 ? { ...e, tone: "danger" as const, dashed: true } : e));
    const first = render(<DiagramCanvas nodes={nodes} edges={edges} renderNode={body} />).container;
    const tones = (root: Element) => [...root.querySelectorAll('[data-slot="diagram-canvas-node"][data-tone], [data-slot="diagram-canvas-edge"][data-tone]')].map((el) => el.getAttribute("data-tone")).sort();
    expect(tones(first)).toEqual(["danger", "success"]);
    expect(first.querySelectorAll("path[stroke-dasharray]")).toHaveLength(1);
    const picked = render(<DiagramCanvas nodes={nodes} edges={edges} renderNode={body} selectedId={nodes[0]!.id} />).container;
    expect(tones(picked)).not.toContain("success");
  });

  test("no nodes says so; the ref reaches the root", () => {
    const ref = createRef<HTMLDivElement>();
    render(<DiagramCanvas ref={ref} nodes={[]} renderNode={body} />);
    expect(ref.current!.textContent).toBe("No nodes to draw.");
  });

  test("has no axe violations", async () => {
    const { container } = render(<DiagramCanvas aria-label="Diagram of public" nodes={NODES} edges={EDGES} renderNode={body} onNodeSelect={() => {}} minimap tools={<button type="button">Export</button>} />);
    expect(await axeViolations(container)).toEqual([]);
  });
});
