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
import { requestsIn } from "@/tools/api/tree";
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
    await click(item(/^Delete$/));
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
    await click(item(/^Delete$/));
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
  expect(folderPaths(ITEMS, "f1")).toEqual([]);
  expect(requestsIn(ITEMS, "f1")).toBe(2);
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
    expect([...document.querySelectorAll("[role=menuitem]")].map((i) => i.textContent?.trim().replace(/\s*(⌘|Ctrl).*$/, ""))).toEqual(["New request", "New folder", "Import…", "API…"]);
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
