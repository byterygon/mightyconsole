// The site in jsdom: every page draws, going around, the theme shared by the four parts, copying,
// the search, and an example that fails.
import { type ReactElement, act } from "react";
import { type Root, createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { App } from "../src/app.tsx";
import { DATA } from "../src/data.ts";
import { Guard } from "../src/stage.tsx";
import { PRESETS, presetTheme, stateHash } from "../src/studio-adapter.tsx";
import { choiceOf, presetChoice, scopedCss } from "../src/theme.ts";
import { blockPath, blocks } from "../src/blocks.ts";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.getAnimations ??= () => [];
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
// Nothing comes into view by itself; a page's own example is always drawn.
globalThis.IntersectionObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof IntersectionObserver;
window.matchMedia ??= ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })) as unknown as typeof window.matchMedia;

let root: Root | undefined;
let container: HTMLElement;
beforeEach(() => {
  localStorage.clear();
  history.replaceState(null, "", "#/");
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container.remove();
  document.head.querySelectorAll("style").forEach((style) => style.remove());
  vi.restoreAllMocks();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function render(element: ReactElement) {
  root = createRoot(container);
  await act(async () => {
    root!.render(element);
    await sleep(0);
  });
}
async function go(path: string) {
  await act(async () => {
    history.replaceState(null, "", path.startsWith("#") ? path : `#${path}`);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    await sleep(0);
  });
}
async function until(check: () => void) {
  const start = Date.now();
  for (;;) {
    try {
      return check();
    } catch (error) {
      if (Date.now() - start > 5000) throw error;
      await act(() => sleep(20));
    }
  }
}
const $ = <T extends Element = HTMLElement>(selector: string) => document.body.querySelector<T>(selector);
const byText = (selector: string, text: string) => [...document.body.querySelectorAll<HTMLElement>(selector)].find((element) => element.textContent?.trim() === text);
const click = (element: Element | null | undefined) => {
  if (!element) throw new Error("nothing to click");
  return act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await sleep(0);
  });
};
const styleOf = (name: string) => document.head.querySelector(`style[data-site-style="${name}"]`)?.textContent ?? "";

