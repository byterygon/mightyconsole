// The namespace map's model (DOC-21 OQ 84, mockup frame m-map): from the map's projections of the
// lists the tab watches (OQ 106) to boxes in four columns and the edges between them. Pure, so
// it is tested without a browser. Left to right: Ingresses → Services → workloads holding their
// pod rows → Nodes. Edges: an Ingress rule to its Service (labelled with the path), a Service to
// the pods its EndpointSlices name (out to a bus, then into each pod), a pod to its node (dashed).
import { type Kind, TREE_GROUPS } from "./model";
import { type OutsidePeer, type Port, allowed, matches, peersOf, policyPod, portText, selects, typesOf } from "./policy";

export type Obj = Record<string, unknown>;
export type Tone = "ok" | "warn" | "bad" | "done";

/** The kinds the map watches, by their tree kind. */
export const MAP_KINDS = {
  ingresses: kindNamed("Ingress"),
  services: kindNamed("Service"),
  endpointslices: kindNamed("EndpointSlice"),
  pods: kindNamed("Pod"),
  nodes: kindNamed("Node"),
  deployments: kindNamed("Deployment"),
  replicasets: kindNamed("ReplicaSet"),
  statefulsets: kindNamed("StatefulSet"),
  daemonsets: kindNamed("DaemonSet"),
  jobs: kindNamed("Job"),
  cronjobs: kindNamed("CronJob"),
  configmaps: kindNamed("ConfigMap"),
  secrets: kindNamed("Secret"),
  persistentvolumeclaims: kindNamed("PersistentVolumeClaim"),
  horizontalpodautoscalers: { group: "autoscaling", version: "v2", resource: "horizontalpodautoscalers", kind: "HorizontalPodAutoscaler", namespaced: true },
  networkpolicies: kindNamed("NetworkPolicy"),
} as const;
/** The kinds watched only while their layer is shown. */
export const LAYER_KINDS: Record<"nodes" | "config" | "policies", readonly MapKind[]> = {
  nodes: ["nodes"],
  config: ["configmaps", "secrets", "persistentvolumeclaims", "horizontalpodautoscalers"],
  policies: ["networkpolicies"],
};
export type MapKind = keyof typeof MAP_KINDS;
export type MapLists = Partial<Record<MapKind, readonly Obj[]>>;

function kindNamed(kind: string): Kind {
  const found = TREE_GROUPS.flatMap((g) => g.kinds).find((k) => k.kind === kind);
  if (!found) throw new Error(`no kind ${kind}`);
  return found;
}

export interface MapOptions {
  /** The Nodes column and the runs-on edges. */
  nodes: boolean;
  /** A ReplicaSet as a box of its own, not folded into its Deployment. */
  replicaSets: boolean;
  /** Pods that ran to completion (phase Succeeded). */
  completed: boolean;
  /** ConfigMaps, Secrets (metadata only), PVCs, HPAs (a chip on their workload) and CronJobs, with dotted uses edges. */
  config: boolean;
  /** NetworkPolicies, and a shield chip on each workload counting those that select it. */
  policies: boolean;
}

/** Above this many objects the tab asks to narrow instead of drawing. */
export const MAX_OBJECTS = 300;
/** Above this many pods, runs-on edges are drawn only for what is lit. */
export const RUNS_ALL_UP_TO = 40;
/** A workload shows every pod up to this many; above, the ones that need a look first, then one folded row. */
const ROWS_UNFOLDED = 3;
const ROWS_FOLDED = 2;

/** Layout (px at zoom 1), as the mockup draws it. */
export const COLUMNS = {
  ingress: { x: 16, w: 148 },
  service: { x: 196, w: 136 },
  workload: { x: 364, w: 250 },
  // The gap before the nodes holds a selected policy's arcs.
  node: { x: 676, w: 136 },
} as const;
export const TOP = 48;
const GAP = 12;
const CARD_H = 46;
const GROUP_HEAD = 32;
const ROW_STEP = 40;
export const ROW_H = 34;
const SMALL_H = 40;
const LABEL_H = 24;
const HOST_H = 22;
const RULE_H = 24;
const BUS = 16;

export interface PodRow {
  type: "pod";
  id: string;
  name: string;
  tone: Tone;
  phase: string;
  /** `ready/total` containers. */
  ready: string;
  restarts: number;
  /** Why it is not running (CrashLoopBackOff…). */
  reason: string | undefined;
  node: string | undefined;
  created: string | undefined;
  y: number;
}

export interface FoldedRow {
  type: "folded";
  id: string;
  /** The pods it stands for. */
  pods: readonly string[];
  y: number;
}

