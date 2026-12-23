// The design rules on a sample screen: a numbered mark at every place a rule applies to, and its text
// when a person points at the number or presses it. Where a rule points is the block's own data
// (`places` in packages/ui/src/blocks/blocks.ts); the text is the guidelines' (rules.generated.ts).
// The marks lie over the scaled sample, never in it, and go where they cover no words.
import type { Block, BlockPlace } from "@/blocks";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/popover/popover";
import { useEffect, useState } from "react";
import { type RuleId, RuleText, ruleOf } from "../parts.tsx";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}
type Edges = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

interface Mark {
  readonly rule: string;
  readonly n: number;
  readonly x: number;
  readonly y: number;
  readonly places: readonly Box[];
  /** From the edge of the mark to its place, when it stands apart. */
  readonly tie: readonly [number, number, number, number];
}

const overlap = (a: Box, b: Box) => Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
const around = (list: readonly Box[]): Box => {
  const [x, y] = [Math.min(...list.map((r) => r.x)), Math.min(...list.map((r) => r.y))];
  return { x, y, w: Math.max(...list.map((r) => r.x + r.w)) - x, h: Math.max(...list.map((r) => r.y + r.h)) - y };
};
function wordBoxes(node: Node): DOMRect[] {
  const range = document.createRange();
  range.selectNodeContents(node);
  return typeof range.getClientRects === "function" ? [...range.getClientRects()] : [];
}
/** A line of words is as wide as its words, a button or a card as wide as its box. */
function edgesOf(element: Element): Edges {
  const words = element.matches("span:not([data-slot]), p, label, h1, h2, h3, h4, th, td") ? wordBoxes(element) : [];
  if (words.length === 0) return element.getBoundingClientRect();
  return { left: Math.min(...words.map((r) => r.left)), top: Math.min(...words.map((r) => r.top)), right: Math.max(...words.map((r) => r.right)), bottom: Math.max(...words.map((r) => r.bottom)) };
}
/** The part of a box that shows: cut by every parent that hides what runs over. */
function visible(element: Element, { left, top, right, bottom }: Edges, root: Element): Edges {
  for (let parent: Element | null = element; parent && parent !== root; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflowX === "visible") continue;
    const o = parent.getBoundingClientRect();
    [left, top, right, bottom] = [Math.max(left, o.left), Math.max(top, o.top), Math.min(right, o.right), Math.min(bottom, o.bottom)];
  }
  return { left, top, right, bottom };
}
/** From the edge of a mark to the nearest point of its place. */
function tieOf(mark: Box, place: Box): Mark["tie"] {
  const [cx, cy] = [mark.x + mark.w / 2, mark.y + mark.h / 2];
  const [x, y] = [Math.min(place.x + place.w, Math.max(place.x, cx)), Math.min(place.y + place.h, Math.max(place.y, cy))];
  const away = Math.hypot(x - cx, y - cy) || 1;
  const k = Math.min(1, mark.w / 2 / away);
  return [cx + (x - cx) * k, cy + (y - cy) * k, x, y];
}

const COVERS = "svg, img, button, input, textarea, [role=switch], [role=checkbox], [data-slot=badge], [data-slot=chart-legend] > li";

