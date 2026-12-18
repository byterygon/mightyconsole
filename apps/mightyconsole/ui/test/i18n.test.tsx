// The i18n foundation (DOC-26 §3.2 to §3.6, §3.10, TSK-171 batch 1): the language this browser
// starts in, kept in localStorage or in memory, <html lang>, other tabs following; the format
// locale (English output unchanged, en-GB); the formatters i18next uses inside messages; a missing
// message failing in the tests; and the catalogues' text (NFC, no control characters).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/app/states";
import { formatFor } from "@/i18n/format";
import { createI18n, ensureLanguage, formatLocaleOf, i18n, NAMESPACES } from "@/i18n/i18n";
import { LOCALE_KEY, followOtherTabs, readPreference, resolveLanguage, startLanguage, systemLanguage, writePreference } from "@/i18n/language";
import { outsidePseudo } from "@/i18n/pseudo";
import { cleanup, render, settle, useLanguage } from "./support/render";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the language this browser starts in", () => {
  test("system takes the first of the browser's languages that is vi or en, else en", () => {
    expect(systemLanguage(["vi-VN", "en-US"])).toBe("vi");
    expect(systemLanguage(["fr-FR", "en-GB", "vi"])).toBe("en");
    expect(systemLanguage(["fr-FR", "de"])).toBe("en");
    expect(systemLanguage(["fr-CA", "VI"])).toBe("vi");
    expect(systemLanguage([])).toBe("en");
    expect(resolveLanguage("system", ["vi"])).toBe("vi");
    expect(resolveLanguage("en", ["vi"])).toBe("en");
  });

  test("the choice is kept in localStorage; system removes the key; anything else reads as system", () => {
    expect(readPreference()).toBe("system");
    writePreference("vi");
    expect(window.localStorage.getItem(LOCALE_KEY)).toBe("vi");
    expect(readPreference()).toBe("vi");
    writePreference("system");
    expect(window.localStorage.getItem(LOCALE_KEY)).toBeNull();
    window.localStorage.setItem(LOCALE_KEY, "fr");
    expect(readPreference()).toBe("system");
  });

  test("blocked storage keeps the choice in memory", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    writePreference("vi");
    expect(readPreference()).toBe("vi");
    writePreference("system");
    expect(readPreference()).toBe("system");
  });

  test("the boot applies the kept choice and <html lang> before the first render", async () => {
    const instance = createI18n();
    window.localStorage.setItem(LOCALE_KEY, "vi");
    expect(await startLanguage(instance)).toBe("vi");
    expect(instance.language).toBe("vi");
    expect(instance.hasResourceBundle("vi", "echo")).toBe(true);
    expect(document.documentElement.lang).toBe("vi");
    window.localStorage.removeItem(LOCALE_KEY);
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["fr-FR"]);
    expect(await startLanguage(instance)).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });

  test("another tab's change arrives through the storage event", async () => {
    const instance = createI18n();
    const stop = followOtherTabs(instance);
    window.localStorage.setItem(LOCALE_KEY, "vi");
    window.dispatchEvent(new StorageEvent("storage", { key: LOCALE_KEY, newValue: "vi" }));
    await vi.waitFor(() => expect(instance.language).toBe("vi"));
    window.localStorage.removeItem(LOCALE_KEY);
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-GB"]);
    window.dispatchEvent(new StorageEvent("storage", { key: LOCALE_KEY, newValue: null }));
    await vi.waitFor(() => expect(instance.language).toBe("en"));
    stop();
  });
});

describe("numbers and dates", () => {
  const at = new Date(2026, 10, 28, 14, 5, 9);

  test("English formats as en-GB, so its output is today's", () => {
    const en = formatFor(formatLocaleOf("en"));
    expect(en.locale).toBe("en-GB");
    expect(en.count(1240.4)).toBe("1,240");
    expect(en.bytes(980)).toBe("980 B");
    expect(en.bytes(1536)).toBe("1.5 KiB");
    expect(en.bytes(2 * 1024 * 1024)).toBe("2.0 MiB");
    expect(en.date(at)).toBe("28 Nov 2026");
    expect(en.time(at)).toBe("14:05:09");
    expect(en.list(["a", "b", "c"])).toBe("a, b and c");
    expect(en.duration(250)).toBe("250 ms");
    expect(en.percent(0.25)).toBe("25%");
  });

  test("Vietnamese formats as vi-VN: a dot groups, a comma is the decimal", () => {
    const vi = formatFor(formatLocaleOf("vi"));
    expect(vi.locale).toBe("vi-VN");
    expect(vi.count(1_234_567)).toBe("1.234.567");
    expect(vi.number(1234.5, { maximumFractionDigits: 1 })).toBe("1.234,5");
    expect(vi.bytes(1536)).toBe("1,5 KiB");
    expect(vi.time(at)).toBe("14:05:09");
    expect(vi.list(["a", "b", "c"])).toBe("a, b và c");
    expect(vi.relative(new Date(2026, 10, 27, 14, 5, 9), at)).toBe("Hôm qua");
    expect(["Ánh", "anh", "Bảo"].sort(vi.compare)).toEqual(["anh", "Ánh", "Bảo"]);
  });

  test("{{count, number}} and lists inside messages use the format locale, not the language code", async () => {
    const instance = createI18n({ resources: { en: { common: { probe: { count: "{{n, number}}", list: "{{items, list}}" } } } } as never });
    expect(instance.t("common:probe.count" as never, { n: 1240 } as never)).toBe("1,240");
    expect(instance.t("common:probe.list" as never, { items: ["a", "b", "c"] } as never)).toBe("a, b and c");
    await ensureLanguage(instance, "vi");
    instance.addResourceBundle("vi", "common", { probe: { count: "{{n, number}}", list: "{{items, list}}" } }, true, true);
    await instance.changeLanguage("vi");
    expect(instance.t("common:probe.count" as never, { n: 1240 } as never)).toBe("1.240");
    expect(instance.t("common:probe.list" as never, { items: ["a", "b", "c"] } as never)).toBe("a, b và c");
  });
});

