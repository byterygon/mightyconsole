// The tree's menus of the API tool (TSK-399; mockup t-new, t-row, t-move, t-delete): only the row's
// own items, Duplicate and its key, Move… with a new folder, Copy as cURL, Delete with Undo, and
// where the first Save of a new request puts it.
import { act, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { type Notice, NoticeContext } from "@/app/page";
import { ConnectionList } from "@/app/sidebar/ConnectionList";
import { NewMenu } from "@/app/sidebar/NewMenu";
import type { ApiItemSummary } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { apiTool } from "@/tools/api";
import { folderPaths } from "@/tools/api/FolderField";
import { RequestTab } from "@/tools/api/RequestTab";
import { apiTreeData, release } from "@/tools/api/state";
import { besideOrder, neighbour, requestsAmong } from "@/tools/api/arrange";
import { axeViolations, byRole, cleanup, click, render, settle, type, waitFor } from "./support/render";

afterEach(() => {
  cleanup();
  release("c1");
});

const STAGING = { id: "staging", name: "staging", baseUrl: "https://payments.example/api" };
const p: ProfileRecord = { id: "01API", tool: "api", version: 1, name: "payments", createdAt: "", updatedAt: "", fields: { environments: [STAGING] }, secrets: {}, extras: {} };
const fit = { match: { state: "notInSpec" }, marks: [] } as unknown as ApiItemSummary["fit"];
const ITEMS: ApiItemSummary[] = [
  { id: "f1", kind: "folder", name: "Checkout", updatedAt: 1, fit },
  { id: "f2", kind: "folder", name: "Refunds", parent: "f1", updatedAt: 1, fit },
  { id: "r1", kind: "request", name: "Pay", parent: "f1", method: "POST", path: "/pay", updatedAt: 1, fit },
  { id: "r2", kind: "request", name: "Give back", parent: "f2", method: "POST", path: "/refund", updatedAt: 1, fit },
];
const REQUEST = { id: "r1", kind: "request", name: "Pay", method: "POST", path: "/pay", params: [], headers: [{ name: "X-Mine", value: "1" }], auth: { kind: "scheme", scheme: "bearer" }, variables: {}, after: [], etag: "e1", createdAt: 1, updatedAt: 1 };

function fakeClient() {
  const calls: [string, unknown][] = [];
  const log = (name: string, out: unknown = {}) => async (arg: unknown) => (calls.push([name, arg]), out);
  const client = {
    api: {
      spec: {
        versions: async () => ({ current: 1, versions: [{ version: 1, fetchedAt: 1, fetchedBy: "x", title: "P", infoVersion: "1", endpoints: 0 }] }),
        index: async () => ({ version: 1, title: "P", infoVersion: "1", openapi: "3.0.3", servers: [], tags: [], endpoints: [], page: 0, pages: 1, total: 0 }),
        schema: async () => ({ value: null }),
      },
      prefs: { get: async () => ({ activeEnvironment: "staging", environmentChosen: true, variables: {}, favourites: [], recent: [], historyBodies: false, seenVersion: 1 }) },
      requests: {
        list: async () => ({ items: ITEMS }),
        get: async () => ({ request: REQUEST, inherited: { auth: { kind: "none" }, headers: [{ name: "X-Team", value: "checkout" }], variables: {} }, fit }),
        save: async (arg: { request: Record<string, unknown> }) => (calls.push(["save", arg.request]), { ...arg.request, id: arg.request["kind"] === "folder" ? "f9" : "r9", etag: "e9", createdAt: 1, updatedAt: 1, findings: [] }),
        delete: log("delete"),
        duplicate: log("duplicate", { id: "r8" }),
        move: log("move"),
        search: async (arg: { query: string }) => (calls.push(["search", arg]), { hits: [{ id: "r2", places: [{ place: "body.text", excerpt: "a cardToken" }] }] }),
      },
      trash: { restore: log("restore") },
    },
  };
  return { client, calls };
}

async function mount() {
  const { client, calls } = fakeClient();
  apiTreeData.load({ profile: p, connId: "c1", client: client as never });
  await settle(8);
  const notices: Notice[] = [];
  const opened: unknown[] = [];
  const none = () => undefined;
  function Harness() {
    const [selected, setSelected] = useState<string | null>(null);
    const [expanded, setExpanded] = useState<Record<string, string[]>>({ "01API": ["p:01API", "p:01API/01API/folders", "p:01API/01API/fd/f1"] });
    return (
      <NoticeContext value={(n) => notices.push(n)}>
        <ConnectionList tool={apiTool} profiles={[p]} recordStates={{}} conns={{ "01API": { status: "connected", connId: "c1" } }} selected={selected} onSelect={setSelected} expanded={expanded} onExpandedChange={(id, ids) => setExpanded((e) => ({ ...e, [id]: ids }))} onConnect={async () => true} onDisconnect={none} onOpenResource={(_id, n) => opened.push(n.open)} onAdd={none} onImport={none} onEdit={none} onDuplicate={none} onExport={none} onDelete={none} onUpdateProfile={async () => undefined} />
      </NoticeContext>
    );
  }
  render(<Harness />);
  await settle(4);
  return { calls, notices, opened };
}
const row = (name: string) => [...document.querySelectorAll<HTMLElement>("[role=treeitem]")].find((r) => r.textContent?.includes(name))!;
const menu = async (name: string) => {
  await act(async () => void (row(name).querySelector("span") ?? row(name)).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
  await settle(3);
  return [...document.querySelectorAll("[role=menuitem]")].map((i) => i.textContent?.trim() ?? "");
};
const item = (name: RegExp) => [...document.querySelectorAll("[role=menuitem]")].find((i) => name.test(i.textContent?.trim() ?? "")) ?? null;
const inDialog = (name: string) => [...document.querySelectorAll("[role=dialog] button, [role=alertdialog] button")].find((b) => b.textContent?.trim() === name) ?? null;

describe("a row's menu", () => {
  test("a request's own items only: one Duplicate, one Delete, never the connection's", async () => {
    await mount();
    const items = await menu("Pay");
    expect(items.filter((i) => /^Duplicate/.test(i))).toHaveLength(1);
    expect(items.filter((i) => /^Delete/.test(i))).toHaveLength(1);
    expect(items.some((i) => /Disconnect|Export|Copy id/i.test(i))).toBe(false);
    expect(items.slice(-6).map((i) => i.replace(/\s*(⌘|Ctrl).*$/, ""))).toEqual(["Rename", "Duplicate", "Move…", "Add to favourites", "Copy as cURL", "Delete"]);
  });

  test("Delete a request: no question, a notice with Undo that brings it back", async () => {
    const { calls, notices } = await mount();
    await menu("Pay");
    await click(item(/^Delete…?$/));
    await settle(6);
    expect(calls).toEqual([["delete", { connId: "c1", ids: ["r1"] }]]);
    expect([notices[0]!.title, notices[0]!.action!.label]).toEqual(["Pay deleted", "Undo"]);
    act(() => notices[0]!.action!.onClick());
    await settle(4);
    expect(calls.at(-1)).toEqual(["restore", { connId: "c1", ids: ["r1"] }]);
  });

  test("Delete a folder asks, and says how many requests go with it", async () => {
    const { calls } = await mount();
    await menu("Checkout");
    await click(item(/^Delete…?$/));
    await waitFor(() => inDialog("Delete") !== null, "the question");
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Requests in it: 2.");
    expect(calls).toEqual([]);
    await click(inDialog("Delete"));
    await settle(6);
    expect(calls).toEqual([["delete", { connId: "c1", ids: ["f1"] }]]);
  });

  test("Mod+D duplicates the selected row and opens the copy", async () => {
    const { calls, opened } = await mount();
    await click(row("Pay"));
    opened.length = 0;
    const mac = /mac/i.test(navigator.platform);
    const key = new KeyboardEvent("keydown", { key: "d", code: "KeyD", bubbles: true, cancelable: true, ctrlKey: !mac, metaKey: mac });
    await act(async () => void document.querySelector("[role=tree]")!.dispatchEvent(key));
    await settle(6);
    // The browser's own Ctrl+D (a bookmark) must not run too.
    expect(key.defaultPrevented).toBe(true);
    expect(calls).toEqual([["duplicate", { connId: "c1", id: "r1", name: "Pay (copy)" }]]);
    expect(opened).toEqual([{ kind: "api.request", params: { request: "r8", name: "Pay (copy)" }, title: "Pay (copy)" }]);
  });

  test("Copy as cURL has the folder's headers and never a credential", async () => {
    const written = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: written } });
    const { notices } = await mount();
    await menu("Pay");
    await click(item(/^Copy as cURL$/));
    await settle(6);
    const curl = written.mock.calls[0]![0];
    expect(curl).toContain("https://payments.example/api/pay");
    expect(curl).toContain("X-Team: checkout");
    expect(curl).toContain("Bearer <token>");
    expect(notices[0]!.title).toBe("Pay copied as cURL");
  });

  test("Move… starts at its folder and may make a new one", async () => {
    const { calls } = await mount();
    await menu("Pay");
    await click(item(/^Move…$/));
    await waitFor(() => inDialog("Move") !== null, "the dialog");
    expect((inDialog("Move") as HTMLButtonElement).disabled).toBe(true);
    expect(await axeViolations(document.body)).toEqual([]);
    await click(document.querySelector("[role=dialog] [role=combobox]"));
    await settle(4);
    await click(byRole("option", "New folder…"));
    await settle(4);
    expect((inDialog("Move") as HTMLButtonElement).disabled).toBe(true);
    await type(document.querySelector<HTMLInputElement>("[role=dialog] input:not([aria-hidden])")!, " Later ");
    await click(inDialog("Move"));
    await settle(8);
    expect(calls.map(([n]) => n)).toEqual(["save", "move"]);
    expect(calls[0]![1]).toMatchObject({ kind: "folder", name: "Later" });
    expect(calls[1]![1]).toEqual({ connId: "c1", ids: ["r1"], parent: "f9" });
    expect(document.querySelector("[role=dialog]")).toBeNull();
  });
});

