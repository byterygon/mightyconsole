// Browser-style tabs, batch 1 (DOC-21 §3.2.1, TSK-194): one flat strip without groups or preview
// tabs, each tab with its tool's mark; a plain click in the tree is a step in the tab one is in,
// whatever tool or profile it showed (Open question 68 (e)); Ctrl or Cmd + click opens a new tab,
// never merged, right of the focused one; a tab holding a draft asks before a step leaves it; the
// tabs document version 4 reads versions 1 to 3 without losing a tab.
import { createMemoryHistory } from "@tanstack/react-router";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { NewTabPage } from "@/app/new-tab";
import { App } from "@/app/App";
import { ServicesContext } from "@/app/client";
import { useKeepTab } from "@/app/leave-guard";
import { LinkButton } from "@/app/page";
import { DEFAULT_SETTINGS, type Layout, type State, StoreProvider, TABS_VERSION, inGroupOrder, initialState, loadPersisted, reducer } from "@/app/store";
import { initialHistory } from "@/app/tab-history";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { echoTool } from "@/tools/echo";
import type { TabProps, TabRecord, ToolModule } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { act, axeViolations, byRole, byText, cleanup, click, key, render, settle, tabName, type, waitFor } from "./support/render";

afterEach(() => cleanup());

const LAYOUT: Layout = { sidebarOpen: true, shellSizes: [25, 75], tool: "nats", navCollapsed: null, pinnedTools: [], closedCategories: [] };

function tab(id: string, tool = "nats", profileId = "p"): TabRecord {
  const place = { kind: `${tool}.page`, params: { id }, title: id };
  return { id, tool, profileId, ...place, pinned: false, history: initialHistory(place) };
}
const stateOf = (tabs: TabRecord[], active = tabs[0]?.id ?? null): State => initialState({ tabs, activeTab: active, layout: LAYOUT, settings: DEFAULT_SETTINGS }, "memory");
const ids = (s: State) => s.tabs.map((t) => t.id);

describe("the store's flat strip (DOC-21 §3.2.1)", () => {
  test("a new tab opens right of the focused one; a tab showing the place is focused unless merge is off", () => {
    let s = stateOf([tab("a"), tab("b", "temporal"), tab("c")], "a");
    s = reducer(s, { type: "openTab", tab: tab("d") });
    expect(ids(s)).toEqual(["a", "d", "b", "c"]);
    expect(s.activeTab).toBe("d");
    s = reducer(s, { type: "activateTab", id: "c" });
    s = reducer(s, { type: "openTab", tab: tab("a") });
    expect(s.activeTab).toBe("a");
    expect(ids(s)).toEqual(["a", "d", "b", "c"]);
    // Open in new tab: never merged (Open question 68 (f)), in the background here.
    s = reducer(s, { type: "openTab", tab: tab("a"), merge: false, background: true });
    expect(ids(s)).toEqual(["a", "a#2", "d", "b", "c"]);
    expect(s.activeTab).toBe("a");
  });

  test("a tab moves anywhere, across tools; closing the focused tab focuses its right neighbour, else its left", () => {
    let s = stateOf([tab("a"), tab("b", "temporal"), tab("c")], "b");
    s = reducer(s, { type: "moveTab", id: "c", index: 0 });
    expect(ids(s)).toEqual(["c", "a", "b"]);
    s = reducer(s, { type: "closeTab", id: "b" });
    expect(s.activeTab).toBe("a");
    s = reducer(s, { type: "closeTab", id: "a" });
    expect(s.activeTab).toBe("c");
  });

  test("a step may cross tools and profiles; Back returns; the old screen's live state goes", () => {
    let s = stateOf([tab("a")], "a");
    s = reducer(s, { type: "live", id: "a", live: { status: "live" } });
    s = reducer(s, { type: "navigateTab", id: "a", place: { tool: "temporal", profileId: "q", kind: "temporal.page", params: { id: "w" }, title: "w" } });
    const t = s.tabs[0]!;
    expect([t.tool, t.profileId, t.kind, t.title]).toEqual(["temporal", "q", "temporal.page", "w"]);
    expect(s.live["a"]).toBeUndefined();
    s = reducer(s, { type: "tabGo", id: "a", delta: -1 });
    expect([s.tabs[0]!.tool, s.tabs[0]!.profileId, s.tabs[0]!.title]).toEqual(["nats", "p", "a"]);
    // A step without a tool or profile stays on the tab's own.
    s = reducer(s, { type: "navigateTab", id: "a", place: { kind: "nats.page", params: { id: "b" }, title: "b" } });
    expect(s.tabs[0]!.history.entries.map((e) => `${e.tool}/${e.profileId}/${e.title}`)).toEqual(["nats/p/a", "nats/p/b"]);
  });

  test("a profile moved to the server takes its steps along, in open and closed tabs", () => {
    let s = stateOf([tab("a"), tab("b")], "a");
    s = reducer(s, { type: "navigateTab", id: "b", place: { tool: "nats", profileId: "old", kind: "nats.page", params: { id: "x" }, title: "x" } });
    s = reducer(s, { type: "tabGo", id: "b", delta: -1 });
    s = reducer(s, { type: "remapProfile", from: "old", to: "new" });
    expect(s.tabs[1]!.history.entries.map((e) => e.profileId)).toEqual(["p", "new"]);
  });
});

