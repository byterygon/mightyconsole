// The column profile and the pivot of a result (DOC-19 §4.2): the figures over the loaded rows,
// the GROUP BY that Run on the server writes, and the panels.
import type { StreamCall } from "@byterygon/ambidex";
import { type ArrowStream, decodeArrow } from "@byterygon/ambidex/arrow";
import { inThreadArrowDecoder } from "@byterygon/ambidex/arrow-decoder";
import { sourceFor } from "@byterygon/data-grid";
import * as A from "apache-arrow";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { analyze, type AnalysisInput, computePivot, computeProfile, EXACT_VALUES, PIVOT_COLUMNS, PIVOT_GROUPS, PIVOT_ROWS, type PivotSpec } from "@/tools/db/analytics-data";
import { type PivotConfig, PivotPanel, resolvePivot } from "@/tools/db/PivotPanel";
import { ProfilePanel } from "@/tools/db/ProfilePanel";
import { hasNoEquality, pivotSql } from "@/tools/db/sql";
import { decoded, ipcChunks } from "../../../../packages/data-grid/test/support.ts";
import { axeViolations, cleanup, click, render, settle, waitFor } from "./support/render";

const text = (values: (string | null)[]) => A.vectorFromArray(values, new A.Utf8());
const int64 = (values: (bigint | null)[]) => A.vectorFromArray(values, new A.Int64());
const float = (values: (number | null)[]) => A.vectorFromArray(values, new A.Float64());

/** `numeric` arrives as text with PostgreSQL's type OID. */
function numeric(values: (string | null)[]): A.Table {
  const table = new A.Table({ v: text(values) });
  const schema = new A.Schema([new A.Field("v", new A.Utf8(), true, new Map([["byterygon.pg.type_oid", "1700"]]))]);
  return new A.Table(schema, table.batches.map((b) => new A.RecordBatch(schema, b.data)));
}

async function profileOf(table: A.Table, column = 0) {
  const { fields, batches } = await decoded(table);
  return computeProfile({ fields, batches, profile: column });
}
async function pivotOf(table: A.Table, pivot: PivotSpec) {
  const { fields, batches } = await decoded(table);
  return computePivot({ fields, batches, pivot });
}

