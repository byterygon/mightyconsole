// The seven settings of the basic panel, as edits of the theme file: each reads its value from the
// engine's result and writes seeds (or one font override). Nothing here knows about contrast: a main
// colour is written as entered, and where it cannot stay the engine's own fix writes the closest one
// that can (`solid-moved`), as `by-tokens fix` does. A light one needs nothing: the engine keeps it on
// buttons and gives only the parts that are hard to see a darker shade (TSK-363).
import { type Oklch, PIN_RULE, SOLID_RULE, type TokenSet, applyFix, isApplicable, oklchToHex, parseColorInput, resolve } from "@byterygon/design-tokens";
import { derive } from "../engine.ts";
import { type ThemeDoc, getIn, overrideOf, overriddenTokens, sameValue, seedOf, setOverride, setSeed } from "./theme-edit.ts";
import { schemeOf, spacingOf } from "./view.ts";

/** A colour token of a theme as `#rrggbb`, resolved by the engine. */
export function hexOf(set: TokenSet, path: string, theme: "light" | "dark" = "light"): string {
  const found = resolve(set, path, { theme, density: "comfortable" });
  return found.ok ? ((found.value as { hex?: string }).hex ?? "") : "";
}

/** The engine's fixes for colours that stay behind (a copied look's pinned ones) or cannot stay. */
function settle(theme: ThemeDoc): ThemeDoc {
  let next = theme;
  for (let round = 0; round < 6; round += 1) {
    const { set, diagnostics } = derive(next);
    const found = diagnostics.find((d) => (d.rule === PIN_RULE || d.rule === SOLID_RULE || (d.rule === "seed-invalid" && d.token?.startsWith("seeds.colors.brand.solid"))) && isApplicable(d.fix));
    if (!found?.fix) break;
    const after = applyFix(next, found.fix, set);
    if (sameValue(after, next)) break;
    next = after;
  }
  return next;
}

const round = (value: number, digits: number) => Number(value.toFixed(digits));
/** The lightness the engine takes for an exact colour (`seeds.colors.<ramp>.solid`). */
const SOLID_RANGE = [0.2, 0.95] as const;

// Main colour ------------------------------------------------------------------------------------

/** Ready main colours, with names: a code says nothing to a person who cannot see it. Each is one the engine keeps as it is (a test). */
export const READY_COLOURS = [
  ["#2b69e4", "Blue"],
  ["#6d5bd0", "Violet"],
  ["#a13fb0", "Purple"],
  ["#c22f6b", "Pink"],
  ["#c8372d", "Red"],
  ["#b45309", "Orange"],
  ["#198749", "Green"],
  ["#0e7c86", "Teal"],
] as const;

export const mainOf = (set: TokenSet): string => hexOf(set, "color.brand.9");

/** Two colours nobody can tell apart: at most 2 of 255 in every channel. */
export const looksSame = (a: string, b: string): boolean => [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= 2);

/** Writes the main colour as entered; undefined when the text is no colour. */
export function setMain(theme: ThemeDoc, base: ThemeDoc, colour: string | Oklch): { theme: ThemeDoc; typed: string } | undefined {
  const parsed = typeof colour === "string" ? parseColorInput(colour) : colour;
  if (!parsed) return undefined;
  const l = round(Math.min(SOLID_RANGE[1], Math.max(SOLID_RANGE[0], parsed.l)), 4);
  const seed = { hue: round(parsed.h, 2), chroma: parsed.c < 0.004 ? 0 : round(parsed.c, 4), solid: { light: l, dark: l } };
  const tinted = toneOf(theme, base) === "tinted";
  const next = settle(setSeed(theme, ["colors", "brand"], seed));
  return { theme: tinted ? setTone(next, base, "tinted") : next, typed: oklchToHex(parsed) };
}

/** True when the engine moved the colour so that text on it can be read; false when a theme cannot hold it at all. */
export function movedToRead(theme: ThemeDoc, typed: string): boolean {
  const parsed = parseColorInput(typed);
  const l = getIn(theme, ["seeds", "colors", "brand", "solid", "light"]);
  return parsed !== undefined && typeof l === "number" && Math.abs(l - Math.min(SOLID_RANGE[1], Math.max(SOLID_RANGE[0], parsed.l))) > 0.0005;
}

