// The map of a table (DOC-19 §5.3, TSK-74): its tiles asked for a few at a time and checked, what of
// the view is not whole, and the tab around a stand-in for MapLibre (jsdom has no WebGL).
import { RpcError } from "@byterygon/ambidex";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ServicesContext, type MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import { Toast } from "@/components/ui/toast";
import type { DbMapRow, DbMapTable } from "@/gen/api";
import { dbTool } from "@/tools/db";
import type { TileServer } from "@/tools/db/basemap";
import { tableMapPlace } from "@/tools/db/map-place";
import { buildStyle } from "@/tools/db/map-style";
import type { MapView, MapViewOptions } from "@/tools/db/map-view";
import { MapTab } from "@/tools/db/MapTab";
import { dbTreeData, released, treeOf } from "@/tools/db/state";
import { covers, MAX_ASKED, tableTiles } from "@/tools/db/table-tiles";
import { dbTree } from "@/tools/db/tree";
import type { ProfileRecord } from "@/profiles/record";
import type { ResourceNode, TabProps } from "@/tools/types";
import { createFakeServices } from "./support/fake-services";
import { layer, path } from "./support/pmtiles";
import { DATA, leftovers } from "./support/pseudo";
import { act, axeViolations, cleanup, click, render, settle, useLanguage, waitFor } from "./support/render";

const record = (): ProfileRecord => ({ id: "01P", tool: "db", version: 1, name: "orders-prod", createdAt: "x", updatedAt: "x", ...dbTool.profile.defaults() });

