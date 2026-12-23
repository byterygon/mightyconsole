// A map source (DOC-33 §8, TSK-75) in the browser: its form, its place in the pane, and a basemap
// that asks the server for everything, trusting neither its glyphs nor its pictures.
import { RpcError } from "@byterygon/ambidex";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ProfileSheet } from "@/app/dialogs/ProfileDialogs";
import { ConnectionList } from "@/app/sidebar/ConnectionList";
import { Toast } from "@/components/ui/toast";
import type { DbMapFile, DbMapSource } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import { testDraft } from "@/profiles/server";
import { dbTool } from "@/tools/db";
import { checkGlyphs, openMapSource, type TileServer } from "@/tools/db/basemap";
import { profile as schema } from "@/tools/db/map-source";
import { buildStyle } from "@/tools/db/map-style";
import { act, axeViolations, cleanup, click, render, settle, type as typeText, useLanguage } from "./support/render";
import { field, varint } from "./support/pmtiles";

afterEach(cleanup);

const signal = new AbortController().signal;
const bytes = (...parts: (number[] | Uint8Array)[]) => Uint8Array.from(parts.flatMap((p) => [...p]));
const buffer = (u: number[] | Uint8Array) => Uint8Array.from(u).buffer;
const message = (n: number, body: number[] | Uint8Array) => field(n, [...body]);

/** A range of glyphs with one glyph of these fields. */
const glyphs = (glyph: Uint8Array, times = 1) => {
  const one = message(3, glyph);
  return buffer(message(1, bytes(...Array.from({ length: times }, () => one))));
};
const glyph = (w: number, h: number, size: number) => bytes([8, 65], message(2, new Uint8Array(size)), [24, ...varint(w)], [32, ...varint(h)]);

test("glyphs that would make MapLibre take more memory than they have are refused", () => {
  expect(checkGlyphs(glyphs(glyph(2, 3, 72))).byteLength).toBeGreaterThan(72);
  expect(checkGlyphs(new ArrayBuffer(0)).byteLength).toBe(0);
  // Without a picture: a space.
  checkGlyphs(glyphs(bytes([8, 32], [24, 0], [32, 0])));
  for (const bad of [
    glyphs(glyph(2, 3, 10)),
    glyphs(bytes([8, 65], [24, ...varint(1_000_000)], [32, ...varint(1_000_000)])),
    glyphs(bytes([24, 200, 1], [32, 200, 1]), 3000),
    // A width that is not a number: the reader would take its length for one.
    glyphs(bytes(message(3, new Uint8Array(5000)))),
    buffer(bytes([8, 1])),
  ])
    expect(() => checkGlyphs(bad)).toThrow(/damaged|too large/);
});

const STYLE = JSON.stringify({
  version: 8,
  sources: { s0: { type: "raster", tiles: ["mc-map://source/t/0/{z}/{x}/{y}"], tileSize: 256 }, s2: { type: "vector", tiles: ["mc-map://source/t/1/{z}/{x}/{y}"] } },
  glyphs: "mc-map://source/g/{fontstack}/{range}",
  sprite: [{ id: "default", url: "mc-map://source/s/0" }],
  layers: [{ id: "l0", type: "symbol", source: "s2", "source-layer": "x", layout: { "text-field": 'a "mc-map://source/ b' } }],
});
const PNG = (w: number, h: number) => bytes([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52], [w >> 24, w >> 16, w >> 8, w, h >> 24, h >> 16, h >> 8, h].map((n) => n & 255));

