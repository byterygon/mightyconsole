import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decodeState, encodeState } from "@byterygon/design-tokens";
import { exportTheme } from "@byterygon/design-tokens/build";
import React, { StrictMode, act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { blocks } from "@/blocks";
import { App } from "../src/app.tsx";
import { lookCss } from "../src/engine.ts";
import { THEME_STYLE_ATTRIBUTE } from "../src/parts.tsx";
import { LIBRARY_KEY, readLibrary } from "../src/state/library.ts";
import { STORAGE_KEY, loadState } from "../src/state/persist.ts";
import { PRESETS, newTheme, presetTheme } from "../src/state/presets.ts";
import type { ThemeDoc } from "../src/state/theme-edit.ts";
import { viewOf } from "../src/state/view.ts";
import { Studio, type StudioProps, type StudioState } from "../src/studio.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let container: HTMLElement | undefined;
const unmount = () => {
  act(() => root?.unmount());
  container?.remove();
  root = undefined;
};
beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "/");
  for (const name of ["theme", "density"]) delete document.documentElement.dataset[name];
});
afterEach(() => {
  unmount();
  expect(document.head.querySelectorAll("style[data-studio-style]")).toHaveLength(0);
});

const $ = <T extends Element = HTMLElement>(selector: string) => document.body.querySelector<T>(selector);
const $$ = <T extends Element = HTMLElement>(selector: string) => [...document.body.querySelectorAll<T>(selector)];
const byText = <T extends Element = HTMLElement>(selector: string, text: string) => $$<T>(selector).find((element) => element.textContent?.trim() === text);
const styleText = () => document.head.querySelector(`style[${THEME_STYLE_ATTRIBUTE}]`)?.textContent ?? "";
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Past the moment in which an edit is kept and reported. */
const settled = () => act(() => sleep(260));

async function waitFor(check: () => void, timeout = 4000): Promise<void> {
  const start = Date.now();
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() - start > timeout) throw error;
      await act(() => sleep(20));
    }
  }
}
function key(element: Element, name: string, more: KeyboardEventInit = {}) {
  act(() => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...more }));
  });
}
function type(input: HTMLInputElement | HTMLTextAreaElement, value: string, leave = true) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!;
  act(() => {
    input.focus();
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (leave) act(() => input.blur());
}
function click(element: Element | undefined | null) {
  expect(element, "the element to press").toBeTruthy();
  act(() => (element as HTMLElement).click());
}
const button = (text: string) => byText<HTMLButtonElement>("button", text);
const labelled = <T extends Element = HTMLElement>(label: string) => $<T>(`[aria-label="${label}"]`);
const hexField = () => $<HTMLInputElement>('input[aria-labelledby="studio-main"]')!;
const nameField = () => labelled<HTMLInputElement>("Theme name")!;
const keptNames = () => readLibrary(localStorage).themes.map(({ theme }) => theme["name"]);

const preset = (name: string) => PRESETS.find((item) => item.name === name)!;
/** A person's theme: the first look with 9 px corners. */
const SHOP: ThemeDoc = { ...newTheme(PRESETS[0]!, "shop"), seeds: { ...(PRESETS[0]!.theme["seeds"] as object), radius: 9 } };

function render(node: React.ReactNode) {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root!.render(node));
}
/** Opens the page on its own, as main.tsx does, and returns the hashes it writes. */
async function visit(hash = "") {
  const saved: string[] = [];
  const initial = await loadState(hash);
  render(
    <App
      initial={initial}
      save={(next) => {
        saved.push(next);
        localStorage.setItem(STORAGE_KEY, next);
      }}
    />,
  );
  return saved;
}
const stateOf = async (saved: string[]) => (await decodeState(saved.at(-1)!)).state!;
const pickLook = (label: string) => click(labelled(`Use this one: ${label}`));

