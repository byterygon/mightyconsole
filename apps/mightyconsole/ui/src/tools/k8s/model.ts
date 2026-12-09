// What the Kubernetes screens compute without the server (DOC-21 §8.2, §8.3): the resource kinds
// the tree shows by group, the custom resources among discovery's, and how a list follows its
// watch (`k8s.resources.watch` lines, a `RESYNC` replacing everything).
import type { ApiResource, TableColumn, TableRow } from "@/gen/api";
import type { TableSortValue } from "@/components/ui/table";

/** One `jsonl` line of `k8s.resources.watch` (server: `tools/k8s/resources.rs` `WatchLine`). */
export interface WatchLine {
  type: "ADDED" | "MODIFIED" | "DELETED" | "RESYNC";
  row?: TableRow;
  rows?: TableRow[];
  columns?: TableColumn[];
}

/** A resource type a tab works on. */
export interface Kind {
  group: string;
  version: string;
  /** The plural the API uses (`pods`). */
  resource: string;
  /** `Pod`, as kubectl prints it. */
  kind: string;
  namespaced: boolean;
}

/** The tree's groups of built-in kinds, at the versions every supported cluster serves (1.30+). */
export const TREE_GROUPS: readonly { id: "workloads" | "network" | "config" | "storage" | "cluster"; kinds: readonly Kind[] }[] = [
  {
    id: "workloads",
    kinds: [
      { group: "", version: "v1", resource: "pods", kind: "Pod", namespaced: true },
      { group: "apps", version: "v1", resource: "deployments", kind: "Deployment", namespaced: true },
      { group: "apps", version: "v1", resource: "statefulsets", kind: "StatefulSet", namespaced: true },
      { group: "apps", version: "v1", resource: "daemonsets", kind: "DaemonSet", namespaced: true },
      { group: "apps", version: "v1", resource: "replicasets", kind: "ReplicaSet", namespaced: true },
      { group: "batch", version: "v1", resource: "jobs", kind: "Job", namespaced: true },
      { group: "batch", version: "v1", resource: "cronjobs", kind: "CronJob", namespaced: true },
    ],
  },
  {
    id: "network",
    kinds: [
      { group: "", version: "v1", resource: "services", kind: "Service", namespaced: true },
      { group: "networking.k8s.io", version: "v1", resource: "ingresses", kind: "Ingress", namespaced: true },
      { group: "discovery.k8s.io", version: "v1", resource: "endpointslices", kind: "EndpointSlice", namespaced: true },
      { group: "networking.k8s.io", version: "v1", resource: "networkpolicies", kind: "NetworkPolicy", namespaced: true },
    ],
  },
  {
    id: "config",
    kinds: [
      { group: "", version: "v1", resource: "configmaps", kind: "ConfigMap", namespaced: true },
      { group: "", version: "v1", resource: "secrets", kind: "Secret", namespaced: true },
    ],
  },
  {
    id: "storage",
    kinds: [
      { group: "", version: "v1", resource: "persistentvolumeclaims", kind: "PersistentVolumeClaim", namespaced: true },
      { group: "", version: "v1", resource: "persistentvolumes", kind: "PersistentVolume", namespaced: false },
      { group: "storage.k8s.io", version: "v1", resource: "storageclasses", kind: "StorageClass", namespaced: false },
    ],
  },
  {
    id: "cluster",
    kinds: [
      { group: "", version: "v1", resource: "namespaces", kind: "Namespace", namespaced: false },
      { group: "", version: "v1", resource: "nodes", kind: "Node", namespaced: false },
      { group: "events.k8s.io", version: "v1", resource: "events", kind: "Event", namespaced: true },
    ],
  },
];

/** `group/resource` (`apps/deployments`, `/pods`), one kind's id in the tree. */
export const kindKey = (k: Pick<Kind, "group" | "resource">) => `${k.group}/${k.resource}`;

/** Groups that come with Kubernetes: the core group, its unqualified groups and `*.k8s.io`. */
export function isBuiltInGroup(group: string): boolean {
  return !group.includes(".") || group === "k8s.io" || group.endsWith(".k8s.io");
}

/** Discovery's custom resources (groups that are not Kubernetes' own), listable, by group. */
export function customKinds(resources: readonly ApiResource[]): Map<string, Kind[]> {
  const out = new Map<string, Kind[]>();
  for (const r of resources) {
    if (isBuiltInGroup(r.group) || !r.verbs.includes("list")) continue;
    const kinds = out.get(r.group) ?? [];
    kinds.push({ group: r.group, version: r.version, resource: r.plural, kind: r.kind, namespaced: r.namespaced });
    out.set(r.group, kinds);
  }
  for (const kinds of out.values()) kinds.sort((a, b) => a.kind.localeCompare(b.kind));
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}

/** A list as the screen holds it. */
export interface ListState {
  columns: readonly TableColumn[];
  rows: readonly TableRow[];
  /** The server stopped at its page size: more objects exist than these (a resync lists them all). */
  cut?: boolean;
}

/** `state` after one watch line: a row added, changed or deleted (by uid), or everything again. */
export function applyWatch(state: ListState, line: WatchLine): ListState {
  if (line.type === "RESYNC") return { columns: line.columns ?? state.columns, rows: line.rows ?? [] };
  const row = line.row;
  if (!row) return state;
  const at = state.rows.findIndex((r) => r.uid === row.uid);
  if (line.type === "DELETED") return at < 0 ? state : { ...state, rows: state.rows.filter((_, i) => i !== at) };
  if (at < 0) return { ...state, rows: [...state.rows, row].sort(byName) };
  const rows = state.rows.slice();
  rows[at] = row;
  return { ...state, rows };
}

