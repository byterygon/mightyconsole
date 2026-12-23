// The results map (DOC-19 §5): the EWKB decoder against damaged and hostile bytes, the PMTiles
// reader's limits, the style, the ST_Transform wrapper, and the panel around a stand-in for
// MapLibre (jsdom has no WebGL).
import { gzipSync } from "node:zlib";
import { RpcError, type StreamCall } from "@byterygon/ambidex";
import { decodeArrow } from "@byterygon/ambidex/arrow";
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import { sourceFor } from "@byterygon/data-grid";
import * as A from "apache-arrow";
import { useMemo, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ServicesContext } from "@/app/client";
import { analyze, type AnalysisInput } from "@/tools/db/analytics-data";
import { type Basemap, BasemapError, checkTile, checkVectorTile, openPmtiles, pictureSize, plainText, type TileServer, unpack } from "@/tools/db/basemap";
import { MapPanel, type MapPanelProps } from "@/tools/db/MapPanel";
import { buildStyle, graticule } from "@/tools/db/map-style";
import type { MapView, MapViewOptions } from "@/tools/db/map-view";
import { decodeShapes, MAX_COORDS, MAX_SHAPES, shapesOf, toFeatures } from "@/tools/db/shapes";
import { transformSql } from "@/tools/db/sql";
import { decoded, ipcChunks } from "../../../../packages/data-grid/test/support.ts";
import { field, layer, path, pmtiles, varint } from "./support/pmtiles";
import { act, axeViolations, cleanup, click, render, settle, waitFor } from "./support/render";

const Z = 0x80000000;
const M = 0x40000000;
const SRID = 0x20000000;

/** Little-endian (or big-endian) EWKB: bytes, `u(n)` for uint32 and `d(...)` for doubles. */
type Part = { u: number } | { d: number[] } | Uint8Array;
const u = (n: number): Part => ({ u: n });
const d = (...n: number[]): Part => ({ d: n });
function wkb(type: number, parts: Part[], { srid, big = false }: { srid?: number; big?: boolean } = {}): Uint8Array {
  const out: Uint8Array[] = [Uint8Array.of(big ? 0 : 1)];
  for (const part of [u((type | (srid === undefined ? 0 : SRID)) >>> 0), ...(srid === undefined ? [] : [u(srid)]), ...parts]) {
    if (part instanceof Uint8Array) out.push(part);
    else if ("u" in part) {
      const v = new DataView(new ArrayBuffer(4));
      v.setUint32(0, part.u, !big);
      out.push(new Uint8Array(v.buffer));
    } else
      for (const n of part.d) {
        const v = new DataView(new ArrayBuffer(8));
        v.setFloat64(0, n, !big);
        out.push(new Uint8Array(v.buffer));
      }
  }
  return Uint8Array.from(Buffer.concat(out));
}
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex").toUpperCase();
const point = (x: number, y: number, srid?: number) => wkb(1, [d(x, y)], srid === undefined ? {} : { srid });
const table = (values: (string | null)[], kind = "geometry") => {
  const schema = new A.Schema([new A.Field("id", new A.Int32(), true), new A.Field("geom", new A.Utf8(), true, new Map([["pg.type_name", kind], ["pg.postgis", kind]]))]);
  const t = new A.Table({ id: A.vectorFromArray(values.map((_, i) => i + 1), new A.Int32()), geom: A.vectorFromArray(values, new A.Utf8()) });
  return new A.Table(schema, t.batches.map((b) => new A.RecordBatch(schema, A.makeData({ type: new A.Struct(schema.fields), length: b.numRows, nullCount: 0, children: b.data.children }))));
};
const shapes = (...values: (string | Uint8Array | null)[]) => shapesIn(values);
async function shapesIn(values: (string | Uint8Array | null)[]) {
  const { batches } = await decoded(table(values.map((v) => (v instanceof Uint8Array ? hex(v) : v))));
  return decodeShapes({ batches, map: 1 });
}
const geometries = async (...values: Parameters<typeof shapes>) => toFeatures(await shapes(...values)).map((f) => f.geometry);

