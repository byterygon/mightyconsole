import { expect, test } from "vitest";
import { fromRows, valueRows } from "./variables";

test("a value keeps its type until its text changes", () => {
  const before = { n: 5, on: true, user: { id: 1 }, text: "x" };
  const rows = valueRows(before);
  expect(rows[2]).toEqual({ key: "user", value: '{"id":1}' });
  expect(fromRows(before, rows)).toEqual(before);
  expect(fromRows(before, [{ key: "count", value: "5" }, { key: "on", value: "no" }])).toEqual({ count: 5, on: "no" });
});
