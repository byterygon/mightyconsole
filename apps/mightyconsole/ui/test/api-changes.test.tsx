// What changed after a sync (DOC-30 §3.5, §3.17.6; mockup c-banner, c-params, c-log, c-compare,
// c-notin, c-moved, c-toast): the banner, the tree's marks, the change log with what each change
// touches of mine, two versions of an endpoint side by side, the marks on a request's params and
// body with their actions, and the badge that a breaking version leaves on the API.
import { afterEach, describe, expect, test } from "vitest";
import type { ApiChanges, ApiEndpoint, ApiItemSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { ChangesTab } from "@/tools/api/ChangesTab";
import { breakingCount, logOf, outlineOf, treeMarks } from "@/tools/api/changes";
import { insertProperty } from "@/tools/api/BodyPanel";
import { RequestTab } from "@/tools/api/RequestTab";
import { SpecBanner } from "@/tools/api/SpecBanner";
import { announce, apiTreeData, clearNotice, release } from "@/tools/api/state";
import { LeaveGuardContext } from "@/app/leave-guard";
import { axeViolations, byText, cleanup, click, render, settle, useLanguage } from "./support/render";
import { DATA, leftovers } from "./support/pseudo";

afterEach(async () => {
  cleanup();
  release("c1");
  clearNotice("01API");
  await useLanguage("en");
});

const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [{ id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" }] }, secrets: {}, extras: {} };

const ep = (method: string, path: string, more: Partial<ApiEndpoint> = {}): ApiEndpoint => ({ key: `${method} ${path.replace(/\{[^}]+\}/g, "{}")}`, method, path, tags: ["payments"], deprecated: false, ...more });
const CHANGES: ApiChanges = {
  infoVersion: { from: "2.3.0", to: "2.4.0" },
  added: [ep("GET", "/payments/{paymentId}/events")],
  removed: [ep("DELETE", "/accounts/{accountId}")],
  moved: [{ operationId: "getUser", from: "GET /v1/users/{}", to: ep("GET", "/users/{id}") }],
  changed: [
    {
      key: "POST /payments",
      paramsAdded: [{ in: "header", name: "Idempotency-Key", required: true } as never],
      paramsRemoved: [{ in: "query", name: "dryRun", required: false } as never],
      paramsRetyped: [{ in: "query", name: "limit", from: "string", to: "integer" }],
      body: true,
      responses: [],
      security: false,
      breaking: [
        { kind: "requiredParam", at: "header Idempotency-Key" },
        { kind: "typeChanged", at: "query limit" },
        { kind: "requiredProperty", at: "body.customerEmail" },
      ],
    },
  ],
  serversAdded: ["https://eu.example/api"],
  serversRemoved: [],
};
const fit = (state: "attached" | "moved" | "notInSpec" = "attached", marks: unknown[] = []) => ({ match: { state }, marks, more: false }) as unknown as ApiItemSummary["fit"];
const ITEMS: ApiItemSummary[] = [
  { id: "r1", kind: "request", name: "Card payment", endpoint: "POST /payments", method: "POST", path: "/payments", updatedAt: 1, fit: fit("attached", [{ field: "header:Idempotency-Key", kind: "new", required: true }]) },
  { id: "r2", kind: "request", name: "Close account", endpoint: "DELETE /accounts/{}", method: "DELETE", path: "/accounts/{accountId}", updatedAt: 2, fit: fit("notInSpec") },
];

describe("reading the changes", () => {
  test("the log sorts them and counts what each touches of mine", () => {
    const log = logOf(CHANGES, ITEMS, [{ id: "s1", name: "s", description: "", author: "a", authorName: "A", publishedAt: 1, endpoint: "POST /payments", fit: fit() }]);
    expect(breakingCount(CHANGES)).toBe(4);
    expect(log.breaking.map((r) => r.id)).toEqual(["removed DELETE /accounts/{}", "break POST /payments 0", "break POST /payments 1", "break POST /payments 2"]);
    expect(log.breaking[0]).toMatchObject({ requests: 1, samples: 0 });
    expect(log.breaking[1]).toMatchObject({ requests: 1, samples: 1 });
    // The retyped parameter is one breaking row, not a second "other" one.
    expect(log.other.map((r) => r.detail.kind)).toEqual(["paramRemoved", "body", "moved"].filter((k) => k !== "body"));
    expect(log.added).toHaveLength(1);
  });

  test("the tree marks new, changed and moved endpoints", () => {
    expect([...treeMarks(CHANGES)]).toEqual([["GET /payments/{}/events", "new"], ["POST /payments", "changed"], ["GET /users/{}", "moved"]]);
    expect(treeMarks(null).size).toBe(0);
  });

  test("an endpoint as an outline: the body's properties, then the parameters", () => {
    const detail = {
      operation: { parameters: [{ name: "dryRun", in: "query", schema: { type: "boolean" } }], requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/CreatePayment" } } } }, responses: { "201": { description: "ok" } } },
      pathParameters: [],
      refs: { "#/components/schemas/CreatePayment": { type: "object", required: ["amount"], properties: { amount: { type: "string", format: "decimal" }, currency: { type: "string" } } } },
    };
    expect(outlineOf(detail)).toEqual(["CreatePayment", "  amount*\tstring · decimal", "  currency\tstring", "", "Query", "  dryRun\tboolean", "", "Responses", "  201\t"]);
  });

  test("a new property is put into the body's JSON where the spec has it", () => {
    expect(insertProperty('{"a":1}', "/customerEmail")).toBe('{\n  "a": 1,\n  "customerEmail": ""\n}');
    expect(insertProperty('{"user":{}}', "/user/email")).toContain('"email": ""');
    expect(insertProperty("not json", "/x")).toBeNull();
    expect(insertProperty("{}", "/items/*/id")).toBeNull();
  });
});

const VERSIONS = [8, 7, 6].map((version) => ({ version, fetchedAt: Date.now() - version * 3_600_000, fetchedBy: version === 8 ? "system:api-sync" : "human:oidc:alice", title: "Payments API", infoVersion: "2.4.0", endpoints: 21 }));
function fakeClient(over: { seen?: number } = {}) {
  const prefs: unknown[] = [];
  const outlines: Record<number, unknown> = {
    7: { version: 7, key: "POST /payments", method: "POST", path: "/payments", operation: { requestBody: { content: { "application/json": { schema: { type: "object", properties: { amount: { type: "string" } } } } } } }, pathParameters: [], refs: {} },
    8: { version: 8, key: "POST /payments", method: "POST", path: "/payments", operation: { requestBody: { content: { "application/json": { schema: { type: "object", properties: { amount: { type: "integer" } } } } } } }, pathParameters: [], refs: {} },
  };
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 8, versions: [...VERSIONS].reverse() }),
        index: async () => ({ version: 8, title: "Payments API", infoVersion: "2.4.0", openapi: "3.0.3", servers: [], tags: [], endpoints: [ep("POST", "/payments"), ep("GET", "/users/{id}")], page: 0, pages: 1, total: 2 }),
        changes: async ({ to }: { to: number }) => (to === 8 ? CHANGES : { ...CHANGES, added: [], removed: [], moved: [], changed: [], serversAdded: [] }),
        endpoint: async ({ version }: { version: number }) => outlines[version],
      },
      prefs: {
        get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false, seenVersion: over.seen ?? 7 }),
        set: async (input: Record<string, unknown>) => (prefs.push(input), { activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false, ...input }),
      },
      requests: { list: async () => ({ items: ITEMS }) },
      samples: { list: async () => ({ samples: [] }) },
    },
  };
  return { client, prefs };
}
async function loaded(over?: { seen?: number }) {
  const fake = fakeClient(over);
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(10);
  return fake;
}
const props = (client: unknown, extra: Record<string, unknown> = {}) => ({ profile: p, connId: "c1", client, active: true, tab: { kind: "api.changes", params: {} }, note: (e: unknown) => ({ title: String(e) }), openTab: () => undefined, ...extra }) as unknown as Parameters<typeof ChangesTab>[0];

