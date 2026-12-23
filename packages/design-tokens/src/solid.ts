/**
 * The exact main colour (`seeds.colors.brand.solid`) that cannot stay on buttons: neither white nor
 * dark text reads on it at rest, hovered and pressed (a mid grey such as #808080). The ramp takes the
 * closest lightness that works; this reports it, with the fix that writes that colour in the theme.
 */
import { type Ramp, type RampSeed, oklchToHex, settle } from "./color/index.js";
import type { Diagnostic } from "./model.js";

export const SOLID_RULE = "solid-moved";

export function solidDiagnostics(seed: RampSeed | undefined, ramps: ReadonlyMap<string, Ramp>, overrides: Readonly<Record<string, unknown>>): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const [scheme, group] of [["light", "brand"], ["dark", "brand-dark"]] as const) {
    const asked = seed?.solid?.[scheme];
    const step = ramps.get(group)?.steps[8];
    // An override of the step is the colour people see, whatever the seed gives.
    if (!seed || asked === undefined || !step?.solved || `color.${group}.9` in overrides) continue;
    const from = oklchToHex(settle({ l: asked, c: seed.chroma, h: seed.hue }));
    diagnostics.push({
      severity: "warning",
      rule: SOLID_RULE,
      token: `color.${group}.9`,
      mode: { theme: scheme },
      message: `brand: ${from} cannot stay on buttons in ${scheme}: neither white nor dark text reads on it at rest, hovered and pressed; ${step.hex} is used, the closest one that passes`,
      measured: asked,
      required: step.color.l,
      fix: {
        summary: `Set seeds.colors.brand.solid.${scheme} to ${step.color.l} (${step.hex}), the closest lightness that passes.`,
        seeds: { colors: { brand: { solid: { [scheme]: step.color.l } } } },
      },
    });
  }
  return diagnostics;
}
