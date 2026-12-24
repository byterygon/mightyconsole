// Schema compare (TSK-69, DOC-19 §3.3): the DDL from two models, both sides on one diagram, and
// the tab: what is asked for, which way it goes, late answers, errors and the snapshots.
import { RpcError } from "@byterygon/ambidex";
import { act, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { NoticeContext } from "@/app/page";
import { ConnectionList } from "@/app/sidebar/ConnectionList";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { DbColumnModel, DbComparison, DbConstraintModel, DbSchemaModel, DbSnapshotInfo, DbTableModel } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { MemoryStorage } from "@/profiles/storage";
import { dbTool } from "@/tools/db";
import { compareDiagram, definitionOf } from "@/tools/db/compare";
import { compareDdl } from "@/tools/db/compare-ddl";
import { comparePlace, type CompareParams } from "@/tools/db/compare-place";
import { CompareTab } from "@/tools/db/CompareTab";
import { tableId } from "@/tools/db/er";
import { type LayoutInput, layoutEr } from "@/tools/db/er-layout";
import { connected, dbTreeData, released, treeOf } from "@/tools/db/state";
import { dbTree } from "@/tools/db/tree";
import type { ResourceNode, TabProps } from "@/tools/types";
import { comparison } from "./support/db-compare";
import { createFakeServices } from "./support/fake-services";
import { DATA, leftovers } from "./support/pseudo";
import { axeViolations, byText, cleanup, click, dialogWith, render, settle, type, useLanguage, waitFor } from "./support/render";

const col = (name: string, typeName = "integer", over: Partial<DbColumnModel> = {}): DbColumnModel => ({ name, typeName, nullable: true, ...over });
const pk = (...columns: string[]): DbConstraintModel => ({ name: "pkey", kind: "primaryKey", columns, definition: `PRIMARY KEY (${columns.join(", ")})` });
const fk = (name: string, column: string, table: string, schema = "public"): DbConstraintModel => ({ name, kind: "foreignKey", columns: [column], definition: `FOREIGN KEY (${column}) REFERENCES ${table}(id)`, references: { schema, table, columns: ["id"] } });
const table = (name: string, columns: DbColumnModel[], over: Partial<DbTableModel> = {}): DbTableModel => ({ name, kind: "table", inherits: [], columns, constraints: [], indexes: [], ...over });
const schema = (tables: DbTableModel[], name = "public"): DbSchemaModel => ({ schema: name, tables });

const OLD = schema([
  table("coupons", [col("id")], { constraints: [pk("id")] }),
  table("customers", [col("id"), col("country", "character(2)")], { constraints: [pk("id")] }),
  table("orders", [col("id"), col("customer_id"), col("notes", "text")], { constraints: [fk("orders_customer", "customer_id", "customers"), pk("id")], indexes: [{ name: "orders_ix", unique: false, definition: "btree (id)" }] }),
]);
const NEW = schema([
  table("customers", [col("id"), col("country", "text")], { constraints: [pk("id")] }),
  table("orders", [col("id"), col("customer_id"), col("store_id")], { constraints: [fk("orders_customer", "customer_id", "customers"), fk("orders_store", "store_id", "stores"), pk("id")], indexes: [{ name: "orders_ix", unique: false, definition: "btree (id DESC)" }] }),
  table("stores", [col("id", "integer", { nullable: false })], { constraints: [pk("id")] }),
]);
const SHOP = comparison(OLD, NEW);
const ddl = (from: DbSchemaModel, to: DbSchemaModel) => compareDdl(comparison(from, to), { from: "A", to: "B" });
/** The statements, without the head and the transaction around them. */
const statements = (from: DbSchemaModel, to: DbSchemaModel) => ddl(from, to).text.split(/^SET LOCAL search_path.*\n/m)[1]?.split("COMMIT;")[0]?.trim().split("\n") ?? [];

const OTHER = "tables of other schemas that inherit from this one lose the column too";

describe("the DDL", () => {
  test("turns From into To, in an order that runs; what removes something is marked", () => {
    expect(statements(OLD, NEW)).toEqual([
      'DROP INDEX "public"."orders_ix"; -- DESTRUCTIVE',
      'DROP TABLE "public"."coupons"; -- DESTRUCTIVE',
      `ALTER TABLE "public"."orders" DROP COLUMN "notes"; -- DESTRUCTIVE: ${OTHER}`,
      'CREATE TABLE "public"."stores" (',
      '  "id" integer NOT NULL',
      ");",
      'ALTER TABLE "public"."customers" ALTER COLUMN "country" TYPE text USING "country"::text; -- converts every row: check the values first',
      'ALTER TABLE "public"."orders" ADD COLUMN "store_id" integer;',
      'CREATE INDEX "orders_ix" ON "public"."orders" USING btree (id DESC);',
      'ALTER TABLE "public"."stores" ADD CONSTRAINT "pkey" PRIMARY KEY (id);',
      'ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_store" FOREIGN KEY (store_id) REFERENCES stores(id);',
    ]);
    const out = ddl(OLD, NEW);
    expect(out.destructive).toBe(3);
    expect(out.destructiveLines.map((n) => out.text.split("\n")[n - 1])).toEqual(out.text.split("\n").filter((l) => l.includes("-- DESTRUCTIVE")));
    expect(out.text).toMatch(/^-- Generated by Mightyconsole to read\. It was not applied\.\n/);
    expect(out.text).toContain("Not compared: view definitions, triggers");
    for (const what of ["row security", "UNLOGGED", "storage options"]) expect(out.text).toContain(what);
  });

  test("the other way round removes what the first way adds", () => {
    const back = statements(NEW, OLD);
    expect(back[0]).toBe('ALTER TABLE "public"."orders" DROP CONSTRAINT "orders_store"; -- DESTRUCTIVE');
    expect(back).toContain('DROP TABLE "public"."stores"; -- DESTRUCTIVE');
    expect(back.some((l) => l.startsWith('CREATE TABLE "public"."coupons"'))).toBe(true);
    // A cast to a shorter string would cut text off in silence.
    expect(back.find((l) => l.includes("country"))).not.toContain("USING");
  });

  test("names cannot leave their quotes or a comment", () => {
    const evil = 'x"; DROP TABLE a; --\nDROP TABLE b;';
    const out = compareDdl(comparison(schema([], evil), schema([table(evil, [col(evil)]), table("v", [], { kind: "view" })], "b")), { from: `one\nDROP TABLE c;`, to: "two\r\nDROP TABLE d;" });
    const head = out.text.split("BEGIN;")[0]!;
    for (const line of head.split("\n")) expect(line === "" || line.startsWith("-- "), line).toBe(true);
    expect(out.text).toContain(`CREATE TABLE "x""; DROP TABLE a; --\nDROP TABLE b;"."x""; DROP TABLE a; --\nDROP TABLE b;" (`);
    expect(out.notGenerated).toBe(1);
  });

  test("the foreign keys of a retyped or replaced key are dropped first and added last", () => {
    const model = (type: string) => schema([table("a", [col("id", type)], { constraints: [pk("id")] }), table("b", [col("a_id", type)], { constraints: [fk("b_a", "a_id", "a")] })]);
    const lines = statements(model("integer"), model("bigint"));
    expect(lines[0]).toBe('ALTER TABLE "public"."b" DROP CONSTRAINT "b_a"; -- DESTRUCTIVE');
    expect(lines.at(-1)).toBe('ALTER TABLE "public"."b" ADD CONSTRAINT "b_a" FOREIGN KEY (a_id) REFERENCES a(id);');
    expect(lines).toHaveLength(4);
  });

  test("views and another partitioning are named, not written", () => {
    const out = ddl(schema([table("v", [col("a")], { kind: "view" }), table("p", [col("a")])]), schema([table("v", [col("b")], { kind: "view" }), table("p", [col("a")], { kind: "partitioned table", partitionKey: "HASH (a)" })]));
    expect(out.notGenerated).toBe(2);
    expect(out.text).toContain('-- NOT GENERATED: view "v" differs');
    expect(out.text).not.toContain("BEGIN;");
  });
});

const seq = (name: string): Partial<DbColumnModel> => ({ clause: `DEFAULT nextval('${name}'::regclass)`, nullable: false });
const identity: Partial<DbColumnModel> = { clause: "GENERATED ALWAYS AS IDENTITY", nullable: false };
const T = 'ALTER TABLE "public"."t"';
const at = (lines: string[], start: string) => {
  const i = lines.findIndex((l) => l.startsWith(start));
  expect(i, `${start} in\n${lines.join("\n")}`).toBeGreaterThanOrEqual(0);
  return i;
};

// Each was run on PostgreSQL 17 with rows in the tables; these keep what made it work.
describe("the DDL and the rows", () => {
  test("identity to serial: the sequence is made after the identity's went, and starts after the rows", () => {
    const lines = statements(schema([table("t", [col("id", "integer", identity)])]), schema([table("t", [col("id", "integer", seq("t_id_seq"))])]));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toBe(`${T} ALTER COLUMN "id" DROP IDENTITY;`);
    expect(lines[1]).toMatch(/^CREATE SEQUENCE IF NOT EXISTS t_id_seq;/);
    expect(lines[2]).toBe(`${T} ALTER COLUMN "id" SET DEFAULT nextval('t_id_seq'::regclass);`);
    expect(lines[3]).toMatch(/^SELECT setval\(s\.seqrelid, .* FROM "public"\."t" AS t, pg_sequence AS s WHERE s\.seqrelid = 't_id_seq'::regclass .* HAVING /);
    // The way the sequence goes says which value is its last.
    expect(lines[3]).toContain('CASE WHEN s.seqincrement > 0 THEN max(t."id") ELSE min(t."id") END)');
    expect(lines[3]).toContain('THEN max(t."id") >= coalesce(pg_sequence_last_value(s.seqrelid), s.seqstart) ELSE min(t."id") <= coalesce(');
  });

  test("serial to identity: the old sequence is let go, the new one starts after the rows", () => {
    const lines = statements(schema([table("t", [col("id", "integer", seq("t_id_seq"))])]), schema([table("t", [col("id", "integer", identity)])]));
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^ALTER SEQUENCE t_id_seq OWNED BY NONE;/);
    expect(lines[1]).toBe(`${T} ALTER COLUMN "id" DROP DEFAULT;`);
    expect(lines[2]).toBe(`${T} ALTER COLUMN "id" ADD GENERATED ALWAYS AS IDENTITY;`);
    expect(lines[3]).toContain(`WHERE s.seqrelid = pg_get_serial_sequence('"public"."t"', 'id')::regclass `);
  });

  test("a renamed serial table or column keeps the sequence the new default needs", () => {
    const id = col("id", "integer", seq("t_id_seq"));
    const renamed = statements(schema([table("t", [id])]), schema([table("u", [id])]));
    expect(at(renamed, "ALTER SEQUENCE t_id_seq OWNED BY NONE")).toBeLessThan(at(renamed, 'DROP TABLE "public"."t"'));
    expect(renamed.some((l) => l.startsWith("CREATE SEQUENCE"))).toBe(false);
    const column = statements(schema([table("t", [id])]), schema([table("t", [{ ...id, name: "key" }])]));
    expect(at(column, "ALTER SEQUENCE t_id_seq OWNED BY NONE")).toBeLessThan(at(column, `${T} DROP COLUMN "id"`));
  });

  const p = (tables: Partial<DbTableModel>, ...columns: DbColumnModel[]) => table("p", columns, tables);
  const parent = { schema: "public", name: "p" };
  const generated = (by: number) => col("g", "integer", { clause: `GENERATED ALWAYS AS ((a * ${by})) STORED` });

  test("a generated column's new expression: gone from the parent and the child before the parent adds it", () => {
    const under: Partial<DbTableModel>[] = [{ partitionOf: parent, partitionBound: "FOR VALUES IN (1)" }, { inherits: [parent] }];
    for (const over of under) {
      const model = (by: number) => schema([p(over.partitionOf ? { kind: "partitioned table", partitionKey: "LIST (a)" } : {}, col("a"), generated(by)), table("t", [col("a"), generated(by)], over)]);
      expect(statements(model(2), model(3))).toEqual([
        `ALTER TABLE "public"."p" DROP COLUMN "g"; -- DESTRUCTIVE: ${OTHER}`,
        // A partition has no children but its own partitions, which have its columns.
        `${T} DROP COLUMN IF EXISTS "g"; -- DESTRUCTIVE${over.partitionOf ? "" : `: ${OTHER}`}`,
        'ALTER TABLE "public"."p" ADD COLUMN "g" integer GENERATED ALWAYS AS ((a * 3)) STORED;',
      ]);
    }
  });

  test("a generated column goes before the column it is made of, and comes after", () => {
    const gone = statements(schema([table("t", [col("a"), generated(2), col("z")])]), schema([table("t", [col("z")])]));
    expect(gone).toEqual([`${T} DROP COLUMN "g"; -- DESTRUCTIVE: ${OTHER}`, `${T} DROP COLUMN "a"; -- DESTRUCTIVE: ${OTHER}`]);
    // Its own definition is the same, but the type of `a` cannot change under it.
    const lines = statements(schema([table("t", [col("a"), generated(2)])]), schema([table("t", [col("a", "bigint"), generated(2)])]));
    expect(at(lines, `${T} DROP COLUMN "g"`)).toBeLessThan(at(lines, `${T} ALTER COLUMN "a" TYPE bigint`));
    expect(at(lines, `${T} ALTER COLUMN "a" TYPE bigint`)).toBeLessThan(at(lines, `${T} ADD COLUMN "g"`));
    expect(statements(schema([table("t", [col("a"), generated(2)])]), schema([table("t", [col("a"), col("g")])]))).toEqual([`${T} ALTER COLUMN "g" DROP EXPRESSION;`]);
  });

  test("a column the child keeps is dropped from the parent ONLY; another child still loses it", () => {
    const lines = statements(
      schema([p({}, col("a"), col("c")), table("t", [col("a"), col("c")], { inherits: [parent] }), table("u", [col("a"), col("c")], { inherits: [parent] })]),
      schema([p({}, col("a")), table("t", [col("a"), col("c")], { inherits: [parent] }), table("u", [col("a")], { inherits: [parent] })]),
    );
    expect(lines).toEqual(['ALTER TABLE ONLY "public"."p" DROP COLUMN "c"; -- DESTRUCTIVE', `ALTER TABLE "public"."u" DROP COLUMN IF EXISTS "c"; -- DESTRUCTIVE: ${OTHER}`]);
  });

  const retype = (from: string, to: string) => ddl(schema([table("t", [col("a", from)])]), schema([table("t", [col("a", to)])]));

  test("a type change that can lose data is marked and counted; one that cannot is not", () => {
    for (const [from, to, using] of [["numeric", "integer", true], ["text", '"char"', false], ["text", "name", false], ["timestamp with time zone", "date", true], ["numeric(8,3)", "numeric(8,2)", true], ["bigint", "double precision", true], ["timestamp without time zone", "timestamp(0) without time zone", true]] as const) {
      const out = retype(from, to);
      const line = out.text.split("\n").find((l) => l.includes(" TYPE "))!;
      expect(line, `${from} to ${to}`).toMatch(/; -- DESTRUCTIVE: may lose data/);
      expect(line.includes(" USING ")).toBe(using);
      expect([out.destructive, out.destructiveLines.length]).toEqual([1, 1]);
    }
    for (const [from, to] of [["integer", "bigint"], ["integer", "numeric"], ["numeric(8,2)", "numeric(12,2)"], ["text", "character varying(3)"], ["text[]", "character varying(3)[]"], ["character varying(3)", "text"], ["real", "double precision"]] as const) expect(retype(from, to).destructive, `${from} to ${to}`).toBe(0);
    expect(retype("text", "character varying(3)").text).not.toContain("USING");
  });

  test("to an enum or a domain: a check stops it before the cast could cut a value", () => {
    const lines = statements(schema([table("t", [col("a", "text")])]), schema([table("t", [col("a", "o'mood")])]));
    expect(lines[0]).toMatch(/^LOCK TABLE "public"\."t" IN ACCESS EXCLUSIVE MODE;/);
    expect(lines[1]).toMatch(/; -- reads the whole table/);
    expect(lines[1]).toMatch(/^DO 'BEGIN IF EXISTS \(SELECT FROM "public"\."t" WHERE "a"::text::o''mood::text IS DISTINCT FROM "a"::text\) THEN RAISE EXCEPTION/);
    expect(lines[2]).toContain(`${T} ALTER COLUMN "a" TYPE o'mood USING "a"::text::o'mood;`);
    expect(ddl(schema([]), schema([table("t", [col("a", "mood")])])).text).toContain("types are not created here; these have to be there first: mood");
  });

  test("the old default goes before the type and comes back after", () => {
    const lines = statements(schema([table("t", [col("a", "text", { clause: "DEFAULT '1'::text" })])]), schema([table("t", [col("a", "integer", { clause: "DEFAULT 1" })])]));
    expect(lines.map((l) => l.split(" -- ")[0])).toEqual([`${T} ALTER COLUMN "a" DROP DEFAULT;`, `${T} ALTER COLUMN "a" TYPE integer USING "a"::integer;`, `${T} ALTER COLUMN "a" SET DEFAULT 1;`]);
  });

  test("a partition's constraint, index and column may have gone with the parent's", () => {
    const model = (full: boolean) => {
      const parts: Partial<DbTableModel> = full ? { constraints: [pk("a")], indexes: [{ name: "ix", unique: false, definition: "btree (b)" }] } : {};
      const columns = full ? [col("a"), col("b")] : [col("a")];
      return schema([p({ kind: "partitioned table", partitionKey: "LIST (a)" }, ...columns), table("t", columns, { ...parts, partitionOf: parent, partitionBound: "FOR VALUES IN (1)" })]);
    };
    const lines = statements(model(true), model(false));
    at(lines, `${T} DROP CONSTRAINT IF EXISTS "pkey"`);
    at(lines, 'DROP INDEX IF EXISTS "public"."ix"');
    at(lines, `${T} DROP COLUMN IF EXISTS "b"`);
  });

  test("renamed indexes that take each other's names: the free one first, a ring through a spare name", () => {
    const model = (...names: string[]) => schema(names.map((name, i) => table(`t${i}`, [col("a")], { indexes: [{ name, unique: false, definition: "btree (a)" }] })));
    const renames = (a: DbSchemaModel, b: DbSchemaModel) => statements(a, b).map((l) => /^ALTER INDEX "public"\."(\w+)" RENAME TO "(\w+)";$/.exec(l)?.slice(1).join(">"));
    expect(renames(model("a", "b", "c"), model("b", "c", "d"))).toEqual(["c>d", "b>c", "a>b"]);
    expect(renames(model("a", "b"), model("b", "a"))).toEqual(["a>renamed_1", "b>a", "renamed_1>b"]);
  });

  test("a partition key of another type is named, not written, with its partitions; a view in From is warned of", () => {
    const model = (type: string) => schema([p({ kind: "partitioned table", partitionKey: "LIST (a)" }, col("a", type)), table("t", [col("a", type)], { partitionOf: parent, partitionBound: "FOR VALUES IN (1)" })]);
    const out = ddl(model("integer"), model("bigint"));
    expect(out.notGenerated).toBe(2);
    expect(out.text).not.toContain("BEGIN;");
    const view = table("v", [col("a")], { kind: "view" });
    expect(ddl(schema([view, table("t", [col("a")])]), schema([view, table("t", [])])).text).toContain("a view that uses a column or a table changed here stops this");
  });
});

describe("the list and the diagram", () => {
  test("a definition is each side's own", () => {
    const d = SHOP.differences.find((x) => x.name === "country")!;
    expect([definitionOf(OLD, d), definitionOf(NEW, d)]).toEqual(["character(2)", "text"]);
    expect(definitionOf(OLD, { change: "added", kind: "table", table: "stores", name: "stores" })).toBeNull();
  });

  test("both sides are on one diagram, with each change; another schema's name is no other table", () => {
    const old = schema(OLD.tables.map((t) => ({ ...t, constraints: t.constraints.map((c) => (c.references ? { ...c, references: { ...c.references, schema: "old" } } : c)) })), "old");
    const g = compareDiagram(comparison(old, NEW));
    const id = (n: string) => tableId("public", n);
    expect(g.part.tables.map((t) => t.name).sort()).toEqual(["coupons", "customers", "orders", "stores"]);
    expect([...g.tables]).toEqual(expect.arrayContaining([[id("coupons"), "removed"], [id("stores"), "added"], [id("orders"), "changed"]]));
    expect(g.part.tables.find((t) => t.name === "orders")!.columns.map((c) => c.name)).toEqual(["id", "customer_id", "store_id", "notes"]);
    expect([...g.columns.get(id("orders"))!]).toEqual([["notes", "removed"], ["store_id", "added"]]);
    expect(g.relations.get(JSON.stringify([id("orders"), "orders_store"]))).toBe("added");
    expect(g.notDrawn).toBe(0);
  });

  test("over 150 tables only the ones that differ are drawn; a view's difference is counted", () => {
    const many = Array.from({ length: 151 }, (_, i) => table(`t${i}`, [col("a")]));
    const g = compareDiagram(comparison(schema([...many, table("v", [], { kind: "view" })]), schema([...many.slice(1), table("t0", [col("b")])])));
    expect(g.onlyChanged).toBe(true);
    expect(g.part.tables.map((t) => t.name)).toEqual(["t0"]);
    expect(g.notDrawn).toBe(1);
  });
});

class FakeWorker {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  postMessage(input: LayoutInput) {
    queueMicrotask(() => this.onmessage?.({ data: { result: layoutEr(structuredClone(input)) } }));
  }
  terminate() {}
}

const profile = (id: string, name: string): ProfileRecord => ({ id, tool: "db", version: 1, name, createdAt: "x", updatedAt: "x", ...dbTool.profile.defaults() });
const SNAP: DbSnapshotInfo = { id: "s1", name: "before 0.2", profileId: "01P", schema: "public", takenAt: 1_797_000_000_000, bytes: 10 };
const live = (profileId: string, name = "public") => ({ kind: "live" as const, profileId, schema: name });
/** As the server sends an error of the database: code `Unavailable`, kind `Remote`. */
const remote = (message: string, code: string, retryable: boolean) => new RpcError("Unavailable", message, { retryable, details: { kind: "Remote", system: "db", message, retryable, remote: { code } } });

async function setup(params: CompareParams = { schema: "public", from: { kind: "snapshot", id: "s1" }, to: live("01P") }) {
  const stored = new MemoryStorage();
  await stored.putProfile(profile("01P", "orders-prod"));
  await stored.putProfile(profile("02P", "orders-staging"));
  const fake = createFakeServices(stored);
  let kept = [SNAP];
  const db = {
    compare: vi.fn(async (_: unknown): Promise<DbComparison> => SHOP),
    snapshot: vi.fn(async (input: { schema: string; name: string }) => {
      const made = { ...SNAP, id: "s2", schema: input.schema, name: input.name };
      kept = [made, ...kept];
      return made;
    }),
    snapshots: {
      list: vi.fn(async () => ({ snapshots: kept, kept: kept.length, max: 50 })),
      rename: vi.fn(async (input: { id: string; name: string }) => {
        kept = kept.map((s) => (s.id === input.id ? { ...s, name: input.name } : s));
        return kept[0]!;
      }),
      delete: vi.fn(async (input: { id: string }) => {
        kept = kept.filter((s) => s.id !== input.id);
        return {};
      }),
    },
    schema: { schemas: async () => ["public", "billing"], tables: async () => [], columns: async () => [] },
  };
  (fake.services.client as unknown as Record<string, unknown>)["db"] = db;
  connected("01P", { connId: "c1", readOnly: false, unencrypted: false });
  connected("02P", { connId: "c2", readOnly: false, unencrypted: false });
  const props: TabProps = {
    tab: { id: "t1", tool: "db", profileId: "01P", title: "Compare", pinned: false, kind: "db.compare", params: { ...params } },
    profile: profile("01P", "orders-prod"),
    connId: "c1",
    client: fake.services.client as MightyClient,
    active: true,
    useTabActions: () => {},
    onLive: () => {},
    note: describeError,
    openTab: vi.fn(),
    navigate: vi.fn(),
  };
  let show: (params: CompareParams) => void = () => undefined;
  function Harness() {
    const [shown, setShown] = useState(params);
    show = setShown;
    return (
      <ServicesContext.Provider value={fake.services}>
        <CompareTab {...props} tab={{ ...props.tab, params: { ...shown } }} />
      </ServicesContext.Provider>
    );
  }
  const { container } = render(<Harness />);
  await settle();
  /** The shell showing another place in the same tab. */
  const reopen = (next: CompareParams) => act(() => show(next));
  return { db, props, container, reopen };
}

const button = (text: string, root: ParentNode = document) => [...root.querySelectorAll<HTMLButtonElement>("button, [role=menuitem], [role=tab], [role=option]")].find((b) => b.textContent?.trim() === text) ?? null;
const compareNow = async () => {
  await waitFor(() => button("Compare")?.disabled === false, "Compare");
  await click(button("Compare"));
};
const selects = () => [...document.querySelectorAll<HTMLElement>("[data-slot=select]")];
const pick = async (which: 0 | 1, text: string) => {
  await click(selects()[which]!);
  await waitFor(() => button(text) !== null, text);
  await click(button(text));
};
/** The list's rows, without the spacers of the virtual body. */
const rows = () => [...document.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent)).filter((r) => r.length > 1);

describe("the tab", () => {
  beforeEach(() => {
    vi.stubGlobal("Worker", FakeWorker);
    // jsdom has no layout: every row is in view.
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(1000);
  });
  afterEach(() => {
    cleanup();
    released("c1");
    released("c2");
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("asks for the two sides, lists what differs with both definitions, and says what it does not compare", async () => {
    const { db, container } = await setup();
    expect(db.compare).not.toHaveBeenCalled();
    await compareNow();
    expect(db.compare).toHaveBeenCalledWith({ connId: "c1", from: { kind: "snapshot", id: "s1" }, to: { kind: "live", connId: "c1", schema: "public" } });
    await waitFor(() => rows().length === SHOP.differences.length, "the rows");
    expect(rows()).toContainEqual(["~ Changed", "Column", "customers.country", "character(2)", "text"]);
    expect(rows()).toContainEqual(["− Removed", "Table", "coupons", "table", "—"]);
    expect(rows()).toContainEqual(["+ Added", "Column", "orders.store_id", "—", "integer"]);
    expect(document.body.textContent).toContain("Not compared: view definitions, triggers");
    expect(document.body.textContent).toContain("one that inherits from a table here loses a dropped column too");
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Removed 2"));
    expect(rows().map((r) => r[2])).toEqual(["coupons", "orders.notes"]);
  });

  test("the diagram marks each change with a glyph and in the names; the DDL is read only and names its direction", async () => {
    const { container } = await setup();
    await compareNow();
    await waitFor(() => rows().length > 0, "the rows");
    await click([...document.querySelectorAll("[role=tab]")].find((x) => x.textContent === "Diagram")!);
    const card = (n: string) => document.querySelector<HTMLElement>(`[data-node="${CSS.escape(tableId("public", n))}"]`);
    await waitFor(() => card("stores") !== null, "the diagram");
    expect(card("stores")!.getAttribute("aria-label")).toBe("stores, 1 column, Added");
    expect(card("coupons")!.hasAttribute("data-dashed")).toBe(true);
    expect(card("orders")!.querySelector('[data-column="notes"] [data-change]')!.textContent).toBe("−");
    expect(card("orders")!.querySelector('[data-column="id"] [data-change]')).toBeNull();
    expect([...document.querySelectorAll('[data-slot="diagram-canvas"] li')].map((x) => x.textContent)).toContain("orders.store_id references stores.id, Added");
    expect(await axeViolations(container)).toEqual([]);

    await click([...document.querySelectorAll("[role=tab]")].find((x) => x.textContent === "DDL")!);
    const code = document.querySelector<HTMLElement>("[data-slot=code-block]")!;
    expect(code.textContent).toMatch(/Run on From \(Snapshot “before 0\.2” · orders-prod · public · .*\), it becomes To \(orders-prod · public · live\)/);
    expect([...code.querySelectorAll("[data-highlighted]")].every((l) => l.textContent!.includes("DESTRUCTIVE"))).toBe(true);
    expect(code.querySelectorAll("[data-highlighted]")).toHaveLength(3);
    expect(document.body.textContent).toContain("3 statements remove something");
    expect(code.querySelector("textarea, [contenteditable=true]")).toBeNull();
    expect(button("Run")).toBeNull();
    expect(await axeViolations(container)).toEqual([]);
    const write = vi.fn(async (_: string) => undefined);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText: write } } }));
    await click(button("Copy the DDL"));
    expect(write.mock.calls[0]![0]).toContain('DROP TABLE "public"."coupons"; -- DESTRUCTIVE');
  });

  test("another connection's schema is asked for by its own handle; Swap turns the direction", async () => {
    const { db, props } = await setup({ schema: "public", to: live("01P") });
    expect(button("Compare")!.disabled).toBe(true);
    await pick(0, "orders-staging · billing · live");
    await compareNow();
    expect(db.compare).toHaveBeenLastCalledWith({ connId: "c1", from: { kind: "live", connId: "c2", schema: "billing" }, to: { kind: "live", connId: "c1", schema: "public" } });
    await waitFor(() => rows().length > 0, "the rows");
    await click(document.querySelector('[aria-label="Swap From and To"]'));
    // The answer was for the other direction.
    expect(rows()).toEqual([]);
    expect(props.navigate).toHaveBeenLastCalledWith(comparePlace({ schema: "public", from: live("01P"), to: live("02P", "billing"), view: "list" }), { replace: true });
    await compareNow();
    expect(db.compare).toHaveBeenLastCalledWith({ connId: "c1", from: { kind: "live", connId: "c1", schema: "public" }, to: { kind: "live", connId: "c2", schema: "billing" } });
  });

  test("an answer, or an error, for sides no longer chosen is never shown", async () => {
    const { db } = await setup();
    const asked: { resolve(c: DbComparison): void; reject(e: Error): void }[] = [];
    db.compare.mockImplementation(() => new Promise((resolve, reject) => asked.push({ resolve, reject })));
    await compareNow();
    await pick(0, "orders-prod · billing · live");
    await compareNow();
    asked[1]!.resolve(comparison(schema([]), schema([table("newer", [])])));
    await waitFor(() => rows().length === 1, "the newer answer");
    asked[0]!.resolve(SHOP);
    await settle();
    expect(rows()).toEqual([["+ Added", "Table", "newer", "—", "table"]]);
    await compareNow();
    await pick(0, "orders-staging · public · live");
    asked[2]!.reject(new Error("too late"));
    await settle();
    expect(byText("too late")).toBeNull();
    expect(button("Compare")!.disabled).toBe(false);
  });

  test("a snapshot saved after the list was read is found: the list is read again, once", async () => {
    const next = await setup();
    await waitFor(() => button("Compare")?.disabled === false, "the first list");
    const calls = next.db.snapshots.list.mock.calls.length;
    await next.db.snapshot({ schema: "public", name: "from the tree" });
    next.reopen({ schema: "public", from: { kind: "snapshot", id: "s2" }, to: live("01P") });
    await waitFor(() => selects()[0]!.textContent!.includes("from the tree"), "the new snapshot as From");
    expect(button("Compare")!.disabled).toBe(false);
    expect(next.db.snapshots.list).toHaveBeenCalledTimes(calls + 1);
    next.reopen({ schema: "public", from: { kind: "snapshot", id: "gone" }, to: live("01P") });
    await settle();
    expect(next.db.snapshots.list).toHaveBeenCalledTimes(calls + 2);
  });

  test("no differences says what was compared", async () => {
    const { db, container } = await setup();
    db.compare.mockResolvedValue(comparison(NEW, NEW));
    await compareNow();
    await waitFor(() => byText("No differences") !== null, "the empty state");
    expect(document.querySelector("[data-testid=db-compare-state]")!.textContent).toContain("orders-prod · public · live have the same tables");
    expect(await axeViolations(container)).toEqual([]);
  });

  test("a locked table can be tried again; a schema the login may not use cannot", async () => {
    const { db } = await setup();
    db.compare.mockRejectedValueOnce(remote("another session has locked a table this reads: try again when it is done", "55P03", true));
    await compareNow();
    await waitFor(() => button("Retry") !== null, "Retry");
    expect(document.body.textContent).toContain("another session has locked a table");
    await click(button("Retry"));
    await waitFor(() => rows().length > 0, "the rows");
    expect(button("Retry")).toBeNull();
    db.compare.mockRejectedValueOnce(remote("the login has no USAGE on the schema public", "42501", false));
    await compareNow();
    await waitFor(() => byText("the login has no USAGE on the schema public") !== null, "the refusal");
    expect(button("Retry")).toBeNull();
    // The answer read before stays.
    expect(rows().length).toBeGreaterThan(0);
  });

  test("snapshots: saved with a name of its own, renamed, and deleted only after the question", async () => {
    const { db } = await setup();
    const pop = () => document.querySelector<HTMLElement>("[data-testid=db-snapshots]");
    await click(button("Snapshots"));
    await waitFor(() => pop() !== null && pop()!.textContent!.includes("before 0.2"), "the snapshots");
    expect(pop()!.textContent).toContain("1 of 50");
    expect(await axeViolations(pop()!)).toEqual([]);
    await click(button("Save snapshot of public"));
    expect(db.snapshot).toHaveBeenCalledWith({ connId: "c1", schema: "public", name: expect.stringMatching(/^public \d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/) });
    await waitFor(() => pop()!.textContent!.includes("2 of 50"), "the saved one");

    await click(document.querySelector('[aria-label="Actions for before 0.2"]'));
    await click(button("Rename…"));
    await waitFor(() => dialogWith("Rename the snapshot") !== null, "the dialog");
    await type(dialogWith("Rename the snapshot")!.querySelector("input")!, "after 0.2");
    await click(button("Rename"));
    expect(db.snapshots.rename).toHaveBeenCalledWith({ connId: "c1", id: "s1", name: "after 0.2" });
    await waitFor(() => document.querySelector('[aria-label="Actions for after 0.2"]') !== null, "the new name");

    await click(document.querySelector('[aria-label="Actions for after 0.2"]'));
    await click(button("Delete…"));
    await waitFor(() => dialogWith("Delete snapshot after 0.2?") !== null, "the question");
    expect(db.snapshots.delete).not.toHaveBeenCalled();
    await click(button("Delete snapshot"));
    expect(db.snapshots.delete).toHaveBeenCalledWith({ connId: "c1", id: "s1" });
    await waitFor(() => document.querySelector('[aria-label="Actions for after 0.2"]') === null, "the list without it");
    // It was From: nothing is chosen there now.
    expect(selects()[0]!.textContent).toContain("Choose a schema or a snapshot");
  });

  test("at the most snapshots, Save is off and says why", async () => {
    const { db } = await setup();
    db.snapshots.list.mockResolvedValue({ snapshots: [SNAP], kept: 50, max: 50 });
    await click(button("Snapshots"));
    await waitFor(() => byText("50 snapshots kept, the most") !== null, "the reason");
    expect(button("Save snapshot of public")!.disabled).toBe(true);
  });

  test("Vietnamese, and no text left out of the translations", async () => {
    await useLanguage("vi");
    try {
      const { container } = await setup();
      expect(container.querySelector("header h2")!.textContent).toBe("So sánh schema");
      cleanup();
      await useLanguage("pseudo");
      const next = await setup();
      const primary = () => [...next.container.querySelectorAll<HTMLButtonElement>("[data-slot=button]")].at(-1)!;
      await waitFor(() => !primary().disabled, "Compare");
      await click(primary());
      await waitFor(() => rows().length > 0, "the rows");
      const data = SHOP.differences.flatMap((d) => [d.name, d.table, `${d.table}.${d.name}`, definitionOf(OLD, d) ?? "", definitionOf(NEW, d) ?? ""]);
      expect(leftovers(next.container, [...DATA, ...data.filter(Boolean), "DDL", "public", "orders-prod", "prod", "before 0.2", "before", "DESC", "FOREIGN", "KEY", "REFERENCES", "btree", "character"])).toEqual([]);
    } finally {
      await useLanguage("en");
    }
  });

  test("a schema's menu opens it, and saves a snapshot to compare with; so does the palette", async () => {
    const { db, props } = await setup();
    dbTreeData.load({ profile: props.profile, connId: "c1", client: props.client });
    await waitFor(() => treeOf("c1").schemas !== undefined, "the schemas");
    const node = dbTree(props.profile, "c1").find((n: ResourceNode) => n.id === "01P/s/billing")!;
    const opened = vi.fn();
    const act = (label: string) => node.actions!.find((a) => a.label === label)!.run({ value: "", updateProfile: async () => undefined, openTab: opened, notify: () => undefined });
    await act("Compare schemas…");
    expect(opened).toHaveBeenLastCalledWith(comparePlace({ schema: "billing", to: live("01P", "billing") }));
    await act("Save snapshot");
    expect(db.snapshot).toHaveBeenCalledWith(expect.objectContaining({ connId: "c1", schema: "billing" }));
    expect(opened).toHaveBeenLastCalledWith(comparePlace({ schema: "billing", from: { kind: "snapshot", id: "s2" }, to: live("01P", "billing") }));
    void dbTool.actions.find((a) => a.id === "compare-schemas")!.run({ openTab: opened, connId: "c1", profile: props.profile, client: props.client });
    expect(opened).toHaveBeenLastCalledWith(comparePlace({ schema: "public", to: live("01P") }));
    expect(dbTool.nodeOfTab(comparePlace({ schema: "billing" }), props.profile)).toEqual(["01P/s/billing"]);
  });
});

