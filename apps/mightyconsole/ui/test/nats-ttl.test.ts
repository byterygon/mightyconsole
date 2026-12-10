// The TTL field's model (TSK-256, DOC-21 OQ 144): a time of whole seconds, at least 1 s, or never.
import { describe, expect, test } from "vitest";
import { formatIn } from "@/tools/nats/format";
import { EMPTY_TTL, ttlHeader, ttlOf, ttlProblem } from "@/tools/nats/ttl";

describe("a TTL", () => {
  test("empty means none, a time is whole seconds of at least one, never is valid", () => {
    expect(ttlOf(EMPTY_TTL)).toBeNull();
    expect(ttlProblem(EMPTY_TTL)).toBeNull();
    expect(ttlOf({ mode: "after", text: "30m" })).toEqual({ kind: "after", ms: 1_800_000 });
    expect(ttlProblem({ mode: "after", text: "500ms" })).toMatch(/at least 1 s/i);
    expect(ttlProblem({ mode: "after", text: "1500ms" })).toMatch(/whole seconds/i);
    expect(ttlProblem({ mode: "after", text: "soon" })).toMatch(/time/i);
    expect(ttlOf({ mode: "after", text: "500ms" })).toBeNull();
    expect(ttlOf({ mode: "never", text: "garbage" })).toEqual({ kind: "never" });
  });

  test("Nats-TTL is seconds, or never", () => {
    expect(ttlHeader({ kind: "after", ms: 90_000 })).toBe("90");
    expect(ttlHeader({ kind: "never" })).toBe("never");
  });

  test("when an entry goes", () => {
    const now = 1_000_000_000_000;
    expect(formatIn((now + 29 * 60_000) * 1000, now)).toMatch(/29/);
    expect(formatIn((now - 1) * 1000, now)).toMatch(/expired/);
    expect(formatIn(undefined, now)).toBe("");
  });
});