/** The darker colour outlines and switches take in light, when the main colour itself is too light for them. */
export function shadeOf(set: TokenSet): string | undefined {
  // The engine makes this step only for a main colour it keeps on buttons but not on outlines.
  return set.tokens.has("color.brand.solid-active") ? hexOf(set, "color.accent.compound") : undefined;
}

// Background tone --------------------------------------------------------------------------------

export type Tone = "original" | "grey" | "cool" | "warm" | "tinted";
const NEUTRAL = ["colors", "neutral"] as const;

const toneSeed = (tone: Exclude<Tone, "original">, theme: ThemeDoc) =>
  ({
    grey: { hue: 262, chroma: 0, tint: 0 },
    cool: { hue: 250, chroma: 0.02, tint: 0.012 },
    warm: { hue: 75, chroma: 0.02, tint: 0.014 },
    tinted: { hue: derive(theme).seeds.colors["brand"]?.hue ?? 262, chroma: 0.025, tint: 0.018 },
  })[tone];

export const setTone = (theme: ThemeDoc, base: ThemeDoc, tone: Tone): ThemeDoc => (tone === "original" ? resetControl(theme, base, "tone") : settle(setSeed(theme, NEUTRAL, toneSeed(tone, theme))));

export function toneOf(theme: ThemeDoc, base: ThemeDoc): Tone | undefined {
  const now = seedOf(theme, NEUTRAL);
  if (sameValue(now ?? null, seedOf(base, NEUTRAL) ?? null)) return "original";
  return (["grey", "cool", "warm", "tinted"] as const).find((tone) => sameValue(now, toneSeed(tone, theme)));
}

/** True when the look started from is plain grey itself: then "Original" and "Grey" are one choice. */
export const startsGrey = (base: ThemeDoc): boolean => {
  const neutral = derive(base).seeds.colors["neutral"];
  return neutral !== undefined && neutral.chroma === 0 && (neutral.tint ?? 0) === 0;
};

/**
 * What a tone looks like, for its tile: page, inset and solid grey. Only the grey seed and the colours
 * a look fixes go in, so dragging another control does not work out five whole themes each time.
 */
export function toneSwatch(theme: ThemeDoc, base: ThemeDoc, tone: Tone, mode: "light" | "dark"): readonly string[] {
  const from = tone === "original" ? base : theme;
  const neutral = tone === "original" ? seedOf(base, NEUTRAL) : toneSeed(tone, theme);
  const fixed = tone === "original" ? /^color\.(neutral|bg)/ : /^color\.bg\./;
  const small: ThemeDoc = {
    schemaVersion: 1,
    name: "tone",
    seeds: { colors: { ...(tone === "original" ? { ...(seedOf(theme, ["colors", "brand"]) === undefined ? {} : { brand: seedOf(theme, ["colors", "brand"]) }) } : {}), ...(neutral === undefined ? {} : { neutral }) } },
    overrides: Object.fromEntries(overriddenTokens(from).filter((path) => fixed.test(path)).map((path) => [path, overrideOf(from, path)])),
  };
  const { set } = derive(small);
  return ["color.bg.canvas", "color.bg.inset", "color.neutral.9"].map((path) => hexOf(set, path, mode));
}

// Corners, text, spacing, light or dark -------------------------------------------------------------

/** Sets the radius every other corner follows, and lets go of the corners a look fixes on its own. */
export function setCorners(theme: ThemeDoc, px: number): ThemeDoc {
  return setSeed(withoutOverrides(theme, isCorner), ["radius"], px);
}
const isCorner = (path: string) => path.startsWith("radius.");
const withoutOverrides = (theme: ThemeDoc, test: (path: string) => boolean) => overriddenTokens(theme).filter(test).reduce((next, path) => setOverride(next, path, undefined), theme);

export const setTextSize = (theme: ThemeDoc, px: number): ThemeDoc => setSeed(theme, ["fontSize"], px);

