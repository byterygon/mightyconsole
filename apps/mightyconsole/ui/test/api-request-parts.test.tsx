// The parts of a request and of a folder (DOC-30 §3.7, §3.8, §3.9, §3.16; mockup r-auth, r-body,
// r-vars, t-folder): auth with my own credential, a body's kind and a file sent in parts, the tree's
// New folder, Rename and Delete, and the folder's page.
import { afterEach, describe, expect, test } from "vitest";
import type { ApiItemSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { AuthPanel } from "@/tools/api/AuthPanel";
import { beautify, bodyOfKind, kindOf, upload } from "@/tools/api/BodyPanel";
import { FolderTab } from "@/tools/api/FolderTab";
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
const FIELD = "environments.staging.schemes.bearerAuth";
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { spec: { link: "https://payments.example/docs" }, environments: [STAGING] }, secrets: {}, extras: {}, storedSecrets: [FIELD] };
const fit = { match: { state: "attached" }, marks: [] } as unknown as ApiItemSummary["fit"];
const ITEMS: ApiItemSummary[] = [
  { id: "f1", kind: "folder", name: "Checkout flow", updatedAt: 1, fit },
  { id: "r3", kind: "request", name: "Log in as Carol", parent: "f1", method: "POST", path: "/login", updatedAt: 2, fit },
];
const FOLDER = { id: "f1", kind: "folder", name: "Checkout flow", parent: null, params: [], headers: [], auth: { kind: "scheme", scheme: "bearerAuth" }, variables: {}, after: [], etag: "e1", basis: null, createdAt: 1, updatedAt: 1 };

function fakeClient() {
  const calls: [string, unknown][] = [];
  const log = (name: string, out: unknown = {}) => async (arg: unknown) => (calls.push([name, arg]), out);
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 1, versions: [{ version: 1, fetchedAt: 1, fetchedBy: "human:oidc:carol", title: "Payments", infoVersion: "1", endpoints: 0 }] }),
        index: async () => ({ version: 1, title: "Payments", infoVersion: "1", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }),
        schema: async () => ({ value: { bearerAuth: { type: "http", scheme: "bearer" } } }),
        sync: async () => ({ outcome: "unchanged", at: 1 }),
        endpoint: async () => ({ version: 1, key: "POST /payments", method: "POST", path: "/payments", pathParameters: [], operation: { requestBody: { content: { "application/json": {}, "multipart/form-data": {} } } }, refs: {}, leftOut: [], external: [] }),
      },
      prefs: { get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false }) },
      requests: { list: async () => ({ items: ITEMS }), get: log("get", { request: FOLDER, inherited: { auth: { kind: "none" }, headers: [], variables: {} }, fit }), save: log("save", { ...FOLDER, findings: [] }), delete: log("delete") },
      mine: { secrets: { status: async () => ({ secrets: [] }), set: log("set", { field: FIELD, setAt: 1 }), remove: log("remove") } },
      uploads: { start: log("start", { uploadId: "u1", partBytes: 4 }), part: log("part"), finish: async () => ({ uploadId: "u1", fileName: "a.bin", size: 10 }), abort: log("abort") },
    },
  };
  return { client, calls };
}

async function loaded() {
  const fake = fakeClient();
  apiTreeData.load({ profile: p, connId: "c1", client: fake.client as never });
  await settle(8);
  return fake;
}
const find = (nodes: readonly ResourceNode[], id: string): ResourceNode | undefined => {
  for (const n of nodes) {
    if (n.id === id) return n;
    const inner = n.children ? find(n.children, id) : undefined;
    if (inner) return inner;
  }
  return undefined;
};
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === text) ?? null;

describe("a body", () => {
  test("its kind from what it holds, and a new one of each kind", () => {
    expect(kindOf(null)).toBe("none");
    expect(kindOf({ mediaType: "application/json", text: "{}", form: [] })).toBe("raw");
    expect(kindOf({ mediaType: "multipart/form-data", text: "", form: [] })).toBe("multipart");
    expect(bodyOfKind("raw", ["application/json"])?.mediaType).toBe("application/json");
    expect(bodyOfKind("none", [])).toBeNull();
  });

  test("a file goes up in parts; a failed part gives the upload up", async () => {
    const { client, calls } = fakeClient();
    const ref = await upload(client as never, "c1", new File(["0123456789"], "a.bin"));
    expect(ref).toEqual({ uploadId: "u1", fileName: "a.bin", size: 10 });
    expect(calls.filter(([n]) => n === "part").map(([, a]) => atob((a as { data: string }).data))).toEqual(["0123", "4567", "89"]);
    client.api.uploads.part = async () => {
      throw new Error("too large");
    };
    await expect(upload(client as never, "c1", new File(["01234"], "b.bin"))).rejects.toThrow("too large");
    expect(calls.some(([n]) => n === "abort")).toBe(true);
  });
});

