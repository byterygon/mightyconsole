// The state behind the screen, without a browser: steps back and forward, reset, names, the seven
// controls, the readable check, and where a theme from outside is taken to have started.
import { fixAll, mainNearDanger, presetLabel } from "@byterygon/design-tokens";
import { describe, expect, test } from "vitest";
import { checkOf } from "../src/check.ts";
import { derive } from "../src/engine.ts";
import { READY_COLOURS, controlChanged, looksSame, mainOf, movedToRead, resetControl, setCorners, setFont, setMain, setScheme, setSpacing, setTextSize, setTone, shadeOf, toneOf } from "../src/state/controls.ts";
import type { Library } from "../src/state/library.ts";
import { freshLabel, labelOf, slugOf } from "../src/state/names.ts";
import { PRESETS, newTheme, presetTheme } from "../src/state/presets.ts";
import { givenOut, resume, startPreset } from "../src/state/resume.ts";
import { edit, isChanged, isWorthKeeping, redo, reset, undo } from "../src/state/session.ts";
import { type ThemeDoc, sameContent } from "../src/state/theme-edit.ts";
import { viewOf } from "../src/state/view.ts";

const empty: Library = { themes: [], diagnostics: [], available: true };
const look = (name: string) => PRESETS.find((preset) => preset.name === name)!;
const base = look("default").theme;
const session = () => startPreset(look("default"), empty);
const corners = (px: number, at: number, press = 0) => (s: ReturnType<typeof session>) => edit(s, { theme: setCorners(s.now.theme, px) }, { what: "Corners", key: "corners", at, press });

describe("undo, redo and reset", () => {
  test("every edit is one step back and forward, and a new edit ends the way forward", () => {
    const start = session();
    const round = corners(10, 0)(start);
    const big = edit(round, { theme: setTextSize(round.now.theme, 16) }, { what: "Text size" });
    expect(big.past.map((step) => step.what)).toEqual(["Corners", "Text size"]);
    expect(undo(big).now).toEqual(round.now);
    expect(undo(undo(big)).now).toEqual(start.now);
    expect(redo(undo(big)).now).toEqual(big.now);
    expect(undo(undo(undo(big))).now).toEqual(start.now);
    expect(edit(undo(big), { label: "Shop" }, { what: "Name" }).future).toEqual([]);
  });

  test("a drag and quick steps of one control are one step; another press later is another", () => {
    let s = session();
    for (const [px, at] of [[5, 0], [6, 2000], [7, 9000]] as const) s = corners(px, at, 1)(s);
    expect(s.past).toHaveLength(1);
    s = corners(8, 20_000, 2)(s);
    s = corners(9, 20_300)(s);
    expect(s.past).toHaveLength(2);
    expect(undo(s).now.theme).toMatchObject({ seeds: { radius: 7 } });
  });

  test("an edit that changes nothing is no step", () => {
    const s = corners(10, 0)(session());
    expect(corners(10, 5000)(s)).toBe(s);
  });

  test("light or dark follows the theme's own when that changes, and comes back with undo", () => {
    const s = session();
    const dark = edit(s, { theme: setScheme(s.now.theme, "dark") }, { what: "Opens in" });
    expect(dark.view.mode).toBe("dark");
    expect(undo(dark).view.mode).toBe("light");
    // The switch above the preview is not a step.
    const looked = { ...corners(9, 0)(s), view: { mode: "dark", density: "comfortable" } } as const;
    expect(undo(looked).view.mode).toBe("dark");
  });

  test("Reset goes back to the look, keeps the name, and can be undone", () => {
    const named = edit(corners(12, 0)(session()), { label: "Shop green" }, { what: "Name" });
    const clean = reset(named);
    expect(sameContent(clean.now.theme, base)).toBe(true);
    expect(clean.now.label).toBe("Shop green");
    expect(isChanged(clean)).toBe(false);
    expect(undo(clean).now).toEqual(named.now);
  });

  test("a look opened and left alone is not worth keeping, also after every change was undone", () => {
    const s = session();
    expect(isWorthKeeping(s)).toBe(false);
    const changed = corners(12, 0)(s);
    expect(isWorthKeeping(changed)).toBe(true);
    expect(isWorthKeeping(undo(changed))).toBe(false);
    expect(isWorthKeeping(edit(s, { label: "Mine" }, { what: "Name" }))).toBe(true);
  });
});

