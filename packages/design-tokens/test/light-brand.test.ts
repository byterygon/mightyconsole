import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { oklchToHex, parseColor } from "../src/color/index.js";
import { renderTokensCss } from "../src/outputs.js";
import { applyFix, fixAll } from "../src/fix.js";
import { generateTokens } from "../src/generate.js";
import { mainNearDanger } from "../src/danger.js";
import { importTheme } from "../src/import.js";
import type { ColorValue, ThemeFile, TokenSet } from "../src/model.js";
import { resolve } from "../src/resolve.js";
import { SOLID_RULE } from "../src/solid.js";
import { validate } from "../src/validate.js";
import { colorToOklch } from "../src/values.js";
import { ROOT, defaultTheme } from "./helpers.js";

type Theme = ThemeFile & { seeds: { colors?: Record<string, unknown> } };
type Scheme = "light" | "dark";
const SCHEMES = ["light", "dark"] as const;
/** The six colours of TSK-363's definition of done. */
const LIGHT = ["#ffeb3b", "#ffd400", "#a3e635", "#22c55e", "#7dd3fc", "#ff9800"];
const GREYS = ["#808080", "#f5f5f5", "#fafafa", "#ffffff", "#e5e5e5"];
const OTHERS = ["#2b69e4", "#d32f2f", "#000000", "#777777", "#ffff00", "#ff00ff", "#00ffff", "#9e9e9e"];

const presets = readdirSync(join(ROOT, "themes")).map((file) => JSON.parse(readFileSync(join(ROOT, "themes", file), "utf8")) as Theme);

/** The theme with `hex` as its exact main colour, as a person picks it: hue, chroma and lightness of the colour, nothing else. */
function withMain(theme: ThemeFile, hex: string): Theme {
  const { l, c, h } = parseColor(hex)!;
  const round = (n: number) => Math.round(n * 10000) / 10000;
  const seeds = theme.seeds as Theme["seeds"];
  return { ...theme, seeds: { ...seeds, colors: { ...seeds.colors, brand: { hue: Math.round(h * 100) / 100, chroma: c < 0.004 ? 0 : round(c), solid: { light: round(l), dark: round(l) } } } } } as Theme;
}

const check = (theme: unknown) => {
  const { set, diagnostics } = generateTokens(theme);
  const validated = validate(set);
  return { set, diagnostics: [...diagnostics, ...validated.diagnostics], failing: validated.contrast.filter((m) => !m.pass).map((m) => `${m.fg} on ${m.bg} ${JSON.stringify(m.mode)} ${m.ratio}`) };
};
const colour = (set: TokenSet, path: string, theme: Scheme) => {
  const result = resolve(set, path, { theme, density: "comfortable" });
  assert.ok(result.ok, path);
  return colorToOklch(result.value as ColorValue);
};
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** Equal but for the rounding of the seeds: at most 1 of 255 in a channel. */
const sameColour = (a: string, b: string) => channels(a).every((value, i) => Math.abs(value - channels(b)[i]!) <= 1);

test("a light exact main colour stays on the default look's buttons, and every contrast check passes", () => {
  for (const hex of LIGHT) {
    const { set, diagnostics, failing } = check(withMain(defaultTheme(), hex));
    assert.deepEqual(failing, [], hex);
    assert.deepEqual(diagnostics, [], hex);
    for (const scheme of SCHEMES) {
      const [rest, hover, active] = ["bg", "bg-hover", "bg-active"].map((name) => colour(set, `color.accent.${name}`, scheme));
      assert.ok(sameColour(oklchToHex(rest!), hex), `${hex} ${scheme}: ${oklchToHex(rest!)}`);
      assert.ok(rest!.l > hover!.l && hover!.l > active!.l && rest!.l - active!.l < 0.07, `${hex} ${scheme}: hover and press are slightly darker`);
    }
  }
});