export interface MapBox {
  id: string;
  column: keyof typeof COLUMNS;
  /** The service column's sections, and the Outside group of an Egress policy. */
  section?: "config" | "policies" | "outside";
  kind: Kind;
  name: string;
  tone: Tone;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Workloads: `ready/desired`. Services: their ports. Ingresses: the class. Nodes: Ready or NotReady. */
  detail: string;
  /** Services: the selector matches no pod (drawn ending in ∅). */
  empty?: boolean;
  /** Services: ready endpoints; headless ones show their ports instead. */
  endpoints?: number;
  headless?: boolean;
  /** Ingresses: hosts and rules (path → Service, the y of the rule's row). */
  hosts?: readonly string[];
  rules?: readonly { path: string; service: string; y: number; known: boolean }[];
  /** Workloads: pod rows. */
  rows?: readonly (PodRow | FoldedRow)[];
  /** A Service's ClusterIP, selector and ports, for the side pane. */
  meta?: Obj;
  /** Workloads: the HPA's range ("HPA 3–10"), and how many NetworkPolicies select its pods. */
  hpa?: string;
  shield?: number;
}

export interface MapEdge {
  id: string;
  kind: "rule" | "endpoint" | "runs" | "uses" | "selects" | "allow" | "block";
  from: string;
  to: string;
  d: string;
  label?: string;
  warn?: boolean;
  /** Policy arcs: where the arc turns, for its port label or its ✕. */
  turn?: { x: number; y: number };
}

export interface MapLabel {
  key: "config" | "policies" | "outside";
  x: number;
  y: number;
}

export interface MapModel {
  labels: readonly MapLabel[];
  boxes: readonly MapBox[];
  edges: readonly MapEdge[];
  /** Pod id → the id of the box and the row it is drawn in (a folded row for a folded pod). */
  podAt: ReadonlyMap<string, { box: string; row: string }>;
  objects: number;
  pods: number;
  completedHidden: number;
  width: number;
  height: number;
}

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const num = (v: unknown) => (typeof v === "number" ? v : 0);
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);
const meta = (o: Obj) => obj(o["metadata"]);
const nameOf = (o: Obj) => str(meta(o)["name"]) ?? "";

/** The owner a controller set (`controller: true`), else the first. */
function ownerOf(o: Obj): { kind: string; name: string } | null {
  const owners = arr(meta(o)["ownerReferences"]);
  const owner = owners.find((r) => r["controller"] === true) ?? owners[0];
  return owner ? { kind: str(owner["kind"]) ?? "", name: str(owner["name"]) ?? "" } : null;
}

const BAD_REASONS = /CrashLoopBackOff|ImagePullBackOff|ErrImagePull|Err|Error|OOMKilled|CreateContainer/;

/** A pod's row facts: tone, phase (or the waiting reason), ready containers, restarts. */
export function podFacts(pod: Obj): Pick<PodRow, "tone" | "phase" | "ready" | "restarts" | "reason"> {
  const status = obj(pod["status"]);
  const phase = str(status["phase"]) ?? "Unknown";
  const statuses = arr(status["containerStatuses"]);
  const ready = statuses.filter((c) => c["ready"] === true).length;
  const total = Math.max(statuses.length, arr(obj(pod["spec"])["containers"]).length);
  const restarts = statuses.reduce((n, c) => n + num(c["restartCount"]), 0);
  const waiting = statuses.map((c) => str(obj(obj(c["state"])["waiting"])["reason"]) ?? str(obj(obj(c["state"])["terminated"])["reason"])).find((r) => r !== undefined && r !== "Completed");
  const reason = waiting ?? str(status["reason"]);
  const tone: Tone = phase === "Succeeded" ? "done" : phase === "Failed" || (reason !== undefined && BAD_REASONS.test(reason)) ? "bad" : phase === "Running" && ready === total ? "ok" : "warn";
  return { tone, phase, ready: `${ready}/${total}`, restarts, reason };
}

const TONE_ORDER: Record<Tone, number> = { bad: 0, warn: 1, ok: 2, done: 3 };

/** Stacks boxes in a column at their wished y, in that order, at least GAP apart. */
function stack<T extends { wish: number; h: number }>(items: T[]): (T & { y: number })[] {
  let bottom = TOP - GAP;
  return items
    .slice()
    .sort((a, b) => a.wish - b.wish)
    .map((item) => {
      // A box with nothing to line up with (wish Infinity) goes under the others.
      const y = Math.max(Number.isFinite(item.wish) ? Math.round(item.wish) : 0, bottom + GAP);
      bottom = y + item.h;
      return { ...item, y };
    });
}

const mean = (values: readonly number[], otherwise: number) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : otherwise);

/** A horizontal S-curve from (x1, y1) to (x2, y2). */
export function curve(x1: number, y1: number, x2: number, y2: number): string {
  const m = (x1 + x2) / 2;
  return `M${x1} ${y1} C${m} ${y1} ${m} ${y2} ${x2} ${y2}`;
}

