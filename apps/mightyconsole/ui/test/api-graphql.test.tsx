// The GraphQL page of a request (DOC-41 §5.1, §5.2; mockup api-protocols g-query, g-complete, g-docs,
// g-noschema, g-viewer): the stored schema read in parts of one version, synced on opening when it is
// old, completion and problems in the editor, the docs beside it, the operation picker, and an upload.
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { ApiGraphql } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { chosen, errorsOf, kept, needsWrite, pathText } from "@/tools/api/graphql-operation";
import { type GraphqlRequest, useGraphqlRequest } from "@/tools/api/graphql-request";
import { readSchema, schemaChanged, syncSchema } from "@/tools/api/graphql-schema";
import type { Environment } from "@/tools/api/profile";
import { GraphqlPanel, type GraphqlPanelProps, type GraphqlSpot } from "@/tools/api/GraphqlPanel";
import { apiTreeData, release, stateOf } from "@/tools/api/state";
import { fake as monaco, suggest } from "../../../../packages/ui/test/fakes/monaco.ts";
import { SDL, schemaServer } from "./support/graphql";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byRole, byText, cleanup, click, editorArea, render, settle, type, useLanguage, waitFor } from "./support/render";

type Sent = NonNullable<Parameters<typeof useGraphqlRequest>[0]>;

afterEach(async () => {
  cleanup();
  release("c1");
  monaco.reset();
  await useLanguage("en");
});

const env = { id: "staging", name: "staging", baseUrl: "https://s.example", graphqlUrl: "https://s.example/graphql" };
const p = (environment: Record<string, unknown> = env): ProfileRecord => ({ id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { environments: [environment] }, secrets: {}, extras: {} });
const QUERY = "query PaymentsOfAccount($id: ID!) {\n  account(id: $id) {\n    name\n  }\n}";
const given = (query: string, more: Partial<ApiGraphql> = {}): ApiGraphql => ({ query, variables: "", ...more });

async function open(server: ReturnType<typeof schemaServer>, first: ApiGraphql, { profile = p(), ...props }: Partial<GraphqlPanelProps> & { profile?: ProfileRecord } = {}) {
  const now = { given: first, aborted: [] as string[] };
  const client = {
    api: {
      schema: server.schema,
      spec: { versions: async () => ({ versions: [] }) },
      prefs: { get: async () => ({ variables: {}, favourites: [], recent: [] }) },
      requests: { list: async () => ({ items: [] }) },
      uploads: {
        start: async () => ({ uploadId: "u1", partBytes: 1024 }),
        part: async () => ({}),
        finish: async () => ({ uploadId: "u1", fileName: "s.graphql", size: 1 }),
        abort: async ({ uploadId }: { uploadId: string }) => (now.aborted.push(uploadId), {}),
      },
    },
  } as never;
  apiTreeData.load({ profile, connId: "c1", client });
  function Page() {
    const [value, setValue] = useState(first);
    const [spot, setSpot] = useState<GraphqlSpot | null>(props.spot ?? null);
    return <GraphqlPanel client={client} connId="c1" given={value} onChange={(next) => setValue((now.given = next))} asked mayUpload refused={null} socket={false} variables={[]} vaults={[]} {...props} spot={spot} onSpot={() => setSpot(null)} />;
  }
  render(<Page />);
  await waitFor(() => stateOf("c1").graphql.versions !== null && (server.state.copies.length === 0 || stateOf("c1").graphql.schema !== null), "the schema");
  await settle(8);
  return { now, client };
}
const text = (id: string) => document.querySelector(`[data-testid=${id}]`)?.textContent ?? null;
const did = (server: ReturnType<typeof schemaServer>, name: string) => server.calls.filter(([n]) => n === name).map(([, input]) => input);