describe("the tab menu's actions (TSK-194 batch 3, Open question 68 (a), (g), (o), (y))", () => {
  const pin = (t: TabRecord): TabRecord => ({ ...t, pinned: true });

  test("Duplicate copies the tab with its history right of it, focused and never pinned", () => {
    let s = stateOf([pin(tab("p")), tab("a"), tab("b")], "b");
    s = reducer(s, { type: "navigateTab", id: "a", place: { kind: "nats.page", params: { id: "a2" }, title: "a2" } });
    s = reducer(s, { type: "duplicateTab", id: "a" });
    expect(ids(s)).toEqual(["p", "a", "a#2", "b"]);
    expect(s.activeTab).toBe("a#2");
    const copy = s.tabs[2]!;
    expect(copy.history).toEqual(s.tabs[1]!.history);
    expect(copy.title).toBe("a2");
    // A pinned tab's copy is not pinned and goes after the pinned ones.
    s = reducer(s, { type: "duplicateTab", id: "p" });
    expect(ids(s)).toEqual(["p", "p#2", "a", "a#2", "b"]);
    expect(s.tabs[1]!.pinned).toBe(false);
  });

  test("pinned tabs lead the strip: pinning moves a tab to the end of them, unpinning to the start of the others; moves keep each in its block", () => {
    let s = stateOf([tab("a"), tab("b"), tab("c")], "a");
    s = reducer(s, { type: "pinTab", id: "c", pinned: true });
    s = reducer(s, { type: "pinTab", id: "b", pinned: true });
    expect(ids(s)).toEqual(["c", "b", "a"]);
    s = reducer(s, { type: "moveTab", id: "a", index: 0 });
    expect(ids(s)).toEqual(["c", "b", "a"]);
    s = reducer(s, { type: "moveTab", id: "c", index: 5 });
    expect(ids(s)).toEqual(["b", "c", "a"]);
    s = reducer(s, { type: "pinTab", id: "b", pinned: false });
    expect(ids(s)).toEqual(["c", "b", "a"]);
    expect(s.tabs.map((t) => t.pinned)).toEqual([true, false, false]);
    // A new tab opens after the pinned ones even when a pinned tab is focused.
    s = reducer(s, { type: "activateTab", id: "c" });
    s = reducer(s, { type: "openTab", tab: tab("d"), merge: false });
    expect(ids(s)).toEqual(["c", "d", "b", "a"]);
  });

  test("Reopen closed tab puts it back where it was", () => {
    let s = stateOf([tab("a"), tab("b"), tab("c")], "a");
    s = reducer(s, { type: "closeTab", id: "b" });
    expect(ids(s)).toEqual(["a", "c"]);
    s = reducer(s, { type: "reopenTab", id: "b", step: 0 });
    expect(ids(s)).toEqual(["a", "b", "c"]);
    expect(s.activeTab).toBe("b");
  });

  test("a New tab or a copy never takes a closed tab's id, so Reopen closed tab always works", () => {
    let s = stateOf([tab("a")], "a");
    s = reducer(s, { type: "newTab", title: "New tab" });
    const first = s.activeTab!;
    s = reducer(s, { type: "closeTab", id: first });
    s = reducer(s, { type: "newTab", title: "New tab" });
    expect(s.activeTab).not.toBe(first);
    s = reducer(s, { type: "reopenTab", id: first, step: 0 });
    expect(ids(s)).toContain(first);
    s = reducer(s, { type: "duplicateTab", id: "a" });
    const copy = s.activeTab!;
    s = reducer(s, { type: "closeTab", id: copy });
    s = reducer(s, { type: "duplicateTab", id: "a" });
    expect(s.activeTab).not.toBe(copy);
    s = reducer(s, { type: "reopenTab", id: copy, step: 0 });
    expect(ids(s)).toContain(copy);
  });

  test("a profile moved to the server keeps a tab and its copy apart", () => {
    let s = stateOf([tab("a", "nats", "old")], "a");
    s = reducer(s, { type: "duplicateTab", id: "a" });
    s = reducer(s, { type: "remapProfile", from: "old", to: "new" });
    expect(new Set(ids(s)).size).toBe(2);
    expect(s.tabs.every((t) => t.profileId === "new")).toBe(true);
    expect(ids(s)).toContain(s.activeTab);
  });

  test("Reload counts up and drops the tab's live state", () => {
    let s = stateOf([tab("a")], "a");
    s = reducer(s, { type: "live", id: "a", live: { status: "live" } });
    s = reducer(s, { type: "reloadTab", id: "a" });
    s = reducer(s, { type: "reloadTab", id: "a" });
    expect(s.reloads["a"]).toBe(2);
    expect(s.live["a"]).toBeUndefined();
  });
});

