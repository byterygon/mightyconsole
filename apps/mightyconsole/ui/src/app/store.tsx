// The app's state (Mightyconsole spec §3, §4): profiles and their live connections, tabs, the
// selected tool, layout, settings, dialogs and the server's status. Tabs and layout persist in the
// `workspace` store, settings in `settings` (spec §4.1), written shortly after each change. Each
// tab keeps its own back and forward history (DOC-21 §3.7), saved with it. Tabs are grouped by tool
// (DOC-21 §3.2.1, TSK-111): `tabs` is kept in group order, each group's tabs together.
import { type Dispatch, type ReactNode, createContext, useContext, useEffect, useReducer, useRef } from "react";
import type { AppInfo } from "@/gen/api";
import type { RecordState } from "@/profiles/migrate";
import type { ProfileRecord } from "@/profiles/record";
import type { AppStorage, WorkspaceKey } from "@/profiles/storage";
import type { DescribedError, LiveState, TabEntry, TabPlace, TabRecord } from "@/tools/types";
import { type Appearance, DEFAULT_APPEARANCE, isPreset } from "./presets";
import type { ServerStatus } from "./supervisor";
import { SETTINGS_KIND, fillEntries, goTab, initialHistory, isShellTab, migrateTab, newTabEntry, placeHas, placeOf, pushPlace, replacePlace, settingsEntry, stepTab } from "./tab-history";

export const SETTINGS_VERSION = 1;
/**
 * The `tabs` workspace document: version 2 added each tab's history (DOC-21 §3.7), version 3 the
 * groups' order and each group's last focused tab (TSK-111), version 4 one flat strip without
 * groups or preview tabs, each step naming its tool and profile (DOC-21 §3.2.1, TSK-194).
 */
export const TABS_VERSION = 4;
/** Closed tabs kept with their history while the page lives, so a browser step back reopens one. */
export const CLOSED_TABS_KEPT = 20;

/** A closed tab and where it was in the strip, so Reopen closed tab puts it back there (68 (o)). */
export type ClosedTab = TabRecord & { closedAt: number };

export interface Settings extends Appearance {
  editorFontSize: number;
  /** Messages kept in a live view (spec §3.6, Open question 10). */
  liveBuffer: number;
  /** Lines kept in a log view. */
  logBuffer: number;
  /** Messages a consume reads by default. */
  consumeLimit: number;
  /** The order of a Temporal workflow's History and Timeline (TSK-109): newest first unless changed. */
  historyOrder: "newest" | "oldest";
  /** The view each JSON view was last left in, by its `modeKey` (TSK-112): tree or text. A view without an entry starts in its own default. */
  jsonModes: Record<string, "tree" | "text">;
  /** The message detail pane of each kind of tab that has one (TSK-112): its size, side and whether it fills the view. */
  detailPanes: Record<string, DetailPane>;
  /** How long a jq query may run on the server, in ms (TSK-113, spec §5.4.1: 0.5 to 30 s). */
  jqTimeoutMs: number;
  /** How long the filter's jq may run on one message of a live view, in ms (TSK-143, spec §5.4: 0.5 to 30 s). */
  jqFilterTimeoutMs: number;
}

/** A message view's detail pane. `size` is the detail's percent of the view; `side` null follows the view's width. */
export interface DetailPane {
  size: number;
  side: "bottom" | "right" | null;
  maximized: boolean;
}

export const DETAIL_PANE_LIMITS = { min: 20, max: 80 } as const;
export const DEFAULT_DETAIL_PANE: DetailPane = { size: 50, side: null, maximized: false };

export const DEFAULT_SETTINGS: Settings = { ...DEFAULT_APPEARANCE, editorFontSize: 13, liveBuffer: 10_000, logBuffer: 50_000, consumeLimit: 500, historyOrder: "newest", jsonModes: {}, detailPanes: {}, jqTimeoutMs: 2000, jqFilterTimeoutMs: 1000 };

export interface Layout {
  sidebarOpen: boolean;
  /** Percent sizes of the sidebar and the main area. */
  shellSizes: number[];
  /** The selected tool. */
  tool: string;
  /**
   * The tool navigation (DOC-21 §3.1): `true` the rail, `false` the drawer, `null` by window
   * width (the drawer from 1280 px, the rail below).
   */
  navCollapsed: boolean | null;
  /** Tools pinned to the top of the navigation, in pin order. */
  pinnedTools: string[];
  /** Navigation categories the user folded. */
  closedCategories: string[];
}

/** The expanded tree nodes of each profile (tree ids, `p:<profile id>` and below), saved as the workspace's `tree` (DOC-21 §3.2.1). */
export type TreeExpanded = Record<string, string[]>;

