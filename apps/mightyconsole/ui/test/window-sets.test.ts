// Tab sets per browser window (DOC-21 §3.2.1, Open question 68 (h) to (k), (u), (v), TSK-194 batch
// 4): a window's id held with a lock, its set kept across a reload, the browser's Duplicate tab
// taking a fresh id with a copy, a new window at / restoring the newest set nobody holds (by its
// lock, so two windows never take the same one), a link starting with its one tab, the app's own
// new window never a copy, the shared set of the versions before migrated once, old sets dropped.
import { describe, expect, test } from "vitest";
import { DEFAULT_SETTINGS, initialState, loadPersisted, reducer } from "@/app/store";
import { SETTINGS_KIND, initialHistory } from "@/app/tab-history";
import type { TabRecord } from "@/tools/types";
import { MemoryStorage } from "@/profiles/storage";
import { FRESH_WINDOW_NAME, type Locks, SET_TTL_MS, WINDOW_ID_KEY, claimWindow, forgetSet, setKey, takeSet, unheldSets } from "@/app/window-sets";

/** Web Locks for several pages of one browser: a page's locks go when it closes. */
function browser() {
  const held = new Map<string, number>();
  let pages = 0;
  return {
    page() {
      const me = ++pages;
      const locks: Locks = {
        // As Web Locks: a blocking request waits (until its signal aborts), and a lock goes when
        // its callback's promise settles; a callback that never settles holds it for the page's life.
        async request(name, options, callback) {
          while (held.has(name)) {
            if (options.ifAvailable) return callback(null);
            if (options.signal?.aborted) throw new DOMException("aborted", "AbortError");
            await new Promise((r) => setTimeout(r, 10));
          }
          held.set(name, me);
          try {
            return await callback({ name });
          } finally {
            if (held.get(name) === me) held.delete(name);
          }
        },
        async query() {
          return { held: [...held.keys()].map((name) => ({ name })) };
        },
      };
      return { locks, close: () => [...held].forEach(([name, page]) => page === me && held.delete(name)) };
    },
  };
}

function session(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
}

let ids = 0;
const env = (storage: MemoryStorage, locks: Locks, s = session(), path = "/", name = "", now = 1000) => {
  let windowName = name;
  return { storage, locks, session: s, path, name: { get: () => windowName, clear: () => void (windowName = "") }, now: () => now, newId: () => `w${++ids}` };
};
const set = (titles: string[], savedAt: number) => ({ version: 4, tabs: titles.map((t) => ({ id: t })), activeTab: titles[0] ?? null, savedAt });

