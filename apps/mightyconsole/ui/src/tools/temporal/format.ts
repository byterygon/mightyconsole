// How the Temporal screens write times, durations, sizes and statuses, in the format locale
// (DOC-26 §3.5). These run at render, so a language change shows.
import type { WorkflowStatus } from "@/gen/api";
import { formatFor } from "@/i18n/format";
import { formatLocaleOf, i18n } from "@/i18n/i18n";
import { formatShortTime as shortTime, formatTime as fullTime } from "@/lib/time";

/** The formatters of the UI's language now. */
export const fmt = () => formatFor(formatLocaleOf(i18n.language));

/** A count, grouped. */
export const formatCount = (n: number): string => fmt().count(n);

/** At most `digits` decimals, never grouped: "1.5", "1,5". */
export const formatDecimal = (n: number, digits: number): string => fmt().number(n, { maximumFractionDigits: digits, useGrouping: false });

/** "2 MiB", "512 KiB", "980 B". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${formatDecimal(bytes / (1024 * 1024), 2)} MiB`;
  if (bytes >= 1024) return `${formatDecimal(bytes / 1024, 1)} KiB`;
  return `${bytes} B`;
}

const STATUS_LABEL: Record<WorkflowStatus, () => string> = {
  Running: () => i18n.t(($) => $.status.Running, { ns: "temporal" }),
  Completed: () => i18n.t(($) => $.status.Completed, { ns: "temporal" }),
  Failed: () => i18n.t(($) => $.status.Failed, { ns: "temporal" }),
  Canceled: () => i18n.t(($) => $.status.Canceled, { ns: "temporal" }),
  Terminated: () => i18n.t(($) => $.status.Terminated, { ns: "temporal" }),
  ContinuedAsNew: () => i18n.t(($) => $.status.ContinuedAsNew, { ns: "temporal" }),
  TimedOut: () => i18n.t(($) => $.status.TimedOut, { ns: "temporal" }),
  Paused: () => i18n.t(($) => $.status.Paused, { ns: "temporal" }),
  Unspecified: () => i18n.t(($) => $.status.Unspecified, { ns: "temporal" }),
};

/** A status as the chips and rows read it; one this UI does not know shows as the server wrote it. */
export const statusLabel = (s: WorkflowStatus): string => STATUS_LABEL[s]?.() ?? s;

/** A status's tone: a Badge variant and a GraphView dot. */
export const STATUS_TONE = { Running: "info", Completed: "success", Failed: "danger", Canceled: "neutral", Terminated: "danger", ContinuedAsNew: "info", TimedOut: "warning", Paused: "neutral", Unspecified: "neutral" } as const satisfies Record<WorkflowStatus, "info" | "success" | "danger" | "neutral" | "warning">;

/** "1d 4h", "3m 20s", "850 ms": the two largest units, so a row stays short. */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const parts: [string, number][] = [
    ["d", Math.floor(ms / 86_400_000)],
    ["h", Math.floor(ms / 3_600_000) % 24],
    ["m", Math.floor(ms / 60_000) % 60],
    ["s", Math.floor(ms / 1000) % 60],
  ];
  const shown = parts.filter(([, n]) => n > 0).slice(0, 2);
  return shown.map(([unit, n]) => `${n}${unit}`).join(" ");
}

export const formatShortTime = (iso: string | undefined, now?: Date, locale = fmt().locale): string => shortTime(iso, now, locale);
export const formatTime = (iso: string | undefined, locale = fmt().locale): string => fullTime(iso, locale);