describe("the start screen", () => {
  test("a first visit shows every look in its own theme, and keeps nothing until one is chosen", async () => {
    const saved = await visit();
    const cards = $$('section[aria-label="Built-in looks"] article');
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(PRESETS.map((p) => p.label));
    expect(labelled("My themes")).toBeNull();
    const midnight = $('[data-look-card="midnight"] [data-studio-look]')!;
    expect(midnight.dataset).toMatchObject({ studioLook: "midnight", theme: "dark" });
    expect(document.head.querySelector('style[data-studio-style="midnight"]')!.textContent).toBe(lookCss(preset("midnight").theme, "midnight"));
    await settled();
    expect([saved, localStorage.getItem(LIBRARY_KEY)]).toEqual([[], null]);
  });

  test("a chosen look opens as a copy, in its own light or dark; left alone it is not kept", async () => {
    const saved = await visit();
    pickLook("Midnight");
    expect(nameField().value).toBe("Midnight copy");
    expect($('[data-studio-look="now"]')!.dataset["theme"]).toBe("dark");
    await waitFor(() => expect(saved.length).toBe(1));
    expect((await stateOf(saved)).theme).toEqual(presetTheme(preset("midnight")));
    expect(keptNames()).toEqual([]);
    expect(document.body.textContent).not.toContain("Kept in this browser");
  });

  test("My themes: open, duplicate, delete with undo", async () => {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, themes: [{ savedAt: "2026-11-16T10:00:00.000Z", theme: SHOP }] }));
    await visit();
    const menu = async (item: string) => {
      click($('section[aria-label="My themes"] button[aria-label="More actions for Shop"]'));
      await waitFor(() => expect(byText('[role="menuitem"]', item)).toBeTruthy());
      click(byText('[role="menuitem"]', item));
    };
    await menu("Duplicate");
    await waitFor(() => expect(keptNames()).toEqual(["shop-copy", "shop"]));
    await menu("Delete");
    await waitFor(() => expect(keptNames()).toEqual(["shop-copy"]));
    await waitFor(() => expect(button("Undo")).toBeTruthy());
    click(button("Undo"));
    await waitFor(() => expect(keptNames()).toEqual(["shop-copy", "shop"]));
    click(labelled("Open Shop"));
    expect(nameField().value).toBe("Shop");
    expect(document.body.textContent).toContain("Started fromByterygon");
  });
});

