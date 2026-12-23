// The shapes of a result's geometry column (DOC-19 §5.2): the hex EWKB the driver sends, decoded in
// analysis-worker.ts into flat arrays, and those arrays as GeoJSON in the map's own worker
// (map-worker.ts). The bytes are the database's, so nothing they say is believed: every count is
// checked against the bytes that are left, nesting has a limit, and the work is linear in the input.
import { type ArrowBatch, arrowIsValid } from "@byterygon/ambidex/arrow";

/** DOC-19 OQ 9: 200,000 shapes or 64 MiB of decoded coordinates. */
export const MAX_SHAPES = 200_000;
export const MAX_COORDS = (64 * 1024 * 1024) / Float64Array.BYTES_PER_ELEMENT;
const MAX_DEPTH = 32;

/** Points, lines and polygons as flat arrays: they cross threads without a copy per shape. */
export interface Shapes {
  /** The result's row of each shape, ascending; a collection's row may have several. */
  rowOf: Uint32Array;
  /** 1: points, 2: lines, 3: polygons. */
  kinds: Uint8Array;
  /** Where each shape's runs end in `runEnds`. */
  shapeEnds: Uint32Array;
  /** Where each run (a line, a ring, a set of points) ends, in vertices. */
  runEnds: Uint32Array;
  /** 1 where a run is the outer ring of a polygon. */
  outer: Uint8Array;
  /** Longitude, latitude of each vertex. */
  coords: Float64Array;
}

export interface ShapesResult extends Shapes {
  /** Rows loaded that were looked at. */
  rows: number;
  /** Rows with a shape on the map. */
  drawn: number;
  /** Rows after the one that met the limit. */
  capped: number;
  /** Rows not drawn: NULL or EMPTY; bytes that are no EWKB; curves; a position off the globe; no SRID. */
  empty: number;
  damaged: number;
  curved: number;
  outside: number;
  noSrid: number;
  /** Rows in another coordinate system, by SRID, the commonest first. */
  otherSrids: [srid: number, rows: number][];
  /** West, south, east, north. */
  bounds: [number, number, number, number] | null;
}

type Miss = "empty" | "damaged" | "curved" | "outside" | "noSrid" | "other" | "capped";

const HEX = new Uint8Array(256).fill(255);
for (let i = 0; i < 16; i++) {
  HEX["0123456789abcdef".charCodeAt(i)] = i;
  HEX["0123456789ABCDEF".charCodeAt(i)] = i;
}

const EARTH = 20_037_508.342789244;
/** Rounding at the edge of the world is not "off the globe". */
const EDGE = 1e-6;

