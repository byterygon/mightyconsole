// The map's style (DOC-19 §5.4), built from the tokens: MapLibre draws on a canvas, so the colours
// are read and converted. No glyphs and no sprite but a map source's own, through the server:
// nothing is asked for that the bundle, the picked file, the server or the result does not hold.
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import type { TokenReader } from "@/lib/token-reader";
import type { Basemap } from "./basemap";

type Role = "land" | "water" | "waterway" | "area" | "road" | "building" | "boundary" | "skip";
/** The layer names of Protomaps, OpenMapTiles and Shortbread; any other layer is drawn as thin lines. */
const ROLES: Record<string, Role> = {
  earth: "land",
  land: "area",
  landcover: "area",
  landuse: "area",
  park: "area",
  natural: "area",
  sites: "area",
  water: "water",
  ocean: "water",
  water_polygons: "water",
  waterway: "waterway",
  water_lines: "waterway",
  roads: "road",
  streets: "road",
  transportation: "road",
  buildings: "building",
  building: "building",
  boundaries: "boundary",
  boundary: "boundary",
  ...Object.fromEntries(["places", "place", "place_labels", "pois", "poi", "housenumber", "addresses", "water_name", "mountain_peak", "aerodrome_label", "transportation_name", "street_labels"].map((n) => [n, "skip" as const])),
};
/** To try on tiles that do not say their layers. Without the land: its absence would leave only water. */
export const KNOWN_LAYERS = Object.keys(ROLES).filter((name) => ROLES[name] !== "land" && ROLES[name] !== "skip");
/** What is drawn over what. */
const ORDER: Role[] = ["land", "area", "water", "waterway", "building", "road", "boundary"];

const only = (kind: "Point" | "LineString" | "Polygon") => ["match", ["geometry-type"], [kind, `Multi${kind}`], true, false] as unknown as NonNullable<Extract<LayerSpecification, { type: "line" }>["filter"]>;
const surfaces = ["match", ["geometry-type"], ["Point", "MultiPoint"], false, true] as unknown as ReturnType<typeof only>;

export type Bounds = [west: number, south: number, east: number, north: number];

/** Lines of longitude and latitude across `view`, about eight to its longer side. */
export function graticule([west, south, east, north]: Bounds) {
  const span = Math.min(360, Math.max(east - west, north - south, 1e-6));
  const step = [30, 20, 10, 5, 2, 1].find((s) => span / s >= 5) ?? 10 ** Math.floor(Math.log10(span / 5));
  const lines: [number, number][][] = [];
  const s = Math.max(-85, south);
  const n = Math.min(85, north);
  for (let i = Math.ceil(west / step), left = 64; i * step <= east && left > 0; i++, left--) lines.push([[i * step, s], [i * step, n]]);
  for (let i = Math.ceil(s / step), left = 64; i * step <= n && left > 0; i++, left--) lines.push([[west, i * step], [east, i * step]]);
  return { type: "Feature" as const, properties: {}, geometry: { type: "MultiLineString" as const, coordinates: lines } };
}

/** The addresses in a style the server rewrote. */
const SOURCE = "mc-map://source/";
const NOTHING = { type: "FeatureCollection" as const, features: [] };

export interface StyleInput {
  tokens: Pick<TokenReader, "color">;
  /** With the number its tiles are asked by. */
  basemap: (Basemap & { id: number }) | null;
  view: Bounds;
  /** Many shapes: smaller points. */
  many: boolean;
  /** The shapes are a table's tiles, asked for by this number; `selected` is the key of one. */
  table?: { id: number; maxZoom: number; selected: readonly string[] | null } | null;
}