describe("the basic panel", () => {
  test("an edit shows at once, is written to the address and kept with no Save button; the Studio's own look stays", async () => {
    const saved = await visit();
    pickLook("Byterygon");
    const before = styleText();
    type(hexField(), "#198749");
    // As the ready green shows it.
    expect(labelled("Green")!.getAttribute("aria-pressed")).toBe("true");
    expect(styleText()).not.toBe(before);
    expect(styleText()).toContain('[data-studio-look="now"]');
    expect(document.documentElement.dataset).toMatchObject({ theme: "light", density: "comfortable" });
    await waitFor(() => expect(keptNames()).toEqual(["byterygon-copy"]));
    expect(document.body.textContent).toContain("Kept in this browser");
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(readLibrary(localStorage).themes[0]).toMatchObject({ label: "Byterygon copy", start: { preset: "default" }, theme: (await stateOf(saved)).theme });
    // A reload goes on with the same theme, and Reset still knows the look.
    unmount();
    await visit(saved.at(-1)!);
    expect([nameField().value, hexField().value]).toEqual(["Byterygon copy", "#198749"]);
    expect(button("Reset")!.disabled).toBe(false);
    expect(keptNames()).toEqual(["byterygon-copy"]);
  });

  test("undo and redo by button and by keyboard, but not from a text field", async () => {
    await visit();
    pickLook("Byterygon");
    const undo = labelled<HTMLButtonElement>("Undo")!;
    expect(undo.disabled).toBe(true);
    click(labelled("Teal"));
    click(byText('[aria-label="Spacing"] button', "Compact"));
    expect(undo.title).toBe("Undo: Spacing (Ctrl+Z)");
    expect($('[data-studio-look="now"]')!.dataset["density"]).toBe("compact");
    click(undo);
    expect($('[data-studio-look="now"]')!.dataset["density"]).toBe("comfortable");
    expect(hexField().value).toBe("#0e7c86");
    key(undo, "z", { ctrlKey: true });
    expect(hexField().value).toBe("#2b69e4");
    key(document.body, "z", { metaKey: true, shiftKey: true });
    expect(hexField().value).toBe("#0e7c86");
    // The field's own undo is the browser's.
    key(hexField(), "z", { ctrlKey: true });
    key(nameField(), "z", { ctrlKey: true });
    expect(hexField().value).toBe("#0e7c86");
    key(document.body, "z", { ctrlKey: true });
    expect(hexField().value).toBe("#2b69e4");
    expect(undo.disabled).toBe(true);
    // Every change was undone: nothing is left to keep.
    await settled();
    expect(keptNames()).toEqual([]);
  });

  test("Reset goes back to the look in one step, with Undo; an arrow resets one control", async () => {
    await visit();
    pickLook("Byterygon");
    expect(button("Reset")!.disabled).toBe(true);
    click(labelled("Purple"));
    click(byText('[aria-label="Font"] button', "Code style"));
    click(labelled("Reset: Font"));
    expect(byText('[aria-label="Font"] button', "System")!.getAttribute("aria-pressed")).toBe("true");
    expect(hexField().value).toBe("#a13fb0");
    click(button("Reset"));
    expect(hexField().value).toBe("#2b69e4");
    await waitFor(() => expect(document.body.textContent).toContain("Reset to Byterygon"));
    click(button("Undo"));
    expect(hexField().value).toBe("#a13fb0");
  });

  test("the colour field takes rgb() and says when a text is no colour", async () => {
    await visit();
    pickLook("Byterygon");
    type(hexField(), "rgb(14, 124, 134)");
    expect(hexField().value).toBe("#0e7c86");
    type(hexField(), "nice green");
    expect($('[role="alert"]')!.textContent).toContain("Should be a colour code such as #2b69e4");
    expect([hexField().value, hexField().getAttribute("aria-invalid")]).toEqual(["nice green", "true"]);
    click(labelled("Orange"));
    expect($('[role="alert"]')).toBeNull();
    expect(hexField().value).toBe("#b45309");
  });

  test("a main colour near the red of Delete shows one grey line and blocks nothing", async () => {
    await visit();
    pickLook("Byterygon");
    expect($("[data-advice]")).toBeNull();
    click(labelled("Red"));
    expect($$("[data-advice]").map((line) => line.textContent)).toEqual(["Close to red, so Save and Delete look alike"]);
    expect($("[data-check]")!.dataset["check"]).toBe("ok");
    click(button("Use this theme…"));
    await waitFor(() => expect(button("Download")?.disabled).toBe(false), 10_000);
  });

  test("a light main colour stays on buttons, one that cannot stay says what is shown", async () => {
    await visit();
    pickLook("Byterygon");
    type(hexField(), "#ffd400");
    expect(document.body.textContent).toMatch(/Kept on buttons\. In light, outlines use #[0-9a-f]{6}/);
    type(hexField(), "#808080");
    expect(hexField().value).toBe("#808080");
    expect(document.body.textContent).toMatch(/Shown as #[0-9a-f]{6} so text on it is readable/);
    expect($("[data-check]")!.textContent).toContain("Text is easy to read");
  });

  test("two themes from one look get two names; a name in use gets a number", async () => {
    await visit();
    pickLook("Byterygon");
    click(labelled("Teal"));
    click(button("Themes"));
    pickLook("Byterygon");
    expect(nameField().value).toBe("Byterygon copy 2");
    type(nameField(), "Byterygon copy");
    expect(nameField().value).toBe("Byterygon copy 2");
    await waitFor(() => expect(document.body.textContent).toContain("Byterygon copy is in use, so this theme is Byterygon copy 2"));
    type(nameField(), "Cửa hàng xanh");
    await waitFor(() => expect(keptNames()).toEqual(["cua-hang-xanh", "byterygon-copy"]));
    click(button("Themes"));
    expect($$('section[aria-label="My themes"] article').map((card) => card.getAttribute("aria-label"))).toEqual(["Cửa hàng xanh", "Byterygon copy"]);
  });

  test("a browser that keeps nothing says so and offers the file", async () => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error("full");
    };
    try {
      render(<Studio theme={SHOP} />);
      expect(document.body.textContent).toContain("This browser cannot keep themes");
      expect(document.body.textContent).toContain("Not kept");
      expect(button("Download theme file")).toBeTruthy();
    } finally {
      Storage.prototype.setItem = set;
    }
  });
});

