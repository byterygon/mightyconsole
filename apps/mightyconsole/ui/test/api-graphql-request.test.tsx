// A GraphQL request on the request's page (DOC-41 §5.2, §5.3; mockup api-protocols g-query, g-viewer,
// g-prod, g-errors, g-unfit): the document in place of the body, sent as a read or a write by its
// operation, nothing before the document can be read, and the way from an error to its field.
import { act, useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { RpcError } from "@byterygon/ambidex";
import { AccessProvider } from "@/app/access-ui";
import { Toast } from "@/components/ui/toast";
import { describeError } from "@/app/messages";
import type { ApiItemDraft, Me } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { asRaw } from "@/tools/api/BodyPanel";
import { namesEditor } from "@/tools/api/graphql-request";
import * as graphqlSchema from "@/tools/api/graphql-schema";
import { RequestTab } from "@/tools/api/RequestTab";
import { shapeOf } from "@/tools/api/snippets";
import { apiTreeData, release } from "@/tools/api/state";
import { fake as monaco } from "../../../../packages/ui/test/fakes/monaco.ts";
import { SDL, schemaServer } from "./support/graphql";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byRole, cleanup, click, editorArea, render, settle, type, useLanguage, waitFor } from "./support/render";

// The page waits for it; here it is there at once.
beforeAll(() => import("@/tools/api/graphql"));
afterEach(async () => {
  vi.restoreAllMocks();
  cleanup();
  release("c1");
  monaco.reset();
  await useLanguage("en");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://s.example/api", graphqlUrl: "https://s.example/graphql", subscriptionUrl: "wss://live.s.example/graphql" };
const PROD = { id: "prod", name: "production", baseUrl: "https://p.example/api", graphqlUrl: "https://p.example/graphql", protected: true };
const WITHIN = { id: "within", name: "within", baseUrl: "https://w.example/api/", graphqlUrl: "https://w.example/api/v1/graphql" };
const SAME = { id: "same", name: "same", baseUrl: "https://e.example/api", graphqlUrl: "https://e.example/api" };
const PLAIN = { id: "plain", name: "plain", baseUrl: "https://n.example" };
const QUERY = "query Accounts {\n  account(id: 1) { id }\n}";
const REFUND = 'mutation RefundPayment {\n  refund(payment: "p") { id }\n}';
const VIEWER = { user: "human:oidc:bob", displayName: "Bob", roles: [{ role: "viewer", scope: null, via: "direct" }], permissions: [{ perm: "api.read", everywhere: true, scope: [] }], workspaces: [], groups: [] } as unknown as Me;
/** The server's refusal of a read that needs the right to write; `field` marks the one that can go again. */
const refusal = (message: string, { field, names, kind = "Invalid" }: { field?: string; names?: string[]; kind?: string } = {}) => new RpcError("InvalidArgument", message, { correlation_id: "c-1", details: { kind, system: "api", message, retryable: false, ...(field ? { field } : {}), ...(names ? { names } : {}) } });
const answer = (body: unknown, more: object = {}) => {
  const text = JSON.stringify(body);
  return { status: 200, reason: "OK", headers: [{ name: "content-type", value: "application/json" }], body: { base64: btoa(text), bytes: text.length, cut: false }, url: "https://s.example/graphql", environment: "staging", credential: { whose: "none" }, unencrypted: false, replaced: [], cookiesSet: [], inHistory: true, rules: [], timeline: { requestLine: "POST /graphql HTTP/1.1", requestHeaders: [], bytesOut: 1, responseLine: "HTTP/1.1 200 OK", timings: { connectMs: 1, firstByteMs: 1, totalMs: 2 }, hops: [], dynamic: [] }, ...more };
};

async function open(query: string, { active = "staging", me, params = { request: "g1" }, out = answer({ data: {} }), draft = {}, misfits = [] as unknown[], read }: { read?: (input: Record<string, unknown>, name: string) => unknown; active?: string; me?: Me; params?: Record<string, unknown>; out?: object; draft?: Partial<ApiItemDraft>; misfits?: unknown[] } = {}) {
  const calls: [string, Record<string, unknown>][] = [];
  const opened: unknown[] = [];
  const server = schemaServer([SDL], { misfits });
  const request = { id: "g1", kind: "request", name: "Accounts", method: "POST", path: "/graphql", protocol: "graphql", params: [], headers: [], auth: { kind: "none" }, variables: {}, after: [], body: { mediaType: "application/json", text: "", form: [], graphql: { query, variables: "" } }, etag: "e", createdAt: 1, updatedAt: 1, ...draft };
  const send = (name: string) => async (input: Record<string, unknown>) => (calls.push([name, input]), read?.(input, name) || out);
  const client = {
    api: {
      schema: server.schema,
      spec: { versions: async () => ({ versions: [] }), endpoint: async () => Promise.reject(new Error("not in the spec")) },
      prefs: { get: async () => ({ activeEnvironment: active, variables: {}, favourites: [], recent: [] }), set: async () => ({ activeEnvironment: active, variables: {}, favourites: [], recent: [] }) },
      requests: { list: async () => ({ items: [] }), get: async () => ({ request, inherited: { headers: [], variables: {}, variablesFrom: {} }, fit: { match: { state: "notInSpec" }, marks: [], more: false } }), save: async (input: Record<string, unknown>) => (calls.push(["save", input]), { ...request, ...(input["request"] as object), etag: "e2", updatedAt: 2, findings: [] }) },
      mine: { secrets: { status: async () => ({ secrets: [] }) } },
      send: { read: send("read"), write: send("write") },
      live: { openRead: () => ({ chunks: async function* () {}, result: new Promise(() => undefined), cancel: () => undefined }) },
    },
  };
  const profile = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { environments: [STAGING, PROD, PLAIN, WITHIN, SAME] }, secrets: {}, extras: {} } as unknown as ProfileRecord;
  apiTreeData.load({ profile, connId: "c1", client: client as never });
  await settle(8);
  const props = { profile, connId: "c1", client, tab: { id: "t1", params }, active: true, note: describeError, navigate: () => undefined, openTab: (o: unknown) => opened.push(o), updateProfile: async () => undefined, useTabActions: () => undefined, onLive: () => undefined };
  let go: (params: Record<string, unknown>) => void = () => undefined;
  function Page() {
    const [at, setAt] = useState(params);
    go = setAt;
    return <RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} tab={{ ...(props.tab as unknown as Parameters<typeof RequestTab>[0]["tab"]), params: at }} />;
  }
  const tab = <Page />;
  render(<Toast>{me ? <AccessProvider value={{ me, admins: null, openMyAccess: () => undefined }}>{tab}</AccessProvider> : tab}</Toast>);
  await waitFor(() => editorArea("Document") !== null, "the document");
  await settle(8);
  return { calls, opened, server, go: (to: Record<string, unknown>) => act(async () => go(to)) };
}
const sendButton = () => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Send" && !b.closest("[role=alertdialog]"))!;
const toHttp = async () => {
  await click(byRole("button", "More actions") ?? [...document.querySelectorAll("header button[aria-haspopup=menu]")].at(-1)!);
  await click(byRole("menuitem", "Change to an HTTP request"));
  await settle(4);
};
const tabs = () => [...document.querySelectorAll("[aria-label='Parts of the request'] [role=tab]")].map((x) => x.textContent);
const address = () => (byRole("textbox", "GraphQL address, set by the API's editors") as HTMLInputElement | null)?.value;
const needs = () => document.querySelector("[data-testid=needs-write]")?.textContent?.trim();

