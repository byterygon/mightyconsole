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
  /** The CTE's or subquery's name, then the index or table (or the CTE a scan reads). */
  relation: string;
  estimatedRows: number | null;
  /** Rows per loop; null when the statement did not run, or the step never ran. */
  actualRows: number | null;
  loops: number | null;
  /**
   * Milliseconds over all loops, the steps below included. Under a Gather the workers run at the
   * same time, so it is the average of one process, not the sum of them.
   */
  time: number | null;
  /** How many processes ran a step under a Gather, when more than one. */
  processes: number | null;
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
  // The plan's own objects, for what only the time's account needs.
  const sources: Raw[] = [];
  // A stack, so that steps come out in tree order.
  const todo: [Raw, number | null, number, number][] = [[root, null, 0, 1]];
  while (todo.length > 0) {
    const [n, parent, depth, processes] = todo.pop()!;
    if (steps.length === MAX_PLAN_STEPS) return "tooManySteps";
    const id = steps.length;
    const loops = num(n["Actual Loops"]);
    const ran = loops !== null && loops > 0;
    const perLoop = num(n["Actual Total Time"]);
    const startup = num(n["Startup Cost"]);
    const total = num(n["Total Cost"]);
    const hit = num(n["Shared Hit Blocks"]);
    const read = num(n["Shared Read Blocks"]);
    const table = str(n["Relation Name"]) ?? str(n["CTE Name"]);
    const index = str(n["Index Name"]);
    const alias = str(n["Alias"]);
    const object = [index, table ? (alias && alias !== table ? `${table} ${alias}` : table) : null].filter(Boolean).join(" on ");
    sources.push(n);
    steps.push({
      id,
      parent,
      depth,
      type: str(n["Node Type"]) ?? "?",
      relation: [str(n["Subplan Name"]), object].filter(Boolean).join(" · "),
      estimatedRows: num(n["Plan Rows"]),
      actualRows: ran ? num(n["Actual Rows"]) : null,
      loops,
      // Each process counts its own loops.
      time: ran && perLoop !== null ? (perLoop * loops) / Math.min(processes, loops) : null,
      processes: processes > 1 ? processes : null,
      ownTime: null,
      share: null,
      cost: startup !== null && total !== null ? `${startup}..${total}` : null,
      buffers: hit !== null && read !== null ? { hit, read } : null,
      filter: str(n["Filter"]),
      condition: str(n["Index Cond"]) ?? str(n["Hash Cond"]) ?? str(n["Merge Cond"]) ?? str(n["Join Filter"]) ?? str(n["Recheck Cond"]),
      removed: num(n["Rows Removed by Filter"]),
    });
    const launched = num(n["Workers Launched"]);
    // The leader works too.
    const under = launched === null ? processes : launched + 1;
    const below = Array.isArray(n["Plans"]) ? n["Plans"] : [];
    for (let i = below.length - 1; i >= 0; i--) {
      const child = raw(below[i]);
      if (child) todo.push([child, id, depth + 1, under]);
    }
  }
  const inside = timeInside(steps, sources);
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

/**
 * The time inside each step that is not its own. A step's children are inside it, except a CTE or
 * an InitPlan: PostgreSQL hangs it on one step but runs it when a step below first asks, so its
 * time is inside the CTE's scans, or the steps whose condition reads the InitPlan. They share it,
 * the longest first (it is the one that waited); what none of them holds stays with the parent.
 */
function timeInside(steps: readonly PlanStep[], sources: readonly Raw[]): number[] {
  const inside = steps.map(() => 0);
  // Where each step's subtree ends: steps are in tree order.
  const end = steps.map((s) => s.id + 1);
  for (let i = steps.length - 1; i > 0; i--) end[steps[i]!.parent!] = Math.max(end[steps[i]!.parent!]!, end[i]!);
  for (const s of steps) {
    if (s.parent === null) continue;
    let left = s.time ?? 0;
    const source = sources[s.id]!;
    if (source["Parent Relationship"] === "InitPlan") {
      const readers = readersOf(str(source["Subplan Name"]) ?? "");
      const found: PlanStep[] = [];
      for (let i = s.parent; i < end[s.parent]!; i++) if ((i < s.id || i >= end[s.id]!) && readers(sources[i]!)) found.push(steps[i]!);
      for (const reader of found.sort((a, b) => (b.time ?? 0) - (a.time ?? 0))) {
        const taken = Math.min(left, Math.max(0, (reader.time ?? 0) - inside[reader.id]!));
        inside[reader.id]! += taken;
        left -= taken;
      }
    }
    inside[s.parent]! += left;
  }
  return inside;
}

/** Whether a step reads the CTE or InitPlan `name`. */
function readersOf(name: string): (step: Raw) => boolean {
  if (name.startsWith("CTE ")) return (step) => step["CTE Name"] === name.slice(4);
  // PostgreSQL 17 writes "(InitPlan 1).col1"; before, "InitPlan 1 (returns $0)" and "$0".
  const params = /\(returns ([$\d,]+)\)/.exec(name)?.[1]?.split(",") ?? [];
  const words = [`(${name})`, ...params];
  const mentions = (text: string) => words.some((w) => new RegExp(`${w.replace(/[$()]/g, "\\$&")}(?!\\d)`).test(text));
  return (step) => Object.entries(step).some(([key, v]) => key !== "Plans" && (Array.isArray(v) ? v : [v]).some((x) => typeof x === "string" && mentions(x)));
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