describe("column profile", () => {
  test("zeros and ones, one value, all NULL, no rows", async () => {
    const bits = await profileOf(new A.Table({ v: int64([0n, 1n, 1n, 0n, 1n, null]) }));
    expect(bits).toMatchObject({ rows: 6, nulls: 1, distinct: 2, distinctApprox: false, min: "0", max: "1", mean: 0.6, histogram: [2, 3], top: [{ value: "1", count: 3 }, { value: "0", count: 2 }] });
    expect(await profileOf(new A.Table({ v: float([7, 7, 7]) }))).toMatchObject({ distinct: 1, min: "7", max: "7", mean: 7, histogram: [3], from: "7", to: "7" });
    expect(await profileOf(new A.Table({ v: float([null, null]) }))).toMatchObject({ rows: 2, nulls: 2, distinct: 0, min: null, max: null, mean: null, histogram: [], top: [] });
    expect(await profileOf(new A.Table({ v: float([]) }))).toMatchObject({ rows: 0, distinct: 0, histogram: [] });
  });

  test("NaN and infinity are counted as left out of the mean and the histogram", async () => {
    const r = await profileOf(new A.Table({ v: float([NaN, 1, 3, Infinity, NaN]) }));
    expect(r).toMatchObject({ rows: 5, skipped: 3, min: "1", max: "Infinity", mean: 2, distinct: 4 });
    expect(r.histogram.reduce((a, b) => a + b, 0)).toBe(2);
  });

  test("a range as wide as the doubles still fills the histogram", async () => {
    const r = await profileOf(new A.Table({ v: float([-1e308, 1e308]) }));
    expect([r.histogram[0], r.histogram.at(-1)]).toEqual([1, 1]);
  });

  test("bigint and numeric beyond 2^53 keep their exact ends; the mean says it is rounded", async () => {
    const big = await profileOf(new A.Table({ v: int64([9007199254740993n, 9007199254740992n, 9007199254740994n]) }));
    expect(big).toMatchObject({ min: "9007199254740992", max: "9007199254740994", distinct: 3, meanApprox: true });
    const decimals = await profileOf(numeric(["12345678901234567890.02", "12345678901234567890.01", "-12345678901234567890.5", "-12345678901234567890.25"]));
    expect(decimals).toMatchObject({ min: "-12345678901234567890.5", max: "12345678901234567890.02", meanApprox: true });
  });

  test("many rows of one column of numbers do not overflow the stack", async () => {
    const r = await profileOf(A.tableFromArrays({ v: Int32Array.from({ length: 300_000 }, (_, i) => i % 10) }));
    expect(r).toMatchObject({ rows: 300_000, distinct: 10, distinctApprox: false, min: "0", max: "9" });
  });

  test("dates and times: in order of time, BC and infinity among them", async () => {
    const days = [new Date("2026-11-22T00:00:00Z"), new Date(-800_000 * 86_400_000), new Date("1970-01-01T00:00:00Z")];
    const r = await profileOf(new A.Table({ d: A.vectorFromArray(days, new A.DateDay()) }));
    expect(r).toMatchObject({ kind: "datetime", min: "0222-09-04 BC", max: "2026-11-22", skipped: 0, mean: null });
    const forever = await profileOf(new A.Table({ d: A.makeVector(A.makeData({ type: new A.DateDay(), data: Int32Array.of(2_147_483_647, 0) })) }));
    expect(forever).toMatchObject({ min: "1970-01-01", max: "infinity", skipped: 1, from: "1970-01-01", to: "1970-01-01" });
    const times = await profileOf(new A.Table({ t: A.vectorFromArray([3_600_000_002n, 3_600_000_001n, 3_600_000_000n], new A.TimeMicrosecond()) }));
    expect(times).toMatchObject({ min: "01:00:00", max: "01:00:00.000002" });
  });

  test("text: empty, shortest and longest in characters; very long values stay apart", async () => {
    const long = "x".repeat(100_000);
    const r = await profileOf(new A.Table({ s: text(["", "😀😀", `${long}a`, `${long}b`, `${long}a`, null]) }));
    expect(r).toMatchObject({ rows: 6, nulls: 1, distinct: 4, empty: 1, shortest: 0, longest: 100_001, min: null });
    expect(r.top[0]!.count).toBe(2);
    expect(r.top[0]!.value.length).toBeLessThan(250);
  });

  test("past the exact limit: distinct is an estimate, the common value survives and its count is bounded", async () => {
    const n = EXACT_VALUES + 50_000;
    // The common value comes last, when the map is already full.
    const r = await profileOf(A.tableFromArrays({ v: Int32Array.from({ length: n + 5000 }, (_, i) => (i < n ? i : -1)) }));
    expect(r.distinctApprox).toBe(true);
    expect(Math.abs(r.distinct - (n + 1)) / (n + 1)).toBeLessThan(0.03);
    expect(r.top).toHaveLength(1);
    expect(r.top[0]!.value).toBe("-1");
    expect(r.top[0]!.count + r.topError).toBeGreaterThanOrEqual(5000);
    expect(r.top[0]!.count).toBeLessThanOrEqual(5000);
  });
});

const orders = () =>
  new A.Table({
    status: text(["paid", "paid", "pending", null, "paid"]),
    currency: text(["EUR", "GBP", "EUR", "EUR", "EUR"]),
    total: float([10, 20, NaN, 5, null]),
  });