export function decodeShapes({ batches, map: column }: { batches: readonly ArrowBatch[]; map: number }): ShapesResult {
  const rowOf: number[] = [];
  const kinds: number[] = [];
  const shapeEnds: number[] = [];
  const runEnds: number[] = [];
  const outer: number[] = [];
  let coords = new Float64Array(1024);
  let used = 0;
  const miss: Record<Miss, number> = { empty: 0, damaged: 0, curved: 0, outside: 0, noSrid: 0, other: 0, capped: 0 };
  const others = new Map<number, number>();
  let drawn = 0;

  let bytes = new Uint8Array(1024);
  let view = new DataView(bytes.buffer);
  let at = 0;
  let end = 0;
  let row = 0;
  let mercator = false;
  let srid = 0;

  // Thrown bare: a million damaged rows must not cost a million stack traces.
  const need = (n: number) => {
    if (n > end - at) throw "damaged" satisfies Miss;
  };
  const u32 = (little: boolean) => {
    need(4);
    const v = view.getUint32(at, little);
    at += 4;
    return v;
  };
  /** A count, when that many items of at least `size` bytes can still follow. */
  const count = (little: boolean, size: number) => {
    const n = u32(little);
    need(n * size);
    return n;
  };
  const vertices = (n: number, little: boolean, dims: number) => {
    need(n * dims * 8);
    if (used + n * 2 > MAX_COORDS) throw "capped" satisfies Miss;
    if (used + n * 2 > coords.length) {
      const next = new Float64Array(Math.min(MAX_COORDS, Math.max(coords.length * 2, used + n * 2)));
      next.set(coords.subarray(0, used));
      coords = next;
    }
    for (let i = 0; i < n; i++, at += dims * 8) {
      let x = view.getFloat64(at, little);
      let y = view.getFloat64(at + 8, little);
      if (mercator) {
        x = (x / EARTH) * 180;
        const t = Math.sinh((y / EARTH) * Math.PI);
        // The arctangent of infinity is the pole.
        y = Number.isFinite(t) ? (Math.atan(t) * 180) / Math.PI : NaN;
      }
      // NaN and infinity are not within them either.
      if (!(Math.abs(x) <= 180 + EDGE && Math.abs(y) <= 90 + EDGE)) throw "outside" satisfies Miss;
      coords[used++] = x;
      coords[used++] = y;
    }
  };
  /** The row's shape of this kind: a collection's neighbours of one kind are one shape. */
  const shape = (kind: number) => {
    if (kinds.at(-1) === kind && rowOf.at(-1) === row) return;
    if (rowOf.length >= MAX_SHAPES) throw "capped" satisfies Miss;
    rowOf.push(row);
    kinds.push(kind);
    shapeEnds.push(runEnds.length);
  };
  const run = (isOuter: boolean) => {
    runEnds.push(used / 2);
    outer.push(isOuter ? 1 : 0);
    shapeEnds[shapeEnds.length - 1] = runEnds.length;
  };
  const geometry = (depth: number) => {
    if (depth > MAX_DEPTH) throw "damaged" satisfies Miss;
    need(1);
    const order = bytes[at++]!;
    if (order > 1) throw "damaged" satisfies Miss;
    const little = order === 1;
    const word = u32(little);
    const dims = 2 + (word & 0x80000000 ? 1 : 0) + (word & 0x40000000 ? 1 : 0);
    const type = word & 0x1fffffff;
    if (word & 0x20000000) {
      const own = u32(little);
      if (depth === 0) srid = own;
    }
    if (depth === 0) {
      if (srid === 0) throw "noSrid" satisfies Miss;
      if (srid !== 4326 && srid !== 3857) throw "other" satisfies Miss;
      mercator = srid === 3857;
    }
    switch (type) {
      case 1: {
        need(dims * 8);
        // PostGIS writes POINT EMPTY as NaN, NaN.
        if (Number.isNaN(view.getFloat64(at, little)) && Number.isNaN(view.getFloat64(at + 8, little))) {
          at += dims * 8;
          return;
        }
        const same = kinds.at(-1) === 1 && rowOf.at(-1) === row;
        shape(1);
        vertices(1, little, dims);
        // A MultiPoint is one run.
        if (same) runEnds[runEnds.length - 1] = used / 2;
        else run(false);
        return;
      }
      case 2: {
        const n = u32(little);
        if (n === 0) return;
        shape(2);
        vertices(n, little, dims);
        run(false);
        return;
      }
      // A Triangle is a polygon of one ring.
      case 3:
      case 17: {
        const rings = count(little, 4);
        let first = true;
        for (let i = 0; i < rings; i++) {
          const n = u32(little);
          if (n === 0) continue;
          shape(3);
          vertices(n, little, dims);
          run(first);
          first = false;
        }
        return;
      }
      // The Multi types, GeometryCollection, PolyhedralSurface and TIN hold geometries.
      case 4:
      case 5:
      case 6:
      case 7:
      case 15:
      case 16: {
        const n = count(little, 9);
        for (let i = 0; i < n; i++) geometry(depth + 1);
        return;
      }
      case 8:
      case 9:
      case 10:
      case 11:
      case 12:
        throw "curved" satisfies Miss;
      default:
        throw "damaged" satisfies Miss;
    }
  };

  const total = batches.reduce((n, b) => n + b.numRows, 0);
  let full = false;
  for (const batch of batches) {
    const data = batch.columns[column]!;
    const text = data.values as Uint8Array;
    for (let i = 0; i < batch.numRows && !full; i++, row++) {
      if (!data.offsets || !arrowIsValid(data, i)) {
        miss.empty++;
        continue;
      }
      const from = Number(data.offsets[data.offset + i]);
      const length = Number(data.offsets[data.offset + i + 1]) - from;
      const before = [rowOf.length, runEnds.length, used] as const;
      try {
        if (length % 2 !== 0) throw "damaged" satisfies Miss;
        at = 0;
        end = length / 2;
        if (end > bytes.length) {
          bytes = new Uint8Array(Math.max(end, bytes.length * 2));
          view = new DataView(bytes.buffer);
        }
        for (let b = 0; b < end; b++) {
          const high = HEX[text[from + 2 * b]!]!;
          const low = HEX[text[from + 2 * b + 1]!]!;
          if ((high | low) > 15) throw "damaged" satisfies Miss;
          bytes[b] = (high << 4) | low;
        }
        srid = 0;
        geometry(0);
        if (at !== end) throw "damaged" satisfies Miss;
        if (rowOf.length === before[0]) throw "empty" satisfies Miss;
        drawn++;
      } catch (e) {
        if (typeof e !== "string") throw e;
        // What the row had added so far goes again.
        [rowOf.length, runEnds.length, used] = before;
        kinds.length = shapeEnds.length = rowOf.length;
        outer.length = runEnds.length;
        miss[e as Miss]++;
        if (e === "other") others.set(srid, (others.get(srid) ?? 0) + 1);
        if (e === "capped") {
          full = true;
          miss.capped = total - row;
        }
      }
    }
    if (full) break;
  }

  let bounds: ShapesResult["bounds"] = null;
  for (let i = 0; i < used; i += 2) {
    const x = coords[i]!;
    const y = coords[i + 1]!;
    if (!bounds) bounds = [x, y, x, y];
    if (x < bounds[0]) bounds[0] = x;
    if (y < bounds[1]) bounds[1] = y;
    if (x > bounds[2]) bounds[2] = x;
    if (y > bounds[3]) bounds[3] = y;
  }
  return {
    rowOf: Uint32Array.from(rowOf),
    kinds: Uint8Array.from(kinds),
    shapeEnds: Uint32Array.from(shapeEnds),
    runEnds: Uint32Array.from(runEnds),
    outer: Uint8Array.from(outer),
    coords: coords.slice(0, used),
    rows: total,
    drawn,
    capped: miss.capped,
    empty: miss.empty,
    damaged: miss.damaged,
    curved: miss.curved,
    outside: miss.outside,
    noSrid: miss.noSrid,
    otherSrids: [...others].sort((a, b) => b[1] - a[1]),
    bounds,
  };
}

