// YAML in the browser (DOC-21 §8.6): the server handles JSON only, so the YAML view prints the
// object with `yaml` (ISC) and the editors parse it back, several documents at once, before any
// call. What the diff leaves out and what an edit starts from are here too (Open question 73).
import { parseAllDocuments, stringify } from "yaml";
import type { ApiResource } from "@/gen/api";

type Obj = Record<string, unknown>;

const record = (v: unknown): Obj => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {});

/** `value` as YAML, keys in their order, long strings on one line. */
export function toYaml(value: unknown): string {
  return stringify(value, { lineWidth: 0, aliasDuplicateObjects: false });
}

/** A document that does not parse, by its first problem (1-based line and column). */
export interface YamlProblem {
  line: number;
  column: number;
  message: string;
}

/** The documents of `text` (empty ones skipped), or the problems that stop any call. */
export function parseDocuments(text: string): { documents: Obj[]; problems: YamlProblem[] } {
  const documents: Obj[] = [];
  const problems: YamlProblem[] = [];
  for (const doc of parseAllDocuments(text, { prettyErrors: true })) {
    if (doc.errors.length > 0) {
      for (const e of doc.errors) {
        const at = e.linePos?.[0];
        problems.push({ line: at?.line ?? 1, column: at?.col ?? 1, message: e.message.split("\n")[0] ?? e.message });
      }
      continue;
    }
    const value: unknown = doc.toJS();
    if (value === null || value === undefined) continue;
    if (typeof value !== "object" || Array.isArray(value)) {
      const at = doc.contents?.range?.[0] ?? 0;
      const line = text.slice(0, at).split("\n").length;
      problems.push({ line, column: 1, message: "A document is a mapping (apiVersion, kind, metadata…)." });
      continue;
    }
    documents.push(value as Obj);
  }
  return { documents, problems };
}

/** Whether discovery says the document's kind is cluster-wide; unknown kinds count as namespaced. */
export function isClusterWide(doc: Obj, resources: readonly ApiResource[]): boolean {
  const apiVersion = typeof doc["apiVersion"] === "string" ? doc["apiVersion"] : "";
  const group = apiVersion.includes("/") ? apiVersion.split("/")[0]! : "";
  const kind = typeof doc["kind"] === "string" ? doc["kind"] : "";
  return resources.some((r) => r.group === group && r.kind === kind && !r.namespaced);
}

/** `doc` with `metadata.namespace` set to `namespace` when it has none and its kind takes one (Open question 85). */
export function withNamespace(doc: Obj, namespace: string, resources: readonly ApiResource[]): Obj {
  const metadata = record(doc["metadata"]);
  if (namespace === "" || (typeof metadata["namespace"] === "string" && metadata["namespace"] !== "") || isClusterWide(doc, resources)) return doc;
  return { ...doc, metadata: { ...metadata, namespace } };
}

/** `object` without what every apply changes (status, generation, resourceVersion, managedFields): the diff's two sides. */
export function comparable(object: Obj): Obj {
  const { status: _status, ...rest } = object;
  const metadata = { ...record(object["metadata"]) };
  delete metadata["generation"];
  delete metadata["resourceVersion"];
  delete metadata["managedFields"];
  return { ...rest, metadata };
}

/**
 * What an edit starts from: the live object without its status and the server's bookkeeping.
 * `resourceVersion` stays, so an edit of an object changed meanwhile is refused as a conflict
 * (Open question 74).
 */
export function editable(object: Obj): Obj {
  const { status: _status, ...rest } = object;
  const metadata = { ...record(object["metadata"]) };
  for (const key of ["managedFields", "generation", "creationTimestamp", "uid"]) delete metadata[key];
  return { ...rest, metadata };
}

/** How a document is named in results: `Kind namespace/name`. */
export function documentName(kind: string | undefined, namespace: string | undefined, name: string): string {
  return `${kind ?? "?"} ${namespace ? `${namespace}/` : ""}${name}`;
}
