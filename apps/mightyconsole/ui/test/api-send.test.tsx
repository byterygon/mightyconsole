// Sending a request and its response (DOC-30 §3.8, §3.9.3, §3.17.2; mockup s-*, e-protected,
// st-viewer-post, st-viewer-get): the procedure a method needs, a protected environment that asks
// once, a viewer's POST off and GET sent, the body as JSON or hex and read in parts, Follow only
// where the server allows it, and a failed send that keeps the request.
import type { ReactNode } from "react";
import { RpcError } from "@byterygon/ambidex";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { AccessProvider } from "@/app/access-ui";
import { Toast } from "@/components/ui/toast";
import type { Me } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { RequestTab } from "@/tools/api/RequestTab";
import { formatOf, textAs } from "@/tools/api/formats";
import { fileNameOf, procedureOf, readBody, redirectOf } from "@/tools/api/send";
import { apiTreeData, release } from "@/tools/api/state";
import { axeViolations, byText, cleanup, click, key, render, settle, type, useLanguage } from "./support/render";

// A GraphQL request waits for its reader; here it is there at once.
beforeAll(() => import("@/tools/api/graphql"));
afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://payments.staging.example/api" };
const PROD = { id: "prod", name: "production", baseUrl: "https://payments.example/api", protected: true };
const profileWith = (active: string): [ProfileRecord, string] => [{ id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [STAGING, PROD] }, secrets: {}, extras: {} }, active];
const b64 = (s: string) => btoa(s);

const OUT = {
  status: 201,
  reason: "Created",
  headers: [
    { name: "content-type", value: "application/json" },
    { name: "set-cookie", value: "pay_session=abc123; Path=/api; HttpOnly" },
  ],
  body: { base64: b64('{"id":"pay_8Kd2mQ","status":"pending"}'), bytes: 38, cut: false },
  url: "https://payments.staging.example/api/payments",
  environment: "staging",
  credential: { whose: "api", scheme: "bearerAuth" },
  unencrypted: false,
  replaced: [],
  cookiesSet: [{ name: "pay_session", value: "abc123", domain: "payments.staging.example", hostOnly: true, path: "/api", secure: true, httpOnly: true, expires: null }],
  inHistory: true,
  check: { mismatches: [], more: false },
  rules: [],
  timeline: { requestLine: "POST /api/payments HTTP/1.1", requestHeaders: [{ name: "authorization", value: "Bearer •••" }], bytesOut: 10, responseLine: "HTTP/1.1 201 Created", timings: { connectMs: 18, tlsMs: 39, firstByteMs: 178, totalMs: 184 }, hops: [], dynamic: [] },
};

function fakeClient(active: string, out: Record<string, unknown> = OUT) {
  const calls: [string, Record<string, unknown>][] = [];
  let jar = [
    { name: "pay_session", value: "abc123", domain: "payments.staging.example", hostOnly: true, path: "/api", secure: true, httpOnly: true, expires: null },
    { name: "locale", value: "en-GB", domain: "payments.staging.example", hostOnly: true, path: "/", secure: false, httpOnly: false, expires: null },
  ];
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 1, versions: [{ version: 1, fetchedAt: 1, fetchedBy: "human:oidc:carol", title: "Payments", infoVersion: "1", endpoints: 1 }] }),
        index: async () => ({ version: 1, title: "Payments", infoVersion: "1", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }),
        endpoint: async ({ key: k }: { key: string }) => ({ version: 1, key: k, method: k.split(" ")[0], path: "/payments", pathParameters: [], operation: {}, refs: {}, leftOut: [], external: [] }),
        schema: async () => ({ value: {} }),
        sync: async () => ({ outcome: "unchanged", at: 1 }),
      },
      prefs: { get: async () => ({ activeEnvironment: active, environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false }) },
      requests: { list: async () => ({ items: [] }) },
      mine: { secrets: { status: async () => ({ secrets: [] }) } },
      cookies: {
        list: async () => ({ cookies: jar }),
        set: async (input: { cookie: { name: string; value: string } }) => (calls.push(["cookies.set", input]), (jar = jar.map((c) => (c.name === input.cookie.name ? input.cookie : c)) as typeof jar), { cookies: jar }),
        delete: async (input: { name: string | null }) => (calls.push(["cookies.delete", input]), (jar = jar.filter((c) => input.name !== null && c.name !== input.name)), { deleted: 1 }),
      },
      send: {
        read: async (input: Record<string, unknown>) => (calls.push(["read", input]), out),
        write: async (input: Record<string, unknown>) => (calls.push(["write", input]), out),
      },
    },
  };
  return { client, calls };
}

