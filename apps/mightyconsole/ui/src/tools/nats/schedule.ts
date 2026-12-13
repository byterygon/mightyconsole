// Message schedules (DOC-21 §6.8.4, OQ 158; TSK-277): what a New schedule sheet sends and how a
// schedule reads. A cron pattern is NATS's six fields, seconds first; the Temporal schedule
// preview reads it as its seven-field form (seconds first, then year), so its words and next runs
// are worked out in the browser the same way.
import { parseDuration } from "@/app/duration";
import type { NatsSchedule, NatsScheduleCreateInput } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { describeCalendar, formatRuns, isTimeZone, nextRuns, parseCron } from "@/tools/temporal/schedule-preview";
import { validateSubject } from "./profile";

export type ScheduleKind = "at" | "every" | "cron";

export interface ScheduleDraft {
  subject: string;
  target: string;
  kind: ScheduleKind;
  /** At a time: the day and "HH:mm:ss", in the browser's zone. */
  date: Date | null;
  time: string | null;
  /** Every: "30s", "5m". */
  every: string;
  cron: string;
  timeZone: string;
  source: string;
  /** The sent message's TTL ("1h"); empty for none. */
  ttl: string;
}

export const EMPTY_SCHEDULE: ScheduleDraft = { subject: "", target: "", kind: "at", date: null, time: null, every: "", cron: "", timeZone: "", source: "", ttl: "" };

/** NATS's cron (6 fields, or @hourly, @daily) as the Temporal preview reads it. */
const temporalCron = (cron: string) => (cron.trim().split(/\s+/).length === 6 ? `${cron.trim()} *` : cron.trim());

/** The moment the draft's day and time name, in the browser's zone; null while incomplete. */
export function atOf(d: Pick<ScheduleDraft, "date" | "time">): Date | null {
  if (!d.date || !d.time) return null;
  const [h, m, s] = d.time.split(":").map(Number);
  const at = new Date(d.date);
  at.setHours(h ?? 0, m ?? 0, s ?? 0, 0);
  return at;
}

/** The next three runs of a cron pattern in its zone, as words; `error` when it cannot be read. */
export function cronRuns(cron: string, timeZone: string, now: Date): { runs: string[] } | { error: string } {
  if (cron.trim() === "") return { runs: [] };
  const zone = timeZone.trim() || "UTC";
  const parsed = parseCron(temporalCron(cron));
  if ("error" in parsed) return parsed;
  const p = nextRuns({ calendars: [], intervals: [], cronStrings: [temporalCron(cron)], timezone: zone }, now, 3);
  const firstError = Object.values(p.errors)[0];
  return firstError ? { error: firstError } : { runs: formatRuns(p.runs, zone) };
}

/** Why the draft cannot be sent, by field; empty when it can. */
export function scheduleProblems(d: ScheduleDraft, now: Date, ttlAllowed: boolean): Record<string, string> {
  const out: Record<string, string> = {};
  const subject = validateSubject(d.subject.trim());
  if (subject) out["subject"] = subject;
  const target = validateSubject(d.target.trim());
  if (target) out["target"] = target;
  else if (d.target.trim() === d.subject.trim()) out["target"] = i18n.t(($) => $.schedules.targetIsSubject, { ns: "nats" });
  if (d.kind === "at") {
    const at = atOf(d);
    if (!at) out["when"] = i18n.t(($) => $.schedules.pickTime, { ns: "nats" });
    else if (at.getTime() <= now.getTime()) out["when"] = i18n.t(($) => $.schedules.past, { ns: "nats" });
  } else if (d.kind === "every") {
    const ms = parseDuration(d.every);
    if (typeof ms !== "number" || ms < 1000) out["when"] = i18n.t(($) => $.schedules.everyAtLeast, { ns: "nats" });
  } else {
    const runs = cronRuns(d.cron, d.timeZone, now);
    if (d.cron.trim() === "") out["when"] = i18n.t(($) => $.schedules.cronRequired, { ns: "nats" });
    else if ("error" in runs) out["when"] = runs.error;
    if (d.timeZone.trim() !== "" && !isTimeZone(d.timeZone.trim())) out["timeZone"] = i18n.t(($) => $.schedules.badZone, { ns: "nats" });
  }
  if (d.source.trim() !== "") {
    const source = validateSubject(d.source.trim());
    if (source) out["source"] = source;
  }
  if (ttlAllowed && d.ttl.trim() !== "") {
    const ms = parseDuration(d.ttl);
    if (typeof ms !== "number" || ms < 1000 || ms % 1000 !== 0) out["ttlMs"] = i18n.t(($) => $.invalid.ttlWhole, { ns: "nats" });
  }
  return out;
}

/** The procedure's input for a draft without problems (headers and payload come from the Composer). */
export function scheduleInput(d: ScheduleDraft, ttlAllowed: boolean): Omit<NatsScheduleCreateInput, "connId" | "stream" | "headers" | "payload"> {
  const ttl = ttlAllowed && d.ttl.trim() !== "" ? parseDuration(d.ttl) : null;
  return {
    subject: d.subject.trim(),
    target: d.target.trim(),
    ...(d.kind === "at" ? { atUs: (atOf(d)?.getTime() ?? 0) * 1000 } : {}),
    ...(d.kind === "every" ? { everyMs: parseDuration(d.every) as number } : {}),
    ...(d.kind === "cron" ? { cron: d.cron.trim(), ...(d.timeZone.trim() ? { timeZone: d.timeZone.trim() } : {}) } : {}),
    ...(d.kind !== "at" && d.source.trim() ? { source: d.source.trim() } : {}),
    ...(typeof ttl === "number" ? { ttlMs: ttl } : {}),
  };
}

/** A schedule's pattern in words: the time is shown apart (in the browser's zone), a repeat as words. */
export function repeatWords(s: Pick<NatsSchedule, "pattern" | "timeZone">): string {
  const every = /^@every\s+(\S+)$/.exec(s.pattern);
  if (every) {
    const ms = parseDuration(every[1]!);
    return i18n.t(($) => $.schedules.everyWords, { ns: "nats", every: typeof ms === "number" ? every[1]! : s.pattern });
  }
  const parsed = parseCron(temporalCron(s.pattern));
  const words = "calendar" in parsed && parsed.calendar ? describeCalendar(parsed.calendar) : null;
  const text = words ?? s.pattern;
  return s.timeZone ? `${text} (${s.timeZone})` : text;
}

/** A schedule as a draft to replace it (its payload and headers are not read back). */
export function draftOf(s: NatsSchedule): ScheduleDraft {
  const every = /^@every\s+(\S+)$/.exec(s.pattern);
  const at = s.atUs !== undefined ? new Date(s.atUs / 1000) : null;
  return {
    ...EMPTY_SCHEDULE,
    subject: s.subject,
    target: s.target,
    kind: at ? "at" : every ? "every" : "cron",
    date: at,
    time: at ? `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}:${String(at.getSeconds()).padStart(2, "0")}` : null,
    every: every?.[1] ?? "",
    cron: at || every ? "" : s.pattern,
    timeZone: s.timeZone ?? "",
    source: s.source ?? "",
  };
}