describe("the tabs document, version 4 (Open question 68 (r))", () => {
  test("version 3 flattens in the order it showed: groups in their order, each tool's tabs in theirs; previews become normal tabs", async () => {
    const storage = new MemoryStorage();
    await storage.putWorkspace("tabs", {
      version: 3,
      tabs: [tab("n1", "nats"), { ...tab("t1", "temporal"), preview: true }, tab("n2", "nats"), tab("t2", "temporal")],
      activeTab: "t1",
      groups: ["gone", "temporal", "nats"],
      lastActive: { nats: "n2" },
    });
    const p = await loadPersisted(storage, ["nats", "temporal"]);
    expect(p.tabs.map((t) => t.id)).toEqual(["t1", "t2", "n1", "n2"]);
    expect(p.tabs.some((t) => "preview" in t)).toBe(false);
    expect(p.activeTab).toBe("t1");
    expect(p).not.toHaveProperty("groups");
    // Every step names its tool and profile.
    expect(p.tabs.every((t) => t.history.entries.every((e) => e.tool === t.tool && e.profileId === t.profileId))).toBe(true);
    expect(TABS_VERSION).toBe(4);
  });

  test("versions 2 and 4 keep their order; no tab is lost", async () => {
    const storage = new MemoryStorage();
    await storage.putWorkspace("tabs", { version: 2, tabs: [tab("n1"), tab("t1", "temporal"), tab("n2")], activeTab: "n2" });
    expect((await loadPersisted(storage, ["nats", "temporal"])).tabs.map((t) => t.id)).toEqual(["n1", "t1", "n2"]);
    await storage.putWorkspace("tabs", { version: 4, tabs: [tab("t1", "temporal"), tab("n1")], activeTab: "n1" });
    expect((await loadPersisted(storage, ["nats", "temporal"])).tabs.map((t) => t.id)).toEqual(["t1", "n1"]);
  });

  test("inGroupOrder puts a tool the groups do not name last", () => {
    expect(inGroupOrder([tab("a", "x"), tab("b", "y"), tab("c", "x")], ["y"]).map((t) => t.id)).toEqual(["b", "a", "c"]);
  });
});

