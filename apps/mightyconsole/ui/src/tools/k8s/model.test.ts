import { describe, expect, test } from "vitest";
import type { TableRow } from "@/gen/api";
import { type ListState, applyWatch, cellText, customKinds, isBuiltInGroup, shownColumns } from "./model";

const row = (uid: string, name: string, cells: unknown[] = []): TableRow => ({ uid, name, namespace: "lab", cells });

describe("the list follows its watch", () => {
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
