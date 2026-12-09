import { describe, expect, test } from "vitest";
import type { TableRow } from "@/gen/api";
import { toViewer } from "./LogsPanel";
import { type ListState, applyWatch, cellText, customKinds, defaultContainer, isBuiltInGroup, newerLines, podContainers, shownColumns, sortValue } from "./model";

const row = (uid: string, name: string, cells: unknown[] = []): TableRow => ({ uid, name, namespace: "lab", cells });

describe("what a column sorts by (TSK-218)", () => {
  const value = (name: string, type: string, cell: unknown, created?: string) => sortValue({ name, type, priority: 0 }, { ...row("u", "x", [cell]), ...(created ? { created } : {}) }, 0);

  test("kubectl's durations by their length, Age by the creation time", () => {
    expect(["45s", "10m", "5d2h", "2y30d"].map((d) => value("Last Seen", "string", d))).toEqual([45, 600, 439_200, 65_664_000]);
    expect(value("Duration", "string", "2m5s")).toBe(125);
    expect(value("Last Schedule", "string", "<none>")).toBeNull();
    // The youngest first when ascending, finer than the cell's "5d".
    const young = value("Age", "string", "5d", "2026-12-04T09:00:00Z") as number;
    const old = value("Age", "string", "5d", "2026-12-04T07:00:00Z") as number;
    expect(young).toBeLessThan(old);
  });

  test("numbers as numbers, text as text, nothing last", () => {
    expect(value("Completions", "integer", 3)).toBe(3);
    expect(value("Restarts", "integer", "3 (5m ago)")).toBe(3);
    expect(value("Count", "integer", "<none>")).toBeNaN();
    // A pod's Restarts is a string column: natural text order reads "3 (5m ago)" before "10".
    expect(value("Restarts", "string", "3 (5m ago)")).toBe("3 (5m ago)");
    expect(value("Capacity", "string", "100m")).toBe("100m");
    // Binary quantities by size, not by their digits.
    expect(["500Mi", "1Gi", "1.5Gi", "2Ki"].map((q) => value("Capacity", "string", q))).toEqual([500 * 1024 ** 2, 1024 ** 3, 1.5 * 1024 ** 3, 2048]);
    expect(value("Node", "string", "<none>")).toBeNull();
    expect(value("Created At", "date", "2026-12-04T07:00:00Z")).toBe(Date.parse("2026-12-04T07:00:00Z"));
  });
});

describe("the list follows its watch", () => {
  test("a list the server cut stays cut until a resync lists everything (TSK-218)", () => {
    const cut: ListState = { columns: [], rows: [], cut: true };
    expect(applyWatch(cut, { type: "ADDED", row: row("a", "web-a") }).cut).toBe(true);
    expect(applyWatch(cut, { type: "RESYNC", rows: [] }).cut).toBeUndefined();
  });
  const columns = [{ name: "Name", type: "string", priority: 0 }];
  test("added, modified, deleted by uid; a resync replaces everything", () => {
    let s: ListState = { columns, rows: [row("b", "web-b")] };
    s = applyWatch(s, { type: "ADDED", row: row("a", "web-a") });
    expect(s.rows.map((r) => r.name)).toEqual(["web-a", "web-b"]);
    s = applyWatch(s, { type: "MODIFIED", row: row("a", "web-a", ["Running"]) });
    expect(s.rows[0]!.cells).toEqual(["Running"]);
    s = applyWatch(s, { type: "DELETED", row: row("b", "web-b") });
    expect(s.rows.map((r) => r.uid)).toEqual(["a"]);
    s = applyWatch(s, { type: "RESYNC", rows: [row("c", "db-0")], columns: [] });
    expect(s).toEqual({ columns: [], rows: [row("c", "db-0")] });
    // A delete of a row never seen changes nothing.
    expect(applyWatch(s, { type: "DELETED", row: row("zz", "x") })).toBe(s);
  });
  test("wide shows the columns kubectl -o wide adds", () => {
    const cols = [
      { name: "Name", type: "string", priority: 0 },
      { name: "IP", type: "string", priority: 1 },
    ];
    expect(shownColumns(cols, false).map((c) => c.column.name)).toEqual(["Name"]);
    expect(shownColumns(cols, true).map((c) => c.index)).toEqual([0, 1]);
    expect([cellText(null), cellText(3), cellText({ a: 1 })]).toEqual(["", "3", '{"a":1}']);
  });
});

