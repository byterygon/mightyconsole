// The ER diagram (TSK-67, DOC-19 §3.1): what of `db.relations` it draws, the layout, the exported
// SVG, and the tab: keyboard, limits, the list, errors, and answers that come too late.
import { RpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { Toast } from "@/components/ui/toast";
import type { DbConstraintModel, DbRelations, DbTableModel } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { dbTool } from "@/tools/db";
import { DiagramTab } from "@/tools/db/DiagramTab";
import { diagramPlace } from "@/tools/db/diagram-place";
import { buildEr, cardOf, MAX_OUTSIDE, MAX_ROWS, partOf, rowY, tableId } from "@/tools/db/er";
import { erSvg } from "@/tools/db/er-image";
import { type LayoutInput, type LayoutResult, layoutEr } from "@/tools/db/er-layout";
import { treeOf } from "@/tools/db/state";
import { dbTree } from "@/tools/db/tree";
import type { ResourceNode, TabProps } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { DATA, leftovers } from "./support/pseudo";
import { act, axeViolations, byText, cleanup, click, key, render, settle, useLanguage, waitFor } from "./support/render";

const testProfileRecord = (): ProfileRecord => ({ id: "01P", tool: "db", version: 1, name: "orders-prod", createdAt: "x", updatedAt: "x", ...dbTool.profile.defaults() });

const pk = (...columns: string[]): DbConstraintModel => ({ name: "pkey", kind: "primaryKey", columns, definition: "" });
const fk = (name: string, columns: string[], table: string, toColumns = ["id"], schema = "public"): DbConstraintModel => ({ name, kind: "foreignKey", columns, definition: "", references: { schema, table, columns: toColumns } });
const table = (name: string, columns: string[], constraints: DbConstraintModel[] = [], over: Partial<DbTableModel> = {}): DbTableModel => ({
  name,
  kind: "table",
  inherits: [],
  columns: columns.map((c) => ({ name: c.replace("?", ""), typeName: "bigint", nullable: c.endsWith("?") })),
  constraints,
  indexes: [],
  ...over,
});
const relations = (tables: DbTableModel[], over: Partial<DbRelations> = {}): DbRelations => ({ schema: "public", tables, referencedBy: [], ...over });
const id = (name: string, schema = "public") => tableId(schema, name);

const SHOP = relations(
  [
    table("customers", ["id", "email", "country?"], [pk("id")]),
    table("orders", ["id", "customer_id", "placed_at"], [pk("id"), fk("orders_customer", ["customer_id"], "customers")]),
    table("lines", ["order_id", "n", "sku"], [pk("order_id", "n"), fk("lines_order", ["order_id"], "orders")]),
    table("settings", ["key"], [pk("key")]),
  ],
  { referencedBy: [{ schema: "billing", table: "invoices", name: "invoice_order", columns: ["order_id"], toTable: "orders", toColumns: ["id"] }] },
);

const inputOf = (r: DbRelations, direction: "LR" | "TB" = "LR"): LayoutInput => {
  const model = buildEr(r);
  const cards = new Map(model.tables.map((t) => [t.id, cardOf(t, r.schema, "all")]));
  return {
    direction,
    nodes: [...cards].map(([i, c]) => ({ id: i, width: c.width, height: c.height })),
    edges: model.relations.map((x) => ({ id: x.id, source: x.source, target: x.target, sourceY: rowY(cards.get(x.source)!, x.columns[0]), targetY: rowY(cards.get(x.target)!, x.toColumns[0]) })),
  };
};

/** Fails when two cards cover each other. */
function noOverlap(input: LayoutInput, result: LayoutResult) {
  const at = new Map(result.nodes.map((n) => [n.id, n]));
  const boxes = input.nodes.map((n) => ({ ...n, x: at.get(n.id)!.x, y: at.get(n.id)!.y }));
  for (const [i, a] of boxes.entries()) {
    expect(a.x).toBeGreaterThanOrEqual(0);
    expect(a.y).toBeGreaterThanOrEqual(0);
    for (const b of boxes.slice(i + 1)) expect(a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y, `${a.id} over ${b.id}`).toBe(true);
  }
}

describe("the model", () => {
  test("composite, self-referencing and cross-schema keys; one-to-one from a unique key or index", () => {
    const m = buildEr(
      relations([
        table("staff", ["id", "boss_id?"], [pk("id"), fk("staff_boss", ["boss_id"], "staff")]),
        table("parts", ["maker", "code", "badge", "region"], [pk("maker", "code"), fk("parts_region", ["region"], "regions", ["id"], "geo"), fk("parts_badge", ["badge"], "staff")], { indexes: [{ name: "u", unique: true, definition: "btree (badge)" }] }),
        table("stock", ["maker", "code", "bin"], [fk("stock_part", ["code", "maker"], "parts", ["code", "maker"]), pk("bin"), { ...pk("maker", "code"), kind: "unique" }]),
        table("bins", ["maker", "code"], [fk("bins_part", ["maker", "code"], "parts", ["maker", "code"])], { indexes: [{ name: "p", unique: true, definition: "btree (maker) WHERE (code > 0)" }] }),
      ]),
    );
    const of = (name: string) => m.relations.find((r) => r.id.includes(name))!;
    expect(of("staff_boss")).toMatchObject({ source: id("staff"), target: id("staff"), one: false });
    expect(of("stock_part")).toMatchObject({ columns: ["code", "maker"], toColumns: ["code", "maker"], one: true });
    expect(of("bins_part").one).toBe(false);
    expect(of("parts_badge").one).toBe(true);
    expect(m.tables.find((t) => t.name === "stock")!.columns.map((c) => c.references)).toEqual([["parts.maker"], ["parts.code"], []]);
    expect(m.tables.find((t) => t.name === "regions")).toMatchObject({ schema: "geo", outside: true, columns: [] });
    expect(m.tables.find((t) => t.name === "parts")!.columns[3]!.references).toEqual(["geo.regions.id"]);
  });

  test("a key is one-to-one when a unique key is within its columns, not when it is within a unique key", () => {
    const one = (constraints: DbConstraintModel[]) => buildEr(relations([table("a", ["x", "y"], [fk("k", ["x", "y"], "b", ["x", "y"]), ...constraints]), table("b", ["x", "y"])])).relations[0]!.one;
    expect(one([pk("x")])).toBe(true);
    expect(one([])).toBe(false);
    expect(buildEr(SHOP).relations.find((r) => r.source === id("lines"))!.one).toBe(false);
  });

  test("views and partitions are left out; names with dots and quotes stay apart", () => {
    const m = buildEr(
      relations(
        [table("v", ["id"], [], { kind: "view" }), table("log", ["id"], [], { kind: "partitioned table" }), table("log_2026", ["id"], [], { partitionOf: { schema: "public", name: "log" } }), table("a.b", ["id"]), table('"x', ["id"])],
        { referencedBy: [{ schema: "public.a", table: "b", name: "k", columns: ["x"], toTable: "a.b", toColumns: ["id"] }] },
      ),
    );
    expect(m.tables.map((t) => t.name)).toEqual(["log", "a.b", '"x', "b"]);
    expect(new Set(m.tables.map((t) => t.id)).size).toBe(4);
    expect(m.relations[0]).toMatchObject({ source: tableId("public.a", "b"), target: id("a.b") });
  });

  test("a table's neighbours at depth 1 and 2, also over a cycle; picked tables only", () => {
    const m = buildEr(SHOP);
    const names = (scope: Parameters<typeof partOf>[1]) => partOf(m, scope).tables.map((t) => t.name);
    expect(names({ table: "customers", depth: 1 })).toEqual(["customers", "orders"]);
    expect(names({ table: "customers", depth: 2 })).toEqual(["customers", "orders", "lines", "invoices"]);
    expect(names({ tables: ["customers", "lines", "gone"], depth: 1 })).toEqual(["customers", "lines"]);
    expect(partOf(m, { tables: ["customers", "lines"], depth: 1 }).relations).toEqual([]);
    const ring = buildEr(relations([table("a", ["b"], [fk("ab", ["b"], "b")]), table("b", ["a"], [fk("ba", ["a"], "a")])]));
    expect(partOf(ring, { table: "a", depth: 2 }).relations).toHaveLength(2);
  });

  test("tables of other schemas over the limit are left out and counted", () => {
    const many = Array.from({ length: MAX_OUTSIDE + 7 }, (_, i) => ({ schema: `s${i}`, table: "t", name: "k", columns: ["x"], toTable: "hub", toColumns: ["id"] }));
    const part = partOf(buildEr(relations([table("hub", ["id"])], { referencedBy: many })), { depth: 1 });
    expect(part).toMatchObject({ left: 7 });
    expect(part.relations).toHaveLength(MAX_OUTSIDE);
  });

  test("a wide table's card is cut, but keeps its keys", () => {
    const wide = buildEr(relations([table("wide", [...Array.from({ length: 200 }, (_, i) => `c${i}`), "far_id"], [fk("k", ["far_id"], "far"), pk("c0")]), table("far", ["id"])])).tables[0]!;
    const card = cardOf(wide, "public", "all");
    expect(card.rows).toHaveLength(MAX_ROWS + 1);
    expect(card.rows.at(-1)!.name).toBe("far_id");
    expect(card.more).toBe(160);
    expect(rowY(card, "far_id")).toBeLessThan(rowY(card, "c150"));
    expect(cardOf(wide, "public", "keys").rows.map((c) => c.name)).toEqual(["c0", "far_id"]);
  });
});

describe("the layout", () => {
  test("referenced tables come first, edges start and end on their cards' borders at the key's row", () => {
    const input = inputOf(SHOP);
    const result = layoutEr(input);
    const at = new Map(result.nodes.map((n) => [n.id, n]));
    expect(at.get(id("customers"))!.x).toBeLessThan(at.get(id("orders"))!.x);
    expect(at.get(id("orders"))!.x).toBeLessThan(at.get(id("lines"))!.x);
    noOverlap(input, result);
    const edge = input.edges.find((e) => e.source === id("orders"))!;
    const points = result.edges.find((e) => e.id === edge.id)!.points;
    const customers = input.nodes.find((n) => n.id === id("customers"))!;
    expect(points[0]).toEqual({ x: at.get(id("orders"))!.x, y: at.get(id("orders"))!.y + edge.sourceY });
    expect(points.at(-1)).toEqual({ x: at.get(id("customers"))!.x + customers.width, y: at.get(id("customers"))!.y + edge.targetY });
    const down = layoutEr(inputOf(SHOP, "TB"));
    expect(down.nodes.find((n) => n.id === id("customers"))!.y).toBeLessThan(down.nodes.find((n) => n.id === id("orders"))!.y);
  });

  test("a self-reference is a loop at the card's right; two keys between the same tables are two edges; cycles end", () => {
    const input = inputOf(
      relations([
        table("staff", ["id", "boss_id"], [pk("id"), fk("boss", ["boss_id"], "staff")]),
        table("a", ["id", "b1", "b2"], [fk("k1", ["b1"], "b"), fk("k2", ["b2"], "b")]),
        table("b", ["id", "c"], [fk("bc", ["c"], "c")]),
        table("c", ["id", "a"], [fk("ca", ["a"], "a")]),
      ]),
    );
    const result = layoutEr(input);
    noOverlap(input, result);
    expect(result.edges).toHaveLength(5);
    const loop = result.edges.find((e) => e.id.includes("boss"))!.points;
    const staff = result.nodes.find((n) => n.id === id("staff"))!;
    const right = staff.x + input.nodes.find((n) => n.id === id("staff"))!.width;
    expect(loop[0]!.x).toBe(right);
    expect(loop.at(-1)!.x).toBe(right);
    expect(loop[0]!.y).not.toBe(loop.at(-1)!.y);
    expect(Math.min(...loop.map((p) => p.x))).toBe(right);
    expect(result.edges.every((e) => e.points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y)))).toBe(true);
  });

  test("149 tables that reference one are folded into columns after it, not one endless column", () => {
    for (const direction of ["LR", "TB"] as const) {
      const input = inputOf(relations([table("hub", ["id"], [pk("id")]), ...Array.from({ length: 149 }, (_, i) => table(`t${i}`, ["id", "hub_id"], [fk("k", ["hub_id"], "hub")]))]), direction);
      const result = layoutEr(input);
      noOverlap(input, result);
      const span = (axis: "x" | "y") => Math.max(...result.nodes.map((n) => n[axis]));
      expect(span("x") / span("y")).toBeGreaterThan(0.6);
      expect(span("x") / span("y")).toBeLessThan(4);
      const hub = result.nodes.find((n) => n.id === id("hub"))!;
      const axis = direction === "LR" ? "x" : "y";
      expect(result.nodes.every((n) => n === hub || n[axis] > hub[axis])).toBe(true);
      expect(result.edges).toHaveLength(149);
    }
  });

  test("150 tables without relations fill rows, not one column", () => {
    const input = inputOf(relations(Array.from({ length: 150 }, (_, i) => table(`t${i}`, ["id", "a", "b"]))));
    const result = layoutEr(input);
    noOverlap(input, result);
    const width = Math.max(...result.nodes.map((n) => n.x));
    const height = Math.max(...result.nodes.map((n) => n.y));
    expect(width / height).toBeGreaterThan(0.7);
    expect(width / height).toBeLessThan(4);
  });
});

