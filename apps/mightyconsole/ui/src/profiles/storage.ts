// Browser storage (Mightyconsole spec §4.1): IndexedDB database `mightyconsole` through `idb`,
// with the object stores `profiles` (index `tool`), `profilesBackup`, `workspace` and `settings`.
// The profiles are those of the time before the server kept them, waiting to move there. Workspace and
// settings keys name the account (`browser-data.ts`), so another one in this browser profile has its
// own; the keys without one, of 0.2.0 and older, are not read. Every write is one transaction. Other
// browser tabs hear about profile changes on the `BroadcastChannel("mightyconsole")`. When IndexedDB
// cannot be opened (a private window, a quota, a browser that blocks it) the app runs on an in-memory
// store and says so.
import { type IDBPDatabase, openDB } from "idb";
import { ownerPart } from "@/app/browser-data";
import type { ProfileRecord } from "./record";

export const DB_NAME = "mightyconsole";
export const DB_VERSION = 1;
export const CHANNEL = "mightyconsole";

/**
 * `tree`: the expanded tree nodes per profile (DOC-21 §3.2.1). `tabs:<window id>`: one browser
 * window's tab set (Open question 68 (h) to (k)); `tabs`, the one set of the versions before.
 */
export type WorkspaceKey = "tabs" | "layout" | "tree" | `tabs:${string}`;

export interface AppStorage {
  readonly kind: "indexeddb" | "memory";
  /** Why the in-memory store is used, when it is. */
  readonly fallbackReason: string | null;
  listProfiles(): Promise<ProfileRecord[]>;
  getProfile(id: string): Promise<ProfileRecord | undefined>;
  putProfile(record: ProfileRecord): Promise<void>;
  deleteProfile(id: string): Promise<void>;
  /** Writes the record and its pre-migration copy in one transaction. */
  putMigrated(record: ProfileRecord, before: ProfileRecord): Promise<void>;
  listBackups(): Promise<ProfileRecord[]>;
  deleteBackup(id: string): Promise<void>;
  getWorkspace<T>(key: WorkspaceKey): Promise<T | undefined>;
  putWorkspace(key: WorkspaceKey, value: unknown): Promise<void>;
  /** The workspace's keys (the windows' tab sets among them). */
  listWorkspaceKeys(): Promise<string[]>;
  deleteWorkspace(key: WorkspaceKey): Promise<void>;
  getSettings<T>(): Promise<T | undefined>;
  putSettings(value: unknown): Promise<void>;
  /** Bytes used by this origin, when the browser says. */
  estimate(): Promise<number | null>;
  /**
   * Deletes what this account stored in the browser, and what older versions stored without one, and
   * closes the storage in every window of it. Another account's stays.
   */
  forgetEverything(): Promise<void>;
  /** Called when another tab changed the profiles. */
  onExternalChange(listener: () => void): () => void;
  /** Tells other tabs the profiles changed. */
  announce(): void;
  close(): void;
}

interface Schema {
  profiles: { key: string; value: ProfileRecord; indexes: { tool: string } };
  profilesBackup: { key: string; value: ProfileRecord };
  workspace: { key: string; value: unknown };
  settings: { key: string; value: unknown };
}

function channel(): BroadcastChannel | null {
  return typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;
}

class IdbStorage implements AppStorage {
  readonly kind = "indexeddb" as const;
  readonly fallbackReason = null;
  readonly #db: IDBPDatabase<Schema>;
  readonly #channel = channel();
  readonly #listeners = new Set<() => void>();
  /** What this account's keys begin with. */
  readonly #mine: string;

