// What a result's chart draws (DOC-19 §4.1): from the loaded Arrow batches, the rows the Chart
// component takes, grouped, sorted and reduced so that a million loaded rows stay a few hundred
// points. Pure: it runs in analysis-worker.ts, off the UI thread.
import { type ColumnFormat, columnFormat } from "@byterygon/data-grid";
import type { ArrowBuffer, ArrowData, ArrowField } from "@byterygon/ambidex/arrow";

export const CHART_TYPES = ["line", "area", "bar", "scatter"] as const;
export const AGGREGATIONS = ["none", "sum", "avg", "count", "min", "max"] as const;
export type ChartType = (typeof CHART_TYPES)[number];
export type Aggregation = (typeof AGGREGATIONS)[number];

/** What the tab keeps (DOC-33 OQ 6): columns by name; an absent one is chosen from the result. */
export interface ChartConfig {
  open: boolean;
  type: ChartType;
  x?: string;
  y?: string[];
  /** `null`: no series column. */
  series?: string | null;
  agg?: Aggregation;
}

/** The stored value, whatever is in it. */
export function readChartConfig(value: unknown): ChartConfig {
  const v = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  const out: ChartConfig = { open: v["open"] === true, type: CHART_TYPES.find((t) => t === v["type"]) ?? "line" };
  if (typeof v["x"] === "string") out.x = v["x"];
  if (Array.isArray(v["y"])) out.y = v["y"].filter((y): y is string => typeof y === "string");
  if (typeof v["series"] === "string" || v["series"] === null) out.series = v["series"];
  const agg = AGGREGATIONS.find((a) => a === v["agg"]);
  if (agg) out.agg = agg;
  return out;
}

export const isNumeric = (format: ColumnFormat) => format.family === "integer" || format.family === "decimal";

export interface ResolvedChart {
  type: ChartType;
  /** Column indices in the result. */
  x: number;
  y: number[];
  series: number | null;
  agg: Aggregation;
}

/**
 * The stored choice against this result's columns: a column that is not there (another statement
 * now) falls back to the default, and the stored name stays for when it comes back. `null`: no
 * column of numbers to chart.
 */
export function resolveChart(config: ChartConfig, fields: readonly ArrowField[]): ResolvedChart | null {
  const formats = fields.map(columnFormat);
  const numbers = formats.flatMap((f, i) => (isNumeric(f) ? [i] : []));
  if (numbers.length === 0) return null;
  const find = (name: string | null | undefined) => (typeof name === "string" ? fields.findIndex((f) => f.name === name) : -1);
  let x = find(config.x);
  if (x < 0) x = formats.findIndex((f) => f.family === "datetime");
  if (x < 0) x = formats.findIndex((f) => !isNumeric(f));
  if (x < 0) x = 0;
  let y = (config.y ?? []).map(find).filter((i) => i >= 0 && numbers.includes(i));
  if (y.length === 0) y = [numbers.find((i) => i !== x) ?? numbers[0]!];
  const series = find(config.series);
  return { type: config.type, x, y, series: series < 0 || series === x ? null : series, agg: config.agg ?? (config.type === "scatter" ? "none" : "sum") };
}

/** The columns of the loaded rows that a chart reads: `columns[i]` of every batch belongs to `fields[i]`. */
export interface ChartInput {
  fields: readonly ArrowField[];
  batches: readonly { readonly numRows: number; readonly columns: readonly ArrowData[] }[];
  /** Indices into `fields`. */
  chart: ResolvedChart;
}

/** A copy of one array that owns its buffers (the decoder's are views of a whole message). */
export function compact(data: ArrowData, buffers: ArrayBuffer[]): ArrowData {
  const copy = <T extends ArrowBuffer>(a: T): T => {
    const out = a.slice() as T;
    buffers.push(out.buffer as ArrayBuffer);
    return out;
  };
  return {
    ...data,
    ...(data.validity ? { validity: copy(data.validity) } : {}),
    ...(data.offsets ? { offsets: copy(data.offsets) } : {}),
    ...(data.values ? { values: copy(data.values) } : {}),
    ...(data.typeIds ? { typeIds: copy(data.typeIds) } : {}),
    ...(data.variadic ? { variadic: data.variadic.map(copy) } : {}),
    children: data.children.map((c) => compact(c, buffers)),
    ...(data.dictionary ? { dictionary: data.dictionary.map((c) => compact(c, buffers)) } : {}),
  };
}