/** Answers each layout when the test says so; the app's Worker is a bundle of its own. */
class FakeWorker {
  static all: FakeWorker[] = [];
  static auto = true;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  input: LayoutInput | null = null;
  ended = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(input: LayoutInput) {
    this.input = structuredClone(input);
    if (FakeWorker.auto) queueMicrotask(() => this.answer());
  }
  answer() {
    this.onmessage?.({ data: { result: layoutEr(this.input!) } });
  }
  terminate() {
    this.ended = true;
  }
}

function setup(answer: DbRelations | (() => Promise<DbRelations>), params: Record<string, unknown> = { schema: "public" }) {
  const read = vi.fn(typeof answer === "function" ? answer : async () => answer);
  const fake = createFakeServices();
  (fake.services.client as unknown as Record<string, unknown>)["db"] = { relations: read };
  const props: TabProps = {
    tab: { id: "t1", tool: "db", profileId: "01P", title: "Diagram", pinned: false, kind: "db.diagram", params },
    profile: testProfileRecord(),
    connId: "c1",
    client: fake.services.client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    navigate: vi.fn(),
  };
  const ui = (over: Partial<TabProps> = {}) => (
    <ServicesContext.Provider value={fake.services}>
      <Toast>
        <DiagramTab {...props} {...over} />
      </Toast>
    </ServicesContext.Provider>
  );
  return { read, props, ui };
}