test("a folder cannot be moved into itself or what it holds; its requests are counted at every level", () => {
  expect(folderPaths(ITEMS).map((f) => f.path)).toEqual(["Checkout", "Checkout / Refunds"]);
  expect(folderPaths(ITEMS, ["f1"])).toEqual([]);
  expect(requestsAmong(ITEMS, ["f1", "f2"])).toBe(2);
});

describe("New", () => {
  async function openMenu() {
    const { client } = fakeClient();
    apiTreeData.load({ profile: p, connId: "c1", client: client as never });
    await settle(8);
    const opened: unknown[] = [];
    const added = vi.fn();
    render(<NewMenu tool={apiTool} target={{ profile: p, connId: "c1" }} onAdd={added} addRefusal={null} onOpenResource={(_id, n) => opened.push(n.open)} onUpdateProfile={async () => undefined} />);
    await click(byRole("button", "New"));
    await waitFor(() => item(/^New request$/) !== null, "the menu");
    return { opened, added };
  }

  test("names the API its things go into; a request needs no folder", async () => {
    const { opened } = await openMenu();
    expect(document.querySelector("[role=menu]")?.textContent).toContain("New in payments");
    expect([...document.querySelectorAll("[role=menuitem]")].map((i) => i.textContent?.trim().replace(/\s*(⌘|Ctrl).*$/, ""))).toEqual(["New request", "GraphQL request", "WebSocket request", "New folder", "Import a WSDL…", "Import…", "API…"]);
    await click(item(/^New request$/));
    await settle(2);
    expect(opened).toEqual([{ kind: "api.request", params: { new: "", name: "New request" }, title: "New request" }]);
  });

  test("API… adds a connection", async () => {
    const { added } = await openMenu();
    await click(item(/^API…/));
    expect(added).toHaveBeenCalledTimes(1);
  });
});