/** Rows by namespace, then name, as `kubectl get -A`. */
export function byName(a: TableRow, b: TableRow): number {
  return (a.namespace ?? "").localeCompare(b.namespace ?? "") || a.name.localeCompare(b.name);
}

/** The columns a list shows: the Table API's priority-0 ones, all of them when `wide` (Open question 72). */
export function shownColumns(columns: readonly TableColumn[], wide: boolean): { column: TableColumn; index: number }[] {
  return columns.map((column, index) => ({ column, index })).filter(({ column }) => wide || column.priority === 0);
}

/** Columns whose cells are kubectl's human durations (`45s`, `5d2h`), which text order gets wrong. */
const DURATION_COLUMNS: ReadonlySet<string> = new Set(["Age", "Duration", "First Seen", "Last Seen", "Last Schedule"]);

function seconds(text: string): number | null {
  const m = /^(?=\d)(?:(\d+)y)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(text);
  if (!m) return null;
  const [y = 0, d = 0, h = 0, min = 0, s = 0] = m.slice(1).map((n) => Number(n ?? 0));
  return (((y * 365 + d) * 24 + h) * 60 + min) * 60 + s;
}

/** What a row sorts by in the printer column at `index`. */
export function sortValue(column: TableColumn, row: TableRow, index: number): TableSortValue {
  if (column.name === "Age" && row.created) return -Date.parse(row.created);
  const text = cellText(row.cells[index]);
  if (text === "<none>" || text === "<unset>" || text === "<unknown>") return column.type === "integer" || column.type === "number" ? Number.NaN : null;
  if (column.type === "integer" || column.type === "number") return Number.parseFloat(text);
  if (column.type === "date" && !Number.isNaN(Date.parse(text))) return Date.parse(text);
  if (DURATION_COLUMNS.has(column.name)) return seconds(text);
  // `500Mi` before `1Gi` (a volume's Capacity).
  const bytes = /^(\d+(?:\.\d+)?)([KMGTPE])i$/.exec(text);
  if (bytes) return Number(bytes[1]) * 1024 ** ("KMGTPE".indexOf(bytes[2]!) + 1);
  return text;
}

/** A cell as text; dates are left to the caller. */
export function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

/** One `jsonl` line of `k8s.pods.logs` (server: `tools/k8s/pods.rs` `PodLogLine`). */
export interface PodLogLine {
  /** RFC 3339 with nanoseconds; empty when the line had none. */
  ts: string;
  text: string;
  /** Over 64 KiB: the rest was not sent. */
  cut?: boolean;
}

/** A container of a pod, as the Logs and Terminal views pick it. */
export interface PodContainer {
  name: string;
  image: string;
  /** An init container: it has logs, and no terminal once it ended. */
  init: boolean;
  /** `running`, `waiting`, `terminated`, or empty before the kubelet reports it. */
  state: string;
  /** Why it waits or ended (`CrashLoopBackOff`, `Completed`). */
  reason: string;
  ready: boolean;
  restarts: number;
}

const rec = (v: unknown): Record<string, unknown> => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.map(rec) : []);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** A pod's containers, its init containers last, with what its status says of each. */
export function podContainers(pod: Record<string, unknown>): PodContainer[] {
  const spec = rec(pod["spec"]);
  const status = rec(pod["status"]);
  const statuses = new Map([...list(status["containerStatuses"]), ...list(status["initContainerStatuses"])].map((s) => [str(s["name"]), s]));
  const one = (c: Record<string, unknown>, init: boolean): PodContainer => {
    const s = statuses.get(str(c["name"])) ?? {};
    const state = rec(s["state"]);
    const which = ["running", "waiting", "terminated"].find((k) => k in state) ?? "";
    return {
      name: str(c["name"]),
      image: str(c["image"]),
      init,
      state: which,
      reason: str(rec(state[which])["reason"]),
      ready: s["ready"] === true,
      restarts: typeof s["restartCount"] === "number" ? s["restartCount"] : 0,
    };
  };
  return [...list(spec["containers"]).map((c) => one(c, false)), ...list(spec["initContainers"]).map((c) => one(c, true))];
}

/** The container a view opens on: kubectl's `default-container` annotation, else the first. */
export function defaultContainer(pod: Record<string, unknown>, containers: readonly PodContainer[]): string {
  const named = str(rec(rec(pod["metadata"])["annotations"])["kubectl.kubernetes.io/default-container"]);
  return containers.some((c) => c.name === named) ? named : (containers[0]?.name ?? "");
}

/**
 * After a reconnect from `sinceTime` (which is inclusive): the lines not shown yet. `seenAtLast`
 * lines with the last time were already shown.
 */
export function newerLines(lines: readonly PodLogLine[], lastTs: string, seenAtLast: number): PodLogLine[] {
  let skip = seenAtLast;
  return lines.filter((l) => {
    if (l.ts === "" || l.ts > lastTs) return true;
    if (l.ts === lastTs && skip > 0) {
      skip -= 1;
      return false;
    }
    return l.ts === lastTs;
  });
}
