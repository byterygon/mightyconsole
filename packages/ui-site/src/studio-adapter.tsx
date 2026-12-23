// The one place the site touches the Theme Studio's source. TSK-340 rebuilds that package; when it
// lands, only this file changes. What it should need from the new Studio is three props:
//
//   embedded        no page of its own: it fills its parent, leaves <html>, the address bar and the
//                   document title alone, and keeps its own controls in the look of the site
//   theme           the theme (and its light or dark, and density) to show; a new value replaces it
//   onThemeChange   called with every edit, so that the other parts of the site show it at once
//
// Today's Studio has none of them. It takes the state it opens with (`initial`) and a function that
// receives its share link after every edit (`save`), so that is what this file uses: the link is
// read back into the theme. It writes its CSS and its mode to the whole page; both are put back
// when a person leaves.
import { decodeState } from "@byterygon/design-tokens";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { App as StudioApp, THEME_STYLE_ATTRIBUTE } from "@byterygon/theme-studio/src/app.tsx";
import { readLibrary, themeName } from "@byterygon/theme-studio/src/state/library.ts";
import { type View, safeStorage, stateHash } from "@byterygon/theme-studio/src/state/persist.ts";
import type { ThemeDoc } from "@byterygon/theme-studio/src/state/theme-edit.ts";

export { PRESETS, type Preset, presetTheme } from "@byterygon/theme-studio/src/state/presets.ts";
export type { ThemeDoc, View };
export { safeStorage, stateHash };

export interface StudioState {
  readonly theme: ThemeDoc;
  readonly view: View;
}

/** The themes a person saved in the Studio, newest first. */
export const savedThemes = (): { name: string; theme: ThemeDoc }[] => readLibrary(safeStorage()).themes.map(({ theme }) => ({ name: themeName(theme), theme }));

/** True for the hash of a Studio share link (`#by=1&theme=…`). */
export const isShareLink = (hash: string) => /^#(?:.*&)?by=/.test(hash);

/** The theme of a share link or of the site's own stored state; undefined when it cannot be read. */
export async function readShareLink(hash: string): Promise<StudioState | undefined> {
  const { ok, state } = await decodeState(hash);
  if (!ok || !state) return undefined;
  const seeds = (state.theme["seeds"] ?? {}) as { colorScheme?: string; density?: string };
  return { theme: state.theme, view: { mode: state.mode ?? (seeds.colorScheme === "dark" ? "dark" : "light"), density: state.density ?? (seeds.density === "compact" ? "compact" : "comfortable") } };
}

export interface StudioProps extends StudioState {
  /** Every edit, a moment after it is made. */
  readonly onThemeChange: (state: StudioState) => void;
}

const print = ({ theme, view }: StudioState) => JSON.stringify([theme, view.mode, view.density]);

export function Studio({ theme, view, onThemeChange }: StudioProps) {
  // What the Studio shows, as far as the site knows. A theme from elsewhere (the header's menu, a
  // share link) is not that, so the Studio starts again with it.
  const shown = useRef(print({ theme, view }));
  const [opened, setOpened] = useState({ count: 0, theme, view });
  const report = useRef(onThemeChange);
  report.current = onThemeChange;
  useEffect(() => {
    if (print({ theme, view }) === shown.current) return;
    shown.current = print({ theme, view });
    setOpened(({ count }) => ({ count: count + 1, theme, view }));
  }, [theme, view]);
  const active = useRef(true);
  const save = useCallback((hash: string) => {
    void readShareLink(hash).then((state) => {
      if (!state || !active.current || print(state) === shown.current) return;
      shown.current = print(state);
      report.current(state);
    });
  }, []);
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      document.head.querySelector(`style[${THEME_STYLE_ATTRIBUTE}]`)?.remove();
    };
  }, []);
  return <StudioApp key={opened.count} initial={{ theme: opened.theme, view: opened.view, source: "default", diagnostics: [] }} save={save} />;
}
