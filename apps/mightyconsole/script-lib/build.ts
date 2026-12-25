// Bundles src/pm.js with its libraries into the one file the script engine loads (DOC-39 §4.3):
// ../server/script-engine/library.js. `--check` fails when the committed file differs.
import { readFile, writeFile } from "node:fs/promises";
import { rolldown } from "rolldown";

const here = (path: string) => new URL(path, import.meta.url).pathname;
const OUT = here("../server/script-engine/library.js");
const stream = here("src/stream.js");

const bundle = await rolldown({
  input: here("src/pm.js"),
  platform: "browser",
  resolve: {
    conditionNames: ["browser", "import", "module", "default"],
    // The engine has none of Node's modules: these packages stand in, and stream.js for what no
    // script reaches.
    alias: {
      assert$: "assert/",
      buffer$: "buffer/",
      events$: "events/",
      url$: "url/",
      util$: "util/",
      timers: here("src/timers.js"),
      stream,
      string_decoder: stream,
      "node:stream": stream,
    },
  },
  transform: { define: { "process.env.NODE_ENV": '"production"', "process.env.NODE_DEBUG": "undefined", global: "globalThis" } },
});
const { output } = await bundle.generate({ format: "iife", minify: true });
const [{ code, imports }] = output;
if (output.length !== 1 || imports.length > 0) throw new Error(`the bundle must stand alone; it imports ${imports.join(", ")}`);

if (!process.argv.includes("--check")) await writeFile(OUT, code);
else if ((await readFile(OUT, "utf8")) !== code) {
  console.error("server/script-engine/library.js is stale: run pnpm --filter @byterygon/mightyconsole-script-lib bundle");
  process.exit(1);
}
