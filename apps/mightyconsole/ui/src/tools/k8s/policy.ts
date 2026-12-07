// NetworkPolicies as the map reads them (DOC-21 OQ 84, frames m-map-policy and m-map-egress): from
// the policies alone, as Kubernetes defines them. Traffic from pod A to pod B on a port is allowed
// when A has no Egress policy or one of them allows B on that port, and B has no Ingress policy or
// one of them allows A on that port. The map reads policies as written: it cannot know whether the
// network plugin enforces them. Only pods of the namespace are judged here (their IPs are not
// known, so an ipBlock never matches one of them).
import type { Obj } from "./map";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const arr = (v: unknown): Obj[] => (Array.isArray(v) ? v.map(obj) : []);

/** A pod as the rules need it: its labels and its named container ports. */
export interface PolicyPod {
  name: string;
  labels: Readonly<Record<string, string>>;
  /** Container port name → number, for rules and Services that name a port. */
  ports: ReadonlyMap<string, number>;
}

export interface Port {
  port?: number | string;
  protocol?: string;
}

/** `labels` match a label selector (matchLabels and matchExpressions; `{}` matches everything). */
export function matches(selector: Obj, labels: Readonly<Record<string, string>>): boolean {
  for (const [k, v] of Object.entries(obj(selector["matchLabels"]))) if (labels[k] !== v) return false;
  for (const e of arr(selector["matchExpressions"])) {
    const key = str(e["key"]) ?? "";
    const values = Array.isArray(e["values"]) ? (e["values"] as unknown[]).map(String) : [];
    const has = key in labels;
    const op = str(e["operator"]);
    if (op === "In" && !(has && values.includes(labels[key]!))) return false;
    if (op === "NotIn" && has && values.includes(labels[key]!)) return false;
    if (op === "Exists" && !has) return false;
    if (op === "DoesNotExist" && has) return false;
  }
  return true;
}

/** The directions a policy governs: its `policyTypes`, else Ingress, and Egress when it has rules for it. */
export function typesOf(policy: Obj): { ingress: boolean; egress: boolean } {
  const spec = obj(policy["spec"]);
  const types = Array.isArray(spec["policyTypes"]) ? (spec["policyTypes"] as unknown[]).map(String) : null;
  return types ? { ingress: types.includes("Ingress"), egress: types.includes("Egress") } : { ingress: true, egress: Array.isArray(spec["egress"]) };
}

export const selects = (policy: Obj, pod: PolicyPod) => matches(obj(obj(policy["spec"])["podSelector"]), pod.labels);

/** A rule's peer allows `pod` of `namespace`: a podSelector alone means this namespace; a namespaceSelector must match it. */
function peerAllows(peer: Obj, pod: PolicyPod, namespace: string): boolean {
  if (peer["ipBlock"]) return false;
  const ns = peer["namespaceSelector"];
  if (ns !== undefined && !matches(obj(ns), { "kubernetes.io/metadata.name": namespace })) return false;
  const podSelector = peer["podSelector"];
  return podSelector === undefined || matches(obj(podSelector), pod.labels);
}

/** A rule's port list allows `port` on `dest` (no list: every port; a named port is the destination's). */
function portAllows(ports: unknown, port: Port, dest: PolicyPod): boolean {
  const list = arr(ports);
  if (list.length === 0 || port.port === undefined) return true;
  const number = (p: number | string | undefined) => (typeof p === "number" ? p : p === undefined ? undefined : (dest.ports.get(p) ?? Number(p)));
  const want = number(port.port);
  const protocol = port.protocol ?? "TCP";
  return list.some((p) => {
    if ((str(p["protocol"]) ?? "TCP") !== protocol) return false;
    const from = number(p["port"] as number | string | undefined);
    if (from === undefined) return true;
    const to = typeof p["endPort"] === "number" ? p["endPort"] : from;
    return want !== undefined && want >= from && want <= to;
  });
}

/** Whether `rules` (a policy's ingress or egress) let `peer` through to or from `dest` on `port`. */
function rulesAllow(rules: unknown, peerKey: "from" | "to", peer: PolicyPod, dest: PolicyPod, port: Port, namespace: string): boolean {
  return arr(rules).some((rule) => {
    const peers = rule[peerKey];
    const peerOk = !Array.isArray(peers) || peers.length === 0 || arr(peers).some((p) => peerAllows(p, peer, namespace));
    return peerOk && portAllows(rule["ports"], port, dest);
  });
}