async function open(endpoint: string, { active = "staging", out, wrap }: { active?: string; out?: Record<string, unknown>; wrap?: (n: ReactNode) => ReactNode } = {}) {
  const [p] = profileWith(active);
  const fake = fakeClient(active, out);
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(8);
  const props = { profile: p, connId: "c1", client: fake.client, tab: { params: { endpoint } }, note: (e: unknown) => ({ title: e instanceof Error ? e.message : String(e) }), navigate: () => undefined };
  const tab = <RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />;
  render(wrap ? wrap(tab) : tab);
  await settle(8);
  return fake;
}
const part = async (name: string) => {
  await click([...document.querySelectorAll("[role=tab]")].filter((b) => b.textContent?.startsWith(name)).at(-1) ?? null);
  await settle(2);
};
const sendButton = () => [...document.querySelectorAll("button")].find((b) => /^(Send|Gửi)$/.test(b.textContent?.trim() ?? "") && !b.closest("[role=alertdialog]")) ?? null;

const GRAPHQL = { body: { mediaType: "application/json", text: "", form: [], graphql: { query: "{ a }", variables: "" } } };
const [GQL, LIVE] = [{ graphqlUrl: "https://gql.staging.example/graphql" }, { subscriptionUrl: "wss://live.staging.example/graphql" }];
test.each([
  ["gRPC", { protocol: "grpc" }, { ...GQL, ...LIVE }, "grpc.staging.example:8443"],
  ["HTTP", {}, { ...GQL, ...LIVE }, "payments.staging.example"],
  ["GraphQL", GRAPHQL, GQL, "gql.staging.example"],
  ["GraphQL when it was saved, JSON now", { protocol: "graphql", body: { mediaType: "application/json", text: "{}", form: [] } }, { ...GQL, ...LIVE }, "payments.staging.example"],
  ["GraphQL without an address", GRAPHQL, {}, "payments.staging.example"],
  ["GraphQL, which may be a subscription", GRAPHQL, { ...GQL, ...LIVE }, "gql.staging.example or live.staging.example"],
  ["with a script", { scripts: { on: true, before: "1;", after: "" } }, GQL, "payments.staging.example or gql.staging.example"],
] as const)("the question about a vault names the host the request goes to: %s", async (_, over, urls, host) => {
  const [base] = profileWith("staging");
  const p = { ...base, fields: { ...base.fields, environments: [{ ...STAGING, grpcUrl: "https://grpc.staging.example:8443", ...urls }] } };
  const { client } = fakeClient("staging");
  const request = { id: "g1", kind: "request", name: "Imported", method: "POST", path: "/shop.v1.Shop/Get", params: [], headers: [], auth: { kind: "none" }, variables: {}, after: [], etag: "e", createdAt: 1, updatedAt: 1, ...over };
  Object.assign(client.api.requests, { get: async () => ({ request, inherited: {}, fit: { match: { state: "notInSpec" }, marks: [], more: false } }) });
  // A GraphQL query is a read, once its environment has an address.
  client.api.send.read = client.api.send.write = async () => Promise.reject(new RpcError("InvalidArgument", "not confirmed", { details: { kind: "Invalid", field: "acceptedReferences", names: ["vault:corp/secret/data/pay#pw"] } }));
  apiTreeData.load({ profile: p, connId: "c1", client: client as never });
  await settle(8);
  const props = { profile: p, connId: "c1", client, tab: { params: { request: "g1" } }, note: (e: unknown) => ({ title: String(e) }), navigate: () => undefined };
  render(<RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />);
  await settle(8);
  await click(sendButton());
  await settle(5);
  expect(document.querySelector("[data-reference]")?.textContent).toContain(`This request reads this with my login and sends it to ${host}.`);
});

