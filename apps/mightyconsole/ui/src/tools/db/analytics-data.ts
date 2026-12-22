// The column profile and the pivot of a result's loaded rows (DOC-19 §4.2). Pure: they are
// computed in analysis-worker.ts, off the UI thread.
import { type ColumnFormat, columnFormat } from "@byterygon/data-grid";
import { type ChartInput, computeChart } from "./chart-data";
import { decodeShapes } from "./shapes";

type Batches = ChartInput["batches"];
type Fields = ChartInput["fields"];

export const AGGS = ["count", "sum", "avg", "min", "max"] as const;
export type Agg = (typeof AGGS)[number];

export interface ProfileInput {
  fields: Fields;
  batches: Batches;
  /** Index into `fields`. */
  profile: number;
}

export interface PivotSpec {
  /** Column indices: what is grouped by, what becomes columns (`null`: none), what is aggregated (`null` for count). */
  rows: number;
  columns: number | null;
  agg: Agg;
  value: number | null;
}

export interface PivotInput {
  fields: Fields;
  batches: Batches;
  pivot: PivotSpec;
}

export interface MapInput {
  fields: Fields;
  batches: Batches;
  /** Index into `fields`: the geometry or geography column. */
  map: number;
}

export type AnalysisInput = ChartInput | ProfileInput | PivotInput | MapInput;

export const analyze = (input: AnalysisInput) => ("map" in input ? decodeShapes(input) : "profile" in input ? computeProfile(input) : "pivot" in input ? computePivot(input) : computeChart(input));

/** What a column's values are ordered and summarised as. */
export type ColumnKind = "number" | "datetime" | "text" | "other";

export const kindOf = (format: ColumnFormat): ColumnKind =>
  format.family === "integer" || format.family === "decimal" ? "number" : format.family === "datetime" ? "datetime" : format.family === "text" ? "text" : "other";

/** More different values than this are estimated (DOC-19 §4.2), and the common ones counted roughly. */
export const EXACT_VALUES = 100_000;
export const TOP_VALUES = 10;
export const HISTOGRAM_BINS = 28;
/** A longer value is told apart by its start, length and hash, so a map of them stays small. */
const KEY_LENGTH = 200;

/** FNV-1a over the whole text, then MurmurHash3's finisher (FNV alone is too even in the high bits). */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** A copy of its own: a slice would keep the whole long value alive. */
const copy = (text: string) => new TextDecoder().decode(new TextEncoder().encode(text));
const keyOf = (value: string, h = () => hash(value)) => (value.length <= KEY_LENGTH ? value : `${copy(value.slice(0, KEY_LENGTH))}…\u0000${value.length}:${h()}`);
/** One spelling per number, as PostgreSQL has one value: 1.00 is 1, -0 is 0. No float in between, so no digit is lost. */
const canonical = (kind: ColumnKind, text: string) => (kind !== "number" ? text : text === "-0" ? "0" : /^-?\d+\.\d*$/.test(text) ? text.replace(/\.?0+$/, "").replace(/^-0$/, "0") : text);
/** The text of a key (PostgreSQL text holds no NUL). */
const shown = (key: string) => key.split("\u0000")[0]!;

/** HyperLogLog with 2^14 registers: about 0.8 % off. */
function estimator() {
  const registers = new Uint8Array(1 << 14);
  return {
    add(h: number) {
      const i = h >>> 18;
      const rank = Math.min(Math.clz32(h << 14) + 1, 19);
      if (rank > registers[i]!) registers[i] = rank;
    },
    count() {
      const m = registers.length;
      let sum = 0;
      let zero = 0;
      for (const r of registers) {
        sum += 2 ** -r;
        if (r === 0) zero++;
      }
      const raw = (0.7213 / (1 + 1.079 / m)) * m * (m / sum);
      return Math.round(raw <= 2.5 * m && zero > 0 ? m * Math.log(m / zero) : raw);
    },
  };
}