describe("the banner", () => {
  test("says what the version changed and what it did to my requests; Dismiss marks it seen", async () => {
    const { client, prefs } = await loaded();
    const opened: unknown[] = [];
    render(<SpecBanner connId="c1" client={client as never} note={(e) => ({ title: String(e) })} openTab={(o) => opened.push(o)} />);
    await settle();
    const banner = document.querySelector("[data-testid=spec-banner]")!;
    expect(banner.textContent).toContain("Spec updated");
    expect(banner.textContent).toContain("1 endpoint added");
    expect(banner.textContent).toContain("1 removed");
    expect(banner.textContent).toContain("1 of your requests now misses a required field");
    expect(banner.textContent).toContain("1 of your requests is not in the spec any more");
    await click(byText("Dismiss"));
    await settle();
    expect(prefs).toEqual([{ connId: "c1", seenVersion: 8 }]);
    expect(document.querySelector("[data-testid=spec-banner]")).toBeNull();
  });

  test("nothing shows to a person who has seen the current version", async () => {
    const { client } = await loaded({ seen: 8 });
    render(<SpecBanner connId="c1" client={client as never} note={(e) => ({ title: String(e) })} openTab={() => undefined} />);
    await settle();
    expect(document.querySelector("[data-testid=spec-banner]")).toBeNull();
  });
});