test("on every preset an exact main colour stays or is reported, and fixAll leaves no failing contrast check", () => {
  assert.equal(presets.length, 8);
  for (const preset of presets) {
    for (const hex of [...LIGHT, ...GREYS, ...OTHERS]) {
      const label = `${preset.name} ${hex}`;
      const theme = withMain(preset, hex);
      const before = check(theme);
      const fixed = fixAll(theme);
      const after = check(fixed.theme);
      assert.deepEqual(after.failing, [], label);
      assert.deepEqual(after.diagnostics.filter((d) => d.severity === "error" || d.rule === SOLID_RULE), [], label);
      // The only fixes are the preset's pins, the colour itself and its range: no shade is written in the file.
      // High contrast also darkens its secondary text on a selected row for most brands, exact or not (7:1).
      const own = fixed.applied.filter((d) => !(preset.name === "high-contrast" && d.token === "color.fg.muted"));
      assert.deepEqual([...new Set(own.map((d) => d.rule))].filter((rule) => !["override-pins-preset", SOLID_RULE, "seed-invalid"].includes(rule)), [], label);
      for (const scheme of SCHEMES) {
        const moved = before.diagnostics.some((d) => (d.rule === SOLID_RULE && d.mode?.["theme"] === scheme) || d.token === `seeds.colors.brand.solid.${scheme}`) || fixed.applied.some((d) => d.rule === SOLID_RULE);
        const shown = oklchToHex(colour(after.set, "color.accent.bg", scheme));
        assert.ok(moved || sameColour(shown, hex), `${label} ${scheme}: ${shown}`);
      }
    }
  }
});

test("a colour that cannot stay is reported with the closest one that passes", () => {
  const theme = withMain(defaultTheme(), "#808080");
  const { set, diagnostics, failing } = check(theme);
  assert.deepEqual(failing, [], "the engine already uses the closest one");
  const moved = diagnostics.filter((d) => d.rule === SOLID_RULE);
  assert.deepEqual(moved.map((d) => [d.severity, d.token, d.mode]), [["warning", "color.brand.9", { theme: "light" }], ["warning", "color.brand-dark.9", { theme: "dark" }]]);
  const shown = colour(set, "color.accent.bg", "light");
  assert.ok(moved[0]!.message.includes("#808080") && moved[0]!.message.includes(oklchToHex(shown)), moved[0]!.message);
  // The closest: the lightest grey white text reads on; the darkest one for dark text is further away.
  assert.equal(oklchToHex(shown), "#767676");
  // The fix writes that colour, and the theme then says what it shows.
  let fixed: unknown = theme;
  for (const d of moved) fixed = applyFix(fixed, d.fix!, set);
  assert.deepEqual(check(fixed).diagnostics, []);
  assert.deepEqual([...generateTokens(fixed).set.tokens], [...set.tokens]);
  // A little lighter, dark text is the closer one: the grey moves up instead.
  const lighter = check(withMain(defaultTheme(), "#868686"));
  assert.deepEqual(lighter.failing, []);
  assert.ok(lighter.diagnostics.some((d) => d.rule === SOLID_RULE));
  assert.ok(colour(lighter.set, "color.accent.bg", "light").l > parseColor("#868686")!.l);
  assert.ok(lighter.set.tokens.has("color.brand.solid-active"));
});

test("a grey nearer white than a solid can be is reported with the lightest one", () => {
  const { diagnostics } = check(withMain(defaultTheme(), "#fafafa"));
  const errors = diagnostics.filter((d) => d.severity === "error");
  assert.deepEqual(errors.map((d) => d.token), ["seeds.colors.brand.solid.light", "seeds.colors.brand.solid.dark"]);
  assert.deepEqual(errors[0]!.fix!.seeds, { colors: { brand: { solid: { light: 0.95 } } } });
});