describe("the page", () => {
  test("has the document for its body, and the address its editors set, by operation", async () => {
    await open(QUERY);
    expect(tabs()[0]).toBe("Query");
    expect(tabs()).not.toContain("Body");
    expect(tabs().some((x) => x!.startsWith("Params"))).toBe(false);
    expect(address()).toBe("https://s.example/graphql");
    expect(byRole("combobox", "Method")).toBeNull();
    await type(editorArea("Document")!, "subscription S { paymentChanged(account: 1) { id } }");
    await settle(4);
    expect(address()).toBe("wss://live.s.example/graphql");
    expect(editorArea("Connection parameters")).not.toBeNull();
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("a new one starts empty, as a POST to a path that can be written while no address is set", async () => {
    const { calls } = await open("", { active: "plain", params: { new: "folder", graphql: true } });
    expect(address()).toBeUndefined();
    expect((byRole("textbox", "Path and query") as HTMLInputElement).value).toBe("/graphql");
    await type(editorArea("Document")!, QUERY);
    await click(sendButton());
    await settle(8);
    expect(calls.at(-1)).toEqual(["write", expect.objectContaining({ request: expect.objectContaining({ method: "POST", path: "/graphql", protocol: "graphql", body: expect.objectContaining({ graphql: { query: QUERY, variables: "", operationName: null } }) }) })]);
  });

  test("goes back to an HTTP request with the JSON it was sent as", async () => {
    expect(JSON.parse(asRaw({ query: 'a "b"', variables: "" }).text)).toEqual({ query: 'a "b"', variables: {} });
    expect(JSON.parse(asRaw({ query: "a", variables: '{"id":1}' }).text)).toEqual({ query: "a", variables: { id: 1 } });
    expect(JSON.parse(asRaw({ query: "a", variables: "", operationName: "A" }).text)).toEqual({ query: "a", variables: {}, operationName: "A" });
    await open(QUERY, { active: "plain" });
    await toHttp();
    expect(byRole("alertdialog")).toBeNull();
    expect(tabs()).toContain("Body");
    expect(tabs()).not.toContain("Query");
  });

  test("going back to HTTP is a POST to the same address when the base URL holds it", async () => {
    const { calls } = await open(QUERY, { active: "within", draft: { method: "GET" } });
    await toHttp();
    expect(byRole("alertdialog")).toBeNull();
    await click(sendButton());
    await settle(8);
    expect(calls.at(-1)).toEqual(["write", expect.objectContaining({ request: expect.objectContaining({ method: "POST", path: "/v1/graphql" }) })]);
  });

  test("going back to HTTP asks when the GraphQL address is the base URL itself, and drops a tie to the spec that no longer holds", async () => {
    const { calls } = await open(QUERY, { active: "same", draft: { method: "GET", endpoint: "GET /graphql" } });
    await toHttp();
    expect(byRole("alertdialog")!.textContent).toContain("It goes to https://e.example/api/graphql instead of https://e.example/api.");
    await click(byRole("button", "Change", byRole("alertdialog")!));
    await settle(4);
    await click(sendButton());
    await settle(8);
    expect(calls.at(-1)).toEqual(["write", expect.objectContaining({ request: expect.objectContaining({ method: "POST", path: "/graphql", endpoint: null }) })]);
  });

  test("going back to HTTP asks first when the connection parameters or the address are lost", async () => {
    const { calls } = await open("subscription S { paymentChanged(account: 1) { id } }", { draft: { body: { mediaType: "application/json", text: "", form: [], graphql: { query: "subscription S { paymentChanged(account: 1) { id } }", variables: "", initPayload: '{"a":1}' } } } });
    await toHttp();
    const dialog = byRole("alertdialog")!;
    expect(dialog.textContent).toContain("The connection parameters are lost: only a WebSocket sends them.");
    expect(dialog.textContent).toContain("It goes to https://s.example/api/graphql instead of wss://live.s.example/graphql.");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(byRole("button", "Cancel", dialog));
    expect(tabs()).toContain("Query");
    await toHttp();
    await click(byRole("button", "Change", byRole("alertdialog")!));
    await settle(4);
    expect(tabs()).toContain("Body");
    expect(calls).toEqual([]);
  });

  test("its document has more than half until the split is moved; another request has half", async () => {
    await open(QUERY);
    const split = () => document.querySelector("[data-slot=resizable-handle]")?.getAttribute("aria-valuenow");
    expect(split()).toBe("60");
    document.querySelector("[data-slot=resizable-handle]")!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    await settle();
    expect(split()).toBe("55");
    cleanup();
    release("c1");
    await open(QUERY, { active: "plain" });
    await toHttp();
    expect(split()).toBe("50");
  });

  test("a saved query is checked again after a save", async () => {
    const { calls, server } = await open(QUERY);
    const before = server.calls.filter(([n]) => n === "misfits").length;
    await type(editorArea("Document")!, `${QUERY}\n`);
    await click(byRole("button", "Save"));
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["save"]);
    expect(server.calls.filter(([n]) => n === "misfits").length).toBe(before + 1);
  });

  test("a query that no longer fits says so until it is changed, and leads to the change", async () => {
    const { opened } = await open(QUERY, { misfits: [{ request: "g1", places: [{ line: 2, column: 3, name: "Query.account", why: "gone" }] }] });
    expect(document.querySelector("[data-testid=misfit]")?.textContent).toContain("Line 2: Query.account is not in version 1.");
    await click(byRole("button", "Show the change"));
    await settle(4);
    expect(opened).toEqual([{ kind: "api.graphql", params: {}, title: "GraphQL schema" }]);
    await type(editorArea("Document")!, "{ search(text: 1) { __typename } }");
    expect(document.querySelector("[data-testid=misfit]")).toBeNull();
  });
});

describe("a send", () => {
  test("is a read for a query and a write for a mutation", async () => {
    const { calls } = await open(QUERY);
    await click(sendButton());
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["read"]);
    await type(editorArea("Document")!, REFUND);
    await click(sendButton());
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["read", "write"]);
  });

  test("a viewer sends queries; a mutation, a broken document and a query without an address stay off, each with its reason", async () => {
    const { calls } = await open(REFUND, { me: VIEWER });
    expect(needs()).toBe("Mutations need api.write. Queries and subscriptions can be sent.");
    await click(sendButton());
    await settle(4);
    expect(calls).toEqual([]);
    await type(editorArea("Document")!, "{ account");
    expect(needs()).toBe("A document that cannot be read needs api.write.");
    await click(sendButton());
    await settle(4);
    expect(calls).toEqual([]);
    await type(editorArea("Document")!, QUERY);
    expect(needs()).toBeUndefined();
    await click(sendButton());
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["read"]);
    cleanup();
    release("c1");
    const plain = await open(QUERY, { me: VIEWER, active: "plain" });
    expect(needs()).toContain("This environment has no GraphQL address");
    await click(sendButton());
    await settle(4);
    expect(plain.calls).toEqual([]);
  });

  test("a mutation to a protected environment asks first with its name and address; a query does not", async () => {
    const { calls } = await open(REFUND, { active: "prod" });
    await click(sendButton());
    await settle(4);
    const dialog = document.querySelector("[role=alertdialog]")!;
    expect(dialog.textContent).toContain("Send the mutation RefundPayment to production?https://p.example/graphql");
    expect(calls).toEqual([]);
    await click([...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Send mutation")!);
    await settle(8);
    expect(calls).toEqual([["write", expect.objectContaining({ protectedConfirmed: true })]]);
    cleanup();
    release("c1");
    const query = await open(QUERY, { active: "prod" });
    await click(sendButton());
    await settle(8);
    expect(query.calls.map(([n, i]) => [n, i["protectedConfirmed"]])).toEqual([["read", null]]);
  });

  const NEEDS = 'this GraphQL request needs the permission to write (api.write): it has a query parameter of its own';
  const counted = (_: unknown, name: string) => { if (name === "read") throw refusal(NEEDS, { field: "request.needsWrite" }); };
  const failure = () => document.querySelector("[data-testid=send-error]")?.textContent;

  test("a query the server counts as a write goes again as one, once, for whoever may write", async () => {
    const { calls } = await open(QUERY, { read: counted });
    await click(sendButton());
    await settle(8);
    expect(calls.map(([n, i]) => [n, i["protectedConfirmed"]])).toEqual([["read", null], ["write", null]]);
    expect(failure()).toBeUndefined();
  });

  test("in a protected environment it asks before it goes as a write", async () => {
    const { calls } = await open(QUERY, { read: counted, active: "prod" });
    await click(sendButton());
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["read"]);
    const dialog = byRole("alertdialog")!;
    expect(dialog.textContent).toContain("Send the query Accounts to production?https://p.example/graphql");
    await click(byRole("button", "Send query", dialog));
    await settle(8);
    expect(calls.map(([n, i]) => [n, i["protectedConfirmed"]])).toEqual([["read", null], ["write", true]]);
  });

  /** It asks first, then once for the consent to a vault value, then counts the read as a write. */
  let agreed = false;
  beforeEach(() => void (agreed = false));
  const asking = (input: Record<string, unknown>, name: string) => {
    if (!input["answers"]) throw refusal("it asks", { field: "answers", names: ["Order number"] });
    agreed ||= input["acceptedReferences"] !== undefined;
    if (!agreed) throw refusal("it reads a vault", { field: "acceptedReferences", names: ["vault:corp/secret/data/pay#pw"] });
    counted(input, name);
  };
  const answerAll = async () => {
    await click(sendButton());
    await waitFor(() => byRole("dialog") !== null, "the questions");
    await type(byRole("dialog")!.querySelector("input")!, "42");
    await click(byRole("button", "Send", byRole("dialog")!));
    await waitFor(() => byRole("button", "Read and send") !== null, "the vault value");
    await click(byRole("button", "Read and send"));
    await settle(8);
  };
  const SAID = { answers: { "Order number": expect.anything() } };

  test("what was answered goes with the write, and is not asked twice", async () => {
    const { calls } = await open(QUERY, { read: asking });
    await answerAll();
    expect(calls.map(([n]) => n)).toEqual(["read", "read", "read", "write"]);
    expect(calls.at(-1)![1]).toMatchObject(SAID);
    expect(calls.at(-1)![1]["answers"]).toEqual(calls.at(-2)![1]["answers"]);
    expect(byRole("dialog") ?? byRole("alertdialog")).toBeNull();
  });

  test("nor after the question of a protected environment; another send asks again", async () => {
    const { calls } = await open(QUERY, { read: asking, active: "prod" });
    await answerAll();
    expect(calls.map(([n]) => n)).toEqual(["read", "read", "read"]);
    expect(byRole("alertdialog")!.textContent).toContain("Send the query Accounts to production?");
    expect(byRole("alertdialog")!.textContent).toContain("Its parameters or headers make it count as a write.");
    await click(byRole("button", "Send query", byRole("alertdialog")!));
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["read", "read", "read", "write"]);
    expect(calls.at(-1)![1]).toMatchObject({ ...SAID, protectedConfirmed: true });
    // The server keeps the consent itself, for the address it was given for.
    expect(calls.at(-1)![1]["acceptedReferences"]).toBeUndefined();
    expect(byRole("dialog") ?? byRole("alertdialog")).toBeNull();
    await click(sendButton());
    await settle(8);
    expect(calls.at(-1)![1]["answers"]).toBeUndefined();
    expect(byRole("dialog")).not.toBeNull();
  });

  test("what was answered for one request does not go with another", async () => {
    const { calls, go } = await open(QUERY, { read: (input, name) => void (name === "read" && asking(input, name)), active: "prod" });
    await answerAll();
    expect(byRole("alertdialog")!.textContent).toContain("Send the query");
    await go({ request: "g2" });
    await settle(8);
    expect(byRole("alertdialog")).toBeNull();
    await type(editorArea("Document")!, REFUND);
    await click(sendButton());
    await settle(4);
    expect(byRole("alertdialog")!.textContent).not.toContain("count as a write");
    await click(byRole("button", "Send mutation", byRole("alertdialog")!));
    await settle(8);
    expect(calls.at(-1)![0]).toBe("write");
    expect(calls.at(-1)![1]["answers"]).toBeUndefined();
    expect(calls.at(-1)![1]["acceptedReferences"]).toBeUndefined();
  });

  test("a viewer reads why, and nothing goes again; nor does any other refusal", async () => {
    const viewer = await open(QUERY, { read: counted, me: VIEWER });
    await click(sendButton());
    await settle(8);
    expect(viewer.calls.map(([n]) => n)).toEqual(["read"]);
    expect(failure()).toContain(NEEDS);
    cleanup();
    release("c1");
    const other = await open(QUERY, { read: () => { throw refusal(NEEDS, { field: "request.body.graphql.query" }); } });
    await click(sendButton());
    await settle(8);
    expect(other.calls.map(([n]) => n)).toEqual(["read"]);
    expect(failure()).toContain(NEEDS);
  });

  test("a WebSocket that did not open says Not connected, and why below it", async () => {
    const why = "wss://live.s.example/graphql does not accept graphql-transport-ws. The old protocol graphql-ws is not supported.";
    await open("subscription S { paymentChanged(account: 1) { id } }", { read: () => { throw refusal(why, { kind: "Remote" }); } });
    await click(sendButton());
    await settle(8);
    expect(document.querySelector("[data-testid=send-error] [data-slot=alert-title]")?.textContent).toBe("Not connected");
    expect(failure()).toContain(why);
    expect(document.body.textContent).not.toContain("Not sent");
  });

  test("a document nobody can name asks without a name", async () => {
    await open("mutation { refund(payment: 1) { id } }", { active: "prod" });
    await click(sendButton());
    await settle(4);
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Send this GraphQL request to production?");
  });

  test("nothing goes before the document can be read; without its reader every send is a write", async () => {
    const reader = vi.spyOn(graphqlSchema, "useGraphql").mockReturnValue({ module: null, failed: false });
    const { calls } = await open(QUERY);
    await click(sendButton());
    await settle(4);
    expect(calls).toEqual([]);
    cleanup();
    release("c1");
    reader.mockReturnValue({ module: null, failed: true });
    const failed = await open(QUERY);
    await click(sendButton());
    await settle(8);
    expect(failed.calls.map(([n]) => n)).toEqual(["write"]);
    cleanup();
    release("c1");
    await open(QUERY, { me: VIEWER });
    expect(needs()).toBe("A document that cannot be read needs api.write.");
  });

  test("Send again from History waits for the reader and goes once", async () => {
    const { calls } = await open(QUERY, { params: { request: "g1", again: true } });
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["read"]);
  });

  test("variables that are no JSON object are refused by their name", () => {
    expect(namesEditor({ title: "a JSON object", field: "request.body.graphql.variables" }).title).toBe("Query variables are not a JSON object");
    expect(namesEditor({ title: "too long", field: "request.path" }).title).toBe("too long");
  });

  test("an error of the answer leads to its field in the query", async () => {
    await open(QUERY, { out: answer({ errors: [{ message: "The ledger is locked.", path: ["account"] }], data: null }) });
    await click([...document.querySelectorAll("[role=tab]")].find((x) => x.textContent === "Docs")!);
    await click(sendButton());
    await waitFor(() => byRole("button", "Show in the query") !== null, "the error");
    await click(byRole("button", "Show in the query"));
    await settle(8);
    expect(document.querySelector("[role=tab][aria-selected=true]")?.textContent).toBe("Query");
  });

  test("a subscription follows, and names the address it is connected to", async () => {
    await open("subscription S { paymentChanged(account: 1) { id } }", { out: answer({}, { url: "https://live.s.example/graphql", live: { liveId: "L1", protocol: "graphqlTransportWs", write: false } }) });
    await click(sendButton());
    await waitFor(() => byRole("button", "Disconnect") !== null, "the connection");
  });
});