// --- In the shell ----------------------------------------------------------------------------------

/** A page whose button starts a draft (useKeepTab with "draft"), as a Composer with typed text does. */
let mounts = 0;
function PageTab({ tab: t, go }: TabProps) {
  const [draft, setDraft] = useState(false);
  const [mount] = useState(() => ++mounts);
  useKeepTab(draft, "draft");
  const third = { kind: "walk.page", params: { n: "2" }, title: "Third page" };
  return (
    <div>
      <p>On {t.title}</p>
      <p data-testid="mount">{mount}</p>
      <LinkButton place={third} onOpen={(e) => go?.(third, e)}>
        To the third page
      </LinkButton>
      <button type="button" onClick={() => setDraft(true)}>
        Start a draft
      </button>
    </div>
  );
}

const walkTool: ToolModule = {
  ...echoTool,
  id: "walk",
  label: "Walk",
  order: 1,
  sidebarTree: ({ profile: p }) =>
    ["First", "Second", "Third"].map((name, i) => ({ id: `${p.id}/${i}`, label: `${name} page`, open: { kind: "walk.page", params: { n: String(i) }, title: `${name} page` } })),
  tabKinds: { "walk.page": { title: (p) => `Page ${String(p["n"])}`, Component: PageTab } },
};
const tools = [walkTool, echoTool];

function profile(tool = "walk"): ProfileRecord {
  return { id: `01P${tool.toUpperCase()}`, tool, version: 1, name: "lab", createdAt: "2026-11-23T10:00:00.000Z", updatedAt: "2026-11-23T10:00:00.000Z", fields: { greeting: "" }, secrets: {}, extras: {} };
}

async function mount(fake: ReturnType<typeof createFakeServices>) {
  const persisted = await loadPersisted(fake.storage, tools.map((t) => t.id));
  const view = render(
    <ServicesContext.Provider value={fake.services}>
      <StoreProvider persisted={persisted} storage={fake.storage} saveDelayMs={0}>
        <App tools={tools} history={createMemoryHistory({ initialEntries: ["/"] })} />
      </StoreProvider>
    </ServicesContext.Provider>,
  );
  await waitFor(() => fake.server.calls.some((c) => c.procedure === "app.events"), "the events subscription");
  return view;
}

const treeItem = (label: string) => Array.from(document.querySelectorAll<HTMLElement>("[role=treeitem]")).find((el) => el.textContent?.includes(label)) ?? null;
const stripTabs = () => Array.from(document.querySelectorAll<HTMLElement>('[role="tablist"][aria-label="Tabs"] [role="tab"]')).map((t) => tabName(t).replace(/\s+/g, " ").trim());
const selectedTab = () => document.querySelector<HTMLElement>('[role="tablist"][aria-label="Tabs"] [role="tab"][aria-selected="true"]');
const dblclick = async (el: Element) => {
  await act(async () => void el.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })));
  await settle(2);
};
const modClick = async (el: Element, init: MouseEventInit) => {
  await act(async () => void el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init })));
  await settle(2);
};

async function connected() {
  const fake = createFakeServices();
  await fake.storage.putProfile(profile());
  const view = await mount(fake);
  await waitFor(() => treeItem("lab") !== null, "the profile");
  await dblclick(treeItem("lab")!);
  await waitFor(() => treeItem("First page") !== null, "the resource tree");
  return { fake, view };
}

