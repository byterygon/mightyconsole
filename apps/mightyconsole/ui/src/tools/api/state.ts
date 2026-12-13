// What an open API shows, per connection (DOC-30 §3.3, §3.4, §3.7): its spec copy's versions and
// last attempt, the endpoint index (every page), and my settings (the active environment). The
// tree and the tabs read it; a sync or a change of my settings loads it again. One load per
// connection; a quiet reload keeps what is shown until the answer comes.
import { useSyncExternalStore } from "react";
import type { MightyClient } from "@/app/client";
import type { ApiEndpoint, ApiIndexPage, ApiItemSummary, ApiPrefsOutput, ApiSyncOutput, ApiVersionsOutput } from "@/gen/api";
import type { SidebarData } from "../types";
import { specOf } from "./profile";

export interface ApiState {
  versions: ApiVersionsOutput | null;
  /** The current version's index, every page joined; null before the first copy or while loading. */
  index: (Omit<ApiIndexPage, "page" | "pages"> & { endpoints: ApiEndpoint[] }) | null;
  prefs: ApiPrefsOutput | null;
  /** My requests and folders (§3.5, §3.16), each with how it fits the current spec. */
  items: ApiItemSummary[];
  loading: boolean;
  /** A sync in flight (Sync now, or the first one). */
  syncing: boolean;
  /** The last Sync now's answer, until the next one. */
  synced: ApiSyncOutput | null;
  error: unknown;
}

const EMPTY: ApiState = { versions: null, index: null, prefs: null, items: [], loading: true, syncing: false, synced: null, error: null };
const states = new Map<string, ApiState>();
const listeners = new Set<() => void>();
let generation = 0;

function set(connId: string, patch: Partial<ApiState>): void {
  states.set(connId, { ...(states.get(connId) ?? EMPTY), ...patch });
  generation++;
  for (const l of listeners) l();
}

export function stateOf(connId: string): ApiState {
  return states.get(connId) ?? EMPTY;
}

async function readIndex(client: MightyClient, connId: string, current: number | undefined): Promise<ApiState["index"]> {
  if (current === undefined) return null;
  const first = await client.api.spec.index({ connId, version: null, page: 0 });
  const endpoints = [...first.endpoints];
  for (let page = 1; page < first.pages; page++) endpoints.push(...(await client.api.spec.index({ connId, version: first.version, page })).endpoints);
  const { page: _page, pages: _pages, ...rest } = first;
  return { ...rest, endpoints };
}

/** Loads (again) everything of `connId`; `quiet` keeps what is shown meanwhile. */
export async function reload(client: MightyClient, connId: string, quiet = false): Promise<void> {
  if (!quiet) set(connId, { loading: true, error: null });
  try {
    const [versions, prefs, { items }] = await Promise.all([client.api.spec.versions({ connId }), client.api.prefs.get({ connId }), client.api.requests.list({ connId })]);
    const index = await readIndex(client, connId, versions.current);
    set(connId, { versions, prefs, items, index, loading: false, error: null });
  } catch (e) {
    set(connId, { loading: false, error: e });
  }
}

/** Sync now (§3.4): the copy brought in line with the link, then everything read again. */
export async function syncNow(client: MightyClient, connId: string): Promise<ApiSyncOutput | null> {
  set(connId, { syncing: true });
  try {
    const synced = await client.api.spec.sync({ connId, force: null });
    set(connId, { synced });
    await reload(client, connId, true);
    return synced;
  } catch (e) {
    set(connId, { error: e });
    return null;
  } finally {
    set(connId, { syncing: false });
  }
}

/** My active environment (§3.7): kept on the server, per API. */
export async function chooseEnvironment(client: MightyClient, connId: string, id: string): Promise<void> {
  const prefs = await client.api.prefs.set({ connId, activeEnvironment: id });
  set(connId, { prefs });
}

/** My variables (§3.7), every scope at once; kept on the server. */
export async function setVariables(client: MightyClient, connId: string, variables: Record<string, Record<string, string>>): Promise<void> {
  const prefs = await client.api.prefs.set({ connId, variables });
  set(connId, { prefs });
}

/** Whether my sends keep their response bodies (OQ 23): off unless I turn it on. */
export async function setHistoryBodies(client: MightyClient, connId: string, on: boolean): Promise<void> {
  const prefs = await client.api.prefs.set({ connId, historyBodies: on });
  set(connId, { prefs });
}

/** Forgets a connection's data (at disconnect). */
export function release(connId: string): void {
  states.delete(connId);
  started.delete(connId);
  clients.delete(connId);
  for (const [p, c] of conns) if (c === connId) conns.delete(p);
  generation++;
  for (const l of listeners) l();
}

const started = new Set<string>();
const clients = new Map<string, MightyClient>();

const conns = new Map<string, string>();

/** The connection a profile was last loaded under (the tree that follows a tab needs it). */
export function connOf(profileId: string): string | undefined {
  return conns.get(profileId);
}

/** The client a connection was loaded with: the tree's menus call the server with it. */
export function clientOf(connId: string): MightyClient | undefined {
  return clients.get(connId);
}

export const apiTreeData: SidebarData = {
  load({ profile, connId, client }) {
    if (started.has(connId)) return;
    started.add(connId);
    clients.set(connId, client);
    conns.set(profile.id, connId);
    // No copy yet: the connect started the first sync; this waits for it (the server's lock and
    // spacing keep it to one fetch), then reads again (mockup st-firstsync).
    void reload(client, connId).then(() => {
      if (!specOf(profile.fields) || stateOf(connId).versions?.current !== undefined || stateOf(connId).error) return;
      // Not syncNow: a refusal or a timeout here keeps the page (the last attempt shows on it).
      set(connId, { syncing: true });
      const again = () => reload(client, connId, true).finally(() => set(connId, { syncing: false }));
      void client.api.spec.sync({ connId, force: null }).then(again, again);
    });
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => generation,
};

/** The state of `connId` for a component; the empty one while not connected. */
export function useApiState(connId: string | null): ApiState {
  return useSyncExternalStore(apiTreeData.subscribe, () => (connId ? stateOf(connId) : EMPTY));
}

/** My requests and folders read again, after a save or a delete. */
export async function reloadItems(client: MightyClient, connId: string): Promise<void> {
  const { items } = await client.api.requests.list({ connId });
  set(connId, { items });
}
