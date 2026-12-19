// The Settings page narrow (guidelines §4.1, TSK-308): under NARROW_REM of the page's own width the
// section list folds away; the list alone or one section under "Settings › <Section>", whose
// "Settings" goes back. The stored size is read again when the tab is shown, and the Appearance
// group uses one control width (§2.4).
import { act, type ReactNode, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NARROW_REM, SettingsPage, type SettingsPageProps } from "@/app/settings-page";
import { byRole, cleanup, click, render, settle, type, useLanguage, waitFor } from "./support/render";

// The network map's own draft is its business (TSK-165): this stand-in has one text field and says
// it is unsaved while the field holds text, as the map does while a route is edited.
vi.mock("@/app/network/NetworkSection", () => ({
  NetworkSection: ({ onUnsavedChange }: { onUnsavedChange?: (unsaved: boolean) => void }) => {
    const [draft, setDraft] = useState("");
    useEffect(() => {
      onUnsavedChange?.(draft !== "");
      return () => onUnsavedChange?.(false);
    }, [draft, onUnsavedChange]);
    return <input aria-label="Draft" value={draft} onChange={(e) => setDraft(e.target.value)} />;
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The page's own width: a ResizeObserver that reports `width` through clientWidth (jsdom has no layout). */
let width = 1000;
const observers = new Set<() => void>();
beforeEach(() => {
  width = 1000;
  observers.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private run: () => void) {}
      observe() {
        observers.add(this.run);
        this.run();
      }
      unobserve() {}
      disconnect() {
        observers.delete(this.run);
      }
    },
  );
  vi.spyOn(Element.prototype, "clientWidth", "get").mockImplementation(() => width);
});
const resize = async (px: number) => {
  width = px;
  await act(async () => observers.forEach((run) => run()));
};
const WIDE = NARROW_REM * 16 + 100;
const NARROW = NARROW_REM * 16 - 100;

const tab = (view?: string) => ({ id: "settings", tool: "", profileId: "", kind: "shell.settings", params: view ? { view } : {}, title: "Settings", pinned: false });
const props = (over: Partial<SettingsPageProps> = {}): SettingsPageProps => ({
  tab: tab("live"),
  settings: { colorScheme: "system", preset: "default", density: "compact", editorFontSize: 13, liveBuffer: 1000, logBuffer: 1000, consumeLimit: 100, jqTimeoutMs: 5000, jqFilterTimeoutMs: 1000 } as never,
  onChange: () => undefined,
  serverAddress: "localhost",
  storageKind: "indexeddb",
  profileCount: 2,
  storageUsed: async () => 2048,
  onExportAll: () => undefined,
  onImport: () => undefined,
  onForgetEverything: async () => undefined,
  ...over,
});
const page = (over: Partial<SettingsPageProps> = {}): ReactNode => <SettingsPage {...props(over)} />;

const tablist = () => document.querySelector("[role=tablist]");
const heading = () => document.querySelector<HTMLElement>("[data-testid=settings-page] [role=tabpanel]:not([hidden]):not(.hidden) h1");
const back = () => byRole("button", "Settings");

describe("narrow and wide", () => {
  test("wide: the list on the left and the title as plain text; narrow: no list and a way back", async () => {
    render(page());
    await settle();
    expect(tablist()).not.toBeNull();
    expect(back()).toBeNull();
    expect(heading()?.textContent).toBe("Live views");
    await resize(NARROW);
    expect(tablist()).toBeNull();
    expect(back()).not.toBeNull();
    expect(heading()?.textContent).toBe("Live views");
    await resize(WIDE);
    expect(tablist()).not.toBeNull();
    expect(back()).toBeNull();
  });

  test("the breadcrumb goes back to the list and the item is focused; a section opens with its heading focused", async () => {
    render(page());
    await resize(NARROW);
    await click(back());
    expect(tablist()).not.toBeNull();
    expect(heading()).toBeNull();
    // Back to the list: the focus is on the section that was shown.
    await waitFor(() => document.activeElement?.getAttribute("role") === "tab" && document.activeElement.textContent === "Live views", "the item focused");
    // The arrows only move between the items; a press opens one.
    await click(byRole("tab", "Profiles"));
    await waitFor(() => heading()?.textContent === "Profiles", "Profiles");
    expect(tablist()).toBeNull();
    expect(document.activeElement).toBe(heading());
    // The same section picked again from the list opens it too.
    await click(back());
    await click(byRole("tab", "Profiles"));
    await waitFor(() => heading()?.textContent === "Profiles", "Profiles again");
    expect(document.activeElement).toBe(heading());
  });

  test("the breadcrumb is reached by Tab: it is a button before the heading", async () => {
    render(page());
    await resize(NARROW);
    const button = back() as HTMLButtonElement;
    expect(button.tagName).toBe("BUTTON");
    expect(button.tabIndex).toBeGreaterThanOrEqual(0);
    expect(button.compareDocumentPosition(heading()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a URL at a section on narrow shows that section, also over the list", async () => {
    let go: (view: string) => void = () => undefined;
    const Host = () => {
      const [view, set] = useState("browser");
      go = set;
      return page({ tab: tab(view) });
    };
    render(<Host />);
    await resize(NARROW);
    expect(heading()?.textContent).toBe("This browser");
    await click(back());
    expect(tablist()).not.toBeNull();
    // The tab moved to another section (Back, Forward, a URL): the list gives way to it.
    await act(async () => go("live"));
    await waitFor(() => heading()?.textContent === "Live views" && tablist() === null, "the section the URL names");
  });
});

const draftInput = () => document.querySelector<HTMLInputElement>('[data-testid=settings-network] input[aria-label=Draft]');
const withMap = { client: {} as never };

describe("a map with a draft, narrow (TSK-310)", () => {
  test("Keep in the prompt leaves no focus request behind: widening does not jump to the heading", async () => {
    render(page({ ...withMap, tab: tab("network") }));
    await resize(NARROW);
    await type(draftInput()!, "via bastion");
    await click(back());
    await click(byRole("tab", "Profiles"));
    await click(byRole("button", "Keep editing"));
    expect(tablist()).not.toBeNull();
    await resize(WIDE);
    await settle();
    expect(document.activeElement).not.toBe(heading());
    expect(draftInput()?.value).toBe("via bastion");
  });

  test("the draft survives the round trip through the list and a resize", async () => {
    render(page({ ...withMap, tab: tab("network") }));
    await resize(NARROW);
    await type(draftInput()!, "via bastion");
    await click(back());
    expect(tablist()).not.toBeNull();
    expect(draftInput()?.value).toBe("via bastion");
    await click(byRole("tab", "Network"));
    await waitFor(() => tablist() === null, "the map again");
    await resize(WIDE);
    await resize(NARROW);
    expect(draftInput()?.value).toBe("via bastion");
  });
});

describe("the list after widening", () => {
  test("narrowing again shows the section, not the list asked for before", async () => {
    render(page());
    await resize(NARROW);
    await click(back());
    expect(tablist()).not.toBeNull();
    await resize(WIDE);
    await resize(NARROW);
    expect(tablist()).toBeNull();
    expect(heading()?.textContent).toBe("Live views");
  });

  test("the observer stops when the page goes away", async () => {
    const { unmount } = render(page());
    await settle();
    expect(observers.size).toBeGreaterThan(0);
    unmount();
    expect(observers.size).toBe(0);
  });
});

describe("the stored size", () => {
  test("is read again whenever the tab is shown, not only when the profiles change", async () => {
    let reads = 0;
    const storageUsed = async () => ++reads * 1024;
    let show: (active: boolean) => void = () => undefined;
    const Host = () => {
      const [active, set] = useState(false);
      show = set;
      return page({ tab: tab("profiles"), storageUsed, active });
    };
    render(<Host />);
    await settle();
    expect(reads).toBe(0);
    await act(async () => show(true));
    await settle();
    expect(reads).toBe(1);
    await act(async () => show(false));
    await settle();
    expect(reads).toBe(1);
    await act(async () => show(true));
    await waitFor(() => reads === 2, "the size read again");
    await waitFor(() => document.body.textContent?.includes("2.0 KiB stored") ?? false, "the new size shown");
  });
});

describe("one control width in Appearance (guidelines §2.4)", () => {
  test("the selects, toggle groups and the number use w-panel-xs", async () => {
    render(page({ tab: tab("appearance") }));
    await settle();
    const panel = document.querySelector<HTMLElement>("[data-testid=settings-appearance]")!;
    const controls = [...panel.querySelectorAll<HTMLElement>('[data-slot=settings-card] [role=combobox], [data-slot=settings-card] [role=group], [data-slot=settings-card] input:not([aria-hidden])')];
    expect(controls.length).toBeGreaterThanOrEqual(5);
    for (const control of controls) {
      const sized = control.closest<HTMLElement>(".w-panel-xs, .w-field");
      expect(sized?.className, control.outerHTML.slice(0, 80)).toContain("w-panel-xs");
    }
  });
});

describe("Appearance in Vietnamese (guidelines §4.12)", () => {
  test("every item of a toggle group is one or two words, so three of them fit w-panel-xs", async () => {
    await useLanguage("vi");
    render(page({ tab: tab("appearance") }));
    await settle();
    const items = [...document.querySelectorAll<HTMLElement>("[data-testid=settings-appearance] [role=group][aria-label=\"Chế độ màu\"] button, [data-testid=settings-appearance] [role=group][aria-label=\"Mật độ\"] button")];
    expect(items.length).toBe(5);
    for (const item of items) expect(item.textContent!.trim().split(/\s+/).length, item.textContent!).toBeLessThanOrEqual(2);
  });
});