describe("the tree and the badge", () => {
  test("endpoints that changed carry a mark", async () => {
    await loaded();
    const tree = apiTool.sidebarTree({ profile: p, connId: "c1" });
    const tag = tree.find((n) => n.id === "01API/tag/payments")!;
    const changed = tag.children!.find((n) => n.id === "01API/ep/POST /payments")!;
    const { container } = render(<>{changed.meta}</>);
    expect(container.textContent).toBe("changed");
  });

  test("a breaking version announced on app.events gives the API a badge until the log is opened", () => {
    expect(apiTool.profileBadges!(p)).toEqual([]);
    announce("01API", 8, 5);
    expect(apiTool.profileBadges!(p)).toEqual([{ label: "5", tone: "warning", hint: "5 breaking changes in spec v8" }]);
    clearNotice("01API");
    expect(apiTool.profileBadges!(p)).toEqual([]);
  });
});

describe("the change log", () => {
  test("versions with their breaking counts, the groups, what each touches of mine, and the people's requests named", async () => {
    const { client } = await loaded();
    render(<ChangesTab {...props(client)} />);
    await settle(10);
    expect(byText("Change log · payments")).not.toBeNull();
    expect(byText("4 breaking")).not.toBeNull();
    expect(document.querySelector("[data-testid=impact]")?.textContent).toContain("Card payment");
    for (const word of ["Breaking", "Other changes", "Added"]) expect(byText(new RegExp(`^${word}`))).not.toBeNull();
    expect(byText("Endpoint removed")).not.toBeNull();
    expect(byText("Required header Idempotency-Key added")).not.toBeNull();
    expect(byText("query limit was string, now integer")).not.toBeNull();
    expect(byText("Moved from GET /v1/users/{}, same operationId getUser")).not.toBeNull();
    expect(byText("touches 1 of your requests")).not.toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("an endpoint's two versions side by side", async () => {
    const { client } = await loaded();
    render(<ChangesTab {...props(client)} />);
    await settle(10);
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.includes("/payments") && b.textContent.includes("POST")) ?? null);
    await settle(8);
    const table = document.querySelector("[data-testid=compare]")!;
    expect(table.textContent).toContain("amount");
    expect(table.textContent).toContain("string");
    expect(table.textContent).toContain("integer");
  });

  test("Vietnamese and pseudo-language", async () => {
    const { client } = await loaded();
    await useLanguage("vi");
    render(<ChangesTab {...props(client)} />);
    await settle(10);
    expect(byText("Nhật ký thay đổi · payments")).not.toBeNull();
    expect(byText("Gây lỗi")).not.toBeNull();
    cleanup();
    await useLanguage("pseudo");
    const { container } = render(<ChangesTab {...props(client)} />);
    await settle(10);
    expect(leftovers(container, [...DATA, "payments", "POST", "GET", "DELETE", "v8", "v7", "v6", "system", "api-sync", "alice", "Idempotency-Key", "limit", "getUser", "string", "integer", "AM", "PM", "Card", "Close", "account", "accounts", "events", "payment", "users"])).toEqual([]);
  });
});