  constructor(db: IDBPDatabase<Schema>, principal: string) {
    this.#db = db;
    this.#mine = `${ownerPart(principal)}:`;
    this.#channel?.addEventListener("message", (event) => {
      // Another window forgot this account's data: this one must not write its own back.
      if (event.data === this.#forgotten) this.close();
      else this.#listeners.forEach((l) => l());
    });
    // A newer version of the app opened the database elsewhere: let it upgrade.
    db.addEventListener("versionchange", () => db.close());
  }

  get #forgotten() {
    return `forgotten ${this.#mine}`;
  }

  listProfiles() {
    return this.#db.getAll("profiles");
  }
  getProfile(id: string) {
    return this.#db.get("profiles", id);
  }
  async putProfile(record: ProfileRecord) {
    await this.#db.put("profiles", record);
  }
  async deleteProfile(id: string) {
    await this.#db.delete("profiles", id);
  }
  async putMigrated(record: ProfileRecord, before: ProfileRecord) {
    const tx = this.#db.transaction(["profiles", "profilesBackup"], "readwrite");
    await Promise.all([tx.objectStore("profilesBackup").put(before), tx.objectStore("profiles").put(record), tx.done]);
  }
  listBackups() {
    return this.#db.getAll("profilesBackup");
  }
  async deleteBackup(id: string) {
    await this.#db.delete("profilesBackup", id);
  }
  async getWorkspace<T>(key: WorkspaceKey) {
    return (await this.#db.get("workspace", this.#mine + key)) as T | undefined;
  }
  async putWorkspace(key: WorkspaceKey, value: unknown) {
    await this.#commit("workspace", value, this.#mine + key);
  }
  async listWorkspaceKeys() {
    const keys = (await this.#db.getAllKeys("workspace")).map(String);
    return keys.filter((k) => k.startsWith(this.#mine)).map((k) => k.slice(this.#mine.length));
  }
  async deleteWorkspace(key: WorkspaceKey) {
    await this.#db.delete("workspace", this.#mine + key);
  }
  async getSettings<T>() {
    return (await this.#db.get("settings", `${this.#mine}settings`)) as T | undefined;
  }
  async putSettings(value: unknown) {
    await this.#commit("settings", value, `${this.#mine}settings`);
  }
  /**
   * A put whose commit is asked for at once (TSK-133): the transaction would commit on its own only
   * after the request's success event ran in the page, which a page that is unloading never gets
   * to. Everything up to `commit()` runs synchronously, so a pagehide handler can start it.
   */
  async #commit(store: "workspace" | "settings", value: unknown, key: string) {
    const tx = this.#db.transaction(store, "readwrite");
    const put = tx.store.put(value, key);
    tx.commit?.();
    await Promise.all([put, tx.done]);
  }
  async estimate() {
    const estimate = await navigator.storage?.estimate?.().catch(() => undefined);
    return estimate?.usage ?? null;
  }
  async forgetEverything() {
    // Closed from here: the page's late saves must not bring it back. A connection of its own, so it
    // also works where another window's forgetting, or a try before, closed this one.
    this.close();
    const news = channel();
    news?.postMessage(this.#forgotten);
    news?.close();
    const db = await openDatabase();
    const tx = db.transaction(["profiles", "profilesBackup", "workspace", "settings"], "readwrite");
    const forget = async (name: "workspace" | "settings") => {
      const store = tx.objectStore(name);
      const keys = (await store.getAllKeys()).map(String);
      await Promise.all(keys.filter((k) => k.startsWith(this.#mine) || !k.startsWith("@")).map((k) => store.delete(k)));
    };
    await Promise.all([tx.objectStore("profiles").clear(), tx.objectStore("profilesBackup").clear(), forget("workspace"), forget("settings"), tx.done]);
    db.close();
  }
  onExternalChange(listener: () => void) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  announce() {
    this.#channel?.postMessage("profiles");
  }
  close() {
    this.#channel?.close();
    this.#db.close();
  }
}

/** The fallback: the same interface over maps; nothing survives a reload. */
export class MemoryStorage implements AppStorage {
  readonly kind = "memory" as const;
  readonly fallbackReason: string | null;
  readonly profiles = new Map<string, ProfileRecord>();
  readonly backups = new Map<string, ProfileRecord>();
  readonly workspace = new Map<string, unknown>();
  settings: unknown;

  constructor(reason: string | null = null) {
    this.fallbackReason = reason;
  }

  async listProfiles() {
    return [...this.profiles.values()].map(clone);
  }
  async getProfile(id: string) {
    const r = this.profiles.get(id);
    return r ? clone(r) : undefined;
  }
  async putProfile(record: ProfileRecord) {
    this.profiles.set(record.id, clone(record));
  }
  async deleteProfile(id: string) {
    this.profiles.delete(id);
  }
  async putMigrated(record: ProfileRecord, before: ProfileRecord) {
    this.backups.set(before.id, clone(before));
    this.profiles.set(record.id, clone(record));
  }
  async listBackups() {
    return [...this.backups.values()].map(clone);
  }
  async deleteBackup(id: string) {
    this.backups.delete(id);
  }
  async getWorkspace<T>(key: WorkspaceKey) {
    return this.workspace.get(key) as T | undefined;
  }
  async putWorkspace(key: WorkspaceKey, value: unknown) {
    this.workspace.set(key, structuredClone(value));
  }
  async listWorkspaceKeys() {
    return [...this.workspace.keys()];
  }
  async deleteWorkspace(key: WorkspaceKey) {
    this.workspace.delete(key);
  }
  async getSettings<T>() {
    return this.settings as T | undefined;
  }
  async putSettings(value: unknown) {
    this.settings = structuredClone(value);
  }
  async estimate() {
    return null;
  }
  async forgetEverything() {
    this.profiles.clear();
    this.backups.clear();
    this.workspace.clear();
    this.settings = undefined;
  }
  onExternalChange() {
    return () => {};
  }
  announce() {}
  close() {}
}

const clone = (r: ProfileRecord): ProfileRecord => structuredClone(r);

const openDatabase = () =>
  openDB<Schema>(DB_NAME, DB_VERSION, {
    upgrade(db) {
      const profiles = db.createObjectStore("profiles", { keyPath: "id" });
      profiles.createIndex("tool", "tool");
      db.createObjectStore("profilesBackup", { keyPath: "id" });
      db.createObjectStore("workspace");
      db.createObjectStore("settings");
    },
  });

/**
 * Opens `principal`'s part of IndexedDB, or the in-memory store with the reason when it cannot be
 * opened or nobody is known. idb opens the global factory; `factory` only says whether there is one
 * (`null`: none).
 */
export async function openStorage(principal: string | null, factory: IDBFactory | null = globalThis.indexedDB ?? null): Promise<AppStorage> {
  if (principal === null) return new MemoryStorage("the server did not say who is signed in; reload the page");
  if (factory === null) return new MemoryStorage("this browser has no IndexedDB");
  try {
    return new IdbStorage(await openDatabase(), principal);
  } catch (e) {
    const reason = e instanceof Error ? e.message : String(e);
    return new MemoryStorage(`the browser refused IndexedDB (${reason})`);
  }
}