describe("a window's own tab set (Open question 68 (h) to (k), (u), (v))", () => {
  test("a reload keeps its id and set; the browser's Duplicate tab takes a fresh id with a copy", async () => {
    const storage = new MemoryStorage();
    const b = browser();
    const first = b.page();
    const s = session();
    const one = await claimWindow(env(storage, first.locks, s));
    expect(one.how).toBe("fresh");
    expect(s.map.get(WINDOW_ID_KEY)).toBe(one.id);
    await storage.putWorkspace(one.key, set(["a", "b"], 1000));
    // A reload: the page goes, the same sessionStorage comes back.
    first.close();
    const reloaded = await claimWindow(env(storage, b.page().locks, s));
    expect(reloaded).toMatchObject({ id: one.id, how: "reload" });
    // The browser's Duplicate tab copied sessionStorage while the first is still open.
    const copy = await claimWindow(env(storage, b.page().locks, session(Object.fromEntries(s.map)), "/"));
    expect(copy.how).toBe("duplicate");
    expect(copy.id).not.toBe(one.id);
    expect((await storage.getWorkspace<{ tabs: unknown[] }>(copy.key))?.tabs).toEqual([{ id: "a" }, { id: "b" }]);
  });

  test("a new window at / restores the newest set nobody holds; when all are held it starts empty", async () => {
    const storage = new MemoryStorage();
    const b = browser();
    await storage.putWorkspace(setKey("old"), set(["o"], 500));
    await storage.putWorkspace(setKey("new"), set(["n"], 900));
    const one = await claimWindow(env(storage, b.page().locks));
    expect(one).toMatchObject({ id: "new", how: "restored" });
    const two = await claimWindow(env(storage, b.page().locks, session(), "/nats"));
    expect(two).toMatchObject({ id: "old", how: "restored" });
    const three = await claimWindow(env(storage, b.page().locks));
    expect(three.how).toBe("fresh");
    expect(await storage.getWorkspace(three.key)).toBeUndefined();
  });

  test("a set with no tab (or only New tab pages) is never restored: the older set with tabs is, and the empty one goes", async () => {
    const storage = new MemoryStorage();
    await storage.putWorkspace(setKey("full"), set(["f"], 500));
    await storage.putWorkspace(setKey("empty"), set([], 900));
    await storage.putWorkspace(setKey("blank"), { version: 4, tabs: [{ id: "newtab", kind: "shell.newtab" }], activeTab: "newtab", savedAt: 950 });
    const one = await claimWindow(env(storage, browser().page().locks));
    expect(one).toMatchObject({ id: "full", how: "restored" });
    expect(await storage.getWorkspace(setKey("empty"))).toBeUndefined();
    expect(await storage.getWorkspace(setKey("blank"))).toBeUndefined();
  });

  test("a new window whose URL names a place starts with that one tab, even with a set nobody holds", async () => {
    const storage = new MemoryStorage();
    await storage.putWorkspace(setKey("left"), set(["x"], 900));
    const linked = await claimWindow(env(storage, browser().page().locks, session(), "/nats/edge/streams/ORDERS/info"));
    expect(linked.how).toBe("link");
    expect(linked.id).not.toBe("left");
  });

  test("a window the app opened takes a fresh id even with the opener's sessionStorage, and clears its marker", async () => {
    const storage = new MemoryStorage();
    const b = browser();
    const s = session();
    const opener = await claimWindow(env(storage, b.page().locks, s));
    const e = env(storage, b.page().locks, session(Object.fromEntries(s.map)), "/nats/edge/server", FRESH_WINDOW_NAME);
    const opened = await claimWindow(e);
    expect(opened.how).toBe("link");
    expect(opened.id).not.toBe(opener.id);
    expect(e.name.get()).toBe("");
  });

  test("the one set of the versions before becomes a set nobody holds, once, and the next window at / restores it", async () => {
    const storage = new MemoryStorage();
    await storage.putWorkspace("tabs", { version: 4, tabs: [{ id: "legacy" }], activeTab: "legacy" });
    const one = await claimWindow(env(storage, browser().page().locks));
    expect(one.how).toBe("restored");
    expect((await storage.getWorkspace<{ tabs: unknown[] }>(one.key))?.tabs).toEqual([{ id: "legacy" }]);
    expect(await storage.getWorkspace("tabs")).toBeUndefined();
  });

  test("two windows starting at once never take the same set", async () => {
    const storage = new MemoryStorage();
    const b = browser();
    await storage.putWorkspace(setKey("only"), set(["a"], 900));
    const [x, y] = await Promise.all([claimWindow(env(storage, b.page().locks)), claimWindow(env(storage, b.page().locks))]);
    expect([x.how, y.how].sort()).toEqual(["fresh", "restored"]);
    expect(x.id).not.toBe(y.id);
  });

  test("sets nobody used for 30 days go, but never a held one; Restore here and Forget take a set by its lock", async () => {
    const storage = new MemoryStorage();
    const b = browser();
    const now = 2 * SET_TTL_MS;
    const open = b.page();
    void open.locks.request("mightyconsole-window:idle", { ifAvailable: true }, () => new Promise(() => {}));
    await storage.putWorkspace(setKey("idle"), set(["i"], 0));
    await storage.putWorkspace(setKey("stale"), set(["s"], 0));
    await storage.putWorkspace(setKey("recent"), set(["r"], now - 1000));
    await storage.putWorkspace(setKey("other"), set(["t"], now - 2000));
    const me = b.page();
    const env1 = { storage, locks: me.locks, now: () => now };
    expect((await unheldSets(env1)).map((u) => u.id)).toEqual(["recent", "other"]);
    expect(await storage.getWorkspace(setKey("stale"))).toBeUndefined();
    expect(await storage.getWorkspace(setKey("idle"))).toBeDefined();
    expect((await takeSet(env1, "recent"))?.tabs).toEqual([{ id: "r" }]);
    expect(await storage.getWorkspace(setKey("recent"))).toBeUndefined();
    await forgetSet(env1, "other");
    expect(await unheldSets(env1)).toEqual([]);
    // A held set cannot be taken.
    expect(await takeSet(env1, "idle")).toBeNull();
  });
});

