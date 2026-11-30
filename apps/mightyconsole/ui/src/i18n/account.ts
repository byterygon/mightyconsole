// The language on the account (DOC-26 §3.6, OQ 2): after sign-in `app.me` returns the person's
// choice; when it is set it wins, applied at once and mirrored into this browser's localStorage so
// the next sign-in page here speaks it. When it is null this browser's value (or "system") applies
// and nothing is written to the account. Only Settings → Language writes to the account, and to
// the browser with it; the sign-in page's menu changes the browser only.
import type { i18n as I18n } from "i18next";
import { isLanguage, type Language } from "./i18n";
import { applyLanguage, type LanguagePreference, resolveLanguage, writePreference } from "./language";

/** Applies the account's language from `app.me` when it has one; nothing otherwise. */
export async function applyAccountLanguage(instance: I18n, locale: string | null | undefined): Promise<void> {
  if (!isLanguage(locale)) return;
  writePreference(locale);
  await applyLanguage(instance, locale);
}

/**
 * This browser's choice, applied at once. With `save` (Settings → Language) it is also written to
 * the account: "system" clears the account's value. Resolves to false when the account refused or
 * could not be reached; the choice then stays for this browser and the caller says so.
 */
export async function chooseLanguage(instance: I18n, preference: LanguagePreference, save?: (locale: Language | null) => Promise<unknown>): Promise<boolean> {
  writePreference(preference);
  await applyLanguage(instance, resolveLanguage(preference));
  if (!save) return true;
  try {
    await save(preference === "system" ? null : preference);
    return true;
  } catch {
    return false;
  }
}
