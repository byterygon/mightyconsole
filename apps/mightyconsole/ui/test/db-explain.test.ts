// The plan reader (DOC-19 §3.2): what it marks, and that a huge or hostile plan is bounded.
import { describe, expect, test } from "vitest";
import { MAX_PLAN_BYTES, MAX_PLAN_STEPS, placeSteps, planValue, readPlan, type Plan } from "@/tools/db/plan";

const scan = (over: object = {}) => ({ "Node Type": "Seq Scan", "Relation Name": "orders", Alias: "o", "Plan Rows": 10, "Actual Rows": 9000, "Actual Total Time": 30, "Actual Loops": 2, ...over });
const json = (plan: object) => JSON.stringify([{ Plan: plan, "Execution Time": 101 }]);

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
