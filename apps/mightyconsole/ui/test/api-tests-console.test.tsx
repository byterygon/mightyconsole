// The Tests and Console parts of a response (DOC-39 §7.2; mockup api-scripts, group B).
import { afterEach, describe, expect, test } from "vitest";
import type { ApiScriptRef, ApiSendOutput } from "@/gen/api";
import { ConsolePanel } from "@/tools/api/ConsolePanel";
import { MAX_LINES, clear, forget, linesOf, record } from "@/tools/api/console";
import { TestsPanel, testsOf } from "@/tools/api/TestsPanel";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  forget("c1");
  await useLanguage("en");
});
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(text)) ?? null;
const after: ApiScriptRef = { on: "request", event: "after" };
const before: ApiScriptRef = { on: "folder", folder: "f1", event: "before" };
const owner = (s: ApiScriptRef) => (s.on === "folder" ? "Checkout flow" : null);

const OUT = {
  status: 201, reason: "Created", url: "https://pay.example/payments", timeline: { timings: { totalMs: 184.4 } },
  check: { mismatches: [{ kind: "type", path: "/amount", message: "should be a string" }], more: false },
  rules: [
    { on: "request", index: 0, passed: false, actual: "201" },
    { on: "request", index: 1, variable: "paymentId", actual: '"pay_1"' },
    { on: "folder", folder: "f1", index: 0, passed: true, actual: "true" },
  ],
  scripts: {
    tests: [{ script: after, name: "The payment is created", outcome: "passed" }, { script: after, name: "The amount is unchanged", outcome: "failed", error: "expected 1 to equal 2", line: 5 }, { script: after, name: "Charged once", outcome: "skipped" }],
    testsCut: false,
    console: [
      { kind: "log", script: after, level: "log", text: "Lookup 200", line: 9 },
      { kind: "request", script: after, method: "GET", url: "https://pay.example/x", status: 200, totalMs: 41 },
      { kind: "request", script: after, method: "POST", url: "https://pay.example/y", error: "api.write is needed" },
      { kind: "log", script: before, level: "warn", text: "Deprecated", line: 2 },
    ],
    consoleCut: false,
    errors: [{ script: after, message: "TypeError: x", line: 12 }],
  },
} as unknown as ApiSendOutput;
const SENT = { api: [], request: [{ kind: "assert" as const, expression: ".status", op: "equals" as const, value: "200" }, { kind: "setVariable" as const, name: "paymentId", expression: ".body.id", secret: false }] };

