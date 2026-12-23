// The Studio's rule texts are the guidelines' table, and every place on a sample names a rule of it.
import { readFileSync } from "node:fs";
import { blockList } from "@/blocks/blocks";
import { describe, expect, test } from "vitest";
import { GENERATED, GUIDELINES, rulesFile } from "../scripts/rules.ts";
import { RULES } from "../src/rules.generated.ts";

const guidelines = readFileSync(GUIDELINES, "utf8");

describe("the design rules", () => {
  test("the generated file is what the guidelines' table gives (pnpm --filter @byterygon/theme-studio rules)", () => {
    expect(readFileSync(GENERATED, "utf8")).toBe(rulesFile(guidelines));
  });

  test("a row that is not complete, is there twice or names no section stops the script", () => {
    const row = guidelines.split("\n").find((line) => line.startsWith("| `one-main`"))!;
    expect(() => rulesFile(guidelines.replace(row, `${row}\n${row}`))).toThrow("one-main is there twice");
    expect(() => rulesFile(guidelines.replace(row, row.replace("§1", "§99")))).toThrow("§99");
    expect(() => rulesFile(guidelines.replace(row, "| `one-main` | §1 | One main button |  |  |  |"))).toThrow("not complete");
    expect(() => rulesFile("# Nothing here")).toThrow("no section");
  });

  test("every place a block marks names a rule", () => {
    for (const block of blockList) for (const place of block.places) expect(Object.keys(RULES), `${block.id}: ${place.rule}`).toContain(place.rule);
  });
});