describe("custom resources", () => {
  test("groups that are not Kubernetes' own, listable", () => {
    expect([isBuiltInGroup(""), isBuiltInGroup("apps"), isBuiltInGroup("networking.k8s.io"), isBuiltInGroup("lab.byterygon.dev")]).toEqual([true, true, true, false]);
    const found = customKinds([
      { group: "lab.byterygon.dev", version: "v1", kind: "Widget", plural: "widgets", namespaced: true, verbs: ["get", "list"], shortNames: [], categories: [] },
      { group: "apps", version: "v1", kind: "Deployment", plural: "deployments", namespaced: true, verbs: ["list"], shortNames: [], categories: [] },
      { group: "x.example", version: "v1", kind: "Review", plural: "reviews", namespaced: false, verbs: ["create"], shortNames: [], categories: [] },
    ]);
    expect([...found.keys()]).toEqual(["lab.byterygon.dev"]);
    expect(found.get("lab.byterygon.dev")![0]!.resource).toBe("widgets");
  });
});

describe("a pod's containers, for Logs and Terminal", () => {
  const pod = {
    metadata: { annotations: { "kubectl.kubernetes.io/default-container": "app" } },
    spec: { containers: [{ name: "proxy", image: "envoy:1.31" }, { name: "app", image: "nginx:1.27" }], initContainers: [{ name: "migrate", image: "busybox" }] },
    status: {
      containerStatuses: [
        { name: "app", ready: true, restartCount: 2, state: { running: { startedAt: "2026-12-06T10:00:00Z" } } },
        { name: "proxy", ready: false, restartCount: 0, state: { waiting: { reason: "CrashLoopBackOff" } } },
      ],
      initContainerStatuses: [{ name: "migrate", ready: false, restartCount: 0, state: { terminated: { reason: "Completed", exitCode: 0 } } }],
    },
  };
  test("their state, reason and restarts; init containers last", () => {
    const cs = podContainers(pod);
    expect(cs.map((c) => [c.name, c.init, c.state, c.reason, c.ready, c.restarts])).toEqual([
      ["proxy", false, "waiting", "CrashLoopBackOff", false, 0],
      ["app", false, "running", "", true, 2],
      ["migrate", true, "terminated", "Completed", false, 0],
    ]);
  });
  test("kubectl's default container, else the first", () => {
    expect(defaultContainer(pod, podContainers(pod))).toBe("app");
    const plain = { ...pod, metadata: {} };
    expect(defaultContainer(plain, podContainers(plain))).toBe("proxy");
    expect(defaultContainer({}, [])).toBe("");
  });
});

describe("log lines", () => {
  test("a resumed stream skips what was shown (sinceTime is inclusive)", () => {
    const l = (ts: string, text: string) => ({ ts, text });
    const lines = [l("2026-12-06T10:00:01Z", "a"), l("2026-12-06T10:00:02Z", "b"), l("2026-12-06T10:00:02Z", "c"), l("2026-12-06T10:00:03Z", "d"), l("", "no time")];
    expect(newerLines(lines, "2026-12-06T10:00:02Z", 1).map((x) => x.text)).toEqual(["c", "d", "no time"]);
    expect(newerLines(lines, "2026-12-06T10:00:02Z", 2).map((x) => x.text)).toEqual(["d", "no time"]);
  });
  test("a cut line says so", () => {
    expect(toViewer({ ts: "t", text: "x", cut: true }, "[cut]")).toEqual({ ts: "t", text: "x [cut]" });
    expect(toViewer({ ts: "t", text: "x" }, "[cut]")).toEqual({ ts: "t", text: "x" });
  });
});