/** Works out where the marks of a sample go, in the pixels of `frame`. */
export function placeMarks(frame: HTMLElement, sample: Element, places: readonly BlockPlace[], size: number): Mark[] {
  const o = frame.getBoundingClientRect();
  const [W, H] = [frame.clientWidth, frame.clientHeight];
  if (W === 0 || H === 0) return [];
  const box = (r: Edges): Box => ({ x: r.left - o.left, y: r.top - o.top, w: r.right - r.left, h: r.bottom - r.top });
  const inside = (r: Box) => r.w > 0 && r.h > 0 && r.x < W - 4 && r.y < H - 4 && r.x + r.w > 4 && r.y + r.h > 4;
  const clip = (r: Box): Box => {
    const [x, y] = [Math.max(1, r.x), Math.max(1, r.y)];
    return { x, y, w: Math.min(W - 1, r.x + r.w) - x, h: Math.min(H - 1, r.y + r.h) - y };
  };
  // What a mark must not cover: words, icons, fields and buttons; behind an open dialog nothing counts.
  const front = sample.querySelector("[data-slot=sheet-content], [data-slot=alert-dialog-content], [data-slot=dialog-content]") ?? sample;
  const solid: Box[] = [];
  const words = document.createTreeWalker(front, NodeFilter.SHOW_TEXT);
  for (let node = words.nextNode(); node; node = words.nextNode()) {
    if (!node.textContent?.trim() || !node.parentElement) continue;
    for (const r of wordBoxes(node)) solid.push(box(visible(node.parentElement, r, sample)));
  }
  for (const element of front.querySelectorAll(COVERS)) solid.push(box(visible(element, element.getBoundingClientRect(), sample)));
  const busy = solid.filter(inside);

  // The numbers follow the whole screen, down and then across, so they stay the same while it scrolls.
  const starts = places.flatMap(({ rule, selector }) => {
    const first = sample.querySelector(selector);
    return first && first.getClientRects().length > 0 ? [{ rule, at: box(first.getBoundingClientRect()) }] : [];
  });
  const order = starts.sort((a, b) => Math.round((a.at.y - b.at.y) / 12) || a.at.x - b.at.x).map(({ rule }) => rule);

  const marks: Mark[] = [];
  const taken: Box[] = [];
  for (const { rule, selector, mark } of places) {
    const found = [...sample.querySelectorAll(selector)].flatMap((element) => {
      const whole = edgesOf(element);
      const part = visible(element, whole, sample);
      const r = box(part);
      return part.bottom - part.top < (whole.bottom - whole.top) * 0.6 || !inside(r) || r.y + r.h * 0.6 >= H ? [] : [clip(r)];
    });
    if (found.length === 0) continue;
    const outlined = mark ? [around(found)] : found;
    const p = mark === "first" ? found[0]! : outlined[0]!;
    const [m, gap, cx, cy] = [size, 3, p.x + p.w / 2 - size / 2, p.y + p.h / 2 - size / 2];
    let best: { x: number; y: number; cost: number } | undefined;
    const weigh = (x: number, y: number, order: number) => {
      const here = { x, y, w: m, h: m };
      const line = tieOf(here, p);
      const long = Math.hypot(line[2] - line[0], line[3] - line[1]);
      let crossed = 0;
      for (let at = 0; long > 4 && at < 1; at += 4 / long) {
        const [px, py] = [line[0] + (line[2] - line[0]) * at, line[1] + (line[3] - line[1]) * at];
        if (busy.some((r) => px > r.x && px < r.x + r.w && py > r.y && py < r.y + r.h)) crossed += 1;
      }
      const off = x < 2 || y < 2 || x + m > W - 2 || y + m > H - 2;
      const room = { x: x - 3, y: y - 3, w: m + 6, h: m + 6 };
      const cost = (off ? 1e6 : 0) + busy.reduce((sum, r) => sum + overlap(here, r), 0) * 100 + taken.reduce((sum, r) => sum + overlap(room, r), 0) * 400 + crossed * 20 + long + order / 4;
      if (!best || cost < best.cost) best = { x, y, cost };
    };
    const spots: [number, number][] = [
      [p.x + p.w + gap, cy], [p.x - m - gap, cy], [p.x + p.w - m, p.y - m - gap], [p.x, p.y - m - gap], [cx, p.y - m - gap],
      [p.x + p.w - m, p.y + p.h + gap], [p.x, p.y + p.h + gap], [cx, p.y + p.h + gap],
      [p.x + p.w - m / 2, p.y - m / 2], [p.x - m / 2, p.y - m / 2], [p.x + p.w - m / 2, p.y + p.h - m / 2], [p.x - m / 2, p.y + p.h - m / 2], [p.x + p.w - m - gap, cy],
    ];
    for (let dx = 8; dx <= 120; dx += 8) spots.push([p.x + p.w + gap + dx, cy], [p.x - m - gap - dx, cy]);
    spots.forEach(([x, y], i) => weigh(x, y, i));
    // No free place close by: the nearest free one around it.
    if (best!.cost > spots.length) {
      for (let dy = -72; dy <= p.h + 72; dy += 4) {
        for (let dx = -72; dx <= Math.min(p.w, 240) + 72; dx += 4) weigh(p.x + dx - m / 2, p.y + dy - m / 2, spots.length + Math.hypot(Math.max(0, -dx, dx - p.w), Math.max(0, -dy, dy - p.h)));
      }
    }
    if (best!.cost >= 1e6) continue;
    const { x, y } = best!;
    taken.push({ x, y, w: m, h: m });
    marks.push({ rule, x, y, places: outlined, tie: tieOf({ x, y, w: m, h: m }, p), n: order.indexOf(rule) + 1 });
  }
  return marks.sort((a, b) => a.n - b.n);
}