describe("the stored schema", () => {
  test("its parts are read of one version; a new version is built when it comes", async () => {
    const server = schemaServer([SDL], { partBytes: 300 });
    const { client } = await open(server, given(QUERY));
    const parts = did(server, "get");
    expect(parts.length).toBeGreaterThan(2);
    expect(new Set(parts.map((c) => c["version"]))).toEqual(new Set([1]));
    expect(parts.map((c) => c["offset"])).toEqual([null, ...parts.slice(1).map((_, n) => (n + 1) * 300)]);
    expect(text("schema-state")).toMatch(/^Schema v1 · /);
    expect(did(server, "sync")).toEqual([]);
    server.state.copies = [SDL, SDL.replace("  name: String!\n", "")];
    await syncSchema(client, "c1");
    await waitFor(() => stateOf("c1").graphql.schema?.version === 2, "the new version");
    await settle(4);
    expect(text("document-problem")).toMatch(/^Line 3: Cannot query field "name"/);
  });

  test("a copy older than 10 minutes, or none, is synced on opening; an upload never is", async () => {
    const old = schemaServer([SDL], { at: Date.now() - 11 * 60_000 });
    await open(old, given(QUERY));
    expect(did(old, "sync")).toEqual([{ connId: "c1", kind: "graphql", environment: null, force: false }]);
    cleanup();
    release("c1");
    const none = schemaServer([], { at: 0 });
    await open(none, given(QUERY));
    expect(did(none, "sync")).toHaveLength(1);
    cleanup();
    release("c1");
    const uploaded = schemaServer([SDL], { at: Date.now() - 11 * 60_000, environment: null });
    await open(uploaded, given(QUERY));
    expect(did(uploaded, "sync")).toEqual([]);
    expect(byRole("button", "Sync the schema")).toBeNull();
  });

  test("without a GraphQL address nothing is asked, and a refusal is not shown", async () => {
    const server = schemaServer([], { at: 0 });
    await open(server, given(QUERY), { asked: false, mayUpload: false, profile: p({ id: "a", name: "a", baseUrl: "https://a.example" }) });
    expect(did(server, "sync")).toEqual([]);
    expect(text("no-schema")).toBe("No schemaQueries can be sent, without completion and docs.");
    expect(byRole("button", "Upload a schema…")).toBeNull();
  });

  test("an API that does not give it out: why, Sync again, and the upload for the API's editors", async () => {
    const server = schemaServer([], { failed: "the API at staging does not describe its schema" });
    const { now } = await open(server, given(QUERY));
    expect(text("no-schema")).toMatch(/Unable to read this API's schemathe API at staging does not describe its schema/);
    expect(await axeViolations()).toEqual([]);
    await click(byRole("button", "Upload a schema…"));
    const dialog = byRole("dialog")!;
    expect(dialog.querySelector("label")?.textContent).toBe("SDL, or the JSON of an introspection");
    expect(dialog.textContent).toContain(".graphql, .graphqls, .gql, .json, .txt, at most 32 MiB");
    const input = document.querySelector<HTMLInputElement>("input[type=file]")!;
    const file = async (name: string) => {
      Object.defineProperty(input, "files", { value: [new File(["type Query { a: Int }"], name)], configurable: true });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      await settle();
    };
    const upload = server.schema.upload;
    server.schema.upload = (async () => ({ missing: [], refused: { line: 3, message: "a type has no name" } })) as never;
    await file("s.graphql");
    await click(byRole("button", "Upload"));
    await settle(8);
    expect(text("upload-failed")).toBe("Unable to use this fileLine 3: a type has no name");
    server.schema.upload = upload;
    Object.assign(server.state, { copies: [SDL], environment: null, failed: undefined });
    await click(byRole("button", "Upload"));
    await waitFor(() => byRole("dialog") === null && stateOf("c1").graphql.schema !== null, "the upload");
    expect(did(server, "upload")).toEqual([{ connId: "c1", kind: "graphql", files: [{ uploadId: "u1", path: "s.graphql" }], importPaths: null }]);
    expect(now.aborted).toEqual(["u1", "u1"]);
    expect(text("no-schema")).toBeNull();
  });

  test("a schema that could not be read once is read again by a sync, although nothing changed", async () => {
    const server = schemaServer([SDL]);
    const get = server.schema.get;
    server.schema.get = (async () => Promise.reject(new Error("cut off"))) as never;
    const client = { api: { schema: server.schema, spec: { versions: async () => ({ versions: [] }) }, prefs: { get: async () => ({ variables: {}, favourites: [], recent: [] }) }, requests: { list: async () => ({ items: [] }) } } } as never;
    apiTreeData.load({ profile: p(), connId: "c1", client });
    await waitFor(() => stateOf("c1").graphql.versions !== null, "the versions");
    await readSchema(client, "c1");
    expect(stateOf("c1").graphql.error?.title).toBe("cut off");
    server.schema.get = get;
    await syncSchema(client, "c1");
    await waitFor(() => stateOf("c1").graphql.schema !== null, "the schema");
    expect(stateOf("c1").graphql.error).toBeNull();
  });

  test("an older answer about the versions does not take the place of a newer one", async () => {
    const server = schemaServer([SDL]);
    await open(server, given(QUERY));
    const answers: ((v: unknown) => void)[] = [];
    server.schema.versions = (() => new Promise((ok) => answers.push(ok))) as never;
    schemaChanged("c1");
    schemaChanged("c1");
    const at = (current: number) => ({ current, environment: "staging", versions: [{ version: current, fetchedAt: 1, fetchedBy: "a", source: "introspection", methods: 1 }] });
    server.state.copies = [SDL, SDL];
    answers[1]!(at(2));
    await settle(4);
    answers[0]!(at(1));
    await settle(4);
    expect(stateOf("c1").graphql.versions?.current).toBe(2);
  });

  test("a copy stays when the last sync failed, which is said beside it", async () => {
    await open(schemaServer([SDL], { failed: "503 Service Unavailable" }), given(QUERY));
    expect(document.querySelector('[data-testid=schema-state] [title="The last sync failed. 503 Service Unavailable"]')).not.toBeNull();
    expect(text("no-schema")).toBeNull();
  });

  test("an API closed while its schema is read does not come back", async () => {
    const server = schemaServer([SDL]);
    let answer: (v: unknown) => void = () => undefined;
    const client = { api: { schema: { ...server.schema, versions: () => new Promise((r) => (answer = r)) } } } as never;
    apiTreeData.load({ profile: p(), connId: "c1", client });
    release("c1");
    answer({ current: 1, versions: [] });
    await settle(6);
    expect(stateOf("c1").graphql.versions).toBeNull();
  });
});

describe("the editor", () => {
  test("completion from the schema, and {{ still completes to my variables", async () => {
    await open(schemaServer([SDL]), given("{ account(id: 1) { na } }"), { variables: [{ name: "accountId", value: "7", from: "request", places: [] }] as never });
    const document = monaco.editors.find((e) => e.model.language === "graphql")!;
    document.setPosition({ lineNumber: 1, column: 22 });
    expect(await suggest(document as never)).toEqual(expect.arrayContaining([expect.objectContaining({ label: { label: "name", description: "String!" } })]));
    await type(editorArea("Document")!, "{ account(id: {{acc");
    document.setPosition({ lineNumber: 1, column: 20 });
    expect((await suggest(document as never)).map((s) => s["insertText"])).toEqual(["{{accountId}}"]);
  });

  test("the variables are checked against the document's; the docs take their place", async () => {
    await open(schemaServer([SDL]), given(QUERY, { variables: '{ "id": "1" }' }));
    expect(editorArea("Query variables")).not.toBeNull();
    expect(JSON.stringify(monaco.jsonOptions)).toContain('"required":["id"]');
    await click(byRole("button", "Schema docs"));
    await waitFor(() => text("schema-docs") !== null, "the docs");
    expect(editorArea("Query variables")).toBeNull();
    const docs = document.querySelector("[data-testid=schema-docs]")!;
    await click(byRole("button", "Query", docs));
    await click(byRole("button", "Account", docs));
    expect(docs.textContent).toContain("A customer's account.");
    expect(docs.querySelector("nav")!.textContent).toBe("Schema›Query›account ›Account");
    expect(docs.querySelector(".line-through")!.textContent).toBe("iban");
    expect(docs.textContent).toContain("Deprecated: Use bankAccount.");
    expect(await axeViolations()).toEqual([]);
    await type(docs.querySelector<HTMLInputElement>('input[aria-label="Search types and fields"]')!, "amountref");
    await settle();
    expect([...docs.querySelectorAll("li")].map((l) => l.textContent)).toEqual(["Payment.amountRefunded"]);
    await click(byRole("button", "Payment.amountRefunded", docs));
    expect(docs.querySelector("h4")!.textContent).toBe("Payment");
    await type(docs.querySelector<HTMLInputElement>('input[aria-label="Search types and fields"]')!, "zzz");
    await settle();
    expect(docs.textContent).toContain("Nothing has this name.");
  });

  test("in the docs the focus goes to the type a link led to, and to the search at the root", async () => {
    await open(schemaServer([SDL]), given(QUERY));
    await click(byRole("button", "Schema docs"));
    await waitFor(() => text("schema-docs") !== null, "the docs");
    const docs = document.querySelector("[data-testid=schema-docs]")!;
    const search = docs.querySelector<HTMLInputElement>("input")!;
    const at = () => (document.activeElement === search ? "search" : document.activeElement?.tagName === "H4" ? document.activeElement.textContent : document.activeElement?.tagName);
    await click(byRole("button", "Query", docs));
    expect(at()).toBe("Query");
    await click(byRole("button", "Account", docs));
    expect(at()).toBe("Account");
    await click(byRole("button", "Query", docs.querySelector("nav")!));
    expect(at()).toBe("Query");
    await click(byRole("button", "Schema", docs.querySelector("nav")!));
    expect(at()).toBe("search");
    await type(search, "amountref");
    await settle();
    await click(byRole("button", "Payment.amountRefunded", docs));
    await settle();
    expect(at()).toBe("Payment");
  });

  test("what is opened below the document comes into view, and so does the document for a place in it", async () => {
    const seen: string[] = [];
    const scroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () { seen.push(this.querySelector("[data-testid=schema-docs], [data-testid=query-builder]") ? "pane" : editorArea("Document") && this.contains(editorArea("Document")) ? "document" : "other"); };
    const top = vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return this.contains(editorArea("Document")) ? 0 : 300; });
    try {
      await open(schemaServer([SDL]), given(QUERY));
      await click(byRole("button", "Schema docs"));
      await settle();
      expect(seen).toEqual(["pane"]);
      cleanup();
      release("c1");
      seen.length = 0;
      await open(schemaServer([SDL]), given(QUERY), { spot: { path: ["account", "name"] } });
      await waitFor(() => seen.length > 0, "the scroll");
      expect(seen).toEqual(["document"]);
    } finally {
      top.mockRestore();
      Element.prototype.scrollIntoView = scroll;
    }
  });

  test("an error of the answer is shown at its field", async () => {
    await open(schemaServer([SDL]), given(QUERY), { spot: { path: ["account", "name"] } });
    await waitFor(() => monaco.editors.find((e) => e.model.language === "graphql")!.getPosition().lineNumber === 3, "the cursor");
  });

  test("the variables' schema is made again only for other definitions", async () => {
    await open(schemaServer([SDL]), given(QUERY));
    const options = () => monaco.jsonOptions;
    const before = options();
    await type(editorArea("Document")!, QUERY.replace("name", "id"));
    await type(editorArea("Document")!, `${QUERY} {`);
    expect(options()).toBe(before);
    await type(editorArea("Document")!, QUERY.replace("$id: ID!", "$id: ID!, $first: Int"));
    expect(JSON.stringify(options())).toContain('"first"');
  });

  test("why it cannot be sent stands above the editor", async () => {
    await open(schemaServer([SDL]), given("mutation M { refund(payment: 1) { id } }"), { refused: "mutation" });
    expect(text("needs-write")).toBe(" Mutations need api.write. Queries and subscriptions can be sent.");
  });
});

