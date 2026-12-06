// A Kubernetes profile is one kubeconfig whose contexts connect on their own (DOC-21 §8.1, Open
// question 71). The shell keeps one handle per profile: the profile's default context's. The tree
// and the tabs ask for another context's handle here; it is opened on first use and released
// with the profile's own (`release`). What the tree shows after connecting is loaded once per
// handle: the contexts the profile shows (`k8s.kubeconfig.inspect`, read on the server from the
// saved kubeconfig) and each opened context's custom resources (`k8s.discovery`).
import { useEffect, useState } from "react";
import type { MightyClient } from "@/app/client";
import type { ApiResource, K8sConnectOutput } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import type { SidebarData } from "../types";

/** What the shell's handle opened: its context and that context's namespace. */
const opened = new Map<string, { profileId: string; context: string; namespace: string }>();
/** Other contexts' handles, by the profile's handle and the context. */
const others = new Map<string, Map<string, Promise<K8sConnectOutput>>>();
/** The contexts each profile shows, by the profile's handle (`null` while loading). */
const contexts = new Map<string, readonly string[] | null>();
/** Discovery by the profile's handle and the context (`<connId>|<context>`). */
const discovered = new Map<string, readonly ApiResource[]>();
const at = (connId: string, context: string) => `${connId}|${context}`;
const started = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  for (const l of listeners) l();
};

/** Opens the profile's default context (the shell's `connect`). */
export async function connectDefault(client: MightyClient, record: ProfileRecord): Promise<{ connId: string }> {
  const out = await client.k8s.connect({ profileId: record.id, context: null });
  opened.set(out.connId, { profileId: record.id, context: out.context, namespace: out.namespace });
  changed();
  return { connId: out.connId };
}

/** Releases the profile's handle and every context opened beside it (the shell's `disconnect`). */
export async function release(client: MightyClient, connId: string): Promise<void> {
  const beside = others.get(connId);
  others.delete(connId);
  opened.delete(connId);
  contexts.delete(connId);
  started.delete(connId);
  for (const key of [...discovered.keys()]) if (key.startsWith(`${connId}|`)) discovered.delete(key);
  for (const key of [...chosenNamespaces.keys()]) if (key.startsWith(`${connId}|`)) chosenNamespaces.delete(key);
  const all = [client.k8s.disconnect({ connId })];
  for (const pending of beside?.values() ?? []) {
    all.push(
      pending.then(
        (out) => client.k8s.disconnect({ connId: out.connId }),
        () => ({}),
      ),
    );
  }
  await Promise.allSettled(all);
  changed();
}

/** The context the profile's handle opened, once known. */
export function defaultContextOf(connId: string): { context: string; namespace: string } | null {
  return opened.get(connId) ?? null;
}

/** The handle of `context` beside the profile's handle `connId`: that handle for its own context. */
export async function contextConn(client: MightyClient, profileId: string, connId: string, context: string): Promise<K8sConnectOutput> {
  const own = opened.get(connId);
  if (own && own.context === context) return { connId, context, namespace: own.namespace, server: "", version: "" };
  let beside = others.get(connId);
  if (!beside) others.set(connId, (beside = new Map()));
  let pending = beside.get(context);
  if (!pending) {
    pending = client.k8s.connect({ profileId, context });
    beside.set(context, pending);
    pending.then(
      (out) => loadDiscovery(client, connId, context, out.connId),
      // A failure is not kept: the next use tries again.
      () => beside.delete(context),
    );
  }
  return pending;
}

/** A tab's handle for its context: `{ connId: null }` while the profile is not connected or it is opening. */
export function useContextConn(client: MightyClient, profileId: string, connId: string | null, context: string): { connId: string | null; namespace: string | null; error: unknown } {
  const [state, setState] = useState<{ key: string; connId: string | null; namespace: string | null; error: unknown }>({ key: "", connId: null, namespace: null, error: null });
  const key = `${connId ?? ""}|${context}`;
  useEffect(() => {
    if (connId === null) return undefined;
    let live = true;
    contextConn(client, profileId, connId, context).then(
      (out) => {
        if (live) setState({ key, connId: out.connId, namespace: out.namespace, error: null });
      },
      (error: unknown) => {
        if (live) setState({ key, connId: null, namespace: null, error });
      },
    );
    return () => {
      live = false;
    };
  }, [client, profileId, connId, context, key]);
  return state.key === key ? state : { connId: null, namespace: null, error: null };
}

/** The namespace last chosen in each context, by the profile's handle: new lists open in it. */
const chosenNamespaces = new Map<string, string>();

/** The namespace last chosen in `context` beside the profile's handle (`""`: all), if any. */
export function chosenNamespace(connId: string, context: string): string | undefined {
  return chosenNamespaces.get(at(connId, context));
}

/** Remembers the namespace chosen in `context` for the lists opened after. */
export function chooseNamespace(connId: string, context: string, namespace: string): void {
  chosenNamespaces.set(at(connId, context), namespace);
}

/** The contexts the tree shows under the profile's handle, `null` before they are known. */
export function contextsOf(connId: string): readonly string[] | null {
  return contexts.get(connId) ?? null;
}

/** What discovery found for `context` beside the profile's handle `connId` (empty until it has run). */
export function discoveredOf(connId: string, context: string): readonly ApiResource[] {
  return discovered.get(at(connId, context)) ?? [];
}

/** Runs discovery on `handle`, the handle of `context` beside the profile's `connId`; best effort. */
function loadDiscovery(client: MightyClient, connId: string, context: string, handle: string): void {
  client.k8s.discovery({ connId: handle, refresh: null }).then(
    (found) => {
      if (!opened.has(connId)) return;
      discovered.set(at(connId, context), found.resources);
      changed();
    },
    () => undefined,
  );
}

/** The contexts a profile shows: the chosen ones, else every context, in the kubeconfig's order. */
export function shownContexts(all: readonly string[], chosen: unknown): string[] {
  const picked = Array.isArray(chosen) ? chosen.filter((c): c is string => typeof c === "string" && c !== "") : [];
  return picked.length === 0 ? [...all] : all.filter((c) => picked.includes(c));
}

export const k8sTreeData: SidebarData = {
  load({ profile, connId, client }) {
    if (started.has(connId)) return;
    started.add(connId);
    contexts.set(connId, null);
    // The saved kubeconfig is read on the server (basedOn); nothing comes back but the contexts.
    client.k8s.kubeconfig
      .inspect({ draft: { name: profile.name, fields: profile.fields, extras: null, secrets: {}, line: null }, basedOn: profile.id, context: null })
      .then(
        (info) => {
          const own = opened.get(connId)?.context;
          const shown = shownContexts(
            info.contexts.map((c) => c.name),
            profile.fields["contexts"],
          );
          contexts.set(connId, own && !shown.includes(own) ? [own, ...shown] : shown);
          changed();
        },
        () => {
          // Best effort: the tree shows the connected context alone.
          const own = opened.get(connId)?.context;
          contexts.set(connId, own ? [own] : []);
          changed();
        },
      );
    const own = opened.get(connId)?.context;
    if (own !== undefined) loadDiscovery(client, connId, own, connId);
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
};