describe("EWKB", () => {
  test("PostGIS's own output: SELECT 'SRID=4326;POINT(13.4 52.5)'::geometry, and big endian", async () => {
    expect(await geometries("0101000020E6100000CDCCCCCCCCCC2A400000000000404A40")).toEqual([{ type: "MultiPoint", coordinates: [[13.4, 52.5]] }]);
    expect(await geometries(wkb(1, [d(1, 2)], { srid: 4326, big: true }))).toEqual([{ type: "MultiPoint", coordinates: [[1, 2]] }]);
  });

  test("PostGIS 3.5.2's own output, a value of each kind", async () => {
    // SELECT name, geom::text, from PostgreSQL 17.5.
    const real = {
      "point": "0101000020E6100000AF94658863755A402CD49AE61D073540",
      "multipoint": "0104000020E6100000020000000101000000000000000000F03F0000000000000040010100000000000000000008400000000000001040",
      "line z": "01020000A0E610000002000000000000000000F03F00000000000000400000000000002240000000000000084000000000000010400000000000002240",
      "polygon with a hole": "0103000020E61000000200000005000000000000000000000000000000000000000000000000001040000000000000000000000000000010400000000000001040000000000000000000000000000010400000000000000000000000000000000005000000000000000000F03F000000000000F03F000000000000F03F0000000000000040000000000000004000000000000000400000000000000040000000000000F03F000000000000F03F000000000000F03F",
      "multipolygon zm": "01060000E0E61000000200000001030000C0010000000400000000000000000000000000000000000000000000000000F03F0000000000000040000000000000F03F0000000000000000000000000000F03F0000000000000040000000000000F03F000000000000F03F000000000000F03F000000000000004000000000000000000000000000000000000000000000F03F000000000000004001030000C0010000000400000000000000000014400000000000001440000000000000F03F000000000000004000000000000018400000000000001440000000000000F03F000000000000004000000000000018400000000000001840000000000000F03F000000000000004000000000000014400000000000001440000000000000F03F0000000000000040",
      "collection": "0107000020E6100000020000000101000000000000000000F03F00000000000000400102000000020000000000000000000840000000000000104000000000000014400000000000001840",
      "polygon 3857": "0103000020110F00000100000005000000E09A0744C876664162C2414BA33F4241E09A0744C8766641E8B3B182F7414241714A446A53776641E8B3B182F7414241714A446A5377664162C2414BA33F4241E09A0744C876664162C2414BA33F4241",
      "geography": "0101000020E61000008FC2F5285CCF2A40C3F5285C8F424A40",
      "no srid": "0101000000000000000000F03F0000000000000040",
      "utm": "0101000020E86400000000000080841E416BC3F9ACD1205541",
      "empty": "0101000020E6100000000000000000F87F000000000000F87F",
      "empty polygon": "0103000020E610000000000000",
      "curve": "0108000020E61000000300000000000000000000000000000000000000000000000000F03F000000000000F03F00000000000000400000000000000000",
    };
    const s = await shapes(...Object.values(real));
    expect(s).toMatchObject({ rows: 13, drawn: 8, empty: 2, noSrid: 1, curved: 1, outside: 0, damaged: 0, otherSrids: [[25832, 1]] });
    const names = Object.keys(real);
    const drawn = new Map<string, ReturnType<typeof toFeatures>>();
    for (const x of toFeatures(s)) drawn.set(names[Number(x.id)]!, [...(drawn.get(names[Number(x.id)]!) ?? []), x]);
    expect(drawn.get("point")![0]!.geometry.coordinates).toEqual([[105.8342, 21.0278]]);
    expect(drawn.get("line z")![0]!.geometry.coordinates).toEqual([[[1, 2], [3, 4]]]);
    expect(drawn.get("polygon with a hole")![0]!.geometry.coordinates).toEqual([[[[0, 0], [4, 0], [4, 4], [0, 4], [0, 0]], [[1, 1], [1, 2], [2, 2], [2, 1], [1, 1]]]]);
    expect(drawn.get("multipolygon zm")![0]!.geometry.coordinates).toHaveLength(2);
    expect(drawn.get("collection")!.map((x) => x.geometry.type)).toEqual(["MultiPoint", "MultiLineString"]);
    const corner = (drawn.get("polygon 3857")![0]!.geometry.coordinates as number[][][][])[0]![0]![0]!;
    expect(corner[0]).toBeCloseTo(105.8, 6);
    expect(corner[1]).toBeCloseTo(21, 6);
  });

  test("lines, polygons with holes, Multi types; Z and M are passed over", async () => {
    const ring = (n: number) => [u(4), d(n, n, n + 1, n, n + 1, n + 1, n, n)];
    expect(await geometries(wkb(2 | Z | M, [u(2), d(1, 2, 90, 91, 3, 4, 92, 93)], { srid: 4326 }))).toEqual([{ type: "MultiLineString", coordinates: [[[1, 2], [3, 4]]] }]);
    const holed = [u(2), ...ring(0), ...ring(5)];
    const square = (n: number) => [[n, n], [n + 1, n], [n + 1, n + 1], [n, n]];
    expect(await geometries(wkb(3, holed, { srid: 4326 }))).toEqual([{ type: "MultiPolygon", coordinates: [[square(0), square(5)]] }]);
    const two = wkb(6, [u(2), wkb(3, holed), wkb(3, [u(1), ...ring(9)])], { srid: 4326 });
    expect(await geometries(two)).toEqual([{ type: "MultiPolygon", coordinates: [[square(0), square(5)], [square(9)]] }]);
    expect(await geometries(wkb(4, [u(2), point(1, 1), point(2, 2)], { srid: 4326 }))).toEqual([{ type: "MultiPoint", coordinates: [[1, 1], [2, 2]] }]);
  });

  test("a collection is one shape for each run of a kind, all with the row's id", async () => {
    const s = await shapes(null, wkb(7, [u(4), point(1, 1), point(2, 2), wkb(2, [u(2), d(0, 0, 1, 1)]), point(3, 3)], { srid: 4326 }));
    expect([...s.rowOf]).toEqual([1, 1, 1]);
    expect(toFeatures(s).map((f) => f.geometry.type)).toEqual(["MultiPoint", "MultiLineString", "MultiPoint"]);
    expect(s).toMatchObject({ rows: 2, drawn: 1, empty: 1, bounds: [0, 0, 3, 3] });
  });

  test("3857 is turned into degrees, the world's edge included", async () => {
    const s = await shapes(point(1_491_681.18, 6_891_041.72, 3857), point(20_037_508.342789244, 0, 3857));
    expect(s.coords[0]).toBeCloseTo(13.4, 4);
    expect(s.coords[1]).toBeCloseTo(52.5, 2);
    expect(s.coords[2]).toBeCloseTo(180, 6);
    expect(s.outside).toBe(0);
    // Infinity, and what is as good as it, is not the pole.
    expect(await shapes(point(0, Infinity, 3857), point(0, -Infinity, 3857), point(0, 1e300, 3857))).toMatchObject({ drawn: 0, outside: 3 });
  });

  test("what is not drawn is counted by its reason, and leaves nothing behind", async () => {
    const s = await shapes(
      point(1, 1, 4326),
      wkb(1, [d(NaN, NaN)], { srid: 4326 }),
      wkb(7, [u(0)], { srid: 4326 }),
      point(500_000, 5_000_000, 25832),
      point(1, 1, 25832),
      point(1, 1, 4267),
      point(1, 1),
      wkb(8, [u(3), d(0, 0, 1, 1, 2, 0)], { srid: 4326 }),
      point(500, 1, 4326),
      wkb(2, [u(3), d(1, 1, 2, 2, NaN, 3)], { srid: 4326 }),
      wkb(1, [d(Infinity, 1)], { srid: 4326 }),
      point(2, 2, 4326),
    );
    expect(s).toMatchObject({ rows: 12, drawn: 2, empty: 2, noSrid: 1, curved: 1, outside: 3, damaged: 0, otherSrids: [[25832, 2], [4267, 1]] });
    expect([...s.rowOf]).toEqual([0, 11]);
    expect([...s.coords]).toEqual([1, 1, 2, 2]);
  });

  test("damaged bytes: every truncation, trailing bytes, no hex, unknown types", async () => {
    const whole = hex(wkb(6, [u(1), wkb(3, [u(1), u(4), d(0, 0, 1, 0, 1, 1, 0, 0)])], { srid: 4326 }));
    const cuts = Array.from({ length: whole.length - 1 }, (_, i) => whole.slice(0, i + 1));
    const s = await shapes(...cuts, `${whole}00`, whole.replace("0", "x"), wkb(99, [], { srid: 4326 }), "05000000");
    expect(s).toMatchObject({ drawn: 0, damaged: cuts.length + 4 });
    expect(s.coords).toHaveLength(0);
  });

  test("counts larger than the bytes, and nesting without end, stop at once", async () => {
    const huge = 0xffffffff;
    let deep: Uint8Array = point(1, 1);
    for (let i = 0; i < 5000; i++) deep = wkb(7, [u(1), deep]);
    const nested = wkb(7, [u(1), deep], { srid: 4326 });
    const t = performance.now();
    const s = await shapes(wkb(2, [u(huge)], { srid: 4326 }), wkb(3, [u(huge), u(huge)], { srid: 4326 }), wkb(4, [u(huge), point(1, 1)], { srid: 4326 }), wkb(7, [u(huge)], { srid: 4326 }), nested);
    expect(s).toMatchObject({ drawn: 0, damaged: 5 });
    expect(performance.now() - t).toBeLessThan(2000);
  });

  test("the caps: 200,000 shapes, and 64 MiB of coordinates", async () => {
    const p = hex(point(1, 1, 4326));
    const many = await shapesIn(Array.from({ length: MAX_SHAPES + 5 }, () => p));
    expect(many).toMatchObject({ rows: MAX_SHAPES + 5, drawn: MAX_SHAPES, capped: 5 });
    // Lines of a million vertices: the fifth does not fit.
    const n = 1_000_000;
    const line = hex(Buffer.concat([wkb(2, [u(n)], { srid: 4326 }), new Uint8Array(n * 16)]));
    const large = await shapes(line, line, line, line, line, p);
    expect(large).toMatchObject({ drawn: 4, capped: 2 });
    expect(large.coords.length).toBeLessThanOrEqual(MAX_COORDS);
  });

  test("one row's shapes are cut out with their own offsets", async () => {
    const s = await shapes(point(1, 1, 4326), null, wkb(7, [u(2), wkb(2, [u(2), d(0, 0, 1, 1)]), point(3, 3)], { srid: 4326 }), point(4, 4, 4326));
    expect(toFeatures(shapesOf(s, 2))).toEqual(toFeatures(s).filter((f) => f.id === 2));
    expect(shapesOf(s, 1).rowOf).toHaveLength(0);
    expect(shapesOf(s, 99).rowOf).toHaveLength(0);
    expect(toFeatures(shapesOf(s))).toEqual(toFeatures(s));
  });
});

