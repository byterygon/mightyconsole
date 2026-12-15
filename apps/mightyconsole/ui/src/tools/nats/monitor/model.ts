// The Monitor's data (DOC-28 §3.2 to §3.4, "Wire as built"): the `jsonl` lines of
// `nats.monitor.watch` (the server's `Header`, `StreamRow`, `ConsumerRow` and `MonitorEvent` in
// `server/src/tools/nats/monitor/poller.rs`; not in the generated API, as Docker's events), the
// state they build, and the grid's order and filters. Pure: the tab feeds it whole groups.
import type { NatsAccountInfo } from "@/gen/api";

export type Level = "ok" | "warning" | "critical";
export type RuleId = "nearLimit" | "quiet" | "replicas" | "sourceBehind" | "backlogGrows" | "ackPending" | "redeliveries" | "deadLetters" | "idleWithWork" | "paused";
export type RulesFrom = "builtIn" | "profile" | "stream";

/** A rule that fired: what was measured, against which threshold and limit. */
export interface Finding {
  rule: RuleId;
  level: Level;
  /** `messages`, `bytes`, `age`, `sinceLastMs`, `replica`, `noLeader`, `lag`, `activeMs`, `pending`, `drainMs`, `ackPending`, `redelivered`, `redeliveryRate`, `deadLetters`, `idleMs`, `paused`. */
  measure: string;
  value: number;
  threshold?: number;
  limit?: number;
  name?: string;
}

export interface LimitUse {
  measure: "messages" | "bytes" | "age";
  used: number;
  limit: number;
  percent: number;
}

export interface Peer {
  name: string;
  current: boolean;
  offline: boolean;
  activeMs: number;
  lag?: number;
}

export interface Source {
  name: string;
  mirror: boolean;
  lag: number;
  activeMs?: number;
}

export type Drain = { kind: "empty" } | { kind: "ms"; ms: number } | { kind: "never" } | { kind: "unknown" };

/** A sparkline point: unix milliseconds and the value. */
export type Point = [number, number];

export interface StreamRow {
  name: string;
  level: Level;
  consumersLevel: Level;
  findings: Finding[];
  rulesFrom: RulesFrom;
  messages: number;
  bytes: number;
  lastSeq: number;
  inflow?: number;
  limit?: LimitUse;
  discardNew: boolean;
  lastMs?: number;
  replicas: number;
  cluster?: { leader?: string; replicas: Peer[] };
  sources: Source[];
  consumerCount: number;
  backing: boolean;
  createdMs: number;
  sampledMs: number;
  /** Inflow over the last hour, a point a minute and the newest sample last. */
  series: Point[];
}

export interface ConsumerRow {
  stream: string;
  name: string;
  level: Level;
  findings: Finding[];
  pending: number;
  ackPending: number;
  /** `<= 0` is unlimited. */
  maxAckPending: number;
  redelivered: number;
  waiting: number;
  ackRate?: number;
  drain: Drain;
  lastActiveMs?: number;
  paused: boolean;
  deadLetters: number;
  createdMs: number;
  sampledMs: number;
  /** Pending over the last hour. */
  series: Point[];
}

export interface MonitorEvent {
  seq: number;
  tMs: number;
  /** `CONSUMER.MAX_DELIVERIES`, `CONSUMER.MSG_TERMINATED`, `STREAM.LEADER_ELECTED`… */
  kind: string;
  stream?: string;
  consumer?: string;
  streamSeq?: number;
  deliveries?: number;
  advisory?: unknown;
}

export interface Header {
  version: number;
  tMs: number;
  /** The last tick that read the streams: `tMs` while the rows are current, absent before the first. */
  goodMs?: number;
  source: string;
  intervalMs: number;
  skipped: number;
  error?: string;
  account?: NatsAccountInfo;
  leftOut: { streams: number; consumers: number };
  warnings: number;
  criticals: number;
  eventsDenied: boolean;
}

