// The API's GraphQL schema (DOC-41 §5.1), per connection: the versions of the stored copy, the current
// one built for the editor, and my saved queries that no longer fit it. The versions are read when the
// API opens; the schema itself, which can be large, when a query is first on screen.
import { useEffect, useState } from "react";
import type { MightyClient } from "@/app/client";
import { describeError } from "@/app/messages";
import type { ApiSchemaVersionsOutput } from "@/gen/api";
import { type GraphqlState, clientOf, set, stateOf } from "./state";

type Module = typeof import("./graphql");

/** Read again on opening the API when the last attempt is older (§5.1). */
const STALE_MS = 10 * 60_000;

/** A change of an API that is still open under this client. */
const put = (client: MightyClient, connId: string, patch: Partial<GraphqlState>): void => {
  if (clientOf(connId) === client) set(connId, { graphql: { ...stateOf(connId).graphql, ...patch } });
};

/** My queries checked again: after a sync, and after a save of one. */
export async function checkQueries(client: MightyClient, connId: string): Promise<void> {
  if (stateOf(connId).graphql.versions?.current === undefined) return;
  const misfits = await client.api.schema.misfits({ connId, kind: "graphql" }).catch(() => null);
  if (misfits) put(client, connId, { misfits });
}

async function readVersions(client: MightyClient, connId: string): Promise<ApiSchemaVersionsOutput> {
  const versions = await client.api.schema.versions({ connId, kind: "graphql" });
  put(client, connId, { versions });
  void checkQueries(client, connId);
  // Only what is shown is read again; the version it was built from says whether it is still the one.
  if (stateOf(connId).graphql.schema) void readSchema(client, connId);
  return versions;
}

/** What an opened API shows; `asked`: an environment has a GraphQL address, so the API can be asked for its schema. */
export async function openSchema(client: MightyClient, connId: string, asked: boolean): Promise<void> {
  try {
    const { environment, versions, lastAttempt } = await readVersions(client, connId);
    const uploaded = versions.length > 0 && environment === undefined;
    if (asked && !uploaded && Date.now() - (lastAttempt?.at ?? 0) > STALE_MS) await syncSchema(client, connId, false);
  } catch (e) {
    // Without a GraphQL address nobody looks for it.
    if (asked) put(client, connId, { error: describeError(e) });
  }
}

/** Asks the API for its schema. A sync that failed stays in the versions; one that was refused is `error`. */
export async function syncSchema(client: MightyClient, connId: string, force = true): Promise<void> {
  if (stateOf(connId).graphql.syncing) return;
  put(client, connId, { syncing: true, error: null });
  try {
    await client.api.schema.sync({ connId, kind: "graphql", environment: null, force });
    await readVersions(client, connId);
  } catch (e) {
    put(client, connId, { error: describeError(e) });
  } finally {
    put(client, connId, { syncing: false });
  }
}

/** A version came in elsewhere, or from an upload here. */
export const schemaChanged = (connId: string): void => {
  const client = clientOf(connId);
  if (client) void readVersions(client, connId).catch(() => undefined);
};

const reading = new Map<string, Promise<void>>();

/** The current version as the editor needs it, once per version. */
export function readSchema(client: MightyClient, connId: string): Promise<void> {
  const { versions, schema } = stateOf(connId).graphql;
  const version = versions?.current;
  if (version === undefined || schema?.version === version) return Promise.resolve();
  const key = `${connId} ${version}`;
  const under = reading.get(key);
  if (under) return under;
  const work = (async () => {
    let sdl = "";
    // The parts of one version: a sync between them must not mix two.
    for (let offset: number | null | undefined = null; offset !== undefined; ) {
      const part = await client.api.schema.get({ connId, kind: "graphql", version, offset });
      sdl += part.sdl ?? "";
      offset = part.next;
    }
    const { schemaOf } = await import("./graphql");
    // shortcut: built on the page's thread, about 0.1 s for each MB; move to a worker when an API's schema freezes the page.
    const built = schemaOf(sdl);
    if (stateOf(connId).graphql.versions?.current === version) put(client, connId, { schema: { version, built } });
    else if (clientOf(connId) === client) void readSchema(client, connId);
  })()
    .catch((e: unknown) => put(client, connId, { error: describeError(e) }))
    .finally(() => reading.delete(key));
  reading.set(key, work);
  return work;
}

let module: Module | null = null;
/** graphql and its language service, once `wanted`; `failed` when the page cannot load them (a new version was installed under it). */
export function useGraphql(wanted = true): { module: Module | null; failed: boolean } {
  const [got, setGot] = useState({ module, failed: false });
  useEffect(() => {
    if (!wanted || got.module || got.failed) return;
    let gone = false;
    import("./graphql").then(
      (m) => {
        module = m;
        if (!gone) setGot({ module: m, failed: false });
      },
      () => !gone && setGot({ module: null, failed: true }),
    );
    return () => {
      gone = true;
    };
  }, [wanted, got]);
  return got;
}