describe("the tiles", () => {
  const good = Uint8Array.from(layer("shapes", 3, path([[0, 0], [10, 0], [10, 10]], true)));
  /** A server whose tiles answer when told: by x, the bytes. */
  function server(bytes: (x: number) => Uint8Array = () => good, full = false) {
    const asked: { x: number; answer(): void; cancelled: boolean }[] = [];
    const map = {
      tile: ({ x }: { x: number }) => {
        const call = { x, cancelled: false, answer: () => {} };
        let fail: (e: Error) => void = () => {};
        const result = new Promise<{ full: boolean }>((resolve, reject) => {
          call.answer = () => resolve({ full });
          fail = reject;
        });
        result.catch(() => undefined);
        asked.push(call);
        return {
          result,
          cancel() {
            call.cancelled = true;
            fail(new Error("cancelled"));
          },
          async *chunks() {
            await result;
            if (bytes(x).length > 0) yield bytes(x);
          },
        };
      },
    };
    return { asked, tiles: tableTiles({ map, connId: "c1" } as unknown as TileServer, "m1") };
  }
  const live = () => new AbortController().signal;

  test("a few at a time; one that left the screen is cancelled, or never asked for", async () => {
    const { asked, tiles } = server();
    const stops = Array.from({ length: 10 }, () => new AbortController());
    const all = stops.map((s, x) => tiles.tile(5, x, 0, s.signal).then(() => "drawn", () => "gone"));
    await settle(2);
    expect(asked.map((a) => a.x)).toEqual([0, 1, 2, 3]);
    expect(asked).toHaveLength(MAX_ASKED);
    stops[5]!.abort();
    stops[1]!.abort();
    await settle(2);
    expect(asked[1]!.cancelled).toBe(true);
    expect(asked.map((a) => a.x)).toEqual([0, 1, 2, 3, 4]);
    for (let i = 0; i < 10; i++) {
      asked.forEach((a) => a.answer());
      await settle(1);
    }
    expect(asked.map((a) => a.x)).toEqual([0, 1, 2, 3, 4, 6, 7, 8, 9]);
    expect(await Promise.all(all)).toEqual(["drawn", "gone", "drawn", "drawn", "drawn", "gone", "drawn", "drawn", "drawn", "drawn"]);
  });

  test("bytes are checked before MapLibre has them; no bytes are no tile; a tile that is not whole says so", async () => {
    const bad = Uint8Array.from(layer("shapes", 3, [9, 0, 0, 100_000_000 * 8 + 2, 2, 2]));
    const { asked, tiles } = server((x) => [good, new Uint8Array(), bad][x]!, true);
    const got = [0, 1, 2].map((x) => tiles.tile(0, x, 0, live()));
    got[2]!.catch(() => undefined);
    await settle(1);
    asked.forEach((a) => a.answer());
    expect(new Uint8Array((await got[0]!).data!)).toEqual(good);
    expect(await got[1]).toEqual({ data: null, full: true });
    await expect(got[2]).rejects.toThrow("damaged");
  });

  test("polygons that paint the tile over and over are left out, and that is told", async () => {
    const zigzag = (n: number) => path(Array.from({ length: n }, (_, i): [number, number] => [i % 2 ? 4096 : 0, (i * 1021) % 4096]), true);
    const { asked, tiles } = server((x) => Uint8Array.from(layer("shapes", x === 2 ? 2 : 3, zigzag(x === 0 ? 100 : 9000))));
    const got = [0, 1, 2].map((x) => tiles.tile(5, x, 0, live()));
    await settle(1);
    asked.forEach((a) => a.answer());
    expect((await got[0]!).data).not.toBeNull();
    expect(await got[1]).toEqual({ data: null, full: true });
    // The same as a line paints next to nothing.
    expect((await got[2]!).full).toBe(false);
  });

  test("the tiles in view, over the date line and past the deepest zoom", () => {
    const berlin = covers([13, 52, 14, 53], 8.7, 22);
    expect(["8/137/83", "8/137/84", "8/136/84", "7/68/41"].map(berlin)).toEqual([true, true, false, false]);
    const line = covers([170, -10, 190, 10], 4, 22);
    expect(["4/15/7", "4/0/8", "4/1/8", "4/14/8"].map(line)).toEqual([true, true, false, false]);
    expect(covers([-180, -85, 180, 85], 0.4, 22)("0/0/0")).toBe(true);
    expect(covers([13, 52, 13.00001, 52.00001], 24, 22)(`22/${Math.floor((193 / 360) * 2 ** 22)}/0`)).toBe(false);
  });

  test("the style: one vector source, and the selected shape by its whole key", () => {
    const style = (selected: string[] | null) => buildStyle({ tokens: { color: () => "#000000" }, basemap: null, view: [0, 0, 1, 1], many: true, table: { id: 4, maxZoom: 22, selected } });
    const ids = (s: ReturnType<typeof style>) => s.layers.map((l) => l.id);
    expect(style(null).sources["shapes"]).toEqual({ type: "vector", tiles: ["mc-table://4/{z}/{x}/{y}"], maxzoom: 22 });
    expect(ids(style(null))).not.toContain("selected-fill");
    // Without a primary key no shape can be told from another.
    expect(ids(style([]))).not.toContain("selected-fill");
    const line = style(["7", 'a"b']).layers.find((l) => l.id === "selected-line")!;
    expect(line).toMatchObject({ source: "shapes", "source-layer": "shapes" });
    expect(JSON.stringify((line as { filter?: unknown }).filter)).toContain('["==",["get","k0"],"7"],["==",["get","k1"],"a\\"b"]');
  });
});

const made: { options: MapViewOptions; view: { [K in keyof MapView]: ReturnType<typeof vi.fn> } }[] = [];
vi.mock("@/tools/db/map-view", () => ({
  createMapView: (options: MapViewOptions) => {
    const view = { setShapes: vi.fn(), select: vi.fn(), setBasemap: vi.fn(), setTable: vi.fn(), selectKey: vi.fn(), pickCentre: vi.fn(() => false), zoomBy: vi.fn(), fit: vi.fn(), focus: vi.fn(), dispose: vi.fn() };
    options.container.append(options.popup);
    made.push({ options, view });
    return view;
  },
}));

const OPEN: DbMapTable = { mapId: "m1", postgis: "3.5.2", columns: ["geom"], column: "geom", srid: 25832, sridFromRows: false, key: ["id"], empty: false, bounds: [5, 45, 15, 55], maxZoom: 22 };

