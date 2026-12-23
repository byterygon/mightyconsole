// The map itself: MapLibre GL JS, its worker from the bundle, and everything it loads through three
// protocols, so the page connects nowhere (DOC-33 §7): mc-map (a basemap's tiles, and a map source's fonts and icons), mc-shapes and
// mc-rows (the result's shapes, map-worker.ts). MapPanel.tsx loads this module when the map opens.
import { addProtocol, type GeoJSONSource, Map as MapLibre, Popup, ScaleControl, setWorkerUrl } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import "./map-view.css";
import { tokenReader } from "@/lib/token-reader";
import type { Basemap } from "./basemap";
import { type Bounds, buildStyle, SHAPE_LAYERS } from "./map-style";
import workerUrl from "./map-worker.ts?worker&url";
import { type ShapesResult, shapesOf } from "./shapes";

/** The map's worker has given no sign for this long while there is work: a shape or a tile holds it. */
const STUCK_MS = 30_000;

const basemaps = new Map<number, { basemap: Basemap; failed(): void }>();
const results = new Map<number, ShapesResult>();
let nextResult = 1;
let nextBasemap = 1;

setWorkerUrl(new URL(workerUrl, document.baseURI).href);
addProtocol("mc-map", async ({ url }, abort) => {
  const path = url.slice("mc-map://".length);
  const at = path.indexOf("/");
  const entry = basemaps.get(Number(path.slice(0, at)));
  const rest = path.slice(at + 1);
  try {
    if (entry?.basemap.load) return { data: (await entry.basemap.load(rest, abort.signal)) as ArrayBuffer };
    const [z, x, y] = rest.split("/").map(Number) as [number, number, number];
    // MapLibre takes `null` for a tile that is not there; its type does not say so.
    return { data: (entry ? await entry.basemap.tile(z, x, y, abort.signal) : null) as ArrayBuffer };
  } catch (e) {
    if (!abort.signal.aborted) entry?.failed();
    throw e;
  }
});
addProtocol("mc-rows", async ({ url }) => {
  const [id, row] = url.slice("mc-rows://".length).split("/") as [string, string];
  const result = results.get(Number(id));
  // The result was replaced while the worker asked.
  if (!result) throw new Error("gone");
  return { data: shapesOf(result, row === "all" ? undefined : Number(row)) };
});

export interface MapViewOptions {
  container: HTMLElement;
  /** The accessible name of the map. */
  label: string;
  /** The popup's content. */
  popup: HTMLElement;
  /** A shape was clicked. */
  onPick(row: number): void;
  onZoom(zoom: number): void;
  onBusy(busy: boolean): void;
  /** A basemap tile did not load. */
  onTileError(): void;
  /** MapLibre does not accept the basemap's own style: the map goes on without it. */
  onStyleRefused(): void;
  /** The map can go no further: its worker does not answer. */
  onStuck(): void;
  /** The browser took the map's WebGL context: it keeps few, and drops the oldest. */
  onLost(): void;
}

export interface MapView {
  setShapes(result: ShapesResult): void;
  /** Marks the row's shape, moves it into view and opens the popup at it; whether it has one. */
  select(row: number | null, popup: boolean): boolean;
  setBasemap(basemap: Basemap | null): void;
  zoomBy(step: 1 | -1): void;
  fit(): void;
  focus(): void;
  dispose(): void;
}

const PADDING = { top: 64, right: 32, bottom: 40, left: 32 };