describe("no theme is lost", () => {
  const corners = () => derivedRadius(styleText());
  const derivedRadius = (css: string) => /--by-radius-md: ([^;]+);/.exec(css)?.[1];
  const kept = () => readLibrary(localStorage).themes.map(({ theme }) => [theme["name"], (theme["seeds"] as { radius?: number }).radius]);
  const seeds = SHOP["seeds"] as object;

  test("a last state newer than the kept theme of its name opens, and both are kept", async () => {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, themes: [{ savedAt: "x", theme: { ...SHOP, seeds: { ...seeds, radius: 2 } } }] }));
    localStorage.setItem(STORAGE_KEY, await encodeState({ theme: { ...SHOP, seeds: { ...seeds, radius: 12 } } }));
    await visit();
    expect([nameField().value, corners()]).toEqual(["Shop 2", "12px"]);
    await waitFor(() => expect(kept()).toEqual([["shop-2", 12], ["shop", 2]]));
  });

  test("a page closed right after an edit comes back with it, as one theme", async () => {
    await visit();
    pickLook("Byterygon");
    click(labelled("Teal"));
    window.dispatchEvent(new Event("pagehide"));
    // The page is gone before its hash is made.
    const [library, pending] = [localStorage.getItem(LIBRARY_KEY)!, localStorage.getItem(`${STORAGE_KEY}.pending`)!];
    unmount();
    await settled();
    localStorage.clear();
    localStorage.setItem(LIBRARY_KEY, library);
    localStorage.setItem(`${STORAGE_KEY}.pending`, pending);
    await visit();
    expect([nameField().value, hexField().value]).toEqual(["Byterygon copy", "#0e7c86"]);
    await settled();
    expect(keptNames()).toEqual(["byterygon-copy"]);
  });

  test("two tabs that start from one look keep two themes, and undoing in one leaves the other's", async () => {
    const tab = () => {
      const place = document.createElement("div");
      document.body.append(place);
      const its = createRoot(place);
      act(() => its.render(<Studio />));
      const find = (label: string) => place.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
      return { find, name: () => (find("Theme name") as HTMLInputElement).value, close: () => (act(() => its.unmount()), place.remove()) };
    };
    const [a, b] = [tab(), tab()];
    for (const { find } of [a, b]) click(find("Use this one: Byterygon"));
    click(a.find("Teal"));
    await settled();
    click(b.find("Purple"));
    await settled();
    expect([a.name(), b.name(), keptNames()]).toEqual(["Byterygon copy", "Byterygon copy 2", ["byterygon-copy-2", "byterygon-copy"]]);
    // Its own entry goes on under its name, step after step.
    click(b.find("Pink"));
    await settled();
    expect(keptNames()).toEqual(["byterygon-copy-2", "byterygon-copy"]);
    for (let n = 0; n < 2; n += 1) click(b.find("Undo"));
    await settled();
    expect(keptNames()).toEqual(["byterygon-copy"]);
    a.close();
    b.close();
  });

  test("a kept theme changed in another tab is neither overwritten nor removed", async () => {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, themes: [{ savedAt: "x", theme: SHOP }] }));
    await visit();
    click(labelled("Open Shop"));
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ version: 1, themes: [{ savedAt: "y", theme: { ...SHOP, seeds: { ...seeds, radius: 1 } } }] }));
    await settled();
    expect(kept()).toEqual([["shop", 1]]);
    type(nameField(), "Mine");
    await settled();
    expect(kept()).toEqual([["mine", 9], ["shop", 1]]);
  });

  test("when the browser is full, a theme another one takes the place of stays on the start screen with its steps", async () => {
    const set = Storage.prototype.setItem;
    let full = true;
    Storage.prototype.setItem = function (this: Storage, key: string, value: string) {
      if (full && key === LIBRARY_KEY) throw new Error("full");
      set.call(this, key, value);
    };
    try {
      render(<Studio />);
      pickLook("Byterygon");
      click(labelled("Teal"));
      click(button("Themes"));
      pickLook("Paper");
      click(labelled("Purple"));
      click(button("Themes"));
      const cards = $$('section[aria-label="My themes"] article');
      expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual(["Paper copy", "Byterygon copy"]);
      expect(cards[1]!.textContent).toContain("Not kept. Download its file");
      full = false;
      click(labelled("Open Byterygon copy"));
      expect(hexField().value).toBe("#0e7c86");
      expect(labelled<HTMLButtonElement>("Undo")!.disabled).toBe(false);
      await settled();
      expect(keptNames()).toContain("byterygon-copy");
    } finally {
      Storage.prototype.setItem = set;
    }
  });
});