/** A Service's wire: out to its bus, along it, then into the row at `y`. */
function wire(x: number, y0: number, toX: number, y: number): string {
  const b = x + BUS;
  const d = Math.sign(y - y0) * 6;
  return d ? `M${x} ${y0} H${b - 6} Q${b} ${y0} ${b} ${y0 + d} V${y - d} Q${b} ${y} ${b + 6} ${y} H${toX}` : `M${x} ${y0} H${toX}`;
}

/** The map's boxes and edges for these lists. */
export function buildMap(lists: MapLists, options: MapOptions): MapModel {
  const list = (k: MapKind) => lists[k] ?? [];
  const allPods = list("pods");
  const completedHidden = options.completed ? 0 : allPods.filter((p) => str(obj(p["status"])["phase"]) === "Succeeded").length;
  const pods = options.completed ? allPods : allPods.filter((p) => str(obj(p["status"])["phase"]) !== "Succeeded");

  // Owners: a pod's controller, a ReplicaSet folded into its Deployment, a Job into its CronJob.
  const owned = new Map<string, { kind: string; name: string } | null>();
  for (const rs of list("replicasets")) owned.set(`ReplicaSet/${nameOf(rs)}`, ownerOf(rs));
  for (const job of list("jobs")) owned.set(`Job/${nameOf(job)}`, ownerOf(job));
  const workloadOf = (pod: Obj): { kind: string; name: string } => {
    let owner = ownerOf(pod) ?? { kind: "Pod", name: nameOf(pod) };
    const up = owned.get(`${owner.kind}/${owner.name}`);
    if (up && ((owner.kind === "ReplicaSet" && !options.replicaSets && up.kind === "Deployment") || (owner.kind === "Job" && up.kind === "CronJob"))) owner = up;
    return owner;
  };

  // Workloads: every Deployment, StatefulSet and DaemonSet; another kind only with pods to show.
  const sources: Record<string, { kind: Kind; list: readonly Obj[] }> = {
    Deployment: { kind: MAP_KINDS.deployments, list: list("deployments") },
    StatefulSet: { kind: MAP_KINDS.statefulsets, list: list("statefulsets") },
    DaemonSet: { kind: MAP_KINDS.daemonsets, list: list("daemonsets") },
    ReplicaSet: { kind: MAP_KINDS.replicasets, list: list("replicasets") },
    Job: { kind: MAP_KINDS.jobs, list: list("jobs") },
    CronJob: { kind: MAP_KINDS.cronjobs, list: list("cronjobs") },
  };
  const groups = new Map<string, { kind: Kind; name: string; object: Obj | undefined; pods: Obj[] }>();
  const groupId = (kind: string, name: string) => `wl/${kind}/${name}`;
  for (const k of ["Deployment", "StatefulSet", "DaemonSet", ...(options.config ? ["CronJob"] : [])]) for (const o of sources[k]!.list) groups.set(groupId(k, nameOf(o)), { kind: sources[k]!.kind, name: nameOf(o), object: o, pods: [] });
  for (const pod of pods) {
    const w = workloadOf(pod);
    const id = groupId(w.kind, w.name);
    if (!groups.has(id)) groups.set(id, { kind: sources[w.kind]?.kind ?? MAP_KINDS.pods, name: w.name, object: sources[w.kind]?.list.find((o) => nameOf(o) === w.name), pods: [] });
    groups.get(id)!.pods.push(pod);
  }

  // Services and the pods their EndpointSlices name.
  const endpointsOf = new Map<string, { pods: Set<string>; ready: number }>();
  for (const slice of list("endpointslices")) {
    const service = str(obj(meta(slice)["labels"])["kubernetes.io/service-name"]);
    if (!service) continue;
    const e = endpointsOf.get(service) ?? { pods: new Set<string>(), ready: 0 };
    for (const ep of arr(slice["endpoints"])) {
      const ref = obj(ep["targetRef"]);
      if (str(ref["kind"]) === "Pod" && str(ref["name"])) e.pods.add(str(ref["name"])!);
      if (obj(ep["conditions"])["ready"] !== false) e.ready += 1;
    }
    endpointsOf.set(service, e);
  }
  const shownPods = new Set(pods.map(nameOf));

  // Workload boxes, stacked: those an Ingress reaches first, then those a Service reaches, then the rest; by name.
  const routed = new Set(list("ingresses").flatMap((i) => arr(obj(i["spec"])["rules"]).flatMap((r) => arr(obj(r["http"])["paths"]).map((p) => str(obj(obj(p["backend"])["service"])["name"])))));
  const rank = new Map<string, number>();
  for (const [service, e] of endpointsOf) for (const p of e.pods) rank.set(p, Math.min(rank.get(p) ?? 2, routed.has(service) ? 0 : 1));
  const rankOf = (g: { pods: Obj[] }) => Math.min(2, ...g.pods.map((p) => rank.get(nameOf(p)) ?? 2));
  const podAt = new Map<string, { box: string; row: string }>();
  const workloads: MapBox[] = [];
  let y = TOP;
  const ordered = [...groups.entries()].sort(([, a], [, b]) => rankOf(a) - rankOf(b) || a.name.localeCompare(b.name));
  for (const [id, g] of ordered) {
    const facts = g.pods.map((p) => ({ pod: p, ...podFacts(p) })).sort((a, b) => TONE_ORDER[a.tone] - TONE_ORDER[b.tone] || nameOf(a.pod).localeCompare(nameOf(b.pod)));
    const shown = facts.length <= ROWS_UNFOLDED ? facts : facts.slice(0, ROWS_FOLDED);
    const rows: (PodRow | FoldedRow)[] = shown.map((f, i) => {
      const name = nameOf(f.pod);
      const row: PodRow = { type: "pod", id: `pod/${name}`, name, tone: f.tone, phase: f.phase, ready: f.ready, restarts: f.restarts, reason: f.reason, node: str(obj(f.pod["spec"])["nodeName"]), created: str(meta(f.pod)["creationTimestamp"]), y: y + GROUP_HEAD + i * ROW_STEP };
      podAt.set(row.id, { box: id, row: row.id });
      return row;
    });
    if (shown.length < facts.length) {
      const folded: FoldedRow = { type: "folded", id: `${id}/more`, pods: facts.slice(shown.length).map((f) => `pod/${nameOf(f.pod)}`), y: y + GROUP_HEAD + shown.length * ROW_STEP };
      for (const p of folded.pods) podAt.set(p, { box: id, row: folded.id });
      rows.push(folded);
    }
    const h = GROUP_HEAD + Math.max(rows.length, 1) * ROW_STEP + 2;
    const hpa = options.config ? list("horizontalpodautoscalers").find((a) => str(obj(obj(a["spec"])["scaleTargetRef"])["kind"]) === g.kind.kind && str(obj(obj(a["spec"])["scaleTargetRef"])["name"]) === g.name) : undefined;
    const shield = options.policies ? list("networkpolicies").filter((pol) => g.pods.some((p) => selects(pol, policyPod(p)))).length : 0;
    const detail = g.kind.kind === "CronJob" ? (str(obj(g.object?.["spec"])["schedule"]) ?? "") : readyText(g.kind.kind, g.object, facts.map((f) => f.tone));
    workloads.push({ id, column: "workload", kind: g.kind, name: g.name, tone: workloadTone(g.kind.kind, g.object, facts.map((f) => f.tone)), x: COLUMNS.workload.x, y, w: COLUMNS.workload.w, h, detail, rows, ...(hpa ? { hpa: `HPA ${num(obj(hpa["spec"])["minReplicas"]) || 1}–${num(obj(hpa["spec"])["maxReplicas"])}` } : {}), ...(shield ? { shield } : {}) });
    y += h + GAP;
  }
  const rowY = new Map<string, number>();
  for (const w of workloads) for (const r of w.rows ?? []) rowY.set(r.id, r.y + ROW_H / 2);
  const centreOfPod = (pod: string) => rowY.get(podAt.get(pod)?.row ?? "") ;

  // Service boxes at the middle of their pods.
  const services = stack(
    list("services").map((s) => {
      const name = nameOf(s);
      const e = endpointsOf.get(name);
      const targets = [...(e?.pods ?? [])].filter((p) => shownPods.has(p)).map((p) => `pod/${p}`);
      const ys = targets.map(centreOfPod).filter((v): v is number => v !== undefined);
      return { s, name, targets, wish: mean(ys, Number.POSITIVE_INFINITY) - CARD_H / 2, h: CARD_H, ready: e?.ready ?? 0 };
    }),
  ).map(({ s, name, targets, y: sy, ready }): MapBox & { targets: string[] } => {
    const spec = obj(s["spec"]);
    const headless = str(spec["clusterIP"]) === "None";
    const ports = arr(spec["ports"]).map((p) => `:${num(p["port"])}`).join(", ");
    const selector = Object.keys(obj(spec["selector"])).length > 0;
    const empty = selector && targets.length === 0;
    return { id: `svc/${name}`, column: "service", kind: MAP_KINDS.services, name, tone: empty ? "warn" : "ok", x: COLUMNS.service.x, y: sy, w: COLUMNS.service.w, h: CARD_H, detail: ports, endpoints: ready, headless, empty, meta: spec, targets };
  });
  const serviceBox = new Map(services.map((s) => [s.name, s]));

  // Ingress boxes at the middle of their Services; one row per rule.
  const ingresses = stack(
    list("ingresses").map((i) => {
      const spec = obj(i["spec"]);
      const rules = arr(spec["rules"]).flatMap((r) => arr(obj(r["http"])["paths"]).map((p) => ({ host: str(r["host"]) ?? "*", path: str(p["path"]) ?? "/", service: str(obj(obj(p["backend"])["service"])["name"]) ?? "" })));
      const backend = str(obj(obj(spec["defaultBackend"])["service"])["name"]);
      if (backend) rules.push({ host: "*", path: "*", service: backend });
      const hosts = [...new Set(rules.map((r) => r.host).filter((h) => h !== "*"))];
      const ys = rules.map((r) => serviceBox.get(r.service)).filter((s) => s !== undefined).map((s) => s.y + CARD_H / 2);
      const h = CARD_H + hosts.length * HOST_H + rules.length * RULE_H + 8;
      return { name: nameOf(i), cls: str(spec["ingressClassName"]), rules, hosts, wish: mean(ys, Number.POSITIVE_INFINITY) - h / 2, h };
    }),
  ).map(({ name, cls, rules, hosts, y: iy, h }): MapBox => {
    const first = iy + CARD_H + hosts.length * HOST_H;
    return { id: `ing/${name}`, column: "ingress", kind: MAP_KINDS.ingresses, name, tone: rules.every((r) => serviceBox.get(r.service)?.empty === false) ? "ok" : "warn", x: COLUMNS.ingress.x, y: iy, w: COLUMNS.ingress.w, h, detail: cls ?? "", hosts, rules: rules.map((r, n) => ({ path: r.path, service: r.service, y: first + n * RULE_H + RULE_H / 2, known: serviceBox.has(r.service) })) };
  });

  // Node boxes at the middle of their pods.
  const podsOn = new Map<string, string[]>();
  for (const p of pods) {
    const node = str(obj(p["spec"])["nodeName"]);
    if (node) podsOn.set(node, [...(podsOn.get(node) ?? []), `pod/${nameOf(p)}`]);
  }
  const nodes = options.nodes
    ? stack(
        list("nodes")
          .filter((n) => podsOn.has(nameOf(n)))
          .map((n) => ({ n, wish: mean((podsOn.get(nameOf(n)) ?? []).map(centreOfPod).filter((v): v is number => v !== undefined), 0) - CARD_H / 2, h: CARD_H })),
      ).map(({ n, y: ny }): MapBox => {
        const ready = arr(obj(n["status"])["conditions"]).some((c) => c["type"] === "Ready" && c["status"] === "True");
        return { id: `node/${nameOf(n)}`, column: "node", kind: MAP_KINDS.nodes, name: nameOf(n), tone: ready ? "ok" : "bad", x: COLUMNS.node.x, y: ny, w: COLUMNS.node.w, h: CARD_H, detail: ready ? "Ready" : "NotReady" };
      })
    : [];

  // Edges.
  const edges: MapEdge[] = [];
  const sx = COLUMNS.service.x + COLUMNS.service.w;
  const into = COLUMNS.workload.x + 8;
  for (const i of ingresses)
    for (const r of i.rules ?? []) {
      const s = serviceBox.get(r.service);
      if (s) edges.push({ id: `${i.id}>${s.id}>${r.path}`, kind: "rule", from: i.id, to: s.id, d: curve(i.x + i.w, r.y, s.x, s.y + CARD_H / 2), label: r.path, warn: s.empty === true });
    }
  for (const s of services) {
    const y0 = s.y + CARD_H / 2;
    for (const p of s.targets) {
      const py = centreOfPod(p);
      if (py !== undefined) edges.push({ id: `${s.id}>${p}`, kind: "endpoint", from: s.id, to: p, d: wire(sx, y0, into, py) });
    }
  }
  const nodeBox = new Map(nodes.map((n) => [n.name, n]));
  for (const p of pods) {
    const n = nodeBox.get(str(obj(p["spec"])["nodeName"]) ?? "");
    const id = `pod/${nameOf(p)}`;
    const py = centreOfPod(id);
    if (n && py !== undefined) edges.push({ id: `${id}>${n.id}`, kind: "runs", from: id, to: n.id, d: curve(COLUMNS.workload.x + COLUMNS.workload.w - 8, py, n.x, n.y + CARD_H / 2) });
  }

  // Under the Services: config and storage, then the network policies; small boxes, one after another.
  const labels: MapLabel[] = [];
  const small: MapBox[] = [];
  let below = Math.max(TOP, ...services.map((b) => b.y + b.h)) + GAP;
  const section = (key: "config" | "policies", items: { kind: Kind; name: string; detail: string; id: string }[]) => {
    if (items.length === 0) return;
    labels.push({ key, x: COLUMNS.service.x, y: below + 4 });
    below += LABEL_H;
    for (const it of items) {
      small.push({ id: it.id, column: "service", section: key, kind: it.kind, name: it.name, tone: "ok", x: COLUMNS.service.x, y: below, w: COLUMNS.service.w, h: SMALL_H, detail: it.detail });
      below += SMALL_H + GAP / 2;
    }
    below += GAP;
  };
  if (options.config) {
    section("config", [
      // Every namespace has kube-root-ca.crt and service-account tokens: not drawn.
      ...list("configmaps").filter((c) => nameOf(c) !== "kube-root-ca.crt").map((c) => ({ kind: MAP_KINDS.configmaps, name: nameOf(c), detail: "ConfigMap", id: `cm/${nameOf(c)}` })),
      ...list("secrets").filter((c) => str(c["type"]) !== "kubernetes.io/service-account-token").map((c) => ({ kind: MAP_KINDS.secrets, name: nameOf(c), detail: "Secret", id: `secret/${nameOf(c)}` })),
      ...list("persistentvolumeclaims").map((c) => ({ kind: MAP_KINDS.persistentvolumeclaims, name: nameOf(c), detail: `PVC · ${str(obj(c["status"])["phase"]) ?? ""}`, id: `pvc/${nameOf(c)}` })),
    ]);
  }
  if (options.policies) {
    section(
      "policies",
      list("networkpolicies").map((pol) => {
        const types = typesOf(pol);
        const targets = workloads.filter((w) => groups.get(w.id)?.pods.some((p) => selects(pol, policyPod(p)))).map((w) => w.name);
        const selector = obj(obj(pol["spec"])["podSelector"]);
        const what = Object.keys(selector).length === 0 ? "*" : targets.join(", ");
        return { kind: MAP_KINDS.networkpolicies, name: nameOf(pol), detail: `${[types.ingress && "Ingress", types.egress && "Egress"].filter(Boolean).join(" + ")} · ${what}`, id: `pol/${nameOf(pol)}` };
      }),
    );
  }
  const smallAt = new Map(small.map((b) => [b.id, b]));
  // Dotted uses edges: a ConfigMap, Secret or PVC into each pod row that mounts or reads it.
  const seen = new Set<string>();
  for (const p of options.config ? pods : []) {
    const at = podAt.get(`pod/${nameOf(p)}`);
    const py = centreOfPod(`pod/${nameOf(p)}`);
    if (!at || py === undefined) continue;
    for (const ref of usesOf(p)) {
      const b = smallAt.get(ref);
      const id = `${ref}>${at.row}`;
      if (!b || seen.has(id)) continue;
      seen.add(id);
      edges.push({ id, kind: "uses", from: ref, to: at.row, d: curve(b.x + b.w, b.y + SMALL_H / 2, into, py) });
    }
  }
  // A policy to the pods it selects: drawn only while it is selected (the beam).
  for (const pol of options.policies ? list("networkpolicies") : []) {
    const b = smallAt.get(`pol/${nameOf(pol)}`)!;
    for (const p of pods) {
      const py = centreOfPod(`pod/${nameOf(p)}`);
      if (py !== undefined && selects(pol, policyPod(p))) edges.push({ id: `${b.id}>pod/${nameOf(p)}`, kind: "selects", from: b.id, to: `pod/${nameOf(p)}`, d: curve(b.x + b.w, b.y + SMALL_H / 2, into, py) });
    }
  }

  const boxes: MapBox[] = [...ingresses, ...services.map(({ targets: _, ...s }) => s), ...small, ...workloads, ...nodes];
  const bottom = Math.max(TOP, ...boxes.map((b) => b.y + b.h));
  return {
    labels,
    boxes,
    edges,
    podAt,
    objects: ingresses.length + services.length + small.length + workloads.length + pods.length + nodes.length,
    pods: pods.length,
    completedHidden,
    width: (options.nodes ? COLUMNS.node.x + COLUMNS.node.w : COLUMNS.workload.x + COLUMNS.workload.w) + 16,
    height: bottom + 80,
  };
}

