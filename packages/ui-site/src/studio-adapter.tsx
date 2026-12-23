// The one place the site touches the Theme Studio's source: the Studio itself, embedded, and the few
// functions about its themes and links that the other parts of the site use.
import { decodeState } from "@byterygon/design-tokens";
import { labelOf, slugOf } from "@byterygon/theme-studio/src/state/names.ts";
import { readLibrary, savedLabel, themeName } from "@byterygon/theme-studio/src/state/library.ts";
import { safeStorage, stateHash } from "@byterygon/theme-studio/src/state/persist.ts";
import type { ThemeDoc } from "@byterygon/theme-studio/src/state/theme-edit.ts";
import { type View, viewOf } from "@byterygon/theme-studio/src/state/view.ts";
import type { StudioState } from "@byterygon/theme-studio/src/studio.tsx";

export { PRESETS, type Preset, presetTheme } from "@byterygon/theme-studio/src/state/presets.ts";
export { Studio } from "@byterygon/theme-studio/src/studio.tsx";
export type { StudioState, ThemeDoc, View };
export { safeStorage, stateHash };

/** The themes kept in the Studio, newest first. */
export const savedThemes = (): { name: string; theme: ThemeDoc }[] => readLibrary(safeStorage()).themes.map((saved) => ({ name: savedLabel(saved), theme: saved.theme }));

/** A theme's name as a person typed it when this browser kept that, else as its file's name reads. */
export function themeLabel(theme: ThemeDoc): string {
  const name = themeName(theme);
  const typed = readLibrary(safeStorage()).themes.find((saved) => themeName(saved.theme) === name)?.label;
  return typed !== undefined && slugOf(typed) === name ? typed : labelOf(name);
}

/** True for the hash of a Studio share link (`#by=1&theme=…`). */
export const isShareLink = (hash: string) => /^#(?:.*&)?by=/.test(hash);

/** The theme of a share link or of the site's own stored state; undefined when it cannot be read. */
export async function readShareLink(hash: string): Promise<StudioState | undefined> {
  const { ok, state } = await decodeState(hash);
  if (!ok || !state) return undefined;
  const own = viewOf(state.theme);
  return { theme: state.theme, view: { mode: state.mode ?? own.mode, density: state.density ?? own.density } };
}