const signal = new AbortController().signal;
const file = (bytes: Uint8Array<ArrayBuffer>, name = "world.pmtiles") => new File([bytes], name);
const land = Uint8Array.from(layer("earth", 3, path([[0, 0], [4096, 0], [4096, 4096], [0, 4096]], true)));

describe("PMTiles", () => {
  test("a file is read here: its layers, zooms, attribution as plain text, and a checked tile", async () => {
    const b = await openPmtiles(file(pmtiles({ tiles: [{ id: 0, data: land }], metadata: { vector_layers: [{ id: "earth" }, null, { id: 5 }, { id: "earth" }], attribution: '<a href="https://x" onclick="y">&copy; OSM</a><img src=x>' } })));
    expect(b).toMatchObject({ name: "world.pmtiles", kind: "vector", minZoom: 0, maxZoom: 0, layers: ["earth"], attribution: "© OSM" });
    expect(new Uint8Array((await b.tile(0, 0, 0, signal))!)).toEqual(land);
    expect(await b.tile(1, 0, 0, signal)).toBeNull();
  });

  const reason = async (bytes: Uint8Array<ArrayBuffer>) => {
    const e = await openPmtiles(file(bytes)).then(() => null, (x: unknown) => x);
    return e instanceof BasemapError ? e.reason : e;
  };
  test("another file, a cut one, other tiles: refused with the reason", async () => {
    const good = pmtiles({ tiles: [{ id: 0, data: land }] });
    expect(await reason(new Uint8Array(500))).toBe("notPmtiles");
    expect(await reason(good.slice(0, 60))).toBe("notPmtiles");
    expect(await reason(good.slice(0, 140))).toBe("damaged");
    expect(await reason(pmtiles({ tiles: [{ id: 0, data: land }], tileCompression: 3 }))).toBe("tiles");
    expect(await reason(pmtiles({ tiles: [{ id: 0, data: land }], tileType: 6 }))).toBe("tiles");
    // Every byte of the header set to 0xff in turn: opened or refused, never stuck.
    for (let i = 7; i < 127; i++) {
      const bad = good.slice();
      bad[i] = 0xff;
      const why = await reason(bad);
      expect([null, "damaged", "tiles"], `byte ${i}`).toContain(why);
    }
  });

  test("a directory that claims more entries than its bytes hold is refused before it is read", async () => {
    const t = performance.now();
    expect(await reason(pmtiles({ tiles: [{ id: 0, data: land }], directory: [...varint(2 ** 40), 0, 1, 5, 1] }))).toBe("damaged");
    expect(performance.now() - t).toBeLessThan(500);
  });

  test("a gzip bomb stops at the limit", async () => {
    const { gzipSync } = await import("node:zlib");
    const bomb = Uint8Array.from(gzipSync(new Uint8Array(50_000_000))).buffer;
    await expect(unpack(bomb, 2, 1_000_000)).rejects.toThrow("too large");
  });

  test("vector tiles: a close command repeated without end, counts past the bytes, cut tiles", () => {
    const check = (commands: number[]) => checkVectorTile(Uint8Array.from(layer("a", 3, commands)).buffer);
    const ring = path([[0, 0], [10, 0], [10, 10]], true);
    expect(() => check(ring)).not.toThrow();
    // The last 15 is ClosePath once; this asks for 100,000,000 of them.
    expect(() => check([...ring.slice(0, -1), 100_000_000 * 8 + 7, 9, 0, 0])).toThrow("damaged");
    expect(() => check([9, 0, 0, 100_000_000 * 8 + 2, 2, 2])).toThrow("damaged");
    expect(() => check([9 * 8 + 3])).toThrow("damaged");
    for (let i = 1; i < land.length; i++) expect(() => checkVectorTile(land.slice(0, i).buffer), `cut at ${i}`).toThrow();
    const long = path(Array.from({ length: 70_000 }, (_, i): [number, number] => [i % 2, i % 3]), true);
    expect(() => check(long)).toThrow("too large");
  });

  test("vector tiles: nothing makes MapLibre's reader look where the check did not", () => {
    const check = (bytes: number[]) => checkVectorTile(Uint8Array.from(bytes).buffer);
    const feature = (...fields: number[][]) => field(3, field(2, fields.flat()));
    const shape = field(4, [9, 0, 0]);
    expect(() => check(feature([8, 1], field(2, [0, 0, 1, 1]), [24, 1], shape))).not.toThrow();
    // Attributes come in pairs: after an odd one the reader takes the next field's tag for a value
    // and that field's length, 24, for a tag, and finds a ring closed 20,000,000 times in a text.
    const ring = field(4, [9, 0, 0, 18, 2, 2, 2, 2, ...varint(20_000_000 * 8 + 7), ...Array<number>(9).fill(0)]);
    const hidden = feature(field(2, [0]), field(15, [3, ...ring]));
    expect(ring).toHaveLength(23);
    expect(hidden.length).toBeLessThan(50);
    expect(() => check(hidden)).toThrow("damaged");
    // An attribute, a value or a length that runs on past its field.
    expect(() => check(feature(field(2, [0, 0x80]), shape))).toThrow("damaged");
    expect(() => check(field(3, field(4, [40, 0x80])))).toThrow("damaged");
    expect(() => check(field(3, field(4, [10, 50, 65])))).toThrow("damaged");
    // Numbers of more than 32 bits, a layer without an extent, a group.
    expect(() => check(feature(field(4, [...varint(2 ** 32 + 9), 0, 0])))).toThrow("damaged");
    expect(() => check(feature(field(2, [0, ...varint(2 ** 32)])))).toThrow("damaged");
    expect(() => check(field(3, [40, 0]))).toThrow("damaged");
    expect(() => check(field(3, [11, 12]))).toThrow("damaged");
    // An id, or a value, may have 64 bits; a second drawing counts too.
    expect(() => check(feature([8, 255, 255, 255, 255, 255, 255, 255, 255, 255, 1], shape))).not.toThrow();
    expect(() => check(field(3, field(4, [32, 255, 255, 255, 255, 255, 255, 255, 255, 255, 1])))).not.toThrow();
    expect(() => check(feature(shape, field(4, [9, 0, 0, 4 * 8 + 7])))).toThrow("damaged");
  });

  test("a picture's size is read before it is decoded", () => {
    const png = new DataView(new ArrayBuffer(24));
    png.setUint32(0, 0x89504e47);
    png.setUint32(16, 512);
    png.setUint32(20, 512);
    expect(pictureSize(png.buffer)).toEqual([512, 512]);
    expect(checkTile("raster", png.buffer)).toBe(png.buffer);
    png.setUint32(16, 60_000);
    expect(() => checkTile("raster", png.buffer)).toThrow();
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 11, 8, 1, 0, 2, 0, 3);
    expect(pictureSize(jpeg.buffer)).toEqual([512, 256]);
    expect(() => checkTile("raster", new ArrayBuffer(100))).toThrow();
  });

  test("an attribution is text, whatever markup it has", () => {
    expect(plainText("<script>alert(1)</script><b>A</b>  &amp; B")).toBe("A & B");
    expect(plainText("<".repeat(1_000_000)).length).toBeLessThanOrEqual(200);
  });
});

