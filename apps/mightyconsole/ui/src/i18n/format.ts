// Numbers, sizes, dates, times and lists in the format locale (DOC-26 §3.5): en-GB for English, so
// English output stays what it was, vi-VN for Vietnamese. Formatted in code and passed to messages
// as values: the options (2-digit hours, the units) stay here and a translation cannot break them.
// Identifiers (offsets, sequences, revisions, ports, ids) are printed raw, never through these:
// Vietnamese groups with a dot, so "12.345" would read as a decimal. Machine formats (ISO times,
// exports, file names, values sent to the server) do not come here either.
import { useTranslation } from "react-i18next";
import { formatLocaleOf } from "./i18n";

export interface Format {
  /** The format locale: "en-GB" or "vi-VN". */
  locale: string;
  /** A count, rounded and grouped: "1,240", "1.240". */
  count(n: number): string;
  /** A number with Intl options: "0.25", "0,25". */
  number(n: number, options?: Intl.NumberFormatOptions): string;
  /** Bytes in binary units, one decimal: "980 B", "1.5 KiB", "2.0 MiB". */
  bytes(n: number): string;
  /** A ratio as a percentage: 0.25 → "25%". */
  percent(ratio: number, fractionDigits?: number): string;
  /** "28 Nov 2026", "28 thg 11, 2026". */
  date(at: Date): string;
  /** "14:05:09" in both languages. */
  time(at: Date): string;
  /** A date and a time with seconds: "28 Nov 2026, 14:05:09". */
  dateTime(at: Date): string;
  /** "3 minutes ago", "in 2 days", "yesterday"; from `now`. */
  relative(at: Date, now?: Date): string;
  /** A duration in its largest whole unit: "250 ms", "4 sec", "3 min", "2 hr", "1 day". */
  duration(ms: number): string;
  /** A measured time, always in milliseconds: "0.042 ms", "1,900.3 ms". */
  milliseconds(ms: number): string;
  /** "a, b and c", "a, b và c". */
  list(items: readonly string[], type?: Intl.ListFormatType): string;
  /** Sorts names a person reads, numbers in them by value; ids keep code-point order instead. */
  compare(a: string, b: string): number;
}

const cache = new Map<string, Format>();

/** The formatters of one locale (cached: Intl objects are not cheap to build). */
export function formatFor(locale: string): Format {
  const known = cache.get(locale);
  if (known) return known;
  const count = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const oneDecimal = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });
  const date = new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", year: "numeric" });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const dateTime = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium", hourCycle: "h23" });
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const collator = new Intl.Collator(locale, { numeric: true });
  const units = [
    ["day", 86_400_000],
    ["hour", 3_600_000],
    ["minute", 60_000],
    ["second", 1000],
  ] as const;
  const format: Format = {
    locale,
    count: (n) => count.format(Math.round(n)),
    number: (n, options) => new Intl.NumberFormat(locale, options).format(n),
    bytes: (n) => (n < 1024 ? `${count.format(Math.round(n))} B` : n < 1024 * 1024 ? `${oneDecimal.format(n / 1024)} KiB` : `${oneDecimal.format(n / 1024 / 1024)} MiB`),
    percent: (ratio, fractionDigits = 0) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: fractionDigits }).format(ratio),
    date: (at) => date.format(at),
    time: (at) => time.format(at),
    dateTime: (at) => dateTime.format(at),
    relative: (at, now = new Date()) => {
      const diff = at.getTime() - now.getTime();
      for (const [unit, size] of units) if (Math.abs(diff) >= size) return relative.format(Math.round(diff / size), unit);
      return relative.format(Math.round(diff / 1000), "second");
    },
    duration: (ms) => {
      for (const [unit, size] of units) if (ms >= size) return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 0 }).format(Math.floor(ms / size));
      return new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", unitDisplay: "short", maximumFractionDigits: 0 }).format(ms);
    },
    milliseconds: (ms) => new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", unitDisplay: "short", maximumFractionDigits: ms < 10 ? 3 : 1 }).format(ms),
    list: (items, type = "conjunction") => new Intl.ListFormat(locale, { type }).format(items),
    compare: (a, b) => collator.compare(a, b),
  };
  cache.set(locale, format);
  return format;
}

/** The formatters of the UI's current language; a language change re-renders with the new ones. */
export function useFormat(): Format {
  const { i18n } = useTranslation();
  return formatFor(formatLocaleOf(i18n.resolvedLanguage ?? i18n.language));
}