export interface RuleMarksProps {
  readonly block: Block;
  /** The box the sample is drawn in; the marks fill it. */
  readonly frame: HTMLElement;
  readonly scale: number;
  /** Something that moves the parts of the sample: the theme, its size. */
  readonly version: unknown;
  /** Side by side, the second sample's marks are for the pointer only. */
  readonly quiet?: boolean;
}

export function RuleMarks({ block, frame, scale, version, quiet = false }: RuleMarksProps) {
  const size = scale < 0.75 ? 16 : 20;
  const [marks, setMarks] = useState<readonly Mark[]>([]);
  const [open, setOpen] = useState<string>();

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const place = () => {
      const sample = frame.querySelector("[data-slot=block]");
      if (sample) setMarks(placeMarks(frame, sample, block.places, size));
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(place, 60);
    };
    const scrolled = () => {
      setOpen(undefined);
      soon();
    };
    place();
    // Again when what moves has come to rest: a sheet that slides in, a chart that measures itself.
    const later = [200, 700].map((ms) => setTimeout(place, ms));
    const sample = frame.querySelector("[data-studio-sample]");
    const watch = typeof MutationObserver === "undefined" || !sample ? undefined : new MutationObserver(soon);
    watch?.observe(sample!, { childList: true, subtree: true });
    sample?.addEventListener("scroll", scrolled, { capture: true, passive: true });
    void document.fonts?.ready.then(soon);
    return () => {
      clearTimeout(timer);
      later.forEach(clearTimeout);
      watch?.disconnect();
      sample?.removeEventListener("scroll", scrolled, { capture: true });
    };
  }, [block, frame, size, version]);

  return (
    <div data-rule-marks className="pointer-events-none absolute inset-0 overflow-hidden">
      {marks.map(({ rule, n, x, y, places, tie: [x1, y1, x2, y2] }) => {
        const text = ruleOf(rule);
        if (!text) return null;
        const long = Math.hypot(x2 - x1, y2 - y1);
        return (
          <span key={rule}>
            {open === rule
              ? places.map((p, i) => <span key={i} aria-hidden="true" className="absolute rounded-md border-2 border-fg shadow-raised" style={{ left: p.x - 3, top: p.y - 3, width: p.w + 6, height: p.h + 6 }} />)
              : null}
            {long > 6 ? <span aria-hidden="true" className="absolute h-0 origin-top-left border-t border-fg" style={{ left: x1, top: y1, width: long, transform: `rotate(${Math.atan2(y2 - y1, x2 - x1)}rad)` }} /> : null}
            <Popover open={open === rule} onOpenChange={(next: boolean) => setOpen((now) => (next ? rule : now === rule ? undefined : now))}>
              <PopoverTrigger
                openOnHover
                delay={80}
                closeDelay={200}
                data-rule={rule}
                tabIndex={quiet ? -1 : 0}
                aria-label={`Design rule ${n}: ${text.title}`}
                aria-description={text.text}
                className="pointer-events-auto absolute flex cursor-pointer items-center justify-center rounded-full border border-surface bg-fg p-0 text-caption-2-strong tabular-nums text-surface outline-none data-popup-open:outline-2 data-popup-open:outline-offset-1 data-popup-open:outline-fg data-popup-open:outline-solid focus-visible:outline-solid focus-visible:outline-[length:var(--by-ring-width)] focus-visible:outline-offset-[var(--by-ring-offset)] focus-visible:outline-ring"
                style={{ left: x, top: y, width: size, height: size }}
              >
                {n}
              </PopoverTrigger>
              <PopoverContent side="right" align="start" className="max-w-panel-xs text-body-1">
                <RuleText id={rule as RuleId} />
              </PopoverContent>
            </Popover>
          </span>
        );
      })}
    </div>
  );
}