test("a new request starts with the spec's first media type", async () => {
  const fake = await loaded();
  const props = { profile: p, connId: "c1", client: fake.client, tab: { params: { endpoint: "POST /payments" } }, note: (e: unknown) => ({ title: String(e) }), navigate: () => undefined };
  render(<RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />);
  await settle(8);
  await click([...document.querySelectorAll("[role=tab]")].find((b) => b.textContent === "Body") ?? null);
  await settle(4);
  expect([...document.querySelectorAll("input")].map((i) => i.value)).toContain("application/json");
});

describe("the tree's actions", () => {
  test("New folder, Rename with the etag, Delete", async () => {
    const { calls } = await loaded();
    const tree = apiTool.sidebarTree({ profile: p, connId: "c1" });
    const folders = find(tree, "01API/folders")!;
    await folders.actions!.find((a) => a.label === "New folder")!.run({ value: " Refunds ", updateProfile: async () => undefined, openTab: () => undefined, notify: () => undefined });
    expect(calls.at(-1)).toEqual(["save", expect.objectContaining({ request: expect.objectContaining({ kind: "folder", name: "Refunds", parent: null }), etag: null })]);
    const folder = find(tree, "01API/fd/f1")!;
    expect(folder.actions!.map((a) => a.label)).toEqual(["Run…", "New request", "GraphQL request", "WebSocket request", "New folder", "Find and replace…", "Rename", "Duplicate", "Move…", "Sort by name", "Delete…"]);
    expect(folder.actions![6]!.prompt!.validate!(" ")).toBe("Type a name");
    await folder.actions![6]!.run({ value: "Checkout", updateProfile: async () => undefined, openTab: () => undefined, notify: () => undefined });
    expect(calls.at(-1)).toEqual(["save", expect.objectContaining({ request: expect.objectContaining({ id: "f1", name: "Checkout" }), etag: "e1" })]);
    expect(folder.actions!.at(-1)!.confirm?.title).toBe("Delete Checkout flow?");
    await folder.actions!.at(-1)!.run({ value: "", updateProfile: async () => undefined, openTab: () => undefined, notify: () => undefined });
    expect(calls.at(-1)).toEqual(["delete", { connId: "c1", ids: ["f1"] }]);
  });
});

test("Beautify lays JSON out and changes no value: big numbers, escapes and {{variables}} stay", () => {
  expect(beautify('{"id":12345678901234567890,"a":[1,{{n}},"x\\"{,"],"e":{},"f":[]}')).toBe('{\n  "id": 12345678901234567890,\n  "a": [\n    1,\n    {{n}},\n    "x\\"{,"\n  ],\n  "e": {},\n  "f": []\n}');
  for (const broken of ['{"a": 1', '{"a": "x}', "[1}", '{"a": 1 "b": 2}', "// note\n{}"]) expect(beautify(broken)).toBeNull();
});

describe("auth", () => {
  test("whose credential a send uses, and my own set write-only", async () => {
    const { client, calls } = fakeClient();
    render(<AuthPanel client={client as never} connId="c1" profile={p} env={STAGING} auth={{ kind: "scheme", scheme: "bearerAuth" }} onChange={() => undefined} />);
    await settle(6);
    const source = () => document.querySelector("[data-testid=auth-source]")?.textContent;
    expect(source()).toBe("Sending to staging uses the API's value.");
    // Send is the view's one primary (guidelines §1).
    expect(button("Set my own…")?.getAttribute("data-appearance")).toBe("secondary");
    await click(button("Set my own…"));
    await type(document.querySelector("input[aria-label='Your bearerAuth value for staging']") as HTMLInputElement, "tok_123");
    await click(button("Set"));
    await settle(4);
    expect(calls).toContainEqual(["set", { connId: "c1", field: FIELD, value: "tok_123" }]);
    expect(source()).toBe("Sending to staging uses your own value.");
    expect(await axeViolations(document.body)).toEqual([]);
  });
});