/** A date, timestamp or time as milliseconds (±infinity kept); NaN when it cannot be placed. */
function instant(text: string): number {
  if (text === "infinity") return Infinity;
  if (text === "-infinity") return -Infinity;
  const m = /^(?:(\d{4,})-(\d\d)-(\d\d))?[ ]?(?:(\d\d):(\d\d):(\d\d(?:\.\d+)?))?(?:\+00:00)?( BC)?$/.exec(text);
  if (!m || (m[1] === undefined && m[4] === undefined)) return NaN;
  const day = new Date(0);
  if (m[1] !== undefined) day.setUTCFullYear(m[7] ? 1 - Number(m[1]) : Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getTime() + (Number(m[4] ?? 0) * 3600 + Number(m[5] ?? 0) * 60 + Number(m[6] ?? 0)) * 1000;
}

/** Two plain decimals, digit by digit; `null` when one is written another way (1e+21, NaN). */
function compareDigits(a: string, b: string): number | null {
  const parts = (s: string) => /^(-?)0*(\d*)(?:\.(\d*?)0*)?$/.exec(s);
  const x = parts(a);
  const y = parts(b);
  if (!x || !y) return null;
  if (x[1] !== y[1]) return x[1] ? -1 : 1;
  const [xi, yi, xf, yf] = [x[2]!, y[2]!, x[3] ?? "", y[3] ?? ""];
  const size = xi.length - yi.length || (xi < yi ? -1 : xi > yi ? 1 : xf < yf ? -1 : xf > yf ? 1 : 0);
  return x[1] ? -size : size;
}

/**
 * Orders two values of one column. `na`, `nb` are their float (or millisecond) places: rounding
 * never swaps two of them, so the text decides only a tie (bigint and numeric beyond 2^53,
 * microseconds).
 */
function compare(kind: ColumnKind, a: string, b: string, na: number, nb: number): number {
  // NaN (and what has no place) comes last, as PostgreSQL sorts NaN.
  if (Number.isNaN(na) !== Number.isNaN(nb)) return Number.isNaN(na) ? 1 : -1;
  if (na < nb || na > nb) return na < nb ? -1 : 1;
  if (kind === "number") return compareDigits(a, b) ?? 0;
  return a < b ? -1 : a > b ? 1 : 0;
}

const place = (kind: ColumnKind, text: string) => (kind === "number" ? Number(text) : kind === "datetime" ? instant(text) : NaN);

/** More significant digits than a float64 holds. */
const rounded = (text: string) => text.replace(/e.*$/i, "").replace(/[-.]/g, "").replace(/^0+|0+$/g, "").length > 15;

export interface ProfileResult {
  kind: ColumnKind;
  /** Rows loaded that went into it. */
  rows: number;
  nulls: number;
  distinct: number;
  distinctApprox: boolean;
  top: { value: string; count: number }[];
  /** A count in `top` is at most this much too low. */
  topError: number;
  /** As the column writes them. */
  min: string | null;
  max: string | null;
  mean: number | null;
  meanApprox: boolean;
  /** Counts of equal-width slices between the lowest and highest finite value. */
  histogram: number[];
  from: string;
  to: string;
  /** NaN and infinite values (numbers), or dates with no place: not in the mean or histogram. */
  skipped: number;
  /** Text only. */
  empty: number;
  shortest: number | null;
  longest: number | null;
}

/** Characters as PostgreSQL counts them: a surrogate pair is one. */
const length = (text: string) => text.length - (text.match(/[\udc00-\udfff]/g)?.length ?? 0);

export function computeProfile({ fields, batches, profile }: ProfileInput): ProfileResult {
  const format = columnFormat(fields[profile]!);
  const kind = kindOf(format);
  const ordered = kind === "number" || kind === "datetime";
  const counts = new Map<string, number>();
  const distinct = estimator();
  let topError = 0;
  const out: ProfileResult = { kind, rows: 0, nulls: 0, distinct: 0, distinctApprox: false, top: [], topError: 0, min: null, max: null, mean: null, meanApprox: false, histogram: [], from: "", to: "", skipped: 0, empty: 0, shortest: null, longest: null };
  let minAt = NaN;
  let maxAt = NaN;
  let low: [number, string] = [Infinity, ""];
  let high: [number, string] = [-Infinity, ""];
  let sum = 0;
  let finite = 0;
  const total = batches.reduce((n, b) => n + b.numRows, 0);
  /** The finite places, for the histogram's second pass. */
  const places = new Float64Array(ordered ? total : 0);
  for (const batch of batches) {
    const data = batch.columns[profile]!;
    for (let r = 0; r < batch.numRows; r++) {
      out.rows++;
      const text = format.value(data, r);
      if (text === null) {
        out.nulls++;
        continue;
      }
      const same = canonical(kind, text);
      const h = hash(same);
      distinct.add(h);
      const key = keyOf(same, () => h);
      const count = counts.get(key);
      if (count !== undefined) counts.set(key, count + 1);
      else if (counts.size < EXACT_VALUES) counts.set(key, 1);
      else {
        // Misra-Gries: no room, so every value gives one up. The common ones survive.
        topError++;
        for (const [k, n] of counts) {
          if (n === 1) counts.delete(k);
          else counts.set(k, n - 1);
        }
      }
      if (kind === "text") {
        const n = length(text);
        if (n === 0) out.empty++;
        if (out.shortest === null || n < out.shortest) out.shortest = n;
        if (out.longest === null || n > out.longest) out.longest = n;
      }
      if (!ordered) continue;
      const at = place(kind, text);
      // NaN has no order; infinity has one, but no place on an axis or in a mean.
      if (!Number.isNaN(at)) {
        if (out.min === null || compare(kind, text, out.min, at, minAt) < 0) (out.min = text), (minAt = at);
        if (out.max === null || compare(kind, text, out.max, at, maxAt) > 0) (out.max = text), (maxAt = at);
      }
      if (!Number.isFinite(at)) {
        out.skipped++;
        continue;
      }
      places[finite++] = at;
      if (at < low[0]) low = [at, text];
      if (at > high[0]) high = [at, text];
      if (kind === "number") {
        sum += at;
        if (!out.meanApprox && rounded(text)) out.meanApprox = true;
      }
    }
  }
  out.distinctApprox = topError > 0;
  out.distinct = out.distinctApprox ? distinct.count() : counts.size;
  out.topError = topError;
  out.top = [...counts]
    // A count no larger than what was given up says nothing about which value is common.
    .filter(([, n]) => topError === 0 || n > topError)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_VALUES)
    .map(([key, count]) => ({ value: shown(key), count }));
  if (finite > 0) {
    if (kind === "number") out.mean = sum / finite;
    const [lo, hi] = [low[0], high[0]];
    out.from = low[1];
    out.to = high[1];
    // Whole numbers of a short range get a bar each.
    const whole = format.family === "integer" && hi - lo < HISTOGRAM_BINS;
    const bins = hi === lo ? 1 : whole ? hi - lo + 1 : HISTOGRAM_BINS;
    out.histogram = new Array<number>(bins).fill(0);
    for (let i = 0; i < finite; i++) {
      // Halved below, so that a range as wide as the doubles does not overflow.
      const at = places[i]! - lo;
      out.histogram[hi === lo ? 0 : whole ? at : Math.min(bins - 1, Math.floor(((places[i]! / 2 - lo / 2) / (hi / 2 - lo / 2)) * bins))]!++;
    }
  }
  return out;
}

