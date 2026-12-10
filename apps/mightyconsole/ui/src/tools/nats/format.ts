// How the NATS screens write sizes, counts, sequences, durations and times.
import { formatFor } from "@/i18n/format";
import { formatLocaleOf, i18n } from "@/i18n/i18n";

/** The formatters of the UI's language now: these helpers run at render, so a language change shows. */
export const fmt = () => formatFor(formatLocaleOf(i18n.language));
/** At most `digits` decimals, trailing zeros dropped, never grouped: "1.9", "1,9". */
const trimmed = (n: number, digits: number) => fmt().number(n, { maximumFractionDigits: digits, useGrouping: false });
/** Exactly `digits` decimals, never grouped: "12.0", "12,0". */
export const fixed = (n: number, digits: number) => fmt().number(n, { minimumFractionDigits: digits, maximumFractionDigits: digits, useGrouping: false });
/** "1,240", "1.240": a count, never an id or a sequence number (DOC-26 §3.5). */
export const formatCount = (n: number) => fmt().count(n);

/** "1 MiB", "980 B", "1.9 GiB". */
export function formatSize(bytes: number): string {
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let n = bytes;
  let unit = 0;
  while (n >= 1024 && unit < units.length - 1) {
    n /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${n} B` : `${trimmed(n, n >= 100 ? 0 : 1)} ${units[unit]}`;
}

/** "1.28 M", "512 k", "980": a count in a bar's label. */
export function formatShortCount(n: number): string {
  if (n >= 1_000_000) return `${trimmed(n / 1_000_000, 2)} M`;
  if (n >= 10_000) return `${Math.round(n / 1000)} k`;
  return formatCount(n);
}

/** "24h", "8h 44m", "2 min", "30 s", "250 ms": a limit or an age. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return i18n.t(($) => $.time.ms, { ns: "nats", n: ms });
  const s = Math.round(ms / 1000);
  if (s < 60) return i18n.t(($) => $.time.s, { ns: "nats", n: s });
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 === 0 ? i18n.t(($) => $.time.min, { ns: "nats", n: m }) : i18n.t(($) => $.time.minS, { ns: "nats", n: m, s: s % 60 });
  const h = Math.floor(m / 60);
  if (h < 48) return m % 60 === 0 ? i18n.t(($) => $.time.h, { ns: "nats", n: h }) : i18n.t(($) => $.time.hM, { ns: "nats", n: h, m: m % 60 });
  const d = Math.floor(h / 24);
  return h % 24 === 0 ? i18n.t(($) => $.time.d, { ns: "nats", n: d }) : i18n.t(($) => $.time.dH, { ns: "nats", n: d, h: h % 24 });
}

/** A JetStream time (microseconds since the epoch): "18 Nov 2026, 02:00:04". */
export function formatUs(us: number | undefined): string {
  if (us === undefined || us <= 0) return "";
  return fmt().dateTime(new Date(us / 1000));
}

/** "in 29 min", or "expired" when the time has passed: when an entry with a TTL goes. */
export function formatIn(us: number | undefined, now = Date.now()): string {
  if (us === undefined || us <= 0) return "";
  const ms = us / 1000 - now;
  return ms <= 0 ? i18n.t(($) => $.time.expired, { ns: "nats" }) : i18n.t(($) => $.time.in, { ns: "nats", duration: formatDuration(ms) });
}

/** "3 days ago", "2 min ago", "just now". */
export function formatAgo(us: number | undefined, now = Date.now()): string {
  if (us === undefined || us <= 0) return "";
  const ms = Math.max(0, now - us / 1000);
  if (ms < 5000) return i18n.t(($) => $.time.justNow, { ns: "nats" });
  return i18n.t(($) => $.time.ago, { ns: "nats", duration: formatDuration(ms) });
}
