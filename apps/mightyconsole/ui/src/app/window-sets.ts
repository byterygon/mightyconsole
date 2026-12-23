// Each browser window keeps its own tab set (DOC-21 §3.2.1, Open question 68 (h) to (k), (u) to
// (w)). A window's id is in its sessionStorage and held with a Web Lock for the page's life; its set
// is the workspace document `tabs:<id>`. A reload keeps the id and so the set. The browser's own
// Duplicate tab copies sessionStorage: its id is already held, so it takes a fresh id with a copy
// of the set. A new window at `/` or `/<tool>` takes the most recently saved set no window holds,
// by taking that set's lock (the lock is the claim: two windows starting at once never share it);
// a new window whose URL names a place starts with that one tab. Sets nobody used for 30 days go.
// Windows other than this one only learn that the sets changed, on the BroadcastChannel.
import type { AppStorage, WorkspaceKey } from "@/profiles/storage";
import { NEW_TAB_KIND } from "./tab-history";

/** The sessionStorage entry of a window's id, one per account (`browser-data.ts`). */
export const WINDOW_ID_KEY = "window";
/** `window.name` of a window the app opened (Open in new browser tab): a fresh id, never a copy. */
export const FRESH_WINDOW_NAME = "mightyconsole-fresh";
export const SET_PREFIX = "tabs:";
export const SET_TTL_MS = 30 * 24 * 3600 * 1000;
const LOCK_PREFIX = "mightyconsole-window:";
const MIGRATE_LOCK = "mightyconsole-migrate";
/** How long a reload waits for its previous page to let go of the lock before calling itself a duplicate. */
const RELOAD_WAIT_MS = 1500;
const CHANNEL = "mightyconsole-windows";

export const setKey = (id: string): WorkspaceKey => `${SET_PREFIX}${id}`;
const lockName = (id: string) => `${LOCK_PREFIX}${id}`;

/** What a window's set holds when saved. */
export interface SavedSet {
  version: number;
  tabs: unknown[];
  activeTab: string | null;
  /** When it was last written, ms since the epoch. */
  savedAt?: number;
  /** The window's selected tool (68 (w)). */
  tool?: string;
}

/** The parts of the Web Locks API this uses (navigator.locks, or a fake in tests). */
export interface Locks {
  request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }, callback: (lock: unknown) => Promise<unknown> | unknown): Promise<unknown>;
  query(): Promise<{ held?: { name?: string }[] }>;
}

export interface WindowEnv {
  storage: AppStorage;
  locks: Locks;
  session: Pick<Storage, "getItem" | "setItem">;
  /** The path after the base path, e.g. `/nats/edge/streams`. */
  path: string;
  /** `window.name`, and a way to clear it. */
  name: { get(): string; clear(): void };
  now: () => number;
  newId: () => string;
}

/** A held lock: resolves true once held (kept for the page's life), false when not available. */
function hold(locks: Locks, name: string, options: { ifAvailable?: boolean; signal?: AbortSignal }): Promise<boolean> {
  return new Promise((resolve) => {
    locks
      .request(name, options, (lock) => {
        if (!lock) {
          resolve(false);
          return undefined;
        }
        resolve(true);
        // Held until the page goes.
        return new Promise(() => {});
      })
      .catch(() => resolve(false));
  });
}

const tryHold = (locks: Locks, id: string) => hold(locks, lockName(id), { ifAvailable: true });

/** Whether a URL path restores a set (68 (u)): `/` and `/<tool>` do; a profile's or a place's URL does not. */
export const restoresSet = (path: string): boolean => path.split("/").filter(Boolean).length <= 1;

async function heldIds(locks: Locks): Promise<Set<string>> {
  const { held = [] } = await locks.query();
  return new Set(held.map((l) => l.name ?? "").filter((n) => n.startsWith(LOCK_PREFIX)).map((n) => n.slice(LOCK_PREFIX.length)));
}

/** The saved sets no live window holds, newest first; sets unused for 30 days are dropped. */
export async function unheldSets(env: Pick<WindowEnv, "storage" | "locks" | "now">, except?: string): Promise<{ id: string; set: SavedSet }[]> {
  const [keys, held] = await Promise.all([env.storage.listWorkspaceKeys(), heldIds(env.locks)]);
  const out: { id: string; set: SavedSet }[] = [];
  for (const key of keys) {
    if (!key.startsWith(SET_PREFIX)) continue;
    const id = key.slice(SET_PREFIX.length);
    // A held set is never dropped, however old: its window is open.
    if (id === except || held.has(id)) continue;
    const set = await env.storage.getWorkspace<SavedSet>(key as WorkspaceKey);
    if (!set || !Array.isArray(set.tabs)) continue;
    // A window closed with no tab (or only New tab pages) left nothing to restore: it goes, so an
    // older set with tabs is the one restored.
    const empty = set.tabs.every((t) => (t as { kind?: unknown } | null)?.kind === NEW_TAB_KIND);
    if (empty || env.now() - (set.savedAt ?? 0) > SET_TTL_MS) {
      await env.storage.deleteWorkspace(key as WorkspaceKey);
      continue;
    }
    out.push({ id, set });
  }
  return out.sort((a, b) => (b.set.savedAt ?? 0) - (a.set.savedAt ?? 0));
}

