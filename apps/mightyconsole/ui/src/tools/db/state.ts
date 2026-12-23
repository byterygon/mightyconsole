// What a Databases connection keeps in the page (DOC-33 §2, §3.3): what `db.connect` answered
// (read only, unencrypted, the default row limit) and the schema tree (schemas, their tables and
// views, a table's columns when it opens). Loaded once per connection through the shell's
// `sidebarData`; `refresh` reads it again (the tree's auto refresh, OQ 18, and once after a
// statement that changes the schema).
import { type AutoRefresh, storedInterval } from "@/app/auto-refresh";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { DbColumnInfo, DbConnectOutput, DbSnapshotInfo, DbTableInfo } from "@/gen/api";
import type { DescribedError, SidebarData } from "../types";

export interface Loaded<T> {
  items?: T;
  loading?: boolean;
  error?: string;
}

export interface SchemaTree {
  schemas?: string[];
  /** Why the schemas could not be read (the first read; a refresh keeps the old tree). */
  error?: string;
  /** Tables and views by schema. */
  tables: Map<string, Loaded<DbTableInfo[]>>;
  /** Columns by `schema.table`, read when the table opens. */
  columns: Map<string, Loaded<DbColumnInfo[]>>;
  /** The tables and views with a geometry or geography column, as `columns` names them. */
  shapes?: ReadonlySet<string>;
  /** When the tree was last read whole. */
  readAt?: number;
}

/** The tree's auto refresh (OQ 18). Kept here, not in the row's component: the tree's rows are virtual and unmount when scrolled away. */
interface Auto {
  ms: number;
  paused: boolean;
  failure: DescribedError | null;
  busy: boolean;
  timer: ReturnType<typeof setInterval> | undefined;
}

interface Conn {
  client?: MightyClient;
  out?: DbConnectOutput;
  tree: SchemaTree;
  auto: Auto;
}

const AUTO_KIND = "db.schema";

let queries = 0;
/** The next "Query n" of this page. */
export const nextQuery = () => ++queries;

const conns = new Map<string, Conn>();
const handles = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;

const changed = () => {
  version += 1;
  for (const l of listeners) l();
};

const connOf = (connId: string): Conn => {
  let c = conns.get(connId);
  if (!c) {
    c = { tree: { tables: new Map(), columns: new Map() }, auto: { ms: storedInterval(AUTO_KIND, 0), paused: false, failure: null, busy: false, timer: undefined } };
    conns.set(connId, c);
  }
  return c;
};

export const columnsKey = (schema: string, table: string) => `${schema}.${table}`;

export function treeOf(connId: string): SchemaTree {
  return connOf(connId).tree;
}

/** What `db.connect` answered for the handle, if it is this page's. */
export function connectOf(connId: string): DbConnectOutput | undefined {
  return conns.get(connId)?.out;
}

/** "PostgreSQL 16.4": the handle's server, when it said its version. */
export function serverOf(connId: string | null): string | null {
  const version = connId ? connectOf(connId)?.serverVersion : undefined;
  return version ? `PostgreSQL ${version}` : null;
}

/** The live handle of a profile. */
export function handleOf(profileId: string): string | undefined {
  return handles.get(profileId);
}

/** Keeps what `db.connect` answered (the shell's `connect`). */
export function connected(profileId: string, out: DbConnectOutput): void {
  handles.set(profileId, out.connId);
  connOf(out.connId).out = out;
  changed();
}

/** Forgets a connection (the shell's `disconnect`). */
export function released(connId: string): void {
  for (const [profileId, handle] of handles) if (handle === connId) handles.delete(profileId);
  clearInterval(conns.get(connId)?.auto.timer);
  conns.delete(connId);
  changed();
}

/** PostgreSQL's own schemas, which the tree leaves out (OQ 62). */
const SYSTEM_SCHEMAS = new Set(["pg_catalog", "information_schema"]);
/** Saves a snapshot of a schema on the server, named after it and the time (DOC-33 OQ 44). */
export function saveSnapshot(client: MightyClient, connId: string, schema: string): Promise<DbSnapshotInfo> {
  const now = new Date();
  const time = new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 19).replace("T", " ");
  // A name has 1 to 100 characters and no control character.
  const name = `${[...schema.replace(/\p{Cc}/gu, " ")].slice(0, 80).join("")} ${time}`;
  return client.db.snapshot({ connId, schema, name });
}

/** `saveSnapshot` for the tree, which has the connection's client only here. */
export async function snapshotOf(connId: string, schema: string): Promise<DbSnapshotInfo | null> {
  const client = conns.get(connId)?.client;
  return client ? saveSnapshot(client, connId, schema) : null;
}

/**
 * The schemas and their tables. A schema whose list fails (one over the frame limit) keeps its
 * error, and the tables it had, so the others still show; when every list fails, it throws.
 */
