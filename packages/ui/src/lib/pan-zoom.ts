import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from "react";

// Pan and zoom of a drawing inside a clipped viewport, shared by GraphView and DiagramCanvas:
// drag the background or use the wheel to pan, Ctrl or Cmd and the wheel to zoom at the pointer.

export interface PanZoomView {
  x: number;
  y: number;
  /** The scale: 1 is the drawing's own size. */
  k: number;
}

export interface PanZoomBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PanZoomOptions {
  /** The drawing's size at zoom 1. */
  width: number;
  height: number;
  minZoom: number;
  maxZoom: number;
  /** Something that changes with the drawing: it is fitted in view again. */
  drawing: unknown;
  /** A view the person moved stays when the drawing or the viewport changes, until they fit it. */
  keepMoved?: boolean;
  /** When it changes, the drawing is fitted again, also over a view the person moved. */
  fitKey?: unknown;
  /** How much of the viewport's top is covered (a floating toolbar), in px: nothing is fitted or revealed under it. */
  coveredTop?: () => number;
}

const NOTHING = () => 0;

export function usePanZoom({ width, height, minZoom, maxZoom, drawing, keepMoved = false, fitKey, coveredTop = NOTHING }: PanZoomOptions) {
  const [el, viewportRef] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<PanZoomView>({ x: 0, y: 0, k: 1 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [panning, setPanning] = useState(false);
  const pan = useRef<{ x: number; y: number; vx: number; vy: number; id: number } | null>(null);
  const moved = useRef(false);
  const fitted = useRef(fitKey);
  const covered = useRef(coveredTop);
  covered.current = coveredTop;

  const fit = useCallback(() => {
    moved.current = false;
    const w = el?.clientWidth ?? 0;
    const h = el?.clientHeight ?? 0;
    if (w === 0 || h === 0 || width === 0) return setView({ x: 0, y: 0, k: 1 });
    const top = covered.current();
    const k = Math.min(maxZoom, Math.max(minZoom, Math.min(1, w / width, (h - top) / height)));
    setView({ x: (w - width * k) / 2, y: top + (h - top - height * k) / 2, k });
  }, [el, width, height, minZoom, maxZoom]);

  // Fit when the drawing changes and when the viewport gets its size.
  const refit = useCallback(() => {
    if (!keepMoved || !moved.current) fit();
  }, [fit, keepMoved]);
  useLayoutEffect(() => {
    if (fitted.current !== fitKey) moved.current = false;
    fitted.current = fitKey;
    refit();
  }, [refit, drawing, fitKey]);
  useEffect(() => {
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      setSize({ width: el.clientWidth, height: el.clientHeight });
      refit();
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [el, refit]);

  const zoomBy = useCallback(
    (factor: number, at?: { x: number; y: number }) => {
      moved.current = true;
      setView((v) => {
        const k = Math.min(maxZoom, Math.max(minZoom, v.k * factor));
        const cx = at?.x ?? (el?.clientWidth ?? 0) / 2;
        const cy = at?.y ?? (el?.clientHeight ?? 0) / 2;
        return { k, x: cx - ((cx - v.x) * k) / v.k, y: cy - ((cy - v.y) * k) / v.k };
      });
    },
    [el, minZoom, maxZoom],
  );

  // React's wheel listener is passive: the browser would zoom the page, or swipe back, as well.
  useEffect(() => {
    if (!el) return undefined;
    const onWheel = (event: globalThis.WheelEvent) => {
      const zooming = event.ctrlKey || event.metaKey;
      if (zooming || Math.abs(event.deltaX) > Math.abs(event.deltaY)) event.preventDefault();
      if (zooming) {
        const rect = el.getBoundingClientRect();
        zoomBy(event.deltaY < 0 ? 1.1 : 1 / 1.1, { x: event.clientX - rect.left, y: event.clientY - rect.top });
      } else {
        moved.current = true;
        setView((v) => ({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [el, zoomBy]);

  /** Puts the drawing's point in the middle of the viewport. */
  const centreOn = useCallback(
    (x: number, y: number) => {
      moved.current = true;
      setView((v) => ({ ...v, x: (el?.clientWidth ?? 0) / 2 - x * v.k, y: (el?.clientHeight ?? 0) / 2 - y * v.k }));
    },
    [el],
  );

  /** Centres `box` when part of it is out of view or covered. */
  const reveal = useCallback(
    (box: PanZoomBox) => {
      const w = el?.clientWidth ?? 0;
      const h = el?.clientHeight ?? 0;
      if (w === 0) return;
      const covers = covered.current();
      setView((v) => {
        const left = v.x + box.x * v.k;
        const top = v.y + box.y * v.k;
        if (left >= 0 && top >= covers && left + box.width * v.k <= w && top + box.height * v.k <= h) return v;
        return { ...v, x: w / 2 - (box.x + box.width / 2) * v.k, y: (covers + h) / 2 - (box.y + box.height / 2) * v.k };
      });
    },
    [el],
  );

  const endPan = () => {
    pan.current = null;
    setPanning(false);
  };
  /** The viewport's drag handlers; a press on a button inside it is the button's. */
  const drag = {
    onPointerDown(event: PointerEvent<HTMLDivElement>) {
      if (event.button !== 0 || (event.target as HTMLElement).closest("button")) return;
      pan.current = { x: event.clientX, y: event.clientY, vx: view.x, vy: view.y, id: event.pointerId };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setPanning(true);
    },
    onPointerMove(event: PointerEvent<HTMLDivElement>) {
      const p = pan.current;
      if (!p || p.id !== event.pointerId) return;
      moved.current = true;
      setView((v) => ({ ...v, x: p.vx + event.clientX - p.x, y: p.vy + event.clientY - p.y }));
    },
    onPointerUp: endPan,
    onPointerCancel: endPan,
  };

  return { viewportRef, view, size, panning, fit, zoomBy, centreOn, reveal, drag };
}