function setup(open: Partial<DbMapTable> | (() => Promise<DbMapTable>), params: Record<string, unknown> = { schema: "public", table: "parcels" }) {
  const fake = createFakeServices();
  const map = {
    openTable: vi.fn(typeof open === "function" ? open : async () => ({ ...OPEN, ...open })),
    closeTable: vi.fn(async () => ({})),
    row: vi.fn(async (): Promise<DbMapRow> => ({ fields: [{ name: "id", value: "7" }, { name: "note" }, { name: "text", value: "x".repeat(201) }], more: 2 })),
  };
  (fake.services.client as unknown as Record<string, unknown>)["db"] = { map };
  const props: TabProps = {
    tab: { id: "t1", tool: "db", profileId: "01P", title: "Map", pinned: false, kind: "db.map", params },
    profile: record(),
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
        <MapTab {...props} {...over} />
      </Toast>
    </ServicesContext.Provider>
  );
  return { map, props, ui };
}
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === name || b.getAttribute("aria-label") === name) ?? null;
const drawn = (n = 1) => waitFor(() => made.at(-1)?.view.setTable.mock.calls.length === n, "the table on the map");

describe("the tab", () => {
  beforeEach(() => {
    made.length = 0;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(((kind: string) => (kind === "webgl2" ? { getExtension: () => null } : null)) as never);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test("opens the table's map, says what it draws, and closes it with the tab", async () => {
    const { ui, map, props } = setup({});
    const { container, unmount } = render(ui());
    expect(container.textContent).toContain("Opening the map…");
    await drawn();
    expect(map.openTable).toHaveBeenCalledWith({ connId: "c1", schema: "public", table: "parcels", column: null });
    expect(made[0]!.view.setTable.mock.calls[0]).toEqual([OPEN, { map, connId: "c1" }]);
    expect(container.querySelector("header")!.textContent).toBe("Map of parcelsorders-prod · public · geom · EPSG:25832Open rows");
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Open rows"));
    expect(props.openTab).toHaveBeenCalledWith(expect.objectContaining({ kind: "db.query", params: expect.objectContaining({ table: "public.parcels" }) }));
    unmount();
    await waitFor(() => map.closeTable.mock.calls.length === 1, "the close");
    expect(map.closeTable).toHaveBeenCalledWith({ connId: "c1", mapId: "m1" });
  });

  test("a tab that goes away while the map opens closes it as well", async () => {
    let answer: (t: DbMapTable) => void = () => {};
    const { ui, map } = setup(() => new Promise((resolve) => (answer = resolve)));
    const { unmount } = render(ui());
    await waitFor(() => map.openTable.mock.calls.length === 1, "the open");
    unmount();
    answer(OPEN);
    await waitFor(() => map.closeTable.mock.calls.length === 1, "the close");
  });

  test("a picked shape shows its row, read then; closing keeps the focus on the map", async () => {
    const { ui, map } = setup({});
    const { container } = render(ui());
    await drawn();
    expect(map.row).not.toHaveBeenCalled();
    act(() => made[0]!.options.onPickKey!(["7"]));
    const popup = () => container.querySelector("[data-testid=db-map-popup]");
    expect(popup()!.textContent).toContain("Reading the row…");
    await waitFor(() => popup()!.querySelector("dl") !== null && popup()!.textContent!.includes("NULL"), "the row");
    expect(map.row.mock.calls[0]).toEqual([{ connId: "c1", mapId: "m1", key: ["7"] }, { signal: expect.any(AbortSignal) }]);
    expect(popup()!.textContent).toBe(`id 7id7noteNULLtext${"x".repeat(200)}…2 more columns are not listed.`);
    expect(made[0]!.view.selectKey).toHaveBeenLastCalledWith(["7"]);
    expect(await axeViolations(container)).toEqual([]);
    await click(button("Close the row"));
    expect(popup()).toBeNull();
    expect(made[0]!.view.selectKey).toHaveBeenLastCalledWith(null);
    expect(made[0]!.view.focus).toHaveBeenCalled();
    map.row.mockRejectedValueOnce(new RpcError("NotFound", "the row does not exist any more"));
    act(() => made[0]!.options.onPickKey!(["8"]));
    await waitFor(() => popup()!.textContent!.includes("the row does not exist any more"), "the failure");
  });

  test("without a primary key a shape says why its row is not there", async () => {
    const { ui, map } = setup({ key: [] });
    const { container } = render(ui());
    await drawn();
    act(() => made[0]!.options.onPickKey!([]));
    expect(container.querySelector("[data-testid=db-map-popup]")!.textContent).toContain("found by primary key, and there is none here");
    expect(map.row).not.toHaveBeenCalled();
  });

  test("the keyboard picks at the centre, and hears when nothing is there", async () => {
    const { ui } = setup({});
    render(ui());
    await drawn();
    await click(button("Select at the centre"));
    expect(made[0]!.view.pickCentre).toHaveBeenCalledTimes(1);
    await waitFor(() => document.body.textContent!.includes("No shape near the centre of the map"), "the word");
  });

  test("a tile that is not whole, and one that failed, are told; Try again opens the map anew", async () => {
    const { ui, map } = setup({});
    const { container } = render(ui());
    await drawn();
    const tiles = (full: boolean, error: unknown) => act(() => made[0]!.options.onTiles!({ full, error }));
    tiles(true, null);
    expect(container.querySelector("[data-testid=db-table-map-full]")!.textContent).toContain("There are more shapes here than the map draws");
    const slow = new RpcError("Unavailable", "the database took too long, or cancelled the statement", { details: { kind: "Connect", remote: { code: "57014" } } });
    tiles(false, slow);
    expect(container.querySelector("[data-testid=db-table-map-full]")).toBeNull();
    const failed = container.querySelector("[data-testid=db-table-map-failed]")!;
    expect(failed.textContent).toContain("the database took too long");
    expect(failed.textContent).toContain("An index on the column");
    expect(await axeViolations(container)).toEqual([]);
    map.openTable.mockResolvedValueOnce({ ...OPEN, mapId: "m2" });
    await click(button("Try again"));
    await drawn(2);
    expect(made).toHaveLength(1);
    expect(map.closeTable).toHaveBeenCalledWith({ connId: "c1", mapId: "m1" });
    // Its answers count, not those of the map before it.
    tiles(false, null);
    expect(container.querySelector("[data-testid=db-table-map-failed]")).toBeNull();
  });

  test("a map that does not open says why, with a way to try again", async () => {
    const { ui, map } = setup(() => Promise.reject(new RpcError("PermissionDenied", "the database does not let this login read the column", { details: { kind: "Forbidden" } })));
    const { container } = render(ui());
    await waitFor(() => container.querySelector("[role=alert]") !== null, "the error");
    expect(container.textContent).toContain("does not let this login read the column");
    expect(await axeViolations(container)).toEqual([]);
    expect(map.closeTable).not.toHaveBeenCalled();
    expect(made).toHaveLength(0);
  });

  test.each([
    [{ problem: "noPostgis", columns: [] }, "This database has no PostGIS"],
    [{ problem: "oldPostgis", columns: [], postgis: "2.5.4" }, "PostGIS 2.5.4 is too old for the map"],
    [{ problem: "noColumn", columns: [] }, "This table has no geometry or geography column"],
    [{ problem: "noSrid", srid: 0 }, "The shapes have no SRID, so their place is not known"],
    [{ empty: true, bounds: undefined }, "No shapes to draw"],
  ] as [Partial<DbMapTable>, string][])("why there is no map: %o", async (answer, words) => {
    const { mapId, ...rest } = { ...OPEN, ...answer };
    const { ui } = setup(async () => (answer.problem ? rest : { ...rest, mapId: mapId! }) as DbMapTable);
    const { container } = render(ui());
    await waitFor(() => container.querySelector("[data-testid=db-panel-state]") !== null, "the state");
    expect(container.textContent).toContain(words);
    expect(made).toHaveLength(0);
    expect(await axeViolations(container)).toEqual([]);
  });

  test("another column is another map; an undeclared SRID is told", async () => {
    const { ui, map, props } = setup({ columns: ["geom", "centre"], sridFromRows: true, srid: 4326 });
    let gone: () => void = () => {};
    map.closeTable.mockImplementation(() => new Promise((resolve) => (gone = () => resolve({}))));
    const { container } = render(ui());
    await drawn();
    expect(container.textContent).toContain("The first rows have EPSG:4326: rows with another one are not drawn.");
    await click(container.querySelector("[aria-label='Geometry column']"));
    await waitFor(() => document.querySelectorAll("[role=option]").length === 2, "the columns");
    await click([...document.querySelectorAll("[role=option]")].find((o) => o.textContent === "centre")!);
    // A connection keeps few maps open: the old one goes first.
    await waitFor(() => map.closeTable.mock.calls.length === 1, "the close");
    await settle(2);
    expect(map.openTable).toHaveBeenCalledTimes(1);
    gone();
    await waitFor(() => map.openTable.mock.calls.length === 2, "the other column");
    expect(map.openTable).toHaveBeenLastCalledWith({ connId: "c1", schema: "public", table: "parcels", column: "centre" });
    expect(props.navigate).toHaveBeenCalledWith(tableMapPlace({ schema: "public", table: "parcels", column: "centre" }), { replace: true });
  });

  test("disconnected; every word is a message", async () => {
    const { ui } = setup({ sridFromRows: true });
    const off = render(ui({ connId: null }));
    expect(off.container.textContent).toContain("Connect to orders-prod");
    off.unmount();
    await useLanguage("vi");
    try {
      const { container, unmount } = render(ui());
      await drawn();
      expect(container.textContent).toContain("Bản đồ của parcels");
      expect(await axeViolations(container)).toEqual([]);
      unmount();
      await useLanguage("pseudo");
      const pseudo = render(ui());
      await drawn();
      act(() => {
        made.at(-1)!.options.onTiles!({ full: true, error: null });
        made.at(-1)!.options.onPickKey!([]);
      });
      expect(leftovers(pseudo.container, [...DATA, "orders-prod", "public", "geom", "EPSG", "parcels"])).toEqual([]);
    } finally {
      await useLanguage("en");
    }
  });
});

test("the tree offers Open map for a table or view with shapes, once PostGIS has said which", async () => {
  const info = (name: string, kind = "table") => ({ name, kind });
  let detect: (v: unknown) => void = () => {};
  const client = {
    db: {
      schema: { schemas: async () => ["public"], tables: async () => [info("orders"), info("parcels"), info("seen", "view")] },
      map: { detect: () => new Promise((resolve) => (detect = resolve)) },
    },
  } as unknown as MightyClient;
  dbTreeData.load({ profile: record(), connId: "tm", client });
  await waitFor(() => treeOf("tm").schemas !== undefined, "the tree");
  const all = (nodes: readonly ResourceNode[]): ResourceNode[] => nodes.flatMap((n) => [n, ...all(n.children ?? [])]);
  const actions = (name: string) => all(dbTree(record(), "tm")).find((n) => n.label === name)?.actions?.map((a) => a.label) ?? [];
  // The tree does not wait for the answer.
  expect(actions("parcels")).toEqual(["Show diagram"]);
  const column = (table: string) => ({ schema: "public", table, column: "geom", kind: "geometry", type: "Point", srid: 4326 });
  detect({ postgis: "3.5.2", columns: [column("parcels"), column("seen")] });
  await waitFor(() => actions("seen").length === 1, "the answer");
  expect([actions("orders"), actions("parcels"), actions("seen")]).toEqual([["Show diagram"], ["Show diagram", "Open map"], ["Open map"]]);
  const openTab = vi.fn();
  await all(dbTree(record(), "tm")).find((n) => n.label === "parcels")!.actions![1]!.run({ openTab } as never);
  expect(openTab).toHaveBeenCalledWith({ kind: "db.map", params: { schema: "public", table: "parcels" }, title: "Map · parcels" });
  released("tm");
});