describe("pivot", () => {
  test("rows by columns with a total; values left out are counted; NULL is a group of its own, last", async () => {
    const r = await pivotOf(orders(), { rows: 0, columns: 1, agg: "sum", value: 2 });
    expect(r.columns).toEqual(["EUR", "GBP"]);
    expect(r.groups).toEqual([
      { key: "paid", cells: [10, 20], total: 30 },
      { key: "pending", cells: [null, null], total: null },
      { key: null, cells: [5, null], total: 5 },
    ]);
    expect(r).toMatchObject({ rows: 5, skipped: 2, approx: false, groupCount: 3, uncolumned: 0 });
    const count = await pivotOf(orders(), { rows: 0, columns: 1, agg: "count", value: null });
    expect(count.groups[0]).toEqual({ key: "paid", cells: [2, 1], total: 3 });
    expect(count.groups[1]).toEqual({ key: "pending", cells: [1, 0], total: 1 });
    expect((await pivotOf(orders(), { rows: 0, columns: null, agg: "avg", value: 2 })).groups[0]).toEqual({ key: "paid", cells: [], total: 15 });
  });

  test("min and max keep the exact text of bigint beyond 2^53; a float sum says it is rounded", async () => {
    const table = new A.Table({ k: text(["a", "a", "a"]), v: int64([9007199254740993n, 9007199254740992n, 9007199254740994n]) });
    expect((await pivotOf(table, { rows: 0, columns: null, agg: "max", value: 1 })).groups[0]!.total).toBe("9007199254740994");
    expect((await pivotOf(table, { rows: 0, columns: null, agg: "min", value: 1 })).groups[0]!.total).toBe("9007199254740992");
    expect((await pivotOf(table, { rows: 0, columns: null, agg: "sum", value: 1 })).approx).toBe(true);
  });

  test("more column values than columns: the rows without one are counted and still in the total", async () => {
    const n = PIVOT_COLUMNS + 3;
    const r = await pivotOf(new A.Table({ k: text(Array.from({ length: n }, () => "a")), c: text(Array.from({ length: n }, (_, i) => `c${i}`)) }), { rows: 0, columns: 1, agg: "count", value: null });
    expect(r.columns).toHaveLength(PIVOT_COLUMNS);
    expect(r).toMatchObject({ uncolumned: 3, groups: [{ total: n }] });
  });

  test("NaN groups sort last and do not hide others past the shown rows", async () => {
    const n = PIVOT_ROWS + 20;
    const values = [NaN, ...Array.from({ length: n }, (_, i) => n - 1 - i)];
    values.splice(5, 0, NaN);
    const r = await pivotOf(new A.Table({ k: float(values) }), { rows: 0, columns: null, agg: "count", value: null });
    expect(r.groups.map((g) => g.key)).toEqual(Array.from({ length: PIVOT_ROWS }, (_, i) => String(i)));
    const few = await pivotOf(new A.Table({ k: float([3, NaN, 1, 2, NaN, 0]) }), { rows: 0, columns: null, agg: "count", value: null });
    expect(few.groups.map((g) => g.key)).toEqual(["0", "1", "2", "3", "NaN"]);
  });

  test("one number written two ways is one value, one group and one column", async () => {
    const spellings = numeric(["1.0", "1.00", "1", "-0.0", "0", "12345678901234567890.10", "12345678901234567890.1", "12345678901234567890.2"]);
    expect((await profileOf(spellings)).distinct).toBe(4);
    const r = await pivotOf(spellings, { rows: 0, columns: 0, agg: "count", value: null });
    expect(r.groups.map((g) => [g.key, g.total])).toEqual([["0", 2], ["1", 3], ["12345678901234567890.1", 2], ["12345678901234567890.2", 1]]);
    expect(r.columns).toHaveLength(4);
    expect((await profileOf(new A.Table({ v: float([-0, 0]) }))).distinct).toBe(1);
  });

  test("past the group limit the rows of further groups are counted", async () => {
    const r = await pivotOf(A.tableFromArrays({ k: Int32Array.from({ length: PIVOT_GROUPS + 5 }, (_, i) => i) }), { rows: 0, columns: null, agg: "count", value: null });
    expect(r).toMatchObject({ groupCount: PIVOT_GROUPS, ungrouped: 5 });
  });

  test("by default: the first column that is not a number by the sum of the first that is; no numbers, a count", async () => {
    const { fields } = await decoded(orders());
    expect(resolvePivot({}, fields)).toEqual({ rows: 0, columns: null, agg: "sum", value: 2 });
    expect(resolvePivot({ rows: "gone", columns: "currency", agg: "max" }, fields)).toEqual({ rows: 0, columns: 1, agg: "max", value: 2 });
    const words = await decoded(new A.Table({ a: text(["x"]) }));
    expect(resolvePivot({ agg: "sum" }, words.fields)).toEqual({ rows: 0, columns: null, agg: "count", value: null });
  });
});

