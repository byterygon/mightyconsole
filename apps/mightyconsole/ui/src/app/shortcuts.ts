// Keyboard (Mightyconsole spec §3.4): web only, so keys the browser owns are Alt+Shift. One table
// of actions; the palette and the shortcuts dialog show each action with its binding. Ctrl is Cmd
// on macOS ("Mod").
import { i18n } from "@/i18n/i18n";

export type ActionId =
  | "palette"
  | "tool1"
  | "tool2"
  | "tool3"
  | "tool4"
  | "tool5"
  | "tool6"
  | "tool7"
  | "tool8"
  | "tool9"
  | "toggleToolNav"
  | "findTool"
  | "addConnection"
  | "closeTab"
  | "nextTab"
  | "prevTab"
  | "back"
  | "forward"
  | "parent"
  | "primary"
  | "explain"
  | "explainAnalyze"
  | "stop"
  | "pause"
  | "clear"
  | "find"
  | "refresh"
  | "focusSidebar"
  | "nextPane"
  | "prevPane"
  | "toggleSidebar"
  | "settings"
  | "shortcuts"
  | "about"
  | "exportProfiles"
  | "importProfiles"
  | "moveProfiles"
  | "newTab"
  | "duplicateTab"
  | "pinTab"
  | "reloadTab"
  | "reopenTab";

/** The groups of the palette and the shortcuts dialog. */
export type ActionGroup = "app" | "tools" | "connections" | "tabs" | "live" | "navigation";

export interface Action {
  id: ActionId;
  /** The action's name in the UI's language, read when it is shown. */
  readonly label: string;
  group: ActionGroup;
  /** Bindings as "Mod+Shift+K"; the first is shown. Empty for palette-only actions. */
  keys: readonly string[];
  /** Words the palette also matches (English, so a search finds the action in every language). */
  keywords?: readonly string[];
  /** Handled by the component that owns the focus (the palette's own hotkeys, the sidebar's). */
  local?: boolean;
}

/** An action's name (DOC-26 §3.2: no text at module level, so the name is read when shown). */
export function actionLabel(id: ActionId): string {
  switch (id) {
    case "newTab":
      return i18n.t(($) => $.action.newTab, { ns: "shell" });
    case "duplicateTab":
      return i18n.t(($) => $.action.duplicateTab, { ns: "shell" });
    case "pinTab":
      return i18n.t(($) => $.action.pinTab, { ns: "shell" });
    case "reloadTab":
      return i18n.t(($) => $.action.reloadTab, { ns: "shell" });
    case "reopenTab":
      return i18n.t(($) => $.action.reopenTab, { ns: "shell" });
    case "explain":
      return i18n.t(($) => $.action.explain, { ns: "shell" });
    case "explainAnalyze":
      return i18n.t(($) => $.action.explainAnalyze, { ns: "shell" });
    case "palette":
      return i18n.t(($) => $.action.palette, { ns: "shell" });
    case "tool1":
      return i18n.t(($) => $.action.tool1, { ns: "shell" });
    case "tool2":
      return i18n.t(($) => $.action.tool2, { ns: "shell" });
    case "tool3":
      return i18n.t(($) => $.action.tool3, { ns: "shell" });
    case "tool4":
      return i18n.t(($) => $.action.tool4, { ns: "shell" });
    case "tool5":
      return i18n.t(($) => $.action.tool5, { ns: "shell" });
    case "tool6":
      return i18n.t(($) => $.action.tool6, { ns: "shell" });
    case "tool7":
      return i18n.t(($) => $.action.tool7, { ns: "shell" });
    case "tool8":
      return i18n.t(($) => $.action.tool8, { ns: "shell" });
    case "tool9":
      return i18n.t(($) => $.action.tool9, { ns: "shell" });
    case "toggleToolNav":
      return i18n.t(($) => $.action.toggleToolNav, { ns: "shell" });
    case "findTool":
      return i18n.t(($) => $.action.findTool, { ns: "shell" });
    case "addConnection":
      return i18n.t(($) => $.action.addConnection, { ns: "shell" });
    case "exportProfiles":
      return i18n.t(($) => $.action.exportProfiles, { ns: "shell" });
    case "importProfiles":
      return i18n.t(($) => $.action.importProfiles, { ns: "shell" });
    case "moveProfiles":
      return i18n.t(($) => $.action.moveProfiles, { ns: "shell" });
    case "closeTab":
      return i18n.t(($) => $.action.closeTab, { ns: "shell" });
    case "nextTab":
      return i18n.t(($) => $.action.nextTab, { ns: "shell" });
    case "prevTab":
      return i18n.t(($) => $.action.prevTab, { ns: "shell" });
    case "back":
      return i18n.t(($) => $.action.back, { ns: "shell" });
    case "forward":
      return i18n.t(($) => $.action.forward, { ns: "shell" });
    case "parent":
      return i18n.t(($) => $.action.parent, { ns: "shell" });
    case "primary":
      return i18n.t(($) => $.action.primary, { ns: "shell" });
    case "stop":
      return i18n.t(($) => $.action.stop, { ns: "shell" });
    case "pause":
      return i18n.t(($) => $.action.pause, { ns: "shell" });
    case "clear":
      return i18n.t(($) => $.action.clear, { ns: "shell" });
    case "find":
      return i18n.t(($) => $.action.find, { ns: "shell" });
    case "refresh":
      return i18n.t(($) => $.action.refresh, { ns: "shell" });
    case "focusSidebar":
      return i18n.t(($) => $.action.focusSidebar, { ns: "shell" });
    case "nextPane":
      return i18n.t(($) => $.action.nextPane, { ns: "shell" });
    case "prevPane":
      return i18n.t(($) => $.action.prevPane, { ns: "shell" });
    case "toggleSidebar":
      return i18n.t(($) => $.action.toggleSidebar, { ns: "shell" });
    case "settings":
      return i18n.t(($) => $.action.settings, { ns: "shell" });
    case "shortcuts":
      return i18n.t(($) => $.action.shortcuts, { ns: "shell" });
    case "about":
      return i18n.t(($) => $.action.about, { ns: "shell" });
  }
}

