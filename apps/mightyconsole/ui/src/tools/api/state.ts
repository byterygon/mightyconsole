// What an open API shows, per connection (DOC-30 §3.3, §3.4, §3.7): its spec copy's versions and
// last attempt, the endpoint index (every page), and my settings (the active environment). The
// tree and the tabs read it; a sync or a change of my settings loads it again. One load per
// connection; a quiet reload keeps what is shown until the answer comes.
import { forget } from "./console";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { MightyClient } from "@/app/client";
import type { GraphQLSchema } from "graphql";
import type { ApiChanges, ApiDriftOutput, ApiEndpoint, ApiIndexPage, ApiItemSummary, ApiMyVariables, ApiPrefsOutput, ApiSampleSummary, ApiSchemaMisfitsOutput, ApiSchemaVersionsOutput, ApiSyncOutput, ApiVersionsOutput } from "@/gen/api";
import type { DescribedError, SidebarData } from "../types";
import { openSchema } from "./graphql-schema";
import { environmentsOf, specOf } from "./profile";
import { forgetFile } from "./runs";
import type { Values } from "./variables";

export interface GraphqlState {
  versions: ApiSchemaVersionsOutput | null;
  /** The current version, ready for the editor. */
  schema: { version: number; built: GraphQLSchema } | null;
  misfits: ApiSchemaMisfitsOutput | null;
  syncing: boolean;
  /** Why the last read or sync was refused; a sync that failed is in `versions.lastAttempt`. */
  error: DescribedError | null;
}
const NO_GRAPHQL: GraphqlState = { versions: null, schema: null, misfits: null, syncing: false, error: null };

export interface ApiState {
  versions: ApiVersionsOutput | null;
  /** The current version's index, every page joined; null before the first copy or while loading. */
  index: (Omit<ApiIndexPage, "page" | "pages"> & { endpoints: ApiEndpoint[] }) | null;
  prefs: ApiPrefsOutput | null;
  /** My variables for all my APIs (DOC-40 §4.1); empty until they are read. */
  allApis: Values;
  /** My requests and folders (§3.5, §3.16), each with how it fits the current spec. */
  items: ApiItemSummary[];
  /** What changed since the version I last looked at (§3.4); null when nothing did. */
  changes: ApiChanges | null;
  /** The samples people published for everyone who sees the API (§3.6). */
  samples: ApiSampleSummary[];
  /** The size of the drift report when it was last read; null before. */
  drift: { rows: number; endpoints: number } | null;
  /** What the tree's search found in my requests, by item: where first, and the text around it. */
  found: { query: string; places: ReadonlyMap<string, { place: string; excerpt: string }> } | null;
  /** Its GraphQL schema (DOC-41 §5.1). */
  graphql: GraphqlState;
  loading: boolean;
  /** A sync in flight (Sync now, or the first one). */
  syncing: boolean;
  /** The last Sync now's answer, until the next one. */
  synced: ApiSyncOutput | null;
  error: unknown;
}

const EMPTY: ApiState = { versions: null, index: null, prefs: null, allApis: {}, items: [], changes: null, samples: [], drift: null, found: null, graphql: NO_GRAPHQL, loading: true, syncing: false, synced: null, error: null };
const states = new Map<string, ApiState>();
const listeners = new Set<() => void>();
let generation = 0;

const LAST = Number.MAX_SAFE_INTEGER;
/** As every list and the tree draw them: by the place given by hand, then the rest by name in the person's language. */
const inOrder = (items: readonly ApiItemSummary[]) => [...items].sort((a, b) => (a.position ?? LAST) - (b.position ?? LAST) || a.name.localeCompare(b.name, undefined, { numeric: true }));

