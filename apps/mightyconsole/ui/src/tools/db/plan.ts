// A PostgreSQL plan (`EXPLAIN (FORMAT JSON)`, DOC-19 §3.2), read into a flat list of steps in
// tree order. The plan is another system's text: its size and depth are bounded before it is
// parsed, and nothing here recurses over it. Pure.

/** The server's bounds (`MAX_PLAN_BYTES`, `MAX_PLAN_DEPTH`), held again here. */
export const MAX_PLAN_BYTES = 4 * 1024 * 1024;
export const MAX_PLAN_DEPTH = 256;
/** More steps than this are not drawn: the JSON is shown instead. */
export const MAX_PLAN_STEPS = 1000;
/** An estimate off by less than this factor is not marked. */
const WORST_FROM = 2;

export interface PlanStep {
  /** Its index in the list. */
  id: number;
  parent: number | null;
  depth: number;
  type: string;
  relation: string;
  estimatedRows: number | null;
  /** Rows per loop; null when the statement did not run, or the step never ran. */
  actualRows: number | null;
  loops: number | null;
  /** Milliseconds over all loops, the steps below included. */
  time: number | null;
  /** `time` without the steps below. */
  ownTime: number | null;
  /** `ownTime` as a percentage of all the steps' own time. */
  share: number | null;
  cost: string | null;
  buffers: { hit: number; read: number } | null;
  filter: string | null;
  condition: string | null;
  removed: number | null;
}

export interface Plan {
  steps: PlanStep[];
  executionMs: number | null;
  /** The step with the most own time (`EXPLAIN ANALYZE` only). */
  slowest: number | null;
  /** The step whose row estimate is furthest from the rows it gave, and by what factor. */
  worst: { id: number; factor: number } | null;
}

/** Why a plan is not drawn. */
export type PlanProblem = "tooLarge" | "tooManySteps" | "unreadable";

const depthOf = (json: string): number => {
  let depth = 0;
  let deepest = 0;
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "[" || c === "{") deepest = Math.max(deepest, ++depth);
    else if (c === "]" || c === "}") depth--;
  }
  return deepest;
};

/** The JSON as a value, or null when it is too large, too deep or not JSON. */
export function planValue(json: string): unknown {
  if (json.length > MAX_PLAN_BYTES || depthOf(json) > MAX_PLAN_DEPTH) return null;
  try {
    return JSON.parse(json) as unknown;
  } catch {
    return null;
  }
}

type Raw = Record<string, unknown>;
const raw = (v: unknown): Raw | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Raw) : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);

export function readPlan(json: string): Plan | PlanProblem {
  if (json.length > MAX_PLAN_BYTES || depthOf(json) > MAX_PLAN_DEPTH) return "tooLarge";
  const value = planValue(json);
  const top = raw(Array.isArray(value) ? value[0] : null);
  const root = raw(top?.["Plan"]);
  if (!top || !root) return "unreadable";
  const steps: PlanStep[] = [];
  // A stack, so that steps come out in tree order.
  const todo: [Raw, number | null, number][] = [[root, null, 0]];
  while (todo.length > 0) {
    const [n, parent, depth] = todo.pop()!;
    if (steps.length === MAX_PLAN_STEPS) return "tooManySteps";
    const id = steps.length;
    const loops = num(n["Actual Loops"]);
    const ran = loops !== null && loops > 0;
    const perLoop = num(n["Actual Total Time"]);
    const startup = num(n["Startup Cost"]);
    const total = num(n["Total Cost"]);
    const hit = num(n["Shared Hit Blocks"]);
    const read = num(n["Shared Read Blocks"]);
    const table = str(n["Relation Name"]);
    const index = str(n["Index Name"]);
    const alias = str(n["Alias"]);
    steps.push({
      id,
      parent,
      depth,
      type: str(n["Node Type"]) ?? "?",
      relation: [index, table ? (alias && alias !== table ? `${table} ${alias}` : table) : null].filter(Boolean).join(" on "),
      estimatedRows: num(n["Plan Rows"]),
      actualRows: ran ? num(n["Actual Rows"]) : null,
      loops,
      time: ran && perLoop !== null ? perLoop * loops : null,
      ownTime: null,
      share: null,
      cost: startup !== null && total !== null ? `${startup}..${total}` : null,
      buffers: hit !== null && read !== null ? { hit, read } : null,
      filter: str(n["Filter"]),
      condition: str(n["Index Cond"]) ?? str(n["Hash Cond"]) ?? str(n["Merge Cond"]) ?? str(n["Join Filter"]) ?? str(n["Recheck Cond"]),
      removed: num(n["Rows Removed by Filter"]),
    });
    const below = Array.isArray(n["Plans"]) ? n["Plans"] : [];
    for (let i = below.length - 1; i >= 0; i--) {
      const child = raw(below[i]);
      if (child) todo.push([child, id, depth + 1]);
    }
  }
  const inside = steps.map(() => 0);
  for (const s of steps) if (s.parent !== null) inside[s.parent]! += s.time ?? 0;
  let all = 0;
  for (const s of steps) {
    if (s.time === null) continue;
    s.ownTime = Math.max(0, s.time - inside[s.id]!);
    all += s.ownTime;
  }
  let slowest: PlanStep | null = null;
  let worst: Plan["worst"] = null;
  for (const s of steps) {
    if (s.ownTime !== null) {
      s.share = all > 0 ? Math.round((s.ownTime / all) * 100) : 0;
      if (s.ownTime > (slowest?.ownTime ?? 0)) slowest = s;
    }
    if (s.actualRows !== null && s.estimatedRows !== null) {
      const factor = Math.max(s.actualRows, s.estimatedRows) / Math.max(1, Math.min(s.actualRows, s.estimatedRows));
      if (factor >= WORST_FROM && factor > (worst?.factor ?? 0)) worst = { id: s.id, factor };
    }
  }
  return { steps, executionMs: num(top["Execution Time"]), slowest: slowest?.id ?? null, worst };
}

export const STEP = { width: 232, height: 92, gapX: 16, gapY: 36 } as const;

/** Where each step goes: leaves side by side in order, a step above the middle of its own. */
export function placeSteps(steps: readonly PlanStep[]): { x: number; y: number }[] {
  const first: (number | undefined)[] = [];
  const last: (number | undefined)[] = [];
  const x: number[] = [];
  const hasChild = new Set(steps.map((s) => s.parent));
  let leaf = 0;
  for (const s of steps) if (!hasChild.has(s.id)) x[s.id] = leaf++ * (STEP.width + STEP.gapX);
  // Children come after their parent, so backwards every child is placed before it.
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    if (hasChild.has(s.id)) x[i] = (first[i]! + last[i]!) / 2;
    if (s.parent === null) continue;
    first[s.parent] = x[i]!;
    last[s.parent] ??= x[i]!;
  }
  return steps.map((s) => ({ x: x[s.id]!, y: s.depth * (STEP.height + STEP.gapY) }));
}