/** A group's name. */
export function actionGroupLabel(group: ActionGroup): string {
  switch (group) {
    case "app":
      return i18n.t(($) => $.actionGroup.app, { ns: "shell" });
    case "tools":
      return i18n.t(($) => $.actionGroup.tools, { ns: "shell" });
    case "connections":
      return i18n.t(($) => $.actionGroup.connections, { ns: "shell" });
    case "tabs":
      return i18n.t(($) => $.actionGroup.tabs, { ns: "shell" });
    case "live":
      return i18n.t(($) => $.actionGroup.live, { ns: "shell" });
    case "navigation":
      return i18n.t(($) => $.actionGroup.navigation, { ns: "shell" });
  }
}

function action(id: ActionId, group: ActionGroup, keys: readonly string[], extra: { keywords?: readonly string[]; local?: boolean } = {}): Action {
  return {
    id,
    group,
    keys,
    ...extra,
    get label() {
      return actionLabel(id);
    },
  };
}

export const ACTIONS: readonly Action[] = [
  action("palette", "app", ["Mod+K", "Mod+Shift+P"], { keywords: ["commands", "search", "go to"], local: true }),
  action("tool1", "tools", ["Alt+Shift+1"]),
  action("tool2", "tools", ["Alt+Shift+2"]),
  action("tool3", "tools", ["Alt+Shift+3"]),
  action("tool4", "tools", ["Alt+Shift+4"]),
  action("tool5", "tools", ["Alt+Shift+5"]),
  action("tool6", "tools", ["Alt+Shift+6"]),
  action("tool7", "tools", ["Alt+Shift+7"]),
  action("tool8", "tools", ["Alt+Shift+8"]),
  action("tool9", "tools", ["Alt+Shift+9"]),
  // Palette only: Shift+Alt+B and Shift+Alt+T are Chrome's own on Windows and Linux (DOC-21 §3.4).
  action("toggleToolNav", "tools", [], { keywords: ["navigation", "rail", "drawer"] }),
  action("findTool", "tools", [], { keywords: ["navigation", "search", "tools"] }),
  action("addConnection", "connections", ["Mod+Alt+N"], { keywords: ["new", "profile"] }),
  action("exportProfiles", "connections", [], { keywords: ["backup", "save", "file"] }),
  action("importProfiles", "connections", [], { keywords: ["restore", "load", "file"] }),
  action("moveProfiles", "connections", [], { keywords: ["import", "browser", "indexeddb", "migrate"] }),
  action("closeTab", "tabs", ["Alt+Shift+W"]),
  action("nextTab", "tabs", ["Alt+Shift+]"]),
  action("prevTab", "tabs", ["Alt+Shift+["]),
  // Open question 68 (t): no Chrome, Edge or Firefox shortcut found; checked live by hand (acceptance).
  action("newTab", "tabs", ["Alt+Shift+N"], { keywords: ["open", "blank", "plus"] }),
  // Palette and menus only (Open question 68 (t)): Alt+Shift+D is the message detail pane's.
  action("duplicateTab", "tabs", [], { keywords: ["copy", "clone"] }),
  action("pinTab", "tabs", [], { keywords: ["keep", "unpin"] }),
  action("reloadTab", "tabs", [], { keywords: ["remount", "restart"] }),
  action("reopenTab", "tabs", [], { keywords: ["undo", "closed", "restore"] }),
  // DOC-21 §3.7: each tab's own history, as in a browser tab (the browser's buttons do the same).
  action("back", "tabs", ["Alt+Left"], { keywords: ["history", "previous place"] }),
  action("forward", "tabs", ["Alt+Right"], { keywords: ["history", "next place"] }),
  action("parent", "tabs", [], { keywords: ["up", "breadcrumb", "level above"] }),
  action("primary", "tabs", ["Mod+Enter"], { keywords: ["run", "send", "start"] }),
  // A query tab's (DOC-19 §3.2); Ctrl+E is the browser's own.
  action("explain", "tabs", ["Alt+Shift+E"], { keywords: ["plan", "sql"] }),
  action("explainAnalyze", "tabs", ["Alt+Shift+X"], { keywords: ["plan", "sql", "measure"] }),
  action("stop", "live", ["Shift+Escape"], { keywords: ["cancel"] }),
  action("pause", "live", ["Alt+Shift+P"]),
  action("clear", "live", ["Alt+Shift+K"]),
  action("find", "live", ["Mod+F"], { keywords: ["search"] }),
  action("refresh", "navigation", ["Alt+Shift+R"], { keywords: ["reload"] }),
  action("focusSidebar", "navigation", ["Mod+Shift+E"]),
  action("nextPane", "navigation", ["F6"]),
  action("prevPane", "navigation", ["Shift+F6"]),
  action("toggleSidebar", "navigation", ["Mod+B"], { local: true }),
  action("settings", "app", ["Mod+,"], { keywords: ["preferences", "theme", "density"] }),
  action("shortcuts", "app", ["Mod+/"], { keywords: ["help", "keys"] }),
  action("about", "app", [], { keywords: ["version", "diagnostics", "certificate"] }),
];