describe("names", () => {
  test("a typed name gives a file name; a file name reads as words", () => {
    expect(slugOf("Cửa hàng Đỏ, 2026")).toBe("cua-hang-do-2026");
    expect(slugOf("日本")).toBe("my-theme");
    expect([labelOf("shop-green"), labelOf("From a link"), labelOf("")]).toEqual(["Shop green", "From a link", "My theme"]);
  });
  test("a name in use gets a number", () => {
    expect(freshLabel("Byterygon copy", [])).toBe("Byterygon copy");
    expect(freshLabel("Byterygon copy", ["Byterygon copy"])).toBe("Byterygon copy 2");
    expect(freshLabel("Shop green 2", ["shop green", "Shop Green 2"])).toBe("Shop green 3");
  });
});

describe("the main colour", () => {
  const pick = (colour: string, theme: ThemeDoc = newTheme(look("default"), "t")) => {
    const next = setMain(theme, base, colour)!;
    return { ...next, main: mainOf(derive(next.theme).set), derived: derive(next.theme) };
  };

  test.each(READY_COLOURS.map(([hex, name]) => [name, hex] as const))("%s is kept as it is shown, and is readable", (_name, hex) => {
    const { main, derived } = pick(hex);
    expect(looksSame(main, hex)).toBe(true);
    expect(checkOf(derived)).toMatchObject({ ok: true, title: "Text is easy to read" });
  });

  test("a light one stays on buttons; the engine gives outlines a shade and nothing is written for it", () => {
    const { theme, main, derived } = pick("#ffd400");
    expect(looksSame(main, "#ffd400")).toBe(true);
    expect(shadeOf(derived.set)).toMatch(/^#[0-9a-f]{6}$/);
    expect(checkOf(derived).ok).toBe(true);
    expect(Object.keys(theme["overrides"] as object).filter((path) => !(path in (base["overrides"] as object)))).toEqual([]);
  });

  test("one that cannot stay becomes the closest one text is readable on; black is only the closest a theme holds", () => {
    const grey = pick("#808080");
    expect(looksSame(grey.main, "#808080")).toBe(false);
    expect([movedToRead(grey.theme, grey.typed), checkOf(grey.derived).ok]).toEqual([true, true]);
    const black = pick("#000000");
    expect([movedToRead(black.theme, black.typed), checkOf(black.derived).ok]).toEqual([false, true]);
  });

  test("rgb(), oklch() and a code without # are colours; words are not", () => {
    for (const text of ["rgb(31, 138, 76)", "rgb(31 138 76)", "1f8a4c", "#1F8A4C"]) expect(pick(text).typed).toBe("#1f8a4c");
    expect(setMain(base, base, "oklch(0.55 0.11 230)")).toBeDefined();
    expect(setMain(base, base, "nice green")).toBeUndefined();
  });

  test("a look that fixes its own colours lets go of them (Aurora)", () => {
    const { main, derived } = pick("#1e874a", newTheme(look("aurora"), "t"));
    expect(looksSame(main, "#1e874a")).toBe(true);
    expect(derived.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  test("close to the red of Delete is known, and is no problem of the theme", () => {
    expect(mainNearDanger(pick("#c8372d").derived.set)).toBe(true);
    expect(mainNearDanger(pick("#1f8a4c").derived.set)).toBe(false);
    expect(checkOf(pick("#c8372d").derived).ok).toBe(true);
  });
});

describe("the other controls", () => {
  test("a tinted background follows the main colour", () => {
    const tinted = setTone(newTheme(look("default"), "t"), base, "tinted");
    const green = setMain(tinted, base, "#1f8a4c")!.theme;
    expect(toneOf(green, base)).toBe("tinted");
    expect(derive(green).seeds.colors["neutral"]!.hue).toBeCloseTo(derive(green).seeds.colors["brand"]!.hue!, 1);
  });

  test.each(PRESETS.map((preset) => [preset.name, preset] as const))("%s: each control resets alone, and resetting all gives the look back", (_name, preset) => {
    const was = preset.theme;
    let theme = newTheme(preset, "t");
    theme = setMain(theme, was, "#1f8a4c")!.theme;
    theme = setTone(theme, was, "warm");
    theme = setCorners(theme, 11);
    theme = setTextSize(theme, 17);
    theme = setFont(theme, preset.name === "classic" ? "code" : "inter");
    theme = setSpacing(theme, viewOf(was).density === "compact" ? "comfortable" : "compact");
    theme = setScheme(theme, viewOf(was).mode === "dark" ? "light" : "dark");
    const all = ["main", "tone", "corners", "size", "font", "spacing", "scheme"] as const;
    for (const control of all) {
      expect(controlChanged(theme, was, control), control).toBe(true);
      expect(controlChanged(resetControl(theme, was, control), was, control), control).toBe(false);
    }
    expect(sameContent(all.reduce((now, control) => resetControl(now, was, control), theme), was)).toBe(true);
  });
});

describe("the readable check", () => {
  test("what has no name of its own is said last", () => {
    const { where } = checkOf(derive({ schemaVersion: 1, name: "faded", overrides: { "color.neutral.11": "oklch(0.7 0.012 275)" } }));
    expect(where).toBe("Secondary text, code, terminal text, other parts, in light");
  });
  test("names what is hard to read and where; the engine's fix clears it", () => {
    const theme = { ...newTheme(look("default"), "t"), overrides: { ...(base["overrides"] as object), "color.fg.muted": { light: "{color.neutral.6}" } } };
    const check = checkOf(derive(theme));
    expect(check).toMatchObject({ ok: false, title: "1 text is hard to read", where: "Secondary text, in light" });
    expect(checkOf(derive(fixAll(theme).theme)).ok).toBe(true);
  });
  test("a value the engine cannot use is a problem too", () => {
    const theme = { ...newTheme(look("default"), "t"), overrides: { "color.nowhere": "{color.brand.9}" } };
    expect(checkOf(derive(theme))).toMatchObject({ ok: false, title: "1 value cannot be used" });
  });
});

describe("a theme from outside", () => {
  test("a built-in look is known by its content, whatever its name", () => {
    const s = resume({ ...presetTheme(look("paper")), name: "Our paper" }, { mode: "dark", density: "comfortable" }, "link", empty);
    expect([s.start.preset, s.now.label, s.now.theme["name"], s.view.mode, isWorthKeeping(s)]).toEqual(["paper", "Our paper", "our-paper", "dark", false]);
  });
  test("a link resets to itself and is kept; the page's own theme only once it is changed", () => {
    const theme = { ...setCorners(newTheme(look("default"), "shop"), 9) };
    const view = viewOf(theme);
    const link = resume(theme, view, "link", empty);
    expect([link.start.label, isChanged(link), isWorthKeeping(link)]).toEqual(["Shop", false, true]);
    const host = resume(theme, view, "host", empty);
    expect([host.start.label, isWorthKeeping(host)]).toEqual([presetLabel("default"), true]);
    const own = resume({ schemaVersion: 1, name: "shop", seeds: { radius: 9 } }, view, "host", empty);
    expect(isWorthKeeping(own)).toBe(false);
  });
  test("a theme kept here goes on under its name; another one of that name gets a number", () => {
    const theme = setCorners(newTheme(look("default"), "shop"), 9);
    const library: Library = { ...empty, themes: [{ theme, savedAt: "", label: "SHOP!", start: { preset: "slate" } }] };
    const same = resume(theme, viewOf(theme), "link", library);
    expect([same.now.label, same.kept, same.start.preset]).toEqual(["SHOP!", library.themes[0], "slate"]);
    const other = resume(setCorners(theme, 3), viewOf(theme), "link", library);
    expect([other.now.label, other.now.theme["name"], other.kept]).toEqual(["Shop 2", "shop-2", null]);
  });
  test("this browser's last state wins over an older theme kept under its name, which stays", () => {
    const old = { schemaVersion: 1, name: "my-theme", seeds: { radius: 2 } };
    const library: Library = { ...empty, themes: [{ theme: old, savedAt: "" }] };
    const s = resume({ ...old, seeds: { radius: 12 } }, viewOf(old), "storage", library);
    expect(s.now).toMatchObject({ label: "My theme 2", theme: { name: "my-theme-2", seeds: { radius: 12 } } });
    expect([s.kept, isWorthKeeping(s)]).toEqual([null, true]);
  });
  test("an untouched look is given out as the look, a changed one as its own theme", () => {
    const s = startPreset(look("paper"), empty);
    expect(givenOut(s)).toEqual(presetTheme(look("paper")));
    expect(givenOut(corners(1, 0)(s))["name"]).toBe("paper-copy");
  });
});
