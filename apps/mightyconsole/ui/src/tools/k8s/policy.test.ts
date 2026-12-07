import { describe, expect, test } from "vitest";
import { type PolicyPod, allowed, matches, peersOf, portText, typesOf } from "./policy";

const pod = (name: string, app: string, ports: [string, number][] = []): PolicyPod => ({ name, labels: { app }, ports: new Map(ports) });
const storefront = pod("storefront-1", "storefront", [["http", 8080]]);
const api = pod("api-1", "api", [["http", 8080]]);
const worker = pod("orders-worker-1", "orders-worker");
const postgres = pod("postgres-0", "postgres", [["pg", 5432]]);

// The policies of frames m-map-policy and m-map-egress (namespace shop).
const denyIngress = { metadata: { name: "default-deny-ingress" }, spec: { podSelector: {}, policyTypes: ["Ingress"] } };
const apiToPostgres = {
  metadata: { name: "allow-api-to-postgres" },
  spec: { podSelector: { matchLabels: { app: "postgres" } }, ingress: [{ from: [{ podSelector: { matchExpressions: [{ key: "app", operator: "In", values: ["api", "orders-worker"] }] } }], ports: [{ port: 5432 }] }] },
};
const apiEgress = {
  metadata: { name: "api-egress" },
  spec: {
    podSelector: { matchLabels: { app: "api" } },
    policyTypes: ["Egress"],
    egress: [
      { to: [{ podSelector: { matchLabels: { app: "postgres" } } }], ports: [{ port: "pg" }] },
      { to: [{ namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "kube-system" } }, podSelector: { matchLabels: { "k8s-app": "kube-dns" } } }], ports: [{ port: 53, protocol: "UDP" }] },
      { to: [{ ipBlock: { cidr: "203.0.113.0/24", except: ["203.0.113.7/32"] } }], ports: [{ port: 443 }] },
    ],
  },
};
const all = [denyIngress, apiToPostgres, apiEgress];

describe("allowed", () => {
  test("no policy: everything is allowed", () => {
    expect(allowed([], "shop", storefront, postgres, { port: 5432 })).toBe(true);
  });

  test("an Ingress policy lets in only what its rules name, on their ports", () => {
    expect(allowed(all, "shop", api, postgres, { port: 5432 })).toBe(true);
    expect(allowed(all, "shop", worker, postgres, { port: 5432 })).toBe(true);
    expect(allowed(all, "shop", storefront, postgres, { port: 5432 })).toBe(false);
    expect(allowed(all, "shop", worker, postgres, { port: 22 })).toBe(false);
    // A named Service port is the destination pod's.
    expect(allowed(all, "shop", worker, postgres, { port: "pg" })).toBe(true);
  });

  test("A to B needs A's Egress and B's Ingress both", () => {
    // api may go out only to postgres (and DNS, an IP block): storefront is refused by api's egress.
    expect(allowed([apiEgress], "shop", api, storefront, { port: 8080 })).toBe(false);
    expect(allowed([apiEgress], "shop", api, postgres, { port: 5432 })).toBe(true);
    // The egress names the port by name: postgres's pg is 5432.
    expect(allowed([apiEgress], "shop", api, postgres, { port: 5433 })).toBe(false);
    // Allowed out, refused in: default-deny-ingress stops api's traffic to storefront.
    expect(allowed([denyIngress], "shop", api, storefront, { port: 8080 })).toBe(false);
    // A pod no Egress policy selects goes out freely.
    expect(allowed([apiEgress], "shop", worker, storefront, { port: 8080 })).toBe(true);
  });

  test("a namespaceSelector for another namespace never allows a pod of this one; an ipBlock neither", () => {
    expect(allowed([apiEgress], "shop", api, pod("dns", "x", []), { port: 53, protocol: "UDP" })).toBe(false);
  });
});

test("matches and typesOf", () => {
  expect(matches({ matchExpressions: [{ key: "tier", operator: "Exists" }] }, { tier: "x" })).toBe(true);
  expect(matches({ matchExpressions: [{ key: "app", operator: "NotIn", values: ["api"] }] }, { app: "api" })).toBe(false);
  expect(matches({}, {})).toBe(true);
  expect(typesOf(apiToPostgres)).toEqual({ ingress: true, egress: false });
  expect(typesOf({ spec: { egress: [] } })).toEqual({ ingress: true, egress: true });
});

test("peersOf: the namespace's pods to draw; other namespaces and IP blocks for the pane", () => {
  const out = peersOf(apiEgress, "egress", "shop");
  expect(out.inside).toEqual([{ selector: { matchLabels: { app: "postgres" } }, ports: [{ port: "pg", protocol: "TCP" }] }]);
  expect(out.outside).toEqual([
    { name: "kube-system/k8s-app=kube-dns", kind: "namespace", except: [], ports: [{ port: 53, protocol: "UDP" }] },
    { name: "203.0.113.0/24", kind: "ipBlock", except: ["203.0.113.7/32"], ports: [{ port: 443, protocol: "TCP" }] },
  ]);
  expect(peersOf(denyIngress, "ingress", "shop")).toEqual({ inside: [], outside: [] });
  expect(portText(out.outside[0]!.ports)).toBe("UDP 53");
});
