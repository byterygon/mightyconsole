// A table's shapes as tiles (DOC-19 §5.3): PostGIS makes them, the server streams them, and they
// are checked here before MapLibre reads them.
import type { DbMapTable } from "@/gen/api";
import { bytesOf, checkVectorTile, type TileServer } from "./basemap";

/** Tiles asked for at once; the others wait here, where one that has left the screen costs nothing. */
export const MAX_ASKED = 4;
/** Times a tile's polygons may paint it: ten times this holds up each frame, on a good GPU too. */
const MAX_PAINTED = 1_000;

export interface TableTiles {
  /** One tile, checked, and whether the table has more shapes there than it holds. */
  tile(z: number, x: number, y: number, signal: AbortSignal): Promise<{ data: ArrayBuffer | null; full: boolean }>;
}

export function tableTiles({ map, connId }: TileServer, mapId: string): TableTiles {
  let asked = 0;
  const waiting: (() => void)[] = [];
  const turn = (signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      signal.throwIfAborted();
      if (asked < MAX_ASKED) {
        asked += 1;
        return resolve();
      }
      const stop = () => {
        waiting.splice(waiting.indexOf(go), 1);
        reject(signal.reason as Error);
      };
      const go = () => {
        signal.removeEventListener("abort", stop);
        asked += 1;
        resolve();
      };
      waiting.push(go);
      signal.addEventListener("abort", stop, { once: true });
    });
  return {
    async tile(z, x, y, signal) {
      await turn(signal);
      try {
        const call = map.tile({ connId, mapId, z, x, y });
        const data = await bytesOf(call, signal);
        const { full } = await call.result;
        if (data.byteLength === 0) return { data: null, full };
        if (checkVectorTile(data) > MAX_PAINTED) return { data: null, full: true };
        return { data, full };
      } finally {
        asked -= 1;
        waiting.shift()?.();
      }
    },
  };
}

/** The tiles a view of the map shows: its zoom, columns from the west (past the date line, too) and rows. */
export function covers([west, south, east, north]: readonly [number, number, number, number], zoom: number, maxZoom: number): (key: string) => boolean {
  const z = Math.max(0, Math.min(Math.floor(zoom), maxZoom));
  const n = 2 ** z;
  const column = (lng: number) => Math.floor(((lng + 180) / 360) * n);
  const row = (lat: number) => {
    const y = (1 - Math.asinh(Math.tan((Math.max(-85.05, Math.min(85.05, lat)) * Math.PI) / 180)) / Math.PI) / 2;
    return Math.max(0, Math.min(n - 1, Math.floor(y * n)));
  };
  const [from, wide, top, bottom] = [column(west), column(east) - column(west), row(north), row(south)];
  return (key) => {
    const [tz, x, y] = key.split("/").map(Number) as [number, number, number];
    return tz === z && y >= top && y <= bottom && (((x - from) % n) + n) % n <= wide;
  };
}

export type OpenTable = DbMapTable & { mapId: string };