describe("a window's set in the store (68 (i), (w))", () => {
  const tab = (id: string, tool = "nats"): TabRecord => {
    const place = { kind: `${tool}.page`, params: { id }, title: id };
    return { id, tool, profileId: "p", ...place, pinned: false, history: initialHistory(place) };
  };

  test("the window's set and its selected tool are read from its own key", async () => {
    const storage = new MemoryStorage();
    await storage.putWorkspace("layout", { tool: "nats" });
    await storage.putWorkspace("tabs", { version: 4, tabs: [tab("shared")], activeTab: "shared" });
    await storage.putWorkspace(setKey("w"), { version: 4, tabs: [tab("mine", "temporal")], activeTab: "mine", tool: "temporal", savedAt: 1 });
    const p = await loadPersisted(storage, ["nats", "temporal"], setKey("w"));
    expect(p.tabs.map((t) => t.id)).toEqual(["mine"]);
    expect(p.layout.tool).toBe("temporal");
    expect(p.tabsKey).toBe(setKey("w"));
  });

  test("Restore here adds a set's tabs at the end, unpinned, with free ids, the first focused", () => {
    let s = initialState({ tabs: [tab("a")], activeTab: "a", layout: { sidebarOpen: true, shellSizes: [25, 75], tool: "nats", navCollapsed: null, pinnedTools: [], closedCategories: [] }, settings: DEFAULT_SETTINGS }, "memory");
    s = reducer(s, { type: "adoptTabs", tabs: [{ ...tab("a"), pinned: true }, tab("b")] });
    expect(s.tabs.map((t) => t.id)).toEqual(["a", "a#2", "b"]);
    expect(s.tabs.every((t) => !t.pinned)).toBe(true);
    expect(s.activeTab).toBe("a#2");
  });

  test("Restore here and Reopen never make a second Settings tab", () => {
    const settings = (id: string): TabRecord => ({ ...tab(id), tool: "", kind: SETTINGS_KIND, params: { view: "appearance" } });
    const base = { tabs: [settings("settings"), tab("a")], activeTab: "a", layout: { sidebarOpen: true, shellSizes: [25, 75], tool: "nats", navCollapsed: null, pinnedTools: [], closedCategories: [] }, settings: DEFAULT_SETTINGS };
    let s = initialState(base, "memory");
    s = reducer(s, { type: "adoptTabs", tabs: [settings("settings")] });
    expect(s.tabs.filter((t) => t.kind === SETTINGS_KIND)).toHaveLength(1);
    s = { ...s, closedTabs: [{ ...settings("settings#2"), closedAt: 1 }] };
    s = reducer(s, { type: "reopenTab", id: "settings#2", step: 0 });
    expect(s.tabs.filter((t) => t.kind === SETTINGS_KIND)).toHaveLength(1);
    expect(s.activeTab).toBe("settings");
  });
});