/**
 * A reveal of the focused tab's node (DOC-21 §3.2.1): the tree selects `path`'s deepest node that
 * it draws, and the last one once it shows. `seq` counts reveals, so one can be asked again.
 */
export interface Reveal {
  profileId: string;
  /** Tree ids from the profile node down; the last is the tab's node. */
  path: string[];
  seq: number;
}

export interface Persisted {
  /** Where this window's tab set is saved: `tabs:<window id>` (68 (h)), or `tabs` without window sets. */
  tabsKey?: WorkspaceKey;
  /** In strip order. */
  tabs: TabRecord[];
  activeTab: string | null;
  /** The expanded tree nodes per profile. */
  treeExpanded?: TreeExpanded;
  layout: Layout;
  settings: Settings;
}

/** A profile's connection as the UI tracks it. */
export interface ConnState {
  status: "disconnected" | "connecting" | "connected" | "reconnecting" | "failed";
  connId: string | null;
  error?: DescribedError;
  message?: string;
  /** When the status became `connecting` or `reconnecting`, for "still waiting" after 10 s. */
  since?: number;
}

export type Dialog =
  | { kind: "none" }
  /** `name` fills a new profile's name (a link's missing profile). */
  /** `copyOf` adds a new profile from another's settings (Duplicate as personal); `owner` is a new one's owner (Add connection to a workspace). */
  | { kind: "profile"; tool: string; source?: boolean; editId?: string; duplicateOf?: string; copyOf?: string; owner?: string; name?: string }
  | { kind: "deleteProfile"; id: string }
  | { kind: "export"; ids: string[] | null }
  /** DOC-25 §3.4.9: the browser's own profiles to the server. */
  | { kind: "moveProfiles" }
  | { kind: "import" }
  | { kind: "about" }
  | { kind: "shortcuts" }
  | { kind: "closeTab"; id: string };

export interface State {
  profiles: ProfileRecord[] | null;
  recordStates: Record<string, RecordState>;
  storageKind: "indexeddb" | "memory";
  conns: Record<string, ConnState>;
  /** In strip order (DOC-21 §3.2.1): one flat strip, any tab moved anywhere. */
  tabs: TabRecord[];
  activeTab: string | null;
  /** The last closed tabs, newest first (memory only). */
  closedTabs: ClosedTab[];
  /** How many times each tab was reloaded (memory only): its screen is keyed by it. */
  reloads: Record<string, number>;
  /** Live state per tab, from the tab components. */
  live: Record<string, LiveState | null>;
  layout: Layout;
  settings: Settings;
  server: ServerStatus;
  info: AppInfo | null;
  dialog: Dialog;
  paletteOpen: boolean;
  selectedNode: string | null;
  /** The expanded tree nodes per profile (DOC-21 §3.2.1): the store's, so a reveal works across tools. */
  treeExpanded: TreeExpanded;
  /** The focused tab's node, until the tree has selected it or the person picks another. */
  reveal: Reveal | null;
  /** The last reveal's seq: each reveal counts on from it. */
  revealSeq: number;
  diagnostics: string[];
  /** A link naming a profile this browser lacks (DOC-21 §3.7): its page shows in a link tab. */
  missingLink: MissingLink | null;
}

/** What a link to a missing profile names. */
export interface MissingLink {
  tool: string;
  profileName: string;
  /** The router href, without the base path. */
  href: string;
  /** The place it points to; `null` for a profile's own URL. */
  place: Omit<TabPlace, "title"> | null;
  /** The link tab's title: the place's, or the profile name. */
  title: string;
}