/** Throws when the browser has no WebGL 2. */
export function createMapView({ container, label, popup: content, onPick, onZoom, onBusy, onTileError, onStyleRefused, onStuck, onLost }: MapViewOptions): MapView {
  const tokens = tokenReader(container.parentElement!);
  let basemap: (Basemap & { id: number }) | null = null;
  let result: ShapesResult | null = null;
  let resultId = 0;
  let ready = false;
  let moved = false;
  /** Where the person clicked, for the popup of the shape they clicked. */
  let clicked: { row: number; at: { lng: number; lat: number } } | null = null;
  let selected: number | null = null;
  const many = () => (result?.drawn ?? 0) > 10_000;
  const style = (view: Bounds) => buildStyle({ tokens, basemap, view, many: many() });
  const map = new MapLibre({
    container,
    style: style([-180, -85, 180, 85]),
    center: [0, 20],
    zoom: 0.5,
    maxZoom: 22,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    touchPitch: false,
    maxPitch: 0,
    fadeDuration: 0,
    locale: { "Map.Title": label },
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new ScaleControl({ maxWidth: 96 }), "bottom-left");
  // Focus stays where the person works: the grid, or the map.
  const popup = new Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, maxWidth: "none", offset: 10 }).setDOMContent(content);

  const viewOf = (): Bounds => {
    const b = map.getBounds();
    return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()];
  };
  let refused = false;
  const restyle = () => {
    if (!ready) return;
    refused = false;
    // It checks a style before it takes it, and tells what is wrong at once, as errors.
    map.setStyle(style(viewOf()), {
      // What the two sources hold stays: the style only says how it looks.
      transformStyle: (before, next) => ({ ...next, sources: { ...next.sources, ...(before ? { shapes: before.sources["shapes"]!, selected: before.sources["selected"]! } : {}) } }),
    });
    if (refused && basemap?.style !== undefined) {
      basemaps.delete(basemap.id);
      basemap = null;
      restyle();
      onStyleRefused();
    }
  };
  const load = (source: "shapes" | "selected", what: string | null) =>
    map.getSource<GeoJSONSource>(source)?.setData(what === null ? { type: "FeatureCollection", features: [] } : `mc-shapes://${resultId}/${what}`);
  const fit = (bounds: Bounds, maxZoom: number, animate: boolean) => map.fitBounds(bounds, { padding: PADDING, maxZoom, animate });
  const show = () => {
    if (!ready || !result) return;
    load("shapes", "all");
    load("selected", selected === null ? null : String(selected));
    if (!moved && result.bounds) fit(result.bounds, 14, false);
  };

  map.once("style.load", () => {
    ready = true;
    restyle();
    show();
  });
  map.on("movestart", (e) => {
    if (e.originalEvent) moved = true;
  });
  map.on("moveend", () => {
    if (!basemap) restyle();
  });
  map.on("zoom", () => onZoom(map.getZoom()));
  map.on("click", (e) => {
    if (!ready) return;
    const near = 3;
    const [hit] = map.queryRenderedFeatures([[e.point.x - near, e.point.y - near], [e.point.x + near, e.point.y + near]], { layers: SHAPE_LAYERS });
    if (hit?.id === undefined) return;
    clicked = { row: Number(hit.id), at: e.lngLat };
    onPick(clicked.row);
  });
  // A listener keeps MapLibre from writing them to the console; a tile's failure is told by mc-map.
  map.on("error", () => {
    refused = true;
  });
  // The canvas's own event: the map's comes too when MapLibre restarts its workers and goes on.
  const canvas = map.getCanvas();
  canvas.addEventListener("webglcontextlost", onLost);

  let sign = performance.now();
  map.on("data", () => {
    sign = performance.now();
  });
  map.on("dataloading", () => onBusy(true));
  map.on("idle", () => onBusy(false));
  const watch = setInterval(() => {
    // A hidden page draws nothing, so it also finishes nothing.
    if (document.hidden || map.loaded()) sign = performance.now();
    else if (performance.now() - sign > STUCK_MS) onStuck();
  }, 2_000);

  // The theme, the density or a preset's stylesheet changed.
  let frame = 0;
  const themes = new MutationObserver((records) => {
    const sheet = (n: Node) => n.nodeName === "STYLE" || n.nodeName === "LINK";
    if (!frame && records.some((r) => (r.type === "attributes" ? r.target.contains(container) : [...r.addedNodes, ...r.removedNodes].some(sheet))))
      frame = requestAnimationFrame(() => {
        frame = 0;
        restyle();
      });
  });
  themes.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-density"], subtree: true, childList: true });

  return {
    setShapes(next) {
      results.delete(resultId);
      resultId = nextResult++;
      results.set(resultId, next);
      const was = many();
      result = next;
      if (was !== many()) restyle();
      show();
    },
    select(row, open) {
      const changed = row !== selected;
      selected = row;
      const own = row === null || !result ? null : shapesOf(result, row);
      if (ready && changed) load("selected", own && own.rowOf.length > 0 ? String(row) : null);
      if (!own || own.coords.length === 0) {
        popup.remove();
        return false;
      }
      const box: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
      for (let i = 0; i < own.coords.length; i += 2) {
        box[0] = Math.min(box[0], own.coords[i]!);
        box[1] = Math.min(box[1], own.coords[i + 1]!);
        box[2] = Math.max(box[2], own.coords[i]!);
        box[3] = Math.max(box[3], own.coords[i + 1]!);
      }
      const at = clicked?.row === row ? clicked.at : { lng: (box[0] + box[2]) / 2, lat: (box[1] + box[3]) / 2 };
      const [w, s, e, n] = viewOf();
      // A click is on what is already seen; a row chosen in the grid may be anywhere.
      if (changed && clicked?.row !== row && !(box[0] >= w && box[1] >= s && box[2] <= e && box[3] <= n)) {
        moved = true;
        fit(box, map.getZoom(), true);
      }
      if (clicked?.row !== row) clicked = null;
      if (open) popup.setLngLat(at).addTo(map);
      else popup.remove();
      return true;
    },
    setBasemap(next) {
      if (basemap) basemaps.delete(basemap.id);
      // Two maps may show the same file: the number is this map's.
      basemap = next && { ...next, id: nextBasemap++ };
      if (basemap) basemaps.set(basemap.id, { basemap, failed: onTileError });
      restyle();
      if (basemap?.view && !moved && !result?.bounds) map.jumpTo({ center: [basemap.view.lng, basemap.view.lat], zoom: basemap.view.zoom });
    },
    zoomBy(step) {
      moved = true;
      if (step > 0) map.zoomIn();
      else map.zoomOut();
    },
    fit() {
      if (result?.bounds) fit(result.bounds, 14, true);
    },
    focus: () => map.getCanvas().focus(),
    dispose() {
      clearInterval(watch);
      themes.disconnect();
      if (frame) cancelAnimationFrame(frame);
      results.delete(resultId);
      if (basemap) basemaps.delete(basemap.id);
      popup.remove();
      // Removing the map gives its context back, which is no loss.
      canvas.removeEventListener("webglcontextlost", onLost);
      map.remove();
      tokens.dispose();
    },
  };
}
