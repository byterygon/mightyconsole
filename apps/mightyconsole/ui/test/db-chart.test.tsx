// The chart of a result (DOC-19 §4.1): what is drawn from the loaded batches (aggregation with
// NULL, NaN, bigint, numeric and dates; reduction that keeps the extremes), the choice kept with
// the tab, and the panel's states.
import type { StreamCall } from "@byterygon/ambidex";
import { type ArrowStream, decodeArrow } from "@byterygon/ambidex/arrow";
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import { columnFormat } from "@byterygon/data-grid";
import * as A from "apache-arrow";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Toast } from "@/components/ui/toast";
import { type ChartConfig, type ChartInput, compact, computeChart, LINE_SLICES, MAX_SERIES, readChartConfig, resolveChart } from "@/tools/db/chart-data";
import { ChartPanel } from "@/tools/db/ChartPanel";
import { decoded, ipcChunks } from "../../../../packages/data-grid/test/support.ts";
import { axeViolations, cleanup, click, render, settle, waitFor } from "./support/render";

/** A result's stream as the app's decoder makes it. */
function streamOf(table: A.Table): ArrowStream<unknown> {
  const chunks = ipcChunks(table);
  return decodeArrow({ result: Promise.resolve(null), cancel: () => {}, async *chunks() { yield* chunks; } } as unknown as StreamCall<null, Uint8Array>, inThreadArrowDecoder());
}

const text = (values: (string | null)[]) => A.vectorFromArray(values, new A.Utf8());
const int64 = (values: (bigint | null)[]) => A.vectorFromArray(values, new A.Int64());
const float = (values: (number | null)[]) => A.vectorFromArray(values, new A.Float64());
const date = (values: (string | null)[]) => A.vectorFromArray(values.map((v) => (v === null ? null : new Date(`${v}T00:00:00Z`))), new A.DateDay());

/** `numeric` arrives as text with PostgreSQL's type OID. */
function numeric(table: A.Table, name: string): A.Table {
  const fields = table.schema.fields.map((f) => (f.name === name ? new A.Field(f.name, f.type, true, new Map([["byterygon.pg.type_oid", "1700"]])) : f));
  const schema = new A.Schema(fields);
  return new A.Table(schema, table.batches.map((b) => new A.RecordBatch(schema, b.data)));
}

const orders = () =>
  numeric(
    new A.Table({
      day: date(["2026-11-22", "2026-11-21", "2026-11-21", "2026-11-22", "2026-11-21"]),
      currency: text(["EUR", "EUR", "GBP", "EUR", "EUR"]),
      orders: int64([3n, 1n, null, 9007199254740993n, 2n]),
      revenue: text(["10.50", "NaN", null, "2.25", "1.5"]),
    }),
    "revenue",
  );

async function chartOf(table: A.Table, config: Partial<ChartConfig> = {}) {
  const { fields, batches } = await decoded(table);
  const chart = resolveChart({ open: true, type: "line", ...config }, fields)!;
  return computeChart({ fields, batches, chart } satisfies ChartInput);
}