export function set(connId: string, patch: Partial<ApiState>): void {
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
    // A refusal to list samples leaves the API usable, without them.
    const { samples } = await Promise.resolve()
      .then(() => client.api.samples.list({ connId }))
      .catch(() => ({ samples: [] as ApiSampleSummary[] }));
    // Without them the API stays usable: a send reads them on the server.
    const { variables: allApis } = await Promise.resolve()
      .then(() => client.api.variables.mine.get({ connId }))
      .catch(() => ({ variables: {} as Values }));
    // The first time I open an API there is nothing to compare with: today's version is the one I have seen.
    let seen = prefs.seenVersion;
    if (seen === undefined && versions.current !== undefined) {
      seen = versions.current;
      const first = seen;
      void Promise.resolve()
        .then(() => client.api.prefs.set({ connId, seenVersion: first }))
        .catch(() => undefined);
    }
    const changes = seen !== undefined && versions.current !== undefined && seen < versions.current ? await client.api.spec.changes({ connId, from: seen, to: versions.current }).catch(() => null) : null;
    set(connId, { versions, prefs: seen === undefined || seen === prefs.seenVersion ? prefs : { ...prefs, seenVersion: seen }, allApis, items: inOrder(items), samples, index, changes, loading: false, error: null });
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

/** "Dismiss" on the banner, and opening the change log: the version I have now is the one I have seen. */
export async function markSeen(client: MightyClient, connId: string): Promise<void> {
  const current = stateOf(connId).versions?.current;
  if (current === undefined) return;
  const prefs = await client.api.prefs.set({ connId, seenVersion: current });
  set(connId, { prefs, changes: null });
}

/** My variables (§3.7), every scope at once; kept on the server. `asIs`: the names in each scope whose value came from an answer, never filled in further. */
export async function setVariables(client: MightyClient, connId: string, variables: Record<string, Values>, asIs?: Record<string, string[]>): Promise<void> {
  const prefs = await client.api.prefs.set({ connId, variables, ...(asIs ? { asIs } : {}) });
  set(connId, { prefs });
}

/** My variables for all my APIs, every one at once: the other open APIs show them too. */
export async function setAllApis(client: MightyClient, connId: string, variables: Values): Promise<ApiMyVariables> {
  const out = await client.api.variables.mine.set({ connId, variables });
  for (const open of states.keys()) set(open, { allApis: out.variables });
  return out;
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
  forget(connId);
  forgetFile();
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
    void openSchema(client, connId, environmentsOf(profile.fields).some((e) => e.graphqlUrl));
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
  set(connId, { items: inOrder(items) });
}

/**
 * Reads an open request or folder again when it was changed elsewhere (find and replace, Rename in the
 * tree) and nothing is typed here. Tell the returned function the `updatedAt` of what is shown.
 */
export function useReread(connId: string | null, id: string | undefined, dirty: boolean, reread: () => void): (updatedAt: number) => void {
  const shown = useRef<number | null>(null);
  const stored = useApiState(connId).items.find((i) => i.id === id)?.updatedAt;
  useEffect(() => {
    if (!dirty && stored !== undefined && shown.current !== null && stored > shown.current) reread();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each change, not for each render
  }, [stored, dirty]);
  return useCallback((updatedAt) => void (shown.current = updatedAt), []);
}

// ---- Breaking versions announced on app.events (§3.17.6) -------------------------------------------
// A badge on the API's row and a toast until the person opens the change log; kept for this page
// only: the server sends the event to people who opened the API lately, the banner (seenVersion)
// is what survives a reload.
const notices = new Map<string, { version: number; breaking: number }>();

/** An `ApiSpecChanged` arrived. */
export function announce(profileId: string, version: number, breaking: number): void {
  notices.set(profileId, { version, breaking });
  generation++;
  for (const l of listeners) l();
}

/** The change log was opened: the badge goes. */
export function clearNotice(profileId: string): void {
  if (!notices.delete(profileId)) return;
  generation++;
  for (const l of listeners) l();
}

export const noticeOf = (profileId: string) => notices.get(profileId);

let searches = 0;
/** Looks for `query` in my requests of these APIs (§3.16): params, headers, bodies and notes, which the tree does not show. */
export async function searchItems(connIds: readonly string[], query: string): Promise<void> {
  const mine = ++searches;
  const q = query.trim();
  // One letter is in nearly every request; the rows' own names still answer it.
  if (q.length < 2 || q.length > 200) {
    for (const id of connIds) if (stateOf(id).found) set(id, { found: null });
    return;
  }
  await Promise.all(
    connIds.map(async (connId) => {
      const client = clients.get(connId);
      if (!client) return;
      const { hits } = await client.api.requests.search({ connId, query: q });
      // An answer that comes after the next question is not shown.
      if (mine === searches) set(connId, { found: { query: q, places: new Map(hits.map((h) => [h.id, h.places[0]!])) } });
    }),
  );
}

/** The samples read again, after one was published, copied or deleted. */
export async function reloadSamples(client: MightyClient, connId: string): Promise<void> {
  const { samples } = await client.api.samples.list({ connId });
  set(connId, { samples });
}

/** The drift report read again; its size stays for the API's page. */
export async function reloadDrift(client: MightyClient, connId: string): Promise<ApiDriftOutput> {
  const report = await client.api.drift.list({ connId });
  set(connId, { drift: { rows: report.rows.length, endpoints: new Set(report.rows.map((r) => r.endpoint)).size } });
  return report;
}

/** The most opened places I keep (§3.17.4). */
const MAX_RECENT = 20;
const MAX_FAVOURITES = 200;

/** Pins an endpoint (its key) or one of my requests (its id), or takes the pin away. */
export async function toggleFavourite(client: MightyClient, connId: string, id: string): Promise<void> {
  const now = stateOf(connId).prefs?.favourites ?? [];
  const favourites = now.includes(id) ? now.filter((f) => f !== id) : [id, ...now].slice(0, MAX_FAVOURITES);
  const prefs = await client.api.prefs.set({ connId, favourites });
  set(connId, { prefs });
}

/** Opening an endpoint or a request puts it first among my recent ones; the same one again changes nothing. */
export async function touchRecent(client: MightyClient, connId: string, id: string): Promise<void> {
  const now = stateOf(connId).prefs?.recent ?? [];
  if (now[0] === id) return;
  const prefs = await client.api.prefs.set({ connId, recent: [id, ...now.filter((r) => r !== id)].slice(0, MAX_RECENT) });
  set(connId, { prefs });
}