describe("tests", () => {
  test("scripts, rules and the spec in one list, each with its words", () => {
    expect(testsOf(OUT, SENT).map((r) => [r.group, r.outcome, r.name, r.error])).toEqual([
      ["scripts", "passed", "The payment is created", undefined],
      ["scripts", "failed", "The amount is unchanged", "expected 1 to equal 2"],
      ["scripts", "skipped", "Charged once", undefined],
      ["rules", "failed", ".status equals 200", "got 201"],
      ["rules", "passed", 'paymentId set to "pay_1"', undefined],
      ["rules", "passed", "true", undefined],
      ["spec", "failed", "/amount", "should be a string"],
    ]);
  });

  test("the filter keeps its counts; a failed one goes to its line", async () => {
    const went: unknown[] = [];
    render(<TestsPanel rows={testsOf(OUT, SENT)} notes={[]} owner={owner} onScript={(at) => went.push(at)} />);
    await settle();
    expect([...document.querySelectorAll("[aria-pressed]")].map((b) => b.textContent)).toEqual(["All 7", "Passed 3", "Failed 3", "Skipped 1"]);
    await click(button("Failed 3"));
    expect(document.querySelectorAll("[data-outcome]")).toHaveLength(3);
    await click(button("After, line 5"));
    expect(went).toEqual([{ script: after, line: 5 }]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("none: the two ways to add one, and what was not checked", async () => {
    const added: string[] = [];
    render(<TestsPanel rows={[]} notes={["Not in the spec, so not checked"]} owner={owner} onScript={() => undefined} onAdd={(w) => added.push(w)} />);
    await settle();
    expect(byText("No tests on this request")).not.toBeNull();
    await click(button("Add a rule"));
    await click(button("Write a script"));
    expect(added).toEqual(["rules", "after"]);
    expect(byText("Not in the spec, so not checked")).not.toBeNull();
  });
});

describe("the console", () => {
  test("a send's lines in the order they happened; one that was not sent has no line", () => {
    expect(linesOf(OUT, "POST").map((l) => [l.kind, l.text])).toEqual([
      ["warning", "Deprecated"],
      ["sent", "POST https://pay.example/payments · 201 Created · 184 ms"],
      ["log", "Lookup 200"],
      ["sent", "GET https://pay.example/x · 200 · 41 ms"],
      ["error", "POST https://pay.example/y · api.write is needed"],
      ["error", "TypeError: x"],
    ]);
    expect(linesOf({ ...OUT, scripts: { ...OUT.scripts!, console: [], errors: [], notSent: "skipped" } }, "POST")).toEqual([]);
    expect(linesOf({ ...OUT, scripts: { ...OUT.scripts!, consoleCut: true } }, "POST").at(-1)?.text).toBe("More lines of this send are not listed.");
  });

  test("newest first; this request or all; found by its text and kind; cleared for this request only", async () => {
    record("c1", { tab: "t1", name: "Card payment" }, linesOf(OUT, "POST"));
    record("c1", { tab: "t2", name: "Last payment" }, [{ kind: "sent", text: "GET /last" }]);
    let opened = 0;
    render(<ConsolePanel connId="c1" tab="t1" shown={OUT} owner={owner} onTimeline={() => (opened += 1)} />);
    await settle();
    const rows = () => [...document.querySelectorAll("[data-kind]")].map((r) => r.textContent);
    expect(rows()).toHaveLength(6);
    expect(rows()[0]).toContain("TypeError: xAfter, line 12");
    expect(rows().at(-1)).toContain("DeprecatedBefore of Checkout flow, line 2");
    await click(button("Timeline"));
    expect(opened).toBe(1);
    await type(document.querySelector("input[aria-label='Search the console']") as HTMLInputElement, "lookup");
    expect(rows()).toHaveLength(1);
    await type(document.querySelector("input[aria-label='Search the console']") as HTMLInputElement, "");
    await click(button("All requests"));
    expect(rows()).toHaveLength(7);
    expect(await axeViolations(document.body)).toEqual([]);
    await click(button("This request"));
    await click(document.querySelector("[aria-label='Clear the console']"));
    await settle();
    expect(byText("Nothing logged yet")).not.toBeNull();
    await click(button("All requests"));
    expect(rows()).toHaveLength(1);
  });

  test("the last 1,000 lines are kept, and none after a disconnect", async () => {
    record("c1", { tab: "t1", name: "x" }, Array.from({ length: MAX_LINES + 5 }, (_, i) => ({ kind: "log" as const, text: `line ${i}` })));
    render(<ConsolePanel connId="c1" tab="t1" shown={null} owner={owner} onTimeline={() => undefined} />);
    await settle();
    expect(document.querySelectorAll("[data-kind]")).toHaveLength(MAX_LINES);
    expect(byText("line 4")).toBeNull();
    clear("c1", "other");
    forget("c1");
    await settle();
    expect(byText("Nothing logged yet")).not.toBeNull();
  });
});

test("Vietnamese and pseudo-language", async () => {
  record("c1", { tab: "t1", name: "Card" }, [{ kind: "error", text: "42", script: after, line: 3 }]);
  const both = () => (
    <>
      <TestsPanel rows={[{ group: "spec", outcome: "failed", name: "42", error: "42" }]} notes={[]} owner={owner} onScript={() => undefined} />
      <ConsolePanel connId="c1" tab="t1" shown={null} owner={owner} onTimeline={() => undefined} />
    </>
  );
  await useLanguage("vi");
  render(both());
  await settle();
  for (const text of ["Không đạt 1", "Mọi request", "Sau, dòng 3"]) expect(byText(text), text).not.toBeNull();
  cleanup();
  await useLanguage("pseudo");
  const { container } = render(both());
  await settle();
  expect(leftovers(container, DATA)).toEqual([]);
});