describe("the preview", () => {
  test("the eight blocks, side by side in light and dark and before and after", async () => {
    await visit();
    pickLook("Byterygon");
    expect($$('[aria-label="Sample screens"] [role="tab"]').map((tab) => tab.textContent)).toEqual(blocks.map((block) => block.title));
    for (const { id, title } of blocks) {
      click(byText('[role="tab"]', title));
      await waitFor(() => expect($$("[data-studio-sample]").map((sample) => sample.dataset["studioSample"])).toEqual([id]));
    }
    click(button("Light and dark"));
    expect($$("[data-studio-sample]").map((sample) => sample.dataset["theme"])).toEqual(["light", "dark"]);
    click(button("Before and after"));
    expect($$("[data-studio-sample]").map((sample) => sample.dataset["studioLook"])).toEqual(["before", "now"]);
    expect(document.body.textContent).toContain("Before, Byterygon");
    click(button("All components"));
    for (const group of ["Forms", "Buttons", "Table", "Dialog", "Menu", "Toast and alerts", "Chart", "Editors"]) expect(labelled(group), group).toBeTruthy();
  });

  test("every place of a block names a rule the Studio has", async () => {
    const { ruleOf } = await import("../src/parts.tsx");
    for (const { places } of blocks) for (const { rule } of places) expect(ruleOf(rule), rule).toBeTruthy();
  });
});