const node = (name: string, schema = "public") => document.querySelector<HTMLButtonElement>(`[data-node="${CSS.escape(id(name, schema))}"]`);
const pane = () => document.querySelector<HTMLElement>("[data-testid=db-diagram-pane]");
const button = (text: string) => [...document.querySelectorAll<HTMLElement>("button, [role=menuitem], [role=menuitemradio]")].find((b) => b.textContent?.trim() === text) ?? null;
const drawn = (name: string) => waitFor(() => node(name) !== null, `the card of ${name}`);

describe("the tab", () => {
  beforeEach(() => {
    FakeWorker.all = [];
    FakeWorker.auto = true;
    vi.stubGlobal("Worker", FakeWorker);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("draws the cards with their keys and types; the pane has the table's keys both ways", async () => {
    const { ui, read, props } = setup(SHOP);
    const { container } = render(ui());
    await drawn("orders");
    expect(read).toHaveBeenCalledWith({ connId: "c1", schema: "public", tables: null });
    expect(container.querySelector("header p")!.textContent).toBe("orders-prod · 4 tables · 3 relations");
    expect(node("orders")!.getAttribute("aria-label")).toBe("orders, 3 columns");
    expect(node("orders")!.querySelector('[data-column="customer_id"] [data-key]')!.getAttribute("data-key")).toBe("fk");
    expect(node("customers")!.querySelector('[data-column="country"]')!.textContent).toBe("countrybigintNULL");
    expect(node("invoices", "billing")!.hasAttribute("data-dashed")).toBe(true);
    expect([...container.querySelectorAll('[data-slot="diagram-canvas"] li')].map((x) => x.textContent)).toContain("billing.invoices.order_id references orders.id");
    await click(node("orders"));
    expect(pane()!.textContent).toContain("customer_id → customers");
    expect(pane()!.textContent).toContain("billing.invoices.order_id");
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Show neighbours"));
    expect(props.openTab).toHaveBeenCalledWith(diagramPlace({ schema: "public", table: "orders", depth: 1 }));
  });

  test("an edge ends in many at the referencing table, in one at the referenced table", async () => {
    const { ui } = setup(relations([table("a", ["b_id"], [fk("k", ["b_id"], "b")]), table("b", ["id"], [pk("id")])]));
    render(ui());
    await drawn("a");
    const edge = document.querySelector('[data-slot="diagram-canvas-edge"]')!;
    // The path starts at the referencing table.
    const start = Number(/^M\s*(-?[\d.]+)/.exec(edge.getAttribute("d")!)![1]);
    expect(start).toBe(parseFloat(node("a")!.style.left));
    expect(edge.getAttribute("marker-start")).toMatch(/-many\)$/);
    expect(edge.getAttribute("marker-end")).toMatch(/-one\)$/);
  });

  test("keyboard: arrows follow a key, Enter opens the table's query, Escape closes the pane", async () => {
    const { ui, props } = setup(SHOP);
    render(ui());
    await drawn("orders");
    node("orders")!.focus();
    await key("ArrowLeft");
    expect(document.activeElement).toBe(node("customers"));
    await key("ArrowRight");
    expect(document.activeElement).toBe(node("orders"));
    await click(node("orders"));
    expect(pane()).not.toBeNull();
    await key("Enter", {}, node("orders"));
    expect(props.openTab).toHaveBeenCalledWith(expect.objectContaining({ kind: "db.query", params: expect.objectContaining({ sql: 'SELECT * FROM "public"."orders" LIMIT 1000;' }) }));
    await key("Escape", {}, node("orders"));
    expect(pane()).toBeNull();
  });

  test("List is the text alternative, with the keys of every table", async () => {
    // jsdom has no layout: every row is in view.
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1000);
    const { ui } = setup(SHOP);
    const { container } = render(ui());
    await drawn("orders");
    await click(button("List"));
    const rows = () => [...container.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent));
    await waitFor(() => rows().length >= 5, "the rows");
    expect(rows()).toContainEqual(["orders", "3", "customer_id → customers", "lines.order_id; billing.invoices.order_id"]);
    expect(rows()).toContainEqual(["settings", "1", "—", "—"]);
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Diagram"));
    await drawn("orders");
  });

  test("more than 150 tables: nothing is laid out, the list has them all, and a subset can be chosen", async () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(10_000);
    const big = relations([...Array.from({ length: 150 }, (_, i) => table(`t${i}`, ["id"], [pk("id")])), table("child", ["id", "t0_id"], [fk("k", ["t0_id"], "t0")])]);
    const { ui, props } = setup(big);
    const { container } = render(ui());
    await waitFor(() => byText("151 tables are more than one diagram shows") !== null, "the limit");
    expect(FakeWorker.all).toHaveLength(0);
    expect(await axeViolations(container)).toEqual([]);
    await click(button("List"));
    await waitFor(() => container.querySelectorAll("tbody tr").length >= 151, "every table in the list");
    cleanup();

    const one = setup(big, { schema: "public", table: "child", depth: 1 });
    render(one.ui());
    await drawn("child");
    expect(document.querySelectorAll('[data-slot="diagram-canvas-node"]')).toHaveLength(2);
    expect(props.navigate).toHaveBeenCalledWith(expect.objectContaining({ kind: "db.diagram", params: expect.objectContaining({ view: "list" }) }), { replace: true });
  });

  test("exactly 150 tables are drawn", async () => {
    const { ui } = setup(relations(Array.from({ length: 150 }, (_, i) => table(`t${i}`, ["id"]))));
    render(ui());
    await drawn("t149");
    expect(document.querySelectorAll('[data-slot="diagram-canvas-node"]')).toHaveLength(150);
  });

  test("an answer or a layout of the schema before is never drawn", async () => {
    FakeWorker.auto = false;
    const answers: Record<string, (r: DbRelations) => void> = {};
    const s = setup(SHOP);
    s.read.mockImplementation(((input: { schema: string }) => new Promise<DbRelations>((resolve) => (answers[input.schema] = resolve))) as never);
    let show: (schema: string) => void = () => {};
    function Moving() {
      const [schema, set] = useState("public");
      show = set;
      return s.ui({ tab: { ...s.props.tab, params: { schema } } });
    }
    render(<Moving />);
    await settle();
    answers["public"]!(SHOP);
    await settle();
    expect(FakeWorker.all).toHaveLength(1);
    act(() => show("geo"));
    await settle();
    // The Worker of the old schema is ended, and its answer, already on its way, is dropped.
    expect(FakeWorker.all[0]!.ended).toBe(true);
    act(() => FakeWorker.all[0]!.answer());
    expect(document.querySelector('[data-slot="diagram-canvas-node"]')).toBeNull();
    // The old schema's second answer comes after the new one's.
    answers["geo"]!({ schema: "geo", tables: [table("regions", ["id"])], referencedBy: [] });
    await settle();
    act(() => FakeWorker.all.at(-1)!.answer());
    expect(node("regions", "geo")).not.toBeNull();
    act(() => FakeWorker.all[0]!.answer());
    expect(node("regions", "geo")).not.toBeNull();
  });

  test("a schema's answer that comes after the next schema's changes nothing", async () => {
    const asked: Record<string, { resolve(r: DbRelations): void; reject(e: Error): void }> = {};
    const s = setup(SHOP);
    s.read.mockImplementation(((input: { schema: string }) => new Promise<DbRelations>((resolve, reject) => (asked[input.schema] = { resolve, reject }))) as never);
    let show: (schema: string) => void = () => {};
    function Moving() {
      const [schema, set] = useState("public");
      show = set;
      return s.ui({ tab: { ...s.props.tab, params: { schema } } });
    }
    render(<Moving />);
    await settle();
    act(() => show("geo"));
    await settle();
    asked["geo"]!.resolve({ schema: "geo", tables: [table("regions", ["id"])], referencedBy: [] });
    await waitFor(() => node("regions", "geo") !== null, "the new schema");
    // Asked first, answered last.
    asked["public"]!.resolve(SHOP);
    await settle();
    expect(node("orders")).toBeNull();
    expect(node("regions", "geo")).not.toBeNull();
    expect(document.querySelector("[data-testid=db-diagram-loading]")).toBeNull();
  });

  test("a new layout keeps the focus and a moved view; another direction is fitted again", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(3000);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(3000);
    const s = setup(SHOP);
    render(s.ui());
    await drawn("orders");
    const zoom = () => document.querySelector('[data-slot="diagram-canvas-zoom"]')!.textContent;
    const choose = async (now: string, next: string) => {
      await click(button(now));
      await click(button(next));
    };
    await key("+", {}, node("orders"));
    expect(zoom()).toBe("120 %");
    const card = node("orders")!;
    FakeWorker.auto = false;
    await choose("All columns", "Keys only");
    // Until the Worker answers, the old drawing stays; then the same card has the new columns.
    expect(node("orders")).toBe(card);
    expect(card.querySelector('[data-column="placed_at"]')).not.toBeNull();
    act(() => card.focus());
    act(() => FakeWorker.all.at(-1)!.answer());
    expect(card.querySelector('[data-column="placed_at"]')).toBeNull();
    expect(document.activeElement).toBe(card);
    expect(zoom()).toBe("120 %");

    // A refresh that finds another table.
    s.read.mockResolvedValueOnce({ ...SHOP, tables: [...SHOP.tables, table("new", ["id"])] });
    await click(button("Refresh"));
    act(() => card.focus());
    act(() => FakeWorker.all.at(-1)!.answer());
    expect(node("new")).not.toBeNull();
    expect(document.activeElement).toBe(card);
    expect(zoom()).toBe("120 %");

    await choose("Left to right", "Top to bottom");
    expect(zoom()).toBe("120 %");
    act(() => FakeWorker.all.at(-1)!.answer());
    expect(zoom()).toBe("100 %");
  });

  test("the tables to pick from come while the dialog is open, also when nothing had read the tree", async () => {
    const s = setup(SHOP, { schema: "public", tables: ["orders"] });
    let list: (tables: unknown[]) => void = () => {};
    const schema = { schemas: async () => ["public"], tables: () => new Promise((resolve) => (list = resolve)), columns: async () => [] };
    Object.assign((s.props.client as unknown as { db: object }).db, { schema });
    render(s.ui({ connId: "c-pick" }));
    await drawn("orders");
    await click(document.querySelector('[aria-label="Diagram actions"]'));
    await click(button("Pick tables…"));
    await click(document.querySelector("[role=dialog] [role=combobox]"));
    const options = () => [...document.querySelectorAll("[role=option]")].map((o) => o.textContent);
    expect(options()).toEqual(["orders"]);
    list([{ schema: "public", name: "customers", kind: "table" }, { schema: "public", name: "orders", kind: "table" }, { schema: "public", name: "v", kind: "view" }]);
    await waitFor(() => options().length === 2, "the schema's tables");
    expect(options()).toEqual(["customers", "orders"]);
  });

  test("a refresh with the same answer does not lay out again; a failed one keeps the diagram", async () => {
    const s = setup(SHOP);
    render(s.ui());
    await drawn("orders");
    s.read.mockResolvedValueOnce(structuredClone(SHOP));
    await click(button("Refresh"));
    await settle();
    expect(FakeWorker.all).toHaveLength(1);
    s.read.mockRejectedValueOnce(new Error("the connection is closed"));
    await click(button("Refresh"));
    await waitFor(() => byText("the connection is closed") !== null, "the error");
    expect(node("orders")).not.toBeNull();
  });

  test("a lock not had in time can be tried again; a schema the login may not use cannot", async () => {
    const refusal = (message: string, code: string, retryable: boolean) => new RpcError("Unavailable", message, { retryable, details: { kind: "Remote", system: "db", message, retryable, remote: { code } } });
    const s = setup(SHOP);
    s.read.mockRejectedValueOnce(refusal("another session has locked a table this reads: try again when it is done", "55P03", true));
    render(s.ui());
    await waitFor(() => button("Retry") !== null, "Retry");
    expect(document.body.textContent).toContain("55P03");
    await click(button("Retry"));
    await drawn("orders");
    cleanup();

    const no = setup(SHOP);
    no.read.mockRejectedValue(refusal("the login has no USAGE on the schema geo", "42501", false));
    const { container } = render(no.ui());
    await waitFor(() => byText("the login has no USAGE on the schema geo") !== null, "the refusal");
    expect(document.body.textContent).toContain("42501");
    expect(button("Retry")).toBeNull();
    expect(document.querySelector("[aria-busy=true]")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a layout that fails says so, and the list still works", async () => {
    FakeWorker.auto = false;
    const { ui } = setup(SHOP);
    render(ui());
    await waitFor(() => FakeWorker.all.length === 1, "the Worker");
    act(() => FakeWorker.all[0]!.onerror!({ message: "out of memory" }));
    expect(document.body.textContent).toContain("The diagram could not be laid out");
    await click(button("List"));
    expect(document.querySelector("table")).not.toBeNull();
  });

  test("a schema without tables says so", async () => {
    const { ui } = setup(relations([table("v", ["id"], [], { kind: "view" })]));
    render(ui());
    await waitFor(() => byText("No tables in public") !== null, "the empty state");
  });

  test("names are drawn as text; the SVG is well formed, escaped and points nowhere outside", async () => {
    const evil = '<img src=x onerror="alert(1)">&\u0001]]>';
    const { ui } = setup(relations([table(evil, ["</text><script>x</script>", "ref?"], [fk("k", ["ref"], "customers")]), table("customers", ["id"], [pk("id")])]));
    let file: Blob | null = null;
    vi.stubGlobal("URL", Object.assign(class extends URL {}, { createObjectURL: (b: Blob) => ((file = b), "blob:x"), revokeObjectURL: () => {} }));
    let name = "";
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      name = this.download;
    });
    const { container } = render(ui());
    await drawn("customers");
    expect(node(evil)!.textContent).toContain(evil);
    expect(container.querySelector("img, script")).toBeNull();
    await click(button("Export…"));
    await click(button("Export"));
    await waitFor(() => file !== null, "the file");
    expect(name).toBe("public-diagram.svg");
    const text = await file!.text();
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    expect(doc.querySelector("script, img, image, use, foreignObject, style, a")).toBeNull();
    expect([...doc.querySelectorAll("title")].map((x) => x.textContent)).toContain(evil.replace("\u0001", "\u{FFFD}"));
    for (const el of doc.querySelectorAll("*")) for (const a of el.attributes) if (a.name !== "xmlns") expect(a.value, a.name).not.toMatch(/https?:|data:|javascript:|url\((?!#)/i);
    // Every marker an edge uses is in the file.
    const used = [...text.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!);
    expect(used.length).toBeGreaterThan(0);
    for (const u of used) expect(doc.getElementById(u)).not.toBeNull();
  });

  test("the part in view is the file's view box", () => {
    const root = document.createElement("div");
    document.body.append(root);
    const [t] = buildEr(SHOP).tables;
    const card = cardOf(t!, "public", "all");
    const svg = erSvg(root, [{ id: "a", label: "a", x: 24, y: 24, width: card.width, height: card.height, card }], [], { title: "x", more: String, null: "NULL" }, { x: -5, y: 10, width: 300, height: 200 });
    expect(svg).toMatchObject({ width: 300, height: 200 });
    expect(svg.text).toContain('viewBox="-5 10 300 200"');
    root.remove();
  });

  test("Vietnamese", async () => {
    await useLanguage("vi");
    try {
      const { ui } = setup(SHOP);
      const { container } = render(ui());
      await drawn("orders");
      expect(container.querySelector("header h2")!.textContent).toBe("Sơ đồ của public");
      expect(container.querySelector("header p")!.textContent).toContain("4 bảng · 3 quan hệ");
    } finally {
      await useLanguage("en");
    }
  });

  test("no text of the interface is left out of the translations", async () => {
    await useLanguage("pseudo");
    try {
      const { ui } = setup(SHOP);
      const { container } = render(ui());
      await drawn("orders");
      await click(node("orders"));
      expect(leftovers(container, [...DATA, "public", "billing", "customers", "customer_id", "orders", "order_id", "lines", "invoices", "settings", "email", "country", "placed_at", "sku", "key", "bigint", "NULL", "prod", "billing.invoices", "order_id → orders", "customer_id → customers", "billing.invoices.order_id", "lines.order_id", "orders-prod", "public.orders"])).toEqual([]);
    } finally {
      await useLanguage("en");
    }
  });

  test("the menu of a schema and of a table opens it, a view's does not; so does the palette", async () => {
    const state = treeOf("c9");
    state.schemas = ["app", "geo"];
    state.tables.set("app", { items: [{ schema: "app", name: "orders", kind: "table" }, { schema: "app", name: "v", kind: "view" }] } as never);
    const tree = dbTree(testProfileRecord(), "c9");
    const all = (nodes: readonly ResourceNode[]): ResourceNode[] => nodes.flatMap((n) => [n, ...all(n.children ?? [])]);
    const opened = vi.fn();
    const run = (nodeId: string) => all(tree).find((n) => n.id === nodeId)?.actions?.find((a) => a.label === "Show diagram")?.run({ value: "", updateProfile: async () => undefined, openTab: opened, notify: () => undefined });
    void run("01P/s/app");
    void run("01P/t/app/orders");
    expect(opened.mock.calls.map(([o]) => o)).toEqual([diagramPlace({ schema: "app" }), diagramPlace({ schema: "app", table: "orders" })]);
    expect(all(tree).filter((n) => n.label === "v").flatMap((n) => n.actions ?? [])).toEqual([]);
    dbTool.actions!.find((a) => a.id === "show-diagram")!.run({ openTab: opened, connId: "c9" } as never);
    expect(opened).toHaveBeenLastCalledWith(diagramPlace({ schema: "app" }));
  });

  test("its place in the tree: the schema, or the table", () => {
    const p = testProfileRecord();
    expect(dbTool.nodeOfTab(diagramPlace({ schema: "a.b" }), p)).toEqual(["01P/s/a.b"]);
    expect(dbTool.nodeOfTab(diagramPlace({ schema: "public", table: "orders" }), p).at(-1)).toBe("01P/t/public/orders");
    expect(diagramPlace({ schema: "public", table: "orders" }).title).toBe("Diagram · orders");
  });
});