test("the first Save of a new request asks for its name and folder, and the request keeps them", async () => {
  const { client, calls } = fakeClient();
  apiTreeData.load({ profile: p, connId: "c1", client: client as never });
  await settle(8);
  const props = { profile: p, connId: "c1", client, tab: { params: { new: "" } }, note: (e: unknown) => ({ title: String(e) }), navigate: () => undefined };
  render(<RequestTab {...(props as unknown as Parameters<typeof RequestTab>[0])} />);
  await settle(8);
  await click(byRole("button", "Save"));
  await waitFor(() => inDialog("Save") !== null, "the dialog");
  expect(calls).toEqual([]);
  await type(document.querySelector<HTMLInputElement>("[role=dialog] input")!, "Ping");
  await click(document.querySelector("[role=dialog] [role=combobox]"));
  await settle(4);
  await click(byRole("option", "Checkout / Refunds"));
  await settle(2);
  await click(inDialog("Save"));
  await settle(8);
  expect(calls).toEqual([["save", expect.objectContaining({ kind: "request", name: "Ping", parent: "f2" })]]);
  expect(document.querySelector("[role=dialog]")).toBeNull();
});

describe("several rows at once (mockup t-multi)", () => {
  const press = (name: string, init: MouseEventInit = {}) => act(async () => void row(name).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init })));
  const key = (k: string, init: KeyboardEventInit = {}) => act(async () => void document.querySelector("[role=tree]")!.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true, ...init })));
  const ticked = () => [...document.querySelectorAll("[role=treeitem][aria-checked=true]")].map((r) => r.getAttribute("data-node")!.split("/").at(-1));

  test("a click opens until choosing starts; then it ticks, Shift takes the run, Escape ends it", async () => {
    const { opened } = await mount();
    await press("Pay");
    expect(opened).toHaveLength(1);
    expect(document.querySelector("[aria-checked]")).toBeNull();
    await key(" ");
    expect(ticked()).toEqual(["r1"]);
    expect(document.querySelector("[role=toolbar]")?.textContent).toContain("1 selected");
    expect(document.querySelector("input")).toBeNull();
    // Refunds and Pay stand next to each other under Checkout.
    await press("Refunds", { shiftKey: true });
    expect(new Set(ticked())).toEqual(new Set(["r1", "f2"]));
    await press("Pay");
    expect(ticked()).toEqual(["f2"]);
    expect(opened).toHaveLength(1);
    expect(await axeViolations(document.body)).toEqual([]);
    await key("Escape");
    expect(document.querySelector("[aria-checked]")).toBeNull();
  });

  test("Delete asks with the number of requests, one inside a chosen folder goes with it, and Undo restores", async () => {
    const { calls, notices } = await mount();
    await press("Pay");
    await key(" ");
    await press("Checkout");
    await click([...document.querySelectorAll("[role=toolbar] button")].find((b) => b.getAttribute("aria-label") === "Delete…")!);
    await settle(3);
    expect(document.querySelector("[role=alertdialog]")?.textContent).toContain("Requests among them: 2");
    await click(inDialog("Delete"));
    await waitFor(() => calls.some(([n]) => n === "delete"), "the answer");
    expect(calls.find(([n]) => n === "delete")![1]).toMatchObject({ ids: ["f1"] });
    await waitFor(() => notices.length > 0, "the answer");
    await act(async () => notices[0]!.action!.onClick());
    expect(calls.find(([n]) => n === "restore")![1]).toMatchObject({ ids: ["f1"] });
  });
});

