// The blocks: whole interfaces built from the components (src/blocks). Each renders, normal and with
// the stress content, without axe violations and with token classes only; the places the design rules
// point at exist; and a contained block keeps its popups in its own box.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, describe, expect, test } from "vitest";
import { blocks, type Block } from "@/blocks";
import { BLOCK_SHELL, buildRegistry, PACKAGE_ROOT, shipSource } from "../scripts/registry.ts";
import { checkClasses } from "./conventions.ts";
import { click, press, waitFor } from "./interact.ts";
import { act, axeViolations, classesIn, cleanup, render } from "./render.tsx";

const dir = join(PACKAGE_ROOT, "src", "blocks");
const files = buildRegistry();
const item = (name: string) => JSON.parse(files.get(`${name}.json`)!) as Record<string, any>;
const block = (id: Block["id"]) => blocks.find((entry) => entry.id === id)!;

/** A block as the previews show it. */
async function show(entry: Block, props: { long?: boolean; contained?: boolean } = { contained: true }, theme: "light" | "dark" = "light") {
  const Component = entry.component;
  const { container } = render(<Component {...entry.preview} {...props} />, { theme });
  await settle();
  return container;
}

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));

/** Whether a popup stopped the page from scrolling. */
const locked = () => [document.documentElement, document.body].some((element) => /hidden/.test(`${element.style.overflow} ${element.style.overflowX} ${element.style.overflowY}`));

/** Writes a value as typing it does (React listens to the native input event). */
async function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  act(() => void input.dispatchEvent(new Event("input", { bubbles: true })));
  await settle();
}

const button = (root: ParentNode, name: string) => [...root.querySelectorAll<HTMLElement>("button")].find((element) => element.textContent === name)!;

afterEach(cleanup);