export type XKind = "category" | "number" | "date" | "datetime" | "time";

export interface ChartResult {
  /** One object per drawn position: `x`, and `s0`, `s1`, … (null: no number there; NaN: no point). */
  data: Record<string, number | string | null>[];
  series: { key: string; label: string }[];
  /** For a scatter chart `data.x` is a number: this says how to write it. */
  xKind: XKind;
  /** A scatter chart's category names, by their x. */
  categories?: string[];
  /** Rows loaded that went into it. */
  rows: number;
  /** Values left out: a Y that is NULL, NaN or infinite, or (scatter) an X with no place. */
  skipped: number;
  /** More series than `MAX_SERIES`: only the first ones are drawn. */
  moreSeries: boolean;
  /** Bars: the number of x values when only the first `MAX_BARS` are drawn. */
  moreX: number;
  /** Fewer points are drawn than there are (the lowest and highest of each slice stay). */
  reduced: boolean;
}

export const MAX_SERIES = 8;
export const MAX_BARS = 100;
/** Slices of a long line: two points each. */
export const LINE_SLICES = 500;
/** A long scatter keeps one point per cell of this grid, per series. */
const GRID = [160, 100] as const;

/** `-infinity`, `NaN`, NULL and dates before year 1 are no position. */
function timeOf(text: string): number {
  // A time of day is placed within one day.
  if (/^\d\d:\d\d:\d\d(?:\.\d+)?$/.test(text)) return Date.parse(`1970-01-01T${text}Z`);
  const iso = /^(\d{4,}-\d\d-\d\d)(?: (\d\d:\d\d:\d\d(?:\.\d+)?)(\+00:00)?)?$/.exec(text);
  return iso ? Date.parse(`${iso[1]}T${iso[2] ?? "00:00:00"}Z`) : NaN;
}

interface Cell {
  sum: number;
  n: number;
  min: number;
  max: number;
}