describe("the order by hand", () => {
  const ctx = { profile: p, connId: "c1" };
  const at = (item: string, id = item) => ({ id, label: "", item });
  test("a row lands among its own kind, in a folder, never in itself", async () => {
    await mount();
    const { dropAt } = apiTool.arrange!;
    expect(dropAt(ctx, ["r2"], at("r1"), 0.2)).toBe("before");
    expect(dropAt(ctx, ["r2"], at("r1"), 0.8)).toBe("after");
    expect(dropAt(ctx, ["r2"], at("f1"), 0.1)).toBe("into");
    expect(dropAt(ctx, ["f2"], at("f1"), 0.1)).toBe("before");
    expect(dropAt(ctx, ["f2"], at("r1"), 0.1)).toBeNull();
    expect(dropAt(ctx, ["f1"], at("f2"), 0.5)).toBeNull();
    expect(dropAt(ctx, ["f1"], at("r2"), 0.5)).toBeNull();
    expect(dropAt(ctx, ["r1"], { id: "01API/folders", label: "" }, 0.5)).toBe("into");
    expect(dropAt(ctx, ["r1"], { id: "01API/t/users", label: "" }, 0.5)).toBeNull();
  });
  test("the new order holds the whole folder; a request under an endpoint has no order", () => {
    const list = ["a", "b", "c", "d"].map((id): ApiItemSummary => ({ id, kind: "request", name: id, parent: "f1", updatedAt: 1, fit }));
    expect(besideOrder(list, ["a", "d"], list[1]!, "after")).toEqual(["b", "a", "d", "c"]);
    expect(besideOrder(list, ["d"], list[0]!, "before")).toEqual(["d", "a", "b", "c"]);
    expect(neighbour(list, list[1]!, -1)?.id).toBe("a");
    expect(neighbour(list, list[3]!, 1)).toBeUndefined();
    const { parent: _p, ...loose } = list[0]!;
    expect(neighbour([{ ...loose, endpoint: "GET /a" }, { ...loose, id: "z", endpoint: "GET /a" }], { ...loose, endpoint: "GET /a" }, 1)).toBeUndefined();
  });
});

test("the search asks the server for what the rows do not show, and says where it was", async () => {
  const { calls } = await mount();
  await type(document.querySelector<HTMLInputElement>("[data-slot=search-input] input, input")!, "cardToken");
  await waitFor(() => calls.some(([n]) => n === "search"), "the answer");
  await waitFor(() => row("Give back") !== undefined, "the answer");
  expect(row("Give back").textContent).toContain("Body");
  expect(row("Pay")).toBeUndefined();
});