describe("what a send is", () => {
  test("GET, HEAD and OPTIONS read; POST, PUT, PATCH and DELETE write", () => {
    expect(["GET", "head", "OPTIONS"].map(procedureOf)).toEqual(["read", "read", "read"]);
    expect(["POST", "PUT", "PATCH", "DELETE"].map(procedureOf)).toEqual(["write", "write", "write", "write"]);
  });

  test("a body's format, and its text in each", () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const of = (type: string, bytes: Uint8Array) => formatOf([{ name: "Content-Type", value: type }], bytes);
    expect(of("application/problem+json", enc('{"a":1}'))).toBe("json");
    expect(of("application/json", enc("{oops"))).toBe("raw");
    expect(["text/html; charset=utf-8", "image/svg+xml", "application/yaml", "text/javascript", "text/markdown", "text/csv", ""].map((type) => of(type, enc("a")))).toEqual(["html", "xml", "yaml", "javascript", "markdown", "raw", "raw"]);
    expect(of("application/pdf", enc("%PDF"))).toBe("hex");
    expect(of("text/html", new Uint8Array([0x25, 0xff, 0xfe]))).toBe("hex");
    expect(textAs("json", enc('{"a":1}'))).toBe('{\n  "a": 1\n}');
    expect(textAs("json", enc("{oops"))).toBe("{oops");
    expect(textAs("raw", enc('{"a":1}'))).toBe('{"a":1}');
    expect(textAs("hex", new Uint8Array([0, 255]))).toBe("00 ff");
    expect(textAs("base64", new Uint8Array(60)).split("\n").map((l) => l.length)).toEqual([76, 4]);
  });

  test("a saved body is named by its URL and its content type", () => {
    const as = (url: string, type: string) => fileNameOf(url, [{ name: "Content-Type", value: type }]);
    expect(as("https://x.example/api/payments?a=b/c", "application/json; charset=utf-8")).toBe("payments.json");
    expect(as("https://x.example/files/report.pdf", "application/pdf")).toBe("report.pdf");
    expect(as("https://x.example/files/setup.tar", "application/octet-stream")).toBe("setup.tar");
    expect(as("https://x.example/", "text/plain")).toBe("response.txt");
    expect(as("https://x.example", "")).toBe("response.bin");
  });

  test("a redirect's query goes in the query params", () => {
    expect(redirectOf("/payments/p1")).toEqual({ path: "/payments/p1", params: [] });
    expect(redirectOf("/p?a=1%202&b=&a=x?y")).toEqual({
      path: "/p",
      params: [["a", "1 2"], ["b", ""], ["a", "x?y"]].map(([name, value]) => ({ in: "query", name, value, sendAnyway: true })),
    });
  });

  test("a large body is read in parts while the server holds it", async () => {
    const offsets: number[] = [];
    const parts = ["world", "!"];
    const client = { api: { response: { read: async ({ offset }: { offset: number }) => (offsets.push(offset), { base64: b64(parts.shift()!), offset, total: 12, end: parts.length === 0 }) } } };
    const bytes = await readBody(client as never, "c1", { base64: b64("hello "), bytes: 12, cut: false, responseId: "r1" });
    expect(new TextDecoder().decode(bytes)).toBe("hello world!");
    expect(offsets).toEqual([6, 11]);
  });
});

