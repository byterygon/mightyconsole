// Making a session from a theme that comes from outside: the address, this browser, a file, or the
// page the Studio is part of. What it started from is not in a theme file, so it is found again:
// kept beside the theme in this browser, else a built-in look with the same content, else (for this
// browser's own last state) the look its description names, else the theme as it was opened.
import type { Library, SavedTheme } from "./library.ts";
import { savedLabel, themeName } from "./library.ts";
import { freshLabel, labelOf, slugOf } from "./names.ts";
import { PRESETS, type Preset, newTheme } from "./presets.ts";
import { type Session, type Start, openSession } from "./session.ts";
import { type ThemeDoc, sameContent } from "./theme-edit.ts";
import { type View, viewOf } from "./view.ts";

/** Where a theme comes from: a link or a file, this browser's last state, or the page around the Studio. */
export type Origin = "link" | "storage" | "host";

const presetStart = (preset: Preset): Start => ({ label: preset.label, preset: preset.name, theme: newTheme(preset, preset.name) });

function savedStart({ start, theme }: SavedTheme): Start {
  if (start && "preset" in start) {
    const preset = PRESETS.find(({ name }) => name === start.preset);
    if (preset) return presetStart(preset);
  } else if (start) return { label: start.label, preset: null, theme: start.theme };
  return describedStart(theme) ?? { label: labelOf(themeName(theme)), preset: null, theme };
}

/** `duplicateTheme` and `by-tokens preset create` write which look a theme was copied from. */
function describedStart(theme: ThemeDoc): Start | undefined {
  const name = /^Based on the ([a-z0-9-]+) preset\.$/.exec(String(theme["description"] ?? ""))?.[1];
  const preset = PRESETS.find((item) => item.name === name);
  return preset && presetStart(preset);
}

const labels = (library: Library) => library.themes.map(savedLabel);

/** A new theme from a built-in look: "Byterygon copy". */
export function startPreset(preset: Preset, library: Library): Session {
  const label = freshLabel(`${preset.label} copy`, labels(library));
  const theme = newTheme(preset, slugOf(label));
  return openSession({ theme, label, start: presetStart(preset), view: viewOf(theme) });
}

/** A theme this browser keeps, opened again. */
export function openKept(saved: SavedTheme, view: View = viewOf(saved.theme)): Session {
  return openSession({ theme: saved.theme, label: savedLabel(saved), start: savedStart(saved), view, kept: saved, keep: true });
}

export function resume(given: ThemeDoc, view: View, origin: Origin, library: Library): Session {
  const name = themeName(given);
  // Another theme kept under the same name stays as it is, also when this one is the browser's own last
  // state: an older Studio did not keep every edit, and a full browser refuses to. This one takes a free name.
  const namesake = library.themes.find(({ theme }) => themeName(theme) === name);
  if (namesake && sameContent(namesake.theme, given)) return openKept(namesake, view);
  const preset = PRESETS.find(({ theme }) => sameContent(theme, given));
  const label = freshLabel(PRESETS.some((item) => item.name === name) ? `${labelOf(name)} copy` : labelOf(name), labels(library));
  const theme = { ...given, name: slugOf(label) };
  if (preset) return openSession({ theme, label, start: presetStart(preset), view });
  const start = (origin === "storage" && namesake?.start ? savedStart(namesake) : origin === "link" ? undefined : describedStart(given)) ?? { label: labelOf(name), preset: null, theme: given };
  return openSession({ theme, label, start, view, keep: origin !== "host" });
}

/** The theme as the page around the Studio, the address and the store get it: an untouched look is the look itself. */
export function givenOut(session: Session): ThemeDoc {
  const untouched = !session.keep && session.now.label === session.first && sameContent(session.now.theme, session.start.theme);
  const preset = untouched ? PRESETS.find(({ name }) => name === session.start.preset) : undefined;
  if (!preset) return session.now.theme;
  const { $schema: _schema, ...theme } = structuredClone(preset.theme) as ThemeDoc & { $schema?: unknown };
  return theme;
}
