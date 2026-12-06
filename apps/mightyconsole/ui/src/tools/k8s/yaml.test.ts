import { describe, expect, it } from "vitest";
import type { ApiResource } from "@/gen/api";
import { byNamespace, canRestart, canScale, isWeighty } from "./actions";
import { comparable, editable, isClusterWide, parseDocuments, toYaml, withNamespace } from "./yaml";

const resource = (group: string, kind: string, namespaced: boolean): ApiResource => ({ group, version: "v1", kind, plural: `${kind.toLowerCase()}s`, namespaced, verbs: [], shortNames: [], categories: [] });
const RESOURCES = [resource("", "ConfigMap", true), resource("", "Namespace", false), resource("apps", "Deployment", true)];

describe("YAML documents", () => {
  it("parses several documents and skips empty ones", () => {
    const { documents, problems } = parseDocuments("apiVersion: v1\nkind: ConfigMap\nmetadata: {name: a}\n---\n---\napiVersion: v1\nkind: Namespace\nmetadata: {name: n}\n");
    expect(problems).toEqual([]);
    expect(documents.map((d) => d["kind"])).toEqual(["ConfigMap", "Namespace"]);
  });

  it("marks a document that does not parse by its line, and a document that is not a mapping", () => {
    const bad = parseDocuments("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n   labels: x\n");
    expect(bad.problems.length).toBeGreaterThan(0);
    expect(bad.problems[0]!.line).toBe(4); // where yaml finds the bad indentation
    const scalar = parseDocuments("apiVersion: v1\n---\njust text\n");
    expect(scalar.documents).toHaveLength(1);
    expect(scalar.problems).toEqual([expect.objectContaining({ line: 3 })]);
  });

  it("gives documents without a namespace the chosen one, unless their kind is cluster-wide", () => {
    const cm = { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "a" } };
    expect(withNamespace(cm, "lab", RESOURCES)).toEqual({ ...cm, metadata: { name: "a", namespace: "lab" } });
    const own = { ...cm, metadata: { name: "a", namespace: "other" } };
    expect(withNamespace(own, "lab", RESOURCES)).toBe(own);
    const ns = { apiVersion: "v1", kind: "Namespace", metadata: { name: "n" } };
    expect(isClusterWide(ns, RESOURCES)).toBe(true);
    expect(withNamespace(ns, "lab", RESOURCES)).toBe(ns);
    // A kind discovery does not know yet (a CR of a CRD in the same batch) counts as namespaced.
    const widget = { apiVersion: "lab.example.com/v1", kind: "Widget", metadata: { name: "w" } };
    expect(withNamespace(widget, "lab", RESOURCES)).toEqual({ ...widget, metadata: { name: "w", namespace: "lab" } });
  });

  it("leaves out what every apply changes, and starts an edit from the object without its bookkeeping", () => {
    const live = { apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web", uid: "u", resourceVersion: "7", generation: 3, creationTimestamp: "t", managedFields: [{}] }, spec: { replicas: 3 }, status: { readyReplicas: 3 } };
    expect(comparable(live)).toEqual({ apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web", uid: "u", creationTimestamp: "t" }, spec: { replicas: 3 } });
    expect(editable(live)).toEqual({ apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web", resourceVersion: "7" }, spec: { replicas: 3 } });
    expect(toYaml({ a: 1, b: ["x"] })).toBe("a: 1\nb:\n  - x\n");
  });
});

describe("actions", () => {
  it("scale and restart only the workloads that take them", () => {
    const gvr = (group: string, resource: string) => ({ group, version: "v1", resource });
    expect([canScale(gvr("apps", "deployments")), canScale(gvr("apps", "daemonsets")), canScale(gvr("", "deployments"))]).toEqual([true, false, false]);
    expect([canRestart(gvr("apps", "daemonsets")), canRestart(gvr("apps", "replicasets"))]).toEqual([true, false]);
    expect([isWeighty(gvr("", "namespaces")), isWeighty(gvr("apiextensions.k8s.io", "customresourcedefinitions")), isWeighty(gvr("", "pods"))]).toEqual([true, true, false]);
  });

  it("deletes a selection namespace by namespace", () => {
    const groups = byNamespace([
      { namespace: "lab", name: "a" },
      { namespace: "other", name: "b" },
      { namespace: "lab", name: "c" },
    ]);
    expect([...groups]).toEqual([
      ["lab", ["a", "c"]],
      ["other", ["b"]],
    ]);
    expect([...byNamespace([{ name: "n" }])]).toEqual([["", ["n"]]]);
  });
});
