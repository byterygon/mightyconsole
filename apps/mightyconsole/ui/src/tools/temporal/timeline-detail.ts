// The Timeline's details pane (Mightyconsole spec §9.3, TSK-100; the mockup frame
// `temporal-timeline`): what a selected bar, diamond or pin stands for, read from its own events.
// Its times with the waits between them, the worker, the retry policy, the failure with its cause
// chain, and the events themselves. Pure, over the decoded `HistoryEvent`s; the pane draws it.
import type { HistoryEvent } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { clockText, durationMs, eventMs, failureChain, failureSummary, payloadCount, spanText, stateText, timeMs, type FailureRecord, type ItemInfo } from "./history";

type Attributes = Record<string, unknown>;

const obj = (value: unknown): Attributes => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Attributes) : {});
const text = (value: unknown): string => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const num = (value: unknown): number | null => (typeof value === "number" ? value : null);
const at = (attributes: Attributes, ...path: string[]): string => {
  let value: unknown = attributes;
  for (const key of path) value = obj(value)[key];
  return text(value);
};

/** A value to copy and what it is, for the toast ("activity ID"). */
export interface Copyable {
  value: string;
  what: string;
}

/** One row of the pane's facts: "Started", "10:43:30.088 · waited 16 ms". */
export interface DetailFact {
  label: string;
  value: string;
  /** Drawn in the code font (identities, ids). */
  mono?: boolean;
  copy?: Copyable;
}

/** One failure of an item in the pane (TSK-222, DOC-21 OQ 131). */
export interface PaneFailure {
  id: string;
  /** "Attempt 2", or "". */
  attempt: string;
  /** "ValidationError: card declined", without the time. */
  summary: string;
  /** "10:43:30.088", or "before 10:43:30.088" when the failure came earlier than the event that tells of it. */
  time: string;
  tone: "danger" | "warning";
  /** The failure and its causes with stacks: what Copy copies. */
  text: string;
}

export interface ItemDetail {
  /** "SendReceipt · activity 18". */
  title: string;
  /** The item's own id beside the title: the activity ID, the child's workflow ID, the timer ID. */
  copy?: Copyable;
  /** The muted line under the title: task queue, attempt, non-retryable. */
  context: string[];
  facts: DetailFact[];
  /** Every failure known, in time order; the last one is the item's own (its closing event's, or the pending activity's). */
  failures: PaneFailure[];
  /** Attempts of an activity whose failure Temporal did not keep ("2 earlier attempts failed too"), else "". */
  notKept: string;
  /** The item's events, in history order (those loaded). */
  events: HistoryEvent[];
  /** A child workflow, to open in its own tab. */
  workflow?: { workflowId: string; runId?: string };
}

/** What the first event of an item is called, by its type. */
const FIRST_WORD: Record<string, string> = {
  WorkflowExecutionStarted: "Started",
  WorkflowTaskScheduled: "Scheduled",
  ActivityTaskScheduled: "Scheduled",
  TimerStarted: "Started",
  StartChildWorkflowExecutionInitiated: "Initiated",
  WorkflowExecutionSignaled: "Received",
  WorkflowExecutionUpdateAccepted: "Accepted",
  WorkflowExecutionUpdateCompleted: "Completed",
  WorkflowExecutionUpdateRejected: "Rejected",
  MarkerRecorded: "Recorded",
};
/** The events that mark the start of the work, after a wait in a queue. */
const STARTED: ReadonlySet<string> = new Set(["WorkflowTaskStarted", "ActivityTaskStarted", "ChildWorkflowExecutionStarted"]);

/**
 * A retry policy in words, as the mockup writes it: "3 attempts · backoff 2 × from 1 s", with the
 * longest interval and the types not retried when the policy has them; "" without a policy.
 */
