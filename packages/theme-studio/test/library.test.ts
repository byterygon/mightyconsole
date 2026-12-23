import { PRESET_LABELS } from "@byterygon/design-tokens";
import { describe, expect, test } from "vitest";
import { tidy } from "../src/panels/color-picker.tsx";
import { SHARE_LINK_MAX, SHARE_LINK_WARN, shareLink } from "../src/panels/use-dialog.tsx";
import { type SavedTheme, LIBRARY_BACKUP_KEY, LIBRARY_KEY, readLibrary, withSaved, savedLabel, withoutSaved, writeLibrary } from "../src/state/library.ts";
import { PRESETS, presetTheme } from "../src/state/presets.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), data };
}

const ocean = { schemaVersion: 1, name: "ocean", seeds: { radius: 9 } };
const forest = { schemaVersion: 1, name: "forest", seeds: { colors: { brand: { hue: 150 } } } };

describe("saved themes", () => {
  test("save, replace by name, remove; round-trip through storage as versioned JSON", () => {
    const storage = memoryStorage();
    expect(readLibrary(storage)).toEqual({ themes: [], diagnostics: [], available: true });
    let themes = withSaved([], { theme: ocean }, new Date("2026-11-16T10:00:00Z"));
    themes = withSaved(themes, { theme: forest }, new Date("2026-11-16T11:00:00Z"));
    themes = withSaved(themes, { theme: { ...ocean, seeds: { radius: 10 } } }, new Date("2026-11-16T12:00:00Z"));
    expect(themes.map((t) => [t.theme["name"], t.savedAt])).toEqual([
      ["ocean", "2026-11-16T12:00:00.000Z"],
      ["forest", "2026-11-16T11:00:00.000Z"],
    ]);
    expect(writeLibrary(themes, storage)).toBe(true);
    expect(JSON.parse(storage.data.get(LIBRARY_KEY)!).version).toBe(1);
    const read = readLibrary(storage);
    expect(read.themes).toEqual(themes);
    expect(withoutSaved(read.themes, "ocean").map((t) => t.theme["name"])).toEqual(["forest"]);
  });

  test("the typed name and the start are kept", () => {
    const storage = memoryStorage();
    writeLibrary(withSaved([], { theme: { ...ocean, name: "bien-xanh" }, label: "Biển xanh", start: { label: "ocean.json", theme: ocean } }), storage);
    const [only, ...rest] = readLibrary(storage).themes;
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ label: "Biển xanh", theme: { name: "bien-xanh" }, start: { label: "ocean.json", theme: ocean } });
  });

  test("a list from before TSK-340 still opens: no typed name, no start", () => {
    const old = { version: 1, themes: [{ savedAt: "2026-11-16T10:00:00.000Z", theme: { ...ocean, name: "shop-green" } }] };
    const { themes, diagnostics } = readLibrary(memoryStorage({ [LIBRARY_KEY]: JSON.stringify(old) }));
    expect(diagnostics).toEqual([]);
    expect(themes).toEqual(old.themes);
    expect(savedLabel(themes[0] as SavedTheme)).toBe("Shop green");
  });

  test.each([
    ["damaged", "{not json"],
    ["of another shape", JSON.stringify(["mine"])],
    ["from a newer Studio", JSON.stringify({ version: 2, themes: [{ savedAt: "x", theme: ocean, layers: [1] }] })],
    ["with an entry that is no theme", JSON.stringify({ version: 1, themes: [{ savedAt: "x", theme: ocean }, { theme: "junk" }] })],
  ])("a list %s is copied before a new one takes its place; an earlier copy stays", (_name, text) => {
    const storage = memoryStorage({ [LIBRARY_KEY]: text, [LIBRARY_BACKUP_KEY]: "earlier" });
    expect(writeLibrary(withSaved(readLibrary(storage).themes, { theme: forest }), storage)).toBe(true);
    expect([storage.data.get(LIBRARY_BACKUP_KEY), storage.data.get(`${LIBRARY_BACKUP_KEY}.2`)]).toEqual(["earlier", text]);
    // The new list reads whole, so nothing more is copied.
    expect(writeLibrary(readLibrary(storage).themes, storage)).toBe(true);
    expect(storage.data.size).toBe(3);
  });

  test("a damaged list that cannot be copied is not overwritten; a whole one is never copied", () => {
    const damaged = memoryStorage({ [LIBRARY_KEY]: "{not json" });
    const full = { ...damaged, setItem: (key: string, value: string) => { if (key !== LIBRARY_KEY) throw new Error("full"); damaged.setItem(key, value); } };
    expect(writeLibrary([], full)).toBe(false);
    expect(damaged.data.get(LIBRARY_KEY)).toBe("{not json");
    const whole = memoryStorage();
    for (const theme of [ocean, forest]) writeLibrary(withSaved(readLibrary(whole).themes, { theme }), whole);
    expect([...whole.data.keys()]).toEqual([LIBRARY_KEY]);
  });

  test("no storage, a throwing storage, broken JSON and a newer version are handled", () => {
    expect(readLibrary(undefined).available).toBe(false);
    expect(writeLibrary([], undefined)).toBe(false);
    const throwing = {
      getItem: (): string | null => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("full");
      },
    };
    expect(readLibrary(throwing).available).toBe(false);
    expect(writeLibrary([], throwing)).toBe(false);

    const broken = readLibrary(memoryStorage({ [LIBRARY_KEY]: "{not json" }));
    expect([broken.themes, broken.diagnostics[0]!.rule]).toEqual([[], "library-unreadable"]);

    const newer = readLibrary(
      memoryStorage({ [LIBRARY_KEY]: JSON.stringify({ version: 2, themes: [{ savedAt: "x", theme: { ...ocean, schemaVersion: 2, future: true } }, { theme: "junk" }] }) }),
    );
    expect(newer.themes.map((t) => t.theme)).toEqual([ocean]);
    expect(newer.diagnostics.map((d) => d.rule)).toEqual(["library-newer-version", "theme-newer-version", "theme-key-dropped"]);
  });
});

describe("presets, share link, hue label", () => {
  test("the bundled presets are the engine's, in its order, opened without $schema", () => {
    expect(PRESETS.map((p) => p.name)).toEqual(Object.keys(PRESET_LABELS));
    const paper = PRESETS.find((p) => p.name === "paper")!;
    expect(paper.theme["$schema"]).toBe("../theme.schema.json");
    expect(presetTheme(paper)["$schema"]).toBeUndefined();
    expect(presetTheme(paper)["seeds"]).toEqual(paper.theme["seeds"]);
  });

  test("a share link keeps the page address and replaces the hash", () => {
    expect(shareLink("file:///opt/studio/index.html#by=1&theme=old", "#by=1&theme=new")).toBe("file:///opt/studio/index.html#by=1&theme=new");
    expect(shareLink("https://tools.internal/studio/", "#by=1&theme=x")).toBe("https://tools.internal/studio/#by=1&theme=x");
    expect(SHARE_LINK_WARN).toBeLessThan(SHARE_LINK_MAX);
  });

  test("a hue with a fractional part keeps one decimal", () => {
    expect(tidy(282.5, 0.165)).toEqual({ hue: 282.5, chroma: 0.165 });
    expect(tidy(282.54, 0.1654)).toEqual({ hue: 282.5, chroma: 0.165 });
    expect(tidy(-10, 0.1)).toEqual({ hue: 350, chroma: 0.1 });
    expect(tidy(150, 0.12).hue).toBe(150);
  });
});