/** The ConfigMaps, Secrets and PVCs a pod reads or mounts, as box ids. */
function usesOf(pod: Obj): string[] {
  const spec = obj(pod["spec"]);
  const out: string[] = [];
  for (const v of arr(spec["volumes"])) {
    if (str(obj(v["configMap"])["name"])) out.push(`cm/${str(obj(v["configMap"])["name"])}`);
    if (str(obj(v["secret"])["secretName"])) out.push(`secret/${str(obj(v["secret"])["secretName"])}`);
    if (str(obj(v["persistentVolumeClaim"])["claimName"])) out.push(`pvc/${str(obj(v["persistentVolumeClaim"])["claimName"])}`);
    for (const src of arr(obj(v["projected"])["sources"])) {
      if (str(obj(src["configMap"])["name"])) out.push(`cm/${str(obj(src["configMap"])["name"])}`);
      if (str(obj(src["secret"])["name"])) out.push(`secret/${str(obj(src["secret"])["name"])}`);
    }
  }
  for (const c of arr(spec["containers"])) {
    for (const f of arr(c["envFrom"])) {
      if (str(obj(f["configMapRef"])["name"])) out.push(`cm/${str(obj(f["configMapRef"])["name"])}`);
      if (str(obj(f["secretRef"])["name"])) out.push(`secret/${str(obj(f["secretRef"])["name"])}`);
    }
    for (const e of arr(c["env"])) {
      const from = obj(e["valueFrom"]);
      if (str(obj(from["configMapKeyRef"])["name"])) out.push(`cm/${str(obj(from["configMapKeyRef"])["name"])}`);
      if (str(obj(from["secretKeyRef"])["name"])) out.push(`secret/${str(obj(from["secretKeyRef"])["name"])}`);
    }
  }
  return out;
}

