// Which language the UI speaks (DOC-26 §3.6): the preference is "system", "en" or "vi", default
// "system", which takes the first of the browser's languages that is Vietnamese or English, else
// English (OQ 3). This browser's choice is kept in localStorage under `mightyconsole.locale`, read
// before the first render (the sign-in page renders before any session or IndexedDB exists); when
// storage is blocked it lives in memory. The account's own choice (`Me.locale`) and Settings →
// Language build on these in batch 2.
import type { i18n as I18n } from "i18next";
import { ensureLanguage, isLanguage, type Language } from "./i18n";

export type LanguagePreference = "system" | Language;

/** Each language's name, always written in that language (DOC-26 §3.6). */
export const LANGUAGE_NAMES: Record<Language, string> = { en: "English", vi: "Tiếng Việt" };

/** The localStorage key of this browser's choice. Absent means "system". */
export const LOCALE_KEY = "mightyconsole.locale";

let inMemory: LanguagePreference = "system";

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** This browser's choice; "system" when none is kept or storage cannot be read. */
export function readPreference(): LanguagePreference {
  const store = storage();
  if (!store) return inMemory;
  try {
    const value = store.getItem(LOCALE_KEY);
    return isLanguage(value) ? value : "system";
  } catch {
    return inMemory;
  }
}

/** Keeps this browser's choice; "system" removes the key. */
export function writePreference(preference: LanguagePreference): void {
  inMemory = preference;
  const store = storage();
  if (!store) return;
  try {
    if (preference === "system") store.removeItem(LOCALE_KEY);
    else store.setItem(LOCALE_KEY, preference);
  } catch {
    // Blocked storage: the choice lives in memory for this page.
  }
}

/** The browser's language as the UI speaks it: the first of `languages` that is vi or en, else en. */
export function systemLanguage(languages: readonly string[] = browserLanguages()): Language {
  for (const tag of languages) {
    const primary = tag.split("-")[0]?.toLowerCase();
    if (isLanguage(primary)) return primary;
  }
  return "en";
}

function browserLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : navigator.language ? [navigator.language] : [];
}

export function resolveLanguage(preference: LanguagePreference, languages?: readonly string[]): Language {
  return preference === "system" ? systemLanguage(languages) : preference;
}

/** `<html lang>` follows the language (screen readers, the fonts' locl). */
export function applyDocumentLanguage(lng: Language): void {
  if (typeof document !== "undefined") document.documentElement.lang = lng;
}

/**
 * Switches the instance: Vietnamese's chunk first (a few ms, same origin), then the language and
 * `<html lang>`. Everything re-renders through the provider; nothing reloads.
 */
export async function applyLanguage(instance: I18n, lng: Language): Promise<void> {
  await ensureLanguage(instance, lng);
  if (instance.language !== lng) await instance.changeLanguage(lng);
  applyDocumentLanguage(lng);
}

/** The language this browser starts in, applied before the first render. */
export async function startLanguage(instance: I18n): Promise<Language> {
  const lng = resolveLanguage(readPreference());
  await applyLanguage(instance, lng);
  return lng;
}

/** Other tabs of this browser follow a change through the `storage` event; returns the unsubscribe. */
export function followOtherTabs(instance: I18n): () => void {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key !== LOCALE_KEY && event.key !== null) return;
    void applyLanguage(instance, resolveLanguage(readPreference()));
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