/** One line of the watch. */
export type Line =
  | { t: "begin"; full: boolean; header: Header }
  | ({ t: "stream" } & Record<string, unknown>)
  | ({ t: "consumer" } & Record<string, unknown>)
  | { t: "streamRemoved"; name: string }
  | { t: "consumerRemoved"; stream: string; name: string }
  | ({ t: "event" } & MonitorEvent)
  | { t: "end"; version: number };

export interface MonitorState {
  header: Header | null;
  streams: ReadonlyMap<string, StreamRow>;
  /** By `consumerKey(stream, name)`. */
  consumers: ReadonlyMap<string, ConsumerRow>;
  /** Oldest first. */
  events: readonly MonitorEvent[];
}

export const EMPTY_STATE: MonitorState = { header: null, streams: new Map(), consumers: new Map(), events: [] };

/** Events kept, as the server (§3.6). */
export const MAX_EVENTS = 10_000;
/** Sparkline points kept: one hour at a point a minute. */
export const SERIES_POINTS = 60;
const HOUR_MS = 3_600_000;

export const consumerKey = (stream: string, name: string) => `${stream}\u0000${name}`;

/** Gathers lines into whole updates: a group can span chunks, and is applied only at its `end`. */
export class Groups {
  private open: Line[] | null = null;

  /** The groups the lines complete. */
  push(lines: readonly Line[]): Line[][] {
    const done: Line[][] = [];
    for (const line of lines) {
      if (line.t === "begin") this.open = [line];
      else if (this.open) {
        this.open.push(line);
        if (line.t === "end") {
          done.push(this.open);
          this.open = null;
        }
      }
    }
    return done;
  }
}

/** A row with a delta's fields laid over it: absent stays, `null` goes. */
function merged<T extends object>(prev: T | undefined, fields: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(prev ?? {}) };
  for (const [k, v] of Object.entries(fields)) {
    if (k === "t") continue;
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out as T;
}

/** The series with the newest sample: points stay a minute apart, the last one is always the newest. */
export function withPoint(series: readonly Point[], point: Point): Point[] {
  const out = [...series];
  const before = out.at(-2);
  if (out.length >= 2 && before && point[0] - before[0] < 60_000) out[out.length - 1] = point;
  else out.push(point);
  const from = point[0] - HOUR_MS;
  while (out.length > SERIES_POINTS || (out.length > 0 && out[0]![0] < from)) out.shift();
  return out;
}

function seriesOf(v: unknown): Point[] {
  return Array.isArray(v) ? (v.filter((p) => Array.isArray(p) && p.length === 2) as Point[]) : [];
}

/** Applies one whole update (`begin` … `end`). Rows that did not change keep their identity. */
export function applyGroup(prev: MonitorState, group: readonly Line[]): MonitorState {
  const begin = group[0];
  if (!begin || begin.t !== "begin") return prev;
  const full = begin.full;
  const streams = new Map(full ? [] : prev.streams);
  const consumers = new Map(full ? [] : prev.consumers);
  let events = full ? [] : [...prev.events];
  const lastSeq = events.at(-1)?.seq ?? -1;
  for (const line of group) {
    switch (line.t) {
      case "stream": {
        const name = String(line["name"]);
        if (full) {
          streams.set(name, { ...merged<StreamRow>(undefined, line), series: seriesOf(line["series"]) });
          break;
        }
        const old = streams.get(name);
        const row = merged<StreamRow>(old, line);
        if (old && row.sampledMs !== old.sampledMs && row.inflow !== undefined) row.series = withPoint(old.series, [row.sampledMs, row.inflow]);
        else row.series = old?.series ?? [];
        streams.set(name, row);
        break;
      }
      case "consumer": {
        const key = consumerKey(String(line["stream"]), String(line["name"]));
        if (full) {
          consumers.set(key, { ...merged<ConsumerRow>(undefined, line), series: seriesOf(line["series"]) });
          break;
        }
        const old = consumers.get(key);
        const row = merged<ConsumerRow>(old, line);
        row.series = old && row.sampledMs !== old.sampledMs ? withPoint(old.series, [row.sampledMs, row.pending]) : (old?.series ?? []);
        consumers.set(key, row);
        break;
      }
      case "streamRemoved":
        streams.delete(line.name);
        for (const key of [...consumers.keys()]) if (key.startsWith(`${line.name}\u0000`)) consumers.delete(key);
        break;
      case "consumerRemoved":
        consumers.delete(consumerKey(line.stream, line.name));
        break;
      case "event": {
        if (!full && line.seq <= lastSeq) break;
        const { t: _t, ...event } = line;
        events.push(event);
        break;
      }
      default:
        break;
    }
  }
  if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
  return { header: begin.header, streams, consumers, events };
}