/** The server's side: what it has per file, and what it was asked. */
function server(info: Partial<DbMapSource>, files: (file: DbMapFile) => Uint8Array) {
  const asked: { connId: string; file: DbMapFile }[] = [];
  let opened = 0;
  let gone = "";
  const map = {
    openSource: async () => ({ connId: `m${++opened}`, minZoom: 0, maxZoom: 14, bounds: [-180, -85, 180, 85], tileSize: 512, layers: [], attribution: "<a>OSM</a>", problems: [], ...info }),
    sourceFile: (input: { connId: string; file: DbMapFile }) => {
      asked.push(input);
      const result = input.connId === gone ? Promise.reject(new RpcError("NotFound", "no such connection", { details: { kind: "NotFound", resource: "connection" } })) : Promise.resolve({ bytes: 1 });
      result.catch(() => undefined);
      return { result, cancel: () => {}, async *chunks() { if (input.connId !== gone) yield files(input.file); } };
    },
  } as unknown as TileServer["map"];
  const disconnect = vi.fn(async () => ({}));
  return { map, db: { map, disconnect } as never, disconnect, asked, opened: () => opened, end: (connId: string) => { gone = connId; } };
}

describe("an open source", () => {
  test("its own style draws under the shapes, and asks only through the server", async () => {
    const s = server({}, (file) => {
      if (file.type === "style") return new TextEncoder().encode(STYLE);
      if (file.type === "tile") return file.source === 0 ? PNG(256, 256) : new Uint8Array([0x1a, 0x05]);
      if (file.type === "sprite") return file.image ? PNG(file.double ? 9000 : 64, 64) : new TextEncoder().encode('{"pin":{"x":0}}');
      return new Uint8Array(glyphs(glyph(2, 3, 72)));
    });
    const basemap = await openMapSource(s.db, { id: "P1", name: "Tiles" });
    expect(basemap.attribution).toBe("OSM");
    const tokens = { color: () => "#000000" };
    const style = buildStyle({ tokens, basemap: { ...basemap, id: 7 }, view: [0, 0, 1, 1], many: false });
    expect(style.sources["s0"]).toMatchObject({ tiles: ["mc-map://7/t/0/{z}/{x}/{y}"] });
    expect(style.glyphs).toBe("mc-map://7/g/{fontstack}/{range}");
    expect(style.sprite).toEqual([{ id: "default", url: "mc-map://7/s/0" }]);
    expect(style.layers.map((l) => l.id).slice(0, 3)).toEqual(["background", "l0", "shapes-fill"]);
    expect(style.layers[1]).toMatchObject({ layout: { "text-field": 'a "mc-map://source/ b' } });

    const load = (path: string) => basemap.load!(path, signal);
    expect(((await load("t/0/3/4/5")) as ArrayBuffer).byteLength).toBe(24);
    await expect(load("t/1/3/4/5")).rejects.toThrow("damaged");
    await load("g/Noto Sans Regular,Arial/256-511");
    expect(await load("s/0.json")).toEqual({ pin: { x: 0 } });
    await load("s/0.png");
    await expect(load("s/0@2x.png")).rejects.toThrow("picture");
    expect(s.asked.map((a) => a.file)).toEqual([
      { type: "style" },
      { type: "tile", source: 0, z: 3, x: 4, y: 5 },
      { type: "tile", source: 1, z: 3, x: 4, y: 5 },
      { type: "glyphs", fonts: "Noto Sans Regular,Arial", start: 256 },
      { type: "sprite", sprite: 0, double: false, image: false },
      { type: "sprite", sprite: 0, double: false, image: true },
      { type: "sprite", sprite: 0, double: true, image: true },
    ]);
  });

  test("an XYZ source draws in the theme's colours, and is opened once more when its handle ended", async () => {
    const s = server({ kind: "vector" }, () => new Uint8Array());
    const basemap = await openMapSource(s.db, { id: "P1", name: "Tiles" });
    const style = buildStyle({ tokens: { color: () => "#000000" }, basemap: { ...basemap, id: 3 }, view: [0, 0, 1, 1], many: false });
    expect(style.glyphs).toBeUndefined();
    expect(style.layers.map((l) => l.id)).toEqual(expect.arrayContaining(["basemap-water", "basemap-transportation-line"]));
    expect(await basemap.tile(0, 0, 0, signal)).toBeNull();
    s.end("m1");
    expect(await Promise.all([1, 2, 3].map((x) => basemap.tile(2, x, 0, signal)))).toEqual([null, null, null]);
    expect(s.opened()).toBe(2);
    expect(s.asked.at(-1)!.connId).toBe("m2");
    // The server is away when it is to be opened again: the next tile tries once more.
    s.end("m2");
    const away = vi.spyOn(s.map, "openSource").mockRejectedValueOnce(new Error("away"));
    await expect(basemap.tile(2, 0, 1, signal)).rejects.toThrow("away");
    expect(await basemap.tile(2, 0, 1, signal)).toBeNull();
    expect(s.asked.at(-1)!.connId).toBe("m3");
    expect(away).toHaveBeenCalledTimes(2);
    basemap.close!();
    await settle(1);
    expect(s.disconnect).toHaveBeenCalledWith({ connId: "m3" });
  });
});