describe("a missing message", () => {
  test("throws in the tests (no English fallback), so a vi screen never shows English unnoticed", () => {
    const instance = createI18n({ lng: "vi", resources: { vi: {} } });
    expect(() => instance.t("common:action.cancel" as never)).toThrow(/no message for common:action.cancel in vi/);
  });

  test("warns once per key in development and falls back to English", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const instance = createI18n({ lng: "vi", resources: { vi: {} }, fallback: true, missing: "warn" });
    expect(instance.t(($) => $.action.cancel, { ns: "common" })).toBe("Cancel");
    instance.t(($) => $.action.cancel, { ns: "common" });
    expect(warn).not.toHaveBeenCalled();
    // A key English lacks too warns, once.
    instance.t("common:no.such" as never);
    instance.t("common:no.such" as never);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("the app's components", () => {
  function Probe() {
    const { t } = useTranslation("common");
    return <p>{t(($) => $.action.retry)}</p>;
  }

  test("switch language live, without a remount", async () => {
    const { container } = render(<Probe />);
    expect(container.textContent).toBe("Retry");
    await useLanguage("vi");
    await settle();
    expect(container.textContent).toBe("Thử lại");
    expect(document.documentElement.lang).toBe("vi");
  });

  test("the pseudo-language wraps every message", async () => {
    await useLanguage("pseudo");
    const { container } = render(<Probe />);
    expect(container.textContent).toBe("⟦Retry⟧");
    expect(outsidePseudo("⟦Retry⟧ lab ⟦a ⟦b⟧ c⟧")).toBe(" lab ");
  });

  test("an English error reads as it always did: the server's message is the headline", () => {
    const { container } = render(<ErrorState error={{ title: "this connection is closed; connect again", code: "NotFound", kind: "NotFound", correlationId: "c-1" }} />);
    expect(container.querySelector("[data-slot=alert-title]")?.textContent ?? container.textContent).toContain("this connection is closed; connect again");
    expect(container.querySelector('[lang="en"]')).toBeNull();
    expect(container.textContent).toContain("correlation id c-1");
  });

  test("a Vietnamese error has a headline from the kind, or from the code, over the English message", async () => {
    await useLanguage("vi");
    const { container } = render(
      <>
        <ErrorState error={{ title: "dial tcp: refused", code: "Unavailable", kind: "Connect" }} />
        <ErrorState error={{ title: "the session ended", code: "Unauthenticated" }} />
        <ErrorState error={{ title: "x", code: "SomethingNew", kind: "AlsoNew" }} />
        <ErrorState error={{ title: "Hãy kết nối hồ sơ trước." }} />
      </>,
    );
    const alerts = [...container.querySelectorAll<HTMLElement>("[role=alert], [data-slot=alert]")];
    expect(alerts.map((a) => a.querySelector('[lang="en"]')?.textContent ?? null)).toEqual(["dial tcp: refused", "the session ended", "x", null]);
    expect(alerts[0]!.textContent).toContain("Không kết nối được");
    expect(alerts[1]!.textContent).toContain("Chưa đăng nhập");
    expect(alerts[2]!.textContent).toContain("Lỗi không xác định");
    // A local error is already in the UI's language: it stays the headline.
    expect(alerts[3]!.textContent).toContain("Hãy kết nối hồ sơ trước.");
  });
});

describe("the catalogues", () => {
  const dir = join(import.meta.dirname, "..", "src", "locales");
  const files = readdirSync(dir).flatMap((lng) => (lng.endsWith(".ts") ? [] : readdirSync(join(dir, lng)).filter((f) => f.endsWith(".json")).map((f) => join(dir, lng, f))));
  const leaves = (value: unknown, path: string[] = []): [string, string][] =>
    typeof value === "string" ? [[path.join("."), value]] : Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => leaves(v, [...path, k]));

  test("every area has a file per language, and the namespaces are the areas", () => {
    const en = readdirSync(join(dir, "en")).filter((f) => f.endsWith(".json")).sort();
    expect(readdirSync(join(dir, "vi")).filter((f) => f.endsWith(".json")).sort()).toEqual(en);
    expect(en.map((f) => f.slice(0, -5))).toEqual([...NAMESPACES].sort());
  });

  test("every message is NFC, with no control characters", () => {
    expect(files.length).toBeGreaterThan(0);
    const bad: string[] = [];
    for (const file of files) {
      for (const [key, text] of leaves(JSON.parse(readFileSync(file, "utf8")))) {
        if (text !== text.normalize("NFC")) bad.push(`${file}: ${key} is not NFC`);
        // eslint-disable-next-line no-control-regex
        if (/[\u0000-\u001f\u007f-\u009f]/.test(text)) bad.push(`${file}: ${key} has a control character`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("the app's instance starts in English", () => {
    expect(i18n.language).toBe("en");
  });
});