describe("the builder", () => {
  const tree = () => document.querySelector("[data-testid=query-builder]")!;
  const box = (name: string) => [...tree().querySelectorAll("label")].find((l) => l.querySelector("span.font-mono")?.firstChild?.textContent === name && l.querySelector("[role=checkbox]"))?.querySelector("[role=checkbox]") ?? null;
  const ticked = () => [...tree().querySelectorAll('[role=checkbox][aria-checked="true"]')].map((b) => b.closest("label")!.querySelector("span.font-mono")!.firstChild!.textContent);
  const build = async () => {
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Builder") ?? null);
    await waitFor(() => document.querySelector("[data-testid=query-builder]") !== null, "the builder");
  };

  test("a tick writes the field, typing ticks it, and an argument is written when its field is left", async () => {
    const { now } = await open(schemaServer([SDL]), given(QUERY));
    await build();
    expect(editorArea("Query variables")).toBeNull();
    expect(ticked()).toEqual(["account", "name"]);
    await click(box("payments"));
    // The account's, which stand above the query's own.
    expect(now.given.query).toBe("query PaymentsOfAccount($id: ID!) {\n  account(id: $id) {\n    name\n    payments {\n      __typename\n    }\n  }\n}");
    const first = byRole("textbox", "first of payments") as HTMLInputElement;
    await type(first, '"half');
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect(first.getAttribute("aria-invalid")).toBe("true");
    expect(now.given.query).not.toContain("half");
    await type(first, "$first");
    first.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await settle();
    expect(now.given.query).toContain("query PaymentsOfAccount($id: ID!, $first: Int) {");
    expect(await axeViolations()).toEqual([]);
    await type(editorArea("Document")!, "{ payments { __typename } }");
    expect(ticked()).toEqual(["payments"]);
  });

  test("the docs give way to the builder as it was, or to the variables", async () => {
    await open(schemaServer([SDL]), given(QUERY));
    await build();
    await click(byRole("button", "Fields of payments"));
    expect(byRole("button", "Fields of nodes")).not.toBeNull();
    await click(byRole("button", "Schema docs"));
    await waitFor(() => text("schema-docs") !== null, "the docs");
    await click(byRole("button", "Schema docs"));
    expect(text("schema-docs")).toBeNull();
    expect(byRole("button", "Fields of nodes")).not.toBeNull();
    await click(byRole("button", "Schema docs"));
    await click([...document.querySelectorAll("button")].find((b) => b.textContent === "Text") ?? null);
    expect(text("schema-docs")).toBeNull();
    expect(editorArea("Query variables")).not.toBeNull();
  });

  test("a chosen name the document does not have: nothing is added beside what is there", async () => {
    const { now } = await open(schemaServer([SDL]), given(QUERY, { operationName: "Gone" }));
    expect(byRole("combobox", "Operation")!.textContent).toContain("Choose an operation");
    await build();
    expect(ticked()).toEqual(["account", "name"]);
    await click(box("name"));
    expect(now.given.query.match(/query/g)).toHaveLength(1);
    expect(now.given.operationName).toBeNull();
    cleanup();
    release("c1");
    await open(schemaServer([SDL]), given(`${QUERY}\nquery B { payments { __typename } }`, { operationName: "Gone" }));
    await build();
    expect(tree().textContent).toContain("Choose the one to build.");
  });

  test("a syntax error greys it and says so; what was ticked stays", async () => {
    const { now } = await open(schemaServer([SDL]), given(QUERY));
    await build();
    await type(editorArea("Document")!, `${QUERY} {`);
    expect(tree().textContent).toContain("The document has a syntax error.");
    expect(tree().querySelector("[inert]")).not.toBeNull();
    expect(ticked()).toEqual(["account", "name"]);
    expect(now.given.query).toBe(`${QUERY} {`);
  });

  test("an empty document starts with what is chosen; search finds a field deep down", async () => {
    const { now } = await open(schemaServer([SDL]), given(""));
    await build();
    await click([...tree().querySelectorAll("button")].find((b) => b.textContent === "mutation") ?? null);
    await click(box("refund"));
    expect(now.given.query).toMatch(/^mutation \(\$payment: ID!\) \{\n {2}refund\(payment: \$payment\)/);
    await type(tree().querySelector<HTMLInputElement>('input[aria-label="Search fields"]')!, "currency");
    await settle();
    expect(tree().textContent).toContain("Nothing has this name.");
    await type(tree().querySelector<HTMLInputElement>('input[aria-label="Search fields"]')!, "amount");
    await settle();
    await click(box("refund › amount"));
    expect(now.given.query).toContain("    id\n    amount\n");
  });
});

describe("the operation", () => {
  test("one of several is chosen; renamed it stays chosen, gone it is not", async () => {
    const two = "query A { payments { nodes { id } } }\nmutation B { refund(payment: 1) { id } }";
    const { now } = await open(schemaServer([SDL]), given(two));
    const picker = byRole("combobox", "Operation")!;
    expect(picker.textContent).toContain("Choose an operation");
    await click(picker);
    await click(byRole("option", "B"));
    expect(now.given.operationName).toBe("B");
    await type(editorArea("Document")!, two.replace("mutation B", "mutation Refund"));
    expect(now.given.operationName).toBe("Refund");
    // While it is typed the document cannot be read: the choice waits.
    await type(editorArea("Document")!, `${two.replace("mutation B", "mutation Refund")} {`);
    expect(now.given.operationName).toBe("Refund");
    await type(editorArea("Document")!, "query A { payments { nodes { id } } }");
    expect(now.given.operationName).toBeNull();
  });

  test("which runs, and why a send needs the right to write (the server decides again)", () => {
    const q = { kind: "query" as const, name: "A" };
    const m = { kind: "mutation" as const, name: "B" };
    const s = { kind: "subscription" as const, name: null };
    const all = (...operations: (typeof q | typeof m | typeof s)[]) => ({ operations, twoWays: false });
    expect(chosen(all(q), null)).toBe(q);
    expect(chosen(all(q, m), null)).toBeNull();
    expect(chosen(all(q, m), "B")).toBe(m);
    expect(chosen(all(q), "gone")).toBeNull();
    expect(needsWrite(all(q), {}, env, "POST")).toBeNull();
    expect(needsWrite(all(q), {}, { ...env, graphqlUrl: "" }, "POST")).toBe("noAddress");
    expect(needsWrite(all(q), {}, undefined, "GET")).toBeNull();
    expect(needsWrite(all(s), {}, { subscriptionUrl: "wss://l.example" }, "POST")).toBeNull();
    expect(needsWrite(all(m), {}, env, "POST")).toBe("mutation");
    expect(needsWrite(all(q, m), {}, env, "POST")).toBe("choose");
    expect(needsWrite({ operations: null, twoWays: false }, {}, env, "POST")).toBe("unread");
    expect(needsWrite({ operations: [q], twoWays: true }, {}, env, "POST")).toBe("quote");
    expect(kept([q, m], [q], "B")).toBeNull();
    expect(kept([q, m], null, "B")).toBe("B");
  });

  test("an answer's errors", () => {
    expect(errorsOf('{"errors":[{"message":"no","path":["a",1,"b"],"locations":[{"line":2,"column":3}]},{}],"data":{}}')).toEqual([{ message: "no", path: ["a", 1, "b"], line: 2, column: 3 }, { message: "", path: [] }]);
    for (const text of ["", "[]", "null", '{"errors":"x"}', '{"data":{}}']) expect(errorsOf(text)).toEqual([]);
    expect(errorsOf('{"errors":[null]}')).toHaveLength(1);
    expect(pathText(["account", "nodes", 1, "amount"])).toBe("account.nodes[1].amount");
  });
});

test("in Vietnamese, and every word is translated", async () => {
  await useLanguage("vi");
  await open(schemaServer([], { failed: "x" }), given(QUERY), { refused: "mutation" });
  expect(byText("Không đọc được schema của API này")).not.toBeNull();
  expect(await axeViolations()).toEqual([]);
  cleanup();
  release("c1");
  await useLanguage("pseudo");
  await open(schemaServer([SDL]), given(QUERY), { refused: "noAddress" });
  expect(leftovers(document.body, [...DATA, "PaymentsOfAccount", ...new Intl.DateTimeFormat("en-GB", { month: "short" }).format().split(" "), "min", "ago"])).toEqual([]);
});

describe("a subscription", () => {
  test("takes the parameters of its WebSocket, and only then", async () => {
    const { now } = await open(schemaServer([SDL]), given("subscription S { paymentChanged(account: 1) { id } }"), { socket: true });
    await type(editorArea("Connection parameters")!, '{"token":"{{token}}"}');
    expect(now.given.initPayload).toBe('{"token":"{{token}}"}');
    await type(editorArea("Connection parameters")!, "");
    expect(now.given.initPayload).toBeNull();
    cleanup();
    release("c1");
    await open(schemaServer([SDL]), given(QUERY));
    expect(editorArea("Connection parameters")).toBeNull();
  });
});

describe("what a send needs", () => {
  function Probe({ draft, environment, seen }: { draft: Sent; environment: Environment; seen: GraphqlRequest[] }) {
    seen.push(useGraphqlRequest(draft, environment));
    return null;
  }
  const of = async (query: string, more: Partial<Environment> = {}, method = "POST") => {
    const seen: GraphqlRequest[] = [];
    render(<Probe draft={{ method, body: { mediaType: "application/json", text: "", form: [], graphql: given(query) } }} environment={{ ...env, ...more } as Environment} seen={seen} />);
    await waitFor(() => !seen.at(-1)!.waits, "the reader");
    return seen.at(-1)!;
  };
  test("the operation, its address and the right it takes", async () => {
    expect(await of("{ a }")).toMatchObject({ on: true, needs: null, address: "https://s.example/graphql", socket: false });
    expect(await of("mutation M { a }")).toMatchObject({ needs: "mutation", operation: { kind: "mutation", name: "M" } });
    expect(await of("{ a")).toMatchObject({ needs: "unread", operation: null });
    expect(await of("subscription S { a }", { subscriptionUrl: "wss://live.example/graphql" })).toMatchObject({ needs: null, socket: true, address: "wss://live.example/graphql" });
    expect(await of("subscription S { a }", { subscriptionUrl: "https://live.example/graphql" })).toMatchObject({ socket: false });
    const plain = await of("{ a }", { graphqlUrl: "" });
    expect(plain).toMatchObject({ needs: "noAddress", address: undefined });
    // Another request sent from this page: a redirect's GET, or the draft without its scripts.
    expect(plain.needsOf({ method: "GET", body: null })).toBeUndefined();
    expect(plain.needsOf({ method: "POST", body: { mediaType: "", text: "", form: [], graphql: given("mutation { a }") } })).toBe("mutation");
  });
});
