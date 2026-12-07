import { describe, expect, test } from "vitest";
import { type MapLists, type Obj, buildMap, litBy, podFacts, shortAge, traceOf } from "./map";

const meta = (name: string, extra: Obj = {}) => ({ name, namespace: "lab", uid: name, ...extra });
const owned = (kind: string, name: string) => ({ ownerReferences: [{ kind, name, controller: true }] });
const running = (name: string, owner: Obj, node = "n1", extra: Obj = {}): Obj => ({
  metadata: meta(name, owner),
  spec: { nodeName: node, containers: [{ name: "c" }] },
  status: { phase: "Running", containerStatuses: [{ name: "c", ready: true, restartCount: 0 }] },
  ...extra,
});
const crashing = (name: string, owner: Obj): Obj => ({
  metadata: meta(name, owner),
  spec: { nodeName: "n1", containers: [{ name: "c" }] },
  status: { phase: "Running", containerStatuses: [{ name: "c", ready: false, restartCount: 37, state: { waiting: { reason: "CrashLoopBackOff" } } }] },
});

/** The lab namespace, as the mockup's m-map draws it. */
function lab(): MapLists {
  return {
    ingresses: [{ metadata: meta("web"), spec: { ingressClassName: "traefik", rules: [{ host: "web.lab.example", http: { paths: [{ path: "/", backend: { service: { name: "web" } } }, { path: "/api", backend: { service: { name: "report-api" } } }] } }] } }],
    services: [
      { metadata: meta("web"), spec: { selector: { app: "web" }, ports: [{ port: 80 }], clusterIP: "10.43.112.7" } },
      { metadata: meta("db"), spec: { selector: { app: "db" }, ports: [{ port: 5432 }], clusterIP: "None" } },
      { metadata: meta("report-api"), spec: { selector: { app: "report" }, ports: [{ port: 80 }] } },
    ],
    endpointslices: [
      { metadata: meta("web-x", { labels: { "kubernetes.io/service-name": "web" } }), endpoints: ["web-a", "web-b", "web-c"].map((p) => ({ targetRef: { kind: "Pod", name: p }, conditions: { ready: true } })) },
      { metadata: meta("db-x", { labels: { "kubernetes.io/service-name": "db" } }), endpoints: [{ targetRef: { kind: "Pod", name: "db-0" }, conditions: { ready: true } }] },
    ],
    pods: [
      running("web-a", owned("ReplicaSet", "web-6d")),
      running("web-b", owned("ReplicaSet", "web-6d")),
      running("web-c", owned("ReplicaSet", "web-6d")),
      running("db-0", owned("StatefulSet", "db")),
      crashing("crashy-1", owned("ReplicaSet", "crashy-5c")),
      { metadata: meta("migrate-x", owned("Job", "migrate")), spec: { nodeName: "n1", containers: [{ name: "c" }] }, status: { phase: "Succeeded" } },
      running("bare", {}),
    ],
    nodes: [{ metadata: meta("n1"), status: { conditions: [{ type: "Ready", status: "True" }] } }],
    deployments: [
      { metadata: meta("web"), spec: { replicas: 3 }, status: { readyReplicas: 3 } },
      { metadata: meta("crashy"), spec: { replicas: 1 }, status: {} },
    ],
    replicasets: [{ metadata: meta("web-6d", owned("Deployment", "web")) }, { metadata: meta("crashy-5c", owned("Deployment", "crashy")) }],
    statefulsets: [{ metadata: meta("db"), spec: { replicas: 1 }, status: { readyReplicas: 1 } }],
    jobs: [{ metadata: meta("migrate") }],
  };
}

const OPTIONS = { nodes: true, replicaSets: false, completed: false };