describe("pages", () => {
  test("every component's page draws its example and its sections", async () => {
    await render(<App />);
    for (const c of DATA.components) {
      await go(`/components/${c.name}`);
      expect($("main h1")?.textContent, c.name).toBe(c.title);
      expect($("main")?.textContent, c.name).not.toContain("Unable to draw");
      const titles = [...document.querySelectorAll("main h2.s-h2")].map((h) => h.textContent);
      expect(titles, c.name).toEqual(expect.arrayContaining(["Example", "When to use it", "Properties", "Keyboard and accessibility", "Install"]));
      expect($(`[data-example="${c.examples.realistic.id}"]`)?.childElementCount, c.name).toBeGreaterThan(0);
    }
  }, 120_000);

  test("every block's page, and the list and rules pages", async () => {
    await render(<App />);
    for (const block of blocks) {
      await go(blockPath(block.id));
      expect($("main h1")?.textContent).toBe(block.title);
      expect($('main .s-view [data-slot="block"]'), block.id).not.toBeNull();
    }
    for (const chapter of DATA.rules) {
      await go(`/rules/${chapter.id}`);
      expect($("main h1")?.textContent).toBe(chapter.title);
    }
    await go("/components");
    expect(document.querySelectorAll("main .s-card").length).toBe(DATA.components.length);
  }, 60_000);

  test("an address without a page says so and offers a way on", async () => {
    await render(<App />);
    await go("/components/kanban");
    expect($("main h1")?.textContent).toBe("No page at components/kanban");
    await go("/rules/99");
    expect($("main h1")?.textContent).toBe("No rule 99");
  });

  test("going to a page moves the keyboard to its heading", async () => {
    await render(<App />);
    expect(document.activeElement).toBe(document.body);
    await go("/components/button");
    expect(document.activeElement).toBe($("main h1"));
    await go("/components/button/states");
    expect(document.activeElement?.textContent).toBe("States");
  });

  test("a link without a section goes to the top of the same page; Back keeps its place", async () => {
    await render(<App />);
    for (const [section, page] of [["/rules/2.3", "/rules/2"], ["/components/button/states", "/components/button"]] as const) {
      await go(section);
      const scroller = $("main .s-scroll")!;
      scroller.scrollTop = 500;
      await go(page);
      expect($("main .s-scroll"), page).toBe(scroller);
      expect(scroller.scrollTop, page).toBe(0);
    }
    const scroller = $("main .s-scroll")!;
    await act(async () => {
      location.hash = "/components/button/states";
      await sleep(20);
    });
    scroller.scrollTop = 500;
    await act(async () => {
      history.back();
      await sleep(50);
    });
    expect(location.hash).toBe("#/components/button");
    expect(scroller.scrollTop).toBe(500);
  });

  test("the list is filtered by group and words, and says when nothing is left", async () => {
    await render(<App />);
    await go("/components");
    await click([...document.querySelectorAll(".s-side button")].find((b) => b.textContent?.startsWith("Menus")));
    expect(document.querySelectorAll("main .s-card").length).toBe(DATA.components.filter((c) => c.group === "Menus").length);
    const field = $<HTMLInputElement>('input[aria-label="Search components"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, "zzyzx");
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect($(".s-none")?.textContent).toContain("No components match zzyzx");
    await click(byText("button", "Clear filters"));
    expect(document.querySelectorAll("main .s-card").length).toBe(DATA.components.length);
  });
});

describe("the chosen theme", () => {
  test("a scoped theme looks only at its own light or dark", () => {
    const css = scopedCss(presetChoice("midnight").theme, "data-stage");
    const selectors = [...css.matchAll(/^([^\s/@}][^{}]*)\{/gm)].flatMap((m) => m[1]!.split(",").map((s) => s.trim()));
    expect(selectors).toContain('[data-stage][data-stage][data-theme="dark"]');
    expect(selectors.filter((s) => !/^\[data-stage\]\[data-stage\](\[[^\]]+\]|\.\w+)?$/.test(s))).toEqual([]);
  });

  test("the frame keeps the default look; examples and the page's popups take the theme", async () => {
    const midnight = PRESETS.find((p) => p.name === "midnight")!;
    await render(<App initial={{ theme: presetTheme(midnight), view: { mode: "dark", density: "compact" } }} />);
    await go("/components/dialog");
    expect($("header button[title]")?.textContent).toBe(midnight.label);
    expect(styleOf("frame")).toBe(scopedCss(presetChoice("default").theme, "data-site-frame"));
    expect(styleOf("stage")).toBe(scopedCss(presetTheme(midnight), "data-stage"));
    expect(document.documentElement.dataset).toMatchObject({ theme: "dark", density: "compact" });
    expect($("[data-stage]")?.dataset).toMatchObject({ theme: "dark", density: "compact" });
    expect($("main")?.dataset).toMatchObject({ theme: "light" });
  });

  test("a preset is known by its content, a changed one keeps its name", () => {
    const paper = presetTheme(PRESETS.find((p) => p.name === "paper")!);
    expect(choiceOf(structuredClone(paper))).toMatchObject({ preset: "paper", name: "Paper" });
    expect(choiceOf({ ...paper, name: "Shop green" })).toMatchObject({ preset: null, name: "Shop green" });
  });

  test("an edit in the Studio is the theme of the other parts, with no Apply", async () => {
    await render(<App />);
    await go("/themes");
    const name = $<HTMLInputElement>('input[aria-label="Theme name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(name, "Shop green");
      name.dispatchEvent(new Event("input", { bubbles: true }));
      await sleep(0);
      name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    });
    await until(() => expect($("header button[title]")?.textContent).toBe("Shop green"));
    // The Studio goes on with the edit: it does not start again.
    expect($('input[aria-label="Theme name"]')).toBe(name);
    // The page stays the site's: its look, its title, its address.
    expect($(".s-studio")?.dataset).toMatchObject({ theme: "light" });
    expect($(".s-studio [data-theme-studio]")?.dataset["themeStudio"]).toBe("embedded");
    expect([document.title, location.hash]).toEqual(["Themes · Byterygon UI", "#/themes"]);
    await go("/components/button");
    expect($("header button[title]")?.textContent).toBe("Shop green");
    expect(location.hash).toBe("#/components/button");
    expect(document.head.querySelector("style[data-studio-theme]")).toBeNull();
  });

  test("the frame's light or dark is kept for the next visit", async () => {
    await render(<App />);
    await click(byText("header button", "Dark"));
    expect($("[data-site-frame]")?.dataset["theme"]).toBe("dark");
    act(() => root!.unmount());
    await render(<App />);
    expect($("[data-site-frame]")?.dataset["theme"]).toBe("dark");
  });

  test("a share link opens the Studio with its theme", async () => {
    const theme = { ...presetTheme(PRESETS.find((p) => p.name === "slate")!), name: "From a link" };
    await render(<App />);
    await go(await stateHash(theme, { mode: "dark", density: "comfortable" }));
    await until(() => expect($<HTMLInputElement>('input[aria-label="Theme name"]')?.value).toBe("From a link"));
    expect(location.hash).toBe("#/themes");
    expect($("header button[title]")?.textContent).toBe("From a link");
  });
});

describe("search", () => {
  test("Ctrl+K opens it, arrows choose, Enter goes there", async () => {
    await render(<App />);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }));
      await sleep(0);
    });
    const input = $<HTMLInputElement>('input[aria-label="Search the site"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "delete dialog");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const selected = () => $('[role="option"][aria-selected="true"]');
    const first = selected()?.textContent;
    expect(first).toContain("Delete dialog");
    const press = (key: string) => act(async () => void input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })));
    await press("ArrowDown");
    expect(selected()?.textContent).not.toBe(first);
    expect(input.getAttribute("aria-activedescendant")).toBe(selected()?.id);
    await press("ArrowUp");
    await press("Enter");
    await until(() => expect(location.hash).toBe("#/blocks/delete"));
    await until(() => expect($("main h1")?.textContent).toBe("Delete dialog"));
  });
});

describe("copying", () => {
  test("copies the install command", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    await render(<App />);
    await go("/components/button");
    await click(byText("button", "Copy install command"));
    expect(writeText).toHaveBeenCalledWith("shadcn add @byterygon/button");
    await until(() => expect(document.body.textContent).toContain("Copied"));
  });

  test("a refused clipboard says so and selects the text", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: () => Promise.reject(new Error("denied")) } });
    document.execCommand = () => false;
    await render(<App />);
    await go("/components/button");
    await click($('button[aria-label="Copy button.example.tsx"]'));
    await until(() => expect($('main [role="alert"]')?.textContent).toContain("Unable to copy. The text is selected, press Ctrl+C."));
    expect(getSelection()?.toString()).toContain("export function ButtonRealistic");
  });
});

test("an example that throws leaves the page alone", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = () => {
    throw new Error("no");
  };
  await render(
    <p>
      <Guard>
        <Broken />
      </Guard>
      The rest
    </p>,
  );
  expect(container.textContent).toContain("Unable to draw this example. The rest of the page is not affected.");
  expect(container.textContent).toContain("The rest");
});