function desiredOf(kind: string, o: Obj | undefined): { ready: number; desired: number } | null {
  if (!o) return null;
  const spec = obj(o["spec"]);
  const status = obj(o["status"]);
  if (kind === "DaemonSet") return { ready: num(status["numberReady"]), desired: num(status["desiredNumberScheduled"]) };
  if (kind === "Deployment" || kind === "StatefulSet" || kind === "ReplicaSet") return { ready: num(status["readyReplicas"]), desired: typeof spec["replicas"] === "number" ? spec["replicas"] : 1 };
  return null;
}

function readyText(kind: string, o: Obj | undefined, tones: readonly Tone[]): string {
  const d = desiredOf(kind, o);
  return d ? `${d.ready}/${d.desired}` : `${tones.filter((t) => t === "ok" || t === "done").length}/${tones.length}`;
}

function workloadTone(kind: string, o: Obj | undefined, tones: readonly Tone[]): Tone {
  if (tones.includes("bad")) return "bad";
  const d = desiredOf(kind, o);
  if (d) return d.desired === 0 ? "done" : d.ready === 0 ? "bad" : d.ready < d.desired || tones.includes("warn") ? "warn" : "ok";
  return tones.includes("warn") ? "warn" : tones.length && tones.every((t) => t === "done") ? "done" : "ok";
}