describe("tabs in the shell (DOC-21 §3.2.1)", () => {
  test("a tree click is a step in the tab one is in; Back returns; no preview, no italics", async () => {
    const { view } = await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    await click(treeItem("Second page"));
    await waitFor(() => stripTabs().join() === "Second page", "the same tab, a step on");
    expect(document.querySelector("[data-preview], .italic, [data-testid=preview-note]")).toBeNull();
    // Each tab carries its tool's mark.
    expect(selectedTab()?.querySelector("svg")).not.toBeNull();
    expect(await axeViolations(view.container)).toEqual([]);
    await click(byRole("button", /^Back/));
    await waitFor(() => stripTabs().join() === "First page", "Back in the tab");
  });

  test("Ctrl or Cmd + click opens a new tab right of the focused one, in the background; with Shift in front", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    await modClick(treeItem("Second page")!, { ctrlKey: true });
    await waitFor(() => stripTabs().join() === "First page,Second page", "a second tab");
    expect(tabName(selectedTab()!)).toContain("First page");
    await modClick(treeItem("First page")!, { metaKey: true, shiftKey: true });
    // Never merged with the tab already showing it; right of the focused tab, and focused.
    await waitFor(() => stripTabs().join() === "First page,First page,Second page", "a third tab");
    expect(Array.from(document.querySelectorAll('[role="tablist"][aria-label="Tabs"] [role="tab"]')).indexOf(selectedTab()!)).toBe(1);
  });

  test("a tab holding a draft asks before a tree click moves it on", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    await click(byRole("button", "Start a draft"));
    await click(treeItem("Second page"));
    await waitFor(() => byRole("alertdialog") !== null || byRole("dialog") !== null, "Discard changes?");
    expect(stripTabs().join()).toBe("First page");
    await click(byRole("button", /Discard/));
    await waitFor(() => stripTabs().join() === "Second page", "moved on after Discard");
  });

  test("the strip is saved as version 4 and comes back in its order", async () => {
    const { fake } = await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    await modClick(treeItem("Third page")!, { ctrlKey: true });
    await waitFor(() => stripTabs().join() === "First page,Third page", "two tabs");
    await settle(4);
    const saved = await fake.storage.getWorkspace<{ version: number; tabs: TabRecord[]; groups?: unknown }>("tabs");
    expect(saved?.version).toBe(4);
    expect(saved).not.toHaveProperty("groups");
    expect(saved!.tabs.map((t) => t.title)).toEqual(["First page", "Third page"]);
  });

  test("a tab's menu closes the others and those to the right", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    await modClick(treeItem("Second page")!, { ctrlKey: true });
    await modClick(treeItem("Third page")!, { ctrlKey: true });
    await waitFor(() => stripTabs().length === 3, "three tabs");
    await act(async () => void byRole("tab", /Third page/)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
    await settle(2);
    expect(byRole("menuitem", /Close group|Keep open/)).toBeNull();
    await click(byRole("menuitem", "Close tabs to the right")!);
    await waitFor(() => stripTabs().join() === "First page,Third page", "Second page closed");
  });
});

