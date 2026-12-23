/**
 * Overrides that pin a preset's own brand or neutral colours. A primitive holds a literal, never an
 * alias, so a copy of the preset keeps them when its seeds change: a theme copied from Aurora with a
 * new brand hue would keep a violet accent. `pinDiagnostics` reports each one the seeds have moved
 * away from, with the fix that makes it follow them. Pure; runs in the browser.
 */
import { type ContrastThresholds, type Ramp, type RampSeed, formatOklch, generateRamp, oklchToHex, parseColor, settle } from "./color/index.js";
import type { Diagnostic } from "./model.js";
import { presetLabel } from "./presets.js";
import { isPlainObject } from "./util.js";

export const PIN_RULE = "override-pins-preset";

export interface PresetPins {
  readonly preset: string;
  readonly ramp: "brand" | "neutral";
  /** The preset's own seed, for pins that only fit it: following another seed drops them. */
  readonly seed?: RampSeed;
  readonly overrides: Readonly<Record<string, string>>;
}

/**
 * Every literal a preset in `themes/` puts on a ramp step (a test keeps the two equal). Two kinds:
 *
 * - with `seed` (brand): a solid more vivid than the seed gives. The ramp solves its own solid, so
 *   following a new seed means dropping the pin.
 * - without (neutral): a lightness a contrast pair needs and the ramp alone does not give. Following
 *   a new seed keeps that lightness and takes the seed's hue and chroma.
 */
export const PRESET_PINS: readonly PresetPins[] = [
  {
    preset: "aurora",
    ramp: "brand",
    seed: { hue: 282.5, chroma: 0.165, solid: { light: 0.5656 } },
    overrides: {
      "color.brand.9": "oklch(0.5656 0.2474 282.5)",
      "color.brand.10": "oklch(0.5206 0.2474 282.5)",
      "color.brand.11": "oklch(0.46 0.2103 282.5)",
      "color.brand-dark.9": "oklch(0.5656 0.2474 282.5)",
      "color.brand-dark.10": "oklch(0.5206 0.2474 282.5)",
    },
  },
  { preset: "aurora", ramp: "neutral", overrides: { "color.neutral-dark.10": "oklch(0.7825 0.0108 275)" } },
  { preset: "high-contrast", ramp: "neutral", overrides: { "color.neutral.11": "oklch(0.3875 0 0)", "color.neutral-dark.11": "oklch(0.8975 0 0)" } },
];

/**
 * One warning per ramp whose pins the theme still has although its seed now gives other colours.
 * `ramps` are the theme's generated ramps by token group (`brand`, `brand-dark`), before overrides.
 */
export function pinDiagnostics(overrides: Readonly<Record<string, unknown>>, ramps: ReadonlyMap<string, Ramp>, thresholds: ContrastThresholds): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const { preset, ramp, seed, overrides: pins } of PRESET_PINS) {
    const follow: Record<string, string | null> = {};
    for (const [path, pin] of Object.entries(pins)) {
      const given = overrides[path];
      const [, group = "", step] = path.split(".");
      const generated = ramps.get(group);
      if (typeof given !== "string" || !generated) continue;
      const index = Number(step) - 1;
      if (seed) {
        if (given !== pin) continue;
        // Only the seed's own effect counts: the preset's ramp under this theme's neutral and contrast level.
        const reference = ramps.get(group.replace(ramp, "neutral"));
        const before = generateRamp(seed, generated.scheme, { thresholds, ...(reference ? { reference } : {}) });
        if (before.steps[index]!.hex !== generated.steps[index]!.hex) follow[path] = null;
      } else {
        // The lightness is what names the pin, so a step that follows one seed is checked again at the next.
        const own = parseColor(given);
        const l = parseColor(pin)!.l;
        if (own?.l !== l) continue;
        const moved = settle({ ...generated.steps[index]!.color, l });
        if (oklchToHex(own) !== oklchToHex(moved)) follow[path] = formatOklch(moved);
      }
    }
    const paths = Object.keys(follow);
    if (paths.length === 0) continue;
    // The solid lightness goes with the pins, whatever field of the seed changed: it was chosen for the
    // preset's hue, and at some others neither white nor ink passes on it.
    const dropSolid = seed?.solid !== undefined && JSON.stringify(ramps.get(ramp)!.seed.solid) === JSON.stringify(seed.solid);
    const label = presetLabel(preset);
    diagnostics.push({
      severity: "warning",
      rule: PIN_RULE,
      token: paths[0]!,
      message: `overrides still hold the ${label} preset's ${ramp} colour, not what seeds.colors.${ramp} gives now: ${paths.join(", ")}`,
      fix: {
        summary: `${seed ? `Let seeds.colors.${ramp} drive these steps: removes the overrides${dropSolid ? ` and the solid lightness chosen for ${label}` : ""}.` : `Take the hue and chroma of seeds.colors.${ramp} at the same lightness.`} Or leave them, to keep the preset's colour.`,
        overrides: follow,
        ...(dropSolid ? { seeds: { colors: { [ramp]: { solid: null } } } } : {}),
      },
    });
  }
  return diagnostics;
}

/**
 * The pressed button the default and Aurora presets choose for white text in dark: the light ramp's
 * step 11, a dark text step. Dark ink never reads on it (it is solved to 4.5:1 on white), so when the
 * theme's brand is a light colour the engine's own pressed colour takes its place. Any other value of
 * the token is the theme's, and stays.
 */
const WHITE_TEXT_PRESS = { path: "color.accent.bg-active", dark: "{color.brand.11}" };

/** The override without the preset's press for white text when the dark brand takes ink; undefined when nothing is left. */
export function withoutWhiteTextPress(path: string, input: unknown, ramps: ReadonlyMap<string, Ramp>): unknown {
  if (path !== WHITE_TEXT_PRESS.path || !isPlainObject(input) || input["dark"] !== WHITE_TEXT_PRESS.dark) return input;
  if (!ramps.get("brand-dark")?.solidActive) return input;
  const { dark: _dark, ...rest } = input;
  return Object.keys(rest).length > 0 ? rest : undefined;
}