export function retryWords(policy: unknown): string {
  const p = obj(policy);
  if (Object.keys(p).length === 0) return "";
  const max = num(p["maximumAttempts"]);
  const parts: string[] = [max ? i18n.t(($) => $.detail.attempts, { ns: "temporal", count: max }) : i18n.t(($) => $.detail.unlimitedAttempts, { ns: "temporal" })];
  const coefficient = num(p["backoffCoefficient"]);
  const initial = durationMs(p["initialInterval"]);
  const backoff = backoffWords(coefficient, initial);
  if (backoff) parts.push(backoff);
  const longest = durationMs(p["maximumInterval"]);
  if (longest !== null) parts.push(i18n.t(($) => $.detail.atMost, { ns: "temporal", span: spanText(longest) }));
  const types = Array.isArray(p["nonRetryableErrorTypes"]) ? (p["nonRetryableErrorTypes"] as unknown[]).map(text).filter(Boolean) : [];
  if (types.length > 0) parts.push(i18n.t(($) => $.detail.notRetried, { ns: "temporal", types: types.join(", ") }));
  return parts.join(" · ");
}

/** "backoff 2 × from 1 s", with the parts the policy has; "" with neither. */
export function backoffWords(coefficient: number | null, initial: number | null): string {
  if (coefficient !== null && initial !== null) return i18n.t(($) => $.detail.backoff, { ns: "temporal", coefficient, span: spanText(initial) });
  if (coefficient !== null) return i18n.t(($) => $.detail.backoffTimes, { ns: "temporal", coefficient });
  return initial === null ? "" : i18n.t(($) => $.detail.backoffFrom, { ns: "temporal", span: spanText(initial) });
}

/** A failure and its causes as text: "Type: message (non-retryable)", its stack, then "Caused by: …". */
export function failureText(failure: Attributes): string {
  const nonRetryable = obj(failure["applicationFailureInfo"])["nonRetryable"] === true;
  return failureChain(failure)
    .map((f, i) => {
      const head = `${i > 0 ? "Caused by: " : ""}${f.type ? `${f.type}: ` : ""}${f.message}${i === 0 && nonRetryable ? " (non-retryable)" : ""}`;
      const stack = f.stackTrace
        ? `\n${f.stackTrace
            .trimEnd()
            .split("\n")
            .map((line) => `  ${line.trim()}`)
            .join("\n")}`
        : "";
      return head + stack;
    })
    .join("\n");
}

/** A time to come: "10:43:30.000 · in 4 s", the time alone once it has passed. */
const due = (when: number, now: number): string => (when > now ? i18n.t(($) => $.detail.in, { ns: "temporal", time: clockText(when, true), span: spanText(when - now) }) : clockText(when, true));

/**
 * The pane's content for an item: its title and own id, the context line, the facts (when it was
 * scheduled, started and closed, with the waits; the worker; the retry policy; a timer's firing; a
 * child's run), its failure (from its closing event, else the pending activity's last failure) and
 * its events. `pending` is `WorkflowDetail.pendingActivities`; `now` closes what is still open.
 */