export function computeChart({ fields, batches, chart }: ChartInput): ChartResult {
  const formats = fields.map(columnFormat);
  const family = formats[chart.x]!.family;
  const kind: XKind = family === "integer" || family === "decimal" ? "number" : family === "datetime" ? (formats[chart.x]!.label === "date" ? "date" : /^Time(32|64)/.test(formats[chart.x]!.arrowType) ? "time" : "datetime") : "category";
  const position = (text: string | null) => (text === null ? NaN : kind === "number" ? Number(text) : kind === "category" ? NaN : timeOf(text));
  const none = chart.agg === "none";
  const scatter = chart.type === "scatter";

  // Series: each value of the series column (or one), times each y column.
  const groups = new Map<string | null, number>();
  const series: ChartResult["series"] = [];
  const slots = new Map<number, number>();
  let moreSeries = false;
  const slotOf = (group: number, groupName: string | null, yi: number): number | undefined => {
    const id = group * chart.y.length + yi;
    let slot = slots.get(id);
    if (slot === undefined) {
      if (series.length >= MAX_SERIES) {
        moreSeries = true;
        return undefined;
      }
      slot = series.length;
      const y = fields[chart.y[yi]!]!.name;
      series.push({ key: `s${slot}`, label: chart.series === null ? y : chart.y.length > 1 ? `${groupName ?? "NULL"} · ${y}` : (groupName ?? "NULL") });
      slots.set(id, slot);
    }
    return slot;
  };

  const xs: (string | null)[] = [];
  /** Aggregating: per x, per series. */
  const cells: (Cell | undefined)[][] = [];
  const at = new Map<string | null, number>();
  /** Not aggregating: per row, the one series it belongs to (or each y). */
  const points: [x: number, slot: number, value: number | null][] = [];
  let skipped = 0;
  let rows = 0;
  for (const batch of batches) {
    const xData = batch.columns[chart.x]!;
    for (let r = 0; r < batch.numRows; r++) {
      rows++;
      const x = formats[chart.x]!.value(xData, r);
      let i = none ? undefined : at.get(x);
      if (i === undefined) {
        i = xs.length;
        xs.push(x);
        if (!none) {
          at.set(x, i);
          cells.push([]);
        }
      }
      const groupName = chart.series === null ? null : formats[chart.series]!.value(batch.columns[chart.series]!, r);
      let group = groups.get(groupName);
      if (group === undefined) groups.set(groupName, (group = groups.size));
      for (let yi = 0; yi < chart.y.length; yi++) {
        const column = chart.y[yi]!;
        const text = formats[column]!.value(batch.columns[column]!, r);
        const slot = slotOf(group, groupName, yi);
        // shortcut: sums and large bigint or numeric values are float64 (about 15 digits), enough to draw; exact figures come from a GROUP BY on the server.
        const value = text === null ? NaN : Number(text);
        const ok = Number.isFinite(value);
        if (!ok) skipped++;
        if (slot === undefined) continue;
        if (none) {
          points.push([i, slot, ok ? value : null]);
          continue;
        }
        const cell = (cells[i]![slot] ??= { sum: 0, n: 0, min: Infinity, max: -Infinity });
        // Count counts values that are not NULL, whatever they are; the others need a number.
        if (chart.agg === "count" ? text !== null : ok) {
          cell.n++;
          if (ok) {
            cell.sum += value;
            if (value < cell.min) cell.min = value;
            if (value > cell.max) cell.max = value;
          }
        }
      }
    }
  }
  if (chart.agg === "count") skipped = 0;

  // Numbers and times go in their order; other x values keep the result's (its ORDER BY).
  const order = xs.map((_, i) => i);
  const places = kind === "category" ? null : xs.map(position);
  if (places) order.sort((a, b) => (Number.isNaN(places[a]!) ? 1 : Number.isNaN(places[b]!) ? -1 : places[a]! - places[b]!) || a - b);
  const width = series.length;
  const empty = () => new Array<number | null>(width).fill(NaN);
  let table: { x: number; values: (number | null)[] }[];
  if (none) {
    const byRow = new Map<number, (number | null)[]>();
    for (const [i, slot, value] of points) {
      let values = byRow.get(i);
      if (!values) byRow.set(i, (values = empty()));
      values[slot] = value;
    }
    table = order.map((i) => ({ x: i, values: byRow.get(i) ?? empty() }));
  } else {
    const of = (c: Cell | undefined): number | null => {
      if (!c) return NaN;
      if (chart.agg === "count") return c.n;
      if (c.n === 0) return null;
      return chart.agg === "sum" ? c.sum : chart.agg === "avg" ? c.sum / c.n : chart.agg === "min" ? c.min : c.max;
    };
    table = order.map((i) => ({ x: i, values: Array.from({ length: width }, (_, s) => of(cells[i]![s])) }));
  }

  const name = (i: number) => xs[i] ?? "NULL";
  const row = (x: number | string, values: (number | null)[]) => {
    const out: Record<string, number | string | null> = { x };
    for (let s = 0; s < width; s++) out[`s${s}`] = values[s]!;
    return out;
  };
  const result: ChartResult = { data: [], series, xKind: kind, rows, skipped, moreSeries, moreX: 0, reduced: false };

  if (scatter) {
    // x is a number (a category's index otherwise); a row without one is no point.
    // A category has one place, however many rows name it.
    const category = new Map<string | null, number>();
    if (kind === "category") {
      for (const i of order) if (!category.has(xs[i]!)) category.set(xs[i]!, category.size);
      result.categories = [...category.keys()].map((x) => x ?? "NULL");
    }
    const all: [x: number, series: number, y: number][] = [];
    for (const { x, values } of table) {
      const place = places ? places[x]! : category.get(xs[x]!)!;
      values.forEach((v, s) => {
        if (v === null || Number.isNaN(v)) return;
        if (Number.isFinite(place)) all.push([place, s, v]);
        else result.skipped++;
      });
    }
    let keep = all;
    if (all.length > LINE_SLICES * 2) {
      const xr = all.reduce<[number, number]>(([lo, hi], p) => [Math.min(lo, p[0]), Math.max(hi, p[0])], [Infinity, -Infinity]);
      const yr = all.reduce<[number, number]>(([lo, hi], p) => [Math.min(lo, p[2]), Math.max(hi, p[2])], [Infinity, -Infinity]);
      const cellOf = (v: number, [lo, hi]: [number, number], n: number) => (hi === lo ? 0 : Math.round(((v - lo) / (hi - lo)) * n));
      // Each series' lowest and highest x and y always stay: one point for each, however many tie.
      const edges: number[][] = [];
      all.forEach(([x, s, y], i) => {
        const e = (edges[s] ??= [i, i, i, i]);
        if (x < all[e[0]!]![0]) e[0] = i;
        if (x > all[e[1]!]![0]) e[1] = i;
        if (y < all[e[2]!]![2]) e[2] = i;
        if (y > all[e[3]!]![2]) e[3] = i;
      });
      const stay = new Set(edges.flat());
      const seen = new Set<number>();
      keep = all.filter(([x, s, y], i) => {
        const key = (cellOf(x, xr, GRID[0]) * (GRID[1] + 1) + cellOf(y, yr, GRID[1])) * MAX_SERIES + s;
        if (seen.has(key) && !stay.has(i)) return false;
        seen.add(key);
        return true;
      });
      result.reduced = keep.length < all.length;
    }
    keep.sort((a, b) => a[0] - b[0]);
    result.data = keep.map(([x, s, y]) => {
      const values = empty();
      values[s] = y;
      return row(x, values);
    });
    return result;
  }

  if (chart.type === "bar" && table.length > MAX_BARS) {
    result.moreX = table.length;
    table = table.slice(0, MAX_BARS);
  }
  if (table.length <= LINE_SLICES * 2) {
    result.data = table.map((p) => row(name(p.x), p.values));
    return result;
  }
  // Per slice, the rows where a series is lowest or highest, each at its own x. Every slice gives as
  // many rows: the chart spaces them by their place in the list, so fewer would narrow that stretch.
  result.reduced = true;
  for (let c = 0; c < LINE_SLICES; c++) {
    const from = Math.floor((c * table.length) / LINE_SLICES);
    const to = Math.floor(((c + 1) * table.length) / LINE_SLICES);
    const picked = new Set<number>();
    /** What a series with no number in this slice shows: a gap, or nothing. */
    const none = empty();
    const found: boolean[] = [];
    for (let s = 0; s < width; s++) {
      let lo = -1;
      let hi = -1;
      for (let i = from; i < to; i++) {
        const v = table[i]!.values[s]!;
        if (v === null) none[s] = null;
        if (v === null || Number.isNaN(v)) continue;
        if (lo < 0 || v < table[lo]!.values[s]!) lo = i;
        if (hi < 0 || v > table[hi]!.values[s]!) hi = i;
      }
      found[s] = lo >= 0;
      if (lo >= 0) picked.add(lo).add(hi);
    }
    const n = Math.min(2 * width, to - from);
    for (let k = 0; k < n && picked.size < n; k++) picked.add(from + Math.floor((k * (to - from)) / n));
    for (let i = from; picked.size < n; i++) picked.add(i);
    for (const i of [...picked].sort((a, b) => a - b)) {
      const values = table[i]!.values.map((v, s) => (!found[s] ? none[s]! : v === null ? NaN : v));
      result.data.push(row(name(table[i]!.x), values));
    }
  }
  return result;
}