describe("the form", () => {
  const input = (label: string) => document.getElementById([...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(label))!.htmlFor) as HTMLInputElement;
  const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name)!;
  async function sheet() {
    const onSave = vi.fn(async (_: ProfileRecord) => undefined);
    render(
      <Toast>
        <ProfileSheet open onOpenChange={() => undefined} tool={dbTool} source={dbTool.sources!} mode="add" takenNames={new Set()} onSave={onSave} />
      </Toast>,
    );
    await settle(2);
    return onSave;
  }

  test("saves an address; a mapbox:// one is refused at the field; axe clean in both languages", async () => {
    const onSave = await sheet();
    const dialog = () => document.querySelector<HTMLElement>("[role=dialog]")!;
    expect(dialog().textContent).toContain("Add map source");
    expect(dialog().textContent).toContain("Tiles are fetched by the server. Only GET, at most 4 MiB each.");
    await typeText(input("Name"), "Tiles");
    await typeText(input("URL"), "mapbox://styles/mapbox/streets-v12");
    await click(button("Save"));
    expect(dialog().textContent).toContain("mapbox:// addresses are not supported. Use the tile server's http or https address.");
    expect(onSave).not.toHaveBeenCalled();
    expect(await axeViolations(dialog())).toEqual([]);
    await typeText(input("URL"), "http://tiles.lan/style.json");
    // Said while it can still be changed: the headers go in clear text.
    expect(dialog().textContent).toContain("cross the network in clear text");
    await click(button("Save"));
    await settle(2);
    expect(onSave.mock.calls[0]![0]).toMatchObject({ tool: "db", fields: { kind: "map", address: "style", url: "http://tiles.lan/style.json", origins: [] } });
    cleanup();
    await useLanguage("vi");
    try {
      await sheet();
      expect(dialog().textContent).toContain("Thêm nguồn bản đồ");
      expect(await axeViolations(dialog())).toEqual([]);
    } finally {
      await useLanguage("en");
    }
  });

  const errors = (fields: Record<string, unknown>, secrets: Record<string, unknown> = {}) => {
    const { fields: base } = schema.defaults();
    return Object.keys(schema.validate({ id: "1", tool: "db", version: 1, name: "n", createdAt: "", updatedAt: "", extras: {}, fields: { ...base, ...fields }, secrets }));
  };
  test("checks what the server checks", () => {
    const xyz = { address: "xyz", url: "https://t/{z}/{x}/{y}.pbf" };
    expect(errors({ url: "https://t/style.json", origins: ["https://fonts.lan", ""] })).toEqual([]);
    expect(errors(xyz)).toEqual([]);
    for (const url of ["", "t/style.json", "ftp://t/s", "https://me:pw@t/s", "https://t/{z}"]) expect(errors({ url }), url).toEqual(["url"]);
    for (const url of ["https://t/{z}/{x}", "https://{z}.t/{z}/{x}/{y}", "https://t/{z}/{x}/{y}/{key}"]) expect(errors({ ...xyz, url }), url).toEqual(["url"]);
    expect(errors({ ...xyz, origins: ["https://f/path"] })).toEqual(["origins"]);
    expect(errors({ ...xyz, minZoom: 9, maxZoom: 3 })).toEqual(["maxZoom"]);
    expect(errors(xyz, { headerLines: "X-Key: 1\nnothing" })).toEqual(["headerLines"]);
    expect(errors(xyz, { headerLines: "X-Key: 1\nHOST : a" })).toEqual(["headerLines"]);
    expect(errors({ ...xyz, view: { lng: 105.8, lat: 21, zoom: 9.5 } })).toEqual([]);
    for (const view of [{ lng: 1, lat: 2 }, { lng: 1, lat: 86, zoom: 1 }]) expect(errors({ ...xyz, view })).toEqual(["view"]);
  });

  test("the headers' values are a secret of the server, their names a field", () => {
    const draft = testDraft({ id: "1", tool: "db", version: 1, name: "n", createdAt: "", updatedAt: "", extras: {}, fields: schema.defaults().fields, secrets: { headerLines: "X-Key: v4lue" } });
    expect(draft.secrets).toEqual({ headerValues: "X-Key: v4lue" });
    expect(draft.fields["headers"]).toEqual(["X-Key"]);
    expect(JSON.stringify(draft.fields)).not.toContain("v4lue");
  });
});