describe("Advanced", () => {
  const advanced = async (theme: ThemeDoc = SHOP) => {
    localStorage.setItem("byterygon.theme-studio.advanced", "true");
    const reported: StudioState[] = [];
    render(<Studio theme={theme} onThemeChange={(state) => reported.push(state)} />);
    return { reported, last: async () => (await settled(), reported.at(-1)!.theme) };
  };
  const tab = (name: string) => click($$('[aria-label="Advanced"] [role="tab"]').find((item) => item.textContent?.startsWith(name)));

  test("a colour by hue and chroma, or pasted as rgb(); reset", async () => {
    const { last } = await advanced();
    click($$('[data-slot="accordion-trigger"]').find((item) => item.textContent?.startsWith("Green")));
    const paste = $$<HTMLInputElement>('input[placeholder^="#0e7490"]').at(-1)!;
    type(paste, "rgb(0 128 128)");
    expect((await last())["seeds"]).toMatchObject({ colors: { green: { hue: 194.8, chroma: 0.093 } } });
    click(button("Reset Green (success)"));
    expect((await last())["seeds"]).toEqual(SHOP["seeds"]);
  });

  test("a token per mode, its contrast pairs, and back", async () => {
    const { last } = await advanced();
    tab("Tokens");
    // What the look itself sets is not a change.
    const editedOnly = () => $('[aria-label="Advanced"]')!.closest('[data-slot="tabs"]')!.querySelector('[role="switch"]');
    click(editedOnly());
    expect(document.body.textContent).toContain("0 tokens in 0 groups");
    click(editedOnly());
    type(labelled<HTMLInputElement>("Search tokens")!, "color.fg.link", false);
    await waitFor(() => expect(byText("button span", "color.fg.link")).toBeTruthy());
    click(byText("button span", "color.fg.link")!.closest("button"));
    expect(labelled("Contrast pairs")!.textContent).toMatch(/color\.fg\.link on color\.bg\.surface/);
    const written = $$<HTMLInputElement>('[aria-label="Change"] input[placeholder^="{"]').filter((input) => !input.closest('[data-slot^="combobox"]'));
    expect(written).toHaveLength(2);
    type(written[1]!, "{color.brand-dark.12}");
    expect(styleText()).toContain("--by-color-fg-link: var(--by-color-brand-dark-12);");
    expect((await last())["overrides"]).toMatchObject({ "color.fg.link": { dark: "{color.brand-dark.12}" } });
    click(button("Reset token"));
    expect((await last())["overrides"]).toEqual(SHOP["overrides"]);
    click(byText('[aria-label^="Token "] button', "Tokens"));
    expect(labelled<HTMLInputElement>("Search tokens")!.value).toBe("color.fg.link");
  });

  test("Checks: failing pairs, a fix, an alternative, Fix all, passing pairs; a broken value is under Other rules", async () => {
    const faded = { ...SHOP, overrides: { ...(SHOP["overrides"] as object), "color.neutral.11": "oklch(0.7 0 262)" } };
    const { last } = await advanced(faded);
    expect($("[data-check]")!.dataset["check"]).toBe("fail");
    tab("Checks");
    const list = () => $('ul[aria-label="Contrast pairs, light"]');
    expect(list()!.textContent).toContain("color.fg.muted");
    click(button("Apply fix"));
    await waitFor(() => expect($("[data-check]")!.dataset["check"]).toBe("ok"));
    expect((await last())["overrides"]).toMatchObject({ "color.neutral.11": expect.stringMatching(/^oklch\(0\.[45]/) as string });
    click(labelled("Undo"));
    click(button("Apply"));
    expect((await last())["overrides"]).toMatchObject({ "color.neutral.11": "oklch(0.7 0 262)" });
    click(labelled("Undo"));
    click(button("Fix all"));
    await waitFor(() => expect(document.body.textContent).toContain("No pair fails in light"));
    click($('[aria-label="Checks"] [role="switch"]'));
    expect($$('ul[aria-label="Contrast pairs, light"] > li').length).toBeGreaterThan(10);
    unmount();
    await advanced({ ...SHOP, overrides: { "color.fg.link": "#ff0000" } });
    tab("Checks");
    expect(labelled("Other rules")!.textContent).toMatch(/raw-color-outside-primitive|override-invalid-value/);
  });

  test("Swatches list every ramp in both schemes", async () => {
    await advanced();
    click(button("Swatches"));
    for (const ramp of ["neutral", "brand", "red", "amber", "green", "blue", "violet", "orange", "teal", "pink"]) expect($$(`[aria-label="${ramp}-dark ramp"] [role="listitem"]`), ramp).toHaveLength(12);
  });
});

describe("the check, taking a theme away, and opening one", () => {
  const hard = { ...SHOP, overrides: { ...(SHOP["overrides"] as object), "color.fg.muted": { light: "{color.neutral.6}" } } };

  test("a theme that is hard to read shows where, gives nothing out, and is fixed in one step", async () => {
    render(<Studio theme={hard} />);
    const foot = () => $("[data-check]")!.textContent;
    expect(foot()).toContain("1 text is hard to readSecondary text, in light");
    click(button("Use this theme…"));
    await waitFor(() => expect(document.body.textContent).toContain("Fix this before taking the theme away"));
    await settled();
    expect([button("Download")!.disabled, button("Copy")!.disabled]).toEqual([true, true]);
    click(byText('[role="dialog"] button', "Make readable"));
    expect(foot()).toContain("Text is easy to read");
    await waitFor(() => expect(button("Download")!.disabled).toBe(false), 10_000);
  });

  test("Show compares now with the fix before it is made", async () => {
    render(<Studio theme={hard} />);
    click(button("Show"));
    await waitFor(() => expect(byText('[role="dialog"] h2', "1 text is hard to read")).toBeTruthy());
    expect($$('[role="dialog"] [data-studio-look]').map((demo) => demo.dataset["studioLook"])).toEqual(["now", "fixed"]);
    click(byText('[role="dialog"] button', "Make readable"));
    expect($("[data-check]")!.dataset["check"]).toBe("ok");
  });

  test("Download holds exactly what by-tokens exports", async () => {
    const downloads: { name: string; text: Promise<string> }[] = [];
    const [created, press] = [URL.createObjectURL, HTMLAnchorElement.prototype.click];
    const blobs: Blob[] = [];
    URL.createObjectURL = (blob: Blob) => `blob:test/${blobs.push(blob) - 1}`;
    URL.revokeObjectURL = () => {};
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, text: blobs[Number(this.href.split("/").at(-1))]!.text() });
    };
    try {
      localStorage.setItem("byterygon.theme-studio.advanced", "true");
      render(<Studio theme={SHOP} />);
      click(button("Use this theme…"));
      await waitFor(() => expect($('[data-format="registry"]')).toBeTruthy());
      click($('[data-format="registry"]'));
      await waitFor(() => expect(button("Download")!.disabled).toBe(false), 10_000);
      click(button("Download"));
      expect(downloads[0]!.name).toBe("theme-shop.json");
      expect(await downloads[0]!.text).toBe((await exportTheme(SHOP, "registry")).content);
      expect(document.body.textContent).toContain("by-tokens export registry --theme ./shop.theme.json");
    } finally {
      URL.createObjectURL = created;
      HTMLAnchorElement.prototype.click = press;
    }
  });

  test("a share link opens the same theme and view, as links made before did", async () => {
    render(<Studio theme={SHOP} view={{ mode: "dark", density: "compact" }} />);
    click(button("Use this theme…"));
    await waitFor(() => expect(button("Share a link")).toBeTruthy());
    click(button("Share a link"));
    const field = () => $<HTMLInputElement>("#studio-share-link")!;
    await waitFor(() => expect(field().value).toContain("#by=1&theme="));
    const link = field().value;
    // The format is today's, byte for byte.
    expect(link.slice(link.indexOf("#"))).toBe(await encodeState({ theme: SHOP, mode: "dark", density: "compact" }));
    unmount();
    localStorage.clear();
    await visit(link.slice(link.indexOf("#")));
    expect(nameField().value).toBe("Shop");
    expect($('[data-studio-look="now"]')!.dataset).toMatchObject({ theme: "dark", density: "compact" });
    // A theme from a link is kept, and Reset goes back to it as it was opened.
    await waitFor(() => expect(keptNames()).toEqual(["shop"]));
    expect(button("Reset")!.disabled).toBe(true);
  });

  test("a link pasted into the address bar takes the place of the theme", async () => {
    const saved = await visit();
    pickLook("Byterygon");
    await waitFor(() => expect(saved).toHaveLength(1));
    await act(async () => {
      location.hash = await encodeState({ theme: SHOP });
      window.dispatchEvent(new HashChangeEvent("hashchange"));
      await sleep(50);
    });
    await waitFor(() => expect(nameField().value).toBe("Shop"));
  });

  test("Open a theme: a pasted link, a stock shadcn file with its notes, and a text that is none", async () => {
    await visit();
    const paste = async (text: string) => {
      click(button("Open a theme file or link…"));
      await waitFor(() => expect($('[role="dialog"] textarea')).toBeTruthy());
      type($<HTMLTextAreaElement>('[role="dialog"] textarea')!, text);
      click(button("Open theme"));
    };
    await paste("hello");
    await waitFor(() => expect($('[role="dialog"] [role="alert"]')?.textContent).toContain("Unable to read a theme from this text"));
    click(button("Cancel"));
    await waitFor(() => expect($('[role="dialog"]')).toBeNull());
    await paste(`https://tools.internal/studio/${await encodeState({ theme: SHOP })}`);
    await waitFor(() => expect(nameField()?.value).toBe("Shop"));
    click(button("Themes"));
    await paste(readFileSync(join(import.meta.dirname, "..", "..", "design-tokens", "test", "fixtures", "shadcn-v4.css"), "utf8"));
    await waitFor(() => expect(document.body.textContent).toContain("Opened with changes"));
    expect(styleText()).toContain("--by-radius-md: 10px;");
    expect($("[data-check]")!.dataset["check"]).toBe("fail");
  });

  test("with Advanced on, the dialog shows what was read and the command", async () => {
    localStorage.setItem("byterygon.theme-studio.advanced", "true");
    await visit();
    click(button("Open a theme file or link…"));
    await waitFor(() => expect($('[role="dialog"] textarea')).toBeTruthy());
    type($<HTMLTextAreaElement>('[role="dialog"] textarea')!, readFileSync(join(import.meta.dirname, "..", "..", "design-tokens", "test", "fixtures", "shadcn-v4.css"), "utf8"));
    type($<HTMLInputElement>('input[placeholder="from the source"]')!, "neutral");
    click(button("Read"));
    await waitFor(() => expect(labelled("What was read")!.textContent).toContain("Read as shadcn/ui globals.css"));
    expect(document.body.textContent).toContain("by-tokens import <file> --name neutral");
    click(button("Open theme"));
    await waitFor(() => expect(nameField()?.value).toBe("Neutral"));
    expect($('[aria-label="Advanced"] [aria-selected="true"]')!.textContent).toContain("Checks");
  });

  test("a theme kept by the Studio before this one opens, unsaved work included", async () => {
    localStorage.setItem(STORAGE_KEY, await encodeState({ theme: SHOP, mode: "light", density: "comfortable" }));
    await visit();
    expect(nameField().value).toBe("Shop");
    expect(document.body.textContent).toContain("Started fromByterygon");
    await waitFor(() => expect(keptNames()).toEqual(["shop"]));
  });
});

