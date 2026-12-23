// The themes this browser keeps ("My themes" on the start screen). One storage entry holds them all,
// as versioned JSON:
//
//   localStorage["byterygon.theme-studio.library"] =
//     {"version":1,"themes":[{"savedAt":"2026-11-16T10:00:00.000Z","theme":{...theme file...},
//       "label":"Shop green","start":{"preset":"default"}}]}
//
// Each `theme` is a theme file, read through the engine's `readThemeFile` (a newer schemaVersion
// keeps what this version knows), so a kept theme is always one `by-tokens` can read. Its name is its
// key. `label` (the name as typed) and `start` (what Reset goes back to: a look, or the file as it was
// opened) are optional and came with TSK-340; an entry without them, from an older Studio, still
// opens, and an older Studio ignores them. Storage may be missing or throw (private windows, some
// file:// setups); reading then gives an empty list and writing reports failure, and the Studio says
// so instead of pretending to have kept anything.
import { type Diagnostic, readThemeFile } from "@byterygon/design-tokens";
import { labelOf } from "./names.ts";
import type { StorageLike } from "./persist.ts";
import type { ThemeDoc } from "./theme-edit.ts";

export const LIBRARY_KEY = "byterygon.theme-studio.library";
/** Version of the stored JSON; a newer one is read leniently, with a warning. */
export const LIBRARY_VERSION = 1;

export interface SavedTheme {
  readonly theme: ThemeDoc;
  /** ISO 8601. */
  readonly savedAt: string;
  /** The name as typed; without it the theme's own name is shown. */
  readonly label?: string;
  /** What Reset goes back to: a built-in look, or a theme with its label. */
  readonly start?: { readonly preset: string } | { readonly label: string; readonly theme: ThemeDoc };
}

export interface Library {
  /** Newest first. */
  readonly themes: readonly SavedTheme[];
  readonly diagnostics: readonly Diagnostic[];
  /** False when there is no usable storage: nothing can be saved. */
  readonly available: boolean;
}

/** Where the text of a list this version cannot read whole is copied before a new one is written: this, then `.2`, `.3`. */
export const LIBRARY_BACKUP_KEY = `${LIBRARY_KEY}.backup`;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export const themeName = (theme: ThemeDoc): string => (typeof theme["name"] === "string" ? theme["name"] : "");

function problem(message: string): Diagnostic {
  return { severity: "warning", rule: "library-unreadable", message, fix: { summary: "Changing a theme writes a new list." } };
}

function readStart(value: unknown): SavedTheme["start"] {
  if (!isObject(value)) return undefined;
  if (typeof value["preset"] === "string") return { preset: value["preset"] };
  if (typeof value["label"] === "string" && isObject(value["theme"])) return { label: value["label"], theme: readThemeFile(value["theme"]).theme as ThemeDoc };
  return undefined;
}

export function readLibrary(storage: StorageLike | undefined): Library {
  if (!storage) return { themes: [], diagnostics: [], available: false };
  let text: string | null;
  try {
    text = storage.getItem(LIBRARY_KEY);
  } catch {
    return { themes: [], diagnostics: [], available: false };
  }
  if (text === null) return { themes: [], diagnostics: [], available: true };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { themes: [], diagnostics: [problem("the saved themes are not valid JSON and were not read")], available: true };
  }
  if (!isObject(parsed) || typeof parsed["version"] !== "number" || !Array.isArray(parsed["themes"])) {
    return { themes: [], diagnostics: [problem("the saved themes are not in a known format and were not read")], available: true };
  }
  const diagnostics: Diagnostic[] = [];
  if (parsed["version"] > LIBRARY_VERSION) {
    diagnostics.push({ severity: "warning", rule: "library-newer-version", measured: parsed["version"], required: LIBRARY_VERSION, message: `the saved themes were written by a newer Studio (version ${parsed["version"]}); what this version knows is shown` });
  }
  const themes: SavedTheme[] = [];
  for (const entry of parsed["themes"]) {
    if (!isObject(entry) || !isObject(entry["theme"])) continue;
    const read = readThemeFile(entry["theme"]);
    const theme = read.theme as ThemeDoc;
    if (!isObject(theme) || themeName(theme) === "" || themes.some((t) => themeName(t.theme) === themeName(theme))) continue;
    diagnostics.push(...read.diagnostics.map((d) => ({ ...d, message: `saved theme ${themeName(theme)}: ${d.message}` })));
    const start = readStart(entry["start"]);
    themes.push({ theme, savedAt: typeof entry["savedAt"] === "string" ? entry["savedAt"] : "", ...(typeof entry["label"] === "string" && entry["label"].trim() ? { label: entry["label"] } : {}), ...(start ? { start } : {}) });
  }
  return { themes, diagnostics, available: true };
}

/** False when writing a new list would lose something of the stored one: it is damaged, or from a newer Studio. */
function readsWhole(text: string, storage: StorageLike): boolean {
  const { themes, diagnostics } = readLibrary(storage);
  return diagnostics.length === 0 && themes.length === (JSON.parse(text) as { themes: unknown[] }).themes.length;
}

/** Copies the stored list to a key of its own, never over an earlier copy. Throws when storage refuses. */
function backUp(text: string, storage: StorageLike): void {
  for (let n = 1; ; n += 1) {
    const key = n === 1 ? LIBRARY_BACKUP_KEY : `${LIBRARY_BACKUP_KEY}.${n}`;
    const there = storage.getItem(key);
    if (there === text) return;
    if (there === null) return storage.setItem(key, text);
  }
}

/** Writes the list; false when storage is missing, full or refuses. A list that cannot be read whole is copied first. */
export function writeLibrary(themes: readonly SavedTheme[], storage: StorageLike | undefined): boolean {
  if (!storage) return false;
  try {
    const text = storage.getItem(LIBRARY_KEY);
    if (text !== null && !readsWhole(text, storage)) backUp(text, storage);
    storage.setItem(LIBRARY_KEY, JSON.stringify({ version: LIBRARY_VERSION, themes }));
    return true;
  } catch {
    return false;
  }
}

/** What a kept theme is called. */
export const savedLabel = ({ theme, label }: SavedTheme): string => label ?? labelOf(themeName(theme));

/** The list with `entry` first, replacing the one kept under its name. */
export function withSaved(themes: readonly SavedTheme[], entry: Omit<SavedTheme, "savedAt">, now: Date = new Date()): SavedTheme[] {
  const name = themeName(entry.theme);
  return [{ ...structuredClone(entry), savedAt: now.toISOString() }, ...themes.filter((t) => themeName(t.theme) !== name)];
}

/** The list without the theme named `name`. */
export function withoutSaved(themes: readonly SavedTheme[], name: string): SavedTheme[] {
  return themes.filter((t) => themeName(t.theme) !== name);
}
