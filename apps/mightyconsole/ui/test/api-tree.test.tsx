// The open API's tree and a request (DOC-30 §3.5, §3.14, §3.17.4; mockup t-tree, t-search,
// r-params, r-headers): the spec's version, the tags with their endpoints, my
// requests under their endpoint, folders and what the spec no longer has, the tab that follows the
// tree; a request filled from its endpoint, its params from the spec, Save and the secret warning.
import { act } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { ApiEndpoint, ApiItemSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { paramsOf } from "@/tools/api/operation";
import { LeaveGuardContext } from "@/app/leave-guard";
import { RequestTab } from "@/tools/api/RequestTab";
import { apiTreeData, release } from "@/tools/api/state";
import type { ResourceNode } from "@/tools/types";
import { axeViolations, byText, cleanup, click, render, settle, type, useLanguage } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" };
const PROD = { id: "prod", name: "production", baseUrl: "https://payments.example/api", protected: true };
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [STAGING, PROD] }, secrets: {}, extras: {} };

const ep = (method: string, path: string, tags: string[], more: Partial<ApiEndpoint> = {}): ApiEndpoint => ({ key: `${method} ${path.replace(/\{[^}]+\}/g, "{}")}`, method, path, tags, deprecated: false, ...more });
const ENDPOINTS = [ep("POST", "/payments", ["payments"], { summary: "Create a payment", operationId: "createPayment" }), ep("GET", "/payments/{paymentId}", ["payments"]), ep("POST", "/refunds", ["refunds"], { deprecated: true }), ep("GET", "/health", [])];
const fit = (state: "attached" | "moved" | "notInSpec" = "attached", key?: string) => ({ match: { state, ...(key ? { key } : {}) }, marks: [] }) as unknown as ApiItemSummary["fit"];
const ITEMS: ApiItemSummary[] = [
  { id: "r1", kind: "request", name: "Card payment, 10 EUR", endpoint: "POST /payments", method: "POST", path: "/payments", updatedAt: 1, fit: fit() },
  { id: "r2", kind: "request", name: "Bank transfer", endpoint: "POST /payments", method: "POST", path: "/payments", updatedAt: 2, fit: fit() },
  { id: "f1", kind: "folder", name: "Checkout flow", updatedAt: 3, fit: fit() },
  { id: "r3", kind: "request", name: "Log in as Carol", parent: "f1", endpoint: "POST /payments", method: "POST", path: "/payments", updatedAt: 4, fit: fit() },
  { id: "r4", kind: "request", name: "Close test account", method: "DELETE", path: "/accounts/acc_TEST9", updatedAt: 5, fit: fit("notInSpec") },
  { id: "r6", kind: "request", name: "Old payout", endpoint: "POST /payouts", method: "POST", path: "/payouts", updatedAt: 7, fit: fit("notInSpec") },
  // Saved against GET /v1/payments/{}; the spec moved that operation to GET /payments/{} (TSK-270).
  { id: "r5", kind: "request", name: "Last payment", endpoint: "GET /v1/payments/{}", method: "GET", path: "/v1/payments/{paymentId}", updatedAt: 6, fit: fit("moved", "GET /payments/{}") },
];

const DETAIL = {
  version: 7,
  key: "GET /payments/{}",
  method: "GET",
  path: "/payments/{paymentId}",
  pathParameters: [{ $ref: "#/components/parameters/PaymentId" }],
  operation: { summary: "Last payment", parameters: [{ name: "expand", in: "query", schema: { type: "string", enum: ["events", "refunds"] } }, { name: "X-Request-Id", in: "header", schema: { type: "string", format: "uuid" } }] },
  refs: { "#/components/parameters/PaymentId": { name: "paymentId", in: "path", schema: { type: "string" } } },
  leftOut: [],
  external: [],
};

