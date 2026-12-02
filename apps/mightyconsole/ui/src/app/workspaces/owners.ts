// Who owns a connection, an SSH host or a route (DOC-27 §3.1, §3.4): the person (personal), the
// tenant (shared) or a workspace. The UI keys an owner as `personal`, `shared` or
// `workspace:<id>`, the same keys the sidebar's sections and the person's folders use. A
// workspace connection names only its own workspace's SSH hosts and routes; the server refuses
// anything else, the UI greys it out first and says why.
import type { Me, OwnerWire } from "@/gen/api";
import { i18n } from "@/i18n/i18n";
import { holdsAnywhere } from "../access";

/** `personal`, `shared` or `workspace:<id>`. */
export type OwnerKey = string;

export const PERSONAL: OwnerKey = "personal";
export const SHARED: OwnerKey = "shared";

/** The key of an owner; a record without one (the browser's own) is personal. */
export function ownerKey(owner: { kind: string; id?: string } | undefined | null): OwnerKey {
  if (owner?.kind === "shared") return SHARED;
  if (owner?.kind === "workspace" && owner.id) return `workspace:${owner.id}`;
  return PERSONAL;
}

/** The workspace id of a key, or `null`. */
export function workspaceOf(key: OwnerKey): string | null {
  return key.startsWith("workspace:") ? key.slice("workspace:".length) : null;
}

/** The owner a create or move sends. */
export function ownerWire(key: OwnerKey): OwnerWire {
  const ws = workspaceOf(key);
  if (ws) return { kind: "workspace", id: ws };
  return key === SHARED ? { kind: "shared" } : { kind: "personal" };
}

/** The workspaces the person sees, by id → name (`app.me`). */
export function workspaceNames(me: Pick<Me, "workspaces"> | null): Map<string, string> {
  return new Map((me?.workspaces ?? []).map((w) => [w.id, w.name]));
}

/** An owner in words: "Personal", "Shared" or the workspace's name (its id when unknown). */
export function ownerLabel(key: OwnerKey, names: ReadonlyMap<string, string>): string {
  const ws = workspaceOf(key);
  if (ws) return names.get(ws) ?? ws;
  return key === SHARED ? i18n.t(($) => $.owner.shared, { ns: "workspaces" }) : i18n.t(($) => $.owner.personal, { ns: "workspaces" });
}

/**
 * The owners a person may give something new (DOC-27 §3.7, mockup add-conn): personal (with
 * `profiles.personal`), each workspace they administer, shared (with `profiles.manage`).
 */
export function creatableOwners(me: Pick<Me, "permissions" | "workspaces"> | null): OwnerKey[] {
  if (!me) return [PERSONAL];
  return [
    ...(holdsAnywhere(me, "profiles.personal") ? [PERSONAL] : []),
    ...me.workspaces.filter((w) => w.admin).map((w) => `workspace:${w.id}`),
    ...(holdsAnywhere(me, "profiles.manage") ? [SHARED] : []),
  ];
}

/** The workspace each profile was in when last listed, with its name (mockup end-after). */
const remembered = new Map<string, { name: string; workspace: string }>();

/**
 * Notes which workspace each listed profile is in, so a tab whose profile goes after the person's
 * access did can say where it was. shortcut: kept in memory only, so a reload forgets it; keep it
 * in the tabs' store if people ask after reloading.
 */
export function rememberOwners(profiles: readonly { id: string; name: string; owner?: { kind: string; id?: string } | undefined }[], me: Pick<Me, "workspaces"> | null): void {
  const names = workspaceNames(me);
  for (const p of profiles) {
    const ws = workspaceOf(ownerKey(p.owner));
    if (ws) remembered.set(p.id, { name: p.name, workspace: names.get(ws) ?? remembered.get(p.id)?.workspace ?? ws });
  }
}

/** A profile that is gone and the workspace it was in, by name, when known. */
export function rememberedWorkspace(profileId: string): { name: string; workspace: string } | undefined {
  return remembered.get(profileId);
}

/**
 * Why something of `other` cannot be named by a connection (or route) of `owner`, or `null` when
 * it can: only the same owner's hosts and routes (DOC-27 §3.4, DOC-23).
 */
export function notForOwner(owner: OwnerKey, other: OwnerKey, names: ReadonlyMap<string, string>): string | null {
  if (owner === other) return null;
  return i18n.t(($) => $.owner.notFor, { ns: "workspaces", owner: ownerLabel(other, names), target: ownerLabel(owner, names) });
}