export const PIVOT_ROWS = 100;
export const PIVOT_COLUMNS = 20;
/** Groups kept; rows of further ones are counted, not grouped. */
export const PIVOT_GROUPS = 100_000;

/** A count or a float; `min`/`max` keep the column's text; `null` when no value went in. */
export type PivotCell = number | string | null;

export interface PivotResult {
  /** Rows loaded that went into it. */
  rows: number;
  /** The column values that became columns, as the column writes them; `null` is NULL. */
  columns: (string | null)[];
  groups: { key: string | null; cells: PivotCell[]; total: PivotCell }[];
  /** All groups, `groups` being the first of them. */
  groupCount: number;
  /** Rows of groups past `PIVOT_GROUPS`. */
  ungrouped: number;
  /** Rows whose column value has no column (they are in the totals). */
  uncolumned: number;
  /** Values left out: NULL, NaN or infinite. */
  skipped: number;
  /** Sums or means carry about 15 digits only. */
  approx: boolean;
}

interface Acc {
  n: number;
  sum: number;
  best: string;
  at: number;
}

export function computePivot({ fields, batches, pivot }: PivotInput): PivotResult {
  const formats = fields.map(columnFormat);
  const { agg } = pivot;
  const by = formats[pivot.rows]!;
  const across = pivot.columns === null ? null : formats[pivot.columns]!;
  const of = agg === "count" || pivot.value === null ? null : formats[pivot.value]!;
  const out: PivotResult = { rows: 0, columns: [], groups: [], groupCount: 0, ungrouped: 0, uncolumned: 0, skipped: 0, approx: false };
  /** Column value key → its place among the columns. */
  const slots = new Map<string | null, number>();
  const groups = new Map<string | null, { cells: (Acc | undefined)[]; total: Acc }>();
  const byKind = kindOf(by);
  const acrossKind = across ? kindOf(across) : "other";
  const acc = (): Acc => ({ n: 0, sum: 0, best: "", at: NaN });
  const add = (a: Acc, text: string, at: number) => {
    a.n++;
    if (agg === "sum" || agg === "avg") a.sum += at;
    else if (a.n === 1 || compare("number", text, a.best, at, a.at) * (agg === "min" ? -1 : 1) > 0) (a.best = text), (a.at = at);
  };
  for (const batch of batches) {
    const data = batch.columns[pivot.rows]!;
    for (let r = 0; r < batch.numRows; r++) {
      out.rows++;
      let slot: number | undefined;
      if (across) {
        const value = across.value(batch.columns[pivot.columns!]!, r);
        const key = value === null ? null : keyOf(canonical(acrossKind, value));
        slot = slots.get(key);
        if (slot === undefined && slots.size < PIVOT_COLUMNS) {
          slots.set(key, (slot = slots.size));
          out.columns.push(value);
        }
      }
      const value = by.value(data, r);
      const key = value === null ? null : keyOf(canonical(byKind, value));
      let group = groups.get(key);
      if (!group) {
        if (groups.size >= PIVOT_GROUPS) {
          out.ungrouped++;
          continue;
        }
        groups.set(key, (group = { cells: [], total: acc() }));
      }
      if (across && slot === undefined) out.uncolumned++;
      const cell = slot === undefined ? undefined : (group.cells[slot] ??= acc());
      let text = "";
      let at = 0;
      if (of) {
        const read = of.value(batch.columns[pivot.value!]!, r);
        at = read === null ? NaN : Number(read);
        if (!Number.isFinite(at)) {
          out.skipped++;
          continue;
        }
        text = read!;
        if ((agg === "sum" || agg === "avg") && !out.approx && rounded(text)) out.approx = true;
      }
      add(group.total, text, at);
      if (cell) add(cell, text, at);
    }
  }
  const figure = (a: Acc): PivotCell => {
    if (agg === "count") return a.n;
    if (a.n === 0) return null;
    if (agg === "min" || agg === "max") return a.best;
    if (Math.abs(a.sum) > Number.MAX_SAFE_INTEGER) out.approx = true;
    return agg === "sum" ? a.sum : a.sum / a.n;
  };
  /** NULL last, numbers and dates by value, other values by their text. */
  const sorter = (format: ColumnFormat) => {
    const kind = kindOf(format);
    return (a: string | null, b: string | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : compare(kind, a, b, place(kind, a), place(kind, b)));
  };
  const order = across ? out.columns.map((_, i) => i).sort((a, b) => sorter(across)(out.columns[a]!, out.columns[b]!)) : [];
  out.groupCount = groups.size;
  out.groups = [...groups.keys()]
    .sort(sorter(by))
    .slice(0, PIVOT_ROWS)
    .map((key) => {
      const group = groups.get(key)!;
      return { key: key === null ? null : shown(key), cells: order.map((i) => (group.cells[i] ? figure(group.cells[i]) : agg === "count" ? 0 : null)), total: figure(group.total) };
    });
  out.columns = order.map((i) => out.columns[i]!);
  return out;
}