/** Shortcuts owned by a component, listed in the dialog only (spec §3.4, last row). */
export const LOCAL_KEYS: readonly { id: "terminal" | "tree" | "detail"; readonly label: string; keys: readonly string[] }[] = [
  {
    id: "terminal",
    keys: ["Mod+Shift+C", "Mod+Shift+V"],
    get label() {
      return i18n.t(($) => $.localKey.terminal, { ns: "shell" });
    },
  },
  {
    id: "tree",
    keys: ["↑", "↓", "←", "→", "Home", "End"],
    get label() {
      return i18n.t(($) => $.localKey.tree, { ns: "shell" });
    },
  },
  {
    id: "detail",
    keys: ["Alt+Shift+D"],
    get label() {
      return i18n.t(($) => $.localKey.detail, { ns: "shell" });
    },
  },
];

export const actionById = (id: ActionId): Action => ACTIONS.find((a) => a.id === id)!;

export const isMac = (): boolean => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** "Mod+Shift+K" as the keys the user sees: "⌘ Shift K" on macOS, "Ctrl Shift K" elsewhere. */
export function displayKeys(binding: string, mac = isMac()): string[] {
  return binding.split("+").map((key) => {
    if (key === "Mod") return mac ? "⌘" : "Ctrl";
    if (key === "Alt") return mac ? "⌥" : "Alt";
    return key;
  });
}

export function displayBinding(binding: string, mac = isMac()): string {
  return displayKeys(binding, mac).join("+");
}

/** An action's binding as `aria-keyshortcuts` reads it ("Control+Alt+N", "Meta+Alt+N" on macOS), or undefined for palette-only actions. */
export function ariaBindingOf(id: ActionId, mac = isMac()): string | undefined {
  const first = actionById(id).keys[0];
  if (!first) return undefined;
  return first
    .split("+")
    .map((key) => (key === "Mod" ? (mac ? "Meta" : "Control") : key === "Ctrl" ? "Control" : key))
    .join("+");
}

/** The shown binding of an action, or "" for palette-only actions. */
export function bindingOf(id: ActionId, mac = isMac()): string {
  const first = actionById(id).keys[0];
  return first ? displayBinding(first, mac) : "";
}

const KEY_NAMES: Record<string, string> = { " ": "Space", ArrowLeft: "Left", ArrowRight: "Right", ArrowUp: "Up", ArrowDown: "Down" };
const CODES: Record<string, string> = { "]": "BracketRight", "[": "BracketLeft", ",": "Comma", "/": "Slash" };

/** Whether a keydown event is the binding (modifiers exactly, key case-insensitively). */
export function matchesBinding(event: KeyboardEvent, binding: string, mac = isMac()): boolean {
  const parts = binding.split("+");
  const key = parts.pop() ?? "";
  const wantCtrl = parts.includes("Ctrl") || (parts.includes("Mod") && !mac);
  const wantMeta = parts.includes("Mod") && mac;
  if (event.ctrlKey !== wantCtrl || event.metaKey !== wantMeta || event.shiftKey !== parts.includes("Shift") || event.altKey !== parts.includes("Alt")) return false;
  const pressed = KEY_NAMES[event.key] ?? event.key;
  if (pressed.toLowerCase() === key.toLowerCase()) return true;
  // Alt and Shift change the key on many layouts ("1" becomes "!", "]" becomes "}"): use codes.
  const code = event.code;
  if (/^[a-z]$/i.test(key)) return code === `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return code === `Digit${key}`;
  return CODES[key] !== undefined && code === CODES[key];
}

/** The global action a keydown asks for, if any. */
export function actionFor(event: KeyboardEvent, mac = isMac()): Action | undefined {
  return ACTIONS.find((action) => !action.local && action.keys.some((binding) => matchesBinding(event, binding, mac)));
}

/** True inside a text control, where Mod+Enter and Mod+F belong to it unless the tab takes them. */
export function inTextControl(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.closest("input, textarea, [contenteditable=true], [role=textbox], .monaco-editor, .xterm") !== null;
}