describe("as a part of a page", () => {
  const view = viewOf(SHOP);
  function Host({ initial, ...props }: { initial: StudioState } & Partial<StudioProps>) {
    const [state, setState] = React.useState(initial);
    give = setState;
    now = state;
    return (
      <div style={{ height: 600 }}>
        <Studio embedded theme={state.theme} view={state.view} onThemeChange={(next) => (reported.push(next), setState(next))} {...props} />
      </div>
    );
  }
  let give: (state: StudioState) => void;
  let now: StudioState;
  let reported: StudioState[] = [];
  beforeEach(() => {
    reported = [];
    document.title = "The page";
  });

  test("it fills its parent and leaves <html>, the address and the title alone", async () => {
    render(<StrictMode><Host initial={{ theme: SHOP, view }} /></StrictMode>);
    click(labelled("Teal"));
    await waitFor(() => expect(reported).toHaveLength(1));
    const { theme, density } = document.documentElement.dataset;
    expect([theme, density, location.hash, document.title]).toEqual([undefined, undefined, "", "The page"]);
    expect($("[data-theme-studio]")!.className).toMatch(/\bh-full\b/);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  test("every edit is reported, the echo keeps the steps back, another theme takes the place", async () => {
    render(<Host initial={{ theme: SHOP, view }} />);
    await settled();
    expect(reported).toEqual([]);
    const field = nameField();
    click(labelled("Teal"));
    await waitFor(() => expect(reported).toHaveLength(1));
    click(byText('[aria-label="Opens in"] button', "Dark"));
    await waitFor(() => expect(reported).toHaveLength(2));
    expect(now.view.mode).toBe("dark");
    expect(nameField()).toBe(field);
    click(labelled("Undo"));
    click(labelled("Undo"));
    await waitFor(() => expect(reported).toHaveLength(3));
    // Undoing everything gives the page exactly the theme it gave.
    expect(reported[2]!.theme).toBe(SHOP);

    act(() => give({ theme: presetTheme(preset("paper")), view: { mode: "light", density: "comfortable" } }));
    expect(nameField().value).toBe("Paper copy");
    expect(labelled<HTMLButtonElement>("Undo")!.disabled).toBe(true);
    await settled();
    expect(reported).toHaveLength(3);
  });

  test("a new theme from the page wins over an edit it has not heard of, which is kept here", async () => {
    render(<Host initial={{ theme: SHOP, view }} />);
    click(labelled("Teal"));
    act(() => give({ theme: presetTheme(preset("paper")), view: { mode: "light", density: "comfortable" } }));
    await settled();
    expect(reported).toEqual([]);
    expect([now.theme["name"], nameField().value, keptNames()]).toEqual(["paper", "Paper copy", ["shop"]]);
  });

  test("an edit made just before the page takes the Studio away is still reported and kept", () => {
    render(<Host initial={{ theme: SHOP, view }} />);
    click(labelled("Violet"));
    unmount();
    expect(reported).toHaveLength(1);
    expect(keptNames()).toEqual(["shop"]);
  });
});
