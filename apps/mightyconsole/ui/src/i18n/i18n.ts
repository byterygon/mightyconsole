// The app's i18next instance (DOC-26 §3.2): English compiled in, Vietnamese one lazily imported
// chunk served by the server like every asset, no backend, no detector plugin (the language is
// picked by ./language.ts). i18next never enters packages/ui or packages/data-grid: the shared
// components get plain strings through ui-strings (./ui-strings.ts).
import i18next, { type i18n as I18n, type Module } from "i18next";
import { initReactI18next } from "react-i18next";
import { EN } from "@/locales/en";
import { pseudo } from "./pseudo";

/** The languages the UI speaks; English is the primary one and the fallback. */
export const LANGUAGES = ["en", "vi"] as const;
export type Language = (typeof LANGUAGES)[number];

/** The areas, one i18next namespace and one JSON file per language each (DOC-26 §3.3). */
export type Namespace = keyof typeof EN;
export const NAMESPACES = Object.keys(EN) as Namespace[];

/**
 * The locale numbers, dates and lists are formatted in (DOC-26 §3.5, OQ 13): `en-GB` for English
 * (today's output: "28 Nov 2026", the 24-hour clock, "1,240"), `vi-VN` for Vietnamese.
 */
export const FORMAT_LOCALES: Record<Language, string> = { en: "en-GB", vi: "vi-VN" };

export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "vi";
}

/** The format locale of an i18next language code ("vi" or "en"; anything else formats as English). */
export function formatLocaleOf(lng: string | undefined): string {
  return FORMAT_LOCALES[lng === "vi" ? "vi" : "en"];
}

/**
 * What a key that resolves nowhere does (DOC-26 §3.10): nothing in production, a console warning
 * once per key in development, an exception in the tests. Nothing is sent anywhere.
 */
export type MissingKeys = "off" | "warn" | "throw";

export interface I18nOptions {
  lng?: Language;
  /** Extra languages' resources, added at once (the tests import vi statically). */
  resources?: Partial<Record<Language, Partial<Record<Namespace, object>>>>;
  /**
   * Fall back to English for a key Vietnamese lacks (the app). The tests turn it off, so a vi
   * render with a missing message throws instead of showing English.
   */
  fallback?: boolean;
  missing?: MissingKeys;
}

const TESTS = import.meta.env.MODE === "test";

function defaultMissing(): MissingKeys {
  if (TESTS) return "throw";
  return import.meta.env.DEV ? "warn" : "off";
}

/** A new instance: synchronous, so the first render already has its messages. */
export function createI18n({ lng = "en", resources, fallback = !TESTS, missing = defaultMissing() }: I18nOptions = {}): I18n {
  const instance = i18next.createInstance();
  instance.use(initReactI18next);
  // The tests' pseudo-language is registered there only, and off until a test turns it on.
  if (TESTS) instance.use(pseudo as Module);
  const warned = new Set<string>();
  void instance.init({
    initAsync: false,
    resources: { en: EN, ...resources },
    lng,
    fallbackLng: fallback ? "en" : false,
    supportedLngs: [...LANGUAGES],
    ns: NAMESPACES,
    defaultNS: "common",
    returnEmptyString: false,
    returnNull: false,
    // React escapes every text node, and no message goes through dangerouslySetInnerHTML.
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
    saveMissing: missing !== "off",
    missingKeyHandler:
      missing === "off"
        ? false
        : (lngs, ns, key) => {
            const id = `${lngs.join(",")}:${ns}:${key}`;
            if (missing === "throw") throw new Error(`i18n: no message for ${ns}:${key} in ${lngs.join(", ")}`);
            if (warned.has(id)) return;
            warned.add(id);
            console.warn(`i18n: no message for ${ns}:${key} in ${lngs.join(", ")}`);
          },
  });
  // The built-in `number` and `list` formatters hand the language code to Intl, and
  // Intl.NumberFormat("en") is not en-GB: these use the format locale (DOC-26 §3.5).
  const formatter = instance.services.formatter;
  formatter?.add("number", (value: unknown, code: string | undefined, options: Intl.NumberFormatOptions) => new Intl.NumberFormat(formatLocaleOf(code), options).format(value as number));
  formatter?.add("list", (value: unknown, code: string | undefined, options: Intl.ListFormatOptions) => new Intl.ListFormat(formatLocaleOf(code), options).format(value as string[]));
  return instance;
}

/** Adds Vietnamese to an instance, from its lazily imported chunk; resolves at once when present. */
export async function ensureLanguage(instance: I18n, lng: Language): Promise<void> {
  if (lng === "en" || instance.hasResourceBundle(lng, "common")) return;
  const { VI } = await import("@/locales/vi");
  for (const [ns, bundle] of Object.entries(VI)) instance.addResourceBundle(lng, ns, bundle, true, true);
}

/** The app's one instance. */
export const i18n = createI18n();
