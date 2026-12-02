// Each person's own sidebar folders (DOC-27 §3.7, OQ 1, OQ 14; mockup sb-sections,
// sb-folder-menu, sb-folder-drag): one level, inside one section (Personal, a workspace, Shared)
// of one tool's pane. They sort that person's sidebar and give no access. They are kept on the
// server with the account (`app.me.folders`, written whole by `app.preferences.set`), so they
// follow the person to another browser; this module keeps the list the page works with.
import { useSyncExternalStore } from "react";
import type { Folder } from "@/gen/api";
import type { ProfileRecord } from "@/profiles/record";
import type { MightyClient } from "../client";
import { type OwnerKey, ownerKey } from "./owners";

/** The server's limits (`app.preferences.set`). */
export const MAX_FOLDERS = 200;
export const MAX_FOLDER_NAME = 64;

let folders: readonly Folder[] = [];
let seeded: string | null = null;
const listeners = new Set<() => void>();

function publish(next: readonly Folder[]) {
  folders = next;
  for (const l of listeners) l();
}

/** The folders, re-rendering when they change. */
export function useFolders(): readonly Folder[] {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => folders,
    () => folders,
  );
}

/** Takes the account's folders from `app.me` once per signed-in person (`user`). */
export function seedFolders(user: string, from: readonly Folder[] | undefined) {
  if (seeded === user) return;
  seeded = user;
  publish(from ?? []);
}

/** Forgets the list (tests). */
export function resetFolders(list: readonly Folder[] = []) {
  seeded = null;
  publish(list);
}

/**
 * Saves the whole list on the account. The page shows it at once; when the server refuses or
 * cannot be reached the list goes back and the call rejects, for the caller to say so.
 */
export async function saveFolders(client: MightyClient | null, next: readonly Folder[]): Promise<void> {
  const before = folders;
  publish(next);
  if (!client) return;
  try {
    await client.app.preferences.set({ folders: [...next] });
  } catch (e) {
    if (folders === next) publish(before);
    throw e;
  }
}

/** Why `name` cannot name a new (or renamed) folder of `tool` in `section`, or `null`. */
export function folderNameProblem(list: readonly Folder[], tool: string, section: OwnerKey, name: string, except?: Folder): "empty" | "long" | "taken" | "full" | null {
  const n = name.trim();
  if (n === "") return "empty";
  if ([...n].length > MAX_FOLDER_NAME) return "long";
  if (list.some((f) => f !== except && f.tool === tool && f.section === section && f.name.toLowerCase() === n.toLowerCase())) return "taken";
  if (!except && list.length >= MAX_FOLDERS) return "full";
  return null;
}

export function addFolder(list: readonly Folder[], tool: string, section: OwnerKey, name: string, profiles: string[] = []): Folder[] {
  const without = list.map((f) => ({ ...f, profiles: f.profiles.filter((p) => !profiles.includes(p)) }));
  return [...without, { name: name.trim(), tool, section, profiles }];
}

export function renameFolder(list: readonly Folder[], folder: Folder, name: string): Folder[] {
  return list.map((f) => (f === folder ? { ...f, name: name.trim() } : f));
}

/** Removes a folder; its connections go back to the section. */
export function removeFolder(list: readonly Folder[], folder: Folder): Folder[] {
  return list.filter((f) => f !== folder);
}

/** Files a profile in `folder` (out of any other), or takes it out of every folder with `null`. */
export function fileProfile(list: readonly Folder[], profileId: string, folder: Folder | null): Folder[] {
  return list.map((f) => {
    const rest = f.profiles.filter((p) => p !== profileId);
    return f === folder ? { ...f, profiles: [...rest, profileId] } : rest.length === f.profiles.length ? f : { ...f, profiles: rest };
  });
}

/** A section of one tool's pane: its folders with the profiles filed there, then the others. */
export interface PaneSection {
  key: OwnerKey;
  folders: { folder: Folder; profiles: ProfileRecord[] }[];
  loose: ProfileRecord[];
}

/** Section order: Personal, each workspace (by name), Shared (mockup sb-sections). */
function rank(key: OwnerKey): number {
  return key === "personal" ? 0 : key === "shared" ? 2 : 1;
}

/**
 * The pane's sections for `tool`: each owner of a profile, and each section holding a folder of
 * the tool; empty ones are left out. A profile filed in a folder of another section (it moved
 * since) shows loose in its own.
 */
export function paneSections(profiles: readonly ProfileRecord[], list: readonly Folder[], tool: string, nameOf: (key: OwnerKey) => string): PaneSection[] {
  const mine = list.filter((f) => f.tool === tool);
  const keys = new Set<OwnerKey>([...profiles.map((p) => ownerKey(p.owner)), ...mine.map((f) => f.section)]);
  return [...keys]
    .sort((a, b) => rank(a) - rank(b) || nameOf(a).localeCompare(nameOf(b)))
    .map((key) => {
      const here = profiles.filter((p) => ownerKey(p.owner) === key);
      const filed = new Set<string>();
      const folders = mine
        .filter((f) => f.section === key)
        .map((folder) => {
          const inside = folder.profiles.map((id) => here.find((p) => p.id === id)).filter((p): p is ProfileRecord => p !== undefined && !filed.has(p.id));
          for (const p of inside) filed.add(p.id);
          return { folder, profiles: inside };
        });
      return { key, folders, loose: here.filter((p) => !filed.has(p.id)) };
    });
}