async function readSchemas(connId: string, client: MightyClient, old: Map<string, Loaded<DbTableInfo[]>>): Promise<{ schemas: string[]; tables: Map<string, Loaded<DbTableInfo[]>> }> {
  const schemas = (await client.db.schema.schemas({ connId })).filter((s) => !SYSTEM_SCHEMAS.has(s));
  const lists = await Promise.allSettled(schemas.map((schema) => client.db.schema.tables({ connId, schema })));
  if (lists.length > 0 && lists.every((l) => l.status === "rejected")) throw (lists[0] as PromiseRejectedResult).reason;
  // shortcut: every schema's tables are read with the schemas (the mockup counts them on closed schemas); read them on opening if databases with thousands of schemas come up.
  const loaded = (s: string, l: PromiseSettledResult<DbTableInfo[]>): Loaded<DbTableInfo[]> => {
    if (l.status === "fulfilled") return { items: l.value };
    const items = old.get(s)?.items;
    return { error: describeError(l.reason).title, ...(items ? { items } : {}) };
  };
  return { schemas, tables: new Map(schemas.map((s, i) => [s, loaded(s, lists[i]!)])) };
}

/**
 * Reads the tree again: the schemas, their tables, and the columns of the tables already read.
 * `quiet` (auto refresh): the old tree stays and a failure is thrown; else it is shown in the tree.
 */
export async function refresh(connId: string, quiet = false): Promise<void> {
  const c = conns.get(connId);
  const client = c?.client;
  if (!c || !client) return;
  try {
    const { schemas, tables } = await readSchemas(connId, client, c.tree.tables);
    const open = [...c.tree.columns.keys()].filter((k) => c.tree.columns.get(k)?.items);
    const columns = new Map(c.tree.columns);
    await Promise.all(
      open.map(async (key) => {
        const dot = key.indexOf(".");
        try {
          columns.set(key, { items: await client.db.schema.columns({ connId, schema: key.slice(0, dot), table: key.slice(dot + 1) }) });
        } catch {
          // A table dropped since: its columns go.
          columns.delete(key);
        }
      }),
    );
    c.tree = { schemas, tables, columns, readAt: Date.now(), ...(c.tree.shapes ? { shapes: c.tree.shapes } : {}) };
    void readShapes(connId, client);
  } catch (e) {
    if (quiet) throw e;
    c.tree = { ...c.tree, error: describeError(e).title };
  }
  changed();
}

/** Which tables can open as a map: the tree does not wait for it, and shows no Open map without it. */
async function readShapes(connId: string, client: MightyClient): Promise<void> {
  try {
    const { columns } = await client.db.map.detect({ connId });
    const c = conns.get(connId);
    if (!c) return;
    c.tree = { ...c.tree, shapes: new Set(columns.map((x) => columnsKey(x.schema, x.table))) };
    changed();
  } catch {
    // The last answer stays; the tree's own failures are told by `refresh`.
  }
}

/** Reads a table's columns once (the tree calls it when the table opens); after a failure only `again` (Retry) reads them. */
export function loadColumns(connId: string, schema: string, table: string, again = false): void {
  const c = conns.get(connId);
  const client = c?.client;
  const key = columnsKey(schema, table);
  const now = c?.tree.columns.get(key);
  if (!c || !client || now?.items || now?.loading || (now?.error && !again)) return;
  c.tree.columns.set(key, { loading: true });
  changed();
  client.db.schema.columns({ connId, schema, table }).then(
    (items) => c.tree.columns.set(key, { items }),
    (e: unknown) => c.tree.columns.set(key, { error: describeError(e).title }),
  ).finally(changed);
}

/** Statement kinds that change what the tree shows: after one, the tree is read again once (OQ 18). */
export function changesSchema(statementKind: string): boolean {
  return /^(CREATE|DROP|ALTER)\b/i.test(statementKind.trim());
}

function schedule(connId: string): void {
  const c = conns.get(connId);
  if (!c) return;
  clearInterval(c.auto.timer);
  c.auto.timer = undefined;
  if (!c.client || c.auto.ms <= 0 || c.auto.paused) return;
  c.auto.timer = setInterval(() => {
    // A hidden page asks for nothing; ticks never overlap (as `useAutoRefresh`).
    if (c.auto.busy || document.visibilityState === "hidden") return;
    c.auto.busy = true;
    refresh(connId, true).then(
      () => (c.auto.failure = null),
      (e: unknown) => (c.auto.failure = describeError(e)),
    ).finally(() => {
      c.auto.busy = false;
      changed();
    });
  }, c.auto.ms);
}

/** The tree's auto refresh, in the shape `AutoRefreshControl` takes. */
export function autoOf(connId: string): AutoRefresh {
  const c = connOf(connId);
  return {
    ms: c.auto.ms,
    defaultMs: 0,
    paused: c.auto.paused,
    updatedAt: c.tree.readAt ?? null,
    failure: c.auto.failure,
    setMs(ms) {
      c.auto.ms = ms;
      try {
        localStorage.setItem(`mightyconsole.refresh.${AUTO_KIND}`, String(ms));
      } catch {
        // Blocked storage: the choice lasts for this page only.
      }
      schedule(connId);
      changed();
    },
    togglePause() {
      c.auto.paused = !c.auto.paused;
      schedule(connId);
      changed();
    },
  };
}

export const dbTreeData: SidebarData = {
  load({ connId, client }) {
    const c = connOf(connId);
    if (c.client) return;
    c.client = client;
    void refresh(connId);
    schedule(connId);
  },
  subscribe(listener) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  version: () => version,
};