export type Action =
  | { type: "profiles"; profiles: ProfileRecord[]; recordStates?: Record<string, RecordState> }
  | { type: "conn"; profileId: string; conn: ConnState }
  | { type: "connsReset"; status: ConnState["status"]; message?: string }
  /**
   * Opens a tab right of the focused one (DOC-21 §3.2.1, Open question 68 (q)). By default a tab
   * already showing the place is focused instead (a URL that arrives, §3.7); `merge: false` always
   * adds one (Open in new tab, Mod+click: never merged, (f)), and `background` leaves the focus.
   */
  | { type: "openTab"; tab: TabRecord; merge?: boolean; background?: boolean }
  /**
   * A step of the tab: pushed onto its history, or replacing its current step. The place may name
   * another tool and profile: a tab steps across them as a browser tab across sites (68 (e)).
   */
  | { type: "navigateTab"; id: string; place: TabEntry; replace?: boolean }
  /** Back (`-1`) or forward (`1`) in the tab's history. */
  | { type: "tabGo"; id: string; delta: number }
  /** The tab at a step of its history, activated. */
  | { type: "tabStep"; id: string; step: number }
  /** A closed tab back where it was, at a step of its history. */
  | { type: "reopenTab"; id: string; step: number }
  /** A copy of the tab with its history, right of it and focused; never pinned (68 (a), (g), (y)). */
  | { type: "duplicateTab"; id: string }
  /** Pinned tabs come first (68 (y)): pinning moves the tab to the end of them, unpinning to the start of the others. */
  | { type: "pinTab"; id: string; pinned: boolean }
  /** The tab's screen mounted again at its place; its live state goes (68 (o)). */
  | { type: "reloadTab"; id: string }
  /** A New tab page at the end of the strip, focused (68 (n), (q)); `title` in the UI's language. */
  | { type: "newTab"; title: string }
  /** Focuses the Settings tab, at `view` when given, or opens it at the end of the strip (TSK-304). */
  | { type: "settingsTab"; title: string; view?: string }
  /** Another window's saved tabs, restored at the end of this strip (68 (i), Restore here); the first is focused. */
  | { type: "adoptTabs"; tabs: TabRecord[] }
  | { type: "closeTab"; id: string }
  | { type: "activateTab"; id: string }
  /** A tab moved to `index` in the strip. */
  | { type: "moveTab"; id: string; index: number }
  | { type: "live"; id: string; live: LiveState | null }
  | { type: "layout"; layout: Partial<Layout> }
  | { type: "settings"; settings: Partial<Settings> }
  | { type: "server"; status: ServerStatus }
  | { type: "info"; info: AppInfo }
  | { type: "dialog"; dialog: Dialog }
  | { type: "palette"; open: boolean }
  /** A node picked by the person; it ends a reveal in progress. */
  | { type: "select"; nodeId: string | null }
  /** A node selected by a reveal (the tree drew it); `done` when it is the tab's own node. */
  | { type: "revealed"; seq: number; nodeId: string; done: boolean }
  /** Shows the focused tab's node in the tree: its tool, its ancestors expanded, then selected. */
  | { type: "reveal"; tool: string; profileId: string; path: string[] }
  /** The expanded nodes of one profile's tree. */
  | { type: "treeExpanded"; profileId: string; ids: string[] }
  /** A browser profile moved to the server under a new id (DOC-25 §3.4.9): its tabs and tree follow. */
  | { type: "remapProfile"; from: string; to: string }
  | { type: "diagnostic"; line: string }
  /** The missing-profile page shown, or dropped. */
  | { type: "missingLink"; link: MissingLink | null };

export function initialState(persisted: Persisted, storageKind: "indexeddb" | "memory"): State {
  return {
    profiles: null,
    recordStates: {},
    storageKind,
    conns: {},
    tabs: persisted.tabs.map(fillEntries),
    activeTab: persisted.activeTab,
    closedTabs: [],
    reloads: {},
    live: {},
    layout: persisted.layout,
    settings: persisted.settings,
    server: "connecting",
    info: null,
    dialog: { kind: "none" },
    paletteOpen: false,
    selectedNode: null,
    treeExpanded: persisted.treeExpanded ?? {},
    reveal: null,
    revealSeq: 0,
    diagnostics: [],
    missingLink: null,
  };
}

/** The tab to focus when the focused tab closes (DOC-21 §3.2.1): its right neighbour, else its left. */
function nextAfterClose(state: State, closing: TabRecord): string | null {
  const i = state.tabs.indexOf(closing);
  return (state.tabs[i + 1] ?? state.tabs[i - 1])?.id ?? null;
}

/** How many pinned tabs lead the strip. */
const pinnedCount = (tabs: readonly TabRecord[]) => tabs.filter((t) => t.pinned).length;

/** An id like `id` that no tab has. */
function freeId(tabs: readonly TabRecord[], id: string): string {
  const taken = new Set(tabs.map((t) => t.id));
  let free = id;
  for (let n = 2; taken.has(free); n++) free = `${id}#${n}`;
  return free;
}

/** `tab` inserted right of the tab at `at` (at the end when -1), never among the pinned ones unless it is one. */
function insertRight(tabs: readonly TabRecord[], at: number, tab: TabRecord): TabRecord[] {
  const floor = tab.pinned ? 0 : pinnedCount(tabs);
  const index = at < 0 ? tabs.length : Math.max(at + 1, floor);
  return [...tabs.slice(0, index), tab, ...tabs.slice(index)];
}

