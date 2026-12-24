// The Studio's rule texts are the guidelines' table, and every place on a sample names a rule of it.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { blockList } from "@/blocks/blocks";
import { describe, expect, test } from "vitest";
import { GENERATED, GUIDELINES, rulesFile } from "../scripts/rules.ts";
import { RULES } from "../src/rules.generated.ts";

const SCRIPT = join(import.meta.dirname, "../scripts/rules.ts");
const guidelines = readFileSync(GUIDELINES, "utf8");

describe("the design rules", () => {
  test("the generated file is what the guidelines' table gives (pnpm --filter @byterygon/theme-studio rules)", () => {
    expect(readFileSync(GENERATED, "utf8")).toBe(rulesFile(guidelines));
  });

  test("--check fails when the file is not what the table gives, and passes when it is", () => {
    // The real path: on macOS the temp folder is a link, and the script would not see that it is the one run.
    const folder = realpathSync(mkdtempSync(join(tmpdir(), "studio-rules-")));
    try {
      const [script, file] = [join(folder, "packages/theme-studio/scripts/rules.ts"), join(folder, "packages/theme-studio/src/rules.generated.ts")];
      for (const [from, to] of [[SCRIPT, script], [GENERATED, file], [GUIDELINES, join(folder, "docs/design/guidelines.md")]] as const) {
        mkdirSync(dirname(to), { recursive: true });
        copyFileSync(from, to);
      }
      const check = () => spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" });
      expect(check().status).toBe(0);
      const text = readFileSync(file, "utf8");
      writeFileSync(file, text.replace("title: ", "title:  "));
      expect(check()).toMatchObject({ status: 1, stderr: expect.stringContaining("theme-studio rules") as string });
      writeFileSync(file, text);
      const table = join(folder, "docs/design/guidelines.md");
      writeFileSync(table, guidelines.replace(/^(\| `one-main` \| §1 \| )/m, "$1New "));
      expect(check().status).toBe(1);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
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
