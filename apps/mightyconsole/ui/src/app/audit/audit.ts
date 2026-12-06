// The audit viewer, the logic (DOC-25 §3.5, TSK-135 §6): what the screen's filters mean to
// `audit.list`, how a row reads, the verification verdict in words, and an export of the filtered
// view as CSV (the screen pages through `audit.list`; there is no export stream, OQ 30 (h)).
import type { TFunction } from "i18next";
import type { AuditFilter, AuditRow, AuditStatusOutput, AuditVerifyOutput } from "@/gen/api";
import { procedures } from "@/gen/api";
import { formatFor } from "@/i18n/format";
import { formatLocaleOf, i18n } from "@/i18n/i18n";

/** The audit viewer's words in the UI's language (the default of the helpers below). */
const words = (): TFunction<"audit"> => i18n.getFixedT(null, "audit");
const format = () => formatFor(formatLocaleOf(i18n.language));

export type Period = "hour" | "day" | "week" | "month" | "all";

export const PERIODS: ReadonlyArray<{ id: Period; ms: number | null }> = [
  { id: "hour", ms: 3_600_000 },
  { id: "day", ms: 86_400_000 },
  { id: "week", ms: 7 * 86_400_000 },
  { id: "month", ms: 30 * 86_400_000 },
  { id: "all", ms: null },
];

export function periodText(id: Period, t: TFunction<"audit"> = words()): string {
  switch (id) {
    case "hour":
      return t(($) => $.period.hour);
    case "day":
      return t(($) => $.period.day);
    case "week":
      return t(($) => $.period.week);
    case "month":
      return t(($) => $.period.month);
    case "all":
      return t(($) => $.period.all);
  }
}

/** What the person typed and picked. */
export interface Filters {
  who: string;
  /** A tool name (`nats`), or "any". */
  tool: string;
  risk: "any" | "Read" | "Write" | "Destructive";
  outcome: "any" | "allowed" | "refused" | "failed";
  period: Period;
  sensitiveOnly: boolean;
}

export const NO_FILTERS: Filters = { who: "", tool: "any", risk: "any", outcome: "any", period: "week", sensitiveOnly: false };

/** The tools the log can name: the first word of every procedure (the generated table is grouped by it), and the sign-in events. */
export function auditTools(names: readonly string[] = Object.keys(procedures)): string[] {
  const tools = new Set<string>(["auth"]);
  for (const name of names) {
    const dot = name.indexOf(".");
    tools.add(dot > 0 ? name.slice(0, dot) : name);
  }
  return [...tools].sort();
}

/** The filter `audit.list` takes; `now` is when the period is counted from. */
export function filterOf(f: Filters, now: number): AuditFilter {
  const span = PERIODS.find((p) => p.id === f.period)?.ms ?? null;
  return {
    fromMs: span === null ? null : now - span,
    toMs: null,
    principal: f.who.trim() || null,
    action: f.tool === "any" ? null : `${f.tool}.`,
    risk: f.risk === "any" ? null : f.risk,
    outcome: f.outcome === "any" ? null : f.outcome,
    sensitiveOnly: f.sensitiveOnly || null,
    includeStarted: null,
  };
}

/** Whether any filter narrows the view beyond the default period. */
export function isFiltered(f: Filters): boolean {
  return f.who.trim() !== "" || f.tool !== "any" || f.risk !== "any" || f.outcome !== "any" || f.sensitiveOnly || f.period !== NO_FILTERS.period;
}

export function riskText(risk: string, t: TFunction<"audit"> = words()): string {
  switch (risk) {
    case "Read":
      return t(($) => $.risk.read);
    case "Write":
      return t(($) => $.risk.write);
    case "Destructive":
      return t(($) => $.risk.destroy);
  }
  return risk;
}

export function outcomeText(outcome: string, t: TFunction<"audit"> = words()): string {
  switch (outcome) {
    case "allowed":
      return t(($) => $.outcome.allowed);
    case "refused":
      return t(($) => $.outcome.refused);
    case "failed":
      return t(($) => $.outcome.failed);
  }
  return outcome;
}

/** "26 Nov 2026, 08:14:03" in the browser's zone: an audit time is exact. */
export function timeText(ms: number): string {
  return format().dateTime(new Date(ms));
}

