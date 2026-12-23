// The offline basemap (DOC-19 §5.4, DOC-33 OQ 8): a PMTiles file the person picks, read in this
// browser, or an MBTiles file of the server's basemaps folder, asked a tile at a time; or a map
// source (DOC-33 §8), a tile server the server asks for this browser. None is trusted: how much is read and unpacked at a time is bounded, a
// directory's or a tile's counts are checked before a library believes them (one small number in a
// vector tile can ask MapLibre's worker for gigabytes), and a picture's size is read first.
import { Compression, PMTiles, SharedPromiseCache, type Source, TileType } from "pmtiles";
import { isRpcError } from "@byterygon/ambidex";
import type { MightyClient } from "@/app/client";
import type { DbMapFile, DbMapHome, DbMapProblem } from "@/gen/api";
import { KNOWN_LAYERS } from "./map-style";

/** One read of the file, and what it may unpack to. */
const MAX_READ = 4 * 1024 * 1024;
const MAX_TILE = 8 * 1024 * 1024;
const MAX_DIRECTORY = 1024 * 1024;
const MAX_METADATA = 4 * 1024 * 1024;
const MAX_LAYERS = 64;
/** Vertices in one feature and in one tile: far above a real tile's, low enough to triangulate. */
const MAX_FEATURE_VERTICES = 65_536;
const MAX_TILE_VERTICES = 1_000_000;
const MAX_PICTURE = 2048;
/** A range is 256 characters; a stack of fonts may bring each more than once. */
const MAX_GLYPHS = 2048;
const MAX_GLYPH = 256;
/** A sprite's picture: 64 MiB of pixels. */
const MAX_SPRITE_SIDE = 8192;
const MAX_SPRITE_AREA = 16 * 1024 * 1024;

/** The server, through a connection that is open: each panel asks with its own. */
export interface TileServer {
  map: MightyClient["db"]["map"];
  connId: string;
}

export interface Basemap {
  /** The file's name. */
  name: string;
  kind: "vector" | "raster";
  minZoom: number;
  maxZoom: number;
  bounds: [number, number, number, number];
  /** The vector layers the file lists. */
  layers: string[];
  /** Plain text. */
  attribution: string;
  /** One tile, checked; `null` where the file has none. */
  tile(z: number, x: number, y: number, signal: AbortSignal): Promise<ArrayBuffer | null>;
  /** The same file of the server, asked through this connection. */
  through?(server: TileServer): Basemap;
  /** Pixels a picture is drawn at; 256 when absent. */
  tileSize?: number;
  /** The map source's profile, and what of it is left out. */
  source?: { id: string; problems: DbMapProblem[] };
  /** Where the map opens while no shape says where to look. */
  view?: DbMapHome;
  /** Ends what the server keeps open for it; it opens again when asked for more. */
  close?(): void;
  /** A style of its own, as the server rewrote it: its addresses are `mc-map://source/…`. */
  style?: string;
  /** What the style asks for, by the rest of its address, checked; `null` where there is nothing. */
  load?(path: string, signal: AbortSignal): Promise<unknown>;
}

/** Why a file cannot be a basemap: the panel has the words. */
export class BasemapError extends Error {
  constructor(readonly reason: "notPmtiles" | "damaged" | "tiles") {
    super(reason);
  }
}

