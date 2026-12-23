// Light or dark, and the spacing, a theme opens in: its own seeds.
import type { ThemeDoc } from "./theme-edit.ts";

export interface View {
  readonly mode: "light" | "dark";
  readonly density: "comfortable" | "compact";
}

const seed = (theme: ThemeDoc, key: string) => (theme["seeds"] as Record<string, unknown> | undefined)?.[key];
export const schemeOf = (theme: ThemeDoc): View["mode"] => (seed(theme, "colorScheme") === "dark" ? "dark" : "light");
export const spacingOf = (theme: ThemeDoc): View["density"] => (seed(theme, "density") === "compact" ? "compact" : "comfortable");

/** The view a theme opens in. */
export const viewOf = (theme: ThemeDoc): View => ({ mode: schemeOf(theme), density: spacingOf(theme) });