const oneDecimal = (n: number) => format().number(n, { minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false });

/** A call's length: "12 ms", "1.4 s". */
export function durationText(ms: number | null): string {
  if (ms === null) return "";
  return ms < 1000 ? `${ms} ms` : `${oneDecimal(ms / 1000)} s`;
}

export function bytesText(bytes: number): string {
  // The shared formatter stops at MiB; the log's size limit is in GiB.
  return bytes < 1024 * 1024 * 1024 ? format().bytes(bytes) : `${oneDecimal(bytes / 1024 / 1024 / 1024)} GiB`;
}

/** The first 12 characters of a digest, for a table; the full text is in the detail. */
export const shortHash = (hash: string): string => (hash.length > 12 ? `${hash.slice(0, 12)}…` : hash);

/** What the chain check found, in one line and a tone. */
export function verdict(v: AuditVerifyOutput, t: TFunction<"audit"> = words()): { tone: "success" | "danger" | "warning"; title: string; detail: string } {
  const { broken } = v;
  if (broken) {
    // A record's number is an identifier, printed raw (DOC-26 §3.5); the rest is the server's English.
    return {
      tone: "danger",
      title: t(($) => $.verdict.broken, { seq: String(broken.seq ?? "?") }),
      detail: t(($) => $.verdict.brokenDetail, { kind: broken.kind, file: broken.file, line: String(broken.line), message: broken.message }),
    };
  }
  const checkpoint =
    v.checkpoint === "intact"
      ? t(($) => $.verdict.checkpoint.intact)
      : v.checkpoint === "not checked"
        ? t(($) => $.verdict.checkpoint.notChecked)
        : v.checkpoint === "absent"
          ? t(($) => $.verdict.checkpoint.absent)
          : t(($) => $.verdict.checkpoint.none);
  const counts = t(($) => $.verdict.counts, { records: t(($) => $.records, { count: v.records }), files: t(($) => $.files, { count: v.segments }) });
  if (v.unfinished.length > 0) {
    return { tone: "warning", title: t(($) => $.verdict.incomplete), detail: t(($) => $.verdict.incompleteDetail, { counts, unfinished: t(($) => $.unfinished, { count: v.unfinished.length }), checkpoint }) };
  }
  return { tone: v.checkpoint === "not checked" ? "warning" : "success", title: t(($) => $.verdict.intact), detail: t(($) => $.verdict.detail, { counts, checkpoint }) };
}

/** The status line above the table. */
export function statusText(s: AuditStatusOutput, t: TFunction<"audit"> = words()): string {
  const parts: string[] = [t(($) => $.records, { count: s.records }), t(($) => $.files, { count: s.segments }), t(($) => $.size, { used: bytesText(s.bytes), max: bytesText(s.maxBytes) })];
  const oldest = s.oldestTimeMs;
  if (oldest !== null) parts.push(t(($) => $.since, { date: format().date(new Date(oldest)) }));
  return parts.join(" · ");
}

const COLUMNS: ReadonlyArray<[string, (r: AuditRow) => string | number]> = [
  ["seq", (r) => r.seq],
  ["time", (r) => new Date(r.timeMs).toISOString()],
  ["user", (r) => r.user],
  ["session", (r) => r.session],
  ["action", (r) => r.action],
  ["permission", (r) => r.perm],
  ["target", (r) => r.target ?? ""],
  ["risk", (r) => r.risk],
  ["sensitive", (r) => (r.sensitive ? "yes" : "")],
  ["outcome", (r) => r.outcome],
  ["error", (r) => r.errorCode ?? ""],
  ["duration_ms", (r) => r.durationMs ?? ""],
  ["correlation", (r) => r.correlationId],
];

/** One CSV field: quoted when it needs it, and a leading `=`, `+`, `-` or `@` defused for spreadsheets. */
export function csvField(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text) && typeof value === "string") text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/** The rows as CSV text, oldest last as the screen shows them. */
export function toCsv(rows: readonly AuditRow[]): string {
  const lines = [COLUMNS.map(([name]) => name).join(",")];
  for (const row of rows) lines.push(COLUMNS.map(([, get]) => csvField(get(row))).join(","));
  return `${lines.join("\r\n")}\r\n`;
}

/** The most rows one export reads before it stops and says so. */
export const EXPORT_LIMIT = 50_000;