describe.each(blocks.map((entry) => [entry.id, entry] as const))("%s", (id, entry) => {
  test.each([
    ["normal", "light", false],
    ["long", "dark", true],
  ] as const)("renders without axe violations, with token classes only (%s content, %s)", async (_name, theme, long) => {
    const container = await show(entry, { contained: true, long }, theme);
    expect(await axeViolations(container)).toEqual([]);
    expect((await checkClasses([...classesIn(container)].filter((name) => name !== "group/row"))).errors).toEqual([]);
  });

  test("shows an 80-character name only when asked", async () => {
    const text = (container: HTMLElement) => container.innerHTML.includes("eighty-characters-long");
    expect(text(await show(entry))).toBe(false);
    cleanup();
    expect(text(await show(entry, { contained: true, long: true }))).toBe(true);
  });

  test("has every place the design rules point at", async () => {
    const root = (await show(entry)).querySelector('[data-slot="block"]')!;
    for (const place of entry.places) expect(root.querySelector(place.selector), `${place.rule}: ${place.selector}`).not.toBeNull();
  });

  test("ships as a registry:block item in the components folder", () => {
    const shipped = item(id);
    const source = readFileSync(join(dir, `${id}.tsx`), "utf8");
    expect(shipped.type).toBe("registry:block");
    expect(shipped.files).toEqual([{ path: `components/${id}.tsx`, type: "registry:component", content: shipSource(source, id, { block: true }).content }]);
    expect(shipped.files[0].content).not.toMatch(/@\/blocks\//);
    expect(shipped.registryDependencies).toContain(`@byterygon/${BLOCK_SHELL}`);
    expect(shipped.meta.block.components).toEqual(entry.components);
    expect(source).not.toMatch(/\bfetch\(|XMLHttpRequest|WebSocket|https?:\/\/|apps\//);
    for (const file of ["llms.txt", "llms-full.txt"]) expect(files.get(file)).toContain(`[${id}](${id}.json)`);
    expect(files.get("llms-full.txt")).toContain(shipped.files[0].content.trimEnd());
  });

  test("follows sections the guidelines have", () => {
    const guidelines = readFileSync(join(PACKAGE_ROOT, "../../docs/design/guidelines.md"), "utf8");
    expect(entry.guidelines.length).toBeGreaterThan(0);
    for (const section of entry.guidelines) expect(guidelines).toContain(`\n### ${section} `);
  });
});

describe("the blocks", () => {
  test("the list has every block file, and nothing else is in the folder", () => {
    expect(readdirSync(dir).sort()).toEqual([...blocks.map((entry) => `${entry.id}.tsx`), `${BLOCK_SHELL}.tsx`, "blocks.ts", "index.ts"].sort());
  });

  test("only a block may import a block", () => {
    const source = 'import { BlockFrame } from "@/blocks/block-shell";\n';
    expect(shipSource(source, "block-x", { block: true }).registryDependencies).toEqual([`@byterygon/${BLOCK_SHELL}`]);
    expect(() => shipSource(source, "button")).toThrow(/imports @\/blocks\/block-shell/);
  });

  test("a contained sheet or dialog stays in the block, leaves the page usable and the focus alone", async () => {
    for (const [id, role] of [["block-form", "dialog"], ["block-delete", "alertdialog"]] as const) {
      const container = await show(block(id));
      const popup = container.querySelector(`[data-slot="block"] [role="${role}"]`);
      expect(popup, id).not.toBeNull();
      expect(popup!.contains(document.activeElement), id).toBe(false);
      expect(popup!.closest("[data-theme]")).toBe(container);
      expect(container.getAttribute("aria-hidden")).toBeNull();
      // An Escape pressed elsewhere on the page is not the preview's; one inside it closes it.
      act(() => void document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
      expect(container.querySelector(`[role="${role}"]`), id).not.toBeNull();
      await act(async () => {
        popup!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      expect(container.querySelector(`[role="${role}"]`), id).toBeNull();
      cleanup();
    }
  });

  test("on its own, a dialog goes to the body and is modal, as in an app", async () => {
    const container = await show(block("block-delete"), {});
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    const popup = document.querySelector('[role="alertdialog"]')!;
    expect(popup.closest("[data-theme]")!.getAttribute("data-theme")).toBe("light");
    await waitFor(() => expect(popup.contains(document.activeElement)).toBe(true));
  });

  test("the filters narrow the table, and Clear filters brings the rows back", async () => {
    const container = await show(block("block-table"));
    const rows = () => container.querySelectorAll("tbody tr").length;
    expect(rows()).toBe(15);
    const search = container.querySelector<HTMLInputElement>('input[aria-label="Search services"]')!;
    await type(search, "orders");
    expect(rows()).toBe(2);
    await type(search, "nothing like this");
    expect(rows()).toBe(0);
    await click(button(container, "Clear filters"));
    expect(rows()).toBe(15);
  });

  test("the level filter keeps the errors", async () => {
    const container = await show(block("block-logs"));
    await click(button(container, "Errors"));
    expect([...container.querySelectorAll('[data-part="level"]')].map((element) => element.textContent)).toEqual(["Error"]);
  });

  test("Save reports a wrong port at its field and saves once it is right", async () => {
    const saved: unknown[] = [];
    const { BlockForm, sampleNewService } = await import("@/blocks/block-form");
    const { container } = render(<BlockForm contained defaultOpen defaultValues={sampleNewService} onSave={(service) => saved.push(service)} />);
    await settle();
    expect(container.querySelector('[data-part="field-error"]')).toBeNull();
    await click(button(container, "Save"));
    await settle();
    expect(container.querySelector('[data-part="field-error"]')!.textContent).toContain("between 1 and 65535");
    expect(saved).toEqual([]);
    await type(document.activeElement as HTMLInputElement, "invoices.shop.example:8080");
    await settle();
    await click(button(container, "Save"));
    await settle();
    expect(saved).toEqual([{ ...sampleNewService, address: "invoices.shop.example:8080" }]);
  });

  test("Delete stays off until the name is typed", async () => {
    const deleted: string[] = [];
    const { BlockDelete } = await import("@/blocks/block-delete");
    const { container } = render(<BlockDelete contained defaultOpen onDelete={(name) => deleted.push(name)} />);
    await settle();
    const action = () => button(container, "Delete service") as HTMLButtonElement;
    const off = () => action().disabled || action().getAttribute("aria-disabled") === "true";
    expect(off()).toBe(true);
    await type(container.querySelector<HTMLInputElement>('[data-part="confirm-name"]')!, "mail-sender");
    expect(off()).toBe(false);
    await click(action());
    expect(deleted).toEqual(["mail-sender"]);
  });

  test("a select in a contained block leaves the page around it scrolling; on its own it locks it, as before", async () => {
    const open = async (contained: boolean) => {
      const container = await show(block("block-table"), { contained });
      await press(container.querySelector('button[aria-label="Status"]')!);
      await waitFor(() => expect(document.querySelector('[data-slot="select-popup"]')).not.toBeNull());
      await settle();
      const now = locked();
      cleanup();
      await settle();
      return now;
    };
    expect(await open(true)).toBe(false);
    expect(await open(false)).toBe(true);
  });

  test("a menu in a contained block does not lock the page either", async () => {
    const container = await show(block("block-detail"));
    await press(container.querySelector('[aria-label="More actions"]')!);
    await waitFor(() => expect(container.querySelector('[role="menu"]')).not.toBeNull());
    await settle();
    expect(locked()).toBe(false);
  });

  test("eight previews on one page: no main or h1 of their own, a heading each, and every landmark told apart", async () => {
    const { container } = render(blocks.map(({ id, component: Component, preview }) => <Component key={id} {...preview} contained />));
    await settle();
    expect(container.querySelectorAll("main, h1").length).toBe(0);
    const roots = [...container.querySelectorAll('[data-slot="block"]')];
    expect(roots.length).toBe(blocks.length);
    for (const root of roots) expect(root.querySelector("h2")).not.toBeNull();
    const names = [...container.querySelectorAll('aside, nav, section[aria-label], [role="region"]')].map((element) => element.getAttribute("aria-label") ?? element.id);
    expect(names.filter((name, index) => name !== "" && names.indexOf(name) !== index)).toEqual([]);
  });

  test("on its own, a block is the page: one main, one h1", async () => {
    for (const entry of blocks) {
      const container = await show(entry, {});
      expect([container.querySelectorAll('[data-slot="sidebar-inset"]').length, container.querySelectorAll("h1").length], entry.id).toEqual([1, 1]);
      cleanup();
    }
  });

  test("a preview's sheet makes what it covers inert, and closing it gives it back", async () => {
    const container = await show(block("block-form"));
    const covered = () => button(container, "Add service").closest("[inert]") !== null;
    expect(covered()).toBe(true);
    expect(button(container, "Save").closest("[inert]")).toBeNull();
    await click(button(container, "Cancel"));
    expect(covered()).toBe(false);
  });

  test("a checked form with a long name never saves by itself", async () => {
    const { BlockForm, sampleNewService } = await import("@/blocks/block-form");
    const saved: unknown[] = [];
    let again = () => {};
    const Host = () => {
      const [, setCount] = useState(0);
      again = () => setCount((count) => count + 1);
      return <BlockForm contained long checked defaultOpen defaultValues={{ ...sampleNewService }} onSave={(service) => saved.push(service)} />;
    };
    const { container } = render(<Host />);
    await settle();
    await type(container.querySelector<HTMLInputElement>('[aria-invalid="true"]')!, "invoices.shop.example:8080");
    act(() => again());
    await settle();
    expect(saved).toEqual([]);
    await click(button(container, "Cancel"));
    await settle();
    expect(saved).toEqual([]);
  });

  test("narrow, the settings page steps back to the list of sections", async () => {
    const observe = globalThis.ResizeObserver;
    const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetWidth")!;
    globalThis.ResizeObserver = class {
      private readonly run: ResizeObserverCallback;
      constructor(run: ResizeObserverCallback) {
        this.run = run;
      }
      observe() {
        this.run([], this as unknown as ResizeObserver);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 640 });
    try {
      const container = await show(block("block-settings"));
      expect(container.querySelector('[data-part="title"]')!.textContent).toBe("Appearance");
      expect(await axeViolations(container)).toEqual([]);
      const { errors } = await checkClasses(classesIn(container));
      expect(errors).toEqual([]);
      await click(button(container.querySelector('[data-slot="breadcrumb"]')!, "Settings"));
      expect([...container.querySelectorAll('ul[aria-label^="Settings sections"] button')].length).toBe(4);
      await click(button(container, "Network"));
      expect(container.querySelector('[data-part="title"]')).not.toBeNull();
    } finally {
      globalThis.ResizeObserver = observe;
      Object.defineProperty(HTMLElement.prototype, "offsetWidth", width);
    }
  });
});
