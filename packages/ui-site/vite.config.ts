// The site builds to dist/: index.html, one classic script and one stylesheet with every font inside,
// as the Theme Studio does (packages/theme-studio/vite.config.ts says why), so it opens from a folder
// (file://). The texts of the pages are generated here, at build time: generate/data.ts.
//
// `@/` points at packages/ui/src: the site renders the real components, examples and blocks.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { type Plugin, defineConfig } from "vitest/config";
import { GUIDELINES, siteData, sources } from "./generate/data.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** `virtual:byterygon-ui-site`: the data of src/data.ts. */
function generatedPages(): Plugin {
  const id = "virtual:byterygon-ui-site";
  return {
    name: "byterygon-ui-site-data",
    resolveId: (source) => (source === id ? `\0${id}` : null),
    load(loaded) {
      if (loaded !== `\0${id}`) return null;
      for (const file of [GUIDELINES, ...sources().flatMap((source) => [source.manifest, source.example])]) this.addWatchFile(file);
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(siteData()))});`;
    },
  };
}

/** index.html with a classic, deferred script and no `crossorigin` (file:// has no CORS origin). */
function classicScript(): Plugin {
  return {
    name: "byterygon-classic-script",
    apply: "build",
    enforce: "post",
    transformIndexHtml(html) {
      return html.replace(/<script type="module" crossorigin (src="[^"]+")><\/script>/g, "<script defer $1></script>").replace(/<link rel="stylesheet" crossorigin (href="[^"]+")>/g, '<link rel="stylesheet" $1>');
    },
  };
}

/** Monaco's `?worker` (a separate file) becomes `?worker&inline` (a blob), which file:// allows. */
function inlineWorkers(): Plugin {
  return {
    name: "byterygon-inline-workers",
    enforce: "pre",
    async resolveId(source, importer) {
      if (!source.endsWith("?worker")) return null;
      const resolved = await this.resolve(source.slice(0, -"?worker".length), importer, { skipSelf: true });
      return resolved ? `${resolved.id}?worker&inline` : null;
    },
    // Monaco's own way to its JSON worker is a file beside the script. The editor never takes it
    // (packages/ui/src/lib/monaco.ts gives it the worker above), so the file is left out.
    transform(code, id) {
      if (!id.includes("monaco-editor") || !id.endsWith("/json/workerManager.js")) return null;
      const own = "new Worker(new URL('json.worker.js', import.meta.url), { type: \"module\" })";
      if (!code.includes(own)) throw new Error("Monaco's JSON worker is made in another way now: see inlineWorkers in vite.config.ts");
      return { code: code.replace(own, "undefined"), map: null };
    },
  };
}

/** THIRD-PARTY-NOTICES.txt beside index.html; the build stops when a bundled package is not in it. */
function notices(): Plugin {
  return {
    name: "byterygon-notices",
    apply: "build",
    generateBundle(_, bundle) {
      const source = execFileSync(process.execPath, ["scripts/third-party-notices.mjs", "--app", "ui-site", "--out", "-"], { cwd: here("../.."), encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
      const modules = Object.values(bundle).flatMap((file) => (file.type === "chunk" ? Object.keys(file.modules) : []));
      const packages = new Set(modules.flatMap((id) => /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id.replaceAll("\\", "/"))?.[1] ?? []));
      const missing = [...packages].filter((name) => !source.includes(`\n- [npm] ${name} `));
      if (missing.length > 0) throw new Error(`No licence notice for ${missing.join(", ")}: see scripts/third-party-notices.mjs`);
      this.emitFile({ type: "asset", fileName: "THIRD-PARTY-NOTICES.txt", source });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [generatedPages(), tailwindcss(), inlineWorkers(), classicScript(), notices()],
  resolve: {
    alias: [
      { find: /^@\//, replacement: `${here("../ui/src")}/` },
      // The runtime's source, as the data grid's own config reads it: no build order.
      { find: "@byterygon/ambidex/arrow", replacement: here("../ambidex/src/arrow.ts") },
    ],
    dedupe: ["react", "react-dom"],
  },
  worker: { format: "iife" },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    cssCodeSplit: false,
    modulePreload: false,
    assetsInlineLimit: () => true,
    // One file holds the components, their texts, the Studio with its engine, and Monaco.
    chunkSizeWarningLimit: 16_384,
    rolldownOptions: {
      output: { format: "iife", entryFileNames: "site.js", assetFileNames: "site[extname]" },
      onwarn(warning, warn) {
        // Base UI marks its modules "use client" for React Server Components; a client bundle drops it.
        if (warning.code !== "MODULE_LEVEL_DIRECTIVE") warn(warning);
      },
    },
  },
  test: {
    alias: [
      { find: /^monaco-editor\/.*$/, replacement: here("../ui/test/fakes/monaco.ts") },
      { find: /^@xterm\/.*$/, replacement: here("../ui/test/fakes/xterm.ts") },
    ],
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    testTimeout: 30_000,
  },
});
