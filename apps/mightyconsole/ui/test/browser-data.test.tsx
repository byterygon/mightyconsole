// @vitest-environment jsdom
// Two accounts in one browser profile (DOC-25 §3.4.1, TSK-341): neither sees nor overwrites what the
// browser keeps for the other: tab sets, layout, tree, settings and the localStorage entries.
import { IDBFactory } from "fake-indexeddb";
import "fake-indexeddb/auto";
import { openDB } from "idb";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { keepInterval, storedInterval } from "@/app/auto-refresh";
import { forgetOwn, ownKey, readOwn, setBrowserOwner, writeOwn } from "@/app/browser-data";
import { SettingsPage } from "@/app/settings-page";
import { SessionEndedDialog, useSession } from "@/app/session-ui";
import { loadPersisted } from "@/app/store";
import { type Locks, claimWindow, setKey, unheldSets } from "@/app/window-sets";
import { LOCALE_KEY } from "@/i18n/language";
import type { Me } from "@/gen/api";
import { type AppStorage, openStorage } from "@/profiles/storage";
import { createFakeServices } from "./support/fake-services";
import { cleanup, click, render, settle, waitFor } from "./support/render";

const A = "human:account:01A";
const B = "human:oidc:b:c/d";
const open: AppStorage[] = [];
const storageOf = async (principal: string) => {
  const s = await openStorage(principal);
  expect(s.kind).toBe("indexeddb");
  open.push(s);
  return s;
};
const set = (id: string) => ({ version: 4, tabs: [{ id, kind: "nats.streams", tool: "nats", profileId: "p", title: id, params: { sql: `select '${id}'` } }], activeTab: id, savedAt: Date.now(), tool: "nats" });

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  for (const s of open.splice(0)) s.close();
  localStorage.clear();
  setBrowserOwner("human:account:01ADMIN");
});

describe("IndexedDB", () => {
  test("a second account starts empty, keeps its own, and the first finds everything after a reload", async () => {
    const a = await storageOf(A);
    await a.putWorkspace("tabs", set("mine"));
    await a.putWorkspace("layout", { a: 1 });
    await a.putWorkspace("tree", { version: 1, profiles: { p: ["x"] } });
    await a.putSettings({ a: 1 });
    a.close();

    const b = await storageOf(B);
    expect(await b.listWorkspaceKeys()).toEqual([]);
    for (const key of ["tabs", "layout", "tree"] as const) expect(await b.getWorkspace(key)).toBeUndefined();
    expect(await b.getSettings()).toBeUndefined();
    expect((await loadPersisted(b, ["nats"])).tabs).toEqual([]);
    await b.putWorkspace("tabs", set("theirs"));
    await b.putSettings({ b: 1 });
    await b.deleteWorkspace("layout");
    b.close();

    const again = await storageOf(A);
    expect((await loadPersisted(again, ["nats"])).tabs.map((t) => t.id)).toEqual(["mine"]);
    expect(await again.getWorkspace("layout")).toEqual({ a: 1 });
    expect(await again.getSettings()).toEqual({ a: 1 });
    expect((await again.listWorkspaceKeys()).sort()).toEqual(["layout", "tabs", "tree"]);
  });

  test("an account whose id begins like another's does not reach it", async () => {
    const long = await storageOf(`${A}:tabs`);
    await long.putWorkspace("tabs", set("long"));
    expect(await (await storageOf(A)).listWorkspaceKeys()).toEqual([]);
  });

  test("several windows and Reopen: a new window takes over and lists only its own account's sets", async () => {
    const locks = { request: async (_: string, __: unknown, run: (lock: unknown) => unknown) => void run({}), query: async () => ({ held: [], pending: [] }) } as unknown as Locks;
    const claim = (storage: AppStorage, id: string) =>
      claimWindow({ storage, locks, session: { getItem: () => null, setItem: () => {} }, path: "/", name: { get: () => "", clear: () => {} }, now: () => Date.now(), newId: () => id });
    const a = await storageOf(A);
    await a.putWorkspace(setKey("a1"), set("one"));
    await a.putWorkspace(setKey("a2"), set("two"));
    const b = await storageOf(B);
    expect((await claim(b, "b1")).id).toBe("b1");
    expect(await unheldSets({ storage: b, locks, now: Date.now }, "b1")).toEqual([]);
    const { id } = await claim(a, "a3");
    expect(["a1", "a2"]).toContain(id);
    expect((await unheldSets({ storage: a, locks, now: Date.now }, id)).map((s) => s.id)).toEqual([id === "a1" ? "a2" : "a1"]);
  });

  test("what 0.2.0 kept without an account is shown to nobody and stays until somebody forgets", async () => {
    (await storageOf(A)).close();
    const raw = await openDB("mightyconsole");
    await raw.put("workspace", set("old"), "tabs");
    await raw.put("workspace", set("old"), "tabs:w1");
    await raw.put("settings", { old: 1 }, "settings");
    const a = await storageOf(A);
    expect(await a.listWorkspaceKeys()).toEqual([]);
    expect(await a.getWorkspace("tabs")).toBeUndefined();
    expect(await a.getSettings()).toBeUndefined();
    expect((await raw.getAllKeys("workspace")).map(String)).toEqual(["tabs", "tabs:w1"]);
    raw.close();
  });

  test("Forget everything takes the account's data and the unkeyed, not another account's, in every window", async () => {
    const [a, other, b] = [await storageOf(A), await storageOf(A), await storageOf(B)];
    await a.putWorkspace("tabs", set("mine"));
    await a.putSettings({ a: 1 });
    await b.putWorkspace("tabs", set("theirs"));
    await b.putSettings({ b: 1 });
    const raw = await openDB("mightyconsole");
    await raw.put("workspace", set("old"), "tabs");
    await a.forgetEverything();
    // The page's last save, and another window's, write nothing back.
    await expect(a.putWorkspace("tabs", set("late"))).rejects.toThrow();
    await settle(20);
    await expect(other.putWorkspace("tabs", set("late"))).rejects.toThrow();
    // That window can forget too, though its storage is closed.
    await other.forgetEverything();
    expect((await raw.getAllKeys("workspace")).map(String)).toEqual(["@human%3Aoidc%3Ab%3Ac%2Fd:tabs"]);
    expect(await raw.getAllKeys("settings")).toHaveLength(1);
    raw.close();
    expect(await b.getSettings()).toEqual({ b: 1 });
  });

  test("with nobody known nothing is read or written", async () => {
    const s = await openStorage(null);
    expect(s.kind).toBe("memory");
    expect(s.fallbackReason).toMatch(/who is signed in/);
  });
});

