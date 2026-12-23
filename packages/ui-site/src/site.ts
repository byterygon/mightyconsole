// What the parts of the site share: the address, the chosen theme, and what a page remembers while a
// person looks at another one.
import { createContext, useContext, useSyncExternalStore } from "react";
import type { ExampleKind } from "./data.ts";
import type { ChosenTheme, Density, Mode } from "./theme.ts";

export interface SiteState {
  readonly path: string;
  readonly chosen: ChosenTheme;
  /** Light or dark, and spacing, of every stage. */
  readonly mode: Mode;
  readonly density: Density;
  /** Light or dark of the site's own frame. */
  readonly chrome: Mode;
  readonly example: ExampleKind;
  readonly blockWidth: number;
  readonly longNames: boolean;
  readonly group: string;
  readonly query: string;
}

export interface Site extends SiteState {
  readonly set: (change: Partial<SiteState>) => void;
  readonly openSearch: () => void;
  readonly toast: (title: string) => void;
}

export const SiteContext = createContext<Site | null>(null);
export function useSite(): Site {
  const site = useContext(SiteContext);
  if (!site) throw new Error("useSite outside the site");
  return site;
}

const subscribe = (changed: () => void) => {
  window.addEventListener("hashchange", changed);
  return () => window.removeEventListener("hashchange", changed);
};
/** The hash as the address bar has it: `#/components/button`. */
export const useHash = () => useSyncExternalStore(subscribe, () => location.hash);

export const pathOf = (hash: string) => (hash.startsWith("#/") ? hash.slice(1) : "/");

/** Goes to another address without a history entry (`location.replace` would, for a file, reload in some browsers). */
export function replacePath(path: string) {
  history.replaceState(null, "", `#${path}`);
  window.dispatchEvent(new HashChangeEvent("hashchange"));
}
