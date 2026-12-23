// The offline basemap (DOC-19 §5.4, DOC-33 OQ 8): a PMTiles file the person picks, read in this
// browser, or an MBTiles file of the server's basemaps folder, asked a tile at a time. The file is not trusted: how much is read and unpacked at a time is bounded, a
// directory's or a tile's counts are checked before a library believes them (one small number in a
// vector tile can ask MapLibre's worker for gigabytes), and a picture's size is read first.
import { Compression, PMTiles, SharedPromiseCache, type Source, TileType } from "pmtiles";
import type { MightyClient } from "@/app/client";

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
  /** Each length-delimited field with its number; the others are passed over. */
  *fields(): Generator<[field: number, body: Wire]> {
    while (this.at < this.end) {
      const key = this.varint();
      const wire = key % 8;
      if (wire === 0) this.varint();
      else {
        const size = wire === 1 ? 8 : wire === 5 ? 4 : wire === 2 ? this.varint() : NaN;
        const to = this.at + size;
        if (!(to <= this.end)) throw new Error("damaged");
        if (wire === 2) {
          const body = new Wire(this.bytes, to);
          body.at = this.at;
          yield [Math.floor(key / 8), body];
        }
        this.at = to;
      }
    }
  }
}

/** Throws unless a vector tile's geometry commands are ones its bytes can hold. */
export function checkVectorTile(data: ArrayBuffer): void {
  let total = 0;
  for (const [layerField, layer] of new Wire(new Uint8Array(data)).fields()) {
    if (layerField !== 3) continue;
    for (const [featureField, feature] of layer.fields()) {
      if (featureField !== 2) continue;
      for (const [field, geometry] of feature.fields()) {
        if (field !== 4) continue;
        let vertices = 0;
        while (geometry.at < geometry.end) {
          const command = geometry.varint();
          const n = Math.floor(command / 8);
          const id = command % 8;
          // ClosePath takes no bytes, so its count is the one that must be 1.
          if (id === 7 ? n !== 1 : (id !== 1 && id !== 2) || n > geometry.end - geometry.at) throw new Error("damaged");
          vertices += n;
          if (id !== 7) for (let i = 0; i < n * 2; i++) geometry.varint();
        }
        total += vertices;
        if (vertices > MAX_FEATURE_VERTICES || total > MAX_TILE_VERTICES) throw new Error("too large");
      }
    }
  }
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
      const call = map.basemapTile({ connId, name, z, x, y });
      const stop = () => call.cancel();
      signal.addEventListener("abort", stop, { once: true });
      try {
        const parts: BlobPart[] = [];
        for await (const chunk of call.chunks()) parts.push(chunk as Uint8Array<ArrayBuffer>);
        await call.result;
        const data = await new Blob(parts).arrayBuffer();
        if (data.byteLength === 0) return null;
        const packed = data.byteLength > 2 && new DataView(data).getUint16(0) === 0x1f8b;
        return checkTile(info.kind, await unpack(data, packed ? Compression.Gzip : Compression.None, MAX_TILE));
      } finally {
        signal.removeEventListener("abort", stop);
      }
    },
    through,
  });
  return through(server);
}