describe("localStorage", () => {
  test("each account has its own entry; without one nothing is read or written", () => {
    localStorage.setItem("mightyconsole.refresh.k", "60000");
    setBrowserOwner(A);
    expect(storedInterval("k", 0)).toBe(0);
    keepInterval("k", 5000);
    setBrowserOwner(B);
    expect(storedInterval("k", 0)).toBe(0);
    keepInterval("k", 10_000);
    setBrowserOwner(A);
    expect(storedInterval("k", 0)).toBe(5000);
    setBrowserOwner(null);
    const before = localStorage.length;
    writeOwn("k", "x");
    expect([readOwn("refresh.k"), localStorage.length]).toEqual([null, before]);
  });

  test("forgetting leaves another account's entries and the browser's language", () => {
    localStorage.setItem("mightyconsole.columns.old", "[1]");
    localStorage.setItem(LOCALE_KEY, "vi");
    setBrowserOwner(B);
    writeOwn("columns.x", "[2]");
    setBrowserOwner(A);
    writeOwn("columns.x", "[3]");
    forgetOwn();
    expect(Object.keys(localStorage).sort()).toEqual([LOCALE_KEY, ownKey(B, "columns.x")].sort());
  });
});

describe("another account in an open page", () => {
  test("the page stays the first's: it says so, also on its first answer, and leaves for the start page", async () => {
    const fake = createFakeServices();
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    setBrowserOwner(A);
    fake.server.me = { ...fake.server.me, user: B, displayName: "Bao" };
    let seen: Me | null = null;
    const Page = () => {
      const s = useSession(fake.services.client, "online");
      seen = s.me;
      return <SessionEndedDialog open={false} me={s.me} replacedBy={s.replacedBy} basePath="/mc" waiting={false} onSignInAgain={() => {}} />;
    };
    render(<Page />);
    await waitFor(() => document.querySelector("[data-session-dialog=other-user]") !== null, "the dialog");
    expect(document.body.textContent).toContain("Bao");
    expect(seen).toBeNull();
    await click(document.querySelector<HTMLElement>("[data-session-dialog=other-user] button:not([aria-label])")!);
    await settle(1);
    expect(assign).toHaveBeenCalledWith("/mc/");
    vi.unstubAllGlobals();
  });
});

test("Settings with nobody known: Forget everything is off and says to reload first", async () => {
  setBrowserOwner(null);
  const never = vi.fn(async () => undefined);
  render(
    <SettingsPage
      tab={{ id: "settings", tool: "", profileId: "", kind: "shell.settings", params: { view: "browser" }, title: "Settings", pinned: false }}
      settings={{ scheme: "system", preset: "default", density: "compact", editorFontSize: 13, buffer: 1000, consumeLimit: 100, logBuffer: 1000, jqTimeoutMs: 5000, jqFilterTimeoutMs: 1000 } as never}
      onChange={() => undefined}
      serverAddress="localhost"
      storageKind="memory"
      profileCount={0}
      storageUsed={async () => null}
      onExportAll={() => undefined}
      onImport={() => undefined}
      onForgetEverything={never}
    />,
  );
  await settle(2);
  expect(document.body.textContent).toContain("Reload first");
  await click([...document.querySelectorAll<HTMLElement>("button")].find((b) => b.textContent?.includes("Forget everything in this browser"))!);
  const input = document.querySelector<HTMLInputElement>('input[aria-label="Type FORGET to confirm"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "FORGET");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle(1);
  const button = [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === "Forget everything")!;
  expect(button.disabled || button.getAttribute("aria-disabled") === "true").toBe(true);
});