test("changing the main colour leaves nothing behind", () => {
  for (const preset of presets.filter((p) => p.name !== "aurora")) {
    const blue = withMain(preset, "#2b69e4");
    const back = withMain(withMain(blue, "#ffeb3b"), "#2b69e4");
    assert.deepEqual(back, blue);
    assert.deepEqual([...generateTokens(back).set.tokens], [...generateTokens(blue).set.tokens]);
    assert.ok(!generateTokens(blue).set.tokens.has("color.brand.solid-active"), "a dark colour has no shade of its own for the press");
    // Also after Fix all: it writes nothing for a colour that stays.
    // (High contrast: its secondary text, see above.)
    if (preset.name !== "high-contrast") assert.deepEqual(fixAll(withMain(preset, "#ffeb3b")).applied, [], preset.name);
  }
});

test("an explicit override wins over the derived shades", () => {
  const base = withMain(defaultTheme(), "#ffeb3b");
  const overrides = { "color.accent.bg-active": { light: "{color.brand.10}", dark: "{color.brand-dark.10}" }, "color.accent.compound": { light: "{color.brand.12}" }, "color.brand.solid-active": "oklch(0.88 0.15 100)" };
  const { set } = generateTokens({ ...base, overrides: { ...base.overrides, ...overrides } });
  assert.deepEqual(set.tokens.get("color.accent.bg-active")!.modes, overrides["color.accent.bg-active"]);
  assert.equal(set.tokens.get("color.accent.compound")!.modes!["light"], "{color.brand.12}");
  assert.equal(colour(set, "color.brand.solid-active", "light").l, 0.88);
});

test("a theme's own compound fill keeps the text that reads on it", () => {
  for (const hex of ["#ffeb3b", "#ff9800"]) {
    const base = withMain(defaultTheme(), hex);
    const fill = { light: "{color.brand.8}" };
    const own = { "color.accent.bg-active": { light: "{color.brand.10}" }, "color.accent.compound": fill, "color.accent.compound-hover": fill, "color.accent.compound-active": fill };
    const { set, failing } = check({ ...base, overrides: { ...base.overrides, ...own } });
    assert.deepEqual(failing, [], hex);
    assert.equal(set.tokens.get("color.accent.compound-fg")!.modes!["light"], "{color.brand.contrast}");
    // A dark fill keeps the engine's text, and the theme's own text always wins.
    const dark = check({ ...base, overrides: { ...base.overrides, "color.accent.compound": { light: "{color.brand.12}" } } });
    assert.deepEqual(dark.failing, [], hex);
    assert.equal(dark.set.tokens.get("color.accent.compound-fg")!.modes!["light"], "{color.brand.1}");
    const text = check({ ...base, overrides: { ...base.overrides, ...own, "color.accent.compound-fg": { light: "{color.brand.1}" } } });
    assert.equal(text.set.tokens.get("color.accent.compound-fg")!.modes!["light"], "{color.brand.1}");
  }
});

test("a light brand's tokens.css imports as the same theme", () => {
  const { set } = generateTokens(withMain(defaultTheme(), "#ffeb3b"));
  const imported = importTheme(renderTokensCss(set, "test"));
  assert.ok(imported.ok);
  assert.ok(!imported.diagnostics.some((d) => d.rule === "import-unmapped"), JSON.stringify(imported.diagnostics));
  const again = generateTokens(imported.theme).set;
  for (const path of ["color.accent.bg", "color.accent.bg-active", "color.accent.compound"]) for (const scheme of SCHEMES) assert.equal(oklchToHex(colour(again, path, scheme)), oklchToHex(colour(set, path, scheme)), path);
});

test("a main colour close to the red of Delete is known, and breaks nothing", () => {
  const near = (hex: string) => mainNearDanger(generateTokens(withMain(defaultTheme(), hex)).set);
  for (const hex of ["#d32f2f", "#c8372d"]) {
    assert.ok(near(hex), hex);
    assert.deepEqual(check(withMain(defaultTheme(), hex)).diagnostics.filter((d) => d.severity === "error"), [], hex);
  }
  for (const hex of ["#2b69e4", "#8b0000", "#ff9800", "#c22f6b", "#ffeb3b"]) assert.ok(!near(hex), hex);
  for (const preset of presets) assert.ok(!mainNearDanger(generateTokens(preset).set), preset.name);
});
