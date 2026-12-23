// The built site (dist/, written by `pnpm build`, which CI runs before the tests) must open from a
// folder, offline: as packages/theme-studio/test/dist.test.ts checks for the Studio.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const dist = join(import.meta.dirname, "..", "dist");
const built = existsSync(join(dist, "index.html"));
const read = (file: string) => readFileSync(join(dist, file), "utf8");

describe.skipIf(!built && !process.env["CI"])("dist/ opens from a folder, offline", () => {
  test("the page, one classic script, one stylesheet and the licence notices", () => {
    expect(readdirSync(dist).sort()).toEqual(["THIRD-PARTY-NOTICES.txt", "index.html", "site.css", "site.js"]);
    const html = read("index.html");
    expect(html).toContain('<script defer src="./site.js"></script>');
    expect(html).toContain('<link rel="stylesheet" href="./site.css">');
    expect(html).not.toMatch(/type="module"|crossorigin|modulepreload/);
  });

  test("the page forbids every connection, and names no other origin", () => {
    const html = read("index.html");
    expect(html).toMatch(/Content-Security-Policy[^>]*connect-src 'none'/);
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//);
  });

  test("the stylesheet has its fonts inside and loads nothing", () => {
    const css = read("site.css");
    const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)/g)].map((m) => m[1]!);
    expect(urls.length).toBeGreaterThan(4);
    expect(urls.filter((url) => !url.startsWith("data:"))).toEqual([]);
    expect(css).not.toMatch(/@import/);
  });

  // The build itself stops when a bundled npm package is missing from the notices.
  test("the notices name what is bundled, with the licence texts", () => {
    const notices = read("THIRD-PARTY-NOTICES.txt");
    for (const name of ["react", "react-dom", "@base-ui/react", "monaco-editor", "@xterm/xterm", "style-dictionary", "tailwindcss"]) expect(notices).toContain(`\n- [npm] ${name} `);
    expect(notices).toMatch(/\n- \[Font\] /);
    expect(notices).toMatch(/\n- \[Icons\] /);
    expect(notices).toMatch(/SIL OPEN FONT LICENSE/i);
    expect(notices).toContain("Permission is hereby granted, free of charge");
    expect(notices).not.toContain("[Rust]");
  });

  test("the script has no module syntax and no worker file to fetch", () => {
    expect(read("site.js")).not.toMatch(/\bimport\s*\(\s*["'`]\.|new Worker\(new URL\(/);
  });
});
