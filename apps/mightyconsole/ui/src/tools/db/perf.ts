// The performance view's own arithmetic (DOC-19 §6, TSK-76): the tab's place, the rates between two
// samples and their 15 minutes, who blocks whom, and which table is worth a note.
import type { DbPerfSample, DbPerfSession, DbPerfStatementSort, DbPerfTable } from "@/gen/api";
import type { Format } from "@/i18n/format";
import { i18n } from "@/i18n/i18n";
import type { TabPlace } from "../types";

// ---- The tab's place ----

export const PERF_VIEWS = ["overview", "activity", "statements", "tables", "replication"] as const;
export type PerfView = (typeof PERF_VIEWS)[number];
export const ACTIVITY_VIEWS = ["sessions", "blocking", "locks"] as const;
export type ActivityView = (typeof ACTIVITY_VIEWS)[number];
export const STATEMENT_SORTS: readonly DbPerfStatementSort[] = ["totalTime", "meanTime", "calls", "rows", "blocksHit", "blocksRead"];

/** What the tab keeps: the views shown, never a statement. */
export interface PerfParams {
  view: PerfView;
  activity: ActivityView;
  relations: "tables" | "indexes";
  order: DbPerfStatementSort;
}

const oneOf = <T extends string>(all: readonly T[], v: unknown): T => all.find((x) => x === v) ?? all[0]!;

export const readPerf = (p: Record<string, unknown>): PerfParams => ({
  view: oneOf(PERF_VIEWS, p["view"]),
  activity: oneOf(ACTIVITY_VIEWS, p["activity"]),
  relations: oneOf(["tables", "indexes"], p["relations"]),
  order: oneOf(STATEMENT_SORTS, p["order"]),
});

export const perfTitle = (): string => i18n.t(($) => $.perf.title, { ns: "db" });
export const perfPlace = (): TabPlace => ({ kind: "db.perf", params: {}, title: perfTitle() });

// ---- Samples and rates ----

/** What the tab remembers. */
export const HISTORY_MS = 15 * 60_000;
/** Samples further apart than this many intervals have a gap between them. */
const GAP = 3;

/** One place on the charts; `null` is not known there. */
export interface PerfPoint {
  t: number;
  /** Per second, since the sample before. */
  transactions: number | null;
  returned: number | null;
  fetched: number | null;
  /** Of the blocks read since the sample before, the share found in the cache, 0 to 1. */
  hit: number | null;
  active: number | null;
  idle: number | null;
  idleInTransaction: number | null;
  hidden: number | null;
}

export interface PerfHistory {
  last: DbPerfSample | null;
  points: readonly PerfPoint[];
}

export const NO_HISTORY: PerfHistory = { last: null, points: [] };

/** Of all blocks asked for, the share found in the cache; `null` when none were. */
export const hitRatio = (hit: number, read: number): number | null => (hit + read > 0 ? hit / (hit + read) : null);

const COUNTERS = ["commits", "rollbacks", "blocksHit", "blocksRead", "rowsReturned", "rowsFetched"] as const;

/** Whether the counters went on counting from `a` to `b`: no reset, no restart, nothing lost in a crash. */
const continues = (a: DbPerfSample, b: DbPerfSample): boolean => a.resetMs === b.resetMs && a.startedMs === b.startedMs && a.database === b.database && COUNTERS.every((c) => b[c] >= a[c]);

/**
 * The history with one more sample. `everyMs` is how often samples were asked for: two that are
 * much further apart (a hidden tab, Pause, a lost connection) leave a gap and no rate, because an
 * average over minutes is not what the chart shows; so does a restart, however short. A counter that
 * started again leaves no rate.
 */
