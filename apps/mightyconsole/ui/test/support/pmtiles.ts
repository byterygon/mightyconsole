// A small PMTiles file and its vector tiles, written by hand (PMTiles v3, MVT 2.1).
import { gzipSync } from "node:zlib";

export function varint(n: number): number[] {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  return [...out, n];
}
export const field = (number: number, body: number[]) => [...varint(number * 8 + 2), ...varint(body.length), ...body];
const zigzag = (n: number) => (n < 0 ? -n * 2 - 1 : n * 2);

/** A layer of one feature: `commands` are MVT geometry integers. */
export const layer = (name: string, kind: 1 | 2 | 3, commands: number[]): number[] =>
  field(3, [...varint(15 * 8), 2, ...field(1, [...Buffer.from(name)]), ...field(2, [...varint(3 * 8), kind, ...field(4, commands.flatMap(varint))]), ...varint(5 * 8), ...varint(4096)]);

/** The commands of a closed ring or a line through `points`. */
export function path(points: [number, number][], close: boolean): number[] {
  const steps = points.map(([x, y], i) => [zigzag(x - (points[i - 1]?.[0] ?? 0)), zigzag(y - (points[i - 1]?.[1] ?? 0))]);
  return [9, ...steps[0]!, (points.length - 1) * 8 + 2, ...steps.slice(1).flat(), ...(close ? [15] : [])];
}

export interface PmtilesInput {
  /** Tiles by their PMTiles id, ascending (0 is zoom 0). */
  tiles: { id: number; data: Uint8Array }[];
  metadata?: unknown;
  maxZoom?: number;
  /** 1: MVT, 2: PNG. */
  tileType?: number;
  /** 2: gzip, 3: brotli (not packed for real). */
  tileCompression?: number;
  /** In place of the root directory. */
  directory?: number[];
}

export function pmtiles({ tiles, metadata = {}, maxZoom = 0, tileType = 1, tileCompression = 2, directory }: PmtilesInput): Uint8Array<ArrayBuffer> {
  const packed = tiles.map((t) => (tileCompression === 2 ? gzipSync(t.data) : Buffer.from(t.data)));
  const root = gzipSync(
    Uint8Array.from(directory ?? [...varint(tiles.length), ...tiles.flatMap((t, i) => varint(t.id - (tiles[i - 1]?.id ?? 0))), ...tiles.flatMap(() => [1]), ...packed.flatMap((p) => varint(p.length)), ...packed.flatMap((_, i) => (i === 0 ? [1] : [0]))]),
  );
  const json = gzipSync(JSON.stringify(metadata));
  const header = Buffer.alloc(127);
  header.write("PMTiles", 0, "latin1");
  header[7] = 3;
  const size = packed.reduce((n, p) => n + p.length, 0);
  const sections = [127, root.length, 127 + root.length, json.length, 127 + root.length + json.length, 0, 127 + root.length + json.length, size, tiles.length, tiles.length, tiles.length];
  sections.forEach((n, i) => header.writeBigUInt64LE(BigInt(n), 8 + i * 8));
  header[96] = 1;
  header[97] = 2;
  header[98] = tileCompression;
  header[99] = tileType;
  header[101] = maxZoom;
  [-180, -85, 180, 85].forEach((d, i) => header.writeInt32LE(d * 1e7, 102 + i * 4));
  return Uint8Array.from(Buffer.concat([header, root, json, ...packed]));
}