test("a tree action that fails without a dialog says so in a notice", async () => {
  const notify = vi.fn();
  const failing: ResourceNode = { id: "01P/s/x", label: "x", actions: [{ label: "Save snapshot", run: async () => Promise.reject(remote("50 snapshots kept, the most", "x", false)) }] };
  const nothing = () => undefined;
  function Harness() {
    const [selected, setSelected] = useState<string | null>(null);
    return (
      <NoticeContext.Provider value={notify}>
        <ConnectionList tool={{ ...dbTool, sidebarTree: () => [failing] }} profiles={[profile("01P", "orders-prod")]} recordStates={{}} conns={{ "01P": { status: "connected", connId: "c1" } }} selected={selected} onSelect={setSelected} onConnect={async () => true} onDisconnect={nothing} onOpenResource={nothing} onAdd={nothing} onImport={nothing} onEdit={nothing} onDuplicate={nothing} onExport={nothing} onDelete={nothing} onUpdateProfile={async () => undefined} />
      </NoticeContext.Provider>
    );
  }
  render(<Harness />);
  const items = () => [...document.querySelectorAll<HTMLElement>("[role=treeitem]")];
  await act(async () => void items()[0]!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })));
  await waitFor(() => items().at(-1)!.textContent!.trim().startsWith("x"), "the node");
  await click(items().at(-1)!);
  await act(async () => void items().at(-1)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
  await waitFor(() => button("Save snapshot") !== null, "the menu");
  await click(button("Save snapshot"));
  expect(notify).toHaveBeenCalledWith({ type: "warning", title: "Save snapshot", description: expect.stringContaining("50 snapshots kept") });
  cleanup();
});
