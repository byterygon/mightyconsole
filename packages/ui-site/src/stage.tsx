// A stage shows the chosen theme inside the frame, which keeps the default look. What stands on it:
// a live example, a component with one property changed, a block, a small picture of either.
import { Component, type ComponentProps, type ComponentType, type CSSProperties, type MouseEvent, type ReactElement, type ReactNode, cloneElement, isValidElement, useCallback, useLayoutEffect, useRef, useState } from "react";
import { Alert, AlertTitle } from "@/components/alert/alert";
import { type Block } from "./blocks.ts";
import type { ComponentDoc, ExampleKind } from "./data.ts";
import { exampleOf } from "./examples.ts";
import { useSite } from "./site.ts";

/** The attribute the chosen theme's scoped CSS is written for (theme.ts, app.tsx). */
export const STAGE_ATTRIBUTE = "data-stage";

/** A link in an example leads nowhere: it would leave the page. */
const holdLinks = (event: MouseEvent) => {
  if (event.target instanceof Element && event.target.closest("a[href]")) event.preventDefault();
};

export function Stage({ children, ...props }: ComponentProps<"div">) {
  const { mode, density } = useSite();
  return (
    <div {...{ [STAGE_ATTRIBUTE]: "" }} data-theme={mode} data-density={density} onClick={holdLinks} {...props}>
      {children}
    </div>
  );
}

/** An example that throws leaves the rest of the page alone and says so. */
export class Guard extends Component<{ what?: string; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Alert intent="danger" className="w-full">
        <AlertTitle>Unable to draw this {this.props.what ?? "example"}. The rest of the page is not affected.</AlertTitle>
      </Alert>
    );
  }
}

/** The minimal example with some props of the component changed: how a variant or a state is drawn. */
function Changed({ Example, props }: { Example: ComponentType; props: Record<string, unknown> }) {
  // Called, not rendered: its root element is the component (`vary`), and that is what changes.
  const element = (Example as () => unknown)();
  return isValidElement(element) ? cloneElement(element as ReactElement<Record<string, unknown>>, props) : null;
}

export function LiveExample({ of, kind, props }: { of: ComponentDoc; kind: ExampleKind; props?: Record<string, unknown> }) {
  const Example = exampleOf(of, kind);
  return <Guard key={kind}>{Example ? props ? <Changed Example={Example} props={props} /> : <Example /> : <Missing name={of.examples[kind].id} />}</Guard>;
}
function Missing({ name }: { name: string }): never {
  throw new Error(`no example ${name}`);
}

export const LiveBlock = ({ block: { component: Shown, preview }, long = false }: { block: Block; long?: boolean }) => (
  <Guard what="block">
    <Shown {...preview} contained long={long} />
  </Guard>
);

/** True once the element has come near the view; it stays true. */
export function useSeen<T extends Element>() {
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  const observer = useRef<IntersectionObserver | null>(null);
  const ref = useCallback((element: T | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element || typeof IntersectionObserver === "undefined") return;
    observer.current = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setSeen(true);
        observer.current?.disconnect();
      },
      { rootMargin: "300px" },
    );
    observer.current.observe(element);
  }, []);
  return [seen, ref] as const;
}

// Drawn wider and scaled down, so that no label is cut.
const PICTURE_WIDTH: Readonly<Record<string, number>> = { stepper: 460, timeline: 460, tabs: 400, sidebar: 420, breadcrumb: 300, pagination: 300, "data-grid": 560, "graph-view": 460, "code-editor": 420, "sql-editor": 420, terminal: 420 };

/** A small picture of a component: its smallest example, scaled to fit. It takes no focus and no click. */
export function Picture({ of }: { of: ComponentDoc }) {
  const [seen, seenRef] = useSeen<HTMLDivElement>();
  const inner = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ width: PICTURE_WIDTH[of.name] ?? 300 });
  useLayoutEffect(() => {
    const element = inner.current;
    const box = element?.parentElement;
    if (!seen || !element || !box || typeof ResizeObserver === "undefined") return undefined;
    const fit = () => {
      const width = PICTURE_WIDTH[of.name] ?? Math.min(300, box.clientWidth - 24);
      const wide = Math.min(1, (box.clientWidth - 24) / Math.max(1, element.scrollWidth));
      const tall = (box.clientHeight - 20) / Math.max(1, element.offsetHeight);
      // A tall one keeps a readable size and shows its top.
      const transform = tall < 0.66 ? `translateY(${12 - box.clientHeight / 2}px) scale(${Math.min(wide, 0.72)}) translateX(-50%)` : `scale(${Math.min(wide, tall)}) translate(-50%, -50%)`;
      setStyle((now) => (now.width === width && now.transform === transform ? now : { width, transform }));
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(element);
    watch.observe(box);
    return () => watch.disconnect();
  }, [seen, of.name]);
  return (
    <Stage ref={seenRef} className="s-pic" aria-hidden="true" inert>
      <div ref={inner} className="s-fit" style={style}>
        {seen ? <LiveExample of={of} kind="minimal" /> : null}
      </div>
    </Stage>
  );
}

/** A small picture of a block: the block at the width of a small window, scaled down. */
export function BlockPicture({ block, height }: { block: Block; height?: number }) {
  const [seen, seenRef] = useSeen<HTMLDivElement>();
  const inner = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties>({ width: 960, height: 640 });
  useLayoutEffect(() => {
    const box = inner.current?.parentElement;
    if (!box || typeof ResizeObserver === "undefined") return undefined;
    const fit = () => {
      if (box.clientWidth === 0) return;
      const full = box.clientWidth > 460 ? 1280 : 960;
      const scale = box.clientWidth / full;
      setStyle({ width: full, height: Math.ceil(box.clientHeight / scale), transform: `scale(${scale})` });
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box);
    return () => watch.disconnect();
  }, []);
  return (
    <Stage ref={seenRef} className="s-pic" aria-hidden="true" inert {...(height === undefined ? {} : { style: { height } })}>
      <div ref={inner} className="s-whole" style={style}>
        {seen ? <LiveBlock block={block} /> : null}
      </div>
    </Stage>
  );
}