describe("the GROUP BY for the server", () => {
  test("identifiers and values are quoted, a trailing comment cannot swallow the wrapper", () => {
    const sql = pivotSql({ statement: "SELECT * FROM t -- all", rows: 'a"b\nDROP', columns: "c'd", values: ["O'Brien", "", null], agg: "sum", value: "v" });
    expect(sql).toBe(
      [
        '-- Pivot: a"b DROP by c\'d, sum of v',
        "-- A column for each value seen in the loaded rows; the total covers every value.",
        'SELECT "a""b\nDROP",',
        '       sum("v") FILTER (WHERE "c\'d" = \'O\'\'Brien\') AS "O\'Brien",',
        '       sum("v") FILTER (WHERE "c\'d" = \'\') AS "(empty)",',
        '       sum("v") FILTER (WHERE "c\'d" IS NULL) AS "NULL",',
        '       sum("v") AS "total"',
        "FROM (",
        "SELECT * FROM t -- all",
        ") AS q",
        'GROUP BY "a""b\nDROP";',
      ].join("\n"),
    );
    expect(pivotSql({ statement: "SELECT 1", rows: "k", columns: "j", values: ['{"a":1}'], agg: "count", value: null, columnsAsText: true })).toContain(`count(*) FILTER (WHERE "j"::text = '{"a":1}')`);
  });

  test("a type without equality is grouped by its text", () => {
    const sql = pivotSql({ statement: "SELECT 1", rows: "doc", columns: null, values: [], agg: "count", value: null, rowsAsText: true });
    expect(sql).toContain('SELECT "doc"::text AS "doc",');
    expect(sql).toContain('GROUP BY "doc"::text;');
    const oid = (id: string) => ({ metadata: { "byterygon.pg.type_oid": id } });
    expect(["114", "142", "600"].every((id) => hasNoEquality(oid(id)))).toBe(true);
    expect(["3802", "1700", "25"].some((id) => hasNoEquality(oid(id)))).toBe(false);
  });
});

function streamOf(table: A.Table): ArrowStream<unknown> {
  const chunks = ipcChunks(table);
  return decodeArrow({ result: Promise.resolve(null), cancel: () => {}, async *chunks() { yield* chunks; } } as unknown as StreamCall<null, Uint8Array>, inThreadArrowDecoder());
}

/** A Worker that computes on the spot (jsdom has none); `held` keeps the answers back. */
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