/**
 * What a selection lights: the selected box, everything upstream of it (who sends to it) and
 * downstream (where it leads), and the workloads holding lit pods. A workload starts from its
 * pods; a folded row from the pods it stands for.
 */
export function litBy(model: MapModel, selected: string | null): { boxes: ReadonlySet<string>; edges: ReadonlySet<string> } {
  if (selected === null) return { boxes: new Set(), edges: new Set() };
  const box = model.boxes.find((b) => b.id === selected);
  const folded = model.boxes.flatMap((b) => b.rows ?? []).find((r) => r.id === selected);
  const start = new Set<string>([selected]);
  if (box?.rows) for (const [pod, at] of model.podAt) if (at.box === box.id) start.add(pod);
  if (folded?.type === "folded") for (const p of folded.pods) start.add(p);
  const walk = (from: "from" | "to", to: "from" | "to") => {
    const seen = new Set(start);
    const queue = [...start];
    while (queue.length) {
      const id = queue.pop()!;
      for (const e of model.edges) if (e[to] === id && !seen.has(e[from])) (seen.add(e[from]), queue.push(e[from]));
    }
    return seen;
  };
  const boxes = new Set([...walk("from", "to"), ...walk("to", "from")]);
  for (const id of [...boxes]) {
    const at = model.podAt.get(id);
    if (at) (boxes.add(at.box), boxes.add(at.row));
  }
  const edges = new Set(model.edges.filter((e) => boxes.has(e.from) && boxes.has(e.to)).map((e) => e.id));
  return { boxes, edges };
}