/** Traffic from `a` to `b` (both of `namespace`) on `port`, under `policies`. */
export function allowed(policies: readonly Obj[], namespace: string, a: PolicyPod, b: PolicyPod, port: Port): boolean {
  const egress = policies.filter((p) => typesOf(p).egress && selects(p, a));
  const ingress = policies.filter((p) => typesOf(p).ingress && selects(p, b));
  const out = egress.length === 0 || egress.some((p) => rulesAllow(obj(p["spec"])["egress"], "to", b, b, port, namespace));
  const into = ingress.length === 0 || ingress.some((p) => rulesAllow(obj(p["spec"])["ingress"], "from", a, b, port, namespace));
  return out && into;
}

/** A pod's labels and named ports, from the map's projection. */
export function policyPod(pod: Obj): PolicyPod {
  const labels = Object.fromEntries(Object.entries(obj(obj(pod["metadata"])["labels"])).filter(([, v]) => typeof v === "string")) as Record<string, string>;
  const ports = new Map<string, number>();
  for (const c of arr(obj(pod["spec"])["containers"])) for (const p of arr(c["ports"])) if (str(p["name"]) && typeof p["containerPort"] === "number") ports.set(str(p["name"])!, p["containerPort"]);
  return { name: str(obj(pod["metadata"])["name"]) ?? "", labels, ports };
}

/** The peers a rule names that the map does not draw (other namespaces, IP blocks), as the side pane lists them. */
export interface OutsidePeer {
  /** `kube-system/k8s-app=kube-dns`, `203.0.113.0/24`. */
  name: string;
  /** "namespace" or "ipBlock". */
  kind: "namespace" | "ipBlock";
  /** For an ipBlock: its except ranges. */
  except: readonly string[];
  ports: readonly Port[];
}

const selectorText = (s: Obj) => [...Object.entries(obj(s["matchLabels"])).map(([k, v]) => `${k}=${String(v)}`), ...arr(s["matchExpressions"]).map((e) => `${str(e["key"])} ${str(e["operator"])}`)].join(", ");

/**
 * What a policy's rules name, for drawing: the in-namespace peers (`peerSelectors`, each with its
 * ports; `null` when a rule lets everyone through) and those outside the namespace.
 */
export function peersOf(policy: Obj, direction: "ingress" | "egress", namespace: string): { inside: { selector: Obj | null; ports: Port[] }[]; outside: OutsidePeer[] } {
  const key = direction === "ingress" ? "from" : "to";
  const inside: { selector: Obj | null; ports: Port[] }[] = [];
  const outside: OutsidePeer[] = [];
  for (const rule of arr(obj(policy["spec"])[direction])) {
    const ports = arr(rule["ports"]).map((p) => ({ ...(p["port"] !== undefined ? { port: p["port"] as number | string } : {}), protocol: str(p["protocol"]) ?? "TCP" }));
    const peers = rule[key];
    if (!Array.isArray(peers) || peers.length === 0) {
      inside.push({ selector: null, ports });
      continue;
    }
    for (const peer of arr(peers)) {
      const block = obj(peer["ipBlock"]);
      if (peer["ipBlock"]) {
        outside.push({ name: str(block["cidr"]) ?? "", kind: "ipBlock", except: Array.isArray(block["except"]) ? (block["except"] as unknown[]).map(String) : [], ports });
        continue;
      }
      const ns = peer["namespaceSelector"];
      const own = ns === undefined || matches(obj(ns), { "kubernetes.io/metadata.name": namespace });
      if (own) inside.push({ selector: obj(peer["podSelector"]), ports });
      // A namespaceSelector reaches outside unless it names exactly this namespace.
      if (ns !== undefined && selectorText(obj(ns)) !== `kubernetes.io/metadata.name=${namespace}`) {
        const nsName = str(obj(obj(ns)["matchLabels"])["kubernetes.io/metadata.name"]);
        const pods = peer["podSelector"] ? selectorText(obj(peer["podSelector"])) : "";
        outside.push({ name: [nsName ?? (selectorText(obj(ns)) || "*"), pods].filter(Boolean).join("/"), kind: "namespace", except: [], ports });
      }
    }
  }
  return { inside, outside };
}

/** "TCP 5432", "UDP 53", or "" for every port. */
export const portText = (ports: readonly Port[]) => ports.map((p) => `${p.protocol ?? "TCP"} ${p.port ?? "*"}`).join(", ");