describe("the style", () => {
  const tokens = { color: (name: string) => `#${name.length.toString(16).padStart(6, "0")}` };
  const view: [number, number, number, number] = [5, 45, 15, 55];
  test("asks for nothing outside: no glyphs, no sprite, only this app's protocols", () => {
    const basemap = { id: 7, name: "w", kind: "vector" as const, minZoom: 0, maxZoom: 14, bounds: view, layers: ["earth", "water", "places", "constructor", "mine"], attribution: "", tile: async () => null };
    const style = buildStyle({ tokens, basemap, view, many: false });
    expect(style.glyphs).toBeUndefined();
    expect(style.sprite).toBeUndefined();
    expect(JSON.stringify(style)).not.toMatch(/https?:/);
    expect(style.sources["basemap"]).toMatchObject({ type: "vector", tiles: ["mc-map://7/{z}/{x}/{y}"] });
    const ids = style.layers.map((l) => l.id);
    expect(ids).toEqual(expect.arrayContaining(["basemap-earth", "basemap-water", "basemap-mine-line", "basemap-constructor-line", "shapes-point", "selected-point"]));
    expect(ids).not.toContain("basemap-places-line");
    expect(new Set(ids).size).toBe(ids.length);
  });
  test("without a basemap, a grid that is never dense, whatever the view", () => {
    for (const v of [view, [-180, -85, 180, 85], [13.4, 52.5, 13.4000001, 52.5000001], [-1e9, -90, 1e9, 90]] as (typeof view)[]) {
      const { length } = graticule(v).geometry.coordinates;
      expect(length).toBeGreaterThan(0);
      expect(length).toBeLessThanOrEqual(128);
    }
  });
});