describe("opening a place the same way everywhere (TSK-194 batch 2, Open question 68 (l), (m))", () => {
  test("in the tree, Ctrl or Cmd + Enter opens a new tab behind; plain Enter a step here", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    const tree = byRole("tree")!;
    const moveTo = async (label: string) => {
      for (let i = 0; i < 6 && document.getElementById(tree.getAttribute("aria-activedescendant") ?? "")?.textContent?.includes(label) !== true; i++) await key("ArrowDown", {}, tree);
    };
    await moveTo("Second page");
    await key("Enter", { ctrlKey: true }, tree);
    await waitFor(() => stripTabs().join() === "First page,Second page", "a new tab behind");
    expect(tabName(selectedTab()!)).toContain("First page");
    await moveTo("Third page");
    await key("Enter", {}, tree);
    await waitFor(() => stripTabs().join() === "Third page,Second page", "a step in the focused tab");
  });

  test("a node's Open in new tab button opens behind, with Shift in front; it neither selects the node nor steps", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    const button = byRole("button", "Open Third page in new tab", treeItem("Third page")!)!;
    expect(button.getAttribute("tabindex")).toBe("-1");
    await modClick(button, {});
    await waitFor(() => stripTabs().join() === "First page,Third page", "a tab behind");
    expect(tabName(selectedTab()!)).toContain("First page");
    expect(treeItem("Third page")!.getAttribute("aria-selected")).toBe("false");
    await modClick(byRole("button", "Open Second page in new tab", treeItem("Second page")!)!, { shiftKey: true });
    await waitFor(() => tabName(selectedTab()!).includes("Second page"), "a tab in front");
    expect(stripTabs()).toEqual(["First page", "Second page", "Third page"]);
  });

  test("a link to a place is an <a href>; Ctrl or Cmd + Enter on it is not the tab's primary action; Ctrl + click opens it behind", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    const link = byRole("link", "To the third page")!;
    expect(link.tagName).toBe("A");
    expect(link.getAttribute("role")).toBeNull();
    // The test tool has no routes of its own: its places link to the tool.
    expect(link.getAttribute("href")).toBe("/walk");
    link.focus();
    let keydown!: KeyboardEvent;
    await act(async () => {
      keydown = new KeyboardEvent("keydown", { key: "Enter", code: "Enter", ctrlKey: true, bubbles: true, cancelable: true });
      link.dispatchEvent(keydown);
    });
    // The browser turns that Enter into a click on the link; the shell leaves it alone.
    expect(keydown.defaultPrevented).toBe(false);
    await modClick(link, { ctrlKey: true });
    await waitFor(() => stripTabs().join() === "First page,Third page", "the link's place behind");
    expect(tabName(selectedTab()!)).toContain("First page");
  });

  test("a node's menu starts with Open, Open in new tab and Copy link", async () => {
    await connected();
    await act(async () => void treeItem("Second page")!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
    await settle(2);
    const items = Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]')).map((el) => el.textContent?.replace(/(Ctrl|⌘)\+click/, "").trim());
    expect(items.slice(0, 3)).toEqual(["Open", "Open in new tab", "Copy link"]);
    await click(byRole("menuitem", /Open in new tab/)!);
    await waitFor(() => stripTabs().join() === "Second page", "the new tab");
  });

  test("the palette opens a place here on Enter and in a new tab behind on Ctrl or Cmd + Enter", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    const palette = async (text: string, init: KeyboardEventInit) => {
      await key("k", { ctrlKey: true }, document.body);
      await waitFor(() => byRole("combobox") !== null, "the palette");
      await type(byRole("combobox") as HTMLInputElement, text);
      await waitFor(() => document.querySelector('[role="option"][data-highlighted]')?.textContent === text, "the entry highlighted");
      await key("Enter", init, byRole("combobox"));
      await settle(2);
    };
    await palette("Second page", { ctrlKey: true });
    await waitFor(() => stripTabs().join() === "First page,Second page", "a new tab behind");
    expect(tabName(selectedTab()!)).toContain("First page");
    await palette("Third page", {});
    await waitFor(() => stripTabs().join() === "Third page,Second page", "a step here");
  });
});