export function buildStyle({ tokens, basemap, view, many, table = null }: StyleInput): StyleSpecification {
  const color = {
    canvas: tokens.color("--by-color-bg-canvas"),
    water: tokens.color("--by-color-bg-inset"),
    land: tokens.color("--by-color-bg-layer"),
    line: tokens.color("--by-color-border-default"),
    strong: tokens.color("--by-color-border-strong"),
    subtle: tokens.color("--by-color-border-subtle"),
    shape: tokens.color("--by-chart-cat-1"),
    accent: tokens.color("--by-color-accent-bg"),
    text: tokens.color("--by-color-fg-default"),
  };
  const layers: LayerSpecification[] = [];
  // The server gave its sources and layers names no source or layer of ours has.
  const own = basemap?.style === undefined ? null : (JSON.parse(basemap.style, (_, v: unknown) => (typeof v === "string" && v.startsWith(SOURCE) ? `mc-map://${basemap.id}/${v.slice(SOURCE.length)}` : v)) as StyleSpecification);
  const roles = (own ? [] : (basemap?.layers ?? [])).map((name) => [name, Object.hasOwn(ROLES, name) ? ROLES[name]! : null] as const);
  const has = (role: Role) => roles.some(([, r]) => r === role);
  // A file with its own land is drawn on water; one without has only its water to draw, on land.
  layers.push({ id: "background", type: "background", paint: { "background-color": basemap?.kind === "vector" ? (has("land") ? color.water : color.land) : color.canvas } });
  if (own) layers.push(...own.layers);
  if (basemap?.kind === "raster") layers.push({ id: "basemap", type: "raster", source: "basemap", paint: { "raster-fade-duration": 0 } });
  if (basemap?.kind === "vector") {
    const at = (r: Role | null) => (r === null ? ORDER.length : ORDER.indexOf(r));
    for (const [name, role] of roles.filter(([, r]) => r !== "skip").sort((a, b) => at(a[1]) - at(b[1]))) {
      const base = { id: `basemap-${name}`, source: "basemap", "source-layer": name };
      if (role === "land") layers.push({ ...base, type: "fill", filter: only("Polygon"), paint: { "fill-color": color.land } });
      else if (role === "area") layers.push({ ...base, type: "fill", filter: only("Polygon"), paint: { "fill-color": color.subtle, "fill-opacity": 0.25 } });
      else if (role === "building") layers.push({ ...base, type: "fill", minzoom: 13, filter: only("Polygon"), paint: { "fill-color": color.subtle } });
      else {
        if (role === "water") layers.push({ ...base, type: "fill", filter: only("Polygon"), paint: { "fill-color": color.water } });
        const water = role === "water" || role === "waterway";
        layers.push({
          ...base,
          id: `${base.id}-line`,
          type: "line",
          // The edge of a water area would show the tiles' own edges.
          filter: water ? only("LineString") : surfaces,
          paint: {
            "line-color": water ? color.water : role === "boundary" ? color.strong : color.line,
            "line-width": role === "road" ? ["interpolate", ["linear"], ["zoom"], 6, 0.5, 14, 2, 18, 6] : 1,
            ...(role === "boundary" ? { "line-dasharray": [3, 2] } : {}),
          },
        });
      }
    }
  }
  if (!basemap) layers.push({ id: "graticule", type: "line", source: "graticule", paint: { "line-color": color.subtle, "line-width": 1 } });
  for (const [name, on] of [["shapes", false], ["selected", true]] as const) {
    const key = table?.selected ?? [];
    // Of a table's tiles, the selected shape is the one with its key; without a key none is.
    if (table && on && key.length === 0) continue;
    const source = table ? { source: "shapes", "source-layer": "shapes" } : { source: name };
    const own = (filter: ReturnType<typeof only>) => (table && on ? (["all", filter, ...key.map((v, i) => ["==", ["get", `k${i}`], v])] as unknown as typeof filter) : filter);
    layers.push(
      { id: `${name}-fill`, type: "fill", ...source, filter: own(only("Polygon")), paint: { "fill-color": color.shape, "fill-opacity": on ? 0.4 : 0.22, "fill-antialias": false } },
      { id: `${name}-line`, type: "line", ...source, filter: own(surfaces), paint: { "line-color": on ? color.text : color.shape, "line-width": on ? 2.5 : 1.25 } },
      {
        id: `${name}-point`,
        type: "circle",
        ...source,
        filter: own(only("Point")),
        paint: { "circle-color": on ? color.accent : color.shape, "circle-radius": on ? 7 : many ? 3 : 5, "circle-stroke-width": on ? 2 : many ? 0.5 : 1.5, "circle-stroke-color": on ? color.text : color.canvas },
      },
    );
  }
  return {
    version: 8,
    ...(own?.glyphs ? { glyphs: own.glyphs } : {}),
    ...(own?.sprite ? { sprite: own.sprite } : {}),
    sources: {
      ...own?.sources,
      ...(own
        ? {}
        : basemap
        ? {
            basemap: {
              type: basemap.kind,
              tiles: [`mc-map://${basemap.id}/{z}/{x}/{y}`],
              minzoom: basemap.minZoom,
              maxzoom: basemap.maxZoom,
              bounds: basemap.bounds,
              ...(basemap.kind === "raster" ? { tileSize: basemap.tileSize ?? 256 } : {}),
            } as StyleSpecification["sources"][string],
          }
        : { graticule: { type: "geojson", data: graticule(view) } }),
      shapes: table ? { type: "vector", tiles: [`mc-table://${table.id}/{z}/{x}/{y}`], maxzoom: table.maxZoom } : { type: "geojson", data: NOTHING },
      selected: { type: "geojson", data: NOTHING },
    },
    layers,
  };
}

/** The layers a click looks at. */
export const SHAPE_LAYERS = ["shapes-point", "shapes-line", "shapes-fill"];