/** The side pane's trace: the lit boxes column by column (Ingress → Service → workload → Node). */
export function traceOf(model: MapModel, lit: ReadonlySet<string>): MapBox[] {
  const order = ["ingress", "service", "workload", "node"];
  return model.boxes.filter((b) => lit.has(b.id)).sort((a, b) => order.indexOf(a.column) - order.indexOf(b.column) || a.y - b.y);
}

/** kubectl's short age: 45s, 12m, 3h, 2d. */
export function shortAge(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const s = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86_400 ? `${Math.floor(s / 3600)}h` : `${Math.floor(s / 86_400)}d`;
}

/** What a selected NetworkPolicy draws over the map (frames m-map-policy, m-map-egress). */
export interface PolicyView {
  direction: "ingress" | "egress";
  /** Where the Outside group's label goes (Egress with peers outside the namespace). */
  outsideAt: { x: number; y: number } | null;
  /** allow / block arcs between workloads (and, for Egress, into Services). */
  edges: readonly MapEdge[];
  /** Egress: the peers outside the namespace, as boxes in the node column. */
  outside: readonly MapBox[];
  /** The workloads whose pods the policy selects. */
  targets: readonly string[];
  /** For the side pane: who gets in (Ingress) or where they may go (Egress), and who is blocked. */
  allows: readonly { workload: string; ports: string }[];
  /** Ingress: the workloads kept out. Egress: the Services of the namespace these pods may not reach (as the mockup lists them), with their ports. */
  blocked: readonly { id: string; name: string; ports: string }[];
  peers: readonly OutsidePeer[];
}

