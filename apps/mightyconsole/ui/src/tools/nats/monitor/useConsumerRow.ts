// The Consumer tab's reading of the Monitor (DOC-21 Open question 137): its own `nats.monitor.watch`
// of the stream, with the stream expanded, and the one `ConsumerRow` of the consumer out of it. The
// same rules and thresholds as the Monitor (the server's, never a second set); a hidden tab pauses
// its watch. The watch has its own id, so it never pauses or changes the Monitor tab's.
import { useEffect, useMemo, useRef, useState } from "react";
import { liveTimeout, type MightyClient } from "@/app/client";
import * as api from "@/gen/api";
import type { Line, MonitorState } from "./model";
import { type ConsumerRow, EMPTY_STATE, Groups, applyGroup } from "./model";
import { parseLines } from "../../docker/format";

export interface ConsumerWatch {
  /** Null until the first samples arrive, or where the watch is refused or ended. */
  row: ConsumerRow | null;
  /** The server's time of the sample the row comes from. */
  sampledMs: number | null;
}

/** One consumer's row of the stream's watch. */
export function useConsumerRow(client: MightyClient, connId: string | null, stream: string, consumer: string, active: boolean, onError: (e: unknown) => void): ConsumerWatch {
  const rows = useStreamConsumers(client, connId, stream, active, onError);
  const row = rows.get(consumer) ?? null;
  return { row, sampledMs: row?.sampledMs ?? null };
}

/** The rows of every consumer of the stream, by name; empty until the first samples. */
export function useStreamConsumers(client: MightyClient, connId: string | null, stream: string, active: boolean, onError: (e: unknown) => void): ReadonlyMap<string, ConsumerRow> {
  const [state, setState] = useState<MonitorState>(EMPTY_STATE);
  const watch = useRef<{ streamId: string; paused: boolean } | null>(null);
  const [ready, setReady] = useState(0);
  const latest = useRef({ active, onError });
  latest.current = { active, onError };

  useEffect(() => {
    if (connId === null || stream === "") return undefined;
    const streamId = crypto.randomUUID();
    const call = client.nats.monitor.watch({ connId, streamId, paused: !latest.current.active, expanded: [stream] }, liveTimeout(api.procedures.nats.monitor.watch));
    const me = { streamId, paused: !latest.current.active };
    let stopped = false;
    let registered = false;
    setState(EMPTY_STATE);
    const groups = new Groups();
    const decoder = new TextDecoder();
    void (async () => {
      try {
        for await (const chunk of call.chunks()) {
          if (stopped) return;
          const done = groups.push(parseLines<Line>(chunk, decoder));
          if (done.length === 0) continue;
          setState((prev) => done.reduce(applyGroup, prev));
          // Control calls only after the first update: before it the server may not know the watch.
          if (!registered) {
            registered = true;
            watch.current = me;
            setReady((n) => n + 1);
          }
        }
        await call.result;
      } catch {
        // A refused or ended watch is no failure of this screen: the health line falls back to one read.
      }
    })();
    return () => {
      stopped = true;
      if (watch.current === me) watch.current = null;
      call.cancel();
    };
  }, [client, connId, stream]);

  useEffect(() => {
    const w = watch.current;
    if (!w || connId === null || w.paused === !active) return;
    w.paused = !active;
    client.nats.monitor.control({ connId, streamId: w.streamId, paused: !active }).catch((e: unknown) => latest.current.onError(e));
  }, [client, connId, active, ready]);

  return useMemo(() => {
    const out = new Map<string, ConsumerRow>();
    for (const [key, row] of state.consumers) if (key.startsWith(`${stream}\u0000`)) out.set(row.name, row);
    return out;
  }, [state, stream]);
}