describe("the panels", () => {
  beforeEach(() => {
    held = null;
    vi.stubGlobal("Worker", InlineWorker);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  async function load(table: A.Table) {
    const stream = streamOf(table);
    const fields = [...(await stream.schema)];
    const source = sourceFor(stream);
    const off = source.subscribe(() => {});
    await waitFor(() => source.state === "done", "the rows");
    off();
    return { stream, fields, rows: source.index.rowCount };
  }
  const over = (panel: string) => document.querySelector(`[data-testid=${panel}-over]`)?.textContent;
  const facts = () => document.querySelector("[data-testid=db-profile] dl")?.textContent ?? "";

  test("the profile says which rows it is over, is axe clean, and drops the answer for an earlier column", async () => {
    const data = await load(orders());
    let choose: (column: number) => void = () => {};
    function Host() {
      const [column, setColumn] = useState(2);
      choose = setColumn;
      // More rows claimed as loaded than the answer read: the label follows the answer.
      return <ProfilePanel {...data} rows={100} streaming={false} partial={false} column={column} onColumn={setColumn} onClose={() => {}} />;
    }
    const { container } = render(<Host />);
    await waitFor(() => facts().includes("Mean"), "the figures");
    expect(over("db-profile")).toBe("Over the 5 loaded rows. The statement has more.");
    expect(await axeViolations(container)).toEqual([]);
    held = [];
    choose(0);
    await waitFor(() => held!.length === 1, "the computation");
    // The column changes again while that one is computing; its answer must not appear.
    choose(1);
    await settle(2);
    held.shift()!();
    await settle(2);
    expect(document.querySelector("[data-testid=db-profile] dl")).toBeNull();
    await waitFor(() => held!.length === 1, "the next computation");
    held.shift()!();
    await waitFor(() => facts().includes("Shortest"), "currency");
    expect(document.querySelector("[data-testid=db-profile] ol")?.textContent).toContain("EUR");
  });

  test("a new run does not show the last run's figures", async () => {
    const first = await load(orders());
    const second = await load(orders());
    let rerun: () => void = () => {};
    function Host() {
      const [data, setData] = useState(first);
      rerun = () => setData(second);
      return <ProfilePanel {...data} streaming={false} partial={false} column={0} onColumn={() => {}} onClose={() => {}} />;
    }
    render(<Host />);
    await waitFor(() => facts() !== "", "the figures");
    held = [];
    rerun();
    await settle(2);
    expect(facts()).toBe("");
  });

  test("the pivot draws the table, writes the SQL only when asked, and is axe clean", async () => {
    const data = await load(orders());
    const onSql = vi.fn();
    function Host() {
      const [config, setConfig] = useState<PivotConfig>({ columns: "currency" });
      return <PivotPanel {...data} streaming={false} partial config={config} onConfig={setConfig} statement="SELECT * FROM orders" onSql={onSql} onClose={() => {}} />;
    }
    const { container } = render(<Host />);
    await waitFor(() => container.querySelectorAll("tbody tr").length === 3, "the table");
    expect(over("db-pivot")).toBe("Over the 5 loaded rows. The statement has more.");
    expect(container.querySelector("thead")?.textContent).toBe("statusEURGBPTotal");
    expect(container.textContent).toContain("2 values are left out");
    expect(await axeViolations(container)).toEqual([]);
    expect(onSql).not.toHaveBeenCalled();
    await click([...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Run on the server"))!);
    expect(onSql.mock.lastCall![0]).toContain(`sum("total") FILTER (WHERE "currency" = 'GBP') AS "GBP"`);
  });

  test("small figures are not shown as 0, large ones are not shortened", async () => {
    const data = await load(new A.Table({ k: text(["a", "a"]), small: float([0.00001, 0.00003]), large: float([123456789, 123456789.5]) }));
    render(<ProfilePanel {...data} streaming={false} partial={false} column={1} onColumn={() => {}} onClose={() => {}} />);
    await waitFor(() => facts().includes("Mean"), "the figures");
    expect(facts()).toContain("Mean0.00002");
    cleanup();
    const pivot = render(<PivotPanel {...data} streaming={false} partial={false} config={{ agg: "avg", value: "small" }} onConfig={() => {}} statement="SELECT 1" onSql={() => {}} onClose={() => {}} />);
    await waitFor(() => pivot.container.querySelector("tbody tr") !== null, "the table");
    expect(pivot.container.querySelector("tbody")!.textContent).toBe("a0.00002");
    cleanup();
    render(<ProfilePanel {...data} streaming={false} partial={false} column={2} onColumn={() => {}} onClose={() => {}} />);
    await waitFor(() => facts().includes("Mean"), "the figures");
    expect(facts()).toContain("Mean123,456,789.25");
  });

  test("a json column is grouped and matched by its text in what goes to the server", async () => {
    const table = new A.Table({ doc: text(['{"a":1}']), kind: text(["x"]) });
    const schema = new A.Schema(table.schema.fields.map((f) => new A.Field(f.name, f.type, true, new Map([["byterygon.pg.type_oid", "114"]]))));
    const data = await load(new A.Table(schema, table.batches.map((b) => new A.RecordBatch(schema, b.data))));
    const onSql = vi.fn();
    const { container } = render(<PivotPanel {...data} streaming={false} partial={false} config={{ rows: "doc", columns: "kind" }} onConfig={() => {}} statement="SELECT 1" onSql={onSql} onClose={() => {}} />);
    await waitFor(() => container.querySelector("tbody tr") !== null, "the table");
    await click([...container.querySelectorAll("button")].find((b) => b.textContent?.includes("Run on the server"))!);
    expect(onSql.mock.lastCall![0]).toContain('GROUP BY "doc"::text;');
    expect(onSql.mock.lastCall![0]).toContain(`FILTER (WHERE "kind"::text = 'x')`);
  });

  test("two columns of one name cannot go to the server", async () => {
    const schema = new A.Schema([new A.Field("id", new A.Utf8()), new A.Field("id", new A.Utf8())]);
    const table = new A.Table({ a: text(["x"]), b: text(["y"]) });
    const data = await load(new A.Table(schema, table.batches.map((b) => new A.RecordBatch(schema, b.data))));
    const { container } = render(<PivotPanel {...data} streaming={false} partial={false} config={{}} onConfig={() => {}} statement="SELECT 1" onSql={() => {}} onClose={() => {}} />);
    await waitFor(() => container.querySelector("tbody tr") !== null, "the table");
    expect([...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Run on the server"))!.disabled).toBe(true);
    expect(container.textContent).toContain("two columns named id");
  });
});