/**
 * The arcs of a selected policy, judged with every policy of the namespace (`allowed`): for an
 * Ingress policy, from each other workload into those it selects; for Egress, from those it selects
 * to each other workload. A pair is drawn once, from one pod of each workload (pods of a workload
 * share labels, the usual case).
 */
export function policyView(model: MapModel, lists: MapLists, policyName: string): PolicyView | null {
  const policies = lists.networkpolicies ?? [];
  const policy = policies.find((p) => nameOf(p) === policyName);
  if (!policy) return null;
  const namespace = str(meta(policy)["namespace"]) ?? "";
  const types = typesOf(policy);
  const direction = types.ingress ? "ingress" : "egress";
  const { inside, outside: peers } = peersOf(policy, direction, namespace);
  // One pod per workload box.
  const sample = new Map<string, Obj>();
  for (const p of lists.pods ?? []) {
    const at = model.podAt.get(`pod/${nameOf(p)}`);
    if (at && !sample.has(at.box)) sample.set(at.box, p);
  }
  const box = new Map(model.boxes.map((b) => [b.id, b]));
  const targets = [...sample].filter(([, p]) => selects(policy, policyPod(p))).map(([id]) => id);
  const ports: Port[] = inside.flatMap((r) => (r.ports.length ? r.ports : [{}]));
  if (ports.length === 0) ports.push({});
  const right = COLUMNS.workload.x + COLUMNS.workload.w;
  const arc = (a: MapBox, b: MapBox) => {
    const y1 = a.y + GROUP_HEAD / 2;
    const y2 = b.y + GROUP_HEAD / 2;
    const bulge = Math.min(COLUMNS.node.x - right - 12, 16 + Math.abs(y2 - y1) / 5);
    return { d: `M${right} ${y1} C${right + bulge} ${y1}, ${right + bulge} ${y2}, ${right + 8} ${y2}`, turn: { x: right + 0.75 * bulge, y: (y1 + y2) / 2 } };
  };
  const edges: MapEdge[] = [];
  const allows: { workload: string; ports: string }[] = [];
  const blocked: { id: string; name: string; ports: string }[] = [];
  for (const t of targets) {
    for (const [other, pod] of sample) {
      if (other === t) continue;
      const [from, to] = direction === "ingress" ? [other, t] : [t, other];
      const a = policyPod(direction === "ingress" ? pod : sample.get(t)!);
      const b = policyPod(direction === "ingress" ? sample.get(t)! : pod);
      const open = ports.filter((port) => allowed(policies, namespace, a, b, port));
      const peer = box.get(other)!;
      if (open.length) {
        const label = open.some((p) => p.port === undefined) ? "" : portText(open);
        edges.push({ id: `allow/${from}>${to}`, kind: "allow", from, to, ...arc(box.get(from)!, box.get(to)!), ...(label ? { label } : {}) });
        allows.push({ workload: peer.name, ports: label });
      } else {
        // Egress: drawn only to what a pod could name, the Services of the namespace (through their workload).
        const services = model.boxes.filter((svc) => {
          const selector = obj(svc.meta?.["selector"]);
          return svc.column === "service" && !svc.section && Object.keys(selector).length > 0 && matches({ matchLabels: selector }, b.labels);
        });
        if (direction === "egress" && services.length === 0) continue;
        edges.push({ id: `block/${from}>${to}`, kind: "block", from, to, ...arc(box.get(from)!, box.get(to)!) });
        if (direction === "ingress") blocked.push({ id: other, name: peer.name, ports: "" });
        else for (const svc of services) blocked.push({ id: svc.id, name: svc.name, ports: svc.detail });
      }
    }
  }
  // Egress: what the rules name outside the namespace, stacked in the node column.
  const outside: MapBox[] = [];
  if (direction === "egress") {
    let y = Math.max(TOP, ...model.boxes.filter((b) => b.column === "node").map((b) => b.y + b.h + GAP)) + LABEL_H;
    for (const peer of peers) {
      const b: MapBox = { id: `out/${peer.name}`, column: "node", section: "outside", kind: MAP_KINDS.networkpolicies, name: peer.name, tone: "ok", x: COLUMNS.node.x, y, w: COLUMNS.node.w, h: SMALL_H, detail: portText(peer.ports) };
      outside.push(b);
      y += SMALL_H + GAP / 2;
      for (const t of targets) {
        const from = box.get(t)!;
        edges.push({ id: `allow/${t}>${b.id}`, kind: "allow", from: t, to: b.id, d: curve(right, from.y + GROUP_HEAD / 2, b.x - 2, b.y + SMALL_H / 2) });
      }
    }
  }
  const first = outside[0];
  return { direction, outsideAt: first ? { x: first.x, y: first.y - LABEL_H + 4 } : null, edges, outside, targets, allows, blocked: [...new Map(blocked.map((b) => [b.id, b])).values()], peers };
}