// ---- Order and filters (§3.2) ----------------------------------------------------------------

export const RANK: Record<Level, number> = { critical: 0, warning: 1, ok: 2 };
export const worse = (a: Level, b: Level): Level => (RANK[a] <= RANK[b] ? a : b);

export interface GridFilter {
  text: string;
  problemsOnly: boolean;
  /** A KPI tile pressed: only rows at this level (a stream stays for a consumer at it). */
  level: "warning" | "critical" | null;
  backing: boolean;
  pinned: ReadonlySet<string>;
}

export interface GridStream {
  row: StreamRow;
  pinned: boolean;
  /** Its consumers shown, worst first. */
  consumers: ConsumerRow[];
  /** Consumers left out by the filter. */
  hidden: number;
}

/** The consumers of each stream, from the state's map. */
export function consumersByStream(consumers: ReadonlyMap<string, ConsumerRow>): Map<string, ConsumerRow[]> {
  const out = new Map<string, ConsumerRow[]>();
  for (const c of consumers.values()) {
    const list = out.get(c.stream);
    if (list) list.push(c);
    else out.set(c.stream, [c]);
  }
  return out;
}

const byLevelThenName = <T extends { name: string }>(level: (x: T) => Level) => (a: T, b: T) => RANK[level(a)] - RANK[level(b)] || a.name.localeCompare(b.name);

/** The grid's streams: pinned first, then by status (the stream's or its worst consumer's), then by name. */
export function gridRows(state: MonitorState, filter: GridFilter): GridStream[] {
  const byStream = consumersByStream(state.consumers);
  const text = filter.text.trim().toLowerCase();
  const keep = (level: Level) => (filter.level ? level === filter.level : filter.problemsOnly ? level !== "ok" : true);
  const out: GridStream[] = [];
  for (const row of state.streams.values()) {
    if (row.backing && !filter.backing) continue;
    const all = byStream.get(row.name) ?? [];
    const nameHit = text === "" || row.name.toLowerCase().includes(text);
    const shown = all.filter((c) => keep(c.level) && (nameHit || c.name.toLowerCase().includes(text)));
    if (!nameHit && shown.length === 0) continue;
    if (!keep(row.level) && shown.length === 0 && (filter.level !== null || filter.problemsOnly)) continue;
    shown.sort(byLevelThenName((c) => c.level));
    out.push({ row, pinned: filter.pinned.has(row.name), consumers: shown, hidden: all.length - shown.length });
  }
  const stat = (s: GridStream) => worse(s.row.level, s.row.consumersLevel);
  return out.sort((a, b) => Number(b.pinned) - Number(a.pinned) || RANK[stat(a)] - RANK[stat(b)] || a.row.name.localeCompare(b.row.name));
}

/** A subject that takes dead-letter advisories (§3.7): such a stream carries a badge. */
export function capturesDeadLetters(subjects: readonly string[]): boolean {
  return subjects.some((s) => s.startsWith("$JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES") || s.startsWith("$JS.EVENT.ADVISORY.CONSUMER.MSG_TERMINATED") || s === "$JS.EVENT.ADVISORY.>" || s === "$JS.EVENT.ADVISORY.CONSUMER.>");
}