function fakeClient() {
  const saved: unknown[] = [];
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 7, versions: [{ version: 7, fetchedAt: Date.now() - 60_000, fetchedBy: "human:oidc:carol", title: "Payments API", infoVersion: "2.4.0", endpoints: 4 }] }),
        index: async () => ({ version: 7, title: "Payments API", infoVersion: "2.4.0", openapi: "3.0.3", servers: [], tags: [], endpoints: ENDPOINTS, page: 0, pages: 1, total: 4 }),
        endpoint: async () => DETAIL,
        sync: async () => ({ outcome: "unchanged", at: Date.now() }),
      },
      prefs: { get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false }) },
      requests: {
        list: async () => ({ items: ITEMS }),
        save: async ({ request }: { request: Record<string, unknown> }) => {
          saved.push(request);
          return { ...request, id: "r9", etag: "e1", createdAt: 1, updatedAt: 1, findings: [{ place: "headers.0", why: "jwt" }] };
        },
      },
    },
  };
  return { client, saved };
}

async function loaded() {
  const fake = fakeClient();
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(8);
  return fake;
}
const labels = (nodes: readonly ResourceNode[]) => nodes.map((n) => n.label);
const find = (nodes: readonly ResourceNode[], id: string): ResourceNode | undefined => {
  for (const n of nodes) {
    if (n.id === id) return n;
    const inner = n.children ? find(n.children, id) : undefined;
    if (inner) return inner;
  }
  return undefined;
};

describe("the tree", () => {
  test("an API without a spec has my folders and requests too, a GraphQL one under its own word", async () => {
    const { client } = fakeClient();
    const items: ApiItemSummary[] = [{ id: "g1", kind: "request", name: "Payments of an account", protocol: "graphql", method: "POST", path: "/graphql", updatedAt: 1, fit: fit("notInSpec") }];
    Object.assign(client.api.spec, { versions: async () => ({ versions: [] }) });
    client.api.requests.list = async () => ({ items });
    apiTreeData.load({ profile: { ...p, fields: { ...p.fields, spec: null } }, connId: "c1", client: client as never });
    expect(labels(apiTool.sidebarTree({ profile: p, connId: "c1" }))).toHaveLength(1);
    await settle(8);
    const mine = find(apiTool.sidebarTree({ profile: p, connId: "c1" }), "01API/rq/g1")!;
    expect(mine.label).toBe("Payments of an account");
    render(<>{mine.icon}</>);
    expect(document.body.textContent).toBe("GQL");
  });

  test("the spec's version, the tags, my requests under their endpoint, folders, and not in the spec", async () => {
    await loaded();
    const tree = apiTool.sidebarTree({ profile: p, connId: "c1" });
    expect(labels(tree)).toEqual(["Spec v7", "Folders", "payments", "refunds", "Other endpoints", "Not in the spec"]);
    const create = find(tree, "01API/ep/POST /payments")!;
    expect(create.label).toBe("/payments");
    expect(create.keywords).toContain("createPayment");
    // Sorted by name, and the first of them is the endpoint's default; the one in a folder is drawn there only.
    expect(labels(create.children!)).toEqual(["Bank transfer", "Card payment, 10 EUR"]);
    expect(create.open).toEqual({ kind: "api.request", params: { request: "r2", name: "Bank transfer" }, title: "Bank transfer" });
    // A request that moved with its operation is under the endpoint it is attached to now, not lost with the old key.
    expect(labels(find(tree, "01API/ep/GET /payments/{}")!.children!)).toEqual(["Last payment"]);
    expect(find(tree, "01API/ep/GET /payments/{}")!.open?.params).toEqual({ request: "r5", name: "Last payment" });
    expect(labels(find(tree, "01API/folders")!.children!)).toEqual(["Checkout flow", "Close test account"]);
    expect(labels(find(tree, "01API/fd/f1")!.children!)).toEqual(["Log in as Carol"]);
    expect(find(tree, "01API/fd/f1")!.actions!.find((a) => a.danger)!.confirm!.description).toContain("Requests in it: 1.");
    // One that was never in the spec stands with the folders; only one whose endpoint is gone is here.
    expect(labels(find(tree, "01API/notin")!.children!)).toEqual(["Old payout"]);
    expect(find(tree, "01API/folders")!.actions!.map((a) => a.label)).toEqual(["New request", "GraphQL request", "WebSocket request", "New folder", "Find and replace…"]);
  });

  test("the tab follows the tree: a request under its endpoint, in its folder, or outside the spec", async () => {
    await loaded();
    expect(apiTool.nodeOfTab({ kind: "api.request", params: { request: "r2" } }, p)).toEqual(["01API/tag/payments", "01API/ep/POST /payments", "01API/rq/r2"]);
    expect(apiTool.nodeOfTab({ kind: "api.request", params: { request: "r3" } }, p)).toEqual(["01API/folders", "01API/fd/f1", "01API/rq/r3"]);
    expect(apiTool.nodeOfTab({ kind: "api.request", params: { request: "r4" } }, p)).toEqual(["01API/folders", "01API/rq/r4"]);
    expect(apiTool.nodeOfTab({ kind: "api.request", params: { request: "r6" } }, p)).toEqual(["01API/notin", "01API/rq/r6"]);
    expect(apiTool.nodeOfTab({ kind: "api.request", params: { request: "r5" } }, p)).toEqual(["01API/tag/payments", "01API/ep/GET /payments/{}", "01API/rq/r5"]);
    expect(apiTool.nodeOfTab({ kind: "api.request", params: { endpoint: "GET /health" } }, p)).toEqual(["01API/tag/", "01API/ep/GET /health"]);
    expect(apiTool.nodeOfTab({ kind: "api.overview", params: {} }, p)).toEqual(["01API/overview"]);
  });
});

