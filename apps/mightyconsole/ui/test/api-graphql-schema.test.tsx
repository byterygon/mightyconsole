// The GraphQL schema's page, its row in the tree and the queries that no longer fit (DOC-41 §5.1; mockup
// api-protocols g-schema, g-unfit): versions and what changed, breaking first, who may upload or take it
// from another environment, and the way from a misfit to the version that changed it.
import { act, useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import type { ApiSchemaChange } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import type { TabProps } from "@/tools/types";
import { GraphqlMisfit } from "@/tools/api/GraphqlMisfit";
import { GraphqlSchemaTab, what } from "@/tools/api/GraphqlSchemaTab";
import { schemaChanged } from "@/tools/api/graphql-schema";
import type { GraphqlSpot } from "@/tools/api/GraphqlPanel";
import { apiTreeData, release, stateOf } from "@/tools/api/state";
import { apiTree, node } from "@/tools/api/tree";
import { i18n } from "@/i18n/i18n";
import { SDL, schemaServer } from "./support/graphql";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byRole, byText, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

afterEach(async () => {
  cleanup();
  release("c1");
  await useLanguage("en");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://s.example", graphqlUrl: "https://s.example/graphql" };
const PROD = { id: "prod", name: "production", baseUrl: "https://p.example", graphqlUrl: "https://p.example/graphql" };
const profile = (environments: unknown[] = [STAGING, PROD], access = "owner"): ProfileRecord => ({ id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { environments }, secrets: {}, extras: {}, access }) as never;
const item = (id: string, name: string) => ({ id, kind: "request", name, method: "POST", path: "/graphql", protocol: "graphql", updatedAt: 1, position: 1, fit: { match: { state: "notInSpec" }, marks: [] } });
const CHANGES: ApiSchemaChange[] = [
  { kind: "added", part: "field", name: "Payment.amount", breaking: false },
  { kind: "removed", part: "field", name: "Payment.total", breaking: true },
  { kind: "changed", part: "field", name: "Account.iban", before: "String", after: "String @deprecated", breaking: false },
  { kind: "changed", part: "argument", name: "Query.payments(first)", before: "Int", after: "Int!", breaking: true },
];
const MISFIT = { request: "r1", places: [{ line: 4, column: 7, name: "Payment.total", why: "gone" }] };

async function open(server: ReturnType<typeof schemaServer>, { of = profile(), params = {} as Record<string, unknown>, changes = CHANGES } = {}) {
  const went: Record<string, unknown>[] = [];
  const opened: unknown[] = [];
  server.schema.changes = (async (input: Record<string, unknown>) => (server.calls.push(["changes", input]), { changes: input["to"] === server.state.copies.length ? changes : [], added: 1, removed: 1, changed: 2, breaking: 2, more: false })) as never;
  const client = {
    api: {
      schema: server.schema,
      spec: { versions: async () => ({ versions: [] }) },
      prefs: { get: async () => ({ variables: {}, favourites: [], recent: [] }) },
      requests: { list: async () => ({ items: [item("r1", "Payments of an account"), item("r2", "Another")] }) },
    },
  } as never;
  apiTreeData.load({ profile: of, connId: "c1", client });
  await waitFor(() => stateOf("c1").graphql.versions !== null && stateOf("c1").items.length > 0, "the state");
  const props = { profile: of, connId: "c1", client, tab: { kind: "api.graphql", params, title: "" }, note: (e: unknown) => ({ title: String(e) }), navigate: (place: { params: Record<string, unknown> }) => went.push(place.params), openTab: (o: unknown) => opened.push(o), updateProfile: async () => undefined, active: true };
  render(<GraphqlSchemaTab {...(props as unknown as TabProps)} />);
  await settle(8);
  return { client, went, opened };
}
const did = (server: ReturnType<typeof schemaServer>, name: string) => server.calls.filter(([n]) => n === name).map(([, input]) => input);
const rows = () => [...document.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent));

describe("the schema's page", () => {
  test("the current version against the one before it, breaking first, with my queries it touches", async () => {
    const server = schemaServer([SDL, SDL, SDL], { misfits: [MISFIT] });
    const { opened } = await open(server);
    expect(did(server, "changes")).toEqual([{ connId: "c1", kind: "graphql", from: 2, to: 3 }]);
    expect(byText("From introspection of staging · 12 operations")).not.toBeNull();
    expect(document.querySelector("[data-testid=change-count]")?.textContent).toBe("2 breaking of 4 changes");
    expect(rows()).toEqual([
      ["Breaking", "Payment.total", "Removed", "Payments of an account"],
      ["Breaking", "Query.payments(first)", "Int became Int!", "—"],
      ["Added", "Payment.amount", "Field", "—"],
      ["Changed", "Account.iban", "Now deprecated", "—"],
    ]);
    await click(byRole("button", "Payments of an account"));
    expect(opened).toEqual([{ kind: "api.request", params: { request: "r1", name: "Payments of an account" }, title: "Payments of an account" }]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("an older version shows its own changes and says nothing of my queries; the first one has none", async () => {
    const server = schemaServer([SDL, SDL, SDL], { misfits: [MISFIT] });
    const { went } = await open(server, { params: { version: 2 } });
    expect(did(server, "changes")).toEqual([{ connId: "c1", kind: "graphql", from: 1, to: 2 }]);
    expect(byText("Payments of an account")).toBeNull();
    await click(byRole("combobox", "Version of the schema"));
    await click([...document.querySelectorAll("[role=option]")].find((o) => o.textContent === "Version 1, the first kept") ?? null);
    expect(went).toEqual([{ version: 1 }]);
    cleanup();
    release("c1");
    const one = schemaServer([SDL]);
    await open(one);
    expect(did(one, "changes")).toEqual([]);
    expect(byText("This is the first version kept, with nothing before it to compare with.")).not.toBeNull();
  });

  test("an answer for the version that was left is not shown", async () => {
    const server = schemaServer([SDL, SDL, SDL]);
    const answers: ((v: unknown) => void)[] = [];
    const { client } = await open(server);
    cleanup();
    server.schema.changes = (() => new Promise((ok) => answers.push(ok))) as never;
    let go: (version: number) => void = () => undefined;
    function Page() {
      const [version, setVersion] = useState(2);
      go = setVersion;
      return <GraphqlSchemaTab {...({ profile: profile(), connId: "c1", client, tab: { kind: "api.graphql", params: { version }, title: "" }, note: String, openTab: () => undefined } as unknown as TabProps)} />;
    }
    render(<Page />);
    await act(async () => go(3));
    expect(answers).toHaveLength(2);
    answers[1]!({ changes: [], added: 0, removed: 0, changed: 0, breaking: 0, more: false });
    answers[0]!({ changes: CHANGES, added: 1, removed: 1, changed: 2, breaking: 2, more: false });
    await settle(4);
    expect(rows()).toEqual([]);
    expect(byText("Nothing changed.")).not.toBeNull();
  });

  test("editors take it from another environment; an upload is not synced again by itself", async () => {
    const server = schemaServer([SDL], { environment: null });
    await open(server);
    expect(byText("Uploaded · 12 operations")).not.toBeNull();
    expect(byRole("button", "Sync now")).toBeNull();
    await click(byRole("button", "Take from an environment"));
    await click(byRole("menuitem", "production"));
    await settle(4);
    // It takes the place of the file for everyone.
    expect(did(server, "sync")).toEqual([]);
    expect(byRole("alertdialog")!.textContent).toContain("Everyone then uses the schema of production.To go back, the file must be uploaded again.");
    expect(await axeViolations(document.body)).toEqual([]);
    await click(byRole("button", "Cancel", byRole("alertdialog")!));
    expect(did(server, "sync")).toEqual([]);
    await click(byRole("button", "Take from an environment"));
    await click(byRole("menuitem", "production"));
    await click(byRole("button", "Take from production"));
    await settle(4);
    expect(did(server, "sync")).toEqual([{ connId: "c1", kind: "graphql", environment: "prod", force: true }]);
    cleanup();
    release("c1");
    const asked = schemaServer([SDL]);
    await open(asked);
    await click(byRole("button", "Take from an environment"));
    await click(byRole("menuitem", "production"));
    await settle(4);
    expect(byRole("alertdialog")).toBeNull();
    expect(did(asked, "sync")).toHaveLength(1);
  });

  test("taking one leaves the older version the page was opened at", async () => {
    const server = schemaServer([SDL, SDL]);
    const { went } = await open(server, { params: { version: 1, other: "x" } });
    await click(byRole("button", "Take from an environment"));
    await click(byRole("menuitem", "production"));
    await settle(4);
    expect(went).toEqual([{ other: "x" }]);
    expect(did(server, "sync")).toHaveLength(1);
  });

  test("one who may not edit the API syncs it, and nothing else", async () => {
    const server = schemaServer([SDL]);
    await open(server, { of: profile([STAGING, PROD], "use") });
    expect(byRole("button", "Upload a schema…")).toBeNull();
    expect(byRole("button", "Take from an environment")).toBeNull();
    await click(byRole("button", "Sync now"));
    expect(did(server, "sync")).toEqual([{ connId: "c1", kind: "graphql", environment: null, force: true }]);
  });

  test("a failed sync says why and which copy stays; without an address there is nothing to ask", async () => {
    await open(schemaServer([SDL], { failed: "introspection is off" }));
    expect(document.querySelector("[data-testid=schema-failed]")?.textContent).toBe("The last sync failedintrospection is offVersion 1 is kept and used.");
    cleanup();
    release("c1");
    for (const [access, advice] of [["owner", "If you have the schema as a file, upload it."], ["use", "The API's editors can upload it."]] as const) {
      await open(schemaServer([], { failed: "introspection is off" }), { of: profile([STAGING], access) });
      expect(byText(advice)).not.toBeNull();
      expect(byText("Sync now asks the API for it.")).toBeNull();
      cleanup();
      release("c1");
    }
    await open(schemaServer([], { at: 0 }), { of: profile([{ ...STAGING, graphqlUrl: undefined }]) });
    expect(byText("No environment has a GraphQL address. The API's editors can set one, or upload a schema.")).not.toBeNull();
    expect(byRole("button", "Sync now")).toBeNull();
  });

  test("the words of a change, and nothing in English when translated", async () => {
    const t = i18n.getFixedT("en", "api") as never;
    const change = (c: Partial<ApiSchemaChange>) => what(t, { kind: "changed", part: "type", name: "A", breaking: false, ...c });
    expect(change({ kind: "added", part: "argument", breaking: true })).toBe("New, and it must be given");
    expect(change({ before: "@oneOf", after: "" })).toBe("No longer @oneOf");
    expect(change({ after: "Mutation" })).toBe("Now Mutation");
    expect(change({ before: "A @deprecated", after: "B @deprecated" })).toBe("A @deprecated became B @deprecated");
    await useLanguage("pseudo" as never);
    await open(schemaServer([SDL, SDL], { misfits: [MISFIT], failed: "x" }));
    expect(leftovers(document.body, [...DATA, ..."Account.iban Payment.amount Payment.total Query.payments first Payments of an account x min ago".split(" ")])).toEqual([]);
  });
});

describe("the tree", () => {
  const ids = (of: ProfileRecord) => apiTree(of, "c1").map((r) => r.id);
  test("a row for the schema only when the API has GraphQL, and a mark on what no longer fits", async () => {
    const of = profile();
    await open(schemaServer([SDL], { misfits: [MISFIT] }), { of });
    expect(ids(of)).toContain(node.graphql("01API"));
    expect(apiTree(of, "c1").find((r) => r.id === node.folders("01API"))!.actions!.map((a) => a.label)).toContain("GraphQL request");
    const requests = apiTree(of, "c1").find((r) => r.id === node.folders("01API"))!.children!;
    expect(requests.map((r) => [r.label, r.meta !== undefined])).toEqual([
      ["Another", false],
      ["Payments of an account", true],
    ]);
    cleanup();
    release("c1");
    const plain = profile([{ ...STAGING, graphqlUrl: undefined }]);
    await open(schemaServer([], { at: 0 }), { of: plain });
    expect(ids(plain)).not.toContain(node.graphql("01API"));
  });
});

describe("a query that no longer fits", () => {
  test("names the places, shows the first, and finds the version that changed it", async () => {
    const places = [...MISFIT.places, { line: 5, column: 1, name: "Query.payments(first)", why: "missing" }, { line: 6, column: 1, name: "A", why: "type" }, { line: 7, column: 1, name: "B", why: "gone" }];
    const server = schemaServer([SDL, SDL, SDL], { misfits: [{ request: "r1", places }] });
    const { client } = await open(server);
    cleanup();
    server.calls.length = 0;
    server.schema.changes = (async (input: Record<string, unknown>) => (server.calls.push(["changes", input]), { changes: input["to"] === 2 ? CHANGES : [] })) as never;
    const spots: GraphqlSpot[] = [];
    const versions: (number | undefined)[] = [];
    render(<GraphqlMisfit client={client} connId="c1" request="r1" onSpot={(s) => spots.push(s)} onChange={(v) => versions.push(v)} />);
    const banner = document.querySelector("[data-testid=misfit]")!;
    expect(banner.textContent).toContain("Line 4: Payment.total is not in version 3.Line 5: version 3 needs Query.payments(first).Line 6: A has another type in version 3.and 1 more");
    await click(byRole("button", "Show in the query"));
    expect(spots).toEqual([{ line: 4, column: 7 }]);
    await click(byRole("button", "Show the change"));
    await settle(4);
    expect(did(server, "changes").map((c) => c["to"])).toEqual([3, 2]);
    expect(versions).toEqual([2]);
    cleanup();
    render(<GraphqlMisfit client={client} connId="c1" request="r2" onSpot={() => undefined} onChange={() => undefined} />);
    expect(document.querySelector("[data-testid=misfit]")).toBeNull();
  });

  test("a version that came in elsewhere is read", async () => {
    const server = schemaServer([SDL]);
    await open(server);
    server.state.copies = [SDL, SDL];
    schemaChanged("c1");
    await waitFor(() => stateOf("c1").graphql.versions?.current === 2, "the new version");
  });
});
