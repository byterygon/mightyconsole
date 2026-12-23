import { createContext, useCallback, useContext, useRef, useState, type Ref } from "react";

/**
 * The theme and density attributes a popup needs to look like the control that opened it.
 *
 * Popups (Select, Combobox, menus) render in a portal at the end of `<body>`, outside the element
 * that sets `data-theme` or `data-density`. When those attributes sit on `<html>` nothing is lost;
 * when a page scopes them to a region (a dark panel, a compact grid, the gallery's four modes),
 * the popup would fall back to the page defaults. Spreading this on the popup's positioner sets
 * the same attributes there, so the token variables resolve as they do at the trigger.
 */
export interface ThemeScope {
  "data-theme"?: string;
  "data-density"?: string;
}

/** The theme (`data-theme`, or a `.dark` / `.light` class) and density in force at `element`. */
export function themeScopeOf(element: Element | null): ThemeScope {
  const scope: ThemeScope = {};
  if (!element) return scope;
  const theme = element.closest("[data-theme], .dark, .light");
  if (theme) scope["data-theme"] = theme.getAttribute("data-theme") ?? (theme.classList.contains("dark") ? "dark" : "light");
  const density = element.closest("[data-density]")?.getAttribute("data-density");
  if (density) scope["data-density"] = density;
  return scope;
}

/**
 * A length token's value in px at `element` (`--by-space-inline-xs` is 2 px compact, 4 px
 * comfortable), for Base UI props that take numbers such as a positioner's `sideOffset`.
 * Returns `fallback` when the variable is unset or not in px.
 */
export function tokenPx(element: Element | null, cssVar: `--by-${string}`, fallback: number): number {
  if (!element) return fallback;
  const value = Number.parseFloat(getComputedStyle(element).getPropertyValue(cssVar));
  return Number.isFinite(value) ? value : fallback;
}

/**
 * Keeps every popup below it inside one element instead of `<body>`: a preview of a whole interface
 * (a block in the Theme Studio or on the component site) whose menus, sheets and dialogs must stay
 * in the preview's box, scale and theme. `<PopupContainer value={element}>`; pass null while the
 * element is not mounted yet. The element needs `contain: layout` (`contain-layout`) or a transform,
 * so that the fixed layers of a dialog measure themselves against it. Popups inside a container do
 * not lock or hide the page around it, so the caller makes what a dialog covers `inert`. The one
 * exception is ContextMenu, which Base UI always makes modal while it is open.
 */
export const PopupContainer = createContext<HTMLElement | null | undefined>(undefined);

/** The element popups are kept in, for a portal's `container`; undefined means `<body>`. */
export const usePopupContainer = () => useContext(PopupContainer);

/** Inside a container a Select or a menu leaves the page around it scrolling; elsewhere nothing changes. */
export const useContainedModal = (): { modal?: false } => (usePopupContainer() === undefined ? {} : { modal: false });

const same = (a: ThemeScope, b: ThemeScope) => a["data-theme"] === b["data-theme"] && a["data-density"] === b["data-density"];

/**
 * Tracks the theme scope of an anchor element. Put `ref` on the trigger (it also sets
 * `forwardedRef`), spread `scope` on the popup's positioner, and call `refresh` when the popup
 * opens so a theme switched since mount is picked up. `anchor` holds the trigger element.
 */
export function useThemeScope<T extends Element>(forwardedRef?: Ref<T>) {
  const anchor = useRef<T | null>(null);
  const [scope, setScope] = useState<ThemeScope>({});
  // A popup kept in a container is inside its theme already; repeating data-theme there would put
  // the default theme's values back over a theme that is set on the container alone.
  const contained = usePopupContainer() !== undefined;
  const refresh = useCallback(() => {
    setScope((previous) => {
      const next = contained ? {} : themeScopeOf(anchor.current);
      return same(previous, next) ? previous : next;
    });
  }, [contained]);
  const ref = useCallback(
    (element: T | null) => {
      anchor.current = element;
      if (typeof forwardedRef === "function") forwardedRef(element);
      else if (forwardedRef) forwardedRef.current = element;
      if (element) refresh();
    },
    [forwardedRef, refresh],
  );
  return { ref, anchor, scope, refresh };
}

/**
 * One ref callback that sets both refs: a trigger needs a popup root's theme-scope ref (from
 * context) and the caller's own `ref`.
 */
export function useMergedRef<T>(own: (element: T | null) => void, other: Ref<T> | undefined) {
  return useCallback(
    (element: T | null) => {
      own(element);
      if (typeof other === "function") other(element);
      else if (other) other.current = element;
    },
    [own, other],
  );
}