describe("a request after a sync", () => {
  const DETAIL = {
    version: 8,
    key: "POST /payments",
    method: "POST",
    path: "/payments",
    pathParameters: [],
    operation: { parameters: [{ name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", format: "uuid" } }], requestBody: { content: { "application/json": { schema: { type: "object" } } } } },
    refs: {},
    leftOut: [],
    external: [],
  };
  async function open(request: Record<string, unknown>, detail: Record<string, unknown> = {}, fitOf = fit("attached", [{ field: "header:Idempotency-Key", kind: "new", required: true }, { field: "query:dryRun", kind: "removed", required: false }, { field: "body:/customerEmail", kind: "new", required: true }])) {
    const fake = await loaded();
    const api = fake.client.api as Record<string, unknown>;
    const saved: unknown[] = [];
    const attached: unknown[] = [];
    Object.assign(api.spec as object, { endpoint: async () => ({ ...DETAIL, ...detail }) });
    Object.assign(api.requests as object, {
      get: async () => ({ request: { id: "r1", kind: "request", name: "Card payment", endpoint: "POST /payments", method: "POST", path: "/payments", params: [{ in: "query", name: "dryRun", value: "false", sendAnyway: false }], headers: [], body: { mediaType: "application/json", text: '{"amount":10}', form: [] }, auth: { kind: "inherit" }, variables: {}, after: [], etag: "e1", createdAt: 1, updatedAt: 1, ...request }, inherited: { auth: { kind: "inherit" }, headers: [], variables: {} }, fit: fitOf }),
      save: async ({ request: r }: { request: Record<string, unknown> }) => (saved.push(r), { ...r, id: "r1", etag: "e2", createdAt: 1, updatedAt: 1, findings: [] }),
      attach: async (i: unknown) => (attached.push(i), { request: { id: "r1", name: "Card payment" } }),
    });
    render(
      <LeaveGuardContext value={() => undefined}>
        <RequestTab {...props(fake.client, { tab: { kind: "api.request", params: { request: "r1" } } })} />
      </LeaveGuardContext>,
    );
    await settle(10);
    return { ...fake, saved, attached };
  }
  const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name) ?? null;

  test("a removed param is kept and not sent unless Send anyway is ticked; a new required one says so", async () => {
    const { saved } = await open({});
    const notes = [...document.querySelectorAll("[data-testid=param-mark]")].map((n) => n.textContent);
    expect(notes).toEqual([expect.stringContaining("New in the spec, required. Nothing is sent until it is filled."), expect.stringContaining("Not in the spec any more.")]);
    await click(document.querySelector("[aria-label='Send dryRun anyway']"));
    await click(button("Save"));
    await settle(6);
    expect(saved[0]).toMatchObject({ params: [{ in: "query", name: "dryRun", value: "false", sendAnyway: true }] });
  });

  test("a new uuid param offers {{$uuid}}", async () => {
    await open({});
    await click(button("Use {{$uuid}}"));
    expect((document.querySelector("input[aria-label='Value of Idempotency-Key']") as HTMLInputElement).value).toBe("{{$uuid}}");
  });

  test("a renamed path param: one click copies the old value across", async () => {
    await open(
      { path: "/users/{id}", endpoint: "GET /users/{}", method: "GET", params: [{ in: "path", name: "userId", value: "u_1", sendAnyway: false }], body: null },
      { key: "GET /users/{}", method: "GET", path: "/users/{id}", operation: { parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }] } },
      fit("attached", [{ field: "path:id", kind: "new", required: true, was: "userId" }, { field: "path:userId", kind: "removed", required: false }]),
    );
    await click(button("Copy the value of userId"));
    expect((document.querySelector("input[aria-label='Value of id']") as HTMLInputElement).value).toBe("u_1");
  });

  test("a body part the spec wants: listed, Insert puts it in", async () => {
    await open({});
    await click([...document.querySelectorAll("[role=tab]")].find((b) => b.textContent?.startsWith("Body")) ?? null);
    await settle();
    const list = document.querySelector("[data-testid=body-marks]")!;
    expect(list.textContent).toContain("New in the spec, required: /customerEmail");
    await click(button("Insert"));
    expect(document.body.textContent).toContain("customerEmail");
  });

  test("a request the spec no longer has: kept, and attached to another endpoint on request", async () => {
    const { attached } = await open({ endpoint: "GET /gone", method: "GET", path: "/gone", params: [], body: null }, {}, fit("notInSpec"));
    expect(document.querySelectorAll("[data-testid=not-in-spec]")).toHaveLength(1);
    expect(document.querySelector("[data-testid=not-in-spec]")?.textContent).toContain("Not in the spec any more");
    await click(button("Attach to another endpoint…"));
    await settle();
    expect(byText("Values move across by field name.")).not.toBeNull();
    expect(attached).toEqual([]);
  });

  test("a moved request says where it was", async () => {
    await open({ endpoint: "GET /v1/users/{}" }, {}, { match: { state: "moved", key: "POST /payments", was: "GET /v1/users/{}" }, marks: [], more: false } as never);
    expect(document.querySelectorAll("[data-testid=moved-note]")).toHaveLength(1);
    expect(document.querySelector("[data-testid=moved-note]")?.textContent).toContain("Was GET /v1/users/{}");
  });
});