/** The buffers of `shapes`, to hand over rather than copy. */
export const buffersOf = (s: Shapes): ArrayBuffer[] => [s.rowOf, s.kinds, s.shapeEnds, s.runEnds, s.outer, s.coords].map((a) => a.buffer as ArrayBuffer);

/** A copy of all the shapes, or of one row's (none: the row has no shape). */
export function shapesOf(s: Shapes, row?: number): Shapes {
  let from = 0;
  let to = s.rowOf.length;
  if (row !== undefined) {
    // The first shape at or after `row`.
    while (from < to) {
      const mid = (from + to) >> 1;
      if (s.rowOf[mid]! < row) from = mid + 1;
      else to = mid;
    }
    while (to < s.rowOf.length && s.rowOf[to] === row) to++;
  }
  const run = from === 0 ? 0 : s.shapeEnds[from - 1]!;
  const runTo = to === 0 ? 0 : s.shapeEnds[to - 1]!;
  const vertex = run === 0 ? 0 : s.runEnds[run - 1]!;
  const vertexTo = runTo === 0 ? 0 : s.runEnds[runTo - 1]!;
  return {
    rowOf: s.rowOf.slice(from, to),
    kinds: s.kinds.slice(from, to),
    shapeEnds: s.shapeEnds.slice(from, to).map((n) => n - run),
    runEnds: s.runEnds.slice(run, runTo).map((n) => n - vertex),
    outer: s.outer.slice(run, runTo),
    coords: s.coords.slice(vertex * 2, vertexTo * 2),
  };
}

type Position = [number, number];
export interface ShapeFeature {
  type: "Feature";
  /** The result's row. */
  id: number;
  properties: Record<string, never>;
  geometry: { type: "MultiPoint"; coordinates: Position[] } | { type: "MultiLineString"; coordinates: Position[][] } | { type: "MultiPolygon"; coordinates: Position[][][] };
}

export function toFeatures(s: Shapes): ShapeFeature[] {
  const properties = {};
  let run = 0;
  let vertex = 0;
  const next = () => {
    const out: Position[] = [];
    for (const end = s.runEnds[run]!; vertex < end; vertex++) out.push([s.coords[vertex * 2]!, s.coords[vertex * 2 + 1]!]);
    return out;
  };
  return Array.from(s.rowOf, (id, i): ShapeFeature => {
    const end = s.shapeEnds[i]!;
    const runs: Position[][] = [];
    const polygons: Position[][][] = [];
    for (; run < end; run++) {
      const line = next();
      runs.push(line);
      if (s.kinds[i] === 3) {
        if (s.outer[run]) polygons.push([line]);
        else polygons.at(-1)!.push(line);
      }
    }
    const geometry: ShapeFeature["geometry"] =
      s.kinds[i] === 1 ? { type: "MultiPoint", coordinates: runs[0]! } : s.kinds[i] === 2 ? { type: "MultiLineString", coordinates: runs } : { type: "MultiPolygon", coordinates: polygons };
    return { type: "Feature", id, properties, geometry };
  });
}
