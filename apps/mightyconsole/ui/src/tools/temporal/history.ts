// A workflow's history read for the screens (Mightyconsole spec §9.3): the events as Timeline
// lanes and items, one line of summary per event, and the input and result. Pure, over the
// `HistoryEvent`s the server sends (payloads already decoded); nothing here knows the network.
import type { EventCategory, HistoryEvent } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { formatDecimal } from "./format";

/**
 * The words of an item's state. The state itself stays the English word (the code reads it); an
 * unknown one (a pending activity's, from the server) shows as written.
 */
const STATE_TEXT = {
  Scheduled: () => i18n.t(($) => $.state.scheduled, { ns: "temporal" }),
  Started: () => i18n.t(($) => $.state.started, { ns: "temporal" }),
  Running: () => i18n.t(($) => $.state.running, { ns: "temporal" }),
  Completed: () => i18n.t(($) => $.state.completed, { ns: "temporal" }),
  Failed: () => i18n.t(($) => $.state.failed, { ns: "temporal" }),
  "Timed out": () => i18n.t(($) => $.state.timedOut, { ns: "temporal" }),
  Canceled: () => i18n.t(($) => $.state.canceled, { ns: "temporal" }),
  Terminated: () => i18n.t(($) => $.state.terminated, { ns: "temporal" }),
  "Failed to start": () => i18n.t(($) => $.state.failedToStart, { ns: "temporal" }),
  Waiting: () => i18n.t(($) => $.state.waiting, { ns: "temporal" }),
  Fired: () => i18n.t(($) => $.state.fired, { ns: "temporal" }),
  Starting: () => i18n.t(($) => $.state.starting, { ns: "temporal" }),
  Received: () => i18n.t(($) => $.state.received, { ns: "temporal" }),
  Rejected: () => i18n.t(($) => $.state.rejected, { ns: "temporal" }),
  Accepted: () => i18n.t(($) => $.state.accepted, { ns: "temporal" }),
  Recorded: () => i18n.t(($) => $.state.recorded, { ns: "temporal" }),
  Retrying: () => i18n.t(($) => $.state.retrying, { ns: "temporal" }),
  "Continued as new": () => i18n.t(($) => $.state.continuedAsNew, { ns: "temporal" }),
  Closed: () => i18n.t(($) => $.state.closed, { ns: "temporal" }),
  Initiated: () => i18n.t(($) => $.state.initiated, { ns: "temporal" }),
  "Cancel requested": () => i18n.t(($) => $.state.cancelRequested, { ns: "temporal" }),
  "Pause requested": () => i18n.t(($) => $.state.pauseRequested, { ns: "temporal" }),
  Paused: () => i18n.t(($) => $.state.paused, { ns: "temporal" }),
  Pending: () => i18n.t(($) => $.state.pending, { ns: "temporal" }),
} as const satisfies Record<string, () => string>;

export const stateText = (state: string): string => (state in STATE_TEXT ? STATE_TEXT[state as keyof typeof STATE_TEXT]() : state);

/** "3 payloads" of an event's input or result. */
export function payloadCount(value: unknown): string {
  const count = Array.isArray(value) ? value.length : value === undefined || value === null ? 0 : 1;
  return i18n.t(($) => $.summary.payloads, { ns: "temporal", count });
}

type Attributes = Record<string, unknown>;

const obj = (value: unknown): Attributes => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Attributes) : {});
const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const num = (value: unknown): number | null => (typeof value === "number" ? value : null);

/** `attributes.a.b` as text, or "". */
const at = (attributes: Attributes, ...path: string[]): string => {
  let value: unknown = attributes;
  for (const key of path) value = obj(value)[key];
  return text(value);
};

/** An event's time in ms; events without a valid time sit at 0. */
export function eventMs(event: HistoryEvent): number {
  const ms = event.eventTime ? Date.parse(event.eventTime) : Number.NaN;
  return Number.isNaN(ms) ? 0 : ms;
}

/** The failure message of an attributes object, or "". */
export function failureMessage(attributes: Attributes): string {
  return at(attributes, "failure", "message");
}

