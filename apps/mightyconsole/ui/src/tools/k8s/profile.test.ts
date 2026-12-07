import { describe, expect, test } from "vitest";
import { credentialRanges } from "./profile";

describe("credentialRanges", () => {
  test("the values of *-data, tokens, passwords and secrets; nothing else", () => {
    const text = ["users:", "  - name: a", "    user:", "      client-key-data: QUJD", "      token: abc  ", "  - name: b", "    user:", "      password: p", "      username: u", "      id-token: |", "server: https://x"].join("\n");
    const got = credentialRanges(text).map((r) => [text.slice(r.start, r.end), r.label]);
    expect(got).toEqual([
      ["QUJD", "•••• 4 B"],
      ["abc", "•••• 3 B"],
      ["p", "•••• 1 B"],
    ]);
  });

  test("a value of a kibibyte or more is sized in KiB", () => {
    expect(credentialRanges(`client-certificate-data: ${"A".repeat(1229)}`)[0]?.label).toBe("•••• 1.2 KiB");
  });
});
