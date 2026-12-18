import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { applyFix, fixAll } from "../src/fix.js";
import { generateTokens } from "../src/generate.js";
import type { Diagnostic } from "../src/model.js";
import { PIN_RULE, PRESET_PINS } from "../src/pins.js";
import { PRESET_LABELS, duplicateTheme } from "../src/presets.js";
import { buildTheme } from "../src/build.js";
import { ROOT } from "./helpers.js";

type Theme = { seeds: { colors: Record<string, Record<string, unknown>>; contrast?: unknown }; overrides: Record<string, unknown> };
const preset = (name: string) => JSON.parse(readFileSync(join(ROOT, "themes", `${name}.theme.json`), "utf8")) as Record<string, unknown>;
/** A copy of a preset with some fields of one ramp's seed changed. */
function copy(name: string, ramp: string, seed: Record<string, unknown>): Theme {
  const theme = duplicateTheme(preset(name), "copy") as unknown as Theme;
  theme.seeds.colors[ramp] = { ...theme.seeds.colors[ramp], ...seed };
  return theme;
}
const pins = (theme: unknown) => generateTokens(theme).diagnostics.filter((d) => d.rule === PIN_RULE);
const follow = (theme: unknown, warning: Diagnostic) => applyFix(theme, warning.fix!) as unknown as Theme;
const oklch = (value: unknown) => /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(String(value))!.slice(1).map(Number);

test("PRESET_PINS lists every literal a preset puts on a ramp step", () => {
  for (const name of Object.keys(PRESET_LABELS)) {
    const overrides = (preset(name)["overrides"] ?? {}) as Record<string, unknown>;
    const literal = Object.entries(overrides).filter(([path, value]) => generateTokens({}).set.tokens.get(path)?.ramp && !String(value).startsWith("{"));
    const listed = PRESET_PINS.filter((entry) => entry.preset === name).flatMap((entry) => Object.entries(entry.overrides));
    assert.deepEqual(literal.sort(), listed.sort(), name);
    assert.deepEqual(pins(preset(name)), [], `${name} itself is not reported`);
  }
});

test("Aurora with another brand: one warning names the pinned steps, its fix lets the seed drive them", () => {
  for (const seed of [{ hue: 200 }, { chroma: 0.05 }, { hue: 30, chroma: 0.1 }]) {
    const theme = copy("aurora", "brand", seed);
    const found = pins(theme);
    assert.equal(found.length, 1, JSON.stringify(seed));
    assert.equal(found[0]!.severity, "warning", "keeping the preset's colour is allowed");
    assert.deepEqual(found[0]!.fix!.overrides, Object.fromEntries(Object.keys(PRESET_PINS[0]!.overrides).map((path) => [path, null])));
    const fixed = follow(theme, found[0]!);
    assert.deepEqual(Object.keys(fixed.overrides).filter((path) => path.startsWith("color.brand")), []);
    assert.equal(fixed.overrides["radius.lg"], "8px", "the rest of the copy stays");
    assert.deepEqual(pins(fixed), []);
    // Nothing tuned for the preset's hue is left to break a later one.
    assert.equal("solid" in fixed.seeds.colors["brand"]!, false);
    fixed.seeds.colors["brand"]!["hue"] = 150;
    assert.deepEqual(fixAll(fixed).diagnostics.filter((d) => d.severity === "error"), []);
  }
  // Only the steps still pinned are named; a colour the person chose is theirs.
  const own = copy("aurora", "brand", { hue: 200 });
  own.overrides["color.brand.9"] = "oklch(0.5 0.2 282.5)";
  assert.equal(pins(own)[0]!.fix!.overrides!["color.brand.9"], undefined);
});

test("a neutral pin keeps its lightness and follows the seed, at every later seed too", () => {
  let theme = copy("aurora", "neutral", { hue: 80, chroma: 0.03 });
  for (const hue of [80, 150]) {
    theme.seeds.colors["neutral"]!["hue"] = hue;
    const found = pins(theme);
    assert.deepEqual(found.map((d) => d.token), ["color.neutral-dark.10"]);
    theme = follow(theme, found[0]!);
    const [l, c, h] = oklch(theme.overrides["color.neutral-dark.10"]);
    assert.deepEqual([l, c, h], [0.7825, 0.027, hue]);
    assert.deepEqual(pins(theme), []);
  }
  // The tint does not reach step 10, and High contrast's pure grey has no hue to follow.
  assert.deepEqual(pins(copy("aurora", "neutral", { tint: 0.02 })), []);
  assert.deepEqual(pins(copy("high-contrast", "brand", { hue: 20 })), []);
  assert.deepEqual(Object.keys(pins(copy("high-contrast", "neutral", { hue: 20, chroma: 0.02 }))[0]!.fix!.overrides!), ["color.neutral.11", "color.neutral-dark.11"]);
});

test("a copied preset takes any brand or neutral: fixAll leaves no pin and no failing pair", () => {
  for (const name of ["default", "aurora", "high-contrast"]) {
    for (let hue = 0; hue < 360; hue += 40) {
      for (const [ramp, chroma] of [["brand", 0.08], ["brand", 0.2], ["neutral", 0.01], ["neutral", 0.04]] as const) {
        const { diagnostics } = fixAll(copy(name, ramp, { hue, chroma }));
        assert.deepEqual(diagnostics.filter((d) => d.severity === "error" || d.rule === PIN_RULE).map((d) => d.message), [], `${name} ${ramp} ${hue} ${chroma}`);
      }
    }
  }
});

test("keeping the preset's colour still builds", async () => {
  const result = await buildTheme(copy("aurora", "brand", { hue: 230 }), { render: false });
  assert.deepEqual([result.ok, result.diagnostics.map((d) => d.rule).filter((rule) => rule !== "gamut")], [true, [PIN_RULE]]);
});