describe("the tab menu (TSK-194 batch 3, Open question 68 (o), (y))", () => {
  const menuOn = async (title: string) => {
    await act(async () => void byRole("tab", new RegExp(title))!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
    await settle(2);
  };
  const pick = async (name: string | RegExp) => {
    await click(byRole("menuitem", name)!);
    await settle(2);
  };
  const shownMount = () => document.querySelector('[role="tabpanel"]:not([hidden]) [data-testid="mount"]')?.textContent;

  async function threeTabs() {
    const mounted = await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    await modClick(treeItem("Second page")!, { ctrlKey: true });
    await modClick(treeItem("Third page")!, { ctrlKey: true });
    await waitFor(() => stripTabs().length === 3, "three tabs");
    return mounted;
  }

  test("the menu's items, in the mockup's order", async () => {
    await threeTabs();
    await menuOn("Second page");
    const items = Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]')).map((el) => el.textContent?.replace(/Alt\+Shift\+W$/, "").trim());
    expect(items).toEqual(["Duplicate", "Pin", "Reload", "Copy link", "Close", "Close others", "Close tabs to the right", "Close tabs of lab (3)", "Reopen closed tab"]);
    expect(byRole("menuitem", "Reopen closed tab")!.hasAttribute("data-disabled")).toBe(true);
  });

  test("Duplicate opens a copy right of the tab, focused; Reload mounts the screen again", async () => {
    await threeTabs();
    await menuOn("First page");
    await pick("Duplicate");
    await waitFor(() => stripTabs().length === 4, "the copy");
    expect(stripTabs()).toEqual(["First page", "First page", "Third page", "Second page"]);
    expect(Array.from(document.querySelectorAll('[role="tablist"][aria-label="Tabs"] [role="tab"]')).indexOf(selectedTab()!)).toBe(1);
    await click(byRole("tab", /Third page/));
    const third = shownMount();
    expect(third).toBeDefined();
    await menuOn("Third page");
    await pick("Reload");
    await waitFor(() => shownMount() !== third, "the screen mounted again");
  });

  test("a pinned tab leads the strip with its mark only, no close button, and Close others leaves it", async () => {
    const { view } = await threeTabs();
    await menuOn("Second page");
    await pick("Pin");
    await waitFor(() => stripTabs()[0] === "Second page", "the pinned tab first");
    const pinned = byRole("tab", /Second page/)!.closest<HTMLElement>('[data-slot="tabs-item"]')!;
    expect(pinned.querySelector('[data-slot="tabs-close"]')).toBeNull();
    expect(byRole("tab", /First page/)!.closest('[data-slot="tabs-item"]')!.querySelector('[data-slot="tabs-close"]')).not.toBeNull();
    // Its title is still its name for a screen reader.
    expect(tabName(byRole("tab", /Second page/)!)).toContain("Second page");
    expect(await axeViolations(view.container)).toEqual([]);
    await menuOn("First page");
    await pick("Close others");
    await waitFor(() => stripTabs().join() === "Second page,First page", "the pinned tab kept");
  });

  test("the palette lists the open tabs in their own group, and Duplicate and Reopen closed tab as actions", async () => {
    await threeTabs();
    await key("k", { ctrlKey: true }, document.body);
    await waitFor(() => byRole("combobox") !== null, "the palette");
    const groups = Array.from(document.querySelectorAll('[data-slot="command-palette-group"]'));
    const openTabs = groups.find((g) => g.querySelector('[data-slot="command-palette-group-label"]')?.textContent === "Open tabs");
    expect(Array.from(openTabs?.querySelectorAll('[role="option"]') ?? []).map((o) => o.textContent)).toEqual(["Tab: First page", "Tab: Third page", "Tab: Second page"]);
    const options = Array.from(document.querySelectorAll('[role="option"]')).map((o) => o.textContent ?? "");
    expect(options.some((o) => o.startsWith("Duplicate tab"))).toBe(true);
    expect(options.some((o) => o.startsWith("Reopen closed tab"))).toBe(true);
  });

  test("Close tabs of this connection, then Reopen closed tab puts the last one back where it was", async () => {
    await threeTabs();
    await menuOn("First page");
    await pick("Close tabs to the right");
    await waitFor(() => stripTabs().join() === "First page", "the right ones closed");
    await menuOn("First page");
    await pick("Reopen closed tab");
    await waitFor(() => stripTabs().length === 2, "one back");
    await menuOn("First page");
    await pick(/Close tabs of lab/);
    await waitFor(() => stripTabs().length === 0, "the connection's tabs closed");
  });
});