describe("what is drawn", () => {
  test("by default: the date column across, the first number column summed", async () => {
    const { fields } = await decoded(orders());
    expect(fields.map((f) => columnFormat(f).family)).toEqual(["datetime", "text", "integer", "decimal"]);
    expect(resolveChart({ open: true, type: "line" }, fields)).toEqual({ type: "line", x: 0, y: [2], series: null, agg: "sum" });
    expect(resolveChart({ open: true, type: "scatter" }, fields)!.agg).toBe("none");
  });

  test("sum, avg, min, max and count over numeric text: NULL and NaN are left out and counted; dates go in order", async () => {
    const run = (agg: ChartConfig["agg"]) => chartOf(orders(), { y: ["revenue"], agg: agg! });
    const sum = await run("sum");
    expect(sum.data).toEqual([{ x: "2026-11-21", s0: 1.5 }, { x: "2026-11-22", s0: 12.75 }]);
    expect(sum).toMatchObject({ rows: 5, skipped: 2 });
    expect((await run("avg")).data.map((r) => r["s0"])).toEqual([1.5, 6.375]);
    expect((await run("min")).data.map((r) => r["s0"])).toEqual([1.5, 2.25]);
    expect((await run("max")).data.map((r) => r["s0"])).toEqual([1.5, 10.5]);
    // Count is of values that are not NULL, NaN among them.
    const count = await run("count");
    expect(count.data.map((r) => r["s0"])).toEqual([2, 2]);
    expect(count.skipped).toBe(0);
  });

  test("a series column: a group of NULLs is a gap, a pair without rows is no point; bigint sums", async () => {
    const r = await chartOf(orders(), { y: ["orders"], series: "currency" });
    expect(r.series.map((s) => s.label)).toEqual(["EUR", "GBP"]);
    // GBP has one row, NULL: a gap on the 21st and nothing at all on the 22nd.
    expect(r.data[0]).toEqual({ x: "2026-11-21", s0: 3, s1: null });
    expect(r.data[1]).toEqual({ x: "2026-11-22", s0: Number(9007199254740993n + 3n), s1: NaN });
  });

  test("no aggregation keeps every row; NULL x is named; scatter places dates and numbers by value", async () => {
    const table = new A.Table({ at: date(["2026-11-03", "2026-11-01", null]), v: float([3, 1, 2]) });
    expect((await chartOf(table, { agg: "none" })).data).toEqual([{ x: "2026-11-01", s0: 1 }, { x: "2026-11-03", s0: 3 }, { x: "NULL", s0: 2 }]);
    const scatter = await chartOf(table, { type: "scatter" });
    expect(scatter.xKind).toBe("date");
    expect(scatter.data).toEqual([{ x: Date.parse("2026-11-01"), s0: 1 }, { x: Date.parse("2026-11-03"), s0: 3 }]);
    const byName = await chartOf(new A.Table({ who: text(["b", "a"]), v: float([1, 2]) }), { type: "scatter" });
    expect(byName.categories).toEqual(["b", "a"]);
  });

  test("a long line and a long scatter are reduced and keep the lowest and highest", async () => {
    const n = 20_000;
    const values = Array.from({ length: n }, (_, i) => (i === 12_345 ? 1e6 : i === 777 ? -1e6 : i % 10));
    const table = new A.Table({ i: int64(values.map((_, i) => BigInt(i))), v: float(values) });
    for (const type of ["line", "scatter"] as const) {
      const r = await chartOf(table, { type, x: "i", y: ["v"], agg: "none" });
      const drawn = r.data.map((row) => row["s0"] as number);
      expect(r.reduced, type).toBe(true);
      expect(drawn.length, type).toBeLessThanOrEqual(type === "line" ? LINE_SLICES * 2 : 17_000);
      expect([Math.min(...drawn), Math.max(...drawn)], type).toEqual([-1e6, 1e6]);
    }
  });

  test("a long scatter of a 0/1 column, or a constant one, is reduced; each series keeps its points", async () => {
    const n = 20_000;
    for (const y of [(i: number) => (i >> 1) % 2, () => 7]) {
      const table = new A.Table({ i: int64(Array.from({ length: n }, (_, i) => BigInt(i >> 1))), who: text(Array.from({ length: n }, (_, i) => (i % 2 ? "b" : "a"))), v: float(Array.from({ length: n }, (_, i) => y(i))) });
      const r = await chartOf(table, { type: "scatter", x: "i", y: ["v"], series: "who" });
      const [a, b] = ["s0", "s1"].map((s) => r.data.filter((row) => !Number.isNaN(row[s])).length);
      expect(r.reduced).toBe(true);
      expect(r.data.length).toBeLessThan(2_000);
      // The same positions in both: neither series hides the other.
      expect(a).toBeGreaterThan(100);
      expect(b).toBe(a);
    }
  });

  test("a reduced line states the real x of the lowest and highest, for one series and for several", async () => {
    const n = 20_000;
    const table = new A.Table({ i: int64(Array.from({ length: n }, (_, i) => BigInt(i))), v: float(Array.from({ length: n }, (_, i) => (i === 12_345 ? 100 : 1))), w: float(Array.from({ length: n }, (_, i) => (i === 12_351 ? -100 : 1))) });
    for (const y of [["v"], ["v", "w"]]) {
      const r = await chartOf(table, { x: "i", y, agg: "none" });
      expect(r.data.find((row) => row["s0"] === 100)!["x"]).toBe("12345");
      if (y.length === 2) expect(r.data.find((row) => row["s1"] === -100)!["x"]).toBe("12351");
    }
  });

  test("a reduced line keeps quiet and busy stretches as wide as they are, and stays bounded", async () => {
    const n = 200_000;
    const busy = (s: number) => float(Array.from({ length: n }, (_, i) => (i < n / 2 ? 0 : (i * (s + 7)) % 101)));
    const table = new A.Table(Object.fromEntries([["i", int64(Array.from({ length: n }, (_, i) => BigInt(i)))], ...Array.from({ length: MAX_SERIES }, (_, s) => [`v${s}`, busy(s)])]));
    for (const width of [1, 3, MAX_SERIES]) {
      const r = await chartOf(table, { x: "i", y: Array.from({ length: width }, (_, s) => `v${s}`), agg: "none" });
      const xs = r.data.map((row) => Number(row["x"]));
      expect(xs.filter((x) => x < n / 2).length / xs.length, `${width} series`).toBeCloseTo(0.5, 2);
      expect(xs.length).toBe(LINE_SLICES * 2 * width);
      expect(xs.every((x, i) => i === 0 || x > xs[i - 1]!)).toBe(true);
    }
  });

  test("scatter: a time of day is placed, what has no place is counted, a category has one place", async () => {
    const times = new A.Table({ at: A.vectorFromArray([3_600_000_000n, null, 7_200_000_000n], new A.TimeMicrosecond()), v: float([1, 2, 3]) });
    const r = await chartOf(times, { type: "scatter", x: "at", y: ["v"] });
    expect(r).toMatchObject({ xKind: "time", skipped: 1, data: [{ x: 3_600_000, s0: 1 }, { x: 7_200_000, s0: 3 }] });
    const bc = await chartOf(new A.Table({ at: A.vectorFromArray([new Date(-800_000 * 86_400_000), new Date(0)], new A.DateDay()), v: float([1, 2]) }), { type: "scatter", x: "at", y: ["v"] });
    expect(bc).toMatchObject({ skipped: 1, data: [{ x: 0, s0: 2 }] });
    const cat = await chartOf(new A.Table({ who: text(["b", "a", "b"]), v: float([1, 2, 3]) }), { type: "scatter", agg: "none" });
    expect(cat.categories).toEqual(["b", "a"]);
    expect(cat.data.map((row) => row["x"])).toEqual([0, 0, 1]);
  });

  test("more series than colours: the first ones, and it says so", async () => {
    const r = await chartOf(new A.Table({ x: int64(Array.from({ length: 12 }, () => 1n)), s: text(Array.from({ length: 12 }, (_, i) => `s${i}`)), v: float(Array.from({ length: 12 }, () => 1)) }), { x: "x", y: ["v"], series: "s" });
    expect(r.series).toHaveLength(MAX_SERIES);
    expect(r.moreSeries).toBe(true);
  });

  test("the copy the Worker gets owns its buffers", async () => {
    const { batches } = await decoded(orders());
    const buffers: ArrayBuffer[] = [];
    const copy = compact(batches[0]!.columns[1]!, buffers);
    expect(copy.values).toEqual(batches[0]!.columns[1]!.values);
    expect(copy.values!.buffer).not.toBe(batches[0]!.columns[1]!.values!.buffer);
    expect(buffers).toContain(copy.values!.buffer);
  });
});

