// The plan reader (DOC-19 §3.2): what it marks, and that a huge or hostile plan is bounded.
import { describe, expect, test } from "vitest";
import pg17 from "./fixtures-plans-pg17.json";
import { MAX_PLAN_BYTES, MAX_PLAN_STEPS, placeSteps, planValue, readPlan, type Plan } from "@/tools/db/plan";

const scan = (over: object = {}) => ({ "Node Type": "Seq Scan", "Relation Name": "orders", Alias: "o", "Plan Rows": 10, "Actual Rows": 9000, "Actual Total Time": 30, "Actual Loops": 2, ...over });
const json = (plan: object) => JSON.stringify([{ Plan: plan, "Execution Time": 101 }]);

/** `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` of PostgreSQL 17, with the fields the reader does not use left out. */
const read = (name: keyof typeof pg17) => {
  const p = readPlan(JSON.stringify(pg17[name])) as Plan;
  const own = (type: string, relation = "") => p.steps.filter((s) => s.type === type && s.relation === relation).map((s) => s.ownTime!);
  return { p, own, slowest: p.steps[p.slowest!]! };
};

describe("a plan of PostgreSQL 17", () => {
  test("a CTE's time is taken from the scans that read it, not from the step it hangs on", () => {
    const { own, slowest } = read("cte");
    expect([slowest.type, slowest.relation]).toEqual(["Aggregate", "CTE c"]);
    // The first scan waited for the CTE; the second read what was kept.
    expect(own("CTE Scan", "c a")[0]).toBeCloseTo(397.284 - 360.278);
    expect(own("CTE Scan", "c b")[0]).toBeCloseTo(8.683);
    expect(own("Sort")[0]).toBeCloseTo(566.264 - 539.235);
  });

  test("an InitPlan's time is taken from the step whose condition reads it, also as PostgreSQL 16 writes it", () => {
    const { own } = read("init");
    expect(own("Seq Scan", "t")[0]).toBeCloseTo(85.839 - 44.499);
    expect(own("Aggregate")[0]).toBeCloseTo(144.04 - 85.839);
    const old = JSON.stringify(pg17.init).replace('"InitPlan 1"', '"InitPlan 1 (returns $0)"').replace("(InitPlan 1).col1", "$0");
    expect((readPlan(old) as Plan).steps.find((s) => s.relation === "t")!.ownTime).toBeCloseTo(85.839 - 44.499);
  });

  test("a SubPlan is inside the step it hangs on", () => {
    const { own, slowest } = read("sub");
    expect(slowest.relation).toBe("t u");
    expect(own("Subquery Scan")[0]).toBeCloseTo(65.3 - 0.007 - 13.057 * 5);
  });

  test("under a Gather the time is one process's, not the sum of the workers'", () => {
    const { p } = read("par");
    const scan = p.steps.find((s) => s.type === "Seq Scan")!;
    expect([scan.processes, scan.time, p.steps[0]!.processes]).toEqual([2, 9.561, null]);
  });
});

describe("a plan", () => {
  test("the slowest step is the one with the most own time, the worst estimate the furthest from its rows", () => {
    const p = readPlan(json({ "Node Type": "Sort", "Plan Rows": 100, "Actual Rows": 100, "Actual Total Time": 100, "Actual Loops": 1, Plans: [scan(), scan({ "Actual Loops": 0 })] })) as Plan;
    expect(p.steps.map((s) => [s.type, s.depth, s.time, s.ownTime, s.share, s.actualRows])).toEqual([
      ["Sort", 0, 100, 40, 40, 100],
      ["Seq Scan", 1, 60, 60, 60, 9000],
      // Never ran: no rows, no time.
      ["Seq Scan", 1, null, null, null, null],
    ]);
    expect([p.slowest, p.worst, p.executionMs, p.steps[1]!.relation]).toEqual([1, { id: 1, factor: 900 }, 101, "orders o"]);
    const at = placeSteps(p.steps);
    expect(at[0]!.x).toBe((at[1]!.x + at[2]!.x) / 2);
  });

  test("a plain plan marks nothing", () => {
    const p = readPlan(json({ "Node Type": "Seq Scan", "Plan Rows": 3, "Total Cost": 2, "Startup Cost": 0 })) as Plan;
    expect([p.slowest, p.worst, p.steps[0]!.cost]).toEqual([null, null, "0..2"]);
  });

  test("too large, too deep, too many steps and nonsense are not drawn", () => {
    expect(readPlan(" ".repeat(MAX_PLAN_BYTES + 1))).toBe("tooLarge");
    expect(readPlan("[".repeat(100_000))).toBe("tooLarge");
    expect(planValue("[".repeat(100_000))).toBeNull();
    expect(readPlan(json({ "Node Type": "Append", Plans: Array.from({ length: MAX_PLAN_STEPS }, () => scan()) }))).toBe("tooManySteps");
    expect(readPlan('{"Plan":1}')).toBe("unreadable");
    expect(readPlan("not json")).toBe("unreadable");
    // Brackets in a condition's text are text.
    expect(typeof readPlan(json({ "Node Type": "x", Filter: `'${"[".repeat(1000)}\\"'` }))).toBe("object");
  });
});