/** `CamelCase` split into words: "ActivityTaskScheduled" -> "Activity task scheduled". */
export function eventTitle(eventType: string): string {
  const words = eventType.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** One line about an event: what it concerns, for the History table. */
export function eventSummary(event: HistoryEvent): string {
  const a = event.attributes;
  const parts: string[] = [];
  const add = (value: string, words: (value: string) => string = (v) => v) => {
    if (value) parts.push(words(value));
  };
  const on = (queue: string) => i18n.t(($) => $.summary.on, { ns: "temporal", queue });
  const named = (id: string) => i18n.t(($) => $.summary.id, { ns: "temporal", id });
  const by = (identity: string) => i18n.t(($) => $.summary.by, { ns: "temporal", identity });
  switch (event.eventType) {
    case "WorkflowExecutionStarted":
      add(at(a, "workflowType", "name"));
      add(at(a, "taskQueue", "name"), on);
      break;
    case "WorkflowExecutionCompleted":
      break;
    case "WorkflowExecutionFailed":
    case "ActivityTaskFailed":
    case "ChildWorkflowExecutionFailed":
    case "WorkflowTaskFailed":
      add(failureMessage(a));
      break;
    case "WorkflowExecutionSignaled":
      add(at(a, "signalName"));
      break;
    case "WorkflowExecutionCancelRequested":
    case "WorkflowExecutionTerminated":
      add(at(a, "cause") || at(a, "reason"));
      break;
    case "ActivityTaskScheduled":
      add(at(a, "activityType", "name"));
      add(at(a, "activityId"), named);
      break;
    case "ActivityTaskStarted":
      add(at(a, "attempt"), (attempt) => i18n.t(($) => $.summary.attempt, { ns: "temporal", attempt }));
      add(at(a, "identity"), by);
      // The attempt before this one failed: the history keeps only that failure (TSK-222).
      add(at(a, "lastFailure", "message"), (message) => i18n.t(($) => $.summary.lastFailure, { ns: "temporal", message }));
      break;
    case "ActivityTaskCompleted":
    case "ActivityTaskCanceled":
    case "ActivityTaskTimedOut":
      add(at(a, "scheduledEventId"), (id) => i18n.t(($) => $.summary.scheduledAt, { ns: "temporal", id }));
      break;
    case "TimerStarted":
      add(at(a, "timerId"));
      add(at(a, "startToFireTimeout"), (span) => i18n.t(($) => $.summary.firesIn, { ns: "temporal", span }));
      break;
    case "TimerFired":
    case "TimerCanceled":
      add(at(a, "timerId"));
      break;
    case "StartChildWorkflowExecutionInitiated":
      add(at(a, "workflowType", "name"));
      add(at(a, "workflowId"), named);
      break;
    case "ChildWorkflowExecutionStarted":
    case "ChildWorkflowExecutionCompleted":
      add(at(a, "workflowType", "name"));
      add(at(a, "workflowExecution", "workflowId"), named);
      break;
    case "WorkflowTaskScheduled":
      add(at(a, "taskQueue", "name"), on);
      break;
    case "WorkflowTaskStarted":
      add(at(a, "identity"), by);
      break;
    case "MarkerRecorded":
      add(at(a, "markerName"));
      break;
    case "UpsertWorkflowSearchAttributes":
      add(Object.keys(obj(a["searchAttributes"])).join(", "));
      break;
    default:
      if (event.eventType.startsWith("WorkflowExecutionUpdate")) add(at(a, "acceptedRequest", "input", "name") || at(a, "updateId"));
  }
  return parts.join(" ");
}

/** The categories the History filter offers, in the order of the spec. */
export const CATEGORIES: readonly EventCategory[] = ["Workflow", "WorkflowTask", "Activity", "Timer", "ChildWorkflow", "Signal", "Update", "Marker", "Other"];

const CLOSING: Record<string, ItemStatus> = {
  WorkflowExecutionCompleted: "success",
  WorkflowExecutionContinuedAsNew: "info",
  WorkflowExecutionFailed: "danger",
  WorkflowExecutionTimedOut: "warning",
  WorkflowExecutionCanceled: "neutral",
  WorkflowExecutionTerminated: "warning",
};

/** Whether the history shows the run closed. */
export function isClosed(events: readonly HistoryEvent[]): boolean {
  return events.some((e) => e.eventType in CLOSING);
}

/** What a lane holds; the Timeline's filter chips go by it. */
export type LaneKind = "workflow" | "workflowTask" | "activity" | "timer" | "child" | "signal" | "update" | "marker";

const WHAT_TEXT = {
  task: (id: number) => i18n.t(($) => $.what.task, { ns: "temporal", id }),
  activity: (id: number) => i18n.t(($) => $.what.activity, { ns: "temporal", id }),
  timer: (id: number) => i18n.t(($) => $.what.timer, { ns: "temporal", id }),
  child: (id: number) => i18n.t(($) => $.what.child, { ns: "temporal", id }),
  signal: (id: number) => i18n.t(($) => $.what.signal, { ns: "temporal", id }),
  update: (id: number) => i18n.t(($) => $.what.update, { ns: "temporal", id }),
  marker: (id: number) => i18n.t(($) => $.what.marker, { ns: "temporal", id }),
} as const;
/** A thing's kind and first event: "activity 18". */
const whatText = (kind: keyof typeof WHAT_TEXT, eventId: number): string => WHAT_TEXT[kind](eventId);

/** A Timeline lane, as `packages/ui`'s Timeline takes it (the app adds the icon by `kind`). */
export interface Lane {
  id: string;
  label: string;
  /** The muted words after the label: "activity 5", "4 tasks", "signal 13". */
  detail: string;
  kind: LaneKind;
}
export type ItemStatus = "running" | "success" | "danger" | "warning" | "info" | "neutral";
export type ItemShape = "bar" | "hatched" | "dashed" | "tick" | "diamond" | "pin";
/** A Timeline item, as `packages/ui`'s Timeline takes it. */
export interface Item {
  id: string;
  laneId: string;
  start: number;
  end: number | null;
  status: ItemStatus;
  label: string;
  shape?: ItemShape;
  caption?: string;
  /** Failure marks (TSK-222, DOC-21 OQ 128). */
  marks?: ItemMark[];
}

/** A failure's mark on the Timeline, as `packages/ui`'s Timeline takes it. */
export interface ItemMark {
  id: string;
  at: number;
  tone: "danger" | "warning";
  /** False: the failure came some time before `at` (the next attempt's start). */
  exact: boolean;
  label: string;
}

/**
 * One failure of an item (TSK-222, DOC-21 OQ 128 to 131): what the history knows of it. The
 * history says when only the last attempt's failure came; an attempt before it is known by the
 * next attempt's `ActivityTaskStarted.lastFailure`, at that event's time (`exact: false`).
 */
export interface FailureRecord {
  /** The mark's id: `f<event>` from the history, `p<activity>` from the pending activity. */
  id: string;
  /** The event that tells of it (the one to select in History). */
  eventId: number;
  at: number;
  exact: boolean;
  tone: "danger" | "warning";
  /** The attempt that failed, when known. */
  attempt?: number;
  type?: string;
  message: string;
  nonRetryable: boolean;
  /** The failure as the history has it (cause chain, stack), when it has one. */
  raw?: Record<string, unknown>;
}

/** A failure with the item it belongs to, in the Timeline's failure list. */
export interface FailureRef {
  itemId: string;
  failure: FailureRecord;
}

/** What the strip under the Timeline says about a selected item. */
export interface ItemInfo {
  /** The thing's name: the activity type, the timer id, the signal name. */
  name: string;
  /** Its kind and first event: "activity 18". */
  what: string;
  /** "Completed", "Failed", "Retrying", "Running", "Fired"... */
  state: string;
  status: ItemStatus;
  start: number;
  end: number | null;
  /** Its lane's kind. */
  kind: LaneKind;
  /** The events it covers (first and last ids), for "Events 18–20 in History". */
  firstEventId: number;
  lastEventId: number;
  /** Every event of it, in history order: scheduled, started, closed; the Timeline's pane lists them. */
  eventIds: number[];
  attempt?: number;
  maximumAttempts?: number;
  taskQueue?: string;
  failure?: { type?: string; message: string; nonRetryable: boolean };
  /** Every failure of it known, in time order (TSK-222). */
  failures?: FailureRecord[];
}

export interface TimelineData {
  lanes: Lane[];
  items: Item[];
  /** By item id. */
  info: Map<string, ItemInfo>;
  /** How many of each kind: lanes for activities, timers and children; events for the rest. */
  counts: Record<LaneKind, number>;
  /** The item each event belongs to (event id → item id), so an event picked in History selects its item. */
  itemOfEvent: Map<number, string>;
  /** Every failure of the loaded history, in time order. */
  failures: FailureRef[];
}

/** An item's facts as a case of buildTimeline starts them; `add` fills in the rest. */
type NewInfo = Omit<ItemInfo, "kind" | "eventIds">;

export interface TimelineOptions {
  /** The workflow lane's name; "Workflow" when absent. */
  workflowId?: string | undefined;
  /** `WorkflowDetail.pendingActivities`: the attempt and last failure of open activities (history only has them once they close). */
  pending?: readonly Record<string, unknown>[] | undefined;
  /** The clock for open items' "so far". */
  now?: number | undefined;
}

/** "850 ms", "1.67 s", "11.8 s", "12m 4s", "30m", "2h 5m", "3d 4h": a duration for a caption. */
export function spanText(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 10_000) return `${formatDecimal(ms / 1000, 2)} s`;
  if (ms < 60_000) return `${formatDecimal(ms / 1000, 1)} s`;
  const s = Math.round(ms / 1000);
  const two = (big: number, bigUnit: string, small: number, smallUnit: string) => `${big}${bigUnit}${small > 0 ? ` ${small}${smallUnit}` : ""}`;
  if (s < 3600) return two(Math.floor(s / 60), "m", s % 60, "s");
  const m = Math.round(s / 60);
  if (m < 1440) return two(Math.floor(m / 60), "h", m % 60, "m");
  const h = Math.round(m / 60);
  return two(Math.floor(h / 24), "d", h % 24, "h");
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** A local clock time: "10:43:30", or "10:43:30.004" with `ms`. */
export function clockText(t: number, ms = false): string {
  const d = new Date(t);
  const hms = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  return ms ? `${hms}.${pad(d.getMilliseconds(), 3)}` : hms;
}

/** A protobuf JSON Duration ("1800s", "0.5s") in ms, or null. */
export function durationMs(value: unknown): number | null {
  const m = /^(\d+(?:\.\d+)?)s$/.exec(text(value));
  return m ? Math.round(Number(m[1]) * 1000) : null;
}

/** The failure of an attributes object as the strip shows it, or undefined. */
function failureOf(value: unknown): ItemInfo["failure"] {
  const f = obj(value);
  const message = text(f["message"]);
  if (!message) return undefined;
  const info = obj(f["applicationFailureInfo"]);
  const type = text(info["type"]);
  return { message, nonRetryable: info["nonRetryable"] === true, ...(type ? { type } : {}) };
}

/** A pending activity's time field (RFC 3339, or protobuf JSON `{ seconds }`), in ms, or null. */
export function timeMs(value: unknown): number | null {
  if (typeof value === "string") {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }
  const raw = obj(value)["seconds"];
  const seconds = typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : null;
  return seconds === null || Number.isNaN(seconds) ? null : seconds * 1000;
}

/** The events that are failures, by tone (DOC-21 OQ 129): canceled and terminated are not. */
const FAILURE_EVENTS: Record<string, "danger" | "warning"> = {
  ActivityTaskFailed: "danger",
  ActivityTaskTimedOut: "warning",
  ChildWorkflowExecutionFailed: "danger",
  ChildWorkflowExecutionTimedOut: "warning",
  StartChildWorkflowExecutionFailed: "danger",
  WorkflowTaskFailed: "danger",
  WorkflowTaskTimedOut: "warning",
  WorkflowExecutionFailed: "danger",
  WorkflowExecutionTimedOut: "warning",
};

/** "TIMEOUT_TYPE_START_TO_CLOSE" in words: "start to close". */
const timeoutWords = (value: string): string => value.replace(/^TIMEOUT_TYPE_/, "").replace(/_/g, " ").toLowerCase();

/** A failure as a record: the worker's type and message, a time-out's own words when it has none. */
function failureRecord(base: { id: string; eventId: number; at: number; exact: boolean; tone: "danger" | "warning"; attempt?: number | null }, failure: Attributes, timeoutType = ""): FailureRecord {
  const info = obj(failure["applicationFailureInfo"]);
  const timeout = text(obj(failure["timeoutFailureInfo"])["timeoutType"]) || timeoutType;
  const out: FailureRecord = { id: base.id, eventId: base.eventId, at: base.at, exact: base.exact, tone: base.tone, message: text(failure["message"]) || (timeout ? timeoutWords(timeout) : ""), nonRetryable: info["nonRetryable"] === true };
  const type = base.tone === "warning" ? stateText("Timed out") : text(info["type"]);
  if (type) out.type = type;
  if (base.attempt) out.attempt = base.attempt;
  if (Object.keys(failure).length > 0) out.raw = failure;
  return out;
}

/** "Type: message", and "before 10:43:30.088" for a ring: the mark's hover text and the pane's row title. */
export function failureSummary(f: FailureRecord): string {
  const line = `${f.type ? `${f.type}: ` : ""}${f.message}`;
  return f.exact ? line : i18n.t(($) => $.failure.before, { ns: "temporal", summary: line, time: clockText(f.at, true) });
}

const ACTIVITY_END: Record<string, [ItemStatus, string]> = {
  ActivityTaskCompleted: ["success", "Completed"],
  ActivityTaskFailed: ["danger", "Failed"],
  ActivityTaskTimedOut: ["warning", "Timed out"],
  ActivityTaskCanceled: ["neutral", "Canceled"],
};
const CHILD_END: Record<string, [ItemStatus, string]> = {
  ChildWorkflowExecutionCompleted: ["success", "Completed"],
  ChildWorkflowExecutionFailed: ["danger", "Failed"],
  ChildWorkflowExecutionTimedOut: ["warning", "Timed out"],
  ChildWorkflowExecutionCanceled: ["neutral", "Canceled"],
  ChildWorkflowExecutionTerminated: ["warning", "Terminated"],
  StartChildWorkflowExecutionFailed: ["danger", "Failed to start"],
};
export const CLOSE_WORD: Record<string, string> = {
  WorkflowExecutionCompleted: "Completed",
  WorkflowExecutionContinuedAsNew: "Continued as new",
  WorkflowExecutionFailed: "Failed",
  WorkflowExecutionTimedOut: "Timed out",
  WorkflowExecutionCanceled: "Canceled",
  WorkflowExecutionTerminated: "Terminated",
};
const NO_COUNTS: Record<LaneKind, number> = { workflow: 0, workflowTask: 0, activity: 0, timer: 0, child: 0, signal: 0, update: 0, marker: 0 };

/** The facts an open activity has before the pending activities speak (TSK-109: they are applied when the view is read). */
interface OpenActivity {
  item: Item;
  meta: ItemInfo;
  activityId: string;
  /** Its state from the history alone: "Scheduled" or "Running". */
  state: string;
  maximumAttempts?: number;
}

/**
 * The Timeline of a history, as the mockup draws it: one lane per thing in the order of its first
 * event (the workflow, its workflow tasks as ticks, each activity, timer and child workflow, each
 * signal, update and marker name), each item shaped by kind and captioned with its state and
 * duration. Open activities read their attempt and last failure from the pending activities:
 * one past its first attempt is drawn hatched, "Retrying · attempt 3 of 5". Items still open have `end: null`.
 *
 * Built one event at a time in history order (TSK-109): `add` costs the same however long the
 * history is, and `view` touches the open items only (their captions grow with the clock, and the
 * pending activities change their state). The arrays are kept and changed in place.
 */
export class TimelineBuilder {
  readonly lanes: Lane[] = [];
  readonly items: Item[] = [];
  readonly info = new Map<string, ItemInfo>();
  readonly counts: Record<LaneKind, number> = { ...NO_COUNTS };
  readonly itemOfEvent = new Map<number, string>();
  private readonly laneByKey = new Map<string, Lane>();
  private readonly byEvent = new Map<number, Item>();
  private readonly startedAttempt = new Map<number, number>();
  private readonly groupCount = new Map<string, number>();
  /** Items without an end, whose captions follow the clock. */
  private readonly open = new Set<Item>();
  private readonly activities = new Map<Item, OpenActivity>();
  private readonly itemById = new Map<string, Item>();
  /** The failures the history tells of, in event order. */
  private readonly failureList: FailureRef[] = [];
  private workflow: Item | undefined;
  private last = 0;

  constructor(private readonly workflowId = "") {}

  /** The time of the last event added. */
  get lastTime(): number {
    return this.last;
  }

  private lane(key: string, kind: LaneKind, label: string, detail: string): Lane {
    let l = this.laneByKey.get(key);
    if (!l) {
      l = { id: key, label, detail, kind };
      this.laneByKey.set(key, l);
      this.lanes.push(l);
    }
    return l;
  }

  private put(item: Item, meta: NewInfo, eventId: number, kind: LaneKind): ItemInfo {
    this.items.push(item);
    this.itemById.set(item.id, item);
    const info: ItemInfo = { ...meta, kind, eventIds: [eventId] };
    this.info.set(item.id, info);
    this.byEvent.set(eventId, item);
    this.itemOfEvent.set(eventId, item.id);
    if (item.end === null) this.open.add(item);
    return info;
  }

  /** Another event of an item. */
  private also(item: Item, meta: ItemInfo, eventId: number) {
    meta.lastEventId = eventId;
    meta.eventIds.push(eventId);
    this.itemOfEvent.set(eventId, item.id);
  }

  // Signals, updates and markers share a lane by name: "signal 13" for one, "3 signals" for more.
  private grouped(kind: "signal" | "update" | "marker", name: string, eventId: number): Lane {
    const key = `${kind}:${name}`;
    const n = (this.groupCount.get(key) ?? 0) + 1;
    this.groupCount.set(key, n);
    const l = this.lane(key, kind, name, whatText(kind, eventId));
    if (n > 1) l.detail = kind === "signal" ? i18n.t(($) => $.lane.signals, { ns: "temporal", count: n }) : kind === "update" ? i18n.t(($) => $.lane.updates, { ns: "temporal", count: n }) : i18n.t(($) => $.lane.markers, { ns: "temporal", count: n });
    this.counts[kind] += 1;
    return l;
  }

  private close(eventId: number, t: number, status: ItemStatus, state: string, lastEventId: number, failure?: ItemInfo["failure"]) {
    const item = this.byEvent.get(eventId);
    const meta = item ? this.info.get(item.id) : undefined;
    if (!item || !meta) return null;
    item.end = t;
    item.status = status;
    meta.end = t;
    meta.status = status;
    meta.state = state;
    this.also(item, meta, lastEventId);
    if (failure) meta.failure = failure;
    this.open.delete(item);
    this.activities.delete(item);
    return { item, meta };
  }

  /** Tells an item of one of its failures: its list, its mark and the run's list. */
  private record(itemId: string, failure: FailureRecord, history = true) {
    const item = this.itemById.get(itemId);
    const meta = this.info.get(itemId);
    if (!item || !meta) return;
    (meta.failures ??= []).push(failure);
    (item.marks ??= []).push({ id: failure.id, at: failure.at, tone: failure.tone, exact: failure.exact, label: failureSummary(failure) });
    if (history) this.failureList.push({ itemId, failure });
  }

  /** The failure an event tells of, and the one `ActivityTaskStarted` keeps of the attempt before. */
  private failures(event: HistoryEvent, t: number): void {
    const a = event.attributes;
    const id = event.eventId;
    const itemId = this.itemOfEvent.get(id);
    if (!itemId) return;
    const tone = FAILURE_EVENTS[event.eventType];
    if (tone) {
      const scheduled = num(a["scheduledEventId"]);
      const attempt = scheduled === null ? null : (this.startedAttempt.get(scheduled) ?? null);
      this.record(itemId, failureRecord({ id: `f${id}`, eventId: id, at: t, exact: true, tone, attempt }, obj(a["failure"]), at(a, "timeoutType")));
    } else if (event.eventType === "ActivityTaskStarted") {
      const last = obj(a["lastFailure"]);
      if (Object.keys(last).length === 0) return;
      const attempt = num(a["attempt"]);
      const timedOut = Object.keys(obj(last["timeoutFailureInfo"])).length > 0;
      this.record(itemId, failureRecord({ id: `f${id}`, eventId: id, at: t, exact: false, tone: timedOut ? "warning" : "danger", attempt: attempt && attempt > 1 ? attempt - 1 : null }, last));
    } else if (event.eventType === "WorkflowExecutionUpdateCompleted") {
      const failure = obj(obj(a["outcome"])["failure"]);
      if (Object.keys(failure).length > 0) this.record(itemId, failureRecord({ id: `f${id}`, eventId: id, at: t, exact: true, tone: "danger" }, failure));
    }
  }

  /** The next event of the history, in order. */
  add(event: HistoryEvent): void {
    this.event(event);
    this.failures(event, eventMs(event));
  }

  private event(event: HistoryEvent): void {
    const t = eventMs(event);
    this.last = t;
    const a = event.attributes;
    const id = event.eventId;
    const counts = this.counts;
    switch (event.eventType) {
      case "WorkflowExecutionStarted": {
        const name = this.workflowId || at(a, "workflowType", "name") || i18n.t(($) => $.lane.workflow, { ns: "temporal" });
        const l = this.lane("workflow", "workflow", name, i18n.t(($) => $.what.workflow, { ns: "temporal" }));
        counts.workflow = 1;
        const item: Item = { id: `e${id}`, laneId: l.id, start: t, end: null, status: "running", label: name };
        this.put(item, { name, what: i18n.t(($) => $.what.workflow, { ns: "temporal" }), state: "Running", status: "running", start: t, end: null, firstEventId: id, lastEventId: id, taskQueue: at(a, "taskQueue", "name") }, id, "workflow");
        this.workflow = item;
        break;
      }
      case "WorkflowTaskScheduled": {
        const l = this.lane("workflowTask", "workflowTask", i18n.t(($) => $.lane.workflowTasks, { ns: "temporal" }), "");
        counts.workflowTask += 1;
        l.detail = i18n.t(($) => $.lane.tasks, { ns: "temporal", count: counts.workflowTask });
        this.put({ id: `e${id}`, laneId: l.id, start: t, end: t, status: "neutral", label: i18n.t(($) => $.lane.workflowTaskN, { ns: "temporal", id }), shape: "tick" }, { name: i18n.t(($) => $.lane.workflowTask, { ns: "temporal" }), what: whatText("task", id), state: "Scheduled", status: "neutral", start: t, end: null, firstEventId: id, lastEventId: id, taskQueue: at(a, "taskQueue", "name") }, id, "workflowTask");
        break;
      }
      case "WorkflowTaskStarted":
      case "WorkflowTaskCompleted":
      case "WorkflowTaskFailed":
      case "WorkflowTaskTimedOut": {
        const scheduled = num(a["scheduledEventId"]);
        const item = scheduled === null ? undefined : this.byEvent.get(scheduled);
        const meta = item ? this.info.get(item.id) : undefined;
        if (!item || !meta) break;
        this.also(item, meta, id);
        if (event.eventType === "WorkflowTaskStarted") {
          meta.state = "Started";
        } else {
          const status: ItemStatus = event.eventType === "WorkflowTaskFailed" ? "danger" : event.eventType === "WorkflowTaskTimedOut" ? "warning" : "neutral";
          item.status = status;
          meta.status = status;
          meta.end = t;
          meta.state = event.eventType === "WorkflowTaskFailed" ? "Failed" : event.eventType === "WorkflowTaskTimedOut" ? "Timed out" : "Completed";
          const failure = failureOf(a["failure"]);
          if (failure) meta.failure = failure;
        }
        break;
      }
      case "ActivityTaskScheduled": {
        const name = at(a, "activityType", "name") || i18n.t(($) => $.lane.activity, { ns: "temporal" });
        const l = this.lane(`activity:${id}`, "activity", name, whatText("activity", id));
        counts.activity += 1;
        const max = num(obj(a["retryPolicy"])["maximumAttempts"]);
        const meta: NewInfo = { name, what: whatText("activity", id), state: "Scheduled", status: "running", start: t, end: null, firstEventId: id, lastEventId: id, taskQueue: at(a, "taskQueue", "name") };
        if (max) meta.maximumAttempts = max;
        const item: Item = { id: `e${id}`, laneId: l.id, start: t, end: null, status: "running", label: name };
        const info = this.put(item, meta, id, "activity");
        this.activities.set(item, { item, meta: info, activityId: at(a, "activityId"), state: "Scheduled", ...(max ? { maximumAttempts: max } : {}) });
        break;
      }
      case "ActivityTaskStarted": {
        const scheduled = num(a["scheduledEventId"]);
        const attempt = num(a["attempt"]);
        if (scheduled !== null && attempt !== null) this.startedAttempt.set(scheduled, attempt);
        const item = scheduled === null ? undefined : this.byEvent.get(scheduled);
        const meta = item ? this.info.get(item.id) : undefined;
        if (item && meta) {
          if (meta.state === "Scheduled") meta.state = "Running";
          const open = this.activities.get(item);
          if (open) open.state = "Running";
          this.also(item, meta, id);
        }
        break;
      }
      case "ActivityTaskCompleted":
      case "ActivityTaskFailed":
      case "ActivityTaskTimedOut":
      case "ActivityTaskCanceled": {
        const scheduled = num(a["scheduledEventId"]);
        const [status, state] = ACTIVITY_END[event.eventType]!;
        const done = scheduled === null ? null : this.close(scheduled, t, status, state, id, failureOf(a["failure"]));
        if (done && scheduled !== null) {
          done.item.shape = "bar";
          const attempt = this.startedAttempt.get(scheduled);
          if (attempt) done.meta.attempt = attempt;
          this.caption(done.item, done.meta, t);
        }
        break;
      }
      case "TimerStarted": {
        const timerId = at(a, "timerId") || String(id);
        const l = this.lane(`timer:${id}`, "timer", timerId, whatText("timer", id));
        counts.timer += 1;
        const fire = durationMs(a["startToFireTimeout"]);
        const item: Item = { id: `e${id}`, laneId: l.id, start: t, end: null, status: "info", label: i18n.t(($) => $.item.timer, { ns: "temporal", id: timerId }), shape: "dashed", caption: fire === null ? stateText("Waiting") : i18n.t(($) => $.caption.timerFires, { ns: "temporal", span: spanText(fire), time: clockText(t + fire) }) };
        this.put(item, { name: timerId, what: whatText("timer", id), state: "Waiting", status: "info", start: t, end: null, firstEventId: id, lastEventId: id }, id, "timer");
        // A timer's caption does not follow the clock.
        this.open.delete(item);
        break;
      }
      case "TimerFired":
      case "TimerCanceled": {
        const started = num(a["startedEventId"]);
        const fired = event.eventType === "TimerFired";
        const done = started === null ? null : this.close(started, t, fired ? "success" : "neutral", fired ? "Fired" : "Canceled", id);
        if (done) {
          const span = spanText(t - done.item.start);
          done.item.caption = fired ? i18n.t(($) => $.caption.timerFired, { ns: "temporal", span }) : i18n.t(($) => $.caption.timerCanceled, { ns: "temporal", span });
        }
        break;
      }
      case "StartChildWorkflowExecutionInitiated": {
        const name = at(a, "workflowId") || at(a, "workflowType", "name") || i18n.t(($) => $.lane.childWorkflow, { ns: "temporal" });
        const l = this.lane(`child:${id}`, "child", name, whatText("child", id));
        counts.child += 1;
        this.put({ id: `e${id}`, laneId: l.id, start: t, end: null, status: "running", label: name }, { name, what: whatText("child", id), state: "Starting", status: "running", start: t, end: null, firstEventId: id, lastEventId: id, taskQueue: at(a, "taskQueue", "name") }, id, "child");
        break;
      }
      case "ChildWorkflowExecutionStarted": {
        const initiated = num(a["initiatedEventId"]);
        const item = initiated === null ? undefined : this.byEvent.get(initiated);
        const meta = item ? this.info.get(item.id) : undefined;
        if (item && meta) {
          meta.state = "Running";
          this.also(item, meta, id);
        }
        break;
      }
      case "StartChildWorkflowExecutionFailed":
      case "ChildWorkflowExecutionCompleted":
      case "ChildWorkflowExecutionFailed":
      case "ChildWorkflowExecutionTimedOut":
      case "ChildWorkflowExecutionCanceled":
      case "ChildWorkflowExecutionTerminated": {
        const initiated = num(a["initiatedEventId"]);
        const [status, state] = CHILD_END[event.eventType]!;
        const done = initiated === null ? null : this.close(initiated, t, status, state, id, failureOf(a["failure"]));
        if (done) this.caption(done.item, done.meta, t);
        break;
      }
      case "WorkflowExecutionSignaled": {
        const name = at(a, "signalName") || "signal";
        const l = this.grouped("signal", name, id);
        const input = a["input"];
        const n = Array.isArray(input) ? input.length : input === undefined || input === null ? 0 : 1;
        this.put({ id: `e${id}`, laneId: l.id, start: t, end: t, status: "info", label: i18n.t(($) => $.item.signal, { ns: "temporal", name }), shape: "diamond", caption: i18n.t(($) => $.caption.payloadsAt, { ns: "temporal", time: clockText(t, true), count: n }) }, { name, what: whatText("signal", id), state: "Received", status: "info", start: t, end: t, firstEventId: id, lastEventId: id }, id, "signal");
        break;
      }
      case "WorkflowExecutionUpdateAccepted":
      case "WorkflowExecutionUpdateCompleted":
      case "WorkflowExecutionUpdateRejected": {
        const name = at(a, "acceptedRequest", "input", "name") || at(a, "rejectedRequest", "input", "name") || at(a, "meta", "updateId") || "update";
        const rejected = event.eventType === "WorkflowExecutionUpdateRejected";
        const state = rejected ? "Rejected" : event.eventType === "WorkflowExecutionUpdateCompleted" ? "Completed" : "Accepted";
        const l = this.grouped("update", name, id);
        const status: ItemStatus = rejected ? "danger" : "info";
        this.put({ id: `e${id}`, laneId: l.id, start: t, end: t, status, label: i18n.t(($) => $.item.update, { ns: "temporal", name }), shape: "diamond", caption: i18n.t(($) => $.caption.stateSpan, { ns: "temporal", state: clockText(t, true), span: stateText(state).toLocaleLowerCase() }) }, { name, what: whatText("update", id), state, status, start: t, end: t, firstEventId: id, lastEventId: id }, id, "update");
        break;
      }
      case "MarkerRecorded": {
        const name = at(a, "markerName") || "marker";
        const l = this.grouped("marker", name, id);
        const failure = failureOf(a["failure"]);
        const status: ItemStatus = failure ? "danger" : "neutral";
        this.put({ id: `e${id}`, laneId: l.id, start: t, end: t, status, label: i18n.t(($) => $.item.marker, { ns: "temporal", name }), shape: "pin", caption: clockText(t, true) }, { name, what: whatText("marker", id), state: failure ? "Failed" : "Recorded", status, start: t, end: t, firstEventId: id, lastEventId: id, ...(failure ? { failure } : {}) }, id, "marker");
        break;
      }
      default: {
        const closing = CLOSING[event.eventType];
        const run = this.workflow;
        if (closing && run) {
          const meta = this.info.get(run.id)!;
          run.end = t;
          run.status = closing;
          meta.end = t;
          meta.status = closing;
          meta.state = CLOSE_WORD[event.eventType] ?? "Closed";
          this.also(run, meta, id);
          const failure = failureOf(a["failure"]);
          if (failure) meta.failure = failure;
          this.open.delete(run);
          this.caption(run, meta, t);
        }
      }
    }
  }

  /** An item's caption, which depends on its end or the clock: workflow, activity, child workflow. */
  private caption(item: Item, meta: ItemInfo, now: number) {
    const span = spanText((item.end ?? now) - item.start);
    const done = () => i18n.t(($) => $.caption.stateSpan, { ns: "temporal", state: stateText(meta.state), span });
    const soFar = () => i18n.t(($) => $.caption.stateSoFar, { ns: "temporal", state: stateText(meta.state), span });
    switch (meta.kind) {
      case "workflow":
        item.caption = item.end === null ? i18n.t(($) => $.caption.stateSpan, { ns: "temporal", state: stateText("Running"), span }) : done();
        break;
      case "activity":
        if (item.end !== null) item.caption = meta.state === "Completed" ? span : done();
        else if (meta.state !== "Retrying") item.caption = soFar();
        else {
          const attempt = meta.attempt ?? 1;
          item.caption = meta.maximumAttempts
            ? i18n.t(($) => $.caption.retryingOf, { ns: "temporal", attempt, max: meta.maximumAttempts, span })
            : i18n.t(($) => $.caption.retrying, { ns: "temporal", attempt, span });
        }
        break;
      case "child":
        item.caption = item.end === null ? soFar() : done();
        break;
      default:
    }
  }

  /**
   * The Timeline at `now` (the last event's time when absent), the open activities read from
   * `pending`. Costs the open items only.
   */
  view(now?: number, pending: readonly Record<string, unknown>[] = []): TimelineData {
    const clock = now ?? this.last;
    const pendingFailures: FailureRef[] = [];
    const pendingById = new Map<string, Record<string, unknown>>();
    for (const p of pending) pendingById.set(text(p["activityId"]), p);
    for (const open of this.activities.values()) {
      const { item, meta } = open;
      // From the history alone, then what the pending activity says.
      delete item.shape;
      item.status = "running";
      meta.status = "running";
      meta.state = open.state;
      delete meta.attempt;
      delete meta.failure;
      // The pending activity's own failure is read again each time: drop the one read before.
      if (meta.failures) meta.failures = meta.failures.filter((f) => !f.id.startsWith("p"));
      if (item.marks) item.marks = item.marks.filter((m) => !m.id.startsWith("p"));
      if (open.maximumAttempts) meta.maximumAttempts = open.maximumAttempts;
      else delete meta.maximumAttempts;
      const p = pendingById.get(open.activityId);
      if (p) {
        const attempt = num(p["attempt"]) ?? 1;
        const pmax = num(p["maximumAttempts"]);
        meta.attempt = attempt;
        if (pmax) meta.maximumAttempts = pmax;
        const failure = failureOf(p["lastFailure"]);
        if (failure) meta.failure = failure;
        const complete = timeMs(p["lastAttemptCompleteTime"]);
        const at = complete ?? timeMs(p["lastStartedTime"]);
        if (failure && at !== null) {
          const timedOut = Object.keys(obj(obj(p["lastFailure"])["timeoutFailureInfo"])).length > 0;
          pendingFailures.push({ itemId: item.id, failure: failureRecord({ id: `p${meta.firstEventId}`, eventId: meta.firstEventId, at, exact: complete !== null, tone: timedOut ? "warning" : "danger", attempt: attempt > 1 ? attempt - 1 : null }, obj(p["lastFailure"])) });
          this.record(item.id, pendingFailures[pendingFailures.length - 1]!.failure, false);
        }
        if (attempt > 1 || failure) {
          item.shape = "hatched";
          item.status = "warning";
          meta.status = "warning";
          meta.state = "Retrying";
        } else if (/STARTED/.test(text(p["state"]))) {
          meta.state = "Running";
        }
      }
    }
    for (const item of this.open) this.caption(item, this.info.get(item.id)!, clock);
    const failures = pendingFailures.length === 0 ? this.failureList : [...this.failureList, ...pendingFailures].sort((x, y) => x.failure.at - y.failure.at);
    return { lanes: this.lanes, items: this.items, info: this.info, counts: this.counts, itemOfEvent: this.itemOfEvent, failures };
  }
}

/** The Timeline of a whole history at once (see {@link TimelineBuilder}). */
export function buildTimeline(events: readonly HistoryEvent[], options: TimelineOptions = {}): TimelineData {
  const builder = new TimelineBuilder(options.workflowId);
  for (const event of events) builder.add(event);
  return builder.view(options.now, options.pending);
}

/** The event id an item stands for (`e12` is event 12). */
export function itemEventId(itemId: string): number | null {
  const n = Number(itemId.replace(/^e/, ""));
  return Number.isInteger(n) ? n : null;
}

/** The workflow's input, its result or failure, from the start and close events. */
export interface InputAndResult {
  input: unknown;
  /** `result` of a completed run, else absent. */
  result?: unknown;
  /** The failure of a failed run (message, stack, cause chain), else absent. */
  failure?: Attributes;
  /** How the run closed: the close event's type, absent while it runs. */
  closedBy?: string;
  memo?: unknown;
  searchAttributes?: unknown;
}

export function inputAndResult(events: readonly HistoryEvent[]): InputAndResult {
  return inputAndResultOf(
    events.find((e) => e.eventType === "WorkflowExecutionStarted"),
    [...events].reverse().find((e) => e.eventType in CLOSING),
  );
}

/** As {@link inputAndResult}, from the start event and the closing event alone (TSK-109: a long history is not walked). */
export function inputAndResultOf(started: HistoryEvent | undefined, closing: HistoryEvent | undefined): InputAndResult {
  const out: InputAndResult = { input: started?.attributes["input"] ?? [] };
  const sa = started?.attributes["searchAttributes"];
  if (sa !== undefined) out.searchAttributes = obj(sa)["indexedFields"] ?? sa;
  const memo = started?.attributes["memo"];
  if (memo !== undefined) out.memo = obj(memo)["fields"] ?? memo;
  if (closing) {
    out.closedBy = closing.eventType;
    if ("result" in closing.attributes) out.result = closing.attributes["result"];
    const failure = closing.attributes["failure"];
    if (failure !== undefined) out.failure = obj(failure);
  }
  return out;
}

/** The failure chain of a failure object, outermost first: `{ message, type?, stackTrace? }[]`. */
export function failureChain(failure: Attributes | undefined): { message: string; type?: string; stackTrace?: string }[] {
  const chain: { message: string; type?: string; stackTrace?: string }[] = [];
  let current: Attributes | undefined = failure;
  while (current && chain.length < 20) {
    const info = obj(current["applicationFailureInfo"]);
    const entry: { message: string; type?: string; stackTrace?: string } = { message: text(current["message"]) };
    const type = text(info["type"]);
    if (type) entry.type = type;
    const stack = text(current["stackTrace"]);
    if (stack) entry.stackTrace = stack;
    chain.push(entry);
    const cause = current["cause"];
    current = cause === undefined ? undefined : obj(cause);
  }
  return chain;
}
