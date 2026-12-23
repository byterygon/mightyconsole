/**
 * A main colour people may take for the red of Delete (docs/design/guidelines.md §2.1). It is a fact
 * for a person choosing colours, never a diagnostic: such a theme is valid and exports as any other.
 */
import type { ColorValue, TokenSet } from "./model.js";
import { defaultContext, resolve } from "./resolve.js";
import { colorToOklch } from "./values.js";

/**
 * How far apart (OKLab distance, 0 to about 1) the two buttons may look and still count as close.
 * Chosen by eye with the Theme Studio mockup (TSK-339): dark reds such as #8b0000 stay outside it.
 */
const CLOSE = 0.065;

/** True when the main button is close to the Delete button in light or in dark. */
export function mainNearDanger(set: TokenSet): boolean {
  const lab = (path: string, theme: string) => {
    const found = resolve(set, path, { ...defaultContext(set), theme });
    if (!found.ok) return undefined;
    const { l, c, h } = colorToOklch(found.value as ColorValue);
    const hue = (h * Math.PI) / 180;
    return [l, c * Math.cos(hue), c * Math.sin(hue)] as const;
  };
  return ["light", "dark"].some((theme) => {
    const [main, danger] = [lab("color.accent.bg", theme), lab("color.status.danger.solid", theme)];
    return main !== undefined && danger !== undefined && Math.hypot(...main.map((value, i) => value - danger[i]!)) < CLOSE;
  });
}