test("Transform to WGS 84 wraps the statement, with quoted names, geography as geometry", () => {
  expect(transformSql({ statement: "SELECT * FROM t -- all", columns: ["id", 'ge"om'], geometry: 'ge"om', geography: false })).toBe(
    '-- The shapes in WGS 84 (EPSG:4326), for the map. A shape without an SRID becomes NULL.\nSELECT "id",\n       CASE WHEN ST_SRID("ge""om") <> 0 THEN ST_Transform("ge""om", 4326) END AS "ge""om"\nFROM (\nSELECT * FROM t -- all\n) AS q;',
  );
  expect(transformSql({ statement: "SELECT g FROM t", columns: ["g"], geometry: "g", geography: true })).toContain('CASE WHEN ST_SRID("g"::geometry) <> 0 THEN ST_Transform("g"::geometry, 4326) END AS "g"');
});

const made: { options: MapViewOptions; view: { [K in keyof MapView]: ReturnType<typeof vi.fn> } }[] = [];
vi.mock("@/tools/db/map-view", () => ({
  createMapView: (options: MapViewOptions) => {
    const view = { setShapes: vi.fn(), select: vi.fn((row: number | null) => row !== null), setBasemap: vi.fn(), setTable: vi.fn(), selectKey: vi.fn(), pickCentre: vi.fn(() => true), zoomBy: vi.fn(), fit: vi.fn(), focus: vi.fn(), dispose: vi.fn() };
    // MapLibre puts the popup into the map.
    options.container.append(options.popup);
    made.push({ options, view });
    return view;
  },
}));

let held: (() => void)[] | null = null;
class InlineWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror = null;
  postMessage(input: AnalysisInput) {
    const answer = () => this.onmessage?.({ data: { result: analyze(input) } });
    if (held) held.push(answer);
    else queueMicrotask(answer);
  }
  terminate() {}
}