test("an operation's params: the path item's merged in, references resolved, the operation's win", () => {
  expect(paramsOf(DETAIL)).toEqual([
    { in: "path", name: "paymentId", required: true, type: "string", description: "", deprecated: false },
    { in: "query", name: "expand", required: false, type: "enum events, refunds", description: "", deprecated: false },
    { in: "header", name: "X-Request-Id", required: false, type: "string · uuid", description: "", deprecated: false },
  ]);
});

/** The headers are asked for a moment after the last key. */
const pause = async () => {
  await act(async () => new Promise((done) => setTimeout(done, 350)));
  await settle(2);
};

describe("a request", () => {
  async function open(params: Record<string, unknown>, change?: (c: ReturnType<typeof fakeClient>["client"]) => void) {
    const fake = await loaded();
    change?.(fake.client);
    const steps: unknown[] = [];
    const guards = new Map<object, boolean>();
    const props = { profile: p, connId: "c1", client: fake.client, tab: { params }, note: (e: unknown) => ({ title: e instanceof Error ? e.message : String(e) }), navigate: (place: unknown, o: unknown) => steps.push([place, o]) };
    render(
      <LeaveGuardContext value={(key, dirty) => void guards.set(key, dirty)}>
        <RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />
      </LeaveGuardContext>,
    );
    await settle(8);
    const guarded = () => [...guards.values()].some(Boolean);
    return { ...fake, steps, guarded };
  }

  test("a cURL command pasted into a new request of a folder keeps the folder, and Code has the folder's headers", async () => {
    const { saved } = await open({ new: "f1" }, (c) => {
      const requests = c.api.requests as unknown as Record<string, unknown>;
      requests["parseCurl"] = async () => ({ name: "x", kind: "request", endpoint: null, method: "GET", path: "/v1/pasted", params: [], headers: [], auth: { kind: "none" }, variables: {}, after: [] });
      requests["get"] = async () => ({
        request: { id: "f1", kind: "folder", name: "Checkout flow", params: [], headers: [{ name: "X-Team", value: "checkout" }], auth: { kind: "inherit" }, variables: {}, after: [], etag: "e" },
        inherited: { auth: { kind: "inherit" }, headers: [{ name: "X-Team", value: "top" }, { name: "X-Top", value: "1" }], variables: {} },
      });
    });
    const path = [...document.querySelectorAll("input")].find((i) => i.value === "/")!;
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { getData: () => "curl https://x/v1/pasted" } });
    await act(async () => void path.dispatchEvent(paste));
    await settle(8);
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Code") ?? null);
    await settle(8);
    let code = "";
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text: string) => void (code = text) } });
    await click([...document.querySelectorAll("[role=dialog] button")].find((b) => b.textContent?.trim() === "Copy") ?? null);
    expect(code).toContain("X-Team: checkout");
    expect(code).not.toContain("X-Team: top");
    expect(code).toContain("X-Top: 1");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Close") ?? null);
    await settle(8);
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save") ?? null);
    await settle(8);
    expect(JSON.stringify(saved)).toContain('"parent":"f1"');
    expect(JSON.stringify(saved)).toContain('"path":"/v1/pasted"');
  });

  test("the URL and the rows change each other; a row that is off stays; another path is refused", async () => {
    const { saved } = await open({ endpoint: "GET /payments/{}" });
    const url = () => document.querySelector("input[aria-label='Path and query']") as HTMLInputElement;
    const value = (name: string) => (document.querySelector(`input[aria-label='Value of ${name}']`) as HTMLInputElement).value;
    await type(url(), "/payments/p%2F1?expand=events&trace=1");
    expect([value("paymentId"), value("expand")]).toEqual(["p/1", "events"]);
    const mine = document.querySelector("[role=group][aria-label='Not in the spec']")!;
    expect([...mine.querySelectorAll("input:not([type=checkbox])")].map((i) => (i as HTMLInputElement).value)).toEqual(["trace", "1"]);
    // The field still has the focus: a row that changes shows in it at once.
    await type(document.querySelector("input[aria-label='Value of expand']") as HTMLInputElement, "all");
    expect(url().value).toBe("/payments/p%2F1?expand=all&trace=1");
    await type(document.querySelector("input[aria-label='Value of expand']") as HTMLInputElement, "events");
    await type(url(), "/refunds");
    expect(document.querySelector("[data-testid=wrong-path]")?.textContent).toContain("/payments/{paymentId}");
    expect(value("paymentId")).toBe("p/1");
    await act(async () => void url().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(document.querySelector("[data-testid=wrong-path]")).toBeNull();
    await click(document.querySelector("[role=checkbox][aria-label='Send expand']"));
    expect(url().value).toBe("/payments/p%2F1?trace=1");
    expect(value("expand")).toBe("events");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Edit as text") ?? null);
    const text = document.querySelector("textarea[aria-label='Params as text']") as HTMLTextAreaElement;
    expect(text.value).toBe("paymentId: p/1\n# expand: events\ntrace: 1");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save") ?? null);
    await settle(6);
    expect((saved[0] as { params: unknown }).params).toEqual([
      { in: "path", name: "paymentId", value: "p/1", sendAnyway: false },
      { in: "query", name: "expand", value: "events", sendAnyway: false, off: true },
      { in: "query", name: "trace", value: "1", sendAnyway: true },
    ]);
  });

  test("Headers lists what a send adds; a folder's header left out becomes my own row, off", async () => {
    await open({ new: "f1" }, (c) => {
      (c.api.spec as unknown as Record<string, unknown>)["schema"] = async () => ({ value: null });
      // As the server answers: a header of my own by that name, even off, leaves out the folder's.
      (c.api as unknown as Record<string, unknown>)["send"] = {
        preview: async ({ request }: { request: { headers: { name: string }[] } }) => ({
          added: [...(request.headers.some((h) => h.name === "X-Team") ? [] : [{ name: "X-Team", value: "checkout", from: "folder" }]), { name: "Host", value: "payments.staging.example", from: "server" }, { name: "User-Agent", value: "Mightyconsole/1", from: "server" }],
        }),
      };
      (c.api.requests as unknown as Record<string, unknown>)["get"] = async () => ({
        request: { id: "f1", kind: "folder", name: "Checkout flow", params: [], headers: [{ name: "X-Team", value: "checkout" }], auth: { kind: "inherit" }, variables: {}, after: [], etag: "e" },
        inherited: { auth: { kind: "inherit" }, headers: [], variables: {} },
      });
    });
    await click([...document.querySelectorAll("[role=tab]")].find((b) => b.textContent === "Headers") ?? null);
    await settle(6);
    await pause();
    const added = () => [...document.querySelectorAll("table[aria-label='Added when sending'] tbody tr")].map((r) => [...r.querySelectorAll("td")].slice(1).map((c) => c.textContent));
    expect(added()).toEqual([["X-Team", "checkout", "Folder"], ["Host", "payments.staging.example", "Needed by HTTP"], ["User-Agent", "Mightyconsole/1", "Every request"]]);
    const tick = (name: string) => document.querySelector(`[role=checkbox][aria-label='Send ${name}']`);
    expect(tick("Host")?.hasAttribute("data-disabled")).toBe(true);
    await click(tick("X-Team"));
    await pause();
    expect(added().map((r) => r[0])).toEqual(["Host", "User-Agent"]);
    expect((document.querySelector("input[aria-label='Name 1']") as HTMLInputElement).value).toBe("X-Team");
    expect(document.querySelector("[role=checkbox][aria-label='Use row 1']")?.getAttribute("aria-checked")).toBe("false");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("an endpoint opened and not touched is a preview: leaving it asks nothing", async () => {
    const { guarded } = await open({ endpoint: "GET /payments/{}" });
    expect(guarded()).toBe(false);
    await type(document.querySelector("input[aria-label='Value of paymentId']") as HTMLInputElement, "pay_1");
    expect(guarded()).toBe(true);
  });

  test("a save the server refuses is said above the tabs, and the request stays", async () => {
    await open({ endpoint: "GET /payments/{}" }, (c) => {
      (c.api.requests as { save: unknown }).save = async () => {
        throw new Error("Changed since you opened it");
      };
    });
    await type(document.querySelector("input[aria-label='Value of paymentId']") as HTMLInputElement, "pay_1");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save") ?? null);
    await settle(6);
    expect(document.querySelector("[data-testid=save-error]")?.textContent).toContain("Changed since you opened it");
    expect((document.querySelector("input[aria-label='Value of paymentId']") as HTMLInputElement).value).toBe("pay_1");
  });

  test("filled from its endpoint: the base URL of my environment, the params from the spec; Save keeps it and warns of a secret", async () => {
    const { saved, steps } = await open({ endpoint: "GET /payments/{}" });
    expect((document.querySelector("input[aria-label='Request name']") as HTMLInputElement).value).toBe("Last payment");
    expect(byText(/not saved/)).not.toBeNull();
    expect(document.querySelector("[role=group][aria-label='Where it goes']")!.textContent).toContain("staging");
    const url = document.querySelector("input[aria-label='Path and query']") as HTMLInputElement;
    expect(url.value).toBe("/payments/{paymentId}");
    await type(document.querySelector("input[aria-label='Value of paymentId']") as HTMLInputElement, "pay_8Kd2mQ");
    expect(url.value).toBe("/payments/pay_8Kd2mQ");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save") ?? null);
    await settle(6);
    expect(saved).toEqual([expect.objectContaining({ kind: "request", endpoint: "GET /payments/{}", method: "GET", params: [{ in: "path", name: "paymentId", value: "pay_8Kd2mQ", sendAnyway: false }] })]);
    expect(document.querySelector("[data-testid=secret-findings]")?.textContent).toContain("headers.0");
    // The new request's tab becomes the saved one, in place.
    expect(steps).toEqual([[{ kind: "api.request", params: { request: "r9", name: "Last payment" }, title: "Last payment" }, { replace: true }]]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("Vietnamese", async () => {
    await useLanguage("vi");
    await open({ endpoint: "GET /payments/{}" });
    expect(byText(/chưa lưu/)).not.toBeNull();
    expect(byText("Giá trị")).not.toBeNull();
  });
});
