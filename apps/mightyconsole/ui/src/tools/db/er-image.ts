// The ER diagram as a file (DOC-19 §3.1): drawn again as SVG from the model, because the page's
// cards are HTML, in the theme's colours. Every name goes in as a text node, so it is escaped;
// nothing in the file points outside it. PNG is this SVG on a canvas (chart-image's `pngOf`).
import type { DiagramCanvasEdge, DiagramCanvasNode } from "@/components/ui/diagram-canvas";
import { DIAGRAM_ENDS } from "@/components/ui/diagram-canvas";
import { type IconDefinition, Key, Link } from "@/lib/icons";
import type { PanZoomBox } from "@/lib/pan-zoom";
import { tokenReader } from "@/lib/token-reader";
import { CARD, type ErCard } from "./er";

const NS = "http://www.w3.org/2000/svg";
const PAD = 12;

export interface ErNode extends DiagramCanvasNode {
  card: ErCard;
}

/** A name can hold characters no XML file may. */
const xmlText = (text: string) => text.replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "\u{FFFD}");

/** The widths of text, as the browser would draw it; estimated without a canvas (tests). */
function measurer(): (text: string, font: string) => number {
  const context = document.createElement("canvas").getContext("2d");
  return (text, font) => {
    if (!context) return text.length * 7;
    context.font = font;
    return context.measureText(text).width;
  };
}

/** `box`: only that part of the diagram, else all of it. `root` gives the theme's colours and fonts. */
export function erSvg(root: HTMLElement, nodes: readonly ErNode[], edges: readonly DiagramCanvasEdge[], words: { title: string; more(n: number): string; null: string }, box?: PanZoomBox): { text: string; width: number; height: number } {
  const tokens = tokenReader(root);
  const c = Object.fromEntries(
    Object.entries({ canvas: "--by-color-bg-canvas", card: "--by-color-bg-surface", head: "--by-color-bg-inset", border: "--by-color-border-default", line: "--by-color-border-strong", end: "--by-color-fg-muted", text: "--by-color-fg-default", subtle: "--by-color-fg-subtle", key: "--by-color-status-warning-fg" }).map(([k, v]) => [k, tokens.color(v)]),
  ) as Record<"canvas" | "card" | "head" | "border" | "line" | "end" | "text" | "subtle" | "key", string>;
  const sans = tokens.value("--by-font-sans") || "sans-serif";
  const mono = tokens.value("--by-font-mono") || "monospace";
  tokens.dispose();
  const measure = measurer();
  const fit = (text: string, room: number, font: string) => {
    if (measure(text, font) <= room) return text;
    const chars = [...text];
    while (chars.length > 0 && measure(`${chars.join("")}…`, font) > room) chars.pop();
    return `${chars.join("")}…`;
  };

  const view = box ?? { x: 0, y: 0, width: Math.max(...nodes.map((n) => n.x + n.width)) + 24, height: Math.max(...nodes.map((n) => n.y + n.height)) + 24 };
  const el = (parent: Element, name: string, attrs: Record<string, string | number>, text?: string) => {
    const child = document.createElementNS(NS, name);
    for (const [k, v] of Object.entries(attrs)) child.setAttribute(k, String(v));
    if (text !== undefined) child.textContent = xmlText(text);
    parent.append(child);
    return child;
  };
  const svg = document.createElementNS(NS, "svg");
  svg.setAttribute("width", String(Math.ceil(view.width)));
  svg.setAttribute("height", String(Math.ceil(view.height)));
  svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.width} ${view.height}`);
  svg.setAttribute("font-size", "12");
  svg.setAttribute("font-family", sans);
  el(svg, "title", {}, words.title);
  el(svg, "rect", { x: view.x, y: view.y, width: view.width, height: view.height, fill: c.canvas });
  const defs = el(svg, "defs", {});
  for (const [end, d] of Object.entries(DIAGRAM_ENDS)) {
    const marker = el(defs, "marker", { id: end, viewBox: "0 0 12 12", refX: 12, refY: 6, markerWidth: 12, markerHeight: 12, markerUnits: "userSpaceOnUse", orient: "auto-start-reverse" });
    el(marker, "path", { d, fill: "none", stroke: c.end, "stroke-width": 1.5 });
  }
  for (const e of edges) {
    el(svg, "path", { d: e.path, fill: "none", stroke: c.line, "stroke-width": 1.25, ...(e.sourceEnd ? { "marker-start": `url(#${e.sourceEnd})` } : {}), ...(e.targetEnd ? { "marker-end": `url(#${e.targetEnd})` } : {}) });
  }
  const glyph = (parent: Element, icon: IconDefinition, x: number, y: number, fill: string) => {
    const g = el(parent, "g", { transform: `translate(${x} ${y}) scale(0.75)`, fill });
    for (const d of icon.regular[16] ?? []) el(g, "path", { d });
  };
  for (const n of nodes) {
    const g = el(svg, "g", { transform: `translate(${n.x} ${n.y})`, fill: c.text });
    const title = el(g, "title", {});
    title.textContent = xmlText(n.card.title);
    el(g, "rect", { width: n.width, height: n.height, rx: 4, fill: n.dashed ? c.canvas : c.card, stroke: c.border, ...(n.dashed ? { "stroke-dasharray": "4 3" } : {}) });
    const font = `600 14px ${sans}`;
    el(g, "text", { x: PAD, y: 20, "font-size": 14, "font-weight": 600 }, fit(n.card.title, n.width - 2 * PAD, font));
    if (n.card.rows.length + n.card.more > 0) el(g, "path", { d: `M0 ${CARD.head}H${n.width}`, stroke: c.border });
    n.card.rows.forEach((row, i) => {
      const y = CARD.border + CARD.head + i * CARD.row;
      if (row.pk) glyph(g, Key, PAD, y + 5, c.key);
      else if (row.references.length > 0) glyph(g, Link, PAD, y + 5, c.subtle);
      let right = n.width - PAD;
      if (row.nullable) {
        el(g, "text", { x: right, y: y + 15, "text-anchor": "end", "font-style": "italic", fill: c.subtle }, words.null);
        right -= measure(words.null, `italic 12px ${sans}`) + 6;
      }
      const name = fit(row.name, (right - PAD - 18) * 0.6, `12px ${sans}`);
      const start = PAD + 18;
      el(g, "text", { x: start, y: y + 15 }, name);
      const type = fit(row.type, right - start - measure(name, `12px ${sans}`) - 8, `12px ${mono}`);
      el(g, "text", { x: right, y: y + 15, "text-anchor": "end", "font-family": mono, fill: c.subtle }, type);
    });
    if (n.card.more > 0) el(g, "text", { x: PAD + 18, y: n.height - 7, fill: c.subtle }, words.more(n.card.more));
  }
  return { text: new XMLSerializer().serializeToString(svg), width: view.width, height: view.height };
}
