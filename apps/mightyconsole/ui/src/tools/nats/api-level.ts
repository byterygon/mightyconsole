// The server's JetStream API level (DOC-21 §6.8.2, OQ 156): a feature of a newer NATS is shown off
// with the version it needs, never hidden. The server refuses it too, as `Conflict`, before sending.
import { useEffect, useState } from "react";
import type { MightyClient } from "@/app/client";
import { i18n } from "@/i18n/i18n";

/** The API level each NATS version brought (`api.level` in `$JS.API.INFO`). */
export const NATS_LEVEL = { "2.12": 3, "2.14": 4 } as const;
export type NatsVersion = keyof typeof NATS_LEVEL;

export interface ServerLevel {
  /** `null` before NATS 2.11, which has no level. */
  level: number | null;
  /** The server's version, as it says it (2.12.15). */
  version: string;
}

/** The level and version of a connection's server; `undefined` until known (or when it cannot be read). */
export function useServerLevel(client: MightyClient, connId: string, enabled = true): ServerLevel | undefined {
  const [out, setOut] = useState<ServerLevel>();
  useEffect(() => {
    if (!enabled) return;
    let stale = false;
    client.nats.server
      .info({ connId })
      // No account answer (JetStream off or a failed read) says nothing about the level: unknown.
      .then((i) => !stale && i.jetstream && setOut({ level: i.jetstream.apiLevel, version: i.server.version }))
      .catch(() => undefined);
    return () => {
      stale = true;
    };
  }, [client, connId, enabled]);
  return out;
}

/** Why a feature of `need` is off on this server ("Needs NATS 2.14; edge-nats runs 2.12.15."), or null. */
export function levelReason(need: NatsVersion, server: ServerLevel | undefined, profile: string): string | null {
  if (server === undefined || (server.level ?? 0) >= NATS_LEVEL[need]) return null;
  return i18n.t(($) => $.level.needs, { ns: "nats", need, profile, version: server.version });
}
