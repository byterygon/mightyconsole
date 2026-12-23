#!/usr/bin/env node
// Writes src/rules.generated.ts, the design rules the Studio shows, from the table "10. Short rules"
// of docs/design/guidelines.md, so there is never a second copy of them.
//
//   node scripts/rules.ts            write the file
//   node scripts/rules.ts --check    exit 1 when the file is not what the table gives (the tests run it)
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const GUIDELINES = join(import.meta.dirname, "../../../docs/design/guidelines.md");
export const GENERATED = join(import.meta.dirname, "../src/rules.generated.ts");

const HEADING = /^## \d+\. Short rules$/m;

/** The generated file for the text of the guidelines. Throws, with the row, on one it cannot use. */
export function rulesFile(guidelines: string): string {
  const start = HEADING.exec(guidelines);
  if (!start) throw new Error("the guidelines have no section \"Short rules\"");
  const section = guidelines.slice(start.index + start[0].length).split(/^## /m)[0]!;
  const rows = section
    .split("\n")
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) => line.replaceAll("\\|", "\u0001").split("|").slice(1, -1).map((cell) => cell.trim().replaceAll("\u0001", "|")));
  const seen = new Set<string>();
  const entries = rows.map((cells) => {
    const [id = "", rule = "", title = "", text = "", titleVi = "", textVi = ""] = cells;
    const name = /^`([a-z0-9-]+)`$/.exec(id)?.[1];
    const number = /^§(\d+(?:\.\d+)?)$/.exec(rule)?.[1];
    if (cells.length !== 6 || name === undefined || number === undefined || !title || !text || !titleVi || !textVi) throw new Error(`a row of the short rules is not complete: ${cells.join(" | ")}`);
    if (seen.has(name)) throw new Error(`the short rule ${name} is there twice`);
    if (!new RegExp(`^#{2,3} ${number.replace(".", "\\.")}[. ]`, "m").test(guidelines)) throw new Error(`the short rule ${name} names §${number}, which the guidelines do not have`);
    seen.add(name);
    const words = (t: string, x: string) => `{ title: ${JSON.stringify(t)}, text: ${JSON.stringify(x)} }`;
    return `  ${JSON.stringify(name)}: { section: ${JSON.stringify(number)}, en: ${words(title, text)}, vi: ${words(titleVi, textVi)} },`;
  });
  if (entries.length === 0) throw new Error("the table of short rules is empty");
  return `// Generated from docs/design/guidelines.md ("Short rules") by scripts/rules.ts. Do not edit: change the
// table, then run \`pnpm --filter @byterygon/theme-studio rules\`.

export const RULES = {
${entries.join("\n")}
} as const;
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = rulesFile(readFileSync(GUIDELINES, "utf8"));
  if (process.argv.includes("--check")) {
    let now = "";
    try {
      now = readFileSync(GENERATED, "utf8");
    } catch {
      // Not written yet: reported below as different.
    }
    if (now !== text) {
      console.error("src/rules.generated.ts is not what docs/design/guidelines.md gives. Run: pnpm --filter @byterygon/theme-studio rules");
      process.exit(1);
    }
    console.log("the Studio's rules match docs/design/guidelines.md");
  } else writeFileSync(GENERATED, text);
}