describe("buildMap", () => {
  test("four columns: a ReplicaSet folds into its Deployment, completed pods are left out", () => {
    const m = buildMap(lab(), OPTIONS);
    const ids = m.boxes.map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining(["ing/web", "svc/web", "svc/db", "svc/report-api", "wl/Deployment/web", "wl/StatefulSet/db", "wl/Deployment/crashy", "wl/Pod/bare", "node/n1"]));
    expect(ids).not.toContain("wl/Job/migrate");
    expect(m.completedHidden).toBe(1);
    const web = m.boxes.find((b) => b.id === "wl/Deployment/web")!;
    expect(web.rows?.map((r) => r.id)).toEqual(["pod/web-a", "pod/web-b", "pod/web-c"]);
    expect([web.detail, web.tone]).toEqual(["3/3", "ok"]);
    expect(m.boxes.find((b) => b.id === "wl/Deployment/crashy")?.tone).toBe("bad");
    // Columns line up as drawn, and nothing in a column overlaps.
    for (const column of ["ingress", "service", "workload", "node"]) {
      const inColumn = m.boxes.filter((b) => b.column === column).sort((a, b) => a.y - b.y);
      for (let i = 1; i < inColumn.length; i++) expect(inColumn[i]!.y).toBeGreaterThanOrEqual(inColumn[i - 1]!.y + inColumn[i - 1]!.h);
    }
  });

  test("the edges: rules with their paths, endpoints into pods, runs-on into nodes", () => {
    const m = buildMap(lab(), OPTIONS);
    const of = (kind: string) => m.edges.filter((e) => e.kind === kind).map((e) => `${e.from}>${e.to}${e.label ? ` ${e.label}` : ""}${e.warn ? " !" : ""}`);
    expect(of("rule")).toEqual(["ing/web>svc/web /", "ing/web>svc/report-api /api !"]);
    expect(of("endpoint")).toEqual(["svc/web>pod/web-a", "svc/web>pod/web-b", "svc/web>pod/web-c", "svc/db>pod/db-0"]);
    expect(of("runs")).toHaveLength(6);
    const api = m.boxes.find((b) => b.id === "svc/report-api")!;
    expect([api.empty, api.tone]).toEqual([true, "warn"]);
    expect(m.boxes.find((b) => b.id === "svc/db")?.headless).toBe(true);
  });

  test("options: ReplicaSets as boxes, completed pods shown, no nodes", () => {
    const m = buildMap(lab(), { nodes: false, replicaSets: true, completed: true });
    const ids = m.boxes.map((b) => b.id);
    expect(ids).toEqual(expect.arrayContaining(["wl/ReplicaSet/web-6d", "wl/Job/migrate", "wl/Deployment/web"]));
    expect(ids.some((id) => id.startsWith("node/"))).toBe(false);
    expect(m.edges.some((e) => e.kind === "runs")).toBe(false);
    // The Deployment stays, without pods of its own: they are its ReplicaSet's.
    expect(m.boxes.find((b) => b.id === "wl/Deployment/web")?.rows).toEqual([]);
  });

  test("a workload with many pods shows those that need a look first, then one folded row", () => {
    const lists = lab();
    lists.pods = [...["a", "b", "c", "d"].map((p) => running(`web-${p}`, owned("ReplicaSet", "web-6d"))), crashing("web-z", owned("ReplicaSet", "web-6d"))];
    const m = buildMap(lists, OPTIONS);
    const rows = m.boxes.find((b) => b.id === "wl/Deployment/web")!.rows!;
    expect(rows.map((r) => (r.type === "pod" ? r.name : `+${r.pods.length}`))).toEqual(["web-z", "web-a", "+3"]);
    // An endpoint into a folded pod ends at the folded row.
    expect(m.podAt.get("pod/web-d")).toEqual({ box: "wl/Deployment/web", row: "wl/Deployment/web/more" });
  });
});

describe("litBy", () => {
  test("a Service lights its Ingress, its pods, their workload and their node, nothing else", () => {
    const m = buildMap(lab(), OPTIONS);
    const lit = litBy(m, "svc/web");
    expect([...lit.boxes].filter((id) => !id.startsWith("pod/")).sort()).toEqual(["ing/web", "node/n1", "svc/web", "wl/Deployment/web"]);
    expect(lit.boxes.has("pod/db-0")).toBe(false);
    expect(lit.edges.has("ing/web>svc/report-api>/api")).toBe(false);
    expect(traceOf(m, lit.boxes).map((b) => b.id)).toEqual(["ing/web", "svc/web", "wl/Deployment/web", "node/n1"]);
  });

  test("a workload starts from its pods; a node lights what runs on it", () => {
    const m = buildMap(lab(), OPTIONS);
    expect(litBy(m, "wl/StatefulSet/db").boxes).toEqual(new Set(["wl/StatefulSet/db", "pod/db-0", "svc/db", "node/n1"]));
    expect(litBy(m, "node/n1").boxes.has("ing/web")).toBe(true);
    expect(litBy(m, null).boxes.size).toBe(0);
  });
});

test("podFacts and shortAge", () => {
  expect(podFacts(crashing("x", {}))).toEqual({ tone: "bad", phase: "Running", ready: "0/1", restarts: 37, reason: "CrashLoopBackOff" });
  expect(podFacts({ status: { phase: "Pending" }, spec: { containers: [{}] } }).tone).toBe("warn");
  expect(shortAge("2026-12-07T00:00:00Z", Date.parse("2026-12-09T01:00:00Z"))).toBe("2d");
  expect(shortAge("2026-12-07T00:00:00Z", Date.parse("2026-12-07T00:00:45Z"))).toBe("45s");
});