describe("the kept choice", () => {
  test("survives the tab's JSON; a column that is gone falls back and stays stored", async () => {
    const config: ChartConfig = { open: true, type: "bar", x: "currency", y: ["revenue"], series: "day", agg: "max" };
    expect(readChartConfig(JSON.parse(JSON.stringify(config)))).toEqual(config);
    expect(readChartConfig({ open: 1, type: "pie", y: "v", agg: "median" })).toEqual({ open: false, type: "line" });
    const { fields } = await decoded(orders());
    expect(resolveChart(config, fields)).toEqual({ type: "bar", x: 1, y: [3], series: 0, agg: "max" });
    const other = await decoded(new A.Table({ name: text(["a"]), size: float([1]) }));
    expect(resolveChart(config, other.fields)).toEqual({ type: "bar", x: 0, y: [1], series: null, agg: "max" });
    expect(config.x).toBe("currency");
  });
});

/** A Worker that computes on the spot (jsdom has none). */
class InlineWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror = null;
  postMessage(input: ChartInput) {
    queueMicrotask(() => this.onmessage?.({ data: { result: computeChart(input) } }));
  }
  terminate() {}
}

describe("the panel", () => {
  beforeEach(() => vi.stubGlobal("Worker", InlineWorker));
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function mount(table: A.Table, props: { streaming?: boolean; partial?: boolean; empty?: boolean; rows?: number } = {}) {
    const stream = streamOf(table);
    const fields = [...(await stream.schema)];
    const { sourceFor } = await import("@byterygon/data-grid");
    const source = sourceFor(stream);
    const off = source.subscribe(() => {});
    await waitFor(() => source.state === "done", "the rows");
    const onConfig = vi.fn();
    function Host() {
      const [config, setConfig] = useState<ChartConfig>({ open: true, type: "line" });
      return (
        <Toast>
          <ChartPanel
            stream={stream}
            fields={fields}
            rows={props.empty ? 0 : (props.rows ?? source.index.rowCount)}
            streaming={props.streaming ?? false}
            partial={props.partial ?? false}
            config={config}
            onConfig={(c) => {
              onConfig(c);
              setConfig(c);
            }}
          />
        </Toast>
      );
    }
    const view = render(<Host />);
    await settle(3);
    off();
    return { container: view.container, onConfig };
  }
  const state = () => document.querySelector("[data-testid=db-chart-state]")?.textContent;

  test("draws over the loaded rows, says so, changes the choice and is axe clean", async () => {
    const { container, onConfig } = await mount(orders(), { partial: true });
    await waitFor(() => container.querySelector('[data-slot="chart-plot"]') !== null, "the chart");
    expect(document.querySelector("[data-testid=db-chart-over]")?.textContent).toBe("Over the 5 loaded rows. The statement has more.");
    expect(container.querySelector('[data-slot="chart-plot"]')!.getAttribute("aria-label")).toContain("Line chart of Sum (orders) by day");
    expect(await axeViolations(container)).toEqual([]);
    await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Bar")!);
    expect(onConfig).toHaveBeenLastCalledWith({ open: true, type: "bar" });
    await waitFor(() => container.querySelector('[data-slot="chart"]')?.getAttribute("data-type") === "bar", "bars");
  });

  test("says the rows the drawing is over, not the rows loaded since", async () => {
    const { container } = await mount(orders(), { rows: 100 });
    await waitFor(() => container.querySelector('[data-slot="chart-plot"]') !== null, "the chart");
    expect(document.querySelector("[data-testid=db-chart-over]")?.textContent).toBe("Over the 5 loaded rows. The statement has more.");
  });

  test("the answer for an earlier choice is not shown as the new one", async () => {
    let held = false;
    vi.stubGlobal(
      "Worker",
      class extends InlineWorker {
        override postMessage(input: ChartInput) {
          if (!held) super.postMessage(input);
        }
      },
    );
    const { container } = await mount(orders());
    await waitFor(() => container.querySelector('[data-slot="chart-plot"]') !== null, "the chart");
    held = true;
    await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Bar")!);
    await settle(3);
    expect(container.querySelector('[data-slot="chart-plot"]')).toBeNull();
    expect(state()).toBe("Reading the loaded rows…");
  });

  test("waiting for rows, no rows, and nothing to chart", async () => {
    await mount(orders(), { empty: true, streaming: true });
    expect(state()).toBe("Reading the loaded rows…");
    cleanup();
    await mount(orders(), { empty: true });
    expect(state()).toBe("No rows to chart");
    cleanup();
    const { container } = await mount(new A.Table({ name: text(["a"]), day: date(["2026-11-01"]) }));
    expect(state()).toContain("Nothing to chart");
    expect(await axeViolations(container)).toEqual([]);
  });
});
