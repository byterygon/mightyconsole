// What the Temporal tree shows after a profile connects: the cluster's namespaces, one folder each,
// and counts beside Namespaces, Activities, Schedules and Workers. The list loads once per
// connection through the shell's `sidebarData` contract, a namespace's counts when its folder opens
// (TSK-338: every namespace alike); the tree re-renders when they arrive.
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { ProfileRecord } from "@/profiles/record";
import type { SidebarData } from "../types";
import { DEFAULT_NAMESPACE, namedNamespaceOf, namespaceOf } from "./profile";

export interface TreeData {
  /** The cluster's namespaces in name order; absent until listed. */
  namespaces?: string[];
  /** The server did not list its namespaces. */
  unlisted?: boolean;
  /**
   * Per namespace whose folder was opened: how many schedules, workers polling and standalone
   * activities, or why the server has no standalone activities.
   */
  counts: Record<string, { schedules?: number; workers?: number; activities?: number; activitiesUnsupported?: string }>;
}

const data = new Map<string, TreeData>();
/** Each connection whose list was asked for: its client, and when the list has arrived or failed. */
const connections = new Map<string, { client: MightyClient; listed: Promise<void> }>();
/** The namespaces whose counts were asked for, as `<connId>\n<namespace>`. */
const counted = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  for (const l of listeners) l();
};

const update = (connId: string, change: (d: TreeData) => TreeData) => {
  data.set(connId, change(data.get(connId) ?? { counts: {} }));
  changed();
};

/** The tree's data for a connection, or an empty one. */
export function treeDataOf(connId: string): TreeData {
  return data.get(connId) ?? { counts: {} };
}

/** Namespaces in name order; the hidden system namespace left out. */
export function orderNamespaces(names: readonly string[]): string[] {
  return [...new Set(names)].filter((n) => n !== "temporal-system").sort((a, b) => a.localeCompare(b));
}

/**
 * The namespaces the tree has a folder for: the cluster's. Until they are listed, the one the
 * profile names, if any; when the server lists none, that one or `default`.
 */
export function treeNamespaces(profile: ProfileRecord, connId: string): string[] {
  const { namespaces, unlisted } = treeDataOf(connId);
  if (namespaces && namespaces.length > 0) return namespaces;
  return namespaces || unlisted || namedNamespaceOf(profile) !== "" ? [namespaceOf(profile)] : [];
}

/** How long an action waits for the namespaces. */
const LIST_WAIT_MS = 2_000;

/**
 * The namespace an action opens when the person picked none: the profile's if the cluster has it,
 * else `default` or the first. Waits for the list, which the tree asks for only when it shows, but
 * not long: the person sees nothing meanwhile.
 */
export async function openingNamespace(profile: ProfileRecord, connId: string, client: MightyClient): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([listOnce(connId, client), new Promise<void>((resolve) => (timer = setTimeout(resolve, LIST_WAIT_MS)))]);
  clearTimeout(timer);
  const names = treeNamespaces(profile, connId);
  const wanted = [namespaceOf(profile), DEFAULT_NAMESPACE].find((n) => names.includes(n));
  return wanted ?? names[0] ?? namespaceOf(profile);
}

/** Lists the cluster's namespaces, once per connection; settles without an error. */
function listOnce(connId: string, client: MightyClient): Promise<void> {
  const known = connections.get(connId);
  if (known) return known.listed;
  const listed = client.temporal.namespaces.list({ connId }).then(
    (list) => update(connId, (d) => ({ ...d, namespaces: orderNamespaces(list.map((n) => n.name)) })),
    () => update(connId, (d) => ({ ...d, unlisted: true })),
  );
  connections.set(connId, { client, listed });
  return listed;
}

/** Loads a namespace's counts, once per connection. */
export function loadCounts(connId: string, namespace: string): void {
  const client = connections.get(connId)?.client;
  const key = `${connId}\n${namespace}`;
  if (!client || counted.has(key)) return;
  counted.add(key);
  // Each part is best effort: a refused call leaves its count out, the tree still works.
  void client.temporal.schedules.list({ connId, namespace }).then(
    (list) => update(connId, (d) => ({ ...d, counts: { ...d.counts, [namespace]: { ...d.counts[namespace], schedules: list.length } } })),
    () => undefined,
  );
  void client.temporal.workers.list({ connId, namespace, taskQueues: [] }).then(
    (out) => update(connId, (d) => ({ ...d, counts: { ...d.counts, [namespace]: { ...d.counts[namespace], workers: new Set(out.workers.map((w) => w.identity)).size } } })),
    () => undefined,
  );
  // Standalone activities (TSK-92): the count, or the server's reason when it has none; other errors leave it out.
  void client.temporal.activities.count({ connId, namespace }).then(
    (out) => update(connId, (d) => ({ ...d, counts: { ...d.counts, [namespace]: { ...d.counts[namespace], activities: Number(out.count) } } })),
    (e: unknown) => {
      const described = describeError(e);
      if (described.remoteName !== "StandaloneActivitiesUnsupported") return;
      update(connId, (d) => ({ ...d, counts: { ...d.counts, [namespace]: { ...d.counts[namespace], activitiesUnsupported: described.title } } }));
    },
  );
}

export const temporalTreeData: SidebarData = {
  load({ connId, client }) {
    void listOnce(connId, client);
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
};

/** Forgets a connection's data (tests; a reconnect gets a new connId anyway). */
export function resetTreeData(): void {
  data.clear();
  connections.clear();
  counted.clear();
  changed();
}