describe("auth that inherits", () => {
  // The document's own `security`, as the server picks the scheme (auth.rs `chosen`): Inherit names it
  // and lets me set my own, whether the endpoint or only the document says it (TSK-270).
  const inheriting = async (operation: unknown, root: unknown) => {
    const { client } = fakeClient();
    const schema = async ({ ref }: { ref: string }) => ({ value: ref === "#/security" ? root : { bearerAuth: { type: "http", scheme: "bearer" } } });
    const fake = { api: { ...client.api, spec: { ...client.api.spec, schema } } };
    render(<AuthPanel client={fake as never} connId="c1" profile={p} env={STAGING} auth={{ kind: "inherit" }} inherited={{ kind: "inherit" }} operation={operation} onChange={() => undefined} />);
    await settle(6);
  };

  test("the endpoint's security names the scheme: Inherit · bearerAuth, whose value is used, and Set my own", async () => {
    await inheriting({ security: [{ bearerAuth: [] }] }, null);
    expect(document.body.textContent).toContain("Inherit · bearerAuth");
    expect(document.querySelector("[data-testid=auth-source]")?.textContent).toBe("Sending to staging uses the API's value.");
    expect(button("Set my own…")).not.toBeNull();
  });

  test("the document's security, when the endpoint has none", async () => {
    await inheriting({}, [{ bearerAuth: [] }]);
    expect(document.body.textContent).toContain("Inherit · bearerAuth");
    expect(button("Set my own…")).not.toBeNull();
  });

  test("no security anywhere: plain Inherit and nothing to set", async () => {
    await inheriting({}, null);
    expect(document.body.textContent).not.toContain("Inherit · bearerAuth");
    expect(document.querySelector("[data-testid=auth-source]")).toBeNull();
  });
});

describe("an extra scheme's parts", () => {
  test("one my-own control per part; the main part decides whose value a send uses", async () => {
    const { client, calls } = fakeClient();
    const set = async (arg: { field: string }) => (calls.push(["set", arg]), { field: arg.field, setAt: 1 });
    const fake = { api: { ...client.api, mine: { secrets: { ...client.api.mine.secrets, set } } } };
    const aws = { ...p, fields: { ...p.fields, extraSchemes: [{ type: "awsSigV4", name: "aws", region: "eu-west-1", service: "execute-api" }] }, storedSecrets: ["environments.staging.schemes.aws.accessKeyId"] };
    render(<AuthPanel client={fake as never} connId="c1" profile={aws} env={STAGING} auth={{ kind: "scheme", scheme: "aws" }} onChange={() => undefined} />);
    await settle(6);
    const source = () => document.querySelector("[data-testid=auth-source]")?.textContent;
    // The API has only the key id: without the secret access key (the main part) nothing is used.
    expect(source()).toBe("Sending to staging sends no credential because neither value is set.");
    expect([...document.querySelectorAll("[data-field]")].map((e) => e.getAttribute("data-field"))).toEqual([
      "environments.staging.schemes.aws.secretAccessKey",
      "environments.staging.schemes.aws.accessKeyId",
      "environments.staging.schemes.aws.sessionToken",
    ]);
    const row = document.querySelector("[data-field='environments.staging.schemes.aws.secretAccessKey']")!;
    // Each part says whether the API's own value stands in for mine.
    expect(row.textContent).toContain("Not set");
    expect(row.textContent).not.toContain("so the API's value is used");
    expect(document.querySelector("[data-field='environments.staging.schemes.aws.accessKeyId']")?.textContent).toContain("Not set, so the API's value is used");
    await click([...row.querySelectorAll("button")].find((b) => b.textContent === "Set my own…")!);
    await type(document.querySelector("input[aria-label='Your aws.secretAccessKey value for staging']") as HTMLInputElement, "s3cr3t");
    await click(button("Set"));
    await settle(4);
    expect(calls).toContainEqual(["set", { connId: "c1", field: "environments.staging.schemes.aws.secretAccessKey", value: "s3cr3t" }]);
    expect(source()).toBe("Sending to staging uses your own value.");
    expect(await axeViolations(document.body)).toEqual([]);
  });
});

describe("a folder's page", () => {
  test("what it holds, and a request added to it", async () => {
    const fake = await loaded();
    const opened: unknown[] = [];
    const props = { profile: p, connId: "c1", client: fake.client, tab: { params: { folder: "f1" } }, note: (e: unknown) => ({ title: String(e) }), openTab: (place: unknown) => opened.push(place) };
    render(<FolderTab {...(props as unknown as Parameters<typeof FolderTab>[0])} />);
    await settle(8);
    expect(byText(/1 request ·/)).not.toBeNull();
    await click(button("Add a request"));
    expect(opened).toEqual([{ kind: "api.request", params: { new: "f1", name: "New request" }, title: "New request" }]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  test("Vietnamese", async () => {
    await useLanguage("vi");
    const fake = await loaded();
    const props = { profile: p, connId: "c1", client: fake.client, tab: { params: { folder: "f1" } }, note: (e: unknown) => ({ title: String(e) }), openTab: () => undefined };
    render(<FolderTab {...(props as unknown as Parameters<typeof FolderTab>[0])} />);
    await settle(8);
    expect(byText("Thêm request")).not.toBeNull();
  });
});