export type FontChoice = "system" | "inter" | "code";
const FONTS: Record<Exclude<FontChoice, "system">, readonly string[]> = {
  inter: ["Inter", "ui-sans-serif", "system-ui", "sans-serif"],
  code: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "Menlo", "monospace"],
};
export const setFont = (theme: ThemeDoc, font: FontChoice): ThemeDoc => setOverride(theme, "font.sans", font === "system" ? undefined : [...FONTS[font]]);
export function fontOf(theme: ThemeDoc): FontChoice | undefined {
  const own = overrideOf(theme, "font.sans");
  if (own === undefined) return "system";
  const first = Array.isArray(own) ? own[0] : undefined;
  return first === "Inter" ? "inter" : first === "JetBrains Mono" ? "code" : undefined;
}

export const setSpacing = (theme: ThemeDoc, spacing: "comfortable" | "compact"): ThemeDoc => setSeed(theme, ["density"], spacing);
export const setScheme = (theme: ThemeDoc, scheme: "light" | "dark"): ThemeDoc => setSeed(theme, ["colorScheme"], scheme);

// Reset of one control ------------------------------------------------------------------------------

export type Control = "main" | "tone" | "corners" | "size" | "font" | "spacing" | "scheme";
const PARTS: Record<Control, { seed?: readonly string[]; overrides?: (path: string) => boolean }> = {
  main: { seed: ["colors", "brand"], overrides: (path) => /^color\.brand(-dark)?\./.test(path) },
  tone: { seed: NEUTRAL, overrides: (path) => /^color\.neutral(-dark)?\./.test(path) },
  corners: { seed: ["radius"], overrides: isCorner },
  size: { seed: ["fontSize"] },
  font: { overrides: (path) => path === "font.sans" },
  spacing: { seed: ["density"] },
  scheme: { seed: ["colorScheme"] },
};

/** Puts one control back to what the theme started from. */
export function resetControl(theme: ThemeDoc, base: ThemeDoc, control: Control): ThemeDoc {
  const { seed, overrides } = PARTS[control];
  let next = seed ? setSeed(theme, seed, structuredClone(seedOf(base, seed))) : theme;
  if (overrides) {
    next = withoutOverrides(next, overrides);
    for (const path of overriddenTokens(base).filter(overrides)) next = setOverride(next, path, structuredClone(getIn(base, ["overrides", path])));
  }
  return next;
}

/** True when a control shows something else than the theme started from. */
export function controlChanged(theme: ThemeDoc, base: ThemeDoc, control: Control): boolean {
  const [now, was] = [derive(theme).seeds, derive(base).seeds];
  if (control === "corners") return now.radius !== was.radius || !sameValue(overriddenTokens(theme).filter(isCorner), overriddenTokens(base).filter(isCorner));
  if (control === "size") return now.fontSize !== was.fontSize;
  if (control === "font") return !sameValue(overrideOf(theme, "font.sans") ?? null, overrideOf(base, "font.sans") ?? null);
  if (control === "spacing") return spacingOf(theme) !== spacingOf(base);
  if (control === "scheme") return schemeOf(theme) !== schemeOf(base);
  const { seed } = PARTS[control];
  return !sameValue(seedOf(theme, seed!) ?? null, seedOf(base, seed!) ?? null);
}

// The ten colours of Advanced ---------------------------------------------------------------------------

/** Changes the hue, chroma or tint of one ramp; the rest of its seed stays. */
export function setRamp(theme: ThemeDoc, ramp: string, change: { readonly hue?: number; readonly chroma?: number; readonly tint?: number }): ThemeDoc {
  return settle(Object.entries(change).reduce((now, [key, value]) => setSeed(now, ["colors", ramp, key], value), theme));
}

/** Puts one ramp back to what the theme started from, with the steps its look fixes. */
export function resetRamp(theme: ThemeDoc, base: ThemeDoc, ramp: string): ThemeDoc {
  const mine = (path: string) => path.startsWith(`color.${ramp}.`) || path.startsWith(`color.${ramp}-dark.`);
  const next = withoutOverrides(setSeed(theme, ["colors", ramp], structuredClone(seedOf(base, ["colors", ramp]))), mine);
  return overriddenTokens(base).filter(mine).reduce((now, path) => setOverride(now, path, structuredClone(overrideOf(base, path))), next);
}
