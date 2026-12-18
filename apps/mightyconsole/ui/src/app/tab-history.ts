// A tab's own back and forward history (DOC-21 §3.7): the places it has been, at most 50, as a
// browser tab keeps its own. The tab's tool, profile, kind, params and title are always its current
// entry's: a step may cross tools and profiles (DOC-21 §3.2.1, Open question 68 (e)).
import type { TabEntry, TabHistory, TabPlace, TabRecord } from "@/tools/types";

export const TAB_HISTORY_LIMIT = 50;

/** Params compared by value, keys in any order. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export function placeOf(tab: TabRecord): TabPlace {
  return { kind: tab.kind, params: tab.params, title: tab.title };
}

/** Every step of the tab names its tool and profile; a step without them takes the tab's. */
export function fillEntries(tab: TabRecord): TabRecord {
  if (tab.history.entries.every((e) => e.tool !== undefined && e.profileId !== undefined)) return tab;
  const entries = tab.history.entries.map((e) => ({ ...e, tool: e.tool ?? tab.tool, profileId: e.profileId ?? tab.profileId }));
  return { ...tab, history: { entries, index: tab.history.index } };
}

/** Whether two steps show the same tool and profile. */
const sameSite = (tab: TabRecord, entry: TabEntry) => (entry.tool ?? tab.tool) === tab.tool && (entry.profileId ?? tab.profileId) === tab.profileId;

/** Whether `place` shows what `wanted` asks for: the same kind, and every param it gives equal. */
export function placeHas(place: Pick<TabPlace, "kind" | "params">, wanted: Pick<TabPlace, "kind" | "params">): boolean {
  return place.kind === wanted.kind && Object.entries(wanted.params).every(([k, v]) => sameValue(place.params[k], v));
}

function at(tab: TabRecord, history: TabHistory): TabRecord {
  const entry = history.entries[history.index]!;
  return { ...tab, tool: entry.tool ?? tab.tool, profileId: entry.profileId ?? tab.profileId, kind: entry.kind, params: entry.params, title: entry.title, history };
}

/** The step as the tab keeps it: with the tool and profile it shows. */
const entryOf = (tab: TabRecord, place: TabEntry): TabEntry => ({ ...place, tool: place.tool ?? tab.tool, profileId: place.profileId ?? tab.profileId });

/** A tab's first history: its one place. */
export function initialHistory(place: TabEntry): TabHistory {
  return { entries: [place], index: 0 };
}

/** A new step: the steps ahead are dropped, the oldest beyond 50 too. */
export function pushPlace(tab: TabRecord, place: TabEntry): TabRecord {
  if (sameSite(tab, place) && placeHas(placeOf(tab), place) && Object.keys(place.params).length === Object.keys(tab.params).length) return replacePlace(tab, place);
  const entries = [...tab.history.entries.slice(0, tab.history.index + 1), entryOf(tab, place)].slice(-TAB_HISTORY_LIMIT);
  return at(tab, { entries, index: entries.length - 1 });
}

/** The current step changed in place (a section shown, a title). */
export function replacePlace(tab: TabRecord, place: TabEntry): TabRecord {
  const entries = tab.history.entries.slice();
  // The same params stay the same object: what a screen keeps for the step is found by it (step-memory).
  const params = sameSite(tab, place) && sameValue(tab.params, place.params) ? tab.params : place.params;
  entries[tab.history.index] = entryOf(tab, { ...place, params });
  return at(tab, { entries, index: tab.history.index });
}

export function canGo(tab: TabRecord, delta: number): boolean {
  const next = tab.history.index + delta;
  return delta !== 0 && next >= 0 && next < tab.history.entries.length;
}

/** The tab `delta` steps away, or the same tab when it has no step there. */
export function goTab(tab: TabRecord, delta: number): TabRecord {
  return canGo(tab, delta) ? at(tab, { entries: tab.history.entries, index: tab.history.index + delta }) : tab;
}

/** The tab at step `index` (clamped). */
export function stepTab(tab: TabRecord, index: number): TabRecord {
  const clamped = Math.max(0, Math.min(index, tab.history.entries.length - 1));
  return clamped === tab.history.index ? tab : at(tab, { entries: tab.history.entries, index: clamped });
}

const isPlace = (v: unknown): v is TabEntry => {
  const p = v as Partial<TabEntry> | null;
  return (
    typeof p?.kind === "string" &&
    typeof p.title === "string" &&
    typeof p.params === "object" &&
    p.params !== null &&
    !Array.isArray(p.params) &&
    (p.tool === undefined || typeof p.tool === "string") &&
    (p.profileId === undefined || typeof p.profileId === "string")
  );
};

/**
 * A stored tab as this version keeps it: version 2 tabs bring their history, version 1 tabs (no
 * history) get one step; a history that does not hold together is dropped for the tab's place.
 * Steps stored before version 4 name no tool or profile: they are the tab's, which a tab could not
 * leave then. A version 3 preview mark is dropped: no tab is a preview any more (TSK-194).
 */
export function migrateTab(record: Omit<TabRecord, "history"> & { history?: unknown; preview?: unknown }): TabRecord {
  const { history, preview: _preview, ...tab } = record;
  const place: TabPlace = { kind: tab.kind, params: tab.params, title: tab.title };
  const h = history as Partial<TabHistory> | undefined;
  if (h && Array.isArray(h.entries) && h.entries.length > 0 && h.entries.every(isPlace) && Number.isInteger(h.index) && h.index! >= 0 && h.index! < h.entries.length) {
    const entries = h.entries.slice(-TAB_HISTORY_LIMIT);
    const index = Math.max(0, h.index! - (h.entries.length - entries.length));
    return fillEntries(at({ ...tab, history: { entries, index } }, { entries, index }));
  }
  return fillEntries({ ...tab, history: initialHistory(place) });
}

/** The kind of a tab showing the New tab page (DOC-21 §3.2.1, 68 (n)); its steps name no tool or profile. */
export const NEW_TAB_KIND = "shell.newtab";

export const isNewTab = (tab: { kind: string }): boolean => tab.kind === NEW_TAB_KIND;

/** The step of a New tab page: no tool, no profile. */
export const newTabEntry = (title: string): TabEntry => ({ kind: NEW_TAB_KIND, params: {}, title, tool: "", profileId: "" });

/** The kind of the Settings tab (TSK-304, guidelines §3: a full page); `params.view` is its section. At most one is open. */
export const SETTINGS_KIND = "shell.settings";

export const isSettingsTab = (tab: { kind: string }): boolean => tab.kind === SETTINGS_KIND;

/** A tab the shell draws itself, with no tool or profile: the New tab page, Settings. */
export const isShellTab = (tab: { kind: string }): boolean => tab.kind === NEW_TAB_KIND || tab.kind === SETTINGS_KIND;

/** A step of the Settings tab at a section. */
export const settingsEntry = (title: string, view: string): TabEntry => ({ kind: SETTINGS_KIND, params: { view }, title, tool: "", profileId: "" });