test("the pane has the map sources in a group of their own, which open as a form and never connect", async () => {
  const record = (id: string, name: string, fields: Record<string, unknown>): ProfileRecord => ({ id, tool: "db", version: 1, name, createdAt: "", updatedAt: "", fields, secrets: {}, extras: {}, owner: { kind: "personal" } });
  const calls = { connect: vi.fn(async () => true), edit: vi.fn(), add: vi.fn() };
  function Host() {
    const [selected, setSelected] = useState<string | null>(null);
    return (
      <ConnectionList
        tool={dbTool}
        profiles={[record("D", "orders", { engine: "postgresql", tls: { enabled: true } }), record("M", "Tiles", { ...schema.defaults().fields, url: "http://t/s.json" })]}
        recordStates={{}}
        conns={{}}
        selected={selected}
        onSelect={setSelected}
        onConnect={calls.connect}
        onDisconnect={() => {}}
        onOpenResource={() => {}}
        onAdd={() => {}}
        onAddSource={calls.add}
        onImport={() => {}}
        onEdit={calls.edit}
        onDuplicate={() => {}}
        onExport={() => {}}
        onDelete={() => {}}
        onUpdateProfile={async () => undefined}
      />
    );
  }
  const { container } = render(<Host />);
  await settle(2);
  const items = () => [...container.querySelectorAll<HTMLElement>("[role=treeitem]")];
  const row = (name: string) => items().find((i) => i.textContent!.includes(name))!;
  expect(items().map((i) => i.getAttribute("aria-level"))).toEqual(["1", "1", "2"]);
  expect(items()[1]!.textContent).toContain("Map sources");
  expect(items()[2]!.textContent).toContain("Unencrypted");
  await act(async () => void row("Tiles").dispatchEvent(new MouseEvent("dblclick", { bubbles: true, cancelable: true })));
  expect(calls.edit).toHaveBeenCalledWith("M");
  expect(calls.connect).not.toHaveBeenCalled();
  await click(row("Tiles"));
  await act(async () => void row("Tiles").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 })));
  await settle(2);
  const menu = [...document.querySelectorAll("[role=menuitem]")].map((m) => m.textContent!.trim());
  expect(menu).not.toContain("Connect");
  expect(menu.join()).toContain("Edit");
  await click(document.querySelector<HTMLElement>("[aria-label='Add map source']")!);
  expect(calls.add).toHaveBeenCalled();
  expect(await axeViolations(container)).toEqual([]);
});
