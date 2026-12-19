// The Settings page narrow (guidelines §4.1, TSK-308): under NARROW_REM of the page's own width the
// section list folds away; the list alone or one section under "Settings › <Section>", whose
// "Settings" goes back. The stored size is read again when the tab is shown, and the Appearance
// group uses one control width (§2.4).
import { act, type ReactNode, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NARROW_REM, SettingsPage, type SettingsPageProps } from "@/app/settings-page";
import { byRole, cleanup, click, render, settle, waitFor } from "./support/render";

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
