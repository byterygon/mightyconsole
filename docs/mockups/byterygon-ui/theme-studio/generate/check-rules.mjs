// Checks script/02-rules.js of the Theme Studio mockup (TSK-339): every rule quotes a sentence that
// is in docs/design/guidelines.md, under the section it names. Run it after either file changes:
//   node docs/mockups/byterygon-ui/theme-studio/generate/check-rules.mjs [another guidelines.md]
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const guide = readFileSync(process.argv[2] ?? join(here, "../../../../design/guidelines.md"), "utf8");
const data = readFileSync(join(here, "../script/02-rules.js"), "utf8").replace(/<\/?script>/g, "");
const RULES = new Function(`${data}; return RULES;`)();
const flat = (s) => s.replaceAll("**", "").replace(/\s+/g, " ");

const sections = new Map();
let now = "";
for (const line of guide.split("\n")) {
  const head = /^#{2,3} (\d+(?:\.\d+)?)/.exec(line);
  if (head) now = head[1];
  sections.set(now, `${sections.get(now) ?? ""}${line}\n`);
}
let bad = 0;
for (const { id, section, quote } of RULES.values()) {
  if (flat(sections.get(section) ?? "").includes(flat(quote))) continue;
  bad += 1;
  console.error(`${id}: §${section} does not say "${quote}"`);
}
console.log(`${RULES.size - bad} of ${RULES.size} rules found in the guidelines`);
process.exit(bad ? 1 : 0);