describe("the panel", () => {
  let webgl = true;
  beforeEach(() => {
    held = null;
    webgl = true;
    made.length = 0;
    vi.stubGlobal("Worker", InlineWorker);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) => (kind === "webgl2" && webgl ? { getExtension: () => null } : null)) as never);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  async function load(t: A.Table) {
    const call = { result: Promise.resolve(null), cancel: () => {}, async *chunks() { yield* ipcChunks(t); } } as unknown as StreamCall<null, Uint8Array>;
    const stream = decodeArrow(call, inThreadArrowDecoder());
    const fields = [...(await stream.schema)];
    const source = sourceFor(stream);
    const off = source.subscribe(() => {});
    await waitFor(() => source.state === "done", "the rows");
    off();
    return { stream, fields, rows: source.index.rowCount };
  }
  const base = { streaming: false, partial: false, statement: "SELECT * FROM t", selected: null, onSelect: () => {}, cellValue: (r: number, c: number) => `${r}/${c}`, onSql: () => {}, server: null, onClose: () => {} } satisfies Partial<MapPanelProps>;
  const panel = () => document.querySelector("[data-testid=db-map]")!;
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(name) || b.getAttribute("aria-label") === name) ?? null;

  test("draws the loaded rows, says which, and is axe clean", async () => {
    const data = await load(table([hex(point(1, 1, 4326)), null, hex(point(2, 2, 25832))]));
    const onSql = vi.fn();
    const { container } = render(<MapPanel {...base} {...data} rows={100} onSql={onSql} />);
    await waitFor(() => made[0]?.view.setShapes.mock.calls.length === 1, "the shapes");
    expect(made[0]!.view.setShapes.mock.calls[0]![0]).toMatchObject({ drawn: 1, empty: 1 });
    // The answer's own rows, not the rows loaded since.
    expect(document.querySelector("[data-testid=db-map-over]")?.textContent).toBe("Over the 3 loaded rows. The statement has more.");
    expect(panel().textContent).toContain("1 row has no shape");
    expect(panel().textContent).toContain("1 row's shape uses EPSG:25832");
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Transform to WGS 84"));
    expect(onSql.mock.calls).toEqual([[transformSql({ statement: "SELECT * FROM t", columns: ["id", "geom"], geometry: "geom", geography: false })]]);
  });

  test("a click picks the grid's row; the row shows its other columns as text; closing keeps the focus", async () => {
    const data = await load(table([hex(point(1, 1, 4326)), hex(point(2, 2, 4326))]));
    const onSelect = vi.fn();
    function Host() {
      const [selected, setSelected] = useState<number | null>(null);
      return <MapPanel {...base} {...data} selected={selected} cellValue={() => "<img src=x onerror=alert(1)>"} onSelect={(row, column) => { onSelect(row, column); setSelected(row); }} />;
    }
    const { container } = render(<Host />);
    await waitFor(() => made[0]?.view.setShapes.mock.calls.length === 1, "the shapes");
    act(() => made[0]!.options.onPick(1));
    expect(onSelect).toHaveBeenCalledWith(1, 1);
    const popup = () => container.querySelector("[data-testid=db-map-popup]");
    expect(popup()?.textContent).toBe("Row 2id<img src=x onerror=alert(1)>");
    expect(container.querySelector("img")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Close the row"));
    expect(popup()).toBeNull();
    expect(made[0]!.view.focus).toHaveBeenCalled();
    act(() => made[0]!.options.onPick(1));
    expect(popup()).not.toBeNull();
  });

  test("over the cap, the map of the whole table is offered to a tab that was opened from one", async () => {
    const data = await load(table([hex(point(1, 1, 4326))]));
    const answer = { ...analyze({ batches: [], map: 1 } as unknown as AnalysisInput), drawn: MAX_SHAPES, capped: 5 };
    vi.stubGlobal("Worker", class extends InlineWorker {
      override postMessage() {
        queueMicrotask(() => this.onmessage?.({ data: { result: answer } }));
      }
    });
    const open = vi.fn();
    render(<MapPanel {...base} {...data} tableMap={{ name: "parcels", open }} />);
    await waitFor(() => button("Open the map of parcels") !== null, "the offer");
    await click(button("Open the map of parcels"));
    expect(open).toHaveBeenCalledTimes(1);
  });

  test("the answer for another run is not drawn", async () => {
    const first = await load(table([hex(point(1, 1, 4326))]));
    const second = await load(table([hex(point(1, 1, 4326)), hex(point(2, 2, 4326))]));
    let rerun = () => {};
    function Host() {
      const [data, setData] = useState(first);
      rerun = () => setData(second);
      return <MapPanel {...base} {...data} />;
    }
    render(<Host />);
    await waitFor(() => made[0]?.view.setShapes.mock.calls.length === 1, "the first shapes");
    held = [];
    act(() => rerun());
    await settle(2);
    expect(made[0]!.view.setShapes).toHaveBeenCalledTimes(1);
    await waitFor(() => held!.length === 1, "the computation");
    act(() => held!.shift()!());
    await waitFor(() => made[0]!.view.setShapes.mock.calls.length === 2, "the second shapes");
    expect(made[0]!.view.setShapes.mock.calls[1]![0]).toMatchObject({ drawn: 2 });
    expect(made).toHaveLength(1);
  });

  test("a column with nothing to draw says so and keeps the way back to the other column", async () => {
    const one = table([hex(point(1, 1, 4326))]);
    const schema = new A.Schema([...one.schema.fields.slice(1), new A.Field("other", new A.Utf8(), true, one.schema.fields[1]!.metadata)]);
    const two = new A.Table({ geom: A.vectorFromArray([null] as (string | null)[], new A.Utf8()), other: A.vectorFromArray([hex(point(1, 1, 4326))], new A.Utf8()) });
    const data = await load(new A.Table(schema, two.batches.map((b) => new A.RecordBatch(schema, A.makeData({ type: new A.Struct(schema.fields), length: 1, nullCount: 0, children: b.data.children })))));
    const { container } = render(<MapPanel {...base} {...data} />);
    await waitFor(() => container.querySelector("[data-testid=db-map-none]") !== null, "the empty state");
    expect(container.querySelector("[aria-label='Geometry column']")).not.toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  test("without WebGL 2, when the map stops answering or loses its context, the panel says so", async () => {
    const data = await load(table([hex(point(1, 1, 4326))]));
    webgl = false;
    const { container, unmount } = render(<MapPanel {...base} {...data} />);
    await waitFor(() => panel().textContent!.includes("The map needs WebGL 2"), "the reason");
    expect(made).toHaveLength(0);
    expect(await axeViolations(container)).toEqual([]);
    unmount();
    webgl = true;
    render(<MapPanel {...base} {...data} />);
    await waitFor(() => made.length === 1, "the map");
    act(() => made[0]!.options.onStuck());
    expect(panel().textContent).toContain("The map stopped answering");
    expect(made[0]!.view.dispose).toHaveBeenCalledTimes(1);
    await click(button("Try again"));
    await waitFor(() => made[1]?.view.setShapes.mock.calls.length === 1, "the map again");
    // The browser took its WebGL context, as it does from the oldest of many.
    act(() => made[1]!.options.onLost());
    expect(panel().textContent).toContain("The browser closed this map");
    expect(made[1]!.view.dispose).toHaveBeenCalledTimes(1);
    await click(button("Try again"));
    await waitFor(() => made[2]?.view.setShapes.mock.calls.length === 1, "the map once more");
  });

  test("a basemap: the wrong file is refused by name, the right one is used, None takes it away", async () => {
    const data = await load(table([hex(point(1, 1, 4326))]));
    render(<MapPanel {...base} {...data} />);
    await waitFor(() => made[0]?.view.setShapes.mock.calls.length === 1, "the shapes");
    await click(document.querySelector("[data-testid=db-basemap]"));
    await click(document.querySelectorAll("[role=radio]")[1]!);
    const choose = async (f: File) => {
      const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
      Object.defineProperty(input, "files", { value: [f], configurable: true });
      await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
    };
    await choose(file(new Uint8Array(300), "notes.pmtiles"));
    await waitFor(() => document.body.textContent!.includes("notes.pmtiles is not a PMTiles file."), "the refusal");
    await choose(file(pmtiles({ tiles: [{ id: 0, data: land }], metadata: { attribution: "OSM" } })));
    await waitFor(() => document.querySelector("[data-testid=db-map-source]")?.textContent === "world.pmtiles · OSM", "the basemap");
    expect(made[0]!.view.setBasemap.mock.lastCall![0]).toMatchObject({ name: "world.pmtiles" });
    expect(await axeViolations(document.querySelector<HTMLElement>("[role=dialog]")!)).toEqual([]);
    act(() => made[0]!.options.onTileError());
    expect(panel().textContent).toContain("Some tiles of world.pmtiles did not load");
    await click(document.querySelectorAll("[role=radio]")[0]!);
    await waitFor(() => made[0]!.view.setBasemap.mock.lastCall![0] === null, "no basemap");
    expect(panel().textContent).not.toContain("did not load");
  });

  test.each(["onStyleRefused", "onStuck"] as const)("a map source: chosen by name, what it leaves out is said, and it goes away on %s", async (end) => {
    const data = await load(table([hex(point(1, 1, 4326))]));
    const tiles = { connId: "m1", minZoom: 0, maxZoom: 14, bounds: [-180, -85, 180, 85], tileSize: 512, layers: [], attribution: "", problems: [{ part: "tiles", reason: "origin", origin: "http://evil.test" }] };
    const style = new TextEncoder().encode(JSON.stringify({ version: 8, sources: {}, layers: [] }));
    const row = (id: string, fields: object) => ({ id, tool: "db", name: id, version: 1, fields, extras: {}, owner: { type: "shared" }, etag: "1", createdAt: "", updatedAt: "", access: "use", secrets: [] });
    const disconnect = vi.fn(async () => ({}));
    const client = {
      profiles: { list: async () => ({ profiles: [row("tiles", { kind: "map" }), row("orders", { engine: "postgres" })] }) },
      db: { disconnect, map: { openSource: async ({ profileId }: { profileId: string }) => (profileId === "tiles" ? tiles : Promise.reject(new Error("no"))), sourceFile: () => ({ result: Promise.resolve({ bytes: 1 }), cancel: () => {}, async *chunks() { yield style; } }) } },
    };
    render(
      <ServicesContext.Provider value={{ client } as never}>
        <MapPanel {...base} {...data} />
      </ServicesContext.Provider>,
    );
    await waitFor(() => made[0]?.view.setShapes.mock.calls.length === 1, "the shapes");
    await click(document.querySelector("[data-testid=db-basemap]"));
    await click(document.querySelectorAll("[role=radio]")[3]!);
    await waitFor(() => document.querySelector("[role=dialog] [role=combobox]") !== null, "the list");
    await click(document.querySelector("[role=dialog] [role=combobox]"));
    await waitFor(() => document.querySelector("[role=option]") !== null, "the sources");
    expect([...document.querySelectorAll("[role=option]")].map((o) => o.textContent)).toEqual(["tiles"]);
    await click(document.querySelector("[role=option]"));
    await waitFor(() => document.querySelector("[data-testid=db-map-left]") !== null, "what is left out");
    expect(document.querySelector("[data-testid=db-map-left]")!.textContent).toContain("http://evil.test");
    expect(await axeViolations(panel() as HTMLElement)).toEqual([]);
    act(() => made[0]!.options[end]());
    if (end === "onStyleRefused") await waitFor(() => made[0]!.view.setBasemap.mock.lastCall![0] === null, "no basemap");
    expect(panel().querySelector("[role=alert]")!.textContent).toContain("tiles");
    expect(document.querySelector("[data-testid=db-map-left]")).toBeNull();
    await waitFor(() => disconnect.mock.calls.length === 1, "the source is closed");
    expect(disconnect).toHaveBeenCalledWith({ connId: "m1" });
  });

  test("a file of the server: listed, refused in words, asked through this panel's connection", async () => {
    const data = await load(table([hex(point(1, 1, 4326))]));
    const asked: unknown[] = [];
    const refuse = (details: object) => Promise.reject(new RpcError("InvalidArgument", "no", { details }));
    const map = {
      basemaps: async () => ({ files: [{ name: "bad.mbtiles", bytes: 3 }, { name: "gif.mbtiles", bytes: 3 }, { name: "osm.mbtiles", bytes: 2048 }] }),
      basemap: ({ name }: { name: string }) =>
        name === "osm.mbtiles"
          ? Promise.resolve({ kind: "vector", minZoom: 0, maxZoom: 3, bounds: [-10, -10, 10, 10], layers: ["earth"], attribution: "<b>OSM</b>" })
          : refuse({ kind: "Invalid", field: name === "gif.mbtiles" ? "format" : "name" }),
      basemapTile: (input: { x: number }) => {
        asked.push(input);
        const bytes = [gzipSync(land), new Uint8Array(), new Uint8Array([0x1a, 0x05])][input.x]!;
        return { result: Promise.resolve({ bytes: bytes.length }), cancel: () => {}, async *chunks() { if (bytes.length) yield* [bytes.subarray(0, 3), bytes.subarray(3)]; } };
      },
    } as unknown as TileServer["map"];
    let reconnect: (connId: string) => void = () => {};
    function Host() {
      const [connId, setConnId] = useState("c1");
      reconnect = setConnId;
      const server = useMemo(() => ({ map, connId }), [connId]);
      return <MapPanel {...base} {...data} server={server} />;
    }
    const { container } = render(<Host />);
    await waitFor(() => made[0]?.view.setShapes.mock.calls.length === 1, "the shapes");
    await click(document.querySelector("[data-testid=db-basemap]"));
    await click(document.querySelectorAll("[role=radio]")[2]!);
    const pick = async (name: string) => {
      await waitFor(() => document.querySelector("[role=dialog] [role=combobox]") !== null, "the list");
      await click(document.querySelector("[role=dialog] [role=combobox]"));
      await waitFor(() => [...document.querySelectorAll("[role=option]")].some((o) => o.textContent!.includes(name)), "the files");
      await click([...document.querySelectorAll("[role=option]")].find((o) => o.textContent!.includes(name))!);
    };
    await pick("bad.mbtiles");
    await waitFor(() => document.body.textContent!.includes("bad.mbtiles is not an MBTiles file the server can read."), "the refusal");
    await pick("gif.mbtiles");
    await waitFor(() => document.body.textContent!.includes("gif.mbtiles has a kind of tile"), "the other refusal");
    await pick("osm.mbtiles · 2.0 KiB");
    await waitFor(() => container.querySelector("[data-testid=db-map-source]")?.textContent === "osm.mbtiles · OSM", "the basemap");
    act(() => reconnect("c2"));
    const shown = made[0]!.view.setBasemap.mock.lastCall![0] as Basemap;
    const signal = new AbortController().signal;
    expect(new Uint8Array((await shown.tile(2, 0, 1, signal))!)).toEqual(new Uint8Array(land));
    expect(asked).toEqual([{ connId: "c2", name: "osm.mbtiles", z: 2, x: 0, y: 1 }]);
    expect(await shown.tile(2, 1, 1, signal)).toBeNull();
    await expect(shown.tile(2, 2, 1, signal)).rejects.toThrow("damaged");
    expect(await axeViolations(document.querySelector<HTMLElement>("[role=dialog]")!)).toEqual([]);
    await click(document.querySelectorAll("[role=radio]")[0]!);
  });
});