describe("Send", () => {
  test("a GET goes to api.send.read and its response shows with the request", async () => {
    const { calls } = await open("GET /payments");
    expect(byText("No response yet")).not.toBeNull();
    await click(sendButton());
    await settle(8);
    expect(calls).toEqual([["read", expect.objectContaining({ connId: "c1", environment: "staging", protectedConfirmed: null, request: expect.objectContaining({ method: "GET", endpoint: "GET /payments" }) })]]);
    expect(document.querySelector("[data-testid=response-status]")?.textContent).toBe("201 Created");
    // The spec check is the only one: the request has no rules.
    expect(document.querySelector("[data-testid=tests-count]")?.textContent).toBe("1/1");
    await part("Tests");
    expect(byText("Matches the spec")).not.toBeNull();
    await part("Timeline");
    expect(document.querySelector("[data-testid=response-source]")?.textContent).toContain("the API's credential (bearerAuth)");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("cookies: values shown to their person (OQ 78); the jar edits, deletes and clears", async () => {
    const { calls } = await open("GET /payments");
    await click(sendButton());
    await settle(8);
    await click([...document.querySelectorAll("[role=tab]")].filter((b) => b.textContent?.startsWith("Headers")).at(-1) ?? null);
    await settle(2);
    expect(document.body.textContent).toContain("pay_session=abc123; Path=/api; HttpOnly");
    await click([...document.querySelectorAll("[role=tab]")].find((b) => b.textContent?.startsWith("Cookies")) ?? null);
    await settle(6);
    const jar = () => document.querySelector("[data-testid=cookie-jar]")!;
    expect(jar().textContent).toContain("Cookie jar · staging");
    expect(jar().textContent).toContain("abc123");
    expect(jar().textContent).toContain("en-GB");
    await click(jar().querySelector("button[aria-label='Edit locale']"));
    const input = jar().querySelector("input[aria-label='Value of locale']") as HTMLInputElement;
    await type(input, "vi-VN");
    await click([...jar().querySelectorAll("button")].find((b) => b.textContent === "Save") ?? null);
    await settle(4);
    expect(calls).toContainEqual(["cookies.set", { connId: "c1", environment: "staging", cookie: expect.objectContaining({ name: "locale", value: "vi-VN", path: "/" }) }]);
    expect(jar().textContent).toContain("vi-VN");
    await click(jar().querySelector("button[aria-label='Delete pay_session']"));
    await settle(4);
    expect(calls).toContainEqual(["cookies.delete", { connId: "c1", environment: "staging", name: "pay_session", domain: "payments.staging.example", path: "/api" }]);
    expect(jar().textContent).not.toContain("pay_session");
    await click([...jar().querySelectorAll("button")].find((b) => b.textContent?.includes("Clear all")) ?? null);
    await settle(4);
    expect(calls).toContainEqual(["cookies.delete", { connId: "c1", environment: "staging", name: null, domain: null, path: null }]);
    expect(jar().textContent).toContain("No cookies kept for staging.");
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a JSON body can be saved to a file", async () => {
    await open("GET /payments");
    await click(sendButton());
    await settle(8);
    const names: string[] = [];
    URL.createObjectURL = () => "blob:x";
    URL.revokeObjectURL = () => undefined;
    const press = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      names.push(this.download);
    };
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save to a file") ?? null);
    HTMLAnchorElement.prototype.click = press;
    expect(names).toEqual(["payments.json"]);
  });

  test("the response goes beside the request and back, and this browser keeps the choice", async () => {
    await open("GET /payments");
    const beside = () => document.querySelector("button[aria-label='Response beside']");
    await click(beside());
    expect(beside()).toBeNull();
    cleanup();
    release("c1");
    await open("GET /payments");
    expect(beside()).toBeNull();
    await click(document.querySelector("button[aria-label='Response below']"));
    expect(beside()).not.toBeNull();
  });

  test("Ctrl+Enter sends", async () => {
    const { calls } = await open("GET /payments");
    await key("Enter", { ctrlKey: true }, document.querySelector("input[aria-label='Request name']"));
    await settle(8);
    expect(calls.map(([p]) => p)).toEqual(["read"]);
  });

  test("a write to a protected environment asks once, then the server is told it was confirmed", async () => {
    const { calls } = await open("POST /payments", { active: "prod" });
    await click(sendButton());
    await settle(4);
    expect(calls).toEqual([]);
    const dialog = document.querySelector("[role=alertdialog]");
    expect(dialog?.textContent).toContain("Send POST /payments to production?");
    await click([...dialog!.querySelectorAll("button")].find((b) => b.textContent?.includes("Send to production")) ?? null);
    await settle(8);
    expect(calls).toEqual([["write", expect.objectContaining({ environment: "prod", protectedConfirmed: true })]]);
    await part("Timeline");
    // The response names the environment it came from (here the fake's), not the active one.
    expect(document.querySelector("[data-testid=response-source]")?.textContent).toMatch(/^staging ·/);
  });

  test("a viewer: POST is off with the reason, a GET is sent", async () => {
    const viewer = { user: "human:oidc:bob", displayName: "Bob", roles: [{ role: "viewer", scope: null, via: "direct" }], permissions: [{ perm: "api.read", everywhere: true, scope: [] }], workspaces: [], groups: [] } as unknown as Me;
    const wrap = (n: ReactNode) => (
      <Toast>
        <AccessProvider value={{ me: viewer, admins: null, openMyAccess: () => undefined }}>{n}</AccessProvider>
      </Toast>
    );
    await open("POST /payments", { wrap });
    expect(sendButton()?.getAttribute("data-denied")).toBe("api.write");
    cleanup();
    release("c1");
    const { calls } = await open("GET /payments", { wrap });
    expect(sendButton()?.hasAttribute("data-denied")).toBe(false);
    await click(sendButton());
    await settle(8);
    expect(calls.map(([p]) => p)).toEqual(["read"]);
  });

  test("a redirect: Follow only when the server allows it, and it sends a GET there", async () => {
    const { calls } = await open("GET /payments", { out: { ...OUT, status: 302, reason: "Found", body: { base64: "", bytes: 0, cut: false }, redirect: { location: "/api/payments/p1/receipt", follow: "/payments/p1/receipt?lang=en" } } });
    await click(sendButton());
    await settle(8);
    expect(document.querySelector("[data-testid=redirect]")?.textContent).toContain("/api/payments/p1/receipt");
    await click([...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Follow") ?? null);
    await settle(8);
    expect(calls[1]).toEqual(["read", expect.objectContaining({ request: expect.objectContaining({ method: "GET", endpoint: null, path: "/payments/p1/receipt", params: [{ in: "query", name: "lang", value: "en", sendAnyway: true }] }) })]);
  });

  test("another origin is shown without Follow", async () => {
    await open("GET /payments", { out: { ...OUT, status: 302, reason: "Found", body: { base64: "", bytes: 0, cut: false }, redirect: { location: "https://sso.example.org/login" } } });
    await click(sendButton());
    await settle(8);
    expect(document.querySelector("[data-testid=redirect]")?.textContent).toContain("https://sso.example.org/login");
    expect([...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Follow")).toBe(false);
  });

  test("a send that fails says so in the response pane, and the request stays", async () => {
    const fake = await open("GET /payments");
    fake.client.api.send.read = async () => {
      throw new Error("payments.staging.example did not answer");
    };
    await click(sendButton());
    await settle(8);
    expect(document.querySelector("[data-testid=send-error]")?.textContent).toContain("did not answer");
    expect(document.querySelector("input[aria-label='Request name']")).not.toBeNull();
  });

  test("Vietnamese", async () => {
    await useLanguage("vi");
    await open("GET /payments");
    expect(byText("Chưa có response")).not.toBeNull();
    expect(sendButton()?.textContent?.trim()).toBe("Gửi");
  });
});