/** Unpacks at most `max` bytes. */
export async function unpack(data: ArrayBuffer, compression: Compression, max: number): Promise<ArrayBuffer> {
  if (compression === Compression.None || compression === Compression.Unknown) {
    if (data.byteLength > max) throw new Error("too large");
    return data;
  }
  if (compression !== Compression.Gzip) throw new BasemapError("tiles");
  const reader = new Response(data).body!.pipeThrough(new DecompressionStream("gzip")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      void reader.cancel();
      throw new Error("too large");
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out.buffer;
}

/** A protobuf reader that knows only what the checks need. */
class Wire {
  at = 0;
  constructor(
    readonly bytes: Uint8Array,
    readonly end = bytes.length,
  ) {}
  varint(): number {
    let value = 0;
    for (let shift = 0; shift < 70; shift += 7) {
      if (this.at >= this.end) break;
      const b = this.bytes[this.at++]!;
      value += (b & 0x7f) * 2 ** shift;
      if (b < 0x80) return value;
    }
    throw new Error("damaged");
  }
  /** A tag, a length, a count or a number of the drawing: the reader takes larger ones apart in its own way. */
  uint32(): number {
    const value = this.varint();
    if (value > 0xffffffff) throw new Error("damaged");
    return value;
  }
  /** Each field: its whole tag (number and wire type), and its bytes or its number. */
  *fields(): Generator<[tag: number, body: Wire, value: number]> {
    while (this.at < this.end) {
      const tag = this.uint32();
      const wire = tag % 8;
      const body = new Wire(this.bytes, this.end);
      if (wire === 0) {
        body.at = this.at;
        yield [tag, body, this.varint()];
        continue;
      }
      const size = wire === 1 ? 8 : wire === 5 ? 4 : wire === 2 ? this.uint32() : NaN;
      const to = this.at + size;
      // Groups have no size: the reader refuses them too.
      if (!(to <= this.end)) throw new Error("damaged");
      yield [tag, Object.assign(new Wire(this.bytes, to), { at: this.at }), size];
      this.at = to;
    }
  }
}

/** The tags @mapbox/vector-tile knows, whole: another wire type is a field it passes over. */
const LAYER = 26;
const FEATURE = 18;
const EXTENT = 40;
/** A feature's type; 3 is a polygon. */
const TYPE = 24;
const TAGS = 18;
const GEOMETRY = 34;

/**
 * Throws unless a vector tile is one @mapbox/vector-tile reads as this does. That reader checks no
 * length: whatever runs past its field makes it read on somewhere this did not look, so nothing
 * here may (each message ends where its length says, attributes come in pairs, and the commands
 * are ones the geometry's own bytes can hold).
 *
 * Its answer is about how many times over its polygons paint the tile: one that crosses itself is
 * cut in triangles that lie over one another, and each is painted at each frame.
 */
export function checkVectorTile(data: ArrayBuffer): number {
  let total = 0;
  let painted = 0;
  for (const [layerTag, layer] of new Wire(new Uint8Array(data)).fields()) {
    if (layerTag !== LAYER) continue;
    let extent = 4096;
    let area = 0;
    for (const [tag, feature, value] of layer.fields()) {
      if (tag === EXTENT && (value === 0 || value > 0xffffffff)) throw new Error("damaged");
      if (tag === EXTENT) extent = value;
      // An attribute's value is a message too.
      if (tag === 34) for (const _ of feature.fields());
      if (tag !== FEATURE) continue;
      // A feature costs something without a vertex too.
      total++;
      let type = 0;
      let covered = 0;
      for (const [field, body, number] of feature.fields()) {
        if (field === TYPE) type = number;
        if (field === TAGS)
          while (body.at < body.end) {
            body.uint32();
            body.uint32();
          }
        if (field === GEOMETRY) {
          const drawn = drawing(body);
          total += drawn.vertices;
          covered += drawn.area;
        }
        if (total > MAX_TILE_VERTICES) throw new Error("too large");
      }
      if (type === 3) area += covered;
    }
    painted += area / extent ** 2;
  }
  return painted;
}

/** A geometry's vertices, and the area of the triangles from each ring's first point to its edges. */
function drawing(geometry: Wire): { vertices: number; area: number } {
  let vertices = 0;
  let area = 0;
  // The point before, seen from the ring's first one.
  let [dx, dy] = [0, 0];
  const step = () => {
    const n = geometry.uint32();
    return n % 2 === 0 ? n / 2 : -(n + 1) / 2;
  };
  while (geometry.at < geometry.end) {
    const command = geometry.uint32();
    const n = Math.floor(command / 8);
    const id = command % 8;
    // ClosePath takes no bytes, so its count is the one that must be 1.
    if (id === 7 ? n !== 1 : (id !== 1 && id !== 2) || n > geometry.end - geometry.at) throw new Error("damaged");
    vertices += n;
    if (id === 7) continue;
    for (let i = 0; i < n; i++) {
      const [x, y] = [step(), step()];
      if (id === 1) [dx, dy] = [0, 0];
      else {
        area += Math.abs(dx * y - dy * x) / 2;
        dx += x;
        dy += y;
      }
    }
  }
  if (vertices > MAX_FEATURE_VERTICES) throw new Error("too large");
  return { vertices, area };
}

/** A PNG's, JPEG's or WebP's width and height from its first bytes, or `null`. */
export function pictureSize(data: ArrayBuffer): [number, number] | null {
  const v = new DataView(data);
  const n = v.byteLength;
  if (n >= 24 && v.getUint32(0) === 0x89504e47) return [v.getUint32(16), v.getUint32(20)];
  if (n >= 30 && v.getUint32(0) === 0x52494646 && v.getUint32(8) === 0x57454250) {
    const kind = v.getUint32(12);
    if (kind === 0x56503820) return [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff];
    if (kind === 0x5650384c) {
      const bits = v.getUint32(21, true);
      return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    }
    if (kind === 0x56503858) return [(v.getUint32(23, true) >>> 8) + 1, (v.getUint32(26, true) >>> 8) + 1];
    return null;
  }
  if (n >= 4 && v.getUint16(0) === 0xffd8) {
    for (let at = 2; at + 9 <= n; ) {
      if (v.getUint8(at) !== 0xff) return null;
      const marker = v.getUint8(at + 1);
      // A start of frame, not a table (C4, C8, CC).
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return [v.getUint16(at + 7), v.getUint16(at + 5)];
      at += 2 + v.getUint16(at + 2);
    }
  }
  return null;
}

/** A tile's bytes when MapLibre can take them; it throws otherwise. */
export function checkTile(kind: Basemap["kind"], data: ArrayBuffer): ArrayBuffer {
  if (kind === "vector") checkVectorTile(data);
  else {
    const size = pictureSize(data);
    if (!size || size[0] > MAX_PICTURE || size[1] > MAX_PICTURE) throw new Error("not a tile's picture");
  }
  return data;
}

/**
 * Throws unless a range of glyphs is one MapLibre reads as this does: it makes a picture as large as
 * a glyph says, so its size and their number are bounded, and each field has the type it expects.
 */
export function checkGlyphs(data: ArrayBuffer): ArrayBuffer {
  let glyphs = 0;
  /** A message's fields; one of `known` numbers with another wire type is refused. */
  function* fields(body: Wire, known: number[]) {
    for (const field of body.fields()) {
      if (!known.includes(field[0]) && known.some((k) => k >> 3 === field[0] >> 3)) throw new Error("damaged");
      yield field;
    }
  }
  for (const [stack, body] of fields(new Wire(new Uint8Array(data)), [10])) {
    if (stack !== 10) continue;
    for (const [tag, glyph] of fields(body, [26])) {
      if (tag !== 26) continue;
      if (++glyphs > MAX_GLYPHS) throw new Error("too large");
      const size: Record<number, number> = {};
      let bitmap: number | null = null;
      for (const [field, , value] of fields(glyph, [8, 18, 24, 32, 40, 48, 56])) {
        if (field === 18) bitmap = value;
        else size[field] = value;
      }
      const [w, h] = [size[24] ?? 0, size[32] ?? 0];
      // A glyph's picture has a border of 3 pixels.
      if (w > MAX_GLYPH || h > MAX_GLYPH || (bitmap !== null && bitmap !== (w + 6) * (h + 6))) throw new Error("damaged");
    }
  }
  return data;
}

/** Markup's text: an attribution is often a link. The parsed page is never shown and loads nothing. */
export const plainText = (html: string): string => (new DOMParser().parseFromString(html.slice(0, 2000), "text/html").body.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 200);

export async function openPmtiles(file: File): Promise<Basemap> {
  const source: Source = {
    getKey: () => file.name,
    async getBytes(offset, length) {
      if (!Number.isSafeInteger(offset + length) || length > MAX_READ || offset > file.size) throw new Error("damaged");
      return { data: await file.slice(offset, offset + length).arrayBuffer() };
    },
  };
  const directory = async (data: ArrayBuffer, compression: Compression) => {
    const out = await unpack(data, compression, MAX_DIRECTORY);
    // An entry takes four bytes at least: a larger count would fill the memory with nothing.
    if (new Wire(new Uint8Array(out)).varint() > out.byteLength / 4) throw new Error("damaged");
    return out;
  };
  const archive = new PMTiles(source, new SharedPromiseCache(64, true, directory), (data, compression) => unpack(data, compression, MAX_TILE));
  if (file.size < 127 || new DataView(await file.slice(0, 2).arrayBuffer()).getUint16(0) !== 0x504d) throw new BasemapError("notPmtiles");
  try {
    const header = await archive.getHeader();
    const kind = header.tileType === TileType.Mvt ? "vector" : header.tileType === TileType.Png || header.tileType === TileType.Jpeg || header.tileType === TileType.Webp ? "raster" : null;
    if (kind === null || header.tileCompression > Compression.Gzip) throw new BasemapError("tiles");
    const { minZoom, maxZoom } = header;
    const bounds: Basemap["bounds"] = [header.minLon, header.minLat, header.maxLon, header.maxLat];
    if (minZoom > maxZoom || maxZoom > 24 || !(bounds[0] < bounds[2] && bounds[1] < bounds[3]) || bounds.some((n, i) => Math.abs(n) > (i % 2 ? 90 : 180))) throw new BasemapError("damaged");
    if (header.jsonMetadataLength > MAX_METADATA) throw new BasemapError("damaged");
    const packed = (await source.getBytes(header.jsonMetadataOffset, header.jsonMetadataLength)).data;
    const metadata = JSON.parse(new TextDecoder().decode(await unpack(packed, header.internalCompression, MAX_METADATA))) as { vector_layers?: unknown; attribution?: unknown } | null;
    const listed = Array.isArray(metadata?.vector_layers) ? (metadata.vector_layers as ({ id?: unknown } | null)[]) : [];
    const layers = [...new Set(listed.slice(0, MAX_LAYERS).flatMap((l) => (typeof l?.id === "string" && l.id.length <= 200 ? [l.id] : [])))];
    return {
      name: file.name,
      kind,
      minZoom,
      maxZoom,
      bounds,
      layers,
      attribution: typeof metadata?.attribution === "string" ? plainText(metadata.attribution) : "",
      async tile(z, x, y, signal) {
        const found = await archive.getZxy(z, x, y, signal);
        return found && found.data.byteLength > 0 ? checkTile(kind, found.data) : null;
      },
    };
  } catch (e) {
    throw e instanceof BasemapError ? e : new BasemapError("damaged");
  }
}

/** A stream's bytes; aborting cancels it. */
export async function bytesOf(call: Pick<ReturnType<TileServer["map"]["basemapTile"]>, "cancel" | "chunks"> & { result: Promise<unknown> }, signal?: AbortSignal): Promise<ArrayBuffer> {
  const stop = () => call.cancel();
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const parts: BlobPart[] = [];
    for await (const chunk of call.chunks()) parts.push(chunk as Uint8Array<ArrayBuffer>);
    await call.result;
    return await new Blob(parts).arrayBuffer();
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

/** An MBTiles file of the server's basemaps folder. */
export async function openServerFile(server: TileServer, name: string): Promise<Basemap> {
  const info = await server.map.basemap({ connId: server.connId, name });
  const through = ({ map, connId }: TileServer): Basemap => ({
    name,
    kind: info.kind,
    minZoom: info.minZoom,
    maxZoom: info.maxZoom,
    bounds: info.bounds as Basemap["bounds"],
    layers: info.layers,
    attribution: plainText(info.attribution),
    async tile(z, x, y, signal) {
      const data = await bytesOf(map.basemapTile({ connId, name, z, x, y }), signal);
      if (data.byteLength === 0) return null;
      const packed = data.byteLength > 2 && new DataView(data).getUint16(0) === 0x1f8b;
      return checkTile(info.kind, await unpack(data, packed ? Compression.Gzip : Compression.None, MAX_TILE));
    },
    through,
  });
  return through(server);
}

/** A map source of the server. Its handle ends by itself when nobody uses it, and is opened again when asked for more. */
export async function openMapSource({ map, disconnect }: Pick<MightyClient["db"], "map" | "disconnect">, { id, name }: { id: string; name: string }): Promise<Basemap> {
  const info = await map.openSource({ profileId: id });
  let open = Promise.resolve(info.connId);
  const ask = async (file: DbMapFile, signal?: AbortSignal): Promise<ArrayBuffer> => {
    const mine = open;
    const connId = await mine;
    try {
      return await bytesOf(map.sourceFile({ connId, file }), signal);
    } catch (e) {
      const gone = isRpcError(e) && (e.details as { resource?: string } | undefined)?.resource === "connection";
      if (!gone || signal?.aborted) throw e;
      // Many tiles fail together; one of them opens it, once.
      if (open === mine) {
        const next = map.openSource({ profileId: id }).then((o) => o.connId);
        open = next;
        // The one that ended is asked again, so the next file tries to open it once more.
        next.catch(() => {
          if (open === next) open = mine;
        });
      }
      return bytesOf(map.sourceFile({ connId: await open, file }), signal);
    }
  };
  const close = () => void open.then((connId) => disconnect({ connId })).catch(() => undefined);
  const style = info.kind
    ? undefined
    : new TextDecoder().decode(
        await ask({ type: "style" }).catch((e: unknown) => {
          close();
          throw e;
        }),
      );
  const kinds = new Map<number, Basemap["kind"]>();
  if (style !== undefined) {
    const { sources } = JSON.parse(style) as { sources: Record<string, { type: Basemap["kind"]; tiles: string[] }> };
    for (const s of Object.values(sources)) kinds.set(Number(s.tiles[0]!.split("/")[4]), s.type);
  }
  const tile = async (source: number, kind: Basemap["kind"], [z, x, y]: number[], signal: AbortSignal) => {
    const data = await ask({ type: "tile", source, z: z!, x: x!, y: y! }, signal);
    return data.byteLength === 0 ? null : checkTile(kind, data);
  };
  return {
    name,
    kind: info.kind ?? "vector",
    minZoom: info.minZoom,
    maxZoom: info.maxZoom,
    bounds: info.bounds as Basemap["bounds"],
    // An XYZ template does not say which layers its tiles have.
    layers: info.layers.length > 0 ? info.layers : KNOWN_LAYERS,
    attribution: plainText(info.attribution),
    tileSize: info.tileSize,
    source: { id, problems: info.problems },
    ...(info.view ? { view: info.view } : {}),
    close,
    tile: (z, x, y, signal) => tile(0, info.kind ?? "vector", [z, x, y], signal),
    ...(style === undefined
      ? {}
      : {
          style,
          async load(path, signal) {
            const [what, ...rest] = path.split("/");
            if (what === "t") return tile(Number(rest[0]), kinds.get(Number(rest[0]))!, rest.slice(1).map(Number), signal);
            if (what === "g") {
              const range = rest.pop()!;
              return checkGlyphs(await ask({ type: "glyphs", fonts: rest.join("/"), start: Number.parseInt(range, 10) }, signal));
            }
            const [, sprite, double, end] = /^(\d+)(@2x)?\.(json|png)$/.exec(rest[0]!)!;
            const data = await ask({ type: "sprite", sprite: Number(sprite), double: double !== undefined, image: end === "png" }, signal);
            if (end === "json") return data.byteLength === 0 ? {} : JSON.parse(new TextDecoder().decode(data));
            const size = pictureSize(data);
            if (!size || Math.max(...size) > MAX_SPRITE_SIDE || size[0] * size[1] > MAX_SPRITE_AREA) throw new Error("not a sprite's picture");
            return data;
          },
        }),
  };
}
