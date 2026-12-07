import { describe, expect, it } from "vitest";
import { formatMemory, percentOf, toneOf } from "./TopTab";

describe("Top", () => {
  it("reads memory as kubectl does and compares usage with a limit", () => {
    expect(formatMemory(471 * 1024 * 1024)).toBe("471Mi");
    expect(formatMemory(3.1 * 1024 ** 3)).toBe("3.10 GiB");
    expect(percentOf(471, 512)).toBe(92);
    expect([percentOf(1, null), percentOf(null, 10), percentOf(5, 0)]).toEqual([null, null, null]);
  });

  it("turns amber from 75% and red from 90%", () => {
    expect([toneOf(74), toneOf(75), toneOf(89), toneOf(90), toneOf(130)]).toEqual(["ok", "warn", "warn", "bad", "bad"]);
  });
});
