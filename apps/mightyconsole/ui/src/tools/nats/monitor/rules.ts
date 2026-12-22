// Health rules on the profile (DOC-28 §3.5, OQ 24): `extras.monitor` is `{ defaults?, streams? }`,
// each a patch of rules laid field by field over the built-in table, then a stream's over the
// profile's. The Health rules sheet edits one stream's patch; the profile-wide defaults are not
// edited in the UI (OQ 15). Checks mirror the server's (`server/src/tools/nats/monitor/rules.rs`),
// which refuses any other write anyway.
import BUILT_IN_JSON from "./default-rules.json";

export type Rules = typeof BUILT_IN_JSON;
export type RuleName = keyof Rules;
/** A patch: rule → fields that differ. */
export type RulesPatch = Partial<{ [R in RuleName]: Partial<Rules[R]> }>;

/** The table of §3.5; the server's `Rules::default()` (a Rust test keeps them equal). */
export const BUILT_IN: Rules = BUILT_IN_JSON;

export const STREAM_RULES = ["nearLimit", "quiet", "replicas", "sourceBehind"] as const satisfies readonly RuleName[];
export const CONSUMER_RULES = ["backlogGrows", "ackPending", "redeliveries", "deadLetters", "idleWithWork", "paused"] as const satisfies readonly RuleName[];

interface MonitorExtras {
  defaults?: RulesPatch;
  streams?: Record<string, RulesPatch>;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** `extras.monitor` as the profile holds it (the server checked it on write). */
export function monitorOf(extras: Record<string, unknown>): MonitorExtras {
  const m = extras["monitor"];
  return isObject(m) ? (m as MonitorExtras) : {};
}

/** `patch` laid over `base`, a rule's fields at a time. */
export function applyPatch(base: Rules, patch: RulesPatch | undefined): Rules {
  const out = structuredClone(base) as Record<string, Record<string, unknown>>;
  for (const [rule, fields] of Object.entries(patch ?? {})) if (out[rule] && isObject(fields)) Object.assign(out[rule], fields);
  return out as unknown as Rules;
}

/** What an empty field of the sheet falls back to: the built-in table under the profile's defaults. */
export const profileRules = (extras: Record<string, unknown>) => applyPatch(BUILT_IN, monitorOf(extras).defaults);

/** A stream's own patch, empty when it has none. */
export const streamPatch = (extras: Record<string, unknown>, stream: string): RulesPatch => monitorOf(extras).streams?.[stream] ?? {};

/** Where Near a limit turns Warning and Critical, in percent. */
export interface NearLimit {
  warning: number;
  critical: number;
}

/**
 * The Near a limit thresholds of a stream, as the server's rule reads them (a stream that discards new
 * messages is Critical earlier); without a stream, the profile's. Null when the rule is off.
 */
export function nearLimitOf(extras: Record<string, unknown>, stream?: { name: string; discard: string }): NearLimit | null {
  const n = applyPatch(profileRules(extras), stream ? streamPatch(extras, stream.name) : undefined).nearLimit;
  if (!n.on) return null;
  return { warning: n.warning, critical: stream?.discard === "new" ? Math.min(n.criticalDiscardNew, n.critical) : n.critical };
}

/** The patch with one field set; a value equal to the base drops the field (and an empty rule). */
export function withField<R extends RuleName>(patch: RulesPatch, base: Rules, rule: R, field: keyof Rules[R] & string, value: unknown): RulesPatch {
  const fields: Record<string, unknown> = { ...(patch[rule] as Record<string, unknown> | undefined) };
  if (value === null || value === undefined || value === (base[rule] as Record<string, unknown>)[field]) delete fields[field];
  else fields[field] = value;
  const out: RulesPatch = { ...patch };
  if (Object.keys(fields).length === 0) delete out[rule];
  else (out as Record<string, unknown>)[rule] = fields;
  return out;
}

/** The patch without one rule's changes. */
export function withoutRule(patch: RulesPatch, rule: RuleName): RulesPatch {
  const out = { ...patch };
  delete out[rule];
  return out;
}

/** The number of changed fields. */
export const changedCount = (patch: RulesPatch) => Object.values(patch).reduce((n, f) => n + Object.keys(f ?? {}).length, 0);

/** The profile's extras with the stream's patch saved (an empty one removes the stream's entry). */
export function withStreamPatch(extras: Record<string, unknown>, stream: string, patch: RulesPatch): Record<string, unknown> {
  const monitor = monitorOf(extras);
  const streams = { ...(monitor.streams ?? {}) };
  if (changedCount(patch) === 0) delete streams[stream];
  else streams[stream] = patch;
  const next: MonitorExtras = { ...monitor, streams };
  if (Object.keys(streams).length === 0) delete next.streams;
  const out = { ...extras };
  if (Object.keys(next).length === 0) delete out["monitor"];
  else out["monitor"] = next;
  return out;
}

/** Streams with thresholds that no longer exist, in name order (OQ 16). */
export const orphans = (extras: Record<string, unknown>, existing: ReadonlySet<string>) =>
  Object.keys(monitorOf(extras).streams ?? {})
    .filter((name) => !existing.has(name))
    .sort();

export const MINUTE = 60_000;
/** The server's bounds, by `rule.field`: [min, max] in the field's own unit (ms, %, count). */
export const BOUNDS: Record<string, [number, number]> = {
  "nearLimit.warning": [1, 100],
  "nearLimit.critical": [1, 100],
  "nearLimit.criticalDiscardNew": [1, 100],
  "quiet.afterMs": [1_000, 86_400_000],
  "sourceBehind.lag": [1, 2 ** 40],
  "sourceBehind.activeMs": [1_000, 86_400_000],
  "backlogGrows.samples": [2, 60],
  "backlogGrows.drainMs": [1_000, 86_400_000],
  "ackPending.warning": [1, 100],
  "redeliveries.windowMs": [1_000, 3_600_000],
  "redeliveries.risingSamples": [2, 60],
  "idleWithWork.afterMs": [1_000, 86_400_000],
};

/** What the server would refuse in the resolved rules: `rule.field` → the bounds broken, or "order". */
export function problems(rules: Rules): Record<string, "range" | "order"> {
  const out: Record<string, "range" | "order"> = {};
  for (const [key, [min, max]] of Object.entries(BOUNDS)) {
    const [rule, field] = key.split(".") as [RuleName, string];
    const v = (rules[rule] as Record<string, unknown>)[field];
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) out[key] = "range";
  }
  if (!out["nearLimit.warning"] && rules.nearLimit.warning > rules.nearLimit.critical) out["nearLimit.warning"] = "order";
  return out;
}