export function itemDetail(info: ItemInfo, byId: { get(id: number): HistoryEvent | undefined }, pending: readonly Record<string, unknown>[], now: number): ItemDetail {
  const events = info.eventIds.map((id) => byId.get(id)).filter((e): e is HistoryEvent => e !== undefined);
  const first = events[0];
  const a = first?.attributes ?? {};
  const t0 = first ? eventMs(first) : info.start;
  const out: ItemDetail = { title: `${info.name} · ${info.what}`, context: [], facts: [], failures: [], notKept: "", events };

  // The item's own id.
  if (info.kind === "activity" && at(a, "activityId")) out.copy = { value: at(a, "activityId"), what: i18n.t(($) => $.noun.activityId, { ns: "temporal" }) };
  else if (info.kind === "child" && at(a, "workflowId")) out.copy = { value: at(a, "workflowId"), what: i18n.t(($) => $.noun.workflowId, { ns: "temporal" }) };
  else if (info.kind === "timer") out.copy = { value: info.name, what: i18n.t(($) => $.noun.timerId, { ns: "temporal" }) };
  else if (info.kind === "workflow") out.copy = { value: info.name, what: i18n.t(($) => $.noun.workflowId, { ns: "temporal" }) };
  else if (info.kind === "signal") out.copy = { value: info.name, what: i18n.t(($) => $.noun.signalName, { ns: "temporal" }) };
  else if (info.kind === "update") out.copy = { value: info.name, what: i18n.t(($) => $.noun.updateName, { ns: "temporal" }) };
  else if (info.kind === "marker") out.copy = { value: info.name, what: i18n.t(($) => $.noun.markerName, { ns: "temporal" }) };

  const p = info.kind === "activity" ? pending.find((x) => text(x["activityId"]) === at(a, "activityId")) : undefined;
  const open = info.end === null;

  // Context: task queue, type, attempt, non-retryable.
  if (info.kind === "child" && at(a, "workflowType", "name")) out.context.push(at(a, "workflowType", "name"));
  if (info.taskQueue) out.context.push(i18n.t(($) => $.detail.taskQueue, { ns: "temporal", queue: info.taskQueue }));
  if (info.attempt) out.context.push(info.maximumAttempts ? i18n.t(($) => $.detail.attemptOf, { ns: "temporal", attempt: info.attempt, max: info.maximumAttempts }) : i18n.t(($) => $.detail.attemptN, { ns: "temporal", attempt: info.attempt }));
  if (info.failure?.nonRetryable) out.context.push(i18n.t(($) => $.detail.nonRetryable, { ns: "temporal" }));
  if (info.kind === "timer") {
    const fire = durationMs(a["startToFireTimeout"]);
    if (fire !== null) out.context.push(i18n.t(($) => $.detail.timer, { ns: "temporal", span: spanText(fire) }));
  }
  if (info.kind === "signal" || info.kind === "update") {
    const input = info.kind === "signal" ? a["input"] : obj(obj(a["acceptedRequest"])["input"])["args"];
    out.context.push(payloadCount(input));
  }

  // Times, with the wait before the work started and how long it ran.
  const firstWord = first ? FIRST_WORD[first.eventType] : undefined;
  out.facts.push({ label: firstWord ? stateText(firstWord) : i18n.t(($) => $.detail.at, { ns: "temporal" }), value: clockText(t0, true), mono: true });
  const started = events.find((e) => STARTED.has(e.eventType));
  let startedAt: number | null = started ? eventMs(started) : null;
  if (started) {
    out.facts.push({ label: stateText("Started"), value: i18n.t(($) => $.detail.waited, { ns: "temporal", time: clockText(startedAt!, true), span: spanText(startedAt! - t0) }), mono: true });
  } else if (p && open) {
    startedAt = timeMs(p["lastStartedTime"]);
    if (startedAt !== null) out.facts.push({ label: i18n.t(($) => $.detail.lastStarted, { ns: "temporal" }), value: i18n.t(($) => $.detail.atAttempt, { ns: "temporal", time: clockText(startedAt, true), attempt: num(p["attempt"]) ?? 1 }), mono: true });
  }
  const instant = info.kind === "signal" || info.kind === "update" || info.kind === "marker";
  if (!instant) {
    if (!open && info.end !== null && events.length > 1) {
      const values = { ns: "temporal", time: clockText(info.end, true), span: spanText(info.end - (started ? startedAt! : t0)) } as const;
      out.facts.push({ label: stateText(info.state), value: started || info.kind === "workflow" ? i18n.t(($) => $.detail.ran, values) : i18n.t(($) => $.detail.after, values), mono: true });
    } else if (open) {
      out.facts.push({ label: i18n.t(($) => $.detail.soFar, { ns: "temporal" }), value: i18n.t(($) => $.caption.stateSpan, { ns: "temporal", state: stateText(info.state), span: spanText(now - t0) }) });
      if (info.kind === "timer") {
        const fire = durationMs(a["startToFireTimeout"]);
        if (fire !== null) out.facts.push({ label: i18n.t(($) => $.detail.fires, { ns: "temporal" }), value: due(t0 + fire, now), mono: true });
      }
      const next = p ? timeMs(p["nextAttemptScheduleTime"]) : null;
      if (next !== null) out.facts.push({ label: i18n.t(($) => $.detail.nextAttempt, { ns: "temporal" }), value: due(next, now), mono: true });
    }
  }

  // Who did the work (or sent the signal).
  const worker = text(started?.attributes["identity"]) || (p ? text(p["lastWorkerIdentity"]) : "");
  if (worker) out.facts.push({ label: i18n.t(($) => $.detail.worker, { ns: "temporal" }), value: worker, mono: true, copy: { value: worker, what: i18n.t(($) => $.noun.workerIdentity, { ns: "temporal" }) } });
  if ((info.kind === "signal" || info.kind === "update") && at(a, "identity")) out.facts.push({ label: i18n.t(($) => $.detail.sentBy, { ns: "temporal" }), value: at(a, "identity"), mono: true, copy: { value: at(a, "identity"), what: i18n.t(($) => $.noun.senderIdentity, { ns: "temporal" }) } });

  // A child's run.
  if (info.kind === "child" && at(a, "workflowId")) {
    const runId = started ? at(started.attributes, "workflowExecution", "runId") : "";
    if (runId) out.facts.push({ label: i18n.t(($) => $.detail.runId, { ns: "temporal" }), value: runId, mono: true, copy: { value: runId, what: i18n.t(($) => $.noun.runId, { ns: "temporal" }) } });
    out.workflow = runId ? { workflowId: at(a, "workflowId"), runId } : { workflowId: at(a, "workflowId") };
  }

  // The retry policy the work runs under.
  const policy = retryWords(a["retryPolicy"]);
  if (policy) out.facts.push({ label: i18n.t(($) => $.detail.retryPolicy, { ns: "temporal" }), value: policy });

  // The failures: from the item's records, else (a marker's) the one failure of its event.
  const records: readonly FailureRecord[] = info.failures ?? [];
  out.failures = records.map((f) => ({
    id: f.id,
    attempt: f.attempt ? i18n.t(($) => $.failure.attempt, { ns: "temporal", attempt: f.attempt }) : "",
    summary: `${f.type ? `${f.type}: ` : ""}${f.message}`,
    time: f.exact ? clockText(f.at, true) : i18n.t(($) => $.failure.beforeTime, { ns: "temporal", time: clockText(f.at, true) }),
    tone: f.tone,
    text: f.raw && text(f.raw["message"]) ? failureText(f.raw) : failureSummary({ ...f, exact: true }),
  }));
  if (out.failures.length === 0) {
    const failed = [...events].reverse().find((e) => Object.keys(obj(e.attributes["failure"])).length > 0);
    const failure = failed ? obj(failed.attributes["failure"]) : {};
    if (text(failure["message"])) {
      const type = text(obj(failure["applicationFailureInfo"])["type"]);
      out.failures.push({ id: "x", attempt: "", summary: `${type ? `${type}: ` : ""}${text(failure["message"])}`, time: clockText(failed ? eventMs(failed) : t0, true), tone: "danger", text: failureText(failure) });
    }
  }
  // Temporal keeps the failure of the last attempt and the one before it only.
  if (info.kind === "activity" && info.attempt && info.attempt > 1) {
    const kept = new Set(records.map((f) => f.attempt));
    const missing = Array.from({ length: info.attempt - 1 }, (_, i) => i + 1).filter((n) => !kept.has(n));
    if (missing.length > 0) out.notKept = i18n.t(($) => $.failure.notKept, { ns: "temporal", count: missing.length, attempts: missing.length === 1 ? String(missing[0]) : `${missing[0]}–${missing[missing.length - 1]}` });
  }
  return out;
}