test("a snippet goes to the address and carries the chosen operation", () => {
  const draft = { kind: "request", name: "", method: "POST", path: "/graphql", params: [], headers: [], auth: { kind: "none" }, variables: {}, after: [], body: { mediaType: "application/json", text: "", form: [], graphql: { query: QUERY, variables: "", operationName: "Accounts" } } } as ApiItemDraft;
  expect(shapeOf(draft, "https://s.example/api", [], "https://s.example/graphql")).toMatchObject({ url: "https://s.example/graphql", body: JSON.stringify({ query: QUERY, variables: {}, operationName: "Accounts" }) });
  expect(shapeOf(draft, "https://s.example/api").url).toBe("https://s.example/api/graphql");
  const get: ApiItemDraft = { ...draft, method: "GET", params: [{ in: "query", name: "query", value: "own" }, { in: "query", name: "tenant", value: "1" }] as never, body: { ...draft.body!, graphql: { query: "query A($id: ID!) { a(id: $id, b: {{b}}) }", variables: '{ "id": 1 }', operationName: "A" } } };
  const shape = shapeOf(get, "", [], "https://s.example/graphql");
  expect(shape.body).toBeNull();
  expect(shape.url).toContain("{{b}}");
  expect([...new URL(shape.url).searchParams]).toEqual([["tenant", "1"], ["query", "query A($id: ID!) { a(id: $id, b: {{b}}) }"], ["operationName", "A"], ["variables", '{"id":1}']]);
});

test("nothing is left in English in another language", async () => {
  await useLanguage("pseudo" as never);
  const words = [...DATA, ..."Accounts staging production plain GQL https s.example graphql RefundPayment api min ago".split(" ")];
  // The editor's label is translated too, so `open` does not find it.
  await open(REFUND, { me: VIEWER }).catch(() => undefined);
  await settle(8);
  expect(leftovers(document.body, words)).toEqual([]);
});