export function addSample(history: PerfHistory, next: DbPerfSample, everyMs: number): PerfHistory {
  const { last, points } = history;
  const elapsed = last ? next.atMs - last.atMs : 0;
  // The same read twice (PostgreSQL 14 and earlier write their statistics late), or a clock set back.
  if (last && elapsed <= 0 && last.startedMs === next.startedMs) return elapsed === 0 ? history : { last: next, points: [] };
  const gap = last !== null && (elapsed > GAP * everyMs || last.startedMs !== next.startedMs);
  const rated = last !== null && !gap && elapsed > 0 && continues(last, next) ? last : null;
  const rate = (of: (s: DbPerfSample) => number) => (rated ? ((of(next) - of(rated)) * 1000) / elapsed : null);
  const point: PerfPoint = {
    t: next.atMs,
    transactions: rate((s) => s.commits + s.rollbacks),
    returned: rate((s) => s.rowsReturned),
    fetched: rate((s) => s.rowsFetched),
    hit: rated ? hitRatio(next.blocksHit - rated.blocksHit, next.blocksRead - rated.blocksRead) : null,
    active: next.active,
    idle: next.idle,
    idleInTransaction: next.idleInTransaction,
    hidden: next.hidden,
  };
  const nothing: PerfPoint = { t: (last?.atMs ?? 0) + elapsed / 2, transactions: null, returned: null, fetched: null, hit: null, active: null, idle: null, idleInTransaction: null, hidden: null };
  return { last: next, points: [...points, ...(gap ? [nothing] : []), point].filter((p) => p.t > next.atMs - HISTORY_MS) };
}

// ---- Who blocks whom ----

/** An idle transaction this old is listed with the blocking ones: it can hold locks and stops vacuum. */
export const IDLE_TRANSACTION_MS = 60_000;

export interface BlockNode {
  pid: number;
  /** Absent for a prepared transaction (pid 0) and for a session past the list's end. */
  session: DbPerfSession | undefined;
  depth: number;
  /** How many sessions wait under it. */
  blocks: number;
}

/**
 * The sessions that hold a lock others wait for, each with the ones that wait under it, every
 * session once: under a blocker that waits itself when it has one, so a queue reads as a chain. Then
 * the old idle transactions that block nobody.
 */
export function blockingTree(sessions: readonly DbPerfSession[]): BlockNode[] {
  const byPid = new Map(sessions.map((s) => [s.pid, s]));
  const waits = (pid: number) => (byPid.get(pid)?.blockedBy.length ?? 0) > 0;
  const under = new Map<number, number[]>();
  for (const s of sessions) {
    if (s.blockedBy.length === 0) continue;
    const parent = s.blockedBy.find((p) => p !== s.pid && waits(p)) ?? s.blockedBy[0]!;
    under.set(parent, [...(under.get(parent) ?? []), s.pid]);
  }
  const out: BlockNode[] = [];
  const seen = new Set<number>();
  const visit = (pid: number, depth: number): number => {
    if (seen.has(pid)) return 0;
    seen.add(pid);
    const node: BlockNode = { pid, session: byPid.get(pid), depth, blocks: 0 };
    out.push(node);
    for (const child of under.get(pid) ?? []) node.blocks += visit(child, depth + 1);
    return node.blocks + 1;
  };
  for (const pid of under.keys()) if (!waits(pid)) visit(pid, 0);
  // Two that wait for each other have no first one, until PostgreSQL ends the deadlock.
  for (const pid of under.keys()) visit(pid, 0);
  for (const s of sessions) if (s.state?.startsWith("idle in transaction") && (s.transactionAgeMs ?? 0) >= IDLE_TRANSACTION_MS) visit(s.pid, 0);
  return out;
}

// ---- Tables ----

/** The share of a table's reads that used an index; `null` when it was never read. */
export const indexShare = (t: DbPerfTable): number | null => hitRatio(t.indexScans, t.sequentialScans);

/** A big table that is read, and mostly from end to end. */
const SCANNED = { bytes: 100 * 1024 * 1024, reads: 100, share: 0.5 };
export const mostlyScanned = (t: DbPerfTable): boolean => (t.sizeBytes ?? 0) >= SCANNED.bytes && t.indexScans + t.sequentialScans >= SCANNED.reads && (indexShare(t) ?? 1) < SCANNED.share;

/** Bytes in the unit a database's size needs: the shared format stops at MiB. */
export function sizeText(f: Format, bytes: number): string {
  const [unit, size] = bytes >= 1024 ** 4 ? ["TiB", 1024 ** 4] : ["GiB", 1024 ** 3];
  return bytes >= 1024 ** 3 ? `${f.number(bytes / Number(size), { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${unit}` : f.bytes(bytes);
}