/** The one set of the versions before (the `tabs` document) becomes a saved set no window holds, once. */
async function migrateLegacy(env: WindowEnv): Promise<void> {
  await env.locks.request(MIGRATE_LOCK, {}, async () => {
    const legacy = await env.storage.getWorkspace<SavedSet>("tabs");
    if (!legacy) return;
    // Its age is unknown: now, so it is the set the next window at / restores.
    await env.storage.putWorkspace(setKey(env.newId()), { ...legacy, savedAt: legacy.savedAt ?? env.now() });
    await env.storage.deleteWorkspace("tabs");
  });
}

/** This window's id and the key of its set, with that set's lock held for the page's life. */
export interface ClaimedWindow {
  id: string;
  key: WorkspaceKey;
  /** How the window got its set, for the walks and the diagnostics. */
  how: "reload" | "duplicate" | "restored" | "fresh" | "link";
}

/** Claims this window's id and set (68 (h), (i), (u), (v)). */
export async function claimWindow(env: WindowEnv): Promise<ClaimedWindow> {
  await migrateLegacy(env);
  const opened = env.name.get() === FRESH_WINDOW_NAME;
  if (opened) env.name.clear();
  const known = opened ? null : env.session.getItem(WINDOW_ID_KEY);
  const settle = (id: string, how: ClaimedWindow["how"]): ClaimedWindow => {
    env.session.setItem(WINDOW_ID_KEY, id);
    return { id, key: setKey(id), how };
  };
  if (known) {
    // A reload: the id is ours once the previous page lets go of it, which may take a moment.
    if ((await tryHold(env.locks, known)) || (await hold(env.locks, lockName(known), { signal: AbortSignal.timeout(RELOAD_WAIT_MS) }))) return settle(known, "reload");
    // Held by a live window: the browser's Duplicate tab copied sessionStorage. A fresh id with a copy.
    const id = env.newId();
    await tryHold(env.locks, id);
    const copy = await env.storage.getWorkspace<SavedSet>(setKey(known));
    if (copy) await env.storage.putWorkspace(setKey(id), { ...copy, savedAt: env.now() });
    return settle(id, "duplicate");
  }
  if (restoresSet(env.path)) {
    // The newest set no window holds, taken by its lock: a window that loses the race tries the next.
    for (const { id } of await unheldSets(env)) if (await tryHold(env.locks, id)) return settle(id, "restored");
  }
  const id = env.newId();
  await tryHold(env.locks, id);
  return settle(id, restoresSet(env.path) ? "fresh" : "link");
}

/**
 * Takes another window's saved set into this one (the New tab page's Restore here): its lock first,
 * so a window starting at the same moment cannot take it too; then its tabs, and the set goes.
 */
export async function takeSet(env: Pick<WindowEnv, "storage" | "locks">, id: string): Promise<SavedSet | null> {
  if (!(await tryHold(env.locks, id))) return null;
  const set = await env.storage.getWorkspace<SavedSet>(setKey(id));
  await env.storage.deleteWorkspace(setKey(id));
  announceSets();
  return set ?? null;
}

/** Forgets a saved set no window holds (the New tab page's Forget). */
export async function forgetSet(env: Pick<WindowEnv, "storage" | "locks">, id: string): Promise<void> {
  if (!(await tryHold(env.locks, id))) return;
  await env.storage.deleteWorkspace(setKey(id));
  announceSets();
}

/** Tells the other windows the saved sets changed (68 (v)). */
export function announceSets(): void {
  if (typeof BroadcastChannel !== "function") return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage("sets");
  channel.close();
}

/**
 * Calls `listener` when another window says the saved sets changed, and once more a moment later: a
 * closing window says so on `pagehide`, while it still holds its lock (released after unload).
 */
export function onSetsChanged(listener: () => void): () => void {
  if (typeof BroadcastChannel !== "function") return () => {};
  const channel = new BroadcastChannel(CHANNEL);
  const timers = new Set<ReturnType<typeof setTimeout>>();
  channel.onmessage = () => {
    listener();
    const timer = setTimeout(() => {
      timers.delete(timer);
      listener();
    }, 1500);
    timers.add(timer);
  };
  return () => {
    channel.close();
    for (const timer of timers) clearTimeout(timer);
  };
}

/** A window id: random, short, URL-safe. */
export const newWindowId = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().slice(0, 12) : Math.random().toString(36).slice(2, 14));