/** What a tab shows: when a step changes it, the screen is another one and its live state goes. */
const siteOf = (t: TabRecord) => `${t.tool}\n${t.profileId}\n${t.kind}`;

export function reducer(state: State, action: Action): State {
  const next = reduce(state, action);
  if (next === state || next.tabs === state.tabs) return next;
  // A tab that stepped to another tool, profile or kind of place has a new screen: the old one's
  // live state does not hold for it (its screen reports its own).
  let live = next.live;
  for (const t of next.tabs) {
    const before = state.tabs.find((b) => b.id === t.id);
    if (before && before !== t && siteOf(before) !== siteOf(t) && live[t.id] !== undefined) {
      const { [t.id]: _, ...rest } = live;
      live = rest;
    }
  }
  return live === next.live ? next : { ...next, live };
}

function reduce(state: State, action: Action): State {
  switch (action.type) {
    case "remapProfile": {
      const { from, to } = action;
      const ids = new Map<string, string>();
      // Every step on the moved profile follows it, in open and closed tabs alike.
      const remap = <T extends TabRecord>(t: T): T => {
        if (t.profileId !== from && t.history.entries.every((e) => e.profileId !== from)) return t;
        const entries = t.history.entries.map((e) => (e.profileId === from ? { ...e, profileId: to } : e));
        return { ...t, profileId: t.profileId === from ? to : t.profileId, history: { entries, index: t.history.index } };
      };
      const taken = new Set(state.tabs.filter((t) => t.profileId !== from).map((t) => t.id));
      const tabs = state.tabs.map((t) => {
        const moved = remap(t);
        if (t.profileId !== from) return moved;
        const base = tabIdOf(t.tool, to, t.kind, t.params);
        let id = base;
        for (let n = 2; taken.has(id); n++) id = `${base}#${n}`;
        taken.add(id);
        ids.set(t.id, id);
        return { ...moved, id };
      });
      const id = (x: string) => ids.get(x) ?? x;
      const { [from]: expanded, ...treeExpanded } = state.treeExpanded;
      return {
        ...state,
        tabs,
        activeTab: state.activeTab === null ? null : id(state.activeTab),
        closedTabs: state.closedTabs.filter((t) => t.profileId !== from).map(remap),
        treeExpanded: expanded ? { ...treeExpanded, [to]: expanded } : treeExpanded,
      };
    }
    case "profiles": {
      // A deleted profile's tree goes with it.
      const ids = new Set(action.profiles.map((p) => p.id));
      const gone = Object.keys(state.treeExpanded).filter((id) => !ids.has(id));
      const treeExpanded = gone.length === 0 ? state.treeExpanded : Object.fromEntries(Object.entries(state.treeExpanded).filter(([id]) => ids.has(id)));
      return { ...state, profiles: action.profiles, recordStates: action.recordStates ?? state.recordStates, treeExpanded };
    }
    case "conn":
      return { ...state, conns: { ...state.conns, [action.profileId]: action.conn } };
    case "connsReset": {
      const conns: Record<string, ConnState> = {};
      for (const [id, c] of Object.entries(state.conns)) {
        conns[id] = c.status === "disconnected" ? c : { status: action.status, connId: null, ...(action.message ? { message: action.message } : {}) };
      }
      return { ...state, conns };
    }
    case "openTab": {
      // By default a tab whose current place shows every param asked for is focused (§3.7: a URL
      // that arrives). A tab's id no longer follows its place, so a new id must be free.
      const tab = fillEntries(action.tab);
      if (action.merge !== false) {
        const existing = state.tabs.find((t) => t.tool === tab.tool && t.profileId === tab.profileId && placeHas(placeOf(t), tab));
        if (existing) return { ...state, activeTab: existing.id, missingLink: null };
      }
      const id = freeId(state.tabs, tab.id);
      const fresh: TabRecord = { ...tab, id, pinned: false };
      // Right of the focused tab, after the pinned ones (Open question 68 (q), (y)); at the end when none is focused.
      const tabs = insertRight(state.tabs, state.tabs.findIndex((t) => t.id === state.activeTab), fresh);
      const closedTabs = state.closedTabs.filter((t) => t.id !== id);
      if (action.background && state.activeTab !== null) return { ...state, tabs, closedTabs };
      return { ...state, tabs, activeTab: id, closedTabs, missingLink: null };
    }
    case "navigateTab":
      return mapTab(state, action.id, (t) => (action.replace ? replacePlace(t, action.place) : pushPlace(t, action.place)));
    case "tabGo":
      return mapTab(state, action.id, (t) => goTab(t, action.delta));
    case "tabStep": {
      const next = mapTab(state, action.id, (t) => stepTab(t, action.step));
      return next.tabs.some((t) => t.id === action.id) ? { ...next, activeTab: action.id, missingLink: null } : next;
    }
    case "reopenTab": {
      const closed = state.closedTabs.find((t) => t.id === action.id);
      if (!closed || state.tabs.some((t) => t.id === action.id)) return state;
      // One Settings tab: reopening a closed one focuses the one open.
      const settings = closed.kind === SETTINGS_KIND ? state.tabs.find((t) => t.kind === SETTINGS_KIND) : undefined;
      if (settings) return { ...state, activeTab: settings.id, closedTabs: state.closedTabs.filter((t) => t.id !== action.id), missingLink: null };
      const { closedAt, ...rest } = closed;
      const tab = stepTab(rest, action.step);
      // Where it was, kept inside its block: a pinned tab among the pinned, another after them.
      const pinned = pinnedCount(state.tabs);
      const index = tab.pinned ? Math.min(closedAt, pinned) : Math.max(pinned, Math.min(closedAt, state.tabs.length));
      const tabs = [...state.tabs.slice(0, index), tab, ...state.tabs.slice(index)];
      return { ...state, tabs, activeTab: tab.id, closedTabs: state.closedTabs.filter((t) => t.id !== action.id), missingLink: null };
    }
    case "duplicateTab": {
      const at = state.tabs.findIndex((t) => t.id === action.id);
      const source = state.tabs[at];
      if (!source) return state;
      const copy: TabRecord = { ...source, id: freeId([...state.tabs, ...state.closedTabs], source.id), pinned: false };
      return { ...state, tabs: insertRight(state.tabs, at, copy), activeTab: copy.id, missingLink: null };
    }
    case "pinTab": {
      const tab = state.tabs.find((t) => t.id === action.id);
      if (!tab || tab.pinned === action.pinned) return state;
      const others = state.tabs.filter((t) => t !== tab);
      const index = pinnedCount(others);
      return { ...state, tabs: [...others.slice(0, index), { ...tab, pinned: action.pinned }, ...others.slice(index)] };
    }
    case "newTab": {
      const entry = newTabEntry(action.title);
      const tab: TabRecord = { id: freeId([...state.tabs, ...state.closedTabs], "newtab"), tool: "", profileId: "", kind: entry.kind, params: {}, title: entry.title, pinned: false, history: initialHistory(entry) };
      return { ...state, tabs: [...state.tabs, tab], activeTab: tab.id, missingLink: null };
    }
    case "settingsTab": {
      const open = state.tabs.find((t) => t.kind === SETTINGS_KIND);
      if (open) {
        const shown = action.view === undefined || open.params["view"] === action.view ? state : mapTab(state, open.id, (t) => replacePlace(t, settingsEntry(action.title, action.view!)));
        return { ...shown, activeTab: open.id, missingLink: null };
      }
      const entry = settingsEntry(action.title, action.view ?? "appearance");
      const tab: TabRecord = { id: freeId([...state.tabs, ...state.closedTabs], "settings"), tool: "", profileId: "", kind: entry.kind, params: entry.params, title: entry.title, pinned: false, history: initialHistory(entry) };
      return { ...state, tabs: [...state.tabs, tab], activeTab: tab.id, missingLink: null };
    }
    case "adoptTabs": {
      const tabs = [...state.tabs];
      let first: string | null = null;
      for (const raw of action.tabs) {
        // One Settings tab: a restored set's is dropped when this strip has one.
        if (raw.kind === SETTINGS_KIND && tabs.some((t) => t.kind === SETTINGS_KIND)) continue;
        // Unpinned: pinned tabs lead the strip, and these come at its end.
        const tab: TabRecord = { ...fillEntries(raw), id: freeId([...tabs, ...state.closedTabs], raw.id), pinned: false };
        tabs.push(tab);
        first ??= tab.id;
      }
      return first === null ? state : { ...state, tabs, activeTab: first, missingLink: null };
    }
    case "reloadTab": {
      if (!state.tabs.some((t) => t.id === action.id)) return state;
      const { [action.id]: _, ...live } = state.live;
      return { ...state, live, reloads: { ...state.reloads, [action.id]: (state.reloads[action.id] ?? 0) + 1 } };
    }
    case "closeTab": {
      const i = state.tabs.findIndex((t) => t.id === action.id);
      if (i < 0) return state;
      const tabs = state.tabs.filter((t) => t.id !== action.id);
      const activeTab = state.activeTab === action.id ? nextAfterClose(state, state.tabs[i]!) : state.activeTab;
      const { [action.id]: _, ...live } = state.live;
      const closedTabs = [{ ...state.tabs[i]!, closedAt: i }, ...state.closedTabs.filter((t) => t.id !== action.id)].slice(0, CLOSED_TABS_KEPT);
      return { ...state, tabs, activeTab, live, closedTabs, dialog: state.dialog.kind === "closeTab" ? { kind: "none" } : state.dialog };
    }
    case "activateTab":
      return state.tabs.some((t) => t.id === action.id) ? { ...state, activeTab: action.id, missingLink: null } : state;
    case "moveTab": {
      const tab = state.tabs.find((t) => t.id === action.id);
      if (!tab) return state;
      const others = state.tabs.filter((t) => t !== tab);
      // A pinned tab moves among the pinned ones, another after them (68 (y)).
      const pinned = pinnedCount(others);
      const index = tab.pinned ? Math.max(0, Math.min(action.index, pinned)) : Math.max(pinned, Math.min(action.index, others.length));
      if (state.tabs[index] === tab) return state;
      others.splice(index, 0, tab);
      return { ...state, tabs: others };
    }
    case "live":
      return { ...state, live: { ...state.live, [action.id]: action.live } };
    case "layout":
      return { ...state, layout: { ...state.layout, ...action.layout } };
    case "settings":
      return { ...state, settings: { ...state.settings, ...action.settings } };
    case "server":
      return { ...state, server: action.status };
    case "info":
      return { ...state, info: action.info };
    case "dialog":
      return { ...state, dialog: action.dialog };
    case "palette":
      return { ...state, paletteOpen: action.open };
    case "select":
      return { ...state, selectedNode: action.nodeId, reveal: null };
    case "reveal": {
      // The profile and the node's ancestors open now, also those still loading (they show open).
      const ancestors = action.path.slice(0, -1);
      const mine = state.treeExpanded[action.profileId] ?? [];
      const missing = ancestors.filter((id) => !mine.includes(id));
      return {
        ...state,
        layout: state.layout.tool === action.tool ? state.layout : { ...state.layout, tool: action.tool },
        treeExpanded: missing.length > 0 ? { ...state.treeExpanded, [action.profileId]: [...mine, ...missing] } : state.treeExpanded,
        reveal: { profileId: action.profileId, path: action.path, seq: state.revealSeq + 1 },
        revealSeq: state.revealSeq + 1,
      };
    }
    case "revealed":
      if (state.reveal?.seq !== action.seq) return state;
      return { ...state, selectedNode: action.nodeId, reveal: action.done ? null : state.reveal };
    case "treeExpanded": {
      const before = state.treeExpanded[action.profileId] ?? [];
      if (before.length === action.ids.length && before.every((id, i) => id === action.ids[i])) return state;
      return { ...state, treeExpanded: { ...state.treeExpanded, [action.profileId]: action.ids } };
    }
    case "diagnostic":
      return { ...state, diagnostics: [action.line, ...state.diagnostics].slice(0, 100) };
    case "missingLink":
      return { ...state, missingLink: action.link };
  }
}

