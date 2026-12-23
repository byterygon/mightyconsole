// The one chosen theme and how it reaches the page. The site's frame keeps the default look; only a
// stage (an example, a block, a drawn rule) and the popups that leave it take the chosen theme.
import { generateTokens } from "@byterygon/design-tokens";
import { renderTokensCss } from "@byterygon/design-tokens/build";
import { PRESETS, type ThemeDoc, presetTheme } from "./studio-adapter.tsx";

export type Mode = "light" | "dark";
export type Density = "comfortable" | "compact";

export interface ChosenTheme {
  /** A preset's name, or null for a theme a person made or changed. */
  readonly preset: string | null;
  /** What the header shows. */
  readonly name: string;
  readonly theme: ThemeDoc;
}

export const presetChoice = (name: string): ChosenTheme => {
  const preset = PRESETS.find((item) => item.name === name) ?? PRESETS[0]!;
  return { preset: preset.name, name: preset.label, theme: presetTheme(preset) };
};

const fingerprint = (theme: ThemeDoc) => JSON.stringify(theme);
const presetPrints = new Map(PRESETS.map((preset) => [fingerprint(presetTheme(preset)), preset.name]));

/** A theme as the site shows it: a preset by its label, a changed one by its own name. */
export function choiceOf(theme: ThemeDoc): ChosenTheme {
  const preset = presetPrints.get(fingerprint(theme));
  if (preset !== undefined) return presetChoice(preset);
  const name = typeof theme["name"] === "string" && theme["name"].trim() ? theme["name"] : "Unnamed theme";
  const from = PRESETS.find((item) => item.name === name);
  return { preset: null, name: from ? `${from.label}, changed` : name, theme };
}

const seeds = (theme: ThemeDoc) => (theme["seeds"] ?? {}) as { colorScheme?: string; density?: string };
export const opensDark = (theme: ThemeDoc) => seeds(theme).colorScheme === "dark";
export const densityOf = (theme: ThemeDoc): Density => (seeds(theme).density === "compact" ? "compact" : "comfortable");

/** The variables of a theme for the whole page: `:root` and `[data-theme]`. */
export const pageCss = (theme: ThemeDoc): string => renderTokensCss(generateTokens(theme).set, "Byterygon UI site");

/**
 * The variables of a theme on the elements `scope` matches, by their own `data-theme` and
 * `data-density` alone: a light stage inside the dark frame stays light, so the selectors that look
 * at an ancestor are left out. The attribute is written twice to win over the page's own rules.
 */
export function scopedCss(theme: ThemeDoc, attribute: string): string {
  const scope = `[${attribute}]`;
  const css = renderTokensCss(generateTokens(theme).set, "Byterygon UI site", { scope });
  return css.replace(/^[^\s/@}][^{}]*(?=\{)/gm, (selectors) => {
    const own = selectors
      .split(",")
      .map((selector) => selector.trim())
      .filter((selector) => !selector.endsWith(` ${scope}`));
    return `${own.map((selector) => scope + selector).join(",\n")} `;
  });
}

/** The colour of a theme's main button, for the dot beside its name. */
const mains = new Map<string, string>();
export function mainColour(theme: ThemeDoc): string {
  const key = fingerprint(theme);
  let css = mains.get(key);
  if (css === undefined) {
    css = accentOf(theme);
    if (mains.size > 60) mains.clear();
    mains.set(key, css);
  }
  return css;
}
function accentOf(theme: ThemeDoc): string {
  const text = pageCss(theme);
  const variables = new Map<string, string>();
  const dark = opensDark(theme);
  // In the order of the file: the later block of the mode the theme opens in wins.
  for (const [, selectors = "", body = ""] of text.matchAll(/^([^\s/@}][^{}]*)\{([^}]*)\}/gm)) {
    if (!selectors.includes(":root") && !(dark && selectors.includes('"dark"'))) continue;
    for (const [, name = "", value = ""] of body.matchAll(/(--by-[\w-]+):\s*([^;]+);/g)) variables.set(name, value);
  }
  let value = variables.get("--by-color-accent-bg") ?? "";
  for (let hops = 0; hops < 10; hops += 1) {
    const alias = /^var\((--by-[\w-]+)\)$/.exec(value.trim())?.[1];
    if (alias === undefined) break;
    value = variables.get(alias) ?? "";
  }
  return value;
}