describe("the + button and the New tab page (TSK-194 batch 3, Open question 68 (n), (t))", () => {
  test("New tab adds a page at the end; a pick there is a step in that tab, and Back returns to the page", async () => {
    await connected();
    await click(treeItem("First page"));
    await waitFor(() => stripTabs().join() === "First page", "the first tab");
    await click(byRole("button", "New tab"));
    await waitFor(() => stripTabs().join() === "First page,New tab", "a New tab page at the end");
    expect(tabName(selectedTab()!)).toContain("New tab");
    const page = document.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) [data-testid="new-tab"]')!;
    expect(page).not.toBeNull();
    expect(await axeViolations(page)).toEqual([]);
    // Recent places: the first tab's; connections: the profile.
    const recent = byRole("link", "First page", page)!;
    expect(recent.tagName).toBe("A");
    await click(recent);
    await waitFor(() => stripTabs().join() === "First page,First page", "the pick as a step in the New tab");
    await click(byRole("button", /^Back/, document.querySelector('[role="tabpanel"]:not([hidden])')!));
    await waitFor(() => stripTabs().join() === "First page,New tab", "Back to the New tab page");
  });

  test("Alt+Shift+N opens a New tab (by its code, as macOS's Option changes the key); its search finds the loaded places; it survives a reload", async () => {
    const { fake } = await connected();
    await key("˜", { altKey: true, shiftKey: true, code: "KeyN" }, document.body);
    await waitFor(() => stripTabs().join() === "New tab", "the New tab page");
    const page = document.querySelector<HTMLElement>('[role="tabpanel"]:not([hidden]) [data-testid="new-tab"]')!;
    await type(page.querySelector<HTMLInputElement>('input[aria-label="Search places"]')!, "third");
    await waitFor(() => byRole("link", "Third page", page) !== null, "the search's match");
    // Saved with the strip and read back: a New tab names no tool.
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    const persisted = await loadPersisted(fake.storage, tools.map((t) => t.id));
    expect(persisted.tabs.map((t) => t.kind)).toEqual(["shell.newtab"]);
  });

  test("a New tab's menu has no Duplicate, Copy link or Close tabs of a connection", async () => {
    await connected();
    await click(byRole("button", "New tab"));
    await waitFor(() => stripTabs().join() === "New tab", "the New tab page");
    await act(async () => void byRole("tab", /New tab/)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
    await settle(2);
    for (const name of ["Duplicate", "Copy link", "Close tabs of this connection"]) expect(byRole("menuitem", name)!.hasAttribute("data-disabled")).toBe(true);
  });
});

describe("the New tab page's windows closed earlier (TSK-194 batch 4, Open question 68 (i), (u))", () => {
  test("each set with its tabs, Restore here and Forget; the section is absent without tab sets per window", async () => {
    const restore = vi.fn();
    const forget = vi.fn();
    const props = { places: [], recent: [], connections: [], onShowProfile: () => {}, closed: [], onReopen: () => {} };
    const { unmount } = render(<NewTabPage {...props} earlier={[{ id: "w1", count: 2, titles: "Ping, Composer" }]} onRestoreSet={restore} onForgetSet={forget} />);
    expect(byText("Windows closed earlier")).not.toBeNull();
    expect(byText("2 tabs: Ping, Composer")).not.toBeNull();
    await click(byRole("button", "Restore here"));
    await click(byRole("button", "Forget"));
    expect(restore).toHaveBeenCalledWith("w1");
    expect(forget).toHaveBeenCalledWith("w1");
    unmount();
    render(<NewTabPage {...props} />);
    expect(byText("Windows closed earlier")).toBeNull();
  });
});