function mapTab(state: State, id: string, change: (tab: TabRecord) => TabRecord): State {
  let changed = false;
  const tabs = state.tabs.map((t) => {
    if (t.id !== id) return t;
    const next = change(t);
    changed ||= next !== t;
    return next;
  });
  return changed ? { ...state, tabs } : state;
}

/**
 * The id a new tab of a resource starts with (spec §3.2). A tab keeps its id when it moves
 * (DOC-21 §3.7), so ids are compared only to keep them unique.
 */
export function tabIdOf(tool: string, profileId: string, kind: string, params: Record<string, unknown>): string {
  const keys = Object.keys(params).sort();
  return `${tool}|${profileId}|${kind}|${keys.map((k) => `${k}=${JSON.stringify(params[k])}`).join("&")}`;
}

// --- Persistence ---------------------------------------------------------------------------------

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : []);
const num = (v: unknown, fallback: number, min: number, max: number) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? v : fallback);

/** The persisted JSON view choices: only string keys with "tree" or "text" survive. */
function jsonModes(value: unknown): Record<string, "tree" | "text"> {
  const out: Record<string, "tree" | "text"> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [key, mode] of Object.entries(value)) if (mode === "tree" || mode === "text") out[key] = mode;
  return out;
}

/** The persisted detail panes: a bad size or side falls back to the default, a bad entry is dropped. */
function detailPanes(value: unknown): Record<string, DetailPane> {
  const out: Record<string, DetailPane> = {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return out;
  for (const [key, raw] of Object.entries(value)) {
    if (typeof raw !== "object" || raw === null) continue;
    const pane = raw as Partial<Record<keyof DetailPane, unknown>>;
    out[key] = {
      size: typeof pane.size === "number" && Number.isFinite(pane.size) ? Math.min(DETAIL_PANE_LIMITS.max, Math.max(DETAIL_PANE_LIMITS.min, pane.size)) : DEFAULT_DETAIL_PANE.size,
      side: pane.side === "bottom" || pane.side === "right" ? pane.side : null,
      maximized: pane.maximized === true,
    };
  }
  return out;
}

/** A version 3 strip in the order it showed: the groups in their order (a tool not named last), each tool's tabs in theirs. */
export function inGroupOrder(tabs: readonly TabRecord[], groups: readonly string[]): TabRecord[] {
  const order = groups.filter((g, i) => groups.indexOf(g) === i);
  for (const t of tabs) if (!order.includes(t.tool)) order.push(t.tool);
  return order.flatMap((g) => tabs.filter((t) => t.tool === g));
}

/** The tabs of a saved set that this version can show (a tool it has, the fields a tab needs), migrated. */
export function tabsOfSet(raw: unknown, tools: readonly string[]): TabRecord[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((t): t is TabRecord => {
      const r = t as Partial<TabRecord>;
      return typeof r?.id === "string" && typeof r.tool === "string" && (tools.includes(r.tool) || (r.tool === "" && typeof r.kind === "string" && isShellTab({ kind: r.kind }))) && typeof r.profileId === "string" && typeof r.kind === "string" && typeof r.title === "string" && typeof r.params === "object" && r.params !== null;
    })
    .map((t) => migrateTab({ ...t, pinned: t.pinned === true }));
}

/** Reads the persisted tabs, layout and settings; anything missing or malformed takes its default. */
export async function loadPersisted(storage: AppStorage, tools: readonly string[], tabsKey: WorkspaceKey = "tabs"): Promise<Persisted> {
  const [tabsDoc, layoutDoc, treeDoc, settingsDoc] = await Promise.all([
    storage.getWorkspace<{ version?: unknown; tabs?: unknown; activeTab?: unknown; groups?: unknown; tool?: unknown }>(tabsKey).catch(() => undefined),
    storage.getWorkspace<Partial<Layout>>("layout").catch(() => undefined),
    storage.getWorkspace<{ version?: unknown; profiles?: unknown }>("tree").catch(() => undefined),
    storage.getSettings<{ version?: unknown; settings?: Partial<Settings> }>().catch(() => undefined),
  ]);
  // A New tab page names no tool (68 (n)). Version 1 tabs (TSK-79) get their one step (DOC-21
  // §3.7); version 3's preview mark goes; every step names its tool and profile (TSK-194).
  const tabs = tabsOfSet(tabsDoc?.tabs, tools);
  // Version 3 kept groups; its strip read the groups in their order, each tool's tabs in theirs.
  // Version 4 is that strip flattened (Open question 68 (r)): no tab is lost.
  const flat = tabsDoc?.version === 3 ? inGroupOrder(tabs, strings(tabsDoc.groups)) : tabs;
  const requested = typeof tabsDoc?.activeTab === "string" && flat.some((t) => t.id === tabsDoc.activeTab) ? tabsDoc.activeTab : null;
  const activeTab = requested ?? flat[0]?.id ?? null;
  const s = settingsDoc?.settings ?? {};
  const sizes = layoutDoc?.shellSizes;
  // The window's selected tool (68 (w)), else the shared layout's.
  const tool = typeof tabsDoc?.tool === "string" && tools.includes(tabsDoc.tool) ? tabsDoc.tool : undefined;
  return {
    tabsKey,
    tabs: flat,
    activeTab,
    treeExpanded: Object.fromEntries(Object.entries(typeof treeDoc?.profiles === "object" && treeDoc.profiles !== null ? (treeDoc.profiles as Record<string, unknown>) : {}).map(([id, list]) => [id, strings(list)])),
    layout: {
      sidebarOpen: layoutDoc?.sidebarOpen !== false,
      shellSizes: Array.isArray(sizes) && sizes.length === 2 && sizes.every((n) => typeof n === "number") ? sizes : [24.45, 75.55],
      tool: tool ?? (typeof layoutDoc?.tool === "string" && tools.includes(layoutDoc.tool) ? layoutDoc.tool : (tools[0] ?? "")),
      navCollapsed: typeof layoutDoc?.navCollapsed === "boolean" ? layoutDoc.navCollapsed : null,
      pinnedTools: strings(layoutDoc?.pinnedTools).filter((id) => tools.includes(id)),
      closedCategories: strings(layoutDoc?.closedCategories),
    },
    settings: {
      preset: isPreset(s.preset) ? s.preset : DEFAULT_SETTINGS.preset,
      colorScheme: s.colorScheme === "light" || s.colorScheme === "dark" || s.colorScheme === "system" ? s.colorScheme : DEFAULT_SETTINGS.colorScheme,
      density: s.density === "compact" || s.density === "comfortable" ? s.density : DEFAULT_SETTINGS.density,
      editorFontSize: num(s.editorFontSize, DEFAULT_SETTINGS.editorFontSize, 9, 32),
      liveBuffer: num(s.liveBuffer, DEFAULT_SETTINGS.liveBuffer, 100, 1_000_000),
      logBuffer: num(s.logBuffer, DEFAULT_SETTINGS.logBuffer, 1000, 1_000_000),
      consumeLimit: num(s.consumeLimit, DEFAULT_SETTINGS.consumeLimit, 1, 100_000),
      historyOrder: s.historyOrder === "oldest" ? "oldest" : "newest",
      jsonModes: jsonModes(s.jsonModes),
      detailPanes: detailPanes(s.detailPanes),
      jqTimeoutMs: num(s.jqTimeoutMs, DEFAULT_SETTINGS.jqTimeoutMs, 500, 30_000),
      jqFilterTimeoutMs: num(s.jqFilterTimeoutMs, DEFAULT_SETTINGS.jqFilterTimeoutMs, 500, 30_000),
    },
  };
}

// --- Provider ------------------------------------------------------------------------------------

interface StoreValue {
  state: State;
  dispatch: Dispatch<Action>;
}

const StoreContext = createContext<StoreValue | null>(null);

/** The store when there is one (a tab rendered on its own, as in a test, has none). */
export function useStoreIfAny(): StoreValue | null {
  return useContext(StoreContext);
}

export function useStore(): StoreValue {
  const value = useContext(StoreContext);
  if (value === null) throw new Error("StoreProvider is missing");
  return value;
}

/** Holds the state; writes tabs, layout and settings 200 ms after they change. */
export function StoreProvider({ persisted, storage, children, saveDelayMs = 200 }: { persisted: Persisted; storage: AppStorage; children: ReactNode; saveDelayMs?: number }) {
  const [state, dispatch] = useReducer(reducer, persisted, (p) => initialState(p, storage.kind));
  const first = useRef(true);
  // The write waiting for its 200 ms, and its timer; a page that is hiding runs it at once.
  const pending = useRef<{ write: () => void; timer: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    const write = () => {
      pending.current = null;
      // This window's set only (68 (j)): another window's is never written here.
      void storage.putWorkspace(persisted.tabsKey ?? "tabs", { version: TABS_VERSION, tabs: state.tabs, activeTab: state.activeTab, savedAt: Date.now(), tool: state.layout.tool }).catch(() => {});
      void storage.putWorkspace("layout", state.layout).catch(() => {});
      // The tree is shared by the windows, merged per profile (68 (w)); a deleted profile's goes.
      const known = state.profiles ? new Set(state.profiles.map((p) => p.id)) : null;
      void storage
        .getWorkspace<{ profiles?: Record<string, string[]> }>("tree")
        .catch(() => undefined)
        .then((stored) => {
          const merged = Object.fromEntries(Object.entries({ ...(stored?.profiles ?? {}), ...state.treeExpanded }).filter(([id]) => !known || known.has(id)));
          return storage.putWorkspace("tree", { version: 1, profiles: merged });
        })
        .catch(() => {});
      void storage.putSettings({ version: SETTINGS_VERSION, settings: state.settings }).catch(() => {});
    };
    const timer = setTimeout(write, saveDelayMs);
    pending.current = { write, timer };
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the key and the profiles are read when it saves
  }, [state.tabs, state.activeTab, state.treeExpanded, state.layout, state.settings, storage, saveDelayMs]);
  // TSK-133: a change still waiting for its 200 ms is written when the page is hidden or closed, so
  // a quick reload keeps it. Nothing pending, nothing written: still one write per settle. The put
  // asks for its commit at once (storage.ts), as the page does not live to commit it on its own.
  // The tree (read, then write) cannot finish in that step: best effort.
  useEffect(() => {
    const flush = () => {
      const p = pending.current;
      if (!p) return;
      clearTimeout(p.timer);
      p.write();
    };
    const hidden = () => document.visibilityState === "hidden" && flush();
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", hidden);
    };
  }, []);
  return <StoreContext.Provider value={{ state, dispatch }}>{children}</StoreContext.Provider>;
}
