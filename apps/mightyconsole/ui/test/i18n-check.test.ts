// `i18n:check` refuses each mistake DOC-26 §6 lists (TSK-171 batch 1): the real CLI with the
// app's own i18next.config.ts, run on a small fixture project (one area, one component) that each
// case breaks in one way. The fixture lives under node_modules/.cache so the config resolves
// i18next-cli as the app's does; it is removed afterwards. Nothing reaches the network.
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

const APP = join(import.meta.dirname, "..");
const CLI = join(dirname(createRequire(import.meta.url).resolve("i18next-cli/package.json")), "dist", "esm", "cli.js");
const STEPS = [
  ["types", "--ci"],
  ["extract", "--ci", "--dry-run"],
  ["status", "vi"],
  ["lint"],
] as const;

const SOURCE = `import { Trans, useTranslation } from "react-i18next";

export function Sample({ count }: { count: number }) {
  const { t } = useTranslation("common");
  return (
    <p title={t(($) => $.title)}>
      {t(($) => $.greeting, { name: "Linh" })} {t(($) => $.items, { count })}
      <Trans t={t} i18nKey={($) => $.press} values={{ key: "Enter" }} components={{ b: <b /> }} />
    </p>
  );
}
`;
const EN = { title: "Orders", greeting: "Hello {{name}}", items_one: "{{count}} item", items_other: "{{count}} items", press: "Press <b>{{key}}</b>" };
const VI = { title: "Đơn hàng", greeting: "Xin chào {{name}}", items_other: "{{count}} mục", press: "Nhấn <b>{{key}}</b>" };

/** A catalogue as the extractor writes it (`extract.sort`): keys in order, two spaces, a newline. */
const catalogue = (messages: Record<string, string>) => `${JSON.stringify(Object.fromEntries(Object.entries(messages).sort(([a], [b]) => (a < b ? -1 : 1))), null, 2)}\n`;

let root: string;
let types: string;

function project(change: { source?: string; en?: Record<string, string>; vi?: Record<string, string> } = {}): string {
  const dir = mkdtempSync(join(root, "case-"));
  mkdirSync(join(dir, "src", "locales", "en"), { recursive: true });
  mkdirSync(join(dir, "src", "locales", "vi"), { recursive: true });
  cpSync(join(APP, "i18next.config.ts"), join(dir, "i18next.config.ts"));
  writeFileSync(join(dir, "src", "Sample.tsx"), change.source ?? SOURCE);
  writeFileSync(join(dir, "src", "locales", "en", "common.json"), catalogue(change.en ?? EN));
  writeFileSync(join(dir, "src", "locales", "vi", "common.json"), catalogue(change.vi ?? VI));
  if (types) cpSync(types, join(dir, "src", "i18n", "@types"), { recursive: true });
  return dir;
}

function run(dir: string, args: readonly string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: dir, env: { ...process.env, CI: "true", NO_COLOR: "1" }, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

/** The first of the four steps that fails, as `pnpm i18n:check` stops there; null when all pass. */
function firstFailure(dir: string): string | null {
  for (const step of STEPS) {
    const r = run(dir, step);
    if (r.status !== 0) return step[0];
  }
  return null;
}

beforeAll(() => {
  const cache = join(APP, "node_modules", ".cache");
  mkdirSync(cache, { recursive: true });
  root = mkdtempSync(join(cache, "i18n-check-"));
  types = "";
  // The key types of the unbroken fixture, generated once and copied into every case.
  const base = project();
  const r = run(base, ["types"]);
  expect(r.status, r.out).toBe(0);
  types = join(base, "src", "i18n", "@types");
});

afterAll(() => {
  if (!process.env["KEEP_I18N_FIXTURE"]) rmSync(root, { recursive: true, force: true });
});

describe("i18n:check", () => {
  test("passes on the unbroken fixture", () => {
    expect(firstFailure(project())).toBeNull();
  });

  test("refuses stale key types", () => {
    expect(firstFailure(project({ en: { ...EN, title: "Order list" } }))).toBe("types");
  });

  test("refuses a key used in code but absent from en", () => {
    const { title: _title, ...en } = EN;
    const dir = project({ en });
    // Fresh types for this English, so the failure is the extractor's.
    expect(run(dir, ["types"]).status).toBe(0);
    expect(firstFailure(dir)).toBe("extract");
  });

  test("refuses a key no code uses", () => {
    const dir = project({ en: { ...EN, unused: "Nobody says this" }, vi: { ...VI, unused: "Không ai nói" } });
    expect(run(dir, ["types"]).status).toBe(0);
    expect(firstFailure(dir)).toBe("extract");
  });

  test("refuses a missing plural form", () => {
    const { items_one: _one, ...en } = EN;
    const dir = project({ en });
    expect(run(dir, ["types"]).status).toBe(0);
    expect(firstFailure(dir)).toBe("extract");
  });

  test("refuses an empty vi value", () => {
    expect(firstFailure(project({ vi: { ...VI, title: "" } }))).toBe("status");
  });

  test("refuses a vi value copied from English", () => {
    expect(firstFailure(project({ vi: { ...VI, title: "Orders" } }))).toBe("status");
  });

  test("refuses a placeholder renamed in vi", () => {
    expect(firstFailure(project({ vi: { ...VI, greeting: "Xin chào {{ten}}" } }))).toBe("lint");
  });

  test("refuses a tag renamed in vi", () => {
    expect(firstFailure(project({ vi: { ...VI, press: "Nhấn <i>{{key}}</i>" } }))).toBe("lint");
  });

  test("refuses a hard-coded text in a converted area", () => {
    const source = SOURCE.replace("<Trans", "<span>Ships today</span>\n      <Trans");
    expect(firstFailure(project({ source }))).toBe("lint");
  });

  test("the app's config is the one under test", () => {
    expect(readFileSync(join(APP, "i18next.config.ts"), "utf8")).toContain('checkTranslationPlaceholders: "error"');
  });
});
