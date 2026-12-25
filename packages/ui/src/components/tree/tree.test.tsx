import { act, useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { $, $$, click, focus, honoursReducedMotion, key } from "../../../test/interact.ts";
import { axeViolations, cleanup, render } from "../../../test/render.tsx";
import { flattenTree, guidesFor, Tree, type TreeNode } from "./tree";

afterEach(cleanup);

const nodes: TreeNode[] = [
  {
    id: "public",
    label: "public",
    children: [
      { id: "orders", label: "orders", children: [{ id: "orders.id", label: "id", meta: "bigint" }] },
      { id: "customers", label: "customers" },
    ],
  },
  { id: "audit", label: "audit", hasChildren: true },
];

const tree = () => $<HTMLDivElement>('[role="tree"]')!;
const items = () => $$('[role="treeitem"]');
const labels = () => items().map((item) => item.textContent);
const active = () => document.getElementById(tree().getAttribute("aria-activedescendant")!);

describe("Tree", () => {
  test("size: small rows by default, medium rows (Fluent's medium tree item) on request, loading rows included", () => {
    render(<Tree nodes={[...nodes, { id: "busy", label: "busy", loading: true }]} defaultExpanded={["public", "busy"]} aria-label="Schema" />);
    for (const row of items()) expect(row.className).toContain("h-control-sm");
    cleanup();
    render(<Tree nodes={[...nodes, { id: "busy", label: "busy", loading: true }]} defaultExpanded={["public", "busy"]} size="medium" aria-label="Schema" />);
    expect(items().length).toBeGreaterThan(3);
    for (const row of items()) {
      expect(row.className).toContain("h-control-md");
      expect(row.className).not.toContain("h-control-sm");
      expect(row.dataset["size"]).toBe("medium");
    }
  });

  test("ticks while rows are chosen, and where a drag would land", async () => {
    const { container } = render(<Tree nodes={[{ id: "a", label: "a", checked: true }, { id: "b", label: "b", checked: false }, { id: "c", label: "c" }]} drop={{ id: "b", at: "before" }} aria-label="Rows" />);
    expect(items().map((i) => i.getAttribute("aria-checked"))).toEqual(["true", "false", null]);
    expect($$('[data-slot="tree-tick"]')).toHaveLength(2);
    expect($('[data-slot="tree-drop"]')!.closest("[role=treeitem]")!.getAttribute("data-node")).toBe("b");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("Alt and an arrow is left to the app", () => {
    render(<Tree nodes={nodes} aria-label="Schema" />);
    const before = active();
    tree().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", altKey: true, bubbles: true }));
    expect(active()).toBe(before);
  });

  test("a named tree of treeitems with level, position and expanded state", async () => {
    const { container } = render(<Tree nodes={nodes} defaultExpanded={["public"]} aria-label="Schema" />);
    expect(tree().getAttribute("aria-label")).toBe("Schema");
    expect(tree().tabIndex).toBe(0);
    expect(labels()).toEqual(["public", "orders", "customers", "audit"]);
    const [pub, orders, customers, audit] = items();
    expect(pub!.getAttribute("aria-expanded")).toBe("true");
    expect(orders!.getAttribute("aria-level")).toBe("2");
    expect(orders!.getAttribute("aria-posinset")).toBe("1");
    expect(orders!.getAttribute("aria-setsize")).toBe("2");
    expect(orders!.getAttribute("aria-expanded")).toBe("false");
    expect(customers!.hasAttribute("aria-expanded")).toBe(false);
    expect(audit!.getAttribute("aria-expanded")).toBe("false");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("arrow keys move, open and close; Home, End and type-ahead jump", async () => {
    render(<Tree nodes={nodes} aria-label="Schema" />);
    await focus(tree());
    expect(active()!.textContent).toBe("public");
    await key("ArrowRight");
    expect(labels()).toEqual(["public", "orders", "customers", "audit"]);
    await key("ArrowRight");
    expect(active()!.textContent).toBe("orders");
    await key("ArrowRight");
    await key("ArrowRight");
    expect(active()!.textContent).toBe("idbigint");
    await key("ArrowLeft");
    expect(active()!.textContent).toBe("orders");
    await key("ArrowLeft");
    expect(labels()).toEqual(["public", "orders", "customers", "audit"]);
    await key("End");
    expect(active()!.textContent).toBe("audit");
    await key("Home");
    expect(active()!.textContent).toBe("public");
    await key("c");
    expect(active()!.textContent).toBe("customers");
    await key("ArrowLeft");
    expect(active()!.textContent).toBe("public");
  });

  test("Space selects, Enter selects and runs onAction, a click selects, the chevron toggles", async () => {
    const onAction = vi.fn();
    const onSelectedChange = vi.fn();
    render(<Tree nodes={nodes} defaultExpanded={["public"]} onAction={onAction} onSelectedChange={onSelectedChange} aria-label="Schema" />);
    await focus(tree());
    await key("ArrowDown");
    await key(" ");
    expect(onSelectedChange).toHaveBeenLastCalledWith("orders", expect.objectContaining({ id: "orders" }), { reason: "space" });
    expect(items()[1]!.getAttribute("aria-selected")).toBe("true");
    await key("Enter");
    expect(onAction).toHaveBeenLastCalledWith(expect.objectContaining({ id: "orders" }), { modifiers: { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } });
    await key("Enter", document.activeElement, { ctrlKey: true });
    expect(onAction.mock.lastCall?.[1]).toMatchObject({ modifiers: { ctrlKey: true } });
    await click(items()[2]!);
    expect(items()[2]!.getAttribute("aria-selected")).toBe("true");
    await click(items()[1]!.querySelector('[data-slot="tree-chevron"]')!);
    expect(labels()).toEqual(["public", "orders", "idbigint", "customers", "audit"]);
  });

  test("onSelectedChange says how the node was selected: a click (with its modifiers), Space, Enter or the context menu", async () => {
    const onSelectedChange = vi.fn();
    render(<Tree nodes={nodes} defaultExpanded={["public"]} onSelectedChange={onSelectedChange} aria-label="Schema" />);
    const reason = () => onSelectedChange.mock.lastCall?.[2] as { reason: string; modifiers?: { ctrlKey: boolean; metaKey: boolean } };
    await focus(tree());
    await key("ArrowDown");
    // Arrows move without selecting.
    expect(onSelectedChange).not.toHaveBeenCalled();
    await key(" ");
    expect(reason()).toEqual({ reason: "space" });
    await key("Enter");
    expect(reason()).toEqual({ reason: "enter", modifiers: { ctrlKey: false, metaKey: false, shiftKey: false, altKey: false } });
    await click(items()[2]!);
    expect(reason()).toMatchObject({ reason: "click", modifiers: { ctrlKey: false, metaKey: false } });
    await act(async () => void items()[3]!.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true })));
    expect(reason()).toMatchObject({ reason: "click", modifiers: { ctrlKey: true } });
    await act(async () => void items()[1]!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 })));
    expect(reason()).toEqual({ reason: "contextmenu" });
  });

  test("a node's action button sits at the row's end; its click neither selects the row nor runs onAction", async () => {
    const onAction = vi.fn();
    const onSelectedChange = vi.fn();
    const onButton = vi.fn();
    const withAction = [{ id: "orders", label: "orders", meta: "table", action: <button type="button" tabIndex={-1} aria-label="Open orders in new tab" onClick={onButton} /> }];
    render(<Tree nodes={withAction} onAction={onAction} onSelectedChange={onSelectedChange} aria-label="Schema" />);
    const button = document.querySelector<HTMLButtonElement>('[aria-label="Open orders in new tab"]')!;
    expect(button.closest('[data-slot="tree-action"]')).not.toBeNull();
    await click(button);
    await act(async () => void button.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })));
    expect(onButton).toHaveBeenCalledTimes(1);
    expect(onSelectedChange).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
  });

  test("scrollTo makes a node the active row without moving focus, once per seq, and waits for a node that is not shown yet", async () => {
    type Props = { expanded: string[]; to: { id: string; seq: number } | null };
    let set: (next: Props) => void = () => {};
    function Host() {
      const [props, setProps] = useState<Props>({ expanded: [], to: null });
      set = setProps;
      return <Tree nodes={nodes} expanded={props.expanded} scrollTo={props.to} aria-label="Schema" />;
    }
    render(<Host />);
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    // orders is inside public, which is closed: nothing happens until it shows.
    await act(async () => set({ expanded: [], to: { id: "orders", seq: 1 } }));
    expect(active()!.textContent).toBe("public");
    await act(async () => set({ expanded: ["public"], to: { id: "orders", seq: 1 } }));
    expect(active()!.textContent).toBe("orders");
    expect(document.activeElement).toBe(outside);
    outside.remove();
  });

  test("a right click selects its row first, so a context menu acts on that row", async () => {
    const onSelectedChange = vi.fn();
    render(<Tree nodes={nodes} defaultExpanded={["public"]} defaultSelected="orders" onSelectedChange={onSelectedChange} aria-label="Schema" />);
    const customers = items().find((i) => i.textContent === "customers")!;
    // A right click fires contextmenu, never click.
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    await act(async () => void customers.dispatchEvent(event));
    expect(onSelectedChange).toHaveBeenLastCalledWith("customers", expect.objectContaining({ id: "customers" }), { reason: "contextmenu" });
    expect(items().find((i) => i.textContent === "customers")!.getAttribute("aria-selected")).toBe("true");
    expect(event.defaultPrevented).toBe(false);
  });

  test("lazy children: the app loads on expand, a loading row shows, then the children; an error row retries", async () => {
    function Lazy({ onRetry }: { onRetry: () => void }) {
      const [audit, setAudit] = useState<Partial<TreeNode>>({ hasChildren: true });
      return (
        <Tree
          nodes={[{ id: "audit", label: "audit", ...audit }]}
          onExpandedChange={(_, node, open) => {
            if (open && node.id === "audit") setAudit({ loading: true });
          }}
          onRetry={onRetry}
          aria-label="Lazy"
        />
      );
    }
    const onRetry = vi.fn();
    const { container } = render(<Lazy onRetry={onRetry} />);
    await focus(tree());
    await key("ArrowRight");
    const loading = $('[data-slot="tree-loading"]')!;
    expect(loading.textContent).toBe("Loading…");
    expect(items()[0]!.getAttribute("aria-busy")).toBe("true");
    expect(await axeViolations(container)).toEqual([]);
    cleanup();

    render(<Tree nodes={[{ id: "s", label: "staging", error: "Could not load schemas" }]} defaultExpanded={["s"]} onRetry={onRetry} aria-label="Failed" />);
    expect($('[data-slot="tree-error"]')!.textContent).toBe("Could not load schemasRetry");
    const retry = $<HTMLButtonElement>('[data-slot="tree-retry"]')!;
    expect(retry.tabIndex).toBe(-1);
    await click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
    await focus(tree());
    await key("ArrowDown");
    await key("Enter");
    expect(onRetry).toHaveBeenCalledTimes(2);
  });

  test("virtualized: 5,000 rows render only a window, and the keyboard scrolls the active row into it", async () => {
    const many: TreeNode[] = Array.from({ length: 5000 }, (_, i) => ({ id: `t${i}`, label: `table_${i}` }));
    render(<Tree nodes={many} aria-label="Tables" />);
    expect(items().length).toBeLessThan(60);
    await focus(tree());
    await key("End");
    expect(active()!.textContent).toBe("table_4999");
    expect(tree().scrollTop).toBeGreaterThan(0);
    await act(async () => {
      tree().scrollTop = 0;
      tree().dispatchEvent(new Event("scroll"));
    });
    expect(active()).not.toBeNull();
  });

  test("filter matches a node's keywords too, without showing them", () => {
    render(<Tree nodes={[{ id: "a", label: "POST /payments", keywords: "Create a payment createPayment" }, { id: "b", label: "GET /users" }]} filter="createpay" aria-label="Endpoints" />);
    expect(labels()).toEqual(["POST /payments"]);
  });

  test("filter keeps matches and their ancestors; disabled nodes cannot be selected", async () => {
    render(<Tree nodes={[...nodes, { id: "x", label: "archive", disabled: true }]} filter="id" aria-label="Schema" />);
    expect(labels()).toEqual(["public", "orders", "idbigint"]);
    cleanup();
    const onSelectedChange = vi.fn();
    render(<Tree nodes={[{ id: "x", label: "archive", disabled: true }]} onSelectedChange={onSelectedChange} aria-label="Disabled" />);
    expect(items()[0]!.getAttribute("aria-disabled")).toBe("true");
    await click(items()[0]!);
    expect(onSelectedChange).not.toHaveBeenCalled();
    cleanup();
    render(<Tree nodes={[]} aria-label="Empty" />);
    expect($('[data-slot="tree-empty"]')!.textContent).toBe("No items");
  });

  test("flattenTree lists only visible rows", () => {
    expect(flattenTree(nodes, new Set(["public"])).map((row) => row.key)).toEqual(["public", "orders", "customers", "audit"]);
    expect(flattenTree(nodes, new Set()).map((row) => row.key)).toEqual(["public", "audit"]);
  });

  test("indent guides: each row draws one line per ancestor level, under that ancestor's chevron, loading rows included", () => {
    render(<Tree nodes={[...nodes, { id: "busy", label: "busy", loading: true }]} defaultExpanded={["public", "orders", "busy"]} aria-label="Schema" />);
    const guides = (label: string) => [...items().find((item) => item.textContent?.startsWith(label))!.querySelectorAll<HTMLElement>('[data-slot="tree-guide"]')];
    expect(guides("public")).toHaveLength(0);
    expect(guides("orders")).toHaveLength(1);
    expect(guides("id").map((guide) => guide.style.insetInlineStart)).toEqual(["calc(var(--by-space-inline-sm) + 0.5 * var(--by-size-icon-md))", "calc(var(--by-space-inline-sm) + 1.5 * var(--by-size-icon-md))"]);
    expect(guides("id").every((guide) => guide.getAttribute("aria-hidden") === "true")).toBe(true);
    expect(guides("Loading")).toHaveLength(1);
  });

  test("guides end in an L on a node's last child and stop below it", () => {
    const deep: TreeNode[] = [
      { id: "a", label: "a", children: [{ id: "a1", label: "a1" }, { id: "a2", label: "a2", children: [{ id: "a2x", label: "a2x" }, { id: "a2y", label: "a2y" }] }] },
      { id: "b", label: "b" },
    ];
    const rows = flattenTree(deep, new Set(["a", "a2"]));
    const shape = (key: string) => guidesFor(rows.find((row) => row.key === key)!.lineage, null).map((g) => (g === null ? " " : g.end ? "L" : "|")).join("");
    expect(rows.map((row) => `${row.key}:${shape(row.key)}`)).toEqual(["a:", "a1:|", "a2:L", "a2x: |", "a2y: L", "b:"]);
    render(<Tree nodes={deep} defaultExpanded={["a", "a2"]} aria-label="Deep" />);
    const guides = (label: string) => [...items().find((item) => item.textContent === label)!.querySelectorAll<HTMLElement>('[data-slot="tree-guide"]')];
    expect(guides("a2x")).toHaveLength(1);
    expect(guides("a2x")[0]!.style.insetInlineStart).toBe("calc(var(--by-space-inline-sm) + 1.5 * var(--by-size-icon-md))");
    expect(guides("a2y")[0]!.hasAttribute("data-end")).toBe(true);
    expect(guides("a1")[0]!.hasAttribute("data-end")).toBe(false);
  });

  test("the active row's parent draws its guide stronger, and only that guide", async () => {
    render(<Tree nodes={nodes} defaultExpanded={["public", "orders"]} aria-label="Schema" />);
    const strong = () => $$('[data-slot="tree-guide"][data-strong]').map((guide) => guide.closest('[role="treeitem"]')!.textContent);
    await focus(tree());
    expect(strong()).toEqual([]);
    await key("ArrowDown");
    expect(active()!.textContent).toBe("orders");
    expect(strong()).toEqual(["orders", "idbigint", "customers"]);
    await key("ArrowDown");
    expect(active()!.textContent).toBe("idbigint");
    expect(strong()).toEqual(["idbigint"]);
  });

  test("a long meta gives way to the label only where the node says so", () => {
    render(<Tree nodes={[{ id: "a", label: "shape", meta: "geometry(Point,4326)", metaShrinks: true }, { id: "b", label: "id", meta: "bigint" }]} aria-label="Columns" />);
    const [long, short] = $$('[data-slot="tree-meta"]');
    expect([long!.className.includes("truncate"), long!.className.includes("shrink-0")]).toEqual([true, false]);
    expect([short!.className.includes("truncate"), short!.className.includes("shrink-0")]).toEqual([false, true]);
  });

  test("honours reduced motion", () => {
    render(<Tree nodes={nodes} defaultExpanded={["public"]} aria-label="Schema" />);
    expect(honoursReducedMotion($$("[data-slot^='tree']"))).toEqual([]);
  });
});
