// Where the Studio keeps its state: the URL hash (so a state is addressable and survives a reload)
// and browser storage (so closing the tab and opening the Studio again, even from file://, comes
// back to the same theme). Both hold the same string: the versioned hash of
// @byterygon/design-tokens (`#by=1&theme=...&mode=...&density=...`, AGENTS.md "Studio state"),
// encoded and decoded only by its `encodeState` and `decodeState`. Nothing is sent anywhere.
import { type Diagnostic, type StudioState, decodeState, encodeState } from "@byterygon/design-tokens";
import { PRESETS, newTheme } from "./presets.ts";
import type { ThemeDoc } from "./theme-edit.ts";
import { type View, viewOf } from "./view.ts";

export { type View, viewOf };

/** The name a new theme is offered. */
export const NEW_THEME_NAME = "my-theme";

/** The browser-storage key. The value is a Studio hash, so it carries its own version. */
export const STORAGE_KEY = "byterygon.theme-studio.state";

export interface Loaded {
  readonly theme: ThemeDoc;
  readonly view: View;
  /** Where the state came from. */
  readonly source: "hash" | "storage" | "default";
  /** The hash is the last state of this browser (a reload), not a link from somewhere. */
  readonly own?: boolean;
  /** Warnings from reading a newer version, and why a hash or a stored state was not used. */
  readonly diagnostics: readonly Diagnostic[];
}

/** The theme behind the start screen of a first visit: a copy of the first preset (the engine's default). */
export const startingTheme = (): ThemeDoc => newTheme(PRESETS[0]!, NEW_THEME_NAME);

function fromState(state: StudioState): { theme: ThemeDoc; view: View } {
  const theme = state.theme;
  return { theme, view: { mode: state.mode ?? viewOf(theme).mode, density: state.density ?? viewOf(theme).density } };
}

/** Storage that may be missing or throw (privacy modes, quotas, some file:// setups). */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function safeStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * The state to open with: the URL hash when it holds a Studio state, else the last state kept in
 * storage, else a new theme. A hash that does not decode is reported and skipped.
 */
export async function loadState(hash: string, storage: StorageLike | undefined = safeStorage()): Promise<Loaded> {
  const diagnostics: Diagnostic[] = [];
  let stored: string | null = null;
  try {
    stored = storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    stored = null;
  }
  if (/(^|[#&])by=/.test(hash)) {
    const decoded = await decodeState(hash);
    diagnostics.push(...decoded.diagnostics);
    if (decoded.ok) return { ...fromState(decoded.state!), source: "hash", ...(hash === stored ? { own: true } : {}), diagnostics };
  }
  if (stored) {
    const decoded = await decodeState(stored);
    diagnostics.push(...decoded.diagnostics.map((d) => ({ ...d, message: `saved state: ${d.message}` })));
    if (decoded.ok) return { ...fromState(decoded.state!), source: "storage", diagnostics };
  }
  const theme = startingTheme();
  return { theme, view: viewOf(theme), source: "default", diagnostics };
}

/** The hash for a state. */
export const stateHash = (theme: ThemeDoc, view: View) => encodeState({ theme, mode: view.mode, density: view.density });

/** Writes the hash to the address bar (without a history entry) and to storage. */
export function saveState(hash: string, storage: StorageLike | undefined = safeStorage(), history: Pick<History, "replaceState"> | undefined = globalThis.history): void {
  try {
    history?.replaceState(null, "", hash);
  } catch {
    // Some embedders forbid it; storage still keeps the state.
  }
  try {
    storage?.setItem(STORAGE_KEY, hash);
  } catch {
    // Storage full or disabled: the hash still holds the state.
  }
}

/** Forgets the last state: its theme was deleted. The next visit opens the start screen. */
export function clearState(storage: StorageLike | undefined = safeStorage()): void {
  try {
    globalThis.history?.replaceState(null, "", location.pathname + location.search);
  } catch {
    // As in saveState.
  }
  try {
    (storage as Partial<Storage> | undefined)?.removeItem?.(STORAGE_KEY);
  } catch {
    // Nothing was kept either.
  }
}
